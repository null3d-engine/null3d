// The demo's files, made in code: a painted pot's picture as a PNG file, and the pot at three levels
// of detail as GLB files that name the picture by its address. The asset tool writes one GLB file
// per level beside KTX2 texture files that every level names, and those share the same way.
import { hash01 } from '../lib/compare-scene';

/** The picture's side, in pixels. */
const SIDE = 1024;
/** The pot's height, in meters. */
export const HEIGHT = 1.4;

/** The pot's radius at a height from 0 at its foot to 1 at its lip, in meters. */
const radiusAt = (h: number): number =>
	0.2 +
	0.32 * Math.sin(Math.PI * Math.min(h / 0.88, 1)) ** 1.4 +
	0.1 * Math.max(0, h - 0.82) ** 0.6;

/** A color from 0 to 1 per channel. */
type Rgb = readonly [number, number, number];
const CLAY: Rgb = [0.71, 0.36, 0.2];
const GLAZE: Rgb = [0.08, 0.06, 0.05];
const CREAM: Rgb = [0.93, 0.84, 0.66];

/** The color of the picture at u around the pot and v down it, both from 0 to 1. */
function paint(u: number, v: number): Rgb {
	const wave = 0.47 + 0.045 * Math.sin(2 * Math.PI * 9 * u);
	if (Math.abs(v - wave) < 0.012) return CREAM;
	if ((v > 0.4 && v < 0.415) || (v > 0.53 && v < 0.545)) return GLAZE;
	if (v < 0.12 || (v > 0.78 && v < 0.84)) return GLAZE;
	// Leaves stand in a ring on the shoulder: each a pointed oval around its own center.
	const leaf = ((u * 14) % 1) - 0.5;
	const across = leaf / Math.max(0.05, 0.42 * Math.sin((Math.PI * (v - 0.22)) / 0.13));
	if (v > 0.22 && v < 0.35 && Math.abs(across) < 1) return Math.abs(leaf) < 0.02 ? CLAY : GLAZE;
	return CLAY;
}

/** The pot's picture, as a PNG file. */
export async function picture(): Promise<Blob> {
	const pixels = new Uint8ClampedArray(SIDE * SIDE * 4);
	for (let y = 0; y < SIDE; y++)
		for (let x = 0; x < SIDE; x++) {
			const color = paint((x + 0.5) / SIDE, (y + 0.5) / SIDE);
			// A fine grain, the same in every run, keeps the fired clay from looking flat.
			const grain = 0.94 + 0.06 * hash01(x, y);
			const at = (y * SIDE + x) * 4;
			for (let c = 0; c < 3; c++) pixels[at + c] = 255 * (color[c] as number) * grain;
			pixels[at + 3] = 255;
		}
	const canvas = new OffscreenCanvas(SIDE, SIDE);
	canvas.getContext('2d')?.putImageData(new ImageData(pixels, SIDE, SIDE), 0, 0);
	return canvas.convertToBlob({ type: 'image/png' });
}

/** One level of the pot: its segments around and its rows up. */
export interface Level {
	segments: number;
	rows: number;
}

/** The triangles of a level. */
export const triangles = ({ segments, rows }: Level): number => segments * rows * 2;

/** A GLB file of one level of the pot, whose material names the picture at `image`. */
export function levelFile({ segments, rows }: Level, image: string): Blob {
	const count = (segments + 1) * (rows + 1);
	const positions = new Float32Array(count * 3);
	const normals = new Float32Array(count * 3);
	const uvs = new Float32Array(count * 2);
	let widest = 0;
	for (let row = 0, k = 0; row <= rows; row++) {
		const h = row / rows;
		const r = radiusAt(h);
		const slope = (radiusAt(Math.min(1, h + 1e-3)) - radiusAt(Math.max(0, h - 1e-3))) / 2e-3;
		const flat = Math.hypot(HEIGHT, slope);
		widest = Math.max(widest, r);
		for (let s = 0; s <= segments; s++, k++) {
			const angle = (2 * Math.PI * s) / segments;
			const [c, n] = [Math.cos(angle), Math.sin(angle)];
			positions.set([r * c, h * HEIGHT, r * n], k * 3);
			normals.set([(HEIGHT * c) / flat, -slope / flat, (HEIGHT * n) / flat], k * 3);
			uvs.set([s / segments, 1 - h], k * 2);
		}
	}
	const indices = new Uint16Array(segments * rows * 6);
	for (let row = 0, k = 0; row < rows; row++)
		for (let s = 0; s < segments; s++, k += 6) {
			const a = row * (segments + 1) + s;
			const b = a + segments + 1;
			indices.set([a, b, a + 1, a + 1, b, b + 1], k);
		}
	const parts = [positions, normals, uvs, indices];
	const offsets = parts.map((_, k) => parts.slice(0, k).reduce((sum, p) => sum + p.byteLength, 0));
	const bin = new Uint8Array(pad(parts.reduce((sum, part) => sum + part.byteLength, 0)));
	for (const [k, part] of parts.entries()) bin.set(new Uint8Array(part.buffer), offsets[k]);
	const view = (k: number, target: number) => ({
		buffer: 0,
		byteOffset: offsets[k],
		byteLength: (parts[k] as ArrayBufferView).byteLength,
		target,
	});
	const json = {
		asset: { version: '2.0' },
		scene: 0,
		scenes: [{ nodes: [0] }],
		nodes: [{ mesh: 0 }],
		meshes: [
			{
				primitives: [
					{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 },
				],
			},
		],
		materials: [
			{
				pbrMetallicRoughness: {
					baseColorTexture: { index: 0 },
					metallicFactor: 0,
					roughnessFactor: 0.45,
				},
				doubleSided: true,
			},
		],
		textures: [{ source: 0, sampler: 0 }],
		samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 33071 }],
		images: [{ uri: image }],
		buffers: [{ byteLength: bin.byteLength }],
		bufferViews: [view(0, 34962), view(1, 34962), view(2, 34962), view(3, 34963)],
		accessors: [
			{
				bufferView: 0,
				componentType: 5126,
				count,
				type: 'VEC3',
				min: [-widest, 0, -widest],
				max: [widest, HEIGHT, widest],
			},
			{ bufferView: 1, componentType: 5126, count, type: 'VEC3' },
			{ bufferView: 2, componentType: 5126, count, type: 'VEC2' },
			{ bufferView: 3, componentType: 5123, count: indices.length, type: 'SCALAR' },
		],
	};
	return glb(new TextEncoder().encode(JSON.stringify(json)), bin);
}

/** A length rounded up to a whole number of 4-byte words, as GLB chunks need. */
const pad = (length: number) => Math.ceil(length / 4) * 4;

/** A GLB file of a JSON chunk and a binary chunk. */
function glb(text: Uint8Array, bin: Uint8Array): Blob {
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
	return new Blob([out], { type: 'model/gltf-binary' });
}
