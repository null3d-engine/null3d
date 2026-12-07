// null3d assets uv-audit: measures one set of a model's texture coordinates, mesh by mesh, as a
// light map reads them: their bounds, the triangles past 0 to 1, the triangles that have no area,
// the triangles that lie over another triangle of the same mesh, and the area that they cover.
// Nothing is written but the report.
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, resolve } from 'node:path';
import { readArguments, UsageError } from '../args.js';
import { counted, shownPath } from '../text.js';
import {
	collapsedTriangle,
	drawnCorners,
	SIXTEEN_BIT_STEP,
	TRIANGLE_MODES,
	vertexUvs,
} from './mesh-reader.js';
import { glTFIO, readModel } from './pipeline.js';

/** @import { Document, Mesh } from '@gltf-transform/core' */

const OPTIONS = /** @type {const} */ ({
	set: { type: 'string', default: '1' },
	strict: { type: 'boolean', default: false },
	report: { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli assets uv-audit <model.glb|model.gltf> [options]

Measures one set of a model's texture coordinates, mesh by mesh, as a light map reads them: as the
file stores them, with no texture transform. For each mesh it gives the set's bounds, the
triangles with a corner outside 0 to 1, the triangles whose coordinates have no area, the share of
corners that lie inside another triangle of the same mesh, and the area that the triangles cover.
The meshes with the most faults come first.

A triangle has no area when the cross product of its edges is at most 1e-5 of its longest edge,
squared: the engine's light map check. A triangle overlaps when one of its corners or its middle
lies inside another triangle of the mesh by more than one 16-bit step, 1/65,535. Points and lines
are left out.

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
 * @property {number} overlapping The triangles with a corner or their middle inside another
 *   triangle of the mesh.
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
 * The triangles of a mesh in one set, six values each, without those that name one vertex twice,
 * or null for a mesh without the set.
 *
 * @param {Mesh} mesh
 * @param {number} set
 */
function meshTriangles(mesh, set) {
	/** @type {number[]} */
	const uvs = [];
	let found = false;
	for (const prim of mesh.listPrimitives()) {
		if (!TRIANGLE_MODES.has(prim.getMode())) continue;
		const values = vertexUvs(prim, set);
		if (!values) continue;
		found = true;
		const corners = drawnCorners(prim);
		for (let t = 0; t + 2 < corners.length; t += 3) {
			const a = /** @type {number} */ (corners[t]);
			const b = /** @type {number} */ (corners[t + 1]);
			const c = /** @type {number} */ (corners[t + 2]);
			if (a === b || b === c || a === c) continue;
			for (const v of [a, b, c])
				uvs.push(/** @type {number} */ (values[v * 2]), /** @type {number} */ (values[v * 2 + 1]));
		}
	}
	return found ? Float64Array.from(uvs) : null;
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

/** The most cells along a side of the grid that the search starts from. */
const GRID_SIDE = 1024;

/**
 * The places in cells that the search's grid may hold for each triangle, past which its cells
 * grow: a mesh of large triangles over one another, such as one whose every face maps to the whole
 * texture, would otherwise fill a fine grid.
 */
const PLACES_PER_TRIANGLE = 16;

/** The places that the search's grid may hold for any mesh, 64 MB of them. */
const MIN_PLACES = 2 ** 24;

/**
 * The deepest that the search halves a box. Past it, a box a few billionths of the set's bounds
 * across tests each of its points against each of its triangles.
 */
const MAX_DEPTH = 64;

/** The points or triangles at or below which a box tests each point against each triangle. */
const FEW = 8;

/**
 * Writes a triangle's edges into `lines` at `at` as lines whose value at a point is its distance
 * from the edge, positive inside: three values for each edge, its unit normal and its offset.
 * Returns false when no point lies inside the triangle by more than {@link INSIDE_MARGIN}, which
 * is so when the circle that fits inside it is no wider than that.
 *
 * @param {Float64Array} uvs
 * @param {number} k The triangle's first value.
 * @param {Float64Array} lines
 * @param {number} at
 */
function edgeLines(uvs, k, lines, at) {
	const ax = /** @type {number} */ (uvs[k]);
	const ay = /** @type {number} */ (uvs[k + 1]);
	const bx = /** @type {number} */ (uvs[k + 2]);
	const by = /** @type {number} */ (uvs[k + 3]);
	const cx = /** @type {number} */ (uvs[k + 4]);
	const cy = /** @type {number} */ (uvs[k + 5]);
	const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
	const sign = Math.sign(cross);
	let perimeter = 0;
	const corners = [ax, ay, bx, by, cx, cy, ax, ay];
	for (let e = 0; e < 3; e++) {
		const x0 = /** @type {number} */ (corners[e * 2]);
		const y0 = /** @type {number} */ (corners[e * 2 + 1]);
		const dx = /** @type {number} */ (corners[e * 2 + 2]) - x0;
		const dy = /** @type {number} */ (corners[e * 2 + 3]) - y0;
		const length = Math.sqrt(dx * dx + dy * dy);
		perimeter += length;
		const nx = (-dy * sign) / length;
		const ny = (dx * sign) / length;
		lines[at + e * 3] = nx;
		lines[at + e * 3 + 1] = ny;
		lines[at + e * 3 + 2] = nx * x0 + ny * y0;
	}
	return Math.abs(cross) / perimeter > INSIDE_MARGIN;
}

/**
 * For each point, whether it lies inside one of the held triangles other than its own by more
 * than {@link INSIDE_MARGIN} from each edge.
 *
 * The search starts from a grid over the points, whose cells list the triangles whose bounds reach
 * them. It halves a cell along its longer side until few points or few triangles are left in it,
 * and keeps for each half the triangles that may hold one of its points. A triangle that holds the
 * whole half covers its points, and two such triangles end the search there. So a pile of corners
 * at one place, which every triangle around it touches but none holds, costs a few halvings rather
 * than a test against each of those triangles.
 *
 * @param {Float64Array} uvs Six values for each triangle.
 * @param {number[]} held The triangles that may hold the points.
 * @param {Float64Array} px
 * @param {Float64Array} py
 * @param {Int32Array} self Each point's own triangle, which never counts, or -1.
 */
function coveredPoints(uvs, held, px, py, self) {
	const lines = new Float64Array(held.length * 9);
	/** Each held triangle's bounds: least u and v, then greatest. */
	const bounds = new Float64Array(held.length * 4);
	/** @type {number[]} */
	const live = [];
	for (let i = 0; i < held.length; i++) {
		const k = /** @type {number} */ (held[i]) * 6;
		if (!edgeLines(uvs, k, lines, i * 9)) continue;
		live.push(i);
		const au = /** @type {number} */ (uvs[k]);
		const av = /** @type {number} */ (uvs[k + 1]);
		const bu = /** @type {number} */ (uvs[k + 2]);
		const bv = /** @type {number} */ (uvs[k + 3]);
		const cu = /** @type {number} */ (uvs[k + 4]);
		const cv = /** @type {number} */ (uvs[k + 5]);
		bounds[i * 4] = Math.min(au, bu, cu);
		bounds[i * 4 + 1] = Math.min(av, bv, cv);
		bounds[i * 4 + 2] = Math.max(au, bu, cu);
		bounds[i * 4 + 3] = Math.max(av, bv, cv);
	}
	const covered = new Uint8Array(px.length);
	/**
	 * Whether the held triangle at `i` holds a point.
	 *
	 * @param {number} i
	 * @param {number} x
	 * @param {number} y
	 */
	const holds = (i, x, y) => {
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
	};
	/**
	 * How the held triangle at `i` meets a box: 0 when it holds none of its points, 2 when it holds
	 * all of them, and 1 otherwise. A triangle within the box holds some of its points, and one
	 * whose bounds miss the box holds none. Otherwise the lines' values over the box are least and
	 * most at its corners.
	 *
	 * @param {number} i
	 * @param {number} x0
	 * @param {number} y0
	 * @param {number} x1
	 * @param {number} y1
	 */
	const reach = (i, x0, y0, x1, y1) => {
		const b = i * 4;
		const u0 = /** @type {number} */ (bounds[b]);
		const v0 = /** @type {number} */ (bounds[b + 1]);
		const u1 = /** @type {number} */ (bounds[b + 2]);
		const v1 = /** @type {number} */ (bounds[b + 3]);
		if (u1 < x0 || u0 > x1 || v1 < y0 || v0 > y1) return 0;
		if (u0 >= x0 && u1 <= x1 && v0 >= y0 && v1 <= y1) return 1;
		const k = i * 9;
		let all = true;
		for (let e = k; e < k + 9; e += 3) {
			const nx = /** @type {number} */ (lines[e]);
			const ny = /** @type {number} */ (lines[e + 1]);
			const offset = /** @type {number} */ (lines[e + 2]);
			const most = nx * (nx > 0 ? x1 : x0) + ny * (ny > 0 ? y1 : y0) - offset;
			if (most <= INSIDE_MARGIN) return 0;
			if (nx * (nx > 0 ? x0 : x1) + ny * (ny > 0 ? y0 : y1) - offset <= INSIDE_MARGIN) all = false;
		}
		return all ? 2 : 1;
	};
	/**
	 * Tests the points of a box against its triangles, or halves the box.
	 *
	 * @param {number} x0
	 * @param {number} y0
	 * @param {number} x1
	 * @param {number} y1
	 * @param {Int32Array} points
	 * @param {Int32Array} triangles Indices into `held`.
	 * @param {number} depth
	 */
	const search = (x0, y0, x1, y1, points, triangles, depth) => {
		if (points.length <= FEW || triangles.length <= FEW || depth === MAX_DEPTH) {
			for (let a = 0; a < points.length; a++) {
				const p = /** @type {number} */ (points[a]);
				const x = /** @type {number} */ (px[p]);
				const y = /** @type {number} */ (py[p]);
				for (let b = 0; b < triangles.length; b++) {
					const i = /** @type {number} */ (triangles[b]);
					if (held[i] !== self[p] && holds(i, x, y)) {
						covered[p] = 1;
						break;
					}
				}
			}
			return;
		}
		const alongU = x1 - x0 >= y1 - y0;
		const half = alongU ? (x0 + x1) / 2 : (y0 + y1) / 2;
		const along = alongU ? px : py;
		let low = 0;
		for (let a = 0; a < points.length; a++)
			if (/** @type {number} */ (along[/** @type {number} */ (points[a])]) < half) low++;
		const lows = new Int32Array(low);
		const highs = new Int32Array(points.length - low);
		let l = 0;
		let h = 0;
		for (let a = 0; a < points.length; a++) {
			const p = /** @type {number} */ (points[a]);
			if (/** @type {number} */ (along[p]) < half) lows[l++] = p;
			else highs[h++] = p;
		}
		if (alongU) {
			part(x0, y0, half, y1, lows, triangles, depth);
			part(half, y0, x1, y1, highs, triangles, depth);
		} else {
			part(x0, y0, x1, half, lows, triangles, depth);
			part(x0, half, x1, y1, highs, triangles, depth);
		}
	};
	/**
	 * Keeps the triangles that meet one half of a box, and settles the points that a triangle
	 * holding the whole half covers.
	 *
	 * @param {number} x0
	 * @param {number} y0
	 * @param {number} x1
	 * @param {number} y1
	 * @param {Int32Array} points
	 * @param {Int32Array} triangles
	 * @param {number} depth
	 */
	const part = (x0, y0, x1, y1, points, triangles, depth) => {
		if (points.length === 0) return;
		const kept = new Int32Array(triangles.length);
		let count = 0;
		let cover = -1;
		for (let b = 0; b < triangles.length; b++) {
			const i = /** @type {number} */ (triangles[b]);
			const meets = reach(i, x0, y0, x1, y1);
			if (meets === 1) kept[count++] = i;
			else if (meets === 2) {
				if (cover === -1) cover = i;
				else {
					// Of two triangles that hold the whole box, one is not a point's own.
					for (let a = 0; a < points.length; a++) covered[/** @type {number} */ (points[a])] = 1;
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
			rest = rest.subarray(0, left);
		}
		search(x0, y0, x1, y1, rest, kept.subarray(0, count), depth + 1);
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
	const width = Math.max(x1 - x0, Number.MIN_VALUE);
	const height = Math.max(y1 - y0, Number.MIN_VALUE);
	let side = Math.min(GRID_SIDE, Math.max(1, Math.ceil(Math.sqrt(px.length / FEW))));
	/**
	 * The cell along one side of the grid that a value falls in.
	 *
	 * @param {number} value
	 * @param {number} start
	 * @param {number} span
	 */
	const cellOf = (value, start, span) =>
		Math.min(side - 1, Math.max(0, Math.floor(((value - start) / span) * side)));
	/**
	 * Calls `visit` with each cell that a held triangle's bounds reach.
	 *
	 * @param {number} i
	 * @param {(cell: number) => void} visit
	 */
	const cellsOf = (i, visit) => {
		const b = i * 4;
		const u1 = cellOf(/** @type {number} */ (bounds[b + 2]), x0, width);
		const v1 = cellOf(/** @type {number} */ (bounds[b + 3]), y0, height);
		for (let v = cellOf(/** @type {number} */ (bounds[b + 1]), y0, height); v <= v1; v++)
			for (let u = cellOf(/** @type {number} */ (bounds[b]), x0, width); u <= u1; u++)
				visit(v * side + u);
	};
	const budget = Math.max(MIN_PLACES, PLACES_PER_TRIANGLE * live.length);
	const places = () => {
		let count = 0;
		for (const i of live) {
			const b = i * 4;
			count +=
				(cellOf(/** @type {number} */ (bounds[b + 2]), x0, width) -
					cellOf(/** @type {number} */ (bounds[b]), x0, width) +
					1) *
				(cellOf(/** @type {number} */ (bounds[b + 3]), y0, height) -
					cellOf(/** @type {number} */ (bounds[b + 1]), y0, height) +
					1);
		}
		return count;
	};
	while (side > 1 && places() > budget) side = Math.ceil(side / 2);
	const cells = side * side;
	/**
	 * The items of each cell in one array, with each cell's first item at its start.
	 *
	 * @param {number} count
	 * @param {(fill: (item: number, cell: number) => void) => void} each Calls `fill` with each
	 *   item and a cell it lies in.
	 */
	const listed = (count, each) => {
		const starts = new Uint32Array(cells + 1);
		each((_, cell) => {
			starts[cell + 1] = /** @type {number} */ (starts[cell + 1]) + 1;
		});
		for (let c = 1; c <= cells; c++)
			starts[c] = /** @type {number} */ (starts[c]) + /** @type {number} */ (starts[c - 1]);
		const items = new Int32Array(/** @type {number} */ (starts[cells]));
		const next = starts.slice(0, cells);
		each((item, cell) => {
			items[/** @type {number} */ (next[cell])] = item;
			next[cell] = /** @type {number} */ (next[cell]) + 1;
		});
		return { starts, items, count };
	};
	const triangles = listed(live.length, (fill) => {
		for (const i of live) cellsOf(i, (cell) => fill(i, cell));
	});
	const points = listed(px.length, (fill) => {
		for (let p = 0; p < px.length; p++)
			fill(
				p,
				cellOf(/** @type {number} */ (py[p]), y0, height) * side +
					cellOf(/** @type {number} */ (px[p]), x0, width),
			);
	});
	for (let c = 0; c < cells; c++) {
		const first = /** @type {number} */ (points.starts[c]);
		const end = /** @type {number} */ (points.starts[c + 1]);
		if (first === end) continue;
		const u = c % side;
		const v = (c - u) / side;
		part(
			x0 + (u / side) * width,
			y0 + (v / side) * height,
			x0 + ((u + 1) / side) * width,
			y0 + ((v + 1) / side) * height,
			points.items.subarray(first, end),
			triangles.items.subarray(
				/** @type {number} */ (triangles.starts[c]),
				/** @type {number} */ (triangles.starts[c + 1]),
			),
			0,
		);
	}
	return covered;
}

/**
 * The corners and triangles of a mesh that lie inside another of its triangles. Triangles without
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
	const covered = coveredPoints(uvs, held, px, py, self);
	let cornersInside = 0;
	let overlapping = 0;
	for (let t = 0; t < triangles; t++) {
		if (flat[t]) continue;
		let over = twinned[t] === 1;
		for (let c = t * 3; c < t * 3 + 3; c++)
			if (covered[/** @type {number} */ (pointOf[/** @type {number} */ (place[c])])]) {
				cornersInside++;
				over = true;
			}
		const m = /** @type {number} */ (middleOf[t]);
		if (!over && m !== -1 && covered[m]) over = true;
		if (over) overlapping++;
	}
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
	const uvs = meshTriangles(mesh, set);
	if (!uvs) return null;
	const triangles = uvs.length / 6;
	/** @type {{ min: [number, number], max: [number, number] }} */
	const bounds = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] };
	const flat = new Uint8Array(triangles);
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
		if (collapsedTriangle(ax, ay, bx, by, cx, cy)) {
			flat[t] = 1;
			collapsed++;
		}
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
		result = auditUvs(await readModel(await glTFIO(), input), input, set, strict);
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
