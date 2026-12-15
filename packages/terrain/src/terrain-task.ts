// The terrain add-on's task module, which the engine imports in each job worker. It holds the
// module's WebAssembly instance for the worker, copies the add-on's arrays into the module's
// memory, calls its exports, and copies the result back. The worker keeps each terrain's static
// arrays between calls, so only the changing numbers and the result cross a call.
//
// The task worker supplies the WebAssembly helper, so the built task script carries no imports. An input holds only a string, typed
// arrays and arrays, so it crosses to the worker as it is.

/** The module's exports, as the build writes them. */
interface TerrainWasm {
	readonly memory: WebAssembly.Memory;
	/** Picks the leaves to draw; returns the count, or one more than the capacity. */
	readonly terrain_select: (params: number) => number;
	/** Writes the vertices of `count` blocks; returns 0. */
	readonly terrain_build: (params: number) => number;
}

/** What a call asks the worker to do: select leaves, build blocks, or forget a terrain. */
export type TerrainOp = 'select' | 'build' | 'drop';

/** The place of the terrain's number, which names its static arrays in this worker. */
export const ID = 0;
/**
 * The place of the version, which changes with the terrain's arrays: a new terrain, or a grown
 * selection capacity.
 */
export const VERSION = 1;
/** The place of the width and depth of the ground, in meters. */
export const SIZE = 2;
/** The place of the samples along each side of the height field. */
export const RESOLUTION = 3;
/** The place of the faces along each side of a block's grid. */
export const QUADS = 4;
/** The place of the finest level. */
export const MAX_LEVEL = 5;
/** The place of the deepest level whose height boxes the add-on keeps. */
export const BOUND_LEVEL = 6;
/** The place of the vertices of one block, the skirt's ring included. */
export const VERTICES = 7;
/** The place of the screen error's scale: device pixels per world meter of one cell. */
export const SCALE = 8;
/** The place of the camera's world position, three numbers. */
export const EYE = 9;
/** The place of the most leaves a selection may write. */
export const CAPACITY = 12;
/** The place of the most blocks one build writes. */
export const BATCH = 13;
/** The place of the blocks that a build writes, from the start of the build's leaves. */
export const COUNT = 14;
/** The place of the skirt's depth, or -1 for four of a block's cells. */
export const SKIRT = 15;
/** The count of a call's numbers. */
export const NUMBERS = 16;

/**
 * One call's input, which the add-on reuses and refills so a call makes no object: the operation,
 * then the call's numbers at the places above, then the arrays.
 *
 * - The blocks that a build writes: their level, column and row, then the next block's.
 * - The height samples, row by row from the ground's low z.
 * - The lowest and the highest height of every block's box, packed level by level.
 * - The grid vertices that a block's skirt copies, in draw order.
 * - Where a selection writes its leaves: level, column and row.
 * - Where a build writes its blocks' positions, normals and four-number vertex records.
 *
 * The arrays of heights, boxes, the ring, the leaves and the three outputs are shared with the
 * worker where the page allows a `SharedArrayBuffer`, so the worker's writes land in the add-on's
 * arrays. Without one, the worker answers with copies and the add-on writes them in.
 *
 * Inputs and answers are arrays, not objects. A worker receives a copy of each, and V8 gives a
 * copied object a hidden class that it holds only weakly. A full garbage collection with no such
 * object alive frees the class and discards the optimized code that read it, which then compiles
 * again. V8 holds an array's hidden class for the life of the page. The numbers sit in a
 * `Float64Array`, since an array element that holds a fraction makes a new number object at each
 * write.
 */
export type TerrainInput = [
	op: TerrainOp,
	numbers: Float64Array,
	buildLeaves: Int32Array,
	heights: Float32Array,
	lows: Float32Array,
	highs: Float32Array,
	ring: Uint32Array,
	leaves: Int32Array,
	outPositions: Float32Array,
	outNormals: Float32Array,
	outRecord: Float32Array,
];

/** The place of the operation in an input. */
export const INPUT_OP = 0;
/** The place of the numbers in an input. */
export const INPUT_NUMBERS = 1;
/** The place of the blocks that a build writes. */
export const INPUT_BUILD_LEAVES = 2;
/** The place of the height samples. */
export const INPUT_HEIGHTS = 3;
/** The place of the boxes' lowest heights. */
export const INPUT_LOWS = 4;
/** The place of the boxes' highest heights. */
export const INPUT_HIGHS = 5;
/** The place of the grid vertices that a skirt copies. */
export const INPUT_RING = 6;
/** The place of the leaves that a selection writes, which a grown selection replaces. */
export const INPUT_LEAVES = 7;
/** The place of the positions that a build writes. */
export const INPUT_POSITIONS = 8;
/** The place of the normals that a build writes. */
export const INPUT_NORMALS = 9;
/** The place of the vertex records that a build writes. */
export const INPUT_RECORD = 10;

/** The parts of an input, which `terrainInput` puts at their named places. */
export interface TerrainInputParts {
	readonly numbers: Float64Array;
	readonly buildLeaves: Int32Array;
	readonly heights: Float32Array;
	readonly lows: Float32Array;
	readonly highs: Float32Array;
	readonly ring: Uint32Array;
	readonly leaves: Int32Array;
	readonly positions: Float32Array;
	readonly normals: Float32Array;
	readonly record: Float32Array;
}

/** A selection's input, made from its parts at their named places. */
export function terrainInput(parts: TerrainInputParts): TerrainInput {
	return [
		'select',
		parts.numbers,
		parts.buildLeaves,
		parts.heights,
		parts.lows,
		parts.highs,
		parts.ring,
		parts.leaves,
		parts.positions,
		parts.normals,
		parts.record,
	];
}

/** The place of the count in an answer. */
export const ANSWER_COUNT = 0;
/** The place of a selection's leaves in its answer, where the page shares no memory. */
export const ANSWER_LEAVES = 1;
/** The place of a build's positions in its answer, where the page shares no memory. */
export const ANSWER_POSITIONS = 1;
/** The place of a build's normals in its answer, where the page shares no memory. */
export const ANSWER_NORMALS = 2;
/** The place of a build's vertex records in its answer, where the page shares no memory. */
export const ANSWER_RECORD = 3;

/** A selection's answer: the count it wrote, and the leaves when the page shares no memory. */
export type TerrainSelectAnswer = [count: number, leaves?: Int32Array];

/**
 * A build's answer: the count it wrote, and the positions, normals and records when the page
 * shares no memory.
 */
export type TerrainBuildAnswer = [
	count: number,
	positions?: Float32Array,
	normals?: Float32Array,
	record?: Float32Array,
];

/** A call's answer. */
export type TerrainAnswer = TerrainSelectAnswer | TerrainBuildAnswer;

/** The module's memory and the arrays that one terrain keeps in it. */
interface TerrainState {
	version: number;
	params: number;
	heights: number;
	lows: number;
	highs: number;
	ring: number;
	leaves: number;
	positions: number;
	normals: number;
	parents: number;
	record: number;
	capacity: number;
	batch: number;
	vertices: number;
}

/** The module, which the worker instantiates at its first task and keeps. */
let wasm: TerrainWasm | undefined;
/**
 * The next free byte of the module's memory. The module's first pages hold its shadow stack, which
 * grows down from the top of them, so the add-on's arrays start above them.
 */
let next = 0;
/** The arrays that each terrain keeps in this worker, by the input's `id`. */
const states = new Map<number, TerrainState>();

/** The bytes of a 64-bit float, and the alignment of one. */
const FLOAT_BYTES = 8;

/** Rounds `value` up to the next multiple of `unit`. */
function align(value: number, unit: number): number {
	return Math.ceil(value / unit) * unit;
}

/** Makes room for `bytes` in the module's memory and returns where it starts. */
function alloc(bytes: number): number {
	const module = wasm as TerrainWasm;
	const at = align(next, FLOAT_BYTES);
	next = at + align(bytes, FLOAT_BYTES);
	const have = module.memory.buffer.byteLength;
	if (next > have) module.memory.grow(Math.ceil((next - have) / 65536));
	return at;
}

/** A failure of the module's code or its WebAssembly, which the engine reports at load. */
function loadError(message: string): Error {
	const error = new Error(message);
	error.name = 'TaskLoadError';
	return error;
}

/** The WebAssembly helper that the task worker passes to a task. */
interface TaskHost {
	createInstance(
		module: WebAssembly.Module,
		imports?: Record<string, Record<string, unknown>>,
	): WebAssembly.Instance;
}

/** Starts the module on its first task in this worker, or fails the task at the load stage. */
function start(module: WebAssembly.Module, host: TaskHost): TerrainWasm {
	try {
		wasm = host.createInstance(module).exports as unknown as TerrainWasm;
	} catch (e) {
		throw loadError(`the terrain builder could not start: ${(e as Error).message}`);
	}
	if (typeof wasm.terrain_select !== 'function' || typeof wasm.terrain_build !== 'function')
		throw loadError('the terrain builder holds no selection or build call');
	// The module's memory starts with its shadow stack, so the first array goes above all of it.
	next = wasm.memory.buffer.byteLength;
	return wasm;
}

/** True when the typed array's bytes are shared with the thread that sent it. */
function shared(array: ArrayBufferView): boolean {
	return typeof SharedArrayBuffer !== 'undefined' && array.buffer instanceof SharedArrayBuffer;
}

/** Writes a typed array's bytes into the module's memory at `at`. */
function writeBytes(at: number, array: ArrayBufferView): void {
	const module = wasm as TerrainWasm;
	const source = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
	new Uint8Array(module.memory.buffer, at, array.byteLength).set(source);
}

/** Reads bytes from the module's memory at `at` into a typed array. */
function readBytes(at: number, array: ArrayBufferView): void {
	const module = wasm as TerrainWasm;
	const target = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
	target.set(new Uint8Array(module.memory.buffer, at, array.byteLength));
}

/** Writes a call's parameter block into the module's memory. */
function writeParams(state: TerrainState, values: readonly number[]): void {
	const module = wasm as TerrainWasm;
	const view = new Float64Array(module.memory.buffer, state.params, values.length);
	for (let i = 0; i < values.length; i++) view[i] = values[i] as number;
}

/** The state that this worker keeps for a terrain, which it makes at the first task that names it. */
function stateFor(input: TerrainInput): TerrainState {
	const numbers = input[INPUT_NUMBERS];
	const id = numbers[ID] as number;
	const version = numbers[VERSION] as number;
	const capacity = numbers[CAPACITY] as number;
	const batch = numbers[BATCH] as number;
	const vertices = numbers[VERTICES] as number;
	const kept = states.get(id);
	if (
		kept &&
		kept.version === version &&
		kept.capacity >= capacity &&
		kept.batch >= batch &&
		kept.vertices === vertices
	)
		return kept;
	const heights = input[INPUT_HEIGHTS];
	const lows = input[INPUT_LOWS];
	const highs = input[INPUT_HIGHS];
	const ring = input[INPUT_RING];
	const state: TerrainState = {
		version,
		params: alloc(16 * FLOAT_BYTES),
		heights: alloc(heights.byteLength),
		lows: alloc(lows.byteLength),
		highs: alloc(highs.byteLength),
		ring: alloc(ring.byteLength),
		leaves: alloc(capacity * 3 * 4),
		positions: alloc(batch * vertices * 3 * 4),
		normals: alloc(batch * vertices * 3 * 4),
		parents: alloc(batch * vertices * 4),
		record: alloc(batch * vertices * 4 * 4),
		capacity,
		batch,
		vertices,
	};
	writeBytes(state.heights, heights);
	writeBytes(state.lows, lows);
	writeBytes(state.highs, highs);
	writeBytes(state.ring, ring);
	states.set(id, state);
	return state;
}

/** Picks the leaves to draw, writes them into the add-on's array, and answers their count. */
function selectLeaves(
	module: TerrainWasm,
	state: TerrainState,
	input: TerrainInput,
): TerrainSelectAnswer {
	const numbers = input[INPUT_NUMBERS];
	const capacity = numbers[CAPACITY] as number;
	writeParams(state, [
		numbers[SIZE] as number,
		numbers[SCALE] as number,
		numbers[EYE] as number,
		numbers[EYE + 1] as number,
		numbers[EYE + 2] as number,
		numbers[MAX_LEVEL] as number,
		numbers[QUADS] as number,
		numbers[BOUND_LEVEL] as number,
		capacity,
		state.lows,
		state.highs,
		state.leaves,
	]);
	const count = module.terrain_select(state.params);
	// One more than the capacity says the add-on must grow its arrays and ask again.
	if (count > capacity) return [count];
	const elements = count * 3;
	const target = input[INPUT_LEAVES];
	if (shared(target)) {
		readBytes(state.leaves, new Int32Array(target.buffer, 0, elements));
		return [count];
	}
	const leaves = new Int32Array(elements);
	readBytes(state.leaves, leaves);
	return [count, leaves];
}

/** Writes the vertices of the blocks that the input names, and answers their count. */
function buildBlocks(
	module: TerrainWasm,
	state: TerrainState,
	input: TerrainInput,
): TerrainBuildAnswer {
	const numbers = input[INPUT_NUMBERS];
	const count = Math.min(numbers[COUNT] as number, numbers[BATCH] as number);
	const blockVertices = numbers[VERTICES] as number;
	const elements = count * 3;
	const buildLeaves = input[INPUT_BUILD_LEAVES];
	if (shared(buildLeaves)) writeBytes(state.leaves, buildLeaves);
	else writeBytes(state.leaves, buildLeaves.subarray(0, elements));
	writeParams(state, [
		numbers[SIZE] as number,
		numbers[QUADS] as number,
		blockVertices,
		numbers[RESOLUTION] as number,
		numbers[SKIRT] as number,
		numbers[BOUND_LEVEL] as number,
		count,
		state.heights,
		state.lows,
		state.highs,
		state.ring,
		state.leaves,
		state.positions,
		state.normals,
		state.parents,
		state.record,
	]);
	module.terrain_build(state.params);
	const vertices = count * blockVertices;
	const outPositions = input[INPUT_POSITIONS];
	if (shared(outPositions)) {
		readBytes(state.positions, new Float32Array(outPositions.buffer, 0, vertices * 3));
		readBytes(state.normals, new Float32Array(input[INPUT_NORMALS].buffer, 0, vertices * 3));
		readBytes(state.record, new Float32Array(input[INPUT_RECORD].buffer, 0, vertices * 4));
		return [count];
	}
	const positions = new Float32Array(vertices * 3);
	const normals = new Float32Array(vertices * 3);
	const record = new Float32Array(vertices * 4);
	readBytes(state.positions, positions);
	readBytes(state.normals, normals);
	readBytes(state.record, record);
	return [count, positions, normals, record];
}

/**
 * Runs one call. The engine calls this once for each task, with the compiled WebAssembly module
 * that the task names.
 */
export function run(
	input: unknown,
	modules: (name: string) => WebAssembly.Module,
	host: TaskHost,
): { output: TerrainAnswer } {
	const request = input as TerrainInput;
	const op = request[INPUT_OP];
	if (op === 'drop') {
		states.delete(request[INPUT_NUMBERS][ID] as number);
		return { output: [0] };
	}
	const module = wasm ?? start(modules('terrain'), host);
	const state = stateFor(request);
	const answer =
		op === 'select' ? selectLeaves(module, state, request) : buildBlocks(module, state, request);
	return { output: answer };
}
