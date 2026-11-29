// A glTF file of two 4096 x 4096 PNG images, loaded twice: once under a 64 MiB budget, which
// refuses the second image with E1416, and once under 256 MiB, which decodes both. The sketch waits
// until every texel is on the GPU and reports each texture's estimate and measured bytes.
import { defineSketch, EngineError } from '@null3d/engine';

const MODEL = new URL('../assets/models/budget/two-4096.gltf', import.meta.url);

/** The code and message of the error that a call throws or rejects with, or 'none'. */
async function failureOf(call: () => unknown): Promise<{ code: string; message: string }> {
	try {
		await call();
	} catch (error) {
		return error instanceof EngineError
			? { code: error.code, message: error.message }
			: { code: String(error), message: String(error) };
	}
	return { code: 'none', message: '' };
}

export default defineSketch(async ({ assets, textures, page }) => {
	const low = await failureOf(() => assets.loadGltf(MODEL, { decodedMemoryMiB: 64 }));
	const high = await assets.loadGltf(MODEL, { decodedMemoryMiB: 256 });
	let sent = false;
	return {
		onUpdate() {
			if (sent || textures.pendingUploads > 0) return;
			sent = true;
			page.post('result', {
				low,
				textures: high.textures.map((texture) => ({
					width: texture.width,
					height: texture.height,
					format: texture.format,
					decodedBytes: texture.decodedBytes,
					bytes: texture.bytes,
				})),
				decodedBytes: textures.decodedBytes,
			});
		},
	};
});
