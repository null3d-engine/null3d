# D-180: One module per renderer feature

Status: decided by the owner, and under way before 1.0. Built: the recorded frames of step 1, the shared helpers of step 2 (one per-compile cache and one clamp sampler; `StepSlot` holds the built state), and the ids of step 3: each pass takes its ids from one row, both builders take the shared passes' ids through one function, and a test checks that no two ranges overlap. The templates of step 4: both backends read one list of rows, and a test compares it with the shader manifest. The step interface of step 5, which the volumetric fog and depth of field use, automatic and local exposure of step 6, and the copy of the opaque depth and the three blended layers of step 7. The features that share the screen texture, and the transmission copy's state, of step 8. Bloom, of step 9, which uses the step interface. Motion blur, the subsurface blur and temporal anti-aliasing with its upscale, of step 10, the custom effects' chain and the WebGL2 states of the compute passes, and the passes that reach the canvas, the clouds and the motion view. Each feature's settings in its module, of step 11. Task: code review findings M-9, R-16, R-17 and GPU-8.

Summary: Each frame-graph step gets one module behind one internal trait, with GPU ids from one table and one template descriptor for both GPU paths. A feature touches 20 to 30 places in `frame_graph.rs` and four hand-kept tables, where 200 of 305 renderer conflict hunks (66%) fell. The thirteen landings take about 15 helper-days.

## Question

How should the renderer hold its features, so that a new feature lives in one place, the way D-173's ruling of one place per feature asks? How do we get there without breaking the image references or blocking the open feature branches?

## Rule

The design and each step of the migration must meet all of these:

1. One place per feature ([D-173](D-173-addon-hooks.md)). A new frame-graph step adds one module, one line in the step list and one row per template. It adds no field, branch or match arm to `frame_graph.rs` or to either builder.
2. No change in what the GPU draws. Each landing keeps every draw list the same, after the GPU object ids are renamed in order of first use. Every image reference stays unchanged on both reference sets.
3. No per-frame allocation (hard rule 1) and no dynamic dispatch in the frame loop. The step list is fixed when the code compiles.
4. Both GPU paths stay first-class (design principle 9). A template on one path only names its fallback.
5. Each step lands alone through its own pull request ([D-379](D-379-one-pull-request-per-piece-of-work.md)), passes its checks, and stays within the size check's 2% rule.

## Data

The figures come from `origin/main` at commit `dcd0b8e2b`.

### What a feature touches today

Two recent features serve as worked examples: the lit volumetric fog (`bf57a945b`, [D-133](D-133-volumetric-fog.md)) and weighted blending (`21ac1bf03`, [D-150](D-150-weighted-blended-transparency.md)).

| Place | Lit fog | Weighted blending |
| --- | --- | --- |
| Rust files changed | 10 in `null3d-render`, `null3d-gpu` and `null3d-wasm` | 15 |
| The feature's own module | `fog_volume.rs`, 772 lines | `weighted.rs`, 281 lines |
| `frame_graph.rs` | +219 lines in 23 places | +334 lines in 22 places |
| Each builder's id table (`mod ids`) | 3 new ids, and the next 3 ids chained again by hand | 1 new group range, and the next id chained again |
| Each builder's `GraphIds` wiring | 1 block | 1 block |
| Each builder's per-frame setters | 1 call | 2 calls |
| Each builder's role arm in `record_into` | 1 arm, to bind the camera's frame group | 1 arm, to draw the sorted rows |
| `drawlist.rs` | 4 template numbers, picked by hand, and 4 lines in the TypeScript constant list | 2 template numbers, 2 layout numbers, a format and a permutation bit, with their constant-list lines |
| `generated/gpu.ts` (kept in git) | 4 lines | 10 changed lines |
| WebGPU template list (`webgpu/pipelines.ts`) | 4 rows | 2 rows and a blend state |
| WebGL2 template list (`webgl2/programs.ts`) | 3 rows | 2 rows |
| Feature tables in TypeScript | `HDR_FEATURES` in `device-shaders.ts` | none |
| Shader manifest | 3 shaders and a first-use entry | 2 shaders and a first-use entry |

The 23 places of the fog in `frame_graph.rs` repeat one shape. Every step of the graph has the same pieces:

- an import and a field in `GraphIds`;
- names for its passes and textures, and one `Role` variant per pass;
- six fields in `FrameGraph`: the pass object, its ids, its frame, and the `built`, `declared` and texture-cache fields;
- their start values in `new`, and a reset in `set_canvas`;
- a term in `upload_bound`;
- a setter, a `*_draws()` test, and getters of the pass object;
- a call in `declare` and a `declare_*` function;
- a branch in `request_pipelines`;
- a call in `upload` and an `upload_*` function with its own texture cache;
- one arm per pass in `record`, and one in `draws`;
- a line in `reset_gpu`;
- an entry in the test fixture's ids.

The fog also changed two lines of the effects' code, because the effects read the fog's output. So the order of the post chain is spread over `scene_output`, `effects_output` and `color_output`.

The pass modules already have one shape: `new(ids, ...)`, `request_pipelines`, `pipeline_ids`, `prepare`, `record(list, step)`, `reset_gpu`, `UPLOAD_BYTES` and `GROUPS`. Only the code around them repeats.

### The hub files

| File | Size | What each feature adds |
| --- | --- | --- |
| `frame_graph.rs` | 6,035 lines; `FrameGraph` has 116 fields | 20 to 30 places, as above |
| `cpu_culled/mod.rs` | 2,259 lines; `mod ids` is 213 lines with 87 constants | ids, wiring, setters, role arms |
| `gpu_driven/mod.rs` | 2,211 lines; `mod ids` is 302 lines with 130 constants | the same again |
| `webgpu/pipelines.ts` | 1,426 lines; the template list is about 580 lines | one row per template |
| `webgl2/programs.ts` | 548 lines; the template list is about 70 lines | one row per template |

The two builders share 335 distinct lines of more than 25 characters. They call the graph's per-frame setters in two orders: bloom, depth of field, fog, exposure, effects in one; bloom, effects, depth of field, exposure, fog in the other.

### Merge conflicts

`git merge-tree` ran each of the 117 merges with hand resolutions again. These are the merges up to `dcd0b8e2b` that the code review behind findings M-9, R-16, R-17 and GPU-8 listed. 111 of them conflicted, with 617 file conflicts in all. 41 merges conflicted in the renderer's registration files, with 305 conflict hunks. Each hunk was sorted by the item that holds it.

| Where the hunk was | Hunks | Removed by this plan |
| --- | --- | --- |
| The two builders' `mod ids` | 77 | yes, step 3 |
| `frame_graph.rs` | 40 | yes, steps 5 to 10 |
| `drawlist.rs`: the template and layout numbers and the TypeScript constant list | 24 | yes, step 4 |
| The builders' role arms (`record_into`) | 24 | yes, steps 5 to 10 |
| The builders' `GraphIds` wiring, `new`, `upload_bound`, `reset_gpu` | 15 | yes, steps 3 and 5 |
| `generated/gpu.ts`: template and layout numbers | 16 | they become regenerate-only, step 4 |
| The backends' template lists | 4 | yes, step 4 |
| Other builder lines (fields, module lines) | 15 | no |
| `drawlist.rs`: permutation bits and sizes | 14 | no ([D-156](D-156-template-scoped-permutation-bits.md) owns the bits) |
| Shader manifest, `frame.rs` settings, `materials.rs` feature bits, the WebAssembly setters, `generated/core.ts`, backend details | 76 | `frame.rs` partly, step 11 |

So 200 of the 305 hunks (66%) fell in places that this plan removes or makes regenerate-only. The id tables alone conflicted in 27 merges. The review also names eight merges that chained `SAMPLERS`, `FOG_GROUPS`, `EXPOSURE_*` or `SKY_*` again by hand. And `9130ce783` fixed two objects under one id (E1305 on the GPU). Two more branches open at `dcd0b8e2b` added ids to the same tables: a present group for the two-step pass and a decal frame group.

### Repeated setup

- Seven copies of the per-compile texture cache in `frame_graph.rs` (`match cache { Some((at, v)) if at == compiles => v, _ => ... }`).
- The wanted, built and declared flags of the transmission copy, the weighted layer and the particle depth copy, each with the same update in `request_pipelines`. Depth of field and the fog repeat the built and declared half.
- Seven linear, clamp-to-edge samplers written out in full: in `bloom.rs`, `dof.rs`, `effects.rs`, `environment.rs`, `exposure.rs`, `final_pass.rs` and `fog_volume.rs`.
- The same `GraphIds` block and the same per-frame setter calls in both builders.

### The test fixture's ids clash

The frame graph's own tests build it from a hand-written `GraphIds`. In it, buffer 14 belongs to three steps, and textures 905 and 906 to two steps each. Group 60 belongs to the fog and the transmission copy, and group 70 to the exposure meter and the weighted layer. The tests check the order of passes, so they pass. But they can never catch an id clash, and the next feature copies the habit.

## Proposal

### 1. A step interface

Each step that the frame graph records itself implements one internal trait. The trait formalizes the shape that the pass modules already have.

```rust
/// What every feature has: its settings, its GPU objects and its uploads.
pub(crate) trait Feature: Sized {
    /// True for a feature that is off without HDR color.
    const HDR_ONLY: bool = true;
    /// The most bytes that the feature uploads in one frame.
    const UPLOAD_BYTES: usize;
    /// The ids of the GPU objects that the feature owns.
    type Ids: Copy;
    /// What the feature draws with in a frame.
    type Frame: Copy;
    /// The textures that the passes read, which the graph finds by name.
    type Sources: Copy;

    fn new(ids: Self::Ids, device: StepDevice) -> Self;
    fn frame(settings: &SceneSettings, view: &StepView<'_>) -> Option<Self::Frame>;
    /// False for a frame that the device cannot draw.
    fn supported(_frame: &Self::Frame, _device: StepDevice) -> bool { true }
    fn sources(textures: &Planned<'_>) -> Self::Sources;
    fn request_pipelines(&mut self, frame: &Self::Frame, cache: &mut PipelineCache, built: u32) -> bool;
    fn upload(&mut self, list: &mut DrawList, arena: &mut UploadArena, input: StepInput,
              frame: &Self::Frame, sources: Self::Sources) -> Result<(), RecordError>;
    /// The feature does not draw.
    fn rest(&mut self) {}
    fn reset_gpu(&mut self);
    fn forget_sources(&mut self);
}

/// A feature whose passes the graph orders and records.
pub(crate) trait FrameStep: Feature {
    /// The feature's place in the list.
    const ID: StepId;
    /// A number that changes when the passes need another declaration.
    fn layout(_frame: &Self::Frame) -> u32 { 0 }
    fn declare(frame: &Self::Frame, graph: &mut Declare<'_>);
    /// The passes that follow other features' passes.
    fn declare_after(_frame: &Self::Frame, _graph: &mut Declare<'_>) {}
    /// The passes that read the display color of the two-step final pass's first step.
    fn declare_shown(_frame: &Self::Frame, _graph: &mut Declare<'_>) {}
    /// The blended surfaces that the frame builder draws in a pass.
    fn surfaces(_pass: u8) -> Option<SortedRows> { None }
    /// True when the pass's targets start from zeros.
    fn starts_empty(pass: u8) -> bool { Self::surfaces(pass).is_some() }
    fn record(&self, list: &mut DrawList, pass: u8, builder: BuilderPart<'_>) -> Result<(), RecordError>;
    fn draws(&self, _pass: u8) -> bool { true }
    fn label(pass: u8) -> (PassRole, u32);
    fn scope(pass: u8) -> u32;
}

/// A feature that prepares what the final pass reads, in targets of its own.
pub(crate) trait FinalStep: Feature {
    fn create_compute_pipelines(&mut self, ...) -> Result<bool, RecordError> { Ok(false) }
    fn record(&self, list: &mut DrawList) -> Result<(), RecordError>;
}
```

Automatic and local exposure need the second kind. They own small targets of a fixed size, so the plan stays the same whether they draw or not, and turning one on compiles no graph. They record just before the final pass.

A generic holder keeps what `FrameGraph` held once for each feature:

```rust
pub(crate) struct StepSlot<T: Feature> {
    ids: T::Ids,
    pass: Option<T>,                   // made when the feature is first wanted
    frame: Option<T::Frame>,           // wanted
    built: bool,
    declared: Option<(u32, u8)>,       // the layout that the passes are declared for, and their count
    sources: CompileCache<T::Sources>,
}
```

`Declare` and `Planned` are the trait's narrow views of the graph. The first adds passes and keeps textures, and the second finds the ids of the planned textures. A feature's module reads no field of `FrameGraph`.

One macro list in `frame_step.rs` names every feature, with its pass and the pass's ids:

```rust
frame_steps! {
    passes {
        dof: Dof(DofPass, DofIds);
        motion_blur: MotionBlur(MotionBlurPass, MotionBlurIds);
        subsurface: Subsurface(SubsurfacePass, SubsurfaceIds);
        taa: Taa(TaaPass, TaaIds);
        fog: Fog(FogVolumePass, FogVolumeIds);
        depth_copy: DepthCopy(DepthCopy, DepthCopyIds);
        single: Single(SingleLayer, SingleIds);
        weighted: Weighted(WeightedLayer, WeightedIds);
        moment: Moment(MomentLayer, MomentIds);
    }
    before_final {
        exposure: (ExposurePass, ExposureIds);
        local_exposure: (LocalExposurePass, LocalExposureIds);
    }
}
```

The macro writes the `Steps` struct, a `StepId` enum, and the loops for the settings, `record`, `draws`, `reset_gpu`, `forget_sources` and `upload_bound`. While other features stay in the graph's own functions, `request_pipelines`, `upload` and `declare` name each feature in one line, at the place that keeps the recorded frames the same. Those lines become loops once the last feature moves. The dispatch is a `match` over `StepId`, so the compiler inlines each call as it does now. `Role` keeps the passes of the scene and gains one variant, `Role::Step(StepId, u8)`, in place of `Bloom(u8)`, `Ao(u8)`, `Dof(u8)`, the four fog roles and the copies.

The post chain gets one place too. One ordered list names the steps that read and write the scene's color: the fog, the effects, depth of field, then bloom and the final pass. `declare` walks it, and each step reads the output of the step before it. A new post step adds one line to the chain.

Some passes need the builder: the fog's light step binds the camera's frame group, and the blended layers draw sorted rows. `surfaces` names the rows of a pass, if it has any. `record` takes one callback for the builder's part of the pass: it draws those rows, or binds the camera's frame group in a pass without rows. Both builders serve it with one arm for `Role::Step`, so a feature adds no arm.

The trait takes the shape of the public feature description that M3-R1 defines for add-on hooks ([D-202](D-202-one-feature-description.md)). That shape holds a frame point, declared reads and writes, the ready, quality, resize, reset and destroy callbacks, published outputs and lighting slots. Built-in steps and add-on features are then the same kind of node in the graph, while the trait stays crate-private. A built-in moves onto it only when it needs major work. M3-R1's test writes one built-in against the description first, which checks the shape before any migration.

### 2. One module per feature

A step's module holds its trait impl, its ids, its settings, its frame from the scene's settings, its pass and texture names, and its tests. `SceneSettings` keeps one field per feature, of the module's settings type. Both builders call one shared function, `FrameGraph::set_steps(&settings, &view)`, in place of their own setter calls in two orders.

After the migration a post step like the lit fog touches:

| Place | Lines |
| --- | --- |
| Its module | all of its code |
| `frame_steps!` | 1 |
| The post chain, when it reads the scene's color | 1 |
| `lib.rs` | 1 |
| The template table in Rust and the descriptor table in TypeScript | 1 row per template in each |
| The shader manifest | its shaders and first-use entry, as now |
| The public API (`null3d-wasm`, the engine's TypeScript) | as now |

The builders, the id tables and `frame_graph.rs`'s hub functions take no lines. A feature that draws scene objects, like weighted blending, still changes the builders' draw code, because that is builder work. Its ids, wiring and role arms go away.

### 3. Ids from one table

Each step declares what it owns:

```rust
#[derive(Clone, Copy)]
pub(crate) struct IdRow { pub buffers: u32, pub textures: u32, pub samplers: u32, pub groups: u32, pub pipelines: u32 }

impl DofIds {
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self { buffer: ids.buffers(1), sampler: ids.samplers(1), first_group: ids.groups(STEPS as u32) }
    }
}
```

The row holds the next free id of each kind. Each pass has a `const fn take`, which takes the ids of its own objects from the row and moves the row on, so two passes that take from one row cannot share an id. `GraphIds::take` calls the passes of the frame graph one after another. `SharedIds::take` adds the sky, the clouds, the particles, picking and the blank textures that both builders bind. A new pass adds its `take` and one line in one of these two functions.

Each builder keeps one table for each kind, of its own objects, such as its views' buffers and groups. The first line of each table holds the shared range, whose length the compiler counts. The shared ids are therefore the same in both builders, and the core holds them in one table. The lines of a table count on by themselves, so a new line moves no other line.

A unit test in each builder walks its tables. It fails when two ranges overlap, or when one reaches the ids of the fragment forms of compute passes. The frame graph's test fixture takes its ids from `GraphIds::take`, so its tests run with ids that do not clash.

The ids stay numbers that the compiler works out. Nothing allocates at run time, and the GPU sees the same kinds of objects in the same order.

### 4. One template descriptor for both GPU paths

The Rust template numbers stand in the `named!` macro of `drawlist.rs`, one template per line. The macro writes the constants and the list that gives the TypeScript constants together, as it does for the formats, the layouts and the flags, so no list repeats a name.

`packages/engine/src/gpu/templates.ts` holds one row per render pipeline template that both paths draw:

```ts
{
	template: TEMPLATE_DOF_SETUP,
	label: 'dof setup',
	shader: 'dof',
	pipeline: 'setup',
	layouts: [LAYOUT_EFFECT],
},
```

The templates that only WebGPU draws stand in `webgpu/templates.ts`, so a page on WebGL2 does not download their rows. The row's type takes only a shader of the device's set and a pipeline of that shader. Other fields name the mesh locations that the template reads, its own records, and how it draws the prepass. `meshPrepass`, `objects` and `early` say what the WebGL2 backend does with it.

`webgpu/pipelines.ts` defines its templates from the rows, and `webgl2/programs.ts` builds its programs from the same rows. Details that only one backend has, such as a blend state for two targets, stay in that backend. Which features move the 8-bit path to HDR color is an `hdr = true` flag on the feature's `first_use` table in the shader manifest.

`template-parity.test.ts` checks the rows:

- Every `TEMPLATE_` constant, apart from the compute templates and `CUSTOM_FIRST`, has exactly one row.
- Each row's pipeline is in the shader manifest. The row stands in the WebGPU file exactly where the manifest gives its shader no GLSL build.
- The layouts are those that Rust's mock backend allows.

So the unit tests find a template on one path only, before any image test runs.

`generated/gpu.ts` stays in git, as [D-105](D-105-generated-files-out-of-git.md) decided. Its conflicts become regenerate-only: take main's copy and run the Rust tests that write it, as the merge rule for generated files already says.

### 5. Shared helpers

- `CompileCache<T>` with `get_or(compiles, f)`, for the seven per-compile caches.
- `StepState` with one `settle(built)` method that returns true when the graph must declare again, for the wanted, built and declared flags.
- `linear_clamp_sampler(list, id)` in `frame.rs`, for the seven samplers.
- One `SharedIds::take` function and one `set_frames` function that both builders call.

### 6. A safety net first

The migration moves code without changing behavior, so it needs a check that sees any change. `crates/null3d-render/tests/frame_record.rs` records frames for both builders. It plays each feature on and off in one scene, over a new canvas size, on the HDR path with and without MSAA and on the 8-bit path. It renames GPU ids in order of first use, and keeps one line for each case in `tests/snapshots/frames-webgpu.txt` and `frames-webgl2.txt`: the count of its commands and their hash. Each later step must keep every line.

The record holds the commands and the sizes of the uploads, and not the uploaded bytes, because the last bit of a sine can differ from one computer to the next. A step that moves an upload compares the bytes on one computer, before and after.

## Options rejected

- **Trait objects in a list (`Vec<Box<dyn FrameStep>>`).** It blocks inlining in the frame loop and splits borrows of the graph. A list fixed at compile time costs nothing at run time.
- **A link-time registry, such as the `inventory` crate.** It adds a dependency and start-up code, and its order is not fixed. The frame's step order matters.
- **Ids from `IdAllocator` at run time.** The numbers would then depend on which feature a sketch turns on first. Draw lists would be harder to compare and debug.
- **Template numbers and descriptors from the shader manifest.** It would move the source of Rust's template numbers out of Rust. The Rust template macro and a TypeScript table read by both backends reach the same goal with a smaller change.
- **Splitting `frame_graph.rs` into files only.** Each feature would still live in 20 to 30 places, now across several files.
- **One large change.** It would conflict with every open branch and could not keep the draw lists checked step by step.

## Migration plan

Each step lands alone, through its own pull request, after the branch passes the local checks: the build, `cargo nextest run -p null3d-render -p null3d-gpu --no-fail-fast`, the unit tests, the image tests of both sets, the size check and the GPU check. The pull request's CI run then takes the full run. No step changes an image reference. Steps 2 and 4 can run beside the others; the rest touch `frame_graph.rs` and go one after another.

| Step | Change | Main files | Effort (helper-days) | What it removes |
| --- | --- | --- | --- | --- |
| 1 | The recorded frames (section 6), and the overlap test over the id tables | `null3d-render/tests`, both builders' tests | 1 | nothing yet; it guards the rest |
| 2 | `CompileCache<T>`, `StepState`, `linear_clamp_sampler` | `frame_graph.rs`, seven pass modules | 0.5 | R-17's copies |
| 3 | `IdRow`, one `take` per pass, one table per builder, the shared `SharedIds`, the fixture from the same function | both builders, `frame_graph.rs`, `id_table.rs`, `shared_ids.rs` | 1.5 | the hand-chained ids, 77 hunks |
| 4 | The template macro, `templates.ts`, both backends read it, the parity test, `hdr` in the manifest | `drawlist.rs`, both backends, `device-shaders.ts`, `shaders.toml` | 1.5 | GPU-8, 28 hunks and the regenerate-only ones |
| 5 | The `FrameStep` trait, `StepSlot<T>`, `frame_steps!`, `Role::Step`, the builder's callback, `set_steps`; the fog and depth of field move first, as two users prove the trait | `frame_step.rs`, `frame_graph.rs`, `fog_volume.rs`, `dof.rs`, both builders | 2 | the hub-function pattern |
| 6 | The `FinalStep` trait; the exposure meter and local exposure | `exposure.rs`, `local_exposure.rs`, `frame_step.rs`, `frame_graph.rs` | 0.5 | the meter's and local exposure's own branches |
| 7 | The copy of the opaque depth, and the weighted, one-sample and moment layers, which share one shape | `depth_copy.rs`, `weighted.rs`, `single_layer.rs`, `moment.rs`, `triangle_pass.rs`, `frame_graph.rs`, both builders | 1.5 | four wanted, built and declared copies, and the builders' arms for the layers |
| 8 | The transmission copy, and the features that share the screen texture: ambient occlusion, capsule shadows, the reflections and the bounce light | `screen.rs`, `transmission.rs`, `triangle_pass.rs`, `frame_graph.rs`, both builders | 2.5 | the screen texture's branches |
| 9 | Bloom | `bloom.rs`, `frame_graph.rs` | 0.5 | the final pass's second set of declarations |
| 10 | Motion blur, the subsurface blur and temporal anti-aliasing, in a pull request of their own. Then the custom effects, the full-screen passes, the view copies, and the final pass and its two steps | `motion_blur.rs`, `subsurface.rs`, `taa.rs`, `effects.rs`, `fullscreen.rs`, `view_copy.rs`, `final_pass.rs`, `frame_graph.rs` | 3 | the built-state update of step 2, then the last hub branches; R-02's two decisions in one place |
| 11 | Each feature's settings into its module, with their setters and frame functions; `SceneSettings` keeps one field per feature | `frame.rs`, the modules | 1 | part of `frame.rs`'s 16 hunks |
| 12 | The frame graph's tests move beside their steps; `frame_graph.rs` keeps the views, the order and the record loop | `frame_graph.rs`, the modules | 0.5 | |
| 13 | The checklist "Add a renderer feature" in the implementation notes, and this record set to decided | `.dev/implementation-notes.md`, this record | 0.5 | |

Total: about 16 helper-days. With steps 2 and 4 run by a second helper beside the chain, about 14 working days.

The features of step 8 do not implement `FrameStep`. They draw into one target on one grid, and each reads what another leaves: the capsules and the bounce light need the depth copy and the normals of ambient occlusion's steps, and the denoise copies the reflections' ray lengths. Five modules behind the trait would have to ask each other what draws. So one module (`screen.rs`) holds their settings, which of them draw, their passes' order and the textures between them, and the frame graph has one arm, `Role::Screen`. Each feature's own module keeps its shaders' blocks and its draws. The transmission copy keeps its own state in `transmission.rs`, as surfaces that let light through use it without the screen texture.

The custom effects do not implement `FrameStep` either. Their passes follow the sketch's list and the groups whose pipelines are built, not one frame's settings, and the last effects can fold into the final pass. So `EffectChain` (`effects.rs`) holds the list, the plan of its passes and their textures. The frame graph places the passes and decides when a fold may draw.

The passes that take the scene color to the canvas do not implement `FrameStep` either, because a frame draws some of them in place of others. `CanvasPasses` (`canvas_passes.rs`) holds the final pass, its two steps and the settings that choose among them, and `CanvasStep` names each pass with its label, its scope and the frames that draw it. `StillView` (`accumulate.rs`) holds the accumulation of a still view: its blend, its build of the final pass, and its weight. `OutlineMask` (`outline.rs`) says when the mask draws, for outlines or for tones.

The table does not place the clouds and the motion view. `CloudPasses` (`cloud_history.rs`) holds the steps of the camera and the mirrors with their histories, and the builders still record them, since the background pass owns their pipelines. `MotionView` (`motion.rs`) holds when the debug view shows and draws.

Each of these types tells the frame graph when its passes must be declared again, through the value that its setters return. The frame graph alone decides the order of the passes and which color each one reads.

Each module adds its own methods to `SceneSettings`: the setters, the getters and the function that works out a frame. Most keep what the sketch and the quality settings ask in a type of their own, such as `DofSettings`, which is one field of `SceneSettings`. Capsule shadows, the subsurface blur, local exposure and the outline each ask for one value, so their field holds that value without a type. The setters stay methods of `SceneSettings`, so the WebAssembly layer calls one object for the whole scene, and a frame function can read the camera, the canvas and the debug view.

Motion blur and temporal anti-aliasing follow the camera from frame to frame, and their settings types keep what they saw. So both builders call `SceneSettings::step_view` once per recorded frame: it moves those histories on, and `StepView` carries the result to the two features.

The recorded frames come first, because every later step relies on it. The id layout comes before the trait, because it removes the largest class of conflicts and each step's `Ids` need it. The fog moves first because it is the newest and most self-contained step. The final pass moves last because it holds the two-step pass, where R-02 and R-04 come from.

## Expected merge-clash reduction

After step 5, a new post step changes no hub function. Two branches then conflict only when they add lines next to each other in one list: the step list, the post chain, the template macro or the descriptor table. Lists of one item per line make such conflicts small and easy to merge.

- The id table conflicts (77 hunks in 27 merges) stop, because steps take no id table line.
- The `frame_graph.rs`, role arm and wiring conflicts (79 hunks) fall to the one-line lists.
- The template list conflicts (28 hunks) fall to adjacent rows, and the generated constants become regenerate-only.

Over the measured merges, that would remove 55% to 60% of the renderer's conflict hunks. That is the 184 hunks of the first three classes, less some conflicts of adjacent list lines. The 16 generated ones still conflict, but need no hand merge. The remaining 105 hunks belong to the permutation bits, the shader manifest, the materials' feature bits and the public setters. D-156 and [D-418](D-418-public-hooks-and-marketplace.md)'s hooks cover those.

## Not covered

- A quality feature also spreads over the engine's TypeScript: the presets, the governor's steps, the runner, `shared/core.ts` and the `Scene` fields. The same review lists this beside GPU-8. It needs its own record.
- The WebGPU fragment stage reads 16 of its 16 sampled textures. The descriptor could later carry each template's texture count for a budget test, as review findings R-07 and H-6 ask.

## Rulings

The owner approved the design: the step trait and one module per feature. Ids come from one table with an overlap test, and both GPU paths read one template descriptor with a parity test. The owner also approved the plan of landings in the order above, each with unchanged draw lists and image references.

The plan does not wait for 1.0. The engine goes into production use long before 1.0, so the cost of the repeated code would grow for all of that time.

## What keeps the landings safe

- A regression in the step trait or in the id layout would reach every step at once. The recorded frames see a changed command in any feature, and the image tests see a changed picture.
- No page depends on the plan. The renderer has no public shape that depends on its internal step
  structure.
- A branch that changes the same hub files meets a landing as a merge conflict. So each landing
  stays small, and lands while few such branches are open.
