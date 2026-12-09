// Compares an image with its reference. A pixel counts as different when its color moves past a
// threshold, and an image fails when too many pixels differ. An image also fails when its colors
// move as a whole: a change that moves every pixel a little stays under the threshold at each pixel,
// so the share of differing pixels alone passes it.
import pixelmatch from 'pixelmatch';

/** @import { RgbaImage } from './png.js' */

/**
 * How far an image may stray from its reference.
 *
 * @typedef {object} Tolerance
 * @property {number} threshold How far a pixel's color may move before the pixel counts as
 *   different, from 0 to 1, by pixelmatch's measure of color distance. Pixels on anti-aliased edges
 *   never count.
 * @property {number} maxDiffRatio The share of pixels that may differ, from 0 to 1.
 * @property {number} maxMeanDifference How far red, green or blue may move per pixel on average over
 *   the whole image, in levels from 0 to 255: the mean of each pixel's absolute difference in that
 *   channel.
 */

/**
 * The limits of three.js's own image tests: a pixel differs past a tenth of the color range, and
 * an image passes while at most a thousandth of its pixels differ. That threshold lets a grey move
 * by 26 levels at every pixel unseen, so each channel's mean difference has a bound of its own:
 * one level, about the smallest even shift that shows, and eight times the largest difference
 * between two runs of one commit (.dev/decisions/D-463-even-picture-shifts.md).
 *
 * @type {Readonly<Tolerance>}
 */
export const TOLERANCE = { threshold: 0.1, maxDiffRatio: 0.001, maxMeanDifference: 1 };

/** A bound on the mean difference that every image meets: no channel can move further. */
export const ANY_MEAN_DIFFERENCE = 255;

/** The names of the color channels, in their order in a pixel. */
const CHANNELS = /** @type {const} */ (['red', 'green', 'blue']);

/**
 * How an image of the same size as its reference differs from it.
 *
 * @typedef {object} Comparison
 * @property {number} share The share of its pixels that differ past the threshold, from 0 to 1.
 * @property {{ channel: 'red' | 'green' | 'blue', levels: number }} mean The channel whose mean
 *   absolute difference per pixel is largest, and that difference in levels from 0 to 255.
 * @property {RgbaImage} diff An image that marks the differing pixels in red over a faded copy.
 */

/**
 * How an image of the same size as its reference differs from it.
 *
 * @param {RgbaImage} reference
 * @param {RgbaImage} image
 * @param {number} threshold
 * @returns {Comparison}
 */
export function compareImages(reference, image, threshold) {
	const { width, height } = image;
	const data = new Uint8Array(image.data.length);
	const count = pixelmatch(reference.data, image.data, data, width, height, { threshold });
	return {
		share: count / (width * height),
		mean: meanDifference(reference, image),
		diff: { width, height, data },
	};
}

/**
 * The channel whose mean absolute difference per pixel is largest, and that difference in levels.
 *
 * @param {RgbaImage} reference
 * @param {RgbaImage} image
 * @returns {Comparison['mean']}
 */
export function meanDifference(reference, image) {
	const a = reference.data;
	const b = image.data;
	let red = 0;
	let green = 0;
	let blue = 0;
	for (let i = 0; i < a.length; i += 4) {
		red += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
		green += Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0));
		blue += Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
	}
	const pixels = a.length / 4;
	const sums = [red, green, blue];
	return CHANNELS.map((channel, i) => ({ channel, levels: (sums[i] ?? 0) / pixels })).reduce(
		(most, next) => (next.levels > most.levels ? next : most),
	);
}

/**
 * True when a comparison stays within a tolerance on every figure.
 *
 * @param {Pick<Comparison, 'share' | 'mean'>} compared
 * @param {Tolerance} tolerance
 */
export const withinTolerance = (compared, tolerance) =>
	compared.share <= tolerance.maxDiffRatio && compared.mean.levels <= tolerance.maxMeanDifference;

/**
 * Each figure of a comparison that passes its limit, in words, such as `2.280% of pixels differ
 * from the reference, and at most 0.100% may`. `from` names what the image was compared with.
 *
 * @param {Pick<Comparison, 'share' | 'mean'>} compared
 * @param {Tolerance} tolerance
 * @param {string} from
 * @returns {string[]}
 */
export function excesses(compared, tolerance, from) {
	const found = [];
	if (compared.share > tolerance.maxDiffRatio)
		found.push(
			`${percent(compared.share)} of pixels differ ${from}, and at most ${percent(tolerance.maxDiffRatio)} may`,
		);
	if (compared.mean.levels > tolerance.maxMeanDifference)
		found.push(
			`${compared.mean.channel} moves by ${levels(compared.mean.levels)} levels of 255 per pixel on average ${from}, and at most ${levels(tolerance.maxMeanDifference)} may`,
		);
	return found;
}

/**
 * A share from 0 to 1 as a percentage with three decimals, such as `0.100%`.
 *
 * @param {number} share
 */
export const percent = (share) => `${(share * 100).toFixed(3)}%`;

/**
 * Color levels with two decimals, such as `0.50`.
 *
 * @param {number} value
 */
export const levels = (value) => value.toFixed(2);
