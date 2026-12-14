// Compares two pictures of the same size and prints how far apart they are.
//
//   node bench/native-h2/creek-frame/web/compare.mjs <reference.png> <picture> [--diff <out.png>]
//
// The picture is a PNG, or the raw RGBA bytes (.rgba) that the native replay writes. Raw bytes are
// also saved as a PNG beside them. The figures cover the red, green and blue channels, from 0 to
// 255. A pixel differs when any of its channels does. --diff writes the differences as a picture,
// brightened so that they show.

import { readFileSync } from 'node:fs';
import { loadPng, option, savePng } from './page.mjs';

/** The differences between two lists of RGB pixels. */
export function compare(a, b) {
	const worst = new Uint8Array(a.length / 3);
	let total = 0;
	for (let i = 0; i < a.length; i++) {
		const apart = Math.abs(a[i] - b[i]);
		total += apart;
		const pixel = (i / 3) | 0;
		if (apart > worst[pixel]) worst[pixel] = apart;
	}
	const over = (limit) => worst.reduce((count, value) => count + (value > limit ? 1 : 0), 0);
	const share = (limit) => (100 * over(limit)) / worst.length;
	return {
		mean: total / a.length,
		max: worst.reduce((most, value) => Math.max(most, value), 0),
		differ: share(0),
		over1: share(1),
		over4: share(4),
		over16: share(16),
		worst,
	};
}

/** A comparison's figures as one line. */
export function describe(result) {
	const percent = (value) => `${value.toFixed(3)}%`;
	return `mean ${result.mean.toFixed(4)} of 255, max ${result.max}, pixels that differ ${percent(result.differ)}, by more than 1: ${percent(result.over1)}, 4: ${percent(result.over4)}, 16: ${percent(result.over16)}`;
}

function loadPicture(path, { width, height }) {
	if (!path.endsWith('.rgba')) return loadPng(path);
	const rgba = readFileSync(path);
	if (rgba.length !== width * height * 4) throw new Error(`${path} is not ${width}x${height}`);
	savePng(path.replace(/rgba$/, 'png'), width, height, rgba);
	return { width, height, rgb: rgba.filter((_, i) => i % 4 !== 3) };
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
	const first = loadPng(process.argv[2]);
	const second = loadPicture(process.argv[3], first);
	if (first.width !== second.width || first.height !== second.height)
		throw new Error('the pictures have different sizes');
	const result = compare(first.rgb, second.rgb);
	console.log(describe(result));
	const diff = option('--diff');
	if (diff) {
		const pixels = new Uint8Array(result.worst.length * 4);
		result.worst.forEach((value, i) => {
			pixels.fill(Math.min(255, value * 16), i * 4, i * 4 + 3);
		});
		savePng(diff, first.width, first.height, pixels);
	}
}
