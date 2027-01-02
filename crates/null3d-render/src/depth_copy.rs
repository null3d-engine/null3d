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

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use null3d_gpu::drawlist::Op;

    use super::*;
    use crate::capsule::Capsules;
    use crate::frame_graph::test_graph::{IDS, frame_graph, set_step};
    use crate::grading::Grading;
    use crate::graph::RenderScale;
    use crate::output::{Antialias, Output};
    use crate::view::{View, ViewId};

    #[test]
    fn a_frame_that_reads_the_scene_depth_makes_the_copy_and_its_groups() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        frames.sync(&[View::default()]);
        // A custom material reads the depth, with no particle system on the scene.
        frames.set_material_scene(true);
        set_step(&mut frames, |steps| &mut steps.depth_copy, Some(()));
        let mut pipelines = PipelineCache::default();
        let mut list = DrawList::with_capacity(4096);
        // The first frame asks for the copy's pipeline; the next frame, which has it built,
        // declares the copy.
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        frames.request_pipelines(&mut pipelines, 0, 0);
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        // The frame declares the copy. Nothing blends in this frame, so the graph culls the copy
        // with the transparent pass that reads it.
        assert!(frames.features().depth_copy.declared());

        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        list.clear();
        frames
            .upload(
                &mut list,
                &mut arena,
                Output::default(),
                Grading::default(),
                Capsules::NONE,
                None,
                0,
            )
            .unwrap();
        // The camera's group differs from the blank one, so a draw before the copy exists binds
        // the texel at the far plane.
        let camera = frames.material_scene_group(ViewId::CAMERA);
        let blank = frames.material_scene_blank();
        assert_ne!(camera, 0);
        assert_ne!(blank, 0);
        assert_ne!(camera, blank);
        assert_ne!(frames.material_scene_group(ViewId::from_index(1)), camera);
        let mut made_blank = false;
        let mut made_groups = 0;
        for command in null3d_gpu::drawlist::decode(list.words()) {
            let command = command.unwrap();
            if command.op == Op::CreateTexture && command.operands[0] == IDS.blank_scene_depth {
                made_blank = true;
            } else if command.op == Op::CreateBindGroup
                && (command.operands[0] == camera || command.operands[0] == blank)
            {
                made_groups += 1;
            }
        }
        assert!(made_blank);
        assert_eq!(made_groups, 2);
    }
}
