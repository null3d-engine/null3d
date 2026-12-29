// Packs the ten scanned surfaces from Poly Haven that the island's town shares: plaster, rubble,
// roof tiles, fan cobbles, asphalt, painted boards, bare boards, flagstones, soil under trees and a
// rock face, in that order. The first array holds each surface's color. The second holds the
// normal's two leading parts, one in the color planes and one in alpha, since the small format keeps
// those two apart and would blur them together in one. The third, at half the side, holds the
// roughness and the occlusion in the same way, which change slowly over a surface. The
// rubble and the rock are about as rough all over, so their layers hold the height in the
// roughness's place. The fan cobbles are gray basalt in the scan, and take the colors of warm stone.
//
// Run: bun tools/samples/surfaces/island-town.ts <folder of the Poly Haven sets> <output folder>
//
// Encoding takes minutes. The name of one array after the folders builds that array alone, so they
// can run side by side.
//
// Each set is a folder with the maps `color.jpg`, `normal.png` (OpenGL) and `arm.jpg`, and
// `height.png` for a surface with a height.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEncoder } from '../../../packages/cli/src/assets/encoder.js';
import { type Channels, type Codec, encodeLayers, packLayer } from './layers';
import { colorSetts } from './setts';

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
	'marble_cliff_03',
] as const;

/** The surfaces whose height the third array holds, and the heights that become its lowest and highest. */
const HEIGHTS: Readonly<Record<string, readonly [number, number]>> = {
	medieval_blocks_05: [0.34, 0.97],
	marble_cliff_03: [0.36, 0.9],
};

/**
 * The surfaces whose scanned shade is dark even on their open faces, and the shade that becomes full
 * light. Without it, such a surface loses sunlight that nothing keeps from it.
 */
const SHADES: Readonly<Record<string, readonly [number, number]>> = {
	pavement_02: [0, 0.91],
	forrest_ground_01: [0, 0.625],
};

/** The paving whose stones take colors of their own. */
const SETTS = 'floor_pattern_02';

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
const made = mkdtempSync(join(tmpdir(), 'setts-'));
for (const [name, { size, channels, codec }] of Object.entries(ARRAYS)) {
	if (only && name !== only) continue;
	if (name === 'town-color') {
		const map = (file: string) => join(from, SETTS, file);
		const scan = { color: map('color.jpg'), height: map('height.png'), shade: map('arm.jpg') };
		writeFileSync(join(made, 'setts.png'), colorSetts(scan, size));
	}
	const images = SURFACES.map((set) => {
		const shaped = name === 'town-rough';
		const [height, shade] = [shaped && HEIGHTS[set], shaped && SHADES[set]];
		return packLayer(
			channels.map(([file, plane]) => {
				if (height && plane === 'g') return [join(from, set, 'height.png'), 'r', height] as const;
				const map =
					set === SETTS && file === 'color.jpg' ? join(made, 'setts.png') : join(from, set, file);
				return shade && plane === 'r' ? ([map, plane, shade] as const) : ([map, plane] as const);
			}),
			size,
		);
	});
	const file = encodeLayers(basis, images, codec);
	writeFileSync(join(to, `${name}.ktx2`), file);
	console.log(`${name}.ktx2: ${(file.length / 1e6).toFixed(2)} MB`);
}
rmSync(made, { recursive: true });
