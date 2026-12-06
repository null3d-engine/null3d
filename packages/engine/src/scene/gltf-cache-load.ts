// The parsed glTF cache as the glTF worker loads it: the worker imports this module in a chunk of
// its own with the first file that may use the cache, so its code and the cache's stay out of the
// worker's own download. A page that loads no glTF file downloads neither.
//
// The worker parses on a miss and decodes the images on every load; this module answers with the
// cached tree when the entry is whole, and makes and stores one on a miss. A failed read, decode or
// write is a miss, so the load proceeds as without the cache.

import { VERSION } from '../shared/version';
import { derivedCache } from './derived-cache';
import {
	browserDigest,
	cachedGltfData,
	GLTF_CACHE_NAME,
	gltfCacheVersion,
	gltfFileCacheKey,
} from './gltf-cache';
import type { GltfContainer, GltfData } from './gltf-parse';

/** The parts of a worker's file request that the cache reads. */
export interface CachedFileRequest {
	file: ArrayBuffer;
	url: string;
	extensions: readonly string[];
	cap?: number;
	/** True when the parse counts the triangles whose second coordinates have no area. */
	lightMapUv?: boolean;
}

/**
 * A file's parsed data from the cache of parsed glTF files, or from `parse` on a miss. The
 * namespace's version holds the engine's version and the cache's layout.
 */
export async function cachedGltfFile(
	request: CachedFileRequest,
	container: GltfContainer,
	buffers: ReadonlyMap<number, Uint8Array>,
	parse: () => GltfData | Promise<GltfData>,
): Promise<GltfData> {
	const digest = browserDigest();
	if (!digest) return parse();
	const store = derivedCache(GLTF_CACHE_NAME, gltfCacheVersion(VERSION), true);
	const key = gltfFileCacheKey(
		{
			file: new Uint8Array(request.file),
			external: container.external,
			buffers,
			url: request.url,
			extensions: request.extensions,
			decodedMemoryMiB: request.cap,
			lightMapUv: request.lightMapUv,
		},
		digest,
	);
	return cachedGltfData(store, key, parse);
}
