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
	DARK_LIMIT,
	f32,
	gutterShare,
	i32,
	islandMasks,
	noiseOf,
	padIslands,
	paintedDarkShare,
	pureBlackShare,
	u8,
	u16,
	wrapped,
} from './padding.js';
import {
	auditReach,
	chebyshevWalk,
	earlier,
	FAR,
	firstLevel,
	INSIDE,
	strayTexels,
	wrapOf,
} from './seams.js';

/** @import { TextureKind } from './encoder.js' */
/** @import { Pixels } from './images.js' */
/** @import { CoverageGroup, AlphaRule, WrapCode } from './padding.js' */
/** @import { Wrap } from './seams.js' */

export { auditReach, firstLevel };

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
 * @property {AlphaRule[] | null} alpha The alpha rules of the materials that read the texture as
 *   their base color, or null when none does.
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
 *   all at most the format's dark limit.
 * @property {number | null} dark For a texture that a material reads as its base color, the share
 *   of its island texels whose brightest channel is below {@link import('./padding.js').PAINTED_DARK}:
 *   shading painted into the map.
 * @property {{ now: number, padded: number } | null} covered The share of its texels that the
 *   islands' colors cover: the island texels, and the texels of the padding's ring around them
 *   that are not stray. Now, and after the fill, which covers the whole ring.
 * @property {{ level: number, texels: number }} reach The last mip level that the audit checks,
 *   and how far from an island the samples of the levels up to it read.
 * @property {IslandRecord[]} islands
 */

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
		dark: null,
		covered: null,
		reach,
		islands: [],
	};
	if (width === 0 || height === 0) return empty;
	const size = width * height;
	const masks = source ? islandMasks(job.coverage, source.pixels, source.format) : undefined;
	const islands = masks?.islands ?? centerMask(job.coverage, width, height);
	const labels = new Int32Array(size);
	// A sampler that repeats the texture reads across its border, so distances to other islands
	// and to black cross it. An island is a run of texels inside the image, and the fill's rings
	// stop at the border.
	const wrap = wrapOf(job.coverage);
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
	/** @type {Pick<TextureMeasure, 'gutterBlack' | 'gutterNearBlack' | 'dark' | 'covered'>} */
	let measures = { gutterBlack: null, gutterNearBlack: null, dark: null, covered: null };
	if (source && masks) {
		const before = source.pixels.data;
		const padded = { ...source.pixels, data: before.slice() };
		padIslands(padded, masks, job.padding, source.kind);
		const noise = noiseOf(source.format, job.kind);
		const stray = strayTexels(
			source.pixels,
			padded,
			islands,
			fromIslands,
			reach,
			wrap,
			noise,
			source.format !== 'png',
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
			gutterNearBlack: pureBlackShare(source.pixels, islands, DARK_LIMIT[source.format]),
			dark: job.alpha ? paintedDarkShare(before, islands, job.alpha) : null,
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
