// Sets the limits for a phone that has no browser reference, from how far other GPUs differ.
//
//   node bench/native-h2/creek-frame/web/limits.mjs --first <a.png> --second <b.png>[,<c.png>] --out <file>
//
// The first picture is the one that phones are compared with. All pictures show the same record and
// must first pass against a browser on their own GPU. Each tile's limits are one and a half times
// the largest figures that any other picture has in that tile, because the phone's GPU can lie
// further away. The whole picture follows the same rule. No limit goes below that of two pictures
// from one GPU. Write the file before the phone runs, and keep it.

import { resolve } from 'node:path';
import { writeJson } from '../../runner/lib/util.mjs';
import { measure, ONE_GPU, TILE_LIMITS } from './compare.mjs';
import { loadPng, option } from './page.mjs';

const ROOM = 1.5;

/** The limits that the differences between a picture and the same frame of other GPUs give. */
export function limitsFrom(first, ...others) {
	const measured = others.map((other) => measure(first, other));
	const widen = (figures, floor) => ({
		share: Math.max(...figures.map(({ share }) => share * ROOM), floor.share),
		mean: Math.max(...figures.map(({ mean }) => mean * ROOM), floor.mean),
	});
	return {
		whole: widen(
			measured.map(({ whole }) => whole),
			ONE_GPU,
		),
		tiles: measured[0].tiles.map((_, i) =>
			widen(
				measured.map(({ tiles }) => tiles[i]),
				TILE_LIMITS,
			),
		),
	};
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
	const limits = limitsFrom(
		loadPng(option('--first')),
		...option('--second').split(',').map(loadPng),
	);
	writeJson(resolve(option('--out')), limits);
	const raised = limits.tiles.filter(
		({ share, mean }) => share > TILE_LIMITS.share || mean > TILE_LIMITS.mean,
	);
	console.log(`whole picture: ${JSON.stringify(limits.whole)}`);
	console.log(`${raised.length} of ${limits.tiles.length} tiles have limits above the lowest`);
}
