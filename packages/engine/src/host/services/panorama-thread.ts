// The panorama worker's script, which the page and the sketch worker can both start. It has a file of its
// own, so a bundler builds no other worker inside the sketch worker for it (page-workers.ts).

/** Constructs the panorama worker. */
export function panoramaWorker(): Worker {
	return new Worker(new URL('../../workers/panorama-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-panorama',
	});
}
