// A worker thread of the texture encoder. It loads the encoder once, then encodes each texture
// that its pool sends, one at a time, and hands back the KTX2 file without a copy. It also gives
// the picture key of each PNG file that the pool sends.
import { parentPort } from 'node:worker_threads';
import { encodeTexture } from './encoder.js';
import { pixelsKey } from './images.js';

/** @import { TextureJob } from './encoder.js' */

const port = /** @type {import('node:worker_threads').MessagePort} */ (parentPort);

port.on(
	'message',
	async (/** @type {{ id: number, job?: TextureJob, png?: Uint8Array }} */ message) => {
		const { id, job, png } = message;
		try {
			if (png) {
				port.postMessage({ id, key: pixelsKey(png) });
				return;
			}
			const texture = await encodeTexture(/** @type {TextureJob} */ (job));
			port.postMessage({ id, texture }, [/** @type {ArrayBuffer} */ (texture.ktx2.buffer)]);
		} catch (error) {
			port.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
		}
	},
);
