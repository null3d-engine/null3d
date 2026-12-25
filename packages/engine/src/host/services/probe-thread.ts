// The device probe worker's script, in a file of its own because the device check loads without the
// rest of the page's workers (page-workers.ts).

/** Constructs the device probe worker. */
export function probeWorker(): Worker {
	return new Worker(new URL('../../workers/probe-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-probe',
	});
}
