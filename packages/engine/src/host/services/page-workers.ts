// The scripts of the workers that only the page starts. A bundler builds the workers that one file
// names one after another, and those of separate files at the same time. The sketch worker and the
// render worker each hold most of the engine, so they share this file, and a build holds one of them
// in memory at a time. A module that a worker runs must not import this file: the bundler would build
// the page's workers again inside that worker. The constructors keep the literal module address form
// that bundlers read.

/** Constructs a job worker with `name`. */
export function jobWorker(name: string): Worker {
	return new Worker(new URL('../../workers/job-worker.ts', import.meta.url), {
		type: 'module',
		name,
	});
}

/** Constructs the page's sketch worker. */
export function sketchWorker(): Worker {
	return new Worker(new URL('../../workers/sketch-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-sketch',
	});
}

/** Constructs the page's render worker. */
export function renderWorker(): Worker {
	return new Worker(new URL('../../workers/render-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-render',
	});
}
