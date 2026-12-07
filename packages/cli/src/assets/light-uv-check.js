// The light map coordinates check of assets optimize (--check-light-uvs): it measures one set of
// texture coordinates of each base mesh in the input and in the output. A light map reads its
// coordinates as the file stores them, with no texture transform, so a triangle that loses its
// area, or a corner that moves, draws the light of another texel.
//
// The check follows each vertex through the steps that renumber vertices: before the mesh steps it
// gives each primitive a copy of the set's input values as an attribute of its own, which every
// step that reorders a primitive's streams moves with the others. Once the steps have numbered the
// base vertices for the last time, it compares the set with the copy, vertex by vertex, and takes
// the copy away, so the output holds no trace of it.
import { Accessor } from '@gltf-transform/core';
import { counted } from '../text.js';
import { lodOf } from './lod-extension.js';
import {
	collapsedTriangle,
	decodedValues,
	drawnCorners,
	SIXTEEN_BIT_STEP,
	TRIANGLE_MODES,
} from './mesh-reader.js';

/** @import { Document, Mesh, Primitive } from '@gltf-transform/core' */

/**
 * How far a corner may move, in each coordinate, before the check counts it as moved: one step of
 * a 16-bit set. Rounding to 16 bits moves a corner by half a step at most.
 */
export const LIGHT_UV_TOLERANCE = SIXTEEN_BIT_STEP;

/** The attribute that holds the input values while the mesh steps run. */
const SOURCE = '_NULL3D_SOURCE_UV';

/**
 * Whether a mesh's coordinates in the output are the input's: `identical` when every corner keeps
 * its value bit for bit, `equivalent` when every corner lies within {@link LIGHT_UV_TOLERANCE},
 * and `changed` otherwise.
 *
 * @typedef {'identical' | 'equivalent' | 'changed'} LightUvResult
 */

/**
 * A base mesh's coordinates in the input and in the output.
 *
 * @typedef {object} LightUvMesh
 * @property {string} name The mesh's name, or `mesh <index>`.
 * @property {number} triangles The input's triangles.
 * @property {number} collapsed Those whose coordinates have no area.
 * @property {number} outputTriangles The output's triangles: fewer after --simplify.
 * @property {number} outputCollapsed Those whose coordinates have no area.
 * @property {number} corners The output's triangle corners, three per triangle.
 * @property {number} moved Those that moved past the tolerance.
 * @property {number} largestMove The largest move of a corner in one coordinate.
 * @property {string} storage How the output stores the set: `float`, `16-bit` or `8-bit`.
 * @property {LightUvResult} result
 * @property {boolean} pass True when the output has no more collapsed triangles than the input,
 *   and no corner moved.
 */

/**
 * The check of one model.
 *
 * @typedef {object} LightUvReport
 * @property {number} set The set of texture coordinates that it measured.
 * @property {'warn' | 'error'} mode
 * @property {number} tolerance
 * @property {LightUvMesh[]} meshes The base meshes with the set, those that fail first, then by
 *   the most new collapsed triangles and moved corners.
 * @property {string[]} missing The base meshes of triangles without the set.
 * @property {number} levels The meshes with levels of detail, whose lower levels it leaves out.
 * @property {LightUvResult} result The least faithful result of a mesh.
 * @property {boolean} pass True when every mesh passes.
 */

/**
 * The marked meshes of a model, before the mesh steps run.
 *
 * @typedef {object} MarkedLightUvs
 * @property {number} set
 * @property {{ name: string, triangles: number, collapsed: number, primitives: Primitive[] }[]} meshes
 * @property {string[]} missing
 */

/**
 * The count of triangles of a set's values, and those whose values have no area. A triangle that
 * names one vertex twice draws nothing and counts as neither, as the engine's check skips it.
 *
 * @param {Uint32Array} corners
 * @param {ArrayLike<number>} uvs Two values for each vertex.
 */
function countTriangles(corners, uvs) {
	let triangles = 0;
	let collapsed = 0;
	for (let t = 0; t + 2 < corners.length; t += 3) {
		const a = /** @type {number} */ (corners[t]);
		const b = /** @type {number} */ (corners[t + 1]);
		const c = /** @type {number} */ (corners[t + 2]);
		if (a === b || b === c || a === c) continue;
		triangles++;
		const u = (/** @type {number} */ k) => /** @type {number} */ (uvs[k]);
		if (collapsedTriangle(u(a * 2), u(a * 2 + 1), u(b * 2), u(b * 2 + 1), u(c * 2), u(c * 2 + 1)))
			collapsed++;
	}
	return { triangles, collapsed };
}

/**
 * The meshes that the file's own levels of detail draw at lower detail, which the check leaves
 * out.
 *
 * @param {Document} doc
 * @returns {Set<Mesh>}
 */
function levelMeshes(doc) {
	/** @type {Set<Mesh>} */
	const levels = new Set();
	for (const node of doc.getRoot().listNodes())
		for (const level of lodOf(node)?.listLevels() ?? []) {
			const mesh = level.getMesh();
			if (mesh) levels.add(mesh);
		}
	return levels;
}

/**
 * Gives each base primitive of triangles a copy of a set's input values, and counts each base
 * mesh's triangles and collapsed triangles. Run it before the steps that change meshes.
 *
 * @param {Document} doc
 * @param {number} set
 * @returns {MarkedLightUvs}
 */
export function markLightUvs(doc, set) {
	const levels = levelMeshes(doc);
	/** @type {Map<Accessor, Accessor>} One copy for each stream, which its primitives share. */
	const copies = new Map();
	/** @type {MarkedLightUvs} */
	const marked = { set, meshes: [], missing: [] };
	doc
		.getRoot()
		.listMeshes()
		.forEach((mesh, index) => {
			if (levels.has(mesh)) return;
			const prims = mesh
				.listPrimitives()
				.filter((p) => TRIANGLE_MODES.has(p.getMode()) && p.getAttribute('POSITION') !== null);
			if (prims.length === 0) return;
			const entry = {
				name: mesh.getName() || `mesh ${index}`,
				triangles: 0,
				collapsed: 0,
				/** @type {Primitive[]} */
				primitives: [],
			};
			for (const prim of prims) {
				const uv = prim.getAttribute(`TEXCOORD_${set}`);
				if (!uv) continue;
				let copy = copies.get(uv);
				if (!copy) {
					copy = doc
						.createAccessor()
						.setType('VEC2')
						.setArray(decodedValues(uv))
						.setBuffer(uv.getBuffer());
					copies.set(uv, copy);
				}
				prim.setAttribute(SOURCE, copy);
				const counts = countTriangles(
					drawnCorners(prim),
					/** @type {Float32Array} */ (copy.getArray()),
				);
				entry.triangles += counts.triangles;
				entry.collapsed += counts.collapsed;
				entry.primitives.push(prim);
			}
			if (entry.primitives.length > 0) marked.meshes.push(entry);
			else marked.missing.push(entry.name);
		});
	return marked;
}

/** The order of the results, from the most faithful. */
const RESULTS = /** @type {const} */ (['identical', 'equivalent', 'changed']);

/**
 * How an accessor stores the set.
 *
 * @param {Accessor} accessor
 */
function storageOf(accessor) {
	const type = accessor.getComponentType();
	return type === Accessor.ComponentType.FLOAT
		? 'float'
		: type === Accessor.ComponentType.UNSIGNED_SHORT
			? '16-bit'
			: '8-bit';
}

/**
 * Compares each marked mesh's set with its input values, then takes the copies away. Run it once
 * the steps have numbered the base vertices for the last time, before the levels of detail take
 * copies of the base mesh's streams.
 *
 * @param {MarkedLightUvs} marked
 * @param {'warn' | 'error'} mode
 * @param {number} levels The meshes with levels of detail.
 * @returns {LightUvReport}
 */
export function measureLightUvs(marked, mode, levels) {
	const { set } = marked;
	/** @type {Set<Accessor>} */
	const copies = new Set();
	const meshes = marked.meshes.map((entry) => {
		/** @type {LightUvMesh} */
		const mesh = {
			name: entry.name,
			triangles: entry.triangles,
			collapsed: entry.collapsed,
			outputTriangles: 0,
			outputCollapsed: 0,
			corners: 0,
			moved: 0,
			largestMove: 0,
			storage: '',
			result: 'identical',
			pass: true,
		};
		/** @type {Set<string>} */
		const storage = new Set();
		let identical = true;
		for (const prim of entry.primitives) {
			const copy = /** @type {Accessor} */ (prim.getAttribute(SOURCE));
			const uv = /** @type {Accessor} */ (prim.getAttribute(`TEXCOORD_${set}`));
			copies.add(copy);
			prim.setAttribute(SOURCE, null);
			storage.add(storageOf(uv));
			const input = /** @type {Float32Array} */ (copy.getArray());
			const output = decodedValues(uv);
			const corners = drawnCorners(prim);
			const counts = countTriangles(corners, output);
			mesh.outputTriangles += counts.triangles;
			mesh.outputCollapsed += counts.collapsed;
			for (const vertex of corners) {
				const at = vertex * 2;
				const du = Math.abs(/** @type {number} */ (output[at]) - /** @type {number} */ (input[at]));
				const dv = Math.abs(
					/** @type {number} */ (output[at + 1]) - /** @type {number} */ (input[at + 1]),
				);
				const move = Math.max(du, dv);
				mesh.corners++;
				if (move !== 0) identical = false;
				if (move > LIGHT_UV_TOLERANCE) mesh.moved++;
				if (move > mesh.largestMove) mesh.largestMove = move;
			}
		}
		mesh.storage = [...storage].join(' and ');
		mesh.result = identical ? 'identical' : mesh.moved === 0 ? 'equivalent' : 'changed';
		mesh.pass = mesh.moved === 0 && mesh.outputCollapsed <= mesh.collapsed;
		return mesh;
	});
	for (const copy of copies) if (copy.listParents().length <= 1) copy.dispose();
	const news = (/** @type {LightUvMesh} */ m) => Math.max(0, m.outputCollapsed - m.collapsed);
	meshes.sort(
		(a, b) =>
			Number(a.pass) - Number(b.pass) ||
			news(b) - news(a) ||
			b.moved - a.moved ||
			(a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
	);
	const worst = Math.max(0, ...meshes.map((m) => RESULTS.indexOf(m.result)));
	return {
		set,
		mode,
		tolerance: LIGHT_UV_TOLERANCE,
		meshes,
		missing: marked.missing,
		levels,
		result: /** @type {LightUvResult} */ (RESULTS[worst]),
		pass: meshes.every((m) => m.pass),
	};
}

/** What each result means in the printed report. */
const RESULT_WORDS = {
	identical: 'bit-identical to the input',
	equivalent: 'within one 16-bit step (1/65,535) of the input',
	changed: 'moved past one 16-bit step (1/65,535) from the input',
};

/**
 * The line of a mesh that fails.
 *
 * @param {LightUvMesh} mesh
 */
function failureOf(mesh) {
	const facts = [];
	if (mesh.outputCollapsed > mesh.collapsed)
		facts.push(
			`${mesh.outputCollapsed.toLocaleString('en-US')} collapsed triangles of ${mesh.outputTriangles.toLocaleString('en-US')}, against ${mesh.collapsed.toLocaleString('en-US')} of ${mesh.triangles.toLocaleString('en-US')} in the input`,
		);
	if (mesh.moved > 0)
		facts.push(
			`${counted(mesh.moved, 'corner')} of ${mesh.corners.toLocaleString('en-US')} moved, by up to ${mesh.largestMove.toPrecision(2)}`,
		);
	return `${mesh.name}: ${facts.join('; ')}`;
}

/**
 * The printed lines of the check, under a model's report.
 *
 * @param {LightUvReport} report
 * @returns {string[]}
 */
export function lightUvLines(report) {
	const name = `TEXCOORD_${report.set}`;
	const inputs = report.meshes.reduce((sum, m) => sum + m.triangles, 0);
	const outputs = report.meshes.reduce((sum, m) => sum + m.outputTriangles, 0);
	// A step that simplifies the base meshes changes their triangles.
	const triangles =
		inputs === outputs
			? `${outputs.toLocaleString('en-US')} triangles`
			: `${inputs.toLocaleString('en-US')} triangles in the input, ${outputs.toLocaleString('en-US')} in the output`;
	/** @type {Map<string, number>} */
	const storage = new Map();
	for (const mesh of report.meshes) storage.set(mesh.storage, (storage.get(mesh.storage) ?? 0) + 1);
	const stored = [...storage].map(([kind, n]) => `${kind} in ${n}`).join(', ');
	const before = report.meshes.reduce((sum, m) => sum + m.collapsed, 0);
	const after = report.meshes.reduce((sum, m) => sum + m.outputCollapsed, 0);
	const lines = [
		report.meshes.length === 0
			? `  light UVs (${name}): no base mesh has the set`
			: `  light UVs (${name}) of ${counted(report.meshes.length, 'base mesh', 'base meshes')}, ${triangles}: ${RESULT_WORDS[report.result]}, stored as ${stored}; collapsed triangles ${before.toLocaleString('en-US')} in the input, ${after.toLocaleString('en-US')} in the output`,
	];
	const word = report.mode === 'error' ? 'fails' : 'warning';
	for (const mesh of report.meshes) if (!mesh.pass) lines.push(`    ${word}: ${failureOf(mesh)}`);
	if (report.missing.length > 0) lines.push(`    without ${name}: ${report.missing.join(', ')}`);
	if (report.levels > 0)
		lines.push(
			`    not checked: the lower levels of ${counted(report.levels, 'mesh', 'meshes')} with levels of detail, whose simplified triangles may collapse light UVs`,
		);
	return lines;
}

/**
 * The message of a model that the check refuses.
 *
 * @param {LightUvReport} report
 */
export function lightUvFailure(report) {
	const failed = report.meshes.filter((m) => !m.pass);
	return `the light UV check (TEXCOORD_${report.set}) fails for ${counted(failed.length, 'mesh', 'meshes')}: ${failed.map(failureOf).join('; ')}`;
}
