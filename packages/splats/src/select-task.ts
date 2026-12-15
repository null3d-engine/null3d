// The add-on's selection task, which the engine imports in each job worker. It holds the
// WebAssembly module for the worker, copies the chunk table into the module's memory once, calls
// the module with the camera and the budget, and writes the counts back into the buffer that the
// sketch reads. The selection and its distance sort run in Rust under hard rule 42, so no loop
// over chunks runs in TypeScript in a frame.
//
// The worker keeps the chunk table and the scratch between calls, so a call copies only the few
// numbers that changed and the counts. The module uses the WebAssembly instance directly so the built task
// script carries no imports.
//
// The buffer holds a header of `HEADER` floats, then `STRIDE` floats for each chunk, then one float
// for each chunk's chosen count.

/** The floats before the chunks: the count, the budget, the camera, and the answer's total. */
export const HEADER = 8;

/** The floats of each chunk: its centre, its radius and the counts of its four levels. */
export const STRIDE = 8;

/** The place of the chunk count in the header. */
export const CHUNK_COUNT = 0;
/** The place of the budget, the most splats that draw, in the header. */
export const BUDGET = 1;
/** The place of the camera's first number in the header. */
export const EYE = 2;
/** The place of the cloud's bounding radius in the header. */
export const CLOUD_RADIUS = 5;
/** The place of the total that draws in the header. */
export const TOTAL = 6;

/** The number of detail levels of a chunk: every splat, then half, a quarter and an eighth. */
export const LEVELS = 4;

/** The place of the budget among a call's numbers. */
export const CALL_BUDGET = 0;
/** The place of the camera's first number among a call's numbers. */
export const CALL_EYE = 1;
/** The count of a call's numbers: the budget and the camera's world position. */
export const CALL_NUMBERS = 4;

/** The module's exports, as the build writes them. */
interface SplatWasm {
	readonly memory: WebAssembly.Memory;
	/** Chooses each chunk's count; returns the total that draws. */
	readonly splat_select: (params: number) => number;
}

/**
 * One call's input, which the add-on reuses and refills so a call makes no object: the operation;
 * the selector's number, which names its table and scratch in this worker; the version, which
 * changes when the chunk table changes (a new selector, or a new number of chunks); the number of
 * chunks; the call's numbers, the most splats that draw and the camera's world position at
 * `CALL_BUDGET` and `CALL_EYE`; and the whole buffer, which holds the header, the chunk table and
 * the counts. `view` is shared with the worker where the page allows a `SharedArrayBuffer`, so its
 * counts land in the add-on's buffer; without one, the worker answers with a copy.
 *
 * Inputs and answers are arrays, not objects. A worker receives a copy of each, and V8 gives a
 * copied object a hidden class that it holds only weakly. A full garbage collection with no such
 * object alive frees the class and discards the optimized code that read it, which then compiles
 * again. V8 holds an array's hidden class for the life of the page. The numbers that change at each
 * call sit in a `Float64Array`, since an array element that holds a fraction makes a new number
 * object at each write.
 */
export type SelectInput = [
	op: 'select',
	id: number,
	version: number,
	chunks: number,
	numbers: Float64Array,
	view: Float32Array,
];

/**
 * A call's answer: the number of splats that draw, then the chosen count of each chunk when the
 * worker could not write into `view` itself.
 */
export type SelectAnswer = [total: number, counts?: Float32Array];

/** The place of the operation in an input. */
export const INPUT_OP = 0;
/** The place of the selector's number in an input. */
export const INPUT_ID = 1;
/** The place of the chunk table's version in a selection's input. */
export const INPUT_VERSION = 2;
/** The place of the number of chunks in a selection's input. */
export const INPUT_CHUNKS = 3;
/** The place of the call's numbers in a selection's input. */
export const INPUT_NUMBERS = 4;
/** The place of the whole buffer in a selection's input. */
export const INPUT_VIEW = 5;
/** The place of the total that draws in an answer. */
export const ANSWER_TOTAL = 0;
/** The place of the chosen counts in an answer, where the page shares no memory. */
export const ANSWER_COUNTS = 1;

/** The parts of a selection's input, which `selectInput` puts at their named places. */
export interface SelectInputParts {
	readonly id: number;
	readonly version: number;
	readonly chunks: number;
	readonly numbers: Float64Array;
	readonly view: Float32Array;
}

/** A selection's input, made from its parts at their named places. */
export function selectInput(parts: SelectInputParts): SelectInput {
	return ['select', parts.id, parts.version, parts.chunks, parts.numbers, parts.view];
}

/** The module's memory and the arrays that one selector keeps in it. */
interface SelectState {
	version: number;
	chunks: number;
	/** The chunk count that the arrays hold room for, which grows by doubling. */
	capacity: number;
	params: number;
	table: number;
	counts: number;
	distances: number;
	levels: number;
	order: number;
	scratch: number;
}

/** An input that frees the arrays of a selector, which a cloud leaves behind: its number. */
export type DropInput = [op: 'drop', id: number];

/**
 * An input that only starts the module in the worker, which a cloud sends before it knows its
 * chunks, so its first selection finds the task loaded.
 */
export type StartInput = [op: 'start'];

/** The module, which the worker instantiates at its first task and keeps. */
let wasm: SplatWasm | undefined;
/**
 * The next free byte of the module's memory. The module's first pages hold its shadow stack, which
 * grows down from the top of them, so the add-on's arrays start above them.
 */
let next = 0;
/** The arrays that each selector keeps in this worker, by the input's `id`. */
const states = new Map<number, SelectState>();
/** The arrays of selectors that a cloud left, which a later selector takes back. */
const freed: { at: number; bytes: number }[] = [];

/** The bytes of a 64-bit float, and the alignment of one. */
const FLOAT_BYTES = 8;

/** Rounds `value` up to the next multiple of `unit`. */
function align(value: number, unit: number): number {
	return Math.ceil(value / unit) * unit;
}

/** Makes room for `bytes` in the module's memory and returns where it starts. */
function alloc(bytes: number): number {
	const module = wasm as SplatWasm;
	const needed = align(Math.max(1, bytes), FLOAT_BYTES);
	// A block that a dropped selector left takes the array, so the memory stops growing after a
	// cloud that a page creates and destroys again.
	for (let i = 0; i < freed.length; i++) {
		const block = freed[i] as { at: number; bytes: number };
		if (block.bytes < needed) continue;
		freed.splice(i, 1);
		return block.at;
	}
	const at = align(next, FLOAT_BYTES);
	next = at + needed;
	const have = module.memory.buffer.byteLength;
	if (next > have) module.memory.grow(Math.ceil((next - have) / 65536));
	return at;
}

/** Gives a selector's array back, for the next selector to take. */
function release(at: number, bytes: number): void {
	freed.push({ at, bytes: align(Math.max(1, bytes), FLOAT_BYTES) });
}

/** Gives back every array that one selector holds. */
function drop(state: SelectState): void {
	release(state.params, PARAMS * FLOAT_BYTES);
	release(state.table, state.capacity * STRIDE * 4);
	release(state.counts, state.capacity * 4);
	release(state.distances, state.capacity * 4);
	release(state.levels, state.capacity);
	release(state.order, state.capacity * 4);
	release(state.scratch, state.capacity * 4);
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
function start(module: WebAssembly.Module, host: TaskHost): SplatWasm {
	try {
		wasm = host.createInstance(module).exports as unknown as SplatWasm;
	} catch (e) {
		throw loadError(`the splat selector could not start: ${(e as Error).message}`);
	}
	if (typeof wasm.splat_select !== 'function')
		throw loadError('the splat selector holds no selection call');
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
	const module = wasm as SplatWasm;
	const source = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
	new Uint8Array(module.memory.buffer, at, array.byteLength).set(source);
}

/** Reads bytes from the module's memory at `at` into a typed array. */
function readBytes(at: number, array: ArrayBufferView): void {
	const module = wasm as SplatWasm;
	const target = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
	target.set(new Uint8Array(module.memory.buffer, at, array.byteLength));
}

/** The number of 64-bit floats in a call's parameter block. */
const PARAMS = 12;

/**
 * The state that this worker keeps for a selector, which it makes at the first task that names it.
 * A selector whose chunk count grows keeps its arrays while they hold the new count, and takes
 * larger ones that double each time they must, so a cloud cut into many chunks does not leave one
 * state's arrays behind for each chunk.
 */
function stateFor(input: SelectInput): SelectState {
	const id = input[INPUT_ID];
	const version = input[INPUT_VERSION];
	const chunks = input[INPUT_CHUNKS];
	const view = input[INPUT_VIEW];
	const kept = states.get(id);
	if (kept && kept.capacity >= chunks) {
		// The caller names a new version when the chunk table changes, so a moved frame keeps the
		// copy that the worker already holds and copies no table.
		if (kept.version === version && kept.chunks === chunks) return kept;
		kept.version = version;
		kept.chunks = chunks;
		writeBytes(kept.table, view.subarray(HEADER, HEADER + chunks * STRIDE));
		return kept;
	}
	const capacity = kept ? Math.max(chunks, kept.capacity * 2) : chunks;
	if (kept) drop(kept);
	const state: SelectState = {
		version,
		chunks,
		capacity,
		params: alloc(PARAMS * FLOAT_BYTES),
		table: alloc(capacity * STRIDE * 4),
		counts: alloc(capacity * 4),
		distances: alloc(capacity * 4),
		levels: alloc(capacity),
		order: alloc(capacity * 4),
		scratch: alloc(capacity * 4),
	};
	writeBytes(state.table, view.subarray(HEADER, HEADER + chunks * STRIDE));
	states.set(id, state);
	return state;
}

/** Chooses each chunk's count, writes it into the caller's buffer, and answers the total. */
function select(module: SplatWasm, state: SelectState, input: SelectInput): SelectAnswer {
	const chunks = input[INPUT_CHUNKS];
	const numbers = input[INPUT_NUMBERS];
	const view = input[INPUT_VIEW];
	// The parameter block, written in place so a call makes no array.
	const params = new Float64Array(module.memory.buffer, state.params, PARAMS);
	params[0] = chunks;
	params[1] = numbers[CALL_BUDGET] as number;
	params[2] = numbers[CALL_EYE] as number;
	params[3] = numbers[CALL_EYE + 1] as number;
	params[4] = numbers[CALL_EYE + 2] as number;
	params[5] = view[CLOUD_RADIUS] as number;
	params[6] = state.table;
	params[7] = state.counts;
	params[8] = state.distances;
	params[9] = state.levels;
	params[10] = state.order;
	params[11] = state.scratch;
	const total = module.splat_select(state.params);
	// The counts follow the chunk table in the buffer that the sketch reads.
	if (shared(view)) {
		const offset = (HEADER + chunks * STRIDE) * 4;
		readBytes(state.counts, new Float32Array(view.buffer, offset, chunks));
		return [total];
	}
	const copy = new Float32Array(chunks);
	readBytes(state.counts, copy);
	return [total, copy];
}

/**
 * Runs one call. The engine calls this once for each task, with the compiled WebAssembly module
 * that the task names.
 */
export function run(
	input: unknown,
	modules: (name: string) => WebAssembly.Module,
	host: TaskHost,
): { output: SelectAnswer } {
	const request = input as SelectInput | DropInput | StartInput;
	if (request[INPUT_OP] === 'drop') {
		const id = request[INPUT_ID];
		const state = states.get(id);
		if (state) {
			drop(state);
			states.delete(id);
		}
		return { output: [0] };
	}
	const module = wasm ?? start(modules('splats'), host);
	if (request[INPUT_OP] === 'start') return { output: [0] };
	const state = stateFor(request);
	return { output: select(module, state, request) };
}
