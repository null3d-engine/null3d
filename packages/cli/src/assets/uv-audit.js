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
 * True when a point lies inside a triangle by more than {@link INSIDE_MARGIN} from each edge.
 *
 * @param {Float64Array} uvs
 * @param {number} t The triangle's first value.
 * @param {number} px
 * @param {number} py
 */
function inside(uvs, t, px, py) {
	const ax = /** @type {number} */ (uvs[t]);
	const ay = /** @type {number} */ (uvs[t + 1]);
	const bx = /** @type {number} */ (uvs[t + 2]);
	const by = /** @type {number} */ (uvs[t + 3]);
	const cx = /** @type {number} */ (uvs[t + 4]);
	const cy = /** @type {number} */ (uvs[t + 5]);
	const sign = Math.sign((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
	return (
		edgeDistance(ax, ay, bx, by, px, py) * sign > INSIDE_MARGIN &&
		edgeDistance(bx, by, cx, cy, px, py) * sign > INSIDE_MARGIN &&
		edgeDistance(cx, cy, ax, ay, px, py) * sign > INSIDE_MARGIN
	);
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

/**
 * The distance from the line through an edge to a point, positive on the edge's left.
 *
 * @param {number} x0
 * @param {number} y0
 * @param {number} x1
 * @param {number} y1
 * @param {number} px
 * @param {number} py
 */
function edgeDistance(x0, y0, x1, y1, px, py) {
	const dx = x1 - x0;
	const dy = y1 - y0;
	return (dx * (py - y0) - dy * (px - x0)) / Math.sqrt(dx * dx + dy * dy);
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

/** The most cells a side of the search grid has. */
const GRID_SIDE = 1024;

/**
 * The places in cells that the search grid may hold for each triangle, past which its cells grow:
 * a mesh of large triangles over one another, such as one whose every face maps to the whole
 * texture, would otherwise fill a fine grid.
 */
const PLACES_PER_TRIANGLE = 16;

/** The places that the search grid may hold for any mesh, 64 MB of them. */
const MIN_PLACES = 2 ** 24;

/**
 * A grid over a set's bounds.
 *
 * @typedef {object} Grid
 * @property {number} side The cells along each side.
 * @property {number} u0
 * @property {number} v0
 * @property {number} width
 * @property {number} height
 */

/**
 * The cell along one side of a grid that a value falls in.
 *
 * @param {number} value
 * @param {number} start
 * @param {number} span
 * @param {number} side
 */
const cellOf = (value, start, span, side) =>
	Math.min(side - 1, Math.max(0, Math.floor(((value - start) / span) * side)));

/** The u range of a triangle's slice, which {@link clipEdge} widens. */
const slice = new Float64Array(2);

/**
 * Widens {@link slice} by the part of an edge that lies from `lo` to `hi` in v.
 *
 * @param {number} pu
 * @param {number} pv
 * @param {number} qu
 * @param {number} qv
 * @param {number} lo
 * @param {number} hi
 */
function clipEdge(pu, pv, qu, qv, lo, hi) {
	let t0 = 0;
	let t1 = 1;
	if (pv === qv) {
		if (pv < lo || pv > hi) return;
	} else {
		const tl = (lo - pv) / (qv - pv);
		const th = (hi - pv) / (qv - pv);
		t0 = Math.max(0, Math.min(tl, th));
		t1 = Math.min(1, Math.max(tl, th));
		if (t0 > t1) return;
	}
	const ua = pu + (qu - pu) * t0;
	const ub = pu + (qu - pu) * t1;
	slice[0] = Math.min(/** @type {number} */ (slice[0]), ua, ub);
	slice[1] = Math.max(/** @type {number} */ (slice[1]), ua, ub);
}

/**
 * Calls `visit` with each row of a grid that a triangle reaches, and the first and last cells of
 * the row that its area reaches, so a long thin triangle across the grid takes few cells.
 *
 * @param {Float64Array} uvs
 * @param {number} k The triangle's first value.
 * @param {Grid} grid
 * @param {(row: number, first: number, last: number) => void} visit
 */
function rowSpans(uvs, k, grid, visit) {
	const { side, u0, v0, width, height } = grid;
	const ax = /** @type {number} */ (uvs[k]);
	const ay = /** @type {number} */ (uvs[k + 1]);
	const bx = /** @type {number} */ (uvs[k + 2]);
	const by = /** @type {number} */ (uvs[k + 3]);
	const cx = /** @type {number} */ (uvs[k + 4]);
	const cy = /** @type {number} */ (uvs[k + 5]);
	const vmin = Math.min(ay, by, cy);
	const vmax = Math.max(ay, by, cy);
	const last = cellOf(vmax, v0, height, side);
	for (let y = cellOf(vmin, v0, height, side); y <= last; y++) {
		const lo = Math.max(vmin, v0 + (y / side) * height);
		const hi = Math.min(vmax, v0 + ((y + 1) / side) * height);
		slice[0] = Infinity;
		slice[1] = -Infinity;
		clipEdge(ax, ay, bx, by, lo, hi);
		clipEdge(bx, by, cx, cy, lo, hi);
		clipEdge(cx, cy, ax, ay, lo, hi);
		// A row that rounding leaves outside the triangle takes the triangle's whole width.
		const umin = slice[0] === Infinity ? Math.min(ax, bx, cx) : /** @type {number} */ (slice[0]);
		const umax = slice[1] === -Infinity ? Math.max(ax, bx, cx) : /** @type {number} */ (slice[1]);
		visit(y, cellOf(umin, u0, width, side), cellOf(umax, u0, width, side));
	}
}

/**
 * A search for the triangles that hold a point: a grid over the set's bounds whose cells list the
 * triangles whose area reaches them. Its cells grow until the lists fit {@link MIN_PLACES}, or
 * {@link PLACES_PER_TRIANGLE} for each triangle when that is more.
 *
 * @param {Float64Array} uvs Six values for each triangle.
 * @param {number[]} held The triangles that the grid lists.
 * @param {{ min: [number, number], max: [number, number] }} bounds
 * @returns {(px: number, py: number, self: number) => boolean} True when a point lies inside a
 *   listed triangle other than `self`, by {@link inside}.
 */
function triangleSearch(uvs, held, bounds) {
	/** @type {Grid} */
	const grid = {
		side: Math.min(GRID_SIDE, Math.max(1, Math.ceil(Math.sqrt(held.length)))),
		u0: bounds.min[0],
		v0: bounds.min[1],
		width: Math.max(bounds.max[0] - bounds.min[0], Number.MIN_VALUE),
		height: Math.max(bounds.max[1] - bounds.min[1], Number.MIN_VALUE),
	};
	const budget = Math.max(MIN_PLACES, PLACES_PER_TRIANGLE * held.length);
	const count = () => {
		let places = 0;
		for (const t of held)
			rowSpans(uvs, t * 6, grid, (_, first, last) => {
				places += last - first + 1;
			});
		return places;
	};
	while (grid.side > 1 && count() > budget) grid.side = Math.ceil(grid.side / 2);
	const { side } = grid;
	const starts = new Uint32Array(side * side + 1);
	for (const t of held)
		rowSpans(uvs, t * 6, grid, (y, first, last) => {
			for (let x = first; x <= last; x++)
				starts[y * side + x + 1] = /** @type {number} */ (starts[y * side + x + 1]) + 1;
		});
	for (let k = 1; k < starts.length; k++)
		starts[k] = /** @type {number} */ (starts[k]) + /** @type {number} */ (starts[k - 1]);
	const items = new Uint32Array(/** @type {number} */ (starts[side * side]));
	const next = starts.slice(0, side * side);
	for (const t of held)
		rowSpans(uvs, t * 6, grid, (y, first, last) => {
			for (let x = first; x <= last; x++) {
				const k = y * side + x;
				items[/** @type {number} */ (next[k])] = t;
				next[k] = /** @type {number} */ (next[k]) + 1;
			}
		});
	return (px, py, self) => {
		const k = cellOf(py, grid.v0, grid.height, side) * side + cellOf(px, grid.u0, grid.width, side);
		const end = /** @type {number} */ (starts[k + 1]);
		for (let i = /** @type {number} */ (starts[k]); i < end; i++) {
			const t = /** @type {number} */ (items[i]);
			if (t !== self && inside(uvs, t * 6, px, py)) return true;
		}
		return false;
	};
}

/**
 * The corners and triangles of a mesh that lie inside another of its triangles. Triangles without
 * area neither hold nor count as such a point.
 *
 * Triangles with the same corners, such as those of charts stacked on one place, overlap one
 * another, and the search lists one of them. Each place that corners share is tested once. These
 * keep the search short for a mesh whose every face maps to the same square.
 *
 * @param {Float64Array} uvs Six values for each triangle.
 * @param {Uint8Array} flat 1 for each triangle without area.
 * @param {{ min: [number, number], max: [number, number] }} bounds
 */
function overlaps(uvs, flat, bounds) {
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
	const covered = triangleSearch(uvs, held, bounds);
	/** The first corner at each corner's place. */
	const place = firstEqual(uvs, 2);
	/** Whether each place lies inside a triangle: -1 before the search tests it. */
	const tested = new Int8Array(place.length).fill(-1);
	let cornersInside = 0;
	let overlapping = 0;
	for (let t = 0; t < triangles; t++) {
		if (flat[t]) continue;
		const k = t * 6;
		let over = twinned[t] === 1;
		for (let c = 0; c < 3; c++) {
			const p = /** @type {number} */ (place[t * 3 + c]);
			if (tested[p] === -1)
				// A corner lies on the edges of its own triangles, never inside them, so the search
				// leaves no triangle out.
				tested[p] = covered(
					/** @type {number} */ (uvs[k + c * 2]),
					/** @type {number} */ (uvs[k + c * 2 + 1]),
					-1,
				)
					? 1
					: 0;
			if (tested[p] === 1) {
				cornersInside++;
				over = true;
			}
		}
		if (!over) {
			over = covered(middle(uvs, k), middle(uvs, k + 1), t);
		}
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
		triangles === 0 ? { cornersInside: 0, overlapping: 0 } : overlaps(uvs, flat, bounds);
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
