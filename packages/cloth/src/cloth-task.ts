// The task that moves the cloth, which the engine runs in a job worker beside the frames. The
// worker copies the sketch's block into the add-on's WebAssembly, runs the steps that the block asks
// for, and copies back the numbers that changed. The module keeps no state between two requests, so
// any worker can take the next one.
//
// The module runs on its own in the worker: it imports the layout, which holds numbers alone, and
// the engine by type alone.
import type { Task } from '@null3d/engine';
import { H_LIVE_AT } from './layout';

/** The task that a frame's request runs. */
export const CLOTH_TASK: Task = {
	name: 'cloth',
	script: new URL('./cloth-task.ts', import.meta.url),
	wasm: [
		{
			name: 'cloth',
			url: new URL('../dist/cloth.wasm', import.meta.url),
			what: "the cloth's solver",
		},
	],
};

/** What the add-on's WebAssembly exports. */
interface ClothExports {
	readonly memory: WebAssembly.Memory;
	cloth_block(floats: number): number;
	cloth_run(): void;
}

/** The module, started once in each worker that runs the task. */
let started: ClothExports | undefined;

/** Runs a request: the block, which the worker writes in place or gives back. */
export function run(
	input: unknown,
	wasm: (name: string) => WebAssembly.Module,
): { output: Float32Array | null; transfer?: Transferable[] } {
	const block = input as Float32Array;
	started ??= new WebAssembly.Instance(wasm('cloth'), {}).exports as unknown as ClothExports;
	const at = started.cloth_block(block.length) / 4;
	new Float32Array(started.memory.buffer, at * 4, block.length).set(block);
	started.cloth_run();
	const live = block[H_LIVE_AT] as number;
	// The solver may have grown its memory, so the answer takes a view of its own.
	block.set(new Float32Array(started.memory.buffer, (at + live) * 4, block.length - live), live);
	// A page that is not isolated has no such class, and takes the block back.
	if (typeof SharedArrayBuffer !== 'undefined' && block.buffer instanceof SharedArrayBuffer)
		return { output: null };
	return { output: block, transfer: [block.buffer] };
}
