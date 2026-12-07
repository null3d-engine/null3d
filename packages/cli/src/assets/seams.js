// The rule that finds the texels between UV islands whose color filters into an island's edge:
// a texel is stray when the padding's fill would move its mip block's mean color by more than the
// format's encode noise, and that mean lies outside the colors of the island texels that the level
// could blend with it. The texture audit names the islands beside stray texels, and the pad and the
// project audit count the stray texels that are dark, which is the black a correct padding removes.
//
// A texel is within reach when the first mip level whose samples of an island read it is no deeper
// than the level at which the padding's ring is still a texel wide.
import { DARK_LIMIT, f32, f64, i32, noiseOf, u8, u16, WRAP } from './padding.js';

/** @import { CoverageGroup, ImageFormat } from './padding.js' */
/** @import { TextureKind } from './encoder.js' */
/** @import { Pixels } from './images.js' */

/** The distance of a texel that a walk does not reach. */
export const FAR = 0xffff;

/**
 * The axes on which a texture's samplers read across its border: those whose wrap mode repeats it.
 *
 * @typedef {{ x: boolean, y: boolean }} Wrap
 */

/** No axis wraps, as for the fill's rings, which stop at the border. */
export const INSIDE = /** @type {Wrap} */ ({ x: false, y: false });

/**
 * The axes on which the samplers of the groups that read a texture repeat it.
 *
 * @param {readonly CoverageGroup[]} coverage
 * @returns {Wrap}
 */
export const wrapOf = (coverage) => ({
	x: coverage.some((group) => group.wrapS === WRAP.repeat),
	y: coverage.some((group) => group.wrapT === WRAP.repeat),
});

/**
 * Writes the indices of the four neighbours of a texel that a raster pass reaches before it, and
 * returns their count. A forward pass, row by row from the top and left to right, reaches the
 * texel to the left and the three above first; a backward pass reaches the mirror four first. A
 * texel at the border has fewer, except on an axis that wraps, where the texels across the border
 * count.
 *
 * @param {number} x
 * @param {number} y
 * @param {number} width
 * @param {number} height
 * @param {Wrap} wrap
 * @param {boolean} forward
 * @param {Int32Array} out Room for four indices.
 */
export function earlier(x, y, width, height, wrap, forward, out) {
	const s = forward ? -1 : 1;
	let count = 0;
	for (let k = 0; k < 4; k++) {
		let nx = x + (k < 2 ? s : k === 2 ? 0 : -s);
		let ny = y + (k === 0 ? 0 : s);
		if (nx < 0 || nx >= width) {
			if (!wrap.x) continue;
			nx = (nx + width) % width;
		}
		if (ny < 0 || ny >= height) {
			if (!wrap.y) continue;
			ny = (ny + height) % height;
		}
		out[count++] = ny * width + nx;
	}
	return count;
}

/**
 * The Chebyshev distance of each texel from the nearest source texel, by the two-pass distance
 * transform: a forward raster pass takes each texel's distance from the four neighbours before it,
 * and a backward pass from the four after it. For this metric the two passes are exact. On an axis
 * that wraps, a nearest path may cross the border, which a pass reaches only on its next round, so
 * the passes repeat until a round changes nothing. With `labels`, each texel takes the label of the
 * neighbour that gives its distance, so the sources' labels spread to the texels nearest them.
 *
 * @param {Uint8Array} sources 1 for each source texel.
 * @param {number} width
 * @param {number} height
 * @param {Wrap} wrap
 * @param {Int32Array} [labels] Each source's label, which the transform spreads.
 * @returns {Uint16Array} The distances, and `FAR` for each texel when there is no source.
 */
export function chebyshevWalk(sources, width, height, wrap, labels) {
	const distance = new Uint16Array(width * height);
	for (let t = 0; t < distance.length; t++) distance[t] = sources[t] === 1 ? 0 : FAR;
	for (let changed = true; changed; ) {
		changed = pass(distance, width, height, wrap, true, labels);
		changed = pass(distance, width, height, wrap, false, labels) || changed;
		if (!wrap.x && !wrap.y) break;
	}
	return distance;
}

/**
 * One pass of the distance transform: each texel takes the least distance of the four neighbours
 * that the pass reaches before it, plus one step, when that is less than its own.
 *
 * @param {Uint16Array} distance
 * @param {number} width
 * @param {number} height
 * @param {Wrap} wrap
 * @param {boolean} forward
 * @param {Int32Array} [labels]
 * @returns {boolean} True when a texel's distance fell.
 */
function pass(distance, width, height, wrap, forward, labels) {
	const s = forward ? -1 : 1;
	// The neighbours of a texel away from the border, by their offsets from it.
	const offsets = Int32Array.of(s, s * width + s, s * width, s * width - s);
	const around = new Int32Array(4);
	let changed = false;
	for (let row = 0; row < height; row++) {
		const y = forward ? row : height - 1 - row;
		const inside = forward ? y > 0 : y < height - 1;
		for (let column = 0; column < width; column++) {
			const x = forward ? column : width - 1 - column;
			const t = y * width + x;
			let best = u16(distance, t);
			if (best === 0) continue;
			let from = -1;
			if (inside && x > 0 && x < width - 1)
				for (let k = 0; k < 4; k++) {
					const n = t + i32(offsets, k);
					const step = u16(distance, n) + 1;
					if (step < best) {
						best = step;
						from = n;
					}
				}
			else
				for (let k = 0, near = earlier(x, y, width, height, wrap, forward, around); k < near; k++) {
					const n = i32(around, k);
					const step = u16(distance, n) + 1;
					if (step < best) {
						best = step;
						from = n;
					}
				}
			if (from < 0) continue;
			distance[t] = best;
			if (labels) labels[t] = i32(labels, from);
			changed = true;
		}
	}
	return changed;
}

/**
 * How far past an island's edge the bilinear samples of a mip level read, in texels of the top
 * level. A texel of level L averages a block of 2^L texels a side. A sample inside the island
 * blends the four level-L texels around it, and the far ones end one and a half blocks past the
 * edge at most, over every alignment of the island to the level's blocks.
 *
 * @param {number} level
 */
export const levelReach = (level) => Math.floor(1.5 * 2 ** level);

/**
 * The reach of an audit at a padding ring: the last mip level that it checks, and how far from an
 * island the samples of the levels up to it read. Each mip level halves the padding's ring, so the
 * audit checks the levels at which the ring is still a texel wide, or the texture's own levels
 * where it has fewer.
 *
 * @param {number} padding
 * @param {number} levels
 */
export function auditReach(padding, levels) {
	const level = Math.max(0, Math.min(Math.floor(Math.log2(padding)), levels - 1));
	return { level, texels: levelReach(level) };
}

/**
 * The first mip level whose samples of an island can read a texel at a distance from it.
 *
 * @param {number} distance From 1.
 */
export function firstLevel(distance) {
	let level = 0;
	while (levelReach(level) < distance) level++;
	return level;
}

/**
 * The level of the smallest blocks whose means the audit compares in a lossy file: the 4 x 4
 * blocks that ETC1S, UASTC and a JPEG's color encode, whose means keep their colors far better than
 * their single texels do.
 */
export const CODEC_BLOCK_LEVEL = 2;

/**
 * The means of an image's red, green and blue over the blocks of the mip levels from 1 to `top`,
 * aligned to the image's corner: 2^level texels a side, fewer at the right and bottom edges. Each
 * level sums the blocks of the level before it, so the texels are read once.
 *
 * @param {Uint8Array} data RGBA texels.
 * @param {number} width
 * @param {number} height
 * @param {number} top
 * @returns {{ across: number, means: Float32Array }[]} Each level's blocks, at the level's index.
 */
function blockMeans(data, width, height, top) {
	/** @type {{ across: number, means: Float32Array }[]} */
	const levels = [];
	/** @type {Float64Array | undefined} */
	let sums;
	let across = width;
	let down = height;
	for (let level = 1; level <= top; level++) {
		const next = Math.ceil(across / 2);
		const below = Math.ceil(down / 2);
		const into = new Float64Array(next * below * 3);
		for (let y = 0, a = 0; y < down; y++)
			for (let x = 0; x < across; x++, a++) {
				const b = ((y >> 1) * next + (x >> 1)) * 3;
				if (sums) for (let c = 0; c < 3; c++) into[b + c] = f64(into, b + c) + f64(sums, a * 3 + c);
				else for (let c = 0; c < 3; c++) into[b + c] = f64(into, b + c) + u8(data, a * 4 + c);
			}
		const side = 2 ** level;
		const means = new Float32Array(next * below * 3);
		for (let y = 0, b = 0; y < below; y++) {
			const rows = Math.min(side, height - y * side);
			for (let x = 0; x < next; x++, b++) {
				const texels = rows * Math.min(side, width - x * side);
				for (let c = 0; c < 3; c++) means[b * 3 + c] = f64(into, b * 3 + c) / texels;
			}
		}
		levels[level] = { across: next, means };
		sums = into;
		across = next;
		down = below;
	}
	return levels;
}

/** The values that the island ranges keep for each block: red, green, blue and their sum. */
const RANGES = 4;

/**
 * The least and greatest red, green and blue of the island texels in each block of the mip levels
 * from 1 to `top`, and the least and greatest sum of the three, each level from the one above it.
 *
 * @param {Uint8Array} data
 * @param {Uint8Array} islands
 * @param {number} width
 * @param {number} height
 * @param {number} top
 */
function islandRanges(data, islands, width, height, top) {
	/** @type {{ across: number, down: number, low: Uint16Array, high: Uint16Array }[]} */
	const levels = [];
	for (let level = 1; level <= top; level++) {
		const across = Math.ceil(width / 2 ** level);
		const down = Math.ceil(height / 2 ** level);
		const low = new Uint16Array(across * down * RANGES).fill(0xffff);
		const high = new Uint16Array(across * down * RANGES);
		/**
		 * @param {number} b
		 * @param {number} lo
		 * @param {number} hi
		 * @param {number} c
		 */
		const take = (b, lo, hi, c) => {
			if (lo < u16(low, b * RANGES + c)) low[b * RANGES + c] = lo;
			if (hi > u16(high, b * RANGES + c)) high[b * RANGES + c] = hi;
		};
		const above = levels.at(-1);
		if (!above) {
			for (let y = 0, t = 0; y < height; y++)
				for (let x = 0; x < width; x++, t++) {
					if (islands[t] !== 1) continue;
					const b = (y >> 1) * across + (x >> 1);
					let sum = 0;
					for (let c = 0; c < 3; c++) {
						const value = u8(data, t * 4 + c);
						take(b, value, value, c);
						sum += value;
					}
					take(b, sum, sum, 3);
				}
		} else
			for (let y = 0; y < above.down; y++)
				for (let x = 0; x < above.across; x++) {
					const a = y * above.across + x;
					for (let c = 0; c < RANGES; c++)
						take(
							(y >> 1) * across + (x >> 1),
							u16(above.low, a * RANGES + c),
							u16(above.high, a * RANGES + c),
							c,
						);
				}
		levels.push({ across, down, low, high });
	}
	return levels;
}

/**
 * The gutter texels within the audit's reach whose color shows as another color at the first mip
 * level whose samples of an island read them. Such a texel's block at that level, or the codec's
 * block of a lossy file where that is larger, has a mean that the fill would move by more than the
 * encode noise. The mean also lies outside the colors of the island texels it could be averaged
 * with, widened by the noise, in a channel or in the sum of its red, green and blue. That sum is
 * widened by three times the noise, the most that the noise in each channel moves it. A blend of
 * the islands' colors is never darker or brighter than all of them, but black or white between
 * islands of pure red, green and blue is, though each of its channels lies within theirs. Those
 * island texels lie in the 3 x 3 blocks of the next level around it, which hold every texel that
 * the level's samples read beside it.
 *
 * So the fill's own output, and a padding made another way that copies the islands' edges or
 * blends nearby islands, has no stray texel, and black beside a bright island does.
 *
 * @param {Pixels} source The texture's pixels.
 * @param {Pixels} padded The same pixels after the fill.
 * @param {Uint8Array} islands
 * @param {Uint16Array} distance Each texel's distance from the nearest island texel.
 * @param {{ level: number, texels: number }} reach
 * @param {Wrap} wrap
 * @param {number} noise
 * @param {boolean} lossy
 */
export function strayTexels(source, padded, islands, distance, reach, wrap, noise, lossy) {
	const { width, height } = source;
	const floor = lossy ? CODEC_BLOCK_LEVEL : 0;
	const deepest = Math.max(floor, reach.level);
	const sourceMeans = blockMeans(source.data, width, height, deepest);
	const paddedMeans = blockMeans(padded.data, width, height, deepest);
	/**
	 * Writes the mean color of an image's block at a level around a texel.
	 *
	 * @param {0 | 1} image The source, or the padded copy.
	 * @param {number} level
	 * @param {number} t
	 * @param {Float32Array} out
	 */
	const meanAt = (image, level, t, out) => {
		const x = t % width;
		const y = (t - x) / width;
		const blocks = (image === 0 ? sourceMeans : paddedMeans)[level];
		if (!blocks) {
			const data = (image === 0 ? source : padded).data;
			for (let c = 0; c < 3; c++) out[c] = u8(data, t * 4 + c);
			return;
		}
		const b = (y >> level) * blocks.across + (x >> level);
		for (let c = 0; c < 3; c++) out[c] = f32(blocks.means, b * 3 + c);
	};
	const ranges = islandRanges(source.data, islands, width, height, deepest + 1);
	const now = new Float32Array(RANGES);
	const filled = new Float32Array(3);
	const low = new Float32Array(RANGES);
	const high = new Float32Array(RANGES);
	/** @param {number} t The level whose samples first read a gutter texel's block. */
	const levelOf = (t) => Math.max(floor, firstLevel(u16(distance, t)));
	const texels = new Uint8Array(width * height);
	for (let t = 0; t < texels.length; t++) {
		if (islands[t] === 1 || u16(distance, t) > reach.texels) continue;
		const level = levelOf(t);
		meanAt(0, level, t, now);
		meanAt(1, level, t, filled);
		let moved = false;
		for (let c = 0; c < 3; c++) if (Math.abs(f32(now, c) - f32(filled, c)) > noise) moved = true;
		if (!moved) continue;
		const range = /** @type {(typeof ranges)[number]} */ (ranges[level]);
		const x = (t % width) >> (level + 1);
		const y = Math.floor(t / width) >> (level + 1);
		low.fill(0xffff);
		high.fill(0);
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				let bx = x + dx;
				let by = y + dy;
				if (bx < 0 || bx >= range.across) {
					if (!wrap.x) continue;
					bx = (bx + range.across) % range.across;
				}
				if (by < 0 || by >= range.down) {
					if (!wrap.y) continue;
					by = (by + range.down) % range.down;
				}
				const b = by * range.across + bx;
				for (let c = 0; c < RANGES; c++) {
					low[c] = Math.min(f32(low, c), u16(range.low, b * RANGES + c));
					high[c] = Math.max(f32(high, c), u16(range.high, b * RANGES + c));
				}
			}
		now[3] = f32(now, 0) + f32(now, 1) + f32(now, 2);
		for (let c = 0; c < RANGES; c++) {
			const widen = c < 3 ? noise : 3 * noise;
			if (f32(now, c) < f32(low, c) - widen || f32(now, c) > f32(high, c) + widen) texels[t] = 1;
		}
	}
	return {
		texels,
		/**
		 * Writes the color that a stray texel shows as: the mean of the block that makes it stray,
		 * which a paint of an island's color in a black block shows as too.
		 *
		 * @param {number} t
		 * @param {Float32Array} out
		 */
		color: (t, out) => meanAt(0, levelOf(t), t, out),
	};
}

/**
 * The share of the gutter that the fill would show beside an island and that is dark: the stray
 * texels whose red, green and blue are each at most the format's dark limit. A correct padding
 * leaves none, since its fill changed nothing, and the islands' own black is not stray.
 *
 * @typedef {object} SeamMeasure
 * @property {{ level: number, texels: number }} reach
 * @property {number} stray The gutter texels that the fill would move: black or of another color.
 * @property {number} dark The stray texels that are dark.
 * @property {number} share The dark stray texels as a share of the gutter, 0 when there is none.
 * @property {Uint8Array} texels 1 for each stray texel.
 */

/**
 * Measures the texels that a fill changes beyond the format's noise, and the dark share of them,
 * on an image and its filled copy.
 *
 * @param {Pixels} source
 * @param {Pixels} padded
 * @param {Uint8Array} islands
 * @param {number} padding
 * @param {ImageFormat} format
 * @param {number} levels The mip levels that the engine samples.
 * @param {Wrap} wrap
 * @param {TextureKind} [kind] How the slots that read the map use it, which sets the noise.
 * @returns {SeamMeasure}
 */
export function seamMeasure(source, padded, islands, padding, format, levels, wrap, kind) {
	const { width, height, data } = source;
	const reach = auditReach(padding, levels);
	const distance = chebyshevWalk(islands, width, height, wrap);
	const stray = strayTexels(
		source,
		padded,
		islands,
		distance,
		reach,
		wrap,
		noiseOf(format, kind),
		format !== 'png',
	);
	const darkest = DARK_LIMIT[format];
	let gutter = 0;
	let strayCount = 0;
	let dark = 0;
	for (let t = 0; t < stray.texels.length; t++) {
		if (islands[t] === 1) continue;
		gutter++;
		if (stray.texels[t] !== 1) continue;
		strayCount++;
		const i = t * 4;
		if (u8(data, i) <= darkest && u8(data, i + 1) <= darkest && u8(data, i + 2) <= darkest) dark++;
	}
	return {
		reach,
		stray: strayCount,
		dark,
		share: gutter === 0 ? 0 : dark / gutter,
		texels: stray.texels,
	};
}
