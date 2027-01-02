//! The passes that take the scene's color to the canvas: the resolve pass of the 8-bit path with
//! MSAA, or the final pass (see [`crate::final_pass`]). [`CanvasPasses`] holds which of them a
//! frame draws, and the frame graph declares them and places them after the scene's passes.
//!
//! Below the whole canvas's render scale the final pass draws in two steps: the first draws the
//! scene's display color at the render size into [`OUTPUT_COLOR`], and the second scales that up to
//! the canvas. A sketch that sharpens draws the same two steps at the whole canvas's scale. The
//! declarations hold the first step for the whole time that the render scale can drop or the
//! sketch sharpens, and a frame draws one step or two without declaring anything again.
//!
//! A still view draws its accumulated color with the final pass's still build in place of the one
//! final pass, or in place of the first of the two steps (see [`crate::accumulate::StillView`]).

use null3d_gpu::drawlist::{DrawList, format};
use null3d_gpu::pass_role::PassRole;

use crate::accumulate::{AccumulateIds, StillView};
use crate::final_pass::{FinalIds, FinalInputs, FinalPass};
use crate::frame::{CanvasOutput, RecordError, UploadArena};
use crate::grading::Grading;
use crate::graph::{CANVAS, Pass, PassId, PassKind, RenderGraph, RenderScale, Size, Target};
use crate::id_table::IdRow;
use crate::output::{Antialias, SceneColor};
use crate::pipelines::PipelineCache;
use crate::scope;

/// The target of the first step of the two-step pass: the scene's display color at the render size,
/// which the second step scales up to the canvas.
pub(crate) const OUTPUT_COLOR: &str = "outputColor";

/// A pass that a frame draws in place of others, or others in place of it, on the way to the
/// canvas. The still comparison leaves out the words of each (see [`crate::still`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CanvasStep {
    /// The still-camera accumulation's blend, which mixes the scene color into a still view's kept
    /// history.
    Accumulate,
    /// Tone maps the scene color into the canvas, or draws the second of the two steps.
    Final,
    /// Tone maps a still view's accumulated color into the canvas, in place of the final pass,
    /// without FXAA: the accumulation smooths the edges.
    FinalStill,
    /// [`CanvasStep::Final`] with bloom's levels added.
    FinalBloom,
    /// Draws the first step of the two-step pass: the scene's display color at the render size,
    /// into [`OUTPUT_COLOR`].
    Output,
    /// [`CanvasStep::Output`] with bloom's base level added.
    OutputBloom,
}

impl CanvasStep {
    /// The role of the pass in the draw list.
    pub(crate) fn label(self) -> PassRole {
        match self {
            Self::Accumulate => PassRole::Accumulate,
            Self::Final => PassRole::Final,
            Self::FinalStill => PassRole::FinalStill,
            Self::FinalBloom => PassRole::FinalBloom,
            Self::Output => PassRole::Output,
            Self::OutputBloom => PassRole::OutputBloom,
        }
    }

    /// The GPU scope of the pass, by which the timings name it.
    pub(crate) fn scope(self) -> u32 {
        match self {
            Self::Accumulate => scope::ACCUMULATE,
            Self::Final => scope::FINAL,
            Self::FinalStill => scope::FINAL_STILL,
            Self::FinalBloom => scope::FINAL_BLOOM,
            Self::Output => scope::OUTPUT,
            Self::OutputBloom => scope::OUTPUT_BLOOM,
        }
    }

    /// True for the pass that reads the scene's high dynamic range color in a frame that draws the
    /// final pass in two steps, or in one. The passes that write what it reads beside the color,
    /// such as the light meter's, record before it.
    pub(crate) fn tone_maps(self, two_step: bool) -> bool {
        if two_step {
            matches!(self, Self::Output | Self::OutputBloom)
        } else {
            matches!(self, Self::Final | Self::FinalBloom)
        }
    }
}

/// The GPU objects of the passes, in the order that [`CanvasIds::take`] takes them.
#[derive(Clone, Copy, Debug)]
pub(crate) struct CanvasIds {
    pub(crate) final_pass: FinalIds,
    /// The still-camera accumulation's buffer and bind group.
    pub(crate) accumulate: AccumulateIds,
    /// The GPU objects of the final pass's still build, which draws a still view's accumulated
    /// color. It owns its settings, bind group, blank tables and sampler, as the first step of the
    /// two-step pass does.
    pub(crate) still_pass: FinalIds,
    /// The GPU objects of the first step of the two-step pass, which owns its settings, bind group,
    /// blank tables and sampler, so that it never destroys the final pass's.
    pub(crate) output_pass: FinalIds,
    /// The bind group of the second step of the two-step pass, which the final pass draws: it reads
    /// the first step's target.
    pub(crate) present_group: u32,
}

impl CanvasIds {
    /// Takes the ids of the passes' objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            final_pass: FinalIds::take(ids),
            accumulate: AccumulateIds::take(ids),
            still_pass: FinalIds::take(ids),
            output_pass: FinalIds::take(ids),
            present_group: ids.groups(1),
        }
    }
}

/// The declared passes that can take the scene color to the canvas: the resolve pass, and the final
/// pass's declarations by whether they read the outline mask.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Outputs {
    pub(crate) resolve: PassId,
    pub(crate) finals: [PassId; 2],
    /// The first step of the two-step pass while it is declared.
    pub(crate) output: Option<PassId>,
}

/// What the passes read in a frame that runs the final pass.
pub(crate) struct CanvasInputs {
    /// The inputs of the one final pass, with the frame's whole grading.
    pub(crate) whole: FinalInputs,
    /// The texture that the second step reads, while the two steps are declared, and the size of
    /// the picture in it.
    pub(crate) shown: Option<(u32, (u32, u32))>,
    /// The mask of the surfaces that keep their display color, for the first step, once the
    /// declared first step reads it.
    pub(crate) first_mask: Option<u32>,
    /// True when the frame's list made the plan's textures again.
    pub(crate) textures_made: bool,
    /// True when the frame draws the two steps.
    pub(crate) two_step: bool,
}

/// The passes that take the scene's color to the canvas, with the settings that choose among them.
#[derive(Debug)]
pub(crate) struct CanvasPasses {
    /// True when the scene's render pass can resolve its color into the canvas: on the 8-bit path
    /// with MSAA.
    resolves: bool,
    /// True when the scene color holds high dynamic range color.
    hdr: bool,
    /// True when the render scale may drop below the whole canvas, so the final pass runs to scale
    /// the image up even where the scene could resolve into the canvas.
    scales: bool,
    /// The render scale that the frame being recorded asks for, which the frame draws at once the
    /// second step's pipeline is built.
    asked_scale: RenderScale,
    /// True while the sketch sets a color grading table or the vignette, so the final pass runs to
    /// grade the image even where the scene could resolve into the canvas.
    grades: bool,
    /// True while the sketch sharpens, so the final pass runs to sharpen the image even where the
    /// scene could resolve into the canvas.
    sharpens: bool,
    /// True when the declarations hold the two-step pass.
    two_step_declared: bool,
    /// True once the second step's pipeline is built. It is the final pass's only build with the
    /// upscale and the sharpening, so until then the frame draws at the whole canvas's scale and
    /// does not sharpen: the one final pass reads the texel under each pixel.
    two_step_built: bool,
    /// The declared passes.
    outputs: Option<Outputs>,
    final_pass: FinalPass,
    /// The first step of the two-step pass.
    output_pass: FinalPass,
    /// The accumulation of a still view.
    pub(crate) still: StillView,
}

/// True when the scene's render pass can resolve its color into `canvas`.
fn resolves(scene_color: SceneColor, antialias: Antialias) -> bool {
    !scene_color.is_hdr() && antialias == Antialias::Msaa
}

impl CanvasPasses {
    /// The passes into `canvas`, with GPU objects from `ids`.
    #[optimize(size)]
    pub(crate) fn new(ids: CanvasIds, canvas: CanvasOutput) -> Self {
        let (scene_color, antialias) = (canvas.scene_color, canvas.antialias);
        Self {
            resolves: resolves(scene_color, antialias),
            hdr: scene_color.is_hdr(),
            scales: false,
            asked_scale: RenderScale::FULL,
            grades: false,
            sharpens: false,
            two_step_declared: false,
            two_step_built: false,
            outputs: None,
            final_pass: FinalPass::new(ids.final_pass, scene_color, antialias)
                .presents(ids.present_group),
            output_pass: FinalPass::new(ids.output_pass, scene_color, antialias).resolve(),
            still: StillView::new(ids.accumulate, ids.still_pass, canvas),
        }
    }

    /// Draws into `canvas` from the next frame on.
    #[optimize(size)]
    pub(crate) fn set_canvas(&mut self, canvas: CanvasOutput) {
        let (scene_color, antialias) = (canvas.scene_color, canvas.antialias);
        self.resolves = resolves(scene_color, antialias);
        self.hdr = scene_color.is_hdr();
        self.final_pass.set_mode(scene_color, antialias);
        self.output_pass.set_mode(scene_color, antialias);
        self.still.set_canvas(canvas);
    }

    /// Draws with the custom tone curve whose pipelines take the templates from `template` on, or
    /// with the passes' own curves with `None`.
    pub(crate) fn set_tone_curve(&mut self, template: Option<u32>) {
        self.final_pass.set_tone_curve(template);
        // The two-step pass's first step runs the tone curve below the whole canvas's scale.
        self.output_pass.set_tone_curve(template);
        self.still.set_tone_curve(template);
    }

    /// Says whether the render scale may drop below the whole canvas, and the scale `asked` that
    /// the frame asks for. Returns true when the passes must be declared again.
    pub(crate) fn set_scaling(&mut self, scales: bool, asked: RenderScale) -> bool {
        self.asked_scale = asked;
        std::mem::replace(&mut self.scales, scales) != scales
    }

    /// Says whether the sketch sharpens. Returns true when the passes must be declared again.
    pub(crate) fn set_sharpens(&mut self, sharpens: bool) -> bool {
        std::mem::replace(&mut self.sharpens, sharpens) != sharpens
    }

    /// Says whether the sketch sets a color grading table or the vignette. Returns true when that
    /// changed.
    pub(crate) fn set_grades(&mut self, grades: bool) -> bool {
        std::mem::replace(&mut self.grades, grades) != grades
    }

    /// True when the settings need the final pass to take the scene color to the canvas, whatever
    /// the frame's other passes read.
    pub(crate) fn needs_final(&self) -> bool {
        !self.resolves || self.grades || self.two_step_wanted()
    }

    /// True when the sketch sharpens.
    pub(crate) fn sharpens(&self) -> bool {
        self.sharpens
    }

    /// True when the final pass draws its FXAA build.
    pub(crate) fn fxaa(&self) -> bool {
        self.final_pass.fxaa()
    }

    /// True when a frame wants the two-step pass: the render scale can drop below the whole
    /// canvas, or the sketch sharpens, which reads the first step's display color at the whole
    /// scale too. A frame asks for the pipelines of the passes that it wants before it declares
    /// them, so this answers in a frame that has not declared anything yet.
    fn two_step_wanted(&self) -> bool {
        self.scales || self.sharpens
    }

    /// True when the declarations hold the two-step pass.
    pub(crate) fn two_step_declared(&self) -> bool {
        self.two_step_declared
    }

    /// True once the second step's pipeline is built, so a frame may draw below the whole canvas's
    /// render scale.
    pub(crate) fn two_step_built(&self) -> bool {
        self.two_step_built
    }

    /// True when a frame at render scale `scale` draws the two-step pass: the pass is declared, the
    /// second step's pipeline is built, and either the frame draws below the whole canvas's render
    /// scale or the sketch sharpens. A crossing changes only this answer and declares nothing
    /// again.
    pub(crate) fn two_step_runs(&self, scale: RenderScale) -> bool {
        self.two_step_declared
            && self.two_step_built
            && (scale != RenderScale::FULL || self.sharpens)
    }

    /// The two-step answers of a frame at render scale `scale`, for the development probe that asks
    /// why a browser skipped the pass: whether the frame wanted it, declared it, had its second
    /// step built and drew it, then the scale in thousandths.
    pub(crate) fn two_step_report(&self, scale: RenderScale) -> [u32; 5] {
        [
            self.two_step_wanted() as u32,
            self.two_step_declared as u32,
            self.two_step_built as u32,
            self.two_step_runs(scale) as u32,
            scale.thousandths(),
        ]
    }

    /// The render scale that the next frame draws at when it asks for `asked`. `scales` says
    /// whether its render scale may drop below the whole canvas and `sharpens` whether it sharpens.
    /// Only the second step's build scales the image up, so a frame draws the whole canvas until
    /// the thread that draws has that build, by `pipelines_built`.
    pub(crate) fn drawn_scale(
        &self,
        asked: RenderScale,
        scales: bool,
        sharpens: bool,
        pipelines: &PipelineCache,
        pipelines_built: u32,
    ) -> RenderScale {
        let built = pipelines_built == 0
            || self
                .final_pass
                .present_pipeline()
                .is_some_and(|id| pipelines.built(id, pipelines_built));
        if (scales || sharpens) && built {
            asked
        } else {
            RenderScale::FULL
        }
    }

    /// Bytes that one frame may copy into its arena for the passes. The final pass can start to run
    /// in any frame, once the render scale can drop.
    pub(crate) fn upload_bound(&self) -> usize {
        let steps = 1 + usize::from(self.two_step_declared);
        steps * FinalPass::UPLOAD_BYTES + self.still.upload_bound()
    }

    /// Notes that the passes are being declared, and returns true when the two steps are among
    /// them.
    pub(crate) fn declare(&mut self) -> bool {
        self.two_step_declared = self.two_step_wanted();
        self.two_step_declared
    }

    /// The first step's declaration: one triangle over the render size, which draws the display
    /// color of the resource `color` into [`OUTPUT_COLOR`], and its step. `bloom` is bloom's base
    /// level while bloom draws. It draws at [`Size::Full`], so it fills the render size and its
    /// `whole` test holds.
    #[optimize(size)]
    pub(crate) fn first_pass(
        color: &'static str,
        bloom: Option<&'static str>,
    ) -> (Pass, CanvasStep) {
        let (name, step) = if bloom.is_some() {
            ("OutputBloom", CanvasStep::OutputBloom)
        } else {
            ("Output", CanvasStep::Output)
        };
        let pass = Pass::new(name, PassKind::Fullscreen)
            .optional()
            .size(Size::Full)
            .reads(color)
            .creates(OUTPUT_COLOR, Target::color(format::CANVAS));
        (reads_some(pass, bloom), step)
    }

    /// The final pass's declaration, its name while it reads the outline mask too, and its step. It
    /// reads the resource `color`, or `shown` in the second of the two steps, and `bloom`, bloom's
    /// base level while bloom draws.
    #[optimize(size)]
    pub(crate) fn final_pass(
        color: &'static str,
        bloom: Option<&'static str>,
        shown: Option<&'static str>,
    ) -> (Pass, &'static str, CanvasStep) {
        let (name, outlined, step) = if bloom.is_some() {
            ("FinalBloom", "FinalBloomOutline", CanvasStep::FinalBloom)
        } else {
            ("Final", "FinalOutline", CanvasStep::Final)
        };
        let pass = Pass::new(name, PassKind::Fullscreen).size(Size::Canvas);
        let pass = reads_some(pass, bloom).reads(color).writes(CANVAS);
        (reads_some(pass, shown), outlined, step)
    }

    /// Takes the declared passes, for [`CanvasPasses::enable`].
    pub(crate) fn set_outputs(&mut self, outputs: Outputs) {
        self.outputs = Some(outputs);
    }

    /// Switches on the pass that takes the scene color to the canvas in `graph`, and off the
    /// others: the final pass while it `runs`, or else the resolve pass. `masks` says whether the
    /// final pass reads the outline mask.
    #[optimize(size)]
    pub(crate) fn enable(&self, graph: &mut RenderGraph, runs: bool, masks: bool) {
        let Some(outputs) = self.outputs else {
            return;
        };
        graph.set_enabled(outputs.resolve, !runs);
        // At the whole canvas's scale the final pass draws as it does without the two-step pass.
        // Below it the same pass draws the second step.
        for (mask, pass) in outputs.finals.into_iter().enumerate() {
            graph.set_enabled(pass, runs && masks == (mask == 1));
        }
        // The first step draws the scene's display color at the render size.
        if let Some(pass) = outputs.output {
            graph.set_enabled(pass, runs);
        }
    }

    /// Asks `pipelines` for the passes' pipelines, with the builds that add bloom while the sketch
    /// wants `bloom`, and returns the final pass's own build with bloom once it asked for it.
    #[optimize(size)]
    pub(crate) fn request_pipelines(
        &mut self,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
        bloom: bool,
    ) -> Option<u32> {
        let final_bloom = self.final_pass.request_pipeline(pipelines, bloom);
        self.still.request_pipelines(pipelines, pipelines_built);
        // While the two steps are wanted, they ask for their pipelines before a frame first
        // draws them: a render scale below the whole canvas's, or the sharpening at the whole
        // scale. The first step draws the final pass's builds, which are built with it, so the
        // second step's plain build alone decides when the two steps can draw. The wish holds the
        // answer, not the declaration: the passes of a frame are declared after its pipelines are
        // asked for, so the first frame that wants the steps draws them too. A first frame that
        // draws at the whole scale and does not sharpen leaves the second step out, so it never
        // waits for that build: it builds behind the first frame, and the frames draw at the whole
        // scale until it is built.
        self.two_step_built = self.two_step_wanted()
            && (pipelines_built != 0 || self.asked_scale != RenderScale::FULL || self.sharpens)
            && {
                self.output_pass.request_pipeline(pipelines, bloom);
                let present = self.final_pass.request_present(pipelines);
                pipelines.built(present, pipelines_built)
            };
        final_bloom
    }

    /// Asks `pipelines` for the final pass's fold build (see [`FinalPass::request_fold`]).
    pub(crate) fn request_fold(
        &mut self,
        pipelines: &mut PipelineCache,
        template: u32,
        multisampled: bool,
    ) -> u32 {
        self.final_pass
            .request_fold(pipelines, template, multisampled)
    }

    /// Makes the passes' objects, uploads their settings and binds what they read, `inputs`.
    #[optimize(size)]
    pub(crate) fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        inputs: &CanvasInputs,
    ) -> Result<(), RecordError> {
        let whole = inputs.whole;
        let (made, two_step) = (inputs.textures_made, inputs.two_step);
        let grading = whole.grading;
        // The sharpening runs in the second step alone, which reads display color: a pass that
        // read high dynamic range color would tone map each of the sharpening's taps.
        let one_pass = FinalInputs {
            grading: Grading {
                sharpen: None,
                ..grading
            },
            ..whole
        };
        self.final_pass
            .prepare(list, arena, &one_pass, made, !two_step)?;
        // The first of the two steps takes only the vignette of high dynamic range color: the
        // built-in table grades display color, which the second step holds.
        let first_grading = Grading {
            grade: None,
            vignette: grading.vignette.filter(|_| self.hdr),
            lut: None,
            sharpen: None,
        };
        // The still build draws the whole pass into the canvas at the whole canvas's render scale.
        // Below it, it draws the first of the two steps in that step's place, and the second step
        // scales it up and grades it as it does a moving frame: the still build has no upscale of
        // its own.
        let still = FinalInputs {
            grading: if two_step {
                first_grading
            } else {
                one_pass.grading
            },
            ..whole
        };
        self.still
            .upload_final(list, arena, &still, made, two_step)?;
        let Some((shown, shown_size)) = inputs.shown else {
            return Ok(());
        };
        // While the render scale can drop, every frame keeps the two steps' bind groups ready, so a
        // crossing of the whole canvas's scale makes no GPU object. The first step draws the display
        // color at the render size, with the bloom, and the second scales it up to the canvas, with
        // the grading, the sharpening and the outline. The vignette darkens high dynamic range color
        // in the first step and display color in the second.
        let first = FinalInputs {
            grading: first_grading,
            // The first step skips the tone curve where the mask marks a surface that keeps its
            // display color. The outline's line itself is painted in the second step.
            outline: None,
            tone_mask: inputs.first_mask,
            fold: None,
            ..whole
        };
        self.output_pass
            .prepare(list, arena, &first, made, two_step)?;
        let second = FinalInputs {
            color: shown,
            render_size: shown_size,
            bloom: None,
            grading: Grading {
                vignette: grading.vignette.filter(|_| !self.hdr),
                ..grading
            },
            fold: None,
            exposure: None,
            local: None,
            ..whole
        };
        self.final_pass
            .prepare_present(list, arena, &second, made, two_step)
    }

    /// True when a frame draws the pass of `step`, in two steps or in one. A still view draws its
    /// accumulated color in place of the final pass: in one step at the whole canvas's render
    /// scale, and below it in the first of the two steps, which the second step scales up.
    pub(crate) fn draws(&self, step: CanvasStep, two_step: bool) -> bool {
        let still = self.still.accumulates();
        match step {
            CanvasStep::Output | CanvasStep::OutputBloom => two_step,
            CanvasStep::Final | CanvasStep::FinalBloom => !still || two_step,
            CanvasStep::FinalStill => still && !two_step,
            CanvasStep::Accumulate => still,
        }
    }

    /// Records the pass of `step` inside the render pass that the render graph began.
    pub(crate) fn record(
        &self,
        list: &mut DrawList,
        step: CanvasStep,
        two_step: bool,
    ) -> Result<(), RecordError> {
        let bloom = matches!(step, CanvasStep::FinalBloom | CanvasStep::OutputBloom);
        match step {
            CanvasStep::Accumulate => self.still.record_blend(list),
            CanvasStep::Final | CanvasStep::FinalBloom if two_step => {
                self.final_pass.record_present(list)
            }
            CanvasStep::Final | CanvasStep::FinalBloom => self.final_pass.record(list, bloom),
            CanvasStep::Output | CanvasStep::OutputBloom if !self.still.accumulates() => {
                self.output_pass.record(list, bloom)
            }
            _ => self.still.record_final(list),
        }
    }

    /// Forgets the GPU objects, so the next frame makes them again, after the thread that draws
    /// replaced the GPU.
    #[optimize(size)]
    pub(crate) fn reset_gpu(&mut self) {
        self.final_pass.reset_gpu();
        self.output_pass.reset_gpu();
        self.still.reset_gpu();
    }

    /// Forgets the textures that the bind groups name, as the frame made the plan's textures again.
    #[optimize(size)]
    pub(crate) fn forget_sources(&mut self) {
        self.final_pass.forget_sources();
        self.output_pass.forget_sources();
        self.still.forget_sources();
    }
}

/// The pass, reading `resource` too where there is one.
fn reads_some(pass: Pass, resource: Option<&'static str>) -> Pass {
    match resource {
        Some(resource) => pass.reads(resource),
        None => pass,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::still::Still;

    const IDS: CanvasIds = CanvasIds::take(&mut IdRow::from(1));

    fn passes(format: u32, antialias: Antialias) -> CanvasPasses {
        let canvas = CanvasOutput {
            scene_color: SceneColor::from_format(format),
            antialias,
            transparent: false,
        };
        CanvasPasses::new(IDS, canvas)
    }

    /// A view that has accumulated a frame.
    fn accumulating() -> Still {
        let still = Still::default().after(true);
        assert!(still.accumulating());
        still
    }

    #[test]
    fn only_the_8_bit_path_with_msaa_resolves_until_a_setting_needs_the_final_pass() {
        for (format, antialias, needs) in [
            (format::CANVAS, Antialias::Msaa, false),
            (format::CANVAS, Antialias::Fxaa, true),
            (format::RGBA16_FLOAT, Antialias::Msaa, true),
        ] {
            assert_eq!(passes(format, antialias).needs_final(), needs);
        }
        let settings: [fn(&mut CanvasPasses, bool) -> bool; 3] = [
            |passes, on| passes.set_scaling(on, RenderScale::FULL),
            |passes, on| passes.set_sharpens(on),
            |passes, on| passes.set_grades(on),
        ];
        for set in settings {
            let mut passes = passes(format::CANVAS, Antialias::Msaa);
            assert!(set(&mut passes, true), "a new setting declares again");
            assert!(!set(&mut passes, true), "the same setting declares nothing");
            assert!(passes.needs_final());
            assert!(set(&mut passes, false));
            assert!(!passes.needs_final());
        }
    }

    #[test]
    fn a_still_view_takes_the_place_of_one_pass_in_one_step_and_in_two() {
        let mut passes = passes(format::RGBA16_FLOAT, Antialias::Msaa);
        let all = [
            CanvasStep::Accumulate,
            CanvasStep::Final,
            CanvasStep::FinalStill,
            CanvasStep::Output,
        ];
        let drawn = |passes: &CanvasPasses, two_step: bool| {
            all.into_iter()
                .filter(|&step| passes.draws(step, two_step))
                .collect::<Vec<_>>()
        };
        assert_eq!(drawn(&passes, false), [CanvasStep::Final]);
        assert_eq!(
            drawn(&passes, true),
            [CanvasStep::Final, CanvasStep::Output]
        );
        passes.still.set(accumulating(), true);
        assert_eq!(
            drawn(&passes, false),
            [CanvasStep::Accumulate, CanvasStep::FinalStill]
        );
        // The still build draws the first of the two steps, in that step's place.
        assert_eq!(
            drawn(&passes, true),
            [
                CanvasStep::Accumulate,
                CanvasStep::Final,
                CanvasStep::Output
            ]
        );
        // A frame that may not blend draws as a moving view's does.
        passes.still.set(accumulating(), false);
        assert_eq!(drawn(&passes, false), [CanvasStep::Final]);
    }

    #[test]
    fn the_light_meter_goes_before_the_pass_that_tone_maps() {
        for (two_step, first) in [(false, CanvasStep::Final), (true, CanvasStep::Output)] {
            assert!(first.tone_maps(two_step) && !first.tone_maps(!two_step));
            assert!(!CanvasStep::Accumulate.tone_maps(two_step));
        }
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use null3d_gpu::drawlist::permutation;
    use null3d_gpu::drawlist::template::{self, CUSTOM_FIRST as CUSTOM};

    use super::*;
    use crate::bloom::ChainFrame;
    use crate::frame_graph::SCENE_COLOR;
    use crate::frame_graph::test_graph::{frame_graph, set_bloom};
    use crate::graph::Surface;
    use crate::view::View;

    #[test]
    fn a_custom_tone_curve_reaches_the_first_step_while_the_scale_can_drop() {
        // The curve reaches both steps of the final pass, so a frame below the whole canvas's scale
        // draws its first step, and the second, with the curve's builds and not the pass's own.
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        frames.set_scaling(true, RenderScale::from_thousandths(500));
        set_bloom(&mut frames, Some(ChainFrame::default()));
        frames.set_tone_curve(Some(CUSTOM));
        let mut pipelines = PipelineCache::default();
        frames.request_pipelines(&mut pipelines, 0, 0);
        let templates: Vec<u32> = pipelines.keys().iter().map(|key| key.template).collect();
        // The curve's plain and bloom builds come first, and the first step draws with the bloom
        // one. Neither step keeps a build of the pass's own curves.
        assert_eq!(templates[..2], [CUSTOM, CUSTOM + 1]);
        assert!(!templates.contains(&template::FINAL_BLOOM));
        // The second step always scales plainly.
        assert!(templates.contains(&template::FINAL));
    }

    #[test]
    fn a_first_frame_at_the_whole_scale_leaves_the_second_steps_build_behind_it() {
        let upscales = |pipelines: &PipelineCache| {
            pipelines.keys().iter().any(|key| {
                key.template == template::FINAL && key.permutation & permutation::UPSCALE != 0
            })
        };
        let asked = |scale: RenderScale, sharpen: Option<f32>, pipelines_built: u32| {
            let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
            frames.sync(&[View::default()]);
            frames.set_scaling(true, scale);
            frames.set_sharpens(sharpen.is_some());
            let mut pipelines = PipelineCache::default();
            frames.request_pipelines(&mut pipelines, pipelines_built, pipelines_built);
            upscales(&pipelines)
        };
        let half = RenderScale::from_thousandths(500);
        // A first frame at the whole scale draws no second step, so it does not wait for its build.
        assert!(!asked(RenderScale::FULL, None, 0));
        // A first frame below the whole scale, or one that sharpens, draws both steps.
        assert!(asked(half, None, 0));
        assert!(asked(RenderScale::FULL, Some(0.5), 0));
        // Once the first frame has drawn, the frames ask for it, so it is built before a drop.
        assert!(asked(RenderScale::FULL, None, 3));
    }

    #[test]
    fn hdr_color_runs_the_final_pass_instead_of_the_resolve_pass() {
        for hdr in [format::RGBA16_FLOAT, format::RG11B10_UFLOAT] {
            let mut frames = frame_graph(hdr, Antialias::Msaa, false, false);
            frames.sync(&[View::default()]);
            let graph = frames.graph_mut();
            assert!(graph.compile().unwrap());
            assert!(graph.is_enabled(graph.find_pass("Final").unwrap()));
            assert!(!graph.is_enabled(graph.find_pass("Resolve").unwrap()));
            let plan = graph.plan().unwrap();
            // The scene's render pass resolves the multisampled color into a texture of one
            // sample, which the final pass reads in a render pass of its own into the canvas.
            let textures: Vec<_> = plan.textures().iter().map(|t| t.target).collect();
            assert!(textures.contains(&Target::color(hdr).samples(4)));
            assert!(textures.contains(&Target::color(hdr)));
            let scene = graph.find_resource(SCENE_COLOR).unwrap();
            assert!(matches!(
                plan.sampled_texture_of(scene),
                Some(Surface::Texture(_))
            ));
            assert_eq!(plan.steps().len(), 2);
            // This graph draws as a moving view's does, so the accumulation's blocks are not in
            // the bound.
            assert_eq!(frames.upload_bound(), FinalPass::UPLOAD_BYTES);
        }
    }
}
