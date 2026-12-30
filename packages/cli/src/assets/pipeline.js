// The asset tool's steps for one model, which the assets optimize command and the Vite plugin
// share: read a glTF file, put its clips on the engine's frames, merge its equal parts, simplify,
// reorder and quantize its meshes, plan their levels of detail, encode its textures to KTX2,
// compress its buffers with meshopt unless told not to, and write a binary glTF file with its
// texture files beside it. The same input and options
// give the same bytes on every machine.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, resolve } from 'node:path';
import { BufferUtils, Format, NodeIO } from '@gltf-transform/core';
import {
	ALL_EXTENSIONS,
	EXTMeshoptCompression,
	KHRTextureBasisu,
} from '@gltf-transform/extensions';
import { MeshoptClusterizer, MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { VERSION } from '../version.js';
import { bakeClips, MeshoptWithRotationFilter } from './clips.js';
import { NULL3D_CLUSTERS, Null3dClusters } from './cluster-extension.js';
import { bandClusters, clusterSummary, planClusters, storeClusters } from './clusters.js';
import { dedup, dedupAccessors } from './dedup.js';
import { quantizeMeshes, reorderMeshes } from './geometry.js';
import { MESHOPT, readGltfFile } from './glb-patch.js';
import { DEFAULT_TEXTURE_SIDE } from './images.js';
import {
	cardsInStoredUnits,
	orderLevels,
	planCardMeshes,
	planLevels,
	SIMPLIFY_MAX_ERROR,
	simplifyMeshes,
	storeCards,
	storeLevels,
	storeStages,
} from './levels.js';
import { lightUvFailure, markLightUvs, measureLightUvs } from './light-uv-check.js';
import { lodOf, MSFTLod } from './lod-extension.js';
import { DEFAULT_TEXTURE_PADDING } from './padding.js';
import { NULL3D_PIECES, Null3dPieces, storePieces } from './pieces-extension.js';
import { modelReport, shownBytes } from './report.js';
import { shaderList, writeShaderList } from './shaders.js';
import { addSpatialData, BVH_MIN_TRIANGLES } from './spatial.js';
import {
	NULL3D_MESH_BVH,
	NULL3D_OCCLUDER,
	Null3dMeshBvh,
	Null3dOccluder,
} from './spatial-extensions.js';
import {
	encodeTextures,
	namedCutOuts,
	runImages,
	storedCoverage,
	TEXTURE_FOLDER,
} from './textures.js';

/** @import { Document } from '@gltf-transform/core' */
/** @import { EncodedTexture, TextureJob } from './encoder.js' */
/** @import { ModelReport } from './report.js' */
/** @import { RunImages, TextureQuality } from './textures.js' */

/**
 * @typedef {object} OptimizeOptions
 * @property {boolean} lod Make levels of detail.
 * @property {boolean} [cards] With `lod`, find each mesh whose cut-out list of separate cards is a
 *   crown of leaves, and give it a card record, so the engine thins its cards with distance, and
 *   levels that keep a leading share of them. The default is true.
 * @property {boolean} stages Write the levels of detail as separate downloads beside the model,
 *   so the engine draws the coarsest level first and refines it as the rest arrive. It needs
 *   `lod`.
 * @property {boolean} clusters Make trees of cluster patches, and give each mesh with a tree whole
 *   levels of detail too, for a viewer that draws no patches.
 * @property {number} simplify The share of each mesh's triangles to keep, from 0 to 1, as far
 *   as the error limit allows. 1 keeps them all.
 * @property {number} simplifyError The largest error of that simplification, as a share of each
 *   mesh's longest side.
 * @property {number} maxTextureSize The largest side of a texture, a power of two up to 4096.
 * @property {TextureQuality} textureQuality
 * @property {number} texturePadding The texels of ring that each UV island of a texture gets,
 *   copied from the island's edge, before the encode makes the mip levels. The rest of the gutter
 *   takes the averages of the islands nearby. 0 leaves the gutter as it is.
 * @property {boolean} roughnessBake Add the detail of each material's normal map to the roughness
 *   levels of its metal-rough map, which then takes UASTC. The default is true.
 * @property {'all' | readonly string[]} plainCutOuts The materials, by name, whose cut-out maps keep
 *   plain mip levels, or `all`. The default is none.
 * @property {boolean} meshopt Compress the model's buffers with meshopt, which the engine decodes
 *   losslessly on load. The default is true.
 * @property {boolean} blockers Give each mesh that encloses space a blocker mesh for software
 *   occlusion culling. The default is true.
 * @property {number} bvh The fewest triangles of a mesh part whose tree for raycasts the file
 *   stores, or 0 for none.
 * @property {string} textureFolder The address of the texture files' folder from the model.
 * @property {'off' | 'warn' | 'error'} lightUvCheck Measure the light map coordinates of the base
 *   meshes in the input and the output: `warn` reports a mesh whose triangles collapse or whose
 *   corners move, and `error` also fails the model. The default is `off`.
 * @property {0 | 1} lightUvSet The set of texture coordinates that the check measures. The
 *   default is 1, the set that a bake usually gives its light map.
 */

/** The options that a command gives when it says nothing. */
export const DEFAULT_OPTIONS = /** @type {const} */ ({
	lod: false,
	cards: true,
	stages: false,
	clusters: false,
	simplify: 1,
	simplifyError: SIMPLIFY_MAX_ERROR,
	maxTextureSize: DEFAULT_TEXTURE_SIDE,
	textureQuality: 'size',
	texturePadding: DEFAULT_TEXTURE_PADDING,
	roughnessBake: true,
	plainCutOuts: [],
	meshopt: true,
	blockers: true,
	bvh: BVH_MIN_TRIANGLES,
	textureFolder: TEXTURE_FOLDER,
	lightUvCheck: 'off',
	lightUvSet: 1,
});

/**
 * @typedef {object} OptimizedModel
 * @property {Uint8Array} glb The binary glTF file.
 * @property {Map<string, Uint8Array>} files The texture files, by their names in the texture
 *   folder.
 * @property {Map<string, Uint8Array>} stages The stage files of the levels, by their names beside
 *   the model.
 * @property {ModelReport} report
 * @property {readonly string[]} plainCutOuts The names of the `plainCutOuts` option that a material
 *   of the model with a cut-out map has.
 */

/** The `generator` that optimized files name. */
export const GENERATOR = `null3D asset tool ${VERSION}`;

/**
 * A reader and writer of glTF files with every extension that glTF-Transform knows, MSFT_lod and
 * the engine's own.
 */
export async function glTFIO() {
	await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptClusterizer.ready]);
	return new NodeIO()
		.registerExtensions([
			...ALL_EXTENSIONS,
			MSFTLod,
			Null3dOccluder,
			Null3dMeshBvh,
			Null3dClusters,
			Null3dPieces,
		])
		.registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
}

/**
 * The files that a model's JSON names by address, its buffers and images, by their paths from
 * the model's folder.
 *
 * @param {{ buffers?: { uri?: unknown }[], images?: { uri?: unknown }[] }} json
 * @returns {string[]}
 */
export function namedUris(json) {
	return [...(json.buffers ?? []), ...(json.images ?? [])]
		.map((entry) => entry.uri)
		.filter((uri) => typeof uri === 'string' && !uri.startsWith('data:'))
		.map((uri) => decodeURIComponent(/** @type {string} */ (uri)));
}

/**
 * The files that a `.gltf` file names by address: its buffers and images. A binary file names
 * none that it needs.
 *
 * @param {string} path
 * @returns {string[]}
 */
export function namedFiles(path) {
	if (extname(path).toLowerCase() !== '.gltf') return [];
	return namedUris(JSON.parse(readFileSync(path, 'utf8'))).map((uri) =>
		resolve(dirname(path), uri),
	);
}

/** The name of Draco's extension, which a file that holds Draco data names in its JSON. */
export const DRACO = 'KHR_draco_mesh_compression';

/** Draco's decoder, loaded for the first file that holds Draco data. */
let dracoDecoder;

/**
 * The Khronos name of meshopt's extension, which the tool's glTF library does not know. A model
 * that a command rewrites is refused when it requires it, with a message that names it, ahead of
 * the library's own message.
 */
export const KHR_MESHOPT = 'KHR_meshopt_compression';

/**
 * A reader's failure as a message that names the file, with the reader's own error as its cause,
 * for a caller that names the file its own way.
 *
 * @param {string} path
 * @param {unknown} error
 */
const unreadable = (path, error) =>
	new Error(
		`${basename(path)} is not a glTF file the tool can read: ${error instanceof Error ? error.message : String(error)}`,
		{ cause: error },
	);

/**
 * Reads a model that a command rewrites, and turns a reader's failure into a message that names
 * the file. A model with Draco data loads Draco's decoder first, so the tool rewrites it without
 * Draco. A model that requires KHR_meshopt_compression is refused: the glTF library reads it only
 * under the older EXT_meshopt_compression name, and would write that name.
 *
 * @param {NodeIO} io
 * @param {string} path
 */
export async function readModel(io, path) {
	const json = extname(path).toLowerCase() === '.gltf' ? readFileSync(path) : glbJson(path);
	if (json.includes(KHR_MESHOPT) && requires(json, KHR_MESHOPT))
		throw new Error(
			`${basename(path)} requires ${KHR_MESHOPT}, which the tool reads but cannot write back under that name: it would write EXT_meshopt_compression. Save it with EXT_meshopt_compression or without mesh compression`,
		);
	if (json.includes(DRACO)) await useDraco(io);
	try {
		return await io.read(path);
	} catch (error) {
		throw unreadable(path, error);
	}
}

/**
 * Renames meshopt's Khronos extension in a glTF JSON to the older EXT_meshopt_compression, whose
 * data and fields it shares, since the glTF library knows the older name only. The JSON is the
 * reader's own copy.
 *
 * @param {any} json
 */
function asOlderMeshopt(json) {
	const [newer, older] = MESHOPT;
	for (const list of [json.extensionsUsed, json.extensionsRequired])
		list?.forEach((/** @type {string} */ name, /** @type {number} */ i) => {
			if (name === newer) list[i] = older;
		});
	for (const item of [...(json.bufferViews ?? []), ...(json.buffers ?? [])]) {
		const extension = item.extensions?.[newer];
		if (!extension) continue;
		item.extensions[older] = extension;
		delete item.extensions[newer];
	}
}

/**
 * Reads a model for a command that writes no model from it, such as an audit, a report or the
 * texture padding, and turns a reader's failure into a message that names the file. A model that
 * requires KHR_meshopt_compression is read under the older EXT_meshopt_compression name, whose
 * data and fields it shares. A model with Draco data loads Draco's decoder first.
 *
 * @param {NodeIO} io
 * @param {string} path
 */
export async function readModelToInspect(io, path) {
	let jsonDoc;
	try {
		jsonDoc = await io.readAsJSON(path);
	} catch (error) {
		throw unreadable(path, error);
	}
	if ((jsonDoc.json.extensionsUsed ?? []).includes(DRACO)) await useDraco(io);
	asOlderMeshopt(jsonDoc.json);
	try {
		return await io.readJSON(jsonDoc);
	} catch (error) {
		throw unreadable(path, error);
	}
}

/**
 * The parsed JSON of a .gltf or .glb model, or undefined when it does not parse. The model reader
 * drops the extensions that it does not know, so a command that needs one of them reads it here.
 *
 * @param {string} path
 * @returns {any}
 */
export function modelJson(path) {
	const json = extname(path).toLowerCase() === '.gltf' ? readFileSync(path) : glbJson(path);
	try {
		return JSON.parse(json.toString('utf8'));
	} catch {
		return undefined;
	}
}

/**
 * Gives a reader Draco's decoder, which loads for the first file that holds Draco data.
 *
 * @param {NodeIO} io
 */
async function useDraco(io) {
	dracoDecoder ??= createRequire(import.meta.url)('draco3d').createDecoderModule();
	io.registerDependencies({ 'draco3d.decoder': await dracoDecoder });
}

/**
 * True when a glTF file's JSON lists an extension as required.
 *
 * @param {Buffer} json
 * @param {string} name
 */
function requires(json, name) {
	try {
		const required = JSON.parse(json.toString('utf8')).extensionsRequired;
		return Array.isArray(required) && required.includes(name);
	} catch {
		return false;
	}
}

/**
 * The JSON chunk of a binary glTF file, or nothing for a file too short to have one.
 *
 * @param {string} path
 */
function glbJson(path) {
	const bytes = readFileSync(path);
	if (bytes.byteLength < 20) return Buffer.alloc(0);
	return bytes.subarray(20, 20 + bytes.readUInt32LE(12));
}

/**
 * Moves every accessor into the document's first buffer and drops the others, since a binary
 * glTF file holds one buffer. Drops accessors that nothing uses, such as those that a step
 * replaced.
 *
 * @param {Document} doc
 */
export function tidyBuffers(doc) {
	const root = doc.getRoot();
	const [first, ...rest] = root.listBuffers();
	const buffer = first ?? doc.createBuffer();
	for (const accessor of root.listAccessors()) {
		const used = doc
			.getGraph()
			.listParentEdges(accessor)
			.some((edge) => edge.getName() !== 'accessors');
		if (!used) accessor.dispose();
		else accessor.setBuffer(buffer);
	}
	for (const extra of rest) extra.dispose();
	buffer.setURI('');
}

/**
 * The extras that each output texture takes from the input's texture entries, and the input
 * entries whose extras the output cannot keep. The reader gives one texture property for each
 * image, in the images' order, so an entry's extras go on the texture of its source image. Entries
 * that name one image become one texture, and a further entry's extras have no home. A count that
 * differs from the output's means the mapping is unknown, and every entry's extras are named as
 * dropped rather than moved to the wrong texture.
 *
 * @param {any[]} inputTextures The input JSON's texture entries.
 * @param {number} images The count of the input JSON's image entries.
 * @param {number} outputs The count of the output's texture entries.
 * @returns {{ extras: (Record<string, unknown> | undefined)[], dropped: number[] }}
 */
function inputTextureExtras(inputTextures, images, outputs) {
	const entries = inputTextures.map((_, index) => index);
	/** @type {(Record<string, unknown> | undefined)[]} */
	const extras = new Array(outputs).fill(undefined);
	/** @type {number[]} */
	const dropped = [];
	if (images !== outputs) return { extras, dropped: entries };
	const seen = new Set();
	for (const [index, entry] of inputTextures.entries()) {
		if (!entry || typeof entry !== 'object') continue;
		const source = entry.source ?? entry.extensions?.KHR_texture_basisu?.source;
		const held =
			entry.extras && typeof entry.extras === 'object' && Object.keys(entry.extras).length > 0
				? entry.extras
				: undefined;
		if (!Number.isInteger(source) || source < 0 || source >= outputs) {
			if (held) dropped.push(index);
			continue;
		}
		if (seen.has(source)) {
			if (held) dropped.push(index);
			continue;
		}
		seen.add(source);
		if (held) extras[source] = held;
	}
	return { extras, dropped };
}

/**
 * A binary glTF file from a document, with each encoded texture named by its file's address
 * instead of held in the file, and the file's JSON. With the input's texture entries, each output
 * texture takes its entry's extras, which the reader keeps only from the image entry.
 *
 * @param {NodeIO} io
 * @param {Document} doc
 * @param {Map<import('@gltf-transform/core').Texture, string>} uris
 * @param {any[]} [inputTextures]
 * @param {number} [inputImages]
 */
async function writeGlb(io, doc, uris, inputTextures, inputImages = 0) {
	const { json, resources } = await io.writeJSON(doc, { format: Format.GLB });
	doc
		.getRoot()
		.listTextures()
		.forEach((texture, i) => {
			const uri = uris.get(texture);
			const image = json.images?.[i];
			if (uri && image) {
				image.uri = uri;
				delete image.mimeType;
			}
		});
	const kept = inputTextures
		? inputTextureExtras(inputTextures, inputImages, json.textures?.length ?? 0)
		: { extras: [], dropped: [] };
	json.textures?.forEach((texture, i) => {
		const extras = kept.extras[i];
		if (extras) texture.extras = extras;
	});
	const text = BufferUtils.pad(BufferUtils.encodeText(JSON.stringify(json)), 32);
	const bin = Object.values(resources)[0];
	const chunks = [chunk(text, 0x4e4f534a)];
	if (bin && bin.byteLength > 0) chunks.push(chunk(BufferUtils.pad(bin, 0), 0x004e4942));
	const length = 12 + chunks.reduce((sum, c) => sum + c.byteLength, 0);
	const header = new Uint8Array(12);
	const view = new DataView(header.buffer);
	view.setUint32(0, 0x46546c67, true);
	view.setUint32(4, 2, true);
	view.setUint32(8, length, true);
	return { glb: BufferUtils.concat([header, ...chunks]), json, droppedExtras: kept.dropped };
}

/** Bytes in a mebibyte. */
const MIB = 1024 * 1024;

/**
 * The engine's limits on what one model file may decode to: the most bytes of one array, and the
 * floor, ratio and cap of the whole file's total. They are `FILE_LIMITS` in the engine's
 * `scene/file-limits.ts`, and a test keeps the two equal.
 */
export const ENGINE_FILE_LIMITS = Object.freeze({
	itemBytes: 256 * MIB,
	modelFloorBytes: 64 * MIB,
	modelRatio: 32,
	modelCapBytes: 1024 * MIB,
});

/** The bytes of each glTF component type. */
const COMPONENT_BYTES = new Map([
	[5120, 1],
	[5121, 1],
	[5122, 2],
	[5123, 2],
	[5125, 4],
	[5126, 4],
]);

/** The values of each glTF accessor type. */
const TYPE_VALUES = new Map([
	['SCALAR', 1],
	['VEC2', 2],
	['VEC3', 3],
	['VEC4', 4],
	['MAT2', 4],
	['MAT3', 9],
	['MAT4', 16],
]);

/**
 * What the engine's loader decodes a file to, from the file's JSON, as it takes the bytes from the
 * file's budget: a copy of each accessor, each block of meshopt data, each image that the file
 * holds, 8-bit index lists widened to 16 bits, and the indices of each blocker widened to 32 bits.
 * It leaves out the small costs of skins and clips.
 *
 * @param {import('@gltf-transform/core').GLTF.IGLTF} json
 * @returns {{ total: number, largest: { accessor: number, bytes: number } }}
 */
export function decodedBytes(json) {
	const accessors = json.accessors ?? [];
	const views = json.bufferViews ?? [];
	/** @param {number | undefined} k */
	const bytesOf = (k) => {
		const accessor = k === undefined ? undefined : accessors[k];
		if (!accessor) return 0;
		return (
			accessor.count *
			(TYPE_VALUES.get(accessor.type) ?? 0) *
			(COMPONENT_BYTES.get(accessor.componentType) ?? 0)
		);
	};
	let total = 0;
	const largest = { accessor: -1, bytes: 0 };
	accessors.forEach((_, k) => {
		const bytes = bytesOf(k);
		total += bytes;
		if (bytes > largest.bytes) Object.assign(largest, { accessor: k, bytes });
	});
	for (const view of views) {
		const meshopt = /** @type {{ count: number, byteStride: number } | undefined} */ (
			view.extensions?.EXT_meshopt_compression ?? view.extensions?.KHR_meshopt_compression
		);
		if (meshopt) total += meshopt.count * meshopt.byteStride;
	}
	for (const image of json.images ?? [])
		if (image.bufferView !== undefined) total += views[image.bufferView]?.byteLength ?? 0;
	for (const mesh of json.meshes ?? [])
		for (const primitive of mesh.primitives) {
			const indices = primitive.indices === undefined ? undefined : accessors[primitive.indices];
			if (indices?.componentType === 5121) total += indices.count * 2;
			const blocker = /** @type {{ indices?: number } | undefined} */ (
				primitive.extensions?.[NULL3D_OCCLUDER]
			);
			if (blocker?.indices !== undefined) total += (accessors[blocker.indices]?.count ?? 0) * 4;
		}
	return { total, largest };
}

/**
 * Throws when the engine would refuse to load the file whose JSON is `json` and whose length is
 * `fileBytes`: an accessor larger than one array may be, or a file that decodes to more than a
 * file of its size may. A scene that large loads as several files.
 *
 * @param {import('@gltf-transform/core').GLTF.IGLTF} json
 * @param {number} fileBytes
 */
export function refuseWhatTheEngineRefuses(json, fileBytes) {
	const limits = ENGINE_FILE_LIMITS;
	const { total, largest } = decodedBytes(json);
	const advice =
		'Split the scene into several files, each with a part of its meshes, and load each one with assets.loadGltf()';
	if (largest.bytes > limits.itemBytes)
		throw new Error(
			`the engine would refuse the output: accessor ${largest.accessor} holds ${shownBytes(largest.bytes)}, more than the ${shownBytes(limits.itemBytes)} that one array may hold. ${advice}, or simplify the mesh that holds it with --simplify.`,
		);
	const allowance = Math.min(
		limits.modelCapBytes,
		limits.modelFloorBytes + limits.modelRatio * fileBytes,
	);
	if (total > allowance)
		throw new Error(
			`the engine would refuse the output: it decodes to ${shownBytes(total)}, more than the ${shownBytes(allowance)} that one model file may decode to. ${advice}.`,
		);
}

/**
 * A chunk of a binary glTF file: its length, its type and its data.
 *
 * @param {Uint8Array} data
 * @param {number} type
 */
function chunk(data, type) {
	const head = new Uint8Array(8);
	const view = new DataView(head.buffer);
	view.setUint32(0, data.byteLength, true);
	view.setUint32(4, type, true);
	return BufferUtils.concat([head, data]);
}

/**
 * Reads the images of a run's models and the triangles that read them, before any model
 * optimizes, at the texture coordinates that the outputs store. A model that the tool cannot read
 * adds nothing, and its own optimize names the fault.
 *
 * @param {readonly string[]} paths
 * @param {(png: Uint8Array) => Promise<string>} [pngKey] Gives a PNG file's picture key, such as
 *   on the encoder's threads. It runs on this thread by default.
 * @returns {Promise<RunImages>}
 */
export async function readRunImages(paths, pngKey) {
	const io = await glTFIO();
	const images = runImages(pngKey);
	for (const path of paths) {
		let doc;
		try {
			doc = await readModel(io, path);
		} catch {
			continue;
		}
		images.add(doc);
	}
	await images.ready();
	return images;
}

/**
 * The meshes that have levels of detail: those that the tool plans, and those whose levels the
 * file holds.
 *
 * @param {Document} doc
 * @param {ReadonlyMap<unknown, unknown>} planned
 */
function levelCount(doc, planned) {
	const meshes = new Set(planned.keys());
	for (const node of doc.getRoot().listNodes())
		if ((lodOf(node)?.listLevels().length ?? 0) > 0) meshes.add(node.getMesh());
	return meshes.size;
}

/**
 * Optimizes one model.
 *
 * @param {string} path A `.glb` or `.gltf` file.
 * @param {OptimizeOptions} options
 * @param {(job: TextureJob) => Promise<EncodedTexture>} encode Encodes a texture, as a pool of
 *   encoder threads does.
 * @param {RunImages} [images] The images of the run that the model is part of, as
 *   `readRunImages` gives them. With padding, each image that other models of the run read too
 *   takes the islands of them all, so the models share its texture file.
 * @returns {Promise<OptimizedModel>}
 */
export async function optimizeModel(path, options, encode, images) {
	const start = performance.now();
	const io = await glTFIO();
	const doc = await readModel(io, path);
	/** The file's own JSON, before the reader keeps only what it knows. */
	const inputFile = readGltfFile(path);
	/** The extensions that the file names, before the reader keeps the ones it knows. */
	const inputExtensions = /** @type {string[]} */ (inputFile.json.extensionsUsed ?? []).filter(
		(name) => typeof name === 'string',
	);
	const inputBytes = [path, ...namedFiles(path)].reduce(
		(sum, file) => sum + readFileSync(file).byteLength,
		0,
	);
	doc.getRoot().getAsset().generator = GENERATOR;
	// Compression, blockers and trees of the input stay out of the output: the steps below make
	// their own.
	for (const extension of doc.getRoot().listExtensionsUsed())
		if (
			[
				'EXT_meshopt_compression',
				DRACO,
				NULL3D_OCCLUDER,
				NULL3D_MESH_BVH,
				NULL3D_CLUSTERS,
				NULL3D_PIECES,
			].includes(extension.extensionName)
		)
			extension.dispose();
	bakeClips(doc);
	const merged = dedup(doc);
	const lightUvCheck = options.lightUvCheck ?? 'off';
	const marked = lightUvCheck === 'off' ? undefined : markLightUvs(doc, options.lightUvSet ?? 1);
	// The triangles that mark each texture's UV islands, at the texture coordinates that the output
	// stores, before simplification and the levels of detail cut them or move the finest ones to
	// stage files.
	const coverage = options.texturePadding > 0 ? storedCoverage(doc) : new Map();
	if (options.texturePadding > 0 && images)
		for (const texture of doc.getRoot().listTextures()) {
			const image = texture.getImage();
			const all = image && images.coverageOf(image);
			if (all) coverage.set(texture, all);
		}
	if (options.simplify < 1) await simplifyMeshes(doc, options.simplify, options.simplifyError);
	await reorderMeshes(doc);
	// The card records hold anchors in the positions' units, which quantize with the positions.
	const cards =
		options.lod && (options.cards ?? true)
			? planCardMeshes(doc)
			: { meshes: new Map(), skipped: [] };
	cardsInStoredUnits(cards.meshes, quantizeMeshes(doc));
	// The trees are planned before the levels: a mesh with a tree gets whole levels for the viewers
	// that draw no patches, and the levels' new vertex order renames the trees' indices too. A mesh
	// of leaf cards thins its cards instead, so it takes no tree.
	const clusters = options.clusters ? await planClusters(doc) : new Map();
	for (const mesh of cards.meshes.keys())
		for (const prim of mesh.listPrimitives()) clusters.delete(prim);
	const levels =
		options.lod || clusters.size > 0
			? await planLevels(doc, clusters, options.lod, cards.meshes)
			: new Map();
	if (levels.size > 0) orderLevels(doc, levels, clusters);
	// The base vertices take their last numbering above, and the levels below copy the base mesh's
	// streams, so the light UV check measures here.
	const lightUvs =
		marked && lightUvCheck !== 'off'
			? measureLightUvs(marked, lightUvCheck, levelCount(doc, levels))
			: undefined;
	if (lightUvs && !lightUvs.pass && lightUvs.mode === 'error')
		throw new Error(lightUvFailure(lightUvs));
	/** What each tree holds, which the report reads before the bands cut it away. */
	const trees = clusterSummary([...clusters.values()]);
	/** @type {Map<string, Uint8Array>} */
	const stages = new Map();
	const prefix = basename(path, extname(path));
	if (options.stages) {
		// Each tree streams its bands after the one that the file holds, so the file draws that first
		// band at once. A mesh's whole levels stay in the file for the paths that draw it whole.
		if (clusters.size > 0) bandClusters(doc, clusters, stages, prefix);
		if (levels.size > 0) storeStages(doc, levels, stages, prefix, clusters);
		else storeLevels(doc, levels);
	} else storeLevels(doc, levels);
	storeCards(cards.meshes);
	// Each large list of a mesh with levels sorts its triangles into pieces, which a viewer that
	// draws many copies culls one by one. Raycast trees read triangles by their place, so they
	// come after.
	storePieces(doc);
	storeClusters(doc, clusters);
	merged.accessors = dedupAccessors(doc);
	const spatial = addSpatialData(doc, {
		blockers: options.blockers,
		bvhMinTriangles: options.bvh > 0 ? options.bvh : Number.POSITIVE_INFINITY,
	});
	const plainCutOuts =
		options.plainCutOuts === 'all' ? [] : namedCutOuts(doc, options.plainCutOuts);
	const { files, records, uris, skipped } = await encodeTextures(doc, {
		encode,
		maxSide: options.maxTextureSize,
		quality: options.textureQuality,
		folder: options.textureFolder,
		roughnessBake: options.roughnessBake,
		plainCutOuts: options.plainCutOuts,
		padding: options.texturePadding,
		coverage,
		images,
	});
	// glTF names a KTX2 image only through KHR_texture_basisu. Readers that follow the rules, such
	// as three.js's GLTFLoader, refuse a KTX2 image that a texture names directly.
	if (uris.size > 0) doc.createExtension(KHRTextureBasisu).setRequired(true);
	// The list of shader features and permutation bits that this model needs, recorded with the
	// file for the engine. Every step that changes what the model draws has run by now.
	const shaders = shaderList(doc, { lodOf });
	writeShaderList(doc, shaders);
	tidyBuffers(doc);
	if (options.meshopt)
		doc
			.createExtension(MeshoptWithRotationFilter)
			.setRequired(true)
			.setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
	const { glb, json, droppedExtras } = await writeGlb(
		io,
		doc,
		uris,
		/** @type {any[]} */ (inputFile.json.textures ?? []),
		/** @type {any[]} */ (inputFile.json.images ?? []).length,
	);
	refuseWhatTheEngineRefuses(json, glb.byteLength);
	const report = modelReport(doc, {
		name: basename(path),
		inputBytes,
		modelBytes: glb.byteLength,
		textures: records,
		padding: options.texturePadding,
		unbaked: skipped,
		files,
		stages,
		levels: [...levels.values()],
		cards,
		clusters: trees,
		merged,
		spatial,
		shaders,
		ms: performance.now() - start,
	});
	/** The extensions that the input named and the output does not, which the tool cannot keep. */
	const used = new Set(/** @type {string[]} */ (json.extensionsUsed ?? []));
	const droppedExtensions = inputExtensions.filter((name) => !used.has(name));
	return {
		glb,
		files,
		stages,
		report: {
			...report,
			droppedExtensions,
			droppedExtras,
			...(lightUvs && { lightUvs }),
		},
		plainCutOuts,
	};
}
