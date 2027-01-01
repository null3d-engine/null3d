//! What every frame builder shares: the frame's input, the scene settings (meshes, materials, the
//! views, the lights and the fog), and the draw lists and upload arenas kept per frame parity.
//!
//! # Frames in flight
//!
//! The sketch worker records frame `f + 1` while the render worker replays frame `f`. Everything a
//! frame's list reads from engine memory is therefore kept per frame parity: the list itself, and
//! an upload arena that holds copies of the small tables and new mesh data. World matrices come
//! straight from the core's world buffer of the frame's parity, which the core keeps the same way.

use std::collections::TryReserveError;
use std::ops::Range;
use std::sync::Mutex;

use null3d_core::animation::Animations;
use null3d_core::cells::{CellPosition, MAX_CELLS, ORIGIN_CELL};
use null3d_core::culling::{CULL_CHUNK, CullRun, Frustum, ROW_CELLS};
use null3d_core::handle::Handle;
use null3d_core::instances::{BatchTable, InstanceBatch};
use null3d_core::jobs::JobSystem;
use null3d_core::layers::{ALL_LAYERS, DEFAULT_LAYERS};
use null3d_core::levels::{Card, FADE_BAND, LevelRule, LightLens, MEASURED_FADE_FROM, Switch};
use null3d_core::lights::{
    AUTO_FALLBACK, FillLight, LightShadow, LightTable, LightView, MAX_FILL_DIRECTIONAL_LIGHTS,
    SunShadow, VisibleLight, farthest_receiver_distance, ladder_distance,
};
use null3d_core::memory::{MemoryRegister, MemoryUse, area};
use null3d_core::morph::MorphWeights;
use null3d_core::scene::SceneStorage;
use null3d_core::snapshot::FrameSnapshot;
use null3d_gpu::drawlist::{
    DrawList, DrawListError, Op, address, buffer_usage, compare, filter, permutation, state_flags,
    template, vertex,
};

use crate::ao::{self, Ao, Contact};
use crate::background::{Background, BackgroundSource, SkyLayer};
use crate::bloom::{Bloom, ChainFrame};
use crate::bounce::{self, Bounce, BounceFrame};
use crate::camera::{Lens, Mat4, multiply};
use crate::capsule::Capsules;
use crate::caster_shapes::{CasterShapes, Reshaped, ReshapedCasters, Shape};
use crate::cloud_history::{
    CloudFrame, CloudHistoryState, CloudSource, CloudView, HISTORIES, MIRRORS, MirrorClouds,
    MirrorHistory, REFERENCE_FRAMES, REFERENCE_STEPS, SETTLED_FRAMES,
};
use crate::cloud_shadow::CloudShadows;
use crate::clouded_light::{scattered_in, sky_left, sun_left};
use crate::debug_lines::DebugLines;
use crate::debug_view::{self, DebugView, LightMapUse, RowSwitches};
use crate::dof::{self, Dof, DofFrame};
use crate::effects::{EFFECT_FLOATS, Effect, EffectJoins, EffectMaps, MAX_EFFECTS, MAX_TEXTURES};
use crate::environment::{Environment, EnvironmentUniform};
use crate::exposure::{AutoExposure, ExposureFrame, Meter};
use crate::feature_instances::FeatureInstanceTable;
use crate::fog::{self, Fog};
use crate::fog_volume::{self, FogVolumeFrame, LocalFogSet, Volumetric};
use crate::frame_data::{FrameUniform, normalized_direction};
use crate::frame_step::StepView;
use crate::grading::{Grading, Lut, Vignette};
use crate::graph::{GraphError, RenderScale};
use crate::land_shadow::{HeightMap, LandShadow};
use crate::levels::{LevelError, LevelSet, Levels};
use crate::light_grid::DEFAULT_AREA_LIGHT_CAP;
use crate::light_tables::LightTables;
use crate::local_exposure::LocalExposure;
use crate::materials::{
    MAP_SLOTS, MATERIAL_FLOATS, MATERIAL_TEXELS, MapSlot, MaterialError, MaterialTable, NO_UNIT,
    Shading, blend_state, change, decal_mode, feature, param,
};
use crate::meshes::{MAX_BUFFER_BYTES, MeshMoves, MeshStorage, Page, UpdateError};
use crate::motion;
use crate::motion_blur::{self, BlurHistory, MotionBlur, MotionBlurFrame};
use crate::outline::Outline;
use crate::output::{Antialias, Output, OutputUniform, SceneColor, ToneMapping};
use crate::particles::ParticleTable;
use crate::physical_sky::{AerialUniform, Atmosphere, PhysicalSkyPass, StarMap};
use crate::physical_sky_light::{AirModel, StandInCache};
use crate::pipelines::{BuildsAhead, CustomDepth, DepthBias, DrawKey, PipelineCache, PipelineKey};
use crate::probe_grid::{LiveLight, ProbeGrid, ProbeGridUniform};
use crate::probes::{ProbeError, ProbeList, ProbeSettings, Probes};
use crate::shadow_memory::{self, ShadowFit, ShadowMaps};
use crate::shadow_tiles::{AtlasShape, MAX_TILES, ShadowTiles, TileSettings};
use crate::shadows::{
    CascadeDepth, CascadeSchedule, CasterFrame, HeroShadow, MovingCasters, ShadingCamera,
    ShadowFrame, ShadowQuality, ShadowSettings, fit_cascades, touches_any,
};
use crate::sight::{Ground, Looker, Sight, SurfaceBox};
use crate::sky_maps::{MapSky, SkyMaps};
use crate::sorted::SortedNeeds;
use crate::ssr::{self, Ssr, TraceFrame};
use crate::still_shadows::{Picks, StillMaps, StillShadows};
use crate::subsurface::{self, SubsurfaceFrame};
use crate::switches::{Builds, ObjectBuilds, ObjectShading, Switches};
use crate::taa::{self, LastView, Taa, TaaFrame};
use crate::textures::TextureStore;
use crate::textures::budget::NeedView;
use crate::vertex_draws::VertexDrawTable;
use crate::view::{CanvasRect, MAX_VIEWS, View, ViewFrame, ViewId, ViewNames, views_before_scene};

/// Engine mesh ids count from 1; 0 marks an object with no mesh, such as a group or a camera.
pub const NO_MESH: u32 = 0;
/// Engine material ids count from 1 too: material table index plus one.
pub const NO_MATERIAL: u32 = 0;

/// The bits of [`SceneSettings::pair_light`]: what a mesh and material pair takes light from.
pub mod pair_light {
    /// A pipeline draws the pair.
    pub const DRAWN: u32 = 1 << 0;
    /// The pair's build reads the light probe grid, in a scene with rectangle or tube lights as
    /// without them.
    pub const GRID: u32 = 1 << 1;
}

/// The material that a mesh draws with: the scene's override material while it sets one, else the
/// mesh's own. A sprite, line or particle material keeps its own, because it draws the rows of its
/// batch rather than a mesh.
pub fn drawn_material(materials: &MaterialTable, override_material: u32, own: u32) -> u32 {
    if override_material == NO_MATERIAL || own == NO_MATERIAL {
        return own;
    }
    match materials.shading(own.wrapping_sub(1)) {
        Ok(
            Shading::Sprite
            | Shading::SpriteMap
            | Shading::Line
            | Shading::LineLit
            | Shading::Particle
            | Shading::ParticleMap
            | Shading::ParticleLit
            | Shading::ParticleLitMap
            | Shading::ParticleStrip
            | Shading::ParticleStripLit,
        ) => own,
        _ => override_material,
    }
}

/// The bucket of a source that draws nowhere.
pub const HIDDEN: u32 = u32::MAX;
/// Bytes of one cell's offset from the camera, as the shaders read it: a `vec4f`.
pub const CELL_OFFSET_BYTES: u32 = 16;

// The core's cell table and the shaders' tables of cell offsets agree.
const _: () = assert!(
    MAX_CELLS == null3d_gpu::drawlist::sizes::MAX_CELLS
        && null3d_core::cells::CELL_SHIFT == null3d_gpu::drawlist::sizes::CELL_SHIFT
);

/// The part of scene rows `start..start + count` from the first to the last row that some view
/// draws, as `draws` says of each slot below `slots`, or `None` when no row of it draws. A camera, a
/// light or an empty group moves without anything to upload.
pub(crate) fn drawn_rows(
    draws: impl Fn(usize) -> bool,
    slots: usize,
    start: u32,
    count: u32,
) -> Option<(u32, u32)> {
    let end = start.saturating_add(count).min(slots as u32);
    let draws = |slot: &u32| draws(*slot as usize);
    let first = (start..end).find(&draws)?;
    let last = (first..end).rev().find(&draws)?;
    Some((first, last + 1 - first))
}

/// The most unchanged scene rows that one upload carries between two runs of changed rows. Each
/// write of a data texture on WebGL2 goes through a pixel unpack buffer, and many small writes in
/// a frame hold up the GPU far longer than the few kilobytes of rows that a merged write repeats.
/// On WebGPU, each buffer write is a call of its own on the render thread, which costs more than
/// the rows it repeats.
pub const MERGE_GAP_ROWS: u32 = 64;

/// Rows `start..start + count` joined to the upload `span` (a start and a count) when they begin
/// inside it or at most [`MERGE_GAP_ROWS`] rows past its end, or `None` when they lie apart. Both
/// world buffers hold every row's latest matrix, so rows between two runs upload unchanged.
pub(crate) fn joined_rows(span: (u32, u32), start: u32, count: u32) -> Option<(u32, u32)> {
    let end = span.0 + span.1;
    if start < span.0 || start > end.saturating_add(MERGE_GAP_ROWS) {
        return None;
    }
    Some((span.0, end.max(start + count) - span.0))
}

/// Where the rows of a run's positions lie: all in one cell, each in the cell of its entry in a
/// list of cells by position, or each in the cell of the row that a list of rows names.
#[derive(Clone, Copy, Debug)]
pub(crate) enum RunCells<'a> {
    One(u32),
    Rows(&'a [u32]),
    Listed { rows: &'a [u32], cells: &'a [u32] },
}

impl RunCells<'_> {
    /// The cell of every position in `range`, or [`ROW_CELLS`] when they lie in several.
    pub(crate) fn of(&self, range: Range<u32>) -> u32 {
        let (start, end) = (range.start as usize, range.end as usize);
        let same = |mut cells: std::slice::Iter<'_, u32>, cell: &dyn Fn(u32) -> u32| {
            let first = cells.next().map_or(ORIGIN_CELL, |&c| cell(c));
            if cells.all(|&c| cell(c) == first) {
                first
            } else {
                ROW_CELLS
            }
        };
        match *self {
            RunCells::One(cell) => cell,
            RunCells::Rows(cells) => same(cells[start..end].iter(), &|cell| cell),
            RunCells::Listed { rows, cells } => {
                same(rows[start..end].iter(), &|row| cells[row as usize])
            }
        }
    }
}

/// Splits positions `range` of a set into culling runs of at most one chunk each. A run whose rows
/// share a cell culls as that cell's run; the others look each row's cell up. The list grows only
/// when it has no room left for a run.
#[allow(clippy::too_many_arguments)]
pub(crate) fn push_runs(
    runs: &mut Vec<CullRun>,
    set: u32,
    range: Range<u32>,
    bucket: u32,
    base: u32,
    bucket_base: u32,
    cells: RunCells<'_>,
) -> Result<(), TryReserveError> {
    let mut start = range.start;
    while start < range.end {
        let end = (start + CULL_CHUNK).min(range.end);
        runs.try_reserve(1)?;
        runs.push(CullRun {
            set,
            start,
            end,
            bucket,
            bucket_base,
            base,
            cell: cells.of(start..end),
        });
        start = end;
    }
    Ok(())
}

/// Why a frame could not be recorded.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecordError {
    /// The frame's commands would take the draw list past its limit.
    DrawListFull {
        /// The most bytes the list holds, in whole mebibytes.
        megabytes: u32,
    },
    /// More sources than the builder can draw on this device.
    TooManySources {
        /// The most sources the builder can draw on this device.
        limit: u32,
    },
    /// The skinned vertices of the scene's skinned objects do not fit the skinned vertex buffers
    /// of the WebGPU skinning pass.
    SkinnedVerticesFull {
        /// The bytes those buffers hold on this device, in whole mebibytes.
        megabytes: u32,
    },
    /// Skinned meshes fill more mesh pages than the WebGPU skinning pass reads.
    SkinnedPagesFull {
        /// The most mesh pages of skinned meshes.
        limit: u32,
    },
    /// The frame's copies do not fit its upload arena, which the builder sizes for every frame.
    /// A buffer that the frame fills would take more bytes than the device lets one buffer hold.
    BufferFull {
        /// The most bytes that one buffer may take on this device.
        bytes: u32,
    },
    /// Memory could not grow for the tables of a new layout.
    OutOfMemory {
        /// The bytes the tables needed, or `u32::MAX` for more than that.
        bytes: u32,
    },
    /// The shadow atlas that the frame planned would take more than the engine allows.
    ShadowAtlasTooLarge {
        /// The bytes the atlas would take, in whole mebibytes.
        megabytes: u32,
    },
    /// The frame's passes use more textures, or draw into more layers of them, than the render
    /// graph has ids for.
    GraphTexturesFull {
        /// The most textures, and the most layers that passes draw into.
        limit: u32,
    },
    /// The render graph of the frame's passes did not compile.
    Graph(GraphError),
}

impl From<DrawListError> for RecordError {
    fn from(error: DrawListError) -> Self {
        let bytes = |words: usize| words as u64 * 4;
        match error {
            DrawListError::Full { limit } => RecordError::DrawListFull {
                megabytes: (bytes(limit) >> 20) as u32,
            },
            DrawListError::OutOfMemory { words } => RecordError::OutOfMemory {
                bytes: bytes(words).min(u64::from(u32::MAX)) as u32,
            },
        }
    }
}

/// The words that every index list has room for from the start, or all that its layout could list if
/// that is less. So a small list takes no memory in play when its view sees a little more.
pub(crate) const SHORT_LIST: u32 = 4096;

/// The error of a list or table that memory could not grow for.
pub(crate) fn out_of_memory(error: TryReserveError) -> RecordError {
    RecordError::OutOfMemory {
        bytes: u32::try_from(null3d_core::alloc::refused_bytes(&error)).unwrap_or(u32::MAX),
    }
}

/// What one frame of the scene looks like to a builder.
pub struct FrameInput<'a> {
    /// The frame number, counting from 1.
    pub frame: u32,
    pub scene: &'a SceneStorage,
    pub batches: &'a BatchTable,
    /// The frame's upload list.
    pub snapshot: &'a FrameSnapshot,
    /// The canvas size in device pixels.
    pub canvas: (u32, u32),
    /// The render scale: the part of the canvas's width and height that the scene draws at, as
    /// [`FrameBuilder::drawn_scale`] gives it.
    pub render_scale: RenderScale,
    /// True when the scene's structure changed this frame: objects created or destroyed, meshes
    /// or materials changed, batches created or destroyed.
    pub structure_changed: bool,
    /// The job system, for work that runs on the job workers.
    pub jobs: &'a JobSystem,
    /// The lines that the sketch drew for the frame, which development builds draw over the
    /// camera's view. Release builds draw none.
    pub lines: DebugLines<'a>,
    /// The capsules that the scene gives for the frame, whose soft shadows darken the ambient
    /// light where they stand. A scene that gives none draws no pass for them.
    pub capsules: Capsules<'a>,
    /// The point and spot lights that the camera sees, with positions relative to it (see
    /// [`LightTable::visible`]).
    pub lights: &'a [VisibleLight],
    /// The point and spot lights that cast shadows (see [`LightTable::shadows`]).
    pub shadow_lights: &'a [LightShadow],
    /// The scene's light table, from which each camera view other than the camera's gathers the
    /// point and spot lights it sees (see [`LightTable::gather_view`]), or `None`: then only the
    /// camera's view lists such lights.
    pub light_table: Option<&'a LightTable>,
    /// The newest frame that the thread that draws drew with every pipeline built, or 0 before
    /// any.
    pub pipelines_built: u32,
    /// True when a new version of a pipeline has taken over from the old one since the last frame
    /// recorded, as a lit one does when the soft edges of the sun's shadow arrive. The list stays
    /// the same, and what it draws changes, so a still view starts its accumulation again.
    pub pipelines_replaced: bool,
    /// The same frame for the joined effects' pipelines, whose build fails when a file that joins
    /// them never arrives, and whose effects then draw alone. It differs from `pipelines_built`
    /// only while the frames after a restart count every pipeline as built: a joined pass then
    /// still waits for its real build, so a join whose build fails never enters a frame.
    pub joins_built: u32,
    /// True when the thread that draws runs the frame's draws. A frame that loads only runs its
    /// creations, uploads, copies and texture generators but no draw, dispatch or render bundle,
    /// so work that a builder records once and then counts as done waits for a frame that draws,
    /// as it waits for its pipelines to build.
    pub draws: bool,
    /// Skeletons, clips and animated instances, with the skinning matrices of the frame's
    /// animation step, once the scene has any.
    pub animations: Option<&'a Animations>,
    /// The morph weights of morphed objects, which the sketch writes.
    pub morphs: &'a MorphWeights,
}

impl FrameInput<'_> {
    /// The frame's parity: which of the double-buffered world arrays and lists it uses.
    pub fn parity(&self) -> usize {
        (self.frame & 1) as usize
    }
}

/// True when nothing outside the frame's draw list and upload arena changed: no object transform, no
/// path through the scene's structure and no instance batch row. An object that a dynamic update
/// recomputed but that holds its pose did not change. The still-camera accumulation then
/// compares the list and the arena to decide whether the frame changed at all (see
/// [`crate::still`]). A new version of a pipeline draws another picture from the same list, so it
/// counts as a change too. `enabled` is false where the page turns the accumulation off, such as in hold
/// mode and the image tests. A frame that loads only never settles, as it blends nothing into the
/// history that it would count.
pub(crate) fn settled(input: &FrameInput<'_>, enabled: bool) -> bool {
    enabled
        && input.draws
        && !input.structure_changed
        && !input.pipelines_replaced
        && !input.scene.rows_changed().any()
        && !input.batches.changed()
}

/// What a frame builder tells [`ParityLists::restore`] of a frame it recorded, for the still-camera
/// comparison (see [`crate::still`]).
pub(crate) struct StillMarks<'a> {
    /// True when nothing outside the list and the arena changed and the frame may accumulate, as
    /// [`settled`] and the render graph say.
    pub(crate) settled: bool,
    /// The list's words that differ between a frame that blends a still view and one that does
    /// not, in order: the comparison leaves them out.
    pub(crate) words: &'a [Range<usize>],
    /// The arena's offset of the blend's weight, in a frame that blends.
    pub(crate) weight_at: Option<usize>,
}

impl<'a> StillMarks<'a> {
    /// What a builder knows of the frame it recorded from `input` with `settings`, `graph` and
    /// `pipelines`. The frame settles only where the page lets a view accumulate, nothing outside
    /// the list and the arena changed, the graph lets this frame accumulate, no pipeline reads the
    /// frame's clock, which the comparison leaves out, and every pipeline is built. A frame drawn
    /// while a pipeline builds may skip its draws, and blended into the history, it would leave an
    /// object faint until the view moved: so it starts the accumulation again, and the view
    /// blends only frames that drew every object.
    pub(crate) fn of(
        input: &FrameInput<'_>,
        settings: &SceneSettings,
        graph: &'a crate::frame_graph::FrameGraph,
        pipelines: &crate::pipelines::PipelineCache,
    ) -> Self {
        Self {
            settled: settled(input, settings.still_enabled())
                && graph.still_eligible()
                && !graph.bounce_measuring()
                && !pipelines.reads_clock()
                && pipelines.every_built(input.pipelines_built),
            words: graph.word_marks(),
            weight_at: graph.weight_at(),
        }
    }
}

/// Records frames for one GPU path. The engine holds one builder, chosen once for the device.
pub trait FrameBuilder {
    /// Meshes, materials, the camera and the lights.
    fn settings(&self) -> &SceneSettings;
    fn settings_mut(&mut self) -> &mut SceneSettings;
    /// The render scale that the next frame draws at when the sketch or the governor asks for
    /// `asked`: the whole canvas's until the thread that draws has the pipeline that scales the
    /// image up, by `pipelines_built`. The frame's input takes this scale.
    fn drawn_scale(&self, asked: RenderScale, pipelines_built: u32) -> RenderScale;
    /// The most sources, scene slots and instance rows together, that the builder can draw on
    /// this device.
    fn max_sources(&self) -> u32;
    /// Makes room for a layout of `sources` sources in the tables and upload space that grow with
    /// the scene, or fails when memory cannot grow for them. Called before the scene grows by the
    /// rows `added`, whose arrays the caller then makes. A builder whose views cull on the CPU
    /// checks here that memory also has room for the views' lists.
    fn reserve_sources(&mut self, sources: u32, added: &AddedRows) -> Result<(), TryReserveError>;
    /// Notes that rows joined the scene after [`FrameBuilder::reserve_sources`] made room for them,
    /// so a later call before the next frame counts them too. They are the rows of `batch`, or new
    /// scene slots where it is [`Handle::NONE`].
    fn note_added(&mut self, _batch: Handle, _added: &AddedRows) {}
    /// Notes that `batch` left the scene, so its rows count no more.
    fn note_removed(&mut self, _batch: Handle) {}
    /// Finds the frame's visible objects, where the builder does that on the CPU. The frame's
    /// `record` then draws them, and culls itself if this did not run for the frame.
    fn cull(&mut self, _input: &FrameInput<'_>) -> Result<(), RecordError> {
        Ok(())
    }
    /// Records a frame that only uploads textures, into the list of its parity, before the scene
    /// has a frame to draw. `apart` is as [`TextureStore::record_loads`] says.
    fn record_loads(&mut self, frame: u32, apart: bool) -> Result<(), RecordError>;
    /// Records the frame's draw list into the list of its parity. Returns true when the frame
    /// rebuilt the draw tables.
    fn record(&mut self, input: &FrameInput<'_>) -> Result<bool, RecordError>;
    /// The target and row that a pick's source key names, or `None` for no hit or a key that
    /// names nothing. A scene object gives its slot and `u32::MAX` for no row, and a batch row
    /// gives the batch's id as the core's handles give it, and the row.
    fn pick_target(&self, _key: u32) -> Option<(u32, u32)> {
        None
    }
    /// True when GPU picking finds every source that the scene draws: every drawn pair has a pick
    /// build whose shader file loads, and no blended, transmissive, sprite, point or line source
    /// draws. Else a pick answers the scene with a raycast, which tests triangles and ignores masks.
    fn pick_covers_scene(&self) -> bool {
        false
    }
    /// The entries of the index list that the frame draws, where the builder culls on the CPU: one
    /// per visible object or instance row, or per visible cluster of static rows. `None` where the
    /// GPU culls, as the CPU never learns the count there.
    fn visible_entries(&self, _frame: u32) -> Option<u32> {
        None
    }
    /// The sources inside the camera's frustum that occlusion culling hid: in a recorded frame,
    /// where the builder culls on the CPU, or in the newest frame whose counts the GPU sent back,
    /// where GPU occlusion culling runs. `None` where neither runs.
    fn occluded_entries(&self, _frame: u32) -> Option<u32> {
        None
    }
    /// Notes the GPU's time for frame `frame`, from its submit to its completion, in microseconds,
    /// which GPU occlusion culling's check compares with its passes on and off. Elsewhere it does
    /// nothing.
    fn gpu_frame_time(&mut self, _frame: u32, _micros: u32) {}
    /// Notes that the thread that draws can never build the render pipeline `id`, as its shader file
    /// did not load. The objects that need it draw without what it is for, where they can.
    fn pipeline_lost(&mut self, id: u32);
    /// Sets the control slot that GPU occlusion culling's reads of its counts raise. Without one,
    /// its check judges by the frame times alone. Elsewhere it does nothing.
    fn set_occlusion_read_slot(&mut self, _slot: u32) {}
    /// Holds GPU occlusion culling's passes on in every frame, without its check's trials, for a
    /// test that compares the image with culling and without it. Elsewhere it does nothing.
    fn hold_occlusion_check(&mut self, _held: bool) {}
    /// Notes that the page draws fixed frames, as hold mode and a replay do, whose
    /// first frame must create every pipeline that a later frame draws with. A live start builds
    /// some behind its first frame instead. Elsewhere it does nothing.
    fn set_fixed_frames(&mut self, _fixed: bool) {}
    /// True while a pipeline that a live start builds behind its first frame is not yet built, or
    /// not yet asked for: until then a frame draws without it, so the scene has not settled.
    /// Elsewhere it is false.
    fn late_pipelines_pending(&self) -> bool {
        false
    }
    /// Takes the count of the bounce light's measure that came back, once the page saw the slot
    /// that [`SceneSettings::measure_bounce`] named rise: the texels that the light changes and the
    /// texels read, or nothing when no count of the current run came back.
    fn take_bounce_measure(&mut self) -> Option<(u32, u32)>;
    /// True while a count of the bounce light's measure is on its way back: a recorded frame
    /// counted, and the page has not taken the count yet.
    fn bounce_measure_pending(&self) -> bool;
    /// The ranges of cluster-tree patches that a recorded frame's views draw, the shadow views
    /// included, where the builder walks the trees. Zero where the views draw the trees' whole
    /// levels. `None` where the GPU path picks the patches itself.
    fn patch_ranges(&self, _frame: u32) -> Option<u32> {
        None
    }
    /// Turns software occlusion culling on or off from the next frame on, where the builder culls
    /// on the CPU. Elsewhere it does nothing.
    fn set_software_occlusion(&mut self, _on: bool) {}
    /// Sets the pixels that software occlusion culling's buffer holds about, or 0 for the core's
    /// default, where the builder culls on the CPU. Elsewhere it does nothing.
    fn set_occlusion_buffer(&mut self, _pixels: u32) {}
    /// Gives mesh `mesh`, by its id that counts from 1, a blocker of its own for software
    /// occlusion culling, where the builder culls on the CPU. Elsewhere it does nothing. Fails
    /// only when memory cannot grow.
    fn set_mesh_blocker(
        &mut self,
        _mesh: u32,
        _blocker: null3d_core::occlusion::BlockerMesh,
    ) -> Result<(), TryReserveError> {
        Ok(())
    }
    /// Gives mesh `mesh`, by its id that counts from 1, the tree of cluster patches that a model
    /// file stores, or takes its tree away with `None`. The caller marks the scene's structure as
    /// changed, which makes the next frame rebuild its draw tables. Fails only when memory cannot
    /// grow.
    fn set_mesh_patches(
        &mut self,
        mesh: u32,
        tree: Option<crate::patches::PatchTree>,
    ) -> Result<(), TryReserveError> {
        self.settings_mut().patches_mut().set(mesh, tree);
        Ok(())
    }
    /// Appends one band, whose runs start at the band's own first index, to the tree of `mesh`, or
    /// answers `None` for a mesh without a tree.
    fn append_mesh_patches(
        &mut self,
        mesh: u32,
        bounds: &[[f32; 4]],
        records: &[[u32; 4]],
        indices: &[u32],
        vertices: u32,
    ) -> Option<Result<(), crate::patches::PatchError>> {
        self.settings_mut()
            .patches_mut()
            .append(mesh, bounds, records, indices, vertices)
    }
    /// True when point or spot lights cast shadows into the shadow atlas in the frame recorded
    /// last.
    fn casts_tile_shadows(&self) -> bool {
        false
    }
    /// Removes the live meshes among `ids`, which no object or batch names any more, packs the
    /// storage over their data, and makes the next frame upload the data that moved. The next
    /// frame rebuilds the draw tables, as after any structure change. The removed meshes lose
    /// their levels of detail, and so do the meshes whose levels name one of them. Returns the
    /// meshes that got back the levels that the geometry memory limit took, as
    /// [`FrameBuilder::fit_meshes`] does.
    fn remove_meshes(&mut self, ids: &[u32]) -> Vec<u32> {
        let settled = self.settings_mut().meshes_mut().settle_before_removal(ids);
        let restored = self.refitted(settled, &MeshMoves::default());
        let moves = self.settings_mut().meshes_mut().remove(ids);
        self.settings_mut().forget_removed_levels();
        self.settings_mut().forget_removed_patches();
        self.meshes_moved(ids, &moves);
        restored
    }

    /// Keeps the meshes within the geometry memory limit ([`MeshStorage::set_memory_limit`]): past
    /// it, meshes with levels of detail drop their finest levels, and get them back once room
    /// returns. Returns the ids of the meshes that now draw other triangles, whose raycast trees and
    /// draw tables the caller makes again. Call it before each frame that records. It allocates
    /// nothing while the meshes and the limit stay as they were.
    fn fit_meshes(&mut self) -> Vec<u32> {
        let beside = self.mesh_bytes_beside();
        let limit = self.settings().meshes().memory_limit();
        self.set_mesh_room(match limit {
            0 => u64::MAX,
            limit => limit.saturating_sub(beside),
        });
        let settings = self.settings_mut();
        if !settings.meshes_mut().wants_fit(beside) {
            return Vec::new();
        }
        let chains = settings.level_chains();
        let refit = settings.meshes_mut().fit(chains);
        self.refitted(refit.meshes, &refit.moves)
    }

    /// Gives mesh `id` the levels back that the geometry memory limit took, before a call that names
    /// the mesh's own vertices or triangles. Returns the meshes that changed, as
    /// [`FrameBuilder::fit_meshes`] does.
    fn restore_mesh(&mut self, id: u32) -> Vec<u32> {
        let restored = self.settings_mut().meshes_mut().restore(id);
        self.refitted(restored, &MeshMoves::default())
    }

    /// Makes what the builder keeps follow a pass that changed `meshes`, and returns them.
    fn refitted(&mut self, meshes: Vec<u32>, moves: &MeshMoves) -> Vec<u32> {
        if !meshes.is_empty() {
            self.meshes_moved(&meshes, moves);
        }
        meshes
    }

    /// The bytes of new meshes that fit below the geometry memory limit: 0 while meshes lack levels
    /// that the limit took, and `None` without a limit.
    #[optimize(size)]
    fn mesh_room(&self) -> Option<u64> {
        let meshes = self.settings().meshes();
        let taken = meshes.page_bytes() + self.mesh_bytes_beside();
        match meshes.memory_limit() {
            0 => None,
            _ if meshes.dropped_levels() > 0 => Some(0),
            limit => Some(limit.saturating_sub(taken)),
        }
    }
    /// The mesh bytes on the GPU outside the pages: the texture of morph deltas.
    fn mesh_bytes_beside(&self) -> u64;
    /// Says how many bytes the pages' buffers may take, `u64::MAX` for no limit. Buffers past it
    /// lose their room to grow.
    fn set_mesh_room(&mut self, bytes: u64);
    /// Makes the GPU copies of the meshes follow a removal: the pages and the delta texels upload
    /// again from where `moves` says they changed, and the removed `ids` lose what the builder
    /// kept for them.
    fn meshes_moved(&mut self, ids: &[u32], moves: &MeshMoves);
    /// Writes new values into one attribute of mesh `id`'s vertices, as
    /// [`MeshStorage::update_vertices`] says, and makes the next frame upload the bytes that
    /// changed. Returns true for the mesh's first update.
    ///
    /// # Errors
    /// [`UpdateError`] for an update that does not fit the mesh, which then changes nothing.
    fn update_mesh_vertices(
        &mut self,
        id: u32,
        location: usize,
        components: u32,
        start: u32,
        count: u32,
        bytes: &[u8],
    ) -> Result<bool, UpdateError> {
        let meshes = self.settings_mut().meshes_mut();
        let first = meshes.update_vertices(id, location, components, start, count, bytes)?;
        self.meshes_updated(id, location == vertex::POSITION);
        Ok(first)
    }
    /// Makes the GPU copies of the meshes follow the last vertex update, of mesh `id`: the byte
    /// ranges that [`MeshStorage::updated`] lists upload again. When the update changed the
    /// positions, the builder also stops using what it made from the mesh's old shape.
    fn meshes_updated(&mut self, id: u32, positions: bool);
    /// The GPU bytes of the meshes: the buffers of every page and the texture of morph deltas.
    fn mesh_gpu_bytes(&self) -> u64;
    /// Adds the bytes that the builder's tables, its cell culling and its upload arenas hold to the
    /// memory register. The stats overlay asks while it shows its development figures.
    fn account(&self, register: &mut MemoryRegister);
    /// Forgets every GPU object the draw lists created and every upload they made, so the next
    /// frame creates them all again and uploads the whole scene. The thread that draws asks for
    /// this after the browser took the GPU away and it made a new device. A builder also does this
    /// itself to record again after a frame failed, once the scene changed or the frame's bound
    /// shrank.
    fn reset_gpu(&mut self);
    /// Draws the scene into a target of another format, or with another anti-aliasing mode, from
    /// the next frame on, as an effect that needs HDR color asks on the 8-bit path. The render
    /// graph makes its targets again, and every pipeline that draws into them changes, so the caller
    /// rebuilds the draw tables. The canvas keeps its transparency.
    fn set_canvas_output(&mut self, scene_color: SceneColor, antialias: Antialias);
    /// Says whether the device draws the motion target with one sample, and with MSAA's samples,
    /// as the page's test of its float targets found. Every device draws it until this says
    /// otherwise.
    fn allow_motion(&mut self, one_sample: bool, multisampled: bool);
    /// The list recorded for a frame's parity, as the render worker replays it.
    fn list(&self, frame: u32) -> &DrawList;
    /// Empties the list of a frame that failed or that stops before it records, so the thread that
    /// draws replays nothing for it. What changed in that frame then never reached the GPU, and the
    /// next frame's changes do not name it. So it returns true when the next frame must build its
    /// tables and upload every row again, as after a structure change. It returns false for a
    /// builder that a failure halted, which starts again from nothing once it records.
    fn skip(&mut self, frame: u32) -> bool;
    /// The generation of the plan's texture list. A list recorded under an older generation names
    /// textures that a later plan replaced, so the thread that draws skips that frame.
    fn plan_epoch(&self) -> u32;
    /// How still the camera's view is: the frames it has accumulated, from 0 while it moves. The
    /// thread that draws rests once it has accumulated enough (see [`crate::still`]).
    fn still(&self) -> crate::still::Still {
        crate::still::Still::default()
    }
    /// Declares the render graph's passes for the views as they are now, and compiles the graph
    /// outside a frame, so a new pass fails at once when it does not fit. The next frame makes the
    /// plan's textures.
    fn check_graph(&mut self) -> Result<(), GraphError>;
    /// The render graph as Graphviz DOT text, compiled first.
    fn graph_dot(&mut self) -> String;
    /// The two-step answers of the last recorded frame, for the development probe: whether the
    /// frame wanted the two-step pass, declared it, had its second step built and drew it, and the
    /// render scale in thousandths.
    fn two_step_report(&self) -> [u32; 5];
    /// True when the frame recorded last draws with what the frame before it drew, as
    /// screen-space reflections read the frame before's color, or when temporal anti-aliasing is
    /// on for the next frame, whose record advances its history before its passes build. Hold
    /// mode then records its frame twice, so the frame it shows has a frame before it.
    fn reads_last_frame(&self) -> bool;
    /// A render graph error's message, with the passes and resources by name.
    fn graph_message(&self, error: GraphError) -> String;
    /// Removes `view`, a view other than the camera's, and checks the render graph without it.
    /// When the graph fails without it, as when a running pass reads its target, the view goes
    /// back to its own place with its names and its state, and the graph is checked again. The
    /// error comes back with its message, which names the passes of the graph that failed.
    /// Returns false when the list of views has no such place.
    fn remove_view_or_keep(&mut self, view: ViewId) -> Result<bool, (GraphError, String)> {
        let settings = self.settings_mut();
        let (Some(kept), Some(names)) = (
            settings.views().get(view.index()).copied(),
            settings.view_names().get(view.index()).cloned(),
        ) else {
            return Ok(false);
        };
        settings.remove_view(view);
        let Err(error) = self.check_graph() else {
            return Ok(true);
        };
        let message = self.graph_message(error);
        self.settings_mut().restore_view(view, kept, names);
        let _ = self.check_graph();
        Err((error, message))
    }
}

/// The engine memory address of bytes, as the replay loop reads it: an offset into WebAssembly
/// memory. Native builds keep the low bits, which is enough for tests that compare addresses.
pub fn address(bytes: &[u8]) -> u32 {
    bytes.as_ptr() as usize as u32
}

/// Records the upload of whole rows of the material table, from row `first` on: a range of the
/// buffer on WebGPU, or rows of texels of the data texture on WebGL2.
fn write_table_rows(
    list: &mut DrawList,
    arena: &mut UploadArena,
    table: MaterialStorage,
    first: u32,
    floats: &[f32],
) -> Result<(), RecordError> {
    let (at, bytes) = arena.push(floats_as_bytes(floats))?;
    match table {
        MaterialStorage::Buffer { table: buffer, .. } => {
            let offset = first * MATERIAL_FLOATS as u32 * 4;
            list.push(Op::WriteBuffer, &[buffer, offset, at, bytes])?;
        }
        MaterialStorage::Texture(texture) => {
            let rows = (floats.len() / MATERIAL_FLOATS) as u32;
            let region = [texture, 0, 0, first, 0, MATERIAL_TEXELS, rows, 1, at, bytes];
            list.push(Op::WriteTexture, &region)?;
        }
    }
    Ok(())
}

/// Records the upload of whole material rows `rows`, from row `first` on, with the values that the
/// debug switches force, which the switches' copy of the rows takes while they force any.
fn write_material_rows(
    list: &mut DrawList,
    arena: &mut UploadArena,
    table: MaterialStorage,
    first: u32,
    rows: &[f32],
    (switches, copy): (RowSwitches, &mut Vec<f32>),
) -> Result<(), RecordError> {
    if switches.forces_nothing() {
        return write_table_rows(list, arena, table, first, rows);
    }
    copy.clear();
    copy.extend_from_slice(rows);
    switches.apply(copy);
    write_table_rows(list, arena, table, first, copy)
}

pub(crate) fn floats_as_bytes(floats: &[f32]) -> &[u8] {
    // SAFETY: any `f32` is four initialized bytes, and `u8` has no alignment requirement.
    unsafe {
        std::slice::from_raw_parts(floats.as_ptr().cast::<u8>(), std::mem::size_of_val(floats))
    }
}

/// The offset from a view's camera to the center of each cell in use, by cell index, as the
/// shaders read them. Allocated once.
#[derive(Debug)]
pub(crate) struct CellOffsets {
    offsets: Vec<[f32; 4]>,
    len: usize,
}

impl Default for CellOffsets {
    fn default() -> Self {
        Self {
            offsets: vec![[0.0; 4]; MAX_CELLS as usize],
            len: 0,
        }
    }
}

impl CellOffsets {
    /// Computes the offsets of the scene's cells from a camera, in 64-bit floats.
    pub(crate) fn update(&mut self, scene: &SceneStorage, camera: &CellPosition) {
        self.len = scene.cell_table().write_offsets(camera, &mut self.offsets);
    }

    /// Copies another frame's offsets.
    pub(crate) fn copy_from(&mut self, other: &CellOffsets) {
        self.offsets[..other.len].copy_from_slice(other.as_slice());
        self.len = other.len;
    }

    /// The offsets, one `(x, y, z, 0)` per cell index up to the highest in use.
    pub(crate) fn as_slice(&self) -> &[[f32; 4]] {
        &self.offsets[..self.len]
    }

    pub(crate) fn as_bytes(&self) -> &[u8] {
        floats_as_bytes(self.as_slice().as_flattened())
    }
}

pub(crate) fn words_as_bytes(words: &[u32]) -> &[u8] {
    // SAFETY: any `u32` is four initialized bytes, and `u8` has no alignment requirement.
    unsafe { std::slice::from_raw_parts(words.as_ptr().cast::<u8>(), std::mem::size_of_val(words)) }
}

pub(crate) fn indices_as_bytes(indices: &[u16]) -> &[u8] {
    // SAFETY: any `u16` is two initialized bytes, and `u8` has no alignment requirement.
    unsafe {
        std::slice::from_raw_parts(
            indices.as_ptr().cast::<u8>(),
            std::mem::size_of_val(indices),
        )
    }
}

/// The filters of a sampler that reads one level of a texture: linear magnification and
/// minification, and no blend between levels.
pub(crate) const LINEAR_LEVEL: [u32; 3] = [filter::LINEAR, filter::LINEAR, filter::NEAREST];

/// The filters of a sampler that blends between a texture's levels, as a reader of an environment
/// map's roughness does.
pub(crate) const LINEAR_MIPMAP: [u32; 3] = [filter::LINEAR, filter::LINEAR, filter::LINEAR];

/// The filters of a sampler that reads texels as they are stored, with nothing filtering between
/// them: the sampler of a reader that compares its reads with a depth of its own.
pub(crate) const NEAREST_TEXELS: [u32; 3] = [filter::NEAREST; 3];

/// Records a `CreateSampler` that clamps each axis at its edge and reads no level below
/// `highest_level`: `across` addresses the first axis, `filters` are its magnification,
/// minification and level filters, and `compare` compares a read with a depth for a shadow map's
/// receivers. Every pass that reads a target makes such a sampler on both GPU paths.
pub(crate) fn clamp_sampler(
    list: &mut DrawList,
    id: u32,
    across: u32,
    filters: [u32; 3],
    highest_level: f32,
    compare: u32,
) -> Result<(), RecordError> {
    Ok(list.push(
        Op::CreateSampler,
        &[
            id,
            across,
            address::CLAMP_TO_EDGE,
            address::CLAMP_TO_EDGE,
            filters[0],
            filters[1],
            filters[2],
            0f32.to_bits(),
            highest_level.to_bits(),
            compare,
            1,
        ],
    )?)
}

/// Records the creation of a uniform buffer of `bytes` under `buffer`, and of the linear sampler,
/// which clamps at the edges, under `sampler`: the objects that most passes read their blocks and
/// their input images through. A pass makes them once, so they stay one small function.
#[inline(never)]
#[optimize(size)]
pub(crate) fn create_shared_objects(
    list: &mut DrawList,
    (buffer, bytes): (u32, u32),
    sampler: u32,
) -> Result<(), RecordError> {
    list.push(
        Op::CreateBuffer,
        &[
            buffer,
            bytes,
            buffer_usage::UNIFORM | buffer_usage::COPY_DST,
        ],
    )?;
    clamp_sampler(
        list,
        sampler,
        address::CLAMP_TO_EDGE,
        LINEAR_LEVEL,
        0.0,
        compare::NONE,
    )?;
    Ok(())
}

/// Rows that are about to join the scene.
#[derive(Clone, Copy, Debug)]
pub struct AddedRows {
    pub rows: u32,
    /// The engine id of the mesh that every row draws, or 0 for scene slots, whose objects come
    /// later.
    pub mesh: u32,
    /// The bytes that the rows' own arrays take, which the caller asks for next.
    pub bytes: u64,
}

/// The most bytes that a layout's rebuild asks for with plain pushes, for each source: its rows in
/// the tables, and the old table that a growth copies from. Its buckets are far fewer than its
/// sources, and fit in the frame's headroom.
pub(crate) const REBUILD_BYTES_PER_SOURCE: usize = 72;

/// The bytes of an ordinary block of an [`UploadArena`]. A larger copy takes a block of its own size.
pub(crate) const UPLOAD_BLOCK: usize = 256 << 10;
/// The share of a large copy, as its divisor, that a new block for it holds to spare, so the same
/// copy a little larger in a later frame still fits.
const LARGE_BLOCK_SPARE: usize = 8;
/// The frames that leave a block empty after which an arena first gives the block back. Scenes that
/// change often use it again before that, so those frames take no new block.
const IDLE_BLOCK_FRAMES: u32 = 30;
/// The most frames that an arena lets a block stand empty before it gives the block back. The wait
/// doubles each time a frame takes a new block within this many frames of the last that went back, and
/// starts again once so many frames took none.
const IDLE_BLOCK_FRAMES_MAX: u32 = 32 * IDLE_BLOCK_FRAMES;
/// The fewest bytes that a piece of a split write puts in the rest of a block, so a long write
/// does not spend a command on a sliver.
const MIN_PIECE: usize = 4 << 10;

/// One block of an [`UploadArena`]: its bytes, and the frames in a row that left it empty.
#[derive(Default)]
struct UploadBlock {
    bytes: Vec<u8>,
    idle: u32,
}

impl std::ops::Deref for UploadBlock {
    type Target = Vec<u8>;

    fn deref(&self) -> &Vec<u8> {
        &self.bytes
    }
}

impl std::ops::DerefMut for UploadBlock {
    fn deref_mut(&mut self) -> &mut Vec<u8> {
        &mut self.bytes
    }
}

/// Copies of data a frame's list uploads, in blocks that never move, so addresses stay valid until
/// the arena is reset for the next frame of the same parity. It takes a block when a copy needs one,
/// so a frame holds what it copies, and no frame needs one long free stretch of the heap.
#[derive(Default)]
pub(crate) struct UploadArena {
    /// The blocks: the ones up to `at` hold this frame's copies, and the ones after it stand empty.
    blocks: Vec<UploadBlock>,
    /// The block that takes the next copy.
    at: usize,
    /// The bytes in the blocks before `at`.
    before: usize,
    /// Byte ranges of the frame's copies, counted through the blocks in order, that a frame writes
    /// every frame whatever the scene holds, such as the clock and the jitter of a still view. The
    /// still-camera accumulation's comparison ignores them (see [`crate::still`]).
    volatile: Vec<Range<usize>>,
    /// The most bytes that a frame has copied into the arena since it was made.
    high_water: usize,
    /// The frames that a block stands empty before it goes back, or 0 before the first doubling,
    /// which stands for [`IDLE_BLOCK_FRAMES`]. A scene whose large copies come at a steady pace
    /// slower than the wait would otherwise free and take the same room again and again.
    wait_frames: u32,
    /// The frames since the arena last gave room back, while no frame has taken a new block and the
    /// longest wait has not passed.
    since_give_back: Option<u32>,
}

impl UploadArena {
    /// Empties the arena, whose last frame's list has been replayed. A block that frame after frame
    /// left empty goes back to the heap, whatever the other blocks hold: a first frame's copies of
    /// every mesh leave no room standing for frames that never use it. One ordinary block stands
    /// ready, so a steady frame's first copy takes none.
    pub(crate) fn begin_frame(&mut self) -> Result<(), RecordError> {
        self.high_water = self.high_water.max(self.len());
        let wait = self.wait();
        let held = self.blocks.len();
        let mut ordinary = 0;
        self.blocks.retain_mut(|block| {
            block.idle = if block.is_empty() { block.idle + 1 } else { 0 };
            block.clear();
            let ready = block.capacity() <= UPLOAD_BLOCK && ordinary == 0;
            ordinary += u32::from(ready);
            ready || block.idle < wait
        });
        self.since_give_back = if self.blocks.len() < held {
            Some(0)
        } else {
            self.since_give_back.map(|since| since + 1)
        };
        if self.since_give_back == Some(IDLE_BLOCK_FRAMES_MAX) {
            self.since_give_back = None;
            self.wait_frames = 0;
        }
        self.at = 0;
        self.before = 0;
        self.volatile.clear();
        if self.blocks.is_empty() {
            self.make_room(0)?;
        }
        // Each view's uniform carries the frame's volatile ranges, the clock and a still view's
        // jitter, the motion block two more, and each step of motion blur one: room for them here
        // keeps a frame from growing the list while it records.
        self.volatile
            .try_reserve_exact(2 * (crate::view::MAX_VIEW_IDS + 1) + motion_blur::STEPS)
            .map_err(|_| RecordError::OutOfMemory { bytes: 0 })
    }

    /// The frames that a block stands empty before it goes back.
    fn wait(&self) -> u32 {
        self.wait_frames.max(IDLE_BLOCK_FRAMES)
    }

    /// Frees every block, for a frame whose copies will never replay.
    fn give_back(&mut self) {
        self.blocks = Vec::new();
        self.at = 0;
        self.before = 0;
    }

    /// The bytes that the frame copied so far.
    pub(crate) fn len(&self) -> usize {
        self.before + self.blocks.get(self.at).map_or(0, |block| block.len())
    }

    /// Makes the block at `at` one with room for `padded` more bytes: the present one, the smallest
    /// later empty one that holds them, or a new one. Reports a heap that cannot give a new one.
    ///
    /// A large copy whose size changes from frame to frame, such as a large blended batch's sorted
    /// rows while the camera moves, would otherwise take a new block whenever it outgrows the
    /// blocks it had, and the frames would keep every older one. So a new large block takes room to
    /// spare, and the empty large blocks that are too small for the copy go back to the heap.
    fn make_room(&mut self, padded: usize) -> Result<(), RecordError> {
        if let Some(block) = self.blocks.get(self.at)
            && block.capacity() - block.len() >= padded
        {
            return Ok(());
        }
        let next = if self.blocks.is_empty() {
            0
        } else {
            self.before += self.blocks[self.at].len();
            self.at + 1
        };
        self.at = next;
        if let Some(found) = (next..self.blocks.len())
            .filter(|&k| self.blocks[k].capacity() >= padded)
            .min_by_key(|&k| self.blocks[k].capacity())
        {
            self.blocks.swap(next, found);
            return Ok(());
        }
        let mut k = next;
        while k < self.blocks.len() {
            if self.blocks[k].capacity() > UPLOAD_BLOCK {
                self.blocks.remove(k);
            } else {
                k += 1;
            }
        }
        let refused = |_| RecordError::OutOfMemory {
            bytes: u32::try_from(padded).unwrap_or(u32::MAX),
        };
        let size = if padded > UPLOAD_BLOCK {
            padded.saturating_add(padded / LARGE_BLOCK_SPARE)
        } else {
            UPLOAD_BLOCK
        };
        // A new block after room went back needs that room again: later room stays for longer.
        if self.since_give_back.take().is_some() {
            self.wait_frames = (2 * self.wait()).min(IDLE_BLOCK_FRAMES_MAX);
        }
        let mut block = UploadBlock::default();
        block.try_reserve_exact(size).map_err(refused)?;
        self.blocks.try_reserve(1).map_err(refused)?;
        self.blocks.insert(next, block);
        Ok(())
    }

    /// Copies bytes into the arena, padded to four bytes, and returns their address and padded
    /// length. A block never grows, as that would move the copies whose addresses the list holds.
    pub(crate) fn push(&mut self, bytes: &[u8]) -> Result<(u32, u32), RecordError> {
        let padded = bytes.len().next_multiple_of(4);
        self.make_room(padded)?;
        let block = &mut self.blocks[self.at];
        let start = block.len();
        block.extend_from_slice(bytes);
        block.resize(start + padded, 0);
        Ok((address(&block[start..]), padded as u32))
    }

    /// The first block's bytes, which hold all of a test's small copies.
    #[cfg(test)]
    pub(crate) fn bytes(&self) -> &[u8] {
        self.blocks.first().map_or(&[], |block| block.as_slice())
    }

    /// Puts the frame's copies, in order, in `out`, for a comparison of the whole frame.
    pub(crate) fn copy_to(&self, out: &mut Vec<u8>) {
        out.clear();
        for block in self.blocks.iter().take(self.at + 1) {
            out.extend_from_slice(block);
        }
    }

    /// Writes `bytes` over the bytes the frame copied at `at`, counted through the blocks in order,
    /// which a list's command reads already.
    pub(crate) fn patch(&mut self, at: usize, bytes: &[u8]) {
        let mut left = at;
        for block in &mut self.blocks {
            if left < block.len() {
                block[left..left + bytes.len()].copy_from_slice(bytes);
                return;
            }
            left -= block.len();
        }
    }

    /// The ranges of those bytes that hold values the frame writes every frame whatever the scene
    /// holds, in order.
    pub(crate) fn volatile(&self) -> &[Range<usize>] {
        &self.volatile
    }

    /// The bytes that the arena's blocks and its range list hold, with the most bytes that a frame
    /// has copied into it.
    pub(crate) fn memory_use(&self) -> MemoryUse {
        let range = size_of::<Range<usize>>();
        let blocks: usize = self.blocks.iter().map(|block| block.capacity()).sum();
        let reserved = blocks + self.volatile.capacity() * range;
        let used = self.len() + self.volatile.len() * range;
        MemoryUse::with_peak(
            reserved as u64,
            used as u64,
            self.high_water.max(used) as u64,
        )
    }

    /// Copies `bytes` into the arena as [`UploadArena::push`] does, and records the ranges at
    /// `volatile`, which are offsets into `bytes`, as values the frames write every frame whatever
    /// the scene holds. The still-camera accumulation's comparison skips them.
    pub(crate) fn push_masked(
        &mut self,
        bytes: &[u8],
        volatile: &[Range<usize>],
    ) -> Result<(u32, u32), RecordError> {
        let result = self.push(bytes)?;
        let start = self.len() - result.1 as usize;
        for range in volatile {
            self.volatile.push(start + range.start..start + range.end);
        }
        Ok(result)
    }

    /// Records writes of `len` bytes to the buffer `id` from byte `offset` on, from pieces in the
    /// arena's ordinary blocks: one write per piece, each piece within one block, so no copy needs
    /// a free run of the heap longer than one block however long the bytes are. `fill` gets each
    /// piece in order, with the piece's first byte as a count from the start of the bytes. Every
    /// piece but the last holds whole four-byte words.
    pub(crate) fn write_buffer_with(
        &mut self,
        list: &mut DrawList,
        id: u32,
        offset: u32,
        len: usize,
        mut fill: impl FnMut(usize, &mut [u8]),
    ) -> Result<(), RecordError> {
        let mut done = 0;
        while done < len {
            let room = self
                .blocks
                .get(self.at)
                .map_or(0, |block| (block.capacity() - block.len()) & !3);
            let whole = (len - done).min(UPLOAD_BLOCK);
            // The present block's room takes the piece, or its rest when that is worth a write;
            // otherwise the piece starts a block of its own.
            let piece = if room >= whole.next_multiple_of(4) || room < MIN_PIECE {
                whole
            } else {
                room
            };
            let (at, bytes) = self.push_zeroed(piece)?;
            let padded = bytes.len() as u32;
            fill(done, &mut bytes[..piece]);
            list.push(Op::WriteBuffer, &[id, offset + done as u32, at, padded])?;
            done += piece;
        }
        Ok(())
    }

    /// Records writes of `len` bytes, given as runs in order, in pieces as
    /// [`UploadArena::write_buffer_with`] makes them.
    pub(crate) fn write_buffer_runs<'a>(
        &mut self,
        list: &mut DrawList,
        id: u32,
        offset: u32,
        len: usize,
        runs: impl IntoIterator<Item = &'a [u8]>,
    ) -> Result<(), RecordError> {
        let mut runs = runs.into_iter();
        let mut run: &[u8] = &[];
        self.write_buffer_with(list, id, offset, len, |_, mut piece| {
            while !piece.is_empty() {
                if run.is_empty() {
                    run = runs.next().expect("the runs hold `len` bytes");
                }
                let take = run.len().min(piece.len());
                piece[..take].copy_from_slice(&run[..take]);
                (piece, run) = (&mut piece[take..], &run[take..]);
            }
        })
    }

    /// Records writes of `bytes` to the buffer `id` from byte `offset` on, in pieces as
    /// [`UploadArena::write_buffer_runs`] makes them.
    pub(crate) fn write_buffer(
        &mut self,
        list: &mut DrawList,
        id: u32,
        offset: u32,
        bytes: &[u8],
    ) -> Result<(), RecordError> {
        self.write_buffer_runs(list, id, offset, bytes.len(), [bytes])
    }

    /// Adds `len` zero bytes, padded to four bytes, for the caller to fill in place, and returns
    /// their address and the bytes.
    pub(crate) fn push_zeroed(&mut self, len: usize) -> Result<(u32, &mut [u8]), RecordError> {
        let padded = len.next_multiple_of(4);
        self.make_room(padded)?;
        let block = &mut self.blocks[self.at];
        let start = block.len();
        block.resize(start + padded, 0);
        let bytes = &mut block[start..];
        Ok((address(bytes), bytes))
    }
}

/// Binds a view's frame group `group` at index 0, at the dynamic offsets `offsets`, as the view's
/// opaque pass binds it. The passes that draw inside that pass's render pass bind it the same way.
pub(crate) fn bind_frame_group(
    list: &mut DrawList,
    group: u32,
    offsets: &[u32],
) -> Result<(), RecordError> {
    let mut words = [0; 5];
    let len = 3 + offsets.len();
    words[1] = group;
    words[2] = offsets.len() as u32;
    words[3..len].copy_from_slice(offsets);
    list.push(Op::SetBindGroup, &words[..len])?;
    Ok(())
}

/// Writes `value` into four bytes, in the byte order the engine's memory uses.
pub(crate) fn put_u32(bytes: &mut [u8], word: usize, value: u32) {
    bytes[word * 4..word * 4 + 4].copy_from_slice(&value.to_ne_bytes());
}

/// The figures of a frame that halted the builder, which a later frame compares with its own: the
/// bound it reached, the forecast of the state it leaves, and the sources that could draw it.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct HaltFigures {
    pub bound: usize,
    pub forecast: usize,
    pub active: u32,
}

/// The draw list and the upload arena of each frame parity, and the frames' all-or-nothing rule.
///
/// A frame that fails publishes an empty list, so the thread that draws replays nothing and the
/// canvas keeps the last frame that recorded whole. A failure before the frame recorded any
/// command changed nothing on the GPU, and the next frame tries again. A failure after it recorded
/// commands leaves the builder believing that the GPU holds what the dropped commands would have
/// made. Later frames then fail with the same error until the scene changes or the frame's upload
/// bound shrinks, when the builder forgets its GPU objects and records from the start, or until a
/// new GPU device starts afresh.
pub(crate) struct ParityLists {
    lists: [DrawList; 2],
    arenas: [UploadArena; 2],
    /// The frame each parity recorded last, for the still-camera accumulation's comparison: the
    /// frame a parity records is compared with the one it recorded two frames ago, which used the
    /// same list, arena and addresses.
    snapshots: [crate::still::Snapshot; 2],
    /// A frame's copies in order, for the comparison with its snapshot.
    flat: Vec<u8>,
    /// How still the camera's view is: the frames it has accumulated (see [`crate::still`]).
    still: crate::still::Still,
    /// The error of a frame that failed after it recorded commands.
    halted: Option<RecordError>,
    /// The upload bound of the frame that halted the builder, and the bound that frame forecast
    /// before it recorded. A later frame retries only when its forecast falls below both.
    halted_bound: usize,
    halted_forecast: usize,
    /// The sources that could draw the frame that halted the builder, which the WebGL2 builder's
    /// bound does not follow, so a row drop there needs a trigger of its own.
    halted_sources: u32,
}

impl ParityLists {
    /// Lists with room for `words` words, which grow up to `limit` words.
    pub(crate) fn new(words: usize, limit: usize) -> Self {
        Self {
            lists: [
                DrawList::with_limit(words, limit),
                DrawList::with_limit(words, limit),
            ],
            arenas: [UploadArena::default(), UploadArena::default()],
            snapshots: Default::default(),
            flat: Vec::new(),
            still: crate::still::Still::default(),
            halted: None,
            halted_bound: 0,
            halted_forecast: 0,
            halted_sources: 0,
        }
    }

    /// How still the camera's view is: the frames it has accumulated, from 0 while it moves.
    pub(crate) fn still(&self) -> crate::still::Still {
        self.still
    }

    /// Adds the bytes that the parities' upload arenas hold to the uploads area, and those of the
    /// draw lists and their snapshots to the draw-lists area.
    pub(crate) fn account(&self, register: &mut MemoryRegister) {
        let mut uploads = MemoryUse::default();
        for arena in &self.arenas {
            uploads.add(arena.memory_use());
        }
        register.add(area::UPLOADS, uploads);
        let mut lists = MemoryUse::default();
        for list in &self.lists {
            let (reserved, used) = list.memory_use();
            lists.add(MemoryUse::new(reserved as u64, used as u64));
        }
        for snapshot in &self.snapshots {
            lists.add(snapshot.memory_use());
        }
        register.add(area::DRAW_LISTS, lists);
    }

    pub(crate) fn list(&self, frame: u32) -> &DrawList {
        &self.lists[(frame & 1) as usize]
    }

    /// Empties the frame parity's list and takes it and its arena out, so the builder can record
    /// with its own state borrowed. [`ParityLists::restore`] puts them back. Fails with the error
    /// that halted the builder, which then records nothing.
    pub(crate) fn take(&mut self, frame: u32) -> Result<(DrawList, UploadArena), RecordError> {
        let parity = (frame & 1) as usize;
        self.lists[parity].clear();
        if let Some(error) = self.halted {
            return Err(error);
        }
        let list = std::mem::replace(&mut self.lists[parity], DrawList::with_capacity(0));
        Ok((list, std::mem::take(&mut self.arenas[parity])))
    }

    /// Puts back the list and the arena that [`ParityLists::take`] took, with the frame's
    /// `result`, which it returns. A failed frame's list goes back empty. The frame changed nothing
    /// only when `marks` says it settled and it matches the frame this parity recorded two frames
    /// ago outside its marked parts: the arena's volatile bytes and the list's marked words. The
    /// still count then grows, or falls to zero. A frame that changed while it blended a still view
    /// gets the whole weight, so it shows as it is drawn rather than mixed into the old history.
    /// `figures` holds the bound the frame reached, the forecast of the state it leaves, and the
    /// sources that could draw it. A later frame compares its own with them.
    pub(crate) fn restore(
        &mut self,
        frame: u32,
        list: DrawList,
        mut arena: UploadArena,
        marks: StillMarks<'_>,
        result: Result<bool, RecordError>,
        figures: HaltFigures,
    ) -> Result<bool, RecordError> {
        let parity = (frame & 1) as usize;
        if result.is_ok() {
            // A frame that cannot settle compares nothing: a view that the page turned the
            // accumulation off for, or that a source outside the list changed, keeps no frame to
            // compare the next one with, and its next frame reads as changed.
            let same = marks.settled && {
                arena.copy_to(&mut self.flat);
                self.snapshots[parity].unchanged(
                    list.words(),
                    marks.words,
                    &self.flat,
                    arena.volatile(),
                )
            };
            if !marks.settled {
                self.snapshots[parity].forget();
            }
            self.still = self.still.after(same);
            if !same && let Some(at) = marks.weight_at {
                arena.patch(at, &1.0f32.to_le_bytes());
            }
        }
        if let Err(error) = result {
            if !list.is_empty() {
                self.halted = Some(error);
                self.halted_bound = figures.bound;
                self.halted_forecast = figures.forecast;
                self.halted_sources = figures.active;
            }
            // A failed frame's copies never replay, and the memory they hold is what the frame
            // that records next may need.
            arena.give_back();
        }
        self.lists[parity] = list;
        self.arenas[parity] = arena;
        if result.is_err() {
            self.skip(frame);
        }
        result
    }

    /// Records a frame of texture uploads alone into the list of its parity. It compares with no
    /// other frame, and a failure halts the builder as a whole frame's does.
    pub(crate) fn record_loads(
        &mut self,
        frame: u32,
        textures: &mut TextureStore,
        apart: bool,
    ) -> Result<(), RecordError> {
        let (mut list, arena) = self.take(frame)?;
        let result = textures.record_loads(&mut list, frame, apart);
        let marks = StillMarks {
            settled: false,
            words: &[],
            weight_at: None,
        };
        let figures = HaltFigures::default();
        self.restore(frame, list, arena, marks, result.map(|()| false), figures)?;
        Ok(())
    }

    /// Empties the list of the frame's parity, for a frame that failed or that stops before it
    /// records. Without this the parity would publish the list of two frames ago again, which makes
    /// and copies objects that the lists after it replaced or destroyed. Returns what
    /// [`FrameBuilder::skip`] does.
    pub(crate) fn skip(&mut self, frame: u32) -> bool {
        let parity = (frame & 1) as usize;
        self.lists[parity].clear();
        // The frame compared nothing: the next frame of this parity starts again.
        self.snapshots[parity].forget();
        self.still = self.still.after(false);
        self.halted.is_none()
    }

    /// Lets frames record again, which the builder fills from the start: a new GPU device holds
    /// none of the objects, and a frame that failed once its scene or bound changed starts again.
    pub(crate) fn reset_gpu(&mut self) {
        self.halted = None;
    }

    /// True when the builder halted and the next frame can record where the halted one could not.
    /// That needs one of three: the scene changed, the sources that draw fell, or the frame's
    /// forecast fell below both the forecast the halted frame made and the bound it reached. The
    /// last condition is what stops a page from grinding: a forecast that stays level, because a
    /// table holds its size or because the layout grows past the forecast, never retries. The
    /// caller then starts the GPU's objects again and records the frame.
    pub(crate) fn can_retry(&self, forecast: usize, active: u32, changed: bool) -> bool {
        self.halted.is_some()
            && (changed
                || active < self.halted_sources
                || (forecast < self.halted_forecast && forecast < self.halted_bound))
    }
}

/// Where a frame builder keeps the material table on the GPU.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MaterialStorage {
    /// A storage buffer of rows, and a data texture of the custom values with one row of texels
    /// per material, by their ids: the WebGPU path.
    Buffer { table: u32, values: u32 },
    /// A data texture with one row of texels per material, then one per material's custom
    /// values, by texture id: the WebGL2 path.
    Texture(u32),
}

/// The lights, the background and the fog.
#[derive(Clone, Copy, Debug)]
struct Lighting {
    sun_direction: [f32; 4],
    sun_color: [f32; 4],
    /// The directional lights after the main one, which cast no shadows: each one's travel
    /// direction and its exposed color. Their count is the sun color's fourth float.
    fill_direction: [[f32; 4]; MAX_FILL_DIRECTIONAL_LIGHTS],
    fill_color: [[f32; 4]; MAX_FILL_DIRECTIONAL_LIGHTS],
    ambient: [f32; 4],
    /// The light that the hemisphere lights add along each world axis, as the frame's uniform
    /// holds it.
    hemisphere: [[f32; 4]; 3],
    /// The main directional light's shadows, or `None` when it casts none.
    sun_shadow: Option<SunShadow>,
    /// The shadow distance held by the automatic ladder while the sun names none, in meters, or 0
    /// before the first frame that resolved it.
    auto_shadow_distance: f32,
    shadow_quality: ShadowQuality,
    /// Linear background color, or `None` before the sketch sets one.
    background: Option<[f32; 3]>,
    fog: Option<Fog>,
}

/// How frames reach the canvas, fixed when the builder starts: the target that scene passes draw
/// into, the anti-aliasing mode, and whether the canvas is transparent.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CanvasOutput {
    pub scene_color: SceneColor,
    /// How the scene's edges are smoothed, which sets the samples of its color and depth targets.
    pub antialias: Antialias,
    /// True when the canvas shows the page behind it where nothing draws: it holds premultiplied
    /// alpha, and it stays clear until the sketch sets a background.
    pub transparent: bool,
}

/// The layouts a frame builds besides the scene's, which its passes draw.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct LayoutWanted {
    /// The outlined objects, which the outline view draws into the mask.
    pub outlines: bool,
    /// The objects whose material has a scatter radius, which the subsurface view draws.
    pub scatters: bool,
    /// The objects whose material keeps its display color, which the tone view draws into the
    /// mask.
    pub tones: bool,
    /// True when the scene's draws get their motion pipelines.
    pub motion: bool,
}

/// What identifies one computation of the aerial perspective's values: the sky's generation, the
/// camera's height and the view's light, and whether the sky colors the fog. The values stay
/// cached while all of these hold, across frames and views.
#[derive(Clone, Copy, PartialEq)]
struct AerialKey {
    sky: u32,
    y: u32,
    light: u32,
    fog: bool,
}

/// One cached computation and the key it answers.
#[derive(Clone, Copy)]
struct AerialEntry {
    key: AerialKey,
    value: AerialUniform,
}

/// The last few computations of the aerial perspective's values. A frame asks many times for the
/// same camera view, and its mirror and probe views add other heights; a small set keeps them all
/// without allocating.
const AERIAL_CACHE_SLOTS: usize = 4;

#[derive(Default)]
struct AerialCache {
    entries: [Option<AerialEntry>; AERIAL_CACHE_SLOTS],
    next: usize,
}

/// What the sketch sets and changes rarely: meshes, materials, textures, the views, the lights, the
/// fog and the output settings.
pub struct SceneSettings {
    meshes: MeshStorage,
    materials: MaterialTable,
    textures: TextureStore,
    /// The bind group of each material's maps, by material id, for the standard materials with a
    /// live map and the custom materials with textures, and 0 for the others.
    map_groups: Vec<u32>,
    /// The units that a standard material's maps share, or 0 where each map slot has a binding
    /// of its own (see [`SceneSettings::share_map_units`]).
    shared_map_units: usize,
    /// What the camera's view draws behind every object, over the background color.
    background: Option<Background>,
    /// The layer that an add-on draws over the background, from the template the page sent.
    sky_layer: Option<SkyLayer>,
    /// The map of the real stars that the physical sky draws.
    star_map: Option<StarMap>,
    /// The first GPU id of the ring of buffers that a sky map's light capture reads back into.
    sky_light_buffers: u32,
    /// The control slot that a capture raises once its coefficients are in engine memory.
    sky_light_slot: u32,
    /// The page's run of the bounce light's measure and the control slot that a count raises, while
    /// the page measures.
    bounce_measure: Option<(u32, u32)>,
    /// The CPU model of the physical sky's air, once the scene drew a physical sky.
    air: Option<AirModel>,
    /// The surfaces that show each mirror, and the ground that may hide them.
    sight: Sight,
    /// True while the quality settings draw the physical sky, else the analytic sky stands in.
    physical_sky: bool,
    /// The steps of each ray of the sky's volumetric cloud tier, which the quality settings set: 0
    /// draws the flat layer.
    cloud_steps: u32,
    /// True while the physical sky's tables and the cloud noise field stay on the GPU in frames that
    /// draw neither.
    keep_sky_tiers: bool,
    /// Whether the frame builds another preset ahead, and whether such builds stall the frames.
    builds_ahead: BuildsAhead,
    /// True while the clouds draw with the reference march.
    cloud_reference: bool,
    /// True while each camera view draws a depth prepass before its opaque pass, which the
    /// quality settings set. Ambient occlusion, contact shadows, the bounce light and screen-space
    /// reflections still draw it while they run, as they read its depth.
    depth_prepass: bool,
    /// True while the mirror views draw the depth prepass too.
    mirror_prepass: bool,
    /// The analytic sky that stands in for the physical sky, and the factor of its light, while the
    /// quality settings turn the physical sky off.
    stand_in: Option<(crate::background::Sky, f32)>,
    /// The last analytic stand-in, kept so repeated sky values skip the physical sky's light march.
    stand_in_cache: StandInCache,
    /// The aerial perspective's values for the last few heights and lights, so a frame's views
    /// share their sky marches.
    aerial_cache: Mutex<AerialCache>,
    /// Counts the changes to the sky that alter the aerial perspective's values.
    sky_generation: u32,
    /// The physical sky's one haze color, before the background's intensity, and the sky's
    /// generation that it belongs to, for a fog that takes the sky's color.
    haze: Option<([f32; 3], u32)>,
    /// The views, the camera's first.
    views: Vec<View>,
    /// The names that each view gives the render graph, by view.
    view_names: Vec<ViewNames>,
    /// The compute passes that the settings took so far, which numbers each.
    passes_added: u32,
    lighting: Lighting,
    /// Which shadow cascades draw in each frame, and what the shadow map's layers hold.
    shadow_schedule: CascadeSchedule,
    /// True while the last frame with shadows drew soft edges.
    soft_shadows: bool,
    /// How the cascades' shadow map stores depth.
    cascade_depth: CascadeDepth,
    /// The casters that move in every frame, which keep far cascades drawing.
    moving_casters: MovingCasters,
    /// The kept maps of the casters that do not.
    still_shadows: StillShadows,
    canvas: CanvasOutput,
    /// The canvas size and render scale of the last recorded frame, which a region read checks
    /// against.
    last_canvas: Option<((u32, u32), RenderScale)>,
    output: Output,
    /// Bloom's settings while the sketch turns it on.
    bloom: Option<Bloom>,
    /// The size of bloom's base, which the quality settings set, and the governor's halvings of it.
    bloom_chain: ChainFrame,
    /// The most morph weights of each object that a builder whose vertex shaders morph keeps.
    morph_cap: u32,
    /// The pick that the next recorded frame draws, until that frame copies its ids back into
    /// engine memory.
    pick: Option<crate::pick::PickRequest>,
    /// The read of a compute pass's texture that the next recorded frame copies.
    pass_read: Option<crate::readback::PassRead>,
    /// Ambient occlusion's settings while the sketch turns it on.
    ao: Option<Ao>,
    /// The size of ambient occlusion's targets, as a share of the render size each way, which the
    /// quality settings set: 0 draws none.
    ao_scale: f32,
    /// The steps of each march of the main directional light's contact shadows, which the quality
    /// settings set: 0 draws none.
    contact_steps: u32,
    /// Capsule shadows' strength: how much of the ambient light a capsule hides at most, from 0 to
    /// 1, where 0 draws none.
    capsule_strength: f32,
    /// Depth of field's settings while the sketch turns it on.
    dof: Option<Dof>,
    /// The taps of depth of field's gather, which the quality settings set.
    dof_taps: u32,
    /// Motion blur's settings while the sketch turns it on.
    motion_blur: Option<MotionBlur>,
    /// The taps of motion blur's gather, which the quality settings set: 0 draws none.
    motion_blur_samples: u32,
    /// What the camera saw in the last frame that motion blur drew.
    blur_history: BlurHistory,
    /// The taps of each step of the subsurface blur, which the quality settings set: 0 draws none.
    subsurface_taps: u32,
    /// Screen-space reflections' settings while the sketch turns them on.
    ssr: Option<Ssr>,
    /// The size of screen-space reflections' grid, as a share of the render size each way, which
    /// the quality settings set: 0 draws none.
    ssr_scale: f32,
    /// The most steps of screen-space reflections' march, which the quality settings set.
    ssr_steps: u32,
    /// The rays that each texel of screen-space bounce light gathers, which the quality settings
    /// set: 0 draws none.
    bounce_rays: u32,
    /// The automatic exposure's settings while the sketch turns it on.
    auto_exposure: Option<AutoExposure>,
    /// The meter of automatic exposure, which the quality settings set.
    exposure_meter: Meter,
    /// Local exposure's settings, or `None` while the sketch keeps it off.
    local_exposure: Option<LocalExposure>,
    /// The volumetric fog's settings while the sketch turns it on.
    fog_volume: Option<Volumetric>,
    /// The scene's local fog volumes, which the volumetric fog reads inside them.
    fog_local_volumes: LocalFogSet,
    /// The slices of the volumetric fog's grid, which the quality settings set: 0 draws none.
    fog_slices: u32,
    /// The governor's halvings of the slices that a frame draws.
    fog_halvings: u32,
    /// Temporal anti-aliasing's settings while the sketch turns it on (a prototype).
    taa: Option<Taa>,
    /// What the camera saw in the last frame that temporal anti-aliasing drew.
    taa_last: Option<LastView>,
    /// The camera's offset in this frame, in pixels, while temporal anti-aliasing draws.
    taa_jitter: [f32; 2],
    /// The frames that temporal anti-aliasing has resolved since it turned on, which keep its
    /// history out of the frame until both halves hold a frame.
    taa_frames: u32,
    /// The exposure that the last frame that temporal anti-aliasing drew resolved at.
    taa_exposure: f32,
    /// How much the camera's cloud history holds from frame to frame.
    clouds: CloudHistoryState,
    /// The clouds of the frame and the frames that a history of them averages, while the camera
    /// keeps a history: the mirrors show the same clouds.
    cloud_source: Option<(CloudSource, u32)>,
    /// How much the mirrors' cloud histories hold from frame to frame.
    mirror_clouds: [MirrorHistory; MIRRORS],
    /// The color grading table while the sketch sets one.
    lut: Option<Lut>,
    /// The built-in grading table's texture while the sketch sets grading values. A job worker
    /// baked the values into it.
    grade: Option<Handle>,
    /// The vignette while the sketch turns it on.
    vignette: Option<Vignette>,
    /// The sharpening's strength while the sketch turns it on, from 0 for off to 1 for the most.
    sharpen: Option<f32>,
    /// The scene's environment while the sketch sets one.
    environment: Option<Environment>,
    /// The scene's light probe grid while the sketch sets one.
    probe_grid: Option<ProbeGrid>,
    /// The environment maps of the scene's sky.
    sky_maps: SkyMaps,
    /// The scene's reflection probes.
    probes: Probes,
    /// The six capture views of reflection probes, by face, while the scene has a probe.
    probe_views: Option<[ViewId; 6]>,
    /// The frame whose probe capture the views were set up for.
    probe_frame: Option<u32>,
    /// The outline's settings while the sketch turns it on.
    outline: Option<Outline>,
    /// The sketch's custom effects, in the order they run.
    effects: Vec<Effect>,
    /// How the sketch joins its effects into groups and folds them into the final pass.
    effect_joins: EffectJoins,
    /// The first template of the sketch's custom tone curve, while it sets one.
    tone_curve: Option<u32>,
    /// The sketch time in seconds, the seconds since the frame before, and the frame's number as
    /// the bits of a `u32`, as the frame uniform holds them.
    clock: [f32; 4],
    /// True when the render scale may drop below the whole canvas.
    render_scaling: bool,
    /// Device pixels per CSS pixel, which size sprites given in pixels of the screen.
    pixel_ratio: f32,
    /// How the point and spot lights' shadow atlas is set up.
    tiles: TileSettings,
    /// The GPU bytes that the shadow maps may take, or 0 for no limit.
    shadow_limit: u64,
    /// The sides that the last frame's shadow maps drew at under that limit.
    shadow_fit: ShadowFit,
    /// The materials' shading, or a debug view in its place.
    debug_view: DebugView,
    /// What the debug switches force in the material rows that the GPU reads.
    row_switches: RowSwitches,
    /// The copy of the changed material rows with the switches' values, while a switch forces one.
    switched_rows: Vec<f32>,
    /// The material that every mesh of the main pass draws with in place of its own, or
    /// [`NO_MATERIAL`] for none.
    override_material: u32,
    /// True when materials with parallax draw it, as the quality preset says.
    parallax_wanted: bool,
    /// The materials whose build with or without parallax is lost, so they draw the other way.
    other_parallax: Vec<u32>,
    /// True when the camera draws the blended surfaces in its moment transparency layer, as the
    /// quality preset says.
    moment_transparency: bool,
    /// True when a material moved its casters' vertices since the last frame, so every shadow
    /// cascade and tile draws again.
    casters_moved: bool,
    /// True when the point and spot lights' tiles draw again in this frame, for the same reason.
    tiles_stale: bool,
    /// The cascades' count and size and the tiles' shape that the shadow tint map holds, while a
    /// material casts a tinted shadow.
    tint_shape: Option<([u32; 2], AtlasShape)>,
    /// The frame that last created pipelines in a scene with tinted shadows, until they are built.
    tint_pipelines: Option<u32>,
    /// The casters whose shapes changed since the last frame without a move of their own.
    reshaped: ReshapedCasters,
    /// The camera object and lens that fit the main directional light's cascades in place of the
    /// camera's view, for the debug API's shadow camera.
    shadow_camera: Option<(Handle, Lens)>,
    /// How many times the targets of mirror views without a size of their own halve the render
    /// size, which the quality settings set.
    mirror_halvings: u8,
    /// The area lights' tables and the lights' images, and their texture's state.
    light_tables: LightTables,
    /// How the sky's clouds shade the scene, or none while they cast no shadows.
    cloud_shadows: Option<CloudShadows>,
    /// The height map of the terrain's far sun shadow.
    land_shadow: LandShadow,
    /// The builds that the opaque objects draw with, and the ones that the settings want.
    switches: Switches,
    /// The builds that the objects draw with under the frame's lights and sky.
    pub(crate) object_shading: ObjectShading,
    /// The most area lights that one frame shades, which the quality settings set.
    area_light_cap: u32,
    /// True while the GPU may fit the light clusters' depth slices to the depth it measured, which
    /// the quality settings set.
    light_fit: bool,
    /// True when the last gather found an area light whose tables have arrived.
    area_wanted: bool,
    /// The layers whose objects decals mark. An object on another layer too draws again after the
    /// decals, over its own pixels.
    decal_layers: u32,
    /// The particle systems of the particles add-on.
    particles: ParticleTable,
    /// The draws that make their vertices from a vertex count alone.
    vertex_draws: VertexDrawTable,
    /// The draws of an add-on feature whose instance count the GPU writes.
    feature_instances: FeatureInstanceTable,
    /// The meshes with levels of detail.
    levels: Levels,
    /// The meshes whose finer levels a loader still waits on, and the levels that the views picked
    /// since each watch began.
    stage_watches: crate::levels::StageWatches,
    /// The meshes' trees of cluster patches, which large static meshes draw instead of their whole
    /// triangle lists.
    patches: crate::patches::PatchStorage,
    /// How the levels of detail are picked, which the quality settings set. The views pick by
    /// [`Self::level_quality`], which holds a raise until its fades are built.
    level_quality: LevelQuality,
    /// The render scale that the levels of detail pick by: the frame's, which the WebGL2 builder's
    /// culling, which runs at the canvas's full size, would not see otherwise.
    level_scale: RenderScale,
    /// How still the camera's view is: the frames it has accumulated. The vertex shaders of the
    /// scene's meshes draw each frame of a still view with the jitter of its sample, so the frames
    /// average to a sharper image (see [`crate::still`]).
    still: crate::still::Still,
    /// True while the page lets a still view accumulate its frames, which the image tests and hold
    /// mode turn off.
    still_enabled: bool,
    /// True while the page asks the layouts to list the pipelines that measured levels fade with
    /// once the governor raises their threshold: while it records its shader list, and after the
    /// first frame of a governed start whose builds do not stall its frames. A raise that starts
    /// those fades asks for them itself ([`Self::step_switches`]).
    lists_fades: bool,
}

/// How objects and batches pick their meshes' levels of detail.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LevelQuality {
    /// The error in pixels under which a coarser level draws, in the views of cameras, and the
    /// size below which a bound draws nothing. 0 draws every mesh's base level.
    pub threshold: f32,
    /// The error in texels of a shadow map under which a caster's coarser level and coarser
    /// patches draw in that map's view, and the size below which a caster draws nothing there. 0
    /// draws every caster's base level and finest patches.
    pub shadow_threshold: f32,
    /// The size in pixels of a median leaf card at which a mesh of leaf cards starts to thin its
    /// cards, in every view, times the quality's own threshold, which the governor's raise leaves
    /// out. 0 keeps every card.
    pub card_pixels: f32,
    /// The most drawn pixels to a CSS pixel that `card_pixels` counts for: a denser picture starts
    /// to thin its cards as one of this density does. 1 counts drawn pixels, whatever the screen.
    pub card_ratio: f32,
    /// True when a source's distance band fades at each edge. A level's own hand-over fades
    /// where the level says so, whatever this setting.
    pub distance_bands: bool,
    /// True when the frame-time governor raised `threshold` above the quality setting's own.
    pub governed: bool,
}

impl LevelQuality {
    /// True when a measured level hands over in a fading band: the governor raised the threshold,
    /// and past the point where a measured switch shows. A preset's own threshold never makes a
    /// measured level fade, so a preset pays for no second draw until its frames run late.
    fn measured_fades(&self) -> bool {
        self.governed && self.threshold > MEASURED_FADE_FROM
    }
}

impl Default for LevelQuality {
    fn default() -> Self {
        Self {
            threshold: 1.0,
            shadow_threshold: 1.0,
            card_pixels: 0.0,
            card_ratio: 1.0,
            distance_bands: true,
            governed: false,
        }
    }
}

/// The depth bias of a caster that draws both its faces, away from the light. The part that grows
/// with the face's depth slope covers the reach of the widest filter, so a lookup beside a texel
/// does not find the face's own depth in front of it. The steps of stored depth cover the rounding
/// of a face that the light meets head on, which has no slope.
const BOTH_FACES_BIAS: DepthBias = DepthBias {
    constant: -4,
    slope_bits: (-3.0f32).to_bits(),
};

impl SceneSettings {
    /// Settings with no scene content yet, whose cascades' shadow map stores `cascade_depth`.
    pub fn new(
        meshes: MeshStorage,
        max_materials: u32,
        textures: TextureStore,
        canvas: CanvasOutput,
        cascade_depth: CascadeDepth,
    ) -> Self {
        Self {
            meshes,
            materials: MaterialTable::with_capacity(max_materials),
            textures,
            map_groups: Vec::new(),
            shared_map_units: 0,
            background: None,
            sky_layer: None,
            star_map: None,
            sky_light_buffers: 0,
            sky_light_slot: 0,
            bounce_measure: None,
            air: None,
            sight: Sight::default(),
            physical_sky: true,
            cloud_steps: 0,
            keep_sky_tiers: false,
            builds_ahead: BuildsAhead::default(),
            cloud_reference: false,
            depth_prepass: false,
            mirror_prepass: false,
            stand_in: None,
            stand_in_cache: StandInCache::default(),
            aerial_cache: Mutex::new(AerialCache::default()),
            sky_generation: 0,
            haze: None,
            views: vec![View::default()],
            view_names: vec![ViewNames::default()],
            passes_added: 0,
            lighting: Lighting {
                sun_direction: [0.0, -1.0, 0.0, 0.0],
                sun_color: [0.0; 4],
                fill_direction: [[0.0, -1.0, 0.0, 0.0]; MAX_FILL_DIRECTIONAL_LIGHTS],
                fill_color: [[0.0; 4]; MAX_FILL_DIRECTIONAL_LIGHTS],
                ambient: [0.0; 4],
                hemisphere: [[0.0; 4]; 3],
                sun_shadow: None,
                auto_shadow_distance: 0.0,
                shadow_quality: ShadowQuality::default(),
                background: None,
                fog: None,
            },
            shadow_schedule: CascadeSchedule::default(),
            soft_shadows: false,
            cascade_depth,
            moving_casters: MovingCasters::default(),
            still_shadows: StillShadows::default(),
            canvas,
            last_canvas: None,
            output: Output::default(),
            bloom: None,
            bloom_chain: ChainFrame::default(),
            morph_cap: u32::MAX,
            still: crate::still::Still::default(),
            still_enabled: true,
            lists_fades: false,
            ao: None,
            ao_scale: ao::MAX_SCALE,
            contact_steps: 0,
            capsule_strength: crate::capsule::DEFAULT_STRENGTH,
            dof: None,
            dof_taps: dof::TAP_COUNTS[1],
            motion_blur: None,
            motion_blur_samples: motion_blur::SAMPLE_COUNTS[1],
            blur_history: BlurHistory::default(),
            subsurface_taps: subsurface::TAP_COUNTS[1],
            ssr: None,
            ssr_scale: ao::MAX_SCALE,
            ssr_steps: ssr::DEFAULT_STEPS,
            bounce_rays: 0,
            auto_exposure: None,
            exposure_meter: Meter::default(),
            local_exposure: None,
            fog_volume: None,
            fog_local_volumes: LocalFogSet::default(),
            fog_slices: fog_volume::SLICE_COUNTS[1],
            fog_halvings: 0,
            taa: None,
            taa_last: None,
            taa_jitter: [0.0; 2],
            taa_frames: 0,
            taa_exposure: 1.0,
            clouds: CloudHistoryState::default(),
            cloud_source: None,
            mirror_clouds: [MirrorHistory::default(); MIRRORS],
            lut: None,
            grade: None,
            vignette: None,
            sharpen: None,
            environment: None,
            probe_grid: None,
            sky_maps: SkyMaps::default(),
            probes: Probes::default(),
            probe_views: None,
            probe_frame: None,
            outline: None,
            effects: Vec::with_capacity(MAX_EFFECTS),
            effect_joins: EffectJoins::default(),
            tone_curve: None,
            clock: [0.0; 4],
            render_scaling: false,
            pixel_ratio: 1.0,
            tiles: TileSettings::default(),
            shadow_limit: 0,
            shadow_fit: ShadowFit::default(),
            debug_view: DebugView::Lit,
            row_switches: RowSwitches::default(),
            switched_rows: Vec::new(),
            override_material: NO_MATERIAL,
            parallax_wanted: true,
            other_parallax: Vec::new(),
            moment_transparency: false,
            casters_moved: false,
            tiles_stale: false,
            tint_shape: None,
            tint_pipelines: None,
            reshaped: ReshapedCasters::default(),
            shadow_camera: None,
            decal_layers: ALL_LAYERS,
            mirror_halvings: 1,
            light_tables: LightTables::default(),
            cloud_shadows: None,
            land_shadow: LandShadow::default(),
            switches: Switches::default(),
            object_shading: ObjectShading::default(),
            area_light_cap: DEFAULT_AREA_LIGHT_CAP,
            light_fit: true,
            area_wanted: false,
            particles: ParticleTable::default(),
            vertex_draws: VertexDrawTable::default(),
            feature_instances: FeatureInstanceTable::default(),
            levels: Levels::default(),
            stage_watches: crate::levels::StageWatches::default(),
            patches: crate::patches::PatchStorage::default(),
            level_quality: LevelQuality::default(),
            level_scale: RenderScale::FULL,
            pick: None,
            pass_read: None,
        }
    }

    /// The pick that the next recorded frame draws, if one waits.
    pub fn pick(&self) -> Option<crate::pick::PickRequest> {
        self.pick
    }

    /// Makes the next recorded frame draw a pick.
    pub fn set_pick(&mut self, request: crate::pick::PickRequest) {
        self.pick = Some(request);
    }

    /// Takes the pick that a frame recorded, once its read is on that frame's list.
    pub fn take_pick(&mut self) -> Option<crate::pick::PickRequest> {
        self.pick.take()
    }

    /// True while a pick waits for a frame.
    pub fn picking(&self) -> bool {
        self.pick.is_some()
    }

    /// The read of a compute pass's region that the next recorded frame copies, if one waits.
    pub fn pass_read(&self) -> Option<crate::readback::PassRead> {
        self.pass_read
    }

    /// Makes the next recorded frame copy a region of a compute pass's texture.
    pub fn set_pass_read(&mut self, read: crate::readback::PassRead) {
        self.pass_read = Some(read);
    }

    /// Takes the read that a frame recorded, once its copy is on that frame's list.
    pub fn take_pass_read(&mut self) -> Option<crate::readback::PassRead> {
        self.pass_read.take()
    }

    /// Sets how the sky's clouds shade the scene, from the next frame on, or `None` for no shadows.
    pub fn set_cloud_shadows(&mut self, shadows: Option<CloudShadows>) {
        self.cloud_shadows = shadows;
        if shadows.is_some() {
            self.light_tables.keep_maps();
        }
    }

    /// Sets the height map of the terrain's far sun shadow from `heights`, row by row from the
    /// ground's low z corner, or clears it with `None`. Returns false for a map that does not fit
    /// the height layer.
    pub fn set_height_map(&mut self, map: Option<HeightMap>, heights: &[f32]) -> bool {
        match map {
            Some(map) => {
                if !self.light_tables.set_height(map.resolution, heights) {
                    return false;
                }
                let max = heights.iter().copied().fold(f32::NEG_INFINITY, f32::max);
                self.land_shadow.set(Some(map), max)
            }
            None => {
                self.light_tables.set_height(0, &[]);
                self.land_shadow.set(None, 0.0)
            }
        }
    }

    /// Sets the trace steps of each height-map far shadow ray.
    pub fn set_land_shadow_steps(&mut self, steps: u32) {
        self.land_shadow.set_steps(steps);
    }

    /// Records the frame's height-map far shadow values into the shadow settings buffer `buffer`.
    #[optimize(size)]
    pub(crate) fn record_land_shadow(
        &mut self,
        list: &mut null3d_gpu::drawlist::DrawList,
        arena: &mut UploadArena,
        buffer: u32,
        camera: [f32; 3],
    ) -> Result<(), RecordError> {
        self.land_shadow.record(list, arena, buffer, camera)
    }

    /// Forgets the height-map far shadow values after the GPU is replaced.
    pub fn reset_land_shadow_gpu(&mut self) {
        self.land_shadow.reset_gpu();
    }

    /// Takes the builds that this frame's lights, sky and preset want for the scene's objects, where
    /// `shadows` says whether a light casts shadows. See [`ObjectShading::step`].
    pub(crate) fn step_objects(
        &mut self,
        shadows: bool,
        at_once: bool,
        lost: bool,
        pipelines: &PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        let wanted = ObjectBuilds {
            shadows,
            clouds: self.cloud_shadows.is_some(),
            areas: self.area_wanted,
            parallax: self.parallax_wanted,
        };
        self.object_shading
            .step(wanted, at_once, lost, pipelines, pipelines_built)
    }

    /// Takes the builds of the opaque objects that this frame's settings want: `prepass` and `mask`
    /// as the frame's passes ask, and the levels' fades. See [`Switches::step`].
    pub(crate) fn step_switches(
        &mut self,
        prepass: bool,
        mask: bool,
        at_once: bool,
        pipelines_built: u32,
        built: impl FnOnce() -> bool,
    ) -> bool {
        let mirrors = self.views.iter().any(|view| view.mirrored().is_some());
        let wanted = Builds {
            prepass,
            alone: prepass && mirrors && !self.mirror_prepass,
            mask,
            bands: self.level_quality.distance_bands,
            measured: self.level_quality.measured_fades(),
        };
        self.switches.step(wanted, at_once, pipelines_built, built)
    }

    /// Notes that `frame` built the layouts again. See [`Switches::listed`]. While the objects wait for
    /// the builds of a light, the sky or relief, no build of before that change stands ready for a
    /// setting that comes back.
    pub(crate) fn listed_builds(&mut self, frame: u32, same_objects: bool) {
        let same = same_objects && !self.object_shading.waits();
        self.switches.listed(frame, same);
    }

    /// The builds that the opaque objects draw with, and the ones that a switch waits for.
    pub(crate) fn switches(&self) -> Switches {
        self.switches
    }

    /// How the sky's clouds shade the scene, or `None` while they cast no shadows.
    pub fn cloud_shadows(&self) -> Option<&CloudShadows> {
        self.cloud_shadows.as_ref()
    }

    /// The direction that the main directional light's rays travel in.
    pub(crate) fn sun_direction(&self) -> [f32; 4] {
        self.lighting.sun_direction
    }

    /// The area lights' tables and the lights' images.
    pub fn light_tables(&self) -> &LightTables {
        &self.light_tables
    }

    /// The area lights' tables and the lights' images, for the sketch thread to fill and the frame
    /// builders to upload.
    pub fn light_tables_mut(&mut self) -> &mut LightTables {
        &mut self.light_tables
    }

    /// The most area lights that one frame shades: the ones that give the camera the most light
    /// when more are visible, as the light grid ranks them.
    pub fn area_light_cap(&self) -> u32 {
        self.area_light_cap
    }

    /// Sets the most area lights that one frame shades, from the next frame on.
    pub fn set_area_light_cap(&mut self, cap: u32) {
        self.area_light_cap = cap;
    }

    /// True while the GPU may fit the light clusters' depth slices to the depth it measured.
    pub fn light_fit(&self) -> bool {
        self.light_fit
    }

    /// Leaves the light clusters' slices on the CPU's, or lets the GPU fit them to the measured
    /// depth, from the next frame on.
    pub fn set_light_fit(&mut self, fit: bool) {
        self.light_fit = fit;
    }

    /// Makes the standard material's maps share the first `units` bindings of their bind group,
    /// as WebGL2's standard material samples them: maps whose textures share an array and a
    /// sampler share a unit, and each map's layer in its material's row names its unit.
    pub fn share_map_units(&mut self, units: usize) {
        self.shared_map_units = units;
    }

    /// The frame's clock: the sketch time and the seconds since the frame before, in seconds,
    /// and the frame's number.
    pub fn set_clock(&mut self, time: f32, delta: f32, frame: u32) {
        self.clock = [time, delta, f32::from_bits(frame), 0.0];
    }

    /// How frames reach the canvas.
    /// The canvas size and render scale of the last recorded frame, which a read of a pass's region
    /// checks its region against before the next frame records.
    pub fn last_frame_size(&self) -> Option<((u32, u32), RenderScale)> {
        self.last_canvas
    }

    /// Notes the canvas size and render scale that the frame about to be recorded draws at.
    pub fn set_last_frame_size(&mut self, canvas: (u32, u32), scale: RenderScale) {
        self.last_canvas = Some((canvas, scale));
    }

    pub fn canvas(&self) -> CanvasOutput {
        self.canvas
    }

    /// Takes a new scene color and anti-aliasing mode, with the canvas's transparency, and returns
    /// how frames reach the canvas now.
    pub(crate) fn switch_canvas(
        &mut self,
        scene_color: SceneColor,
        antialias: Antialias,
    ) -> CanvasOutput {
        self.canvas = CanvasOutput {
            scene_color,
            antialias,
            ..self.canvas
        };
        self.canvas
    }

    /// The exposure and the tone mapping.
    pub fn output(&self) -> Output {
        self.output
    }

    /// The exposure and the tone mapping that frames draw with: none in a debug view, whose
    /// colors reach the canvas as its shader writes them.
    pub fn drawn_output(&self) -> Output {
        if self.debug_view.is_debug() {
            Output {
                tone_mapping: ToneMapping::None,
                exposure: 1.0,
            }
        } else {
            self.output
        }
    }

    /// The materials' shading, or the debug view that draws in its place.
    pub fn debug_view(&self) -> DebugView {
        self.debug_view
    }

    /// Sets what the debug switches force in the material rows that the GPU reads, from the next
    /// recorded frame on, for every material, those made later too. A change uploads every row
    /// again; the core's own rows keep their values, so switches that force nothing restore them.
    pub fn set_row_switches(&mut self, switches: RowSwitches) {
        if switches != self.row_switches {
            self.row_switches = switches;
            self.materials.mark_changed();
            if switches.forces_nothing() {
                self.switched_rows = Vec::new();
            }
        }
    }

    /// Lets materials with parallax draw it, or draws them with their displacement alone, from the
    /// first frame on that has the pipelines for it.
    pub fn set_parallax(&mut self, on: bool) {
        self.parallax_wanted = on;
    }

    /// Finds the materials that ask for parallax and whose build for what the preset wants is lost.
    /// Each draws the other way, with all its objects, as the two ways read different map groups.
    fn find_other_parallax(&mut self, pipelines: &PipelineCache) {
        self.other_parallax.clear();
        if !pipelines.lacks_any() {
            return;
        }
        let parallax = self.object_shading.drawn().parallax;
        let lost: Vec<PipelineKey> = pipelines
            .unanswered()
            .filter(|key| key.parallax() == Some(parallax))
            .copied()
            .collect();
        for id in 0..self.materials.len() {
            if self.materials.is_live(id)
                && self.asks_parallax(id)
                && lost.iter().any(|key| self.may_draw(id, key))
            {
                self.other_parallax.push(id);
            }
        }
    }

    /// True when material `id` may draw with the pipeline of `key`: the two agree on the features
    /// that a material alone decides. A pass may leave out a material's mask, so a pipeline without
    /// one fits a masked material too.
    fn may_draw(&self, id: u32, key: &PipelineKey) -> bool {
        const OWN: u32 = permutation::BUMP | permutation::COAT_SHEEN | permutation::TRANSLUCENCY;
        const MASKS: u32 = permutation::ALPHA_MASK | permutation::ALPHA_HASH;
        let rows = key.permutation & permutation::ROW_VALUES != 0;
        self.shading_key_of(key.vertex_format, id, rows)
            .is_some_and(|(drawn, ..)| {
                drawn.template == key.template
                    && (drawn.permutation ^ key.permutation) & OWN == 0
                    && key.permutation & MASKS & !drawn.permutation == 0
            })
    }

    /// Draws the blended surfaces in the camera's moment transparency layer, or back to front in
    /// the transparent pass, from the next frame on. Returns true when the choice changed, so the
    /// caller declares the frame's passes again. The setting is fixed at the start, so a change
    /// never happens in a frame loop.
    pub fn set_moment_transparency(&mut self, on: bool) -> bool {
        std::mem::replace(&mut self.moment_transparency, on) != on
    }

    /// True when the camera draws the blended surfaces in its moment transparency layer.
    pub fn moment_transparency(&self) -> bool {
        self.moment_transparency
    }

    /// True when a material, by id, draws parallax where its mesh has texture coordinates: it asks
    /// for it, and the quality preset allows it, unless the build for that is lost.
    fn draws_parallax(&self, id: u32) -> bool {
        self.asks_parallax(id)
            && self.object_shading.drawn().parallax != self.other_parallax.contains(&id)
    }

    /// True when a material, by id, takes parallax where the quality preset allows it: it asks for
    /// it, its displacement map lives, and it is an opaque or masked surface that draws triangles.
    fn asks_parallax(&self, id: u32) -> bool {
        let features = self.materials.features(id);
        let unfit = feature::WIREFRAME | feature::TRANSMISSION | feature::BLEND;
        features & feature::PARALLAX != 0 && features & unfit == 0 && self.displaces(id)
    }

    /// The material that every mesh of the main pass draws with in place of its own, as an engine
    /// id, or [`NO_MATERIAL`] for none.
    pub fn override_material(&self) -> u32 {
        self.override_material
    }

    /// Draws every mesh of the main pass with `material` in place of its own, or with its own
    /// materials with [`NO_MATERIAL`], from the next rebuild of the draw tables on. The override
    /// counts as a user of its material. Returns true when the choice changed, so the caller
    /// rebuilds the draw tables.
    ///
    /// # Errors
    /// [`MaterialError::Unknown`] for an id that names no live material, which changes nothing.
    pub fn set_override_material(&mut self, material: u32) -> Result<bool, MaterialError> {
        if material == self.override_material {
            return Ok(false);
        }
        self.add_material_user(material)?;
        let old = std::mem::replace(&mut self.override_material, material);
        self.remove_material_user(old)
            .expect("the override holds its material");
        Ok(true)
    }

    /// Counts one more user of a material by engine id, counting from 1, or of none for
    /// [`NO_MATERIAL`].
    ///
    /// # Errors
    /// [`MaterialError::Unknown`] for an id that names no live material.
    pub fn add_material_user(&mut self, material: u32) -> Result<(), MaterialError> {
        match material.checked_sub(1) {
            Some(id) => self.materials.add_user(id),
            None => Ok(()),
        }
    }

    /// Moves one user from material `from` to material `to`, by engine ids counting from 1, either
    /// [`NO_MATERIAL`] for none, as one step.
    ///
    /// # Errors
    /// [`MaterialError::Unknown`] when `to` is not live or `from` has no user to lose, which
    /// changes nothing.
    pub fn move_material_user(&mut self, from: u32, to: u32) -> Result<(), MaterialError> {
        self.materials
            .move_user(from.checked_sub(1), to.checked_sub(1))
    }

    /// Counts one user fewer of a material by engine id, counting from 1, or of none for
    /// [`NO_MATERIAL`]. A destroyed material whose last user leaves gives its place back.
    ///
    /// # Errors
    /// [`MaterialError::Unknown`] for a material that has no user to lose.
    pub fn remove_material_user(&mut self, material: u32) -> Result<(), MaterialError> {
        match material.checked_sub(1) {
            Some(id) => self.materials.remove_user(id),
            None => Ok(()),
        }
    }

    /// The material that a mesh draws with in the main pass: the override material while the scene
    /// sets one, else `own` (see [`drawn_material`]).
    pub fn drawn_material(&self, own: u32) -> u32 {
        drawn_material(&self.materials, self.override_material, own)
    }

    /// Draws the scene with a debug view, or with its materials with `DebugView::Lit`, from the
    /// next rebuild of the draw tables on. The wireframe view draws each mesh part's edge list,
    /// which the meshes keep from the first time it is asked for. Returns true when the view
    /// changed, so the caller rebuilds the draw tables.
    pub fn set_debug_view(&mut self, view: DebugView) -> bool {
        if view == self.debug_view {
            return false;
        }
        self.debug_view = view;
        if view == DebugView::Wireframe {
            self.meshes.keep_edges();
        }
        true
    }

    /// Sets the exposure and the tone mapping, from the next recorded frame on.
    pub fn set_output(&mut self, output: Output) {
        self.output = output;
    }

    /// Bloom's settings while it is on, and `None` while it is off or a debug view draws, whose
    /// colors reach the canvas as its shader writes them.
    pub fn bloom(&self) -> Option<Bloom> {
        self.bloom.filter(|_| !self.debug_view.is_debug())
    }

    /// Turns bloom on with its settings, or off with `None`, from the next recorded frame on.
    pub fn set_bloom(&mut self, bloom: Option<Bloom>) {
        self.bloom = bloom;
    }

    /// The custom effects that run, in order, and none while a debug view draws, whose colors
    /// reach the canvas as its shader writes them.
    pub fn effects(&self) -> &[Effect] {
        if self.debug_view.is_debug() {
            return &[];
        }
        &self.effects
    }

    /// Sets the custom effect at place `index` in the order they run, from the next recorded frame
    /// on: a new effect at the end, or a new template or new uniforms at a place that has one.
    /// `None` removes the effect at `index` and every one after it. Places past the end, and past
    /// [`MAX_EFFECTS`], change nothing.
    pub fn set_effect(&mut self, index: usize, effect: Option<Effect>) {
        match effect {
            Some(effect) if index < self.effects.len() => self.effects[index] = effect,
            Some(effect) if index == self.effects.len() && index < MAX_EFFECTS => {
                self.effects.push(effect);
            }
            Some(_) => {}
            None => self.effects.truncate(index),
        }
    }

    /// Finds the bind group of the textures that each custom effect and each full-screen pass
    /// samples, and writes each texture's layer into its last values, -1 while its image is not on
    /// the GPU. A full-screen pass reads the targets of the views that its textures show. A builder
    /// calls it each frame before it gives the graph the effects and syncs the graph with the
    /// views, and before the texture store records, which makes a new group. It allocates nothing
    /// once each group exists.
    pub(crate) fn prepare_effect_maps(&mut self) {
        let textures = &mut self.textures;
        for effect in &mut self.effects {
            resolve_maps(textures, &mut effect.maps, &mut effect.values);
        }
        for view in &mut self.views {
            if let Some(pass) = view.fullscreen_pass_mut() {
                resolve_maps(textures, &mut pass.maps, &mut pass.values);
                let reads = pass.maps.views;
                view.target_mut().reads = reads;
            } else if let Some(pass) = view.compute_pass_mut() {
                resolve_maps(textures, &mut pass.maps, &mut pass.values);
                let reads = pass.maps.views;
                view.target_mut().reads = reads;
            }
        }
    }

    /// Writes the layer of each texture that the custom effects and full-screen passes sample into
    /// their values again, once the frame's texture work has given the passes' targets their
    /// textures and finished uploads, so a texture samples in the frame that makes it ready.
    pub(crate) fn update_post_layers(&mut self) {
        let textures = &self.textures;
        for effect in &mut self.effects {
            write_layers(textures, &effect.maps, &mut effect.values);
        }
        for view in &mut self.views {
            if let Some(pass) = view.fullscreen_pass_mut() {
                write_layers(textures, &pass.maps, &mut pass.values);
            } else if let Some(pass) = view.compute_pass_mut() {
                write_layers(textures, &pass.maps, &mut pass.values);
            }
        }
    }

    /// How the sketch joins its effects.
    pub(crate) fn effect_joins(&self) -> &EffectJoins {
        &self.effect_joins
    }

    /// Makes the `length` effects from place `place` on draw as one group with the joined shader
    /// of template `template`, from the next recorded frame on, once its pipeline is built. A
    /// template of 0 ends the group that starts there. Places past [`MAX_EFFECTS`] change nothing.
    pub fn set_effect_group(&mut self, place: usize, length: usize, template: u32) {
        if let Some(group) = self.effect_joins.groups.get_mut(place) {
            *group = if template == 0 {
                (0, 0)
            } else {
                (length.min(MAX_EFFECTS) as u8, template)
            };
        }
    }

    /// Folds the effects from place `first` on into the final pass, with the final pass's fold
    /// build of template `template`, from the next recorded frame on, while nothing reads the image
    /// between them and the pass. A template of 0 folds none.
    pub fn set_effect_fold(&mut self, first: usize, template: u32) {
        self.effect_joins.fold =
            (template != 0 && first < MAX_EFFECTS).then_some((first as u8, template));
    }

    /// The first template of the custom tone curve, while the sketch sets one and no debug view
    /// draws.
    pub(crate) fn tone_curve(&self) -> Option<u32> {
        self.tone_curve.filter(|_| !self.debug_view.is_debug())
    }

    /// Makes the final pass map HDR color with the custom tone curve whose builds take the
    /// templates from `template` on, or with the built-in curves with `None`, from the next
    /// recorded frame on.
    pub fn set_tone_curve(&mut self, template: Option<u32>) {
        self.tone_curve = template;
    }

    /// True when a live view's full-screen pass draws with a pipeline of `template`.
    fn a_view_draws_template(views: &[View], template: u32) -> bool {
        views.iter().any(|view| {
            !view.is_removed()
                && view
                    .fullscreen_pass()
                    .is_some_and(|pass| pass.template == template)
        })
    }

    /// True when a custom effect, a group of joined effects, the fold into the final pass, a view's
    /// full-screen pass, the custom tone curve or the layer over the sky draws with pipelines of
    /// `template`. A compute pass's fragment form on WebGL2 is a full-screen pass of its view.
    fn post_uses_template(&self, template: u32) -> bool {
        let joins = &self.effect_joins;
        self.effects
            .iter()
            .any(|effect| effect.template == template)
            || joins.groups.iter().any(|&(_, group)| group == template)
            || joins.fold.is_some_and(|(_, fold)| fold == template)
            || Self::a_view_draws_template(&self.views, template)
            || self
                .tone_curve
                .is_some_and(|curve| (curve..curve + 2).contains(&template))
            || self
                .sky_layer
                .is_some_and(|layer| layer.template == template)
    }

    /// The sketch time and the seconds since the frame before.
    pub(crate) fn clock_seconds(&self) -> [f32; 2] {
        [self.clock[0], self.clock[1]]
    }

    /// The size of bloom's base and the governor's halvings of it.
    pub(crate) fn bloom_chain(&self) -> ChainFrame {
        self.bloom_chain
    }

    /// Gives bloom's chain a base of `size` texels on the canvas's short side, a power of two from
    /// [`crate::bloom::MIN_SIZE`] to [`crate::bloom::MAX_SIZE`], halved `halvings` times during
    /// play, from the next recorded frame on. A new size makes the chain's targets again; the
    /// halvings make no GPU object. Either way the glow keeps its size.
    pub fn set_bloom_chain(&mut self, size: u32, halvings: u32) {
        let size = size.clamp(crate::bloom::MIN_SIZE, crate::bloom::MAX_SIZE);
        self.bloom_chain = ChainFrame {
            size: 1 << size.ilog2(),
            halvings: halvings.min(crate::bloom::LEVELS as u32 - 1),
        };
    }

    /// The most morph weights of each object that a builder whose vertex shaders morph keeps.
    pub fn morph_cap(&self) -> u32 {
        self.morph_cap
    }

    /// Keeps the `cap` largest morph weights of each object where vertex shaders morph, from the
    /// next recorded frame on, and drops the others' targets (see [`crate::morph::cap_weights`]).
    pub fn set_morph_cap(&mut self, cap: u32) {
        self.morph_cap = cap;
    }

    /// Ambient occlusion's settings while it draws: while the sketch turns it on, its scale is
    /// above 0, and no debug view draws.
    pub fn ao(&self) -> Option<Ao> {
        self.ao
            .filter(|_| self.ao_scale > 0.0 && !self.debug_view.is_debug())
    }

    /// Turns ambient occlusion on with its settings, or off with `None`, from the next recorded
    /// frame on.
    pub fn set_ao(&mut self, ao: Option<Ao>) {
        self.ao = ao;
    }

    /// The size of ambient occlusion's targets, as a share of the render size each way.
    pub fn ao_scale(&self) -> f32 {
        self.ao_scale
    }

    /// Sets the size of ambient occlusion's targets, from 0, which draws none, to
    /// [`ao::MAX_SCALE`], from the next recorded frame on. A scale above 0 draws a corner of the
    /// same targets, so it makes no GPU object.
    pub fn set_ao_scale(&mut self, scale: f32) {
        self.ao_scale = scale.clamp(0.0, ao::MAX_SCALE);
    }

    /// Screen-space reflections' settings while they draw: while the sketch turns them on, their
    /// scale is above 0, and no debug view draws.
    pub fn ssr(&self) -> Option<Ssr> {
        self.ssr
            .filter(|_| self.ssr_scale > 0.0 && !self.debug_view.is_debug())
    }

    /// Turns screen-space reflections on with their settings, or off with `None`, from the next
    /// recorded frame on.
    pub fn set_ssr(&mut self, ssr: Option<Ssr>) {
        self.ssr = ssr;
    }

    /// The size of screen-space reflections' grid, as a share of the render size each way.
    pub fn ssr_scale(&self) -> f32 {
        self.ssr_scale
    }

    /// Sets the size of screen-space reflections' grid, from 0, which draws none, to
    /// [`ao::MAX_SCALE`], from the next recorded frame on. While ambient occlusion draws too, both
    /// draw on the grid of the larger scale.
    pub fn set_ssr_scale(&mut self, scale: f32) {
        self.ssr_scale = scale.clamp(0.0, ao::MAX_SCALE);
    }

    /// Sets the most steps of screen-space reflections' march, from 1 to [`ssr::MAX_STEPS`], from
    /// the next recorded frame on. It changes only the trace's block, so it makes no GPU object.
    pub fn set_ssr_steps(&mut self, steps: u32) {
        self.ssr_steps = steps.clamp(1, ssr::MAX_STEPS);
    }

    /// Screen-space bounce light's settings while it draws: while the quality settings ask for
    /// rays, the scene color is HDR, no debug view draws, and the scene sets no light probe grid
    /// whose bounce its bake lit. The copy that its rays read holds the display's color on the
    /// 8-bit path, which is no radiance to bounce. Such a grid holds the bounce of one hour. A
    /// grid with a live bounce goes on beside it: the screen's light takes the place of the grid's
    /// bounce first, and of its sky only past that.
    pub fn bounce(&self) -> Option<Bounce> {
        (self.bounce_rays > 0
            && self.canvas.scene_color.is_hdr()
            && !self.debug_view.is_debug()
            && self.probe_grid.is_none_or(|grid| grid.live_bounce))
        .then(|| Bounce {
            rays: self.bounce_rays,
            ..Bounce::default()
        })
    }

    /// Screen-space bounce light's settings while the quality settings ask for rays, no debug view
    /// draws and the scene sets no light probe grid, or only one whose bounce is live, on either
    /// path.
    fn bounce_asked(&self) -> Option<Bounce> {
        (self.bounce_rays > 0
            && !self.debug_view.is_debug()
            && self.probe_grid.is_none_or(|grid| grid.live_bounce))
        .then(|| Bounce {
            rays: self.bounce_rays,
            ..Bounce::default()
        })
    }

    /// Sets the samples that each texel of screen-space bounce light gathers, from 0, which draws
    /// none, to [`bounce::MAX_RAYS`], from the next recorded frame on.
    pub fn set_bounce_rays(&mut self, rays: u32) {
        self.bounce_rays = rays.min(bounce::MAX_RAYS);
    }

    /// What screen-space bounce light's steps draw with in a frame of a canvas of `canvas` pixels,
    /// or `None` while it draws nothing or without a camera. On the 8-bit path, while the page
    /// counts the light's measure, the frame holds the estimate of the light that HDR color would
    /// draw, which the steps bound from the display's color for the measure alone.
    pub(crate) fn bounce_frame(
        &self,
        canvas: (u32, u32),
        scene: &SceneStorage,
        parity: usize,
    ) -> Option<BounceFrame> {
        let (bounce, estimate) = match self.bounce() {
            Some(bounce) => (bounce, None),
            None => {
                let counts = self
                    .bounce_measure
                    .is_some_and(|(run, _)| run != 0 && run != bounce::REST_RUN);
                let bounce = self.bounce_asked().filter(|_| counts)?;
                let curve = self.tone_curve().is_none();
                let estimate = bounce::Estimate::new(
                    curve.then_some(self.output.tone_mapping as u32),
                    self.scene_vignette(),
                );
                (bounce, Some(estimate))
            }
        };
        let view = self.views.first()?;
        view.camera()?;
        let mut mirrors = [[0.0; 4]; bounce::MAX_MIRRORS];
        let planes = self.views.iter().filter_map(View::mirrored);
        if let Some(camera) = view.transform(scene, parity, 1.0) {
            for (slot, plane) in mirrors.iter_mut().zip(planes) {
                *slot = bounce::view_plane(&camera.view, plane.relative_to(camera.cell.absolute()));
            }
        }
        Some(BounceFrame {
            bounce,
            projection: self.camera_projection(canvas)?,
            mirrors,
            estimate,
        })
    }

    /// Readies the bounce light's measure while control slot `slot` is not 0, so its pipeline
    /// builds behind the first frame that draws the light, and has it count in run `run`, from 1,
    /// raising the slot when a count lands. A run of 0 counts nothing. Slot 0, the frame counter,
    /// never takes a count, and forgets the measure. The run [`bounce::REST_RUN`] has the light
    /// rest on the HDR path while it shows nowhere, by a count every few frames.
    pub fn measure_bounce(&mut self, run: u32, slot: u32) {
        self.bounce_measure = (slot > 0).then_some((run, slot));
    }

    /// What the bounce light's measure counts with in a frame, while the page readies it: the
    /// brightest diffuse light that the bounce light may take the place of is the environment's,
    /// or unbounded while a reflection probe may light a surface.
    #[optimize(size)]
    pub(crate) fn bounce_measure_frame(&self) -> Option<bounce::MeasureFrame> {
        let (run, slot) = self.bounce_measure?;
        let brightest = if self.probes.any() {
            bounce::UNBOUNDED_LIGHT
        } else {
            let (_, uniform) = self.environment_map(0);
            bounce::brightest_diffuse(&uniform.sh, uniform.params[1])
        };
        Some(bounce::MeasureFrame {
            slot,
            run,
            brightest,
        })
    }

    /// What screen-space reflections' trace draws with in a frame of a canvas of `canvas` pixels,
    /// or `None` while they draw nothing or without a camera.
    pub(crate) fn ssr_frame(&self, canvas: (u32, u32)) -> Option<TraceFrame> {
        Some(TraceFrame {
            ssr: self.ssr()?,
            projection: self.camera_projection(canvas)?,
            steps: self.ssr_steps,
        })
    }

    /// The size of the targets of ambient occlusion's steps, as a share of the render size each
    /// way: ambient occlusion's scale, or the largest when that is 0 and only contact shadows
    /// draw.
    pub fn screen_scale(&self) -> f32 {
        if self.ao_scale > 0.0 {
            self.ao_scale
        } else {
            ao::MAX_SCALE
        }
    }

    /// Sets the steps of each march of the main directional light's contact shadows, from 0,
    /// which draws none, from the next recorded frame on. A new count above 0 changes only the
    /// steps' settings, so it makes no GPU object.
    pub fn set_contact_steps(&mut self, steps: u32) {
        self.contact_steps = steps.min(ao::MAX_CONTACT_STEPS);
    }

    /// How far the main directional light's contact shadows reach, in meters, while they draw:
    /// while the light casts shadows with a reach above 0, the quality settings give each march
    /// steps, and no debug view draws.
    fn contact_reach(&self) -> Option<f32> {
        let reach = self.lighting.sun_shadow?.contact;
        (reach > 0.0 && self.contact_steps > 0 && !self.debug_view.is_debug()).then_some(reach)
    }

    /// Capsule shadows' strength while they may draw: while the scene turns them on, no debug view
    /// draws, and the sketch gives at least one capsule. A strength of 0 draws none.
    pub fn capsule_strength(&self) -> f32 {
        if self.debug_view.is_debug() {
            0.0
        } else {
            self.capsule_strength
        }
    }

    /// Sets capsule shadows' strength from 0, which draws none, to 1, which hides the whole of the
    /// ambient light under a capsule, from the next recorded frame on.
    pub fn set_capsule_strength(&mut self, strength: f32) {
        self.capsule_strength = strength.clamp(0.0, 1.0);
    }

    /// The main directional light's contact shadows for a frame whose camera view has the values
    /// `camera`, on a canvas of `canvas` pixels, or `None` while they draw nothing.
    pub fn contact(&self, camera: Option<&ViewFrame>, canvas: (u32, u32)) -> Option<Contact> {
        let distance = self.contact_reach()?;
        let (_, inverse) = self.camera_projection(canvas)?;
        // The camera's view-projection matrix for positions relative to it is its projection after
        // its turn, so the inverse projection leaves the turn, which takes the direction toward
        // the light into view space.
        let turn = multiply(&inverse, &camera?.uniform.view_proj);
        let [x, y, z, _] = self.lighting.sun_direction;
        let toward = [-x, -y, -z];
        let view: [f32; 3] =
            std::array::from_fn(|row| (0..3).map(|k| turn[k * 4 + row] * toward[k]).sum());
        let length = view.iter().map(|c| c * c).sum::<f32>().sqrt();
        (length > 0.0).then(|| Contact {
            to_light: view.map(|c| c / length),
            distance,
            steps: self.contact_steps,
        })
    }

    /// Depth of field's settings while it draws: while the sketch turns it on, its gather has taps,
    /// and no debug view draws.
    pub fn dof(&self) -> Option<Dof> {
        self.dof
            .filter(|_| self.dof_taps > 0 && !self.debug_view.is_debug())
    }

    /// Turns depth of field on with its settings, or off with `None`, from the next recorded frame
    /// on.
    pub fn set_dof(&mut self, dof: Option<Dof>) {
        self.dof = dof;
    }

    /// Motion blur's settings while it draws: while the sketch turns it on, its gather has taps, and
    /// no debug view draws.
    pub fn motion_blur(&self) -> Option<MotionBlur> {
        self.motion_blur
            .filter(|_| self.motion_blur_samples > 0 && !self.debug_view.is_debug())
    }

    /// Turns motion blur on with its settings, or off with `None`, from the next recorded frame on.
    pub fn set_motion_blur(&mut self, blur: Option<MotionBlur>) {
        self.motion_blur = blur;
    }

    /// Sets the taps of motion blur's gather, one of [`motion_blur::SAMPLE_COUNTS`] or 0, which
    /// draws none, from the next recorded frame on. A count above 0 changes only the gather's block,
    /// so it makes no GPU object.
    pub fn set_motion_blur_samples(&mut self, samples: u32) {
        self.motion_blur_samples = samples;
    }

    /// Says that the camera or the scene jumps before the next recorded frame, so that frame draws
    /// no motion blur and temporal anti-aliasing starts its history again.
    pub fn cut(&mut self) {
        self.blur_history.forget();
        self.taa_last = None;
        self.taa_frames = 0;
    }

    /// What motion blur draws with in this frame of `scene`'s positions of `parity`, for the
    /// camera's view of a canvas of `canvas` pixels, or `None` while it is off or without a camera.
    /// It keeps what the camera sees for the next frame. Call it once per recorded frame, before
    /// the camera's view takes the offset of temporal anti-aliasing.
    pub(crate) fn motion_blur_frame(
        &mut self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
    ) -> Option<MotionBlurFrame> {
        let Some(blur) = self.motion_blur() else {
            self.blur_history.forget();
            return None;
        };
        let (_, inverse_projection) = self.camera_projection(canvas)?;
        let aspect = canvas.0 as f32 / canvas.1.max(1) as f32;
        let view = self.views.first()?;
        let (object, _) = view.camera()?;
        let camera = view.transform(scene, parity, aspect)?;
        let seconds = self.clock[1];
        let reproject = self.blur_history.advance(
            object,
            &camera.view_proj,
            camera.cell.absolute(),
            [2, 6, 10].map(|k| -camera.view[k]),
            [camera.projection[0], camera.projection[5]],
            seconds,
        );
        Some(MotionBlurFrame::new(
            blur,
            self.motion_blur_samples,
            canvas,
            inverse_projection,
            reproject,
            seconds,
        ))
    }

    /// The automatic exposure's settings while it adapts: while the sketch turns it on and no debug
    /// view draws.
    pub fn auto_exposure(&self) -> Option<AutoExposure> {
        self.auto_exposure.filter(|_| !self.debug_view.is_debug())
    }

    /// Turns automatic exposure on with its settings, or off with `None`, from the next recorded
    /// frame on.
    pub fn set_auto_exposure(&mut self, auto_exposure: Option<AutoExposure>) {
        self.auto_exposure = auto_exposure;
    }

    /// Sets the meter of automatic exposure, which the quality settings set, from the next
    /// recorded frame on.
    pub fn set_exposure_meter(&mut self, meter: Meter) {
        self.exposure_meter = meter;
    }

    /// What the meter of automatic exposure draws with in the frame, or `None` while it is off.
    pub(crate) fn exposure_frame(&self) -> Option<ExposureFrame> {
        Some(ExposureFrame {
            settings: self.auto_exposure()?,
            meter: self.exposure_meter,
            seconds: self.clock[1],
        })
    }

    /// Local exposure's settings while it draws: while the sketch turns it on and no debug view
    /// draws.
    pub fn local_exposure(&self) -> Option<LocalExposure> {
        self.local_exposure.filter(|_| !self.debug_view.is_debug())
    }

    /// Turns local exposure on with its settings, or off with `None`, from the next recorded frame
    /// on.
    pub fn set_local_exposure(&mut self, local_exposure: Option<LocalExposure>) {
        self.local_exposure = local_exposure;
    }

    /// Sets the taps of depth of field's gather, one of [`dof::TAP_COUNTS`] or 0, which draws none,
    /// from the next recorded frame on. A count above 0 changes only the gather's block, so it
    /// makes no GPU object.
    pub fn set_dof_taps(&mut self, taps: u32) {
        self.dof_taps = taps;
    }

    /// Turns the volumetric fog on with its settings, or off with `None`, from the next recorded
    /// frame on. It lights the scene's fog, so it draws only while the scene has fog.
    pub fn set_fog_volume(&mut self, volumetric: Option<Volumetric>) {
        self.fog_volume = volumetric;
    }

    /// Sets the scene's local fog volumes, which add density and tinted scattering to the
    /// volumetric fog inside their boxes, from the next recorded frame on.
    pub fn set_fog_local_volumes(&mut self, volumes: LocalFogSet) {
        self.fog_local_volumes = volumes;
    }

    /// Sets the slices of the volumetric fog's grid, one of [`fog_volume::SLICE_COUNTS`] or 0,
    /// which draws none, from the next recorded frame on. A new count makes the grid's textures
    /// again.
    pub fn set_fog_slices(&mut self, slices: u32) {
        self.fog_slices = slices;
    }

    /// Sets the governor's halvings of the slices that a frame draws of the volumetric fog's grid.
    /// The grid keeps its textures, so a halving makes no GPU object.
    pub fn set_fog_halvings(&mut self, halvings: u32) {
        self.fog_halvings = halvings;
    }

    /// The volumetric fog's settings while it draws: while the sketch turns it on, the scene has
    /// fog, its grid has slices, the scene draws HDR color and no debug view draws. While it
    /// draws, the camera's view takes no sun glow, as the grid's sun light replaces it. In the few
    /// frames before its pipelines are built, the fog then has neither.
    pub fn fog_volume(&self) -> Option<Volumetric> {
        self.fog_volume.filter(|_| {
            self.lighting.fog.is_some()
                && self.fog_slices > 0
                && self.canvas.scene_color.is_hdr()
                && !self.debug_view.is_debug()
        })
    }

    /// What the volumetric fog draws with in a frame of `scene`'s positions of `parity`, for the
    /// camera's view of a canvas of `canvas` pixels, or `None` while it is off or without a camera.
    pub(crate) fn fog_volume_frame(
        &self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
    ) -> Option<FogVolumeFrame> {
        let volumetric = self.fog_volume()?;
        let fog = self.lighting.fog.as_ref()?;
        let view = self.views.first()?;
        let (_, lens) = view.camera()?;
        let (_, inverse_projection) = self.camera_projection(canvas)?;
        let aspect = canvas.0 as f32 / canvas.1.max(1) as f32;
        let camera = view.transform(scene, parity, aspect)?;
        let at = camera.cell.absolute();
        let drawn = (self.fog_slices >> self.fog_halvings.min(31)).max(fog_volume::SLICES_PER_ROW);
        let [x, y, z, _] = self.lighting.sun_direction;
        let [r, g, b, _] = self.lighting.sun_color;
        Some(FogVolumeFrame {
            volumetric,
            slices: self.fog_slices,
            drawn_slices: drawn.min(self.fog_slices),
            density: volumetric.density * fog.density_share_at(at[1] as f32),
            falloff: fog.height_falloff,
            background: fog.background,
            far: camera.depth.far,
            view_proj: camera.view_proj,
            inverse_projection,
            depth_row: camera.depth.row,
            perspective: matches!(lens, Lens::Perspective(_)),
            camera: at,
            sun_direction: [x, y, z],
            sun_color: [r, g, b],
            clouds: self.cloud_shadows.is_some(),
            volumes: self.fog_local_volumes,
            time: self.clock[0],
        })
    }

    /// What depth of field draws with in a frame of `scene`'s positions of `parity`, for the
    /// camera's view of a canvas of `canvas` pixels, or `None` while it is off or without a camera.
    /// With a focus point, the focus is the point's distance along the camera's view in this frame,
    /// so the focus follows the camera and the point. Without a focal length, the lens takes the
    /// camera's field of view on a full-frame sensor, or 50 mm for an orthographic camera.
    pub(crate) fn dof_frame(
        &self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
    ) -> Option<DofFrame> {
        let settings = self.dof()?;
        let view = self.views.first()?;
        let (_, lens) = view.camera()?;
        let (_, inverse_projection) = self.camera_projection(canvas)?;
        let aspect = canvas.0 as f32 / canvas.1.max(1) as f32;
        let camera = view.transform(scene, parity, aspect)?;
        let focus = match settings.focus_point {
            Some(point) => {
                let at = camera.cell.absolute();
                let row = camera.depth.row;
                (0..3).fold(row[3], |sum, k| sum + row[k] * (point[k] - at[k]) as f32)
            }
            None => settings.focus_distance,
        };
        let focal_length = match (settings.focal_length, lens) {
            (mm, _) if mm > 0.0 => mm,
            (_, Lens::Perspective(lens)) => dof::focal_length_of_fov(lens.fov_degrees),
            (_, Lens::Orthographic(_)) => 50.0,
        };
        Some(DofFrame {
            dof: settings,
            lens: dof::Lens::new(focal_length, settings.aperture, focus),
            near: camera.depth.near,
            far: camera.depth.far,
            inverse_projection,
            taps: self.dof_taps,
        })
    }

    /// Sets the taps of each step of the subsurface blur, one of [`subsurface::TAP_COUNTS`] or 0,
    /// which draws no blur and no skin pass, from the next recorded frame on. A count above 0
    /// changes only the steps' blocks, so it makes no GPU object.
    pub fn set_subsurface_taps(&mut self, taps: u32) {
        self.subsurface_taps = taps;
    }

    /// Temporal anti-aliasing's settings while it is on and no debug view draws.
    pub fn taa(&self) -> Option<Taa> {
        self.taa.filter(|_| !self.debug_view.is_debug())
    }

    /// The temporal upscale's settings while it takes the resolve's place.
    pub fn upscale(&self) -> Option<taa::Upscale> {
        self.taa().and_then(|taa| taa.upscale)
    }

    /// Turns temporal anti-aliasing on with its settings, or off with `None`, from the next
    /// recorded frame on. Its history starts again.
    pub fn set_taa(&mut self, taa: Option<Taa>) {
        if taa.is_none() {
            self.taa_last = None;
            self.taa_jitter = [0.0; 2];
            self.taa_frames = 0;
            self.taa_exposure = 1.0;
        }
        self.taa = taa;
    }

    /// What temporal anti-aliasing resolves with in this frame of `scene`'s positions of `parity`,
    /// on a canvas of `canvas` pixels at render scale `scale`, or `None` while it is off or without
    /// a camera. It takes the camera's offset for this frame, which the camera's view then draws
    /// with, and keeps what the camera sees for the next frame. Call it once per recorded frame. A
    /// frame that does not draw, `draws` false, writes no history, so the two frames that draw
    /// after it start the history again.
    pub(crate) fn taa_frame(
        &mut self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
        scale: RenderScale,
        draws: bool,
    ) -> Option<TaaFrame> {
        let Some(settings) = self.taa() else {
            self.taa_last = None;
            self.taa_jitter = [0.0; 2];
            self.taa_frames = 0;
            self.taa_exposure = 1.0;
            return None;
        };
        let view = self.views.first()?;
        let size = view.draw_size(canvas, scale);
        let aspect = canvas.0 as f32 / canvas.1.max(1) as f32;
        let camera = view.transform(scene, parity, aspect)?;
        let sequence = match settings.upscale {
            Some(_) => taa::upscale_sequence(canvas.0, size.0),
            None => taa::SEQUENCE,
        };
        self.taa_jitter = if settings.jitter {
            taa::jitter_of(self.clock[2].to_bits(), sequence)
        } else {
            [0.0; 2]
        };
        let at = camera.cell.absolute();
        let previous = self.taa_last.replace(LastView {
            view_proj: camera.view_proj,
            at,
        });
        // The resolve reads the history of the other parity, so both must hold a frame before
        // either is trusted.
        let reproject = previous.and_then(|last| taa::reprojection(&camera.view_proj, at, &last));
        let cut = settings.upscale.is_some() && reproject.as_ref().is_some_and(taa::cuts);
        let reset = previous.is_none() || self.taa_frames < 2 || cut;
        self.taa_frames = if draws {
            self.taa_frames.saturating_add(1)
        } else {
            0
        };
        // The history holds the colors that the frame before wrote, under the exposure it drew
        // with. A frame that changes the exposure scales the history into its own before blending.
        let exposure = self.drawn_output().exposure;
        let last_exposure = std::mem::replace(&mut self.taa_exposure, exposure);
        let exposure_ratio =
            if reset || !settings.exposure || last_exposure <= 0.0 || exposure <= 0.0 {
                1.0
            } else {
                exposure / last_exposure
            };
        let mut identity = [0.0; 16];
        for k in 0..4 {
            identity[k * 5] = 1.0;
        }
        Some(TaaFrame {
            taa: settings,
            size,
            projection: camera.projection,
            reproject: reproject.unwrap_or(identity),
            exposure_ratio,
            reset,
            parity: (self.clock[2].to_bits() & 1) as u8,
            offset: self.taa_jitter,
        })
    }

    /// The taps of each step of the subsurface blur while it may draw: 0 while the quality
    /// settings give it none, or a debug view draws.
    pub fn subsurface_taps(&self) -> u32 {
        if self.debug_view.is_debug() {
            0
        } else {
            self.subsurface_taps
        }
    }

    /// What the features of the frame graph find their settings for in the frame of `input`, whose
    /// blended objects need what `needs` says, while `scatters` says that some object's material has
    /// a scatter radius. It moves the histories of motion blur and temporal anti-aliasing on, so call
    /// it once per recorded frame.
    #[optimize(size)]
    pub(crate) fn step_view<'a>(
        &mut self,
        input: &FrameInput<'a>,
        needs: SortedNeeds,
        scatters: bool,
    ) -> StepView<'a> {
        let (scene, parity, canvas) = (input.scene, input.parity(), input.canvas);
        // Motion blur reads the camera's view before temporal anti-aliasing offsets it.
        let motion_blur = self.motion_blur_frame(scene, parity, canvas);
        let taa = self.taa_frame(scene, parity, canvas, input.render_scale, input.draws);
        StepView {
            scene,
            parity,
            canvas,
            needs,
            scatters,
            motion_blur,
            taa,
        }
    }

    /// What the subsurface blur draws with for the camera's view of a canvas of `canvas` pixels,
    /// or `None` while it has no taps or without a camera.
    pub(crate) fn subsurface_frame(&self, canvas: (u32, u32)) -> Option<SubsurfaceFrame> {
        let taps = self.subsurface_taps();
        if taps == 0 {
            return None;
        }
        let (projection, inverse_projection) = self.camera_projection(canvas)?;
        Some(SubsurfaceFrame {
            taps,
            projection,
            inverse_projection,
        })
    }

    /// True when the material, by engine id, has a scatter radius whose light the subsurface blur
    /// spreads: the standard material's, with or without maps.
    pub fn scatters(&self, material: u32) -> bool {
        material
            .checked_sub(1)
            .is_some_and(|id| self.materials.scatters(id))
    }

    /// True while the frame builders hold the subsurface blur's layout: the blur has taps, and
    /// some live material has a scatter radius.
    pub fn holds_scattering(&self) -> bool {
        self.subsurface_taps() > 0 && self.materials.any_scatters()
    }

    /// True when the material, by engine id, only casts shadows, so no camera's pass draws it.
    pub fn only_casts(&self, material: u32) -> bool {
        material
            .checked_sub(1)
            .is_some_and(|id| self.materials.only_casts(id))
    }

    /// True when the material, by engine id, keeps its color as the display shows it.
    pub fn keeps_display_color(&self, material: u32) -> bool {
        material
            .checked_sub(1)
            .is_some_and(|id| self.materials.keeps_display_color(id))
    }

    /// True while some live material keeps its color as the display shows it, so the HDR path's
    /// final pass needs the mask of the pixels that skip the tone curve.
    pub fn any_keeps_display_color(&self) -> bool {
        self.materials.any_keeps_display_color()
    }

    /// The camera's projection for a canvas of `canvas` pixels, and its inverse, or `None` without
    /// a camera.
    pub(crate) fn camera_projection(&self, canvas: (u32, u32)) -> Option<(Mat4, Mat4)> {
        let (_, lens) = self.views.first()?.camera()?;
        let aspect = canvas.0 as f32 / canvas.1.max(1) as f32;
        let projection = lens.projection(aspect);
        Some((projection, crate::camera::invert(&projection)?))
    }

    /// Grades the canvas color with a color grading table, or with none with `None`, from the next
    /// recorded frame on. A table that is not live, or whose texels are not on the GPU yet, grades
    /// nothing.
    pub fn set_lut(&mut self, lut: Option<Lut>) {
        self.lut = lut;
    }

    /// Grades the canvas color with the built-in grading table in 3D texture `texture`, or with
    /// none with `None`, from the next recorded frame on. A job worker bakes the sketch's grading
    /// values into the table's texels. The pass keeps the table's last texels on the GPU while a
    /// later bake uploads, so changing the values leaves no frame ungraded.
    pub fn set_grade(&mut self, texture: Option<Handle>) {
        self.grade = texture;
    }

    /// Turns the vignette on with its settings, or off with `None`, from the next recorded frame
    /// on.
    pub fn set_vignette(&mut self, vignette: Option<Vignette>) {
        self.vignette = vignette;
    }

    /// Sharpens the canvas color with `strength`, from 0 for off to 1 for the most, or turns the
    /// sharpening off with `None`, from the next recorded frame on.
    pub fn set_sharpen(&mut self, sharpen: Option<f32>) {
        self.sharpen = sharpen;
    }

    /// Lights the scene with an environment, or with none, from the next recorded frame on.
    pub fn set_environment(&mut self, environment: Option<Environment>) {
        self.environment = environment;
    }

    /// Lights the scene with a light probe grid, or with none, from the next recorded frame on.
    pub fn set_probe_grid(&mut self, grid: Option<ProbeGrid>) {
        self.probe_grid = grid;
    }

    /// The environment maps of the scene's sky.
    pub fn sky_maps(&self) -> &SkyMaps {
        &self.sky_maps
    }

    pub fn sky_maps_mut(&mut self) -> &mut SkyMaps {
        &mut self.sky_maps
    }

    /// The scene's reflection probes.
    pub fn probes(&self) -> &Probes {
        &self.probes
    }

    pub fn probes_mut(&mut self) -> &mut Probes {
        &mut self.probes
    }

    /// Sets the reflection probe of `slot`, from 0, adding it when the slot is empty. The first
    /// probe adds the six capture views, and fails when the view list has no room for them.
    pub fn set_probe(&mut self, slot: usize, settings: ProbeSettings) -> Result<(), ProbeError> {
        if slot >= crate::probes::MAX_PROBES {
            return Err(ProbeError::BadSlot);
        }
        if self.probe_views.is_none() {
            let size = self.probes.face_size();
            let mut added = [ViewId::CAMERA; 6];
            for (face, place) in added.iter_mut().enumerate() {
                match self.add_view(View::probe_face(face as u8, size)) {
                    Some(view) => *place = view,
                    None => {
                        for &view in &added[..face] {
                            self.remove_view(view);
                        }
                        return Err(ProbeError::NoViews);
                    }
                }
            }
            self.probe_views = Some(added);
        }
        self.probes.set(slot, settings)
    }

    /// Removes the reflection probe of `slot`. The last probe takes the capture views with it.
    pub fn remove_probe(&mut self, slot: usize) {
        self.probes.remove(slot);
        if !self.probes.any()
            && let Some(views) = self.probe_views.take()
        {
            for view in views {
                self.remove_view(view);
            }
        }
    }

    /// Sets the texels across each probe map's largest level, from the next frame on.
    pub fn set_probe_size(&mut self, size: u32) {
        self.probes.set_size(size);
        let face = self.probes.face_size();
        for view in self.probe_views.into_iter().flatten() {
            self.views[view.index()].target_mut().size = Some((face, face));
        }
    }

    /// A view's list of reflection probes for its frame `frame`.
    pub(crate) fn probe_list(&self, view: ViewId, frame: &ViewFrame) -> ProbeList {
        let capture = self
            .views
            .get(view.index())
            .is_some_and(|view| view.captured_face().is_some());
        self.probes.list(&frame.camera, &frame.frustum, capture)
    }

    /// The clouds' shadows, once every object draws with them.
    fn drawn_cloud_shadows(&self) -> Option<&CloudShadows> {
        self.cloud_shadows()
            .filter(|_| self.object_shading.drawn().clouds)
    }

    /// How much of the light that the clouds over a place `height` kilometres above the ground scatter
    /// down the scene's environment gives back, from 0 to 1, which their shadows leave out.
    pub(crate) fn clouds_in_sky_light(&self, height: f32) -> f32 {
        self.environment.map_or(0.0, |environment| {
            let held = self
                .sky_maps
                .mean_of(environment.texture, |sky| scattered_in(sky, height));
            held.unwrap_or(0.0) * environment.intensity.clamp(0.0, 1.0)
        })
    }

    /// The GPU id of the environment's cube texture, once its texels are on the GPU, or `blank`
    /// while the scene has no environment to draw, with the environment's part of the frame
    /// uniform, whose intensity takes the frame's exposure. A frame builder asks after the frame's
    /// uploads, so a held frame, which uploads everything, draws with the environment.
    pub(crate) fn environment_map(&self, blank: u32) -> (u32, EnvironmentUniform) {
        let ready = self.environment.and_then(|environment| {
            Some((environment, self.textures.ready_cube(environment.texture)?))
        });
        match ready {
            Some((mut environment, (map, levels))) => {
                if let Some((sh, gain)) = self.sky_maps.light(environment.texture) {
                    environment.sh = sh;
                    environment.intensity *= gain;
                    let left = self.drawn_cloud_shadows().and_then(|shadows| {
                        let clouded = self.clouded_sky();
                        self.sky_maps.mean_of(environment.texture, |sky| {
                            sky_left(shadows, clouded.as_ref(), sky)
                        })
                    });
                    if let Some(left) = left {
                        environment.sh = sh.map(|sh| sh.map(|value| value * left));
                    }
                }
                (
                    map,
                    environment.uniform(levels, self.drawn_output().exposure),
                )
            }
            None => (blank, EnvironmentUniform::default()),
        }
    }

    /// The GPU id of the grid's 3D texture, once its texels are on the GPU, or `blank` while the
    /// scene has no grid, with the grid's part of the frame uniform, whose intensity takes the
    /// frame's exposure. The frame's `environment` and its directional lights color the bounce of a
    /// grid with a live bounce. A frame builder asks after the frame's uploads, so a held frame,
    /// which uploads everything, draws with the grid.
    pub(crate) fn probe_grid_map(
        &self,
        blank: u32,
        environment: &EnvironmentUniform,
    ) -> (u32, ProbeGridUniform) {
        match self
            .probe_grid
            .and_then(|grid| Some((grid, self.textures.ready_volume(grid.texture)?)))
        {
            Some((grid, (map, _))) => {
                let lighting = &self.lighting;
                let mut suns = [([0.0; 4], [0.0; 4]); MAX_FILL_DIRECTIONAL_LIGHTS + 1];
                suns[0] = (lighting.sun_direction, lighting.sun_color);
                if let Some(shadows) = self.drawn_cloud_shadows() {
                    let [x, y, z, _] = self.sun_direction();
                    let clouded = self.clouded_sky();
                    let sun = [-x, -y, -z];
                    // The grid's lowest probes stand at the ground whose light it bounces.
                    let ground = clouded.unwrap_or_default().height_of(grid.origin[1]);
                    // As in the shadow map, clouds of the scene's own stand for all that the sky draws.
                    let from = if shadows.own.is_some() { 0.0 } else { ground };
                    let scattered = self.clouds_in_sky_light(from);
                    let marched = self.cloud_steps() > 0;
                    let left = sun_left(shadows, clouded.as_ref(), sun, ground, scattered, marched);
                    for value in &mut suns[0].1[..3] {
                        *value *= left;
                    }
                }
                let fills = lighting.fill_direction.iter().zip(&lighting.fill_color);
                for (sun, (direction, color)) in suns[1..].iter_mut().zip(fills) {
                    *sun = (*direction, *color);
                }
                let count = 1 + lighting.sun_color[3] as usize;
                let live = LiveLight {
                    environment,
                    suns: &suns[..count],
                };
                (map, grid.uniform(self.drawn_output().exposure, &live))
            }
            None => (blank, ProbeGridUniform::default()),
        }
    }

    /// The outline's settings while it is on, with its width in pixels of the canvas, and `None`
    /// while it is off or a debug view draws, whose colors reach the canvas as its shader writes
    /// them.
    pub fn outline(&self) -> Option<Outline> {
        self.outline
            .filter(|_| !self.debug_view.is_debug())
            .map(|outline| outline.on_canvas(self.pixel_ratio))
    }

    /// Turns outlines on with their settings, or off with `None`, from the next recorded frame on.
    /// They draw around the objects whose outlined flag is set.
    pub fn set_outline(&mut self, outline: Option<Outline>) {
        self.outline = outline;
    }

    /// True while the sketch sets a color grading table or the built-in grading, or the vignette on
    /// the HDR path, outside a debug view, whose colors reach the canvas as its shader writes
    /// them. The final pass then runs on every path. On the 8-bit path the scene shaders apply the
    /// vignette.
    pub(crate) fn grades(&self) -> bool {
        (self.lut.is_some() || self.grade.is_some() || self.final_vignette().is_some())
            && !self.debug_view.is_debug()
    }

    /// The vignette that the final pass applies: the sketch's on the HDR path, none on the 8-bit
    /// path.
    fn final_vignette(&self) -> Option<Vignette> {
        self.vignette.filter(|_| self.canvas.scene_color.is_hdr())
    }

    /// The vignette's values that the scene shaders apply before their tone mapping: the sketch's
    /// on the 8-bit path outside a debug view, else zeros, which apply none.
    pub(crate) fn scene_vignette(&self) -> [f32; 4] {
        match self.vignette {
            Some(vignette) if !self.canvas.scene_color.is_hdr() && !self.debug_view.is_debug() => {
                vignette.uniform()
            }
            _ => [0.0; 4],
        }
    }

    /// What the final pass grades the frame with: the table once its texels are on the GPU, the
    /// vignette, and the sharpening. Nothing in a debug view.
    pub(crate) fn grading(&self) -> Grading {
        if self.debug_view.is_debug() {
            return Grading::default();
        }
        let lut = self.lut.and_then(|lut| {
            let (texture, size) = self.textures.ready_volume(lut.texture)?;
            let (scale, offset) = lut.placement(size);
            Some((texture, scale, offset))
        });
        let grade = self
            .grade
            .and_then(|texture| self.textures.held_volume(texture));
        Grading {
            lut,
            grade,
            vignette: self.final_vignette(),
            sharpen: self.sharpen(),
        }
    }

    /// The sharpening's strength, or `None` while the sketch turns it off.
    pub(crate) fn sharpen(&self) -> Option<f32> {
        self.sharpen.filter(|_| !self.debug_view.is_debug())
    }

    /// True when the render scale may drop below the whole canvas.
    pub fn render_scaling(&self) -> bool {
        self.render_scaling
    }

    /// Says whether the render scale may drop below the whole canvas. Where the scene color holds
    /// 8-bit display color, a scale below it needs the final pass, which then replaces the
    /// resolve into the canvas. Frames at a lower scale while this is off draw the whole canvas.
    pub fn set_render_scaling(&mut self, scaling: bool) {
        self.render_scaling = scaling;
    }

    /// The device pixels per CSS pixel that the canvas draws with.
    pub fn pixel_ratio(&self) -> f32 {
        self.pixel_ratio
    }

    /// Sets the device pixels per CSS pixel that the canvas draws with. A ratio that is not a
    /// positive number counts as 1.
    pub fn set_pixel_ratio(&mut self, ratio: f32) {
        self.pixel_ratio = if ratio > 0.0 && ratio.is_finite() {
            ratio
        } else {
            1.0
        };
    }

    /// How the point and spot lights' shadow atlas is set up.
    pub fn tile_settings(&self) -> TileSettings {
        self.tiles
    }

    /// Sets up the point and spot lights' shadow atlas, from the next recorded frame on. A new
    /// setting makes the atlas again, so every tile draws again.
    pub fn set_tile_settings(&mut self, tiles: TileSettings) {
        self.tiles = TileSettings {
            tiles: tiles.tiles.min(MAX_TILES as u32),
            ..tiles
        };
    }

    /// Sets the GPU bytes that the shadow maps may take, or 0 for no limit, from the next recorded
    /// frame on.
    pub fn set_shadow_limit(&mut self, bytes: u64) {
        self.shadow_limit = bytes;
    }

    /// The sides that the last recorded frame's shadow maps drew at, the bytes that they take, and
    /// those that they ask for.
    pub fn shadow_fit(&self) -> ShadowFit {
        self.shadow_fit
    }

    /// The GPU bytes that the frame's shadow maps take, with the kept maps of still casters, and the
    /// bytes that they would take without the shadow memory limit. A kept map takes only the room
    /// that the limit leaves, so it asks for no more than it takes.
    pub fn shadow_memory(&self) -> (u64, u64) {
        let kept = self.still_shadows.bytes(self.cascade_depth.texel_bytes());
        let used = self.shadow_fit.bytes + kept;
        (used, self.shadow_fit.wanted.max(used))
    }

    /// Fits the sun's cascades and the atlas `tiles` of the frame `input` to the shadow memory
    /// limit. Call it in each frame before [`Self::shadow_frame`] and the tiles' plan, which draw
    /// at the sides that it gives.
    #[optimize(size)]
    #[inline(never)]
    pub fn fit_shadow_memory(&mut self, input: &FrameInput<'_>, tiles: &mut ShadowTiles) {
        let sun = self.lighting.sun_shadow;
        let cascades = sun.map_or(ShadowMaps::default(), |shadow| ShadowMaps {
            layers: shadow.cascades,
            side: shadow.map_size,
            texel_bytes: self.cascade_depth.texel_bytes(),
        });
        let hero = sun.and_then(|shadow| shadow.hero.map(|_| shadow.hero_size));
        let atlas = tiles.wanted(input.shadow_lights, self.tiles, hero);
        self.shadow_fit = shadow_memory::fit(cascades, atlas, self.shadow_limit);
        tiles.set_most_side(if atlas.layers > 0 {
            self.shadow_fit.atlas
        } else {
            u32::MAX
        });
    }

    /// The meshes with levels of detail.
    pub fn levels(&self) -> &Levels {
        &self.levels
    }

    /// True when the bucket `key` of level `level` of `mesh` keeps the rows that mirror the mesh
    /// apart from the others: its pipeline culls faces, or a level after it names a one-sided
    /// material. A level's key comes from the key of the level before it, so the mark must reach
    /// that level through this one.
    pub(crate) fn tells_mirror(&self, key: &BucketKey, mesh: u32, level: usize) -> bool {
        key.0.culls_faces()
            || self.levels.of(mesh).is_some_and(|set| {
                (level + 1..set.len()).any(|later| match set.material(later) {
                    0 => false,
                    own => self.materials().features(own - 1) & feature::DOUBLE_SIDED == 0,
                })
            })
    }

    /// The meshes' trees of cluster patches.
    pub fn patches(&self) -> &crate::patches::PatchStorage {
        &self.patches
    }

    /// The meshes' trees of cluster patches, which a file's load fills in.
    pub fn patches_mut(&mut self) -> &mut crate::patches::PatchStorage {
        &mut self.patches
    }

    /// Gives the mesh with engine id `base` the lower levels `meshes`, from the most detailed
    /// down, with their switch `values` and the `switches` that measure them, and the `materials`
    /// that they draw with (0 for the level before's), or with none takes its levels away. The low
    /// 16 bits of `flags` mark the levels that hand over in a fading band, and the high 16 bits the
    /// levels whose switch is a measured error. Every mesh must be live, with the base mesh's
    /// vertex attributes. The frame builders take the change when the scene's structure changes
    /// next.
    pub fn set_mesh_levels(
        &mut self,
        base: u32,
        meshes: &[u32],
        values: &[f32],
        switches: &[Switch],
        materials: &[u32],
        flags: u32,
    ) -> Result<(), LevelError> {
        let format = |mesh: u32| Some(self.meshes.mesh(mesh.checked_sub(1)?)?.format);
        let Some(own) = format(base) else {
            return Err(LevelError::Mesh);
        };
        for &mesh in meshes {
            match format(mesh) {
                None => return Err(LevelError::Mesh),
                Some(other) if other != own => return Err(LevelError::Format),
                Some(_) => {}
            }
        }
        // A level that draws the base mesh's vertices may also draw a skinned object: the skin
        // moves those vertices whichever level names them.
        let shares = |mesh: u32| {
            mesh.checked_sub(1)
                .is_some_and(|level| self.meshes.shares_vertices_with(level, base - 1))
        };
        let shared = !meshes.is_empty() && meshes.iter().all(|&mesh| shares(mesh));
        if materials
            .iter()
            .any(|&m| m != NO_MATERIAL && !self.materials.is_live(m - 1))
        {
            return Err(LevelError::Material);
        }
        let old = self
            .levels
            .set(base, meshes, values, switches, materials, flags, shared)?;
        for &material in materials {
            self.add_material_user(material)
                .expect("a level's material is live");
        }
        remove_level_users(&mut self.materials, &old);
        self.meshes.levels_changed(base - 1);
        Ok(())
    }

    /// Makes the live mesh with engine id `base`, whose vertex record holds its leaf cards, thin
    /// them with distance as `card` says, or stop with [`Card::NONE`]. The mesh and its levels
    /// grow their bounding spheres to hold every card wherever thinning puts it. Returns whether
    /// the thinning changed, which the frame builders take when the scene's structure changes
    /// next, or `None` for a mesh that is not live or whose format has no cards.
    pub fn set_mesh_card(&mut self, base: u32, card: Card) -> Option<bool> {
        let mesh = base.checked_sub(1)?;
        if card.on() {
            self.meshes.grow_for_cards(mesh, card.floor)?;
        } else {
            self.meshes.mesh(mesh)?;
        }
        Some(self.levels.set_card(base, card))
    }

    /// Each mesh with levels that draws no tree of cluster patches, with its levels, from the
    /// finest down.
    #[optimize(size)]
    pub fn level_chains(&self) -> Vec<Vec<u32>> {
        let mut chains = Vec::new();
        for set in self.levels.iter() {
            let mut chain = Vec::with_capacity(set.len());
            let mut patches = false;
            for level in 0..set.len() {
                let mesh = set.mesh(level);
                patches |= self.patches.of(mesh).is_some();
                chain.push(mesh - 1);
            }
            if !patches {
                chains.push(chain);
            }
        }
        chains
    }

    /// Takes the levels away from the meshes that are no longer live, and from the meshes whose
    /// levels name one, and stops the watches of the staged levels that are gone.
    pub(crate) fn forget_removed_levels(&mut self) {
        let meshes = &self.meshes;
        let live = |mesh: u32| mesh.checked_sub(1).and_then(|id| meshes.mesh(id)).is_some();
        let materials = &mut self.materials;
        self.levels
            .forget_removed(live, |set| remove_level_users(materials, set));
        self.stage_watches.forget(live);
    }

    /// The engine's frame number, as the clock holds it: the frame that the renderer began last,
    /// or 0 before its first frame.
    fn frame(&self) -> u32 {
        f32::to_bits(self.clock[2])
    }

    /// Watches the levels that the views pick for `mesh` from the frame that the renderer began
    /// last on, in place of a watch that the mesh had. A loader calls it before it waits for the
    /// next stage of the mesh's levels.
    pub fn watch_stage_levels(&mut self, mesh: u32) {
        if mesh != 0 {
            self.stage_watches.watch(mesh, u64::from(self.frame()));
        }
    }

    /// The levels of `mesh` that a view picked since its watch began, one bit each, bit 0 for the
    /// mesh itself. 0 for a mesh that no loader watches.
    pub fn stage_level_picks(&self, mesh: u32) -> u32 {
        self.stage_watches.picks(mesh)
    }

    /// The bands of `mesh`'s tree of cluster patches that a view drew since its watch began, one
    /// bit each, bit 0 for the band that the file holds. 0 for a mesh that no loader watches.
    pub fn stage_band_picks(&self, mesh: u32) -> u32 {
        self.stage_watches.bands(mesh)
    }

    /// Notes the bands of each watched mesh's tree that the camera's view drew this frame, so a
    /// loader holds a band until the band above it drew. A frame with no loader waiting pays
    /// nothing.
    pub(crate) fn note_stage_bands(
        &mut self,
        scene: &null3d_core::scene::SceneStorage,
        parity: usize,
        view: &crate::patches::BandView<'_>,
        draws_tree: impl Fn(u32) -> bool,
    ) {
        crate::patches::note_stage_bands(
            scene,
            parity,
            view,
            &self.patches,
            &mut self.stage_watches,
            draws_tree,
        );
    }

    /// Stops watching the levels that the views pick for `mesh`, so the frames that follow pay
    /// nothing while no loader waits on the mesh. A later watch starts the count again.
    pub fn unwatch_stage_levels(&mut self, mesh: u32) {
        self.stage_watches.release(mesh);
    }

    /// The frames that drew `mesh` since its watch began, 0 for a mesh that no loader watches.
    pub fn stage_frames(&self, mesh: u32) -> u32 {
        self.stage_watches.frames(mesh, u64::from(self.frame()))
    }

    /// The watches of the staged levels, which a frame's builder notes its picks in.
    pub(crate) fn stage_watches_mut(&mut self) -> &mut crate::levels::StageWatches {
        &mut self.stage_watches
    }

    /// True while a loader waits for a stage, so a frame with none pays almost nothing.
    pub(crate) fn watches_stages(&self) -> bool {
        !self.stage_watches.is_empty()
    }

    /// Takes the trees of cluster patches away from the removed meshes.
    pub(crate) fn forget_removed_patches(&mut self) {
        let meshes = &self.meshes;
        self.patches
            .forget_removed(|mesh| mesh.checked_sub(1).and_then(|id| meshes.mesh(id)).is_some());
    }

    /// How the views pick the levels of detail now. A raise that makes measured levels fade stays
    /// at the threshold where their switch starts to show until the pipelines for the fades are
    /// built, so no level changes in one visible step meanwhile.
    pub fn level_quality(&self) -> LevelQuality {
        let mut quality = self.level_quality;
        if quality.measured_fades() && !self.switches.drawn().measured {
            quality.threshold = MEASURED_FADE_FROM;
        }
        quality
    }

    /// Sets how the levels of detail are picked. Bands or measured levels that start to fade do so
    /// once the pipelines for it are built.
    pub fn set_level_quality(&mut self, quality: LevelQuality) {
        self.level_quality = quality;
    }

    /// Sets the render scale that the levels of detail pick by: `scale`, the frame's. The temporal
    /// upscale rebuilds the whole canvas, so under it every choice by size on the screen follows the
    /// canvas and not the smaller picture: the levels, the patches, the bounds too small to draw,
    /// and how far leaf cards and grass thin out.
    pub fn set_level_scale(&mut self, scale: RenderScale) {
        self.level_scale = taa::counted_scale(self.upscale(), scale);
    }

    /// Says how still the camera's view is: the frames it has accumulated, from 0 while it moves.
    /// The scene's meshes then draw each frame of a still view with the jitter of its sample.
    pub fn set_still(&mut self, still: crate::still::Still) {
        self.still = still;
    }

    /// How still the camera's view is, as [`SceneSettings::set_still`] set it.
    pub fn still(&self) -> crate::still::Still {
        self.still
    }

    /// True while the page lets a still view accumulate its frames. The image tests and hold mode
    /// turn it off, so a captured frame is the frame the sketch drew once.
    pub fn set_still_enabled(&mut self, enabled: bool) {
        self.still_enabled = enabled;
    }

    /// True while the page lets a still view accumulate its frames.
    pub fn still_enabled(&self) -> bool {
        self.still_enabled
    }

    /// Says whether the layouts ask for the pipelines that measured levels fade with, and draw
    /// nothing with them. A list recorded on a device that keeps its quality then also serves a
    /// device whose governor raises the levels' threshold, and a governed start has them built
    /// before a raise needs them. Returns true when it changes, so the layouts build again.
    pub fn set_lists_fades(&mut self, lists: bool) -> bool {
        let changed = self.lists_fades != lists;
        self.lists_fades = lists;
        changed
    }

    /// True while the layouts list those fades ([`SceneSettings::set_lists_fades`]).
    pub(crate) fn lists_fades(&self) -> bool {
        self.lists_fades
    }

    /// The level inputs of `view`, for a canvas of `canvas` pixels drawn at the frame's render scale.
    /// A view with a camera of its own picks by its own projection and draw height. Every other view
    /// picks by the main camera, as its positions are relative to it. The outline view matches the
    /// camera's picture. A mirror measures in its own pixels, but never finer than the camera's
    /// view, and hides the small bounds that the camera's view hides. It may also keep fewer cards
    /// than a mesh's fixed floor, down to the share its own pixels ask for and the crown's width
    /// allows. It takes the threshold in force for the camera too, so a held raise holds in both.
    /// An eye and an object on the same side of a mirror are never farther apart than the mirrored
    /// eye and the object, so the camera's distance errs only toward more detail. A probe's capture view keeps the camera's
    /// measure, as it gathers light through faces of few pixels: a level of so few pixels is smaller
    /// than its mesh, and would dim a small lamp. Off while no mesh has levels, or without a camera.
    pub(crate) fn level_view(&self, view: ViewId, canvas: (u32, u32)) -> LevelRule {
        let quality = self.level_quality();
        let camera = self.views.first();
        let own = self.views.get(view.index());
        let mirror = own.filter(|own| own.mirrored().is_some());
        let source = own.filter(|own| mirror.is_none() && own.camera().is_some());
        let source = source.or(camera);
        let rule = self.level_view_of(source, canvas, quality.threshold, FADE_BAND);
        let (Some(camera), Some(mirror)) = (camera, mirror) else {
            return rule;
        };
        let rows = |view: &View| view.draw_size(canvas, self.level_scale).1.max(1) as f32;
        rule.at_share((rows(mirror) / rows(camera)).min(1.0))
            .below_floor()
    }

    /// The level inputs of a shadow map's view through `lens`: a caster draws the coarsest level, and
    /// the coarsest patches, whose error covers fewer texels of the map than the shadow threshold,
    /// whatever the camera's distance. A cached shadow map then stays valid while the camera
    /// moves. Distance bands, and levels given by a distance or by coverage, keep the camera's
    /// measures, and the view draws no fading band ([`LevelRule::for_light`]). A far cascade also
    /// thins leaf cards by its own texels, below the camera's floor where they allow.
    pub(crate) fn shadow_level_view(
        &self,
        canvas: (u32, u32),
        lens: LightLens,
        far: bool,
    ) -> LevelRule {
        let quality = self.level_quality();
        let camera = self.level_view_of(self.views.first(), canvas, quality.threshold, 0.0);
        let rule = LevelRule::for_light(&camera, lens, quality.shadow_threshold);
        if far {
            rule.with_far_cards(lens, quality.card_pixels)
        } else {
            rule
        }
    }

    /// The rule by which shadow view `view` picks its casters' levels and patches in its own texels:
    /// a cascade of `shadow`'s, or a tile of `tiles`'. `None` for a view that is neither, or a
    /// tile that does not draw in the frame. The near cascade keeps the camera's share, so its
    /// cached depth thins as the leaves the camera sees do. A far cascade thins by its own texels,
    /// never keeping more cards than the camera's share, and may go below the mesh's fixed floor.
    /// A tile keeps its depth while the camera moves, so its casters thin by the tile's own texels:
    /// a share that follows the camera would go stale there.
    pub fn shadow_rule(
        &self,
        view: ViewId,
        shadow: Option<&crate::shadows::ShadowFrame>,
        tiles: &ShadowTiles,
        canvas: (u32, u32),
    ) -> Option<LevelRule> {
        match (view.cascade_index(), view.tile_index()) {
            (Some(cascade), _) => {
                let shadow = shadow.filter(|shadow| cascade < shadow.cascades.count)?;
                Some(self.shadow_level_view(canvas, shadow.lens(cascade), cascade > 0))
            }
            (None, Some(tile)) => {
                let lens = tiles.lens(tile)?;
                Some(
                    self.shadow_level_view(canvas, lens, false)
                        .with_light_cards(lens, self.level_quality.card_pixels),
                )
            }
            (None, None) => None,
        }
    }

    /// The size in drawn pixels of a median leaf card at which `view` starts to thin its cards. A
    /// picture with more drawn pixels than CSS pixels counts more of them, up to the quality's ratio,
    /// so a plant looks as full there as on a plain screen, and no step of the render scale thins
    /// it on a dense one. A target of a fixed size has texels of its own, and counts those.
    fn card_pixels(&self, view: &View) -> f32 {
        let quality = &self.level_quality;
        let density = if view.target().size.is_some() {
            1.0
        } else {
            self.pixel_ratio * self.level_scale.thousandths() as f32 / 1000.0
        };
        quality.card_pixels * density.clamp(1.0, quality.card_ratio.max(1.0))
    }

    /// The level inputs of a view drawn from `view`'s camera with `threshold` and `band`.
    fn level_view_of(
        &self,
        view: Option<&View>,
        canvas: (u32, u32),
        threshold: f32,
        band: f32,
    ) -> LevelRule {
        let lens = view.and_then(|view| Some((view, view.camera()?.1)));
        // A source's distance band reads the rule even when no mesh has levels, and a scene with a
        // tree of cluster patches picks its patches by the same rule.
        let Some((view, lens)) = lens else {
            return LevelRule::default();
        };
        let (width, height) = view.draw_size(canvas, self.level_scale);
        let p11 = lens.projection(width as f32 / height.max(1) as f32)[5];
        let orthographic = matches!(lens, Lens::Orthographic(_));
        LevelRule::new(height as f32, p11, orthographic, threshold, band)
            .with_cards(height as f32, self.card_pixels(view))
    }

    pub fn meshes(&self) -> &MeshStorage {
        &self.meshes
    }

    /// Mesh storage; a new mesh's engine id is its storage id plus one.
    pub fn meshes_mut(&mut self) -> &mut MeshStorage {
        &mut self.meshes
    }

    pub fn materials(&self) -> &MaterialTable {
        &self.materials
    }

    /// The material table; a material's engine id is its table id plus one.
    pub fn materials_mut(&mut self) -> &mut MaterialTable {
        &mut self.materials
    }

    pub fn textures(&self) -> &TextureStore {
        &self.textures
    }

    pub fn textures_mut(&mut self) -> &mut TextureStore {
        &mut self.textures
    }

    /// What the camera's view draws behind every object, or none for the background color alone,
    /// as in every debug view. While the quality settings turn the physical sky off, the analytic
    /// sky stands in for it.
    pub fn background(&self) -> Option<Background> {
        let background = self.background.filter(|_| !self.debug_view.is_debug())?;
        match (background.source, self.stand_in) {
            (BackgroundSource::Atmosphere(_), Some((sky, gain))) => Some(Background {
                source: BackgroundSource::Sky(sky),
                intensity: background.intensity * gain,
                ..background
            }),
            _ => Some(background),
        }
    }

    /// The factor of the background's own light, without the gain that an analytic stand-in takes:
    /// an add-on's sky layer is lit by its own WGSL, so the gain that dims the stand-in sky must not
    /// dim the layer over it.
    pub fn layer_intensity(&self) -> f32 {
        self.background
            .filter(|_| !self.debug_view.is_debug())
            .map_or(1.0, |background| background.intensity)
    }

    /// The exposed background color that the camera's view draws as a background on the 8-bit
    /// path while the scene shaders shade it before their tone curve, or none: while the vignette
    /// is on. A clear alone would leave the color as it is. The vignette leaves a black clear
    /// black, so a scene without a background color draws none for it.
    pub(crate) fn shaded_background_color(&self) -> Option<[f32; 3]> {
        if self.background().is_some() || self.scene_vignette()[0] <= 0.0 {
            return None;
        }
        Some(self.drawn_output().expose(self.lighting.background?))
    }

    /// Draws `background` behind every object in the camera's view, or only the background color
    /// with none.
    pub fn set_background_source(&mut self, mut background: Option<Background>) {
        if let Some(background) = background.as_mut() {
            background.sun_visibility = self.sun_visibility();
        }
        self.background = background;
        self.update_sky();
    }

    /// Draws `layer` over the background from the next frame on, or nothing with `None`. A layer
    /// dims the share of the sun that it hides, from the disc that the core sky draws, and a map
    /// of the sky captures its light into the slot that the page named.
    pub fn set_sky_layer(&mut self, layer: Option<SkyLayer>, light_slot: u32) {
        self.sky_layer = layer;
        self.sky_light_slot = light_slot;
        self.sky_maps.set_layer(layer);
        let visibility = self.sun_visibility();
        if let Some(background) = self.background.as_mut() {
            background.sun_visibility = visibility;
        }
    }

    /// Places the ring of buffers that a sky map's light capture reads back into: the first of
    /// this builder's GPU ids for it.
    pub fn place_sky_light_buffers(&mut self, first: u32) {
        self.sky_light_buffers = first;
    }

    /// What of the sun the core sky draws: 1 while no layer hides any of it.
    fn sun_visibility(&self) -> f32 {
        1.0 - self
            .sky_layer
            .map_or(0.0, |layer| layer.sun.clamp(0.0, 1.0))
    }

    /// The layer that an add-on draws over the background, or none without a background to draw
    /// over or in a debug view, which draws no background.
    pub fn sky_layer(&self) -> Option<SkyLayer> {
        self.sky_layer.filter(|_| self.background().is_some())
    }

    /// Draws the physical sky while `on`, else the analytic sky in its place, as the quality
    /// settings choose.
    pub fn set_physical_sky(&mut self, on: bool) {
        if self.physical_sky != on {
            self.physical_sky = on;
            self.update_sky();
        }
    }

    /// Sets the steps of each ray of the sky's volumetric cloud tier: 0 draws the flat layer, and a
    /// number greater than 0 the volumetric clouds, at that many steps.
    pub fn set_cloud_steps(&mut self, steps: u32) {
        self.cloud_steps = steps;
    }

    /// Keeps the physical sky's tables and the cloud noise field on the GPU while `keep`, in frames
    /// that draw neither; else the first such frame frees them. A calibration keeps them from the
    /// frames that build its heavier presets ahead until it ends, so its switch finds them made.
    pub fn set_keep_sky_tiers(&mut self, keep: bool) {
        self.keep_sky_tiers = keep;
    }

    /// True while the physical sky's tables and the cloud noise field stay in frames that draw
    /// neither.
    pub fn keeps_sky_tiers(&self) -> bool {
        self.keep_sky_tiers
    }

    /// Says whether the frame that starts builds another preset ahead, and whether such builds stall
    /// the frames.
    pub fn set_builds_ahead(&mut self, builds: BuildsAhead) {
        self.builds_ahead = builds;
    }

    /// Whether the frame builds another preset ahead, and whether such builds stall the frames.
    pub fn builds_ahead(&self) -> BuildsAhead {
        self.builds_ahead
    }

    /// The steps of each ray of the sky's volumetric cloud tier: 0 draws the flat layer.
    pub fn cloud_steps(&self) -> u32 {
        if self.cloud_reference && self.cloud_steps > 0 {
            REFERENCE_STEPS
        } else {
            self.cloud_steps
        }
    }

    /// Draws the volumetric clouds with the reference march while `on`: far more steps than any
    /// preset spends, averaged over far more frames before a still view stops marching. A
    /// development build's page switch turns it on, to measure the tier's own clouds against it.
    pub fn set_cloud_reference(&mut self, on: bool) {
        self.cloud_reference = on;
    }

    /// The camera's cloud step in this frame of `scene`'s positions of `parity`, on a canvas of
    /// `canvas` pixels at render scale `scale`, or `None` while the sky draws no volumetric
    /// clouds or there is no camera. Call it once per recorded frame. A frame that does not draw,
    /// `draws` false, leaves the history as the last frame that drew left it.
    pub(crate) fn cloud_frame(
        &mut self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
        scale: RenderScale,
        draws: bool,
    ) -> Option<CloudFrame> {
        self.cloud_source = None;
        let steps = self.cloud_steps();
        let settled = if self.cloud_reference {
            REFERENCE_FRAMES
        } else {
            SETTLED_FRAMES
        };
        let background = self.background().filter(|background| {
            steps > 0
                && matches!(
                    background.source,
                    BackgroundSource::Sky(_) | BackgroundSource::Atmosphere(_)
                )
        });
        let Some(background) = background else {
            self.clouds.forget();
            return None;
        };
        let view = self.views.first()?;
        let aspect = canvas.0 as f32 / canvas.1.max(1) as f32;
        let camera = view.transform(scene, parity, aspect)?;
        let seen = CloudView {
            view_proj: camera.view_proj,
            orthographic: camera.eye[3] == 0.0,
            size: view.draw_size(canvas, scale),
            canvas,
        };
        // The physical sky's tables light the clouds. The step runs before this frame records
        // them, so it reads the height that the last frame drew them for: a camera that rises
        // past what the tables hold marches the clouds again from the next frame.
        let sky_height = match self.sky_maps.sky() {
            Some(MapSky::Physical { height, .. }) => Some(height),
            _ => None,
        };
        let source = CloudSource::new(background, steps, sky_height);
        let source = match background.source {
            BackgroundSource::Atmosphere(atmosphere) if atmosphere.clouds.on => {
                // The camera's place in the scene, from which the march starts too. The view's own
                // `eye` is relative to the camera, and stands at the origin in every frame.
                let place = camera.cell.absolute().map(|v| v as f32);
                source.at(atmosphere.place_of(place).map(|km| km as f32))
            }
            _ => source,
        };
        self.clouds.set_clock(self.clock[0]);
        let mut frame = if draws {
            self.clouds.advance(seen, source, settled)?
        } else {
            self.clouds.advance_without_drawing(seen, source, settled)?
        };
        frame.reference = self.cloud_reference;
        self.cloud_source = Some((source, settled));
        Some(frame)
    }

    /// The mirror views that keep a history of their clouds, with their steps in this frame, with
    /// the arguments of [`Self::cloud_frame`]. Call it once per recorded frame, after that call and
    /// once the views' turns and sizes are the frame's. A mirror that waits for its turn keeps its
    /// history and takes no step.
    pub(crate) fn mirror_cloud_frames(
        &mut self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
        scale: RenderScale,
        draws: bool,
    ) -> [Option<MirrorClouds>; MIRRORS] {
        let camera = (self.views[ViewId::CAMERA.index()].camera())
            .and_then(|(camera, lens)| Some((scene.resolve(camera).ok()?, lens)))
            .filter(|(_, lens)| matches!(lens, Lens::Perspective(_)));
        let (Some((source, settled)), Some((slot, lens))) = (self.cloud_source, camera) else {
            self.mirror_clouds = Default::default();
            return [None; MIRRORS];
        };
        let world = *scene.world(parity).matrix(slot as usize);
        let views = &self.views;
        let keeps = views.iter().enumerate().filter(|(_, view)| {
            let target = view.target();
            view.mirrored().is_some()
                && !view.is_removed()
                && view.canvas_rect().is_none()
                && target.shown
                && (target.enabled || target.was_on)
        });
        let keeps = keeps.map(|(index, _)| ViewId::from_index(index));
        MirrorHistory::assign(&mut self.mirror_clouds, keeps);
        let due = self
            .mirror_clouds
            .map(|history| history.view.is_some_and(|view| self.view_draws(view)));
        let (views, reference, now) = (&self.views, self.cloud_reference, self.clock[0]);
        std::array::from_fn(|place| {
            let history = &mut self.mirror_clouds[place];
            history.stepped = false;
            history.state.set_clock(now);
            let id = history.view?;
            let view = &views[id.index()];
            let pixels = view.target().size.unwrap_or(canvas);
            let aspect = pixels.0 as f32 / pixels.1.max(1) as f32;
            let seen = (view.mirrored())
                .and_then(|mirror| mirror.directions(&world, &lens, aspect))
                .map(|view_proj| CloudView {
                    view_proj,
                    orthographic: false,
                    size: view.draw_size(canvas, scale),
                    canvas: view.drawn_size(canvas, scale),
                });
            let mut frame = match seen.filter(|_| due[place]) {
                Some(seen) if draws => {
                    history.stepped = true;
                    history.state.advance(seen, source, settled)
                }
                Some(seen) => history.state.advance_without_drawing(seen, source, settled),
                None => None,
            };
            if let Some(frame) = &mut frame {
                frame.reference = reference;
            }
            Some(MirrorClouds {
                view: id,
                size: view.target().graph_size(),
                frame,
            })
        })
    }

    /// Starts the cloud histories again after the frame made their textures again, as
    /// [`CloudHistoryState::restart`] does for a frame that `draws` or not.
    pub(crate) fn restart_clouds(&mut self, draws: bool) {
        self.clouds.restart(draws);
        for history in &mut self.mirror_clouds {
            history.restart(draws);
        }
    }

    /// Forgets the cloud histories that a frame blended nothing into, though their views took a
    /// step: those whose place `drawn` gives false for.
    pub(crate) fn forget_undrawn_clouds(&mut self, drawn: [bool; HISTORIES]) {
        if !drawn[0] {
            self.clouds.forget();
        }
        for (history, drawn) in self.mirror_clouds.iter_mut().zip(&drawn[1..]) {
            if history.stepped && !drawn {
                history.state.forget();
            }
        }
    }

    /// Turns each camera view's depth prepass on or off from the next recorded frame on. Ambient
    /// occlusion, contact shadows, the bounce light and screen-space reflections still draw it
    /// while they run, as they read its depth.
    pub fn set_depth_prepass(&mut self, on: bool) {
        self.depth_prepass = on;
    }

    /// Gives the mirror views the depth prepass that the other views have, or leaves it out of
    /// them, from the next recorded frame on. Both draw the same picture.
    pub fn set_mirror_prepass(&mut self, on: bool) {
        self.mirror_prepass = on;
    }

    /// True when the opaque pass of `view` draws without the depth prepass that the other views
    /// have: a mirror's, whose picture is small and whose depth no pass reads before it.
    pub(crate) fn draws_alone(&self, view: ViewId) -> bool {
        self.switches.drawn().alone
            && (self.views.get(view.index())).is_some_and(|view| view.mirrored().is_some())
    }

    /// True while each camera view draws a depth prepass before its opaque pass.
    pub fn depth_prepass(&self) -> bool {
        self.depth_prepass
    }

    /// The physical sky's settings while the scene's background is one, whichever sky draws.
    fn atmosphere(&self) -> Option<&Atmosphere> {
        match &self.background {
            Some(Background {
                source: BackgroundSource::Atmosphere(atmosphere),
                ..
            }) => Some(atmosphere),
            _ => None,
        }
    }

    /// The physical sky's settings and its background's intensity while its own tables draw it:
    /// the scene's background is the physical sky, the quality settings draw it, and no debug view
    /// draws.
    pub(crate) fn physical_sky(&self) -> Option<(&Atmosphere, f32)> {
        let intensity = self.background()?.intensity;
        match &self.background()?.source {
            BackgroundSource::Atmosphere(_) => Some((self.atmosphere()?, intensity)),
            _ => None,
        }
    }

    /// Draws the physical sky's stars from a map, or scatters them without one, from the next frame
    /// on.
    pub fn set_star_map(&mut self, map: Option<StarMap>) {
        self.star_map = map;
    }

    /// The physical sky's star map, while its texture lives.
    pub(crate) fn star_map(&self) -> Option<StarMap> {
        self.star_map
            .filter(|map| self.textures.is_live(map.texture))
    }

    /// The sky whose clouds shade the scene, whatever draws it on this quality setting. The analytic
    /// sky has the clouds of the five flat keys alone.
    pub(crate) fn clouded_sky(&self) -> Option<Atmosphere> {
        match self.background?.source {
            BackgroundSource::Atmosphere(atmosphere) => Some(atmosphere),
            BackgroundSource::Sky(sky) => Some(Atmosphere {
                cloud_scale: sky.cloud_scale,
                cloud_speed: sky.cloud_speed,
                cloud_coverage: sky.cloud_coverage,
                cloud_density: sky.cloud_density,
                cloud_elevation: sky.cloud_elevation,
                time: sky.time,
                ..Atmosphere::default()
            }),
            _ => None,
        }
    }

    /// Brings the sky maps, the air's model and the analytic stand-in in line with the background
    /// and the quality settings.
    fn update_sky(&mut self) {
        self.sky_generation = self.sky_generation.wrapping_add(1);
        self.update_sky_tables();
        self.update_haze();
    }

    fn update_sky_tables(&mut self) {
        self.stand_in = None;
        let Some(background) = self.background else {
            return;
        };
        match background.source {
            BackgroundSource::Sky(sky) => self.sky_maps.set_sky(MapSky::analytic(sky)),
            BackgroundSource::Atmosphere(atmosphere) => {
                let air = atmosphere.air();
                match &mut self.air {
                    Some(model) => model.set_air(air),
                    None => self.air = Some(AirModel::new(air)),
                }
                let model = self.air.as_ref().expect("the model was just made");
                if self.physical_sky {
                    let height = match self.sky_maps.sky() {
                        Some(MapSky::Physical { height, .. }) => height,
                        _ => atmosphere.height_of(0.0),
                    };
                    self.sky_maps
                        .set_sky(MapSky::Physical { atmosphere, height });
                } else {
                    let (sky, gain) = self.stand_in_cache.stand_in(&atmosphere, model);
                    self.stand_in = Some((sky, gain));
                    self.sky_maps.set_sky(MapSky::Analytic {
                        sky,
                        gain,
                        matched: self.stand_in_cache.light(),
                    });
                }
            }
            _ => {}
        }
    }

    /// Works out the physical sky's one haze color once for each change of the sky, while the scene's
    /// fog takes the sky's color.
    fn update_haze(&mut self) {
        if !self.lighting.fog.is_some_and(|fog| fog.from_sky)
            || self
                .haze
                .is_some_and(|(_, generation)| generation == self.sky_generation)
        {
            return;
        }
        self.haze = match (self.atmosphere(), &self.air) {
            (Some(atmosphere), Some(model)) => Some((model.haze(atmosphere), self.sky_generation)),
            _ => None,
        };
    }

    /// The scene's fog with the color that a frame's uniform takes. A fog whose scene gave it no
    /// color takes one color of the background: the physical sky's haze, the background color, or a
    /// pale haze over any other. The shaders take the sky's color by direction instead while
    /// [`aerial`](Self::aerial) gives it to them.
    fn drawn_fog(&self) -> Option<Fog> {
        let fog = self.lighting.fog?;
        if !fog.from_sky {
            return Some(fog);
        }
        let color = match (self.background, self.haze) {
            (
                Some(Background {
                    source: BackgroundSource::Atmosphere(_),
                    intensity,
                    ..
                }),
                Some((haze, _)),
            ) => haze.map(|c| c * intensity),
            (None, _) => self.lighting.background.unwrap_or(fog::PLAIN_HAZE),
            _ => fog::PLAIN_HAZE,
        };
        Some(Fog { color, ..fog })
    }

    /// The aerial perspective's values for a camera at height `y` in the world, in a frame whose
    /// exposure is `exposure`: all zero without an atmosphere background that draws, or with no
    /// aerial perspective. The sky's direction color rows for the fog are computed only while
    /// the scene's fog takes the sky's color and the physical sky itself draws; the values are kept across frames and
    /// views for up to four height-and-light planes while the sky and fog flag stay the same.
    fn aerial(&self, y: f32, exposure: f32) -> AerialUniform {
        match (self.atmosphere(), &self.air, self.background) {
            (Some(atmosphere), Some(model), Some(background)) if !self.debug_view.is_debug() => {
                if atmosphere.aerial_perspective <= 0.0 {
                    return AerialUniform::default();
                }
                let light = background.intensity * exposure;
                let fog = self.lighting.fog.is_some_and(|fog| fog.from_sky)
                    && self.physical_sky().is_some();
                let key = AerialKey {
                    sky: self.sky_generation,
                    y: y.to_bits(),
                    light: light.to_bits(),
                    fog,
                };
                if let Some(cached) = self
                    .aerial_cache
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .entries
                    .iter()
                    .flatten()
                    .find(|entry| entry.key == key)
                    .map(|entry| entry.value)
                {
                    return cached;
                }
                let value = AerialUniform::of(atmosphere, model, y, light, fog);
                let mut cache = self
                    .aerial_cache
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                let at = cache.next;
                cache.entries[at] = Some(AerialEntry { key, value });
                cache.next = (at + 1) % AERIAL_CACHE_SLOTS;
                value
            }
            _ => AerialUniform::default(),
        }
    }

    /// Records the light tables' images into `array`, which the probes own: the pixels that a
    /// sketch wrote, and a texture's copy once the frame's texture work has its texels on the GPU.
    /// `probe_layers` gives the probe layers that the images follow. Returns true when the array's
    /// texels change.
    pub(crate) fn record_light_images(
        &mut self,
        list: &mut DrawList,
        array: u32,
        probe_layers: u32,
    ) -> Result<bool, RecordError> {
        let Self {
            light_tables,
            textures,
            ..
        } = self;
        light_tables.record(list, array, probe_layers, |handle| {
            textures.copy_source(handle)
        })
    }

    /// Records the frame's texture work, writes each map's layer into its material's row when a
    /// map changed, or a texture's layer became ready or stopped drawing, then uploads the rows
    /// that changed into `table`. While the textures near their memory budget, it also reads part
    /// of the scene for the budget's estimate of what each texture needs. Returns true when a map's
    /// bind group was made again, which render bundles that bind it must see.
    pub(crate) fn record_materials(
        &mut self,
        input: &FrameInput<'_>,
        list: &mut DrawList,
        arena: &mut UploadArena,
        table: MaterialStorage,
        sky: &PhysicalSkyPass,
        noise: u32,
    ) -> Result<bool, RecordError> {
        let frame = input.frame;
        if self.textures.needs_estimate()
            && let Some(view) = self.need_view(input)
        {
            self.textures.estimate_needs(
                input.scene,
                input.batches,
                &self.materials,
                self.override_material,
                &view,
            );
        }
        let remade = self.textures.record(list, frame)?;
        // A map of the physical sky starts a fill from the panorama of the sky as it is now, which
        // the pass draws once the frame's texture work has made the map ready, so a held frame,
        // whose first frame makes it, fills it too.
        self.sky_maps.set_clock(self.clock_seconds()[0]);
        let drawn = self.sky_maps.wants_panorama(&self.textures) && sky.record_panorama(list)?;
        let cloud_steps = self.cloud_steps;
        self.sky_maps.record(
            &self.textures,
            list,
            drawn,
            sky.panorama(),
            self.air.as_ref(),
            crate::sky_maps::LightTarget {
                buffers: self.sky_light_buffers,
                slot: self.sky_light_slot,
            },
            cloud_steps,
            noise,
        )?;
        let layers_changed = self.textures.take_layers_changed();
        let pass_layers_changed = self.textures.take_pass_layers_changed();
        let textures = &self.textures;
        self.materials.update_map_layers(
            layers_changed || pass_layers_changed,
            |map| textures.ready_layer(map),
            |first, second| textures.same_array(first, second),
            |map| textures.premultiplied(map),
        );
        if let Some(ids) = self.materials.take_changed() {
            let rows = self.materials.rows(ids.clone());
            let switches = (self.row_switches, &mut self.switched_rows);
            write_material_rows(list, arena, table, ids.start, rows, switches)?;
        }
        if let Some(ids) = self.materials.take_values_changed() {
            let values = self.materials.values(ids.clone());
            let (texture, first) = match table {
                MaterialStorage::Buffer { values, .. } => (values, ids.start),
                MaterialStorage::Texture(texture) => {
                    (texture, self.materials.capacity() + ids.start)
                }
            };
            write_table_rows(
                list,
                arena,
                MaterialStorage::Texture(texture),
                first,
                values,
            )?;
        }
        Ok(remade)
    }

    /// What the texture budget's estimate of need reads of the camera's view, or `None` when the
    /// view has no camera.
    fn need_view(&self, input: &FrameInput<'_>) -> Option<NeedView> {
        let (_, lens) = self.views[ViewId::CAMERA.index()].camera()?;
        let parity = input.parity();
        let view = self.view_frame(
            ViewId::CAMERA,
            input.scene,
            parity,
            input.canvas,
            input.render_scale,
        )?;
        Some(NeedView {
            camera: view.camera,
            frustum: view.frustum,
            lens,
            height: input.canvas.1 as f32,
            frame: input.frame,
            parity,
            // Only a 2D background takes a layer that the budget may drop; cube textures keep
            // their levels.
            background: match self.background.map(|b| b.source) {
                Some(BackgroundSource::Texture(texture)) => texture,
                _ => Handle::NONE,
            },
        })
    }

    /// The bind group of the maps that a material draws with through `pipeline`, as
    /// [`SceneSettings::pipeline_of`] chose it, or 0 when that pipeline reads no map.
    pub fn texture_group(&self, material: u32, pipeline: DrawKey) -> u32 {
        match pipeline.template {
            template::INSTANCED_UNLIT_MAP
            | template::SPRITE_MAP
            | template::PARTICLE_MAP
            | template::PARTICLE_LIT_MAP => {
                let map = self.materials.map(material - 1, MapSlot::BaseColor);
                self.textures.group_id(map).unwrap_or(0)
            }
            maps if reads_material_maps(maps) => self
                .map_groups
                .get(material as usize - 1)
                .copied()
                .unwrap_or(0),
            _ => 0,
        }
    }

    /// True when a material has a map in any slot whose texture lives, or a live displacement map.
    fn has_live_map(&self, id: u32) -> bool {
        self.materials
            .maps(id)
            .iter()
            .chain([&self.materials.displacement_map(id)])
            .any(|&map| self.textures.is_live(map))
    }

    /// True when a material's displacement map moves its vertices: its texture lives.
    fn displaces(&self, id: u32) -> bool {
        self.textures.is_live(self.materials.displacement_map(id))
    }

    /// Gets the materials ready for a rebuild of the draw tables. After a material was destroyed,
    /// the pipelines of custom templates that no live material draws with are released. Then each
    /// material that samples maps finds its bind group: a standard material with a live map, and a
    /// custom material with textures, whose slots without a texture bind a white texel. A texture
    /// that moves to another array changes its material's group, and such a move comes with a
    /// rebuild.
    pub(crate) fn prepare_rebuild(&mut self, pipelines: &mut PipelineCache) {
        let count = self.materials.len();
        if self.materials.take_destroyed() {
            let (materials, post) = (&self.materials, &*self);
            // Effects, their joined shaders, the tone curve and the layer over the sky take
            // templates of the same range as custom materials, so a template that they use stays.
            pipelines.release(|template| {
                materials.custom_template_unused(template) && !post.post_uses_template(template)
            });
        }
        self.find_other_parallax(pipelines);
        self.map_groups.resize(count as usize, 0);
        for id in 0..count {
            let shading = self.materials.shading(id);
            let samples = match shading {
                // An anisotropic material draws through the maps template even with no map, which
                // reads the group's placeholders where a slot has no live map.
                Ok(Shading::Lit) => {
                    self.has_live_map(id) || self.materials.features(id) & feature::ANISOTROPY != 0
                }
                Ok(Shading::Custom(custom)) => custom.textures > 0,
                _ => false,
            };
            let maps = self.materials.maps(id);
            let height = self.materials.displacement_map(id);
            let parallax = self.draws_parallax(id);
            self.map_groups[id as usize] = if !samples {
                0
            } else if matches!(shading, Ok(Shading::Lit)) && self.shared_map_units > 0 {
                let (group, units) = self
                    .textures
                    .shared_map_group(&maps, height, parallax, self.shared_map_units)
                    .unwrap_or((0, [None; MAP_SLOTS + 1]));
                let unit = |unit: Option<u8>| unit.unwrap_or(NO_UNIT);
                let mut slots = [NO_UNIT; MAP_SLOTS];
                for (slot, &held) in slots.iter_mut().zip(&units) {
                    *slot = unit(held);
                }
                self.materials.set_map_units(id, slots);
                self.materials.set_height_unit(id, unit(units[MAP_SLOTS]));
                group
            } else {
                let scene = self.materials.reads_scene_depth(id);
                self.textures
                    .map_set_group(&maps, height, parallax, scene)
                    .unwrap_or(0)
            };
        }
    }

    /// The camera the canvas shows the scene from: a scene object, and its lens.
    pub fn set_camera(&mut self, camera: Handle, lens: impl Into<Lens>) {
        self.views[ViewId::CAMERA.index()].set_camera(camera, lens.into());
    }

    /// Fits the main directional light's cascades to `camera`, a camera object with its lens, in
    /// place of the camera's view, or to the camera's view again with `None`. The camera's view
    /// still draws the frame, so it can watch the cascades from elsewhere. A camera object that
    /// no longer exists leaves the cascades to the camera's view.
    pub fn set_shadow_camera(&mut self, camera: Option<(Handle, Lens)>) {
        self.shadow_camera = camera;
    }

    /// Sets the layers of the objects a view draws. A change needs no rebuild of the draw
    /// tables: culling tests the view's mask every frame.
    pub fn set_layers(&mut self, view: ViewId, mask: u32) {
        if let Some(view) = self.views.get_mut(view.index()) {
            view.set_layers(mask);
        }
    }

    /// Adds a view that draws the scene into a target of its own, with the engine's names, or
    /// returns `None` when the builder already draws [`MAX_VIEWS`] views.
    pub fn add_view(&mut self, view: View) -> Option<ViewId> {
        self.add_named_view(view, ViewNames::default())
    }

    /// Adds a view that draws the scene into a target of its own, with `names` in the render
    /// graph, in the place of the first removed view or after the last. Returns `None` when the
    /// builder already draws [`MAX_VIEWS`] views.
    pub fn add_named_view(&mut self, mut view: View, names: ViewNames) -> Option<ViewId> {
        let place = match self.views.iter().skip(1).position(View::is_removed) {
            Some(place) => place + 1,
            None if self.views.len() < MAX_VIEWS => {
                self.views.push(View::removed());
                self.view_names.push(ViewNames::default());
                self.views.len() - 1
            }
            None => return None,
        };
        if let Some(pass) = view.compute_pass_mut() {
            self.passes_added = self.passes_added.wrapping_add(1);
            pass.added = self.passes_added;
        }
        self.views[place] = view;
        self.view_names[place] = names;
        self.link_view_reads();
        let view = ViewId::from_index(place);
        // The surfaces of a view that had the place show nothing of this one.
        self.sight.clear_surfaces(view);
        Some(view)
    }

    /// Removes a view other than the camera's. Its place draws nothing until the next view added
    /// takes it, so the places of the other views stay.
    pub fn remove_view(&mut self, view: ViewId) {
        if view == ViewId::CAMERA || view.index() >= self.views.len() {
            return;
        }
        self.views[view.index()] = View::removed();
        self.view_names[view.index()] = ViewNames::default();
        self.link_view_reads();
    }

    /// Puts `view` back in its own place `id` with `names`, after a removal that the render graph
    /// refused, so the page's pass still names its place. A place that another view took since
    /// stays as it is.
    fn restore_view(&mut self, id: ViewId, view: View, names: ViewNames) {
        if id == ViewId::CAMERA || !self.views.get(id.index()).is_some_and(View::is_removed) {
            return;
        }
        self.views[id.index()] = view;
        self.view_names[id.index()] = names;
        self.link_view_reads();
    }

    /// Finds the views whose targets each view reads, by the names of their targets. A name that
    /// no view's target has reaches the render graph, which fails to compile on it.
    fn link_view_reads(&mut self) {
        for index in 0..self.views.len() {
            let reads = self.view_names[index]
                .reads
                .iter()
                .filter_map(|name| {
                    self.view_names
                        .iter()
                        .zip(&self.views)
                        .position(|(other, view)| !view.is_removed() && other.target == *name)
                })
                .fold(0, |mask, place| mask | (1 << place));
            self.views[index].target_mut().reads = reads;
        }
    }

    /// Sets the camera object and the lens that a view draws from.
    pub fn set_view_camera(&mut self, view: ViewId, camera: Handle, lens: impl Into<Lens>) {
        if let Some(view) = self.views.get_mut(view.index()) {
            view.set_camera(camera, lens.into());
        }
    }

    /// Sets the rectangle of the canvas that a view draws into, from the next frame on.
    pub fn set_view_rect(&mut self, view: ViewId, rect: CanvasRect) {
        if let Some(view) = self.views.get_mut(view.index()) {
            view.set_canvas_rect(rect);
        }
    }

    /// Sets how many times the targets of mirror views without a size of their own halve the
    /// render size, from the next frame on.
    pub fn set_mirror_halvings(&mut self, halvings: u8) {
        self.mirror_halvings = halvings;
    }

    /// The particle systems of the particles add-on.
    pub fn particles(&self) -> &ParticleTable {
        &self.particles
    }

    /// The particle systems, to make, change and destroy them.
    pub fn particles_mut(&mut self) -> &mut ParticleTable {
        &mut self.particles
    }

    /// The draws that make their vertices from a vertex count alone.
    pub fn vertex_draws(&self) -> &VertexDrawTable {
        &self.vertex_draws
    }

    /// Those draws, to make, change and destroy them.
    pub fn vertex_draws_mut(&mut self) -> &mut VertexDrawTable {
        &mut self.vertex_draws
    }

    /// The draws of an add-on feature whose instance count the GPU writes.
    pub fn feature_instances(&self) -> &FeatureInstanceTable {
        &self.feature_instances
    }

    /// Those draws, to make, change and destroy them.
    pub fn feature_instances_mut(&mut self) -> &mut FeatureInstanceTable {
        &mut self.feature_instances
    }

    /// Moves the views on to the next frame: each mirror view takes the camera's layers unless it
    /// has its own, and the preset's size unless it has its own, and each view that draws once in
    /// several frames moves its turn on, drawing at once into a texture of a new size for the
    /// frame's canvas `canvas` and render scale `scale`. A frame that does not draw, `draws` false,
    /// uses up no view's turn, and a mirror whose surfaces no camera sees rests, from the cameras'
    /// places in `scene` at the frame's `parity`. A builder calls it once per frame, before it
    /// culls the views and before it syncs its graph with them.
    pub(crate) fn pace_views(
        &mut self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
        scale: RenderScale,
        draws: bool,
    ) {
        let hidden = self.hidden_mirrors(scene, parity, canvas, scale);
        let camera_layers = self.views[ViewId::CAMERA.index()].layers();
        let halvings = self.mirror_halvings;
        for (index, view) in self.views.iter_mut().enumerate().skip(1) {
            view.follow_camera(halvings, camera_layers);
            let made = view.target().graph_size().made(canvas, scale);
            let hidden = hidden & (1 << index) != 0;
            view.target_mut().pace(made, draws, hidden);
        }
    }

    /// The mirrors whose surfaces no camera of the frame sees, as a mask of view places: those that
    /// name their surfaces, and that no other pass and no effect reads.
    fn hidden_mirrors(
        &mut self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
        scale: RenderScale,
    ) -> u32 {
        let shows = |maps: &EffectMaps| {
            let views = maps
                .textures
                .iter()
                .map(|&map| self.textures.pass_view(map));
            views.fold(0, |mask, view| mask | view)
        };
        let effects = self.effects.iter();
        let read = effects.fold(0, |mask, effect| mask | shows(&effect.maps));
        let views = self.views.iter().filter(|view| !view.is_removed());
        let read = views.fold(read, |mask, view| {
            let sampled = view.fullscreen_pass().map_or(0, |pass| shows(&pass.maps))
                | view.compute_pass().map_or(0, |pass| shows(&pass.maps));
            mask | view.target().reads | sampled
        });
        let mut hidden = self
            .views
            .iter()
            .enumerate()
            .filter(|(_, view)| !view.is_removed() && view.mirrored().is_some())
            .fold(0, |mask, (index, _)| mask | (1 << index))
            & self.sight.named()
            & !read;
        for index in 0..self.views.len() {
            if hidden == 0 {
                break;
            }
            // The camera's view and the views that draw into a rectangle of the canvas show the
            // mirrors. A pass draws none that it does not read.
            let view = &self.views[index];
            let on_canvas = view.canvas_rect().is_some() && !view.is_removed();
            if index != ViewId::CAMERA.index() && !(on_canvas && view.target().enabled) {
                continue;
            }
            let near = match view.camera() {
                Some((_, Lens::Perspective(lens))) => f64::from(lens.near),
                _ => 0.0,
            };
            let sees_ground = view.layers() & DEFAULT_LAYERS != 0;
            let frame = self.view_frame(ViewId::from_index(index), scene, parity, canvas, scale);
            // A view without a camera draws nothing.
            let Some(frame) = frame else {
                continue;
            };
            let looker = Looker {
                eye: frame.camera.absolute(),
                view_proj: &frame.uniform.view_proj,
                near,
            };
            for place in 1..self.views.len() {
                if hidden & (1 << place) != 0 && self.sight.sees(place, &looker, sees_ground) {
                    hidden &= !(1 << place);
                }
            }
        }
        hidden
    }

    /// Names the surfaces that show the mirror view `view`, as boxes in the world, from the next
    /// frame on. The view then draws only in frames whose cameras may see one of them (see
    /// [`crate::sight`]): in none, for no boxes. An object that shows the mirror outside the boxes
    /// may show an old image. Allocates only when the views name more boxes than ever before.
    pub fn set_view_surfaces(
        &mut self,
        view: ViewId,
        surfaces: impl ExactSizeIterator<Item = SurfaceBox>,
    ) -> Result<(), TryReserveError> {
        if view == ViewId::CAMERA || view.index() >= self.views.len() {
            return Ok(());
        }
        self.sight.set_surfaces(view, surfaces)
    }

    /// Lets any surface show the mirror view `view`, which then draws whatever the cameras see.
    pub fn clear_view_surfaces(&mut self, view: ViewId) {
        self.sight.clear_surfaces(view);
    }

    /// Sets the ground that hides what is behind it from the cameras that draw the default layers,
    /// or `None` for a scene without one.
    pub fn set_ground(&mut self, ground: Option<Ground>) {
        self.sight.set_ground(ground);
    }

    /// The ground that hides what is behind it, to set how it draws.
    pub fn ground_mut(&mut self) -> Option<&mut Ground> {
        self.sight.ground_mut()
    }

    /// Picks the reflection probe that captures in frame `frame`, and switches the capture views
    /// on for it, or off. A builder calls it once a frame, before it culls the views: a WebGL2
    /// builder's job workers cull before the frame records. Later calls in the same frame change
    /// nothing.
    pub(crate) fn prepare_probe_capture(&mut self, frame: u32) {
        let Some(views) = self.probe_views else {
            return;
        };
        if self.probe_frame == Some(frame) {
            return;
        }
        self.probe_frame = Some(frame);
        let code = self.probes.generator();
        self.probes
            .pick_capture(code.is_some_and(|id| self.textures.has_arrived(id)));
        let capturing = self.probes.capturing();
        for view in views {
            let view = &mut self.views[view.index()];
            view.target_mut().enabled = capturing.is_some();
            if let Some(probe) = capturing {
                view.set_layers(probe.layers);
            }
        }
    }

    /// True when a view draws the scene's background behind its objects: the camera's view, each
    /// mirror view, whose image shows the sky as a mirror does, and each other view of a scene
    /// that clears to the camera's color, as a three.js render target shows the scene's
    /// background. A view with a clear color of its own shows that color instead.
    pub(crate) fn draws_background(&self, view: ViewId) -> bool {
        view == ViewId::CAMERA
            || self.views.get(view.index()).is_some_and(|view| {
                view.mirrored().is_some()
                    || view.captured_face().is_some()
                    || (view.fullscreen_pass().is_none()
                        && view.compute_pass().is_none()
                        && view.target().clear.is_none())
            })
    }

    /// Gives the compute pass of a view new values and textures, from the next frame on. A view of
    /// another kind, or a removed one, keeps what it has.
    pub fn set_compute_values(
        &mut self,
        view: ViewId,
        values: &[f32; EFFECT_FLOATS],
        textures: &[Handle; MAX_TEXTURES],
    ) {
        if let Some(pass) = self
            .views
            .get_mut(view.index())
            .and_then(View::compute_pass_mut)
        {
            pass.values = *values;
            pass.maps.textures = *textures;
        }
    }

    /// Gives the compute pass of a view the number of runs that a frame records, from the next
    /// frame on. A view of another kind, or a removed one, keeps what it has.
    pub fn set_compute_steps(&mut self, view: ViewId, steps: u32) {
        let Some(declared) = self.views.get_mut(view.index()) else {
            return;
        };
        if let Some(pass) = declared.compute_pass_mut() {
            pass.steps = steps;
        } else if let Some(pass) = declared.fullscreen_pass_mut().filter(|pass| pass.fallback) {
            // A WebGL2 page runs the fragment form in place of the compute pass.
            pass.steps = steps;
        }
    }

    /// Asks the compute pass of a view to start its states again, from the next frame on: the
    /// frame clears both states before the pass's first run. A view of another kind, or a removed
    /// one, keeps what it has.
    pub fn reset_compute_state(&mut self, view: ViewId) {
        let Some(declared) = self.views.get_mut(view.index()) else {
            return;
        };
        if let Some(pass) = declared.compute_pass_mut() {
            pass.reset = pass.reset.wrapping_add(1);
        } else if let Some(pass) = declared.fullscreen_pass_mut().filter(|pass| pass.fallback) {
            pass.reset = pass.reset.wrapping_add(1);
        }
    }

    /// Gives the full-screen pass of a view new values and textures, from the next frame on. A view
    /// of a scene, or a removed one, keeps what it has.
    pub fn set_fullscreen_values(
        &mut self,
        view: ViewId,
        values: &[f32; EFFECT_FLOATS],
        textures: &[Handle; MAX_TEXTURES],
    ) {
        if let Some(pass) = self
            .views
            .get_mut(view.index())
            .and_then(View::fullscreen_pass_mut)
        {
            pass.values = *values;
            pass.maps.textures = *textures;
        }
    }

    /// Switches a view other than the camera's on or off. A view switched off keeps the last
    /// image it drew.
    pub fn set_view_enabled(&mut self, view: ViewId, enabled: bool) {
        if let Some(view) = self.views.get_mut(view.index()) {
            view.target_mut().enabled = enabled;
        }
    }

    /// Gives `view` a cadence of one frame in `every`, from the next frame on: it draws in the next
    /// frame, then waits `every - 1` frames after each frame that it draws. A cadence of 1 draws
    /// every frame. The plan does not depend on it, so the graph does not compile again: a caller
    /// that moves its frame rate with the quality preset or the frame budget changes it as often as
    /// it likes.
    pub fn set_view_every(&mut self, view: ViewId, every: u32) {
        if let Some(view) = self.views.get_mut(view.index()) {
            let target = view.target_mut();
            target.every = every.max(1);
            // The next frame draws, whether the view was waiting out its turn or not.
            target.wait = 0;
            target.due = true;
        }
    }

    /// Marks each view's target shown while a live texture shows it, so the camera's passes read
    /// it. A full-screen pass that reads what the camera's view draws runs after the camera's
    /// passes, so they show its image of the frame before. A builder calls it before it syncs its
    /// graph with the views.
    pub(crate) fn mark_shown_views(&mut self) {
        let shown = self.textures.shown_views();
        for (index, view) in self.views.iter_mut().enumerate().skip(1) {
            let capture = view.captured_face().is_some();
            view.target_mut().shown = capture || shown & (1 << index) != 0;
        }
    }

    /// The views whose targets the custom effects' textures show, as a mask of view places.
    pub(crate) fn effect_views(&self) -> u32 {
        self.effects
            .iter()
            .fold(0, |mask, effect| mask | effect.maps.views)
    }

    /// Gives the textures that show views' targets the GPU id of each target, by `target_of`, once
    /// the frame's graph made its textures. With `remade`, the graph made its textures again.
    pub(crate) fn set_view_targets(
        &mut self,
        target_of: impl Fn(ViewId) -> Option<u32>,
        remade: bool,
    ) {
        for index in 1..self.views.len() {
            let view = ViewId::from_index(index);
            self.textures
                .set_pass_target(index as u32, target_of(view), remade);
        }
        if let Some(views) = self.probe_views {
            self.probes.set_faces(views.map(&target_of));
        }
    }

    /// True when a view may draw in the next frame: the camera's view, a view that draws into a
    /// rectangle of the canvas, and any other view that is switched on while a texture shows its
    /// target, or another view or a custom effect reads it. The render graph culls the rest, so a
    /// builder need not cull them.
    pub fn view_draws(&self, view: ViewId) -> bool {
        if view == ViewId::CAMERA {
            return true;
        }
        let Some(drawn) = self.views.get(view.index()) else {
            return false;
        };
        let bit = 1 << view.index();
        let read = self.effect_views() & bit != 0
            || self
                .views
                .iter()
                .any(|other| !other.is_removed() && other.target().reads & bit != 0);
        !drawn.is_removed()
            && drawn.target().draws()
            && (drawn.canvas_rect().is_some()
                || self.textures.shown_views() & bit != 0
                || read
                || drawn.captured_face().is_some())
    }

    /// The views whose targets each view may not show, as a mask of view places, by view: for a
    /// view other than the camera's, every view whose target it does not read, itself included. A
    /// target that is ready before any view draws the scene hides from none, so an object that
    /// sways with a wind field shows in every mirror. The camera's view may show every target.
    pub fn hidden_targets(&self, view: ViewId) -> u32 {
        match self.views.get(view.index()) {
            Some(other) if view != ViewId::CAMERA && view.is_camera() => {
                !(other.target().reads | views_before_scene(&self.views))
            }
            _ => 0,
        }
    }

    /// The views, the camera's first.
    pub fn views(&self) -> &[View] {
        &self.views
    }

    /// The names that each view gives the render graph, by view.
    pub fn view_names(&self) -> &[ViewNames] {
        &self.view_names
    }

    /// The directional light: the direction its light travels, and its exposed color: its linear
    /// color times its intensity and the exposure.
    pub fn set_sun(&mut self, direction: [f32; 3], color: [f32; 3]) {
        self.lighting.sun_direction = normalized_direction(direction);
        self.lighting.sun_color = [color[0], color[1], color[2], 0.0];
    }

    /// The directional lights after the main one, in creation order: `fills`' entries up to
    /// `count`, whose colors are exposed already. They light surfaces without shadows.
    pub fn set_fills(&mut self, fills: &[FillLight; MAX_FILL_DIRECTIONAL_LIGHTS], count: u32) {
        for (k, fill) in fills.iter().enumerate() {
            self.lighting.fill_direction[k] =
                [fill.direction[0], fill.direction[1], fill.direction[2], 0.0];
            self.lighting.fill_color[k] = [fill.color[0], fill.color[1], fill.color[2], 0.0];
        }
        self.lighting.sun_color[3] = count.min(MAX_FILL_DIRECTIONAL_LIGHTS as u32) as f32;
    }

    /// The ambient light's exposed color: its linear color times its intensity and the exposure.
    pub fn set_ambient(&mut self, color: [f32; 3]) {
        self.lighting.ambient = [color[0], color[1], color[2], 0.0];
    }

    /// The exposed light that the hemisphere lights add along each world axis, x, y and z (see
    /// [`null3d_core::lights::FrameLights::hemisphere`]). Their part that every direction gets
    /// belongs in the ambient light.
    pub fn set_hemisphere(&mut self, axes: [[f32; 3]; 3]) {
        self.lighting.hemisphere = axes.map(|[r, g, b]| [r, g, b, 0.0]);
    }

    /// Gathers the lights of the frame whose world output is `parity`'s for the camera's view
    /// (see [`LightTable::gather`]), after the transform update and before the frame records. The
    /// main directional light, the ambient lights and the hemisphere lights become the light the
    /// shaders read, and the light table's visible list holds the point and spot lights the camera
    /// sees. Every light's color takes the exposure that frames draw with. `pipelines_built` is the
    /// newest frame that the thread that draws drew with every pipeline built, which decides what
    /// the list may hold besides a point or spot light.
    pub fn gather_lights(
        &mut self,
        lights: &mut LightTable,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
        pipelines_built: u32,
    ) {
        let view = self
            .view_frame(ViewId::CAMERA, scene, parity, canvas, RenderScale::FULL)
            .map(|frame| LightView {
                camera: frame.camera,
                frustum: frame.frustum,
                layers: frame.layers,
            });
        // Area lights join the visible list only while the lit templates draw with their builds
        // that shade them, so no build meets a light whose code it lacks. This list is made before
        // `step_objects` decides for the frame, so the switch is read as the frame before it
        // left it, except where the answer is already known: a frame that waits for every pipeline
        // its own list creates, which is any frame of a device that has drawn nothing yet, turns
        // area shading on itself.
        self.area_wanted = self.light_tables.ready() && lights.has_area_lights();
        let shading =
            self.object_shading.drawn().areas || (pipelines_built == 0 && self.area_wanted);
        lights.set_area_ready(self.light_tables.ready() && shading);
        let lit = lights.gather(scene, parity, view.as_ref(), self.drawn_output().exposure);
        self.set_sun(lit.sun_direction, lit.sun_color);
        self.set_fills(&lit.fills, lit.fill_count);
        self.set_ambient(lit.ambient);
        self.set_hemisphere(lit.hemisphere);
        self.set_sun_shadow(lit.sun_shadow);
    }

    /// The main directional light's shadows, or `None` when it casts none.
    pub fn set_sun_shadow(&mut self, shadow: Option<SunShadow>) {
        self.lighting.sun_shadow = shadow;
    }

    /// The shadow cascades of the main directional light in the last gathered frame, or 0 when it
    /// casts no shadows.
    pub fn sun_shadow_cascades(&self) -> u32 {
        self.lighting.sun_shadow.map_or(0, |shadow| shadow.cascades)
    }

    /// The main directional light's shadow settings, or None when it casts no shadows.
    pub fn sun_shadow(&self) -> Option<SunShadow> {
        self.lighting.sun_shadow
    }

    /// How the cascades' shadow map stores depth.
    pub fn cascade_depth(&self) -> CascadeDepth {
        self.cascade_depth
    }

    /// The shadow filter and how the far cascades update.
    pub fn shadow_quality(&self) -> ShadowQuality {
        self.lighting.shadow_quality
    }

    /// The shadow filter and how the far cascades update, from the next frame on.
    pub fn set_shadow_quality(&mut self, quality: ShadowQuality) {
        self.lighting.shadow_quality = quality;
    }

    /// Notes the casters of `shapes`, those of the frame's layout, that take their shape from the
    /// target of a view in `written`, a mask of view places. The shadow maps that they can land in
    /// draw again in the next frame.
    pub(crate) fn follow_written(&mut self, shapes: &CasterShapes, written: u32) {
        self.reshaped.note_written(shapes, written);
    }

    /// Draws every shadow cascade and tile again in the next frame, as after a material moved its
    /// casters' vertices or a tinted shadow changed.
    pub fn mark_casters_moved(&mut self) {
        self.casters_moved = true;
    }

    /// Draws every shadow cascade and tile again when the tinted shadows of the frame `input` need
    /// it: after a new color of a tinted shadow, and after a new shape of the shadow tint map,
    /// which holds the cascades' layers and the tiles' in one texture and comes up empty. Without a
    /// view of the camera the map holds no cascade, so the camera's return changes the shape too.
    /// Call it before [`Self::shadow_frame`] and before `tiles` plans the frame, so a cascade or a
    /// tile that rests shows no old tint for a frame.
    #[optimize(size)]
    pub(crate) fn follow_tints(&mut self, input: &FrameInput<'_>, tiles: &mut ShadowTiles) {
        let recolored = self.materials.take_tint_changed();
        let shape = self.materials.any_tints().then(|| {
            let sun = (self.lighting.sun_shadow).filter(|_| {
                let (canvas, scale) = (input.canvas, input.render_scale);
                self.view_frame(ViewId::CAMERA, input.scene, input.parity(), canvas, scale)
                    .is_some()
            });
            let hero = sun.and_then(|sun| self.sun_hero(input.scene, input.parity(), &sun));
            let cascades = sun.map_or([0; 2], |sun| [sun.cascades, sun.map_size]);
            let tiles =
                tiles.shape_for(input.shadow_lights, self.tiles, hero.map(|hero| hero.size));
            (cascades, tiles)
        });
        let empty = shape.is_some() && shape != self.tint_shape;
        self.tint_shape = shape;
        if empty {
            tiles.forget_held();
        }
        if empty || recolored {
            self.mark_casters_moved();
        }
    }

    /// Draws every cascade once more after the pipelines that a scene with tinted shadows made are
    /// built. A caster draws nothing while its pipeline builds, so a far cascade could rest without
    /// its color until its next turn. Call it at the end of the frame `input`, whose list created
    /// pipelines when `created`. The tiles follow the same rule in [`ShadowTiles::finish`].
    pub(crate) fn settle_tints(&mut self, input: &FrameInput<'_>, created: bool) {
        let built = |frame| crate::pipelines::built_by(frame, input.pipelines_built);
        if self.tint_pipelines.is_some_and(built) {
            self.tint_pipelines = None;
            self.shadow_schedule.reset();
        }
        if created && self.materials.any_tints() && !built(input.frame) {
            self.tint_pipelines = Some(input.frame);
        }
    }

    /// The hero object of the shadows `sun`, if they name one that the scene draws.
    fn sun_hero(&self, scene: &SceneStorage, parity: usize, sun: &SunShadow) -> Option<HeroShadow> {
        let [x, y, z, _] = self.lighting.sun_direction;
        HeroShadow::of(
            scene,
            parity,
            sun.hero?,
            [x, y, z],
            sun.hero_size,
            sun.layers,
            sun.bias,
            sun.normal_bias,
        )
    }

    /// True once after [`Self::shadow_frame`] found that casters moved, when the point and spot
    /// lights' tiles must draw again.
    pub fn take_tiles_stale(&mut self) -> bool {
        std::mem::take(&mut self.tiles_stale)
    }

    /// Notes the casters of `shapes`, those of the frame's layout, that take their shape from a
    /// texture which this frame gave other texels, as [`Self::follow_written`] does for a pass. Call
    /// it once the frame's texture work is recorded. Images that arrive in one frame count once.
    pub(crate) fn follow_new_texels(&mut self, shapes: &CasterShapes) {
        self.reshaped
            .note_texels(shapes, self.textures.new_texels());
        self.textures.forget_new_texels();
    }

    /// The casters whose shapes changed before the frame that [`Self::shadow_frame`] planned last,
    /// whatever changed them: a pass, an image or a value of their material. Every kept shadow map
    /// asks this, and [`changed_rows`](crate::caster_shapes::changed_rows) for the rows of a batch.
    pub(crate) fn reshaped(&self) -> &Reshaped {
        self.reshaped.found()
    }

    /// Forgets what the shadow map's layers hold, so every cascade draws in the next frame with
    /// shadows. A builder calls it when it makes its GPU objects again.
    pub fn forget_shadow_maps(&mut self) {
        self.shadow_schedule.reset();
        self.still_shadows.reset();
        self.object_shading.forget();
    }

    /// The key that a pair draws with in the scene's passes, from its shading key: the build that
    /// shades area lights while the objects draw with those.
    pub fn area_key(&self, pipeline: DrawKey) -> DrawKey {
        if self.object_shading.drawn().areas {
            pipeline.lit_by_areas()
        } else {
            pipeline
        }
    }

    /// The key that a pair draws with in the scene's passes, from its shading key: the build with
    /// the pre-integrated lookup for light under the surface while the blur has no taps, a
    /// scattering material draws, and the surface takes it. Other surfaces and frames keep the
    /// ordinary build, which carries no lookup code.
    pub fn lookup_key(&self, pipeline: DrawKey, material: u32) -> DrawKey {
        let draws = lookup_allowed(
            self.subsurface_taps(),
            self.debug_view.is_debug(),
            self.materials.any_scatters(),
            self.scatters(material),
            pipeline.permutation,
            pipeline.state,
        );
        if !draws {
            return pipeline;
        }
        match template::lookup_of(pipeline.template) {
            Some(template) => DrawKey {
                template,
                ..pipeline
            },
            None => pipeline,
        }
    }

    /// The main directional light's shadows in the next frame, whose targets have the canvas's
    /// size: its cascades, fitted to the camera's view, with the cascades that draw in this frame,
    /// or `None` when the light casts no shadows or the camera has nothing to draw from. `shapes`
    /// are the casters' of the last layout. Call it once per frame, as it moves the cascades'
    /// update schedule on.
    pub(crate) fn shadow_frame(
        &mut self,
        input: &FrameInput<'_>,
        shapes: &CasterShapes,
    ) -> Option<ShadowFrame> {
        if std::mem::take(&mut self.casters_moved) {
            self.shadow_schedule.reset();
            self.tiles_stale = true;
        }
        for (id, what) in self.materials.drain_value_changes() {
            let structure = input.structure_changed;
            self.reshaped.note_values(shapes, id, what, structure);
        }
        self.reshaped.find(
            shapes,
            input.scene,
            input.batches,
            &self.levels,
            input.structure_changed,
        );
        let frame = self.fit_shadows(input);
        if frame.is_none() {
            self.shadow_schedule.reset();
            self.still_shadows.release();
            self.moving_casters.forget();
        } else if !input.draws {
            // The cascades that this frame planned draw nothing, so every cascade draws in the next
            // frame that draws.
            self.shadow_schedule.reset();
            self.still_shadows.reset();
        }
        frame
    }

    fn fit_shadows(&mut self, input: &FrameInput<'_>) -> Option<ShadowFrame> {
        let (scene, parity, canvas) = (input.scene, input.parity(), input.canvas);
        let mut shadow = self.lighting.sun_shadow?;
        if self.shadow_fit.sun > 0 {
            shadow.map_size = shadow.map_size.min(self.shadow_fit.sun);
        }
        // A masked custom material's caster reads the camera's view and target, since its own
        // belong to the light.
        let shading = ShadingCamera::of(&self.view_frame(
            ViewId::CAMERA,
            scene,
            parity,
            canvas,
            input.render_scale,
        )?);
        let (camera, lens) = self.views[ViewId::CAMERA.index()].camera()?;
        let slot = scene.resolve(camera).ok()?;
        let view_lens = lens;
        let (fitter, lens) = self
            .shadow_camera
            .and_then(|(camera, lens)| Some((scene.resolve(camera).ok()?, lens)))
            .unwrap_or((slot, lens));
        let world = scene.world(parity).matrix(fitter as usize);
        let aspect = canvas.0 as f32 / canvas.1.max(1) as f32;
        // A light that names no distance follows the farthest visible receiver. The render worker
        // computes it from the camera that places the cascades, so the cascades always fit the
        // distance of the view they draw. The ladder holds the distance for one step, so a raw
        // distance that moves across a ladder step does not make the shadows flicker.
        let fitter_position = scene.cell_position(fitter, parity);
        let mut distance = shadow.distance;
        if shadow.auto {
            let view = LightView {
                camera: fitter_position,
                frustum: Frustum::from_view_projection(&lens.view_projection(world, aspect)),
                layers: self.views[ViewId::CAMERA.index()].layers(),
            };
            let raw = farthest_receiver_distance(scene, input.batches, parity, &view);
            let previous = self.lighting.auto_shadow_distance;
            let held = if raw > 0.0 {
                ladder_distance(previous, raw)
            } else if previous > 0.0 {
                previous
            } else {
                AUTO_FALLBACK
            };
            self.lighting.auto_shadow_distance = held;
            distance = held;
        }
        let quality = self.lighting.shadow_quality;
        let (keeps_still, switched) = self.still_shadows.switch(quality.keep_still);
        if switched {
            self.shadow_schedule.reset();
        }
        let settings = ShadowSettings {
            cascades: shadow.cascades,
            map_size: shadow.map_size,
            bias: shadow.bias,
            normal_bias: shadow.normal_bias,
            intensity: shadow.intensity,
            distance,
            filter: quality.filter,
            blend: quality.blend,
            angular_size: shadow.angular_size,
            soft_taps: quality.soft_taps,
            kept: 0,
        };
        let kept = if keeps_still {
            self.still_shadows.room(
                settings.cascade_count(),
                shadow.map_size,
                self.cascade_depth.texel_bytes(),
                quality.still_limit,
            )
        } else {
            0
        };
        let settings = ShadowSettings { kept, ..settings };
        let [x, y, z, _] = self.lighting.sun_direction;
        let position = scene.cell_position(slot, parity);
        let absolute = position.absolute();
        let fitted = fitter_position.absolute();
        let mut cascades = fit_cascades(world, fitted, &lens, aspect, [x, y, z], &settings);
        if fitter != slot {
            cascades.seen_from(fitted, absolute, shadow.map_size);
        }
        let materials = &self.materials;
        let sway_speed = |material: u32| materials.sway_speed(material.wrapping_sub(1));
        self.moving_casters.update(
            scene,
            input.batches,
            input.structure_changed,
            parity,
            shadow.layers,
            |material| {
                (sways(materials, material) && !casts_still(materials, material))
                    .then(|| materials.sway(material - 1))
            },
        );
        let moving = &self.moving_casters;
        // A still view settles once two frames of one parity hold the same list, and those come two
        // frames apart. So a far cascade draws in every second frame there at the least, whatever its
        // interval, and one with a shorter interval keeps it. WebGL2 keeps a view's index list only
        // from one frame to the next, so each cascade draws in every frame there. A frame that
        // changed draws the schedule's own cascades, and so does a view of casters that sway, whose
        // picture never settles.
        let casters = CasterFrame {
            scene,
            batches: input.batches,
            parity,
            layers: shadow.layers,
            camera: absolute,
            seconds: self.clock[1],
        };
        let rests = settled(input, self.still_enabled()) && !moving.sway(&casters);
        let interval = if rests {
            let longest = if self.still_shadows.able() { 2 } else { 1 };
            quality.far_interval.min(longest)
        } else {
            quality.far_interval
        };
        // The map of the highest casters follows the cascades in frames with soft edges alone
        // ([`crate::sun_reach`]), so every cascade draws in the first of them.
        let soft = settings.is_soft();
        if !std::mem::replace(&mut self.soft_shadows, soft) && soft {
            self.shadow_schedule.reset();
        }
        let drawn = self.shadow_schedule.plan(
            &mut cascades,
            absolute,
            shadow.map_size,
            interval,
            |bounds, texel, enough| {
                // A caster that changed its shape moved by any distance.
                if touches_any(&casters, self.reshaped.found(), bounds, texel) {
                    return f32::INFINITY;
                }
                if !quality.follow_movers {
                    return 0.0;
                }
                // A structure change may have made a caster appear or disappear without its
                // slot's own move showing it: a new or destroyed object, a mesh or cast flag.
                if input.structure_changed {
                    return f32::INFINITY;
                }
                moving.largest_move(&casters, bounds, texel, enough, sway_speed)
            },
        );
        let still = if keeps_still {
            let mut changes = std::mem::take(self.still_shadows.changes());
            let by_values = |batch: &InstanceBatch| self.casts_by_row_values(batch);
            moving.still_edges(&casters, input.frame, input.structure_changed, &mut changes);
            moving.still_changes(
                &casters,
                input.frame,
                input.snapshot,
                by_values,
                &mut changes,
            );
            // The frame's own changes start a new list, so these come after them.
            moving.still_reshaped(&casters, self.reshaped.found(), &mut changes);
            *self.still_shadows.changes() = changes;
            let picks = Picks {
                quality: self.level_quality,
                canvas,
                scale: self.level_scale,
                card_pixels: self.card_pixels(&self.views[ViewId::CAMERA.index()]),
                lens: view_lens,
            };
            let still = self.still_shadows.plan(
                &mut cascades,
                absolute,
                shadow.map_size,
                drawn,
                kept,
                picks,
                input.structure_changed,
                rests,
            );
            self.shadow_schedule.take_boxes(&cascades, drawn);
            still
        } else {
            StillMaps::default()
        };
        Some(ShadowFrame {
            cascades,
            settings,
            camera: position,
            layers: shadow.layers,
            drawn,
            keeps_still,
            still,
            depth: self.cascade_depth,
            clock: self.clock,
            shading,
            hero: self.sun_hero(scene, parity, &shadow),
        })
    }

    /// The pipeline that draws the depth of a shadow caster whose mesh and material draw with
    /// `pipeline`, and the bind group of the map that it reads, or 0 for none: only its back faces,
    /// as three.js draws them with its filtered shadow maps, moved toward the light by part of a
    /// texel, or both faces of a double-sided material, where they stay. The material's depth bias
    /// moves what the camera sees, so the caster draws without it. A masked material of the
    /// engine's mesh templates cuts the holes of its mask, alpha to coverage or alpha hash into its
    /// shadow, with the alpha of its vertex colors and its base color map where it has them. A
    /// custom material's alpha comes from its own WGSL: it casts its mesh's whole shape, unless
    /// its WGSL names the coverage that its shadow caster tests or sets the surface's alpha, which
    /// the caster runs in a fragment stage. A custom material with a vertex offset, a coverage
    /// function or a surface alpha casts with its own template's caster builds
    /// ([`permutation::CASTER`]), which move each vertex by the offset, cut the shape that the
    /// coverage or the alpha leaves, read the rows' values where the pair reads them, and bind the
    /// material's textures. A displaced standard material casts the same way, moving each vertex by
    /// its displacement map, with its whole shape. A wireframe material casts its lines. A material
    /// that casts both its faces draws them moved away from the light ([`BOTH_FACES_BIAS`]).
    pub fn caster_of(&self, pipeline: DrawKey, material: u32) -> (DrawKey, u32) {
        let both = self.materials.features(material - 1) & feature::CASTS_BOTH_FACES != 0;
        // A pipeline that draws lines takes no depth bias.
        let bias = if both && !self.materials.wireframe(material - 1) {
            BOTH_FACES_BIAS
        } else {
            DepthBias::NONE
        };
        let (faces, mut permutation) = if both || pipeline.state & state_flags::CULL_NONE != 0 {
            (state_flags::CULL_NONE, 0)
        } else {
            (
                state_flags::CULL_FRONT | (pipeline.state & state_flags::MIRRORED),
                permutation::CASTER_OFFSET,
            )
        };
        // A wireframe material's shadows draw its lines, as three.js's do. A debug view's lines
        // cast the mesh's triangles.
        let lines = if self.materials.wireframe(material - 1) {
            state_flags::LINE_LIST
        } else {
            0
        };
        // A custom material cuts its shadow's holes where its WGSL names the coverage or sets the
        // surface's alpha, and moves its shadow's vertices where its vertex offset moves them.
        let custom = pipeline.template >= template::CUSTOM_FIRST;
        let cuts = custom && self.cuts_its_shadow(material);
        if custom && (self.casts_its_own_way(material) || cuts) {
            // The mask's bits come from the shading's, so the caster asks only for the builds that
            // the material's WGSL has.
            let mask = if cuts {
                mask_bits(pipeline.permutation)
            } else {
                0
            };
            let key = DrawKey {
                template: pipeline.template,
                permutation: permutation
                    | permutation::CASTER
                    | (pipeline.permutation & (permutation::ROW_VALUES | permutation::CARDS))
                    | mask,
                vertex_format: pipeline.vertex_format,
                state: faces | lines,
                bias,
            };
            return (key, self.texture_group(material, pipeline));
        }
        // A displaced material casts with its own template's caster builds, which move each vertex
        // as its view does. A light-map debug view keeps the displacement bit of a material with
        // parallax but moves no vertex, so its pair casts its mesh's shape.
        if pipeline.permutation & permutation::DISPLACEMENT != 0
            && template::is_standard_maps(pipeline.template)
        {
            let moved = permutation::DISPLACEMENT | permutation::PARALLAX | permutation::SKIN;
            let key = DrawKey {
                template: pipeline.template,
                permutation: permutation | permutation::CASTER | (pipeline.permutation & moved),
                vertex_format: pipeline.vertex_format,
                state: faces | lines,
                bias,
            };
            return (key, self.texture_group(material, pipeline));
        }
        let mut template = template::SHADOW_DEPTH;
        let mut group = 0;
        // A caster of leaf cards thins its cards as the camera's view does.
        permutation |= pipeline.permutation & permutation::CARDS;
        let masked = pipeline.permutation & permutation::ALPHA_MASK != 0;
        if masked && cuts_shadows(pipeline.template) {
            permutation |= permutation::ALPHA_MASK
                | (pipeline.permutation & (permutation::VERTEX_COLOR | permutation::ALPHA_HASH));
            template = template::SHADOW_CUTOUT;
            let map = self.materials.map(material - 1, MapSlot::BaseColor);
            let mapped = pipeline.vertex_format & vertex::UV0 != 0 && self.textures.is_live(map);
            if let Some(id) = self.textures.group_id(map).filter(|_| mapped) {
                template = template::SHADOW_CUTOUT_MAP;
                group = id;
            }
        }
        let key = DrawKey {
            template,
            permutation,
            vertex_format: pipeline.vertex_format,
            state: faces | lines,
            bias,
        };
        (key, group)
    }

    /// True when the caster that draws with `caster` and `material`, as [`Self::caster_of`] gives
    /// them, may change its shadow while its object stands still: its WGSL moves its vertices or
    /// cuts it, and the material does not hold its casters still.
    pub(crate) fn caster_moves(&self, caster: DrawKey, material: u32) -> bool {
        let cuts = permutation::ALPHA_MASK | permutation::ALPHA_HASH;
        caster.template >= template::CUSTOM_FIRST
            && !self.casts_still(material)
            && (self.sways(material)
                || caster.permutation & cuts != 0
                || self.materials.draws_whole_shader(material))
    }

    /// The kept maps of still casters.
    pub(crate) fn still_shadows_mut(&mut self) -> &mut StillShadows {
        &mut self.still_shadows
    }

    /// Adds to `shapes` what gives a caster its shape: the textures and the material's values that
    /// move its vertices or cut its holes. A kept shadow must draw again after one of them changes.
    /// `caster` and `material` are the caster's, as [`Self::caster_of`] gives it, and `group` is the
    /// bind group of its textures, or 0. `still` is true for a caster that the still map holds.
    ///
    /// A displaced caster keeps its whole shape, so only its displacement map counts and not the
    /// other maps of its group. A mask of the engine's templates reads the opacity, the cutoff and
    /// the base color map, the only map that its caster binds. The hash that an alpha hash tests
    /// takes the cutoff's place. A custom material's coverage may read any of its textures, its
    /// uniforms and the values of its surface, so all of them count.
    ///
    /// A custom material that sways follows its own rules already: its tiles draw in every frame and
    /// its far cascades by its speed. So neither a pass nor a value counts for it. One that declares
    /// its casters still keeps its shadow beside a pass, which may write in every frame, but a value
    /// that the sketch changes counts, as the declaration speaks of the view alone. An image comes
    /// once, so it counts for both.
    pub(crate) fn note_shape(
        &self,
        shapes: &mut CasterShapes,
        caster: DrawKey,
        group: u32,
        material: u32,
        still: bool,
    ) {
        let custom = caster.template >= template::CUSTOM_FIRST;
        let masked = caster.permutation & permutation::ALPHA_MASK != 0;
        if !(custom || masked || caster.displaces()) {
            return;
        }
        let id = material.wrapping_sub(1);
        let mut shape = Shape {
            material: id,
            views: 0,
            values: 0,
            still,
            textures: [Handle::NONE; MAP_SLOTS],
        };
        if caster.displaces() {
            let map = self.materials.displacement_map(id);
            shape.textures[MapSlot::Normal as usize] = map;
            shape.views = self.textures.pass_view(map);
            shape.values = change::HEIGHT;
        } else if !custom {
            shape.values = change::OPACITY;
            if caster.permutation & permutation::ALPHA_HASH == 0 {
                shape.values |= change::CUTOFF;
            }
            if group != 0 {
                let map = self.materials.map(id, MapSlot::BaseColor);
                shape.textures[MapSlot::BaseColor as usize] = map;
                shape.views = self.textures.pass_view(map);
                shape.values |= change::UV;
            }
        } else {
            let (sways, still) = (self.sways(material), self.casts_still(material));
            if group != 0 {
                shape.textures = self.materials.maps(id);
                if !sways && !still {
                    shape.views = self.textures.group_pass_views(group);
                }
            }
            if !sways || still {
                shape.values = if self.cuts_its_shadow(material) {
                    change::CUTS
                } else {
                    change::OWN
                };
            }
        }
        shapes.add(shape);
    }

    /// True when the casters of `batch` may take their shape from their rows' colors or own values,
    /// at any level: a custom material's caster builds read them. One that sways draws its tiles in
    /// every frame, whatever its rows hold.
    pub(crate) fn casts_by_row_values(&self, batch: &InstanceBatch) -> bool {
        let reads = |material: u32| {
            (self.casts_its_own_way(material) || self.cuts_its_shadow(material))
                && (!self.sways(material) || self.casts_still(material))
        };
        batch.has_row_values()
            && (reads(batch.material())
                || self
                    .levels
                    .of(batch.mesh())
                    .is_some_and(|set| set.materials().any(reads)))
    }

    /// True when casters with the mesh and the material of these engine ids move their vertices by a
    /// vertex offset that their shadows follow in every frame, at the mesh itself or at one of its
    /// levels. A shadow map picks a level by its own texels, so any of them may draw there.
    pub(crate) fn casters_sway(&self, mesh: u32, material: u32) -> bool {
        let sways = |material: u32| self.sways(material) && !self.casts_still(material);
        let named = |set: &LevelSet| set.materials().any(sways);
        sways(material) || self.levels.of(mesh).is_some_and(named)
    }

    /// The updates of the vertices of the mesh with engine id `mesh` and of its levels, which a
    /// shadow map may draw instead: 0 for no mesh, and for vertices that never changed.
    pub(crate) fn vertex_updates(&self, mesh: u32) -> u32 {
        let updates = |mesh: u32| {
            let mesh = mesh.checked_sub(1).and_then(|id| self.meshes.mesh(id));
            mesh.map_or(0, |mesh| mesh.updates)
        };
        let levels = self.levels.of(mesh).into_iter();
        let levels = levels.flat_map(|set| (1..set.len()).map(|level| set.mesh(level)));
        levels.fold(updates(mesh), |sum, level| sum.wrapping_add(updates(level)))
    }

    /// True when casters with the mesh and the material of these engine ids may change their
    /// shadows while their objects stand still, as [`Self::caster_moves`] says.
    pub(crate) fn pair_casts_anew(&self, mesh: u32, material: u32) -> bool {
        let pipeline = self.pipeline_of(mesh, material);
        pipeline.is_some_and(|pipeline| {
            self.caster_moves(self.caster_of(pipeline, material).0, material)
        })
    }

    /// True when the casters of a level of the mesh with engine id `mesh` may change their shadows
    /// while their objects stand still, by a material that the level names for itself. A shadow map
    /// picks a level by its own texels, so any level may draw there.
    pub(crate) fn levels_cast_anew(&self, mesh: u32) -> bool {
        self.levels.of(mesh).is_some_and(|set| {
            let anew = |level| self.pair_casts_anew(set.mesh(level), set.material(level));
            (1..set.len()).any(anew)
        })
    }

    /// The pipeline that draws the motion of a pair whose mesh and material draw with `pipeline`,
    /// and the bind group of the map that it reads, or 0 for none, as [`motion::motion_key`]
    /// picks it: `None` for a pair that draws no motion. A masked material of the engine's mesh
    /// templates tests its alpha as its caster does, with its base color map where the mesh has
    /// texture coordinates and the map has an image. A custom material with a vertex offset draws
    /// with its own template's motion builds, which bind the material's textures, and tests its
    /// surface's alpha or the coverage that its WGSL names where it has them.
    pub fn motion_of(&self, pipeline: DrawKey, material: u32) -> Option<(DrawKey, u32)> {
        let mapped_mesh = pipeline.vertex_format & vertex::UV0 != 0;
        let custom = pipeline.template >= template::CUSTOM_FIRST;
        // Only a custom material that sways has motion builds of its own, which run its surface's
        // alpha or the coverage that its WGSL names. Another custom material draws its motion
        // through the motion template, which tests no surface that the engine cannot call.
        let cuts = custom && self.sways(material) && self.cuts_its_shadow(material);
        let masked = pipeline.permutation & permutation::ALPHA_MASK != 0
            && (cuts || (cuts_shadows(pipeline.template) && mapped_mesh));
        let key = motion::motion_key(pipeline, masked, self.sways(material))?;
        if key.template != template::MOTION {
            return Some((key, self.texture_group(material, pipeline)));
        }
        let map = self.materials.map(material - 1, MapSlot::BaseColor);
        let group = if key.permutation & permutation::ALPHA_MASK != 0 && self.textures.is_live(map)
        {
            self.textures.group_id(map).unwrap_or(0)
        } else {
            0
        };
        Some((key, group))
    }

    /// True while a pass of the frame reads the motion target: temporal anti-aliasing, motion blur,
    /// or in development builds the motion debug view.
    pub fn motion_wanted(&self) -> bool {
        self.motion_shown() || self.taa().is_some() || self.motion_blur().is_some()
    }

    /// True while the motion debug view shows.
    pub(crate) fn motion_shown(&self) -> bool {
        self.debug_view == DebugView::Motion
    }

    /// True when the material, by engine id, moves its vertices by a vertex offset of its own WGSL,
    /// which its shadows follow: its casters draw again whenever their shadow maps draw, as moving
    /// casters do.
    pub fn sways(&self, material: u32) -> bool {
        sways(&self.materials, material)
    }

    /// How the depth of the material, by engine id, can draw before the pass that shades it, as its
    /// WGSL says: nothing for a material of the engine's own.
    pub fn custom_depth(&self, material: u32) -> CustomDepth {
        custom_depth(&self.materials, material)
    }

    /// True when the material, by engine id, casts with its own caster builds: a custom material
    /// with a vertex offset or a coverage function.
    pub fn casts_its_own_way(&self, material: u32) -> bool {
        casts_its_own_way(&self.materials, material)
    }

    /// True when the material, by engine id, holds its casters still while the light does: its
    /// vertex offset follows the view that draws it, so a caster that only shadow passes draw casts
    /// the shadow that its layer holds, and a far cascade stays cached.
    pub fn casts_still(&self, material: u32) -> bool {
        casts_still(&self.materials, material)
    }

    /// True when the material, by engine id, names the opacity that its caster and motion builds
    /// test, so they cut the shape of its shadow and its motion at the material's cutoff.
    pub fn cuts_its_shadow(&self, material: u32) -> bool {
        cuts_its_shadow(&self.materials, material)
    }

    /// The pipeline that draws an object with `pipeline` where `receives` says whether it receives
    /// shadows while a light casts them: the same one, reading the shadow maps where its shading
    /// reflects the lights, or showing the shadows in the shadows debug views. Custom materials light
    /// their surfaces as the standard material does, so they receive shadows too. While the sky's
    /// clouds cast shadows, they fall on everything that the sun lights, so an object that receives
    /// no shadows takes the clouds' alone.
    pub fn receiving(&self, pipeline: DrawKey, receives: bool) -> DrawKey {
        let drawn = self.object_shading.drawn();
        let receives = receives && drawn.shadows;
        if pipeline.template == template::DEBUG_VIEW {
            debug_view::receiving(pipeline, self.debug_view, receives)
        } else {
            pipeline.shadowed(receives, drawn.clouds)
        }
    }

    /// Sets the layers whose objects decals mark. An object that is also on a layer outside `mask`
    /// shows no decals: it draws again after them, over its own pixels. The default is every layer.
    pub fn set_decal_layers(&mut self, mask: u32) {
        self.decal_layers = mask;
    }

    /// The layers on which objects draw again after the decals, so they show none: every layer
    /// that decals do not mark.
    pub fn decal_skipped_layers(&self) -> u32 {
        !self.decal_layers
    }

    /// The linear color behind every object. Exposure and tone mapping change it as they change
    /// the objects: the clear color takes the exposure of each frame.
    pub fn set_background(&mut self, color: [f32; 3]) {
        self.lighting.background = Some(color);
    }

    /// The fog that every view's objects take, apart from materials that opt out, or none. The
    /// background takes none.
    pub fn set_fog(&mut self, fog: Option<Fog>) {
        self.lighting.fog = fog;
        self.update_haze();
    }

    /// The color that a view's target clears to: for a probe's capture view, the background as
    /// the view stores it; for any other view but the camera's, its own color where it has one;
    /// else the camera's.
    pub(crate) fn clear_color_of(&self, view: ViewId) -> [f32; 4] {
        let drawn = self.views.get(view.index());
        let capture = drawn.is_some_and(|v| v.captured_face().is_some());
        match drawn.and_then(|v| v.target().clear) {
            Some([r, g, b, a]) if view != ViewId::CAMERA && !capture => {
                let [r, g, b, _] = self.canvas.scene_color.clear_color(
                    Some([r, g, b]),
                    false,
                    self.drawn_output(),
                    false,
                );
                [r * a, g * a, b * a, a]
            }
            _ => self.clear_color_as(capture),
        }
    }

    /// The color that clears the color targets, as the scene's render passes hold it, black in a
    /// debug view, and as a probe's capture view stores it where `capture` is true.
    fn clear_color_as(&self, capture: bool) -> [f32; 4] {
        self.canvas.scene_color.clear_color(
            self.drawn_background(),
            self.canvas.transparent,
            self.drawn_output(),
            capture,
        )
    }

    /// The linear background color that the scene's render passes clear to: black in a debug
    /// view, and none without a background color.
    fn drawn_background(&self) -> Option<[f32; 3]> {
        if self.debug_view.is_debug() {
            Some([0.0; 3])
        } else {
            self.lighting.background
        }
    }

    /// What a mesh and material pair, by engine ids, asks of the pipeline that draws it, or `None`
    /// when the pair draws nowhere: no mesh, no material, an id that names nothing, or a mesh
    /// without the vertex attributes that the material's shading reads. A material whose map is
    /// gone, or whose mesh has no texture coordinates for it, draws with its color alone. A
    /// standard material with a live map draws with the maps template, whose normal map takes its
    /// frame from the mesh's tangents where the mesh has them. A
    /// material with vertex colors reads them only from a mesh that has them, a masked material
    /// draws with the shader variant that discards fragments, with alpha to coverage where the
    /// material asks for it, and a double-sided material culls no faces. The material's depth options and depth bias set the pipeline's depth state, and a
    /// blended material's blending sets its blend state, which draws it in the transparent pass.
    /// A material that lets light through draws with the shader variant that samples the copy of
    /// the opaque objects behind it, in the transparent pass too, where its shading has one. A
    /// material that lets light through a thin surface draws with the builds that light its back,
    /// unless it lets light through by transmission or has layers, which win. A layered material
    /// draws with the builds that light its clear coat and sheen.
    /// A debug view replaces the key with its own (see [`DebugView::draw_key`]).
    pub fn pipeline_of(&self, mesh: u32, material: u32) -> Option<DrawKey> {
        self.rows_pipeline_of(mesh, material, false)
    }

    /// What the pair of an instance batch asks of the pipeline that draws its rows: as
    /// [`Self::pipeline_of`] for its mesh and material, with the builds that read each row's color
    /// and values ([`permutation::ROW_VALUES`]) where its rows have them and the shading has such
    /// builds. Those builds test a mask as the shading does, by its cutoff, by coverage or by the
    /// alpha hash, and a pair that lets light through draws its rows without their values.
    pub fn batch_pipeline_of(&self, batch: &InstanceBatch) -> Option<DrawKey> {
        self.rows_pipeline_of(batch.mesh(), batch.material(), batch.has_row_values())
    }

    /// The material that an instance batch draws with in the main pass, and what its mesh and that
    /// material ask of the pipeline that draws its rows, as [`Self::batch_pipeline_of`] does.
    pub fn drawn_batch_pipeline_of(&self, batch: &InstanceBatch) -> (u32, Option<DrawKey>) {
        let material = self.drawn_material(batch.material());
        let pipeline = self.rows_pipeline_of(batch.mesh(), material, batch.has_row_values());
        (material, pipeline)
    }

    /// As [`Self::pipeline_of`], with the builds that read row values when `row_values` is set.
    pub(crate) fn rows_pipeline_of(
        &self,
        mesh: u32,
        material: u32,
        row_values: bool,
    ) -> Option<DrawKey> {
        let (key, decal, light_map) = self.shading_key(mesh, material, row_values)?;
        if decal {
            // A debug view draws no decals.
            return (!self.debug_view.is_debug()).then_some(key);
        }
        Some(self.debug_view.draw_key(key, light_map))
    }

    /// What the pair of `mesh` and `material` takes light from in the camera's view, whatever
    /// debug view draws, for the scene's lighting report and check: [`pair_light::DRAWN`] when a
    /// pipeline draws the pair, and [`pair_light::GRID`] when its build samples the light probe
    /// grid, with or without a rectangle or tube light in the scene. The lit, standard-maps and
    /// subsurface builds read it, whatever else the surface draws.
    pub fn pair_light(&self, mesh: u32, material: u32) -> u32 {
        let Some((key, decal, _)) = self.shading_key(mesh, material, false) else {
            return 0;
        };
        if decal {
            return pair_light::DRAWN;
        }
        let reads = matches!(
            key.template,
            template::INSTANCED_LIT
                | template::INSTANCED_STANDARD_MAPS
                | template::INSTANCED_LIT_LOOKUP
                | template::INSTANCED_STANDARD_MAPS_LOOKUP
                | template::SUBSURFACE
                | template::SUBSURFACE_MAPS
        );
        pair_light::DRAWN | if reads { pair_light::GRID } else { 0 }
    }

    /// What the pair of `mesh` and `material` asks of its pipeline before a debug view changes it,
    /// true for a decal's pair, and the light map that a light-map debug view draws, or `None`
    /// when the pair draws nowhere.
    fn shading_key(
        &self,
        mesh: u32,
        material: u32,
        row_values: bool,
    ) -> Option<(DrawKey, bool, LightMapUse)> {
        if mesh == NO_MESH || material == NO_MATERIAL {
            return None;
        }
        let format = self.meshes.mesh(mesh - 1)?.format;
        self.shading_key_of(format, material - 1, row_values)
    }

    /// As [`Self::shading_key`], for a mesh of the vertex format `format` and the material `id`.
    fn shading_key_of(
        &self,
        format: u32,
        id: u32,
        row_values: bool,
    ) -> Option<(DrawKey, bool, LightMapUse)> {
        let mut shading = self.materials.shading(id).ok()?;
        if self.materials.features(id) & feature::DECAL != 0 {
            return self
                .decal_key(id, shading, format, row_values)
                .map(|key| (key, true, LightMapUse::None));
        }
        let uv0 = format & vertex::UV0 != 0;
        let live = |slot: MapSlot| self.textures.is_live(self.materials.map(id, slot));
        // The anisotropy's frame comes from the mesh's tangents or its texture coordinates, so a
        // material with a stretch draws through the maps template even with no map of its own.
        let anisotropic = self
            .materials
            .rows(id..id + 1)
            .get(param::ANISOTROPY)
            .is_some_and(|&value| value > 0.0);
        if shading == Shading::UnlitMap && !(uv0 && live(MapSlot::BaseColor)) {
            shading = Shading::Unlit;
        }
        if shading == Shading::Sprite && live(MapSlot::BaseColor) {
            shading = Shading::SpriteMap;
        }
        if shading == Shading::Particle && live(MapSlot::BaseColor) {
            shading = Shading::ParticleMap;
        }
        if shading == Shading::ParticleLit && live(MapSlot::BaseColor) {
            shading = Shading::ParticleLitMap;
        }
        if shading == Shading::Lit && uv0 && (self.has_live_map(id) || anisotropic) {
            shading = Shading::StandardMaps;
        }
        let needs = shading.attributes();
        let features = self.materials.features(id);
        let has = |bit: u32| features & bit != 0;
        let base_color = shading.reads_base_color();
        let vertex_colors = has(feature::VERTEX_COLORS) && format & vertex::COLOR != 0;
        let masked = base_color && feature::masks(features);
        let transmits = has(feature::TRANSMISSION) && shading.transmits();
        let layers = has(feature::LAYERS) && shading.layers();
        let translucent =
            has(feature::TRANSLUCENCY) && shading.translucent() && !transmits && !layers;
        let rows = row_values && shading.reads_row_values() && !transmits;
        let own_way = masked && tests_alpha_its_way(shading);
        let hashed = own_way && has(feature::ALPHA_HASH);
        let covers = own_way && has(feature::ALPHA_TO_COVERAGE) && !hashed;
        let tangents = shading == Shading::StandardMaps
            && format & vertex::TANGENT != 0
            && (anisotropic
                || (live(MapSlot::Normal) && self.materials.normal_slot_holds_normals(id)));
        let displaced = shading == Shading::StandardMaps && self.displaces(id);
        let wireframe = has(feature::WIREFRAME);
        let bumped = shading == Shading::StandardMaps && !wireframe && self.materials.bumps(id);
        let parallax = displaced && self.draws_parallax(id);
        let bit = |on: bool, bit: u32| if on { bit } else { 0 };
        let key = ((format & needs) == needs)
            .then_some(DrawKey {
                template: shading.template(),
                permutation: bit(cards_of(shading, format), permutation::CARDS)
                    | bit(base_color && vertex_colors, permutation::VERTEX_COLOR)
                    | bit(masked, permutation::ALPHA_MASK)
                    | bit(hashed, permutation::ALPHA_HASH)
                    | bit(tangents, permutation::VERTEX_TANGENT)
                    | bit(transmits, permutation::TRANSMISSION)
                    | bit(rows, permutation::ROW_VALUES)
                    | bit(translucent, permutation::TRANSLUCENCY)
                    | bit(layers, permutation::COAT_SHEEN)
                    | bit(bumped, permutation::BUMP)
                    | bit(displaced, permutation::DISPLACEMENT)
                    | bit(parallax, permutation::PARALLAX),
                vertex_format: format,
                state: bit(has(feature::DOUBLE_SIDED), state_flags::CULL_NONE)
                    | bit(wireframe, state_flags::LINE_LIST)
                    | bit(has(feature::NO_DEPTH_WRITE), state_flags::NO_DEPTH_WRITE)
                    | bit(has(feature::NO_DEPTH_TEST), state_flags::NO_DEPTH_TEST)
                    | bit(has(feature::NO_COLOR_WRITE), state_flags::NO_COLOR_WRITE)
                    | bit(covers, state_flags::ALPHA_TO_COVERAGE)
                    | blend_state(features),
                bias: self.materials.depth_bias(id),
            })
            .map(without_unbuilt_cards);
        let light_map = if self.debug_view.shows_light_maps() {
            self.light_map_use(id, shading, format, layers)
        } else {
            LightMapUse::None
        };
        key.map(|key| (key, false, light_map))
    }

    /// How material `id` draws its light map on a mesh of vertex format `format` with `shading`,
    /// which the light-map debug views show. Only the standard material's maps template draws one,
    /// from the light slot's live texture, unless the slot holds a layer's map (`layers`). A light
    /// map on the second texture coordinates falls back to the first on a mesh without a second
    /// set.
    fn light_map_use(&self, id: u32, shading: Shading, format: u32, layers: bool) -> LightMapUse {
        if shading != Shading::StandardMaps
            || layers
            || !self
                .textures
                .is_live(self.materials.map(id, MapSlot::Light))
        {
            return LightMapUse::None;
        }
        if self.materials.reads_second_uv(id, MapSlot::Light) && format & vertex::UV1 == 0 {
            LightMapUse::FellBack
        } else {
            LightMapUse::Mapped
        }
    }

    /// What a decal's pair asks of its pipeline: the decal template of its shading, with maps where
    /// the material has a live one, whatever texture coordinates the mesh has, since the box gives
    /// them. Each decal draws the back faces of its box with no depth test, so it draws with the
    /// camera inside the box too. A replace decal draws its own lit surface with the normal blend;
    /// a multiply decal tints the lit surface below it with the multiply blend and the unlit tint
    /// build; a gloss decal adds only its specular reflection with the additive blend and the gloss
    /// build; a stain draws both, its gloss pass from the same bucket (decision record D-543).
    fn decal_key(
        &self,
        id: u32,
        shading: Shading,
        format: u32,
        row_values: bool,
    ) -> Option<DrawKey> {
        let shading = if shading == Shading::Lit && self.has_live_map(id) {
            Shading::StandardMaps
        } else {
            shading
        };
        let (bits, blend) = match self.materials.decal_mode(id) {
            decal_mode::MULTIPLY => (permutation::DECAL_TINT, state_flags::BLEND_MULTIPLY),
            decal_mode::GLOSS => (permutation::DECAL_GLOSS, state_flags::BLEND_ADDITIVE),
            decal_mode::STAIN => (permutation::DECAL_TINT, state_flags::BLEND_MULTIPLY),
            _ => (0, state_flags::BLEND_NORMAL),
        };
        Some(DrawKey {
            template: shading.decal_template()?,
            permutation: bits
                | if row_values {
                    permutation::ROW_VALUES
                } else {
                    0
                },
            vertex_format: format,
            state: state_flags::CULL_FRONT
                | state_flags::NO_DEPTH_TEST
                | state_flags::NO_DEPTH_WRITE
                | blend,
            bias: DepthBias::NONE,
        })
    }

    /// A view's values for a frame on a canvas of `canvas` device pixels that the scene draws at
    /// render scale `scale`, or `None` when the view has no camera to draw from. The projection
    /// takes the shape of the view's target, and the target size is the size the view draws at,
    /// which fragment positions count in: the render size for the camera's view. A view with a
    /// target of its own counts a texel as a pixel. Shaders work in positions relative to the
    /// camera, so the constants put a perspective camera at the origin, and an orthographic camera
    /// at infinity behind its view.
    pub fn view_frame(
        &self,
        view: ViewId,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
        scale: RenderScale,
    ) -> Option<ViewFrame> {
        let view_id = view;
        let view = self.views.get(view.index())?;
        let own_target = view_id != ViewId::CAMERA;
        let (width, height) = view.draw_size(canvas, scale);
        let (pixels, pixel_ratio) = match (view.canvas_rect(), view.target().size) {
            (Some(_), _) => (view.draw_size(canvas, scale), 1.0),
            (None, Some(size)) if own_target => (size, 1.0),
            _ => (canvas, self.pixel_ratio),
        };
        let aspect = pixels.0 as f32 / pixels.1.max(1) as f32;
        let camera = match (view.mirrored(), view.captured_face()) {
            (Some(mirror), _) => {
                let (camera, lens) = self.views[ViewId::CAMERA.index()].camera()?;
                mirror.transform(scene, parity, camera, &lens, aspect)?
            }
            (None, Some(face)) => {
                let probe = self.probes.capturing()?;
                let (_, lens) = self.views[ViewId::CAMERA.index()].camera()?;
                let far = match lens {
                    Lens::Perspective(lens) => lens.far,
                    Lens::Orthographic(lens) => lens.far,
                };
                crate::probes::face_transform(probe.capture, usize::from(face), far)
            }
            (None, None) => view.transform(scene, parity, aspect)?,
        };
        let [x, y, z] = camera.cell.absolute().map(|v| v as f32);
        let view_proj = if view_id == ViewId::CAMERA && self.taa().is_some() {
            taa::jittered(&camera.view_proj, self.taa_jitter, (width, height))
        } else {
            camera.view_proj
        };
        let (width, height) = (width as f32, height as f32);
        let output = self.drawn_output();
        // The scene shaders dither their writes into the packed small float format, whose steps
        // are coarser than the scene's light; the conversion's rounding decides where the dither
        // sits. Other formats and the 8-bit path need neither flag.
        let mut output_uniform = output.uniform();
        if self.canvas.scene_color.format() == null3d_gpu::drawlist::format::RG11B10_UFLOAT {
            output_uniform.flags |= OutputUniform::SMALL_SCENE_COLOR;
            if self.canvas.scene_color.rounds_toward_zero() {
                output_uniform.flags |= OutputUniform::SCENE_COLOR_TRUNCATES;
            }
        }
        // A probe's capture view on the 8-bit path stores light, which the probe's filter decodes,
        // so the surfaces that reflect the probe take the tone curve once.
        if view.captured_face().is_some() && self.canvas.scene_color.encodes_captures() {
            output_uniform.tone_mapping = OutputUniform::CAPTURE_RADIANCE;
        }
        // The lookup form of light under the surface draws in the camera's main pass where the
        // blur is off: no taps, no debug view, and a live material with a scatter radius.
        let subsurface_lookup = view_id == ViewId::CAMERA
            && self.subsurface_taps() == 0
            && !self.debug_view.is_debug()
            && self.materials.any_scatters();
        let uniform = FrameUniform {
            view_proj,
            // The spare of the frame before's drawn corner carries the lookup form's flag.
            reflection_corner: [0.0, 0.0, 0.0, if subsurface_lookup { 1.0 } else { 0.0 }],
            view: camera.view,
            projection: camera.projection,
            camera_position: camera.eye,
            // The camera that a material's surface reads, which is this view's own camera. A
            // light's view carries the scene camera in these fields instead.
            camera_view_proj: view_proj,
            camera_target: {
                let (wide, high) = view.draw_size(canvas, self.level_scale);
                let share = |pixels: u32| 1.0 / pixels.max(1) as f32;
                [width, height, share(wide), share(high)]
            },
            camera_eye: camera.eye,
            sun_direction: self.lighting.sun_direction,
            sun_color: self.lighting.sun_color,
            fill_direction: self.lighting.fill_direction,
            fill_color: self.lighting.fill_color,
            ambient: self.lighting.ambient,
            hemisphere: self.lighting.hemisphere,
            output: output_uniform,
            fog: {
                let mut fog = fog::uniform_of(self.drawn_fog().as_ref(), y, output.exposure);
                if let Some(mirror) = view.mirrored() {
                    fog.mirror = mirror.image_of(camera.cell.absolute());
                }
                // The volumetric fog's sun light replaces the glow in the camera's view.
                if view_id == ViewId::CAMERA && self.fog_volume().is_some() {
                    fog.sun_glow = 0.0;
                }
                fog
            },
            aerial: self.aerial(y, output.exposure),
            // The lit channel's shader reads the view's channel from the clock's spare, so a frame
            // draws one value in place of every lit color while that view shows.
            clock: [
                self.clock[0],
                self.clock[1],
                self.clock[2],
                self.debug_view.lit_channel(),
            ],
            camera_world: [x, y, z, 0.0],
            target_size: [width, height, 1.0 / width, 1.0 / height],
            camera_range: [
                camera.depth.near,
                camera.depth.far,
                2.0 * pixel_ratio / pixels.0.max(1) as f32,
                2.0 * pixel_ratio / pixels.1.max(1) as f32,
            ],
            occlusion: {
                let mut values = if view_id == ViewId::CAMERA
                    && (self.ao().is_some() || self.contact_reach().is_some())
                {
                    ao::frame_values(self.ao(), canvas, scale, self.screen_scale())
                } else {
                    [0.0; 4]
                };
                // The target's height in pixels, which custom materials turn their pixel rows by on
                // WebGL2: the canvas's height for a target that keeps it, and another view's target
                // the size its pass draws at.
                values[1] = view.drawn_size(canvas, scale).1.max(1) as f32;
                values
            },
            jitter: if own_target || !self.still.accumulating() {
                [0.0; 4]
            } else {
                let [x, y] = crate::still::jitter(self.still.jitter_sample(), (pixels.0, pixels.1));
                [x, y, 0.0, 0.0]
            },
            vignette: if view_id == ViewId::CAMERA {
                self.scene_vignette()
            } else {
                [0.0; 4]
            },
            ..FrameUniform::default()
        };
        Some(ViewFrame::new(
            uniform,
            camera.cell,
            camera.depth,
            view.layers(),
        ))
    }
}

/// Finds the bind group of the textures of `maps`, and the views whose targets they show, and
/// writes each texture's layer into its float of `values`, -1 while its image is not on the GPU.
/// A slot without a texture leaves its float alone: the sketch's thread writes -1 there for a
/// texture that the WGSL declares and the sketch left out, and the float of a slot past the
/// declared textures holds a uniform. WGSL without textures keeps group 0.
fn resolve_maps(textures: &mut TextureStore, maps: &mut EffectMaps, values: &mut [f32]) {
    if !maps.any() {
        maps.group = 0;
        maps.views = 0;
        return;
    }
    let mut slots = [Handle::NONE; MAP_SLOTS];
    slots[..maps.textures.len()].copy_from_slice(&maps.textures);
    maps.group = textures
        .map_set_group(&slots, Handle::NONE, false, false)
        .unwrap_or(0);
    maps.views = textures.group_pass_views(maps.group);
    write_layers(textures, maps, values);
}

/// Writes the layer of each texture of `maps` into its float of `values`, -1 while its image is
/// not on the GPU. A slot without a texture leaves its float alone.
fn write_layers(textures: &TextureStore, maps: &EffectMaps, values: &mut [f32]) {
    for (slot, &texture) in maps.textures.iter().enumerate() {
        if !texture.is_none() {
            values[EffectMaps::layer_float(slot)] = textures
                .ready_layer(texture)
                .map_or(-1.0, |layer| layer as f32);
        }
    }
}

/// True when a scene pass routes a surface to the lookup builds: the blur has no taps, no debug
/// view draws, the frame holds a scattering material that draws this surface, and the surface is
/// not one the lookup leaves to the ordinary shader (transmission, row values or a blend).
const fn lookup_allowed(
    taps: u32,
    debug: bool,
    any_scatters: bool,
    material_scatters: bool,
    permutation: u32,
    state: u32,
) -> bool {
    taps == 0
        && !debug
        && any_scatters
        && material_scatters
        && permutation & (permutation::TRANSMISSION | permutation::ROW_VALUES) == 0
        && state & state_flags::BLEND == 0
}

/// True when the material of `materials` with engine id `material` moves its vertices by a vertex
/// offset of its own WGSL, which its shadows follow.
fn sways(materials: &MaterialTable, material: u32) -> bool {
    material != NO_MATERIAL && materials.features(material - 1) & feature::MOVING_VERTICES != 0
}

/// How the depth of the material of `materials` with engine id `material` can draw before the pass
/// that shades it, as its WGSL says: nothing for a material of the engine's own.
///
/// A custom material whose WGSL names its mask has a build of its shader that returns the surface's
/// alpha, which the camera's depth prepass draws its depth with. A shadow catcher shades without
/// that test, so it stays out. A custom material that builds into the engine's template and
/// declares no vertex offset keeps its vertices. A whole shader of the sketch's places them itself.
fn custom_depth(materials: &MaterialTable, material: u32) -> CustomDepth {
    if material == NO_MATERIAL {
        return CustomDepth::default();
    }
    let Ok(Shading::Custom(custom)) = materials.shading(material - 1) else {
        return CustomDepth::default();
    };
    CustomDepth {
        cuts_mask: materials.names_its_mask(material - 1),
        keeps_vertices: custom.row_values && !sways(materials, material),
    }
}

/// True when the material, by engine id, casts with its own caster builds: a custom material with a
/// vertex offset or a coverage function.
fn casts_its_own_way(materials: &MaterialTable, material: u32) -> bool {
    material != NO_MATERIAL
        && materials
            .shading(material - 1)
            .is_ok_and(Shading::casts_its_own_way)
}

/// True when the material, by engine id, holds its casters still while the light does, so far
/// shadow cascades stay cached while a caster of it touches them.
fn casts_still(materials: &MaterialTable, material: u32) -> bool {
    material != NO_MATERIAL && materials.features(material - 1) & feature::STILL_CASTER != 0
}

/// True when the material, by engine id, names the opacity that its caster and motion builds test,
/// so they cut the shape of its shadow and its motion at the material's cutoff: a coverage function
/// or the surface's alpha.
fn cuts_its_shadow(materials: &MaterialTable, material: u32) -> bool {
    material != NO_MATERIAL && materials.features(material - 1) & feature::CASTER_COVERAGE != 0
}

/// What makes a bucket of a layout, the same key that [`crate::levels`] names, so both frame
/// builders share one sort and one type.
pub(crate) type BucketKey = crate::levels::BucketKey;

/// Scratch for layout rebuilds: every bucket key with its source count, sorted and merged into one
/// entry per bucket. It holds an entry for every scene slot while it sorts, so a frame builder
/// keeps one for all its layouts, which rebuild one after another and read it only while they do.
pub(crate) type KeyCounts = Vec<(BucketKey, u32)>;

/// Which rows of a batch a mirroring transform places: none, all, or a mix of both.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RowMirror {
    /// No row's transform mirrors its mesh.
    None,
    /// Every row's transform mirrors its mesh.
    All,
    /// Some rows mirror their mesh and some do not.
    Mixed,
}

/// The way a batch's rows mirror their meshes, from the mirror marks that its last update wrote.
pub(crate) fn batch_row_mirror(batch: &InstanceBatch) -> RowMirror {
    let capacity = batch.capacity();
    let mirrored = batch.mirrored_rows();
    if mirrored == 0 || capacity == 0 {
        RowMirror::None
    } else if mirrored >= capacity {
        RowMirror::All
    } else {
        RowMirror::Mixed
    }
}

/// The bucket keys of a batch: one for every row, or a mirrored key beside the plain one for a batch
/// that mixes mirrored and unmirrored rows and whose pipeline tells them apart. Both keys count the
/// batch's capacity, so either bucket holds every row that can land there.
#[derive(Clone, Copy)]
pub(crate) struct BatchBucketKeys {
    /// The key of the rows whose transform does not mirror them, or of every row without a second.
    pub plain: BucketKey,
    /// The key of the rows whose transform mirrors them, when the batch mixes both signs.
    pub mirrored: Option<BucketKey>,
}

impl BatchBucketKeys {
    /// The keys of a batch whose rows mirror their meshes as `mirror` says, from the key that its
    /// pipeline gives with the mark of [`RowMirror::All`]. `marks` is false for a pipeline that
    /// draws both signs alike ([`SceneSettings::tells_mirror`]): its rows share one unmarked key.
    pub fn new(key: BucketKey, mirror: RowMirror, marks: bool) -> Self {
        Self {
            plain: mark_mirrored(key, marks && mirror == RowMirror::All),
            mirrored: (marks && mirror == RowMirror::Mixed).then(|| mark_mirrored(key, true)),
        }
    }
}

/// `key` with its pipeline's mark of a mesh whose transform mirrors it on or off.
pub(crate) fn mark_mirrored(mut key: BucketKey, mirrored: bool) -> BucketKey {
    key.0 = key.0.with_mirror(mirrored);
    key
}

/// Collects the bucket key of every scene slot, shown or hidden, with a count of one, and of every
/// batch, with its row capacity, and a batch's mirrored key with the same capacity when it has
/// one. Sorted, equal keys merge into one entry per bucket, in key order. A slot or batch without
/// a key draws nowhere. Reuses `out`, which grows only with the scene.
pub(crate) fn collect_bucket_keys(
    out: &mut KeyCounts,
    scene: &SceneStorage,
    batches: &BatchTable,
    scene_key: impl Fn(usize) -> Option<BucketKey>,
    batch_keys: impl Fn(usize, &InstanceBatch) -> Option<BatchBucketKeys>,
) {
    let scene_rows = (scene.capacity() + 1) as usize;
    out.clear();
    out.reserve_exact(scene_rows + batches.len() as usize);
    for slot in 0..scene_rows {
        if let Some(key) = scene_key(slot) {
            out.push((key, 1));
        }
    }
    for (index, (_, batch)) in batches.iter().enumerate() {
        if let Some(keys) = batch_keys(index, batch) {
            out.push((keys.plain, batch.capacity()));
            if let Some(mirrored) = keys.mirrored {
                out.push((mirrored, batch.capacity()));
            }
        }
    }
    crate::levels::sort_by_bucket(out);
    out.dedup_by(|next, kept| {
        let same = next.0 == kept.0;
        if same {
            kept.1 += next.1;
        }
        same
    });
}

/// The bucket of a key in a table that [`collect_bucket_keys`] made, or `None` for no key.
pub(crate) fn bucket_of(table: &[(BucketKey, u32)], key: Option<BucketKey>) -> Option<u32> {
    let key = key?;
    crate::levels::bucket_place(table, &key)
        .ok()
        .map(|bucket| bucket as u32)
}

/// The error for a heap with no room for the marks of lent mesh memory.
fn no_marks() -> RecordError {
    RecordError::OutOfMemory { bytes: 0 }
}

/// Records one write to the buffer `id` for each of `runs`, which lie one after the other in the
/// buffer from byte `offset` on. The writes read the runs where they are, so the caller keeps their
/// memory until the frame's list has been replayed. Each run holds whole four-byte words.
pub(crate) fn write_lent<'a>(
    list: &mut DrawList,
    id: u32,
    mut offset: usize,
    runs: impl Iterator<Item = &'a [u8]>,
) -> Result<(), RecordError> {
    for run in runs {
        debug_assert!(run.len().is_multiple_of(4) && address(run).is_multiple_of(4));
        let words = [id, offset as u32, address(run), run.len() as u32];
        list.push(Op::WriteBuffer, &words)?;
        offset += run.len();
    }
    Ok(())
}

/// The step of a mesh buffer's size in bytes.
const BUFFER_STEP: u64 = 256;

/// How large one mesh page's GPU vertex and index buffers are, and how much of the page they hold.
#[derive(Clone, Copy, Debug, Default)]
struct PageBuffers {
    vertex_bytes: u32,
    index_bytes: u32,
    /// The page's vertex bytes that the buffers hold.
    vertices: usize,
    indices: usize,
    /// The page's vertex bytes that changed in place since the last upload, below `vertices`:
    /// the first and the end byte, or an empty range.
    changed: (usize, usize),
}

impl PageBuffers {
    /// True when the page outgrew its buffers, so they must be made again and filled whole.
    fn outgrown(&self, page: &Page) -> bool {
        let (vertex_bytes, index_bytes) = page.buffer_bytes();
        vertex_bytes > u64::from(self.vertex_bytes) || index_bytes > u64::from(self.index_bytes)
    }

    /// The bytes that the next upload copies into the arena: the vertices that changed in place, and
    /// the last word of the new indices, which can need padding.
    fn pending_bytes(&self, page: &Page, remade: bool) -> usize {
        let held = if remade {
            PageBuffers::default()
        } else {
            *self
        };
        let (first, end) = held.changed;
        let padded = page.indices.len() % 2 == 1 && held.indices < page.indices.len();
        end.min(held.vertices).saturating_sub(first) + if padded { 4 } else { 0 }
    }
}

/// The GPU buffers of the mesh pages: page `p` keeps its vertices in buffer `first_id + 2p` and
/// its indices in the buffer after it. Buffers grow with their pages, with room to spare.
#[derive(Debug)]
pub(crate) struct MeshBuffers {
    first_id: u32,
    pages: Vec<PageBuffers>,
    /// The frame of the last upload, or `None` before the first.
    frame: Option<u32>,
    /// True when the last upload wrote from the pages' own memory.
    lent: bool,
    /// The bytes that the buffers may take, `u64::MAX` for no limit.
    room: u64,
}

impl MeshBuffers {
    pub(crate) fn new(first_id: u32) -> Self {
        Self {
            first_id,
            pages: Vec::new(),
            frame: None,
            lent: false,
            room: u64::MAX,
        }
    }

    /// Says how many bytes the buffers may take, `u64::MAX` for no limit. The next upload makes
    /// buffers with room to grow within it, and trims those with more once they pass it together.
    pub(crate) fn set_room(&mut self, bytes: u64) {
        self.room = bytes;
    }

    /// The bytes that the buffers take after the next upload, with no room to grow in those that it
    /// makes.
    #[optimize(size)]
    #[inline(never)]
    fn needed(&self, pages: &[Page], trims: Option<fn(u64) -> u64>) -> u64 {
        let mut needed = 0;
        for (p, page) in pages.iter().enumerate() {
            let buffers = self.pages.get(p).copied().unwrap_or_default();
            let (vertices, indices) = page.buffer_bytes();
            needed += match Self::remakes(&buffers, page, trims) {
                true => vertices + indices,
                false => u64::from(buffers.vertex_bytes) + u64::from(buffers.index_bytes),
            };
        }
        needed
    }

    /// The spare bytes to which the next upload trims buffers for a page of `held` bytes, or `None`
    /// while all buffers together stay within their room after it. Where the pages fit, a trimmed
    /// page keeps none, and the next page to outgrow its buffers gets all the room. Where they do
    /// not, each keeps a small part, or each mesh that follows would send its whole page again.
    #[optimize(size)]
    #[inline(never)]
    fn trims(&self, pages: &[Page]) -> Option<fn(u64) -> u64> {
        if self.room == u64::MAX || self.needed(pages, None) <= self.room {
            return None;
        }
        let mut held = 0;
        for page in pages {
            let (vertices, indices) = page.buffer_bytes();
            held += vertices + indices;
        }
        Some(if held > self.room {
            |held| held / 16
        } else {
            |_| 0
        })
    }

    /// True when the next upload makes the buffers of a page again: they are too small, or hold
    /// more to spare than `trims` leaves.
    fn remakes(buffers: &PageBuffers, page: &Page, trims: Option<fn(u64) -> u64>) -> bool {
        let (vertices, indices) = page.buffer_bytes();
        let held = vertices + indices;
        let bytes = u64::from(buffers.vertex_bytes) + u64::from(buffers.index_bytes);
        buffers.outgrown(page)
            || trims.is_some_and(|spare| bytes > held + spare(held) + 2 * BUFFER_STEP)
    }

    /// The sizes of new buffers for `page` with at most `spare` bytes to grow in: half as much
    /// again as the page where that fits.
    #[optimize(size)]
    #[inline(never)]
    fn sizes(page: &Page, spare: u64) -> Option<(u32, u32)> {
        let limit = MAX_BUFFER_BYTES as u32;
        let (vertices, indices) = page.buffer_bytes();
        let grown = (
            grown_size(vertices as u32, limit)?,
            grown_size(indices as u32, limit)?,
        );
        let held = vertices + indices;
        if u64::from(grown.0) + u64::from(grown.1) <= held.saturating_add(spare) {
            return Some(grown);
        }
        // Each buffer takes its share of what there is to spare.
        let size = |bytes: u64| {
            let shared = bytes + (spare as f64 * bytes as f64 / held as f64) as u64;
            let least = bytes.next_multiple_of(BUFFER_STEP);
            (shared / BUFFER_STEP * BUFFER_STEP).clamp(least, MAX_BUFFER_BYTES) as u32
        };
        Some((size(vertices), size(indices)))
    }

    /// True when the last upload wrote from the pages' own memory. The still-camera comparison
    /// sees only the addresses of such writes, not their bytes, so the frame counts as changed.
    pub(crate) fn lent(&self) -> bool {
        self.lent
    }

    /// The vertex and index buffer ids of a page.
    pub(crate) fn ids(&self, page: u32) -> (u32, u32) {
        let vertices = self.first_id + 2 * page;
        (vertices, vertices + 1)
    }

    /// The bytes of a page's vertex buffer on the GPU, or 0 before it exists.
    pub(crate) fn vertex_bytes(&self, page: u32) -> u32 {
        self.pages
            .get(page as usize)
            .map_or(0, |buffers| buffers.vertex_bytes)
    }

    /// The most that the next [`MeshBuffers::upload`] copies into the arena.
    pub(crate) fn pending_bytes(&self, pages: &[Page]) -> usize {
        let trims = self.trims(pages);
        pages
            .iter()
            .enumerate()
            .map(|(p, page)| {
                let buffers = self.pages.get(p).copied().unwrap_or_default();
                buffers.pending_bytes(page, Self::remakes(&buffers, page, trims))
            })
            .sum()
    }

    /// Uploads the pages' data added since the last upload in the frame `frame`. The writes read the
    /// pages' own blocks, which the pages lend to the frame, so a scene's meshes take no second
    /// place in memory while they load. Vertices that changed in place go through copies in the
    /// arena, as they can change again before the thread that draws reads them. A
    /// page whose buffers are too small gets new ones, with room to grow, and uploads again whole.
    /// Returns true when it made a buffer again, which a recorded bundle that draws from it must
    /// see. Writes land on four-byte boundaries, so index uploads start at an even index; the index
    /// before the new ones is uploaded again when the last upload ended on an odd one.
    pub(crate) fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        pages: &mut [Page],
        frame: u32,
    ) -> Result<bool, RecordError> {
        self.lent = false;
        // A frame that records again after a failure lets no reader go.
        if self.frame.replace(frame) != Some(frame) {
            for page in &mut *pages {
                page.vertices.next_frame();
                page.indices.next_frame();
            }
        }
        let mut remade = false;
        let trims = self.trims(pages);
        // It counts every page, so a page's room to grow never takes what a page after it needs.
        let mut total = self.needed(pages, trims);
        for (p, page) in pages.iter_mut().enumerate() {
            if self.pages.len() <= p {
                self.pages.push(PageBuffers::default());
            }
            let (vertex_id, index_id) = self.ids(p as u32);
            let buffers = &mut self.pages[p];
            if Self::remakes(buffers, page, trims) {
                let (vertices, indices) = page.buffer_bytes();
                let held = vertices + indices;
                // The first buffers of a page past the room take no part of it to grow.
                let mut spare = match trims {
                    Some(spare) if buffers.vertex_bytes > 0 => spare(held),
                    _ => 0,
                };
                if buffers.outgrown(page) {
                    spare = spare.max(self.room.saturating_sub(total));
                }
                let sizes = Self::sizes(page, spare);
                let (vertex_bytes, index_bytes) = sizes.ok_or(RecordError::BufferFull {
                    bytes: MAX_BUFFER_BYTES as u32,
                })?;
                total += (u64::from(vertex_bytes) + u64::from(index_bytes)).saturating_sub(held);
                *buffers = PageBuffers {
                    vertex_bytes,
                    index_bytes,
                    ..PageBuffers::default()
                };
                let copied = buffer_usage::COPY_DST;
                // The skinning pass reads skinned and morphed meshes' vertices as storage.
                let posed = crate::skinning::has_joints(page.format)
                    || crate::morph::has_targets(page.format);
                let read = if posed { buffer_usage::STORAGE } else { 0 };
                list.push(
                    Op::CreateBuffer,
                    &[
                        vertex_id,
                        buffers.vertex_bytes,
                        buffer_usage::VERTEX | copied | read,
                    ],
                )?;
                list.push(
                    Op::CreateBuffer,
                    &[index_id, buffers.index_bytes, buffer_usage::INDEX | copied],
                )?;
                remade = true;
            }
            let (first, end) = std::mem::take(&mut buffers.changed);
            let end = end.min(buffers.vertices);
            if first < end {
                let runs = page.vertices.slices(first..end);
                arena.write_buffer_runs(list, vertex_id, first as u32, end - first, runs)?;
            }
            let (held, len) = (buffers.vertices, page.vertices.len());
            if held < len {
                page.vertices.lend(held..len).map_err(|_| no_marks())?;
                write_lent(list, vertex_id, held, page.vertices.slices(held..len))?;
                buffers.vertices = len;
                self.lent = true;
            }
            if buffers.indices < page.indices.len() {
                let first = buffers.indices & !1;
                let len = page.indices.len();
                // The bytes behind an odd last index are not the page's, so it goes from a copy.
                let whole = len & !1;
                page.indices.lend(first..whole).map_err(|_| no_marks())?;
                let runs = page.indices.slices(first..whole).map(indices_as_bytes);
                write_lent(list, index_id, first * 2, runs)?;
                if whole < len {
                    let last = page.indices[whole].to_le_bytes();
                    arena.write_buffer(list, index_id, (whole * 2) as u32, &last)?;
                }
                buffers.indices = len;
                self.lent = true;
            }
        }
        Ok(remade)
    }

    /// Makes the next upload send each page's data again from where a removal of meshes changed
    /// it.
    pub(crate) fn moved(&mut self, moves: &MeshMoves) {
        for &(page, vertices, indices) in &moves.pages {
            if let Some(buffers) = self.pages.get_mut(page as usize) {
                buffers.vertices = buffers.vertices.min(vertices);
                buffers.indices = buffers.indices.min(indices);
            }
        }
    }

    /// Makes the next upload send the vertex bytes that `ranges` list, each a page's index with
    /// its first and end byte. Bytes past what a page's buffers hold upload with the page's new
    /// data anyway.
    pub(crate) fn updated(&mut self, ranges: &[(u32, usize, usize)]) {
        for &(page, first, end) in ranges {
            let Some(buffers) = self.pages.get_mut(page as usize) else {
                continue;
            };
            let end = end.min(buffers.vertices);
            if first >= end {
                continue;
            }
            let (low, high) = buffers.changed;
            buffers.changed = if low < high {
                (low.min(first), high.max(end))
            } else {
                (first, end)
            };
        }
    }

    /// The bytes of every page's buffers on the GPU.
    pub(crate) fn gpu_bytes(&self) -> u64 {
        self.pages
            .iter()
            .map(|buffers| u64::from(buffers.vertex_bytes) + u64::from(buffers.index_bytes))
            .sum()
    }

    /// Forgets every buffer, after the thread that draws replaced the GPU, so the next upload
    /// makes each page's buffers again and fills them whole.
    pub(crate) fn forget(&mut self) {
        self.pages.clear();
    }
}

/// True for the templates that read the material's maps from the maps' group: the standard
/// material's build, the decal's, the probes' (which carry the same maps as the lit builds that
/// they switch from, so a textured mesh keeps them while a probe lights it) and custom
/// materials' own templates.
pub(crate) const fn reads_material_maps(template: u32) -> bool {
    template::is_standard_maps(template)
        || template == template::DECAL_MAPS
        || template == template::LIGHT_MAP_VIEW_MAPS
        || template == template::DEBUG_LIT_CHANNEL_MAPS
        || template >= template::CUSTOM_FIRST
}

/// True for the templates whose masked casters cut holes in their shadows: the engine's mesh
/// templates, whose alpha the cutout templates compute alike.
const fn cuts_shadows(template: u32) -> bool {
    matches!(
        template,
        template::INSTANCED_LIT
            | template::INSTANCED_STANDARD_MAPS
            | template::INSTANCED_LIT_LOOKUP
            | template::INSTANCED_STANDARD_MAPS_LOOKUP
            | template::INSTANCED_UNLIT
            | template::INSTANCED_UNLIT_MAP
    )
}

/// True when a pair of `shading` on a mesh of vertex format `format` thins the mesh's leaf cards:
/// the mesh's vertex record holds them, and the shading is one of the engine's mesh templates of
/// the standard and unlit materials, or a custom material built from the standard material's
/// template, whose vertex stage is the engine's. A whole shader of the sketch's places its own
/// vertices, and a custom material whose vertex offset reads the vertex record reads it as its own
/// data, so both draw every card.
const fn cards_of(shading: Shading, format: u32) -> bool {
    format & vertex::CARDS != 0
        && match shading {
            Shading::Lit | Shading::StandardMaps | Shading::Unlit | Shading::UnlitMap => true,
            Shading::Custom(custom) => custom.row_values && custom.attributes & vertex::MORPH == 0,
            _ => false,
        }
}

/// The key without its CARDS bit where the pair's other bits have no CARDS build, or where it
/// blends: the transparent pass culls and sorts its rows on the job workers, which give no share of
/// the cards. Such a pair draws its mesh's cards whole, and its mesh's card levels stay unpicked.
const fn without_unbuilt_cards(key: DrawKey) -> DrawKey {
    if key.permutation & permutation::CARDS != 0
        && (key.sorts() || !permutation::buildable(key.permutation))
    {
        DrawKey {
            permutation: key.permutation & !permutation::CARDS,
            ..key
        }
    } else {
        key
    }
}

/// True for the shadings whose masked builds test alpha by alpha to coverage's fade or by the
/// alpha hash: the engine's mesh and sprite templates, and a custom material, whose builds carry
/// the mask's own test only where its WGSL names the surface's alpha. The engine gives such a
/// material the feature only when it has those builds.
pub const fn tests_alpha_its_way(shading: Shading) -> bool {
    !matches!(
        shading,
        Shading::TexCoords | Shading::Line | Shading::LineLit
    )
}

/// The bits of a mask's test that a caster or a motion build takes from the shading's permutation:
/// the mask, the vertex color that can carry its alpha, and the alpha hash.
pub(crate) const fn mask_bits(permutation: u32) -> u32 {
    permutation & (permutation::ALPHA_MASK | permutation::VERTEX_COLOR | permutation::ALPHA_HASH)
}

/// The size to create a buffer at when it must hold `needed` bytes: room to grow, so a slowly
/// growing scene rarely recreates it, but never past `limit`. None when the need itself passes
/// `limit`, so the caller refuses the frame rather than ask for a buffer the device cannot bind.
pub fn grown_size(needed: u32, limit: u32) -> Option<u32> {
    if needed > limit {
        return None;
    }
    let roomy = needed.saturating_add(needed / 2);
    Some(
        roomy
            .checked_next_multiple_of(256)
            .unwrap_or(u32::MAX)
            .min(limit)
            .max(needed),
    )
}

/// [`grown_size`] for a buffer that the device sets no limit on, such as one the engine fills
/// from its own memory alone.
pub fn grown_size_any(needed: u32) -> u32 {
    grown_size(needed, u32::MAX).expect("every size fits a limit of u32::MAX")
}

/// The largest buffer that the engine may ask a device for, where no bind group reads the buffer,
/// such as a vertex buffer that the engine fills each frame. The engine asks a device for at least
/// [`MAX_BUFFER_BYTES`], and for as much as its largest storage binding where that is bigger.
/// `None` names a path that binds no storage buffer, such as the WebGL2 one.
pub fn unbound_buffer_bytes(binding_bytes: Option<u32>) -> u32 {
    let floor = MAX_BUFFER_BYTES as u32;
    binding_bytes.map_or(floor, |bytes| bytes.max(floor))
}

/// [`grown_size`] for a buffer whose device limit is `limit` bytes, so a need past the limit
/// refuses the frame rather than ask for a buffer the device rejects.
pub fn grown_size_within(needed: u32, limit: u32) -> Result<u32, RecordError> {
    grown_size(needed, limit).ok_or(RecordError::BufferFull { bytes: limit })
}

/// The sources that can draw a frame: every scene slot, and the active rows of every batch. A row
/// the page holds without drawing uploads no copy and takes no upload room.
pub(crate) fn active_sources(input: &FrameInput<'_>) -> u32 {
    let parity = input.parity();
    let rows = input.batches.iter().fold(0u32, |total, (_, batch)| {
        total.saturating_add(batch.frame_active_count(parity))
    });
    (input.scene.capacity() + 1).saturating_add(rows)
}

/// Encodes a linear color channel as sRGB.
pub fn linear_to_srgb(c: f32) -> f32 {
    if c <= 0.003_130_8 {
        12.92 * c
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

/// Counts one user fewer of each material that a set of levels names, past its base level.
fn remove_level_users(materials: &mut MaterialTable, set: &LevelSet) {
    for level in 1..set.len() {
        if let Some(id) = set.material(level).checked_sub(1) {
            materials
                .remove_user(id)
                .expect("a level holds its material");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::Perspective;
    use crate::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
    use crate::mirror::Mirror;
    use crate::view::{CanvasRect, Fullscreen, PassSource, ViewTarget};
    use null3d_core::scene::{Command, flags};

    /// The canvas of the level tests, and a lens a quarter turn high, whose `P[1][1]` is 1.
    const LEVEL_CANVAS: (u32, u32) = (800, 400);
    const LEVEL_LENS: Perspective = Perspective {
        fov_degrees: 90.0,
        near: 0.1,
        far: 100.0,
        shift: [0.0; 2],
    };

    /// The rows that each of `views` counts its levels and its leaf cards in, for a frame at render
    /// scale `scale`: the camera's view first, and the outline view last. A view with a camera of
    /// its own hides small bounds by the same rows, and every other view by the camera's.
    fn level_rows(views: Vec<View>, scale: RenderScale) -> Vec<f32> {
        let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
        let settings = renderer.settings_mut();
        settings.set_level_quality(LevelQuality {
            threshold: 1.0,
            card_pixels: 1.0,
            ..LevelQuality::default()
        });
        settings.set_level_scale(scale);
        settings.set_camera(Handle::NONE, LEVEL_LENS);
        let mut ids = vec![ViewId::CAMERA];
        ids.extend(
            views
                .into_iter()
                .map(|view| settings.add_view(view).unwrap()),
        );
        ids.push(ViewId::OUTLINE);
        ids.into_iter()
            .map(|id| {
                let rule = settings.level_view(id, LEVEL_CANVAS);
                assert_eq!(rule.cards, rule.factor, "cards count the same rows");
                let view = settings.views().get(id.index());
                let own =
                    view.is_some_and(|view| view.mirrored().is_none() && view.camera().is_some());
                let camera = settings.level_view(ViewId::CAMERA, LEVEL_CANVAS);
                let bounds = if own { rule.factor } else { camera.factor };
                assert_eq!(rule.bounds, bounds, "small bounds");
                (rule.factor * 2.0).round()
            })
            .collect()
    }

    /// A target of the render size halved `halvings` times.
    fn share(halvings: u8) -> ViewTarget {
        ViewTarget {
            whole: true,
            halvings,
            ..ViewTarget::default()
        }
    }

    /// A target of its own size.
    fn sized(width: u32, height: u32) -> ViewTarget {
        ViewTarget {
            size: Some((width, height)),
            ..ViewTarget::default()
        }
    }

    #[test]
    fn a_view_with_a_camera_counts_levels_in_its_own_rows_and_a_probe_in_the_cameras() {
        let own = |target| View::new(Handle::NONE, LEVEL_LENS, u32::MAX).with_target(target);
        let corner = CanvasRect {
            x: 0.0,
            y: 0.0,
            width: 0.25,
            height: 0.25,
        };
        let views = || {
            vec![
                own(share(1)),
                own(share(2)),
                own(sized(256, 1600)),
                own(ViewTarget {
                    rect: Some(corner),
                    ..ViewTarget::default()
                }),
                View::probe_face(0, 64),
            ]
        };
        let rows = level_rows(views(), RenderScale::FULL);
        assert_eq!(rows, [400.0, 200.0, 100.0, 1600.0, 100.0, 400.0, 400.0]);
        // The render scale moves each view that follows the canvas, and no target of a fixed size.
        let rows = level_rows(views(), RenderScale::from_thousandths(500));
        assert_eq!(rows, [200.0, 100.0, 50.0, 1600.0, 50.0, 200.0, 200.0]);
    }

    #[test]
    fn a_mirror_counts_levels_in_its_own_rows_and_never_in_more_than_the_cameras() {
        let floor = Mirror::new([0.0, 1.0, 0.0], [0.0; 3]).unwrap();
        let mirror = |target| View::mirror(floor, None, None).with_target(target);
        let views = || {
            vec![
                mirror(share(0)),
                mirror(share(1)),
                mirror(share(2)),
                mirror(sized(1600, 800)),
                mirror(sized(100, 50)),
            ]
        };
        let rows = level_rows(views(), RenderScale::FULL);
        assert_eq!(rows, [400.0, 400.0, 200.0, 100.0, 400.0, 50.0, 400.0]);
        let rows = level_rows(views(), RenderScale::from_thousandths(500));
        assert_eq!(rows, [200.0, 200.0, 100.0, 50.0, 200.0, 50.0, 200.0]);
    }

    #[test]
    fn the_aerial_values_skip_without_fog_or_air_and_follow_sky_fog_height_and_light() {
        let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
        let settings = renderer.settings_mut();
        let background = |atmosphere: Atmosphere| {
            Some(Background {
                source: BackgroundSource::Atmosphere(atmosphere),
                intensity: 1.0,
                blur: 0.0,
                rotation: [0.0; 3],
                sun_visibility: 1.0,
            })
        };
        let fog = Fog {
            color: [0.5; 3],
            curve: fog::Curve::Exponential { density: 0.01 },
            height: 0.0,
            height_falloff: 0.0,
            sun_glow: 0.0,
            sun_exponent: 1.0,
            background: 0.0,
            from_sky: true,
        };
        let before = crate::physical_sky_light::sky_coeff_marches();
        // The marches of the fog's rows. Each change of the sky while the fog takes its color also
        // marches the sky's one haze color and the three rows that it holds to, which `hazes` counts.
        let marched = |before: usize, hazes: usize| {
            crate::physical_sky_light::sky_coeff_marches() - before - 4 * hazes
        };
        // No aerial perspective and no fog: the default values and no sky march.
        let clear = Atmosphere {
            aerial_perspective: 0.0,
            ..Atmosphere::default()
        };
        settings.set_background_source(background(clear));
        assert_eq!(settings.aerial(0.0, 1.0), AerialUniform::default());
        assert_eq!(marched(before, 0), 0);
        // No aerial perspective with fog on marches the sky's one haze color and no rows.
        settings.set_fog(Some(fog));
        assert_eq!(settings.aerial(0.0, 1.0), AerialUniform::default());
        assert_eq!(marched(before, 1), 0);
        // Aerial perspective without fog needs the air's values, not the fog's rows.
        settings.set_fog(None);
        settings.set_background_source(background(Atmosphere::default()));
        let air = settings.aerial(0.0, 1.0);
        assert_eq!(air.sky[39][3], 0.0);
        assert!(air.rayleigh[0] > 0.0);
        assert_eq!(marched(before, 1), 0);
        // The Low preset draws the analytic stand-in sky, so the fog keeps no rows there either.
        settings.set_fog(Some(fog));
        settings.set_physical_sky(false);
        let low = settings.aerial(0.0, 1.0);
        assert_eq!(low.sky[39][3], 0.0);
        assert_eq!(marched(before, 3), 0, "the Low preset marches no sky rows");
        settings.set_physical_sky(true);
        // Nor under the analytic sky, which has no air.
        settings.set_background_source(Some(Background {
            source: BackgroundSource::Sky(crate::background::Sky::default()),
            ..background(Atmosphere::default()).expect("a background")
        }));
        assert_eq!(settings.aerial(0.0, 1.0), AerialUniform::default());
        settings.set_background_source(background(Atmosphere::default()));
        // Fog with the physical sky marches the eight rows once and keeps them across frames and views.
        assert!(settings.aerial(0.0, 1.0).sky[39][3] > 0.0);
        assert_eq!(marched(before, 5), 8);
        settings.set_clock(0.0, 0.016, 1);
        let _ = settings.aerial(0.0, 1.0);
        assert_eq!(
            marched(before, 5),
            8,
            "another frame with nothing changed reuses the rows"
        );
        let _ = settings.aerial(0.0, 1.0);
        assert_eq!(marched(before, 5), 8, "another view reuses the rows");
        // A mirror view at another height marches once and is kept beside the camera's.
        let _ = settings.aerial(5.0, 1.0);
        assert_eq!(marched(before, 5), 16, "another height marches once");
        let _ = settings.aerial(0.0, 1.0);
        assert_eq!(marched(before, 5), 16, "the first height stays cached");
        // A changed sky or sun invalidates the cached planes.
        let moved = Atmosphere {
            sun_position: [0.0, 0.5, -0.866_025_4],
            ..Atmosphere::default()
        };
        settings.set_background_source(background(moved));
        assert!(settings.aerial(0.0, 1.0).sky[39][3] > 0.0);
        assert_eq!(marched(before, 6), 24);
        // A changed exposure or height invalidates it.
        let _ = settings.aerial(0.0, 2.0);
        assert_eq!(marched(before, 6), 32);
        let _ = settings.aerial(7.0, 2.0);
        assert_eq!(marched(before, 6), 40);
        // Turning the fog off drops the rows again.
        settings.set_fog(None);
        assert_eq!(settings.aerial(0.0, 2.0).sky[39][3], 0.0);
        assert_eq!(marched(before, 6), 40);
        // Turning it back on reuses the plane that was already cached beside the fogless one.
        settings.set_fog(Some(fog));
        assert!(settings.aerial(0.0, 2.0).sky[39][3] > 0.0);
        assert_eq!(marched(before, 6), 40);
    }

    /// A fog with a color of its own keeps it, and its glow, under every sky. A fog without one
    /// takes the sky's color by direction from the physical sky, and one color of the background
    /// where the shaders have no sky to read.
    #[test]
    fn a_fog_keeps_its_own_color_and_takes_the_skys_only_when_it_has_none() {
        let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
        let settings = renderer.settings_mut();
        let over = |source: BackgroundSource, intensity: f32| {
            Some(Background {
                source,
                intensity,
                blur: 0.0,
                rotation: [0.0; 3],
                sun_visibility: 1.0,
            })
        };
        let own = Fog {
            color: [0.5, 0.25, 0.125],
            curve: fog::Curve::Exponential { density: 0.01 },
            height: 0.0,
            height_falloff: 0.0,
            sun_glow: 0.25,
            sun_exponent: 8.0,
            background: 0.0,
            from_sky: false,
        };
        let bare = Fog {
            color: [0.0; 3],
            from_sky: true,
            ..own
        };
        let physical = BackgroundSource::Atmosphere(Atmosphere::default());
        let sources = [
            physical,
            BackgroundSource::Atmosphere(Atmosphere {
                aerial_perspective: 0.0,
                ..Atmosphere::default()
            }),
            BackgroundSource::Sky(crate::background::Sky::default()),
        ];
        settings.set_fog(Some(own));
        for source in sources {
            settings.set_background_source(over(source, 1.0));
            assert_eq!(settings.drawn_fog(), Some(own));
            assert_eq!(settings.aerial(0.0, 1.0).sky[39][3], 0.0);
        }
        settings.set_fog(Some(bare));
        let mut fogs = [[0.0; 3]; 3];
        for (color, source) in fogs.iter_mut().zip(sources) {
            settings.set_background_source(over(source, 1.0));
            *color = settings.drawn_fog().expect("the fog draws").color;
        }
        // The physical sky colors the fog by direction, with its haze for every other reader.
        settings.set_background_source(over(physical, 1.0));
        assert!(settings.aerial(0.0, 1.0).sky[39][3] > 0.0);
        let [sky, still, analytic] = fogs;
        assert_eq!(sky, still, "both skies have the same air");
        assert!(sky.iter().all(|c| *c > 0.0 && *c < 1.0), "{sky:?}");
        assert!(sky[2] > sky[0], "a clear day's haze is blue: {sky:?}");
        assert_eq!(analytic, fog::PLAIN_HAZE);
        // The Low preset's stand-in sky takes the same haze, at the background's intensity.
        settings.set_physical_sky(false);
        settings.set_background_source(over(physical, 2.0));
        assert_eq!(settings.aerial(0.0, 1.0).sky[39][3], 0.0);
        assert_eq!(
            settings.drawn_fog().expect("the fog draws").color,
            sky.map(|c| c * 2.0)
        );
        // Without a sky, the fog takes the background color.
        settings.set_background_source(None);
        assert_eq!(
            settings.drawn_fog().expect("the fog draws").color,
            fog::PLAIN_HAZE
        );
        settings.set_background([0.1, 0.2, 0.3]);
        assert_eq!(
            settings.drawn_fog().expect("the fog draws").color,
            [0.1, 0.2, 0.3]
        );
    }

    /// The temporal upscale draws a smaller picture and rebuilds the canvas, so the levels, the
    /// patches, the smallest bounds, the leaf cards and the mirrors count the canvas's rows, and the
    /// grass reads them in the frame's uniforms. A trial setting counts the smaller picture's.
    #[test]
    fn the_upscale_picks_by_the_canvas_and_not_by_the_smaller_picture() {
        let floor = Mirror::new([0.0, 1.0, 0.0], [0.0; 3]).unwrap();
        let rows = |upscale: Option<taa::Upscale>, scale: u32| {
            let mut scene = SceneStorage::with_capacity(1);
            let camera = scene.reserve().unwrap();
            let made = Command::create(camera, Handle::NONE, 1, flags::VISIBLE);
            scene.apply_commands(&[made], 1).unwrap();
            scene.update_transforms(&JobSystem::new(0));
            let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
            let settings = renderer.settings_mut();
            settings.set_level_quality(LevelQuality {
                threshold: 1.0,
                card_pixels: 1.0,
                ..LevelQuality::default()
            });
            settings.set_camera(camera, LEVEL_LENS);
            settings.set_taa(upscale.map(|upscale| Taa {
                upscale: Some(upscale),
                ..Taa::default()
            }));
            let scale = RenderScale::from_thousandths(scale);
            settings.set_level_scale(scale);
            let mirror = View::mirror(floor, None, None).with_target(share(1));
            let mirror = settings.add_view(mirror).unwrap();
            let [seen, mirrored] =
                [ViewId::CAMERA, mirror].map(|view| settings.level_view(view, LEVEL_CANVAS));
            let light = LightLens::Parallel { texel: 0.1 };
            let light = settings.shadow_level_view(LEVEL_CANVAS, light, false);
            let frame = settings
                .view_frame(ViewId::CAMERA, &scene, 0, LEVEL_CANVAS, scale)
                .unwrap();
            let [_, drawn, _, row] = frame.uniform.camera_target;
            (
                [seen.factor, seen.bounds, seen.cards, mirrored.factor].map(|f| (f * 2.0).round()),
                light,
                drawn,
                (1.0 / row).round(),
            )
        };
        let full = rows(None, 1000);
        let upscaled = rows(Some(taa::Upscale::default()), 500);
        assert_eq!(full.0, [400.0, 400.0, 400.0, 200.0]);
        assert_eq!(upscaled.0, full.0);
        assert_eq!((full.2, full.3), (400.0, 400.0));
        assert_eq!(
            (upscaled.2, upscaled.3),
            (200.0, 400.0),
            "drawn and counted"
        );
        let small = rows(Some(taa::Upscale { small_levels: true }), 500);
        assert_eq!(small.0, [200.0, 200.0, 200.0, 100.0]);
        assert_eq!((small.2, small.3), (200.0, 200.0));
        assert_eq!(upscaled.1, full.1, "the lights' share of the camera's rule");
    }

    /// A mirror's cloud step marches the directions that the mirror's own frame draws, at the size of
    /// its picture, and only in the frames that draw the mirror.
    #[test]
    fn a_mirrors_cloud_step_sees_what_the_mirror_draws_when_it_draws() {
        let scale = RenderScale::FULL;
        let mut scene = SceneStorage::with_capacity(1);
        let camera = scene.reserve().unwrap();
        scene.set_position(camera, [3.0, 4.0, 5.0]).unwrap();
        // Turned a little to the side and down.
        scene
            .set_rotation(camera, [-0.149, 0.196, 0.030, 0.9687])
            .unwrap();
        let made = Command::create(camera, Handle::NONE, 1, flags::VISIBLE);
        scene.apply_commands(&[made], 1).unwrap();
        scene.update_transforms(&JobSystem::new(0));
        let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
        let settings = renderer.settings_mut();
        settings.set_camera(camera, LEVEL_LENS);
        settings.set_background_source(Some(Background {
            source: BackgroundSource::Sky(crate::background::Sky::default()),
            intensity: 1.0,
            blur: 0.0,
            rotation: [0.0; 3],
            sun_visibility: 1.0,
        }));
        settings.set_cloud_steps(32);
        let water = Mirror::new([0.0, 1.0, 0.0], [0.0, 1.0, 0.0]).unwrap();
        let mirror = View::mirror(water, Some(1), None).with_target(ViewTarget {
            every: 2,
            ..ViewTarget::default()
        });
        let mirror = settings.add_view(mirror).unwrap();
        let textures = settings.textures_mut();
        let place = mirror.index() as u32;
        textures
            .create_pass(place, 64, 64, null3d_gpu::drawlist::format::RGBA16_FLOAT)
            .unwrap();
        let parity = scene.parity();
        let frame = |settings: &mut SceneSettings| {
            settings.pace_views(&scene, parity, LEVEL_CANVAS, scale, true);
            settings.mark_shown_views();
            settings.cloud_frame(&scene, parity, LEVEL_CANVAS, scale, true);
            let [first, second] =
                settings.mirror_cloud_frames(&scene, parity, LEVEL_CANVAS, scale, true);
            assert_eq!(second, None);
            first
        };
        let clouds = frame(settings).expect("the mirror keeps a history");
        assert_eq!(clouds.view, mirror);
        let (to_direction, size) = clouds.frame.expect("the mirror draws").seen();
        assert_eq!(size, (400, 200), "half of the canvas");
        let drawn = settings
            .view_frame(mirror, &scene, parity, LEVEL_CANVAS, scale)
            .unwrap()
            .uniform;
        let apply = |m: &Mat4, v: [f32; 4]| -> [f32; 4] {
            std::array::from_fn(|row| (0..4).map(|k| m[k * 4 + row] * v[k]).sum())
        };
        for ndc in [[0.0, 0.0], [0.7, -0.4], [-0.9, -0.8]] {
            let [x, y, z, w] = apply(&to_direction, [ndc[0], ndc[1], 0.5, 1.0]);
            let eye = drawn.camera_position;
            let far = |v: f32, k: usize| eye[k] + v / w * 1e6;
            let shown = apply(&drawn.view_proj, [far(x, 0), far(y, 1), far(z, 2), 1.0]);
            for k in 0..2 {
                let at = shown[k] / shown[3];
                assert!((at - ndc[k]).abs() < 1e-3, "{ndc:?} draws at {shown:?}");
            }
        }

        // The next frame is not the mirror's turn, and the one after it goes on with its history.
        let waits = frame(settings).expect("it keeps its history while it waits");
        assert_eq!(waits.frame, None);
        let kept = settings.mirror_clouds[0];
        settings.restart_clouds(true);
        assert_ne!(
            settings.mirror_clouds[0], kept,
            "textures made while it waits hold nothing"
        );
        settings.mirror_clouds[0] = kept;
        let next = frame(settings).unwrap().frame.expect("its turn");
        assert_ne!(next, clouds.frame.unwrap(), "the average goes on");

        // An orthographic camera looks one way at every pixel, so its mirror keeps no history.
        let flat = crate::camera::Orthographic {
            height: 10.0,
            width: None,
            center: [0.0; 2],
            near: 0.1,
            far: 100.0,
            shift: [0.0; 2],
        };
        settings.set_camera(camera, flat);
        assert_eq!(frame(settings), None);
    }

    /// A sea that mirrors a sky of layered clouds once in some frames, under a camera that a test
    /// places in each frame.
    struct Sea {
        scene: SceneStorage,
        renderer: CpuCulledRenderer,
        camera: Handle,
        /// The frames so far, and those of them in which the sky's time ran.
        frames: u32,
        drifted: u32,
        /// The sketch's time, and how long each frame takes, in seconds.
        time: f32,
        lasts: f32,
        /// The camera's own cloud step in the last frame.
        sky: Option<CloudFrame>,
    }

    /// The bases of the sea's clouds and the height of their bodies, in metres.
    const SEA_CLOUDS: (f32, f32) = (1000.0, 500.0);

    impl Sea {
        /// A sea whose mirror draws once in `every` frames.
        fn new(every: u32) -> Self {
            let mut scene = SceneStorage::with_capacity(1);
            let camera = scene.reserve().unwrap();
            // Turned a little to the side and down.
            scene
                .set_rotation(camera, [-0.149, 0.196, 0.030, 0.9687])
                .unwrap();
            let made = Command::create(camera, Handle::NONE, 1, flags::VISIBLE);
            scene.apply_commands(&[made], 1).unwrap();
            let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
            let settings = renderer.settings_mut();
            settings.set_camera(camera, LEVEL_LENS);
            settings.set_cloud_steps(32);
            let water = Mirror::new([0.0, 1.0, 0.0], [0.0; 3]).unwrap();
            let mirror = View::mirror(water, Some(1), None).with_target(ViewTarget {
                every,
                ..ViewTarget::default()
            });
            let mirror = settings.add_view(mirror).unwrap();
            settings
                .textures_mut()
                .create_pass(
                    mirror.index() as u32,
                    64,
                    64,
                    null3d_gpu::drawlist::format::RGBA16_FLOAT,
                )
                .unwrap();
            Self {
                scene,
                renderer,
                camera,
                frames: 0,
                drifted: 0,
                time: 0.0,
                lasts: 1.0 / 60.0,
                sky: None,
            }
        }

        /// The mirror's cloud step in the next frame, with the camera at `place` in metres, or none
        /// while the mirror waits. The sky's time runs only while the sky `drifts`.
        fn frame(&mut self, place: [f32; 3], drifts: bool) -> Option<CloudFrame> {
            self.frames += 1;
            self.drifted += u32::from(drifts);
            self.scene.begin_frame(self.frames);
            self.scene.set_position(self.camera, place).unwrap();
            self.scene.update_transforms(&JobSystem::new(0));
            let mut atmosphere = crate::physical_sky::Atmosphere {
                time: self.drifted as f32 / 60.0,
                ..Default::default()
            };
            atmosphere.clouds.on = true;
            atmosphere.clouds.count = 1;
            atmosphere.clouds.wind = 0.0;
            (
                atmosphere.clouds.layers[0].base,
                atmosphere.clouds.layers[0].thickness,
            ) = SEA_CLOUDS;
            let settings = self.renderer.settings_mut();
            settings.set_background_source(Some(Background {
                source: BackgroundSource::Atmosphere(atmosphere),
                intensity: 1.0,
                blur: 0.0,
                rotation: [0.0; 3],
                sun_visibility: 1.0,
            }));
            let (parity, scale) = (self.scene.parity(), RenderScale::FULL);
            settings.pace_views(&self.scene, parity, LEVEL_CANVAS, scale, true);
            settings.mark_shown_views();
            self.time += self.lasts;
            settings.set_clock(self.time, self.lasts, self.frames);
            self.sky = settings.cloud_frame(&self.scene, parity, LEVEL_CANVAS, scale, true);
            let [mirror, _] =
                settings.mirror_cloud_frames(&self.scene, parity, LEVEL_CANVAS, scale, true);
            mirror.expect("the mirror keeps a history").frame
        }

        /// The mirror's cloud steps over `frames` frames of a flight that starts at `from` and moves
        /// by `step` metres in each, with the camera's place in each.
        fn fly(
            &mut self,
            from: [f32; 3],
            step: [f32; 3],
            frames: u32,
        ) -> Vec<([f32; 3], CloudFrame)> {
            (0..frames)
                .filter_map(|n| {
                    let place = std::array::from_fn(|k| from[k] + step[k] * n as f32);
                    Some((place, self.frame(place, true)?))
                })
                .collect()
        }
    }

    /// A mirror that draws once in three frames finds each cloud where its last picture showed it,
    /// under a camera that flies and climbs. The mirror's march starts at the camera's own height,
    /// so a climb lowers the clouds in the mirror's directions as it does in the sky.
    #[test]
    fn a_climb_moves_a_mirrors_clouds_to_where_its_last_picture_showed_them() {
        let mut sea = Sea::new(3);
        let seen = sea.fly([0.0, 80.0, 0.0], [0.2, 0.5, -0.4], 10);
        assert_eq!(seen.len(), 4, "one frame in three draws the mirror");
        let toward = |m: &Mat4, [x, y]: [f32; 2]| -> [f32; 3] {
            let p: [f32; 4] = std::array::from_fn(|row| {
                m[row] * x + m[4 + row] * y + m[8 + row] * 0.5 + m[12 + row]
            });
            let length = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt() * p[3].signum();
            [p[0] / length, p[1] / length, p[2] / length]
        };
        // The height near the bases that a camera under the clouds sees.
        let clouds = SEA_CLOUDS.0 + 0.2 * SEA_CLOUDS.1;
        for pair in seen.windows(2) {
            let [(before, last), (place, frame)] = pair else {
                unreachable!()
            };
            assert!(frame.pace().0 > 1, "the mirror marches in turns");
            let mut skies = 0;
            for ndc in [
                [0.0, 0.0],
                [0.7, 0.4],
                [-0.8, 0.1],
                [0.4, -0.7],
                [-0.5, 0.8],
            ] {
                let d = toward(&frame.seen().0, ndc);
                if d[1] < 0.05 {
                    continue;
                }
                skies += 1;
                let far = (clouds - place[1]) / d[1];
                let then: [f32; 3] = std::array::from_fn(|k| place[k] + d[k] * far - before[k]);
                let length = (then[0] * then[0] + then[1] * then[1] + then[2] * then[2]).sqrt();
                let found = toward(&last.seen().0, frame.found(d));
                for k in 0..3 {
                    let expected = then[k] / length;
                    assert!(
                        (found[k] - expected).abs() < 1e-5,
                        "{ndc:?} at {place:?}: {found:?}, not {then:?} / {length}"
                    );
                }
            }
            assert!(skies > 2, "the mirror shows the sky at {skies} points");
        }
    }

    /// The clouds cross three frames' pixels between two pictures of a mirror that draws once in
    /// three frames, so the mirror bounds its rounds and finds its cuts by those, and not by the
    /// pixels of one frame.
    #[test]
    fn a_mirror_counts_the_pixels_that_clouds_cross_between_its_own_pictures() {
        // The turns of the first picture of a flight at `step` metres a frame, after a slow second.
        let turns = |every: u32, step: f32| {
            let mut sea = Sea::new(every);
            sea.fly([0.0, 80.0, 0.0], [step / 10.0, 0.0, 0.0], 60);
            let flight = sea.fly([step * 6.0, 80.0, 0.0], [step, 0.0, 0.0], every + 1);
            flight.last().unwrap().1.pace().0
        };
        let most = turns(1, 0.1);
        let (mut shorter, mut cut) = (false, false);
        for step in [0.5, 1.0, 2.0, 4.0, 8.0, 16.0, 32.0, 64.0, 128.0] {
            let (one, third) = (turns(1, step), turns(3, step));
            assert_eq!(third, turns(1, step * 3.0), "at {step} m a frame");
            shorter |= third > 1 && third < most && one == most;
            cut |= third == 1 && one > 1;
        }
        assert!(
            shorter,
            "no round grew shorter for the frames that the mirror waits"
        );
        assert!(
            cut,
            "no step was too long for the frames that the mirror waits"
        );
    }

    #[test]
    fn a_pass_that_takes_a_removed_ones_place_has_its_own_number() {
        let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
        let settings = renderer.settings_mut();
        let pass = View::compute(
            crate::view::Compute {
                template: 80,
                workgroup: [8, 8, 1],
                dispatch: None,
                format: null3d_gpu::drawlist::format::RGBA16_FLOAT,
                after_scene: false,
                values: [0.0; crate::effects::EFFECT_FLOATS],
                maps: crate::effects::EffectMaps::NONE,
                buffers: None,
                history: true,
                layers: 1,
                steps: 1,
                reset: 0,
                added: 0,
            },
            ViewTarget::default(),
        );
        let first = settings.add_view(pass).unwrap();
        let number = |settings: &SceneSettings, view: ViewId| {
            settings.views()[view.index()].compute_pass().unwrap().added
        };
        let before = number(settings, first);
        settings.remove_view(first);
        let second = settings.add_view(pass).unwrap();
        assert_eq!(second, first, "the same place");
        assert_ne!(number(settings, second), before);
        assert_ne!(before, 0);
    }

    /// The sky and a mirror that draws in every frame or once in three take as many turns in slow frames
    /// as in fast ones: a slow march would otherwise ask for a shorter round and stay slow.
    #[test]
    fn slow_frames_take_no_turns_from_the_sky_or_a_mirror() {
        for (every, speed) in [(1, 20.0), (1, 60.0), (3, 20.0)] {
            let turns = |lasts: f32| {
                let mut sea = Sea::new(every);
                sea.lasts = lasts;
                let flight = sea.fly([0.0, 80.0, 0.0], [speed * lasts, 0.0, 0.0], 70);
                let sky = sea.sky.expect("the camera keeps a history");
                [sky.pace().0, flight.last().unwrap().1.pace().0]
            };
            let fast = turns(1.0 / 60.0);
            assert!(fast.iter().all(|&n| n > 1), "{fast:?}");
            for lasts in [1.0 / 30.0, 0.15] {
                let slow = turns(lasts);
                assert_eq!(
                    slow, fast,
                    "{speed} m/s, once in {every}, {lasts} s a frame"
                );
            }
        }
    }

    /// The first picture of a mirror after a cut holds nothing of the sky before it, though the
    /// camera cut while the mirror waited for its turn, and though the sky's time stands.
    #[test]
    fn a_cut_leaves_nothing_of_the_old_sky_in_a_mirror() {
        for drifts in [true, false] {
            for away in [0.7e3, 5.0e3] {
                let mut sea = Sea::new(3);
                let place = |n: u32| [n as f32 * 0.3, 80.0, 0.0];
                let mut drawn = 0;
                for n in 0..62 {
                    drawn = if sea.frame(place(n), drifts).is_some() {
                        n
                    } else {
                        drawn
                    };
                }
                assert!(drawn > 57 && drawn < 61, "the mirror waits at the cut");
                let after = |n: u32| {
                    let [x, y, z] = place(n);
                    [x + away, y, z]
                };
                assert!(
                    sea.frame(after(62), drifts).is_none(),
                    "the mirror waits still"
                );
                let sky = sea.sky.expect("the camera keeps a history").pace();
                assert_eq!(sky, (1, 1.0), "the sky, {away} m, drifts: {drifts}");
                let first = sea.frame(after(63), drifts).expect("the mirror's turn");
                assert_eq!(first.pace(), (1, 1.0), "{away} m, drifts: {drifts}");
                assert!(first.marches);
            }
        }
    }

    /// The drawn pixels of a median card at which the camera's view and each of `views` start to thin
    /// their cards, for a setting of 12 pixels counted up to `most` drawn pixels to a CSS pixel.
    fn card_starts(ratio: f32, thousandths: u32, most: f32, views: Vec<View>) -> Vec<f32> {
        let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
        let settings = renderer.settings_mut();
        settings.set_level_quality(LevelQuality {
            card_pixels: 12.0,
            card_ratio: most,
            ..LevelQuality::default()
        });
        settings.set_pixel_ratio(ratio);
        settings.set_level_scale(RenderScale::from_thousandths(thousandths));
        settings.set_camera(Handle::NONE, LEVEL_LENS);
        let mut ids = vec![ViewId::CAMERA];
        ids.extend(
            views
                .into_iter()
                .map(|view| settings.add_view(view).unwrap()),
        );
        ids.into_iter()
            .map(|id| {
                let rule = settings.level_view(id, LEVEL_CANVAS);
                // At a threshold of one pixel, the factor is half of the view's rows.
                rule.factor / rule.cards
            })
            .collect()
    }

    #[test]
    fn leaf_cards_count_css_pixels_up_to_the_settings_ratio() {
        for (ratio, scale, most, pixels) in [
            // A plain screen, and one of fewer pixels than CSS pixels, count drawn pixels.
            (1.0, 1000, 2.0, 12.0),
            (0.5, 1000, 2.0, 12.0),
            (1.5, 1000, 2.0, 18.0),
            (2.0, 1000, 2.0, 24.0),
            (3.0, 1000, 2.0, 24.0),
            // The render scale takes the density down again, and never under a plain screen's.
            (2.0, 750, 2.0, 18.0),
            (2.0, 500, 2.0, 12.0),
            (2.0, 250, 2.0, 12.0),
            // A ratio of 1 counts drawn pixels on every screen.
            (3.0, 1000, 1.0, 12.0),
        ] {
            let start = card_starts(ratio, scale, most, vec![])[0];
            assert!(
                (start - pixels).abs() < 1e-3,
                "a ratio of {ratio} at {scale} up to {most}: {start}"
            );
        }
    }

    #[test]
    fn a_mirror_counts_the_canvass_density_and_a_fixed_target_its_own_texels() {
        let floor = Mirror::new([0.0, 1.0, 0.0], [0.0; 3]).unwrap();
        let own = |target| View::new(Handle::NONE, LEVEL_LENS, u32::MAX).with_target(target);
        let views = vec![
            View::mirror(floor, None, None).with_target(share(1)),
            own(share(1)),
            own(sized(256, 1600)),
        ];
        let starts = card_starts(2.0, 1000, 2.0, views);
        assert_eq!(starts, [24.0, 24.0, 24.0, 12.0]);
    }

    #[test]
    fn a_cascade_thins_cards_as_the_dense_camera_does() {
        let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
        let settings = renderer.settings_mut();
        settings.set_level_quality(LevelQuality {
            card_pixels: 12.0,
            card_ratio: 2.0,
            ..LevelQuality::default()
        });
        settings.set_pixel_ratio(2.0);
        settings.set_camera(Handle::NONE, LEVEL_LENS);
        let camera = settings.level_view(ViewId::CAMERA, LEVEL_CANVAS);
        let lens = LightLens::Parallel { texel: 0.02 };
        let cascade = settings.shadow_level_view(LEVEL_CANVAS, lens, false);
        assert_eq!(cascade.cards, camera.cards);
        assert_eq!(cascade.cards, 400.0 / (2.0 * 24.0));
    }

    /// While the pipelines of measured fades build, a raised threshold holds in a mirror as in the
    /// camera's view, each in its own pixels.
    #[test]
    fn a_mirror_holds_a_governed_threshold_as_the_cameras_view_does() {
        let floor = Mirror::new([0.0, 1.0, 0.0], [0.0; 3]).unwrap();
        let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
        let settings = renderer.settings_mut();
        settings.set_level_quality(LevelQuality {
            threshold: 4.0,
            governed: true,
            ..LevelQuality::default()
        });
        settings.set_level_scale(RenderScale::FULL);
        settings.set_camera(Handle::NONE, LEVEL_LENS);
        let mirror = View::mirror(floor, None, None).with_target(share(1));
        let mirror = settings.add_view(mirror).unwrap();
        for (view, rows) in [(ViewId::CAMERA, 400.0), (mirror, 200.0)] {
            let rule = settings.level_view(view, LEVEL_CANVAS);
            assert_eq!((rule.factor * 2.0 * MEASURED_FADE_FROM).round(), rows);
        }
    }

    /// A full-screen pass of a view, such as a compute pass's fragment form on WebGL2, keeps its
    /// template from release: the pass draws with the pipeline the cache gave it, so a rebuild
    /// that released the template would destroy a pipeline that the same frame draws.
    #[test]
    fn a_views_fullscreen_pass_keeps_its_template() {
        let template = template::CUSTOM_FIRST + 3;
        let pass = Fullscreen {
            template,
            fallback: true,
            format: 0,
            history: false,
            layers: 1,
            steps: 1,
            reset: 0,
            source: PassSource::None,
            depth: false,
            values: [0.0; EFFECT_FLOATS],
            maps: EffectMaps::default(),
        };
        let views = [View::fullscreen(pass, ViewTarget::default())];
        assert!(SceneSettings::a_view_draws_template(&views, template));
        assert!(
            !SceneSettings::a_view_draws_template(&views, template + 1),
            "a template that no pass draws is released"
        );
    }

    /// The debug switches force their values in the rows that the GPU reads, and leave the
    /// core's rows as the sketch set them.
    #[test]
    fn the_row_switches_force_their_values_in_the_uploaded_rows_alone() {
        use crate::debug_view::row_switch;
        let mut rows = vec![0.0; MATERIAL_FLOATS * 2];
        rows[param::LIGHT_MAP_INTENSITY] = 0.75;
        rows[MATERIAL_FLOATS + param::LIGHT_MAP_INTENSITY] = 2.0;
        let uploaded = |switches: RowSwitches, rows: &[f32]| {
            let mut list = DrawList::with_capacity(256);
            let mut arena = UploadArena::default();
            arena.begin_frame().unwrap();
            let table = MaterialStorage::Buffer {
                table: 7,
                values: 8,
            };
            let mut copy = Vec::new();
            write_material_rows(&mut list, &mut arena, table, 3, rows, (switches, &mut copy))
                .unwrap();
            arena.bytes()[..rows.len() * 4]
                .as_chunks::<4>()
                .0
                .iter()
                .map(|bytes| f32::from_le_bytes(*bytes))
                .collect::<Vec<_>>()
        };
        assert_eq!(uploaded(RowSwitches::default(), &rows), rows);
        let switched = uploaded(RowSwitches::from_code(row_switch::NO_LIGHT_MAPS), &rows);
        assert_eq!(switched[param::LIGHT_MAP_INTENSITY], 0.0);
        assert_eq!(switched[MATERIAL_FLOATS + param::LIGHT_MAP_INTENSITY], 0.0);
        assert_eq!(rows[MATERIAL_FLOATS + param::LIGHT_MAP_INTENSITY], 2.0);
    }

    /// A failed frame's copies never replay, so its large blocks do not wait out their frames.
    #[test]
    fn an_upload_arena_gives_its_blocks_back_when_told() {
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        arena.push(&vec![1u8; 2 * UPLOAD_BLOCK]).unwrap();
        arena.give_back();
        assert!(arena.blocks.is_empty());
        arena.begin_frame().unwrap();
        assert_eq!(arena.push(&[1u8; 16]).unwrap().1, 16);
    }

    /// A frame that fails keeps none of its copies' blocks, so the frame that records next starts
    /// from empty memory however large the failed frame's copies were.
    #[test]
    fn a_failed_frame_keeps_no_upload_blocks() {
        let mut lists = ParityLists::new(16, 64);
        let (list, mut arena) = lists.take(0).unwrap();
        arena.begin_frame().unwrap();
        arena.push(&vec![1u8; 2 * UPLOAD_BLOCK]).unwrap();
        let marks = StillMarks {
            settled: false,
            words: &[],
            weight_at: None,
        };
        let result = lists.restore(
            0,
            list,
            arena,
            marks,
            Err(RecordError::OutOfMemory { bytes: 1 }),
            HaltFigures::default(),
        );
        assert!(result.is_err());
        assert!(
            lists.arenas[0].blocks.is_empty(),
            "the failed frame kept the blocks of copies that never replay"
        );
        lists.arenas[0].begin_frame().unwrap();
        assert_eq!(
            lists.arenas[0]
                .push(&vec![1u8; 2 * UPLOAD_BLOCK])
                .unwrap()
                .1,
            (2 * UPLOAD_BLOCK) as u32
        );
    }

    /// A copy that the heap cannot hold is reported as an error, and the core does not trap.
    #[test]
    fn an_upload_arena_reports_a_copy_that_the_heap_cannot_hold() {
        let mut arena = UploadArena::default();
        assert!(matches!(
            arena.make_room(usize::MAX / 2),
            Err(RecordError::OutOfMemory { bytes: u32::MAX })
        ));
        arena.begin_frame().unwrap();
        arena.push(&[7u8; 300]).expect("the arena still works");
    }

    /// Copies stay where they are as the arena takes more blocks, and a frame needs no long block.
    #[test]
    fn an_upload_arena_keeps_its_copies_in_place_across_blocks() {
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        let small = vec![1u8; 1000];
        let (first, _) = arena.push(&small).unwrap();
        let large = vec![2u8; UPLOAD_BLOCK * 3];
        let (second, bytes) = arena.push(&large).unwrap();
        assert_eq!(bytes as usize, large.len());
        let (third, _) = arena.push(&small).unwrap();
        assert_ne!(first, second);
        assert_ne!(second, third);
        assert_eq!(arena.len(), UPLOAD_BLOCK * 3 + 2000);
        // The same address holds the first copy after later pushes.
        assert_eq!(arena.blocks[0][0], 1);
    }

    /// Large blocks go back to the heap after frames with no large copy, and one that goes on being
    /// used stays, so a steady frame takes none anew.
    #[test]
    fn an_upload_arena_gives_back_large_blocks_that_frames_leave_empty() {
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        let large = vec![2u8; UPLOAD_BLOCK * 3];
        for _ in 0..2 * IDLE_BLOCK_FRAMES {
            arena.push(&large).unwrap();
            arena.begin_frame().unwrap();
        }
        assert!(
            arena
                .blocks
                .iter()
                .any(|block| block.capacity() >= large.len())
        );
        for _ in 0..=IDLE_BLOCK_FRAMES {
            arena.push(&[1u8; 100]).unwrap();
            arena.begin_frame().unwrap();
        }
        assert!(
            arena
                .blocks
                .iter()
                .all(|block| block.capacity() <= UPLOAD_BLOCK)
        );
    }

    /// Frames that make the same large copies at sizes that change a little from frame to frame,
    /// as a large blended batch's sorted rows do while the camera moves, keep a bounded room: the
    /// arena reuses its large blocks rather than adding one for each new size.
    #[test]
    fn an_upload_arena_keeps_bounded_room_for_large_copies_whose_sizes_change() {
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        let mut most = 0;
        for frame in 0u32..200 {
            // Two large copies whose sizes wander over a few percent, in an order that changes.
            let wobble = |seed: u32| {
                let hash = (frame ^ seed).wrapping_mul(0x9E37_79B1).rotate_left(13);
                (hash % 1024) as usize * 64
            };
            let rows = 5 * UPLOAD_BLOCK + wobble(0x51);
            let changed = 3 * UPLOAD_BLOCK + wobble(0xA7);
            let sizes = if frame % 3 == 0 {
                [changed, rows]
            } else {
                [rows, changed]
            };
            for size in sizes {
                arena.push_zeroed(size).unwrap();
                arena.push(&[1u8; 600]).unwrap();
            }
            most = most.max(arena.len());
            arena.begin_frame().unwrap();
        }
        let reserved = arena.memory_use().reserved as usize;
        assert!(
            reserved <= most * 3 / 2,
            "{reserved} bytes reserved for frames of at most {most}"
        );
    }

    /// The buffer bytes that a list's writes put in place, read back from the arena's blocks.
    fn written(list: &DrawList, arena: &UploadArena, size: usize) -> Vec<u8> {
        let mut out = vec![0u8; size];
        for command in null3d_gpu::drawlist::decode(list.words()) {
            let command = command.unwrap();
            assert_eq!(command.op, Op::WriteBuffer);
            let &[_, offset, at, len] = command.operands else {
                panic!("a write has four operands");
            };
            let block = arena
                .blocks
                .iter()
                .find(|block| {
                    let start = address(block);
                    (start..start + block.len() as u32).contains(&at)
                })
                .expect("each write reads from one block");
            let start = (at - address(block)) as usize;
            let len = (len as usize).min(size - offset as usize);
            out[offset as usize..][..len].copy_from_slice(&block[start..start + len]);
        }
        out
    }

    /// A write far longer than a block lands whole and in order, from pieces that each lie in one
    /// ordinary block, so the frame never asks the heap for a long free run.
    #[test]
    fn a_long_buffer_write_lands_whole_from_pieces_in_ordinary_blocks() {
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        arena.push(&[9u8; 1000]).unwrap();
        let bytes: Vec<u8> = (0..5 * UPLOAD_BLOCK + 1234)
            .map(|i| (i * 7 + i / 251) as u8)
            .collect();
        // Runs of uneven lengths, as a mesh page's blocks give them.
        let runs = bytes.chunks(UPLOAD_BLOCK / 3 + 17);
        let mut list = DrawList::with_capacity(64);
        arena
            .write_buffer_runs(&mut list, 5, 64, bytes.len(), runs)
            .unwrap();
        assert!(
            arena
                .blocks
                .iter()
                .all(|block| block.capacity() <= UPLOAD_BLOCK)
        );
        let mut wanted = vec![0u8; 64];
        wanted.extend_from_slice(&bytes);
        assert_eq!(written(&list, &arena, wanted.len())[64..], wanted[64..]);
        // The first piece fills the rest of the block that the earlier copy began.
        let pieces = null3d_gpu::drawlist::decode(list.words()).count();
        assert!(
            pieces <= bytes.len().div_ceil(UPLOAD_BLOCK) + 1,
            "{pieces} writes"
        );
    }

    /// A short write stays one write.
    #[test]
    fn a_short_buffer_write_stays_one_write() {
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        let mut list = DrawList::with_capacity(16);
        arena
            .write_buffer(&mut list, 3, 0, &[1, 2, 3, 4, 5, 6])
            .unwrap();
        assert_eq!(null3d_gpu::drawlist::decode(list.words()).count(), 1);
        assert_eq!(written(&list, &arena, 6), [1, 2, 3, 4, 5, 6]);
    }

    /// The ordinary blocks that one large upload took go back after frames that need fewer, so a
    /// one-time upload leaves no room standing.
    #[test]
    fn an_upload_arena_gives_back_ordinary_blocks_that_frames_no_longer_fill() {
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        let mut list = DrawList::with_capacity(64);
        arena
            .write_buffer(&mut list, 1, 0, &vec![3u8; 20 * UPLOAD_BLOCK])
            .unwrap();
        assert!(arena.blocks.len() >= 20);
        for _ in 0..2 * IDLE_BLOCK_FRAMES {
            arena.begin_frame().unwrap();
            arena.push(&[1u8; 100]).unwrap();
        }
        assert_eq!(arena.blocks.len(), 1);
    }

    /// The room of one large upload goes back while every later frame still makes a large copy, as a
    /// scene with a large sorted batch does.
    #[test]
    fn an_upload_arena_gives_room_back_while_large_copies_go_on() {
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        let mut list = DrawList::with_capacity(64);
        arena
            .write_buffer(&mut list, 1, 0, &vec![3u8; 20 * UPLOAD_BLOCK])
            .unwrap();
        let large = vec![2u8; 3 * UPLOAD_BLOCK];
        for _ in 0..=IDLE_BLOCK_FRAMES {
            arena.begin_frame().unwrap();
            arena.push(&[1u8; 100]).unwrap();
            arena.push(&large).unwrap();
        }
        let reserved = arena.memory_use().reserved as usize;
        assert!(
            reserved <= 6 * UPLOAD_BLOCK,
            "{reserved} bytes stay for copies of {}",
            large.len() + 100
        );
    }

    /// Large copies at any steady pace up to the longest wait soon keep their room, so no scene
    /// frees and takes the same room every few seconds.
    #[test]
    fn an_upload_arena_settles_for_large_copies_at_any_steady_pace() {
        let large = vec![2u8; 3 * UPLOAD_BLOCK];
        for pace in [1, 7, IDLE_BLOCK_FRAMES + 1, 100, 500, IDLE_BLOCK_FRAMES_MAX] {
            let mut arena = UploadArena::default();
            let mut given_back = 0;
            for frame in 0..12 * pace {
                arena.begin_frame().unwrap();
                arena.push(&[1u8; 100]).unwrap();
                let blocks = arena.blocks.len();
                if frame % pace == 0 {
                    arena.push(&large).unwrap();
                    // The first copy of all takes its block too.
                    given_back += u32::from(arena.blocks.len() > blocks);
                }
            }
            assert!(given_back <= 7, "a pace of {pace}: {given_back} new blocks");
        }
    }

    /// Room that goes back and is needed again soon after makes the arena wait twice as long before
    /// it gives the room back again, so large copies at a steady pace stop freeing and taking it.
    #[test]
    fn an_upload_arena_waits_longer_when_room_it_gave_back_is_needed_again() {
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        let large = vec![2u8; UPLOAD_BLOCK * 3];
        let holds_large = |arena: &UploadArena| {
            arena
                .blocks
                .iter()
                .any(|block| block.capacity() > UPLOAD_BLOCK)
        };
        // A large copy every few frames past the first wait: the room goes back after the first
        // copy, and the second copy, which needs it again, doubles the wait.
        let pace = IDLE_BLOCK_FRAMES + 5;
        arena.push(&large).unwrap();
        for _ in 0..pace {
            arena.begin_frame().unwrap();
        }
        assert!(!holds_large(&arena));
        arena.push(&large).unwrap();
        for _ in 0..pace {
            arena.begin_frame().unwrap();
            assert!(
                holds_large(&arena),
                "the room stays through the longer wait"
            );
        }
        arena.push(&large).unwrap();
        // With no more large copies, the room still goes back after the longer wait.
        for _ in 0..=2 * IDLE_BLOCK_FRAMES {
            arena.begin_frame().unwrap();
        }
        assert!(!holds_large(&arena));
    }

    #[test]
    fn the_upload_arenas_register_their_room_and_the_most_a_frame_filled() {
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        arena.push(&[7u8; 300]).expect("room for the first frame");
        let first = arena.memory_use();
        assert!(first.reserved >= 1024, "{} bytes reserved", first.reserved);
        assert_eq!(first.used, 300);
        // The next reset records what the frame before it filled.
        arena.begin_frame().unwrap();
        arena.push(&[7u8; 100]).expect("room for the second frame");
        let second = arena.memory_use();
        assert_eq!(second.peak, 300);
        assert_eq!(second.used, 100);
    }

    /// The writes of new meshes read the pages' own memory, so a mesh that moves within its page
    /// before the frame is drawn moves in a copy, and the bytes that the frame reads stay.
    #[test]
    fn a_page_keeps_the_memory_that_a_frame_uploads_from() {
        let mut meshes = MeshStorage::new(crate::meshes::Packing::SharedBuffers);
        let mesh = crate::geometry::box_geometry(1.0, 1.0, 1.0, [1, 1, 1]).unwrap();
        let first = meshes.add(&mesh).unwrap();
        meshes.add(&mesh).unwrap();
        let blocks = |meshes: &MeshStorage| {
            let page = &meshes.pages()[0];
            let vertices = page.vertices.slices(0..page.vertices.len()).next().unwrap();
            let indices = page.indices.slices(0..page.indices.len()).next().unwrap();
            (vertices.as_ptr(), indices.as_ptr())
        };
        let before = blocks(&meshes);
        let mut list = DrawList::with_capacity(256);
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        MeshBuffers::new(1)
            .upload(&mut list, &mut arena, meshes.pages_mut(), 1)
            .unwrap();
        assert_eq!(blocks(&meshes), before, "an upload moves nothing");
        meshes.remove(&[first]);
        let after = blocks(&meshes);
        assert_ne!(after.0, before.0, "the vertices moved in a copy");
        assert_ne!(after.1, before.1, "the indices moved in a copy");
    }

    /// A halted builder retries only on a changed scene, a row drop, or a forecast below both the
    /// forecast that failed and the bound it reached. A forecast that holds level never retries,
    /// so a page cannot grind by re-creating its GPU objects every frame.
    #[test]
    fn a_halted_builder_retries_only_on_a_change_or_a_further_fall() {
        let mut lists = ParityLists::new(16, 64);
        lists.halted = Some(RecordError::OutOfMemory { bytes: 1 });
        lists.halted_bound = 1_000;
        lists.halted_forecast = 900;
        lists.halted_sources = 10;
        // The same load and forecast: the builder keeps the error.
        assert!(!lists.can_retry(900, 10, false));
        // Below the bound the frame reached but not below its forecast: no retry, since the frame
        // would reach the same bound again.
        assert!(!lists.can_retry(950, 10, false));
        // A further fall below both retries.
        assert!(lists.can_retry(800, 10, false));
        // A row drop retries even when the forecast holds, which is the WebGL2 builder's case.
        assert!(lists.can_retry(900, 5, false));
        // A row rise does not, nor a level row count with a level forecast.
        assert!(!lists.can_retry(900, 15, false));
        // A changed scene retries whatever the figures.
        assert!(lists.can_retry(900, 10, true));
    }

    /// A buffer that no bind group reads follows the device's largest buffer: the portable buffer
    /// limit where the storage binding is smaller, and the binding where that is larger. A path
    /// that binds no storage buffer takes the portable limit alone.
    #[test]
    fn a_buffer_that_no_group_binds_grows_to_the_device_s_largest_buffer() {
        let portable = MAX_BUFFER_BYTES as u32;
        // A device whose largest storage binding is half the portable buffer limit still holds a
        // buffer of the full portable size, and a path without storage bindings holds that size.
        assert_eq!(unbound_buffer_bytes(Some(portable / 2)), portable);
        assert_eq!(unbound_buffer_bytes(None), portable);
        // A device with a larger binding holds a buffer up to that binding.
        let large = portable + 1024 * 1024;
        assert_eq!(unbound_buffer_bytes(Some(large)), large);
        // A buffer grows with room within its limit, and a need past the limit fails, naming it.
        assert_eq!(grown_size_within(portable, portable), Ok(portable));
        assert_eq!(
            grown_size_within(large + 1, large),
            Err(RecordError::BufferFull { bytes: large })
        );
    }

    /// A custom material with its own shadow caster builds, as a card's WGSL gives it.
    fn card_shading() -> Shading {
        Shading::Custom(crate::materials::CustomShading {
            template: template::CUSTOM_FIRST,
            attributes: vertex::UV0,
            base_color: true,
            textures: 0,
            transmission: false,
            row_values: true,
            caster: true,
            object_ids: false,
            shapes_depth: false,
        })
    }

    #[test]
    fn a_custom_material_keeps_its_vertices_only_without_an_offset_or_a_shader_of_its_own() {
        let mut table = MaterialTable::with_capacity(8);
        let mut depth_of = |shading, features| {
            let id = table.create(shading, features, [1.0; 4]).expect("material") + 1;
            custom_depth(&table, id)
        };
        let keeps = CustomDepth {
            cuts_mask: false,
            keeps_vertices: true,
        };
        assert_eq!(depth_of(card_shading(), 0), keeps);
        assert_eq!(
            depth_of(card_shading(), feature::CASTER_COVERAGE),
            CustomDepth {
                cuts_mask: true,
                ..keeps
            }
        );
        let catcher = feature::CASTER_COVERAGE | feature::SHADOW_CATCHER;
        assert_eq!(depth_of(card_shading(), catcher), keeps);
        // A vertex offset moves the vertices, and a whole shader of the sketch's places them.
        let nothing = CustomDepth::default();
        assert_eq!(depth_of(card_shading(), feature::MOVING_VERTICES), nothing);
        let Shading::Custom(card) = card_shading() else {
            unreachable!("a card is a custom material");
        };
        let whole = Shading::Custom(crate::materials::CustomShading {
            row_values: false,
            ..card
        });
        assert_eq!(depth_of(whole, 0), nothing);
        // The engine's own materials and no material at all have no WGSL that says anything.
        assert_eq!(depth_of(Shading::Lit, 0), nothing);
        assert_eq!(custom_depth(&table, 0), nothing);
    }

    #[test]
    fn a_still_caster_holds_the_far_cascades_while_a_moving_one_keeps_them_drawing() {
        let mut table = MaterialTable::with_capacity(4);
        let moving = table
            .create(card_shading(), feature::MOVING_VERTICES, [1.0; 4])
            .expect("a moving card")
            + 1;
        let still = table
            .create(
                card_shading(),
                feature::MOVING_VERTICES | feature::STILL_CASTER,
                [1.0; 4],
            )
            .expect("a still card")
            + 1;
        // A card that declares no vertex offset moves no vertex, so nothing draws a far cascade
        // again for it, whatever the light does.
        let fixed = table
            .create(card_shading(), feature::STILL_CASTER, [1.0; 4])
            .expect("a fixed card")
            + 1;
        assert!(sways(&table, moving) && !casts_still(&table, moving));
        assert!(sways(&table, still) && casts_still(&table, still));
        assert!(!sways(&table, fixed) && casts_still(&table, fixed));
        // Each of them casts with its own builds, which test the coverage that its WGSL declares.
        assert!(casts_its_own_way(&table, moving));
        assert!(casts_its_own_way(&table, still));
        assert!(casts_its_own_way(&table, fixed));
        assert!(!sways(&table, 0) && !casts_still(&table, 0));
    }

    /// A pair of drawings that differ only in their template: a textured mesh keeps its maps'
    /// group when a probe lights it, and a plain lit pair reads none.
    #[test]
    fn the_maps_group_reaches_every_template_that_reads_a_material_s_map() {
        for maps in [
            template::INSTANCED_STANDARD_MAPS,
            template::DECAL_MAPS,
            template::CUSTOM_FIRST,
        ] {
            assert!(reads_material_maps(maps), "template {maps}");
        }
        for plain in [
            template::INSTANCED_LIT,
            template::DECAL,
            template::INSTANCED_UNLIT,
        ] {
            assert!(!reads_material_maps(plain), "template {plain}");
        }
    }

    #[test]
    fn drawn_rows_trim_the_rows_that_draw_nowhere() {
        let drawn = [false, true, false, true, false, false];
        let rows = |start, count| drawn_rows(|slot| drawn[slot], drawn.len(), start, count);
        assert_eq!(rows(0, 6), Some((1, 3)));
        assert_eq!(rows(2, 2), Some((3, 1)));
        assert_eq!(rows(4, 2), None);
        assert_eq!(rows(5, 9), None);
        assert_eq!(rows(1, 0), None);
    }

    #[test]
    fn joined_rows_merge_runs_that_lie_close_together() {
        assert_eq!(joined_rows((10, 5), 15, 3), Some((10, 8)));
        assert_eq!(joined_rows((10, 5), 12, 1), Some((10, 5)));
        assert_eq!(
            joined_rows((10, 5), 15 + MERGE_GAP_ROWS, 2),
            Some((10, 7 + MERGE_GAP_ROWS))
        );
        assert_eq!(joined_rows((10, 5), 16 + MERGE_GAP_ROWS, 2), None);
        assert_eq!(joined_rows((10, 5), 9, 3), None);
    }

    /// Every operand in its place: the id, each axis's addressing, the three filters, the two ends
    /// of the levels, the comparison and the anisotropy.
    #[test]
    fn a_clamped_sampler_names_its_filters_levels_and_comparison() {
        use null3d_gpu::drawlist::{compare, decode};
        let mut list = DrawList::with_capacity(16);
        clamp_sampler(
            &mut list,
            7,
            address::REPEAT,
            LINEAR_MIPMAP,
            32.0,
            compare::GREATER_EQUAL,
        )
        .unwrap();
        let command = decode(list.words()).next().unwrap().unwrap();
        assert_eq!(command.op, Op::CreateSampler);
        assert_eq!(
            command.operands,
            [
                7,
                address::REPEAT,
                address::CLAMP_TO_EDGE,
                address::CLAMP_TO_EDGE,
                filter::LINEAR,
                filter::LINEAR,
                filter::LINEAR,
                0f32.to_bits(),
                32f32.to_bits(),
                compare::GREATER_EQUAL,
                1,
            ]
        );
    }
    #[test]
    fn the_lookup_routes_only_while_the_blur_has_no_taps_and_the_surface_scatters() {
        assert!(lookup_allowed(0, false, true, true, 0, 0));
        assert!(
            !lookup_allowed(17, false, true, true, 0, 0),
            "blur taps keep the ordinary build"
        );
        assert!(
            !lookup_allowed(25, false, true, true, 0, 0),
            "Ultra taps keep the ordinary build"
        );
        assert!(!lookup_allowed(0, true, true, true, 0, 0), "debug views");
        assert!(
            !lookup_allowed(0, false, false, true, 0, 0),
            "a frame with no scattering material"
        );
        assert!(
            !lookup_allowed(0, false, true, false, 0, 0),
            "a surface that does not scatter"
        );
        assert!(!lookup_allowed(
            0,
            false,
            true,
            true,
            permutation::TRANSMISSION,
            0
        ));
        assert!(!lookup_allowed(
            0,
            false,
            true,
            true,
            permutation::ROW_VALUES,
            0
        ));
        assert!(!lookup_allowed(
            0,
            false,
            true,
            true,
            0,
            state_flags::BLEND_NORMAL
        ));
    }
}
