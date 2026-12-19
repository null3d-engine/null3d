// Meshes from arrays: the checks of `geometry.fromArrays`, and the copy of its arrays into engine
// memory, where the engine core checks their values, computes normals and tangents, and builds the
// mesh. The arrays go in one after another, each from a whole 32-bit word, in the order that the
// core reads them. Each keeps its type of number, floats or the integers that glTF allows for its
// attribute, which the mesh's vertices then hold.

import { coreFailure } from '../errors/core-failure';
import { EngineError } from '../errors/engine-error';
import {
	ARRAY_COLORS,
	ARRAY_JOINTS,
	ARRAY_NORMALS,
	ARRAY_POSITIONS,
	ARRAY_TANGENTS,
	ARRAY_TARGETS,
	ARRAY_UVS,
	ARRAY_UVS1,
	ARRAY_WEIGHTS,
	ARRAYS_PROBLEM_INDEX_OUT_OF_RANGE,
	ARRAYS_PROBLEM_LEVEL_BASE,
	ARRAYS_PROBLEM_MORPH_LENGTH,
	ARRAYS_PROBLEM_MORPH_NOT_FINITE,
	ARRAYS_PROBLEM_MORPH_TOO_LARGE,
	ARRAYS_PROBLEM_NOT_FINITE,
	ARRAYS_PROBLEM_POSED,
	MESH_ARRAYS_CARDS,
	MESH_ARRAYS_COLORS,
	MESH_ARRAYS_COLORS_ALPHA,
	MESH_ARRAYS_COMPUTE_NORMALS,
	MESH_ARRAYS_COMPUTE_TANGENTS,
	MESH_ARRAYS_INDICES,
	MESH_ARRAYS_JOINTS,
	MESH_ARRAYS_NORMALS,
	MESH_ARRAYS_TANGENTS,
	MESH_ARRAYS_TARGETS,
	MESH_ARRAYS_UVS,
	MESH_ARRAYS_UVS1,
	MESH_ARRAYS_WEIGHTS,
	MORPH_COLORS,
	MORPH_DELTA_BYTES,
	MORPH_MAX_TARGETS,
	MORPH_NORMALS,
	MORPH_POSITIONS,
	MORPH_TANGENTS,
} from '../generated/core';
import {
	VERTEX_ATTRIBUTES,
	VERTEX_CARDS,
	VERTEX_TYPE_F32,
	VERTEX_TYPE_SINT8,
	VERTEX_TYPE_SINT16,
	VERTEX_TYPE_SNORM8,
	VERTEX_TYPE_SNORM16,
	VERTEX_TYPE_UINT8,
	VERTEX_TYPE_UINT16,
	VERTEX_TYPE_UNORM8,
	VERTEX_TYPE_UNORM16,
	VERTEX_TYPES,
} from '../generated/gpu';
import type { PiecesData } from './gltf-parse';
import { holdsAttribute, MAX_MASKED_PARTS, PLANNED_ATTRIBUTES } from './level-words';
import type { CoreMemory, HeapConstructor } from './memory';
import type {
	IntegerArray,
	MeshArrays,
	MorphTargets,
	UpdatableAttribute,
	VertexValues,
} from './resources';

/**
 * The bits that give the attribute at `location` the type `type` in a vertex format, or undefined
 * when the attribute takes no such type.
 */
export function typeField(location: number, type: number): number | undefined {
	const [, , shift, types] = VERTEX_ATTRIBUTES[location] ?? [];
	const place = types?.indexOf(type) ?? -1;
	return place < 0 || shift === undefined ? undefined : place << shift;
}

/** The code of an E1206 failure that the engine core reports. */
const BAD_ARRAYS = 1206;
/** The code of a render fault that the engine core reports. */
const RENDER_FAULT = 1501;
/** The render fault that the mesh store reports for a mesh whose geometry it cannot make or change. */
const MESH_PROBLEM = 7;

type ArrayName =
	| 'positions'
	| 'normals'
	| 'uvs'
	| 'uvs1'
	| 'colors'
	| 'tangents'
	| 'joints'
	| 'weights'
	| 'targets';

/** How an attribute reads integers: as fractions, as whole numbers, or as its array says. */
type Reading = 'normalized' | 'plain' | 'either';

/** One array of a mesh, as the core reads it. */
interface ArraySpec {
	name: ArrayName;
	/** The array's code in the core's error details. */
	code: number;
	/** Its layout bit, or 0 for the positions, which every mesh has. */
	bit: number;
	/** The vertex shader location of its attribute. */
	location: number;
	/** Its numbers per vertex, or 0 for colors, which take three or four. */
	perVertex: number;
	reading: Reading;
}

/** The arrays in the order that the core reads them. */
const ARRAYS: readonly ArraySpec[] = [
	{
		name: 'positions',
		code: ARRAY_POSITIONS,
		bit: 0,
		location: 0,
		perVertex: 3,
		reading: 'either',
	},
	{
		name: 'normals',
		code: ARRAY_NORMALS,
		bit: MESH_ARRAYS_NORMALS,
		location: 1,
		perVertex: 3,
		reading: 'normalized',
	},
	{
		name: 'uvs',
		code: ARRAY_UVS,
		bit: MESH_ARRAYS_UVS,
		location: 2,
		perVertex: 2,
		reading: 'either',
	},
	{
		name: 'uvs1',
		code: ARRAY_UVS1,
		bit: MESH_ARRAYS_UVS1,
		location: 3,
		perVertex: 2,
		reading: 'either',
	},
	{
		name: 'colors',
		code: ARRAY_COLORS,
		bit: MESH_ARRAYS_COLORS,
		location: 5,
		perVertex: 0,
		reading: 'normalized',
	},
	{
		name: 'tangents',
		code: ARRAY_TANGENTS,
		bit: MESH_ARRAYS_TANGENTS,
		location: 4,
		perVertex: 4,
		reading: 'normalized',
	},
	{
		name: 'joints',
		code: ARRAY_JOINTS,
		bit: MESH_ARRAYS_JOINTS,
		location: 6,
		perVertex: 4,
		reading: 'plain',
	},
	{
		name: 'weights',
		code: ARRAY_WEIGHTS,
		bit: MESH_ARRAYS_WEIGHTS,
		location: 7,
		perVertex: 4,
		reading: 'normalized',
	},
	{
		name: 'targets',
		code: ARRAY_TARGETS,
		bit: MESH_ARRAYS_TARGETS,
		location: 8,
		perVertex: 4,
		reading: 'either',
	},
];

/** The largest joint index that a plain array may hold: 16-bit. */
const MAX_JOINT = 0xffff;

/** Each integer typed array's name, with its types when normalized and when plain. */
const INTEGER_ARRAYS: readonly [
	type: HeapConstructor<IntegerArray> & { readonly name: string },
	normalized: number,
	plain: number,
][] = [
	[Int8Array, VERTEX_TYPE_SNORM8, VERTEX_TYPE_SINT8],
	[Uint8Array, VERTEX_TYPE_UNORM8, VERTEX_TYPE_UINT8],
	[Int16Array, VERTEX_TYPE_SNORM16, VERTEX_TYPE_SINT16],
	[Uint16Array, VERTEX_TYPE_UNORM16, VERTEX_TYPE_UINT16],
];

/**
 * The array spec of each attribute name, and the integer typed array that holds each vertex type,
 * worked out once. An update of a mesh's vertices asks both, and a search that names its attribute
 * in a callback makes one object per call, which a frame that writes vertices may not.
 */
const SPEC_BY_NAME: ReadonlyMap<string, ArraySpec> = new Map(
	ARRAYS.map((spec) => [spec.name, spec] as const),
);
const INTEGER_BY_TYPE: ReadonlyMap<number, HeapConstructor<IntegerArray>> = new Map(
	INTEGER_ARRAYS.flatMap(([array, normalized, plain]) => [
		[normalized, array] as const,
		[plain, array] as const,
	]),
);

/** The empty attribute list of a location that holds none, so a read of it makes no array. */
const NO_TYPES: readonly number[] = [];

/** The integer typed array that holds a vertex type, or undefined when none does. */
function integerArrayFor(type: number): HeapConstructor<IntegerArray> | undefined {
	return INTEGER_BY_TYPE.get(type);
}

/** One array's numbers and how its integers read, after `VertexArray`'s fields are taken apart. */
interface Values {
	array: Float32Array | IntegerArray | readonly number[];
	/** The `normalized` that the array came with, if any. */
	normalized: boolean | undefined;
}

export function valuesOf(values: VertexValues): Values {
	if (ArrayBuffer.isView(values) || Array.isArray(values))
		return { array: values as Values['array'], normalized: undefined };
	const { array, normalized } = values as { array: Values['array']; normalized?: boolean };
	return { array, normalized };
}

/** The name of the class of an array, such as `Uint16Array`, or `array` for a plain one. */
function className(array: unknown): string {
	return Array.isArray(array) ? 'array' : ((array as object)?.constructor?.name ?? typeof array);
}

/** A class name after "a" or "an", as it sounds: an Int8Array, a Uint8Array, an array. */
function withArticle(name: string): string {
	return `${/^(?:I|a)/.test(name) ? 'an' : 'a'} ${name}`;
}

/** The typed arrays that an attribute takes, as messages list them. */
function takenArrays(spec: ArraySpec): string {
	const types = VERTEX_ATTRIBUTES[spec.location]?.[3] ?? [];
	const names: string[] = [];
	for (const type of types) {
		const name = type === VERTEX_TYPE_F32 ? 'Float32Array' : integerArrayFor(type)?.name;
		if (name && !names.includes(name)) names.push(name);
	}
	const listed = names.map(withArticle);
	return `${listed.slice(0, -1).join(', ')} or ${listed.at(-1)}`;
}

/**
 * The vertex type of an array, or a problem: an array that its attribute does not take, or a
 * `normalized` that its attribute's integers cannot follow.
 */
function typeOfArray(spec: ArraySpec, values: Values): number | string {
	const { array, normalized } = values;
	const name = spec.name;
	if (Array.isArray(array)) return name === 'joints' ? VERTEX_TYPE_UINT16 : VERTEX_TYPE_F32;
	if (array instanceof Float32Array) {
		if (normalized)
			return `got normalized: true for ${name} in a Float32Array; only integers can be normalized.`;
		return VERTEX_TYPE_F32;
	}
	const integer = INTEGER_ARRAYS.find(([type]) => array instanceof type);
	if (integer) {
		const reads = spec.reading === 'either' ? (normalized ?? false) : spec.reading === 'normalized';
		if (normalized !== undefined && normalized !== reads)
			return `got normalized: ${normalized} for ${name}, whose integers always read as ${reads ? 'fractions' : 'whole numbers'}.`;
		const type = reads ? integer[1] : integer[2];
		if (typeField(spec.location, type) !== undefined) return type;
	}
	return `got ${name} in ${withArticle(className(array))}; ${name} take ${takenArrays(spec)}, or a plain array of numbers.`;
}

/** An array that mesh arrays give for `name`, with null counted as absent as undefined is. */
function givenArray(arrays: MeshArrays, name: ArrayName): VertexValues | null | undefined {
	return arrays[name];
}

/** The vertex type of each array that a mesh's arrays give, by its place in `ARRAYS`. */
function arrayTypes(arrays: MeshArrays): (number | string | undefined)[] {
	return ARRAYS.map((spec) => {
		const given = givenArray(arrays, spec.name);
		return given == null ? undefined : typeOfArray(spec, valuesOf(given));
	});
}

/**
 * The vertex record of a mesh of leaf cards before its cards are planned: each vertex's own
 * position as its anchor, and rank 0, so no card moves. Undefined for positions that are not
 * floats, which take no cards.
 */
export function unplannedCardRecord(arrays: MeshArrays): Float32Array | undefined {
	const { array } = valuesOf(arrays.positions);
	if (!(array instanceof Float32Array) && !Array.isArray(array)) return undefined;
	const count = array.length / 3;
	const record = new Float32Array(count * 4);
	for (let v = 0; v < count; v++)
		for (let k = 0; k < 3; k++) record[v * 4 + k] = array[v * 3 + k] as number;
	return record;
}

/** The morph target lists in the order that the core reads them, with their bits. */
const MORPH_LISTS = [
	['positions', MORPH_POSITIONS],
	['normals', MORPH_NORMALS],
	['tangents', MORPH_TANGENTS],
	['colors', MORPH_COLORS],
] as const;

type MorphList = (typeof MORPH_LISTS)[number][0];

/** The numbers per vertex of each color target that the core reads: red, green, blue and alpha. */
const CORE_COLOR_VALUES = 4;

/** The numbers per vertex of a mesh's colors, 3 or 4, or 0 for a mesh without colors. */
function colorValues(arrays: MeshArrays, vertices: number): number {
	return arrays.colors ? valuesOf(arrays.colors).array.length / vertices : 0;
}

/** The numbers per vertex of each array of morph target list `name`, as the arrays give them. */
function morphValues(name: MorphList, colors: number): number {
	return name === 'colors' ? colors : 3;
}

/** The number of morph targets that `targets` gives: the length of its first list, or 0. */
export function morphTargetCount(targets: MorphTargets | undefined): number {
	if (!targets) return 0;
	for (const [name] of MORPH_LISTS) {
		const list = targets[name];
		if (list) return list.length;
	}
	return 0;
}

/**
 * What is wrong with the shapes of a mesh's morph targets, or undefined when they fit it. `colors`
 * is the numbers per vertex of the mesh's colors, or 0 without colors.
 */
function morphProblem(targets: MorphTargets, vertices: number, colors: number): string | undefined {
	const count = morphTargetCount(targets);
	if (count === 0) return 'got morphTargets without any target.';
	if (count > MORPH_MAX_TARGETS)
		return `got ${count} morph targets; a mesh takes up to ${MORPH_MAX_TARGETS}.`;
	if (targets.colors && colors === 0)
		return "got morphTargets.colors but no colors; color targets move the mesh's own colors.";
	for (const [name] of MORPH_LISTS) {
		const list = targets[name];
		if (!list) continue;
		if (list.length !== count)
			return `got ${list.length} morph targets in ${name} and ${count} in another list; every list needs one array per target.`;
		const length = vertices * morphValues(name, colors);
		const at = list.findIndex((array) => array.length !== length);
		if (at >= 0)
			return `got ${list[at]?.length} numbers in morphTargets.${name}[${at}] for ${vertices} vertices, not ${length}.`;
	}
	if (targets.names && targets.names.length !== count)
		return `got ${targets.names.length} morph target names for ${count} targets.`;
	return undefined;
}

/** What is wrong with the shapes of a mesh's arrays, or undefined when they make a mesh. */
export function arraysProblem(arrays: MeshArrays): string | undefined {
	const { indices, computeNormals = false, computeTangents = false } = arrays;
	if (!arrays.positions) return 'got no positions.';
	const positions = valuesOf(arrays.positions).array;
	if (positions.length === 0) return 'got no positions.';
	if (positions.length % 3 !== 0)
		return `got ${positions.length} numbers in positions, which is not three per vertex.`;
	const vertices = positions.length / 3;
	const types = arrayTypes(arrays);
	for (const [k, spec] of ARRAYS.entries()) {
		const given = givenArray(arrays, spec.name);
		if (given == null) continue;
		const type = types[k];
		if (typeof type === 'string') return type;
		const { array } = valuesOf(given);
		const length = array.length;
		if (spec.perVertex === 0) {
			if (length !== vertices * 3 && length !== vertices * 4)
				return `got ${length} numbers in ${spec.name} for ${vertices} vertices, not ${vertices * 3} or ${vertices * 4}.`;
		} else if (length !== vertices * spec.perVertex)
			return `got ${length} numbers in ${spec.name} for ${vertices} vertices, not ${vertices * spec.perVertex}.`;
		if (spec.name === 'joints' && Array.isArray(array)) {
			const at = array.findIndex((j) => !Number.isInteger(j) || j < 0 || j > MAX_JOINT);
			if (at >= 0)
				return `got ${array[at]} at joints[${at}], which is not a whole number from 0 to ${MAX_JOINT}.`;
		}
	}
	if (indices && indices.length % 3 !== 0)
		return `got ${indices.length} indices, which is not three per triangle.`;
	if (!indices && vertices % 3 !== 0)
		return `got ${vertices} vertices and no indices, and without indices each three vertices make a triangle.`;
	if (arrays.normals && computeNormals) return 'got normals and computeNormals: true both.';
	if (!arrays.normals && !computeNormals) return 'got no normals and no computeNormals: true.';
	if (arrays.tangents && computeTangents) return 'got tangents and computeTangents: true both.';
	if (computeTangents && !arrays.uvs) return 'got computeTangents: true but no uvs.';
	if (arrays.joints && !arrays.weights) return 'got joints but no weights.';
	if (arrays.weights && !arrays.joints) return 'got weights but no joints.';
	if (arrays.targets && arrays.morphTargets)
		return 'got targets and morphTargets; a vertex holds either its morph data or a generated target record, not both.';
	if (arrays.morphTargets)
		return morphProblem(arrays.morphTargets, vertices, colorValues(arrays, vertices));
	return undefined;
}

/** The bytes that `length` values of a vertex type take in engine memory: whole words. */
function wordBytes(type: number, length: number): number {
	return Math.ceil((length * (VERTEX_TYPES[type]?.[0] ?? 4)) / 4) * 4;
}

/** The typed array of engine memory that holds `length` values of a vertex type from `address`. */
function memoryOf(core: CoreMemory, type: number, address: number, length: number) {
	if (type === VERTEX_TYPE_F32) return core.view(Float32Array, address, length);
	const integer = integerArrayFor(type);
	if (!integer) throw new Error(`no typed array holds vertex type ${type}`);
	return core.view(integer, address, length);
}

/**
 * Builds a mesh from checked arrays in the engine core, and returns its id. The arrays go into
 * engine memory one after another, each from a whole word, then the indices. With `cards`, the
 * vertex record that `targets` gives holds the mesh's leaf cards, which the mesh shaders thin.
 */
export function meshFromArrays(
	core: CoreMemory,
	arrays: MeshArrays,
	call: string,
	cards = false,
): number {
	const vertices = valuesOf(arrays.positions).array.length / 3;
	const indices = arrays.indices;
	const types = arrayTypes(arrays) as (number | undefined)[];
	let layout = 0;
	let typeFields = 0;
	let words = 0;
	for (const [k, spec] of ARRAYS.entries()) {
		const given = givenArray(arrays, spec.name);
		const type = types[k];
		if (given == null || type === undefined) continue;
		layout |= spec.bit;
		typeFields |= typeField(spec.location, type) ?? 0;
		words += wordBytes(type, valuesOf(given).array.length) / 4;
	}
	const colors = colorValues(arrays, vertices);
	if (colors === 4) layout |= MESH_ARRAYS_COLORS_ALPHA;
	if (indices) layout |= MESH_ARRAYS_INDICES;
	if (arrays.computeNormals) layout |= MESH_ARRAYS_COMPUTE_NORMALS;
	if (arrays.computeTangents) layout |= MESH_ARRAYS_COMPUTE_TANGENTS;
	if (cards) layout |= MESH_ARRAYS_CARDS;
	const indexCount = indices?.length ?? 0;
	const targets = morphTargetCount(arrays.morphTargets);
	let morphBits = 0;
	let morphWords = 0;
	for (const [name, bit] of MORPH_LISTS) {
		if (!arrays.morphTargets?.[name]) continue;
		morphBits |= bit;
		morphWords += targets * vertices * (name === 'colors' ? CORE_COLOR_VALUES : 3);
	}
	const address = core.checkGrowth(core.glue.meshArrays(words + indexCount + morphWords), call);
	let at = address;
	for (const [k, spec] of ARRAYS.entries()) {
		const given = arrays[spec.name];
		const type = types[k];
		if (given === undefined || type === undefined) continue;
		const { array } = valuesOf(given);
		memoryOf(core, type, at, array.length).set(array);
		at += wordBytes(type, array.length);
	}
	if (indices) core.u32(at, indexCount).set(indices);
	at += indexCount * 4;
	for (const [name] of MORPH_LISTS)
		for (const array of arrays.morphTargets?.[name] ?? []) {
			if (name === 'colors' && colors !== CORE_COLOR_VALUES) {
				// Colors without alpha take an alpha delta of 0 in the core's four values per vertex.
				const out = core.f32(at, vertices * CORE_COLOR_VALUES);
				out.fill(0);
				for (let v = 0; v < vertices; v++)
					for (let c = 0; c < colors; c++)
						out[v * CORE_COLOR_VALUES + c] = array[v * colors + c] as number;
				at += out.length * 4;
				continue;
			}
			core.f32(at, array.length).set(array);
			at += array.length * 4;
		}
	const id = core.glue.createMeshFromArrays(
		vertices,
		indexCount,
		layout,
		typeFields,
		targets,
		morphBits,
	);
	if (id === 0) throw arraysFailure(core, arrays, call);
	return id;
}

/** The error of a mesh that the engine core refused, naming the value it found wrong. */
function arraysFailure(core: CoreMemory, arrays: MeshArrays, call: string): EngineError {
	const { glue } = core;
	if (glue.lastErrorCode() !== BAD_ARRAYS) return coreFailure(glue, call);
	const problem = glue.lastErrorDetail(0);
	const at = glue.lastErrorDetail(1);
	if (problem === ARRAYS_PROBLEM_MORPH_TOO_LARGE) {
		const mib = ((at * MORPH_DELTA_BYTES) / 2 ** 20).toLocaleString('en-US', {
			maximumFractionDigits: 1,
		});
		return new EngineError(
			'E1206',
			`${call}() got morph targets that move a vertex more than 255 times, or that would pass the ${at.toLocaleString('en-US')} delta texels (${mib} MiB) that the engine holds for every mesh's targets together.`,
		);
	}
	if (problem === ARRAYS_PROBLEM_MORPH_NOT_FINITE) {
		const [name] = MORPH_LISTS[at >>> 28] ?? MORPH_LISTS[0];
		const vertices = valuesOf(arrays.positions).array.length / 3;
		// The core's place counts its own values per vertex; the arrays may hold fewer.
		const stored = name === 'colors' ? CORE_COLOR_VALUES : 3;
		const given = morphValues(name, colorValues(arrays, vertices));
		const value = (at & 0xfffffff) % (vertices * stored);
		const target = Math.floor((at & 0xfffffff) / (vertices * stored));
		const place = Math.floor(value / stored) * given + (value % stored);
		const found = arrays.morphTargets?.[name]?.[target]?.[place];
		return new EngineError(
			'E1206',
			`${call}() got ${found} at morphTargets.${name}[${target}][${place}].`,
		);
	}
	if (problem === ARRAYS_PROBLEM_MORPH_LENGTH)
		return new EngineError('E1206', `${call}() got morph targets that do not fit its vertices.`);
	if (problem === ARRAYS_PROBLEM_INDEX_OUT_OF_RANGE) {
		const index = arrays.indices?.[at];
		const vertices = valuesOf(arrays.positions).array.length / 3;
		return new EngineError(
			'E1206',
			`${call}() got the index ${index} at indices[${at}], past the last of ${vertices} vertices.`,
		);
	}
	// A value that is not a finite number: its array's code follows the problem's.
	const spec = ARRAYS.find(({ code }) => code === problem - ARRAYS_PROBLEM_NOT_FINITE);
	const given = spec && givenArray(arrays, spec.name);
	if (spec && given != null)
		return new EngineError(
			'E1206',
			`${call}() got ${valuesOf(given).array[at]} at ${spec.name}[${at}].`,
		);
	return new EngineError('E1206', `${call}() got arrays that do not make whole vertices.`);
}

/**
 * Builds a level that draws the live mesh `base`'s vertices with the triangles `indices`, and
 * returns its id: the level pays for its indices alone. Returns undefined when the base cannot
 * share its vertices, because the engine split it into parts or pose moves its vertices, or when
 * the base's page is full, so the caller gives the level its own arrays instead. Other failures
 * throw.
 */
export function meshFromLevel(
	core: CoreMemory,
	base: number,
	indices: Uint16Array | Uint32Array | readonly number[],
	call: string,
): number | undefined {
	const address = core.checkGrowth(core.glue.meshArrays(indices.length), call);
	core.u32(address, indices.length).set(indices);
	const id = core.glue.createLevelMesh(base, indices.length);
	// The level's indices may have grown the memory.
	core.refresh();
	if (id !== 0) return id;
	const { glue } = core;
	const refused =
		glue.lastErrorCode() === BAD_ARRAYS && glue.lastErrorDetail(0) === ARRAYS_PROBLEM_LEVEL_BASE;
	if (!refused) throw coreFailure(glue, call);
	return undefined;
}

/**
 * Builds a level of the live mesh `base`, which the engine split into parts, that draws the base's
 * own vertices with the triangles `indices`, in the base's numbering, and returns its id. The few
 * triangles that span the parts' seams draw from a copy of their vertices. A level with `pieces`
 * keeps the order of its triangles, which must come part by part as the parts draw them; one
 * whose triangles do not draws without pieces.
 */
export function meshFromSplitLevel(
	core: CoreMemory,
	base: number,
	indices: Uint32Array,
	call: string,
	pieces?: PiecesData,
): number {
	const address = stagePieces(core, pieces, indices.length, call);
	core.u32(address, indices.length).set(indices);
	const [count, groups] = pieceCounts(pieces);
	return core.checkGrowth(core.glue.createSplitLevel(base, count, groups, indices.length), call);
}

/**
 * The words of one piece, and of one group, in the staging words: its triangles, then its eight
 * floats of bounds.
 */
const PIECE_WORDS = 9;

/** The pieces and the groups that `pieces` hold. */
const pieceCounts = (pieces: PiecesData | undefined): [pieces: number, groups: number] => [
	pieces?.triangles.length ?? 0,
	pieces?.groups?.length ?? 0,
];

/**
 * Writes the `triangles` and `bounds` of `count` pieces or groups into `words`, nine words each.
 */
function stageRuns(
	words: Uint32Array,
	triangles: ArrayLike<number>,
	bounds: Float32Array,
	count: number,
): void {
	const floats = new Float32Array(words.buffer, words.byteOffset, count * PIECE_WORDS);
	for (let k = 0; k < count; k++) {
		words[k * PIECE_WORDS] = triangles[k] as number;
		floats.set(bounds.subarray(k * 8, k * 8 + 8), k * PIECE_WORDS + 1);
	}
}

/**
 * Writes `pieces` into the staging words, nine words a piece, then their groups, nine words a
 * group, with room for `more` words after them, and returns the address of those words.
 */
function stagePieces(
	core: CoreMemory,
	pieces: PiecesData | undefined,
	more: number,
	call: string,
): number {
	const [count, groups] = pieceCounts(pieces);
	const runs = (count + groups) * PIECE_WORDS;
	const at = core.checkGrowth(core.glue.meshArrays(runs + more), call);
	if (!pieces) return at;
	stageRuns(core.u32(at, count * PIECE_WORDS), pieces.triangles, pieces.bounds, count);
	if (pieces.groups && pieces.groupBounds)
		stageRuns(
			core.u32(at + count * PIECE_WORDS * 4, groups * PIECE_WORDS),
			pieces.groups,
			pieces.groupBounds,
			groups,
		);
	return at + runs * 4;
}

/**
 * Gives the live mesh `mesh` the pieces of its own triangle list, which follow the list's order.
 * Returns false when they do not fit the list, which then draws whole.
 */
export function setMeshPieces(
	core: CoreMemory,
	mesh: number,
	pieces: PiecesData,
	call: string,
): boolean {
	stagePieces(core, pieces, 0, call);
	const taken = core.glue.setMeshPieces(mesh, ...pieceCounts(pieces));
	// The pieces' table may have grown the memory, whether the mesh took them or not.
	core.refresh();
	return taken === 1;
}

/**
 * Gives the live mesh `mesh` pieces over a sorted list of its triangles of their own, which shares
 * its vertices, so the mesh keeps its own list. The list and pieces of an earlier call go. Returns
 * false when the mesh takes none: one whose parts would draw the list in another order.
 */
export function setMeshPieceList(
	core: CoreMemory,
	mesh: number,
	pieces: PiecesData & { indices: Uint32Array },
	call: string,
): boolean {
	const { indices } = pieces;
	core.u32(stagePieces(core, pieces, indices.length, call), indices.length).set(indices);
	const taken = core.glue.setMeshPieceList(mesh, ...pieceCounts(pieces), indices.length);
	// The list's indices may have grown the memory, whether the mesh took them or not.
	core.refresh();
	return taken === 1;
}

/**
 * The format bits of the attributes whose vertices pose or move: joints, and the vertex record,
 * apart from a record of leaf cards, which thins the cards with distance and leaves the shape that
 * levels plan from as it is.
 */
export function movingVertices(format: number): boolean {
	const joints = VERTEX_ATTRIBUTES[6]?.[0] ?? 0;
	const record = VERTEX_ATTRIBUTES[8]?.[0] ?? 0;
	return (format & joints) !== 0 || ((format & record) !== 0 && (format & VERTEX_CARDS) === 0);
}

/**
 * A mesh's vertices and triangles as the level planner reads them, which the core gives one part
 * of the mesh at a time: the vertex count, the index count and the format, then each attribute's
 * floats in the mesh's numbering, then the indices. The words own their buffer, which moves to a
 * job worker.
 */
export interface PlanningWords {
	readonly words: Uint32Array;
	/** The mesh's parts, which `readPlanningPart` reads one at a time. */
	readonly parts: number;
	/** The indices that the parts read so far gave. */
	indices: number;
	/**
	 * The parts that hold each vertex, one bit a part, for a mesh of several parts, up to
	 * `MAX_MASKED_PARTS`: the pieces of its lists follow the parts.
	 */
	readonly masks?: Uint32Array;
}

/** The words before a part's own in the core's answer: the mesh's four, then the part's two. */
const PART_HEADER = 6;

/**
 * Reads part `part` of the live mesh `mesh`'s vertices and triangles from the core into `into`, or
 * into new words sized for the whole mesh. Each part holds at most 65,535 vertices, so a read
 * takes a few milliseconds whatever the mesh's size, and a large mesh reads over several calls.
 */
export function readPlanningPart(
	core: CoreMemory,
	mesh: number,
	part: number,
	call: string,
	into?: PlanningWords,
): PlanningWords {
	const at = core.checkGrowth(core.glue.meshPlanningPart(mesh, part), call);
	const head = core.u32(at, PART_HEADER);
	const vertices = head[1] as number;
	const format = head[3] as number;
	const count = head[4] as number;
	const indices = head[5] as number;
	let floats = 0;
	for (const [location, size] of PLANNED_ATTRIBUTES)
		if (holdsAttribute(format, location)) floats += size;
	let read = into;
	if (!read) {
		const all = head[2] as number;
		const words = new Uint32Array(3 + floats * vertices + all);
		words[0] = vertices;
		words[1] = all;
		words[2] = format;
		const parts = head[0] as number;
		const masked = parts > 1 && parts <= MAX_MASKED_PARTS;
		read = { words, parts, indices: 0, ...(masked && { masks: new Uint32Array(vertices) }) };
	}
	const { words, masks } = read;
	const body = core.u32(at + PART_HEADER * 4, count * (1 + floats) + indices);
	if (masks)
		for (let local = 0; local < count; local++) {
			const own = body[local] as number;
			masks[own] = (masks[own] as number) | (1 << part);
		}
	let from = count;
	let to = 3;
	for (const [location, size] of PLANNED_ATTRIBUTES) {
		if (!holdsAttribute(format, location)) continue;
		for (let local = 0; local < count; local++) {
			const own = body[local] as number;
			for (let c = 0; c < size; c++)
				words[to + own * size + c] = body[from + local * size + c] as number;
		}
		from += count * size;
		to += vertices * size;
	}
	words.set(body.subarray(from, from + indices), to + read.indices);
	read.indices += indices;
	return read;
}

/**
 * Gives the live mesh `mesh` the triangles `indices` in place of the ones it draws, which name its
 * own vertices: how a staged level replaces its base's triangles as each part of its file
 * downloads. Returns false when the mesh cannot take another triangle list, because it is split
 * into parts, morphed, a level of its own, or drawn as lines. Other failures throw.
 */
export function replaceMeshIndices(
	core: CoreMemory,
	mesh: number,
	indices: Uint16Array | Uint32Array | readonly number[],
	call: string,
): boolean {
	const address = core.checkGrowth(core.glue.meshArrays(indices.length), call);
	core.u32(address, indices.length).set(indices);
	if (core.glue.replaceMeshIndices(mesh, indices.length) === 0) return true;
	const { glue } = core;
	const code = glue.lastErrorCode();
	// A mesh that refuses the list, and a fault of the mesh store, leave the mesh as it was.
	if (code === BAD_ARRAYS) return false;
	if (code === RENDER_FAULT && glue.lastErrorDetail(0) === MESH_PROBLEM) return false;
	throw coreFailure(glue, call);
}

/** The last vertex shader location whose attribute takes updates: the colors. */
const LAST_UPDATABLE = 5;
/** The location of the four-number vertex record, which also takes updates. */
const RECORD_LOCATION = 8;

/** The format bit of the attribute that makes a mesh refuse updates: the joints. */
const POSED_BITS = VERTEX_ATTRIBUTES[6]?.[0] ?? 0;

/** A mesh's vertex count and vertex format, as updates of its vertices read them. */
export interface VertexLayout {
	readonly count: number;
	readonly format: number;
	/** True for a mesh with morph targets, whose morph attribute takes no updates. */
	readonly posed?: boolean;
}

/** The typed array class that holds values of a vertex type, as `INTEGER_ARRAYS` names them. */
function arrayClass(type: number): HeapConstructor<Float32Array | IntegerArray> {
	if (type === VERTEX_TYPE_F32) return Float32Array;
	const integer = integerArrayFor(type);
	if (!integer) throw new Error(`no typed array holds vertex type ${type}`);
	return integer;
}

/**
 * What is wrong with an update of attribute `name` of a mesh, or undefined when it fits. Returns
 * the attribute's spec, type and values per vertex in `out`.
 */
function updateProblem(
	layout: VertexLayout,
	name: UpdatableAttribute,
	values: Float32Array | IntegerArray | readonly number[],
	start: number,
	count: number,
	out: { spec?: ArraySpec; type: number; components: number },
): string | undefined {
	const spec = SPEC_BY_NAME.get(name);
	if (!spec || (spec.location > LAST_UPDATABLE && spec.location !== RECORD_LOCATION))
		return `got ${String(name)}; updates take positions, normals, uvs, uvs1, colors, tangents or targets.`;
	if (layout.posed || layout.format & POSED_BITS)
		return 'got a mesh with joints or morph targets, whose vertices take no updates.';
	const attributes = VERTEX_ATTRIBUTES[spec.location];
	const bit = attributes?.[0] ?? 0;
	const shift = attributes?.[2] ?? 0;
	const types = attributes?.[3] ?? NO_TYPES;
	if (bit !== 0 && (layout.format & bit) === 0) return `got ${name} for a mesh without ${name}.`;
	const width = 32 - Math.clz32(Math.max(types.length - 1, 0));
	const type = types[(layout.format >>> shift) & ((1 << width) - 1)] ?? VERTEX_TYPE_F32;
	const kind = arrayClass(type);
	const fits = Array.isArray(values) ? type === VERTEX_TYPE_F32 : values instanceof kind;
	if (!fits)
		return `got ${name} in ${withArticle(className(values))}; the mesh keeps its ${name} in ${withArticle(kind.name)}${type === VERTEX_TYPE_F32 ? ' or a plain array' : ''}.`;
	const vertices = layout.count;
	let components = spec.perVertex;
	if (components === 0) components = values.length === vertices * 3 ? 3 : 4;
	if (values.length !== vertices * components)
		return spec.perVertex === 0
			? `got ${values.length} numbers in ${name} for ${vertices} vertices, not ${vertices * 3} or ${vertices * 4}.`
			: `got ${values.length} numbers in ${name} for ${vertices} vertices, not ${vertices * components}.`;
	if (!Number.isInteger(start) || !Number.isInteger(count) || start < 0 || count < 0)
		return `got start ${start} and count ${count}; both take whole numbers of 0 or more.`;
	if (start + count > vertices)
		return `got vertices ${start} to ${start + count - 1}, past the last of ${vertices} vertices.`;
	out.spec = spec;
	out.type = type;
	out.components = components;
	return undefined;
}

/** What `updateProblem` found out about a fitting update, kept from call to call. */
const fitting: { spec?: ArraySpec; type: number; components: number } = {
	type: 0,
	components: 0,
};

/**
 * Writes new values of attribute `name` into vertices `start` to `start + count` of the mesh with
 * id `id` and layout `layout`. `values` holds the attribute's values of every vertex, as
 * `geometry.fromArrays` takes them, and the update copies those of the vertices it names. Throws
 * E1206 for an update that does not fit the mesh, which then keeps its vertices. Allocates nothing
 * unless the engine's memory grows.
 */
export function updateVertices(
	core: CoreMemory,
	id: number,
	layout: VertexLayout,
	name: UpdatableAttribute,
	values: Float32Array | IntegerArray | readonly number[],
	start: number,
	count: number,
	call: string,
): void {
	const problem = updateProblem(layout, name, values, start, count, fitting);
	if (problem) throw new EngineError('E1206', `${call}() ${problem}`);
	const { spec, type, components } = fitting;
	if (!spec || count === 0) return;
	const kind = arrayClass(type);
	const length = count * components;
	const words = Math.ceil((length * kind.BYTES_PER_ELEMENT) / 4);
	const address = core.checkGrowth(core.glue.meshArrays(words), call);
	const heap = core.heap(kind);
	const at = address / kind.BYTES_PER_ELEMENT;
	const from = start * components;
	if (from === 0 && length === values.length && !Array.isArray(values))
		heap.set(values as ArrayLike<number>, at);
	else for (let k = 0; k < length; k++) heap[at + k] = values[from + k] as number;
	const status = core.glue.updateVertices(id, spec.location, components, start, count);
	if (status === 0) return;
	const { glue } = core;
	if (glue.lastErrorCode() !== BAD_ARRAYS) throw coreFailure(glue, call);
	const found = glue.lastErrorDetail(0);
	if (found === ARRAYS_PROBLEM_POSED)
		throw new EngineError(
			'E1206',
			`${call}() got a mesh with joints or morph targets, whose vertices take no updates.`,
		);
	if (found === ARRAYS_PROBLEM_NOT_FINITE) {
		const place = from + glue.lastErrorDetail(1);
		throw new EngineError('E1206', `${call}() got ${values[place]} at ${name}[${place}].`);
	}
	throw new EngineError('E1206', `${call}() got values that do not fit the mesh.`);
}
