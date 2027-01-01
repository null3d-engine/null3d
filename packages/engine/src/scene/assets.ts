// The sketch's loading calls, `ctx.assets`: files downloaded with fetch and decoded by the browser,
// by the KTX2 transcoder (ktx2.ts), by the color grading table makers (lut-files.ts), by the
// environment map reader (environment-file.ts) or by the HDR file readers (panorama.ts), outside
// the sketch's frames, and the bytes of the downloads for loading screens. Built-in environments need
// no file: the GPU makes them (builtin-environments.ts), as it filters HDR files and light that the
// sketch computes. Relative addresses resolve against the page's address, in every thread mode.
// The downloads themselves, with the files that `preload` and the sketch's download list fetched
// ahead of their loads, are downloads.ts's.

import { type CheckMode, checkModeFault, checkRuns, DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import type { ErrorCode } from '../errors/fixes';
import { reasonOf } from '../errors/message';
import { raiseWarning } from '../errors/warn';
import type { EngineWarning } from '../errors/warnings';
import { heldMaterialFiles } from '../page/start-files';
import { Cubemap, writeSkyDefaults } from './background';
import type { BakedLight, BakedLightMapData, LightMapData } from './baked-light';
import { type DerivedCache, defaultCacheStore, deferredNamespace } from './derived-cache';
import { Downloads } from './downloads';
import { type BuiltinEnvironmentName, Environment, type EnvironmentData } from './environment';
import { FILE_LIMITS, imageSize, imageTooLarge } from './file-limits';
import { GltfExtensions } from './gltf-extensions';
import type { LightProbeGridData } from './light-probes';
import { Lut, type LutData } from './lut';
import type { CoreMemory } from './memory';
import type { PanoramaFile } from './panorama-files';
import type { Prefab } from './prefab';
import type { LightProbeGridOptions } from './probe-grid';
import type { ResidencyGroups, TextureLoad } from './residency';
import type { Geometry, Material, Materials, MeshGeometry } from './resources';
import type { Scene } from './scene';
import type { StarMap, StarMapOptions } from './star-map';
import type {
	ProgressiveOptions,
	Texture,
	TextureColorSpace,
	TextureOptions,
	Textures,
	UploadOrderOptions,
} from './textures';
import { checkAnisotropy, checkProgressiveOptions, reduceImageForFirstMap } from './textures';

/**
 * @internal The thread that runs a live sketch makes the downloads of its list from this module,
 * before the engine's core has arrived, so they share this module's file. The class is internal,
 * so the published declarations leave out this export as they leave out the class: a re-export of
 * its own, unlike an export of the imported name, takes no import with it into them.
 */
export { Downloads } from './downloads';

/**
 * The options of `assets.loadTexture`: how the image decodes, and the texture's options. A KTX2
 * file takes its color space from the file unless `colorSpace` gives one, and its mip levels from
 * the file unless `mipmaps` is false.
 *
 * @category api/assets
 */
export interface LoadTextureOptions extends TextureOptions {
	/**
	 * True to put the image's top row at v = 1, the top of a plane. The default is true. glTF
	 * textures use false. A KTX2 file keeps the rows as it holds them, its first row at v = 0:
	 * encode it flipped, as `basisu -y_flip` does, for a plane. It takes no `flipY: true`.
	 */
	flipY?: boolean;
	/**
	 * True to store each color multiplied by its alpha. The default is false. A KTX2 file takes no
	 * `premultipliedAlpha: true`.
	 */
	premultipliedAlpha?: boolean;
}

/**
 * The residency group of a load, for the loads whose other options are none.
 *
 * @category api/assets
 */
export interface LoadGroupOptions extends UploadOrderOptions {
	/**
	 * The residency group of the textures that the load makes, a name of your choice. The first
	 * frame waits only for the group `'first-view'`, the default. Until the first frame, a later
	 * group's downloads start once no other download runs, a few at a time; from it on, at once.
	 * They fetch at low priority, and their textures upload after the first view's.
	 * `engine.resident(group)` resolves once the group's textures are on the GPU. A scene names at
	 * most 30 groups, the first view among them. Throws E1226 for a name that is not a non-empty
	 * string, and for a 31st group.
	 */
	group?: string;
}

/**
 * The options of `assets.loadLightMap`.
 *
 * @category api/assets
 */
export interface LoadLightMapOptions extends LoadGroupOptions {
	/**
	 * The set of texture coordinates that a material reads the light map at: 0 for the first set,
	 * 1 for the second. The default is 0. A light map that a bake placed on the second set, as most
	 * bakes do, needs 1. Both the radiance and the direction textures take the set.
	 */
	uvSet?: 0 | 1;
	/**
	 * The texels of the ring that each lit island's edge extends into the unlit space around it,
	 * at the radiance's stored resolution. The direction takes a ring of half as many texels,
	 * rounded up, since its level has half the radiance's sides; a direction payload of another
	 * size takes a ring scaled to its own resolution. The default is 8, which keeps mip filtering
	 * and a stray sample beside an island from reading black. 0 turns the padding off. Throws
	 * E1208 for a value that is not a whole number of 0 or more.
	 */
	padding?: number;
	/**
	 * True to measure the map as it loads and give the figures as `LightMapData.report`: the zero
	 * texels of the radiance, the direction's lengths, axes and zero texels under lit radiance,
	 * both as the files hold them and as the textures hold them, and the memory that the load
	 * takes. It also raises W1440, W1441 and W1442 in a release build. The measure reads each
	 * payload once or twice, which takes tens of milliseconds for a map of 4096 x 4096 texels. The
	 * default is false.
	 */
	report?: boolean;
	/**
	 * What the load does when the direction has a fault: zero-length texels under lit radiance,
	 * or a file of zero-length texels alone (W1441), or texels that are not unit vectors (W1442).
	 * `'warn'` raises the warnings in a development build, and in any build that asks for the
	 * report. `'error'` refuses the map with E1434 in every build, for an asset test. `'off'`
	 * skips the direction checks. The default is `'warn'`. Throws E1208 for another value.
	 */
	directionCheck?: 'warn' | 'error' | 'off';
}

/**
 * The options of `assets.loadImageBitmap`, which decode an image as `loadTexture` would.
 *
 * @category api/assets
 */
export interface LoadImageOptions {
	/**
	 * `srgb` keeps the browser's color management, which converts images with a color profile to
	 * sRGB. `linear` turns it off, so data such as normal maps keeps its values. The default is
	 * `srgb`.
	 */
	colorSpace?: TextureColorSpace;
	/** True to put the image's top row last, as textures read it. The default is true. */
	flipY?: boolean;
	/** True to multiply each color by its alpha. The default is false. */
	premultipliedAlpha?: boolean;
}

/**
 * The options of `assets.loadGltf`.
 *
 * @category api/assets
 */
export interface LoadGltfOptions extends LoadGroupOptions, ProgressiveOptions {
	/**
	 * Checks or changes each address that the file names, for a buffer or an image, before it
	 * downloads. It gets the address resolved against the file's own, and returns the address to
	 * download, or null to refuse the file with E1416. A model that a user uploads can name any
	 * address, which the page then requests with its cookies, so a page that loads such models
	 * should allow only the addresses it expects.
	 */
	rewriteUrl?: (address: URL) => URL | string | null;
	/**
	 * The most levels of detail to load from a file that stores its levels as separate downloads,
	 * counting the level in the file itself. A band of a cluster tree counts as a level. The
	 * default loads every level, and the loader skips a level that the camera never draws. A page
	 * whose objects never come close enough to show the finest level sets 1, or the number of
	 * levels that show, and downloads less. A file whose levels are all in the file itself ignores
	 * the option.
	 */
	maxLevels?: number;
	/**
	 * The most memory that one file may decode to, in MiB: a whole number from 64 to 16384. It
	 * covers the images that its materials decode and the model's arrays, each group apart. The
	 * default is 1024, which holds about sixteen images of 4096 x 4096 texels. Raise it for a
	 * scene whose images need more, such as four material sets at 4096. Each image side is still
	 * at most 4096 texels. Throws E1416 when the file decodes to more than the budget.
	 */
	decodedMemoryMiB?: number;
	/**
	 * What the load does when the second texture coordinates of a node that draws a light map the
	 * file registers have triangles with no area: `'warn'` logs one warning for the load with the
	 * node names and counts, `'error'` refuses the file with E1416, and `'off'` skips the check.
	 * Another use of the set, such as a sway weight, is not checked. The default is
	 * `'warn'`, which checks in a development build alone. A release build checks nothing for
	 * `'warn'` or `'off'`, and an asset test can ask for `'error'` in either build. The check reads
	 * the file's own coordinates, never a light map's contents, and it runs on the glTF worker.
	 */
	lightMapUvCheck?: 'warn' | 'error' | 'off';
	/**
	 * The anisotropic filtering of every texture that the model uses: a whole number from 1 to 16,
	 * as the `anisotropy` of a texture. glTF's samplers carry no anisotropy, so the load sets it.
	 * It keeps textures sharp on surfaces seen at a slant, such as floors and roads. The quality
	 * preset's `maxAnisotropy` caps it, and a texture with a `nearest` filter takes none. The
	 * default is 1, which is off. Throws E1208 for another value, before the file downloads.
	 */
	anisotropy?: number;
}

/**
 * A part that a glTF extension handler draws in place of a primitive that it reads.
 *
 * @category api/assets
 */
export interface GltfExtensionPart {
	/** The mesh to draw at the primitive's node. The model frees it with its other meshes. */
	readonly mesh: MeshGeometry;
	/** The material to draw it with. The model frees it with its other materials. */
	readonly material: Material;
}

/**
 * One primitive that carries a glTF extension which an add-on reads, as a handler gets it.
 *
 * @category api/assets
 */
export interface GltfExtensionPrimitive {
	/**
	 * Each attribute's values as floats, by the file's name. The loader reads every attribute,
	 * including names that the engine does not know, such as `KHR_gaussian_splatting:ROTATION`.
	 */
	readonly attributes: Readonly<Record<string, Float32Array>>;
	/** The number of elements in each attribute. */
	readonly count: number;
	/** The primitive's indices, which name triangles, or undefined when it gives none. */
	readonly indices: Uint16Array | Uint32Array | undefined;
	/** glTF's mode of the primitive: 0 for points, 4 for triangles. */
	readonly mode: number;
	/** The material that the file gives the primitive, or undefined when it gives none. */
	readonly material: Material | undefined;
}

/**
 * The node that holds a primitive which an extension handler reads.
 *
 * @category api/assets
 */
export interface GltfExtensionNode {
	/** The node's name in the file. */
	readonly name: string;
	/** The position relative to the node's parent. */
	readonly position: readonly [number, number, number];
	/** The rotation relative to the node's parent, as a quaternion (x, y, z, w). */
	readonly rotation: readonly [number, number, number, number];
	/** The scale relative to the node's parent. */
	readonly scale: readonly [number, number, number];
}

/**
 * What the loader hands a glTF extension handler for one primitive.
 *
 * @category api/assets
 */
export interface GltfExtensionData {
	/** The extension's name, one of the handler's `extensions`. */
	readonly extension: string;
	/** The extension's JSON, as the file gives it. */
	readonly json: Readonly<Record<string, unknown>>;
	/** The node that holds the primitive. */
	readonly node: GltfExtensionNode;
	/** The primitive that carries the extension. */
	readonly primitive: GltfExtensionPrimitive;
}

/**
 * The engine's makers, which an extension handler uses to make the parts that it returns.
 *
 * @category api/assets
 */
export interface GltfExtensionContext {
	/** Makes the meshes that the handler returns, as the loader makes the file's own meshes. */
	readonly geometry: Geometry;
	/** Makes the materials that the handler returns. */
	readonly materials: Materials;
}

/**
 * A handler for the glTF extensions that an add-on reads. Register it with
 * `assets.registerGltfExtension` before the first load of a model that carries the extension.
 *
 * @category api/assets
 */
export interface GltfExtensionHandler {
	/** The extension names that the handler reads, such as `'KHR_gaussian_splatting'`. */
	readonly extensions: readonly string[];
	/**
	 * Makes the parts that draw one primitive that carries one of `extensions`. The loader calls it
	 * once for each such primitive, and draws only the parts that it returns for that primitive.
	 * Return nothing to draw nothing. It may return a promise, for work that takes time.
	 */
	load(
		data: GltfExtensionData,
		context: GltfExtensionContext,
	):
		| GltfExtensionPart
		| readonly GltfExtensionPart[]
		| void
		| Promise<GltfExtensionPart | readonly GltfExtensionPart[] | undefined>;
}

/**
 * @internal Where a texture's file lies, so the engine can load it again: an address, and for an
 * image inside another file, such as a model's, the bytes it takes there.
 */
export interface FileSource {
	url: URL;
	offset?: number;
	length?: number;
}

/** @internal What `loadGltf` makes a model's meshes, materials and skeleton with. */
export interface ModelMakers {
	core: CoreMemory;
	geometry: Geometry;
	materials: Materials;
	scene: Scene;
}

/**
 * Called as a download's bytes arrive and when one finishes or fails. It gets the bytes downloaded
 * so far, the bytes expected so far, and the address whose bytes moved. The second is the lengths
 * of the responses that gave one, and 0 while none has: a page that draws a fraction takes
 * `Math.min(1, loaded / Math.max(total, loaded))`, and draws no fraction while the total is 0. A
 * response with no length still counts into the bytes downloaded.
 *
 * @category api/assets
 */
export type ProgressHandler = (loaded: number, total: number, url: string) => void;

/**
 * Loads files, and textures from image files. Every call runs outside the sketch's frames, so a
 * frame never waits for a download or a decode. A sketch finds it as `ctx.assets`. Addresses
 * resolve against the page's address.
 *
 * @category api/assets
 */
export class Assets {
	/** The namespaces that `cache` gave, by producer and version, so a call gets the same one. */
	private readonly caches = new Map<string, DerivedCache>();

	/** In a development build, the JSON files that already warned that they are large. */
	private readonly largeJsonWarned: Set<string> | undefined = DEV ? new Set() : undefined;

	/** @internal */
	constructor(
		private readonly textures: Textures,
		/** The page's address, which relative addresses resolve against. */
		private readonly base: string,
		private readonly makers?: ModelMakers,
		/**
		 * The handlers of glTF extensions that a sketch registered. They live outside the loader so
		 * that a registration answers at once, before the loader has loaded.
		 */
		private readonly extensions = new GltfExtensions(),
		/** The downloads, which may have started before the loader, for the sketch's list. */
		private readonly downloads = new Downloads(base),
		/**
		 * The models that loads made, which a scene's teardown destroys after its copies. A runner
		 * that never swaps leaves it out.
		 */
		private readonly prefabs?: Set<Prefab>,
		/**
		 * The glTF loader's module, which a test replaces to read the context that a load builds.
		 * @internal
		 */
		private readonly loadGltfModule: typeof loadModule = loadModule,
	) {
		// The cache's code loads with the loader's file. A sketch that passes a store of its own,
		// or turns the cache off, keeps that answer.
		this.textures.useDefaultCacheStore?.(defaultCacheStore);
		this.groups = textures.residency;
	}

	/** The scene's residency groups, whose loads each texture load counts in. */
	private readonly groups: ResidencyGroups;

	/**
	 * Downloads an image file or a KTX2 file, decodes it off the sketch's frames, and makes a
	 * texture from it. The browser decodes PNG, JPEG, WebP and AVIF files. A KTX2 file of ETC1S or
	 * UASTC data becomes the compressed format that the device supports, with the file's mip
	 * levels, and UASTC HDR data becomes BC6H or shared-exponent floats. The first KTX2 file loads
	 * the transcoder. The engine keeps the transcoded texels in its cache of derived data, so a
	 * later load of a file with the same bytes, on this visit or a later one, skips the transcoder.
	 * Throws E1411 when the file does not download, E1413 when a server of another origin does not
	 * allow the page to read it, E1412 when the file does not decode or passes a limit of the
	 * engine's (a KTX2 file larger than the device's textures, before it transcodes), E1406 when the
	 * transcoder does not load, and E1208 for options the engine does not know.
	 */
	async loadTexture(url: string | URL, options: LoadTextureOptions = {}): Promise<Texture> {
		const call = 'assets.loadTexture';
		checkProgressiveOptions(options, call);
		const address = this.resolve(url);
		const load = this.groups.begin(options.group, call, options.priority, address.href);
		load.expect(address.href);
		try {
			await load.waitForTurn();
			const blob = await this.downloads.load(address, call, load.group !== 0);
			const texture = (await isKtx2(blob))
				? await loadKtx2(this.textures, blob, address, options, call)
				: await this.textures.fromImageLoaded(
						await decode(blob, address, options, call, this.textures.maxSize),
						options,
						options.premultipliedAlpha ? 1 : 0,
						call,
					);
			load.decodedTexture(texture, address.href);
			this.reloadsFrom(texture, { url: address }, options, call);
			texture.source = address.href;
			return texture;
		} catch (error) {
			load.failedTexture(address.href);
			throw error;
		} finally {
			load.end();
		}
	}

	/**
	 * @internal Lets the texture memory budget drop a texture's largest mip levels: the engine
	 * loads them again from `source`, a KTX2 file or an image that decodes with `options`.
	 */
	reloadsFrom(
		texture: Texture,
		source: FileSource,
		options: LoadTextureOptions,
		call: string,
	): void {
		const { textures } = this;
		textures.reloadsFrom(texture, async (level, target) => {
			const blob = await fetchAgain(source, call);
			if (await isKtx2(blob)) {
				const ktx2 = await ktx2Module(source.url, call);
				const texels = await ktx2.reloadKtx2(
					textures,
					await blob.arrayBuffer(),
					source.url,
					options,
					level,
					call,
					engineError,
				);
				textures.setTexels(target, texels, call);
			} else {
				const size = [target.width, target.height] as const;
				const image = await decode(blob, source.url, options, call, textures.maxSize, size);
				textures.setImage(target, image, options.premultipliedAlpha ? 1 : 0, call);
			}
		});
	}

	/**
	 * Registers a handler for glTF extensions that an add-on reads. A file that carries one of the
	 * handler's extensions hands each primitive that holds one to the handler, and draws the parts
	 * that it returns. A file that requires such an extension loads with the handler and fails with
	 * E1417 without it. Register the handler before the first load that needs it. Returns a function
	 * that unregisters it. Throws E1213 for a handler without a list of extension names or a `load`
	 * function, and for one that reads an extension which another handler reads.
	 */
	registerGltfExtension(handler: GltfExtensionHandler): () => void {
		return this.extensions.register(handler);
	}

	/**
	 * Downloads a glTF 2.0 model, a `.glb` file or a `.gltf` file with the files it names, and
	 * makes a prefab of it: its meshes, materials, textures, lights and nodes, made once, which
	 * `scene.instantiate` copies. A worker parses the file off the sketch's frames, and the first
	 * call downloads the loader and its worker. The first file with meshopt compression also
	 * downloads the meshopt decoder. The loads count for `onProgress`, the files the model names too,
	 * and they take files that `preload` downloaded. Throws E1208 for an option's value, E1411 when
	 * a file does not download,
	 * E1413 when a server of another origin does not allow the page to read it, E1416 for a file
	 * that is not a glTF model the engine reads or that passes a limit on what one file may decode
	 * to, E1417 for a file that requires an extension the engine does not read, E1412 when an image
	 * does not decode, E1109 when a mesh does not fit engine memory, and E1406 when the loader or
	 * the meshopt decoder does not download. `options.rewriteUrl` checks the addresses that the
	 * file names.
	 */
	async loadGltf(url: string | URL, options: LoadGltfOptions = {}): Promise<Prefab> {
		const call = 'assets.loadGltf';
		// A model with no texture makes no texture to check its texture options, and a texture checks
		// its anisotropy only in development builds. So the load checks them here, in every build,
		// before it reads the file.
		checkProgressiveOptions(options, call);
		if (options.anisotropy !== undefined) checkAnisotropy(options.anisotropy, call);
		// Every build checks the mode here, and the glTF loader takes it as given.
		const uvFault = checkModeFault(options.lightMapUvCheck ?? 'warn', call, 'lightMapUvCheck');
		if (uvFault) throw new EngineError('E1208', uvFault);
		const address = this.resolve(url);
		const makers = this.makers;
		if (!makers) throw new Error(`${call}() needs the engine's meshes and materials`);
		const load = this.groups.begin(options.group, call, options.priority, address.href);
		const later = load.group !== 0;
		try {
			await load.waitForTurn();
			return await this.gltf(address, options, makers, load, later, call);
		} finally {
			load.end();
		}
	}

	/** The model of `loadGltf`, as one load of a residency group. */
	private async gltf(
		address: URL,
		options: LoadGltfOptions,
		makers: ModelMakers,
		load: TextureLoad,
		later: boolean,
		call: string,
	): Promise<Prefab> {
		const loader = this.loadGltfModule(address, call);
		// The loader's worker starts as soon as its code arrives, while the file still downloads. A
		// worker that fails reports it to the load that needs it.
		loader.then(
			(gltf) => gltf.startGltfWorker(engineError),
			() => {},
		);
		const [file, gltf] = await Promise.all([this.downloads.load(address, call, later), loader]);
		const prefab = await gltf.loadGltf(
			{
				...makers,
				textures: this.textures,
				textureLoad: load,
				download: (at, during) =>
					this.downloads.file(rewritten(at, address, options, during), during, later),
				hurry: (at) => this.downloads.hurry(at),
				rewrite: (at, during) => rewritten(at, address, options, during),
				decode: (blob, at, colorSpace, during) =>
					decode(blob, at, { colorSpace, flipY: false }, during, this.textures.maxSize),
				reduceImage: reduceImageForFirstMap,
				reloadsFrom: (texture, source, colorSpace, during) => {
					// A load again reads the address that the first load read, as rewriteUrl gave it.
					const url = source.url.href === address.href ? address : source.url;
					this.reloadsFrom(
						texture,
						{ ...source, url: rewritten(url, address, options, during) },
						{ colorSpace, flipY: false },
						during,
					);
				},
				error: engineError,
				checkRuns,
				extensionHandlers: this.extensions.all(),
				cache: this.textures.usesDefaultCacheStore,
			},
			file,
			address,
			call,
			options,
		);
		this.prefabs?.add(prefab);
		return prefab;
	}

	/**
	 * Downloads an image file and decodes it into an `ImageBitmap`, off the sketch's frames. By
	 * default it decodes as `loadTexture` does, so `textures.fromImageBitmap` makes the same
	 * texture. Throws E1411, E1412 or E1413 as `loadTexture` does.
	 */
	async loadImageBitmap(url: string | URL, options: LoadImageOptions = {}): Promise<ImageBitmap> {
		const call = 'assets.loadImageBitmap';
		const address = this.resolve(url);
		const blob = await this.downloads.load(address, call);
		return decode(blob, address, options, call, FILE_LIMITS.imageSide);
	}

	/**
	 * Downloads six images and makes a `Cubemap` from them, a sky box for `scene.setBackground`:
	 * the faces toward +X, -X, +Y, -Y, +Z and -Z, in that order, each square and of one size, at
	 * most 2,048 pixels a side. The engine reads the faces as seen from inside the cube, mirrored
	 * across x, so a common six-image sky box shows the right way round. The images decode off the sketch's frames and upload in the frames
	 * after the call. A cube map does not light the scene: for light, and for a background that
	 * blurs, make an environment with `bunx @null3d/cli assets env`. Throws E1411, E1412 or E1413
	 * as `loadTexture` does, E1412 also when the faces are not square or not of one size, and E1208
	 * when `urls` does not hold six addresses.
	 */
	async loadCubemap(
		urls: readonly (string | URL)[],
		options: LoadGroupOptions = {},
	): Promise<Cubemap> {
		const call = 'assets.loadCubemap';
		if (!Array.isArray(urls) || urls.length !== 6)
			throw new EngineError(
				'E1208',
				`${call}() got ${String(urls)}, which takes the addresses of six images: +X, -X, +Y, -Y, +Z and -Z.`,
			);
		const limit = Math.min(this.textures.maxSize, CUBE_FACE_LIMIT);
		// The six faces make one texture, so the load carries the first face's address.
		const faceAddress = this.resolve(urls[0] as string | URL).href;
		const load = this.groups.begin(options.group, call, options.priority, faceAddress);
		load.expect(faceAddress);
		try {
			await load.waitForTurn();
			const addresses = urls.map((url) => this.resolve(url));
			const read = (download: (address: URL) => Promise<Blob>) =>
				Promise.all(
					addresses.map(async (address) =>
						// A face keeps its first row at the top, as three.js uploads a cube texture's images.
						decode(await download(address), address, { flipY: false }, call, limit),
					),
				);
			const faces = await read((address) => this.downloads.load(address, call, load.group !== 0));
			const size = (faces[0] as ImageBitmap).width;
			const odd = faces.findIndex((face) => face.width !== size || face.height !== size);
			if (odd >= 0) {
				const face = faces[odd] as ImageBitmap;
				for (const image of faces) image.close();
				throw new EngineError(
					'E1412',
					`${call}() got a face of ${face.width} x ${face.height} pixels at ${urls[odd]}, after a first face of ${size} x ${(faces[0] as ImageBitmap).height}. Give six square faces of one size.`,
				);
			}
			const { textures } = this;
			const texture = textures.fromCubeImages(faces, call);
			textures.reloadsFrom(
				texture,
				async (_, target) =>
					textures.setFaces(target, await read((url) => fetchAgain({ url }, call)), call),
				true,
			);
			load.decodedTexture(texture, faceAddress);
			return new Cubemap(texture, size);
		} catch (error) {
			load.failedTexture(faceAddress);
			throw error;
		} finally {
			load.end();
		}
	}

	/**
	 * Downloads a color grading table in a `.cube` or a `.3dl` file and makes a `Lut` from it, for
	 * `post.set({ lut })`. It reads tables of 2 to 256 texels a side. A `.cube` file's domain and
	 * title come along; a `.3dl` file's values are whole numbers of the depth that its largest value
	 * or its `Mesh` line gives. The first table loads the readers. Throws E1411 or E1413 as
	 * `loadTexture` does, E1412 when the file holds no table that the engine reads, and E1406 when
	 * the readers do not load.
	 */
	async loadLut(url: string | URL, options: LoadGroupOptions = {}): Promise<Lut> {
		const call = 'assets.loadLut';
		const address = this.resolve(url);
		const load = this.groups.begin(options.group, call, options.priority, address.href);
		load.expect(address.href);
		try {
			await load.waitForTurn();
			const read = async (blob: Blob) => {
				const text = await blob.text();
				const files = await lutMakers(`${call}() of ${address}`);
				try {
					return files.parseLut(text);
				} catch (error) {
					throw new EngineError(
						'E1412',
						`${call}() could not read ${address} as a color grading table: ${reasonOf(error)}.`,
					);
				}
			};
			const { textures } = this;
			const lut = this.lut(
				await read(await this.downloads.load(address, call, load.group !== 0)),
				call,
			);
			textures.reloadsFrom(
				lut.texture,
				async (_, target) => {
					const { texels } = await read(await fetchAgain({ url: address }, call));
					textures.setTexels(target, texels, call);
				},
				true,
			);
			load.decodedTexture(lut.texture, address.href);
			return lut;
		} catch (error) {
			load.failedTexture(address.href);
			throw error;
		} finally {
			load.end();
		}
	}

	/**
	 * Makes a color grading table from numbers, for `post.set({ lut })`. It takes the numbers in the
	 * order of a `.cube` file: three or four per texel, red changing fastest. A file and its numbers
	 * make the same table. The first table loads the code that makes it, as `loadLut` does. Throws
	 * E1208 when the size is not a whole number from 2 to 256, when `data` does not hold three or
	 * four numbers per texel, or holds a number that is not finite, and when a domain is not three
	 * numbers whose maximum is above its minimum. Throws E1406 when the code does not load.
	 */
	async lutFromData(table: LutData): Promise<Lut> {
		const call = 'assets.lutFromData';
		const files = await lutMakers(`${call}()`);
		let made: import('./lut-files').LutTable;
		try {
			made = files.tableFromData(table);
		} catch (error) {
			throw new EngineError('E1208', `${call}() got ${reasonOf(error)}.`);
		}
		const lut = this.lut(made, call);
		const { textures } = this;
		textures.remakesWith(lut.texture, () => textures.setTexels(lut.texture, made.texels, call));
		return lut;
	}

	/**
	 * Makes a map of the real stars for the physical sky, for
	 * `scene.setBackground({ atmosphere: { starMap } })`. It takes four numbers for each star: its
	 * right ascension and its declination in degrees, its magnitude, and the temperature of its
	 * color in kelvins, such as 9,900 for Sirius and 3,500 for Betelgeuse. Stars fainter than
	 * magnitude 6.5, which no eye sees, stay out. Stars closer than about a degree may move
	 * apart by as much, or shine as one. `options.glow` is a picture of the whole sky without its stars,
	 * such as the Milky Way. The first map loads the code that makes it. Throws E1208
	 * for a list with no star, for a length that is not a multiple of four, for a glow whose data does
	 * not fill its size, and for a number that is
	 * not finite or a temperature that is not above 0. Throws E1406 when the code does not load.
	 */
	async starMapFromData(
		stars: Float32Array | Float64Array | readonly number[],
		options: StarMapOptions = {},
	): Promise<StarMap> {
		const call = 'assets.starMapFromData';
		const maker = await starMapMaker(`${call}()`);
		let made: import('./star-map').StarCells;
		try {
			made = maker.starCells(stars, options.glow);
		} catch (error) {
			throw new EngineError('E1208', `${call}() got ${reasonOf(error)}.`);
		}
		const { width, height, depth, texels, count } = made;
		const { textures } = this;
		const texture = textures.fromVolumeData(width, height, depth, 'rgba8unorm', texels, call);
		textures.remakesWith(texture, () => textures.setTexels(texture, texels, call));
		return new maker.StarMap(texture, count);
	}

	/** A table's 3D texture and its `Lut`, the same for a file and for numbers. */
	private lut(table: import('./lut-files').LutTable, call: string): Lut {
		const { size, title, domainMin, domainMax, texels } = table;
		const texture = this.textures.fromVolume(size, texels, call);
		return new Lut(texture, size, title, domainMin, domainMax);
	}

	/**
	 * Downloads an environment and makes an `Environment` from it, for `scene.setEnvironment`. It
	 * takes a KTX2 file that `bunx @null3d/cli assets env` made, the fast path, or an HDR file: a
	 * Radiance file (`.hdr`) or an OpenEXR file (`.exr`) of an equirectangular panorama.
	 *
	 * A KTX2 map's cube texture uploads in the frames after the call, and the scene draws without
	 * the environment until it is on the GPU. A worker reads an HDR file, off the sketch's
	 * frames. The GPU then filters it for each roughness, with the asset tool's filter, in the next
	 * frame, before that frame draws: call it while the scene loads, since a call during play makes
	 * one long frame. An HDR file always makes faces of 256 texels; for a sharper map, make a KTX2
	 * file with `bunx @null3d/cli assets env --size`. Light brighter than a 16-bit float keeps its
	 * share of the rough reflections and the diffuse light, and the sharpest level stops at 65,408,
	 * as in the tool's files. The first file of each kind loads its reader. Throws E1411 or E1413
	 * as `loadTexture` does, E1412 when the file is not one that the engine reads, and E1406 when a
	 * reader does not load.
	 */
	async loadEnvironment(url: string | URL, options: LoadGroupOptions = {}): Promise<Environment> {
		const call = 'assets.loadEnvironment';
		const address = this.resolve(url);
		const load = this.groups.begin(options.group, call, options.priority, address.href);
		if (HDR_FILE.test(address.pathname)) this.preparePanorama();
		return countedEnvironment(load, address.href, async () => {
			await load.waitForTurn();
			return this.environment(address, call, load.group !== 0);
		});
	}

	/**
	 * Makes an `Environment` from light that your code computes, such as a sky of your own, for
	 * `scene.setEnvironment`. It takes an equirectangular image of linear light, laid out as an HDR
	 * file holds one, and a file and its pixels make the same environment. A worker reads the
	 * pixels, off the sketch's frames, and the GPU filters them as it filters an HDR file for
	 * `loadEnvironment`: the map has faces of 256 texels, light brighter than a 16-bit float keeps
	 * its share of the rough reflections and the diffuse light, and the next frame makes the whole
	 * map before it draws. Call it while the scene loads, since a call during play makes one long
	 * frame. It counts as a load of the group `'first-view'`, so the page's loading signals wait for
	 * it.
	 *
	 * The call copies the numbers once, and the copy moves to the worker. Your array stays yours:
	 * leave its numbers as they are until the promise resolves, then use it again. Each call makes a
	 * new environment, so destroy the one that it replaces. The first call loads the code that
	 * `loadEnvironment` loads for an HDR file. Throws E1208 when a side is not a whole number from 1
	 * to 16,384, and when `data` is not a `Float32Array` of three or four numbers per pixel. Throws
	 * E1406 when the code does not load, and E1420 when the engine stops first.
	 */
	async environmentFromData(image: EnvironmentData): Promise<Environment> {
		const call = 'assets.environmentFromData';
		const pixels = pixelsToSend(image, call);
		const load = this.groups.begin(undefined, call, undefined, call);
		this.preparePanorama();
		const environment = await countedEnvironment(load, call, () =>
			this.panorama(`${call}()`, call, (loader) =>
				loader.readPanoramaPixels(pixels, call, engineError),
			),
		);
		if (DEV) this.downloads.noteMade(`${call}()`);
		return environment;
	}

	/**
	 * Makes a built-in environment: `room`, a white room with boxes and glowing panels, for soft,
	 * neutral light with no file of your own. No file downloads: the GPU draws the room into its
	 * cube map and filters it for each roughness. It resolves once the code and the shaders that
	 * make the map are ready. The next frame then makes the whole map before it draws, so the first
	 * frame with the environment already has its light. That frame takes longer, by the map's GPU
	 * time: call it while the scene loads, since a call during play makes one long frame. The first
	 * one loads the code and the shaders that make it, 18 to 19 KB after Brotli. When the engine
	 * starts with volumetric clouds, as at High and Ultra or with the `cloudSteps` option, the
	 * shaders of the sky's clouds come too: about 28 KB on WebGPU and 29 KB on WebGL2. Throws E1213
	 * for a name that no built-in environment has, and E1406 when its code does not download.
	 */
	async builtinEnvironment(name: BuiltinEnvironmentName): Promise<Environment> {
		const call = 'assets.builtinEnvironment';
		// The thread that draws loads the generators' code while the environments' tables load here.
		this.makers?.materials.shaders.needGenerators();
		const builtins = await builtinEnvironments(call);
		if (!Object.hasOwn(builtins.BUILTIN_ENVIRONMENTS, name))
			throw new EngineError(
				'E1213',
				`${call}() got ${JSON.stringify(name)}, which names no built-in environment. Use 'room'.`,
			);
		const { size, levels, sh } = builtins.BUILTIN_ENVIRONMENTS[name];
		const texture = await this.textures.fromGenerator(name, size, levels, call);
		if (DEV) this.downloads.noteMade(`${call}('${name}')`);
		return new Environment(texture, size, levels, 'rgb9e5ufloat', sh);
	}

	/**
	 * Makes an environment of the scene's sky, the sky that `scene.setBackground({ sky })` draws.
	 * Light it with `scene.setEnvironment`. The map follows the sky: when the sketch moves the sun or
	 * changes the air or the clouds, the map refreshes over the next frames, and no call is needed.
	 * Until the scene's first sky background, it shows the sky's defaults. The map leaves out the
	 * sun's disc: the scene's directional light gives the sun's own light. The GPU draws the sky into
	 * the map and filters it for each roughness, and the CPU works out its diffuse light. It
	 * resolves once the code and the shaders that make the map are ready, and the next frame makes
	 * the whole map before it draws. The first call loads the code and the shaders that make
	 * environments, 18 to 19 KB after Brotli. When the engine starts with volumetric clouds, as at
	 * High and Ultra or with the `cloudSteps` option, the shaders of the sky's clouds come too:
	 * about 28 KB on WebGPU and 29 KB on WebGL2. Throws E1406 when that code does not download.
	 */
	async skyEnvironment(): Promise<Environment> {
		const call = 'assets.skyEnvironment';
		// The thread that draws loads the generators' code while the environments' tables load here.
		this.makers?.materials.shaders.needGenerators();
		const { size, levels, stages, capture, sh } = (await builtinEnvironments(call)).SKY_MAP;
		const texture = await this.textures.fromGenerator('sky', size, levels, call);
		this.textures.addSkyMap(texture, stages, capture, call, writeSkyDefaults);
		if (DEV) this.downloads.noteMade(`${call}()`);
		return new Environment(texture, size, levels, 'rgb9e5ufloat', sh);
	}

	/** Downloads and reads an environment map's file, and makes its cube texture. */
	private async environment(address: URL, call: string, later: boolean): Promise<Environment> {
		const [file, reader] = await Promise.all([
			this.downloads.load(address, call, later),
			environmentReader(call, String(address)),
		]);
		const bytes = await file.arrayBuffer();
		if (reader.isPanoramaFile(new Uint8Array(bytes))) {
			this.preparePanorama();
			return this.panorama(`${call}() of ${address}`, call, (loader) =>
				loader.readPanoramaFile(bytes, address, call, engineError),
			);
		}
		const read = (held: ArrayBuffer) => {
			try {
				return reader.readEnvironmentFile(held);
			} catch (error) {
				throw new EngineError(
					'E1412',
					`${call}() could not read ${address} as an environment map: ${reasonOf(error)}.`,
				);
			}
		};
		const { size, levels, format, texels, sh } = read(bytes);
		const { textures } = this;
		const texture = textures.fromCube(size, levels, format, texels, call);
		textures.reloadsFrom(
			texture,
			async (_, target) => {
				const again = await (await fetchAgain({ url: address }, call)).arrayBuffer();
				textures.setTexels(target, read(again).texels, call);
			},
			true,
		);
		return new Environment(texture, size, levels, format, sh);
	}

	/**
	 * Starts what a panorama needs, while an HDR file downloads: the generators' code and shaders on
	 * the thread that draws, and the reader with its worker here. A failure waits for the load that
	 * needs them, which reports it.
	 */
	private preparePanorama(): void {
		this.makers?.materials.shaders.needGenerators();
		panoramaLoader().then(
			(loader) => loader.startPanoramaReader(engineError),
			() => undefined,
		);
	}

	/**
	 * Reads a panorama with `read`, which hands its source to the panorama worker, and makes its cube
	 * texture on the GPU with the environment generator. `what` names the load in an error.
	 */
	private async panorama(
		what: string,
		call: string,
		read: (loader: typeof import('./panorama')) => Promise<PanoramaFile>,
	): Promise<Environment> {
		let loader: typeof import('./panorama');
		try {
			loader = await panoramaLoader();
		} catch (error) {
			throw new EngineError(
				'E1406',
				`the panorama reader did not download for ${what}: ${reasonOf(error)}.`,
			);
		}
		const { size, levels } = loader.PANORAMA_MAP;
		const { panorama, sh } = await read(loader);
		const texture = await this.textures.fromGenerator(panorama, size, levels, call);
		return new Environment(texture, size, levels, 'rgb9e5ufloat', sh);
	}

	/**
	 * Downloads a probe grid that a tool outside the engine baked, in the [baked light
	 * file](../../guides/baked-light-data.md) format, and makes the texture and the placement that
	 * `scene.setLightProbeGrid` takes. The grid's coefficients are the four RGB values of L1
	 * spherical harmonics per probe, in the shader's order. The first grid loads the reader, about
	 * 5.3 KB after Brotli. Throws E1411 or E1413 as `loadTexture` does, E1434 when the file is not a
	 * probe grid that this engine reads, and E1406 when the reader does not load.
	 */
	async loadLightProbeGrid(
		url: string | URL,
		options: LoadGroupOptions = {},
	): Promise<LightProbeGridOptions> {
		const call = 'assets.loadLightProbeGrid';
		const address = this.resolve(url);
		const load = this.groups.begin(options.group, call, options.priority, address.href);
		load.expect(address.href);
		try {
			await load.waitForTurn();
			const read = async (blob: Blob) =>
				(await bakedLightFile(await blob.text(), address, call, 'probe-grid')).grid;
			const grid = await read(await this.downloads.load(address, call, load.group !== 0));
			const { textures } = this;
			const texture = grid.toTexture(textures);
			textures.reloadsFrom(
				texture,
				async (_, target) =>
					textures.setData(
						target,
						(await read(await fetchAgain({ url: address }, call))).texels(),
						call,
					),
				true,
			);
			load.decodedTexture(texture, address.href);
			return {
				texture,
				origin: grid.origin,
				spacing: grid.spacing,
				counts: grid.counts,
			};
		} catch (error) {
			load.failedTexture(address.href);
			throw error;
		} finally {
			load.end();
		}
	}

	/**
	 * Downloads a light map that a tool outside the engine baked, in the [baked light
	 * file](../../guides/baked-light-data.md) format. A light map is version 2: a small metadata
	 * file, which names a radiance payload and, for a directional map, a direction payload in
	 * binary files beside it. The parts download together through the asset loader, so each one
	 * counts in `onProgress`. The call gives the radiance as a texture for a material's `lightMap`,
	 * and the light's direction in that texture's second mip level at half the radiance's sides.
	 * `directionTexture` is that texture, for the same material's `lightMapDirection`; a 1 x 1 map,
	 * which has no second level, gives a texture of its own instead. An `rgb8` map loads as an
	 * 8-bit sRGB texture whatever its `scale`. A material that takes it as `lightMap` multiplies its
	 * `lightMapIntensity` by the scale where it samples the map. An `rgba16float` map stores its
	 * values times the scale. The texture reads the set of
	 * coordinates that `uvSet` names, which is the first set, 0, unless the options set 1. Each lit
	 * island extends into the unlit space by the ring that `padding` gives, 8 texels unless the
	 * options set another number, in memory alone. The first light map loads the reader, about 5.3 KB
	 * after Brotli, and the first load that checks its payloads loads the checks, about 2.3 KB more.
	 * Throws E1411 or E1413 as `loadTexture` does, E1434 when a file is not a light map that this
	 * engine reads or when `directionCheck: 'error'` refuses its direction, and E1406 when the reader
	 * or the checks do not load.
	 *
	 * The result keeps the metadata file's JSON with every member that the engine does not read, and
	 * lists the warnings that the load raised. Every build raises W1444 for a map whose metadata
	 * sets `proofOnly: true`, and W1445 for a map whose levels would pass the memory maximum, or the
	 * texture memory budget with the textures that the budget cannot shrink. A development build, or a
	 * load with `report: true`, also raises W1440 for zero radiance texels, and W1441 and W1442 for
	 * direction faults.
	 */
	async loadLightMap(url: string | URL, options: LoadLightMapOptions = {}): Promise<LightMapData> {
		const call = 'assets.loadLightMap';
		const { uvSet = 0, padding, report = false, directionCheck = 'warn' } = options;
		if (DEV) {
			if (uvSet !== 0 && uvSet !== 1)
				throw new EngineError('E1208', `${call}() got the uvSet ${uvSet}: give 0 or 1.`);
			if (padding !== undefined && (!Number.isInteger(padding) || padding < 0))
				throw new EngineError(
					'E1208',
					`${call}() got the padding ${padding}: give a whole number of 0 or more.`,
				);
			if (typeof report !== 'boolean')
				throw new EngineError(
					'E1208',
					`${call}() got the report ${String(report)}: give true or false.`,
				);
			const fault = checkModeFault(directionCheck, call, 'directionCheck');
			if (fault) throw new EngineError('E1208', fault);
		}
		const address = this.resolve(url);
		const load = this.groups.begin(options.group, call, options.priority, address.href);
		try {
			await load.waitForTurn();
			return await this.lightMap(address, uvSet, padding, report, directionCheck, load, call);
		} finally {
			load.end();
		}
	}

	/** The light map of `loadLightMap`, as one load of a residency group. */
	private async lightMap(
		address: URL,
		uvSet: 0 | 1,
		padding: number | undefined,
		report: boolean,
		directionCheck: CheckMode,
		load: TextureLoad,
		call: string,
	): Promise<LightMapData> {
		const later = load.group !== 0;
		const text = await (await this.downloads.load(address, call, later)).text();
		const file = await bakedLightFile(text, address, call, 'light-map');
		const what = `${call}() of ${address}`;
		const files = await bakedLightReader(what);
		const ring = padding ?? files.DEFAULT_LIGHT_MAP_PADDING;
		const checks = { report, dev: DEV, directionCheck, padding: ring };
		const measures = files.measuresPayloads(file, checks);
		// A proof map, or a map past the page's memory, is a fault in a release build too, so these
		// two warnings come from the metadata alone, before the payloads download.
		const memory = files.lightMapFileMemory(file, ring, measures);
		const warnings: EngineWarning[] = [];
		const room = {
			engineRoomBytes: this.makers?.core.glue.heapRoom() ?? -1,
			textureBudgetBytes: this.textures.memory.budgetBytes,
		};
		const ledger = lightMapLedger(this.textures);
		const others = {
			engineBytes: ledger.engineBytes,
			gpuBytes: this.textures.memoryFloorBytes() + ledger.gpuBytes,
		};
		for (const warning of files.metadataWarnings(file, address.href, memory, room, others))
			raiseWarning(warning.code, warning.message, warnings);
		const radianceUrl = partAddress(files, file.radianceFile, address, call);
		const directionUrl =
			file.directionFile === undefined
				? undefined
				: partAddress(files, file.directionFile, address, call);
		// The direction shares the light map's texture at its second mip level, at half the sides.
		const [directionWidth, directionHeight] = files.directionLevelSize(file.width, file.height);
		// A 1 x 1 light map has no second mip level, so its direction takes a texture of its own.
		const mipDirection = file.width > 1 || file.height > 1;
		const loadAddresses = [radianceUrl.href];
		load.expect(loadAddresses[0]);
		let expected = 1;
		// The direction's texture starts with the download, so a failed payload counts against a
		// total that includes it and the total does not grow after the payloads arrive.
		if (directionUrl !== undefined && !mipDirection) {
			loadAddresses.push(directionUrl.href);
			load.expect(loadAddresses[1]);
			expected = 2;
		}
		let decoded = 0;
		// The levels count against the memory that later loads on the same engine project, in engine
		// memory until their upload ends, and on the GPU until the texture holds them. The core counts
		// the texture from then on, and the ledger gives the bytes back in the same task.
		ledger.engineBytes += memory.engineBytes;
		ledger.gpuBytes += memory.gpuBytes;
		try {
			const [radiance, direction, checker] = await Promise.all([
				this.downloads.load(radianceUrl, call, later).then((blob) => blob.arrayBuffer()),
				directionUrl === undefined
					? undefined
					: this.downloads.load(directionUrl, call, later).then((blob) => blob.arrayBuffer()),
				measures ? lightMapChecker(what) : undefined,
			]);
			let map: BakedLightMapData;
			let measured: ReturnType<LightMapChecker['checkLightMapPayloads']>;
			try {
				map = files.readLightMapPayloads(
					file,
					radiance,
					direction,
					[directionWidth, directionHeight],
					ring,
				);
				measured = checker
					? checker.checkLightMapPayloads(file, radiance, direction, map, address.href, checks)
					: { report: undefined, warnings: [] };
			} catch (error) {
				throw new EngineError('E1434', `${call}() could not read ${address}: ${reasonOf(error)}.`);
			}
			for (const warning of measured.warnings)
				raiseWarning(warning.code, warning.message, warnings);
			const { texture, directionTexture } = files.lightMapTextures(
				this.textures,
				map,
				directionWidth,
				directionHeight,
				uvSet,
				call,
			);
			// An 8-bit map keeps its sRGB bytes, so its scale applies where materials sample it.
			if (map.encoding === 'rgb8') texture.bakeScale = map.scale;
			texture.source = address.href;
			// A loss of the GPU takes the texels, so both payloads load again. Each level of the map
			// holds something else, so the memory budget drops none.
			const again = async () => {
				const [light, way] = await Promise.all(
					[radianceUrl, directionUrl].map(
						async (url) => url && (await fetchAgain({ url }, call)).arrayBuffer(),
					),
				);
				return files.readLightMapPayloads(
					file,
					light as ArrayBuffer,
					way,
					[directionWidth, directionHeight],
					ring,
				);
			};
			this.textures.reloadsFrom(
				texture,
				async (_, target) =>
					this.textures.setTexels(
						target,
						files.lightMapTexels(await again(), directionWidth, directionHeight),
						call,
					),
				true,
			);
			if (directionTexture && directionTexture !== texture)
				this.textures.reloadsFrom(
					directionTexture,
					async (_, target) =>
						this.textures.setTexels(
							target,
							files.lightMapDirectionTexels(await again(), directionWidth, directionHeight),
							call,
						),
					true,
				);
			decoded++;
			load.decodedTexture(texture, loadAddresses[0]!);
			if (directionTexture && directionTexture !== texture) {
				decoded++;
				load.decodedTexture(directionTexture, loadAddresses[1] ?? loadAddresses[0]!);
			}
			const data: LightMapData = {
				width: map.width,
				height: map.height,
				scale: map.scale,
				texture,
				direction: map.direction,
				directionTexture,
				metadata: file.metadata,
				report: measured.report,
				warnings,
				...(DEV ? { encoding: map.encoding, radiance: map.radiance } : {}),
			};
			// The pixel probe samples the payloads of the map that a material draws, in a
			// development build. A release build keeps none of them.
			if (DEV) data.texture.lightMapData = data;
			return data;
		} catch (error) {
			for (let k = decoded; k < expected; k++) load.failedTexture(loadAddresses[k]!);
			throw error;
		} finally {
			ledger.engineBytes -= memory.engineBytes;
			ledger.gpuBytes -= memory.gpuBytes;
		}
	}

	/**
	 * Makes the file of a probe grid that `bakeProbes` made, in the [baked light
	 * file](../../guides/baked-light-data.md) format, as bytes to save or send. The file holds the
	 * same values that `loadLightProbeGrid` reads, so a bake in the browser and a bake in another
	 * tool give one format. The first call loads the writer, about 5.3 KB after Brotli. Throws E1108
	 * when the grid's coefficients do not hold 12 numbers for each probe in its counts, or its
	 * masks do not hold the numbers that each probe needs, and E1406 when the writer does not load.
	 */
	async lightProbeGridFile(grid: LightProbeGridData): Promise<Uint8Array> {
		const call = 'assets.lightProbeGridFile';
		const files = await bakedLightReader(`${call}()`);
		let text: string;
		try {
			text = files.writeBakedProbeGrid(grid);
		} catch (error) {
			throw new EngineError('E1108', `${call}() got ${reasonOf(error)}.`);
		}
		return new TextEncoder().encode(text);
	}

	/**
	 * Downloads a JSON file and parses it. Throws E1411 or E1413 as `loadTexture` does, and E1412
	 * when the file is not valid JSON.
	 *
	 * A file of several megabytes stalls the thread that runs the sketch while it downloads and
	 * parses, and on a page that runs the sketch on its main thread, it stalls the page too. Put
	 * large data in binary files beside a small metadata file, and load each part with
	 * `loadBinary`, as the baked light format does. In development builds, a response above 1 MiB
	 * prints a warning that names the file and this pattern.
	 */
	async loadJson<T = unknown>(url: string | URL): Promise<T> {
		const call = 'assets.loadJson';
		const address = this.resolve(url);
		const blob = await this.downloads.load(address, call);
		const text = await blob.text();
		if (DEV) {
			this.downloads.noteText(address, text);
			if (blob.size > LARGE_JSON_BYTES && !this.largeJsonWarned?.has(address.href)) {
				this.largeJsonWarned?.add(address.href);
				console.warn(largeJsonWarning(address, blob.size, call));
			}
		}
		try {
			return JSON.parse(text) as T;
		} catch (error) {
			throw new EngineError(
				'E1412',
				`${call}() could not read ${address} as JSON: ${reasonOf(error)}.`,
			);
		}
	}

	/** Downloads a file as bytes. Throws E1411 or E1413 as `loadTexture` does. */
	async loadBinary(url: string | URL): Promise<ArrayBuffer> {
		const address = this.resolve(url);
		return (await this.downloads.load(address, 'assets.loadBinary')).arrayBuffer();
	}

	/**
	 * A namespace of the cache of derived data: bytes that a sketch or an add-on makes from its
	 * inputs, kept in the browser's storage across visits, such as a generated terrain or grown
	 * plants. `name` names the producer, such as an add-on's package name. `version` is the version
	 * of the bytes it makes: the first call with a new version deletes the entries of the others.
	 * Key each entry by every input that the bytes depend on, such as a hash of their content. The
	 * calls never reject, and answer no entry when the cache is off or the storage fails, so the
	 * caller makes its data again. The same name and version give the same namespace.
	 *
	 * The namespace comes from the store that `defineSketch`'s `cache` option names, or from the
	 * engine's own store when it names none.
	 */
	cache(name: string, version: string | number): DerivedCache {
		const at = String(version);
		const id = `${name}\n${at}`;
		let cache = this.caches.get(id);
		if (!cache) {
			cache = deferredNamespace(() => this.textures.cacheNamespace(name, at), name, at);
			this.caches.set(id, cache);
		}
		return cache;
	}

	/**
	 * Downloads files ahead of their loads, all at once, and resolves when every one has arrived.
	 * The next load of each address takes its file from memory. Pair it with `onProgress` for a
	 * loading screen. For the files that the setup loads, name them in `defineSketch`'s `downloads`
	 * option instead, which starts them sooner. Throws the error of the first file that fails, as
	 * `loadBinary` does, and the next load of that file downloads it again.
	 */
	preload(urls: readonly (string | URL)[]): Promise<void> {
		return this.downloads.preload(
			urls.map((url) => this.resolve(url)),
			'assets.preload',
		);
	}

	/**
	 * Calls `handler` as a download's bytes arrive and when one finishes or fails, with the bytes
	 * downloaded so far, the bytes expected so far and the address whose bytes moved, as
	 * `ProgressHandler` describes. The files of `defineSketch`'s `downloads` option count too, from
	 * before the setup adds the handler. Loads that take a file that `preload` or that option
	 * downloaded report no further. Returns a function that removes the handler.
	 */
	onProgress(handler: ProgressHandler): () => void {
		return this.downloads.onProgress(handler);
	}

	private resolve(url: string | URL): URL {
		return new URL(url, this.base);
	}
}

/** Makes an engine error, for the loaders that run off this module and give their errors codes. */
function engineError(code: ErrorCode, message: string): EngineError {
	return new EngineError(code, message);
}

/** The identifier that starts every KTX2 file. */
const KTX2_IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

/** The KTX2 loader, which this imports the first time. Throws E1406 when it does not download. */
async function ktx2Module(address: URL, call: string): Promise<typeof import('./ktx2')> {
	try {
		return await import('./ktx2');
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the KTX2 loader did not download for ${call}() of ${address}: ${reasonOf(error)}.`,
		);
	}
}

/**
 * Downloads a texture's file again for a load of its levels again, from the HTTP cache where it
 * holds the file, and takes the bytes of an image inside another file. A load again counts for no
 * `onProgress` handler. Throws E1411 when the file does not download.
 */
async function fetchAgain({ url, offset = 0, length }: FileSource, call: string): Promise<Blob> {
	let response: Response;
	try {
		response = await fetch(url, { cache: 'force-cache' });
	} catch (error) {
		throw new EngineError(
			'E1411',
			`${call}() could not download ${url} again: ${reasonOf(error)}.`,
		);
	}
	if (!response.ok)
		throw new EngineError(
			'E1411',
			`${call}() could not download ${url} again: HTTP ${response.status}.`,
		);
	const blob = await response.blob();
	return length === undefined ? blob : blob.slice(offset, offset + length);
}

/** True for a file that starts with the KTX2 identifier. */
async function isKtx2(blob: Blob): Promise<boolean> {
	if (blob.size < KTX2_IDENTIFIER.length) return false;
	const head = new Uint8Array(await blob.slice(0, KTX2_IDENTIFIER.length).arrayBuffer());
	return KTX2_IDENTIFIER.every((byte, k) => head[k] === byte);
}

/**
 * Makes a texture from a KTX2 file with the KTX2 loader, which this imports the first time, so a
 * page without KTX2 files never downloads it. Throws E1406 when the loader does not download, and
 * E1208 for options that a KTX2 file cannot take.
 */
async function loadKtx2(
	textures: Textures,
	blob: Blob,
	address: URL,
	options: LoadTextureOptions,
	call: string,
): Promise<Texture> {
	if (DEV) {
		const refuse = (option: string, why: string) =>
			new EngineError('E1208', `${call}() got ${option}: true for ${address}, a KTX2 file. ${why}`);
		if (options.flipY === true)
			throw refuse(
				'flipY',
				'Its compressed rows cannot turn over: encode the file flipped, as basisu -y_flip does.',
			);
		if (options.premultipliedAlpha === true)
			throw refuse(
				'premultipliedAlpha',
				'Its compressed colors cannot change: encode the file from colors multiplied by alpha.',
			);
	}
	const ktx2 = await ktx2Module(address, call);
	return ktx2.loadKtx2(textures, await blob.arrayBuffer(), address, options, call, engineError);
}

/**
 * The address to download for one that a model file at `file` names: `options.rewriteUrl`'s
 * answer, or the address itself. Throws E1416 when the option refuses it.
 */
function rewritten(at: URL, file: URL, options: LoadGltfOptions, call: string): URL {
	if (!options.rewriteUrl) return at;
	const answer = options.rewriteUrl(at);
	if (answer === null)
		throw new EngineError(
			'E1416',
			`${call}() could not read ${file}: it names ${at}, which the rewriteUrl option refused.`,
		);
	return new URL(answer, at);
}

/** The ends of the addresses of Radiance and OpenEXR files. */
const HDR_FILE = /\.(hdr|exr)$/i;

/** The color grading table makers, or E1406 for `what` when they do not download. */
async function lutMakers(what: string): Promise<typeof import('./lut-files')> {
	try {
		return await import('./lut-files');
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the color grading table code did not download for ${what}: ${reasonOf(error)}.`,
		);
	}
}

/** The star map maker, or E1406 for `what` when it does not download. */
async function starMapMaker(what: string): Promise<typeof import('./star-map')> {
	try {
		return await import('./star-map');
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the star map code did not download for ${what}: ${reasonOf(error)}.`,
		);
	}
}

/** The baked light file reader, which loads on the first call that reads one. */
async function bakedLightReader(what: string): Promise<typeof import('./baked-light')> {
	try {
		return await import('./baked-light');
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the baked light file reader did not download for ${what}: ${reasonOf(error)}.`,
		);
	}
}

/** The module of a light map's payload checks. */
type LightMapChecker = typeof import('./light-map-checks');

/** The checks of a light map's payloads, which load on the first load that measures its payloads. */
async function lightMapChecker(what: string): Promise<LightMapChecker> {
	try {
		return await import('./light-map-checks');
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the light map checks did not download for ${what}: ${reasonOf(error)}.`,
		);
	}
}

/**
 * The light-map loads of one engine that have not made their texture yet: the bytes of their
 * levels in engine memory and on the GPU.
 */
interface LightMapLedger {
	engineBytes: number;
	gpuBytes: number;
}

/**
 * The light-map ledger of each texture store. An engine has one store, so the loads of every
 * loader on one engine count against each other.
 */
const lightMapLedgers = new WeakMap<Textures, LightMapLedger>();

/** The light-map ledger of `textures`, made at its first use. */
function lightMapLedger(textures: Textures): LightMapLedger {
	let ledger = lightMapLedgers.get(textures);
	if (!ledger) {
		ledger = { engineBytes: 0, gpuBytes: 0 };
		lightMapLedgers.set(textures, ledger);
	}
	return ledger;
}

/**
 * The address of a payload that a light map's metadata names, by the rule that the asset tool
 * shares, or E1434 for a name that is not one.
 */
function partAddress(
	files: typeof import('./baked-light'),
	name: string,
	metadata: URL,
	call: string,
): URL {
	try {
		return files.payloadAddress(name, metadata);
	} catch (error) {
		throw new EngineError('E1434', `${call}() could not read ${metadata}: ${reasonOf(error)}.`);
	}
}

/** Reads a downloaded file as a baked light file of `wanted`'s kind, or throws E1434. */
async function bakedLightFile<K extends BakedLight['kind']>(
	text: string,
	address: URL,
	call: string,
	wanted: K,
): Promise<Extract<BakedLight, { kind: K }>> {
	const files = await bakedLightReader(`${call}() of ${address}`);
	try {
		return files.readBakedLight(text, wanted) as Extract<BakedLight, { kind: K }>;
	} catch (error) {
		throw new EngineError('E1434', `${call}() could not read ${address}: ${reasonOf(error)}.`);
	}
}

/**
 * Imports the built-in environments' module, which also makes the sky's environment, on the first
 * call that needs it. Throws E1406 when it does not download.
 */
async function builtinEnvironments(call: string): Promise<typeof import('./builtin-environments')> {
	try {
		return await import('./builtin-environments');
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the built-in environments did not download for ${call}(): ${reasonOf(error)}.`,
		);
	}
}

/** The panorama loader, once its import started. A failed import lets the next load try again. */
let panoramaImport: Promise<typeof import('./panorama')> | undefined;

function panoramaLoader(): Promise<typeof import('./panorama')> {
	panoramaImport ??= import('./panorama').catch((error: unknown) => {
		panoramaImport = undefined;
		throw error;
	});
	return panoramaImport;
}

/**
 * Checks an image for `environmentFromData` and copies its numbers, which move to the panorama
 * worker, before any code loads. Throws E1208 for a side that is not a number, which the browser
 * may not copy to a worker, and for numbers that are not in a `Float32Array`. The worker checks the
 * value of each side and the count of the numbers.
 */
function pixelsToSend({ width, height, data }: EnvironmentData, call: string): EnvironmentData {
	for (const [name, side] of [
		['width', width],
		['height', height],
	] as const)
		if (typeof side !== 'number')
			throw new EngineError(
				'E1208',
				`${call}() got ${notANumber(side)} for the ${name}; give whole numbers from 1 to ${FILE_LIMITS.imageSide.toLocaleString('en-US')} for the image's width and height.`,
			);
	// An empty array has nothing to copy, and the browser refuses to copy one whose buffer moved to
	// another thread, which reads as empty too.
	if (!(data instanceof Float32Array && data.length > 0))
		throw new EngineError(
			'E1208',
			`${call}() got ${data instanceof Float32Array ? 'an empty' : 'no'} Float32Array for data; give the linear light of each pixel, three or four numbers per pixel.`,
		);
	return { width, height, data: data.slice() };
}

/** Names a value that is not a number for an error: a string with its text, else its kind. */
function notANumber(value: unknown): string {
	if (typeof value === 'string') return `the string ${JSON.stringify(value)}`;
	if (value === undefined) return 'nothing';
	if (value === null) return 'null';
	if (Array.isArray(value)) return 'an array';
	return `${typeof value === 'object' ? 'an' : 'a'} ${typeof value}`;
}

/**
 * Makes an environment with `make` as one load, which `address` names in its group's progress, and
 * ends the load.
 */
async function countedEnvironment(
	load: TextureLoad,
	address: string,
	make: () => Promise<Environment>,
): Promise<Environment> {
	load.expect(address);
	try {
		const environment = await make();
		load.decodedTexture(environment.texture, address);
		return environment;
	} catch (error) {
		load.failedTexture(address);
		throw error;
	} finally {
		load.end();
	}
}

type EnvironmentReader = typeof import('./environment-file');

/**
 * Imports the environment map reader, which a page downloads with its first environment, or
 * throws E1406 that names what `call` was loading.
 */
async function environmentReader(call: string, what: string): Promise<EnvironmentReader> {
	try {
		return await import('./environment-file');
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the environment map reader did not download for ${call}() of ${what}: ${reasonOf(error)}.`,
		);
	}
}

/**
 * Starts the downloads of the glTF loader and of the KTX2 transcoder, which work that loads models
 * then finds ready. The transcoder compiles later (`warmTranscoder`). A failure only loses that
 * head start: the load itself tries again and reports.
 */
export function warmModelLoaders(): void {
	void import('./gltf').catch(() => {});
	void import('./ktx2').then(({ downloadTranscoder }) => downloadTranscoder()).catch(() => {});
}

/**
 * Starts the downloads of the custom materials' shaders that the file at `list` names for the
 * sketch at `sketchUrl` on `device` (`heldMaterialsFor`). Each is the module that the material
 * imports at its first use, which then finds it ready. A failure only loses that head start.
 */
export function warmMaterials(
	list: string,
	device: { readonly webgl2: boolean; readonly shaderBits: number },
	sketchUrl: string,
): void {
	fetch(list)
		.then((response) => (response.ok ? response.json() : undefined))
		.then((files: unknown) => {
			const path = device.webgl2 ? 'webgl2' : 'webgpu';
			for (const file of heldMaterialFiles(files, list, path, device.shaderBits, sketchUrl))
				void import(/* @vite-ignore */ file).catch(() => {});
		})
		.catch(() => {});
}

/** Imports the glTF loader, which a page downloads with its first glTF file, or throws E1406. */
async function loadModule(address: URL, call: string): Promise<typeof import('./gltf')> {
	try {
		return await import('./gltf');
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the glTF loader did not download for ${call}() of ${address}: ${reasonOf(error)}.`,
		);
	}
}

/**
 * The bytes at the start of an image file that its size is read from. A JPEG's frame header comes
 * after its other header segments, which rarely pass this.
 */
const HEADER_BYTES = 1 << 20;

/** The size above which `loadJson` warns, in development builds, that a JSON file stalls a start. */
const LARGE_JSON_BYTES = 1 << 20;

/** The warning for a JSON response above `LARGE_JSON_BYTES`, which names the file and the pattern. */
function largeJsonWarning(address: URL, bytes: number, call: string): string {
	const mib = (bytes / (1024 * 1024)).toFixed(1);
	return `null3D: ${call}() read ${mib} MiB of JSON from ${address}. Parsing a JSON file this size stalls the thread that runs the sketch, and on a page that runs the sketch on its main thread it stalls the page. Put the large values in binary files beside a small metadata file, and load each part with assets.loadBinary(), as the baked light format does. A page that shows a loading bar posts a phase of its own while it parses.`;
}

/** The largest side of a cube map's faces that every GPU path allows: WebGL2's least cube map size. */
const CUBE_FACE_LIMIT = 2048;

/**
 * Decodes an image file as `options` ask, or throws E1412. A PNG, JPEG, WebP or AVIF file whose
 * header gives a side longer than `maxSide` fails before the browser decodes it.
 */
async function decode(
	blob: Blob,
	address: URL,
	options: LoadImageOptions,
	call: string,
	maxSide: number,
	size?: readonly [number, number],
): Promise<ImageBitmap> {
	const head = new Uint8Array(await blob.slice(0, HEADER_BYTES).arrayBuffer());
	const refused = imageTooLarge(imageSize(head), maxSide);
	if (refused)
		throw new EngineError(
			'E1412',
			`${call}() could not decode ${address} as an image: ${refused}.`,
		);
	const { colorSpace = 'srgb', flipY = true, premultipliedAlpha = false } = options;
	const decoding: ImageBitmapOptions = {
		premultiplyAlpha: premultipliedAlpha ? 'premultiply' : 'none',
		colorSpaceConversion: colorSpace === 'linear' ? 'none' : 'default',
	};
	// Without an orientation, the image keeps its own, which every browser takes.
	if (flipY) decoding.imageOrientation = 'flipY';
	if (size) {
		[decoding.resizeWidth, decoding.resizeHeight] = size;
		decoding.resizeQuality = 'high';
	}
	try {
		return await createImageBitmap(blob, decoding);
	} catch (error) {
		throw new EngineError(
			'E1412',
			`${call}() could not decode ${address} as an image: ${reasonOf(error)}.`,
		);
	}
}
