//! The overlays of the WebGPU builder (see [`crate::overlay`]). Each overlay is a view of its own,
//! with a frame uniform and a frame group, whose rows the job workers sort and whose instances a
//! frame writes as the transparent pass does (see [`super::transparent`]).
//!
//! What a frame uploads here goes into the overlays' own arena, and the builder marks the words
//! that upload it, so a menu that changes leaves the scene's still view as it is. A still overlay
//! uploads nothing: its uniform goes up again only when it differs, and its instances as the
//! transparent pass says. The frame's time is left out of the uniform unless a material reads it.

use null3d_gpu::drawlist::DrawList;

use super::ids;
use super::opaque::{self, FrameInputs};
use super::skin::Skinning;
use super::transparent::Transparent;
use crate::frame::{
    FrameInput, MeshBuffers, OverlayUploads, RecordError, SceneSettings, out_of_memory,
};
use crate::frame_data::FrameUniform;
use crate::overlay::MAX_OVERLAYS;
use crate::particles::ParticlePass;
use crate::shared_ids::SHARED;
use crate::sorted::{SortedLayout, SortedRows};
use crate::view::{ViewFrame, ViewId};

/// The overlays' layout, each overlay's rows, and its GPU objects.
#[derive(Debug)]
pub(super) struct OverlayPass {
    /// The pairs that the overlays draw.
    pub(super) layout: SortedLayout,
    pub(super) draws: Transparent,
    /// Each overlay's values for the frame, by place, or `None` where it draws nothing.
    frames: Vec<Option<ViewFrame>>,
    /// The uniform that each overlay's buffer holds, by place.
    written: Vec<Option<FrameUniform>>,
    /// The overlays whose frame uniform buffer exists, as a mask of their places.
    buffers: u32,
    /// The overlays whose frame group binds the camera's current inputs, as a mask.
    groups: u32,
    /// The settings' version that the last frame drew.
    version: u32,
    /// What each overlay drew in the last frame, by place (see [`SortedView::stamp`]).
    ///
    /// [`SortedView::stamp`]: crate::sorted::SortedView::stamp
    stamps: [u64; MAX_OVERLAYS],
}

impl Default for OverlayPass {
    fn default() -> Self {
        Self {
            layout: SortedLayout::overlays(),
            draws: Transparent::of_views(ids::OVERLAY_INSTANCES, ViewId::overlay(0)),
            frames: Vec::new(),
            written: Vec::new(),
            buffers: 0,
            groups: 0,
            version: 0,
            stamps: [0; MAX_OVERLAYS],
        }
    }
}

impl OverlayPass {
    /// Finds each overlay's values for the frame, and returns true when one draws something.
    pub(super) fn prepare(&mut self, settings: &SceneSettings, input: &FrameInput<'_>) -> bool {
        self.frames.clear();
        if !settings.overlays().any() {
            return false;
        }
        let clocked = self.layout.reads_clock();
        for place in 0..settings.overlays().places() {
            self.frames
                .push(settings.overlay_frame(place, input, clocked));
        }
        !self.layout.is_empty() && self.frames.iter().any(Option::is_some)
    }

    /// The camera's frame group was made again, so each overlay's group binds the new inputs before
    /// it draws next.
    pub(super) fn forget_groups(&mut self) {
        self.groups = 0;
    }

    /// Makes what the overlays that draw lack: the frame uniform buffer, and the frame group, which
    /// binds `inputs` as the camera's group does.
    #[optimize(size)]
    pub(super) fn bind(
        &mut self,
        list: &mut DrawList,
        inputs: Option<FrameInputs>,
    ) -> Result<(), RecordError> {
        let Some(inputs) = inputs.filter(|_| !self.layout.is_empty()) else {
            return Ok(());
        };
        for place in (0..self.frames.len()).filter(|&place| self.frames[place].is_some()) {
            let (view, bit) = (ViewId::overlay(place), 1 << place);
            if self.buffers & bit == 0 {
                opaque::create_frame_buffer(list, view)?;
                self.buffers |= bit;
            }
            if self.groups & bit == 0 {
                opaque::bind_frame(list, view, &FrameInputs { tint: 0, ..inputs }, false)?;
                self.groups |= bit;
            }
        }
        Ok(())
    }

    /// Sorts each overlay's rows and uploads what changed: its uniform and its instances.
    #[optimize(size)]
    pub(super) fn upload(
        &mut self,
        list: &mut DrawList,
        over: &mut OverlayUploads,
        settings: &SceneSettings,
        skinning: &Skinning,
        input: &FrameInput<'_>,
        binding_bytes: u32,
    ) -> Result<(), RecordError> {
        let version = settings.overlays().version();
        over.changed |= std::mem::replace(&mut self.version, version) != version
            || input.scene.overlay_rows_changed()
            || input.batches.overlay_changed();
        if self.layout.is_empty() || self.frames.iter().all(Option::is_none) {
            return Ok(());
        }
        // A material that reads the time draws another picture in every frame.
        over.changed |= self.layout.reads_clock();
        let (scene, batches, parity) = (input.scene, input.batches, input.parity());
        self.layout
            .gather(scene, batches, parity)
            .map_err(out_of_memory)?;
        let views = self.frames.len();
        self.draws.size(list, &self.layout, views, binding_bytes)?;
        self.draws.sort(
            input.jobs,
            &self.layout,
            &self.frames,
            scene,
            batches,
            parity,
        );
        self.written.resize(views, None);
        let start = list.len();
        for (place, frame) in self.frames.iter().enumerate() {
            let Some(frame) = frame else {
                continue;
            };
            let view = ViewId::overlay(place);
            let stamp = self.draws.sorted(view).stamp(frame);
            over.changed |= std::mem::replace(&mut self.stamps[place], stamp) != stamp;
            if self.written[place].as_ref() != Some(&frame.uniform) {
                over.arena
                    .write_buffer(list, ids::frame(view), 0, frame.uniform.as_bytes())?;
                self.written[place] = Some(frame.uniform);
            }
            self.draws.upload(
                list,
                &mut over.arena,
                view,
                &self.layout,
                skinning,
                input.jobs,
                scene,
                batches,
                parity,
            )?;
        }
        over.mark(start..list.len());
        Ok(())
    }

    /// Records the overlays inside the render pass that the render graph began, in the order of
    /// their creation.
    #[optimize(size)]
    pub(super) fn record(
        &self,
        list: &mut DrawList,
        skinning: &Skinning,
        settings: &SceneSettings,
        meshes: &MeshBuffers,
        particles: &ParticlePass,
    ) -> Result<(), RecordError> {
        for place in settings.overlays().drawn() {
            if self.frames.get(place).is_none_or(Option::is_none) {
                continue;
            }
            let view = ViewId::overlay(place);
            self.draws.record(
                list,
                view,
                SortedRows::All,
                &self.layout,
                skinning,
                settings,
                meshes,
                ids::frame_group(view),
                0,
                SHARED.graph.material_scene,
                particles,
            )?;
        }
        Ok(())
    }

    /// Forgets the GPU objects, after the thread that draws replaced the GPU.
    pub(super) fn forget_gpu(&mut self) {
        self.draws.forget_gpu();
        self.written.fill(None);
        self.buffers = 0;
        self.groups = 0;
    }
}
