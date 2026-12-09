// A worker thread of the texture audit. It audits each texture that its pool sends, one at a time.
import { parentPort } from 'node:worker_threads';
import { measureTexture } from './texture-audit-image.js';

/** @import { TextureAuditJob } from './texture-audit-image.js' */

const port = /** @type {import('node:worker_threads').MessagePort} */ (parentPort);

port.on('message', async (/** @type {{ id: number, job: TextureAuditJob }} */ { id, job }) => {
	try {
		port.postMessage({ id, texture: await measureTexture(job) });
	} catch (error) {
		port.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
	}
});
