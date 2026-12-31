//! The one place that picks how a view culls: the GPU culls it from what this uploads, or on the
//! direct-draw path the job workers cull it at once. Every view asks here, whatever it draws.

use null3d_core::levels::LevelRule;
use null3d_gpu::drawlist::DrawList;

use super::cull::Culling;
use super::direct::Direct;
use super::layout::Layout;
use super::pyramid::Levels;
use crate::cells::CellCulling;
use crate::frame::{CellOffsets, FrameInput, RecordError, UploadArena};
use crate::view::{ViewFrame, ViewId};

/// What one view culls in a frame.
pub(super) struct ViewCull<'a> {
    pub view: ViewId,
    pub frame: &'a ViewFrame,
    /// The scene's layout, whose world matrices and tables every view reads.
    pub sources: &'a Layout,
    /// The layout that the view draws.
    pub drawn: &'a Layout,
    pub cells: &'a CellCulling,
    /// The view's depth pyramid, when the GPU culls against what the last frame drew.
    pub pyramid: Option<&'a Levels>,
    pub detail: LevelRule,
}

impl ViewCull<'_> {
    /// Culls the view with `direct` when `direct_draws` is set, else uploads what `culling` needs
    /// for the GPU to cull it. Returns the offset of each cell from the view's camera.
    pub(super) fn upload<'c>(
        &self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        input: &FrameInput<'_>,
        direct_draws: bool,
        culling: &'c mut Culling,
        direct: &'c mut Direct,
    ) -> Result<&'c CellOffsets, RecordError> {
        let Self {
            view,
            frame,
            sources,
            drawn,
            cells,
            pyramid,
            detail,
        } = *self;
        if direct_draws {
            direct.record(
                list,
                arena,
                input.jobs,
                view,
                frame,
                input.scene,
                input.batches,
                cells,
                sources,
                drawn,
                detail,
                input.parity(),
            )?;
            return Ok(direct.offsets());
        }
        culling.upload(
            list,
            arena,
            view,
            frame,
            sources,
            drawn,
            input.scene,
            cells,
            pyramid,
            &detail,
        )?;
        Ok(culling.offsets())
    }
}
