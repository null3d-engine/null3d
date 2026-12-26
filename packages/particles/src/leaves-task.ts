// The task that prepares the leaves, which the engine runs once in a job worker beside the page's
// setup: it scatters them around their crowns and lets them live for a while, so the first frame
// shows leaves that lie where the wind and the ground gather them.
//
// The task also hands its compiled module back, so the sketch's own thread fetches no second copy.
import type { Task } from '@null3d/engine';
import { H_FIRST, H_PAST, H_STEP, ROUND } from './leaves-layout';

/** The task that `createLeaves` runs. */
export const LEAVES_TASK: Task = {
	name: 'leaves',
	script: new URL('./leaves-task.ts', import.meta.url),
	wasm: [
		{
			name: 'leaves',
			url: new URL('../dist/leaves.wasm', import.meta.url),
			what: "the leaves' motion",
		},
	],
};

/** What the leaves' module exports. */
export interface LeavesExports {
	readonly memory: WebAssembly.Memory;
	leaves_block(floats: number): number;
	leaves_begin(): void;
	leaves_run(last: number): number;
	leaves_rows(): number;
	leaves_near(x: number, y: number, z: number, range: number, most: number): number;
	leaves_mapped(place: number): void;
	leaves_wind(x: number, z: number, time: number): number;
	leaves_changed(): number;
	leaves_draw(time: number): number;
}

/** The leaves as they lie at the first step, and the module that moves them on. */
export interface StartedLeaves {
	readonly block: Float32Array;
	readonly module: WebAssembly.Module;
}

/** The steps of one call. The browser swaps in its faster code between two calls. */
const STEPS_PER_CALL = 8;

/** Prepares the leaves of a block. */
export function run(
	input: unknown,
	wasm: (name: string) => WebAssembly.Module,
): { output: StartedLeaves; transfer: Transferable[] } {
	const block = input as Float32Array;
	const module = wasm('leaves');
	const leaves = new WebAssembly.Instance(module, {}).exports as unknown as LeavesExports;
	const at = leaves.leaves_block(block.length);
	new Float32Array(leaves.memory.buffer, at, block.length).set(block);
	leaves.leaves_begin();
	const past = (block[H_PAST] as number) * ROUND;
	const first = block[H_FIRST] as number;
	// The module may grow its memory, so each read takes a view of its own.
	const now = () => new Float32Array(leaves.memory.buffer, at, block.length);
	while ((now()[H_STEP] as number) < first)
		leaves.leaves_run(past + Math.min(first, (now()[H_STEP] as number) + STEPS_PER_CALL));
	block.set(now());
	return { output: { block, module }, transfer: [block.buffer as ArrayBuffer] };
}
