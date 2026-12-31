# D-407: A host-supplied cache store and an IndexedDB store

Status: decided. A sketch names the store that keeps its derived data, or `false` for none. The engine's own store stays the default. Built: the store interface, the IndexedDB store, the sketch option and the docs.

Summary: `defineSketch`'s `cache` option takes a store of the cache of derived data, or `false`. The engine's origin private file system store remains the default, because D-311 measured it as the fastest. `indexedDbCache()` gives a store in IndexedDB for a host that needs its data beside its own records. A host may implement `CacheStore` itself.

## Question

The engine keeps derived data across visits, such as transcoded KTX2 textures and the namespaces that `assets.cache` gives. D-311 fixed that data to one store, the origin private file system. The engine chose that store for its read speed. How can a host keep the same data in a store of its own, and does the engine offer a second built-in store?

## Design

- `CacheStore` is the public interface: `namespace(name, version)` gives a `DerivedCache`, and `clear()` deletes every entry. A namespace has `get(key)`, `put(key, bytes)`, its name and its version. This is the interface that `assets.cache` already returned, so add-ons and sketches that hold a namespace need no change.
- `SketchOptions.cache` takes a `CacheStore` or `false`. The option is read in `setup`, before the sketch's own setup runs, so the first load finds the store. A scene swap reads the new sketch's option the same way. The assets loader gives the engine's own store once, so `Textures` keeps it for a later sketch without the option. The page's `?derived-cache=off` switch still wins and keeps no data.
- The store object lives in the sketch's thread. A sketch module is imported in the sketch worker. So `indexedDbCache()`, or a host's own store created in that module, is reachable from every load. A store made on the page cannot cross to a worker, and the engine does not proxy it.
- `indexedDbCache(options)` is the second built-in store, from the entry point `@null3d/engine/cache`. It keeps entries in two object stores: the bytes and the metadata. It writes the same entry header as the engine's own store, so a damaged entry misses and is made again. An entry's metadata holds its producer, version, last-use hour and size, so a trim reads the small records alone.
- The IndexedDB store keeps one budget across its namespaces. `maxBytes` sets it. Without that option, the store takes a tenth of the browser's allowance, as the engine's own store does. Past the budget, it deletes the entries used longest ago.
- A store clears through its own `clear()`, which the interface requires. A host's request to free space calls it, and a store of the engine's own kind is not a public object.
- The engine does not change its default store. D-311 measured IndexedDB reads 1.9 to 5.2 times slower than the sync handles that the file system gives on the Apple devices. It also wrote a batch of 120 blocks in 952 ms in Safari. The IndexedDB store is opt-in. Use it when a host wants its derived data in the database it already uses, or where the environment has no origin private file system.

## Options rejected

- Make IndexedDB the default. D-311 measured it slower for the data the engine makes, above all for a scene's batch of textures.
- Let the page pass a store to `createEngine`. The store would have to cross to the sketch worker, and the engine would proxy every byte through the page. The sketch module is the thread that runs the loads.
- Cache parsed models in the same change. A parsed model is engine objects and GPU resources, not bytes. It needs a separate design for what is serialised and how a prefab is rebuilt.
- Report hits and misses through `assets.onProgress`. Downloads still report bytes, and a host can count a hit by its own store's calls. A second counter would need a new channel shape.

## Consequences

- `packages/engine/src/scene/derived-cache.ts` holds `CacheStore` and the default store.
- `packages/engine/src/scene/indexed-db-cache.ts` holds `indexedDbCache` and its entry database.
- `packages/engine/src/cache.ts` is the public entry point `@null3d/engine/cache`, which the sketch imports. The main entry exports the types only, so a page that names no store does not carry the store's code.
- `defineSketch`'s `cache` option sets the store on the sketch's textures before the setup runs. The KTX2 loader and `assets.cache` take their namespaces from that store.
- A sketch without the option keeps the engine's own store, and the page's switch still turns every store off.
- Docs: `api/assets` (Caching and the store you write), `api/sketch` (the option), and the develop skill's API quick reference.
