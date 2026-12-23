// Packs the ten scanned surfaces from Poly Haven that the island's town shares: plaster, rubble,
// roof tiles, fan cobbles, asphalt, limestone, painted boards, bare boards, flagstones and soil under
// trees, in that order. The first array holds each surface's color, with its occlusion in alpha. The
// second holds the normal's two leading parts and the roughness.
//
// Run: bun tools/samples/surfaces/island-town.ts <folder of the Poly Haven sets> <output folder>
//
// Encoding takes minutes. The name of one array after the folders builds that array alone, so the two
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
	'beige_wall_002',
	'distressed_painted_planks',
	'weathered_planks',
	'pavement_02',
	'forrest_ground_01',
] as const;

/** A layer's side, in texels. */
const SIZE = 1024;

/** The arrays: each one's channels and how it encodes. */
const ARRAYS: Readonly<Record<string, { channels: Channels; codec: Codec }>> = {
	'town-color': {
		channels: [
			['color.jpg', 'r'],
			['color.jpg', 'g'],
			['color.jpg', 'b'],
			['arm.jpg', 'r'],
		],
		codec: { format: 'etc1s', srgb: true, quality: 200 },
	},
	'town-detail': {
		channels: [
			['normal.png', 'r'],
			['normal.png', 'g'],
			['arm.jpg', 'g'],
			['arm.jpg', 'r'],
		],
		codec: { format: 'uastc', srgb: false, quality: 3 },
	},
};

const [from, to, only] = process.argv.slice(2);
if (!from || !to) throw new Error('give the folder of the Poly Haven sets and the output folder');
mkdirSync(to, { recursive: true });
const basis = await loadEncoder();
for (const [name, { channels, codec }] of Object.entries(ARRAYS)) {
	if (only && name !== only) continue;
	const images = SURFACES.map((set) =>
		packLayer(
			channels.map(([file, plane]) => [join(from, set, file), plane] as const),
			SIZE,
		),
	);
	const file = encodeLayers(basis, images, codec);
	writeFileSync(join(to, `${name}.ktx2`), file);
	console.log(`${name}.ktx2: ${(file.length / 1e6).toFixed(2)} MB`);
}
