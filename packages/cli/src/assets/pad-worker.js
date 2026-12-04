// A worker thread of the pad command. It pads each image that its pool sends, one at a time, and
// hands back the new file without a copy.
import { parentPort } from 'node:worker_threads';
import { padImageFile } from './pad-image.js';

/** @import { PadJob } from './pad-image.js' */

const port = /** @type {import('node:worker_threads').MessagePort} */ (parentPort);

port.on('message', async (/** @type {{ id: number, job: PadJob }} */ { id, job }) => {
	try {
		const texture = await padImageFile(job);
		port.postMessage(
			{ id, texture },
			texture.bytes ? [/** @type {ArrayBuffer} */ (texture.bytes.buffer)] : [],
		);
	} catch (error) {
		port.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
	}
});
