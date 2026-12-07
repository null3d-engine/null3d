// The meshes of a glTF model as the asset commands measure them: the triangles that each primitive
// draws, their corners' places and normals in the scene's frame, and each set of texture
// coordinates, through a material slot's texture transform where one applies. The impostor bake,
// the texture padding and the UV checks read meshes here, so each of them reads strips, fans,
// normalized integers and texture transforms in the same way.
//
// Every function reads a glTF-Transform document that `readModel` or `readModelToInspect` gave.
//
// The functions:
// - `drawnPrimitives(doc)`: each primitive that the model's scene draws, once for each copy, with
//   the copy's matrix in the scene's frame, and whether KHR_node_visibility hides it.
// - `drawnCorners(primitive)`: the vertex of each corner of each triangle that it draws, and
//   `areaCorners(primitive)`: those of the triangles with three vertices, which the light map
//   checks read.
// - `worldPositions(primitive, matrix)` and `worldNormals(primitive, matrix)`: its vertices in the
//   scene's frame.
// - `slotCoordinates(info)`, `transformOf(transform)`, `vertexUvs(primitive, set, transform)` and
//   `uvTriangles(primitive, set, transform)`: a set of texture coordinates, by vertex or by
//   triangle corner, through a slot's texture transform, as the file holds them or rounded to the
//   16-bit integers that the quantize step stores.
// - `collapsedTriangle(...)` and `collapsedVertices(stored, a, b, c)`: the test that a triangle's
//   texture coordinates have no area, the second on the values as the file stores them.
// - `exactValues(accessor)` and `decodedValues(accessor)`: an accessor's values at full precision,
//   or rounded to floats.
import { MathUtils } from '@gltf-transform/core';

/** @import { Accessor, Document, Mesh, Node, Primitive, TextureInfo } from '@gltf-transform/core' */

/** glTF's primitive modes. */
export const MODE = /** @type {const} */ ({
	points: 0,
	lines: 1,
	lineLoop: 2,
	lineStrip: 3,
	triangles: 4,
	strip: 5,
	fan: 6,
});

/**
 * The modes whose primitives draw triangles: lists, strips and fans.
 *
 * @type {ReadonlySet<number>}
 */
export const TRIANGLE_MODES = new Set([MODE.triangles, MODE.strip, MODE.fan]);

/**
 * A normal matrix's nine numbers, column by column, then the sign of the matrix's determinant.
 *
 * @typedef {[number, number, number, number, number, number, number, number, number, number]} NormalMatrix
 */

/**
 * A slot's texture coordinates: its set, and the KHR_texture_transform that it reads them through.
 *
 * @typedef {object} SlotCoordinates
 * @property {number} set
 * @property {number[]} offset
 * @property {number} rotation
 * @property {number[]} scale
 */

/**
 * One copy of a primitive that the scene draws.
 *
 * @typedef {object} DrawnPrimitive
 * @property {Node} node The node that draws it.
 * @property {Mesh} mesh
 * @property {Primitive} primitive
 * @property {number[]} matrix The copy's matrix in the scene's frame, column by column: the node's
 *   world matrix, times the copy's own transform for a node with EXT_mesh_gpu_instancing.
 * @property {number} copy The copy's row in the node's instancing, or 0.
 * @property {boolean} hidden True when KHR_node_visibility hides the node or a node above it: the
 *   engine draws nothing of it until a clip shows it.
 */

/**
 * An accessor's values at full precision, in a new array: normalized integers become the
 * fractions that glTF defines for them, from -1 or 0 to 1.
 *
 * @param {Accessor} accessor
 * @returns {Float64Array<ArrayBuffer>}
 */
export function exactValues(accessor) {
	const out = Float64Array.from(/** @type {ArrayLike<number>} */ (accessor.getArray()));
	if (accessor.getNormalized()) {
		const type = accessor.getComponentType();
		for (let i = 0; i < out.length; i++)
			out[i] = MathUtils.decodeNormalizedInt(/** @type {number} */ (out[i]), type);
	}
	return out;
}

/**
 * An accessor's values as floats, in a new array: {@link exactValues}, each rounded once.
 *
 * @param {Accessor} accessor
 * @returns {Float32Array<ArrayBuffer>}
 */
export function decodedValues(accessor) {
	return Float32Array.from(exactValues(accessor));
}

/**
 * The corners of each triangle that a primitive of mode `mode` draws, as vertex indices, three per
 * triangle. Strips and fans become their triangles. A point becomes a triangle whose corners meet,
 * and a line one whose corners lie on it, so a caller that marks texels counts them too; a caller
 * that measures triangles reads only {@link TRIANGLE_MODES}.
 *
 * @param {number} mode
 * @param {(k: number) => number} vertex The vertex of the primitive's k-th index.
 * @param {number} count The primitive's indices.
 * @returns {Uint32Array}
 */
export function triangleCorners(mode, vertex, count) {
	/** @type {number[]} */
	const out = [];
	const v = vertex;
	if (mode === MODE.triangles)
		for (let k = 0; k + 2 < count; k += 3) out.push(v(k), v(k + 1), v(k + 2));
	else if (mode === MODE.strip)
		// Every other triangle of a strip swaps its last two corners, as glTF orders them, so all of
		// them face one way.
		for (let k = 0; k + 2 < count; k++)
			if (k % 2 === 0) out.push(v(k), v(k + 1), v(k + 2));
			else out.push(v(k), v(k + 2), v(k + 1));
	else if (mode === MODE.fan) for (let k = 1; k + 1 < count; k++) out.push(v(0), v(k), v(k + 1));
	else if (mode === MODE.points) for (let k = 0; k < count; k++) out.push(v(k), v(k), v(k));
	else if (mode === MODE.lines)
		for (let k = 0; k + 1 < count; k += 2) out.push(v(k), v(k + 1), v(k + 1));
	else {
		for (let k = 0; k + 1 < count; k++) out.push(v(k), v(k + 1), v(k + 1));
		if (mode === MODE.lineLoop && count > 1) out.push(v(count - 1), v(0), v(0));
	}
	return Uint32Array.from(out);
}

/**
 * The vertex of each corner of each triangle that a primitive draws, three per triangle, as
 * {@link triangleCorners} gives them.
 *
 * @param {Primitive} primitive
 * @returns {Uint32Array}
 */
export function drawnCorners(primitive) {
	const indices = primitive.getIndices()?.getArray();
	const position = primitive.getAttribute('POSITION');
	const count = indices ? indices.length : (position?.getCount() ?? 0);
	return triangleCorners(
		primitive.getMode(),
		indices ? (k) => /** @type {number} */ (indices[k]) : (k) => k,
		count,
	);
}

/**
 * The vertex of each corner of each triangle with three vertices that a primitive of triangles,
 * strips or fans draws. A triangle that names one vertex twice draws nothing, as the joins of a
 * stitched strip do, and the engine's light map check skips it, so it is left out. Empty for
 * points and lines.
 *
 * @param {Primitive} primitive
 * @returns {Uint32Array}
 */
export function areaCorners(primitive) {
	if (!TRIANGLE_MODES.has(primitive.getMode())) return new Uint32Array(0);
	const corners = drawnCorners(primitive);
	let kept = 0;
	for (let t = 0; t + 2 < corners.length; t += 3) {
		const a = /** @type {number} */ (corners[t]);
		const b = /** @type {number} */ (corners[t + 1]);
		const c = /** @type {number} */ (corners[t + 2]);
		if (a === b || b === c || a === c) continue;
		corners[kept++] = a;
		corners[kept++] = b;
		corners[kept++] = c;
	}
	return corners.slice(0, kept);
}

/**
 * The texture coordinates that a material slot reads: the set that its KHR_texture_transform names,
 * or else its own, and the transform's offset, rotation and scale.
 *
 * @param {TextureInfo} info
 * @returns {SlotCoordinates}
 */
export function slotCoordinates(info) {
	const transform = /** @type {any} */ (info.getExtension('KHR_texture_transform'));
	return {
		set: transform?.getTexCoord() ?? info.getTexCoord(),
		offset: transform?.getOffset() ?? [0, 0],
		rotation: transform?.getRotation() ?? 0,
		scale: transform?.getScale() ?? [1, 1],
	};
}

/**
 * A slot's texture transform as the engine applies it: each coordinate rotated, then scaled,
 * then offset. That order matches three.js, and differs from the glTF extension's only for a
 * rotated map with a scale that differs between its axes. A slot with no rotation needs no sine
 * or cosine, so its coordinates do not depend on how a machine rounds them.
 *
 * @param {{ offset: number[], rotation: number, scale: number[] }} transform
 * @returns {(u: number, v: number, out: Float32Array, at: number) => void}
 */
export function transformOf({ offset, rotation, scale }) {
	const [ox = 0, oy = 0] = offset;
	const [sx = 1, sy = 1] = scale;
	const c = rotation === 0 ? 1 : Math.cos(rotation);
	const s = rotation === 0 ? 0 : Math.sin(rotation);
	return (u, v, out, at) => {
		out[at] = sx * (c * u + s * v) + ox;
		out[at + 1] = sy * (-s * u + c * v) + oy;
	};
}

/** The transform that leaves coordinates as the file holds them. */
const AS_STORED = transformOf({ offset: [0, 0], rotation: 0, scale: [1, 1] });

/**
 * A primitive's texture coordinates of a set, two per vertex, through a slot's texture transform,
 * or as the file holds them. Null for a primitive with no such set.
 *
 * @param {Primitive} primitive
 * @param {number} set
 * @param {ReturnType<typeof transformOf>} [transform]
 * @param {ReadonlySet<Accessor>} [rounded] Streams to read as the 16-bit integers that the
 *   quantize step would store them in.
 * @returns {Float32Array | null}
 */
export function vertexUvs(primitive, set, transform = AS_STORED, rounded) {
	const uv = primitive.getAttribute(`TEXCOORD_${set}`);
	if (!uv) return null;
	const round = rounded?.has(uv) ?? false;
	if (transform === AS_STORED && !round) return decodedValues(uv);
	// The transform reads each value at full precision, before it rounds to a float.
	const values = exactValues(uv);
	if (round)
		for (let i = 0; i < values.length; i++)
			values[i] = Math.round(/** @type {number} */ (values[i]) * SIXTEEN_BIT_TOP) / SIXTEEN_BIT_TOP;
	const out = new Float32Array(values.length);
	for (let at = 0; at + 1 < values.length; at += 2)
		transform(/** @type {number} */ (values[at]), /** @type {number} */ (values[at + 1]), out, at);
	return out;
}

/**
 * The texture coordinates of each triangle that a primitive draws, three pairs per triangle,
 * through a slot's texture transform, or as the file holds them. Empty for a primitive with no
 * such set.
 *
 * @param {Primitive} primitive
 * @param {number} set
 * @param {ReturnType<typeof transformOf>} [transform]
 * @param {ReadonlySet<Accessor>} [rounded] As {@link vertexUvs} takes it.
 * @returns {Float32Array}
 */
export function uvTriangles(primitive, set, transform = AS_STORED, rounded) {
	const uvs = vertexUvs(primitive, set, transform, rounded);
	if (!uvs) return new Float32Array(0);
	const corners = drawnCorners(primitive);
	const out = new Float32Array(corners.length * 2);
	for (let k = 0; k < corners.length; k++) {
		const at = /** @type {number} */ (corners[k]) * 2;
		out[k * 2] = /** @type {number} */ (uvs[at]);
		out[k * 2 + 1] = /** @type {number} */ (uvs[at + 1]);
	}
	return out;
}

/** The 16-bit integer that stands for a texture coordinate of 1. */
const SIXTEEN_BIT_TOP = 2 ** 16 - 1;

/** One step of a texture coordinate stored in 16 bits: a sixteenth of a texel of a 4096 map. */
export const SIXTEEN_BIT_STEP = 1 / SIXTEEN_BIT_TOP;

/**
 * The share of a triangle's longest edge, squared, that the cross product of its edges must pass
 * for its texture coordinates to have area: a sliver about a hundred-thousandth as tall as it is
 * long has none. It is the engine's test of light map coordinates (`lightMapUvCheck`).
 */
export const COLLAPSED_RATIO = 1e-5;

/**
 * True when a triangle's texture coordinates have no area: the cross product of its edges is no
 * more than {@link COLLAPSED_RATIO} of its longest edge, squared. Its corners then lie on a line,
 * or nearly so. The ratio needs no scale of the coordinates, so stored integers and the fractions
 * that they stand for give the same answer.
 *
 * @param {number} ax
 * @param {number} ay
 * @param {number} bx
 * @param {number} by
 * @param {number} cx
 * @param {number} cy
 */
export function collapsedTriangle(ax, ay, bx, by, cx, cy) {
	const abx = bx - ax;
	const aby = by - ay;
	const acx = cx - ax;
	const acy = cy - ay;
	const bcx = acx - abx;
	const bcy = acy - aby;
	const cross = Math.abs(abx * acy - aby * acx);
	const longest = Math.max(abx * abx + aby * aby, acx * acx + acy * acy, bcx * bcx + bcy * bcy);
	return cross <= COLLAPSED_RATIO * longest;
}

/**
 * {@link collapsedTriangle} for three vertices of a set of texture coordinates, read as the file
 * stores them, two values for each vertex, as the engine reads them: integers stay integers, so a
 * triangle on the edge of the test gets the engine's answer.
 *
 * @param {ArrayLike<number>} stored
 * @param {number} a
 * @param {number} b
 * @param {number} c
 */
export function collapsedVertices(stored, a, b, c) {
	const at = (/** @type {number} */ k) => /** @type {number} */ (stored[k]);
	return collapsedTriangle(
		at(a * 2),
		at(a * 2 + 1),
		at(b * 2),
		at(b * 2 + 1),
		at(c * 2),
		at(c * 2 + 1),
	);
}

/**
 * The inverse transpose of a matrix's upper three by three, column by column, with the
 * determinant's sign at index 9.
 *
 * @param {ArrayLike<number>} m A four by four matrix, column by column.
 * @returns {NormalMatrix}
 */
export function normalMatrix(m) {
	const A = /** @type {number} */ (m[0]);
	const B = /** @type {number} */ (m[1]);
	const C = /** @type {number} */ (m[2]);
	const D = /** @type {number} */ (m[4]);
	const E = /** @type {number} */ (m[5]);
	const F = /** @type {number} */ (m[6]);
	const G = /** @type {number} */ (m[8]);
	const H = /** @type {number} */ (m[9]);
	const I = /** @type {number} */ (m[10]);
	const det = A * (E * I - F * H) - D * (B * I - C * H) + G * (B * F - C * E);
	const s = det === 0 ? 1 : 1 / det;
	// The cofactor matrix over the determinant is the inverse's transpose.
	return [
		(E * I - F * H) * s,
		(F * G - D * I) * s,
		(D * H - E * G) * s,
		(C * H - B * I) * s,
		(A * I - C * G) * s,
		(B * G - A * H) * s,
		(B * F - C * E) * s,
		(C * D - A * F) * s,
		(A * E - B * D) * s,
		Math.sign(det) || 1,
	];
}

/**
 * A primitive's vertex positions moved by a matrix, three per vertex, or null for a primitive with
 * no positions.
 *
 * @param {Primitive} primitive
 * @param {ArrayLike<number>} matrix Column by column.
 * @returns {Float32Array | null}
 */
export function worldPositions(primitive, matrix) {
	const accessor = primitive.getAttribute('POSITION');
	if (!accessor) return null;
	const values = exactValues(accessor);
	const out = new Float32Array(values.length);
	/** @param {number} k */
	const m = (k) => /** @type {number} */ (matrix[k]);
	for (let at = 0; at < out.length; at += 3) {
		const x = /** @type {number} */ (values[at]);
		const y = /** @type {number} */ (values[at + 1]);
		const z = /** @type {number} */ (values[at + 2]);
		for (let r = 0; r < 3; r++) out[at + r] = m(r) * x + m(4 + r) * y + m(8 + r) * z + m(12 + r);
	}
	return out;
}

/**
 * A primitive's vertex normals turned by a matrix and kept at unit length, three per vertex, or
 * null for a primitive with no normals. Normals turn by the inverse transpose of the matrix.
 *
 * @param {Primitive} primitive
 * @param {ArrayLike<number>} matrix Column by column.
 * @returns {Float32Array | null}
 */
export function worldNormals(primitive, matrix) {
	const accessor = primitive.getAttribute('NORMAL');
	if (!accessor) return null;
	const n = normalMatrix(matrix);
	const values = exactValues(accessor);
	const out = new Float32Array(values.length);
	for (let at = 0; at < out.length; at += 3) {
		const x = /** @type {number} */ (values[at]);
		const y = /** @type {number} */ (values[at + 1]);
		const z = /** @type {number} */ (values[at + 2]);
		const nx = n[0] * x + n[3] * y + n[6] * z;
		const ny = n[1] * x + n[4] * y + n[7] * z;
		const nz = n[2] * x + n[5] * y + n[8] * z;
		const length = Math.hypot(nx, ny, nz) || 1;
		out[at] = nx / length;
		out[at + 1] = ny / length;
		out[at + 2] = nz / length;
	}
	return out;
}

/**
 * The product of two column-major four by four matrices.
 *
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 * @returns {Float64Array}
 */
export function multiplyMatrices(a, b) {
	const out = new Float64Array(16);
	for (let c = 0; c < 4; c++)
		for (let r = 0; r < 4; r++) {
			let sum = 0;
			for (let k = 0; k < 4; k++)
				sum += /** @type {number} */ (a[k * 4 + r]) * /** @type {number} */ (b[c * 4 + k]);
			out[c * 4 + r] = sum;
		}
	return out;
}

/**
 * The matrices of each copy that a node draws, in the scene's frame: its world matrix, or with
 * EXT_mesh_gpu_instancing, its world matrix times each instance's own transform.
 *
 * @param {Node} node
 * @returns {number[][]}
 */
function copyMatrices(node) {
	const world = node.getWorldMatrix();
	const instancing = /** @type {any} */ (node.getExtension('EXT_mesh_gpu_instancing'));
	/** @type {(semantic: string) => Float64Array | null} */
	const stream = (semantic) => {
		const accessor = instancing?.getAttribute(semantic);
		return accessor ? exactValues(accessor) : null;
	};
	const count = instancing?.listAttributes?.()[0]?.getCount() ?? 0;
	if (count === 0) return [Array.from(world)];
	const t = stream('TRANSLATION');
	const r = stream('ROTATION');
	const s = stream('SCALE');
	/** @type {number[][]} */
	const out = [];
	const own = /** @type {any} */ (new Array(16).fill(0));
	for (let i = 0; i < count; i++) {
		MathUtils.compose(
			/** @type {any} */ (t ? Array.from(t.subarray(i * 3, i * 3 + 3)) : [0, 0, 0]),
			/** @type {any} */ (r ? Array.from(r.subarray(i * 4, i * 4 + 4)) : [0, 0, 0, 1]),
			/** @type {any} */ (s ? Array.from(s.subarray(i * 3, i * 3 + 3)) : [1, 1, 1]),
			own,
		);
		out.push(Array.from(multiplyMatrices(world, own)));
	}
	return out;
}

/**
 * Each primitive that the model's scene draws, once for each copy: the default scene, or else the
 * first. Throws for a model with no scene. The primitives of a node that KHR_node_visibility hides,
 * or whose parent it hides, are marked hidden.
 *
 * @param {Document} doc
 * @returns {DrawnPrimitive[]}
 */
export function drawnPrimitives(doc) {
	const root = doc.getRoot();
	const scene = root.getDefaultScene() ?? root.listScenes()[0];
	if (!scene) throw new Error('it has no scene');
	/** @type {Map<Node, boolean>} */
	const hiddenNodes = new Map();
	/** @param {Node} node @returns {boolean} */
	const hiddenOf = (node) => {
		let hidden = hiddenNodes.get(node);
		if (hidden === undefined) {
			const parent = node.getParentNode();
			hidden =
				/** @type {any} */ (node.getExtension('KHR_node_visibility'))?.getVisible() === false ||
				(parent !== null && hiddenOf(parent));
			hiddenNodes.set(node, hidden);
		}
		return hidden;
	};
	/** @type {DrawnPrimitive[]} */
	const drawn = [];
	scene.traverse((/** @type {Node} */ node) => {
		const mesh = node.getMesh();
		if (!mesh) return;
		const hidden = hiddenOf(node);
		copyMatrices(node).forEach((matrix, copy) => {
			for (const primitive of mesh.listPrimitives())
				drawn.push({ node, mesh, primitive, matrix, copy, hidden });
		});
	});
	return drawn;
}
