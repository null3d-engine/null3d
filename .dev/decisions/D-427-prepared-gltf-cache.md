# D-427: Keep a parsed glTF file in the cache of derived data

Status: decided, and built. The glTF worker keeps each parsed file in a namespace of the cache of derived data. A repeat load reads it back instead of parsing. The public warm-up call that fills the cache before a load is not built yet.

Summary: A parsed glTF file, its vertex arrays included, is kept in the cache of derived data. Its key holds its bytes, its external buffers, its address, the registered extensions and the decoded memory cap. A repeat load of a 1 MiB model took 0.68 ms against 1.90 ms with the cache off, a saving of 1.22 ms. The images still decode.

## Question

Does the glTF worker keep the result of a parse between visits, and what does its key name?

## Rule

A repeat visit skips work that an earlier visit did. A cached value is keyed by every input it was made from, so it never goes stale ([AGENTS.md](../../AGENTS.md#design-principles), the cache's rule in [D-311](D-311-derived-data-cache.md)). An entry costs one read and saves the parse, so a miss that costs a little more than a parse is allowed.

## Data

| Path | Median of 21 rounds |
| --- | --- |
| Cache off: read the container and parse | 1.90 ms |
| Cache on, miss: key, read, parse, encode and store | 2.84 ms |
| Cache on, hit: key, read, get and decode | 0.68 ms |
| The key alone, with its SHA-256 of the file | 0.43 ms |

The file is `tests/pages/assets/models/cluster-terrain.glb`, 1,006,944 bytes, with meshopt-compressed views. The parse decodes them with the meshopt decoder. The machine is an Apple M3 Max with 36 GiB. The 1-minute load was 7.53 at the start and at the end.

The run reads the file in Bun. It waits for a quiet computer through `waitForQuietLoad` in `tests/lib/cost-runs.ts`, then warms up five parses. It takes the median of 21 rounds of `readContainer` and `parseGltf`, of a missed `cachedGltfData` and of a hit. The entry is 2,569,359 bytes, because the parse expands the compressed views into arrays.

The hit saves 1.22 ms of the 1.90 ms path, 64 per cent. A miss costs 0.94 ms more than the path with the cache off.

## Look

The options look the same: a hit returns the same tree that a parse makes, and the images decode on both.

## Decision

1. **A namespace of its own.** The worker keeps parsed files in `null3d-gltf-parse` in the cache of derived data. The namespace's version is the engine's `VERSION` and a layout constant, so an engine upgrade starts with no entries. A change to the entry format or the shape of the parsed data bumps the layout, even when a parser change forgets one.
2. **The key names every input.** It holds the SHA-256 of the file's bytes and the hash of each buffer that the file names by address, in buffer order. It holds the file's address, the registered extension names sorted, and the decoded memory cap. The address matters because the parsed tree holds absolute addresses, and the sorted names keep handler order out of the key.
3. **The worker uses the engine's default store.** A store that a sketch passes to `defineSketch`'s `cache` option lives in the sketch's thread, so the worker cannot read it. A custom store, `cache: false` and the page's `?derived-cache=off` switch skip the cache, and each load parses as a first visit does.
4. **The images still decode.** An `ImageBitmap` cannot be stored, so the worker makes the bitmaps from the image bytes on every load, on a hit too. The entry holds the image bytes the file holds.
5. **The cache loads in a chunk of its own.** The cache code and the store would push `gltf-worker.js` past its 18 KB Brotli budget. The worker imports them with the first file that may use the cache, in `gltf-cache.js` (11.7 KB raw, 3.6 KB Brotli). The worker is 58.8 KB raw and 18.0 KB Brotli, within its budget.
6. **A failed step is a miss.** A read, a decode of the entry, the key and a write are each wrapped, and each failure parses the file and returns the parse. A parse that fails stores nothing.

## Options rejected

- **Cache the decoded image.** An `ImageBitmap` is a browser object and cannot be stored, so the worker decodes the images again on every load.
- **Key by the file's address or its validator alone.** The textures inside one file share the file's address and validator, and a server that sends no validator would leave files out. The content hash names the bytes.
- **Leave the address out of the key.** The parsed tree holds the absolute addresses of its images and buffers, so one file read at two addresses would return the first address.
- **Read a sketch's own store from the worker.** A store belongs to the thread that made it, and the page cannot reach a sketch worker's. The worker skips the cache instead.
- **Keep the cache code inside the worker.** The build measured 72,142 bytes raw and 21,644 bytes Brotli with it in place. That is over the 64 KB and 18 KB budgets that a first-use file holds. A chunk of its own keeps both within budget.

## Consequences

- `scene/gltf-cache.ts` holds the key and the entry's serializer, and imports only types.
- `scene/gltf-cache-load.ts` holds the worker's path through the default store, in a chunk of its own.
- `scene/gltf-worker.ts` imports that chunk when the sketch uses the default store, and asks for the cache's flag in the glTF request.
- `scene/textures.ts` reports whether the sketch uses the default store, which `scene/assets.ts` passes in the glTF context.
- `tools/lib/size-report.ts` names the new chunk, so the size report counts it.
- [Hosting](../../docs/getting-started/hosting.md#caches-between-visits), [Assets](../../docs/api/assets.md#the-cache-of-derived-data), [Start time](../../docs/guides/start-time.md#let-the-browser-keep-the-files) and the develop skill's performance reference name parsed models in the cache.
