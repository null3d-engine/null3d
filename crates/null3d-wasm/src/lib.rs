//! The WebAssembly entry point. The threaded build uses shared memory and atomics, and the
//! single-threaded build runs where the page is not cross-origin isolated. Each builds once for each
//! GPU path, with the frame builder of that path alone.
//!
//! The sketch thread (the sketch worker, or the page in single-threaded mode) owns the engine: the
//! scene, the instance batches, meshes, materials and the frame builder. TypeScript reads and
//! writes the engine's arrays through typed-array views at the addresses these functions return,
//! and appends structural changes to the command ring. Job workers only run the job system's
//! loop. The render worker calls nothing here; it reads the draw lists from memory.
//!
//! Functions that can fail return an error code (0 for success), or 0 in place of a handle or an
//! address; `lastErrorCode` and `lastErrorDetail` then describe the failure with the codes of the
//! engine's error table.
#![feature(optimize_attribute)]
#![cfg_attr(not(panic = "immediate-abort"), feature(alloc_error_hook))]

use std::alloc::Layout;
use std::cell::{Cell, UnsafeCell};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};

use null3d_core::animation::{
    AnimationError, Animations, Blend, Clip, MATRIX_FLOATS, MAX_BLEND, MAX_JOINTS, Play,
    REST_FLOATS, Skeleton, as_floats, resample, staged_tracks,
};
use null3d_core::bvh::mesh::{IndexedTriangles, MeshBvh};
use null3d_core::bvh::query::{NO_TRIANGLE, QueryHit, QueryScene, SceneQueries};
use null3d_core::bvh::rows::{QueryCamera, RowQuery};
use null3d_core::bvh::scene::Source;
use null3d_core::bvh::top::WorldRay;
use null3d_core::chunk_rows::ChunkRowTable;
use null3d_core::error::CoreError;
use null3d_core::frames::{frame_after, next_frame};
use null3d_core::handle::{Handle, MAX_SLOTS};
use null3d_core::instances::{BatchTable, InstanceBatch};
use null3d_core::jobs::{BackgroundTask, JobConfig, JobSystem, LoopExit, WorkerId};
use null3d_core::levels::{Card, Switch};
use null3d_core::lights::{LightTable, kind as light_kind, value as light_value};
use null3d_core::lines::{LineLook, LineMode};
use null3d_core::memory::{AREA_COUNT as MEMORY_AREA_COUNT, MemoryRegister};
use null3d_core::morph::MorphWeights;
use null3d_core::occlusion::BlockerMesh;
use null3d_core::scene::{CommandRing, SceneStorage, flags};
use null3d_core::snapshot::FrameSnapshot;
use null3d_core::sprites::SpriteLook;
use null3d_gpu::caps::Capabilities;
use null3d_gpu::drawlist::vertex::{self, Type};
use null3d_gpu::drawlist::{format, sizes};
use null3d_render::ao::Ao;
use null3d_render::arrays::{ArrayName, ArraysError, Data, MeshArrays, Values, from_arrays};
use null3d_render::background::{Background, BackgroundSource, Sky, SkyLayer};
use null3d_render::bloom::{self, Blend as BloomBlend, Bloom};
use null3d_render::camera::{Lens, Orthographic, Perspective};
use null3d_render::capsule::{self, CapsuleStore};
use null3d_render::cloud_layers::{CloudKind, CloudLayer, CloudLayers, MOST_LAYERS};
use null3d_render::cloud_shadow::CloudShadows;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::debug_lines::LineStore;
use null3d_render::debug_view::{DebugView, RowSwitches};
use null3d_render::dof::{self, Dof};
use null3d_render::effects::{
    EFFECT_FLOATS, Effect, EffectMaps, MAX_TEXTURES as MAX_EFFECT_TEXTURES,
};
use null3d_render::environment::Environment;
use null3d_render::exposure::{AutoExposure, Meter as ExposureMeter, Metering};
use null3d_render::fog::Fog;
use null3d_render::fog_volume::{self, LocalFog, LocalFogSet, Volumetric};
use null3d_render::frame::{
    AddedRows, CanvasOutput, FrameBuilder, FrameInput, LevelQuality, RecordError, SceneSettings,
};
use null3d_render::frame_graph::PrepassColor;
use null3d_render::geometry::{Geometry, OutOfMemory, Shape, generate};
use null3d_render::gpu_driven::{
    BYTES_PER_SOURCE, GpuDrivenRenderer, MAX_USEFUL_BINDING_BYTES, RendererConfig,
};
use null3d_render::grading::{Lut, Vignette};
use null3d_render::graph::{GraphError, RenderScale};
use null3d_render::light_tables;
use null3d_render::local_exposure::LocalExposure;
use null3d_render::materials::{
    self, CustomShading, LayerMap, MapSlot, MaterialError, Shading, SwaySpeed,
};
use null3d_render::meshes::{MeshError, MeshSlot, MeshStorage, UpdateError};
use null3d_render::mirror::Mirror;
use null3d_render::morph::{ARRAY_VALUES, MAX_DELTA_TEXELS, MorphError, MorphTargets};
use null3d_render::motion_blur::{self, MotionBlur};
use null3d_render::outline::Outline;
use null3d_render::output::{Antialias, Output, SceneColor, ToneMapping};
use null3d_render::overlay::OverlayCamera;
use null3d_render::patches::{PatchError, PatchTree};
use null3d_render::physical_sky::{Atmosphere, StarMap};
use null3d_render::pipelines::{BuildsAhead, DepthBias};
use null3d_render::probe_grid::ProbeGrid;
use null3d_render::probes::ProbeSettings;
use null3d_render::shadow_tiles::TileSettings;
use null3d_render::shadows::{CascadeDepth, ShadowQuality};
use null3d_render::sight::{Ground, GroundDetail, SurfaceBox};
use null3d_render::skinning::{self, SkinningMode};
use null3d_render::sky_maps::MapSky;
use null3d_render::ssr::Ssr;
use null3d_render::subsurface;
use null3d_render::textures::{MAX_ARRAYS, MAX_TEXTURES, Sampling, TextureDesc, TextureError};
use null3d_render::view::{
    CanvasRect, Compute, ComputeBuffers, Fullscreen, MAX_VIEWS, PassSource, View, ViewId,
    ViewNames, ViewTarget,
};
use wasm_bindgen::prelude::*;

pub mod constants;
// The host's tests run the heap over a memory of their own, without the engine that calls the rest.
#[cfg(any(target_arch = "wasm32", test))]
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
mod heap;

use constants::{
    CLIP_PENDING, animation_field, animation_problem, arrays_problem, batch_field, call_value,
    camera_target, debug_line_field, map_slot, mesh_arrays, morph_arrays, play_arg, play_flag,
    query, ring_field, scene_field, shading, texture_option, texture_stat,
};

/// The engine version, as the loader reports it.
#[wasm_bindgen(js_name = engineVersion)]
pub fn engine_version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

/// True in the build compiled with atomics and shared memory.
#[wasm_bindgen(js_name = isThreadedBuild)]
pub fn is_threaded_build() -> bool {
    cfg!(target_feature = "atomics")
}

#[wasm_bindgen]
extern "C" {
    /// The browser's clock, in milliseconds, on the thread that calls it.
    #[wasm_bindgen(js_namespace = performance, js_name = now)]
    fn performance_now() -> f64;
    /// Asks the thread's host for job workers, which it starts as the work grows: the global
    /// function that the module with the job workers' task ports defines (`shared/task-host.ts`)
    /// in each thread that runs a sketch. The job system calls it when it queues a background task
    /// before any job worker has joined.
    #[wasm_bindgen(js_namespace = globalThis, js_name = __null3dWantJobWorkers)]
    fn want_job_workers();
    /// The browser's console, for the message of a panic, which a trap would otherwise lose.
    #[cfg(not(panic = "immediate-abort"))]
    #[wasm_bindgen(js_namespace = console, js_name = error)]
    fn console_error(text: &str);
}

/// Brings this thread's view of the shared memory's size up to date, so that its copies and fills
/// reach memory that another thread grew: the job system's memory hook (see the heap module).
fn refresh_memory() {
    #[cfg(target_arch = "wasm32")]
    heap::refresh_view();
}

/// Upload ranges one frame can list before it uploads everything instead.
const UPLOAD_RANGES: u32 = 4096;

/// The frame that a pick's answer names when no pick has landed yet.
const NO_PICK_FRAME: u32 = u32::MAX;

/// The objects the scene has room for at the start when the page gives no expected count: few, so a
/// small scene keeps small tables. A growth from a size this small takes a small fraction of a
/// millisecond, so a scene that grows past it during play barely pauses.
pub const START_OBJECTS: u32 = 1_023;

/// Counts the times that arrays TypeScript views moved, which the memory may not grow for: each
/// growth of the scene or of the animation table, and the first joint overrides. TypeScript
/// compares it with the count it made its views at.
static ARRAYS_MOVED: AtomicU32 = AtomicU32::new(0);

/// Counts a move of arrays that TypeScript views, so it makes its views again before their next
/// use. Every call that gives such an array new memory steps it.
fn arrays_moved() {
    ARRAYS_MOVED.fetch_add(1, Ordering::Release);
}

/// Engine error codes for failures that do not come from the core.
mod codes {
    /// Arrays that make no mesh; the details give the problem (`constants::arrays_problem`).
    pub const BAD_ARRAYS: u32 = 1206;
    /// Animation data that makes no skeleton or clip; the details give the problem
    /// (`constants::animation_problem`). No public call raises it yet, so the TypeScript error
    /// table does not list it.
    pub const BAD_ANIMATION: u32 = 1218;
    /// A destroy named a skeleton that a live animated instance still uses; the second detail is
    /// the instance.
    pub const IN_USE: u32 = 1111;
    /// A function that needs the engine ran before `initEngine`, or `initEngine` ran twice.
    pub const NOT_READY: u32 = 1403;
    /// A mesh, material or GPU buffer is full, or an id names nothing (details say which).
    pub const RENDER: u32 = 1501;
}

/// Details of `codes::RENDER` failures.
mod render_detail {
    /// The second detail is the most the draw list holds, in mebibytes.
    pub const DRAW_LIST_FULL: u32 = 1;
    pub const TOO_MANY_SOURCES: u32 = 3;
    /// The second detail is the destroyed materials that still hold their places in the table.
    pub const MATERIALS_FULL: u32 = 4;
    pub const UNKNOWN_MATERIAL: u32 = 5;
    pub const UNKNOWN_MESH: u32 = 6;
    pub const BAD_MESH: u32 = 7;
    /// The second detail is the largest texture size the device allows.
    pub const TEXTURE_TOO_LARGE: u32 = 9;
    /// The second detail is the most textures that live at once.
    pub const TEXTURES_FULL: u32 = 10;
    pub const BAD_TEXTURE: u32 = 11;
    /// The second detail is the most bytes of skinned vertices that WebGPU skinning holds, in
    /// mebibytes.
    pub const SKINNED_VERTICES_FULL: u32 = 12;
    /// The second detail is the most mesh pages of skinned meshes that WebGPU skinning reads.
    pub const SKINNED_PAGES_FULL: u32 = 13;
    /// The second detail is the most views a frame builder draws, the camera's included.
    pub const TOO_MANY_VIEWS: u32 = 14;
    /// The second detail is the most lights with images at once.
    pub const LIGHT_IMAGES_FULL: u32 = 16;
    /// Levels of detail that a mesh cannot take; the second detail says why
    /// (`constants::level_problem`).
    pub const BAD_LEVELS: u32 = 15;
    /// A light probe grid's texture that is not a 3D texture.
    pub const NOT_A_VOLUME: u32 = 17;
    /// The second detail is the bytes that the shadow atlas would take, in mebibytes.
    pub const SHADOW_ATLAS_TOO_LARGE: u32 = 18;
    /// The second detail is the most bytes that one buffer may take.
    pub const BUFFER_FULL: u32 = 19;
    /// The second detail is the size that a light's image was given, which no image takes.
    pub const BAD_IMAGE_SIZE: u32 = 20;
    /// The second detail is the most texture arrays that the engine makes.
    pub const TEXTURE_ARRAYS_FULL: u32 = 21;
    /// The second detail is the most textures, and the most layers, that a frame's passes use.
    pub const GRAPH_TEXTURES_FULL: u32 = 22;
}

struct Engine {
    scene: SceneStorage,
    ring: CommandRing,
    batches: BatchTable,
    /// The chunks that the splats add-on packs into a batch's rows.
    chunk_rows: ChunkRowTable,
    /// The chosen count of each chunk that the next pack reads, which TypeScript writes.
    splat_counts: Vec<f32>,
    /// The count that the last pack left in the batch, which TypeScript reads: the rows it wrote,
    /// or the count that the batch kept when it owns no transform rows.
    splat_packed: u32,
    lights: LightTable,
    snapshot: FrameSnapshot,
    renderer: Box<dyn FrameBuilder>,
    /// What each table and allocator holds, for the stats overlay's development figures.
    memory: MemoryRegister,
    /// The register's figures as the page reads them: each area's reserved, used and peak bytes.
    memory_values: Box<[f64]>,
    structure_changed: bool,
    /// The brightest linear value that the canvas shows, where 1 is white.
    brightest: f32,
    /// True when a new version of a pipeline took over since the last recorded frame.
    pipelines_replaced: bool,
    /// True when the last recorded frame rebuilt its draw tables.
    rebuilt: bool,
    /// The words that TypeScript writes a mesh's arrays into, for `createMeshFromArrays`.
    staging: Vec<u32>,
    /// The numbers of the next play of a clip or a blend (`constants::play_arg`), which
    /// TypeScript writes.
    play_args: [f32; play_arg::COUNT],
    /// The numbers of the next setter call (`constants::call_value`), which TypeScript writes.
    call_values: [f64; call_value::COUNT as usize],
    /// The local fog volumes (`constants::fog_volume_value`), which TypeScript writes before it
    /// calls `setFogVolumes`.
    fog_volume_values: Box<[f32; constants::fog_volume_value::COUNT as usize]>,
    /// The debug lines of the next frame, which only development builds of the engine write.
    lines: LineStore,
    /// The capsules that the scene gives, whose shadows darken the ambient light where they stand.
    capsules: CapsuleStore,
    /// Skeletons, clips and animated instances, from the first `initAnimations` on.
    animations: Option<Animations>,
    /// Matrix buffers that a growth of the animation table replaced, each with the frame from
    /// which no frame's draw list reads them.
    retired_matrices: Vec<(u32, [Box<[f32]>; 2])>,
    /// The morph weights of morphed objects, which TypeScript writes.
    morphs: MorphWeights,
    /// The ids of meshes that `destroyMeshes` removed, counting from 1, which the next frame
    /// gives to later meshes once no object or batch names them.
    removed_meshes: Vec<u32>,
    /// The clips that job workers resample in the background, by `createClipLater` ticket, each
    /// with its skeleton's id.
    clip_jobs: Vec<Option<(u32, Arc<ClipJob>)>>,
    /// The trees and lists of raycasts and overlap queries, which allocate on the first query.
    queries: SceneQueries,
    /// A query's input (`constants::query`).
    query_input: [f64; query::INPUT_FLOATS as usize],
    /// The hit records that queries write, `query::HIT_FLOATS` numbers each.
    query_hits: Vec<f64>,
    /// The rays of a batch, `query::RAY_FLOATS` numbers each.
    query_rays: Vec<f64>,
    /// The bytes that GPU picking's reads land in: four words for each read of the ring.
    pick_results: Box<[u32; null3d_render::pick::RING * null3d_render::pick::RESULT_WORDS]>,
    /// The bytes that a read of a compute pass's region lands in, one region for each read of its
    /// ring.
    pass_read_bytes: Box<[u8]>,
    /// True when the last recorded frame drew a pick and copied its ids back, so the thread that
    /// draws must take that frame.
    pick_recorded: bool,
    /// True when that frame's id pass drew every source of the scene. The sketch reads it to decide
    /// whether a landed answer is the GPU's or needs a ray, after later frames moved the layout on.
    pick_covered: bool,
    /// The engine frame that drew the pick whose answer landed, or `NO_PICK_FRAME`. The sketch casts
    /// a ray from that frame's camera to find the texture coordinates of the picked pixel.
    pick_frame: u32,
    /// The camera's drawn objects at the bounce light's last measure, which finds a change of the
    /// view as a whole.
    bounce_view: null3d_render::bounce::ViewMark,

    /// The world matrix that `worldMatrix` copies last, which TypeScript reads in place, so a read
    /// passes no array across and allocates nothing.
    world_matrix: [f64; 12],
    /// The post-processing values that TypeScript writes (`constants::post_value`), with three.js's
    /// defaults until it writes others.
    post_values: Box<[f32; constants::post_value::COUNT as usize]>,
    /// The environment's values that TypeScript writes (`constants::environment_value`).
    environment_values: Box<[f32; constants::environment_value::COUNT as usize]>,
    light_probe_values: Box<[f32; constants::light_probe_value::COUNT as usize]>,
    /// The block of the background's values, which TypeScript writes before it calls
    /// `setBackgroundSource`.
    background_values: Box<[f32; constants::background_value::COUNT as usize]>,
    /// The uniforms of the custom effect that TypeScript sets next with `setEffect`.
    effect_values: Box<[f32; EFFECT_FLOATS]>,
    /// The texture handles of a custom effect or a full-screen pass, which TypeScript writes with
    /// its values.
    effect_textures: Box<[u32; MAX_EFFECT_TEXTURES]>,
    /// The message of the last render graph error that a call met, with the passes and resources
    /// by name, which `renderGraphMessage` gives TypeScript.
    graph_message: String,
    /// The objects that the page expects the scene to hold, or 0. The scene grows ahead of need
    /// only once it holds more.
    expected_objects: u32,
    /// The capacity at which a growth ahead of need failed, which the frame steps then do not try
    /// again, or 0.
    ahead_failed: u32,
}

/// The post-processing values before TypeScript writes any: an exposure of 1, bloom's intensity,
/// threshold and soft edge, a table at its full intensity over colors from 0 to 1, the vignette's
/// intensity and size, ambient occlusion's radius, slab thickness, distance exponent, distance
/// falloff, scale, samples and intensity, a white outline of 2 CSS pixels with no line around
/// hidden parts, bloom's mixing blend and its levels' default shares, the vignette's falloff and
/// roundness, then depth of field's focus at 10, aperture of f/2.8, the camera's focal length, largest blur of
/// 2% of the image's height and round aperture, with no focus point, then the automatic
/// exposure's percentile mean between 10% and 90%, center weight of 0.5, speeds of 3 and 1 stops
/// per second, range of 4 stops either way and no compensation, then screen-space reflections'
/// full intensity, most distance of 100, thickness of 0.5 and most roughness of 0.5, then no
/// sharpening, then motion blur's shutter of half of 1/60 of a second and streaks of at most 5% of
/// the image's height, then local exposure's own default shares.
const POST_DEFAULTS: [f32; constants::post_value::COUNT as usize] = {
    let mut values = [
        1.0, 0.15, 0.0, 0.1, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, 1.0, 0.25, 0.1, 1.0, 1.0, 1.0,
        16.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 0.0, 2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
        0.0, 0.0, 0.0, 2.0, 0.0, 10.0, 2.8, 0.0, 0.02, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.1, 0.9, 0.5,
        3.0, 1.0, -4.0, 4.0, 0.0, 1.0, 100.0, 0.5, 0.5, 0.0, 0.5, 0.05, 0.0, 0.0,
    ];
    let mut level = 0;
    while level < bloom::LEVELS {
        values[constants::post_value::BLOOM_WEIGHTS as usize + level] =
            bloom::DEFAULT_WEIGHTS[level];
        level += 1;
    }
    values[constants::post_value::LOCAL_EXPOSURE_SHADOWS as usize] = LocalExposure::DEFAULT.shadows;
    values[constants::post_value::LOCAL_EXPOSURE_HIGHLIGHTS as usize] =
        LocalExposure::DEFAULT.highlights;
    values
};

impl Engine {
    /// The first `N` numbers of the next setter call, as 32-bit floats.
    fn call_values<const N: usize>(&self) -> [f32; N] {
        std::array::from_fn(|k| self.call_values[k] as f32)
    }

    /// The post-processing value at `place` (`constants::post_value`).
    fn post_value(&self, place: u32) -> f32 {
        self.post_values[place as usize]
    }

    /// Three post-processing values from `place` on.
    fn post_values3(&self, place: u32) -> [f32; 3] {
        std::array::from_fn(|k| self.post_value(place + k as u32))
    }
}

impl Engine {
    /// Writes each light's image record, which the frame's lights read: its layer and size, or 0
    /// while its texture still waits for its copy. A probe's layers come before the images', so a
    /// probe that a scene adds or removes moves every image, and the records follow.
    fn fix_image_layers(&mut self) {
        let probe_layers = self.renderer.settings().probes().probe_layers();
        let tables = self.renderer.settings_mut().light_tables_mut();
        for (light, value) in tables.image_records(probe_layers) {
            let _ = self.lights.set_value(light, light_value::IMAGE, value);
        }
    }

    /// The frame builder, and the frame's input for it. The frame's upload list and its lights are
    /// recorded once, by the frame's first step. `pipelines_built` is the newest frame that the
    /// thread that draws drew with every pipeline built, `joins_built` the same frame for the
    /// joined effects (see [`FrameInput::joins_built`]), and `draws` is false for a frame that
    /// loads only, whose draws and dispatches the thread that draws drops. The input takes the
    /// render scale that the frame draws at, which is the whole canvas's while the pipeline that
    /// scales the image up still builds, whatever `asked_scale` is.
    fn frame(
        &mut self,
        frame: u32,
        canvas: (u32, u32),
        asked_scale: RenderScale,
        jobs: &'static JobSystem,
        (pipelines_built, joins_built): (u32, u32),
        draws: bool,
    ) -> (&mut dyn FrameBuilder, FrameInput<'_>) {
        let render_scale = self.renderer.drawn_scale(asked_scale, pipelines_built);
        let settings = self.renderer.settings_mut();
        settings.set_level_scale(render_scale);
        settings.set_last_frame_size(canvas, render_scale);
        if self.snapshot.frame() != frame {
            self.fix_image_layers();
            self.snapshot.record(frame, &self.scene, &self.batches);
            self.renderer.settings_mut().gather_lights(
                &mut self.lights,
                &self.scene,
                self.scene.parity(),
                canvas,
                pipelines_built,
            );
        }
        let input = FrameInput {
            frame,
            scene: &self.scene,
            batches: &self.batches,
            snapshot: &self.snapshot,
            canvas,
            render_scale,
            structure_changed: self.structure_changed,
            jobs,
            lines: self.lines.lines(),
            capsules: self.capsules.capsules(),
            lights: self.lights.visible(),
            shadow_lights: self.lights.shadows(),
            light_table: Some(&self.lights),
            pipelines_built,
            pipelines_replaced: self.pipelines_replaced,
            joins_built,
            draws,
            animations: self.animations.as_ref(),
            morphs: &self.morphs,
        };
        (self.renderer.as_mut(), input)
    }
}

/// The engine, which only the sketch thread touches.
struct SketchCell(UnsafeCell<Option<Engine>>);

// SAFETY: every function that reaches the cell is documented for the sketch thread only, and
// TypeScript calls them only there; job workers reach only `JOBS`.
unsafe impl Sync for SketchCell {}

static ENGINE: SketchCell = SketchCell(UnsafeCell::new(None));
static JOBS: OnceLock<JobSystem> = OnceLock::new();

thread_local! {
    static LAST_ERROR: Cell<(u32, [u32; 2])> = const { Cell::new((0, [0, 0])) };
}

fn fail(code: u32, details: [u32; 2]) -> u32 {
    LAST_ERROR.with(|e| e.set((code, details)));
    code
}

fn core_failure(error: CoreError) -> u32 {
    fail(error.code(), error.details())
}

fn render_failure(detail: u32, value: u32) -> u32 {
    fail(codes::RENDER, [detail, value])
}

fn record_failure(error: RecordError) -> u32 {
    let (detail, value) = match error {
        RecordError::DrawListFull { megabytes } => (render_detail::DRAW_LIST_FULL, megabytes),
        RecordError::TooManySources { limit } => (render_detail::TOO_MANY_SOURCES, limit),
        RecordError::SkinnedVerticesFull { megabytes } => {
            (render_detail::SKINNED_VERTICES_FULL, megabytes)
        }
        RecordError::SkinnedPagesFull { limit } => (render_detail::SKINNED_PAGES_FULL, limit),
        RecordError::BufferFull { bytes } => (render_detail::BUFFER_FULL, bytes),
        RecordError::ShadowAtlasTooLarge { megabytes } => {
            (render_detail::SHADOW_ATLAS_TOO_LARGE, megabytes)
        }
        RecordError::GraphTexturesFull { limit } => (render_detail::GRAPH_TEXTURES_FULL, limit),
        RecordError::OutOfMemory { bytes } => {
            return core_failure(CoreError::OutOfMemory { bytes });
        }
        RecordError::Graph(error) => return fail(error.code(), error.details()),
    };
    render_failure(detail, value)
}

/// The failure of an allocation of `bytes` that the engine's memory could not hold: E1109.
fn out_of_memory(bytes: u64) -> u32 {
    core_failure(CoreError::OutOfMemory {
        bytes: u32::try_from(bytes).unwrap_or(u32::MAX),
    })
}

fn arrays_failure(error: ArraysError) -> u32 {
    let (problem, value) = match error {
        ArraysError::OutOfMemory { bytes } => return out_of_memory(bytes),
        ArraysError::NoVertices => (arrays_problem::NO_VERTICES, 0),
        ArraysError::Length(array) => (arrays_problem::LENGTH, array as u32),
        ArraysError::Type(array) => (arrays_problem::TYPE, array as u32),
        ArraysError::NotTriangles => (arrays_problem::NOT_TRIANGLES, 0),
        ArraysError::Twice(array) => (arrays_problem::TWICE, array as u32),
        ArraysError::Missing(array) => (arrays_problem::MISSING, array as u32),
        ArraysError::IndexOutOfRange { at } => (arrays_problem::INDEX_OUT_OF_RANGE, at),
        ArraysError::NotFinite { array, at } => (arrays_problem::NOT_FINITE + array as u32, at),
    };
    fail(codes::BAD_ARRAYS, [problem, value])
}

fn texture_failure(error: TextureError) -> u32 {
    match error {
        TextureError::Core(error) => core_failure(error),
        TextureError::TooLarge { limit } => render_failure(render_detail::TEXTURE_TOO_LARGE, limit),
        TextureError::Full => render_failure(render_detail::TEXTURES_FULL, MAX_TEXTURES),
        TextureError::ArraysFull => render_failure(render_detail::TEXTURE_ARRAYS_FULL, MAX_ARRAYS),
        TextureError::Unsupported => render_failure(render_detail::BAD_TEXTURE, 0),
    }
}

/// The handle of `texture`, a texture's handle or 0 for none, or the failure of a texture that is
/// not live.
fn texture_or_none(settings: &SceneSettings, texture: u32) -> Result<Handle, u32> {
    let handle = Handle::from_raw(texture);
    if !handle.is_none()
        && let Err(error) = settings.textures().bytes(handle)
    {
        return Err(texture_failure(error));
    }
    Ok(handle)
}

fn material_failure(error: MaterialError) -> u32 {
    match error {
        MaterialError::Full { waiting } => render_failure(render_detail::MATERIALS_FULL, waiting),
        MaterialError::Unknown(id) => render_failure(render_detail::UNKNOWN_MATERIAL, id),
        // The engine's own calls name only the values that sketches set.
        MaterialError::Value(_) => render_failure(render_detail::UNKNOWN_MATERIAL, 0),
    }
}

/// Runs `f` on the engine, or fails with `NOT_READY` before `initEngine`.
fn with_engine(f: impl FnOnce(&mut Engine) -> u32) -> u32 {
    // SAFETY: only the sketch thread calls this (see `SketchCell`), and no call nests another, so
    // this is the only reference to the engine while `f` runs.
    let engine = unsafe { (*ENGINE.0.get()).as_mut() };
    match engine {
        Some(engine) => f(engine),
        None => fail(codes::NOT_READY, [0, 0]),
    }
}

/// Like `with_engine`, for functions that return a handle, an id or an address: 0 on failure.
fn value_with_engine(f: impl FnOnce(&mut Engine) -> Result<u32, u32>) -> u32 {
    let mut value = 0;
    let status = with_engine(|engine| match f(engine) {
        Ok(v) => {
            value = v;
            0
        }
        Err(code) => code,
    });
    if status == 0 { value } else { 0 }
}

/// The answer of `f` as a float, where it gave one, or -1 where it failed, which no gap or length
/// is.
fn float_with_engine(f: impl FnOnce(&mut Engine) -> Result<f32, u32>) -> f32 {
    let mut value = -1.0;
    let status = with_engine(|engine| match f(engine) {
        Ok(v) => {
            value = v;
            0
        }
        Err(code) => code,
    });
    if status == 0 { value } else { -1.0 }
}

fn address<T>(slice: &[T]) -> u32 {
    slice.as_ptr() as usize as u32
}

/// The code of the last failure on this thread, from the engine's error table (1101 and up).
#[wasm_bindgen(js_name = lastErrorCode)]
pub fn last_error_code() -> u32 {
    LAST_ERROR.with(|e| e.get().0)
}

/// One of the last failure's two detail numbers; the error table says what each means.
#[wasm_bindgen(js_name = lastErrorDetail)]
pub fn last_error_detail(index: u32) -> u32 {
    LAST_ERROR.with(|e| e.get().1[(index & 1) as usize])
}

/// Creates the engine on the sketch thread, and the job system that `job_workers` job workers
/// serve, timing their work with the browser's clock. On WebGPU, `storage_binding_bytes` is the
/// largest storage binding of the device the engine draws with, and the capability flags say
/// whether it has transient attachments. On WebGL2 (`webgl2`), the capability flags say whether
/// the device has multi-draw and draws into targets of 16-bit floats, and `max_texture_size` is its
/// largest texture. Scene passes draw
/// into a target of format `scene_color`: a float format for HDR color, or the canvas's for the
/// 8-bit path. `antialias` is the anti-aliasing mode's code; an unknown code takes MSAA.
/// `transparent` keeps the canvas clear where nothing draws. Without `cell_culling`, culling tests
/// every object, with no grid cells skipped first. With `depth_prepass`, each camera view draws its
/// opaque objects' depth before it shades them. `prepass_color` is how such a prepass starts the
/// stand-in color that it never draws, where a screen step splits it from the opaque pass
/// (`constants::prepass_color`), which a benchmark page measures on WebGL2. With `mirror_prepass`,
/// the mirrors of planar reflections draw such a prepass too. `skinning` is the code
/// of WebGPU's skinning mode
/// (`constants::SKINNING`): the skinning pass with or without its savings, or the vertex shader of
/// each pass; an unknown code takes the default. With `index_instances`, WebGPU's vertex shaders
/// read each culled instance by index from storage buffers, not from a copy that the culling
/// shader writes, for the test of decision record D-23. With `large_world`, each object's position
/// holds whole cells besides its 32-bit part, so positions keep their precision at any distance.
/// With `gpu_occlusion`, WebGPU culls each camera view in two phases against a depth pyramid. With
/// `direct_draws`, WebGPU culls on the CPU and draws every bucket directly, which a start-up probe
/// picks on a device where the GPU's indirect draws are measurably slower. The shadow cascades
/// store depth in `shadow_depth_bits`: 32 for floats, else 16.
/// The scene starts with room for `expected_objects` objects, or for `START_OBJECTS` with 0, and
/// grows when it needs more (`ensure_room`, `grow_ahead`). Every other capacity is fixed from here
/// on.
/// The chunks that the heap's fills for a test took, as a list that each chunk's first word links.
static FILLED: AtomicUsize = AtomicUsize::new(0);

/// For a test: with `fill`, fills the heap until it refuses a request just too large for its
/// reserve, and then makes plain requests until one spends the reserve. Without it, frees what the
/// fills took, apart from the plain requests, as a page frees memory. Returns whether the reserve is
/// spent.
#[wasm_bindgen(js_name = fillHeapForTest)]
pub fn fill_heap_for_test(fill: bool) -> bool {
    const PLAIN_BYTES: usize = 64 << 10;
    /// The most plain requests, which bound a fill in a heap that keeps no reserve.
    const MOST_PLAIN: usize = 1024;
    // One byte too large for the reserve, so the heap refuses a chunk rather than carry it.
    let chunk =
        Layout::from_size_align((4 << 20) + 1, align_of::<usize>()).expect("a valid layout");
    if !fill {
        let mut at = FILLED.swap(0, Ordering::Relaxed);
        while at != 0 {
            // SAFETY: each chunk on the list came from the allocator with this layout, and its first
            // word names the next chunk.
            let next = unsafe { (at as *const usize).read() };
            unsafe { std::alloc::dealloc(at as *mut u8, chunk) };
            at = next;
        }
        return heap_reserve_spent();
    }
    loop {
        // SAFETY: the layout's size is not zero.
        let at = unsafe { std::alloc::alloc(chunk) };
        if at.is_null() {
            break;
        }
        // SAFETY: the chunk holds a word at its start, aligned for it.
        unsafe { (at as *mut usize).write(FILLED.load(Ordering::Relaxed)) };
        FILLED.store(at as usize, Ordering::Relaxed);
    }
    // Plain requests, which cannot report a refusal, until one spends the reserve.
    for _ in 0..MOST_PLAIN {
        if heap_reserve_spent() {
            break;
        }
        std::mem::forget(vec![0u8; PLAIN_BYTES]);
    }
    heap_reserve_spent()
}

/// True while a small request has spent the heap's reserve, so that a frame should stop with E1109.
fn heap_reserve_spent() -> bool {
    #[cfg(target_arch = "wasm32")]
    return heap::reserve_spent();
    #[cfg(not(target_arch = "wasm32"))]
    false
}

/// The failure of a frame that a spent reserve stops: E1109, naming the reserve's size.
fn reserve_spent_failure() -> u32 {
    record_failure(RecordError::OutOfMemory {
        bytes: null3d_core::alloc::HEAP_RESERVE as u32,
    })
}

/// Takes the heap's reserve back after a frame that it stopped, where the heap has room for it again:
/// once the page has freed enough memory, the next frame draws. A block that does not fit leaves the
/// reserve spent, which the next frame reports.
fn take_back_reserve() {
    #[cfg(target_arch = "wasm32")]
    let _ = heap::take_reserve();
}

/// The bytes that a large request can still take under the memory's declared maximum: the maximum
/// less the static part, the heap's reserve for small requests and what the allocations hold now.
/// A load projects its own peak against it before it allocates. -1 for a memory without a maximum.
#[wasm_bindgen(js_name = heapRoom)]
pub fn heap_room() -> f64 {
    #[cfg(target_arch = "wasm32")]
    return heap::room().map_or(-1.0, |bytes| bytes as f64);
    #[cfg(not(target_arch = "wasm32"))]
    -1.0
}

/// Notes the shared memory's declared maximum in MiB, ahead of `initEngine`. A build whose memory
/// has none is left with 0.
#[wasm_bindgen(js_name = setMemoryMaximum)]
pub fn set_memory_maximum(mib: u32) {
    null3d_core::alloc::set_memory_maximum(mib);
}

/// Prints the message of each panic and of each failed allocation to the console, since both stop the
/// core with a bare trap. A shipped core is built to stop at once, with no message in it: the messages
/// and the code that writes them would take a tenth of the download.
#[cfg(not(panic = "immediate-abort"))]
fn print_traps() {
    std::panic::set_hook(Box::new(|info| {
        console_error(&format!("null3D core: {info}"))
    }));
    // A failed allocation stops with a trap and no panic, so the panic hook never sees it. The heap
    // has just refused a request here, so the message is written on the stack.
    std::alloc::set_alloc_error_hook(|layout| {
        let mut digits = [0u8; 20];
        let mut at = digits.len();
        let mut left = layout.size();
        while left > 0 || at == digits.len() {
            at -= 1;
            digits[at] = b'0' + (left % 10) as u8;
            left /= 10;
        }
        console_error("null3D core: the heap refused a request of this many bytes:");
        console_error(std::str::from_utf8(&digits[at..]).unwrap_or("?"));
    });
}

#[wasm_bindgen(js_name = initEngine)]
#[allow(clippy::too_many_arguments)]
pub fn init_engine(
    job_workers: u32,
    expected_objects: u32,
    max_batches: u32,
    commands: u32,
    storage_binding_bytes: u32,
    webgl2: bool,
    capabilities: u32,
    max_texture_size: u32,
    scene_color: u32,
    scene_color_truncates: bool,
    antialias: u32,
    transparent: bool,
    cell_culling: bool,
    depth_prepass: bool,
    prepass_color: u32,
    mirror_prepass: bool,
    skinning: u32,
    index_instances: bool,
    large_world: bool,
    gpu_occlusion: bool,
    direct_draws: bool,
    shadow_depth_bits: u32,
    leave_out_unseen: bool,
    brightest: f32,
) -> u32 {
    // An engine never runs without the heap's reserve, which its small requests need.
    #[cfg(target_arch = "wasm32")]
    if let Err(bytes) = heap::take_reserve() {
        return out_of_memory(bytes as u64);
    }
    #[cfg(not(panic = "immediate-abort"))]
    print_traps();
    // A core holds the frame builder of its own GPU path, and none of the other's code.
    let builds = [cfg!(feature = "webgpu"), cfg!(feature = "webgl2")];
    if !builds[usize::from(webgl2)] {
        return fail(codes::NOT_READY, [1, 0]);
    }
    // SAFETY: as in `with_engine`; no other call on the sketch thread runs while this one does.
    let cell = unsafe { &mut *ENGINE.0.get() };
    if cell.is_some() {
        return fail(codes::NOT_READY, [1, 0]);
    }
    // An engine started again in the same instance, as the single-threaded build is, keeps the
    // job system of the one before when it has the same workers.
    let reusable = |jobs: &JobSystem| jobs.worker_count() == job_workers && !jobs.is_shut_down();
    let jobs_ready = match JOBS.get() {
        Some(jobs) => reusable(jobs),
        None => JOBS
            .set(JobSystem::with_config(JobConfig {
                workers: job_workers,
                clock: Some(performance_now),
                want_workers: Some(want_job_workers),
                refresh_memory: Some(refresh_memory),
                ..JobConfig::default()
            }))
            .is_ok(),
    };
    if !jobs_ready {
        return fail(codes::NOT_READY, [1, 0]);
    }
    let canvas = CanvasOutput {
        scene_color: SceneColor::from_format(scene_color)
            .rounding(scene_color_truncates)
            .brightest(brightest),
        antialias: Antialias::from_code(antialias).unwrap_or_default(),
        transparent,
    };
    let capabilities = Capabilities::from_bits(u64::from(capabilities));
    let cascade_depth = CascadeDepth::from_bits(shadow_depth_bits);
    let scene_capacity = match expected_objects {
        0 => START_OBJECTS,
        expected => expected.min(MAX_SLOTS),
    };
    *cell = Some(Engine {
        scene: if large_world {
            SceneStorage::with_large_world(scene_capacity)
        } else {
            SceneStorage::with_capacity(scene_capacity)
        },
        ring: CommandRing::with_capacity(commands),
        batches: BatchTable::with_capacity(max_batches),
        chunk_rows: ChunkRowTable::default(),
        splat_counts: Vec::new(),
        splat_packed: 0,
        lights: LightTable::new(),
        snapshot: FrameSnapshot::with_capacity(UPLOAD_RANGES),
        memory: MemoryRegister::new(),
        memory_values: vec![0.0; MEMORY_AREA_COUNT * 3].into_boxed_slice(),
        renderer: if webgl2 {
            Box::new(CpuCulledRenderer::new(CpuCulledConfig {
                canvas,
                multi_draw: capabilities.contains(Capabilities::MULTI_DRAW),
                first_provoking_vertex: capabilities.contains(Capabilities::FIRST_PROVOKING_VERTEX),
                float16_targets: capabilities.contains(Capabilities::FLOAT16_TARGETS),
                whole_compressed_layers: capabilities
                    .contains(Capabilities::WHOLE_COMPRESSED_LAYERS),
                max_texture_size: max_texture_size.max(CpuCulledConfig::default().max_texture_size),
                cell_culling,
                depth_prepass,
                mirror_prepass,
                prepass_color: PrepassColor::from_code(prepass_color),
                cascade_depth,
                ..CpuCulledConfig::default()
            }))
        } else {
            Box::new(GpuDrivenRenderer::new(RendererConfig {
                canvas,
                transient_attachments: capabilities.contains(Capabilities::TRANSIENT_ATTACHMENTS),
                storage_binding_bytes: storage_binding_bytes.clamp(
                    sizes::PORTABLE_STORAGE_BINDING_BYTES,
                    MAX_USEFUL_BINDING_BYTES,
                ),
                cell_culling,
                depth_prepass,
                mirror_prepass,
                skinning: SkinningMode::from_code(skinning).unwrap_or_default(),
                index_instances,
                gpu_occlusion: gpu_occlusion && !direct_draws,
                direct_draws,
                leave_out_unseen,
                cascade_depth,
                ..RendererConfig::default()
            }))
        },
        structure_changed: true,
        brightest,
        pipelines_replaced: false,
        rebuilt: false,
        world_matrix: [0.0; 12],
        staging: Vec::new(),
        play_args: [0.0; play_arg::COUNT],
        call_values: [0.0; call_value::COUNT as usize],
        fog_volume_values: Box::new([0.0; constants::fog_volume_value::COUNT as usize]),
        lines: LineStore::default(),
        capsules: CapsuleStore::default(),
        animations: None,
        retired_matrices: Vec::new(),
        morphs: MorphWeights::new(),
        removed_meshes: Vec::new(),
        clip_jobs: Vec::new(),
        queries: SceneQueries::new(),
        query_input: [0.0; query::INPUT_FLOATS as usize],
        query_hits: vec![0.0; query::HIT_FLOATS as usize],
        query_rays: Vec::new(),
        pick_results: Box::new([0; null3d_render::pick::RING * null3d_render::pick::RESULT_WORDS]),
        pass_read_bytes: vec![
            0;
            null3d_render::readback::RING
                * null3d_render::readback::MAX_BYTES as usize
        ]
        .into_boxed_slice(),
        pick_recorded: false,
        pick_covered: false,
        pick_frame: NO_PICK_FRAME,
        bounce_view: null3d_render::bounce::ViewMark::default(),

        post_values: Box::new(POST_DEFAULTS),
        environment_values: Box::new([0.0; constants::environment_value::COUNT as usize]),
        light_probe_values: Box::new([0.0; constants::light_probe_value::COUNT as usize]),
        background_values: Box::new([0.0; constants::background_value::COUNT as usize]),
        effect_values: Box::new([0.0; EFFECT_FLOATS]),
        effect_textures: Box::new([0; MAX_EFFECT_TEXTURES]),
        graph_message: String::new(),
        expected_objects,
        ahead_failed: 0,
    });
    0
}

/// The address of the environment's values (`constants::environment_value`), which TypeScript
/// writes before it calls `setEnvironment`.
#[wasm_bindgen(js_name = environmentValues)]
pub fn environment_values() -> u32 {
    value_with_engine(|e| Ok(address(&e.environment_values[..])))
}

/// The address of the block of the light probe grid's values (`LIGHT_PROBE_VALUE_*`), 32-bit floats
/// that TypeScript writes before it calls `setLightProbeGrid`.
#[wasm_bindgen(js_name = lightProbeValues)]
pub fn light_probe_values() -> u32 {
    value_with_engine(|e| Ok(address(&e.light_probe_values[..])))
}

/// The address of the block of the background's values (`background_value`), which TypeScript
/// writes before it calls `setBackgroundSource`.
#[wasm_bindgen(js_name = backgroundValues)]
pub fn background_values() -> u32 {
    value_with_engine(|e| Ok(address(&e.background_values[..])))
}

/// The address of a custom effect's uniforms, the floats that TypeScript writes before it calls
/// `setEffect`.
#[wasm_bindgen(js_name = effectValues)]
pub fn effect_values() -> u32 {
    value_with_engine(|e| Ok(address(&e.effect_values[..])))
}

/// The address of a custom effect's or a full-screen pass's texture handles, one for each texture
/// that its WGSL declares and 0 after them, which TypeScript writes with its values.
#[wasm_bindgen(js_name = effectTextures)]
pub fn effect_textures() -> u32 {
    value_with_engine(|e| Ok(address(&e.effect_textures[..])))
}

/// The textures at `effectTextures`, as an effect's or a full-screen pass's maps.
fn effect_maps(e: &Engine) -> EffectMaps {
    EffectMaps {
        textures: e.effect_textures.map(Handle::from_raw),
        ..EffectMaps::default()
    }
}

/// Sets the custom effect at place `index` in the order effects run, from the next frame on: the
/// effect whose compiled WGSL has render pipeline template `template`, with the flags
/// (`constants::effect_flag`), the uniforms at `effectValues` and the textures at
/// `effectTextures`. A new place goes after the last one. Template 0 removes the effect at `index`
/// and every one after it. The TypeScript API checks the places, the uniforms and the textures.
#[wasm_bindgen(js_name = setEffect)]
pub fn set_effect(index: u32, template: u32, flags: u32) -> u32 {
    with_engine(|e| {
        let level = (flags >> constants::effect_flag::BLOOM_SHIFT) & 0xff;
        let effect = (template != 0).then_some(Effect {
            template,
            depth: flags & constants::effect_flag::DEPTH != 0,
            bloom: (level != 0).then_some(level - 1),
            values: *e.effect_values,
            maps: effect_maps(e),
        });
        e.renderer.settings_mut().set_effect(index as usize, effect);
        0
    })
}

/// Draws the `length` custom effects from place `index` on as one group, with the joined shader
/// of render pipeline template `template`, from the next frame on, once its pipeline is built.
/// Template 0 ends the group that starts at `index`.
#[wasm_bindgen(js_name = setEffectGroup)]
pub fn set_effect_group(index: u32, length: u32, template: u32) -> u32 {
    with_engine(|e| {
        e.renderer
            .settings_mut()
            .set_effect_group(index as usize, length as usize, template);
        0
    })
}

/// Folds the custom effects from place `index` on into the final pass, with the final pass's
/// build of render pipeline template `template`, from the next frame on, while nothing reads the
/// image between them. Template 0 folds none.
#[wasm_bindgen(js_name = setEffectFold)]
pub fn set_effect_fold(index: u32, template: u32) -> u32 {
    with_engine(|e| {
        e.renderer
            .settings_mut()
            .set_effect_fold(index as usize, template);
        0
    })
}

/// Makes the final pass map HDR color with the custom tone curve whose compiled WGSL has render
/// pipeline templates from `template` on, from the next frame on: the pass's build at `template`
/// and its bloom build at the next. Template 0 returns to the tone mapping that `setOutput` sets.
#[wasm_bindgen(js_name = setToneCurve)]
pub fn set_tone_curve(template: u32) -> u32 {
    with_engine(|e| {
        e.renderer
            .settings_mut()
            .set_tone_curve((template != 0).then_some(template));
        0
    })
}

/// The address of the post-processing values (`constants::post_value`), which TypeScript writes
/// before it calls `setOutput`, `setBloom`, `setLut`, `setVignette`, `setSharpen` or `setOutline`.
#[wasm_bindgen(js_name = postValues)]
pub fn post_values() -> u32 {
    value_with_engine(|e| Ok(address(&e.post_values[..])))
}

// The page calls this when it stops an engine that runs on the page's own thread, as the
// single-threaded build does, because the page keeps that build's instance for the next engine.
// Its doc comment stays short: wasm-bindgen copies it into the glue that every page downloads.
/// Drops the engine, so that `initEngine` can create another.
#[wasm_bindgen(js_name = destroyEngine)]
pub fn destroy_engine() {
    // SAFETY: as in `with_engine`; the sketch thread calls it after the engine's last step.
    unsafe { *ENGINE.0.get() = None };
}

// Each doc comment below stays short: wasm-bindgen copies it into the glue.
/// Serves the job system on job worker `index` until it returns: 0 at stop, 1 for a call, 2 to
/// yield to the thread's own tasks.
#[wasm_bindgen(js_name = jobWorkerLoop)]
pub fn job_worker_loop(index: u32) -> u32 {
    match JOBS.wait().worker_loop(index) {
        LoopExit::Stopped => 0,
        LoopExit::Called => 1,
        LoopExit::Yielded => 2,
    }
}

/// Asks job worker `index` to leave its loop to run a task.
#[wasm_bindgen(js_name = callJobWorker)]
pub fn call_job_worker(index: u32) {
    if let Some(jobs) = JOBS.get() {
        jobs.call_worker(index);
    }
}

/// Ends one task call of job worker `index`.
#[wasm_bindgen(js_name = jobWorkerCallDone)]
pub fn job_worker_call_done(index: u32) {
    if let Some(jobs) = JOBS.get() {
        jobs.call_done(index);
    }
}

/// The task calls of job worker `index` that it has not finished.
#[wasm_bindgen(js_name = jobWorkerCalls)]
pub fn job_worker_calls(index: u32) -> u32 {
    JOBS.get().map_or(0, |jobs| jobs.pending_calls(index))
}

/// Counts the frame chunk that job worker `index` held when its loop failed as done and as
/// failed, so the sketch thread's wait for it ends. The worker's own thread calls it after the
/// failure.
#[wasm_bindgen(js_name = jobWorkerFailed)]
pub fn job_worker_failed(index: u32) {
    if let Some(jobs) = JOBS.get() {
        jobs.worker_failed(index);
    }
}

/// The work of the parallel loops that the sketch thread handed out since the last call, in the
/// loops' base units, which starts the total again from zero. Reading it reads no clock.
#[wasm_bindgen(js_name = takeHandedWork)]
pub fn take_handed_work() -> u32 {
    JOBS.get().map_or(0, JobSystem::take_handed_work)
}

/// The whole microseconds that the sketch thread spent in parallel loops that it handed out since
/// the last call, which starts the total again from zero. The page starts job workers as it grows.
#[wasm_bindgen(js_name = takeHandedUs)]
pub fn take_handed_us() -> u32 {
    JOBS.get().map_or(0, JobSystem::take_handed_us)
}

/// Starts or stops the timing of the parallel loops that the sketch thread hands out. Each timing
/// reads the browser's clock, which allocates, so the sketch thread times them only while it may
/// ask for more job workers.
#[wasm_bindgen(js_name = timeHandedLoops)]
pub fn time_handed_loops(on: bool) {
    if let Some(jobs) = JOBS.get() {
        jobs.time_handed_loops(on);
    }
}

/// The whole microseconds job worker `index` spent on work since the last call for it, which
/// starts its total again from zero. The sketch thread reads it once per frame.
#[wasm_bindgen(js_name = takeJobBusyUs)]
pub fn take_job_busy_us(index: u32) -> u32 {
    JOBS.get().map_or(0, |jobs| jobs.take_busy_us(index))
}

/// The address of the job system's wake word, or 0 before it exists.
#[wasm_bindgen(js_name = jobsWakeAddress)]
pub fn jobs_wake_address() -> u32 {
    JOBS.get()
        .map_or(0, |jobs| jobs.stop_words().0.as_ptr() as usize as u32)
}

/// The address of the job system's stop flag, a byte, or 0 before it exists.
#[wasm_bindgen(js_name = jobsStopAddress)]
pub fn jobs_stop_address() -> u32 {
    JOBS.get()
        .map_or(0, |jobs| jobs.stop_words().1.as_ptr() as usize as u32)
}

/// The address of the job system's yield word, or 0 before it exists.
#[wasm_bindgen(js_name = jobsYieldAddress)]
pub fn jobs_yield_address() -> u32 {
    JOBS.get()
        .map_or(0, |jobs| jobs.yield_word().as_ptr() as usize as u32)
}

// --- Scene objects ---

/// The number of object slots; arrays have one more row, because slot 0 is never used.
#[wasm_bindgen(js_name = sceneCapacity)]
pub fn scene_capacity() -> u32 {
    value_with_engine(|e| Ok(e.scene.capacity()))
}

/// The address of the count of moves of viewed arrays; views made at another count are stale.
#[wasm_bindgen(js_name = arraysMovedAddress)]
pub fn arrays_moved_address() -> u32 {
    ARRAYS_MOVED.as_ptr() as usize as u32
}

/// The capacity, doubled from `capacity` as often as needed, that holds `needed` objects with a
/// quarter of its places to spare, so the frames after a large load do not grow it again.
fn grown_capacity(capacity: u32, needed: u32) -> u32 {
    let wanted = needed.saturating_add(needed / 3);
    let mut grown = capacity.max(1);
    while grown < wanted && grown < MAX_SLOTS {
        grown = grown.saturating_mul(2).saturating_add(1).min(MAX_SLOTS);
    }
    grown
}

/// Grows the scene to hold `capacity` objects, or as many as the renderer draws beside the
/// instance batches' rows, but at least `needed`. The renderer checks for its own room first, as for
/// a new batch.
fn grow_scene(e: &mut Engine, capacity: u32, needed: u32) -> Result<(), u32> {
    let batch_rows = e
        .batches
        .iter()
        .fold(0u32, |sum, (_, batch)| sum.saturating_add(batch.capacity()));
    let limit = e.renderer.max_sources();
    let capacity = capacity.min(limit.saturating_sub(batch_rows).saturating_sub(1));
    if capacity < needed || capacity <= e.scene.capacity() {
        return Err(record_failure(RecordError::TooManySources { limit }));
    }
    let added = capacity.saturating_sub(e.scene.capacity());
    let rows = AddedRows {
        rows: added,
        mesh: 0,
        // The arrays grow into new ones, so the old rows count again.
        bytes: u64::from(capacity) * u64::from(null3d_core::scene::ROW_BYTES),
    };
    e.renderer
        .reserve_sources(capacity + 1 + batch_rows, &rows)
        .map_err(|_| {
            core_failure(CoreError::OutOfMemory {
                bytes: added.saturating_mul(BYTES_PER_SOURCE),
            })
        })?;
    e.scene.try_grow(capacity).map_err(core_failure)?;
    e.renderer.note_added(Handle::NONE, &rows);
    e.structure_changed = true;
    arrays_moved();
    Ok(())
}

/// Grows the scene, when its free places are fewer than `count`, so it holds `count` more objects.
/// Past the most objects a handle can name, it leaves the scene alone, and the reserve fails.
fn ensure_room(e: &mut Engine, count: u32) -> Result<(), u32> {
    let (capacity, live) = (e.scene.capacity(), e.scene.slots().live_count());
    let needed = live.saturating_add(count);
    if needed <= capacity || needed > MAX_SLOTS {
        return Ok(());
    }
    grow_scene(e, grown_capacity(capacity, needed), needed)
}

/// Doubles the scene once it is three quarters full, at a frame's start, so that objects created
/// during play rarely find it full: a growth then costs a pause in the middle of the sketch's
/// code. A scene that holds no more than the page expects does not grow ahead.
fn grow_ahead(e: &mut Engine) {
    let (capacity, live) = (e.scene.capacity(), e.scene.slots().live_count());
    let threshold = (capacity - capacity / 4).max(e.expected_objects);
    if live <= threshold || capacity >= MAX_SLOTS || e.ahead_failed == capacity {
        return;
    }
    if grow_scene(e, grown_capacity(capacity, capacity + 1), live).is_err() {
        e.ahead_failed = capacity;
    }
}

/// The address of one of the per-slot arrays TypeScript writes (see `constants::scene_field`):
/// positions (3 floats), rotations (4), scales (3), local bounding radii (1), local bounding
/// sphere centres (3), the whole cells of each position (3 integers, or 0 without large-world
/// mode), or the dirty bitset's words, which TypeScript views as 32-bit words.
#[wasm_bindgen(js_name = sceneArrays)]
pub fn scene_arrays(field: u32) -> u32 {
    value_with_engine(|e| {
        Ok(match field {
            scene_field::POSITIONS => address(e.scene.positions()),
            scene_field::ROTATIONS => address(e.scene.rotations()),
            scene_field::SCALES => address(e.scene.scales()),
            scene_field::LOCAL_RADII => address(e.scene.local_radii()),
            scene_field::LOCAL_CENTERS => address(e.scene.local_centers()),
            scene_field::POSITION_CELLS if e.scene.is_large_world() => {
                address(e.scene.position_cells())
            }
            scene_field::POSITION_CELLS => 0,
            _ => address(e.scene.dirty().words()),
        })
    })
}

/// Reserves an object slot, growing the scene when it is full, and returns its handle; TypeScript
/// writes the object's transform, then a create command.
#[wasm_bindgen(js_name = reserveObject)]
pub fn reserve_object() -> u32 {
    value_with_engine(|e| {
        ensure_room(e, 1)?;
        e.scene.reserve().map(Handle::raw).map_err(core_failure)
    })
}

/// Reserves `count` object slots at once, growing the scene when too few are free, or reserves
/// none when it cannot grow, and returns the address
/// of their handles in the staging words. TypeScript writes the objects' transforms, then their
/// create commands, as after `reserveObject`.
#[wasm_bindgen(js_name = reserveObjects)]
pub fn reserve_objects(count: u32) -> u32 {
    value_with_engine(|e| {
        ensure_room(e, count)?;
        let at = reserve_staging(e, count)?;
        e.scene.reserve_many(&mut e.staging).map_err(core_failure)?;
        Ok(at)
    })
}

/// Copies an object's world matrix of the current frame into the engine's matrix words (see
/// `worldMatrixAddress`): 12 numbers, rows of a 3 × 4 matrix, with its translation from the origin
/// in 64-bit floats.
#[wasm_bindgen(js_name = worldMatrix)]
pub fn world_matrix(handle: u32) -> u32 {
    with_engine(
        |e| match e.scene.absolute_world_matrix(Handle::from_raw(handle)) {
            Ok(matrix) => {
                e.world_matrix = matrix;
                0
            }
            Err(error) => core_failure(error),
        },
    )
}

/// The address of the 12 64-bit floats that `worldMatrix` writes.
#[wasm_bindgen(js_name = worldMatrixAddress)]
pub fn world_matrix_address() -> u32 {
    value_with_engine(|e| Ok(address(&e.world_matrix)))
}

/// The address of the numbers of the next setter call (`constants::call_value`): 64-bit floats.
#[wasm_bindgen(js_name = callValues)]
pub fn call_values() -> u32 {
    value_with_engine(|e| Ok(address(&e.call_values)))
}

/// The address of the local fog volumes' values (`constants::fog_volume_value`), 32-bit floats
/// that TypeScript writes before it calls `setFogVolumes`.
#[wasm_bindgen(js_name = fogVolumeValues)]
pub fn fog_volume_values() -> u32 {
    value_with_engine(|e| Ok(address(&e.fog_volume_values[..])))
}

/// The command ring (see `constants::ring_field`): the record array's address, its capacity in
/// records, or the address of the write index TypeScript advances or of the read index the core
/// advances.
#[wasm_bindgen(js_name = commandRing)]
pub fn command_ring(field: u32) -> u32 {
    value_with_engine(|e| {
        Ok(match field {
            ring_field::RECORDS => address(e.ring.records()),
            ring_field::CAPACITY => e.ring.capacity(),
            ring_field::WRITE_INDEX => e.ring.write_index().as_ptr() as usize as u32,
            _ => e.ring.read_index().as_ptr() as usize as u32,
        })
    })
}

// --- The frame ---

// The material places that came free while an earlier frame was open go back once the ring has
// applied the changes that let them go, also when that frame's record never ended.
/// Starts a frame and applies every pending command. Frames count from 1. The sketch time in
/// milliseconds and the step since the frame before in microseconds come as whole numbers, which
/// cross into WebAssembly without a new number object each frame; shaders read them as seconds.
/// `records` is true when `recordFrame` follows: material places that come free from then on wait
/// for the record's end, because the record may still draw objects that name them.
#[wasm_bindgen(js_name = beginFrame)]
pub fn begin_frame(frame: u32, time_ms: u32, step_us: u32, records: bool) -> u32 {
    with_engine(|e| {
        let time = time_ms as f32 / 1000.0;
        let step = step_us as f32 / 1_000_000.0;
        e.renderer.settings_mut().set_clock(time, step, frame);
        let applied = e.scene.apply_ring(&e.ring, frame);
        let materials = e.renderer.settings_mut().materials_mut();
        materials.end_frame();
        if records {
            materials.begin_frame();
        }
        grow_ahead(e);
        if !e.retired_matrices.is_empty() {
            e.retired_matrices
                .retain(|(free_at, _)| frame_after(*free_at, frame));
        }
        e.structure_changed |= e.scene.take_structure_changed();
        if !e.removed_meshes.is_empty() {
            release_mesh_ids(e);
        }
        let refitted = e.renderer.fit_meshes();
        meshes_refitted(e, refitted);
        match applied {
            Ok(()) => 0,
            Err(failure) => {
                e.structure_changed = true;
                core_failure(failure.error)
            }
        }
    })
}

/// Wakes the job workers ahead of the frame's engine work when the previous frame gave them work,
/// so they are ready when this frame's parallel work comes.
#[wasm_bindgen(js_name = prepareJobs)]
pub fn prepare_jobs() {
    if let Some(jobs) = JOBS.get() {
        jobs.prepare_frame();
    }
}

/// Updates world matrices and bounding spheres of scene objects, in parallel on the job workers.
#[wasm_bindgen(js_name = updateTransforms)]
pub fn update_transforms() -> u32 {
    let Some(jobs) = JOBS.get() else {
        return fail(codes::NOT_READY, [0, 0]);
    };
    with_engine(|e| {
        e.scene.update_transforms(jobs);
        e.structure_changed |= e.scene.take_mirror_changed();
        0
    })
}

/// Updates the world matrices and bounding spheres of the objects that the sketch moved after
/// `updateTransforms`, and of the objects below them. Call it before `cullFrame`.
#[wasm_bindgen(js_name = updateLateTransforms)]
pub fn update_late_transforms() -> u32 {
    with_engine(|e| {
        e.scene.update_late_transforms();
        e.structure_changed |= e.scene.take_mirror_changed();
        0
    })
}

/// The times that an object or an instance row entered a new grid cell while every cell was in
/// use, so that it went into the origin's cell instead.
#[wasm_bindgen(js_name = cellsRefused)]
pub fn cells_refused() -> u32 {
    value_with_engine(|e| Ok(e.scene.cell_table().refused()))
}

/// Updates the rows of every instance batch that need it.
#[wasm_bindgen(js_name = updateBatches)]
pub fn update_batches(frame: u32) -> u32 {
    let Some(jobs) = JOBS.get() else {
        return fail(codes::NOT_READY, [0, 0]);
    };
    with_engine(|e| {
        e.batches.update(jobs, frame, e.scene.cell_table_mut());
        e.structure_changed |= e.batches.take_mirror_changed();
        0
    })
}

/// Finds the frame's visible objects on the job workers, where the frame builder culls on the CPU,
/// for a canvas of this size in device pixels. Call it before `recordFrame`, with the same `scale`,
/// `built` and `draws`: the render scale in thousandths, which the choice of levels of detail reads
/// and which the views' frame values carry, the newest frame that the thread that draws drew with
/// every pipeline built, and 1 for a frame that draws or 0 for one that loads only. The frame
/// values that the cull builds are the ones its frame draws with, so they must be the render
/// size's, as `recordFrame`'s are.
#[wasm_bindgen(js_name = cullFrame)]
pub fn cull_frame(frame: u32, width: u32, height: u32, scale: u32, built: u32, draws: u32) -> u32 {
    if heap_reserve_spent() {
        return reserve_spent_failure();
    }
    let Some(jobs) = JOBS.get() else {
        return fail(codes::NOT_READY, [0, 0]);
    };
    with_engine(|e| {
        let scale = RenderScale::from_thousandths(scale);
        let built = (built, built);
        let (renderer, input) = e.frame(frame, (width, height), scale, jobs, built, draws != 0);
        match renderer.cull(&input) {
            Ok(()) => 0,
            Err(error) => record_failure(error),
        }
    })
}

// The frame draws the debug lines that `drawDebugLines` gave it, and then forgets them. `built` is
// the newest frame that the thread that draws drew with every pipeline built: shadow tiles drawn
// while a pipeline may still build draw again in the next frame. `draws` is 0 for a frame that
// loads only: the thread that draws drops its draws and dispatches, so work that the frame would
// count as done, such as the physical sky's tables, waits for the next frame that draws.
/// Records the frame's upload list and its draw list for a canvas of this size in device pixels.
/// The scene draws at a render scale of `scale` thousandths of the canvas's width and height, from
/// 1 to 1000. `joins_built` is `built` for the joined effects' pipelines (see
/// [`FrameInput::joins_built`]). `draws` is 1 for a frame that draws and 0 for a frame that loads
/// only.
#[wasm_bindgen(js_name = recordFrame)]
pub fn record_frame(
    frame: u32,
    width: u32,
    height: u32,
    scale: u32,
    built: u32,
    joins_built: u32,
    draws: u32,
) -> u32 {
    let spent = heap_reserve_spent();
    let failed = if spent {
        reserve_spent_failure()
    } else {
        record_whole_frame(frame, width, height, scale, built, joins_built, draws)
    };
    if failed != 0 {
        // Every failure ends here, so no frame publishes the list that its parity held before, and
        // the next frame uploads what this one did not.
        with_engine(|e| {
            e.structure_changed |= e.renderer.skip(frame);
            e.renderer.settings_mut().materials_mut().end_frame();
            0
        });
    }
    // The frame's last step takes the reserve back, so both steps of a stopped frame report E1109.
    if spent {
        take_back_reserve();
    }
    failed
}

/// Records a frame that only uploads textures. `apart` is 1 where the frames around it never draw.
#[wasm_bindgen(js_name = recordLoads)]
pub fn record_loads(frame: u32, apart: u32) -> u32 {
    with_engine(|e| match e.renderer.record_loads(frame, apart != 0) {
        Ok(()) => 0,
        Err(error) => record_failure(error),
    })
}

/// Records the frame for [`record_frame`], and returns 0 or the code of its failure.
fn record_whole_frame(
    frame: u32,
    width: u32,
    height: u32,
    scale: u32,
    built: u32,
    joins_built: u32,
    draws: u32,
) -> u32 {
    let Some(jobs) = JOBS.get() else {
        return fail(codes::NOT_READY, [0, 0]);
    };
    with_engine(|e| {
        // The new meshes' boxes, so the first query after a load takes none. A failure leaves them
        // to the next sync, which reports it.
        let _ = e.queries.note_new_meshes(e.renderer.settings(), jobs);
        let scale = RenderScale::from_thousandths(scale);
        let built = (built, joins_built);
        let (renderer, input) = e.frame(frame, (width, height), scale, jobs, built, draws != 0);
        let picked = renderer.settings().picking();
        let recorded = renderer.record(&input);
        renderer.settings_mut().materials_mut().end_frame();
        let pick_recorded = picked && !renderer.settings().picking();
        let pick_covered = pick_recorded && renderer.pick_covers_scene();
        e.lines.clear();
        e.pick_recorded = pick_recorded;
        if pick_recorded {
            // The answer stays until the next read: the sketch may poll frames after the one that
            // copied it, and those frames would otherwise overwrite it.
            e.pick_covered = pick_covered;
            e.pick_frame = frame;
        }
        match recorded {
            Ok(rebuilt) => {
                e.structure_changed = false;
                e.pipelines_replaced = false;
                e.rebuilt = rebuilt;
                0
            }
            Err(RecordError::Graph(error)) => graph_failure(e, error),
            Err(error) => record_failure(error),
        }
    })
}

/// The index list entries that a recorded frame draws, where the frame builder culls on the CPU,
/// or `NOT_COUNTED` where the GPU culls.
#[wasm_bindgen(js_name = visibleEntries)]
pub fn visible_entries(frame: u32) -> u32 {
    value_with_engine(|e| {
        Ok(e.renderer
            .visible_entries(frame)
            .unwrap_or(constants::NOT_COUNTED))
    })
}

/// The sources inside the camera's frustum that occlusion culling hid: in a recorded frame, where
/// the frame builder culls on the CPU, or in the newest frame whose counts the GPU sent back, where
/// GPU occlusion culling runs. `NOT_COUNTED` where neither runs.
#[wasm_bindgen(js_name = occludedEntries)]
pub fn occluded_entries(frame: u32) -> u32 {
    value_with_engine(|e| {
        Ok(e.renderer
            .occluded_entries(frame)
            .unwrap_or(constants::NOT_COUNTED))
    })
}

/// The ranges of cluster-tree patches that a recorded frame's views draw, the shadow views included,
/// or `NOT_COUNTED` where the GPU path picks the patches itself.
#[wasm_bindgen(js_name = patchRanges)]
pub fn patch_ranges(frame: u32) -> u32 {
    value_with_engine(|e| {
        Ok(e.renderer
            .patch_ranges(frame)
            .unwrap_or(constants::NOT_COUNTED))
    })
}

/// True when the last recorded frame rebuilt its draw tables after a structure change.
#[wasm_bindgen(js_name = drawTablesRebuilt)]
pub fn draw_tables_rebuilt() -> bool {
    let mut rebuilt = false;
    with_engine(|e| {
        rebuilt = e.rebuilt;
        0
    });
    rebuilt
}

/// Says whether a still view may accumulate its frames and rest: the image tests and hold mode turn
/// the accumulation off, so a captured frame is the frame the sketch drew once.
#[wasm_bindgen(js_name = setStillEnabled)]
pub fn set_still_enabled(enabled: bool) {
    with_engine(|e| {
        e.renderer.settings_mut().set_still_enabled(enabled);
        0
    });
}

/// Says that a new version of a pipeline has taken over from the old one on the thread that draws.
/// The next recorded frame then starts the accumulation of a still view again.
#[wasm_bindgen(js_name = pipelinesReplaced)]
pub fn pipelines_replaced() {
    with_engine(|e| {
        e.pipelines_replaced = true;
        0
    });
}

/// Says whether the frames also ask for the pipelines that measured levels of detail fade with once
/// the governor raises their threshold, and draw nothing with them: while the page records its
/// shader list, and after the first frame of a governed start whose builds do not stall its frames.
/// A raise asks for them itself. A change builds the draw tables again.
#[wasm_bindgen(js_name = setListsFades)]
pub fn set_lists_fades(lists: bool) {
    with_engine(|e| {
        if e.renderer.settings_mut().set_lists_fades(lists) {
            e.structure_changed = true;
        }
        0
    });
}

/// Draws the sky's volumetric clouds with the reference march while `on`, which a development
/// build's page switch asks for to measure the clouds against.
#[wasm_bindgen(js_name = setCloudReference)]
pub fn set_cloud_reference(on: bool) {
    with_engine(|e| {
        e.renderer.settings_mut().set_cloud_reference(on);
        0
    });
}

/// True when the last recorded frame's still view has accumulated enough frames that the thread
/// that draws may take frames without drawing them.
#[wasm_bindgen(js_name = frameRests)]
pub fn frame_rests() -> bool {
    let mut rests = false;
    with_engine(|e| {
        // A frame with a pick's read must draw, whatever the still view accumulated: a frame the
        // thread that draws takes without drawing it would never copy the ids back.
        // So must a frame whose overlays changed, which draw over the picture that rests.
        rests = !e.pick_recorded && !e.renderer.overlays_changed() && e.renderer.still().rests();
        0
    });
    rests
}

/// Makes the next recorded frame create every GPU object again and upload the whole scene, after
/// the thread that draws replaced a GPU device the browser took away.
#[wasm_bindgen(js_name = resetGpu)]
pub fn reset_gpu() -> u32 {
    with_engine(|e| {
        e.renderer.reset_gpu();
        0
    })
}

/// The address of the draw list of a frame parity. It moves when a frame needs more room than any
/// before, so the thread that draws reads it with each frame.
#[wasm_bindgen(js_name = drawListAddress)]
pub fn draw_list_address(parity: u32) -> u32 {
    value_with_engine(|e| Ok(address(e.renderer.list(parity).words())))
}

/// The number of 32-bit words recorded for a frame.
#[wasm_bindgen(js_name = drawListWords)]
pub fn draw_list_words(frame: u32) -> u32 {
    value_with_engine(|e| Ok(e.renderer.list(frame).len() as u32))
}

/// The generation of the plan's texture list, which changes when a pass change makes the frame
/// make some targets again. A frame's list recorded under an older generation names textures that
/// a later plan replaced, so the thread that draws skips it.
#[wasm_bindgen(js_name = planEpoch)]
pub fn plan_epoch() -> u32 {
    value_with_engine(|e| Ok(e.renderer.plan_epoch()))
}

// --- The memory register, which only development pages read ---
//
// Each table and allocator reports the bytes that it reserves, uses and has used at most. A report
// runs only when the page asks for one, so a page that shows no development figures pays nothing.
// The figures go into three numbers per area, in the order of `null3d_core::memory::area`, which
// the page names (`packages/engine/src/shared/memory-area.ts`).

/// Fills the register with what each table and allocator holds, and returns the address of three
/// numbers per area: the bytes that it reserves, uses and has used at most.
#[wasm_bindgen(js_name = updateMemoryRegister)]
pub fn update_memory_register() -> u32 {
    value_with_engine(|e| {
        e.memory.begin();
        e.scene.account(&mut e.memory);
        e.batches.account(&mut e.memory);
        e.chunk_rows.account(&mut e.memory);
        e.renderer.account(&mut e.memory);
        if let Some(animations) = &e.animations {
            animations.account(&mut e.memory);
        }
        e.memory.report(&mut e.memory_values);
        Ok(address(&e.memory_values[..]))
    })
}

/// The number of memory areas that `updateMemoryRegister` reports.
#[wasm_bindgen(js_name = memoryAreas)]
pub fn memory_areas() -> u32 {
    MEMORY_AREA_COUNT as u32
}

// --- Debug lines, which only development builds of the engine draw ---
//
// TypeScript writes each frame's points into the arrays whose addresses `debugLineArrays` gives,
// after `reserveDebugLines` makes room for them, and `drawDebugLines` has the next recorded frame
// draw them. Making room keeps the points written since the last recorded frame, but can move
// the arrays, so TypeScript then reads their addresses again. The arrays hold each point's
// position, three 64-bit floats, and its sRGB color, one 32-bit word (`constants::debug_line_field`).
// The doc comments stay short: wasm-bindgen copies them into the glue that every page downloads.

/// Makes room for debug line points.
#[wasm_bindgen(js_name = reserveDebugLines)]
pub fn reserve_debug_lines(points: u32) -> u32 {
    with_engine(|e| match e.lines.reserve(points) {
        Ok(()) => 0,
        Err(_) => core_failure(CoreError::OutOfMemory {
            bytes: points.saturating_mul(28),
        }),
    })
}

/// The address of a debug line array.
#[wasm_bindgen(js_name = debugLineArrays)]
pub fn debug_line_arrays(field: u32) -> u32 {
    value_with_engine(|e| {
        Ok(match field {
            debug_line_field::POSITIONS => address(e.lines.positions()),
            _ => address(e.lines.colors()),
        })
    })
}

// Fails when the arrays have room for fewer points.
/// Draws debug line points in the next frame.
#[wasm_bindgen(js_name = drawDebugLines)]
pub fn draw_debug_lines(points: u32) -> u32 {
    with_engine(|e| {
        if e.lines.set_points(points) {
            0
        } else {
            core_failure(CoreError::OutOfRange {
                value: points,
                limit: e.lines.capacity(),
            })
        }
    })
}

// --- Capsule shadows ---
//
// TypeScript writes each capsule as seven 64-bit floats into the array whose address
// `capsuleRecords` gives, after `reserveCapsules` makes room for them, and `setCapsules` sets how
// many of them draw, until the sketch replaces or clears them. Making room keeps the capsules
// written since the last call, but can move the array, so TypeScript then reads its address again.

/// Makes room for capsule shadow capsules.
#[wasm_bindgen(js_name = reserveCapsules)]
pub fn reserve_capsules(capsules: u32) -> u32 {
    with_engine(|e| match e.capsules.reserve(capsules) {
        Ok(()) => 0,
        Err(_) => core_failure(CoreError::OutOfMemory {
            bytes: capsules.saturating_mul((capsule::FLOATS * 8) as u32),
        }),
    })
}

/// The address of the capsules' array, seven 64-bit floats each.
#[wasm_bindgen(js_name = capsuleRecords)]
pub fn capsule_records() -> u32 {
    value_with_engine(|e| Ok(address(e.capsules.records())))
}

/// Sets how many capsules the scene gives.
#[wasm_bindgen(js_name = setCapsules)]
pub fn set_capsules(capsules: u32) -> u32 {
    with_engine(|e| {
        if e.capsules.set_count(capsules) {
            0
        } else {
            core_failure(CoreError::OutOfRange {
                value: capsules,
                limit: e.capsules.capacity(),
            })
        }
    })
}

/// Sets capsule shadows' strength from the next frame on. The TypeScript API checks the value.
#[wasm_bindgen(js_name = setCapsuleStrength)]
pub fn set_capsule_strength() -> u32 {
    with_engine(|e| {
        let [strength] = e.call_values();
        e.renderer.settings_mut().set_capsule_strength(strength);
        0
    })
}

// --- Instance batches ---

/// Creates an instance batch of one mesh and one material, and returns its id. With `row_values`,
/// each row has a colour and four values of its own, which shaders read.
#[wasm_bindgen(js_name = createBatch)]
pub fn create_batch(
    capacity: u32,
    dynamic: bool,
    row_values: bool,
    mesh: u32,
    material: u32,
) -> u32 {
    value_with_engine(|e| {
        let margin = displacement_margin(e, material);
        add_batch(
            e,
            capacity,
            mesh,
            material,
            InstanceBatch::row_bytes(row_values),
            |batches, center, radius| {
                let id = batches.create(
                    capacity,
                    dynamic,
                    row_values,
                    mesh,
                    material,
                    radius + margin,
                )?;
                batches.get_mut(id)?.set_local_center(center);
                Ok(id)
            },
        )
    })
}

/// Creates one part of a model as an instance batch, and returns its id: a mesh and a material,
/// placed in the space of each row by `part`, 12 numbers of a 3 × 4 matrix by rows. With a
/// `source` batch other than 0, the part reads that batch's rows, and takes its capacity, its
/// dynamic flag and whether its rows have row values; without one, it owns `capacity` rows.
#[wasm_bindgen(js_name = createBatchPart)]
#[allow(clippy::too_many_arguments)]
pub fn create_batch_part(
    source: u32,
    capacity: u32,
    dynamic: bool,
    row_values: bool,
    mesh: u32,
    material: u32,
    part: &[f32],
) -> u32 {
    value_with_engine(|e| {
        let source = (source != 0).then(|| Handle::from_raw(source));
        let capacity = match source {
            Some(id) => e.batches.get(id).map_err(core_failure)?.capacity(),
            None => capacity,
        };
        let mut matrix = null3d_core::math::IDENTITY;
        let n = part.len().min(matrix.len());
        matrix[..n].copy_from_slice(&part[..n]);
        let margin = displacement_margin(e, material);
        add_batch(
            e,
            capacity,
            mesh,
            material,
            InstanceBatch::row_bytes(row_values),
            |batches, center, radius| {
                let id = batches.create_part(
                    source,
                    capacity,
                    dynamic,
                    row_values,
                    mesh,
                    material,
                    radius + margin,
                    matrix,
                )?;
                batches.get_mut(id)?.set_local_center(center);
                Ok(id)
            },
        )
    })
}

/// Creates a sprite batch: `capacity` sprites drawn with `mesh`, a quad around their anchor, and
/// `material`, a sprite material. Frames come from an atlas of `columns` by `rows`, and with
/// `screen_size` the sizes are in CSS pixels of the screen rather than in world units. `points`
/// marks a batch of points, which a raycast's point threshold reaches. Returns its id.
#[wasm_bindgen(js_name = createSpriteBatch)]
#[allow(clippy::too_many_arguments)]
pub fn create_sprite_batch(
    capacity: u32,
    dynamic: bool,
    mesh: u32,
    material: u32,
    columns: u32,
    rows: u32,
    screen_size: bool,
    points: bool,
) -> u32 {
    let look = SpriteLook::new(columns, rows, screen_size);
    let look = if points { look.as_points() } else { look };
    value_with_engine(|e| {
        add_batch(
            e,
            capacity,
            mesh,
            material,
            InstanceBatch::sprite_row_bytes(),
            |batches, _, radius| {
                batches.create_sprites(capacity, dynamic, mesh, material, radius, look)
            },
        )
    })
}

/// Creates a line batch: `points` points joined as `mode` says (a `LineMode` code), each segment
/// drawn with `mesh`, the segment mesh, and `material`, a line material. The segments are `width`
/// CSS pixels wide, or `width` world units with `world_units`, and dashed with `dashed`. Returns
/// its id.
#[wasm_bindgen(js_name = createLineBatch)]
#[allow(clippy::too_many_arguments)]
pub fn create_line_batch(
    points: u32,
    dynamic: bool,
    mesh: u32,
    material: u32,
    mode: u32,
    width: f32,
    world_units: bool,
    dashed: bool,
) -> u32 {
    value_with_engine(|e| {
        let mode = LineMode::from_code(mode).ok_or_else(|| {
            core_failure(CoreError::OutOfRange {
                value: mode,
                limit: LineMode::Loop as u32,
            })
        })?;
        let look = LineLook::new(mode, width, world_units, dashed);
        add_batch(
            e,
            mode.rows(points),
            mesh,
            material,
            InstanceBatch::line_point_bytes(),
            |batches, _, radius| {
                batches.create_lines(points, dynamic, mesh, material, radius, look)
            },
        )
    })
}

/// Sets the width of a line batch's segments to the first call value: CSS pixels, or world units
/// for a batch made with world units. Every segment updates and uploads again.
#[wasm_bindgen(js_name = setLineWidth)]
pub fn set_line_width(batch: u32) -> u32 {
    with_engine(|e| {
        let [width] = e.call_values();
        match e.batches.get_mut(Handle::from_raw(batch)) {
            Ok(batch) => {
                batch.set_line_width(width);
                0
            }
            Err(error) => core_failure(error),
        }
    })
}

/// How far a material, by engine id, grows the bounds of a batch made with it now: its
/// displacement margin.
fn displacement_margin(e: &Engine, material: u32) -> f32 {
    e.renderer
        .settings()
        .materials()
        .bounds_margin(material.wrapping_sub(1))
}

/// Adds a batch of `capacity` rows of `mesh`, each `row_bytes` bytes of engine memory, made by
/// `make` with the mesh's bounding center and radius, once the renderer has room for its rows, and
/// returns its id. A batch of copies of the mesh takes its sphere at that center; sprite and line
/// batches pack their rows around the origin.
fn add_batch(
    e: &mut Engine,
    capacity: u32,
    mesh: u32,
    material: u32,
    row_bytes: u64,
    make: impl FnOnce(&mut BatchTable, [f32; 3], f32) -> Result<Handle, CoreError>,
) -> Result<u32, u32> {
    let Some(slot) = mesh
        .checked_sub(1)
        .and_then(|id| e.renderer.settings().meshes().mesh(id))
    else {
        return Err(render_failure(render_detail::UNKNOWN_MESH, mesh));
    };
    let (center, radius) = (slot.center, slot.radius);
    // Refused here, at the call that makes the scene too large to draw, before the core
    // allocates the batch's rows.
    let sources = e
        .batches
        .iter()
        .fold(e.scene.capacity() + 1, |sum, (_, batch)| {
            sum.saturating_add(batch.capacity())
        })
        .saturating_add(capacity);
    let limit = e.renderer.max_sources();
    if sources > limit {
        return Err(record_failure(RecordError::TooManySources { limit }));
    }
    // The renderer checks for its own room first, so a batch that memory clearly cannot hold is
    // refused here. The check keeps no memory, so a later frame can still stop with E1109.
    let rows = AddedRows {
        rows: capacity,
        mesh,
        bytes: u64::from(capacity) * row_bytes,
    };
    e.renderer.reserve_sources(sources, &rows).map_err(|_| {
        core_failure(CoreError::OutOfMemory {
            bytes: capacity.saturating_mul(BYTES_PER_SOURCE),
        })
    })?;
    // The batch uses its material from now until its destroy.
    let settings = e.renderer.settings_mut();
    settings
        .add_material_user(material)
        .map_err(material_failure)?;
    let id = match make(&mut e.batches, center, radius) {
        Ok(id) => id,
        Err(error) => {
            e.renderer
                .settings_mut()
                .remove_material_user(material)
                .expect("the material gained the user above");
            return Err(core_failure(error));
        }
    };
    e.renderer.note_added(id, &rows);
    e.structure_changed = true;
    Ok(id.raw())
}

#[wasm_bindgen(js_name = destroyBatch)]
pub fn destroy_batch(batch: u32, frame: u32) -> u32 {
    with_engine(|e| {
        let id = Handle::from_raw(batch);
        let material = e.batches.get(id).map(|batch| batch.material());
        match e.batches.destroy(id, frame, e.scene.cell_table_mut()) {
            Ok(()) => {
                if let Ok(material) = material {
                    e.renderer
                        .settings_mut()
                        .remove_material_user(material)
                        .expect("a batch holds its material");
                }
                e.renderer.note_removed(id);
                e.structure_changed = true;
                0
            }
            Err(error) => core_failure(error),
        }
    })
}

/// The address of one of a batch's row arrays (see `constants::batch_field`): positions (3 floats
/// a row), rotations (4), scales (3), colors (4) or values (4), the last two 0 for a batch without
/// row values. A sprite
/// batch has positions, sizes (2 floats a row), rotations in radians (1), colors (4) and frames
/// (one 32-bit integer a row), and 0 for scales. A line batch has positions (3 floats a point) and
/// colors (3 floats a point), and 0 for the others. Every batch also has the words of its dirty
/// rows' bitset, which TypeScript views as 32-bit words.
#[wasm_bindgen(js_name = batchArrays)]
pub fn batch_arrays(batch: u32, field: u32) -> u32 {
    value_with_engine(|e| {
        let batch = e
            .batches
            .get(Handle::from_raw(batch))
            .map_err(core_failure)?;
        if field == batch_field::DIRTY_WORDS {
            return Ok(address(batch.dirty().words()));
        }
        if batch.sprite_look().is_some() {
            let (sizes, rotations, colors, frames) = batch.sprite_rows();
            return Ok(match field {
                batch_field::POSITIONS => address(batch.positions()),
                batch_field::ROTATIONS => address(rotations),
                batch_field::SIZES => address(sizes),
                batch_field::COLORS => address(colors),
                batch_field::FRAMES => address(frames),
                _ => 0,
            });
        }
        if batch.line_look().is_some() {
            let (points, colors) = batch.line_points();
            return Ok(match field {
                batch_field::POSITIONS => address(points),
                batch_field::COLORS => address(colors),
                _ => 0,
            });
        }
        Ok(match field {
            batch_field::POSITIONS => address(batch.positions()),
            batch_field::ROTATIONS => address(batch.rotations()),
            batch_field::SCALES => address(batch.scales()),
            batch_field::COLORS if batch.has_row_values() => address(batch.colors()),
            batch_field::VALUES if batch.has_row_values() => address(batch.values()),
            batch_field::RANGES => address(batch.row_ranges()),
            _ => 0,
        })
    })
}

/// Keeps every row of a batch whatever a view's frustum says, or culls its rows again.
#[wasm_bindgen(js_name = setBatchUnculled)]
pub fn set_batch_unculled(batch: u32, unculled: bool) -> u32 {
    with_engine(|e| match e.batches.get_mut(Handle::from_raw(batch)) {
        Ok(batch) => {
            batch.set_unculled(unculled);
            0
        }
        Err(error) => core_failure(error),
    })
}

/// Draws only the first `count` rows, or for a line batch, the segments of its first `count`
/// points.
#[wasm_bindgen(js_name = setBatchActiveCount)]
pub fn set_batch_active_count(batch: u32, count: u32) -> u32 {
    with_engine(|e| match e.batches.get_mut(Handle::from_raw(batch)) {
        // A new active count changes which rows draw, not the scene's structure: the renderer
        // updates those rows' draw membership without rebuilding its tables.
        Ok(batch) => match batch.set_active_points(count) {
            Ok(()) => 0,
            Err(error) => core_failure(error),
        },
        Err(error) => core_failure(error),
    })
}

/// Sets the layer mask of every row of a batch. Like a new active count, a new mask needs no
/// rebuild of the renderer's tables.
/// Sets the distances between which every row of a batch draws, from the call values: the start
/// distance, which is 0 for none, and the end distance, which is infinite for none. A row with an
/// entry of its own in the batch's row ranges keeps it. The renderer's tables depend on the range,
/// so a change rebuilds them.
#[wasm_bindgen(js_name = setBatchDrawRange)]
pub fn set_batch_draw_range(batch: u32) -> u32 {
    with_engine(|e| {
        let [start, end, ..] = e.call_values;
        match e.batches.get_mut(Handle::from_raw(batch)) {
            Ok(batch) => {
                batch.set_draw_range(start as f32, end as f32);
                e.structure_changed = true;
                0
            }
            Err(error) => core_failure(error),
        }
    })
}

/// Makes the rows' own distance ranges of a batch, two floats a row, if they do not exist, and
/// returns their address. The first call fills every row with the batch's range. Fails with the
/// core's error when memory cannot grow.
#[wasm_bindgen(js_name = reserveBatchRanges)]
pub fn reserve_batch_ranges(batch: u32) -> u32 {
    value_with_engine(|e| match e.batches.get_mut(Handle::from_raw(batch)) {
        Ok(batch) => match batch.try_row_ranges_mut() {
            Ok(ranges) => {
                e.structure_changed = true;
                Ok(address(ranges))
            }
            Err(_) => Err(core_failure(CoreError::OutOfMemory {
                bytes: batch.capacity().saturating_mul(8),
            })),
        },
        Err(error) => Err(core_failure(error)),
    })
}

/// Sets the layers of a batch, as a 32-bit mask. A batch that joins or leaves an overlay moves
/// between the draw tables, which are then built again.
#[wasm_bindgen(js_name = setBatchLayers)]
pub fn set_batch_layers(batch: u32, mask: u32) -> u32 {
    with_engine(|e| {
        let overlays = e.batches.overlay_layers();
        match e.batches.get_mut(Handle::from_raw(batch)) {
            Ok(batch) => {
                let joined = (batch.layers() & overlays != 0) != (mask & overlays != 0);
                batch.set_layers(mask);
                e.structure_changed |= joined;
                0
            }
            Err(error) => core_failure(error),
        }
    })
}

/// Sets the render order of every row of a batch, the first call value: where the rows sort among
/// the blended objects, or among the objects of an overlay. Rows of a lower order draw first.
#[wasm_bindgen(js_name = setBatchRenderOrder)]
pub fn set_batch_render_order(batch: u32) -> u32 {
    with_engine(|e| {
        let [order] = e.call_values();
        match e.batches.get_mut(Handle::from_raw(batch)) {
            Ok(batch) => {
                batch.set_render_order(order);
                0
            }
            Err(error) => core_failure(error),
        }
    })
}

/// Gives every row of a batch a bounding sphere of the first call value's meters around its own
/// origin, in place of the mesh's own radius. A vertex shader that carries rows away from their
/// origins, such as traffic along a lane, needs this, or culling drops rows that are still on the
/// screen. The rows of a batch share their bucket's sphere center, the mesh's, so the sphere grows
/// around that center until it holds the one around the origin. Every row is marked for update, so
/// the next frame writes its new sphere, and the renderer's tables are built again, so the GPU
/// culling reads the new radius too.
#[wasm_bindgen(js_name = setBatchBounds)]
pub fn set_batch_bounds(batch: u32) -> u32 {
    with_engine(|e| {
        let [radius] = e.call_values();
        match e.batches.get_mut(Handle::from_raw(batch)) {
            Ok(batch) => {
                let [x, y, z] = batch.local_center();
                let offset = (x * x + y * y + z * z).sqrt();
                batch.set_local_radius(radius + offset);
                e.structure_changed = true;
                0
            }
            Err(error) => core_failure(error),
        }
    })
}

/// Sets whether every row of a batch casts shadows, receives them and may hide others in GPU
/// occlusion culling, from the cast, receive and opt-out bits of an object's flags. Sprite and line
/// batches take none. The renderer's tables depend on the bits, so a change rebuilds them, as an
/// object's new flags do.
#[wasm_bindgen(js_name = setBatchShadows)]
pub fn set_batch_shadows(batch: u32, bits: u32) -> u32 {
    with_engine(|e| match e.batches.get_mut(Handle::from_raw(batch)) {
        Ok(batch) => {
            if batch.row_flags() != bits & null3d_core::instances::ROW_FLAGS {
                batch.set_shadows(bits);
                e.structure_changed = true;
            }
            0
        }
        Err(error) => core_failure(error),
    })
}

/// Places a batch's origin, which its rows' positions are relative to, at the first three call
/// values in 64-bit floats, and marks every row for update.
#[wasm_bindgen(js_name = setBatchOrigin)]
pub fn set_batch_origin(batch: u32) -> u32 {
    with_engine(|e| {
        let [x, y, z, ..] = e.call_values;
        match e.batches.get_mut(Handle::from_raw(batch)) {
            Ok(batch) => {
                batch.set_origin([x, y, z]);
                0
            }
            Err(error) => core_failure(error),
        }
    })
}

/// Marks rows of a static batch for update and upload, or for a line batch, points whose segments
/// update.
#[wasm_bindgen(js_name = markBatchDirty)]
pub fn mark_batch_dirty(batch: u32, start: u32, count: u32) -> u32 {
    with_engine(|e| {
        match e
            .batches
            .get_mut(Handle::from_raw(batch))
            .and_then(|b| b.mark_points_dirty(start, count))
        {
            Ok(()) => 0,
            Err(error) => core_failure(error),
        }
    })
}

/// Makes room for `slots` chunk places in `cloud`'s run of the splats add-on's table. A pack
/// never grows the table between frames.
#[wasm_bindgen(js_name = splatChunksReserve)]
pub fn splat_chunks_reserve(cloud: u32, slots: u32) -> u32 {
    with_engine(|e| match e.chunk_rows.reserve(cloud, slots) {
        Ok(()) => 0,
        Err(error) => core_failure(error),
    })
}

/// Stores `count` rows at `slot` of `cloud`, replacing what the slot held. The add-on then writes
/// the arrays at the addresses that `splatChunkField` gives.
#[wasm_bindgen(js_name = splatChunkPrepare)]
pub fn splat_chunk_prepare(cloud: u32, slot: u32, count: u32) -> u32 {
    with_engine(|e| match e.chunk_rows.prepare(cloud, slot, count) {
        Ok(()) => 0,
        Err(error) => core_failure(error),
    })
}

/// The address of one of a chunk's arrays: positions (0), rotations (1), scales (2) or colors (3).
/// 0 for a cloud, slot or field that holds none.
#[wasm_bindgen(js_name = splatChunkField)]
pub fn splat_chunk_field(cloud: u32, slot: u32, field: u32) -> u32 {
    value_with_engine(|e| Ok(e.chunk_rows.field(cloud, slot, field) as u32))
}

/// Forgets a chunk, so its slot draws nothing.
#[wasm_bindgen(js_name = splatChunkDestroy)]
pub fn splat_chunk_destroy(cloud: u32, slot: u32) -> u32 {
    with_engine(|e| {
        e.chunk_rows.destroy(cloud, slot);
        0
    })
}

/// Forgets every chunk of a cloud, which a page frees with the cloud.
#[wasm_bindgen(js_name = splatChunksDrop)]
pub fn splat_chunks_drop(cloud: u32) -> u32 {
    with_engine(|e| {
        e.chunk_rows.drop_cloud(cloud);
        0
    })
}

/// Makes room for `slots` chosen counts in the pack's plan, which TypeScript then writes, and
/// returns their address. The plan only grows, so a writer with fewer slots keeps a view of its
/// own prefix; a writer that outgrows it moves the plan, and every writer reads the address again.
#[wasm_bindgen(js_name = splatPackPlan)]
pub fn splat_pack_plan(slots: u32) -> u32 {
    value_with_engine(|e| {
        let slots = slots as usize;
        if e.splat_counts.len() < slots {
            e.splat_counts
                .try_reserve(slots - e.splat_counts.len())
                .map_err(|_| {
                    core_failure(CoreError::OutOfMemory {
                        bytes: u32::try_from(slots.saturating_mul(4)).unwrap_or(u32::MAX),
                    })
                })?;
            e.splat_counts.resize(slots, 0.0);
        }
        Ok(address(e.splat_counts.as_slice()))
    })
}

/// Packs the chosen prefix of every chunk of `cloud` into the batch's rows, in slot order, and
/// sets the batch's active count. Returns 0, or the core's error; `splatPackedCount` gives the
/// batch's active count after the pack, which on a refused pack is the count that it kept.
#[wasm_bindgen(js_name = splatPack)]
pub fn splat_pack(batch: u32, cloud: u32, slots: u32) -> u32 {
    with_engine(|e| {
        let slots = (slots as usize).min(e.splat_counts.len());
        let packed = match e.batches.get_mut(Handle::from_raw(batch)) {
            Ok(batch) => e.chunk_rows.pack(cloud, batch, &e.splat_counts[..slots]),
            Err(error) => return core_failure(error),
        };
        match packed {
            Ok(count) => {
                e.splat_packed = count;
                0
            }
            Err(error) => core_failure(error),
        }
    })
}

/// The batch's active count after the last pack: the rows that it wrote, or the count that the
/// batch kept when it owns no transform rows.
#[wasm_bindgen(js_name = splatPackedCount)]
pub fn splat_packed_count() -> u32 {
    value_with_engine(|e| Ok(e.splat_packed))
}

/// The address of the memory epoch, which grows by one each time WebAssembly memory grows, so
/// TypeScript knows to rebuild its views.
#[wasm_bindgen(js_name = memoryEpoch)]
pub fn memory_epoch() -> u32 {
    value_with_engine(|e| Ok(e.batches.memory_epoch_word().as_ptr() as usize as u32))
}

// --- Meshes and materials ---

fn add_mesh(e: &mut Engine, geometry: &Geometry) -> Result<u32, u32> {
    let id = e
        .renderer
        .settings_mut()
        .meshes_mut()
        .add(geometry)
        .map_err(|error| match error {
            MeshError::OutOfMemory { bytes } => out_of_memory(bytes),
            _ => render_failure(render_detail::BAD_MESH, 0),
        })?;
    Ok(id + 1)
}

/// A mesh from a geometry generator: `shape` is a `Shape` code, and the numbers after it are the
/// arguments of the three.js class's constructor, in their order. Returns the mesh id.
#[wasm_bindgen(js_name = createShapeMesh)]
#[allow(clippy::too_many_arguments)]
pub fn create_shape_mesh(
    shape: u32,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
    g: f64,
    h: f64,
) -> u32 {
    value_with_engine(|engine| {
        let kind = Shape::from_code(shape)
            .ok_or_else(|| core_failure(CoreError::UnknownCommand { op: shape }))?;
        let geometry =
            generate(kind, [a, b, c, d, e, f, g, h]).map_err(|OutOfMemory { bytes }| {
                core_failure(CoreError::OutOfMemory {
                    bytes: u32::try_from(bytes).unwrap_or(u32::MAX),
                })
            })?;
        add_mesh(engine, &geometry)
    })
}

/// Makes room for `words` 32-bit staging words, which TypeScript then writes, and returns their
/// address.
fn reserve_staging(e: &mut Engine, words: u32) -> Result<u32, u32> {
    e.staging.clear();
    e.staging
        .try_reserve_exact(words.max(1) as usize)
        .map_err(|_| {
            core_failure(CoreError::OutOfMemory {
                bytes: words.saturating_mul(4),
            })
        })?;
    e.staging.resize(words as usize, 0);
    Ok(address(e.staging.as_slice()))
}

/// Makes room for `words` 32-bit words of a mesh's arrays, which TypeScript then writes, and
/// returns their address. `createMeshFromArrays` reads them, and frees them.
#[wasm_bindgen(js_name = meshArrays)]
pub fn mesh_arrays(words: u32) -> u32 {
    value_with_engine(|e| reserve_staging(e, words))
}

/// A mesh from the arrays in the staging words, as `layout` (`constants::mesh_arrays` bits)
/// describes them, for `vertices` vertices and `indices` indices. `types` gives each array's type
/// in its attribute's type field of a vertex format. Normals and tangents that `layout` asks for
/// are computed on the job workers. With `targets` morph targets, the arrays that `morph`
/// (`constants::morph_arrays` bits) names follow the indices. Returns the mesh id.
#[wasm_bindgen(js_name = createMeshFromArrays)]
pub fn create_mesh_from_arrays(
    vertices: u32,
    indices: u32,
    layout: u32,
    types: u32,
    targets: u32,
    morph: u32,
) -> u32 {
    value_with_engine(|e| {
        let jobs = JOBS.get().ok_or_else(|| fail(codes::NOT_READY, [0, 0]))?;
        let staging = std::mem::take(&mut e.staging);
        let bits = [
            morph_arrays::POSITIONS,
            morph_arrays::NORMALS,
            morph_arrays::TANGENTS,
            morph_arrays::COLORS,
        ];
        let per_vertex = (targets as usize).saturating_mul(vertices as usize);
        let words_of = |k: usize| per_vertex.saturating_mul(ARRAY_VALUES[k]);
        let morph_words = (0..bits.len())
            .filter(|&k| morph & bits[k] != 0)
            .fold(0usize, |sum, k| sum.saturating_add(words_of(k)));
        let base = staging.len().checked_sub(morph_words);
        let short = || arrays_failure(ArraysError::Length(ArrayName::Positions));
        let geometry = {
            let words = &staging[..base.ok_or_else(short)?];
            let arrays = staged_arrays(words, vertices as usize, indices as usize, layout, types)
                .ok_or_else(short)?;
            let mut geometry = from_arrays(&arrays, jobs).map_err(arrays_failure)?;
            if layout & mesh_arrays::CARDS != 0 {
                if arrays.targets.is_none() {
                    return Err(arrays_failure(ArraysError::Missing(ArrayName::Targets)));
                }
                geometry.format |= vertex::CARDS;
            }
            geometry
        };
        let mut at = base.unwrap_or(0);
        let mut array = |k: usize| {
            (morph & bits[k] != 0).then(|| {
                let words = &staging[at..at + words_of(k)];
                at += words.len();
                // SAFETY: the words are initialized and aligned, and every bit pattern is a float.
                unsafe { std::slice::from_raw_parts(words.as_ptr().cast::<f32>(), words.len()) }
            })
        };
        let targets = MorphTargets {
            targets,
            positions: array(0),
            normals: array(1),
            tangents: array(2),
            colors: array(3),
        };
        let added = if morph == 0 {
            add_mesh(e, &geometry)
        } else {
            let meshes = e.renderer.settings_mut().meshes_mut();
            meshes
                .add_morphed(&geometry, &targets)
                .map(|id| id + 1)
                .map_err(mesh_failure)
        };
        drop(staging);
        added
    })
}

/// A mesh that draws the vertices of the live mesh `base` with the `indices` triangles that
/// TypeScript wrote into the staging words, which the call frees. A level of a mesh with levels
/// that the file stores as the base's own vertices with other indices costs the GPU indices
/// alone. Returns the mesh id.
#[wasm_bindgen(js_name = createLevelMesh)]
pub fn create_level_mesh(base: u32, indices: u32) -> u32 {
    value_with_engine(|e| {
        restore_mesh(e, base);
        let staging = std::mem::take(&mut e.staging);
        let words = indices as usize;
        if staging.len() < words {
            return Err(fail(codes::BAD_ARRAYS, [0, 0]));
        }
        // The caller names the base by the id that it was given, one more than the storage's.
        let Some(base) = base.checked_sub(1) else {
            return Err(fail(codes::BAD_ARRAYS, [arrays_problem::LEVEL_BASE, 0]));
        };
        // SAFETY: the words are initialized and aligned, and every bit pattern is an index.
        let list = unsafe { std::slice::from_raw_parts(staging.as_ptr(), words) };
        let added = e
            .renderer
            .settings_mut()
            .meshes_mut()
            .add_level(base, list)
            .map(|id| id + 1)
            .map_err(mesh_failure);
        drop(staging);
        added
    })
}

/// A level of the live mesh `base`, which is split into parts, that draws the base's own vertices
/// from triangles in the staging words, which the call frees: each triangle from a part that holds
/// its three vertices, and the few that span the parts' seams from a copy of their vertices
/// (`MeshStorage::add_split_level`). The words hold the level's `count` pieces and `groups`
/// groups, as `setMeshPieces` lays them out, then its `indices` indices, which name the base's own
/// vertices. A level with pieces keeps its triangles' order, which must come part by part; one
/// whose triangles do not draws them part by part, without pieces. Returns the mesh id.
#[wasm_bindgen(js_name = createSplitLevel)]
pub fn create_split_level(base: u32, count: u32, groups: u32, indices: u32) -> u32 {
    use null3d_render::pieces::{MAX_PIECES, PIECE_WORDS};
    value_with_engine(|e| {
        restore_mesh(e, base);
        let staging = std::mem::take(&mut e.staging);
        let count = count as usize;
        let first = (count + groups as usize) * PIECE_WORDS;
        if count > MAX_PIECES || staging.len() < first + indices as usize {
            return Err(fail(codes::BAD_ARRAYS, [0, 0]));
        }
        let list = &staging[first..first + indices as usize];
        let meshes = e.renderer.settings_mut().meshes_mut();
        let base = base.checked_sub(1).unwrap_or(u32::MAX);
        let in_order = (count > 0)
            .then(|| meshes.add_split_level(base, list, true).ok())
            .flatten();
        let added = match in_order {
            Some(id) => {
                let pieces = staged_pieces(&staging, count);
                let groups = staged_groups(&staging, count, groups as usize);
                // Pieces that do not fit the level leave it drawing whole.
                let _ = meshes.set_pieces(id, &pieces[..count], &groups);
                Ok(id)
            }
            None => meshes.add_split_level(base, list, false),
        }
        .map(|id| id + 1)
        .map_err(mesh_failure);
        drop(staging);
        added
    })
}

/// Writes part `part` of the live mesh `mesh`'s vertices and triangles, as the level planner reads
/// them, into the staging words, and returns their address: the mesh's part count, vertex count,
/// index count and format, the part's vertex and index counts, the mesh vertex that each of its
/// vertices holds, each attribute's floats and the part's triangles, as
/// `MeshStorage::planning_part` lays them out. The caller copies them before its next call that
/// uses the staging words.
#[wasm_bindgen(js_name = meshPlanningPart)]
pub fn mesh_planning_part(mesh: u32, part: u32) -> u32 {
    value_with_engine(|e| {
        restore_mesh(e, mesh);
        e.staging.clear();
        let meshes = e.renderer.settings().meshes();
        meshes
            .planning_part(
                mesh.checked_sub(1).unwrap_or(u32::MAX),
                part,
                &mut e.staging,
            )
            .map_err(mesh_failure)?;
        Ok(address(e.staging.as_slice()))
    })
}

/// Gives the live mesh `mesh` the `indices` triangles that TypeScript wrote into the staging words,
/// which the call frees, in place of the triangles it drew. A staged level that arrives after its
/// base replaces the base's triangles this way, so the objects that draw the base draw the finer
/// geometry at once. The indices name the mesh's own vertices. Fails with the problem for a mesh
/// that cannot take them: one that is split into parts, morphed, a level of its own, or drawn as
/// lines. Returns 0 when the mesh takes the list.
#[wasm_bindgen(js_name = replaceMeshIndices)]
pub fn replace_mesh_indices(mesh: u32, indices: u32) -> u32 {
    value_with_engine(|e| {
        restore_mesh(e, mesh);
        let staging = std::mem::take(&mut e.staging);
        let words = indices as usize;
        if staging.len() < words {
            return Err(fail(codes::BAD_ARRAYS, [0, 0]));
        }
        // SAFETY: the words are initialized and aligned, and every bit pattern is an index.
        let list = unsafe { std::slice::from_raw_parts(staging.as_ptr(), words) };
        let replaced = e
            .renderer
            .settings_mut()
            .meshes_mut()
            .replace_indices(mesh.checked_sub(1).unwrap_or(u32::MAX), list);
        drop(staging);
        match replaced {
            Ok(()) => {
                // The mesh's raycast tree held the old triangles.
                e.queries.mesh_changed(mesh);
                e.structure_changed = true;
                Ok(0)
            }
            Err(error) => Ok(mesh_failure(error)),
        }
    })
}

/// Gives the live mesh `mesh` the `count` pieces of its triangle list that TypeScript wrote into
/// the staging words, which the call frees: each piece's triangles, then its bounding sphere and
/// its cone of facings as the bits of 32-bit floats (`null3d_render::pieces::PIECE_WORDS` words a
/// piece. The pieces follow the list's order, and the copies that draw the mesh cull each one from
/// the next frame on. `groups` groups of the pieces follow them in the same layout, in the list's
/// order, and the groups of each piece hold its triangles and no other; groups that do not split
/// the pieces leave the pieces without groups. A mesh made in code takes them the same way as a
/// file's, at any time after it is made. Returns 1 when the mesh takes them, and 0 when they do
/// not fit its list, which then draws whole as before.
#[wasm_bindgen(js_name = setMeshPieces)]
pub fn set_mesh_pieces(mesh: u32, count: u32, groups: u32) -> u32 {
    give_pieces(mesh, count, groups, 0)
}

/// Gives the live mesh `mesh` `count` pieces and their `groups` groups over a triangle list of
/// their own, which TypeScript wrote into the staging words after them (as `setMeshPieces` lays
/// them out): `indices`
/// indices that hold the mesh's triangles in piece order. The list shares the mesh's vertices, and
/// the mesh keeps its own list, so a mesh made in code keeps the triangle order that raycasts and
/// vertex updates read. A mesh split into parts takes a list whose triangles come part by part,
/// as `createSplitLevel` draws them. A list that the mesh held before goes, with its pieces, as a
/// destroyed mesh goes. Returns 1 when the mesh takes them, and 0 otherwise.
#[wasm_bindgen(js_name = setMeshPieceList)]
pub fn set_mesh_piece_list(mesh: u32, count: u32, groups: u32, indices: u32) -> u32 {
    give_pieces(mesh, count, groups, indices)
}

/// The pieces of `setMeshPieces`, over a list of `indices` indices of their own when it is not 0.
fn give_pieces(mesh: u32, count: u32, groups: u32, indices: u32) -> u32 {
    use null3d_render::pieces::{MAX_PIECES, PIECE_WORDS};
    value_with_engine(|e| {
        restore_mesh(e, mesh);
        let staging = std::mem::take(&mut e.staging);
        let count = count as usize;
        let words = (count + groups as usize) * PIECE_WORDS;
        if count > MAX_PIECES || staging.len() < words + indices as usize {
            return Ok(0);
        }
        let pieces = staged_pieces(&staging, count);
        let groups = staged_groups(&staging, count, groups as usize);
        let id = mesh.checked_sub(1).unwrap_or(u32::MAX);
        if indices != 0 {
            let old = e.renderer.settings_mut().meshes_mut().take_piece_list(id);
            if let Some(old) = old {
                e.removed_meshes.push(old + 1);
                e.renderer.remove_meshes(&[old]);
                e.structure_changed = true;
            }
        }
        let meshes = e.renderer.settings_mut().meshes_mut();
        let taken = if indices == 0 {
            meshes.set_pieces(id, &pieces[..count], &groups)
        } else {
            let list = &staging[words..words + indices as usize];
            meshes.set_piece_list(id, list, &pieces[..count], &groups)
        }
        .is_ok();
        drop(staging);
        if taken {
            // The buckets that draw the mesh draw its pieces from the next rebuild on.
            e.structure_changed = true;
        }
        Ok(u32::from(taken))
    })
}

/// The first `count` pieces in the staging words `staging`, as `setMeshPieces` lays them out.
fn staged_pieces(
    staging: &[u32],
    count: usize,
) -> [null3d_render::pieces::Piece; null3d_render::pieces::MAX_PIECES] {
    use null3d_render::pieces::{PIECE_WORDS, Piece};
    let mut pieces = [Piece::default(); null3d_render::pieces::MAX_PIECES];
    let words = staging[..count * PIECE_WORDS].as_chunks::<PIECE_WORDS>().0;
    for (piece, words) in pieces.iter_mut().zip(words) {
        *piece = Piece::from_words(words);
    }
    pieces
}

/// The `groups` groups that follow `count` pieces in the staging words `staging`, in the pieces'
/// layout. The caller checked that the words hold them.
fn staged_groups(
    staging: &[u32],
    count: usize,
    groups: usize,
) -> Vec<null3d_render::pieces::Piece> {
    use null3d_render::pieces::{PIECE_WORDS, Piece};
    let first = count * PIECE_WORDS;
    staging[first..first + groups * PIECE_WORDS]
        .as_chunks::<PIECE_WORDS>()
        .0
        .iter()
        .map(Piece::from_words)
        .collect()
}

/// The failure of a mesh that the storage refused.
fn mesh_failure(error: MeshError) -> u32 {
    let arrays = |problem: u32, value: u32| fail(codes::BAD_ARRAYS, [problem, value]);
    match error {
        MeshError::Morph(MorphError::TooLarge) => {
            arrays(arrays_problem::MORPH_TOO_LARGE, MAX_DELTA_TEXELS)
        }
        MeshError::Morph(MorphError::Length) => arrays(arrays_problem::MORPH_LENGTH, 0),
        MeshError::Morph(MorphError::NotFinite { array, at }) => {
            arrays(arrays_problem::MORPH_NOT_FINITE, at | array << 28)
        }
        MeshError::SharedUnavailable | MeshError::PageFull => arrays(arrays_problem::LEVEL_BASE, 0),
        MeshError::OutOfMemory { bytes } => out_of_memory(bytes),
        _ => render_failure(render_detail::BAD_MESH, 0),
    }
}

// --- Morph weights ---
//
// Each morphed object owns a block of the morph weight table, which TypeScript writes in place at
// the address that `morphWeightsAddress` gives. The table never moves once it exists.

/// Makes a block of `count` morph weights, all 0, and returns its id plus one.
#[wasm_bindgen(js_name = createMorphWeights)]
pub fn create_morph_weights(count: u32) -> u32 {
    value_with_engine(|e| {
        e.morphs
            .create(count)
            .map(|id| id + 1)
            .map_err(core_failure)
    })
}

/// Frees block `id` of the morph weight table.
#[wasm_bindgen(js_name = destroyMorphWeights)]
pub fn destroy_morph_weights(id: u32) -> u32 {
    with_engine(|e| e.morphs.destroy(id).map_or_else(core_failure, |()| 0))
}

/// Links block `id` of the morph weight table to the animated instance with id `instance` minus
/// one, whose skeleton's joints from `joint` on animate its weights, or with 0, unlinks it.
#[wasm_bindgen(js_name = linkMorphWeights)]
pub fn link_morph_weights(id: u32, instance: u32, joint: u32) -> u32 {
    with_engine(|e| {
        let link = instance.checked_sub(1).map(|instance| (instance, joint));
        e.morphs.link(id, link).map_or_else(core_failure, |()| 0)
    })
}

/// The address of the morph weight table, or 0 before its first block.
#[wasm_bindgen(js_name = morphWeightsAddress)]
pub fn morph_weights_address() -> u32 {
    value_with_engine(|e| {
        Ok(match e.morphs.values() {
            [] => 0,
            values => address(values),
        })
    })
}

/// The first weight of block `id` in the morph weight table.
#[wasm_bindgen(js_name = morphWeightsFirst)]
pub fn morph_weights_first(id: u32) -> u32 {
    value_with_engine(|e| match e.morphs.block(id) {
        Some(block) => Ok(block.first),
        None => Err(core_failure(CoreError::OutOfRange {
            value: id,
            limit: 0,
        })),
    })
}

/// The most morph weights of each object that vertex shaders that morph keep, the largest, from
/// the next frame on.
#[wasm_bindgen(js_name = setMorphTargets)]
pub fn set_morph_targets(cap: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_morph_cap(cap);
        0
    })
}

/// Gives mesh `mesh` the tree over its triangles that a model file stores, in the format of
/// `MeshBvh::to_bytes`, from the first `bytes` bytes of the staging words. Raycasts then use it
/// instead of building one. Returns 1 when the mesh takes the tree, and 0 when the tree does not
/// fit the mesh's triangles, which then get a tree of their own on the first query.
#[wasm_bindgen(js_name = setMeshBvh)]
pub fn set_mesh_bvh(mesh: u32, bytes: u32) -> u32 {
    value_with_engine(|e| {
        restore_mesh(e, mesh);
        let staging = std::mem::take(&mut e.staging);
        let data: &[u8] = bytemuck_bytes(&staging);
        let tree = data.get(..bytes as usize).and_then(|data| {
            let triangles = e
                .renderer
                .settings()
                .meshes()
                .triangles(mesh.checked_sub(1)?)?;
            MeshBvh::from_bytes(data, &triangles).ok()
        });
        drop(staging);
        match tree {
            Some(tree) => e
                .queries
                .store_mesh_bvh(mesh, tree)
                .map(|()| 1)
                .map_err(core_failure),
            None => Ok(0),
        }
    })
}

/// Gives mesh `mesh` a blocker of its own for software occlusion culling: `vertices` corners of
/// three floats, then `indices` indices, three per triangle, in the staging words. Objects with
/// the mesh draw it in place of the mesh. Returns 1 when the mesh takes it, and 0 when it holds
/// no triangle, too many, or a corner that is not a number.
#[wasm_bindgen(js_name = setMeshBlocker)]
pub fn set_mesh_blocker(mesh: u32, vertices: u32, indices: u32) -> u32 {
    value_with_engine(|e| {
        let staging = std::mem::take(&mut e.staging);
        let (v, i) = (vertices as usize * 3, indices as usize);
        let blocker = (staging.len() >= v + i && i % 3 == 0)
            .then(|| {
                let positions: Vec<f32> = staging[..v].iter().map(|&w| f32::from_bits(w)).collect();
                BlockerMesh::build(&IndexedTriangles {
                    positions: &positions,
                    indices: &staging[v..v + i],
                })
            })
            .flatten();
        drop(staging);
        match blocker {
            Some(blocker) => e
                .renderer
                .set_mesh_blocker(mesh, blocker)
                .map(|()| 1)
                .map_err(|_| core_failure(CoreError::OutOfMemory { bytes: indices * 4 })),
            None => Ok(0),
        }
    })
}

/// The patches of a tree or of a band of one, as the staging words hold them: `records` records of
/// eight words each, four floats of a bounding sphere and then four integers of a run, a parent and
/// an error, followed by `indices` indices.
struct StagedPatches {
    bounds: Vec<[f32; 4]>,
    runs: Vec<[u32; 4]>,
    /// The indices, which name the vertices that the mesh's parts hold, one part after another.
    indices: Vec<u32>,
    /// The vertices that the parts hold, which no index may reach.
    vertices: u32,
}

/// Why the staging words do not hold a tree or a band: a length past the words, or memory that
/// could not grow for the copy that the tree keeps.
enum StagedPatchesError {
    /// The words are too few for the counts, or no live mesh has the id.
    Missing,
    /// The copy could not take `bytes` more of memory.
    OutOfMemory { bytes: u64 },
}

impl StagedPatches {
    /// Reads the patches for mesh `mesh`, by its id that counts from 1, and rewrites their
    /// indices, which name the mesh's own vertices, into the order of its parts' vertices, which
    /// the tree's draws read. `Missing` when the staging words are too few or no live mesh has the
    /// id, and `OutOfMemory` when a copy that the file's size asks for could not grow.
    fn read(
        staging: &[u32],
        records: usize,
        indices: usize,
        meshes: &MeshStorage,
        mesh: u32,
    ) -> Result<Self, StagedPatchesError> {
        let missing = || StagedPatchesError::Missing;
        let first = records.checked_mul(8).ok_or_else(missing)?;
        let end = first.checked_add(indices).ok_or_else(missing)?;
        let list = staging.get(first..end).ok_or_else(missing)?;
        let mut words = Vec::new();
        words
            .try_reserve_exact(list.len())
            .map_err(|_| StagedPatchesError::OutOfMemory {
                bytes: list.len() as u64 * 4,
            })?;
        words.extend_from_slice(list);
        let vertices = meshes.to_part_order(mesh.wrapping_sub(1), &mut words);
        if vertices == 0 {
            return Err(StagedPatchesError::Missing);
        }
        let mut bounds: Vec<[f32; 4]> = Vec::new();
        bounds
            .try_reserve_exact(records)
            .map_err(|_| StagedPatchesError::OutOfMemory {
                bytes: records as u64 * 16,
            })?;
        for k in 0..records {
            bounds.push([0, 1, 2, 3].map(|c| f32::from_bits(staging[k * 8 + c])));
        }
        let mut runs: Vec<[u32; 4]> = Vec::new();
        runs.try_reserve_exact(records)
            .map_err(|_| StagedPatchesError::OutOfMemory {
                bytes: records as u64 * 16,
            })?;
        for k in 0..records {
            runs.push([0, 1, 2, 3].map(|c| staging[k * 8 + 4 + c]));
        }
        Ok(Self {
            bounds,
            runs,
            indices: words,
            vertices,
        })
    }
}

/// Gives mesh `mesh` the tree of cluster patches that a model file stores: `patches` records of
/// eight words each, four floats of its bounding sphere and then four integers of its run, its
/// parent and its error, followed by `indices` indices, in the staging words. Returns 1 when the
/// mesh takes the tree, and 0 when the tree does not cover the mesh's vertices.
#[wasm_bindgen(js_name = setMeshPatches)]
pub fn set_mesh_patches(mesh: u32, patches: u32, indices: u32, root: u32) -> u32 {
    value_with_engine(|e| {
        restore_mesh(e, mesh);
        let staging = std::mem::take(&mut e.staging);
        let records = patches as usize;
        let bytes = ((records * 8 + indices as usize) * 4) as u64;
        let tree = match StagedPatches::read(
            &staging,
            records,
            indices as usize,
            e.renderer.settings().meshes(),
            mesh,
        ) {
            Ok(staged) => Some(PatchTree::new(
                staged.indices,
                staged.bounds,
                staged.runs,
                root,
                staged.vertices,
            )),
            Err(StagedPatchesError::Missing) => None,
            Err(StagedPatchesError::OutOfMemory { bytes }) => {
                drop(staging);
                return Err(out_of_memory(bytes));
            }
        };
        drop(staging);
        match tree {
            Some(Ok(tree)) => {
                let stored = e.renderer.set_mesh_patches(mesh, Some(tree));
                e.structure_changed = true;
                stored.map(|()| 1).map_err(|_| {
                    core_failure(CoreError::OutOfMemory {
                        bytes: u32::try_from(bytes).unwrap_or(u32::MAX),
                    })
                })
            }
            Some(Err(PatchError::Memory)) => Err(out_of_memory(bytes)),
            Some(Err(error)) => Ok(patch_failure(error)),
            None => Ok(0),
        }
    })
}

/// The code that a tree that the engine refused answers with: 2 for a tree without patches, 3 for
/// a root that names none, 4 for a patch's run, 5 for a parent or a chain that is too deep, 6 for
/// an index, 7 for a sphere, 8 for a patch whose sphere or error does not hold a child's, and 9
/// for two patches that name one index.
fn patch_failure(error: PatchError) -> u32 {
    match error {
        PatchError::Empty => 2,
        PatchError::Root => 3,
        PatchError::Record => 4,
        PatchError::Parent | PatchError::Depth => 5,
        PatchError::Vertex => 6,
        PatchError::Bounds => 7,
        PatchError::Nesting => 8,
        PatchError::Overlap => 9,
        // Memory is reported as running out of memory, which the caller maps before this point.
        PatchError::Memory => 2,
    }
}

/// Appends one band to the tree of cluster patches of the mesh `mesh`: `patches` records of eight
/// words each, four floats of its bounding sphere and then four integers of its run, its parent and
/// its error, followed by `indices` indices, in the staging words. A run's first index counts from
/// the band's own indices, and a parent names a patch that the tree already holds. Returns 1 when
/// the mesh takes the band, 0 when it has no tree, and the code of the rule that refused it
/// otherwise (see [`set_mesh_patches`]).
#[wasm_bindgen(js_name = appendMeshPatches)]
pub fn append_mesh_patches(mesh: u32, patches: u32, indices: u32) -> u32 {
    value_with_engine(|e| {
        restore_mesh(e, mesh);
        let staging = std::mem::take(&mut e.staging);
        let bytes = ((patches as usize * 8 + indices as usize) * 4) as u64;
        let band = match StagedPatches::read(
            &staging,
            patches as usize,
            indices as usize,
            e.renderer.settings().meshes(),
            mesh,
        ) {
            Ok(staged) => Some(staged),
            Err(StagedPatchesError::Missing) => None,
            Err(StagedPatchesError::OutOfMemory { bytes }) => {
                drop(staging);
                return Err(out_of_memory(bytes));
            }
        };
        drop(staging);
        let appended = band.and_then(|staged| {
            e.renderer.append_mesh_patches(
                mesh,
                &staged.bounds,
                &staged.runs,
                &staged.indices,
                staged.vertices,
            )
        });
        match appended {
            Some(Ok(())) => {
                e.structure_changed = true;
                Ok(1)
            }
            Some(Err(PatchError::Memory)) => Err(out_of_memory(bytes)),
            Some(Err(error)) => Ok(patch_failure(error)),
            None => Ok(0),
        }
    })
}

/// The bytes of 32-bit words, little-endian as WebAssembly keeps them.
fn bytemuck_bytes(words: &[u32]) -> &[u8] {
    // SAFETY: a u32 slice is a valid u8 slice four times as long, with the same lifetime.
    unsafe { std::slice::from_raw_parts(words.as_ptr().cast::<u8>(), words.len() * 4) }
}

/// The arrays in the staging words, or `None` when the words do not hold what `layout` and
/// `types` describe. The arrays follow each other in the order of `MeshArrays`' codes, each from a
/// whole word on, then the indices.
fn staged_arrays(
    words: &[u32],
    vertices: usize,
    indices: usize,
    layout: u32,
    types: u32,
) -> Option<MeshArrays<'_>> {
    let has = |bit: u32| layout & bit != 0;
    let color_components = if has(mesh_arrays::COLORS_ALPHA) { 4 } else { 3 };
    // Each array in staging order: whether it is there, its attribute's location and its values
    // per vertex.
    let staged = [
        (true, vertex::POSITION, 3),
        (has(mesh_arrays::NORMALS), vertex::NORMAL, 3),
        (has(mesh_arrays::UVS), 2, 2),
        (has(mesh_arrays::UVS1), 3, 2),
        (has(mesh_arrays::COLORS), 5, color_components),
        (has(mesh_arrays::TANGENTS), 4, 4),
        (has(mesh_arrays::JOINTS), 6, 4),
        (has(mesh_arrays::WEIGHTS), 7, 4),
        (has(mesh_arrays::TARGETS), 8, 4),
    ];
    let mut arrays = [None; 9];
    let mut at = 0;
    for (array, &(present, location, per_vertex)) in arrays.iter_mut().zip(&staged) {
        if !present {
            continue;
        }
        let attribute = vertex::ATTRIBUTES[location];
        let place = ((types & attribute.mask()) >> attribute.shift) as usize;
        let ty = *attribute.types.get(place)?;
        let count = vertices * per_vertex;
        let size = (count * ty.bytes() as usize).div_ceil(4);
        *array = Some(staged_values(words.get(at..at + size)?, ty, count));
        at += size;
    }
    let index_words = if has(mesh_arrays::INDICES) {
        indices
    } else {
        0
    };
    if words.len() != at + index_words {
        return None;
    }
    let [
        positions,
        normals,
        uvs,
        uvs1,
        colors,
        tangents,
        joints,
        weights,
        targets,
    ] = arrays;
    Some(MeshArrays {
        positions: positions?,
        normals,
        uvs,
        uvs1,
        colors,
        color_components,
        tangents,
        joints,
        weights,
        targets,
        indices: has(mesh_arrays::INDICES).then(|| &words[at..]),
        compute_normals: has(mesh_arrays::COMPUTE_NORMALS),
        compute_tangents: has(mesh_arrays::COMPUTE_TANGENTS),
    })
}

/// The first `count` values of type `ty` in `words`, which hold at least that many.
fn staged_values(words: &[u32], ty: Type, count: usize) -> Values<'_> {
    assert!(count * ty.bytes() as usize <= words.len() * 4);
    let at = words.as_ptr();
    // SAFETY: the words are initialized, aligned for every narrower type, and hold `count` values
    // of `ty`, as the assertion checks; every bit pattern is a valid float or integer.
    let data = unsafe {
        use std::slice::from_raw_parts;
        match ty {
            Type::F32 => Data::F32(from_raw_parts(at.cast(), count)),
            Type::Unorm8 | Type::Uint8 => Data::U8(from_raw_parts(at.cast(), count)),
            Type::Snorm8 | Type::Sint8 => Data::I8(from_raw_parts(at.cast(), count)),
            Type::Unorm16 | Type::Uint16 => Data::U16(from_raw_parts(at.cast(), count)),
            Type::Snorm16 | Type::Sint16 => Data::I16(from_raw_parts(at.cast(), count)),
        }
    };
    Values::integers(data, ty.normalized())
}

// The data goes at once, so the frame loop never moves it. The ids stay taken until the next
// frame starts, after it applies the commands that destroy the objects that drew the meshes, so a
// sketch can destroy its objects and then the meshes in one callback.
/// Destroys `count` meshes whose ids, counting from 1, the staging words hold: their data goes,
/// the meshes after them in each page move down, and the next frame gives their ids to later
/// meshes. Fails, destroying none, for an id that names no live mesh.
#[wasm_bindgen(js_name = destroyMeshes)]
pub fn destroy_meshes(count: u32) -> u32 {
    with_engine(|e| {
        let mut ids = std::mem::take(&mut e.staging);
        ids.truncate(count as usize);
        let meshes = e.renderer.settings().meshes();
        let unknown = ids
            .iter()
            .copied()
            .find(|&mesh| mesh.checked_sub(1).and_then(|id| meshes.mesh(id)).is_none());
        if let Some(mesh) = unknown {
            return render_failure(render_detail::UNKNOWN_MESH, mesh);
        }
        e.queries.forget_meshes(&ids);
        e.removed_meshes.extend_from_slice(&ids);
        for id in &mut ids {
            *id -= 1;
        }
        let restored = e.renderer.remove_meshes(&ids);
        meshes_refitted(e, restored);
        e.structure_changed = true;
        0
    })
}

// The staging words hold the new values in the attribute's own type, as TypeScript wrote them,
// and keep their room for the next update, so an update in each frame allocates nothing.
/// Writes new values of the attribute at vertex shader `location` into vertices `start` to
/// `start + count` of mesh `mesh`, which counts from 1, from the staging words: `components`
/// values per vertex, vertex after vertex. The next frame uploads the bytes that changed. The
/// first update of a mesh changes the scene's structure once, so the shadow tiles of point and
/// spot lights watch the objects that draw it. New positions make queries build the mesh's tree
/// again. Fails, changing nothing, for an update that does not fit the mesh.
#[wasm_bindgen(js_name = updateVertices)]
pub fn update_vertices(mesh: u32, location: u32, components: u32, start: u32, count: u32) -> u32 {
    with_engine(|e| {
        let Some(id) = mesh.checked_sub(1) else {
            return render_failure(render_detail::UNKNOWN_MESH, mesh);
        };
        restore_mesh(e, mesh);
        let words = std::mem::take(&mut e.staging);
        // SAFETY: the words are initialized, and any word holds four valid bytes.
        let bytes =
            unsafe { std::slice::from_raw_parts(words.as_ptr().cast::<u8>(), words.len() * 4) };
        let updated =
            e.renderer
                .update_mesh_vertices(id, location as usize, components, start, count, bytes);
        e.staging = words;
        match updated {
            Ok(first) => {
                e.structure_changed |= first;
                if location as usize == vertex::POSITION {
                    e.queries.mesh_changed(mesh);
                }
                0
            }
            Err(UpdateError::UnknownMesh) => render_failure(render_detail::UNKNOWN_MESH, mesh),
            Err(UpdateError::Posed) => fail(codes::BAD_ARRAYS, [arrays_problem::POSED, 0]),
            Err(UpdateError::NotFinite { at }) => {
                fail(codes::BAD_ARRAYS, [arrays_problem::NOT_FINITE, at])
            }
            Err(_) => fail(codes::BAD_ARRAYS, [arrays_problem::LENGTH, 0]),
        }
    })
}

/// Makes the rest of the engine follow the meshes `ids`, which now draw other triangles than they
/// did: raycasts build their trees again and the draw tables name the new triangles.
fn meshes_refitted(e: &mut Engine, ids: Vec<u32>) {
    if ids.is_empty() {
        return;
    }
    for id in ids {
        e.queries.mesh_changed(id + 1);
    }
    e.structure_changed = true;
}

/// Gives mesh `mesh`, which counts from 1, the levels back that the geometry memory limit took,
/// before a call that names the mesh's own vertices or triangles. The next frame fits the meshes to
/// the limit again.
fn restore_mesh(e: &mut Engine, mesh: u32) {
    let Some(id) = mesh.checked_sub(1) else {
        return;
    };
    let restored = e.renderer.restore_mesh(id);
    meshes_refitted(e, restored);
}

/// Sets the GPU memory in KiB that a cost of `constants::memory_limit` may take, or 0 for no limit,
/// from the next frame on.
#[wasm_bindgen(js_name = setMemoryLimit)]
pub fn set_memory_limit(cost: u32, kib: u32) -> u32 {
    with_engine(|e| {
        let bytes = u64::from(kib) * 1024;
        let settings = e.renderer.settings_mut();
        match cost {
            constants::memory_limit::GEOMETRY => settings.meshes_mut().set_memory_limit(bytes),
            _ => settings.set_shadow_limit(bytes),
        }
        0
    })
}

/// A figure of `constants::memory_cost`.
#[wasm_bindgen(js_name = memoryCost)]
pub fn memory_cost(field: u32) -> f64 {
    let mut figure = 0.0;
    with_engine(|e| {
        let settings = e.renderer.settings();
        figure = match field {
            constants::memory_cost::DROPPED_MESH_LEVELS => {
                f64::from(settings.meshes().dropped_levels())
            }
            constants::memory_cost::SHADOWS => settings.shadow_memory().0 as f64,
            constants::memory_cost::SHADOWS_WANTED => settings.shadow_memory().1 as f64,
            constants::memory_cost::GEOMETRY_WANTED => {
                (settings.meshes().wanted_bytes() + e.renderer.mesh_bytes_beside()) as f64
            }
            constants::memory_cost::TEXTURES_WANTED => settings.textures().memory_wanted() as f64,
            constants::memory_cost::PASS_TARGETS => settings.textures().pass_bytes() as f64,
            _ => match e.renderer.mesh_room() {
                Some(bytes) => bytes as f64,
                None => f64::INFINITY,
            },
        };
        0
    });
    figure
}

/// Gives the ids of removed meshes to later meshes, but those that a created object or a live
/// batch still names: they wait for a later frame, so a stray object draws nothing rather than
/// another mesh. It runs only in a frame after a destroy, and allocates nothing.
fn release_mesh_ids(e: &mut Engine) {
    // The top bit marks an id that something still names; ids never reach it.
    const HELD: u32 = 1 << 31;
    let removed = &mut e.removed_meshes;
    removed.sort_unstable();
    let mut hold = |mesh: u32| {
        if let Ok(k) = removed.binary_search_by_key(&mesh, |&id| id & !HELD) {
            removed[k] |= HELD;
        }
    };
    let created = e.scene.created();
    for (slot, &mesh) in e.scene.meshes().iter().enumerate() {
        if mesh != 0 && created.get(slot as u32) {
            hold(mesh);
        }
    }
    for (_, batch) in e.batches.iter() {
        hold(batch.mesh());
    }
    let meshes = e.renderer.settings_mut().meshes_mut();
    removed.retain_mut(|id| {
        if *id & HELD != 0 {
            *id &= !HELD;
            return true;
        }
        meshes.release(&[*id - 1]);
        false
    });
}

/// The GPU bytes of every mesh: the mesh pages' buffers and the texture of morph deltas, as the
/// frames recorded so far made them.
#[wasm_bindgen(js_name = meshMemoryBytes)]
pub fn mesh_memory_bytes() -> f64 {
    let mut bytes = 0.0;
    with_engine(|e| {
        bytes = e.renderer.mesh_gpu_bytes() as f64;
        0
    });
    bytes
}

/// A value of mesh `mesh`'s slot, which counts from 1, or 0 for an unknown mesh.
fn mesh_value<T: Default>(mesh: u32, value: impl FnOnce(&MeshSlot) -> T) -> T {
    let mut out = None;
    with_engine(|e| {
        out = mesh
            .checked_sub(1)
            .and_then(|id| e.renderer.settings().meshes().mesh(id))
            .map(value);
        0
    });
    out.unwrap_or_default()
}

/// The distance from a mesh's bounding center to its farthest vertex, or 0 for an unknown mesh.
#[wasm_bindgen(js_name = meshRadius)]
pub fn mesh_radius(mesh: u32) -> f32 {
    mesh_value(mesh, |slot| slot.radius)
}

/// One axis of a mesh's bounding center, the center of the box around its vertices: 0 for x, 1
/// for y and 2 for z. 0 for an unknown mesh.
#[wasm_bindgen(js_name = meshCenter)]
pub fn mesh_center(mesh: u32, axis: u32) -> f32 {
    mesh_value(mesh, |slot| slot.center[(axis as usize).min(2)])
}

/// Turns a rectangle's rows over in place, so that its last row comes first, which a canvas needs:
/// it counts rows from its top, and a texture counts them from the bottom.
///
/// The rectangle starts at `address` in the engine's memory, each row is `row_bytes` long, and
/// there are `height` rows. The caller writes the rectangle there first, and gives a length that it
/// really wrote: this function trusts the three numbers and turns exactly that many bytes.
#[wasm_bindgen(js_name = turnRows)]
pub fn turn_rows(address: u32, row_bytes: u32, height: u32) {
    let row = row_bytes as usize;
    let rows = height as usize;
    if row == 0 || rows < 2 {
        return;
    }
    // SAFETY: the caller passes the address and size of a rectangle that it wrote in this memory,
    // as every other function here trusts the addresses that TypeScript hands it.
    let bytes = unsafe { std::slice::from_raw_parts_mut(address as *mut u8, row * rows) };
    turn_rows_bytes(bytes, row);
}

/// Turns `row`-byte rows over in place, so that the last comes first. A call with fewer than two
/// rows or an empty row leaves the bytes as they are, which the export's checks also give.
fn turn_rows_bytes(bytes: &mut [u8], row: usize) {
    if row == 0 {
        return;
    }
    let rows = bytes.len() / row;
    for top in 0..rows / 2 {
        let (first, last) = (top * row, (rows - 1 - top) * row);
        for k in 0..row {
            bytes.swap(first + k, last + k);
        }
    }
}

/// A mesh's vertex count, or 0 for an unknown mesh.
#[wasm_bindgen(js_name = meshVertexCount)]
pub fn mesh_vertex_count(mesh: u32) -> u32 {
    mesh_value(mesh, |slot| slot.vertex_count)
}

/// A mesh's vertex format: its attribute bits and type fields, or 0 for an unknown mesh. A mesh
/// with joints or morph targets has their bits.
#[wasm_bindgen(js_name = meshFormat)]
pub fn mesh_format(mesh: u32) -> u32 {
    mesh_value(mesh, |slot| slot.format)
}

/// Creates a material with a linear color and opacity, and returns its id, counting from 1. Its
/// shading (`constants::shading`) is the standard material, like three.js's
/// `MeshStandardMaterial`, unlit, like its `MeshBasicMaterial`, or the first texture coordinates as
/// colors, for the engine's own tests. A shading from `shading::CUSTOM_FIRST` up is a custom
/// material's: its template in the low 16 bits, the vertex attributes that its shader reads from
/// `shading::CUSTOM_ATTRIBUTE_SHIFT`, `shading::CUSTOM_BASE_COLOR`, the number of textures
/// that its WGSL declares from `shading::CUSTOM_TEXTURE_SHIFT`,
/// `shading::CUSTOM_TRANSMISSION` when its WGSL has the builds that let light through, and
/// `shading::CUSTOM_SHAPES_DEPTH` when it discards pixels or writes its own depth. Its features
/// (`constants::material_feature`) and its depth bias are fixed from now on. The bias takes
/// three.js's `polygonOffsetUnits` as `bias_constant` and its `polygonOffsetFactor` as
/// `bias_slope`, whose positive values push the surface away. A custom material whose vertex offset
/// sways gives the distance from the camera out to which it moves, in meters, as `sway_distance`:
/// past it the material's casters stand still, so far shadow cascades keep their layers. Zero sways
/// at every distance. `extras` holds the `shading::EXTRA_*` bits.
#[wasm_bindgen(js_name = createMaterial)]
#[allow(clippy::too_many_arguments)]
pub fn create_material(
    shading: u32,
    features: u32,
    r: f32,
    g: f32,
    b: f32,
    a: f32,
    bias_constant: f32,
    bias_slope: f32,
    sway_distance: f32,
    extras: u32,
) -> u32 {
    let shading = match shading {
        shading::UNLIT => Shading::Unlit,
        shading::TEXCOORDS => Shading::TexCoords,
        shading::UNLIT_MAP => Shading::UnlitMap,
        shading::SPRITE => Shading::Sprite,
        shading::LINE => Shading::Line,
        shading::LINE_LIT => Shading::LineLit,
        shading::PARTICLE => Shading::Particle,
        shading::PARTICLE_LIT => Shading::ParticleLit,
        shading::PARTICLE_STRIP => Shading::ParticleStrip,
        shading::PARTICLE_STRIP_LIT => Shading::ParticleStripLit,
        custom if custom >= shading::CUSTOM_FIRST => Shading::Custom(CustomShading {
            template: custom & 0xffff,
            attributes: (custom >> shading::CUSTOM_ATTRIBUTE_SHIFT)
                & shading::CUSTOM_ATTRIBUTE_MASK,
            base_color: custom & shading::CUSTOM_BASE_COLOR != 0,
            textures: (custom >> shading::CUSTOM_TEXTURE_SHIFT) & 7,
            transmission: custom & shading::CUSTOM_TRANSMISSION != 0,
            row_values: custom & shading::CUSTOM_ROW_VALUES != 0,
            caster: custom & shading::CUSTOM_CASTER != 0,
            object_ids: custom & shading::CUSTOM_OBJECT_IDS != 0,
            shapes_depth: custom & shading::CUSTOM_SHAPES_DEPTH != 0,
            unlit: extras & shading::EXTRA_UNLIT != 0,
            reads_clock: extras & shading::EXTRA_TIMELESS == 0,
        }),
        _ => Shading::Lit,
    };
    let bias = DepthBias::from_polygon_offset(bias_constant, bias_slope);
    value_with_engine(|e| {
        let settings = e.renderer.settings_mut();
        let table = settings.materials_mut();
        let id = table
            .create(shading, features, [r, g, b, a])
            .map_err(material_failure)?;
        table.set_depth_bias(id, bias).map_err(material_failure)?;
        table
            .set_sway(id, sway_distance)
            .map_err(material_failure)?;
        table
            .set_single_layer(id, extras & shading::EXTRA_SINGLE_LAYER != 0)
            .map_err(material_failure)?;
        // A wireframe draws each part's edge list, which the meshes keep from the first one on.
        if features & materials::feature::WIREFRAME != 0 {
            settings.meshes_mut().keep_edges();
        }
        Ok(id + 1)
    })
}

// Destroying a material changes which objects draw, as a new material does.
/// Destroys a material: objects that still use it draw nothing. Its place in the material table
/// goes back at once when nothing uses it, and otherwise when its last user leaves it.
#[wasm_bindgen(js_name = destroyMaterial)]
pub fn destroy_material(material: u32) -> u32 {
    with_engine(|e| {
        let table = e.renderer.settings_mut().materials_mut();
        match table.destroy(material.wrapping_sub(1)) {
            Ok(()) => {
                e.structure_changed = true;
                0
            }
            Err(error) => material_failure(error),
        }
    })
}

// An object's material changes in the command ring, which applies only at the next frame, so the
// sketch reports the change here, at once, for the count of the materials' users.
/// Moves one object from material `from` to material `to`, both by engine id counting from 1, or 0
/// for none, as one step: a failure changes neither count. A destroyed material whose last user
/// leaves gives its place back.
#[wasm_bindgen(js_name = moveMaterialUser)]
pub fn move_material_user(from: u32, to: u32) -> u32 {
    with_engine(
        |e| match e.renderer.settings_mut().move_material_user(from, to) {
            Ok(()) => {
                e.structure_changed = true;
                0
            }
            Err(error) => material_failure(error),
        },
    )
}

/// The places of the material table that materials hold: the live ones, the destroyed ones that
/// objects, batches, levels or the override material still use, and the ones that the frame being
/// recorded may still draw. A new material fails with E1501 once every place is held.
#[wasm_bindgen(js_name = materialsTaken)]
pub fn materials_taken() -> u32 {
    value_with_engine(|e| Ok(e.renderer.settings().materials().taken()))
}

/// The destroyed materials that still hold their places in the material table, because objects,
/// batches, levels or the override material still use them, or the frame being recorded may still
/// draw them.
#[wasm_bindgen(js_name = materialsWaiting)]
pub fn materials_waiting() -> u32 {
    value_with_engine(|e| Ok(e.renderer.settings().materials().waiting()))
}

/// The address of a live material's row: `MATERIAL_FLOATS` floats, which
/// `constants::material_param` places, as the sketch last set them. Read it before the next call
/// into the engine, which may move the row. 0 for a material that is not live.
#[wasm_bindgen(js_name = materialRow)]
pub fn material_row(material: u32) -> u32 {
    value_with_engine(|e| {
        let table = e.renderer.settings().materials();
        let id = material.wrapping_sub(1);
        Ok(if table.is_live(id) {
            address(table.rows(id..id + 1))
        } else {
            0
        })
    })
}

/// A live material's features (`MATERIAL_FEATURE` bits), fixed at its creation, or 0 for a
/// material that is not live.
#[wasm_bindgen(js_name = materialFeatures)]
pub fn material_features(material: u32) -> u32 {
    value_with_engine(|e| {
        let table = e.renderer.settings().materials();
        let id = material.wrapping_sub(1);
        Ok(if table.is_live(id) {
            table.features(id)
        } else {
            0
        })
    })
}

/// What the pair of mesh `mesh` and material `material` takes light from, for the scene's
/// lighting report: the bits of `constants::pair_light`, or 0 for a pair that no pipeline draws.
#[wasm_bindgen(js_name = pairLight)]
pub fn pair_light(mesh: u32, material: u32) -> u32 {
    value_with_engine(|e| Ok(e.renderer.settings().pair_light(mesh, material)))
}

/// 1 when the range of light `light` meets the world bounding sphere of the object `handle`, as
/// the last transform update placed both, and 0 when it does not or the object is gone. A light
/// without a range reaches every object.
#[wasm_bindgen(js_name = lightReaches)]
pub fn light_reaches(light: u32, handle: u32) -> u32 {
    value_with_engine(|e| {
        Ok(match e.scene.absolute_sphere(Handle::from_raw(handle)) {
            Ok((center, radius)) => {
                u32::from(e.lights.range_meets(&e.scene, light, center, radius))
            }
            Err(_) => 0,
        })
    })
}

/// The gap in meters from the point or spot light `light` to the world bounding sphere of the
/// object `handle`, as the last transform update placed both, and 0 when the light lies inside it.
/// Answers -1 when the light is of another kind or the object is gone. The lighting check decides
/// whether the surface is large enough for the gap to matter.
#[wasm_bindgen(js_name = shadowGap)]
pub fn shadow_gap(light: u32, handle: u32) -> f32 {
    float_with_engine(|e| {
        Ok(match e.scene.absolute_sphere(Handle::from_raw(handle)) {
            Ok((center, radius)) => e
                .lights
                .surface_gap(&e.scene, light, center, radius)
                .map_or(-1.0, |gap| gap as f32),
            Err(_) => -1.0,
        })
    })
}

/// The radius in meters of the world bounding sphere of the object `handle`, as the last transform
/// update placed it, or 0 when the object is gone.
#[wasm_bindgen(js_name = worldRadius)]
pub fn world_radius(handle: u32) -> f32 {
    float_with_engine(|e| {
        Ok(match e.scene.absolute_sphere(Handle::from_raw(handle)) {
            Ok((_, radius)) => radius,
            Err(_) => 0.0,
        })
    })
}

/// 1 when a reflection probe lights some of the world bounding sphere of the object `handle`, as
/// the last transform update placed it, and 0 when none does or the object is gone.
#[wasm_bindgen(js_name = probesReach)]
pub fn probes_reach(handle: u32) -> u32 {
    value_with_engine(|e| {
        Ok(match e.scene.absolute_sphere(Handle::from_raw(handle)) {
            Ok((center, radius)) => {
                u32::from(e.renderer.settings().probes().meet_sphere(center, radius))
            }
            Err(_) => 0,
        })
    })
}

/// Changes one value of a material, by the float where the value starts in the material's row
/// (`constants::material_param`), and keeps the others. The value takes as many of the first three
/// call values as it has floats. Colors are linear.
#[wasm_bindgen(js_name = setMaterialValue)]
pub fn set_material_value(material: u32, param: u32) -> u32 {
    with_engine(|e| {
        let values: [f32; 3] = e.call_values();
        let table = e.renderer.settings_mut().materials_mut();
        let at = param as usize;
        let width = materials::param::width(at).unwrap_or(0);
        match table.set(material.wrapping_sub(1), at, &values[..width]) {
            Ok(()) => 0,
            Err(error) => material_failure(error),
        }
    })
}

/// Sets or clears one row flag of a material after its creation, by a `MATERIAL_FLAG` bit.
#[wasm_bindgen(js_name = setMaterialFlag)]
pub fn set_material_flag(material: u32, bit: u32, on: bool) -> u32 {
    with_engine(|e| {
        let id = material.wrapping_sub(1);
        if !e.renderer.settings().materials().exists(id) {
            return material_failure(MaterialError::Unknown(id.saturating_add(1)));
        }
        e.renderer
            .settings_mut()
            .materials_mut()
            .set_flag(id, bit, on);
        0
    })
}

/// Changes `count` custom values of a material, the first 1 to 4 call values, from float `at` of
/// its row of custom values, and keeps the others: a custom material's uniform, as the shader
/// compiler placed it.
#[wasm_bindgen(js_name = setMaterialValues)]
pub fn set_material_values(material: u32, at: u32, count: u32) -> u32 {
    with_engine(|e| {
        let values: [f32; 4] = e.call_values();
        let table = e.renderer.settings_mut().materials_mut();
        let width = (count as usize).min(values.len());
        match table.set_values(material.wrapping_sub(1), at as usize, &values[..width]) {
            Ok(()) => 0,
            Err(error) => material_failure(error),
        }
    })
}

/// Gives a material the most that its vertex offset moves a vertex in a second, in meters, from the
/// first two call values: what every copy moves by, and what a copy adds for each unit of its scale.
/// A far shadow map then keeps its layer until its casters may have moved by a texel.
#[wasm_bindgen(js_name = setMaterialSwaySpeed)]
pub fn set_material_sway_speed(material: u32) -> u32 {
    with_engine(|e| {
        let [flat, scaled]: [f32; 2] = e.call_values();
        let table = e.renderer.settings_mut().materials_mut();
        match table.set_sway_speed(material.wrapping_sub(1), SwaySpeed { flat, scaled }) {
            Ok(()) => 0,
            Err(error) => material_failure(error),
        }
    })
}

// Gives a material a map in a slot, a texture's handle, or none with 0. Which objects draw with a
// map changes the draw tables, as a new material does.
/// Gives a material a map in a slot (`constants::map_slot`), or one of the maps that take a slot
/// the material has no other use for, after the slots. The shader reads it at the second texture
/// coordinates when `second_uv` is 1.
#[wasm_bindgen(js_name = setMaterialMap)]
pub fn set_material_map(material: u32, slot: u32, texture: u32, second_uv: u32) -> u32 {
    // The engine's own calls name only the slots and layer maps that exist, and the height maps'
    // two slots of their own.
    let raw = slot;
    let height = raw == map_slot::BUMP || raw == map_slot::DISPLACEMENT;
    let direction = raw == map_slot::LIGHT_MAP_DIRECTION;
    let slot = raw as usize;
    let layer = slot
        .checked_sub(MapSlot::ALL.len())
        .map(|k| LayerMap::ALL.get(k));
    let (slot, layer) = if height {
        (MapSlot::Normal, None)
    } else if direction {
        (MapSlot::Light, None)
    } else {
        match (MapSlot::ALL.get(slot), layer) {
            (Some(&slot), _) => (slot, None),
            (None, Some(Some(&layer))) => (layer.slot(), Some(layer)),
            _ => return render_failure(render_detail::UNKNOWN_MATERIAL, 0),
        }
    };
    with_engine(|e| {
        let settings = e.renderer.settings_mut();
        let map = match texture_or_none(settings, texture) {
            Ok(map) => map,
            Err(failure) => return failure,
        };
        let table = settings.materials_mut();
        let id = material.wrapping_sub(1);
        let second_uv = second_uv != 0;
        let set = match raw {
            map_slot::BUMP => table.set_bump_map(id, map, second_uv),
            map_slot::DISPLACEMENT => table.set_displacement_map(id, map, second_uv),
            map_slot::LIGHT_MAP_DIRECTION => table.set_light_map_direction(id, map),
            _ => match layer {
                Some(layer) => table.set_layer_map(id, layer, map, second_uv),
                None => table.set_map(id, slot, map, second_uv),
            },
        };
        match set {
            Ok(()) => {
                if raw == map_slot::DISPLACEMENT {
                    grow_bounds(e, |own, _| own == material);
                }
                e.structure_changed = true;
                0
            }
            Err(error) => material_failure(error),
        }
    })
}

/// Changes how far a standard material's displacement map moves vertices along their normals:
/// `scale` for the map's white, plus `bias` for every vertex, in the mesh's units, as three.js's
/// `displacementScale` and `displacementBias`. Objects and batches with the material grow their
/// bounds when the farthest distance grows.
#[wasm_bindgen(js_name = setMaterialDisplacement)]
pub fn set_material_displacement(material: u32, scale: f32, bias: f32) -> u32 {
    with_engine(|e| {
        let settings = e.renderer.settings_mut();
        let id = material.wrapping_sub(1);
        match settings.materials_mut().set_displacement(id, scale, bias) {
            Ok(grew) => {
                if grew {
                    grow_bounds(e, |own, _| own == material);
                }
                0
            }
            Err(error) => material_failure(error),
        }
    })
}

/// Grows the bounds of every object and batch whose material and mesh, by engine id, `chosen`
/// takes, to its mesh's radius plus its material's displacement margin. Objects with bounds of
/// their own keep them, and skinned or morphed objects take the margin at their next pose.
fn grow_bounds(e: &mut Engine, chosen: impl Fn(u32, u32) -> bool) {
    let settings = e.renderer.settings();
    let materials = settings.materials();
    let meshes = settings.meshes();
    let high = e.scene.slots().high_water() as usize;
    for slot in 0..high {
        let posed = e.scene.skins()[slot] != 0 || e.scene.morphs()[slot] != 0;
        let own = e.scene.flags()[slot] & flags::CUSTOM_BOUNDS != 0;
        let (material, id) = (e.scene.materials()[slot], e.scene.meshes()[slot]);
        if !chosen(material, id) || posed || own {
            continue;
        }
        let Some(mesh) = id.checked_sub(1).and_then(|m| meshes.mesh(m)) else {
            continue;
        };
        let margin = materials.bounds_margin(material.wrapping_sub(1));
        e.scene
            .set_local_sphere(slot as u32, mesh.center, mesh.radius + margin);
    }
    let ids: Vec<Handle> = e
        .batches
        .iter()
        .filter(|(_, batch)| chosen(batch.material(), batch.mesh()))
        .map(|(id, _)| id)
        .collect();
    for id in ids {
        let Ok(batch) = e.batches.get_mut(id) else {
            continue;
        };
        if let Some(mesh) = batch.mesh().checked_sub(1).and_then(|m| meshes.mesh(m)) {
            // The batch keeps the center that it took when it was made.
            let margin = materials.bounds_margin(batch.material().wrapping_sub(1));
            batch.set_local_radius(mesh.radius + margin);
        }
    }
}

// --- Textures ---

// Creates a texture of `width` x `height` texels in `depth` layers, with no texels yet, in a
// texture array, and returns its handle. `format` is the engine's format code: sRGB for colors,
// linear for data, half floats, or a compressed format. `mipmaps` asks for a whole chain of mip
// levels, which the GPU makes from each upload. Without it, `levels` is the mip levels that the
// texture's data brings, as a KTX2 file's do. The rest set its sampler: the address modes along u
// and v, the filters of magnified and minified texels and between mip levels, and the anisotropy.
/// Creates a texture and returns its handle.
#[wasm_bindgen(js_name = createTexture)]
#[allow(clippy::too_many_arguments)]
pub fn create_texture(
    width: u32,
    height: u32,
    depth: u32,
    format: u32,
    mipmaps: bool,
    levels: u32,
    wrap_u: u32,
    wrap_v: u32,
    mag_filter: u32,
    min_filter: u32,
    mip_filter: u32,
    anisotropy: u32,
) -> u32 {
    value_with_engine(|e| {
        let desc = TextureDesc {
            width,
            height,
            depth,
            format,
            mipmaps,
            levels,
            sampling: Sampling {
                wrap: [wrap_u, wrap_v],
                mag_filter,
                min_filter,
                mip_filter,
                anisotropy,
            },
        };
        let textures = e.renderer.settings_mut().textures_mut();
        textures
            .create(desc)
            .map(Handle::raw)
            .map_err(texture_failure)
    })
}

// Creates a 3D texture of `width` x `height` x `depth` texels in `format`, linear 8-bit color or
// half floats, with no texels yet, and returns its handle. It is read with a linear filter and
// clamped at its edges, as a color grading table is. Its texels come from `setTextureData`, slice
// after slice.
/// Creates a 3D texture and returns its handle.
#[wasm_bindgen(js_name = createVolumeTexture)]
pub fn create_volume_texture(width: u32, height: u32, depth: u32, format: u32) -> u32 {
    value_with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        textures
            .create_volume(width, height, depth, format)
            .map(Handle::raw)
            .map_err(texture_failure)
    })
}

// Creates a cube texture with faces of `size` x `size` texels in `format`, shared-exponent floats
// or half floats, with `levels` mip levels and no texels yet, and returns its handle. It is read
// with linear filters within and between levels. Its texels come from `setTextureData`: each level
// in turn from the largest, each level's six faces in turn.
/// Creates a cube texture and returns its handle.
#[wasm_bindgen(js_name = createCubeTexture)]
pub fn create_cube_texture(size: u32, levels: u32, format: u32) -> u32 {
    value_with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        textures
            .create_cube(size, levels, format)
            .map(Handle::raw)
            .map_err(texture_failure)
    })
}

// Gives a texture an image of `width` x `height` pixels, uploaded with the `upload_flags` in
// `flags`, and returns the image's id. TypeScript sends the image to the thread that draws under
// that id, in id order, and the image uploads once the thread has it. An image of another size
// moves the texture to another array, which changes the draw tables.
/// Gives a texture an image and returns the image's id.
#[wasm_bindgen(js_name = setTextureImage)]
pub fn set_texture_image(texture: u32, width: u32, height: u32, flags: u32) -> u32 {
    value_with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        let (image, moved) = textures
            .set_image(Handle::from_raw(texture), width, height, flags)
            .map_err(texture_failure)?;
        e.structure_changed |= moved;
        Ok(image)
    })
}

// Gives a cube texture of 8-bit sRGB texels and one level six images, one for each face from +X
// to -Z, uploaded with the `upload_flags` in `flags`, and returns the first image's id. TypeScript
// sends the images to the thread that draws under that id and the five after it, in id order.
/// Gives a cube texture six images and returns the first one's id.
#[wasm_bindgen(js_name = setCubeImages)]
pub fn set_cube_images(texture: u32, flags: u32) -> u32 {
    value_with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        textures
            .set_cube_images(Handle::from_raw(texture), flags)
            .map_err(texture_failure)
    })
}

// Gives a cube texture of shared-exponent floats texels that a generator makes on the GPU in one
// go, and returns the generator's id, which it takes from the images' ids. TypeScript sends the
// generator's name to the thread that draws under that id, in id order, and the cube fills in the
// first frame after the thread has loaded the generator's code and built its pipelines.
/// Gives a cube texture texels from a generator and returns the generator's id.
#[wasm_bindgen(js_name = generateTexture)]
pub fn generate_texture(texture: u32) -> u32 {
    value_with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        textures
            .set_generated(Handle::from_raw(texture))
            .map_err(texture_failure)
    })
}

// Gives a texture new texels of `width` x `height` in each of its layers, and returns the address
// of the memory that TypeScript fills with them at once: tightly packed rows, of blocks in a
// compressed format, layer after layer, and level after level for a texture whose data brings its
// mip levels.
// The texels upload in the texture's turn, and the store frees the memory once no list reads it.
// Texels of another size move the texture to another array, which changes the draw tables.
/// Gives a texture new texels and returns the address to write them at.
#[wasm_bindgen(js_name = setTextureData)]
pub fn set_texture_data(texture: u32, width: u32, height: u32) -> u32 {
    value_with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        let (words, moved) = textures
            .set_data(Handle::from_raw(texture), width, height)
            .map_err(texture_failure)?;
        let at = address(words);
        e.structure_changed |= moved;
        Ok(at)
    })
}

// Gives a rectangle of a texture new texels: `width` x `height` at (`x`, `y`) in its first layer's
// level 0, and returns the address of the memory that TypeScript fills with them at once: tightly
// packed rows, the rectangle's bottom row first. The rest of the texture keeps its texels. The
// rectangle uploads in the texture's turn, within the frame's budget, and makes its mip levels
// again. Returns 0 while the texture still waits for all its texels, because a rectangle cannot
// fill the rest: the caller fills the whole texture instead.
/// Gives a rectangle of a texture new texels and returns the address to write them at.
#[wasm_bindgen(js_name = setTextureRegion)]
pub fn set_texture_region(texture: u32, x: u32, y: u32, width: u32, height: u32) -> u32 {
    value_with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        match textures.set_region(Handle::from_raw(texture), x, y, width, height) {
            Ok(Some(words)) => Ok(address(words)),
            Ok(None) => Ok(0),
            Err(error) => Err(texture_failure(error)),
        }
    })
}

// Destroys a texture. Materials that map it draw with their colors alone, which changes the draw
// tables.
/// Destroys a texture.
#[wasm_bindgen(js_name = destroyTexture)]
pub fn destroy_texture(texture: u32, frame: u32) -> u32 {
    with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        match textures.destroy(Handle::from_raw(texture), frame) {
            Ok(()) => {
                e.structure_changed = true;
                0
            }
            Err(error) => texture_failure(error),
        }
    })
}

// Tells the texture store what the thread that draws has: the newest image id it received, which
// says that every earlier id arrived too, and the newest frame it took. The sketch thread calls it before it records each frame.
/// Tells the texture store what the thread that draws has.
#[wasm_bindgen(js_name = syncTextures)]
pub fn sync_textures(images_arrived: u32, frames_taken: u32) {
    with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        textures.sync(images_arrived, frames_taken);
        // The memory budget moves textures between arrays before the frame culls and records, so
        // the draw tables it builds bind the arrays that hold them.
        e.structure_changed |= textures.fit_memory();
        0
    });
}

// Puts a texture into a residency group, which a load names: 0 for the first view, or a later group
// below `RESIDENCY_GROUPS`. Its uploads wait behind those of every earlier group, and the store
// counts its group's waiting textures. A texture whose texels wait moves to its group's place.
/// Puts a texture into a residency group.
#[wasm_bindgen(js_name = setTextureGroup)]
pub fn set_texture_group(texture: u32, group: u32) -> u32 {
    with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        match textures.set_residency(Handle::from_raw(texture), group) {
            Ok(()) => 0,
            Err(error) => texture_failure(error),
        }
    })
}

// Sets a texture's order among its residency group's own: a higher priority uploads earlier, from
// -128 to 127. A waiting texture moves at once, and a hidden full chain takes the texture's
// priority.
/// Sets a texture's upload priority.
#[wasm_bindgen(js_name = setTexturePriority)]
pub fn set_texture_priority(texture: u32, priority: i32) -> u32 {
    with_engine(|e| {
        let Ok(priority) = i8::try_from(priority) else {
            return texture_failure(TextureError::Unsupported);
        };
        let textures = e.renderer.settings_mut().textures_mut();
        match textures.set_priority(Handle::from_raw(texture), priority) {
            Ok(()) => 0,
            Err(error) => texture_failure(error),
        }
    })
}

// Makes a texture's first upload progressive: it draws a chain without its largest `hold_back`
// levels, and a hidden texture uploads the full chain behind it and swaps in. The texture's texels
// must be waiting, from data or a 2D image. `textureStat`'s `DROPPED_LEVELS` then gives the levels
// held back: 0 leaves the texture as it was. Returns 0, or the failure code.
/// Makes a texture's first upload progressive.
#[wasm_bindgen(js_name = setTextureProgressive)]
pub fn set_texture_progressive(texture: u32, hold_back: u32) -> u32 {
    with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        match textures.set_progressive(Handle::from_raw(texture), hold_back) {
            Ok(_) => {
                e.structure_changed = true;
                0
            }
            Err(error) => texture_failure(error),
        }
    })
}

// Holds or releases every hidden full chain. While held, a scene's first frame draws every reduced
// first map, and the full chains upload after it.
/// Holds or releases the hidden full chains.
#[wasm_bindgen(js_name = setTextureFullChains)]
pub fn set_texture_full_chains(held: bool) -> u32 {
    with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        textures.set_hold_full_chains(held);
        0
    })
}

// Notes that the page can load a texture's texels again, as it can a file's: at any mip level, or
// every level at once where `whole` is true. Only a texture whose levels load apart drops levels
// under the memory budget. New texels from the page undo it.
/// Notes that the page can load a texture's texels again.
#[wasm_bindgen(js_name = setTextureReloadable)]
pub fn set_texture_reloadable(texture: u32, whole: bool) -> u32 {
    with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        match textures.set_reloadable(Handle::from_raw(texture), whole) {
            Ok(()) => 0,
            Err(error) => texture_failure(error),
        }
    })
}

// The next texture whose texels the page should load again, or 0 for none. `textureStat` gives
// the levels to leave out (`RELOAD_LEVEL`) and the hidden texture that takes the texels
// (`RELOAD_TEXTURE`), whose `setTextureImage` or `setTextureData` the page then calls.
/// Takes the next texture whose texels the page should load again.
#[wasm_bindgen(js_name = takeTextureReload)]
pub fn take_texture_reload() -> u32 {
    value_with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        Ok(textures.take_reload().map_or(0, Handle::raw))
    })
}

// Stops a texture's load again, after the page could not load its texels: it keeps the levels it
// holds and drops no more, until the next loss of the GPU asks once more.
/// Stops a texture's load again until the next loss of the GPU.
#[wasm_bindgen(js_name = failTextureReload)]
pub fn fail_texture_reload(texture: u32) {
    with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        textures.fail_reload(Handle::from_raw(texture));
        0
    });
}

// One of the texture store's numbers (`constants::texture_stat`). `texture` names the texture of
// the numbers about one texture. Fails with 0 for a texture that is not live.
/// Reads one of the texture store's numbers.
#[wasm_bindgen(js_name = textureStat)]
#[optimize(size)]
pub fn texture_stat(field: u32, texture: u32) -> f64 {
    let mut value = 0.0;
    with_engine(|e| {
        let textures = e.renderer.settings().textures();
        let stats = textures.stats();
        let handle = Handle::from_raw(texture);
        let bytes = |b: u64| b as f64;
        value = match field {
            texture_stat::MEMORY_BYTES => bytes(textures.memory_bytes()),
            texture_stat::USED_MAP_BYTES => bytes(textures.used_bytes().maps),
            texture_stat::USED_CUBE_BYTES => bytes(textures.used_bytes().cubes),
            texture_stat::USED_VOLUME_BYTES => bytes(textures.used_bytes().volumes),
            texture_stat::WAITING_GROUPS => f64::from(textures.waiting_groups()),
            texture_stat::WAITING_FULL_GROUPS => f64::from(textures.waiting_full_groups()),
            texture_stat::TEXTURE_BYTES => match textures.bytes(Handle::from_raw(texture)) {
                Ok(b) => bytes(b),
                Err(error) => return texture_failure(error),
            },
            texture_stat::LAST_FRAME_BYTES => f64::from(stats.last_frame_bytes),
            texture_stat::LARGEST_FRAME_BYTES => f64::from(stats.largest_frame_bytes),
            texture_stat::WAITING => f64::from(stats.waiting),
            texture_stat::IMAGES_SENT => f64::from(textures.images_sent()),
            texture_stat::UPLOAD_BUDGET => f64::from(textures.budget()),
            texture_stat::MAX_ANISOTROPY => f64::from(textures.max_anisotropy()),
            texture_stat::MEMORY_BUDGET => bytes(textures.memory_budget()),
            texture_stat::MEMORY_FLOOR => bytes(textures.memory_floor()),
            texture_stat::WAITING_BYTES => bytes(textures.waiting_bytes()),
            texture_stat::DROPPED_LEVELS => match textures.dropped_levels(handle) {
                Ok(levels) => f64::from(levels),
                Err(error) => return texture_failure(error),
            },
            texture_stat::HELD_BACK_LEVELS => match textures.held_back_levels(handle) {
                Ok(levels) => f64::from(levels),
                Err(error) => return texture_failure(error),
            },
            texture_stat::DROPPED_TOTAL => f64::from(textures.dropped().0),
            texture_stat::DROPPED_TEXTURES => f64::from(textures.dropped().1),
            texture_stat::BUDGET_EPOCH => f64::from(textures.budget_epoch()),
            texture_stat::RELOAD_LEVEL => {
                textures.reload_of(handle).map_or(0.0, |r| f64::from(r.0))
            }
            texture_stat::RELOAD_TEXTURE => textures
                .reload_of(handle)
                .map_or(0.0, |r| f64::from(r.1.raw())),
            texture_stat::UPLOADING => match textures.pending(handle) {
                Ok(pending) => f64::from(u32::from(pending)),
                Err(error) => return texture_failure(error),
            },
            texture_stat::EMPTY => match textures.empty(handle) {
                Ok(empty) => f64::from(u32::from(empty)),
                Err(error) => return texture_failure(error),
            },
            _ => f64::from(textures.max_size()),
        };
        0
    });
    value
}

/// The array layer that a map of `texture` samples on the GPU: the first layer of the state that a
/// pass wrote last, for a pass that keeps two states, and the texture's own first layer otherwise.
/// 0 while no image of the texture is on the GPU.
#[wasm_bindgen(js_name = textureLayer)]
pub fn texture_layer(texture: u32) -> u32 {
    let mut layer = 0;
    with_engine(|e| {
        layer = e
            .renderer
            .settings()
            .textures()
            .ready_layer(Handle::from_raw(texture))
            .unwrap_or(0);
        0
    });
    layer
}

// Sets up the shadow atlas of point and spot lights: its most tiles, from 0, which turns their
// shadows off, the texels on each side of each tile, and whether point lights cast shadows.
/// Sets up the shadow atlas of point and spot lights.
#[wasm_bindgen(js_name = setShadowTiles)]
pub fn set_shadow_tiles(tiles: u32, size: u32, point_shadows: bool) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_tile_settings(TileSettings {
            tiles,
            size,
            point_shadows,
        });
        0
    })
}

// Changes one of the texture store's settings (`constants::texture_option`): the bytes one frame
// may upload, the largest anisotropy, an upload of every waiting image in the next frame, or a
// texture that a shader reads as a texture array.
/// Changes one of the texture store's settings.
#[wasm_bindgen(js_name = setTextureOption)]
pub fn set_texture_option(option: u32, value: u32) -> u32 {
    with_engine(|e| {
        let textures = e.renderer.settings_mut().textures_mut();
        match option {
            texture_option::UPLOAD_BUDGET => textures.set_budget(value),
            texture_option::MAX_ANISOTROPY => textures.set_max_anisotropy(value),
            texture_option::MEMORY_BUDGET_KIB => {
                textures.set_memory_budget(u64::from(value) * 1024)
            }
            texture_option::KEEP_COPIES => textures.set_keep_copies(value != 0),
            texture_option::READ_AS_ARRAY => {
                match textures.read_as_array(Handle::from_raw(value)) {
                    Ok(moved) => e.structure_changed |= moved,
                    Err(error) => return texture_failure(error),
                }
            }
            _ => textures.upload_all_next_frame(),
        }
        0
    })
}

// --- Camera, lights and background ---

/// Draws from this camera object with a perspective lens, the objects whose layer masks share a
/// bit with `layers`. The call values give the vertical field of view in degrees, the near
/// distance, the far distance and the lens shift across and up, in fractions of the view's width and
/// height. With `target` the shadows' camera (`constants::camera_target`), the camera fits the main
/// directional light's cascades instead.
#[wasm_bindgen(js_name = setPerspectiveCamera)]
pub fn set_perspective_camera(camera: u32, layers: u32, target: u32) -> u32 {
    set_camera(
        camera,
        |[fov_degrees, near, far, shift_x, shift_y]| {
            Lens::Perspective(Perspective {
                fov_degrees,
                near,
                far,
                shift: [shift_x, shift_y],
            })
        },
        layers,
        target,
    )
}

/// Draws from this camera object with an orthographic lens. The call values give the view's height
/// and width, with a width of 0 following the canvas's aspect ratio, how far right of and above
/// the camera's axis it is centered, the near and far distances, and the lens shift across and up,
/// in fractions of the view's width and height. It draws the objects whose layer masks share a bit
/// with `layers`. With `target` the shadows' camera, it fits the main
/// directional light's cascades.
#[wasm_bindgen(js_name = setOrthographicCamera)]
pub fn set_orthographic_camera(camera: u32, layers: u32, target: u32) -> u32 {
    set_camera(
        camera,
        |[
            height,
            width,
            center_x,
            center_y,
            near,
            far,
            shift_x,
            shift_y,
        ]| {
            Lens::Orthographic(Orthographic {
                height,
                width: (width > 0.0).then_some(width),
                center: [center_x, center_y],
                near,
                far,
                shift: [shift_x, shift_y],
            })
        },
        layers,
        target,
    )
}

/// Gives a camera the lens that `lens` makes of the first `N` call values.
fn set_camera<const N: usize>(
    camera: u32,
    lens: impl FnOnce([f32; N]) -> Lens,
    layers: u32,
    target: u32,
) -> u32 {
    with_engine(|e| {
        let lens = lens(e.call_values());
        let settings = e.renderer.settings_mut();
        let camera = Handle::from_raw(camera);
        if target == camera_target::SHADOWS {
            settings.set_shadow_camera(Some((camera, lens)));
        } else if let Some(place) = target.checked_sub(camera_target::OVERLAYS + 1) {
            // The scene keeps the lens of a destroyed overlay's camera out of the engine.
            let _ = settings.overlays_mut().change(place, |overlay| {
                overlay.camera = OverlayCamera::Object(camera, lens);
            });
        } else if let Some(place) = target.checked_sub(camera_target::PASS_VIEWS) {
            let view = ViewId::from_place(place as usize);
            settings.set_view_camera(view, camera, lens);
            settings.set_layers(view, layers);
        } else {
            settings.set_camera(camera, lens);
            settings.set_layers(ViewId::CAMERA, layers);
        }
        0
    })
}

// --- Overlays ---

/// Tells the scene and the batches which layers the overlays draw, after an overlay came, went or
/// took other layers. Their objects move between the draw tables, which are built again.
fn sync_overlay_layers(e: &mut Engine) {
    let layers = e.renderer.settings().overlays().layers();
    if e.scene.overlay_layers() != layers {
        e.scene.set_overlay_layers(layers);
        e.batches.set_overlay_layers(layers);
    }
    e.structure_changed = true;
}

/// Makes an overlay of the objects on `layers`, which draws them over the finished picture, and
/// returns its place, from 1, or 0 while `null3d_render::overlay::MAX_OVERLAYS` exist. Its camera
/// measures in CSS pixels until `setPerspectiveCamera` or `setOrthographicCamera` gives it another,
/// with `constants::camera_target::OVERLAYS` plus its place.
#[wasm_bindgen(js_name = createOverlay)]
pub fn create_overlay(layers: u32) -> u32 {
    value_with_engine(|e| {
        let overlays = e.renderer.settings_mut().overlays_mut();
        let Ok(place) = overlays.create(layers, OverlayCamera::CssPixels) else {
            return Ok(0);
        };
        sync_overlay_layers(e);
        Ok(place + 1)
    })
}

/// Shows or hides the overlay at `place`, from 1. A hidden overlay keeps its objects.
#[wasm_bindgen(js_name = setOverlayEnabled)]
pub fn set_overlay_enabled(place: u32, enabled: bool) -> u32 {
    with_engine(|e| {
        let overlays = e.renderer.settings_mut().overlays_mut();
        // The scene calls for its live overlays alone.
        let _ = overlays.change(place.wrapping_sub(1), |overlay| overlay.enabled = enabled);
        0
    })
}

/// Makes the overlay at `place`, from 1, measure in CSS pixels again, as it did when it was made.
#[wasm_bindgen(js_name = clearOverlayCamera)]
pub fn clear_overlay_camera(place: u32) -> u32 {
    with_engine(|e| {
        let overlays = e.renderer.settings_mut().overlays_mut();
        let _ = overlays.change(place.wrapping_sub(1), |overlay| {
            overlay.camera = OverlayCamera::CssPixels;
        });
        0
    })
}

/// True when an overlay draws mesh `mesh` with material `material` for the object in scene slot
/// `slot`, or for a batch with slot 0. Development builds check with it.
#[wasm_bindgen(js_name = drawsOnOverlay)]
pub fn draws_on_overlay(mesh: u32, material: u32, slot: u32) -> bool {
    value_with_engine(|e| {
        let settings = e.renderer.settings();
        let draws = settings.draws_on_overlay(mesh, material)
            && (slot == 0 || settings.slot_draws_on_overlay(&e.scene, slot as usize));
        Ok(u32::from(draws))
    }) != 0
}

/// Removes the overlay at `place`, from 1. Its objects draw in the scene again.
#[wasm_bindgen(js_name = destroyOverlay)]
pub fn destroy_overlay(place: u32) -> u32 {
    with_engine(|e| {
        let overlays = e.renderer.settings_mut().overlays_mut();
        if overlays.destroy(place.wrapping_sub(1)).is_ok() {
            sync_overlay_layers(e);
        }
        0
    })
}

// --- Render passes ---

/// Fails with a render graph error, keeping its message for `renderGraphMessage`.
fn graph_failure(e: &mut Engine, error: GraphError) -> u32 {
    e.graph_message = e.renderer.graph_message(error);
    fail(error.code(), error.details())
}

/// Adds a scene pass or a reflection pass, of `kind` (`constants::pass_kind`), through a pass that
/// the render graph names `pass`, which draws into a target that it names `target`. The view reads
/// the targets of the other passes named in `reads`, one name per line, so the objects it draws
/// may show them. With `clears`, its target clears to the exposed linear color `r`, `g`, `b` and
/// alpha `a`; without, to the color the camera's target clears to.
///
/// A scene pass draws the scene into a target of `width` x `height` texels, or with a width of 0,
/// into a target of `scale` of the render size each way, 1, 0.5 or 0.25, which it fills whole at
/// any render scale. The view draws once a camera is set for it through `setPerspectiveCamera` or
/// `setOrthographicCamera`, with `constants::camera_target::PASS_VIEWS` plus its place.
///
/// A reflection pass draws the camera's view mirrored across the plane through the point (`px`,
/// `py`, `pz`) of the world with normal (`nx`, `ny`, `nz`). Its target takes `scale` of the render
/// size each way, 1, 0.5 or 0.25, or for 0 the share that `setReflectionScale` sets. It draws the
/// objects on `layers`, or below 0 those on the camera's layers.
///
/// Either draws in one frame of every `every`. Returns the view's place, from 1, or 0 when the
/// builder draws the most views already, or when the pass does not fit the render graph, with the
/// graph's error (E1502 to E1505), whose message `renderGraphMessage` gives.
#[wasm_bindgen(js_name = addPass)]
#[allow(clippy::too_many_arguments)]
pub fn add_pass(
    kind: u32,
    pass: &str,
    target: &str,
    reads: &str,
    width: u32,
    height: u32,
    clears: bool,
    r: f32,
    g: f32,
    b: f32,
    a: f32,
    scale: f32,
    every: u32,
    layers: f64,
    nx: f32,
    ny: f32,
    nz: f32,
    px: f64,
    py: f64,
    pz: f64,
) -> u32 {
    let kept = ViewTarget {
        every: every.max(1),
        clear: clears.then_some([r, g, b, a]),
        ..ViewTarget::default()
    };
    let view = if kind == constants::pass_kind::SCENE {
        let target = if width == 0 {
            ViewTarget {
                halvings: halvings_of(scale),
                whole: true,
                ..kept
            }
        } else {
            ViewTarget {
                size: Some((width, height.max(1))),
                ..kept
            }
        };
        View::default().with_target(target)
    } else {
        // The TypeScript API refuses a normal without length; the plane faces up in its place.
        let point = [px, py, pz];
        let mirror = Mirror::new([nx, ny, nz], point)
            .or_else(|| Mirror::new([0.0, 1.0, 0.0], point))
            .expect("the up direction has length");
        let halvings = (scale > 0.0).then(|| halvings_of(scale));
        let layers = (layers >= 0.0).then_some(layers as u32);
        View::mirror(mirror, halvings, layers).with_target(kept)
    };
    add_pass_view(view, pass, target, reads)
}

/// Adds a full-screen pass, through a pass that the render graph names `pass`, which draws the
/// compiled WGSL of render pipeline template `template` over the whole of a target that it names
/// `target`: of `width` x `height` texels, or with a width of 0, of `scale` of the render size
/// each way, 1, 0.5 or 0.25. It reads the input image `source` (`constants::pass_source`), the
/// scene's depth with the flag `constants::effect_flag::DEPTH`, its uniforms at `effectValues` and
/// its textures at `effectTextures`, in one frame of every `every`. `fallback` says the pass runs
/// in place of a compute pass: it then keeps `history`'s two states of `layers` layers each, draws
/// `steps` runs a frame, and writes a target of `format`, a draw list format code, or of the
/// scene's views' format with 0. Returns the view's place, from 1, or 0 as `addPass` does.
#[wasm_bindgen(js_name = addFullscreenPass)]
#[allow(clippy::too_many_arguments)]
pub fn add_fullscreen_pass(
    pass: &str,
    target_name: &str,
    width: u32,
    height: u32,
    scale: f32,
    every: u32,
    template: u32,
    flags: u32,
    source: u32,
    fallback: u32,
    history: u32,
    layers: u32,
    steps: u32,
    format: u32,
) -> u32 {
    let target = ViewTarget {
        size: (width > 0).then_some((width, height.max(1))),
        halvings: halvings_of(scale),
        every: every.max(1),
        ..ViewTarget::default()
    };
    let source = match source {
        constants::pass_source::SCENE_COLOR => PassSource::SceneColor,
        constants::pass_source::OUTLINE_MASK => PassSource::OutlineMask,
        _ => PassSource::None,
    };
    add_view_of(
        |e| {
            let content = Fullscreen {
                template,
                fallback: fallback != 0,
                format,
                history: fallback != 0 && history != 0,
                layers: if fallback != 0 { layers.max(1) } else { 1 },
                steps: if fallback != 0 { steps } else { 1 },
                reset: 0,
                source,
                depth: flags & constants::effect_flag::DEPTH != 0,
                values: *e.effect_values,
                maps: effect_maps(e),
            };
            View::fullscreen(content, target)
        },
        pass,
        target_name,
        "",
    )
}

/// Adds a compute pass, through a pass that the render graph names `pass`, which runs the compiled
/// WGSL of compute pipeline template `template` over the whole of a target that it names `target`:
/// of `width` x `height` texels, or with a width of 0, of `scale` of the render size each way, 1,
/// 0.5 or 0.25. It writes the target as a storage texture of `format`, a draw list format code,
/// over a workgroup of `workgroup` invocations, packed one axis to a byte, and dispatches `counts`
/// workgroups along each axis, packed the same way, or covers the target when every count is 0. It
/// reads its uniforms at `effectValues`
/// and its textures at `effectTextures`, in one frame of every `every`. With `afterScene` it
/// records after the camera's passes, which it reads the scene color of. `layers` is the array
/// layers of each state, and `history` a flag: a pass with history keeps two states, and each run
/// writes one and reads the other. `steps` is the number of runs that a frame records, which the
/// page changes with `setComputeSteps`. Returns the view's place, from 1, or 0 as `addPass` does.
#[wasm_bindgen(js_name = addComputePass)]
#[allow(clippy::too_many_arguments)]
pub fn add_compute_pass(
    pass: &str,
    target_name: &str,
    width: u32,
    height: u32,
    scale: f32,
    every: u32,
    template: u32,
    format: u32,
    workgroup: u32,
    counts: u32,
    after_scene: u32,
    counts_buffer: u32,
    instances_buffer: u32,
    instances_bytes: u32,
    history: u32,
    layers: u32,
    steps: u32,
) -> u32 {
    let target = ViewTarget {
        size: (width > 0).then_some((width, height.max(1))),
        halvings: halvings_of(scale),
        every: every.max(1),
        ..ViewTarget::default()
    };
    // The numbers arrive packed, one axis to a byte: the workgroup's three axes, and the three
    // workgroup counts, which all read 0 when the pass covers its target.
    let axis = |packed: u32, k: usize| (packed >> (8 * k)) & 0xff;
    let workgroup = [axis(workgroup, 0), axis(workgroup, 1), axis(workgroup, 2)].map(|n| n.max(1));
    let raw = [axis(counts, 0), axis(counts, 1), axis(counts, 2)];
    let dispatch = (raw != [0, 0, 0]).then(|| raw.map(|n| n.max(1)));
    add_view_of(
        |e| {
            let content = Compute {
                template,
                workgroup,
                dispatch,
                format,
                after_scene: after_scene != 0,
                values: *e.effect_values,
                maps: effect_maps(e),
                // A pass that writes an instance draw names its count word and its rows; a pass
                // that writes a texture names neither.
                buffers: (counts_buffer != 0).then_some(ComputeBuffers {
                    counts: counts_buffer,
                    instances: instances_buffer,
                    instances_bytes,
                }),
                history: history != 0 && counts_buffer == 0,
                layers: layers.max(1),
                steps,
                reset: 0,
                added: 0,
            };
            View::compute(content, target)
        },
        pass,
        target_name,
        "",
    )
}

/// Gives the compute pass of view place `place`, from 1, the uniforms at `effectValues` and the
/// textures at `effectTextures`, from the next frame on. A texture that shows the pass's own
/// target, or closes a loop of passes, fails with the render graph's error, and the pass keeps
/// what it had.
#[wasm_bindgen(js_name = setComputeValues)]
pub fn set_compute_values(place: u32) -> u32 {
    with_engine(|e| {
        let view = ViewId::from_place(place as usize);
        let textures = e.effect_textures.map(Handle::from_raw);
        let values = *e.effect_values;
        let settings = e.renderer.settings_mut();
        let Some(kept) = settings
            .views()
            .get(view.index())
            .and_then(View::compute_pass)
            .copied()
        else {
            return 0;
        };
        settings.set_compute_values(view, &values, &textures);
        if let Err(error) = e.renderer.check_graph() {
            let code = graph_failure(e, error);
            let settings = e.renderer.settings_mut();
            settings.set_compute_values(view, &kept.values, &kept.maps.textures);
            let _ = e.renderer.check_graph();
            return code;
        }
        0
    })
}

/// Gives the compute pass of view place `place`, from 1, the number of runs that a frame records,
/// from the next frame on. A pass that keeps history swaps its two states between runs.
#[wasm_bindgen(js_name = setComputeSteps)]
pub fn set_compute_steps(place: u32, steps: u32) -> u32 {
    with_engine(|e| {
        let view = ViewId::from_place(place as usize);
        e.renderer.settings_mut().set_compute_steps(view, steps);
        0
    })
}

/// Asks the compute pass of view place `place`, from 1, to start its states again: the next frame
/// clears both states before the pass's first run.
#[wasm_bindgen(js_name = resetComputeState)]
pub fn reset_compute_state(place: u32) -> u32 {
    with_engine(|e| {
        let view = ViewId::from_place(place as usize);
        e.renderer.settings_mut().reset_compute_state(view);
        0
    })
}

/// Gives the full-screen pass of view place `place`, from 1, the uniforms at `effectValues` and
/// the textures at `effectTextures`, from the next frame on. A texture that shows the pass's own
/// target, or closes a loop of passes, fails with the render graph's error, and the pass keeps
/// what it had.
#[wasm_bindgen(js_name = setPassValues)]
pub fn set_pass_values(place: u32) -> u32 {
    with_engine(|e| {
        let view = ViewId::from_place(place as usize);
        let textures = e.effect_textures.map(Handle::from_raw);
        let values = *e.effect_values;
        let settings = e.renderer.settings_mut();
        let Some(kept) = settings
            .views()
            .get(view.index())
            .and_then(View::fullscreen_pass)
            .copied()
        else {
            return 0;
        };
        settings.set_fullscreen_values(view, &values, &textures);
        if let Err(error) = e.renderer.check_graph() {
            let code = graph_failure(e, error);
            let settings = e.renderer.settings_mut();
            settings.set_fullscreen_values(view, &kept.values, &kept.maps.textures);
            let _ = e.renderer.check_graph();
            return code;
        }
        0
    })
}

/// Adds the view of a sketch's pass with the render graph's names `pass` and `target`, reading
/// the targets named in `reads`, one name per line. Returns its place, from 1, or 0 with the
/// failures of `addPass`.
fn add_pass_view(view: View, pass: &str, target: &str, reads: &str) -> u32 {
    add_view_of(|_| view, pass, target, reads)
}

/// Adds the view that `view_of` makes from the engine as [`add_pass_view`] adds a view.
fn add_view_of(
    view_of: impl FnOnce(&Engine) -> View,
    pass: &str,
    target: &str,
    reads: &str,
) -> u32 {
    value_with_engine(|e| {
        let view = view_of(e);
        let names = ViewNames {
            pass: pass.to_owned(),
            target: target.to_owned(),
            reads: reads
                .split('\n')
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .collect(),
        };
        let settings = e.renderer.settings_mut();
        let Some(id) = settings.add_named_view(view, names) else {
            return Err(render_failure(
                render_detail::TOO_MANY_VIEWS,
                MAX_VIEWS as u32,
            ));
        };
        if let Err(error) = e.renderer.check_graph() {
            e.renderer.settings_mut().remove_view(id);
            let code = graph_failure(e, error);
            // The graph declares the passes as they were, which compiled before.
            let _ = e.renderer.check_graph();
            return Err(code);
        }
        e.structure_changed = true;
        Ok(id.index() as u32)
    })
}

/// Sets the share of the render size each way, the first call value of 1, 0.5 or 0.25, that the
/// targets of reflection
/// passes without a scale of their own take, from the next frame on: the quality preset's
/// reflection scale.
#[wasm_bindgen(js_name = setReflectionScale)]
pub fn set_reflection_scale() -> u32 {
    with_engine(|e| {
        let [scale] = e.call_values();
        e.renderer
            .settings_mut()
            .set_mirror_halvings(halvings_of(scale));
        0
    })
}

/// Sets the most area lights that one frame shades, from the next frame on: the quality preset's
/// `areaLights`. Past it, the area lights nearest the camera shade.
#[wasm_bindgen(js_name = setAreaLightCap)]
pub fn set_area_light_cap(cap: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_area_light_cap(cap);
        0
    })
}

/// Fits the light clusters' depth slices to the depth that the frame before measured, from the next
/// frame on, or leaves them on the CPU's slicing: the quality preset's `lightFit`. It runs only on
/// WebGPU, where the light clustering passes do this work.
#[wasm_bindgen(js_name = setLightFit)]
pub fn set_light_fit(enabled: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_light_fit(enabled != 0);
        0
    })
}

/// The halvings of the render size each way that make a share `scale` of it: 0 for the whole
/// size, 1 for half and 2 for a quarter.
fn halvings_of(scale: f32) -> u8 {
    (1.0 / scale.clamp(1.0 / 128.0, 1.0)).log2().round() as u8
}

/// Adds a view that draws the scene into the rectangle of the canvas that the call values name:
/// its left and top, then its width and height, as fractions of the canvas's width and height
/// from its top-left corner. Its lens is set through `setPerspectiveCamera` or
/// `setOrthographicCamera` with `constants::camera_target::PASS_VIEWS` plus its place. Returns the
/// view's place, from 1, or 0 when the builder draws the most views already.
#[wasm_bindgen(js_name = addSceneView)]
pub fn add_scene_view() -> u32 {
    value_with_engine(|e| {
        let [x, y, width, height] = e.call_values();
        let rect = CanvasRect {
            x,
            y,
            width,
            height,
        };
        let settings = e.renderer.settings_mut();
        let Some(id) = settings.add_view(View::canvas(rect)) else {
            return Err(render_failure(
                render_detail::TOO_MANY_VIEWS,
                MAX_VIEWS as u32,
            ));
        };
        if let Err(error) = e.renderer.check_graph() {
            e.renderer.settings_mut().remove_view(id);
            let code = graph_failure(e, error);
            let _ = e.renderer.check_graph();
            return Err(code);
        }
        e.structure_changed = true;
        Ok(id.index() as u32)
    })
}

/// Sets the rectangle of the canvas that the view of place `place`, from 1, draws into, from the
/// next frame on, from the call values as [`addSceneView`] gives them.
#[wasm_bindgen(js_name = setSceneViewRect)]
pub fn set_scene_view_rect(place: u32) -> u32 {
    with_engine(|e| {
        let [x, y, width, height] = e.call_values();
        let view = ViewId::from_place(place as usize);
        if place == 0 || place as usize >= MAX_VIEWS {
            return 0;
        }
        e.renderer.settings_mut().set_view_rect(
            view,
            CanvasRect {
                x,
                y,
                width,
                height,
            },
        );
        0
    })
}

/// Removes the scene pass of view place `place`, from 1. Fails with the render graph's error
/// (E1502 to E1505) when another running pass reads its target, and keeps the pass.
#[wasm_bindgen(js_name = removeScenePass)]
pub fn remove_scene_pass(place: u32) -> u32 {
    remove_pass_view(place)
}

/// Removes the view of place `place`, from 1: a scene pass, a reflection pass or a view that
/// draws into a rectangle of the canvas.
#[wasm_bindgen(js_name = removeSceneView)]
pub fn remove_scene_view(place: u32) -> u32 {
    remove_pass_view(place)
}

/// Removes the view of place `place`, or keeps it in its place when the render graph fails without
/// it.
fn remove_pass_view(place: u32) -> u32 {
    with_engine(|e| {
        let view = ViewId::from_place(place as usize);
        match e.renderer.remove_view_or_keep(view) {
            Ok(removed) => {
                e.structure_changed |= removed;
                0
            }
            Err((error, message)) => {
                e.graph_message = message;
                fail(error.code(), error.details())
            }
        }
    })
}

/// Switches the scene pass of view place `place`, from 1, on or off. A pass switched off keeps the
/// last image it drew in its target.
#[wasm_bindgen(js_name = setScenePassEnabled)]
pub fn set_scene_pass_enabled(place: u32, enabled: bool) -> u32 {
    with_engine(|e| {
        let view = ViewId::from_place(place as usize);
        e.renderer.settings_mut().set_view_enabled(view, enabled);
        0
    })
}

/// Gives the scene pass of view place `place`, from 1, a cadence of one frame in `every`, from the
/// next frame on: it draws in the next frame, then waits `every - 1` frames. The render graph does
/// not compile again, so a caller may change the cadence with the quality preset or the frame
/// budget without paying for a new plan.
#[wasm_bindgen(js_name = setScenePassEvery)]
pub fn set_scene_pass_every(place: u32, every: u32) -> u32 {
    with_engine(|e| {
        let view = ViewId::from_place(place as usize);
        e.renderer.settings_mut().set_view_every(view, every.max(1));
        0
    })
}

/// Makes room for `words` 32-bit words of the boxes that `setPassSurfaces` reads or the heights that
/// `setGroundCover` reads, which TypeScript then writes, and returns their address.
#[wasm_bindgen(js_name = coverStaging)]
pub fn cover_staging(words: u32) -> u32 {
    value_with_engine(|e| reserve_staging(e, words))
}

/// The first `count` of the staging words as floats, or a failure when TypeScript wrote fewer.
fn staged_floats(staging: &[u32], count: usize) -> Result<Vec<f32>, u32> {
    let words = staging
        .get(..count)
        .ok_or_else(|| fail(codes::BAD_ARRAYS, [0, 0]))?;
    let mut floats = Vec::new();
    floats
        .try_reserve_exact(count)
        .map_err(|_| cover_memory(count))?;
    floats.extend(words.iter().map(|&word| f32::from_bits(word)));
    Ok(floats)
}

/// Fails for `count` floats that did not fit in engine memory.
fn cover_memory(count: usize) -> u32 {
    core_failure(CoreError::OutOfMemory {
        bytes: u32::try_from(count.saturating_mul(4)).unwrap_or(u32::MAX),
    })
}

/// Names the surfaces that show the reflection pass of view place `place`, from 1, as `count` boxes
/// in the staging words: the least x, y and z of each, then the greatest. The pass then draws only
/// in frames whose cameras may see one of them, and in none for a count of 0. Below 0, the pass
/// draws whatever the cameras see.
#[wasm_bindgen(js_name = setPassSurfaces)]
pub fn set_pass_surfaces(place: u32, count: i32) -> u32 {
    with_engine(|e| {
        let settings = e.renderer.settings_mut();
        let view = ViewId::from_place(place as usize);
        let Ok(count) = usize::try_from(count) else {
            settings.clear_view_surfaces(view);
            return 0;
        };
        // The staging words stay, so a page that moves its water in each frame allocates nothing.
        match staged_boxes(&e.staging, count) {
            Some(boxes) => settings
                .set_view_surfaces(view, boxes)
                .map_or_else(|_| cover_memory(count.saturating_mul(6)), |()| 0),
            None => fail(codes::BAD_ARRAYS, [0, 0]),
        }
    })
}

/// The first `count` boxes in the staging words, six floats each, or `None` when TypeScript wrote
/// fewer.
fn staged_boxes(
    staging: &[u32],
    count: usize,
) -> Option<impl ExactSizeIterator<Item = SurfaceBox> + '_> {
    let boxes = staging.as_chunks::<6>().0.get(..count)?;
    Some(boxes.iter().map(|words| {
        let corner = |at: usize| std::array::from_fn(|k| f64::from(f32::from_bits(words[at + k])));
        SurfaceBox {
            min: corner(0),
            max: corner(3),
        }
    }))
}

/// Sets the ground that hides what is behind it: a square about the world's origin, as wide as the
/// first call value says in meters, with `side` cells along each side, whose lowest heights are in
/// the staging words, row by row from the least z. It hides nothing before `setGroundCells`. A
/// `side` of 0 takes the ground away.
#[wasm_bindgen(js_name = setGroundCover)]
pub fn set_ground_cover(side: u32) -> u32 {
    with_engine(|e| {
        let [size, ..] = e.call_values;
        let staging = std::mem::take(&mut e.staging);
        if side == 0 {
            e.renderer.settings_mut().set_ground(None);
            return 0;
        }
        let count = (side as usize).saturating_mul(side as usize);
        let ground = staged_floats(&staging, count)
            .and_then(|cells| Ground::new(size, side, &cells).map_err(|_| cover_memory(count)));
        match ground {
            Ok(ground) => {
                e.renderer.settings_mut().set_ground(ground);
                0
            }
            Err(code) => code,
        }
    })
}

/// Sets how the ground of `setGroundCover` draws, from the call values: the x, y and z of the
/// camera's place that picked its cells, the width of its finest cells in meters, and the widest
/// cell for each meter of its distance from that place. With `drawn` false, the ground does not
/// draw, and hides nothing.
#[wasm_bindgen(js_name = setGroundCells)]
pub fn set_ground_cells(drawn: bool) -> u32 {
    with_engine(|e| {
        let [x, y, z, finest, per_meter, ..] = e.call_values;
        if let Some(ground) = e.renderer.settings_mut().ground_mut() {
            ground.set_detail(drawn.then_some(GroundDetail {
                eye: [x, y, z],
                finest,
                per_meter,
            }));
        }
        0
    })
}

/// Creates a texture that shows the target of the scene pass of view place `place`, from 1, and
/// returns its handle. It holds the pass's `width` x `height` texels, or for a reflection pass,
/// whose target follows the render size, 0 x 0, and samples as no texture until the pass first
/// draws.
#[wasm_bindgen(js_name = createPassTexture)]
pub fn create_pass_texture(place: u32, width: u32, height: u32) -> u32 {
    value_with_engine(|e| {
        let settings = e.renderer.settings_mut();
        // The store records the format that the pass writes: a compute pass's own, which its
        // fragment form keeps on WebGL2, or the scene color's for a scene or reflection pass.
        let declared = settings.views().get(place as usize).and_then(|view| {
            view.compute_pass().map(|pass| pass.format).or_else(|| {
                view.fullscreen_pass()
                    .filter(|pass| pass.fallback)
                    .map(|pass| pass.format)
            })
        });
        let format = match declared {
            Some(code) if code != 0 => code,
            _ => match settings.canvas().scene_color.format() {
                format::CANVAS => format::RGBA8_UNORM,
                other => other,
            },
        };
        let texture = settings
            .textures_mut()
            .create_pass(place, width.max(1), height.max(1), format)
            .map_err(texture_failure)?;
        // The camera's passes now read the target, which can close a cycle.
        if let Err(error) = e.renderer.check_graph() {
            let code = graph_failure(e, error);
            let textures = e.renderer.settings_mut().textures_mut();
            let _ = textures.destroy(texture, 0);
            let _ = e.renderer.check_graph();
            return Err(code);
        }
        e.structure_changed = true;
        Ok(texture.raw())
    })
}

/// The message of the last render graph error that a call met, with the passes and resources by
/// name.
#[wasm_bindgen(js_name = renderGraphMessage)]
pub fn render_graph_message() -> String {
    // SAFETY: as in `with_engine`.
    let engine = unsafe { (*ENGINE.0.get()).as_ref() };
    engine.map_or_else(String::new, |e| e.graph_message.clone())
}

/// The render graph of the passes as they are now, as Graphviz DOT text.
#[wasm_bindgen(js_name = renderGraphDot)]
pub fn render_graph_dot() -> String {
    // SAFETY: as in `with_engine`.
    let engine = unsafe { (*ENGINE.0.get()).as_mut() };
    engine.map_or_else(String::new, |e| e.renderer.graph_dot())
}

/// True while the development probe of the two-step pass is on, which `setDebugTwoStep` sets.
static TWO_STEP_PROBE: AtomicBool = AtomicBool::new(false);

/// The two-step answers of the last recorded frame. They are atomics because the page reads them
/// while the sketch thread records frames: whether the frame wanted the two-step pass, declared it,
/// had its second step built and drew it, then the render scale in thousandths.
static TWO_STEP_VALUES: [AtomicU32; 5] = [const { AtomicU32::new(0) }; 5];

/// Turns the development probe of the two-step pass on or off. Its answers stay zero until it is on,
/// so a page that never asks for them prints nothing.
#[wasm_bindgen(js_name = setDebugTwoStep)]
pub fn set_debug_two_step(on: bool) {
    TWO_STEP_PROBE.store(on, Ordering::Relaxed);
}

/// The two-step answers of the last recorded frame, as the address of five 32-bit words in engine
/// memory: whether the frame wanted the two-step pass, declared it, had its second step built and
/// drew it, then the render scale in thousandths. The address is zero, with no answers to read,
/// until `setDebugTwoStep(true)`.
#[wasm_bindgen(js_name = debugTwoStep)]
pub fn debug_two_step() -> u32 {
    if !TWO_STEP_PROBE.load(Ordering::Relaxed) {
        return 0;
    }
    // SAFETY: as in `with_engine`.
    let engine = unsafe { (*ENGINE.0.get()).as_ref() };
    let report = engine.map_or([0; 5], |e| e.renderer.two_step_report());
    for (word, value) in TWO_STEP_VALUES.iter().zip(report) {
        word.store(value, Ordering::Relaxed);
    }
    TWO_STEP_VALUES.as_ptr() as usize as u32
}

/// Fits the main directional light's cascades to the camera's view again, after a camera with the
/// shadows' target fitted them.
#[wasm_bindgen(js_name = clearShadowCamera)]
pub fn clear_shadow_camera() -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_shadow_camera(None);
        0
    })
}

// A light is a scene object with a row in the light table, which holds its kind, colors and
// numbers (see `constants::light_kind`, `light_color` and `light_value`). The object's handle is
// reserved first, and its create command applies at the next frame; the light lights frames from
// then on. Destroying the object frees nothing here, so TypeScript destroys the light too.

/// Adds a light of `kind` for the object `handle`; returns its id.
#[wasm_bindgen(js_name = createLight)]
pub fn create_light(handle: u32, kind: u32) -> u32 {
    value_with_engine(|e| {
        e.lights
            .create(Handle::from_raw(handle), kind)
            .map_err(core_failure)
    })
}

/// Adds a light for the object `handle` with the kind, colors and numbers of light `light`, and
/// returns its id.
#[wasm_bindgen(js_name = copyLight)]
pub fn copy_light(light: u32, handle: u32) -> u32 {
    value_with_engine(|e| {
        e.lights
            .duplicate(light, Handle::from_raw(handle))
            .map_err(core_failure)
    })
}

/// Frees a light's row.
#[wasm_bindgen(js_name = destroyLight)]
pub fn destroy_light(light: u32) -> u32 {
    with_engine(|e| e.lights.destroy(light).map_or_else(core_failure, |()| 0))
}

/// Sets one of a light's linear colors to the first three call values.
#[wasm_bindgen(js_name = setLightColor)]
pub fn set_light_color(light: u32, which: u32) -> u32 {
    with_engine(|e| {
        let rgb = e.call_values();
        e.lights
            .set_color(light, which, rgb)
            .map_or_else(core_failure, |()| 0)
    })
}

/// Sets the object whose shadow the light draws into a tile of its own to the object whose handle
/// is `object`, or stops with 0.
#[wasm_bindgen(js_name = setLightHero)]
pub fn set_light_hero(light: u32, object: u32) -> u32 {
    with_engine(|e| {
        e.lights
            .set_hero(light, Handle::from_raw(object))
            .map_or_else(core_failure, |()| 0)
    })
}

/// Sets one of a light's numbers to the first call value.
#[wasm_bindgen(js_name = setLightValue)]
pub fn set_light_value(light: u32, which: u32) -> u32 {
    with_engine(|e| {
        let [value] = e.call_values();
        e.lights
            .set_value(light, which, value)
            .map_or_else(core_failure, |()| 0)
    })
}

/// Sets the number of each light that was given none of its own to the first call value, such as
/// the shadow cascades of the quality preset. It reaches existing lights and later ones.
#[wasm_bindgen(js_name = setLightDefault)]
pub fn set_light_default(which: u32) -> u32 {
    with_engine(|e| {
        let [value] = e.call_values();
        e.lights
            .set_default(which, value)
            .map_or_else(core_failure, |()| 0)
    })
}

// The area lights' two tables load on first use: TypeScript fetches them when the sketch makes its
// first area light, writes their half floats at the address that `areaLightTables` gives, and
// calls `finishAreaLightTables`. Area lights light frames from the next frame on. A rectangle
// light's image, and the map that a spot light projects over its cone, go the same way, through
// `lightImage` and `finishLightImage`.
/// Makes room for the area lights' tables, and returns the address of their half floats.
#[wasm_bindgen(js_name = areaLightTables)]
pub fn area_light_tables() -> u32 {
    value_with_engine(|e| {
        let tables = e.renderer.settings_mut().light_tables_mut();
        match tables.area_texels_mut() {
            Some(texels) => Ok(address(texels)),
            None => Err(out_of_memory(light_tables::AREA_HALVES as u64 * 2)),
        }
    })
}

/// Marks the area lights' tables as written, so the next frame uploads them and lists area
/// lights.
#[wasm_bindgen(js_name = finishAreaLightTables)]
pub fn finish_area_light_tables() -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().light_tables_mut().finish_area();
        0
    })
}

/// Makes room for light `light`'s image of `size` texels a side, and returns the address of its
/// half floats. The size is a power of two from `IMAGE_SIZE` to `MAX_IMAGE_SIZE` texels; a
/// detailed picture keeps more of its detail. Fails with E1501 when every place for an image is
/// taken, or when the size is one that no image takes.
#[wasm_bindgen(js_name = lightImage)]
pub fn light_image(light: u32, size: u32) -> u32 {
    value_with_engine(|e| {
        e.lights.object(light).map_err(core_failure)?;
        if light_tables::size_index(size).is_none() {
            return Err(render_failure(render_detail::BAD_IMAGE_SIZE, size));
        }
        let tables = e.renderer.settings_mut().light_tables_mut();
        match tables.image_texels_mut(light, size) {
            Some(texels) => Ok(address(texels)),
            None => Err(render_failure(
                render_detail::LIGHT_IMAGES_FULL,
                light_tables::MAX_IMAGES as u32,
            )),
        }
    })
}

/// Gives light `light` an image of `size` texels a side whose texels come from texture `texture`.
/// A frame copies the texture into the image once its texels are on the GPU, and the light shows
/// the picture from the frame after. The copy is a snapshot: later changes to the texture do not
/// reach the light. Fails with E1501 when every place for an image is taken, or when the size is
/// one that no image takes.
#[wasm_bindgen(js_name = setLightMapTexture)]
pub fn set_light_map_texture(light: u32, texture: u32, size: u32) -> u32 {
    value_with_engine(|e| {
        e.lights.object(light).map_err(core_failure)?;
        if light_tables::size_index(size).is_none() {
            return Err(render_failure(render_detail::BAD_IMAGE_SIZE, size));
        }
        let tables = e.renderer.settings_mut().light_tables_mut();
        if !tables.image_texture_mut(light, size, Handle::from_raw(texture)) {
            return Err(render_failure(
                render_detail::LIGHT_IMAGES_FULL,
                light_tables::MAX_IMAGES as u32,
            ));
        }
        Ok(0)
    })
}

/// Marks light `light`'s image as written, so the next frame uploads it and the light shows it.
#[wasm_bindgen(js_name = finishLightImage)]
pub fn finish_light_image(light: u32) -> u32 {
    with_engine(|e| {
        let probe_layers = e.renderer.settings().probes().probe_layers();
        let image = e
            .renderer
            .settings_mut()
            .light_tables_mut()
            .finish_image(light, probe_layers)
            .unwrap_or(0.0);
        e.lights
            .set_value(light, light_value::IMAGE, image)
            .map_or_else(core_failure, |()| 0)
    })
}

/// Lets light `to` show light `from`'s picture, in the same place, from the next frame on. Returns
/// 1, or 0 when light `from` has none or the call fails, such as for a light `to` that is gone. An
/// error's code would read as a shared place.
#[wasm_bindgen(js_name = shareLightImage)]
pub fn share_light_image(from: u32, to: u32) -> u32 {
    value_with_engine(|e| {
        e.lights.object(to).map_err(core_failure)?;
        let tables = e.renderer.settings_mut().light_tables_mut();
        Ok(u32::from(tables.share_image(from, to)))
    })
}

/// Takes light `light`'s image away, so it lights with its color alone.
#[wasm_bindgen(js_name = removeLightImage)]
pub fn remove_light_image(light: u32) -> u32 {
    with_engine(|e| {
        e.renderer
            .settings_mut()
            .light_tables_mut()
            .remove_image(light);
        match e.lights.kind(light) {
            light_kind::NONE => 0,
            _ => e
                .lights
                .set_value(light, light_value::IMAGE, 0.0)
                .map_or_else(core_failure, |()| 0),
        }
    })
}

/// The linear background color: the first three call values.
#[wasm_bindgen(js_name = setBackground)]
pub fn set_background() -> u32 {
    with_engine(|e| {
        let rgb = e.call_values();
        e.renderer.settings_mut().set_background(rgb);
        0
    })
}

/// Sets the layers whose objects decals mark, as a 32-bit mask. An object that is also on another
/// layer shows no decals: it draws again after them, over its own pixels.
#[wasm_bindgen(js_name = setDecalLayers)]
pub fn set_decal_layers(mask: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_decal_layers(mask);
        0
    })
}

/// The device pixels per CSS pixel that the canvas draws with, the first call value, which sizes
/// sprites given in pixels of the screen.
#[wasm_bindgen(js_name = setPixelRatio)]
pub fn set_pixel_ratio() -> u32 {
    with_engine(|e| {
        let [ratio] = e.call_values();
        e.renderer.settings_mut().set_pixel_ratio(ratio);
        0
    })
}

/// Says whether the render scale may drop below the whole canvas, as the quality settings allow.
#[wasm_bindgen(js_name = setRenderScaling)]
pub fn set_render_scaling(scaling: bool) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_render_scaling(scaling);
        0
    })
}

/// What casts shadows in the last recorded frame: the main directional light's cascades in the
/// bits of `shadow_casters::CASCADE_MASK`, 0 when it casts none, and `shadow_casters::TILES` when
/// point or spot lights cast shadows. The quality governor lightens only the shadows that exist.
#[wasm_bindgen(js_name = shadowCasters)]
pub fn shadow_casters() -> u32 {
    value_with_engine(|e| {
        let tiles = if e.renderer.casts_tile_shadows() {
            constants::shadow_casters::TILES
        } else {
            0
        };
        let cascades = e.renderer.settings().sun_shadow_cascades();
        Ok(cascades & constants::shadow_casters::CASCADE_MASK | tiles)
    })
}

/// 1 while some mesh has levels of detail, which the quality governor's detail steps need, else 0.
#[wasm_bindgen(js_name = hasLevels)]
pub fn has_levels() -> u32 {
    value_with_engine(|e| Ok(u32::from(e.renderer.settings().levels().any())))
}

/// Gives mesh `base`, by its id that counts from 1, the `count` lower levels of detail whose mesh
/// ids, then whose switch values as the bits of 32-bit floats, then whose switch measures, then
/// whose material ids, the staging words hold, from the most detailed down. A material of 0 draws
/// the level with the level before's. With `count` 0 the mesh loses its levels. The low 16 bits of
/// `flags`, counted from the base level, mark the levels that hand over in a fading band, and the
/// high 16 bits the levels whose switch is a measured error. The next frame rebuilds the draw
/// tables. Fails with the problem for levels that the mesh cannot take.
#[wasm_bindgen(js_name = setMeshLevels)]
pub fn set_mesh_levels(base: u32, count: u32, flags: u32) -> u32 {
    with_engine(|e| {
        restore_mesh(e, base);
        let count = count as usize;
        if e.staging.len() < 4 * count {
            return render_failure(
                render_detail::BAD_LEVELS,
                constants::level_problem::TOO_MANY,
            );
        }
        let (meshes, rest) = e.staging[..4 * count].split_at(count);
        let (values, rest) = rest.split_at(count);
        let (switches, materials) = rest.split_at(count);
        let mut floats = [0.0f32; null3d_render::levels::MAX_LEVELS];
        let mut measures = [Switch::Error; null3d_render::levels::MAX_LEVELS];
        let mut material_ids = [0u32; null3d_render::levels::MAX_LEVELS];
        let (Some(floats), Some(measures), Some(material_ids)) = (
            floats.get_mut(..count),
            measures.get_mut(..count),
            material_ids.get_mut(..count),
        ) else {
            return render_failure(
                render_detail::BAD_LEVELS,
                constants::level_problem::TOO_MANY,
            );
        };
        for (float, &bits) in floats.iter_mut().zip(values) {
            *float = f32::from_bits(bits);
        }
        for (measure, &bits) in measures.iter_mut().zip(switches) {
            *measure = Switch::from_bits(bits);
        }
        material_ids.copy_from_slice(materials);
        let set = e.renderer.settings_mut().set_mesh_levels(
            base,
            meshes,
            floats,
            measures,
            material_ids,
            flags,
        );
        match set {
            Ok(()) => {
                e.structure_changed = true;
                0
            }
            Err(error) => render_failure(
                render_detail::BAD_LEVELS,
                constants::level_problem::of(error),
            ),
        }
    })
}

/// Makes mesh `base`, by its id that counts from 1, thin its leaf cards with distance: its vertex
/// record holds each card's anchor and rank. The call values hold the size of a median card in the
/// mesh's units, the least share of its cards that draws, and the least share that the crown's own
/// width asks for, both above 0 and at most 1. A size of 0 stops the thinning. The mesh, its
/// levels, and the objects and batches that draw it grow their bounds to hold every card wherever
/// thinning puts it. Fails for values out of range, and for a mesh that is not live or whose
/// vertices hold no cards.
#[wasm_bindgen(js_name = setMeshCards)]
pub fn set_mesh_cards(base: u32) -> u32 {
    with_engine(|e| {
        restore_mesh(e, base);
        let [size, floor, width_floor] = e.call_values();
        if !(size.is_finite()
            && size >= 0.0
            && floor > 0.0
            && floor <= 1.0
            && width_floor > 0.0
            && width_floor <= 1.0)
        {
            return render_failure(render_detail::BAD_LEVELS, constants::level_problem::ERRORS);
        }
        let card = if size > 0.0 {
            Card {
                size,
                floor,
                width_floor,
            }
        } else {
            Card::NONE
        };
        let Some(changed) = e.renderer.settings_mut().set_mesh_card(base, card) else {
            return render_failure(render_detail::BAD_LEVELS, constants::level_problem::FORMAT);
        };
        if changed {
            e.structure_changed = true;
        }
        grow_bounds(e, |_, mesh| mesh == base);
        0
    })
}

/// Watches the levels that the views pick for the mesh `mesh`, from the frame that the renderer
/// began last on, in place of a watch that the mesh had. The loader of a model with staged levels
/// calls it before it waits for the next stage, so a level that the camera never picks costs no
/// download. 0 for success.
#[wasm_bindgen(js_name = watchStageLevels)]
pub fn watch_stage_levels(mesh: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().watch_stage_levels(mesh);
        0
    })
}

/// The levels of the mesh `mesh` that a view picked since its watch began, one bit each, bit 0 for
/// the mesh itself. 0 for a mesh that no loader watches.
#[wasm_bindgen(js_name = stageLevelPicks)]
pub fn stage_level_picks(mesh: u32) -> u32 {
    value_with_engine(|e| Ok(e.renderer.settings().stage_level_picks(mesh)))
}

/// The bands of the tree of cluster patches of the mesh `mesh` that a view drew since its watch
/// began, one bit each, bit 0 for the band that the file holds. 0 for a mesh that no loader
/// watches.
#[wasm_bindgen(js_name = stageBandPicks)]
pub fn stage_band_picks(mesh: u32) -> u32 {
    value_with_engine(|e| Ok(e.renderer.settings().stage_band_picks(mesh)))
}

/// Stops watching the levels that the views pick for the mesh `mesh`, so the frames that follow pay
/// nothing while no loader waits on it. The loader of a model with staged levels releases a watch
/// that it has no more use for, and watches the mesh again when the camera could want its next
/// stage. 0 for success.
#[wasm_bindgen(js_name = unwatchStageLevels)]
pub fn unwatch_stage_levels(mesh: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().unwatch_stage_levels(mesh);
        0
    })
}

/// The frames that drew the mesh `mesh` since its watch began: 0 for a mesh that no loader
/// watches.
#[wasm_bindgen(js_name = stageFrames)]
pub fn stage_frames(mesh: u32) -> u32 {
    value_with_engine(|e| Ok(e.renderer.settings().stage_frames(mesh)))
}

/// How objects and batches pick their meshes' levels of detail, from the next frame on. The call
/// values give the error in pixels under which a coarser level draws, 0 for none, the error in
/// texels of a shadow map under which a caster draws a coarser level there, 0 for none, the size in
/// pixels of a median leaf card at which leaf cards start to thin, times the quality's own
/// threshold before the governor's raise, 0 for none, and the most drawn pixels to a CSS pixel that
/// this size counts for.
/// `bands` says whether a source's distance band fades at each edge, and `governed` whether the
/// frame-time governor raised the thresholds above the quality settings' own.
/// Bands and measured levels start to fade once the pipelines for it are built.
#[wasm_bindgen(js_name = setLevelQuality)]
pub fn set_level_quality(bands: bool, governed: bool) -> u32 {
    with_engine(|e| {
        let [threshold, shadow_threshold, card_pixels, card_ratio] = e.call_values();
        let quality = LevelQuality {
            threshold,
            shadow_threshold,
            card_pixels,
            card_ratio,
            distance_bands: bands,
            governed,
        };
        e.renderer.settings_mut().set_level_quality(quality);
        0
    })
}

/// The shadow settings that the quality settings give every light: the texels on each side of the
/// shadow filter, how many frames pass between two draws of a far cascade, whether a far cascade
/// draws in every frame while a moving caster touches it, the taps of the disc that blends the soft
/// edges of a light with an angular size, whether the cascades keep their still casters in a map of
/// their own, the most steps of the far hills' shadow, where 0 turns that shadow off, and, as call
/// values, the share of each cascade's length over which it blends into the next, and the MiB that
/// the shadow maps may take together before the cascades keep no still casters, or infinity for no
/// limit. The TypeScript API checks them.
#[wasm_bindgen(js_name = setShadowQuality)]
pub fn set_shadow_quality(
    filter: u32,
    far_interval: u32,
    follow_movers: bool,
    soft_taps: u32,
    keep_still: bool,
    land_steps: u32,
) -> u32 {
    with_engine(|e| {
        let [blend, still_mib] = e.call_values();
        let still_limit = if still_mib.is_finite() {
            u64::from(still_mib as u32) << 20
        } else {
            0
        };
        let quality = ShadowQuality {
            filter,
            far_interval,
            follow_movers,
            blend,
            soft_taps,
            keep_still,
            still_limit,
        };
        let settings = e.renderer.settings_mut();
        settings.set_shadow_quality(quality);
        settings.set_land_shadow_steps(land_steps);
        0
    })
}

/// The tone mapping, by code, and the exposure from the post-processing values, from the next
/// frame on. The TypeScript API checks both, so an unknown code keeps the tone mapping as it was.
#[wasm_bindgen(js_name = setOutput)]
pub fn set_output(tone_mapping: u32) -> u32 {
    with_engine(|e| {
        let exposure = e.post_value(constants::post_value::EXPOSURE);
        let settings = e.renderer.settings_mut();
        let tone_mapping =
            ToneMapping::from_code(tone_mapping).unwrap_or_else(|| settings.output().tone_mapping);
        settings.set_output(Output {
            tone_mapping,
            exposure,
        });
        0
    })
}

/// Turns bloom on with its intensity, threshold, soft edge, blend and level weights from the
/// post-processing values, or off, from the next frame on. The TypeScript API checks the values.
#[wasm_bindgen(js_name = setBloom)]
pub fn set_bloom(on: bool) -> u32 {
    with_engine(|e| {
        use constants::post_value as place;
        let [intensity, threshold, knee] = e.post_values3(place::BLOOM_INTENSITY);
        let bloom = on.then(|| Bloom {
            intensity,
            threshold,
            knee,
            blend: BloomBlend::from_code(e.post_value(place::BLOOM_BLEND) as u32)
                .unwrap_or_default(),
            weights: std::array::from_fn(|level| e.post_value(place::BLOOM_WEIGHTS + level as u32)),
        });
        e.renderer.settings_mut().set_bloom(bloom);
        0
    })
}

/// Makes a particle system of `capacity` records for the object in scene slot `slot`, whose
/// material has the particle shading, and returns its id: 0 when the scene holds the most systems
/// already. The records and values start at 0, which draws nothing.
#[wasm_bindgen(js_name = createParticles)]
pub fn create_particles(slot: u32, capacity: u32) -> u32 {
    value_with_engine(|e| {
        let bytes = u64::from(capacity) * u64::from(null3d_render::particles::RECORD_BYTES);
        e.renderer
            .settings_mut()
            .particles_mut()
            .create(slot, capacity)
            .map_err(|_| out_of_memory(bytes))
    })
}

/// Forgets a particle system. Its object draws nothing from then on.
#[wasm_bindgen(js_name = destroyParticles)]
pub fn destroy_particles(id: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().particles_mut().destroy(id);
        0
    })
}

/// The address of a particle system's records in engine memory, or 0 for no such system.
#[wasm_bindgen(js_name = particleRecords)]
pub fn particle_records(id: u32) -> u32 {
    value_with_engine(|e| Ok(e.renderer.settings().particles().records_address(id)))
}

/// The address of a particle system's values in engine memory, then its frame's values, or 0 for
/// no such system.
#[wasm_bindgen(js_name = particleValues)]
pub fn particle_values(id: u32) -> u32 {
    value_with_engine(|e| Ok(e.renderer.settings().particles().values_address(id)))
}

/// Marks `count` records of a particle system from `start` on, which TypeScript wrote, for the
/// next frame's upload.
#[wasm_bindgen(js_name = markParticleRecords)]
pub fn mark_particle_records(id: u32, start: u32, count: u32) -> u32 {
    with_engine(|e| {
        let table = e.renderer.settings_mut().particles_mut();
        table.mark_records(id, start, count);
        0
    })
}

/// Marks a particle system's values, which TypeScript wrote, for the next frame's upload.
#[wasm_bindgen(js_name = markParticleValues)]
pub fn mark_particle_values(id: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().particles_mut().mark_values(id);
        0
    })
}

/// Makes room for `count` births' parameters and returns the address of the block's first
/// number, which the sketch fills before it asks for their records. Each birth takes nine
/// numbers: the birth place, the birth time, the velocity, the lifetime and the seed. 0 means the
/// memory cannot grow.
#[wasm_bindgen(js_name = particleRecordBlock)]
pub fn particle_record_block(count: u32) -> u32 {
    value_with_engine(|e| {
        let address = e
            .renderer
            .settings_mut()
            .particles_mut()
            .births_address(count as usize);
        if address == 0 {
            Err(out_of_memory(u64::from(count) * 9 * 4))
        } else {
            Ok(address)
        }
    })
}

/// Writes the records of `count` births from the block that `particleRecordBlock` gave, from
/// record `first` on, and marks them for the next frame's upload.
#[wasm_bindgen(js_name = writeParticleRecords)]
pub fn write_particle_records(id: u32, count: u32, first: u32) -> u32 {
    with_engine(|e| {
        e.renderer
            .settings_mut()
            .particles_mut()
            .write_records(id, count, first);
        0
    })
}

/// Takes whole `seconds` off the birth times of records `from..to`, which moves the time that
/// they count from, and marks them for the next frame's upload.
#[wasm_bindgen(js_name = shiftParticleRecords)]
pub fn shift_particle_records(id: u32, from: u32, to: u32, seconds: u32) -> u32 {
    with_engine(|e| {
        e.renderer
            .settings_mut()
            .particles_mut()
            .shift_records(id, from, to, seconds);
        0
    })
}

/// Makes room for a particle system's emitter block of `floats` numbers and returns its address,
/// or 0 for no such system or when the memory cannot grow. The sketch writes the emitter's
/// settings into the block and calls `configureParticleEmitter` once, then writes the frame's
/// numbers and calls `emitParticleFrame` in every frame.
#[wasm_bindgen(js_name = particleEmitterBlock)]
pub fn particle_emitter_block(id: u32, floats: u32) -> u32 {
    value_with_engine(|e| {
        let address = e
            .renderer
            .settings_mut()
            .particles_mut()
            .emitter_block(id, floats as usize);
        if address == 0 {
            Err(out_of_memory(u64::from(floats) * 8))
        } else {
            Ok(address)
        }
    })
}

/// Reads a particle system's emitter settings from its block, which the sketch wrote, and starts
/// its births and its time base again.
#[wasm_bindgen(js_name = configureParticleEmitter)]
pub fn configure_particle_emitter(id: u32) -> u32 {
    with_engine(|e| {
        e.renderer
            .settings_mut()
            .particles_mut()
            .configure_emitter(id);
        0
    })
}

/// The address of a particle system's sub-emitter inverse world matrices, 16 numbers each, or 0
/// for none. The sketch writes them for the frame's events.
#[wasm_bindgen(js_name = particleSubMatrices)]
pub fn particle_sub_matrices(id: u32) -> u32 {
    value_with_engine(|e| Ok(e.renderer.settings().particles().emitter_sub_matrices(id)))
}

/// Emits the births of a particle system's frame, fires the sub-emitters that fall due by its
/// end, and moves its time base when the time calls for it. The sketch writes the frame's numbers
/// into the emitter block first.
#[wasm_bindgen(js_name = emitParticleFrame)]
pub fn emit_particle_frame(id: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().particles_mut().emit_frame(id);
        // The lights that its particles carry move with them.
        let particles = e.renderer.settings().particles();
        particles.move_lights(id, &mut e.scene, &mut e.lights);
        0
    })
}

/// Starts the list of the lights that a system's particles carry again, with room for `count`, and
/// returns 1.
#[wasm_bindgen(js_name = clearParticleLights)]
pub fn clear_particle_lights(id: u32, count: u32) -> u32 {
    value_with_engine(|e| {
        let table = e.renderer.settings_mut().particles_mut();
        table
            .clear_lights(id, count as usize)
            .map(|()| 1)
            .map_err(|_| out_of_memory(u64::from(count) * 8))
    })
}

/// Adds the light in row `light`, whose object is `object`, to those that a system's particles
/// carry.
#[wasm_bindgen(js_name = addParticleLight)]
pub fn add_particle_light(id: u32, light: u32, object: u32) -> u32 {
    with_engine(|e| {
        let table = e.renderer.settings_mut().particles_mut();
        table.add_light(id, light, Handle::from_raw(object));
        0
    })
}

/// Emits `count` particles of a system at once, at the place and velocity in its emitter block,
/// and plans their sub-emitter events.
#[wasm_bindgen(js_name = burstParticles)]
pub fn burst_particles(id: u32, count: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().particles_mut().burst(id, count);
        0
    })
}

/// Makes a draw of `vertices` vertices for each of `instances` copies for the object in scene slot
/// `slot`, whose material is a full shader of the sketch's that makes its vertices from the vertex
/// and instance indices, and returns its id: 0 when the scene holds the most draws already. No mesh
/// data and no per-instance data reach the GPU.
#[wasm_bindgen(js_name = createVertexDraw)]
pub fn create_vertex_draw(slot: u32, vertices: u32, instances: u32) -> u32 {
    value_with_engine(|e| {
        e.renderer
            .settings_mut()
            .vertex_draws_mut()
            .create(slot, vertices, instances)
            .map_err(|_| out_of_memory(0))
    })
}

/// Forgets a draw that makes its vertices from a vertex count. Its object draws nothing from then
/// on.
#[wasm_bindgen(js_name = destroyVertexDraw)]
pub fn destroy_vertex_draw(id: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().vertex_draws_mut().destroy(id);
        0
    })
}

/// Sets the vertices of one shape and the number of its copies for a draw that makes its own
/// vertices. A frame reads them, so the change uploads nothing.
#[wasm_bindgen(js_name = setVertexDrawCounts)]
pub fn set_vertex_draw_counts(id: u32, vertices: u32, instances: u32) -> u32 {
    with_engine(|e| {
        e.renderer
            .settings_mut()
            .vertex_draws_mut()
            .set_counts(id, vertices, instances);
        0
    })
}

/// Makes a draw of at most `capacity` instances for the object in scene slot `slot`, whose
/// instance count the GPU writes, and returns its id: 0 when the scene holds the most such draws
/// already.
#[wasm_bindgen(js_name = createFeatureInstances)]
pub fn create_feature_instances(slot: u32, capacity: u32) -> u32 {
    value_with_engine(|e| {
        // The draw gets a bucket of its own, so the layout is rebuilt for the frame after it.
        e.structure_changed = true;
        e.renderer
            .settings_mut()
            .feature_instances_mut()
            .create(slot, capacity)
            .map_err(|_| out_of_memory(0))
    })
}

/// Forgets a draw whose instance count the GPU writes. Its object draws nothing from then on.
#[wasm_bindgen(js_name = destroyFeatureInstances)]
pub fn destroy_feature_instances(id: u32) -> u32 {
    with_engine(|e| {
        // The draw's bucket goes with it, so the layout is rebuilt for the frame after.
        e.structure_changed = true;
        e.renderer
            .settings_mut()
            .feature_instances_mut()
            .destroy(id);
        0
    })
}

/// Sets the count that a page without compute draws for a draw whose instance count the GPU
/// writes. The count word starts each frame from it.
#[wasm_bindgen(js_name = setFeatureInstanceCount)]
pub fn set_feature_instance_count(id: u32, count: u32) -> u32 {
    with_engine(|e| {
        e.renderer
            .settings_mut()
            .feature_instances_mut()
            .set_count(id, count);
        0
    })
}

/// Tells the engine whether the add-on's feature draws now, for a draw whose instance count the GPU
/// writes. A draw that is not ready records no draw, no conversion and no count copy.
#[wasm_bindgen(js_name = setFeatureInstanceReady)]
pub fn set_feature_instance_ready(id: u32, ready: bool) -> u32 {
    with_engine(|e| {
        u32::from(
            !e.renderer
                .settings_mut()
                .feature_instances_mut()
                .set_ready(id, ready),
        )
    })
}

/// The id of the per-instance buffer that a draw whose instance count the GPU writes reads.
#[wasm_bindgen(js_name = featureInstanceBuffer)]
pub fn feature_instance_buffer(id: u32) -> u32 {
    null3d_render::gpu_driven::feature_buffer_ids(id).0
}

/// The id of the count word that a draw whose instance count the GPU writes takes.
#[wasm_bindgen(js_name = featureInstanceCountBuffer)]
pub fn feature_instance_count_buffer(id: u32) -> u32 {
    null3d_render::gpu_driven::feature_buffer_ids(id).1
}

/// Writes `count` per-instance rows from `values` at row `start`, as the engine's instance
/// buffers hold them: three world-matrix rows, then the ids. Returns 0, or 1 for a draw that the
/// values do not fit.
#[wasm_bindgen(js_name = setFeatureInstanceRows)]
pub fn set_feature_instance_rows(id: u32, start: u32, count: u32, values: &[f32]) -> u32 {
    with_engine(|e| {
        u32::from(
            !e.renderer
                .settings_mut()
                .feature_instances_mut()
                .set_rows(id, values, start, count),
        )
    })
}

/// Turns each camera view's depth prepass on or off from the next frame on: the quality settings
/// set it, and the lowest quality tier turns it off on WebGL2. Ambient occlusion, contact shadows,
/// the bounce light and screen-space reflections still draw it while they run, as they read its
/// depth.
#[wasm_bindgen(js_name = setDepthPrepass)]
pub fn set_depth_prepass(on: bool) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_depth_prepass(on);
        0
    })
}

/// Lets particle systems with a soft fade fade near the surfaces behind them, which copies the
/// camera's opaque depth while one draws, or draws them with hard edges: the quality preset's soft
/// particles.
#[wasm_bindgen(js_name = setSoftParticles)]
pub fn set_soft_particles(on: bool) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().particles_mut().set_soft(on);
        0
    })
}

/// Turns depth of field on with its focus, aperture, focal length, largest blur, blades and focus
/// point from the post-processing values, or off, from the next frame on. The TypeScript API checks
/// the values.
#[wasm_bindgen(js_name = setDof)]
pub fn set_dof(on: bool) -> u32 {
    with_engine(|e| {
        use constants::post_value as place;
        let value = |at| e.post_value(at);
        let dof = on.then(|| Dof {
            focus_distance: value(place::DOF_FOCUS_DISTANCE),
            focus_point: (value(place::DOF_FOCUS_ON_POINT) > 0.0)
                .then(|| e.post_values3(place::DOF_FOCUS_POINT).map(f64::from)),
            aperture: value(place::DOF_APERTURE),
            focal_length: value(place::DOF_FOCAL_LENGTH),
            max_blur: value(place::DOF_MAX_BLUR),
            blades: value(place::DOF_BLADES) as u32,
        });
        e.renderer.settings_mut().set_dof(dof);
        0
    })
}

/// Turns motion blur on with its shutter and its longest streak from the post-processing values, or
/// off, from the next frame on. The TypeScript API checks the values.
#[wasm_bindgen(js_name = setMotionBlur)]
pub fn set_motion_blur(on: bool) -> u32 {
    with_engine(|e| {
        use constants::post_value as place;
        let blur = on.then(|| MotionBlur {
            shutter: e.post_value(place::MOTION_BLUR_SHUTTER),
            max_blur: e.post_value(place::MOTION_BLUR_MAX),
        });
        e.renderer.settings_mut().set_motion_blur(blur);
        0
    })
}

/// Sets the taps of motion blur's gather, which the quality settings set, from the next frame on:
/// one of 6, 10, 16 or 24, or 0, which draws no motion blur. Other counts take the next count up,
/// at most 24.
#[wasm_bindgen(js_name = setMotionBlurSamples)]
pub fn set_motion_blur_samples(samples: u32) -> u32 {
    with_engine(|e| {
        let samples = count_up(&motion_blur::SAMPLE_COUNTS, samples);
        e.renderer.settings_mut().set_motion_blur_samples(samples);
        0
    })
}

/// Says that the camera or the scene jumps before the next frame, so that frame draws no motion
/// blur, and temporal anti-aliasing starts its history again.
#[wasm_bindgen(js_name = cutPost)]
pub fn cut_post() -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().cut();
        0
    })
}

/// Turns automatic exposure on with its metering, percentiles, center weight, speeds, range and
/// compensation from the post-processing values, or off, from the next frame on. The TypeScript
/// API checks the values.
#[wasm_bindgen(js_name = setAutoExposure)]
pub fn set_auto_exposure(on: bool) -> u32 {
    with_engine(|e| {
        use constants::post_value as place;
        let value = |at| e.post_value(at);
        let auto_exposure = on.then(|| AutoExposure {
            metering: Metering::from_code(value(place::AUTO_EXPOSURE_METERING) as u32)
                .unwrap_or_default(),
            percentiles: [
                value(place::AUTO_EXPOSURE_PERCENTILES),
                value(place::AUTO_EXPOSURE_PERCENTILES + 1),
            ],
            center_weight: value(place::AUTO_EXPOSURE_CENTER_WEIGHT),
            speed_up: value(place::AUTO_EXPOSURE_SPEED_UP),
            speed_down: value(place::AUTO_EXPOSURE_SPEED_DOWN),
            min_ev: value(place::AUTO_EXPOSURE_MIN_EV),
            max_ev: value(place::AUTO_EXPOSURE_MAX_EV),
            compensation: value(place::AUTO_EXPOSURE_COMPENSATION),
        });
        e.renderer.settings_mut().set_auto_exposure(auto_exposure);
        0
    })
}

/// Turns local exposure on with the shares that dark and bright places keep from the
/// post-processing values, or off, from the next frame on. The TypeScript API checks the values.
#[wasm_bindgen(js_name = setLocalExposure)]
pub fn set_local_exposure(on: bool) -> u32 {
    with_engine(|e| {
        use constants::post_value as place;
        let local_exposure = on.then(|| LocalExposure {
            shadows: e.post_value(place::LOCAL_EXPOSURE_SHADOWS),
            highlights: e.post_value(place::LOCAL_EXPOSURE_HIGHLIGHTS),
        });
        e.renderer.settings_mut().set_local_exposure(local_exposure);
        0
    })
}

/// Turns temporal anti-aliasing on, or off with a `feedback` of 0, from the next
/// frame on. `feedback` is the history's share in thousandths, `jitter` moves the camera by the
/// sequence's sub-pixel offsets, `phone` picks the path whose reads cost less per pixel,
/// `reactive` names the transparency signals that lower the history, as bits, and `exposure`
/// scales the history by the frame's exposure ratio. `upscale` puts the temporal upscale in the
/// resolve's place, a trial: bit 1 turns it on, and bit 4 picks the levels of detail for the
/// smaller picture.
#[wasm_bindgen(js_name = setTaa)]
pub fn set_taa(
    feedback: u32,
    jitter: bool,
    phone: bool,
    reactive: u32,
    exposure: bool,
    upscale: u32,
) -> u32 {
    with_engine(|e| {
        let taa = (feedback > 0).then(|| null3d_render::taa::Taa {
            feedback: feedback.min(990) as f32 / 1000.0,
            jitter,
            phone,
            reactive: null3d_render::taa::Reactive(reactive as u8),
            exposure,
            upscale: (upscale & 1 != 0).then_some(null3d_render::taa::Upscale {
                small_levels: upscale & 4 != 0,
            }),
        });
        e.renderer.settings_mut().set_taa(taa);
        0
    })
}

/// Sets the meter of automatic exposure, which the quality settings set, from the next frame on:
/// 0 the downsample, 1 the histogram where the GPU path has compute shaders. Other codes keep the
/// meter as it was.
#[wasm_bindgen(js_name = setExposureMeter)]
pub fn set_exposure_meter(meter: u32) -> u32 {
    with_engine(|e| {
        if let Some(meter) = ExposureMeter::from_code(meter) {
            e.renderer.settings_mut().set_exposure_meter(meter);
        }
        0
    })
}

/// The first of `counts`, which rise, that is at least `asked`, or the last of them. 0 stays 0.
fn count_up(counts: &[u32], asked: u32) -> u32 {
    if asked == 0 {
        return 0;
    }
    let most = counts.last().copied().unwrap_or(0);
    counts
        .iter()
        .copied()
        .find(|&count| count >= asked)
        .unwrap_or(most)
}

/// Sets the taps of depth of field's gather, which the quality settings set, from the next frame
/// on: one of 16, 22, 43 or 71, or 0, which draws no depth of field. Other counts take the next
/// count up, at most 71.
#[wasm_bindgen(js_name = setDofTaps)]
pub fn set_dof_taps(taps: u32) -> u32 {
    with_engine(|e| {
        let taps = count_up(&dof::TAP_COUNTS, taps);
        e.renderer.settings_mut().set_dof_taps(taps);
        0
    })
}

/// Sets the taps of each step of the subsurface blur, which the quality settings set, from the
/// next frame on: one of 11, 17 or 25, or 0, which draws no blur and no skin pass. Other counts
/// take the next count up, at most 25.
#[wasm_bindgen(js_name = setSubsurfaceTaps)]
pub fn set_subsurface_taps(taps: u32) -> u32 {
    with_engine(|e| {
        let taps = count_up(&subsurface::TAP_COUNTS, taps);
        e.renderer.settings_mut().set_subsurface_taps(taps);
        0
    })
}

/// Turns ambient occlusion on with its settings from the post-processing values, or off, from the
/// next frame on. The TypeScript API checks the values.
#[wasm_bindgen(js_name = setAo)]
pub fn set_ao(on: bool) -> u32 {
    with_engine(|e| {
        let value = |place| e.post_value(place);
        use constants::post_value as v;
        let ao = on.then(|| Ao {
            radius: value(v::AO_RADIUS),
            thickness: value(v::AO_THICKNESS),
            distance_exponent: value(v::AO_DISTANCE_EXPONENT),
            distance_falloff: value(v::AO_DISTANCE_FALLOFF),
            scale: value(v::AO_SCALE),
            samples: value(v::AO_SAMPLES) as u32,
            intensity: value(v::AO_INTENSITY),
        });
        e.renderer.settings_mut().set_ao(ao);
        0
    })
}

/// Sets the size of ambient occlusion's targets, in thousandths of the render size each way, from
/// the next frame on: 0 draws none.
#[wasm_bindgen(js_name = setAoScale)]
pub fn set_ao_scale(thousandths: u32) -> u32 {
    with_engine(|e| {
        e.renderer
            .settings_mut()
            .set_ao_scale(thousandths as f32 / 1000.0);
        0
    })
}

/// Turns screen-space reflections on with their intensity, most distance, thickness and most
/// roughness from the post-processing values, or off, from the next frame on. The TypeScript API
/// checks the values.
#[wasm_bindgen(js_name = setSsr)]
pub fn set_ssr(on: bool) -> u32 {
    with_engine(|e| {
        let value = |place| e.post_value(place);
        use constants::post_value as v;
        let ssr = on.then(|| Ssr {
            intensity: value(v::SSR_INTENSITY),
            max_distance: value(v::SSR_MAX_DISTANCE),
            thickness: value(v::SSR_THICKNESS),
            max_roughness: value(v::SSR_MAX_ROUGHNESS),
        });
        e.renderer.settings_mut().set_ssr(ssr);
        0
    })
}

/// 1 when the frame recorded last draws with what the frame before it drew, as screen-space
/// reflections or bounce light read it, or when temporal anti-aliasing is on for the next frame,
/// whose record advances its history before its passes build, else 0. A frame that reads the frame
/// before must draw, and hold mode then records its frame twice.
#[wasm_bindgen(js_name = readsLastFrame)]
pub fn reads_last_frame() -> u32 {
    // SAFETY: as in `with_engine`.
    let engine = unsafe { (*ENGINE.0.get()).as_ref() };
    u32::from(engine.is_some_and(|e| e.renderer.reads_last_frame()))
}

/// Sets the size of screen-space reflections' grid, in thousandths of the render size each way,
/// and the most steps of their march, which the quality settings set, from the next frame on: a
/// size of 0 draws none.
#[wasm_bindgen(js_name = setSsrQuality)]
pub fn set_ssr_quality(thousandths: u32, steps: u32) -> u32 {
    with_engine(|e| {
        let settings = e.renderer.settings_mut();
        settings.set_ssr_scale(thousandths as f32 / 1000.0);
        settings.set_ssr_steps(steps);
        0
    })
}

/// Sets the rays that each texel of screen-space bounce light casts, from the quality settings,
/// from the next frame on: 0 draws none. The light draws on ambient occlusion's grid, and the
/// steps of each ray's march are the engine's default.
#[wasm_bindgen(js_name = setBounceRays)]
pub fn set_bounce_rays(rays: u32) -> u32 {
    with_engine(|e| {
        let settings = e.renderer.settings_mut();
        settings.set_bounce_rays(rays);
        0
    })
}

/// Sets the steps of each march of the main directional light's contact shadows, from the next
/// frame on: 0 draws none.
#[wasm_bindgen(js_name = setContactSteps)]
pub fn set_contact_steps(steps: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_contact_steps(steps);
        0
    })
}

/// Grades the canvas color with the color grading table in 3D texture `texture`, or with none
/// when `texture` is 0, from the next frame on. The post-processing values give its intensity, the
/// share of the graded color, and its domain, the colors that the table's first and last texels
/// along each axis stand for. The TypeScript API checks the values. Fails for a texture that is
/// not live.
#[wasm_bindgen(js_name = setLut)]
pub fn set_lut(texture: u32) -> u32 {
    with_engine(|e| {
        let intensity = e.post_value(constants::post_value::LUT_INTENSITY);
        let domain_min = e.post_values3(constants::post_value::LUT_DOMAIN_MIN);
        let domain_max = e.post_values3(constants::post_value::LUT_DOMAIN_MAX);
        let settings = e.renderer.settings_mut();
        let texture = match texture_or_none(settings, texture) {
            Ok(texture) => texture,
            Err(failure) => return failure,
        };
        let lut = (!texture.is_none()).then_some(Lut {
            texture,
            intensity,
            domain_min,
            domain_max,
        });
        settings.set_lut(lut);
        0
    })
}

/// Grades the canvas color with the built-in grading table in 3D texture `texture`, or with none
/// when `texture` is 0, from the next frame on. A job worker baked the sketch's grading values into
/// the table's texels. The TypeScript API checks the values. Fails for a texture that is not live.
#[wasm_bindgen(js_name = setGrade)]
pub fn set_grade(texture: u32) -> u32 {
    with_engine(|e| {
        let settings = e.renderer.settings_mut();
        let texture = match texture_or_none(settings, texture) {
            Ok(texture) => texture,
            Err(failure) => return failure,
        };
        settings.set_grade((!texture.is_none()).then_some(texture));
        0
    })
}

/// Lights the scene with the environment whose prefiltered light is cube texture `texture`, or
/// with none when `texture` is 0, from the next frame on. The environment's values give its
/// intensity, its rotation and the coefficients of its diffuse light. The TypeScript API checks the
/// values. Fails for a texture that is not live.
#[wasm_bindgen(js_name = setEnvironment)]
pub fn set_environment(texture: u32) -> u32 {
    with_engine(|e| {
        use constants::environment_value as at;
        let values = &e.environment_values;
        let value = |place: u32| values[place as usize];
        let rotation = std::array::from_fn(|k| value(at::ROTATION + k as u32));
        let sh = std::array::from_fn(|i| {
            std::array::from_fn(|c| value(at::SH + 3 * i as u32 + c as u32))
        });
        let intensity = value(at::INTENSITY);
        let settings = e.renderer.settings_mut();
        let texture = match texture_or_none(settings, texture) {
            Ok(texture) => texture,
            Err(failure) => return failure,
        };
        settings.set_environment((!texture.is_none()).then_some(Environment {
            texture,
            intensity,
            rotation,
            sh,
        }));
        0
    })
}

/// Lights the scene with the light probe grid whose coefficients are 3D texture `texture`, or with
/// none when `texture` is 0, from the next frame on. The grid's placement, spacing, counts, factor
/// and the share of the environment's diffuse light it takes come from the block that
/// `lightProbeValues` gives. The TypeScript API checks the values. Fails for a texture that is not
/// live, or not a 3D texture, which the frame's group could not bind.
#[wasm_bindgen(js_name = setLightProbeGrid)]
pub fn set_light_probe_grid(texture: u32) -> u32 {
    with_engine(|e| {
        use constants::light_probe_value as at;
        let values = &e.light_probe_values;
        let value = |place: u32| values[place as usize];
        let origin = std::array::from_fn(|k| value(at::ORIGIN + k as u32));
        let spacing = std::array::from_fn(|k| value(at::SPACING + k as u32));
        let counts = std::array::from_fn(|k| value(at::COUNTS + k as u32) as u32);
        let settings = e.renderer.settings_mut();
        let texture = match texture_or_none(settings, texture) {
            Ok(texture) => texture,
            Err(failure) => return failure,
        };
        if !texture.is_none() && !settings.textures().is_volume(texture) {
            return render_failure(render_detail::NOT_A_VOLUME, 0);
        }
        settings.set_probe_grid((!texture.is_none()).then_some(ProbeGrid {
            texture,
            origin,
            spacing,
            counts,
            intensity: value(at::INTENSITY),
            environment_weight: value(at::ENVIRONMENT_WEIGHT),
            live_bounce: value(at::LIVE_BOUNCE) > 0.0,
            lamp_intensity: value(at::LAMP_INTENSITY),
            later_bounces: value(at::LATER_BOUNCES) > 0.0,
            sees_sky: value(at::SEES_SKY) > 0.0,
        }));
        0
    })
}

/// Turns the vignette on with its intensity, size, falloff and roundness from the post-processing
/// values, or off, from the next frame on. The TypeScript API checks the values.
#[wasm_bindgen(js_name = setVignette)]
pub fn set_vignette(on: bool) -> u32 {
    with_engine(|e| {
        let vignette = on.then_some(Vignette {
            intensity: e.post_value(constants::post_value::VIGNETTE_INTENSITY),
            size: e.post_value(constants::post_value::VIGNETTE_SIZE),
            falloff: e.post_value(constants::post_value::VIGNETTE_FALLOFF),
            roundness: e.post_value(constants::post_value::VIGNETTE_ROUNDNESS),
        });
        e.renderer.settings_mut().set_vignette(vignette);
        0
    })
}

/// Turns the sharpening on with its strength from the post-processing values, or off, from the next
/// frame on. The TypeScript API checks the values.
#[wasm_bindgen(js_name = setSharpen)]
pub fn set_sharpen(on: bool) -> u32 {
    with_engine(|e| {
        let sharpen = on.then(|| e.post_value(constants::post_value::SHARPEN));
        e.renderer.settings_mut().set_sharpen(sharpen);
        0
    })
}

/// Turns outlines on with the line's colors and width from the post-processing values, or off, from
/// the next frame on. They draw around the objects whose outlined flag is set. The TypeScript API
/// checks the values.
#[wasm_bindgen(js_name = setOutline)]
pub fn set_outline(on: bool) -> u32 {
    with_engine(|e| {
        let outline = on.then(|| Outline {
            color: e.post_values3(constants::post_value::OUTLINE_COLOR),
            hidden_color: (e.post_value(constants::post_value::OUTLINE_HIDDEN) > 0.0)
                .then(|| e.post_values3(constants::post_value::OUTLINE_HIDDEN_COLOR)),
            width: e.post_value(constants::post_value::OUTLINE_WIDTH),
        });
        e.renderer.settings_mut().set_outline(outline);
        0
    })
}

/// Draws the scene into a target of format `scene_color` with anti-aliasing mode `antialias`, by
/// code, from the next frame on: the HDR color that an effect needs, on a device that started on
/// the 8-bit path. `truncates` says whether the device writes the packed small float format by
/// rounding toward zero, as the start-up probe measured. The next frame makes the targets and the
/// pipelines that draw into them again.
#[wasm_bindgen(js_name = setCanvasOutput)]
pub fn set_canvas_output(scene_color: u32, antialias: u32, truncates: bool) -> u32 {
    with_engine(|e| {
        e.renderer.set_canvas_output(
            SceneColor::from_format(scene_color)
                .rounding(truncates)
                .brightest(e.brightest),
            Antialias::from_code(antialias).unwrap_or_default(),
        );
        e.structure_changed = true;
        0
    })
}

/// Says whether the device draws the motion target, two half floats per pixel, with one sample,
/// and with MSAA's samples, as the page's test of its float targets found. Where it does not draw
/// it at the scene's samples, the motion debug view shows the camera's motion alone.
#[wasm_bindgen(js_name = allowMotion)]
pub fn allow_motion(one_sample: bool, multisampled: bool) -> u32 {
    with_engine(|e| {
        e.renderer.allow_motion(one_sample, multisampled);
        0
    })
}

/// 1 when the frame's passes read the motion since the frame before, as temporal anti-aliasing,
/// motion blur and the motion debug view do, so that hold mode draws the frame before the held one
/// first, else 0.
#[wasm_bindgen(js_name = holdsFrameBefore)]
pub fn holds_frame_before() -> u32 {
    value_with_engine(|e| Ok(u32::from(e.renderer.settings().motion_wanted())))
}

/// The texels on the short side of bloom's base, and the governor's halvings of it, from the
/// next frame on.
#[wasm_bindgen(js_name = setBloomChain)]
pub fn set_bloom_chain(size: u32, halvings: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_bloom_chain(size, halvings);
        0
    })
}

/// Lets materials with parallax draw it, or draws them with their displacement alone, as the
/// quality preset's `parallax` says, from the first frame on that has the pipelines for it.
#[wasm_bindgen(js_name = setParallax)]
pub fn set_parallax(on: bool) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_parallax(on);
        0
    })
}

/// Draws the blended surfaces in the camera's moment transparency layer, or back to front in the
/// transparent pass, from the next frame on, as the quality preset's `momentTransparency` says.
#[wasm_bindgen(js_name = setMomentTransparency)]
pub fn set_moment_transparency(on: bool) -> u32 {
    with_engine(|e| {
        if e.renderer.settings_mut().set_moment_transparency(on) {
            e.structure_changed = true;
        }
        0
    })
}

/// Turns software occlusion culling on or off from the next frame on, where the frame builder
/// culls on the CPU: objects with the occluder flag then hide what lies wholly behind them.
#[wasm_bindgen(js_name = setSoftwareOcclusion)]
pub fn set_software_occlusion(on: bool) -> u32 {
    with_engine(|e| {
        e.renderer.set_software_occlusion(on);
        0
    })
}

/// Notes the GPU's time for frame `frame`, from its submit to its completion, in microseconds, which
/// GPU occlusion culling's check compares with its passes on and off. Elsewhere it does nothing.
#[wasm_bindgen(js_name = gpuFrameTime)]
pub fn gpu_frame_time(frame: u32, micros: u32) -> u32 {
    with_engine(|e| {
        e.renderer.gpu_frame_time(frame, micros);
        0
    })
}

/// Notes that the thread that draws can never build the render pipeline `id`, as its shader file did
/// not load. The objects that need it then draw another way, where they can.
#[wasm_bindgen(js_name = pipelineLost)]
pub fn pipeline_lost(id: u32) -> u32 {
    with_engine(|e| {
        e.renderer.pipeline_lost(id);
        0
    })
}

/// Sets the control slot that GPU occlusion culling's reads of its counts raise. Nothing reads the
/// slot: the counts name their frame.
#[wasm_bindgen(js_name = setOcclusionReadSlot)]
pub fn set_occlusion_read_slot(slot: u32) -> u32 {
    with_engine(|e| {
        e.renderer.set_occlusion_read_slot(slot);
        0
    })
}

/// Holds GPU occlusion culling's passes on in every frame from the next one on, without its
/// check's trials, or lets the check judge them again. Elsewhere it does nothing.
#[wasm_bindgen(js_name = holdOcclusionCheck)]
pub fn hold_occlusion_check(held: bool) -> u32 {
    with_engine(|e| {
        e.renderer.hold_occlusion_check(held);
        0
    })
}

/// Notes that the page draws fixed frames, as hold mode and a replay do: their first
/// frame creates every pipeline that a later frame draws with, where a live start builds some
/// behind its first frame.
#[wasm_bindgen(js_name = setFixedFrames)]
pub fn set_fixed_frames(fixed: bool) -> u32 {
    with_engine(|e| {
        e.renderer.set_fixed_frames(fixed);
        0
    })
}

/// Readies the bounce light's measure while control slot `slot` is not 0, and has it count in run
/// `run`, from 1, each count raising the slot once it is in engine memory. A run of 0 counts
/// nothing, and a slot of 0 forgets the measure. The highest run has the light rest while it shows
/// nowhere, and the page then only takes each count.
#[wasm_bindgen(js_name = measureBounce)]
pub fn measure_bounce(run: u32, slot: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().measure_bounce(run, slot);
        0
    })
}

/// Takes the count of the bounce light's measure that came back, once the page saw its slot rise:
/// the texels that the light changes plus 1, or 0 when no count of the current run came back. The
/// texels that the count read go in the call values' first word.
#[wasm_bindgen(js_name = takeBounceMeasure)]
pub fn take_bounce_measure() -> u32 {
    with_engine(|e| match e.renderer.take_bounce_measure() {
        Some((counted, texels)) => {
            e.call_values[0] = f64::from(texels);
            counted.saturating_add(1)
        }
        None => 0,
    })
}

/// 1 while a count of the bounce light's measure is on its way back: a recorded frame counted, and
/// the page has not taken the count yet; else 0.
#[wasm_bindgen(js_name = bounceMeasurePending)]
pub fn bounce_measure_pending() -> u32 {
    with_engine(|e| u32::from(e.renderer.bounce_measure_pending()))
}

/// 1 when the camera's drawn objects changed as a whole since the bounce light's verdict marked
/// them, which then moves the mark; else 0. A `mark` of 1 moves the mark to the view as it stands
/// either way, as the verdict does once it measured the view. 0 before the first recorded frame.
#[wasm_bindgen(js_name = bounceViewChanged)]
pub fn bounce_view_changed(mark: u32) -> u32 {
    with_engine(|e| {
        let settings = e.renderer.settings();
        let Some((canvas, scale)) = settings.last_frame_size() else {
            return 0;
        };
        let parity = e.scene.parity();
        let Some(view) = settings.view_frame(ViewId::CAMERA, &e.scene, parity, canvas, scale)
        else {
            return 0;
        };
        u32::from(
            e.bounce_view
                .check(&e.scene, &e.batches, parity, &view, mark != 0),
        )
    })
}

/// A key of where the lights that give light stand and which way they point, in coarse steps,
/// from the frame that last ran, for the bounce light's verdict ([`LightTable::place_key`]).
#[wasm_bindgen(js_name = bounceLightPlaces)]
pub fn bounce_light_places() -> u32 {
    with_engine(|e| e.lights.place_key(&e.scene, e.scene.parity()))
}

/// 1 while a pipeline that a live start builds behind its first frame is not yet built or not yet
/// asked for, so frames still draw without it; 0 once every such pipeline is built.
#[wasm_bindgen(js_name = latePipelinesPending)]
pub fn late_pipelines_pending() -> u32 {
    with_engine(|e| u32::from(e.renderer.late_pipelines_pending()))
}

/// Sets the pixels that software occlusion culling's buffer holds about from the next frame on,
/// or 0 for the core's default, where the frame builder culls on the CPU.
#[wasm_bindgen(js_name = setOcclusionBuffer)]
pub fn set_occlusion_buffer(pixels: u32) -> u32 {
    with_engine(|e| {
        e.renderer.set_occlusion_buffer(pixels);
        0
    })
}

// Draws the source `kind` (`background_kind`) behind every object in the camera's view, with the
// background's values, or only the background color for `NONE`. A texture, an environment or a
// cube map is cube texture or texture `texture`, the physical sky's is its star map, a 3D texture,
// or 0 for none, and the analytic sky takes none. The TypeScript API checks the values. Fails for a
// texture that is not live, or a star map that is not a 3D texture.
/// Draws a background source behind every object, or none.
#[wasm_bindgen(js_name = setBackgroundSource)]
pub fn set_background_source(kind: u32, texture: u32) -> u32 {
    with_engine(|e| {
        use constants::background_value as at;
        let values = &e.background_values;
        let value = |place: u32| values[place as usize];
        let three = |place: u32| std::array::from_fn(|k| value(place + k as u32));
        let sky = sky_of(&values[..]);
        let atmosphere = atmosphere_of(&values[..]);
        let (intensity, blur, rotation) =
            (value(at::INTENSITY), value(at::BLUR), three(at::ROTATION));
        let turn = std::array::from_fn(|k| value(at::STAR_TURN + k as u32));
        let settings = e.renderer.settings_mut();
        let texture = match texture_or_none(settings, texture) {
            Ok(texture) => texture,
            Err(failure) => return failure,
        };
        use constants::background_kind as kind_of;
        let mapped = kind == kind_of::ATMOSPHERE && !texture.is_none();
        if mapped && !settings.textures().is_volume(texture) {
            return render_failure(render_detail::NOT_A_VOLUME, 0);
        }
        let source = match kind {
            kind_of::TEXTURE => Some(BackgroundSource::Texture(texture)),
            kind_of::ENVIRONMENT => Some(BackgroundSource::Environment(texture)),
            kind_of::CUBEMAP => Some(BackgroundSource::Cubemap(texture)),
            kind_of::SKY => Some(BackgroundSource::Sky(sky)),
            kind_of::ATMOSPHERE => Some(BackgroundSource::Atmosphere(atmosphere)),
            _ => None,
        };
        let draws = source.filter(|source| {
            matches!(
                source,
                BackgroundSource::Sky(_) | BackgroundSource::Atmosphere(_)
            ) || !texture.is_none()
        });
        settings.set_background_source(draws.map(|source| Background {
            source,
            intensity,
            blur,
            rotation,
            sun_visibility: 1.0,
        }));
        settings.set_star_map(mapped.then_some(StarMap { texture, turn }));
        0
    })
}

/// Draws layer `template` over the background from the next frame on, with its share of the sun
/// that it hides, its opacity, and the seconds `refresh` between the captures that the sky's
/// environment map makes of it. `map` is the same WGSL built into the shader that fills that map's
/// cube faces, so its reflections and the light taken from it hold the layer too. Removes the layer
/// for `template` 0. The TypeScript API checks the values.
#[wasm_bindgen(js_name = setSkyLayer)]
pub fn set_sky_layer(
    template: u32,
    map: u32,
    sun: f32,
    opacity: f32,
    refresh: f32,
    slot: u32,
) -> u32 {
    with_engine(|e| {
        let layer = (template != 0).then_some(SkyLayer {
            template,
            map,
            opacity: opacity.clamp(0.0, 1.0),
            sun: sun.clamp(0.0, 1.0),
            refresh: refresh.max(0.0),
        });
        e.renderer.settings_mut().set_sky_layer(layer, slot);
        0
    })
}

/// The sky's settings in the background's values.
fn sky_of(values: &[f32]) -> Sky {
    use constants::background_value as at;
    let value = |place: u32| values[place as usize];
    Sky {
        sun_position: std::array::from_fn(|k| value(at::SUN_POSITION + k as u32)),
        turbidity: value(at::TURBIDITY),
        rayleigh: value(at::RAYLEIGH),
        mie_coefficient: value(at::MIE_COEFFICIENT),
        mie_directional_g: value(at::MIE_DIRECTIONAL_G),
        cloud_scale: value(at::CLOUD_SCALE),
        cloud_speed: value(at::CLOUD_SPEED),
        cloud_coverage: value(at::CLOUD_COVERAGE),
        cloud_density: value(at::CLOUD_DENSITY),
        cloud_elevation: value(at::CLOUD_ELEVATION),
        time: value(at::TIME),
        sun_disc: value(at::SUN_DISC) > 0.0,
        // A page's own sky keeps the disc of three.js.
        disc_focus: 1.0,
        second_sun_position: std::array::from_fn(|k| value(at::SECOND_SUN_POSITION + k as u32)),
        second_sky_weight: value(at::SECOND_SKY_WEIGHT),
    }
}

/// The physical sky's settings in the background's values. Layered clouds draw in place of the
/// flat keys' clouds, so the sky then has no flat cover.
fn atmosphere_of(values: &[f32]) -> Atmosphere {
    use constants::background_value as at;
    let value = |place: u32| values[place as usize];
    let three = |place: u32| std::array::from_fn(|k| value(place + k as u32));
    let clouds = cloud_layers_of(values);
    Atmosphere {
        sun_position: three(at::SUN_POSITION),
        sun_intensity: value(at::SUN_INTENSITY),
        sun_disc: value(at::SUN_DISC) > 0.0,
        rayleigh: value(at::RAYLEIGH),
        haze: value(at::HAZE),
        ozone: value(at::OZONE),
        mie_directional_g: value(at::MIE_DIRECTIONAL_G),
        ground_albedo: value(at::GROUND_ALBEDO),
        altitude: value(at::ALTITUDE),
        meters_per_unit: value(at::METERS_PER_UNIT),
        aerial_perspective: value(at::AERIAL_PERSPECTIVE),
        cloud_scale: value(at::CLOUD_SCALE),
        cloud_speed: value(at::CLOUD_SPEED),
        cloud_coverage: if clouds.on {
            0.0
        } else {
            value(at::CLOUD_COVERAGE)
        },
        cloud_density: value(at::CLOUD_DENSITY),
        cloud_elevation: value(at::CLOUD_ELEVATION),
        time: value(at::TIME),
        moon_position: three(at::MOON_POSITION),
        moon_intensity: value(at::MOON_INTENSITY),
        stars: value(at::STARS),
        clouds,
    }
}

/// The physical sky's layered clouds in the background's values. TypeScript writes every layer's
/// values, the defaults of its kind included, and checks their ranges.
fn cloud_layers_of(values: &[f32]) -> CloudLayers {
    use constants::background_value as at;
    use constants::cloud_layer_value as layer;
    let value = |place: u32| values[place as usize];
    let mut layers = [CloudLayer::default(); MOST_LAYERS];
    for (k, out) in layers.iter_mut().enumerate() {
        let first = at::CLOUD_LAYERS + k as u32 * layer::COUNT;
        let of = |place: u32| value(first + place);
        *out = CloudLayer {
            kind: CloudKind::of(of(layer::KIND) as u32),
            base: of(layer::BASE),
            thickness: of(layer::THICKNESS),
            coverage: of(layer::COVERAGE),
            density: of(layer::DENSITY),
            size: of(layer::SIZE),
            towers: of(layer::TOWERS),
            top: of(layer::TOP),
            lifetime: of(layer::LIFETIME),
            opacity: of(layer::OPACITY),
        };
    }
    CloudLayers {
        on: value(at::CLOUD_LAYERED) > 0.0,
        count: (value(at::CLOUD_LAYER_COUNT) as u32).min(MOST_LAYERS as u32),
        wind: value(at::CLOUD_WIND),
        wind_direction: value(at::CLOUD_WIND_DIRECTION),
        wind_offset: value(at::CLOUD_WIND_OFFSET),
        boil: value(at::CLOUD_BOIL),
        growth: value(at::CLOUD_GROWTH),
        variety: value(at::CLOUD_VARIETY),
        definition: value(at::CLOUD_DEFINITION),
        seed: value(at::CLOUD_SEED) as u32,
        layers,
    }
}

/// Sets the height map of the terrain's far sun shadow from `heights`, row by row from the ground's
/// low z corner: `size` meters along each side centered on the origin, `resolution` samples along
/// each side, and the share `intensity` of the shadow that the sun draws. The TypeScript API checks
/// the values. Returns 1 when the map does not fit the height layer.
#[wasm_bindgen(js_name = setHeightMap)]
pub fn set_height_map(size: f32, resolution: u32, intensity: f32, heights: &[f32]) -> u32 {
    with_engine(|e| {
        let map = null3d_render::land_shadow::HeightMap {
            size,
            resolution,
            intensity,
        };
        u32::from(!e.renderer.settings_mut().set_height_map(Some(map), heights))
    })
}

/// Clears the height map of the terrain's far sun shadow.
#[wasm_bindgen(js_name = clearHeightMap)]
pub fn clear_height_map() -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_height_map(None, &[]);
        0
    })
}

/// Draws the physical sky while `on`, else the analytic sky in its place, from the next frame on,
/// as the quality settings choose.
#[wasm_bindgen(js_name = setPhysicalSky)]
pub fn set_physical_sky(on: bool) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_physical_sky(on);
        0
    })
}

/// Sets the steps of each ray of the sky's volumetric cloud tier, from the next frame on: 0 draws
/// the flat layer, as the lighter presets do.
#[wasm_bindgen(js_name = setCloudSteps)]
pub fn set_cloud_steps(steps: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_cloud_steps(steps);
        0
    })
}

/// Keeps the physical sky's tables and the cloud noise field on the GPU while `keep`, in frames
/// that draw neither; else the first such frame frees them.
#[wasm_bindgen(js_name = setKeepSkyTiers)]
pub fn set_keep_sky_tiers(keep: bool) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_keep_sky_tiers(keep);
        0
    })
}

/// Says whether the next frame builds the pipelines of another quality preset ahead (`ahead`), and
/// whether such builds stall the frames (`stalled`), so that the thread that draws holds them. Read
/// the stall after the newest built frame, which `recordFrame` takes: a frame then never counts a
/// held pipeline as built. Both stay until the next call.
#[wasm_bindgen(js_name = setBuildsAhead)]
pub fn set_builds_ahead(ahead: bool, stalled: bool) -> u32 {
    with_engine(|e| {
        e.renderer
            .settings_mut()
            .set_builds_ahead(BuildsAhead { ahead, stalled });
        0
    })
}

// Makes cube texture `texture`, which a generator fills, a sky map: an environment map of the
// scene's sky, which fills in the first frame after the generator ran and refreshes over the next
// frames, one of its `stages` stages a frame, whenever the sky moves past a step that shows: half
// a degree of its sun, a fiftieth of a color value, or a tenth of a cell of its clouds. A sky that
// comes to rest fills once more, exactly. Before the scene's first sky background, the maps show
// the sky of the background's values, which TypeScript writes first. Fails for a texture that is
// not live.
/// Makes a generated cube texture a map of the scene's sky. `capture` is the stage at which the map
/// captures the light that a sky layer over it gives, which the page places a stage or two before
/// the last, so that the read lands before the levels that the last stage publishes.
#[wasm_bindgen(js_name = addSkyMap)]
pub fn add_sky_map(texture: u32, stages: u32, capture: u32) -> u32 {
    with_engine(|e| {
        let sky = sky_of(&e.background_values[..]);
        let settings = e.renderer.settings_mut();
        let texture = match texture_or_none(settings, texture) {
            Ok(texture) => texture,
            Err(failure) => return failure,
        };
        if texture.is_none() {
            return 0;
        }
        let maps = settings.sky_maps_mut();
        if maps.sky().is_none() {
            maps.set_sky(MapSky::analytic(sky));
        }
        maps.add(texture, stages, capture);
        0
    })
}

// Sets reflection probe `slot`, from 0, adding it when the slot is empty (decision record D-149):
// its box from the low corner to the high one, the point it captures from, its blend distance and
// intensity, its flags (`constants::probe_flag`), the layers its captures draw and its priority.
// Positions are in the world, in 64-bit floats. The first probe adds the six capture views, and
// fails with TOO_MANY_VIEWS when the view list has no room for them.
/// Sets a reflection probe.
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = setReflectionProbe)]
pub fn set_reflection_probe(
    slot: u32,
    low_x: f64,
    low_y: f64,
    low_z: f64,
    high_x: f64,
    high_y: f64,
    high_z: f64,
    capture_x: f64,
    capture_y: f64,
    capture_z: f64,
    blend: f32,
    intensity: f32,
    flags: u32,
    layers: u32,
    priority: f32,
) -> u32 {
    with_engine(|e| {
        let settings = ProbeSettings {
            low: [low_x, low_y, low_z],
            high: [high_x, high_y, high_z],
            capture: [capture_x, capture_y, capture_z],
            blend,
            intensity,
            box_projection: flags & constants::probe_flag::BOX_PROJECTION != 0,
            always: flags & constants::probe_flag::ALWAYS != 0,
            layers,
            priority,
        };
        match e.renderer.settings_mut().set_probe(slot as usize, settings) {
            Ok(()) => 0,
            Err(_) => render_failure(render_detail::TOO_MANY_VIEWS, MAX_VIEWS as u32),
        }
    })
}

// Removes reflection probe `slot`. The last probe takes the capture views with it.
/// Removes a reflection probe.
#[wasm_bindgen(js_name = removeReflectionProbe)]
pub fn remove_reflection_probe(slot: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().remove_probe(slot as usize);
        0
    })
}

// Makes reflection probe `slot` capture the scene again, in a frame soon.
/// Makes a reflection probe capture again.
#[wasm_bindgen(js_name = captureReflectionProbe)]
pub fn capture_reflection_probe(slot: u32) -> u32 {
    with_engine(|e| {
        e.renderer
            .settings_mut()
            .probes_mut()
            .capture(slot as usize);
        0
    })
}

// Sets the texels across each reflection probe map's largest level, 128, 256 or 512, from the
// next frame on: the quality preset's probe size. A new size captures every probe again.
/// Sets the size of reflection probes' maps.
#[wasm_bindgen(js_name = setProbeSize)]
pub fn set_probe_size(size: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_probe_size(size);
        0
    })
}

/// Sets how the clouds shade the scene, from the next frame on, from the background's values. With
/// `own`, the cloud layers among those values cast the shadows, in the place of the sky's. The
/// TypeScript API checks the values.
#[wasm_bindgen(js_name = setCloudShadows)]
pub fn set_cloud_shadows(own: bool) -> u32 {
    with_engine(|e| {
        let values = &e.background_values[..];
        let shade = constants::background_value::SHADE as usize;
        let [intensity, distance, height, time] = std::array::from_fn(|k| values[shade + k]);
        let shadows = (intensity >= 0.0).then(|| CloudShadows {
            intensity,
            distance,
            height,
            own: own.then(|| (cloud_layers_of(values), time)),
        });
        e.renderer.settings_mut().set_cloud_shadows(shadows);
        0
    })
}

// Returns 1 while a reflection probe waits for its first capture or for a capture that a recapture
// asked for, and 0 otherwise. A frame that skips its draws would lose that capture.
/// True while a reflection probe waits for its first capture or for one that a recapture asked for.
#[wasm_bindgen(js_name = probesWaiting)]
pub fn probes_waiting() -> u32 {
    with_engine(|e| u32::from(e.renderer.settings().probes().waiting()))
}

/// True while a light's picture waits for its texture's texels to be copied.
#[wasm_bindgen(js_name = lightImagesWaiting)]
pub fn light_images_waiting() -> u32 {
    with_engine(|e| {
        u32::from(
            e.renderer
                .settings()
                .light_tables()
                .texture_images_waiting(),
        )
    })
}

// Returns the image id under which TypeScript sends the generator that runs each probe's filter,
// once: the thread that draws keeps the generator for the page's life. Probes capture once it holds
// it.
/// Takes the id of the reflection probes' generator.
#[wasm_bindgen(js_name = probeGenerator)]
pub fn probe_generator() -> u32 {
    value_with_engine(|e| {
        let settings = e.renderer.settings_mut();
        if let Some(id) = settings.probes().generator() {
            return Ok(id);
        }
        let id = settings.textures_mut().take_image_id();
        settings.probes_mut().set_generator(id);
        Ok(id)
    })
}

/// Draws the scene with a debug view (`debug_view::code`), or with its materials with `LIT`, from
/// the next frame on. A change rebuilds the draw tables. The TypeScript API checks the code, so an
/// unknown one keeps the view as it was.
#[wasm_bindgen(js_name = setDebugView)]
pub fn set_debug_view(view: u32) -> u32 {
    with_engine(|e| {
        if let Some(view) = DebugView::from_code(view)
            && e.renderer.settings_mut().set_debug_view(view)
        {
            e.structure_changed = true;
        }
        0
    })
}

/// Sets what the debug switches force in the material rows that the GPU reads
/// (`debug_view::row_switch` bits), from the next frame on, for every material, those made later
/// too. 0 uploads the rows as the sketch set them again.
#[wasm_bindgen(js_name = setDebugRows)]
pub fn set_debug_rows(code: u32) -> u32 {
    with_engine(|e| {
        e.renderer
            .settings_mut()
            .set_row_switches(RowSwitches::from_code(code));
        0
    })
}

/// Draws every mesh of the main pass with the material whose id is `material` in place of its own,
/// or with its own materials with 0, from the next frame on. A change rebuilds the draw tables.
#[wasm_bindgen(js_name = setOverrideMaterial)]
pub fn set_override_material(material: u32) -> u32 {
    value_with_engine(|e| {
        // An id that no live material has, as a material of another engine's table, is rejected
        // before the override draws every mesh with nothing.
        if e.renderer
            .settings_mut()
            .set_override_material(material)
            .map_err(material_failure)?
        {
            e.structure_changed = true;
        }
        Ok(0)
    })
}

/// The scene's fog: its curve (`constants::fog_curve`), or no fog. The call values give its linear
/// color, the density of exponential and exponential squared fog, the near and far distances of
/// linear fog, the height where the fog has that density, its height falloff, its sun glow, the
/// glow's exponent, the background's share of the fog, and 1 when the fog takes the sky's color in
/// place of its own.
#[wasm_bindgen(js_name = setFog)]
pub fn set_fog(curve: u32) -> u32 {
    with_engine(|e| {
        let [r, g, b, values @ ..]: [f32; 12] = e.call_values();
        let fog = Fog::from_code(curve, [r, g, b], values);
        e.renderer.settings_mut().set_fog(fog);
        0
    })
}

/// Turns the volumetric fog on, or off, from the next frame on: the light of the sun and the point
/// and spot lights that the scene's fog scatters toward the camera, through their shadows. The call
/// values give how much light the fog scatters, Henyey-Greenstein's anisotropy, the distance that
/// its grid reaches, and the fog's density. The TypeScript API checks the values.
#[wasm_bindgen(js_name = setFogVolume)]
pub fn set_fog_volume(on: bool) -> u32 {
    with_engine(|e| {
        let [intensity, anisotropy, distance, density]: [f32; 4] = e.call_values();
        let volumetric = on.then_some(Volumetric {
            intensity,
            anisotropy,
            distance,
            density,
        });
        e.renderer.settings_mut().set_fog_volume(volumetric);
        0
    })
}

/// Sets the scene's local fog volumes, from the next frame on: boxes that add density and tinted
/// scattering to the volumetric fog inside them. The count and the volumes come from the block
/// that `fogVolumeValues` gives. The TypeScript API checks the values.
#[wasm_bindgen(js_name = setFogVolumes)]
pub fn set_fog_volumes(count: u32) -> u32 {
    with_engine(|e| {
        use constants::fog_volume_value as at;
        let values = &e.fog_volume_values;
        let count = count.min(at::MAX) as usize;
        let value = |k: usize| values[k];
        let volumes = std::array::from_fn(|k| {
            if k >= count {
                return LocalFog::default();
            }
            let a = 1 + k * at::STRIDE as usize;
            LocalFog {
                center: [value(a), value(a + 1), value(a + 2)],
                density: value(a + 3).max(0.0),
                half: [
                    value(a + 4).max(0.0),
                    value(a + 5).max(0.0),
                    value(a + 6).max(0.0),
                ],
                softness: value(a + 7).max(0.0),
                color: [value(a + 8), value(a + 9), value(a + 10)],
                noise: value(a + 11).clamp(0.0, 1.0),
                noise_scale: value(a + 12).max(1e-6),
                drift: [value(a + 13), value(a + 14), value(a + 15)],
            }
        });
        e.renderer
            .settings_mut()
            .set_fog_local_volumes(LocalFogSet {
                count: count as u8,
                volumes,
            });
        0
    })
}

/// Sets the slices of the volumetric fog's grid, which the quality settings set, from the next
/// frame on: one of 32, 64 or 96, or 0, which draws no volumetric fog. Other counts take the next
/// count up, at most 96.
#[wasm_bindgen(js_name = setFogSlices)]
pub fn set_fog_slices(slices: u32) -> u32 {
    with_engine(|e| {
        let counts = fog_volume::SLICE_COUNTS;
        let slices = match slices {
            0 => 0,
            _ => counts
                .into_iter()
                .find(|&count| count >= slices)
                .unwrap_or(counts[counts.len() - 1]),
        };
        e.renderer.settings_mut().set_fog_slices(slices);
        0
    })
}

/// Sets the frame-budget governor's halvings of the slices that each frame draws of the
/// volumetric fog's grid, from the next frame on. A halving makes no GPU object.
#[wasm_bindgen(js_name = setFogHalvings)]
pub fn set_fog_halvings(halvings: u32) -> u32 {
    with_engine(|e| {
        e.renderer.settings_mut().set_fog_halvings(halvings);
        0
    })
}

// --- Animation ---
//
// Skeletons and clips come in through the staging words. The sketch thread writes each animated
// instance's sample slots (clip, time and weight) into the table's arrays, and `updateAnimations`
// writes every instance's skinning matrices on the job workers. Ids that these calls return are
// the table's ids plus one, so that 0 can mean a failure.

/// The failure of animation data, as an E1218 or a core error.
fn animation_failure(error: AnimationError) -> u32 {
    let (problem, at) = match error {
        AnimationError::Core(error) => return core_failure(error),
        AnimationError::SkeletonInUse { instance } => return fail(codes::IN_USE, [1, instance]),
        AnimationError::Joints { joints } => (animation_problem::JOINTS, joints),
        AnimationError::Parent { joint, .. } => (animation_problem::PARENT, joint),
        AnimationError::Length { array, .. } => (animation_problem::LENGTH, array),
        AnimationError::NotFinite { at } => (animation_problem::NOT_FINITE, at),
        AnimationError::Keys { keys } => (animation_problem::KEYS, keys),
        AnimationError::UnknownSkeleton { skeleton } => {
            (animation_problem::UNKNOWN_SKELETON, skeleton)
        }
        AnimationError::WrongSkeleton { clip_joints, .. } => {
            (animation_problem::WRONG_SKELETON, clip_joints)
        }
        AnimationError::Track { track, problem } => {
            (animation_problem::TRACK + problem as u32, track)
        }
        AnimationError::Events { event } => (animation_problem::EVENTS, event),
        AnimationError::Mask { joint } => (animation_problem::MASK, joint),
        AnimationError::Play { option } => (animation_problem::PLAY, option),
        AnimationError::UnknownInstance { instance } => {
            (animation_problem::UNKNOWN_INSTANCE, instance)
        }
        AnimationError::UnknownClip { clip } => (animation_problem::UNKNOWN_CLIP, clip),
        AnimationError::Layer { layer } => (animation_problem::LAYER, layer),
        AnimationError::UnknownMask { mask } => (animation_problem::UNKNOWN_MASK, mask),
    };
    fail(codes::BAD_ANIMATION, [problem, at])
}

/// Runs `f` on the animation table, or fails with `NOT_READY` before `initAnimations`.
fn with_animations(f: impl FnOnce(&mut Animations, &mut Vec<u32>) -> Result<u32, u32>) -> u32 {
    value_with_engine(|e| match e.animations.as_mut() {
        Some(animations) => f(animations, &mut e.staging),
        None => Err(fail(codes::NOT_READY, [2, 0])),
    })
}

/// Runs `f` as `with_animations` does, with the engine's numbers for the next play
/// (`PLAY_ARGS`).
fn with_play_args(
    f: impl FnOnce(&mut Animations, &mut Vec<u32>, &[f32; play_arg::COUNT]) -> Result<u32, u32>,
) -> u32 {
    value_with_engine(|e| match e.animations.as_mut() {
        Some(animations) => f(animations, &mut e.staging, &e.play_args),
        None => Err(fail(codes::NOT_READY, [2, 0])),
    })
}

/// Creates the animation table for `instances` animated objects with `joints` joints in all, at
/// most as many as the joint texture's rows hold on every WebGL2 device.
#[wasm_bindgen(js_name = initAnimations)]
pub fn init_animations(instances: u32, joints: u32) -> u32 {
    let Some(jobs) = JOBS.get() else {
        return fail(codes::NOT_READY, [0, 0]);
    };
    with_engine(|e| {
        if e.animations.is_some() {
            return fail(codes::NOT_READY, [2, 1]);
        }
        if let Err(error) = skinning::check_table_joints(joints) {
            return core_failure(error);
        }
        match Animations::new(jobs, instances, joints) {
            Ok(animations) => {
                e.animations = Some(animations);
                0
            }
            Err(error) => animation_failure(error),
        }
    })
}

/// Makes room for `words` staging words of animation data and returns their address.
#[wasm_bindgen(js_name = animationStaging)]
pub fn animation_staging(words: u32) -> u32 {
    value_with_engine(|e| reserve_staging(e, words))
}

// The staging words hold each joint's parent, then its rest pose (`REST_FLOATS` floats), then its
// inverse bind matrix (12 floats, row-major 3 × 4).
/// Creates a skeleton of `joints` joints from the staging words; returns its id plus one.
#[wasm_bindgen(js_name = createSkeleton)]
pub fn create_skeleton(joints: u32) -> u32 {
    with_animations(|animations, staging| {
        let staged = std::mem::take(staging);
        // Past the joint limit, the skeleton refuses the count before any length matters.
        let n = (joints as usize).min(MAX_JOINTS as usize + 1);
        let rest_end = n + n * REST_FLOATS;
        let end = (rest_end + n * MATRIX_FLOATS).min(staged.len());
        let floats = as_floats(&staged);
        let skeleton = Skeleton::new(
            &staged[..n.min(end)],
            &floats[n.min(end)..rest_end.min(end)],
            &floats[rest_end.min(end)..end],
        )
        .map_err(animation_failure)?;
        let id = animations
            .add_skeleton(skeleton)
            .map_err(animation_failure)?;
        Ok(id + 1)
    })
}

// The staging words hold `tracks` headers of `TRACK_WORDS` words (joint, channel, interpolation,
// key count), then each track's key times and values as floats, track after track. The clip is
// resampled at `rate` keys per second (`resample`).
/// Creates a clip for `skeleton` from the staging words; returns its id plus one.
#[wasm_bindgen(js_name = createClip)]
pub fn create_clip(skeleton: u32, tracks: u32, rate: f32) -> u32 {
    with_animations(|animations, staging| {
        let staged = std::mem::take(staging);
        let id = skeleton.wrapping_sub(1);
        let clip = {
            let target = animations
                .skeleton(id)
                .ok_or(AnimationError::UnknownSkeleton { skeleton: id })
                .map_err(animation_failure)?;
            let sources = staged_tracks(&staged, tracks as usize).map_err(animation_failure)?;
            resample(target, &sources, rate).map_err(animation_failure)?
        };
        let clip = animations.add_clip(id, clip).map_err(animation_failure)?;
        Ok(clip + 1)
    })
}

/// A clip that a job worker resamples in the background: the staging words of `createClip`,
/// a copy of its skeleton, and the clip once it is built.
struct ClipJob {
    skeleton: Skeleton,
    words: Vec<u32>,
    tracks: u32,
    rate: f32,
    clip: OnceLock<Result<Clip, AnimationError>>,
}

impl ClipJob {
    fn run(&self) {
        let clip = staged_tracks(&self.words, self.tracks as usize)
            .and_then(|sources| resample(&self.skeleton, &sources, self.rate));
        // Only this job's one task sets the clip.
        let _ = self.clip.set(clip);
    }
}

/// The background task of a [`ClipJob`]: its argument is the address of the job's `Arc`, which
/// the task takes over.
fn run_clip_job(arg: u64, _: WorkerId) {
    // SAFETY: `create_clip_later` made the address with `Arc::into_raw` for this one task.
    let job = unsafe { Arc::from_raw(arg as usize as *const ClipJob) };
    job.run();
}

// The staging words are those of `createClip`. A job worker resamples the clip between frames, so
// no frame waits for it; `clipReady` then adds it to the skeleton. Without job workers, `clipReady`
// resamples it.
/// Starts resampling a clip for `skeleton` from the staging words; returns a ticket for
/// `clipReady`, plus one.
#[wasm_bindgen(js_name = createClipLater)]
pub fn create_clip_later(skeleton: u32, tracks: u32, rate: f32) -> u32 {
    let Some(jobs) = JOBS.get() else {
        return fail(codes::NOT_READY, [0, 0]);
    };
    value_with_engine(|e| {
        let Some(animations) = e.animations.as_ref() else {
            return Err(fail(codes::NOT_READY, [2, 0]));
        };
        let id = skeleton.wrapping_sub(1);
        let target = animations
            .skeleton(id)
            .ok_or(AnimationError::UnknownSkeleton { skeleton: id })
            .map_err(animation_failure)?;
        let job = Arc::new(ClipJob {
            skeleton: target.clone(),
            words: std::mem::take(&mut e.staging),
            tracks,
            rate,
            clip: OnceLock::new(),
        });
        let ticket = match e.clip_jobs.iter().position(Option::is_none) {
            Some(free) => free,
            None => {
                e.clip_jobs.push(None);
                e.clip_jobs.len() - 1
            }
        };
        let task = BackgroundTask {
            run: run_clip_job,
            arg: Arc::into_raw(Arc::clone(&job)) as usize as u64,
        };
        if jobs.worker_count() == 0 || jobs.spawn_background(task).is_err() {
            // No job worker would run it: `clipReady` resamples the clip on this thread.
            // SAFETY: the task was never queued, so its reference is still this one.
            drop(unsafe { Arc::from_raw(task.arg as usize as *const ClipJob) });
        }
        e.clip_jobs[ticket] = Some((id, job));
        Ok(ticket as u32 + 1)
    })
}

/// The clip of a `createClipLater` ticket: its id plus one once a job worker has resampled it,
/// [`CLIP_PENDING`] before that, or 0 for a failure. A ticket that gave an id or failed is spent.
#[wasm_bindgen(js_name = clipReady)]
pub fn clip_ready(ticket: u32) -> u32 {
    value_with_engine(|e| {
        let slot = ticket.wrapping_sub(1) as usize;
        let Some(Some((skeleton, job))) = e.clip_jobs.get(slot) else {
            return Err(fail(codes::NOT_READY, [2, 2]));
        };
        // A queued job's task holds a reference until it has run and let go.
        if Arc::strong_count(job) > 1 {
            return Ok(CLIP_PENDING);
        }
        // The job worker that resampled the clip may have put it in memory that it grew.
        refresh_memory();
        // A job that no task held runs here: without job workers, or with a full queue.
        if job.clip.get().is_none() {
            job.run();
        }
        let skeleton = *skeleton;
        let Some((_, job)) = e.clip_jobs[slot].take() else {
            unreachable!("the slot holds a job")
        };
        let Some(animations) = e.animations.as_mut() else {
            return Err(fail(codes::NOT_READY, [2, 0]));
        };
        let Ok(job) = Arc::try_unwrap(job) else {
            unreachable!("no task holds the job")
        };
        let Some(clip) = job.clip.into_inner() else {
            unreachable!("the job ran")
        };
        let clip = clip.map_err(animation_failure)?;
        let clip = animations
            .add_clip(skeleton, clip)
            .map_err(animation_failure)?;
        Ok(clip + 1)
    })
}

/// Removes `skeleton` with its clips and joint masks; their ids go to later ones. Fails while an
/// animated instance uses it. Clips of it that job workers still resample are dropped.
#[wasm_bindgen(js_name = destroySkeleton)]
pub fn destroy_skeleton(skeleton: u32) -> u32 {
    with_engine(|e| {
        let id = skeleton.wrapping_sub(1);
        let Some(animations) = e.animations.as_mut() else {
            return fail(codes::NOT_READY, [2, 0]);
        };
        if let Err(error) = animations.remove_skeleton(id) {
            return animation_failure(error);
        }
        for job in &mut e.clip_jobs {
            if job.as_ref().is_some_and(|(of, _)| *of == id) {
                *job = None;
            }
        }
        0
    })
}

/// Adds an animated instance of `skeleton` that moves the object of handle `object`; returns its
/// id plus one.
#[wasm_bindgen(js_name = createAnimatedInstance)]
pub fn create_animated_instance(skeleton: u32, object: u32) -> u32 {
    value_with_engine(|e| {
        let Some(animations) = e.animations.as_mut() else {
            return Err(fail(codes::NOT_READY, [2, 0]));
        };
        let skeleton = skeleton.wrapping_sub(1);
        let free_at = next_frame(next_frame(e.scene.frame()));
        make_room_for_instance(animations, skeleton, &mut e.retired_matrices, free_at)?;
        let instance = animations
            .add_instance(skeleton)
            .map_err(animation_failure)?;
        animations
            .set_object(instance, object)
            .map_err(animation_failure)?;
        Ok(instance + 1)
    })
}

/// Grows the animation table when it lacks room for one more instance of `skeleton`: it doubles
/// what it lacks, up to the joints that the joint texture holds. Every array of the table moves,
/// so the count of moves steps, whether the memory grew or the new arrays fit in free space. The
/// old matrix buffers go to `retired` until frame `free_at`, as a draw list that a thread still
/// replays may read them.
fn make_room_for_instance(
    animations: &mut Animations,
    skeleton: u32,
    retired: &mut Vec<(u32, [Box<[f32]>; 2])>,
    free_at: u32,
) -> Result<(), u32> {
    let Some((instances, joints)) = animations.growth_for(skeleton, skinning::MAX_TABLE_JOINTS)
    else {
        return Ok(());
    };
    retired
        .try_reserve(1)
        .map_err(|_| out_of_memory(size_of::<(u32, [Box<[f32]>; 2])>() as u64))?;
    let old = animations
        .try_grow(instances, joints)
        .map_err(animation_failure)?;
    retired.push((free_at, old));
    arrays_moved();
    Ok(())
}

/// The most animated instances that the animation table holds now, or 0 before it exists. The
/// table grows as instances need it, which moves its arrays.
#[wasm_bindgen(js_name = animationCapacity)]
pub fn animation_capacity() -> u32 {
    value_with_engine(|e| {
        Ok(e.animations
            .as_ref()
            .map_or(0, Animations::instance_capacity))
    })
}

/// Makes the table of joint overrides and look-at targets, once; returns 0.
#[wasm_bindgen(js_name = enableJointOverrides)]
pub fn enable_joint_overrides() -> u32 {
    with_animations(|animations, _| {
        enable_overrides(animations)?;
        Ok(0)
    })
}

/// Makes the table of joint overrides and look-at targets, once. Its arrays are new memory that
/// TypeScript views, so making them counts as a move.
fn enable_overrides(animations: &mut Animations) -> Result<(), u32> {
    if !animations.joint_overrides().is_empty() {
        return Ok(());
    }
    animations
        .enable_joint_overrides()
        .map_err(animation_failure)?;
    arrays_moved();
    Ok(())
}

/// Removes an animated instance; its id and joints go to later instances.
#[wasm_bindgen(js_name = removeAnimatedInstance)]
pub fn remove_animated_instance(instance: u32) -> u32 {
    with_animations(|animations, _| {
        animations
            .remove_instance(instance.wrapping_sub(1))
            .map_err(animation_failure)?;
        Ok(0)
    })
}

/// The clips that loading resampled at each frame, plus one: the others held keys on their frames
/// already, as the asset tool writes them, and were copied.
#[wasm_bindgen(js_name = resampledClips)]
pub fn resampled_clips() -> u32 {
    with_animations(|animations, _| Ok(animations.resampled_clips() + 1))
}

/// The first joint of animated instance `instance` in the skinning matrices, plus one, or 0 when
/// no live instance has that id.
#[wasm_bindgen(js_name = animatedInstanceJoints)]
pub fn animated_instance_joints(instance: u32) -> u32 {
    with_animations(|animations, _| {
        let id = instance.wrapping_sub(1);
        match animations.instance_joints(id) {
            Some((first, _)) => Ok(first + 1),
            None => Err(animation_failure(AnimationError::UnknownInstance {
                instance: id,
            })),
        }
    })
}

/// The address of an animation table array (`constants::animation_field`).
#[wasm_bindgen(js_name = animationArrays)]
pub fn animation_arrays(field: u32) -> u32 {
    with_play_args(|animations, _, args| {
        Ok(match field {
            animation_field::PLAY_ARGS => address(&args[..]),
            animation_field::SLOT_CLIPS => address(&animations.slots().clip),
            animation_field::SLOT_TIMES => address(&animations.slots().time),
            animation_field::SLOT_WEIGHTS => address(&animations.slots().weight),
            animation_field::TIME_SCALES => address(animations.time_scales()),
            animation_field::UPDATE_INTERVALS => address(animations.update_intervals()),
            animation_field::LAYER_WEIGHTS => address(animations.layer_weights()),
            animation_field::EVENTS => address(animations.event_buffer()),
            animation_field::EVENT_TOTALS => address(animations.event_totals()),
            animation_field::SLOT_SOURCES => address(&animations.slots().source),
            animation_field::BLEND_VALUES => address(animations.blend_values()),
            animation_field::JOINT_OVERRIDES => address(animations.joint_overrides()),
            animation_field::LOOK_TARGETS => address(animations.look_targets()),
            _ => address(animations.matrices()),
        })
    })
}

/// Plays clip `clip` on instance `instance`, on layer `layer`, with `flags`
/// (`constants::play_flag`) and the numbers in `PLAY_ARGS`: `Animations::play`.
#[wasm_bindgen(js_name = animatorPlay)]
pub fn animator_play(instance: u32, clip: u32, layer: u32, flags: u32) -> u32 {
    with_play_args(|animations, _, args| {
        let play = Play {
            layer,
            fade: args[play_arg::FADE],
            speed: args[play_arg::SPEED],
            looping: flags & play_flag::LOOP != 0,
            additive: flags & play_flag::ADDITIVE != 0,
            time: (flags & play_flag::TIME != 0).then_some(args[play_arg::TIME]),
            weight: (flags & play_flag::WEIGHT != 0).then_some(args[play_arg::WEIGHT]),
            join: flags & play_flag::JOIN != 0,
            inertial: flags & play_flag::INERTIAL != 0,
        };
        animations
            .play(instance.wrapping_sub(1), clip.wrapping_sub(1), play)
            .map_err(animation_failure)?;
        Ok(0)
    })
}

// The staging words hold `count` clip ids plus one, then `count` blend points as floats.
/// Plays a 1D blend of the staged clips on instance `instance`, on layer `layer`, with `flags`
/// and the numbers in `PLAY_ARGS`: `Animations::play_blend`.
#[wasm_bindgen(js_name = animatorPlayBlend)]
pub fn animator_play_blend(instance: u32, count: u32, layer: u32, flags: u32) -> u32 {
    // The staging words stay with the engine, so switching blends reuses them.
    with_play_args(|animations, staging, args| {
        let staged = staging.as_slice();
        let n = (count as usize).min(staged.len() / 2);
        let mut clips = [0u32; MAX_BLEND];
        let named = n.min(MAX_BLEND);
        for (to, from) in clips.iter_mut().zip(&staged[..named]) {
            *to = from.wrapping_sub(1);
        }
        let points = &as_floats(&staged[n..])[..n];
        let blend = Blend {
            layer,
            fade: args[play_arg::FADE],
            speed: args[play_arg::SPEED],
            looping: flags & play_flag::LOOP != 0,
            phase: (flags & play_flag::TIME != 0).then_some(args[play_arg::TIME]),
            value: (flags & play_flag::VALUE != 0).then_some(args[play_arg::VALUE]),
        };
        // More clips than slots reach the core's check through the point count.
        let clips = if n > MAX_BLEND {
            &clips[..]
        } else {
            &clips[..n]
        };
        animations
            .play_blend(instance.wrapping_sub(1), clips, points, blend)
            .map_err(animation_failure)?;
        Ok(0)
    })
}

/// Stops clip `clip` on instance `instance`, or every clip when `clip` is 0, fading out over the
/// seconds of the next play's fade (`PLAY_ARGS`).
#[wasm_bindgen(js_name = animatorStop)]
pub fn animator_stop(instance: u32, clip: u32) -> u32 {
    with_play_args(|animations, _, args| {
        let clip = clip.checked_sub(1);
        animations
            .stop(instance.wrapping_sub(1), clip, args[play_arg::FADE])
            .map_err(animation_failure)?;
        Ok(0)
    })
}

// The staging words hold one weight from 0 to 1 per joint of the skeleton.
/// Creates a joint mask for `skeleton` from the staging words; returns its id plus one.
#[wasm_bindgen(js_name = createJointMask)]
pub fn create_joint_mask(skeleton: u32) -> u32 {
    with_animations(|animations, staging| {
        let staged = std::mem::take(staging);
        let mask = animations
            .add_mask(skeleton.wrapping_sub(1), as_floats(&staged))
            .map_err(animation_failure)?;
        Ok(mask + 1)
    })
}

/// Gives layer `layer` of instance `instance` joint mask `mask`, or every joint when `mask` is 0.
#[wasm_bindgen(js_name = setLayerMask)]
pub fn set_layer_mask(instance: u32, layer: u32, mask: u32) -> u32 {
    with_animations(|animations, _| {
        animations
            .set_layer_mask(instance.wrapping_sub(1), layer, mask.checked_sub(1))
            .map_err(animation_failure)?;
        Ok(0)
    })
}

// The staging words hold `count` event times in seconds as floats, then `count` event ids.
/// Sets the events of clip `clip` from the staging words.
#[wasm_bindgen(js_name = setClipEvents)]
pub fn set_clip_events(clip: u32, count: u32) -> u32 {
    with_animations(|animations, staging| {
        let staged = std::mem::take(staging);
        let n = (count as usize).min(staged.len() / 2);
        let (times, ids) = staged.split_at(n);
        animations
            .set_clip_events(clip.wrapping_sub(1), &as_floats(times)[..n], &ids[..n])
            .map_err(animation_failure)?;
        Ok(0)
    })
}

/// Advances every played clip by `step_us` microseconds, then writes every animated instance's
/// skinning matrices, on the job workers. Then the bounds of skinned and morphed objects follow
/// their poses and weights, which marks the objects before the transform update. The microseconds
/// cross from TypeScript as a whole number, so no number object is made for them.
#[wasm_bindgen(js_name = updateAnimations)]
pub fn update_animations(step_us: u32) -> u32 {
    let Some(jobs) = JOBS.get() else {
        return fail(codes::NOT_READY, [0, 0]);
    };
    with_engine(|e| {
        if let Some(animations) = e.animations.as_mut() {
            let scene = &e.scene;
            animations
                .resolve_look_targets(|object| scene.next_world_matrix64(Handle::from_raw(object)));
            animations.update(jobs, step_us as f32 * 1e-6);
        }
        let settings = e.renderer.settings();
        skinning::update_bounds(
            &mut e.scene,
            e.animations.as_ref(),
            &e.morphs,
            settings.meshes(),
            settings.materials(),
            settings.override_material(),
        );
        0
    })
}

// --- Raycasts and overlap queries ---
//
// TypeScript writes a query's input into the input array and reads the hit records that the query
// writes (`constants::query`). Each query first brings the scene's trees up to date with the last
// world output, which costs nothing more within a frame. A query returns its hit count, or
// `query::FAILED`. The hit array moves when it grows, so TypeScript reads its address again when
// a query returns more hits than the capacity it last read. The doc comments stay short:
// wasm-bindgen copies them into the glue that every page downloads.

/// Grows `array` to `len` numbers.
fn grow_query_array(array: &mut Vec<f64>, len: usize) -> Result<(), u32> {
    if array.len() < len {
        array.try_reserve_exact(len - array.len()).map_err(|_| {
            core_failure(CoreError::OutOfMemory {
                bytes: u32::try_from(len * 8).unwrap_or(u32::MAX),
            })
        })?;
        array.resize(len, 0.0);
    }
    Ok(())
}

/// Writes a hit record: a hit, or a miss.
fn write_hit(out: &mut [f64], hit: Option<&QueryHit>) {
    let Some(hit) = hit else {
        out.fill(0.0);
        out[query::HIT_ROW as usize] = -1.0;
        out[query::HIT_TRIANGLE as usize] = -1.0;
        out[query::HIT_DISTANCE as usize] = -1.0;
        let uv = query::HIT_UV as usize;
        out[uv] = f64::NAN;
        out[uv + 1] = f64::NAN;
        let uv1 = query::HIT_UV1 as usize;
        out[uv1] = f64::NAN;
        out[uv1 + 1] = f64::NAN;
        let mesh_normal = query::HIT_MESH_NORMAL as usize;
        out[mesh_normal..mesh_normal + 3].fill(f64::NAN);
        return;
    };
    let (slot, batch, row) = match hit.source {
        Source::Object(slot) => (f64::from(slot), 0.0, -1.0),
        Source::Row { batch, row } => (0.0, f64::from(batch.raw()), f64::from(row)),
    };
    out[query::HIT_SLOT as usize] = slot;
    out[query::HIT_BATCH as usize] = batch;
    out[query::HIT_ROW as usize] = row;
    out[query::HIT_TRIANGLE as usize] = if hit.triangle == NO_TRIANGLE {
        -1.0
    } else {
        f64::from(hit.triangle)
    };
    out[query::HIT_DISTANCE as usize] = f64::from(hit.distance);
    let point = query::HIT_POINT as usize;
    out[point..point + 3].copy_from_slice(&hit.point);
    let normal = query::HIT_NORMAL as usize;
    for k in 0..3 {
        out[normal + k] = f64::from(hit.normal[k]);
    }
    let uv = query::HIT_UV as usize;
    out[query::HIT_HAS_UV as usize] = f64::from(hit.uv.is_some());
    out[query::HIT_BACK_FACING as usize] = f64::from(hit.back_facing);
    for k in 0..2 {
        out[uv + k] = hit.uv.map_or(f64::NAN, |pair| f64::from(pair[k]));
    }
    let uv1 = query::HIT_UV1 as usize;
    out[query::HIT_HAS_UV1 as usize] = f64::from(hit.uv1.is_some());
    for k in 0..2 {
        out[uv1 + k] = hit.uv1.map_or(f64::NAN, |pair| f64::from(pair[k]));
    }
    let mesh_normal = query::HIT_MESH_NORMAL as usize;
    for k in 0..3 {
        out[mesh_normal + k] = hit.mesh_normal.map_or(f64::NAN, |n| f64::from(n[k]));
    }
}

/// Writes the records of `hits` and returns their count.
fn write_hits(out: &mut Vec<f64>, hits: &[QueryHit]) -> Result<u32, u32> {
    let floats = query::HIT_FLOATS as usize;
    grow_query_array(out, hits.len().max(1) * floats)?;
    for (record, hit) in out.chunks_exact_mut(floats).zip(hits) {
        write_hit(record, Some(hit));
    }
    Ok(hits.len() as u32)
}

/// A ray from an origin and a direction, which becomes a unit vector, with its far limit; `None`
/// for a ray that is not one, which then hits nothing (see `WorldRay::toward`).
fn ray_from(numbers: &[f64], t_max: f64) -> Option<WorldRay> {
    let origin = [numbers[0], numbers[1], numbers[2]];
    let direction = [numbers[3], numbers[4], numbers[5]];
    WorldRay::toward(origin, direction).map(|ray| ray.with_max(t_max as f32))
}

/// What a raycast's input gives the rows of sprite, point and line batches: its thresholds, and
/// the camera that they face. Each query reads it once, so it stays out of line.
#[inline(never)]
fn row_query(input: &[f64]) -> RowQuery {
    let at = |i: u32| input[i as usize];
    let three = |i: u32| [at(i), at(i + 1), at(i + 2)];
    let unit = |i: u32| three(i).map(|v| v as f32);
    let threshold = |i: u32| (at(i) >= 0.0).then(|| at(i) as f32);
    let kind = at(query::INPUT_CAMERA) as u32;
    let camera = (kind != query::CAMERA_NONE).then(|| QueryCamera {
        eye: three(query::INPUT_EYE),
        right: unit(query::INPUT_RIGHT),
        up: unit(query::INPUT_UP),
        forward: unit(query::INPUT_FORWARD),
        perspective: kind == query::CAMERA_PERSPECTIVE,
        pixel: [
            at(query::INPUT_PIXEL) as f32,
            at(query::INPUT_PIXEL + 1) as f32,
        ],
        near: at(query::INPUT_NEAR) as f32,
        far: at(query::INPUT_FAR) as f32,
    });
    RowQuery {
        camera,
        point_threshold: threshold(query::INPUT_POINT_THRESHOLD),
        line_threshold: threshold(query::INPUT_LINE_THRESHOLD),
    }
}

/// The parts of the engine that a query uses, with the scene's trees brought up to date.
struct QueryParts<'a> {
    queries: &'a mut SceneQueries,
    view: &'a QueryScene<'a, SceneSettings>,
    input: &'a [f64; query::INPUT_FLOATS as usize],
    hits: &'a mut Vec<f64>,
    rays: &'a [f64],
    jobs: &'static JobSystem,
}

/// Runs a query on `layers` on the engine after a sync of its trees, and again once the trees that it asked
/// for are built; returns its hit count, or `query::FAILED` with the last error set. With `ahead`,
/// the input's ray then looks ahead for the trees of the meshes near its origin.
fn run_query(
    layers: u32,
    ahead: bool,
    mut f: impl FnMut(QueryParts<'_>) -> Result<u32, u32>,
) -> u32 {
    let Some(jobs) = JOBS.get() else {
        fail(codes::NOT_READY, [0, 0]);
        return query::FAILED;
    };
    let mut count = query::FAILED;
    let status = with_engine(|e| {
        let view = QueryScene {
            scene: &e.scene,
            batches: &e.batches,
            meshes: e.renderer.settings(),
            rows: row_query(&e.query_input),
        };
        e.queries
            .set_all_faces(e.query_input[query::INPUT_ALL_FACES as usize] > 0.5);
        if let Err(error) = e.queries.sync(&view, jobs, layers) {
            return core_failure(error);
        }
        let answer = e.queries.ask(&view, jobs, |queries| {
            f(QueryParts {
                queries,
                view: &view,
                input: &e.query_input,
                hits: &mut e.query_hits,
                rays: &e.query_rays,
                jobs,
            })
        });
        let input = &e.query_input;
        if ahead && let Some(ray) = ray_from(input, input[query::INPUT_LIMIT as usize]) {
            e.queries.look_ahead(&view, jobs, &ray, layers);
        }
        match answer {
            Ok(Ok(n)) => {
                count = n;
                0
            }
            Ok(Err(code)) => code,
            Err(error) => core_failure(error),
        }
    });
    if status == 0 { count } else { query::FAILED }
}

/// Asks the next recorded frame to answer which object draws at a pixel of the canvas. `x` and
/// `y` are whole CSS pixels from its top-left corner, `ring` names the read of the pick ring that
/// the answer lands in, and `slot` the control slot that the read raises once its bytes are in
/// engine memory. Returns 0 when the frame will draw the pick, and 1 when a pick already waits for
/// a frame.
#[wasm_bindgen(js_name = requestPick)]
pub fn request_pick(x: i32, y: i32, ring: u32, slot: u32) -> u32 {
    with_engine(|e| {
        if ring as usize >= null3d_render::pick::RING {
            return 1;
        }
        if e.renderer.settings().picking() {
            return 1;
        }
        let words = null3d_render::pick::RESULT_WORDS as u32;
        let destination = address(&e.pick_results[..]) + ring * words * 4;
        e.renderer
            .settings_mut()
            .set_pick(null3d_render::pick::PickRequest {
                x: x as f32,
                y: y as f32,
                ring,
                slot,
                destination,
            });
        0
    })
}

/// The address in engine memory of the pick ring's results, four words for each read.
#[wasm_bindgen(js_name = pickResultAddress)]
pub fn pick_result_address() -> u32 {
    value_with_engine(|e| Ok(address(&e.pick_results[..])))
}

/// 1 while a pick waits for the next recorded frame to draw it, else 0. That frame must draw: its
/// copy and read run whatever the frame's draws do, so a skipped draw would answer with no hit.
#[wasm_bindgen(js_name = pickWaiting)]
pub fn pick_waiting() -> u32 {
    with_engine(|e| u32::from(e.renderer.settings().picking()))
}

/// True when the frame that recorded the landed pick drew every source of the scene. Else a pick
/// answers with a raycast, which tests triangles and ignores masks. The frame is the one that
/// copied the ids, not the frame that reads them, since the scene can change between the two.
#[wasm_bindgen(js_name = pickCoversScene)]
pub fn pick_covers_scene() -> u32 {
    value_with_engine(|e| Ok(u32::from(e.pick_covered)))
}

/// The engine frame that recorded the landed pick, or -1 when no pick has landed. A ray from that
/// frame's camera finds the texture coordinates of the pixel that the pick tested.
#[wasm_bindgen(js_name = pickFrame)]
pub fn pick_frame() -> i32 {
    // The stored value names no frame with the largest unsigned number, which reads as -1 here and
    // matches the frame numbers that rung before the first. Engine frames never reach that number.
    value_with_engine(|e| Ok(e.pick_frame)) as i32
}

/// The object or batch id that a pick's source key names, or 0 for a key that names nothing, such
/// as a miss.
#[wasm_bindgen(js_name = pickTargetId)]
pub fn pick_target_id(key: u32) -> u32 {
    value_with_engine(|e| Ok(e.renderer.pick_target(key).map_or(0, |(id, _)| id)))
}

/// The instance row that a pick's source key names, or 0xFFFFFFFF for an object of the scene.
#[wasm_bindgen(js_name = pickTargetRow)]
pub fn pick_target_row(key: u32) -> u32 {
    value_with_engine(|e| Ok(e.renderer.pick_target(key).map_or(u32::MAX, |(_, row)| row)))
}

/// Asks the next recorded frame to copy a region of the compute pass of view place `place` back
/// into engine memory: `x` and `y` are texels from the texture's stored first row, `width` and
/// `height` its size, and `layer` the array layer. `ring` names the read of the readback ring and
/// `slot` the control slot that rises once the bytes are in engine memory. Returns 0 when another
/// read waits for its frame, the target's format code plus one when the frame will copy the region,
/// and the largest number when the pass or the region cannot be read.
#[wasm_bindgen(js_name = requestPassRead)]
#[allow(clippy::too_many_arguments)]
pub fn request_pass_read(
    place: u32,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    layer: u32,
    ring: u32,
    slot: u32,
) -> u32 {
    with_engine(|e| {
        if ring as usize >= null3d_render::readback::RING {
            return 0;
        }
        let settings = e.renderer.settings();
        if settings.pass_read().is_some() {
            return 0;
        }
        let view = ViewId::from_place(place as usize);
        let Some(declared) = settings.views().get(view.index()) else {
            return u32::MAX;
        };
        // A compute pass writes its target in its own format; the fragment form of a WebGL2 page
        // writes the scene color's.
        let (format, layers) = if let Some(pass) = declared.compute_pass() {
            if pass.buffers.is_some() {
                return u32::MAX;
            }
            let format = if pass.format == 0 {
                null3d_gpu::drawlist::format::RGBA16_FLOAT
            } else {
                pass.format
            };
            (format, pass.target_layers())
        } else if let Some(pass) = declared.fullscreen_pass().filter(|pass| pass.fallback) {
            // The fragment form writes its compute pass's own format, or the scene's when it
            // declares none. A full-screen pass's target has an alpha channel even where the scene
            // color packs its color, and the canvas code names the 8-bit path's target.
            let format = if pass.format != 0 {
                pass.format
            } else {
                match settings.canvas().scene_color.format() {
                    null3d_gpu::drawlist::format::CANVAS => {
                        null3d_gpu::drawlist::format::RGBA8_UNORM
                    }
                    null3d_gpu::drawlist::format::RG11B10_UFLOAT => {
                        null3d_gpu::drawlist::format::RGBA16_FLOAT
                    }
                    other => other,
                }
            };
            (
                format,
                pass.layers.max(1) * if pass.history { 2 } else { 1 },
            )
        } else {
            return u32::MAX;
        };
        if width == 0
            || height == 0
            || width > null3d_render::readback::MAX_SIDE
            || height > null3d_render::readback::MAX_SIDE
            || (layer != u32::MAX && layer >= layers)
        {
            return u32::MAX;
        }
        // A region that reaches past the pass's texture would invalidate the frame's commands, so
        // it is refused here rather than at that frame. The last frame's size gives a full-size
        // target's size.
        if let Some((canvas, scale)) = settings.last_frame_size() {
            let (side_width, side_height) = declared.drawn_size(canvas, scale);
            if x.saturating_add(width) > side_width || y.saturating_add(height) > side_height {
                return u32::MAX;
            }
        }
        let texel_bytes = null3d_gpu::drawlist::format::texel_bytes(format);
        if texel_bytes == 0 || width * height * texel_bytes > null3d_render::readback::MAX_BYTES {
            return u32::MAX;
        }
        let destination =
            address(&e.pass_read_bytes[..]) + ring * null3d_render::readback::MAX_BYTES;
        e.renderer
            .settings_mut()
            .set_pass_read(null3d_render::readback::PassRead {
                view: place,
                x,
                y,
                width,
                height,
                layer,
                ring,
                slot,
                destination,
                texel_bytes,
            });
        format + 1
    })
}

/// The address in engine memory of the readback ring's regions, one after another.
#[wasm_bindgen(js_name = passReadAddress)]
pub fn pass_read_address() -> u32 {
    value_with_engine(|e| Ok(address(&e.pass_read_bytes[..])))
}

/// The bytes of one readback ring region.
#[wasm_bindgen(js_name = passReadStride)]
pub fn pass_read_stride() -> u32 {
    null3d_render::readback::MAX_BYTES
}

/// The address of a query array, or the hit array's capacity in records.
#[wasm_bindgen(js_name = queryArrays)]
pub fn query_arrays(field: u32) -> u32 {
    value_with_engine(|e| {
        Ok(match field {
            query::INPUT => address(&e.query_input),
            query::RAYS => address(&e.query_rays),
            query::HIT_CAPACITY => (e.query_hits.len() / query::HIT_FLOATS as usize) as u32,
            _ => address(&e.query_hits),
        })
    })
}

/// Makes room for a batch of `count` rays.
#[wasm_bindgen(js_name = reserveRays)]
pub fn reserve_rays(count: u32) -> u32 {
    with_engine(|e| {
        let n = count as usize;
        let floats = |per: u32| {
            n.checked_mul(per as usize).ok_or_else(|| {
                core_failure(CoreError::OutOfMemory {
                    bytes: count.saturating_mul(per.saturating_mul(8)),
                })
            })
        };
        let grown = floats(query::RAY_FLOATS)
            .and_then(|len| grow_query_array(&mut e.query_rays, len))
            .and_then(|()| floats(query::HIT_FLOATS))
            .and_then(|len| grow_query_array(&mut e.query_hits, len));
        match grown {
            Ok(()) => 0,
            Err(code) => code,
        }
    })
}

/// Casts the input's ray on the layers of `layers`.
#[wasm_bindgen(js_name = raycast)]
pub fn raycast(kind: u32, layers: u32) -> u32 {
    run_query(layers, true, |q| {
        let input = q.input;
        let Some(ray) = ray_from(input, input[query::INPUT_LIMIT as usize]) else {
            return Ok(0);
        };
        match kind {
            query::ANY => Ok(u32::from(q.queries.raycast_any(q.view, &ray, layers))),
            query::ALL => write_hits(q.hits, q.queries.raycast_all(q.view, &ray, layers)),
            _ => {
                let hit = q.queries.raycast(q.view, &ray, layers);
                write_hit(&mut q.hits[..query::HIT_FLOATS as usize], hit.as_ref());
                Ok(u32::from(hit.is_some()))
            }
        }
    })
}

/// Casts the first `count` rays of the ray array on the job workers.
#[wasm_bindgen(js_name = raycastBatch)]
pub fn raycast_batch(count: u32, layers: u32) -> u32 {
    run_query(layers, false, |q| {
        let (ray_floats, hit_floats) = (query::RAY_FLOATS as usize, query::HIT_FLOATS as usize);
        let room = (q.rays.len() / ray_floats).min(q.hits.len() / hit_floats) as u32;
        if count > room {
            return Err(core_failure(CoreError::OutOfRange {
                value: count,
                limit: room,
            }));
        }
        let (rays, t_max) = (q.rays, q.input[query::INPUT_LIMIT as usize]);
        let at = |i: u32| ray_from(&rays[i as usize * ray_floats..], t_max);
        let results = q
            .queries
            .raycast_batch(q.view, q.jobs, count, &at, layers)
            .map_err(core_failure)?;
        let mut found = 0;
        for (record, hit) in q.hits.chunks_exact_mut(hit_floats).zip(results) {
            write_hit(record, hit.as_ref());
            found += u32::from(hit.is_some());
        }
        Ok(found)
    })
}

/// Finds the objects on the layers of `layers` with a triangle in the input's sphere or box.
#[wasm_bindgen(js_name = overlap)]
pub fn overlap(kind: u32, layers: u32) -> u32 {
    run_query(layers, false, |q| {
        let input = q.input;
        let a = [input[0], input[1], input[2]];
        let found = if kind == query::BOX {
            q.queries
                .overlap_box(q.view, a, [input[3], input[4], input[5]], layers)
        } else {
            let radius = input[query::INPUT_LIMIT as usize] as f32;
            q.queries.overlap_sphere(q.view, a, radius, layers)
        };
        write_hits(q.hits, found)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use null3d_core::animation::NO_PARENT;

    #[test]
    fn a_rectangles_rows_turn_over_in_place() {
        let mut three = [1u8, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        turn_rows_bytes(&mut three, 4);
        assert_eq!(three, [9, 10, 11, 12, 5, 6, 7, 8, 1, 2, 3, 4]);
        // An even count turns every row, and fewer than two rows turns none.
        let mut two = [1u8, 2, 3, 4, 5, 6, 7, 8];
        turn_rows_bytes(&mut two, 4);
        assert_eq!(two, [5, 6, 7, 8, 1, 2, 3, 4]);
        let mut one = [1u8, 2, 3, 4];
        turn_rows_bytes(&mut one, 4);
        assert_eq!(one, [1, 2, 3, 4]);
    }

    #[test]
    fn a_pages_own_sky_keeps_the_disc_of_three_js() {
        assert_eq!(sky_of(&[1.0; 64]).disc_focus, 1.0);
    }

    #[test]
    fn a_share_of_a_light_s_picture_that_fails_reads_as_no_share() {
        // No engine runs here, so the call fails. Its error code must not pass for a shared place.
        assert_eq!(share_light_image(1, 2), 0);
    }

    #[test]
    fn boxes_come_out_of_the_staging_words_in_order() {
        let words: Vec<u32> = (0..13).map(|k| (k as f32 * 0.5).to_bits()).collect();
        let boxes: Vec<SurfaceBox> = staged_boxes(&words, 2).unwrap().collect();
        let first = SurfaceBox {
            min: [0.0, 0.5, 1.0],
            max: [1.5, 2.0, 2.5],
        };
        assert_eq!(boxes[0], first);
        assert_eq!(boxes[1].max, [4.5, 5.0, 5.5]);
        assert_eq!(staged_boxes(&words, 0).unwrap().len(), 0);
        assert!(staged_boxes(&words, 3).is_none(), "too few words");
    }

    #[test]
    fn a_reflections_share_of_the_render_size_becomes_halvings() {
        assert_eq!(halvings_of(1.0), 0);
        assert_eq!(halvings_of(0.5), 1);
        assert_eq!(halvings_of(0.25), 2);
        assert_eq!(halvings_of(2.0), 0, "a share above 1 takes the whole size");
    }

    #[test]
    fn a_growth_doubles_until_a_quarter_of_the_places_is_spare() {
        // A full scene doubles once.
        assert_eq!(grown_capacity(16_383, 16_384), 32_767);
        // A load of many objects at once doubles until it leaves a quarter of the places free.
        assert_eq!(grown_capacity(16_383, 30_000), 65_535);
        assert_eq!(grown_capacity(START_OBJECTS, 5_096), 8_191);
        assert_eq!(grown_capacity(1_000, 1_001), 2_001);
        // The growth stops at the most objects a handle can name.
        assert_eq!(grown_capacity(524_287, 524_288), MAX_SLOTS);
        assert_eq!(grown_capacity(700_000, MAX_SLOTS), MAX_SLOTS);
    }

    #[test]
    fn each_move_of_the_animation_tables_arrays_steps_the_count() {
        let jobs = JobSystem::new(0);
        let mut animations = Animations::new(&jobs, 1, 4).unwrap();
        let rest = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0];
        let bind = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        let skeleton = Skeleton::new(&[NO_PARENT], &rest, &bind).unwrap();
        let skeleton = animations.add_skeleton(skeleton).unwrap();
        let mut retired = Vec::new();
        let moves = || ARRAYS_MOVED.load(Ordering::Acquire);
        let start = moves();

        // The first instance fits the table as it is.
        make_room_for_instance(&mut animations, skeleton, &mut retired, 3).unwrap();
        assert_eq!(moves(), start);
        animations.add_instance(skeleton).unwrap();

        // The second doubles the table. Its arrays move whether or not the memory grows, and only
        // the count tells TypeScript.
        let time_scales = address(animations.time_scales());
        make_room_for_instance(&mut animations, skeleton, &mut retired, 3).unwrap();
        assert_eq!(animations.instance_capacity(), 2);
        assert_ne!(address(animations.time_scales()), time_scales);
        assert_eq!(moves(), start + 1);
        assert_eq!(
            retired.len(),
            1,
            "the old matrices wait for the frames that read them"
        );

        // The joint overrides count once, when the table makes them.
        enable_overrides(&mut animations).unwrap();
        assert_eq!(moves(), start + 2);
        enable_overrides(&mut animations).unwrap();
        assert_eq!(moves(), start + 2);
    }

    /// A call that names a mesh's own vertices, triangles or levels needs them all, so it takes
    /// back what the geometry limit dropped, also where the call then refuses its arguments.
    #[test]
    fn a_frame_drops_the_levels_past_the_limit_and_each_call_that_needs_them_gives_them_back() {
        // The engine is one for the process, so this test alone starts one.
        let webgl2 = !cfg!(feature = "webgpu");
        let started = init_engine(
            0,
            100,
            100,
            100,
            1 << 27,
            webgl2,
            0,
            4096,
            0,
            false,
            0,
            false,
            false,
            false,
            0,
            false,
            0,
            false,
            false,
            false,
            false,
            32,
            true,
            0.0,
        );
        // The engine's own hook prints a panic in the page, which this test has not.
        drop(std::panic::take_hook());
        assert_eq!(started, 0, "{:?}", LAST_ERROR.with(Cell::get));
        let mut mesh = 0;
        with_engine(|e| {
            let row = 33;
            let grid = |step: usize| {
                let mut indices: Vec<u32> = Vec::new();
                for at in (0..32 * 32).filter(|at| (at % 32 + at / 32 * 32) % step == 0) {
                    let (x, y) = (at % 32, at / 32);
                    if y % step == 0 {
                        let corner = |x: usize, y: usize| (y * row + x) as u32;
                        let (a, b) = (corner(x, y), corner(x + step, y));
                        let (c, d) = (corner(x, y + step), corner(x + step, y + step));
                        indices.extend([a, b, d, a, d, c]);
                    }
                }
                indices
            };
            let positions: Vec<f32> = (0..row * row)
                .flat_map(|at| [(at % row) as f32, (at / row) as f32, 0.0])
                .collect();
            let indices = grid(1);
            let arrays = MeshArrays {
                positions: (&positions[..]).into(),
                indices: Some(&indices),
                compute_normals: true,
                ..MeshArrays::default()
            };
            let geometry = from_arrays(&arrays, &JobSystem::new(0)).unwrap();
            let settings = e.renderer.settings_mut();
            let base = settings.meshes_mut().add(&geometry).unwrap();
            let level = settings.meshes_mut().add_level(base, &grid(2)).unwrap();
            settings
                .set_mesh_levels(base + 1, &[level + 1], &[0.01], &[Switch::Error], &[0], 0)
                .unwrap();
            mesh = base + 1;
            0
        });
        let dropped = || memory_cost(constants::memory_cost::DROPPED_MESH_LEVELS);
        assert_eq!(begin_frame(1, 16, 16_000, false), 0);
        assert_eq!(dropped(), 0.0);
        // What the scene asks for counts content alone: not the room that buffers keep to grow, nor
        // the free layers of texture arrays, and a dropped level still counts.
        let wanted = || memory_cost(constants::memory_cost::GEOMETRY_WANTED);
        let geometry = wanted();
        assert!(geometry > 0.0);
        let maps = || memory_cost(constants::memory_cost::TEXTURES_WANTED);
        let before = maps();
        let texture =
            |_| create_texture(256, 256, 1, format::RGBA8_UNORM, false, 1, 0, 0, 0, 0, 0, 1);
        let textures: Vec<u32> = (0..5).map(texture).collect();
        assert_eq!(destroy_texture(textures[4], 1), 0);
        assert_eq!(maps() - before, 4.0 * 256.0 * 256.0 * 4.0);
        let calls: [(&str, &dyn Fn(u32) -> u32); 12] = [
            ("createLevelMesh", &|mesh| create_level_mesh(mesh, 3)),
            ("createSplitLevel", &|mesh| {
                create_split_level(mesh, 0, 0, 3)
            }),
            ("meshPlanningPart", &|mesh| mesh_planning_part(mesh, 0)),
            ("replaceMeshIndices", &|mesh| replace_mesh_indices(mesh, 3)),
            ("setMeshPieces", &|mesh| set_mesh_pieces(mesh, 1, 0)),
            ("setMeshPieceList", &|mesh| {
                set_mesh_piece_list(mesh, 1, 0, 3)
            }),
            ("setMeshBvh", &|mesh| set_mesh_bvh(mesh, 64)),
            ("setMeshPatches", &|mesh| set_mesh_patches(mesh, 1, 3, 0)),
            ("appendMeshPatches", &|mesh| append_mesh_patches(mesh, 1, 3)),
            ("updateVertices", &|mesh| update_vertices(mesh, 0, 3, 0, 1)),
            ("setMeshLevels", &|mesh| set_mesh_levels(mesh, 99, 0)),
            ("setMeshCards", &|mesh| set_mesh_cards(mesh)),
        ];
        let mut frame = 2;
        assert_eq!(begin_frame(frame, 16, 16_000, false), 0);
        assert_eq!(maps() - before, 4.0 * 256.0 * 256.0 * 4.0);
        set_memory_limit(constants::memory_limit::GEOMETRY, 1);
        for (name, call) in calls {
            // The first frame packs the pages over what the call before left.
            for _ in 0..2 {
                frame += 1;
                assert_eq!(begin_frame(frame, 16, 16_000, false), 0);
            }
            assert_eq!(dropped(), 1.0, "the frames before {name}");
            if name == "createLevelMesh" {
                assert_eq!(wanted(), geometry, "the level that is gone still counts");
            }
            with_engine(|e| {
                e.staging.clear();
                0
            });
            call(mesh);
            assert_eq!(dropped(), 0.0, "after {name}");
        }
    }
}
