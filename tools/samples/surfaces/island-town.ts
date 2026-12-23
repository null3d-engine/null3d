// Packs the nine scanned surfaces from Poly Haven that the island's town shares: plaster, rubble,
// roof tiles, fan cobbles, asphalt, painted boards, bare boards, flagstones and soil under
// trees, in that order. The first array holds each surface's color. The second holds the normal's two
// leading parts, one in the color planes and one in alpha, since the small format keeps those two
// apart and would blur them together in one. The third, at half the side, holds the roughness and
// the occlusion in the same way, which change slowly over a surface.
//
// Run: bun tools/samples/surfaces/island-town.ts <folder of the Poly Haven sets> <output folder>
//
// Encoding takes minutes. The name of one array after the folders builds that array alone, so they
// can run side by side.
//
// Each set is a folder with the maps `color.jpg`, `normal.png` (OpenGL) and `arm.jpg`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEncoder } from '../../../packages/cli/src/assets/encoder.js';
import { type Channels, type Codec, encodeLayers, packLayer } from './layers';

/** The surfaces, in the order of the arrays' layers. */
const SURFACES = [
	'white_stucco',
	'medieval_blocks_05',
	'clay_roof_tiles_02',
	'floor_pattern_02',
	'asphalt_02',
	'distressed_painted_planks',
	'weathered_planks',
	'pavement_02',
	'forrest_ground_01',
] as const;

/** The arrays: each one's side in texels, its channels and how it encodes. */
const ARRAYS: Readonly<Record<string, { size: number; channels: Channels; codec: Codec }>> = {
	'town-color': {
		size: 1024,
		channels: [
			['color.jpg', 'r'],
			['color.jpg', 'g'],
			['color.jpg', 'b'],
		],
		codec: { format: 'etc1s', srgb: true, quality: 200 },
	},
	'town-normal': {
		size: 1024,
		channels: [
			['normal.png', 'r'],
			['normal.png', 'r'],
			['normal.png', 'r'],
			['normal.png', 'g'],
		],
		codec: { format: 'etc1s', srgb: false, quality: 255 },
	},
	'town-rough': {
		size: 512,
		channels: [
			['arm.jpg', 'g'],
			['arm.jpg', 'g'],
			['arm.jpg', 'g'],
			['arm.jpg', 'r'],
		],
		codec: { format: 'etc1s', srgb: false, quality: 200 },
	},
};

const [from, to, only] = process.argv.slice(2);
if (!from || !to) throw new Error('give the folder of the Poly Haven sets and the output folder');
mkdirSync(to, { recursive: true });
const basis = await loadEncoder();
for (const [name, { size, channels, codec }] of Object.entries(ARRAYS)) {
	if (only && name !== only) continue;
	const images = SURFACES.map((set) =>
		packLayer(
			channels.map(([file, plane]) => [join(from, set, file), plane] as const),
			size,
		),
	);
	const file = encodeLayers(basis, images, codec);
	writeFileSync(join(to, `${name}.ktx2`), file);
	console.log(`${name}.ktx2: ${(file.length / 1e6).toFixed(2)} MB`);
}
