// glTF models: the loader that assets.loadGltf imports the first time, so a page without glTF
// files downloads none of it, nor its worker.
//
// The glTF worker (workers/gltf-worker.ts) parses each file off the sketch's frames, and hands
// back plain data: vertex arrays in the types the file holds them in, the node tree, materials,
// textures, lights, instancing, and the primitives of the extensions that add-ons registered
// handlers for. This thread then downloads what the file names by address through `assets`, so the
// loading counts and preloads cover those files too, and makes the engine's meshes, materials and
// textures, once each. It hands each registered extension its primitives, and draws what the
// handler returns. The prefab it returns is a template of the file's objects, which
// `scene.instantiate` copies with one batch of commands. The loader keeps no copy of the arrays:
// the engine copies them into its memory, and the garbage collector frees them.
//
// Like the KTX2 loader, this module imports no engine module but constants, types and the prefab
// class, which only it uses. The bundler would move a module that it shares with its thread's
// first file into a file of its own, which every page would then download at its start. So the
// caller hands it the engine's objects and error class.

import { needlePlacement } from '@null3d/baked-light/placement';
import {
	CARD_BAND,
	CARD_MARGIN,
	CARD_SHARES,
	cardExtent,
	cardWidthFloor,
} from '../../levels/cards.js';
import type { CheckMode } from '../errors/checks';
import type { EngineError } from '../errors/engine-error';
import {
	FLAG_OCCLUDER,
	FLAG_VISIBLE,
	LAYERS_DEFAULT,
	LEVELS_MAX,
	LIGHT_KIND_DIRECTIONAL,
	LIGHT_KIND_POINT,
	LIGHT_KIND_SPOT,
	LIGHT_VALUE_ANGLE,
	LIGHT_VALUE_DECAY,
	LIGHT_VALUE_INTENSITY,
	LIGHT_VALUE_PENUMBRA,
	LIGHT_VALUE_RANGE,
	MAP_SLOT_BASE_COLOR,
	MAP_SLOT_EMISSIVE,
	MEMORY_COST_GEOMETRY_ROOM,
} from '../generated/core';
import { DEV } from '../shared/dev';
import { helpersAreHosted, onEngineStop } from '../shared/helper-workers';
import { importOnce } from '../shared/import-once';
import { compileOnce, type WasmFile } from '../shared/tasks';
import type { WasmError } from '../shared/wasm';
import { bootstrapFailure, spawnWorker, watchWorkerError } from '../shared/worker-start';
import type { GltfAnswer, GltfDecoder, GltfRequest } from '../workers/gltf-worker';
import type { WorkerReply } from '../workers/protocol';
import { type AnimationRig, destroyRig, loadAnimationRig } from './animation';
import type {
	FileSource,
	GltfExtensionData,
	GltfExtensionHandler,
	GltfExtensionPart,
	LoadGltfOptions,
} from './assets';
import { DECODED_MEMORY_MIB } from './file-limits';
import type { RigJoint, RigPropertyTarget } from './gltf-animation';
import { affineOf, growBox, multiplyAffine } from './gltf-math';
import type {
	BlockerData,
	GltfData,
	LightData,
	MaterialData,
	MeshData,
	NodeData,
	NodeLevels,
	PatchesData,
	PrimitiveData,
	TextureUse,
} from './gltf-parse';
import type { CoreMemory } from './memory';
import {
	boundsOf,
	type InstancingTemplate,
	type LightTemplate,
	type MorphTemplate,
	type PartTemplate,
	Prefab,
	type PrefabFileMaterial,
	type PrefabMaps,
	type PrefabMaterialValues,
	type PropertyAnimationData,
	type TemplateNode,
} from './prefab';
import {
	PROPERTY_LIGHT_ANGLE,
	PROPERTY_LIGHT_COLOR,
	PROPERTY_LIGHT_INTENSITY,
	PROPERTY_LIGHT_RANGE,
	PROPERTY_MATERIAL,
	PROPERTY_VISIBLE,
	type PropertyBinding,
	type PropertyTrack,
} from './property-animation';
import type {
	Geometry,
	Material,
	Materials,
	MeshArrays,
	MeshGeometry,
	MeshLevel,
	StandardBaseOptions,
	StandardOptions,
	StandardValues,
	UnlitValues,
} from './resources';
import type { Scene } from './scene';
import type { SharedTextureClaim, Texture, Textures } from './textures';

/**
 * The illuminance, in lux, below which a point or spot light without a range in its file adds
 * nothing that shows. The engine finds the lights near each surface by their ranges, so such a
 * light ends where its light falls to this, as `sqrt(intensity / cutoff)` meters away.
 */
export const LIGHT_CUTOFF_LUX = 0.001;

/** What the loader takes from the engine. */
export interface GltfContext {
	core: CoreMemory;
	textures: Textures;
	geometry: Geometry;
	materials: Materials;
	/** The scene, whose animation table holds the skeletons and clips of models. */
	scene: Scene;
	/** Downloads a file through `assets`, which counts it and gives failures their codes. */
	download(address: URL, call: string): Promise<Blob>;
	/**
	 * Downloads a later residency group's file as the first view's, at once or when its load asks,
	 * for a first view's load that waits for the texture that another load makes from it.
	 */
	hurry?(address: URL): void;
	/**
	 * The address that `download` reads for one that the file names, as the load's `rewriteUrl`
	 * gives it. Throws when the option refuses the address.
	 */
	rewrite(address: URL, call: string): URL;
	/**
	 * The load that this model is: each image reports its decode as it lands, each texture its
	 * upload, and each texture joins the load's residency group.
	 */
	textureLoad?: import('./residency').TextureLoad;
	/** Decodes an image file, as `assets.loadImageBitmap` does. */
	decode(
		blob: Blob,
		address: URL,
		colorSpace: 'srgb' | 'linear',
		call: string,
	): Promise<ImageBitmap>;
	/**
	 * Makes the smaller copy that a progressive texture's first map uploads, with the mip levels it
	 * holds back, or undefined when the image holds back none.
	 */
	reduceImage?(
		image: ImageBitmap,
		requested: number,
	): Promise<{ held: number; reduced: ImageBitmap } | undefined>;
	/**
	 * Lets the texture memory budget drop a texture's largest mip levels, which the engine then
	 * loads again from the file at `source`, as `assets.loadTexture` does.
	 */
	reloadsFrom(
		texture: Texture,
		source: FileSource,
		colorSpace: 'srgb' | 'linear',
		call: string,
	): void;
	/** Makes one of the engine's coded errors: the caller's `EngineError`. */
	error(
		code:
			| Parameters<WasmError>[0]
			| 'E1208'
			| 'E1213'
			| 'E1411'
			| 'E1412'
			| 'E1416'
			| 'E1417'
			| 'E1420',
		message: string,
	): EngineError;
	/** True when a check of `mode` runs in this build: the engine's rule for every check mode. */
	checkRuns(mode: CheckMode): boolean;
	/** The handlers that add-ons registered for glTF extensions, if the page loaded any. */
	extensionHandlers: readonly GltfExtensionHandler[];
	/**
	 * True when the sketch keeps derived data in the engine's own store, so the glTF worker may keep
	 * each file's parsed data there too. A store that the sketch named lives in its own thread, and
	 * the page's switch and `cache: false` keep none, so the worker parses on every load then.
	 */
	cache?: boolean;
}

/**
 * The decoders that the glTF worker asks for, by name: WebAssembly files that the on-demand loader
 * compiles once per page and sends to the worker.
 */
const DECODERS: Readonly<Record<GltfDecoder, WasmFile>> = {
	meshopt: {
		name: 'meshopt',
		url: new URL('../../vendor/meshopt/meshopt_decoder.wasm', import.meta.url),
		what: 'the meshopt decoder',
	},
	draco: {
		name: 'draco',
		url: new URL('../../vendor/draco/draco_decoder_gltf.wasm', import.meta.url),
		what: 'the Draco decoder',
	},
};

/** A request that waits for the worker. */
interface Waiting {
	resolve(answer: GltfAnswer): void;
	reject(reason: string): void;
}

/**
 * The page's glTF worker, seen from a thread that it does not belong to: the thread asks the page
 * to start it and gets a port to it. A worker that a worker starts is a child of that worker, and
 * Chrome can leave the parent attached when both stop together, so the page keeps this worker and
 * ends it as the engine stops.
 */
export interface GltfWorkerHost {
	/** Delivers the port to the worker that the page started for this thread. */
	port(port: MessagePort): void;
	/** Fails every request that waits, because the page's worker did not start. */
	failed(message: string): void;
}

/** The key under which this thread holds the way to receive the page's port. */
const HOST = Symbol.for('null3d.gltfWorkerHost');
/** The thread's global object, which holds `HOST`. */
const threadGlobals = globalThis as { [HOST]?: GltfWorkerHost };

/**
 * The glTF worker and the requests that wait for it. A worker that fails to start fails every
 * request, and a later load starts it again. On a page this thread starts the worker itself; in a
 * worker thread the page starts it and hands this thread a port, because a worker that a worker
 * starts can hold its parent's shutdown open when the engine stops both.
 */
class Parser {
	private port: MessagePort | undefined;
	/** The worker that this thread started, on a page; absent in a worker thread. */
	private worker: Worker | undefined;
	/**
	 * The channel to the worker, on a page. Firefox drops unread answers that hold image bitmaps
	 * once the page collects the port that it moved, so the channel lives as long as this object.
	 */
	private readonly channel: MessageChannel | undefined;
	/** The requests sent before the port arrived, which go to it when it does. */
	private readonly queued: { request: GltfRequest; transfer: Transferable[] }[] = [];
	private readonly waiting = new Map<number, Waiting>();
	private next = 0;

	constructor(
		private readonly stopped: () => void,
		error: WasmError,
	) {
		if (helpersAreHosted()) {
			// A worker thread whose page owns the helper workers: ask the page for the port to the
			// worker that it starts and ends.
			const ask = { type: 'gltf-worker' } satisfies WorkerReply;
			self.postMessage(ask);
			return;
		}
		const worker = spawnWorker(
			() =>
				new Worker(new URL('../workers/gltf-worker.ts', import.meta.url), {
					type: 'module',
					name: 'null3d-gltf',
				}),
			error,
		);
		this.worker = worker;
		watchWorkerError(worker, (message) => this.stop(message || 'its script did not load'));
		this.channel = new MessageChannel();
		const { port1, port2 } = this.channel;
		worker.postMessage({ type: 'gltf-port', port: port1 }, [port1]);
		this.adopt(port2);
	}

	/** Sends the requests through `port`, and their answers to the requests that wait. */
	adopt(port: MessagePort): void {
		this.port = port;
		port.onmessage = (event: MessageEvent<GltfAnswer>) => {
			const waiting = this.waiting.get(event.data.id);
			if (!waiting) return;
			if (!('needs' in event.data)) this.waiting.delete(event.data.id);
			waiting.resolve(event.data);
		};
		port.onmessageerror = () => this.stop('a glTF answer could not be read');
		for (const { request, transfer } of this.queued.splice(0)) port.postMessage(request, transfer);
	}

	/** Stops the worker, and fails every waiting request with `reason`. */
	stop(reason: string): void {
		this.port?.close();
		this.port = undefined;
		this.queued.length = 0;
		this.worker?.terminate();
		this.worker = undefined;
		this.stopped();
		for (const { reject } of this.waiting.values()) reject(reason);
		this.waiting.clear();
	}

	/** A new request's id, whose answers go to `resolve` until the last one. */
	start(resolve: Waiting['resolve'], reject: Waiting['reject']): number {
		const id = ++this.next;
		this.waiting.set(id, { resolve, reject });
		return id;
	}

	send(request: GltfRequest, transfer: Transferable[]): void {
		if (this.port) this.port.postMessage(request, transfer);
		else this.queued.push({ request, transfer });
	}
}

/** This thread's glTF worker, which starts with the first file. */
let parser: Parser | undefined;

threadGlobals[HOST] = {
	port(port) {
		if (parser) parser.adopt(port);
		else port.close();
	},
	failed(message) {
		parser?.stop(message);
	},
};

/**
 * This thread's glTF worker, started now unless it runs. A model's load starts it as the file's
 * download begins, so the worker's script and its start overlap the download.
 */
export function startGltfWorker(error: WasmError): Parser {
	if (!parser) {
		const made: Parser = new Parser(() => {
			forget();
			if (parser === made) parser = undefined;
		}, error);
		const forget = onEngineStop(() => made.stop('the engine stopped'));
		parser = made;
	}
	return parser;
}

/**
 * True when the glTF worker may keep parsed files in the engine's default store. A store that the
 * sketch named lives in its own thread, and the page's switch and `cache: false` keep none, so the
 * answer is false then.
 *
 * @internal
 */
export function workerMayCache(context: GltfContext): boolean {
	return context.cache === true;
}

/**
 * The request that starts the worker on a file: its bytes, address, the extensions that the
 * handlers read and the cache flag. Exported for its tests.
 *
 * @internal
 */
export function gltfRequest(
	context: GltfContext,
	file: ArrayBuffer,
	address: URL,
	options: LoadGltfOptions,
	id: number,
): Extract<GltfRequest, { file: ArrayBuffer }> {
	return {
		id,
		file,
		url: address.href,
		extensions: [...new Set(context.extensionHandlers.flatMap((h) => h.extensions))],
		cap: options.decodedMemoryMiB,
		cache: workerMayCache(context),
		lightMapUv: context.checkRuns(options.lightMapUvCheck ?? 'warn'),
	};
}

/**
 * Parses a file in the glTF worker, downloading the buffers it names by address on the way, and
 * returns its data and the bitmaps of the images it holds, one for each texture use.
 */
function parse(
	context: GltfContext,
	file: ArrayBuffer,
	address: URL,
	call: string,
	options: LoadGltfOptions,
): Promise<{ data: GltfData; bitmaps: (ImageBitmap | undefined)[] }> {
	const worker = startGltfWorker(context.error);
	return new Promise((resolve, reject) => {
		const id = worker.start(
			(answer) => {
				if ('error' in answer) {
					const { code, message } = answer.error;
					reject(
						code === 'E1406' || code === 'E1417'
							? context.error(code, `${call}() cannot load ${address}: ${message}.`)
							: code === 'E1412'
								? context.error(code, `${call}() could not decode ${address}: ${message}.`)
								: context.error('E1416', `${call}() could not read ${address}: ${message}.`),
					);
				} else if ('needs' in answer)
					Promise.all([
						Promise.all(
							answer.needs.map(async ([k, url]) => {
								const blob = await context.download(new URL(url), call);
								return [k, await blob.arrayBuffer()] as [number, ArrayBuffer];
							}),
						),
						Promise.all(
							answer.decoders.map(
								async (name) =>
									[name, await compileOnce(DECODERS[name], context.error)] as [
										GltfDecoder,
										WebAssembly.Module,
									],
							),
						),
					]).then(
						([buffers, decoders]) =>
							worker.send(
								{ id, buffers, decoders },
								buffers.map(([, bytes]) => bytes),
							),
						(error) => {
							reject(error);
							// The worker answers a request without its buffers with an error, which
							// frees the file it keeps for the request.
							worker.send({ id, buffers: [] }, []);
						},
					);
				else resolve(answer);
			},
			(reason) =>
				reject(
					bootstrapFailure(reason, context.error) ??
						context.error(
							'E1406',
							`the glTF loader's worker did not load for ${call}(): ${reason}.`,
						),
				),
		);
		worker.send(gltfRequest(context, file, address, options, id), [file]);
	});
}

/** Loads a glTF file into a prefab. Throws E1208 for an option's value, E1416, E1417, E1411, E1412, E1413 or E1406. */
export async function loadGltf(
	context: GltfContext,
	file: Blob,
	address: URL,
	call: string,
	options: LoadGltfOptions = {},
): Promise<Prefab> {
	const cap = options.decodedMemoryMiB;
	if (
		cap !== undefined &&
		(!Number.isInteger(cap) || cap < DECODED_MEMORY_MIB.min || cap > DECODED_MEMORY_MIB.max)
	)
		throw context.error(
			'E1208',
			`${call}() got decodedMemoryMiB ${cap}, which is not a whole number of MiB from ${DECODED_MEMORY_MIB.min} to ${DECODED_MEMORY_MIB.max}.`,
		);
	// The asset loader refused any other mode before it downloaded the file.
	const uvCheck = options.lightMapUvCheck ?? 'warn';
	const { data, bitmaps } = await parse(context, await file.arrayBuffer(), address, call, options);
	reportLightMapUvs(context, data, address, call, uvCheck);
	return makePrefab(context, data, bitmaps, address, call, options);
}

/**
 * Warns about, or refuses, a model whose second texture coordinates collapse triangles. The check
 * reads the counts that the parser made on the worker, so it costs no pass over the file here. A
 * development build warns once for the load, naming the nodes and their counts. An asset test asks
 * for `'error'`, which refuses the file with E1416 in either build.
 *
 * @internal
 */
export function reportLightMapUvs(
	context: GltfContext,
	data: GltfData,
	address: URL,
	call: string,
	check: CheckMode,
): void {
	const faults = data.lightMapUv;
	if (!faults || check === 'off') return;
	const nodes = faults.nodes.map((node) => `"${node.name}" (${node.triangles})`).join(', ');
	const triangles = faults.total === 1 ? 'triangle' : 'triangles';
	const message = `${call}() found ${faults.total} ${triangles} with no area in the light map coordinates of ${address}: ${nodes}. Those triangles sample one texel of the map. Re-bake or re-pack the model's light map coordinates.`;
	if (check === 'error') throw context.error('E1416', message);
	if (DEV) console.warn(message);
}

/**
 * Makes the prefab of a parsed file: its textures, materials, extension handlers' parts and
 * objects. Exported for its tests.
 */
export async function makePrefab(
	context: GltfContext,
	data: GltfData,
	bitmaps: (ImageBitmap | undefined)[],
	address: URL,
	call: string,
	options: LoadGltfOptions = {},
): Promise<Prefab> {
	// The thread that draws downloads the shader files of the features that the asset tool
	// recorded with the file (its `NULL3D_shaders` list), and then the skinning, morph and leaf
	// card shader files of a file without such a list, while the textures decode. So a model waits
	// less for its pipelines. A skinned mesh's morph targets draw with skinning's builds.
	if (data.shaders) context.materials.shaders.needListed(data.shaders.features);
	if (data.nodes.some((n) => n.skinned)) context.materials.shaders.need('skinning');
	if (data.nodes.some((n) => n.cards !== undefined)) context.materials.shaders.need('cards');
	if (data.nodes.some((n) => !n.skinned && n.mesh >= 0 && hasMorphTargets(data.meshes[n.mesh])))
		context.materials.shaders.need('morph');
	const textures = await makeTextures(context, data, bitmaps, address, call, options);
	const materials = new FileMaterials(context, data, textures);
	const made: Made = { meshes: [] };
	try {
		const parts = await makeExtensionParts(context, data, materials, made, call);
		const staged = new Map<number, StagedNode>();
		const prefab = await buildPrefab(
			context,
			data,
			textures,
			materials,
			made,
			parts,
			address,
			call,
			staged,
		);
		// The file draws its coarsest level, which the prefab holds: the finer levels download while
		// the sketch draws it, so a model never waits for the whole file.
		if (staged.size > 0)
			startStages(context, prefab, staged.values(), made.meshes, options, address, call);
		return prefab;
	} catch (error) {
		// A load that fails frees everything it made. No object uses any of it yet.
		materials.destroy();
		for (const texture of new Set(textures)) texture?.release();
		context.geometry.destroyMeshes(made.meshes, call);
		if (made.rig) destroyRig(context.core, made.rig);
		throw error;
	}
}

/** The meshes and the rig that a load made so far, which a failed load frees. */
interface Made {
	meshes: MeshGeometry[];
	rig?: AnimationRig;
}

/** A part that an add-on's extension handler draws at a node. */
interface HandlerPart {
	mesh: MeshGeometry;
	material: Material;
}

/**
 * The parts that the add-ons' extension handlers draw, by the index of the node that holds them.
 * A handler gets each primitive that carries one of its extensions, with the node's place, the
 * primitive's attributes and material, and the engine's geometry and material makers. The meshes
 * and materials that it returns join the model, so a copy draws them and `destroy` frees them.
 */
async function makeExtensionParts(
	context: GltfContext,
	data: GltfData,
	materials: FileMaterials,
	made: Made,
	call: string,
): Promise<Map<number, HandlerPart[]>> {
	const handlers = new Map<string, GltfExtensionHandler>();
	for (const handler of context.extensionHandlers)
		for (const name of handler.extensions) handlers.set(name, handler);
	const parts = new Map<number, HandlerPart[]>();
	if (handlers.size === 0) return parts;
	for (const [index, node] of data.nodes.entries()) {
		const mesh = node.mesh < 0 ? undefined : data.meshes[node.mesh];
		for (const primitive of mesh?.extensionPrimitives ?? []) {
			for (const { name, json } of primitive.extensions) {
				const handler = handlers.get(name);
				if (!handler) continue;
				const returned = await handler.load(
					{
						extension: name,
						json,
						node: nodeOf(node),
						primitive: {
							attributes: primitive.attributes,
							count: primitive.count,
							indices: primitive.indices,
							mode: primitive.mode,
							material: materials.ofExtension(primitive.material),
						},
					},
					{ geometry: context.geometry, materials: context.materials },
				);
				const returnedParts: readonly GltfExtensionPart[] =
					returned === undefined
						? []
						: Array.isArray(returned)
							? returned
							: [returned as GltfExtensionPart];
				const at = parts.get(index) ?? [];
				for (const part of returnedParts) {
					if (!part.mesh || !part.material)
						throw context.error(
							'E1213',
							`${call}() got a part from the handler for ${name} without a mesh or a material. Return the mesh and material that the part draws.`,
						);
					if (!made.meshes.includes(part.mesh)) made.meshes.push(part.mesh);
					materials.own(part.material);
					at.push({ mesh: part.mesh, material: part.material });
				}
				if (at.length > 0) parts.set(index, at);
			}
		}
	}
	return parts;
}

/** A parsed node's name and place, as an extension handler gets them. */
function nodeOf(node: NodeData): GltfExtensionData['node'] {
	const t = node.transform;
	return {
		name: node.name,
		position: [t[0] as number, t[1] as number, t[2] as number],
		rotation: [t[3] as number, t[4] as number, t[5] as number, t[6] as number],
		scale: [t[7] as number, t[8] as number, t[9] as number],
	};
}

/** The glTF names of the attributes that a primitive's vertices hold. */
const ATTRIBUTE_NAMES = [
	'POSITION',
	'NORMAL',
	'TEXCOORD_0',
	'TEXCOORD_1',
	'COLOR_0',
	'TANGENT',
	'JOINTS_0',
	'WEIGHTS_0',
	'_CARD',
] as const;

/**
 * How a file's mesh thins its leaf cards, from the asset tool's `NULL3D_cards` extras: the median
 * card's size in the units of its stored positions, the least share of its card area that it draws,
 * and the share of the card area that each of its levels keeps, from the most detailed down.
 */
interface FileCards {
	size: number;
	floor: number;
	shares: number[];
}

/**
 * The leaf cards that a node's extras give its mesh, or undefined for extras that give none, or
 * whose values are not a size above 0 and shares above 0 and up to 1.
 */
function fileCards(value: unknown): FileCards | undefined {
	if (value === null || typeof value !== 'object') return undefined;
	const { size, floor, shares } = value as Record<string, unknown>;
	const share = (n: unknown): n is number => typeof n === 'number' && n > 0 && n <= 1;
	if (
		typeof size !== 'number' ||
		!(size > 0 && Number.isFinite(size)) ||
		!share(floor) ||
		!Array.isArray(shares) ||
		!shares.every(share)
	)
		return undefined;
	return { size, floor, shares };
}

/**
 * True when a level primitive's vertices are its base primitive's own: the file names the same
 * accessor for every attribute. The asset tool writes levels that way, which lets the engine store
 * a level as its base's vertices with other indices: the planner simplifies by dropping vertices,
 * so a level names a subset of the base's accessor in the same order. A level that names an
 * accessor of its own, or whose base mesh the engine had to split into parts, copies the vertices
 * instead.
 */
export function sharesVertices(
	level: PrimitiveData | undefined,
	base: PrimitiveData | undefined,
): boolean {
	if (level === undefined || base === undefined) return false;
	if (level.indices === undefined) return false;
	const one = level.accessors;
	const other = base.accessors;
	if (one === undefined || other === undefined) return false;
	// A level carries no morph targets, so a morphed base keeps copies. A skinned base shares them:
	// its skin moves the same vertices whichever level names them.
	if (base.morph !== undefined || base.normals === undefined) return false;
	return ATTRIBUTE_NAMES.every((name) => one[name] === other[name]);
}

/** A lower card level that the loader builds from a file's stored card record. */
interface LowerCardLevel {
	indices: Uint32Array;
	share: number;
}

/** The lower card levels that the loader built for each base mesh, once. */
const lowerCardLevelCache = new WeakMap<MeshGeometry, { mesh: MeshGeometry; share: number }[]>();

/**
 * The lower levels of a file's leaf cards that stop below the fixed floor: each keeps a leading
 * share of the cards ranked in the file's record, down to the crown's width floor. The fixed
 * pieces draw in every level. A level draws once the keep share falls below the threshold that
 * its share gives, so a far map or mirror can pick it while the camera stays at its floor.
 */
function lowerCardLevels(
	primitive: PrimitiveData,
	widthFloor: number,
	lastShare: number,
): LowerCardLevel[] {
	const indices = primitive.indices;
	const record = primitive.cards?.array;
	const positions = primitive.positions.array;
	if (!indices || !record || positions.length < 3) return [];
	const vertexCount = positions.length / 3;
	/** The triangles that never drop: those of the pieces that are not cards. */
	const fixed: number[] = [];
	/** Each card's triangles by its stored rank, in rank order later. */
	const byRank = new Map<number, { tris: number[]; area: number }>();
	for (let t = 0; t + 2 < indices.length; t += 3) {
		const a = indices[t] as number;
		const b = indices[t + 1] as number;
		const c = indices[t + 2] as number;
		if (a >= vertexCount || b >= vertexCount || c >= vertexCount) continue;
		const r0 = Math.round(record[a * 4 + 3] as number);
		const r1 = Math.round(record[b * 4 + 3] as number);
		const r2 = Math.round(record[c * 4 + 3] as number);
		const rank = r0 === r1 && r1 === r2 ? r0 : Math.max(r0, r1, r2);
		if (rank === 0) {
			fixed.push(a, b, c);
			continue;
		}
		let card = byRank.get(rank);
		if (!card) {
			card = { tris: [], area: 0 };
			byRank.set(rank, card);
		}
		card.tris.push(a, b, c);
		const ax = (positions[b * 3] as number) - (positions[a * 3] as number);
		const ay = (positions[b * 3 + 1] as number) - (positions[a * 3 + 1] as number);
		const az = (positions[b * 3 + 2] as number) - (positions[a * 3 + 2] as number);
		const bx = (positions[c * 3] as number) - (positions[a * 3] as number);
		const by = (positions[c * 3 + 1] as number) - (positions[a * 3 + 1] as number);
		const bz = (positions[c * 3 + 2] as number) - (positions[a * 3 + 2] as number);
		const cx = ay * bz - az * by;
		const cy = az * bx - ax * bz;
		const cz = ax * by - ay * bx;
		card.area += 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
	}
	const cards = [...byRank.entries()].sort((a, b) => a[0] - b[0]).map(([, card]) => card);
	if (cards.length === 0) return [];
	const totalArea = cards.reduce((sum, card) => sum + card.area, 0);
	let orderedLength = 0;
	for (const card of cards) orderedLength += card.tris.length;
	const ordered = new Uint32Array(orderedLength);
	const ends = new Uint32Array(cards.length);
	let at = 0;
	for (const [k, card] of cards.entries()) {
		ordered.set(card.tris, at);
		at += card.tris.length;
		ends[k] = at;
	}
	const fixedIndices = Uint32Array.from(fixed);
	const levels: LowerCardLevel[] = [];
	let previousShare = lastShare;
	let previousCount = indices.length;
	for (const target of CARD_SHARES) {
		const kept = Math.min(cards.length, Math.max(1, Math.ceil(target * cards.length - 1e-9)));
		if (kept <= 0) continue;
		let area = 0;
		for (let k = 0; k < kept; k++) area += (cards[k] as { area: number }).area;
		const share = totalArea > 0 ? area / totalArea : kept / cards.length;
		if (((1 - CARD_BAND) * share) / (CARD_MARGIN * CARD_MARGIN) < widthFloor) break;
		// The file's own levels already cover their shares, and a coarser level must be shorter.
		if (share >= previousShare * 0.98) continue;
		const prefix = ends[kept - 1] as number;
		const count = fixedIndices.length + prefix;
		if (count >= previousCount) continue;
		const out = new Uint32Array(count);
		out.set(fixedIndices);
		out.set(ordered.subarray(0, prefix), fixedIndices.length);
		levels.push({ indices: out, share });
		previousShare = share;
		previousCount = count;
	}
	return levels;
}

/**
 * Gives each primitive's mesh of a node the levels of detail that `MSFT_lod` names: the same
 * primitive of each level node's mesh. Each level's error comes from the asset tool's
 * `NULL3D_lod_error`, or its share of the screen's height from `MSFT_screencoverage`. A measured
 * error changes the picture by under a pixel at its switch, so the level switches at once; a
 * hand-set error or a coverage keeps a fading band. A level that names another material than the
 * node's primitive, or draws it another way, such as without normals, draws with its own copy.
 * Levels whose meshes have other primitives are left out, and so are levels that a mesh cannot
 * take, with a note. A node that gives neither an error nor a coverage gives the mesh no levels.
 * A file's card levels stop at the mesh's fixed floor; the loader adds the lower levels that a far
 * shadow map or a mirror may pick, down to the crown's width floor, from the card record the file
 * stores.
 *
 * @internal
 */
export function setFileLevels(
	base: readonly MeshGeometry[],
	levels: NodeLevels,
	data: GltfData,
	levelOf: (k: number) => MeshGeometry[],
	materials: FileMaterials,
	primitives: readonly PrimitiveData[],
	lightMap: NodeLightMap | undefined,
	cards?: FileCards,
	geometry?: Geometry,
): void {
	const count = base.length;
	if (levels.meshes.some((k) => (data.meshes[k] as MeshData).primitives.length !== count)) return;
	const lower = levels.meshes.map(levelOf);
	for (const [p, mesh] of base.entries()) {
		const errors = levels.errors;
		const coverage = levels.coverage;
		if (!errors && !coverage) return;
		// A list whose levels name its own triangles draws whole at every distance.
		if (lower.some((meshes) => meshes[p] === mesh)) continue;
		// A list of leaf cards keeps a share of its cards in each level, as the file gives it.
		const shares =
			mesh.thinsCards && cards && cards.shares.length >= lower.length ? cards.shares : undefined;
		const own = primitives[p] as PrimitiveData | undefined;
		const drawn = own && materials.of(own, lightMap);
		// A level without a material draws the level before's, so once a level draws a copy of its
		// own, each later level names the one that it draws.
		let named = false;
		try {
			const set = lower.map((meshes, j) => {
				const level = (data.meshes[levels.meshes[j] as number] as MeshData).primitives[
					p
				] as PrimitiveData;
				// A level draws its own copy where it names another material, or where it differs from
				// the base primitive in a way that changes the copy, such as without normals.
				const material = own && materials.of(level, lightMap);
				named ||= material !== drawn;
				return {
					mesh: meshes[p] as MeshGeometry,
					...(shares
						? { cards: shares[j] as number, fade: false }
						: fileLevelMeasure(errors, coverage, j)),
					...(named && { material }),
				};
			});
			if (shares && geometry && own?.cards && cards) {
				let extra = lowerCardLevelCache.get(mesh);
				if (!extra) {
					const extent = cardExtent(own.positions.array, own.cards.array);
					const widthFloor = cardWidthFloor(cards.size, extent);
					extra = [];
					for (const lowerLevel of lowerCardLevels(
						own,
						widthFloor,
						shares[shares.length - 1] ?? 1,
					)) {
						if (lower.length + extra.length >= LEVELS_MAX) break;
						const levelMesh = geometry.fromLevel(mesh, lowerLevel.indices);
						if (!levelMesh) break;
						extra.push({ mesh: levelMesh, share: lowerLevel.share });
					}
					lowerCardLevelCache.set(mesh, extra);
				}
				for (const item of extra) set.push({ mesh: item.mesh, cards: item.share, fade: false });
			}
			mesh.setLevels(set);
		} catch (error) {
			data.notes.push(`the levels of detail of a mesh (${(error as Error).message})`);
			return;
		}
	}
}

/**
 * The measure that a file gives a level: its error, or its coverage where the file gives no errors,
 * and whether the level switches at once. The asset tool writes the screen coverage that its
 * measured error implies beside the error, so an error that comes alone is one its author set as a
 * switch distance, and that switch shows.
 */
export function fileLevelMeasure(
	errors: readonly number[] | undefined,
	coverage: readonly number[] | undefined,
	j: number,
): { error?: number; coverage?: number; fade?: boolean; measured?: boolean } {
	if (errors) {
		const measured = coverage !== undefined;
		return {
			error: errors[j] as number,
			...(measured ? { fade: false, measured: true } : {}),
		};
	}
	return { coverage: (coverage as readonly number[])[j] as number };
}

/** A node's staged levels and cluster bands, and the meshes that draw them. */
interface StagedNode {
	/** The node's meshes, in the order of its mesh's primitives. */
	meshes: MeshGeometry[];
	/** The triangles that each mesh draws now, which the next stage replaces. */
	indices: (Uint16Array | Uint32Array | undefined)[];
	/** The error of the level that the file holds. */
	error: number;
	/** The stages, from the level after the file's own down to the finest. */
	stages: { url: string; bytes: number; error: number }[];
	/** The bands of each cluster tree, in the order they extend the tree that the file holds. */
	bands: { primitive: number; url: string; bytes: number }[];
}

/** The magic number that a stage file starts with, as the word `N3DS` counted little-endian. */
const STAGE_MAGIC = 0x5344334e;
/** The version of the stage layout that the engine reads. */
const STAGE_VERSION = 1;
/** The kind of a stage that holds a level's triangles, one list for each of a mesh's primitives. */
const STAGE_LEVELS = 0;
/** The kind of a stage that holds one band of a tree of cluster patches. */
const STAGE_BAND = 1;
/** The words of a stage file's header: its magic number, its version, its kind and a count. */
const STAGE_HEADER = 4;

/** One band of a tree of cluster patches, as a stage file holds it. */
export interface StageBand {
	/** Each patch's bounding sphere: its center, then its radius. */
	bounds: Float32Array;
	/** Each patch's first index, count, parent's place plus one, and error's bits. */
	records: Uint32Array;
	/** The band's indices, which each run counts from the band's own first one. */
	indices: Uint32Array;
}

/**
 * The triangle lists that a stage file holds: one for each of the node's primitives, in the order
 * of its mesh's primitives. Exported for its tests. Each list names the number of bytes of its indices, so a mesh of at
 * most 65,535 vertices takes two. Undefined for a file that this engine does not read, which leaves
 * the model at the level it had.
 */
export function readStage(bytes: ArrayBuffer, count: number): Uint32Array[] | undefined {
	const size = bytes.byteLength;
	if (size < STAGE_HEADER * 4) return undefined;
	const view = new DataView(bytes);
	if (
		view.getUint32(0, true) !== STAGE_MAGIC ||
		view.getUint32(4, true) !== STAGE_VERSION ||
		view.getUint32(8, true) !== STAGE_LEVELS ||
		view.getUint32(12, true) !== count
	)
		return undefined;
	const lists: Uint32Array[] = [];
	let at = STAGE_HEADER * 4;
	for (let k = 0; k < count; k++) {
		if (at + 8 > size) return undefined;
		const length = view.getUint32(at, true);
		const width = view.getUint32(at + 4, true);
		at += 8;
		if (width !== 2 && width !== 4) return undefined;
		const bytesOf = Math.ceil((length * width) / 4) * 4;
		if (at + bytesOf > size) return undefined;
		const list = new Uint32Array(length);
		if (width === 2) list.set(new Uint16Array(bytes, at, length));
		else list.set(new Uint32Array(bytes, at, length));
		lists.push(list);
		at += bytesOf;
	}
	return at === size ? lists : undefined;
}

/**
 * The band of a tree of cluster patches that a kind 1 stage file holds. The file gives its header,
 * then the patch count, then each patch's sphere and record, then the band's indices as kind 0
 * frames a list: its count, the number of bytes of each index, and the indices padded to a whole
 * word. A run's first index counts from the band's own first one, and a record's parent names a
 * patch of the tree that the model file holds or of an earlier band. Undefined for a file that
 * this engine does not read, which leaves the tree as it is.
 */
export function readStageBand(bytes: ArrayBuffer): StageBand | undefined {
	const size = bytes.byteLength;
	if (size < (STAGE_HEADER + 1) * 4) return undefined;
	const view = new DataView(bytes);
	if (
		view.getUint32(0, true) !== STAGE_MAGIC ||
		view.getUint32(4, true) !== STAGE_VERSION ||
		view.getUint32(8, true) !== STAGE_BAND ||
		view.getUint32(12, true) !== 1
	)
		return undefined;
	const patches = view.getUint32(16, true);
	if (patches === 0) return undefined;
	let at = (STAGE_HEADER + 1) * 4;
	const words = patches * 8;
	if (at + words * 4 + 8 > size) return undefined;
	const bounds = new Float32Array(patches * 4);
	const records = new Uint32Array(patches * 4);
	for (let k = 0; k < patches; k++)
		for (let c = 0; c < 8; c++) {
			const word = at + (k * 8 + c) * 4;
			if (c < 4) bounds[k * 4 + c] = view.getFloat32(word, true);
			else records[k * 4 + c - 4] = view.getUint32(word, true);
		}
	at += words * 4;
	const length = view.getUint32(at, true);
	const width = view.getUint32(at + 4, true);
	at += 8;
	if (width !== 2 && width !== 4) return undefined;
	const bytesOf = Math.ceil((length * width) / 4) * 4;
	if (at + bytesOf !== size) return undefined;
	const indices = new Uint32Array(length);
	if (width === 2) indices.set(new Uint16Array(bytes, at, length));
	else indices.set(new Uint32Array(bytes, at, length));
	return { bounds, records, indices };
}

/**
 * Starts the downloads of a file's staged levels, each node's from the coarsest down, without
 * waiting for them: the sketch draws the level that the file holds while they arrive. `maxLevels`
 * stops each node's downloads after that many levels, the file's own counted first, so a page that
 * never shows the finest level saves its download.
 */
function startStages(
	context: GltfContext,
	prefab: Prefab,
	staged: Iterable<StagedNode>,
	made: MeshGeometry[],
	options: LoadGltfOptions,
	address: URL,
	call: string,
): void {
	const given = options.maxLevels ?? Number.POSITIVE_INFINITY;
	const maxLevels = given >= 1 ? Math.floor(given) : 1;
	const failed = (error: unknown) => {
		if (DEV)
			console.warn(
				`${call}() could not finish the levels of ${address}: ${error instanceof Error ? error.message : String(error)}`,
			);
	};
	for (const node of staged) {
		if (node.stages.length > 0)
			void loadStages(context, prefab, node, made, maxLevels, address, call).catch(failed);
		/** The bands of one tree, in the order they extend it. */
		const trees = new Map<number, { primitive: number; url: string; bytes: number }[]>();
		for (const band of node.bands) {
			const list = trees.get(band.primitive);
			if (list) list.push(band);
			else trees.set(band.primitive, [band]);
		}
		for (const [primitive, bands] of trees)
			void loadBands(context, prefab, node, primitive, bands, maxLevels, address, call).catch(
				failed,
			);
	}
}

/**
 * The frames that the engine draws before a level that it never picked gives up its stage for now.
 * A camera that starts far away has time to show the level that the file draws: about two seconds
 * at 60 frames a second. A page that comes close waits at most that long for its finest stage.
 */
const STAGE_WARMUP_FRAMES = 120;

/**
 * The frames that the loader watches a stage it gave up for the camera coming close. A view that
 * picks the level the mesh draws shows that pick within the window, and the stage comes back.
 */
const STAGE_RETRY_FRAMES = 20;

/**
 * How long the loader waits between checks of the levels that the engine picked, and how long it
 * waits, with no watch running, before it looks again at a stage that it gave up. While it waits it
 * holds no watch, so a frame pays one check and nothing else.
 */
const STAGE_POLL_MS = 100;
const STAGE_RETRY_PAUSE_MS = 1500;

/**
 * True once a view has picked the level, or the band, that the node's meshes draw now, or false
 * when `frames` pass with no pick: a level that never draws cannot hand over to a finer one, so the
 * stage would buy nothing yet. `band` names the band of a tree of cluster patches that the stage
 * extends, or null for a level, which is bit 0 of the mesh's level picks. A frame that draws no
 * source of a mesh restarts that mesh's warm-up, so a page that loads a model before it
 * instantiates it keeps its stages. The watch that the check makes is released before either
 * answer, so the frames after it pay nothing.
 */
async function stagePicked(
	context: Pick<GltfContext, 'core'>,
	prefab: Pick<Prefab, 'live'>,
	meshes: readonly MeshGeometry[],
	frames: number,
	band: number | null,
): Promise<boolean> {
	const { glue } = context.core;
	const ids = meshes.filter((mesh) => mesh.live).map((mesh) => mesh.id);
	if (ids.length === 0) return false;
	const picks =
		band === null
			? (id: number) => glue.stageLevelPicks(id)
			: (id: number) => glue.stageBandPicks(id);
	// Bit 0 is the level that the mesh draws now, which the pending stage would replace, or the
	// band that the tree holds now, which the pending band would refine.
	const wanted = band === null ? 1 : 1 << band;
	for (const id of ids) glue.watchStageLevels(id);
	try {
		for (;;) {
			if (!prefab.live) return false;
			let drawn = 0;
			for (const id of ids) {
				if ((picks(id) & wanted) !== 0) return true;
				drawn = Math.max(drawn, glue.stageFrames(id));
			}
			if (drawn >= frames) return false;
			await new Promise((resolve) => setTimeout(resolve, STAGE_POLL_MS));
		}
	} finally {
		for (const id of ids) glue.unwatchStageLevels(id);
	}
}

/**
 * True once a view picks the level, or the band, that the node's meshes draw now, so the stage on
 * hold would replace a level or refine a tree on screen: false only when the model or its meshes
 * have gone. A stage that the warm-up passes without a pick is not gone for good: the loader stops
 * watching it and looks again after a pause, so a camera that starts far away and comes close later
 * still gets what it then needs. A stage of `bytes` bytes that would pass the geometry memory limit
 * waits the same way, as the engine would drop another mesh's finest level to hold it. From the
 * first pick that finds no room until its end, the wait counts in `Geometry.waitingBytes`: the scene
 * draws coarser than it asks, and no mesh lacks a level that would show it.
 *
 * `bytes` is the size of the stage's file, and stands for what the stage takes on the GPU. The
 * model file holds the vertices already, and a stage's file holds plain indices of 2 or 4 bytes
 * where the GPU takes 2. Only a mesh too large for one run of 16-bit indices can take more, for
 * the vertices that its parts repeat.
 *
 * @internal
 */
export async function stageWanted(
	{ core, geometry }: Pick<GltfContext, 'core' | 'geometry'>,
	prefab: Pick<Prefab, 'live'>,
	meshes: readonly MeshGeometry[],
	band: number | null,
	bytes: number,
): Promise<boolean> {
	let waiting = 0;
	const starts = async (frames: number) => {
		if (!(await stagePicked({ core }, prefab, meshes, frames, band))) return false;
		if (core.glue.memoryCost(MEMORY_COST_GEOMETRY_ROOM) > bytes) return true;
		geometry.waitingBytes += bytes - waiting;
		waiting = bytes;
		return false;
	};
	try {
		if (await starts(STAGE_WARMUP_FRAMES)) return true;
		for (;;) {
			if (!prefab.live || !meshes.some((mesh) => mesh.live)) return false;
			await new Promise((resolve) => setTimeout(resolve, STAGE_RETRY_PAUSE_MS));
			if (!prefab.live || !meshes.some((mesh) => mesh.live)) return false;
			if (await starts(STAGE_RETRY_FRAMES)) return true;
		}
	} finally {
		geometry.waitingBytes -= waiting;
	}
}

/**
 * Downloads one node's staged levels, coarsest first, and gives the node's meshes each level as it
 * arrives: the level that the mesh drew becomes a level of the mesh, and the arriving one takes its
 * place, so the objects that already draw the mesh refine without a new object. The first stage
 * always arrives, and each later one waits until the level loaded now has drawn. A level that never
 * draws holds its stage back while it can, and a camera that later asks for it brings it back. A
 * mesh that cannot take another triangle list keeps the level it has, and its stages stop.
 */
async function loadStages(
	context: GltfContext,
	prefab: Prefab,
	node: StagedNode,
	made: MeshGeometry[],
	maxLevels: number,
	address: URL,
	call: string,
): Promise<void> {
	const levels = node.meshes.map((): MeshLevel[] => []);
	const indices = node.indices.slice();
	// Each arriving stage adds the level that the mesh drew until then, so the level's own error
	// is the one that the file or the stage before it gave.
	let drawn = node.error;
	let loaded = 1;
	for (const [index, stage] of node.stages.entries()) {
		if (loaded >= maxLevels) return;
		// The stage after the file's own level always arrives: it is what the file draws until it
		// does. Each finer stage waits for the level loaded now to be picked, and a stage that the
		// camera ignores waits again rather than dropping out of the chain.
		if (index > 0 && !(await stageWanted(context, prefab, node.meshes, null, stage.bytes))) return;
		const blob = await context.download(new URL(stage.url, address), call);
		const bytes = await blob.arrayBuffer();
		if (!prefab.live) return;
		const lists = readStage(bytes, node.meshes.length);
		if (!lists) {
			if (DEV)
				console.warn(
					`${call}() left out a level of ${address}: the file at ${stage.url} does not hold the triangles of ${node.meshes.length} primitives.`,
				);
			return;
		}
		loaded += 1;
		let taken = false;
		for (const [k, mesh] of node.meshes.entries()) {
			const current = indices[k];
			const list = lists[k] as Uint32Array;
			if (current === undefined) continue;
			const level = context.geometry.fromLevel(mesh, current);
			if (!level || !mesh.replaceTriangles(list)) {
				level?.destroy();
				continue;
			}
			made.push(level);
			levels[k]?.unshift({ mesh: level, error: drawn, fade: false, measured: true });
			try {
				mesh.setLevels(levels[k] ?? []);
			} catch (error) {
				if (DEV)
					console.warn(
						`${call}() left out a level of ${address}: ${error instanceof Error ? error.message : String(error)}`,
					);
				return;
			}
			indices[k] = list;
			taken = true;
		}
		// No mesh of the node took the list, so no finer stage would either.
		if (!taken) return;
		drawn = stage.error;
	}
}

/**
 * Downloads one tree's bands, coarsest first, and appends each to the tree that its mesh drew:
 * the patches that arrived draw below the ones before them, so the surface refines in place. The
 * first band always arrives, and each later one waits until a view draws a patch of the band that
 * the tree holds now. A band that never draws holds its stage back while it can, and a camera that
 * later asks for it brings it back. A mesh that cannot take a band keeps the tree it has, and its
 * bands stop.
 */
async function loadBands(
	context: GltfContext,
	prefab: Prefab,
	node: StagedNode,
	primitive: number,
	bands: readonly { url: string; bytes: number }[],
	maxLevels: number,
	address: URL,
	call: string,
): Promise<void> {
	const mesh = node.meshes[primitive];
	if (!mesh?.live) {
		if (DEV)
			console.warn(
				`${call}() left out a tree of ${address}: primitive ${primitive} of its mesh draws no triangles.`,
			);
		return;
	}
	// The file holds the tree's root band, which counts as the first level.
	let loaded = 1;
	for (const [index, band] of bands.entries()) {
		if (loaded >= maxLevels) return;
		// Each finer band waits for a view to draw the band that the tree holds now. A band that
		// the camera ignores waits again rather than dropping out of the chain.
		if (index > 0 && !(await stageWanted(context, prefab, [mesh], index, band.bytes))) return;
		const blob = await context.download(new URL(band.url, address), call);
		const bytes = await blob.arrayBuffer();
		if (!prefab.live || !mesh.live) return;
		const parsed = readStageBand(bytes);
		if (!parsed) {
			if (DEV)
				console.warn(
					`${call}() left out a band of ${address}: the file at ${band.url} does not hold a band of cluster patches.`,
				);
			return;
		}
		if (!appendBandPatches(context.core, mesh.id, parsed, call)) {
			if (DEV)
				console.warn(
					`${call}() left out a band of ${address}: primitive ${primitive} of its mesh cannot take the patches of ${band.url}.`,
				);
			return;
		}
		loaded += 1;
	}
}

/**
 * Warns, in a development build alone, about each extension that a file uses and that neither the
 * loader nor a registered add-on reads: its data does not draw. A package that reads one is named,
 * so a page that imports it draws the file's data.
 */
export function warnUnreadExtensions(data: GltfData, address: URL, call: string): void {
	if (!DEV) return;
	for (const { name, addon } of data.unread ?? [])
		console.warn(
			addon
				? `${call}() loaded ${address}, which uses ${name}, an extension that the engine does not read. Import ${addon}, which reads it.`
				: `${call}() loaded ${address}, which uses ${name}, an extension that the engine does not read, so its data does not draw.`,
		);
}

/** The prefab of a parsed file, once its textures and materials exist. */
async function buildPrefab(
	context: GltfContext,
	data: GltfData,
	textures: readonly (Texture | undefined)[],
	materials: FileMaterials,
	made: Made,
	extensionParts: ReadonlyMap<number, HandlerPart[]>,
	address: URL,
	call: string,
	staged: Map<number, StagedNode>,
): Promise<Prefab> {
	// Only the meshes that nodes draw: joints move copies of some of the file's meshes.
	const meshes: (MeshGeometry[] | undefined)[] = [];
	/**
	 * The meshes of the file's mesh `k`, made the first time a node draws it, with the leaf cards
	 * that the node's extras give, which the asset tool writes alike on every node of a mesh.
	 */
	const meshOf = (k: number, cards?: unknown) => {
		meshes[k] ??= makeMeshes(context, data.meshes[k] as MeshData, made.meshes, address, call, {
			cards: fileCards(cards),
		});
		return meshes[k];
	};
	/**
	 * A level's meshes built over its base's vertices, where the file gives the level the base's
	 * own accessors: the level then costs indices alone. Each base keeps its own copy, since a
	 * level belongs to the mesh whose vertices it draws.
	 */
	const levels = new Map<string, MeshGeometry[]>();
	const levelOf = (baseIndex: number, k: number) => {
		const key = `${baseIndex} ${k}`;
		let lower = levels.get(key);
		if (!lower) {
			lower = makeMeshes(context, data.meshes[k] as MeshData, made.meshes, address, call, {
				base: {
					meshes: meshOf(baseIndex),
					primitives: (data.meshes[baseIndex] as MeshData).primitives,
				},
			});
			levels.set(key, lower);
		}
		return lower;
	};
	const lights = data.lights.map(lightTemplate);
	if (data.lights.some((light) => light.type !== 'directional'))
		context.core.useLighting('local_lights', call);
	/** Each light map that the file's `NEEDLE_lightmaps` registers, or undefined where it failed. */
	const lightMaps = data.lightMaps.map((use) => (use < 0 ? undefined : textures[use]));
	const rig = await makeRig(context, data, address, call);
	if (rig) made.rig = rig;
	const template: TemplateNode[] = [
		{
			name: '',
			parent: -1,
			transform: IDENTITY,
			flags: FLAG_VISIBLE,
			layers: LAYERS_DEFAULT,
			renderOrder: 0,
			levelBias: 1,
			root: true,
		},
	];
	const instancing: InstancingTemplate[] = [];
	/** Each file node's template node, which its children go under, or -1 for a joint. */
	const placed: number[] = [];
	const parents = new Set(data.nodes.map((n) => n.parent));
	/**
	 * Adds a template node, which a copy makes an object of. A node that the file hides draws
	 * nothing until a clip shows it.
	 */
	const node = (
		fields: Partial<TemplateNode> &
			Pick<TemplateNode, 'name' | 'parent' | 'transform'> & { visible?: boolean },
	) => {
		const { visible = true, ...rest } = fields;
		return (
			template.push({
				flags: FLAG_VISIBLE,
				layers: LAYERS_DEFAULT,
				renderOrder: 0,
				levelBias: 1,
				...rest,
				...(visible ? {} : { flags: 0 }),
			}) - 1
		);
	};
	/** The template node that holds each file light, by the light's index. */
	const lightNode: number[] = [];
	for (const [index, n] of data.nodes.entries()) {
		const parent = n.parent < 0 ? 0 : (placed[n.parent] as number);
		const visible = n.visible !== false;
		const mesh = n.mesh < 0 ? undefined : (data.meshes[n.mesh] as MeshData);
		const made = n.mesh < 0 ? [] : meshOf(n.mesh, n.cards);
		const lightMap = nodeLightMap(n.lightMap, lightMaps);
		if (n.levels)
			setFileLevels(
				made,
				n.levels,
				data,
				(k) => levelOf(n.mesh, k),
				materials,
				mesh?.primitives ?? [],
				lightMap,
				fileCards(n.cards),
				context.geometry,
			);
		// A staged mesh draws the level that the file holds, and takes the finer ones as they
		// download. Only a mesh whose primitives all name their triangles can take another list.
		// One chain per mesh, whichever nodes draw it: a mesh that two nodes draw takes each stage
		// once, so the two copies refine together.
		if (
			n.stages &&
			made.length > 0 &&
			!staged.has(n.mesh) &&
			(n.mesh < 0 || data.meshes[n.mesh]?.primitives.every((p) => p.indices !== undefined))
		)
			staged.set(n.mesh, {
				meshes: made,
				indices: made.map((_, k) => data.meshes[n.mesh]?.primitives[k]?.indices),
				error: n.stages.error ?? 0,
				stages: n.stages.levels,
				bands: n.stages.bands ?? [],
			});
		const parts = [
			...(mesh?.primitives ?? []).map((p, k) => ({
				mesh: made[k] as MeshGeometry,
				material: materials.of(p, lightMap),
				...morphOf(mesh as MeshData, p, n),
				// The asset tool marks the primitives that block the view, as `setOccluder` does.
				...(p.occluder && { flags: FLAG_VISIBLE | FLAG_OCCLUDER }),
			})),
			...(extensionParts.get(index) ?? []),
		];
		const light = n.light < 0 ? undefined : lights[n.light];
		if (n.skinned) {
			// Joints move the mesh in the space of the copy's group, where the parser boxed it.
			parts.forEach((part, k) => {
				const rest = mesh?.primitives[k]?.rest;
				node({
					name: n.name,
					parent: 0,
					transform: IDENTITY,
					visible,
					...part,
					skinned: true,
					rest,
				});
			});
			const isObject = (n.joint ?? -1) < 0 && parents.has(index);
			placed.push(isObject ? node({ name: n.name, parent, transform: n.transform, visible }) : -1);
			continue;
		}
		if ((n.joint ?? -1) >= 0 && parts.length === 0 && !light) {
			// A joint is no object, and its children went under the copy's group.
			placed.push(-1);
			continue;
		}
		if (n.instancing) {
			const at = node({ name: n.name, parent, transform: n.transform, visible });
			placed.push(at);
			instancing.push({
				node: at,
				...n.instancing,
				parts: parts.map((part) => ({ ...part, matrix: IDENTITY_PART })),
			});
			if (light)
				lightNode[n.light] = node({
					name: n.name,
					parent: at,
					transform: IDENTITY,
					light,
					visible,
				});
			continue;
		}
		if (parts.length === 1 && !light) {
			const [part] = parts as [(typeof parts)[number]];
			placed.push(node({ name: n.name, parent, transform: n.transform, visible, ...part }));
			continue;
		}
		if (parts.length === 0 && light) {
			const at = node({ name: n.name, parent, transform: n.transform, light, visible });
			lightNode[n.light] = at;
			placed.push(at);
			continue;
		}
		const at = node({ name: n.name, parent, transform: n.transform, visible });
		placed.push(at);
		for (const part of parts)
			node({ name: n.name, parent: at, transform: IDENTITY, visible, ...part });
		if (light)
			lightNode[n.light] = node({ name: n.name, parent: at, transform: IDENTITY, light, visible });
	}
	const properties = propertyAnimation(data, materials, placed, lightNode, rig, data.notes);
	const { parts, bounds } = partsOf(template, data, meshes, instancing);
	if (DEV && data.notes.length > 0)
		console.warn(`${call}() left out parts of ${address}: ${data.notes.join('; ')}.`);
	warnUnreadExtensions(data, address, call);
	if (DEV && data.draco)
		console.warn(
			`${call}() loaded ${address}, whose meshes use Draco compression. Draco's decoder adds about 60 KB to the page's download, and decodes slower than meshopt. Convert the file to meshopt with \`bunx @null3d/cli assets optimize\`.`,
		);
	return new Prefab(
		context.core,
		address.href,
		template,
		parts,
		instancing,
		bounds,
		materials.list(),
		[...new Set(textures)].filter((t): t is Texture => t !== undefined),
		rig,
		{
			meshes: made.meshes,
			materials: materials.all(),
			geometry: context.geometry,
			error: context.scene.checks.error,
			maps: materials.maps,
			values: materials.values(),
		},
		properties,
	);
}

const IDENTITY = new Float32Array([0, 0, 0, 0, 0, 0, 1, 1, 1, 1]);
const IDENTITY_PART = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);

/** True when a primitive of `mesh` has morph targets. */
const hasMorphTargets = (mesh: MeshData | undefined) =>
	mesh?.primitives.some((p) => Boolean(p.morph)) ?? false;

/**
 * The morph weights of a node's primitive as a template node keeps them: the node's default
 * weights, else the mesh's, and the first joint that animates them, or nothing for a primitive
 * without targets.
 */
function morphOf(mesh: MeshData, p: PrimitiveData, n: NodeData): { morph?: MorphTemplate } {
	if (!p.morph) return {};
	return { morph: { weights: n.weights ?? mesh.weights ?? [], joint: n.morphJoint ?? -1 } };
}

/**
 * The model's skeleton and clips in the engine core, which the job workers resample, or none for a
 * model whose skins and clips move no node. Throws E1416 for a clip that the core refuses.
 */
async function makeRig(
	context: GltfContext,
	data: GltfData,
	address: URL,
	call: string,
): Promise<AnimationRig | undefined> {
	const animation = data.animation;
	if (!animation) return undefined;
	const movesProperties = animation.clips.some((clip) => (clip.properties?.length ?? 0) > 0);
	if (animation.joints.length === 0 && !movesProperties) return undefined;
	try {
		// A file that moves only properties still takes a skeleton, which holds its clips: one
		// joint at the origin, which moves no vertex.
		const rig = animation.joints.length > 0 ? animation : { ...animation, joints: [REST_JOINT] };
		return await loadAnimationRig(context.scene, rig);
	} catch (error) {
		throw context.error(
			'E1416',
			`${call}() could not read the animation of ${address}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

/** What one texture use's texture is made from: a decoded image, or a KTX2 file's texels. */
type TextureSource =
	| { image: ImageBitmap; reduced?: ImageBitmap; held?: number }
	| { texels: Ktx2Texels }
	| undefined;

/**
 * Where one texture use's texture comes from: its own source, a texture that another load made
 * of the same file, or an earlier use of this load with the same key.
 */
type UseSource = TextureSource | { shared: Texture } | { same: number };

/** The texels that the KTX2 loader transcodes a file into. */
type Ktx2Texels = Awaited<ReturnType<typeof import('./ktx2')['transcodeKtx2']>>;

/** The options of a model's load that each of its textures takes, beside each use's own. */
type ModelTextureOptions = Pick<
	LoadGltfOptions,
	'progressive' | 'holdBackLevels' | 'anisotropy' | 'priority'
>;

/**
 * The key under which models share the texture of an image file: the address that it downloads
 * from, after the load's address rewrite, and every option that shapes the texture. An
 * anisotropy left out is the default of 1, and a nearest filter samples with none, so both key as
 * 1. The upload priority orders the texture's upload only, so it stays out of the key.
 */
const sharedKey = (url: string, use: TextureUse, load: ModelTextureOptions): string => {
	const anisotropy = use.filter === 'nearest' ? 1 : (load.anisotropy ?? 1);
	return `${use.colorSpace} ${use.uvSet} ${use.wrap[0]} ${use.wrap[1]} ${use.filter} ${use.mipmaps} ${anisotropy} ${url} ${load.progressive ? `first-map ${load.holdBackLevels ?? 1}` : ''}`;
};

/**
 * One texture for each texture use: from a bitmap the worker decoded, an image file, or KTX2 data.
 * Every use decodes at once, and the textures are made in the order the file lists them once all
 * have decoded, so their order never follows the order in which the images finish decoding: a
 * texture's id, and so the order of the draws that use it, is the same on every run. Each use
 * counts its decode as it lands, and each made texture counts for upload.
 *
 * Models that name one image file with the same options share one texture through the engine's
 * texture share: the first load to claim it makes it, and a later load waits for that texture.
 * Each load holds it once, and the model's destroy gives the hold back. An image that a file
 * holds, as a data address or in a buffer, is the file's own. When a load fails, it closes the
 * images, gives back the textures it made or took, and throws the first failure. Exported for
 * its tests.
 */
export async function makeTextures(
	context: GltfContext,
	data: GltfData,
	bitmaps: (ImageBitmap | undefined)[],
	address: URL,
	call: string,
	load: ModelTextureOptions = {},
): Promise<(Texture | undefined)[]> {
	const files = new Map<string, Promise<Blob>>();
	/** A decoded image, with the smaller copy that its first map uploads when the load is progressive. */
	const imageSource = async (use: TextureUse, image: ImageBitmap): Promise<TextureSource> => {
		const reduced =
			load.progressive && use.mipmaps && context.reduceImage
				? await context.reduceImage(image, load.holdBackLevels ?? 1)
				: undefined;
		return reduced ? { image, ...reduced } : { image };
	};
	/** The decoded image or the transcoded texels of one use. */
	const sourceOf = async (use: TextureUse, bitmap?: ImageBitmap): Promise<TextureSource> => {
		if (bitmap) return imageSource(use, bitmap);
		const image = data.images[use.image];
		let bytes = image?.bytes;
		let source = address;
		if (!bytes && image?.url) {
			source = new URL(image.url);
			let file = files.get(image.url);
			if (!file) {
				file = context.download(source, call);
				files.set(image.url, file);
			}
			const blob = await file;
			const head = new Uint8Array(await blob.slice(0, KTX2_IDENTIFIER.length).arrayBuffer());
			if (!isKtx2(head))
				return imageSource(use, await context.decode(blob, source, use.colorSpace, call));
			bytes = new Uint8Array(await blob.arrayBuffer());
		}
		if (!bytes) return undefined;
		return { texels: await ktx2Texels(context, bytes.slice().buffer, source, use, call) };
	};
	const share = context.textures.share;
	// Each use of an image file claims its texture from the share once, before any use waits, so
	// a load waits only on loads that claimed before it. A use whose key an earlier use of this
	// load holds takes that use's texture.
	const keys: (string | undefined)[] = [];
	const claims: (SharedTextureClaim | undefined)[] = [];
	const repeats: (number | undefined)[] = [];
	/** The uses that make their own texture of a key whose maker failed, and share it after. */
	const adopts = new Set<number>();
	const firstUses = new Map<string, number>();
	/** The address that a use's image file downloads from, or undefined when it is not shared. */
	const sharedUrl = (use: TextureUse, k: number): string | undefined => {
		const url = bitmaps[k] ? undefined : data.images[use.image]?.url;
		if (url === undefined) return undefined;
		try {
			return context.rewrite(new URL(url), call).href;
		} catch {
			// The download refuses the address too, and its failure fails the load.
			return undefined;
		}
	};
	const firstView = context.textureLoad?.group === 0;
	for (const [k, use] of data.textures.entries()) {
		const url = sharedUrl(use, k);
		const key = url === undefined ? undefined : sharedKey(url, use, load);
		const first = key === undefined ? undefined : firstUses.get(key);
		keys.push(key);
		repeats.push(first);
		const claim = key === undefined || first !== undefined ? undefined : share.claim(key);
		claims.push(claim);
		if (key !== undefined && first === undefined) firstUses.set(key, k);
		// A first view's load that waits for a texture that another load makes asks for its file
		// at the first view's priority, since that load may be a later group's that waits its turn.
		if (claim?.made && firstView && url !== undefined) context.hurry?.(new URL(url));
	}
	/** Where one use's texture comes from. */
	const useSource = async (use: TextureUse, k: number): Promise<UseSource> => {
		const repeat = repeats[k];
		if (repeat !== undefined) return { same: repeat };
		const made = claims[k]?.made;
		if (made) {
			const shared = await made;
			if (shared?.live) return { shared };
			// The load that was to make it failed, or a destroy freed it: this load makes its own.
			claims[k] = undefined;
			adopts.add(k);
		}
		return sourceOf(use, bitmaps[k]);
	};
	const progress = context.textureLoad;
	/** The stable label of a use: its image file's address, or the image's place in the model. */
	const labelOf = (use: TextureUse): string => {
		const image = data.images[use.image];
		return image?.url ? new URL(image.url, address).href : `<gltf> image ${use.image}`;
	};
	const uses = data.textures.length;
	const labels = data.textures.map((use) => labelOf(use));
	for (let k = 0; k < uses; k++) progress?.expect(labels[k]!);
	/** The texture of one use, from its decoded image or its transcoded texels. */
	const make = (
		use: TextureUse,
		source: { image: ImageBitmap; reduced?: ImageBitmap; held?: number } | { texels: Ktx2Texels },
	) => {
		const options = { ...textureOptions(use, load), group: progress?.groupName };
		if ('image' in source) {
			const image = { ...options, mipmaps: use.mipmaps };
			return source.reduced !== undefined && source.held !== undefined
				? context.textures.fromImageProgressive(
						source.image,
						source.reduced,
						source.held,
						image,
						0,
						call,
					)
				: context.textures.fromImage(source.image, image, 0, call);
		}
		return context.textures.fromTexels(source.texels, options, call);
	};
	/** The textures that this load made before its other uses settled, for loads that wait. */
	const early = new Map<number, Texture | { failed: unknown }>();
	/**
	 * Settles the claim of a use whose source is ready. A use without a texture gives the waiting
	 * loads nothing at once, so they make their own. A use with one makes it as soon as another
	 * load waits for it, so that load does not wait for this load's other files. Otherwise the
	 * texture comes in the file's order, with the rest.
	 */
	const publish = (use: TextureUse, k: number, source: UseSource | undefined) => {
		const claim = claims[k];
		const key = keys[k];
		if (!claim?.give || key === undefined) return;
		if (!source || 'same' in source || 'shared' in source) {
			claim.give(undefined);
			claims[k] = undefined;
			return;
		}
		share.whenWaited(key, () => {
			if (claims[k] !== claim) return;
			claims[k] = undefined;
			try {
				const texture = make(use, source);
				early.set(k, texture);
				claim.give(texture);
			} catch (error) {
				early.set(k, { failed: error });
				claim.give(undefined);
			}
		});
	};
	const sources = await Promise.allSettled(
		data.textures.map((use, k) => {
			const label = labels[k]!;
			return useSource(use, k).then(
				(source) => {
					if (source === undefined) progress?.failedTexture(label);
					else progress?.decodeFinished(label);
					publish(use, k, source);
					return source;
				},
				(reason) => {
					progress?.failedTexture(label);
					publish(use, k, undefined);
					throw reason;
				},
			);
		}),
	);
	/** The textures that this load made early, which a failed load gives back with the rest. */
	const madeEarly = () =>
		[...early.values()].filter((made): made is Texture => !('failed' in made));
	/**
	 * Closes the decoded images of the uses from `first` on that no texture took, and the bitmaps
	 * of those that failed.
	 */
	const closeFrom = (first: number) => {
		for (let k = first; k < sources.length; k++) {
			const result = sources[k] as PromiseSettledResult<UseSource>;
			if (result.status === 'rejected') bitmaps[k]?.close();
			else if (result.value && 'image' in result.value) {
				const made = early.get(k);
				if (!made || 'failed' in made) {
					result.value.image.close();
					result.value.reduced?.close();
				}
			}
		}
	};
	/**
	 * Gives back what a failed load holds: each texture it made or took from the share, once, and
	 * each claim that it was still to make, so the loads that wait for it make their own.
	 */
	const giveBack = (made: (Texture | undefined)[]) => {
		const held = new Set(made);
		for (const [k, result] of sources.entries()) {
			claims[k]?.give?.(undefined);
			claims[k] = undefined;
			if (result.status === 'fulfilled' && result.value && 'shared' in result.value)
				held.add(result.value.shared);
		}
		for (const texture of held) if (texture) share.release(texture);
	};
	const failed = sources.find((r): r is PromiseRejectedResult => r.status === 'rejected');
	if (failed) {
		closeFrom(0);
		giveBack(madeEarly());
		throw failed.reason;
	}
	const textures: (Texture | undefined)[] = [];
	try {
		for (const [k, use] of data.textures.entries()) {
			const source = (sources[k] as PromiseFulfilledResult<UseSource>).value;
			if (source && ('same' in source || 'shared' in source)) {
				const held = 'same' in source ? textures[source.same] : source.shared;
				textures.push(held);
				// A texture that another load made joins this load's group when that comes first.
				if (held && 'same' in source) progress?.trackUpload(held, labels[k]!);
				else if (held) progress?.trackShared(held, labels[k]!);
				continue;
			}
			const before = early.get(k);
			if (before && 'failed' in before) throw before.failed;
			const texture = before ?? (source === undefined ? undefined : make(use, source));
			textures.push(texture);
			claims[k]?.give?.(texture);
			claims[k] = undefined;
			const key = keys[k];
			if (texture && key !== undefined && adopts.has(k)) share.adopt(key, texture);
			if (texture) progress?.trackUpload(texture, labels[k]!);
			// The texture memory budget may drop the levels of a texture whose file the engine can
			// read again: an image file, or an image inside a buffer of a file.
			const image = data.images[use.image];
			const file: FileSource | undefined = image?.url
				? { url: new URL(image.url) }
				: image?.source && { ...image.source, url: new URL(image.source.url) };
			if (texture && file) context.reloadsFrom(texture, file, use.colorSpace, call);
		}
	} catch (error) {
		giveBack([...textures, ...madeEarly()]);
		closeFrom(textures.length);
		throw error;
	}
	return textures;
}

/** The KTX2 loader's module, which a page downloads with its first KTX2 texture. */
const ktx2Code = importOnce(() => import('./ktx2'));

/** The texels of KTX2 data, through the KTX2 loader, which this imports the first time. */
async function ktx2Texels(
	context: GltfContext,
	file: ArrayBuffer,
	address: URL,
	use: TextureUse,
	call: string,
): Promise<Ktx2Texels> {
	let ktx2: typeof import('./ktx2');
	try {
		ktx2 = await ktx2Code();
	} catch (error) {
		throw context.error(
			'E1406',
			`the KTX2 loader did not download for ${call}() of ${address}: ${error instanceof Error ? error.message : String(error)}.`,
		);
	}
	return ktx2.transcodeKtx2(
		context.textures,
		file,
		address,
		textureOptions(use),
		call,
		(code, message) => context.error(code, message),
	);
}

/**
 * A texture use's options for its texture under its load's options, apart from its mipmaps, which
 * an image takes.
 */
function textureOptions(use: TextureUse, load: ModelTextureOptions = {}) {
	return {
		colorSpace: use.colorSpace,
		wrap: use.wrap,
		filter: use.filter,
		uvSet: use.uvSet,
		anisotropy: load.anisotropy,
		progressive: load.progressive,
		holdBackLevels: load.holdBackLevels,
		priority: load.priority,
	} as const;
}

const KTX2_IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

function isKtx2(bytes: Uint8Array): boolean {
	return KTX2_IDENTIFIER.every((byte, k) => bytes[k] === byte);
}

/** The joint of a model whose clips move only properties: it rests at the origin. */
const REST_JOINT: RigJoint = {
	name: '',
	parent: -1,
	translation: [0, 0, 0],
	rotation: [0, 0, 0, 1],
	scale: [1, 1, 1],
	inverseBind: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]),
};

/**
 * The engine's meshes of a glTF mesh, one for each primitive, with the stored tree and the blocker
 * that the asset tool gave each primitive. Each mesh also goes into `out` as it is made. A level
 * whose primitive shares its base primitive's vertex accessors draws the base mesh's vertices from
 * its own indices, so it costs the GPU indices alone; any other level copies its arrays.
 */
function makeMeshes(
	context: GltfContext,
	mesh: MeshData,
	out: MeshGeometry[],
	address: URL,
	call: string,
	{
		base,
		cards,
	}: {
		base?: { meshes: readonly MeshGeometry[]; primitives: readonly PrimitiveData[] };
		cards?: FileCards;
	} = {},
): MeshGeometry[] {
	return mesh.primitives.map((p, k) => {
		const own = base?.primitives[k];
		// A level that names its base's own triangles draws the base itself, as the other lists of
		// a mesh of leaf cards do in each of its levels.
		if (
			base?.meshes[k] &&
			p.accessors?.indices !== undefined &&
			p.accessors.indices === own?.accessors?.indices &&
			sharesVertices(p, own)
		)
			return base.meshes[k] as MeshGeometry;
		const arrays: MeshArrays = {
			positions: p.positions,
			normals: p.normals,
			uvs: p.uvs,
			uvs1: p.uvs1,
			colors: p.colors,
			tangents: p.tangents,
			joints: p.joints,
			weights: p.weights,
			indices: p.indices,
			computeNormals: !p.normals,
			// A file's levels come from the file, which the asset tool plans.
			levels: false,
			...(p.morph && {
				morphTargets: {
					...p.morph,
					...(mesh.targetNames?.length ? { names: mesh.targetNames } : {}),
				},
			}),
		};
		let made: MeshGeometry | undefined;
		try {
			if (base?.meshes[k] !== undefined && sharesVertices(p, own))
				made = context.geometry.fromLevel(base.meshes[k] as MeshGeometry, p.indices ?? []);
			// A list of leaf cards keeps its record in its vertex record, and thins its cards.
			else if (cards && p.cards)
				made = context.geometry.fromCardArrays({ ...arrays, targets: p.cards }, cards);
			made ??= context.geometry.fromArrays(arrays);
		} catch (error) {
			// A mesh too large for engine memory keeps its own code, which says how to make room.
			if ((error as { code?: unknown }).code === 'E1109') throw error;
			throw context.error(
				'E1416',
				`${call}() could not read ${address}: primitive ${k} of mesh "${mesh.name}" makes no mesh: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		out.push(made);
		if (p.bvh && !storeTree(context.core, made.id, p.bvh, call) && DEV)
			console.warn(
				`${call}() found a stored tree in ${address} that does not fit primitive ${k} of mesh "${mesh.name}", so raycasts build their own. Optimize the file again.`,
			);
		if (typeof p.occluder === 'object') storeBlocker(context.core, made.id, p.occluder, call);
		made.fromFileWith(p.pieces, call);
		// A tree from an older asset tool would leave holes in the picture, so its mesh draws whole.
		if (
			p.patches &&
			(!p.patches.current || storePatches(context.core, made.id, p.patches, call) !== 1) &&
			DEV
		)
			console.warn(
				`${call}() found a tree of patches in ${address} that does not fit primitive ${k} of mesh "${mesh.name}", so the mesh draws whole. Optimize the file again.`,
			);
		return made;
	});
}

/**
 * Gives a mesh the tree over its triangles that the file stores. Returns false when the tree does
 * not fit the mesh, which then gets a tree of its own on the first raycast.
 */
function storeTree(core: CoreMemory, mesh: number, bytes: Uint8Array, call: string): boolean {
	const words = Math.ceil(bytes.byteLength / 4);
	const at = core.checkGrowth(core.glue.meshArrays(words), call);
	core.view(Uint8Array, at, bytes.byteLength).set(bytes);
	return core.glue.setMeshBvh(mesh, bytes.byteLength) === 1;
}

/** Gives a mesh the blocker that the file stores, which objects with the mesh draw in its place. */
function storeBlocker(core: CoreMemory, mesh: number, blocker: BlockerData, call: string): void {
	const { positions, indices } = blocker;
	const at = core.checkGrowth(core.glue.meshArrays(positions.length + indices.length), call);
	core.f32(at, positions.length).set(positions);
	core.u32(at + positions.byteLength, indices.length).set(indices);
	core.glue.setMeshBlocker(mesh, positions.length / 3, indices.length);
}

/**
 * Gives a mesh the tree of cluster patches that the file stores: the patches' spheres and records,
 * then their indices, at the address that the staging words give. Returns 1 when the mesh takes
 * the tree, and 0 or the code of the rule that refused it otherwise (see `setMeshPatches`).
 */
function storePatches(core: CoreMemory, mesh: number, patches: PatchesData, call: string): number {
	const { bounds, words, indices, root } = patches;
	const records = words.length / 4;
	const at = core.checkGrowth(core.glue.meshArrays(records * 8 + indices.length), call);
	// Eight words a patch: its sphere's four floats, then its record's four integers.
	const staging = core.u32(at, records * 8);
	const floats = new Float32Array(staging.buffer, staging.byteOffset, records * 8);
	for (let k = 0; k < records; k++) {
		floats.set(bounds.subarray(k * 4, k * 4 + 4), k * 8);
		staging.set(words.subarray(k * 4, k * 4 + 4), k * 8 + 4);
	}
	core.u32(at + records * 32, indices.length).set(indices);
	return core.glue.setMeshPatches(mesh, records, indices.length, root);
}

/**
 * Appends one band to the tree of cluster patches of a mesh: its patches' spheres and records, then
 * their indices, at the address that the staging words give. Returns true when the mesh took the
 * band, and false when it has no tree or the band does not fit it, which leaves the tree as it is.
 */
function appendBandPatches(core: CoreMemory, mesh: number, band: StageBand, call: string): boolean {
	const { bounds, records, indices } = band;
	const patches = records.length / 4;
	const at = core.checkGrowth(core.glue.meshArrays(patches * 8 + indices.length), call);
	// Eight words a patch: its sphere's four floats, then its record's four integers.
	const staging = core.u32(at, patches * 8);
	const floats = new Float32Array(staging.buffer, staging.byteOffset, patches * 8);
	for (let k = 0; k < patches; k++) {
		floats.set(bounds.subarray(k * 4, k * 4 + 4), k * 8);
		staging.set(records.subarray(k * 4, k * 4 + 4), k * 8 + 4);
	}
	core.u32(at + patches * 32, indices.length).set(indices);
	return core.glue.appendMeshPatches(mesh, patches, indices.length) === 1;
}

/**
 * The light map that a node's Needle `MeshRenderer` names, with the texture that the file's
 * `NEEDLE_lightmaps` registers at its index and the scale and offset of its coordinates. `key`
 * names the assignment, so that nodes which place the same map alike share a material.
 */
interface NodeLightMap {
	texture: Texture;
	scale: readonly [number, number];
	offset: readonly [number, number];
	key: string;
}

/**
 * The material options of a node's light map: its texture, the scale and offset that place the
 * bake on the mesh, and Needle's RGBM decode. Needle's offset counts rows from the top, so the
 * shared placement flips the vertical one.
 */
function lightMapOptions(lightMap: NodeLightMap | undefined): StandardOptions {
	if (!lightMap) return {};
	const { repeat, offset } = needlePlacement(lightMap);
	return {
		lightMap: lightMap.texture,
		lightMapRepeat: repeat,
		lightMapOffset: offset,
		lightMapDecode: 'rgbm',
	};
}

/** The light map of a node, or undefined when the node has none or its texture did not load. */
function nodeLightMap(
	held: NodeData['lightMap'],
	maps: readonly (Texture | undefined)[],
): NodeLightMap | undefined {
	if (!held) return undefined;
	const texture = maps[held.index];
	if (!texture) return undefined;
	return {
		texture,
		scale: held.scale,
		offset: held.offset,
		key: `${held.index} ${held.scale.join(',')} ${held.offset.join(',')}`,
	};
}

/** The key of one way that primitives draw the file's material `k`. */
function variantKey(
	k: number,
	vertexColors: boolean,
	flat: boolean,
	tangents: boolean,
	lightMap?: NodeLightMap,
): string {
	return `${k} ${vertexColors} ${flat} ${tangents}${lightMap ? ` ${lightMap.key}` : ''}`;
}

/**
 * True when a material draws otherwise on a primitive without tangents: it has a normal map or a
 * coat normal map.
 */
function turnsNormals(m: MaterialData | undefined): boolean {
	return m?.maps.normalMap !== undefined || m?.maps.clearcoatNormalMap !== undefined;
}

/**
 * The engine's materials of a file: one for each way that its primitives draw each of its
 * materials, as three.js's GLTFLoader makes them, each made when a primitive first draws it. A
 * primitive with vertex colors turns them on, one without normals shades flat, and one without
 * tangents turns its normal map's green channel over, as three.js does where it finds tangents from
 * screen derivatives. A material with neither a normal map nor a coat normal map draws the same
 * either way, so it takes no copy for primitives without tangents.
 */
export class FileMaterials {
	private readonly made = new Map<string, Material>();
	/** The textures of each material made so far, by the standard material's options. */
	readonly maps = new Map<Material, PrefabMaps>();
	/** Each of the file's materials as the loader reads it, made at its first use. */
	private readonly read: (FileMaterialValues | undefined)[] = [];
	/** The materials that the extension handlers made, which the model frees too. */
	private readonly extra: Material[] = [];

	constructor(
		private readonly context: GltfContext,
		private readonly data: GltfData,
		private readonly textures: readonly (Texture | undefined)[],
	) {}

	/**
	 * One material for each of the file's materials, in its order: the plain one where a primitive
	 * draws the material without vertex colors, flat shading, a light map or a turned-over normal
	 * map, or else the first other one that a primitive drew, with that kind's change.
	 */
	list(): Material[] {
		return this.data.materials.map(
			(_, k) =>
				this.made.get(variantKey(k, false, false, true)) ?? (this.variants(k)[0] as Material),
		);
	}

	/**
	 * Every material that draws the file's material `k`, one for each way that a primitive draws
	 * it, or none when the file has no such material. A material that no primitive draws gets its
	 * plain one here, so a property animation, which writes them all, and the model's list both
	 * reach it.
	 */
	variants(k: number): Material[] {
		const out: Material[] = [];
		for (const [key, material] of this.made) if (key.startsWith(`${k} `)) out.push(material);
		if (out.length === 0 && this.data.materials[k]) out.push(this.variant(k, false, false, true));
		return out;
	}

	/**
	 * Each of the file's materials, in its order, as the loader reads it, with every material that
	 * draws it. Call it once the model's primitives have their materials.
	 */
	values(): PrefabMaterialValues[] {
		return this.data.materials.map((_, k) => {
			const read = this.valuesOf(k);
			// The loader makes each of the file's materials with the kind that its entry names.
			const materials = this.variants(k);
			return read.unlit
				? { ...read, unlit: true, materials: materials as Material<UnlitValues>[] }
				: { ...read, unlit: false, materials: materials as Material<StandardValues>[] };
		});
	}

	/** Every material made so far: the file's, the other ways that primitives draw them, and the
	 * handlers' materials. */
	all(): Material[] {
		return [...this.made.values(), ...this.extra];
	}

	/** Takes a material that an extension handler made, so the model frees it once. */
	own(material: Material): void {
		if (this.extra.includes(material) || [...this.made.values()].includes(material)) return;
		this.extra.push(material);
	}

	/** Destroys every material made so far, for a load that fails. */
	destroy(): void {
		for (const material of new Set([...this.made.values(), ...this.extra])) material.destroy();
		this.made.clear();
		this.extra.length = 0;
	}

	/** The material that draws a primitive, with the light map that the primitive's node names. */
	of(p: PrimitiveData, lightMap?: NodeLightMap): Material {
		return this.variant(
			p.material,
			p.colors !== undefined,
			!p.normals,
			p.tangents !== undefined,
			lightMap,
		);
	}

	/**
	 * The material that the file gives a primitive which an extension handler reads, or undefined
	 * when it gives none. The handler may draw with it or with a material of its own.
	 */
	ofExtension(material: number): Material | undefined {
		return material < 0 ? undefined : this.variant(material, false, false, true);
	}

	private variant(
		k: number,
		vertexColors: boolean,
		flat: boolean,
		tangents: boolean,
		lightMap?: NodeLightMap,
	): Material {
		const m = this.data.materials[k];
		// Without tangents, only a normal map or a coat normal map draws otherwise, so a material
		// without either shares.
		const withTangents = tangents || !turnsNormals(m);
		const key = variantKey(k, vertexColors, flat, withTangents, lightMap);
		let material = this.made.get(key);
		if (!material) {
			material = this.create(k, vertexColors, flat, withTangents, lightMap);
			this.made.set(key, material);
			this.maps.set(material, this.read[k]?.maps ?? {});
		}
		return material;
	}

	/** The file's material `k` as the loader reads it, made once. */
	private valuesOf(k: number): FileMaterialValues {
		let read = this.read[k];
		if (read === undefined) {
			const m = this.data.materials[k];
			read = m
				? { name: m.name, unlit: m.unlit, ...fileMaterial(m, this.textures) }
				: { name: '', unlit: false, values: { metalness: 1, roughness: 1 }, maps: {} };
			this.read[k] = read;
		}
		return read;
	}

	/**
	 * Makes the file's material `k` for a primitive: with vertex colors, shaded flat, with the
	 * normal map's green turned over where the primitive has no tangents, and with its node's light
	 * map.
	 */
	private create(
		k: number,
		vertexColors: boolean,
		flatShading: boolean,
		tangents: boolean,
		lightMap?: NodeLightMap,
	): Material {
		const { materials } = this.context;
		const { name, unlit, values, maps } = this.valuesOf(k);
		return unlit
			? materials.unlit({ ...values, vertexColors, map: maps.map, name })
			: this.standard({ ...values, name }, maps, vertexColors, flatShading, tangents, lightMap);
	}

	/** The file's standard material, with the options that `create` takes. */
	private standard(
		values: FileMaterialValues['values'],
		maps: FileMaterialValues['maps'],
		vertexColors: boolean,
		flatShading: boolean,
		tangents: boolean,
		lightMap: NodeLightMap | undefined,
	): Material {
		const { materials } = this.context;
		const options: StandardOptions = {
			...values,
			...maps,
			vertexColors,
			flatShading,
			...lightMapOptions(lightMap),
		};
		// A primitive without tangents turns the normal maps' green over, as three.js does.
		const { normalScale, clearcoatNormalScale } = values;
		if (!tangents && normalScale) options.normalScale = [normalScale[0], -normalScale[1]];
		if (!tangents && clearcoatNormalScale)
			options.clearcoatNormalScale = [clearcoatNormalScale[0], -clearcoatNormalScale[1]];
		return materials.standard(options);
	}
}

/** A file's material as the loader reads it, before it knows the materials that draw it. */
interface FileMaterialValues extends PrefabFileMaterial {
	readonly unlit: boolean;
}

/**
 * The options and the textures that make a file's material, as `materials.standard` takes them, or
 * `materials.unlit` for an unlit one: every part that does not depend on the primitive that draws
 * it. A layer's maps come only with the layers.
 */
function fileMaterial(
	m: MaterialData,
	textures: readonly (Texture | undefined)[],
): Omit<PrefabFileMaterial, 'name'> {
	const map = (k: number | undefined) => (k === undefined ? undefined : textures[k]);
	const values: StandardBaseOptions = {
		color: m.color,
		opacity: m.opacity,
		alphaMode: m.alphaMode,
		alphaCutoff: Math.min(m.alphaCutoff, 1),
		doubleSided: m.doubleSided,
		mapUvTransforms: m.uvTransforms,
		// three.js's GLTFLoader writes no depth for blended materials.
		depthWrite: m.alphaMode !== 'blend',
	};
	if (m.unlit) return { values, maps: { map: map(m.maps.map) } };
	Object.assign(values, {
		metalness: m.metalness,
		roughness: m.roughness,
		emissive: m.emissive,
		emissiveIntensity: m.emissiveIntensity,
		normalScale: [m.normalScale, m.normalScale],
		aoMapIntensity: m.aoMapIntensity,
		ior: m.ior,
		specularIntensity: m.specularIntensity,
		specularColor: m.specularColor,
	} satisfies StandardBaseOptions);
	const volume = m.transmission ?? m.diffuseTransmission;
	if (volume) {
		values.thickness = volume.thickness;
		values.attenuationColor = volume.attenuationColor;
		values.attenuationDistance = volume.attenuationDistance;
	}
	if (m.transmission) values.transmission = m.transmission.factor;
	if (m.dispersion > 0) values.dispersion = m.dispersion;
	if (m.diffuseTransmission) {
		values.diffuseTransmission = m.diffuseTransmission.factor;
		values.diffuseTransmissionColor = m.diffuseTransmission.color;
	}
	if (m.scatter) {
		values.subsurfaceRadius = m.scatter.radius;
		values.subsurfaceColor = m.scatter.color;
	}
	const maps: PrefabMaps = {
		map: map(m.maps.map),
		metalnessRoughnessMap: map(m.maps.metalnessRoughnessMap),
		normalMap: map(m.maps.normalMap),
		aoMap: map(m.maps.aoMap),
		emissiveMap: map(m.maps.emissiveMap),
		specularIntensityMap: map(m.maps.specularIntensityMap),
		specularColorMap: map(m.maps.specularColorMap),
		diffuseTransmissionMap: map(m.maps.diffuseTransmissionMap),
		diffuseTransmissionColorMap: map(m.maps.diffuseTransmissionColorMap),
		transmissionMap: map(m.maps.transmissionMap),
		thicknessMap: map(m.maps.thicknessMap),
	};
	const layers = m.layers;
	if (!layers) return { values, maps };
	const scale = layers.clearcoatNormalScale;
	values.clearcoat = layers.clearcoat;
	values.clearcoatRoughness = layers.clearcoatRoughness;
	values.clearcoatNormalScale = [scale, scale];
	values.sheenColor = layers.sheenColor;
	values.sheenRoughness = layers.sheenRoughness;
	// A material pays nothing for an extension that its file does not give.
	if (layers.iridescence !== undefined) values.iridescence = layers.iridescence;
	if (layers.iridescenceIor !== undefined) values.iridescenceIor = layers.iridescenceIor;
	if (layers.iridescenceThicknessRange !== undefined)
		values.iridescenceThicknessRange = layers.iridescenceThicknessRange;
	if (layers.anisotropy !== undefined) values.anisotropy = layers.anisotropy;
	if (layers.anisotropyRotation !== undefined)
		values.anisotropyRotation = layers.anisotropyRotation;
	return {
		values,
		maps: {
			...maps,
			clearcoatMap: map(m.maps.clearcoatMap),
			clearcoatRoughnessMap: map(m.maps.clearcoatRoughnessMap),
			clearcoatNormalMap: map(m.maps.clearcoatNormalMap),
			sheenColorMap: map(m.maps.sheenColorMap),
			sheenRoughnessMap: map(m.maps.sheenRoughnessMap),
			iridescenceMap: map(m.maps.iridescenceMap),
			iridescenceThicknessMap: map(m.maps.iridescenceThicknessMap),
			anisotropyMap: map(m.maps.anisotropyMap),
		},
	};
}

/** The properties of a light that a track may move, by the name that a pointer gives them. */
const LIGHT_PROPERTIES: ReadonlyMap<string, number> = new Map([
	['intensity', PROPERTY_LIGHT_INTENSITY],
	['color', PROPERTY_LIGHT_COLOR],
	['range', PROPERTY_LIGHT_RANGE],
	['angle', PROPERTY_LIGHT_ANGLE],
]);

/**
 * The slot of each map whose transform a `KHR_animation_pointer` moves, by the map's key. These are
 * the maps that three.js's animation-pointer plugin moves: a base color map and an emissive map.
 */
const POINTER_MAP_SLOTS: ReadonlyMap<string, number> = new Map<string, number>([
	['map', MAP_SLOT_BASE_COLOR],
	['emissiveMap', MAP_SLOT_EMISSIVE],
]);

/**
 * The properties that a model's clips move, as the prefab's copies play them: one binding for each
 * property, with the value that the file gave it, and the tracks of each clip by its id in the
 * core. Returns undefined when no clip moves a property, and notes the tracks that name a target
 * the copy does not have. Each map keeps a transform of its own, so a clip that moves two maps of
 * one material plays both.
 *
 * @internal
 */
export function propertyAnimation(
	data: GltfData,
	materials: FileMaterials,
	placed: readonly number[],
	lightNode: readonly number[],
	rig: AnimationRig | undefined,
	notes: string[],
): PropertyAnimationData | undefined {
	if (!rig || !data.animation) return undefined;
	const bindings: PropertyBinding[] = [];
	const targets: (Material[] | { node: number })[] = [];
	const keys: string[] = [];
	const known = new Map<string, number>();
	const clips: (PropertyTrack[] | undefined)[] = [];
	let found = false;
	for (const clip of data.animation.clips) {
		const id = rig.clips.get(clip.name);
		if (id === undefined) continue;
		const tracks: PropertyTrack[] = [];
		// A clip that moves one property twice plays the first track and notes the other, rather
		// than mixing the two into one value.
		const played = new Set<number>();
		for (const track of clip.properties ?? []) {
			const { target, components } = track;
			const moved = target.kind === 'material' ? target.map : undefined;
			const key = `${target.kind} ${target.index} ${target.value} ${moved ?? ''}`;
			let binding = known.get(key);
			if (binding === undefined) {
				const base = propertyBase(target, data);
				const where = propertyTarget(target, materials, placed, lightNode);
				if (!base || !where) {
					notes.push(
						`the clip "${clip.name}" moves ${target.kind} ${target.index}'s ${target.value}, which this copy does not have`,
					);
					continue;
				}
				binding = bindings.length;
				const what =
					target.kind === 'material'
						? PROPERTY_MATERIAL
						: target.kind === 'node'
							? PROPERTY_VISIBLE
							: (LIGHT_PROPERTIES.get(target.value) ?? PROPERTY_LIGHT_INTENSITY);
				bindings.push({
					what,
					name: target.kind === 'material' ? target.value : '',
					components,
					base,
					slot: moved === undefined ? undefined : POINTER_MAP_SLOTS.get(moved),
				});
				targets.push(where);
				// The key names the property as a file's pointer does, such as "materials/0/color".
				const name = target.kind === 'material' ? (target.key ?? target.value) : target.value;
				keys.push(`${target.kind}s/${target.index}/${name}`);
				known.set(key, binding);
			}
			if (played.has(binding)) {
				notes.push(
					`the clip "${clip.name}" moves ${target.kind} ${target.index}'s ${target.value} twice, so it plays the first track`,
				);
				continue;
			}
			played.add(binding);
			tracks.push({
				binding,
				interpolation: track.interpolation ?? 'linear',
				times: track.times as Float32Array,
				values: track.values as Float32Array,
			});
		}
		if (tracks.length === 0) continue;
		found = true;
		clips[id - 1] = tracks;
	}
	return found ? { bindings, targets, clips, keys } : undefined;
}

/** Where a property binding's target lies in a copy: the materials that draw it, or its node. */
function propertyTarget(
	target: RigPropertyTarget,
	materials: FileMaterials,
	placed: readonly number[],
	lightNode: readonly number[],
): Material[] | { node: number } | undefined {
	if (target.kind === 'material') {
		const variants = materials.variants(target.index);
		return variants.length > 0 ? variants : undefined;
	}
	const node = target.kind === 'light' ? lightNode[target.index] : placed[target.index];
	return node === undefined || node < 0 ? undefined : { node };
}

/**
 * The value that the file gave a property, which a clip at less than full weight mixes with: the
 * value that the engine made the material, the light or the node with.
 */
function propertyBase(target: RigPropertyTarget, data: GltfData): Float32Array | undefined {
	if (target.kind === 'material') {
		const m = data.materials[target.index];
		if (!m) return undefined;
		const layers = m.layers;
		const one = (value: number | undefined) => new Float32Array([value ?? 0]);
		switch (target.value) {
			case 'color':
				return Float32Array.from(m.color);
			case 'opacity':
				return one(m.opacity);
			case 'metalness':
				return one(m.metalness);
			case 'roughness':
				return one(m.roughness);
			case 'emissive':
				return Float32Array.from(m.emissive);
			case 'emissiveIntensity':
				return one(m.emissiveIntensity);
			case 'alphaCutoff':
				// The loader clamps the cutoff, so the material holds the clamped value.
				return one(Math.min(m.alphaCutoff, 1));
			case 'aoMapIntensity':
				return one(m.aoMapIntensity);
			case 'specularIntensity':
				return one(m.specularIntensity);
			case 'specularColor':
				return Float32Array.from(m.specularColor);
			case 'transmission':
				return one(m.transmission?.factor);
			case 'dispersion':
				return one(m.dispersion);
			case 'thickness':
				return one(m.transmission?.thickness ?? m.diffuseTransmission?.thickness);
			case 'clearcoat':
				return one(layers?.clearcoat);
			case 'clearcoatRoughness':
				return one(layers?.clearcoatRoughness);
			case 'sheenColor':
				return layers ? Float32Array.from(layers.sheenColor) : new Float32Array(3);
			case 'sheenRoughness':
				return one(layers?.sheenRoughness);
			case 'iridescence':
				return one(layers?.iridescence);
			case 'iridescenceIor':
				return one(layers?.iridescenceIor);
			case 'anisotropy':
				return one(layers?.anisotropy);
			case 'anisotropyRotation':
				return one(layers?.anisotropyRotation);
			case 'uvOffset':
				return Float32Array.from(m.uvTransforms?.[target.map ?? 'map']?.offset ?? [0, 0]);
			case 'uvScale':
				return Float32Array.from(m.uvTransforms?.[target.map ?? 'map']?.repeat ?? [1, 1]);
		}
		return undefined;
	}
	if (target.kind === 'light') {
		const light = data.lights[target.index];
		if (!light) return undefined;
		if (target.value === 'color') return Float32Array.from(light.color);
		// The engine's range covers the file's light when the file gives none, so it comes from the
		// template that the copy makes its light from.
		const values = lightTemplate(light).values;
		const code =
			target.value === 'intensity'
				? LIGHT_VALUE_INTENSITY
				: target.value === 'range'
					? LIGHT_VALUE_RANGE
					: LIGHT_VALUE_ANGLE;
		for (const [which, value] of values) if (which === code) return new Float32Array([value]);
		return undefined;
	}
	const node = data.nodes[target.index];
	return node ? new Float32Array([node.visible === false ? 0 : 1]) : undefined;
}

/** A light's template: its kind and values, with a range where the file gives none. */
function lightTemplate(light: LightData): LightTemplate {
	const values: [number, number][] = [[LIGHT_VALUE_INTENSITY, light.intensity]];
	if (light.type === 'directional')
		return { kind: LIGHT_KIND_DIRECTIONAL, color: light.color, values };
	const brightest = light.intensity * Math.max(...light.color);
	const range =
		light.range > 0 ? light.range : Math.max(Math.sqrt(brightest / LIGHT_CUTOFF_LUX), 1e-3);
	values.push([LIGHT_VALUE_RANGE, range], [LIGHT_VALUE_DECAY, 2]);
	if (light.type === 'point') return { kind: LIGHT_KIND_POINT, color: light.color, values };
	values.push(
		[LIGHT_VALUE_ANGLE, Math.max(light.angle, 1e-4)],
		[LIGHT_VALUE_PENUMBRA, light.penumbra],
	);
	return { kind: LIGHT_KIND_SPOT, color: light.color, values };
}

/**
 * The model's meshes as parts of instance batches, each with its place in the model's space, and
 * the bounds of every mesh in that space, the instances of instancing nodes included. A mesh that
 * joints move has its box in that space already, and draws in a batch where it lies at rest.
 */
function partsOf(
	template: readonly TemplateNode[],
	data: GltfData,
	meshes: readonly (MeshGeometry[] | undefined)[],
	instancing: readonly InstancingTemplate[],
): { parts: PartTemplate[]; bounds: ReturnType<typeof boundsOf> } {
	const worlds: Float64Array[] = [];
	const primitives = new Map<MeshGeometry, PrimitiveData>();
	data.meshes.forEach((mesh, k) => {
		const made = meshes[k];
		if (!made) return;
		mesh.primitives.forEach((p, j) => {
			primitives.set(made[j] as MeshGeometry, p);
		});
	});
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	const grow = (m: Float64Array, mesh: MeshGeometry) => {
		const p = primitives.get(mesh);
		if (p) growBox(m, p.min, p.max, min, max);
		else {
			// A mesh that an extension handler made gives no box of its own, so its bounding sphere
			// holds it.
			const r = mesh.radius;
			const [x, y, z] = mesh.center;
			growBox(m, [x - r, y - r, z - r], [x + r, y + r, z + r], min, max);
		}
	};
	const parts: PartTemplate[] = [];
	template.forEach((node, k) => {
		const local = affineOf(node.transform);
		worlds[k] =
			node.parent < 0 ? local : multiplyAffine(worlds[node.parent] as Float64Array, local);
		const world = worlds[k] as Float64Array;
		if (node.mesh && node.material) {
			const { rest } = node;
			parts.push({
				mesh: node.mesh,
				material: node.material,
				matrix: Float32Array.from(rest?.matrix ?? world),
				...(rest?.exact === false && { bindPose: true }),
			});
			grow(world, node.mesh);
		}
	});
	for (const spec of instancing) {
		const world = worlds[spec.node] as Float64Array;
		for (let r = 0; r < spec.count; r++) {
			const row = affineOf([
				...spec.positions.subarray(r * 3, r * 3 + 3),
				...spec.rotations.subarray(r * 4, r * 4 + 4),
				...spec.scales.subarray(r * 3, r * 3 + 3),
			]);
			const placed = multiplyAffine(world, row);
			for (const part of spec.parts) grow(placed, part.mesh);
		}
	}
	const empty = min[0] === Infinity;
	return { parts, bounds: empty ? boundsOf([0, 0, 0], [0, 0, 0]) : boundsOf(min, max) };
}
