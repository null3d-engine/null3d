// A worker thread of the audit command. It measures each base color map that its pool sends, one at
// a time.
import { parentPort } from 'node:worker_threads';
import { measureImage } from './audit-image.js';

/** @import { MeasureJob } from './audit-image.js' */

const port = /** @type {import('node:worker_threads').MessagePort} */ (parentPort);

port.on('message', async (/** @type {{ id: number, job: MeasureJob }} */ { id, job }) => {
	try {
		port.postMessage({ id, texture: await measureImage(job) });
	} catch (error) {
		port.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
	}
});
