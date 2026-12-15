// The sketch worker's script. The constructor keeps the literal module address form that bundlers
// read, so the worker is built and shipped as a script of its own.

/** Constructs the page's sketch worker. */
export function sketchWorker(): Worker {
	return new Worker(new URL('../../workers/sketch-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-sketch',
	});
}
