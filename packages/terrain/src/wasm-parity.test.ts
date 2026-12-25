// The built module against the TypeScript reference: one view's leaves and one build's vertices,
// compared value for value. The crate is the shipped port, and `reference-builder.ts` is the
// TypeScript that it replaces, so a change to either side that moves a number fails here. The
// module comes from `bun run build`, and CI's build job hands it to the unit tests. A checkout
// without that build skips and says why; CI fails with the same words, so a broken upload cannot
// leave the parity check silently unrun.
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Blocks } from './blocks';
import { chunkShape } from './chunk';
import { createHeightfield } from './heightfield';
import { ReferenceTerrainBuilder } from './reference-builder';
import type { TerrainBuilderOptions } from './terrain-builder';
import {
	ANSWER_COUNT,
	ANSWER_LEAVES,
	ANSWER_NORMALS,
	ANSWER_POSITIONS,
	ANSWER_RECORD,
	BATCH,
	BOUND_LEVEL,
	CAPACITY,
	COUNT,
	EYE as EYE_AT,
	ID,
	INPUT_BUILD_LEAVES,
	INPUT_HEIGHTS,
	INPUT_HIGHS,
	INPUT_LEAVES,
	INPUT_LOWS,
	INPUT_NORMALS,
	INPUT_NUMBERS,
	INPUT_OP,
	INPUT_POSITIONS,
	INPUT_RECORD,
	INPUT_RING,
	MAX_LEVEL as MAX_LEVEL_AT,
	NUMBERS,
	QUADS as QUADS_AT,
	RESOLUTION as RESOLUTION_AT,
	run,
	SCALE as SCALE_AT,
	SIZE as SIZE_AT,
	SKIRT,
	type TerrainBuildAnswer,
	type TerrainInput,
	type TerrainSelectAnswer,
	terrainInput,
	VERSION,
	VERTICES,
} from './terrain-task';

const WASM = fileURLToPath(new URL('../dist/terrain.wasm', import.meta.url));
const built = existsSync(WASM);
const inCI = Boolean(process.env.CI);
const missing = `the built terrain module is missing at ${WASM}; run \`bun run build\` to run this test`;

if (!built && !inCI) console.warn(`${missing}.`);

// CI's build job uploads the module with the page's other WebAssembly, so a missing file there is
// a broken upload rather than a checkout that has not built yet.
test.skipIf(!inCI)('CI hands the unit tests the terrain module', () => {
	if (!built)
		throw new Error(`${missing}. CI's build job uploads it with the page's other WebAssembly.`);
});

const SIZE = 1024;
const QUADS = 16;
const MAX_LEVEL = 5;
const RESOLUTION = 33;
const MAX_BLOCKS = 256;
const BUILDS = 128;
/**
 * A camera off the middle of the ground, and a scale at which the selection mixes levels and its
 * leaves fit one build, so one call compares every level the tree can pick.
 */
const EYE = [120, 60, -80] as const;
const SCALE = 20;

/** Ground with folds at every scale, so the selection mixes levels and the build reads them. */
function height(x: number, z: number): number {
	return 40 * Math.sin(x / 180) * Math.cos(z / 140) + 12 * Math.sin((x + z) / 45);
}

function optionsFor(): TerrainBuilderOptions {
	const field = createHeightfield({ size: SIZE, resolution: RESOLUTION, height });
	const blocks = new Blocks({ size: SIZE, maxLevel: MAX_LEVEL, quads: QUADS, field });
	const shape = chunkShape(QUADS);
	return {
		size: SIZE,
		field,
		blocks,
		ring: shape.ring,
		quads: QUADS,
		maxLevel: MAX_LEVEL,
		vertices: shape.vertices,
		maxBlocks: MAX_BLOCKS,
		builds: BUILDS,
		skirt: undefined,
	};
}

/**
 * A call's input, with the arrays that the add-on hands the worker. With `shared`, the arrays that
 * the worker writes live in shared memory, as on a page that allows it, so the task writes into
 * them and answers with none.
 */
function inputFor(options: TerrainBuilderOptions, shared = false): TerrainInput {
	const capacity = Math.max(1024, options.maxBlocks * 4);
	const boxes = options.blocks.boundsLength;
	const lows = new Float32Array(boxes);
	const highs = new Float32Array(boxes);
	options.blocks.packBounds(lows, highs);
	const batch = Math.min(capacity, BUILDS);
	const numbers = new Float64Array(NUMBERS);
	numbers[ID] = 1;
	numbers[VERSION] = 0;
	numbers[SIZE_AT] = options.size;
	numbers[RESOLUTION_AT] = options.field.resolution;
	numbers[QUADS_AT] = options.quads;
	numbers[MAX_LEVEL_AT] = options.maxLevel;
	numbers[BOUND_LEVEL] = options.blocks.boundLevel;
	numbers[VERTICES] = options.vertices;
	numbers[SCALE_AT] = SCALE;
	numbers[EYE_AT] = EYE[0];
	numbers[EYE_AT + 1] = EYE[1];
	numbers[EYE_AT + 2] = EYE[2];
	numbers[CAPACITY] = capacity;
	numbers[BATCH] = batch;
	numbers[COUNT] = 0;
	numbers[SKIRT] = -1;
	const buffer = (bytes: number) =>
		shared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes);
	return terrainInput({
		numbers,
		buildLeaves: new Int32Array(buffer(batch * 3 * 4)),
		heights: options.field.heights,
		lows,
		highs,
		ring: options.ring,
		leaves: new Int32Array(buffer(capacity * 3 * 4)),
		positions: new Float32Array(buffer(batch * options.vertices * 3 * 4)),
		normals: new Float32Array(buffer(batch * options.vertices * 3 * 4)),
		record: new Float32Array(buffer(batch * options.vertices * 4 * 4)),
	});
}

/** A view's leaves and a build's vertices from the built module, as numbers. */
async function fromModule(module: WebAssembly.Module, shared = false) {
	const options = optionsFor();
	const input = inputFor(options, shared);
	const selected = run(input, () => module, {
		createInstance: (m: WebAssembly.Module, imports?: WebAssembly.Imports) =>
			new WebAssembly.Instance(m, imports),
	}).output as TerrainSelectAnswer;
	const count = selected[ANSWER_COUNT];
	// A page that shares its memory reads the leaves where the task wrote them, and gets no copy.
	const chosen = shared ? input[INPUT_LEAVES] : (selected[ANSWER_LEAVES] as Int32Array);
	expect(selected[ANSWER_LEAVES] === undefined).toBe(shared);
	const leaves = Array.from(chosen.subarray(0, count * 3));
	// A build writes at most one batch, as the add-on's own pipeline asks for them.
	const numbers = input[INPUT_NUMBERS];
	const blocks = Math.min(count, numbers[BATCH] as number);
	input[INPUT_OP] = 'build';
	numbers[COUNT] = blocks;
	input[INPUT_BUILD_LEAVES].set(chosen.subarray(0, blocks * 3));
	const built = run(input, () => module, {
		createInstance: (m: WebAssembly.Module, imports?: WebAssembly.Imports) =>
			new WebAssembly.Instance(m, imports),
	}).output as TerrainBuildAnswer;
	expect(built[ANSWER_POSITIONS] === undefined).toBe(shared);
	return {
		count,
		blocks,
		leaves,
		positions: shared ? input[INPUT_POSITIONS] : (built[ANSWER_POSITIONS] as Float32Array),
		normals: shared ? input[INPUT_NORMALS] : (built[ANSWER_NORMALS] as Float32Array),
		record: shared ? input[INPUT_RECORD] : (built[ANSWER_RECORD] as Float32Array),
		vertices: options.vertices,
	};
}

/** The same view and build from the TypeScript reference. */
async function fromReference() {
	const options = optionsFor();
	// The reference tells its listener when a call ends: each wait resolves with what it said.
	let answer: ((count: number) => void) | undefined;
	const next = () =>
		new Promise<number>((resolve) => {
			answer = resolve;
		});
	const reference = new ReferenceTerrainBuilder(options, {
		selected: (count) => answer?.(count),
		built: () => answer?.(0),
		failed: (error) => {
			throw error;
		},
	});
	const selected = next();
	reference.select(EYE[0], EYE[1], EYE[2], SCALE);
	const count = await selected;
	const leaves = Array.from(reference.leaves.subarray(0, count * 3));
	const blocks = Math.min(count, reference.batch);
	reference.buildLeaves.set(reference.leaves.subarray(0, blocks * 3));
	const built = next();
	reference.build(blocks);
	await built;
	return { count, blocks, leaves, slots: reference.slots, vertices: options.vertices };
}

/** The block of `index` in a call's arrays, as numbers. */
function blockOf(array: Float32Array, index: number, stride: number, vertices: number): number[] {
	const at = index * vertices * stride;
	return Array.from(array.subarray(at, at + vertices * stride));
}

/** Compares the module's view and build with the reference's, value for value. */
async function compare(shared: boolean): Promise<void> {
	const module = await WebAssembly.compile(readFileSync(WASM));
	const mine = await fromModule(module, shared);
	const reference = await fromReference();
	expect(mine.count).toBe(reference.count);
	expect(mine.count).toBeGreaterThan(0);
	expect(mine.leaves).toEqual(reference.leaves);
	expect(mine.blocks).toBe(reference.blocks);
	for (let i = 0; i < mine.blocks; i++) {
		const slot = reference.slots[i];
		if (!slot) throw new Error(`the reference wrote no slot for block ${i}`);
		expect(blockOf(mine.positions, i, 3, mine.vertices)).toEqual(Array.from(slot.positions));
		expect(blockOf(mine.normals, i, 3, mine.vertices)).toEqual(Array.from(slot.normals));
		expect(blockOf(mine.record, i, 4, mine.vertices)).toEqual(Array.from(slot.record));
	}
}

describe.skipIf(!built)('the built module against the TypeScript reference', () => {
	test('picks the same leaves and writes the same vertices for one view', async () => {
		await compare(false);
	});

	test('writes the same leaves and vertices into shared arrays, and answers no copy', async () => {
		await compare(true);
	});
});

describe("a call's input", () => {
	test('holds each part at its named place, so two parts of one type never trade places', () => {
		const parts = {
			numbers: new Float64Array(NUMBERS),
			buildLeaves: new Int32Array(1),
			heights: new Float32Array(1),
			lows: new Float32Array(1),
			highs: new Float32Array(1),
			ring: new Uint32Array(1),
			leaves: new Int32Array(1),
			positions: new Float32Array(1),
			normals: new Float32Array(1),
			record: new Float32Array(1),
		};
		const input = terrainInput(parts);
		expect(input[INPUT_OP]).toBe('select');
		expect(input[INPUT_NUMBERS]).toBe(parts.numbers);
		expect(input[INPUT_BUILD_LEAVES]).toBe(parts.buildLeaves);
		expect(input[INPUT_HEIGHTS]).toBe(parts.heights);
		expect(input[INPUT_LOWS]).toBe(parts.lows);
		expect(input[INPUT_HIGHS]).toBe(parts.highs);
		expect(input[INPUT_RING]).toBe(parts.ring);
		expect(input[INPUT_LEAVES]).toBe(parts.leaves);
		expect(input[INPUT_POSITIONS]).toBe(parts.positions);
		expect(input[INPUT_NORMALS]).toBe(parts.normals);
		expect(input[INPUT_RECORD]).toBe(parts.record);
		expect(input.length as number).toBe(INPUT_RECORD + 1);
	});
});
