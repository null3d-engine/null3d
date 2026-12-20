// The limits on stopping an engine from its page, the wait that keeps them, and the words that end
// the job system in the engine's shared memory.

import { clearTimeout, setTimeout } from '../host/services/timers';
import { MemoryViews } from '../shared/memory-views';

/**
 * How long stopping the engine waits for its job workers and the sketch worker to stop. A thread
 * that has not answered by then could still run in the engine's memory, so the page keeps no memory
 * for the next engine after such a stop (D-98). The worker that keeps the canvas has a limit of its
 * own, `DRAWING_STOP_LIMIT_MS`.
 */
export const STOP_TIMEOUT_MS = 2_000;

/**
 * How long stopping the engine waits for the worker that keeps the canvas. On WebGL2 its answer
 * waits for the GPU to finish the frames that it was given, which took up to 2.8 s on CI's
 * SwiftShader. This limit is more than ten times that. A worker that has not answered by then, as on
 * a hung GPU, ends, and no engine can draw on its canvas again.
 */
export const DRAWING_STOP_LIMIT_MS = 30_000;

/** Resolves once `work` settles, or after `ms`, whichever comes first: true when `work` settled. */
export async function settleWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const settled = await Promise.race([
		work.then(
			() => true,
			() => true,
		),
		new Promise<boolean>((resolve) => {
			timer = setTimeout(() => resolve(false), ms);
		}),
	]);
	clearTimeout(timer);
	return settled;
}

/**
 * Sets the job system's stop flag at the address `stop`, then wakes every job worker that waits for
 * work at the address `wake`. The core's `jobsStopAddress` and `jobsWakeAddress` give both.
 */
export function stopJobWorkersAt(memory: WebAssembly.Memory, wake: number, stop: number): void {
	if (wake === 0 || stop === 0) return;
	const views = new MemoryViews(memory);
	const flag = views.view(Uint8Array, stop, 1);
	if (Atomics.load(flag, 0) !== 0) return;
	Atomics.store(flag, 0, 1);
	const word = views.view(Int32Array, wake, 1);
	Atomics.add(word, 0, 1);
	Atomics.notify(word, 0);
}
