// Packs a scanned bark from Poly Haven into the one tiled picture that the Creek scene's maples wear
// close to the camera: the bark's color, with its height in alpha.
//
// Run: bun tools/samples/surfaces/maple-bark.ts <folder of the Poly Haven maps> <output folder>
//
// The folder holds the 1K JPG maps of Japanese Sycamore. It needs ffmpeg, which reads the maps.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEncoder } from '../../../packages/cli/src/assets/encoder.js';
import { type Channels, encodeLayers, packLayer } from './layers';

/** The picture's size, which keeps the scan's shape: twice as high as it is wide. */
const SIZE = [512, 1024] as const;

if (import.meta.main) {
	const [from, to] = process.argv.slice(2);
	if (!from || !to) throw new Error('give the folder of the Poly Haven maps and the output folder');
	mkdirSync(to, { recursive: true });
	const map = (name: string): string => join(from, `japanese_sycamore_${name}_1k.jpg`);
	const channels: Channels = [
		[map('diff'), 'r'],
		[map('diff'), 'g'],
		[map('diff'), 'b'],
		[map('disp'), 'r'],
	];
	const file = encodeLayers(await loadEncoder(), [packLayer(channels, ...SIZE)], {
		format: 'etc1s',
		srgb: true,
		quality: 170,
		flat: true,
	});
	writeFileSync(join(to, 'maple-bark.ktx2'), file);
	console.log(`maple-bark.ktx2: ${(file.length / 1e3).toFixed(0)} KB`);
}
