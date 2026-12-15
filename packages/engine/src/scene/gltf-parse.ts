// The glTF loader's parser, which runs in the glTF worker (workers/gltf-worker.ts), off the sketch's
// frames. It reads a .glb or .gltf file's JSON and binary chunk, checks every index, offset and
// count before it reads or allocates, and turns the file into plain data that the loader on the
// sketch thread (gltf.ts) makes engine resources from: each mesh's vertex arrays, tightly packed in
// the types the file holds them in, the node tree with parents first, the materials as the
// engine's options, the textures each material uses with their color space and texture
// coordinates, the lights, the nodes with instancing, and the primitives that an add-on's
// extension handler reads, with every attribute as floats. It decodes no image: the worker decodes
// the images that the file holds, and the loader those it names by address. It allocates only what
// it returns, so a file with huge counts fails with E1416 before it allocates anything.
//
// Buffer views compressed with meshopt, and primitives compressed with Draco, decode through the
// decoders that the caller passes in. The worker loads each decoder only for a file that needs it.
//
// The module imports its sibling modules of the glTF worker, the host text service and the
// plain-JS light-map placement that the asset tool shares.

import { needleLightMap } from '@null3d/baked-light/placement';
import { decodeBase64 } from '../host/services/base64';
import { utf8Decode } from '../host/services/text';
import { url as hostUrl } from '../host/services/url';
import { FILE_LIMITS, FileBudget, type FileLimits, imageSize, imageTooLarge } from './file-limits';
import {
	type AnimationData,
	type MorphTargetsData,
	morphWeights,
	parseAnimation,
	parseMorphTargets,
} from './gltf-animation';
import {
	type AccessorArray,
	broken,
	count,
	type Entry,
	entry,
	extensionOf,
	finite,
	GltfError,
	index,
	list,
	normalizedScale,
	numbers,
	type Reader,
	text,
	toFloats,
	unit,
} from './gltf-json';
import { decomposeColumns } from './gltf-math';

export { type AccessorArray, GltfError, type GltfErrorCode } from './gltf-json';

/** The extensions that the loader reads. A file that requires any other fails with E1417. */
export const READ_EXTENSIONS: readonly string[] = [
	'KHR_mesh_quantization',
	'KHR_texture_basisu',
	'EXT_texture_webp',
	'EXT_texture_avif',
	'KHR_texture_transform',
	'KHR_materials_unlit',
	'KHR_materials_emissive_strength',
	'KHR_materials_specular',
	'KHR_materials_ior',
	'KHR_materials_transmission',
	'KHR_materials_volume',
	'KHR_materials_dispersion',
	'KHR_materials_diffuse_transmission',
	'KHR_materials_volume_scatter',
	'KHR_materials_clearcoat',
	'KHR_materials_sheen',
	'KHR_materials_iridescence',
	'KHR_materials_anisotropy',
	'KHR_lights_punctual',
	'KHR_animation_pointer',
	'KHR_node_visibility',
	'EXT_mesh_gpu_instancing',
	'MSFT_lod',
	'KHR_meshopt_compression',
	'EXT_meshopt_compression',
	'KHR_draco_mesh_compression',
	'NEEDLE_lightmaps',
	'NEEDLE_components',
	// The asset tool's own extensions, which sit on a primitive: the stored tree that raycasts
	// walk, the blocker that hides what lies behind it, and the tree of cluster patches.
	'NULL3D_mesh_bvh',
	'NULL3D_occluder',
	'NULL3D_clusters',
	'NULL3D_pieces',
];

/**
 * The glTF extensions that an add-on reads, with the package that reads it. A file that requires
 * one of them without that add-on fails with E1417, whose message names the package to import.
 * An add-on that registers a handler reads its extensions, and no message names it. A file that
 * only uses one of them draws without its data, and development builds name the package that
 * reads it.
 */
export const ADDON_EXTENSIONS: Readonly<Record<string, string>> = {
	KHR_gaussian_splatting: '@null3d/splats',
};

/**
 * The extensions that a file lists in `extensionsUsed` and that neither the loader nor a
 * registered add-on reads, each with the add-on's package where one reads it. A name that the file
 * lists twice comes once. The loader warns about them in development builds alone.
 */
function unreadExtensions(
	json: Json,
	handled: readonly string[],
): { name: string; addon?: string }[] | undefined {
	let unread: { name: string; addon?: string }[] | undefined;
	const seen = new Set<string>();
	for (const value of list(json.extensionsUsed, 'extensionsUsed')) {
		const name = typeof value === 'string' ? value : String(value);
		if (READ_EXTENSIONS.includes(name) || handled.includes(name) || seen.has(name)) continue;
		seen.add(name);
		const addon = ADDON_EXTENSIONS[name];
		const found = addon ? { name, addon } : { name };
		if (unread) unread.push(found);
		else unread = [found];
	}
	return unread;
}

/**
 * The extensions that give a texture an image in another format, in the order the loader takes
 * them, as three.js's GLTFLoader does: KTX2 first, which stays compressed on the GPU, then WebP,
 * which decodes faster than AVIF. Every browser that runs the engine decodes both, so the
 * texture's own `source`, a fallback for loaders without them, is used only when none is given.
 */
const IMAGE_EXTENSIONS = ['KHR_texture_basisu', 'EXT_texture_webp', 'EXT_texture_avif'] as const;

/**
 * The two names of meshopt compression. The Khronos extension reads the vendor one's data, and
 * adds a newer vertex codec and a color filter, which the decoder reads under either name.
 */
const MESHOPT_EXTENSIONS = ['KHR_meshopt_compression', 'EXT_meshopt_compression'] as const;

/**
 * Decodes one buffer view of meshopt data into `target`, which holds `count` elements of `stride`
 * bytes, as meshoptimizer's `decodeGltfBuffer` does. Throws when the data does not decode.
 */
export type MeshoptDecode = (
	target: Uint8Array,
	count: number,
	stride: number,
	source: Uint8Array,
	mode: string,
	filter: string,
) => void;

/** The extension that compresses a primitive's vertices and triangles with Draco. */
const DRACO = 'KHR_draco_mesh_compression';

/** One attribute that a primitive's Draco data holds, as its accessor describes it. */
export interface DracoAttribute {
	/** The attribute's id in the Draco data. */
	id: number;
	/** Its glTF name, such as NORMAL, which decides whether the decoder quantizes its floats. */
	name: string;
	componentType: number;
	components: number;
	normalized: boolean;
}

/** What one primitive's Draco data must decode to, as its accessors give it. */
export interface DracoRequest {
	/** The vertices of every attribute. */
	vertices: number;
	/** The indices that the primitive's index accessor holds, or undefined without one. */
	indices: number | undefined;
	attributes: DracoAttribute[];
	/** Takes the bytes of each array from the file's budget before the decoder makes it. */
	take(bytes: number, what: string): void;
}

/**
 * A primitive's decoded arrays: each attribute in the order of the request, in its accessor's type
 * or quantized into a smaller one, and three indices per triangle.
 */
export interface DracoDecoded {
	attributes: { array: AccessorArray; componentType: number; normalized: boolean }[];
	indices: Uint16Array | Uint32Array;
}

/** Decodes one primitive's Draco data. Throws when it does not decode to what the request says. */
export type DracoDecode = (source: Uint8Array, request: DracoRequest) => DracoDecoded;

/** The decoders that a file's compressed data needs. */
export interface GltfDecoders {
	meshopt?: MeshoptDecode;
	draco?: DracoDecode;
}

/**
 * The strides that each meshopt mode and filter allow, as the extension's rules give them. Tables
 * that the file's text names a key of are maps, so a name such as "constructor" finds nothing.
 */
const MESHOPT_MODES: ReadonlyMap<string, (stride: number) => boolean> = new Map([
	['ATTRIBUTES', (stride: number) => stride % 4 === 0 && stride >= 4 && stride <= 256],
	['TRIANGLES', (stride: number) => stride === 2 || stride === 4],
	['INDICES', (stride: number) => stride === 2 || stride === 4],
]);
const MESHOPT_FILTERS: ReadonlyMap<string, (stride: number) => boolean> = new Map([
	['NONE', () => true],
	['OCTAHEDRAL', (stride: number) => stride === 4 || stride === 8],
	['QUATERNION', (stride: number) => stride === 8],
	['EXPONENTIAL', (stride: number) => stride % 4 === 0],
	['COLOR', (stride: number) => stride === 4 || stride === 8],
]);

/** The meshopt extension of a buffer or a buffer view, under either name, or undefined. */
function meshoptOf(value: unknown): Entry | undefined {
	const extensions = (value as Entry | null | undefined)?.extensions as Entry | undefined;
	if (typeof extensions !== 'object' || extensions === null) return undefined;
	for (const name of MESHOPT_EXTENSIONS) {
		const extension = extensions[name];
		if (typeof extension === 'object' && extension !== null) return extension as Entry;
	}
	return undefined;
}

/** True when a file has a buffer view of meshopt data, which only the meshopt decoder reads. */
export function usesMeshopt(container: GltfContainer): boolean {
	const views = container.json.bufferViews;
	return Array.isArray(views) && views.some((view) => meshoptOf(view) !== undefined);
}

/** True when a primitive of a file holds Draco data, which only the Draco decoder reads. */
export function usesDraco(container: GltfContainer): boolean {
	const meshes = container.json.meshes;
	return (
		Array.isArray(meshes) &&
		meshes.some(
			(mesh) =>
				Array.isArray((mesh as Entry | null)?.primitives) &&
				((mesh as Entry).primitives as unknown[]).some(
					(primitive) => ((primitive as Entry | null)?.extensions as Entry | undefined)?.[DRACO],
				),
		)
	);
}

/**
 * The most bytes that one accessor may read: WebGPU's portable limit on a buffer's size. It also
 * bounds an accessor without a buffer view, which the parser fills with zeros.
 */
export const MAX_ACCESSOR_BYTES = FILE_LIMITS.itemBytes;

// Numbers of the glTF 2.0 specification.
const GLB_MAGIC = 0x46546c67;
const GLB_JSON = 0x4e4f534a;
const GLB_BIN = 0x004e4942;
const GLB_HEADER_BYTES = 12;
const BYTE = 5120;
const UNSIGNED_BYTE = 5121;
const SHORT = 5122;
const UNSIGNED_SHORT = 5123;
const UNSIGNED_INT = 5125;
const FLOAT = 5126;
const TRIANGLES = 4;
const TRIANGLE_STRIP = 5;
const TRIANGLE_FAN = 6;
const NEAREST = 9728;
const NEAREST_MIPMAP_NEAREST = 9984;
const CLAMP_TO_EDGE = 33071;
const MIRRORED_REPEAT = 33648;

/**
 * The index of refraction that stands for KHR_materials_ior's 0, which the extension allows for a
 * surface that reflects nearly all light, as three.js's GLTFLoader reads it.
 */
const IOR_OF_ZERO = 1000;

/**
 * A material's index of refraction from its KHR_materials_ior extension: glTF's default of 1.5
 * without one, and 1 or more, or 0, which stands for a very large index.
 */
function indexOfRefraction(extension: Entry | undefined, what: string): number {
	const ior = finite(extension?.ior ?? 1.5, `${what}'s ior`);
	if (ior === 0) return IOR_OF_ZERO;
	if (ior < 1) broken(`${what}'s ior is ${ior}, and it takes 0 or 1 or more`);
	return ior;
}

/** The texture infos of a layered material's maps, each pair packed into one texture. */
interface LayerTextures {
	coat?: unknown;
	coatRoughness?: unknown;
	coatNormal?: unknown;
	sheenColor?: unknown;
	sheenRoughness?: unknown;
	iridescence?: unknown;
	iridescenceThickness?: unknown;
	anisotropy?: unknown;
}

/** True when two texture infos read one texture the same way: its index, coordinates and transform. */
function sameTexture(a: Entry, b: Entry): boolean {
	return (
		a.index === b.index &&
		(a.texCoord ?? 0) === (b.texCoord ?? 0) &&
		JSON.stringify(a.extensions ?? {}) === JSON.stringify(b.extensions ?? {})
	);
}

/**
 * The texture infos of a layered material's maps. glTF packs the clear coat and its roughness into
 * the red and green of one texture, and the sheen's color and roughness into the color and alpha
 * of one. The engine draws each pair from one texture, so a pair of two textures keeps the first,
 * and `notes` says so. The layers' maps take the same places, so a material keeps the coat's and
 * the sheen's maps or the iridescence's, and the anisotropy's map takes the sheen's place, and
 * `notes` says what it leaves out.
 */
function layerTextures(
	coat: Entry,
	sheen: Entry,
	film: Entry,
	anisotropy: Entry,
	what: string,
	notes: string[],
): LayerTextures {
	const pair = (first: unknown, second: unknown, name: string): [unknown, unknown] => {
		if (first === undefined || second === undefined) return [first, second];
		if (sameTexture(entry(first, what), entry(second, what))) return [first, first];
		notes.push(`${what}'s ${name}, which is not the texture of its pair and is not drawn`);
		return [first, undefined];
	};
	const [coatMap, coatRoughness] = pair(
		coat.clearcoatTexture,
		coat.clearcoatRoughnessTexture,
		'clearcoatRoughnessTexture',
	);
	const [sheenColor, sheenRoughness] = pair(
		sheen.sheenColorTexture,
		sheen.sheenRoughnessTexture,
		'sheenRoughnessTexture',
	);
	const coatSheen = [
		coatMap,
		coatRoughness,
		coat.clearcoatNormalTexture,
		sheenColor,
		sheenRoughness,
	].some((texture) => texture !== undefined);
	const iridescence = film.iridescenceTexture;
	const iridescenceThickness = film.iridescenceThicknessTexture;
	const map = anisotropy.anisotropyTexture;
	if (coatSheen && (iridescence ?? iridescenceThickness ?? map) !== undefined)
		notes.push(
			`${what}'s iridescence or anisotropy textures, which the engine does not draw beside a clear coat's or a sheen's`,
		);
	return {
		coat: coatMap,
		coatRoughness,
		coatNormal: coat.clearcoatNormalTexture,
		sheenColor,
		sheenRoughness,
		iridescence: coatSheen ? undefined : iridescence,
		iridescenceThickness: coatSheen ? undefined : iridescenceThickness,
		anisotropy: coatSheen ? undefined : map,
	};
}

/**
 * A layered material's values from its glTF material extensions. An extension that the material
 * does not have gives no values, so a material pays nothing for another layer's effect.
 */
function layersOf(
	coat: Entry | undefined,
	sheen: Entry | undefined,
	film: Entry | undefined,
	anisotropy: Entry | undefined,
	what: string,
): LayersData {
	const color = numbers(sheen?.sheenColorFactor, 3, [0, 0, 0], `${what}'s sheenColorFactor`);
	if (color.some((c) => c < 0 || c > 1))
		broken(`${what}'s sheenColorFactor has a component outside 0 to 1`);
	const layers: LayersData = {
		clearcoat: unit(coat?.clearcoatFactor ?? 0, `${what}'s clearcoatFactor`),
		clearcoatRoughness: unit(
			coat?.clearcoatRoughnessFactor ?? 0,
			`${what}'s clearcoatRoughnessFactor`,
		),
		clearcoatNormalScale: finite(
			(coat?.clearcoatNormalTexture as Entry | undefined)?.scale ?? 1,
			`${what}'s clearcoat normal scale`,
		),
		sheenColor: [color[0] as number, color[1] as number, color[2] as number],
		sheenRoughness: unit(sheen?.sheenRoughnessFactor ?? 0, `${what}'s sheenRoughnessFactor`),
	};
	if (film !== undefined) {
		const ior =
			film.iridescenceIor === undefined
				? 1.3
				: finite(film.iridescenceIor, `${what}'s iridescenceIor`);
		if (ior < 1) broken(`${what}'s iridescenceIor is ${ior}, and it takes 1 or more`);
		const least = unit(
			film.iridescenceThicknessMinimum ?? 100,
			`${what}'s iridescenceThicknessMinimum`,
			Infinity,
		);
		const most = unit(
			film.iridescenceThicknessMaximum ?? 400,
			`${what}'s iridescenceThicknessMaximum`,
			Infinity,
		);
		if (least > most)
			broken(
				`${what}'s iridescenceThicknessMinimum is ${least} and its maximum ${most}, and the minimum takes no more than the maximum`,
			);
		layers.iridescence = unit(film.iridescenceFactor ?? 0, `${what}'s iridescenceFactor`);
		layers.iridescenceIor = ior;
		layers.iridescenceThicknessRange = [least, most];
	}
	if (anisotropy !== undefined) {
		layers.anisotropy = unit(anisotropy.anisotropyStrength ?? 0, `${what}'s anisotropyStrength`);
		layers.anisotropyRotation = finite(
			anisotropy.anisotropyRotation ?? 0,
			`${what}'s anisotropyRotation`,
		);
	}
	return layers;
}

/**
 * How a material lets light through, from its KHR_materials_transmission and KHR_materials_volume
 * extensions, or none for a transmission factor of 0. A masked material keeps its transmission:
 * its cut-out leaves the pixels that let light through, as three.js draws one.
 */
function transmissionOf(
	transmission: Entry | undefined,
	volume: Entry,
	what: string,
): TransmissionData | undefined {
	const factor = unit(transmission?.transmissionFactor ?? 0, `${what}'s transmissionFactor`);
	if (factor === 0) return undefined;
	return { factor, ...volumeOf(volume, what) };
}

/**
 * The volume under a surface, from its KHR_materials_volume extension: a thin wall that absorbs
 * nothing where the material has none.
 */
function volumeOf(volume: Entry, what: string): VolumeData {
	const color = numbers(volume.attenuationColor, 3, [1, 1, 1], `${what}'s attenuationColor`);
	if (color.some((c) => c < 0 || c > 1))
		broken(`${what}'s attenuationColor has a component outside 0 to 1`);
	const given = volume.attenuationDistance;
	const distance = given === undefined ? Infinity : finite(given, `${what}'s attenuationDistance`);
	if (!(distance > 0))
		broken(`${what}'s attenuationDistance is ${distance}, and it takes more than 0`);
	return {
		thickness: unit(volume.thicknessFactor ?? 0, `${what}'s thicknessFactor`, Infinity),
		attenuationColor: [color[0] as number, color[1] as number, color[2] as number],
		attenuationDistance: distance,
	};
}

/**
 * The volume's dispersion, from KHR_materials_dispersion: 20 divided by the Abbe number, 0 or more,
 * and 0 for a material without the extension.
 */
function dispersionOf(extension: Entry | undefined, what: string): number {
	const dispersion = finite(extension?.dispersion ?? 0, `${what}'s dispersion`);
	if (dispersion < 0) broken(`${what}'s dispersion is ${dispersion}, and it takes 0 or more`);
	return dispersion;
}

/**
 * How a material lets light through to its other side, from its
 * KHR_materials_diffuse_transmission and KHR_materials_volume extensions, or none without the
 * extension. KHR_materials_transmission wins where the material lets light through that way too,
 * and a clear coat or a sheen wins where the material is `layered`; `notes` says so.
 */
function diffuseTransmissionOf(
	diffuse: Entry | undefined,
	volume: Entry,
	what: string,
	transmits: boolean,
	layered: boolean,
	notes: string[],
): DiffuseTransmissionData | undefined {
	if (diffuse === undefined) return undefined;
	if (transmits) {
		notes.push(`${what}'s diffuse transmission, which its transmission replaces in the engine`);
		return undefined;
	}
	if (layered) {
		notes.push(
			`${what}'s diffuse transmission, which the engine does not draw beside a clear coat, a sheen, iridescence or anisotropy`,
		);
		return undefined;
	}
	const color = numbers(
		diffuse.diffuseTransmissionColorFactor,
		3,
		[1, 1, 1],
		`${what}'s diffuseTransmissionColorFactor`,
	);
	if (color.some((c) => c < 0 || c > 1))
		broken(`${what}'s diffuseTransmissionColorFactor has a component outside 0 to 1`);
	if (volume.thicknessTexture !== undefined)
		notes.push(
			`${what}'s thickness texture, which the engine does not draw for a material that lets light through to its other side`,
		);
	return {
		factor: unit(diffuse.diffuseTransmissionFactor ?? 0, `${what}'s diffuseTransmissionFactor`),
		color: [color[0] as number, color[1] as number, color[2] as number],
		...volumeOf(volume, what),
	};
}

/**
 * How far light spreads under a surface, from its draft KHR_materials_volume_scatter extension and
 * its KHR_materials_volume extension's attenuation distance, or none where it spreads nowhere: the
 * extension is missing, its multiscatter color is black, or the volume absorbs nothing, which
 * would spread the light without end. `notes` says what the engine leaves out.
 */
function scatterOf(
	scatter: Entry | undefined,
	volume: Entry,
	what: string,
	notes: string[],
): ScatterData | undefined {
	if (scatter === undefined) return undefined;
	const color = numbers(scatter.multiscatterColor, 3, [0, 0, 0], `${what}'s multiscatterColor`);
	if (color.some((c) => c < 0 || c > 1))
		broken(`${what}'s multiscatterColor has a component outside 0 to 1`);
	if ((scatter.scatterAnisotropy ?? 0) !== 0)
		notes.push(`${what}'s scatterAnisotropy, which the engine does not draw`);
	const { attenuationDistance } = volumeOf(volume, what);
	const widest = Math.max(...color);
	if (widest === 0) return undefined;
	if (!Number.isFinite(attenuationDistance)) {
		notes.push(`${what}'s volume scatter without an attenuation distance, which spreads no light`);
		return undefined;
	}
	const share = (c: number | undefined) => (c as number) / widest;
	return {
		radius: attenuationDistance * widest,
		color: [share(color[0]), share(color[1]), share(color[2])],
	};
}

/**
 * Each component type's bytes and the typed array that holds it. Callers look it up by a number,
 * which never names a property that every object has.
 */
const COMPONENTS: Readonly<Record<number, readonly [bytes: number, type: TypedArrayClass]>> = {
	[BYTE]: [1, Int8Array],
	[UNSIGNED_BYTE]: [1, Uint8Array],
	[SHORT]: [2, Int16Array],
	[UNSIGNED_SHORT]: [2, Uint16Array],
	[UNSIGNED_INT]: [4, Uint32Array],
	[FLOAT]: [4, Float32Array],
};

/** Each accessor type's components. */
const TYPES: ReadonlyMap<unknown, number> = new Map<unknown, number>([
	['SCALAR', 1],
	['VEC2', 2],
	['VEC3', 3],
	['VEC4', 4],
	['MAT2', 4],
	['MAT3', 9],
	['MAT4', 16],
]);

type TypedArrayClass =
	| Int8ArrayConstructor
	| Uint8ArrayConstructor
	| Int16ArrayConstructor
	| Uint16ArrayConstructor
	| Uint32ArrayConstructor
	| Float32ArrayConstructor;

/** An attribute's values in the type the file holds them in, as `geometry.fromArrays` takes them. */
export interface VertexData {
	array: Float32Array | Int8Array | Uint8Array | Int16Array | Uint16Array;
	normalized: boolean;
}

/** One primitive of a mesh: its vertex arrays, its triangles and its material. */
export interface PrimitiveData {
	/**
	 * The file accessor that each attribute reads, by glTF name such as `POSITION`, and under
	 * `indices` the accessor of its triangles, for a primitive that reads the file's accessors.
	 * Undefined for a Draco primitive, whose attributes come from Draco's own ids. Two primitives
	 * that name one accessor read the same vertices, which the asset tool's levels do: each names
	 * its base mesh's accessors.
	 */
	accessors?: Readonly<Record<string, number>>;
	positions: VertexData;
	normals?: VertexData;
	uvs?: VertexData;
	uvs1?: VertexData;
	colors?: VertexData;
	tangents?: VertexData;
	joints?: VertexData;
	weights?: VertexData;
	/**
	 * The asset tool's record of the primitive's leaf cards (`_CARD`): each vertex's card anchor in
	 * the units of its positions, then its card's rank, as floats or whole 16-bit numbers.
	 */
	cards?: VertexData;
	/** Three indices per triangle, or none when each three vertices in a row make one. */
	indices?: Uint16Array | Uint32Array;
	/** The material's index in the file, or -1 for glTF's default material. */
	material: number;
	/**
	 * The lowest and highest position on each axis, from the position accessor. A copy that a skin
	 * moves holds the box of its vertices at rest instead, in the space of the copy's group.
	 */
	min: [number, number, number];
	max: [number, number, number];
	/** The place of a copy that joints move, where its vertices lie at rest without skinning. */
	rest?: RestPlace;
	/** The deltas of the primitive's morph targets, when it has any. */
	morph?: MorphTargetsData;
	/**
	 * The stored tree over the primitive's triangles (`NULL3D_mesh_bvh`), which raycasts load
	 * instead of building one.
	 */
	bvh?: Uint8Array;
	/**
	 * True when the primitive blocks the view for software occlusion culling (`NULL3D_occluder`),
	 * with the blocker to draw in its place when the file holds one.
	 */
	occluder?: true | BlockerData;
	/**
	 * The tree of cluster patches over the primitive's triangles (`NULL3D_clusters`), which views
	 * draw patch by patch where their error lets them.
	 */
	patches?: PatchesData;
	/**
	 * The pieces of the primitive's triangle list (`NULL3D_pieces`), which copies cull one by one.
	 */
	pieces?: PiecesData;
	/**
	 * The triangles whose second texture coordinates have no area, when the parse checks light map
	 * coordinates. Such a triangle samples one texel of a light map, whatever its place on the
	 * surface.
	 */
	collapsedUv1?: number;
}

/**
 * The pieces of a triangle list, as the asset tool sorts them: the triangles of each piece, one
 * piece after another in the list's order, and eight floats of each piece's bounds, its bounding
 * sphere's centre and radius, then its cone's axis and cutoff. A large list's pieces also split
 * into groups of up to 128 triangles: `groups` holds the triangles of each group, one group after
 * another in the list's order, and the groups of each piece hold its triangles and no other.
 * `groupBounds` holds eight floats of each group's bounds, as `bounds` holds a piece's.
 */
export interface PiecesData {
	triangles: Uint32Array;
	bounds: Float32Array;
	groups?: Uint8Array;
	groupBounds?: Float32Array;
}

/**
 * A tree of cluster patches: every patch's triangles, its bounding sphere and its error, as the
 * asset tool builds them. `indices` holds every patch's triangles one patch after another, and
 * each patch's `first` and `count` name its run of them. `words` holds each patch's first index,
 * index count, its parent's place plus one (0 for the root) and its error's bits, four integers
 * each; `bounds` holds its centre and radius, four floats each. `current` is true for a tree of the
 * layout that the engine draws, {@link CLUSTERS_VERSION}. A file that names no version holds the
 * first layout.
 */
export interface PatchesData {
	indices: Uint32Array;
	bounds: Float32Array;
	words: Uint32Array;
	root: number;
	current: boolean;
}

/**
 * Where a mesh that joints move lies at rest when nothing skins it, as instance batches draw it: a
 * 3 × 4 matrix by rows in the space of the copy's group. `exact` is false for a skinned mesh whose
 * rest pose is not its bind pose, which no one matrix places.
 */
export interface RestPlace {
	matrix: number[];
	exact: boolean;
}

/** A blocker mesh: three floats per corner, and three indices per triangle. */
export interface BlockerData {
	positions: Float32Array;
	indices: Uint32Array;
}

/** The extension that holds a primitive's stored tree over its triangles. */
export const MESH_BVH = 'NULL3D_mesh_bvh';
/** The extension that makes a primitive block the view, with a blocker mesh or with its own. */
export const OCCLUDER = 'NULL3D_occluder';
/** The extension that holds a primitive's tree of cluster patches. */
export const CLUSTERS = 'NULL3D_clusters';
/** The extension that holds the pieces of a primitive's triangle list. */
export const PIECES = 'NULL3D_pieces';
/**
 * The version of the pieces' layout that the engine reads, which may hold each piece's groups. The
 * first version holds pieces alone, which the engine reads too. A file of another layout draws
 * whole.
 */
export const PIECES_VERSION = 2;
/**
 * The version of the tree's layout that the engine draws: each patch's sphere holds its children's
 * and its error is at least theirs. An older tree draws its mesh whole.
 */
export const CLUSTERS_VERSION = 2;
/**
 * The deepest chain of patches that a tree may hold. Every tree that the asset tool builds is
 * shallower, and the engine's walk needs a bound so that a file cannot make it descend without
 * end. The patch check refuses a deeper chain, as the engine's own check does.
 */
export const MAX_PATCH_DEPTH = 64;

/**
 * A primitive that carries an extension which an add-on's handler reads. The loader hands the
 * primitive to the handler, and draws only the parts that the handler returns for it.
 */
export interface ExtensionPrimitiveData {
	/** Each claimed extension on the primitive, with its JSON from the file. */
	extensions: { name: string; json: Entry }[];
	/** Every attribute's values as floats, by the file's name, such as `POSITION`. */
	attributes: Record<string, Float32Array>;
	/** The number of elements in each attribute. */
	count: number;
	/** The primitive's indices, which name triangles, or none when it gives none. */
	indices?: Uint16Array | Uint32Array;
	/** glTF's mode of the primitive, such as 0 for points and 4 for triangles. */
	mode: number;
	/** The material's index in the file, or -1 for glTF's default material. */
	material: number;
}

export interface MeshData {
	name: string;
	primitives: PrimitiveData[];
	/** The primitives that an add-on's extension handler reads, when the mesh has any. */
	extensionPrimitives?: ExtensionPrimitiveData[];
	/** The weight of each morph target when no clip sets it, when the primitives have targets. */
	weights?: number[];
	/** The targets' names, from the file's `extras.targetNames`, or none. */
	targetNames?: string[];
}

/** A texture as one material slot uses it: its image, color space, coordinates and sampler. */
export interface TextureUse {
	/** The image's index in the file. */
	image: number;
	colorSpace: 'srgb' | 'linear';
	uvSet: 0 | 1;
	wrap: readonly ['clamp' | 'repeat' | 'mirror', 'clamp' | 'repeat' | 'mirror'];
	filter: 'linear' | 'nearest';
	mipmaps: boolean;
}

/** The volume under a surface, as KHR_materials_volume gives it. */
export interface VolumeData {
	/** The volume's thickness factor, in the mesh's own units: 0 for a thin wall. */
	thickness: number;
	/** The color that white light takes after the attenuation distance: linear RGB. */
	attenuationColor: [number, number, number];
	/** The attenuation distance in world units, or `Infinity` for a volume that absorbs nothing. */
	attenuationDistance: number;
}

/** How a material lets light through, as KHR_materials_transmission and KHR_materials_volume give it. */
export interface TransmissionData extends VolumeData {
	/** The transmission factor, above 0. */
	factor: number;
}

/**
 * How a material lets light through to its other side, as KHR_materials_diffuse_transmission and
 * KHR_materials_volume give it.
 */
export interface DiffuseTransmissionData extends VolumeData {
	/** The diffuse transmission factor, from 0 to 1. */
	factor: number;
	/** The diffuse transmission color factor: linear RGB. */
	color: [number, number, number];
}

/**
 * How far light spreads under a material's surface, from the draft KHR_materials_volume_scatter
 * and KHR_materials_volume: each channel's scatter distance is the attenuation distance times the
 * multiscatter color, as the Khronos sample renderer finds it.
 */
export interface ScatterData {
	/** The largest channel's scatter distance, in world units. */
	radius: number;
	/** Each channel's scatter distance as a share of the radius: linear RGB. */
	color: [number, number, number];
}

/** A material's layers above its base, as KHR_materials_clearcoat, KHR_materials_sheen,
 * KHR_materials_iridescence and KHR_materials_anisotropy give them. */
export interface LayersData {
	/** The clear coat factor, from 0 to 1. */
	clearcoat: number;
	/** The clear coat roughness factor, from 0 to 1. */
	clearcoatRoughness: number;
	/** The scale of the clear coat normal texture. */
	clearcoatNormalScale: number;
	/** The sheen color factor: linear RGB, from 0 to 1. */
	sheenColor: [number, number, number];
	/** The sheen roughness factor, from 0 to 1. */
	sheenRoughness: number;
	/** How much of the thin film's reflection shows, from 0 to 1, for a material with the film. */
	iridescence?: number;
	/** The thin film's index of refraction, 1 or more. */
	iridescenceIor?: number;
	/** The film's least and greatest thickness, in nanometers. */
	iridescenceThicknessRange?: [number, number];
	/** How far the specular reflection stretches, from 0 to 1, for a material with the stretch. */
	anisotropy?: number;
	/** The direction that it stretches along, in radians from the tangent. */
	anisotropyRotation?: number;
}

/** Where a material's maps sit on the texture coordinates, as KHR_texture_transform gives it. */
export interface UvTransformData {
	offset: [number, number];
	repeat: [number, number];
	rotation: number;
}

/** The maps of a material that a file places with a transform of their own, by the map's key. */
export type MapUvTransformsData = Partial<Record<keyof MaterialData['maps'], UvTransformData>>;

/** Where a texture info's `KHR_texture_transform` places its map on the texture coordinates. */
function textureTransform(transform: Entry, what: string): UvTransformData {
	const offset = numbers(transform.offset, 2, [0, 0], `${what}'s texture transform offset`);
	const scale = numbers(transform.scale, 2, [1, 1], `${what}'s texture transform scale`);
	return {
		offset: [offset[0] as number, offset[1] as number],
		repeat: [scale[0] as number, scale[1] as number],
		rotation: finite(transform.rotation ?? 0, `${what}'s texture transform rotation`),
	};
}

/** A material as the engine's options, with its maps as indices into the texture uses. */
export interface MaterialData {
	name: string;
	unlit: boolean;
	/** Linear RGB. */
	color: [number, number, number];
	opacity: number;
	alphaMode: 'opaque' | 'mask' | 'blend';
	alphaCutoff: number;
	doubleSided: boolean;
	metalness: number;
	roughness: number;
	/** Linear RGB. */
	emissive: [number, number, number];
	emissiveIntensity: number;
	normalScale: number;
	aoMapIntensity: number;
	/** KHR_materials_ior's index of refraction, 1 or more. */
	ior: number;
	/** KHR_materials_specular's specular factor. */
	specularIntensity: number;
	/** KHR_materials_specular's specular color factor: linear RGB, which may exceed 1. */
	specularColor: [number, number, number];
	/** KHR_materials_dispersion's strength, 0 or more: 20 divided by the Abbe number. */
	dispersion: number;
	/**
	 * KHR_materials_transmission's factor, with KHR_materials_volume's values, for a material
	 * that lets light through: none for a factor of 0.
	 */
	transmission?: TransmissionData;
	/**
	 * KHR_materials_diffuse_transmission's values, with KHR_materials_volume's, for a material
	 * that has the extension and does not let light through by transmission.
	 */
	diffuseTransmission?: DiffuseTransmissionData;
	/** KHR_materials_volume_scatter's spread of light under the surface, where it gives one. */
	scatter?: ScatterData;
	/** The clear coat and the sheen, for a material with either extension: none without. */
	layers?: LayersData;
	maps: {
		map?: number;
		metalnessRoughnessMap?: number;
		normalMap?: number;
		aoMap?: number;
		emissiveMap?: number;
		specularIntensityMap?: number;
		specularColorMap?: number;
		diffuseTransmissionMap?: number;
		diffuseTransmissionColorMap?: number;
		transmissionMap?: number;
		thicknessMap?: number;
		clearcoatMap?: number;
		clearcoatRoughnessMap?: number;
		clearcoatNormalMap?: number;
		sheenColorMap?: number;
		sheenRoughnessMap?: number;
		iridescenceMap?: number;
		iridescenceThicknessMap?: number;
		anisotropyMap?: number;
	};
	/**
	 * The maps that the file places with a transform of their own, by the map's key. A map without
	 * one reads the texture coordinates as the mesh gives them.
	 */
	uvTransforms?: MapUvTransformsData;
}

/** A light of KHR_lights_punctual, in the units that glTF and three.js share. */
export interface LightData {
	type: 'directional' | 'point' | 'spot';
	/** Linear RGB. */
	color: [number, number, number];
	intensity: number;
	/** The distance where the light ends, or 0 when the file gives none. */
	range: number;
	/** The cone's half angle, and the share of it over which the light fades, for spot lights. */
	angle: number;
	penumbra: number;
}

/** A node's instancing: the transform of each instance, relative to the node. */
export interface InstancingData {
	count: number;
	positions: Float32Array;
	rotations: Float32Array;
	scales: Float32Array;
}

/** A node of the scene, with its parent among the nodes before it. */
export interface NodeData {
	name: string;
	/** The parent's index in the node list, or -1 for a root of the scene. */
	parent: number;
	/** Position (3 numbers), rotation (4) and scale (3) relative to the parent. */
	transform: Float32Array;
	/** The mesh's index in the mesh list, or -1. */
	mesh: number;
	/** The light's index in the light list, or -1. */
	light: number;
	/**
	 * False when `KHR_node_visibility` hides the node. The copy draws nothing on it until a clip
	 * shows it.
	 */
	visible?: false;
	instancing?: InstancingData;
	/** The skin's index in the file, or -1. */
	skin: number;
	/**
	 * The node's joint in the model's skeleton, or -1 for a node that is no joint. A joint is no
	 * object: its mesh and light go under the copy's group.
	 */
	joint?: number;
	/** True when the node moves with clips, as a joint or below one. */
	moving?: boolean;
	/**
	 * True when joints move the node's mesh: a skinned mesh, or a mesh on a node that moves. Its
	 * vertices name the skeleton's joints, and it goes under the copy's group with no transform of
	 * its own.
	 */
	skinned?: boolean;
	/**
	 * The first joint of the model's skeleton that animates the morph weights of the node's mesh,
	 * three weights to a joint, or -1 when no clip animates them.
	 */
	morphJoint?: number;
	/** The morph weights of the node's mesh, when the node gives its own in place of the mesh's. */
	weights?: number[];
	/** The levels of detail of the node's mesh, from `MSFT_lod`, when it gives any. */
	levels?: NodeLevels;
	/** The levels of detail that the node's mesh downloads after the file, when it gives any. */
	stages?: NodeStages;
	/**
	 * The asset tool's `NULL3D_cards` extras, as the file holds them: how the node's mesh thins its
	 * leaf cards, which the engine checks when it makes the mesh.
	 */
	cards?: unknown;
	/**
	 * The light map that the node's Needle `MeshRenderer` names: its index among the file's light
	 * maps, and the scale and offset of the coordinates at which it reads the map.
	 */
	lightMap?: {
		index: number;
		scale: [number, number];
		offset: [number, number];
	};
}

/**
 * The lower levels of detail of a node's mesh, as `MSFT_lod` names them: the mesh of each lower
 * level's node, from the most detailed down, and each level's error from the asset tool's
 * `NULL3D_lod_error` beside the screen coverage of each level from `MSFT_screencoverage`, the
 * node's own first. The tool writes the coverage that its measured error implies beside the error;
 * a file that holds the errors alone holds levels whose author set the switch, and the loader
 * fades those.
 */
export interface NodeLevels {
	meshes: number[];
	errors?: number[];
	coverage?: number[];
}

/**
 * The levels of detail that a node's mesh downloads after the file, from the asset tool's
 * `NULL3D_stages`: the error of the level that the file itself holds, and each further stage's
 * file, its length in bytes and the error of the level it holds, in the units of the mesh's
 * positions. The stages run from the level after the file's own down to the finest, and each
 * replaces the triangles of the mesh that the stage before left.
 *
 * A tree of cluster patches streams its bands through the same list: `bands` names each band's
 * file by the primitive whose tree it extends, and each band appends its patches below the ones
 * that arrived before it.
 */
export interface NodeStages {
	/** The error of the level that the file's own triangles measure, for staged levels. */
	error?: number;
	levels: { url: string; bytes: number; error: number }[];
	/** The bands of each cluster tree, in the order they extend the tree that the file holds. */
	bands?: { primitive: number; url: string; bytes: number }[];
}

/** An image: its bytes when the file holds it, or its address when the file names it. */
export interface ImageData {
	/** The absolute address of an image that the file names, or undefined. */
	url?: string;
	bytes?: Uint8Array;
	/**
	 * Where the bytes of an image inside a buffer lie: the address of the file that holds the
	 * buffer, this one or another that it names, and the bytes it takes there. The engine reads them
	 * again to load the texture's mip levels again. Undefined for an image in a data URI.
	 */
	source?: { url: string; offset: number; length: number };
	/** The image's media type, when the file gives it. */
	mimeType?: string;
}

/** A parsed file: everything the loader makes engine resources from. */
export interface GltfData {
	nodes: NodeData[];
	meshes: MeshData[];
	materials: MaterialData[];
	textures: TextureUse[];
	images: ImageData[];
	lights: LightData[];
	/** The model's skeleton and clips, when the file has skins or animations. */
	animation?: AnimationData;
	/** What the parser left out, such as points and lines, for a warning in development builds. */
	notes: string[];
	/**
	 * The extensions that the file uses and that neither the loader nor a registered add-on reads,
	 * in the file's order, for a warning in development builds. Each entry names the extension and,
	 * when a foundation add-on reads it, the package to import.
	 */
	unread?: { name: string; addon?: string }[];
	/**
	 * The texture use of each light map that `NEEDLE_lightmaps` registers, by the map's index, or
	 * -1 for an entry that the engine does not take. A node's Needle `MeshRenderer` names one by
	 * its index.
	 */
	lightMaps: number[];
	/** True when the file holds Draco data, which development builds warn about. */
	draco?: true;
	/**
	 * The shader list that the asset tool recorded with the file (`asset.extras.NULL3D_shaders`):
	 * the permutation bits and the first-use shader files that its draws need. The loader asks for
	 * the files while the textures decode. A file from another tool has none.
	 */
	shaders?: { permutations: string[]; features: string[] };
	/**
	 * The nodes that draw a light map and whose second texture coordinates collapse triangles,
	 * with the count of those triangles for each node. Present only when the parse checks light
	 * map coordinates.
	 */
	lightMapUv?: { nodes: { name: string; triangles: number }[]; total: number };
}

/** The parts of a glTF file's JSON that the parser reads. */
interface Json {
	asset?: { version?: unknown; extras?: unknown };
	extensionsRequired?: unknown;
	extensionsUsed?: unknown;
	extensions?: {
		KHR_lights_punctual?: { lights?: unknown };
		NEEDLE_lightmaps?: unknown;
	};
	scene?: unknown;
	scenes?: unknown;
	nodes?: unknown;
	meshes?: unknown;
	accessors?: unknown;
	bufferViews?: unknown;
	buffers?: unknown;
	materials?: unknown;
	textures?: unknown;
	images?: unknown;
	samplers?: unknown;
	skins?: unknown;
	animations?: unknown;
}

/** A file's container, read: its JSON, its binary chunk, and the buffers it names by address. */
export interface GltfContainer {
	json: Json;
	/** The GLB binary chunk, or undefined for a .gltf file. */
	bin?: Uint8Array;
	/** The absolute address of each buffer that the file names, by the buffer's index. */
	external: Map<number, string>;
	/** The file's own bytes, which with its buffers' bytes set what it may decode to. */
	bytes: number;
}

/**
 * Reads a file's container and JSON, and lists the buffers that it names by address. `handled`
 * names the extensions that the add-ons' handlers read, which a file may require as it requires
 * the engine's own.
 */
export function readContainer(
	file: Uint8Array,
	url: string,
	handled: readonly string[] = [],
): GltfContainer {
	let text: Uint8Array;
	let bin: Uint8Array | undefined;
	const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
	if (file.length >= 4 && view.getUint32(0, true) === GLB_MAGIC) {
		if (file.length < GLB_HEADER_BYTES + 8) broken('its GLB header is cut short');
		const version = view.getUint32(4, true);
		if (version !== 2) broken(`it is a GLB file of version ${version}, not 2`);
		const length = Math.min(view.getUint32(8, true), file.length);
		let at = GLB_HEADER_BYTES;
		let chunk: Uint8Array | undefined;
		while (at + 8 <= length) {
			const size = view.getUint32(at, true);
			const kind = view.getUint32(at + 4, true);
			const end = at + 8 + size;
			if (end > length)
				broken(`a chunk of its GLB container runs ${end - length} bytes past its end`);
			const data = file.subarray(at + 8, end);
			if (kind === GLB_JSON && !chunk) chunk = data;
			else if (kind === GLB_BIN && !bin) bin = data;
			at = end + ((4 - (size % 4)) % 4);
		}
		if (!chunk) broken('its GLB container has no JSON chunk');
		text = chunk;
	} else text = file;
	let json: Json;
	try {
		json = JSON.parse(utf8Decode(text)) as Json;
	} catch (error) {
		broken(`its JSON does not parse: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (typeof json !== 'object' || json === null || Array.isArray(json))
		broken('its JSON is not an object');
	const version = String(json.asset?.version ?? '');
	if (!/^2(\.\d+)?$/.test(version))
		broken(
			version ? `it is glTF ${version}, and the engine reads glTF 2.0` : 'it names no glTF version',
		);
	const required = list(json.extensionsRequired, 'extensionsRequired');
	for (const name of required) {
		if (typeof name !== 'string')
			throw new GltfError('E1417', `it requires ${String(name)}, which the engine does not read`);
		if (READ_EXTENSIONS.includes(name) || handled.includes(name)) continue;
		const addon = ADDON_EXTENSIONS[name];
		throw new GltfError(
			'E1417',
			addon
				? `it requires ${name}, which the engine does not read. Import ${addon}, which reads it`
				: `it requires ${name}, which the engine does not read`,
		);
	}
	const external = new Map<number, string>();
	list(json.buffers, 'buffers').forEach((buffer, k) => {
		const uri = entry(buffer, `buffer ${k}`).uri;
		// A fallback buffer holds what meshopt data decodes to, for loaders without the decoder.
		// The engine decodes, so it never downloads one.
		const fallback = meshoptOf(buffer)?.fallback === true;
		if (uri === undefined) {
			if (!fallback && (k !== 0 || !bin))
				broken(`buffer ${k} has no uri, and only a GLB file's first buffer may lack one`);
			return;
		}
		if (typeof uri !== 'string') broken(`buffer ${k} has a uri that is not text`);
		if (!uri.startsWith('data:') && !fallback) external.set(k, resolve(uri, url));
	});
	return { json, bin, external, bytes: file.length };
}

/**
 * Parses a file whose container `readContainer` read, with the bytes of each buffer that it names
 * by address. The meshopt decoder reads buffer views of meshopt data. Without it, such a view reads
 * its fallback buffer, when the caller gives that buffer's bytes. The Draco decoder reads
 * primitives of Draco data. Throws a `GltfError`.
 */
export function parseGltf(
	container: GltfContainer,
	externalBuffers: ReadonlyMap<number, Uint8Array>,
	url: string,
	decoders: GltfDecoders = {},
	handled: readonly string[] = [],
	limits: FileLimits = FILE_LIMITS,
	checkLightMapUv = false,
): GltfData {
	const { json } = container;
	const decode = decoders.meshopt;
	const notes: string[] = [];
	const unread = unreadExtensions(json, handled);
	let sourceBytes = container.bytes;
	for (const bytes of externalBuffers.values()) sourceBytes += bytes.length;
	const budget = new FileBudget(sourceBytes, broken, limits);
	const buffers = list(json.buffers, 'buffers').map((value, k) => {
		const buffer = entry(value, `buffer ${k}`);
		const byteLength = count(buffer.byteLength, `buffer ${k}'s byteLength`);
		const { uri } = buffer;
		const fallback = meshoptOf(buffer)?.fallback === true;
		const bytes = fallback
			? externalBuffers.get(k)
			: uri === undefined
				? container.bin
				: typeof uri === 'string' && uri.startsWith('data:')
					? fromDataUri(uri, `buffer ${k}`)
					: externalBuffers.get(k);
		if (!bytes) {
			if (fallback) return undefined;
			broken(`buffer ${k} did not arrive`);
		}
		if (bytes.length < byteLength)
			broken(`buffer ${k} holds ${bytes.length} bytes, and its byteLength says ${byteLength}`);
		return bytes.subarray(0, byteLength);
	});
	// The file that holds each buffer, whose bytes a load of a texture again reads.
	const holders = list(json.buffers, 'buffers').map((value) => {
		const { uri } = value as Entry;
		if (uri === undefined) return url;
		return typeof uri === 'string' && !uri.startsWith('data:') ? resolve(uri, url) : undefined;
	});
	const views = list(json.bufferViews, 'bufferViews').map((value, k): View => {
		const view = entry(value, `bufferView ${k}`);
		const what = `bufferView ${k}`;
		const buffer = index(view.buffer, buffers.length, `${what}'s buffer`);
		const offset = count(view.byteOffset ?? 0, `${what}'s byteOffset`);
		const length = count(view.byteLength, `${what}'s byteLength`);
		const stride =
			view.byteStride === undefined ? 0 : count(view.byteStride, `${what}'s byteStride`);
		const bytes = buffers[buffer];
		const meshopt = meshoptOf(view);
		if (meshopt && (decode || !bytes))
			return {
				stride,
				meshopt: compressedView(meshopt, length, buffers, budget.allowance, what),
			};
		if (!bytes) broken(`${what} reads buffer ${buffer}, a fallback buffer that holds no data`);
		if (offset + length > bytes.length)
			broken(
				`${what} reads bytes ${offset} to ${offset + length} of buffer ${buffer}, which holds ${bytes.length}`,
			);
		return { bytes: bytes.subarray(offset, offset + length), stride, holder: holders[buffer] };
	});

	/** The bytes of buffer view `v`. A view of meshopt data decodes the first time it is read. */
	const viewOf = (v: number): { bytes: Uint8Array; stride: number } => {
		const view = views[v] as View;
		if (view.bytes) return { bytes: view.bytes, stride: view.stride };
		const { buffer, offset, length, stride, count, mode, filter } = view.meshopt as CompressedView;
		if (!decode) broken(`bufferView ${v} holds meshopt data, and the parser has no decoder`);
		const source = (buffers[buffer] as Uint8Array).subarray(offset, offset + length);
		budget.takeBlock(count * stride, `bufferView ${v}'s meshopt data`);
		const target = new Uint8Array(count * stride);
		try {
			decode(target, count, stride, source, mode, filter);
		} catch (error) {
			broken(
				`bufferView ${v}'s meshopt data does not decode: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		view.bytes = target;
		return { bytes: target, stride: view.stride };
	};
	const accessors = list(json.accessors, 'accessors').map((value, k) =>
		entry(value, `accessor ${k}`),
	);

	/** Each accessor's copy, once read: callers never change it, so primitives share it. */
	const copies = new Map<number, ReturnType<Reader>>();
	/**
	 * Reads accessor `k` into a tight typed array of its component type, with its sparse values.
	 * Each accessor is copied once, and the copy takes its bytes from the file's budget.
	 */
	const read: Reader = (k, what, shared = false) => {
		const accessor = accessors[index(k, accessors.length, what)] as Entry;
		const copied = copies.get(k);
		if (copied) return copied;
		const name = `accessor ${k}`;
		const components = TYPES.get(accessor.type);
		if (components === undefined) broken(`${name} has the type ${String(accessor.type)}`);
		const componentType = Number(accessor.componentType);
		const component = COMPONENTS[componentType];
		if (!component) broken(`${name} has the component type ${String(accessor.componentType)}`);
		const [bytes, Type] = component;
		const n = count(accessor.count, `${name}'s count`);
		const element = components * bytes;
		if (n * element > MAX_ACCESSOR_BYTES)
			broken(
				`${name} holds ${n} elements, more than the ${MAX_ACCESSOR_BYTES} bytes an accessor may read`,
			);
		let out: Uint8Array<ArrayBuffer> | undefined;
		if (accessor.bufferView !== undefined) {
			const v = index(accessor.bufferView, views.length, `${name}'s bufferView`);
			const { bytes: source, stride } = viewOf(v);
			const offset = count(accessor.byteOffset ?? 0, `${name}'s byteOffset`);
			const step = stride || element;
			const end = n === 0 ? 0 : offset + (n - 1) * step + element;
			if (end > source.length)
				broken(`${name} reads ${end} bytes from bufferView ${v}, which holds ${source.length}`);
			const at = source.byteOffset + offset;
			if (shared && step === element && accessor.sparse === undefined && at % bytes === 0)
				return {
					array: new Type(source.buffer as ArrayBuffer, at, n * components) as AccessorArray,
					components,
					componentType,
					normalized: accessor.normalized === true,
					count: n,
					accessor,
				};
			budget.take(n * element, name);
			out = new Uint8Array(n * element);
			if (step === element) out.set(source.subarray(offset, offset + n * element));
			else
				for (let i = 0, from = offset, to = 0; i < n; i++, from += step)
					for (let b = 0; b < element; b++, to++) out[to] = source[from + b] as number;
		} else budget.take(n * element, name);
		const array = new Type((out ?? new Uint8Array(n * element)).buffer) as AccessorArray;
		if (accessor.sparse !== undefined) applySparse(array, accessor.sparse, components, n, name);
		const data = {
			array,
			components,
			componentType,
			normalized: accessor.normalized === true,
			count: n,
			accessor,
		};
		copies.set(k, data);
		return data;
	};

	const applySparse = (
		array: AccessorArray,
		value: unknown,
		components: number,
		n: number,
		name: string,
	) => {
		const sparse = entry(value, `${name}'s sparse`);
		const m = count(sparse.count, `${name}'s sparse count`);
		if (m > n) broken(`${name} has ${m} sparse values for ${n} elements`);
		const at = entry(sparse.indices, `${name}'s sparse indices`);
		const values = entry(sparse.values, `${name}'s sparse values`);
		const indexType = COMPONENTS[Number(at.componentType)];
		if (
			!indexType ||
			indexType[1] === Int8Array ||
			indexType[1] === Int16Array ||
			indexType[1] === Float32Array
		)
			broken(`${name}'s sparse indices have the component type ${String(at.componentType)}`);
		/** Copies the `m` elements of `bytes` bytes each that `part` reads, after its checks. */
		const slice = (part: Entry, bytes: number, what: string) => {
			const v = index(part.bufferView, views.length, `${what}'s bufferView`);
			const source = viewOf(v).bytes;
			const offset = count(part.byteOffset ?? 0, `${what}'s byteOffset`);
			const end = offset + m * bytes;
			if (end > source.length)
				broken(`${what} read ${end} bytes from bufferView ${v}, which holds ${source.length}`);
			return source.slice(offset, end);
		};
		const indices = new indexType[1](slice(at, indexType[0], `${name}'s sparse indices`).buffer);
		const bytes = array.BYTES_PER_ELEMENT * components;
		const Type = array.constructor as TypedArrayClass;
		const replacement = new Type(slice(values, bytes, `${name}'s sparse values`).buffer);
		for (let i = 0; i < m; i++) {
			const target = indices[i] as number;
			if (target >= n) broken(`${name}'s sparse index ${target} is past its ${n} elements`);
			array.set(replacement.subarray(i * components, (i + 1) * components), target * components);
		}
	};

	let draco = false;
	/**
	 * Decodes a primitive's Draco data, and returns its triangles and a reader that gives the
	 * decoded arrays for the accessors of the attributes that the data holds. Undefined for a
	 * primitive without Draco data.
	 */
	const dracoOf: DracoReader = (primitive, what) => {
		const name = `${what}'s Draco data`;
		const data = extensionOf(primitive, DRACO, what, notes);
		if (data === undefined) return undefined;
		draco = true;
		if (!decoders.draco) broken(`${what} holds Draco data, and the parser has no decoder`);
		const attributes = entry(primitive.attributes, `${what}'s attributes`);
		const source = viewOf(index(data.bufferView, views.length, `${name}'s bufferView`)).bytes;
		let vertices = -1;
		const wanted: DracoAttribute[] = [];
		const accessorOf: number[] = [];
		for (const [attribute, id] of Object.entries(entry(data.attributes, `${name}'s attributes`))) {
			if (attributes[attribute] === undefined)
				broken(`${name} holds ${attribute}, which the primitive's attributes do not name`);
			const k = index(attributes[attribute], accessors.length, `${what}'s ${attribute}`);
			const accessor = accessors[k] as Entry;
			const components = TYPES.get(accessor.type);
			if (components === undefined) broken(`accessor ${k} has the type ${String(accessor.type)}`);
			const componentType = Number(accessor.componentType);
			if (!COMPONENTS[componentType])
				broken(`accessor ${k} has the component type ${String(accessor.componentType)}`);
			const n = count(accessor.count, `accessor ${k}'s count`);
			if (vertices >= 0 && n !== vertices)
				broken(`${what}'s ${attribute} has ${n} values, and its other attributes ${vertices}`);
			vertices = n;
			accessorOf.push(k);
			wanted.push({
				id: count(id, `${name}'s id of ${attribute}`),
				name: attribute,
				componentType,
				components,
				normalized: accessor.normalized === true,
			});
		}
		if (vertices < 0) broken(`${name} holds no attributes`);
		const indices =
			primitive.indices === undefined
				? undefined
				: count(
						(accessors[index(primitive.indices, accessors.length, `${what}'s indices`)] as Entry)
							.count,
						`${what}'s indices count`,
					);
		let decoded: DracoDecoded;
		try {
			decoded = (decoders.draco as DracoDecode)(source, {
				vertices,
				indices,
				attributes: wanted,
				take: (bytes, part) => budget.take(bytes, `${what}'s ${part}`),
			});
		} catch (error) {
			if (error instanceof GltfError) throw error;
			broken(`${name} does not decode: ${error instanceof Error ? error.message : String(error)}`);
		}
		const arrays = new Map<number, ReturnType<Reader>>();
		decoded.attributes.forEach((array, i) => {
			const k = accessorOf[i] as number;
			const { components } = wanted[i] as DracoAttribute;
			arrays.set(k, { ...array, components, count: vertices, accessor: accessors[k] as Entry });
		});
		return {
			read: (k, part, shared) => arrays.get(k) ?? read(k, part, shared),
			indices: decoded.indices,
		};
	};

	const meshes = list(json.meshes, 'meshes').map((value, k): MeshData => {
		const mesh = entry(value, `mesh ${k}`);
		const primitives: PrimitiveData[] = [];
		const extensionPrimitives: ExtensionPrimitiveData[] = [];
		list(mesh.primitives, `mesh ${k}'s primitives`).forEach((p, j) => {
			const what = `mesh ${k}'s primitive ${j}`;
			const definition = entry(p, what);
			// A primitive that a handler reads draws only what the handler returns for it.
			const claimed = parseExtensionPrimitive(definition, what, read, budget, handled, notes);
			if (claimed) {
				extensionPrimitives.push(claimed);
				return;
			}
			const primitive = parsePrimitive(
				definition,
				what,
				read,
				budget,
				notes,
				dracoOf,
				checkLightMapUv,
			);
			if (primitive) primitives.push(primitive);
		});
		const data: MeshData = { name: text(mesh.name), primitives };
		if (extensionPrimitives.length > 0) data.extensionPrimitives = extensionPrimitives;
		if (primitives.some((p) => p.morph))
			Object.assign(data, morphWeights(mesh, primitives, `mesh ${k}`));
		return data;
	});

	const textureUses: TextureUse[] = [];
	const useKeys = new Map<string, number>();
	const textureDefs = list(json.textures, 'textures').map((value, k) =>
		entry(value, `texture ${k}`),
	);
	const samplers = list(json.samplers, 'samplers').map((value, k) => entry(value, `sampler ${k}`));
	const imageCount = list(json.images, 'images').length;
	const useTexture = (info: unknown, colorSpace: 'srgb' | 'linear', what: string) => {
		if (info === undefined) return undefined;
		const slot = entry(info, what);
		const t = index(slot.index, textureDefs.length, `${what}'s texture`);
		const texture = textureDefs[t] as Entry;
		let source = texture.source;
		for (const name of IMAGE_EXTENSIONS) {
			const given = extensionOf(texture, name, `texture ${t}`, notes)?.source;
			if (given !== undefined) {
				source = given;
				break;
			}
		}
		if (source === undefined) broken(`texture ${t} has no image`);
		const image = index(source, imageCount, `texture ${t}'s image`);
		const transform = extensionOf(slot, 'KHR_texture_transform', what, notes);
		const coordinates = Number(transform?.texCoord ?? slot.texCoord ?? 0);
		if (coordinates !== 0 && coordinates !== 1)
			broken(`${what} reads texture coordinates ${coordinates}, and the engine reads sets 0 and 1`);
		const sampler =
			texture.sampler === undefined
				? {}
				: (samplers[index(texture.sampler, samplers.length, `texture ${t}'s sampler`)] as Entry);
		const use: TextureUse = {
			image,
			colorSpace,
			uvSet: coordinates,
			wrap: [wrapOf(sampler.wrapS), wrapOf(sampler.wrapT)],
			filter: sampler.magFilter === NEAREST ? 'nearest' : 'linear',
			mipmaps:
				sampler.minFilter === undefined || Number(sampler.minFilter) >= NEAREST_MIPMAP_NEAREST,
		};
		const key = JSON.stringify(use);
		let found = useKeys.get(key);
		if (found === undefined) {
			found = textureUses.push(use) - 1;
			useKeys.set(key, found);
		}
		return { use: found, transform };
	};

	const materials = list(json.materials, 'materials').map((value, k): MaterialData => {
		const what = `material ${k}`;
		const material = entry(value, what);
		const pbr = (material.pbrMetallicRoughness ?? {}) as Entry;
		const extension = (name: string) => extensionOf(material, name, what, notes);
		const base = numbers(pbr.baseColorFactor, 4, [1, 1, 1, 1], `${what}'s baseColorFactor`);
		const emissive = numbers(material.emissiveFactor, 3, [0, 0, 0], `${what}'s emissiveFactor`);
		const strength = extension('KHR_materials_emissive_strength')?.emissiveStrength;
		const specular = extension('KHR_materials_specular') ?? {};
		const specularColor = numbers(
			specular.specularColorFactor,
			3,
			[1, 1, 1],
			`${what}'s specularColorFactor`,
		);
		if (specularColor.some((c) => c < 0))
			broken(`${what}'s specularColorFactor has a component below 0`);
		const diffuse = extension('KHR_materials_diffuse_transmission');
		const coat = extension('KHR_materials_clearcoat');
		const sheen = extension('KHR_materials_sheen');
		const film = extension('KHR_materials_iridescence');
		const anisotropy = extension('KHR_materials_anisotropy');
		const layered =
			coat !== undefined || sheen !== undefined || film !== undefined || anisotropy !== undefined;
		// A layered material's maps take the slots of the specular maps and of the diffuse
		// transmission maps, which it then goes without.
		if (layered && (specular.specularTexture ?? specular.specularColorTexture) !== undefined)
			notes.push(
				`${what}'s specular textures, which the engine does not draw beside a clear coat, a sheen, iridescence or anisotropy`,
			);
		const layerMaps = layered
			? layerTextures(coat ?? {}, sheen ?? {}, film ?? {}, anisotropy ?? {}, what, notes)
			: {};
		const unlit = extension('KHR_materials_unlit') !== undefined;
		const alphaMode = String(material.alphaMode ?? 'OPAQUE');
		if (alphaMode !== 'OPAQUE' && alphaMode !== 'MASK' && alphaMode !== 'BLEND')
			broken(`${what} has the alpha mode ${alphaMode}`);
		const transmissionExtension = extension('KHR_materials_transmission');
		const volume = extension('KHR_materials_volume') ?? {};
		const transmission = transmissionOf(transmissionExtension, volume, what);
		// The transmission and thickness textures keep row slots of their own beside the specular
		// textures, each sampling the specular slot's texture array at its own layer. A layered
		// material's specular textures stay out, since its layer maps fill those slots: its
		// transmission and thickness textures fit beside the one layer map of the light slot, but
		// not beside a layer map that fills their slot.
		const intensityTaken =
			layered && (layerMaps.coatNormal ?? layerMaps.iridescenceThickness) !== undefined;
		const colorTaken =
			layered &&
			(layerMaps.sheenColor ?? layerMaps.sheenRoughness ?? layerMaps.anisotropy) !== undefined;
		// A specular texture is linear, like the transmission texture, so the two share a texture
		// array when their images have one size and format. A specular color texture is sRGB, so a
		// thickness texture never shares its array: the two stay apart.
		const colorTexture = !layered && specular.specularColorTexture !== undefined;
		const takesTransmissionMap =
			transmission !== undefined &&
			transmissionExtension?.transmissionTexture !== undefined &&
			!intensityTaken;
		const takesThicknessMap =
			transmission !== undefined &&
			volume.thicknessTexture !== undefined &&
			!colorTaken &&
			!colorTexture;
		const intensityOwner =
			layerMaps.coatNormal !== undefined
				? "the clear coat's normal texture"
				: 'the iridescence thickness texture';
		const colorOwner =
			layerMaps.sheenColor !== undefined || layerMaps.sheenRoughness !== undefined
				? "the sheen's texture"
				: 'the anisotropy texture';
		if (
			transmission !== undefined &&
			transmissionExtension?.transmissionTexture !== undefined &&
			intensityTaken
		)
			notes.push(
				`${what}'s transmissionTexture, which it leaves out where ${intensityOwner} fills the same slot`,
			);
		if (transmission !== undefined && volume.thicknessTexture !== undefined) {
			if (colorTaken)
				notes.push(
					`${what}'s thicknessTexture, which it leaves out where ${colorOwner} fills the same slot`,
				);
			else if (colorTexture)
				notes.push(
					`${what}'s thicknessTexture, which it leaves out beside a specular color texture, whose sRGB texels never share its texture array`,
				);
		}
		const slots = {
			map: useTexture(pbr.baseColorTexture, 'srgb', `${what}'s baseColorTexture`),
			metalnessRoughnessMap: useTexture(
				pbr.metallicRoughnessTexture,
				'linear',
				`${what}'s metallicRoughnessTexture`,
			),
			normalMap: useTexture(material.normalTexture, 'linear', `${what}'s normalTexture`),
			aoMap: useTexture(material.occlusionTexture, 'linear', `${what}'s occlusionTexture`),
			emissiveMap: useTexture(material.emissiveTexture, 'srgb', `${what}'s emissiveTexture`),
			specularIntensityMap: layered
				? undefined
				: useTexture(specular.specularTexture, 'linear', `${what}'s specularTexture`),
			specularColorMap: layered
				? undefined
				: useTexture(specular.specularColorTexture, 'srgb', `${what}'s specularColorTexture`),
			// The KHR_materials_transmission and KHR_materials_volume extensions give these two.
			transmissionMap: takesTransmissionMap
				? useTexture(
						transmissionExtension?.transmissionTexture,
						'linear',
						`${what}'s transmissionTexture`,
					)
				: undefined,
			thicknessMap: takesThicknessMap
				? useTexture(volume.thicknessTexture, 'linear', `${what}'s thicknessTexture`)
				: undefined,
			clearcoatMap: useTexture(layerMaps.coat, 'linear', `${what}'s clearcoatTexture`),
			clearcoatRoughnessMap: useTexture(
				layerMaps.coatRoughness,
				'linear',
				`${what}'s clearcoatRoughnessTexture`,
			),
			clearcoatNormalMap: useTexture(
				layerMaps.coatNormal,
				'linear',
				`${what}'s clearcoatNormalTexture`,
			),
			sheenColorMap: useTexture(layerMaps.sheenColor, 'srgb', `${what}'s sheenColorTexture`),
			// An sRGB texture keeps its alpha linear, so the sheen's roughness shares the color's
			// texture, as glTF packs them.
			sheenRoughnessMap: useTexture(
				layerMaps.sheenRoughness,
				'srgb',
				`${what}'s sheenRoughnessTexture`,
			),
			iridescenceMap: useTexture(layerMaps.iridescence, 'linear', `${what}'s iridescenceTexture`),
			iridescenceThicknessMap: useTexture(
				layerMaps.iridescenceThickness,
				'linear',
				`${what}'s iridescenceThicknessTexture`,
			),
			anisotropyMap: useTexture(layerMaps.anisotropy, 'linear', `${what}'s anisotropyTexture`),
			diffuseTransmissionMap: layered
				? undefined
				: useTexture(
						diffuse?.diffuseTransmissionTexture,
						'linear',
						`${what}'s diffuseTransmissionTexture`,
					),
			diffuseTransmissionColorMap: layered
				? undefined
				: useTexture(
						diffuse?.diffuseTransmissionColorTexture,
						'srgb',
						`${what}'s diffuseTransmissionColorTexture`,
					),
		};
		const maps: MaterialData['maps'] = {};
		const uvTransforms: MapUvTransformsData = {};
		for (const key of Object.keys(slots) as (keyof typeof slots)[]) {
			const slot = slots[key];
			if (!slot) continue;
			maps[key] = slot.use;
			// A file places each map with its own transform, as three.js gives each texture its own.
			if (slot.transform) uvTransforms[key] = textureTransform(slot.transform, what);
		}
		const diffuseTransmission = diffuseTransmissionOf(
			diffuse,
			volume,
			what,
			transmission !== undefined,
			layered,
			notes,
		);
		// The diffuse transmission maps take the specular maps' slots, so a material with both keeps
		// the diffuse transmission maps, which change its look more, and leaves out the others.
		const translucent = diffuseTransmission !== undefined;
		for (const key of ['specularIntensityMap', 'specularColorMap'] as const)
			if (translucent && maps[key] !== undefined) {
				delete maps[key];
				notes.push(`${what}'s ${key}, which a material with diffuse transmission does not take`);
			}
		for (const key of ['diffuseTransmissionMap', 'diffuseTransmissionColorMap'] as const)
			if (!translucent) delete maps[key];
		for (const key of Object.keys(uvTransforms) as (keyof typeof uvTransforms)[])
			if (maps[key] === undefined) delete uvTransforms[key];
		const data: MaterialData = {
			name: text(material.name),
			unlit,
			color: [base[0] as number, base[1] as number, base[2] as number],
			opacity: base[3] as number,
			alphaMode: alphaMode.toLowerCase() as MaterialData['alphaMode'],
			alphaCutoff: unit(material.alphaCutoff ?? 0.5, `${what}'s alphaCutoff`, Infinity),
			doubleSided: material.doubleSided === true,
			metalness: unit(pbr.metallicFactor ?? 1, `${what}'s metallicFactor`),
			roughness: unit(pbr.roughnessFactor ?? 1, `${what}'s roughnessFactor`),
			emissive: [emissive[0] as number, emissive[1] as number, emissive[2] as number],
			emissiveIntensity: unit(strength ?? 1, `${what}'s emissiveStrength`, Infinity),
			normalScale: finite(
				(material.normalTexture as Entry | undefined)?.scale ?? 1,
				`${what}'s normal scale`,
			),
			// Files in the wild use a strength above 1 to deepen the map. It darkens more, as three.js
			// does, so only a negative value is refused.
			aoMapIntensity: unit(
				(material.occlusionTexture as Entry | undefined)?.strength ?? 1,
				`${what}'s occlusion strength`,
				Number.POSITIVE_INFINITY,
			),
			ior: indexOfRefraction(extension('KHR_materials_ior'), what),
			specularIntensity: unit(specular.specularFactor ?? 1, `${what}'s specularFactor`),
			specularColor: [
				specularColor[0] as number,
				specularColor[1] as number,
				specularColor[2] as number,
			],
			dispersion: dispersionOf(extension('KHR_materials_dispersion'), what),
			maps,
		};
		if (transmission) data.transmission = transmission;
		if (diffuseTransmission) data.diffuseTransmission = diffuseTransmission;
		const scatter = scatterOf(extension('KHR_materials_volume_scatter'), volume, what, notes);
		if (scatter) data.scatter = scatter;
		if (layered) data.layers = layersOf(coat, sheen, film, anisotropy, what);
		if (Object.keys(uvTransforms).length > 0) data.uvTransforms = uvTransforms;
		return data;
	});
	for (const mesh of meshes)
		for (const primitive of [...mesh.primitives, ...(mesh.extensionPrimitives ?? [])])
			if (primitive.material >= materials.length)
				broken(
					`a primitive of mesh "${mesh.name}" names material ${primitive.material}, and the file has ${materials.length}`,
				);

	const images = list(json.images, 'images').map((value, k): ImageData => {
		const image = entry(value, `image ${k}`);
		const mimeType = image.mimeType === undefined ? undefined : text(image.mimeType);
		if (typeof image.uri === 'string') {
			if (image.uri.startsWith('data:'))
				return {
					bytes: fromDataUri(image.uri, `image ${k}`),
					mimeType: mimeType ?? image.uri.slice(5).split(/[;,]/)[0],
				};
			return { url: resolve(image.uri, url), mimeType };
		}
		const v = index(image.bufferView, views.length, `image ${k}'s bufferView`);
		const bytes = viewOf(v).bytes;
		budget.take(bytes.length, `image ${k}`);
		// Each file's bytes start their own array, so a view's place in it is its place in the file.
		const holder = (views[v] as View).holder;
		const source = holder
			? { url: holder, offset: bytes.byteOffset, length: bytes.length }
			: undefined;
		return { bytes: bytes.slice(), mimeType, source };
	});
	// The Needle light maps add texture uses of their own, which the checks cover too.
	const lightMaps = parseNeedleLightMaps(json, useTexture, notes);
	checkImages(images, textureUses, limits);

	const lightDefs = list(
		extensionOf(json, 'KHR_lights_punctual', 'the file', notes)?.lights,
		'lights',
	);
	const lights = lightDefs.map((value, k): LightData => {
		const what = `light ${k}`;
		const light = entry(value, what);
		const type = String(light.type);
		if (type !== 'directional' && type !== 'point' && type !== 'spot')
			broken(`${what} has the type ${type}`);
		const color = numbers(light.color, 3, [1, 1, 1], `${what}'s color`);
		const spot = (light.spot ?? {}) as Entry;
		const outer = unit(
			spot.outerConeAngle ?? Math.PI / 4,
			`${what}'s outer cone angle`,
			Math.PI / 2,
		);
		const inner = unit(spot.innerConeAngle ?? 0, `${what}'s inner cone angle`, outer);
		return {
			type,
			color: [color[0] as number, color[1] as number, color[2] as number],
			intensity: unit(light.intensity ?? 1, `${what}'s intensity`, Infinity),
			range: light.range === undefined ? 0 : unit(light.range, `${what}'s range`, Infinity),
			angle: outer,
			penumbra: outer > 0 ? 1 - inner / outer : 0,
		};
	});

	const { nodes, place } = parseNodes(json, meshes, lights.length, read, budget, notes);
	const animation = parseAnimation(
		json,
		nodes,
		meshes,
		place,
		{ materials: materials.length, lights: lights.length },
		read,
		budget,
		notes,
	);
	const data: GltfData = {
		nodes,
		meshes,
		materials,
		textures: textureUses,
		images,
		lights,
		// A null extension object is noted at each read of an extension that it holds.
		notes: [...new Set(notes)],
		lightMaps,
	};
	if (unread) data.unread = unread;
	if (animation) data.animation = animation;
	if (draco) data.draco = true;
	if (checkLightMapUv) {
		const nodes: { name: string; triangles: number }[] = [];
		const counted = new Set<number>();
		let total = 0;
		for (const node of data.nodes) {
			// A node's second coordinates are light map coordinates only when the node names a
			// light map that the file registers and the engine takes. Another use of the set, such
			// as a wind sway weight, places no triangles in a light map.
			const held = node.lightMap;
			if (node.mesh < 0 || counted.has(node.mesh) || held === undefined) continue;
			if ((lightMaps[held.index] ?? -1) < 0) continue;
			let triangles = 0;
			for (const primitive of (meshes[node.mesh] as MeshData).primitives)
				triangles += primitive.collapsedUv1 ?? 0;
			if (triangles > 0) {
				counted.add(node.mesh);
				nodes.push({ name: node.name, triangles });
				total += triangles;
			}
		}
		if (total > 0) data.lightMapUv = { nodes, total };
	}
	const shaders = parseShaders(json);
	if (shaders) data.shaders = shaders;
	return data;
}

/**
 * The shader list that the asset tool recorded with the file, under
 * `asset.extras.NULL3D_shaders`: the permutation bits and the first-use shader files that the
 * file's draws need. Names that are not text are left out, and an empty list counts as none. The
 * loader checks each name against the engine's own tables; a file without the list, such as one
 * from another tool, simply has none.
 */
export function parseShaders(
	json: Json,
): { permutations: string[]; features: string[] } | undefined {
	const asset = (json.asset ?? {}) as Entry;
	const extras = asset.extras as Entry | undefined;
	const held = extras?.NULL3D_shaders as Entry | undefined;
	if (typeof held !== 'object' || held === null) return undefined;
	const names = (value: unknown): string[] =>
		Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];
	const permutations = names(held.permutations);
	const features = names(held.features);
	return permutations.length === 0 && features.length === 0
		? undefined
		: { permutations, features };
}

/**
 * Checks the size that each PNG, JPEG, WebP and AVIF image of the file gives in its header, before the worker
 * decodes it: each side within the engine's largest texture, and the pixels of every decode, one
 * for each way a material uses the image, within the cap on what one file may decode to. Images
 * take a budget of their own: a photo compresses far more than a mesh, so a ratio to the file's
 * bytes would refuse real models.
 */
function checkImages(
	images: readonly ImageData[],
	uses: readonly TextureUse[],
	limits: FileLimits,
): void {
	const pixels = new FileBudget(Number.POSITIVE_INFINITY, broken, limits);
	for (const use of uses) {
		const bytes = images[use.image]?.bytes;
		if (!bytes) continue;
		const size = imageSize(bytes);
		const refused = imageTooLarge(size, FILE_LIMITS.textureSide);
		if (refused) broken(`image ${use.image} cannot become a texture: ${refused}`);
		if (size) pixels.take(size[0] * size[1] * 4, `image ${use.image}'s pixels`);
	}
}

/** A buffer view: its bytes, or the meshopt data that its bytes decode from on first use. */
interface View {
	bytes?: Uint8Array;
	stride: number;
	/** The address of the file whose bytes the view reads, unless they came from a data URI. */
	holder?: string;
	meshopt?: CompressedView;
}

/** A buffer view's meshopt data, checked against the extension's rules. */
interface CompressedView {
	buffer: number;
	offset: number;
	length: number;
	stride: number;
	count: number;
	mode: string;
	filter: string;
}

/**
 * Checks a buffer view's meshopt extension: its data lies inside a buffer that holds data, its
 * mode and filter allow its stride, and its decoded bytes fill the view and stay within what the
 * whole file may decode to. So a decode never allocates a huge count. A writer can pack many
 * arrays into one view, so the view answers to the file's total, and each accessor read out of it
 * to the limit of one array.
 */
function compressedView(
	meshopt: Entry,
	viewLength: number,
	buffers: readonly (Uint8Array | undefined)[],
	fileBytes: number,
	what: string,
): CompressedView {
	const name = `${what}'s meshopt data`;
	const buffer = index(meshopt.buffer, buffers.length, `${name}'s buffer`);
	const offset = count(meshopt.byteOffset ?? 0, `${name}'s byteOffset`);
	const length = count(meshopt.byteLength, `${name}'s byteLength`);
	const stride = count(meshopt.byteStride, `${name}'s byteStride`);
	const n = count(meshopt.count, `${name}'s count`);
	const mode = String(meshopt.mode);
	const filter = String(meshopt.filter ?? 'NONE');
	const bytes = buffers[buffer];
	if (!bytes) broken(`${name} reads buffer ${buffer}, a fallback buffer that holds no data`);
	if (offset + length > bytes.length)
		broken(
			`${name} reads bytes ${offset} to ${offset + length} of buffer ${buffer}, which holds ${bytes.length}`,
		);
	const modeAllows = MESHOPT_MODES.get(mode);
	if (!modeAllows) broken(`${name} has the mode ${mode}`);
	const filterAllows = MESHOPT_FILTERS.get(filter);
	if (!filterAllows) broken(`${name} has the filter ${filter}`);
	if (filter !== 'NONE' && mode !== 'ATTRIBUTES')
		broken(`${name} has the filter ${filter}, which only the ATTRIBUTES mode takes`);
	if (!modeAllows(stride) || !filterAllows(stride))
		broken(`${name} has the byteStride ${stride}, which its mode and filter do not allow`);
	if (mode === 'TRIANGLES' && n % 3 !== 0)
		broken(`${name} has ${n} indices, which make no whole triangles`);
	if (n * stride > fileBytes)
		broken(
			`${name} decodes to ${n * stride} bytes, more than the ${fileBytes} bytes that the whole file may decode to`,
		);
	if (n * stride !== viewLength)
		broken(`${name} decodes to ${n * stride} bytes, and the view's byteLength says ${viewLength}`);
	return { buffer, offset, length, stride, count: n, mode, filter };
}

/**
 * Each attribute that the engine reads: its glTF name, its field, its components, and the
 * component types it takes, each with whether it must be normalized (true), must not be (false),
 * or may be either (undefined).
 */
const ATTRIBUTES: readonly [
	name: string,
	field: Exclude<
		keyof PrimitiveData,
		| 'accessors'
		| 'indices'
		| 'material'
		| 'min'
		| 'max'
		| 'rest'
		| 'bvh'
		| 'occluder'
		| 'patches'
		| 'pieces'
		| 'collapsedUv1'
	>,
	components: readonly number[],
	types: Readonly<Record<number, boolean | undefined>>,
][] = [
	[
		'POSITION',
		'positions',
		[3],
		{
			[FLOAT]: false,
			[BYTE]: undefined,
			[UNSIGNED_BYTE]: undefined,
			[SHORT]: undefined,
			[UNSIGNED_SHORT]: undefined,
		},
	],
	['NORMAL', 'normals', [3], { [FLOAT]: false, [BYTE]: true, [SHORT]: true }],
	['TANGENT', 'tangents', [4], { [FLOAT]: false, [BYTE]: true, [SHORT]: true }],
	[
		'TEXCOORD_0',
		'uvs',
		[2],
		{
			[FLOAT]: false,
			[BYTE]: undefined,
			[UNSIGNED_BYTE]: undefined,
			[SHORT]: undefined,
			[UNSIGNED_SHORT]: undefined,
		},
	],
	[
		'TEXCOORD_1',
		'uvs1',
		[2],
		{
			[FLOAT]: false,
			[BYTE]: undefined,
			[UNSIGNED_BYTE]: undefined,
			[SHORT]: undefined,
			[UNSIGNED_SHORT]: undefined,
		},
	],
	['COLOR_0', 'colors', [3, 4], { [FLOAT]: false, [UNSIGNED_BYTE]: true, [UNSIGNED_SHORT]: true }],
	['JOINTS_0', 'joints', [4], { [UNSIGNED_BYTE]: false, [UNSIGNED_SHORT]: false }],
	['WEIGHTS_0', 'weights', [4], { [FLOAT]: false, [UNSIGNED_BYTE]: true, [UNSIGNED_SHORT]: true }],
	['_CARD', 'cards', [4], { [FLOAT]: false, [UNSIGNED_SHORT]: false }],
];

/**
 * A primitive's decoded Draco data: its triangles, and a reader that gives the decoded arrays of
 * the attributes that the data holds. Undefined for a primitive without Draco data.
 */
type DracoReader = (
	primitive: Entry,
	what: string,
) => { read: Reader; indices: Uint16Array | Uint32Array } | undefined;

/**
 * A primitive's data for an add-on's extension handler, when it carries one of the extensions that
 * a handler reads: every attribute as floats, whatever its name, its indices, and each claimed
 * extension's JSON. Undefined for a primitive that no handler claims.
 */
function parseExtensionPrimitive(
	primitive: Entry,
	what: string,
	read: Reader,
	budget: FileBudget,
	handled: readonly string[],
	notes: string[],
): ExtensionPrimitiveData | undefined {
	const held: ExtensionPrimitiveData['extensions'] = [];
	for (const name of handled) {
		const json = extensionOf(primitive, name, what, notes);
		if (json !== undefined) held.push({ name, json });
	}
	if (held.length === 0) return undefined;
	const attributes = (primitive.attributes ?? {}) as Entry;
	const out: Record<string, Float32Array> = {};
	let elements = -1;
	for (const name of Object.keys(attributes)) {
		const data = read(Number(attributes[name]), `${what}'s ${name}`);
		if (elements < 0) elements = data.count;
		else if (data.count !== elements)
			broken(`${what}'s ${name} has ${data.count} values, and another attribute has ${elements}`);
		out[name] = toFloats(data.array, data.normalized, budget, `${what}'s ${name}`);
	}
	let indices: Uint16Array | Uint32Array | undefined;
	if (primitive.indices !== undefined) {
		const data = read(Number(primitive.indices), `${what}'s indices`);
		if (
			data.components !== 1 ||
			!(
				data.array instanceof Uint8Array ||
				data.array instanceof Uint16Array ||
				data.array instanceof Uint32Array
			)
		)
			broken(`${what}'s indices are not unsigned integers`);
		indices = data.array instanceof Uint8Array ? Uint16Array.from(data.array) : data.array;
	}
	return {
		extensions: held,
		attributes: out,
		count: Math.max(elements, 0),
		...(indices && { indices }),
		mode: Number(primitive.mode ?? TRIANGLES),
		material:
			primitive.material === undefined ? -1 : count(primitive.material, `${what}'s material`),
	};
}

/** One primitive's vertex arrays and triangles, or undefined for points and lines, which it notes. */
function parsePrimitive(
	primitive: Entry,
	what: string,
	fileRead: Reader,
	budget: FileBudget,
	notes: string[],
	dracoOf: DracoReader,
	checkLightMapUv: boolean,
): PrimitiveData | undefined {
	let mode = Number(primitive.mode ?? TRIANGLES);
	if (mode !== TRIANGLES && mode !== TRIANGLE_STRIP && mode !== TRIANGLE_FAN) {
		notes.push(`${what} draws points or lines, which the engine does not draw from glTF files yet`);
		return undefined;
	}
	// Draco data decodes to a list of triangles, whatever mode the primitive gives.
	const draco = dracoOf(primitive, what);
	const read = draco?.read ?? fileRead;
	if (draco) mode = TRIANGLES;
	const attributes = entry(primitive.attributes, `${what}'s attributes`);
	if (attributes.POSITION === undefined) broken(`${what} has no POSITION attribute`);
	const out: Partial<PrimitiveData> = {};
	/** The accessor behind each attribute: a level names its base mesh's, which shares its vertices. */
	const accessors: Record<string, number> = {};
	let vertices = -1;
	for (const [name, field, components, types] of ATTRIBUTES) {
		if (attributes[name] === undefined) continue;
		const at = Number(attributes[name]);
		accessors[name] = at;
		const data = read(at, `${what}'s ${name}`);
		const normalized = types[data.componentType];
		if (
			!(data.componentType in types) ||
			!components.includes(data.components) ||
			(normalized !== undefined && normalized !== data.normalized)
		)
			broken(
				`${what}'s ${name} is ${data.components} values of component type ${data.componentType}${data.normalized ? ', normalized' : ''}, which glTF does not allow for it`,
			);
		if (vertices < 0) vertices = data.count;
		else if (data.count !== vertices)
			broken(`${what}'s ${name} has ${data.count} values, and its POSITION has ${vertices}`);
		out[field] = { array: data.array as VertexData['array'], normalized: data.normalized };
		if (field === 'positions') {
			// glTF stores the integers in min and max, and normalized has no effect on them. The
			// shaders read normalized positions as fractions, so the bounds scale the same way.
			const scale = data.normalized ? normalizedScale(data.array) : 1;
			const bound = (value: number) => (scale === 1 ? value : Math.max(value / scale, -1));
			const min = numbers(data.accessor.min, 3, undefined, `${what}'s POSITION min`).map(bound);
			const max = numbers(data.accessor.max, 3, undefined, `${what}'s POSITION max`).map(bound);
			out.min = [min[0] as number, min[1] as number, min[2] as number];
			out.max = [max[0] as number, max[1] as number, max[2] as number];
		}
	}
	let indices: Uint16Array | Uint32Array | undefined = draco?.indices;
	if (!draco && primitive.indices !== undefined) {
		accessors.indices = Number(primitive.indices);
		const data = read(Number(primitive.indices), `${what}'s indices`);
		if (
			data.components !== 1 ||
			!(
				data.array instanceof Uint8Array ||
				data.array instanceof Uint16Array ||
				data.array instanceof Uint32Array
			)
		)
			broken(`${what}'s indices are not unsigned integers`);
		if (data.array instanceof Uint8Array) {
			budget.take(data.array.length * 2, `${what}'s indices`);
			indices = Uint16Array.from(data.array);
		} else indices = data.array;
	}
	if (indices)
		indicesWithin(
			indices,
			vertices,
			(i) => `${what} has the index ${i}, past its ${vertices} vertices`,
		);
	if (mode !== TRIANGLES) indices = toTriangles(indices, vertices, mode, budget, what);
	const corners = indices ? indices.length : vertices;
	if (corners % 3 !== 0) broken(`${what} has ${corners} corners, which make no whole triangles`);
	if (vertices === 0) return undefined;
	const colors = out.colors ? out.colors.array.length / vertices : 0;
	const morph = parseMorphTargets(primitive, vertices, colors, what, fileRead, budget, notes);
	if (morph) out.morph = morph;
	const material =
		primitive.material === undefined ? -1 : count(primitive.material, `${what}'s material`);
	const data: PrimitiveData = {
		...(out as PrimitiveData),
		indices,
		material,
		// Draco names its attributes by its own ids, which no other primitive shares.
		...(draco ? {} : { accessors }),
	};
	const bvh = extensionOf(primitive, MESH_BVH, what, notes);
	if (bvh) data.bvh = storedTree(bvh, what, read);
	const occluder = extensionOf(primitive, OCCLUDER, what, notes);
	if (occluder) data.occluder = blockerOf(occluder, what, read, budget);
	const clusters = extensionOf(primitive, CLUSTERS, what, notes);
	if (clusters) data.patches = patchesOf(clusters, what, read, vertices);
	const held = extensionOf(primitive, PIECES, what, notes);
	if (held) {
		const pieces = piecesOf(held, corners / 3, what, read);
		if (pieces) data.pieces = pieces;
	}
	if (checkLightMapUv && data.uvs1) {
		const collapsed = collapsedUv1Triangles(data.uvs1.array, indices, vertices);
		if (collapsed > 0) data.collapsedUv1 = collapsed;
	}
	return data;
}

/**
 * The triangles whose light map coordinates have no area. `uvs` holds two numbers for each
 * vertex, and `indices` three for each triangle, or none when each three vertices in a row make
 * a triangle. A triangle is collapsed when the cross product of its two short edges is no more
 * than a small share of its longest edge, squared: its corners lie on a line, or nearly so. The
 * test uses the values as the file holds them, so a scale of the coordinates changes nothing.
 */
function collapsedUv1Triangles(
	uvs: VertexData['array'],
	indices: Uint16Array | Uint32Array | undefined,
	vertices: number,
): number {
	const corners = indices ? indices.length : vertices;
	let collapsed = 0;
	for (let at = 0; at < corners; at += 3) {
		const ia = indices ? (indices[at] as number) : at;
		const ib = indices ? (indices[at + 1] as number) : at + 1;
		const ic = indices ? (indices[at + 2] as number) : at + 2;
		// A triangle that names one vertex twice draws nothing, as a stitched strip's degenerate
		// triangle does, so its coordinates say nothing about the chart.
		if (ia === ib || ib === ic || ia === ic) continue;
		const a = ia * 2;
		const b = ib * 2;
		const c = ic * 2;
		const abx = (uvs[b] as number) - (uvs[a] as number);
		const aby = (uvs[b + 1] as number) - (uvs[a + 1] as number);
		const acx = (uvs[c] as number) - (uvs[a] as number);
		const acy = (uvs[c + 1] as number) - (uvs[a + 1] as number);
		const bcx = acx - abx;
		const bcy = acy - aby;
		const cross = Math.abs(abx * acy - aby * acx);
		const longest = Math.max(abx * abx + aby * aby, acx * acx + acy * acy, bcx * bcx + bcy * bcy);
		// The cross product is twice the area, and longest is the squared longest edge. A share of
		// 1e-5 flags a sliver about a hundred-thousandth as tall as it is long, which no chart that
		// a bake can use has, and every triangle whose corners lie on a line.
		if (cross <= 1e-5 * longest) collapsed++;
	}
	return collapsed;
}

/**
 * The pieces of a primitive's triangle list, or nothing for pieces of another layout's version, or
 * whose triangles do not add up to the list's, which then draws whole. Groups that do not split the
 * pieces leave the pieces without groups.
 */
function piecesOf(
	extension: Entry,
	triangles: number,
	what: string,
	read: Reader,
): PiecesData | undefined {
	const counts = extension.triangles;
	const bounds = extension.bounds;
	const version = Number(extension.version ?? 0);
	if (version < 1 || version > PIECES_VERSION) return undefined;
	if (!Array.isArray(counts) || !Array.isArray(bounds) || bounds.length !== counts.length * 8)
		return undefined;
	let sum = 0;
	for (const count of counts) {
		if (!Number.isInteger(count) || (count as number) <= 0) return undefined;
		sum += count as number;
	}
	if (sum !== triangles || !bounds.every((v) => typeof v === 'number' && Number.isFinite(v)))
		return undefined;
	const pieces: PiecesData = {
		triangles: Uint32Array.from(counts as number[]),
		bounds: Float32Array.from(bounds as number[]),
	};
	if (extension.groups === undefined || extension.groupBounds === undefined) return pieces;
	const groups = read(Number(extension.groups), `${what}'s groups`);
	const groupBounds = read(Number(extension.groupBounds), `${what}'s group bounds`);
	if (
		groups.componentType !== UNSIGNED_BYTE ||
		groups.components !== 1 ||
		groupBounds.componentType !== FLOAT ||
		groupBounds.components !== 4 ||
		groupBounds.count !== groups.count * 2 ||
		!groupsSplit(groups.array as Uint8Array, pieces.triangles) ||
		!(groupBounds.array as Float32Array).every(Number.isFinite)
	)
		return pieces;
	return {
		...pieces,
		groups: groups.array as Uint8Array,
		groupBounds: groupBounds.array as Float32Array,
	};
}

/**
 * True when `groups`, the triangles of each group in a list's order, split each of `pieces`, the
 * triangles of each piece, with no group that crosses from one piece into the next.
 */
export function groupsSplit(groups: ArrayLike<number>, pieces: ArrayLike<number>): boolean {
	let g = 0;
	for (let k = 0; k < pieces.length; k++) {
		let left = pieces[k] as number;
		while (left > 0 && g < groups.length) {
			const size = groups[g++] as number;
			if (size === 0 || size > left) return false;
			left -= size;
		}
		if (left > 0) return false;
	}
	return g === groups.length;
}

/** The bytes of a primitive's stored tree: an accessor of unsigned 32-bit integers. */
function storedTree(extension: Entry, what: string, read: Reader): Uint8Array {
	const data = read(Number(extension.tree), `${what}'s stored tree`);
	if (data.componentType !== UNSIGNED_INT || data.components !== 1)
		broken(`${what}'s stored tree is not an accessor of unsigned 32-bit integers`);
	const { buffer, byteOffset, byteLength } = data.array;
	return new Uint8Array(buffer, byteOffset, byteLength);
}

/**
 * A primitive's tree of cluster patches: its indices, the patches' spheres and their records.
 * The tree is refused when it does not cover the primitive's vertices or its own patches, so a
 * broken file draws the whole mesh instead of patches that name nothing. Its arrays are the
 * accessors' own copies, which the reader has already taken from the file's budget.
 */
function patchesOf(extension: Entry, what: string, read: Reader, vertices: number): PatchesData {
	const indices = read(Number(extension.indices), `${what}'s patch indices`);
	const bounds = read(Number(extension.bounds), `${what}'s patch bounds`);
	const words = read(Number(extension.patches), `${what}'s patches`);
	if (indices.componentType !== UNSIGNED_INT || indices.components !== 1)
		broken(`${what}'s patch indices are not an accessor of unsigned 32-bit integers`);
	if (bounds.componentType !== FLOAT || bounds.components !== 4)
		broken(`${what}'s patch bounds are not four floats per patch`);
	if (words.componentType !== UNSIGNED_INT || words.components !== 4)
		broken(`${what}'s patches are not four unsigned integers per patch`);
	if (bounds.count !== words.count)
		broken(`${what} has ${words.count} patches and ${bounds.count} patch bounds`);
	const root = count(Number(extension.root), `${what}'s patch root`);
	if (words.count === 0 || root >= words.count)
		broken(`${what}'s patch tree has no root among its patches`);
	const patch = words.array as Uint32Array;
	const depths = new Uint32Array(words.count);
	for (let k = 0; k < words.count; k++) {
		const first = patch[k * 4] as number;
		const size = patch[k * 4 + 1] as number;
		const parent = patch[k * 4 + 2] as number;
		if (size === 0 || size % 3 !== 0 || first + size > indices.count)
			broken(`${what}'s patch ${k} names no whole triangles of its tree`);
		// A parent comes before its child, so the tree holds no cycle.
		if (parent > k) broken(`${what}'s patch ${k} names the patch ${parent} as its parent`);
		if (parent !== 0) {
			const depth = (depths[parent - 1] as number) + 1;
			if (depth > MAX_PATCH_DEPTH)
				broken(
					`${what}'s patch ${k} lies ${depth} patches below its root, deeper than ${MAX_PATCH_DEPTH}`,
				);
			depths[k] = depth;
		}
	}
	// No two patches name one index of the tree, so a view cannot draw one triangle twice and
	// grow its list past the size that the layout sized for it.
	const starts = new Uint32Array(words.count);
	const ends = new Uint32Array(words.count);
	for (let k = 0; k < words.count; k++) {
		starts[k] = patch[k * 4] as number;
		ends[k] = (starts[k] as number) + (patch[k * 4 + 1] as number);
	}
	const order = Array.from(starts.keys());
	order.sort((a, b) => (starts[a] as number) - (starts[b] as number));
	for (let k = 1; k < order.length; k++) {
		const before = order[k - 1] as number;
		const after = order[k] as number;
		if ((ends[before] as number) > (starts[after] as number))
			broken(`${what}'s patches ${before} and ${after} name one index of its tree`);
	}
	indicesWithin(
		indices.array,
		vertices,
		(i) => `${what} has the patch index ${i}, past its ${vertices} vertices`,
	);
	return {
		indices: indices.array as Uint32Array,
		bounds: bounds.array as Float32Array,
		words: patch,
		root,
		current: Number(extension.version ?? 1) === CLUSTERS_VERSION,
	};
}

/**
 * Refuses the first index at or past `count`, with the message that `refusal` makes of it. The loop
 * counts: an iterator over a typed array makes an object for each value until the JavaScript engine
 * optimizes the loop, and a large mesh's indices make hundreds of megabytes of them.
 */
function indicesWithin(
	indices: ArrayLike<number>,
	count: number,
	refusal: (index: number) => string,
): void {
	for (let k = 0; k < indices.length; k++) {
		const i = indices[k] as number;
		if (i >= count) broken(refusal(i));
	}
}

/** A primitive's blocker, or true when the primitive blocks with its own mesh. */
function blockerOf(
	extension: Entry,
	what: string,
	read: Reader,
	budget: FileBudget,
): true | BlockerData {
	if (extension.positions === undefined && extension.indices === undefined) return true;
	const positions = read(Number(extension.positions), `${what}'s blocker positions`);
	const indices = read(Number(extension.indices), `${what}'s blocker indices`);
	if (positions.componentType !== FLOAT || positions.components !== 3)
		broken(`${what}'s blocker positions are not three floats per corner`);
	if (
		indices.components !== 1 ||
		!(
			indices.array instanceof Uint8Array ||
			indices.array instanceof Uint16Array ||
			indices.array instanceof Uint32Array
		) ||
		indices.count % 3 !== 0
	)
		broken(`${what}'s blocker indices are not unsigned integers in whole triangles`);
	budget.take(indices.count * 4, `${what}'s blocker indices`);
	const corners = Uint32Array.from(indices.array);
	indicesWithin(
		corners,
		positions.count,
		(i) => `${what}'s blocker has the index ${i}, past its ${positions.count} corners`,
	);
	return { positions: positions.array as Float32Array, indices: corners };
}

/**
 * Triangle lists from a strip or a fan, as three.js's `toTrianglesDrawMode` makes them. The list
 * holds about three times the strip's indices, so it takes its bytes from the file's budget.
 */
function toTriangles(
	indices: Uint16Array | Uint32Array | undefined,
	vertices: number,
	mode: number,
	budget: FileBudget,
	what: string,
): Uint32Array {
	const n = indices?.length ?? vertices;
	const at = (i: number) => (indices ? (indices[i] as number) : i);
	const triangles = Math.max(0, n - 2);
	budget.take(triangles * 12, `${what}'s triangles`);
	const out = new Uint32Array(triangles * 3);
	for (let i = 0, o = 0; i < triangles; i++, o += 3) {
		const fan = mode === TRIANGLE_FAN;
		const even = i % 2 === 0;
		out[o] = fan ? at(0) : even ? at(i) : at(i + 2);
		out[o + 1] = at(i + 1);
		out[o + 2] = fan || even ? at(i + 2) : at(i);
	}
	return out;
}

/**
 * The light maps that `NEEDLE_lightmaps` registers, by the index that a node's `MeshRenderer`
 * names: each entry of the light map kind points at a texture of the file, which the engine reads
 * in linear color, as Needle's viewer does before it decodes the RGBM texels. Entries of the
 * other kinds, the skybox's and a reflection's, pointers to a file rather than to a texture, and
 * indices that are not whole numbers below the count of entries are left out, and `notes` names
 * each light map entry that such an index leaves out. Each light map has an entry of its own, so
 * the count bounds the list that the indices make.
 *
 * @internal
 */
export function parseNeedleLightMaps(
	json: Json,
	useTexture: (
		info: unknown,
		colorSpace: 'srgb' | 'linear',
		what: string,
	) => { use: number } | undefined,
	notes: string[],
): number[] {
	const extension = json.extensions?.NEEDLE_lightmaps as Entry | undefined;
	const entries = extension?.textures;
	if (!Array.isArray(entries)) return [];
	const maps: number[] = [];
	for (const [k, value] of entries.entries()) {
		const lightMap = value as Entry;
		if (typeof lightMap !== 'object' || lightMap === null) continue;
		// 0 is a light map; 1 is a skybox and 2 a reflection map, which a material does not take.
		if ((lightMap.type ?? 0) !== 0) continue;
		const index = lightMap.index;
		if (
			typeof index !== 'number' ||
			!Number.isInteger(index) ||
			index < 0 ||
			index >= entries.length
		) {
			notes.push(
				`NEEDLE_lightmaps entry ${k}'s index ${index}, past its ${entries.length} entries`,
			);
			continue;
		}
		const pointer = lightMap.pointer;
		const match = typeof pointer === 'string' ? /^\/?textures\/(\d+)$/.exec(pointer) : null;
		if (!match) continue;
		// The map reads the second texture coordinates, and keeps the file's bytes as they are:
		// the shader decodes the RGBM texels itself.
		const made = useTexture(
			{ index: Number(match[1]), texCoord: 1 },
			'linear',
			`NEEDLE_lightmaps entry ${k}`,
		);
		if (made) maps[index] = made.use;
	}
	return Array.from({ length: maps.length }, (_, k) => maps[k] ?? -1);
}

/**
 * The scene's nodes in an order where parents come first, each with its parent's index, and each
 * file node's index in that order, or -1 for a node outside the scene.
 */
function parseNodes(
	json: Json,
	meshes: readonly MeshData[],
	lights: number,
	read: Reader,
	budget: FileBudget,
	notes: string[],
): { nodes: NodeData[]; place: Int32Array } {
	const skins = list(json.skins, 'skins').length;
	const defs = list(json.nodes, 'nodes').map((value, k) => entry(value, `node ${k}`));
	const parents = new Int32Array(defs.length).fill(-1);
	defs.forEach((node, k) => {
		for (const child of list(node.children, `node ${k}'s children`)) {
			const c = index(child, defs.length, `node ${k}'s child`);
			if (parents[c] !== -1 || c === k) broken(`node ${c} has more than one parent, or is its own`);
			parents[c] = k;
		}
	});
	// Each node has at most one parent, so a node that no walk down from a node without a parent
	// reaches can reach itself through its parents: it is in a loop, or below one, and a
	// parent-first order can never place it. One walk visits each node once.
	const reached = new Uint8Array(defs.length);
	const walk: number[] = [];
	for (let k = 0; k < defs.length; k++)
		if (parents[k] === -1) {
			reached[k] = 1;
			walk.push(k);
		}
	while (walk.length > 0) {
		const k = walk.pop() as number;
		for (const child of list((defs[k] as Entry).children, '')) {
			reached[child as number] = 1;
			walk.push(child as number);
		}
	}
	const looped = reached.indexOf(0);
	if (looped >= 0) {
		// Name a node of the loop itself: one walk up meets the loop within as many steps as there
		// are nodes.
		let up = looped;
		for (let steps = 0; steps < defs.length; steps++) up = parents[up] as number;
		broken(`node ${up} is in a loop of parents`);
	}
	const scenes = list(json.scenes, 'scenes');
	let roots: number[];
	if (scenes.length > 0) {
		const scene = index(json.scene ?? 0, scenes.length, 'scene');
		roots = list(entry(scenes[scene], `scene ${scene}`).nodes, `scene ${scene}'s nodes`).map((n) =>
			index(n, defs.length, `scene ${scene}'s node`),
		);
		for (const root of roots)
			if (parents[root] !== -1) broken(`scene ${scene} names node ${root}, which has a parent`);
	} else roots = defs.flatMap((_, k) => (parents[k] === -1 ? [k] : []));
	const order: number[] = [...new Set(roots)];
	const place = new Int32Array(defs.length).fill(-1);
	order.forEach((k, i) => {
		place[k] = i;
	});
	for (let i = 0; i < order.length; i++) {
		const k = order[i] as number;
		for (const child of list((defs[k] as Entry).children, '')) {
			place[child as number] = order.length;
			order.push(child as number);
		}
	}
	const nodes = order.map((k): NodeData => {
		const node = defs[k] as Entry;
		const what = `node ${k}`;
		const extension = (name: string) => extensionOf(node, name, what, notes);
		const lightRef = extension('KHR_lights_punctual')?.light;
		const data: NodeData = {
			name: text(node.name),
			parent: parents[k] === -1 ? -1 : (place[parents[k] as number] as number),
			transform: transformOf(node, what),
			mesh: node.mesh === undefined ? -1 : index(node.mesh, meshes.length, `${what}'s mesh`),
			light: lightRef === undefined ? -1 : index(lightRef, lights, `${what}'s light`),
			skin: node.skin === undefined ? -1 : index(node.skin, skins, `${what}'s skin`),
		};
		const visibility = extension('KHR_node_visibility')?.visible;
		if (visibility === false) data.visible = false;
		const instancing = extension('EXT_mesh_gpu_instancing');
		if (instancing && data.mesh >= 0)
			data.instancing = parseInstancing(instancing, what, read, budget);
		if (node.weights !== undefined && data.mesh >= 0) {
			const targets = (meshes[data.mesh] as MeshData).weights?.length ?? 0;
			data.weights = numbers(node.weights, targets, undefined, `${what}'s weights`);
		}
		const lod = extension('MSFT_lod');
		if (lod && data.mesh >= 0) data.levels = parseLevels(lod, node, defs, meshes.length, what);
		if (data.mesh >= 0) {
			const extras = node.extras as Entry | undefined;
			data.stages = parseStages(extras?.NULL3D_stages);
			if (extras?.NULL3D_cards !== undefined) data.cards = extras.NULL3D_cards;
			const lightMap = needleLightMap(extension('NEEDLE_components'));
			if (lightMap) data.lightMap = lightMap;
		}
		return data;
	});
	return { nodes, place };
}

/**
 * A node's levels of detail from its `MSFT_lod` extension: the meshes of the level nodes it names,
 * which need not be in the scene, and their errors or screen coverage from the node's extras. A
 * level node without a mesh ends the list there. An error or a coverage list of the wrong length is
 * left out, and a node that then gives neither gives the mesh no levels.
 */
function parseLevels(
	lod: Entry,
	node: Entry,
	defs: readonly Entry[],
	meshCount: number,
	what: string,
): NodeLevels | undefined {
	const meshes: number[] = [];
	for (const id of list(lod.ids, `${what}'s MSFT_lod ids`)) {
		const level = defs[index(id, defs.length, `${what}'s MSFT_lod level`)] as Entry;
		if (level.mesh === undefined) break;
		meshes.push(index(level.mesh, meshCount, `${what}'s MSFT_lod level's mesh`));
	}
	if (meshes.length === 0) return undefined;
	const extras = (node.extras ?? {}) as Entry;
	const read = (value: unknown, length: number) =>
		Array.isArray(value) && value.length >= length && value.every((n) => typeof n === 'number')
			? (value.slice(0, length) as number[])
			: undefined;
	const errors = read(extras.NULL3D_lod_error, meshes.length);
	const coverage = read(extras.MSFT_screencoverage, meshes.length);
	return { meshes, errors, coverage };
}

/** The longest stage address that a file may name, in characters: enough for any URL a server gives. */
const MAX_STAGE_URL = 2048;

/**
 * A node's staged levels and cluster bands from its extras' `NULL3D_stages`: the error of the
 * level that the file holds, then each stage's address, its length in bytes and the error of the
 * level it holds, then each band's primitive, address and length. A stage without an address, a
 * whole length or a real error is left out, and the stages after it go with it, since each one
 * replaces the triangles that the stage before left. A band without an address, a whole length or
 * a primitive is left out alone, and the bands after it of that primitive go with it, since each
 * one appends below the band before it.
 */
function parseStages(value: unknown): NodeStages | undefined {
	if (value === null || typeof value !== 'object') return undefined;
	const { error: given, levels: listed, bands: banded } = value as Entry;
	const error =
		typeof given === 'number' && given > 0 && Number.isFinite(given) ? given : undefined;
	const levels: NodeStages['levels'] = [];
	if (error !== undefined && Array.isArray(listed))
		for (const entry of listed) {
			const { url, bytes, error: levelError } = (entry ?? {}) as Entry;
			if (
				typeof url !== 'string' ||
				url.length === 0 ||
				url.length > MAX_STAGE_URL ||
				!Number.isInteger(bytes) ||
				(bytes as number) <= 0 ||
				typeof levelError !== 'number' ||
				!(levelError >= 0) ||
				!Number.isFinite(levelError)
			)
				break;
			levels.push({ url, bytes: bytes as number, error: levelError });
		}
	const bands: NodeStages['bands'] = [];
	/** Each primitive whose band list a bad entry cut off, whose later entries are left out. */
	const broken = new Set<number>();
	if (Array.isArray(banded))
		for (const entry of banded) {
			const { primitive, url, bytes } = (entry ?? {}) as Entry;
			if (
				typeof primitive !== 'number' ||
				!Number.isInteger(primitive) ||
				primitive < 0 ||
				broken.has(primitive)
			)
				continue;
			if (
				typeof url !== 'string' ||
				url.length === 0 ||
				url.length > MAX_STAGE_URL ||
				!Number.isInteger(bytes) ||
				(bytes as number) <= 0
			) {
				broken.add(primitive);
				continue;
			}
			bands.push({ primitive, url, bytes: bytes as number });
		}
	if (levels.length === 0 && bands.length === 0) return undefined;
	return {
		...(error !== undefined && { error }),
		levels,
		...(bands.length > 0 && { bands }),
	};
}

/** A node's position, rotation and scale, from its matrix or its own values. */
function transformOf(node: Entry, what: string): Float32Array {
	const out = new Float32Array([0, 0, 0, 0, 0, 0, 1, 1, 1, 1]);
	if (node.matrix !== undefined) {
		decomposeColumns(numbers(node.matrix, 16, undefined, `${what}'s matrix`), out);
		return out;
	}
	out.set(numbers(node.translation, 3, [0, 0, 0], `${what}'s translation`), 0);
	out.set(numbers(node.rotation, 4, [0, 0, 0, 1], `${what}'s rotation`), 3);
	out.set(numbers(node.scale, 3, [1, 1, 1], `${what}'s scale`), 7);
	return out;
}

/** A node's EXT_mesh_gpu_instancing transforms, as floats. */
function parseInstancing(
	instancing: Entry,
	what: string,
	read: Reader,
	budget: FileBudget,
): InstancingData {
	const attributes = entry(instancing.attributes, `${what}'s instancing attributes`);
	let n = -1;
	const take = (name: string, components: number) => {
		if (attributes[name] === undefined) return undefined;
		const data = read(Number(attributes[name]), `${what}'s instancing ${name}`);
		if (data.components !== components)
			broken(`${what}'s instancing ${name} has ${data.components} components`);
		if (n >= 0 && data.count !== n) broken(`${what}'s instancing attributes differ in count`);
		n = data.count;
		return toFloats(data.array, data.normalized, budget, `${what}'s instancing ${name}`);
	};
	const positions = take('TRANSLATION', 3);
	const rotations = take('ROTATION', 4);
	const scales = take('SCALE', 3);
	if (n < 0) broken(`${what}'s instancing has no attributes`);
	const filled = (array: Float32Array | undefined, value: readonly number[]) => {
		if (array) return array;
		budget.take(n * value.length * 4, `${what}'s instancing`);
		const out = new Float32Array(n * value.length);
		for (let i = 0; i < n; i++) out.set(value, i * value.length);
		return out;
	};
	return {
		count: n,
		positions: filled(positions, [0, 0, 0]),
		rotations: filled(rotations, [0, 0, 0, 1]),
		scales: filled(scales, [1, 1, 1]),
	};
}

function wrapOf(value: unknown): 'clamp' | 'repeat' | 'mirror' {
	return value === CLAMP_TO_EDGE ? 'clamp' : value === MIRRORED_REPEAT ? 'mirror' : 'repeat';
}

/** An address relative to the file's own. */
function resolve(uri: string, base: string): string {
	try {
		return hostUrl(uri, base).href;
	} catch {
		broken(`it names the address ${uri}, which does not resolve`);
	}
}

/** The bytes of a base64 data: address. */
function fromDataUri(uri: string, what: string): Uint8Array {
	const comma = uri.indexOf(',');
	if (comma < 0 || !uri.slice(0, comma).endsWith(';base64'))
		broken(`${what} has a data: address that is not base64`);
	let binary: string;
	try {
		binary = decodeBase64(uri.slice(comma + 1));
	} catch {
		broken(`${what} has a data: address whose base64 does not decode`);
	}
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}
