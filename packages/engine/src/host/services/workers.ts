// The thread's worker constructor. The files beside this one name the workers' scripts: the page's in
// page-workers.ts, and each worker that the sketch can start too in a file of its own.

/** The worker constructor that the current thread holds. */
export function workerConstructor(): typeof Worker {
	return (globalThis as unknown as { Worker: typeof Worker }).Worker;
}

/** Runs `action` with `worker` as the thread's worker constructor, then restores the previous one. */
export function withWorkerConstructor<T>(worker: typeof Worker, action: () => T): T {
	const scope = globalThis as unknown as { Worker: typeof Worker };
	const previous = scope.Worker;
	scope.Worker = worker;
	try {
		return action();
	} finally {
		scope.Worker = previous;
	}
}
