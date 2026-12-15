// The task that works out the wind's analytic field for the places that a page asks about, which the
// engine runs in a job worker beside the frames. The module starts the add-on's WebAssembly once in
// the worker, copies the request into it, and gives back three numbers for each place: the air's
// velocity across the ground and its rise, which is zero.
//
// The module runs on its own in the worker: the asset URL helper is rewritten at build time and
// the task worker supplies the WebAssembly helper, so the emitted task script carries no imports.
// Its WebAssembly sits beside the package's build, and the task names it.

import type { Task } from '@null3d/engine';
import { assetUrl } from '@null3d/engine/host/services/url';

/**
 * The task that a page's ask runs. Its module is this one, which the build emits as the worker
 * loads it, and its WebAssembly is the add-on's field.
 */
export const FIELD_TASK: Task = {
	name: 'wind-field',
	script: assetUrl('./field-task.ts'),
	wasm: [
		{
			name: 'field',
			url: assetUrl('../dist/wind.wasm'),
			what: "the wind's field",
		},
	],
};

// Mirrors the layout constants in field-layout.ts; a test keeps the two in step. Kept inline so
// the emitted task script carries no imports.
export const COUNT = 0;
export const MAX_PLACES = 5_400;

/** What the add-on's WebAssembly exports. */
interface FieldExports {
	readonly memory: WebAssembly.Memory;
	request(length: number): number;
	probe(): number;
	response(): number;
	response_length(): number;
}

/**
 * One request, which the sketch fills and the worker reads: the count, the settings, the ring and
 * the places, as the layout gives them, then the answer's array, three numbers a place, which the
 * worker writes or gives back. An array, not an object: the worker receives a copy of each input,
 * and V8 gives a copied object a hidden class that it holds only weakly. A full garbage collection
 * with no such object alive frees the class and discards the optimized code that read it. V8 holds
 * an array's hidden class for the life of the page.
 */
export type FieldInput = [request: Float32Array, answer: Float32Array];

/** The place of the request in an input. */
export const INPUT_REQUEST = 0;
/** The place of the answer's array in an input. */
export const INPUT_ANSWER = 1;

/** What the worker gives back: the answer, unless the page shares the memory it wrote. */
interface FieldOutput {
	output: Float32Array | null;
	transfer?: Transferable[];
}

/** The module, started once in each worker that runs the task. */
let started: { exports: FieldExports; floats: Float32Array } | undefined;

/** The WebAssembly helper that the task worker passes to a task. */
interface TaskHost {
	createInstance(
		module: WebAssembly.Module,
		imports?: Record<string, Record<string, unknown>>,
	): WebAssembly.Instance;
}

/** Starts the add-on's WebAssembly, or gives the one that this worker already started. */
function start(
	module: WebAssembly.Module,
	host: TaskHost,
): { exports: FieldExports; floats: Float32Array } {
	if (started) return started;
	const instance = host.createInstance(module, {});
	const exports = instance.exports as unknown as FieldExports;
	started = { exports, floats: new Float32Array(exports.memory.buffer) };
	return started;
}

/** Works out the air at each place in the request, and answers with the velocities. */
export function run(
	input: unknown,
	wasm: (name: string) => WebAssembly.Module,
	host: TaskHost,
): FieldOutput | Promise<FieldOutput> {
	const request = (input as FieldInput)[INPUT_REQUEST];
	const answer = (input as FieldInput)[INPUT_ANSWER];
	const field = start(wasm('field'), host);
	const { exports } = field;
	// The module keeps its buffers and never grows its memory, so its view stays valid. A newer
	// view answers anyway, so a module that grows is read rather than written past.
	if (field.floats.buffer !== exports.memory.buffer)
		field.floats = new Float32Array(exports.memory.buffer);
	const count = request[COUNT] as number;
	if (count > MAX_PLACES)
		throw new Error(
			`the wind field takes ${MAX_PLACES} places in one call, and this call asked for ${count}. Ask fewer places, or ask again in the next frame.`,
		);
	const at = exports.request(request.length * 4);
	if (at === 0)
		throw new Error(
			`the wind field takes ${MAX_PLACES} places in one call, and this call asked for ${count}. Ask fewer places, or ask again in the next frame.`,
		);
	field.floats.set(request, at / 4);
	const status = exports.probe();
	if (status !== 0) throw new Error(`the wind field could not read the request: status ${status}.`);
	const length = exports.response_length();
	answer.set(new Float32Array(exports.memory.buffer, exports.response(), length / 4));
	// A page whose buffer is shared reads the answer where it lies. Any other page gets the answer
	// back, which the engine moves rather than copies.
	if (answer.buffer instanceof SharedArrayBuffer) return { output: null };
	return { output: answer, transfer: [answer.buffer] };
}
