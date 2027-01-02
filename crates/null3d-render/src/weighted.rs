//! Weighted blended transparency, the method of McGuire and Bavoil (2013) that three.js's
//! `OITPassNode` draws: surfaces whose material blends with the `weighted` blending draw in any
//! order, and their colors meet by a weighted average.
//!
//! # The passes
//!
//! While some such surface draws, the camera's view declares three passes after its transparent
//! pass (see [`crate::frame_graph`]):
//!
//! 1. The weighted pass draws the surfaces into two targets of one sample, with the scene's depth
//!    as a depth target that it tests against and never writes. A scene of one sample lends its
//!    own depth. A multisampled scene's pass creates a depth target of one sample, and its first
//!    draw copies the first sample of each pixel's depth into it, as the transparent pass leaves
//!    it. The first target, in 16-bit floats,
//!    sums each fragment's premultiplied color and its alpha, times a weight that falls with its
//!    distance (equation 9 of the paper, as three.js weighs it). The second, one 16-bit float,
//!    sums `-log2(1 - alpha)`. Both add, so the order of the draws does not matter, and both
//!    targets blend the same way, as compatibility mode requires.
//! 2. The composite reads both, one texel per pixel, and blends their average color over the
//!    scene color by the share that the layer covers: one minus two to the power of minus the
//!    second sum, which equals one minus the product of `1 - alpha`.
//!
//! Each weighted surface keeps the pipeline of its normal blending too. Views other than the
//! camera's, devices that cannot draw into 16-bit float targets, and frames before the weighted
//! pipelines are built draw such surfaces back to front in their transparent pass, as surfaces of
//! normal blending.

use null3d_gpu::drawlist::{DrawList, format, layout as bind_layout, permutation, template};
use null3d_gpu::pass_role::PassRole;

use crate::frame::{RecordError, SceneSettings, UploadArena};
use crate::frame_graph::{Declare, Planned, SCENE_COLOR};
use crate::frame_step::{BuilderPart, Feature, FrameStep, StepDevice, StepId, StepInput, StepView};
use crate::graph::{Pass, PassKind, Target};
use crate::id_table::IdRow;
use crate::pipelines::{PassTargets, PipelineCache};
use crate::scope;
use crate::sorted::SortedRows;
use crate::triangle_pass::{TrianglePass, composite_key, depth_key, depth_layout};

/// The format of the weighted color sum: four 16-bit floats, which add.
pub(crate) const SUM_FORMAT: u32 = format::RGBA16_FLOAT;
/// The format of the coverage sum: one 16-bit float, which adds.
pub(crate) const COVER_FORMAT: u32 = format::R16_FLOAT;

/// The GPU objects of the layer, which the frame builder's id ranges set: the composite's bind
/// group, then the depth copy's.
#[derive(Clone, Copy, Debug)]
pub(crate) struct WeightedIds {
    pub(crate) first_group: u32,
}

impl WeightedIds {
    /// Bind groups that the layer takes from [`WeightedIds::first_group`] on.
    pub(crate) const GROUPS: u32 = 2;

    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            first_group: ids.groups(Self::GROUPS),
        }
    }
}

/// The weighted pass, its two sums, and with a multisampled scene the depth target of one sample
/// that it copies first. The composite blends the sums over the scene color.
pub(crate) const PASS: &str = "Weighted";
pub(crate) const COMPOSITE_PASS: &str = "WeightedComposite";
const SUM: &str = "weightedSum";
const COVER: &str = "weightedCover";
const DEPTH: &str = "weightedDepth";

/// The layer's targets for the pipelines of a pass whose targets are `scene`. The sums hold the
/// surfaces' light on every path, so the 8-bit path's builds leave out the output transform here,
/// and the composite applies it.
pub(crate) fn targets(scene: PassTargets) -> PassTargets {
    PassTargets {
        permutation: scene.permutation & !permutation::TONE_MAP,
        color_format: SUM_FORMAT,
        samples: 1,
        ..scene
    }
}

/// The composite and the depth copy, with their pipelines and bind groups.
#[derive(Debug)]
pub(crate) struct WeightedLayer {
    device: StepDevice,
    composite: TrianglePass,
    depth: TrianglePass,
}

/// The textures that the layer's draws read.
#[derive(Clone, Copy, Debug)]
pub(crate) struct WeightedSources {
    sum: u32,
    cover: u32,
    /// The multisampled scene depth that the depth copy reads, where the layer needs one.
    depth: Option<u32>,
}

impl Feature for WeightedLayer {
    const HDR_ONLY: bool = false;
    const UPLOAD_BYTES: usize = 0;
    type Ids = WeightedIds;
    type Frame = ();
    type Sources = WeightedSources;

    fn new(ids: WeightedIds, device: StepDevice) -> Self {
        Self {
            device,
            composite: TrianglePass::new(ids.first_group),
            depth: TrianglePass::new(ids.first_group + 1),
        }
    }

    fn frame(_settings: &SceneSettings, view: &StepView<'_>) -> Option<()> {
        view.needs.weighted.then_some(())
    }

    #[optimize(size)]
    fn sources(textures: &Planned<'_>) -> WeightedSources {
        WeightedSources {
            sum: textures.id(SUM),
            cover: textures.id(COVER),
            depth: textures.copied_depth(),
        }
    }

    #[optimize(size)]
    fn request_pipelines(
        &mut self,
        _frame: &(),
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        let key = composite_key(template::WEIGHTED_COMPOSITE, self.device);
        let composite = self.composite.request(pipelines, key);
        let depth = self.device.copies_depth().then(|| {
            let key = depth_key(template::WEIGHTED_DEPTH, SUM_FORMAT);
            self.depth.request(pipelines, key)
        });
        pipelines.built(composite, pipelines_built)
            && depth.is_none_or(|id| pipelines.built(id, pipelines_built))
    }

    fn upload(
        &mut self,
        list: &mut DrawList,
        _arena: &mut UploadArena,
        input: StepInput,
        _frame: &(),
        sources: WeightedSources,
    ) -> Result<(), RecordError> {
        let made = input.textures_made;
        let sums = [sources.sum, sources.cover];
        self.composite
            .bind(list, bind_layout::WEIGHTED_COMPOSITE, &sums, &[], made)?;
        if let Some(depth) = sources.depth {
            let layout = depth_layout(self.device, bind_layout::WEIGHTED_DEPTH_MS);
            self.depth.bind(list, layout, &[depth], &[], made)?;
        }
        Ok(())
    }

    fn reset_gpu(&mut self) {
        self.forget_sources();
    }

    fn forget_sources(&mut self) {
        self.composite.forget_sources();
        self.depth.forget_sources();
    }
}

impl FrameStep for WeightedLayer {
    const ID: StepId = StepId::Weighted;

    #[optimize(size)]
    fn declare(_frame: &(), graph: &mut Declare<'_>) {
        let Some(size) = graph.camera_size() else {
            return;
        };
        let layer = graph
            .camera_pass(PASS)
            .creates(SUM, Target::color(SUM_FORMAT))
            .creates(COVER, Target::color(COVER_FORMAT));
        let layer = graph.layer_depth(layer, DEPTH);
        let layer = graph.reads_surfaces(layer);
        graph.add(layer);
        graph.add(
            Pass::new(COMPOSITE_PASS, PassKind::Scene)
                .size(size)
                .reads(SUM)
                .reads(COVER)
                .writes(SCENE_COLOR),
        );
    }

    fn surfaces(pass: u8) -> Option<SortedRows> {
        (pass == 0).then_some(SortedRows::Weighted)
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
            self.composite.record_with_camera(list, builder)
        }
    }

    fn label(pass: u8) -> (PassRole, u32) {
        let role = if pass == 0 {
            PassRole::Weighted
        } else {
            PassRole::WeightedComposite
        };
        (role, 0)
    }

    fn scope(pass: u8) -> u32 {
        if pass == 0 {
            scope::WEIGHTED
        } else {
            scope::WEIGHTED_COMPOSITE
        }
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use null3d_gpu::drawlist::{Op, pass_flags};

    use super::*;
    use crate::capsule::Capsules;
    use crate::frame_graph::test_graph::{IDS, frame_graph, operands, set_step, shown, steps};
    use crate::grading::Grading;
    use crate::graph::RenderScale;
    use crate::output::{Antialias, Output};
    use crate::view::View;

    #[test]
    fn the_weighted_layer_draws_after_the_transparent_pass_only_while_it_is_used() {
        let canvas = (320, 180);
        for (format, antialias) in [
            (format::RGBA16_FLOAT, Antialias::Msaa),
            (format::CANVAS, Antialias::Msaa),
            (format::RGBA16_FLOAT, Antialias::Fxaa),
        ] {
            let multisampled = antialias == Antialias::Msaa;
            let mut frames = frame_graph(format, antialias, true, false);
            frames.sync(&[View::default(), shown()]);
            frames.set_transparent(true);
            let mut list = DrawList::with_capacity(8192);
            let mut pipelines = PipelineCache::default();
            frames.request_pipelines(&mut pipelines, 1, 1);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            let without = steps(&frames);
            let keys = pipelines.keys().len();

            // The layer needs targets of 16-bit floats.
            frames.set_float16_targets(false);
            assert!(frames.weighted_targets(frames.scene_targets()).is_none());
            frames.set_float16_targets(true);
            assert!(frames.weighted_targets(frames.scene_targets()).is_some());

            // The layer waits for its own pipelines.
            set_step(&mut frames, |steps| &mut steps.weighted, Some(()));
            frames.request_pipelines(&mut pipelines, 1, 1);
            assert!(
                !frames.features().weighted.draws(),
                "the layer waits for its pipelines"
            );
            assert_eq!(
                pipelines.keys().len(),
                keys + if multisampled { 2 } else { 1 },
                "the layer asks for the depth copy only for a multisampled scene"
            );
            pipelines.create_new(&mut list, 2).unwrap();
            frames.request_pipelines(&mut pipelines, 2, 2);
            assert!(frames.features().weighted.draws());
            frames.sync(&[View::default(), shown()]);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            assert!(frames.features().weighted.declared());
            let with: Vec<String> = steps(&frames).into_iter().flatten().collect();
            let at = |name: &str| with.iter().position(|n| n == name);
            let transparent = at("Transparent").unwrap();
            let layer = at(PASS).unwrap();
            let composite = at(COMPOSITE_PASS).unwrap();
            assert!(transparent < layer && layer < composite);
            // Other views keep their own passes and draw no layer.
            assert!(at("Transparent1").is_some());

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
            let first = IDS.steps.weighted.first_group;
            let groups: Vec<(u32, u32)> = operands(&list, Op::CreateBindGroup)
                .iter()
                .map(|group| (group[0], group[1]))
                .filter(|&(id, _)| (first..first + WeightedIds::GROUPS).contains(&id))
                .collect();
            let mut expected = vec![(
                IDS.steps.weighted.first_group,
                bind_layout::WEIGHTED_COMPOSITE,
            )];
            if multisampled {
                expected.push((
                    IDS.steps.weighted.first_group + 1,
                    bind_layout::WEIGHTED_DEPTH_MS,
                ));
            }
            assert_eq!(groups, expected);

            // The layer's pass clears both sums to nothing and stores them for the composite.
            list.clear();
            frames
                .record(
                    &mut list,
                    |_| [0.5; 4],
                    |_| false,
                    |_, _| Ok(()),
                    |_| Ok(()),
                    |_| Ok(()),
                    |_| Ok(()),
                )
                .unwrap();
            let pairs: Vec<_> = operands(&list, Op::BeginRenderPass)
                .into_iter()
                .filter(|pass| pass.len() == 12)
                .collect();
            assert_eq!(
                pairs.len(),
                1,
                "one render pass draws into two color targets"
            );
            let pair = &pairs[0];
            assert_ne!(pair[9], null3d_gpu::drawlist::NO_TARGET);
            assert_eq!(
                pair[1],
                null3d_gpu::drawlist::NO_TARGET,
                "the sums have one sample"
            );
            assert_eq!(&pair[3..7], &[0f32.to_bits(); 4]);
            let flags = pair[8];
            assert_eq!(
                flags & (pass_flags::CLEAR_COLOR | pass_flags::STORE_COLOR),
                pass_flags::CLEAR_COLOR | pass_flags::STORE_COLOR
            );
            // A multisampled scene's pass starts its own depth, which it copies first; another
            // tests the scene's depth.
            assert_eq!(flags & pass_flags::CLEAR_DEPTH != 0, multisampled);
            let copies = operands(&list, Op::SetBindGroup)
                .iter()
                .filter(|group| group[1] == IDS.steps.weighted.first_group + 1)
                .count();
            assert_eq!(copies, usize::from(multisampled));

            // Unused again, the layer and its targets are gone.
            set_step(&mut frames, |steps| &mut steps.weighted, None);
            frames.sync(&[View::default(), shown()]);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            assert_eq!(steps(&frames), without);
        }
    }
}
