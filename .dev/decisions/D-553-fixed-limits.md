# D-553: Low, Medium and High hold fixed limits on memory and pixels

Status: decided by the owner, and built: the four limits, the drops, the figures in `engine.measure()` and in the stats overlay, and the check of the showcases. The texture limits come from [D-12](D-12-memory-budgets.md). The geometry and shadow limits are placeholders until the shipped scenes are measured.

Summary: Low, Medium and High each hold one number for texture memory, geometry memory, shadow map memory and the canvas's pixels, the same in every scene. A page asks for less, and raises a limit only on purpose, with `raiseLimits`. Ultra has none on desktops. Past a limit the quality drops: coarser mips, coarser levels of detail, smaller shadow maps, a lower pixel ratio.

## Question

A preset set a texture budget that any page could raise, and nothing held the memory of meshes, of shadow maps or of the canvas. So a scene at High could cost far more than another at High, and a preset promised nothing about cost. What does each preset promise, and what happens to a scene that asks for more?

## Rule

The owner's rulings:

- Low, Medium and High are fixed limits. Each is one number for each preset, with no exception for a scene. A page or a scene can ask for less.
- A page may raise a limit on purpose, with a clear option.
- Ultra has no limits on desktops.
- Phones and tablets keep their limit of 1,008 MiB of texture memory on every preset, Ultra included.
- High draws at full resolution.
- A full limit lowers the quality. Nothing disappears.

## Data

| Limit | Low | Medium | High | Ultra | Where the figure comes from |
| --- | --- | --- | --- | --- | --- |
| `textureMemoryMiB` | 256 | 512 | 1,024 | none | D-12, which measured where a tablet's tab dies |
| `geometryMemoryMiB` | 128 | 256 | 512 | none | not measured: a placeholder |
| `shadowMemoryMiB` | 16 | 72 | 256 | none | not measured: placeholders from the shadow settings below. High's waits for a measurement on a Mac |
| `maxPixels` | 3,686,400 | 8,294,400 | 20,358,144 | none | display sizes: 2560 x 1440, 3840 x 2160 and 6016 x 3384 |

The presets' own shadow settings, with every tile in use, come from their sizes: 2 bytes for each texel of the shadow map and 4 for each texel of the atlas.

A hero shadow is one more layer, and gives every layer its size.

| Preset | Shadow map | Atlas | Both | Both with a hero and 2 lamps | Both with a hero and every tile |
| --- | --- | --- | --- | --- | --- |
| Low | 4 MiB | 4 MiB | 8 MiB | 16 MiB | 24 MiB |
| Medium | 24 MiB | 8 MiB | 32 MiB | 72 MiB | 168 MiB |
| High | 24 MiB | 64 MiB | 88 MiB | 72 MiB | 296 MiB |

So each limit holds the preset's own settings with every tile in use, and a hero shadow at its full size beside two spot lights, or 13 on High. With more lamps, every tile draws at half its side, and the hero's shadow gets coarser when that lamp starts to cast. With every tile in use, the hero draws at 512 texels on Low and at 1,024 on Medium and High.

High's limit is larger than its own settings need. A light can name a larger map than the preset's, as a scene with a wide view does for fine shadows close by. Four cascades of 4,096 texels take 128 MiB, and with High's own atlas 192 MiB. The first number was 96 MiB, which drew those cascades at 2,048 texels and changed the look of such a scene. The kept maps of still casters ([D-282](D-282-static-shadow-cache.md)) take the rest: 128 MiB for those four cascades while no lamp casts. The larger number let such a scene keep all four, but its frames got shorter still with maps of 2,048 texels, which take 64 MiB in all. The limit stays, for a page that asks for larger maps or has many lamps.

How the data is produced: `bun tools/showcase-limits.ts` opens each showcase at each of the three presets and writes what it takes to `tools/showcase-limits.json`. With `--survey`, it opens every demo and prints the figures.

## Look

A scene within its limits draws as it did. A scene past one draws what the engine's own lighter settings draw: the next mip level, the next level of detail, a shadow map of half the side.

## Decision

**The settings.** Each limit is a quality setting that changes during play. The page's options and `quality.set` take any value above the setting's floor, `Infinity` included. The engine applies the lower of the value and the preset's limit, and a development build warns of a larger value. It keeps the value that was asked, so a switch to a heavier preset gives the page as much of it as that preset allows.

A sketch reads the settings and the preset through a view that takes no write. The engine keeps the values, and cuts all of them again at each change that it applies, whichever setting the change names. A read allocates nothing.

**Raising a limit.** `createEngine({ raiseLimits: { textureMemoryMiB: 1536 } })` raises the limits that it names, and `engine.raiseLimits(limits)` replaces them during play. The names and the ranges are those of the settings, and another name or value fails with E1213.

- The verb in the name says what it does, and the object holds the raises alone. An existing option that grows a flag, or a value that means "past the limit", would hide a raise among settings that lower. So a larger `textureMemoryMiB`, at the start or in `quality.set`, is still cut.
- Each number holds on every preset whose own limit is lower: the limit is the larger of the two. So a change of the preset never takes a raise away, and a raise never lowers a heavier preset. A number for one preset alone would vanish when the calibration picks another. The cost is that a weak device on Low gets the raise too, so a page that means strong devices alone reads `engine.mode.preset` and calls the method.
- A lower value of the setting still wins over a raise, on every preset. A limit that nobody lowered holds the whole raised number.
- A call during play replaces the whole object, so the page's last call says all that is raised, and a call without limits takes everything back.
- Phones and tablets keep 1,008 MiB of texture memory, since that number comes from tabs that died. The other three rise there too. No measurement gives a hard number for them, and the page asked on purpose.
- Only the page has the method. The raise reaches the sketch thread as a message of the engine, which the sketch's handlers never see. The method that takes it has a symbol as its key and stands in no type of the API, so `ctx.quality` offers no call that raises. This stops mistakes, and is no wall against code that sets out to pass it.
- A development build warns once for each page, with the raised limits and their numbers. A production build holds no such text.
- No example uses it, and a unit test reads their sources to keep it so. They show what the presets promise.

**Textures.** D-69's drops stay. The store used to act 5% past the budget; it now acts at the budget, so textures that can drop never stay over it. It packs the arrays first, asks again, and drops levels only until the sum fits, so textures that fit keep every level. A level comes back once the textures fit 5% under the budget with it. At most 8 textures drop a level in a frame, so a load can pass the budget for some frames.

The targets of render passes count toward no drop, nor in `used` or `asked`. The render graph makes them at the size that the sketch names, and the pass's own shader may rely on that size, so a cut would break the page's pass. A drop of a texture's level for a target would lower the picture of textures that fit. The figure `gpuBytes` and the overlay's `GPU textures` line show the targets. A development build adds them to the textures before it compares with the limit, and warns once where both together pass it.

**Geometry.** The limit counts the vertex and index buffers of every mesh, and the morph deltas. Near it, a buffer grows into the room that is left, and past it, the buffers first give up most of the room that they keep for growth. They keep a sixteenth, or each mesh that follows would send its whole page to the GPU again.

Then a mesh with levels of detail loses its finest triangles. The base mesh takes the triangles of the next level, with only the vertices that the levels left still use. Its id stays, so each object, instance row and shadow that draws it draws the coarser level, and a ray tests the coarser triangles.

The engine keeps a copy of the mesh's whole data in its own memory, and gives the level back once the meshes fit 5% under the limit. A mesh loses at most 3 levels. The mesh that lost the fewest goes first, then the one that frees the most bytes. A later stage of a staged model waits for room before it downloads.

A frame drops or restores at most 64 levels, and starts no more once those took 4 MiB of copies. The pages close the gaps in a frame of their own: once a quarter of their bytes is out of use, or at the end. So the change of a thousand models spreads over many frames, and the meshes can stay past the limit for that time.

A large mesh does not wait for that frame. A step writes the new data behind the old, so the GPU would hold both for a frame. The pages close the gaps before the upload in three cases:

- The drops of a frame took 4 MiB of copies, and a quarter of the pages is out of use.
- Levels come back, and would pass the limit together with the data that they replace.
- A call named a mesh's own data and got all its levels back, while the meshes are past the limit.

The buffers decide what room they keep from the sizes that the upload needs, and not from those before it. A page's room to grow leaves out what the pages after it need.

So one frame can send every page of the meshes again, and no fixed size bounds its work: the 4 MiB only keep a frame from starting another step. That was so before the gaps closed early too. No browser run has timed the frame in which a large mesh changes its level.

The meshes still pass the limit for a short time while content loads. A mesh drops no level before its planned levels have all arrived, one in each frame. Smaller steps can leave up to 4 MiB of old and new data, beside the quarter of the pages. The `fixed-limits.html` test page shows the size, with one sphere of 25.5 MB, a limit of 25.2 MB (24 MiB) and a software GPU. The highest sample of `limits.geometry.used`, of about one a second:

| Build | WebGPU | WebGL2 |
| --- | --- | --- |
| Old and new data in one upload | 56.9 MB | not sampled |
| Gaps closed before the upload | 29.5 MB | 31.4 MB |

The figure counts the buffers that the engine holds. The browser can keep a replaced buffer until the GPU has finished with it, which no figure shows.

A native test build on a Linux computer that other work kept busy timed one frame's pass. It is no figure for a browser. The scene held 2,000 models of 512 triangles, each with two coarser levels:

| Frame | Shared buffers (WebGPU) | Small pages (WebGL2) |
| --- | --- | --- |
| The slowest of 38 frames that drop 2,000 levels | 4.2 ms | 1.7 ms |
| The slowest of 34 frames that give them back | 6.6 ms | 13.3 ms |
| A mesh arrives while no mesh can drop more | 0.24 ms | 0.28 ms |

The last row was 5.8 and 9.8 ms while the pass searched every parked mesh for each chain of levels. It now looks each one up by its id. A frame that changes no mesh and no limit runs no pass.

**Shadow maps.** The directional lights' map and the atlas of spot and point lights share one limit. While both pass it, the one that takes more bytes draws at half its side, down to 256 texels. The cascades and the tiles keep their number, so every light keeps its shadow, and the sun's shadows keep their reach. The kept maps of still casters ([D-282](D-282-static-shadow-cache.md)) take only what both leave of the limit, so they go first.

**Pixels.** The page sizes the drawing buffer. A canvas with more pixels than the limit keeps its shape, and draws at a lower pixel ratio. High's number holds a 6K display, so High draws every display up to that size at full resolution. It is no speed tool: it does not promise a frame rate on a 5K or a 6K display.

**What cannot shrink.** A mesh goes over the limit when it has no levels, has morph targets, draws a cluster tree, or has vertices that the sketch rewrites. So does a texture without a file to load again. It still draws.

**No silent loss.** A development build warns once at the first cut of each limit, with what the scene asks for and what it draws with. It speaks only while the scene asks for more than the limit. A level that went for content which left since is no cut of the scene as it is, and the 5% band can hold it back. Texture and geometry warnings wait for 60 frames in which no more levels drop, and for 600 frames at most, as a scene that streams never settles. Content that stays past a limit gets one more warning, which names the largest three. The sums and the texts are built only for a warning that comes. The canvas's warning names a heavier preset only where the preset's own number cuts, and the page's `maxPixels` where that is lower. The warnings have no code: a coded warning belongs to a call that raises and lists it, and these come from a frame, as the engine's other warnings of a full table do.

**The figures.** `engine.measure()` gives `limits`, with `used`, `asked`, `limit` and `cut` for each cost. The stats overlay's Memory tab shows what is used beside each limit. `asked` counts content alone: no room for growth, no free layer of a texture array, and no texture that the scene let go. So it does not depend on the order of the loads. A finer stage of a model that waits for room counts in `asked` and is a cut. The stages after it do not count, because the model asks for them only once that one draws. So a scene with several stages past the limit can ask for more than the figure says.

**The showcases.** No showcase page draws in CI. So `tools/showcase-limits.json` records what each one takes at Low, Medium and High, and a unit test judges the record. The tool writes a figure only for a whole camera route without an error in the console. The test fails when a cost passes its limit, when the engine cut something that the test does not list, and when a showcase's files or a limit changed since the figures. It cannot see a change of the engine that makes the same scene take more.

Rejected:

- An error past a limit. The scene would not draw on the preset at all, where a coarser picture costs little.
- Refusing an object, a light's shadow or a texture past a limit. Something would disappear, against the rule.
- A raise through the option that lowers, as `textureMemoryMiB` did. A page would pass a limit without a word that it does.
- A raise that a sketch can ask for in `ctx.quality`. A scene could then lift the limits of the page that shows it.
- A limit for each scene, or a larger one for the showcases. The owner ruled one number for each preset.
- Fewer cascades or tiles past the shadow limit. Shadows far away, or whole lights' shadows, would disappear.
- Choosing a coarser level when each object is drawn, with every level kept on the GPU. It saves work for the GPU and frees no memory.
- A pixel limit of 3840 x 2160 at High. A 5K or a 6K display would draw below its own resolution, against the ruling that High draws at full resolution.

## How three.js handles it

three.js has no quality presets and sets no limits. Its shadow map takes the size that the light names, up to the largest texture of the device. `renderer.setPixelRatio` caps the pixels where the app asks. An app that wants a limit counts its own geometries and textures, as `renderer.info.memory` gives their number and not their bytes.

## Consequences

- `packages/engine/src/quality/presets.ts` holds the limits, and `holdLimits` applies them. `packages/engine/src/sketch/memory-limits.ts` sends them to the core and warns.
- `crates/null3d-render/src/meshes/fit.rs` drops and restores levels of detail, and `shadow_memory.rs` fits the shadow maps. `packages/engine/src/page/canvas-watch.ts` fits the canvas.
- A mesh that dropped a level keeps its whole data in the engine's WebAssembly memory. The geometry limit frees GPU memory alone.
- Two engines on one page each get the whole limit.
- The geometry limit leaves out the tables of a mesh's cluster tree, which is content that cannot drop.
- A single shadow atlas above 1 GiB still fails with E1501 on Ultra.
- A larger `textureMemoryMiB` on Low, Medium or High draws with the preset's own value. The page moves the number to `raiseLimits` to keep it.
- With a raised limit, a preset promises neither its speed nor its memory. The record of the showcases says nothing about such a page.
- The docs are in [Quality presets](../../docs/concepts/quality-presets.md#fixed-limits), and [Examples](../examples.md#the-showcases-and-the-presets-limits) covers the showcases' record.
