// Lower levels of a leaf-card list drawn as group cards, which the asset tool and the sample builds
// share. A level with one card for every `every` cards splits the cards' middles into even patches,
// and draws one flat card of two triangles for each patch. The card faces as its patch's cards face
// on average, is the square root of `every` times their size, and lies on its own patch's cards, so
// the crown keeps its outline and the gaps between its layers. Its picture lies in a generated
// texture whose cells hold copies of the full crown's own texture rectangles at their own size, laid
// one over another until they cover as much of the cell as the rectangles cover of themselves. A
// leaf then keeps its size and shape at every level, and only the triangles fall. A patch of one
// card keeps that card's own place, size and texture rectangle.
//
// Each level's cells hold about two texels for each pixel that a group card covers where the level
// starts to draw. The step then draws the full crown and each level from sixteen directions at low
// resolution, and paints each level's cells again with more or less coverage until the level covers
// as much as the full crown. Lists with a level whose cover still misses the full crown's, from the
// side or from above, take no group levels and keep the planner's thinning.
//
// The module reads plain arrays and imports nothing, as the level planner does. Its randomness comes
// from a seeded integer generator, and its arithmetic from additions, multiplications, divisions and
// square roots, so the same input gives the same bytes on every machine.

/** The cells of each level in the generated texture: four rows of four. */
export const CARD_GROUP_CELLS = 16;

/**
 * The most texture rectangles whose patches keep cells of their own. A list of more rectangles
 * mixes them all in every cell.
 */
export const CARD_GROUP_CLASSES = 4;

/**
 * The most texture rectangles that the cards of the lists may show. Lists that show more, such as
 * cards that each show their own part of an atlas, take no group levels.
 */
export const CARD_GROUP_RECTANGLES = 64;

/**
 * The most texels that the step keeps as copies of the texture rectangles, over every map and
 * smaller copy: four bytes each, for each of four channels.
 */
export const CARD_GROUP_SOURCE_TEXELS = 2 ** 23;

/** The fewest texels on the side of a cell. */
export const CARD_GROUP_MIN_CELL = 32;

/** The most texels on the side of a cell, so a level's grid spans at most 2,048 texels. */
export const CARD_GROUP_MAX_CELL = 512;

/**
 * The most texels of a generated texture: two levels' grids of the largest cells. Levels whose
 * grids would take more get smaller cells.
 */
export const CARD_GROUP_TEXELS = 4096 * 2048;

/**
 * The most that a level's cover from the side, or from above, may differ from the full lists', as a
 * share of theirs. Lists with a level past it take no group levels.
 */
export const CARD_GROUP_COVER_TOLERANCE = 0.1;

/**
 * The most that a level's cover at a distance where it draws may fall short of the full lists' own
 * area, or of their cover at that distance where it is less, as a share of it. Read at a distance,
 * through the mip levels that the GPU picks there, a cut-out texture covers less than its own
 * texels, even with mip levels that keep its cover: the filter merges thin leaves into blobs that
 * hide one another, and the blend of two levels loses some more. The full lists, read so, keep as
 * little as seven tenths of their own area from some views.
 */
export const CARD_GROUP_DISTANT_TOLERANCE = 0.25;

/**
 * The error of card lists that take no group levels, such as a fence's pickets, whose group cards
 * cannot keep their cover. The lists keep the planner's thinning.
 */
export class CardGroupRefusal extends RangeError {
	/** @param {string} reason Why the lists take no group levels. */
	constructor(reason) {
		super(`the cards take no group levels: ${reason}`);
		this.name = 'CardGroupRefusal';
		/** Why the lists take no group levels. */
		this.reason = reason;
	}
}

/** The rounds of k-means that even out the patches after the farthest middles seed them. */
const PATCH_ROUNDS = 8;

/**
 * How far in a group card's corner past its patch's edge comes along each side, as shares of its
 * reach from the card's middle: the pairs along both sides, the largest area first, and of equal
 * areas the one that keeps the side across the picture whole.
 */
const CORNER_STEPS = (() => {
	const shares = [1, 0.8, 0.6, 0.4];
	/** @type {[number, number][]} */
	const pairs = shares.flatMap((u) => shares.map((v) => /** @type {[number, number]} */ ([u, v])));
	return pairs.sort(([au, av], [bu, bv]) => bu * bv - au * av || bu - au);
})();

/**
 * How far across a group card a middle of its patch's own cards may lie from a corner and still
 * hold it up, in cards: past half a square card's diagonal, so a corner over a card's own corner,
 * or over a row of two cards, stays.
 */
const SURFACE_REACH = 0.85;

/** The spread of the copies' turns in a cell, in radians: about thirty degrees. */
const TURN_SPREAD = 0.5;

/**
 * The most share of a cell's side that a copy's middle keeps from the cell's edge. A copy that
 * reaches no farther from its middle stays whole.
 */
const COPY_ROOM = 0.3;

/** The samples along each side of a block of a texture rectangle that a texel of its copy takes. */
const SOURCE_SAMPLES = 4;

/** The plastic sequence's steps across and down, which spread points evenly over a square. */
const PLASTIC = [0.7548776662466927, 0.5698402909980532];

/** The least coverage of a texel whose color counts as its own; a lower one takes its neighbour's. */
const EMPTY = 1 / 1024;

/** glTF's wrap modes by their WebGL numbers. */
const CLAMP = 33071;
const MIRROR = 33648;

/** The most cells along an axis of a grid of points. */
const GRID_MOST = 256;

/** The most cells of a grid of points for each of its points, past a floor of a few cells. */
const GRID_CELLS_PER_POINT = 4;
const GRID_CELLS_LEAST = 64;

/**
 * How many times an offset along a patch's mean facing counts against one across it, as k-means
 * gathers the patches: a patch then follows the crown's surface and keeps to one layer of a layered
 * crown.
 */
const PATCH_DEPTH = 3;

/** The texels of a cell for each pixel that its group card covers where its level starts to draw. */
const TEXELS_PER_PIXEL = 2;

/** The pixels on the side of the pictures that measure a crown's cover. */
const COVER_PIXELS = 128;

/** How much wider than the full crown the pictures that measure it reach, to hold its levels. */
const FRAME_ROOM = 1.2;

/**
 * The scales of a level's lean that the step tries first, each times the lean that
 * {@link leanFacing} gives its group cards, and the further tries between the two that bracket the
 * best.
 */
const LEAN_SCALES = [0, 0.5, 1, 1.5, 2];
const LEAN_STEPS = 2;

/** The paintings of a level that the cover measure may try. */
const COVER_ROUNDS = 3;

/** The gap from the full crown's cover, as a share of it, at which a level stops painting again. */
const COVER_CLOSE = 0.02;

/**
 * The distances, as times a level's switch distance, at which the step measures the level's cover
 * again through the mip levels that the GPU reads there, up to where the next level starts to draw.
 */
const COVER_DISTANCES = [1, 1.5, 2];

/**
 * The fewest screen pixels across the widest list's frame at a distance where the step measures a
 * level's cover. Smaller, a texel of the coarse mip levels spans much of the crown, which draws as
 * a few pixels whose cover says little of its look.
 */
const COVER_LEAST_PIXELS = 32;

/** The least and the most that a level's coverage may be scaled to meet the full crown's cover. */
const FACTOR_LEAST = 0.25;
const FACTOR_MOST = 4;

/**
 * How far toward full a group cell's coverage may grow past the share that its texture rectangles
 * cover, so that a cell keeps the gaps between its leaves.
 */
const FILL_MOST = 0.5;

/** The side, in texels, of the blocks whose cut-out cover each level of {@link cardCoverMips} keeps. */
const COVER_BLOCK = 4;

/** The samples along each side of a texel with which {@link cardCoverMips} measures a block's cover. */
const COVER_SAMPLES = 4;

/**
 * The margin by which a block's alpha clears the cutoff, or misses it, when all its samples pass or
 * all fail: the compressed formats store alpha within a few steps of 255, and an alpha at the
 * cutoff would pass or fail by chance.
 */
const COVER_MARGIN = 6 / 255;

/** The copies after which a cell stops when they add less than {@link STALL_GAIN} of its texels. */
const STALL_COPIES = 16;
const STALL_GAIN = 1 / 256;

/**
 * The views of the cover measure, each as the picture's directions across and up: eight round the
 * crown from the side, and eight from thirty degrees above, with Y up. Their sines and cosines come
 * from square roots, so they are the same on every machine.
 */
const COVER_VIEWS = (() => {
	const half = Math.sqrt(0.5);
	const round = [
		[1, 0],
		[half, half],
		[0, 1],
		[-half, half],
		[-1, 0],
		[-half, -half],
		[0, -1],
		[half, -half],
	];
	/** @type {{ across: number[], up: number[], above: boolean }[]} */
	const views = [];
	for (const [level, rise] of /** @type {[number, number][]} */ ([
		[1, 0],
		[Math.sqrt(3) / 2, 0.5],
	]))
		for (const [c, s] of /** @type {[number, number][]} */ (round)) {
			// The way toward the viewer is (level c, rise, level s), and the picture's across lies
			// level, square to it. Its up lies square to both.
			views.push({
				across: [-s, 0, c],
				up: [-c * rise, level * (c * c + s * s), -s * rise],
				above: rise > 0,
			});
		}
	return views;
})();

/**
 * A value of an array that the caller knows to be in range.
 *
 * @param {ArrayLike<number>} values
 * @param {number} i
 */
const at = (values, i) => /** @type {number} */ (values[i]);

/**
 * A card list's vertices as floats, and its cards as the level planner finds them.
 *
 * @typedef {object} CardList
 * @property {Float32Array} positions Three values for each vertex.
 * @property {Float32Array | null} normals Three values for each vertex, or null.
 * @property {Float32Array} uvs The first set of texture coordinates: two values for each vertex.
 * @property {{ values: Float32Array, size: number } | null} color The first vertex colors, or null.
 * @property {Float32Array | null} tangents Four values for each vertex, or null.
 * @property {readonly { vertices: readonly number[], triangles: readonly number[] }[]} cards Each
 *   card's vertices and its triangles, in threes, by vertex number.
 */

/**
 * The shape of each card of a list, as flat arrays.
 *
 * @typedef {object} CardShapes
 * @property {number} count
 * @property {Float32Array} middles The middle of each card's vertices.
 * @property {Float32Array} facings The way each card faces: its triangles' normal, turned to its
 *   vertex normals' side.
 * @property {Float32Array} across The direction in each card's plane along which its texture's u
 *   grows.
 * @property {Float32Array} along The direction in each card's plane along which its texture's v
 *   grows.
 * @property {Float32Array} widths Each card's extent along `across`.
 * @property {Float32Array} heights Each card's extent along `along`.
 * @property {Float32Array} sizes The square root of each card's width times its height.
 * @property {Float32Array} rects Each card's texture rectangle: its least u and v, then its most.
 * @property {Int32Array} classes Each card's class, by its place in the classes' list.
 */

/**
 * A class of cards: those whose texture rectangles cover the same texels.
 *
 * @typedef {object} CardClass
 * @property {number[]} texels The rectangle in the base color texture: its first column and row,
 *   and the column and row past its last.
 * @property {number} cards The cards of the class.
 * @property {number} aspect The cards' mean height over their width.
 * @property {number[]} sizes Each card's size over the class's mean, the spread that its copies
 *   take.
 */

/**
 * A texture of the card list's material, as 8-bit RGBA texels with rows from the top.
 *
 * @typedef {object} CardMap
 * @property {number} width
 * @property {number} height
 * @property {Uint8Array} data
 * @property {'color' | 'normal' | 'data'} kind `color` for sRGB colors, `normal` for a
 *   tangent-space normal map, `data` for any other linear values.
 * @property {number} [wrapS] The wrap mode across, as glTF's number for it: repeat by default.
 * @property {number} [wrapT] The wrap mode down.
 */

/**
 * A generated texture: 8-bit RGBA texels with rows from the top.
 *
 * @typedef {object} CardImage
 * @property {number} width
 * @property {number} height
 * @property {Uint8Array} data
 */

/**
 * Where the levels' cells lie in the generated texture: each level's grid of four by four cells,
 * as the grid's corner and its cells' side, in texels.
 *
 * @typedef {object} CardGroupLayout
 * @property {number} width
 * @property {number} height
 * @property {{ x: number, y: number, side: number }[]} levels
 */

/**
 * One level of a card list as group cards: four vertices and two triangles for each patch.
 *
 * @typedef {object} GroupLevel
 * @property {number} cards The group cards.
 * @property {Float32Array} positions
 * @property {Float32Array | null} normals Each card's patch's mean vertex normal.
 * @property {Float32Array | null} colors Each card's patch's mean color, in the list's color size.
 * @property {Float32Array | null} tangents The direction of the card's texture u, with the
 *   handedness that most of the patch's cards give, of those that face the card's way first.
 * @property {Float32Array} uvs The card's cell in the generated texture.
 * @property {Uint32Array} sources For each vertex, the nearest vertex of the patch's cards, whose
 *   values the other streams take.
 * @property {Uint32Array} indices
 */

/**
 * A level to make as group cards.
 *
 * @typedef {object} CardLevel
 * @property {number} every The list's cards for each group card, 1 or more.
 * @property {number} error The level's surface error, in the list's units: the size of a pixel where
 *   the level starts to draw. Zero or less gives the level the largest cells.
 */

/**
 * The cells of a level that each class of cards draws, by their number in the level's grid.
 *
 * @typedef {object} LevelCells
 * @property {number[]} own Each class's own cell, which holds its texture rectangle alone at the
 *   cell's size, for its patches of one card; or -1 when it has none.
 * @property {[number, number][]} groups Each class's group cells: the first and the count.
 * @property {boolean} mixed Whether the group cells mix every class.
 */

/**
 * How much a level covers of the pictures that measure it, as {@link Cover} gives it, summed over
 * the lists.
 *
 * @typedef {object} LevelCover
 * @property {Cover} full The full card lists' cover.
 * @property {Cover} before The level's cover with the lean that it keeps, and its cells painted to
 *   the share that the texture rectangles cover.
 * @property {Cover} after The level's cover as it stays.
 * @property {number} lean The scale of the group cards' lean that the level keeps.
 * @property {number} factor The scale of the group cells' coverage that the level keeps.
 * @property {number} paintings The times that the level's cells were painted.
 * @property {DistantCover[]} distant The level's cover at each distance of
 *   {@link COVER_DISTANCES} where it draws.
 */

/**
 * A level's cover at a distance, through the mip levels of the generated texture that the GPU reads
 * there, as {@link cardCoverMips} makes them. A screen pixel at the level's switch distance spans
 * the level's error.
 *
 * @typedef {object} DistantCover
 * @property {number} times The distance, as times the level's switch distance.
 * @property {Cover} level The level's cover there.
 */

/**
 * The area that a crown covers in the pictures of the cover measure, in its units squared: the mean
 * over the views from the side, and over those from thirty degrees above.
 *
 * @typedef {object} Cover
 * @property {number} side
 * @property {number} above
 */

/**
 * The generated levels of a group of card lists that share a material.
 *
 * @typedef {object} CardGroups
 * @property {GroupLevel[][]} levels Each list's levels, from the finest down.
 * @property {CardImage[]} maps The generated textures, in the order of the maps given.
 * @property {CardGroupLayout} layout
 * @property {LevelCover[]} cover Each level's cover.
 * @property {number} sourceTexels The texels of the copies of the texture rectangles that the step
 *   held while it painted, over every map: at most {@link CARD_GROUP_SOURCE_TEXELS}.
 */

/**
 * A stream of numbers from 0 to below 1, from a seed, by Mulberry32: integer steps, which give the
 * same numbers in every JavaScript engine.
 *
 * @param {number} seed
 * @returns {() => number}
 */
export function randomStream(seed) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * A seed made from a seed and two counts, by integer mixing, so that each cell paints from a stream
 * of its own.
 *
 * @param {number} seed
 * @param {number} a
 * @param {number} b
 */
function mixedSeed(seed, a, b) {
	let h = (seed ^ Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 1, 0x85ebca77)) >>> 0;
	h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
	h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
	return (h ^ (h >>> 16)) >>> 0;
}

/**
 * A number from about the normal distribution of mean 0 and spread 1: the sum of twelve uniform
 * numbers, less six.
 *
 * @param {() => number} random
 */
function normalNumber(random) {
	let sum = -6;
	for (let i = 0; i < 12; i++) sum += random();
	return sum;
}

/**
 * The cosine and sine of an angle, from series of an eighth of it and three doublings, which use
 * only multiplications and additions.
 *
 * @param {number} angle
 * @returns {[number, number]}
 */
function turnOf(angle) {
	const x = angle / 8;
	const x2 = x * x;
	let s = x * (1 - (x2 / 6) * (1 - (x2 / 20) * (1 - (x2 / 42) * (1 - x2 / 72))));
	let c = 1 - (x2 / 2) * (1 - (x2 / 12) * (1 - (x2 / 30) * (1 - (x2 / 56) * (1 - x2 / 90))));
	for (let k = 0; k < 3; k++) {
		const twice = 2 * s * c;
		c = c * c - s * s;
		s = twice;
	}
	const length = Math.sqrt(c * c + s * s);
	return [c / length, s / length];
}

/**
 * Each 8-bit sRGB value as linear light. The power of 2.4 is the square times the square's fifth
 * root, which Newton's steps find from above.
 */
const LINEAR = (() => {
	const table = new Float64Array(256);
	for (let i = 0; i < 256; i++) {
		const c = i / 255;
		if (c <= 0.04045) {
			table[i] = c / 12.92;
			continue;
		}
		const x = (c + 0.055) / 1.055;
		const square = x * x;
		let root = 1;
		for (let step = 0; step < 64; step++)
			root = (4 * root + square / (root * root * root * root)) / 5;
		table[i] = square * root;
	}
	return table;
})();

/** The points halfway between neighbouring entries of {@link LINEAR}: the bounds of each value. */
const LINEAR_BOUNDS = Float64Array.from(
	{ length: 255 },
	(_, i) => (at(LINEAR, i) + at(LINEAR, i + 1)) / 2,
);

/**
 * The 8-bit sRGB value nearest to a linear value.
 *
 * @param {number} linear
 */
function storedOf(linear) {
	let low = 0;
	let high = 255;
	while (low < high) {
		const mid = (low + high) >> 1;
		if (linear < at(LINEAR_BOUNDS, mid)) high = mid;
		else low = mid + 1;
	}
	return low;
}

/**
 * A value from 0 to 1 as a byte.
 *
 * @param {number} value
 */
const byteOf = (value) => (value <= 0 ? 0 : value >= 1 ? 255 : Math.round(value * 255));

/**
 * A texel index along an axis of `count` texels, by a wrap mode.
 *
 * @param {number} i
 * @param {number} count
 * @param {number} wrap
 */
function wrapped(i, count, wrap) {
	if (wrap === CLAMP) return i < 0 ? 0 : i >= count ? count - 1 : i;
	if (wrap === MIRROR) {
		const period = 2 * count;
		const m = ((i % period) + period) % period;
		return m < count ? m : period - 1 - m;
	}
	return ((i % count) + count) % count;
}

/**
 * Normalizes a vector of three in place, or leaves it as it is when it has no length.
 *
 * @param {Float64Array} v
 * @returns {boolean} True when the vector had a length.
 */
function normalize(v) {
	const length = Math.sqrt(at(v, 0) * at(v, 0) + at(v, 1) * at(v, 1) + at(v, 2) * at(v, 2));
	if (!(length > 1e-12)) return false;
	v[0] = at(v, 0) / length;
	v[1] = at(v, 1) / length;
	v[2] = at(v, 2) / length;
	return true;
}

/**
 * Some unit vector square to a unit vector: the cross product with the axis that lies least along
 * it.
 *
 * @param {Float64Array} v
 * @param {Float64Array} out
 */
function squareTo(v, out) {
	const [x, y, z] = [Math.abs(at(v, 0)), Math.abs(at(v, 1)), Math.abs(at(v, 2))];
	const axis = x <= y && x <= z ? 0 : y <= z ? 1 : 2;
	// The cross product of v with the axis's unit vector.
	out[0] = axis === 0 ? 0 : axis === 1 ? -at(v, 2) : at(v, 1);
	out[1] = axis === 0 ? at(v, 2) : axis === 1 ? 0 : -at(v, 0);
	out[2] = axis === 0 ? -at(v, 1) : axis === 1 ? at(v, 0) : 0;
	normalize(out);
}

/**
 * The shape of each card of a list: its middle, the way it faces, its texture's directions, its
 * size and its texture rectangle. A card faces as its triangles' summed normal, turned to the side
 * of its vertex normals. Its texture's v direction is the sum of its triangles' own, laid into the
 * card's plane, and its u direction lies square to that, on the side where the texture's u grows.
 *
 * @param {CardList} list
 * @returns {CardShapes}
 */
function cardShapes(list) {
	const { positions: p, normals, uvs } = list;
	const count = list.cards.length;
	const middles = new Float32Array(count * 3);
	const facings = new Float32Array(count * 3);
	const across = new Float32Array(count * 3);
	const along = new Float32Array(count * 3);
	const widths = new Float32Array(count);
	const heights = new Float32Array(count);
	const sizes = new Float32Array(count);
	const rects = new Float32Array(count * 4);
	const f = new Float64Array(3);
	const v = new Float64Array(3);
	const u = new Float64Array(3);
	const t = new Float64Array(3);
	const n = new Float64Array(3);
	const e1 = new Float64Array(3);
	const e2 = new Float64Array(3);
	for (let k = 0; k < count; k++) {
		const card = /** @type {CardList['cards'][number]} */ (list.cards[k]);
		const { vertices, triangles } = card;
		let [mx, my, mz] = [0, 0, 0];
		let [u0, v0, u1, v1] = [Infinity, Infinity, -Infinity, -Infinity];
		n.fill(0);
		for (const vertex of vertices) {
			mx += at(p, vertex * 3);
			my += at(p, vertex * 3 + 1);
			mz += at(p, vertex * 3 + 2);
			if (normals) for (let c = 0; c < 3; c++) n[c] = at(n, c) + at(normals, vertex * 3 + c);
			const tu = at(uvs, vertex * 2);
			const tv = at(uvs, vertex * 2 + 1);
			if (tu < u0) u0 = tu;
			if (tu > u1) u1 = tu;
			if (tv < v0) v0 = tv;
			if (tv > v1) v1 = tv;
		}
		mx /= vertices.length;
		my /= vertices.length;
		mz /= vertices.length;
		f.fill(0);
		t.fill(0);
		v.fill(0);
		for (let i = 0; i < triangles.length; i += 3) {
			const a = at(triangles, i);
			const b = at(triangles, i + 1);
			const c = at(triangles, i + 2);
			for (let axis = 0; axis < 3; axis++) {
				e1[axis] = at(p, b * 3 + axis) - at(p, a * 3 + axis);
				e2[axis] = at(p, c * 3 + axis) - at(p, a * 3 + axis);
			}
			const [ax, ay, az] = [at(e1, 0), at(e1, 1), at(e1, 2)];
			const [bx, by, bz] = [at(e2, 0), at(e2, 1), at(e2, 2)];
			f[0] = at(f, 0) + ay * bz - az * by;
			f[1] = at(f, 1) + az * bx - ax * bz;
			f[2] = at(f, 2) + ax * by - ay * bx;
			const du1 = at(uvs, b * 2) - at(uvs, a * 2);
			const dv1 = at(uvs, b * 2 + 1) - at(uvs, a * 2 + 1);
			const du2 = at(uvs, c * 2) - at(uvs, a * 2);
			const dv2 = at(uvs, c * 2 + 1) - at(uvs, a * 2 + 1);
			const det = du1 * dv2 - du2 * dv1;
			const sign = det > 0 ? 1 : det < 0 ? -1 : 0;
			// The texture's u and v directions on the triangle, weighed by its area in the texture.
			for (let axis = 0; axis < 3; axis++) {
				t[axis] = at(t, axis) + (at(e1, axis) * dv2 - at(e2, axis) * dv1) * sign;
				v[axis] = at(v, axis) + (at(e2, axis) * du1 - at(e1, axis) * du2) * sign;
			}
		}
		if (at(f, 0) * at(n, 0) + at(f, 1) * at(n, 1) + at(f, 2) * at(n, 2) < 0)
			for (let c = 0; c < 3; c++) f[c] = -at(f, c);
		if (!normalize(f)) {
			f.set(n);
			if (!normalize(f)) f.set([0, 1, 0]);
		}
		const lift = at(v, 0) * at(f, 0) + at(v, 1) * at(f, 1) + at(v, 2) * at(f, 2);
		for (let c = 0; c < 3; c++) v[c] = at(v, c) - at(f, c) * lift;
		if (!normalize(v)) squareTo(f, v);
		// u lies square to v in the card's plane, on the side where the texture's u grows.
		u[0] = at(v, 1) * at(f, 2) - at(v, 2) * at(f, 1);
		u[1] = at(v, 2) * at(f, 0) - at(v, 0) * at(f, 2);
		u[2] = at(v, 0) * at(f, 1) - at(v, 1) * at(f, 0);
		if (at(u, 0) * at(t, 0) + at(u, 1) * at(t, 1) + at(u, 2) * at(t, 2) < 0)
			for (let c = 0; c < 3; c++) u[c] = -at(u, c);
		let [a0, a1, b0, b1] = [Infinity, -Infinity, Infinity, -Infinity];
		for (const vertex of vertices) {
			const dx = at(p, vertex * 3) - mx;
			const dy = at(p, vertex * 3 + 1) - my;
			const dz = at(p, vertex * 3 + 2) - mz;
			const a = dx * at(u, 0) + dy * at(u, 1) + dz * at(u, 2);
			const b = dx * at(v, 0) + dy * at(v, 1) + dz * at(v, 2);
			if (a < a0) a0 = a;
			if (a > a1) a1 = a;
			if (b < b0) b0 = b;
			if (b > b1) b1 = b;
		}
		const width = a1 - a0;
		const height = b1 - b0;
		middles.set([mx, my, mz], k * 3);
		facings.set(f, k * 3);
		across.set(u, k * 3);
		along.set(v, k * 3);
		widths[k] = width;
		heights[k] = height;
		sizes[k] = width > 0 && height > 0 ? Math.sqrt(width * height) : Math.max(width, height);
		rects.set([u0, v0, u1, v1], k * 4);
	}
	return {
		count,
		middles,
		facings,
		across,
		along,
		widths,
		heights,
		sizes,
		rects,
		classes: new Int32Array(count),
	};
}

/**
 * The classes of the cards of one or more lists that share a texture: each texture rectangle,
 * rounded to the texture's texels, in the order that the cards first name them. Each card's class
 * goes into its list's shapes.
 *
 * @param {readonly CardShapes[]} shapes
 * @param {number} width The base color texture's texels across.
 * @param {number} height The texels down.
 * @returns {CardClass[]}
 */
function cardClasses(shapes, width, height) {
	/** @type {Map<string, number>} */
	const keys = new Map();
	/** @type {(CardClass & { aspects: number, total: number })[]} */
	const classes = [];
	for (const list of shapes)
		for (let k = 0; k < list.count; k++) {
			const x0 = Math.round(at(list.rects, k * 4) * width);
			const y0 = Math.round(at(list.rects, k * 4 + 1) * height);
			const x1 = Math.max(x0 + 1, Math.round(at(list.rects, k * 4 + 2) * width));
			const y1 = Math.max(y0 + 1, Math.round(at(list.rects, k * 4 + 3) * height));
			const key = `${x0} ${y0} ${x1} ${y1}`;
			let index = keys.get(key);
			if (index === undefined) {
				index = classes.length;
				keys.set(key, index);
				classes.push({
					texels: [x0, y0, x1, y1],
					cards: 0,
					aspect: 1,
					sizes: [],
					aspects: 0,
					total: 0,
				});
			}
			const found = /** @type {(typeof classes)[number]} */ (classes[index]);
			const w = at(list.widths, k);
			found.cards += 1;
			found.aspects += w > 0 ? at(list.heights, k) / w : 1;
			found.total += at(list.sizes, k);
			list.classes[k] = index;
		}
	for (const list of shapes)
		for (let k = 0; k < list.count; k++) {
			const found = /** @type {(typeof classes)[number]} */ (classes[at(list.classes, k)]);
			const mean = found.total / found.cards;
			found.sizes.push(mean > 0 ? at(list.sizes, k) / mean : 1);
		}
	return classes.map(({ texels, cards, aspects, sizes }) => ({
		texels,
		cards,
		aspect: aspects / cards,
		sizes,
	}));
}

/**
 * The power of two nearest a length, ties up.
 *
 * @param {number} length
 */
function nearestPowerOfTwo(length) {
	let power = 1;
	while (power * 2 <= length) power *= 2;
	return length - power < power * 2 - length ? power : power * 2;
}

/** The power of two at or above a length. @param {number} length */
function powerOfTwoAbove(length) {
	let power = 1;
	while (power < length) power *= 2;
	return power;
}

/**
 * The side of each level's cells, in texels. A level draws only past its switch, where a pixel spans
 * about its error, so a group card of side `s` covers about `s` over the error in pixels there. Its
 * cells take the power of two at or above twice that, so each pixel has about two texels. The side
 * is at least {@link CARD_GROUP_MIN_CELL}, at most half the largest texture rectangle as a power of
 * two and {@link CARD_GROUP_MAX_CELL}, and at most the level above's, so the grids pack. While the
 * grids would take more than {@link CARD_GROUP_TEXELS}, the coarsest level of the largest side
 * halves its side, so the finest levels, which draw nearest, keep their texels longest.
 *
 * @param {number} largest The side of the largest texture rectangle, in texels.
 * @param {number} size The cards' mean size, in the lists' units.
 * @param {readonly CardLevel[]} levels
 * @returns {number[]}
 */
export function cardGroupSides(largest, size, levels) {
	const most = Math.min(
		CARD_GROUP_MAX_CELL,
		Math.max(CARD_GROUP_MIN_CELL, nearestPowerOfTwo(Math.max(1, largest / 2))),
	);
	let above = most;
	const sides = levels.map(({ every, error }) => {
		const pixels = (TEXELS_PER_PIXEL * size * Math.sqrt(Math.max(1, every))) / error;
		const side =
			error > 0 && pixels < most ? Math.max(CARD_GROUP_MIN_CELL, powerOfTwoAbove(pixels)) : most;
		above = Math.min(above, side);
		return above;
	});
	for (;;) {
		const { width, height } = cardGroupLayout(sides);
		const largest = Math.max(...sides);
		if (width * height <= CARD_GROUP_TEXELS || largest <= CARD_GROUP_MIN_CELL) return sides;
		// The coarsest level of the largest side halves its side first, and every level below it
		// has a side of half that or less, so the sides still fall level by level.
		sides[sides.lastIndexOf(largest)] = largest / 2;
	}
}

/**
 * Where each level's grid of four by four cells lies in the generated texture. The grids are squares
 * of powers of two from the largest down, so each takes the next free place along a Z-order curve
 * and they pack without gaps. The texture's sides are powers of two.
 *
 * @param {readonly number[]} sides Each level's cell side, as {@link cardGroupSides} gives it.
 * @returns {CardGroupLayout}
 */
export function cardGroupLayout(sides) {
	/** @type {CardGroupLayout['levels']} */
	const placed = [];
	let used = 0;
	let [width, height] = [1, 1];
	for (const side of sides) {
		const grid = side * 4;
		// The grids before this one are as large or larger, so the area that they take is a whole
		// number of this grid's: its place along the curve.
		const index = used / (grid * grid);
		let [x, y] = [0, 0];
		for (let bit = 0; bit < 16; bit++) {
			x += ((Math.floor(index / 4 ** bit) % 4) % 2) * 2 ** bit;
			y += Math.floor((Math.floor(index / 4 ** bit) % 4) / 2) * 2 ** bit;
		}
		placed.push({ x: x * grid, y: y * grid, side });
		used += grid * grid;
		width = Math.max(width, powerOfTwoAbove((x + 1) * grid));
		height = Math.max(height, powerOfTwoAbove((y + 1) * grid));
	}
	return { width, height, levels: placed };
}

/**
 * The cells of a level that each class's patches draw. Each class takes an even share of the
 * sixteen, or, with more than {@link CARD_GROUP_CLASSES} classes, every cell mixes them all. When the
 * level has patches of one card and at most half as many classes as cells, each class gives one
 * cell to its texture rectangle alone, which those patches draw, and the rest to group cells.
 *
 * @param {number} classes The lists' classes.
 * @param {boolean} singles Whether the level has patches of one card.
 * @param {boolean} groups Whether the level has patches of more than one card.
 * @returns {LevelCells}
 */
export function levelCells(classes, singles, groups) {
	const keep = singles && classes <= CARD_GROUP_CELLS / 2;
	const mixed = classes > CARD_GROUP_CLASSES;
	const each = mixed ? 1 : Math.floor(CARD_GROUP_CELLS / classes);
	/** @type {LevelCells} */
	const cells = { own: [], groups: [], mixed };
	for (let c = 0; c < classes; c++) {
		const own = keep ? c * each : -1;
		cells.own.push(own);
		/** @type {[number, number]} */
		const range = mixed
			? keep
				? [classes, CARD_GROUP_CELLS - classes]
				: [0, CARD_GROUP_CELLS]
			: keep
				? [own + 1, each - 1]
				: [c * each, each];
		// With no patch of more cards, a level that keeps own cells paints no group cells.
		if (keep && !groups) range[1] = 0;
		cells.groups.push(range);
	}
	return cells;
}

/**
 * The class whose cell a cell is, by a level's {@link LevelCells}: as its own cell or as a group
 * cell, with -1 for a group cell that mixes every class, or null for a cell that the level leaves
 * unpainted.
 *
 * @param {LevelCells} cells
 * @param {number} cell
 * @returns {{ kind: number, own: boolean } | null}
 */
function cellClass(cells, cell) {
	const own = cells.own.indexOf(cell);
	if (own >= 0) return { kind: own, own: true };
	for (let c = 0; c < cells.groups.length; c++) {
		const [first, count] = /** @type {[number, number]} */ (cells.groups[c]);
		if (cell >= first && cell < first + count) return { kind: cells.mixed ? -1 : c, own: false };
	}
	return null;
}

/**
 * A grid over points, for the points near a place.
 *
 * @typedef {object} PointGrid
 * @property {number[]} min The grid's corner.
 * @property {number[]} step Each axis's cell side.
 * @property {number[]} dims Each axis's cells.
 * @property {Int32Array} starts Each cell's first item, and the end past the last cell.
 * @property {Int32Array} items The points, cell by cell.
 */

/**
 * A grid over points with cells of about `cell` on each side, at most {@link GRID_MOST} along an
 * axis. A grid that would hold more cells than {@link GRID_CELLS_PER_POINT} for each point takes
 * cells twice as large until it holds no more.
 *
 * @param {ArrayLike<number>} points Three values for each point.
 * @param {number} count
 * @param {number} cell
 * @returns {PointGrid}
 */
function pointGrid(points, count, cell) {
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < count; i++)
		for (let c = 0; c < 3; c++) {
			const value = at(points, i * 3 + c);
			if (value < at(min, c)) min[c] = value;
			if (value > at(max, c)) max[c] = value;
		}
	if (count === 0) min.fill(0);
	const spans = [0, 1, 2].map((c) => Math.max(0, at(max, c) - at(min, c)));
	let dims = gridDims(spans, cell);
	const most = Math.max(GRID_CELLS_LEAST, count * GRID_CELLS_PER_POINT);
	while (at(dims, 0) * at(dims, 1) * at(dims, 2) > most) {
		cell *= 2;
		dims = gridDims(spans, cell);
	}
	const step = [0, 1, 2].map((c) => Math.max(cell > 0 ? cell : 1, at(spans, c) / at(dims, c)) || 1);
	const cells = at(dims, 0) * at(dims, 1) * at(dims, 2);
	const starts = new Int32Array(cells + 1);
	const owners = new Int32Array(count);
	for (let i = 0; i < count; i++) {
		const owner = cellOf(points, i, min, step, dims);
		owners[i] = owner;
		starts[owner + 1] = at(starts, owner + 1) + 1;
	}
	for (let c = 0; c < cells; c++) starts[c + 1] = at(starts, c + 1) + at(starts, c);
	const fill = starts.slice(0, cells);
	const items = new Int32Array(count);
	for (let i = 0; i < count; i++) {
		const owner = at(owners, i);
		items[at(fill, owner)] = i;
		fill[owner] = at(fill, owner) + 1;
	}
	return { min, step, dims, starts, items };
}

/**
 * The cells along each axis of a grid with cells of `cell` on a side over a box of `spans`.
 *
 * @param {number[]} spans
 * @param {number} cell
 */
const gridDims = (spans, cell) =>
	spans.map((span) =>
		cell > 0 ? Math.min(GRID_MOST, Math.max(1, Math.floor(span / cell) + 1)) : 1,
	);

/**
 * The side of the cells of a grid over points that holds about one point in each cell: a cube's
 * share of the box's longest side, then halved while the box, long or flat, holds fewer than half
 * as many cells as points and a halving adds cells.
 *
 * @param {ArrayLike<number>} points
 * @param {number} count
 */
function spreadCell(points, count) {
	const spans = [0, 1, 2].map((c) => {
		let [lo, hi] = [Infinity, -Infinity];
		for (let i = 0; i < count; i++) {
			const value = at(points, i * 3 + c);
			if (value < lo) lo = value;
			if (value > hi) hi = value;
		}
		return hi > lo ? hi - lo : 0;
	});
	const longest = Math.max(...spans);
	if (!(longest > 0)) return 0;
	const cellsAt = (/** @type {number} */ cell) =>
		gridDims(spans, cell).reduce((product, d) => product * d, 1);
	let cell = longest / cubeRootAbove(count);
	while (cellsAt(cell) * 2 < count && cellsAt(cell / 2) > cellsAt(cell)) cell /= 2;
	return cell;
}

/**
 * The cell of a point in a grid.
 *
 * @param {ArrayLike<number>} points
 * @param {number} i
 * @param {number[]} min
 * @param {number[]} step
 * @param {number[]} dims
 */
function cellOf(points, i, min, step, dims) {
	let index = 0;
	for (let c = 2; c >= 0; c--) {
		const d = at(dims, c);
		const k = Math.floor((at(points, i * 3 + c) - at(min, c)) / at(step, c));
		index = index * d + (k < 0 ? 0 : k >= d ? d - 1 : k);
	}
	return index;
}

/**
 * Calls `visit` with each point of a grid whose cell lies within `radius` of a place, along each
 * axis. The caller measures the points itself.
 *
 * @param {PointGrid} grid
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} radius
 * @param {(point: number) => void} visit
 */
function nearPoints(grid, x, y, z, radius, visit) {
	const { min, step, dims, starts, items } = grid;
	const place = [x, y, z];
	const lo = [0, 0, 0];
	const hi = [0, 0, 0];
	for (let c = 0; c < 3; c++) {
		const d = at(dims, c);
		const a = Math.floor((at(place, c) - radius - at(min, c)) / at(step, c));
		const b = Math.floor((at(place, c) + radius - at(min, c)) / at(step, c));
		lo[c] = a < 0 ? 0 : a >= d ? d - 1 : a;
		hi[c] = b < 0 ? 0 : b >= d ? d - 1 : b;
	}
	const [dx, dy] = [at(dims, 0), at(dims, 1)];
	for (let cz = at(lo, 2); cz <= at(hi, 2); cz++)
		for (let cy = at(lo, 1); cy <= at(hi, 1); cy++)
			for (let cx = at(lo, 0); cx <= at(hi, 0); cx++) {
				const cell = (cz * dy + cy) * dx + cx;
				for (let k = at(starts, cell); k < at(starts, cell + 1); k++) visit(at(items, k));
			}
}

/**
 * A heap of points by a value, the largest on top, which a point may enter again with a smaller
 * value: an entry whose value is no longer the point's own is skipped as it comes up.
 */
class LargestFirst {
	/** @param {number} capacity */
	constructor(capacity) {
		this.values = new Float64Array(Math.max(1, capacity));
		this.points = new Int32Array(Math.max(1, capacity));
		this.size = 0;
	}

	/**
	 * True when entry `a` goes above entry `b`: the larger value, or the lower point for equal ones.
	 *
	 * @param {number} a
	 * @param {number} b
	 */
	above(a, b) {
		const [va, vb] = [at(this.values, a), at(this.values, b)];
		return va > vb || (va === vb && at(this.points, a) < at(this.points, b));
	}

	/** @param {number} a @param {number} b */
	swap(a, b) {
		const [va, pa] = [at(this.values, a), at(this.points, a)];
		this.values[a] = at(this.values, b);
		this.points[a] = at(this.points, b);
		this.values[b] = va;
		this.points[b] = pa;
	}

	/** @param {number} value @param {number} point */
	push(value, point) {
		if (this.size === this.values.length) {
			const values = new Float64Array(this.size * 2);
			const points = new Int32Array(this.size * 2);
			values.set(this.values);
			points.set(this.points);
			this.values = values;
			this.points = points;
		}
		let i = this.size++;
		this.values[i] = value;
		this.points[i] = point;
		while (i > 0) {
			const up = (i - 1) >> 1;
			if (!this.above(i, up)) break;
			this.swap(i, up);
			i = up;
		}
	}

	/** Takes the top entry and returns its point. */
	pop() {
		const point = at(this.points, 0);
		this.size -= 1;
		this.swap(0, this.size);
		let i = 0;
		for (;;) {
			const [l, r] = [i * 2 + 1, i * 2 + 2];
			let top = i;
			if (l < this.size && this.above(l, top)) top = l;
			if (r < this.size && this.above(r, top)) top = r;
			if (top === i) break;
			this.swap(i, top);
			i = top;
		}
		return point;
	}
}

/**
 * The squared distance between two points of a list.
 *
 * @param {ArrayLike<number>} points
 * @param {number} a
 * @param {ArrayLike<number>} others
 * @param {number} b
 */
function distance2(points, a, others, b) {
	const dx = at(points, a * 3) - at(others, b * 3);
	const dy = at(points, a * 3 + 1) - at(others, b * 3 + 1);
	const dz = at(points, a * 3 + 2) - at(others, b * 3 + 2);
	return dx * dx + dy * dy + dz * dz;
}

/**
 * The least whole number whose cube reaches a count, at least 1.
 *
 * @param {number} count
 */
function cubeRootAbove(count) {
	let root = 1;
	while (root * root * root < count) root += 1;
	return root;
}

/**
 * Splits points into `count` patches of neighbours of about equal size: the farthest points seed
 * the patches, and rounds of k-means even them out. A point joins its nearest patch, the first of
 * equally near ones. With the points' facings, an offset along a patch's mean facing from the round
 * before counts {@link PATCH_DEPTH} times one across it, so the patches follow the surface that the
 * points face out of. Grids whose cells follow the points' spread on each axis find the near points
 * and patches, so a large list, long or flat too, splits in about the time of a pass over its points
 * for each round.
 *
 * @param {ArrayLike<number>} points Three values for each point.
 * @param {number} count
 * @param {ArrayLike<number> | null} [facings] Three values for each point: the way it faces.
 * @param {number} [rounds]
 * @returns {Int32Array} Each point's patch.
 */
export function cardPatches(points, count, facings = null, rounds = PATCH_ROUNDS) {
	const n = Math.floor(points.length / 3);
	const owner = new Int32Array(n);
	if (n === 0) return owner;
	const patches = Math.max(1, Math.min(n, Math.round(count)));
	const grid = pointGrid(points, n, spreadCell(points, n));
	// The farthest-point seeds: each seed is the point farthest from the seeds before it. Only the
	// points nearer the new seed than the farthest distance can move nearer to a seed.
	const nearest = new Float64Array(n);
	const heap = new LargestFirst(n * 2);
	for (let i = 0; i < n; i++) {
		nearest[i] = distance2(points, i, points, 0);
		heap.push(at(nearest, i), i);
	}
	const seeds = new Int32Array(patches);
	for (let k = 1; k < patches; k++) {
		let seed = 0;
		let reach = 0;
		while (heap.size > 0) {
			const point = heap.pop();
			if (at(heap.values, heap.size) !== at(nearest, point)) continue;
			seed = point;
			reach = at(nearest, point);
			break;
		}
		seeds[k] = seed;
		nearest[seed] = 0;
		const [sx, sy, sz] = [at(points, seed * 3), at(points, seed * 3 + 1), at(points, seed * 3 + 2)];
		nearPoints(grid, sx, sy, sz, Math.sqrt(reach), (i) => {
			const d = distance2(points, i, points, seed);
			if (d < at(nearest, i)) {
				nearest[i] = d;
				heap.push(d, i);
			}
		});
	}
	const centres = new Float64Array(patches * 3);
	for (let k = 0; k < patches; k++)
		for (let c = 0; c < 3; c++) centres[k * 3 + c] = at(points, at(seeds, k) * 3 + c);
	const sums = new Float64Array(patches * 3);
	const counts = new Int32Array(patches);
	// Each patch's mean facing, as long as its members agree, from the round before: none at first.
	const bends = new Float64Array(patches * 3);
	const bendSums = new Float64Array(patches * 3);
	const weight = facings ? PATCH_DEPTH * PATCH_DEPTH - 1 : 0;
	for (let round = 0; round <= rounds; round++) {
		const centreGrid = pointGrid(centres, patches, spreadCell(centres, patches));
		const reachOf = Math.min(...centreGrid.step);
		for (let i = 0; i < n; i++)
			owner[i] = nearestCentre(points, i, centres, centreGrid, reachOf, bends, weight);
		sums.fill(0);
		bendSums.fill(0);
		counts.fill(0);
		for (let i = 0; i < n; i++) {
			const k = at(owner, i);
			counts[k] = at(counts, k) + 1;
			for (let c = 0; c < 3; c++) {
				sums[k * 3 + c] = at(sums, k * 3 + c) + at(points, i * 3 + c);
				if (facings) bendSums[k * 3 + c] = at(bendSums, k * 3 + c) + at(facings, i * 3 + c);
			}
		}
		for (let k = 0; k < patches; k++) {
			const members = at(counts, k);
			if (members === 0) continue;
			for (let c = 0; c < 3; c++) {
				centres[k * 3 + c] = at(sums, k * 3 + c) / members;
				bends[k * 3 + c] = at(bendSums, k * 3 + c) / members;
			}
		}
	}
	return owner;
}

/**
 * The centre nearest a point, the first of equally near ones, by rings of grid cells around the
 * point's own: once the nearest found is nearer than the ring's inner reach, no further ring holds
 * one as near, as an offset along a centre's facing only adds to its distance.
 *
 * @param {ArrayLike<number>} points
 * @param {number} i
 * @param {Float64Array} centres
 * @param {PointGrid} grid
 * @param {number} cell The grid's shortest cell side.
 * @param {Float64Array} bends Each centre's mean facing, along which an offset counts more.
 * @param {number} weight How much more the square of an offset along a centre's facing counts.
 */
function nearestCentre(points, i, centres, grid, cell, bends, weight) {
	const { min, step, dims, starts, items } = grid;
	const [nx, ny, nz] = [at(dims, 0), at(dims, 1), at(dims, 2)];
	/** @param {number} c @param {number} d */
	const homeOf = (c, d) => {
		const k = Math.floor((at(points, i * 3 + c) - at(min, c)) / at(step, c));
		return k < 0 ? 0 : k >= d ? d - 1 : k;
	};
	const [hx, hy, hz] = [homeOf(0, nx), homeOf(1, ny), homeOf(2, nz)];
	const most = Math.max(nx, ny, nz);
	let best = -1;
	let bestDistance = Infinity;
	for (let ring = 0; ring <= most; ring++) {
		for (let dz = -ring; dz <= ring; dz++) {
			const cz = hz + dz;
			if (cz < 0 || cz >= nz) continue;
			for (let dy = -ring; dy <= ring; dy++) {
				const cy = hy + dy;
				if (cy < 0 || cy >= ny) continue;
				// Inside the ring's faces only its two ends along x lie on the ring.
				const face = Math.abs(dz) === ring || Math.abs(dy) === ring;
				for (let dx = -ring; dx <= ring; dx += face ? 1 : 2 * ring) {
					const cx = hx + dx;
					if (cx < 0 || cx >= nx) continue;
					const c = (cz * ny + cy) * nx + cx;
					for (let k = at(starts, c); k < at(starts, c + 1); k++) {
						const centre = at(items, k);
						let d = distance2(points, i, centres, centre);
						if (weight > 0) {
							const along =
								(at(points, i * 3) - at(centres, centre * 3)) * at(bends, centre * 3) +
								(at(points, i * 3 + 1) - at(centres, centre * 3 + 1)) * at(bends, centre * 3 + 1) +
								(at(points, i * 3 + 2) - at(centres, centre * 3 + 2)) * at(bends, centre * 3 + 2);
							d += weight * along * along;
						}
						if (d < bestDistance || (d === bestDistance && centre < best)) {
							bestDistance = d;
							best = centre;
						}
					}
				}
			}
		}
		const inner = ring * cell;
		if (best >= 0 && bestDistance < inner * inner) break;
	}
	return best;
}

/**
 * The mean of each card's vertex colors, `size` values each.
 *
 * @param {CardList} list
 * @returns {Float64Array | null}
 */
function cardColors(list) {
	if (!list.color) return null;
	const { values, size } = list.color;
	const out = new Float64Array(list.cards.length * size);
	list.cards.forEach(({ vertices }, k) => {
		for (const vertex of vertices)
			for (let c = 0; c < size; c++)
				out[k * size + c] = at(out, k * size + c) + at(values, vertex * size + c) / vertices.length;
	});
	return out;
}

/**
 * The luminance of a linear color of three or four values, from `offset`.
 *
 * @param {ArrayLike<number>} values
 * @param {number} offset
 */
const luminance = (values, offset) =>
	0.2126 * at(values, offset) + 0.7152 * at(values, offset + 1) + 0.0722 * at(values, offset + 2);

/**
 * The patches of a list's cards at a level: the cards of each patch, as runs of `members` that
 * `starts` bounds, and whether any patch holds one card or more than one.
 *
 * @typedef {object} Patching
 * @property {number} group The cards for each group card: `every`, or all the list's cards.
 * @property {number} patches
 * @property {Int32Array} starts Where each patch's run starts in `members`, and where the last ends.
 * @property {Int32Array} members The cards, patch by patch.
 * @property {boolean} singles Whether a patch holds one card.
 * @property {boolean} groups Whether a patch holds more than one card.
 */

/**
 * The patches of a list's cards for a level with one group card for about every `every` cards.
 *
 * @param {CardShapes} shapes
 * @param {number} every
 * @returns {Patching}
 */
function patchCards(shapes, every) {
	const n = shapes.count;
	const group = Math.min(every, Math.max(1, n));
	const owner = cardPatches(shapes.middles, n / group, shapes.facings);
	let patches = 0;
	for (let k = 0; k < n; k++) if (at(owner, k) >= patches) patches = at(owner, k) + 1;
	const starts = new Int32Array(patches + 1);
	for (let k = 0; k < n; k++) starts[at(owner, k) + 1] = at(starts, at(owner, k) + 1) + 1;
	for (let k = 0; k < patches; k++) starts[k + 1] = at(starts, k + 1) + at(starts, k);
	const fill = starts.slice(0, patches);
	const members = new Int32Array(n);
	for (let k = 0; k < n; k++) {
		const patch = at(owner, k);
		members[at(fill, patch)] = k;
		fill[patch] = at(fill, patch) + 1;
	}
	let [singles, groups] = [false, false];
	for (let k = 0; k < patches; k++) {
		const size = at(starts, k + 1) - at(starts, k);
		if (size === 1) singles = true;
		if (size > 1) groups = true;
	}
	return { group, patches, starts, members, singles, groups };
}

/**
 * The facing of a group card's plane: its patch's mean facing, leant by the mean spread of the
 * patch's facings round it. The sine of the angle is the mean length of the facings' parts square to
 * the mean, times `scale`, but at most the patch's depth along the mean over the card's size, so the
 * card spans no more along the mean than the patch's cards do. The card leans along the way that the facings
 * spread most, toward the side away from the crown's middle. Cards that tilt every way round their
 * mean then show from the side about as much as the patch's cards do, where a card that faced their
 * mean would show its edge.
 *
 * @param {CardShapes} shapes
 * @param {Int32Array} members
 * @param {number} from
 * @param {number} to
 * @param {Float64Array} facing The patch's mean facing.
 * @param {Float64Array} middle The patch's middle.
 * @param {Float64Array} centre The crown's middle.
 * @param {number} size The group card's size.
 * @param {number} scale The scale of the lean.
 * @param {Float64Array} out Takes the plane's facing.
 */
function leanFacing(shapes, members, from, to, facing, middle, centre, size, scale, out) {
	const { facings, middles, sizes } = shapes;
	out.set(facing);
	const a = new Float64Array(3);
	squareTo(facing, a);
	const [fx, fy, fz] = [at(facing, 0), at(facing, 1), at(facing, 2)];
	const [ax, ay, az] = [at(a, 0), at(a, 1), at(a, 2)];
	const b = [fy * az - fz * ay, fz * ax - fx * az, fx * ay - fy * ax];
	let [xx, xy, yy, spread] = [0, 0, 0, 0];
	let [low, high] = [Infinity, -Infinity];
	for (let i = from; i < to; i++) {
		const m = at(members, i);
		const [nx, ny, nz] = [at(facings, m * 3), at(facings, m * 3 + 1), at(facings, m * 3 + 2)];
		const x = nx * ax + ny * ay + nz * az;
		const y = nx * at(b, 0) + ny * at(b, 1) + nz * at(b, 2);
		const tilt = Math.sqrt(x * x + y * y);
		xx += x * x;
		xy += x * y;
		yy += y * y;
		spread += tilt / (to - from);
		// The card's reach along the mean facing: its middle's height, and half its size times the
		// sine of its tilt either way.
		const h = [0, 1, 2].reduce(
			(sum, c) => sum + (at(middles, m * 3 + c) - at(middle, c)) * at(facing, c),
			0,
		);
		const reach = (at(sizes, m) * tilt) / 2;
		if (h - reach < low) low = h - reach;
		if (h + reach > high) high = h + reach;
	}
	const depth = size > 0 ? (high - low) / size : 0;
	const sin = Math.min(1, depth, scale * Math.min(spread, depth));
	if (!(sin > 1e-6)) return;
	// The way of most spread: the eigenvector of the larger eigenvalue of the facings' spread.
	const half = (xx - yy) / 2;
	const largest = (xx + yy) / 2 + Math.sqrt(half * half + xy * xy);
	let [x, y] = xx >= yy ? [largest - yy, xy] : [xy, largest - xx];
	const length = Math.sqrt(x * x + y * y);
	if (!(length > 1e-12)) [x, y] = [1, 0];
	else [x, y] = [x / length, y / length];
	const way = [0, 1, 2].map((c) => x * at(a, c) + y * at(b, /** @type {number} */ (c)));
	const outward = [0, 1, 2].reduce(
		(sum, c) => sum + at(way, c) * (at(middle, c) - at(centre, c)),
		0,
	);
	const cos = Math.sqrt(1 - sin * sin);
	for (let c = 0; c < 3; c++)
		out[c] = cos * at(facing, c) + (outward < 0 ? -sin : sin) * at(way, c);
	normalize(out);
}

/**
 * One level of a card list as group cards, with one card for each patch of its cards.
 *
 * A card for a patch of more than one card faces as its cards face on average, leant as
 * {@link leanFacing} gives it times `leaning`, runs along the texture direction of the card nearest its
 * middle, and is the square root of the patch's mean size, `every`, times their mean width and
 * height, so the patches cover the crown with the same overlap as the full cards. Each corner needs
 * a middle of one of its patch's own cards within reach across the patch's mean facing. A corner
 * that finds none comes in along one side or both, in steps of a fifth, so the level never reaches
 * past the full crown's outline, and its texture coordinates come in with it. The card lies flat at
 * the least height, along the mean facing, of the highest cards that hold up its corners, so it keeps
 * to its patch's layer of the crown. The card draws a group cell of the class that most of its
 * patch's cards take. Its vertices take the patch's mean color and mean normal, and a tangent along
 * the texture's u with the handedness that {@link handedness} gives.
 *
 * A card for a patch of one card lies flat through that card's middle, at its size, and draws its
 * class's own cell, which holds its texture rectangle, when the level has one. Each vertex takes the
 * normal, color and tangent of the card's vertex nearest it, so the card shades as the full card.
 *
 * Every other stream takes the value of the nearest vertex of the patch's cards, which `sources`
 * names.
 *
 * @param {CardList} list
 * @param {CardShapes} shapes
 * @param {Patching} patching
 * @param {readonly CardClass[]} classes
 * @param {CardGroupLayout} layout
 * @param {number} level The level, from 0 for the finest, which names its cells.
 * @param {LevelCells} cells
 * @param {() => number} random
 * @param {number[][]} ratios Takes each card's brightness over its patch's, by its class.
 * @param {number} leaning The scale of the group cards' lean.
 * @returns {GroupLevel}
 */
function groupCardLevel(
	list,
	shapes,
	patching,
	classes,
	layout,
	level,
	cells,
	random,
	ratios,
	leaning,
) {
	const n = shapes.count;
	const placed = /** @type {CardGroupLayout['levels'][number]} */ (layout.levels[level]);
	const { group, patches, starts, members } = patching;
	let cards = 0;
	for (let k = 0; k < patches; k++) if (at(starts, k + 1) > at(starts, k)) cards += 1;
	const grow = Math.sqrt(group);
	const centre = new Float64Array(3);
	for (let k = 0; k < n; k++)
		for (let c = 0; c < 3; c++) centre[c] = at(centre, c) + at(shapes.middles, k * 3 + c) / n;
	const colors = cardColors(list);
	const colorSize = list.color?.size ?? 0;
	const vertices = cards * 4;
	const out = {
		cards,
		positions: new Float32Array(vertices * 3),
		normals: list.normals ? new Float32Array(vertices * 3) : null,
		colors: list.color ? new Float32Array(vertices * colorSize) : null,
		tangents: list.tangents ? new Float32Array(vertices * 4) : null,
		uvs: new Float32Array(vertices * 2),
		sources: new Uint32Array(vertices),
		indices: new Uint32Array(cards * 6),
	};
	const votes = new Int32Array(classes.length);
	const facing = new Float64Array(3);
	const plane = new Float64Array(3);
	const middle = new Float64Array(3);
	const runs = new Float64Array(3);
	const side = new Float64Array(3);
	const normal = new Float64Array(3);
	const tangent = new Float64Array(3);
	const color = new Float64Array(Math.max(1, colorSize));
	const corners = new Float64Array(12);
	const insets = new Float64Array(8);
	const { middles, sizes, widths, heights } = shapes;
	let card = 0;
	for (let patch = 0; patch < patches; patch++) {
		const from = at(starts, patch);
		const to = at(starts, patch + 1);
		const size = to - from;
		if (size === 0) continue;
		const single = size === 1;
		facing.fill(0);
		middle.fill(0);
		let [reach, wide, high] = [0, 0, 0];
		for (let i = from; i < to; i++) {
			const m = at(members, i);
			for (let c = 0; c < 3; c++) {
				facing[c] = at(facing, c) + at(shapes.facings, m * 3 + c);
				middle[c] = at(middle, c) + at(middles, m * 3 + c) / size;
			}
			reach += at(sizes, m) / size;
			wide += at(widths, m) / size;
			high += at(heights, m) / size;
		}
		// The card nearest the patch's middle sets the card's direction and handedness.
		let first = at(members, from);
		let firstDistance = Infinity;
		for (let i = from; i < to; i++) {
			const m = at(members, i);
			const d = distance2(middles, m, middle, 0);
			if (d < firstDistance) {
				firstDistance = d;
				first = m;
			}
		}
		if (!normalize(facing)) facing.set(shapes.facings.subarray(first * 3, first * 3 + 3));
		if (single) plane.set(facing);
		else
			leanFacing(shapes, members, from, to, facing, middle, centre, reach * grow, leaning, plane);
		const runsAlong = [0, 1, 2].map((c) => at(shapes.along, first * 3 + c));
		const dot = runsAlong.reduce((sum, value, c) => sum + value * at(plane, c), 0);
		for (let c = 0; c < 3; c++) runs[c] = at(runsAlong, c) - at(plane, c) * dot;
		if (!normalize(runs)) squareTo(plane, runs);
		side[0] = at(runs, 1) * at(plane, 2) - at(runs, 2) * at(plane, 1);
		side[1] = at(runs, 2) * at(plane, 0) - at(runs, 0) * at(plane, 2);
		side[2] = at(runs, 0) * at(plane, 1) - at(runs, 1) * at(plane, 0);
		let flipped = false;
		if (
			at(side, 0) * at(shapes.across, first * 3) +
				at(side, 1) * at(shapes.across, first * 3 + 1) +
				at(side, 2) * at(shapes.across, first * 3 + 2) <
			0
		) {
			for (let c = 0; c < 3; c++) side[c] = -at(side, c);
			flipped = true;
		}
		const width = single ? wide : wide * grow;
		const height = single ? high : high * grow;
		const reach2 = (SURFACE_REACH * reach) ** 2;
		const [mx, my, mz] = [at(middle, 0), at(middle, 1), at(middle, 2)];
		const [fx, fy, fz] = [at(facing, 0), at(facing, 1), at(facing, 2)];
		/**
		 * The height along the patch's mean facing of the highest of the patch's own cards whose
		 * middle lies within reach of an offset from the card's middle, across that facing, or minus
		 * infinity when none does. The part of the offset along the facing, which the card's lean
		 * gives, counts for nothing.
		 *
		 * @param {number} x
		 * @param {number} y
		 * @param {number} z
		 */
		const support = (x, y, z) => {
			const along = x * fx + y * fy + z * fz;
			const [ox, oy, oz] = [x - along * fx, y - along * fy, z - along * fz];
			let best = -Infinity;
			for (let i = from; i < to; i++) {
				const m = at(members, i);
				const rx = at(middles, m * 3) - mx;
				const ry = at(middles, m * 3 + 1) - my;
				const rz = at(middles, m * 3 + 2) - mz;
				const h = rx * fx + ry * fy + rz * fz;
				if (h <= best) continue;
				const gx = rx - h * fx - ox;
				const gy = ry - h * fy - oy;
				const gz = rz - h * fz - oz;
				if (gx * gx + gy * gy + gz * gz < reach2) best = h;
			}
			return best;
		};
		// A card of its own keeps its corners. A group card's corner comes in along one side, then
		// along both, until one of its patch's cards holds it up, and the card lies flat at the least
		// height that holds up a corner, so it keeps to its patch's layer of the crown.
		let rise = Infinity;
		for (let corner = 0; corner < 4; corner++) {
			const u = (corner === 1 || corner === 2 ? 0.5 : -0.5) * width;
			const v = (corner >= 2 ? 0.5 : -0.5) * height;
			let [iu, iv] = [1, 1];
			if (!single)
				for (const [su, sv] of CORNER_STEPS) {
					[iu, iv] = [su, sv];
					const held = support(
						at(side, 0) * u * su + at(runs, 0) * v * sv,
						at(side, 1) * u * su + at(runs, 1) * v * sv,
						at(side, 2) * u * su + at(runs, 2) * v * sv,
					);
					if (held > -Infinity) {
						if (held < rise) rise = held;
						break;
					}
				}
			insets[corner * 2] = iu;
			insets[corner * 2 + 1] = iv;
			for (let c = 0; c < 3; c++)
				corners[corner * 3 + c] = at(middle, c) + at(side, c) * u * iu + at(runs, c) * v * iv;
		}
		if (!(rise < Infinity)) rise = 0;
		for (let corner = 0; corner < 4; corner++)
			for (let c = 0; c < 3; c++)
				corners[corner * 3 + c] = at(corners, corner * 3 + c) + at(facing, c) * rise;
		// The class that most of the patch's cards take: of equal ones, the middle card's, else the
		// first in the list of classes.
		for (let i = from; i < to; i++) {
			const c = at(shapes.classes, at(members, i));
			votes[c] = at(votes, c) + 1;
		}
		let kind = at(shapes.classes, first);
		for (let i = from; i < to; i++) {
			const c = at(shapes.classes, at(members, i));
			const [mine, best] = [at(votes, c), at(votes, kind)];
			if (mine > best || (mine === best && c < kind && best > at(votes, at(shapes.classes, first))))
				kind = c;
		}
		for (let i = from; i < to; i++) votes[at(shapes.classes, at(members, i))] = 0;
		const own = single ? at(cells.own, kind) : -1;
		const [cell0, cellCount] = /** @type {[number, number]} */ (cells.groups[kind]);
		const cell = own >= 0 ? own : cell0 + Math.min(cellCount - 1, Math.floor(random() * cellCount));
		const cellX = placed.x + (cell % 4) * placed.side;
		const cellY = placed.y + Math.floor(cell / 4) * placed.side;
		// The mean normal and color of the patch's vertices, and the nearest vertex of each corner.
		normal.fill(0);
		color.fill(0);
		let counted = 0;
		const base = card * 4;
		const nearestDistance = [Infinity, Infinity, Infinity, Infinity];
		for (let i = from; i < to; i++) {
			const m = at(members, i);
			for (const vertex of /** @type {CardList['cards'][number]} */ (list.cards[m]).vertices) {
				counted += 1;
				if (list.normals)
					for (let c = 0; c < 3; c++) normal[c] = at(normal, c) + at(list.normals, vertex * 3 + c);
				if (list.color)
					for (let c = 0; c < colorSize; c++)
						color[c] = at(color, c) + at(list.color.values, vertex * colorSize + c);
				for (let corner = 0; corner < 4; corner++) {
					const dx = at(list.positions, vertex * 3) - at(corners, corner * 3);
					const dy = at(list.positions, vertex * 3 + 1) - at(corners, corner * 3 + 1);
					const dz = at(list.positions, vertex * 3 + 2) - at(corners, corner * 3 + 2);
					const d = dx * dx + dy * dy + dz * dz;
					if (d < at(nearestDistance, corner)) {
						nearestDistance[corner] = d;
						out.sources[base + corner] = vertex;
					}
				}
			}
		}
		if (!normalize(normal)) normal.set(facing);
		for (let c = 0; c < colorSize; c++) color[c] = at(color, c) / Math.max(1, counted);
		if (colors && own < 0 && colorSize >= 3) {
			const mean = luminance(color, 0);
			if (mean > 0)
				for (let i = from; i < to; i++) {
					const m = at(members, i);
					ratios[at(shapes.classes, m)]?.push(luminance(colors, m * colorSize) / mean);
				}
		}
		const lean =
			at(side, 0) * at(normal, 0) + at(side, 1) * at(normal, 1) + at(side, 2) * at(normal, 2);
		for (let c = 0; c < 3; c++) tangent[c] = at(side, c) - at(normal, c) * lean;
		if (!normalize(tangent)) tangent.set(side);
		const hand = handedness(list, shapes, members, from, to, normal, tangent, runs);
		for (let corner = 0; corner < 4; corner++) {
			const vertex = base + corner;
			out.positions.set(corners.subarray(corner * 3, corner * 3 + 3), vertex * 3);
			if (single) {
				const from = at(out.sources, vertex);
				if (list.normals)
					out.normals?.set(list.normals.subarray(from * 3, from * 3 + 3), vertex * 3);
				if (list.color)
					out.colors?.set(
						list.color.values.subarray(from * colorSize, (from + 1) * colorSize),
						vertex * colorSize,
					);
				if (list.tangents)
					out.tangents?.set(list.tangents.subarray(from * 4, from * 4 + 4), vertex * 4);
			} else {
				out.normals?.set(normal, vertex * 3);
				out.colors?.set(color.subarray(0, colorSize), vertex * colorSize);
				out.tangents?.set([at(tangent, 0), at(tangent, 1), at(tangent, 2), hand], vertex * 4);
			}
			// A corner that came in reads its cell as far in, so the leaves keep their size.
			const s = 0.5 + (corner === 1 || corner === 2 ? 0.5 : -0.5) * at(insets, corner * 2);
			const t = 0.5 + (corner >= 2 ? 0.5 : -0.5) * at(insets, corner * 2 + 1);
			out.uvs[vertex * 2] = (cellX + s * placed.side) / layout.width;
			out.uvs[vertex * 2 + 1] = (cellY + t * placed.side) / layout.height;
		}
		// The two triangles turn to face as the card does: a texture whose u runs the other way round
		// its v mirrors the corners.
		const order = flipped ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3];
		for (let i = 0; i < 6; i++) out.indices[card * 6 + i] = base + at(order, i);
		card += 1;
	}
	return out;
}

/**
 * The handedness of a group card's tangent. A file's tangents follow a rule: the sign of each
 * tangent's fourth value is the side of the normal and tangent's cross product toward which the
 * texture's v grows, times one sign for the file. The patch's cards that face the group card's way
 * give that sign, by their votes, or all its cards when none does, and the group card's own frame
 * then gives its handedness.
 *
 * @param {CardList} list
 * @param {CardShapes} shapes
 * @param {Int32Array} members
 * @param {number} from
 * @param {number} to
 * @param {Float64Array} normal The group card's normal.
 * @param {Float64Array} tangent The group card's tangent.
 * @param {Float64Array} runs The way in which the group card's texture v grows.
 */
function handedness(list, shapes, members, from, to, normal, tangent, runs) {
	const { normals, tangents } = list;
	if (!normals || !tangents) return 1;
	/**
	 * The sign of the side of the cross product of a normal and a tangent toward a direction.
	 *
	 * @param {ArrayLike<number>} n
	 * @param {number} a
	 * @param {ArrayLike<number>} t
	 * @param {number} b
	 * @param {ArrayLike<number>} d
	 * @param {number} e
	 */
	const side = (n, a, t, b, d, e) => {
		const [nx, ny, nz] = [at(n, a), at(n, a + 1), at(n, a + 2)];
		const [tx, ty, tz] = [at(t, b), at(t, b + 1), at(t, b + 2)];
		const value =
			(ny * tz - nz * ty) * at(d, e) +
			(nz * tx - nx * tz) * at(d, e + 1) +
			(nx * ty - ny * tx) * at(d, e + 2);
		return value < 0 ? -1 : 1;
	};
	let [agree, all] = [0, 0];
	for (let i = from; i < to; i++) {
		const m = at(members, i);
		const vertex = at(/** @type {CardList['cards'][number]} */ (list.cards[m]).vertices, 0);
		const rule =
			(at(tangents, vertex * 4 + 3) < 0 ? -1 : 1) *
			side(normals, vertex * 3, tangents, vertex * 4, shapes.along, m * 3);
		all += rule;
		const facing =
			at(shapes.facings, m * 3) * at(normal, 0) +
			at(shapes.facings, m * 3 + 1) * at(normal, 1) +
			at(shapes.facings, m * 3 + 2) * at(normal, 2);
		if (facing > 0) agree += rule;
	}
	const rule = agree !== 0 ? Math.sign(agree) : all < 0 ? -1 : 1;
	return rule * side(normal, 0, tangent, 0, runs, 0);
}

/**
 * Texels as floats, four values each, with rows from the top.
 *
 * @typedef {{ width: number, height: number, data: Float32Array }} Texels
 */

/**
 * A class's texture rectangle in every map, as `chains`: for each map, the rectangle at the base
 * color's texels and each smaller copy down to one texel. Each value is the map's own times the
 * color's coverage, so that filtering and laying over weigh each texel by its coverage: the color
 * in linear light, a normal map's vector from -1 to 1, and any other value from 0 to 1. `share` is
 * the share of the rectangle's texels whose coverage reaches the cutoff.
 *
 * @typedef {object} ClassSource
 * @property {Texels[][]} chains
 * @property {number} share
 */

/**
 * The values of a map at a place in its texture, from 0 to 1, by bilinear filtering with its wrap
 * modes. The colors of an sRGB map come out in linear light.
 *
 * @param {CardMap} map
 * @param {number} u
 * @param {number} v
 * @param {Float64Array} out
 */
function sampleMap(map, u, v, out) {
	const { width: w, height: h, data } = map;
	const x = u * w - 0.5;
	const y = v * h - 0.5;
	const x0 = Math.floor(x);
	const y0 = Math.floor(y);
	const fx = x - x0;
	const fy = y - y0;
	const wrapS = map.wrapS ?? 0;
	const wrapT = map.wrapT ?? 0;
	const xa = wrapped(x0, w, wrapS);
	const xb = wrapped(x0 + 1, w, wrapS);
	const ya = wrapped(y0, h, wrapT) * w;
	const yb = wrapped(y0 + 1, h, wrapT) * w;
	const srgb = map.kind === 'color';
	/** @param {number} i @param {number} c */
	const value = (i, c) =>
		srgb && c < 3 ? at(LINEAR, at(data, i * 4 + c)) : at(data, i * 4 + c) / 255;
	for (let c = 0; c < 4; c++) {
		const top = value(ya + xa, c) * (1 - fx) + value(ya + xb, c) * fx;
		const bottom = value(yb + xa, c) * (1 - fx) + value(yb + xb, c) * fx;
		out[c] = top * (1 - fy) + bottom * fy;
	}
}

/**
 * Texels at half the width and height, each the mean of the four below it, or of those that a
 * side of one texel leaves.
 *
 * @param {Texels} texels
 * @returns {Texels}
 */
function halfTexels({ width, height, data }) {
	const w = Math.max(1, width >> 1);
	const h = Math.max(1, height >> 1);
	const out = new Float32Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		const ya = Math.min(height - 1, y * 2) * width;
		const yb = Math.min(height - 1, y * 2 + 1) * width;
		for (let x = 0; x < w; x++) {
			const xa = Math.min(width - 1, x * 2);
			const xb = Math.min(width - 1, x * 2 + 1);
			for (let c = 0; c < 4; c++)
				out[(y * w + x) * 4 + c] =
					(at(data, (ya + xa) * 4 + c) +
						at(data, (ya + xb) * 4 + c) +
						at(data, (yb + xa) * 4 + c) +
						at(data, (yb + xb) * 4 + c)) /
					4;
		}
	}
	return { width: w, height: h, data: out };
}

/**
 * The values of texels at a place in them, by bilinear filtering, with their edges held beyond
 * them.
 *
 * @param {Texels} texels
 * @param {number} u
 * @param {number} v
 * @param {Float64Array} out
 */
function sampleTexels({ width: w, height: h, data }, u, v, out) {
	const x = u * w - 0.5;
	const y = v * h - 0.5;
	const x0 = Math.floor(x);
	const y0 = Math.floor(y);
	const fx = x - x0;
	const fy = y - y0;
	const xa = x0 < 0 ? 0 : x0 >= w ? w - 1 : x0;
	const xb = x0 + 1 >= w ? w - 1 : x0 + 1 < 0 ? 0 : x0 + 1;
	const ya = (y0 < 0 ? 0 : y0 >= h ? h - 1 : y0) * w;
	const yb = (y0 + 1 >= h ? h - 1 : y0 + 1 < 0 ? 0 : y0 + 1) * w;
	const [a, b, c0, d] = [(ya + xa) * 4, (ya + xb) * 4, (yb + xa) * 4, (yb + xb) * 4];
	// Plain reads of the one kind of array keep the painter's hottest loop fast.
	for (let c = 0; c < 4; c++) {
		const top =
			/** @type {number} */ (data[a + c]) * (1 - fx) + /** @type {number} */ (data[b + c]) * fx;
		const bottom =
			/** @type {number} */ (data[c0 + c]) * (1 - fx) + /** @type {number} */ (data[d + c]) * fx;
		out[c] = top * (1 - fy) + bottom * fy;
	}
}

/**
 * A class's texture rectangle in every map, as {@link ClassSource} gives it. The first map is the
 * base color, whose texels the rectangle names; the others take their values at the same places in
 * their own textures. The rectangle's first copy takes one texel for each block of `2 ** halvings`
 * texels on a side, the mean of up to {@link SOURCE_SAMPLES} texels along each side of the block, so
 * a large rectangle costs no more than the cells need.
 *
 * @param {number[]} texels The rectangle in the base color texture.
 * @param {readonly CardMap[]} maps
 * @param {number} cutoff The coverage from which a texel counts as covered.
 * @param {number} halvings
 * @returns {ClassSource}
 */
function classSource(texels, maps, cutoff, halvings) {
	const color = /** @type {CardMap} */ (maps[0]);
	const [x0, y0, x1, y1] = /** @type {[number, number, number, number]} */ (texels);
	const width = x1 - x0;
	const height = y1 - y0;
	const block = 2 ** halvings;
	const stride = Math.max(1, block / SOURCE_SAMPLES);
	const w = Math.ceil(width / block);
	const h = Math.ceil(height / block);
	const firsts = maps.map(() => new Float32Array(w * h * 4));
	const counts = new Float32Array(w * h);
	const sample = new Float64Array(4);
	let [covered, sampled] = [0, 0];
	for (let y = Math.floor(stride / 2); y < height; y += stride)
		for (let x = Math.floor(stride / 2); x < width; x += stride) {
			const sx = wrapped(x0 + x, color.width, color.wrapS ?? 0);
			const sy = wrapped(y0 + y, color.height, color.wrapT ?? 0);
			const from = (sy * color.width + sx) * 4;
			const coverage = at(color.data, from + 3) / 255;
			sampled += 1;
			if (coverage >= cutoff) covered += 1;
			const target = Math.floor(y / block) * w + Math.floor(x / block);
			counts[target] = at(counts, target) + 1;
			const to = target * 4;
			const own = /** @type {Float32Array} */ (firsts[0]);
			for (let c = 0; c < 3; c++)
				own[to + c] = at(own, to + c) + at(LINEAR, at(color.data, from + c)) * coverage;
			own[to + 3] = at(own, to + 3) + coverage;
			const u = (x0 + x + 0.5) / color.width;
			const v = (y0 + y + 0.5) / color.height;
			for (let m = 1; m < maps.length; m++) {
				const map = /** @type {CardMap} */ (maps[m]);
				const values = /** @type {Float32Array} */ (firsts[m]);
				sampleMap(map, u, v, sample);
				for (let c = 0; c < 4; c++) {
					const value = map.kind === 'normal' && c < 3 ? at(sample, c) * 2 - 1 : at(sample, c);
					values[to + c] = at(values, to + c) + value * coverage;
				}
			}
		}
	for (const data of firsts)
		for (let i = 0; i < w * h; i++) {
			const count = at(counts, i);
			if (count > 1) for (let c = 0; c < 4; c++) data[i * 4 + c] = at(data, i * 4 + c) / count;
		}
	const chains = firsts.map((data) => {
		/** @type {Texels[]} */
		const chain = [{ width: w, height: h, data }];
		for (let last = /** @type {Texels} */ (chain[0]); last.width > 1 || last.height > 1; ) {
			last = halfTexels(last);
			chain.push(last);
		}
		return chain;
	});
	return { chains, share: sampled > 0 ? covered / sampled : 0 };
}

/**
 * The texels of a rectangle's copy and each smaller copy down to one texel.
 *
 * @param {number} width
 * @param {number} height
 */
function chainTexels(width, height) {
	let [w, h, sum] = [width, height, width * height];
	while (w > 1 || h > 1) {
		w = Math.max(1, w >> 1);
		h = Math.max(1, h >> 1);
		sum += w * h;
	}
	return sum;
}

/**
 * The halvings of each class's rectangle in its copies, and the texels that the copies hold over
 * every map. A copy keeps no more texels on a side than the largest cell paints, at twice its side,
 * and every copy halves again while they hold more than {@link CARD_GROUP_SOURCE_TEXELS}.
 *
 * @param {readonly CardClass[]} classes
 * @param {number} maps
 * @param {number} largest The largest cell's side.
 */
function sourceHalvings(classes, maps, largest) {
	let limit = largest * 2;
	for (;;) {
		const halvings = classes.map(({ texels }) => {
			const side = Math.max(at(texels, 2) - at(texels, 0), at(texels, 3) - at(texels, 1));
			let k = 0;
			while (side > limit * 2 ** k) k += 1;
			return k;
		});
		const texels = classes.reduce((sum, { texels: t }, c) => {
			const block = 2 ** at(halvings, c);
			const w = Math.ceil((at(t, 2) - at(t, 0)) / block);
			const h = Math.ceil((at(t, 3) - at(t, 1)) / block);
			return sum + chainTexels(w, h) * maps;
		}, 0);
		if (texels <= CARD_GROUP_SOURCE_TEXELS || limit <= 1) return { halvings, texels };
		limit /= 2;
	}
}

/**
 * For each texel that `filled` leaves out, the nearest filled texel along the grid, found by a walk
 * out from every filled texel at once; a filled texel names itself, and -1 marks a texel with no
 * filled texel at all.
 *
 * @param {Uint8Array} filled
 * @param {number} width
 * @param {number} height
 * @returns {Int32Array}
 */
function nearestFilled(filled, width, height) {
	const count = width * height;
	const source = new Int32Array(count).fill(-1);
	const queue = new Int32Array(count);
	let tail = 0;
	for (let i = 0; i < count; i++)
		if (filled[i]) {
			source[i] = i;
			queue[tail++] = i;
		}
	for (let head = 0; head < tail; head++) {
		const i = at(queue, head);
		const x = i % width;
		const from = at(source, i);
		const step = (/** @type {number} */ j) => {
			if (at(source, j) >= 0) return;
			source[j] = from;
			queue[tail++] = j;
		};
		if (x > 0) step(i - 1);
		if (x < width - 1) step(i + 1);
		if (i >= width) step(i - width);
		if (i < count - width) step(i + width);
	}
	return source;
}

/**
 * The textures of a group of card lists' levels, painted one level at a time, so that a level can
 * paint again with more or less coverage. Each level has sixteen cells.
 *
 * A group cell holds copies of the lists' texture rectangles, laid one over another. Each copy is
 * the inverse of the square root of `every` of the cell's side, times a size that the class's own
 * cards take, so a leaf keeps its size on the level's larger card. It turns by an angle of the normal
 * spread of about thirty degrees, takes the brightness over its patch of a card of its class, and
 * takes the next place of the plastic sequence, so the copies spread evenly. The copies lie one over
 * another until the texels that they cover past the cutoff make up the share that their rectangles
 * cover, times the level's coverage scale. A cell of a class copies that class's rectangle alone;
 * with more than {@link CARD_GROUP_CLASSES} classes, every cell mixes them by their cards. A class's
 * own cell holds its rectangle once, stretched to the cell.
 *
 * A cell draws at twice its side and halves. Colors lay over in linear light, and every map lays
 * over by the color's coverage, so the same copy lies on top in each. A tangent-space normal map
 * turns each copy's x and y with the copy. Texels that no copy covers take the values of the nearest
 * covered texel of their cell, so the mip levels keep no dark fringe.
 *
 * @typedef {object} CardPainter
 * @property {Uint8Array[]} images The textures' texels, one for each map, as painted so far.
 * @property {number} sourceTexels The texels of the copies of the texture rectangles that the
 *   painter holds, over every map.
 * @property {(level: number, every: number, cells: LevelCells, ratios: readonly (readonly number[])[], factor: number) => void} paint
 *   Paints a level's cells: `ratios` holds, for each class, the brightness of cards over their
 *   patch's, which the copies take, and `factor` scales the group cells' coverage.
 * @property {() => CardImage[]} finish Fills the texels that no cell wrote, and gives the textures.
 */

/**
 * A painter of the textures of a group of card lists' levels.
 *
 * @param {CardGroupLayout} layout
 * @param {readonly CardClass[]} classes
 * @param {readonly CardMap[]} maps The base color first, then the other textures that the material
 *   reads with the first texture coordinates.
 * @param {number} cutoff The coverage from which a texel counts as covered, as the material's alpha
 *   cutoff over its base color's alpha.
 * @param {number} seed The seed of the copies' places, sizes and turns.
 * @returns {CardPainter}
 */
function cardPainter(layout, classes, maps, cutoff, seed) {
	const { width, height } = layout;
	const images = maps.map(() => new Uint8Array(width * height * 4));
	const written = new Uint8Array(width * height);
	const { halvings, texels: sourceTexels } = sourceHalvings(
		classes,
		maps.length,
		layout.levels[0]?.side ?? CARD_GROUP_MIN_CELL,
	);
	const sources = classes.map(({ texels }, c) =>
		classSource(texels, maps, cutoff, at(halvings, c)),
	);
	const cards = classes.reduce((sum, c) => sum + c.cards, 0);
	const meanAspect = classes.reduce((sum, c) => sum + c.aspect * c.cards, 0) / Math.max(1, cards);
	const meanShare =
		sources.reduce((sum, s, k) => sum + s.share * /** @type {CardClass} */ (classes[k]).cards, 0) /
		Math.max(1, cards);
	const sample = new Float64Array(4);
	const other = new Float64Array(4);

	/**
	 * Draws a class's texture rectangle once over a whole cell.
	 *
	 * @param {Float32Array[]} buffers
	 * @param {number} twice
	 * @param {ClassSource} source
	 */
	const drawOwn = (buffers, twice, source) => {
		const colorChain = /** @type {Texels[]} */ (source.chains[0]);
		let step = 0;
		while (
			step + 1 < colorChain.length &&
			Math.min(
				/** @type {Texels} */ (colorChain[step + 1]).width,
				/** @type {Texels} */ (colorChain[step + 1]).height,
			) >= twice
		)
			step += 1;
		for (let py = 0; py < twice; py++)
			for (let px = 0; px < twice; px++) {
				const i = (py * twice + px) * 4;
				for (let m = 0; m < maps.length; m++) {
					sampleTexels(
						/** @type {Texels} */ (source.chains[m]?.[step]),
						(px + 0.5) / twice,
						(py + 0.5) / twice,
						sample,
					);
					/** @type {Float32Array} */ (buffers[m]).set(sample, i);
				}
			}
	};

	/**
	 * Lays copies of the classes' texture rectangles over a cell until they cover `wanted` texels.
	 *
	 * @param {Float32Array[]} buffers
	 * @param {number} twice
	 * @param {number} kind The cell's class, or -1 to mix every class.
	 * @param {number} every
	 * @param {readonly (readonly number[])[]} ratios
	 * @param {number} factor
	 * @param {() => number} random
	 */
	const drawGroup = (buffers, twice, kind, every, ratios, factor, random) => {
		const color = /** @type {Float32Array} */ (buffers[0]);
		const aspectCell = kind >= 0 ? /** @type {CardClass} */ (classes[kind]).aspect : meanAspect;
		const share = kind >= 0 ? /** @type {ClassSource} */ (sources[kind]).share : meanShare;
		const wanted = Math.min(share + (1 - share) * FILL_MOST, share * factor) * twice * twice;
		const shift = [random(), random()];
		const most = Math.ceil((64 + 16 * every) * Math.max(1, factor));
		let covered = 0;
		let mark = 0;
		for (let n = 0; n < most && covered < wanted; n++) {
			if (n > 0 && n % STALL_COPIES === 0) {
				if (covered - mark < STALL_GAIN * twice * twice) break;
				mark = covered;
			}
			let c = kind;
			if (c < 0) {
				let pick = random() * cards;
				c = 0;
				while (c < classes.length - 1 && pick >= /** @type {CardClass} */ (classes[c]).cards)
					pick -= /** @type {CardClass} */ (classes[c++]).cards;
			}
			const found = /** @type {CardClass} */ (classes[c]);
			const source = /** @type {ClassSource} */ (sources[c]);
			const scale = found.sizes[Math.floor(random() * found.sizes.length)] ?? 1;
			const size = (twice * scale) / Math.sqrt(every);
			const [cos, sin] = turnOf(TURN_SPREAD * normalNumber(random));
			const brightnesses = ratios[c] ?? [];
			const bright =
				brightnesses.length > 0 ? at(brightnesses, Math.floor(random() * brightnesses.length)) : 1;
			const aspect = found.aspect;
			const tall = size * aspect;
			const reachX = (Math.abs(cos) * size + Math.abs(sin) * tall) / 2;
			const reachY = (Math.abs(sin) * size + Math.abs(cos) * tall) / 2 / aspectCell;
			// A copy's middle keeps its reach from the cell's edge, so the copy stays whole, up to a
			// share of the cell, which leaves its middles room to spread.
			const insetX = Math.min(twice * COPY_ROOM, reachX);
			const insetY = Math.min(twice * COPY_ROOM, reachY);
			const fx = (at(shift, 0) + n * at(PLASTIC, 0)) % 1;
			const fy = (at(shift, 1) + n * at(PLASTIC, 1)) % 1;
			const cx = insetX + fx * (twice - 2 * insetX);
			const cy = insetY + fy * (twice - 2 * insetY);
			// The smallest copy of the rectangle with at least a texel for each texel of the cell.
			const chains = source.chains;
			const colorChain = /** @type {Texels[]} */ (chains[0]);
			let step = 0;
			while (
				step + 1 < colorChain.length &&
				/** @type {Texels} */ (colorChain[step + 1]).width >= size
			)
				step += 1;
			const x0 = Math.max(0, Math.floor(cx - reachX));
			const x1 = Math.min(twice, Math.ceil(cx + reachX) + 1);
			const y0 = Math.max(0, Math.floor(cy - reachY));
			const y1 = Math.min(twice, Math.ceil(cy + reachY) + 1);
			const texels = /** @type {Texels} */ (colorChain[step]);
			for (let py = y0; py < y1; py++) {
				const dy = (py + 0.5 - cy) * aspectCell;
				for (let px = x0; px < x1; px++) {
					const dx = px + 0.5 - cx;
					const su = (cos * dx + sin * dy) / size + 0.5;
					const sv = (cos * dy - sin * dx) / tall + 0.5;
					if (su < 0 || su > 1 || sv < 0 || sv > 1) continue;
					sampleTexels(texels, su, sv, sample);
					const alpha = at(sample, 3);
					if (!(alpha > 0)) continue;
					const i = (py * twice + px) * 4;
					const keep = 1 - alpha;
					const before = at(color, i + 3);
					for (let k = 0; k < 3; k++)
						color[i + k] = at(sample, k) * bright + at(color, i + k) * keep;
					color[i + 3] = alpha + before * keep;
					if (before < cutoff && at(color, i + 3) >= cutoff) covered += 1;
					for (let m = 1; m < maps.length; m++) {
						const values = /** @type {Float32Array} */ (buffers[m]);
						sampleTexels(/** @type {Texels} */ (chains[m]?.[step]), su, sv, other);
						if (/** @type {CardMap} */ (maps[m]).kind === 'normal') {
							// A copy turns the texture's directions by its angle, and a normal map's y points
							// up the picture, against v.
							const [x, y] = [at(other, 0), at(other, 1)];
							other[0] = cos * x + sin * y;
							other[1] = cos * y - sin * x;
						}
						for (let k = 0; k < 4; k++) values[i + k] = at(other, k) + at(values, i + k) * keep;
					}
				}
			}
		}
	};

	return {
		images,
		sourceTexels,
		paint(level, every, cells, ratios, factor) {
			const placed = /** @type {CardGroupLayout['levels'][number]} */ (layout.levels[level]);
			const side = placed.side;
			const twice = side * 2;
			const buffers = maps.map(() => new Float32Array(twice * twice * 4));
			for (let cell = 0; cell < CARD_GROUP_CELLS; cell++) {
				const role = cellClass(cells, cell);
				if (!role) continue;
				for (const buffer of buffers) buffer.fill(0);
				if (role.own) drawOwn(buffers, twice, /** @type {ClassSource} */ (sources[role.kind]));
				else
					drawGroup(
						buffers,
						twice,
						role.kind,
						every,
						ratios,
						factor,
						randomStream(mixedSeed(seed, level, cell)),
					);
				const halves = buffers.map(
					(data) => halfTexels({ width: twice, height: twice, data }).data,
				);
				const cellX = placed.x + (cell % 4) * side;
				const cellY = placed.y + Math.floor(cell / 4) * side;
				clearCell(images, written, side, cellX, cellY, width);
				writeCell(images, maps, halves, side, cellX, cellY, width, written);
			}
		},
		finish() {
			fillUnwritten(images, maps, written, width, height);
			return images.map((data) => ({ width, height, data }));
		},
	};
}

/**
 * Clears a cell's texels in every texture, so that it can paint again.
 *
 * @param {Uint8Array[]} images
 * @param {Uint8Array} written
 * @param {number} side
 * @param {number} cellX
 * @param {number} cellY
 * @param {number} width The textures' width.
 */
function clearCell(images, written, side, cellX, cellY, width) {
	for (let y = cellY; y < cellY + side; y++) {
		const from = y * width + cellX;
		written.fill(0, from, from + side);
		for (const image of images) image.fill(0, from * 4, (from + side) * 4);
	}
}

/**
 * Writes a painted cell into the textures as bytes. The values come out of the color's coverage,
 * and texels with almost none take the values of the nearest covered texel of the cell. The
 * color's coverage stays as painted.
 *
 * @param {Uint8Array[]} images
 * @param {readonly CardMap[]} maps
 * @param {Float32Array[]} halves The cell's values in each map, times the color's coverage.
 * @param {number} side
 * @param {number} cellX
 * @param {number} cellY
 * @param {number} width The textures' width.
 * @param {Uint8Array} written Marks the textures' texels that a cell wrote.
 */
function writeCell(images, maps, halves, side, cellX, cellY, width, written) {
	const color = /** @type {Float32Array} */ (halves[0]);
	const filled = new Uint8Array(side * side);
	for (let i = 0; i < side * side; i++) filled[i] = at(color, i * 4 + 3) >= EMPTY ? 1 : 0;
	const source = nearestFilled(filled, side, side);
	const vector = new Float64Array(3);
	for (let y = 0; y < side; y++)
		for (let x = 0; x < side; x++) {
			const i = y * side + x;
			const from = at(source, i);
			if (from < 0) continue;
			const coverage = at(color, from * 4 + 3);
			const to = ((cellY + y) * width + cellX + x) * 4;
			written[(cellY + y) * width + cellX + x] = 1;
			for (let m = 0; m < maps.length; m++) {
				const values = /** @type {Float32Array} */ (halves[m]);
				const image = /** @type {Uint8Array} */ (images[m]);
				const kind = /** @type {CardMap} */ (maps[m]).kind;
				if (m === 0) {
					for (let k = 0; k < 3; k++) image[to + k] = storedOf(at(values, from * 4 + k) / coverage);
					image[to + 3] = byteOf(at(color, i * 4 + 3));
				} else if (kind === 'normal') {
					for (let k = 0; k < 3; k++) vector[k] = at(values, from * 4 + k) / coverage;
					if (!normalize(vector)) vector.set([0, 0, 1]);
					for (let k = 0; k < 3; k++) image[to + k] = byteOf(at(vector, k) * 0.5 + 0.5);
					image[to + 3] = byteOf(at(values, from * 4 + 3) / coverage);
				} else
					for (let k = 0; k < 4; k++) {
						const value = at(values, from * 4 + k) / coverage;
						image[to + k] = kind === 'color' && k < 3 ? storedOf(value) : byteOf(value);
					}
			}
		}
}

/**
 * Gives the texels that no cell wrote the values of the nearest written texel, with no coverage in
 * the base color, so the textures' mip levels keep no dark fringe where cells meet empty space.
 *
 * @param {Uint8Array[]} images
 * @param {readonly CardMap[]} maps
 * @param {Uint8Array} written
 * @param {number} width
 * @param {number} height
 */
function fillUnwritten(images, maps, written, width, height) {
	const source = nearestFilled(written, width, height);
	for (let i = 0; i < width * height; i++) {
		const from = at(source, i);
		if (written[i] || from < 0) continue;
		for (let m = 0; m < maps.length; m++) {
			const image = /** @type {Uint8Array} */ (images[m]);
			image.copyWithin(i * 4, from * 4, from * 4 + 4);
			if (m === 0) image[i * 4 + 3] = 0;
		}
	}
}

/**
 * The mean of a cover over every view.
 *
 * @param {Cover} cover
 */
const mean = ({ side, above }) => (side + above) / 2;

/**
 * A cover's shares of the full lists' cover from the side and from above. A view from which the full
 * lists cover nothing gives a share of one when the cover is none there too.
 *
 * @param {Cover} cover
 * @param {Cover} full
 * @returns {Cover}
 */
function sharesOf(cover, full) {
	/** @param {number} own @param {number} whole */
	const share = (own, whole) => (whole > 0 ? own / whole : own > 0 ? Infinity : 1);
	return { side: share(cover.side, full.side), above: share(cover.above, full.above) };
}

/**
 * Why a level's cover misses the full lists' by more than {@link CARD_GROUP_COVER_TOLERANCE} of
 * theirs from the side or from above, or null when it holds within. A bound on the level's cover
 * misses only when it falls short. A cover at a distance misses only when it falls short by more
 * than {@link CARD_GROUP_DISTANT_TOLERANCE}, of a full cover measured at the same distance.
 *
 * @param {number} every
 * @param {Cover} cover
 * @param {Cover} full
 * @param {object} [options]
 * @param {boolean} [options.bound] Whether the cover is the most that the level can reach.
 * @param {number} [options.times] The cover's distance, as times the level's switch distance, or 0
 *   for its own area.
 * @returns {string | null}
 */
function coverMiss(every, cover, full, { bound = false, times = 0 } = {}) {
	const { side, above } = sharesOf(cover, full);
	const short = bound || times > 0;
	const tolerance = times > 0 ? CARD_GROUP_DISTANT_TOLERANCE : CARD_GROUP_COVER_TOLERANCE;
	const [low, high] = [1 - tolerance, 1 + tolerance];
	const within = (/** @type {number} */ share) => share >= low && (short || share <= high);
	if (within(side) && within(above)) return null;
	const percent = (/** @type {number} */ share) => `${(share * 100).toFixed(1)}%`;
	const where = times > 0 ? ` at ${Number(times.toFixed(2))} times its switch distance` : '';
	const whole = times > 0 ? "the full cards' cover there" : "the full cards' area";
	const range = short
		? `under ${Math.round(low * 100)}%`
		: `outside ${Math.round(low * 100)}% to ${Math.round(high * 100)}%`;
	return (
		`the level of one card for every ${every}${where} covers ${bound ? 'at most ' : ''}` +
		`${percent(side)} of ${whole} from the side and ${percent(above)} from above, ` +
		range
	);
}

/**
 * The ball that the cover measure draws a card list in: the middle of the list's bounds, and a
 * radius that holds every vertex of the list with room for its levels.
 *
 * @typedef {object} CoverFrame
 * @property {number} x
 * @property {number} y
 * @property {number} z
 * @property {number} radius
 */

/**
 * The ball round a card list, {@link FRAME_ROOM} times as wide as its vertices reach.
 *
 * @param {Float32Array} positions
 * @returns {CoverFrame}
 */
function coverFrame(positions) {
	const low = [Infinity, Infinity, Infinity];
	const high = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < positions.length; i += 3)
		for (let c = 0; c < 3; c++) {
			const value = at(positions, i + c);
			if (value < at(low, c)) low[c] = value;
			if (value > at(high, c)) high[c] = value;
		}
	const [x, y, z] = /** @type {[number, number, number]} */ (
		[0, 1, 2].map((c) => (at(low, c) + at(high, c)) / 2)
	);
	let reach = 0;
	for (let i = 0; i < positions.length; i += 3) {
		const dx = at(positions, i) - x;
		const dy = at(positions, i + 1) - y;
		const dz = at(positions, i + 2) - z;
		const d = dx * dx + dy * dy + dz * dz;
		if (d > reach) reach = d;
	}
	return { x, y, z, radius: Math.sqrt(reach) * FRAME_ROOM || 1 };
}

/**
 * Whether a texture covers a place in it: whether the alpha there reaches the cutoff. A test that
 * reads mip levels takes the change of the texture coordinates across a pixel and down a row too.
 *
 * @callback Covers
 * @param {number} u
 * @param {number} v
 * @param {number} [dudx]
 * @param {number} [dvdx]
 * @param {number} [dudy]
 * @param {number} [dvdy]
 * @returns {boolean}
 */

/**
 * The place test of a card's whole area, which covers everywhere.
 *
 * @type {Covers}
 */
const WHOLE = () => true;

/**
 * The place test of 8-bit RGBA texels at the nearest texel, with their wrap modes: repeat by
 * default.
 *
 * @param {{ width: number, height: number, data: Uint8Array, wrapS?: number, wrapT?: number }} image
 * @param {number} cutoff
 * @returns {Covers}
 */
function coversOf({ width, height, data, wrapS = 0, wrapT = 0 }, cutoff) {
	const least = cutoff * 255;
	return (u, v) => {
		const x = wrapped(Math.floor(u * width), width, wrapS);
		const y = wrapped(Math.floor(v * height), height, wrapT);
		return at(data, (y * width + x) * 4 + 3) >= least;
	};
}

/**
 * A level of alpha as floats from 0 to 1, with rows from the top.
 *
 * @typedef {{ width: number, height: number, alpha: Float32Array }} AlphaLevel
 */

/**
 * Where the samples of {@link cardCoverMips} lie along a texel's side, for a bilinear filter: for
 * each, the texel before it, as an offset from the texel's own, and its weight on the texel after.
 */
const COVER_TAPS = Array.from({ length: COVER_SAMPLES }, (_, i) => {
	const place = (i + 0.5) / COVER_SAMPLES - 0.5;
	const before = Math.floor(place);
	return { before, weight: place - before };
});

/**
 * The value that would stand at place `n` if the values were sorted from the least, found by
 * Hoare's selection, which moves the values within the array.
 *
 * @param {Float32Array} values
 * @param {number} n
 */
function nthLeast(values, n) {
	let low = 0;
	let high = values.length - 1;
	while (low < high) {
		const pivot = at(values, (low + high) >> 1);
		let i = low;
		let j = high;
		while (i <= j) {
			while (at(values, i) < pivot) i += 1;
			while (at(values, j) > pivot) j -= 1;
			if (i <= j) {
				const swap = at(values, i);
				values[i] = at(values, j);
				values[j] = swap;
				i += 1;
				j -= 1;
			}
		}
		if (n <= j) high = j;
		else if (n >= i) low = i;
		else break;
	}
	return at(values, n);
}

/**
 * The alpha of a mip level with each block's cut-out cover kept: within each block of
 * {@link COVER_BLOCK} texels on a side, the alpha is scaled so that the share of the block where its
 * bilinear filtered alpha reaches the cutoff matches `share`'s mean there, the share of the top
 * level's texels that reach it. The block's samples find the scale directly: the cover's share of
 * them, counted from the highest, names the least sample that passes, and the scale puts the cutoff
 * halfway between it and the highest sample that fails. A lossy encode then moves as few samples
 * across the cutoff as it can. A block whose samples already pass and fail as its cover asks, with
 * room on both sides, keeps its alpha.
 *
 * @param {AlphaLevel} level The level's alpha as a box filter gives it.
 * @param {Float32Array} share For each texel, the share of the top level's texels under it that
 *   reach the cutoff.
 * @param {number} cutoff
 * @param {number} wrapS
 * @param {number} wrapT
 * @returns {Float32Array}
 */
function keptAlpha({ width: w, height: h, alpha }, share, cutoff, wrapS, wrapT) {
	const out = new Float32Array(w * h);
	const bw = Math.min(COVER_BLOCK, w);
	const bh = Math.min(COVER_BLOCK, h);
	const across = bw * COVER_SAMPLES;
	const count = across * bh * COVER_SAMPLES;
	const samples = new Float32Array(count);
	// The block's texels and a ring of one round them, wrapped, and the ring's rows filtered across.
	const columns = new Int32Array(bw + 2);
	const rows = new Int32Array(bh + 2);
	const filtered = new Float32Array((bh + 2) * across);
	for (let by = 0; by < h; by += bh)
		for (let bx = 0; bx < w; bx += bw) {
			for (let i = 0; i < bw + 2; i++) columns[i] = wrapped(bx + i - 1, w, wrapS);
			for (let j = 0; j < bh + 2; j++) rows[j] = wrapped(by + j - 1, h, wrapT) * w;
			let target = 0;
			for (let y = by; y < by + bh; y++)
				for (let x = bx; x < bx + bw; x++) target += at(share, y * w + x);
			const k = Math.floor((target / (bw * bh)) * count + 0.5);
			let least = 1;
			let most = 0;
			for (let j = 0; j < bh + 2; j++)
				for (let i = 0; i < bw + 2; i++) {
					const a = at(alpha, at(rows, j) + at(columns, i));
					if (a < least) least = a;
					if (a > most) most = a;
				}
			let scale = 1;
			// Every sample lies between the ring's least and most alpha.
			if (
				!(
					(k === 0 && most <= cutoff - COVER_MARGIN) ||
					(k === count && least >= cutoff + COVER_MARGIN)
				)
			) {
				for (let j = 0; j < bh + 2; j++) {
					const row = at(rows, j);
					for (let x = 0; x < bw; x++)
						for (let i = 0; i < COVER_SAMPLES; i++) {
							const { before, weight } = /** @type {(typeof COVER_TAPS)[number]} */ (COVER_TAPS[i]);
							const c = x + 1 + before;
							filtered[j * across + x * COVER_SAMPLES + i] =
								at(alpha, row + at(columns, c)) * (1 - weight) +
								at(alpha, row + at(columns, c + 1)) * weight;
						}
				}
				let s = 0;
				for (let y = 0; y < bh; y++)
					for (let j = 0; j < COVER_SAMPLES; j++) {
						const { before, weight } = /** @type {(typeof COVER_TAPS)[number]} */ (COVER_TAPS[j]);
						const top = (y + 1 + before) * across;
						for (let c = 0; c < across; c++)
							samples[s++] =
								at(filtered, top + c) * (1 - weight) + at(filtered, top + across + c) * weight;
					}
				// The least sample that passes, or past any alpha when none does, and the highest
				// that fails, or below any alpha when none does.
				let pass = 2;
				let fail = -1;
				if (k === 0) {
					for (let i = 0; i < count; i++) if (at(samples, i) > fail) fail = at(samples, i);
				} else {
					const pick = nthLeast(samples, count - k);
					// Samples equal to the pick pass or fail with it, so they pass only when that count
					// lies nearer the cover's than the count above them. A sample of 0 never passes.
					let less = 0;
					let more = 0;
					let below = -1;
					let next = 2;
					for (let i = 0; i < count; i++) {
						const a = at(samples, i);
						if (a < pick) {
							less += 1;
							if (a > below) below = a;
						} else if (a > pick) {
							more += 1;
							if (a < next) next = a;
						}
					}
					if (pick > 0 && count - less - k <= k - more) {
						pass = pick;
						fail = below;
					} else {
						pass = next;
						fail = pick;
					}
				}
				if (pass > 1) {
					if (fail > cutoff - COVER_MARGIN) scale = (cutoff - COVER_MARGIN) / fail;
				} else if (fail < 0) {
					if (pass < cutoff + COVER_MARGIN) scale = (cutoff + COVER_MARGIN) / pass;
				} else {
					scale = (2 * cutoff) / (pass + fail);
					// Alpha to coverage covers a pixel by how far its alpha clears the cutoff, so a block
					// whose samples clear it by the margin both ways keeps its alpha rather than lower it.
					if (scale < 1 && fail <= cutoff - COVER_MARGIN && pass >= cutoff + COVER_MARGIN)
						scale = 1;
				}
			}
			for (let y = by; y < by + bh; y++)
				for (let x = bx; x < bx + bw; x++) {
					const value = at(alpha, y * w + x) * scale;
					out[y * w + x] = value > 1 ? 1 : value;
				}
		}
	return out;
}

/**
 * The mip levels of an 8-bit RGBA texture below its own, each half the size of the one above down
 * to one texel, with the alpha that {@link keptAlpha} keeps, and their colors unless left out.
 * Each level's colors are the means of the four texels above, weighed by their alpha, in linear
 * light for sRGB colors. Its alpha starts as the plain mean of the four above before their scale.
 *
 * @param {CardImage & { wrapS?: number, wrapT?: number }} image
 * @param {number} cutoff
 * @param {boolean | null} srgb Whether the colors are sRGB, or null to leave them out.
 * @returns {{ alphas: AlphaLevel[], images: CardImage[] }} Every level's kept alpha, the top level's
 *   own first, and, with colors, the levels below as 8-bit RGBA texels.
 */
function coverChain({ width, height, data, wrapS = 0, wrapT = 0 }, cutoff, srgb) {
	const colors = srgb !== null;
	let w = width;
	let h = height;
	let alpha = new Float32Array(w * h);
	let share = new Float32Array(w * h);
	let color = new Float32Array(colors ? w * h * 3 : 0);
	for (let i = 0; i < w * h; i++) {
		const a = at(data, i * 4 + 3) / 255;
		alpha[i] = a;
		share[i] = a >= cutoff ? 1 : 0;
		if (colors)
			for (let c = 0; c < 3; c++) {
				const v = at(data, i * 4 + c);
				color[i * 3 + c] = srgb ? at(LINEAR, v) : v / 255;
			}
	}
	/** @type {AlphaLevel[]} */
	const alphas = [{ width: w, height: h, alpha }];
	/** @type {CardImage[]} */
	const images = [];
	while (w > 1 || h > 1) {
		const nw = Math.max(1, w >> 1);
		const nh = Math.max(1, h >> 1);
		const nextAlpha = new Float32Array(nw * nh);
		const nextShare = new Float32Array(nw * nh);
		const nextColor = new Float32Array(colors ? nw * nh * 3 : 0);
		for (let y = 0; y < nh; y++) {
			const ya = Math.min(h - 1, y * 2) * w;
			const yb = Math.min(h - 1, y * 2 + 1) * w;
			for (let x = 0; x < nw; x++) {
				const xa = Math.min(w - 1, x * 2);
				const xb = Math.min(w - 1, x * 2 + 1);
				const a = ya + xa;
				const b = ya + xb;
				const c = yb + xa;
				const d = yb + xb;
				const o = y * nw + x;
				const aa = at(alpha, a);
				const ab = at(alpha, b);
				const ac = at(alpha, c);
				const ad = at(alpha, d);
				const sum = aa + ab + ac + ad;
				nextAlpha[o] = sum / 4;
				nextShare[o] = (at(share, a) + at(share, b) + at(share, c) + at(share, d)) / 4;
				if (colors)
					for (let k = 0; k < 3; k++) {
						const ca = at(color, a * 3 + k);
						const cb = at(color, b * 3 + k);
						const cc = at(color, c * 3 + k);
						const cd = at(color, d * 3 + k);
						nextColor[o * 3 + k] =
							sum > 0 ? (ca * aa + cb * ab + cc * ac + cd * ad) / sum : (ca + cb + cc + cd) / 4;
					}
			}
		}
		w = nw;
		h = nh;
		alpha = nextAlpha;
		share = nextShare;
		color = nextColor;
		const kept = keptAlpha({ width: w, height: h, alpha }, share, cutoff, wrapS, wrapT);
		alphas.push({ width: w, height: h, alpha: kept });
		if (!colors) continue;
		const out = new Uint8Array(w * h * 4);
		for (let i = 0; i < w * h; i++) {
			for (let k = 0; k < 3; k++) {
				const v = at(color, i * 3 + k);
				out[i * 4 + k] = srgb ? storedOf(v) : byteOf(v);
			}
			out[i * 4 + 3] = byteOf(at(kept, i));
		}
		images.push({ width: w, height: h, data: out });
	}
	return { alphas, images };
}

/**
 * The mip levels of a cut-out texture below its own, each half the size of the one above down to
 * one texel, that keep its cut-out cover. A box filter's levels lose it: thin leaves and needles
 * average below the cutoff, so a cut-out card thins out with distance and its leaves turn to
 * specks. Each level here starts as the box filter's, with colors weighed by their alpha, in
 * linear light for sRGB colors. Then its alpha is scaled block by block, as Castaño's
 * coverage-preserving mipmaps scale it, so that the area where the bilinear filtered alpha reaches
 * the cutoff covers the same share of each block of four texels on a side as the texture's own
 * texels do under it.
 *
 * @param {CardImage & { wrapS?: number, wrapT?: number }} image With the wrap modes that the texture
 *   samples with, as glTF's numbers for them: repeat by default.
 * @param {number} cutoff The alpha from which a texel counts as covered, from 0 to 1.
 * @param {boolean} [srgb] True when the texture holds sRGB colors.
 * @returns {CardImage[]}
 */
export function cardCoverMips(image, cutoff, srgb = true) {
	return coverChain(image, cutoff, srgb).images;
}

/**
 * The place test of 8-bit RGBA texels as the GPU reads them at a distance, through the mip levels
 * that {@link cardCoverMips} makes, with their wrap modes: repeat by default. The texel footprint
 * of a pixel picks the level, as isotropic filtering picks it, and the alpha blends the two
 * nearest levels' bilinear filtered alpha. The blend's weight is the footprint's place between
 * their texel sizes, a straight line in place of the logarithm, which stays within a tenth of it.
 *
 * @param {CardImage & { wrapS?: number, wrapT?: number }} image
 * @param {number} cutoff
 * @returns {Covers}
 */
function coversAt(image, cutoff) {
	const { wrapS = 0, wrapT = 0 } = image;
	const levels = coverChain(image, cutoff, null).alphas;
	const top = /** @type {AlphaLevel} */ (levels[0]);
	const last = levels.length - 1;
	/** @param {AlphaLevel} level @param {number} u @param {number} v */
	const bilinear = ({ width: w, height: h, alpha }, u, v) => {
		const x = u * w - 0.5;
		const y = v * h - 0.5;
		const x0 = Math.floor(x);
		const y0 = Math.floor(y);
		const fx = x - x0;
		const fy = y - y0;
		const xa = wrapped(x0, w, wrapS);
		const xb = wrapped(x0 + 1, w, wrapS);
		const ya = wrapped(y0, h, wrapT) * w;
		const yb = wrapped(y0 + 1, h, wrapT) * w;
		return (
			(at(alpha, ya + xa) * (1 - fx) + at(alpha, ya + xb) * fx) * (1 - fy) +
			(at(alpha, yb + xa) * (1 - fx) + at(alpha, yb + xb) * fx) * fy
		);
	};
	return (u, v, dudx = 0, dvdx = 0, dudy = 0, dvdy = 0) => {
		const [ax, ay] = [dudx * top.width, dvdx * top.height];
		const [dx, dy] = [dudy * top.width, dvdy * top.height];
		const along = ax * ax + ay * ay;
		const down = dx * dx + dy * dy;
		let footprint = Math.sqrt(along > down ? along : down);
		let level = 0;
		while (footprint >= 2 && level < last) {
			footprint /= 2;
			level += 1;
		}
		const blend = level < last && footprint > 1 ? footprint - 1 : 0;
		const near = bilinear(/** @type {AlphaLevel} */ (levels[level]), u, v);
		const alpha =
			blend > 0
				? near * (1 - blend) + bilinear(/** @type {AlphaLevel} */ (levels[level + 1]), u, v) * blend
				: near;
		return alpha >= cutoff;
	};
}

/**
 * The mean area that a list of triangles covers over the views of the cover measure from the side,
 * and over those from above, in the list's units squared. Each view draws the triangles flat along
 * its direction into a square picture of {@link COVER_PIXELS} on a side round the frame, and counts
 * the pixels whose middle lies on a triangle where the texture covers. A count of pixels so sampled
 * is the area that the cut-out triangles cover, however many lie over one another. With a screen
 * pixel's side given, each triangle hands the test the change of its texture coordinates across a
 * pixel of that side, so that a test that reads mip levels reads those that the GPU picks there.
 *
 * @param {Float32Array} positions
 * @param {Float32Array} uvs
 * @param {ArrayLike<number>} triangles Vertex numbers, in threes.
 * @param {Covers} covers
 * @param {CoverFrame} frame
 * @param {Uint8Array} taken A picture's worth of pixels, which the measure clears.
 * @param {number} [pixel] The side of a screen pixel at the triangles, in the list's units.
 * @returns {Cover}
 */
function coverArea(positions, uvs, triangles, covers, frame, taken, pixel = 0) {
	const pixels = COVER_PIXELS;
	const scale = pixels / (2 * frame.radius);
	const zoom = pixel * scale;
	const count = positions.length / 3;
	const xs = new Float64Array(count);
	const ys = new Float64Array(count);
	const totals = [0, 0];
	for (const { across, up, above } of COVER_VIEWS) {
		taken.fill(0);
		const [ax, ay, az] = /** @type {[number, number, number]} */ (across);
		const [ux, uy, uz] = /** @type {[number, number, number]} */ (up);
		for (let v = 0; v < count; v++) {
			const dx = at(positions, v * 3) - frame.x;
			const dy = at(positions, v * 3 + 1) - frame.y;
			const dz = at(positions, v * 3 + 2) - frame.z;
			xs[v] = (dx * ax + dy * ay + dz * az + frame.radius) * scale;
			ys[v] = (frame.radius - (dx * ux + dy * uy + dz * uz)) * scale;
		}
		let covered = 0;
		for (let t = 0; t + 2 < triangles.length; t += 3) {
			const [a, b, c] = [at(triangles, t), at(triangles, t + 1), at(triangles, t + 2)];
			const [x0, y0, x1, y1, x2, y2] = [
				at(xs, a),
				at(ys, a),
				at(xs, b),
				at(ys, b),
				at(xs, c),
				at(ys, c),
			];
			const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
			if (area === 0) continue;
			const [ua, va, ub, vb, uc, vc] = [
				at(uvs, a * 2),
				at(uvs, a * 2 + 1),
				at(uvs, b * 2),
				at(uvs, b * 2 + 1),
				at(uvs, c * 2),
				at(uvs, c * 2 + 1),
			];
			// The change of the coordinates across a screen pixel and down one, from the change
			// across one of the picture's pixels.
			const across = zoom / area;
			const dudx = ((ub - ua) * (y2 - y0) - (uc - ua) * (y1 - y0)) * across;
			const dvdx = ((vb - va) * (y2 - y0) - (vc - va) * (y1 - y0)) * across;
			const dudy = ((uc - ua) * (x1 - x0) - (ub - ua) * (x2 - x0)) * across;
			const dvdy = ((vc - va) * (x1 - x0) - (vb - va) * (x2 - x0)) * across;
			const left = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
			const right = Math.min(pixels - 1, Math.floor(Math.max(x0, x1, x2)));
			const top = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
			const bottom = Math.min(pixels - 1, Math.floor(Math.max(y0, y1, y2)));
			for (let py = top; py <= bottom; py++) {
				const y = py + 0.5;
				for (let px = left; px <= right; px++) {
					const p = py * pixels + px;
					if (taken[p]) continue;
					const x = px + 0.5;
					const wa = ((x1 - x) * (y2 - y) - (x2 - x) * (y1 - y)) / area;
					const wb = ((x2 - x) * (y0 - y) - (x0 - x) * (y2 - y)) / area;
					const wc = 1 - wa - wb;
					if (wa < 0 || wb < 0 || wc < 0) continue;
					const u = wa * ua + wb * ub + wc * uc;
					const s = wa * va + wb * vb + wc * vc;
					if (!covers(u, s, dudx, dvdx, dudy, dvdy)) continue;
					taken[p] = 1;
					covered += 1;
				}
			}
		}
		totals[above ? 1 : 0] = at(totals, above ? 1 : 0) + covered;
	}
	const each = (COVER_VIEWS.length / 2) * scale * scale;
	return { side: at(totals, 0) / each, above: at(totals, 1) / each };
}

/**
 * The group-card levels of one or more card lists that share a material, and the textures that
 * they draw: each list's levels, one for each level given, and one generated texture for each map,
 * with every level's cells.
 *
 * Each level's cells take their side from its error, as {@link cardGroupSides} gives it. The step
 * then measures the cover of the full lists and of each level, as {@link coverArea} gives it. It
 * tries each scale of {@link LEAN_SCALES} on the level's group cards, and {@link LEAN_STEPS} more
 * between the two that bracket the meeting of its cover's shares of the full lists' from the side
 * and from above. It keeps the one whose shares lie nearest each other, and whose mean lies nearest
 * the full lists', at half the weight, as the coverage scale moves the mean. Then it paints the
 * level's group cells again, at most {@link COVER_ROUNDS} times in all, with their coverage scaled
 * until the level covers within a fiftieth of the full lists' area, and keeps the painting whose
 * cover comes nearest. When every level is painted, it measures each level again at each distance
 * of {@link COVER_DISTANCES} up to the next level's switch distance, through the mip levels of the
 * generated texture that the GPU reads there, as {@link cardCoverMips} makes them, against the full
 * lists' own area. Where a level falls short of it, the full lists are measured at that distance
 * too, through their base color texture's mip levels made the same way, and the level is held to
 * the less of the two.
 *
 * The step refuses lists with a {@link CardGroupRefusal}, which names the reason, when a position is
 * not a finite number, when a card repeats its texture, when the cards show more than
 * {@link CARD_GROUP_RECTANGLES} texture rectangles, when a level's cover from the side or from
 * above stays more than {@link CARD_GROUP_COVER_TOLERANCE} of the full lists' from theirs, and when
 * a level's cover at a distance falls short of the full cover there by more than
 * {@link CARD_GROUP_DISTANT_TOLERANCE}. It stops at the first level that misses.
 *
 * @param {readonly CardList[]} lists
 * @param {readonly CardMap[]} maps The material's base color texture first, then each other
 *   texture that it reads with the first texture coordinates.
 * @param {readonly CardLevel[]} levels From the finest level down.
 * @param {{ cutoff?: number, seed?: number }} [options] The coverage from which a texel counts as
 *   covered, as the material's alpha cutoff over its base color's alpha; and the seed of every random
 *   choice, so that the same input gives the same levels and textures.
 * @returns {CardGroups}
 */
export function cardGroupLevels(lists, maps, levels, { cutoff = 0.5, seed = 1 } = {}) {
	const color = maps[0];
	if (color?.kind !== 'color')
		throw new Error('group-card levels need the base color texture as the first map');
	for (const { every } of levels)
		if (!(every >= 1))
			throw new RangeError(`a group level takes one card for every 1 or more cards, not ${every}`);
	const unplaced = unplacedCards(lists);
	if (unplaced) throw new CardGroupRefusal(unplaced);
	const shapes = lists.map(cardShapes);
	const classes = cardClasses(shapes, color.width, color.height);
	const misfit = classMisfit(classes, color.width, color.height);
	if (misfit) throw new CardGroupRefusal(misfit);
	const largest = classes.reduce(
		(most, { texels }) =>
			Math.max(most, at(texels, 2) - at(texels, 0), at(texels, 3) - at(texels, 1)),
		1,
	);
	let [sizes, count] = [0, 0];
	for (const shape of shapes) {
		for (let k = 0; k < shape.count; k++) sizes += at(shape.sizes, k);
		count += shape.count;
	}
	const layout = cardGroupLayout(cardGroupSides(largest, sizes / Math.max(1, count), levels));
	const painter = cardPainter(layout, classes, maps, cutoff, seed);
	const frames = lists.map((list) => coverFrame(list.positions));
	const taken = new Uint8Array(COVER_PIXELS * COVER_PIXELS);
	/**
	 * The cover of one shape of each list, summed.
	 *
	 * @param {(l: number) => { positions: Float32Array, uvs: Float32Array, triangles: ArrayLike<number> }} drawn
	 * @param {Covers} covers
	 * @param {number} [pixel] The side of a screen pixel, for a test that reads mip levels.
	 * @returns {Cover}
	 */
	const coverOf = (drawn, covers, pixel) =>
		lists.reduce(
			(sum, _, l) => {
				const { positions, uvs, triangles } = drawn(l);
				const frame = /** @type {CoverFrame} */ (frames[l]);
				const own = coverArea(positions, uvs, triangles, covers, frame, taken, pixel);
				return { side: sum.side + own.side, above: sum.above + own.above };
			},
			{ side: 0, above: 0 },
		);
	/** @param {number} l */
	const fullDrawn = (l) => {
		const list = /** @type {CardList} */ (lists[l]);
		return { ...list, triangles: list.cards.flatMap((card) => card.triangles) };
	};
	const full = coverOf(fullDrawn, coversOf(color, cutoff));
	const atlas = coversOf(
		{ ...layout, data: /** @type {Uint8Array} */ (painter.images[0]), wrapS: CLAMP, wrapT: CLAMP },
		cutoff,
	);
	/**
	 * A cover's share of the full lists' cover from the side less its share from above, which grows
	 * as the cards lean further.
	 *
	 * @param {Cover} c
	 */
	const imbalance = (c) => {
		const { side, above } = sharesOf(c, full);
		return side - above;
	};
	/** @type {GroupLevel[][]} */
	const out = lists.map(() => []);
	const cover = levels.map(({ every }, k) => {
		const patching = shapes.map((shape) => patchCards(shape, every));
		const cells = levelCells(
			classes.length,
			patching.some((p) => p.singles),
			patching.some((p) => p.groups),
		);
		/** @type {number[][]} */
		const ratios = classes.map(() => []);
		/** @param {number} lean @param {number[][]} into */
		const build = (lean, into) =>
			lists.map((list, l) =>
				groupCardLevel(
					list,
					/** @type {CardShapes} */ (shapes[l]),
					/** @type {Patching} */ (patching[l]),
					classes,
					layout,
					k,
					cells,
					randomStream(mixedSeed(seed, k, CARD_GROUP_CELLS + l)),
					into,
					lean,
				),
			);
		/** @param {GroupLevel[]} built @param {Covers} [covers] */
		const measure = (built, covers = atlas) =>
			coverOf((l) => {
				const level = /** @type {GroupLevel} */ (built[l]);
				return { ...level, triangles: level.indices };
			}, covers);
		/**
		 * The level's group cards at a scale of lean, and their cover.
		 *
		 * @param {number} scale
		 * @param {number[][]} [into] Takes each card's brightness over its patch's.
		 */
		const attempt = (scale, into = classes.map(() => [])) => {
			const drawn = build(scale, into);
			const measured = measure(drawn);
			const off = imbalance(measured);
			// The coverage scale moves the mean cover afterward, but the imbalance stays.
			const miss = Math.abs(off) + Math.abs(mean(measured) / mean(full) - 1) / 2;
			return { scale, drawn, measured, off, miss };
		};
		painter.paint(k, every, cells, ratios, 1);
		// The lean changes only the cards' places, so each attempt measures against the same cells,
		// and each card's brightness over its patch's, which the first attempt keeps, stays the same.
		const scales = patching.some((p) => p.groups) ? LEAN_SCALES : [1];
		const attempts = scales.map((scale, i) => attempt(scale, i === 0 ? ratios : undefined));
		let best = /** @type {(typeof attempts)[number]} */ (attempts[0]);
		for (const one of attempts) if (one.miss < best.miss) best = one;
		// Between the two scales that bracket the meeting of the side and above shares, the line
		// through their imbalances finds a scale nearer it.
		const bracket = attempts.findIndex(
			(one, i) => one.off <= 0 && (attempts[i + 1]?.off ?? Number.NEGATIVE_INFINITY) >= 0,
		);
		if (bracket >= 0) {
			let low = /** @type {(typeof attempts)[number]} */ (attempts[bracket]);
			let high = /** @type {(typeof attempts)[number]} */ (attempts[bracket + 1]);
			for (let step = 0; step < LEAN_STEPS && high.off > low.off; step++) {
				const scale = low.scale + ((high.scale - low.scale) * -low.off) / (high.off - low.off);
				if (!(scale > low.scale && scale < high.scale)) break;
				const one = attempt(scale);
				if (one.miss < best.miss) best = one;
				if (one.off <= 0) low = one;
				else high = one;
			}
		}
		const { scale: lean, drawn: built, measured: before } = best;
		// No painting covers more than the group cards' whole area, so a level whose whole area
		// falls short of the full lists' cover takes no more paintings.
		const short = coverMiss(every, measure(built, WHOLE), full, { bound: true });
		if (short) throw new CardGroupRefusal(short);
		built.forEach((level, l) => {
			out[l]?.push(level);
		});
		const painted = calibrate(
			(factor) => painter.paint(k, every, cells, ratios, factor),
			() => measure(built),
			full,
			before,
			cells.groups.some(([, n]) => n > 0),
		);
		const missed = coverMiss(every, painted.after, full);
		if (missed) throw new CardGroupRefusal(missed);
		return { ...painted, lean };
	});
	// The level's cover at a distance reads coarse mip levels, which mix the cells of every level,
	// so it waits until each level is painted.
	const images = painter.finish();
	const atlasAt = coversAt(
		{ .../** @type {CardImage} */ (images[0]), wrapS: CLAMP, wrapT: CLAMP },
		cutoff,
	);
	const widest = frames.reduce((most, frame) => Math.max(most, frame.radius), 0);
	/** @type {Covers | null} */
	let sourceAt = null;
	/**
	 * The full lists' cover where a screen pixel has a side, through the base color texture's mip
	 * levels, or their own area from each direction where it is less.
	 *
	 * @param {number} pixel
	 * @returns {Cover}
	 */
	const fullAt = (pixel) => {
		sourceAt ??= coversAt(color, cutoff);
		const there = coverOf(fullDrawn, sourceAt, pixel);
		return { side: Math.min(full.side, there.side), above: Math.min(full.above, there.above) };
	};
	const distant = levels.map(({ every, error }, k) => {
		const next = levels[k + 1]?.error ?? 0;
		const farthest = next > error ? next / error : Number.POSITIVE_INFINITY;
		const distances = [
			...new Set(COVER_DISTANCES.map((times) => Math.min(times, farthest))),
		].filter((times) => 2 * widest >= COVER_LEAST_PIXELS * times * error);
		return distances.map((times) => {
			const level = coverOf(
				(l) => {
					const built = /** @type {GroupLevel} */ (out[l]?.[k]);
					return { ...built, triangles: built.indices };
				},
				atlasAt,
				times * error,
			);
			// The full lists, read at a distance, may cover less than their own area too, and a level
			// need not cover more than they would there, which takes a long measure only when needed.
			const missed =
				coverMiss(every, level, full, { times }) &&
				coverMiss(every, level, fullAt(times * error), { times });
			if (missed) throw new CardGroupRefusal(missed);
			return { times, level };
		});
	});
	return {
		levels: out,
		maps: images,
		layout,
		cover: cover.map((one, k) => ({ ...one, distant: /** @type {DistantCover[]} */ (distant[k]) })),
		sourceTexels: painter.sourceTexels,
	};
}

/**
 * Why a list's cards cannot be placed, or null: a position that is not a finite number.
 *
 * @param {readonly CardList[]} lists
 * @returns {string | null}
 */
function unplacedCards(lists) {
	for (const { positions } of lists)
		for (const value of positions)
			if (!Number.isFinite(value)) return 'a position is not a finite number';
	return null;
}

/**
 * Why the cards' texture rectangles cannot make group cells, or null. A rectangle wider or taller
 * than the texture repeats the texture across its card, as a fence or a tiled panel does, so its
 * picture is no leaf's. More than {@link CARD_GROUP_RECTANGLES} rectangles are an atlas of separate
 * pictures, which a cell's copies cannot stand for, and whose copies would cost memory for each.
 *
 * @param {readonly CardClass[]} classes
 * @param {number} width The base color texture's texels across.
 * @param {number} height The texels down.
 * @returns {string | null}
 */
function classMisfit(classes, width, height) {
	if (classes.length > CARD_GROUP_RECTANGLES)
		return `its cards show ${classes.length} texture rectangles, more than ${CARD_GROUP_RECTANGLES}`;
	for (const { texels } of classes)
		if (at(texels, 2) - at(texels, 0) > width || at(texels, 3) - at(texels, 1) > height)
			return 'a card repeats its texture';
	return null;
}

/**
 * Scales a level's group cells' coverage until the level's mean cover meets the full lists'. The
 * level starts painted with the coverage of the texture rectangles, at `before`. The next painting
 * scales it by the gap in cover to the power of one and a half, as overlapping cards cover less than
 * their sum, and the next by the line through the last two, within half and twice the last scale.
 * The painting nearest the full lists' mean cover stays.
 *
 * @param {(factor: number) => void} paint
 * @param {() => Cover} measure
 * @param {Cover} full
 * @param {Cover} before
 * @param {boolean} scaled Whether the level has group cells, whose coverage the scale changes.
 * @returns {Omit<LevelCover, 'lean' | 'distant'>}
 */
function calibrate(paint, measure, full, before, scaled) {
	const goal = mean(full);
	/** @type {[number, Cover][]} */
	const tried = [[1, before]];
	let [factor, after] = [1, before];
	const gap = (/** @type {Cover} */ c) => Math.abs(mean(c) - goal);
	for (let round = 1; scaled && goal > 0 && round < COVER_ROUNDS; round++) {
		if (gap(after) <= COVER_CLOSE * goal) break;
		const [last, area] = /** @type {[number, Cover]} */ (tried[tried.length - 1]);
		const previous = tried[tried.length - 2];
		let next;
		if (previous && mean(previous[1]) !== mean(area))
			next = last + ((goal - mean(area)) * (last - previous[0])) / (mean(area) - mean(previous[1]));
		else {
			const ratio = mean(area) > 0 ? goal / mean(area) : FACTOR_MOST;
			next = last * ratio * Math.sqrt(ratio);
		}
		// A step at most halves or doubles the scale, as a level whose cover barely moves with it
		// sends the line far off.
		next = Math.min(FACTOR_MOST, 2 * last, Math.max(FACTOR_LEAST, last / 2, next));
		if (tried.some(([tries]) => tries === next)) break;
		paint(next);
		const measured = measure();
		tried.push([next, measured]);
		if (gap(measured) < gap(after)) [factor, after] = [next, measured];
	}
	const [painted] = /** @type {[number, Cover]} */ (tried[tried.length - 1]);
	if (painted !== factor) paint(factor);
	return { full, before, after, factor, paintings: tried.length + (painted !== factor ? 1 : 0) };
}
