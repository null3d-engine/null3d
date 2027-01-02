//! The sources and buckets that every view culls and draws: the data texture and row of each
//! source, the buckets with a draw for each part of their mesh, and the clusters of static
//! batches, with the upload of their order.
//!
//! A layout holds one kind of bucket. The scene's layout holds every object and instance row with
//! a mesh and a material, as the views of cameras draw them. The casters' layout holds the scene
//! objects that cast shadows, grouped by mesh alone, as the shadow cascades draw their depth. The
//! outlined layout holds the scene objects that the sketch outlines, grouped by mesh alone, as the
//! outline view draws them into the outline mask, each bucket twice. The subsurface layout holds
//! the scene objects whose material has a scatter radius, with the skin pass's builds of their
//! pipelines, as the subsurface view draws them into the skin pass's target. Every layout places
//! each source at the same row of the same data texture, so the others read the matrices that the
//! scene's layout uploads.

use std::collections::TryReserveError;

use null3d_core::alloc::keep_room;
use null3d_core::clusters::{
    CLUSTER_ROWS, CLUSTER_SHIFT, ClusterScratch, NO_ROW, RowCells, RowClusters, cluster_room,
};
use null3d_core::culling::{BucketedCull, CULL_CHUNK, NO_BUCKET, batch_ranges};
use null3d_core::handle::Handle;
use null3d_core::instances::{BatchTable, InstanceBatch};
use null3d_core::levels::{LevelLink, NO_LINK};
use null3d_core::memory::{MemoryUse, vec_bytes};
use null3d_core::scene::flags;
use null3d_core::world::SphereArrays;
use null3d_gpu::caps::OFFSET_ALIGNMENT;
use null3d_gpu::drawlist::{DrawList, Op, permutation, sizes, state_flags, template};

use super::data::{TextureRows, write_rows};
use super::ids;
use super::skin::Skins;
use crate::caster_shapes::CasterShapes;
use crate::debug_view::DebugView;
use crate::frame::{
    BatchBucketKeys, FrameInput, HIDDEN, KeyCounts, NO_MATERIAL, REBUILD_BYTES_PER_SOURCE,
    RecordError, RowMirror, SceneSettings, UploadArena, batch_row_mirror, bucket_of,
    collect_bucket_keys, mark_mirrored, put_u32,
};
use crate::levels::{
    BucketKey, StageWatches, bucket_place, drop_lost_fades, expand_level_keys, is_fade_key,
    key_level, level_key, links_of, measured_fade_pipelines, sort_by_bucket,
};
use crate::object_ranges::{ObjectRanges, STREAMED_KEY};
use crate::outline::mask_keys;
use crate::pieces::Piece;
use crate::pipelines::{CustomDepth, DrawKey, PassTargets, PipelineCache, Prepass};
use crate::shadows::CasterPasses;
use crate::shared_ids::SHARED;
use crate::subsurface::skin_key;
use crate::switches::Builds;
use crate::tone_mask::tone_key;

/// The data texture of a bucket's instances, as its draw record names it.
pub(super) const RESIDENT: u32 = 0;
pub(super) const STREAMED: u32 = 1;
/// Bytes of the draw record block that one multi-draw call binds.
pub(super) const MULTI_DRAW_BLOCK_BYTES: u32 = sizes::MULTI_DRAW_RECORDS * sizes::DRAW_RECORD_BYTES;
// A scene slot that draws nowhere has the same marker in the culling tables and the upload trims.
const _: () = assert!(NO_BUCKET == HIDDEN);

/// What a layout's buckets draw.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Drawn {
    /// Every object and instance row with a mesh and a material, as the views of cameras draw
    /// them.
    #[default]
    Scene,
    /// The objects and instance rows that cast shadows, as the shadow cascades draw their depth.
    Casters,
    /// The scene objects that the sketch outlines, as the outline view draws them into the outline
    /// mask.
    Outlined,
    /// The scene objects whose material has a scatter radius, as the subsurface view draws them
    /// into the skin pass's target.
    Subsurface,
    /// The scene objects whose material keeps its color as the display shows it, as the tone view
    /// draws them into the mask that the final pass reads.
    Tone,
}

impl Drawn {
    /// True for the passes that draw the scene's surfaces, where the scene's material override
    /// applies: the camera's views, the subsurface view and the tone view.
    fn overrides(self) -> bool {
        matches!(self, Drawn::Scene | Drawn::Subsurface | Drawn::Tone)
    }
}

/// The material of every caster bucket, every outlined bucket and every tone bucket: neither a
/// caster's depth nor a surface's place in a mask depends on its material, so the objects of one
/// mesh share a bucket.
const CASTER_MATERIAL: u32 = 1;

// What makes a bucket, in draw order: what the mesh and material ask of their pipeline, the bind
// group of the material's map, the vertex page of the mesh's first part, the engine mesh id or a
// level key (see `crate::levels`), the material id, and the data texture.

/// One bucket of a bucket key. Each key has two, next to each other: the bucket whose index list
/// entries are rows, then the bucket whose entries are clusters of rows.
#[derive(Clone, Copy, Debug)]
pub(super) struct Bucket {
    /// The engine material id.
    pub(super) material: u32,
    /// The mesh field of its bucket key: the mesh's engine id, or a level key. The staged levels'
    /// watches read it to tell which mesh and level a bucket draws.
    pub(super) mesh_key: u32,
    pub(super) group: u32,
    /// Instances per index list entry, as a shift: 0 for rows, [`CLUSTER_SHIFT`] for clusters.
    pub(super) shift: u32,
    /// While the motion pass draws, true when the bucket's instances move by themselves, as skinned
    /// and morphed meshes and swaying custom materials do.
    pub(super) moves: bool,
}

/// One draw: a part of a bucket's mesh, which draws every instance that the bucket lists.
#[derive(Clone, Copy, Debug)]
pub(super) struct Draw {
    /// The id of its render pipeline. In the casters' layout, the pipeline that draws into the
    /// shadow cascades, or 0 while the cascades are off.
    pub(super) pipeline: u32,
    /// The id of the render pipeline that draws it in a view without the depth prepass that the
    /// other views have.
    pub(super) alone: u32,
    /// The id of the render pipeline that draws its depth in the depth prepass, or 0 for a draw
    /// that the prepass leaves out. In the casters' layout, the pipeline that draws into the
    /// shadow atlas's tiles, or 0 while the tiles are off.
    pub(super) prepass: u32,
    /// The id of the render pipeline that draws into the shadow tint map, or 0 while no material
    /// casts a tinted shadow.
    pub(super) tint: u32,
    /// The bind group of its material's map, or 0 for a pipeline that reads none.
    pub(super) textures: u32,
    /// While the motion pass draws, the id of the render pipeline that draws its motion, or 0 for
    /// a draw with none, and the bind group of the map that that pipeline reads, or 0.
    pub(super) motion: u32,
    pub(super) motion_textures: u32,
    pub(super) page: u32,
    pub(super) bucket: u32,
    pub(super) index_count: u32,
    pub(super) first_index: u32,
    /// True for a draw of a fade bucket, whose entries come in pairs, so it draws half as many
    /// instances as its bucket lists words.
    pub(super) pairs: bool,
    /// The id of the pipeline that draws it into GPU picking's id target, or 0 while picking is
    /// off or its pair has no pick build.
    pub(super) pick: u32,
    /// The bind group of the material's maps that the pick pipeline reads, or 0 for the pick
    /// template, which reads none.
    pub(super) pick_textures: u32,
    /// True for a draw whose surface writes no color. These draws come first, so the depth they
    /// write holds back the color of the surfaces behind them.
    pub(super) holdout: bool,
    /// The place of the cluster bucket whose tree of patches this draw draws, or `None` for a draw
    /// of a whole mesh.
    pub(super) cluster: Option<u32>,
}

/// What the device's draws can do, which a layout's draws and trees follow.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct DeviceDraws {
    /// Many draws in one call (`WEBGL_multi_draw`).
    pub(super) multi_draw: bool,
    /// A mesh of several parts draws its tree of cluster patches, from a copy of its parts'
    /// vertices: flat values come from a primitive's first vertex, so ANGLE on Metal draws the
    /// tree's large index list without copying it before each draw.
    pub(super) split_trees: bool,
}

/// A bucket whose mesh draws its tree of cluster patches: one source, one triangle list, on a
/// device that draws many ranges in one call. The level rule picks the patches that a view draws,
/// and each chosen patch is a range of the tree's own index list.
#[derive(Clone, Copy, Debug)]
pub(super) struct ClusterBucket {
    /// The bucket whose single draw the patches replace.
    pub(super) bucket: u32,
    /// The mesh whose tree the bucket draws.
    pub(super) mesh: u32,
    /// The scene object that draws the bucket, whose matrix moves each patch's sphere.
    pub(super) object: u32,
    /// True when the tree draws from its own copy of the mesh's parts' vertices, one part after
    /// another, because the parts lie in several pages. Otherwise it draws from its one page.
    pub(super) own_vertices: bool,
}

/// A bucket of rows whose mesh draws pieces in its place (see [`crate::pieces`]): the job workers
/// list each of its entries again in the bucket of each piece that the copy shows, and only the
/// pieces' buckets draw.
#[derive(Clone, Copy, Debug)]
pub(super) struct PieceSet {
    /// The bucket of rows whose entries the pieces take.
    pub(super) bucket: u32,
    /// The first piece's bucket, and the pieces, whose buckets follow it.
    pub(super) first: u32,
    pub(super) count: u32,
    /// The data texture that its entries' rows name: [`RESIDENT`] or [`STREAMED`].
    pub(super) texture: u32,
    /// True when its entries come in pairs: each entry, then its fade value's bits.
    pub(super) pairs: bool,
    /// The mesh whose pieces they are, by the storage's id, which the check of what pieces cull
    /// counts by.
    pub(super) mesh: u32,
}

/// A batch's place in the layout: its data texture, its first row there, whether its rows have
/// row values, which the row values texture beside its data texture holds at the same rows, its
/// bucket of rows (the bucket after it takes its clusters), whether its rows pick levels of
/// detail, and, for a static batch, its first cluster in the cluster texture.
#[derive(Clone, Copy, Debug)]
pub(super) struct BatchSlot {
    pub(super) id: Handle,
    pub(super) dynamic: bool,
    pub(super) values: bool,
    pub(super) base: u32,
    pub(super) bucket: u32,
    /// The bucket of the batch's mirrored rows, or `NO_BUCKET` when its rows share `bucket`.
    pub(super) mirror_bucket: u32,
    /// True when the batch holds rows of both signs and its buckets differ by row.
    pub(super) mixed: bool,
    /// The place in `scene_buckets` of the batch's first row's bucket, or `NO_BUCKET` when its
    /// rows share `bucket`.
    pub(super) bucket_base: u32,
    pub(super) levels: bool,
    pub(super) first_cluster: u32,
}

impl BatchSlot {
    /// True for a static batch that draws: one whose rows can be culled in clusters. The rows of a
    /// batch whose mesh has levels each pick their own level, so they are culled one by one.
    pub(super) fn clustered(&self) -> bool {
        !self.dynamic && self.bucket != NO_BUCKET && !self.levels && !self.mixed
    }
}

/// The room that culling the layout needs. Each view's output has room for the rows and buckets.
/// The working space, which the views share, also has room for the culling runs, and for those that
/// look up their rows' buckets. Each frame notes the culling of the batches. A view that sees many
/// grid cells culls more, shorter runs, and grows the working space as it needs.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct CullRoom {
    pub(super) rows: u32,
    pub(super) runs: u32,
    pub(super) by_row: u32,
    pub(super) buckets: u32,
    pub(super) batches: u32,
}

/// The source layout and bucket tables, rebuilt when the structure changes.
#[derive(Default)]
pub(super) struct Layout {
    /// The most sources that a rebuild has checked the heap's room for.
    room_for_sources: u32,
    /// What the buckets draw.
    drawn: Drawn,
    pub(super) scene_rows: u32,
    pub(super) resident_rows: u32,
    pub(super) streamed_rows: u32,
    /// The rows of the resident and the streamed textures up to the last row of a batch with row
    /// values, which the row values textures hold, or 0 for a texture without such rows.
    pub(super) resident_value_rows: u32,
    pub(super) streamed_value_rows: u32,
    /// Entries of the cluster texture: each static batch's room for clusters inside cells, whole
    /// clusters each.
    pub(super) cluster_rows: u32,
    pub(super) batches: Vec<BatchSlot>,
    /// The table of object ranges, which the scene's layout builds when it changes while a live
    /// material reads ids, and true while the GPU lacks its last build.
    object_ranges: ObjectRanges,
    ranges_pending: bool,
    pub(super) buckets: Vec<Bucket>,
    /// The views whose pass targets the buckets' materials sample, as a mask of view places.
    pub(super) material_views: u32,
    /// What gives the casters their shapes. Only the casters' layout holds any.
    pub(super) shapes: CasterShapes,
    /// The views whose pass targets the buckets' pick pipelines sample, as a mask of view places.
    pub(super) pick_views: u32,
    /// Every bucket's draws, in bucket order. Buckets are sorted by pipeline and by the vertex page
    /// of their mesh's first part, so the draws of one pipeline and page sit together, apart from
    /// the later parts of meshes split over several pages. The outlined layout lists every
    /// bucket's draws twice: with the pipeline that marks every part, then with the one that marks
    /// the parts that nothing hides.
    pub(super) draws: Vec<Draw>,
    /// Scratch for rebuilds of the outlined layout: the second draw of each bucket.
    second_draws: Vec<Draw>,
    /// Each scene slot's bucket, shown or hidden, or `NO_BUCKET` for a slot that draws nowhere
    /// or draws in the transparent pass. A slot of a mesh with levels names its base level's.
    pub(super) scene_buckets: Vec<u32>,
    /// Each bucket's level of detail: its level's error, the bucket of rows of the next coarser
    /// level and its fade bucket, or none for a bucket without levels.
    pub(super) level_links: Vec<LevelLink>,
    /// The level of each bucket, by bucket, which the levels debug view writes beside each entry.
    pub(super) bucket_levels: Vec<u32>,
    /// Every bucket that a level's rows draw in, or that a distance band's fade draws in, in bucket
    /// order: the buckets whose entries the staged levels' watches read.
    pub(super) level_buckets: Vec<u32>,
    /// The buckets whose mesh a view draws from its tree of cluster patches, with the object that
    /// draws each.
    pub(super) cluster_buckets: Vec<ClusterBucket>,
    /// The buckets of rows whose meshes draw pieces in their place, and the bounds of every piece,
    /// by its bucket's place after the first piece's bucket. The pieces' buckets follow every
    /// key's pair of buckets.
    pub(super) piece_sets: Vec<PieceSet>,
    pub(super) piece_bounds: Vec<Piece>,
    /// True while the levels debug view draws: each entry pairs with its level's code, and a source
    /// that the size rule or a draw range hid draws at its base level, marked.
    pub(super) codes: bool,
    /// Each scene slot's bucket, with 0 for the slots that draw in the transparent pass: the rows
    /// whose matrices the resident texture needs.
    pub(super) drawn_slots: Vec<u32>,
    /// True when a bucket draws without writing depth, so a background drawn after the objects
    /// would cover it where nothing lies behind it.
    pub(super) depthless: bool,
    /// The pipelines of the skinned objects that the layout leaves out until they are built.
    waiting: Vec<u32>,
    /// The pipelines that the layout's buckets need once a waiting switch of builds draws.
    coming: Vec<u32>,
    /// Bytes of one ring slot of draw records: the opaque draws' records, then room for the
    /// records of the transparent pass's draws, from [`Layout::sorted_records_at`] on.
    pub(super) draws_slot_bytes: u32,
    /// Where the transparent pass's records start in a ring slot.
    pub(super) sorted_records_at: u32,
    /// The room each view's culling output needs.
    pub(super) room: CullRoom,
    /// The capacity of the largest static batch, for the scratch space its clusters need.
    pub(super) largest_static: u32,
    pub(super) built: bool,
    /// The frame that last rebuilt the layout.
    pub(super) built_in: u32,
}

impl Layout {
    /// Adds the bytes that the layout's tables hold to the memory register.
    pub(super) fn account(&self, use_: &mut MemoryUse) {
        for array in [
            vec_bytes(&self.batches),
            vec_bytes(&self.buckets),
            vec_bytes(&self.draws),
            vec_bytes(&self.piece_sets),
            vec_bytes(&self.piece_bounds),
            vec_bytes(&self.second_draws),
            vec_bytes(&self.scene_buckets),
            vec_bytes(&self.level_links),
            vec_bytes(&self.level_buckets),
            vec_bytes(&self.cluster_buckets),
            vec_bytes(&self.drawn_slots),
            vec_bytes(&self.waiting),
            vec_bytes(&self.coming),
        ] {
            use_.add(array);
        }
        use_.add(self.object_ranges.memory_use());
    }

    /// An empty layout of buckets that draw `drawn`.
    pub(super) fn new(drawn: Drawn) -> Self {
        Self {
            drawn,
            ..Self::default()
        }
    }

    /// Uploads the table of object ranges after the layout built it again.
    pub(super) fn upload_object_ranges(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
    ) -> Result<(), RecordError> {
        if !std::mem::take(&mut self.ranges_pending) {
            return Ok(());
        }
        let (at, bytes) = arena.push(self.object_ranges.bytes())?;
        list.push(Op::WriteBuffer, &[SHARED.object_ranges, 0, at, bytes])?;
        Ok(())
    }

    /// Empties the buckets, for a layout that draws nothing until it is built again.
    pub(super) fn clear(&mut self) {
        self.depthless = false;
        self.buckets.clear();
        self.draws.clear();
        self.scene_buckets.clear();
        self.level_links.clear();
        self.level_buckets.clear();
        self.cluster_buckets.clear();
        self.batches.clear();
        self.waiting.clear();
        self.coming.clear();
        self.room = CullRoom::default();
        self.material_views = 0;
        self.shapes.clear();
        self.pick_views = 0;
    }

    /// The pipelines of the skinned objects that the layout leaves out, which must be built before
    /// they draw.
    pub(super) fn waiting(&self) -> &[u32] {
        &self.waiting
    }

    /// The pipelines that must be built before a waiting switch of builds draws.
    pub(super) fn coming(&self) -> &[u32] {
        &self.coming
    }

    pub(super) fn batch(&self, target: u32) -> Option<&BatchSlot> {
        self.batches.iter().find(|slot| slot.id.raw() == target)
    }

    /// Notes the levels that a view's culling placed entries in, for the staged levels that a
    /// loader waits on: a level whose bucket lists an entry was picked. A mesh that the layout
    /// draws at no level restarts its warm-up, so a page that loads a model before it draws it
    /// keeps its stages. `None` for a view that did not cull this frame resets every warm-up. Costs
    /// nothing while no loader waits.
    pub(super) fn note_stage_picks(
        &self,
        cull: Option<&BucketedCull>,
        watches: &mut StageWatches,
        frame: u64,
    ) {
        if watches.is_empty() {
            return;
        }
        let Some(cull) = cull else {
            watches.hold(frame, |_| false);
            return;
        };
        watches.hold(frame, |mesh| self.draws_mesh(mesh));
        let starts = cull.bucket_starts();
        for &bucket in &self.level_buckets {
            let at = bucket as usize;
            if starts.get(at + 1).copied().unwrap_or(0) > starts.get(at).copied().unwrap_or(0) {
                let (mesh, level) = key_level(self.buckets[at].mesh_key);
                watches.picked(mesh, level);
            }
        }
    }

    /// True when a bucket of the layout draws `mesh` at some level or draws its tree of cluster
    /// patches: a source of the mesh exists in the scene, whatever the view shows. A staged band's
    /// warm-up counts the frames that drew the tree, as a staged level's counts those that drew
    /// the level.
    fn draws_mesh(&self, mesh: u32) -> bool {
        self.level_buckets
            .iter()
            .any(|&bucket| key_level(self.buckets[bucket as usize].mesh_key).0 == mesh)
            || self
                .cluster_buckets
                .iter()
                .any(|cluster| cluster.mesh == mesh)
    }

    /// Assigns every source to a data texture and a bucket, from the frame's world state, with
    /// each draw's pipeline id from `pipelines`, for a pass that draws into `targets`. It reuses
    /// the layout's tables, which grow only with the scene. A scene of more than `limit` sources
    /// fails. With `draws.multi_draw`, one block of draw records serves each multi-draw call; else each
    /// draw has an aligned record of its own. While `shadows` has a pass on, the scene's receivers
    /// draw with pipelines that read the shadow maps, and the casters' layout holds the casters,
    /// whose draws get a pipeline for each pass of `shadows` in place of `targets`. The objects
    /// that `skins` skins draw with pipelines that skin in the vertex shader; those that it hides get
    /// no bucket, and the layout asks only for their pipelines. With a `prepass`, the
    /// scene's draws that the depth prepass draws get its pipelines too. The caller marks the
    /// layout built once the room it needs is made. While the motion pass draws into `motion`'s
    /// targets, the scene's draws get their motion pipelines too. The scene's layout picks the
    /// meshes that draw their trees of cluster patches; the casters' layout draws the trees of
    /// `scene_trees`, the scene's, whose buffers the scene's upload makes.
    #[allow(clippy::too_many_arguments)]
    #[optimize(size)]
    pub(super) fn rebuild(
        &mut self,
        settings: &SceneSettings,
        pipelines: &mut PipelineCache,
        skins: &Skins,
        targets: PassTargets,
        input: &FrameInput<'_>,
        limit: u32,
        draws: DeviceDraws,
        shadows: CasterPasses,
        prepass: Prepass,
        motion: Option<PassTargets>,
        key_counts: &mut KeyCounts,
        pick_targets: PassTargets,
        picking: bool,
        scene_trees: &[ClusterBucket],
    ) -> Result<(), RecordError> {
        let (scene, batches) = (input.scene, input.batches);
        self.scene_rows = scene.capacity() + 1;
        // The tables below grow with plain pushes, which cannot report a refused request. They keep
        // their room between rebuilds, so a rebuild of no more sources asks for nothing new.
        let rows: u32 = batches.iter().map(|(_, batch)| batch.capacity()).sum();
        let sources = self.scene_rows.saturating_add(rows);
        if sources > self.room_for_sources {
            keep_room(sources as usize * REBUILD_BYTES_PER_SOURCE).map_err(|_| {
                RecordError::OutOfMemory {
                    bytes: sources.saturating_mul(REBUILD_BYTES_PER_SOURCE as u32),
                }
            })?;
            self.room_for_sources = sources;
        }
        self.codes = self.drawn == Drawn::Scene && settings.debug_view() == DebugView::Levels;
        self.batches.clear();
        let (mut resident, mut streamed, mut clusters) = (self.scene_rows, 0u32, 0u32);
        let mut largest_static = 0;
        let mut value_rows = [0u32; 2];
        for (id, batch) in batches.iter() {
            // The overlays draw every batch from the resident texture, so a dynamic one on an
            // overlay leaves the ring of streamed textures alone.
            let dynamic = batch.is_dynamic() && !batches.in_overlay(batch);
            let rows = if dynamic {
                &mut streamed
            } else {
                &mut resident
            };
            let values = batch.has_row_values();
            self.batches.push(BatchSlot {
                id,
                dynamic,
                values,
                base: *rows,
                bucket: NO_BUCKET,
                mirror_bucket: NO_BUCKET,
                mixed: false,
                bucket_base: NO_BUCKET,
                levels: false,
                first_cluster: clusters,
            });
            *rows = rows.saturating_add(batch.capacity());
            if values {
                value_rows[usize::from(dynamic)] = *rows;
            }
            if !dynamic {
                clusters = clusters.saturating_add(cluster_room(batch.capacity()));
                largest_static = largest_static.max(batch.capacity());
            }
        }
        if resident.saturating_add(streamed) > limit {
            return Err(RecordError::TooManySources { limit });
        }
        self.resident_rows = resident;
        self.streamed_rows = streamed;
        [self.resident_value_rows, self.streamed_value_rows] = value_rows;
        self.cluster_rows = clusters.saturating_mul(CLUSTER_ROWS);
        self.largest_static = largest_static;
        if self.drawn == Drawn::Scene && settings.materials().reads_object_ids() {
            let key = |slot: &BatchSlot| slot.base | if slot.dynamic { STREAMED_KEY } else { 0 };
            let ranges = self.batches.iter().map(|slot| (key(slot), slot.id));
            self.object_ranges.build(self.scene_rows, ranges);
            self.ranges_pending = true;
        }

        let meshes = settings.meshes();
        let drawn = self.drawn;
        let skin = |key: DrawKey, slot: Option<usize>| {
            slot.and_then(|slot| skins.key(slot, key)).unwrap_or(key)
        };
        let key_of = |pipeline: Option<DrawKey>,
                      mesh: u32,
                      material: u32,
                      group: u32,
                      object: u32,
                      skinned: Option<usize>| {
            let pipeline = pipeline?;
            // A decal draws in the decal pass alone: no shadow, depth or outline.
            if pipeline.decal() {
                return None;
            }
            let page = meshes.parts(meshes.mesh(mesh - 1)?, false).first()?.page;
            match drawn {
                Drawn::Casters => {
                    // A masked caster tests its material's alpha, and a caster whose frame draws
                    // the tint map reads its material's transmitted color; the others draw with none.
                    let (caster, textures) = settings.caster_of(pipeline, material);
                    let material =
                        if caster.template == template::SHADOW_DEPTH && shadows.tint.is_none() {
                            CASTER_MATERIAL
                        } else {
                            material
                        };
                    let caster = match skinned {
                        Some(slot) => skins.caster_key(slot, caster, pipeline),
                        None => caster,
                    };
                    return Some((caster, textures, page, mesh, material, group));
                }
                Drawn::Outlined => {
                    let (every, _) = mask_keys(skin(pipeline, skinned));
                    return Some((every, 0, page, mesh, CASTER_MATERIAL, group));
                }
                Drawn::Tone => {
                    // A blended surface lets the scene behind it show, so the mask cannot say
                    // which surface owns a pixel. Such a material keeps the curve on the HDR
                    // path, as the docs record.
                    if pipeline.sorts() {
                        return None;
                    }
                    let visible = tone_key(skin(pipeline, skinned));
                    return Some((visible, 0, page, mesh, CASTER_MATERIAL, group));
                }
                Drawn::Scene | Drawn::Subsurface => {}
            }
            // Blended pairs, and pairs that let light through, draw in the transparent pass, which
            // sorts them on the job workers.
            if pipeline.sorts() {
                return None;
            }
            let receives = object & flags::RECEIVE_SHADOWS != 0;
            let pipeline = settings.receiving(pipeline, receives);
            let pipeline = settings.area_key(pipeline);
            let textures = settings.texture_group(material, pipeline);
            // The skin pass draws the pair with its own builds, which bind the same maps.
            let pipeline = match drawn {
                Drawn::Subsurface => skin_key(skin(pipeline, skinned))?,
                _ => skin(pipeline, skinned),
            };
            let pipeline = settings.lookup_key(pipeline, material);
            Some((pipeline, textures, page, mesh, material, group))
        };
        let group_of = |batch: &InstanceBatch| {
            if batch.is_dynamic() {
                STREAMED
            } else {
                RESIDENT
            }
        };
        let any_key = |slot: usize| {
            // An object on an overlay's layer draws in the overlays alone (see [`crate::overlay`]).
            if scene.in_overlay(slot) {
                return None;
            }
            let object = scene.flags()[slot];
            let own = scene.materials()[slot];
            let material = if drawn.overrides() {
                settings.drawn_material(own)
            } else {
                own
            };
            let left_out = match drawn {
                Drawn::Scene => false,
                Drawn::Casters => !shadows.any() || object & flags::CAST_SHADOWS == 0,
                Drawn::Outlined => object & flags::OUTLINED == 0,
                Drawn::Subsurface | Drawn::Tone if settings.only_casts(material) => true,
                Drawn::Subsurface => !settings.scatters(material),
                Drawn::Tone => !settings.keeps_display_color(material),
            };
            if left_out {
                return None;
            }
            let mesh = scene.meshes()[slot];
            let mirrored = scene.mirrored().get(slot as u32);
            let pipeline = (settings.pipeline_of(mesh, material))
                .map(|pipeline| pipeline.with_mirror(mirrored));
            key_of(pipeline, mesh, material, RESIDENT, object, Some(slot)).map(|key| {
                // A pipeline that culls no faces draws both sides, so it takes no mark.
                mark_mirrored(key, mirrored && settings.tells_mirror(&key, mesh, 0))
            })
        };
        let scene_key = |slot: usize| {
            if skins.hides(slot) {
                None
            } else {
                any_key(slot)
            }
        };
        // Instance batches cast and receive shadows as their shadow bits say, take no outlines,
        // and no animated instance skins them.
        let batch_keys = |batch: &InstanceBatch| -> Option<BatchBucketKeys> {
            if batches.in_overlay(batch) {
                return None;
            }
            let bits = batch.shadows();
            match drawn {
                Drawn::Casters if bits & flags::CAST_SHADOWS == 0 => return None,
                Drawn::Scene | Drawn::Casters => {}
                Drawn::Outlined | Drawn::Subsurface | Drawn::Tone => return None,
            }
            let (material, pipeline) = if drawn.overrides() {
                settings.drawn_batch_pipeline_of(batch)
            } else {
                (batch.material(), settings.batch_pipeline_of(batch))
            };
            let mirror = batch_row_mirror(batch);
            let pipeline = pipeline.map(|pipeline| pipeline.with_mirror(mirror == RowMirror::All));
            let key = key_of(
                pipeline,
                batch.mesh(),
                material,
                group_of(batch),
                bits,
                None,
            )?;
            let marks = mirror != RowMirror::None && settings.tells_mirror(&key, batch.mesh(), 0);
            Some(BatchBucketKeys::new(key, mirror, marks))
        };
        collect_bucket_keys(key_counts, scene, batches, scene_key, |_, batch| {
            batch_keys(batch)
        });
        // A morphed object draws its base level: a level carries no morph targets. A skinned
        // object may pick one when every level of its set draws the base mesh's own vertices, which
        // the skin moves and the level then names from indices of its own.
        let levels = settings.levels();
        // A mesh draws its tree of cluster patches in a camera's view and in each shadow view,
        // where one copy draws the bucket with triangles: the device draws many ranges in one call,
        // and the tree's walk needs a single world matrix. A mesh of several parts draws its tree
        // from a copy of its parts' vertices, only where flat values come from the first vertex.
        // Such a bucket draws no whole level, because its patches already cover the mesh at the
        // view's threshold. Elsewhere the mesh's whole levels draw. A caster draws its tree where
        // the scene's layout draws the same object's tree, whose buffers the scene's upload makes.
        let patches = settings.patches();
        let mut treed_keys: Vec<(BucketKey, u32)> = Vec::new();
        if draws.multi_draw && matches!(drawn, Drawn::Scene | Drawn::Casters) {
            for slot in 0..scene.capacity() as usize + 1 {
                let Some(key) = scene_key(slot) else {
                    continue;
                };
                if drawn == Drawn::Casters
                    && !scene_trees.iter().any(|tree| tree.object == slot as u32)
                {
                    continue;
                }
                let single = bucket_place(key_counts, &key).is_ok_and(|at| key_counts[at].1 == 1);
                if !single || patches.of(key.3).is_none() {
                    continue;
                }
                let Some(slot_mesh) = meshes.mesh(key.3.wrapping_sub(1)) else {
                    continue;
                };
                let lines = key.0.state & state_flags::LINE_LIST != 0;
                if lines || (meshes.joined_parts(slot_mesh).is_none() && !draws.split_trees) {
                    continue;
                }
                treed_keys.push((key, slot as u32));
            }
            sort_by_bucket(&mut treed_keys);
            treed_keys.dedup_by_key(|pair| pair.0);
        }
        let treed = |key: &BucketKey| bucket_place(&treed_keys, key).is_ok();
        let eligible = |key: &BucketKey| !treed(key) && levels.may_pick(key.3, key.0.permutation);
        // A level may name a material of its own, so its bucket key comes from the level's mesh and
        // material, while it keeps the fields of the bucket that names it: its group, and the
        // object's receive-shadows bit, which the base key's pipeline holds.
        let depth_stand_in = |key: &BucketKey| {
            key.4 == CASTER_MATERIAL
                && drawn != Drawn::Scene
                && key.0.template == template::SHADOW_DEPTH
        };
        let level_bucket = |key: &BucketKey, level: usize| {
            let (base, _) = key_level(key.3);
            let set = levels.of(base)?;
            let mesh = set.mesh(level);
            // A depth bucket holds a stand-in in place of its material, since it draws with none, so
            // the stand-in names no pipeline. A level that names no material keeps the bucket's
            // depth pipeline and takes its own mesh's vertex format.
            if set.material(level) == 0 && depth_stand_in(key) {
                let vertex_format = meshes.mesh(mesh - 1)?.format;
                let page = meshes.parts(meshes.mesh(mesh - 1)?, false).first()?.page;
                let pipeline = DrawKey {
                    vertex_format,
                    ..key.0
                };
                return Some((pipeline, key.1, page, level_key(base, level), key.4, key.5));
            }
            let material = match set.material(level) {
                0 => key.4,
                own => own,
            };
            let object = if key.0.receives_objects() {
                flags::RECEIVE_SHADOWS
            } else {
                0
            };
            // A batch's rows bring their own color and values to whichever level they draw.
            let row_values = key.0.permutation & permutation::ROW_VALUES != 0;
            let mut bucket = key_of(
                settings.rows_pipeline_of(mesh, material, row_values),
                mesh,
                material,
                key.5,
                object,
                None,
            )?;
            // The level draws the vertices that its base key's skin moves, so it keeps the
            // skin and morph bits that the scene gave that key. It also keeps the mirrored mark,
            // where it or a level after it needs one.
            bucket.0.permutation |= key.0.permutation & (permutation::SKIN | permutation::MORPH);
            let mirrored = key.0.state & state_flags::MIRRORED != 0;
            let marks = mirrored && settings.tells_mirror(&bucket, base, level);
            bucket = mark_mirrored(bucket, marks);
            bucket.3 = level_key(base, level);
            Some(bucket)
        };
        let builds = settings.switches().drawn();
        // The builds of the scene pass alone change: no other pass draws a fade or reads the prepass.
        let next = settings.switches().next().filter(|_| drawn == Drawn::Scene);
        let bands_fade = move |builds: Builds| drawn == Drawn::Scene && builds.bands;
        let fades = bands_fade(builds);
        // A measured level fades when the governed threshold is high enough that its switch shows.
        // It is a level's own hand-over, so it draws in every layout whose builds can fade, as a
        // hand-set level does.
        let measured_fades = builds.measured;
        // The keys whose sources draw in a distance band, which need a fade bucket beside each of
        // their levels only while the quality settings fade those bands.
        let mut ranged_keys: Vec<(BucketKey, u32)> = Vec::new();
        if fades || next.is_some_and(bands_fade) {
            for slot in 0..scene.capacity() as usize + 1 {
                let [start, end] = scene
                    .draw_ranges()
                    .get(slot * 2..slot * 2 + 2)
                    .map_or([0.0, f32::INFINITY], |range| [range[0], range[1]]);
                if start > 0.0 || end.is_finite() {
                    ranged_keys.extend(scene_key(slot).map(|key| (key, 0)));
                }
            }
            for (_, batch) in batches.iter() {
                if !batch_ranges(batches, batch).is_none()
                    && let Some(keys) = batch_keys(batch)
                {
                    ranged_keys.push((keys.plain, 0));
                    if let Some(mirrored) = keys.mirrored {
                        ranged_keys.push((mirrored, 0));
                    }
                }
            }
            sort_by_bucket(&mut ranged_keys);
            ranged_keys.dedup_by_key(|entry| entry.0);
        }
        let ranged = |key: &BucketKey| bucket_place(&ranged_keys, key).is_ok();
        let next_keys = next.map(|next| (next, key_counts.clone()));
        let whole = |material| settings.materials().draws_whole_shader(material);
        expand_level_keys(
            key_counts,
            levels,
            fades,
            measured_fades,
            self.codes,
            whole,
            ranged,
            eligible,
            &level_bucket,
        );
        self.depthless = key_counts
            .iter()
            .any(|&((pipeline, _, _, _, material, _), _)| {
                !pipeline.writes_depth() && !settings.only_casts(material)
            });

        // A pair that drops fragments draws its depth in the prepass with the mask entry of its
        // shading build: a masked or fading pair of one of the engine's own mesh templates, or a
        // masked custom material whose WGSL names its mask. A custom material that reads the
        // scene's depth stays out, as the prepass runs before the copy that its surface reads
        // exists.
        let materials = settings.materials();
        let names_mask = move |material: u32| {
            material != NO_MATERIAL && materials.names_its_mask_without_scene_depth(material - 1)
        };
        // A caster's two pipelines draw into the cascades and into the tiles.
        let pipelines_in = move |pipelines: &mut PipelineCache,
                                 key: DrawKey,
                                 material: u32,
                                 targets: PassTargets,
                                 prepass: Prepass|
              -> (u32, u32, u32) {
            match drawn {
                Drawn::Casters => shadows.pipelines(pipelines, key),
                // The camera's passes never draw a surface that only casts shadows.
                Drawn::Scene if settings.only_casts(material) => (0, 0, 0),
                Drawn::Scene => {
                    let custom = CustomDepth {
                        cuts_mask: key.cuts_in_prepass(names_mask(material)),
                        ..CustomDepth::default()
                    };
                    // The masked build runs the material's own surface function, so it also drops
                    // the pixels that the function discards.
                    let follows = custom.cuts_mask || !settings.materials().shapes_depth(material);
                    let (a, b) =
                        pipelines.opaque_with(key, targets, prepass.if_on(follows), custom);
                    (a, b, 0)
                }
                _ => {
                    let (a, b) = pipelines.opaque(key, targets, prepass);
                    (a, b, 0)
                }
            }
        };
        let pipelines_of = move |pipelines: &mut PipelineCache, key: DrawKey, material: u32| {
            let (a, b, _) = pipelines_in(pipelines, key, material, targets, prepass);
            (a, b)
        };
        let alone = drawn == Drawn::Scene && builds.alone;
        // A bucket that fades with a build that can never draw leaves its levels to switch at once.
        if pipelines.lacks_any() && !self.codes {
            drop_lost_fades(key_counts, |key, material| {
                let (shading, _) = pipelines_of(pipelines, key, material);
                pipelines.lacks(shading)
            });
        }
        self.coming.clear();
        if let Some((next, mut keys)) = next_keys {
            // The skinned objects that still wait for their first builds may appear with the switch.
            let hidden = (0..self.scene_rows as usize).filter(|&slot| skins.hides(slot));
            keys.extend(hidden.filter_map(any_key).map(|key| (key, 1)));
            expand_level_keys(
                &mut keys,
                levels,
                bands_fade(next),
                next.measured,
                self.codes,
                whole,
                ranged,
                eligible,
                &level_bucket,
            );
            let targets = next.targets(targets);
            let prepass = Prepass::OwnVertexShader.if_on(next.prepass);
            for &((pipeline, _, _, _, material, _), _) in &keys {
                let (first, depth, tint) =
                    pipelines_in(pipelines, pipeline, material, targets, prepass);
                let alone = next.alone.then(|| pipelines.alone(first, depth));
                let ids = [first, depth, tint, alone.unwrap_or(0)];
                self.coming.extend(ids.into_iter().filter(|&id| id != 0));
            }
        }
        if settings.lists_fades() {
            for (pipeline, material) in measured_fade_pipelines(key_counts, levels, whole) {
                let (first, prepass) = pipelines_of(pipelines, pipeline, material);
                if alone {
                    pipelines.alone(first, prepass);
                }
            }
        }
        self.waiting.clear();
        for slot in 0..self.scene_rows as usize {
            if !skins.hides(slot) {
                continue;
            }
            if let Some((pipeline, _, _, _, material, _)) = any_key(slot) {
                let (first, prepass) = pipelines_of(pipelines, pipeline, material);
                // The outlined layout's buckets draw with both pipelines of the outline mask.
                let second = (drawn == Drawn::Outlined)
                    .then(|| pipelines.id(mask_keys(pipeline).1.in_pass(targets)));
                let alone = alone.then(|| pipelines.alone(first, prepass));
                self.waiting.extend(
                    [first, prepass, alone.or(second).unwrap_or(0)]
                        .into_iter()
                        .filter(|&id| id != 0),
                );
            }
        }

        self.buckets.clear();
        self.draws.clear();
        self.second_draws.clear();
        self.level_links.clear();
        self.bucket_levels.clear();
        self.level_buckets.clear();
        self.cluster_buckets.clear();
        self.piece_sets.clear();
        self.piece_bounds.clear();
        self.material_views = 0;
        self.shapes.clear();
        self.pick_views = 0;
        // The buckets of pieces follow every key's pair of buckets, with what each copies of its
        // key's bucket of rows.
        let mut piece_buckets: Vec<Bucket> = Vec::new();
        let first_piece_bucket = 2 * key_counts.len() as u32;
        // The most words that the pieces' buckets list in a view: each copy of a key may list
        // again in each of its pieces.
        let mut piece_words = 0u32;
        for &(key, key_sources) in key_counts.iter() {
            let (pipeline, textures, _, mesh, material, group) = key;
            let mesh = levels
                .mesh_of_key(mesh)
                .expect("level keys name known levels");
            let slot = meshes.mesh(mesh - 1).expect("keys name known meshes");
            // A surface that only casts shadows changes no pixel of a camera's passes, so its buckets
            // get no draw. The buckets stay, because the shadow maps read the rows, the levels and
            // the trees that they keep up to date.
            let unseen = drawn == Drawn::Scene && settings.only_casts(material);
            let motion_key = motion
                .filter(|_| drawn == Drawn::Scene && !unseen)
                .and_then(|targets| Some((settings.motion_of(pipeline, material)?, targets)));
            let (motion_pipeline, motion_textures) = motion_key
                .map_or((0, 0), |((key, group), targets)| {
                    (pipelines.id(key.in_pass(targets)), group)
                });
            let moves = motion_key.is_some_and(|((key, _), _)| {
                pipeline.permutation & (permutation::SKIN | permutation::MORPH) != 0
                    || key.permutation & permutation::MOTION != 0
            });
            // GPU picking draws this key's parts with the pick template, or with a custom
            // material's pick builds, which repeat its vertex offset.
            let (pick, pick_textures) = match (picking, drawn) {
                (true, Drawn::Scene) if !unseen => {
                    match crate::pick::key_of(pipeline, settings.sways(material), true) {
                        Some((key, maps)) => (
                            pipelines.id(key.in_pass(pick_targets)),
                            if maps { textures } else { 0 },
                        ),
                        None => (0, 0),
                    }
                }
                _ => (0, 0),
            };
            let (first, prepass, tint) =
                pipelines_in(pipelines, pipeline, material, targets, prepass);
            // Each key's bucket of rows is at twice its place in the keys.
            let bands = |key: &BucketKey| fades && ranged(key);
            let links = links_of(
                key,
                &*key_counts,
                levels,
                self.codes,
                measured_fades,
                bands,
                eligible,
                &level_bucket,
            );
            // A fade bucket lists each entry with its fade value, and a bucket of leaf cards with
            // its card word.
            let pairs = is_fade_key(&key) || links.card.on();
            self.level_links.push(LevelLink {
                value: links.value,
                switch: links.switch,
                next: links.next.map_or(NO_LINK, |key| 2 * key),
                fade: links.fade.map_or(NO_LINK, |key| 2 * key),
                at_once: links.at_once,
                card: links.card,
            });
            self.level_links.push(LevelLink::NONE);
            let second = (drawn == Drawn::Outlined)
                .then(|| pipelines.id(mask_keys(pipeline).1.in_pass(targets)));
            let lines = pipeline.state & state_flags::LINE_LIST != 0;
            // A surface that writes no color holds back what lies behind it, so its draws come
            // before the surfaces that write color. Only the scene's own layout draws them.
            let holdout =
                drawn == Drawn::Scene && pipeline.state & state_flags::NO_COLOR_WRITE != 0;
            let cluster_object = bucket_place(&treed_keys, &key)
                .ok()
                .map(|at| treed_keys[at].1);
            // A camera's view culls each piece of a mesh with pieces on its own, where the piece's
            // bounds hold: the vertices stay where the mesh puts them, unmoved by a skin, morph
            // targets, a displacement or a custom vertex offset. A draw of lines and a tree of
            // cluster patches keep the whole list. The cone test also needs the pipeline to drop
            // back faces.
            let pieces = meshes.pieces(mesh - 1);
            // A mesh of leaf cards grows its cards past the bounds of its pieces, so it draws whole.
            let pieced = drawn == Drawn::Scene
                && !unseen
                && pipeline.permutation & permutation::CARDS == 0
                && (2..=crate::pieces::MAX_PIECES).contains(&pieces.len())
                && cluster_object.is_none()
                && !lines
                && pipeline.permutation & (permutation::SKIN | permutation::MORPH) == 0
                && !pipeline.places_own_vertices();
            let culls_back =
                pipeline.state & (state_flags::CULL_NONE | state_flags::CULL_FRONT) == 0;
            let pipeline = first;
            let alone = if alone {
                pipelines.alone(first, prepass)
            } else {
                first
            };
            for shift in [0, CLUSTER_SHIFT] {
                let bucket = self.buckets.len() as u32;
                self.buckets.push(Bucket {
                    material,
                    mesh_key: key.3,
                    group,
                    shift,
                    moves,
                });
                // Only the bucket of rows draws a tree: its patches name the mesh's triangles, not
                // clusters of the sources.
                let mut cluster = None;
                let sole = if shift == 0 { cluster_object } else { None };
                if let Some(object) = sole {
                    cluster = Some(self.cluster_buckets.len() as u32);
                    self.cluster_buckets.push(ClusterBucket {
                        bucket,
                        mesh: key.3,
                        object,
                        own_vertices: meshes.joined_parts(slot).is_none(),
                    });
                }
                self.bucket_levels.push(key_level(key.3).1 as u32);
                // The pass targets that this key's material samples, so a pass that draws it waits
                // for the pass that writes them.
                if textures != 0 {
                    let sampled = settings.textures().group_pass_views(textures);
                    self.material_views |= sampled;
                }
                if drawn == Drawn::Casters {
                    settings.note_shape(&mut self.shapes, key.0, textures, material, false);
                }
                if motion_textures != 0 {
                    self.material_views |= settings.textures().group_pass_views(motion_textures);
                }
                if pick != 0 && pick_textures != 0 {
                    self.pick_views |= settings.textures().group_pass_views(pick_textures);
                }
                if pieced && shift == 0 {
                    let words = if pairs { 2 } else { 1 };
                    piece_words = piece_words
                        .saturating_add(key_sources.saturating_mul(words * pieces.len() as u32));
                    let first_piece = first_piece_bucket + piece_buckets.len() as u32;
                    self.piece_sets.push(PieceSet {
                        bucket,
                        first: first_piece,
                        count: pieces.len() as u32,
                        texture: group,
                        pairs,
                        mesh: mesh - 1,
                    });
                    for piece in pieces {
                        piece_buckets.push(Bucket {
                            material,
                            mesh_key: key.3,
                            group,
                            shift: 0,
                            moves,
                        });
                        let [x, y, z, cutoff] = piece.cone;
                        // A material that draws back faces shows the piece from either side.
                        let cutoff = if culls_back { cutoff } else { 1.0 };
                        self.piece_bounds.push(Piece {
                            cone: [x, y, z, cutoff],
                            ..*piece
                        });
                    }
                    crate::pieces::piece_parts(meshes.piece_parts(mesh - 1), pieces, |k, part| {
                        self.draws.push(Draw {
                            pipeline,
                            alone,
                            prepass,
                            tint,
                            textures,
                            motion: motion_pipeline,
                            motion_textures,
                            page: part.page,
                            bucket: first_piece + k,
                            index_count: part.index_count,
                            first_index: part.first_index,
                            pairs,
                            pick,
                            pick_textures,
                            holdout,
                            cluster: None,
                        });
                    });
                    continue;
                }
                // A tree's one draw stands for every part, since its patches cover the whole mesh.
                let parts = meshes.parts(slot, lines);
                let parts = if unseen {
                    &[]
                } else if cluster.is_some() {
                    &parts[..parts.len().min(1)]
                } else {
                    parts
                };
                for part in parts {
                    let draw = Draw {
                        pipeline,
                        alone,
                        prepass,
                        tint,
                        textures,
                        motion: motion_pipeline,
                        motion_textures,
                        page: part.page,
                        bucket,
                        index_count: part.index_count,
                        first_index: part.first_index,
                        pairs,
                        pick,
                        pick_textures,
                        holdout,
                        cluster,
                    };
                    self.draws.push(draw);
                    if let Some(second) = second {
                        self.second_draws.push(Draw {
                            pipeline: second,
                            ..draw
                        });
                    }
                }
            }
        }
        for (k, bucket) in piece_buckets.iter().enumerate() {
            let set = self
                .piece_sets
                .iter()
                .rfind(|set| set.first <= first_piece_bucket + k as u32)
                .expect("each piece's bucket belongs to a set");
            self.bucket_levels
                .push(self.bucket_levels[set.bucket as usize]);
            self.level_links.push(LevelLink::NONE);
            self.buckets.push(*bucket);
        }
        // A surface that writes no color draws before the ones that do, so its depth holds back
        // their color. The sort keeps each pipeline's draws together for the multi-draw runs.
        self.draws.sort_by_key(|draw| !draw.holdout);
        self.draws.extend_from_slice(&self.second_draws);
        // The buckets whose entries belong to a level, or to a distance band's fade: each is a
        // level's own bucket or a bucket that a level's link names.
        for (bucket, link) in self.level_links.iter().enumerate() {
            for target in [link.next, link.fade] {
                if target != NO_LINK {
                    self.level_buckets.push(bucket as u32);
                    self.level_buckets.push(target);
                }
            }
        }
        self.level_buckets.sort_unstable();
        self.level_buckets.dedup();
        // A key's bucket of rows; its bucket of clusters is the next one.
        let counts = &*key_counts;
        let bucket_of =
            |key: Option<BucketKey>| bucket_of(counts, key).map_or(NO_BUCKET, |key| 2 * key);
        self.scene_buckets.clear();
        for slot in 0..self.scene_rows as usize {
            self.scene_buckets.push(bucket_of(scene_key(slot)));
        }
        for ((_, batch), slot) in batches.iter().zip(&mut self.batches) {
            let keys = batch_keys(batch);
            let plain = keys.map_or(NO_BUCKET, |keys| bucket_of(Some(keys.plain)));
            let mirrored = keys
                .and_then(|keys| keys.mirrored)
                .map_or(NO_BUCKET, |key| bucket_of(Some(key)));
            slot.bucket = plain;
            slot.mirror_bucket = mirrored;
            slot.mixed = mirrored != NO_BUCKET;
            slot.bucket_base = NO_BUCKET;
            if slot.mixed {
                slot.bucket_base = self.scene_buckets.len() as u32;
                for row in 0..batch.capacity() {
                    let chosen = if batch.row_mirrored(row) {
                        mirrored
                    } else {
                        plain
                    };
                    self.scene_buckets.push(chosen);
                }
            }
        }
        let mut runs = self.scene_rows.div_ceil(CULL_CHUNK);
        let mut batch_rows = 0u32;
        // Runs whose rows pick levels look their buckets up, as the scene's runs do.
        let mut by_row = self.scene_rows.div_ceil(CULL_CHUNK);
        let links = &self.level_links;
        let picks = |bucket: u32| links.get(bucket as usize).is_some_and(LevelLink::picks);
        // A run whose rows draw in a distance band looks each row up too, even without levels.
        let scene_ranges = scene.any_draw_range();
        // Rows that fade list two pairs of words in place of one entry, and a row inside a
        // distance band's edge lists its entry and a fade value.
        // A levels debug view pairs every source with its level code, so every run lists pairs,
        // while a band and a hidden mark take the same room as a fade.
        let mut fading_rows = if self.codes
            || picks_any(&self.scene_buckets[..self.scene_rows as usize], links)
            || scene_ranges
        {
            self.scene_rows
        } else {
            0
        };
        for ((_, batch), slot) in batches.iter().zip(&mut self.batches) {
            let picked = picks(slot.bucket);
            let ranged = !batch_ranges(batches, batch).is_none();
            slot.levels = picked || ranged || self.codes;
            if slot.bucket != NO_BUCKET {
                let chunks = batch.capacity().div_ceil(CULL_CHUNK);
                runs += chunks;
                batch_rows = batch_rows.saturating_add(batch.capacity());
                if slot.mixed || slot.levels {
                    by_row += chunks;
                    fading_rows = fading_rows.saturating_add(batch.capacity());
                }
            }
        }
        let fading_words = fading_rows.saturating_mul(3);

        // The ring slot of draw records: one block per multi-draw call, or one aligned record per
        // draw.
        self.draws_slot_bytes = if draws.multi_draw {
            let mut calls = 0;
            let mut start = 0;
            while start < self.draws.len() {
                let run = run_end(&self.draws, start) - start;
                calls += (run as u32).div_ceil(sizes::MULTI_DRAW_RECORDS);
                start += run;
            }
            // A tree's draw takes a call for each block of its chosen ranges, which a view's walk
            // fills. Every patch of the tree is the most that a walk chooses, so its blocks bound
            // the calls that the view's records need. A tree that shares its run with another draw
            // splits that run, which costs one call more.
            for cluster in &self.cluster_buckets {
                let patches = patches.of(cluster.mesh).map_or(0, |tree| tree.len() as u32);
                calls += patches.div_ceil(sizes::MULTI_DRAW_RECORDS) + 1;
            }
            calls.max(1) * MULTI_DRAW_BLOCK_BYTES
        } else {
            (self.draws.len() as u32).max(1) * OFFSET_ALIGNMENT
        };
        self.sorted_records_at = self.draws_slot_bytes;
        // A cascade lists at most the scene's rows and the rows of the batches that cast, and the
        // outline and subsurface views the scene's rows, as batches take neither.
        let listed = match drawn {
            Drawn::Scene => resident.saturating_add(streamed),
            Drawn::Casters | Drawn::Outlined | Drawn::Subsurface | Drawn::Tone => {
                self.scene_rows.saturating_add(batch_rows)
            }
        };
        self.room = CullRoom {
            rows: listed
                .saturating_add(fading_words)
                .saturating_add(piece_words),
            runs,
            by_row,
            buckets: self.buckets.len() as u32,
            batches: self.batches.len() as u32,
        };
        Ok(())
    }
}

/// True when a scene slot's bucket has coarser levels or thins its leaf cards.
fn picks_any(scene_buckets: &[u32], links: &[LevelLink]) -> bool {
    scene_buckets
        .iter()
        .any(|&bucket| links.get(bucket as usize).is_some_and(LevelLink::picks))
}

impl Layout {
    /// True when some scene slot picks its level or thins its cards.
    pub(super) fn scene_picks(&self) -> bool {
        picks_any(
            &self.scene_buckets[..self.scene_rows as usize],
            &self.level_links,
        )
    }

    /// Makes room in each ring slot of draw records for `bytes` bytes of the transparent and decal
    /// passes' records, after the opaque draws' records, and marks the scene slots in `sorted` and
    /// `decals` as rows that draw.
    pub(super) fn add_sorted(&mut self, bytes: u32, sorted: &[u32], decals: &[u32]) {
        self.draws_slot_bytes = self.sorted_records_at + bytes;
        self.drawn_slots.clear();
        self.drawn_slots
            .extend_from_slice(&self.scene_buckets[..self.scene_rows as usize]);
        for &slot in sorted.iter().chain(decals) {
            self.drawn_slots[slot as usize] = 0;
        }
    }
}

/// The end of the run of draws that starts at `start`: the draws that share both its pipelines,
/// its maps' bind group and its vertex page.
pub(super) fn run_end(draws: &[Draw], start: usize) -> usize {
    let first = draws[start];
    draws[start..]
        .iter()
        .position(|d| {
            d.pipeline != first.pipeline
                || d.prepass != first.prepass
                || d.textures != first.textures
                || d.motion != first.motion
                || d.motion_textures != first.motion_textures
                || d.pick != first.pick
                || d.page != first.page
        })
        .map_or(draws.len(), |n| start + n)
}

/// A static batch's clusters, kept across layout rebuilds by the batch's id.
#[derive(Debug, Default)]
pub(super) struct ClusterSet {
    id: Handle,
    pub(super) clusters: RowClusters,
    /// True when the clusters match the batch's rows in both world buffers.
    current: bool,
    /// True when the batch's rows, as they rest, lie in more cells than its room for clusters
    /// allows, so it culls row by row until it changes.
    unfit: bool,
    /// True when the cluster texture holds the clusters' order at the batch's place.
    uploaded: bool,
}

/// Every static batch's clusters, at its batch's table slot, and the scratch space that building
/// them needs.
#[derive(Debug, Default)]
pub(super) struct Clusters {
    sets: Vec<ClusterSet>,
    scratch: ClusterScratch,
}

impl Clusters {
    /// The clusters of the batch in a layout slot.
    pub(super) fn set(&self, slot: &BatchSlot) -> &ClusterSet {
        &self.sets[slot.id.slot() as usize]
    }

    /// The rows of the batch in a layout slot in cluster order, while its clusters are current.
    pub(super) fn current_order(&self, slot: &BatchSlot) -> Option<&[u32]> {
        let set = self.sets.get(slot.id.slot() as usize)?;
        (set.id == slot.id && set.current).then(|| set.clusters.order())
    }

    /// Makes a static batch's clusters stale after its rows changed in a frame that culls them row
    /// by row, such as a batch of both signs. They are built again when the batch next culls by
    /// cluster.
    pub(super) fn leave(&mut self, slot: &BatchSlot) {
        if let Some(set) = self.sets.get_mut(slot.id.slot() as usize)
            && set.id == slot.id
        {
            set.current = false;
            set.unfit = false;
        }
    }

    /// Makes every batch's clusters stale, after a frame that did not look at the rows that changed
    /// in it. Each batch at rest builds its clusters again when a frame next refreshes them.
    pub(super) fn go_stale(&mut self) {
        for set in &mut self.sets {
            set.current = false;
            set.unfit = false;
        }
    }

    /// Keeps a static batch's clusters in step with its rows: they go stale while the batch
    /// changes, and once it is at rest, with `active` rows whose spheres are `spheres` and whose
    /// cells are `cells`, they are built again, to upload their order. Returns the number of
    /// clusters while they are current. Rows spread over more cells than the batch's room for
    /// clusters allows get none, and cull row by row.
    pub(super) fn refresh(
        &mut self,
        slot: &BatchSlot,
        at_rest: bool,
        spheres: SphereArrays<'_>,
        active: u32,
        cells: RowCells<'_>,
    ) -> Option<u32> {
        let set = &mut self.sets[slot.id.slot() as usize];
        if !at_rest {
            set.current = false;
            set.unfit = false;
        } else if !set.current && !set.unfit {
            set.current = set
                .clusters
                .build(spheres, active, cells, &mut self.scratch);
            set.unfit = !set.current;
            set.uploaded = false;
        }
        set.current.then(|| set.clusters.len())
    }

    /// Makes room for the clusters of every static batch after a layout rebuild. Each batch keeps
    /// its clusters at its table slot, so a rebuild keeps clusters that are still good. Their
    /// places in the cluster texture may have moved, so each uploads again.
    pub(super) fn prepare(
        &mut self,
        batches: &BatchTable,
        layout: &Layout,
    ) -> Result<(), TryReserveError> {
        let slots = batches
            .iter()
            .map(|(id, _)| id.slot() + 1)
            .max()
            .unwrap_or(0) as usize;
        if self.sets.len() < slots {
            self.sets.try_reserve(slots - self.sets.len())?;
            self.sets.resize_with(slots, ClusterSet::default);
        }
        // A slot whose batch is gone gives its clusters back, so a destroyed batch's rows hold no
        // memory while its slot waits for another batch.
        for set in &mut self.sets {
            if !set.id.is_none() && batches.get(set.id).is_err() {
                *set = ClusterSet::default();
            }
        }
        for (id, batch) in batches.iter().filter(|(_, batch)| !batch.is_dynamic()) {
            let set = &mut self.sets[id.slot() as usize];
            if set.id != id {
                set.id = id;
                set.current = false;
            }
            set.uploaded = false;
            set.clusters.try_reserve(batch.capacity())?;
        }
        self.scratch.try_reserve(layout.largest_static)
    }

    /// The static batches that cull by cluster in the scene's layout or in the casters' layout,
    /// as the scene's layout places them. A blended batch that casts shadows has a bucket in the
    /// casters' layout alone. Both layouts list the same batches in the same order, at the same
    /// places in the cluster texture.
    fn clustered<'a>(
        layout: &'a Layout,
        casters: &'a Layout,
    ) -> impl Iterator<Item = &'a BatchSlot> {
        layout.batches.iter().enumerate().filter_map(|(k, slot)| {
            (slot.clustered() || casters.batches.get(k).is_some_and(BatchSlot::clustered))
                .then_some(slot)
        })
    }

    /// The static batches whose current clusters the cluster texture does not hold yet, with
    /// their cluster sets.
    fn uploads<'a>(
        &'a self,
        layout: &'a Layout,
        casters: &'a Layout,
    ) -> impl Iterator<Item = (&'a BatchSlot, &'a ClusterSet)> {
        Self::clustered(layout, casters)
            .map(|slot| (slot, self.set(slot)))
            .filter(|(_, set)| set.current && !set.uploaded)
    }

    /// The bytes that the next [`Clusters::upload`] copies into the arena.
    pub(super) fn pending_bytes(&self, layout: &Layout, casters: &Layout) -> usize {
        self.uploads(layout, casters)
            .map(|(_, set)| set.clusters.order().len() * 4)
            .sum()
    }

    /// Writes the cluster order of each static batch whose clusters are new, or moved in the
    /// cluster texture. Each entry becomes the row's place in the resident texture, and the end
    /// of the last cluster stays [`NO_ROW`].
    pub(super) fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        layout: &Layout,
        casters: &Layout,
    ) -> Result<(), RecordError> {
        for (slot, set) in self.uploads(layout, casters) {
            let order = set.clusters.order();
            let (at, bytes) = arena.push_zeroed(order.len() * 4)?;
            for (k, &row) in order.iter().enumerate() {
                let source = if row == NO_ROW {
                    NO_ROW
                } else {
                    slot.base + row
                };
                put_u32(bytes, k, source);
            }
            let rows = TextureRows::indices(slot.first_cluster * CLUSTER_ROWS, order.len() as u32);
            write_rows(list, ids::CLUSTERS, rows, at)?;
        }
        for slot in Self::clustered(layout, casters) {
            let set = &mut self.sets[slot.id.slot() as usize];
            set.uploaded |= set.current;
        }
        Ok(())
    }
}
