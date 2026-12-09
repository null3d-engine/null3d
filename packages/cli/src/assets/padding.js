// Texture padding: the texels between a texture's UV islands, the gutter, take the colors of the
// islands around them, so mip levels that average island and gutter texels show no seam. A ring
// of texels next to each island copies the island's edge, and the rest of the gutter takes the
// averages of the islands nearby. The fill uses only integer additions, divisions and rounding,
// and the island test and the normals' lengths use only IEEE arithmetic, which every machine
// rounds alike. So the same image and triangles give the same pixels on every machine. A rotated
// texture transform is the one exception: the sine and cosine that place its triangles may differ
// in their last bit between machines, which can move a texel on an island's edge.

import { linearToSrgb, srgbToLinear } from './images.js';

/** @import { TextureKind } from './encoder.js' */
/** @import { Pixels } from './images.js' */

/**
 * An image's texels as the fill works on them: four channels a texel, 8-bit as stored, or 16-bit
 * linear light for a color map.
 *
 * @typedef {object} Texels
 * @property {number} width
 * @property {number} height
 * @property {Uint8Array | Uint16Array} data
 */

/** The texels of ring that each island gets when a command asks for none. */
export const DEFAULT_TEXTURE_PADDING = 8;

/**
 * The least difference, in steps of 255, that the texture audit counts as another color in each
 * format: how far an encode and a second fill move a correctly padded gutter. Each figure is the
 * smallest step of 8 at which no correctly padded texture of the real sample models has an island
 * at risk, plus one step. D-452 gives the sweep.
 */
export const ENCODE_NOISE = /** @type {const} */ ({ png: 32, jpeg: 24, etc1s: 40, uastc: 24 });

/**
 * An image's format as the fill and the audit tell them apart: PNG, JPEG, or the codec of a KTX2
 * file of Basis Universal data.
 *
 * @typedef {keyof typeof ENCODE_NOISE} ImageFormat
 */

/**
 * The largest red, green and blue of a texel that counts as dark in each format, in the fill, the
 * texture audit and the reports' near-black shares: a near-black value in a PNG, and the encode
 * noise in a lossy format, whose encode lifts black further. A dark limit at most the format's
 * noise keeps the fill and the audit in step. Two dark colors then differ by no more than the
 * noise in any channel, so black beside a dark island, which the fill keeps, is no other color to
 * the audit.
 *
 * @type {Readonly<Record<ImageFormat, number>>}
 */
export const DARK_LIMIT = Object.freeze({
	png: 16,
	jpeg: ENCODE_NOISE.jpeg,
	etc1s: ENCODE_NOISE.etc1s,
	uastc: ENCODE_NOISE.uastc,
});

for (const [format, limit] of Object.entries(DARK_LIMIT))
	if (limit > ENCODE_NOISE[/** @type {ImageFormat} */ (format)])
		throw new Error(
			`the dark limit of ${format}, ${limit}, passes its encode noise, so the fill would keep black that the texture audit names`,
		);

/**
 * The least change, in steps of 255, that an encode of a normal map moves a block's mean by, for
 * each format. A normal map's three channels are one direction. The audit compares a decoded page
 * with a fresh fill of it, and the fill renormalizes a normal map's gutter: on a correctly padded
 * page its recomputed 4 x 4 block means lie up to 52 steps from the encoded ones. The UASTC
 * encoder's own block error is at most 6 steps. The sweep's least figure at which Khronos's ToyCar
 * normal map, padded and encoded at the tool's settings, has no island at risk is 56; the table's
 * one-step margin makes 64. A color map keeps `ENCODE_NOISE`.
 *
 * @type {Record<ImageFormat, number>}
 */
export const NORMAL_NOISE = /** @type {Record<ImageFormat, number>} */ ({
	...ENCODE_NOISE,
	uastc: 64,
});

/**
 * The noise that the audit compares a block's mean against, for a map's format and kind.
 *
 * @param {ImageFormat} format
 * @param {TextureKind} [kind]
 */
export const noiseOf = (format, kind) => (kind === 'normal' ? NORMAL_NOISE : ENCODE_NOISE)[format];

/** How a sampler reads texture coordinates past 0 to 1, as glTF's wrap modes give it. */
export const WRAP = /** @type {const} */ ({ repeat: 0, mirror: 1, clamp: 2 });

/** @typedef {(typeof WRAP)[keyof typeof WRAP]} WrapCode */

/** The kinds in the order that wins when slots of several kinds read one image. */
export const KIND_ORDER = /** @type {TextureKind[]} */ (['normal', 'color', 'data']);

/**
 * How a material's alpha mode decides whether a texel of its map shows: `OPAQUE` keeps every
 * texel, `MASK` keeps those at or above the cutoff, and `BLEND` keeps those above 0.
 *
 * @typedef {{ mode: 'OPAQUE' | 'MASK' | 'BLEND', cutoff: number }} AlphaRule
 */

/** The brightest channel of a stored sRGB texel that counts as shading painted into a map. */
export const PAINTED_DARK = 90;

/**
 * The share of an image's island texels whose brightest stored channel is below
 * {@link PAINTED_DARK}: shading that a bake painted into a color map, which bakes again under the
 * light map. A texel that every rule hides, below a mask's cutoff or at alpha 0 in a blend, does
 * not count, since no frame shows it.
 *
 * @param {Uint8Array} data RGBA texels.
 * @param {Uint8Array} islands 1 for each island texel.
 * @param {readonly AlphaRule[]} rules The base color readers of the image.
 */
export function paintedDarkShare(data, islands, rules) {
	let counted = 0;
	let dark = 0;
	for (let t = 0; t < islands.length; t++) {
		if (islands[t] !== 1) continue;
		const alpha = u8(data, t * 4 + 3);
		const shown = rules.some(
			(rule) =>
				rule.mode === 'OPAQUE' ||
				(rule.mode === 'MASK' && alpha >= rule.cutoff * 255) ||
				(rule.mode === 'BLEND' && alpha > 0),
		);
		if (!shown) continue;
		counted++;
		if (
			u8(data, t * 4) < PAINTED_DARK &&
			u8(data, t * 4 + 1) < PAINTED_DARK &&
			u8(data, t * 4 + 2) < PAINTED_DARK
		)
			dark++;
	}
	return counted === 0 ? 0 : dark / counted;
}

/**
 * The triangles of the meshes that read a texture through one sampler: three pairs of texture
 * coordinates for each triangle, with the texture transform of the slot applied.
 *
 * @typedef {object} CoverageGroup
 * @property {WrapCode} wrapS
 * @property {WrapCode} wrapT
 * @property {Float32Array} uvs The triangles at the texture coordinates that the model stores.
 * @property {Float32Array} [unrounded] The same triangles at the source's texture coordinates,
 *   when the output stores them rounded to 16 bits. A texel whose center only one of them covers
 *   is then no island texel.
 */

/**
 * The masks of an image's islands, as `islandMasks` gives them: 1 for each texel in the mask,
 * 0 for the rest.
 *
 * @typedef {object} IslandMasks
 * @property {Uint8Array} islands The texels whose centers the triangles cover.
 * @property {Uint8Array} mask The texels that the fill copies outward as they are.
 * @property {Uint8Array} [first] The texels that the fill gives the island's colors before it
 *   copies them outward. Without it, the fill copies only the first mask.
 */

/**
 * A triangle whose rows span more than this many images along a repeating axis reaches every row
 * of the image many times over. The tool then marks each row with the triangle's whole span
 * across, which keeps every texel it reads, instead of drawing each repeat.
 */
const TILED_SPAN = 4;

/**
 * The value at an index that the caller knows lies inside a byte array. Each kind of array has
 * its own reader, so that the engine reads every kind as fast as a plain index. A reader that
 * sees many kinds reads each of them several times slower.
 *
 * @param {Uint8Array} array
 * @param {number} i
 */
export const u8 = (array, i) => /** @type {number} */ (array[i]);

/**
 * The value at an index that the caller knows lies inside an array of 16-bit integers.
 *
 * @param {Uint16Array} array
 * @param {number} i
 */
export const u16 = (array, i) => /** @type {number} */ (array[i]);

/**
 * The value at an index that the caller knows lies inside the fill's texels, 8-bit as stored or
 * 16-bit in linear light.
 *
 * @param {Uint8Array | Uint16Array} array
 * @param {number} i
 */
const texel = (array, i) => /** @type {number} */ (array[i]);

/**
 * The value at an index that the caller knows lies inside an array of 32-bit integers.
 *
 * @param {Int32Array} array
 * @param {number} i
 */
export const i32 = (array, i) => /** @type {number} */ (array[i]);

/**
 * The value at an index that the caller knows lies inside an array of 32-bit floats.
 *
 * @param {Float32Array} array
 * @param {number} i
 */
export const f32 = (array, i) => /** @type {number} */ (array[i]);

/**
 * The value at an index that the caller knows lies inside an array of 64-bit floats.
 *
 * @param {Float64Array} array
 * @param {number} i
 */
export const f64 = (array, i) => /** @type {number} */ (array[i]);

/**
 * The texel that an index past the image's side reads, by the sampler's wrap mode.
 *
 * @param {number} i
 * @param {number} side
 * @param {WrapCode} wrap
 */
export function wrapped(i, side, wrap) {
	if (wrap === WRAP.clamp) return i < 0 ? 0 : i >= side ? side - 1 : i;
	if (wrap === WRAP.mirror) {
		const m = ((i % (2 * side)) + 2 * side) % (2 * side);
		return m < side ? m : 2 * side - 1 - m;
	}
	return ((i % side) + side) % side;
}

/** A texel's flag in a coverage mask: a triangle overlaps the inside of its square. */
const TOUCHED = 1;

/** A texel's flag in a coverage mask: a triangle covers its center, edges included. */
const CENTER = 2;

/** A texel's flag in a coverage mask: a triangle covers its top left corner, edges included. */
const CORNER = 4;

/** The run of texels below which a loop marks them faster than a call to `fill`. */
const SHORT_RUN = 64;

/**
 * Gives the texels of a mask from one index to before another a set of flags. When the set is
 * every flag that the mask holds, the texels take it whole, which a fill does fast.
 *
 * @param {Uint8Array} mask
 * @param {number} from
 * @param {number} to
 * @param {number} flags
 * @param {number} all Every flag that the mask holds.
 */
function mark(mask, from, to, flags, all) {
	if (flags !== all) addFlag(mask, from, to, flags);
	else if (to - from >= SHORT_RUN) mask.fill(flags, from, to);
	else for (let i = from; i < to; i++) mask[i] = flags;
}

/**
 * Gives the texels from column `c0` to column `c1` of one row a set of flags, as the sampler's
 * wrap mode reads them.
 *
 * @param {Uint8Array} mask
 * @param {number} row The index of the row's first texel.
 * @param {number} width
 * @param {number} c0
 * @param {number} c1
 * @param {WrapCode} wrap
 * @param {number} flags
 * @param {number} all Every flag that the mask holds.
 */
function markRow(mask, row, width, c0, c1, wrap, flags, all) {
	const length = c1 - c0 + 1;
	if (wrap === WRAP.clamp) {
		mark(mask, row + wrapped(c0, width, wrap), row + wrapped(c1, width, wrap) + 1, flags, all);
	} else if (wrap === WRAP.repeat) {
		if (length >= width) {
			mark(mask, row, row + width, flags, all);
			return;
		}
		const start = c0 >= 0 && c0 < width ? c0 : wrapped(c0, width, wrap);
		const end = start + length;
		mark(mask, row + start, row + Math.min(end, width), flags, all);
		if (end > width) mark(mask, row, row + end - width, flags, all);
	} else if (length >= 2 * width) mark(mask, row, row + width, flags, all);
	else
		for (let c = c0; c <= c1; c++) {
			const i = row + wrapped(c, width, wrap);
			mask[i] = u8(mask, i) | flags;
		}
}

/**
 * Adds a flag to the texels of a mask from one index to before another.
 *
 * @param {Uint8Array} mask
 * @param {number} from
 * @param {number} to
 * @param {number} flag
 */
function addFlag(mask, from, to, flag) {
	for (let i = from; i < to; i++) mask[i] = u8(mask, i) | flag;
}

/**
 * Gives one row its touched, center and corner flags, each over its own columns: from `t0` to
 * `t1`, `m0` to `m1` and `p0` to `p1`, where a last column before its first marks none. The
 * columns that every flag of the mask marks take the whole set at once.
 *
 * @param {Uint8Array} mask
 * @param {number} row The index of the row's first texel.
 * @param {number} width
 * @param {WrapCode} wrap
 * @param {number} all Every flag that the mask holds.
 * @param {number} t0
 * @param {number} t1
 * @param {number} m0
 * @param {number} m1
 * @param {number} p0
 * @param {number} p1
 */
function markColumns(mask, row, width, wrap, all, t0, t1, m0, m1, p0, p1) {
	const lo = Math.min(t1 >= t0 ? t0 : width, m1 >= m0 ? m0 : width, p1 >= p0 ? p0 : width);
	const hi = Math.max(t1 >= t0 ? t1 : -1, m1 >= m0 ? m1 : -1, p1 >= p0 ? p1 : -1);
	if (hi < lo) return;
	if (lo < 0 || hi >= width) {
		if (t1 >= t0) markRow(mask, row, width, t0, t1, wrap, TOUCHED, all);
		if (m1 >= m0) markRow(mask, row, width, m0, m1, wrap, CENTER, all);
		if (p1 >= p0) markRow(mask, row, width, p0, p1, wrap, CORNER, all);
		return;
	}
	// The columns that every flag marks: none when a flag of the mask marks no column here.
	let inner0 = 0;
	let inner1 = width - 1;
	if ((all & TOUCHED) !== 0) {
		inner0 = Math.max(inner0, t0);
		inner1 = Math.min(inner1, t1);
	}
	if ((all & CENTER) !== 0) {
		inner0 = Math.max(inner0, m0);
		inner1 = Math.min(inner1, m1);
	}
	if ((all & CORNER) !== 0) {
		inner0 = Math.max(inner0, p0);
		inner1 = Math.min(inner1, p1);
	}
	if (inner1 >= inner0) mark(mask, row + inner0, row + inner1 + 1, all, all);
	else {
		inner0 = width;
		inner1 = width;
	}
	// Each flag's columns on either side of the shared ones, which are few.
	if ((all & TOUCHED) !== 0) {
		for (let i = row + t0, end = row + Math.min(t1 + 1, inner0); i < end; i++)
			mask[i] = u8(mask, i) | TOUCHED;
		for (let i = row + Math.max(t0, inner1 + 1), end = row + t1 + 1; i < end; i++)
			mask[i] = u8(mask, i) | TOUCHED;
	}
	if ((all & CENTER) !== 0) {
		for (let i = row + m0, end = row + Math.min(m1 + 1, inner0); i < end; i++)
			mask[i] = u8(mask, i) | CENTER;
		for (let i = row + Math.max(m0, inner1 + 1), end = row + m1 + 1; i < end; i++)
			mask[i] = u8(mask, i) | CENTER;
	}
	if ((all & CORNER) !== 0) {
		for (let i = row + p0, end = row + Math.min(p1 + 1, inner0); i < end; i++)
			mask[i] = u8(mask, i) | CORNER;
		for (let i = row + Math.max(p0, inner1 + 1), end = row + p1 + 1; i < end; i++)
			mask[i] = u8(mask, i) | CORNER;
	}
}

/** The span of x that `bandSpan` finds, kept here so the search makes no new array. */
const SPAN = new Float64Array(2);

/**
 * Finds the span of x that a triangle covers between two heights, `lo` and `hi`, either of which
 * may be infinite, and keeps it in `SPAN`.
 *
 * @param {Float64Array} xs
 * @param {Float64Array} ys
 * @param {number} lo
 * @param {number} hi
 * @returns {boolean} False when the triangle does not reach that band.
 */
function bandSpan(xs, ys, lo, hi) {
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	for (let k = 0; k < 3; k++) {
		const next = k === 2 ? 0 : k + 1;
		const x0 = f64(xs, k);
		const y0 = f64(ys, k);
		const x1 = f64(xs, next);
		const y1 = f64(ys, next);
		if (y0 >= lo && y0 <= hi) {
			if (x0 < min) min = x0;
			if (x0 > max) max = x0;
		}
		for (let side = 0; side < 2; side++) {
			const y = side === 0 ? lo : hi;
			if ((side === 1 && hi === lo) || !Number.isFinite(y) || (y0 - y) * (y1 - y) >= 0) continue;
			const x = x0 + ((x1 - x0) * (y - y0)) / (y1 - y0);
			if (x < min) min = x;
			if (x > max) max = x;
		}
	}
	SPAN[0] = min;
	SPAN[1] = max;
	return min <= max;
}

/**
 * Rounds down to a whole number. Adding zero turns negative zero into zero, which the engine then
 * keeps as a small integer, so the drawing stays on its fast path.
 *
 * @param {number} x
 */
const floor = (x) => Math.floor(x) + 0;

/**
 * Rounds up to a whole number, never negative zero, as `floor` does.
 *
 * @param {number} x
 */
const ceil = (x) => Math.ceil(x) + 0;

/** A triangle's corners in texels, kept here so the drawing makes no new array. */
const XS = new Float64Array(3);
const YS = new Float64Array(3);

/**
 * The spans of x where a triangle meets three heights of a row: its top, its middle and its
 * bottom, each as a pair of the least and the greatest x. An empty span holds an infinite pair
 * the wrong way round.
 */
const LINES = new Float64Array(6);

/**
 * Finds where a triangle meets the line at a height, edges and corners included, and keeps the
 * span in `LINES` at an offset.
 *
 * @param {number} y
 * @param {number} o 0 for the top of a row, 2 for its middle, 4 for its bottom.
 */
function lineSpan(y, o) {
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	for (let k = 0; k < 3; k++) {
		const next = k === 2 ? 0 : k + 1;
		const y0 = f64(YS, k);
		const y1 = f64(YS, next);
		// A corner on the line counts at its own place, and an edge counts where it crosses.
		let x;
		if (y0 === y) x = f64(XS, k);
		else if ((y0 - y) * (y1 - y) < 0) {
			const x0 = f64(XS, k);
			x = x0 + ((f64(XS, next) - x0) * (y - y0)) / (y1 - y0);
		} else continue;
		if (x < min) min = x;
		if (x > max) max = x;
	}
	LINES[o] = min;
	LINES[o + 1] = max;
}

/**
 * Gives the texels that a triangle reaches their flags, row by row. A texel of a triangle with
 * area counts as touched when the triangle overlaps the inside of its square, so a sliver thinner
 * than a texel still marks the texels under it, and a texel that only shares an edge with the
 * triangle does not. A triangle whose corners meet in a point or lie on a line, as faces that
 * read one color of a palette do, gives every flag to every texel whose square it touches, edges
 * included, since bilinear filtering reads them. A texel past the image's edge marks the edge
 * texel that a clamping sampler reads.
 *
 * @param {Uint8Array} mask
 * @param {number} all The flags that the mask holds.
 * @param {number} width
 * @param {number} height
 * @param {CoverageGroup} group
 * @param {number} t The triangle's index in the group.
 */
function drawTriangle(mask, all, width, height, group, t) {
	const { uvs, wrapS, wrapT } = group;
	for (let k = 0; k < 3; k++) {
		XS[k] = f32(uvs, t * 6 + k * 2) * width;
		YS[k] = f32(uvs, t * 6 + k * 2 + 1) * height;
		if (!Number.isFinite(f64(XS, k)) || !Number.isFinite(f64(YS, k))) return;
	}
	const ax = f64(XS, 0);
	const bx = f64(XS, 1);
	const cx = f64(XS, 2);
	const ay = f64(YS, 0);
	const by = f64(YS, 1);
	const cy = f64(YS, 2);
	const closed = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) === 0;
	const minY = Math.min(ay, by, cy);
	const maxY = Math.max(ay, by, cy);
	// The rows of each flag: a center lies half a texel down its row, a corner on its top line.
	const t0 = closed ? ceil(minY) - 1 : floor(minY);
	const t1 = closed ? floor(maxY) : ceil(maxY) - 1;
	const clampT = wrapT === WRAP.clamp;
	/** @param {number} r */
	const row = (r) => (clampT ? wrapped(r, height, wrapT) : r);
	// A flag whose rows span the image many times over marks the triangle's whole span across in
	// every row, and the rows draw the other flags.
	let draw = all;
	if (!clampT) {
		const most = TILED_SPAN * height;
		const tiled = closed
			? t1 - t0 + 1 > most
				? all
				: 0
			: all &
				((t1 - t0 + 1 > most ? TOUCHED : 0) |
					(floor(maxY - 0.5) - ceil(minY - 0.5) + 1 > most ? CENTER : 0) |
					(floor(maxY) - ceil(minY) + 1 > most ? CORNER : 0));
		if (tiled !== 0) {
			const minX = Math.min(ax, bx, cx);
			const maxX = Math.max(ax, bx, cx);
			const c0 = closed ? ceil(minX) - 1 : floor(minX);
			const c1 = closed ? floor(maxX) : ceil(maxX) - 1;
			for (let r = 0; r < height; r++) markRow(mask, r * width, width, c0, c1, wrapS, tiled, all);
			draw = all & ~tiled;
			if (draw === 0) return;
		}
	}
	const centers = (draw & CENTER) !== 0;
	const corners = (draw & CORNER) !== 0;
	const r0 = row(t0);
	const r1 = row(closed || !corners ? t1 : Math.max(t1, floor(maxY)));
	const tFirst = (draw & TOUCHED) !== 0 ? row(t0) : Number.POSITIVE_INFINITY;
	const tLast = row(t1);
	const mFirst = centers ? row(ceil(minY - 0.5)) : Number.POSITIVE_INFINITY;
	const mLast = row(floor(maxY - 0.5));
	const pFirst = corners ? row(ceil(minY)) : Number.POSITIVE_INFINITY;
	const pLast = row(floor(maxY));
	// The top line of the next row is the bottom line of this one.
	let topAt = Number.NaN;
	for (let r = r0; r <= r1; r++) {
		const start = (r >= 0 && r < height ? r : wrapped(r, height, wrapT)) * width;
		if (closed || (clampT && (r === 0 || r === height - 1))) {
			// A clamped edge row also stands for every height past it, and a triangle with no area
			// gives every flag to the texels it touches.
			topAt = Number.NaN;
			const lo = clampT && r === 0 ? Number.NEGATIVE_INFINITY : r;
			const hi = clampT && r === height - 1 ? Number.POSITIVE_INFINITY : r + 1;
			if (r >= (closed ? r0 : tFirst) && r <= tLast && bandSpan(XS, YS, lo, hi)) {
				const c0 = closed ? ceil(f64(SPAN, 0)) - 1 : floor(f64(SPAN, 0));
				const c1 = closed ? floor(f64(SPAN, 1)) : ceil(f64(SPAN, 1)) - 1;
				if (c1 >= c0) markRow(mask, start, width, c0, c1, wrapS, closed ? draw : TOUCHED, all);
			}
			if (closed) continue;
			for (const [flag, offset, first, last] of /** @type {const} */ ([
				[CENTER, 0.5, mFirst, mLast],
				[CORNER, 0, pFirst, pLast],
			])) {
				if (r < first || r > last) continue;
				const slo = clampT && r === 0 ? Number.NEGATIVE_INFINITY : r + offset;
				const shi = clampT && r === height - 1 ? Number.POSITIVE_INFINITY : r + offset;
				if (!bandSpan(XS, YS, slo, shi)) continue;
				const c0 = ceil(f64(SPAN, 0) - offset);
				const c1 = floor(f64(SPAN, 1) - offset);
				if (c1 >= c0) markRow(mask, start, width, c0, c1, wrapS, flag, all);
			}
			continue;
		}
		if (topAt === r) {
			LINES[0] = f64(LINES, 4);
			LINES[1] = f64(LINES, 5);
		} else lineSpan(r, 0);
		lineSpan(r + 1, 4);
		topAt = r + 1;
		// The band of the row: its top and bottom lines, and any corner of the triangle between.
		let min = Math.min(f64(LINES, 0), f64(LINES, 4));
		let max = Math.max(f64(LINES, 1), f64(LINES, 5));
		for (let k = 0; k < 3; k++) {
			const y = f64(YS, k);
			if (y <= r || y >= r + 1) continue;
			min = Math.min(min, f64(XS, k));
			max = Math.max(max, f64(XS, k));
		}
		const touchedRow = r >= tFirst && r <= tLast && min <= max;
		let m0 = 0;
		let m1 = -1;
		if (r >= mFirst && r <= mLast) {
			lineSpan(r + 0.5, 2);
			if (f64(LINES, 2) <= f64(LINES, 3)) {
				m0 = ceil(f64(LINES, 2) - 0.5);
				m1 = floor(f64(LINES, 3) - 0.5);
			}
		}
		const cornerRow = r >= pFirst && r <= pLast && f64(LINES, 0) <= f64(LINES, 1);
		markColumns(
			mask,
			start,
			width,
			wrapS,
			all,
			touchedRow ? floor(min) : 0,
			touchedRow ? ceil(max) - 1 : -1,
			m0,
			m1,
			cornerRow ? ceil(f64(LINES, 0)) : 0,
			cornerRow ? floor(f64(LINES, 1)) : -1,
		);
	}
}

/**
 * The flags that the triangles give each texel of an image: `TOUCHED`, `CENTER` and `CORNER`,
 * of those that `all` asks for. A group with source coordinates that the output rounds gives a
 * texel its center flag only when its triangles cover the center both ways. The other flags come
 * from the stored coordinates alone, which a later read of the output sees too.
 *
 * @param {readonly CoverageGroup[]} groups
 * @param {number} width
 * @param {number} height
 * @param {number} [all] The flags to find, `TOUCHED` alone when not given.
 * @returns {Uint8Array}
 */
function coverageFlags(groups, width, height, all = TOUCHED) {
	const flags = drawnFlags(groups, width, height, all);
	if ((all & CENTER) === 0 || !groups.some((group) => group.unrounded)) return flags;
	const centers = drawnFlags(
		groups.map(({ wrapS, wrapT, uvs, unrounded }) => ({ wrapS, wrapT, uvs: unrounded ?? uvs })),
		width,
		height,
		CENTER,
	);
	for (let t = 0; t < flags.length; t++)
		if ((u8(centers, t) & CENTER) === 0) flags[t] = u8(flags, t) & ~CENTER;
	return flags;
}

/**
 * The flags that the triangles of each group's `uvs` give each texel of an image, as
 * {@link coverageFlags} asks for them. It stops as soon as every texel holds every flag asked for.
 *
 * @param {readonly CoverageGroup[]} groups
 * @param {number} width
 * @param {number} height
 * @param {number} all
 * @returns {Uint8Array}
 */
function drawnFlags(groups, width, height, all) {
	const size = width * height;
	const mask = new Uint8Array(size);
	// The first texel that still lacks a flag only moves forward, so the search for it costs one
	// pass over the image in all.
	let first = 0;
	for (const group of groups)
		for (let t = 0; t < group.uvs.length / 6; t++) {
			drawTriangle(mask, all, width, height, group, t);
			while (first < size && mask[first] === all) first++;
			if (first === size) return mask;
		}
	return mask;
}

/**
 * The texels of an image that the triangles touch: 1 for an island texel, 0 for the gutter. It
 * stops as soon as every texel is island.
 *
 * @param {readonly CoverageGroup[]} groups
 * @param {number} width
 * @param {number} height
 * @returns {Uint8Array}
 */
export function coverageMask(groups, width, height) {
	return coverageFlags(groups, width, height);
}

/**
 * The texels of an image whose centers the triangles cover: 1 for an island texel, 0 for the
 * gutter.
 *
 * @param {readonly CoverageGroup[]} groups
 * @param {number} width
 * @param {number} height
 * @returns {Uint8Array}
 */
export function centerMask(groups, width, height) {
	const flags = coverageFlags(groups, width, height, CENTER);
	for (let i = 0; i < flags.length; i++) flags[i] = u8(flags, i) >> 1;
	return flags;
}

/**
 * Rounds an integer sum divided by a count to the nearest integer, halves up.
 *
 * @param {number} sum
 * @param {number} count
 */
const rounded = (sum, count) => Math.floor((sum + (count >> 1)) / count);

/**
 * A new array of the same kind as another, 8-bit or 16-bit.
 *
 * @template {Uint8Array | Uint16Array} T
 * @param {T} array
 * @param {number} length
 * @returns {T}
 */
const sameKind = (array, length) =>
	/** @type {T} */ (
		array instanceof Uint16Array ? new Uint16Array(length) : new Uint8Array(length)
	);

/** The 16-bit steps of linear alpha for each 8-bit step. */
const ALPHA_STEP = 257;

/**
 * Runs a fill on a color map's texels in linear light, as the encoder averages its mip levels,
 * and writes the gutter's results back as sRGB. Averages of far colors in sRGB come out darker
 * than either color, which would show at a distance. Alpha stays linear and takes 16-bit steps
 * so it rounds alike.
 *
 * @param {Pixels} pixels
 * @param {Uint8Array} mask
 * @param {(texels: Texels) => void} fill
 */
function inLinearLight(pixels, mask, fill) {
	const { width, height, data } = pixels;
	const linear = new Uint16Array(data.length);
	for (let i = 0; i < data.length; i += 4) {
		for (let c = 0; c < 3; c++) linear[i + c] = srgbToLinear(u8(data, i + c));
		linear[i + 3] = u8(data, i + 3) * ALPHA_STEP;
	}
	fill({ width, height, data: linear });
	for (let t = 0; t < mask.length; t++) {
		if (mask[t] === 1) continue;
		const i = t * 4;
		for (let c = 0; c < 3; c++) data[i + c] = linearToSrgb(u16(linear, i + c));
		data[i + 3] = rounded(u16(linear, i + 3), ALPHA_STEP);
	}
}

/**
 * Grows the islands by rings of one texel. Each texel of a ring takes the rounded average of its
 * eight neighbors that earlier rings or the islands filled, so the order of the texels in a ring
 * does not change the result, and a ring's values do not depend on the rings after it. The rings
 * stop at the image's border, and once every wanted texel has a value.
 *
 * @param {Texels} pixels
 * @param {Uint8Array} filled 1 for each filled texel; the rings' texels become 1.
 * @param {number} rings
 * @param {Uint8Array} [wanted] 1 for each texel whose value the caller needs; every texel when
 *   left out.
 * @returns {number} The wanted texels that the rings leave empty.
 */
function growRings(pixels, filled, rings, wanted) {
	const { width, height, data } = pixels;
	const queued = new Uint8Array(width * height);
	let empty = 0;
	for (let i = 0; i < filled.length; i++)
		if (filled[i] === 0 && (!wanted || wanted[i] === 1)) empty++;
	/** @type {number[]} */
	let ring = [];
	/** @param {number} i */
	const touch = (i) => {
		const x = i % width;
		const y = (i - x) / width;
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				const nx = x + dx;
				const ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
				const n = ny * width + nx;
				if (filled[n] === 0 && queued[n] === 0) {
					queued[n] = 1;
					ring.push(n);
				}
			}
	};
	for (let i = 0; i < filled.length; i++) if (filled[i] === 1) touch(i);
	for (let r = 0; r < rings && ring.length > 0 && empty > 0; r++) {
		const values = sameKind(data, ring.length * 4);
		ring.forEach((i, k) => {
			const x = i % width;
			const y = (i - x) / width;
			let red = 0;
			let green = 0;
			let blue = 0;
			let alpha = 0;
			let count = 0;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					const nx = x + dx;
					const ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
					const n = ny * width + nx;
					if (filled[n] !== 1) continue;
					count++;
					red += texel(data, n * 4);
					green += texel(data, n * 4 + 1);
					blue += texel(data, n * 4 + 2);
					alpha += texel(data, n * 4 + 3);
				}
			values[k * 4] = rounded(red, count);
			values[k * 4 + 1] = rounded(green, count);
			values[k * 4 + 2] = rounded(blue, count);
			values[k * 4 + 3] = rounded(alpha, count);
		});
		const done = ring;
		ring = [];
		done.forEach((i, k) => {
			data.set(values.subarray(k * 4, k * 4 + 4), i * 4);
			filled[i] = 1;
			if (!wanted || wanted[i] === 1) empty--;
		});
		for (const i of done) touch(i);
	}
	return empty;
}

/**
 * Fills every texel that is still empty from coarser levels: each level averages the filled
 * texels of the level above in blocks of 2 x 2, down to one texel, and then each empty texel
 * takes the value of the first coarser texel above it that has one.
 *
 * @param {Texels} pixels
 * @param {Uint8Array} filled
 */
function pullPush(pixels, filled) {
	/** @type {{ width: number, height: number, data: Uint8Array | Uint16Array, has: Uint8Array }[]} */
	const levels = [{ width: pixels.width, height: pixels.height, data: pixels.data, has: filled }];
	for (let top = levels[0]; top && (top.width > 1 || top.height > 1); top = levels.at(-1)) {
		const width = (top.width + 1) >> 1;
		const height = (top.height + 1) >> 1;
		const data = sameKind(top.data, width * height * 4);
		const has = new Uint8Array(width * height);
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) {
				let red = 0;
				let green = 0;
				let blue = 0;
				let alpha = 0;
				let count = 0;
				for (let dy = 0; dy < 2; dy++)
					for (let dx = 0; dx < 2; dx++) {
						const sx = 2 * x + dx;
						const sy = 2 * y + dy;
						if (sx >= top.width || sy >= top.height) continue;
						const n = sy * top.width + sx;
						if (top.has[n] !== 1) continue;
						count++;
						red += texel(top.data, n * 4);
						green += texel(top.data, n * 4 + 1);
						blue += texel(top.data, n * 4 + 2);
						alpha += texel(top.data, n * 4 + 3);
					}
				if (count === 0) continue;
				has[y * width + x] = 1;
				const j = (y * width + x) * 4;
				data[j] = rounded(red, count);
				data[j + 1] = rounded(green, count);
				data[j + 2] = rounded(blue, count);
				data[j + 3] = rounded(alpha, count);
			}
		levels.push({ width, height, data, has });
	}
	for (let l = levels.length - 2; l >= 0; l--) {
		const level = /** @type {(typeof levels)[number]} */ (levels[l]);
		const parent = /** @type {(typeof levels)[number]} */ (levels[l + 1]);
		for (let y = 0; y < level.height; y++)
			for (let x = 0; x < level.width; x++) {
				const i = y * level.width + x;
				if (level.has[i] === 1) continue;
				const p = (y >> 1) * parent.width + (x >> 1);
				level.data.set(parent.data.subarray(p * 4, p * 4 + 4), i * 4);
				level.has[i] = 1;
			}
	}
}

/**
 * Gives each gutter texel of a normal map a normal of unit length, since averages of normals
 * are shorter than one. A texel whose average has no direction points straight out.
 *
 * @param {Pixels} pixels
 * @param {Uint8Array} mask
 */
function renormalize(pixels, mask) {
	const { data } = pixels;
	for (let i = 0; i < mask.length; i++) {
		if (mask[i] === 1) continue;
		const x = u8(data, i * 4) / 127.5 - 1;
		const y = u8(data, i * 4 + 1) / 127.5 - 1;
		const z = u8(data, i * 4 + 2) / 127.5 - 1;
		const length = Math.sqrt(x * x + y * y + z * z);
		const [nx, ny, nz] = length > 0 ? [x / length, y / length, z / length] : [0, 0, 1];
		data[i * 4] = Math.round((nx + 1) * 127.5);
		data[i * 4 + 1] = Math.round((ny + 1) * 127.5);
		data[i * 4 + 2] = Math.round((nz + 1) * 127.5);
	}
}

/**
 * The masks of an image's islands, the one rule that every padding of the tool uses. The first
 * holds the texels whose centers the triangles cover, which the report counts as island and the
 * fill keeps. The second holds the texels that the fill copies outward: every texel that a
 * triangle touches, except a dark one whose center no triangle covers, and a dark edge texel
 * beside a bright inside texel.
 *
 * Quantized texture coordinates and edges inside texels touch the black space past an island's
 * edge, and the fill would carry its black into the gutter. An edge texel has a corner that no
 * triangle covers, and an inside texel has its center and all four corners covered. The fill
 * keeps an inside texel's value, so a second fill makes the same choice. A dark edge texel with
 * no bright inside texel beside it, as in a thin dark stripe, belongs to a dark island and stays
 * a source. Dark means every channel at most the format's dark limit.
 *
 * The third mask holds the dark texels that a triangle touches but whose centers it does not
 * cover. The fill gives them the island's colors first, and then copies them outward with the
 * island.
 *
 * @param {readonly CoverageGroup[]} coverage
 * @param {Pixels} source
 * @param {ImageFormat} [format] The format of the file that the source came from.
 * @returns {IslandMasks}
 */
export function islandMasks(coverage, source, format = 'png') {
	const { width, height, data } = source;
	const darkest = DARK_LIMIT[format];
	const flags = coverageFlags(coverage, width, height, TOUCHED | CENTER | CORNER);
	/** @param {number} t */
	const dark = (t) => darkTexel(data, t, darkest);
	/** True when the triangles cover all four corners of the texel at a column and row. */
	const inside = (/** @type {number} */ x, /** @type {number} */ y) => {
		const row = y * width;
		const next = y + 1 === height ? 0 : row + width;
		const right = x + 1 === width ? 0 : x + 1;
		return (
			(u8(flags, row + x) &
				u8(flags, row + right) &
				u8(flags, next + x) &
				u8(flags, next + right) &
				CORNER) !==
			0
		);
	};
	/**
	 * True when a texel beside the one at a column and row is an inside texel and not dark. Only a
	 * texel whose center the triangles cover counts, since the fill keeps its value.
	 */
	const brightInside = (/** @type {number} */ x, /** @type {number} */ y) => {
		for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++)
			for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
				const n = ny * width + nx;
				if (n !== y * width + x && (u8(flags, n) & CENTER) !== 0 && inside(nx, ny) && !dark(n))
					return true;
			}
		return false;
	};
	// One pass decides each dark texel that a triangle touches, and clears its touched flag when
	// it leaves the fill's sources. The test reads only the center and corner flags and the
	// source, so a cleared flag changes no later decision.
	const first = new Uint8Array(flags.length);
	for (let y = 0, t = 0; y < height; y++)
		for (let x = 0; x < width; x++, t++) {
			const f = u8(flags, t);
			if ((f & TOUCHED) === 0 || !dark(t)) continue;
			if ((f & CENTER) === 0) first[t] = 1;
			else if (inside(x, y) || !brightInside(x, y)) continue;
			flags[t] = f & ~TOUCHED;
		}
	const islands = new Uint8Array(flags.length);
	for (let t = 0; t < flags.length; t++) {
		islands[t] = (u8(flags, t) & CENTER) >> 1;
		flags[t] = u8(flags, t) & TOUCHED;
	}
	return { islands, mask: flags, first };
}

/**
 * Fills an image's gutter from its island masks, as `padImage` does, in a fixed order. First the
 * texels of the third mask take the colors that a fill from the island texels of the second mask
 * gives them. Then the gutter fills from the second mask and those texels together. Each step
 * reads only texels that the fill keeps, so a fill of its own result changes no texel.
 *
 * The fill keeps the values of every island texel that the second mask leaves out. Those values
 * come from `from`, an image at the same size whose island texels the fill does not reach, or from
 * the image itself before the fill.
 *
 * @param {Pixels} pixels
 * @param {IslandMasks} masks As `islandMasks` gives them, at the image's size.
 * @param {number} ring
 * @param {TextureKind} kind
 * @param {Pixels} [from]
 * @returns {number | null} The share of the image's texels that the second mask leaves out, or
 *   null when it holds none.
 */
export function padIslands(pixels, { islands, mask, first }, ring, kind, from = pixels) {
	/** @type {number[]} */
	const kept = [];
	for (let t = 0; t < mask.length; t++) if (islands[t] === 1 && mask[t] === 0) kept.push(t);
	const values = new Uint8Array(kept.length * 4);
	kept.forEach((t, k) => {
		values.set(from.data.subarray(t * 4, t * 4 + 4), k * 4);
	});
	padImage(pixels, first ? fillFirst(pixels, islands, mask, first, ring, kind) : mask, ring, kind);
	kept.forEach((t, k) => {
		pixels.data.set(values.subarray(k * 4, k * 4 + 4), t * 4);
	});
	return gutterShare(mask);
}

/**
 * Gives the texels of `first` the colors that a fill from the island texels of `mask` gives them,
 * and returns `mask` with them added. With no texel to fill, or no island texel to fill from, it
 * changes nothing and returns `mask`.
 *
 * @param {Pixels} pixels
 * @param {Uint8Array} islands
 * @param {Uint8Array} mask
 * @param {Uint8Array} first
 * @param {number} ring
 * @param {TextureKind} kind
 */
function fillFirst(pixels, islands, mask, first, ring, kind) {
	if (!first.includes(1)) return mask;
	const own = islands.map((island, t) => island & u8(mask, t));
	if (!own.includes(1)) return mask;
	const early = { ...pixels, data: pixels.data.slice() };
	fillGutter(early, own, ring, kind, first);
	const sources = mask.slice();
	for (let t = 0; t < first.length; t++) {
		if (first[t] !== 1) continue;
		pixels.data.set(early.data.subarray(t * 4, t * 4 + 4), t * 4);
		sources[t] = 1;
	}
	return sources;
}

/**
 * The share of a mask's texels that are gutter, or null when none is island.
 *
 * @param {Uint8Array} mask
 */
export function gutterShare(mask) {
	let island = 0;
	for (let i = 0; i < mask.length; i++) island += u8(mask, i);
	return island === 0 ? null : 1 - island / mask.length;
}

/**
 * Fills an image's gutter in place: `ring` texels around each island copy the island's edge, and
 * every texel past them takes the averages of the islands nearby, so no texel of the gutter keeps
 * its own color. A color map averages in linear light, and a normal map's filled texels take unit
 * length. An image with no island texel stays as it is, and has no gutter to report.
 *
 * @param {Pixels} pixels
 * @param {Uint8Array} mask 1 for each island texel, as `coverageMask` gives it.
 * @param {number} ring
 * @param {TextureKind} kind
 * @returns {number | null} The share of the image's texels that are gutter, or null when no
 *   texel is island.
 */
export function padImage(pixels, mask, ring, kind) {
	let island = 0;
	for (let i = 0; i < mask.length; i++) island += u8(mask, i);
	if (island === 0) return null;
	if (island < mask.length) fillGutter(pixels, mask, ring, kind);
	return (mask.length - island) / mask.length;
}

/**
 * The fill of `padImage`, for an image with island and gutter texels. With `wanted`, it stops
 * once those texels have their values, which are the values that the whole fill gives them, and
 * leaves the rest of the gutter unfinished.
 *
 * @param {Pixels} pixels
 * @param {Uint8Array} mask
 * @param {number} ring
 * @param {TextureKind} kind
 * @param {Uint8Array} [wanted]
 */
function fillGutter(pixels, mask, ring, kind, wanted) {
	/** @param {Texels} texels */
	const fill = (texels) => {
		const filled = mask.slice();
		if (growRings(texels, filled, ring, wanted) > 0) pullPush(texels, filled);
	};
	if (kind === 'color') inLinearLight(pixels, mask, fill);
	else fill(pixels);
	if (kind === 'normal') renormalize(pixels, mask);
}

/**
 * The share of an image's texels whose red, green and blue are all 0, or all at most `most`. By
 * default a texel counts whatever its alpha; with `seen`, a fully transparent texel never counts
 * as black, though it stays in the share's total. With a mask, only the gutter's texels count:
 * those whose mask value is 0. A set with no texel gives 0.
 *
 * @param {Pixels} pixels
 * @param {Uint8Array} [mask] 1 for each island texel, as `coverageMask` gives it.
 * @param {number} [most] The largest channel value that counts, such as a format's dark limit.
 * @param {boolean} [seen] True to leave fully transparent texels out of the black ones.
 */
export function pureBlackShare({ data }, mask, most = 0, seen = false) {
	let counted = 0;
	let black = 0;
	for (let t = 0, i = 0; i < data.length; t++, i += 4) {
		if (mask && mask[t] === 1) continue;
		counted++;
		if (seen && u8(data, i + 3) === 0) continue;
		if (u8(data, i) <= most && u8(data, i + 1) <= most && u8(data, i + 2) <= most) black++;
	}
	return counted === 0 ? 0 : black / counted;
}

/**
 * True when the texel at index `t` of RGBA pixels has red, green and blue all at most `darkest`.
 *
 * @param {Uint8Array} data
 * @param {number} t
 * @param {number} darkest
 */
const darkTexel = (data, t, darkest) =>
	u8(data, t * 4) <= darkest && u8(data, t * 4 + 1) <= darkest && u8(data, t * 4 + 2) <= darkest;
