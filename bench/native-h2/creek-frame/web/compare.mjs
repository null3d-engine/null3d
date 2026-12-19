// Compares two pictures of the same size and prints how far apart they are.
//
//   node bench/native-h2/creek-frame/web/compare.mjs <reference.png> <picture> [--diff <out.png>] [--limits <file>]
//
// The picture is a PNG, or the raw RGBA bytes (.rgba) that the native replay writes. Raw bytes are
// also saved as a PNG beside them. The figures cover the red, green and blue channels, from 0 to
// 255. A pixel differs when any of its channels does. The verdict uses the limits of the
// repository's image tests for the whole picture and a limit for each tile, and refuses a blank picture. The exit code is 1 when it refuses.
// --diff writes the differences as a picture,
// brightened so that they show.

import { readFileSync } from 'node:fs';
import { compareImages, TOLERANCE } from '../../../../packages/cli/src/compare.js';
import { loadPng, option, savePng } from './page.mjs';

/** The differences between two pictures that `loadPng` read. */
export function compare({ rgb: a }, { rgb: b }) {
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

const withAlpha = ({ width, height, rgb }) => {
	const data = new Uint8Array(width * height * 4).fill(255);
	for (let from = 0, to = 0; from < rgb.length; from += 3, to += 4)
		data.set(rgb.subarray(from, from + 3), to);
	return { width, height, data };
};

/** Whether every pixel of a picture has nearly the same color. */
export function isBlank({ rgb }) {
	const SPREAD = 8;
	return [0, 1, 2].every((channel) => {
		let low = 255;
		let high = 0;
		for (let i = channel; i < rgb.length; i += 3) {
			low = Math.min(low, rgb[i]);
			high = Math.max(high, rgb[i]);
		}
		return high - low < SPREAD;
	});
}

const TILE = 32;
/** A tile's limits: the share of its pixels past the threshold, and its mean in levels. */
export const TILE_LIMITS = { share: 0.01, mean: 1 };

function cut({ width, data }, left, top, across, down) {
	const tile = new Uint8Array(across * down * 4);
	for (let y = 0; y < down; y++) {
		const from = ((top + y) * width + left) * 4;
		tile.set(data.subarray(from, from + across * 4), y * across * 4);
	}
	return { width: across, height: down, data: tile };
}

/**
 * The share past the threshold and the mean in levels of each tile, row by row, with the same two
 * figures for the whole picture.
 */
export function measure(reference, picture) {
	const [a, b] = [withAlpha(reference), withAlpha(picture)];
	const { width, height } = reference;
	const figures = (left, top, across, down) => {
		const at = [left, top, across, down];
		const { share, mean } = compareImages(cut(a, ...at), cut(b, ...at), TOLERANCE.threshold);
		return { left, top, share, mean: mean.levels };
	};
	const tiles = [];
	for (let top = 0; top < height; top += TILE)
		for (let left = 0; left < width; left += TILE) {
			const at = [left, top, Math.min(TILE, width - left), Math.min(TILE, height - top)];
			tiles.push(figures(...at));
		}
	return { whole: figures(0, 0, width, height), tiles };
}

/** The limits for two pictures of one GPU: those of the image tests, and the same for every tile. */
export const ONE_GPU = { share: TOLERANCE.maxDiffRatio, mean: TOLERANCE.maxMeanDifference };

/**
 * Whether a picture matches its reference. The whole picture has the limits of the repository's
 * image tests. Each tile has limits of its own, because a small part that is wrong moves the
 * whole picture's figures by little. `limits` from limits.mjs replaces both sets, for two GPUs that
 * draw fine detail in different ways. It never goes below them.
 */
export function judge(reference, picture, limits) {
	if (reference.width !== picture.width || reference.height !== picture.height)
		return { passed: false, text: 'refused: the pictures have different sizes' };
	if (isBlank(reference) || isBlank(picture))
		return { passed: false, text: 'refused: a picture is blank' };
	const { whole, tiles } = measure(reference, picture);
	if (limits && limits.tiles.length !== tiles.length)
		throw new Error('the limits are for a picture of another size');
	const percent = (share) => `${(share * 100).toFixed(3)}%`;
	const reasons = [];
	const most = limits?.whole ?? ONE_GPU;
	if (whole.share > most.share)
		reasons.push(
			`${percent(whole.share)} of pixels differ, and at most ${percent(most.share)} may`,
		);
	if (whole.mean > most.mean)
		reasons.push(`a mean of ${whole.mean.toFixed(2)} levels, and at most ${most.mean.toFixed(2)}`);
	const bad = tiles
		.filter((tile, i) => {
			const limit = limits?.tiles[i] ?? TILE_LIMITS;
			return tile.share > limit.share || tile.mean > limit.mean;
		})
		.sort((a, b) => b.share - a.share || b.mean - a.mean);
	if (bad.length)
		reasons.push(
			`${bad.length} tiles past their limits, the worst at ${bad[0].left},${bad[0].top} with ${percent(bad[0].share)} of pixels and a mean of ${bad[0].mean.toFixed(2)}`,
		);
	const passed = reasons.length === 0;
	const figures = `${percent(whole.share)} of pixels past the threshold, mean ${whole.mean.toFixed(3)}`;
	return {
		passed,
		text: passed ? `passed: ${figures}, no tile past its limits` : `refused: ${reasons.join('; ')}`,
	};
}

/** Refuses a comparison unless both sides name the same engine core build. */
export function sameBuild(first, second) {
	if (!first?.coreSha256 || !second?.coreSha256)
		throw new Error('both the reference and the result must name their engine core build');
	if (first.coreSha256 !== second.coreSha256)
		throw new Error(`two builds of the engine: ${first.commit} and ${second.commit}`);
}

/** The gap that separates the screen class from the read-back class: share of differing pixels and mean in levels. */
export const SCREEN_CLASS_GAP = { differPercent: 2, mean: 0.02 };

/**
 * Checks that a canvas picture belongs to the screen class and not the read-back class.
 * The two classes draw from the same frame: on the screen class the canvas and the page's
 * read-back picture differ by about 7% of pixels with a mean near 0.08, while two read-back
 * pictures agree within about 0.5%. The thresholds sit between the two classes.
 */
export function canvasReadBackClass(canvas, readBack) {
	if (canvas.width !== readBack.width || canvas.height !== readBack.height)
		return { passed: false, classification: 'different sizes', canvasVsReadBack: null };
	const difference = compare(canvas, readBack);
	const screen =
		difference.differ >= SCREEN_CLASS_GAP.differPercent && difference.mean >= SCREEN_CLASS_GAP.mean;
	return {
		passed: screen,
		classification: screen ? 'screen' : 'read-back',
		canvasVsReadBack: {
			differPercent: difference.differ,
			mean: difference.mean,
			max: difference.max,
		},
	};
}

/**
 * Checks a candidate picture against a screen/read-back pair from one engine build. The
 * difference a read-back drawing adds has a distinctive pattern; a picture of the screen
 * class does not follow it. This is saved evidence for a capture that has no read-back image
 * of its own, and it does not replace the same-session check.
 */
export function readBackDelta(candidate, screen, readBack) {
	const sameSize = (a, b) => a.width === b.width && a.height === b.height;
	if (!sameSize(candidate, screen) || !sameSize(screen, readBack))
		return { matched: false, classification: 'different sizes' };
	const candidateToScreen = compare(candidate, screen);
	const candidateToReadBack = compare(candidate, readBack);
	let sa = 0;
	let sb = 0;
	let saa = 0;
	let sbb = 0;
	let sab = 0;
	let n = 0;
	for (let i = 0; i < screen.rgb.length; i++) {
		const a = candidate.rgb[i] - screen.rgb[i];
		const b = readBack.rgb[i] - screen.rgb[i];
		sa += a;
		sb += b;
		saa += a * a;
		sbb += b * b;
		sab += a * b;
		n++;
	}
	const covariance = sab / n - (sa / n) * (sb / n);
	const varianceA = saa / n - (sa / n) ** 2;
	const varianceB = sbb / n - (sb / n) ** 2;
	const correlation =
		varianceA > 0 && varianceB > 0 ? covariance / Math.sqrt(varianceA * varianceB) : 0;
	const matched = correlation > 0.5;
	return {
		passed: !matched,
		matched,
		classification: matched ? 'read-back' : 'not read-back',
		correlation,
		candidateToScreen: {
			differPercent: candidateToScreen.differ,
			mean: candidateToScreen.mean,
			max: candidateToScreen.max,
		},
		candidateToReadBack: {
			differPercent: candidateToReadBack.differ,
			mean: candidateToReadBack.mean,
			max: candidateToReadBack.max,
		},
	};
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
	const result = compare(first, second);
	console.log(describe(result));
	const limits = option('--limits');
	const verdict = judge(first, second, limits && JSON.parse(readFileSync(limits, 'utf8')));
	console.log(verdict.text);
	if (!verdict.passed) process.exitCode = 1;
	const diff = option('--diff');
	if (diff) {
		const pixels = new Uint8Array(result.worst.length * 4);
		result.worst.forEach((value, i) => {
			pixels.fill(Math.min(255, value * 16), i * 4, i * 4 + 3);
		});
		savePng(diff, first.width, first.height, pixels);
	}
}
