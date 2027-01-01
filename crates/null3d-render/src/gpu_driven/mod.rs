//! The WebGPU frame builder: the GPU culls every object and instance itself, and the CPU replays
//! prerecorded render bundles. Each frame records a draw list that uploads what changed, then the
//! passes of the render graph: a culling dispatch for each view, then each view's bundle. The
//! render worker replays the list.
//!
//! # Sources and buckets
//!
//! Every scene slot and every row of every instance batch is a source: one world matrix in the
//! matrix buffer, at `base + row`, where scene slots come first and each batch follows at its
//! base. A bucket is one pipeline, mesh and material. Each drawable source belongs to one bucket;
//! the rest are hidden. A bucket owns a slice of each view's compacted instance buffer, as large as
//! the number of sources it has, and in each view one indexed indirect draw per part of its mesh.
//! A view's culling shader appends each visible source to its bucket's slice and counts it in each
//! of the bucket's draws, and the view's bundle draws every bucket with its slice bound at vertex
//! slot 1, so the draws' first instance stays 0.
//!
//! A pipeline is one shading and one vertex format, and the meshes of one vertex format share
//! mesh pages, so buckets sorted by pipeline and page draw with few changes of state.
//!
//! Buckets change only with the scene's structure: objects created or destroyed, meshes or
//! materials changed, batches created or destroyed. The caller says when that happened; the
//! builder then rebuilds the bucket tables, records each view's bundle again, and uploads every
//! matrix once. A bucket holds every object with its mesh and material, shown or hidden, and every
//! row of a batch, active or not. So showing or hiding an object, or changing a batch's active
//! count, only rewrites those sources' entries in the bucket table, where `HIDDEN` makes the
//! culling shader skip them.
//!
//! # Cells
//!
//! World matrices are relative to their grid cells' centers (see [`null3d_core::cells`]). A
//! source's entry in the bucket table holds its cell index above its bucket, so a source that
//! changes cells rewrites its entry, as a hidden one does. Each frame uploads, for each view, the
//! offset from the view's camera to each cell in use beside the view's culling planes, which are
//! relative to its camera. The culling shader adds a source's offset to its matrix as it copies
//! the matrix into the compacted instance buffer, so the vertex shader draws positions relative to
//! the camera. When only the cameras move, static matrices stay on the GPU and only the offsets
//! upload.
//!
//! # Layers
//!
//! A layer table beside the bucket table holds each source's layer mask (see
//! [`null3d_core::layers`]): a scene object's own, or its batch's for every row of a batch. Each
//! view's culling parameters hold the view's mask, and the culling shader skips a source whose
//! mask shares no bit with it. A new mask rewrites the source's entry in the layer table, or a
//! batch's rows, with no rebuild, as showing or hiding an object does.
//!
//! # Views and passes
//!
//! Every view (see [`crate::view`]) culls the same sources and bucket tables, into buffers of its
//! own: its culling parameters, compacted instances and indirect draws, its frame uniform, and its
//! bundle. Each pass has a module: `cull` records the culling passes, `opaque` the opaque passes
//! and `transparent` the transparent passes, `shadow` the shadow passes, and `layout` keeps the
//! sources and buckets that every view reads, with their uploads.
//!
//! # Blended sources
//!
//! A source whose material blends draws back to front, so it leaves the buckets that the GPU culls
//! and joins the transparent pass's sources (see [`crate::sorted`]). Its entry in the bucket table
//! is `HIDDEN`, and the job workers cull and sort it each frame for each camera view. It still
//! casts shadows through the casters' layout.
//!
//! # Shadows
//!
//! While the main directional light casts shadows, each cascade of its shadows (see
//! [`crate::shadows`]) is a view too. The cascades cull a second layout, of the objects that cast
//! shadows, grouped by mesh, and draw their depth with depth-only pipelines into their layers of
//! the shadow map. The scene's objects that receive shadows draw with pipelines that read the map.
//! Turning shadows on or off rebuilds both layouts. Every camera view's frame group binds the
//! shadow map, which is one texel of one layer while no light casts shadows.
//!
//! Point and spot lights cast shadows into the tiles of the shadow atlas (see
//! [`crate::shadow_tiles`]). Each tile is a view too, which culls and draws the casters' layout as
//! a cascade does, but only in the frames in which the tile must draw again. Every camera view's
//! frame group binds the atlas and the shadow settings block, which holds each tile's matrix, its
//! texel size and its light's biases.
//!
//! # Lights
//!
//! The camera's point and spot lights reach the fragment shaders through its light grid (see
//! [`crate::light_grid`]). The CPU uploads the light list, and a compute pass before the culling
//! passes lists each cluster's lights in the grid.
//!
//! # Occlusion culling
//!
//! With two-phase occlusion culling, each camera view culls twice (see [`cull`] and [`pyramid`]).
//! The first phase keeps the opaque objects in view that drew in the view's last frame and look
//! large, and the occluders' pass draws their depth alone, into a depth target of its own, with the
//! depth template's pipelines and a bundle of the buckets that held occluders lately. A compute
//! pass then builds the view's depth pyramid from that depth, and the second phase tests every
//! object in view against it. The depth prepass, where it runs, and the opaque pass draw the
//! visible ones, as they do without occlusion culling. Every object that the depth test would show
//! is visible to the second phase, so the image matches culling without the pyramid. Shadow views
//! cull in one phase. A check during play turns the extra passes off while they do not pay (see
//! [`occlusion_check`]).
//!
//! # Depth prepass
//!
//! With the depth prepass, each camera view also replays a bundle of its opaque buckets' depth
//! before its opaque bundle (see [`crate::pipelines`] and [`opaque`]). A mirror view replays its
//! opaque bundle alone.
//!
//! # Outlines
//!
//! While the sketch turns outlines on, a third layout holds the objects that it outlines, grouped
//! by mesh (see [`crate::outline`]). The outline view culls it with the camera's frustum and layers
//! into buffers of its own, and its bundle draws them into the outline mask. Outlining an object,
//! or turning outlines on or off, rebuilds the layouts, as casting shadows does.
//!
//! # Subsurface blur
//!
//! While the quality setting gives the subsurface blur taps and some material has a scatter radius,
//! a fourth layout holds the objects with such a material, with the skin pass's pipelines (see
//! [`crate::subsurface`]). The subsurface view culls it with the camera's frustum and layers into
//! buffers of its own, and its bundle draws them into the skin pass's target, through the camera
//! view's frame group. Turning the blur's taps on or off, or creating the first such material,
//! rebuilds the layouts.
//!
//! # Motion
//!
//! While a pass reads the motion target, a fifth layout holds every opaque object and instance row
//! (see [`crate::motion`]). The motion view culls it with the camera's frustum and layers, and
//! keeps the sources whose matrices changed since the last frame, or whose buckets move by
//! themselves. Its bundle draws them into the motion target. The builder keeps the last frame's
//! matrices, joints and skinned vertices in two copies, one for each frame parity (see
//! [`motion`]).
//!
//! The debug lines pass, which both builders share, is [`crate::debug_lines`], and the background
//! that the camera's opaque pass draws after its bundle, or before it while a bucket writes no
//! depth, is [`crate::background`]. The render graph ([`crate::frame_graph`]) orders the passes and
//! begins their render passes.
//!
//! # Memory
//!
//! Frames record without the general-purpose allocator. At the start of each frame the arena gets
//! room for the most that any frame can copy for the scene as it stands, and the layout keeps its
//! tables and scratch space between rebuilds. Only the first frames after the scene grows, with a
//! new batch, mesh, view, or mesh and material pair, allocate.

mod clusters;
mod copies;
mod cull;
mod depth_fit;
mod direct;
mod feature_rows;
mod layout;
mod lights;
mod motion;
mod occlusion_check;
mod opaque;
mod pyramid;
mod seen;
mod shadow;
mod skin;
mod transparent;
mod view_cull;

use std::collections::TryReserveError;

use null3d_core::levels::LevelRule;
use null3d_core::lights::LightTable;
use null3d_gpu::caps::{BUDGET, Limit, MAX_WORKGROUPS_PER_DIMENSION};
use null3d_gpu::drawlist::{
    DrawList, MAX_WORDS, Op, buffer_usage as usage, format, layout as bind_layout, resource_kind,
    sizes, texture_usage, view,
};

use crate::accumulate::AccumulateIds;
use crate::ao::{self, AoIds};
use crate::background::{BackgroundIds, BackgroundPass, Place};
use crate::bloom::BloomIds;
use crate::bounce::{BounceIds, MeasureIds};
use crate::capsule::CapsuleIds;
use crate::cells::CellCulling;
use crate::cloud_history::CloudHistoryIds;
use crate::cloud_noise;
use crate::cloud_shadow::{CloudShadowIds, CloudShadowPass};
use crate::compute::ComputePassIds;
use crate::data_texture::DataTexture;
use crate::debug_lines::LinesPass;
use crate::dfg;
use crate::dof::DofIds;
use crate::effects::EffectIds;
use crate::environment;
use crate::exposure::{ComputeIds, ExposureIds};
use crate::final_pass::FinalIds;
use crate::fog_volume::FogVolumeIds;
use crate::frame::{
    AddedRows, CanvasOutput, FrameBuilder, FrameInput, HaltFigures, KeyCounts, LayoutWanted,
    MaterialStorage, MeshBuffers, ParityLists, RecordError, SceneSettings, StillMarks, UploadArena,
    active_sources, bind_frame_group, floats_as_bytes, out_of_memory, unbound_buffer_bytes,
};
use crate::frame_graph::{DrawnViews, FrameGraph, GraphIds, Role, ShadowPasses, TilePasses};
use crate::fullscreen::FullscreenIds;
use crate::graph::{GraphError, RenderGraph, RenderScale};
use crate::light_grid::{LightGrid, LightGrids, LightLimits};
use crate::local_exposure::LocalExposureIds;
use crate::materials::{MATERIAL_FLOATS, MATERIAL_TEXELS};
use crate::meshes::{MAX_BUFFER_BYTES, MeshMoves, MeshStorage, Packing};
use crate::moment::MomentIds;
use crate::motion::MotionIds;
use crate::motion_blur::MotionBlurIds;
use crate::output::{Antialias, SceneColor};
use crate::particles::{LitInputs, ParticleIds, ParticlePass, ParticleViews};
use crate::physical_sky::{self, PhysicalSkyIds, PhysicalSkyPass};
use crate::pipelines::{Created, PassTargets, PipelineCache, Prepass};
use crate::probe_grid;
use crate::probes::{self, ProbeTextures};
use crate::shadow_tiles::{self, MAX_TILES, ShadowTiles};
use crate::shadows::{self, CascadeDepth, CasterPasses, MAX_CASCADES, ShadowUniform};
use crate::single_layer::SingleIds;
use crate::skinning::SkinningMode;
use crate::sorted::{SkinnedPipeline, SortedLayout, SortedRows};
use crate::ssr::SsrIds;
use crate::still_shadows::StillMaps;
use crate::subsurface::SubsurfaceIds;
use crate::sun_reach::{SunReachIds, SunReachPass};
use crate::taa::TaaIds;
use crate::textures::{TextureIds, TextureStore};
use crate::transmission::{self, TransmissionIds};
use crate::view::{MAX_VIEWS, ViewFrame, ViewId};
use crate::view_copy::ViewCopyIds;
use crate::weighted::WeightedIds;
use cull::{Culling, INDIRECT_BYTES, Phase};
use depth_fit::LightDepths;
use direct::Direct;
use feature_rows::FeatureRows;
use layout::{Drawn, Layout};
use lights::LightClusters;
use opaque::{Bundle, FrameInputs};
use pyramid::Pyramids;
use skin::Skinning;
use transparent::Transparent;
use view_cull::ViewCull;

/// The most sources the builder can draw, scene slots and instance rows together, on a device whose
/// largest storage binding is `binding_bytes`. One culling dispatch covers at most 65,535
/// workgroups, and the compacted instance buffer, which the culling shader binds as storage, must
/// fit the largest storage binding.
pub const fn max_sources(binding_bytes: u32) -> u32 {
    let by_dispatch = u16::MAX as u32 * sizes::CULL_WORKGROUP_SIZE;
    let by_binding = binding_bytes / sizes::INSTANCE_STRIDE;
    if by_dispatch < by_binding {
        by_dispatch
    } else {
        by_binding
    }
}

/// Bytes of each source in the builder's tables: its entries in the bucket table, the layer table,
/// the casters', the outlined objects' and the subsurface objects' bucket tables, and its place in
/// the cell order.
const TABLE_BYTES_PER_SOURCE: u32 = 24;

/// Engine memory the builder keeps for each source: its entries in the tables, and room for them
/// in both frames' upload arenas.
pub const BYTES_PER_SOURCE: u32 = 3 * TABLE_BYTES_PER_SOURCE;

/// The most sources on every WebGPU device: [`max_sources`] at WebGPU's default storage binding
/// limit. The WebGL2 path has its own limit, which follows the device's largest texture.
pub const PORTABLE_MAX_SOURCES: u32 = max_sources(sizes::PORTABLE_STORAGE_BINDING_BYTES);

/// The largest storage binding the builder can use: the instance buffer of the most sources one
/// dispatch covers. A device that offers more gains nothing from a larger binding.
pub const MAX_USEFUL_BINDING_BYTES: u32 =
    MAX_WORKGROUPS_PER_DIMENSION * sizes::CULL_WORKGROUP_SIZE * sizes::INSTANCE_STRIDE;

/// The camera view whose light buffers `view`'s frame group binds: its own once they exist, in
/// `made`, a mask of camera views, or the camera's, which a view without a grid never reads.
fn light_owner(made: u32, view: ViewId) -> ViewId {
    if made & (1 << view.index()) != 0 {
        view
    } else {
        ViewId::CAMERA
    }
}

/// The texture array of reflection probes that frame groups bind: the probes' array once the GPU
/// holds one, or the blank one.
fn probe_array(probes: Option<(u32, u32)>) -> u32 {
    probes.map_or(ids::BLANK_PROBES, |(array, _)| array)
}

/// The builder's GPU objects. It owns every id it uses; each view has a range of its own, the
/// shadow cascades' views after the camera views.
mod ids {
    use crate::ao::STEPS as AO_STEPS;
    use crate::bloom::STEPS;
    use crate::cloud_history::HISTORIES;
    use crate::dof::STEPS as DOF_STEPS;
    use crate::effects::EffectPass;
    use crate::id_table::{FALLBACK_IDS, id_table};
    use crate::moment::MomentIds;
    use crate::particles::ParticleIds;
    use crate::single_layer::SingleIds;
    use crate::subsurface::STEPS as SUBSURFACE_STEPS;
    use crate::taa::STEPS as TAA_STEPS;
    use crate::view::{MAX_VIEW_IDS, MAX_VIEWS, ViewId};
    use crate::weighted::WeightedIds;

    id_table! { BUFFERS:
        pub MATERIALS = 1, 1;
        pub MATRICES = 2, 1;
        pub INSTANCE_BUCKETS = 3, 1;
        pub BUCKETS = 4, 1;
        pub SOURCE_LAYERS = 5, 1;
        /// Every drawn source's place, in cell order.
        pub ORDER = 6, 1;
        /// Each view's buffers: its frame uniform, culling parameters, compacted instances and
        /// indirect draws, four ids from `VIEW_BUFFERS + 4 * view`. They start at the graph's first
        /// texture id, which no buffer takes, so a frame of many passes cannot give a view's
        /// buffers the ids that reads land in: a read would then map a view's shorter buffer in
        /// place of its.
        VIEW_BUFFERS = TARGETS, 4 * MAX_VIEW_IDS as u32;
        /// The vertices of the debug lines.
        pub LINES = VIEW_BUFFERS + 4 * MAX_VIEW_IDS as u32, 1;
        /// The casters' bucket table and bucket records, which the shadow cascades' culling reads.
        pub CASTER_BUCKETS = LINES + 1, 1;
        pub CASTER_RECORDS = LINES + 2, 1;
        /// The frame's shadow settings, which receivers read beside the shadow map and the atlas:
        /// the sun's cascades, then the atlas's tiles (D-146).
        pub SHADOWS = LINES + 3, 1;
        /// The final pass's output settings.
        pub FINAL_SETTINGS = LINES + 4, 1;
        /// The first step of the two-step pass's settings.
        pub OUTPUT_SETTINGS = FINAL_SETTINGS + 1, 1;
        /// Each camera view's sorted instances of the transparent pass, one buffer per view from
        /// here.
        SORTED = OUTPUT_SETTINGS + 1, MAX_VIEWS as u32;
        /// Each camera view's light buffers, three ids from `LIGHT_BUFFERS + 3 * view`: its light
        /// grid, a word per cluster then the light index list, the records of the lights that the
        /// grid lists, and the parameters of the light clustering dispatches that fill the grid.
        LIGHT_BUFFERS = SORTED + MAX_VIEWS as u32, 3 * MAX_VIEWS as u32;
        /// Each view's cluster pass: its per-patch runs and offsets, its index list, its indirect
        /// draws and its parameters, five ids from `CLUSTER_BUFFERS + 5 * view`, then the scene's
        /// tables. The band after these buffers stays free, so the pass's group numbers with the
        /// other groups without moving a buffer id.
        CLUSTER_BUFFERS = LIGHT_BUFFERS + 3 * MAX_VIEWS as u32, 5 * MAX_VIEW_IDS as u32;
        /// The scene's patch table and its indices, which every view's cluster pass reads.
        pub CLUSTER_PATCHES = CLUSTER_BUFFERS + 6 * MAX_VIEW_IDS as u32, 1;
        pub CLUSTER_INDICES = CLUSTER_PATCHES + 1, 1;
        /// The uniform buffer of bloom's steps and of the final pass's bloom build. The number
        /// before it stays unused.
        pub BLOOM = CLUSTER_INDICES + 2, 1;
        /// The skinned vertex buffers that the skinning pass writes and the passes that draw
        /// skinned meshes read, one id each from here.
        SKINNED = BLOOM + 1, super::skin::MAX_SKINNED_BUFFERS;
        /// The skinning pass's table of formats and parts, one segment per dispatch.
        pub SKIN_TABLE = SKINNED + super::skin::MAX_SKINNED_BUFFERS, 1;
        /// The uniform buffer of ambient occlusion's steps.
        pub AO = SKIN_TABLE + 1, 1;
        /// The uniform buffer of capsule shadows' pass.
        pub CAPSULE = AO + 1, 1;
        /// The vertices of capsule shadows, one record for each capsule.
        pub CAPSULE_VERTICES = CAPSULE + 1, 1;
        /// The outlined objects' bucket table and bucket records, which the outline view's culling
        /// reads.
        pub OUTLINE_BUCKETS = CAPSULE_VERTICES + 1, 1;
        pub OUTLINE_RECORDS = OUTLINE_BUCKETS + 1, 1;
        /// The motion layout's bucket table and bucket records, which the motion view's culling
        /// reads.
        pub MOTION_BUCKETS = OUTLINE_RECORDS + 1, 1;
        pub MOTION_RECORDS = MOTION_BUCKETS + 1, 1;
        /// The uniform buffer of the background's values.
        pub BACKGROUND = MOTION_RECORDS + 1, 1;
        /// The uniform buffer of a sky layer's values.
        pub BACKGROUND_LAYER = BACKGROUND + 1, 1;
        /// The uniform buffer of each view's cloud step, by its history's place.
        pub CLOUD_STEP = BACKGROUND_LAYER + 1, HISTORIES as u32;
        /// Each camera view's buffers of occlusion culling: its depth pyramid and the pyramid's
        /// level parameters, two ids from `OCCLUSION + 2 * view`.
        OCCLUSION = CLOUD_STEP + HISTORIES as u32, 2 * MAX_VIEWS as u32;
        /// The placeholder that views without a depth pyramid bind in its place.
        pub NO_PYRAMID = OCCLUSION + 2 * MAX_VIEWS as u32, 1;
        /// The uniform buffer of the custom effects' blocks.
        pub EFFECTS = NO_PYRAMID + 1, 1;
        /// The uniform buffer of depth of field's steps.
        pub DOF = EFFECTS + 1, 1;
        /// The motion pass's block: the last frame's view and clock.
        pub MOTION_BLOCK = DOF + 1, 1;
        /// The uniform buffer of the motion debug view's step.
        pub MOTION_VIEW = MOTION_BLOCK + 1, 1;
        /// The uniform buffer of motion blur's steps.
        pub MOTION_BLUR = MOTION_VIEW + 1, 1;
        /// The two copies of the last frame's world matrices, one for each frame parity.
        LAST_MATRICES = MOTION_BLUR + 1, 2;
        /// The two copies of each skinned vertex buffer's last frame, one for each frame parity.
        LAST_SKINNED = LAST_MATRICES + 2, 2 * super::skin::MAX_SKINNED_BUFFERS;
        /// The particle systems' buffers, three for each system from here.
        pub PARTICLE_BUFFERS = LAST_SKINNED + 2 * super::skin::MAX_SKINNED_BUFFERS,
            ParticleIds::BUFFERS;
        /// The camera view's sorted instances of the decal pass, then of its redraw.
        pub DECAL_INSTANCES = PARTICLE_BUFFERS + ParticleIds::BUFFERS, 1;
        pub REDRAW_INSTANCES = DECAL_INSTANCES + 1, 1;
        /// The table of object ranges, which the vertex shaders of custom materials that read an
        /// instance's index or an object's id search.
        pub OBJECT_RANGES = REDRAW_INSTANCES + 1, 1;
        /// Each camera view's list of reflection probes, one slot per view.
        pub PROBE_LISTS = OBJECT_RANGES + 1, 1;
        /// The subsurface objects' bucket table and bucket records, which the subsurface view's
        /// culling reads.
        pub SUBSURFACE_BUCKETS = PROBE_LISTS + 1, 1;
        pub SUBSURFACE_RECORDS = SUBSURFACE_BUCKETS + 1, 1;
        /// The tone view's bucket table and bucket records, which its culling reads.
        pub TONE_BUCKETS = SUBSURFACE_RECORDS + 1, 1;
        pub TONE_RECORDS = TONE_BUCKETS + 1, 1;
        /// The uniform buffer of the subsurface blur's steps.
        pub SUBSURFACE = TONE_RECORDS + 1, 1;
        /// The uniform buffer of the physical sky's values.
        pub PHYSICAL_SKY = SUBSURFACE + 1, 1;
        /// The uniform buffers of the map of the clouds' shadows: its own, then its sky's values.
        pub CLOUD_SHADOW = PHYSICAL_SKY + 1, 2;
        /// The uniform buffer of the map of the highest casters in the sun's shadow map.
        pub SUN_REACH = CLOUD_SHADOW + 2, 1;
        /// The uniform buffer of the full-screen passes' blocks.
        pub FULLSCREEN = SUN_REACH + 1, 1;
        /// The uniform buffer of screen-space reflections' steps.
        pub SSR = FULLSCREEN + 1, 1;
        /// The uniform buffer of screen-space bounce light's steps.
        pub BOUNCE = SSR + 1, 1;
        /// The uniform buffer of the bounce light's measure, and the buffer that its counts copy
        /// into.
        pub BOUNCE_MEASURE = BOUNCE + 1, 1;
        pub BOUNCE_READ = BOUNCE_MEASURE + 1, 1;
        /// The uniform buffer of the volumetric fog's steps (see [`crate::fog_volume`]).
        pub FOG_VOLUME = BOUNCE_READ + 1, 1;
        /// The automatic exposure's meter: its uniform buffer, its histogram and its stored
        /// exposure.
        pub EXPOSURE = FOG_VOLUME + 1, 1;
        pub EXPOSURE_HISTOGRAM = EXPOSURE + 1, 1;
        pub EXPOSURE_STATE = EXPOSURE_HISTOGRAM + 1, 1;
        /// The uniform buffer of local exposure's steps.
        pub LOCAL_EXPOSURE = EXPOSURE_STATE + 1, 1;
        /// The still-camera accumulation's blend's values.
        pub ACCUMULATE = LOCAL_EXPOSURE + 1, 1;
        /// The settings of the final pass's still build, which draws a still view's accumulated
        /// color.
        pub STILL_SETTINGS = ACCUMULATE + 1, 1;
        /// The uniform buffer of temporal anti-aliasing's resolve.
        pub TAA = STILL_SETTINGS + 1, 1;
        /// Each feature-instance draw's per-instance world rows, the camera-relative rows that the
        /// draw reads and its count word, three ids from `FEATURE_INSTANCES + 3 * (id - 1)`.
        pub FEATURE_INSTANCES = TAA + 1, 3 * crate::feature_instances::MAX_FEATURE_INSTANCES;
        /// The uniform buffer of the conversion's block: the camera's absolute world position.
        pub FEATURE_ROWS_BLOCK =
            FEATURE_INSTANCES + 3 * crate::feature_instances::MAX_FEATURE_INSTANCES,
            1;
        /// The buffers of GPU picking's reads, one for each read that may wait for the GPU.
        pub PICK_BUFFERS = PROBE_TEXTURES + 4, crate::pick::RING as u32;
        /// The buffers of compute pass reads, one for each read that may wait for the GPU. The id
        /// after the pick's buffers stays unused, so the pick's group can sit with the other
        /// groups.
        pub PASS_READ_BUFFERS = PICK_BUFFERS + crate::pick::RING as u32 + 1,
            crate::readback::RING as u32;
        /// The buffers of the sky maps' light captures, one for each read that may wait for the
        /// GPU.
        pub SKY_LIGHT_BUFFERS = PASS_READ_BUFFERS + crate::readback::RING as u32,
            crate::sky_maps::LIGHT_RING as u32;
        /// The buffers of the occlusion check's reads of the camera's counts, one for each read
        /// that may wait for the GPU.
        pub OCCLUSION_READ_BUFFERS = SKY_LIGHT_BUFFERS + crate::sky_maps::LIGHT_RING as u32,
            super::occlusion_check::READ_RING as u32;
        /// The uniform buffer of the compute passes' blocks, in the gap after the cluster levels'
        /// per-view buffers, which leaves the page buffers and the texture store's groups above
        /// them their own numbers.
        pub COMPUTE = CLUSTER_BUFFERS + 5 * MAX_VIEW_IDS as u32, 1;
        /// Each camera view's uniform block of its light depth reduction.
        LIGHT_DEPTH_PARAMS = FEATURE_ROWS_BLOCK + 1, MAX_VIEW_IDS as u32;
        /// The depth reduction that the light clusters' fit reads: the nearest and farthest
        /// reversed depth of the last frame.
        pub LIGHT_REDUCTION = LIGHT_DEPTH_PARAMS + MAX_VIEW_IDS as u32, 1;
        /// Mesh page `p` keeps its vertices in buffer `PAGES + 2p` and its indices in the next one.
        /// The pages come last, since their count grows with the scene's vertex layouts and meshes.
        pub PAGES = LIGHT_REDUCTION + 1, FALLBACK_IDS - PAGES;
        /// The buffer of the blocks that the fragment forms of layered compute passes read.
        pub FALLBACK_BLOCKS = FALLBACK_IDS, 1;
    }

    pub const fn frame(view: ViewId) -> u32 {
        VIEW_BUFFERS + 4 * view.index() as u32
    }

    pub const fn cull_params(view: ViewId) -> u32 {
        frame(view) + 1
    }

    pub const fn visible(view: ViewId) -> u32 {
        frame(view) + 2
    }

    pub const fn indirect(view: ViewId) -> u32 {
        frame(view) + 3
    }

    pub const fn sorted(view: ViewId) -> u32 {
        SORTED + view.index() as u32
    }

    pub const fn light_grid(view: ViewId) -> u32 {
        LIGHT_BUFFERS + 3 * view.index() as u32
    }

    pub const fn lights(view: ViewId) -> u32 {
        light_grid(view) + 1
    }

    pub const fn light_params(view: ViewId) -> u32 {
        light_grid(view) + 2
    }

    pub const fn cluster_runs(view: ViewId) -> u32 {
        CLUSTER_BUFFERS + 5 * view.index() as u32
    }

    pub const fn cluster_offsets(view: ViewId) -> u32 {
        cluster_runs(view) + 1
    }

    pub const fn cluster_list(view: ViewId) -> u32 {
        cluster_runs(view) + 2
    }

    pub const fn cluster_draws(view: ViewId) -> u32 {
        cluster_runs(view) + 3
    }

    pub const fn cluster_params(view: ViewId) -> u32 {
        cluster_runs(view) + 4
    }

    pub const fn skinned(buffer: u32) -> u32 {
        SKINNED + buffer
    }

    pub const fn pyramid(view: ViewId) -> u32 {
        OCCLUSION + 2 * view.index() as u32
    }

    pub const fn pyramid_params(view: ViewId) -> u32 {
        pyramid(view) + 1
    }

    pub const fn last_matrices(copy: usize) -> u32 {
        LAST_MATRICES + copy as u32
    }

    pub const fn last_skinned(copy: usize, buffer: u32) -> u32 {
        LAST_SKINNED + copy as u32 * super::skin::MAX_SKINNED_BUFFERS + buffer
    }

    /// The copy of the last frame's vertices of the skinned vertex buffer `id` that a frame of
    /// `parity` reads: the other parity's.
    pub const fn last_skinned_of(id: u32, parity: usize) -> u32 {
        last_skinned(1 - parity, id - SKINNED)
    }

    pub const fn feature_instances(id: u32) -> u32 {
        FEATURE_INSTANCES + 3 * (id - 1)
    }

    pub const fn feature_relative(id: u32) -> u32 {
        feature_instances(id) + 1
    }

    pub const fn feature_count(id: u32) -> u32 {
        feature_instances(id) + 2
    }

    pub const fn light_depth_params(view: ViewId) -> u32 {
        LIGHT_DEPTH_PARAMS + view.index() as u32
    }

    id_table! { TEXTURES:
        /// The blank texture array that frame groups bind while the scene has no probe and no area
        /// light. The probes own the frame group's shared array, which holds the light tables'
        /// layers too ([`crate::probes::ProbeTextures`]).
        pub BLANK_PROBES = 1, 1;
        /// The custom values of materials: one row of texels per material, then three.js's table of
        /// the split-sum terms of specular light in the columns after the first rows.
        pub CUSTOM_VALUES = BLANK_PROBES + 1, 1;
        /// The final pass's blank color grading table, which it binds while the sketch sets none.
        pub BLANK_LUT = CUSTOM_VALUES + 1, 1;
        /// The blank cube that the frame's groups bind while the scene has no environment.
        pub BLANK_ENVIRONMENT = BLANK_LUT + 1, 1;
        /// The blank 3D texture that the frame's groups bind while the scene has no light probe
        /// grid.
        pub BLANK_PROBE_GRID = BLANK_ENVIRONMENT + 1, 1;
        /// Every animated instance's skinning matrices (see [`crate::skinning`]).
        pub JOINTS = BLANK_PROBE_GRID + 1, 1;
        /// Every morphed mesh's deltas, in half floats (see [`crate::morph`]).
        pub MORPHS = JOINTS + 1, 1;
        /// Every morphed object's weights (see [`crate::morph`]).
        pub MORPH_WEIGHTS = MORPHS + 1, 1;
        /// The texture that frame groups bind in place of ambient occlusion's while it draws none.
        pub BLANK_AO = MORPH_WEIGHTS + 1, 1;
        /// The final pass's blank outline texture, which it binds while no outline draws.
        pub BLANK_OUTLINE = BLANK_AO + 1, 1;
        /// The texture that custom effects bind in place of the scene's depth when they read none.
        pub BLANK_EFFECT_DEPTH = BLANK_OUTLINE + 1, 1;
        /// The texel that custom effects bind in place of bloom's level when they read none.
        pub BLANK_EFFECT_BLOOM = BLANK_EFFECT_DEPTH + 1, 1;
        /// The first step of the two-step pass's own blank color grading table and outline texture,
        /// which it owns so that it never destroys the final pass's.
        pub OUTPUT_BLANK_LUT = BLANK_EFFECT_BLOOM + 1, 1;
        pub OUTPUT_BLANK_OUTLINE = OUTPUT_BLANK_LUT + 1, 1;
        /// The offset from each view's camera to each grid cell, which the culling pass reads: one
        /// row per view (see [`super::cull`]).
        pub CELL_OFFSETS = OUTPUT_BLANK_OUTLINE + 1, 1;
        /// The texel that frame groups bind in place of the copy of the camera's opaque color while
        /// nothing lets light through.
        pub BLANK_TRANSMISSION = CELL_OFFSETS + 1, 1;
        /// The row values of instance batches, two texels per source, which the vertex shaders of
        /// rows with row values read.
        pub ROW_VALUES = BLANK_TRANSMISSION + 1, 1;
        /// The texel that particle systems bind in place of a view's depth copy.
        pub BLANK_PARTICLE_DEPTH = ROW_VALUES + 1, 1;
        /// The texel that custom materials bind in place of the copy of the camera's opaque depth.
        pub BLANK_SCENE_DEPTH = BLANK_PARTICLE_DEPTH + 1, 1;
        /// The texel that particle systems without a wind field bind in its place.
        pub BLANK_PARTICLE_WIND = BLANK_SCENE_DEPTH + 1, 1;
        /// The physical sky's tables and panorama.
        pub SKY_TABLES = BLANK_PARTICLE_WIND + 1, crate::physical_sky::TEXTURES;
        /// The moment layer's two lookup tables, which it makes at its first use.
        pub MOMENT_AREA = SKY_TABLES + crate::physical_sky::TEXTURES, 1;
        pub MOMENT_SEARCH = MOMENT_AREA + 1, 1;
        /// The noise field of the volumetric cloud tier, which the renderer makes at its first use.
        pub CLOUD_NOISE = MOMENT_SEARCH + 1, 1;
        /// The view of the layer that holds the map of the clouds' shadows.
        pub CLOUD_SHADOW_VIEW = CLOUD_NOISE + 1, 1;
        /// The texels that the map binds in the place of the noise field and of the sky's tables.
        pub CLOUD_SHADOW_FIELD = CLOUD_SHADOW_VIEW + 1, 2;
        /// The views of the layers that hold the highest casters of the sun's cascades.
        pub SUN_REACH_VIEWS = CLOUD_SHADOW_FIELD + 2, crate::sun_reach::LAYERS;
        /// The texel that a full-screen pass without an input image reads, and the one that it
        /// binds in place of the scene's depth when it reads none.
        pub BLANK_PASS_COLOR = SUN_REACH_VIEWS + crate::sun_reach::LAYERS, 1;
        pub BLANK_PASS_DEPTH = BLANK_PASS_COLOR + 1, 1;
        /// The first joint of the skin of each scene slot that the vertex shaders skin, which the
        /// culling pass copies into the instances of buckets that such objects share.
        pub SKIN_FIRSTS = BLANK_PASS_DEPTH + 1, 1;
        /// The start distance and the end distance of every source's distance range, which the
        /// culling pass reads.
        pub INSTANCE_RANGES = SKIN_FIRSTS + 1, 1;
        /// The two copies of the last frame's joint texture, one for each frame parity.
        LAST_JOINTS = INSTANCE_RANGES + 1, 2;
        /// The texel that the motion view's frame groups bind in place of the last frame's joints
        /// before the scene skins.
        pub BLANK_JOINTS = LAST_JOINTS + 2, 1;
        /// The texture of one texel that the motion debug view reads in place of the motion target
        /// where the device draws none.
        pub BLANK_MOTION = BLANK_JOINTS + 1, 1;
        /// The map of one texel that the motion view's buckets without a map bind.
        pub BLANK_MAP = BLANK_MOTION + 1, 1;
        /// The automatic exposure's cells, its texel, which the final pass reads, and its stored
        /// texel.
        pub EXPOSURE_CELLS = BLANK_MAP + 1, 1;
        pub EXPOSURE_TEXEL = EXPOSURE_CELLS + 1, 1;
        pub EXPOSURE_STORED = EXPOSURE_TEXEL + 1, 1;
        /// The grid of counts that the bounce light's measure draws.
        pub BOUNCE_COUNTS = EXPOSURE_STORED + 1, 1;
        /// The targets of local exposure's steps.
        pub LOCAL_EXPOSURE_TEXTURES = BOUNCE_COUNTS + 1, crate::local_exposure::STEPS as u32;
        /// The blank color grading table and outline mask that the final pass's still build owns,
        /// so that it never destroys the final pass's.
        pub STILL_BLANK_LUT = LOCAL_EXPOSURE_TEXTURES + crate::local_exposure::STEPS as u32, 1;
        pub STILL_BLANK_OUTLINE = STILL_BLANK_LUT + 1, 1;
        /// Two pairs of the reflection probes' maps and the chain that each probe's filter draws
        /// through (see [`crate::probes::ProbeTextures`]).
        pub PROBE_TEXTURES = STILL_BLANK_OUTLINE + 1, 4;
        /// The render graph's textures, from this id on.
        pub TARGETS = OCCLUSION_READ_BUFFERS + super::occlusion_check::READ_RING as u32,
            crate::frame_graph::PLAN_TEXTURE_IDS;
        /// One view for each compute pass's two states, after every id the render graph can take. A
        /// view of a texture takes its id from the textures' table.
        pub COMPUTE_VIEWS = TARGETS + crate::frame_graph::PLAN_TEXTURE_IDS, 2 * MAX_VIEWS as u32;
        /// The two state textures of each compute pass, after the state views.
        pub COMPUTE_STATES = COMPUTE_VIEWS + 2 * MAX_VIEWS as u32, 2 * MAX_VIEWS as u32;
        /// The texture arrays of materials' maps, two ids for each. They come after every other id
        /// of the textures' table but the fallback's, since their count grows with the scene.
        pub TEXTURE_ARRAYS = COMPUTE_STATES + 2 * MAX_VIEWS as u32, 2 * crate::textures::MAX_ARRAYS;
        /// The scratch texture of each compute pass's fragment form, by its view's place.
        pub FALLBACK_SCRATCH = FALLBACK_IDS, MAX_VIEWS as u32;
        /// The views of each fragment form's target: two states of up to
        /// [`MAX_FALLBACK_LAYERS`](crate::fullscreen::MAX_FALLBACK_LAYERS) layers.
        pub FALLBACK_VIEWS = FALLBACK_SCRATCH + MAX_VIEWS as u32,
            2 * MAX_VIEWS as u32 * crate::fullscreen::MAX_FALLBACK_LAYERS;
    }

    pub const fn last_joints(copy: usize) -> u32 {
        LAST_JOINTS + copy as u32
    }

    id_table! { SAMPLER_IDS:
        /// The comparison sampler of the shadow atlas.
        pub SHADOW_SAMPLER = 1, 1;
        /// The linear sampler of bloom's steps and of the final pass's bloom build.
        pub BLOOM_SAMPLER = 2, 1;
        /// The linear sampler of the final pass's color grading table.
        pub LUT_SAMPLER = 3, 1;
        /// The sampler of the environment's cube texture.
        pub ENVIRONMENT_SAMPLER = 4, 1;
        /// The sampler that reads four texels of the shadow map at once.
        pub SHADOW_TEXEL_SAMPLER = 5, 1;
        /// The linear sampler of the custom effects.
        pub EFFECT_SAMPLER = 6, 1;
        /// The linear sampler of depth of field's steps.
        pub DOF_SAMPLER = 7, 1;
        /// The physical sky's samplers.
        pub SKY_SAMPLERS = 8, crate::physical_sky::SAMPLERS;
        /// The sampler of the motion view's blank map and of the motion debug view's step.
        pub MOTION_SAMPLER = SKY_SAMPLERS + crate::physical_sky::SAMPLERS, 1;
        /// The linear sampler of the full-screen passes.
        pub FULLSCREEN_SAMPLER = MOTION_SAMPLER + 1, 1;
        /// The linear sampler of the volumetric fog's steps.
        pub FOG_SAMPLER = FULLSCREEN_SAMPLER + 1, 1;
        /// The linear sampler of the automatic exposure's meter.
        pub EXPOSURE_SAMPLER = FOG_SAMPLER + 1, 1;
        /// The linear sampler of local exposure's steps.
        pub LOCAL_EXPOSURE_SAMPLER = EXPOSURE_SAMPLER + 1, 1;
        /// The linear sampler of the first step of the two-step pass's color grading table, which
        /// it owns so that it never destroys the final pass's.
        pub OUTPUT_LUT_SAMPLER = LOCAL_EXPOSURE_SAMPLER + 1, 1;
        /// The color grading table's sampler that the final pass's still build owns.
        pub STILL_LUT_SAMPLER = OUTPUT_LUT_SAMPLER + 1, 1;
        /// The linear sampler of temporal anti-aliasing's history.
        pub TAA_SAMPLER = STILL_LUT_SAMPLER + 1, 1;
        /// The linear sampler of the moment layer's lookup tables and of its anti-aliasing steps.
        pub MOMENT_SAMPLER = TAA_SAMPLER + 1, 1;
        /// The repeating linear sampler of the volumetric cloud tier's noise field.
        pub CLOUD_SAMPLER = MOMENT_SAMPLER + 1, 1;
        /// The linear sampler of each view's cloud history.
        pub CLOUD_HISTORY_SAMPLER = CLOUD_SAMPLER + 1, HISTORIES as u32;
        /// The sampler of the texel that particle systems without a wind field bind.
        pub PARTICLE_WIND_SAMPLER = CLOUD_HISTORY_SAMPLER + HISTORIES as u32, 1;
        /// The linear sampler of motion blur's steps.
        pub MOTION_BLUR_SAMPLER = PARTICLE_WIND_SAMPLER + 1, 1;
        /// The sampler of the texels that the map of the clouds' shadows binds in others' places.
        pub CLOUD_SHADOW_SAMPLER = MOTION_BLUR_SAMPLER + 1, 1;
        /// The samplers of materials' maps.
        pub SAMPLERS = CLOUD_SHADOW_SAMPLER + 1, FALLBACK_IDS - SAMPLERS;
    }

    id_table! { COMPUTE_PIPELINE_IDS:
        /// The compute pipeline of each compute pass, from this id on, by its view's place. The
        /// engine's own compute pipelines take the low numbers.
        pub COMPUTE_PIPELINES = 100, MAX_VIEWS as u32;
        pub CULL = 1, 1;
        /// The light clustering pass's pipelines, in the order it dispatches them.
        pub LIGHT_COUNT = 2, 1;
        pub LIGHT_PLACE = 3, 1;
        pub LIGHT_WRITE = 4, 1;
        /// The skinning pass's pipelines: for vertex formats without a tangent, and with one, then
        /// the same for formats whose color the pass morphs.
        pub SKIN = 5, 1;
        pub SKIN_TANGENT = 6, 1;
        pub SKIN_COLOR = 7, 1;
        pub SKIN_TANGENT_COLOR = 8, 1;
        /// The pipelines of occlusion culling: its two phases and the depth pyramid's.
        pub OCCLUSION_EARLY = 9, 1;
        pub OCCLUSION_LATE = 10, 1;
        pub PYRAMID = 11, 1;
        /// The automatic exposure's histogram and adaptation.
        pub EXPOSURE_BINS = 12, 1;
        pub EXPOSURE_ADAPT = 13, 1;
        /// The motion view's culling pipeline.
        pub CULL_MOTION = 14, 1;
        /// The conversion of feature-instance rows to camera-relative rows.
        pub FEATURE_ROWS = 15, 1;
        /// The light clusters' depth reduction, and the same from a multisampled depth target.
        pub LIGHT_DEPTH = 16, 1;
        pub LIGHT_DEPTH_MS = 17, 1;
        pub LIGHT_DEPTH_CLEAR = 18, 1;
        pub LIGHT_DEPTH_CLEAR_MS = 19, 1;
        /// The fit that light clustering runs first, which writes the grid's header.
        pub LIGHT_FIT = 20, 1;
        /// The order of each view's culled instances, and the two passes that order a large
        /// bucket's.
        pub CULL_ORDER = 21, 1;
        pub CULL_ORDER_PREFIX = 22, 1;
        pub CULL_ORDER_PLACE = 23, 1;
        /// The cluster pass's one compute pipeline.
        pub CLUSTER = CLUSTER_INDICES + 1, 1;
    }

    id_table! { BIND_GROUPS:
        /// Each view's bind groups: the frame group of its render pipelines, its culling group, and
        /// the group of the pipelines that read their instances by index.
        VIEW_GROUPS = 1, 3 * MAX_VIEW_IDS as u32;
        /// The final pass's group, after every view's.
        pub FINAL_GROUP = VIEW_GROUPS + 3 * MAX_VIEW_IDS as u32, 1;
        /// Each camera view's group of its light clustering dispatches, after the final pass's
        /// group.
        LIGHT_GROUPS = FINAL_GROUP + 1, MAX_VIEWS as u32;
        /// Each camera view's group of its depth prepass, after the light clustering groups.
        PREPASS_GROUPS = LIGHT_GROUPS + MAX_VIEWS as u32, MAX_VIEWS as u32;
        /// The first step of the two-step pass's group, after the depth prepass's groups.
        pub OUTPUT_GROUP = PREPASS_GROUPS + MAX_VIEWS as u32, 1;
        /// The second step of the two-step pass's group, which reads the first step's target.
        pub PRESENT_GROUP = OUTPUT_GROUP + 1, 1;
        /// The bind group of each step of bloom, after the groups of the depth prepass.
        pub BLOOM_GROUPS = PRESENT_GROUP + 1, STEPS as u32;
        /// The skinning pass's bind group for each of its segments, by their order, after bloom's.
        pub SKIN_GROUPS = BLOOM_GROUPS + STEPS as u32, super::skin::MAX_SEGMENTS;
        /// The joint texture's bind group, which pipelines that skin in the vertex shader read.
        pub JOINTS_GROUP = SKIN_GROUPS + super::skin::MAX_SEGMENTS, 1;
        /// The bind group of each step of ambient occlusion, after the joint texture's.
        pub AO_GROUPS = JOINTS_GROUP + 1, AO_STEPS as u32;
        /// The bind group of capsule shadows' pass, after ambient occlusion's.
        pub CAPSULE_GROUP = AO_GROUPS + AO_STEPS as u32, 1;
        /// The background's bind group, after capsule shadows'.
        pub BACKGROUND_GROUP = CAPSULE_GROUP + 1, 1;
        /// The bind group of a sky layer's values, after the background's.
        pub BACKGROUND_LAYER_GROUP = BACKGROUND_GROUP + 1, 1;
        /// The bind group of the analytic sky's volumetric cloud draw, after the layer's.
        pub CLOUD_GROUP = BACKGROUND_LAYER_GROUP + 1, 1;
        /// The bind groups of each view's two cloud histories, after the cloud draw's.
        pub CLOUD_HISTORY_GROUPS = CLOUD_GROUP + 1, 2 * HISTORIES as u32;
        /// Each camera view's group of its depth pyramid, after the cloud histories'.
        PYRAMID_GROUPS = CLOUD_HISTORY_GROUPS + 2 * HISTORIES as u32, MAX_VIEWS as u32;
        /// The bind group of each custom effect, and of each group of joined effects, after the
        /// depth pyramids'.
        pub EFFECT_GROUPS = PYRAMID_GROUPS + MAX_VIEWS as u32, EffectPass::GROUPS;
        /// The bind group of the copy of each view's image into its target, after the effects'.
        pub VIEW_COPY_GROUPS = EFFECT_GROUPS + EffectPass::GROUPS, MAX_VIEWS as u32;
        /// The bind group of each step of depth of field, after the copies'.
        pub DOF_GROUPS = VIEW_COPY_GROUPS + MAX_VIEWS as u32, DOF_STEPS as u32;
        /// The bind group of the copy of the camera's opaque color, after depth of field's.
        pub TRANSMISSION_GROUP = DOF_GROUPS + DOF_STEPS as u32, 1;
        /// The bind group of each step of the subsurface blur, after the copy's.
        pub SUBSURFACE_GROUPS = TRANSMISSION_GROUP + 1, SUBSURFACE_STEPS as u32;
        /// The bind groups of the weighted layer's composite and depth copy, after the blur's.
        pub WEIGHTED_GROUPS = SUBSURFACE_GROUPS + SUBSURFACE_STEPS as u32, WeightedIds::GROUPS;
        /// Each particle system's bind group, after the weighted layer's.
        pub PARTICLE_GROUPS = WEIGHTED_GROUPS + WeightedIds::GROUPS, ParticleIds::GROUPS;
        /// Each camera view's group of its depth copy for soft particles, after the systems'.
        pub PARTICLE_DEPTH_GROUPS = PARTICLE_GROUPS + ParticleIds::GROUPS, MAX_VIEWS as u32;
        /// The bind group of the copy of the camera's opaque depth that soft particles read.
        pub PARTICLE_DEPTH_COPY_GROUP = PARTICLE_DEPTH_GROUPS + MAX_VIEWS as u32, 1;
        /// Each camera view's frame group of the lit particle systems, after the copy's.
        pub PARTICLE_FRAME_GROUPS = PARTICLE_DEPTH_COPY_GROUP + 1, MAX_VIEWS as u32;
        /// The physical sky's bind groups, after the particles'.
        pub SKY_GROUPS = PARTICLE_FRAME_GROUPS + MAX_VIEWS as u32, crate::physical_sky::GROUPS;
        /// The bind groups of the map of the clouds' shadows.
        pub CLOUD_SHADOW_GROUP = SKY_GROUPS + crate::physical_sky::GROUPS, 3;
        /// The bind group of the shadow map, for the highest casters of its cascades.
        pub SUN_REACH_GROUP = CLOUD_SHADOW_GROUP + 3, 1;
        /// The bind group of each full-screen pass, by its view's place, after the physical sky's.
        pub FULLSCREEN_GROUPS = SUN_REACH_GROUP + 1, MAX_VIEWS as u32;
        /// The bind group of each step of screen-space reflections, after the full-screen passes'.
        pub SSR_GROUPS = FULLSCREEN_GROUPS + MAX_VIEWS as u32, crate::ssr::STEPS as u32;
        /// The bind group of each step of screen-space bounce light, after screen-space
        /// reflections'.
        pub BOUNCE_GROUPS = SSR_GROUPS + crate::ssr::STEPS as u32, crate::bounce::GROUPS;
        /// The bind group of the motion debug view's step, and of the blank map of the motion view,
        /// after screen-space bounce light's.
        pub MOTION_VIEW_GROUP = BOUNCE_GROUPS + crate::bounce::GROUPS, 1;
        pub BLANK_MAP_GROUP = MOTION_VIEW_GROUP + 1, 1;
        /// The bind group of the still-camera accumulation's blend, after the motion view's.
        pub ACCUMULATE_GROUP = BLANK_MAP_GROUP + 1, 1;
        /// The bind group of the final pass's still build.
        pub STILL_GROUP = ACCUMULATE_GROUP + 1, 1;
        /// The bind group of the scene depth that the decal pass reads, after the still build's.
        pub DECAL_DEPTH_GROUP = STILL_GROUP + 1, 1;
        /// The decal pass's frame group, after its depth's.
        pub DECAL_FRAME_GROUP = DECAL_DEPTH_GROUP + 1, 1;
        /// The first of two bind groups that custom materials which read the scene's depth bind:
        /// the blank texel, then the copy of the camera's opaque depth.
        pub MATERIAL_SCENE_GROUPS = DECAL_FRAME_GROUP + 1, 2;
        /// The bind groups of the volumetric fog's steps, after the materials' scene groups.
        pub FOG_GROUPS = MATERIAL_SCENE_GROUPS + 2, crate::fog_volume::GROUPS;
        /// The bind groups of the automatic exposure's meter, after the fog's.
        pub EXPOSURE_GROUPS = FOG_GROUPS + crate::fog_volume::GROUPS, crate::exposure::GROUPS;
        /// The bind group of each step of local exposure, after the meter's.
        pub LOCAL_EXPOSURE_GROUPS = EXPOSURE_GROUPS + crate::exposure::GROUPS, crate::local_exposure::STEPS as u32;
        /// The motion view's frame group for each frame parity.
        MOTION_FRAME_GROUPS = LOCAL_EXPOSURE_GROUPS + crate::local_exposure::STEPS as u32, 2;
        /// The first of each view's frame group for the builds of parallax occlusion mapping, after
        /// the motion view's: [`frame_group`] without the copy of the opaque color, which no
        /// parallax build reads. A parallax material reads the displacement map in the fragment
        /// stage as well as the vertex stage, so its maps' group holds one more sampled texture
        /// than any other material's, and this group keeps that stage within WebGPU's default
        /// count. Only WebGPU has it.
        pub PARALLAX_FRAME_GROUPS = MOTION_FRAME_GROUPS + 2, MAX_VIEW_IDS as u32;
        /// Each scene view's frame group for the opaque pass while materials cast tinted shadows,
        /// which binds the shadow tint map in place of the copy of the opaque color.
        pub TINT_FRAME_GROUPS = PARALLAX_FRAME_GROUPS + MAX_VIEW_IDS as u32, MAX_VIEW_IDS as u32;
        /// Group 0 of each compute pass, from this id on, by its view's place, after the parallax
        /// frame groups.
        pub COMPUTE_GROUPS = TINT_FRAME_GROUPS + MAX_VIEW_IDS as u32, MAX_VIEWS as u32;
        /// Group 0 of each compute pass's second state, after the first states' groups.
        pub COMPUTE_HISTORY_GROUPS = COMPUTE_GROUPS + MAX_VIEWS as u32, MAX_VIEWS as u32;
        /// The conversion's group for each feature-instance draw, from this id on by the draw's id
        /// less one, after the compute passes' groups.
        pub FEATURE_ROWS_GROUPS = COMPUTE_HISTORY_GROUPS + MAX_VIEWS as u32,
            crate::feature_instances::MAX_FEATURE_INSTANCES;
        /// The bind groups of temporal anti-aliasing's resolve and copy, after the conversions'.
        pub TAA_GROUPS = FEATURE_ROWS_GROUPS + crate::feature_instances::MAX_FEATURE_INSTANCES,
            TAA_STEPS as u32;
        /// The bind groups of the moment layer's steps, after temporal anti-aliasing's.
        pub MOMENT_GROUPS = TAA_GROUPS + TAA_STEPS as u32, MomentIds::GROUPS;
        /// Each camera view's frame group that carries the moment store, after the layer's steps'.
        pub MOMENT_FRAME_GROUPS = MOMENT_GROUPS + MomentIds::GROUPS, MAX_VIEWS as u32;
        /// Each camera view's group of its light depth reduction, after the moment layer's frame
        /// groups and before the texture store's groups, whose ids run on from here.
        pub LIGHT_DEPTH_GROUPS = MOMENT_FRAME_GROUPS + MAX_VIEWS as u32, MAX_VIEW_IDS as u32;
        /// The bind groups of the one-sample layer's composite and depth copy, after the light
        /// depth reductions'.
        pub SINGLE_GROUPS = LIGHT_DEPTH_GROUPS + MAX_VIEW_IDS as u32, SingleIds::GROUPS;
        /// The bind group of each view's light clustering pass, after the one-sample layer's. It
        /// numbers with the other groups, not with the buffers, so that another pass's group cannot
        /// take its id.
        pub CLUSTER_GROUPS = SINGLE_GROUPS + SingleIds::GROUPS, MAX_VIEW_IDS as u32;
        /// The bind group of GPU picking's resolve pass, after the light clustering groups. It
        /// numbers with the other groups, not with the buffers, so that a view's cull group cannot
        /// take its id.
        pub PICK_GROUP = CLUSTER_GROUPS + MAX_VIEW_IDS as u32, 1;
        /// The bind group of each step of motion blur, after the pick's.
        pub MOTION_BLUR_GROUPS = PICK_GROUP + 1, crate::motion_blur::STEPS as u32;
        /// The bind groups of materials' maps, after motion blur's.
        pub TEXTURE_GROUPS = MOTION_BLUR_GROUPS + crate::motion_blur::STEPS as u32, FALLBACK_IDS - TEXTURE_GROUPS;
        /// The bind group of each layer that the fragment form of a compute pass draws.
        pub FALLBACK_GROUPS = FALLBACK_IDS,
            MAX_VIEWS as u32 * crate::fullscreen::MAX_FALLBACK_LAYERS;
    }

    /// Each view's bind groups: the frame group of its render pipelines, its culling group, and
    /// the group of the pipelines that read their instances by index.
    pub const fn frame_group(view: ViewId) -> u32 {
        VIEW_GROUPS + 3 * view.index() as u32
    }

    pub const fn cull_group(view: ViewId) -> u32 {
        frame_group(view) + 1
    }

    pub const fn index_group(view: ViewId) -> u32 {
        frame_group(view) + 2
    }

    /// Each camera view's group of its light clustering dispatches, after the final pass's group.
    pub const fn light_group(view: ViewId) -> u32 {
        LIGHT_GROUPS + view.index() as u32
    }

    /// Each camera view's group of its depth prepass, after the light clustering groups.
    pub const fn prepass_group(view: ViewId) -> u32 {
        PREPASS_GROUPS + view.index() as u32
    }

    /// Each camera view's group of its depth pyramid, after the cloud histories'.
    pub const fn pyramid_group(view: ViewId) -> u32 {
        PYRAMID_GROUPS + view.index() as u32
    }

    pub const fn motion_frame_group(parity: usize) -> u32 {
        MOTION_FRAME_GROUPS + parity as u32
    }

    /// Each view's frame group for the parallax builds, which the passes bind in place of
    /// [`frame_group`].
    pub const fn frame_parallax_group(view: ViewId) -> u32 {
        PARALLAX_FRAME_GROUPS + view.index() as u32
    }

    /// Each scene view's frame group for the opaque pass while materials cast tinted shadows.
    pub const fn tint_frame_group(view: ViewId) -> u32 {
        TINT_FRAME_GROUPS + view.index() as u32
    }

    pub const fn feature_rows_group(id: u32) -> u32 {
        FEATURE_ROWS_GROUPS + id - 1
    }

    pub const fn moment_frame_group(view: ViewId) -> u32 {
        MOMENT_FRAME_GROUPS + view.index() as u32
    }

    pub const fn light_depth_group(view: ViewId) -> u32 {
        LIGHT_DEPTH_GROUPS + view.index() as u32
    }

    pub const fn cluster_group(view: ViewId) -> u32 {
        CLUSTER_GROUPS + view.index() as u32
    }

    id_table! { BUNDLES:
        /// Each view's bundle.
        VIEW_BUNDLES = 1, MAX_VIEW_IDS as u32;
        /// Each camera view's bundle of its depth prepass, after every view's bundle.
        PREPASS_BUNDLES = VIEW_BUNDLES + MAX_VIEW_IDS as u32, MAX_VIEW_IDS as u32;
        /// Each camera view's bundle of its occluders' pass, after every view's prepass bundle.
        OCCLUDER_BUNDLES = PREPASS_BUNDLES + MAX_VIEW_IDS as u32, MAX_VIEW_IDS as u32;
        /// Each shadow view's bundle of the casters' transmitted colors, after the occluders'.
        TINT_BUNDLES = OCCLUDER_BUNDLES + MAX_VIEW_IDS as u32, MAX_VIEW_IDS as u32;
    }

    pub const fn bundle(view: ViewId) -> u32 {
        VIEW_BUNDLES + view.index() as u32
    }

    /// Each camera view's bundle of its depth prepass, after every view's bundle.
    pub const fn prepass_bundle(view: ViewId) -> u32 {
        PREPASS_BUNDLES + view.index() as u32
    }

    /// Each camera view's bundle of its occluders' pass, after every view's prepass bundle.
    pub const fn occluders_bundle(view: ViewId) -> u32 {
        OCCLUDER_BUNDLES + view.index() as u32
    }

    /// Each shadow view's bundle of the casters' transmitted colors.
    pub const fn tint_bundle(view: ViewId) -> u32 {
        TINT_BUNDLES + view.index() as u32
    }

    /// The motion view's bundle for each frame parity: its own, and the place of a depth prepass's
    /// bundle, which the motion view has none of.
    pub const fn motion_bundle(parity: usize) -> u32 {
        if parity == 0 {
            bundle(ViewId::MOTION)
        } else {
            prepass_bundle(ViewId::MOTION)
        }
    }
}

/// The id of a view's frame uniform. A test that reads the buffer the builder writes for a view
/// asks for it here, so the numbering can move without the test pinning an old value.
pub use ids::frame as view_frame;

/// The id of a view's buffer of sorted instances, which its transparent pass draws from. A test
/// that counts a frame's writes of the buffer asks for it here.
pub use ids::sorted as sorted_instances;

/// The id of the decal pass's buffer of sorted instances. A test that counts its writes asks for
/// it here.
pub use ids::DECAL_INSTANCES;

/// The id of the redraw pass's buffer of sorted instances. A test that counts its writes asks for
/// it here.
pub use ids::REDRAW_INSTANCES;

/// The ids of a feature-instance draw's world-rows buffer and its count word, which the frame
/// makes and the page or the add-on's compute fills.
pub fn feature_buffer_ids(id: u32) -> (u32, u32) {
    (ids::feature_instances(id), ids::feature_count(id))
}

/// The id of the buffer that a feature-instance draw reads: the camera-relative rows that the
/// frame's conversion writes from the world rows, which the page and the add-on's compute fill.
pub fn feature_relative_buffer(id: u32) -> u32 {
    ids::feature_relative(id)
}

/// The id of a view's buffer of indirect draws, whose instance counts the frame copies a
/// feature-instance draw's count into.
pub fn view_indirect_buffer(view: ViewId) -> u32 {
    ids::indirect(view)
}

/// The ids of the scene's cluster patch table and its indices, which the cluster pass reads.
pub fn cluster_table_buffers() -> (u32, u32) {
    (ids::CLUSTER_PATCHES, ids::CLUSTER_INDICES)
}

/// Sizes the builder allocates once, what the device offers, and how its frames reach the canvas.
#[derive(Clone, Copy, Debug)]
pub struct RendererConfig {
    /// The scene color's target, the anti-aliasing mode and the canvas's transparency.
    pub canvas: CanvasOutput,
    /// True when the device has transient attachments, render targets that may stay in tile
    /// memory (`Capabilities::TRANSIENT_ATTACHMENTS`).
    pub transient_attachments: bool,
    pub max_materials: u32,
    /// Words of room in each frame's draw list at the start. A list grows when a frame needs more.
    pub draw_list_words: usize,
    /// The most words that a frame's draw list grows to. A frame that needs more fails.
    pub draw_list_limit: usize,
    /// The device's largest storage binding, at most [`MAX_USEFUL_BINDING_BYTES`]. It caps the
    /// builder's buffers and the sources it can draw.
    pub storage_binding_bytes: u32,
    /// True to cull only the sources of grid cells in view; false to cull every source, as a
    /// benchmark of cell culling compares.
    pub cell_culling: bool,
    /// The most point and spot lights that the camera's light grid lists.
    pub light_limits: LightLimits,
    /// True to draw each camera view's opaque objects' depth in a depth prepass, before the opaque
    /// pass shades them.
    pub depth_prepass: bool,
    /// True to draw the depth prepass in the mirror views too, for a benchmark that measures it.
    pub mirror_prepass: bool,
    /// Where to skin skinned meshes: in the vertex shader of each pass that draws them, or once
    /// per frame in the skinning pass, with its savings.
    pub skinning: SkinningMode,
    /// True when the vertex shaders of the culled buckets read each instance by index from
    /// storage buffers, where their templates can, instead of a copy that the culling shader
    /// writes. A test switch asks for it on core WebGPU (decision record D-23).
    pub index_instances: bool,
    /// True to cull each camera view in two phases against a depth pyramid of what it drew, so
    /// objects that others hide do not draw. It runs with or without the depth prepass.
    pub gpu_occlusion: bool,
    /// True to cull on the CPU and draw every bucket with `drawIndexed` and a known instance
    /// count, instead of drawing the GPU's indirect draws. A start-up probe picks it on a device
    /// where indirect draws are measurably slower (decision record D-174). It turns GPU occlusion
    /// culling and the `index_instances` test switch off, which both need the GPU's counts.
    pub direct_draws: bool,
    /// How the shadow cascades store depth.
    pub cascade_depth: CascadeDepth,
    /// The most slots that each layout gives, over its level sets, to the small sets whose slices
    /// hold a copy of every source of the set in each level, so no frame counts their copies.
    /// 0 counts the copies of every set in every frame, as the tests of the count ask.
    pub fixed_level_slots: u32,
    /// True to leave the draws of the buckets that a view cannot see out of the view's bundles, as
    /// `seen.rs` finds them, and out of a direct pass's draws when their count is 0. False restores
    /// the earlier draw lists: every bucket in each view's bundle, and on the direct path only a
    /// level bucket whose count is 0 left out.
    pub leave_out_unseen: bool,
}

impl Default for RendererConfig {
    fn default() -> Self {
        Self {
            canvas: CanvasOutput::default(),
            transient_attachments: false,
            max_materials: sizes::MAX_MATERIALS,
            draw_list_words: 16 * 1024,
            draw_list_limit: MAX_WORDS,
            storage_binding_bytes: sizes::PORTABLE_STORAGE_BINDING_BYTES,
            cell_culling: true,
            light_limits: LightLimits::default(),
            depth_prepass: false,
            mirror_prepass: false,
            skinning: SkinningMode::default(),
            index_instances: false,
            gpu_occlusion: false,
            direct_draws: false,
            cascade_depth: CascadeDepth::default(),
            fixed_level_slots: layout::FIXED_LEVEL_SLOTS,
            leave_out_unseen: true,
        }
    }
}

/// The bits of the views that draw only in some frames, in the set of those that must record their
/// bundles again.
struct StaleViews;

/// How many views of one kind, from the first, have bundles and groups that are up to date. Views
/// that leave the frame miss the changes meanwhile, so they record theirs again when they return.
struct Current(usize);

impl Current {
    /// Starts a frame that draws `now` views, all of which record again where something `changed`.
    /// Returns the first view that is not up to date without that.
    fn next(&mut self, now: usize, changed: bool) -> usize {
        let was = self.0;
        self.0 = if changed { now } else { was.max(now) };
        was
    }
}

impl StaleViews {
    const MOTION: u32 = 1;
    const OUTLINE: u32 = 2;
    const TONE: u32 = 4;
    const SKIN: u32 = 8;
    const ALL: u32 = Self::MOTION | Self::OUTLINE | Self::TONE | Self::SKIN;

    /// Takes `view` out of `stale`, and says whether it was there.
    fn take(stale: &mut u32, view: u32) -> bool {
        let was = *stale & view != 0;
        *stale &= !view;
        was
    }
}

/// Records one draw list per frame for the GPU-driven WebGPU path.
pub struct GpuDrivenRenderer {
    config: RendererConfig,
    settings: SceneSettings,
    /// The mesh pages' vertex and index buffers.
    meshes: MeshBuffers,
    pipelines: PipelineCache,
    lists: ParityLists,
    /// The upload bound that the frame just recorded used, for a later frame's retry.
    frame_bound: usize,
    graph: FrameGraph,
    /// The scene's layout, which the camera views draw.
    layout: Layout,
    /// The shadow casters' layout, which the shadow cascades draw.
    casters: Layout,
    /// The outlined objects' layout, which the outline view draws.
    outlined: Layout,
    /// The motion layout, which the motion view draws while a pass reads the motion.
    moving: Layout,
    /// True when the layouts were built while a pass reads the motion.
    layouts_moving: bool,
    /// True once the motion view's culling buffers exist.
    motion_made: bool,
    /// The views of [`StaleViews`] whose bundles and groups name something that changed since the
    /// view last drew.
    stale_views: u32,
    /// The motion view's objects and the last frame's data.
    motion: motion::Motion,
    /// The layouts' scratch for rebuilds, which they share.
    key_counts: KeyCounts,
    /// The shadow passes of the frame that the layouts were built for.
    layouts_shadowed: CasterPasses,
    /// True when the layouts were built while outlines are on.
    layouts_outlined: bool,
    /// True when the scene's layout was built while a pick waits, so its buckets hold the pick
    /// pipelines.
    layouts_picked: bool,
    /// True once the outline view's GPU objects exist.
    outline_made: bool,
    /// The layout of the objects whose material has a scatter radius, which the subsurface view
    /// draws.
    scattering: Layout,
    /// True when the layouts were built while the subsurface blur has taps.
    layouts_scattered: bool,
    /// True once the subsurface view's GPU objects exist.
    subsurface_made: bool,
    /// The layout of the objects whose material keeps its display color, which the tone view
    /// draws.
    tone: Layout,
    /// True when the layouts were built while some material keeps its display color.
    layouts_toned: bool,
    /// True once the tone view's GPU objects exist.
    tone_made: bool,
    /// The views whose depth prepass has its bind group.
    prepass_views: usize,
    /// Grid-cell culling: the scene's still objects in cell order, and each cell's box.
    cells: CellCulling,
    culling: Culling,
    /// The cluster levels' tables and each view's buffers.
    clusters: clusters::Clusters,
    /// The views' CPU culling on the direct-draw path.
    direct: Direct,
    /// Each camera view's depth pyramid, with occlusion culling.
    pyramids: Pyramids,
    /// The check that turns occlusion culling's passes off while they do not pay, the reads of the
    /// camera's counts that it judges by, and the buckets that the occluders' pass draws.
    check: occlusion_check::OcclusionCheck,
    count_reads: occlusion_check::CountReads,
    occluder_buckets: occlusion_check::OccluderBuckets,
    /// A number that changes each time the scene's layout is built, so a read names its layout.
    layout_epoch: u32,
    /// True when the check of what pieces cull changed a mesh's mode, which rebuilds the layouts.
    pieces_switched: bool,
    lines: LinesPass,
    /// The sources of the transparent pass, and each camera view's sorted rows.
    sorted: SortedLayout,
    transparent: Transparent,
    /// The decals, and the camera view's rows of them that the decal pass draws.
    decal_layout: SortedLayout,
    decals: Transparent,
    /// The opaque pairs, and the camera view's rows of them on the layers that decals skip, which
    /// draw again after the decals.
    redraw_layout: SortedLayout,
    redraws: Transparent,
    /// True when the redraw's layout holds the opaque pairs: some object is a decal, and decals
    /// skip some layers.
    redraws_built: bool,
    /// The depth texture that the decal pass's group binds, or `None` before the group exists.
    decal_depth_bound: Option<u32>,
    /// What the camera view's frame group binds, which the decal pass's frame group binds too.
    camera_frame: Option<FrameInputs>,
    /// True when the decal pass's frame group must be made again: the camera's frame group was
    /// made again, or the pass did not run in the last frame.
    decal_frame_stale: bool,
    background: BackgroundPass,
    /// The particle systems' GPU objects and draws.
    particles: ParticlePass,
    /// The physical sky's tables.
    physical_sky: PhysicalSkyPass,
    cloud_shadow: CloudShadowPass,
    sun_reach: SunReachPass,
    /// True once the volumetric cloud tier's noise field is on the GPU.
    cloud_noise_made: bool,
    /// The point and spot lights of each camera view.
    lights: LightGrids,
    /// The camera views whose light buffers exist, as a mask of view places.
    lights_made: u32,
    /// The pass that lists the lights of each cluster of each camera view's light grid.
    light_clusters: LightClusters,
    /// The depth reduction that fits each camera view's light slices to the depth.
    depths: LightDepths,
    /// The pass that skins the skinned meshes that some view draws.
    skinning: Skinning,
    /// Each camera view's values in the frame being recorded, or `None` for a view with no camera.
    frames: Vec<Option<ViewFrame>>,
    /// Each shadow cascade's values in the frame being recorded, or `None` for a cascade that the
    /// frame does not draw.
    cascade_frames: [Option<ViewFrame>; MAX_CASCADES],
    /// The tiles of the point and spot lights' shadow atlas.
    tiles: ShadowTiles,
    /// The camera views, the cascades and the tiles whose GPU objects exist.
    views_made: usize,
    /// True when each camera view's frame group has its form for the builds of parallax, which
    /// the scene's buckets with parallax bind. A first material with parallax needs them again.
    parallax_frames: bool,
    cascades_made: usize,
    /// True when the frame keeps the shadow tint map and records its passes.
    shadow_tint_on: bool,
    tiles_made: usize,
    /// The camera views, cascades and tiles whose bundles and groups are up to date.
    views_current: Current,
    cascades_current: Current,
    tiles_current: Current,
    /// True when the cascades' uniform block holds cascades, which receivers then read.
    cascades_held: bool,
    created: bool,
    /// True when the page draws fixed frames, as hold mode and a replay do: their
    /// first frame then creates every pipeline that a later frame draws with.
    fixed_frames: bool,
    /// True once a first frame has picked the draw path, which a lost GPU leaves as it is.
    path_picked: bool,
    /// The cluster pass's pipeline, which waits for a tree of cluster patches to draw.
    cluster_pipeline: Created,
    /// True from the creation of three.js's table of specular terms until a frame uploads it.
    dfg_pending: bool,
    /// The cube texture that the camera views' frame groups bind: the environment's, or the
    /// blank one.
    bound_environment: u32,
    /// The 3D texture that the frame groups bind: the grid's, or the blank one.
    bound_probe_grid: u32,
    /// The reflection probes' array that the camera views' frame groups bind, with its
    /// generation, or `None` for the blank one.
    bound_probes: Option<(u32, u32)>,
    /// True when the last frame wrote a view's list of probes, so the next writes the lists
    /// again even when the scene has no probe left.
    probes_listed: bool,
    /// The texel rows of the row values texture, 0 before it exists.
    value_rows: u32,
    /// GPU picking's GPU objects, while a page picks.
    pick: crate::pick::PickState,
    /// The views that draw each layout, as the sizing of the levels' copies reads them, and the
    /// offsets from each view's camera to the cells, which that sizing computes in turn.
    copy_views: Vec<copies::CopyView>,
    /// The shadow views that draw the casters' layout, as the sizing of the levels' copies reads
    /// them: each cascade, and each tile that draws in the frame.
    shadow_copy_views: Vec<copies::CopyView>,
    copy_offsets: crate::frame::CellOffsets,
    /// The capacity that each feature-instance draw's buffers were made for, by id from 1, or 0
    /// before they exist.
    feature_capacity: Vec<u32>,
    /// The count of readiness changes that the layouts were built at, so a change builds them
    /// again: a draw whose feature stops being ready leaves every view's buckets.
    feature_readiness: u64,
    /// The conversion of feature-instance rows to the camera-relative rows that the draws read.
    feature_rows: FeatureRows,
}

/// The builder's scene settings from `config`: meshes in shared buffers, each page within one
/// storage binding, which the skinning pass reads it through, `max_materials` materials, textures
/// with the builder's ids, as large as every WebGPU device allows, and frames that reach the canvas
/// as `canvas` says.
fn scene_settings(config: &RendererConfig) -> SceneSettings {
    let textures = TextureStore::new(
        TextureIds {
            first_texture: ids::TEXTURE_ARRAYS,
            first_sampler: ids::SAMPLERS,
            first_group: ids::TEXTURE_GROUPS,
        },
        BUDGET[Limit::TextureDimension2D as usize],
    );
    let mut settings = SceneSettings::new(
        MeshStorage::with_page_limit(
            Packing::SharedBuffers,
            MAX_BUFFER_BYTES.min(u64::from(config.storage_binding_bytes)),
        ),
        config.max_materials,
        textures,
        config.canvas,
        config.cascade_depth,
    );
    settings.place_sky_light_buffers(ids::SKY_LIGHT_BUFFERS);
    settings.set_depth_prepass(config.depth_prepass);
    settings.set_mirror_prepass(config.mirror_prepass);
    settings
}

impl GpuDrivenRenderer {
    #[optimize(size)]
    pub fn new(config: RendererConfig) -> Self {
        let mut config = config;
        if config.direct_draws {
            // Both need the instance counts that the culling shader writes; the direct path keeps
            // the counts on the CPU.
            config.index_instances = false;
            config.gpu_occlusion = false;
        }
        let fixed = config.fixed_level_slots;
        Self {
            config,
            settings: scene_settings(&config),
            meshes: MeshBuffers::new(ids::PAGES),
            pipelines: PipelineCache::default(),
            lists: ParityLists::new(config.draw_list_words, config.draw_list_limit),
            frame_bound: 0,
            graph: {
                let mut graph = FrameGraph::new(
                    true,
                    config.canvas,
                    config.transient_attachments,
                    GraphIds {
                        first_texture: ids::TARGETS,
                        final_pass: FinalIds {
                            settings: ids::FINAL_SETTINGS,
                            group: ids::FINAL_GROUP,
                            blank_lut: ids::BLANK_LUT,
                            lut_sampler: ids::LUT_SAMPLER,
                            blank_outline: ids::BLANK_OUTLINE,
                        },
                        accumulate: AccumulateIds {
                            buffer: ids::ACCUMULATE,
                            group: ids::ACCUMULATE_GROUP,
                        },
                        still_pass: FinalIds {
                            settings: ids::STILL_SETTINGS,
                            group: ids::STILL_GROUP,
                            blank_lut: ids::STILL_BLANK_LUT,
                            lut_sampler: ids::STILL_LUT_SAMPLER,
                            blank_outline: ids::STILL_BLANK_OUTLINE,
                        },
                        output_pass: FinalIds {
                            settings: ids::OUTPUT_SETTINGS,
                            group: ids::OUTPUT_GROUP,
                            blank_lut: ids::OUTPUT_BLANK_LUT,
                            lut_sampler: ids::OUTPUT_LUT_SAMPLER,
                            blank_outline: ids::OUTPUT_BLANK_OUTLINE,
                        },
                        present_group: ids::PRESENT_GROUP,
                        bloom: BloomIds {
                            buffer: ids::BLOOM,
                            sampler: ids::BLOOM_SAMPLER,
                            first_group: ids::BLOOM_GROUPS,
                        },
                        ao: AoIds {
                            buffer: ids::AO,
                            first_group: ids::AO_GROUPS,
                            blank: ids::BLANK_AO,
                        },
                        capsule: CapsuleIds {
                            buffer: ids::CAPSULE,
                            vertices: ids::CAPSULE_VERTICES,
                            group: ids::CAPSULE_GROUP,
                        },
                        bounce: BounceIds {
                            buffer: ids::BOUNCE,
                            first_group: ids::BOUNCE_GROUPS,
                            measure: MeasureIds {
                                block: ids::BOUNCE_MEASURE,
                                read: ids::BOUNCE_READ,
                                counts: ids::BOUNCE_COUNTS,
                                group: ids::BOUNCE_GROUPS + crate::bounce::STEPS as u32,
                            },
                        },
                        effects: EffectIds {
                            buffer: ids::EFFECTS,
                            sampler: ids::EFFECT_SAMPLER,
                            first_group: ids::EFFECT_GROUPS,
                            blank_depth: ids::BLANK_EFFECT_DEPTH,
                            blank_bloom: ids::BLANK_EFFECT_BLOOM,
                        },
                        fullscreen: FullscreenIds {
                            buffer: ids::FULLSCREEN,
                            sampler: ids::FULLSCREEN_SAMPLER,
                            first_group: ids::FULLSCREEN_GROUPS,
                            blank_color: ids::BLANK_PASS_COLOR,
                            blank_depth: ids::BLANK_PASS_DEPTH,
                            first_view: ids::FALLBACK_VIEWS,
                            first_scratch: ids::FALLBACK_SCRATCH,
                            first_layer_group: ids::FALLBACK_GROUPS,
                            layer_buffer: ids::FALLBACK_BLOCKS,
                        },
                        compute: ComputePassIds {
                            buffer: ids::COMPUTE,
                            first_group: ids::COMPUTE_GROUPS,
                            first_history_group: ids::COMPUTE_HISTORY_GROUPS,
                            first_pipeline: ids::COMPUTE_PIPELINES,
                            first_view: ids::COMPUTE_VIEWS,
                            first_state: ids::COMPUTE_STATES,
                        },
                        dof: DofIds {
                            buffer: ids::DOF,
                            sampler: ids::DOF_SAMPLER,
                            first_group: ids::DOF_GROUPS,
                        },
                        motion_blur: MotionBlurIds {
                            buffer: ids::MOTION_BLUR,
                            sampler: ids::MOTION_BLUR_SAMPLER,
                            first_group: ids::MOTION_BLUR_GROUPS,
                        },
                        fog: FogVolumeIds {
                            buffer: ids::FOG_VOLUME,
                            sampler: ids::FOG_SAMPLER,
                            first_group: ids::FOG_GROUPS,
                        },
                        local_exposure: LocalExposureIds {
                            buffer: ids::LOCAL_EXPOSURE,
                            sampler: ids::LOCAL_EXPOSURE_SAMPLER,
                            first_texture: ids::LOCAL_EXPOSURE_TEXTURES,
                            first_group: ids::LOCAL_EXPOSURE_GROUPS,
                        },
                        exposure: ExposureIds {
                            buffer: ids::EXPOSURE,
                            sampler: ids::EXPOSURE_SAMPLER,
                            cells: ids::EXPOSURE_CELLS,
                            texel: ids::EXPOSURE_TEXEL,
                            stored: ids::EXPOSURE_STORED,
                            first_group: ids::EXPOSURE_GROUPS,
                            compute: Some(ComputeIds {
                                histogram: ids::EXPOSURE_HISTOGRAM,
                                state: ids::EXPOSURE_STATE,
                                pipelines: [ids::EXPOSURE_BINS, ids::EXPOSURE_ADAPT],
                            }),
                        },
                        taa: TaaIds {
                            buffer: ids::TAA,
                            sampler: ids::TAA_SAMPLER,
                            first_group: ids::TAA_GROUPS,
                        },
                        transmission: TransmissionIds {
                            group: ids::TRANSMISSION_GROUP,
                            blank: ids::BLANK_TRANSMISSION,
                        },
                        ssr: SsrIds {
                            buffer: ids::SSR,
                            first_group: ids::SSR_GROUPS,
                        },
                        weighted: WeightedIds {
                            first_group: ids::WEIGHTED_GROUPS,
                        },
                        single: SingleIds {
                            first_group: ids::SINGLE_GROUPS,
                        },
                        moment: MomentIds {
                            first_group: ids::MOMENT_GROUPS,
                            sampler: ids::MOMENT_SAMPLER,
                            area: ids::MOMENT_AREA,
                            search: ids::MOMENT_SEARCH,
                        },
                        particle_depth: ids::PARTICLE_DEPTH_COPY_GROUP,
                        material_scene: ids::MATERIAL_SCENE_GROUPS,
                        blank_scene_depth: ids::BLANK_SCENE_DEPTH,
                        view_copy: Some(ViewCopyIds {
                            first_group: ids::VIEW_COPY_GROUPS,
                        }),
                        subsurface: SubsurfaceIds {
                            buffer: ids::SUBSURFACE,
                            first_group: ids::SUBSURFACE_GROUPS,
                        },
                        motion: MotionIds {
                            buffer: ids::MOTION_VIEW,
                            group: ids::MOTION_VIEW_GROUP,
                            sampler: ids::MOTION_SAMPLER,
                            blank: ids::BLANK_MOTION,
                        },
                    },
                );
                graph.bind_shadow_map(config.cascade_depth);
                graph.set_depth_prepass(config.depth_prepass);
                graph.set_occlusion(config.gpu_occlusion);
                graph
            },
            layout: Layout::new(Drawn::Scene, config.index_instances, fixed),
            casters: Layout::new(Drawn::Casters, config.index_instances, fixed),
            outlined: Layout::new(Drawn::Outlined, config.index_instances, fixed),
            moving: Layout::new(Drawn::Motion, false, fixed),
            layouts_moving: false,
            motion_made: false,
            stale_views: 0,
            motion: motion::Motion::default(),
            key_counts: KeyCounts::new(),
            layouts_shadowed: CasterPasses::default(),
            layouts_outlined: false,
            layouts_picked: false,
            outline_made: false,
            scattering: Layout::new(Drawn::Subsurface, config.index_instances, fixed),
            layouts_scattered: false,
            subsurface_made: false,
            tone: Layout::new(Drawn::Tone, config.index_instances, fixed),
            layouts_toned: false,
            tone_made: false,
            prepass_views: 0,
            cells: CellCulling::new(config.cell_culling, config.direct_draws),
            culling: Culling::new(config.index_instances),
            clusters: clusters::Clusters::default(),
            direct: Direct::default(),
            pyramids: Pyramids::default(),
            check: occlusion_check::OcclusionCheck::default(),
            count_reads: occlusion_check::CountReads::default(),
            occluder_buckets: occlusion_check::OccluderBuckets::default(),
            layout_epoch: 0,
            pieces_switched: false,
            lines: LinesPass::new(ids::LINES),
            sorted: SortedLayout::default(),
            transparent: Transparent::default(),
            decal_layout: SortedLayout::decals(),
            decals: Transparent::with_buffers(ids::DECAL_INSTANCES),
            redraw_layout: SortedLayout::redraws(),
            redraws: Transparent::with_buffers(ids::REDRAW_INSTANCES),
            redraws_built: false,
            decal_depth_bound: None,
            camera_frame: None,
            decal_frame_stale: true,
            background: BackgroundPass::new(BackgroundIds {
                buffer: ids::BACKGROUND,
                group: ids::BACKGROUND_GROUP,
                layer_buffer: ids::BACKGROUND_LAYER,
                layer_group: ids::BACKGROUND_LAYER_GROUP,
                blank_cube: ids::BLANK_ENVIRONMENT,
                sampler: ids::ENVIRONMENT_SAMPLER,
                noise: ids::CLOUD_NOISE,
                noise_sampler: ids::CLOUD_SAMPLER,
                cloud_group: ids::CLOUD_GROUP,
                cloud_history: CloudHistoryIds::each(
                    ids::CLOUD_STEP,
                    ids::CLOUD_HISTORY_SAMPLER,
                    ids::CLOUD_HISTORY_GROUPS,
                ),
            }),
            particles: ParticlePass::new(ParticleIds {
                buffers: ids::PARTICLE_BUFFERS,
                groups: ids::PARTICLE_GROUPS,
                depth_groups: ids::PARTICLE_DEPTH_GROUPS,
                blank_depth: ids::BLANK_PARTICLE_DEPTH,
                blank_wind: ids::BLANK_PARTICLE_WIND,
                blank_wind_sampler: ids::PARTICLE_WIND_SAMPLER,
                frame_groups: ids::PARTICLE_FRAME_GROUPS,
                shadows: ids::SHADOWS,
                shadow_texels: ids::SHADOW_TEXEL_SAMPLER,
                filtering: ids::ENVIRONMENT_SAMPLER,
            }),
            physical_sky: PhysicalSkyPass::new(PhysicalSkyIds {
                buffer: ids::PHYSICAL_SKY,
                textures: ids::SKY_TABLES,
                samplers: ids::SKY_SAMPLERS,
                groups: ids::SKY_GROUPS,
                noise: ids::CLOUD_NOISE,
                noise_sampler: ids::CLOUD_SAMPLER,
            }),
            cloud_shadow: CloudShadowPass::new(
                CloudShadowIds {
                    buffers: ids::CLOUD_SHADOW,
                    view: ids::CLOUD_SHADOW_VIEW,
                    blanks: ids::CLOUD_SHADOW_FIELD,
                    blank_sampler: ids::CLOUD_SHADOW_SAMPLER,
                    noise: [ids::CLOUD_NOISE, ids::CLOUD_SAMPLER],
                    groups: ids::CLOUD_SHADOW_GROUP,
                    settings: ids::SHADOWS,
                    offset: sizes::SHADOW_CLOUDS_OFFSET,
                },
                false,
            ),
            sun_reach: SunReachPass::new(SunReachIds {
                buffer: ids::SUN_REACH,
                views: ids::SUN_REACH_VIEWS,
                group: ids::SUN_REACH_GROUP,
                sampler: ids::SHADOW_TEXEL_SAMPLER,
            }),
            cloud_noise_made: false,
            lights: LightGrids::new(config.light_limits, true),
            lights_made: 0,
            light_clusters: LightClusters::default(),
            depths: LightDepths::default(),
            skinning: Skinning::new(config.skinning),
            frames: Vec::new(),
            cascade_frames: [None; MAX_CASCADES],
            tiles: ShadowTiles::new(),
            views_made: 0,
            parallax_frames: false,
            cascades_made: 0,
            shadow_tint_on: false,
            tiles_made: 0,
            views_current: Current(0),
            cascades_current: Current(0),
            tiles_current: Current(0),
            cascades_held: false,
            created: false,
            path_picked: false,
            cluster_pipeline: Created::default(),
            fixed_frames: false,
            pick: crate::pick::PickState::default(),
            copy_views: Vec::new(),
            shadow_copy_views: Vec::new(),
            copy_offsets: crate::frame::CellOffsets::default(),
            feature_capacity: vec![0; crate::feature_instances::MAX_FEATURE_INSTANCES as usize],
            feature_readiness: 0,
            feature_rows: FeatureRows::default(),
            dfg_pending: false,
            bound_environment: ids::BLANK_ENVIRONMENT,
            bound_probe_grid: ids::BLANK_PROBE_GRID,
            bound_probes: None,
            probes_listed: false,
            value_rows: 0,
        }
    }

    /// The render graph of the builder's passes.
    pub fn render_graph(&self) -> &RenderGraph {
        self.graph.graph()
    }

    /// A view's values in the last recorded frame, or `None` when the view had no camera, or a
    /// cascade or a tile was not drawn. Its frustum is the one that the view's culling pass tested
    /// against.
    pub fn view_frame(&self, view: ViewId) -> Option<&ViewFrame> {
        if let Some(tile) = view.tile_index() {
            return self.tiles.frame(tile);
        }
        match view.cascade_index() {
            Some(cascade) => self.cascade_frames.get(cascade)?.as_ref(),
            None => self.frames.get(view.index())?.as_ref(),
        }
    }

    /// The light grid of the camera's view in the frame recorded last, with the records that the
    /// shaders read.
    pub fn light_grid(&self) -> &LightGrid {
        self.lights.camera().grid()
    }

    /// The light grid of camera view `view` in the frame recorded last, or `None` while the view
    /// has seen no point or spot light.
    pub fn view_light_grid(&self, view: ViewId) -> Option<&LightGrid> {
        Some(self.lights.get(view)?.grid())
    }

    /// The tiles of the point and spot lights' shadow atlas in the last recorded frame.
    pub fn shadow_tiles(&self) -> &ShadowTiles {
        &self.tiles
    }

    /// The vertices that the skinning pass skins and morphs in the last recorded frame.
    pub fn skinned_vertices(&self) -> u32 {
        self.skinning.skinned_vertices()
    }

    /// Bytes that the skinned and morphed objects' regions take in the skinned vertex buffers.
    pub fn skinned_bytes(&self) -> u64 {
        self.skinning.skinned_bytes()
    }

    /// The bytes that each view's compacted instance buffer takes for each layout in the last
    /// recorded frame, which the levels' copy slices fill: the scene's layout, the shadow casters',
    /// the outlined objects', the scattered ones' and the moving ones'. For tests.
    pub fn compacted_bytes(&self) -> [u32; 5] {
        [
            self.layout.compacted_bytes(),
            self.casters.compacted_bytes(),
            self.outlined.compacted_bytes(),
            self.scattering.compacted_bytes(),
            self.moving.compacted_bytes(),
        ]
    }

    /// For each tree of cluster patches in the scene's layout, the place of its copy in a view's
    /// compacted instances, where its bucket's slice starts, beside the place that the GPU's table
    /// of mesh records names for the cluster pass, after the last recorded frame. The two must
    /// match, or the pass places the tree's patches by another copy's matrix. For tests.
    pub fn cluster_copy_slots(&self) -> Vec<(u32, u32)> {
        let bases = self
            .layout
            .buckets
            .iter()
            .filter_map(|bucket| bucket.cluster.map(|tree| (tree, bucket.base)));
        let mut bases: Vec<(u32, u32)> = bases.collect();
        bases.sort_unstable();
        bases
            .into_iter()
            .map(|(_, base)| base)
            .zip(self.clusters.uploaded_slots())
            .collect()
    }

    /// The count of rebuilds that filled the scene's cluster tables, so a test sees an unchanged
    /// count when a rebuild kept them. For tests.
    pub fn cluster_tables_epoch(&self) -> u64 {
        self.layout.cluster_tables_epoch()
    }

    /// The sources that a view's culling pass tests in the last recorded frame, in the order its
    /// threads take them: the sources in the runs of the cell order that it culls, or every
    /// source in place when it culls without cells. For tests; it allocates the list.
    pub fn culled_sources(&self, view: ViewId) -> Vec<u32> {
        match self.culling.ranges(view) {
            Some(ranges) => {
                let order = self.layout.order();
                ranges
                    .flat_map(|(start, end)| order[start as usize..end as usize].iter().copied())
                    .collect()
            }
            None => (0..self.layout.sources).collect(),
        }
    }

    /// For each bucket of the layout that `view` draws, true when the view's bundles hold it, on
    /// the path that culls on the GPU, or when it held a copy in the last recorded frame, on the
    /// direct path. For tests; it allocates the list.
    pub fn drawn_buckets(&self, view: ViewId) -> Vec<bool> {
        let layout = if view.is_camera() {
            &self.layout
        } else {
            &self.casters
        };
        let counts = self.direct.counts(view);
        (0..layout.buckets.len())
            .map(|bucket| {
                if self.config.direct_draws {
                    counts.get(bucket).is_some_and(|&count| count > 0)
                } else {
                    layout.seen.holds(view, bucket)
                }
            })
            .collect()
    }

    /// Sizes each level's slice of every view's compacted instance buffer to the copies that this
    /// frame's views draw, in every layout that holds a level's buckets. A set of levels then
    /// takes the room of its sources in each view, instead of the room of a whole level for each.
    /// On the path that culls on the GPU, it also notes the buckets that each view sees.
    fn fit_level_copies(
        &mut self,
        input: &FrameInput<'_>,
        parity: usize,
        shadow: Option<&shadows::ShadowFrame>,
    ) -> Result<(), RecordError> {
        self.layout.seen.forget_counts();
        self.casters.seen.forget_counts();
        let settings = &self.settings;
        // The camera view's rule picks the levels of the plain, outlined, subsurface and motion
        // views, which have no camera of their own. Each shadow view picks the casters' levels in
        // its own texels.
        let Some(camera) = self.frames.first().and_then(|frame| frame.as_ref()) else {
            return Ok(());
        };
        let camera = camera.camera;
        let plain = copies::CopyView {
            id: ViewId::CAMERA,
            layers: u32::MAX,
            rule: settings.level_view(ViewId::CAMERA, input.canvas),
            camera,
            frustum: None,
        };
        let mut shadow_views = std::mem::take(&mut self.shadow_copy_views);
        shadow_views.clear();
        let tiles = &self.tiles;
        for view in shadows::shadow_views(shadow, tiles) {
            let rule = settings.shadow_rule(view, shadow, tiles, input.canvas);
            let frame = shadows::shadow_view_frame(view, shadow, tiles);
            if let (Some(rule), Some(frame)) = (rule, frame) {
                shadow_views.push(copies::CopyView {
                    id: view,
                    layers: frame.layers,
                    rule,
                    camera,
                    frustum: Some(frame.frustum),
                });
            }
        }
        // Each view of the scene's layout culls its sources against its own frustum, so it counts
        // only the sources inside it. The staged levels' watches read every level that a source of
        // the layout picks, in view or not, so while one waits the views count every source.
        let watches = settings.watches_stages();
        let mut views = std::mem::take(&mut self.copy_views);
        views.clear();
        for (index, frame) in self.frames.iter().enumerate() {
            if let Some(frame) = frame {
                let view = ViewId::from_index(index);
                views.push(copies::CopyView {
                    id: view,
                    layers: frame.layers,
                    rule: settings.level_view(view, input.canvas),
                    camera: frame.camera,
                    frustum: (!watches).then_some(frame.frustum),
                });
            }
        }
        let Self {
            layout,
            casters,
            outlined,
            scattering,
            moving,
            tone,
            config,
            copy_offsets,
            settings,
            ..
        } = self;
        let scene = input.scene;
        let batches = input.batches;
        // The direct path knows each bucket's own count, so it needs no test of what a view sees.
        let tests = config.leave_out_unseen && !config.direct_draws;
        if tests {
            layout.begin_seen(&views);
            casters.begin_seen(&shadow_views);
        }
        for (drawn, drawn_by) in [
            (&mut *layout, &views[..]),
            (casters, &shadow_views[..]),
            (outlined, std::slice::from_ref(&plain)),
            (scattering, std::slice::from_ref(&plain)),
            (moving, std::slice::from_ref(&plain)),
            (tone, std::slice::from_ref(&plain)),
        ] {
            drawn.fit_copies(
                scene,
                batches,
                drawn_by,
                parity,
                copy_offsets,
                input.jobs,
                watches,
            )?;
        }
        if tests {
            layout.see_sources(scene, batches, &views, parity, copy_offsets);
            casters.see_sources(scene, batches, &shadow_views, parity, copy_offsets);
        }
        // The staged levels' watches read the levels that the camera's layout put copies in.
        if settings.watches_stages() {
            layout.note_stage_picks(
                settings.stage_watches_mut(),
                u64::from(input.frame),
                !views.is_empty(),
            );
        }
        self.copy_views = views;
        self.shadow_copy_views = shadow_views;
        Ok(())
    }

    /// Notes the indices that each view's list of cluster patches must hold in this frame: what
    /// the walk picks, with the view's own rule, for each tree that the view's layout draws. The
    /// camera's views draw the scene's layout, and the shadow views the casters'. Returns true when
    /// a view's list must grow, which records the views' bundles again. The direct path runs no
    /// cluster pass, so it sizes no list.
    fn size_cluster_lists(
        &mut self,
        input: &FrameInput<'_>,
        parity: usize,
        shadow: Option<&shadows::ShadowFrame>,
    ) -> bool {
        if self.config.direct_draws || self.layout.clusters.is_empty() {
            return false;
        }
        let Self {
            layout,
            casters,
            clusters,
            settings,
            frames,
            tiles,
            copy_offsets,
            ..
        } = self;
        let scene = input.scene;
        let mut grown = false;
        let mut picked_in = |view: ViewId, frame: &ViewFrame, rule: &LevelRule, drawn: &Layout| {
            copy_offsets.update(scene, &frame.camera);
            let picked =
                clusters::picked_indices(scene, parity, settings, drawn, frame, rule, copy_offsets);
            grown |= clusters.set_need(view, picked);
        };
        for (index, frame) in frames.iter().enumerate() {
            if let Some(frame) = frame {
                let view = ViewId::from_index(index);
                let rule = settings.level_view(view, input.canvas);
                picked_in(view, frame, &rule, layout);
            }
        }
        for view in shadows::shadow_views(shadow, tiles) {
            let frame = shadows::shadow_view_frame(view, shadow, tiles);
            let rule = settings.shadow_rule(view, shadow, tiles, input.canvas);
            if let (Some(frame), Some(rule)) = (frame, rule) {
                picked_in(view, &frame, &rule, casters);
            }
        }
        grown
    }

    /// Notes the bands of each watched mesh's tree of cluster patches that the camera's view drew
    /// this frame, so a loader holds a band until the band above it drew. A frame with no loader
    /// waiting pays nothing.
    fn note_stage_band_picks(&mut self, input: &FrameInput<'_>, parity: usize) {
        if !self.settings.watches_stages() {
            return;
        }
        let Some(frame) = self
            .frames
            .first()
            .and_then(|frame| frame.as_ref())
            .copied()
        else {
            return;
        };
        let rule = self.settings.level_view(ViewId::CAMERA, input.canvas);
        self.copy_offsets.update(input.scene, &frame.camera);
        let layout = &self.layout;
        let drawn = |mesh: u32| layout.clusters.iter().any(|cluster| cluster.mesh == mesh);
        self.settings.note_stage_bands(
            input.scene,
            parity,
            &crate::patches::BandView {
                view: &frame,
                rule,
                offsets: self.copy_offsets.as_slice(),
                frame: u64::from(input.frame),
            },
            drawn,
        );
    }

    /// True when a layout that a culling role draws holds a tree of cluster patches, so the frame
    /// dispatches the cluster pass and needs its pipeline.
    fn draws_cluster_trees(&self) -> bool {
        [
            &self.layout,
            &self.casters,
            &self.outlined,
            &self.scattering,
            &self.moving,
            &self.tone,
        ]
        .iter()
        .any(|layout| !layout.cluster_patches.is_empty())
    }

    /// Builds the layout of every pass again, and the order of the cells that they draw. While
    /// `passes` has a pass on, the casters' layout holds the casters, and the receivers read the
    /// shadow maps. `wanted` says which of the other layouts a pass draws.
    fn rebuild_layouts(
        &mut self,
        input: &FrameInput<'_>,
        passes: CasterPasses,
        wanted: LayoutWanted,
        picking: bool,
    ) -> Result<(), RecordError> {
        let LayoutWanted {
            outlines,
            scatters,
            tones,
            motion,
        } = wanted;
        let parity = input.parity();
        let shadows = passes.any();
        self.feature_readiness = self.settings.feature_instances().readiness();
        let limit = max_sources(self.config.storage_binding_bytes);
        // The direct path runs no cluster pass, so its layouts draw no tree.
        let cluster_binding = if self.config.direct_draws {
            0
        } else {
            self.config.storage_binding_bytes
        };
        self.settings.prepare_rebuild(&mut self.pipelines);
        self.skinning.rebuild(
            input.scene,
            input.animations,
            input.morphs,
            &self.settings,
            self.config.storage_binding_bytes,
        )?;
        self.skinning.open_before_first_frame(input.pipelines_built);
        let targets = self.graph.scene_targets();
        self.layout.set_occluder_pass(self.graph.occlusion());
        self.layout.rebuild(
            &self.settings,
            &mut self.pipelines,
            targets,
            input.scene,
            input.batches,
            parity,
            limit,
            passes,
            self.graph.depth_pass(Prepass::DepthTemplate),
            &self.skinning,
            &mut self.key_counts,
            self.graph.pick_targets(),
            picking,
            cluster_binding,
        )?;
        self.layout_epoch = self.layout_epoch.wrapping_add(1);
        self.occluder_buckets.reset(&self.layout);
        let (skinning, layout) = (&self.skinning, &self.layout);
        // The moment layer draws every blended surface that it has a build for, so while the
        // quality setting turns it on the weighted layer draws nothing.
        let moment = if self.settings.moment_transparency() {
            self.graph.moment_targets(targets)
        } else {
            None
        };
        let weighted = if moment.is_some() {
            None
        } else {
            self.graph.weighted_targets(targets)
        };
        self.sorted
            .rebuild(
                &self.settings,
                &mut self.pipelines,
                targets,
                input.scene,
                input.batches,
                |index, _| (layout.batch_base(index), 0),
                0,
                |slot, key| skinning.sorted_pipeline(slot as u32, key),
                weighted,
                moment,
                self.graph.single_targets(targets),
                &mut self.key_counts,
            )
            .map_err(out_of_memory)?;
        self.decal_layout
            .rebuild(
                &self.settings,
                &mut self.pipelines,
                self.graph.decal_targets(),
                input.scene,
                input.batches,
                |index, _| (layout.batch_base(index), 0),
                0,
                |_, _| SkinnedPipeline::NotSkinned,
                None,
                None,
                None,
                &mut self.key_counts,
            )
            .map_err(out_of_memory)?;
        // The redraw's layout holds every opaque pair, so it is built only while decals skip
        // some layers.
        self.redraws_built = self.redraws_wanted();
        if self.redraws_built {
            self.redraw_layout
                .rebuild(
                    &self.settings,
                    &mut self.pipelines,
                    targets,
                    input.scene,
                    input.batches,
                    |index, _| (layout.batch_base(index), 0),
                    0,
                    |slot, key| skinning.sorted_pipeline(slot as u32, key),
                    None,
                    None,
                    None,
                    &mut self.key_counts,
                )
                .map_err(out_of_memory)?;
        } else {
            self.redraw_layout = SortedLayout::redraws();
        }
        // The casters' layout holds buckets only while a light casts shadows. A caster draws
        // the tree that the scene's layout draws for the same object.
        if shadows {
            self.casters.scene_trees.clone_from(&self.layout.clusters);
            self.casters.rebuild(
                &self.settings,
                &mut self.pipelines,
                targets,
                input.scene,
                input.batches,
                parity,
                limit,
                passes,
                Prepass::Off,
                &self.skinning,
                &mut self.key_counts,
                self.graph.pick_targets(),
                false,
                cluster_binding,
            )?;
        } else {
            self.casters.clear();
        }
        self.settings.still_shadows_mut().note_layout();
        self.skinning.asked();
        self.layouts_shadowed = passes;
        // The outlined layout holds buckets only while outlines are on.
        if outlines {
            self.outlined.rebuild(
                &self.settings,
                &mut self.pipelines,
                self.graph.outline_targets(),
                input.scene,
                input.batches,
                parity,
                limit,
                passes,
                Prepass::Off,
                &self.skinning,
                &mut self.key_counts,
                self.graph.pick_targets(),
                false,
                cluster_binding,
            )?;
        } else {
            self.outlined.clear();
        }
        self.layouts_outlined = outlines;
        // The subsurface layout holds buckets only while the blur has taps and some material
        // has a scatter radius.
        if scatters {
            self.scattering.rebuild(
                &self.settings,
                &mut self.pipelines,
                self.graph.skin_targets(),
                input.scene,
                input.batches,
                parity,
                limit,
                passes,
                Prepass::Off,
                &self.skinning,
                &mut self.key_counts,
                self.graph.pick_targets(),
                false,
                cluster_binding,
            )?;
        } else {
            self.scattering.clear();
        }
        self.layouts_scattered = scatters;
        // The tone layout holds buckets only while some material keeps its display color.
        if tones {
            self.tone.rebuild(
                &self.settings,
                &mut self.pipelines,
                self.graph.outline_targets(),
                input.scene,
                input.batches,
                parity,
                limit,
                passes,
                Prepass::Off,
                &self.skinning,
                &mut self.key_counts,
                self.graph.pick_targets(),
                false,
                cluster_binding,
            )?;
        } else {
            self.tone.clear();
        }
        self.layouts_toned = tones;
        // The motion layout holds buckets only while a pass reads the motion.
        if motion {
            self.moving.rebuild(
                &self.settings,
                &mut self.pipelines,
                self.graph.motion_targets(),
                input.scene,
                input.batches,
                parity,
                limit,
                passes,
                Prepass::Off,
                &self.skinning,
                &mut self.key_counts,
                self.graph.pick_targets(),
                false,
                cluster_binding,
            )?;
        } else {
            self.moving.clear();
        }
        self.layouts_moving = motion;
        self.layouts_picked = picking;
        // The cell order holds every object that a view or a cascade culls: blended casters
        // have no bucket in the scene's layout, as the transparent pass draws them, but cast
        // all the same. Blended objects can be outlined too.
        let (layout, casters, outlined) = (&self.layout, &self.casters, &self.outlined);
        let scattering = &self.scattering;
        let tone = &self.tone;
        self.cells
            .classify(input.scene, &|slot| {
                layout.draws(slot)
                    || (shadows && casters.draws(slot))
                    || (outlines && outlined.draws(slot))
                    || (scatters && scattering.draws(slot))
                    || (tones && tone.draws(slot))
            })
            .map_err(|_| RecordError::OutOfMemory {
                bytes: (input.scene.capacity() + 1).saturating_mul(16),
            })?;
        Ok(())
    }

    /// Records a frame into its parity's list and arena: the pipelines the GPU lacks, then the
    /// other objects it lacks, the uploads, and the passes of the render graph. Returns true when
    /// the frame rebuilt the draw tables.
    fn record_into(
        &mut self,
        input: &FrameInput<'_>,
        list: &mut DrawList,
        arena: &mut UploadArena,
    ) -> Result<bool, RecordError> {
        // A failure before the bound is known leaves no bound to compare, so a later frame retries
        // only on a changed scene.
        self.frame_bound = 0;
        // The occlusion check takes the counts that landed since the frame before, and the
        // occluders' pass the buckets that held occluders in them. The check of what pieces cull
        // takes the counts of the pieces' draws and their tallies.
        let piece_check = self.settings.meshes_mut().piece_check_mut();
        if let Some(landed) = self.count_reads.take() {
            if landed.occlusion {
                self.check.land(landed.counts);
                if landed.layout == self.layout_epoch && !landed.draws.is_empty() {
                    self.occluder_buckets.update(&self.layout, landed.draws);
                }
            }
            if landed.layout == self.layout_epoch && !landed.pieces.is_empty() {
                let (layout, pieces) = (&self.layout, landed.pieces);
                let instances = |bucket: u32| {
                    let draw = layout.buckets[bucket as usize].first_draw;
                    let at = (draw.wrapping_sub(layout.first_piece_draw) * sizes::INDIRECT_WORDS
                        + 1) as usize
                        * 4;
                    pieces
                        .get(at..at + 4)
                        .map_or(0, |b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
                };
                layout.piece_counts(instances, instances, |mesh, would, drawn| {
                    piece_check.count(mesh, landed.counts.frame, would, drawn);
                });
            }
        }
        // The direct path counted its pieces' copies on the CPU in the frame before, with the
        // layout that it drew then.
        if self.config.direct_draws {
            let counts = self.direct.counts(ViewId::CAMERA);
            let count = |bucket: u32| counts.get(bucket as usize).copied().unwrap_or(0);
            self.layout
                .piece_counts(count, count, |mesh, would, drawn| {
                    piece_check.count(mesh, input.frame, would, drawn);
                });
        }
        // A change of a mesh's mode rebuilds the layouts.
        self.pieces_switched |= piece_check.step(input.frame);
        // The first frame picks the builder's path. A scene that holds a draw whose count the GPU
        // writes by then takes the indirect path. One that comes later draws on the path that the
        // builder has: the direct path makes the indirect draws of such a draw alone.
        if !self.path_picked {
            self.path_picked = true;
            self.config.direct_draws &= self.settings.feature_instances().is_empty();
        }
        let parity = input.parity();
        self.settings.follow_tints(input, &mut self.tiles);
        self.settings.fit_shadow_memory(input, &mut self.tiles);
        // The direct path records its draws in each pass, with one set of counts for all of them.
        let able = !self.config.direct_draws;
        let sun = self.settings.sun_shadow();
        let hero = sun.and_then(|sun| sun.hero.map(|_| sun.hero_size));
        let (tiles, lights) = (self.settings.tile_settings(), input.shadow_lights);
        let atlas = self.tiles.bytes_for(lights, tiles, hero);
        let still = self.settings.still_shadows_mut();
        still.set_able(able);
        still.set_atlas(atlas);
        let shadow = self.settings.shadow_frame(input, &self.casters.shapes);
        let camera = self.settings.view_frame(
            ViewId::CAMERA,
            input.scene,
            parity,
            input.canvas,
            input.render_scale,
        );
        let tile_settings = self.settings.tile_settings();
        let quality = self.settings.shadow_quality();
        let filter = quality.filter;
        let soft_taps = quality.soft_taps;
        if self.settings.take_tiles_stale() {
            self.tiles.forget_drawn();
        }
        let settings = &self.settings;
        self.tiles.plan(
            input,
            tile_settings,
            filter,
            soft_taps,
            camera.as_ref(),
            &|mesh| settings.vertex_updates(mesh),
            &|mesh, material| settings.casters_sway(mesh, material),
            &|batch| settings.casts_by_row_values(batch),
            settings.reshaped(),
            shadow.and_then(|shadow| shadow.hero),
        )?;
        // Receivers read the shadow maps while the sun or a point or spot light casts shadows, and
        // casters draw into the passes of each.
        let tint_on = self.settings.materials().any_tints()
            && (shadow.is_some() || self.tiles.shape().is_some());
        self.shadow_tint_on = tint_on;
        self.tiles.set_tint(tint_on);
        let passes = CasterPasses {
            cascades: shadow
                .is_some()
                .then(|| self.settings.cascade_depth().targets()),
            tiles: self
                .tiles
                .shape()
                .is_some()
                .then_some(shadow_tiles::TARGETS),
            tint: tint_on.then_some(shadows::TINT_TARGETS),
            keeps_still: shadow.is_some_and(|shadow| shadow.settings.kept != 0),
        };
        let shadows = passes.any();
        let wanted = LayoutWanted {
            outlines: self.settings.outline().is_some(),
            scatters: self.settings.holds_scattering(),
            // The tone mask only matters on the path whose final pass applies the tone curve.
            tones: self.settings.any_keeps_display_color() && self.graph.hdr_color(),
            motion: self.settings.motion_wanted(),
        };
        let LayoutWanted {
            outlines,
            scatters,
            tones,
            motion,
        } = wanted;

        // Ambient occlusion and the sun's contact shadows read the depth prepass's depth, so
        // turning them on or off can switch the prepass, whose pipelines the layout holds.
        let settings = &self.settings;
        // A pick that waits declares the pick's passes for this frame, and builds the layout
        // again with their pipelines. The request stays until a frame records its read, and the
        // passes stay declared for a few frames after it, while its copy may still wait.
        let requested = settings.picking();
        let picking = requested || self.pick.keep > 0;
        self.graph.set_picking(picking);
        self.graph.set_depth_prepass(settings.depth_prepass());
        self.graph.set_ao(
            settings.ao(),
            settings.contact(camera.as_ref(), input.canvas),
            settings.camera_projection(input.canvas),
            settings.screen_scale(),
        );
        self.graph.set_capsules(
            settings.capsule_strength(),
            !input.capsules.is_empty(),
            camera.as_ref().map(|camera| camera.uniform.view),
        );
        // A tinted shadow frame binds the shadow tint map where screen-space reflections read the
        // opaque copy, as the device has no sampled texture unit for both: the reflections stay
        // off while tinted shadows draw.
        self.graph.set_ssr(
            (!tint_on)
                .then(|| settings.ssr_frame(input.canvas))
                .flatten(),
            settings.ssr_scale(),
        );
        self.graph
            .set_bounce(settings.bounce_frame(input.canvas, input.scene, input.parity()));
        self.graph
            .set_bounce_measure(settings.bounce_measure_frame());
        // A switch of the prepass, of its surface term or of the levels' fades keeps the objects'
        // builds, and the passes that fit them, until the layouts' new pipelines are built.
        let coming = self.layout.coming().iter().copied();
        // The layouts pick other pipelines for the objects whose builds were lost.
        let lost = self.pipelines.take_lost();
        let at_once = input.pipelines_built == 0 || !self.layout.built;
        let builds_switched = self.settings.step_switches(
            self.graph.wants_prepass(),
            self.graph.wants_surface_mask(),
            at_once,
            input.pipelines_built,
            || !lost && self.pipelines.all_settled(coming, input.pipelines_built),
        );
        let switches = self.settings.switches();
        self.graph
            .hold_builds(switches.next().map(|_| switches.drawn()));
        self.graph.set_mirrors_alone(switches.drawn().alone);
        let waiting = (self.layout.waiting().iter())
            .chain(self.casters.waiting())
            .chain(self.sorted.waiting())
            .chain(self.decal_layout.waiting())
            .chain(self.redraw_layout.waiting())
            .copied();
        let skinned_appear =
            self.skinning
                .open_when_built(&self.pipelines, waiting, input.pipelines_built);
        let particles_changed = self.settings.particles_mut().take_changed();
        let objects_switched = self.settings.step_objects(
            shadows,
            at_once,
            lost,
            &self.pipelines,
            input.pipelines_built,
        );
        let objects_changed = particles_changed
            || objects_switched
            || std::mem::take(&mut self.pieces_switched)
            || input.structure_changed
            || !self.layout.built
            || passes != self.layouts_shadowed
            || outlines != self.layouts_outlined
            || scatters != self.layouts_scattered
            || tones != self.layouts_toned
            || motion != self.layouts_moving
            || lost
            || self.redraws_wanted() != self.redraws_built
            || picking != self.layouts_picked
            || skinned_appear
            || self.settings.feature_instances().readiness() != self.feature_readiness;
        let upload_everything =
            objects_changed || builds_switched || self.settings.object_shading.asks();
        if upload_everything {
            self.settings.listed_builds(input.frame, !objects_changed);
            if self.settings.object_shading.waits() {
                self.settings.object_shading.list(&mut self.pipelines);
                let listed = self.rebuild_layouts(input, passes, wanted, picking);
                self.settings.object_shading.listed(&mut self.pipelines);
                listed?;
            }
            self.rebuild_layouts(input, passes, wanted, picking)?;
        }
        let views = self.settings.views().len();
        self.transparent
            .reserve(&self.sorted, views)
            .map_err(out_of_memory)?;
        self.decals
            .reserve(&self.decal_layout, 1)
            .map_err(out_of_memory)?;
        self.redraws
            .reserve(&self.redraw_layout, 1)
            .map_err(out_of_memory)?;
        // The list starts with the pipelines it creates, so the thread that draws can start to
        // build them before it replays the rest (see `null3d_gpu::drawlist`).
        let mut created_pipelines = !self.created;
        let builds = self.pipelines.builds_ahead();
        created_pipelines |= self.feature_rows.request_pipeline(
            list,
            self.settings.feature_instances(),
            input.frame,
            builds,
            input.pipelines_built,
        )?;
        self.graph
            .set_compute_builds(input.frame, builds, input.pipelines_built);
        created_pipelines |= self
            .graph
            .request_buffer_passes(list, self.settings.views())?;
        let occlusion = self.graph.occlusion();
        if !self.config.direct_draws {
            if !self.created {
                cull::create_pipeline(list)?;
            }
            // The order passes build behind a live start's first frame, so it waits only for the
            // culling's own pipeline. No draw of the frame uses them before they are built, so
            // their creation leaves the frame's work as it is.
            self.culling.request_order(
                list,
                input.frame,
                input.pipelines_built,
                self.fixed_frames,
            )?;
        }
        // The light clustering pass dispatches only while the scene holds a point, spot or area
        // light, and its depth reduction only while the GPU fits the slices too. A first frame
        // without them leaves their pipelines out, so it never waits for them. They build behind
        // the first frame instead, once the thread that draws has drawn it, so a light that comes
        // later finds them built.
        let first_drawn = input.pipelines_built != 0;
        let clustered = first_drawn
            || !input.lights.is_empty()
            || input.light_table.is_some_and(LightTable::has_local_lights);
        if clustered {
            created_pipelines |= self.light_clusters.create_pipelines(
                list,
                input.frame,
                builds,
                input.pipelines_built,
            )?;
            if first_drawn || self.settings.light_fit() {
                created_pipelines |= self.depths.create_pipelines(
                    list,
                    input.frame,
                    builds,
                    input.pipelines_built,
                )?;
            }
        }
        // The cluster pass's shader loads on first use, so its pipeline is made with the first
        // frame that draws a tree of cluster patches. A page whose scene holds no tree never
        // downloads that shader.
        if !self.config.direct_draws
            && self.draws_cluster_trees()
            && (self.cluster_pipeline).wanted(input.frame, builds, input.pipelines_built)
        {
            clusters::Clusters::create_pipeline(list)?;
            created_pipelines = true;
        }
        if motion {
            created_pipelines |=
                self.motion
                    .create_pipeline(list, input.frame, builds, input.pipelines_built)?;
        }
        self.lines.request_pipeline(
            &input.lines,
            &mut self.pipelines,
            self.graph.scene_targets(),
        );
        self.graph
            .set_bloom(self.settings.bloom(), self.settings.bloom_chain());
        self.settings.prepare_effect_maps();
        self.graph.set_effects(
            self.settings.effects(),
            self.settings.effect_joins(),
            self.settings.clock_seconds(),
            self.settings.camera_projection(input.canvas),
        );
        self.graph
            .set_dof(self.settings.dof_frame(input.scene, parity, input.canvas));
        self.graph.set_motion_blur(self.settings.motion_blur_frame(
            input.scene,
            parity,
            input.canvas,
        ));
        self.graph.set_exposure(self.settings.exposure_frame());
        self.graph
            .set_local_exposure(self.settings.local_exposure());
        created_pipelines |= self.graph.create_exposure_pipelines(
            list,
            input.frame,
            builds,
            input.pipelines_built,
        )?;
        self.graph.set_fog_volume(self.settings.fog_volume_frame(
            input.scene,
            parity,
            input.canvas,
        ));
        self.graph.set_taa(self.settings.taa_frame(
            input.scene,
            parity,
            input.canvas,
            input.render_scale,
            input.draws,
        ));
        self.graph.set_clouds(self.settings.cloud_frame(
            input.scene,
            parity,
            input.canvas,
            input.render_scale,
            input.draws,
        ));
        self.graph.set_tone_curve(self.settings.tone_curve());
        self.graph.set_grading(self.settings.grades());
        self.graph.set_sharpen(self.settings.sharpen());
        self.graph
            .set_outline(self.settings.outline(), !self.outlined.buckets.is_empty());
        self.graph
            .set_tone_mask(!self.tone.buckets.is_empty() && self.graph.hdr_color());
        self.graph
            .set_light_depth(self.settings.light_fit() && !input.lights.is_empty());
        self.graph.set_still_enabled(self.settings.still_enabled());
        self.graph.set_still(self.settings.still());
        self.graph.set_subsurface(
            self.settings.subsurface_frame(input.canvas),
            !self.scattering.buckets.is_empty(),
        );
        self.graph.set_transmission(self.sorted.transmits());
        let motion_frame = match (motion, camera.as_ref()) {
            (true, Some(frame)) => Some(self.motion.advance(frame, self.graph.jump_test())),
            _ => {
                if !motion {
                    self.motion.stop();
                }
                None
            }
        };
        self.graph
            .set_motion(self.settings.motion_shown(), motion_frame);
        self.graph.set_weighted(self.sorted.weighs());
        self.graph.set_moment(self.sorted.moments());
        self.graph.set_single(self.sorted.singles());
        let skipped = self.settings.decal_skipped_layers();
        let shown = self.settings.views()[ViewId::CAMERA.index()].layers();
        self.redraw_layout.set_layer_filter(skipped, shown);
        let redraws = self.redraws_built && skipped != 0;
        self.graph
            .set_decals(!self.decal_layout.is_empty(), redraws);
        // The copy draws for the blended objects drawn whose material reads it; every live
        // material that reads it takes the groups, whose blank texel an earlier draw binds.
        self.graph.set_soft_particles(
            self.settings.particles().wants_depth() || self.sorted.reads_scene_depth(),
            self.settings.materials().any_reads_scene_depth(),
        );
        // The render scale's range, and the scale that the frame asks for, decide which of the final
        // pass's pipelines the frame asks for.
        self.graph
            .set_scaling(self.settings.render_scaling(), input.render_scale);
        self.graph.request_pipelines(
            &mut self.pipelines,
            input.pipelines_built,
            input.joins_built,
        );
        self.graph.request_fullscreen_pipelines(
            &mut self.pipelines,
            input.pipelines_built,
            self.settings.views(),
        );
        self.background.request_pipeline(
            &self.settings,
            &mut self.pipelines,
            self.graph.scene_targets(),
            Place::of(self.layout.depthless),
            self.graph.clouds_on(),
        );
        self.physical_sky
            .request_pipeline(&mut self.pipelines, self.settings.physical_sky().is_some());
        self.cloud_shadow
            .request_pipeline(&mut self.pipelines, self.settings.cloud_shadows().is_some());
        let soft = shadow
            .as_ref()
            .is_some_and(|shadow| shadow.settings.is_soft());
        if self.sun_reach.request_pipeline(&mut self.pipelines, soft) {
            self.settings.light_tables_mut().keep_maps();
        }
        created_pipelines |= self.skinning.create_pipeline(list, input.frame)?;
        // Occlusion culling's shaders load on first use: its pipelines wait for the scene's first
        // marked occluder.
        if occlusion && self.layout.occluders() > 0 {
            created_pipelines |=
                self.pyramids
                    .create_pipelines(list, input.frame, builds, input.pipelines_built)?;
        }
        // A pick's resolve pass draws one triangle over the render size, after the id pass.
        if picking {
            let id = self
                .pipelines
                .id(crate::pick::resolve_key(crate::pick::FORMAT));
            self.pick.resolve = Some((id, crate::pick::FORMAT));
        }
        created_pipelines |= self.pipelines.create_new(list, input.frame)? > 0;
        if !self.created {
            self.create_fixed(list)?;
        }
        // A new row values texture needs every group that binds it again, and every row's values.
        let values_remade = self.size_row_values(list)?;
        self.graph
            .set_shadows(shadow.as_ref().map(ShadowPasses::of));
        self.graph.set_tiles(self.tiles.shape().map(|s| TilePasses {
            tiles: s.layers,
            size: s.size,
            hero: self.tiles.hero_tile(),
        }));
        self.graph.set_shadow_tint(self.shadow_tint_on);
        self.graph.set_skinning(self.skinning.dispatches());
        self.settings.prepare_probe_capture(input.frame);
        self.settings.pace_views(
            input.scene,
            parity,
            input.canvas,
            input.render_scale,
            input.draws,
        );
        self.settings.mark_shown_views();
        self.graph
            .set_mirror_clouds(self.settings.mirror_cloud_frames(
                input.scene,
                parity,
                input.canvas,
                input.render_scale,
                input.draws,
            ));
        // The shadow, motion and pick passes draw their layouts' materials, so each reads the pass
        // targets those materials sample: a compute pass finds its place before them.
        self.sync_drawn_views();
        self.graph
            .sync_views(self.settings.views(), self.settings.view_names());
        self.graph.set_debug_lines(!input.lines.is_empty());
        self.graph.set_transparent(!self.sorted.is_empty());
        // The pick's passes are switched on before the graph compiles this frame: a change that
        // follows the compile would leave them out of the plan, and the frame would copy a stale
        // target. A frame whose pick pipelines still build keeps the passes off.
        let pick_drawing = self.pick_ready(input, requested);
        self.graph.set_picking_draws(pick_drawing);
        // A feature-instance draw's buffers exist before the graph's compute pass binds them: the
        // device draws the first frame of a held page at its capture, when no earlier frame made
        // them. Their contents wait for the frame's uploads below.
        self.create_feature_buffers(list)?;
        self.graph.set_frame_draws(input.draws);
        self.graph.prepare(list, input.canvas, input.render_scale)?;
        if self.graph.clouds_restarted() {
            self.settings.restart_clouds(input.draws);
        }
        self.graph
            .apply_compute_layers(self.settings.textures_mut());
        // A shadow that a cascade or tile keeps holds the shape that its casters had. A pass that
        // writes what they read their shape from changes it.
        let written = self.graph.written(self.casters.shapes.views());
        self.settings.follow_written(&self.casters.shapes, written);
        let pick_frame = self.begin_pick(list, input, pick_drawing)?;
        self.pick.keep = if pick_frame.is_some() {
            crate::pick::KEEP_FRAMES
        } else if requested {
            self.pick.keep
        } else {
            self.pick.keep.saturating_sub(1)
        };
        let graph = &self.graph;
        self.settings
            .set_view_targets(|view| graph.view_target(view), graph.textures_made());
        let shadow_map = self
            .graph
            .shadow_map()
            .expect("the builder's graph binds a shadow map");
        let atlas = self
            .graph
            .shadow_atlas()
            .expect("the builder's graph binds a shadow atlas");
        let first_new = self.views_made;
        let depth_pass = self.graph.depth_pass(Prepass::DepthTemplate);
        // The depth prepass and the occluders' pass both draw with the depth template's group.
        let depth_group = depth_pass != Prepass::Off || occlusion;
        let ao_texture = self.graph.ao_texture().unwrap_or(ids::BLANK_AO);
        // Only the camera's view copies its opaque color for surfaces that let light through.
        // The probes own the frame group's shared array, which the light tables write into, so they
        // record it before the frame groups bind it. A new array leaves the frame groups holding
        // the old one, so every camera view binds the new one again in this frame.
        let shape = self.settings.light_tables().shape(
            self.settings.probes().size(),
            self.settings.probes().probe_layers(),
        );
        self.settings.probes_mut().record(
            list,
            shape,
            input.frame,
            created_pipelines,
            input.pipelines_built,
            input.draws,
        )?;
        // The next frame destroys the old array, so no frame group may still bind it.
        let probes_now = self.settings.probes().array();
        self.sun_reach.prepare(
            list,
            probes_now.zip(self.settings.probes().array_size()),
            (shadow_map, self.graph.textures_made()),
            shadow.as_ref(),
            |id| self.pipelines.built(id, input.pipelines_built),
        )?;
        let probes_remade = probes_now != self.bound_probes;
        self.bound_probes = probes_now;
        let copy = self.graph.transmission_texture();
        let transmission = |view: ViewId| {
            if view == ViewId::CAMERA {
                copy
            } else {
                ids::BLANK_TRANSMISSION
            }
        };
        let tint_map = if self.shadow_tint_on {
            self.graph
                .shadow_tint_map()
                .unwrap_or(ids::BLANK_TRANSMISSION)
        } else {
            0
        };
        let (environment, probe_grid) = (self.bound_environment, self.bound_probe_grid);
        let frame_inputs = |lights: ViewId, view: ViewId, probes: u32| FrameInputs {
            lights,
            shadow_map,
            atlas,
            occlusion: ao_texture,
            environment,
            probe_grid,
            transmission: transmission(view),
            tint: tint_map,
            probes,
        };
        let parallax_new = self.layout.parallax_frame() && !self.parallax_frames;
        self.parallax_frames = self.layout.parallax_frame();
        for index in 0..views {
            let view = ViewId::from_index(index);
            if index >= first_new {
                opaque::create_frame_buffer(list, view)?;
                self.culling.add_view(list, view)?;
            }
            // Ambient occlusion can switch the prepass on after a view first drew.
            if depth_group && (index >= self.prepass_views || values_remade) {
                shadow::bind_depth(list, ids::prepass_group(view), view)?;
            }
            if index >= first_new
                || self.graph.textures_made()
                || values_remade
                || probes_remade
                || parallax_new
            {
                let inputs = frame_inputs(
                    light_owner(self.lights_made, view),
                    view,
                    probe_array(probes_now),
                );
                self.bind_frame(list, view, inputs)?;
            }
        }
        self.views_made = self.views_made.max(views);
        if depth_group {
            self.prepass_views = self.prepass_views.max(views);
        }
        // Each depth pyramid of a view that culls in two phases, whose new buffer its culling
        // group binds again.
        if self.graph.textures_made() {
            self.pyramids.forget_sources();
            self.depths.forget_sources();
        }
        let mut pyramids_made = 0u32;
        if occlusion {
            for index in 0..views {
                let view = ViewId::from_index(index);
                let Some(depth) = self.graph.depth_texture(view) else {
                    continue;
                };
                let remade = self.graph.textures_made();
                if self
                    .pyramids
                    .prepare(list, view, input.canvas, depth, remade)?
                {
                    pyramids_made |= 1 << index;
                }
            }
        }
        if values_remade {
            let made = (0..self.cascades_made).map(ViewId::cascade);
            let tiles = (0..self.tiles_made).map(ViewId::tile);
            let outline = self.outline_made.then_some(ViewId::OUTLINE);
            let tone = self.tone_made.then_some(ViewId::TONE);
            for view in made.chain(tiles).chain(outline).chain(tone) {
                shadow::bind_depth(list, ids::frame_group(view), view)?;
            }
        }
        let cascades = shadow.as_ref().map_or(0, |s| s.cascades.count);
        let first_new_cascade = self.cascades_made;
        for cascade in first_new_cascade..cascades {
            let view = ViewId::cascade(cascade);
            shadow::create_view(list, view)?;
            self.culling.add_view(list, view)?;
        }
        self.cascades_made = self.cascades_made.max(cascades);
        let tiles = self.tiles.shape().map_or(0, |s| s.layers as usize);
        let first_new_tile = self.tiles_made;
        for tile in first_new_tile..tiles {
            let view = ViewId::tile(tile);
            shadow::create_view(list, view)?;
            self.culling.add_view(list, view)?;
        }
        self.tiles_made = self.tiles_made.max(tiles);
        let outline_drawn = self.graph.outline_draws();
        let new_outline = outline_drawn && !self.outline_made;
        if new_outline {
            shadow::create_view(list, ViewId::OUTLINE)?;
            self.culling.add_view(list, ViewId::OUTLINE)?;
            self.outline_made = true;
        }
        // The tone mask shares the outline mask's pass and target, so its view needs only its
        // culling buffers and the depth that the mask tests.
        let tone_drawn = self.graph.tone_mask_draws();
        let new_tone = tone_drawn && !self.tone_made;
        if new_tone {
            shadow::create_view(list, ViewId::TONE)?;
            self.culling.add_view(list, ViewId::TONE)?;
            self.tone_made = true;
        }
        // The skin pass draws through the camera view's frame group, so its view needs only its
        // culling buffers.
        let skin_drawn = self.graph.subsurface_draws();
        let new_skin = skin_drawn && !self.subsurface_made;
        if new_skin {
            self.culling.add_view(list, ViewId::SUBSURFACE)?;
            self.subsurface_made = true;
        }

        self.cells.update(input);
        // Each view's values first: the light grids set how much their uploads take.
        self.frames.clear();
        let exposure = self.settings.drawn_output().exposure;
        self.lights
            .set_area_light_cap(self.settings.area_light_cap());
        self.lights.set_fit(self.settings.light_fit());
        for index in 0..views {
            let view = ViewId::from_index(index);
            // A view that the graph culls needs no values.
            let mut frame = self
                .settings
                .view_draws(view)
                .then(|| {
                    self.settings.view_frame(
                        view,
                        input.scene,
                        parity,
                        input.canvas,
                        input.render_scale,
                    )
                })
                .flatten();
            if let Some(frame) = &mut frame {
                if let Some(Some(camera)) = self.frames.first() {
                    frame.set_shadow_origin(&camera.camera);
                }
                self.lights
                    .assign(view, frame, input, exposure, &self.tiles);
            }
            self.frames.push(frame);
        }
        // A view whose grid has no light buffers yet gets them, and its frame group binds them.
        for index in 0..views {
            let view = ViewId::from_index(index);
            let bit = 1 << index;
            if self.lights_made & bit == 0 {
                let Some(lights) = self.lights.get(view) else {
                    continue;
                };
                lights::create(list, view, lights)?;
                self.lights_made |= bit;
                self.bind_frame(
                    list,
                    view,
                    frame_inputs(view, view, probe_array(probes_now)),
                )?;
            }
        }

        // The shadow views that draw this frame, each of which uploads the copies of the casters
        // it sees. A frame sizes the arena for those alone, never for every cascade and tile that
        // a setting allows.
        let shadow_views = shadow
            .as_ref()
            .map_or(0, |shadow| shadow.drawn.count_ones()) as usize
            + self.tiles.shape().map_or(0, |shape| shape.layers as usize);
        let bound = self.upload_bound(shadow_views, active_sources(input))
            + LinesPass::upload_bytes(&input.lines)
            + if self.graph.capsule_draws() {
                input.capsules.upload_bytes()
            } else {
                0
            };
        self.frame_bound = bound;
        // The camera view's depth reduction names its light grid, so it waits for the grid, and
        // its block counts wait for the arena that this frame's uploads take.
        if let Some(depth) = self.graph.scene_depth() {
            let multisampled = self.graph.scene_depth_multisampled();
            self.depths.prepare(
                list,
                ViewId::CAMERA,
                depth,
                multisampled,
                self.graph.textures_made(),
            )?;
            self.depths
                .upload(list, arena, ViewId::CAMERA, self.graph.render_size())?;
        }

        arena.begin_frame()?;
        let array = self.settings.probes().array().map_or(0, |(id, _)| id);
        let probe_layers = self.settings.probes().probe_layers();
        self.settings
            .record_light_images(list, array, probe_layers)?;
        if std::mem::take(&mut self.dfg_pending) {
            dfg::upload(list, arena, ids::CUSTOM_VALUES, MATERIAL_TEXELS)?;
            ao::upload_blank(list, arena, ids::BLANK_AO)?;
        }
        let pages_remade = self.meshes.upload(
            list,
            arena,
            self.settings.meshes_mut().pages_mut(),
            input.frame,
        )?;
        let skinned_remade = self.skinning.apply(
            list,
            input.animations,
            self.settings.meshes(),
            &self.meshes,
            pages_remade,
            self.config.storage_binding_bytes,
        )?;
        let buffers_remade = pages_remade || skinned_remade;
        let table = MaterialStorage::Buffer {
            table: ids::MATERIALS,
            values: ids::CUSTOM_VALUES,
        };
        let sky_camera = match self.frames.get(ViewId::CAMERA.index()) {
            Some(Some(frame)) => {
                let [x, y, z, _] = frame.uniform.camera_world;
                [x, y, z]
            }
            _ => [0.0; 3],
        };
        // The field is made whenever the tier draws: a sky map can refresh from the scene's sky
        // while another background draws, and its steps bind the field.
        let clouds = self.settings.cloud_steps() > 0;
        if clouds {
            cloud_noise::prepare(
                list,
                arena,
                ids::CLOUD_NOISE,
                ids::CLOUD_SAMPLER,
                &mut self.cloud_noise_made,
            )?;
        } else if !self.settings.keeps_sky_tiers()
            && cloud_noise::release(list, ids::CLOUD_NOISE, &mut self.cloud_noise_made)?
        {
            self.background.forget_cloud_group();
        }
        physical_sky::record_frame(
            &mut self.physical_sky,
            &mut self.settings,
            (&self.pipelines, input),
            sky_camera,
            list,
            arena,
        )?;
        let groups_remade = self.settings.record_materials(
            input,
            list,
            arena,
            table,
            &self.physical_sky,
            ids::CLOUD_NOISE,
        )?;
        self.settings.follow_new_texels(&self.casters.shapes);
        physical_sky::record_stars(
            &mut self.physical_sky,
            &self.settings,
            self.background
                .stars_built(&self.pipelines, input.pipelines_built),
            list,
        )?;
        // The frame's texture work recorded the uploads, so a texture that a light's image copies
        // from is on the GPU by the time the frame's passes run.
        let array = self.settings.probes().array().map_or(0, |(id, _)| id);
        let probe_layers = self.settings.probes().probe_layers();
        self.settings
            .record_light_images(list, array, probe_layers)?;
        self.settings
            .record_land_shadow(list, arena, ids::SHADOWS, sky_camera)?;
        self.cloud_shadow
            .record(list, arena, &self.settings, sky_camera, |id| {
                input.draws && self.pipelines.built(id, input.pipelines_built)
            })?;
        self.graph.set_probe_filter(self.settings.probes().filter());
        // The frame's texture work made the passes' targets and uploads ready, so the textures
        // of the effects and the full-screen passes sample from this frame on.
        self.settings.update_post_layers();
        self.graph
            .set_post_values(self.settings.effects(), self.settings.views());
        // The environment's map may have finished its upload, or gone, with this frame's texture
        // work, so the views read it from here on.
        // So may the reflection probes' array, which the probes' work makes again.
        // The texture work can also free the array that the last frame's probe grid named, so the
        // grid is read again before any rebind uses it.
        let (environment, lit) = self.settings.environment_map(ids::BLANK_ENVIRONMENT);
        let probes = self.settings.probes().array();
        let (probe_grid, grid_uniform) = self.settings.probe_grid_map(ids::BLANK_PROBE_GRID, &lit);
        if environment != self.bound_environment
            || probes != self.bound_probes
            || probe_grid != self.bound_probe_grid
        {
            self.bound_environment = environment;
            self.bound_probes = probes;
            self.bound_probe_grid = probe_grid;
            for index in 0..views {
                let view = ViewId::from_index(index);
                let inputs = FrameInputs {
                    environment,
                    probe_grid,
                    ..frame_inputs(
                        light_owner(self.lights_made, view),
                        view,
                        probe_array(probes),
                    )
                };
                self.bind_frame(list, view, inputs)?;
            }
        }
        for frame in self.frames.iter_mut().flatten() {
            frame.uniform.environment = lit;
            frame.uniform.probe_grid = grid_uniform;
        }
        let eye = self
            .frames
            .get(ViewId::CAMERA.index())
            .and_then(|frame| frame.as_ref())
            .map(|frame| frame.camera.absolute());
        if let Some(Some(frame)) = self.frames.get_mut(ViewId::CAMERA.index()) {
            frame.uniform.camera_world[3] = f32::from(u8::from(self.graph.transmission_copied()));
            self.graph
                .write_screen_values(&mut frame.uniform, eye.unwrap_or_default());
        }
        self.graph.upload(
            list,
            arena,
            self.settings.drawn_output(),
            self.settings.grading(),
            input.capsules,
            eye,
            unbound_buffer_bytes(Some(self.config.storage_binding_bytes)),
        )?;
        self.bind_decal_groups(list)?;
        self.background.prepare(
            list,
            arena,
            &self.settings,
            self.physical_sky.background_groups(),
            (&self.pipelines, input.pipelines_built),
            self.graph.cloud_steps(),
        )?;
        // A frame whose cloud step cannot draw blends nothing into the history.
        if self.graph.clouds_on() {
            let drawn = std::array::from_fn(|place| self.background.clouds_from_history(place));
            self.settings.forget_undrawn_clouds(drawn);
        }
        let binding_bytes = self.config.storage_binding_bytes;
        // A frame that keeps its layouts brings each layout's sources up to date first: the
        // sources it shows or hides, and the rows that a new active count adds or removes. The
        // count of each level's copies and the cluster lists below read the same sources as the
        // culling shader, which culls them in this frame.
        if !upload_everything {
            let features = self.settings.feature_instances();
            for (drawn, on) in [
                (&mut self.layout, true),
                (&mut self.casters, shadows),
                (&mut self.outlined, outlines),
                (&mut self.scattering, scatters),
                (&mut self.tone, tones),
                (&mut self.moving, motion),
            ] {
                if on {
                    drawn.update_membership(list, arena, input, features, parity)?;
                }
            }
        }
        // Each level's slice holds the copies that this frame's views draw, rather than the room
        // for every source. It comes before the layouts are applied and the views' bundles are
        // recorded: both name the slices' bases in commands that the frame keeps.
        self.fit_level_copies(input, parity, shadow.as_ref())?;
        let mut slices_moved = false;
        for drawn in [
            &mut self.layout,
            &mut self.casters,
            &mut self.outlined,
            &mut self.scattering,
            &mut self.moving,
            &mut self.tone,
        ] {
            slices_moved |= drawn.take_slices_moved();
        }
        // Each view's list of cluster patches holds what its own rule picks this frame.
        let lists_grown = self.size_cluster_lists(input, parity, shadow.as_ref());
        // The bundles name the slices' places and the views' lists, and the buffers must hold
        // them.
        let buffers_remade = buffers_remade || slices_moved || lists_grown;
        self.note_stage_band_picks(input, parity);
        let (shared_recreated, casters_recreated) = if upload_everything {
            let shared = self.layout.apply(list, arena, binding_bytes)?;
            let casters = shadows && self.casters.apply(list, arena, binding_bytes)?;
            if outlines {
                self.outlined.apply(list, arena, binding_bytes)?;
            }
            if scatters {
                self.scattering.apply(list, arena, binding_bytes)?;
            }
            if tones {
                self.tone.apply(list, arena, binding_bytes)?;
            }
            (shared, casters)
        } else {
            (false, false)
        };
        // The scene's cluster tables follow its layout: they upload again when it changes. Only
        // the path that runs the cluster pass builds them, whose group binds each table whole and
        // whose dispatch reads it. The direct path binds neither and reads neither, so it builds
        // neither.
        let clusters_recreated = if self.config.direct_draws {
            false
        } else {
            self.clusters.apply_tables(
                list,
                arena,
                &self.layout,
                shadows.then_some(&self.casters),
                upload_everything,
                binding_bytes,
            )?
        };
        // Build the motion tables when their layout changes, even while its pipelines load.
        // Once the view can draw, the scene may no longer need a layout upload.
        if motion && upload_everything {
            self.moving.apply(list, arena, binding_bytes)?;
        }
        // Every change to a layout's bucket records this frame, a rebuilt table's included, goes
        // up in one write here, after the slices settled, so the culling pass reads a table that
        // no later write of the same frame can undo.
        self.layout.upload_records(list, arena)?;
        if shadows {
            self.casters.upload_records(list, arena)?;
        }
        if outlines {
            self.outlined.upload_records(list, arena)?;
        }
        if scatters {
            self.scattering.upload_records(list, arena)?;
        }
        if tones {
            self.tone.upload_records(list, arena)?;
        }
        // A feature-instance draw's buffers exist before any bundle names them, and their contents
        // reach them here, after the frame's arena is set aside.
        self.feature_buffers(list, arena)?;
        // The conversion of the world rows to the camera-relative rows that the draws read, whose
        // dispatches the graph records once all compute steps have ended.
        let camera_world = camera.as_ref().map_or([0.0; 4], |camera| {
            let [x, y, z] = camera.camera.absolute().map(|v| v as f32);
            [x, y, z, 0.0]
        });
        self.feature_rows
            .prepare(list, arena, self.settings.feature_instances(), camera_world)?;
        // The motion view draws while a pass reads the motion and the device draws its target. Its
        // bundles and culling groups name the copies of the last frame's data, which can grow.
        let motion_on = motion && self.graph.motion_draws();
        if motion_on {
            self.moving.upload_records(list, arena)?;
        } else {
            self.motion.skip();
        }
        // The motion, outline, tone and skin views draw only in some frames. A change of what their
        // bundles and groups name counts until the view next draws: a change of the canvas's samples
        // makes new layouts in a frame where a view waits for its pipelines, for example.
        self.stale_views |= if upload_everything || buffers_remade || shared_recreated {
            StaleViews::ALL
        } else if groups_remade {
            StaleViews::MOTION | StaleViews::SKIN
        } else if values_remade {
            StaleViews::MOTION
        } else {
            0
        };
        if motion_on {
            let mut motion_new = false;
            let changed = StaleViews::take(&mut self.stale_views, StaleViews::MOTION);
            if !self.motion_made {
                self.culling.add_view(list, ViewId::MOTION)?;
                self.motion_made = true;
                motion_new = true;
            }
            self.motion.reserve(input.snapshot.uploads().len() + 1)?;
            let stale = self.motion.prepare(
                list,
                &self.layout,
                &self.skinning,
                upload_everything,
                values_remade || changed,
            )?;
            let records = motion_new || stale || changed;
            let last = [ids::last_matrices(1), ids::last_matrices(0)];
            self.culling
                .apply_motion(list, &self.moving, records, binding_bytes, last)?;
            if records {
                let targets = self.graph.motion_targets();
                let (moving, meshes) = (&self.moving, &self.meshes);
                for parity in 0..2 {
                    let kind = Bundle::Motion(parity);
                    let view = ViewId::MOTION;
                    opaque::record_bundle(
                        list,
                        view,
                        moving,
                        meshes,
                        targets,
                        kind,
                        0,
                        &|_| false,
                        self.config.leave_out_unseen,
                        0,
                    )?;
                }
            }
        }
        // A view's bundle names the buffers, the bind groups and the layout it draws, so each new
        // view, and every view after a new layout, new mesh buffers or new map groups, records its
        // bundle.
        let changed = upload_everything || buffers_remade || groups_remade;
        let current = self.views_current.next(views, changed);
        let scene_targets = self.graph.scene_targets();
        // The occluders' pass draws the buckets that held occluders lately, so a change of them
        // records its bundle again.
        let occluders_changed = self.occluder_buckets.take_changed();
        for index in 0..views {
            let view = ViewId::from_index(index);
            let pyramid_made = pyramids_made & (1 << index) != 0;
            let records = changed || index >= current;
            let occludes = occlusion && self.graph.occludes(view);
            let redepth = occludes && occluders_changed && !self.config.direct_draws;
            // A view that sees other buckets than its bundles hold records them again.
            let sees_others = !self.config.direct_draws
                && self.frames[index].is_some()
                && self.layout.seen.settle(view);
            if sees_others && !records {
                self.record_view_bundles(list, view, occludes, scene_targets, depth_pass)?;
            }
            if !records && !pyramid_made {
                if redepth {
                    self.record_occluders(list, view, scene_targets.occluder_depth())?;
                }
                continue;
            }
            let layout = &self.layout;
            // A view that comes back missed what the others took while it was away.
            let comes = index >= current;
            let recreated = shared_recreated || pyramid_made || comes;
            let culled_made = self.culling.apply(
                list,
                self.config.direct_draws,
                view,
                layout,
                recreated,
                binding_bytes,
                occludes,
            )?;
            if !self.config.direct_draws {
                self.clusters.apply(
                    list,
                    view,
                    clusters_recreated || culled_made || comes,
                    binding_bytes,
                )?;
            }
            if !records || self.config.direct_draws {
                if redepth {
                    self.record_occluders(list, view, scene_targets.occluder_depth())?;
                }
                continue;
            }
            self.record_view_bundles(list, view, occludes, scene_targets, depth_pass)?;
            if occludes {
                self.record_occluders(list, view, scene_targets.occluder_depth())?;
            }
        }
        if outline_drawn
            && (StaleViews::take(&mut self.stale_views, StaleViews::OUTLINE) || new_outline)
        {
            let view = ViewId::OUTLINE;
            self.culling.apply(
                list,
                self.config.direct_draws,
                view,
                &self.outlined,
                true,
                binding_bytes,
                false,
            )?;
            if !self.config.direct_draws {
                let targets = self.graph.outline_targets();
                let (outlined, meshes) = (&self.outlined, &self.meshes);
                let kind = Bundle::Outline;
                opaque::record_bundle(
                    list,
                    view,
                    outlined,
                    meshes,
                    targets,
                    kind,
                    0,
                    &|_| false,
                    self.config.leave_out_unseen,
                    0,
                )?;
            }
        }
        if tone_drawn && (StaleViews::take(&mut self.stale_views, StaleViews::TONE) || new_tone) {
            let view = ViewId::TONE;
            self.culling.apply(
                list,
                self.config.direct_draws,
                view,
                &self.tone,
                true,
                binding_bytes,
                false,
            )?;
            if !self.config.direct_draws {
                let targets = self.graph.outline_targets();
                let (tone, meshes) = (&self.tone, &self.meshes);
                let kind = Bundle::Tone;
                opaque::record_bundle(
                    list,
                    view,
                    tone,
                    meshes,
                    targets,
                    kind,
                    0,
                    &|_| false,
                    self.config.leave_out_unseen,
                    0,
                )?;
            }
        }
        if skin_drawn && (StaleViews::take(&mut self.stale_views, StaleViews::SKIN) || new_skin) {
            let view = ViewId::SUBSURFACE;
            self.culling.apply(
                list,
                self.config.direct_draws,
                view,
                &self.scattering,
                true,
                binding_bytes,
                false,
            )?;
            if !self.config.direct_draws {
                let targets = self.graph.skin_targets();
                // The skin pass leaves out what the camera's view leaves out.
                let hidden_targets = self.settings.hidden_targets(ViewId::CAMERA);
                let textures = self.settings.textures();
                let hidden = |group| textures.group_pass_views(group) & hidden_targets != 0;
                let (scattering, meshes) = (&self.scattering, &self.meshes);
                let kind = Bundle::Subsurface;
                opaque::record_bundle(
                    list,
                    view,
                    scattering,
                    meshes,
                    targets,
                    kind,
                    0,
                    &hidden,
                    self.config.leave_out_unseen,
                    0,
                )?;
            }
        }
        let changed = upload_everything || buffers_remade;
        let current_cascades = self.cascades_current.next(cascades, changed);
        let current_tiles = self.tiles_current.next(tiles, changed);
        let shadow_views = (0..cascades)
            .map(|cascade| {
                (
                    ViewId::cascade(cascade),
                    changed || cascade >= current_cascades,
                )
            })
            .chain((0..tiles).map(|tile| (ViewId::tile(tile), changed || tile >= current_tiles)));
        for (view, comes) in shadow_views {
            let draws = match (view.cascade_index(), view.tile_index()) {
                (Some(cascade), _) => shadow.as_ref().is_some_and(|s| s.draws(cascade)),
                (_, Some(tile)) => self.tiles.frame(tile).is_some(),
                _ => false,
            };
            // A view that sees other buckets than its bundle holds records it again.
            let sees_others = !self.config.direct_draws && draws && self.casters.seen.settle(view);
            if !comes && !sees_others {
                continue;
            }
            if comes {
                let recreated = shared_recreated || casters_recreated || comes;
                let culled_made = self.culling.apply(
                    list,
                    self.config.direct_draws,
                    view,
                    &self.casters,
                    recreated,
                    binding_bytes,
                    false,
                )?;
                if self.config.direct_draws {
                    continue;
                }
                self.clusters.apply(
                    list,
                    view,
                    clusters_recreated || culled_made || comes,
                    binding_bytes,
                )?;
            } else if self.config.direct_draws {
                continue;
            }
            let (casters, meshes) = (&self.casters, &self.meshes);
            let cascade = self.settings.cascade_depth().targets();
            let kept = shadow.is_some_and(|shadow| shadow.settings.kept != 0);
            let (targets, kinds): (_, &[Bundle]) = if view.tile_index().is_some() {
                (shadow_tiles::TARGETS, &[Bundle::Tile])
            } else if kept {
                (cascade, &[Bundle::StillCasters, Bundle::MovingCasters])
            } else {
                (cascade, &[Bundle::Opaque])
            };
            for &kind in kinds {
                opaque::record_bundle(
                    list,
                    view,
                    casters,
                    meshes,
                    targets,
                    kind,
                    0,
                    &|_| false,
                    self.config.leave_out_unseen,
                    0,
                )?;
            }
            if self.shadow_tint_on {
                opaque::record_bundle(
                    list,
                    view,
                    casters,
                    meshes,
                    shadows::TINT_TARGETS,
                    Bundle::Tint,
                    0,
                    &|_| false,
                    self.config.leave_out_unseen,
                    0,
                )?;
            }
        }
        let changed = motion_on.then_some(self.motion.changed_matrices());
        // The scene's layout holds no blended object, which can still cast and take an outline.
        let others = [&self.casters, &self.outlined];
        self.layout
            .upload_matrices(list, input, parity, upload_everything, others, changed)?;
        self.layout
            .upload_row_values(list, input, parity, upload_everything || values_remade)?;
        self.layout.upload_object_ranges(list, arena)?;
        self.layout.update_skinned(input.scene)?;
        if shadows {
            self.casters.update_skinned(input.scene)?;
        }
        if outlines {
            self.outlined.update_skinned(input.scene)?;
        }
        if scatters {
            self.scattering.update_skinned(input.scene)?;
        }
        if tones {
            self.tone.update_skinned(input.scene)?;
        }
        if motion_on {
            self.moving.update_skinned(input.scene)?;
        }
        self.skinning.begin_frame();
        self.layout
            .update_order(list, arena, &self.cells, input, &self.casters)?;
        let drawn_views = self
            .frames
            .iter()
            .enumerate()
            .filter(|(_, frame)| frame.is_some())
            .fold(0u32, |mask, (index, _)| mask | 1 << index);
        // The reset that each view's culling uploads zeroes the indirect counts, so the page's
        // counts go into the templates of the views that the frame's count copy does not reach:
        // the camera's mirrors and probes, and the outline, skin, tone and motion views. The
        // camera's own view and every shadow view take the add-on's count word instead.
        let features = self.settings.feature_instances();
        let radii = input.scene.world(parity).radii();
        self.layout.set_feature_counts(features, radii);
        self.outlined.set_feature_counts(features, radii);
        self.scattering.set_feature_counts(features, radii);
        self.tone.set_feature_counts(features, radii);
        self.moving.set_feature_counts(features, radii);
        self.light_clusters.upload(
            list,
            arena,
            &mut self.lights,
            self.lights_made & drawn_views,
        )?;
        self.transparent
            .size(list, &self.sorted, views, binding_bytes)?;
        self.decals
            .size(list, &self.decal_layout, 1, binding_bytes)?;
        self.redraws
            .size(list, &self.redraw_layout, 1, binding_bytes)?;

        let render_size = self.graph.render_size();
        let any_probes = self.settings.probes().any();
        let list_probes = self.probes_listed || any_probes;
        self.probes_listed = any_probes;
        // The check of what pieces cull reads the counts of the camera's pieces every few frames.
        let read_pieces = !self.config.direct_draws
            && !self.layout.piece_parents.is_empty()
            && input.frame.is_multiple_of(crate::piece_check::READ_FRAMES);
        for (index, frame) in self.frames.iter().enumerate() {
            let view = ViewId::from_index(index);
            if let Some(frame) = frame {
                opaque::upload(list, arena, view, frame)?;
                if list_probes {
                    let probes = self.settings.probe_list(view, frame);
                    opaque::upload_probes(list, arena, view, &probes)?;
                }
                let levels = if occlusion && self.graph.occludes(view) {
                    Some(*self.pyramids.upload(list, arena, view, render_size)?)
                } else {
                    None
                };
                let (layout, cells) = (&self.layout, &self.cells);
                let detail = self.settings.level_view(view, input.canvas);
                let offsets = ViewCull {
                    view,
                    frame,
                    sources: layout,
                    drawn: layout,
                    cells,
                    pyramid: levels.as_ref(),
                    detail,
                }
                .upload(
                    list,
                    arena,
                    input,
                    self.config.direct_draws,
                    &mut self.culling,
                    &mut self.direct,
                )?;
                self.skinning
                    .see(frame, offsets, input.scene, parity, false);
                if !self.config.direct_draws {
                    let draws_before = if levels.is_some() {
                        Culling::reset_counts(list, arena, view, layout, input.frame, true)?;
                        layout.draws.len() as u32
                    } else {
                        // A read of the pieces' counts finds its frame in the counts' words, where
                        // the view's culling phases put them.
                        if read_pieces && view == ViewId::CAMERA {
                            let two_phases = self.culling.occludes(view);
                            Culling::reset_counts(
                                list,
                                arena,
                                view,
                                layout,
                                input.frame,
                                two_phases,
                            )?;
                        }
                        0
                    };
                    self.clusters.upload(
                        list,
                        arena,
                        view,
                        clusters::ViewRules {
                            planes: frame.frustum.planes(),
                            rule: &detail,
                            draws_before,
                            records: clusters::RecordSet::Scene,
                        },
                        levels.is_some(),
                    )?;
                }
            }
        }
        if let (true, Some(frame)) = (outline_drawn, self.frames[ViewId::CAMERA.index()]) {
            let view = ViewId::OUTLINE;
            opaque::upload(list, arena, view, &frame)?;
            let (layout, outlined, cells) = (&self.layout, &self.outlined, &self.cells);
            let detail = self.settings.level_view(view, input.canvas);
            ViewCull {
                view,
                frame: &frame,
                sources: layout,
                drawn: outlined,
                cells,
                pyramid: None,
                detail,
            }
            .upload(
                list,
                arena,
                input,
                self.config.direct_draws,
                &mut self.culling,
                &mut self.direct,
            )?;
        }
        if let (true, Some(frame)) = (skin_drawn, self.frames[ViewId::CAMERA.index()]) {
            let view = ViewId::SUBSURFACE;
            let (layout, scattering, cells) = (&self.layout, &self.scattering, &self.cells);
            let detail = self.settings.level_view(view, input.canvas);
            ViewCull {
                view,
                frame: &frame,
                sources: layout,
                drawn: scattering,
                cells,
                pyramid: None,
                detail,
            }
            .upload(
                list,
                arena,
                input,
                self.config.direct_draws,
                &mut self.culling,
                &mut self.direct,
            )?;
        }
        if let (true, Some(frame)) = (tone_drawn, self.frames[ViewId::CAMERA.index()]) {
            let view = ViewId::TONE;
            // The mask places each vertex as the scene passes do, so its view reads the camera's
            // frame in a uniform buffer of its own.
            opaque::upload(list, arena, view, &frame)?;
            let (layout, tone, cells) = (&self.layout, &self.tone, &self.cells);
            let detail = self.settings.level_view(view, input.canvas);
            ViewCull {
                view,
                frame: &frame,
                sources: layout,
                drawn: tone,
                cells,
                pyramid: None,
                detail,
            }
            .upload(
                list,
                arena,
                input,
                self.config.direct_draws,
                &mut self.culling,
                &mut self.direct,
            )?;
        }
        if let (true, Some(frame), Some(motion_frame)) = (
            motion_on,
            self.frames[ViewId::CAMERA.index()],
            motion_frame.as_ref(),
        ) {
            self.motion.upload(list, arena, &frame, motion_frame)?;
            let (layout, moving, cells) = (&self.layout, &self.moving, &self.cells);
            // The motion view picks each instance's level of detail as the camera's view does.
            let detail = self.settings.level_view(ViewId::CAMERA, input.canvas);
            self.culling.upload(
                list,
                arena,
                ViewId::MOTION,
                &frame,
                layout,
                moving,
                input.scene,
                cells,
                None,
                &detail,
            )?;
        }
        self.cascade_frames = [None; MAX_CASCADES];
        let read = self.settings.object_shading.drawn().shadows;
        if shadow.is_none() && self.cascades_held && read {
            // Receivers of point and spot light shadows read the cascades too: none now.
            let (at, bytes) = arena.push(ShadowUniform::default().as_bytes())?;
            list.push(Op::WriteBuffer, &[ids::SHADOWS, 0, at, bytes])?;
        }
        self.cascades_held = shadow.is_some() || (self.cascades_held && !read);
        self.tiles
            .upload(list, arena, ids::SHADOWS, sizes::SHADOW_UNIFORM_BYTES)?;
        for tile in 0..tiles {
            let view = ViewId::tile(tile);
            let Some(frame) = self.tiles.frame(tile).copied() else {
                continue;
            };
            // Each shadow view picks its casters' levels and patches in its own texels.
            let shadow_detail = self
                .settings
                .shadow_rule(view, shadow.as_ref(), &self.tiles, input.canvas)
                .unwrap_or_default();
            opaque::upload(list, arena, view, &frame)?;
            let (layout, casters, cells) = (&self.layout, &self.casters, &self.cells);
            let offsets = ViewCull {
                view,
                frame: &frame,
                sources: layout,
                drawn: casters,
                cells,
                pyramid: None,
                detail: shadow_detail,
            }
            .upload(
                list,
                arena,
                input,
                self.config.direct_draws,
                &mut self.culling,
                &mut self.direct,
            )?;
            self.skinning
                .see(&frame, offsets, input.scene, parity, true);
            if !self.config.direct_draws {
                self.clusters.upload(
                    list,
                    arena,
                    view,
                    clusters::ViewRules {
                        planes: frame.frustum.planes(),
                        rule: &shadow_detail,
                        draws_before: 0,
                        records: clusters::RecordSet::Casters,
                    },
                    false,
                )?;
            }
        }
        if let Some(shadow) = &shadow {
            shadows::upload(list, arena, ids::SHADOWS, shadow)?;
            self.sun_reach.upload(list, arena, shadow)?;
            for cascade in (0..cascades).filter(|&cascade| shadow.draws(cascade)) {
                let view = ViewId::cascade(cascade);
                let frame = shadow.view_frame(cascade);
                let shadow_detail = self.settings.shadow_level_view(
                    input.canvas,
                    shadow.lens(cascade),
                    cascade > 0,
                );
                opaque::upload(list, arena, view, &frame)?;
                let (layout, casters, cells) = (&self.layout, &self.casters, &self.cells);
                let offsets = ViewCull {
                    view,
                    frame: &frame,
                    sources: layout,
                    drawn: casters,
                    cells,
                    pyramid: None,
                    detail: shadow_detail,
                }
                .upload(
                    list,
                    arena,
                    input,
                    self.config.direct_draws,
                    &mut self.culling,
                    &mut self.direct,
                )?;
                self.skinning
                    .see(&frame, offsets, input.scene, parity, true);
                if !self.config.direct_draws {
                    self.clusters.upload(
                        list,
                        arena,
                        view,
                        clusters::ViewRules {
                            planes: frame.frustum.planes(),
                            rule: &shadow_detail,
                            draws_before: 0,
                            records: clusters::RecordSet::Casters,
                        },
                        false,
                    )?;
                }
                self.cascade_frames[cascade] = Some(frame);
            }
        }
        let storage = self.settings.meshes();
        self.skinning.upload(
            list,
            arena,
            input.animations,
            input.morphs,
            storage,
            input.draws,
        )?;
        let (scene, batches) = (input.scene, input.batches);
        self.sorted
            .gather(scene, batches, parity)
            .map_err(out_of_memory)?;
        self.transparent.sort(
            input.jobs,
            &self.sorted,
            &self.frames,
            scene,
            batches,
            parity,
        );
        for index in 0..views {
            let view = ViewId::from_index(index);
            self.transparent.upload(
                list,
                arena,
                view,
                &self.sorted,
                &self.skinning,
                input.jobs,
                scene,
                batches,
                parity,
            )?;
        }
        self.decal_layout
            .gather(scene, batches, parity)
            .map_err(out_of_memory)?;
        self.decals.sort(
            input.jobs,
            &self.decal_layout,
            &self.frames[..1],
            scene,
            batches,
            parity,
        );
        self.decals.upload(
            list,
            arena,
            ViewId::CAMERA,
            &self.decal_layout,
            &self.skinning,
            input.jobs,
            scene,
            batches,
            parity,
        )?;
        self.redraw_layout
            .gather(scene, batches, parity)
            .map_err(out_of_memory)?;
        self.redraws.sort(
            input.jobs,
            &self.redraw_layout,
            &self.frames[..1],
            scene,
            batches,
            parity,
        );
        self.redraws.upload(
            list,
            arena,
            ViewId::CAMERA,
            &self.redraw_layout,
            &self.skinning,
            input.jobs,
            scene,
            batches,
            parity,
        )?;
        let (frames_now, lights_now) = (&self.frames, &self.lights);
        self.particles.prepare(
            list,
            arena,
            &self.settings,
            self.settings.particles(),
            scene,
            parity,
            &ParticleViews {
                count: views,
                frame: &|k| frames_now.get(k).and_then(Option::as_ref),
                buffer: &|view| (ids::frame(view), 0),
                lamps: &|view| lights_now.get(view).map_or(&[], |l| l.grid().lights()),
                lit: LitInputs {
                    shadow_map,
                    tables: probe_array(self.bound_probes),
                    probe_grid: self.bound_probe_grid,
                },
            },
            (
                self.graph.particle_depth_texture(),
                self.graph.textures_made(),
            ),
        )?;
        self.settings.particles_mut().clear_marks();
        let camera = self.frames[ViewId::CAMERA.index()].as_ref();
        // A line buffer binds at a vertex slot and no group reads it, so the device's largest
        // buffer bounds it.
        let lines_bytes = unbound_buffer_bytes(Some(self.config.storage_binding_bytes));
        self.lines.upload(
            list,
            arena,
            &input.lines,
            camera.map(|frame| &frame.camera),
            lines_bytes,
        )?;
        // The culling reset zeroed the indirect draws, so the page's count reaches the camera's
        // view from here, and the frame copies the add-on's own count over it once every compute
        // step ended.
        self.copy_feature_counts(list, input.scene.world(parity).radii(), camera_view_mask())?;

        // Without an object that may hide others, until occlusion culling's pipelines are built,
        // or while its check finds that its passes do not pay, the frame draws no occluders' depth
        // and builds no pyramid: each camera view culls once, as without occlusion culling, into
        // the draws its opaque pass reads. While the view holds still, the check keeps its mode and
        // copies nothing, so the frames record the same commands and the view can come to rest.
        let plan = if occlusion
            && self.layout.occluders() > 0
            && self
                .pyramids
                .built(self.pipelines.builds_ahead(), input.pipelines_built)
        {
            if self.lists.still().accumulating() {
                self.check.rest(input.frame)
            } else {
                self.check.plan(input.frame)
            }
        } else {
            occlusion_check::Plan::default()
        };
        let occluding = plan.occlude;
        let (layout, casters, culling, lines) =
            (&self.layout, &self.casters, &self.culling, &self.lines);
        let clusters = &self.clusters;
        let pyramids = &self.pyramids;
        let (outlined, scattering) = (&self.outlined, &self.scattering);
        let tone = &self.tone;
        let moving = &self.moving;
        let motion_draws = motion_on && self.motion.draws();
        let (frames, cascade_frames, tiles) = (&self.frames, &self.cascade_frames, &self.tiles);
        let (background, light_clusters) = (&self.background, &self.light_clusters);
        let (depths, depth_multisampled) = (&self.depths, self.graph.scene_depth_multisampled());
        // A frame without lights pays nothing for the depth reduction.
        let light_depth_on = self.lights.camera().grid().uniform().grid[2] != 0.0;
        let skinning = &self.skinning;
        let sun_reach = &self.sun_reach;
        let drawn = |view: ViewId| match (view.cascade_index(), view.tile_index()) {
            (Some(cascade), _) => cascade_frames[cascade].is_some(),
            (_, Some(tile)) => tiles.frame(tile).is_some(),
            _ if view == ViewId::OUTLINE => outline_drawn && frames[0].is_some(),
            _ if view == ViewId::SUBSURFACE => skin_drawn && frames[0].is_some(),
            _ if view == ViewId::TONE => tone_drawn && frames[0].is_some(),
            _ if view == ViewId::MOTION => motion_draws && frames[0].is_some(),

            _ => frames[view.index()].is_some(),
        };
        // The shadow views draw the add-on's count word too, because a near instance of the draw
        // casts a shadow: the frame copies the word into each drawn shadow view's indirect draws.
        let shadow_count_views = (0..MAX_CASCADES)
            .map(ViewId::cascade)
            .chain((0..MAX_TILES).map(ViewId::tile))
            .filter(|&view| drawn(view))
            .fold(0u64, |mask, view| mask | 1 << view.index());
        let layout_of = |view: ViewId| match view {
            ViewId::OUTLINE => outlined,
            ViewId::SUBSURFACE => scattering,
            ViewId::TONE => tone,
            ViewId::MOTION => moving,

            view if view.is_camera() => layout,
            _ => casters,
        };
        let cloud_views = self.graph.cloud_views();
        let history_of = |view: ViewId| cloud_views.iter().position(|&kept| kept == Some(view));
        let still = shadow.map_or(StillMaps::default(), |shadow| shadow.still);
        let in_mask = |mask: u32, view: ViewId| {
            (view.cascade_index()).is_some_and(|cascade| mask & (1 << cascade) != 0)
        };
        let redraws_still = |view: ViewId| in_mask(still.redrawn, view);
        let keeps_still = shadow.is_some_and(|shadow| shadow.settings.kept != 0);
        // A cascade or a tile that does not draw keeps its depth: its render pass is left out.
        let skips = |role: Role| match role {
            Role::Shadow(view) | Role::ShadowTint(view) => !drawn(view),
            Role::StillShadow(view) => !redraws_still(view),
            Role::Occluders(_) => !occluding,
            Role::Pick | Role::PickResolve => pick_frame.is_none(),
            Role::Clouds(step) => !background.clouds_march(usize::from(step / 2)),
            _ => false,
        };
        let (sorted, transparent) = (&self.sorted, &self.transparent);
        let (decal_layout, decals) = (&self.decal_layout, &self.decals);
        let (redraw_layout, redraws) = (&self.redraw_layout, &self.redraws);
        let particles = &self.particles;
        let (settings, meshes) = (&self.settings, &self.meshes);
        let motion_state = &mut self.motion;
        let blended_layer = self.graph.weighted_declared() || self.graph.moment_declared();
        let single_layer = self.graph.single_declared();
        let copied = self.graph.transmission_copied();
        let direct_draws = self.config.direct_draws;
        let leave_out_unseen = self.config.leave_out_unseen;
        let direct = &self.direct;
        // A direct draw's instance count changes every frame, so the direct path records the
        // draws in the pass instead of replaying a bundle.
        let record_direct_view = |list: &mut DrawList,
                                  view: ViewId,
                                  kind: Bundle,
                                  tint_frame: u32|
         -> Result<(), RecordError> {
            // The skin pass draws the camera's objects into its own target, so it leaves out
            // what the camera's view leaves out, as its bundle does.
            let targets_view = if kind == Bundle::Subsurface {
                ViewId::CAMERA
            } else {
                view
            };
            let hidden_targets = settings.hidden_targets(targets_view);
            let textures = settings.textures();
            let hidden = |group| textures.group_pass_views(group) & hidden_targets != 0;
            opaque::record_direct(
                list,
                view,
                layout_of(view),
                meshes,
                kind,
                direct.counts(view),
                &hidden,
                leave_out_unseen,
                tint_frame,
            )
        };
        let pick_pipeline = self.pick.resolve.map_or(0, |(id, _)| id);
        let pick_group = self.pick.group;
        let pick_pixel = pick_frame.map(|(_, pixel)| pixel);
        let feature_layout = &self.layout;
        let camera_two_sets = culling.occludes(ViewId::CAMERA);
        let feature_table = self.settings.feature_instances();
        let feature_radii = input.scene.world(parity).radii();
        let feature_rows = &self.feature_rows;
        // The scene group that each view's blended draws bind for a custom material that reads the
        // scene's depth: the copy of the camera's opaque depth in the camera's view, and the blank
        // texel in another view. The graph chooses it, as the CPU-culled builder asks it to, so the
        // two builders share one rule.
        let mut scene_groups = [0u32; MAX_VIEWS];
        for (index, group) in scene_groups.iter_mut().enumerate() {
            *group = self.graph.material_scene_group(ViewId::from_index(index));
        }
        self.graph.record(
            list,
            |view| settings.clear_color_of(view),
            skips,
            |list, role| match role {
                Role::LightClusters => light_clusters.record(list),
                Role::LightDepth if light_depth_on => {
                    depths.record(list, ViewId::CAMERA, depth_multisampled)
                }
                Role::LightDepth => Ok(()),
                Role::Skin => skinning.record(list),
                Role::Cull(ViewId::MOTION) if drawn(ViewId::MOTION) => {
                    culling.record(list, ViewId::MOTION, moving, Phase::Motion(parity))
                }
                Role::Motion if drawn(ViewId::MOTION) => {
                    opaque::record(list, ViewId::MOTION, Bundle::Motion(parity))
                }
                Role::Cull(view) if direct_draws && drawn(view) => Ok(()),
                Role::Cull(view) if drawn(view) => {
                    let early = occluding && culling.occludes(view);
                    let phase = if early { Phase::Early } else { Phase::Once };
                    culling.record(list, view, layout_of(view), phase)?;
                    // Cluster levels follow each phase that fills draws: after the first, the
                    // occluders' patches, which their pass draws, and after the late one, or the
                    // only one, the patches that the view's opaque pass draws.
                    clusters.record(list, view, layout_of(view), early)
                }
                Role::Prepass(view) if drawn(view) => {
                    if direct_draws {
                        record_direct_view(list, view, Bundle::Prepass, 0)
                    } else {
                        opaque::record(list, view, Bundle::Prepass)
                    }
                }
                Role::Occluders(view) if drawn(view) => {
                    opaque::record(list, view, Bundle::Occluders)
                }
                Role::StillShadow(view) if redraws_still(view) => {
                    opaque::record(list, view, Bundle::StillCasters)
                }
                // The copy of the still casters is in the layer already, or this pass draws them.
                Role::Shadow(view) if keeps_still && view.cascade_index().is_some() => {
                    if drawn(view) && !in_mask(still.copied, view) {
                        opaque::record(list, view, Bundle::StillCasters)?;
                    }
                    if drawn(view) {
                        opaque::record(list, view, Bundle::MovingCasters)?;
                    }
                    Ok(())
                }
                Role::Opaque(view) | Role::Shadow(view) if drawn(view) => {
                    let backdrop = settings.draws_background(view);
                    if backdrop {
                        let (group, history) = (ids::frame_group(view), history_of(view));
                        background.record(list, group, &[], Place::First, history)?;
                    }
                    if direct_draws {
                        // A shadow view of the atlas's tiles draws with its tile pipeline, as its
                        // bundle did; a cascade draws with the cascade pipeline.
                        let kind = if view.tile_index().is_some() {
                            Bundle::Tile
                        } else if settings.draws_alone(view) {
                            Bundle::Alone
                        } else {
                            Bundle::Opaque
                        };
                        let tint_frame = if self.shadow_tint_on
                            && view.cascade_index().is_none()
                            && view.tile_index().is_none()
                        {
                            ids::tint_frame_group(view)
                        } else {
                            0
                        };
                        record_direct_view(list, view, kind, tint_frame)?;
                    } else {
                        opaque::record(list, view, Bundle::Opaque)?;
                    }
                    if backdrop {
                        let (group, history) = (ids::frame_group(view), history_of(view));
                        background.record(list, group, &[], Place::Last, history)?;
                    }
                    Ok(())
                }
                Role::ShadowTint(view) if drawn(view) => {
                    if direct_draws {
                        record_direct_view(list, view, Bundle::Tint, 0)
                    } else {
                        opaque::record(list, view, Bundle::Tint)
                    }
                }
                Role::SunReach(cascades) => sun_reach.record(list, cascades),
                Role::Pyramid(view) if drawn(view) && occluding => pyramids.record(list, view),
                Role::LateCull(view) if drawn(view) && occluding => {
                    culling.record(list, view, layout, Phase::Late)?;
                    clusters.record(list, view, layout, false)
                }
                Role::OutlineMask if drawn(ViewId::OUTLINE) || drawn(ViewId::TONE) => {
                    if drawn(ViewId::OUTLINE) {
                        if direct_draws {
                            record_direct_view(list, ViewId::OUTLINE, Bundle::Outline, 0)?;
                        } else {
                            opaque::record(list, ViewId::OUTLINE, Bundle::Outline)?;
                        }
                    }
                    if drawn(ViewId::TONE) {
                        if direct_draws {
                            record_direct_view(list, ViewId::TONE, Bundle::Tone, 0)?;
                        } else {
                            opaque::record(list, ViewId::TONE, Bundle::Tone)?;
                        }
                    }
                    Ok(())
                }
                Role::SkinLight if drawn(ViewId::SUBSURFACE) => {
                    if direct_draws {
                        record_direct_view(list, ViewId::SUBSURFACE, Bundle::Subsurface, 0)
                    } else {
                        opaque::record(list, ViewId::SUBSURFACE, Bundle::Subsurface)
                    }
                }
                Role::DebugLines => lines.record(list, ids::frame_group(ViewId::CAMERA), &[]),
                // The fog's light step and the transparency layers' composites read the camera's
                // frame values.
                Role::FogLight(_) | Role::WeightedComposite | Role::MomentComposite => {
                    bind_frame_group(list, ids::frame_group(ViewId::CAMERA), &[])
                }
                Role::Clouds(step) => {
                    let place = usize::from(step / 2);
                    let view = cloud_views[place].unwrap_or(ViewId::CAMERA);
                    background.record_cloud_step(list, place, ids::frame_group(view), &[])
                }
                Role::Transparent(view) => {
                    let rows = SortedRows::transparent(view, blended_layer, single_layer, copied);
                    let frame = ids::frame_group(view);
                    // The camera's transparent pass draws after the copy of its opaque depth; a
                    // scene pass's view has no copy, so the graph gives it the blank texel.
                    let scene = scene_groups.get(view.index()).copied().unwrap_or(0);
                    transparent.record(
                        list, view, rows, sorted, skinning, settings, meshes, frame, 0, scene,
                        particles,
                    )
                }
                Role::Decals => {
                    let depth = ids::DECAL_DEPTH_GROUP;
                    let view = ViewId::CAMERA;
                    decals.record(
                        list,
                        view,
                        SortedRows::All,
                        decal_layout,
                        skinning,
                        settings,
                        meshes,
                        ids::DECAL_FRAME_GROUP,
                        depth,
                        ids::MATERIAL_SCENE_GROUPS,
                        particles,
                    )
                }
                Role::DecalRedraw => {
                    let view = ViewId::CAMERA;
                    // The redrawn objects read the tint map as the opaque pass does.
                    let frame = if self.shadow_tint_on {
                        ids::tint_frame_group(view)
                    } else {
                        ids::frame_group(view)
                    };
                    redraws.record(
                        list,
                        view,
                        SortedRows::All,
                        redraw_layout,
                        skinning,
                        settings,
                        meshes,
                        frame,
                        0,
                        ids::MATERIAL_SCENE_GROUPS,
                        particles,
                    )
                }
                Role::Pick => {
                    // One pixel is all the frame reads, so the pass shades no other.
                    if let Some((x, y)) = pick_pixel {
                        list.push(Op::SetScissor, &[x, y, 1, 1])?;
                    }
                    let hidden_targets = settings.hidden_targets(ViewId::CAMERA);
                    let textures = settings.textures();
                    let hidden =
                        |group: u32| textures.group_pass_views(group) & hidden_targets != 0;
                    let counts = direct_draws.then(|| direct.counts(ViewId::CAMERA));
                    // The pick reads the draws that the camera's opaque pass drew.
                    let first_draw = if camera_two_sets {
                        layout.draws.len() as u32
                    } else {
                        0
                    };
                    opaque::record_pick(
                        list,
                        ViewId::CAMERA,
                        layout,
                        meshes,
                        counts,
                        first_draw,
                        &hidden,
                        leave_out_unseen,
                    )
                }
                Role::PickResolve => {
                    list.push(Op::SetPipeline, &[pick_pipeline])?;
                    list.push(Op::SetBindGroup, &[0, pick_group, 0])?;
                    list.push(Op::Draw, &[3, 1, 0, 0])?;
                    Ok(())
                }
                // The weighted and moment layers draw no custom material, so their draws bind the
                // blank depth. The one-sample layer draws after the copy of the opaque depth, which
                // its surfaces read as the camera's transparent pass's do.
                Role::Weighted | Role::Moment | Role::Single => {
                    let (rows, scene) = match role {
                        Role::Weighted => (SortedRows::Weighted, ids::MATERIAL_SCENE_GROUPS),
                        Role::Moment => (SortedRows::Moment, ids::MATERIAL_SCENE_GROUPS),
                        _ => (SortedRows::Single, scene_groups[ViewId::CAMERA.index()]),
                    };
                    transparent.record(
                        list,
                        ViewId::CAMERA,
                        rows,
                        sorted,
                        skinning,
                        settings,
                        meshes,
                        ids::frame_group(ViewId::CAMERA),
                        0,
                        scene,
                        particles,
                    )
                }
                Role::MomentColour => transparent.record(
                    list,
                    ViewId::CAMERA,
                    SortedRows::MomentColour,
                    sorted,
                    skinning,
                    settings,
                    meshes,
                    ids::moment_frame_group(ViewId::CAMERA),
                    0,
                    0,
                    particles,
                ),
                _ => Ok(()),
            },
            // The feature draws' reads wait for the frame's one conversion point below, which is
            // the only place a compute write is certainly final for the pass that reads it.
            |_| Ok(()),
            // Every compute write is final before the first render pass: the frame converts the
            // feature-instance rows, then copies each count word into the indirect draws of the
            // camera's view and of every shadow view.
            |list| {
                feature_rows.record(list, feature_table)?;
                copy_feature_counts(
                    list,
                    feature_layout,
                    feature_table,
                    feature_radii,
                    camera_view_mask(),
                    camera_two_sets,
                )?;
                copy_feature_counts(
                    list,
                    casters,
                    feature_table,
                    feature_radii,
                    shadow_count_views,
                    false,
                )
            },
            |list| {
                if motion_on {
                    motion_state.finish(list, parity, layout, skinning)?;
                }
                Ok(())
            },
        )?;
        if let Some((request, pixel)) = pick_frame
            && let Some(texture) = self.graph.pick_result_texture()
        {
            let buffer = ids::PICK_BUFFERS + request.ring;
            crate::pick::record_readback(
                list,
                &request,
                pixel,
                input.canvas,
                texture,
                buffer,
                false,
            )?;
            self.settings.take_pick();
        }
        // The occlusion check's counts copy once the camera's late culling phase has counted them,
        // and the counts of the pieces' draws with them, or in a read of their own. A frame that
        // loads only counts nothing, so it copies none.
        let occlusion_read = plan.read && self.culling.occludes(ViewId::CAMERA);
        if (occlusion_read || read_pieces)
            && input.draws
            && self.count_reads.record(
                list,
                ViewId::CAMERA,
                &self.layout,
                self.layout_epoch,
                input.frame,
                self.culling.occludes(ViewId::CAMERA),
                occlusion_read,
                read_pieces,
            )?
            && occlusion_read
        {
            self.check.read_recorded();
        }
        // A read of a compute pass's region copies it once the pass's runs have finished, in a
        // frame that draws: a frame that loads only runs no pass, so the read waits.
        if input.draws
            && let Some(mut read) = self.settings.take_pass_read()
            && let Some((texture, size)) = self.graph.read_target(read.view as usize)
        {
            read.layer = self.graph.read_layer(read.view as usize, read.layer);
            // A canvas that shrank since the call leaves the region past the edge, and a copy
            // there would reject the frame's commands, so it is skipped for the read's timeout.
            crate::readback::record_region(
                list,
                &read,
                texture,
                ids::PASS_READ_BUFFERS + read.ring,
                size,
            )?;
        }
        self.settings.settle_tints(input, created_pipelines);
        self.tiles.finish(
            input.frame,
            created_pipelines,
            input.pipelines_built,
            input.draws,
        );
        self.settings.still_shadows_mut().finish(
            input.frame,
            created_pipelines,
            input.pipelines_built,
        );
        Ok(upload_everything)
    }

    /// Records the bundles of a camera view's opaque pass and depth prepass, with the buckets that
    /// the view sees.
    fn record_view_bundles(
        &self,
        list: &mut DrawList,
        view: ViewId,
        occludes: bool,
        scene_targets: PassTargets,
        depth_pass: Prepass,
    ) -> Result<(), RecordError> {
        // With occlusion culling, the depth prepass and the opaque pass draw the second set of
        // indirect draws, and the occluders' pass the first, into its depth target alone.
        let first_draw = if occludes {
            self.layout.draws.len() as u32
        } else {
            0
        };
        // A view leaves out the objects whose maps show a target that is not ready for it.
        let hidden_targets = self.settings.hidden_targets(view);
        let textures = self.settings.textures();
        let hidden = |group| textures.group_pass_views(group) & hidden_targets != 0;
        let alone = self.settings.draws_alone(view);
        let kind = if alone { Bundle::Alone } else { Bundle::Opaque };
        let tint_frame = if self.shadow_tint_on {
            ids::tint_frame_group(view)
        } else {
            0
        };
        opaque::record_bundle(
            list,
            view,
            &self.layout,
            &self.meshes,
            scene_targets,
            kind,
            first_draw,
            &hidden,
            self.config.leave_out_unseen,
            tint_frame,
        )?;
        if depth_pass != Prepass::Off && !alone {
            let depth = Bundle::Prepass;
            opaque::record_bundle(
                list,
                view,
                &self.layout,
                &self.meshes,
                scene_targets.prepass(),
                depth,
                first_draw,
                &hidden,
                self.config.leave_out_unseen,
                0,
            )?;
        }
        Ok(())
    }

    /// Records the depth bundle that a two-phase view's occluders' pass replays into `targets`: the
    /// buckets that held occluders lately, of those whose maps the view reads.
    fn record_occluders(
        &self,
        list: &mut DrawList,
        view: ViewId,
        targets: PassTargets,
    ) -> Result<(), RecordError> {
        let hidden_targets = self.settings.hidden_targets(view);
        let textures = self.settings.textures();
        let hidden = |group| textures.group_pass_views(group) & hidden_targets != 0;
        opaque::record_occluders_bundle(
            list,
            view,
            &self.layout,
            &self.meshes,
            targets,
            &hidden,
            &self.occluder_buckets,
            self.config.leave_out_unseen,
        )
    }

    /// Makes each feature-instance draw's buffers when they do not exist or the capacity grew, and
    /// writes the page's count into each count word. The frame records this before its compute
    /// passes, so a scene whose add-on writes the count with compute starts from the page's count
    /// and the compute's own write lands after it.
    fn feature_buffers(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
    ) -> Result<(), RecordError> {
        if self.settings.feature_instances().is_empty() {
            return Ok(());
        }
        let places = self.settings.feature_instances().capacity();
        for place in 0..places {
            let id = place as u32 + 1;
            let Some((_, _, count)) = self.settings.feature_instances().record(id) else {
                continue;
            };
            let (at, bytes) = arena.push(&count.to_le_bytes())?;
            list.push(Op::WriteBuffer, &[ids::feature_count(id), 0, at, bytes])?;
            // The rows that the page wrote reach the add-on's own instance buffer.
            let floats = crate::feature_instances::INSTANCE_FLOATS as usize;
            if let Some((start, rows)) = self.settings.feature_instances_mut().take_changed(id) {
                let from = start as usize * floats;
                let to = (start as usize + rows as usize) * floats;
                let bytes = floats_as_bytes(&self.settings.feature_instances().rows(id)[from..to]);
                let (at, bytes) = arena.push(bytes)?;
                list.push(
                    Op::WriteBuffer,
                    &[
                        ids::feature_instances(id),
                        start * crate::feature_instances::INSTANCE_BYTES,
                        at,
                        bytes,
                    ],
                )?;
            }
        }
        Ok(())
    }

    /// Creates the buffers of every feature-instance draw whose capacity changed. A compute pass
    /// binds them, and the graph records its bind group before the frame's uploads, so the buffers
    /// exist first.
    fn create_feature_buffers(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        if self.settings.feature_instances().is_empty() {
            return Ok(());
        }
        let places = self.settings.feature_instances().capacity();
        for place in 0..places {
            let id = place as u32 + 1;
            let Some((_, capacity, _)) = self.settings.feature_instances().record(id) else {
                continue;
            };
            if self.feature_capacity.get(place).copied() == Some(capacity) {
                continue;
            }
            list.push(
                Op::CreateBuffer,
                &[
                    ids::feature_instances(id),
                    capacity * crate::feature_instances::INSTANCE_BYTES,
                    usage::STORAGE | usage::COPY_DST,
                ],
            )?;
            // The rows that the draw reads: the conversion writes them from the world rows each
            // frame, so the camera can move without an upload of the page's rows.
            list.push(
                Op::CreateBuffer,
                &[
                    ids::feature_relative(id),
                    capacity * crate::feature_instances::INSTANCE_BYTES,
                    usage::VERTEX | usage::STORAGE,
                ],
            )?;
            list.push(
                Op::CreateBuffer,
                &[
                    ids::feature_count(id),
                    crate::feature_instances::COUNT_BYTES,
                    usage::STORAGE | usage::COPY_DST | usage::COPY_SRC,
                ],
            )?;
            if place >= self.feature_capacity.len() {
                self.feature_capacity.resize(place + 1, 0);
            }
            self.feature_capacity[place] = capacity;
            // A buffer that this device makes again holds no rows until the frame uploads them.
            self.settings.feature_instances_mut().mark_all_changed(id);
        }
        Ok(())
    }

    /// Copies each feature-instance draw's count word into the instance count of its bucket's
    /// indirect draws in `views`, as a mask of the views' places in the view list.
    fn copy_feature_counts(
        &self,
        list: &mut DrawList,
        radii: &[f32],
        views: u64,
    ) -> Result<(), RecordError> {
        copy_feature_counts(
            list,
            &self.layout,
            self.settings.feature_instances(),
            radii,
            views,
            self.culling.occludes(ViewId::CAMERA),
        )
    }

    /// True when this frame draws the pick that waits: no pipeline of it still builds, neither the
    /// resolve's nor one of a bucket. A frame that gives false records no read, so the request stays.
    /// A lost pipeline never builds, so the pick does not wait for it: the read lands, and a ray
    /// answers in its place ([`FrameBuilder::pick_covers_scene`]).
    fn pick_ready(&self, input: &FrameInput<'_>, requested: bool) -> bool {
        let Some((resolve, _)) = self.pick.resolve.filter(|_| requested) else {
            return false;
        };
        let picks = self.layout.buckets.iter().map(|bucket| bucket.pick);
        self.pipelines.all_settled(
            picks.filter(|&id| id != 0).chain([resolve]),
            input.pipelines_built,
        )
    }

    /// Prepares the frame's pick while it draws one: it creates the ring's read buffers and the
    /// bind group that the resolve pass reads the id target through, and says which pixel the
    /// frame copies back.
    fn begin_pick(
        &mut self,
        list: &mut DrawList,
        input: &FrameInput<'_>,
        drawing: bool,
    ) -> Result<Option<crate::pick::PickFrame>, RecordError> {
        let Some(request) = self.settings.pick().filter(|_| drawing) else {
            return Ok(None);
        };
        let Some(texture) = self.graph.pick_sample_texture() else {
            return Ok(None);
        };
        if !self.pick.buffers_made {
            for ring in 0..crate::pick::RING as u32 {
                list.push(
                    Op::CreateBuffer,
                    &[
                        ids::PICK_BUFFERS + ring,
                        crate::pick::READ_BYTES,
                        usage::MAP_READ | usage::COPY_DST,
                    ],
                )?;
            }
            self.pick.buffers_made = true;
        }
        if self.pick.group == 0 || self.pick.bound != texture {
            let group = ids::PICK_GROUP;
            let words = [
                group,
                bind_layout::VIEW_COPY,
                1,
                0,
                resource_kind::TEXTURE,
                texture,
                0,
                0,
            ];
            list.push(Op::CreateBindGroup, &words)?;
            self.pick.group = group;
            self.pick.bound = texture;
        }
        let size = self.graph.render_size();
        let pixel = crate::pick::pixel_of(
            &request,
            self.settings.pixel_ratio(),
            input.render_scale,
            size,
        );
        Ok(Some((request, pixel)))
    }

    /// Makes the row values texture big enough for the scene layout's sources with row values,
    /// with room to grow, and at least one texel row, which the frame groups bind while no batch
    /// has row values. Returns true when it made the texture again.
    fn size_row_values(&mut self, list: &mut DrawList) -> Result<bool, RecordError> {
        let needed = (self.layout.value_sources).div_ceil(sizes::ROW_VALUES_PER_TEXTURE_ROW);
        let limit = BUDGET[Limit::TextureDimension2D as usize];
        DataTexture::row_values(ids::ROW_VALUES, 1).grow(list, &mut self.value_rows, needed, limit)
    }

    /// Records the creation of the material table, the data texture of materials' custom values,
    /// and three.js's table of specular terms, whose sizes never change, and of the shadows'
    /// settings block and sampler.
    fn create_fixed(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        shadows::create_objects(
            list,
            ids::SHADOWS,
            ids::SHADOW_SAMPLER,
            Some(ids::SHADOW_TEXEL_SAMPLER),
        )?;
        probe_grid::create_objects(list, ids::BLANK_PROBE_GRID)?;
        // The buffers that a read of a compute pass's region lands in, one for each read that may
        // wait for the GPU.
        for ring in 0..crate::readback::RING as u32 {
            list.push(
                Op::CreateBuffer,
                &[
                    ids::PASS_READ_BUFFERS + ring,
                    crate::readback::MAX_BYTES,
                    usage::MAP_READ | usage::COPY_DST,
                ],
            )?;
        }
        let materials = self.config.max_materials.max(1);
        list.push(
            Op::CreateBuffer,
            &[
                ids::MATERIALS,
                materials * MATERIAL_FLOATS as u32 * 4,
                usage::STORAGE | usage::COPY_DST,
            ],
        )?;
        list.push(
            Op::CreateTexture,
            &[
                ids::CUSTOM_VALUES,
                MATERIAL_TEXELS + dfg::SIZE,
                materials.max(dfg::SIZE),
                1,
                format::RGBA32_FLOAT,
                texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
                1,
                1,
                view::D2,
            ],
        )?;
        list.push(
            Op::CreateBuffer,
            &[
                ids::OBJECT_RANGES,
                sizes::OBJECT_RANGE_BYTES,
                usage::UNIFORM | usage::COPY_DST,
            ],
        )?;
        list.push(
            Op::CreateBuffer,
            &[
                ids::PROBE_LISTS,
                MAX_VIEWS as u32 * probes::LIST_STRIDE,
                usage::UNIFORM | usage::COPY_DST,
            ],
        )?;
        probes::create_blank(list, ids::BLANK_PROBES)?;
        // The probes own the frame group's shared array of the probes' maps and the light tables.
        self.settings.probes_mut().set_textures(ProbeTextures {
            first: ids::PROBE_TEXTURES,
        });
        environment::create_objects(list, ids::BLANK_ENVIRONMENT, ids::ENVIRONMENT_SAMPLER)?;
        ao::create_blank(list, ids::BLANK_AO)?;
        transmission::create_blank(list, ids::BLANK_TRANSMISSION)?;
        // The light cluster groups bind the depth reduction, so it comes before their groups.
        self.depths.create_buffer(list)?;
        lights::create(list, ViewId::CAMERA, self.lights.camera())?;
        self.lights_made = 1 << ViewId::CAMERA.index();
        self.dfg_pending = true;
        self.created = true;
        Ok(())
    }

    /// True when objects on the layers that decals skip must draw again after them: some object is
    /// a decal, and decals skip some layers.
    fn redraws_wanted(&self) -> bool {
        !self.decal_layout.is_empty() && self.settings.decal_skipped_layers() != 0
    }

    /// Makes a view's frame group, and keeps the camera's inputs for the decal pass's frame group.
    fn bind_frame(
        &mut self,
        list: &mut DrawList,
        view: ViewId,
        inputs: FrameInputs,
    ) -> Result<(), RecordError> {
        opaque::bind_frame(list, view, &inputs, self.layout.parallax_frame())?;
        if view == ViewId::CAMERA {
            // The moment layer's frame group carries the camera's frame entries too, so it follows
            // every remake of the camera's group, such as a new probes array that holds the light
            // tables' new layers.
            if let Some(store) = self.graph.moment_store() {
                opaque::bind_moment_frame(list, &inputs, store)?;
            }
            self.camera_frame = Some(inputs);
            self.decal_frame_stale = true;
            // The moment layer's colour pass draws with the same textures, and the moment store.
            if let Some(store) = self.graph.moment_store() {
                opaque::bind_moment_frame(list, &inputs, store)?;
            }
        }
        Ok(())
    }

    /// Makes the decal pass's groups while the pass runs: its frame group when the pass starts and
    /// whenever the camera's frame group is made again, and the group of the scene depth that it
    /// reads when the pass starts and when the frame made the plan's textures again.
    fn bind_decal_groups(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        let depth = self.graph.decal_depth();
        match (depth, self.camera_frame) {
            (Some(_), Some(inputs)) if self.decal_frame_stale => {
                opaque::bind_decal_frame(list, &inputs)?;
                self.decal_frame_stale = false;
            }
            (None, _) => self.decal_frame_stale = true,
            _ => {}
        }
        if let Some(texture) = depth
            && (self.graph.textures_made() || depth != self.decal_depth_bound)
        {
            let layout = if self.graph.decal_depth_multisampled() {
                bind_layout::DECAL_DEPTH_MS
            } else {
                bind_layout::DECAL_DEPTH
            };
            let group = ids::DECAL_DEPTH_GROUP;
            let words = [group, layout, 1, 0, resource_kind::TEXTURE, texture, 0, 0];
            list.push(Op::CreateBindGroup, &words)?;
        }
        self.decal_depth_bound = depth;
        Ok(())
    }

    /// The most that one frame can copy into its arena for the scene as it stands: mesh data not
    /// uploaded yet, the whole material table, three.js's table of specular terms, both layouts'
    /// tables, the light grid, each view's, each cascade's and each tile's frame uniform, culling
    /// parameters and indirect draws, the cascades' and the tiles' uniforms, and the final pass's
    /// settings. `shadow_views` counts the cascades and tiles that draw this frame, each of which
    /// uploads the casters it sees. `active_sources` bounds the sources that can draw this frame,
    /// which is all that the views copy.
    fn upload_bound(&self, shadow_views: usize, active_sources: u32) -> usize {
        let meshes = self.meshes.pending_bytes(self.settings.meshes().pages());
        // The cluster tables upload again whenever the layout changes, and every view uploads its
        // three blocks of dispatch parameters. Both belong to the cluster pass, which the direct
        // path does not record.
        let clusters = if self.config.direct_draws {
            0
        } else {
            clusters::Clusters::upload_bytes(&self.layout)
                + clusters::Clusters::upload_bytes(&self.casters)
        };
        let materials = self.settings.materials().capacity() as usize * MATERIAL_FLOATS * 4 * 2
            + dfg::BYTES
            + ao::BLANK_BYTES;
        let per_view = |layout: &Layout| {
            (sizes::FRAME_UNIFORM_BYTES + sizes::CULL_PARAMS_BYTES) as usize
                + layout.draws.len() * INDIRECT_BYTES as usize
                + if self.config.direct_draws {
                    layout.copy_upload_bytes(active_sources) as usize
                } else {
                    0
                }
        };
        let camera_views = self.settings.views().len();
        let pyramids = if self.graph.occlusion() {
            Pyramids::UPLOAD_BYTES
        } else {
            0
        };
        let motion = if self.layouts_moving {
            per_view(&self.moving) + crate::motion::BLOCK_BYTES as usize
        } else {
            0
        };
        let views = camera_views
            * (per_view(&self.layout) + pyramids + probes::LIST_BYTES as usize)
            + per_view(&self.outlined)
            + per_view(&self.scattering)
            + motion;
        let shadow_copies = shadow_views * per_view(&self.casters);
        let tables = self.layout.upload_bound()
            + self.casters.upload_bound()
            + self.outlined.upload_bound()
            + self.scattering.upload_bound()
            + self.moving.upload_bound();

        let lights = self.lights.upload_room() + LightDepths::UPLOAD_BYTES;
        let shadows = sizes::SHADOW_SETTINGS_BYTES as usize
            + CloudShadowPass::UPLOAD_BYTES
            + SunReachPass::UPLOAD_BYTES;
        let sorted = Transparent::upload_bound(&self.sorted, camera_views)
            + Transparent::upload_bound(&self.decal_layout, 1)
            + Transparent::upload_bound(&self.redraw_layout, 1);
        let particles = self
            .particles
            .upload_bound(self.settings.particles(), camera_views);
        let skinning = self.skinning.upload_bound(self.settings.meshes());
        meshes
            + skinning
            + materials
            + clusters
            + tables
            + lights
            + views
            + shadow_copies
            + shadows
            + sorted
            + particles
            // The page's rows that this frame uploads, then the camera that the conversion reads.
            + self.settings.feature_instances().pending_bytes()
            + FeatureRows::UPLOAD_BYTES
            + self.graph.upload_bound()
            + BackgroundPass::UPLOAD_BYTES
            + PhysicalSkyPass::UPLOAD_BYTES
            + cloud_noise::upload_bytes(self.cloud_noise_made, self.settings.cloud_steps())
    }
}

impl GpuDrivenRenderer {
    /// Starts or stops keeping a copy of each view's written sorted instances, for a test that
    /// compares a skipped frame's buffer with a full write. The copies allocate, so the engine
    /// leaves this off.
    #[doc(hidden)]
    pub fn capture_sorted_instances(&mut self, on: bool) {
        self.transparent.set_capture(on);
    }

    /// The sorted instances that the last recorded frame wrote for `view`, or nothing when the
    /// frame wrote none or [`Self::capture_sorted_instances`] is off.
    #[doc(hidden)]
    pub fn captured_sorted_instances(&self, view: ViewId) -> &[u8] {
        self.transparent.captured(view)
    }

    /// Holds the culling's order passes back until frame `frame`, while every other pipeline
    /// builds as usual. A test that the still view accumulates no unordered frame asks for it: the
    /// still view's own pipelines otherwise build with the order passes, which hides that rule.
    /// Only the renderer's own tests compile it.
    #[cfg(feature = "testing")]
    pub fn hold_order_until(&mut self, frame: u32) {
        self.culling.hold_order_until(frame);
    }

    /// The instance counts that the tone view's indirect draws start each frame with. Only the
    /// renderer's own tests compile it.
    #[cfg(feature = "testing")]
    pub fn tone_draw_counts(&self) -> Vec<u32> {
        (self.tone.indirect_template)
            .chunks(sizes::INDIRECT_WORDS as usize)
            .map(|draw| draw[1])
            .collect()
    }

    /// Forgets what each view's sorted instance buffer holds, so the next recorded frame writes
    /// every row again. A test that measures a skipped frame against a full write asks for it.
    #[doc(hidden)]
    pub fn forget_sorted_instances(&mut self) {
        self.transparent.forget_written();
    }

    /// Tells the graph which pass targets the shadow, motion and pick passes' materials sample,
    /// so each of those passes reads them and runs after the pass that writes them.
    fn sync_drawn_views(&mut self) {
        self.graph.set_drawn_views(DrawnViews {
            casters: self.casters.material_views,
            motion: self.moving.material_views,
            pick: self.layout.pick_views,
        });
    }

    /// The upload bound that the next frame can need with the current settings and inputs, or an
    /// upper bound of it: the shadow views that the settings and lights allow, the sources that
    /// draw, the tables, and the frame's own uploads. A page that turns off a shadow or steps its
    /// preset down lowers it, and a frame the memory refused can then record again.
    fn forecast_bound(&self, input: &FrameInput<'_>) -> usize {
        self.upload_bound(self.most_shadow_views(input), active_sources(input))
            + LinesPass::upload_bytes(&input.lines)
            + if self.settings.capsule_strength() > 0.0 {
                input.capsules.upload_bytes()
            } else {
                0
            }
    }

    /// The most shadow views that the current settings and lights can draw: the sun's cascades,
    /// the sun's hero tile, and the tiles that the spot and point lights fill. A frame can draw
    /// fewer of the sun's cascades, so this bounds its shadow views from above.
    fn most_shadow_views(&self, input: &FrameInput<'_>) -> usize {
        let sun = self.settings.sun_shadow();
        let cascades = sun
            .map_or(0, |shadow| shadow.cascades as usize)
            .min(MAX_CASCADES);
        let hero = usize::from(sun.is_some_and(|shadow| shadow.hero.is_some()));
        let settings = self.settings.tile_settings();
        let faces = if settings.point_shadows {
            shadow_tiles::POINT_FACES
        } else {
            0
        };
        let tiles: usize = input
            .shadow_lights
            .iter()
            .map(|light| match light.kind {
                null3d_core::lights::kind::SPOT => 1,
                null3d_core::lights::kind::POINT => faces,
                _ => 0,
            })
            .sum();
        let room = MAX_TILES.saturating_sub(hero);
        cascades + hero + tiles.min(settings.tiles as usize).min(room)
    }
}

impl FrameBuilder for GpuDrivenRenderer {
    fn account(&self, register: &mut null3d_core::memory::MemoryRegister) {
        let mut layouts = null3d_core::memory::MemoryUse::default();
        for layout in [&self.layout, &self.outlined, &self.moving, &self.scattering] {
            layout.account(&mut layouts);
        }
        self.direct.account(&mut layouts);
        register.add(null3d_core::memory::area::LAYOUTS, layouts);
        let mut casters = null3d_core::memory::MemoryUse::default();
        self.casters.account(&mut casters);
        register.add(null3d_core::memory::area::CASTERS, casters);
        let size = std::mem::size_of::<(crate::frame::BucketKey, u32)>() as u64;
        register.add(
            null3d_core::memory::area::BUCKET_KEYS,
            null3d_core::memory::MemoryUse::new(
                self.key_counts.capacity() as u64 * size,
                self.key_counts.len() as u64 * size,
            ),
        );
        register.add(null3d_core::memory::area::CELLS, self.cells.memory_use());
        self.lists.account(register);
    }

    fn settings(&self) -> &SceneSettings {
        &self.settings
    }

    fn take_bounce_measure(&mut self) -> Option<(u32, u32)> {
        self.graph.take_bounce_measure()
    }

    fn bounce_measure_pending(&self) -> bool {
        self.graph.bounce_measure_pending()
    }

    fn settings_mut(&mut self) -> &mut SceneSettings {
        &mut self.settings
    }

    fn drawn_scale(&self, asked: RenderScale, pipelines_built: u32) -> RenderScale {
        self.graph.drawn_scale(
            asked,
            self.settings.render_scaling(),
            self.settings.sharpen().is_some(),
            &self.pipelines,
            pipelines_built,
        )
    }

    fn max_sources(&self) -> u32 {
        max_sources(self.config.storage_binding_bytes)
    }

    fn reserve_sources(&mut self, sources: u32, _added: &AddedRows) -> Result<(), TryReserveError> {
        self.layout.reserve(sources)?;
        self.casters.reserve(sources)?;
        self.outlined.reserve(sources)?;
        self.scattering.reserve(sources)?;
        self.moving.reserve(sources)?;
        Ok(())
    }

    fn record_loads(&mut self, frame: u32, apart: bool) -> Result<(), RecordError> {
        self.lists
            .record_loads(frame, self.settings.textures_mut(), apart)
    }

    fn record(&mut self, input: &FrameInput<'_>) -> Result<bool, RecordError> {
        self.pipelines
            .set_builds_ahead(self.settings.builds_ahead());
        self.settings.set_still(self.lists.still());
        let forecast = self.forecast_bound(input);
        let active = active_sources(input);
        let mut took = self.lists.take(input.frame);
        if took.is_err()
            && self
                .lists
                .can_retry(forecast, active, input.structure_changed)
        {
            self.reset_gpu();
            took = self.lists.take(input.frame);
        }
        let (mut list, mut arena) = took?;
        let result = self.record_into(input, &mut list, &mut arena);
        // A failed frame stores the forecast of the state it leaves, which is the state the next
        // frame forecasts from: the layout it built, and the settings it used.
        let halted_forecast = if result.is_err() {
            self.forecast_bound(input)
        } else {
            forecast
        };
        self.pipelines.note_list(input.frame, &list);
        let mut marks = StillMarks::of(input, &self.settings, &self.graph, &self.pipelines);
        marks.settled &= !self.meshes.lent();
        // A frame whose views draw their copies unordered while the order passes build never
        // accumulates: the still view holds only frames that every later one matches.
        marks.settled &= self.config.direct_draws || !self.culling.order_pending();
        self.lists.restore(
            input.frame,
            list,
            arena,
            marks,
            result,
            HaltFigures {
                bound: self.frame_bound,
                forecast: halted_forecast,
                active,
            },
        )
    }

    fn still(&self) -> crate::still::Still {
        self.lists.still()
    }

    fn occluded_entries(&self, _frame: u32) -> Option<u32> {
        if !self.graph.occlusion() {
            return None;
        }
        // While the check keeps the passes off, nothing hides.
        let counts = self.check.counts().filter(|_| self.check.on());
        Some(counts.map_or(0, |counts| counts.hidden))
    }

    fn gpu_frame_time(&mut self, frame: u32, micros: u32) {
        self.check.time(frame, micros);
    }

    fn pipeline_lost(&mut self, id: u32) {
        self.pipelines.lose(id);
    }

    fn set_occlusion_read_slot(&mut self, slot: u32) {
        self.count_reads.set_slot(slot);
    }

    fn hold_occlusion_check(&mut self, held: bool) {
        self.check.hold(held);
    }

    fn set_fixed_frames(&mut self, fixed: bool) {
        self.fixed_frames = fixed;
    }

    fn late_pipelines_pending(&self) -> bool {
        !self.config.direct_draws && self.culling.order_pending()
    }

    fn casts_tile_shadows(&self) -> bool {
        self.tiles.shape().is_some()
    }

    fn pick_covers_scene(&self) -> bool {
        let lost = |id| self.pipelines.lacks(id);
        let drawn = |id| id != 0 && !lost(id);
        // A bucket without a pipeline holds surfaces that only cast shadows, which no query meets.
        let picks = |bucket: &layout::Bucket| bucket.pipeline == 0 || drawn(bucket.pick);
        self.layout.buckets.iter().all(picks)
            && !self.pick.resolve.is_some_and(|(id, _)| lost(id))
            && self.sorted.is_empty()
    }

    fn pick_target(&self, key: u32) -> Option<(u32, u32)> {
        if key == 0 {
            return None;
        }
        let layout = &self.layout;
        if key < layout.scene_rows {
            return Some((key, u32::MAX));
        }
        let &(batch, base) = layout
            .batch_bases()
            .iter()
            .rev()
            .find(|&&(_, first)| first <= key)?;
        Some((batch, key - base))
    }

    fn meshes_moved(&mut self, _ids: &[u32], moves: &MeshMoves) {
        self.meshes.moved(moves);
        if let Some(first) = moves.morph_texels {
            self.skinning.morph_mut().deltas_moved(first);
        }
    }

    fn meshes_updated(&mut self, _id: u32, _positions: bool) {
        self.meshes.updated(self.settings.meshes().updated());
    }

    fn mesh_bytes_beside(&self) -> u64 {
        self.skinning.morph().delta_bytes()
    }

    fn set_mesh_room(&mut self, bytes: u64) {
        self.meshes.set_room(bytes);
    }

    fn mesh_gpu_bytes(&self) -> u64 {
        self.meshes.gpu_bytes() + self.skinning.morph().delta_bytes()
    }

    #[optimize(size)]
    fn reset_gpu(&mut self) {
        self.lists.reset_gpu();
        self.created = false;
        self.cluster_pipeline = Created::default();
        self.bound_environment = ids::BLANK_ENVIRONMENT;
        self.bound_probe_grid = ids::BLANK_PROBE_GRID;
        self.bound_probes = None;
        self.probes_listed = false;
        self.value_rows = 0;
        self.background.reset_gpu();
        self.particles.reset_gpu();
        self.physical_sky.reset_gpu();
        self.cloud_shadow.reset_gpu();
        self.sun_reach.reset_gpu();
        self.cloud_noise_made = false;
        self.graph.reset_gpu();
        self.settings.forget_shadow_maps();
        self.layout.forget_gpu();
        self.casters.forget_gpu();
        self.outlined.forget_gpu();
        self.outline_made = false;
        self.scattering.forget_gpu();
        self.subsurface_made = false;
        self.tone.forget_gpu();
        self.tone_made = false;
        self.moving.forget_gpu();
        self.motion_made = false;
        self.motion.forget_gpu();
        self.pick.reset_gpu();
        self.culling.forget_gpu();
        self.clusters.forget_gpu();
        self.pyramids.forget_gpu();
        self.count_reads.forget_gpu();
        self.views_made = 0;
        self.prepass_views = 0;
        self.cascades_made = 0;
        self.tiles_made = 0;
        self.views_current = Current(0);
        self.cascades_current = Current(0);
        self.tiles_current = Current(0);
        self.cascades_held = false;
        self.tiles.forget_gpu();
        self.lines.forget_gpu();
        self.lights.forget_gpu();
        self.depths.forget_gpu();
        self.light_clusters.forget_gpu();
        self.lights_made = 0;
        self.skinning.forget_gpu();
        self.transparent.forget_gpu();
        self.decals.forget_gpu();
        self.redraws.forget_gpu();
        self.decal_depth_bound = None;
        self.camera_frame = None;
        self.decal_frame_stale = true;
        self.meshes.forget();
        self.pipelines.forget();
        // The add-on's buffers went with the old device, so the next frame makes them again.
        self.feature_capacity.fill(0);
        self.feature_rows.reset_gpu();
        self.settings.materials_mut().mark_changed();
        self.settings.textures_mut().reset_gpu();
        self.settings.light_tables_mut().reset_gpu();
        self.settings.reset_land_shadow_gpu();
        self.settings.sky_maps_mut().reset_gpu();
        self.settings.probes_mut().reset_gpu();
    }

    fn list(&self, frame: u32) -> &DrawList {
        self.lists.list(frame)
    }

    fn skip(&mut self, frame: u32) -> bool {
        for layout in [
            &mut self.layout,
            &mut self.casters,
            &mut self.outlined,
            &mut self.scattering,
            &mut self.moving,
            &mut self.tone,
        ] {
            layout.forget_rows();
        }
        self.lists.skip(frame)
    }

    fn plan_epoch(&self) -> u32 {
        self.graph.plan_epoch()
    }

    fn check_graph(&mut self) -> Result<(), GraphError> {
        self.settings.prepare_effect_maps();
        self.settings.mark_shown_views();
        self.graph
            .check(self.settings.views(), self.settings.view_names())
    }

    #[optimize(size)]
    fn graph_dot(&mut self) -> String {
        self.settings.prepare_effect_maps();
        self.settings.mark_shown_views();
        self.sync_drawn_views();
        self.graph
            .sync_views(self.settings.views(), self.settings.view_names());
        self.graph.dot()
    }

    fn two_step_report(&self) -> [u32; 5] {
        self.graph.two_step_report()
    }

    fn reads_last_frame(&self) -> bool {
        // A recorded frame advances temporal anti-aliasing's jitter and history view, and its
        // passes build a frame or two after it turns on, so the setting on an HDR canvas keeps
        // every frame drawing from the first one.
        self.graph.ssr_draws()
            || self.graph.bounce_draws()
            || (self.settings.taa().is_some() && self.settings.canvas().scene_color.is_hdr())
    }

    fn graph_message(&self, error: GraphError) -> String {
        self.graph.graph().explain(error)
    }

    fn set_canvas_output(&mut self, scene_color: SceneColor, antialias: Antialias) {
        let canvas = self.settings.switch_canvas(scene_color, antialias);
        self.graph.set_canvas(canvas);
    }

    fn allow_motion(&mut self, one_sample: bool, multisampled: bool) {
        self.graph.allow_motion(one_sample, multisampled);
    }
}

/// The mask of the camera's own view: the one place in the view list that the camera's layout
/// draws for a page's camera.
const fn camera_view_mask() -> u64 {
    1 << ViewId::CAMERA.index()
}

/// The add-on's count words of the feature-instance draws, copied into the indirect draws of
/// `views`, as a mask of their places in the view list. A feature's compute pass writes each word
/// before the pass that draws it, so the frame copies the word again once every compute step has
/// ended and before the first render step. The camera's own view and every shadow view take it, so
/// an instance that the GPU counts draws and casts its shadow by that same count. With `two_sets`,
/// the views cull in two phases, and the depth prepass and the opaque pass draw the second set of
/// their draws, which takes it too.
fn copy_feature_counts(
    list: &mut DrawList,
    layout: &Layout,
    features: &crate::feature_instances::FeatureInstanceTable,
    radii: &[f32],
    views: u64,
    two_sets: bool,
) -> Result<(), RecordError> {
    if features.is_empty() || views == 0 {
        return Ok(());
    }
    for bucket in layout.feature_buckets() {
        // A hidden object's entry keeps the reset's 0, so its draw draws nothing, and a draw whose
        // feature is not ready copies nothing either.
        if layout::feature_hidden(radii, bucket) || !features.is_ready(bucket.feature) {
            continue;
        }
        let count = ids::feature_count(bucket.feature);
        let mut places = views;
        while places != 0 {
            let place = places.trailing_zeros() as usize;
            places &= places - 1;
            let indirect = ids::indirect(ViewId::from_index(place));
            let first = u32::from(two_sets) * layout.draws.len() as u32 + bucket.first_draw;
            for index in first..first + bucket.draws {
                list.push(
                    Op::CopyBufferToBuffer,
                    &[count, 0, indirect, index * INDIRECT_BYTES + 4, 4],
                )?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::ids;
    use crate::readback::RING as READ_RING;
    use crate::sky_maps::LIGHT_RING;
    use crate::view::{MAX_VIEW_IDS, ViewId};

    /// An id that two objects of one kind share gives a pass the wrong one, so every range of ids
    /// is in a table and lies apart from the others of its kind.
    #[test]
    fn the_ids_of_each_kind_are_distinct() {
        for (kind, runs) in [
            ("buffers", ids::BUFFERS),
            ("textures", ids::TEXTURES),
            ("samplers", ids::SAMPLER_IDS),
            ("compute pipelines", ids::COMPUTE_PIPELINE_IDS),
            ("bind groups", ids::BIND_GROUPS),
            ("bundles", ids::BUNDLES),
        ] {
            crate::id_table::assert_apart(kind, runs);
        }
        crate::id_table::assert_all_in_tables(include_str!("mod.rs"));
    }

    /// On the 8-bit path with the vignette on, the scene shaders shade the background color, so
    /// that color takes the exposure and the scene color's limit, as the clear does.
    #[test]
    fn the_shaded_background_color_takes_the_scene_colors_limit() {
        use crate::frame::CanvasOutput;
        use crate::grading::Vignette;
        use crate::output::{Output, SceneColor, ToneMapping};
        let mut settings = super::scene_settings(&super::RendererConfig {
            max_materials: 4,
            canvas: CanvasOutput {
                scene_color: SceneColor::EIGHT_BIT,
                ..CanvasOutput::default()
            },
            ..super::RendererConfig::default()
        });
        settings.set_vignette(Some(Vignette {
            intensity: 0.5,
            size: 1.0,
            falloff: 2.0,
            roundness: 0.0,
        }));
        settings.set_output(Output {
            tone_mapping: ToneMapping::Aces,
            exposure: 4.0,
        });
        settings.set_background([1.6, 65_504.0, 0.25]);
        assert_eq!(
            settings.shaded_background_color(),
            Some([6.4, 65_472.0, 1.0])
        );
    }

    #[test]
    fn the_material_table_holds_as_many_materials_on_every_webgpu_device() {
        // The rows sit in a storage buffer and the custom values in a texture, and both fit
        // WebGPU's default limits and those of its compatibility mode, so no device lowers the
        // table's capacity.
        use null3d_gpu::caps::{BUDGET, Limit};
        let materials = super::RendererConfig::default().max_materials;
        assert_eq!(materials, super::sizes::MAX_MATERIALS);
        let row_bytes = super::MATERIAL_FLOATS as u32 * 4;
        assert!(materials * row_bytes <= super::sizes::PORTABLE_STORAGE_BINDING_BYTES);
        let texture = BUDGET[Limit::TextureDimension2D as usize];
        assert!(materials.max(super::dfg::SIZE) <= texture);
        assert!(super::MATERIAL_TEXELS + super::dfg::SIZE <= texture);
    }

    #[test]
    fn the_buffers_that_reads_land_in_keep_ids_of_their_own() {
        // A read maps the buffer at its id with the region's bytes, so a view's shorter buffer at
        // that id refuses the map. A frame with many passes makes many views, so the two ranges
        // must not meet at any view.
        let mut reads = Vec::new();
        for ring in 0..READ_RING as u32 {
            reads.push(ids::PASS_READ_BUFFERS + ring);
            reads.push(ids::PICK_BUFFERS + ring);
        }
        for ring in 0..LIGHT_RING as u32 {
            reads.push(ids::SKY_LIGHT_BUFFERS + ring);
        }
        for ring in 0..super::occlusion_check::READ_RING as u32 {
            reads.push(ids::OCCLUSION_READ_BUFFERS + ring);
        }
        for index in 0..MAX_VIEW_IDS {
            let view = ViewId::from_index(index);
            for id in [
                ids::frame(view),
                ids::cull_params(view),
                ids::visible(view),
                ids::indirect(view),
            ] {
                assert!(
                    !reads.contains(&id),
                    "view {index} takes the buffer id {id}, which a read maps"
                );
            }
        }
    }

    #[test]
    fn the_pick_group_keeps_an_id_of_its_own() {
        // The pick's resolve binds its group at group 0, and each cull pass binds a group of its
        // own layout there. Two groups that share an id hand one pass the other's group.
        for index in 0..MAX_VIEW_IDS {
            let view = ViewId::from_index(index);
            for (name, id) in [
                ("frame", ids::frame_group(view)),
                ("cull", ids::cull_group(view)),
                ("index", ids::index_group(view)),
            ] {
                assert_ne!(
                    ids::PICK_GROUP,
                    id,
                    "the pick's group takes the id of view {index}'s {name} group"
                );
            }
        }
    }

    #[test]
    fn the_cluster_groups_keep_ids_of_their_own() {
        // The light clustering pass binds its group at group 0, and a parallax build binds a frame
        // group there. Two groups that share an id hand one pass the other's group.
        for index in 0..MAX_VIEW_IDS {
            for other in 0..MAX_VIEW_IDS {
                assert_ne!(
                    ids::cluster_group(ViewId::from_index(index)),
                    ids::frame_parallax_group(ViewId::from_index(other)),
                    "view {index}'s cluster group takes view {other}'s parallax group"
                );
            }
        }
    }
}
