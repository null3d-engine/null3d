//! The WebGL2 frame builder. WebGL2 has no compute shaders, so the job workers cull every object
//! and instance on the CPU, view by view. Each view's frame lists its visible objects, bucket by
//! bucket, in an index list, and the view's opaque pass draws each bucket's slice of the list with
//! instanced draws: many draws in one call where the device has `WEBGL_multi_draw`, one call per
//! draw elsewhere.
//!
//! # Sources and data textures
//!
//! Every scene slot and every row of every instance batch is a source, and each source's world
//! matrix is three texels of a float data texture. The resident texture holds the scene's slots
//! and the rows of static batches, and each frame writes only the rows that changed. The streamed
//! texture holds the rows of dynamic batches, which change every frame, so each frame writes them
//! whole into the next of three textures, never into one the GPU may still read for an earlier
//! frame. Every view reads these textures, and has its own ring of three index list textures.
//!
//! # Buckets and passes
//!
//! A bucket is one pipeline, mesh, material and data texture, and culling lists its visible
//! sources in its slice of the index list. A pipeline is one shading and one vertex format. A
//! bucket has one draw per part of its mesh, and every draw of a bucket draws the bucket's slice.
//! Buckets change only with the scene's structure, as on WebGPU. Showing or hiding an object, or
//! changing a batch's active count, needs no rebuild: culling skips hidden objects and stops at
//! each batch's active count.
//!
//! Each part has a module: `layout` keeps the sources, buckets and clusters, `data` the data
//! textures and their rings, `cull` culls each view on the job workers, and `opaque` records the
//! opaque passes. The debug lines pass, which both builders share, is [`crate::debug_lines`], and
//! the background that the camera's opaque pass draws after its buckets, or before them while a
//! bucket writes no depth, is [`crate::background`]. The render graph ([`crate::frame_graph`])
//! orders the passes and begins their render passes.
//!
//! # Cells
//!
//! World matrices are relative to their grid cells' centers (see [`null3d_core::cells`]). Each
//! index list entry holds its row, or its cluster, with the row's cell index above it. Each frame
//! uploads, for each view, the offset from the view's camera to each cell in use beside the view's
//! frame constants, and the vertex shader adds an instance's offset to its matrix, so it draws
//! positions relative to the camera. When only the cameras move, static matrices stay in the
//! resident texture, and each view uploads its constants, its offsets and, when it changed, its
//! index list.
//!
//! # Shadows
//!
//! While the main directional light casts shadows, each cascade of its shadows (see
//! [`crate::shadows`]) is a view too. The job workers cull a second layout for the cascades, of
//! the scene objects that cast shadows, grouped by mesh, into an index list per cascade. Each
//! cascade's shadow pass draws their depth with depth-only programs into its layer of the shadow
//! map, a depth texture array that the receivers sample with a comparison sampler. The scene's
//! objects that receive shadows draw with programs that read the map. Turning shadows on or off
//! rebuilds both layouts. Every camera view's frame group binds the shadow map, which is one texel
//! of one layer while no light casts shadows.
//!
//! Point and spot lights cast shadows into the tiles of the shadow atlas (see
//! [`crate::shadow_tiles`]). Each tile is a view too, which the job workers cull against the
//! casters' layout into an index list of its own, but only in the frames in which the tile must
//! draw again. Every camera view's frame groups bind the atlas and the shadow settings block,
//! which holds each tile's matrix, its texel size and its light's biases.
//!
//! # Outlines
//!
//! While the sketch turns outlines on, a third layout holds the scene objects that it outlines,
//! grouped by mesh (see [`crate::outline`]). The job workers cull it for the outline view with the
//! camera's frustum and layers, into an index list of its own, and the mask pass draws each of its
//! buckets twice into the outline mask. Outlining an object, or turning outlines on or off,
//! rebuilds the layouts, as casting shadows does.
//!
//! # Subsurface blur
//!
//! While the quality setting gives the subsurface blur taps and some material has a scatter radius,
//! a fourth layout holds the scene objects with such a material, with the skin pass's programs (see
//! [`crate::subsurface`]). The job workers cull it for the subsurface view with the camera's
//! frustum and layers, into an index list of its own, and the skin pass draws it with the camera's
//! lights and shadows: the view's frame groups bind the camera view's light textures. Turning the
//! blur's taps on or off, or creating the first such material, rebuilds the layouts.
//!
//! # Depth prepass
//!
//! With the depth prepass, each camera view first draws its opaque draws' depth, from the same
//! index list and draw records, with each draw's own vertex shader and a fragment shader that
//! writes nothing ([`Prepass::OwnVertexShader`], [`opaque`]). The opaque pass then shades only
//! where its depth equals the prepass's. A mirror view draws its opaque draws once, without it.
//!
//! # Memory
//!
//! Frames record without the general-purpose allocator. Each frame parity keeps its own culling
//! output, because the render worker replays a frame's list while the next frame culls, and the
//! list uploads the index list straight from that output. Only the first frames after the scene
//! grows, or gains a view, allocate.

mod cull;
mod data;
mod layout;
mod lights;
mod motion;
mod opaque;
mod overlays;
mod skin;
mod transparent;

use std::collections::TryReserveError;

use null3d_core::alloc::keep_blocks;
use null3d_core::cells::CELL_SHIFT;
use null3d_core::culling::{BucketedCull, CullSpace, NO_BUCKET};
use null3d_core::handle::Handle;
use null3d_core::instances::InstanceBatch;
use null3d_core::snapshot::SCENE_TARGET;
use null3d_gpu::caps::{BUDGET, Limit};
use null3d_gpu::drawlist::{
    DrawList, MAX_WORDS, Op, buffer_usage, format, layout as bind_layout, permutation,
    resource_kind, sizes, texture_usage, view,
};

use crate::ao::{self};
use crate::background::{BackgroundPass, Place};
use crate::cells::CellCulling;
use crate::cloud_noise;
use crate::cloud_shadow::CloudShadowPass;
use crate::debug_lines::LinesPass;
use crate::dfg;
use crate::environment;
use crate::frame::{
    AddedRows, CanvasOutput, FrameBuilder, FrameInput, HIDDEN, HaltFigures, KeyCounts,
    LayoutWanted, MaterialStorage, MeshBuffers, OverlayUploads, ParityLists, RecordError,
    SceneSettings, StillMarks, UploadArena, bind_frame_group, drawn_rows, joined_rows,
    out_of_memory, settled, unbound_buffer_bytes,
};
use crate::frame_graph::{DrawnViews, FrameGraph, PrepassColor, Role, ShadowPasses, TilePasses};
use crate::graph::{GraphError, RenderGraph, RenderScale};
use crate::light_grid::{LightGrid, LightGrids, LightLimits};
use crate::materials::{MATERIAL_FLOATS, MATERIAL_TEXELS};
use crate::meshes::{MeshMoves, MeshSlot, MeshStorage, Packing};
use crate::occlusion::Occluders;
use crate::output::{Antialias, SceneColor};
use crate::particles::{LitInputs, ParticlePass, ParticleViews};
use crate::physical_sky::{self, PhysicalSkyPass};
use crate::pick::PickState;
use crate::pipelines::{PassTargets, PipelineCache, Prepass};
use crate::probe_grid;
use crate::probes::{self, ProbeTextures};
use crate::screen::ScreenInput;
use crate::shadow_tiles::{self, MAX_TILES, ShadowTiles};
use crate::shadows::{self, CascadeDepth, CasterPasses, MAX_CASCADES, ShadowFrame, ShadowUniform};
use crate::shared_ids::SHARED;
use crate::sorted::{SkinnedPipeline, SortedLayout, SortedRows};
use crate::textures::{TextureIds, TextureStore};
use crate::transmission::{self};
use crate::triangle_pass::draw_triangle;
use crate::view::{MAX_VIEWS, ViewFrame, ViewId};
use cull::Culling;
use data::{Remade, RingSlot, SharedTextures, matrices_of, write_matrices, write_row_values};
use layout::{BatchSlot, ClusterBucket, Clusters, DeviceDraws, Drawn, Layout, RESIDENT, STREAMED};
use lights::LightTextures;
use opaque::{LitTextures, OFFSETS_BYTES, Opaque, PatchView, Shading, ViewUpload};
use overlays::{OverlayPass, RowTextures};
use skin::Skins;
use transparent::Transparent;

/// Ids of the builder's own objects that the crate's tests look for in its draw lists.
#[doc(hidden)]
pub mod test_ids {
    pub use super::ids::{CLUSTERS, RESIDENT, STREAMED};

    use super::ids;
    use crate::view::ViewId;

    /// The camera view's ring of index lists, its frame uniform ring and its draw records.
    pub const VISIBLE: u32 = ids::visible(ViewId::CAMERA);
    pub const FRAME: u32 = ids::frame(ViewId::CAMERA);
    pub const DRAWS: u32 = ids::draws(ViewId::CAMERA);
    /// The first of the camera view's groups of instances.
    pub const INSTANCES_GROUP: u32 = ids::instances_group(ViewId::CAMERA);
}

/// The builder's GPU objects. It owns every id it uses; each view has a range of its own, the
/// shadow cascades' views after the camera views.
mod ids {
    use super::data::{GROUPS_PER_VIEW, RING};
    use crate::id_table::id_table;
    use crate::shared_ids::SharedIds;
    use crate::view::{MAX_VIEW_IDS, MAX_VIEWS, ViewId};

    id_table! { BUFFERS:
        /// The ids of the passes that both builders make ([`crate::shared_ids::SHARED`]).
        SHARED_BUFFERS, SharedIds::COUNTS.buffers;
        /// Each view's buffers: its ring of frame uniforms, then its draw records, from
        /// `VIEW_BUFFERS + 2 * view`.
        VIEW_BUFFERS, 2 * MAX_VIEW_IDS as u32;
        /// Mesh page `p` keeps its vertices in buffer `PAGES + 2p` and its indices in the next one.
        /// The pages come last of the numbered buffers, since their count grows with the scene.
        pub PAGES, crate::id_table::FALLBACK_IDS - PAGES;
        /// The index buffer of mesh `mesh`'s tree of cluster patches, which a view draws its chosen
        /// patches from. It sits above every other id, so its range warns nothing else.
        pub PATCH_INDEX = 1 << 22, 1 << 21;
        /// The vertex buffer of mesh `mesh`'s tree of cluster patches where the mesh's parts lie in
        /// several pages: a copy of its parts' vertices, one part after another. Its range follows
        /// the index buffers', which hold the mesh ids below it.
        pub PATCH_VERTICES, 1 << 21;
    }

    pub const fn frame(view: ViewId) -> u32 {
        VIEW_BUFFERS + 2 * view.index() as u32
    }

    pub const fn draws(view: ViewId) -> u32 {
        frame(view) + 1
    }

    pub const fn patch_index(mesh: u32) -> u32 {
        PATCH_INDEX + mesh
    }

    pub const fn patch_vertices(mesh: u32) -> u32 {
        PATCH_VERTICES + mesh
    }

    id_table! { TEXTURES:
        /// The ids of the passes that both builders make ([`crate::shared_ids::SHARED`]).
        SHARED_TEXTURES, SharedIds::COUNTS.textures;
        pub RESIDENT, 1;
        /// The ring of streamed textures, one per ring slot.
        pub STREAMED, RING;
        /// The rows of static batches in cluster order.
        pub CLUSTERS, 1;
        /// Each view's ring of index list textures, one per ring slot, from
        /// `VIEW_TEXTURES + RING * view`.
        VIEW_TEXTURES, RING * MAX_VIEW_IDS as u32;
        /// The material table: one row of texels per material, then one per material's custom
        /// values, with three.js's table of the split-sum terms of specular light in the columns
        /// after the rows' texels.
        pub MATERIALS, 1;
        /// Each camera view's ring of light data textures, one per ring slot, from `LIGHT_DATA +
        /// RING * view`: the records of the lights that the view's light grid lists, and the grid's
        /// words.
        LIGHT_DATA, RING * MAX_VIEWS as u32;
        /// The first joint of the instance that skins each source row, then the first texel of the
        /// morph weights of each source row.
        pub FIRST_JOINTS, 1;
        /// The row values of instance batches at the resident texture's rows, two texels per row.
        pub RESIDENT_VALUES, 1;
        /// The ring of row values at the streamed textures' rows, one per ring slot.
        pub STREAMED_VALUES, RING;
        /// The two copies of the last frame's resident texture, and of its joint texture with its
        /// morph weights after it, one for each frame parity.
        LAST_RESIDENT, 2;
        LAST_SKINS, 2;
        /// The texel that the motion view's frame groups bind in place of the last frame's resident
        /// rows, joints and morph weights before the scene has them.
        pub BLANK_LAST, 1;
        /// The texture arrays of materials' maps, two ids for each. They come after every other id
        /// of the textures' table but the fallback's, since their count grows with the scene.
        pub TEXTURE_ARRAYS, 2 * crate::textures::MAX_ARRAYS;
    }

    pub const fn visible(view: ViewId) -> u32 {
        VIEW_TEXTURES + RING * view.index() as u32
    }

    pub const fn light_data(view: ViewId) -> u32 {
        LIGHT_DATA + RING * view.index() as u32
    }

    pub const fn last_resident(copy: usize) -> u32 {
        LAST_RESIDENT + copy as u32
    }

    pub const fn last_skins(copy: usize) -> u32 {
        LAST_SKINS + copy as u32
    }

    id_table! { SAMPLER_IDS:
        /// The ids of the passes that both builders make ([`crate::shared_ids::SHARED`]).
        SHARED_SAMPLERS, SharedIds::COUNTS.samplers;
        /// The samplers of materials' maps.
        pub SAMPLERS, crate::id_table::FALLBACK_IDS - SAMPLERS;
    }

    id_table! { BIND_GROUPS:
        /// The ids of the passes that both builders make ([`crate::shared_ids::SHARED`]).
        SHARED_GROUPS, SharedIds::COUNTS.groups;
        /// Each view's bind groups: a frame group per slot of the light textures' ring, the draw
        /// record group, then the groups of its instance textures, one per pair of ring slots.
        VIEW_GROUPS, GROUPS_PER_VIEW * MAX_VIEW_IDS as u32;
        /// The motion pass's frame group for each frame parity and each slot of the streamed ring,
        /// whose slot before it holds the last frame's dynamic rows.
        MOTION_FRAME_GROUPS, 2 * RING;
        /// Each scene view's frame groups for the opaque pass while materials cast tinted shadows:
        /// one per slot of the light textures' ring, binding the shadow tint map in place of the
        /// copy of the opaque color.
        pub TINT_FRAME_GROUPS, RING * MAX_VIEW_IDS as u32;
        /// The bind groups of materials' maps. They come last, since their count grows with the
        /// scene.
        pub TEXTURE_GROUPS, crate::id_table::FALLBACK_IDS - TEXTURE_GROUPS;
    }

    /// The frame group of the light textures' first ring slot: slot `s` has the group `s` after
    /// it.
    pub const fn frame_group(view: ViewId) -> u32 {
        VIEW_GROUPS + GROUPS_PER_VIEW * view.index() as u32
    }

    pub const fn draws_group(view: ViewId) -> u32 {
        frame_group(view) + RING
    }

    /// The textures of each pair of ring slots: the streamed texture's and the view's index
    /// list's, at `instances_group(view) + streamed * RING + listed`.
    pub const fn instances_group(view: ViewId) -> u32 {
        draws_group(view) + 1
    }

    pub const fn motion_frame_group(parity: usize, streamed: u32) -> u32 {
        MOTION_FRAME_GROUPS + parity as u32 * RING + streamed
    }

    /// The frame group of scene view `view`'s ring slot while materials cast tinted shadows.
    pub const fn tint_frame_group(view: ViewId) -> u32 {
        TINT_FRAME_GROUPS + view.index() as u32 * RING
    }
}

/// The group index of the decal pass's scene depth in the decal templates on WebGL2: after the
/// maps' group.
const DECAL_DEPTH_INDEX: u32 = 4;

/// Sizes the builder allocates once, what the device offers, and how frames reach the canvas.
#[derive(Clone, Copy, Debug)]
pub struct CpuCulledConfig {
    /// The scene color's target, the anti-aliasing mode and the canvas's transparency.
    pub canvas: CanvasOutput,
    /// Materials the table holds, at most [`sizes::MAX_MATERIALS`].
    pub max_materials: u32,
    /// Words of room in each frame's draw list at the start. A list grows when a frame needs more.
    pub draw_list_words: usize,
    /// The most words that a frame's draw list grows to. A frame that needs more fails.
    pub draw_list_limit: usize,
    /// The device's largest texture width and height; WebGL2 allows at least 2,048.
    pub max_texture_size: u32,
    /// True when the device has `WEBGL_multi_draw`.
    pub multi_draw: bool,
    /// True when flat values come from a primitive's first vertex (`WEBGL_provoking_vertex`).
    /// Under GLSL's last-vertex rule, ANGLE on Metal copies the whole bound index buffer before
    /// each draw, so a mesh of several parts draws its tree of cluster patches only with this.
    pub first_provoking_vertex: bool,
    /// True when the device takes compressed texels into a texture array only in whole layers of a
    /// level (`Capabilities::WHOLE_COMPRESSED_LAYERS`).
    pub whole_compressed_layers: bool,
    /// True to skip every still object of a grid cell out of view before testing objects; false
    /// to test every object, as a benchmark of cell culling compares.
    pub cell_culling: bool,
    /// The most point and spot lights that the camera's light grid lists.
    pub light_limits: LightLimits,
    /// True to draw each camera view's opaque objects' depth in a depth prepass, before the opaque
    /// pass shades them.
    pub depth_prepass: bool,
    /// True to draw the depth prepass in the mirror views too, for a benchmark that measures it.
    pub mirror_prepass: bool,
    /// How a depth prepass that a screen step splits from the opaque pass starts the stand-in
    /// color that it never draws.
    pub prepass_color: PrepassColor,
    /// How the shadow cascades store depth.
    pub cascade_depth: CascadeDepth,
    /// True when the device draws into one-sample targets of 16-bit floats, which the camera's
    /// weighted layer needs (`Capabilities::FLOAT16_TARGETS`).
    pub float16_targets: bool,
}

impl Default for CpuCulledConfig {
    fn default() -> Self {
        Self {
            canvas: CanvasOutput::default(),
            max_materials: sizes::MAX_MATERIALS,
            draw_list_words: 64 * 1024,
            draw_list_limit: MAX_WORDS,
            max_texture_size: 2048,
            multi_draw: false,
            first_provoking_vertex: false,
            whole_compressed_layers: false,
            cell_culling: true,
            light_limits: LightLimits::default(),
            depth_prepass: false,
            mirror_prepass: false,
            prepass_color: PrepassColor::default(),
            cascade_depth: CascadeDepth::default(),
            float16_targets: true,
        }
    }
}

/// The most sources the builder can draw on a device whose textures reach `max_texture_size`:
/// each texture group, and the index list, must fit one texture, and an index list entry holds a
/// source below its cell index, in [`MAX_SOURCE_BITS`] bits.
pub const fn max_sources(max_texture_size: u32) -> u32 {
    let by_texture = sizes::MATRICES_PER_TEXTURE_ROW.saturating_mul(max_texture_size);
    if by_texture < 1 << MAX_SOURCE_BITS {
        by_texture
    } else {
        1 << MAX_SOURCE_BITS
    }
}

/// Bits of a source in an index list entry: those below the cell index.
pub const MAX_SOURCE_BITS: u32 = CELL_SHIFT;

/// The kinds of view, each with culling of its own.
const VIEW_KINDS: usize = 6;

/// The most words that some rows list in one view of the scene's layout, and in one view of any
/// other layout.
#[derive(Clone, Copy, Debug, Default)]
struct ListWords {
    scene: u32,
    others: u32,
}

impl ListWords {
    /// The words of both sets of rows.
    fn and(&self, more: &ListWords) -> ListWords {
        ListWords {
            scene: self.scene.saturating_add(more.scene),
            others: self.others.saturating_add(more.others),
        }
    }
}

/// Records one draw list per frame for the WebGL2 path.
pub struct CpuCulledRenderer {
    config: CpuCulledConfig,
    settings: SceneSettings,
    lists: ParityLists,
    /// The upload bound that the frame just recorded used, for a later frame's retry.
    frame_bound: usize,
    graph: FrameGraph,
    /// The scene's layout, which the camera views draw.
    layout: Layout,
    /// The shadow casters' layout, which the shadow cascades and tiles draw.
    casters: Layout,
    /// The outlined objects' layout, which the outline view draws.
    outlined: Layout,
    /// The layouts' scratch for rebuilds, which they share.
    key_counts: KeyCounts,
    /// The shadow passes of the frame that the layouts were built for.
    layouts_shadowed: CasterPasses,
    /// True when the frame keeps the shadow tint map and records its passes.
    shadow_tint_on: bool,
    /// True when the layouts were built while outlines are on.
    layouts_outlined: bool,
    /// The layout of the objects whose material has a scatter radius, which the subsurface view
    /// draws.
    scattering: Layout,
    /// True when the layouts were built while the subsurface blur has taps.
    layouts_scattered: bool,
    /// True when the scene's layout was built with the motion pipelines, while a pass reads the
    /// motion.
    layouts_moving: bool,
    /// The motion pass's last frame's data.
    motion: motion::Motion,
    /// Whether each bucket of the scene's layout holds something that moved in the frame.
    motion_moving: Vec<bool>,
    /// True when the scene's layout was built while a pick waits, so its draws hold the pick
    /// pipelines.
    layouts_picked: bool,
    /// True when the check of what pieces cull changed a mesh's mode in the frame before, which
    /// rebuilds the layouts.
    pieces_switched: bool,
    clusters: Clusters,
    /// Each mesh's tree of cluster patches, as its GPU buffers, by the mesh's id minus one.
    patch_buffers: Vec<PatchBuffers>,
    /// Grid-cell culling: the still scene objects in cell order, and each cell's box.
    cells: CellCulling,
    /// The working space that every view's culling uses in turn.
    cull_space: CullSpace,
    /// The words that the rows which joined since the layouts were built will list in a view, by
    /// the batch that holds the rows.
    words_ahead: Vec<(Handle, ListWords)>,
    culling: Culling,
    /// The camera's blockers for software occlusion culling.
    occluders: Occluders,
    opaque: Opaque,
    /// The shadow cascades' culling output and draws.
    cascade_culling: Culling,
    cascade_draws: Opaque,
    /// The main directional light's shadows in the frame that culled last, or `None` without them.
    shadow: Option<ShadowFrame>,
    /// The tiles of the point and spot lights' shadow atlas, as the frame that culled last planned
    /// them, and the culling output and draws of the tiles that draw.
    tiles: ShadowTiles,
    tile_culling: Culling,
    tile_draws: Opaque,
    /// The outline view's culling output and draws.
    outline_culling: Culling,
    outline_draws: Opaque,
    /// The subsurface view's culling output and draws.
    skin_culling: Culling,
    skin_draws: Opaque,
    /// The tone view's layout, culling output and draws.
    tone: Layout,
    tone_culling: Culling,
    tone_draws: Opaque,
    /// True when the layouts were built while some material keeps its display color.
    layouts_toned: bool,
    /// True when the cascades' uniform block holds cascades, which receivers then read.
    cascades_held: bool,
    lines: LinesPass,
    /// The sources of the transparent pass, and each view's draws of it.
    sorted: SortedLayout,
    transparent: Transparent,
    /// The decals, and the camera view's draws of them in the decal pass.
    decal_layout: SortedLayout,
    decals: Transparent,
    /// The opaque pairs, and the camera view's draws of them on the layers that decals skip,
    /// which draw again after the decals.
    redraw_layout: SortedLayout,
    redraws: Transparent,
    /// The overlays, which draw over the finished picture.
    overlay: OverlayPass,
    /// True when the redraw's layout holds the opaque pairs: some object is a decal, and decals
    /// skip some layers.
    redraws_built: bool,
    /// Where the decal pass's records, then its redraw's, start in the transparent part of a ring
    /// slot of draw records: after the transparent pass's.
    decal_records_at: u32,
    redraw_records_at: u32,
    /// The depth texture that the decal pass's group binds, or `None` before the group exists.
    decal_depth_bound: Option<u32>,
    background: BackgroundPass,
    /// The particle systems' GPU objects and draws.
    particles: ParticlePass,
    /// The physical sky's tables.
    physical_sky: PhysicalSkyPass,
    cloud_shadow: CloudShadowPass,
    /// True once the volumetric cloud tier's noise field is on the GPU.
    cloud_noise_made: bool,
    /// The vertex pages' vertex and index buffers.
    meshes: MeshBuffers,
    pipelines: PipelineCache,
    textures: SharedTextures,
    /// The slot of the streamed textures, which every view reads.
    streamed_slot: RingSlot,
    /// The point and spot lights of each camera view, and the textures that hold them.
    lights: LightGrids,
    light_textures: LightTextures,
    /// The skinned scene objects, and the textures that their vertex shaders read.
    skins: Skins,
    created: bool,
    /// True from the creation of three.js's table of specular terms until a frame uploads it.
    dfg_pending: bool,
    /// The cube texture that the camera views' frame groups bind: the environment's, or the
    /// blank one.
    /// The moment store that the camera's moment frame group was made for, or 0 before it was
    /// made.
    moment_frame: u32,
    bound_environment: u32,
    /// The 3D texture that the frame groups bind: the grid's, or the blank one.
    bound_probe_grid: u32,
    /// The reflection probes' array that the camera views' frame groups bind, with its
    /// generation, or `None` for the blank one.
    bound_probes: Option<(u32, u32)>,
    /// True when the last frame wrote a view's list of probes, so the next writes the lists
    /// again even when the scene has no probe left.
    probes_listed: bool,
    /// GPU picking's GPU objects, while a page picks.
    pick: PickState,
}

impl CpuCulledRenderer {
    #[optimize(size)]
    pub fn new(mut config: CpuCulledConfig) -> Self {
        assert!(
            config.max_materials <= sizes::MAX_MATERIALS,
            "the material texture holds {} materials",
            sizes::MAX_MATERIALS
        );
        // The material texture's rows also hold the table of specular terms beside them.
        config.max_materials = config.max_materials.max(dfg::SIZE.div_ceil(2));
        let mut textures = TextureStore::new(
            TextureIds {
                first_texture: ids::TEXTURE_ARRAYS,
                first_sampler: ids::SAMPLERS,
                first_group: ids::TEXTURE_GROUPS,
            },
            config
                .max_texture_size
                .min(BUDGET[Limit::TextureDimension2D as usize]),
        );
        textures.set_whole_compressed_layers(config.whole_compressed_layers);
        let mut settings = SceneSettings::new(
            MeshStorage::new(Packing::Pages),
            config.max_materials,
            textures,
            config.canvas,
            config.cascade_depth,
        );
        settings.set_depth_prepass(config.depth_prepass);
        settings.set_mirror_prepass(config.mirror_prepass);
        settings.share_map_units(sizes::SHARED_MAP_UNITS as usize);
        settings.place_sky_light_buffers(SHARED.sky_light_reads);
        Self {
            config,
            settings,
            lists: ParityLists::new(config.draw_list_words, config.draw_list_limit),
            frame_bound: 0,
            // WebGL2 has no transient attachments: the backend discards what a pass does not store
            // with `invalidateFramebuffer` instead.
            graph: {
                let mut graph = FrameGraph::new(false, config.canvas, false, SHARED.graph);
                graph.bind_shadow_map(config.cascade_depth);
                graph.set_float16_targets(config.float16_targets);
                graph.set_depth_prepass(config.depth_prepass);
                graph.set_prepass_color(config.prepass_color);
                graph
            },
            layout: Layout::new(Drawn::Scene),
            casters: Layout::new(Drawn::Casters),
            outlined: Layout::new(Drawn::Outlined),
            key_counts: KeyCounts::new(),
            layouts_shadowed: CasterPasses::default(),
            shadow_tint_on: false,
            layouts_outlined: false,
            scattering: Layout::new(Drawn::Subsurface),
            layouts_scattered: false,
            layouts_moving: false,
            motion: motion::Motion::default(),
            motion_moving: Vec::new(),
            layouts_picked: false,
            pieces_switched: false,
            clusters: Clusters::default(),
            patch_buffers: Vec::new(),
            cells: CellCulling::new(config.cell_culling, true),
            cull_space: CullSpace::default(),
            words_ahead: Vec::new(),
            culling: Culling::new(ViewId::CAMERA),
            occluders: Occluders::default(),
            opaque: Opaque::new(ViewId::CAMERA, config.multi_draw),
            cascade_culling: Culling::new(ViewId::cascade(0)),
            cascade_draws: Opaque::new(ViewId::cascade(0), config.multi_draw),
            shadow: None,
            tiles: ShadowTiles::new(),
            tile_culling: Culling::new(ViewId::tile(0)),
            tile_draws: Opaque::new(ViewId::tile(0), config.multi_draw),
            outline_culling: Culling::new(ViewId::OUTLINE),
            outline_draws: Opaque::new(ViewId::OUTLINE, config.multi_draw),
            skin_culling: Culling::new(ViewId::SUBSURFACE),
            skin_draws: Opaque::new(ViewId::SUBSURFACE, config.multi_draw),
            tone: Layout::new(Drawn::Tone),
            tone_culling: Culling::new(ViewId::TONE),
            tone_draws: Opaque::new(ViewId::TONE, config.multi_draw),
            layouts_toned: false,
            cascades_held: false,
            lines: LinesPass::new(SHARED.lines),
            sorted: SortedLayout::default(),
            transparent: Transparent::new(config.multi_draw),
            decal_layout: SortedLayout::decals(),
            decals: Transparent::new(config.multi_draw),
            redraw_layout: SortedLayout::redraws(),
            redraws: Transparent::new(config.multi_draw),
            overlay: OverlayPass::new(config.multi_draw),
            redraws_built: false,
            decal_records_at: 0,
            redraw_records_at: 0,
            decal_depth_bound: None,
            background: BackgroundPass::new(SHARED.background),
            particles: ParticlePass::new(SHARED.particles),
            physical_sky: PhysicalSkyPass::new(SHARED.physical_sky),
            cloud_shadow: CloudShadowPass::new(SHARED.cloud_shadow, true),
            cloud_noise_made: false,
            meshes: MeshBuffers::new(ids::PAGES),
            pipelines: PipelineCache::default(),
            textures: SharedTextures::default(),
            streamed_slot: RingSlot::default(),
            lights: LightGrids::new(config.light_limits, false),
            light_textures: LightTextures::default(),
            skins: Skins::default(),
            created: false,
            dfg_pending: false,
            moment_frame: 0,
            bound_environment: SHARED.blank_environment,
            bound_probe_grid: SHARED.blank_probe_grid,
            bound_probes: None,
            probes_listed: false,
            pick: PickState::default(),
        }
    }

    /// The render graph of the builder's passes.
    pub fn render_graph(&self) -> &RenderGraph {
        self.graph.graph()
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

    /// The tiles of the point and spot lights' shadow atlas, as the frame that culled last planned
    /// them.
    pub fn shadow_tiles(&self) -> &ShadowTiles {
        &self.tiles
    }

    /// The culling output of a frame's parity for a view or a shadow cascade: its visible sources,
    /// bucket by bucket.
    pub fn culled(&self, frame: u32, view: ViewId) -> &BucketedCull {
        self.culling_of(view).culled(frame, view)
    }

    /// A view's or a shadow cascade's values in the frame that culled last, or `None` when the
    /// view had no camera, or the frame drew no such cascade.
    pub fn view_frame(&self, view: ViewId) -> Option<&ViewFrame> {
        self.culling_of(view).frame(view)
    }

    /// The objects, instance rows and clusters that a view's or a shadow cascade's culling tested
    /// in the frame that culled last. For tests of what grid-cell culling skips.
    pub fn tested(&self, view: ViewId) -> u32 {
        self.culling_of(view).tested(view)
    }

    /// A static batch's rows in cluster order, while its clusters are current: each cluster holds
    /// 64 entries, and a cell's last cluster ends with `u32::MAX`. For tests.
    pub fn cluster_order(&self, batch: Handle) -> Option<&[u32]> {
        let slot = self.layout.batch(batch.raw())?;
        self.clusters.current_order(slot)
    }

    /// The culling of the views of `view`'s kind: the cameras', the shadow cascades', the shadow
    /// tiles', the outline view's or the subsurface view's.
    fn culling_of(&self, view: ViewId) -> &Culling {
        match (view.cascade_index(), view.tile_index()) {
            (Some(_), _) => &self.cascade_culling,
            (_, Some(_)) => &self.tile_culling,
            _ if view == ViewId::OUTLINE => &self.outline_culling,
            _ if view == ViewId::SUBSURFACE => &self.skin_culling,
            _ if view == ViewId::TONE => &self.tone_culling,
            _ => &self.culling,
        }
    }

    /// The outline views that the frame culls: one while outlines are on.
    fn outline_views(&self) -> usize {
        usize::from(self.layouts_outlined)
    }

    /// The tone views that the frame culls: one while some material keeps its display color and
    /// the path draw HDR color.
    fn tone_views(&self) -> usize {
        usize::from(self.layouts_toned && !self.tone.buckets.is_empty())
    }

    /// The subsurface views that the frame culls: one while the subsurface blur has taps and some
    /// object's material has a scatter radius.
    fn skin_views(&self) -> usize {
        usize::from(self.layouts_scattered && !self.scattering.buckets.is_empty())
    }

    /// What a pass that draws into `targets` draws with, in the shader variant that reads the
    /// draw's index where the device has multi-draw.
    fn with_draw_index(&self, targets: PassTargets) -> PassTargets {
        let draw_index = if self.config.multi_draw {
            permutation::DRAW_INDEX
        } else {
            0
        };
        PassTargets {
            permutation: targets.permutation | draw_index,
            ..targets
        }
    }

    /// The culling of each kind of view: the cameras', the cascades', the shadow tiles', the
    /// outline's, the subsurface blur's and the tone mask's.
    fn cullings(&self) -> [&Culling; VIEW_KINDS] {
        [
            &self.culling,
            &self.cascade_culling,
            &self.tile_culling,
            &self.outline_culling,
            &self.skin_culling,
            &self.tone_culling,
        ]
    }

    /// Gives every view that the frame culls its index list, before any of them culls. Each list
    /// takes the room for its entries as its view culls.
    fn make_lists(&mut self, frame: u32) -> Result<(), RecordError> {
        let settings = &self.settings;
        let (shadow, tiles) = (self.shadow.as_ref(), &self.tiles);
        let cascades = |view: ViewId| {
            (view.cascade_index()).is_some_and(|k| shadow.is_some_and(|shadow| shadow.draws(k)))
        };
        let lamps = |view: ViewId| view.tile_index().is_some_and(|k| tiles.frame(k).is_some());
        // The outline, the subsurface and the tone views draw while their layouts hold a bucket.
        let holds = |layout: &Layout| {
            let any = !layout.buckets.is_empty();
            move |_| any
        };
        let layout = &self.layout;
        self.culling
            .make_lists(layout, frame, |view| settings.view_draws(view))
            .map_err(out_of_memory)?;
        let layout = &self.casters;
        self.cascade_culling
            .make_lists(layout, frame, cascades)
            .and_then(|()| self.tile_culling.make_lists(layout, frame, lamps))
            .map_err(out_of_memory)?;
        for (culling, layout) in [
            (&mut self.outline_culling, &self.outlined),
            (&mut self.skin_culling, &self.scattering),
            (&mut self.tone_culling, &self.tone),
        ] {
            culling
                .make_lists(layout, frame, holds(layout))
                .map_err(out_of_memory)?;
        }
        Ok(())
    }

    /// The most words that rows about to join the scene list in a view, as a layout's rebuild
    /// counts them. Rows that pick levels or thin their cards list two pairs of words, and a
    /// camera's view may list a row again in each piece of its mesh.
    fn words_of(&self, added: &AddedRows) -> ListWords {
        let (picks, pieces) = if added.mesh == 0 {
            (self.layout.scene_picks(), 0)
        } else {
            let levels = self.settings.levels();
            let picks = levels.of(added.mesh).is_some() || levels.card(added.mesh).on();
            (picks, self.settings.meshes().pieces(added.mesh - 1).len())
        };
        let (row, piece) = if picks { (4, 2) } else { (1, 1) };
        let pieced = (2..=crate::pieces::MAX_PIECES).contains(&pieces);
        let pieces = if pieced { pieces as u32 } else { 0 };
        ListWords {
            scene: added.rows.saturating_mul(row + piece * pieces),
            others: added.rows.saturating_mul(row),
        }
    }

    /// The shadow cascades that the frame that culled last draws.
    fn cascades(&self) -> usize {
        self.shadow.as_ref().map_or(0, |s| s.cascades.count)
    }

    /// The tiles of the shadow atlas in the frame that culled last.
    fn tile_count(&self) -> usize {
        self.tiles.shape().map_or(0, |s| s.layers as usize)
    }

    /// Assigns every source to a data texture and a bucket, then makes room for the new layout:
    /// the clusters, the culling runs and every view's output, and the upload arenas. While
    /// `shadows` has a pass on, the casters' layout holds the casters, and the receivers read the
    /// shadow maps. `wanted` says which of the other layouts a pass draws: the outlined objects,
    /// the objects whose material has a scatter radius, and the objects whose material keeps its
    /// display color; and whether the scene's draws get their motion pipelines.
    #[optimize(size)]
    fn rebuild_layout(
        &mut self,
        input: &FrameInput<'_>,
        shadows: CasterPasses,
        wanted: LayoutWanted,
        picking: bool,
    ) -> Result<(), RecordError> {
        let LayoutWanted {
            outlines,
            scatters,
            tones,
            motion,
        } = wanted;
        self.settings.prepare_rebuild(&mut self.pipelines);
        let rows = input.scene.capacity().saturating_add(1);
        self.skins
            .rebuild(
                input.scene,
                input.animations,
                input.morphs,
                self.settings.meshes(),
            )
            .map_err(|_| RecordError::OutOfMemory {
                bytes: rows.saturating_mul(4),
            })?;
        self.skins.open_before_first_frame(input.pipelines_built);
        let limit = FrameBuilder::max_sources(self);
        let draws = DeviceDraws {
            multi_draw: self.config.multi_draw,
            split_trees: self.config.first_provoking_vertex,
        };
        let targets = self.with_draw_index(self.graph.scene_targets());
        let prepass = self.graph.depth_pass(Prepass::OwnVertexShader);
        let motion_targets = motion.then(|| self.with_draw_index(self.graph.motion_targets()));
        let pick_targets = self.with_draw_index(self.graph.pick_targets());
        let (settings, pipelines, skins) = (&self.settings, &mut self.pipelines, &self.skins);
        self.layout.rebuild(
            settings,
            pipelines,
            skins,
            targets,
            input,
            limit,
            draws,
            shadows,
            prepass,
            motion_targets,
            &mut self.key_counts,
            pick_targets,
            picking,
            &[],
        )?;
        self.layouts_moving = motion;
        // The casters' layout holds buckets only while a light casts shadows.
        if shadows.any() {
            let (settings, pipelines, skins) = (&self.settings, &mut self.pipelines, &self.skins);
            self.casters.rebuild(
                settings,
                pipelines,
                skins,
                targets,
                input,
                limit,
                draws,
                shadows,
                Prepass::Off,
                None,
                &mut self.key_counts,
                pick_targets,
                false,
                &self.layout.cluster_buckets,
            )?;
        } else {
            self.casters.clear();
        }
        self.layouts_shadowed = shadows;
        if outlines {
            let targets = self.with_draw_index(self.graph.outline_targets());
            let (settings, pipelines, skins) = (&self.settings, &mut self.pipelines, &self.skins);
            self.outlined.rebuild(
                settings,
                pipelines,
                skins,
                targets,
                input,
                limit,
                draws,
                shadows,
                Prepass::Off,
                None,
                &mut self.key_counts,
                pick_targets,
                false,
                &[],
            )?;
        } else {
            self.outlined.clear();
        }
        self.layouts_outlined = outlines;
        if tones {
            let targets = self.with_draw_index(self.graph.outline_targets());
            let (settings, pipelines, skins) = (&self.settings, &mut self.pipelines, &self.skins);
            self.tone.rebuild(
                settings,
                pipelines,
                skins,
                targets,
                input,
                limit,
                draws,
                shadows,
                Prepass::Off,
                None,
                &mut self.key_counts,
                pick_targets,
                false,
                &[],
            )?;
        } else {
            self.tone.clear();
        }
        self.layouts_toned = tones;
        if scatters {
            let targets = self.with_draw_index(self.graph.skin_targets());
            let (settings, pipelines, skins) = (&self.settings, &mut self.pipelines, &self.skins);
            // The scattering layout draws the skin pass alone, which the motion pass does not read.
            self.scattering.rebuild(
                settings,
                pipelines,
                skins,
                targets,
                input,
                limit,
                draws,
                shadows,
                Prepass::Off,
                None,
                &mut self.key_counts,
                self.graph.pick_targets(),
                false,
                &[],
            )?;
        } else {
            self.scattering.clear();
        }
        self.layouts_scattered = scatters;
        self.layouts_picked = picking;
        self.words_ahead.clear();
        let room = self.layout.room;
        let out_of_memory = |_: TryReserveError| RecordError::OutOfMemory {
            bytes: room.rows.saturating_mul(8),
        };
        let slots = &self.layout.batches;
        let place = |index: usize, _: &_| {
            let slot = slots[index];
            (slot.base, if slot.dynamic { STREAMED } else { RESIDENT })
        };
        let skins = &self.skins;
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
                &place,
                RESIDENT,
                &|slot, key| skins.sorted_pipeline(slot, key),
                weighted,
                moment,
                self.graph.single_targets(targets),
                &mut self.key_counts,
            )
            .map_err(out_of_memory)?;
        self.skins.asked();
        let targets = self.with_draw_index(self.graph.decal_targets());
        self.decal_layout
            .rebuild(
                &self.settings,
                &mut self.pipelines,
                targets,
                input.scene,
                input.batches,
                &place,
                RESIDENT,
                &|_, _| SkinnedPipeline::NotSkinned,
                None,
                None,
                None,
                &mut self.key_counts,
            )
            .map_err(out_of_memory)?;
        // The overlays' layout holds pairs only while an overlay exists. Their batches' rows are
        // all in the resident texture.
        self.settings.note_overlay_use(input.scene, input.batches);
        if self.settings.overlays().any() {
            let targets = self.with_draw_index(FrameGraph::overlay_targets());
            self.overlay
                .layout
                .rebuild(
                    &self.settings,
                    &mut self.pipelines,
                    targets,
                    input.scene,
                    input.batches,
                    &place,
                    RESIDENT,
                    &|_, _| SkinnedPipeline::NotSkinned,
                    None,
                    None,
                    None,
                    &mut self.key_counts,
                )
                .map_err(out_of_memory)?;
            self.overlay.rebuilt(self.config.multi_draw);
        } else if !self.overlay.layout.is_empty() {
            self.overlay.layout = SortedLayout::overlays();
            self.overlay.rebuilt(self.config.multi_draw);
        }
        // The redraw's layout holds every opaque pair, so it is built only while decals skip some
        // layers. Its rows are listed a second time, after the decals'.
        self.redraws_built = self.redraws_wanted();
        if self.redraws_built {
            let targets = self.with_draw_index(self.graph.scene_targets());
            let skins = &self.skins;
            self.redraw_layout
                .rebuild(
                    &self.settings,
                    &mut self.pipelines,
                    targets,
                    input.scene,
                    input.batches,
                    &place,
                    RESIDENT,
                    &|slot, key| skins.sorted_pipeline(slot, key),
                    None,
                    None,
                    None,
                    &mut self.key_counts,
                )
                .map_err(out_of_memory)?;
        } else {
            self.redraw_layout = SortedLayout::redraws();
        }
        let multi_draw = self.config.multi_draw;
        let records = Transparent::records_bound(&self.sorted, multi_draw);
        let decals = Transparent::records_bound(&self.decal_layout, multi_draw);
        let redraws = Transparent::records_bound(&self.redraw_layout, multi_draw);
        self.decal_records_at = records;
        self.redraw_records_at = records + decals;
        self.layout.add_sorted(
            records + decals + redraws,
            self.sorted.scene_slots(),
            self.decal_layout.scene_slots(),
        );
        self.layout.room.rows = self
            .layout
            .room
            .rows
            .saturating_add(self.redraw_layout.rows());
        self.clusters
            .prepare(input.batches, &self.layout)
            .map_err(out_of_memory)?;
        // The cell order holds every object that a view or a cascade culls: blended casters have
        // no bucket in the scene's layout, as the transparent pass draws them, but cast all the
        // same, and blended objects can be outlined. Each culling skips the rows that have no bucket
        // in its own layout.
        let (scene_buckets, casters) = (&self.layout.scene_buckets, &self.casters.scene_buckets);
        let outlined = &self.outlined.scene_buckets;
        let scattering = &self.scattering.scene_buckets;
        let toned = &self.tone.scene_buckets;
        let in_layout = |buckets: &[u32], slot: usize| {
            buckets.get(slot).is_some_and(|&bucket| bucket != NO_BUCKET)
        };
        let culled = |slot: usize| {
            scene_buckets[slot] != NO_BUCKET
                || in_layout(casters, slot)
                || in_layout(outlined, slot)
                || in_layout(scattering, slot)
                || in_layout(toned, slot)
        };
        self.cells
            .classify(input.scene, &culled)
            .map_err(out_of_memory)?;
        let views = self.settings.views().len();
        let space = &mut self.cull_space;
        self.culling
            .reserve(room, views, space)
            .map_err(out_of_memory)?;
        self.culling
            .reserve_sorted(&self.sorted, &self.decal_layout, &self.redraw_layout)
            .map_err(out_of_memory)?;
        self.transparent
            .reserve(&self.sorted, views)
            .map_err(out_of_memory)?;
        self.decals
            .reserve(&self.decal_layout, 1)
            .map_err(out_of_memory)?;
        self.redraws
            .reserve(&self.redraw_layout, 1)
            .map_err(out_of_memory)?;
        let (cascades, tiles) = (self.cascades(), self.tile_count());
        let (outlines, skins) = (self.outline_views(), self.skin_views());
        let tones = self.tone_views();
        let space = &mut self.cull_space;
        self.cascade_culling
            .reserve(self.casters.room, cascades, space)
            .map_err(out_of_memory)?;
        self.tile_culling
            .reserve(self.casters.room, tiles, space)
            .map_err(out_of_memory)?;
        self.outline_culling
            .reserve(self.outlined.room, outlines, space)
            .map_err(out_of_memory)?;
        self.skin_culling
            .reserve(self.scattering.room, skins, space)
            .map_err(out_of_memory)?;
        self.tone_culling
            .reserve(self.tone.room, tones, space)
            .map_err(out_of_memory)?;
        self.layout.built = true;
        self.layout.built_in = input.frame;
        Ok(())
    }

    /// Gives each view and each shadow cascade that has none yet its culling output. A view added
    /// after the frame culled draws nothing until the next frame culls it.
    fn add_culled_views(&mut self) -> Result<(), RecordError> {
        let views = self.settings.views().len();
        let new_views = self.culling.views() < views;
        let cascades = self.cascades();
        let tiles = self.tile_count();
        let outlines = self.outline_views();
        let skins = self.skin_views();
        let tones = self.tone_views();
        let out_of_memory = |_| RecordError::OutOfMemory {
            bytes: (views + cascades + tiles) as u32 * size_of::<cull::ViewCull>() as u32,
        };
        for (culling, count) in [
            (&mut self.culling, views),
            (&mut self.cascade_culling, cascades),
            (&mut self.tile_culling, tiles),
            (&mut self.outline_culling, outlines),
            (&mut self.skin_culling, skins),
            (&mut self.tone_culling, tones),
        ] {
            culling.add_views(count).map_err(out_of_memory)?;
        }
        // The camera views' transparent pass needs room for the sorted rows of the new views.
        if new_views {
            let out_of_memory = |_| RecordError::OutOfMemory {
                bytes: self.layout.room.rows.saturating_mul(8),
            };
            self.culling
                .reserve_sorted(&self.sorted, &self.decal_layout, &self.redraw_layout)
                .map_err(out_of_memory)?;
            self.transparent
                .reserve(&self.sorted, views)
                .map_err(out_of_memory)?;
        }
        Ok(())
    }

    /// True when objects on the layers that decals skip must draw again after them: some object is
    /// a decal, and decals skip some layers.
    fn redraws_wanted(&self) -> bool {
        !self.decal_layout.is_empty() && self.settings.decal_skipped_layers() != 0
    }

    /// Makes the group of the scene depth that the decal pass reads, when the pass starts, and when
    /// the frame made the plan's textures again. The backend binds a copy of one sample of a
    /// multisampled depth.
    fn bind_decal_depth(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        let depth = self.graph.decal_depth();
        if let Some(texture) = depth
            && (self.graph.textures_made() || depth != self.decal_depth_bound)
        {
            let (group, layout) = (SHARED.decal_depth_group, bind_layout::DECAL_DEPTH);
            let words = [group, layout, 1, 0, resource_kind::TEXTURE, texture, 0, 0];
            list.push(Op::CreateBindGroup, &words)?;
        }
        self.decal_depth_bound = depth;
        Ok(())
    }

    /// The most that one frame can copy into its arena for the scene as it stands: mesh data not
    /// uploaded yet, the material table, three.js's table of specular terms, the light grid, each
    /// view's, each shadow cascade's and each shadow tile's frame uniform, draw records and
    /// multi-draw arrays, the shadow settings block's parts, the final pass's settings,
    /// the skinned objects' first joints after a change, and the cluster orders not uploaded yet.
    fn upload_bound(&self) -> usize {
        self.upload_bound_without_clusters()
            + self.clusters.pending_bytes(&self.layout, &self.casters)
    }

    /// [`Self::upload_bound`] without the cluster orders.
    fn upload_bound_without_clusters(&self) -> usize {
        let meshes = self.meshes.pending_bytes(self.settings.meshes().pages());
        // A rebuilt scene uploads the tree of cluster patches of each mesh that draws one again,
        // with the copy of its parts' vertices where they lie in several pages.
        let patches = patch_upload_bytes(
            self.settings.patches(),
            self.settings.meshes(),
            &self.layout.cluster_buckets,
        );
        let materials = self.settings.materials().capacity() as usize * MATERIAL_FLOATS * 4 * 2
            + dfg::BYTES
            + ao::BLANK_BYTES;
        let per_view = |layout: &Layout| {
            (sizes::FRAME_UNIFORM_BYTES + OFFSETS_BYTES) as usize
                + layout.draws_slot_bytes as usize
                + layout.draws.len() * 12
        };
        let views = self.settings.views().len();
        let tiles = (self.settings.tile_settings().tiles as usize).min(MAX_TILES);
        let cascades = (MAX_CASCADES + tiles) * per_view(&self.casters);
        let outline = per_view(&self.outlined) + per_view(&self.scattering) + per_view(&self.tone);
        let shadows = sizes::SHADOW_SETTINGS_BYTES as usize + CloudShadowPass::UPLOAD_BYTES;
        meshes
            + patches
            + materials
            + self.lights.upload_room()
            + views * per_view(&self.layout)
            + Transparent::upload_bound(&self.sorted, views, self.config.multi_draw)
            + Transparent::upload_bound(&self.decal_layout, 1, self.config.multi_draw)
            + Transparent::upload_bound(&self.redraw_layout, 1, self.config.multi_draw)
            + Transparent::upload_bound(
                &self.overlay.layout,
                self.settings.overlays().places(),
                self.config.multi_draw,
            )
            + cascades
            + outline
            + shadows
            + self.skins.upload_bound(self.settings.meshes())
            + self.graph.upload_bound()
            + BackgroundPass::UPLOAD_BYTES
            + cloud_noise::upload_bytes(self.cloud_noise_made, self.settings.cloud_steps())
            + self
                .particles
                .upload_bound(self.settings.particles(), views)
            + PhysicalSkyPass::UPLOAD_BYTES
            + sizes::OBJECT_RANGE_BYTES as usize
            + if self.layouts_moving {
                crate::motion::BLOCK_BYTES as usize
            } else {
                0
            }
            + views * probes::LIST_BYTES as usize
    }

    /// Records the creation of the material table, a data texture with one row of texels for each
    /// material it holds and one for each material's custom values, and three.js's table of
    /// specular terms in the columns after them, and of the shadows' settings block and comparison
    /// sampler.
    #[optimize(size)]
    fn create_fixed(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        shadows::create_objects(list, SHARED.shadows, SHARED.shadow_sampler, None)?;
        list.push(
            Op::CreateTexture,
            &[
                ids::MATERIALS,
                MATERIAL_TEXELS + dfg::SIZE,
                self.config.max_materials * 2,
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
                SHARED.object_ranges,
                sizes::OBJECT_RANGE_BYTES,
                buffer_usage::UNIFORM | buffer_usage::COPY_DST,
            ],
        )?;
        environment::create_objects(list, SHARED.blank_environment, SHARED.environment_sampler)?;
        probe_grid::create_objects(list, SHARED.blank_probe_grid)?;
        // The buffers that a read of a compute pass's region lands in, one for each read that may
        // wait for the GPU.
        for ring in 0..crate::readback::RING as u32 {
            list.push(
                Op::CreateBuffer,
                &[
                    SHARED.pass_reads + ring,
                    crate::readback::MAX_BYTES,
                    buffer_usage::MAP_READ | buffer_usage::COPY_DST,
                ],
            )?;
        }
        ao::create_blank(list, SHARED.graph.screen.ao.blank)?;
        transmission::create_blank(list, SHARED.graph.transmission.blank)?;
        list.push(
            Op::CreateBuffer,
            &[
                SHARED.probe_lists,
                MAX_VIEWS as u32 * probes::LIST_STRIDE,
                buffer_usage::UNIFORM | buffer_usage::COPY_DST,
            ],
        )?;
        probes::create_blank(list, SHARED.blank_probes)?;
        // The probes own the frame group's shared array of the probes' maps and the light tables.
        self.settings.probes_mut().set_textures(ProbeTextures {
            first: SHARED.probe_textures,
        });
        self.dfg_pending = true;
        self.created = true;
        Ok(())
    }

    /// Makes the data textures and each view's draw records big enough for their layouts, and each
    /// view's index list textures big enough for the frame's list, with room to grow. Binds a
    /// view's textures again when one is new, and those of the new views, from `first_new` for
    /// each kind of view in turn. Returns which textures of rows are new: a new resident texture
    /// needs every row again.
    fn size_resources(
        &mut self,
        list: &mut DrawList,
        input: &FrameInput<'_>,
        first_new: [usize; 6],
        rebuilt: bool,
    ) -> Result<Remade, RecordError> {
        let limit = self.config.max_texture_size;
        let [seconds, _] = self.settings.clock_seconds();
        let remade = if rebuilt {
            let mut remade = self.textures.size(list, &self.layout, limit)?;
            let meshes = self.settings.meshes();
            remade.any |= self.skins.size(list, input.animations, meshes, limit)?;
            remade
        } else {
            Default::default()
        };
        let skins = self.skins.textures();
        let views = self.settings.views().len();
        let cascades = self.cascades();
        let tiles = self.tile_count();
        let outlines = self.outline_views();
        let skin_views = self.skin_views();
        let tone_views = self.tone_views();
        let [
            first_new,
            first_new_cascade,
            first_new_tile,
            first_new_outline,
            first_new_skin,
            first_new_tone,
        ] = first_new;
        for (culling, draws, layout, count, first_new) in [
            (
                &mut self.culling,
                &mut self.opaque,
                &self.layout,
                views,
                first_new,
            ),
            (
                &mut self.cascade_culling,
                &mut self.cascade_draws,
                &self.casters,
                cascades,
                first_new_cascade,
            ),
            (
                &mut self.tile_culling,
                &mut self.tile_draws,
                &self.casters,
                tiles,
                first_new_tile,
            ),
            (
                &mut self.outline_culling,
                &mut self.outline_draws,
                &self.outlined,
                outlines,
                first_new_outline,
            ),
            (
                &mut self.skin_culling,
                &mut self.skin_draws,
                &self.scattering,
                skin_views,
                first_new_skin,
            ),
            (
                &mut self.tone_culling,
                &mut self.tone_draws,
                &self.tone,
                tone_views,
                first_new_tone,
            ),
        ] {
            for k in 0..count {
                let view = culling.view(k);
                let listed = culling.size(list, view, input.frame, seconds, limit)?;
                let new_view = k >= first_new;
                if rebuilt || listed || new_view {
                    draws.size(list, view, layout, skins, remade.any || listed || new_view)?;
                }
            }
        }
        Ok(remade)
    }

    /// Uploads changed world matrices of the scene and of static batches into the resident
    /// texture, and the changed row values of static batches that have them into the resident row
    /// values texture, straight from the core's world buffers of this parity, or every one of them
    /// after the layout changed.
    fn upload_resident(
        &self,
        list: &mut DrawList,
        input: &FrameInput<'_>,
        everything: bool,
    ) -> Result<(), RecordError> {
        let parity = input.parity();
        let layout = &self.layout;
        let upload = |list: &mut DrawList, base: u32, matrices: &[f32], start: u32, count: u32| {
            write_matrices(
                list,
                ids::RESIDENT,
                base + start,
                matrices_of(matrices, start, count),
            )
        };
        let upload_rows =
            |list: &mut DrawList, slot: &BatchSlot, batch: &InstanceBatch, start, count| {
                upload(
                    list,
                    slot.base,
                    batch.world(parity).matrices(),
                    start,
                    count,
                )?;
                if slot.values {
                    let values = batch.world(parity).row_values();
                    write_row_values(list, ids::RESIDENT_VALUES, slot.base, values, start, count)?;
                }
                Ok::<(), RecordError>(())
            };
        if everything || input.snapshot.overflowed() {
            // Slots past the highest one ever used, and rows past a batch's active count, draw
            // nothing; they upload when they change.
            let scene = input.scene.world(parity).matrices();
            upload(list, 0, scene, 0, input.scene.slots().high_water())?;
            for slot in layout.batches.iter().filter(|slot| !slot.dynamic) {
                let batch = input
                    .batches
                    .get(slot.id)
                    .expect("the layout names live batches");
                upload_rows(list, slot, batch, 0, batch.frame_active_count(parity))?;
            }
            return Ok(());
        }
        // Scene rows that changed close together upload in one write, as a span that grows until
        // the next run lies too far from it.
        let scene = input.scene.world(parity).matrices();
        let mut span: Option<(u32, u32)> = None;
        for range in input.snapshot.uploads() {
            if range.target == SCENE_TARGET {
                let draws = |slot: usize| layout.drawn_slots[slot] != HIDDEN;
                let slots = layout.drawn_slots.len();
                let Some((start, count)) = drawn_rows(draws, slots, range.start, range.count)
                else {
                    continue;
                };
                span = match span.and_then(|span| joined_rows(span, start, count)) {
                    Some(joined) => Some(joined),
                    None => {
                        if let Some((first, rows)) = span {
                            upload(list, 0, scene, first, rows)?;
                        }
                        Some((start, count))
                    }
                };
                continue;
            }
            let Some(slot) = layout.batch(range.target).filter(|slot| !slot.dynamic) else {
                continue;
            };
            let Ok(batch) = input.batches.get(slot.id) else {
                continue;
            };
            // The overlays upload their own rows (see [`overlays`]).
            if input.batches.in_overlay(batch) {
                continue;
            }
            upload_rows(list, slot, batch, range.start, range.count)?;
        }
        if let Some((first, rows)) = span {
            upload(list, 0, scene, first, rows)?;
        }
        Ok(())
    }

    /// True when a dynamic batch has active rows this frame, which it writes into a new slot of
    /// the streamed ring.
    fn has_moving_rows(&self, input: &FrameInput<'_>) -> bool {
        let parity = input.parity();
        self.layout.batches.iter().any(|slot| {
            slot.dynamic
                && input
                    .batches
                    .get(slot.id)
                    .is_ok_and(|batch| batch.frame_active_count(parity) > 0)
        })
    }

    /// Writes the active rows of every dynamic batch into the streamed texture of slot `streamed`,
    /// and the row values of those that have them into the streamed row values texture of the
    /// same slot.
    fn upload_streamed(
        &self,
        list: &mut DrawList,
        input: &FrameInput<'_>,
        streamed: u32,
    ) -> Result<(), RecordError> {
        let parity = input.parity();
        for slot in self.layout.batches.iter().filter(|slot| slot.dynamic) {
            let Ok(batch) = input.batches.get(slot.id) else {
                continue;
            };
            let active = batch.frame_active_count(parity);
            let matrices = matrices_of(batch.world(parity).matrices(), 0, active);
            write_matrices(list, ids::STREAMED + streamed, slot.base, matrices)?;
            if slot.values {
                let values = batch.world(parity).row_values();
                let texture = ids::STREAMED_VALUES + streamed;
                write_row_values(list, texture, slot.base, values, 0, active)?;
            }
        }
        Ok(())
    }

    /// Records a frame into its parity's list and arena: the objects the GPU lacks, the uploads,
    /// then the passes of the render graph. Returns true when the frame rebuilt the draw tables.
    fn record_into(
        &mut self,
        input: &FrameInput<'_>,
        list: &mut DrawList,
        arena: &mut UploadArena,
        over: &mut OverlayUploads,
    ) -> Result<bool, RecordError> {
        // A failure before the bound is known leaves no bound to compare, so a later frame retries
        // only on a changed scene.
        self.frame_bound = 0;
        // A pick that waits declares the pick's passes for this frame. The request stays until a
        // frame records its read, and the passes stay declared for a few frames after it, while
        // its copy may still wait.
        let requested = self.settings.picking();
        let picking = self.pick.declares(requested);
        self.graph.set_picking(picking);
        // A frame whose cull failed for any view culls again, and so fails with its cause.
        if (self.cullings().iter()).any(|culling| culling.culled_frame() != input.frame) {
            self.cull(input)?;
        }
        self.add_culled_views()?;
        // A view whose scene stopped changing draws from the uniform slot of its frame's parity,
        // so the frames of one parity record the same words (see `crate::still`).
        let hold_uniforms = settled(input, self.settings.still_enabled());
        let views = self.settings.views().len();
        // The list starts with the pipelines it creates, so the thread that draws can start to
        // build them before it replays the rest (see `null3d_gpu::drawlist`).
        self.lines.request_pipeline(
            &input.lines,
            &mut self.pipelines,
            self.graph.scene_targets(),
        );
        let scatters = !self.scattering.buckets.is_empty();
        let view = (self.settings).step_view(input, self.sorted.needs(), scatters);
        self.graph.set_steps(&self.settings, &view);
        self.settings.prepare_effect_maps();
        self.graph.set_clouds(self.settings.cloud_frame(
            input.scene,
            input.parity(),
            input.canvas,
            input.render_scale,
            input.draws,
        ));
        self.graph.set_effects(
            self.settings.effects(),
            self.settings.effect_joins(),
            self.settings.clock_seconds(),
            self.settings.camera_projection(input.canvas),
        );
        self.graph.set_tone_curve(self.settings.tone_curve());
        self.graph.set_grading(self.settings.grades());
        self.graph.set_sharpens(self.settings.sharpen().is_some());
        self.graph
            .set_outline(self.settings.outline(), !self.outlined.buckets.is_empty());
        self.graph
            .set_tone_mask(!self.tone.buckets.is_empty() && self.graph.hdr_color());
        self.graph.set_still_enabled(self.settings.still_enabled());
        self.graph.set_still(self.settings.still());
        self.graph.set_transmission(self.sorted.transmits());
        let motion = self.settings.motion_wanted();
        let motion_frame = match (motion, self.culling.frame(ViewId::CAMERA)) {
            (true, Some(camera)) => Some(self.motion.advance(camera, self.graph.jump_test())),
            _ => {
                if !motion {
                    self.motion.stop();
                }
                None
            }
        };
        self.graph
            .set_motion(self.settings.motion_shown(), motion_frame);
        let skipped = self.settings.decal_skipped_layers();
        let redraws = self.redraws_built && skipped != 0;
        self.graph
            .set_decals(!self.decal_layout.is_empty(), redraws);
        let overlays_draw = self.overlay.prepare(&self.settings, input)?;
        let overlays = self.settings.overlays().any();
        self.graph.set_overlays(overlays, overlays_draw);
        // The depth copy draws for the blended objects drawn whose material reads it; every live
        // material that reads it takes the groups, whose blank texel an earlier draw binds.
        self.graph
            .set_material_scene(self.settings.materials().any_reads_scene_depth());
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
            .request_pipeline(&mut self.pipelines, &self.settings);
        self.cloud_shadow
            .request_pipeline(&mut self.pipelines, self.settings.cloud_shadows().is_some());
        if picking {
            self.pick.request_pipeline(&mut self.pipelines);
        }
        let created_pipelines = self.pipelines.create_new(list, input.frame)? > 0;
        if !self.created {
            self.create_fixed(list)?;
        }
        self.graph
            .set_shadows(self.shadow.as_ref().map(ShadowPasses::of));
        self.graph.set_tiles(self.tiles.shape().map(|s| TilePasses {
            tiles: s.layers,
            size: s.size,
            hero: self.tiles.hero_tile(),
        }));
        self.graph.set_shadow_tint(self.shadow_tint_on);
        self.settings.mark_shown_views();
        self.graph
            .set_mirror_clouds(self.settings.mirror_cloud_frames(
                input.scene,
                input.parity(),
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
        let pick_drawing = self.pick.ready(
            &self.pipelines,
            self.layout.draws.iter().map(|draw| draw.pick),
            input.pipelines_built,
            requested,
        );
        self.graph.set_picking_draws(pick_drawing);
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
        let pick_frame = self.pick.begin(
            list,
            SHARED.pick,
            &self.settings,
            &self.graph,
            input,
            pick_drawing,
        )?;
        let graph = &self.graph;
        self.settings
            .set_view_targets(|view| graph.view_target(view), graph.textures_made());
        let (shadow_map, atlas) = self
            .graph
            .shadow_map()
            .zip(self.graph.shadow_atlas())
            .expect("the builder's graph binds a shadow map and a shadow atlas");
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
        let probes_remade = probes_now != self.bound_probes;
        self.bound_probes = probes_now;
        let mut lit = LitTextures {
            shadow_map,
            atlas,
            occlusion: self
                .graph
                .ao_texture()
                .unwrap_or(SHARED.graph.screen.ao.blank),
            environment: self.bound_environment,
            probe_grid: self.bound_probe_grid,
            lights: 0,
            transmission: SHARED.graph.transmission.blank,
            tint: if self.shadow_tint_on {
                self.graph
                    .shadow_tint_map()
                    .unwrap_or(SHARED.graph.transmission.blank)
            } else {
                0
            },
            probes: probes_now.map_or(SHARED.blank_probes, |(array, _)| array),
        };
        let first_new = self.opaque.views();
        let lights_remade =
            self.light_textures
                .size(list, &mut self.lights, self.config.max_texture_size)?;
        self.opaque.add_views(list, views)?;
        // Every camera view's frame groups bind the shadow maps and its light textures, so a view
        // binds them again when the graph or its light textures make them again. Only the camera's
        // view copies its opaque color for surfaces that let light through.
        let copy = self.graph.transmission_texture();
        let light_textures = &self.light_textures;
        let lit_for = |lit: LitTextures, view: ViewId| LitTextures {
            lights: ids::light_data(light_textures.owner(view)),
            transmission: if view == ViewId::CAMERA {
                copy
            } else {
                SHARED.graph.transmission.blank
            },
            ..lit
        };
        // The light tables write into the probes' shared array, which the frame groups bind, so
        // each view binds the array again when the probes make it again.
        let array = self.settings.probes().array().map_or(0, |(id, _)| id);
        let probe_layers = self.settings.probes().probe_layers();
        self.settings
            .record_light_images(list, array, probe_layers)?;
        let textures_made = self.graph.textures_made();
        // The colour pass binds the moment store in a frame group of its own, made wherever the
        // camera's frame group is.
        let moment_store = self.graph.moment_store();
        // The group is made for the store that the plan holds, once; a frame that draws the layer
        // after its pipelines were built needs it even when the frame groups keep theirs.
        let make_moment = moment_store.is_some_and(|store| {
            self.moment_frame != store || textures_made || probes_remade || lights_remade & 1 != 0
        });
        for index in 0..self.opaque.views() {
            if index >= first_new
                || textures_made
                || probes_remade
                || lights_remade & (1 << index) != 0
            {
                let view = ViewId::from_index(index);
                let textures = lit_for(lit, view);
                Opaque::bind_frame(list, view, Some(textures))?;
                if let Some(store) = moment_store
                    && view == ViewId::CAMERA
                    && make_moment
                {
                    Opaque::bind_moment_frame(list, view, textures, store)?;
                    self.moment_frame = store;
                }
            }
        }
        let cascades = self.cascades();
        let first_new_cascade = self.cascade_draws.views();
        self.cascade_draws.add_views(list, cascades)?;
        for cascade in first_new_cascade..cascades {
            Opaque::bind_frame(list, ViewId::cascade(cascade), None)?;
        }
        let tiles = self.tile_count();
        let first_new_tile = self.tile_draws.views();
        self.tile_draws.add_views(list, tiles)?;
        for tile in first_new_tile..tiles {
            Opaque::bind_frame(list, ViewId::tile(tile), None)?;
        }
        let outlines = self.outline_views();
        let first_new_outline = self.outline_draws.views();
        self.outline_draws.add_views(list, outlines)?;
        if first_new_outline < outlines {
            Opaque::bind_frame(list, ViewId::OUTLINE, None)?;
        }
        let tones = self.tone_views();
        let first_new_tone = self.tone_draws.views();
        self.tone_draws.add_views(list, tones)?;
        if first_new_tone < tones {
            Opaque::bind_frame(list, ViewId::TONE, None)?;
        }
        // The subsurface view lights its objects as the camera's view does, so its frame groups
        // bind the camera's textures, again whenever the camera's do.
        let skin_views = self.skin_views();
        let first_new_skin = self.skin_draws.views();
        self.skin_draws.add_views(list, skin_views)?;
        let camera_rebound = textures_made || probes_remade || lights_remade & 1 != 0;
        if camera_rebound {
            self.overlay.forget_groups();
        }
        if skin_views > 0 && (first_new_skin < skin_views || camera_rebound) {
            Opaque::bind_frame(list, ViewId::SUBSURFACE, Some(lit_for(lit, ViewId::CAMERA)))?;
        }
        let rebuilt = self.layout.built_in == input.frame;
        arena.begin_frame()?;
        let bound = self.upload_bound()
            + LinesPass::upload_bytes(&input.lines)
            + if self.graph.capsule_draws() {
                input.capsules.upload_bytes()
            } else {
                0
            };
        self.frame_bound = bound;
        if std::mem::take(&mut self.dfg_pending) {
            dfg::upload(list, arena, ids::MATERIALS, MATERIAL_TEXELS)?;
            ao::upload_blank(list, arena, SHARED.graph.screen.ao.blank)?;
        }
        self.meshes.upload(
            list,
            arena,
            self.settings.meshes_mut().pages_mut(),
            input.frame,
        )?;
        upload_patches(
            &mut self.patch_buffers,
            self.settings.patches(),
            self.settings.meshes(),
            &self.layout.cluster_buckets,
            list,
            arena,
            rebuilt,
        )?;
        // Draws bind the maps' groups by id as they run, so a group made again needs nothing more.
        let table = MaterialStorage::Texture(ids::MATERIALS);
        let camera = self
            .culling
            .frame(ViewId::CAMERA)
            .map_or([0.0; 3], |frame| {
                let [x, y, z, _] = frame.uniform.camera_world;
                [x, y, z]
            });
        // The field is made whenever the tier draws: a sky map can refresh from the scene's sky
        // while another background draws, and its steps bind the field.
        if self.settings.cloud_steps() > 0 {
            cloud_noise::prepare(
                list,
                arena,
                SHARED.cloud_noise,
                SHARED.cloud_sampler,
                &mut self.cloud_noise_made,
            )?;
        } else if !self.settings.keeps_sky_tiers()
            && cloud_noise::release(list, SHARED.cloud_noise, &mut self.cloud_noise_made)?
        {
            self.background.forget_cloud_group();
        }
        physical_sky::record_frame(
            &mut self.physical_sky,
            &mut self.settings,
            (&self.pipelines, input),
            camera,
            list,
            arena,
        )?;
        self.settings.record_materials(
            input,
            list,
            arena,
            over,
            table,
            (&self.physical_sky, SHARED.cloud_noise),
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
            .record_land_shadow(list, arena, SHARED.shadows, camera)?;
        let bubbles = self.physical_sky.cloud_bubbles();
        self.cloud_shadow
            .record(list, arena, &self.settings, camera, bubbles, |id| {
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
        // So may the reflection probes' array, which the probes' work makes again, and the light
        // probe grid's.
        let (environment, uniform) = self.settings.environment_map(SHARED.blank_environment);
        let probes = self.settings.probes().array();
        let (probe_grid, grid_uniform) = self
            .settings
            .probe_grid_map(SHARED.blank_probe_grid, &uniform);
        if environment != self.bound_environment
            || probes != self.bound_probes
            || probe_grid != self.bound_probe_grid
        {
            self.bound_environment = environment;
            self.bound_probes = probes;
            self.bound_probe_grid = probe_grid;
            lit.environment = environment;
            lit.probes = probes.map_or(SHARED.blank_probes, |(array, _)| array);
            lit.probe_grid = probe_grid;
            for index in 0..self.opaque.views() {
                let view = ViewId::from_index(index);
                Opaque::bind_frame(list, view, Some(lit_for(lit, view)))?;
            }
            // The moment layer's colour pass and the skin's pass draw with the camera's textures.
            let camera = lit_for(lit, ViewId::CAMERA);
            if let Some(store) = moment_store {
                Opaque::bind_moment_frame(list, ViewId::CAMERA, camera, store)?;
            }
            if skin_views > 0 {
                Opaque::bind_frame(list, ViewId::SUBSURFACE, Some(camera))?;
            }
            self.overlay.forget_groups();
        }
        self.overlay.bind(list, lit_for(lit, ViewId::CAMERA))?;
        let any_probes = self.settings.probes().any();
        let list_probes = self.probes_listed || any_probes;
        self.probes_listed = any_probes;
        for index in 0..views.min(MAX_VIEWS) {
            let view = ViewId::from_index(index);
            if let (true, Some(frame)) = (list_probes, self.culling.frame(view)) {
                let listed = self.settings.probe_list(view, frame);
                let (at, bytes) = arena.push(listed.as_bytes())?;
                let offset = index as u32 * probes::LIST_STRIDE;
                list.push(Op::WriteBuffer, &[SHARED.probe_lists, offset, at, bytes])?;
            }
        }
        for index in 0..views {
            if let Some(frame) = self.culling.frame_mut(ViewId::from_index(index)) {
                frame.uniform.environment = uniform;
                frame.uniform.probe_grid = grid_uniform;
            }
        }
        let copied = f32::from(u8::from(self.graph.transmission_copied()));
        let eye = self
            .culling
            .frame(ViewId::CAMERA)
            .map(|frame| frame.camera.absolute());
        if let Some(frame) = self.culling.frame_mut(ViewId::CAMERA) {
            frame.uniform.camera_world[3] = copied;
            self.graph
                .write_screen_values(&mut frame.uniform, eye.unwrap_or_default());
        }
        // The skin's pass lights its objects as the camera's view does, so it takes that view's
        // finished values, as WebGPU's pass reads that view's buffer.
        let camera = (self.culling.frame(ViewId::CAMERA)).map(|frame| frame.uniform);
        if let Some(camera) = camera
            && let Some(frame) = self.skin_culling.frame_mut(ViewId::SUBSURFACE)
        {
            frame.uniform = camera;
        }
        self.graph.upload(
            list,
            arena,
            self.settings.drawn_output(),
            self.settings.grading(),
            input.capsules,
            eye,
            unbound_buffer_bytes(None),
        )?;
        self.bind_decal_depth(list)?;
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
        let (culling, lights_now) = (&self.culling, &self.lights);
        self.particles.prepare(
            list,
            arena,
            &self.settings,
            self.settings.particles(),
            input.scene,
            input.parity(),
            &ParticleViews {
                count: views,
                frame: &|k| culling.frame(ViewId::from_index(k)),
                buffer: &|view| (ids::frame(view), sizes::FRAME_UNIFORM_BYTES),
                lamps: &|view| lights_now.get(view).map_or(&[], |l| l.grid().lights()),
                lit: LitInputs {
                    shadow_map,
                    tables: lit.probes,
                    probe_grid: self.bound_probe_grid,
                },
            },
            (self.graph.depth_copy_texture(), self.graph.textures_made()),
        )?;
        self.settings.particles_mut().clear_marks();
        let first_new = [
            first_new,
            first_new_cascade,
            first_new_tile,
            first_new_outline,
            first_new_skin,
            first_new_tone,
        ];
        let rows_remade = self.size_resources(list, input, first_new, rebuilt)?;
        let new_texture = rows_remade.resident;
        self.upload_resident(list, input, rebuilt || new_texture)?;
        let motion_on =
            motion && self.layouts_moving && self.graph.motion_draws() && motion_frame.is_some();
        if let (true, Some(motion_frame)) = (motion_on, motion_frame.as_ref()) {
            let ranges = input.snapshot.uploads().len() + 1;
            self.motion.reserve(ranges)?;
            let buckets = self.layout.buckets.len();
            self.motion_moving
                .try_reserve(buckets.saturating_sub(self.motion_moving.len()))
                .map_err(|_| RecordError::OutOfMemory {
                    bytes: buckets as u32,
                })?;
            let resident_rows = self.textures.resident_rows();
            let remade = rebuilt || new_texture;
            self.motion
                .prepare(list, resident_rows, &self.skins, remade)?;
            self.motion
                .mark(input, &self.layout, &mut self.motion_moving);
            self.motion.upload(list, arena, motion_frame)?;
        } else {
            self.motion.skip();
        }
        self.skins.set_morph_cap(self.settings.morph_cap());
        let meshes = self.settings.meshes();
        self.skins
            .upload(list, arena, input.animations, input.morphs, meshes)?;
        self.clusters
            .upload(list, arena, &self.layout, &self.casters)?;
        self.layout.upload_object_ranges(list, arena)?;
        let drawn_views = (0..views)
            .filter(|&index| self.culling.frame(ViewId::from_index(index)).is_some())
            .fold(0u32, |mask, index| mask | 1 << index);
        self.light_textures
            .upload(list, arena, &mut self.lights, input.frame, drawn_views)?;

        // The streamed ring moves to a new slot only for moving rows, and each view's rings only
        // for new data: a changed frame uniform, or an index list that differs from the previous
        // frame's.
        let frame = input.frame;
        let drawn = (0..views).any(|v| self.culling.frame(ViewId::from_index(v)).is_some());
        if drawn {
            let moving = self.has_moving_rows(input);
            let streamed = self.streamed_slot.take(frame, moving);
            if moving {
                self.upload_streamed(list, input, streamed)?;
            }
            upload_views(
                list,
                arena,
                (&mut self.culling, &mut self.opaque, &self.layout),
                Some(SortedPasses {
                    settings: &self.settings,
                    transparent: (&mut self.transparent, &self.sorted),
                    camera: [
                        (&mut self.decals, &self.decal_layout, self.decal_records_at),
                        (
                            &mut self.redraws,
                            &self.redraw_layout,
                            self.redraw_records_at,
                        ),
                    ],
                }),
                views,
                UploadFrame {
                    frame,
                    hold_uniforms,
                    streamed,
                },
            )?;
            let shadowed = self.settings.object_shading.drawn().shadows;
            if self.shadow.is_none() && self.cascades_held && shadowed {
                // Receivers of point and spot light shadows read the cascades too: none now.
                let (at, bytes) = arena.push(ShadowUniform::default().as_bytes())?;
                list.push(Op::WriteBuffer, &[SHARED.shadows, 0, at, bytes])?;
            }
            self.cascades_held = self.shadow.is_some() || (self.cascades_held && !shadowed);
            self.tiles
                .upload(list, arena, SHARED.shadows, sizes::SHADOW_UNIFORM_BYTES)?;
            upload_views(
                list,
                arena,
                (&mut self.tile_culling, &mut self.tile_draws, &self.casters),
                None,
                tiles,
                UploadFrame {
                    frame,
                    hold_uniforms,
                    streamed,
                },
            )?;
            upload_views(
                list,
                arena,
                (
                    &mut self.outline_culling,
                    &mut self.outline_draws,
                    &self.outlined,
                ),
                None,
                outlines,
                UploadFrame {
                    frame,
                    hold_uniforms,
                    streamed,
                },
            )?;
            upload_views(
                list,
                arena,
                (
                    &mut self.skin_culling,
                    &mut self.skin_draws,
                    &self.scattering,
                ),
                None,
                skin_views,
                UploadFrame {
                    frame,
                    hold_uniforms,
                    streamed,
                },
            )?;
            upload_views(
                list,
                arena,
                (&mut self.tone_culling, &mut self.tone_draws, &self.tone),
                None,
                tones,
                UploadFrame {
                    frame,
                    hold_uniforms,
                    streamed,
                },
            )?;
            if let Some(shadow) = &self.shadow {
                shadows::upload(list, arena, SHARED.shadows, shadow)?;
                upload_views(
                    list,
                    arena,
                    (
                        &mut self.cascade_culling,
                        &mut self.cascade_draws,
                        &self.casters,
                    ),
                    None,
                    cascades,
                    UploadFrame {
                        frame,
                        hold_uniforms,
                        streamed,
                    },
                )?;
            }
        }
        let camera = self.culling.frame(ViewId::CAMERA);
        // WebGL2 binds no storage buffers, so the portable limit on a buffer's size alone bounds
        // the lines' vertex buffer.
        let lines_bytes = unbound_buffer_bytes(None);
        self.lines.upload(
            list,
            arena,
            &input.lines,
            camera.map(|values| &values.camera),
            lines_bytes,
        )?;
        // The overlays upload last, so what they upload moves no other copy of the frame.
        self.overlay.upload(
            list,
            over,
            &self.settings,
            input,
            &RowTextures {
                layout: &self.layout,
                skins: self.skins.textures(),
                remade: rebuilt || rows_remade.any,
                everything: rebuilt || new_texture,
                limit: self.config.max_texture_size,
            },
        )?;
        self.graph.set_upload_marks(over.marks());
        let overlay = &self.overlay;
        let (culling, opaque, lines) = (&self.culling, &self.opaque, &self.lines);
        let blended_layer = self.graph.blended_layer();
        let single_layer = self.graph.single_layer();
        let copied = self.graph.transmission_copied();
        let (cascade_culling, cascade_draws) = (&self.cascade_culling, &self.cascade_draws);
        let (tile_culling, tile_draws) = (&self.tile_culling, &self.tile_draws);
        let (outline_culling, outline_draws) = (&self.outline_culling, &self.outline_draws);
        let (skin_culling, skin_draws) = (&self.skin_culling, &self.skin_draws);
        let (tone_culling, tone_draws) = (&self.tone_culling, &self.tone_draws);
        let (layout, casters, meshes) = (&self.layout, &self.casters, &self.meshes);
        let (outlined, scattering, toned) = (&self.outlined, &self.scattering, &self.tone);
        let (transparent, background) = (&self.transparent, &self.background);
        let (decals, decal_records_at) = (&self.decals, self.decal_records_at);
        let (redraws, redraw_records_at) = (&self.redraws, self.redraw_records_at);
        let particles = &self.particles;
        let vertex_draws = self.settings.vertex_draws();
        let light_textures = &self.light_textures;
        // A view leaves out the objects whose maps show a target that is not ready for it.
        let settings = &self.settings;
        let hidden_in = |view: ViewId| {
            let hidden_targets = settings.hidden_targets(view);
            move |group| {
                hidden_targets != 0
                    && settings.textures().group_pass_views(group) & hidden_targets != 0
            }
        };
        let never = |_| false;
        let motion_draws = motion_on && self.motion.draws();
        let (motion_state, motion_moving, skins) =
            (&mut self.motion, &self.motion_moving, &self.skins);
        let motion_group = ids::motion_frame_group(input.parity(), self.streamed_slot.slot());
        // The scene group that each view's blended draws bind for a custom material that reads the
        // scene's depth, and the blank group that a draw before the copy exists binds.
        let scene_blank = self.graph.material_scene_blank();
        let mut scene_groups = [0u32; MAX_VIEWS];
        for (index, group) in scene_groups.iter_mut().enumerate() {
            *group = self.graph.material_scene_group(ViewId::from_index(index));
        }
        let cloud_views = self.graph.cloud_views();
        let history_of = |view: ViewId| cloud_views.iter().position(|&kept| kept == Some(view));
        // A cascade or a tile that does not draw keeps its depth: its render pass is left out.
        let skips = |role: Role| match role {
            Role::Shadow(view) | Role::ShadowTint(view) if view.tile_index().is_some() => {
                tile_culling.frame(view).is_none()
            }
            Role::Shadow(view) | Role::ShadowTint(view) => cascade_culling.frame(view).is_none(),
            Role::Pick | Role::PickResolve => pick_frame.is_none(),
            Role::Clouds(step) => !background.clouds_march(usize::from(step / 2)),
            _ => false,
        };
        let (pick_pipeline, pick_group) = self.pick.resolve_draw();
        let pick_pixel = pick_frame.map(|(_, pixel)| pixel);
        let tint_on = self.shadow_tint_on;
        self.graph.record(
            list,
            |view| settings.clear_color_of(view),
            skips,
            |list, role| match role {
                Role::Opaque(view) if culling.frame(view).is_some() => {
                    let backdrop = settings.draws_background(view);
                    let slot = opaque.frame_slot(view);
                    let light_slot = light_textures.slot(view);
                    let group = ids::frame_group(view) + light_slot;
                    if backdrop {
                        let history = history_of(view);
                        background.record(list, group, &[slot, slot], Place::First, history)?;
                    }
                    let starts = culling.culled(frame, view).bucket_starts();
                    let shading = if settings.draws_alone(view) {
                        Shading::Alone { light_slot }
                    } else {
                        Shading::Lit { light_slot }
                    };
                    let hidden = hidden_in(view);
                    // The opaque pass runs before the copy of its depth, so a material that reads
                    // the depth binds the blank texel here and the copy in the transparent pass.
                    opaque.record(
                        list,
                        arena,
                        view,
                        starts,
                        layout,
                        meshes,
                        shading,
                        &hidden,
                        culling.patch_view(frame, view),
                        scene_blank,
                        tint_on,
                    )?;
                    if backdrop {
                        let history = history_of(view);
                        background.record(list, group, &[slot, slot], Place::Last, history)?;
                    }
                    Ok(())
                }
                Role::Prepass(view) if culling.frame(view).is_some() => {
                    let starts = culling.culled(frame, view).bucket_starts();
                    let shading = Shading::Prepass {
                        light_slot: light_textures.slot(view),
                    };
                    let hidden = hidden_in(view);
                    opaque.record(
                        list,
                        arena,
                        view,
                        starts,
                        layout,
                        meshes,
                        shading,
                        &hidden,
                        culling.patch_view(frame, view),
                        0,
                        false,
                    )
                }
                Role::Shadow(view) if cascade_culling.frame(view).is_some() => {
                    let starts = cascade_culling.culled(frame, view).bucket_starts();
                    let shading = Shading::Depth;
                    cascade_draws.record(
                        list,
                        arena,
                        view,
                        starts,
                        casters,
                        meshes,
                        shading,
                        &never,
                        cascade_culling.patch_view(frame, view),
                        0,
                        false,
                    )
                }
                Role::Shadow(view) if tile_culling.frame(view).is_some() => {
                    let starts = tile_culling.culled(frame, view).bucket_starts();
                    let shading = Shading::Tile;
                    tile_draws.record(
                        list,
                        arena,
                        view,
                        starts,
                        casters,
                        meshes,
                        shading,
                        &never,
                        tile_culling.patch_view(frame, view),
                        0,
                        false,
                    )
                }
                Role::ShadowTint(view) if cascade_culling.frame(view).is_some() => {
                    let starts = cascade_culling.culled(frame, view).bucket_starts();
                    cascade_draws.record(
                        list,
                        arena,
                        view,
                        starts,
                        casters,
                        meshes,
                        Shading::Tint,
                        &never,
                        cascade_culling.patch_view(frame, view),
                        0,
                        false,
                    )
                }
                Role::ShadowTint(view) if tile_culling.frame(view).is_some() => {
                    let starts = tile_culling.culled(frame, view).bucket_starts();
                    tile_draws.record(
                        list,
                        arena,
                        view,
                        starts,
                        casters,
                        meshes,
                        Shading::Tint,
                        &never,
                        tile_culling.patch_view(frame, view),
                        0,
                        false,
                    )
                }
                Role::OutlineMask
                    if outline_culling.frame(ViewId::OUTLINE).is_some()
                        || tone_culling.frame(ViewId::TONE).is_some() =>
                {
                    if outline_culling.frame(ViewId::OUTLINE).is_some() {
                        let view = ViewId::OUTLINE;
                        let starts = outline_culling.culled(frame, view).bucket_starts();
                        outline_draws.record(
                            list,
                            arena,
                            view,
                            starts,
                            outlined,
                            meshes,
                            Shading::Depth,
                            &never,
                            PatchView::NONE,
                            0,
                            false,
                        )?;
                    }
                    // The tone view shares the mask pass, into the mask's blue channel.
                    if tone_culling.frame(ViewId::TONE).is_some() {
                        let view = ViewId::TONE;
                        let starts = tone_culling.culled(frame, view).bucket_starts();
                        tone_draws.record(
                            list,
                            arena,
                            view,
                            starts,
                            toned,
                            meshes,
                            Shading::Depth,
                            &never,
                            PatchView::NONE,
                            0,
                            false,
                        )?;
                    }
                    Ok(())
                }
                Role::SkinLight if skin_culling.frame(ViewId::SUBSURFACE).is_some() => {
                    let view = ViewId::SUBSURFACE;
                    let starts = skin_culling.culled(frame, view).bucket_starts();
                    let shading = Shading::Lit {
                        light_slot: light_textures.slot(ViewId::CAMERA),
                    };
                    let hidden = hidden_in(ViewId::CAMERA);
                    skin_draws.record(
                        list,
                        arena,
                        view,
                        starts,
                        scattering,
                        meshes,
                        shading,
                        &hidden,
                        PatchView::NONE,
                        scene_blank,
                        false,
                    )
                }
                Role::Transparent(view) if culling.frame(view).is_some() => {
                    let rows = SortedRows::transparent(view, blended_layer, single_layer, copied);
                    let at = opaque.sorted_records_at(view, layout);
                    let draws = ids::draws_group(view);
                    let light_slot = light_textures.slot(view);
                    let scene = scene_groups.get(view.index()).copied().unwrap_or(0);
                    let bind = |list: &mut DrawList| {
                        opaque.bind_view(list, view, light_slot, scene, false)
                    };
                    let hidden = hidden_in(view);
                    let index = view.index();
                    transparent.record(
                        list,
                        arena,
                        index,
                        rows,
                        draws,
                        at,
                        meshes,
                        &bind,
                        &hidden,
                        (particles, opaque.frame_slot(view)),
                        vertex_draws,
                    )
                }
                Role::Decals if culling.frame(ViewId::CAMERA).is_some() => {
                    let view = ViewId::CAMERA;
                    let at = opaque.sorted_records_at(view, layout) + decal_records_at;
                    let draws = ids::draws_group(view);
                    let light_slot = light_textures.slot(view);
                    let bind = |list: &mut DrawList| {
                        opaque.bind_view(list, view, light_slot, 0, false)?;
                        let group = SHARED.decal_depth_group;
                        list.push(Op::SetBindGroup, &[DECAL_DEPTH_INDEX, group, 0])?;
                        Ok(())
                    };
                    let hidden = hidden_in(view);
                    decals.record(
                        list,
                        arena,
                        0,
                        SortedRows::All,
                        draws,
                        at,
                        meshes,
                        &bind,
                        &hidden,
                        (particles, opaque.frame_slot(view)),
                        vertex_draws,
                    )
                }
                Role::Overlays => overlay.record(
                    list,
                    over,
                    settings,
                    meshes,
                    light_textures.slot(ViewId::CAMERA),
                    scene_blank,
                    particles,
                    vertex_draws,
                ),
                Role::DecalRedraw if culling.frame(ViewId::CAMERA).is_some() => {
                    let view = ViewId::CAMERA;
                    let at = opaque.sorted_records_at(view, layout) + redraw_records_at;
                    let draws = ids::draws_group(view);
                    let light_slot = light_textures.slot(view);
                    // The redraw runs before the copy of the opaque depth, so a material that reads
                    // the depth binds the blank texel.
                    let bind = |list: &mut DrawList| {
                        opaque.bind_view(list, view, light_slot, scene_blank, tint_on)
                    };
                    let hidden = hidden_in(view);
                    redraws.record(
                        list,
                        arena,
                        0,
                        SortedRows::All,
                        draws,
                        at,
                        meshes,
                        &bind,
                        &hidden,
                        (particles, opaque.frame_slot(view)),
                        vertex_draws,
                    )
                }
                Role::Pick if culling.frame(ViewId::CAMERA).is_some() => {
                    // One pixel is all the frame reads, so the pass shades no other.
                    if let Some((x, y)) = pick_pixel {
                        list.push(Op::SetScissor, &[x, y, 1, 1])?;
                    }
                    let view = ViewId::CAMERA;
                    let starts = culling.culled(frame, view).bucket_starts();
                    let hidden = hidden_in(view);
                    opaque.record(
                        list,
                        arena,
                        view,
                        starts,
                        layout,
                        meshes,
                        Shading::Pick,
                        &hidden,
                        culling.patch_view(frame, view),
                        0,
                        false,
                    )
                }
                Role::PickResolve => draw_triangle(list, pick_pipeline, pick_group),
                Role::DebugLines => {
                    let slot = opaque.frame_slot(ViewId::CAMERA);
                    let group =
                        ids::frame_group(ViewId::CAMERA) + light_textures.slot(ViewId::CAMERA);
                    lines.record(list, group, &[slot, slot])
                }
                Role::Motion if motion_draws && culling.frame(ViewId::CAMERA).is_some() => {
                    let starts = culling.culled(frame, ViewId::CAMERA).bucket_starts();
                    let moving = motion_moving.as_slice();
                    opaque.record_motion(
                        list,
                        arena,
                        starts,
                        layout,
                        meshes,
                        motion_group,
                        moving,
                        culling.patch_view(frame, ViewId::CAMERA),
                    )
                }
                Role::Step(step, pass) => {
                    let view = ViewId::CAMERA;
                    let light_slot = light_textures.slot(view);
                    let Some(rows) = step.surfaces(pass) else {
                        // The pass reads the scene's lights or the camera's frame values.
                        let slot = opaque.frame_slot(view);
                        let group = ids::frame_group(view) + light_slot;
                        return bind_frame_group(list, group, &[slot, slot]);
                    };
                    if culling.frame(view).is_none() {
                        return Ok(());
                    }
                    let at = opaque.sorted_records_at(view, layout);
                    // The weighted and moment layers draw no custom material, so they bind no scene
                    // group. The one-sample layer draws after the copy of the opaque depth, which
                    // its surfaces read as the camera's transparent pass's do.
                    let scene = if rows == SortedRows::Single {
                        scene_groups[view.index()]
                    } else {
                        0
                    };
                    let bind = |list: &mut DrawList| {
                        if rows == SortedRows::MomentColour {
                            opaque.bind_moment_view(list, view, light_slot)
                        } else {
                            opaque.bind_view(list, view, light_slot, scene, false)
                        }
                    };
                    let hidden = hidden_in(view);
                    transparent.record(
                        list,
                        arena,
                        view.index(),
                        rows,
                        ids::draws_group(view),
                        at,
                        meshes,
                        &bind,
                        &hidden,
                        (particles, opaque.frame_slot(view)),
                        vertex_draws,
                    )
                }
                Role::Clouds(step) => {
                    let place = usize::from(step / 2);
                    let view = cloud_views[place].unwrap_or(ViewId::CAMERA);
                    let slot = opaque.frame_slot(view);
                    let group = ids::frame_group(view) + light_textures.slot(view);
                    background.record_cloud_step(list, place, group, &[slot, slot])
                }
                _ => Ok(()),
            },
            // The CPU path draws every count that the page sets, so no count waits for a pass.
            |_| Ok(()),
            // WebGL2 has no compute pass, so it converts no rows between the compute steps and the
            // render steps: its adapter fills an instance batch on the CPU.
            |_| Ok(()),
            |list| {
                if motion_on {
                    motion_state.finish(list, input.parity(), skins)?;
                }
                Ok(())
            },
        )?;
        if let Some((request, pixel)) = pick_frame
            && let Some(texture) = self.graph.pick_result_texture()
        {
            let buffer = SHARED.pick.buffers + request.ring;
            crate::pick::record_readback(
                list,
                &request,
                pixel,
                input.canvas,
                texture,
                buffer,
                true,
            )?;
            self.settings.take_pick();
        }
        // A read of a compute pass's region copies it once the pass's runs have finished, in a
        // frame that draws: a frame that loads only runs no pass, so the read waits. The
        // target stores its texels in the order that the compute form numbers them, the fragment
        // form included, so a copy of a region starts at the region's own row.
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
                SHARED.pass_reads + read.ring,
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
        Ok(rebuilt)
    }
}

/// The sorted passes that the camera's view prepares after its opaque draws: its blended rows, then
/// its decals and the rows that draw again after them, each pass with the layout it reads and, for
/// the camera's own passes, where their records start after the blended rows' records.
struct SortedPasses<'a> {
    settings: &'a SceneSettings,
    transparent: (&'a mut Transparent, &'a SortedLayout),
    camera: [(&'a mut Transparent, &'a SortedLayout, u32); 2],
}

/// What the uploads of one frame's views share: the frame's number, whether a settled view holds
/// its uniform slot to its parity's, and the streamed texture's ring slot.
#[derive(Clone, Copy)]
struct UploadFrame {
    frame: u32,
    hold_uniforms: bool,
    streamed: u32,
}

/// Uploads, for each of the first `count` views of `culling` that the frame draws, its index list
/// when it changed, and its frame uniform and draw records, from the views' culling output and the
/// draws of `layout`. Every view reads the streamed texture of ring slot `streamed`. With `sorted`,
/// each view also prepares its transparent pass's draws of the sorted rows, which follow the opaque
/// ones in its index list, and uploads their records with a new list; the camera's decals and
/// redrawn rows follow its blended rows in the same way.
fn upload_views(
    list: &mut DrawList,
    arena: &mut UploadArena,
    (culling, draws, layout): (&mut Culling, &mut Opaque, &Layout),
    mut sorted: Option<SortedPasses>,
    count: usize,
    upload_frame: UploadFrame,
) -> Result<(), RecordError> {
    let UploadFrame {
        frame,
        hold_uniforms,
        streamed,
    } = upload_frame;
    for k in 0..count {
        let view = culling.view(k);
        let Some(values) = culling.frame(view).copied() else {
            continue;
        };
        let (listed, new_list) = culling.upload(list, view, frame)?;
        let starts = culling.culled(frame, view).bucket_starts();
        let upload = ViewUpload {
            frame,
            hold_uniforms,
            values: &values,
            offsets: culling.offsets(view),
            streamed,
            listed,
            new_list,
            starts,
            patches: culling.patch_view(frame, view),
        };
        draws.upload(list, arena, view, upload, layout)?;
        let Some(SortedPasses {
            settings,
            transparent: (transparent, transparent_layout),
            camera,
        }) = sorted.as_mut()
        else {
            continue;
        };
        let mut first = starts.last().copied().unwrap_or(0);
        transparent.prepare(k, culling.sorted(view), transparent_layout, settings, first);
        let sorted_at = draws.sorted_records_at(view, layout);
        if new_list {
            transparent.upload(list, arena, k, ids::draws(view), sorted_at)?;
        }
        if view != ViewId::CAMERA {
            continue;
        }
        first += culling.sorted(view).items().len() as u32;
        for ((pass, pass_layout, records_at), rows) in camera
            .iter_mut()
            .zip([culling.decals(view), culling.redraws(view)])
        {
            pass.prepare(0, rows, pass_layout, settings, first);
            if new_list {
                pass.upload(list, arena, 0, ids::draws(view), sorted_at + *records_at)?;
            }
            first += rows.items().len() as u32;
        }
    }
    Ok(())
}

impl CpuCulledRenderer {
    /// Tells the graph which pass targets the shadow, motion and pick passes' materials sample,
    /// so each of those passes reads them and runs after the pass that writes them.
    fn sync_drawn_views(&mut self) {
        self.graph.set_drawn_views(DrawnViews {
            casters: self.casters.material_views,
            motion: self.layout.material_views,
            pick: self.layout.pick_views,
        });
    }
}

impl FrameBuilder for CpuCulledRenderer {
    fn pipeline_lost(&mut self, id: u32) {
        self.pipelines.lose(id);
    }

    fn account(&self, register: &mut null3d_core::memory::MemoryRegister) {
        let mut layouts = null3d_core::memory::MemoryUse::default();
        for layout in [&self.layout, &self.outlined, &self.scattering, &self.tone] {
            layout.account(&mut layouts);
        }
        for culling in self.cullings() {
            culling.account(&mut layouts);
        }
        layouts.add(self.cull_space.memory_use());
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
        max_sources(self.config.max_texture_size)
    }

    fn reserve_sources(&mut self, sources: u32, added: &AddedRows) -> Result<(), TryReserveError> {
        let words = self
            .words_ahead
            .iter()
            .fold(self.words_of(added), |sum, (_, words)| sum.and(words));
        // Nothing holds what is checked here, so the lists and the rows that the caller makes count
        // together: each view's lists grow only in the frame that culls into them. Each view may see
        // every new row beside what it lists now.
        let mut blocks = [(0, 0); VIEW_KINDS + 1];
        // No array of the rows takes more than a quarter of them.
        blocks[VIEW_KINDS] = (4, added.bytes.div_ceil(4) as usize);
        let layouts = [
            &self.layout,
            &self.casters,
            &self.casters,
            &self.outlined,
            &self.scattering,
            &self.tone,
        ];
        let mut most = sources;
        for (k, (culling, layout)) in self.cullings().into_iter().zip(layouts).enumerate() {
            let (views, ahead) = if k == 0 {
                (self.settings.views().len(), words.scene)
            } else {
                (0, words.others)
            };
            let needed = layout.room.rows.saturating_add(ahead).max(sources);
            let (short, longest) = culling.short_lists(ahead, needed, views);
            if short > 0 {
                most = most.max(needed);
            }
            blocks[k] = (short, longest * size_of::<u32>());
        }
        self.cull_space.try_reserve(most, 0, 0, 0)?;
        keep_blocks(&blocks)
    }

    fn note_added(&mut self, batch: Handle, added: &AddedRows) {
        let words = self.words_of(added);
        self.words_ahead.push((batch, words));
    }

    fn note_removed(&mut self, batch: Handle) {
        self.words_ahead.retain(|&(id, _)| id != batch);
    }

    fn cull(&mut self, input: &FrameInput<'_>) -> Result<(), RecordError> {
        self.pipelines
            .set_builds_ahead(self.settings.builds_ahead());
        // The capture views of a probe that captures in this frame cull with the others.
        self.settings.prepare_probe_capture(input.frame);
        // A view's turn moves on before the frame culls it: the objects it draws are the ones its
        // cadence gives this frame, not the turn that the frame before saw.
        let (scene, parity, canvas, scale) = (
            input.scene,
            input.parity(),
            input.canvas,
            input.render_scale,
        );
        self.settings.follow_tints(input, &mut self.tiles);
        self.settings
            .pace_views(scene, parity, canvas, scale, input.draws);
        self.settings.fit_shadow_memory(input, &mut self.tiles);
        self.shadow = self.settings.shadow_frame(input, &self.casters.shapes);
        let camera = self
            .settings
            .view_frame(ViewId::CAMERA, scene, parity, canvas, scale);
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
            self.shadow.and_then(|shadow| shadow.hero),
        )?;
        // Receivers read the shadow maps while the sun or a point or spot light casts shadows, and
        // casters draw into the passes of each.
        let cascades = self.settings.cascade_depth().targets();
        let tint_on = self.settings.materials().any_tints()
            && (self.shadow.is_some() || self.tiles.shape().is_some());
        self.shadow_tint_on = tint_on;
        self.tiles.set_tint(tint_on);
        let shadows = CasterPasses {
            cascades: self
                .shadow
                .is_some()
                .then(|| self.with_draw_index(cascades)),
            tiles: (self.tiles.shape().is_some())
                .then(|| self.with_draw_index(shadow_tiles::TARGETS)),
            tint: tint_on.then(|| self.with_draw_index(shadows::TINT_TARGETS)),
            // WebGL2 cannot copy the still casters' depth into the shadow map.
            keeps_still: false,
        };
        let outlines = self.settings.outline().is_some();
        let scatters = self.settings.holds_scattering();
        // The tone mask only matters on the path whose final pass applies the tone curve. The
        // 8-bit path applies the flag in each material's shader.
        let tones = self.settings.any_keeps_display_color() && self.graph.hdr_color();
        let motion = self.settings.motion_wanted();
        // Ambient occlusion and the sun's contact shadows read the depth prepass's depth, so
        // turning them on or off can switch the prepass, whose pipelines the layout holds.
        let settings = &self.settings;
        self.graph.set_depth_prepass(settings.depth_prepass());
        let screen = ScreenInput {
            canvas,
            scene,
            parity,
            capsules: !input.capsules.is_empty(),
            camera: camera.as_ref(),
            reflects: !tint_on,
        };
        self.graph.set_screen(settings, &screen);
        // A pick that waits declares the pick's passes, and builds the layout again with their
        // pipelines, so the frame draws them with the camera's culling. The passes stay declared
        // for a few frames after a read, while its copy may still wait.
        let requested = settings.picking();
        let picking = self.pick.declares(requested);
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
            self.skins
                .open_when_built(&self.pipelines, waiting, input.pipelines_built);
        let particles_changed = self.settings.particles_mut().take_changed();
        let objects_switched = self.settings.step_objects(
            shadows.any(),
            at_once,
            lost,
            &self.pipelines,
            input.pipelines_built,
        );
        let wanted = LayoutWanted {
            outlines,
            scatters,
            tones,
            motion,
        };
        let objects_changed = particles_changed
            || objects_switched
            || input.structure_changed
            || !self.layout.built
            || shadows != self.layouts_shadowed
            || outlines != self.layouts_outlined
            || scatters != self.layouts_scattered
            || tones != self.layouts_toned
            || motion != self.layouts_moving
            || lost
            || self.redraws_wanted() != self.redraws_built
            || picking != self.layouts_picked
            || skinned_appear
            || self.pieces_switched;
        if objects_changed || builds_switched || self.settings.object_shading.asks() {
            self.settings.listed_builds(input.frame, !objects_changed);
            if self.settings.object_shading.waits() {
                self.settings.object_shading.list(&mut self.pipelines);
                let listed = self.rebuild_layout(input, shadows, wanted, picking);
                self.settings.object_shading.listed(&mut self.pipelines);
                listed?;
            }
            self.rebuild_layout(input, shadows, wanted, picking)?;
        }
        self.add_culled_views()?;
        self.cells.update(input);
        self.sorted
            .gather(input.scene, input.batches, input.parity())
            .map_err(out_of_memory)?;
        self.decal_layout
            .gather(input.scene, input.batches, input.parity())
            .map_err(out_of_memory)?;
        let shown = self.settings.views()[ViewId::CAMERA.index()].layers();
        self.redraw_layout
            .set_layer_filter(self.settings.decal_skipped_layers(), shown);
        self.redraw_layout
            .gather(input.scene, input.batches, input.parity())
            .map_err(out_of_memory)?;
        self.make_lists(input.frame)?;
        let (settings, cells, sorted) = (&self.settings, &self.cells, &self.sorted);
        let (decal_layout, redraw_layout) = (&self.decal_layout, &self.redraw_layout);
        self.culling
            .cull(
                input,
                &self.layout,
                &mut self.clusters,
                cells,
                &|view| {
                    settings
                        .view_draws(view)
                        .then(|| settings.view_frame(view, scene, parity, canvas, scale))
                        .flatten()
                },
                &|view| settings.level_view(view, canvas),
                Some((sorted, decal_layout, redraw_layout)),
                Some(settings.patches()),
                Some(cull::Occlusion {
                    occluders: &mut self.occluders,
                    meshes: settings.meshes(),
                    materials: settings.materials(),
                    override_material: settings.override_material(),
                }),
                &mut self.cull_space,
            )
            .map_err(out_of_memory)?;
        self.lights
            .set_area_light_cap(self.settings.area_light_cap());
        let main = self.culling.frame(ViewId::CAMERA).map(|frame| frame.camera);
        let exposure = self.settings.drawn_output().exposure;
        for index in 0..self.settings.views().len() {
            let view = ViewId::from_index(index);
            if let Some(frame) = self.culling.frame_mut(view) {
                if let Some(main) = &main {
                    frame.set_shadow_origin(main);
                }
                self.lights
                    .assign(view, frame, input, exposure, &self.tiles);
            }
        }
        // Each shadow view picks its casters' levels and patches in its own texels, and the outline
        // view picks the camera's own.
        let camera_rule = self.settings.level_view(ViewId::CAMERA, canvas);
        // The cascades skip the cells out of their view too: the casters' layout gives every other
        // object no bucket, so the scene's cell order serves it.
        let shadow = self.shadow.as_ref();
        let tiles = &self.tiles;
        let shadow_rule = |view: ViewId| {
            settings
                .shadow_rule(view, shadow, tiles, canvas)
                .unwrap_or_default()
        };
        self.cascade_culling
            .cull(
                input,
                &self.casters,
                &mut self.clusters,
                cells,
                &|view| {
                    let cascade = view.cascade_index()?;
                    let shadow = shadow.filter(|s| s.draws(cascade))?;
                    Some(shadow.view_frame(cascade))
                },
                &shadow_rule,
                None,
                Some(settings.patches()),
                None,
                &mut self.cull_space,
            )
            .map_err(out_of_memory)?;
        self.tile_culling
            .cull(
                input,
                &self.casters,
                &mut self.clusters,
                cells,
                &|view| tiles.frame(view.tile_index()?).copied(),
                &shadow_rule,
                None,
                Some(settings.patches()),
                None,
                &mut self.cull_space,
            )
            .map_err(out_of_memory)?;
        // The outline view sees what the camera's view sees, while some object is outlined. It
        // skips no object behind the blockers, as the hidden line shows outlined objects through
        // them.
        let camera = self.culling.frame(ViewId::CAMERA).copied();
        let outlines = !self.outlined.buckets.is_empty();
        self.outline_culling
            .cull(
                input,
                &self.outlined,
                &mut self.clusters,
                cells,
                &|_| camera.filter(|_| outlines),
                &|_| camera_rule,
                None,
                None,
                None,
                &mut self.cull_space,
            )
            .map_err(out_of_memory)?;
        // The subsurface view sees what the camera's view sees, while some object's material has a
        // scatter radius.
        let scatters = !self.scattering.buckets.is_empty();
        self.skin_culling
            .cull(
                input,
                &self.scattering,
                &mut self.clusters,
                cells,
                &|_| camera.filter(|_| scatters),
                &|_| camera_rule,
                None,
                None,
                None,
                &mut self.cull_space,
            )
            .map_err(out_of_memory)?;
        // The tone view sees what the camera's view sees, while some object's material keeps its
        // display color.
        let tones = !self.tone.buckets.is_empty();
        self.tone_culling
            .cull(
                input,
                &self.tone,
                &mut self.clusters,
                cells,
                &|_| camera.filter(|_| tones),
                &|_| camera_rule,
                None,
                None,
                None,
                &mut self.cull_space,
            )
            .map_err(out_of_memory)?;
        // The check of what pieces cull reads the camera's counts of this frame, and a change of a
        // mesh's mode rebuilds the layouts in the next frame.
        let check = self.settings.meshes_mut().piece_check_mut();
        for count in self.culling.piece_counts() {
            check.count(count.mesh, input.frame, count.would, count.drawn);
        }
        self.pieces_switched = check.step(input.frame);
        // The staged levels' watches read the levels that the camera's view picked, and the staged
        // bands' watches read the bands of patches that it drew.
        if self.settings.watches_stages() {
            let cull = self.culling.culled_in(input.frame, ViewId::CAMERA);
            self.layout.note_stage_picks(
                cull,
                self.settings.stage_watches_mut(),
                u64::from(input.frame),
            );
            let frame = self.culling.frame(ViewId::CAMERA);
            let rule = self.settings.level_view(ViewId::CAMERA, canvas);
            let offsets = self.culling.offsets(ViewId::CAMERA);
            let layout = &self.layout;
            let drawn = |mesh: u32| {
                layout
                    .cluster_buckets
                    .iter()
                    .any(|cluster| cluster.mesh == mesh)
            };
            if let Some(frame) = frame {
                self.settings.note_stage_bands(
                    input.scene,
                    parity,
                    &crate::patches::BandView {
                        view: frame,
                        rule,
                        offsets: offsets.as_slice(),
                        frame: u64::from(input.frame),
                    },
                    drawn,
                );
            }
        }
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
        let forecast = self.upload_bound()
            + LinesPass::upload_bytes(&input.lines)
            + if self.settings.capsule_strength() > 0.0 {
                input.capsules.upload_bytes()
            } else {
                0
            };
        let active = crate::frame::active_sources(input);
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
        let result = match self.lists.take_overlays(input.frame) {
            Ok(mut over) => {
                let result = self.record_into(input, &mut list, &mut arena, &mut over);
                self.lists.restore_overlays(input.frame, over);
                result
            }
            Err(error) => Err(error),
        };
        // A failed frame stores the forecast of the state it leaves, which is the state the next
        // frame forecasts from.
        let halted_forecast = if result.is_err() {
            self.upload_bound()
                + LinesPass::upload_bytes(&input.lines)
                + if self.settings.capsule_strength() > 0.0 {
                    input.capsules.upload_bytes()
                } else {
                    0
                }
        } else {
            forecast
        };
        self.pipelines.note_list(input.frame, &list);
        let mut marks = StillMarks::of(input, &self.settings, &self.graph, &self.pipelines);
        marks.settled &= !self.meshes.lent();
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

    fn overlays_changed(&self) -> bool {
        self.lists.overlays_changed()
    }

    fn visible_entries(&self, frame: u32) -> Option<u32> {
        Some(self.culling.visible_entries(frame))
    }

    fn occluded_entries(&self, frame: u32) -> Option<u32> {
        Some(self.culling.occluded_entries(frame))
    }

    fn patch_ranges(&self, frame: u32) -> Option<u32> {
        Some(
            self.culling.patch_ranges(frame)
                + self.cascade_culling.patch_ranges(frame)
                + self.tile_culling.patch_ranges(frame),
        )
    }

    fn set_software_occlusion(&mut self, on: bool) {
        self.occluders.set_on(on);
    }

    fn set_occlusion_buffer(&mut self, pixels: u32) {
        self.occluders.set_buffer_pixels(pixels);
    }

    fn set_mesh_blocker(
        &mut self,
        mesh: u32,
        blocker: null3d_core::occlusion::BlockerMesh,
    ) -> Result<(), TryReserveError> {
        self.occluders.set_blocker(mesh, blocker)
    }

    fn casts_tile_shadows(&self) -> bool {
        self.tiles.shape().is_some()
    }

    fn pick_covers_scene(&self) -> bool {
        let lost = |id| self.pipelines.lacks(id);
        let drawn = |id| id != 0 && !lost(id);
        self.layout.draws.iter().all(|draw| drawn(draw.pick))
            && !self.pick.lost(lost)
            && self.sorted.is_empty()
    }

    fn pick_target(&self, key: u32) -> Option<(u32, u32)> {
        if key == 0 {
            return None;
        }
        // A streamed row carries a bit above the resident keys, which no resident key reaches.
        let streamed = key & (1 << 31) != 0;
        let row = key & !(1 << 31);
        let layout = &self.layout;
        if !streamed && row < layout.scene_rows {
            return Some((row, u32::MAX));
        }
        let slot = layout
            .batches
            .iter()
            .rev()
            .find(|slot| slot.dynamic == streamed && slot.base <= row)?;
        Some((slot.id.raw(), row - slot.base))
    }

    fn meshes_moved(&mut self, ids: &[u32], moves: &MeshMoves) {
        self.meshes.moved(moves);
        if let Some(first) = moves.morph_texels {
            self.skins.morph_mut().deltas_moved(first);
        }
        self.occluders.forget(ids);
    }

    fn meshes_updated(&mut self, id: u32, positions: bool) {
        self.meshes.updated(self.settings.meshes().updated());
        if positions {
            self.occluders.stop_blocking(id);
        }
    }

    fn mesh_bytes_beside(&self) -> u64 {
        self.skins.morph().delta_bytes()
    }

    fn set_mesh_room(&mut self, bytes: u64) {
        self.meshes.set_room(bytes);
    }

    fn mesh_gpu_bytes(&self) -> u64 {
        self.meshes.gpu_bytes() + self.skins.morph().delta_bytes()
    }

    #[optimize(size)]
    fn reset_gpu(&mut self) {
        self.lists.reset_gpu();
        self.created = false;
        self.bound_environment = SHARED.blank_environment;
        self.bound_probe_grid = SHARED.blank_probe_grid;
        self.bound_probes = None;
        self.probes_listed = false;
        self.background.reset_gpu();
        self.particles.reset_gpu();
        self.physical_sky.reset_gpu();
        self.cloud_shadow.reset_gpu();
        self.cloud_noise_made = false;
        self.graph.reset_gpu();
        self.settings.forget_shadow_maps();
        self.layout.built = false;
        self.meshes.forget();
        self.patch_buffers.clear();
        self.pipelines.forget();
        self.textures.forget_gpu();
        self.culling.forget_gpu();
        self.opaque.forget_gpu();
        self.cascade_culling.forget_gpu();
        self.cascade_draws.forget_gpu();
        self.tile_culling.forget_gpu();
        self.tile_draws.forget_gpu();
        self.outline_culling.forget_gpu();
        self.outline_draws.forget_gpu();
        self.skin_culling.forget_gpu();
        self.skin_draws.forget_gpu();
        self.tone_culling.forget_gpu();
        self.tone_draws.forget_gpu();
        self.overlay.forget_gpu();
        self.pick.reset_gpu();
        self.tiles.forget_gpu();
        self.cascades_held = false;
        self.lines.forget_gpu();
        self.streamed_slot.forget();
        self.lights.forget_gpu();
        self.light_textures.forget_gpu();
        self.skins.forget_gpu();
        self.motion.forget_gpu();
        self.decal_depth_bound = None;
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
        self.clusters.go_stale();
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
        self.graph.screen_plan().reads_last_copy()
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

/// The GPU buffers of one mesh's tree of cluster patches: the made bytes of its index buffer and of
/// its copy of the mesh's vertices, each 0 before it exists or after the GPU replaced it, and the
/// mesh's vertex updates that the copy holds.
#[derive(Clone, Copy, Debug, Default)]
struct PatchBuffers {
    indices: u32,
    vertices: u32,
    updates: u32,
}

/// The trees of cluster patches that the layout's buckets draw, each mesh's tree once, with the
/// mesh's slot.
fn drawn_trees<'a>(
    patches: &'a crate::patches::PatchStorage,
    meshes: &'a MeshStorage,
    clusters: &'a [ClusterBucket],
) -> impl Iterator<
    Item = (
        &'a ClusterBucket,
        &'a crate::patches::PatchTree,
        &'a MeshSlot,
    ),
> + 'a {
    clusters.iter().enumerate().filter_map(move |(k, cluster)| {
        if clusters[..k].iter().any(|other| other.mesh == cluster.mesh) {
            return None;
        }
        let tree = patches.of(cluster.mesh)?;
        Some((cluster, tree, meshes.mesh(cluster.mesh.wrapping_sub(1))?))
    })
}

/// The bytes that [`upload_patches`] sends at most: each drawn tree's 32-bit indices, and the copy
/// of its mesh's vertices where it draws from one, each part's bytes in a copy of its own.
fn patch_upload_bytes(
    patches: &crate::patches::PatchStorage,
    meshes: &MeshStorage,
    clusters: &[ClusterBucket],
) -> usize {
    drawn_trees(patches, meshes, clusters)
        .map(|(cluster, tree, slot)| {
            let vertices: usize = if cluster.own_vertices {
                meshes
                    .part_vertex_ranges(slot)
                    .map(|(_, range)| range.len() + 4)
                    .sum()
            } else {
                0
            };
            tree.indices().len() * 4 + 256 + vertices
        })
        .sum()
}

/// Uploads the tree of cluster patches of each mesh that the layout draws from its tree into GPU
/// buffers of its own, which a view draws its chosen patches from. Each buffer is made at the
/// mesh's id, which no other id takes, and uploaded when it is new or the scene's structure
/// changed, so a replaced tree reaches the GPU. The indices are 32-bit, so they reach every vertex
/// of a mesh that its parts split. Where the mesh's vertices lie in one page, the indices add the
/// mesh's first vertex there, because WebGL2's pages hold several meshes and rebase the mesh's own
/// index list. A mesh whose parts lie in several pages draws its tree from a copy of its parts'
/// vertices, one part after another, which also uploads again after the mesh's vertices change.
fn upload_patches(
    buffers: &mut Vec<PatchBuffers>,
    patches: &crate::patches::PatchStorage,
    meshes: &MeshStorage,
    clusters: &[ClusterBucket],
    list: &mut DrawList,
    arena: &mut UploadArena,
    rebuilt: bool,
) -> Result<(), RecordError> {
    for (cluster, tree, slot) in drawn_trees(patches, meshes, clusters) {
        let mesh = cluster.mesh;
        let at = mesh.wrapping_sub(1) as usize;
        if buffers.len() <= at {
            buffers.resize(at + 1, PatchBuffers::default());
        }
        let made = &mut buffers[at];
        let bytes = (tree.indices().len() * 4) as u32;
        let new_indices = made.indices < bytes;
        if new_indices {
            made.indices = bytes.max(4);
            list.push(
                Op::CreateBuffer,
                &[
                    ids::patch_index(mesh),
                    made.indices,
                    buffer_usage::INDEX | buffer_usage::COPY_DST,
                ],
            )?;
        }
        if new_indices || rebuilt {
            let first_vertex = match meshes.joined_parts(slot) {
                Some(part) if !cluster.own_vertices => part.first_vertex,
                _ => 0,
            };
            let indices = tree.indices();
            arena.write_buffer_with(
                list,
                ids::patch_index(mesh),
                0,
                indices.len() * 4,
                |at, piece| {
                    let words = &indices[at / 4..][..piece.len() / 4];
                    for (bytes, &index) in piece.as_chunks_mut::<4>().0.iter_mut().zip(words) {
                        bytes.copy_from_slice(&(index + first_vertex).to_le_bytes());
                    }
                },
            )?;
        }
        if !cluster.own_vertices {
            continue;
        }
        let bytes: usize = meshes.part_vertices(slot).map(<[u8]>::len).sum();
        let new_vertices = made.vertices < bytes as u32;
        if new_vertices {
            made.vertices = (bytes as u32).max(4);
            list.push(
                Op::CreateBuffer,
                &[
                    ids::patch_vertices(mesh),
                    made.vertices,
                    buffer_usage::VERTEX | buffer_usage::COPY_DST,
                ],
            )?;
        }
        if new_vertices || rebuilt || made.updates != slot.updates {
            made.updates = slot.updates;
            let mut offset = 0;
            for (vertices, range) in meshes.part_vertex_ranges(slot) {
                let len = range.len();
                let runs = vertices.slices(range);
                arena.write_buffer_runs(list, ids::patch_vertices(mesh), offset, len, runs)?;
                offset += len as u32;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::data::RING;
    use super::ids;
    use crate::readback::RING as READ_RING;
    use crate::shared_ids::SHARED;
    use crate::sky_maps::LIGHT_RING;
    use crate::view::{MAX_VIEW_IDS, ViewId};

    #[test]
    fn the_buffers_that_reads_land_in_keep_ids_of_their_own() {
        // A read maps the buffer at its id with the region's bytes, so a view's shorter buffer at
        // that id refuses the map. A frame with many passes makes many views, so the two ranges
        // must not meet at any view.
        let mut reads = Vec::new();
        for ring in 0..READ_RING as u32 {
            reads.push(SHARED.pass_reads + ring);
            reads.push(SHARED.pick.buffers + ring);
        }
        for ring in 0..LIGHT_RING as u32 {
            reads.push(SHARED.sky_light_reads + ring);
        }
        for index in 0..MAX_VIEW_IDS {
            let view = ViewId::from_index(index);
            for id in [ids::frame(view), ids::draws(view)] {
                assert!(
                    !reads.contains(&id),
                    "view {index} takes the buffer id {id}, which a read maps"
                );
            }
        }
    }

    #[test]
    fn the_material_table_holds_as_many_materials_on_every_webgl2_device() {
        // The table's texture holds a row for each material and one for its custom values. It fits
        // the smallest texture that WebGL2 allows, so no device lowers the table's capacity.
        let config = super::CpuCulledConfig::default();
        assert_eq!(config.max_materials, super::sizes::MAX_MATERIALS);
        assert!(config.max_materials * 2 <= config.max_texture_size);
        assert!(super::MATERIAL_TEXELS + super::dfg::SIZE <= config.max_texture_size);
    }

    #[test]
    fn the_pick_group_keeps_an_id_of_its_own() {
        // The pick's resolve binds its group at group 0, and each view binds groups of other
        // layouts. Two groups that share an id hand one pass the other's group.
        let per_view = RING + 1 + RING * RING;
        for index in 0..MAX_VIEW_IDS {
            let view = ViewId::from_index(index);
            let first = ids::frame_group(view);
            for id in first..first + per_view {
                assert_ne!(
                    SHARED.pick.group, id,
                    "the pick's group takes view {index}'s group id {id}"
                );
            }
        }
    }
}

#[cfg(test)]
mod patch_tests {
    use super::*;
    use crate::patches::{PatchStorage, PatchTree};

    /// A mesh of `triangles` separate triangles of the base format, whose vertices each hold
    /// their own number in their first word.
    fn triangles(triangles: u32) -> crate::geometry::Geometry {
        let stride = null3d_gpu::drawlist::vertex::stride(0) as usize;
        let count = triangles as usize * 3;
        let mut vertices = vec![0; count * stride];
        for v in 0..count {
            vertices[v * stride..v * stride + 4].copy_from_slice(&(v as u32).to_le_bytes());
        }
        crate::geometry::Geometry {
            format: 0,
            vertices,
            indices: (0..count as u32).collect(),
        }
    }

    /// A tree of one patch over `indices`, which name the mesh's own vertices, in the order of its
    /// parts' vertices, as the engine stores it.
    fn tree_over(meshes: &MeshStorage, index: u32, indices: &[u32]) -> PatchTree {
        let mut indices = indices.to_vec();
        let vertices = meshes.to_part_order(index, &mut indices);
        PatchTree::new(
            indices,
            vec![[0.0, 0.0, 0.0, 1.0]],
            vec![[0, 3, 0, 0]],
            0,
            vertices,
        )
        .unwrap()
    }

    /// The frame's commands for the tree of the mesh at `index`, drawn by one bucket.
    fn upload(
        buffers: &mut Vec<PatchBuffers>,
        meshes: &MeshStorage,
        patches: &PatchStorage,
        index: u32,
        rebuilt: bool,
        arena: &mut UploadArena,
    ) -> Vec<(Op, Vec<u32>)> {
        let slot = meshes.mesh(index).unwrap();
        let cluster = ClusterBucket {
            bucket: 0,
            mesh: index + 1,
            object: 0,
            own_vertices: meshes.joined_parts(slot).is_none(),
        };
        let mut list = DrawList::with_capacity(256);
        arena.begin_frame().unwrap();
        upload_patches(
            buffers,
            patches,
            meshes,
            &[cluster],
            &mut list,
            arena,
            rebuilt,
        )
        .unwrap();
        null3d_gpu::drawlist::decode(list.words())
            .map(|command| {
                let command = command.unwrap();
                (command.op, command.operands.to_vec())
            })
            .collect()
    }

    /// The `k`th 32-bit word that the frame copied.
    fn word(arena: &UploadArena, k: usize) -> u32 {
        let bytes = arena.bytes();
        u32::from_le_bytes(bytes[4 * k..4 * k + 4].try_into().unwrap())
    }

    /// A page holds several meshes and rebases their indices, so a tree's own indices add the
    /// mesh's first vertex in the page. Without that, a tree whose mesh follows another in the page
    /// would draw the other mesh's vertices.
    #[test]
    fn a_trees_indices_add_the_meshs_first_vertex_in_its_page() {
        let mut meshes = MeshStorage::new(Packing::Pages);
        meshes.add(&triangles(2)).unwrap();
        let index = meshes.add(&triangles(2)).unwrap();
        let slot = meshes.mesh(index).unwrap();
        let first_vertex = meshes.parts(slot, false)[0].first_vertex;
        assert!(first_vertex > 0, "the second mesh starts after the first");
        let mut patches = PatchStorage::default();
        patches.set(index + 1, Some(tree_over(&meshes, index, &[0, 1, 2])));
        let mut arena = UploadArena::default();
        let commands = upload(&mut Vec::new(), &meshes, &patches, index, true, &mut arena);
        assert!(
            commands
                .iter()
                .any(|(op, o)| *op == Op::WriteBuffer && o[0] == ids::patch_index(index + 1)),
            "the tree's indices are written"
        );
        // The list names the arena's address, not an offset. The tree's indices are its only push,
        // as 32-bit words.
        assert_eq!(
            [word(&arena, 0), word(&arena, 1), word(&arena, 2)],
            [first_vertex, first_vertex + 1, first_vertex + 2]
        );
    }

    /// A mesh whose parts lie in several pages draws its tree from a copy of its parts' vertices,
    /// one part after another, which its 32-bit indices name from the copy's start. The copy goes
    /// up again after the mesh's vertices change, and not on a frame that changed nothing.
    #[test]
    fn a_split_meshs_tree_draws_from_a_copy_of_its_parts_vertices() {
        let mut meshes = MeshStorage::new(Packing::Pages);
        let index = meshes.add(&triangles(30_000)).unwrap();
        let slot = *meshes.mesh(index).unwrap();
        assert!(meshes.parts(&slot, false).len() > 1);
        let mesh = index + 1;
        // The patch names the mesh's last triangle, whose vertices only the last part holds.
        let last = 30_000 * 3 - 3;
        let mut patches = PatchStorage::default();
        patches.set(
            mesh,
            Some(tree_over(&meshes, index, &[last, last + 1, last + 2])),
        );
        let mut buffers = Vec::new();
        let mut arena = UploadArena::default();
        let commands = upload(&mut buffers, &meshes, &patches, index, true, &mut arena);
        let stride = null3d_gpu::drawlist::vertex::stride(0);
        let copy: u32 = meshes
            .part_vertices(&slot)
            .map(|bytes| bytes.len() as u32)
            .sum();
        assert_eq!(
            copy,
            slot.vertex_count * stride,
            "the parts copy no vertex twice"
        );
        assert!(
            commands
                .iter()
                .any(|(op, o)| *op == Op::CreateBuffer
                    && o[..2] == [ids::patch_vertices(mesh), copy])
        );
        let writes: Vec<&Vec<u32>> = commands
            .iter()
            .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == ids::patch_vertices(mesh))
            .map(|(_, o)| o)
            .collect();
        // The writes cover the copy in order, each from one ordinary block of the arena.
        let mut next = 0;
        for o in &writes {
            assert_eq!(o[1], next, "the writes leave no gap");
            assert!(o[3] as usize <= crate::frame::UPLOAD_BLOCK);
            next += o[3];
        }
        assert_eq!(next, copy);
        assert!(writes.len() >= meshes.parts(&slot, false).len());
        // Each index names the copy's vertex that holds the mesh's own vertex.
        let copied: Vec<u8> = meshes.part_vertices(&slot).flatten().copied().collect();
        for k in 0..3 {
            let at = (word(&arena, k) * stride) as usize;
            let own = u32::from_le_bytes(copied[at..at + 4].try_into().unwrap());
            assert_eq!(own, last + k as u32);
        }
        // A frame that changed nothing sends nothing.
        assert!(upload(&mut buffers, &meshes, &patches, index, false, &mut arena).is_empty());
        // A moved vertex reaches the copy.
        let moved: Vec<u8> = [1.0f32, 2.0, 3.0]
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect();
        meshes
            .update_vertices(index, 0, 3, last, 1, &moved)
            .unwrap();
        let commands = upload(&mut buffers, &meshes, &patches, index, false, &mut arena);
        assert!(
            commands
                .iter()
                .any(|(op, o)| *op == Op::WriteBuffer && o[0] == ids::patch_vertices(mesh))
        );
    }
}

#[cfg(test)]
mod id_tests {
    use super::ids;

    /// An id that two objects of one kind share gives a pass the wrong one, so every range of ids
    /// is in a table and lies apart from the others of its kind.
    #[test]
    fn the_ids_of_each_kind_are_distinct() {
        for (kind, runs) in [
            ("buffers", ids::BUFFERS),
            ("textures", ids::TEXTURES),
            ("samplers", ids::SAMPLER_IDS),
            ("bind groups", ids::BIND_GROUPS),
        ] {
            crate::id_table::assert_apart(kind, runs);
        }
        crate::id_table::assert_all_in_tables(include_str!("mod.rs"));
    }
}
