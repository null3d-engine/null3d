# D-430: Report the material table's places and the texture memory, and keep the table's size fixed

Status: decided. The places reach `engine.measure()`, `engine.capabilities` and E1501's message,
and development builds warn once for each sketch. `engine.measure()` also reports the texture
memory against its budget.

Summary: The material table keeps 1,024 places on both GPU paths and on every device, and no
option sizes it. The sketch thread publishes the places taken and the places that destroyed
materials hold after each frame, in two control slots, which `engine.measure()` reads. A
development build warns once for each sketch at 768 places taken, three quarters of the table.
The texture memory comes through the memory figures, which the engine's threads publish while any
reader samples, and in every frame while a measurement runs.

## Question

How does an author learn how near a scene runs to the material table's limit? Should the page
size the table when the engine starts? How does a test check that a scene stays under its texture
budget?

## Rule

Every figure is the same on both GPU paths (design principle 9), and a figure that the docs give
holds on every device. Reading the places costs a frame a few calls at most, and allocates nothing
(hard rule 1).

## Data

| Table on the GPU | WebGPU | WebGL2 |
| --- | --- | --- |
| Rows | A storage buffer of 1,024 rows of 592 bytes: 606,208 bytes | A data texture of 2,048 rows: one per material, then one per material's custom values |
| Custom values | A data texture of 1,024 rows | In the same texture |
| Limit that sets the size | None: 128 MiB of portable storage binding leaves room for far more | 2,048 texels, the smallest texture that WebGL2 allows |

How the data was produced: the sizes come from `create_fixed` in both frame builders, and the
unit tests `the_material_table_holds_as_many_materials_on_every_webgl2_device` and
`the_material_table_holds_as_many_materials_on_every_webgpu_device` hold them.

| Texture figure | WebGPU | WebGL2 |
| --- | --- | --- |
| Bytes that the browser test sums on its own | 5,814,284 | 5,989,060 |
| Growth of `textures.usedBytes` | 5,814,284 | 5,989,060 |
| Growth of `textures.residentBytes` | 5,875,724 | 6,050,500 |
| Free layers in that growth | 61,440 | 61,440 |
| The format that the KTX2 file took | `etc2-rgb8unorm` | `bc7-rgba-unorm` |

How the data was produced: `tests/image/texture-memory.spec.ts` makes five textures, sums their
bytes from size, format and levels, and compares each figure's growth with the sum. The maps are a
1024 x 1024 data map, a 512 x 512 KTX2 file and a 64 x 64 light map. The others are a cube of
32 x 32 faces and an 8 x 8 x 8 grading table. The same figures came from Chrome on an Apple GPU
and on SwiftShader.

## Look

The options look the same, because they change only what the engine reports.

## Decision

- The size stays fixed at 1,024. On WebGL2 the texture's 2,048 rows are the most that every
  device allows. A larger table there would fit only devices with larger textures, so the limit
  would differ by device. A larger table on WebGPU alone would let a scene that draws on WebGPU
  fail on WebGL2.
- The sketch thread stores the places in two control slots after each frame, for two core
  calls with no arguments and two stores. The development warning reads them in every frame
  anyway, so they do not wait for a reader as the memory figures do. The page reads them when
  `engine.measure()` ends.
- A message from the page to the sketch thread was rejected. Its answer would wait for a frame,
  and the measurement would need a reply of its own.
- The places taken count each destroyed material that still holds its place. A destroyed material
  gives its place back only at a rebuild of the draw tables that finds no object or batch using
  it. So a setup that destroys materials and makes new ones holds both sets until the next frame.
  The count shows those places as `waiting`, and E1501's message names them.
- A scene swap destroys the old scene's materials before the new setup runs. The new setup shares
  the table with them until its first frame, and the docs state this limit.
- The warning comes from the frame step, which reads the places already, so a material's creation
  costs no extra core call. It names the sketch module's address, which a swap replaces. The mark
  of three quarters leaves 256 places, room for a scene to see the warning before a load fails.

### Texture memory

- `engine.measure()` returns `textures`. It gives the bytes that textures use, and the bytes that
  they hold with the free layers of their arrays. It also gives the budget, the used bytes by kind,
  and every GPU texture that the thread that draws holds. The budget compares the resident figure,
  so a test that asserts it under a budget asserts what the engine enforces.
- The memory figures publish while any reader samples, a measurement among them. A second path for
  the measurement alone would duplicate the figures. While a measurement runs, the sketch thread
  publishes them in every frame, so the measurement ends with the newest frame's figures.
- The overlay alone keeps one frame in eight. A frame costs a few more core calls only during a
  measurement. The development build's memory register still runs only for the overlay, which
  alone shows it.
- The figures take the Float64 region of the metrics header, not Int32 control slots, so a total
  above 2 GiB keeps its value.
- The sketch thread counts its publishes in one more figure, which it writes last. A measurement
  notes the count when it begins. When the count has not moved at its end, no frame ran, as in a
  hidden tab, and `textures` is null. The figures would otherwise be zero or an earlier reader's.
- The thread that draws counts its publishes of the GPU memory the same way. When its count has
  not moved, `gpuBytes` alone is null, because that thread drew no frame of the measurement.
- The used bytes come from the texture store's existing figure call with three new fields, one per
  kind, rather than new core functions. Each field walks the store's arrays, which number in the
  tens.
- A texture counts once its array's GPU texture has room for it. A texture that moves to a smaller
  array, after a budget drop, counts in its new array alone.
- A texture that loads its levels again at another size counts at both sizes until the new levels
  take its place. The GPU holds both, and the budget's resident figure counts both. Leaving one
  out would make the used bytes disagree with the figure that the budget compares.
- The GPU-wide figure leaves out the canvas's own drawing buffer, which the browser makes.
- The split follows the store's own kinds: 2D arrays, cube textures and 3D textures. A split by
  material slot was rejected. One texture can fill several slots of several materials, and the
  store learns no slot when it makes a texture.
- The GPU-wide figure comes from the thread that draws. It counts render targets, the engine's
  short-lived textures, and on WebGL2 the spare texture that mip levels pass through. So it is not
  an exact sum of the store's figures, and the docs say so.

## Consequences

`engine.capabilities.maxMaterials`, `FrameMetrics.materials` and the E1501 message give the
places. The materials page and the engine page state the limit, and the error page's table gives
it for both GPU paths. `FrameMetrics.textures` gives the texture memory, and the stats page states
its limits. The develop skill's performance reference and its quick reference name the figures.
