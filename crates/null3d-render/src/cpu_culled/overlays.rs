//! The overlays of the WebGL2 builder (see [`crate::overlay`]). Each overlay is a view of its own,
//! with a ring of frame uniforms, an index list and draw records, whose rows the job workers sort.
//! Its rows come from the resident texture, those of dynamic batches too, so a batch on an overlay
//! never turns the ring of streamed textures that the scene's views draw from.
//!
//! What a frame uploads here goes into the overlays' own arena, and the builder marks the words
//! that upload it, so a menu that changes leaves the scene's still view as it is. A still overlay
//! uploads nothing.

use null3d_core::snapshot::SCENE_TARGET;
use null3d_gpu::drawlist::DrawList;

use super::cull::Culling;
use super::data::{matrices_of, write_matrices, write_row_values};
use super::ids;
use super::layout::{Drawn, Layout};
use super::opaque::{LitTextures, Opaque, PatchView, ViewUpload};
use super::transparent::Transparent;
use crate::frame::{
    FrameInput, MeshBuffers, OverlayUploads, RecordError, SceneSettings, drawn_rows, joined_rows,
    out_of_memory,
};
use crate::overlay::MAX_OVERLAYS;
use crate::particles::ParticlePass;
use crate::sorted::{SortedLayout, SortedRows};
use crate::vertex_draws::VertexDrawTable;
use crate::view::{ViewFrame, ViewId};

/// The overlays' layout, each overlay's rows, and its GPU objects.
pub(super) struct OverlayPass {
    /// The pairs that the overlays draw.
    pub(super) layout: SortedLayout,
    pub(super) draws: Transparent,
    /// The size of a ring slot of draw records. The overlays draw no opaque bucket, so it holds
    /// none.
    records: Layout,
    views: Opaque,
    culling: Culling,
    /// Each overlay's values for the frame, by place, or `None` where it draws nothing.
    frames: Vec<Option<ViewFrame>>,
    /// The overlays whose frame groups bind the camera's current textures, as a mask of places.
    groups: u32,
    /// The overlays whose instance groups bind the current textures of rows, as a mask.
    rows_bound: u32,
    /// The settings' version that the last frame drew.
    version: u32,
    /// What each overlay drew in the last frame, by place (see [`SortedView::stamp`]).
    ///
    /// [`SortedView::stamp`]: crate::sorted::SortedView::stamp
    stamps: [u64; MAX_OVERLAYS],
}

/// What an overlay upload reads of the scene's own upload in the same frame.
pub(super) struct RowTextures<'a> {
    /// The scene's layout, which places the batches' rows in the resident texture.
    pub(super) layout: &'a Layout,
    /// The textures of skins and morph targets, which the instance groups bind.
    pub(super) skins: Option<[u32; 4]>,
    /// True when a texture of rows is new.
    pub(super) remade: bool,
    /// True when the scene's upload wrote every row, those of the overlays too.
    pub(super) everything: bool,
    /// The most rows of a texture.
    pub(super) limit: u32,
}

impl OverlayPass {
    pub(super) fn new(multi_draw: bool) -> Self {
        Self {
            layout: SortedLayout::overlays(),
            draws: Transparent::new(multi_draw),
            records: Layout::new(Drawn::Scene),
            views: Opaque::new(ViewId::overlay(0), multi_draw),
            culling: Culling::new(ViewId::overlay(0)),
            frames: Vec::new(),
            groups: 0,
            rows_bound: 0,
            version: 0,
            stamps: [0; MAX_OVERLAYS],
        }
    }

    /// Sizes a ring slot of draw records after the layout was rebuilt, whose lists may name other
    /// rows now.
    pub(super) fn rebuilt(&mut self, multi_draw: bool) {
        let bytes = Transparent::records_bound(&self.layout, multi_draw);
        self.records.draws_slot_bytes = bytes;
        self.culling.forget_lists();
    }

    /// Finds each overlay's values for the frame and makes room for its rows. Returns true when one
    /// draws something.
    pub(super) fn prepare(
        &mut self,
        settings: &SceneSettings,
        input: &FrameInput<'_>,
    ) -> Result<bool, RecordError> {
        self.frames.clear();
        if !settings.overlays().any() {
            return Ok(false);
        }
        let clocked = self.layout.reads_clock();
        let places = settings.overlays().places();
        for place in 0..places {
            self.frames
                .push(settings.overlay_frame(place, input, clocked));
        }
        self.draws
            .reserve(&self.layout, places)
            .and_then(|()| self.culling.reserve_overlays(&self.layout, places))
            .map_err(out_of_memory)?;
        Ok(!self.layout.is_empty() && self.frames.iter().any(Option::is_some))
    }

    /// The camera's frame groups were made again, so each overlay's groups bind the new textures
    /// before it draws next.
    pub(super) fn forget_groups(&mut self) {
        self.groups = 0;
    }

    /// Makes what the overlays that draw lack: the ring of frame uniforms, and the frame groups,
    /// which bind `lit` as the camera's groups do.
    #[optimize(size)]
    pub(super) fn bind(
        &mut self,
        list: &mut DrawList,
        lit: LitTextures,
    ) -> Result<(), RecordError> {
        if self.layout.is_empty() || self.frames.iter().all(Option::is_none) {
            return Ok(());
        }
        self.views.add_views(list, self.frames.len())?;
        for place in 0..self.frames.len() {
            if self.groups & 1 << place == 0 {
                let lit = LitTextures { tint: 0, ..lit };
                Opaque::bind_frame(list, ViewId::overlay(place), Some(lit))?;
                self.groups |= 1 << place;
            }
        }
        Ok(())
    }

    /// Sorts each overlay's rows and uploads what changed: the rows themselves, its uniform, its
    /// index list and its draw records.
    #[optimize(size)]
    pub(super) fn upload(
        &mut self,
        list: &mut DrawList,
        over: &mut OverlayUploads,
        settings: &SceneSettings,
        input: &FrameInput<'_>,
        rows: &RowTextures<'_>,
    ) -> Result<(), RecordError> {
        let version = settings.overlays().version();
        over.changed |= std::mem::replace(&mut self.version, version) != version
            || input.scene.overlay_rows_changed()
            || input.batches.overlay_changed();
        if rows.remade {
            self.rows_bound = 0;
        }
        if self.layout.is_empty() {
            return Ok(());
        }
        let start = list.len();
        // A hidden overlay's rows upload too, so they are there when it shows again.
        if !rows.everything && !input.snapshot.overflowed() {
            self.upload_rows(list, input, rows.layout)?;
        }
        if self.frames.iter().any(Option::is_some) {
            // A material that reads the time draws another picture in every frame.
            over.changed |= self.layout.reads_clock();
            self.upload_views(list, over, settings, input, rows)?;
        }
        over.mark(start..list.len());
        Ok(())
    }

    /// Uploads the overlays' world matrices and row values that changed into the resident textures,
    /// which the scene's own upload leaves out.
    #[optimize(size)]
    fn upload_rows(
        &self,
        list: &mut DrawList,
        input: &FrameInput<'_>,
        layout: &Layout,
    ) -> Result<(), RecordError> {
        let parity = input.parity();
        let matrices = input.scene.world(parity).matrices();
        let write = |list: &mut DrawList, (first, rows): (u32, u32)| {
            write_matrices(
                list,
                ids::RESIDENT,
                first,
                matrices_of(matrices, first, rows),
            )
        };
        let slots = self.layout.scene_slots();
        let draws = |slot: usize| slots.binary_search(&(slot as u32)).is_ok();
        let mut span: Option<(u32, u32)> = None;
        for range in input.snapshot.uploads() {
            if range.target == SCENE_TARGET {
                let end = input.scene.capacity() as usize + 1;
                let Some((start, count)) = drawn_rows(draws, end, range.start, range.count) else {
                    continue;
                };
                span = match span.and_then(|span| joined_rows(span, start, count)) {
                    Some(joined) => Some(joined),
                    None => {
                        if let Some(span) = span {
                            write(list, span)?;
                        }
                        Some((start, count))
                    }
                };
                continue;
            }
            let Some(slot) = layout.batch(range.target) else {
                continue;
            };
            let Ok(batch) = input.batches.get(slot.id) else {
                continue;
            };
            if !input.batches.in_overlay(batch) {
                continue;
            }
            let rows = batch.world(parity);
            let changed = matrices_of(rows.matrices(), range.start, range.count);
            write_matrices(list, ids::RESIDENT, slot.base + range.start, changed)?;
            if slot.values {
                write_row_values(
                    list,
                    ids::RESIDENT_VALUES,
                    slot.base,
                    rows.row_values(),
                    range.start,
                    range.count,
                )?;
            }
        }
        match span {
            Some(span) => write(list, span),
            None => Ok(()),
        }
    }

    /// Sorts the rows of each overlay that draws and uploads its view.
    #[optimize(size)]
    fn upload_views(
        &mut self,
        list: &mut DrawList,
        over: &mut OverlayUploads,
        settings: &SceneSettings,
        input: &FrameInput<'_>,
        rows: &RowTextures<'_>,
    ) -> Result<(), RecordError> {
        self.layout
            .gather(input.scene, input.batches, input.parity())
            .map_err(out_of_memory)?;
        self.culling
            .sort_overlays(input, &self.layout, &self.frames)
            .map_err(out_of_memory)?;
        let [seconds, _] = settings.clock_seconds();
        for place in 0..self.frames.len() {
            let Some(values) = self.frames[place] else {
                continue;
            };
            let view = ViewId::overlay(place);
            let grown = self
                .culling
                .size(list, view, input.frame, seconds, rows.limit)?;
            let rebind = grown || self.rows_bound & 1 << place == 0;
            self.views
                .size(list, view, &self.records, rows.skins, rebind)?;
            self.rows_bound |= 1 << place;
            let (listed, new_list) = self.culling.upload(list, view, input.frame)?;
            let upload = ViewUpload {
                frame: input.frame,
                // The still comparison leaves the overlays out, so their rings turn as they like.
                hold_uniforms: false,
                values: &values,
                offsets: self.culling.offsets(view),
                streamed: 0,
                listed,
                new_list,
                starts: &[0],
                patches: PatchView::NONE,
            };
            self.views
                .upload(list, &mut over.arena, view, upload, &self.records)?;
            let sorted = self.culling.sorted(view);
            let stamp = sorted.stamp(&values);
            over.changed |= std::mem::replace(&mut self.stamps[place], stamp) != stamp;
            self.draws.prepare(place, sorted, &self.layout, settings, 0);
            if new_list {
                let at = self.views.sorted_records_at(view, &self.records);
                self.draws
                    .upload(list, &mut over.arena, place, ids::draws(view), at)?;
            }
        }
        Ok(())
    }

    /// Records the overlays inside the render pass that the render graph began, in the order of
    /// their creation. `light_slot` names the camera's textures of lights, and `scene` the group
    /// that stands in for the scene's depth.
    #[allow(clippy::too_many_arguments)]
    #[optimize(size)]
    pub(super) fn record(
        &self,
        list: &mut DrawList,
        over: &mut OverlayUploads,
        settings: &SceneSettings,
        meshes: &MeshBuffers,
        light_slot: u32,
        scene: u32,
        particles: &ParticlePass,
        vertex_draws: &VertexDrawTable,
    ) -> Result<(), RecordError> {
        for place in settings.overlays().drawn() {
            if self.frames.get(place).is_none_or(Option::is_none) {
                continue;
            }
            let view = ViewId::overlay(place);
            self.draws.record(
                list,
                &mut over.arena,
                place,
                SortedRows::All,
                ids::draws_group(view),
                self.views.sorted_records_at(view, &self.records),
                meshes,
                &|list| self.views.bind_view(list, view, light_slot, scene, false),
                &|_| false,
                (particles, 0),
                vertex_draws,
            )?;
        }
        Ok(())
    }

    /// Forgets the GPU objects, after the thread that draws replaced the GPU.
    pub(super) fn forget_gpu(&mut self) {
        self.views.forget_gpu();
        self.culling.forget_gpu();
        self.groups = 0;
        self.rows_bound = 0;
    }
}
