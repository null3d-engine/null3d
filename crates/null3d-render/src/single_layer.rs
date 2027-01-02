//! The camera's one-sample layer: blended surfaces whose material asks for it draw back to front
//! at one sample per pixel, instead of into the multisampled scene color, and a composite blends
//! the result over the scene. Surfaces that overlap many times, such as Gaussian splats, then
//! blend once per pixel where MSAA would blend them once per sample.
//!
//! # The passes
//!
//! While some such surface draws and the scene has more than one sample, the camera's view
//! declares two passes around its transparent pass (see [`crate::frame_graph`]):
//!
//! 1. The layer's pass, after the copy of the scene depth and before the transparent pass. It
//!    draws into a color target of one sample, which starts as transparent black: 16-bit floats on
//!    the HDR path, and the scene color's own 8-bit format on the 8-bit path, whose surfaces blend
//!    display color as they would in the scene. Its depth target has one sample too, and its first
//!    draw copies the first sample of each pixel's opaque depth into it, so the surfaces test
//!    against the opaque scene and write no depth. The surfaces draw with the same shader builds
//!    as in the transparent pass: only the sample count and the targets of their pipelines differ.
//! 2. The composite, after the transparent pass and in its render pass, so the multisampled
//!    targets load and store once for both. It reads the layer one texel per pixel and returns
//!    it, and the normal blending puts its premultiplied color over the scene color.
//!
//! The layer composites over every surface of the camera's transparent pass, so a surface of the
//! transparent pass behind it shows in front. Views other than the camera's, scenes of one sample,
//! devices that cannot draw into its 16-bit float target, and frames before its pipelines are
//! built draw such surfaces back to front in their transparent pass.

use null3d_gpu::drawlist::{DrawList, format, layout as bind_layout, state_flags, template};
use null3d_gpu::pass_role::PassRole;

use crate::frame::{RecordError, SceneSettings, UploadArena};
use crate::frame_graph::{DEPTH_FORMAT, Declare, Planned, SCENE_COLOR, SCENE_DEPTH};
use crate::frame_step::{BuilderPart, Feature, FrameStep, StepDevice, StepId, StepInput, StepView};
use crate::graph::{Pass, PassKind, Target};
use crate::id_table::IdRow;
use crate::output::SceneColor;
use crate::pipelines::{PassTargets, PipelineCache, PipelineKey};
use crate::scope;
use crate::sorted::SortedRows;
use crate::triangle_pass::{TrianglePass, composite_key, depth_key, depth_layout};

/// The format of the layer on the HDR path: four 16-bit floats, which blend.
const HDR_FORMAT: u32 = format::RGBA16_FLOAT;

/// The GPU objects of the layer, which the frame builder's id ranges set: the composite's bind
/// group, then the depth copy's.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SingleIds {
    pub(crate) first_group: u32,
}

impl SingleIds {
    /// Bind groups that the layer takes from [`SingleIds::first_group`] on.
    pub(crate) const GROUPS: u32 = 2;

    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            first_group: ids.groups(Self::GROUPS),
        }
    }
}

/// The layer's pass, its color target of one sample, and the depth target of one sample that it
/// copies first. The composite blends the layer over the scene color.
pub(crate) const PASS: &str = "SingleLayer";
pub(crate) const COMPOSITE_PASS: &str = "SingleComposite";
const COLOR: &str = "singleColor";
const DEPTH: &str = "singleDepth";

/// The layer's format: 16-bit floats on the HDR path, whose scene color may have no alpha, and the
/// scene color's own format on the 8-bit path, whose surfaces blend display color.
fn format_of(color: SceneColor) -> u32 {
    if color.is_hdr() {
        HDR_FORMAT
    } else {
        color.format()
    }
}

/// The layer's targets for the pipelines of a pass whose targets are `scene`, or `None` where the
/// layer does not draw: a scene of one sample blends at one sample already, and on the HDR path the
/// device must draw into 16-bit floats, as `float16` says. The pass keeps the scene's permutation
/// bits, so its pipelines take the same shader builds.
pub(crate) fn targets(scene: PassTargets, color: SceneColor, float16: bool) -> Option<PassTargets> {
    (scene.samples > 1 && (float16 || !color.is_hdr())).then_some(PassTargets {
        color_format: format_of(color),
        samples: 1,
        ..scene
    })
}

/// The composite and the depth copy, with their pipelines and bind groups.
#[derive(Debug)]
pub(crate) struct SingleLayer {
    device: StepDevice,
    composite: TrianglePass,
    depth: TrianglePass,
}

/// The textures that the layer's draws read.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SingleSources {
    layer: u32,
    depth: u32,
}

impl Feature for SingleLayer {
    const HDR_ONLY: bool = false;
    const UPLOAD_BYTES: usize = 0;
    type Ids = SingleIds;
    type Frame = ();
    type Sources = SingleSources;

    fn new(ids: SingleIds, device: StepDevice) -> Self {
        Self {
            device,
            composite: TrianglePass::new(ids.first_group),
            depth: TrianglePass::new(ids.first_group + 1),
        }
    }

    fn frame(_settings: &SceneSettings, view: &StepView<'_>) -> Option<()> {
        view.needs.single.then_some(())
    }

    fn sources(textures: &Planned<'_>) -> SingleSources {
        SingleSources {
            layer: textures.id(COLOR),
            depth: textures.id(SCENE_DEPTH),
        }
    }

    /// The composite draws in the camera's transparent render pass, whose depth it neither tests
    /// nor writes. A scene of one sample draws no layer.
    #[optimize(size)]
    fn request_pipelines(
        &mut self,
        _frame: &(),
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        if !self.device.copies_depth() {
            return false;
        }
        let key = composite_key(template::SINGLE_COMPOSITE, self.device);
        let composite = self.composite.request(
            pipelines,
            PipelineKey {
                permutation: 0,
                depth_format: DEPTH_FORMAT,
                state: key.state | state_flags::NO_DEPTH_TEST | state_flags::NO_DEPTH_WRITE,
                ..key
            },
        );
        let key = depth_key(template::SINGLE_DEPTH, format_of(self.device.color));
        let depth = self.depth.request(pipelines, key);
        pipelines.built(composite, pipelines_built) && pipelines.built(depth, pipelines_built)
    }

    fn upload(
        &mut self,
        list: &mut DrawList,
        _arena: &mut UploadArena,
        input: StepInput,
        _frame: &(),
        sources: SingleSources,
    ) -> Result<(), RecordError> {
        let made = input.textures_made;
        self.composite
            .bind(list, bind_layout::VIEW_COPY, &[sources.layer], &[], made)?;
        let layout = depth_layout(self.device, bind_layout::WEIGHTED_DEPTH_MS);
        self.depth.bind(list, layout, &[sources.depth], &[], made)
    }

    fn reset_gpu(&mut self) {
        self.forget_sources();
    }

    fn forget_sources(&mut self) {
        self.composite.forget_sources();
        self.depth.forget_sources();
    }
}

impl FrameStep for SingleLayer {
    const ID: StepId = StepId::Single;

    /// The layer's surfaces bind the copy of the camera's opaque depth, as the transparent pass's
    /// do, so the layer reads that copy while the frame makes it.
    #[optimize(size)]
    fn declare(_frame: &(), graph: &mut Declare<'_>) {
        if graph.camera_size().is_none() {
            return;
        }
        let color = Target::color(format_of(graph.scene_color()));
        let layer = graph.camera_pass(PASS).creates(COLOR, color);
        let layer = graph.layer_depth(layer, DEPTH);
        let layer = graph.reads_depth_copy(layer);
        let layer = graph.reads_surfaces(layer);
        graph.add(layer);
    }

    /// The composite draws into the transparent pass's targets, so it joins that render pass, and
    /// the multisampled color and depth load and store once for both.
    #[optimize(size)]
    fn declare_after(_frame: &(), graph: &mut Declare<'_>) {
        let Some(size) = graph.camera_size() else {
            return;
        };
        graph.add(
            Pass::new(COMPOSITE_PASS, PassKind::Scene)
                .size(size)
                .reads(COLOR)
                .writes(SCENE_COLOR)
                .writes(SCENE_DEPTH),
        );
    }

    fn surfaces(pass: u8) -> Option<SortedRows> {
        (pass == 0).then_some(SortedRows::Single)
    }

    fn record(
        &self,
        list: &mut DrawList,
        pass: u8,
        builder: BuilderPart<'_>,
    ) -> Result<(), RecordError> {
        if pass == 0 {
            self.depth.record(list)?;
            builder(list)
        } else {
            self.composite.record(list)
        }
    }

    fn label(pass: u8) -> (PassRole, u32) {
        let role = if pass == 0 {
            PassRole::Single
        } else {
            PassRole::SingleComposite
        };
        (role, 0)
    }

    fn scope(pass: u8) -> u32 {
        if pass == 0 {
            scope::SINGLE
        } else {
            scope::SINGLE_COMPOSITE
        }
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use null3d_gpu::drawlist::{Op, pass_flags};

    use super::*;
    use crate::capsule::Capsules;
    use crate::frame_graph::Role;
    use crate::frame_graph::test_graph::{IDS, frame_graph, operands, set_step, shown, steps};
    use crate::grading::Grading;
    use crate::graph::RenderScale;
    use crate::output::{Antialias, Output};
    use crate::view::{View, ViewId};

    #[test]
    fn the_one_sample_layer_draws_before_the_transparent_pass_only_while_it_is_used() {
        let canvas = (320, 180);
        // What the builder records for the layer's surfaces and for the camera's transparent
        // pass, as pipelines that no cache makes.
        const LAYER_DRAWS: u32 = 9001;
        const TRANSPARENT_DRAWS: u32 = 9002;
        for format in [format::RGBA16_FLOAT, format::CANVAS] {
            let hdr = format != format::CANVAS;
            let mut frames = frame_graph(format, Antialias::Msaa, true, false);
            let views = [View::default(), shown()];
            frames.sync(&views);
            frames.set_transparent(true);
            // The layer's surfaces read the copy of the opaque depth, as the splats do.
            frames.set_material_scene(true);
            set_step(&mut frames, |steps| &mut steps.depth_copy, Some(()));
            let mut list = DrawList::with_capacity(16384);
            let mut pipelines = PipelineCache::default();
            frames.request_pipelines(&mut pipelines, 1, 1);
            pipelines.create_new(&mut list, 2).unwrap();
            frames.request_pipelines(&mut pipelines, 2, 2);
            frames.sync(&views);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            let without = steps(&frames);
            let keys = pipelines.keys().len();

            // The HDR path's layer needs targets of 16-bit floats; the 8-bit path's takes the
            // scene color's own format, which every device draws into.
            let scene = frames.scene_targets();
            frames.set_float16_targets(false);
            assert_eq!(frames.single_targets(scene).is_some(), !hdr);
            frames.set_float16_targets(true);
            let layer_targets = frames.single_targets(scene).unwrap();
            assert_eq!(
                layer_targets,
                PassTargets {
                    color_format: if hdr { format::RGBA16_FLOAT } else { format },
                    depth_format: DEPTH_FORMAT,
                    samples: 1,
                    permutation: scene.permutation,
                    mask_format: format::NONE,
                },
                "the layer's surfaces keep the scene's shader builds"
            );

            // The layer waits for its own pipelines: the composite and the depth copy.
            set_step(&mut frames, |steps| &mut steps.single, Some(()));
            frames.request_pipelines(&mut pipelines, 2, 2);
            assert!(
                !frames.features().single.draws(),
                "the layer waits for its pipelines"
            );
            assert_eq!(pipelines.keys().len(), keys + 2);
            let composite = pipelines
                .keys()
                .iter()
                .find(|key| key.template == template::SINGLE_COMPOSITE)
                .copied()
                .unwrap();
            assert_eq!(
                (
                    composite.color_format,
                    composite.depth_format,
                    composite.samples
                ),
                (format, DEPTH_FORMAT, 4),
                "the composite draws in the transparent pass's targets"
            );
            assert_eq!(
                composite.state
                    & (null3d_gpu::drawlist::state_flags::NO_DEPTH_TEST
                        | null3d_gpu::drawlist::state_flags::NO_DEPTH_WRITE),
                null3d_gpu::drawlist::state_flags::NO_DEPTH_TEST
                    | null3d_gpu::drawlist::state_flags::NO_DEPTH_WRITE
            );
            let copy = pipelines
                .keys()
                .iter()
                .find(|key| key.template == template::SINGLE_DEPTH)
                .copied()
                .unwrap();
            assert_eq!(
                (copy.color_format, copy.depth_format, copy.samples),
                (layer_targets.color_format, DEPTH_FORMAT, 1)
            );
            pipelines.create_new(&mut list, 3).unwrap();
            frames.request_pipelines(&mut pipelines, 3, 3);
            assert!(frames.features().single.draws());
            frames.sync(&views);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            assert!(frames.features().single.declared());

            // The plan: the opaque render pass, the depth copy's, the layer's of one sample, then
            // the transparent pass with the composite in one render pass.
            let with = steps(&frames);
            let step_of = |name: &str| {
                with.iter()
                    .position(|step| step.iter().any(|pass| pass == name))
                    .unwrap()
            };
            let (copy_step, layer, transparent) = (
                step_of(crate::depth_copy::PASS),
                step_of(PASS),
                step_of("Transparent"),
            );
            assert!(step_of("Opaque") < copy_step);
            assert!(copy_step < layer && layer < transparent);
            assert_eq!(with[layer], [PASS]);
            assert_eq!(
                step_of(COMPOSITE_PASS),
                transparent,
                "the composite joins the camera's transparent render pass"
            );
            let in_transparent = &with[transparent];
            assert!(
                in_transparent.iter().position(|pass| pass == "Transparent")
                    < in_transparent
                        .iter()
                        .position(|pass| pass == COMPOSITE_PASS)
            );
            // Other views keep their own passes and draw no layer.
            assert!(with.iter().flatten().any(|pass| pass == "Transparent1"));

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
            let first = IDS.steps.single.first_group;
            let groups: Vec<(u32, u32)> = operands(&list, Op::CreateBindGroup)
                .iter()
                .map(|group| (group[0], group[1]))
                .filter(|&(id, _)| (first..first + SingleIds::GROUPS).contains(&id))
                .collect();
            assert_eq!(
                groups,
                [
                    (first, bind_layout::VIEW_COPY),
                    (first + 1, bind_layout::WEIGHTED_DEPTH_MS)
                ]
            );

            list.clear();
            frames
                .record(
                    &mut list,
                    |_| [0.5; 4],
                    |_| false,
                    |list, role| {
                        let marker = match role {
                            Role::Step(StepId::Single, 0) => LAYER_DRAWS,
                            Role::Transparent(ViewId::CAMERA) => TRANSPARENT_DRAWS,
                            _ => return Ok(()),
                        };
                        list.push(Op::SetPipeline, &[marker])?;
                        Ok(())
                    },
                    |_| Ok(()),
                    |_| Ok(()),
                    |_| Ok(()),
                )
                .unwrap();
            // Each render pass's begin operands, with its commands up to its end.
            type Commands = Vec<(Op, Vec<u32>)>;
            let mut passes: Vec<(Vec<u32>, Commands)> = Vec::new();
            for command in null3d_gpu::drawlist::decode(list.words()) {
                let command = command.unwrap();
                match command.op {
                    Op::BeginRenderPass => passes.push((command.operands.to_vec(), Vec::new())),
                    _ => {
                        if let Some((_, inside)) = passes.last_mut() {
                            inside.push((command.op, command.operands.to_vec()));
                        }
                    }
                }
            }
            let holding = |pipeline: u32| {
                passes
                    .iter()
                    .find(|(_, inside)| {
                        inside
                            .iter()
                            .any(|(op, words)| *op == Op::SetPipeline && words[0] == pipeline)
                    })
                    .unwrap()
            };
            // The layer's render pass draws one sample: it resolves nothing. It clears its color
            // to transparent black and stores it for the composite, and clears its own depth,
            // which no later pass reads, so it stores none.
            let (begin, inside) = holding(LAYER_DRAWS);
            assert_eq!(begin[1], null3d_gpu::drawlist::NO_TARGET);
            assert_ne!(begin[2], null3d_gpu::drawlist::NO_TARGET);
            assert_eq!(&begin[3..7], &[0f32.to_bits(); 4]);
            let flags = begin[8];
            assert_eq!(
                flags
                    & (pass_flags::CLEAR_COLOR | pass_flags::STORE_COLOR | pass_flags::CLEAR_DEPTH),
                pass_flags::CLEAR_COLOR | pass_flags::STORE_COLOR | pass_flags::CLEAR_DEPTH
            );
            assert_eq!(flags & pass_flags::STORE_DEPTH, 0);
            assert_eq!(
                begin[begin.len() - 1],
                scope::SINGLE,
                "the layer's render pass has a GPU scope of its own"
            );
            // The depth copy draws first, then the layer's surfaces.
            let copy_at = inside
                .iter()
                .position(|(op, words)| *op == Op::SetBindGroup && words[1] == first + 1)
                .unwrap();
            let surfaces_at = inside
                .iter()
                .position(|(op, words)| *op == Op::SetPipeline && words[0] == LAYER_DRAWS)
                .unwrap();
            assert!(copy_at < surfaces_at);
            // The transparent render pass loads the multisampled targets, draws the surfaces,
            // then the composite.
            let (begin, inside) = holding(TRANSPARENT_DRAWS);
            assert_eq!(
                begin[8] & (pass_flags::CLEAR_COLOR | pass_flags::CLEAR_DEPTH),
                0
            );
            let surfaces_at = inside
                .iter()
                .position(|(op, words)| *op == Op::SetPipeline && words[0] == TRANSPARENT_DRAWS)
                .unwrap();
            let composite_at = inside
                .iter()
                .position(|(op, words)| *op == Op::SetBindGroup && words[1] == first)
                .unwrap();
            assert!(surfaces_at < composite_at);
            let composites = passes
                .iter()
                .flat_map(|(_, inside)| inside)
                .filter(|(op, words)| *op == Op::SetBindGroup && words[1] == first)
                .count();
            assert_eq!(composites, 1);

            // Unused again, the layer and its targets are gone.
            set_step(&mut frames, |steps| &mut steps.single, None);
            frames.sync(&views);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            assert!(!frames.features().single.declared());
            assert_eq!(steps(&frames), without);
        }

        // A scene of one sample blends at one sample already: it never draws the layer, and asks
        // for none of its pipelines.
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        frames.sync(&[View::default()]);
        frames.set_transparent(true);
        assert!(frames.single_targets(frames.scene_targets()).is_none());
        set_step(&mut frames, |steps| &mut steps.single, Some(()));
        let mut pipelines = PipelineCache::default();
        frames.request_pipelines(&mut pipelines, 1, 1);
        assert!(
            !pipelines
                .keys()
                .iter()
                .any(|key| key.template == template::SINGLE_COMPOSITE)
        );
        let mut list = DrawList::with_capacity(8192);
        pipelines.create_new(&mut list, 2).unwrap();
        frames.request_pipelines(&mut pipelines, 2, 2);
        assert!(!frames.features().single.draws());
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        assert!(!frames.features().single.declared());
        assert!(!steps(&frames).iter().flatten().any(|pass| pass == PASS));
    }
}
