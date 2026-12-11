// The task that plans a mesh's levels of detail, which a job worker runs beside the frames (see
// `shared/tasks.ts`). It reads the mesh as the engine core stores it, in the words that the
// sketch's thread reads from the core part by part (`readPlanningPart`), and runs the level
// planner that the asset tool runs too (levels/planner.js), with meshoptimizer's own simplifier.
// The levels name the mesh's own vertices, so the mesh keeps its vertex and triangle order. The
// mesh and each large level get pieces too (scene/level-pieces.ts). A plan of leaf cards whose
// material's maps came with it makes its levels as group cards instead, with the step that the
// asset tool runs too (levels/card-groups.js), which downloads only for such a plan.

import type { CardImage, CardMap } from '../../levels/card-groups.js';
import { PIECE_LIST_MIN_TRIANGLES } from '../../levels/pieces.js';
import {
	longestSide,
	type PlannedLevel,
	type PlanningList,
	planMeshLevels,
	type Stream,
	simplifierFlags,
	weldList,
} from '../../levels/planner.js';
import { TaskLoadError } from '../shared/task-load-error';
import type { TaskResult } from '../workers/tasks';
import type { PiecesData } from './gltf-parse';
import { type LevelMeshopt, levelMeshopt } from './level-meshopt';
import { type ListPieces, planListPieces } from './level-pieces';
import {
	CLUSTERIZER_MODULE,
	ENCODER_MODULE,
	holdsAttribute,
	PLANNED_ATTRIBUTES,
	SIMPLIFIER_MODULE,
} from './level-words';

/** What the engine asks of the task. */
export interface LevelsTaskInput {
	/** The mesh's words: the counts and format, the floats, then the indices. */
	words: ArrayBuffer;
	/** Whether a list of separate quads counts as leaf cards, whose levels thin them. */
	cards: boolean;
	/** The most lower levels to plan. */
	maxLevels: number;
	/** True to plan nothing for a mesh that lies flat, whose shape a shader may give it. */
	skipFlat: boolean;
	/** True to sort the mesh's lists into pieces by space alone, whatever way they face. */
	spacePieces?: boolean;
	/**
	 * The copies that the scene draws of the mesh, which decide whether a list smaller than the
	 * pieces' floor gets facing pieces.
	 */
	copies: number;
	/** The parts that the engine split the mesh into. */
	parts: number;
	/**
	 * True to plan the mesh's own pieces, over a sorted copy of its indices, besides its levels'.
	 */
	basePieces: boolean;
	/**
	 * The parts that hold each vertex, one bit a part, for a mesh of several parts that its lists'
	 * pieces may follow. A mesh of several parts without them plans no pieces.
	 */
	masks?: ArrayBuffer;
	/** The material's maps, for a plan of leaf cards that makes its levels as group cards. */
	groups?: GroupsInput;
}

/** What a plan of group cards reads: the material's maps and how its alpha cuts out. */
export interface GroupsInput {
	/** Each map that the material reads with its first texture coordinates, the base color first. */
	maps: CardMap[];
	/** The alpha cutoff over the base color's alpha. */
	cutoff: number;
	/** The seed of the step's random choices, so a mesh gets the same levels on every run. */
	seed: number;
}

/** One level of group cards: its vertices' values by planned attribute, and its triangles. */
export interface GroupTaskLevel {
	/**
	 * The floats of each planned attribute by its location, for each one that the mesh holds: the
	 * step's own values, or those of each vertex's nearest card vertex.
	 */
	streams: (Float32Array | undefined)[];
	indices: Uint32Array;
}

/** The levels of a plan of group cards, with the textures that their cells lie in. */
export interface GroupsOutput {
	levels: GroupTaskLevel[];
	/** The generated texture of each map given, in their order. */
	maps: CardImage[];
}

/** One planned level: its triangles, its error, and its own positions where the step moved them. */
export interface TaskLevel {
	indices: Uint32Array;
	error: number;
	positions?: Float32Array;
	/** The level's pieces, which its triangles follow, for a large level. */
	pieces?: PiecesData;
}

/** The planned levels, and the time the planner took on the worker, in ms. */
export interface LevelsTaskOutput {
	levels: TaskLevel[];
	/** The mesh's own pieces, over a sorted list of its triangles, for a large mesh. */
	pieces?: ListPieces;
	/** The mesh's longest side, in the units of its positions and of the errors. */
	side: number;
	ms: number;
	/** The levels as group cards, which take the place of the planned levels' cards. */
	groups?: GroupsOutput;
	/** Why a plan that asked for group cards keeps the planned levels' cards. */
	groupsRefused?: string;
}

/** A mesh lies flat when its shortest side is under this share of its longest. */
const FLAT_SHARE = 1e-6;

/**
 * The bytes of meshoptimizer's heaps past which the worker lets them go after a plan. A
 * module's memory never shrinks, so a large mesh's plan would hold its peak for the worker's life;
 * the next plan starts the modules again from their compiled code, which takes a few milliseconds.
 */
const KEPT_HEAP_BYTES = 32 * 1024 * 1024;

/** This worker's planner calls, once started. */
let started: Promise<LevelMeshopt> | undefined;

/** Starts meshoptimizer's modules. A failed start lets the next mesh try again. */
function start(wasm: (name: string) => WebAssembly.Module): Promise<LevelMeshopt> {
	started ??= levelMeshopt(
		wasm(SIMPLIFIER_MODULE),
		wasm(ENCODER_MODULE),
		wasm(CLUSTERIZER_MODULE),
	).catch((error: unknown): never => {
		started = undefined;
		throw new TaskLoadError(error instanceof Error ? error.message : String(error));
	});
	return started;
}

/** The shortest side of the box around a list of points. */
function shortestSide(positions: Float32Array): number {
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < positions.length; i++) {
		const v = positions[i] as number;
		const k = i % 3;
		if (v < (min[k] as number)) min[k] = v;
		if (v > (max[k] as number)) max[k] = v;
	}
	return Math.min(...max.map((v, k) => v - (min[k] as number)));
}

/** Plans the levels of the mesh that the words describe. */
export async function run(
	input: unknown,
	wasm: (name: string) => WebAssembly.Module,
): Promise<TaskResult> {
	const {
		words,
		cards,
		maxLevels,
		skipFlat,
		parts,
		masks,
		basePieces,
		spacePieces,
		copies,
		groups: asked,
	} = input as LevelsTaskInput;
	const meshopt = await start(wasm);
	const began = performance.now();
	const header = new Uint32Array(words, 0, 3);
	const vertices = header[0] as number;
	const indexCount = header[1] as number;
	const format = header[2] as number;
	const streams = new Map<number, Stream>();
	let at = 12;
	for (const [location, size] of PLANNED_ATTRIBUTES) {
		if (!holdsAttribute(format, location)) continue;
		streams.set(location, { values: new Float32Array(words, at, vertices * size), size });
		at += vertices * size * 4;
	}
	const indices = new Uint32Array(words, at, indexCount);
	const positions = (streams.get(0) as Stream).values;
	const side = longestSide(positions);
	const none = (): TaskResult => ({
		output: { levels: [], side, ms: performance.now() - began } satisfies LevelsTaskOutput,
	});
	if (side === 0 || (skipFlat && shortestSide(positions) <= side * FLAT_SHARE)) return none();
	// A plan of pieces alone welds and simplifies nothing.
	const list =
		maxLevels === 0
			? undefined
			: weldList(
					{
						positions,
						normal: streams.get(1) ?? null,
						color: streams.get(5) ?? null,
						tangent: streams.get(4) ?? null,
						texcoords: [streams.get(2), streams.get(3)].filter((s): s is Stream => s !== undefined),
						indices,
					},
					false,
					side,
					cards,
				);
	const planned = list
		? planMeshLevels(meshopt, [list], indexCount / 3, side, simplifierFlags(false), maxLevels)
		: [];
	let groups: GroupsOutput | undefined;
	let groupsRefused: string | undefined;
	if (asked && list) {
		const made = await groupLevels(list, streams, planned, asked);
		if (typeof made === 'string') groupsRefused = made;
		else groups = made;
	}
	// The lists of a mesh of several parts keep the order in which the parts draw them, and a mesh
	// of more parts than a vertex's bits hold gets no pieces.
	const split = parts > 1 ? masks && { masks: new Uint32Array(masks), parts } : undefined;
	const piecesOf = (list: Uint32Array) =>
		parts > 1 && !split
			? undefined
			: planListPieces(
					positions,
					list,
					split,
					meshopt.cacheOrder,
					spacePieces,
					copies,
					meshopt.clusterOrder,
				);
	const levels: TaskLevel[] = planned.map((level) => {
		// Group cards take the place of the planned cards, which the engine then needs no more.
		if (groups) return { indices: new Uint32Array(0), error: level.error };
		const indices = level.indices[0] as Uint32Array;
		const moved = level.positions[0];
		// A level of cards moves its vertices into a copy of its own, which draws whole.
		const pieces = moved ? undefined : piecesOf(indices);
		if (pieces) {
			const { indices, ...data } = pieces;
			return { indices, error: level.error, pieces: data };
		}
		return { indices, error: level.error, ...(moved && { positions: moved }) };
	});
	// A list under the pieces' floor gets facing pieces alone, over a copy of its indices that
	// costs little, so it plans them whatever draws it.
	const pieces =
		basePieces || indexCount / 3 < PIECE_LIST_MIN_TRIANGLES ? piecesOf(indices) : undefined;
	if (meshopt.heapBytes() > KEPT_HEAP_BYTES) started = undefined;
	const output: LevelsTaskOutput = {
		levels,
		side,
		ms: performance.now() - began,
		...(pieces && { pieces }),
		...(groups && { groups }),
		...(groupsRefused !== undefined && { groupsRefused }),
	};
	const transfer: ArrayBufferLike[] = [];
	const transferPieces = (data: PiecesData) => {
		transfer.push(data.triangles.buffer, data.bounds.buffer);
		if (data.groups) transfer.push(data.groups.buffer);
		if (data.groupBounds) transfer.push(data.groupBounds.buffer);
	};
	for (const level of levels) {
		transfer.push(level.indices.buffer);
		if (level.positions) transfer.push(level.positions.buffer);
		if (level.pieces) transferPieces(level.pieces);
	}
	if (pieces) {
		transfer.push(pieces.indices.buffer);
		transferPieces(pieces);
	}
	if (groups) {
		for (const level of groups.levels) {
			transfer.push(level.indices.buffer);
			for (const stream of level.streams) if (stream) transfer.push(stream.buffer);
		}
		for (const map of groups.maps) transfer.push(map.data.buffer);
	}
	return { output, transfer: transfer as ArrayBuffer[] };
}

/**
 * The planned levels of a list of leaf cards as group cards, one card for every 2^level cards at
 * each level with its planned error, or why the list keeps the planned cards: it holds no cards
 * that the planner thinned, or the step refuses them, as it does cards that repeat their texture.
 */
async function groupLevels(
	list: PlanningList,
	streams: ReadonlyMap<number, Stream>,
	planned: readonly PlannedLevel[],
	asked: GroupsInput,
): Promise<GroupsOutput | string> {
	if (!list.cards || planned.length === 0 || !planned[0]?.positions[0])
		return 'the planner found no leaf cards in it';
	const uvs = streams.get(2);
	if (!uvs) return 'it has no texture coordinates';
	const { cardGroupLevels, CardGroupRefusal } = await import('../../levels/card-groups.js');
	const color = streams.get(5);
	let made: ReturnType<typeof cardGroupLevels>;
	try {
		made = cardGroupLevels(
			[
				{
					positions: list.positions,
					normals: streams.get(1)?.values ?? null,
					uvs: uvs.values,
					color: color ? { values: color.values, size: color.size } : null,
					tangents: streams.get(4)?.values ?? null,
					cards: list.cards,
				},
			],
			asked.maps,
			planned.map(({ error }, k) => ({ every: 2 ** (k + 1), error })),
			{ cutoff: asked.cutoff, seed: asked.seed },
		);
	} catch (error) {
		if (error instanceof CardGroupRefusal) return error.reason;
		return `the group-card step failed: ${error instanceof Error ? error.message : String(error)}`;
	}
	const levels = (made.levels[0] ?? []).map((level): GroupTaskLevel => {
		const own = [level.positions, level.normals, level.uvs, null, level.tangents, level.colors];
		const out: (Float32Array | undefined)[] = [];
		for (const [location, size] of PLANNED_ATTRIBUTES) {
			const stream = streams.get(location);
			if (!stream) continue;
			out[location] = own[location] ?? pickedValues(stream.values, size, level.sources);
		}
		return { streams: out, indices: level.indices };
	});
	return { levels, maps: made.maps };
}

/** The values of each vertex's source vertex in a stream of `size` values a vertex. */
function pickedValues(values: Float32Array, size: number, sources: Uint32Array): Float32Array {
	const out = new Float32Array(sources.length * size);
	for (let v = 0; v < sources.length; v++) {
		const from = (sources[v] as number) * size;
		for (let c = 0; c < size; c++) out[v * size + c] = values[from + c] as number;
	}
	return out;
}
