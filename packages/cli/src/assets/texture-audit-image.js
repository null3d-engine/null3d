// What the texture audit reads of one texture: its UV islands as the texture padding finds them,
// the space between them, the texels there that would show another color beside an island at the
// mip levels that read them, how far each island lies from those texels and from its nearest other
// island, and the share of the texture that the islands' colors cover before and after the fill.
// The fill runs on a copy of the pixels, and nothing is written.
//
// Distances are Chebyshev distances in texels, the larger of the two axes' steps, which is how far
// apart two texels lie for the square blocks that each mip level averages. On an axis whose
// sampler repeats the texture they cross its border, as the GPU's samples do.
import { imageHeader } from './audit-image.js';
import { fillSource, fullLevels } from './pad-image.js';
import {
	centerMask,
	f32,
	f64,
	gutterShare,
	i32,
	islandMasks,
	NEAR_BLACK,
	padIslands,
	pureBlackShare,
	u8,
	u16,
	WRAP,
	wrapped,
} from './padding.js';
import { basisCodec } from './textures.js';

/** @import { TextureKind } from './encoder.js' */
/** @import { Pixels } from './images.js' */
/** @import { CoverageGroup, WrapCode } from './padding.js' */

/**
 * The triangles of one mesh that read a texture through one material slot, by their middles.
 *
 * @typedef {object} TextureOwner
 * @property {string} mesh The mesh's name.
 * @property {WrapCode} wrapS
 * @property {WrapCode} wrapT
 * @property {Float32Array} middles The u and v of each triangle's middle, through the slot's
 *   texture transform.
 */

/**
 * A texture to audit.
 *
 * @typedef {object} TextureAuditJob
 * @property {Uint8Array} bytes The image file.
 * @property {string} mimeType
 * @property {TextureKind} kind What the slots that read it hold, which sets how the fill averages.
 * @property {number} padding The ring of texels around each island that the fill copies its edge
 *   into, from 1.
 * @property {CoverageGroup[]} coverage The triangles that read the texture, which mark its islands.
 * @property {TextureOwner[]} owners The same triangles by mesh, which name the islands.
 */

/**
 * One UV island of a texture: texels whose centers the triangles cover, each joined to the next
 * by a side or a corner.
 *
 * @typedef {object} IslandRecord
 * @property {number} island Its number in the texture, from 1, in the order of its first texel,
 *   row by row from the top.
 * @property {string[]} meshes The meshes whose triangles have their middles on it or beside it.
 * @property {number} texels
 * @property {{ min: [number, number], max: [number, number] }} box The first and last column and
 *   row of its texels.
 * @property {{ island: number, gap: number } | null} nearest Its nearest other island, and the
 *   texels between the two, or null for a texture of one island.
 * @property {{ distance: number, level: number } | null} seam The nearest stray texel within the
 *   audit's reach whose color differs from the island's by more than the encode noise: its
 *   distance in texels from the island, and the first mip level whose samples of the island read
 *   it. Null when no such texel lies within reach, or the texture's pixels were not read.
 * @property {boolean} atRisk True when the island has such a texel.
 */

/**
 * What the audit reads of a texture.
 *
 * @typedef {object} TextureMeasure
 * @property {number} width 0 when the tool could not read the image's size.
 * @property {number} height
 * @property {number} levels The mip levels that the engine samples.
 * @property {string} [unmeasured] Why the tool did not read the image's pixels. Its black,
 *   covered and seam figures are then null, and no island is at risk.
 * @property {number | null} gutter The share of its texels outside every island, or null when no
 *   island texel lies in it.
 * @property {number | null} gutterBlack The share of those texels whose red, green and blue are 0.
 * @property {number | null} gutterNearBlack The share of those texels whose red, green and blue are
 *   all at most the near-black value.
 * @property {{ now: number, padded: number } | null} covered The share of its texels that the
 *   islands' colors cover: the island texels, and the texels of the padding's ring around them
 *   that are not stray. Now, and after the fill, which covers the whole ring.
 * @property {{ level: number, texels: number }} reach The last mip level that the audit checks,
 *   and how far from an island the samples of the levels up to it read.
 * @property {IslandRecord[]} islands
 */

/** The distance of a texel that a walk does not reach. */
const FAR = 0xffff;

/**
 * The axes on which a texture's samplers read across its border: those whose wrap mode repeats it.
 *
 * @typedef {{ x: boolean, y: boolean }} Wrap
 */

/** No axis wraps, as for the fill's rings, which stop at the border. */
const INSIDE = /** @type {Wrap} */ ({ x: false, y: false });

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
function earlier(x, y, width, height, wrap, forward, out) {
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
function chebyshevWalk(sources, width, height, wrap, labels) {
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
 * Numbers the islands of a mask: each run of island texels joined by sides or corners inside the
 * image takes one number, from 0, in the order of its first texel, row by row. Every other texel
 * takes -1.
 *
 * @param {Uint8Array} islands 1 for each island texel.
 * @param {number} width
 * @param {number} height
 * @param {Int32Array} labels Takes the numbers.
 * @returns {number} The count of islands.
 */
function numberIslands(islands, width, height, labels) {
	const queue = new Int32Array(islands.length);
	labels.fill(-1);
	let count = 0;
	for (let first = 0; first < islands.length; first++) {
		if (islands[first] !== 1 || labels[first] !== -1) continue;
		labels[first] = count;
		queue[0] = first;
		for (let head = 0, tail = 1; head < tail; head++) {
			const t = i32(queue, head);
			const x = t % width;
			const y = (t - x) / width;
			const x0 = x > 0 ? x - 1 : x;
			const x1 = x < width - 1 ? x + 1 : x;
			for (let ny = y > 0 ? y - 1 : y, y1 = y < height - 1 ? y + 1 : y; ny <= y1; ny++)
				for (let n = ny * width + x0, end = ny * width + x1; n <= end; n++)
					if (islands[n] === 1 && labels[n] === -1) {
						labels[n] = count;
						queue[tail++] = n;
					}
		}
		count++;
	}
	return count;
}

/**
 * Each island's nearest other island and the Chebyshev distance between their nearest texels. A
 * transform from every island gives each texel its nearest island and its distance from it. Where
 * two neighbouring texels take different islands, those islands lie at most the two distances and
 * the step between them apart, and the least such sum for an island is its distance from the
 * nearest other island. Each pair of neighbours counts once, as a texel and one of the four before
 * it. Ties go to the island of the lower number.
 *
 * @param {Int32Array} labels Each texel's nearest island.
 * @param {Uint16Array} distance Each texel's distance from it.
 * @param {number} width
 * @param {number} height
 * @param {Wrap} wrap
 * @param {number} count
 */
function nearestIslands(labels, distance, width, height, wrap, count) {
	const nearest = new Int32Array(count).fill(-1);
	const apart = new Int32Array(count).fill(FAR * 2);
	/**
	 * @param {number} a
	 * @param {number} b
	 * @param {number} d
	 */
	const meet = (a, b, d) => {
		const known = i32(apart, a);
		if (d < known || (d === known && b < i32(nearest, a))) {
			apart[a] = d;
			nearest[a] = b;
		}
	};
	const offsets = Int32Array.of(-1, -width - 1, -width, -width + 1);
	const around = new Int32Array(4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const t = y * width + x;
			const a = i32(labels, t);
			if (a < 0) continue;
			const inside = y > 0 && x > 0 && x < width - 1;
			const near = inside ? 4 : earlier(x, y, width, height, wrap, true, around);
			for (let k = 0; k < near; k++) {
				const n = inside ? t + i32(offsets, k) : i32(around, k);
				const b = i32(labels, n);
				if (b === a || b < 0) continue;
				const d = u16(distance, t) + u16(distance, n) + 1;
				meet(a, b, d);
				meet(b, a, d);
			}
		}
	return { nearest, apart };
}

/**
 * How far past an island's edge the bilinear samples of a mip level read, in texels of the top
 * level. A texel of level L averages a block of 2^L texels a side. A sample inside the island
 * blends the four level-L texels around it, and the far ones end one and a half blocks past the
 * edge at most, over every alignment of the island to the level's blocks.
 *
 * @param {number} level
 */
const levelReach = (level) => Math.floor(1.5 * 2 ** level);

/**
 * The reach of the audit: the last mip level that it checks, and how far from an island the
 * samples of the levels up to it read. Each mip level halves the padding's ring, so the audit
 * checks the levels at which the ring is still a texel wide, or the texture's own levels where it
 * has fewer.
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
 * The least difference, in steps of 255, that the audit counts as another color in each format: how
 * far an encode and a second fill move a correctly padded gutter. Each figure is the smallest step
 * of 8 at which no correctly padded texture of the real sample models has an island at risk, plus
 * one step. D-452 gives the sweep.
 */
export const ENCODE_NOISE = /** @type {const} */ ({ png: 32, jpeg: 24, etc1s: 40, uastc: 24 });

/**
 * The encode noise of a texture's file.
 *
 * @param {string} mimeType
 * @param {Uint8Array} bytes
 */
function encodeNoise(mimeType, bytes) {
	if (mimeType === 'image/png') return ENCODE_NOISE.png;
	if (mimeType === 'image/jpeg') return ENCODE_NOISE.jpeg;
	return basisCodec(bytes) === 'uastc' ? ENCODE_NOISE.uastc : ENCODE_NOISE.etc1s;
}

/**
 * The level of the smallest blocks whose means the audit compares in a lossy file: the 4 x 4
 * blocks that ETC1S, UASTC and a JPEG's color encode, whose means keep their colors far better than
 * their single texels do.
 */
const CODEC_BLOCK_LEVEL = 2;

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
function strayTexels(source, padded, islands, distance, reach, wrap, noise, lossy) {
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
 * Audits one texture. A texture whose pixels the tool cannot read still gets its islands and their
 * distances, from the size in its header.
 *
 * @param {TextureAuditJob} job
 * @returns {Promise<TextureMeasure>}
 */
export async function measureTexture(job) {
	let read;
	try {
		read = await fillSource(job.bytes, job.mimeType, job.kind);
	} catch (error) {
		read = `the tool cannot read it: ${error instanceof Error ? error.message : String(error)}`;
	}
	const source = typeof read === 'string' ? undefined : read;
	const header = source ? undefined : imageHeader(job.bytes, job.mimeType);
	const width = source?.pixels.width ?? header?.width ?? 0;
	const height = source?.pixels.height ?? header?.height ?? 0;
	const levels =
		source?.levels ??
		(job.mimeType === 'image/ktx2' ? (header?.levels ?? 1) : fullLevels(width, height));
	const reach = auditReach(job.padding, levels);
	/** @type {TextureMeasure} */
	const empty = {
		width,
		height,
		levels,
		...(typeof read === 'string' && { unmeasured: read }),
		gutter: null,
		gutterBlack: null,
		gutterNearBlack: null,
		covered: null,
		reach,
		islands: [],
	};
	if (width === 0 || height === 0) return empty;
	const size = width * height;
	const masks = source ? islandMasks(job.coverage, source.pixels, source.lossy) : undefined;
	const islands = masks?.islands ?? centerMask(job.coverage, width, height);
	const labels = new Int32Array(size);
	// A sampler that repeats the texture reads across its border, so distances to other islands
	// and to black cross it. An island is a run of texels inside the image, and the fill's rings
	// stop at the border.
	const wrap = {
		x: job.coverage.some((group) => group.wrapS === WRAP.repeat),
		y: job.coverage.some((group) => group.wrapT === WRAP.repeat),
	};
	const count = numberIslands(islands, width, height, labels);
	if (count === 0) return empty;

	const texels = new Int32Array(count);
	const boxes = new Int32Array(count * 4);
	for (let i = 0; i < count; i++) boxes.set([width, height, -1, -1], i * 4);
	for (let t = 0; t < size; t++) {
		const i = i32(labels, t);
		if (i < 0) continue;
		const x = t % width;
		const y = (t - x) / width;
		texels[i] = i32(texels, i) + 1;
		boxes[i * 4] = Math.min(i32(boxes, i * 4), x);
		boxes[i * 4 + 1] = Math.min(i32(boxes, i * 4 + 1), y);
		boxes[i * 4 + 2] = Math.max(i32(boxes, i * 4 + 2), x);
		boxes[i * 4 + 3] = Math.max(i32(boxes, i * 4 + 3), y);
	}
	const fromIslands = chebyshevWalk(islands, width, height, wrap, labels);
	const { nearest, apart } = nearestIslands(labels, fromIslands, width, height, wrap, count);

	/** @type {Set<string>[]} */
	const named = Array.from({ length: count }, () => new Set());
	for (const owner of job.owners)
		for (let k = 0; k + 1 < owner.middles.length; k += 2) {
			const u = f32(owner.middles, k);
			const v = f32(owner.middles, k + 1);
			if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
			const t =
				wrapped(Math.floor(v * height), height, owner.wrapT) * width +
				wrapped(Math.floor(u * width), width, owner.wrapS);
			if (u16(fromIslands, t) <= 1) named[i32(labels, t)]?.add(owner.mesh);
		}

	/** The nearest stray texel of another color, for each island. */
	const seam = new Int32Array(count).fill(FAR);
	/** @type {Pick<TextureMeasure, 'gutterBlack' | 'gutterNearBlack' | 'covered'>} */
	let measures = { gutterBlack: null, gutterNearBlack: null, covered: null };
	if (source && masks) {
		const before = source.pixels.data;
		const padded = { ...source.pixels, data: before.slice() };
		padIslands(padded, masks, job.padding, source.kind);
		const noise = encodeNoise(job.mimeType, job.bytes);
		const stray = strayTexels(
			source.pixels,
			padded,
			islands,
			fromIslands,
			reach,
			wrap,
			noise,
			source.lossy,
		);
		const ring = chebyshevWalk(masks.mask, width, height, INSIDE);
		let coveredNow = 0;
		let coveredPadded = 0;
		for (let t = 0; t < size; t++)
			if (islands[t] === 1 || u16(ring, t) <= job.padding) {
				coveredPadded++;
				if (stray.texels[t] === 0) coveredNow++;
			}
		const nearestStray = new Int32Array(size).fill(-1);
		for (let t = 0; t < size; t++) if (stray.texels[t] === 1) nearestStray[t] = t;
		const fromStray = chebyshevWalk(stray.texels, width, height, wrap, nearestStray);
		const mean = new Float32Array(3);
		for (let t = 0; t < size; t++) {
			const g = i32(nearestStray, t);
			const d = u16(fromStray, t);
			const i = i32(labels, t);
			if (islands[t] !== 1 || g < 0 || d > reach.texels || d >= i32(seam, i)) continue;
			// A stray texel of the island's own color, as over a dark island's black gutter, shows
			// no seam on it.
			stray.color(g, mean);
			for (let c = 0; c < 3; c++)
				if (Math.abs(u8(before, t * 4 + c) - f32(mean, c)) > noise) {
					seam[i] = d;
					break;
				}
		}
		measures = {
			gutterBlack: pureBlackShare(source.pixels, islands),
			gutterNearBlack: pureBlackShare(source.pixels, islands, NEAR_BLACK),
			covered: { now: coveredNow / size, padded: coveredPadded / size },
		};
	}

	return {
		...empty,
		gutter: gutterShare(islands),
		...measures,
		islands: Array.from({ length: count }, (_, i) => {
			const distance = i32(seam, i);
			const other = i32(nearest, i);
			return {
				island: i + 1,
				meshes: [...(named[i] ?? [])].sort(),
				texels: i32(texels, i),
				box: {
					min: /** @type {[number, number]} */ ([i32(boxes, i * 4), i32(boxes, i * 4 + 1)]),
					max: /** @type {[number, number]} */ ([i32(boxes, i * 4 + 2), i32(boxes, i * 4 + 3)]),
				},
				nearest: other < 0 ? null : { island: other + 1, gap: i32(apart, i) - 1 },
				seam: distance === FAR ? null : { distance, level: firstLevel(distance) },
				atRisk: distance !== FAR,
			};
		}),
	};
}
