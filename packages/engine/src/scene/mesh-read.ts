// Reads a live mesh's vertices and triangles back from the engine core, as floats in the values
// that a shader reads: normalized integers come back as fractions, so a mesh made from the arrays
// with float attributes draws as the read one does under the same object transform.
import { holdsAttribute, PLANNED_ATTRIBUTES } from './level-words';
import { type PlanningWords, readPlanningPart } from './mesh-arrays';
import type { MeshGeometry } from './resources';

/**
 * A mesh's arrays as the core holds them, each attribute as floats: three per vertex for the
 * positions and normals, two for each set of texture coordinates, and four for the tangents and
 * colors. An attribute the mesh lacks is missing.
 *
 * @category api/geometry
 */
export interface ReadMeshArrays {
	/** The vertex positions, three floats a vertex. */
	positions: Float32Array;
	/** The vertex normals, three floats a vertex. */
	normals?: Float32Array;
	/** The first texture coordinates, two floats a vertex. */
	uvs?: Float32Array;
	/** The second texture coordinates, two floats a vertex. */
	uvs1?: Float32Array;
	/** The tangents, four floats a vertex, the last the handedness. */
	tangents?: Float32Array;
	/** The vertex colors, four floats a vertex. */
	colors?: Float32Array;
	/** The triangles' vertex indices, three a triangle. */
	indices: Uint32Array;
}

/** The field of each attribute that the planner's words hold, in their order. */
const FIELDS = ['positions', 'normals', 'uvs', 'uvs1', 'tangents', 'colors'] as const;

/**
 * Reads a live mesh's vertices and triangles from the engine core. A mesh of several parts reads
 * part by part. Throws E1101 for a destroyed mesh.
 *
 * @category api/geometry
 */
export function readMeshArrays(mesh: MeshGeometry): ReadMeshArrays {
	const call = 'readMeshArrays';
	const id = mesh.id;
	let read: PlanningWords | undefined;
	for (let part = 0; part < (read?.parts ?? 1); part++)
		read = readPlanningPart(mesh.core, id, part, call, read);
	const { words } = read as PlanningWords;
	const vertices = words[0] as number;
	const corners = words[1] as number;
	const format = words[2] as number;
	const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
	const out: Partial<ReadMeshArrays> = {};
	let at = 3;
	PLANNED_ATTRIBUTES.forEach(([location, size], k) => {
		if (!holdsAttribute(format, location)) return;
		out[FIELDS[k] as (typeof FIELDS)[number]] = floats.slice(at, at + vertices * size);
		at += vertices * size;
	});
	out.indices = words.slice(at, at + corners);
	return out as ReadMeshArrays;
}
