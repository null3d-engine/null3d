// The task that plans a mesh's levels of detail, which a job worker runs beside the frames (see
// `shared/tasks.ts`). It reads the mesh as the engine core stores it, in the words that the
// sketch's thread reads from the core part by part (`readPlanningPart`), and runs the level
// planner that the asset tool runs too (levels/planner.js), with meshoptimizer's own simplifier,
// or for a mesh of leaf cards the card planner (levels/cards.js). The levels name the mesh's own
// vertices, so the mesh keeps its vertex and triangle order. The mesh and each large level get
// pieces too (scene/level-pieces.ts).

import { type CardPlan, planCards } from '../../levels/cards.js';
import { PIECE_LIST_MIN_TRIANGLES } from '../../levels/pieces.js';
import {
	longestSide,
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
	/**
	 * True to plan the mesh as leaf cards: their record, which the mesh shaders thin the cards by,
	 * and levels that keep a leading share of the cards' rank order.
	 */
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
}

/** One planned level: its triangles and its error, or the share of the leaf cards that it keeps. */
export interface TaskLevel {
	indices: Uint32Array;
	error: number;
	/** The share of the mesh's leaf cards that the level keeps, for a level of a mesh of cards. */
	cards?: number;
	/** The level's pieces, which its triangles follow, for a large level. */
	pieces?: PiecesData;
}

/** A mesh's leaf cards, as the card planner gives them. */
export interface TaskCards {
	/** Each vertex's card anchor and rank, four floats a vertex, in the mesh's own numbering. */
	record: Float32Array;
	/** The median card's size, in the units of the mesh's positions. */
	size: number;
	/** The least share of its card area that the mesh draws. */
	floor: number;
	/** The least share of its card area that the crown's width alone asks for, at most 1. */
	widthFloor: number;
}

/** The planned levels, and the time the planner took on the worker, in ms. */
export interface LevelsTaskOutput {
	levels: TaskLevel[];
	/** The mesh's leaf cards, for a plan of cards that found them. */
	cards?: TaskCards;
	/** The mesh's own pieces, over a sorted list of its triangles, for a large mesh. */
	pieces?: ListPieces;
	/** The mesh's longest side, in the units of its positions and of the errors. */
	side: number;
	ms: number;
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

/**
 * The levels of a mesh of leaf cards: for each share of the plan, the triangles of the cards that
 * lead the rank order, with the triangles of the mesh's other pieces, in the order of the GPU's
 * vertex cache. A level keeps a set of cards rather than an order, since the shader thins its
 * cards by their ranks.
 */
function cardLevels(
	plan: CardPlan,
	cacheOrder: (indices: Uint32Array) => Uint32Array,
): { indices: Uint32Array; error: number; cards: number }[] {
	return plan.levels.map(({ share, indexCount }) => ({
		indices: cacheOrder(plan.indices.slice(0, indexCount)),
		error: 0,
		cards: share,
	}));
}

/** Plans the levels of the mesh that the words describe. */
export async function run(
	input: unknown,
	wasm: (name: string) => WebAssembly.Module,
): Promise<TaskResult> {
	const { words, cards, maxLevels, skipFlat, parts, masks, basePieces, spacePieces, copies } =
		input as LevelsTaskInput;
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
	const cardPlan = cards ? planCards(positions, indices) : null;
	if (cards && !cardPlan) return none();
	// A plan of pieces alone welds and simplifies nothing, and neither does a plan of cards.
	const list =
		maxLevels === 0 || cardPlan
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
				);
	const planned: { indices: Uint32Array; error: number; cards?: number }[] = cardPlan
		? cardLevels(cardPlan, meshopt.cacheOrder)
		: list
			? planMeshLevels(
					meshopt,
					[list],
					indexCount / 3,
					side,
					simplifierFlags(false),
					maxLevels,
				).map((level) => ({ indices: level.indices[0] as Uint32Array, error: level.error }))
			: [];
	// The lists of a mesh of several parts keep the order in which the parts draw them, and a mesh
	// of more parts than a vertex's bits hold gets no pieces. Neither does a mesh of leaf cards,
	// whose cards grow past the bounds that pieces hold.
	const split = parts > 1 ? masks && { masks: new Uint32Array(masks), parts } : undefined;
	const piecesOf = (list: Uint32Array) =>
		(parts > 1 && !split) || cardPlan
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
		const pieces = piecesOf(level.indices);
		if (!pieces) return level;
		const { indices, ...data } = pieces;
		return { ...level, indices, pieces: data };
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
		...(cardPlan && {
			cards: {
				record: cardPlan.record,
				size: cardPlan.size,
				floor: cardPlan.floor,
				widthFloor: cardPlan.widthFloor,
			},
		}),
	};
	const transfer: ArrayBufferLike[] = [];
	const transferPieces = (data: PiecesData) => {
		transfer.push(data.triangles.buffer, data.bounds.buffer);
		if (data.groups) transfer.push(data.groups.buffer);
		if (data.groupBounds) transfer.push(data.groupBounds.buffer);
	};
	for (const level of levels) {
		transfer.push(level.indices.buffer);
		if (level.pieces) transferPieces(level.pieces);
	}
	if (cardPlan) transfer.push(cardPlan.record.buffer);
	if (pieces) {
		transfer.push(pieces.indices.buffer);
		transferPieces(pieces);
	}
	return { output, transfer: transfer as ArrayBuffer[] };
}
