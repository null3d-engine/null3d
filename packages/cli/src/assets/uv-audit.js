// null3d assets uv-audit: measures one set of a model's texture coordinates, mesh by mesh, as a
// light map reads them: their bounds, the triangles past 0 to 1, the triangles that have no area,
// the triangles that lie over another triangle of the same mesh, and the area that they cover.
// Nothing is written but the report.
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, resolve } from 'node:path';
import { readArguments, UsageError } from '../args.js';
import { counted, shownPath } from '../text.js';
import {
	areaCorners,
	collapsedVertices,
	exactValues,
	SIXTEEN_BIT_STEP,
	TRIANGLE_MODES,
} from './mesh-reader.js';
import { glTFIO, readModelToInspect } from './pipeline.js';

/** @import { Accessor, Document, Mesh } from '@gltf-transform/core' */

const OPTIONS = /** @type {const} */ ({
	set: { type: 'string', default: '1' },
	strict: { type: 'boolean', default: false },
	report: { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli assets uv-audit <model.glb|model.gltf> [options]

Measures one set of a model's texture coordinates, mesh by mesh, as a light map reads them: as the
file stores them, with no texture transform. For each mesh it gives the set's bounds, the
triangles with a corner outside 0 to 1, the triangles whose coordinates have no area, the
triangles that overlap another triangle of the same mesh, the share of corners that lie inside
one, and the area that the triangles cover. The meshes with the most faults come first.

A triangle has no area when the cross product of its edges is at most 1e-5 of its longest edge,
squared: the engine's light map check, on the values as the file stores them. A triangle overlaps
another triangle of the mesh by more than one 16-bit step, 1/65,535, when a corner or its middle
lies inside the other, or when the two cross. Points and lines are left out.

Options:
  --set <0|1>            The set of texture coordinates: 1, the set that a bake usually gives
                         its light map, or 0 (1)
  --strict               Exit with 1 when a triangle has no area or overlaps, or, for set 1, has
                         a corner outside 0 to 1
  --report <file.json>   Also write the report as a JSON file`;

/**
 * How far inside another triangle a point must lie, from each of its edges, to count as inside
 * it: one step of a 16-bit set, so corners that meet along an edge, or that rounding moved onto
 * it, do not count.
 */
const INSIDE_MARGIN = SIXTEEN_BIT_STEP;

/**
 * @typedef {object} UvAuditArgs
 * @property {string} input
 * @property {0 | 1} set
 * @property {boolean} strict
 * @property {string} [report]
 * @property {boolean} help
 */

/**
 * The arguments that `args` gives the command.
 *
 * @param {readonly string[]} args
 * @returns {UvAuditArgs}
 */
export function parseUvAuditArgs(args) {
	const { values, positionals } = readArguments(args, OPTIONS, true);
	if (values.help) return { input: '', set: 1, strict: false, help: true };
	if (positionals.length !== 1)
		throw new UsageError(`it takes one model file, not ${counted(positionals.length, 'argument')}`);
	const input = resolve(/** @type {string} */ (positionals[0]));
	const ext = extname(input).toLowerCase();
	if (ext !== '.glb' && ext !== '.gltf')
		throw new UsageError(
			`it reads .glb and .gltf models, not "${basename(input)}". Run bunx @null3d/cli assets convert first`,
		);
	if (values.set !== '0' && values.set !== '1')
		throw new UsageError(`--set takes 0 or 1, not "${values.set}"`);
	if (values.report !== undefined && !/\.json$/i.test(values.report))
		throw new UsageError(`--report must name a .json file, not "${values.report}"`);
	return {
		input,
		set: values.set === '0' ? 0 : 1,
		strict: values.strict,
		...(values.report !== undefined && { report: resolve(values.report) }),
		help: false,
	};
}

/**
 * One mesh's coordinates.
 *
 * @typedef {object} UvMesh
 * @property {string} name The mesh's name, or `mesh <index>`.
 * @property {string[]} nodes The nodes that draw it.
 * @property {number} triangles Its triangles, less those that name one vertex twice, which draw
 *   nothing.
 * @property {{ min: [number, number], max: [number, number] }} bounds The set's bounds over its
 *   triangles' corners.
 * @property {number} outside The triangles with a corner outside 0 to 1.
 * @property {number} collapsed The triangles whose coordinates have no area.
 * @property {number} corners The triangles' corners, three per triangle.
 * @property {number} cornersInside Those that lie inside another triangle of the mesh.
 * @property {number} overlapping The triangles that overlap another triangle of the mesh: a
 *   corner or the middle of one lies inside the other, or the two cross.
 * @property {number} area The area that the triangles cover, in units of the unit square, with
 *   overlaps counted each time.
 */

/**
 * The audit of one model.
 *
 * @typedef {object} UvAuditReport
 * @property {string} model The model's path.
 * @property {0 | 1} set
 * @property {UvMesh[]} meshes The meshes with the set, the most faults first.
 * @property {string[]} missing The meshes of triangles without the set.
 * @property {{ triangles: number, outside: number, collapsed: number, overlapping: number }} totals
 * @property {boolean} strict
 * @property {boolean} pass False under --strict when a triangle fails.
 */

/**
 * The triangles of a mesh in one set that the engine's check reads, six values each at full
 * precision, and 1 for each whose stored values have no area. Null for a mesh of triangles
 * without the set.
 *
 * @param {Mesh} mesh
 * @param {number} set
 * @returns {{ uvs: Float64Array, flat: Uint8Array } | null}
 */
function meshTriangles(mesh, set) {
	/** @type {{ corners: Uint32Array, uv: Accessor }[]} */
	const parts = [];
	let triangles = 0;
	for (const prim of mesh.listPrimitives()) {
		const uv = prim.getAttribute(`TEXCOORD_${set}`);
		if (!uv || !TRIANGLE_MODES.has(prim.getMode())) continue;
		const corners = areaCorners(prim);
		parts.push({ corners, uv });
		triangles += corners.length / 3;
	}
	if (parts.length === 0) return null;
	const uvs = new Float64Array(triangles * 6);
	const flat = new Uint8Array(triangles);
	let t = 0;
	for (const { corners, uv } of parts) {
		const stored = /** @type {ArrayLike<number>} */ (uv.getArray());
		const values = exactValues(uv);
		for (let k = 0; k < corners.length; k += 3, t++) {
			const a = /** @type {number} */ (corners[k]);
			const b = /** @type {number} */ (corners[k + 1]);
			const c = /** @type {number} */ (corners[k + 2]);
			if (collapsedVertices(stored, a, b, c)) flat[t] = 1;
			const at = t * 6;
			uvs[at] = /** @type {number} */ (values[a * 2]);
			uvs[at + 1] = /** @type {number} */ (values[a * 2 + 1]);
			uvs[at + 2] = /** @type {number} */ (values[b * 2]);
			uvs[at + 3] = /** @type {number} */ (values[b * 2 + 1]);
			uvs[at + 4] = /** @type {number} */ (values[c * 2]);
			uvs[at + 5] = /** @type {number} */ (values[c * 2 + 1]);
		}
	}
	return { uvs, flat };
}

/**
 * The mean of a triangle's corners on one axis.
 *
 * @param {Float64Array} uvs
 * @param {number} k The first corner's value on the axis.
 */
function middle(uvs, k) {
	const a = /** @type {number} */ (uvs[k]);
	const b = /** @type {number} */ (uvs[k + 2]);
	const c = /** @type {number} */ (uvs[k + 4]);
	return (a + b + c) / 3;
}

/** A number's bits, for hashing. */
const BITS = new Float64Array(1);
const BIT_WORDS = new Uint32Array(BITS.buffer);

/**
 * For each group of `width` numbers in `values`, the index of the first group equal to it, found
 * through a hash table of the numbers' bits.
 *
 * @param {Float64Array} values
 * @param {number} width
 */
function firstEqual(values, width) {
	const count = values.length / width;
	const size = 2 ** Math.ceil(Math.log2(count * 2 + 1));
	const table = new Int32Array(size).fill(-1);
	const first = new Int32Array(count);
	/**
	 * @param {number} i
	 * @param {number} j
	 */
	const equal = (i, j) => {
		for (let k = 0; k < width; k++)
			if (
				/** @type {number} */ (values[i * width + k]) !==
				/** @type {number} */ (values[j * width + k])
			)
				return false;
		return true;
	};
	for (let i = 0; i < count; i++) {
		let hash = 0x811c9dc5;
		for (let k = 0; k < width; k++) {
			// Adding zero turns -0 into 0, which compares equal to it.
			BITS[0] = /** @type {number} */ (values[i * width + k]) + 0;
			hash = Math.imul(hash ^ /** @type {number} */ (BIT_WORDS[0]), 0x01000193);
			hash = Math.imul(hash ^ /** @type {number} */ (BIT_WORDS[1]), 0x01000193);
		}
		for (let slot = (hash >>> 0) & (size - 1); ; slot = (slot + 1) & (size - 1)) {
			const j = /** @type {number} */ (table[slot]);
			if (j === -1) {
				table[slot] = i;
				first[i] = i;
				break;
			}
			if (equal(i, j)) {
				first[i] = j;
				break;
			}
		}
	}
	return first;
}

/**
 * Each triangle's corners in one order, by u and then v, so triangles with the same corners in
 * any order hold the same six numbers.
 *
 * @param {Float64Array} uvs
 */
function sortedCorners(uvs) {
	const out = uvs.slice();
	/**
	 * Swaps two corners of the triangle at `k` when the first comes after the second.
	 *
	 * @param {number} k
	 * @param {number} a
	 * @param {number} b
	 */
	const order = (k, a, b) => {
		const au = /** @type {number} */ (out[k + a]);
		const av = /** @type {number} */ (out[k + a + 1]);
		const bu = /** @type {number} */ (out[k + b]);
		const bv = /** @type {number} */ (out[k + b + 1]);
		if (au < bu || (au === bu && av <= bv)) return;
		out[k + a] = bu;
		out[k + a + 1] = bv;
		out[k + b] = au;
		out[k + b + 1] = av;
	};
	for (let k = 0; k < out.length; k += 6) {
		order(k, 0, 2);
		order(k, 2, 4);
		order(k, 0, 2);
	}
	return out;
}

/** The most cells along a side of a search's first grid. */
const GRID_SIDE = 1024;

/**
 * The places in cells that a search's first grid may hold for each triangle, past which its cells
 * grow: a mesh of large triangles over one another, such as one whose every face maps to the whole
 * texture, would otherwise fill a fine grid.
 */
const PLACES_PER_TRIANGLE = 16;

/** The places that a search's first grid may hold for any mesh. */
const MIN_PLACES = 2 ** 20;

/**
 * The deepest that a search halves a box. Past it, a box a few billionths of the set's bounds
 * across tests what it holds one against another.
 */
const MAX_DEPTH = 64;

/** The points or triangles at or below which a box tests what it holds one against another. */
const FEW = 8;

/** @typedef {[number, number, number, number]} Box A box's least u and v, then its greatest. */

/**
 * The held triangles of a mesh as the searches read them: each shrunk by {@link INSIDE_MARGIN} from
 * each edge, to the points that lie inside it by more than that.
 *
 * @typedef {object} Shapes
 * @property {number[]} held The triangles, by their index in the mesh.
 * @property {Float64Array} lines Three lines for each triangle, three values each: a unit normal
 *   that points inside, and an offset, so a point's distance inside the edge is the normal times
 *   the point, less the offset.
 * @property {Float64Array} corners Six values for each triangle: the corners of its shrunk shape.
 * @property {Float64Array} bounds Four values for each triangle: its shrunk shape's least u and v,
 *   then its greatest.
 * @property {number[]} live The triangles whose shrunk shape is not empty, by their index in
 *   `held`. The others are too thin to hold a point by the margin.
 */

/**
 * The shrunk shapes of the held triangles.
 *
 * @param {Float64Array} uvs Six values for each triangle.
 * @param {number[]} held
 * @returns {Shapes}
 */
function shapesOf(uvs, held) {
	const lines = new Float64Array(held.length * 9);
	const corners = new Float64Array(held.length * 6);
	const bounds = new Float64Array(held.length * 4);
	/** @type {number[]} */
	const live = [];
	const at = new Float64Array(8);
	for (let i = 0; i < held.length; i++) {
		const k = /** @type {number} */ (held[i]) * 6;
		for (let c = 0; c < 6; c++) at[c] = /** @type {number} */ (uvs[k + c]);
		at[6] = /** @type {number} */ (at[0]);
		at[7] = /** @type {number} */ (at[1]);
		const ax = /** @type {number} */ (uvs[k]);
		const ay = /** @type {number} */ (uvs[k + 1]);
		const bx = /** @type {number} */ (uvs[k + 2]);
		const by = /** @type {number} */ (uvs[k + 3]);
		const cx = /** @type {number} */ (uvs[k + 4]);
		const cy = /** @type {number} */ (uvs[k + 5]);
		const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
		const sign = Math.sign(cross);
		let perimeter = 0;
		const l = i * 9;
		for (let e = 0; e < 3; e++) {
			const x0 = /** @type {number} */ (at[e * 2]);
			const y0 = /** @type {number} */ (at[e * 2 + 1]);
			const dx = /** @type {number} */ (at[e * 2 + 2]) - x0;
			const dy = /** @type {number} */ (at[e * 2 + 3]) - y0;
			const length = Math.sqrt(dx * dx + dy * dy);
			perimeter += length;
			const nx = (-dy * sign) / length;
			const ny = (dx * sign) / length;
			lines[l + e * 3] = nx;
			lines[l + e * 3 + 1] = ny;
			lines[l + e * 3 + 2] = nx * x0 + ny * y0;
		}
		// The circle that fits inside the triangle must be wider than the margin for any point to
		// lie inside it by that much.
		if (!(Math.abs(cross) / perimeter > INSIDE_MARGIN)) continue;
		live.push(i);
		// Each corner of the shrunk shape is where two edges' lines, moved in by the margin, meet.
		let u0 = Infinity;
		let v0 = Infinity;
		let u1 = -Infinity;
		let v1 = -Infinity;
		for (let e = 0; e < 3; e++) {
			const f = (e + 1) % 3;
			const ax = /** @type {number} */ (lines[l + e * 3]);
			const ay = /** @type {number} */ (lines[l + e * 3 + 1]);
			const ac = /** @type {number} */ (lines[l + e * 3 + 2]) + INSIDE_MARGIN;
			const bx = /** @type {number} */ (lines[l + f * 3]);
			const by = /** @type {number} */ (lines[l + f * 3 + 1]);
			const bc = /** @type {number} */ (lines[l + f * 3 + 2]) + INSIDE_MARGIN;
			const det = ax * by - ay * bx;
			const u = (ac * by - ay * bc) / det;
			const v = (ax * bc - ac * bx) / det;
			corners[i * 6 + e * 2] = u;
			corners[i * 6 + e * 2 + 1] = v;
			if (u < u0) u0 = u;
			if (u > u1) u1 = u;
			if (v < v0) v0 = v;
			if (v > v1) v1 = v;
		}
		bounds[i * 4] = u0;
		bounds[i * 4 + 1] = v0;
		bounds[i * 4 + 2] = u1;
		bounds[i * 4 + 3] = v1;
	}
	return { held, lines, corners, bounds, live };
}

/**
 * Whether a held triangle holds a point by more than {@link INSIDE_MARGIN}.
 *
 * @param {Shapes} shapes
 * @param {number} i The triangle's index in `held`.
 * @param {number} x
 * @param {number} y
 */
function holds({ lines }, i, x, y) {
	const k = i * 9;
	for (let e = k; e < k + 9; e += 3)
		if (
			/** @type {number} */ (lines[e]) * x +
				/** @type {number} */ (lines[e + 1]) * y -
				/** @type {number} */ (lines[e + 2]) <=
			INSIDE_MARGIN
		)
			return false;
	return true;
}

/** {@link reach} of a shape that misses a box, crosses it, and holds all of it. */
const MISSES = 0;
const CROSSES = 1;
const HOLDS = 2;

/**
 * How a held triangle's shrunk shape meets a box. The two are convex, so they meet unless a side
 * of the box or a line of the shape parts them; a line's values over the box are least and most at
 * the box's corners.
 *
 * @param {Shapes} shapes
 * @param {number} i
 * @param {Box} box
 */
function reach(shapes, i, box) {
	const { lines, bounds } = shapes;
	const x0 = box[0];
	const y0 = box[1];
	const x1 = box[2];
	const y1 = box[3];
	const b = i * 4;
	const u0 = /** @type {number} */ (bounds[b]);
	const v0 = /** @type {number} */ (bounds[b + 1]);
	const u1 = /** @type {number} */ (bounds[b + 2]);
	const v1 = /** @type {number} */ (bounds[b + 3]);
	if (u1 <= x0 || u0 >= x1 || v1 <= y0 || v0 >= y1) return MISSES;
	if (u0 >= x0 && u1 <= x1 && v0 >= y0 && v1 <= y1) return CROSSES;
	const k = i * 9;
	let all = true;
	for (let e = k; e < k + 9; e += 3) {
		const nx = /** @type {number} */ (lines[e]);
		const ny = /** @type {number} */ (lines[e + 1]);
		const offset = /** @type {number} */ (lines[e + 2]) + INSIDE_MARGIN;
		if (nx * (nx > 0 ? x1 : x0) + ny * (ny > 0 ? y1 : y0) - offset <= 0) return MISSES;
		if (nx * (nx > 0 ? x0 : x1) + ny * (ny > 0 ? y0 : y1) - offset <= 0) all = false;
	}
	return all ? HOLDS : CROSSES;
}

/**
 * Whether a line of one held triangle's shrunk shape has all of another's shrunk corners on its
 * far side, which parts the two shapes.
 *
 * @param {Shapes} shapes
 * @param {number} a
 * @param {number} b
 */
function parts({ lines, corners }, a, b) {
	const c = b * 6;
	for (let e = a * 9; e < a * 9 + 9; e += 3) {
		const nx = /** @type {number} */ (lines[e]);
		const ny = /** @type {number} */ (lines[e + 1]);
		const offset = /** @type {number} */ (lines[e + 2]) + INSIDE_MARGIN;
		let parted = true;
		for (let p = c; p < c + 6 && parted; p += 2)
			parted =
				nx * /** @type {number} */ (corners[p]) + ny * /** @type {number} */ (corners[p + 1]) <=
				offset;
		if (parted) return true;
	}
	return false;
}

/**
 * Whether two held triangles' shrunk shapes meet: the two are convex, so they meet unless a line
 * of one parts them.
 *
 * @param {Shapes} shapes
 * @param {number} i
 * @param {number} j
 */
function meet(shapes, i, j) {
	return !parts(shapes, i, j) && !parts(shapes, j, i);
}

/**
 * A grid over a box, whose cells list the live triangles whose shrunk bounds reach them. Its side
 * starts at `side` and halves until the lists fit {@link MIN_PLACES}, or
 * {@link PLACES_PER_TRIANGLE} for each triangle when that is more.
 *
 * @param {Shapes} shapes
 * @param {Box} box
 * @param {number} side
 */
function firstGrid({ bounds, live }, [x0, y0, x1, y1], side) {
	const width = Math.max(x1 - x0, Number.MIN_VALUE);
	const height = Math.max(y1 - y0, Number.MIN_VALUE);
	/** Each live triangle's shrunk bounds as shares of the box. */
	const share = new Float64Array(live.length * 4);
	for (let k = 0; k < live.length; k++) {
		const b = /** @type {number} */ (live[k]) * 4;
		const u0 = /** @type {number} */ (bounds[b]);
		const v0 = /** @type {number} */ (bounds[b + 1]);
		const u1 = /** @type {number} */ (bounds[b + 2]);
		const v1 = /** @type {number} */ (bounds[b + 3]);
		share[k * 4] = (u0 - x0) / width;
		share[k * 4 + 1] = (v0 - y0) / height;
		share[k * 4 + 2] = (u1 - x0) / width;
		share[k * 4 + 3] = (v1 - y0) / height;
	}
	let n = Math.min(GRID_SIDE, Math.max(1, side));
	/** The cell along one side that a share of the box falls in. @param {number} at */
	const cellOf = (at) => Math.min(n - 1, Math.max(0, Math.floor(at * n)));
	/**
	 * Calls a visitor for each cell that each live triangle's bounds reach.
	 *
	 * @param {(cell: number, k: number) => void} visit
	 */
	const each = (visit) => {
		for (let k = 0; k < live.length; k++) {
			const u0 = cellOf(/** @type {number} */ (share[k * 4]));
			const u1 = cellOf(/** @type {number} */ (share[k * 4 + 2]));
			const v1 = cellOf(/** @type {number} */ (share[k * 4 + 3]));
			for (let v = cellOf(/** @type {number} */ (share[k * 4 + 1])); v <= v1; v++)
				for (let u = u0; u <= u1; u++) visit(v * n + u, k);
		}
	};
	const budget = Math.max(MIN_PLACES, PLACES_PER_TRIANGLE * live.length);
	const places = () => {
		let count = 0;
		for (let k = 0; k < share.length; k += 4)
			count +=
				(cellOf(/** @type {number} */ (share[k + 2])) -
					cellOf(/** @type {number} */ (share[k])) +
					1) *
				(cellOf(/** @type {number} */ (share[k + 3])) -
					cellOf(/** @type {number} */ (share[k + 1])) +
					1);
		return count;
	};
	while (n > 1 && places() > budget) n = Math.ceil(n / 2);
	const cells = n * n;
	const starts = new Uint32Array(cells + 1);
	each((cell) => {
		starts[cell + 1] = /** @type {number} */ (starts[cell + 1]) + 1;
	});
	for (let c = 1; c <= cells; c++)
		starts[c] = /** @type {number} */ (starts[c]) + /** @type {number} */ (starts[c - 1]);
	const items = new Int32Array(/** @type {number} */ (starts[cells]));
	const next = starts.slice(0, cells);
	each((cell, k) => {
		items[/** @type {number} */ (next[cell])] = /** @type {number} */ (live[k]);
		next[cell] = /** @type {number} */ (next[cell]) + 1;
	});
	return {
		side: n,
		/** The cell that a point falls in. @param {number} x @param {number} y */
		cellAt: (x, y) => cellOf((y - y0) / height) * n + cellOf((x - x0) / width),
		/** A cell's box. @param {number} c @returns {Box} */
		boxOf: (c) => {
			const u = c % n;
			const v = (c - u) / n;
			return [
				x0 + (u / n) * width,
				y0 + (v / n) * height,
				x0 + ((u + 1) / n) * width,
				y0 + ((v + 1) / n) * height,
			];
		},
		/** The triangles that a cell lists. @param {number} c */
		listOf: (c) =>
			items.subarray(/** @type {number} */ (starts[c]), /** @type {number} */ (starts[c + 1])),
	};
}

/**
 * A box's half along its longer side, and its other half.
 *
 * @param {Box} box
 * @returns {{ alongU: boolean, half: number, low: Box, high: Box }}
 */
function halves([x0, y0, x1, y1]) {
	const alongU = x1 - x0 >= y1 - y0;
	const half = alongU ? (x0 + x1) / 2 : (y0 + y1) / 2;
	return alongU
		? { alongU, half, low: [x0, y0, half, y1], high: [half, y0, x1, y1] }
		: { alongU, half, low: [x0, y0, x1, half], high: [x0, half, x1, y1] };
}

/**
 * For each point, whether a held triangle other than its own holds it by more than
 * {@link INSIDE_MARGIN} from each edge. And for each held triangle, whether it holds such a point,
 * which makes it overlap the point's triangle too.
 *
 * The search starts from a grid over the points, whose cells list the triangles whose shrunk
 * bounds reach them. It halves a cell along its longer side until few points or few triangles are
 * left in it, and keeps for each half the triangles whose shrunk shape meets it. A triangle that
 * holds the whole half settles its points, and two such triangles end the search there. So a pile
 * of corners at one place, which every triangle around it touches but none holds, costs a few
 * halvings rather than a test against each of those triangles.
 *
 * @param {Shapes} shapes
 * @param {Float64Array} px
 * @param {Float64Array} py
 * @param {Int32Array} self Each point's own triangle, which never counts, or -1.
 */
function coveredPoints(shapes, px, py, self) {
	const { held } = shapes;
	const covered = new Uint8Array(px.length);
	const holders = new Uint8Array(held.length);
	/**
	 * Tests the points of a box against its triangles, or halves the box.
	 *
	 * @param {Box} box
	 * @param {Int32Array} points
	 * @param {Int32Array} triangles Indices into `held`.
	 * @param {number} depth
	 */
	const search = (box, points, triangles, depth) => {
		if (points.length <= FEW || triangles.length <= FEW || depth === MAX_DEPTH) {
			for (let a = 0; a < points.length; a++) {
				const p = /** @type {number} */ (points[a]);
				const x = /** @type {number} */ (px[p]);
				const y = /** @type {number} */ (py[p]);
				for (let b = 0; b < triangles.length; b++) {
					const i = /** @type {number} */ (triangles[b]);
					if (held[i] !== self[p] && holds(shapes, i, x, y)) {
						covered[p] = 1;
						holders[i] = 1;
						break;
					}
				}
			}
			return;
		}
		const { alongU, half, low, high } = halves(box);
		const along = alongU ? px : py;
		let lows = 0;
		for (let a = 0; a < points.length; a++)
			if (/** @type {number} */ (along[/** @type {number} */ (points[a])]) < half) lows++;
		const below = new Int32Array(lows);
		const above = new Int32Array(points.length - lows);
		let l = 0;
		let h = 0;
		for (let a = 0; a < points.length; a++) {
			const p = /** @type {number} */ (points[a]);
			if (/** @type {number} */ (along[p]) < half) below[l++] = p;
			else above[h++] = p;
		}
		part(low, below, triangles, depth);
		part(high, above, triangles, depth);
	};
	/**
	 * Keeps the triangles that meet a box, and settles the points that a triangle holding the
	 * whole box covers.
	 *
	 * @param {Box} box
	 * @param {Int32Array} points
	 * @param {Int32Array} triangles
	 * @param {number} depth
	 */
	const part = (box, points, triangles, depth) => {
		if (points.length === 0) return;
		const kept = new Int32Array(triangles.length);
		let count = 0;
		let cover = -1;
		for (let b = 0; b < triangles.length; b++) {
			const i = /** @type {number} */ (triangles[b]);
			const meets = reach(shapes, i, box);
			if (meets === CROSSES) kept[count++] = i;
			else if (meets === HOLDS) {
				if (cover === -1) cover = i;
				else {
					// Of two triangles that hold the whole box, one is not a point's own. The two
					// overlap each other as well.
					for (let a = 0; a < points.length; a++) covered[/** @type {number} */ (points[a])] = 1;
					holders[cover] = holders[i] = 1;
					return;
				}
			}
		}
		let rest = points;
		if (cover !== -1) {
			const own = held[cover];
			rest = new Int32Array(points.length);
			let left = 0;
			for (let a = 0; a < points.length; a++) {
				const p = /** @type {number} */ (points[a]);
				if (self[p] === own) rest[left++] = p;
				else covered[p] = 1;
			}
			if (left < points.length) holders[cover] = 1;
			rest = rest.subarray(0, left);
		}
		search(box, rest, kept.subarray(0, count), depth + 1);
	};
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -Infinity;
	let y1 = -Infinity;
	for (let p = 0; p < px.length; p++) {
		const x = /** @type {number} */ (px[p]);
		const y = /** @type {number} */ (py[p]);
		if (x < x0) x0 = x;
		if (x > x1) x1 = x;
		if (y < y0) y0 = y;
		if (y > y1) y1 = y;
	}
	const grid = firstGrid(shapes, [x0, y0, x1, y1], Math.ceil(Math.sqrt(px.length / FEW)));
	const cells = grid.side * grid.side;
	const starts = new Uint32Array(cells + 1);
	for (let p = 0; p < px.length; p++) {
		const c = grid.cellAt(/** @type {number} */ (px[p]), /** @type {number} */ (py[p]));
		starts[c + 1] = /** @type {number} */ (starts[c + 1]) + 1;
	}
	for (let c = 1; c <= cells; c++)
		starts[c] = /** @type {number} */ (starts[c]) + /** @type {number} */ (starts[c - 1]);
	const items = new Int32Array(px.length);
	const next = starts.slice(0, cells);
	for (let p = 0; p < px.length; p++) {
		const c = grid.cellAt(/** @type {number} */ (px[p]), /** @type {number} */ (py[p]));
		items[/** @type {number} */ (next[c])] = p;
		next[c] = /** @type {number} */ (next[c]) + 1;
	}
	for (let c = 0; c < cells; c++) {
		const first = /** @type {number} */ (starts[c]);
		const end = /** @type {number} */ (starts[c + 1]);
		if (first < end) part(grid.boxOf(c), items.subarray(first, end), grid.listOf(c), 0);
	}
	return { covered, holders };
}

/**
 * The pairs that a box may test for each shape that it keeps before it halves instead: a box whose
 * shapes lie side by side, as slivers that run beside one another do, tests few pairs.
 */
const PAIRS_PER_SHAPE = 32;

/** Room for a triangle clipped by four sides, which adds at most one corner for each side. */
const CLIP_A = new Float64Array(14);
const CLIP_B = new Float64Array(14);

/**
 * The least and greatest values of a direction over the part of a held triangle's shrunk shape that
 * lies within a box, written to `out`, or false when no part does. The part is the shape clipped
 * by each side of the box in turn.
 *
 * @param {Shapes} shapes
 * @param {number} i
 * @param {Box} box
 * @param {number} ax
 * @param {number} ay
 * @param {Float64Array} out
 */
function clippedRange({ corners }, i, box, ax, ay, out) {
	let from = CLIP_A;
	let to = CLIP_B;
	for (let k = 0; k < 6; k++) from[k] = /** @type {number} */ (corners[i * 6 + k]);
	let n = 3;
	// The sides in the box's order keep the values at or past its least u and v, then at or before
	// its greatest.
	for (let side = 0; side < 4 && n > 0; side++) {
		const axis = side & 1;
		const limit = /** @type {number} */ (box[side]);
		const sign = side < 2 ? 1 : -1;
		let m = 0;
		let x = /** @type {number} */ (from[n * 2 - 2]);
		let y = /** @type {number} */ (from[n * 2 - 1]);
		let inside = ((axis === 0 ? x : y) - limit) * sign;
		for (let k = 0; k < n; k++) {
			const nx = /** @type {number} */ (from[k * 2]);
			const ny = /** @type {number} */ (from[k * 2 + 1]);
			const next = ((axis === 0 ? nx : ny) - limit) * sign;
			if (inside >= 0 !== next >= 0) {
				const t = inside / (inside - next);
				to[m * 2] = x + t * (nx - x);
				to[m * 2 + 1] = y + t * (ny - y);
				m++;
			}
			if (next >= 0) {
				to[m * 2] = nx;
				to[m * 2 + 1] = ny;
				m++;
			}
			x = nx;
			y = ny;
			inside = next;
		}
		const swap = from;
		from = to;
		to = swap;
		n = m;
	}
	if (n === 0) return false;
	let lo = Infinity;
	let hi = -Infinity;
	for (let k = 0; k < n; k++) {
		const value =
			ax * /** @type {number} */ (from[k * 2]) + ay * /** @type {number} */ (from[k * 2 + 1]);
		if (value < lo) lo = value;
		if (value > hi) hi = value;
	}
	out[0] = lo;
	out[1] = hi;
	return true;
}

/**
 * The direction across which shapes lie side by side: the one at right angles to their longest
 * edges on the whole, with each edge weighed by its square length. Opposite edges count as one
 * direction, so their angles are doubled before they are added.
 *
 * @param {Shapes} shapes
 * @param {Int32Array} triangles
 * @returns {[number, number]}
 */
function sweepDirection({ corners }, triangles) {
	let cos = 0;
	let sin = 0;
	for (let b = 0; b < triangles.length; b++) {
		const c = /** @type {number} */ (triangles[b]) * 6;
		let dx = 0;
		let dy = 0;
		let longest = -1;
		for (let e = 0; e < 3; e++) {
			const f = (e + 1) % 3;
			const ex =
				/** @type {number} */ (corners[c + f * 2]) - /** @type {number} */ (corners[c + e * 2]);
			const ey =
				/** @type {number} */ (corners[c + f * 2 + 1]) -
				/** @type {number} */ (corners[c + e * 2 + 1]);
			const square = ex * ex + ey * ey;
			if (square > longest) {
				longest = square;
				dx = ex;
				dy = ey;
			}
		}
		cos += dx * dx - dy * dy;
		sin += 2 * dx * dy;
	}
	const angle = Math.atan2(sin, cos) / 2;
	return [-Math.sin(angle), Math.cos(angle)];
}

/**
 * For each held triangle, whether it overlaps another: it is known to, or its shrunk shape meets
 * another's. Two such shapes share points that lie inside each triangle by more than
 * {@link INSIDE_MARGIN}, as two slivers that cross do, though no corner of either lies inside the
 * other.
 *
 * The search starts from a grid over the shapes, whose cells list the shapes whose bounds reach
 * them, most crowded first. A cell keeps the shapes that meet it. A shape that holds the whole cell
 * meets every other one there. Otherwise the cell sorts its shapes' parts by where they lie across
 * the direction that its shapes run along, and tests the pairs whose parts reach past one another.
 * A cell with too many such pairs halves instead, along its longer side. So slivers that run side
 * by side test their neighbours only, and slivers that cross at one place end the search there
 * once the halves are smaller than the slivers are wide.
 *
 * @param {Shapes} shapes
 * @param {Uint8Array} known 1 for each triangle of the mesh already known to overlap another. The
 *   search marks these at the start, and so it tests only pairs that could mark another.
 * @returns {Uint8Array} 1 for each held triangle that overlaps another, by its index in `held`.
 */
function meetingShapes(shapes, known) {
	const { bounds, live, held } = shapes;
	const met = new Uint8Array(held.length);
	for (let i = 0; i < held.length; i++)
		met[i] = /** @type {number} */ (known[/** @type {number} */ (held[i])]);
	const range = new Float64Array(2);
	/**
	 * Marks the shapes of a box that meet another, or halves the box.
	 *
	 * @param {Box} box
	 * @param {Int32Array} triangles
	 * @param {number} depth
	 */
	const search = (box, triangles, depth) => {
		if (triangles.every((i) => met[i] === 1)) return;
		const kept = new Int32Array(triangles.length);
		let count = 0;
		let cover = -1;
		let fresh = false;
		for (let b = 0; b < triangles.length; b++) {
			const i = /** @type {number} */ (triangles[b]);
			const meets = reach(shapes, i, box);
			if (meets === MISSES) continue;
			if (met[i] === 0) fresh = true;
			if (meets === CROSSES) kept[count++] = i;
			else if (cover === -1) cover = i;
			else {
				// Two shapes that hold the whole box meet each other and every shape in it.
				met[i] = met[cover] = 1;
				for (let a = b + 1; a < triangles.length; a++) {
					const j = /** @type {number} */ (triangles[a]);
					if (reach(shapes, j, box) !== MISSES) met[j] = 1;
				}
				for (let a = 0; a < count; a++) met[/** @type {number} */ (kept[a])] = 1;
				return;
			}
		}
		if (!fresh) return;
		if (cover !== -1) {
			if (count === 0) return;
			met[cover] = 1;
			for (let a = 0; a < count; a++) met[/** @type {number} */ (kept[a])] = 1;
			return;
		}
		if (count < 2) return;
		const [ax, ay] = sweepDirection(shapes, kept.subarray(0, count));
		const lo = new Float64Array(count);
		const hi = new Float64Array(count);
		/** @type {number[]} */
		const order = [];
		for (let a = 0; a < count; a++) {
			if (!clippedRange(shapes, /** @type {number} */ (kept[a]), box, ax, ay, range)) continue;
			lo[a] = /** @type {number} */ (range[0]);
			hi[a] = /** @type {number} */ (range[1]);
			order.push(a);
		}
		order.sort((p, q) => /** @type {number} */ (lo[p]) - /** @type {number} */ (lo[q]));
		const budget =
			depth === MAX_DEPTH || order.length <= FEW ? Infinity : PAIRS_PER_SHAPE * order.length;
		let pairs = 0;
		for (let a = 0; a < order.length; a++) {
			const p = /** @type {number} */ (order[a]);
			const end = /** @type {number} */ (hi[p]);
			const i = /** @type {number} */ (kept[p]);
			for (let b = a + 1; b < order.length; b++) {
				const q = /** @type {number} */ (order[b]);
				if (/** @type {number} */ (lo[q]) >= end) break;
				if (++pairs > budget) {
					const { low, high } = halves(box);
					const rest = kept.subarray(0, count);
					search(low, rest, depth + 1);
					search(high, rest, depth + 1);
					return;
				}
				const j = /** @type {number} */ (kept[q]);
				if ((met[i] === 0 || met[j] === 0) && meet(shapes, i, j)) met[i] = met[j] = 1;
			}
		}
	};
	if (live.length < 2) return met;
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -Infinity;
	let y1 = -Infinity;
	for (const i of live) {
		x0 = Math.min(x0, /** @type {number} */ (bounds[i * 4]));
		y0 = Math.min(y0, /** @type {number} */ (bounds[i * 4 + 1]));
		x1 = Math.max(x1, /** @type {number} */ (bounds[i * 4 + 2]));
		y1 = Math.max(y1, /** @type {number} */ (bounds[i * 4 + 3]));
	}
	const grid = firstGrid(shapes, [x0, y0, x1, y1], Math.ceil(Math.sqrt(live.length / FEW)));
	/** @type {number[]} */
	const crowded = [];
	for (let c = 0; c < grid.side * grid.side; c++) if (grid.listOf(c).length > 1) crowded.push(c);
	crowded.sort((a, b) => grid.listOf(b).length - grid.listOf(a).length);
	for (const c of crowded) search(grid.boxOf(c), grid.listOf(c), 0);
	return met;
}

/**
 * The corners of a mesh that lie inside another of its triangles, and the triangles that overlap
 * another: a corner or the middle of one lies inside the other, or the two cross. Triangles without
 * area neither hold nor count as such a point.
 *
 * Triangles with the same corners, such as those of charts stacked on one place, overlap one
 * another, and the search holds one of them. Each place that corners share is tested once. These
 * keep the search short for a mesh whose every face maps to the same square.
 *
 * @param {Float64Array} uvs Six values for each triangle.
 * @param {Uint8Array} flat 1 for each triangle without area.
 */
function overlaps(uvs, flat) {
	const triangles = flat.length;
	/** The first triangle with the same corners as each triangle. */
	const first = firstEqual(sortedCorners(uvs), 6);
	/** 1 for each triangle that another has the same corners as. */
	const twinned = new Uint8Array(triangles);
	/** @type {number[]} */
	const held = [];
	for (let t = 0; t < triangles; t++) {
		if (flat[t]) continue;
		const f = /** @type {number} */ (first[t]);
		if (f === t) held.push(t);
		else twinned[t] = twinned[f] = 1;
	}
	/** The first corner at each corner's place. */
	const place = firstEqual(uvs, 2);
	/** The point that tests each place, and then each middle of a triangle that no twin covers. */
	const pointOf = new Int32Array(place.length).fill(-1);
	const middleOf = new Int32Array(triangles).fill(-1);
	let points = 0;
	for (let t = 0; t < triangles; t++) {
		if (flat[t]) continue;
		for (let c = t * 3; c < t * 3 + 3; c++) {
			const p = /** @type {number} */ (place[c]);
			if (pointOf[p] === -1) pointOf[p] = points++;
		}
	}
	for (let t = 0; t < triangles; t++) if (!flat[t] && !twinned[t]) middleOf[t] = points++;
	const px = new Float64Array(points);
	const py = new Float64Array(points);
	// A corner lies on the edges of its own triangles, never inside them, so it leaves none out.
	const self = new Int32Array(points).fill(-1);
	for (let c = 0; c < place.length; c++) {
		const p = /** @type {number} */ (pointOf[c]);
		if (p === -1) continue;
		px[p] = /** @type {number} */ (uvs[c * 2]);
		py[p] = /** @type {number} */ (uvs[c * 2 + 1]);
	}
	for (let t = 0; t < triangles; t++) {
		const p = /** @type {number} */ (middleOf[t]);
		if (p === -1) continue;
		px[p] = middle(uvs, t * 6);
		py[p] = middle(uvs, t * 6 + 1);
		self[p] = t;
	}
	const shapes = shapesOf(uvs, held);
	const { covered, holders } = coveredPoints(shapes, px, py, self);
	/** 1 for each triangle that overlaps another. */
	const over = new Uint8Array(triangles);
	for (let i = 0; i < held.length; i++) if (holders[i]) over[/** @type {number} */ (held[i])] = 1;
	let cornersInside = 0;
	for (let t = 0; t < triangles; t++) {
		if (flat[t]) continue;
		if (twinned[t]) over[t] = 1;
		for (let c = t * 3; c < t * 3 + 3; c++)
			if (covered[/** @type {number} */ (pointOf[/** @type {number} */ (place[c])])]) {
				cornersInside++;
				over[t] = 1;
			}
		const m = /** @type {number} */ (middleOf[t]);
		if (m !== -1 && covered[m]) over[t] = 1;
	}
	const met = meetingShapes(shapes, over);
	let overlapping = 0;
	for (let i = 0; i < held.length; i++) if (met[i]) over[/** @type {number} */ (held[i])] = 1;
	for (let t = 0; t < triangles; t++) overlapping += /** @type {number} */ (over[t]);
	return { cornersInside, overlapping };
}

/**
 * The audit of one mesh's set, or null for a mesh without it.
 *
 * @param {Mesh} mesh
 * @param {string} name
 * @param {number} set
 * @returns {UvMesh | null}
 */
function auditMesh(mesh, name, set) {
	const read = meshTriangles(mesh, set);
	if (!read) return null;
	const { uvs, flat } = read;
	const triangles = flat.length;
	/** @type {{ min: [number, number], max: [number, number] }} */
	const bounds = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] };
	let outside = 0;
	let collapsed = 0;
	let area = 0;
	for (let t = 0; t < triangles; t++) {
		const k = t * 6;
		let out = false;
		for (let c = 0; c < 6; c += 2) {
			const u = /** @type {number} */ (uvs[k + c]);
			const v = /** @type {number} */ (uvs[k + c + 1]);
			if (u < bounds.min[0]) bounds.min[0] = u;
			if (v < bounds.min[1]) bounds.min[1] = v;
			if (u > bounds.max[0]) bounds.max[0] = u;
			if (v > bounds.max[1]) bounds.max[1] = v;
			if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) out = true;
		}
		if (out) outside++;
		const ax = /** @type {number} */ (uvs[k]);
		const ay = /** @type {number} */ (uvs[k + 1]);
		const bx = /** @type {number} */ (uvs[k + 2]);
		const by = /** @type {number} */ (uvs[k + 3]);
		const cx = /** @type {number} */ (uvs[k + 4]);
		const cy = /** @type {number} */ (uvs[k + 5]);
		area += Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
		collapsed += /** @type {number} */ (flat[t]);
	}
	if (triangles === 0) bounds.min = bounds.max = [0, 0];
	const { cornersInside, overlapping } =
		triangles === 0 ? { cornersInside: 0, overlapping: 0 } : overlaps(uvs, flat);
	return {
		name,
		nodes: mesh
			.listParents()
			.filter((parent) => parent.propertyType === 'Node')
			.map((node) => /** @type {any} */ (node).getName()),
		triangles,
		bounds,
		outside,
		collapsed,
		corners: triangles * 3,
		cornersInside,
		overlapping,
		area,
	};
}

/**
 * A mesh's share of faulty triangles, by which the report orders the meshes.
 *
 * @param {UvMesh} mesh
 * @param {number} set
 */
const faultShare = (mesh, set) =>
	mesh.triangles === 0
		? 0
		: (mesh.collapsed + mesh.overlapping + (set === 1 ? mesh.outside : 0)) / mesh.triangles;

/**
 * Audits a model's set of texture coordinates.
 *
 * @param {Document} doc
 * @param {string} model The model's path, for the report.
 * @param {0 | 1} set
 * @param {boolean} strict
 * @returns {UvAuditReport}
 */
export function auditUvs(doc, model, set, strict) {
	/** @type {UvMesh[]} */
	const meshes = [];
	/** @type {string[]} */
	const missing = [];
	doc
		.getRoot()
		.listMeshes()
		.forEach((mesh, index) => {
			if (!mesh.listPrimitives().some((p) => TRIANGLE_MODES.has(p.getMode()))) return;
			const name = mesh.getName() || `mesh ${index}`;
			const audit = auditMesh(mesh, name, set);
			if (audit) meshes.push(audit);
			else missing.push(name);
		});
	meshes.sort(
		(a, b) =>
			faultShare(b, set) - faultShare(a, set) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
	);
	const totals = { triangles: 0, outside: 0, collapsed: 0, overlapping: 0 };
	for (const mesh of meshes) {
		totals.triangles += mesh.triangles;
		totals.outside += mesh.outside;
		totals.collapsed += mesh.collapsed;
		totals.overlapping += mesh.overlapping;
	}
	const fails = totals.collapsed > 0 || totals.overlapping > 0 || (set === 1 && totals.outside > 0);
	return { model, set, meshes, missing, totals, strict, pass: !(strict && fails) };
}

/** @param {number} part @param {number} whole */
const percent = (part, whole) => `${whole === 0 ? '0.0' : ((100 * part) / whole).toFixed(1)}%`;

/** @param {number} value */
const shown = (value) => String(Number(value.toPrecision(4)));

/** @param {number} n */
const whole = (n) => n.toLocaleString('en-US');

/** @param {number} n */
const triangleCount = (n) => `${whole(n)} triangle${n === 1 ? '' : 's'}`;

/**
 * The printed lines of the report.
 *
 * @param {UvAuditReport} report
 * @returns {string[]}
 */
export function uvAuditLines(report) {
	const set = `TEXCOORD_${report.set}`;
	const { totals } = report;
	const lines = [
		`${shownPath(report.model)}: ${set} of ${counted(report.meshes.length, 'mesh', 'meshes')}, ${triangleCount(totals.triangles)}: ${whole(totals.collapsed)} without area, ${whole(totals.overlapping)} overlapping, ${whole(totals.outside)} with a corner outside 0 to 1`,
	];
	for (const mesh of report.meshes) {
		// The nodes that draw a mesh name it when their names differ from the mesh's.
		const nodes = mesh.nodes.every((node) => node === mesh.name)
			? ''
			: ` (${mesh.nodes.slice(0, 3).join(', ')}${mesh.nodes.length > 3 ? ', ...' : ''})`;
		lines.push(
			`  ${mesh.name}${nodes}: ${triangleCount(mesh.triangles)}, u ${shown(mesh.bounds.min[0])} to ${shown(mesh.bounds.max[0])}, v ${shown(mesh.bounds.min[1])} to ${shown(mesh.bounds.max[1])}; ${whole(mesh.collapsed)} without area (${percent(mesh.collapsed, mesh.triangles)}); ${whole(mesh.overlapping)} overlapping, ${percent(mesh.cornersInside, mesh.corners)} of corners inside another triangle; ${whole(mesh.outside)} outside 0 to 1; area ${shown(mesh.area)} of the unit square`,
		);
	}
	if (report.missing.length > 0) lines.push(`  without ${set}: ${report.missing.join(', ')}`);
	if (report.strict)
		lines.push(
			report.pass
				? 'strict: passes'
				: `strict: fails, ${[
						totals.collapsed > 0 && `${triangleCount(totals.collapsed)} without area`,
						totals.overlapping > 0 && `${whole(totals.overlapping)} overlapping`,
						report.set === 1 &&
							totals.outside > 0 &&
							`${whole(totals.outside)} with a corner outside 0 to 1`,
					]
						.filter(Boolean)
						.join(', ')}`,
		);
	return lines;
}

/**
 * Runs the command, and returns its exit code.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const { input, set, strict, report, help } = parseUvAuditArgs(args);
	if (help) {
		console.log(HELP);
		return 0;
	}
	let result;
	try {
		result = auditUvs(await readModelToInspect(await glTFIO(), input), input, set, strict);
	} catch (error) {
		console.error(`${shownPath(input)}: ${error instanceof Error ? error.message : String(error)}`);
		return 1;
	}
	console.log(uvAuditLines(result).join('\n'));
	if (report) {
		mkdirSync(dirname(report), { recursive: true });
		writeFileSync(report, `${JSON.stringify(result, null, '\t')}\n`);
		console.log(`report written to ${shownPath(report)}`);
	}
	return result.pass ? 0 : 1;
}
