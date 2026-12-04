// Three levels of detail of one model that read one texture set through different triangles, as
// an index-only simplifier makes them: every level keeps the same vertices and texture
// coordinates, and each lower level draws round islands with fewer triangles. The asset tool
// optimizes the three in one run into one texture set, and the engine loads that set once for
// all three. `packages/cli/src/assets/optimize.test.ts` writes the outputs and holds their bytes,
// and `tests/pages/sketches/shared-textures-sketch.ts` loads them.
import { encodePng } from '../../packages/cli/src/png.js';
import { GltfBuilder } from '../pages/lib/gltf-files.ts';

/** The tool's outputs, from the repository's root. */
export const SHARED_LEVELS = {
	folder: 'tests/pages/assets/models/optimized/shared-levels',
	/** The level files in the folder, the finest first. */
	levels: ['chair-lod0.glb', 'chair-lod1.glb', 'chair-lod2.glb'],
	/** The texture files of the outputs, which every level names. */
	textures: 'tests/pages/assets/models/optimized/shared-levels/textures',
} as const;

/** The side of each map. */
const SIDE = 512;

/** Round UV islands on a black gutter, each with its base color. */
const ISLANDS = [
	{ u: 0.27, v: 0.27, r: 0.2, color: [200, 130, 70] },
	{ u: 0.72, v: 0.3, r: 0.22, color: [80, 150, 200] },
	{ u: 0.5, v: 0.74, r: 0.21, color: [170, 170, 80] },
] as const;

/** Vertices on the rim of each island at the finest level, which each lower level halves. */
const RIM = 48;

/** A map of the islands: `inside` gives a texel's color within an island, and the gutter is black. */
function islandMap(inside: (island: (typeof ISLANDS)[number], x: number, y: number) => number[]) {
	const data = new Uint8Array(SIDE * SIDE * 4);
	for (let y = 0; y < SIDE; y++)
		for (let x = 0; x < SIDE; x++) {
			const at = (y * SIDE + x) * 4;
			data.set([0, 0, 0, 255], at);
			for (const island of ISLANDS)
				if (Math.hypot(x / SIDE - island.u, y / SIDE - island.v) < island.r)
					data.set([...inside(island, x, y), 255], at);
		}
	return encodePng({ width: SIDE, height: SIDE, data });
}

/** The three maps of the set: base color with a little grain, a flat normal map, and ORM. */
function maps() {
	return {
		base: islandMap(({ color }, x, y) => {
			const shade = 0.85 + 0.15 * (((x * 7 + y * 13) % 16) / 15);
			return color.map((c) => Math.round(c * shade));
		}),
		normal: islandMap(() => [128, 128, 255]),
		orm: islandMap(() => [255, 180, 0]),
	};
}

/** The three level files, the finest first. */
export function sharedLevelGlbs(): Uint8Array[] {
	const { base, normal, orm } = maps();
	const positions: number[] = [];
	const normals: number[] = [];
	const uvs: number[] = [];
	ISLANDS.forEach(({ u, v, r }, k) => {
		const corner = (x: number, y: number, s: number, t: number) => {
			positions.push(k * 0.5 + x * 0.2, y * 0.2, 0);
			normals.push(0, 0, 1);
			uvs.push(s, t);
		};
		corner(0, 0, u, v);
		for (let j = 0; j < RIM; j++) {
			const a = (j / RIM) * Math.PI * 2;
			corner(Math.cos(a), Math.sin(a), u + 0.98 * r * Math.cos(a), v + 0.98 * r * Math.sin(a));
		}
	});
	return [1, 2, 4].map((step, level) => {
		const b = new GltfBuilder();
		b.json.asset.generator = 'null3D asset tool tests';
		const map = (name: string, png: Uint8Array) => {
			const image = b.json.images.push({ name, mimeType: 'image/png', bufferView: b.view(png) });
			return b.json.textures.push({ source: image - 1 }) - 1;
		};
		b.json.images = [];
		b.json.textures = [];
		const material = b.material({
			name: 'chair',
			pbrMetallicRoughness: {
				baseColorTexture: { index: map('base', base) },
				metallicRoughnessTexture: { index: map('orm', orm) },
			},
			normalTexture: { index: map('normal', normal) },
			occlusionTexture: { index: 1 },
		});
		const indices: number[] = [];
		ISLANDS.forEach((_, k) => {
			const centre = k * (RIM + 1);
			for (let j = 0; j < RIM; j += step)
				indices.push(centre, centre + 1 + j, centre + 1 + ((j + step) % RIM));
		});
		const mesh = b.mesh(
			[
				{
					attributes: {
						POSITION: b.positions(new Float32Array(positions)),
						NORMAL: b.accessor(new Float32Array(normals), 3),
						TEXCOORD_0: b.accessor(new Float32Array(uvs), 2),
					},
					indices: b.accessor(new Uint16Array(indices), 1),
					material,
				},
			],
			`chair_lod${level}`,
		);
		b.node({ name: `Chair LOD${level}`, mesh });
		return b.glb();
	});
}
