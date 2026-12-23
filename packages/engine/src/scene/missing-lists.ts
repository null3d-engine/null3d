// The development check of a mesh against the shader of its custom material. The core leaves out a
// draw whose mesh lacks a vertex list that the shader reads, so without this report the mesh would
// be missing from the picture with no word of why. Production builds leave it out.
import { EngineErrorWithFix } from '../errors/engine-error-core';
import {
	VERTEX_COLOR,
	VERTEX_MORPH,
	VERTEX_TANGENT,
	VERTEX_UV0,
	VERTEX_UV1,
} from '../generated/gpu';

/** The option of `geometry.fromArrays` that gives each list, by its bit of the vertex format. */
const LISTS = [
	[VERTEX_UV0, 'uvs'],
	[VERTEX_UV1, 'uvs1'],
	[VERTEX_TANGENT, 'tangents'],
	[VERTEX_COLOR, 'colors'],
	[VERTEX_MORPH, 'targets'],
] as const;

/** The lists that each custom material's shader reads, and the meshes that a message named. */
const readers = /* @__PURE__ */ new WeakMap<object, { reads: number; told: WeakSet<object> }>();

/** Notes the vertex lists, as `VERTEX_*` bits, that the shader of `material` reads. */
export function noteListsRead(material: object, reads: number): void {
	readers.set(material, { reads, told: new WeakSet() });
}

/**
 * Reports E1206 on the console, once for each mesh and material, when `mesh` lacks a list that the
 * shader of `material` reads. `layout` gives the count of the mesh's vertices and the lists that it
 * has.
 */
export function checkListsRead(
	mesh: object,
	layout: () => { count: number; format: number },
	material: { readonly name: string },
	call: string,
): void {
	const reader = readers.get(material);
	if (!reader || reader.told.has(mesh)) return;
	const { count, format } = layout();
	const missing = LISTS.filter(([bit]) => reader.reads & ~format & bit).map(([, name]) => name);
	if (missing.length === 0) return;
	reader.told.add(mesh);
	const lists = missing.length === 1 ? 'list' : 'lists';
	console.error(
		new EngineErrorWithFix(
			'E1206',
			`${call}() got a mesh of ${count} vertices that is valid but lacks the vertex ${lists} ${missing.join(' and ')}, which the shader of ${material.name} reads. The mesh does not draw with this material.`,
			`Give geometry.fromArrays the ${lists}, or take the ${missing.length === 1 ? 'input' : 'inputs'} out of the shader.`,
		).message,
	);
}
