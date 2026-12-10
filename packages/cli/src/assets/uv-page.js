// null3d assets uv-page: the checks of a page whose meshes and models share one light-map atlas.
// It finds the triangles that share atlas area across meshes or models, the UV corners that a seam
// welded onto one point, the least gap between charts, the meshes that two nodes draw at one place,
// and the repair that nudges one triangle of an overlapping pair. It reads and writes no file.
import { counted } from '../text.js';
import { areaCorners, exactValues, TRIANGLE_MODES } from './mesh-reader.js';
import {
	auditUvs,
	cross,
	firstEqual,
	MAX_PLACES,
	MAX_TESTS,
	meshTriangles,
	overlapPairs,
	overlaps,
	sharedArea,
	trianglesFromParts,
} from './uv-overlap.js';

/** @import { Document, Mesh, Primitive } from '@gltf-transform/core' */
/** @import { UvModelReport, UvTotals } from './uv-overlap.js' */

/**
 * The fields that a report shares whether it covers one model or a page of models.
 *
 * @typedef {object} UvAuditCommon
 * @property {0 | 1} set
 * @property {boolean} strict
 * @property {boolean} pass False under --strict when a triangle or the page fails.
 * @property {number} pageSize The shipped radiance page's size on each side, in texels.
 * @property {number} margin The least gap between charts, in texels at the coarser size.
 * @property {{ file: string, moved: object[], skipped: number, remaining: UvTotals }} [repair] The
 *   repair's own report.
 * @property {UvPageReport} page The page's own audit.
 */

/**
 * The report of one model, with its fields inlined.
 *
 * @typedef {UvAuditCommon & UvModelReport} UvSingleReport
 */

/**
 * The report of a page of several models, each under `models`.
 *
 * @typedef {UvAuditCommon & { models: UvModelReport[] }} UvMultiReport
 */

/**
 * The command's report: one model's fields inlined, or every model's audit under `models`.
 *
 * @typedef {UvSingleReport | UvMultiReport} UvAuditReport
 */

/**
 * A triangle's place on the page, which the page report's pairs name.
 *
 * @typedef {object} PageTriangle
 * @property {string} model
 * @property {string} mesh
 * @property {number} triangle The triangle's index in its mesh.
 */

/**
 * One pair of the page's cross-mesh or cross-model overlaps.
 *
 * @typedef {object} PagePair
 * @property {PageTriangle} a
 * @property {PageTriangle} b
 * @property {number} sharedArea The shared area, in units of the unit square.
 * @property {number} sharedTexels The shared area, in texels at the page size.
 * @property {[number, number, number, number]} texelBounds The shared area's least column and row,
 *   then its greatest.
 */

/**
 * The page's own audit, when its models share it.
 *
 * @typedef {object} UvPageReport
 * @property {number} modelCount The models that the page holds.
 * @property {number} triangles The triangles of every model's meshes with the set.
 * @property {number} pageSize
 * @property {number} directionSize
 * @property {number} marginSize
 * @property {number} margin
 * @property {PagePair[]} crossPairs The pairs in different meshes or models that share atlas area,
 *   the smallest first, up to the report's list.
 * @property {number} crossPairsTotal Every such pair, listed or not.
 * @property {boolean} crossPairsCut True when the list leaves a pair out.
 * @property {boolean} crossPairsCapped True when the search stopped before it tested every pair.
 * @property {{ a: PageTriangle, b: PageTriangle }[]} [welds] The UV corners shared at different 3D
 *   places, up to the report's list.
 * @property {number} [weldsTotal] Every welded corner pair, listed or not.
 * @property {boolean} [weldsCut] True when the list leaves a pair out.
 * @property {boolean} [weldsCapped] True when a crowded page left some weld pairs uncounted.
 * @property {{ model: string, mesh: string, copies: number, triangles: number }[]} stacked The meshes
 *   that more than one node draws at one place.
 * @property {number | null} worstMargin
 * @property {number} marginViolations
 * @property {boolean} marginCapped True when a crowded page left some pairs untested.
 * @property {string[]} fails Why the page fails, or none.
 */

/**
 * Every triangle of every model's meshes with the set, in one array, with each triangle's place.
 *
 * @param {{ path: string, doc: Document }[]} docs
 * @param {0 | 1} set
 * @returns {{ uvs: Float64Array, flat: Uint8Array, positions: Float64Array, refs: PageTriangle[] }}
 */
function pageTriangles(docs, set) {
	/** @type {number[]} */
	const uvs = [];
	/** @type {number[]} */
	const flat = [];
	/** @type {number[]} */
	const positions = [];
	/** @type {PageTriangle[]} */
	const refs = [];
	for (const { path, doc } of docs) {
		doc
			.getRoot()
			.listMeshes()
			.forEach((mesh, index) => {
				const name = mesh.getName() || `mesh ${index}`;
				const read = meshTriangles(mesh, set, { positions: true });
				if (!read || !read.positions) return;
				for (let t = 0; t < read.flat.length; t++) {
					refs.push({ model: path, mesh: name, triangle: t });
					for (let k = 0; k < 6; k++) uvs.push(/** @type {number} */ (read.uvs[t * 6 + k]));
					for (let k = 0; k < 9; k++)
						positions.push(/** @type {number} */ (read.positions[t * 9 + k]));
					flat.push(/** @type {number} */ (read.flat[t]));
				}
			});
	}
	return {
		uvs: Float64Array.from(uvs),
		flat: Uint8Array.from(flat),
		positions: Float64Array.from(positions),
		refs,
	};
}

/**
 * The distance from a point to a segment.
 *
 * @param {number} px
 * @param {number} py
 * @param {number} ax
 * @param {number} ay
 * @param {number} bx
 * @param {number} by
 */
function pointSegmentDistance(px, py, ax, ay, bx, by) {
	const dx = bx - ax;
	const dy = by - ay;
	const length = dx * dx + dy * dy;
	const t = length === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / length;
	const x = ax + Math.max(0, Math.min(1, t)) * dx;
	const y = ay + Math.max(0, Math.min(1, t)) * dy;
	return Math.hypot(px - x, py - y);
}

/**
 * The distance between two segments, in 0 when they cross.
 *
 * @param {number} ax
 * @param {number} ay
 * @param {number} bx
 * @param {number} by
 * @param {number} cx
 * @param {number} cy
 * @param {number} dx
 * @param {number} dy
 */
function segmentDistance(ax, ay, bx, by, cx, cy, dx, dy) {
	const first = cross(bx - ax, by - ay, cx - ax, cy - ay);
	const second = cross(bx - ax, by - ay, dx - ax, dy - ay);
	const third = cross(dx - cx, dy - cy, ax - cx, ay - cy);
	const fourth = cross(dx - cx, dy - cy, bx - cx, by - cy);
	if (
		first !== 0 &&
		second !== 0 &&
		third !== 0 &&
		fourth !== 0 &&
		first > 0 !== second > 0 &&
		third > 0 !== fourth > 0
	)
		return 0;
	return Math.min(
		pointSegmentDistance(ax, ay, cx, cy, dx, dy),
		pointSegmentDistance(bx, by, cx, cy, dx, dy),
		pointSegmentDistance(cx, cy, ax, ay, bx, by),
		pointSegmentDistance(dx, dy, ax, ay, bx, by),
	);
}

/**
 * The least distance between two triangles, which is the least of their edges' distances.
 *
 * @param {Float64Array} uvs
 * @param {number} a
 * @param {number} b
 */
function triangleGap(uvs, a, b) {
	let least = Infinity;
	for (let e = 0; e < 3; e++) {
		const f = (e + 1) % 3;
		const ax = /** @type {number} */ (uvs[a * 6 + e * 2]);
		const ay = /** @type {number} */ (uvs[a * 6 + e * 2 + 1]);
		const bx = /** @type {number} */ (uvs[a * 6 + f * 2]);
		const by = /** @type {number} */ (uvs[a * 6 + f * 2 + 1]);
		for (let g = 0; g < 3; g++) {
			const h = (g + 1) % 3;
			const distance = segmentDistance(
				ax,
				ay,
				bx,
				by,
				/** @type {number} */ (uvs[b * 6 + g * 2]),
				/** @type {number} */ (uvs[b * 6 + g * 2 + 1]),
				/** @type {number} */ (uvs[b * 6 + h * 2]),
				/** @type {number} */ (uvs[b * 6 + h * 2 + 1]),
			);
			if (distance < least) least = distance;
		}
	}
	return least;
}

/**
 * True when two triangles of one model share a UV corner and the same three-dimensional corner,
 * which makes them legitimate neighbours. Meshes may differ: one surface split by material shares
 * its seam's corners at one place. A shared edge is two such corners; a single shared vertex
 * licenses only a zero-area touch. A pair that shares atlas area is a fault, so it is never a
 * neighbour. Two triangles that share a UV corner at different 3D places are not neighbours: a
 * seam welded two surfaces' charts onto one point, so one samples the other's light. Triangles of
 * different models are never compared, because their stored positions are in different frames.
 *
 * @param {{ uvs: Float64Array, positions: Float64Array, refs: PageTriangle[] }} page
 * @param {number} a
 * @param {number} b
 */
function legitimateNeighbour({ uvs, positions, refs }, a, b) {
	const ra = refs[a];
	const rb = refs[b];
	if (!ra || !rb || ra.model !== rb.model) return false;
	// A shared vertex licenses a zero-area touch or a shared edge, not an overlap: a pair that
	// shares atlas area is a fault, and the overlap search reports it.
	if (sharedArea(uvs, a, b)) return false;
	for (let c = 0; c < 3; c++) {
		const au = /** @type {number} */ (uvs[a * 6 + c * 2]);
		const av = /** @type {number} */ (uvs[a * 6 + c * 2 + 1]);
		for (let d = 0; d < 3; d++) {
			if (
				au !== /** @type {number} */ (uvs[b * 6 + d * 2]) ||
				av !== /** @type {number} */ (uvs[b * 6 + d * 2 + 1])
			)
				continue;
			const one = a * 9 + c * 3;
			const two = b * 9 + d * 3;
			if (
				Math.abs(/** @type {number} */ (positions[one]) - /** @type {number} */ (positions[two])) <=
					1e-5 &&
				Math.abs(
					/** @type {number} */ (positions[one + 1]) - /** @type {number} */ (positions[two + 1]),
				) <= 1e-5 &&
				Math.abs(
					/** @type {number} */ (positions[one + 2]) - /** @type {number} */ (positions[two + 2]),
				) <= 1e-5
			)
				return true;
		}
	}
	return false;
}

/**
 * The pairs of triangles that share a UV corner but not a three-dimensional corner, which a seam
 * weld makes: one samples the other's light, though neither draws over the other. A pair that
 * shares atlas area is an overlap, not a weld, and the overlap search reports it.
 *
 * @param {{ uvs: Float64Array, flat: Uint8Array, positions: Float64Array, refs: PageTriangle[] }} page
 * @param {number} count
 * @param {number} [testLimit] The most welded pairs that the search records before it stops.
 * @returns {{ pairs: { a: PageTriangle, b: PageTriangle }[], total: number, cut: boolean, capped: boolean }}
 */
export function weldPairs(page, count, testLimit = MAX_TESTS) {
	const { uvs, flat } = page;
	// The first corner at each corner's place, three corners for each triangle.
	const leaders = firstEqual(uvs, 2);
	/** @type {Map<number, { triangle: number, corner: number }[]>} */
	const byCorner = new Map();
	for (let t = 0; t < flat.length; t++) {
		if (flat[t]) continue;
		for (let c = 0; c < 3; c++) {
			const leader = /** @type {number} */ (leaders[t * 3 + c]);
			const group = byCorner.get(leader);
			if (group) group.push({ triangle: t, corner: c });
			else byCorner.set(leader, [{ triangle: t, corner: c }]);
		}
	}
	/** @type {{ a: PageTriangle, b: PageTriangle }[]} */
	const pairs = [];
	let total = 0;
	const seen = new Set();
	let tests = 0;
	const capped = false;
	for (const group of byCorner.values()) {
		for (let i = 0; i < group.length; i++)
			for (let j = i + 1; j < group.length; j++) {
				const a = /** @type {{ triangle: number, corner: number }} */ (group[i]).triangle;
				const b = /** @type {{ triangle: number, corner: number }} */ (group[j]).triangle;
				if (a === b) continue;
				const key = a < b ? a * flat.length + b : b * flat.length + a;
				if (seen.has(key)) continue;
				seen.add(key);
				// A pair that shares atlas area is an overlap, not a UV-only weld; the overlap
				// search reports it.
				if (sharedArea(uvs, a, b)) continue;
				if (legitimateNeighbour(page, a, b)) continue;
				total++;
				tests++;
				const ra = page.refs[a];
				const rb = page.refs[b];
				if (pairs.length < count && ra && rb) pairs.push({ a: ra, b: rb });
				if (tests > testLimit) return { pairs, total, cut: total > pairs.length, capped: true };
			}
	}
	return { pairs, total, cut: total > pairs.length, capped };
}

/**
 * The least gap between charts on a page, in texels at `pageSize`, and the pairs below `margin`.
 * Legitimate neighbours (a UV corner shared at one 3D place) and pairs that share area (overlaps)
 * do not count as a gap. A welded pair, which shares a UV corner at different 3D places, is both a
 * weld and a zero-gap margin violation, so both diagnoses are reported.
 *
 * @param {{ uvs: Float64Array, flat: Uint8Array, positions: Float64Array, refs: PageTriangle[] }} page
 * @param {number} pageSize
 * @param {number} margin
 * @param {number} maxPairs
 * @returns {{ perMesh: Map<string, number>, violations: number, worst: number | null, pairs: { a: PageTriangle, b: PageTriangle, gap: number }[], capped: boolean }}
 */
function chartMargins(page, pageSize, margin, maxPairs) {
	const { uvs, flat, refs } = page;
	/** @type {Map<string, number>} */
	const perMesh = new Map();
	/** @type {{ a: PageTriangle, b: PageTriangle, gap: number }[]} */
	const pairs = [];
	let violations = 0;
	let worst = null;
	let capped = false;
	const n = flat.length;
	const required = margin / pageSize;
	if (!(required > 0) || n < 2) return { perMesh, violations, worst, pairs, capped };
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -Infinity;
	let y1 = -Infinity;
	for (let t = 0; t < n; t++) {
		if (flat[t]) continue;
		for (let c = 0; c < 3; c++) {
			const u = /** @type {number} */ (uvs[t * 6 + c * 2]);
			const v = /** @type {number} */ (uvs[t * 6 + c * 2 + 1]);
			if (u < x0) x0 = u;
			if (u > x1) x1 = u;
			if (v < y0) y0 = v;
			if (v > y1) y1 = v;
		}
	}
	if (!Number.isFinite(x0)) return { perMesh, violations, worst, pairs, capped };
	const width = Math.max(x1 - x0, Number.MIN_VALUE);
	const height = Math.max(y1 - y0, Number.MIN_VALUE);
	const side = Math.max(8, Math.min(256, Math.ceil(Math.sqrt(n)) * 8));
	const cellWidth = width / side;
	const cellHeight = height / side;
	/** @type {number[][]} */
	const cells = Array.from({ length: side * side }, () => []);
	/** @param {number} value @param {number} low @param {number} span */
	const column = (value, low, span) =>
		Math.min(side - 1, Math.max(0, Math.floor(((value - low) / span) * side)));
	let places = 0;
	for (let t = 0; t < n; t++) {
		if (flat[t]) continue;
		let u0 = Infinity;
		let v0 = Infinity;
		let u1 = -Infinity;
		let v1 = -Infinity;
		for (let c = 0; c < 3; c++) {
			const u = /** @type {number} */ (uvs[t * 6 + c * 2]);
			const v = /** @type {number} */ (uvs[t * 6 + c * 2 + 1]);
			if (u < u0) u0 = u;
			if (u > u1) u1 = u;
			if (v < v0) v0 = v;
			if (v > v1) v1 = v;
		}
		// A cell wider than the margin can hold part of two charts that are closer than the margin,
		// so each triangle reaches one cell past its bounds along each axis.
		const c0 = column(u0 - cellWidth - required, x0, cellWidth);
		const c1 = column(u1 + cellWidth + required, x0, cellWidth);
		const r0 = column(v0 - cellHeight - required, y0, cellHeight);
		const r1 = column(v1 + cellHeight + required, y0, cellHeight);
		// A chart that lies over the whole page would fill every cell. The search stops rather
		// than fill the memory, and says that it left pairs untested.
		const reached = (c1 - c0 + 1) * (r1 - r0 + 1);
		if (places + reached > MAX_PLACES) {
			capped = true;
			break;
		}
		places += reached;
		for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) cells[r * side + c]?.push(t);
	}
	const seen = new Set();
	let tests = 0;
	for (const cell of cells) {
		for (let i = 0; i < cell.length; i++)
			for (let j = i + 1; j < cell.length; j++) {
				if (++tests > MAX_TESTS) {
					capped = true;
					break;
				}
				const a = /** @type {number} */ (cell[i]);
				const b = /** @type {number} */ (cell[j]);
				const key = a * n + b;
				if (seen.has(key)) continue;
				seen.add(key);
				if (legitimateNeighbour(page, a, b)) continue;
				const gap = triangleGap(uvs, a, b) * pageSize;
				if (gap >= pageSize) continue;
				// A pair that shares area is an overlap, which the overlap search reports. A pair
				// that only touches at a zero gap is two charts with no gutter between them, which
				// is the worst case that this check exists to find.
				if (gap === 0 && sharedArea(uvs, a, b)) continue;
				const ra = refs[a];
				const rb = refs[b];
				if (!ra || !rb) continue;
				if (worst === null || gap < worst) worst = gap;
				for (const ref of [ra, rb]) {
					const meshKey = `${ref.model}|${ref.mesh}`;
					const held = perMesh.get(meshKey);
					if (held === undefined || gap < held) perMesh.set(meshKey, gap);
				}
				if (gap < margin) {
					violations++;
					if (pairs.length < maxPairs) pairs.push({ a: ra, b: rb, gap });
				}
			}
		if (tests > MAX_TESTS) break;
	}
	pairs.sort((p, q) => p.gap - q.gap);
	return { perMesh, violations, worst, pairs, capped };
}

/**
 * The triangles that a mesh's primitives of the set draw, without reading their values.
 *
 * @param {Mesh} mesh
 * @param {number} set
 */
export function chartTriangleCount(mesh, set) {
	let triangles = 0;
	for (const primitive of mesh.listPrimitives()) {
		if (!TRIANGLE_MODES.has(primitive.getMode())) continue;
		if (!primitive.getAttribute(`TEXCOORD_${set}`)) continue;
		triangles += areaCorners(primitive).length / 3;
	}
	return triangles;
}

/**
 * The meshes that two or more nodes draw at the same place, which collide by construction.
 *
 * @param {Document} doc
 * @param {0 | 1} set
 * @returns {{ mesh: string, copies: number, triangles: number }[]}
 */
function stackedCopies(doc, set) {
	/** @type {Map<Mesh, Map<string, number>>} */
	const groups = new Map();
	for (const node of doc.getRoot().listNodes()) {
		const mesh = node.getMesh();
		if (!mesh) continue;
		if (
			!mesh
				.listPrimitives()
				.some(
					(primitive) =>
						TRIANGLE_MODES.has(primitive.getMode()) && primitive.getAttribute(`TEXCOORD_${set}`),
				)
		)
			continue;
		const key = node
			.getWorldMatrix()
			.map((value) => Math.round(value * 1e6) / 1e6)
			.join(',');
		const byPlace = groups.get(mesh) ?? new Map();
		byPlace.set(key, (byPlace.get(key) ?? 0) + 1);
		groups.set(mesh, byPlace);
	}
	/** @type {{ mesh: string, copies: number, triangles: number }[]} */
	const out = [];
	for (const [mesh, byPlace] of groups)
		for (const copies of byPlace.values())
			if (copies > 1)
				out.push({
					mesh: mesh.getName() || 'an unnamed mesh',
					copies,
					triangles: chartTriangleCount(mesh, set),
				});
	return out;
}

/**
 * Audits every model of a page, and the page itself when the models share one.
 *
 * @param {{ path: string, doc: Document }[]} docs
 * @param {0 | 1} set
 * @param {{ strict: boolean, page: boolean, pageSize: number, directionSize: number, margin: number, maxPairs: number, weldTestLimit?: number }} options
 *   `weldTestLimit` is a test-only cap on the weld pairs tested, so a test can reach the capped
 *   state with a small model.
 * @returns {UvAuditReport}
 */
export function auditPage(docs, set, options) {
	const models = docs.map(({ path, doc }) =>
		auditUvs(doc, path, set, options.strict, options.maxPairs),
	);
	const shared = docs.length > 1 || options.page;
	// A gap clears at one size and shares a texel at a coarser one, so the margin is judged at the
	// coarser size of the radiance and the direction.
	const marginSize =
		options.directionSize > 0
			? Math.min(options.pageSize, options.directionSize)
			: options.pageSize;
	/** @type {UvPageReport} */
	const page = {
		modelCount: docs.length,
		triangles: 0,
		pageSize: options.pageSize,
		directionSize: options.directionSize,
		marginSize,
		margin: options.margin,
		crossPairs: [],
		crossPairsTotal: 0,
		crossPairsCut: false,
		crossPairsCapped: false,
		stacked: [],
		worstMargin: null,
		marginViolations: 0,
		marginCapped: false,
		fails: [],
	};
	if (shared) {
		const triangles = pageTriangles(docs, set);
		page.triangles = triangles.refs.length;
		if (triangles.refs.length > 0) {
			const found = overlaps(triangles.uvs, triangles.flat);
			const detail = overlapPairs(
				triangles.uvs,
				found,
				options.maxPairs,
				(a, b) =>
					triangles.refs[a]?.model !== triangles.refs[b]?.model ||
					triangles.refs[a]?.mesh !== triangles.refs[b]?.mesh,
				triangles.flat,
			);
			page.crossPairs = detail.pairs.map((pair) => {
				const a = /** @type {PageTriangle} */ (triangles.refs[pair.a]);
				const b = /** @type {PageTriangle} */ (triangles.refs[pair.b]);
				return {
					a,
					b,
					sharedArea: pair.area,
					sharedTexels: pair.area * options.pageSize * options.pageSize,
					texelBounds: /** @type {[number, number, number, number]} */ ([
						Math.floor(pair.bounds[0] * options.pageSize),
						Math.floor(pair.bounds[1] * options.pageSize),
						Math.ceil(pair.bounds[2] * options.pageSize),
						Math.ceil(pair.bounds[3] * options.pageSize),
					]),
				};
			});
			page.crossPairsTotal = detail.total;
			page.crossPairsCut = detail.cut;
			page.crossPairsCapped = detail.capped;
			const welds = weldPairs(triangles, options.maxPairs, options.weldTestLimit);
			page.welds = welds.pairs;
			page.weldsTotal = welds.total;
			page.weldsCut = welds.cut;
			page.weldsCapped = welds.capped;
			const margins = chartMargins(triangles, marginSize, options.margin, options.maxPairs);
			page.worstMargin = margins.worst;
			page.marginViolations = margins.violations;
			page.marginCapped = margins.capped;
			for (const model of models)
				for (const mesh of model.meshes) {
					const gap = margins.perMesh.get(`${model.model}|${mesh.name}`);
					if (gap !== undefined) mesh.worstMargin = gap;
				}
		}
		const fails = /** @type {string[]} */ (page.fails);
		if (page.crossPairsTotal > 0)
			fails.push(
				`${counted(Number(page.crossPairsTotal), 'pair')} of triangles overlap another mesh's or model's chart${page.crossPairsCapped ? ', at least' : ''}`,
			);
		if (page.weldsTotal !== undefined && page.weldsTotal > 0)
			fails.push(
				`${counted(Number(page.weldsTotal), 'pair')} of triangles share a UV corner at different 3D places, so a seam welded two charts together`,
			);
		if (page.marginViolations > 0)
			fails.push(
				`${counted(Number(page.marginViolations), 'pair')} of charts lie closer than ${options.margin} texels at ${marginSize}`,
			);
	}
	page.stacked = docs.flatMap(({ path, doc }) =>
		stackedCopies(doc, set).map((entry) => ({ model: path, ...entry })),
	);
	if (/** @type {unknown[]} */ (page.stacked).length > 0)
		/** @type {string[]} */ (page.fails).push(
			`${counted(/** @type {unknown[]} */ (page.stacked).length, 'mesh', 'meshes')} drawn more than once at one place, which collide by construction`,
		);
	const pagePass = !options.strict || /** @type {string[]} */ (page.fails).length === 0;
	const pass = models.every((model) => model.pass) && pagePass;
	const report = /** @type {UvAuditCommon} */ ({
		page,
		set,
		pageSize: options.pageSize,
		margin: options.margin,
		strict: options.strict,
		pass,
	});
	if (models.length === 1) {
		const only = /** @type {UvModelReport} */ (models[0]);
		Object.assign(report, {
			model: only.model,
			meshes: only.meshes,
			missing: only.missing,
			totals: only.totals,
		});
		return /** @type {UvSingleReport} */ (report);
	}
	Object.assign(report, { models });
	return /** @type {UvMultiReport} */ (report);
}

/**
 * Nudges one triangle of each overlapping pair by the least axis-aligned move that clears the
 * other triangle by the required gap. The triangles and their shared vertices move in the file's
 * float values; a triangle whose vertices another triangle also uses is left alone, because moving
 * it would move its neighbour too. The detection report is made before this runs, so a repair
 * never hides a fault from it.
 *
 * @param {Document} doc
 * @param {0 | 1} set
 * @param {number} pageSize
 * @param {number} margin
 * @param {number} maxPairs
 * @returns {{ moved: object[], skipped: number }}
 */
export function repairOverlaps(doc, set, pageSize, margin, maxPairs) {
	/** @type {object[]} */
	const moved = [];
	let skipped = 0;
	const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
	const gap = margin / pageSize;
	doc
		.getRoot()
		.listMeshes()
		.forEach((mesh, meshIndex) => {
			const name = mesh.getName() || `mesh ${meshIndex}`;
			/** @type {{ prim: Primitive, corners: Uint32Array, values: Float64Array }[]} */
			const parts = [];
			/** @type {{ part: number, local: number }[]} */
			const place = [];
			for (const prim of mesh.listPrimitives()) {
				const uv = prim.getAttribute(`TEXCOORD_${set}`);
				if (!uv || !TRIANGLE_MODES.has(prim.getMode())) continue;
				const corners = areaCorners(prim);
				const part = parts.push({ prim, corners, values: Float64Array.from(exactValues(uv)) }) - 1;
				for (let t = 0; t < corners.length / 3; t++) place.push({ part, local: t });
			}
			if (parts.length === 0) return;
			const { uvs, flat } = trianglesFromParts(parts);
			const detail = overlapPairs(uvs, overlaps(uvs, flat), maxPairs, undefined, flat);
			// How many triangles use each vertex, so a shared vertex is left alone.
			const used = parts.map(({ corners, values }) => {
				const counts = new Uint32Array(values.length / 2);
				for (const corner of corners) counts[corner] = (counts[corner] ?? 0) + 1;
				return counts;
			});
			let changed = false;
			for (const pair of detail.pairs) {
				const bPlace = /** @type {{ part: number, local: number }} */ (place[pair.b]);
				const aPlace = /** @type {{ part: number, local: number }} */ (place[pair.a]);
				const bPart =
					/** @type {{ prim: Primitive, corners: Uint32Array, values: Float64Array }} */ (
						parts[bPlace.part]
					);
				const aPart =
					/** @type {{ prim: Primitive, corners: Uint32Array, values: Float64Array }} */ (
						parts[aPlace.part]
					);
				const bCorners = [0, 1, 2].map(
					(k) => /** @type {number} */ (bPart.corners[bPlace.local * 3 + k]),
				);
				const aCorners = [0, 1, 2].map(
					(k) => /** @type {number} */ (aPart.corners[aPlace.local * 3 + k]),
				);
				if (bCorners.some((vertex) => (used[bPlace.part]?.[vertex] ?? 0) > 1)) {
					skipped++;
					continue;
				}
				const aU = aCorners.map((vertex) => /** @type {number} */ (aPart.values[vertex * 2]));
				const aV = aCorners.map((vertex) => /** @type {number} */ (aPart.values[vertex * 2 + 1]));
				const bU = bCorners.map((vertex) => /** @type {number} */ (bPart.values[vertex * 2]));
				const bV = bCorners.map((vertex) => /** @type {number} */ (bPart.values[vertex * 2 + 1]));
				const [aMinU, aMaxU, aMinV, aMaxV] = [
					Math.min(...aU),
					Math.max(...aU),
					Math.min(...aV),
					Math.max(...aV),
				];
				const [bMinU, bMaxU, bMinV, bMaxV] = [
					Math.min(...bU),
					Math.max(...bU),
					Math.min(...bV),
					Math.max(...bV),
				];
				const candidates = [
					{ du: aMaxU - bMinU + gap, dv: 0 },
					{ du: aMinU - bMaxU - gap, dv: 0 },
					{ du: 0, dv: aMaxV - bMinV + gap },
					{ du: 0, dv: aMinV - bMaxV - gap },
				];
				let best = /** @type {{ du: number, dv: number }} */ (candidates[0]);
				for (const candidate of candidates)
					if (Math.hypot(candidate.du, candidate.dv) < Math.hypot(best.du, best.dv))
						best = candidate;
				for (const vertex of bCorners) {
					bPart.values[vertex * 2] = /** @type {number} */ (bPart.values[vertex * 2]) + best.du;
					bPart.values[vertex * 2 + 1] =
						/** @type {number} */ (bPart.values[vertex * 2 + 1]) + best.dv;
				}
				changed = true;
				moved.push({ mesh: name, triangle: pair.b, du: best.du, dv: best.dv });
			}
			if (!changed) return;
			for (const part of parts) {
				const accessor = doc
					.createAccessor()
					.setType('VEC2')
					.setArray(Float32Array.from(part.values))
					.setBuffer(buffer);
				part.prim.setAttribute(`TEXCOORD_${set}`, accessor);
			}
		});
	return { moved, skipped };
}
