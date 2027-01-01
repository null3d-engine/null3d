//! The copy of the camera's opaque depth, which soft particles and custom materials read.
//!
//! While a particle system fades near the surfaces behind it, or a drawn blended object's material
//! reads the scene's depth, the render graph declares the copy between the camera's opaque pass and
//! its transparent pass. It copies the opaque depth, one texel per pixel, into a target of 32-bit
//! floats. A multisampled depth gives its first sample. The graph culls the copy while no running
//! pass reads it, as in a frame whose only reader shades its opaque objects.

use null3d_gpu::drawlist::{DrawList, format, layout as bind_layout, template};
use null3d_gpu::pass_role::PassRole;

use crate::frame::{RecordError, SceneSettings, UploadArena};
use crate::frame_graph::{Declare, Planned, SCENE_DEPTH};
use crate::frame_step::{BuilderPart, Feature, FrameStep, StepDevice, StepId, StepInput, StepView};
use crate::graph::{Pass, PassKind, Target};
use crate::id_table::IdRow;
use crate::pipelines::PipelineCache;
use crate::scope;
use crate::triangle_pass::{TrianglePass, depth_layout, plain_key};

/// The copy's format.
pub(crate) const FORMAT: u32 = format::R32_FLOAT;

pub(crate) const PASS: &str = "ParticleDepth";
/// The copy's target.
pub(crate) const DEPTH_COPY: &str = "particleDepth";

/// The GPU objects of the copy.
#[derive(Clone, Copy, Debug)]
pub(crate) struct DepthCopyIds {
    group: u32,
}

impl DepthCopyIds {
    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            group: ids.groups(1),
        }
    }
}

/// The textures of the copy, while the plan holds it.
#[derive(Clone, Copy, Debug)]
pub(crate) struct DepthCopyTextures {
    depth: u32,
    /// The texture that the copy fills.
    pub(crate) copy: u32,
}

/// The copy of the camera's opaque depth.
#[derive(Debug)]
pub(crate) struct DepthCopy {
    device: StepDevice,
    copy: TrianglePass,
}

impl Feature for DepthCopy {
    const HDR_ONLY: bool = false;
    const UPLOAD_BYTES: usize = 0;
    type Ids = DepthCopyIds;
    type Frame = ();
    type Sources = Option<DepthCopyTextures>;

    fn new(ids: DepthCopyIds, device: StepDevice) -> Self {
        Self {
            device,
            copy: TrianglePass::new(ids.group),
        }
    }

    fn frame(settings: &SceneSettings, view: &StepView<'_>) -> Option<()> {
        (settings.particles().wants_depth() || view.needs.scene_depth).then_some(())
    }

    fn sources(textures: &Planned<'_>) -> Option<DepthCopyTextures> {
        Some(DepthCopyTextures {
            depth: textures.find(SCENE_DEPTH)?,
            copy: textures.find(DEPTH_COPY)?,
        })
    }

    #[optimize(size)]
    fn request_pipelines(
        &mut self,
        _frame: &(),
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        let template = if self.device.depth_samples() > 1 {
            template::PARTICLE_DEPTH_MS
        } else {
            template::PARTICLE_DEPTH
        };
        let id = self.copy.request(pipelines, plain_key(template, FORMAT));
        pipelines.built(id, pipelines_built)
    }

    fn upload(
        &mut self,
        list: &mut DrawList,
        _arena: &mut UploadArena,
        input: StepInput,
        _frame: &(),
        sources: Option<DepthCopyTextures>,
    ) -> Result<(), RecordError> {
        let Some(textures) = sources else {
            return Ok(());
        };
        let layout = depth_layout(self.device, bind_layout::PARTICLE_DEPTH_MS);
        self.copy
            .bind(list, layout, &[textures.depth], &[], input.textures_made)
    }

    fn reset_gpu(&mut self) {
        self.forget_sources();
    }

    fn forget_sources(&mut self) {
        self.copy.forget_sources();
    }
}

impl FrameStep for DepthCopy {
    const ID: StepId = StepId::DepthCopy;

    /// The copy reads the scene depth as the opaque pass and the debug lines leave it.
    #[optimize(size)]
    fn declare(_frame: &(), graph: &mut Declare<'_>) {
        let Some(size) = graph.camera_size() else {
            return;
        };
        graph.add(
            Pass::new(PASS, PassKind::Fullscreen)
                .optional()
                .size(size)
                .reads_so_far(SCENE_DEPTH)
                .creates(DEPTH_COPY, Target::color(FORMAT)),
        );
    }

    fn record(
        &self,
        list: &mut DrawList,
        _pass: u8,
        _builder: BuilderPart<'_>,
    ) -> Result<(), RecordError> {
        self.copy.record(list)
    }

    fn label(_pass: u8) -> (PassRole, u32) {
        (PassRole::ParticleDepthCopy, 0)
    }

    fn scope(_pass: u8) -> u32 {
        scope::PARTICLE_DEPTH_COPY
    }
}
