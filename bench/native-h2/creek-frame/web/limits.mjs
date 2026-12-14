// Sets the limits for a phone that has no browser reference, from how far two other GPUs differ.
//
//   node bench/native-h2/creek-frame/web/limits.mjs --first <a.png> --second <b.png> --out <file>
//
// Both pictures show the same record and must first pass against a browser on their own GPU. Each
// tile's limits are one and a half times that tile's own figures, because a third GPU can lie
// further away. The whole picture follows the same rule. No limit goes below that of two pictures
// from one GPU. Write the file before the phone runs, and keep it.

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { measure, ONE_GPU, TILE_LIMITS } from './compare.mjs';
import { loadPng, option } from './page.mjs';

const ROOM = 1.5;

/** The limits that the differences between two pictures give. */
export function limitsFrom(first, second) {
	const { whole, tiles } = measure(first, second);
	const widen = ({ share, mean }, floor) => ({
		share: Math.max(share * ROOM, floor.share),
		mean: Math.max(mean * ROOM, floor.mean),
	});
	return {
		whole: widen(whole, ONE_GPU),
		tiles: tiles.map((tile) => widen(tile, TILE_LIMITS)),
	};
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
	const limits = limitsFrom(loadPng(option('--first')), loadPng(option('--second')));
	writeFileSync(resolve(option('--out')), `${JSON.stringify(limits)}\n`);
	const raised = limits.tiles.filter(
		({ share, mean }) => share > TILE_LIMITS.share || mean > TILE_LIMITS.mean,
	);
	console.log(`whole picture: ${JSON.stringify(limits.whole)}`);
	console.log(`${raised.length} of ${limits.tiles.length} tiles have limits above the lowest`);
}
