// The glTF worker: parses glTF files off the sketch's frames, for the glTF loader (scene/gltf.ts),
// which starts it with the first file. Each file arrives as bytes. The worker reads its container
// and JSON, and asks for the buffers that the file names by address, which the loader downloads.
// It also asks for the decoders that the file needs and that it has not had yet, meshoptimizer's
// and Draco's, whose modules the on-demand loader compiles once per page (shared/tasks.ts). Then it
// parses the file, decoding its meshopt and Draco data. It decodes the PNG, JPEG, WebP and AVIF
// images that the file holds with createImageBitmap, once for each way a material uses them, and
// hands everything back in one message that moves the arrays and images rather than copying them.
// A file it refuses comes back as an error with the engine's code, so no load ever waits for an
// answer that does not come.

import { fileLimitsWithCap } from '../scene/file-limits';
import type { DracoDecoder } from '../scene/gltf-draco';
import {
	type GltfContainer,
	type GltfData,
	GltfError,
	type MeshoptDecode,
	parseGltf,
	readContainer,
	usesDraco,
	usesMeshopt,
} from '../scene/gltf-parse';

/** The decoders that a file can need, by the name of their compiled module. */
export type GltfDecoder = 'meshopt' | 'draco';

/** A request of the loader: a new file, or the buffers and decoders that a file asked for. */
export type GltfRequest =
	/**
	 * A new file. `extensions` names the glTF extensions that the add-ons' handlers read, which a
	 * file may require as it requires the engine's own.
	 */
	| {
			id: number;
			file: ArrayBuffer;
			url: string;
			extensions?: string[];
			/** The MiB that one file may decode to, in place of the engine's own cap. */
			decodedMemoryMiB?: number;
			/**
			 * True when the sketch keeps derived data in the engine's own store, so the worker may
			 * keep the parsed file in its namespace too. A sketch's own store lives in its own
			 * thread, and the page's switch and `cache: false` keep none, so the flag is false then.
			 */
			derivedCache?: boolean;
	  }
	| {
			id: number;
			buffers: [number, ArrayBuffer][];
			decoders?: [GltfDecoder, WebAssembly.Module][];
	  };

/** An answer: the buffers and decoders a file needs, the parsed file, or why it failed. */
export type GltfAnswer =
	| { id: number; needs: [number, string][]; decoders: GltfDecoder[] }
	| { id: number; data: GltfData; bitmaps: (ImageBitmap | undefined)[] }
	| { id: number; error: { code: string; message: string } };

/** The identifier that starts every KTX2 file. */
const KTX2_IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

/** Files that wait for their buffers, by request, with the extensions that the handlers read. */
const waiting = new Map<
	number,
	{
		container: GltfContainer;
		url: string;
		extensions: string[];
		decodedMemoryMiB?: number;
		cache?: PreparedCache;
	}
>();

/** One file's cache: the file's bytes and the module that answers. */
interface PreparedCache {
	file: Uint8Array;
	module: Promise<typeof import('../scene/gltf-cache-load')>;
}

/** The meshopt decoder, once a file has needed it. A failed start lets the next file try again. */
let meshopt: Promise<MeshoptDecode> | undefined;

/** Starts the meshopt decoder from its compiled module, once. */
function startMeshopt(compiled: WebAssembly.Module): void {
	meshopt ??= import('../scene/gltf-meshopt')
		.then((module) => module.meshoptDecoder(compiled))
		.catch(
			decoderFailed('meshopt', () => {
				meshopt = undefined;
			}),
		);
}

/**
 * The Draco decoder's compiled module, once a file has needed it, and its instance. A spent
 * instance gives way to a fresh one from the module, so the memory of a file that grew it goes.
 */
let dracoModule: WebAssembly.Module | undefined;
let draco: Promise<DracoDecoder> | undefined;

/** The Draco decoder, started from its compiled module when it has no instance that can decode. */
async function dracoDecoder(): Promise<DracoDecoder> {
	const compiled = dracoModule;
	if (!compiled) throw new GltfError('E1406', 'the Draco decoder did not load');
	draco ??= import('../scene/gltf-draco')
		.then((module) => module.dracoDecoder(compiled))
		.catch(
			decoderFailed('Draco', () => {
				draco = undefined;
			}),
		);
	const decoder = await draco;
	if (!decoder.spent) return decoder;
	draco = undefined;
	return dracoDecoder();
}

/** Forgets a decoder that did not start, and fails with E1406. */
function decoderFailed(name: string, forget: () => void): (error: unknown) => never {
	return (error) => {
		forget();
		throw new GltfError(
			'E1406',
			`the ${name} decoder did not load: ${error instanceof Error ? error.message : String(error)}`,
		);
	};
}

self.onmessage = (event: MessageEvent<GltfRequest>) => {
	const request = event.data;
	const { id } = request;
	try {
		if ('file' in request) {
			const extensions = request.extensions ?? [];
			const file = new Uint8Array(request.file);
			const container = readContainer(file, request.url, extensions);
			const decoders: GltfDecoder[] = [];
			if (usesMeshopt(container) && !meshopt) decoders.push('meshopt');
			if (usesDraco(container) && !dracoModule) decoders.push('draco');
			const cache = request.derivedCache
				? { file, module: import('../scene/gltf-cache-load') }
				: undefined;
			if (container.external.size > 0 || decoders.length > 0) {
				waiting.set(id, {
					container,
					url: request.url,
					extensions,
					decodedMemoryMiB: request.decodedMemoryMiB,
					cache,
				});
				answer({ id, needs: [...container.external], decoders });
				return;
			}
			void finish(
				id,
				container,
				new Map(),
				request.url,
				extensions,
				request.decodedMemoryMiB,
				cache,
			);
			return;
		}
		for (const [name, compiled] of request.decoders ?? [])
			if (name === 'draco') dracoModule = compiled;
			else startMeshopt(compiled);
		const file = waiting.get(id);
		waiting.delete(id);
		if (!file) return;
		const buffers = new Map(request.buffers.map(([k, bytes]) => [k, new Uint8Array(bytes)]));
		void finish(
			id,
			file.container,
			buffers,
			file.url,
			file.extensions,
			file.decodedMemoryMiB,
			file.cache,
		);
	} catch (error) {
		fail(id, error);
	}
};

/**
 * A file's parsed data: from the cache of parsed glTF files when it holds the file, else from
 * `parse`. A failed read, a refused entry, a failed write and a failed key all count as a miss.
 */
async function dataWithCache(
	cache: PreparedCache | undefined,
	container: GltfContainer,
	buffers: ReadonlyMap<number, Uint8Array>,
	url: string,
	extensions: readonly string[],
	decodedMemoryMiB: number | undefined,
	parse: () => GltfData | Promise<GltfData>,
): Promise<GltfData> {
	if (!cache) return parse();
	try {
		const module = await cache.module;
		return module.cachedGltfFile(
			cache.file,
			container,
			buffers,
			url,
			extensions,
			decodedMemoryMiB,
			parse,
		);
	} catch {
		return parse();
	}
}

/**
 * Parses a file whose buffers are all here, with the decoders of the compressed data that it holds,
 * decodes its images, and answers with the result or the reason it failed.
 */
async function finish(
	id: number,
	container: GltfContainer,
	buffers: Map<number, Uint8Array>,
	url: string,
	extensions: readonly string[],
	decodedMemoryMiB?: number,
	cache?: PreparedCache,
): Promise<void> {
	try {
		const data = await dataWithCache(
			cache,
			container,
			buffers,
			url,
			extensions,
			decodedMemoryMiB,
			async () => {
				const meshoptDecode = usesMeshopt(container)
					? await (meshopt ??
							Promise.reject(new GltfError('E1406', 'the meshopt decoder did not load')))
					: undefined;
				const dracoDecode = usesDraco(container) ? (await dracoDecoder()).decode : undefined;
				return parseGltf(
					container,
					buffers,
					url,
					{ meshopt: meshoptDecode, draco: dracoDecode },
					extensions,
					fileLimitsWithCap(decodedMemoryMiB),
				);
			},
		);
		const bitmaps = await Promise.all(
			data.textures.map((use) => decode(data, use.image, use.colorSpace)),
		);
		const transfer = new Set<Transferable>();
		for (const bitmap of bitmaps) if (bitmap) transfer.add(bitmap);
		for (const mesh of data.meshes)
			for (const p of mesh.primitives)
				for (const array of [
					p.positions,
					p.normals,
					p.uvs,
					p.uvs1,
					p.colors,
					p.tangents,
					p.joints,
					p.weights,
				])
					if (array) transfer.add(array.array.buffer as ArrayBuffer);
		for (const mesh of data.meshes)
			for (const p of mesh.extensionPrimitives ?? []) {
				for (const array of Object.values(p.attributes)) transfer.add(array.buffer as ArrayBuffer);
				if (p.indices) transfer.add(p.indices.buffer as ArrayBuffer);
			}
		for (const mesh of data.meshes)
			for (const p of mesh.primitives) {
				if (p.indices) transfer.add(p.indices.buffer as ArrayBuffer);
				if (p.bvh) transfer.add(p.bvh.buffer as ArrayBuffer);
				if (p.patches)
					for (const array of [p.patches.indices, p.patches.bounds, p.patches.words])
						transfer.add(array.buffer as ArrayBuffer);
				if (typeof p.occluder === 'object')
					for (const array of [p.occluder.positions, p.occluder.indices])
						transfer.add(array.buffer as ArrayBuffer);
				const morph = p.morph;
				for (const deltas of [morph?.positions, morph?.normals, morph?.tangents])
					for (const array of deltas ?? []) transfer.add(array.buffer as ArrayBuffer);
			}
		// Key times and values can be views of the file's own bytes, which then go along once.
		for (const clip of data.animation?.clips ?? []) {
			for (const track of clip.tracks) {
				transfer.add((track.times as Float32Array).buffer as ArrayBuffer);
				transfer.add((track.values as Float32Array).buffer as ArrayBuffer);
			}
			for (const track of clip.properties ?? []) {
				transfer.add((track.times as Float32Array).buffer as ArrayBuffer);
				transfer.add((track.values as Float32Array).buffer as ArrayBuffer);
			}
		}
		for (const node of data.nodes)
			if (node.instancing)
				for (const array of [
					node.instancing.positions,
					node.instancing.rotations,
					node.instancing.scales,
				])
					transfer.add(array.buffer as ArrayBuffer);
		// Images that the worker decoded go back as bitmaps alone.
		data.images.forEach((image, k) => {
			if (image.bytes && !isKtx2(image.bytes) && data.textures.some((u) => u.image === k))
				image.bytes = undefined;
			else if (image.bytes) transfer.add(image.bytes.buffer as ArrayBuffer);
		});
		answer({ id, data, bitmaps }, [...transfer]);
	} catch (error) {
		fail(id, error);
	}
}

/** Makes an image bitmap from a blob, as the browser's `createImageBitmap` does. */
export type ImageBitmapMaker = (blob: Blob, options: ImageBitmapOptions) => Promise<ImageBitmap>;

/**
 * The bitmap of an image that the file holds, decoded for one color space, or undefined for an
 * image that the file names by address or that holds KTX2 data, which the loader handles.
 */
export async function decode(
	data: GltfData,
	k: number,
	colorSpace: 'srgb' | 'linear',
	create: ImageBitmapMaker = createImageBitmap,
): Promise<ImageBitmap | undefined> {
	const image = data.images[k];
	if (!image?.bytes || isKtx2(image.bytes)) return undefined;
	const blob = new Blob([image.bytes as Uint8Array<ArrayBuffer>], {
		type: image.mimeType ?? '',
	});
	try {
		return await create(blob, {
			premultiplyAlpha: 'none',
			colorSpaceConversion: colorSpace === 'linear' ? 'none' : 'default',
		});
	} catch (error) {
		throw new GltfError(
			'E1412',
			`image ${k} (${image.mimeType ?? 'no media type'}) does not decode: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

function isKtx2(bytes: Uint8Array): boolean {
	return KTX2_IDENTIFIER.every((byte, k) => bytes[k] === byte);
}

function fail(id: number, error: unknown): void {
	waiting.delete(id);
	const code = error instanceof GltfError ? error.code : 'E1416';
	const message = error instanceof Error ? error.message : String(error);
	answer({ id, error: { code, message } });
}

function answer(message: GltfAnswer, transfer: Transferable[] = []): void {
	(self as unknown as Worker).postMessage(message, transfer);
}
