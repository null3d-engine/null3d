//! The screen texture: what the camera's opaque pass reads about each pixel's surroundings. Five
//! features share it, so one module holds them: ambient occlusion, the sun's contact shadows,
//! capsule shadows, screen-space reflections and screen-space bounce light.
//!
//! Each feature's own module holds its steps: [`crate::ao`] also marches the contact shadows,
//! [`crate::capsule`], [`crate::ssr`] and [`crate::bounce`]. This module holds what ties them
//! together: their settings, the grid that they draw on, which of them draw, their passes' order,
//! and the textures that each step reads from another.
//!
//! # The passes
//!
//! Between the camera's depth prepass and its opaque pass run, in this order:
//!
//! 1. The depth copy of ambient occlusion's steps, which every other step reads.
//! 2. While the reflections draw, the levels of their depth pyramid and their trace.
//! 3. While any other feature draws, the horizon search and the denoise. The denoise's target is the
//!    screen texture, and it copies the reflections' ray lengths.
//! 4. While the scene gives capsules, their shadows over the screen texture's first channel.
//! 5. While the bounce light draws, its trace and its two denoises, the last into the screen
//!    texture's second layer.
//!
//! The reflections and the bounce light read the color copy of the frame before
//! ([`crate::transmission`]), which the frame then keeps. On the 8-bit path the bounce light does not
//! draw. While the page counts its measure, an estimate of it runs after the camera's opaque pass
//! and that frame's own copy.

use null3d_core::scene::SceneStorage;
use null3d_gpu::drawlist::DrawList;
use null3d_gpu::pass_role::PassRole;

use crate::ao::{self, Ao, AoIds, AoPass, Contact};
use crate::bounce::{
    self, BounceFrame, BounceIds, BounceMeasure, BouncePass, BounceRest, MeasureFrame,
};
use crate::camera::Mat4;
use crate::capsule::{CapsuleIds, CapsulePass, CapsuleShadow, Capsules};
use crate::frame::{RecordError, SceneSettings, UploadArena};
use crate::frame_data::FrameUniform;
use crate::frame_graph::{MadeTexture, Planned, SCENE_DEPTH, SURFACE_MASK};
use crate::graph::{Pass, PassKind, RenderScale, Size, Target};
use crate::id_table::IdRow;
use crate::pipelines::PipelineCache;
use crate::scope;
use crate::ssr::{self, LastView, SsrIds, SsrPass, TraceFrame};
use crate::transmission;

/// Each step of ambient occlusion and the target it creates: the depth copy, the horizon search and
/// the denoise, whose target the camera's opaque pass reads.
pub(crate) const AO_PASSES: [&str; ao::STEPS] = ["AoDepth", "AoHorizon", "AoDenoise"];
pub(crate) const AO_TARGETS: [&str; ao::STEPS] = ["aoDepth", "aoHorizon", "aoResult"];
const DEPTH: &str = AO_TARGETS[0];
const HORIZON: &str = AO_TARGETS[1];
/// The screen texture.
pub(crate) const TARGET: &str = AO_TARGETS[2];
/// Each step of screen-space reflections and the target it creates: a level of the depth pyramid
/// for each reduce step, then the trace, whose target the camera's opaque pass reads while ambient
/// occlusion draws none.
pub(crate) const SSR_PASSES: [&str; ssr::STEPS] = [
    "SsrLevel1",
    "SsrLevel2",
    "SsrLevel3",
    "SsrLevel4",
    "SsrLevel5",
    "SsrLevel6",
    "SsrTrace",
];
pub(crate) const SSR_TARGETS: [&str; ssr::STEPS] = [
    "ssrLevel1",
    "ssrLevel2",
    "ssrLevel3",
    "ssrLevel4",
    "ssrLevel5",
    "ssrLevel6",
    "ssrTrace",
];
const TRACE: &str = SSR_TARGETS[ssr::LEVELS];
/// Screen-space bounce light's steps: the trace and the denoise's two passes.
pub(crate) const BOUNCE_PASSES: [&str; bounce::STEPS] =
    ["BounceTrace", "BounceDenoise", "BounceDenoiseWide"];
/// The targets of the steps before the last, which only the next step reads: the traced light, then
/// the first denoise's.
const BOUNCE_TARGETS: [&str; bounce::STEPS - 1] = ["bounceRaw", "bounceSoft"];
/// The 8-bit path's estimate of the bounce light, which its last denoise writes and only the measure
/// reads.
pub(crate) const BOUNCE_ESTIMATE: &str = "bounceEstimate";

const RUNS_ASKED: &str = "the screen texture's steps run once their pipelines are asked for";

/// A pass of the screen texture's features.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ScreenStep {
    /// A step of ambient occlusion, by its place.
    Ao(u8),
    /// Draws the capsule shadows over the screen texture's first channel.
    Capsule,
    /// A step of screen-space reflections, by its place: a level of the depth pyramid, then the
    /// trace.
    Ssr(u8),
    /// A step of screen-space bounce light, by its place: the trace, then the denoise's two passes.
    Bounce(u8),
}

impl ScreenStep {
    /// The bounce light's last denoise, whose target its measure reads.
    pub(crate) const LAST_BOUNCE: Self = Self::Bounce(bounce::STEPS as u8 - 1);

    /// The label of the pass in the draw list: its role, and its place among the passes of that
    /// role.
    pub(crate) fn label(self) -> (PassRole, u32) {
        match self {
            Self::Ao(step) => (PassRole::Ao, step.into()),
            Self::Capsule => (PassRole::Capsule, 0),
            Self::Ssr(step) => (PassRole::Ssr, step.into()),
            Self::Bounce(step) => (PassRole::Bounce, step.into()),
        }
    }

    /// The GPU scope of the pass, by which the timings name it.
    pub(crate) fn scope(self) -> u32 {
        match self {
            Self::Ao(step) => scope::of(scope::AO, step.into()),
            Self::Capsule => scope::CAPSULE_SHADOWS,
            Self::Ssr(step) => scope::of(scope::SSR, step.into()),
            Self::Bounce(step) => scope::of(scope::BOUNCE, step.into()),
        }
    }
}

/// The GPU objects of the screen texture's features.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ScreenIds {
    pub(crate) ao: AoIds,
    /// The uniform buffer, vertex buffer and bind group of capsule shadows.
    pub(crate) capsule: CapsuleIds,
    pub(crate) ssr: SsrIds,
    /// The uniform buffer and bind groups of screen-space bounce light's steps.
    pub(crate) bounce: BounceIds,
}

impl ScreenIds {
    /// Takes the ids of the features' objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            ao: AoIds::take(ids),
            capsule: CapsuleIds::take(ids),
            ssr: SsrIds::take(ids),
            bounce: BounceIds::take(ids),
        }
    }
}

/// The frame that the features draw in, beside their settings.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ScreenFrame {
    pub(crate) canvas: (u32, u32),
    pub(crate) scale: RenderScale,
    /// True when the camera's view has a depth prepass, which every feature but the estimate reads.
    pub(crate) prepass: bool,
    /// True when the prepass writes the surface term, which the bounce light reads.
    pub(crate) mask: bool,
}

/// What a frame's settings are found for: a canvas of `canvas` pixels, and the scene's positions of
/// `parity`.
pub(crate) struct ScreenInput<'a> {
    pub(crate) canvas: (u32, u32),
    pub(crate) scene: &'a SceneStorage,
    pub(crate) parity: usize,
    /// True when the scene gives capsules.
    pub(crate) capsules: bool,
    /// The camera, or `None` in a frame without one.
    pub(crate) camera: Option<&'a crate::view::ViewFrame>,
    /// False while tinted shadows draw. Their map takes the place of the color copy that the
    /// reflections read, as the device has no sampled texture unit for both.
    pub(crate) reflects: bool,
}

/// The features that draw in a frame, which decide its passes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct ScreenPlan {
    /// The horizon search and the denoise, for ambient occlusion, contact shadows, capsule shadows
    /// or the bounce light.
    pub(crate) ao: bool,
    /// Capsule shadows' pass, which draws once its pipeline is built.
    pub(crate) capsules: bool,
    /// Screen-space reflections.
    pub(crate) ssr: bool,
    /// Screen-space bounce light.
    pub(crate) bounce: bool,
    /// The 8-bit path's estimate of the bounce light, for its measure.
    pub(crate) estimate: bool,
}

impl ScreenPlan {
    /// The target that the camera's opaque pass reads: the denoise's, or the reflections' trace
    /// while they draw alone.
    pub(crate) fn target(self) -> Option<&'static str> {
        if self.ao {
            Some(TARGET)
        } else {
            self.ssr.then_some(TRACE)
        }
    }

    /// True when the frame reads the color copy that the frame before made.
    pub(crate) fn reads_last_copy(self) -> bool {
        self.ssr || self.bounce
    }

    /// True when some step draws.
    fn any(self) -> bool {
        self.ao || self.ssr || self.estimate
    }

    /// Gives `add` the passes between the camera's prepass and its opaque pass. Each step writes
    /// every texel of its target that a later step or pass reads: the reads clamp inside the drawn
    /// corner. So on WebGL2, where Safari can spend about a millisecond of the frame on one clear of
    /// a large target, `no_clear` starts a target from no clear. WebGPU's clear is cheap, and a load
    /// there would read the whole target, so its passes keep the clear.
    #[optimize(size)]
    pub(crate) fn declare(self, no_clear: bool, add: &mut dyn FnMut(Pass, ScreenStep)) {
        add(depth_copy(no_clear), ScreenStep::Ao(0));
        if self.ssr {
            let mut finer = DEPTH;
            for level in 1..=ssr::LEVELS {
                let pass = Pass::new(SSR_PASSES[level - 1], PassKind::Fullscreen)
                    .size(ssr::level_size(level))
                    .reads(finer)
                    .creates(SSR_TARGETS[level - 1], Target::color(ssr::LEVEL_FORMAT));
                add(pass, ScreenStep::Ssr(level as u8 - 1));
                finer = SSR_TARGETS[level - 1];
            }
            let mut trace = Pass::new(SSR_PASSES[ssr::LEVELS], PassKind::Fullscreen)
                .size(ssr::TRACE_SIZE)
                .reads(DEPTH);
            for level in &SSR_TARGETS[..ssr::LEVELS] {
                trace = trace.reads(*level);
            }
            let target = Target::color(ssr::TRACE_FORMAT).array();
            add(
                trace.creates(TRACE, target),
                ScreenStep::Ssr(ssr::LEVELS as u8),
            );
        }
        if !self.ao {
            return;
        }
        add(horizon(no_clear), ScreenStep::Ao(1));
        // The screen texture holds the bounce light's layer while the bounce light draws. It is an
        // array either way, so the opaque pass binds one shape of texture.
        let layers = if self.bounce { 2 } else { 1 };
        let target = Target::color(ao::FORMATS[2]).layers(layers).array();
        let mut denoise = step(AO_PASSES[2], TARGET, target, no_clear);
        if self.bounce {
            // The bounce light's last denoise draws into the second layer.
            denoise = denoise.writes_layer(TARGET, 0);
        }
        denoise = denoise.reads(DEPTH).reads(HORIZON);
        if self.ssr {
            denoise = denoise.reads(TRACE);
        }
        add(denoise, ScreenStep::Ao(2));
        if self.capsules {
            // Capsule shadows darken the first channel as the denoise leaves it, taking each surface
            // from the depth copy and the horizon search's target.
            let pass = fullscreen("CapsuleShadows")
                .reads(DEPTH)
                .reads(HORIZON)
                .writes_layer(TARGET, 0);
            add(pass, ScreenStep::Capsule);
        }
        if self.bounce {
            // The trace reads the color copy as the frame before left it.
            let trace = bounce_trace()
                .reads(SURFACE_MASK)
                .reads_so_far(transmission::COLOR);
            declare_bounce(trace, |denoise| denoise.writes_layer(TARGET, 1), add);
        }
    }

    /// Gives `add` the passes of the 8-bit path's estimate of the bounce light, after the camera's
    /// color copy, which it reads as the opaque pass left it. Where no prepass ran ambient
    /// occlusion's steps, the depth copy takes the scene depth as the opaque pass left it, and the
    /// horizon search its normals. The estimate takes the trace's place, and the last denoise writes
    /// the estimate's own target, which only the measure reads.
    #[optimize(size)]
    pub(crate) fn declare_estimate(self, no_clear: bool, add: &mut dyn FnMut(Pass, ScreenStep)) {
        if !self.ao {
            if !self.ssr {
                add(depth_copy(no_clear), ScreenStep::Ao(0));
            }
            add(horizon(no_clear), ScreenStep::Ao(1));
        }
        let trace = bounce_trace().reads_so_far(transmission::COLOR);
        let target = Target::color(bounce::FORMAT).array().shown();
        declare_bounce(
            trace,
            |denoise| denoise.creates(BOUNCE_ESTIMATE, target),
            add,
        );
    }
}

/// A full-screen pass `name` on the screen texture's grid.
fn fullscreen(name: &'static str) -> Pass {
    Pass::new(name, PassKind::Fullscreen).size(ao::SIZE)
}

/// A pass `name` that creates `target`, with no clear where `no_clear`.
fn step(name: &'static str, id: &'static str, target: Target, no_clear: bool) -> Pass {
    let pass = fullscreen(name);
    if no_clear {
        pass.creates_overwriting(id, target)
    } else {
        pass.creates(id, target)
    }
}

/// The pass that copies the scene depth as the passes before leave it.
fn depth_copy(no_clear: bool) -> Pass {
    let target = Target::color(ao::FORMATS[0]);
    step(AO_PASSES[0], DEPTH, target, no_clear).reads_so_far(SCENE_DEPTH)
}

/// The horizon search, which also leaves the surfaces' normals.
fn horizon(no_clear: bool) -> Pass {
    let target = Target::color(ao::FORMATS[1]);
    step(AO_PASSES[1], HORIZON, target, no_clear).reads(DEPTH)
}

/// The bounce light's trace without the color copy that it reads and its target.
fn bounce_trace() -> Pass {
    fullscreen(BOUNCE_PASSES[0]).reads(DEPTH).reads(HORIZON)
}

/// Gives `add` the bounce light's steps from `trace`, the trace's or the estimate's pass without its
/// target. `last` gives the last denoise its target.
#[optimize(size)]
fn declare_bounce(
    trace: Pass,
    last: impl FnOnce(Pass) -> Pass,
    add: &mut dyn FnMut(Pass, ScreenStep),
) {
    let target = Target::color(bounce::FORMAT).array();
    let denoise = |step: usize| {
        fullscreen(BOUNCE_PASSES[step])
            .reads(BOUNCE_TARGETS[step - 1])
            .reads(DEPTH)
            .reads(HORIZON)
    };
    add(
        trace.creates(BOUNCE_TARGETS[0], target),
        ScreenStep::Bounce(0),
    );
    add(
        denoise(1).creates(BOUNCE_TARGETS[1], target),
        ScreenStep::Bounce(1),
    );
    add(last(denoise(2)), ScreenStep::Bounce(2));
}

/// The textures that the steps read, for the features that draw.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct ScreenSources {
    ao: ao::StepSources,
    capsule: [u32; 2],
    ssr: ssr::StepSources,
    bounce: bounce::StepSources,
    measure: [u32; 4],
}

/// True when the page itself counts the bounce light's measure with `frame`.
fn page_counts(frame: Option<MeasureFrame>) -> bool {
    frame.is_some_and(|frame| frame.run != 0 && frame.run != bounce::REST_RUN)
}

/// The screen texture's features: their settings for the next frames, and their GPU objects.
#[derive(Debug)]
pub(crate) struct Screen {
    ids: ScreenIds,
    /// Each feature's steps, once it first asks for its pipelines.
    ao_pass: Option<AoPass>,
    capsule_pass: Option<CapsulePass>,
    ssr_pass: Option<SsrPass>,
    bounce_pass: Option<BouncePass>,
    /// Ambient occlusion's settings while it draws.
    ao: Option<Ao>,
    /// The main directional light's contact shadows while they draw, which ambient occlusion's
    /// steps march.
    contact: Option<Contact>,
    /// Capsule shadows' settings while they draw: the scene gives capsules, and a strength above 0.
    capsule: Option<CapsuleShadow>,
    /// The camera's projection and its inverse, while ambient occlusion's steps run.
    projection: (Mat4, Mat4),
    /// The size of ambient occlusion's targets as a share of the render size.
    ao_scale: f32,
    /// What screen-space reflections' trace draws with, while the sketch turns them on.
    ssr: Option<TraceFrame>,
    /// The size of screen-space reflections' grid as a share of the render size.
    ssr_scale: f32,
    /// What screen-space bounce light's steps draw with, while it draws.
    bounce: Option<BounceFrame>,
    /// What the 8-bit path's estimate of the bounce light draws with while the page counts its
    /// measure.
    estimate: Option<BounceFrame>,
    /// The features whose pipelines are built, with those of the steps that they read.
    built: ScreenPlan,
    /// The bounce light's measure, what it counts with while the page asks for it, and whether its
    /// pipeline is built.
    measure: BounceMeasure,
    measure_frame: Option<MeasureFrame>,
    measure_built: bool,
    /// The bounce light's rest on the HDR path while it shows nowhere.
    rest: BounceRest,
    /// The camera's view in the frame whose color copy the next frame's reflections read, with the
    /// copy's texture as that frame made it, or `None` before a frame copied for them.
    last_view: Option<(LastView, MadeTexture)>,
}

impl Screen {
    /// The features, with GPU objects from `ids`.
    pub(crate) fn new(ids: ScreenIds) -> Self {
        Self {
            ids,
            ao_pass: None,
            capsule_pass: None,
            ssr_pass: None,
            bounce_pass: None,
            ao: None,
            contact: None,
            capsule: None,
            projection: ([0.0; 16], [0.0; 16]),
            ao_scale: ao::MAX_SCALE,
            ssr: None,
            ssr_scale: ao::MAX_SCALE,
            bounce: None,
            estimate: None,
            built: ScreenPlan::default(),
            measure: BounceMeasure::new(ids.bounce.measure),
            measure_frame: None,
            measure_built: false,
            rest: BounceRest::default(),
            last_view: None,
        }
    }

    /// Sets what each feature draws with in the next frame, from the scene's `settings`. `still` is
    /// true while the view accumulates.
    #[optimize(size)]
    pub(crate) fn set(&mut self, settings: &SceneSettings, input: &ScreenInput<'_>, still: bool) {
        let canvas = input.canvas;
        self.set_ao(
            settings.ao(),
            settings.contact(input.camera, canvas),
            settings.camera_projection(canvas),
            settings.screen_scale(),
        );
        self.set_capsules(
            settings.capsule_strength(),
            input.capsules,
            input.camera.map(|camera| camera.uniform.view),
        );
        let ssr = input.reflects.then(|| settings.ssr_frame(canvas)).flatten();
        self.set_ssr(ssr, settings.ssr_scale());
        self.set_bounce(settings.bounce_frame(canvas, input.scene, input.parity));
        self.set_measure(settings.bounce_measure_frame(), still);
    }

    /// Sets ambient occlusion's settings and the main directional light's contact shadows, each
    /// `None` while it draws nothing, with the camera's projection and its inverse in `lens`, and the
    /// size of ambient occlusion's targets as a share of the render size.
    pub(crate) fn set_ao(
        &mut self,
        ao: Option<Ao>,
        contact: Option<Contact>,
        lens: Option<(Mat4, Mat4)>,
        scale: f32,
    ) {
        (self.ao, self.contact) = match lens {
            Some(projection) => {
                self.projection = projection;
                (ao, contact)
            }
            None => (None, None),
        };
        self.ao_scale = scale;
    }

    /// Sets capsule shadows' strength and the camera's view matrix, with `has` false for a frame
    /// that gives no capsule.
    pub(crate) fn set_capsules(&mut self, strength: f32, has: bool, view: Option<Mat4>) {
        self.capsule = view
            .filter(|_| has && strength > 0.0)
            .map(|view| CapsuleShadow {
                strength: strength.clamp(0.0, 1.0),
                view,
            });
    }

    /// Turns screen-space reflections on with what their trace draws with, and the size of their
    /// grid as a share of the render size, or off with `None`.
    pub(crate) fn set_ssr(&mut self, frame: Option<TraceFrame>, scale: f32) {
        self.ssr = frame;
        self.ssr_scale = scale.clamp(0.0, ao::MAX_SCALE);
        if frame.is_none() {
            self.last_view = None;
        }
    }

    /// Turns screen-space bounce light on with what its steps draw with, or off with `None`. A frame
    /// of the 8-bit path's estimate turns the estimate on in its place, which draws nothing that the
    /// picture shows.
    pub(crate) fn set_bounce(&mut self, frame: Option<BounceFrame>) {
        self.bounce = frame.filter(|frame| frame.estimate.is_none());
        self.estimate = frame.filter(|frame| frame.estimate.is_some());
    }

    /// Readies the bounce light's measure with `frame` while the page asks for it, which counts
    /// while its run is not 0, or forgets it with `None`. A count reads only frames that draw the
    /// bounce light. The run [`bounce::REST_RUN`] steps the light's rest by one frame, so call it
    /// once a frame, after [`Screen::set_bounce`]. `still` is true while the view accumulates.
    pub(crate) fn set_measure(&mut self, frame: Option<MeasureFrame>, still: bool) {
        self.measure_frame = frame;
        let rest = frame.is_some_and(|frame| frame.run == bounce::REST_RUN);
        self.rest.advance(rest && self.bounce.is_some(), still);
    }

    /// The features that the settings ask for. The capsules and the bounce light read the depth copy
    /// and the normals that ambient occlusion's steps leave, so those steps run for them too.
    pub(crate) fn wanted(&self) -> ScreenPlan {
        let (capsules, bounce) = (self.capsule.is_some(), self.bounce.is_some());
        ScreenPlan {
            ao: self.ao.is_some() || self.contact.is_some() || capsules || bounce,
            capsules,
            ssr: self.ssr.is_some(),
            bounce,
            estimate: self.estimate.is_some(),
        }
    }

    /// The features that draw in `frame`: the settings ask for them, their pipelines are built, and
    /// the prepass draws what they read.
    #[inline(never)]
    pub(crate) fn plan(&self, frame: ScreenFrame) -> ScreenPlan {
        let (wanted, built) = (self.wanted(), self.built);
        let ao = wanted.ao && built.ao && frame.prepass;
        ScreenPlan {
            ao,
            capsules: wanted.capsules && ao,
            ssr: wanted.ssr && built.ssr && frame.prepass,
            bounce: wanted.bounce && built.bounce && frame.mask,
            estimate: wanted.estimate && built.estimate,
        }
    }

    /// True while capsule shadows' pass draws.
    #[inline(never)]
    pub(crate) fn capsule_draws(&self, frame: ScreenFrame) -> bool {
        self.built.capsules && self.plan(frame).capsules
    }

    /// False for a declared pass that `frame` leaves out: the capsules' before its pipeline is built,
    /// and the bounce light's steps while the light rests.
    pub(crate) fn draws(&self, step: ScreenStep, frame: ScreenFrame) -> bool {
        match step {
            ScreenStep::Capsule => self.capsule_draws(frame),
            ScreenStep::Bounce(_) => self.rest.runs(),
            ScreenStep::Ao(_) | ScreenStep::Ssr(_) => true,
        }
    }

    /// True unless the bounce light rests, which then needs no color copy.
    pub(crate) fn bounce_runs(&self) -> bool {
        self.rest.runs()
    }

    /// True while the page asks for the bounce light's measure in a frame that asks for the light:
    /// the frame may still move between HDR color and the 8-bit path, so a still view does not
    /// count it as finished.
    pub(crate) fn measuring(&self) -> bool {
        page_counts(self.measure_frame) && (self.bounce.is_some() || self.estimate.is_some())
    }

    /// True while a count of the bounce light's measure is on its way back.
    pub(crate) fn measure_pending(&self) -> bool {
        self.measure.pending()
    }

    /// Takes the count of the bounce light's measure that came back, once the page saw its control
    /// slot rise: the texels that the light changes and the texels read, or nothing when no count
    /// was on its way or it belongs to an earlier run.
    pub(crate) fn take_measure(&mut self) -> Option<(u32, u32)> {
        let run = self.measure_frame.map_or(0, |frame| frame.run);
        let count = self.measure.take(run)?;
        self.rest.take(count.0, count.1);
        Some(count)
    }

    /// Lands a count of `counted` in the measure's buffer, as the page does.
    #[cfg(test)]
    pub(crate) fn land_measure(&mut self, counted: u8) {
        self.measure.land(counted);
    }

    /// Asks `pipelines` for the pipelines of the features that the settings ask for, where the scene
    /// depth that a pass reads has `samples` samples. `copy_built` is true when the color copy's
    /// pipeline is built. A feature draws by `pipelines_built`, the newest frame whose pipelines are
    /// all built.
    #[optimize(size)]
    pub(crate) fn request_pipelines(
        &mut self,
        samples: u32,
        copy_built: bool,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) {
        let (wanted, ids) = (self.wanted(), self.ids);
        let mut built = ScreenPlan::default();
        let steps_built = (wanted.ao || wanted.ssr || wanted.estimate) && {
            let pass = self
                .ao_pass
                .get_or_insert_with(|| AoPass::new(ids.ao, samples));
            pass.request_pipelines(pipelines);
            pipelines.all_built(pass.pipeline_ids(), pipelines_built)
        };
        built.ao = steps_built && wanted.ao;
        if wanted.ssr {
            let pass = self.ssr_pass.get_or_insert_with(|| SsrPass::new(ids.ssr));
            pass.request_pipelines(pipelines);
            built.ssr = pipelines.all_built(pass.pipeline_ids(), pipelines_built)
                && steps_built
                && copy_built;
        }
        if wanted.capsules {
            let pass = self
                .capsule_pass
                .get_or_insert_with(|| CapsulePass::new(ids.capsule));
            let id = pass.request_pipeline(pipelines);
            built.capsules = pipelines.built(id, pipelines_built);
        }
        let mut light = |wanted: bool, estimate: bool| {
            wanted && {
                let pass = self
                    .bounce_pass
                    .get_or_insert_with(|| BouncePass::new(ids.bounce));
                pass.request_pipelines(pipelines, estimate);
                pipelines.all_built(pass.pipeline_ids(estimate), pipelines_built)
                    && steps_built
                    && copy_built
            }
        };
        built.bounce = light(wanted.bounce, false);
        built.estimate = light(wanted.estimate, true);
        self.built = built;
        // The measure's pipeline is asked for only while the page readies the measure, behind the
        // first frame like the other late pipelines, so a count that starts later finds it built.
        // Held frames, which are all recorded before the thread that draws reports one drawn, ask
        // for it with the frames that count. A frame counts nothing until it is built.
        self.measure_built = self.measure_frame.is_some()
            && (wanted.bounce || wanted.estimate)
            && (pipelines_built != 0 || page_counts(self.measure_frame))
            && {
                let id = self.measure.request_pipeline(pipelines);
                pipelines.built(id, pipelines_built)
            };
    }

    /// The screen texture's grid as a share of the render size: the largest scale of the features
    /// that draw on it.
    #[inline(never)]
    pub(crate) fn grid_scale(&self, frame: ScreenFrame) -> f32 {
        let plan = self.plan(frame);
        let scale = |draws: bool, scale: f32| if draws { scale } else { 0.0 };
        scale(plan.ao || plan.estimate, self.ao_scale).max(scale(plan.ssr, self.ssr_scale))
    }

    /// The screen texture's drawn corner.
    #[inline(never)]
    fn grid(&self, frame: ScreenFrame) -> (u32, u32) {
        ao::corner(frame.canvas, frame.scale, self.grid_scale(frame))
    }

    /// The drawn corner of screen-space reflections' trace: the screen texture's grid at their own
    /// scale, which stays below the grid's when ambient occlusion, contact shadows or bounce light
    /// draw it larger. The pyramid and the march keep to the grid, and each traced texel stands
    /// for a block of it, so a smaller scale casts fewer rays.
    #[inline(never)]
    pub(crate) fn trace_corner(&self, frame: ScreenFrame) -> (u32, u32) {
        let scale = self.ssr_scale.min(self.grid_scale(frame));
        ao::corner(frame.canvas, frame.scale, scale)
    }

    /// Writes the screen texture's grid and screen-space reflections' values into the camera's
    /// frame values: the reflections read `copy`, the color copy that the frame before made, through
    /// its view. `eye` is this frame's camera position in the world. It then keeps this frame's view,
    /// whose copy the next frame reads, so call it once a frame.
    #[optimize(size)]
    pub(crate) fn write_values(
        &mut self,
        uniform: &mut FrameUniform,
        eye: [f64; 3],
        frame: ScreenFrame,
        copy: Option<MadeTexture>,
    ) {
        let plan = self.plan(frame);
        if plan.ao || plan.ssr || plan.bounce {
            // Capsule shadows alone read the occlusion that the steps leave at full strength;
            // ambient occlusion's intensity, where it draws, scales the channel as a whole.
            let strength = if !plan.ao {
                0.0
            } else if self.ao.is_none() && plan.capsules {
                1.0
            } else {
                uniform.occlusion[0]
            };
            let [height, across, down] =
                ao::grid_values(frame.canvas, frame.scale, self.grid_scale(frame));
            uniform.occlusion = [strength, height, across, down];
        }
        let copy = copy.filter(|_| plan.ssr);
        let last = match (&self.last_view, copy) {
            (Some((view, made)), Some(now)) if *made == now => Some(view),
            _ => None,
        };
        ssr::write_frame_values(uniform, self.ssr.map(|frame| frame.ssr), last, eye);
        // The light's layer exists only while its steps draw, so its strength is 0 until then.
        // It draws at its rest's share of its strength.
        bounce::write_frame_values(
            uniform,
            self.bounce
                .filter(|_| plan.bounce)
                .map_or(0.0, |frame| frame.bounce.intensity * self.rest.strength()),
        );
        self.last_view = copy.map(|made| {
            let view = LastView {
                view_proj: uniform.view_proj,
                eye,
                drawn: Size::Full.viewport(frame.canvas, frame.scale),
            };
            (view, made)
        });
    }

    /// The most bytes that the features upload in `frame`, beside the capsules themselves.
    pub(crate) fn upload_bound(&self, frame: ScreenFrame) -> usize {
        let plan = self.plan(frame);
        let bytes = |draws: bool, bytes: usize| if draws { bytes } else { 0 };
        let light = plan.bounce || plan.estimate;
        bytes(plan.any(), AoPass::UPLOAD_BYTES)
            + bytes(self.capsule_draws(frame), CapsulePass::UPLOAD_BYTES)
            + bytes(plan.ssr, SsrPass::UPLOAD_BYTES)
            + bytes(light, BouncePass::UPLOAD_BYTES)
            + bytes(
                light && self.measure_frame.is_some(),
                BounceMeasure::UPLOAD_BYTES,
            )
    }

    /// Finds the textures that the steps of `plan` read. While only the reflections draw, the depth
    /// copy alone runs of ambient occlusion's steps. The other steps' groups then bind the depth
    /// copy where the steps read it, and the blank array where a step reads the reflections.
    #[optimize(size)]
    pub(crate) fn sources(&self, plan: ScreenPlan, textures: &Planned<'_>) -> ScreenSources {
        let mut sources = ScreenSources::default();
        if !plan.any() {
            return sources;
        }
        let id = |name: &str| textures.id(name);
        let (depth, blank) = (id(DEPTH), self.ids.ao.blank);
        let searched = plan.ao || plan.estimate;
        let normals = if searched { id(HORIZON) } else { depth };
        let trace = if searched && plan.ssr {
            id(TRACE)
        } else {
            blank
        };
        sources.ao = [
            [id(SCENE_DEPTH); 3],
            [depth, depth, blank],
            [depth, normals, trace],
        ];
        sources.capsule = [depth, normals];
        if plan.ssr {
            sources.ssr[0] = depth;
            for (source, level) in sources.ssr[1..].iter_mut().zip(SSR_TARGETS) {
                *source = id(level);
            }
        }
        if plan.bounce || plan.estimate {
            // The estimate reads no surface term, as no prepass writes one, and the measure reads
            // its own target: the depth copy stands in for the term.
            let (screen, mask) = if plan.estimate {
                (id(BOUNCE_ESTIMATE), depth)
            } else {
                (id(TARGET), id(SURFACE_MASK))
            };
            let [raw, soft] = BOUNCE_TARGETS.map(id);
            sources.bounce =
                [id(transmission::COLOR), raw, soft].map(|source| [depth, normals, source, mask]);
            sources.measure = [depth, normals, screen, mask];
        }
        sources
    }

    /// Records the objects and settings of the features that draw in `frame`, and binds each step to
    /// its `sources`. `capsules` are the scene's, which the pass draws relative to the camera at
    /// `eye`. `textures_made` is true when the frame made the plan's textures again.
    #[allow(clippy::too_many_arguments)]
    #[optimize(size)]
    pub(crate) fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        frame: ScreenFrame,
        sources: &ScreenSources,
        capsules: Capsules<'_>,
        eye: Option<[f64; 3]>,
        buffer_bytes: u32,
        textures_made: bool,
    ) -> Result<(), RecordError> {
        let plan = self.plan(frame);
        let (canvas, scale) = (frame.canvas, frame.scale);
        let (share, grid) = (self.grid_scale(frame), self.grid(frame));
        let traced = self.trace_corner(frame);
        let light = self
            .bounce
            .filter(|_| plan.bounce)
            .or(self.estimate.filter(|_| plan.estimate));
        let projection = if plan.ao {
            Some(self.projection)
        } else if plan.ssr {
            self.ssr.map(|frame| frame.projection)
        } else {
            light.map(|frame| frame.projection)
        };
        if let Some(projection) = projection {
            let pass = self.ao_pass.as_mut().expect(RUNS_ASKED);
            pass.prepare(
                list,
                arena,
                self.ao.filter(|_| plan.ao),
                self.contact.filter(|_| plan.ao),
                projection,
                canvas,
                scale,
                share,
                &sources.ao,
                plan.ssr.then_some(traced),
                textures_made,
            )?;
        }
        if let Some(shadow) = self.capsule.filter(|_| self.capsule_draws(frame))
            && let Some(eye) = eye.filter(|_| !capsules.is_empty())
        {
            self.capsule_pass.as_mut().expect(RUNS_ASKED).prepare(
                list,
                arena,
                shadow,
                capsules,
                self.projection,
                canvas,
                scale,
                share,
                sources.capsule,
                eye,
                buffer_bytes,
                textures_made,
            )?;
        }
        if let Some(reflections) = self.ssr.filter(|_| plan.ssr) {
            self.ssr_pass.as_mut().expect(RUNS_ASKED).prepare(
                list,
                arena,
                &reflections,
                canvas,
                scale,
                grid,
                traced,
                &sources.ssr,
                textures_made,
            )?;
        }
        self.measure.note_frame(if plan.bounce {
            self.rest.runs().then_some(false)
        } else {
            plan.estimate.then_some(true)
        });
        let Some(light) = light else {
            return Ok(());
        };
        self.bounce_pass.as_mut().expect(RUNS_ASKED).prepare(
            list,
            arena,
            &light,
            canvas,
            scale,
            grid,
            &sources.bounce,
            textures_made,
        )?;
        self.measure.prepare(
            list,
            arena,
            &light,
            self.measure_frame
                .filter(|_| !self.rest.on() || self.rest.looks()),
            self.measure_built,
            canvas,
            scale,
            grid,
            sources.measure,
            textures_made,
        )
    }

    /// Records `step` inside the render pass that the frame graph began into its target.
    #[optimize(size)]
    pub(crate) fn record(
        &self,
        list: &mut DrawList,
        step: ScreenStep,
        frame: ScreenFrame,
    ) -> Result<(), RecordError> {
        let grid = self.grid(frame);
        match step {
            ScreenStep::Ao(step) => {
                let pass = self.ao_pass.as_ref().expect(RUNS_ASKED);
                pass.record(list, step.into(), grid)
            }
            ScreenStep::Capsule => {
                let pass = self.capsule_pass.as_ref().expect(RUNS_ASKED);
                pass.record(list, grid)
            }
            ScreenStep::Ssr(step) => {
                let step = usize::from(step);
                let corner = if step < ssr::LEVELS {
                    ssr::level_corner(grid, step + 1)
                } else {
                    self.trace_corner(frame)
                };
                let pass = self.ssr_pass.as_ref().expect(RUNS_ASKED);
                pass.record(list, step, corner)
            }
            ScreenStep::Bounce(step) => {
                let pass = self.bounce_pass.as_ref().expect(RUNS_ASKED);
                pass.record(list, step.into(), grid, self.plan(frame).estimate)
            }
        }
    }

    /// Records the count of the bounce light's measure outside any render pass, while the page asks
    /// for it.
    pub(crate) fn record_measure(&self, list: &mut DrawList) -> Result<(), RecordError> {
        match self.measure_frame {
            Some(measure) => self.measure.record(list, measure.slot),
            None => Ok(()),
        }
    }

    /// Drops what follows the scene depth's samples, as the scene's targets changed. The features
    /// draw again once the frame asked for their pipelines.
    pub(crate) fn restart(&mut self) {
        self.ao_pass = None;
        self.built = ScreenPlan::default();
    }

    /// Forgets the GPU objects, so the next frame makes them again, after the thread that draws
    /// replaced the GPU. The pipelines keep their ids, which the cache creates again.
    pub(crate) fn reset_gpu(&mut self) {
        if let Some(pass) = self.ao_pass.as_mut() {
            pass.reset_gpu();
        }
        if let Some(pass) = self.capsule_pass.as_mut() {
            pass.reset_gpu();
        }
        if let Some(pass) = self.ssr_pass.as_mut() {
            pass.reset_gpu();
        }
        if let Some(pass) = self.bounce_pass.as_mut() {
            pass.reset_gpu();
        }
        self.measure.reset_gpu();
        self.last_view = None;
    }

    /// Forgets the textures that the bind groups name, as the frame made the plan's textures again.
    /// A pass that sits out that frame then binds the new ones at its next draw.
    pub(crate) fn forget_sources(&mut self) {
        if let Some(pass) = self.ao_pass.as_mut() {
            pass.forget_sources();
        }
        if let Some(pass) = self.capsule_pass.as_mut() {
            pass.forget_sources();
        }
        if let Some(pass) = self.ssr_pass.as_mut() {
            pass.forget_sources();
        }
        if let Some(pass) = self.bounce_pass.as_mut() {
            pass.forget_sources();
        }
        self.measure.forget_sources();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LENS: (Mat4, Mat4) = ([1.0; 16], [1.0; 16]);

    /// A frame of a whole canvas whose camera has a depth prepass while `prepass`.
    fn frame(prepass: bool) -> ScreenFrame {
        ScreenFrame {
            canvas: (640, 360),
            scale: RenderScale::FULL,
            prepass,
            mask: prepass,
        }
    }

    fn screen() -> Screen {
        Screen::new(ScreenIds::take(&mut IdRow::from(1)))
    }

    /// The steps that `plan` declares before the opaque pass, in order.
    fn steps(plan: ScreenPlan) -> Vec<ScreenStep> {
        let mut steps = Vec::new();
        plan.declare(false, &mut |_, step| steps.push(step));
        steps
    }

    #[test]
    fn capsules_and_bounce_light_run_the_steps_that_they_read() {
        let mut screen = screen();
        assert_eq!(screen.wanted(), ScreenPlan::default());
        screen.set_capsules(0.6, true, Some([0.0; 16]));
        assert!(screen.wanted().ao && screen.wanted().capsules);
        screen.set_capsules(0.0, true, Some([0.0; 16]));
        assert_eq!(screen.wanted(), ScreenPlan::default());
        screen.set_ao(Some(Ao::default()), None, None, 0.5);
        assert!(!screen.wanted().ao, "nothing draws without a camera");
    }

    #[test]
    fn a_feature_draws_once_it_is_built_over_a_prepass() {
        let mut screen = screen();
        screen.set_ao(Some(Ao::default()), None, Some(LENS), 0.5);
        assert_eq!(screen.plan(frame(true)), ScreenPlan::default());
        assert_eq!(screen.plan(frame(true)).target(), None);
        screen.built.ao = true;
        assert_eq!(screen.plan(frame(true)).target(), Some(TARGET));
        assert_eq!(screen.plan(frame(false)).target(), None);
        assert_eq!(screen.grid_scale(frame(true)), 0.5);
        assert_eq!(screen.grid_scale(frame(false)), 0.0);
        screen.restart();
        assert_eq!(screen.plan(frame(true)), ScreenPlan::default());
    }

    #[test]
    fn the_steps_run_in_the_order_that_they_read_each_other() {
        use ScreenStep::{Ao, Bounce, Capsule, Ssr};
        let trace: Vec<_> = (0..ssr::STEPS as u8).map(Ssr).collect();
        let alone = ScreenPlan {
            ssr: true,
            ..Default::default()
        };
        assert_eq!(alone.target(), Some(TRACE));
        assert_eq!(steps(alone), [&[Ao(0)], trace.as_slice()].concat());
        let all = ScreenPlan {
            ao: true,
            capsules: true,
            ssr: true,
            bounce: true,
            estimate: false,
        };
        assert_eq!(all.target(), Some(TARGET));
        let after = [Ao(1), Ao(2), Capsule, Bounce(0), Bounce(1), Bounce(2)];
        assert_eq!(steps(all), [&[Ao(0)], trace.as_slice(), &after].concat());
    }

    #[test]
    fn the_estimate_runs_only_the_steps_that_no_prepass_ran() {
        let estimate = |ao: bool, ssr: bool| {
            let plan = ScreenPlan {
                ao,
                ssr,
                estimate: true,
                ..Default::default()
            };
            let mut count = 0;
            plan.declare_estimate(false, &mut |_, _| count += 1);
            count
        };
        assert_eq!(estimate(false, false), 2 + bounce::STEPS);
        assert_eq!(estimate(false, true), 1 + bounce::STEPS);
        assert_eq!(estimate(true, false), bounce::STEPS);
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use null3d_gpu::drawlist::{
        Op, format, layout as bind_layout, pass_flags, template, texture_usage,
    };

    use super::*;
    use crate::frame_graph::FrameGraph;
    use crate::frame_graph::test_graph::{
        IDS, drawn_frame, frame_graph, operands, shown, steps, trace_frame,
    };
    use crate::grading::Grading;
    use crate::graph::{LoadOp, StepKind, StoreOp, Surface};
    use crate::output::{Antialias, Output};
    use crate::view::View;

    #[test]
    fn ambient_occlusion_runs_between_the_camera_prepass_and_its_opaque_pass_on_every_path() {
        let lens = ([1.0; 16], [1.0; 16]);
        for (format, antialias, gpu_culling) in [
            (format::RGBA16_FLOAT, Antialias::Msaa, true),
            (format::CANVAS, Antialias::Msaa, true),
            (format::CANVAS, Antialias::Msaa, false),
            (format::RGBA16_FLOAT, Antialias::Fxaa, false),
        ] {
            let mut frames = frame_graph(format, antialias, gpu_culling, true);
            frames.sync(&[View::default(), shown()]);
            let mut list = DrawList::with_capacity(4096);
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            let without = frames.graph().plan().unwrap().textures().len();
            assert!(!frames.depth_prepass());

            frames.change_screen(|graph| {
                graph
                    .screen_mut()
                    .set_ao(Some(Ao::default()), None, Some(lens), 0.5)
            });
            assert!(
                frames.depth_prepass(),
                "ambient occlusion needs the prepass's depth"
            );
            frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
            frames.sync(&[View::default(), shown()]);
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            let names = steps(&frames);
            let at = |name: &str| names.iter().position(|step| step.iter().any(|p| p == name));
            let (prepass, opaque) = (at("DepthPrepass").unwrap(), at("Opaque").unwrap());
            assert_eq!(names[prepass], ["DepthPrepass"], "the prepass draws alone");
            assert_eq!(
                [at("AoDepth"), at("AoHorizon"), at("AoDenoise")],
                [Some(prepass + 1), Some(prepass + 2), Some(prepass + 3)]
            );
            assert_eq!(opaque, prepass + 4);
            // The other view keeps one render pass for its prepass and its opaque pass.
            assert!(
                names
                    .iter()
                    .any(|step| step[..] == ["DepthPrepass1", "Opaque1"])
            );
            // The prepass stores the depth that the depth step reads and the opaque pass loads. On
            // WebGL2 it attaches no color, so it never holds one that it does not write (D-269).
            // WebGPU keeps its clear, which is cheap there.
            let plan = frames.graph().plan().unwrap();
            let attachments = plan.attachments(&plan.steps()[prepass]);
            assert_eq!(
                attachments.iter().filter(|a| !a.depth).count(),
                usize::from(gpu_culling),
                "the prepass attaches a color only on WebGPU"
            );
            for attachment in attachments {
                let store = if attachment.depth {
                    StoreOp::Store
                } else {
                    StoreOp::Discard
                };
                assert_eq!(attachment.store, store);
                assert_eq!(
                    attachment.load,
                    LoadOp::Clear,
                    "the prepass's attachments start"
                );
            }
            let attachments = plan.attachments(&plan.steps()[opaque]);
            let depth = attachments.iter().find(|a| a.depth).unwrap();
            assert_eq!(depth.load, LoadOp::Load);
            // Three targets of half the size, and the camera's depth readable, which no longer
            // shares a texture with the side view's depth, whose usage differs. The prepass adds
            // no texture of its own: on WebGL2 it attaches no color, and on WebGPU its stand-in
            // color shares the scene color where it can.
            assert_eq!(plan.textures().len(), without + 4);
            let texture = |name: &str| plan.texture_of(frames.graph().find_resource(name).unwrap());
            let depth = texture(SCENE_DEPTH).unwrap();
            let Surface::Texture(index) = depth else {
                panic!("the depth is a texture")
            };
            assert_ne!(
                plan.textures()[usize::from(index)].usage & texture_usage::TEXTURE_BINDING,
                0
            );
            for (step, name) in AO_TARGETS.iter().enumerate() {
                let Surface::Texture(index) = texture(name).unwrap() else {
                    panic!("the steps draw into textures")
                };
                let made = plan.textures()[usize::from(index)];
                assert_eq!(made.size, ao::SIZE);
                // The last target is an array, whose second layer carries screen-space bounce
                // light while it draws, so the opaque pass binds one shape of texture.
                let expected = if step == AO_TARGETS.len() - 1 {
                    Target::color(ao::FORMATS[step]).array()
                } else {
                    Target::color(ao::FORMATS[step])
                };
                assert_eq!(made.target, expected);
            }
            // On WebGL2, every read clamps inside the corner that the step draws, so a step's
            // target starts from what the texture holds rather than a clear, which Safari can make
            // expensive on an iPhone. WebGPU keeps its clear, cheaper than a load there.
            let expected_load = if gpu_culling {
                LoadOp::Clear
            } else {
                LoadOp::Load
            };
            for name in AO_PASSES {
                let pass = frames.graph().find_pass(name).unwrap();
                let step = plan.step_of(pass).unwrap();
                for attachment in plan.attachments(&plan.steps()[step]) {
                    assert_eq!(attachment.load, expected_load, "{name}'s target's load");
                }
            }
            assert!(frames.ao_texture().is_some());

            // A lower scale draws a smaller corner of the same targets.
            let mut arena = UploadArena::default();
            arena.begin_frame().unwrap();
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
            list.clear();
            frames.change_screen(|graph| {
                graph
                    .screen_mut()
                    .set_ao(Some(Ao::default()), None, Some(lens), 0.25)
            });
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            assert!(list.is_empty(), "a new scale makes no texture");
            list.clear();
            frames
                .record(
                    &mut list,
                    |_| [0.0; 4],
                    |_| false,
                    |_, _| Ok(()),
                    |_| Ok(()),
                    |_| Ok(()),
                    |_| Ok(()),
                )
                .unwrap();
            let viewports = operands(&list, Op::SetViewport);
            assert!(viewports.iter().any(|v| v[2..4] == [80, 45]));
            // On WebGL2, the steps' render passes ask for no clear, so the backend makes no clear
            // call for any of them.
            if !gpu_culling {
                let plan = frames.graph().plan().unwrap();
                let began = operands(&list, Op::BeginRenderPass);
                let mut render = 0;
                let mut ao_passes = 0;
                for step in plan.steps() {
                    if !matches!(step.kind, StepKind::Render { .. }) {
                        continue;
                    }
                    let some_ao = plan.passes(step).iter().any(|&pass| {
                        AO_PASSES
                            .iter()
                            .any(|name| frames.graph().pass_name(pass) == *name)
                    });
                    if some_ao {
                        assert_eq!(
                            began[render][8] & pass_flags::CLEAR_COLOR,
                            0,
                            "an ambient occlusion step clears its target"
                        );
                        ao_passes += 1;
                    }
                    render += 1;
                }
                assert_eq!(ao_passes, ao::STEPS);
            }

            // Off again, the steps and their targets are gone, and the prepass with them.
            frames.change_screen(|graph| graph.screen_mut().set_ao(None, None, None, 0.5));
            assert!(!frames.depth_prepass());
            frames.sync(&[View::default(), shown()]);
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            assert_eq!(frames.graph().plan().unwrap().textures().len(), without);
            assert!(frames.graph().find_pass("AoDepth").is_none());
            assert_eq!(frames.ao_texture(), None);
        }
    }

    #[test]
    fn screen_space_reflections_trace_before_the_camera_opaque_pass_and_read_the_last_copy() {
        for (format, antialias, gpu_culling) in [
            (format::RGBA16_FLOAT, Antialias::Msaa, true),
            (format::CANVAS, Antialias::Msaa, true),
            (format::CANVAS, Antialias::Msaa, false),
            (format::RGBA16_FLOAT, Antialias::Fxaa, false),
        ] {
            let canvas = (320, 180);
            let mut frames = frame_graph(format, antialias, gpu_culling, true);
            frames.sync(&[View::default(), shown()]);
            let mut list = DrawList::with_capacity(8192);
            let mut pipelines = PipelineCache::default();
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            let without = steps(&frames);
            let textures = frames.graph().plan().unwrap().textures().len();

            // The reflections wait for their pipelines, the depth step's and the copy's.
            frames.change_screen(|graph| graph.screen_mut().set_ssr(Some(trace_frame()), 0.5));
            assert!(
                frames.depth_prepass(),
                "the trace reads the prepass's depth"
            );
            frames.request_pipelines(&mut pipelines, 1, 1);
            assert!(!frames.screen_plan().ssr);
            pipelines.create_new(&mut list, 2).unwrap();
            frames.request_pipelines(&mut pipelines, 2, 2);
            assert!(frames.screen_plan().ssr);
            frames.sync(&[View::default(), shown()]);
            list.clear();
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            let names = steps(&frames);
            let at = |name: &str| names.iter().position(|step| step.iter().any(|p| p == name));
            let prepass = at("DepthPrepass").unwrap();
            assert_eq!(at("AoDepth"), Some(prepass + 1));
            for (level, name) in SSR_PASSES[..ssr::LEVELS].iter().enumerate() {
                assert_eq!(at(name), Some(prepass + 2 + level));
            }
            let trace = at("SsrTrace").unwrap();
            assert_eq!(trace, prepass + 2 + ssr::LEVELS);
            assert_eq!(at("Opaque"), Some(trace + 1));
            assert_eq!(
                at(transmission::PASS),
                Some(trace + 2),
                "the copy follows the opaque pass"
            );
            assert!(frames.transmission_copied());
            // The opaque pass reads the trace's target as the screen texture.
            assert_eq!(
                frames.ao_texture(),
                frames.sampled_id(SSR_TARGETS[ssr::LEVELS])
            );
            let plan = frames.graph().plan().unwrap();
            let texture = |name: &str| {
                let Surface::Texture(index) = plan
                    .texture_of(frames.graph().find_resource(name).unwrap())
                    .unwrap()
                else {
                    panic!("the steps draw into textures")
                };
                plan.textures()[usize::from(index)]
            };
            for level in 1..=ssr::LEVELS {
                let made = texture(SSR_TARGETS[level - 1]);
                assert_eq!(made.size, ssr::level_size(level));
                assert_eq!(made.target, Target::color(ssr::LEVEL_FORMAT));
            }
            assert_eq!(texture(SSR_TARGETS[ssr::LEVELS]).size, ssr::TRACE_SIZE);
            assert!(plan.textures().len() > textures);

            // The first frame has no copy to read, so it reflects nothing; the next one reads the
            // copy that the first made, through the first frame's view.
            let mut uniform = FrameUniform::default();
            uniform.view_proj[0] = 2.0;
            frames.write_screen_values(&mut uniform, [0.0; 3]);
            assert_eq!(uniform.reflection[0], 0.0);
            assert_eq!(uniform.occlusion[0], 0.0, "no ambient occlusion draws");
            assert_eq!(
                uniform.occlusion[2], 0.5,
                "the grid has half the render size"
            );
            let mut next = FrameUniform::default();
            frames.write_screen_values(&mut next, [1.0, 0.0, 0.0]);
            assert_eq!(next.reflection[0], 1.0);
            assert_eq!(next.reflection_reprojection[0], 2.0);
            assert_eq!(next.reflection_corner[..2], [320.0, 180.0]);

            // The steps record into the corners of their targets.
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
            let groups = operands(&list, Op::CreateBindGroup);
            assert!(
                groups
                    .iter()
                    .any(|group| group[1] == bind_layout::SSR_TRACE)
            );
            assert_eq!(
                groups
                    .iter()
                    .filter(|group| group[1] == bind_layout::SSR_REDUCE)
                    .count(),
                ssr::LEVELS
            );
            list.clear();
            frames
                .record(
                    &mut list,
                    |_| [0.0; 4],
                    |_| false,
                    |_, _| Ok(()),
                    |_| Ok(()),
                    |_| Ok(()),
                    |_| Ok(()),
                )
                .unwrap();
            let viewports = operands(&list, Op::SetViewport);
            for size in [[160, 90], [80, 45], [40, 23], [3, 2]] {
                assert!(viewports.iter().any(|v| v[2..4] == size), "{size:?}");
            }

            // With contact shadows or ambient occlusion too, the search and denoise follow the
            // trace, and the denoise copies the trace's ray lengths into the screen texture that
            // the opaque pass reads.
            let contact = Contact {
                to_light: [0.0, 1.0, 0.0],
                distance: 0.3,
                steps: 8,
            };
            pipelines.create_new(&mut list, 3).unwrap();
            for (ao, contact) in [(None, Some(contact)), (Some(Ao::default()), None)] {
                frames.change_screen(|graph| {
                    graph
                        .screen_mut()
                        .set_ao(ao, contact, Some(([1.0; 16], [1.0; 16])), 0.5)
                });
                frames.request_pipelines(&mut pipelines, 3, 3);
                frames.sync(&[View::default(), shown()]);
                frames
                    .prepare(&mut list, canvas, RenderScale::FULL)
                    .unwrap();
                let names = steps(&frames);
                let at = |name: &str| names.iter().position(|step| step.iter().any(|p| p == name));
                let trace = at("SsrTrace").unwrap();
                assert_eq!(at("AoHorizon"), Some(trace + 1));
                assert_eq!(at("AoDenoise"), Some(trace + 2));
                assert_eq!(at("Opaque"), Some(trace + 3));
                assert_eq!(
                    frames.ao_texture(),
                    frames.sampled_id(AO_TARGETS[ao::STEPS - 1])
                );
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
                if contact.is_some() {
                    let trace_texture = frames.sampled_id(SSR_TARGETS[ssr::LEVELS]).unwrap();
                    assert!(
                        operands(&list, Op::CreateBindGroup).iter().any(|group| {
                            group[1] == bind_layout::AO && group[3..].contains(&trace_texture)
                        }),
                        "the denoise binds the trace's target"
                    );
                }
            }

            // Off again, the steps, their targets and the copy are gone.
            frames.change_screen(|graph| graph.screen_mut().set_ao(None, None, None, 0.5));
            frames.change_screen(|graph| graph.screen_mut().set_ssr(None, 0.5));
            assert!(!frames.depth_prepass());
            frames.sync(&[View::default(), shown()]);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            assert_eq!(steps(&frames), without);
            assert_eq!(frames.graph().plan().unwrap().textures().len(), textures);
            assert!(!frames.transmission_copied());
            let mut uniform = FrameUniform::default();
            frames.write_screen_values(&mut uniform, [0.0; 3]);
            assert_eq!(uniform.reflection, [0.0; 4]);
        }
    }

    #[test]
    fn capsule_shadows_run_after_the_denoise_step_and_only_with_capsules() {
        let lens = ([1.0; 16], [1.0; 16]);
        let view = [1.0; 16];
        for (format, antialias, gpu_culling) in [
            (format::RGBA16_FLOAT, Antialias::Msaa, true),
            (format::CANVAS, Antialias::Msaa, false),
        ] {
            let mut frames = frame_graph(format, antialias, gpu_culling, true);
            let mut list = DrawList::with_capacity(4096);
            let mut pipelines = PipelineCache::default();
            let frame =
                |frames: &mut FrameGraph, list: &mut DrawList, pipelines: &mut PipelineCache| {
                    frames.request_pipelines(pipelines, 0, 0);
                    frames.sync(&[View::default(), shown()]);
                    frames.prepare(list, (320, 180), RenderScale::FULL).unwrap();
                };
            frame(&mut frames, &mut list, &mut pipelines);
            let nothing = frames.upload_bound();
            // A scene without capsules has no capsule pass and asks for no capsule pipeline.
            assert!(frames.graph().find_pass("CapsuleShadows").is_none());
            assert!(
                pipelines
                    .keys()
                    .iter()
                    .all(|key| key.template != template::CAPSULE)
            );
            assert_eq!(frames.upload_bound(), nothing);

            // Capsules alone run the screen texture's steps without ambient occlusion, and draw
            // after the denoise step and before the opaque pass.
            frames.change_screen(|graph| graph.screen_mut().set_ao(None, None, Some(lens), 0.5));
            frames.change_screen(|graph| graph.screen_mut().set_capsules(0.6, true, Some(view)));
            assert!(
                frames.depth_prepass(),
                "capsule shadows need the depth prepass's copy"
            );
            frame(&mut frames, &mut list, &mut pipelines);
            let names = steps(&frames);
            let at = |name: &str| names.iter().position(|step| step.iter().any(|p| p == name));
            let (horizon, denoise, capsule, opaque) = (
                at("AoHorizon").unwrap(),
                at("AoDenoise").unwrap(),
                at("CapsuleShadows").unwrap(),
                at("Opaque").unwrap(),
            );
            assert!(horizon < denoise && denoise <= capsule && capsule < opaque);
            assert!(frames.graph().find_resource(AO_TARGETS[1]).is_some());
            assert!(frames.ao_texture().is_some());
            assert!(frames.capsule_draws());
            assert_eq!(
                pipelines
                    .keys()
                    .iter()
                    .filter(|key| key.template == template::CAPSULE)
                    .count(),
                1
            );
            assert_eq!(
                frames.upload_bound(),
                nothing + AoPass::UPLOAD_BYTES + CapsulePass::UPLOAD_BYTES
            );

            // The upload makes the capsule vertex buffer and its group, and writes one record.
            let mut arena = UploadArena::default();
            arena.begin_frame().unwrap();
            list.clear();
            let records = [0.0, 0.3, 0.0, 0.0, 1.35, 0.0, 0.25];
            frames
                .upload(
                    &mut list,
                    &mut arena,
                    Output::default(),
                    Grading::default(),
                    Capsules::new(&records),
                    Some([0.0, 0.0, 0.0]),
                    1 << 20,
                )
                .unwrap();
            let made = operands(&list, Op::CreateBuffer);
            let vertices = made
                .iter()
                .find(|operands| operands[0] == IDS.screen.capsule.vertices)
                .expect("the capsule vertex buffer is made");
            assert!(vertices[1] >= null3d_gpu::drawlist::sizes::CAPSULE_RECORD_BYTES);
            assert!(
                operands(&list, Op::WriteBuffer)
                    .iter()
                    .any(|operands| operands[0] == IDS.screen.capsule.vertices)
            );
            assert!(
                operands(&list, Op::CreateBindGroup)
                    .iter()
                    .any(|operands| operands[0] == IDS.screen.capsule.group)
            );

            // With ambient occlusion as well, the capsule pass keeps its place after the denoise.
            frames.change_screen(|graph| {
                graph
                    .screen_mut()
                    .set_ao(Some(Ao::default()), None, Some(lens), 0.5)
            });
            frame(&mut frames, &mut list, &mut pipelines);
            let names = steps(&frames);
            let at = |name: &str| names.iter().position(|step| step.iter().any(|p| p == name));
            assert!(at("AoHorizon").unwrap() < at("CapsuleShadows").unwrap());
            assert!(at("CapsuleShadows").unwrap() < at("Opaque").unwrap());

            // The capsules alone darken in full. Ambient occlusion's intensity scales them with its
            // own shade where it draws.
            let strength = |frames: &mut FrameGraph| {
                let mut uniform = FrameUniform::default();
                uniform.occlusion[0] = 0.25;
                frames.write_screen_values(&mut uniform, [0.0; 3]);
                uniform.occlusion[0]
            };
            assert_eq!(strength(&mut frames), 0.25);
            frames.change_screen(|graph| graph.screen_mut().set_ao(None, None, Some(lens), 0.5));
            frame(&mut frames, &mut list, &mut pipelines);
            assert_eq!(strength(&mut frames), 1.0);

            // A strength of 0 or no capsules removes the pass again.
            frames.change_screen(|graph| graph.screen_mut().set_capsules(0.0, true, Some(view)));
            frame(&mut frames, &mut list, &mut pipelines);
            assert!(frames.graph().find_pass("CapsuleShadows").is_none());
            frames.change_screen(|graph| graph.screen_mut().set_capsules(0.6, false, Some(view)));
            frame(&mut frames, &mut list, &mut pipelines);
            assert!(frames.graph().find_pass("CapsuleShadows").is_none());
        }
    }

    #[test]
    fn contact_shadows_alone_run_the_steps_of_ambient_occlusion() {
        let lens = ([1.0; 16], [1.0; 16]);
        let contact = Contact {
            to_light: [0.0, 1.0, 0.0],
            distance: 0.3,
            steps: 8,
        };
        for (format, antialias, gpu_culling) in [
            (format::RGBA16_FLOAT, Antialias::Msaa, true),
            (format::CANVAS, Antialias::Msaa, false),
        ] {
            let mut frames = frame_graph(format, antialias, gpu_culling, true);
            let mut list = DrawList::with_capacity(4096);
            let mut pipelines = PipelineCache::default();
            let mut frame = |frames: &mut FrameGraph, list: &mut DrawList| {
                frames.request_pipelines(&mut pipelines, 0, 0);
                frames.sync(&[View::default(), shown()]);
                frames.prepare(list, (320, 180), RenderScale::FULL).unwrap();
            };
            frame(&mut frames, &mut list);
            let without = frames.graph().plan().unwrap().textures().len();

            frames.change_screen(|graph| {
                graph
                    .screen_mut()
                    .set_ao(None, Some(contact), Some(lens), 0.5)
            });
            assert!(
                frames.depth_prepass(),
                "contact shadows need the prepass's depth"
            );
            frame(&mut frames, &mut list);
            let names = steps(&frames);
            let at = |name: &str| names.iter().position(|step| step.iter().any(|p| p == name));
            let prepass = at("DepthPrepass").unwrap();
            assert_eq!(
                [
                    at("AoDepth"),
                    at("AoHorizon"),
                    at("AoDenoise"),
                    at("Opaque")
                ],
                [
                    Some(prepass + 1),
                    Some(prepass + 2),
                    Some(prepass + 3),
                    Some(prepass + 4)
                ],
                "the horizon step marches them and the denoise blurs them"
            );
            let plan = frames.graph().plan().unwrap();
            assert!(frames.graph().find_resource(AO_TARGETS[1]).is_some());
            assert!(plan.textures().len() > without);
            assert!(frames.ao_texture().is_some());

            // Ambient occlusion as well runs the same steps.
            frames.change_screen(|graph| {
                graph
                    .screen_mut()
                    .set_ao(Some(Ao::default()), Some(contact), Some(lens), 0.5)
            });
            frame(&mut frames, &mut list);
            let names = steps(&frames);
            let at = |name: &str| names.iter().position(|step| step.iter().any(|p| p == name));
            assert!(at("AoHorizon").is_some());
            assert!(frames.ao_texture().is_some());

            // A new reach or a new direction only uploads the steps' settings.
            let mut arena = UploadArena::default();
            arena.begin_frame().unwrap();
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
            let turned = Contact {
                to_light: [1.0, 0.0, 0.0],
                ..contact
            };
            frames.change_screen(|graph| {
                graph
                    .screen_mut()
                    .set_ao(Some(Ao::default()), Some(turned), Some(lens), 0.5)
            });
            list.clear();
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            assert!(list.is_empty(), "a new direction makes no texture");

            // Both off, the steps and the prepass are gone.
            frames.change_screen(|graph| graph.screen_mut().set_ao(None, None, Some(lens), 0.5));
            assert!(!frames.depth_prepass());
            frame(&mut frames, &mut list);
            assert!(frames.graph().find_pass("AoDepth").is_none());
            assert_eq!(frames.graph().plan().unwrap().textures().len(), without);
            assert_eq!(frames.ao_texture(), None);
        }
    }

    /// Ambient occlusion holds the screen texture's grid at half the render size, and the
    /// reflections' quarter scale still traces a quarter: the trace keeps its own corner, and the
    /// screen texture's steps read each traced length for the block of the grid it stands for.
    #[test]
    fn the_reflections_trace_their_own_scale_below_a_larger_screen_grid() {
        let canvas = (320, 180);
        let lens = ([1.0; 16], [1.0; 16]);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        let mut list = DrawList::with_capacity(8192);
        let mut pipelines = PipelineCache::default();
        frames.sync(&[View::default()]);
        frames.change_screen(|graph| {
            graph
                .screen_mut()
                .set_ao(Some(Ao::default()), None, Some(lens), 0.5)
        });
        frames.change_screen(|graph| graph.screen_mut().set_ssr(Some(trace_frame()), 0.25));
        frames.request_pipelines(&mut pipelines, 1, 1);
        pipelines.create_new(&mut list, 2).unwrap();
        frames.request_pipelines(&mut pipelines, 2, 2);
        assert!(frames.screen_plan().ao && frames.screen_plan().ssr);
        let mut prepare = |frames: &mut FrameGraph| {
            list.clear();
            frames.sync(&[View::default()]);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
        };
        prepare(&mut frames);
        assert_eq!(frames.screen().grid_scale(frames.screen_frame()), 0.5);
        assert_eq!(
            frames.screen().trace_corner(frames.screen_frame()),
            (80, 45)
        );
        frames.change_screen(|graph| graph.screen_mut().set_ssr(Some(trace_frame()), 0.5));
        prepare(&mut frames);
        assert_eq!(
            frames.screen().trace_corner(frames.screen_frame()),
            (160, 90),
            "a trace at the grid's scale fills it"
        );
        frames.change_screen(|graph| graph.screen_mut().set_ao(None, None, None, 0.5));
        frames.change_screen(|graph| graph.screen_mut().set_ssr(Some(trace_frame()), 0.25));
        prepare(&mut frames);
        assert_eq!(
            frames.screen().grid_scale(frames.screen_frame()),
            0.25,
            "the reflections alone set the grid"
        );
        assert_eq!(
            frames.screen().trace_corner(frames.screen_frame()),
            (80, 45)
        );
    }

    /// The bounce light reads the frame before's opaque color, so it declares the copy and keeps
    /// it even when nothing else wants it: no surface lets light through, and the reflections are
    /// off.
    #[test]
    fn the_bounce_light_keeps_the_copy_for_itself_with_reflections_off() {
        let canvas = (320, 180);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        frames.change_screen(|graph| graph.screen_mut().set_ssr(None, 0.0));
        let mut list = DrawList::with_capacity(8192);
        let mut pipelines = PipelineCache::default();
        frames.request_pipelines(&mut pipelines, 1, 1);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        // Unasked, the frame declares and keeps nothing of the copy.
        assert!(!frames.transmission_copied());
        assert_eq!(frames.transmission_texture(), IDS.transmission.blank);

        frames.change_screen(|graph| {
            graph.screen_mut().set_bounce(Some(BounceFrame {
                bounce: crate::bounce::Bounce::default(),
                projection: (Mat4::default(), Mat4::default()),
                mirrors: Default::default(),
                estimate: None,
            }))
        });
        frames.request_pipelines(&mut pipelines, 1, 1);
        assert!(
            !frames.screen_plan().bounce,
            "the light waits for its pipelines"
        );
        pipelines.create_new(&mut list, 2).unwrap();
        frames.request_pipelines(&mut pipelines, 2, 2);
        assert!(frames.screen_plan().bounce);
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();

        // The light declares the copy for itself, keeps it, and binds it to its trace. The trace
        // reads the copy as the frame before left it, so it runs before this frame's copy pass,
        // which refreshes the kept target for the next frame.
        assert!(frames.transmission_copied());
        assert_ne!(frames.transmission_texture(), IDS.transmission.blank);
        assert!(frames.graph().find_resource(transmission::COLOR).is_some());
        let with = steps(&frames);
        let copy_at = with
            .iter()
            .position(|step| step == &[transmission::PASS])
            .expect("the copy draws in a render pass of its own");
        let trace_at = with
            .iter()
            .position(|step| step.iter().any(|name| name == BOUNCE_PASSES[0]))
            .expect("the bounce light's trace is declared");
        assert!(
            trace_at < copy_at,
            "the trace reads the copy that the frame before kept"
        );

        // The trace reads the copy's first level alone, so the frame makes the other levels only
        // while glass draws.
        let plan = frames.graph().plan().unwrap();
        let copy = plan.passes(&plan.steps()[copy_at]).to_vec();
        frames.bind_transmission(&mut list).unwrap();
        list.clear();
        frames.make_transmission_levels(&mut list, &copy).unwrap();
        assert!(operands(&list, Op::GenerateMipmaps).is_empty());
        frames.set_transmission(true);
        frames.request_pipelines(&mut pipelines, 3, 3);
        pipelines.create_new(&mut list, 4).unwrap();
        frames.request_pipelines(&mut pipelines, 4, 4);
        frames.make_transmission_levels(&mut list, &copy).unwrap();
        assert_eq!(operands(&list, Op::GenerateMipmaps).len(), 1);
    }

    /// At rest, the bounce light's passes and its color copy stay in the plan, so the frames make and
    /// release no texture, but the frames leave them out, except the few that look at the light.
    #[test]
    fn a_resting_bounce_light_records_its_steps_only_to_look_again() {
        let canvas = (320, 180);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.change_screen(|graph| graph.screen_mut().set_ssr(None, 0.0));
        let light = BounceFrame {
            bounce: crate::bounce::Bounce::default(),
            projection: (Mat4::default(), Mat4::default()),
            mirrors: Default::default(),
            estimate: None,
        };
        let measure = MeasureFrame {
            slot: 1,
            run: bounce::REST_RUN,
            brightest: 1.0,
        };
        let mut list = DrawList::with_capacity(8192);
        let mut pipelines = PipelineCache::default();
        // Records a frame, and gives its render passes, its strength of the light, and whether it
        // counted, made or released a texture.
        let mut frame = |frames: &mut FrameGraph, counted: u8| {
            frames.change_screen(|graph| graph.screen_mut().set_bounce(Some(light)));
            frames.screen_mut().set_measure(Some(measure), false);
            frames.request_pipelines(&mut pipelines, 1, 1);
            pipelines.create_new(&mut list, 2).unwrap();
            frames.request_pipelines(&mut pipelines, 2, 2);
            frames.sync(&[View::default()]);
            let (prepared, recorded) = drawn_frame(frames, canvas);
            let mut uniform = FrameUniform::default();
            frames.write_screen_values(&mut uniform, [0.0; 3]);
            let ops = |list: &DrawList, op: Op| operands(list, op).len();
            let counts = ops(&recorded, Op::ReadBuffer) > 0;
            if counts {
                frames.screen_mut().land_measure(counted);
                assert!(frames.take_bounce_measure().is_some());
            }
            let textures = ops(&prepared, Op::CreateTexture) + ops(&prepared, Op::DestroyTexture);
            (
                ops(&recorded, Op::BeginRenderPass) - usize::from(counts),
                uniform.bounce[0],
                counts,
                textures,
            )
        };
        let first = frame(&mut frames, 0);
        let whole = frame(&mut frames, 0);
        assert_eq!(whole.1, crate::bounce::Bounce::default().intensity);
        assert!(!frames.bounce_measuring(), "a still view may accumulate");
        assert!(first.3 > 0 && whole.3 == 0);
        for _ in 0..200 {
            assert_eq!(frame(&mut frames, 0).3, 0, "the rest keeps every texture");
        }
        // The rest leaves out the trace, the two denoises and the color copy.
        let rest: Vec<_> = (0..60).map(|_| frame(&mut frames, 0)).collect();
        let resting = rest.iter().filter(|frame| frame.0 == whole.0 - 4).count();
        let looking = rest.iter().filter(|frame| frame.0 == whole.0).count();
        assert_eq!((resting, looking), (56, 4));
        assert_eq!(rest.iter().filter(|frame| frame.2).count(), 2);
        assert!(rest.iter().all(|frame| frame.1 == 0.0));
        // A look that finds the light brings it back whole, and its frames draw it from then on.
        let back: Vec<_> = (0..90).map(|_| frame(&mut frames, 255)).collect();
        let last = back.last().unwrap();
        assert_eq!((last.0, last.1), (whole.0, whole.1));
    }

    /// On the 8-bit path the bounce light's measure counts an estimate in the trace's place: after
    /// the opaque pass and its color copy, from the scene depth that the opaque pass left, with no
    /// prepass. The measure reads the estimate's denoised target, so it records after the denoise.
    #[test]
    fn the_8_bit_path_measures_its_estimate_after_the_opaque_pass_and_its_copy() {
        let canvas = (320, 180);
        let mut frames = frame_graph(format::CANVAS, Antialias::Msaa, false, true);
        frames.sync(&[View::default()]);
        frames.change_screen(|graph| graph.screen_mut().set_ssr(None, 0.0));
        frames.change_screen(|graph| {
            graph.screen_mut().set_bounce(Some(BounceFrame {
                bounce: crate::bounce::Bounce::default(),
                projection: (Mat4::default(), Mat4::default()),
                mirrors: Default::default(),
                estimate: Some(crate::bounce::Estimate::new(Some(0), [0.0; 4])),
            }))
        });
        let measure = MeasureFrame {
            slot: 1,
            run: 1,
            brightest: 1.0,
        };
        frames.screen_mut().set_measure(Some(measure), false);
        let mut list = DrawList::with_capacity(8192);
        let mut pipelines = PipelineCache::default();
        frames.request_pipelines(&mut pipelines, 1, 1);
        pipelines.create_new(&mut list, 2).unwrap();
        frames.request_pipelines(&mut pipelines, 2, 2);
        assert!(frames.bounce_measuring());
        assert!(
            !frames.screen_plan().bounce,
            "the 8-bit path draws no bounce light"
        );
        frames.sync(&[View::default()]);
        // The measure counts only the second frame in a row that draws the light.
        drawn_frame(&mut frames, canvas);
        frames.sync(&[View::default()]);
        let (_prepared, recorded) = drawn_frame(&mut frames, canvas);
        let names: Vec<String> = steps(&frames).into_iter().flatten().collect();
        let at = |name: &str| names.iter().position(|step| step == name);
        let opaque = at("Opaque").expect("the opaque pass draws");
        let copy = at(transmission::PASS).expect("the estimate declares the color copy");
        let depth = at(AO_PASSES[0]).expect("the depth copy takes the opaque pass's depth");
        let horizon = at(AO_PASSES[1]).expect("the horizon step makes the normals");
        let trace = at(BOUNCE_PASSES[0]).expect("the estimate takes the trace's place");
        let denoise = at(BOUNCE_PASSES[2]).expect("the estimate is denoised");
        assert!(
            opaque < copy && copy < trace && depth < horizon && horizon < trace && trace < denoise,
            "{names:?}"
        );
        assert!(opaque < depth, "{names:?}");
        assert!(
            names.iter().all(|name| !name.starts_with("Prepass")),
            "the estimate adds no prepass: {names:?}"
        );
        // The measure samples the estimate after its step, so it never lives in tile memory.
        let graph = frames.graph();
        let plan = graph.plan().unwrap();
        let estimate = graph.find_resource(BOUNCE_ESTIMATE).unwrap();
        let Some(Surface::Texture(index)) = plan.texture_of(estimate) else {
            panic!("the estimate has a texture");
        };
        let usage = plan.textures()[index as usize].usage;
        assert_eq!(usage & texture_usage::TRANSIENT_ATTACHMENT, 0);
        assert_ne!(usage & texture_usage::TEXTURE_BINDING, 0);
        // The denoise's pass stores the estimate, which the measure reads after it.
        let denoise_step = plan
            .steps()
            .iter()
            .find(|step| {
                plan.attachments(step)
                    .iter()
                    .any(|attachment| attachment.resource == estimate)
            })
            .expect("the denoise draws into the estimate");
        assert!(
            plan.attachments(denoise_step)
                .iter()
                .all(|attachment| attachment.store == StoreOp::Store)
        );
        // The measure's count is copied out after the denoise's render pass and its own.
        let commands: Vec<Op> = null3d_gpu::drawlist::decode(recorded.words())
            .map(|command| command.unwrap().op)
            .collect();
        let count = commands
            .iter()
            .position(|op| *op == Op::CopyTextureToBuffer)
            .expect("the measure copies its count out");
        let passes_before = commands[..count]
            .iter()
            .filter(|op| **op == Op::BeginRenderPass)
            .count();
        assert_eq!(passes_before, denoise + 2, "{names:?}");
    }
}
