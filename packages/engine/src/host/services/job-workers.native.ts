// The page's control of the job workers, native side. The job workers are native threads that run
// inside the core, so the host stops them and lets them yield, and no shared word counts them.

import { requireNativeHostHooks } from '../native-hooks.ts';

/** Stops the job workers through the core's own control block. */
export function stopJobWorkers(_memory: WebAssembly.Memory, _slots: Int32Array): void {
	requireNativeHostHooks().stopJobWorkersThroughControlBlock?.();
}

/** True at once: a native thread that the host stops leaves no loop for the page to wait out. */
export function waitForJobWorkersToLeave(_slots: Int32Array, _ms?: number): boolean {
	return true;
}

/** Asks the job workers to yield, and returns the call that ends the request, once. */
export function yieldJobWorkers(_memory: WebAssembly.Memory, _slots: Int32Array): () => void {
	const hooks = requireNativeHostHooks();
	hooks.setJobWorkersYielded?.(true);
	let ended = false;
	return () => {
		if (ended) return;
		ended = true;
		hooks.setJobWorkersYielded?.(false);
	};
}
