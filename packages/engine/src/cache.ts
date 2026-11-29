// The cache of derived data's entry point: the IndexedDB store that a sketch may name in
// `defineSketch`'s `cache` option, and the types of a store. It sits apart from the engine's main
// entry, so a page that names no store downloads none of its code.

export type { CacheStore, DerivedCache } from './scene/derived-cache';
export { type IndexedDbCacheOptions, indexedDbCache } from './scene/indexed-db-cache';
