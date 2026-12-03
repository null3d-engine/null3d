// Texture padding: the texels between a texture's UV islands, the gutter, take the colors of the
// islands around them, so mip levels that average island and gutter texels show no seam. A ring
// of texels next to each island copies the island's edge, and the rest of the gutter takes the
// averages of the islands nearby. The steps use only integer additions, divisions and rounding,
// apart from the conservative test of each triangle and the length of each normal, which are
// exact in IEEE arithmetic. So the same image gives the same pixels on every machine.

/** @import { Pixels } from './images.js' */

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
 * A triangle whose box covers more texels than this many images is a tiled surface: the tool
 * takes the whole image as island instead of drawing each tile.
 */
const TILED_AREA = 4;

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
 * Marks the texels that a triangle touches. A texel counts when the triangle overlaps the inside
 * of its square, so a sliver thinner than a texel still marks the texels under it, and a texel
 * that only shares an edge with the triangle does not. Returns false
 * when the triangle tiles the image, and marks nothing.
 *
 * @param {Uint8Array} mask
 * @param {number} width
 * @param {number} height
 * @param {CoverageGroup} group
 * @param {number} t The triangle's index in the group.
 */
function drawTriangle(mask, width, height, group, t) {
	const { uvs, wrapS, wrapT } = group;
	const ax = at(uvs, t * 6) * width;
	const ay = at(uvs, t * 6 + 1) * height;
	const bx = at(uvs, t * 6 + 2) * width;
	const by = at(uvs, t * 6 + 3) * height;
	const cx = at(uvs, t * 6 + 4) * width;
	const cy = at(uvs, t * 6 + 5) * height;
	if (![ax, ay, bx, by, cx, cy].every(Number.isFinite)) return true;
	const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
	if (area === 0) return true;
	const s = area > 0 ? 1 : -1;
	// Each edge as a line a x + b y + c, positive inside.
	/** @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1 */
	const edge = (x0, y0, x1, y1) => {
		const a = -s * (y1 - y0);
		const b = s * (x1 - x0);
		return { a, b, c: -(a * x0 + b * y0) };
	};
	const edges = [edge(ax, ay, bx, by), edge(bx, by, cx, cy), edge(cx, cy, ax, ay)];
	const minX = Math.min(ax, bx, cx);
	const maxX = Math.max(ax, bx, cx);
	const minY = Math.min(ay, by, cy);
	const maxY = Math.max(ay, by, cy);
	// A box overlaps the triangle's inside of an edge when its corner furthest inside lies inside.
	/** @param {number} x0 @param {number} x1 @param {number} y0 @param {number} y1 */
	const overlaps = (x0, x1, y0, y1) =>
		edges.every(({ a, b, c }) => a * (a > 0 ? x1 : x0) + b * (b > 0 ? y1 : y0) + c > 0);
	let i0 = Math.floor(minX);
	let i1 = Math.ceil(maxX) - 1;
	let j0 = Math.floor(minY);
	let j1 = Math.ceil(maxY) - 1;
	const clampS = wrapS === WRAP.clamp;
	const clampT = wrapT === WRAP.clamp;
	if (clampS) [i0, i1] = [Math.max(i0, 0), Math.min(i1, width - 1)];
	if (clampT) [j0, j1] = [Math.max(j0, 0), Math.min(j1, height - 1)];
	if (i1 < i0 || j1 < j0) return true;
	if ((i1 - i0 + 1) * (j1 - j0 + 1) > TILED_AREA * width * height) return false;
	for (let j = j0; j <= j1; j++) {
		// A clamped edge texel also stands for every coordinate past it.
		const y0 = clampT && j === 0 ? Math.min(0, minY) : j;
		const y1 = clampT && j === height - 1 ? Math.max(height, maxY) : j + 1;
		const row = wrapped(j, height, wrapT) * width;
		for (let i = i0; i <= i1; i++) {
			const x0 = clampS && i === 0 ? Math.min(0, minX) : i;
			const x1 = clampS && i === width - 1 ? Math.max(width, maxX) : i + 1;
			if (overlaps(x0, x1, y0, y1)) mask[row + wrapped(i, width, wrapS)] = 1;
		}
	}
	return true;
}

/**
 * The texels of an image that the triangles touch: 1 for an island texel, 0 for the gutter.
 *
 * @param {readonly CoverageGroup[]} groups
 * @param {number} width
 * @param {number} height
 * @returns {Uint8Array}
 */
export function coverageMask(groups, width, height) {
	const mask = new Uint8Array(width * height);
	for (const group of groups)
		for (let t = 0; t < group.uvs.length / 6; t++)
			if (!drawTriangle(mask, width, height, group, t)) return mask.fill(1);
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
 * Grows the islands by rings of one texel. Each texel of a ring takes the rounded average of its
 * eight neighbors that earlier rings or the islands filled, so the order of the texels in a ring
 * does not change the result. The rings stop at the image's border.
 *
 * @param {Pixels} pixels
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
		const values = new Uint8Array(ring.length * 4);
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
 * @param {Pixels} pixels
 * @param {Uint8Array} filled
 */
function pullPush(pixels, filled) {
	/** @type {{ width: number, height: number, data: Uint8Array, has: Uint8Array }[]} */
	const levels = [{ width: pixels.width, height: pixels.height, data: pixels.data, has: filled }];
	for (let top = levels[0]; top && (top.width > 1 || top.height > 1); top = levels.at(-1)) {
		const width = (top.width + 1) >> 1;
		const height = (top.height + 1) >> 1;
		const data = new Uint8Array(width * height * 4);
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
 * Fills an image's gutter in place: `ring` texels around each island copy the island's edge, and
 * every texel past them takes the averages of the islands nearby, so no texel of the gutter keeps
 * its own color. An image with no island texel stays as it is.
 *
 * @param {Pixels} pixels
 * @param {Uint8Array} mask 1 for each island texel, as `coverageMask` gives it.
 * @param {number} ring
 * @param {boolean} normal True for a normal map, whose filled texels take unit length.
 * @returns {number} The share of the image's texels that are gutter.
 */
export function padImage(pixels, mask, ring, normal) {
	let island = 0;
	for (let i = 0; i < mask.length; i++) island += at(mask, i);
	const gutter = (mask.length - island) / mask.length;
	if (island === 0 || island === mask.length) return gutter;
	const filled = mask.slice();
	growRings(pixels, filled, ring);
	if (filled.includes(0)) pullPush(pixels, filled);
	if (normal) renormalize(pixels, mask);
	return gutter;
}
