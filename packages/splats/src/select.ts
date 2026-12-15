// The sketch's side of the selection: a buffer of chunks for the task, and the call that asks a job
// worker which splats draw. The selection and its distance sort run in the add-on's WebAssembly
// module in the worker (hard rule 42), so a frame's loop over chunks runs in Rust. The buffer is
// shared where the page allows it, so a call copies nothing but the few numbers of its answer and
// the counts. The task writes the counts into the buffer, which the sketch reads straight from it,
// so no count crosses a message on a page with shared memory and a call allocates no array.
import { runTask, type Task } from '@null3d/engine';
import { assetUrl } from '@null3d/engine/host/services/url';
import type { SplatChunk } from './chunks';
import {
	BUDGET,
	CALL_BUDGET,
	CALL_EYE,
	CALL_NUMBERS,
	CHUNK_COUNT,
	CLOUD_RADIUS,
	type DropInput,
	EYE,
	HEADER,
	type SelectAnswer,
	type SelectInput,
	STRIDE,
	type StartInput,
	selectInput,
} from './select-task';

/** What the selection needs of a chunk: its bounds and its count, before its data arrives. */
export type ChunkBounds = Pick<SplatChunk, 'center' | 'radius' | 'count'>;

/** The task that chooses the splats: its module, and the WebAssembly module that it calls. */
export const SELECT_TASK: Task = {
	name: 'splats-select',
	script: assetUrl('./select-task.ts'),
	wasm: [
		{
			name: 'splats',
			url: assetUrl('../dist/splats.wasm'),
			what: 'the splat selector',
		},
	],
};

/** The input that starts the task's module in a worker. */
const START: StartInput = ['start'];

/** The task's start while it runs, which the next selection follows. */
let starting: Promise<void> | undefined;

/**
 * Starts the selection task before the first selection: the engine's task loader, the selector's
 * WebAssembly, the job workers and the task's module load while the cloud downloads and its draw
 * is set up. The next selection follows the start, so it goes to the worker that holds the task
 * already, and not to a second worker that would load it again.
 */
export function startSelectTask(): void {
	if (starting) return;
	const run: Promise<void> = runTask(SELECT_TASK, START).then(
		() => undefined,
		// A start that fails stays quiet: the selection that follows fails the same way and says why.
		() => undefined,
	);
	starting = run;
	void run.then(() => {
		if (starting === run) starting = undefined;
	});
}

/** One selector's number each, so a worker keeps each selector's arrays apart. */
let lastId = 0;
/** A number for each buffer of a selector, so a worker copies the chunk table again. */
let lastVersion = 0;

/** The buffer that the selection task reads, and the call that fills and sends it. */
export class SplatSelector {
	private readonly view: Float32Array;
	/** The task's input, which keeps its shape so a call makes no object. */
	private readonly input: SelectInput;
	/** The input's numbers, which each call writes: the budget and the camera. */
	private readonly numbers = new Float64Array(CALL_NUMBERS);
	/** How many splats draw of each chunk, which the task writes in the shared buffer. */
	readonly counts: Float32Array;
	/** This selector's number, which a grown cloud hands to its next selector. */
	readonly id: number;

	/**
	 * Makes the buffer of `chunks`, which stays the same while they do. `previousId` names the
	 * selector that this one replaces when a cloud grows, so the worker keeps its arrays while
	 * they hold the new chunk count.
	 */
	constructor(chunks: readonly ChunkBounds[], previousId?: number) {
		const floats = HEADER + chunks.length * STRIDE + chunks.length;
		const buffer =
			typeof SharedArrayBuffer === 'undefined'
				? new ArrayBuffer(floats * 4)
				: new SharedArrayBuffer(floats * 4);
		this.view = new Float32Array(buffer);
		this.id = previousId ?? ++lastId;
		this.input = selectInput({
			id: this.id,
			version: ++lastVersion,
			chunks: chunks.length,
			numbers: this.numbers,
			view: this.view,
		});
		this.view[CHUNK_COUNT] = chunks.length;
		this.view[CLOUD_RADIUS] = cloudRadiusOf(chunks);
		this.counts = this.view.subarray(HEADER + chunks.length * STRIDE, floats);
		chunks.forEach((chunk, i) => {
			const at = HEADER + i * STRIDE;
			this.view[at] = chunk.center[0];
			this.view[at + 1] = chunk.center[1];
			this.view[at + 2] = chunk.center[2];
			this.view[at + 3] = chunk.radius;
			// Each level keeps a fraction of the chunk: all of it, a half, a quarter, an eighth.
			for (let level = 0; level < 4; level++)
				this.view[at + 4 + level] = Math.ceil(chunk.count / 2 ** level);
		});
	}

	/**
	 * Asks a job worker which splats draw from `eye`, with `budget` splats at most. The answer's
	 * promise settles when the worker has filled `counts` and `total`. Without shared memory, the
	 * caller writes the answer's counts into `counts`.
	 */
	select(eye: ArrayLike<number>, budget: number): Promise<SelectAnswer> {
		this.view[BUDGET] = budget;
		this.view[EYE] = eye[0] as number;
		this.view[EYE + 1] = eye[1] as number;
		this.view[EYE + 2] = eye[2] as number;
		this.numbers[CALL_BUDGET] = budget;
		this.numbers[CALL_EYE] = eye[0] as number;
		this.numbers[CALL_EYE + 1] = eye[1] as number;
		this.numbers[CALL_EYE + 2] = eye[2] as number;
		if (starting) return starting.then(() => runTask<SelectAnswer>(SELECT_TASK, this.input));
		return runTask<SelectAnswer>(SELECT_TASK, this.input);
	}

	/**
	 * Frees this selector's arrays in the worker. A cloud's next selector takes them, or a later
	 * cloud does, so a page that makes and frees clouds does not grow the module's memory.
	 */
	drop(): void {
		const input: DropInput = ['drop', this.id];
		void runTask<SelectAnswer>(SELECT_TASK, input).catch(() => undefined);
	}
}

/**
 * The radius of a sphere that holds the cloud: the farthest chunk's own radius from the cloud's
 * center. The selection measures distance in this size, so a finer cut does not thin the view.
 */
function cloudRadiusOf(chunks: readonly ChunkBounds[]): number {
	if (chunks.length === 0) return 0;
	let x = 0;
	let y = 0;
	let z = 0;
	for (const chunk of chunks) {
		x += chunk.center[0];
		y += chunk.center[1];
		z += chunk.center[2];
	}
	x /= chunks.length;
	y /= chunks.length;
	z /= chunks.length;
	let radius = 0;
	for (const chunk of chunks) {
		const dx = chunk.center[0] - x;
		const dy = chunk.center[1] - y;
		const dz = chunk.center[2] - z;
		radius = Math.max(radius, Math.sqrt(dx * dx + dy * dy + dz * dz) + chunk.radius);
	}
	return radius;
}
