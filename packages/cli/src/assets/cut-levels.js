// The mip levels of a map whose alpha cuts holes, such as a card of leaves. A plain average of the
// alpha takes a fine leaf under the cutoff once a texel covers more gap than leaf, so the level
// cuts it away whole, and a plant that shrinks on the screen loses its leaves. Each level's alpha
// is scaled up here so that the cut keeps the share of the map that it keeps at the full size.

import { resizeImage } from './images.js';

/** @import { Pixels } from './images.js' */

/**
 * The points of each texel, on a side, where the cover is read. A GPU cuts by the alpha that it
 * mixes between texels, so the share of texels over the cutoff alone would count thin leaves short.
 */
const POINTS = 4;

/** The most that a level's alpha grows. A level that would need more keeps no shape to save. */
export const MOST_GROWTH = 8;

/** How far the texture formats move a stored alpha, as a share of its range: about 6 steps of 255. */
const FORMAT_ERROR = 0.024;

/** The share of its cover that a level must keep across that range, or it counts as even there. */
const EVEN = 0.75;

/**
 * The texels under which a level gains contrast: one of 8 x 8 texels twice as much, and each level
 * below it four times more. So few texels hold the share only when each lies far from the cutoff,
 * since the texture format shares its error out over blocks of 16.
 */
const CONTRAST_TEXELS = 128;

/** The halvings that find a level's scale, which leave an error far below a step of the alpha. */
const HALVINGS = 12;

/**
 * The share of a repeating map that a cut at `cutoff` keeps, from 0 to 1.
 *
 * @param {Pixels} image
 * @param {number} cutoff The alpha from which a point shows, from 0 to 1.
 */
export function cutCover({ width, height, data }, cutoff) {
	const alpha = new Float32Array(width * height);
	for (let t = 0; t < alpha.length; t++) alpha[t] = /** @type {number} */ (data[t * 4 + 3]) / 255;
	let shown = 0;
	for (let y = 0; y < height; y++) {
		const row = y * width;
		const below = y + 1 < height ? row + width : 0;
		// Each square lies between the centers of four texels, whose right side starts the next one.
		let b = /** @type {number} */ (alpha[row]);
		let d = /** @type {number} */ (alpha[below]);
		for (let x = 0; x < width; x++) {
			const next = x + 1 < width ? x + 1 : 0;
			const a = b;
			const c = d;
			b = /** @type {number} */ (alpha[row + next]);
			d = /** @type {number} */ (alpha[below + next]);
			// A square whose four texels all pass, or all fail, needs no points.
			if (a < cutoff && b < cutoff && c < cutoff && d < cutoff) continue;
			if (a >= cutoff && b >= cutoff && c >= cutoff && d >= cutoff) {
				shown += POINTS * POINTS;
				continue;
			}
			for (let v = 0.5; v < POINTS; v++) {
				const left = a + ((c - a) * v) / POINTS;
				const right = b + ((d - b) * v) / POINTS;
				for (let u = 0.5; u < POINTS; u++)
					if (left + ((right - left) * u) / POINTS >= cutoff) shown++;
			}
		}
	}
	return shown / (width * height * POINTS * POINTS);
}

/**
 * The mip levels of a color map that materials cut at each of `cutoffs`, from its full size down to
 * 1 x 1. The full size stays as it is, unless `goals` says what a larger source kept. Each level
 * below is the map resized from its full size, with its alpha scaled up until every cut keeps the
 * full size's share. No cut loses a texel that a plain level shows. A level too small to hold the
 * share takes the nearest one that it can.
 *
 * A texel that covers no leaf takes the plain average of the colors, so a blend of two texels at a
 * leaf's edge meets the color that the map holds there.
 *
 * @param {Pixels} image The map at its texture size.
 * @param {readonly number[]} cutoffs The alphas from which the materials show the map, each above 0
 *   and up to 1.
 * @param {readonly number[]} [goals] The share that each cut keeps of the map's larger source.
 * @returns {Pixels[]}
 */
export function cutLevels(image, cutoffs, goals) {
	// The fill of a shrunk map's gutter may show more of it than the source did.
	const shares = cutoffs.map((cutoff, k) => Math.max(cutCover(image, cutoff), goals?.[k] ?? 0));
	/** @type {Pixels[]} */
	const levels = [goals ? scaled(image, cutoffs, shares) : image];
	const solid = new Uint8Array(image.data);
	for (let at = 3; at < solid.length; at += 4) solid[at] = 255;
	for (let w = image.width, h = image.height; w > 1 || h > 1; ) {
		w = Math.max(1, w >> 1);
		h = Math.max(1, h >> 1);
		const level = resizeImage(image, w, h, true);
		const { data: colors } = resizeImage({ ...image, data: solid }, w, h, true);
		for (let at = 0; at < level.data.length; at += 4)
			if (level.data[at + 3] === 0) level.data.set(colors.subarray(at, at + 3), at);
		levels.push(scaled(level, cutoffs, shares));
	}
	return levels;
}

/**
 * A copy of a level whose alpha is scaled up by the most that one of the cuts needs.
 *
 * @param {Pixels} level
 * @param {readonly number[]} cutoffs
 * @param {readonly number[]} goals
 * @returns {Pixels}
 */
function scaled(level, cutoffs, goals) {
	// Contrast pushes the alpha away from one cutoff, and could push it past another.
	const texels = level.width * level.height;
	const contrast = new Set(cutoffs).size > 1 ? 1 : Math.max(1, CONTRAST_TEXELS / texels);
	const scale = Math.max(
		...cutoffs.map((cutoff, k) =>
			scaleFor(level, cutoff, /** @type {number} */ (goals[k]), contrast),
		),
	);
	return grown(level, scale, /** @type {number} */ (cutoffs[0]), contrast);
}

/**
 * A copy of a level with its alpha scaled, then moved away from `cutoff` by `contrast`. The contrast
 * keeps what the cut shows, since the alpha between two texels meets the cutoff in the same place.
 *
 * @param {Pixels} level
 * @param {number} scale
 * @param {number} cutoff
 * @param {number} contrast
 */
function grown({ width, height, data: from }, scale, cutoff, contrast) {
	const data = new Uint8Array(from);
	const middle = cutoff * 255;
	for (let at = 3; at < data.length; at += 4) {
		const alpha = Math.min(255, /** @type {number} */ (data[at]) * scale);
		data[at] = Math.min(255, Math.max(0, Math.round(middle + (alpha - middle) * contrast)));
	}
	return { width, height, data };
}

/**
 * The scale of a level's alpha, from 1 up, at which the cut keeps the share nearest to `goal`.
 *
 * @param {Pixels} level
 * @param {number} cutoff
 * @param {number} goal
 * @param {number} contrast
 */
function scaleFor(level, cutoff, goal, contrast) {
	const cover = (/** @type {number} */ scale, at = cutoff) =>
		cutCover(grown(level, scale, cutoff, contrast), Math.min(1, Math.max(at, 1 / 255)));
	let low = 1;
	let high = MOST_GROWTH;
	if (cover(low) >= goal) high = low;
	for (let k = 0; k < HALVINGS && high > low; k++) {
		const middle = (low + high) / 2;
		if (cover(middle) < goal) low = middle;
		else high = middle;
	}
	// The share grows in steps on a small level, so the step below the goal can lie nearer to it.
	const scale = goal - cover(low) < cover(high) - goal ? low : high;
	// A texture format moves the stored alpha a little. So a level whose cover hangs on that range
	// moves clear of it: a mostly solid one up, and one that shows too little to save down,
	// unless its contrast has moved it clear already. A level that meets the goal stays, since even
	// leaves hang on that range as well, and a step down would clear half of them.
	const kept = cover(scale);
	const clear = FORMAT_ERROR / cutoff;
	if (kept > 0.5 && cover(scale, cutoff + FORMAT_ERROR) < kept * EVEN) return scale * (1 + clear);
	const brink =
		contrast === 1 && kept < goal * EVEN && kept < cover(scale, cutoff - FORMAT_ERROR) * EVEN;
	return brink ? Math.max(1, scale * (1 - clear)) : scale;
}
