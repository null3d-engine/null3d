// GLB files made in code, for demos that load a model from an address in memory: typed arrays
// packed into one binary chunk, and the chunk written beside the glTF JSON.

import { createBlob } from '@null3d/engine/host/services/blob';
import { utf8Encode } from '@null3d/engine/host/services/text';

/** A length rounded up to a whole number of 4-byte words, as GLB chunks and buffer views need. */
const pad = (length: number) => Math.ceil(length / 4) * 4;

/** A buffer view of the binary chunk: always buffer 0. */
export interface GlbView {
	buffer: 0;
	byteOffset: number;
	byteLength: number;
}

/**
 * Packs the arrays one after another into one binary chunk, each on a 4-byte boundary, and gives
 * the chunk with the buffer view of each array, in the arrays' order.
 */
export function packArrays(arrays: readonly ArrayBufferView[]): {
	bin: Uint8Array;
	views: GlbView[];
} {
	const views: GlbView[] = [];
	let length = 0;
	for (const array of arrays) {
		views.push({ buffer: 0, byteOffset: length, byteLength: array.byteLength });
		length = pad(length + array.byteLength);
	}
	const bin = new Uint8Array(length);
	arrays.forEach((array, k) => {
		const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
		bin.set(bytes, (views[k] as GlbView).byteOffset);
	});
	return { bin, views };
}

/** A GLB file of the glTF JSON and its binary chunk. */
export function glb(json: object, bin: Uint8Array): ReturnType<typeof createBlob> {
	const text = utf8Encode(JSON.stringify(json));
	const jsonLength = pad(text.length);
	const out = new Uint8Array(12 + 8 + jsonLength + 8 + bin.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x46546c67, true);
	view.setUint32(4, 2, true);
	view.setUint32(8, out.length, true);
	view.setUint32(12, jsonLength, true);
	view.setUint32(16, 0x4e4f534a, true);
	out.fill(0x20, 20, 20 + jsonLength);
	out.set(text, 20);
	view.setUint32(20 + jsonLength, bin.length, true);
	view.setUint32(24 + jsonLength, 0x004e4942, true);
	out.set(bin, 28 + jsonLength);
	return createBlob([out], { type: 'model/gltf-binary' });
}
