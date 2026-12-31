# D-229: Draws whose instance count the GPU writes

Status: decided, for the owner's review; the owner chose to convert the rows on the GPU. Built: the
opaque main-view path on WebGPU and the CPU-filled batch on WebGL2; the
count copied into the indirect draw of the camera's view and of every shadow view that draws, after
the last compute step; the conversion of the world rows to camera-relative rows; the `ready`
callback that gates a draw; and the night town's pines, the hook's first real user. Not built: the
transparent path, a draw in a reflection or a scene pass, and a shadow count of the casters' own,
since one conversion and one count serve every view. Task: M3-E9.

Summary: An add-on's instance draw reserves one indirect entry in each view's draw buffer, and the
engine copies the add-on's count word into that entry after every compute step and before the pass.
The count word and the per-instance buffer are engine-created buffers of the draw, so the add-on's
compute pass writes them like any other storage and the engine adds no second compute surface.
WebGL2 has no compute, so the draw is an unculled instance batch that the page fills, and the same
shader reads the same rows on both paths. The draw records at the opaque point in the main view
alone; the shadow views read the same converted rows and the same GPU-written count.

## Question

Hook H2 asks for a draw whose live instance count the GPU writes. What does the add-on write, how
does the count reach the draw's indirect arguments, what does the engine copy and when, and what
happens on WebGL2?

## Rule

The hook table of [D-418](D-418-public-hooks-and-marketplace.md) sets the hook rules, and [D-173](D-173-addon-hooks.md) sets one place per feature and the public API. A count that a compute pass writes must be final before the pass that reads it
begins, because Apple's WebKit copies each indirect draw's words when the pass opens. A GPU-written
count cannot be bounded by the engine without an extra pass, so the add-on keeps it within the
capacity and the docs say so.

The count's buffer and the draw's indirect arguments are the engine's, not the add-on's: an add-on
that handed the engine a raw buffer would own a surface that the engine must validate and keep.

A session fixes its GPU path at its first frame. A draw that arrives later draws on that path, so a
scene may load its plants after its first frame on every device.

## Data

What the engine provides:

- **The indirect draws.** Each view owns a buffer of indexed indirect draws, one entry (five words)
  per layout draw and per occlusion phase, with `INDIRECT | STORAGE | COPY_DST` usage. The culling
  shader adds visible sources with `atomicAdd` on each entry's instance-count word.
- **The count surface.** Without this hook, no compute pass binds a buffer for an add-on, and no
  draw takes its count from memory that the page does not write through the CPU.
- **The compute surface (M3-E8).** One storage texture at a fixed binding. [D-418](D-418-public-hooks-and-marketplace.md)'s H1 shape keeps
  it one texture and defers a storage buffer to its first user, which is this hook.
- **WebGL2.** No compute shaders and no storage buffers. The engine's instance batches carry a
  capacity, an active count and per-row matrices, and their rows are culled by the CPU.
- **A batch's rows.** The engine culls a batch row by its sphere, unless the batch is unculled, as
  a screen-sized sprite batch is.

## Decision

### The public shape

```ts
const description = defineFeature({ name: 'splats', frame: 'opaque', kind: 'draw', views: ['main'] });
const draw = await scene.addComputeInstances(description, { shader, vertices, capacity, count });
draw.counts     // the engine's one-word count buffer, for the add-on's compute pass
draw.instances  // the engine's capacity of 16-float instance rows, for the same pass
draw.setCount(n);                        // the count word's start, and the CPU path's count
draw.setInstances(rows, n);              // the CPU fill, on WebGL2 and before compute
```

Each instance row is the engine's own: three world-matrix rows with the translation in each row's
`w`, then the ids. A full shader reads a row through `find_instance`, so the same shader draws the
same picture on both paths.

### WebGPU

- The draw's object is unculled and gets a bucket of its own. The object takes bounds of its own
  whatever its flags say, so its bucket names the draw and its buffers. With the bounds that the
  unculled flag gives, which several objects share, the bucket holds no object. It then names no
  feature draw, binds the view's compacted instances, receives no count and draws nothing on
  WebGPU core and in compatibility mode. The unit test sets the flag that the adapter sets, and
  also covers an object with no bounds flags at all.
- The layout marks its bucket table entry `HIDDEN`, so the culling shader never visits it and never
  counts it. The bucket's draw is recorded as `DrawIndexedIndirect` from the view's existing buffer,
  so the sizing, the bundles and Apple's argument copy stay as they are.
- The frame writes the page's count into the count buffer before its compute steps, so a scene
  without the add-on's compute still draws, and the add-on's compute replaces the word in the same
  frame.
- The render graph's `after_all_compute` step records once, when the plan leaves its compute steps
  for the first render step. A copy between buffers needs a place outside every pass. There the
  frame converts the rows ([The rows are converted on the GPU](#the-rows-are-converted-on-the-gpu)).
  Then it copies the count word into the instance count of each of the bucket's indirect draws.
  One point keeps both buffers final before the first reader and records each copy once per frame.
- A hidden object's entry keeps the reset's zero and its count is not copied, because culling does
  not remove it the way it removes a hidden object in any other bucket.
- The engine's camera-relative copy of the draw's rows binds at vertex slot 1 in place of the
  view's compacted instances.
- A scene that holds a feature-instance draw takes the indirect path for the whole session. The
  direct-draw path, which the start-up probe picks on Apple's GPUs
  ([D-174](D-174-apple-gpu-direct-draws.md)), counts every other draw on the CPU. The first frame
  picks the path before it creates any path state, and a scene that holds such a draw by then takes
  the indirect path.

### A draw that arrives after the first frame

The path choice is final, also after a lost GPU. A draw that the scene adds after the first frame
draws on the path that the builder has. On the direct path, each view that draws such a bucket then
makes its buffer of indirect draws. The frame writes the template's words of these buckets alone,
copies the add-on's count over them as on the indirect path, and records one `DrawIndexedIndirect`
for each. Every other bucket still draws with the count that the CPU found.

A page loads its large models after the first frame, so its first picture comes early. Creek's sedge
arrives so. An engine that refuses such a draw stops the page on the devices that draw directly.

The render test `a_draw_made_after_the_first_frame_draws_on_the_direct_path` records a first frame
on the direct path, adds a draw, and finds its reset, its count copy and its indirect draw in the
camera's view and in a shadow view. The page test `a feature-instance draw that arrives late draws
the same frame on both paths` compares the pictures of the two paths.

### WebGL2

- The draw is an instance batch of the capacity, marked unculled: the page's count decides what
  draws, not the frustum.
- `setInstances` splits each 16-float row into the batch's position, rotation and scale. A sheared
  matrix does not split, which the docs state.
- `setCount` sets the batch's active count, and the CPU path draws exactly that many rows.

### The shadow views take the GPU's count

A shadow view draws the instances that the GPU counts. The grass add-on's GPU grass is such a
caster: near grass casts shadows, and its shadows must follow the count that the GPU wrote. No
shadow view falls back to the page's count for a draw that the copy reaches.

The frame copies each draw's count word into the bucket's reserved indirect entries of the camera's
own view and of every shadow view that draws in the frame, once every compute step has ended and
before the first render step, as it already did for the camera. A cascade and a tile each own a copy
of the casters' indirect buffer, so the copy reaches one of them per drawn view. The casters'
indirect template stays at the reset's zero: a shadow view that the copy does not reach draws
nothing rather than a stale page count. The page's count still fills the templates of the views the
copy does not reach: the camera's mirrors, probes and canvas views, and the outline, skin, tone and motion
views.

The render test `a_shadow_view_draws_the_count_that_the_gpu_writes` checks that each cascade's
indirect buffer takes the count word after the last compute dispatch and before the first render
pass. The limits unit test (`pipelines.test.ts`) counts the two layouts this hook adds: the
conversion's (`LAYOUT_FEATURE_ROWS`) and the add-on compute pass's
(`LAYOUT_COMPUTE_INSTANCE_BUFFERS`).

Consequences:

- No API reports a GPU-written count: the CPU cannot read it, and `feature_shadow_count` does not
  exist.
- A hidden draw copies nothing into any view, so it casts no shadow either.
- The per-frame cost is one 4-byte copy for each draw entry of each drawn shadow view, beside the
  camera's.

### Rejected

- **A second buffer surface for compute.** The count is a buffer that a compute pass writes, so
  this hook is the storage buffer that [D-418](D-418-public-hooks-and-marketplace.md)'s H1 shape deferred. The engine makes the buffer and
  the pass binds it; the add-on declares no layout of its own.
- **A separate count buffer copied into the indirect draw by a pass of its own.** The copy sits
  outside every pass; a pass would add a pipeline and a dispatch to every frame.
- **Writing the add-on's word straight into the indirect entry.** A storage binding's offset must
  meet the device's alignment, which the indirect entry's count word does not, and the entry is the
  engine's to reset.
- **Culling the draw on the GPU with the engine's cull.** The add-on's compute is the cull; a
  second one would count what the add-on already rejected.
- **Converting the rows as they reach the buffer.** The engine would add the camera offset to a
  page's rows when it uploads them, and give the add-on's compute pass the camera offset in its
  block. That repeats an upload of the drawn rows in every frame where the camera moves.
- **Moving a session to the indirect path after its first frame.** The direct path builds no cull
  pipeline and no bundles. A late move would rebuild every GPU object of the session in the middle
  of a frame. The draw's own indirect entries cost a write and a copy for each view instead.
- **Refusing a draw that arrives after the first frame.** The page then shows nothing on the devices
  that draw directly, and works on every other device, so its author does not see the fault.

## Consequences

- The public API is experimental. Its planned first user, the splats add-on (M3-F2), cannot take
  it: splats draw through the engine's transparent instance batch, whose rows the job workers sort
  back to front, and a GPU-written count would skip that sort; their count also changes only when
  the camera or the budget crosses a threshold, not every frame. The first real user is the night
  town's pines, a shipped demo whose compute pass writes the count every frame
  ([The hook's first real user](#the-hooks-first-real-user)).
- The proof is a picture: `tests/pages/sketches/feature-instances-compute-sketch.ts` fills no
  instance row on the CPU, its compute shader writes 42 rows and the count word, and the draw shows
  exactly 42 quads. The count in that picture is what the shader wrote.
- The docs hold `docs/api/feature-instances.md`, and `docs/api/features.md` and
  `docs/api/feature-draws.md` name it.
- `InstanceBatch.setFrustumCulled` works on both paths, so a page can keep a batch that its own
  cull decides.
- The compute pass's `buffers` option takes the draw's two handles in binding order, as the fixed
  storage-buffer bindings of its group; the storage buffer's layout is E8's surface to extend, not
  a second surface.

## The rows are converted on the GPU

The owner chose to convert the rows on the GPU. The conversion is one compute dispatch for each draw
in each frame, so a camera that moves costs no upload of the page's rows.

### Why the rows need a conversion

The vertex shaders read an instance matrix in **camera-relative** space. This is the engine's
instance format. The frame that culls a scene adds the camera-to-cell offset to each object's world
matrix, so `relative_position` needs no further subtraction. A page writes the rows that
`setInstances` takes as **world** matrices, as the API page says. Unconverted, a page row at the
world origin reads as a position on the camera's own plane. Its clip `w` is zero, and the triangle
draws nothing. Rows that carry `-camera` in their translation draw the expected picture on WebGPU:
4002 bright pixels against none.

The WebGL2 path needs no conversion. Its adapter splits each row into an instance batch, whose
positions the engine treats as world. So a page's world rows draw there as they are.

Letting the add-on write camera-relative rows is not enough on its own. The add-on's compute pass
block carries no camera, and a page's camera moves after it has written its rows.

### The design

- The draw's instance buffer that the page and the add-on's compute write holds **world** rows, as
  the public contract says. The draw reads a second buffer of the same size, which the engine
  owns and fills each frame with the camera-relative rows.
- The conversion shader (`feature_rows.wgsl`) reads the camera's absolute world position from its
  block, the draw's count word, and each live instance's three matrix rows. It writes each row's
  `w` minus the camera's position on that axis, and copies the ids unchanged. The dispatch covers
  the draw's capacity, and the shader returns above the count, so a large capacity with a small
  live count converts only its live rows.
- The conversion reads the world buffer and writes the second buffer, rather than changing the
  world buffer in place. In place, each frame would subtract the camera again from rows that the
  previous frame had already converted, unless the page re-uploaded its rows or the add-on's
  compute rewrote every live row every frame. The second buffer makes the conversion a function of
  the world rows alone, so both update paths serve it.
- The bind group of a draw is `layout::FEATURE_ROWS` (60): the camera's block, the count word, the
  world rows and the rows it writes. The pipeline is `template::FEATURE_ROWS` (83). The camera's
  block is the conversion's own 16-byte uniform buffer, not the add-on compute block: the second
  buffer needs a fourth binding, so the conversion cannot share the add-on's group, and the compute
  block's 256-byte stride and 8 slots do not fit a scene's 64 draws.
- The conversion runs at the render graph's `after_all_compute` step, before the count copy.
- The camera is the main view's absolute world position, `CellPosition::absolute()` in 64-bit
  floats, rounded once to 32 bits.

### Cost

- A frame that holds no feature-instance draw records no conversion: no buffer, no pipeline, no
  bind group and no dispatch.
- A frame that holds one pays one compute pass, one dispatch for each draw, one write of 16 bytes
  when the camera moved, and a bind group for each draw when the draw is new or its capacity
  changed.
- Each draw keeps a second instance buffer of `capacity * 64` bytes. At the docs' 100,000-instance
  example that is 6.4 MB, beside the world buffer's 6.4 MB. The option costs memory, not transfer.
- The camera position upload happens only while the camera moves. A still camera pays the
  dispatches alone.

### Limits

- The conversion uses the main view's camera. A shadow cascade or a tile reads the same
  camera-relative rows with its own light's view projection, and its view frame carries that same
  camera, so one conversion serves every view. A per-view conversion would subtract the same
  position in each view.
- The add-on's compute pass must run before the first render step, as a pass of `band: 'before'`
  does. A pass after the scene writes rows too late for the opaque pass to read them.

### Tests

- A render test asserts that the conversion dispatch follows the add-on's compute pass and precedes
  the first render pass, and that a frame without a feature draw makes no conversion pipeline, group
  or dispatch.
- A render test asserts the draw reads the second buffer and that the group binds the camera's
  block, the count word, the world rows and the rows it writes.
- A render test, `every_cascade_reads_rows_relative_to_the_main_camera`, shows that one conversion
  of the rows serves every shadow view.
- The image tests draw the two instance sketches on every tier and thread mode, and a test forces
  the direct-draw path to prove that the routing to the indirect path draws the same frame.

## The `ready` callback gates the draw

`docs/api/features.md` promises that a feature whose `ready` callback answers false costs nothing:
no pass, no target, and none of its code or shaders downloads. The engine asks that callback.

The sketch's thread calls each instance draw's `ready` once each frame, before the frame's
commands, and tells the core when the answer changes. A draw whose feature is not ready keeps its
bucket, so the views keep their offsets, but records no draw in any view, copies no count word and
converts no rows. The layout is built again in the frame the answer changes, which re-records each
view's bundle. A description without a `ready` callback registers no poll at all, so the common
case costs nothing.

The render test `a_draw_records_nothing_while_its_feature_is_not_ready` reads both answers from the
recorded commands: the ready frame copies the count word and draws the reserved indirect entry, and
the unready frame does neither. The adapter's tests check that the page's `ready` reaches the core
once per change, and that the WebGL2 batch draws none of its rows while unready.

## A fill pass that joins during play

`render.addPass` holds the frames until every pipeline of the scene is built, so that no material
shows a new pass's texture blank. A pass that fills this draw's buffers has no texture, and until it
has run its draw shows as many rows as the sketch's own count, which is 0 unless the sketch sets one.
So such a pass starts no hold. A sketch that sets a count of its own keeps it at 0 until the pass has
run, or rows that nothing wrote show for that time.

The hold was costly. On Island, the bank grass arrives with the last models and adds a compute pass
for each of its shapes. The hold then waited for the pipelines of all those models, and for those
that the few frames in between asked for. On an iPhone 18 Pro, on a first visit at Low with 4 builds
at a time, the picture stood still from about 81 to 174 s. On a Mac, with each pipeline's build
slowed by a quarter of a second, it stood still for 20.9 s while 81 pipelines were built. With the
grass left on the CPU the longest stop there was 1.4 s, and with the pass kept but its hold left out
it was 1.7 s or less. Those are one run each, on a busy machine.

The frame creates the pass's pipeline among its first commands. Only those build in the background: a
pipeline that a list creates later builds at once and stops the thread that draws for that time.

A frame that comes before the pass's pipeline is built records its dispatch, which does nothing. So
the pass runs as soon as its own pipeline is there. A sketch may switch such a pass off again before
that, and draw its rows with a count of its own. The pass then owes a run. The first frame that knows
every pipeline as built runs it once, with the values of its last turn. That knowledge is one number
for the whole scene. It stays at 0 while any pipeline builds after the first drawn frame, such as one
for another preset. Until it moves, only a pipeline that existed by the first drawn frame counts as
built, because that frame waits for it. So a pass that owes a run may wait for the pipelines of other
objects. The build may also end just before the thread that draws takes the frame of the pass's own
turn. The pass has then run already and runs a second time, so the docs ask that each run writes its
whole result.

`tests/image/late-pass.spec.ts` builds an object's pipeline slowly while such a pass joins. With the
hold put back, no frame reached the GPU while the pipeline built. Without it, 91 did.

A pass that writes a texture still starts the full hold, and so do scene passes, full-screen passes,
effects and tone curves.

## The shadow picture

The picture test `feature-instances-shadow` proves the geometry. A compute pass fills a field of
standing discs over the whole capacity and counts six rows of seven. The page sets the count to the
whole capacity. The sun's shadows on the ground show the counted rows alone: the rows past the count
throw no shadow. A post beside the field casts a shadow of its own, so the picture names this draw's
shadow and not only a shadow in general.

A missing shadow usually comes from the picture's framing or from the surface, not from the
renderer. Two such faults hide it:

- A sun that travels away from the camera puts each disc's shadow behind it and into the next disc
  of the row. Nothing on the ground shows, though the shadow map holds it.
- A thin single-sided surface is culled by the shadow pass when the light reaches its back. It then
  writes no depth at all.

Aim the sun toward the camera, and give the discs `doubleSided`, so every shadow shows. The API page
for instance draws names both. A reader who sees a missing shadow checks the framing and the
surface's sides before suspecting the engine.

The conversion subtracts the main camera's position, and a shadow view reads rows relative to its
own camera. On that reading, each view would need its own converted rows. That is false. A cascade's
view frame carries the main camera (`crates/null3d-render/src/shadows.rs`,
`ShadowFrame::view_frame`). Its matrix takes positions relative to that camera, and it rejects a
point left in world coordinates, which the test `every_cascade_reads_rows_relative_to_the_main_camera`
shows. So the frame's one conversion is the conversion that every view needs, and a per-view
conversion would subtract the same position in each view. A shadow atlas's tiles are fitted the same
way. The conversion stays one per frame, and no per-view version exists.

## The WebGL2 row split costs no allocation

The WebGL2 row split allocates nothing. It writes the batch's arrays directly, and each column's
length is a square root of the squares; `Math.hypot` would keep an array for every row, at about 24
bytes each. The allocation check passes on both GPU paths, at 6.4 s on WebGPU and 3.4 s on WebGL2.

## The hook's first real user

The hook needs a real user, because a hook that nobody calls is unproven. The splats add-on cannot
take it, so the first user is a shipped demo: the night town's pines, in
`examples/showcase/night-town/trees.ts`. That demo draws 90 to 400 identical snow pines that ring
the town, each casting shadows. The count follows the quality preset.

The pines record through the hook. The page writes each pine's world matrix once with
`setInstances`. A compute pass writes the count word for the current preset, and
`render.setPassUniforms` changes the pass's values when the preset changes. Their material is a
surface function that returns `defaultSurface`, so the lighting is the standard material's, and the
draw casts and receives shadows as the batch did.

The claims below are about the WebGPU path.

Two measurements, because one alone proves too little. The picture is the first. `demo-night-town`
draws the frame that its references hold on WebGPU, in compatibility mode and on WebGL2. The match
supports the inference that the hook's rows, its count word, the conversion and the shadow views'
count draw what a plain instance batch drew. A surface-function material on an instance draw needs
nothing new in the engine.

A picture that matches alone cannot show that the hook drew it. A page that ignored the hook and
drew from its own count would match just as well. So only the two WebGPU tiers, core and
compatibility mode, leave the page's count at the pines' capacity, and there the pass's word is the
only one that thins them. On WebGL2 the page's count draws the pines, as the WebGL2 path says.

The second measurement sets that word to two values. `tests/image/pine-count.spec.ts` holds the
demo's frame at one preset, at 320 by 180, and changes only the count: the preset's own count
against the capacity. The page's count stays at the capacity on WebGPU in both frames. The test
compares pictures and reads no count. It shows that the frame moves when that one input moves, and
that two frames of one count match. A page that ignored the hook would draw the capacity both times
and show no change. The inference is therefore that the draw follows the pass's word. The picture
checks on each tier show that the pines drawn are the demo's pines.

The run at head 4947bbc78, in a Mac's Chrome at 320 by 180 and after the shared queue's load
gate, moved 14.89 per cent of the frame at Low on WebGPU and 14.92 on WebGL2, between 90 and 400,
and 3.20 and 3.21 at High, between 320 and 400. Two frames of one count moved 0.00 per cent in each
case, and the four cases took 21.0 s. With the count shader's store replaced by a constant in a
local copy, Low and High on WebGPU both moved 0.00 per cent between the two counts, and the test
failed. The test therefore has teeth: the picture moves only while the shader reads the word.

One limit belongs to the author's machine, not to the hook. The demo's software-GPU picture times
out at 180 s there, and the unchanged demo times out the same way. That reference therefore comes
from CI, as the demo's other software references do.
