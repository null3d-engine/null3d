// The mip levels of a map whose alpha cuts holes, such as a card of leaves. A plain average of the
// alpha takes a fine leaf under the cutoff once a texel covers more gap than leaf, so the level
// cuts it away whole, and a plant that shrinks on the screen loses its leaves. Each level's alpha
// is scaled here so that the cut keeps the share of the map that it keeps at the full size.

import { resizeImage } from './images.js';

/** @import { Pixels } from './images.js' */

/**
 * The points of each texel, on a side, where the cover is read. A GPU cuts by the alpha that it
 * mixes between texels, so the share of texels over the cutoff alone would count thin leaves short.
 */
const POINTS = 4;

/** The most that a level's alpha grows. A level that would need more keeps no shape to save. */
export const MOST_GROWTH = 8;

/** The halvings that find a level's scale, which leave an error far below a step of the alpha. */
const HALVINGS = 12;

/**
 * The share of a repeating map that a cut at `cutoff` keeps, from 0 to 1, with its alpha scaled by
 * `scale` first.
 *
 * @param {Pixels} image
 * @param {number} cutoff The alpha from which a point shows, from 0 to 1.
 * @param {number} [scale]
 */
export function cutCover({ width, height, data }, cutoff, scale = 1) {
	const alpha = new Float32Array(width * height);
	for (let t = 0; t < alpha.length; t++) {
		const byte = /** @type {number} */ (data[t * 4 + 3]);
		alpha[t] = Math.min(1, (byte / 255) * scale);
	}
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
 * The mip levels of a color map that a material cuts at `cutoff`, from its full size down to
 * 1 x 1. The full size stays as it is. Each level below is the map resized from its full size, with
 * its alpha scaled until the cut keeps the full size's share. A level too small to hold that share
 * takes the nearest one that it can.
 *
 * @param {Pixels} image The map at its texture size.
 * @param {number} cutoff The material's alpha cutoff, above 0 and up to 1.
 * @returns {Pixels[]}
 */
export function cutLevels(image, cutoff) {
	const goal = cutCover(image, cutoff);
	/** @type {Pixels[]} */
	const levels = [image];
	for (let w = image.width, h = image.height; w > 1 || h > 1; ) {
		w = Math.max(1, w >> 1);
		h = Math.max(1, h >> 1);
		const level = resizeImage(image, w, h, true);
		const scale = scaleFor(level, cutoff, goal);
		const data = new Uint8Array(level.data);
		for (let at = 3; at < data.length; at += 4)
			data[at] = Math.min(255, Math.round(/** @type {number} */ (data[at]) * scale));
		levels.push({ width: w, height: h, data });
	}
	return levels;
}

/**
 * The scale of a level's alpha at which the cut keeps the share nearest to `goal`.
 *
 * @param {Pixels} level
 * @param {number} cutoff
 * @param {number} goal
 */
function scaleFor(level, cutoff, goal) {
	let low = 0;
	let high = MOST_GROWTH;
	for (let k = 0; k < HALVINGS; k++) {
		const middle = (low + high) / 2;
		if (cutCover(level, cutoff, middle) < goal) low = middle;
		else high = middle;
	}
	// The share grows in steps on a small level, so the step below the goal can lie nearer to it.
	const under = goal - cutCover(level, cutoff, low);
	const over = cutCover(level, cutoff, high) - goal;
	return under < over ? low : high;
}
