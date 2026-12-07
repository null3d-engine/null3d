// What the texture audit reads of one texture: its UV islands as the texture padding finds them,
// the space between them, the black there that the padding's fill would replace, how far each
// island lies from that black and from its nearest other island, and the share of the texture that
// the islands' colors cover before and after the fill. The fill runs on a copy of the pixels, and
// nothing is written.
//
// Distances are Chebyshev distances in texels, the larger of the two axes' steps, which is how far
// apart two texels lie for the square blocks that each mip level averages. On an axis whose
// sampler repeats the texture they cross its border, as the GPU's samples do.
import { imageHeader } from './audit-image.js';
import { fillSource, fullLevels } from './pad-image.js';
import {
	centerMask,
	darkestValue,
	darkTexel,
	gutterShare,
	islandMasks,
	NEAR_BLACK,
	padIslands,
	pureBlackShare,
	texelMoved,
	WRAP,
	wrapped,
} from './padding.js';

/** @import { TextureKind } from './encoder.js' */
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
 * @property {{ distance: number, level: number } | null} black The nearest texel of black that the
 *   fill would replace: its distance in texels from the island, and the first mip level whose
 *   samples of the island read it. Null when the texture holds no such texel, or its pixels were
 *   not read.
 * @property {boolean} atRisk True when that black lies within the audit's reach.
 */

/**
 * What the audit reads of a texture.
 *
 * @typedef {object} TextureMeasure
 * @property {number} width 0 when the tool could not read the image's size.
 * @property {number} height
 * @property {number} levels The mip levels that the engine samples.
 * @property {string} [unmeasured] Why the tool did not read the image's pixels. Its black,
 *   covered and black-distance figures are then null, and no island is at risk.
 * @property {number | null} gutter The share of its texels outside every island, or null when no
 *   island texel lies in it.
 * @property {number | null} gutterBlack The share of those texels whose red, green and blue are 0.
 * @property {number | null} gutterNearBlack The share of those texels whose red, green and blue are
 *   all at most the near-black value.
 * @property {{ now: number, padded: number } | null} covered The share of its texels that the
 *   islands' colors cover: the island texels, and the texels of the padding's ring around them
 *   that hold no black that the fill would replace. Now, and after the fill, which covers the
 *   whole ring.
 * @property {{ level: number, texels: number }} reach The last mip level that the audit checks,
 *   and how far from an island the samples of the levels up to it read.
 * @property {IslandRecord[]} islands
 */

/** The distance of a texel that a walk does not reach. */
const FAR = 0xffff;

/**
 * The value at an index that the caller knows lies inside the array.
 *
 * @param {ArrayLike<number>} array
 * @param {number} i
 */
const at = (array, i) => /** @type {number} */ (array[i]);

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
			let best = at(distance, t);
			if (best === 0) continue;
			let from = -1;
			if (inside && x > 0 && x < width - 1)
				for (let k = 0; k < 4; k++) {
					const n = t + at(offsets, k);
					const step = at(distance, n) + 1;
					if (step < best) {
						best = step;
						from = n;
					}
				}
			else
				for (let k = 0, near = earlier(x, y, width, height, wrap, forward, around); k < near; k++) {
					const n = at(around, k);
					const step = at(distance, n) + 1;
					if (step < best) {
						best = step;
						from = n;
					}
				}
			if (from < 0) continue;
			distance[t] = best;
			if (labels) labels[t] = at(labels, from);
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
			const t = at(queue, head);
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
		const known = at(apart, a);
		if (d < known || (d === known && b < at(nearest, a))) {
			apart[a] = d;
			nearest[a] = b;
		}
	};
	const offsets = Int32Array.of(-1, -width - 1, -width, -width + 1);
	const around = new Int32Array(4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const t = y * width + x;
			const a = at(labels, t);
			if (a < 0) continue;
			const inside = y > 0 && x > 0 && x < width - 1;
			const near = inside ? 4 : earlier(x, y, width, height, wrap, true, around);
			for (let k = 0; k < near; k++) {
				const n = inside ? t + at(offsets, k) : at(around, k);
				const b = at(labels, n);
				if (b === a || b < 0) continue;
				const d = at(distance, t) + at(distance, n) + 1;
				meet(a, b, d);
				meet(b, a, d);
			}
		}
	return { nearest, apart };
}

/**
 * The reach of the audit: the last mip level that it checks, and how far from an island the
 * samples of the levels up to it read. Each mip level halves the padding's ring, so the audit
 * checks the levels at which the ring is still a texel wide, or the texture's own levels where it
 * has fewer. A texel of level L averages a block of 2^L texels a side, and bilinear filtering
 * blends the next block, so its samples read texels up to 2^(L+1) - 1 from the island.
 *
 * @param {number} padding
 * @param {number} levels
 */
export function auditReach(padding, levels) {
	const level = Math.max(0, Math.min(Math.floor(Math.log2(padding)), levels - 1));
	return { level, texels: 2 ** (level + 1) - 1 };
}

/**
 * The first mip level whose samples of an island read a texel at a distance from it: the level L
 * whose reach, 2^(L+1) - 1 texels, first holds the distance.
 *
 * @param {number} distance From 1.
 */
export const firstLevel = (distance) => Math.floor(Math.log2(distance));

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
		const i = at(labels, t);
		if (i < 0) continue;
		const x = t % width;
		const y = (t - x) / width;
		texels[i] = at(texels, i) + 1;
		boxes[i * 4] = Math.min(at(boxes, i * 4), x);
		boxes[i * 4 + 1] = Math.min(at(boxes, i * 4 + 1), y);
		boxes[i * 4 + 2] = Math.max(at(boxes, i * 4 + 2), x);
		boxes[i * 4 + 3] = Math.max(at(boxes, i * 4 + 3), y);
	}
	const fromIslands = chebyshevWalk(islands, width, height, wrap, labels);
	const { nearest, apart } = nearestIslands(labels, fromIslands, width, height, wrap, count);

	/** @type {Set<string>[]} */
	const named = Array.from({ length: count }, () => new Set());
	for (const owner of job.owners)
		for (let k = 0; k + 1 < owner.middles.length; k += 2) {
			const u = at(owner.middles, k);
			const v = at(owner.middles, k + 1);
			if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
			const t =
				wrapped(Math.floor(v * height), height, owner.wrapT) * width +
				wrapped(Math.floor(u * width), width, owner.wrapS);
			if (at(fromIslands, t) <= 1) named[at(labels, t)]?.add(owner.mesh);
		}

	/** The nearest black that the fill would replace, for each island. */
	const black = new Int32Array(count).fill(FAR);
	/** @type {Pick<TextureMeasure, 'gutterBlack' | 'gutterNearBlack' | 'covered'>} */
	let measures = { gutterBlack: null, gutterNearBlack: null, covered: null };
	if (source && masks) {
		const before = source.pixels.data;
		const padded = { ...source.pixels, data: before.slice() };
		padIslands(padded, masks, job.padding, source.kind);
		const after = padded.data;
		const darkest = darkestValue(source.lossy);
		const ring = chebyshevWalk(masks.mask, width, height, INSIDE);
		const fillable = new Uint8Array(size);
		let coveredNow = 0;
		let coveredPadded = 0;
		for (let t = 0; t < size; t++) {
			// Black that the fill would replace: a dark texel outside the islands whose color the
			// fill moves past encode noise. Dark texels beside a dark island keep their color.
			if (islands[t] !== 1 && darkTexel(before, t, darkest) && texelMoved(before, after, t, 3))
				fillable[t] = 1;
			if (islands[t] === 1 || at(ring, t) <= job.padding) {
				coveredPadded++;
				if (fillable[t] === 0) coveredNow++;
			}
		}
		const fromBlack = chebyshevWalk(fillable, width, height, wrap);
		for (let t = 0; t < size; t++) {
			const i = at(labels, t);
			if (islands[t] === 1 && at(fromBlack, t) < at(black, i)) black[i] = at(fromBlack, t);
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
			const distance = at(black, i);
			const other = at(nearest, i);
			return {
				island: i + 1,
				meshes: [...(named[i] ?? [])].sort(),
				texels: at(texels, i),
				box: {
					min: /** @type {[number, number]} */ ([at(boxes, i * 4), at(boxes, i * 4 + 1)]),
					max: /** @type {[number, number]} */ ([at(boxes, i * 4 + 2), at(boxes, i * 4 + 3)]),
				},
				nearest: other < 0 ? null : { island: other + 1, gap: at(apart, i) - 1 },
				black: distance === FAR ? null : { distance, level: firstLevel(distance) },
				atRisk: distance <= reach.texels,
			};
		}),
	};
}
