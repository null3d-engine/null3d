// The engine's Basis Universal transcoder, for unit tests that read back the asset tool's KTX2
// files as the engine would: each file's header, and any level as RGBA8 texels.
import { decodeKtx2 } from '../../packages/cli/src/assets/encoder.js';

/** The KTX2 file's header fields that the engine reads. */
export function ktx2Header(ktx2: Uint8Array) {
	const view = new DataView(ktx2.buffer, ktx2.byteOffset, ktx2.byteLength);
	return {
		vkFormat: view.getUint32(12, true),
		width: view.getUint32(20, true),
		height: view.getUint32(24, true),
		levels: view.getUint32(40, true),
		supercompression: view.getUint32(44, true),
	};
}

/** A level of a KTX2 file, transcoded to RGBA8, and whether the file holds sRGB colors. */
export async function transcodeLevel(ktx2: Uint8Array, level = 0) {
	const { data, srgb } = await decodeKtx2(ktx2, level);
	return { srgb, out: data };
}
