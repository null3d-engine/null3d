//! The still-camera accumulation's blend: one triangle over the render size that blends a frame's
//! scene color into a still view's kept history (see [`crate::still`]).
//!
//! The pass reads the scene color with `textureLoad`, so the texture has the same size as the
//! target: it draws at the render size, into the corner of a target of the canvas's size. Its
//! pipeline blends over the history, `src + dst * (1 - src alpha)`, and the shader writes the color
//! times the frame's weight with the weight as alpha, so the history becomes the mix of itself and
//! the color by the weight: no pass reads and writes the history at once, and no second target
//! holds the mix.
//!
//! The weight is one over the frames the view has accumulated, so the history holds their mean.
//! The first frame that blends has weight 1, which replaces whatever the history held, and a
//! resting view's frames have weight 0, which leaves it as it is. Each frame uploads the weight as
//! volatile bytes, which the still comparison leaves out.
//!
//! [`StillView`] holds the blend with the final pass's still build, which draws the history into the
//! canvas, and decides which frames may accumulate.

use null3d_gpu::drawlist::{
    DrawList, Op, buffer_usage as usage, format, layout as bind_layout, resource_kind, state_flags,
    template,
};

use crate::final_pass::{FinalIds, FinalInputs, FinalPass};
use crate::frame::{CanvasOutput, RecordError, UploadArena};
use crate::frame_step::{CompileCache, PlanStamp};
use crate::graph::{CANVAS, Pass, PassKind, Size, Target};
use crate::id_table::IdRow;
use crate::output::Antialias;
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};
use crate::still::Still;
use crate::triangle_pass::draw_triangle;

/// The still-camera accumulation's history: the mean of a still view's frames, kept from frame to
/// frame, which the final pass's still build draws while the view is still.
pub(crate) const HISTORY: &str = "accumHistory";

/// Bytes of the blend's values, as `accumulate.wgsl`'s `Settings` block lays them out.
const BLOCK: u32 = 16;
/// Bytes a frame may copy into its arena: the blend's values.
pub(crate) const UPLOAD_BYTES: usize = BLOCK as usize;
/// The format of the history, which the blend draws into.
const FORMAT: u32 = format::RGBA16_FLOAT;

/// The GPU objects of the accumulation, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct AccumulateIds {
    /// The buffer of the blend's values.
    pub(crate) buffer: u32,
    /// The blend's bind group.
    pub(crate) group: u32,
}

impl AccumulateIds {
    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            buffer: ids.buffers(1),
            group: ids.groups(1),
        }
    }
}

/// The values of the blend, as `accumulate.wgsl` lays them out.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Settings {
    /// The weight of the frame's color: one over the frames accumulated, or 0 while the view rests.
    weight: f32,
    spare: [f32; 3],
}

impl Settings {
    /// The block as bytes, for an upload.
    fn as_bytes(&self) -> &[u8] {
        // SAFETY: the struct is `repr(C)` and made only of 4-byte fields, so it has no padding,
        // and every byte of it is initialized.
        unsafe {
            std::slice::from_raw_parts(
                (self as *const Self).cast::<u8>(),
                std::mem::size_of::<Self>(),
            )
        }
    }
}

/// The accumulation's GPU objects, and what they hold.
#[derive(Debug)]
struct AccumulatePass {
    ids: AccumulateIds,
    /// The pipeline's id in the builder's cache, once asked for.
    pipeline: Option<u32>,
    created: bool,
    /// The scene color that the bind group reads, or `None` before the group exists.
    bound: Option<u32>,
}

impl AccumulatePass {
    /// The accumulation, with GPU objects from `ids`.
    pub(crate) fn new(ids: AccumulateIds) -> Self {
        Self {
            ids,
            pipeline: None,
            created: false,
            bound: None,
        }
    }

    /// Asks `pipelines` for the blend's pipeline, once, and returns its id.
    pub(crate) fn request_pipeline(&mut self, pipelines: &mut PipelineCache) -> u32 {
        *self.pipeline.get_or_insert_with(|| {
            pipelines.id(PipelineKey {
                template: template::ACCUMULATE,
                permutation: 0,
                vertex_format: 0,
                color_format: FORMAT,
                depth_format: format::NONE,
                samples: 1,
                state: state_flags::CULL_NONE | state_flags::BLEND_NORMAL,
                bias: DepthBias::NONE,
            })
        })
    }

    /// Makes the blend's buffer when the GPU lacks it, uploads the values for a frame whose weight
    /// in the average is `weight`, and binds the scene color `color` when the group is new or the
    /// frame made the plan's textures again (`textures_made`). Returns the arena's offset of the
    /// weight, so a frame that turns out to have changed can take the whole weight.
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        color: u32,
        weight: f32,
        textures_made: bool,
    ) -> Result<usize, RecordError> {
        let ids = self.ids;
        if !self.created {
            list.push(
                Op::CreateBuffer,
                &[ids.buffer, BLOCK, usage::UNIFORM | usage::COPY_DST],
            )?;
            self.created = true;
        }
        let settings = Settings {
            weight,
            spare: [0.0; 3],
        };
        let weight_at = arena.len();
        let block = settings.as_bytes();
        let (at, bytes) = arena.push_masked(block, std::slice::from_ref(&(0..block.len())))?;
        list.push(Op::WriteBuffer, &[ids.buffer, 0, at, bytes])?;
        if textures_made || self.bound != Some(color) {
            list.push(
                Op::CreateBindGroup,
                &[
                    ids.group,
                    bind_layout::ACCUMULATE,
                    2,
                    0,
                    resource_kind::BUFFER,
                    ids.buffer,
                    0,
                    BLOCK,
                    1,
                    resource_kind::TEXTURE,
                    color,
                    0,
                    0,
                ],
            )?;
            self.bound = Some(color);
        }
        Ok(weight_at)
    }

    /// Records the blend inside the render pass that the render graph began into the history.
    pub(crate) fn record(&self, list: &mut DrawList) -> Result<(), RecordError> {
        let pipeline = self
            .pipeline
            .expect("the accumulation asks for its pipeline before it records");
        draw_triangle(list, pipeline, self.ids.group)
    }

    /// Forgets the GPU objects, so the next frame makes them again, after the thread that draws
    /// replaced the GPU. The pipeline keeps its id, which the cache creates again.
    pub(crate) fn reset_gpu(&mut self) {
        self.forget_sources();
        self.created = false;
    }

    /// Forgets the textures that the bind groups name, as the frame made the plan's textures again.
    /// A pass that sits out that frame then binds the new ones at its next draw.
    pub(crate) fn forget_sources(&mut self) {
        self.bound = None;
    }
}

/// The accumulation of the camera's view while it is still: the blend into the kept history, and
/// the final pass's build that draws the history in place of the frame's color.
///
/// The passes stay declared on the HDR path while the page lets a view accumulate, and each
/// frame's recording picks them or the final pass, so a view that becomes still or moves again
/// compiles nothing. The 8-bit path declares neither: its color holds display color, which the
/// final pass does not tone map.
#[derive(Debug)]
pub(crate) struct StillView {
    blend: AccumulatePass,
    final_pass: FinalPass,
    /// True while the page lets a still view accumulate its frames: hold mode and the image tests
    /// turn it off.
    enabled: bool,
    /// True on the HDR path.
    hdr: bool,
    /// True when the canvas keeps the scene's alpha, which the blend does not average.
    canvas_alpha: bool,
    declared: bool,
    /// True once the blend's pipeline and the still build's are built.
    built: bool,
    /// True while the frame records the blend and the still build.
    accumulates: bool,
    /// The weight of the frame being recorded in the view's average.
    weight: f32,
    /// The textures that the blend reads and the still build reads, once for each compile of the
    /// graph.
    textures: CompileCache<[u32; 2]>,
    /// The upload arena's offset of the blend's weight, in a frame that blends.
    weight_at: Option<usize>,
}

/// The anti-aliasing mode of the still build for a scene drawn in `antialias`: the mode without
/// FXAA, because the accumulated frames smooth the edges themselves.
fn still_antialias(antialias: Antialias) -> Antialias {
    if antialias == Antialias::Fxaa {
        Antialias::None
    } else {
        antialias
    }
}

impl StillView {
    /// The accumulation into `canvas`, with GPU objects from `blend` and `final_pass`.
    #[optimize(size)]
    pub(crate) fn new(blend: AccumulateIds, final_pass: FinalIds, canvas: CanvasOutput) -> Self {
        let antialias = still_antialias(canvas.antialias);
        Self {
            blend: AccumulatePass::new(blend),
            final_pass: FinalPass::new(final_pass, canvas.scene_color, antialias),
            enabled: true,
            hdr: canvas.scene_color.is_hdr(),
            canvas_alpha: canvas.transparent,
            declared: false,
            built: false,
            accumulates: false,
            weight: 1.0,
            textures: CompileCache::default(),
            weight_at: None,
        }
    }

    /// Draws into `canvas` from the next frame on.
    #[optimize(size)]
    pub(crate) fn set_canvas(&mut self, canvas: CanvasOutput) {
        self.hdr = canvas.scene_color.is_hdr();
        self.canvas_alpha = canvas.transparent;
        self.final_pass
            .set_mode(canvas.scene_color, still_antialias(canvas.antialias));
    }

    /// Draws with the custom tone curve of `template`, or with the pass's own curves with `None`.
    pub(crate) fn set_tone_curve(&mut self, template: Option<u32>) {
        self.final_pass.set_tone_curve(template);
    }

    /// Says whether the page lets a still view accumulate its frames. Returns true when the passes
    /// must be declared again.
    pub(crate) fn set_enabled(&mut self, enabled: bool) -> bool {
        std::mem::replace(&mut self.enabled, enabled) != enabled
    }

    /// Notes that the passes are being declared, and returns the history's target while the
    /// accumulation is among them.
    pub(crate) fn declare(&mut self) -> Option<Target> {
        self.declared = self.enabled && self.hdr;
        self.declared.then(|| Target::color(FORMAT))
    }

    /// The declarations of the blend, which reads the resource `color` and draws over the history,
    /// and of the still build, which draws the history into the canvas.
    #[optimize(size)]
    pub(crate) fn passes(color: &'static str) -> [Pass; 2] {
        [
            Pass::new("Accumulate", PassKind::Fullscreen)
                .reads(color)
                .writes_part(HISTORY),
            Pass::new("FinalStill", PassKind::Fullscreen)
                .size(Size::Canvas)
                .reads(HISTORY)
                .writes(CANVAS),
        ]
    }

    /// Asks `pipelines` for the pipelines while a view may accumulate, once the first frame has
    /// drawn. The first frame then never waits for them, and a view that becomes still later finds
    /// them built and its frame makes no GPU object.
    #[optimize(size)]
    pub(crate) fn request_pipelines(
        &mut self,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) {
        self.built = self.declared && pipelines_built != 0 && {
            let blend = self.blend.request_pipeline(pipelines);
            self.final_pass.request_pipeline(pipelines, false);
            let still = self.final_pass.plain_pipeline();
            pipelines.built(blend, pipelines_built)
                && still.is_some_and(|id| pipelines.built(id, pipelines_built))
        };
    }

    /// True when the passes can draw a still view: they are declared and built, and the canvas keeps
    /// no alpha, since the blend averages color alone.
    pub(crate) fn ready(&self) -> bool {
        self.declared && self.built && !self.canvas_alpha
    }

    /// True while the declarations hold the accumulation.
    pub(crate) fn declared(&self) -> bool {
        self.declared
    }

    /// Says how still the view is in the frame about to be recorded, and whether the frame is
    /// `eligible`: then the frame blends its color into the history with the state's weight, and
    /// draws the still build in place of the final pass.
    pub(crate) fn set(&mut self, still: Still, eligible: bool) {
        self.weight = still.weight();
        self.accumulates = still.accumulating() && eligible;
    }

    /// True while the frame records the blend and the still build.
    pub(crate) fn accumulates(&self) -> bool {
        self.accumulates
    }

    /// The upload arena's offset of the blend's weight, in a frame that blends a still view.
    pub(crate) fn weight_at(&self) -> Option<usize> {
        self.weight_at
    }

    /// Bytes that one frame may copy into its arena for the passes.
    pub(crate) fn upload_bound(&self) -> usize {
        if self.declared {
            UPLOAD_BYTES + FinalPass::UPLOAD_BYTES
        } else {
            0
        }
    }

    /// The textures of the resource `color` and of the history, from `find` once for each `stamp`.
    #[optimize(size)]
    pub(crate) fn find(
        &self,
        stamp: PlanStamp,
        color: &str,
        find: impl Fn(&str) -> Option<u32>,
    ) -> CompileCache<[u32; 2]> {
        let mut textures = self.textures;
        textures.get_or(stamp, || {
            [color, HISTORY]
                .map(|name| find(name).expect("the accumulation reads a planned texture"))
        });
        textures
    }

    /// Makes the blend's objects, binds it to the color in `textures` and uploads its weight, in
    /// every frame alike while the blend is declared, so a view that becomes still changes only what
    /// the comparison leaves out. The weight is a volatile part of the arena; a frame that blends
    /// notes its offset. With no `textures` the blend is not declared.
    #[optimize(size)]
    pub(crate) fn upload_blend(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        textures: Option<CompileCache<[u32; 2]>>,
        textures_made: bool,
    ) -> Result<(), RecordError> {
        self.weight_at = None;
        let Some(textures) = textures else {
            return Ok(());
        };
        self.textures = textures;
        let [color, _] = self.planned();
        let weight_at = self
            .blend
            .prepare(list, arena, color, self.weight, textures_made)?;
        self.weight_at = self.accumulates.then_some(weight_at);
        Ok(())
    }

    /// The textures that [`StillView::upload_blend`] took.
    fn planned(&self) -> [u32; 2] {
        self.textures
            .last()
            .expect("the accumulation finds its textures before it reads them")
    }

    /// Uploads and binds the still build while it is declared, from what the frame's final pass
    /// reads. It does so in every frame alike, whether the view is still or not, so a view that
    /// becomes still changes only the commands that the comparison leaves out. The build draws
    /// without bloom, an outline or folded effects, which [`StillView::set`]'s caller rules out.
    /// It draws the first of the two steps in a `two_step` frame.
    #[optimize(size)]
    pub(crate) fn upload_final(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        inputs: &FinalInputs,
        textures_made: bool,
        two_step: bool,
    ) -> Result<(), RecordError> {
        if !self.declared {
            return Ok(());
        }
        let inputs = FinalInputs {
            color: self.planned()[1],
            bloom: None,
            outline: None,
            tone_mask: None,
            fold: None,
            ..*inputs
        };
        self.final_pass.set_resolves(two_step);
        self.final_pass
            .prepare(list, arena, &inputs, textures_made, true)
    }

    /// Records the blend inside the render pass that the render graph began into the history.
    pub(crate) fn record_blend(&self, list: &mut DrawList) -> Result<(), RecordError> {
        self.blend.record(list)
    }

    /// Records the still build inside the render pass that the render graph began.
    pub(crate) fn record_final(&self, list: &mut DrawList) -> Result<(), RecordError> {
        self.final_pass.record(list, false)
    }

    /// Forgets the GPU objects, so the next frame makes them again.
    pub(crate) fn reset_gpu(&mut self) {
        self.blend.reset_gpu();
        self.final_pass.reset_gpu();
    }

    /// Forgets the textures that the bind groups name, as the frame made the plan's textures again.
    pub(crate) fn forget_sources(&mut self) {
        self.blend.forget_sources();
        self.final_pass.forget_sources();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const IDS: AccumulateIds = AccumulateIds {
        buffer: 1,
        group: 2,
    };

    #[test]
    fn the_blend_uploads_its_weight_as_volatile_bytes_and_binds_once() {
        let mut pass = AccumulatePass::new(IDS);
        let mut pipelines = PipelineCache::default();
        let id = pass.request_pipeline(&mut pipelines);
        assert_eq!(pass.request_pipeline(&mut pipelines), id);
        assert_eq!(pipelines.keys().len(), 1);
        assert_ne!(pipelines.keys()[0].state & state_flags::BLEND_NORMAL, 0);

        let mut list = DrawList::with_capacity(256);
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        let at = pass.prepare(&mut list, &mut arena, 10, 0.25, true).unwrap();
        // The weight's bytes are all volatile: the still comparison leaves them out.
        assert_eq!(at, 0);
        let weight = f32::from_le_bytes(arena.bytes()[at..at + 4].try_into().unwrap());
        assert_eq!(weight, 0.25);
        assert_eq!(arena.volatile(), std::slice::from_ref(&(0..BLOCK as usize)));
        assert_eq!(pass.bound, Some(10));
        // Each later frame uploads the weight alone, as the same command whatever its value, and
        // binds nothing again while the color holds.
        let before = list.len();
        arena.begin_frame().unwrap();
        pass.prepare(&mut list, &mut arena, 10, 0.5, false).unwrap();
        let one_frame = list.len() - before;
        arena.begin_frame().unwrap();
        pass.prepare(&mut list, &mut arena, 10, 0.0, false).unwrap();
        assert_eq!(list.len() - before, 2 * one_frame);
        // A color that moved binds again.
        arena.begin_frame().unwrap();
        pass.prepare(&mut list, &mut arena, 20, 0.5, false).unwrap();
        assert_eq!(pass.bound, Some(20));
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use super::*;
    use crate::frame_graph::test_graph::{frame_graph, set_step, shown, steps};
    use crate::graph::RenderScale;
    use crate::moment::{self, MOMENT_RESOLVED};
    use crate::view::View;

    #[test]
    fn the_hdr_path_declares_the_still_blend_and_build_where_the_page_lets_a_view_accumulate() {
        for (format, declared) in [(format::RGBA16_FLOAT, true), (format::CANVAS, false)] {
            let mut frames = frame_graph(format, Antialias::Msaa, true, false);
            frames.set_still_enabled(true);
            frames.sync(&[View::default()]);
            let graph = frames.graph();
            for name in ["Accumulate", "FinalStill"] {
                assert_eq!(graph.find_pass(name).is_some(), declared, "{name}");
            }
            assert_eq!(frames.still().declared(), declared);
            // The blend's weight and the still build's settings each take a block of the frame's
            // upload arena, so the bound grows by both where the graph declares them.
            let moving = frame_graph(format, Antialias::Msaa, true, false).upload_bound();
            let blocks = UPLOAD_BYTES + FinalPass::UPLOAD_BYTES;
            assert_eq!(
                frames.upload_bound(),
                moving + if declared { blocks } else { 0 }
            );
            // Without a built pipeline no frame may blend yet.
            assert!(!frames.still_eligible());
            frames.set_still_enabled(false);
            assert!(frames.graph().find_pass("Accumulate").is_none());
        }
    }

    #[test]
    fn the_still_blend_follows_the_moment_layers_anti_aliasing_through_every_declaration() {
        let canvas = (320, 180);
        for antialias in [Antialias::Msaa, Antialias::Fxaa] {
            let mut frames = frame_graph(format::RGBA16_FLOAT, antialias, true, false);
            frames.set_still_enabled(true);
            frames.sync(&[View::default(), shown()]);
            frames.set_transparent(true);
            set_step(&mut frames, |steps| &mut steps.moment, Some(()));
            let mut list = DrawList::with_capacity(65536);
            let mut pipelines = PipelineCache::default();
            frames.request_pipelines(&mut pipelines, 1, 1);
            pipelines.create_new(&mut list, 2).unwrap();
            frames.request_pipelines(&mut pipelines, 2, 2);
            assert!(frames.features().moment.draws());
            // The first declaration with the layer, then the declarations again that a step to a
            // lighter preset makes: a render scale below the canvas's, and a setting that
            // declares the passes again. Each compiles only when every texture that a pass
            // reads has a pass before it that makes it.
            for step in 0..3 {
                match step {
                    1 => frames.set_scaling(true, RenderScale::FULL),
                    2 => frames.declare_again(),
                    _ => {}
                }
                frames.sync(&[View::default(), shown()]);
                frames
                    .prepare(&mut list, canvas, RenderScale::FULL)
                    .unwrap_or_else(|error| panic!("step {step} with {antialias:?}: {error:?}"));
                assert!(frames.features().moment.declared() && frames.still().declared());
                let order: Vec<String> = steps(&frames).into_iter().flatten().collect();
                let at = |name: &str| order.iter().position(|pass| pass == name);
                assert!(
                    at(moment::RESOLVE_PASS) < at("Accumulate") && at("Accumulate").is_some(),
                    "the blend reads the anti-aliased color: {order:?}"
                );
                let textures =
                    (frames.still()).find(frames.plan_stamp(), frames.color_output(), |name| {
                        frames.sampled_id(name)
                    });
                assert_eq!(
                    textures.last().unwrap()[0],
                    frames.sampled_id(MOMENT_RESOLVED).unwrap()
                );
            }
        }
    }
}
