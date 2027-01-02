//! Order-independent transparency from a store of four depth moments (decision record D-261), the
//! layer that blends the surfaces whose material blends whatever order they draw in.
//!
//! # The passes
//!
//! While the quality setting turns the layer on and some blended surface draws, the camera's view
//! declares these passes after its transparent pass:
//!
//! 1. The moment pass draws the surfaces into one target of 16-bit floats, with the scene's depth
//!    as a depth target that it tests against and never writes. No weight touches the sums, so the
//!    order of the draws does not matter: each fragment adds its optical depth's total, then that
//!    total times its warped depth, its square and its cube. A scene of one sample lends its own
//!    depth; a multisampled scene's pass creates a depth target of one sample, and its first draw
//!    copies the first sample of each pixel's depth into it.
//! 2. The colour pass draws the same surfaces again into a second target of 16-bit floats. Each
//!    fragment reads the moments at its own pixel and joins the sum weighted by the transmittance
//!    that the fit gives at its depth, times the share it covers.
//! 3. The composite reads both targets, one texel per pixel, works out from the moments the share
//!    that shows through, and blends the summed colour over the scene colour by the share that the
//!    layer covers.
//! 4. Three steps of SMAA 1x smooth the layer's edges under the share that its moments cover: the
//!    first marks the edges, the second finds their ends and their areas from two lookup tables
//!    that the layer makes at its first use, and the last mixes each pixel with the neighbour that
//!    its weights name. The scene color keeps MSAA's samples for opaque geometry, which the layer's
//!    own targets cannot have.
//!
//! Views other than the camera's, devices that cannot draw into 16-bit float targets, and frames
//! before the layer's pipelines are built draw such surfaces back to front in their transparent
//! pass, as surfaces of normal blending.

use null3d_gpu::drawlist::{
    DrawList, Op, address, compare, format, layout as bind_layout, permutation, resource_kind,
    template, texture_usage, view,
};
use null3d_gpu::pass_role::PassRole;

use crate::frame::{LINEAR_LEVEL, RecordError, SceneSettings, UploadArena, clamp_sampler};
use crate::frame_graph::{Declare, Planned, SCENE_COLOR};
use crate::frame_step::{BuilderPart, Feature, FrameStep, StepDevice, StepId, StepInput, StepView};
use crate::graph::{Pass, PassKind, Target};
use crate::id_table::IdRow;
use crate::pipelines::{PassTargets, PipelineCache};
use crate::scope;
use crate::sorted::SortedRows;
use crate::triangle_pass::{TrianglePass, composite_key, depth_key, depth_layout, plain_key};

pub(crate) mod tables;

/// The binding of the moment store in the frame group of the colour builds. It takes the light
/// probe grid's binding: no moment build reads the grid, so the layer's frame layout leaves that
/// entry out and the store takes its place. The copy of the opaque color stays at 15, which every
/// lit build declares through the refraction module, and WebGPU rejects a pipeline whose layout
/// lacks it (decision record D-261).
pub(crate) const STORE_BINDING: u32 = 10;
/// The format of the moment store: four 16-bit floats, which add.
pub(crate) const STORE_FORMAT: u32 = format::RGBA16_FLOAT;
/// The format of the colour sum: four 16-bit floats, which add.
pub(crate) const COLOUR_FORMAT: u32 = format::RGBA16_FLOAT;
/// The format of the anti-aliasing step's edge marks: four 8-bit channels, two of which carry the
/// edges.
pub(crate) const EDGES_FORMAT: u32 = format::RGBA8_UNORM;
/// The format of the anti-aliasing step's blending weights.
pub(crate) const WEIGHTS_FORMAT: u32 = format::RGBA8_UNORM;

/// The GPU objects of the layer, which the frame builder's id ranges set: the bind groups of its
/// steps, its sampler, and the two lookup tables.
#[derive(Clone, Copy, Debug)]
pub(crate) struct MomentIds {
    /// The first of the layer's bind groups.
    pub(crate) first_group: u32,
    /// The linear sampler of the anti-aliasing's lookup tables and of its images.
    pub(crate) sampler: u32,
    /// The area table's texture.
    pub(crate) area: u32,
    /// The search table's texture.
    pub(crate) search: u32,
}

impl MomentIds {
    /// Bind groups that the layer takes from [`MomentIds::first_group`] on: the composite, the
    /// depth copy, then the anti-aliasing's three steps.
    pub(crate) const GROUPS: u32 = 5;

    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            first_group: ids.groups(Self::GROUPS),
            sampler: ids.samplers(1),
            area: ids.textures(1),
            search: ids.textures(1),
        }
    }
}

/// The pass that writes the moment store, the pass that writes the colour sum, and the composite over
/// the scene color. With a multisampled scene the first pass copies the scene depth into a target of
/// one sample.
pub(crate) const PASS: &str = "Moment";
pub(crate) const COLOUR_PASS: &str = "MomentColour";
pub(crate) const COMPOSITE_PASS: &str = "MomentComposite";
const STORE: &str = "momentStore";
const COLOUR: &str = "momentColour";
const DEPTH: &str = "momentDepth";
/// The three steps of SMAA that smooth the layer's edges under the share that its moments cover.
pub(crate) const EDGES_PASS: &str = "MomentEdges";
pub(crate) const BLEND_PASS: &str = "MomentBlend";
pub(crate) const RESOLVE_PASS: &str = "MomentResolve";
const EDGES: &str = "momentEdges";
const WEIGHTS: &str = "momentWeights";
/// The scene's color after the anti-aliasing, which the later passes read.
pub(crate) const MOMENT_RESOLVED: &str = "momentResolved";

/// The layer's passes, in the order that it declares them.
mod step {
    pub(super) const STORE: u8 = 0;
    pub(super) const COLOUR: u8 = 1;
    pub(super) const COMPOSITE: u8 = 2;
    pub(super) const EDGES: u8 = 3;
    pub(super) const BLEND: u8 = 4;
}

/// The layer's targets for the pipelines of a pass whose targets are `scene`.
pub(crate) fn targets(scene: PassTargets) -> PassTargets {
    PassTargets {
        permutation: scene.permutation & !permutation::TONE_MAP,
        color_format: STORE_FORMAT,
        samples: 1,
        ..scene
    }
}

/// The layer's steps, with their pipelines and bind groups.
#[derive(Debug)]
pub(crate) struct MomentLayer {
    ids: MomentIds,
    device: StepDevice,
    composite: TrianglePass,
    depth: TrianglePass,
    edges: TrianglePass,
    blend: TrianglePass,
    resolve: TrianglePass,
    /// True once the two lookup tables and their sampler are made.
    tables_made: bool,
}

/// The textures that the layer's steps read.
#[derive(Clone, Copy, Debug)]
pub(crate) struct MomentSources {
    /// The moment store, which the colour pass's frame groups bind too.
    pub(crate) store: u32,
    colour: u32,
    /// The multisampled scene depth that the depth copy reads, where the layer needs one.
    depth: Option<u32>,
    /// The scene's color as the passes before the anti-aliasing leave it.
    pub(crate) scene: u32,
    edges: u32,
    weights: u32,
}

impl MomentLayer {
    /// Makes the two lookup tables and the sampler that reads them, once, from the bytes that the
    /// tables' generator gives. The tables are small enough to build in a frame, and the record
    /// holds the cost that the build measured.
    fn prepare_tables(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
    ) -> Result<(), RecordError> {
        if self.tables_made {
            return Ok(());
        }
        clamp_sampler(
            list,
            self.ids.sampler,
            address::CLAMP_TO_EDGE,
            LINEAR_LEVEL,
            0.0,
            compare::NONE,
        )?;
        upload(
            list,
            arena,
            self.ids.area,
            tables::AREA_WIDTH,
            tables::AREA_HEIGHT,
            tables::areas(),
        )?;
        upload(
            list,
            arena,
            self.ids.search,
            tables::SEARCH_WIDTH,
            tables::SEARCH_HEIGHT,
            tables::searches(),
        )?;
        self.tables_made = true;
        Ok(())
    }
}

impl Feature for MomentLayer {
    const HDR_ONLY: bool = false;
    /// The two lookup tables, which the first frame uploads, four bytes a texel.
    const UPLOAD_BYTES: usize = (tables::AREA_WIDTH * tables::AREA_HEIGHT
        + tables::SEARCH_WIDTH * tables::SEARCH_HEIGHT) as usize
        * 4;
    type Ids = MomentIds;
    type Frame = ();
    type Sources = MomentSources;

    fn new(ids: MomentIds, device: StepDevice) -> Self {
        let pass = |place| TrianglePass::new(ids.first_group + place);
        Self {
            ids,
            device,
            composite: pass(0),
            depth: pass(1),
            edges: pass(2),
            blend: pass(3),
            resolve: pass(4),
            tables_made: false,
        }
    }

    fn frame(_settings: &SceneSettings, view: &StepView<'_>) -> Option<()> {
        view.needs.moment.then_some(())
    }

    #[optimize(size)]
    fn sources(textures: &Planned<'_>) -> MomentSources {
        MomentSources {
            store: textures.id(STORE),
            colour: textures.id(COLOUR),
            depth: textures.copied_depth(),
            scene: textures.unsmoothed_color(),
            edges: textures.id(EDGES),
            weights: textures.id(WEIGHTS),
        }
    }

    #[optimize(size)]
    fn request_pipelines(
        &mut self,
        _frame: &(),
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        let composite = composite_key(template::MOMENT_COMPOSITE, self.device);
        let edges = plain_key(template::MOMENT_SMAA_EDGES, EDGES_FORMAT);
        let blend = plain_key(template::MOMENT_SMAA_BLEND, WEIGHTS_FORMAT);
        let resolve = plain_key(template::MOMENT_SMAA_RESOLVE, self.device.color.format());
        let steps = [
            self.composite.request(pipelines, composite),
            self.edges.request(pipelines, edges),
            self.blend.request(pipelines, blend),
            self.resolve.request(pipelines, resolve),
        ];
        let depth = self.device.copies_depth().then(|| {
            let key = depth_key(template::MOMENT_DEPTH, STORE_FORMAT);
            self.depth.request(pipelines, key)
        });
        steps
            .into_iter()
            .chain(depth)
            .all(|id| pipelines.built(id, pipelines_built))
    }

    #[optimize(size)]
    fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        input: StepInput,
        _frame: &(),
        sources: MomentSources,
    ) -> Result<(), RecordError> {
        let MomentSources {
            store,
            colour,
            depth,
            scene,
            edges,
            weights,
        } = sources;
        let made = input.textures_made;
        // The anti-aliasing's groups name the two lookup tables, so the first frame makes the
        // tables before it makes the groups that bind them.
        self.prepare_tables(list, arena)?;
        let sums = [store, colour];
        self.composite
            .bind(list, bind_layout::MOMENT_COMPOSITE, &sums, &[], made)?;
        if let Some(depth) = depth {
            let layout = depth_layout(self.device, bind_layout::MOMENT_DEPTH_MS);
            self.depth.bind(list, layout, &[depth], &[], made)?;
        }
        let marked = [scene, store];
        self.edges
            .bind(list, bind_layout::MOMENT_SMAA_EDGES, &marked, &[], made)?;
        let sampler = (resource_kind::SAMPLER, self.ids.sampler);
        let tables = [
            (resource_kind::TEXTURE, self.ids.area),
            (resource_kind::TEXTURE, self.ids.search),
            sampler,
        ];
        self.blend.bind(
            list,
            bind_layout::MOMENT_SMAA_BLEND,
            &[edges],
            &tables,
            made,
        )?;
        let (mixed, layout) = ([scene, weights], bind_layout::MOMENT_SMAA_RESOLVE);
        self.resolve.bind(list, layout, &mixed, &[sampler], made)
    }

    /// The lookup tables are textures of the lost GPU, so the next frame makes them again too.
    fn reset_gpu(&mut self) {
        self.forget_sources();
        self.tables_made = false;
    }

    fn forget_sources(&mut self) {
        self.composite.forget_sources();
        self.depth.forget_sources();
        self.edges.forget_sources();
        self.blend.forget_sources();
        self.resolve.forget_sources();
    }
}

impl FrameStep for MomentLayer {
    const ID: StepId = StepId::Moment;

    /// The colour pass tests against the depth that the moment pass left.
    #[optimize(size)]
    fn declare(_frame: &(), graph: &mut Declare<'_>) {
        let Some(size) = graph.camera_size() else {
            return;
        };
        let moment = graph
            .camera_pass(PASS)
            .creates(STORE, Target::color(STORE_FORMAT));
        let moment = graph.layer_depth(moment, DEPTH);
        let moment = graph.reads_surfaces(moment);
        graph.add(moment);
        let colour = graph
            .camera_pass(COLOUR_PASS)
            .reads(STORE)
            .creates(COLOUR, Target::color(COLOUR_FORMAT))
            .writes(graph.kept_layer_depth(DEPTH));
        let colour = graph.reads_surfaces(colour);
        graph.add(colour);
        graph.add(
            Pass::new(COMPOSITE_PASS, PassKind::Scene)
                .size(size)
                .reads(STORE)
                .reads(COLOUR)
                .writes(SCENE_COLOR),
        );
    }

    /// The anti-aliasing reads the scene's color as every pass before it leaves it.
    #[optimize(size)]
    fn declare_after(_frame: &(), graph: &mut Declare<'_>) {
        let Some(size) = graph.camera_size() else {
            return;
        };
        let source = graph.unsmoothed_color();
        graph.add(
            Pass::new(EDGES_PASS, PassKind::Fullscreen)
                .size(size)
                .reads(source)
                .reads(STORE)
                .creates(EDGES, Target::color(EDGES_FORMAT)),
        );
        graph.add(
            Pass::new(BLEND_PASS, PassKind::Fullscreen)
                .size(size)
                .reads(EDGES)
                .creates(WEIGHTS, Target::color(WEIGHTS_FORMAT)),
        );
        let resolved = Target::color(graph.scene_color().format());
        graph.add(
            Pass::new(RESOLVE_PASS, PassKind::Fullscreen)
                .size(size)
                .reads(source)
                .reads(WEIGHTS)
                .creates(MOMENT_RESOLVED, resolved),
        );
    }

    fn surfaces(pass: u8) -> Option<SortedRows> {
        match pass {
            step::STORE => Some(SortedRows::Moment),
            step::COLOUR => Some(SortedRows::MomentColour),
            _ => None,
        }
    }

    fn record(
        &self,
        list: &mut DrawList,
        pass: u8,
        builder: BuilderPart<'_>,
    ) -> Result<(), RecordError> {
        match pass {
            step::STORE => {
                self.depth.record(list)?;
                builder(list)
            }
            step::COLOUR => builder(list),
            step::COMPOSITE => self.composite.record_with_camera(list, builder),
            step::EDGES => self.edges.record(list),
            step::BLEND => self.blend.record(list),
            _ => self.resolve.record(list),
        }
    }

    fn label(pass: u8) -> (PassRole, u32) {
        let role = match pass {
            step::STORE => PassRole::Moment,
            step::COLOUR => PassRole::MomentColour,
            step::COMPOSITE => PassRole::MomentComposite,
            step::EDGES => PassRole::MomentSmaaEdges,
            step::BLEND => PassRole::MomentSmaaBlend,
            _ => PassRole::MomentSmaaResolve,
        };
        (role, 0)
    }

    fn scope(pass: u8) -> u32 {
        match pass {
            step::STORE => scope::MOMENT,
            step::COLOUR => scope::MOMENT_COLOUR,
            step::COMPOSITE => scope::MOMENT_COMPOSITE,
            step::EDGES => scope::MOMENT_SMAA_EDGES,
            step::BLEND => scope::MOMENT_SMAA_BLEND,
            _ => scope::MOMENT_SMAA_RESOLVE,
        }
    }
}

/// Records the creation of a texture of `width` by `height` texels with `texels`, and its upload.
fn upload(
    list: &mut DrawList,
    arena: &mut UploadArena,
    texture: u32,
    width: u32,
    height: u32,
    texels: Vec<u8>,
) -> Result<(), RecordError> {
    list.push(
        Op::CreateTexture,
        &[
            texture,
            width,
            height,
            1,
            format::RGBA8_UNORM,
            texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
            1,
            1,
            view::D2,
        ],
    )?;
    let (at, bytes) = arena.push_zeroed(texels.len())?;
    bytes.copy_from_slice(&texels);
    list.push(
        Op::WriteTexture,
        &[
            texture,
            0,
            0,
            0,
            0,
            width,
            height,
            1,
            at,
            texels.len() as u32,
        ],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_steps_take_their_groups_in_order() {
        assert_eq!(MomentIds::GROUPS, 5);
    }

    #[test]
    fn the_tables_are_made_once() {
        let mut list = DrawList::with_capacity(256);
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        let ids = MomentIds {
            first_group: 7,
            sampler: 3,
            area: 11,
            search: 12,
        };
        let mut layer = MomentLayer::new(ids, StepDevice::webgpu(4));
        layer.prepare_tables(&mut list, &mut arena).unwrap();
        let made = null3d_gpu::drawlist::decode(list.words())
            .filter(|c| c.as_ref().unwrap().op == Op::CreateTexture)
            .count();
        assert_eq!(made, 2);
        layer.prepare_tables(&mut list, &mut arena).unwrap();
        let made = null3d_gpu::drawlist::decode(list.words())
            .filter(|c| c.as_ref().unwrap().op == Op::CreateTexture)
            .count();
        assert_eq!(made, 2, "the second frame makes no table again");
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use super::*;
    use crate::capsule::Capsules;
    use crate::dof::DOF_COLOR;
    use crate::frame_graph::test_graph::{
        IDS, dof_frame, frame_graph, operands, set_dof, set_step, shown, steps,
    };
    use crate::grading::Grading;
    use crate::graph::RenderScale;
    use crate::output::{Antialias, Output};
    use crate::view::View;

    #[test]
    fn declaring_again_keeps_the_moment_layers_anti_aliasing_out_of_a_cycle() {
        let canvas = (320, 180);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default(), shown()]);
        frames.set_transparent(true);
        set_step(&mut frames, |steps| &mut steps.moment, Some(()));
        let mut list = DrawList::with_capacity(65536);
        let mut pipelines = PipelineCache::default();
        frames.request_pipelines(&mut pipelines, 1, 1);
        pipelines.create_new(&mut list, 2).unwrap();
        frames.request_pipelines(&mut pipelines, 2, 2);
        frames.sync(&[View::default(), shown()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        assert!(frames.features().moment.draws());
        let source = frames.step_sources(|steps| &mut steps.moment).scene;
        // A setting that declares the passes again finds the layer's steps declared already.
        frames.declare_again();
        frames.sync(&[View::default(), shown()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        assert_eq!(frames.step_sources(|steps| &mut steps.moment).scene, source);
    }

    #[test]
    fn the_moment_layers_anti_aliasing_reads_the_last_pass_before_it() {
        let canvas = (320, 180);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default(), shown()]);
        frames.set_transparent(true);
        set_step(&mut frames, |steps| &mut steps.moment, Some(()));
        set_dof(&mut frames, Some(dof_frame()));
        let mut list = DrawList::with_capacity(65536);
        let mut pipelines = PipelineCache::default();
        frames.request_pipelines(&mut pipelines, 1, 1);
        pipelines.create_new(&mut list, 2).unwrap();
        frames.request_pipelines(&mut pipelines, 2, 2);
        frames.sync(&[View::default(), shown()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        assert!(frames.features().moment.draws());
        assert!(frames.features().dof.draws());
        let read = frames.step_sources(|steps| &mut steps.moment).scene;
        let last = frames.sampled_id(DOF_COLOR).unwrap();
        assert_eq!(read, last);
    }

    #[test]
    fn the_moment_layer_draws_its_two_passes_then_the_composite_and_the_anti_aliasing() {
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
            let mut list = DrawList::with_capacity(65536);
            let mut pipelines = PipelineCache::default();
            frames.request_pipelines(&mut pipelines, 1, 1);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            let without = steps(&frames);
            let keys = pipelines.keys().len();

            // The layer needs targets of 16-bit floats.
            frames.set_float16_targets(false);
            assert!(frames.moment_targets(frames.scene_targets()).is_none());
            frames.set_float16_targets(true);
            assert!(frames.moment_targets(frames.scene_targets()).is_some());

            // The layer waits for its pipelines: the composite, the anti-aliasing's three steps,
            // and the depth copy of a multisampled scene.
            set_step(&mut frames, |steps| &mut steps.moment, Some(()));
            frames.request_pipelines(&mut pipelines, 1, 1);
            assert!(
                !frames.features().moment.draws(),
                "the layer waits for its pipelines"
            );
            assert_eq!(
                pipelines.keys().len(),
                keys + 4 + usize::from(multisampled),
                "the layer asks for the depth copy only for a multisampled scene"
            );
            pipelines.create_new(&mut list, 2).unwrap();
            frames.request_pipelines(&mut pipelines, 2, 2);
            assert!(frames.features().moment.draws());
            frames.sync(&[View::default(), shown()]);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            assert!(frames.features().moment.declared());
            let with: Vec<String> = steps(&frames).into_iter().flatten().collect();
            let at = |name: &str| with.iter().position(|n| n == name);
            let transparent = at("Transparent").unwrap();
            let moment = at(PASS).unwrap();
            let colour = at(COLOUR_PASS).unwrap();
            let composite = at(COMPOSITE_PASS).unwrap();
            let edges = at(EDGES_PASS).unwrap();
            let blend = at(BLEND_PASS).unwrap();
            let resolve = at(RESOLVE_PASS).unwrap();
            assert!(
                transparent < moment
                    && moment < colour
                    && colour < composite
                    && composite < edges
                    && edges < blend
                    && blend < resolve,
                "the layer's steps run in order: {with:?}"
            );
            // The final pass reads the anti-aliased image, and another view keeps its passes.
            assert!(resolve < at("Final").unwrap());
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
            let groups: Vec<(u32, u32)> = operands(&list, Op::CreateBindGroup)
                .iter()
                .map(|group| (group[0], group[1]))
                .filter(|&(id, _)| {
                    (IDS.steps.moment.first_group..IDS.steps.moment.first_group + MomentIds::GROUPS)
                        .contains(&id)
                })
                .collect();
            let mut expected = vec![(IDS.steps.moment.first_group, bind_layout::MOMENT_COMPOSITE)];
            if multisampled {
                expected.push((
                    IDS.steps.moment.first_group + 1,
                    bind_layout::MOMENT_DEPTH_MS,
                ));
            }
            expected.push((
                IDS.steps.moment.first_group + 2,
                bind_layout::MOMENT_SMAA_EDGES,
            ));
            expected.push((
                IDS.steps.moment.first_group + 3,
                bind_layout::MOMENT_SMAA_BLEND,
            ));
            expected.push((
                IDS.steps.moment.first_group + 4,
                bind_layout::MOMENT_SMAA_RESOLVE,
            ));
            assert_eq!(groups, expected);
            // The layer made its two lookup tables and their sampler at its first frame.
            assert!(
                operands(&list, Op::CreateTexture)
                    .iter()
                    .any(|op| op[0] == IDS.steps.moment.area),
                "the area table is made"
            );
            assert!(
                operands(&list, Op::CreateTexture)
                    .iter()
                    .any(|op| op[0] == IDS.steps.moment.search),
                "the search table is made"
            );

            // Unused again, the layer and its targets are gone.
            set_step(&mut frames, |steps| &mut steps.moment, None);
            frames.sync(&[View::default(), shown()]);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            assert_eq!(steps(&frames), without);
        }
    }
}
