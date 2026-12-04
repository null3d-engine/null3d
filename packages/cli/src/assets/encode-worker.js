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
	async (
		/** @type {{ id: number, job: TextureJob | import('./encoder-pool.js').KeyJob }} */ message,
	) => {
		const { id, job } = message;
		try {
			if ('key' in job) {
				port.postMessage({ id, texture: pixelsKey(job.bytes) });
				return;
			}
			const texture = await encodeTexture(job);
			port.postMessage({ id, texture }, [/** @type {ArrayBuffer} */ (texture.ktx2.buffer)]);
		} catch (error) {
			port.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
		}
	},
);
