// The engine's worker scripts. Each constructor keeps the literal module address form that
// bundlers read, so every worker is built and shipped as a script of its own.

/** Constructs a job worker with `name`. */
export function jobWorker(name: string): Worker {
	return new Worker(new URL('../../workers/job-worker.ts', import.meta.url), {
		type: 'module',
		name,
	});
}

/** Constructs the page's glTF worker. */
export function gltfWorker(): Worker {
	return new Worker(new URL('../../workers/gltf-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-gltf',
	});
}

/** Constructs the page's panorama worker. */
export function panoramaWorker(): Worker {
	return new Worker(new URL('../../workers/panorama-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-panorama',
	});
}

/** Constructs the page's task worker. */
export function taskWorker(): Worker {
	return new Worker(new URL('../../workers/task-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-tasks',
	});
}

/** Constructs the page's render worker. */
export function renderWorker(): Worker {
	return new Worker(new URL('../../workers/render-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-render',
	});
}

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

/** Constructs the device probe worker. */
export function probeWorker(): Worker {
	return new Worker(new URL('../../workers/probe-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-probe',
	});
}
