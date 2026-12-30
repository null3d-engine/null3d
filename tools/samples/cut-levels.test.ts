import { expect, setDefaultTimeout, test } from 'bun:test';
import { cutCover } from '../../packages/cli/src/assets/cut-levels.js';
import { decodeKtx2, encodePixels } from '../../packages/cli/src/assets/encoder.js';
import { scaledBudget } from '../../tests/lib/run-budget';
import { writeGlb } from './blender/build';
import { cutModel } from './cut-levels';

setDefaultTimeout(scaledBudget(60_000));

/** A packed model: bytes of geometry, a masked map of thin leaves, and more bytes after it. */
async function model(alphaMode: 'MASK' | 'BLEND') {
	const side = 128;
	const data = new Uint8Array(side * side * 4).fill(200);
	for (let t = 0; t < side * side; t++) data[t * 4 + 3] = (t % side) % 16 < 3 ? 255 : 0;
	const map = await encodePixels({ width: side, height: side, data }, 'color', 'etc1s');
	const [before, after] = [Uint8Array.of(1, 2, 3, 4), Uint8Array.of(5, 6, 7, 8, 9)];
	const second = 4 + map.length + ((4 - (map.length % 4)) % 4);
	const bin = new Uint8Array(second + after.length);
	bin.set(before, 0);
	bin.set(map, 4);
	bin.set(after, second);
	const packed = { buffer: 0, byteOffset: second, byteLength: after.length };
	const json = {
		buffers: [{ byteLength: bin.length }],
		bufferViews: [
			{ buffer: 0, byteOffset: 0, byteLength: 4 },
			{ buffer: 0, byteOffset: 4, byteLength: map.length },
			{ buffer: 1, byteLength: 20, extensions: { EXT_meshopt_compression: packed } },
		],
		images: [{ name: 'leaves', bufferView: 1, mimeType: 'image/ktx2' }],
		textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }],
		materials: [{ alphaMode, pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
	};
	return writeGlb(json, bin);
}

/** The bytes of a place in a file's binary chunk. */
function placed(glb: Uint8Array) {
	const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
	const length = view.getUint32(12, true);
	const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
	const read = ({ byteOffset = 0, byteLength }: { byteOffset?: number; byteLength: number }) =>
		glb.slice(28 + length + byteOffset, 28 + length + byteOffset + byteLength);
	return { json, read };
}

test('a packed model gets levels that keep its leaves, and every other byte moves whole', async () => {
	const source = await model('MASK');
	const { glb, lines } = await cutModel(source, ['leaves']);
	const { json, read } = placed(glb);
	const [first, map, last] = json.bufferViews;
	expect([...read(first)]).toEqual([1, 2, 3, 4]);
	// A compressed range, and a KTX2 file, start at a whole number of eight bytes.
	expect(map.byteOffset % 8).toBe(0);
	expect(last.extensions.EXT_meshopt_compression.byteOffset % 8).toBe(0);
	expect([...read(last.extensions.EXT_meshopt_compression)]).toEqual([5, 6, 7, 8, 9]);
	const old = placed(source);
	const before = await decodeKtx2(old.read(old.json.bufferViews[1]), 3);
	expect(cutCover(before, 0.5)).toBe(0);
	expect(cutCover(await decodeKtx2(read(map), 3), 0.5)).toBeGreaterThan(0.1);
	expect(lines).toHaveLength(3);
});

test('a map that no masked material reads is refused', async () => {
	expect(cutModel(await model('BLEND'), ['leaves'])).rejects.toThrow('masked materials alone');
	expect(cutModel(await model('MASK'), ['needles'])).rejects.toThrow('no image needles');
});
