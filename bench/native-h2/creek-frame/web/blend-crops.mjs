// Cuts the same squares out of several pictures of one frame and puts them side by side, so that a
// person can look for a difference. The places follow a rule: the squares where the second picture
// has the most pixels past a difference from the first, without overlap.
//
//   node bench/native-h2/creek-frame/web/blend-crops.mjs --out <file.png> --count <n> [--past <levels>]
//       [--scale <n>] --pictures <reference.png>,<as it is.png>,<other.png>...
//
// One row holds one place, and one column holds one picture in the order given. --scale repeats each
// pixel, without smoothing.

import { resolve } from 'node:path';
import { loadPng, option, savePng } from './page.mjs';

const SIDE = 160;
const STEP = 16;
const GAP = 4;

const pictures = option('--pictures')
	.split(',')
	.map((path) => loadPng(resolve(path)));
const [reference, judged] = pictures;
const { width, height } = reference;
if (pictures.some((each) => each.width !== width || each.height !== height))
	throw new Error('the pictures have different sizes');
const count = Number(option('--count'));
const past = Number(option('--past', '16'));
const scale = Number(option('--scale', '1'));

const isPast = (pixel) =>
	[0, 1, 2].some((c) => Math.abs(reference.rgb[pixel * 3 + c] - judged.rgb[pixel * 3 + c]) > past);
const places = [];
for (let top = 0; top + SIDE <= height; top += STEP)
	for (let left = 0; left + SIDE <= width; left += STEP) {
		let pixels = 0;
		for (let y = top; y < top + SIDE; y++)
			for (let x = left; x < left + SIDE; x++) if (isPast(y * width + x)) pixels++;
		places.push({ left, top, pixels });
	}
const chosen = [];
for (const place of places.sort((a, b) => b.pixels - a.pixels)) {
	const apart = ({ left, top }) =>
		Math.abs(left - place.left) >= SIDE || Math.abs(top - place.top) >= SIDE;
	if (chosen.length < count && chosen.every(apart)) chosen.push(place);
}

const cell = SIDE * scale + GAP;
const wide = cell * pictures.length - GAP;
const high = cell * chosen.length - GAP;
const data = new Uint8Array(wide * high * 4).fill(255);
chosen.forEach(({ left, top }, row) => {
	pictures.forEach(({ rgb }, column) => {
		for (let y = 0; y < SIDE * scale; y++)
			for (let x = 0; x < SIDE * scale; x++) {
				const from = ((top + Math.floor(y / scale)) * width + left + Math.floor(x / scale)) * 3;
				data.set(rgb.subarray(from, from + 3), ((row * cell + y) * wide + column * cell + x) * 4);
			}
	});
});
savePng(resolve(option('--out')), wide, high, data);
for (const { left, top, pixels } of chosen)
	console.log(`${left},${top}: ${pixels} pixels past ${past} levels`);
