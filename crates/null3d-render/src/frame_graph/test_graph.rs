//! Frame graphs for the tests of the features, and the helpers that read what a graph records.

use super::*;
use crate::bloom::{Bloom, BloomPass, BloomSources, ChainFrame};
use crate::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use crate::dof;
use crate::effects::{self, EffectMaps};
use crate::output::Antialias;
use crate::sorted::SortedNeeds;
use crate::ssr::TraceFrame;
use crate::view::ViewTarget;

/// A view other than the camera's whose target a texture shows, so the camera's passes read
/// it and it runs.
pub(crate) fn shown() -> View {
    View::default().with_target(ViewTarget {
        shown: true,
        ..ViewTarget::default()
    })
}

impl FrameGraph {
    /// Syncs views that take the engine's names.
    pub(crate) fn sync(&mut self, views: &[View]) {
        let names = vec![ViewNames::default(); views.len()];
        self.sync_views(views, &names);
    }

    /// The features' steps.
    pub(crate) fn features(&self) -> &Steps {
        &self.steps
    }

    pub(crate) fn features_mut(&mut self) -> &mut Steps {
        &mut self.steps
    }

    /// The features of the screen texture.
    pub(crate) fn screen(&self) -> &Screen {
        &self.screen
    }

    pub(crate) fn screen_mut(&mut self) -> &mut Screen {
        &mut self.screen
    }

    pub(crate) fn graph_mut(&mut self) -> &mut RenderGraph {
        &mut self.graph
    }

    /// The copy of the opaque color.
    pub(crate) fn transmission(&self) -> &TransmissionCopy {
        &self.transmission
    }

    /// The accumulation of a still view.
    pub(crate) fn still(&self) -> &StillView {
        &self.canvas_passes.still
    }

    pub(crate) fn fullscreen_passes(&self) -> &FullscreenPasses {
        &self.fullscreen
    }

    pub(crate) fn compute_passes(&self) -> &ComputePasses {
        &self.compute
    }

    /// The views as the last sync found them.
    pub(crate) fn declared_views(&self) -> &[View] {
        &self.declared_views
    }

    /// True while the passes stay as the graph declared them.
    pub(crate) fn is_declared(&self) -> bool {
        self.declared
    }

    /// Has the next sync declare the passes again.
    pub(crate) fn declare_again(&mut self) {
        self.declared = false;
    }

    /// True when the last prepared frame made a texture of the plan.
    pub(crate) fn made_textures(&self) -> bool {
        self.textures_made
    }
}

/// A full-screen pass of template 70 that reads `source`, of half the render size.
pub(crate) fn fullscreen(source: PassSource, shown: bool) -> View {
    let pass = Fullscreen {
        template: 70,
        fallback: false,
        format: 0,
        history: false,
        layers: 1,
        steps: 1,
        reset: 0,
        source,
        depth: false,
        values: [0.0; effects::EFFECT_FLOATS],
        maps: EffectMaps::NONE,
    };
    View::fullscreen(
        pass,
        ViewTarget {
            halvings: 1,
            shown,
            ..ViewTarget::default()
        },
    )
}

/// A compute pass of template 80 that fills its target, which a texture shows when `shown`.
pub(crate) fn compute(shown: bool) -> View {
    View::compute(
        Compute {
            template: 80,
            workgroup: [8, 8, 1],
            dispatch: None,
            format: format::RGBA16_FLOAT,
            after_scene: false,
            values: [0.0; effects::EFFECT_FLOATS],
            maps: EffectMaps::NONE,
            buffers: None,
            history: false,
            layers: 1,
            steps: 1,
            reset: 0,
            added: 0,
        },
        ViewTarget {
            shown,
            ..ViewTarget::default()
        },
    )
}

/// The fragment form of a compute pass that keeps history, with `steps` runs a frame: the form
/// a WebGL2 page draws.
pub(crate) fn fallback(steps: u32) -> View {
    let pass = Fullscreen {
        template: 70,
        fallback: true,
        format: 0,
        history: true,
        layers: 1,
        steps,
        reset: 0,
        source: PassSource::None,
        depth: false,
        values: [0.0; effects::EFFECT_FLOATS],
        maps: EffectMaps::NONE,
    };
    View::fullscreen(
        pass,
        ViewTarget {
            shown: true,
            ..ViewTarget::default()
        },
    )
}

/// A compute pass of template 80 that keeps `steps` runs of history over `layers` layers.
pub(crate) fn history_compute(shown: bool, steps: u32, layers: u32) -> View {
    let mut view = compute(shown);
    let pass = view.compute_pass_mut().expect("a compute view has a pass");
    pass.history = true;
    pass.layers = layers;
    pass.steps = steps;
    view
}

/// The step of each named pass in the plan, or `None` for a pass that does not run.
pub(crate) fn step_of(frames: &FrameGraph, name: &str) -> Option<usize> {
    steps(frames)
        .iter()
        .position(|step| step.iter().any(|pass| pass == name))
}

/// The ids that the test graphs give their GPU objects, as a builder takes them.
pub(crate) const IDS: GraphIds = GraphIds::take(&mut IdRow::from(1));

/// A graph for a scene color in `format`, in the `antialias` mode, with or without GPU culling
/// and transient attachments.
pub(crate) fn frame_graph(
    format: u32,
    antialias: Antialias,
    gpu_culling: bool,
    transient: bool,
) -> FrameGraph {
    let canvas = CanvasOutput {
        scene_color: SceneColor::from_format(format),
        antialias,
        transparent: false,
    };
    let mut graph = FrameGraph::new(gpu_culling, canvas, transient, IDS);
    // These tests check the passes of frames that draw as a moving view's do; the still
    // accumulation's passes have a test of their own.
    graph.canvas_passes.still.set_enabled(false);
    graph
}

/// The names of the passes in each step of the compiled plan.
pub(crate) fn steps(frames: &FrameGraph) -> Vec<Vec<String>> {
    let graph = frames.graph();
    let plan = graph.plan().expect("the graph compiled");
    plan.steps()
        .iter()
        .map(|step| {
            plan.passes(step)
                .iter()
                .map(|&pass| graph.pass_name(pass).to_owned())
                .collect()
        })
        .collect()
}

/// The operands of each command of a list with `op`.
pub(crate) fn operands(list: &DrawList, op: Op) -> Vec<Vec<u32>> {
    null3d_gpu::drawlist::decode(list.words())
        .map(|command| command.unwrap())
        .filter(|command| command.op == op)
        .map(|command| command.operands.to_vec())
        .collect()
}

/// What a frame draws depth of field with: the default lens, its camera's planes, and no
/// inverse projection, which the graph does not read.
pub(crate) fn dof_frame() -> dof::DofFrame {
    dof::DofFrame {
        dof: dof::Dof::default(),
        lens: dof::Lens::new(50.0, 2.8, 10.0),
        near: 0.1,
        far: 100.0,
        inverse_projection: [0.0; 16],
        taps: 22,
    }
}

/// Turns the feature that `of` gives on with `frame`, or off, as the scene's settings do.
pub(crate) fn set_step<T: FrameStep>(
    frames: &mut FrameGraph,
    of: impl Fn(&mut Steps) -> &mut StepSlot<T>,
    frame: Option<T::Frame>,
) {
    let device = frames.step_device();
    let frame = frame.filter(|frame| T::supported(frame, device));
    if of(&mut frames.steps).set_declared(frame) {
        frames.declared = false;
    }
}

/// Turns bloom on with its default settings and a base of `chain`, or off, as the scene's settings
/// do on the HDR path.
pub(crate) fn set_bloom(frames: &mut FrameGraph, chain: Option<ChainFrame>) {
    let frame = chain.map(|chain| BloomFrame {
        bloom: Bloom::default(),
        chain,
    });
    set_step(frames, |steps| &mut steps.bloom, frame);
}

/// The textures that bloom's steps read.
pub(crate) fn bloom_sources(frames: &mut FrameGraph) -> BloomSources {
    fn bloom(steps: &mut Steps) -> &mut StepSlot<BloomPass> {
        &mut steps.bloom
    }
    frames.step_sources(bloom)
}

/// Turns depth of field on with `frame`, or off, as the scene's settings do on the HDR path.
pub(crate) fn set_dof(frames: &mut FrameGraph, frame: Option<dof::DofFrame>) {
    set_step(frames, |steps| &mut steps.dof, frame);
}

/// Sets every feature from settings that `on` changes, for a scene with a camera, as a builder
/// does before a frame.
pub(crate) fn set_steps_with(frames: &mut FrameGraph, on: impl FnOnce(&mut SceneSettings)) {
    set_steps_for(frames, SortedNeeds::default(), false, on);
}

/// The same, with blended objects that need what `needs` says, and with an object whose material
/// has a scatter radius where `scatters` says so.
pub(crate) fn set_steps_for(
    frames: &mut FrameGraph,
    needs: SortedNeeds,
    scatters: bool,
    on: impl FnOnce(&mut SceneSettings),
) {
    use crate::frame::FrameBuilder;
    use null3d_core::handle::Handle;
    use null3d_core::jobs::JobSystem;
    use null3d_core::scene::{Command, SceneStorage, flags};

    let mut scene = SceneStorage::with_capacity(1);
    let camera = scene.reserve().unwrap();
    let made = Command::create(camera, Handle::NONE, 1, flags::VISIBLE);
    scene.apply_commands(&[made], 1).unwrap();
    scene.update_transforms(&JobSystem::new(0));
    let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
    let settings = renderer.settings_mut();
    let lens = crate::camera::Perspective {
        fov_degrees: 60.0,
        near: 0.1,
        far: 100.0,
        shift: [0.0; 2],
    };
    settings.set_camera(camera, lens);
    on(settings);
    let canvas = (320, 180);
    let motion_blur = settings.motion_blur_frame(&scene, 0, canvas);
    let taa = settings.taa_frame(&scene, 0, canvas, RenderScale::FULL, true);
    let view = StepView {
        scene: &scene,
        parity: 0,
        canvas,
        needs,
        scatters,
        motion_blur,
        taa,
    };
    frames.set_steps(settings, &view);
}

/// What a frame meters automatic exposure with: the default settings and `meter`.
pub(crate) fn exposure_frame(meter: crate::exposure::Meter) -> crate::exposure::ExposureFrame {
    crate::exposure::ExposureFrame {
        settings: crate::exposure::AutoExposure::default(),
        meter,
        seconds: 1.0 / 60.0,
    }
}

/// The names of the graph's passes for one camera view, in the order of its steps, as the
/// builders declare and compile them at the start of a frame.
pub(crate) fn pass_names(frames: &mut FrameGraph, list: &mut DrawList) -> Vec<String> {
    frames.sync(&[View::default()]);
    frames.prepare(list, (320, 180), RenderScale::FULL).unwrap();
    steps(frames).into_iter().flatten().collect()
}

/// What screen-space reflections' trace draws with in the tests.
pub(crate) fn trace_frame() -> TraceFrame {
    TraceFrame {
        ssr: crate::ssr::Ssr::default(),
        projection: ([1.0; 16], [1.0; 16]),
        steps: 32,
    }
}

/// Probe for the M3-V13 audit: one frame's three lists, prepared, uploaded and recorded.
pub(crate) fn probe_frame(
    frames: &mut FrameGraph,
    canvas: (u32, u32),
) -> (DrawList, DrawList, DrawList) {
    let mut prepared = DrawList::with_capacity(65536);
    frames
        .prepare(&mut prepared, canvas, RenderScale::FULL)
        .unwrap();
    let mut arena = UploadArena::default();
    arena.begin_frame().unwrap();
    let mut uploaded = DrawList::with_capacity(65536);
    frames
        .upload(
            &mut uploaded,
            &mut arena,
            Output::default(),
            Grading::default(),
            Capsules::NONE,
            None,
            0,
        )
        .unwrap();
    let mut recorded = DrawList::with_capacity(65536);
    frames
        .record(
            &mut recorded,
            |_| [0.0; 4],
            |_| true,
            |_: &mut DrawList, _: Role| Ok(()),
            |_| Ok(()),
            |_| Ok(()),
            |_| Ok(()),
        )
        .unwrap();
    (prepared, uploaded, recorded)
}

/// One frame, as [`probe_frame`] draws it, with its render steps recorded too: the graph's own
/// draws, such as a full-screen pass's and the final pass's.
pub(crate) fn drawn_frame(frames: &mut FrameGraph, canvas: (u32, u32)) -> (DrawList, DrawList) {
    let mut prepared = DrawList::with_capacity(65536);
    frames
        .prepare(&mut prepared, canvas, RenderScale::FULL)
        .unwrap();
    let mut arena = UploadArena::default();
    arena.begin_frame().unwrap();
    let mut uploaded = DrawList::with_capacity(65536);
    frames
        .upload(
            &mut uploaded,
            &mut arena,
            Output::default(),
            Grading::default(),
            Capsules::NONE,
            None,
            0,
        )
        .unwrap();
    let mut recorded = DrawList::with_capacity(65536);
    frames
        .record(
            &mut recorded,
            |_| [0.0; 4],
            |_| false,
            |_: &mut DrawList, _: Role| Ok(()),
            |_| Ok(()),
            |_| Ok(()),
            |_| Ok(()),
        )
        .unwrap();
    (prepared, recorded)
}

/// Draws `view` at view place 1 for two frames, then stops it, and returns the view as stopped,
/// with the stopped view's frame drawn.
pub(crate) fn stopped_pass(frames: &mut FrameGraph, view: View) -> View {
    frames.sync(&[View::default(), view]);
    frames.request_fullscreen_pipelines(&mut PipelineCache::default(), 0, &[View::default(), view]);
    probe_frame(frames, (64, 48));
    probe_frame(frames, (64, 48));
    // The pass was on in its frames, which the renderer marks as it paces the views.
    let mut stopped = view;
    stopped.target_mut().was_on = true;
    stopped.target_mut().enabled = false;
    frames.sync(&[View::default(), stopped]);
    probe_frame(frames, (64, 48));
    stopped
}
