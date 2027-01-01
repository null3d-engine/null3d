//! Settings, lights and textures that change while a scene plays, on both frame builders. Each
//! feature draws, a texture that its bind groups may name is made again or destroyed, and the
//! feature draws on. The mock refuses a group whose texture is gone, as WebGPU's submit does and as
//! WebGL2's replay does. The change comes once while the feature draws, and once while it is off,
//! when nothing prepares its groups.

mod common;

use common::World;
use common::features::{FEATURES, Play, Switch};
use null3d_core::lights::{POINT_CONE, VisibleLight, kind};
use null3d_gpu::drawlist::{format, template};
use null3d_render::ao::Ao;
use null3d_render::background::{Background, BackgroundSource, Sky};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::debug_view::DebugView;
use null3d_render::effects::{EFFECT_FLOATS, EffectMaps};
use null3d_render::frame::{CanvasOutput, FrameBuilder};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::mirror::Mirror;
use null3d_render::output::{Antialias, SceneColor};
use null3d_render::physical_sky::Atmosphere;
use null3d_render::view::{Fullscreen, PassSource, View, ViewNames, ViewTarget};

/// What changes under a feature.
#[derive(Clone, Copy, Debug)]
enum Change {
    /// The canvas's size, which makes each of its targets again.
    Canvas,
    /// The environment's texture goes, and a new environment comes later.
    Environment,
    /// The light probe grid's texture goes, and a new grid comes later.
    ProbeGrid,
}

const CHANGES: [Change; 3] = [Change::Canvas, Change::Environment, Change::ProbeGrid];

/// The changes under a feature that the scene plays.
trait Changes {
    /// Makes the change, draws, and takes it back.
    fn change(&mut self, change: Change) -> Result<(), String>;
    /// Turns the feature on or off, and draws.
    fn switch(&mut self, switch: Switch, on: bool) -> Result<(), String>;
    /// The change while the feature draws, and then while it is off.
    fn play(&mut self, switch: Switch, change: Change) -> Result<(), String>;
}

impl<B: FrameBuilder> Changes for Play<B> {
    fn change(&mut self, change: Change) -> Result<(), String> {
        let frame = self.world.frame;
        let settings = self.world.renderer.settings_mut();
        match change {
            Change::Canvas => {
                self.world.canvas = (800, 450);
                self.frames(false)?;
                self.world.canvas = (640, 360);
            }
            Change::Environment => {
                settings
                    .textures_mut()
                    .destroy(self.environment, frame)
                    .unwrap();
                self.frames(true)?;
                self.light();
            }
            Change::ProbeGrid => {
                settings.set_probe_grid(None);
                settings.textures_mut().destroy(self.grid, frame).unwrap();
                self.frames(true)?;
                self.bake();
            }
        }
        self.frames(false)
    }

    fn switch(&mut self, switch: Switch, on: bool) -> Result<(), String> {
        switch(self.world.renderer.settings_mut(), on);
        self.frames(false)
    }

    fn play(&mut self, switch: Switch, change: Change) -> Result<(), String> {
        self.frames(true)?;
        self.switch(switch, true)?;
        self.change(change).map_err(|e| format!("while on, {e}"))?;
        self.switch(switch, false)?;
        self.change(change).map_err(|e| format!("while off, {e}"))?;
        (self.switch(switch, true)).map_err(|e| format!("on again, {e}"))
    }
}

fn check<B: FrameBuilder>(world: impl Fn(CanvasOutput) -> World<B>) {
    let mut failures = Vec::new();
    for antialias in [Antialias::None, Antialias::Msaa] {
        let canvas = CanvasOutput {
            scene_color: SceneColor::from_format(format::RGBA16_FLOAT),
            antialias,
            transparent: false,
        };
        let alone = FEATURES.map(|feature| (feature, false));
        let with_moments = [(FEATURES[0], true)];
        for ((name, switch), moments) in alone.into_iter().chain(with_moments) {
            for change in CHANGES {
                let mut play = Play::new(world(canvas), moments);
                if let Err(error) = play.play(switch, change) {
                    failures.push(format!(
                        "{name}, moments {moments}, {change:?}, {antialias:?}: {error}"
                    ));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Draws a full-screen pass that rests while the canvas's size changes: it draws in one frame of
/// five, or the page switches it off meanwhile.
fn resting_pass<B: FrameBuilder>(world: World<B>, source: PassSource, off: bool) {
    let mut play = Play::new(world, false);
    let pass = Fullscreen {
        template: template::CUSTOM_FIRST + 2,
        fallback: false,
        format: 0,
        history: false,
        layers: 1,
        steps: 1,
        reset: 0,
        source,
        depth: source == PassSource::None,
        values: [0.0; EFFECT_FLOATS],
        maps: EffectMaps::NONE,
    };
    let target = ViewTarget {
        size: Some((64, 64)),
        every: if off { 1 } else { 5 },
        ..ViewTarget::default()
    };
    let names = ViewNames {
        pass: "Mine".into(),
        target: "mine".into(),
        reads: Vec::new(),
    };
    let settings = play.world.renderer.settings_mut();
    let view = (settings.add_named_view(View::fullscreen(pass, target), names)).unwrap();
    play.world.show(view);
    play.frames(true).unwrap();
    let settings = play.world.renderer.settings_mut();
    settings.set_view_enabled(view, !off);
    play.frames(false).unwrap();
    play.world.canvas = (800, 450);
    play.frames(false).unwrap();
    let settings = play.world.renderer.settings_mut();
    settings.set_view_enabled(view, true);
    for _ in 0..4 {
        play.frames(false).unwrap();
    }
}

/// Counts the bounce light's measure again after a canvas that changed between two counts.
fn measure_twice<B: FrameBuilder>(world: World<B>) {
    let mut play = Play::new(world, false);
    let settings = play.world.renderer.settings_mut();
    settings.set_bounce_rays(8);
    settings.measure_bounce(1, 5);
    play.frames(true).unwrap();
    for canvas in [(640, 360), (800, 450), (640, 360), (640, 360)] {
        play.world.canvas = canvas;
        play.frames(false).unwrap();
        play.world.renderer.take_bounce_measure();
        play.frames(false).unwrap();
    }
}

/// Draws the soft shadow of a person who leaves, comes back after a new canvas size, and stands
/// through another one.
fn capsules<B: FrameBuilder>(world: World<B>) {
    let mut play = Play::new(world, false);
    let person = vec![0.0, 0.3, -2.0, 0.0, 1.5, -2.0, 0.3];
    for (canvas, there) in [
        ((640, 360), true),
        ((640, 360), false),
        ((800, 450), false),
        ((800, 450), true),
        ((640, 360), true),
    ] {
        play.world.canvas = canvas;
        play.world.capsules = if there { person.clone() } else { Vec::new() };
        play.frames(false).unwrap();
    }
}

/// Draws the motion debug view across a new canvas size.
fn motion_view<B: FrameBuilder>(world: World<B>) {
    let mut play = Play::new(world, false);
    let settings = play.world.renderer.settings_mut();
    settings.set_debug_view(DebugView::Motion);
    play.frames(true).unwrap();
    play.change(Change::Canvas).unwrap();
}

/// Turns to a sky with layered clouds, whose pipelines still build while the canvas's size changes.
/// The camera and a mirror keep a history of the clouds each, and the mirror rests over a later change.
fn clouds<B: FrameBuilder>(world: World<B>) {
    let sky = |source| {
        Some(Background {
            source,
            intensity: 1.0,
            blur: 0.0,
            rotation: [0.0; 3],
            sun_visibility: 1.0,
        })
    };
    let mut play = Play::bare(world);
    let water = Mirror::new([0.0, 1.0, 0.0], [0.0, -2.0, 0.0]).unwrap();
    let settings = play.world.renderer.settings_mut();
    let mirror = (settings.add_view(View::mirror(water, Some(1), None))).unwrap();
    play.world.show(mirror);
    let settings = play.world.renderer.settings_mut();
    settings.set_physical_sky(true);
    settings.set_cloud_steps(16);
    settings.set_background_source(sky(BackgroundSource::Sky(Sky::default())));
    play.frames(true).unwrap();
    let cloudy = Atmosphere {
        cloud_coverage: 0.4,
        ..Atmosphere::default()
    };
    let settings = play.world.renderer.settings_mut();
    settings.set_background_source(sky(BackgroundSource::Atmosphere(cloudy)));
    play.world.pipelines_built = play.world.frame - 1;
    play.frames(false).unwrap();
    play.world.canvas = (800, 450);
    play.frames(false).unwrap();
    play.world.pipelines_built = u32::MAX;
    play.frames(false).unwrap();
    for (canvas, shown) in [((640, 360), false), ((640, 360), true)] {
        play.world.canvas = canvas;
        let settings = play.world.renderer.settings_mut();
        settings.set_view_enabled(mirror, shown);
        play.frames(false).unwrap();
    }
}

fn rests<B: FrameBuilder>(world: impl Fn(CanvasOutput) -> World<B>) {
    let canvas = CanvasOutput {
        scene_color: SceneColor::from_format(format::RGBA16_FLOAT),
        antialias: Antialias::None,
        transparent: false,
    };
    for source in [PassSource::SceneColor, PassSource::None] {
        resting_pass(world(canvas), source, false);
        resting_pass(world(canvas), source, true);
    }
    measure_twice(world(canvas));
    capsules(world(canvas));
    motion_view(world(canvas));
    clouds(world(canvas));
}

#[test]
fn a_pass_that_rests_while_the_canvas_changes_draws_again_on_webgpu() {
    rests(|canvas| {
        World::build(GpuDrivenRenderer::new(RendererConfig {
            canvas,
            ..Default::default()
        }))
    });
}

#[test]
fn a_pass_that_rests_while_the_canvas_changes_draws_again_on_webgl2() {
    rests(|canvas| {
        World::build(CpuCulledRenderer::new(CpuCulledConfig {
            canvas,
            ..Default::default()
        }))
    });
}

#[test]
fn a_light_that_comes_back_after_a_new_canvas_reads_the_new_depth() {
    let canvas = CanvasOutput {
        scene_color: SceneColor::from_format(format::RGBA16_FLOAT),
        antialias: Antialias::None,
        transparent: false,
    };
    let lamp = VisibleLight {
        position: [0.0, 0.0, -20.0],
        range: 10.0,
        color: [1.0; 3],
        decay: 2.0,
        direction: [0.0; 3],
        cone_cos: POINT_CONE[0],
        penumbra_cos: POINT_CONE[1],
        kind: kind::POINT,
        light: 0,
        shadow: 0.0,
        up: [0.0; 3],
        image: 0.0,
    };
    let renderer = GpuDrivenRenderer::new(RendererConfig {
        canvas,
        ..Default::default()
    });
    let mut play = Play::bare(World::build(renderer));
    let settings = play.world.renderer.settings_mut();
    settings.set_ao(Some(Ao::default()));
    settings.set_ao_scale(0.5);
    play.world.lights = vec![lamp];
    play.frames(true).unwrap();
    play.change(Change::Canvas).unwrap();
    play.world.lights.clear();
    play.frames(false).unwrap();
    play.world.canvas = (800, 450);
    play.frames(false).unwrap();
    play.world.lights = vec![lamp];
    play.frames(false).unwrap();
}

#[test]
fn no_group_outlives_its_textures_on_webgpu() {
    check(|canvas| {
        World::build(GpuDrivenRenderer::new(RendererConfig {
            canvas,
            ..Default::default()
        }))
    });
}

#[test]
fn no_group_outlives_its_textures_on_webgl2() {
    check(|canvas| {
        World::build(CpuCulledRenderer::new(CpuCulledConfig {
            canvas,
            ..Default::default()
        }))
    });
}
