//! The sources of the transparent pass, which both frame builders share: the scene objects and
//! the batch rows whose material blends or lets light through. They leave the opaque buckets,
//! and each frame the job workers cull them and sort them back to front for each view (see
//! [`null3d_core::depth_sort`]).
//!
//! The decal pass has a layout of its own ([`SortedLayout::decals`]), of the objects and rows
//! whose material is a decal's. They sort by render order alone, and keep the order of their
//! runs, which follows the scene's slots, so overlapping decals never trade places as the camera
//! moves. Each decal receives shadows wherever the frame draws them.
//!
//! The decal pass's redraw has one more ([`SortedLayout::redraws`]): every opaque pair, of which a
//! frame draws only the objects on the layers that decals skip, nearest first, again over their
//! own pixels after the decals. Its pipelines pass where the depth equals the object's own and
//! write none.
//!
//! # Buckets
//!
//! A sorted bucket is one pipeline, map group, mesh, material and data texture, as an opaque
//! bucket is. It holds no slice of its own: a frame's sort decides where its rows go.
//!
//! # Each frame
//!
//! [`SortedLayout::gather`] copies the spheres, cells, layer masks and render orders of the
//! blended scene objects into arrays of their own, once per frame. Culling then reads as many
//! spheres as there are blended objects, not the whole scene. The rows of a batch whose material
//! blends are culled in place, and have render order 0. [`SortedLayout::sort`] culls and sorts the
//! rows for one view, then groups them into draws: runs of neighbors in the sorted order that share
//! a bucket. Each such run draws with one instanced draw per part of its bucket's mesh, so a batch
//! of blended rows alone in its view draws in one draw per part, whatever its order.
//!
//! # Memory
//!
//! The layout reserves every per-frame list when the scene's structure changes, and each view's
//! output when the view first sorts after that, so a frame's sort allocates nothing.

use std::collections::TryReserveError;

use null3d_core::cells::{CELL_SHIFT, ORIGIN_CELL};
use null3d_core::culling::{
    BY_ROW, CULL_CHUNK, CullRun, CullSet, CullView, ROW_CELLS, SetLayers, SetOrder,
};
use null3d_core::depth_sort::{DepthSorted, SortSet, cull_and_sort, split_item};
use null3d_core::handle::Handle;
use null3d_core::instances::{BatchTable, InstanceBatch};
use null3d_core::jobs::JobSystem;
use null3d_core::occlusion::OcclusionBuffer;
use null3d_core::scene::{SceneStorage, flags};
use null3d_core::world::SphereArrays;
use null3d_gpu::drawlist::{permutation, state_flags, template};

use crate::frame::{
    BatchBucketKeys, CellOffsets, KeyCounts, RowMirror, RunCells, SceneSettings, batch_row_mirror,
    bucket_of, collect_bucket_keys, mark_mirrored, push_runs,
};
use crate::materials::{decal_mode, feature};
use crate::pipelines::{DrawKey, PassTargets, PipelineCache};
use crate::view::{ViewFrame, ViewId};

/// What makes a sorted bucket: what the mesh and material ask of their pipeline, the bind group of
/// the material's map, the vertex page of the mesh's first part, the engine mesh and material ids,
/// and the data texture of the rows, which only the WebGL2 builder tells apart.
type SortedKey = crate::frame::BucketKey;

/// A sentinel for a scene slot or batch that the transparent pass does not draw.
const NOT_SORTED: u32 = u32::MAX;
/// The bit of a sorted bucket's group that marks a skinned object's bucket of its own, whose slot
/// the bits below hold.
const SKINNED_GROUP: u32 = 1 << 31;
/// The bit of a sorted bucket's group that marks a particle system's bucket of its own, whose id
/// the bits below hold.
const PARTICLE_GROUP: u32 = 1 << 30;
/// The bit of a sorted bucket's group that marks a vertex draw's bucket, whose id the bits below
/// hold: an object that makes its vertices from a vertex count alone (see [`crate::vertex_draws`]).
const VERTEX_DRAW_GROUP: u32 = 1 << 29;
/// The bits of a group that mark a bucket of its own, which the bits below them give its id.
const OWN_BUCKET_BITS: u32 = SKINNED_GROUP | PARTICLE_GROUP | VERTEX_DRAW_GROUP;

/// One sorted bucket.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SortedBucket {
    /// The id of its render pipeline.
    pub(crate) pipeline: u32,
    /// The id of the pipeline that draws its back faces before [`SortedBucket::pipeline`] draws
    /// its front faces, or 0 for a bucket that draws in one draw (see [`SortedBucket::passes`]).
    pub(crate) back: u32,
    /// The id of the pipeline that draws its rows once more after the bucket's other passes, or 0
    /// for a bucket that draws them once: a stain decal's gloss pass, after the tint pass of
    /// [`SortedBucket::pipeline`] (decision record D-543).
    pub(crate) gloss: u32,
    /// The bind group of its material's map, or 0 for a pipeline that reads none.
    pub(crate) textures: u32,
    /// True when its pipelines draw lines, from each part's edge list.
    pub(crate) lines: bool,
    /// The engine mesh id, which gives the parts it draws.
    pub(crate) mesh: u32,
    /// The engine material id.
    pub(crate) material: u32,
    /// The data texture its rows come from, where the builder has several, or a skinned object's
    /// slot with [`SKINNED_GROUP`].
    pub(crate) group: u32,
    /// The id of the pipeline that draws its rows in the camera's weighted layer (see
    /// [`crate::weighted`]), or 0 for a bucket whose material does not take the weighted blending.
    pub(crate) weighted: u32,
    /// The id of the pipeline that writes its rows into the moment layer's moment store (see
    /// [`crate::moment`]), or 0 for a bucket that the layer does not draw.
    pub(crate) moment: u32,
    /// The id of the pipeline that draws its rows again into the moment layer's colour sum.
    pub(crate) moment_colour: u32,
    /// The id of the pipeline that draws its rows in the camera's one-sample layer (see
    /// [`crate::single_layer`]), or 0 for a bucket that the layer does not draw.
    pub(crate) single: u32,
    /// The id of the pipeline that draws its back faces in the one-sample layer before
    /// [`SortedBucket::single`] draws its front faces, or 0 for a bucket that draws there once.
    pub(crate) single_back: u32,
    /// True when its material reads the copy of the scene's depth, which its draws bind.
    pub(crate) scene_depth: bool,
    /// True when its pipelines let light through, reading the copy of the camera's opaque color.
    pub(crate) transmits: bool,
}

impl SortedBucket {
    /// The scene slot of the skinned object whose bucket this is, or `None` for a bucket that
    /// draws no skinned object.
    pub(crate) fn skinned_slot(&self) -> Option<u32> {
        (self.group & SKINNED_GROUP != 0).then_some(self.group & !SKINNED_GROUP)
    }

    /// The id of the particle system whose bucket this is, or `None` for a bucket of meshes.
    pub(crate) fn particle_system(&self) -> Option<u32> {
        (self.group & OWN_BUCKET_BITS == PARTICLE_GROUP).then_some(self.group & !OWN_BUCKET_BITS)
    }

    /// The id of the vertex draw whose bucket this is, or `None` for another bucket.
    pub(crate) fn vertex_draw(&self) -> Option<u32> {
        (self.group & OWN_BUCKET_BITS == VERTEX_DRAW_GROUP).then_some(self.group & !OWN_BUCKET_BITS)
    }
}

/// How a scene object draws in the transparent pass by its skinning, as a builder's `skin`
/// function gives it for the pipeline of the object's pair.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SkinnedPipeline {
    /// The object is not skinned, and draws with its pair's pipeline.
    NotSkinned,
    /// The object is skinned, and draws from a bucket of its own with this pipeline.
    Drawn(DrawKey),
    /// The object is skinned, and draws nothing until this pipeline is built, with the others that
    /// skin and draw skinned objects (see [`crate::skinning::SkinnedGate`]).
    Waiting(DrawKey),
}

/// A batch whose material blends: its handle, its bucket, the place of its first row in the
/// builder's data, where it has one, and the version of its rows that the last gather saw.
#[derive(Clone, Copy, Debug)]
struct SortedBatch {
    id: Handle,
    bucket: u32,
    /// True when the batch holds rows of both signs and its buckets differ by row.
    mixed: bool,
    /// The place in `batch_buckets` of the batch's first row's bucket, or `u32::MAX` when its
    /// rows share `bucket`.
    table_base: u32,
    base: u32,
    version: u32,
}

/// What the sorted buckets need the camera's view to draw beside its transparent pass.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct SortedNeeds {
    /// The weighted layer: some bucket's material takes the weighted blending, and the builder
    /// asked for the layer's pipelines.
    pub(crate) weighted: bool,
    /// The moment layer: some bucket has its pipelines.
    pub(crate) moment: bool,
    /// The one-sample layer: some bucket has its pipelines.
    pub(crate) single: bool,
    /// The copy of the camera's opaque depth: some bucket's material reads it. A material that no
    /// blended object takes needs none.
    pub(crate) scene_depth: bool,
}

/// Which of a view's sorted rows a pass draws.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SortedRows {
    /// Every row, back to front, each bucket with its own pipeline: a view's transparent pass
    /// while the camera draws no layer of its own.
    All,
    /// The rows of the buckets that no layer of the frame draws, back to front: the camera's
    /// transparent pass while it draws a layer, or while its copy of the opaque color does not
    /// draw. `blended` leaves out the buckets of the weighted and moment layers, `single` those of
    /// the one-sample layer, and a false `copy` those that let light through.
    Sorted {
        blended: bool,
        single: bool,
        copy: bool,
    },
    /// The rows of buckets with a weighted pipeline, with that pipeline: the camera's weighted
    /// pass.
    Weighted,
    /// The rows of buckets with a moment pipeline, with that pipeline: the camera's moment pass.
    Moment,
    /// The rows of buckets with a moment colour pipeline, with that pipeline: the camera's moment
    /// colour pass.
    MomentColour,
    /// The rows of buckets with a one-sample pipeline, back to front, with that pipeline: the
    /// camera's one-sample layer.
    Single,
}

impl SortedRows {
    /// The rows of a view's transparent pass: for the camera's view, those that no layer it
    /// draws takes, while `blended` says that it draws the weighted or the moment layer and
    /// `single` that it draws the one-sample layer, and those that let light through only while
    /// `copy` says that the copy of its opaque color draws. Every other view has no copy, draws
    /// every row, and shows the environment's light through such surfaces.
    pub(crate) fn transparent(view: ViewId, blended: bool, single: bool, copy: bool) -> SortedRows {
        if view == ViewId::CAMERA && (blended || single || !copy) {
            SortedRows::Sorted {
                blended,
                single,
                copy,
            }
        } else {
            SortedRows::All
        }
    }

    /// True for the camera's transparent pass in a frame whose copy of the opaque color does not
    /// draw, as while the copy's pipeline builds: a surface that lets light through would read
    /// the blank texel in the copy's place there, and show nothing of what lies behind it, so
    /// the pass leaves it out until the copy draws.
    pub(crate) fn leaves_out_transmission(self) -> bool {
        matches!(self, SortedRows::Sorted { copy: false, .. })
    }

    /// The pipelines that draw a run of `bucket`'s rows in a pass of these rows, in order, or
    /// none where the pass leaves the bucket out. In the transparent pass, a double-sided material
    /// that blends draws its back faces first, as three.js draws one, and then the bucket's own
    /// pipeline; a material with `forceSinglePass`, or a pair whose faces always face the camera,
    /// draws once. In the weighted or moment layer every bucket draws once, both faces together.
    /// The one-sample layer keeps the transparent pass's order of faces.
    pub(crate) fn passes(self, bucket: &SortedBucket) -> impl Iterator<Item = u32> + use<> {
        let weighted = bucket.weighted != 0;
        let layered = weighted || bucket.moment != 0;
        let single = bucket.single != 0;
        let left_out = bucket.transmits && self.leaves_out_transmission();
        let (back, front, gloss, layer) = match self {
            SortedRows::Weighted => (None, None, None, weighted.then_some(bucket.weighted)),
            SortedRows::Moment => (
                None,
                None,
                None,
                (bucket.moment != 0).then_some(bucket.moment),
            ),
            SortedRows::MomentColour => (
                None,
                None,
                None,
                (bucket.moment_colour != 0).then_some(bucket.moment_colour),
            ),
            SortedRows::Single => (
                (bucket.single_back != 0).then_some(bucket.single_back),
                single.then_some(bucket.single),
                None,
                None,
            ),
            SortedRows::Sorted {
                blended,
                single: skip,
                ..
            } if (blended && layered) || (skip && single) || left_out => (None, None, None, None),
            _ => (
                (bucket.back != 0).then_some(bucket.back),
                Some(bucket.pipeline),
                (bucket.gloss != 0).then_some(bucket.gloss),
                None,
            ),
        };
        back.into_iter().chain(front).chain(gloss).chain(layer)
    }
}

/// Neighbors in a view's sorted order that share a bucket: `count` rows from row `first` of the
/// order on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct SortedDraw {
    pub(crate) bucket: u32,
    pub(crate) first: u32,
    pub(crate) count: u32,
}

/// Where a sorted row's data lives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SortedSource {
    /// A scene object, by its slot.
    Scene(u32),
    /// A row of a batch, by the batch's handle and the row.
    Batch(Handle, u32),
}

/// One row of a view's sorted order, as a builder draws it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct SortedRow {
    pub(crate) bucket: u32,
    pub(crate) source: SortedSource,
    /// The row's grid cell.
    pub(crate) cell: u32,
    /// The row's place in the builder's data: a scene object's slot, or a batch's base plus the
    /// row.
    pub(crate) place: u32,
    /// The row's place plus its cell above [`CELL_SHIFT`].
    pub(crate) entry: u32,
}

/// A view's sorted rows and their draws, which the frame that sorted them draws.
#[derive(Debug, Default)]
pub(crate) struct SortedView {
    sorted: DepthSorted,
    draws: Vec<SortedDraw>,
    /// The offset from the view's camera to each cell in use, for the frame that sorted.
    offsets: CellOffsets,
}

impl SortedView {
    /// The visible rows' items, sorted back to front. [`SortedLayout::row`] reads each one.
    pub(crate) fn items(&self) -> &[u32] {
        self.sorted.items()
    }

    /// The runs of sorted rows that share a bucket, in draw order.
    pub(crate) fn draws(&self) -> &[SortedDraw] {
        &self.draws
    }

    /// The offset from the view's camera to each cell in use, in the frame that sorted.
    pub(crate) fn offsets(&self) -> &CellOffsets {
        &self.offsets
    }

    /// A number that differs when the view draws other runs of rows. A frame that draws fewer rows
    /// may upload nothing, so the overlays tell by it, and by the camera of `frame`, that their
    /// picture changed.
    pub(crate) fn stamp(&self, frame: &ViewFrame) -> u64 {
        let camera = (frame.uniform.view_proj.iter()).chain(&frame.camera.local);
        let place = frame.camera.cell.map(|axis| axis as u32);
        let draws = (self.draws.iter()).flat_map(|draw| [draw.bucket, draw.first, draw.count]);
        let words = camera.map(|value| value.to_bits()).chain(place);
        words
            .chain(draws)
            .fold(0xcbf2_9ce4_8422_2325, |stamp, word| {
                (stamp ^ u64::from(word)).wrapping_mul(0x0100_0000_01b3)
            })
    }

    /// Forgets the rows and their draws, for a frame whose view has no camera or no blended rows.
    fn clear(&mut self) {
        self.sorted.clear();
        self.draws.clear();
    }
}

/// The transparent pass's buckets and sources, and the per-frame arrays that culling reads.
#[derive(Debug, Default)]
pub(crate) struct SortedLayout {
    pub(crate) buckets: Vec<SortedBucket>,
    /// The blended scene objects' slots, in slot order, and each one's bucket.
    scene_slots: Vec<u32>,
    scene_buckets: Vec<u32>,
    batches: Vec<SortedBatch>,
    /// The bucket of each row of a batch that mixes mirrored and unmirrored rows, by batch and row.
    batch_buckets: Vec<u32>,
    /// The pipelines of the skinned objects that the layout leaves out until they are built.
    waiting: Vec<u32>,
    /// The rows that can draw: blended scene objects, and blended batches' capacities.
    rows: u32,
    /// The most runs of rows that a frame's sort takes.
    runs_room: u32,
    /// The most draws that a frame's sort can make: every row alone, apart from those of the
    /// largest bucket, which can at most sit between the others'.
    draws_room: u32,
    /// The most draws that a run of any sorted bucket takes: one per part of its mesh, for each of
    /// its passes, the weighted layer's included.
    most_parts: u32,
    /// The frame's culling runs, and the scene objects' arrays that they read.
    runs: Vec<CullRun>,
    xs: Vec<f32>,
    ys: Vec<f32>,
    zs: Vec<f32>,
    radii: Vec<f32>,
    cells: Vec<u32>,
    layers: Vec<u32>,
    orders: Vec<f32>,
    /// The culling runs of the gather before, with which the frame's runs are compared.
    last_runs: Vec<CullRun>,
    /// The frame in which each blended scene object's world row was last computed, as the last
    /// gather saw it.
    stamps: Vec<u32>,
    /// True from a rebuild until the gather after it.
    rebuilt: bool,
    /// True when the instances that the frame's rows give may differ from those of the gather
    /// before (see [`Self::instances_changed`]).
    instances_changed: bool,
    /// The mask of every blended scene object in this frame, when they all share one.
    common_layers: Option<u32>,
    /// True when some bucket's pairs let light through, so the camera's view copies its opaque
    /// color for them.
    transmits: bool,
    /// The layers that some bucket has a pipeline of.
    needs: SortedNeeds,
    /// True while a pair of an overlay draws with a material that may read the frame's time.
    reads_clock: bool,
    /// The pairs that the layout takes.
    kind: SortedKind,
    /// The layers whose objects a redraw layout draws again: those that decals skip.
    layer_filter: u32,
    /// The layers of the view that a redraw layout draws for, the camera's: an object on none of
    /// them did not draw at first, so it does not draw again.
    view_layers: u32,
}

/// The pairs that a sorted layout takes, and the pass that draws them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum SortedKind {
    /// Blended pairs and pairs that let light through, for the transparent pass.
    #[default]
    Transparent,
    /// Decals' pairs, for the decal pass.
    Decals,
    /// Opaque pairs, which draw again after the decals over their own pixels.
    Redraws,
    /// The pairs on an overlay's layers, opaque and blended, for the pass after the final pass.
    Overlay,
}

impl SortedKind {
    /// True when a pair with `pipeline` belongs to the layout of this kind.
    const fn takes(self, pipeline: DrawKey) -> bool {
        match self {
            Self::Transparent => pipeline.sorts(),
            Self::Decals => pipeline.decal(),
            Self::Redraws => !pipeline.leaves_opaque(),
            // The layout finds the pipelines of an overlay's pairs itself, and only those.
            Self::Overlay => true,
        }
    }

    /// The pipeline that draws a pair of this kind: a redrawn pair's passes where the depth
    /// equals its own, or is nearer, and writes none.
    const fn pipeline(self, pipeline: DrawKey) -> DrawKey {
        match self {
            Self::Redraws => DrawKey {
                state: (pipeline.state & !state_flags::DEPTH_EQUAL)
                    | state_flags::DEPTH_OR_EQUAL
                    | state_flags::NO_DEPTH_WRITE,
                ..pipeline
            },
            _ => pipeline,
        }
    }
}

impl SortedLayout {
    /// The layout of the decal pass: the pairs whose material is a decal's.
    pub(crate) fn decals() -> Self {
        Self {
            kind: SortedKind::Decals,
            ..Self::default()
        }
    }

    /// The layout of the decal pass's redraw: every opaque pair, which views draw only on the
    /// layers of [`Self::set_layer_filter`].
    pub(crate) fn redraws() -> Self {
        Self {
            kind: SortedKind::Redraws,
            layer_filter: 0,
            ..Self::default()
        }
    }

    /// True while a custom material that may read the frame's time draws on an overlay.
    pub(crate) fn reads_clock(&self) -> bool {
        self.reads_clock
    }

    /// The layout of the overlays: every pair on their layers that an overlay draws, which the
    /// views of the scene leave out.
    pub(crate) fn overlays() -> Self {
        Self {
            kind: SortedKind::Overlay,
            ..Self::default()
        }
    }

    /// A layout that lists `rows` rows and nothing else, for the tests of the buffers that hold
    /// them, which read the row count alone.
    #[cfg(test)]
    pub(crate) fn with_rows(rows: u32) -> Self {
        Self {
            rows,
            ..Self::default()
        }
    }

    /// Lets a redraw layout's view draw only the objects that share a layer with `mask` and one
    /// with `view_layers`, the layers of the view that drew them first. Each frame tests both, so
    /// a change needs no rebuild.
    pub(crate) fn set_layer_filter(&mut self, mask: u32, view_layers: u32) {
        self.layer_filter = mask;
        self.view_layers = view_layers;
    }

    /// The pipelines of the skinned objects that the layout leaves out, which must be built before
    /// they draw.
    pub(crate) fn waiting(&self) -> &[u32] {
        &self.waiting
    }

    /// True when no mesh and material pair blends or lets light through, so the transparent pass
    /// has no work.
    pub(crate) fn is_empty(&self) -> bool {
        self.buckets.is_empty()
    }

    /// True when some mesh and material pair lets light through, so the camera's view needs the
    /// copy of its opaque color that such pairs sample.
    pub(crate) fn transmits(&self) -> bool {
        self.transmits
    }

    /// What the camera's view draws for the buckets beside its transparent pass.
    pub(crate) fn needs(&self) -> SortedNeeds {
        SortedNeeds {
            scene_depth: self.buckets.iter().any(|bucket| bucket.scene_depth),
            ..self.needs
        }
    }

    /// The rows that can draw in the transparent pass.
    pub(crate) fn rows(&self) -> u32 {
        self.rows
    }

    /// The most draws, runs of rows in one bucket, that one view's frame can make.
    pub(crate) fn draws_room(&self) -> u32 {
        self.draws_room
    }

    /// The scene slots whose objects draw in the transparent pass, in slot order.
    pub(crate) fn scene_slots(&self) -> &[u32] {
        &self.scene_slots
    }

    /// The most draws that a run of any sorted bucket takes: one per part of its mesh, for each of
    /// its passes.
    pub(crate) fn most_parts(&self) -> u32 {
        self.most_parts
    }

    /// True when the last gather found that a sorted item may give another instance than at the
    /// gather before: the layout was rebuilt, the culling runs that items name changed, or a
    /// blended scene object's world row or cell, or a blended batch's rows, changed. The rows'
    /// world rows, cells, places, materials and first joints decide their instances, and each of
    /// those changes only with one of these. A frame whose items and cell offsets match the last
    /// frame that wrote a view's instances, with no such change in between, would write the same
    /// bytes.
    pub(crate) fn instances_changed(&self) -> bool {
        self.instances_changed
    }

    /// Finds every scene object and batch whose mesh and material pair blends or lets light
    /// through, and gives each
    /// key a bucket, with its pipeline id from `pipelines` for a pass that draws into `targets`.
    /// `place` gives a batch's first row in the builder's data and its data texture. While
    /// `shadows` is true, scene objects that receive shadows draw with pipelines that read the
    /// shadow map. `skin` says how each scene object draws by its skinning: a skinned object that
    /// waits gets no bucket, and the layout asks only for its pipeline (see [`Self::waiting`]).
    /// With `weighted`, the targets of the camera's weighted layer, each bucket whose material
    /// takes the weighted blending gets that layer's pipeline too. With `moment`, the targets of
    /// the camera's moment layer, each bucket that the layer draws gets that layer's two
    /// pipelines: the one that writes the moment store and the one that writes the colour sum.
    /// With `single`, the targets of the camera's one-sample layer, each bucket whose material
    /// asks for that layer and blends with the normal blending, without letting light through,
    /// gets that layer's pipelines instead of the other layers'. The layout then reserves every
    /// list that a frame's sort takes. The closures come as references, so the core holds one copy
    /// of this code for every kind of layout.
    #[allow(clippy::too_many_arguments)]
    #[optimize(size)]
    pub(crate) fn rebuild(
        &mut self,
        settings: &SceneSettings,
        pipelines: &mut PipelineCache,
        targets: PassTargets,
        scene: &SceneStorage,
        batches: &BatchTable,
        place: &dyn Fn(usize, &InstanceBatch) -> (u32, u32),
        resident: u32,
        skin: &dyn Fn(usize, DrawKey) -> SkinnedPipeline,
        weighted: Option<PassTargets>,
        moment: Option<PassTargets>,
        single: Option<PassTargets>,
        key_counts: &mut KeyCounts,
    ) -> Result<(), TryReserveError> {
        self.rebuilt = true;
        let meshes = settings.meshes();
        let kind = self.kind;
        let decals = kind == SortedKind::Decals;
        let key_of = |pipeline: Option<DrawKey>,
                      mesh: u32,
                      material: u32,
                      group: u32,
                      object: u32|
         -> Option<SortedKey> {
            let pipeline = pipeline?;
            if !kind.takes(pipeline) {
                return None;
            }
            let pipeline = kind.pipeline(pipeline);
            let pipeline = if kind == SortedKind::Overlay {
                pipeline
            } else {
                let receives = decals || object & flags::RECEIVE_SHADOWS != 0;
                settings.area_key(settings.receiving(pipeline, receives))
            };
            // An object that draws again after the decals keeps the build that it drew with before
            // them.
            let pipeline = match kind {
                SortedKind::Redraws => settings.lookup_key(pipeline, material),
                _ => pipeline,
            };
            let textures = settings.texture_group(material, pipeline);
            let page = meshes.parts(meshes.mesh(mesh - 1)?, false).first()?.page;
            Some((pipeline, textures, page, mesh, material, group))
        };
        // A skinned object draws from a bucket of its own, with the pipeline that `skin` gives.
        let material_single_pass = |material: u32| {
            material != 0 && settings.materials().features(material - 1) & feature::SINGLE_PASS != 0
        };
        // The mirrored mark is kept only where the pipeline culls faces, or where a double-sided
        // blended pair draws its back and front faces in two passes.
        let keeps_mirror = |key: &SortedKey| {
            key.0.culls_faces() || (key.0.blends_both_faces() && !material_single_pass(key.4))
        };
        let overlay = kind == SortedKind::Overlay;
        let pair_key = |slot: usize| {
            // An object on an overlay's layer belongs to the overlays alone.
            if scene.in_overlay(slot) != overlay
                || overlay && !settings.slot_draws_on_overlay(scene, slot)
            {
                return None;
            }
            let mesh = scene.meshes()[slot];
            let mirrored = scene.mirrored().get(slot as u32);
            let (material, pipeline) = if overlay {
                let material = scene.materials()[slot];
                let pipeline = settings.overlay_pipeline_of(mesh, material, false);
                (material, pipeline)
            } else {
                let material = settings.drawn_material(scene.materials()[slot]);
                (material, settings.pipeline_of(mesh, material))
            };
            let pipeline = pipeline.map(|pipeline| pipeline.with_mirror(mirrored));
            key_of(pipeline, mesh, material, resident, scene.flags()[slot]).map(|key| {
                let keeps = keeps_mirror(&key);
                mark_mirrored(key, mirrored && keeps)
            })
        };
        // A particle system's object draws from a bucket of its own, with its system's records,
        // and an object with the particle shading but no system draws nothing.
        let particles = settings.particles();
        // A vertex draw makes its vertices itself, so its bucket draws one call of its counts, with
        // no mesh data.
        let vertex_draws = settings.vertex_draws();
        let scene_key = |slot: usize| {
            let key = pair_key(slot)?;
            if let Some(id) = vertex_draws.draw_of(slot as u32) {
                return Some((key.0, key.1, key.2, key.3, key.4, VERTEX_DRAW_GROUP | id));
            }
            if matches!(
                key.0.template,
                template::PARTICLE
                    | template::PARTICLE_MAP
                    | template::PARTICLE_LIT
                    | template::PARTICLE_LIT_MAP
                    | template::PARTICLE_STRIP
                    | template::PARTICLE_STRIP_LIT
            ) {
                let id = particles.system_of(slot as u32)?;
                return Some((key.0, key.1, key.2, key.3, key.4, PARTICLE_GROUP | id));
            }
            match skin(slot, key.0) {
                SkinnedPipeline::NotSkinned => Some(key),
                SkinnedPipeline::Drawn(skinned) => Some((
                    skinned,
                    key.1,
                    key.2,
                    key.3,
                    key.4,
                    SKINNED_GROUP | slot as u32,
                )),
                SkinnedPipeline::Waiting(_) => None,
            }
        };
        // Instance batches receive shadows as their shadow bits say.
        let batch_keys = |index: usize, batch: &InstanceBatch| -> Option<BatchBucketKeys> {
            if batches.in_overlay(batch) != overlay {
                return None;
            }
            let (material, pipeline) = if overlay {
                let (mesh, material) = (batch.mesh(), batch.material());
                let values = batch.has_row_values();
                (
                    material,
                    settings.overlay_pipeline_of(mesh, material, values),
                )
            } else {
                settings.drawn_batch_pipeline_of(batch)
            };
            let mirror = batch_row_mirror(batch);
            let pipeline = pipeline.map(|pipeline| pipeline.with_mirror(mirror == RowMirror::All));
            let key = key_of(
                pipeline,
                batch.mesh(),
                material,
                place(index, batch).1,
                batch.shadows(),
            )?;
            let keeps = keeps_mirror(&key);
            Some(BatchBucketKeys::new(key, mirror, keeps))
        };
        collect_bucket_keys(key_counts, scene, batches, scene_key, |index, batch| {
            batch_keys(index, batch)
        });

        // A double-sided material that blends draws its back faces, then its front faces.
        let faces = |pipeline: DrawKey, material: u32| {
            let single = settings.materials().features(material - 1) & feature::SINGLE_PASS != 0;
            (pipeline.blends_both_faces() && !single)
                .then(|| (pipeline.faces(false), pipeline.faces(true)))
        };
        self.waiting.clear();
        for slot in 0..scene.capacity() as usize + 1 {
            if let Some(key) = pair_key(slot)
                && let SkinnedPipeline::Waiting(skinned) = skin(slot, key.0)
            {
                self.waiting.try_reserve(2)?;
                match faces(skinned, key.4) {
                    Some((back, front)) => {
                        self.waiting.push(pipelines.id(back.in_pass(targets)));
                        self.waiting.push(pipelines.id(front.in_pass(targets)));
                    }
                    None => self.waiting.push(pipelines.id(skinned.in_pass(targets))),
                }
            }
        }

        self.buckets.clear();
        self.transmits = key_counts
            .iter()
            .any(|&((pipeline, ..), _)| pipeline.transmits());
        let (mut total, mut largest, mut most_parts) = (0u32, 0u32, 1u32);
        self.needs = SortedNeeds::default();
        self.reads_clock = false;
        for &((pipeline, textures, _, mesh, material, group), count) in key_counts.iter() {
            let slot = meshes.mesh(mesh - 1).expect("keys name known meshes");
            self.reads_clock |= overlay
                && matches!(settings.materials().shading(material - 1), Ok(s) if s.reads_clock());
            let sides = faces(pipeline, material);
            let (back, front) = match sides {
                Some((back, front)) => (pipelines.id(back.in_pass(targets)), front),
                None => (0, pipeline),
            };
            // The one-sample layer composites its premultiplied color over the scene, which only
            // the normal blending's surfaces sum to. A particle system or a vertex draw keeps its
            // own calls in the transparent pass.
            let single_layer = single.filter(|_| {
                settings.materials().single_layer(material - 1)
                    && pipeline.state & state_flags::BLEND == state_flags::BLEND_NORMAL
                    && !pipeline.transmits()
                    && !matches!(group & OWN_BUCKET_BITS, PARTICLE_GROUP | VERTEX_DRAW_GROUP)
            });
            let (single_back, single_front) = match single_layer {
                Some(layer) => match sides {
                    Some((back, front)) => (
                        pipelines.id(back.in_pass(layer)),
                        pipelines.id(front.in_pass(layer)),
                    ),
                    None => (0, pipelines.id(pipeline.in_pass(layer))),
                },
                None => (0, 0),
            };
            // Only the standard, unlit and sprite templates have builds of the weighted layer:
            // custom materials and lines sort as they blend.
            let weighs = feature::weighs(settings.materials().features(material - 1))
                && matches!(
                    pipeline.template,
                    template::INSTANCED_LIT
                        | template::INSTANCED_STANDARD_MAPS
                        | template::INSTANCED_UNLIT
                        | template::INSTANCED_UNLIT_MAP
                        | template::SPRITE
                        | template::SPRITE_MAP
                );
            let weighted = match weighted {
                Some(layer) if weighs && single_front == 0 => {
                    pipelines.id(pipeline.weighted().in_pass(layer))
                }
                _ => 0,
            };
            // The moment layer draws every blended pair that has a build of it, whether it blends
            // by weight or in the sorted order: one layer draws them all, apart from the pairs that
            // ask for the one-sample layer.
            let draws_moment = moment.is_some() && pipeline.moment_drawn() && single_front == 0;
            let (moment_pass, moment_colour) = match moment {
                Some(layer) if draws_moment => (
                    pipelines.id(pipeline.moment().in_pass(layer)),
                    pipelines.id(pipeline.moment_colour().in_pass(layer)),
                ),
                _ => (0, 0),
            };
            self.needs.weighted |= weighted != 0;
            self.needs.moment |= moment_pass != 0;
            self.needs.single |= single_front != 0;
            // A particle system's pipeline reads no draw index, so of the pass's bits it takes
            // only tone mapping.
            let in_pass = if group & PARTICLE_GROUP != 0 && group & SKINNED_GROUP == 0 {
                targets.tone_map_only()
            } else {
                targets
            };
            // A stain decal draws its gloss pass once more after its tint pass, from the same
            // bucket and instances (decision record D-543).
            let gloss = if kind == SortedKind::Decals
                && settings.materials().decal_mode(material - 1) == decal_mode::STAIN
            {
                let gloss = DrawKey {
                    permutation: (pipeline.permutation
                        & !(permutation::DECAL_TINT | permutation::DECAL_GLOSS))
                        | permutation::DECAL_GLOSS,
                    state: (pipeline.state & !state_flags::BLEND) | state_flags::BLEND_ADDITIVE,
                    ..pipeline
                };
                pipelines.id(gloss.in_pass(in_pass))
            } else {
                0
            };
            // A layered bucket draws its runs once more for each layer that draws it.
            let passes = if back == 0 { 1 } else { 2 }
                + u32::from(gloss != 0)
                + u32::from(weighted != 0)
                + u32::from(moment_pass != 0)
                + u32::from(moment_colour != 0)
                + u32::from(single_back != 0)
                + u32::from(single_front != 0);
            let lines = pipeline.state & state_flags::LINE_LIST != 0;
            most_parts = most_parts.max(meshes.parts(slot, lines).len() as u32 * passes);
            self.buckets.push(SortedBucket {
                pipeline: pipelines.id(front.in_pass(in_pass)),
                back,
                gloss,
                textures,
                lines,
                mesh,
                material,
                group,
                weighted,
                moment: moment_pass,
                moment_colour,
                single: single_front,
                single_back,
                // A custom material that reads the scene's depth binds its copy. A particle
                // system's bucket draws no surface function.
                scene_depth: group & (SKINNED_GROUP | PARTICLE_GROUP) == 0
                    && settings.materials().reads_scene_depth(material - 1),
                transmits: pipeline.transmits(),
            });
            total = total.saturating_add(count);
            largest = largest.max(count);
        }

        let counts = &*key_counts;
        let bucket_of = |key: Option<SortedKey>| bucket_of(counts, key).unwrap_or(NOT_SORTED);
        let scene_rows = scene.capacity() as usize + 1;
        self.scene_slots.clear();
        self.scene_buckets.clear();
        for slot in 0..scene_rows {
            let bucket = bucket_of(scene_key(slot));
            if bucket != NOT_SORTED {
                self.scene_slots.try_reserve(1)?;
                self.scene_buckets.try_reserve(1)?;
                self.scene_slots.push(slot as u32);
                self.scene_buckets.push(bucket);
            }
        }
        self.batches.clear();
        self.batch_buckets.clear();
        let mut runs = (self.scene_slots.len() as u32).div_ceil(CULL_CHUNK);
        for (index, (id, batch)) in batches.iter().enumerate() {
            let keys = batch_keys(index, batch);
            let bucket = keys.map_or(NOT_SORTED, |keys| bucket_of(Some(keys.plain)));
            if bucket != NOT_SORTED {
                let mirror_bucket = keys
                    .and_then(|keys| keys.mirrored)
                    .map_or(NOT_SORTED, |key| bucket_of(Some(key)));
                let mixed = mirror_bucket != NOT_SORTED;
                let table_base = if mixed {
                    self.batch_buckets.try_reserve(batch.capacity() as usize)?;
                    let base = self.batch_buckets.len() as u32;
                    for row in 0..batch.capacity() {
                        let chosen = if batch.row_mirrored(row) {
                            mirror_bucket
                        } else {
                            bucket
                        };
                        self.batch_buckets.push(chosen);
                    }
                    base
                } else {
                    u32::MAX
                };
                self.batches.try_reserve(1)?;
                self.batches.push(SortedBatch {
                    id,
                    bucket,
                    mixed,
                    table_base,
                    base: place(index, batch).0,
                    version: batch.version(),
                });
                runs += batch.capacity().div_ceil(CULL_CHUNK);
            }
        }
        self.rows = total;
        self.runs_room = runs;
        self.draws_room = if total == 0 {
            0
        } else {
            total.min(2 * (total - largest) + 1)
        };
        self.most_parts = most_parts;

        let objects = self.scene_slots.len();
        for list in [&mut self.runs, &mut self.last_runs] {
            list.clear();
            list.try_reserve(runs as usize)?;
        }
        for list in [
            &mut self.xs,
            &mut self.ys,
            &mut self.zs,
            &mut self.radii,
            &mut self.orders,
        ] {
            list.clear();
            list.try_reserve(objects)?;
            list.resize(objects, 0.0);
        }
        for list in [&mut self.cells, &mut self.layers, &mut self.stamps] {
            list.clear();
            list.try_reserve(objects)?;
            list.resize(objects, 0);
        }
        Ok(())
    }

    /// Makes a view's output hold the layout's rows and draws.
    pub(crate) fn reserve_view(&self, view: &mut SortedView) -> Result<(), TryReserveError> {
        view.sorted.try_reserve(self.rows, self.runs_room)?;
        let draws = self.draws_room as usize;
        view.draws
            .try_reserve(draws.saturating_sub(view.draws.len()))
    }

    /// Copies the blended scene objects' spheres, cells, layer masks and render orders into the
    /// layout's arrays, and lists the frame's culling runs: the scene objects', then each blended
    /// batch's active rows. Every view's sort reads them. The runs fit the room that
    /// [`SortedLayout::rebuild`] reserved, so the list fails to grow only after a rebuild failed.
    /// It also finds whether the rows' instances may have changed since the gather before (see
    /// [`Self::instances_changed`]), from the stamps of the scene's world rows and the batches'
    /// versions, which every write of a world row moves, so a frame that gathers nothing loses no
    /// change.
    pub(crate) fn gather(
        &mut self,
        scene: &SceneStorage,
        batches: &BatchTable,
        parity: usize,
    ) -> Result<(), TryReserveError> {
        std::mem::swap(&mut self.runs, &mut self.last_runs);
        self.runs.clear();
        let mut changed = std::mem::take(&mut self.rebuilt);
        // A redraw layout whose views draw no layer gathers nothing. A layout that sorts no rows
        // writes no instances, so it reports a change rather than track one.
        if self.is_empty() || (self.kind == SortedKind::Redraws && self.layer_filter == 0) {
            self.instances_changed = true;
            return Ok(());
        }
        let spheres = scene.world(parity).spheres();
        let (cells, layers, orders) = (scene.cells(), scene.layers(), scene.render_orders());
        let stamps = scene.changed_frames();
        for (k, &slot) in self.scene_slots.iter().enumerate() {
            let slot = slot as usize;
            self.xs[k] = spheres.xs[slot];
            self.ys[k] = spheres.ys[slot];
            self.zs[k] = spheres.zs[slot];
            self.radii[k] = spheres.radii[slot];
            changed |= self.cells[k] != cells[slot] || self.stamps[k] != stamps[slot];
            self.cells[k] = cells[slot];
            self.stamps[k] = stamps[slot];
            self.layers[k] = layers[slot];
            self.orders[k] = orders[slot];
        }
        self.common_layers = scene.common_layers();
        // The redraw's culling tests the layers that decals skip, so an object that its view does
        // not show takes no layer here.
        if self.kind == SortedKind::Redraws {
            let shown = self.view_layers;
            for mask in &mut self.layers {
                *mask = if *mask & shown != 0 { *mask } else { 0 };
            }
            self.common_layers = self
                .common_layers
                .map(|mask| if mask & shown != 0 { mask } else { 0 });
        }
        let objects = self.scene_slots.len() as u32;
        let scene_cells = if scene.cell_table().origin_only() {
            RunCells::One(ORIGIN_CELL)
        } else {
            RunCells::Rows(&self.cells)
        };
        // A gather that stops part way reports a change.
        self.instances_changed = true;
        push_runs(&mut self.runs, 0, 0..objects, BY_ROW, 0, 0, scene_cells)?;
        for (k, sorted) in self.batches.iter_mut().enumerate() {
            let batch = batches
                .get(sorted.id)
                .expect("the layout names live batches");
            changed |= sorted.version != batch.version();
            sorted.version = batch.version();
            if self.kind == SortedKind::Redraws && batch.layers() & self.view_layers == 0 {
                continue;
            }
            let active = batch.frame_active_count(parity);
            let cells = batch
                .common_cell()
                .map_or(RunCells::Rows(batch.cells()), RunCells::One);
            let set = k as u32 + 1;
            let bucket = if sorted.mixed { BY_ROW } else { sorted.bucket };
            push_runs(
                &mut self.runs,
                set,
                0..active,
                bucket,
                sorted.base,
                0,
                cells,
            )?;
        }
        self.instances_changed = changed || self.runs != self.last_runs;
        Ok(())
    }

    /// Culls and sorts the frame's rows for a view on the calling thread and the job workers, and
    /// groups the sorted rows into draws. A view with no camera draws none. Rows that `occlusion`
    /// hides behind the view's blockers draw neither.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn sort(
        &self,
        jobs: &JobSystem,
        frame: Option<&ViewFrame>,
        occlusion: Option<&OcclusionBuffer>,
        scene: &SceneStorage,
        batches: &BatchTable,
        parity: usize,
        out: &mut SortedView,
    ) {
        out.clear();
        let Some(frame) = frame else {
            return;
        };
        if self.runs.is_empty() {
            return;
        }
        out.offsets.update(scene, &frame.camera);
        let scene_layers = self
            .common_layers
            .map_or(SetLayers::Rows(&self.layers), SetLayers::All);
        let batch_sets: &[SortedBatch] = &self.batches;
        let sets = |set: u32| -> SortSet<'_> {
            if set == 0 {
                return SortSet {
                    rows: CullSet {
                        spheres: SphereArrays {
                            xs: &self.xs,
                            ys: &self.ys,
                            zs: &self.zs,
                            radii: &self.radii,
                        },
                        cells: &self.cells,
                        order: SetOrder::Rows,
                        layers: scene_layers,
                    },
                    orders: Some(&self.orders),
                    order: 0.0,
                };
            }
            let batch = batches
                .get(batch_sets[set as usize - 1].id)
                .expect("the layout names live batches");
            SortSet {
                rows: CullSet {
                    spheres: batch.world(parity).spheres(),
                    cells: batch.cells(),
                    order: SetOrder::Rows,
                    layers: SetLayers::All(batch.layers()),
                },
                orders: None,
                order: batch.render_order(),
            }
        };
        let view = CullView {
            frustum: &frame.frustum,
            offsets: out.offsets.as_slice(),
            layers: if self.kind == SortedKind::Redraws {
                self.layer_filter
            } else {
                frame.layers
            },
            occlusion,
        };
        // Reversed depth swaps the frustum's near and far planes, so the near plane comes last.
        // Its normal points into the view, and it never degenerates, as an infinite far plane
        // does. Decals give every row the same depth, so their runs keep their order.
        let [a, b, c, d] = frame.frustum.planes()[5];
        let near = match self.kind {
            SortedKind::Transparent => [a, b, c, d],
            // An overlay's rows follow their render order alone, and ties keep the order of their
            // objects, then of their batches and rows.
            SortedKind::Decals | SortedKind::Overlay => [0.0; 4],
            // The plane turned around sorts nearest first, so the redraw shades the least.
            SortedKind::Redraws => [-a, -b, -c, -d],
        };
        cull_and_sort(jobs, view, near, &sets, &self.runs, &mut out.sorted);

        let draws = &mut out.draws;
        for (k, &item) in out.sorted.items().iter().enumerate() {
            let bucket = self.bucket_of_item(item);
            match draws.last_mut() {
                Some(last) if last.bucket == bucket => last.count += 1,
                _ => draws.push(SortedDraw {
                    bucket,
                    first: k as u32,
                    count: 1,
                }),
            }
        }
    }

    /// The bucket of a sorted item.
    fn bucket_of_item(&self, item: u32) -> u32 {
        let (run_index, offset) = split_item(item);
        let run = &self.runs[run_index];
        if run.bucket == BY_ROW {
            let row = (run.start + offset) as usize;
            if run.set == 0 {
                self.scene_buckets[row]
            } else {
                let batch = self.batches[run.set as usize - 1];
                self.batch_buckets[batch.table_base as usize + row]
            }
        } else {
            run.bucket
        }
    }

    /// A sorted item of this frame's order: its bucket, where its data lives, its cell, and its
    /// entry in the builder's data.
    pub(crate) fn row(&self, item: u32, batches: &BatchTable) -> SortedRow {
        let (run, offset) = split_item(item);
        let run = self.runs[run];
        let row = run.start + offset;
        if run.set == 0 {
            let (slot, cell) = (self.scene_slots[row as usize], self.cells[row as usize]);
            return SortedRow {
                bucket: self.scene_buckets[row as usize],
                source: SortedSource::Scene(slot),
                cell,
                place: slot,
                entry: slot | (cell << CELL_SHIFT),
            };
        }
        let batch = self.batches[run.set as usize - 1];
        let cell = if run.cell == ROW_CELLS {
            batches
                .get(batch.id)
                .expect("the layout names live batches")
                .cells()[row as usize]
        } else {
            run.cell
        };
        let bucket = if run.bucket == BY_ROW {
            self.batch_buckets[batch.table_base as usize + row as usize]
        } else {
            batch.bucket
        };
        SortedRow {
            bucket,
            source: SortedSource::Batch(batch.id, row),
            cell,
            place: batch.base + row,
            entry: (batch.base + row) | (cell << CELL_SHIFT),
        }
    }
}
