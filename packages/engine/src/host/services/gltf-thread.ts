// The glTF worker's script, which the page and the sketch worker can both start. It has a file of its
// own, so a bundler builds no other worker inside the sketch worker for it (page-workers.ts).

/** Constructs the glTF worker. */
export function gltfWorker(): Worker {
	return new Worker(new URL('../../workers/gltf-worker.ts', import.meta.url), {
		type: 'module',
		name: 'null3d-gltf',
	});
}
