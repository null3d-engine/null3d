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

/** How a sampler reads texture coordinates past 0 to 1, as glTF's wrap modes give it. */
export const WRAP = /** @type {const} */ ({ repeat: 0, mirror: 1, clamp: 2 });

/** @typedef {(typeof WRAP)[keyof typeof WRAP]} WrapCode */

/**
 * The triangles of the meshes that read a texture through one sampler: three pairs of texture
 * coordinates for each triangle, with the texture transform of the slot applied.
 *
 * @typedef {object} CoverageGroup
 * @property {WrapCode} wrapS
 * @property {WrapCode} wrapT
 * @property {Float32Array} uvs
 */

/**
 * A triangle whose rows span more than this many images along a repeating axis reaches every row
 * of the image many times over. The tool then marks each row with the triangle's whole span
 * across, which keeps every texel it reads, instead of drawing each repeat.
 */
const TILED_SPAN = 4;

/**
 * The value at an index that the caller knows lies inside the array.
 *
 * @param {ArrayLike<number>} array
 * @param {number} i
 */
const at = (array, i) => /** @type {number} */ (array[i]);

/**
 * The texel that an index past the image's side reads, by the sampler's wrap mode.
 *
 * @param {number} i
 * @param {number} side
 * @param {WrapCode} wrap
 */
function wrapped(i, side, wrap) {
	if (wrap === WRAP.clamp) return i < 0 ? 0 : i >= side ? side - 1 : i;
	if (wrap === WRAP.mirror) {
		const m = ((i % (2 * side)) + 2 * side) % (2 * side);
		return m < side ? m : 2 * side - 1 - m;
	}
	return ((i % side) + side) % side;
}

/**
 * Marks the texels from column `c0` to column `c1` of one row, as the sampler's wrap mode reads
 * them.
 *
 * @param {Uint8Array} mask
 * @param {number} row The index of the row's first texel.
 * @param {number} width
 * @param {number} c0
 * @param {number} c1
 * @param {WrapCode} wrap
 */
function markRow(mask, row, width, c0, c1, wrap) {
	const length = c1 - c0 + 1;
	if (wrap === WRAP.clamp) {
		mask.fill(1, row + wrapped(c0, width, wrap), row + wrapped(c1, width, wrap) + 1);
	} else if (wrap === WRAP.repeat) {
		if (length >= width) {
			mask.fill(1, row, row + width);
			return;
		}
		const start = wrapped(c0, width, wrap);
		const end = start + length;
		mask.fill(1, row + start, row + Math.min(end, width));
		if (end > width) mask.fill(1, row, row + end - width);
	} else if (length >= 2 * width) mask.fill(1, row, row + width);
	else for (let c = c0; c <= c1; c++) mask[row + wrapped(c, width, wrap)] = 1;
}

/**
 * The span of x that a triangle covers between two rows' heights, `lo` and `hi`, either of which
 * may be infinite, or undefined when the triangle does not reach that band.
 *
 * @param {number[]} xs
 * @param {number[]} ys
 * @param {number} lo
 * @param {number} hi
 * @returns {[number, number] | undefined}
 */
function bandSpan(xs, ys, lo, hi) {
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	for (let k = 0; k < 3; k++) {
		const x0 = at(xs, k);
		const y0 = at(ys, k);
		const x1 = at(xs, (k + 1) % 3);
		const y1 = at(ys, (k + 1) % 3);
		if (y0 >= lo && y0 <= hi) {
			min = Math.min(min, x0);
			max = Math.max(max, x0);
		}
		for (const y of [lo, hi])
			if (Number.isFinite(y) && (y0 - y) * (y1 - y) < 0) {
				const x = x0 + ((x1 - x0) * (y - y0)) / (y1 - y0);
				min = Math.min(min, x);
				max = Math.max(max, x);
			}
	}
	return min <= max ? [min, max] : undefined;
}

/**
 * Marks the texels that a triangle touches, row by row. A texel of a triangle with area counts
 * when the triangle overlaps the inside of its square, so a sliver thinner than a texel still
 * marks the texels under it, and a texel that only shares an edge with the triangle does not. A
 * triangle whose corners meet in a point or lie on a line, as faces that read one color of a
 * palette do, marks every texel whose square it touches, edges included, since bilinear filtering
 * reads them. A texel past the image's edge marks the edge texel that a clamping sampler reads.
 * With a `sample` offset, a triangle with area marks only the texels whose point at that offset
 * from the texel's corner it covers, edges included: 0.5 for its center, 0 for its corner.
 *
 * @param {Uint8Array} mask
 * @param {number} width
 * @param {number} height
 * @param {CoverageGroup} group
 * @param {number} t The triangle's index in the group.
 * @param {number | undefined} sample
 */
function drawTriangle(mask, width, height, group, t, sample) {
	const { uvs, wrapS, wrapT } = group;
	const xs = [at(uvs, t * 6) * width, at(uvs, t * 6 + 2) * width, at(uvs, t * 6 + 4) * width];
	const ys = [
		at(uvs, t * 6 + 1) * height,
		at(uvs, t * 6 + 3) * height,
		at(uvs, t * 6 + 5) * height,
	];
	if (![...xs, ...ys].every(Number.isFinite)) return;
	const [ax, bx, cx] = /** @type {[number, number, number]} */ (xs);
	const [ay, by, cy] = /** @type {[number, number, number]} */ (ys);
	const closed = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) === 0;
	const sampled = sample !== undefined && !closed;
	const offset = sample ?? 0;
	const minY = Math.min(ay, by, cy);
	const maxY = Math.max(ay, by, cy);
	let r0 = sampled ? Math.ceil(minY - offset) : closed ? Math.ceil(minY) - 1 : Math.floor(minY);
	let r1 = sampled ? Math.floor(maxY - offset) : closed ? Math.floor(maxY) : Math.ceil(maxY) - 1;
	const clampT = wrapT === WRAP.clamp;
	if (clampT) [r0, r1] = [wrapped(r0, height, wrapT), wrapped(r1, height, wrapT)];
	else if (r1 - r0 + 1 > TILED_SPAN * height) {
		const minX = Math.min(ax, bx, cx);
		const maxX = Math.max(ax, bx, cx);
		const c0 = closed ? Math.ceil(minX) - 1 : Math.floor(minX);
		const c1 = closed ? Math.floor(maxX) : Math.ceil(maxX) - 1;
		for (let r = 0; r < height; r++) markRow(mask, r * width, width, c0, c1, wrapS);
		return;
	}
	for (let r = r0; r <= r1; r++) {
		// A clamped edge row also stands for every height past it.
		const lo = clampT && r === 0 ? Number.NEGATIVE_INFINITY : sampled ? r + offset : r;
		const hi = clampT && r === height - 1 ? Number.POSITIVE_INFINITY : sampled ? r + offset : r + 1;
		const span = bandSpan(xs, ys, lo, hi);
		if (!span) continue;
		const c0 = sampled
			? Math.ceil(span[0] - offset)
			: closed
				? Math.ceil(span[0]) - 1
				: Math.floor(span[0]);
		const c1 = sampled
			? Math.floor(span[1] - offset)
			: closed
				? Math.floor(span[1])
				: Math.ceil(span[1]) - 1;
		if (c1 >= c0) markRow(mask, wrapped(r, height, wrapT) * width, width, c0, c1, wrapS);
	}
}

/**
 * The texels of an image that the triangles touch: 1 for an island texel, 0 for the gutter. With
 * a `sample` offset, the texels whose point at that offset from their corner the triangles cover,
 * 0.5 for their centers and 0 for their corners, and every texel that a triangle with no area
 * touches. It stops as soon as every texel is island.
 *
 * @param {readonly CoverageGroup[]} groups
 * @param {number} width
 * @param {number} height
 * @param {number} [sample]
 * @returns {Uint8Array}
 */
export function coverageMask(groups, width, height, sample) {
	const mask = new Uint8Array(width * height);
	// The first texel that is still gutter only moves forward, so the search for it costs one pass
	// over the image in all.
	let gutter = 0;
	for (const group of groups)
		for (let t = 0; t < group.uvs.length / 6; t++) {
			drawTriangle(mask, width, height, group, t, sample);
			gutter = mask.indexOf(0, gutter);
			if (gutter < 0) return mask;
		}
	return mask;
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
		for (let c = 0; c < 3; c++) linear[i + c] = srgbToLinear(at(data, i + c));
		linear[i + 3] = at(data, i + 3) * ALPHA_STEP;
	}
	fill({ width, height, data: linear });
	for (let t = 0; t < mask.length; t++) {
		if (mask[t] === 1) continue;
		const i = t * 4;
		for (let c = 0; c < 3; c++) data[i + c] = linearToSrgb(at(linear, i + c));
		data[i + 3] = rounded(at(linear, i + 3), ALPHA_STEP);
	}
}

/**
 * Grows the islands by rings of one texel. Each texel of a ring takes the rounded average of its
 * eight neighbors that earlier rings or the islands filled, so the order of the texels in a ring
 * does not change the result. The rings stop at the image's border.
 *
 * @param {Texels} pixels
 * @param {Uint8Array} filled 1 for each filled texel; the rings' texels become 1.
 * @param {number} rings
 */
function growRings(pixels, filled, rings) {
	const { width, height, data } = pixels;
	const queued = new Uint8Array(width * height);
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
	for (let r = 0; r < rings && ring.length > 0; r++) {
		const values = sameKind(data, ring.length * 4);
		ring.forEach((i, k) => {
			const x = i % width;
			const y = (i - x) / width;
			const sum = [0, 0, 0, 0];
			let count = 0;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					const nx = x + dx;
					const ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
					const n = ny * width + nx;
					if (filled[n] !== 1) continue;
					count++;
					for (let c = 0; c < 4; c++) sum[c] = at(sum, c) + at(data, n * 4 + c);
				}
			for (let c = 0; c < 4; c++) values[k * 4 + c] = rounded(at(sum, c), count);
		});
		const done = ring;
		ring = [];
		done.forEach((i, k) => {
			data.set(values.subarray(k * 4, k * 4 + 4), i * 4);
			filled[i] = 1;
		});
		for (const i of done) touch(i);
	}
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
				const sum = [0, 0, 0, 0];
				let count = 0;
				for (let dy = 0; dy < 2; dy++)
					for (let dx = 0; dx < 2; dx++) {
						const sx = 2 * x + dx;
						const sy = 2 * y + dy;
						if (sx >= top.width || sy >= top.height) continue;
						const n = sy * top.width + sx;
						if (top.has[n] !== 1) continue;
						count++;
						for (let c = 0; c < 4; c++) sum[c] = at(sum, c) + at(top.data, n * 4 + c);
					}
				if (count === 0) continue;
				has[y * width + x] = 1;
				for (let c = 0; c < 4; c++) data[(y * width + x) * 4 + c] = rounded(at(sum, c), count);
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
		const x = at(data, i * 4) / 127.5 - 1;
		const y = at(data, i * 4 + 1) / 127.5 - 1;
		const z = at(data, i * 4 + 2) / 127.5 - 1;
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
 * triangle touches, except a dark one at an island's edge beside a bright inside texel.
 *
 * An edge texel has a corner that no triangle covers, and an inside texel has all four covered.
 * Quantized texture coordinates and edges inside texels touch the black space past an island's
 * edge, and the fill would carry its black into the gutter. A dark edge texel with no bright
 * inside texel beside it, as in a thin dark stripe, belongs to a dark island and stays a source.
 * Dark means pure black, or in a lossy source, whose encode turns black into near-black values,
 * every channel within encode noise of 0.
 *
 * @param {readonly CoverageGroup[]} coverage
 * @param {Pixels} source
 * @param {boolean} [lossy] True for a source that a lossy encode made, such as a JPEG or KTX2.
 * @returns {{ islands: Uint8Array, mask: Uint8Array }}
 */
export function islandMasks(coverage, source, lossy = false) {
	const { width, height, data } = source;
	const darkest = lossy ? CHANGE_STEP : 0;
	const mask = coverageMask(coverage, width, height);
	const islands = coverageMask(coverage, width, height, 0.5);
	/** @param {number} t */
	const dark = (t) =>
		at(data, t * 4) <= darkest && at(data, t * 4 + 1) <= darkest && at(data, t * 4 + 2) <= darkest;
	const darkTouched = [];
	for (let t = 0; t < mask.length; t++) if (mask[t] === 1 && dark(t)) darkTouched.push(t);
	if (darkTouched.length === 0) return { islands, mask };
	const corners = coverageMask(coverage, width, height, 0);
	/** True when the triangles cover all four corners of the texel at a column and row. */
	const inside = (/** @type {number} */ x, /** @type {number} */ y) => {
		const row = y * width;
		const next = ((y + 1) % height) * width;
		const right = (x + 1) % width;
		return Boolean(
			corners[row + x] && corners[row + right] && corners[next + x] && corners[next + right],
		);
	};
	const edges = darkTouched.filter((t) => {
		const x = t % width;
		const y = (t - x) / width;
		if (inside(x, y)) return false;
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				const nx = x + dx;
				const ny = y + dy;
				if ((dx === 0 && dy === 0) || nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
				if (inside(nx, ny) && !dark(ny * width + nx)) return true;
			}
		return false;
	});
	for (const t of edges) mask[t] = 0;
	return { islands, mask };
}

/**
 * Fills an image's gutter from the fill's mask, as `padImage` does, and keeps the values of every
 * island texel that the mask leaves out. Those values come from `from`, an image at the same size
 * whose island texels the fill does not reach, or from the image itself before the fill.
 *
 * @param {Pixels} pixels
 * @param {{ islands: Uint8Array, mask: Uint8Array }} masks As `islandMasks` gives them, at the
 *   image's size.
 * @param {number} ring
 * @param {TextureKind} kind
 * @param {Pixels} [from]
 * @returns {number | null} The share of the fill mask's texels that are gutter, or null when no
 *   texel is island.
 */
export function padIslands(pixels, { islands, mask }, ring, kind, from = pixels) {
	/** @type {number[]} */
	const kept = [];
	for (let t = 0; t < mask.length; t++) if (islands[t] === 1 && mask[t] === 0) kept.push(t);
	const values = new Uint8Array(kept.length * 4);
	kept.forEach((t, k) => {
		values.set(from.data.subarray(t * 4, t * 4 + 4), k * 4);
	});
	const gutter = padImage(pixels, mask, ring, kind);
	kept.forEach((t, k) => {
		pixels.data.set(values.subarray(k * 4, k * 4 + 4), t * 4);
	});
	return gutter;
}

/**
 * The share of a mask's texels that are gutter, or null when none is island.
 *
 * @param {Uint8Array} mask
 */
export function gutterShare(mask) {
	let island = 0;
	for (let i = 0; i < mask.length; i++) island += at(mask, i);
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
	for (let i = 0; i < mask.length; i++) island += at(mask, i);
	if (island === 0) return null;
	const gutter = (mask.length - island) / mask.length;
	if (island === mask.length) return gutter;
	/** @param {Texels} texels */
	const fill = (texels) => {
		const filled = mask.slice();
		growRings(texels, filled, ring);
		if (filled.includes(0)) pullPush(texels, filled);
	};
	if (kind === 'color') inLinearLight(pixels, mask, fill);
	else fill(pixels);
	if (kind === 'normal') renormalize(pixels, mask);
	return gutter;
}

/** The largest value of a channel, out of 255, of a near-black texel. */
export const NEAR_BLACK = 16;

/**
 * The share of an image's texels whose red, green and blue are all 0, whatever their alpha, or
 * all at most `most`. With a mask, only the gutter's texels count: those whose mask value is 0.
 * A set with no texel gives 0.
 *
 * @param {Pixels} pixels
 * @param {Uint8Array} [mask] 1 for each island texel, as `coverageMask` gives it.
 * @param {number} [most] The largest channel value that counts, such as `NEAR_BLACK`.
 */
export function pureBlackShare({ data }, mask, most = 0) {
	let counted = 0;
	let black = 0;
	for (let t = 0, i = 0; i < data.length; t++, i += 4) {
		if (mask && mask[t] === 1) continue;
		counted++;
		if (at(data, i) <= most && at(data, i + 1) <= most && at(data, i + 2) <= most) black++;
	}
	return counted === 0 ? 0 : black / counted;
}

/** The change of a channel, out of 255, past which a gutter texel counts as changed by the fill. */
const CHANGE_STEP = 32;

/** The share of the gutter that the fill must change for a KTX2 input to be encoded again. */
const CHANGED_SHARE = 0.01;

/**
 * True when the fill changed more than a small share of the gutter, or of the gutter texels next
 * to an island, by more than a few steps: the gutter held colors far from its islands', such as
 * black. The texels next to an island count on their own because the first mip levels mix them
 * in, so a dark outline one texel wide counts even when the rest of the gutter was filled. A
 * gutter that a fill made before, and that compression moved a little, does not count.
 *
 * @param {Uint8Array} before The image's texels before the fill.
 * @param {Uint8Array} after The same texels after it.
 * @param {Uint8Array} mask
 * @param {number} width
 */
export function gutterChanged(before, after, mask, width) {
	let gutter = 0;
	let changed = 0;
	let edge = 0;
	let edgeChanged = 0;
	for (let i = 0; i < mask.length; i++) {
		if (mask[i] === 1) continue;
		const x = i % width;
		const nextToIsland =
			(x > 0 && mask[i - 1] === 1) ||
			(x < width - 1 && mask[i + 1] === 1) ||
			mask[i - width] === 1 ||
			mask[i + width] === 1;
		let moved = false;
		for (let c = 0; c < 4 && !moved; c++)
			moved = Math.abs(at(before, i * 4 + c) - at(after, i * 4 + c)) > CHANGE_STEP;
		gutter++;
		if (moved) changed++;
		if (nextToIsland) {
			edge++;
			if (moved) edgeChanged++;
		}
	}
	return changed > CHANGED_SHARE * gutter || edgeChanged > CHANGED_SHARE * edge;
}
