//! A quality setting that changes in play and swaps the objects' shader builds: each object keeps
//! drawing with the build that it has until the new one is ready, on both frame builders. The
//! thread that draws finishes no build from the change on, as while a shader file still loads.

mod common;

use std::collections::{HashMap, HashSet};

use common::{World, base_sphere};
use null3d_core::levels::Switch;
use null3d_core::scene::Command;
use null3d_gpu::drawlist::{Op, format};
use null3d_gpu::mock::MockBackend;
use null3d_render::ao::Ao;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{FrameBuilder, LevelQuality, SceneSettings};
use null3d_render::output::{Antialias, SceneColor};

type Change = fn(&mut SceneSettings);

/// A world, and the pipelines that its frames created.
struct Switching<B: FrameBuilder> {
    world: World<B>,
    mock: MockBackend,
    /// The permutation of each pipeline.
    builds: HashMap<u32, u32>,
    /// The pipelines that no thread has built yet.
    late: HashSet<u32>,
}

/// The permutations that a frame draws with, and its draws.
type Drawn = (HashSet<u32>, usize);

impl<B: FrameBuilder> Switching<B> {
    /// A world of plain objects under a sun that casts shadows. A ball with levels stands in the
    /// band of its first level and in a distance band. No setting asks for a prepass or a fade.
    fn new(world: World<B>) -> Self {
        Self::with(world, |_| {})
    }

    /// The world of [`Self::new`] with settings that `start` changes before the first frame.
    fn with(mut world: World<B>, start: Change) -> Self {
        let mock = MockBackend::default();
        world.cast_sun_shadows(1);
        world.renderer.set_canvas_output(
            SceneColor::from_format(format::RGBA16_FLOAT),
            Antialias::Fxaa,
        );
        let settings = world.renderer.settings_mut();
        let mut sun = settings.sun_shadow().unwrap();
        sun.contact = 0.5;
        settings.set_sun_shadow(Some(sun));
        settings.set_ao(Some(Ao::default()));
        settings.set_ao_scale(0.0);
        settings.set_bounce_rays(0);
        settings.set_contact_steps(0);
        settings.set_level_quality(CRISP);
        let level = settings
            .meshes_mut()
            .add(&base_sphere(0.5, [6, 4]))
            .unwrap()
            + 1;
        settings
            .set_mesh_levels(2, &[level], &[0.05], &[Switch::Error], &[0], 0b10 << 16)
            .unwrap();
        start(settings);
        let ball = world.objects[2];
        world
            .scene
            .apply_commands(&[Command::set_draw_range(ball, 0.0, 20.0)], world.frame)
            .unwrap();
        let mut switching = Self {
            world,
            mock,
            builds: HashMap::new(),
            late: HashSet::new(),
        };
        switching.frame(true);
        switching.frame(true);
        switching.late.clear();
        switching
    }

    /// Records a frame, and returns what it draws with. On WebGPU a frame records a draw again only
    /// where `structure_changed` or a switch makes it.
    fn frame(&mut self, structure_changed: bool) -> Drawn {
        let (mut drawn, mut draws) = (HashSet::new(), 0);
        for (op, o) in self.world.step(&mut self.mock, structure_changed) {
            match op {
                Op::CreateRenderPipeline => {
                    self.builds.insert(o[0], o[2]);
                    self.late.insert(o[0]);
                }
                Op::SetPipeline => {
                    let build = self.builds[&o[0]];
                    assert!(
                        self.world.pipelines_built == u32::MAX || !self.late.contains(&o[0]),
                        "a draw with a late build of permutation {build:#x}"
                    );
                    drawn.insert(build);
                }
                Op::DrawIndexed | Op::DrawIndexedIndirect => draws += 1,
                _ => {}
            }
        }
        (drawn, draws)
    }

    /// Changes the settings, and draws frames while no build gets ready.
    fn wait(&mut self, change: Change) -> Drawn {
        if self.world.pipelines_built == u32::MAX {
            self.world.pipelines_built = self.world.frame - 1;
        }
        change(self.world.renderer.settings_mut());
        self.frame(false);
        self.frame(false);
        self.frame(true)
    }

    /// Draws frames after the thread that draws finished every build.
    fn arrive(&mut self) -> Drawn {
        self.world.pipelines_built = u32::MAX;
        self.late.clear();
        self.frame(false);
        self.frame(false);
        self.frame(true)
    }
}

/// Levels whose measured switches do not fade, and whose distance bands do not either.
const CRISP: LevelQuality = LevelQuality {
    threshold: 1.0,
    shadow_threshold: 0.0,
    card_pixels: 0.0,
    distance_bands: false,
    governed: false,
};

/// Each setting's change, and its way back.
const CHANGES: [(&str, Change, Change); 6] = [
    (
        "the depth prepass",
        |settings| settings.set_depth_prepass(true),
        |settings| settings.set_depth_prepass(false),
    ),
    (
        "contact shadows",
        |settings| settings.set_contact_steps(8),
        |settings| settings.set_contact_steps(0),
    ),
    (
        "ambient occlusion",
        |settings| settings.set_ao_scale(0.5),
        |settings| settings.set_ao_scale(0.0),
    ),
    (
        "bounce light",
        |settings| settings.set_bounce_rays(4),
        |settings| settings.set_bounce_rays(0),
    ),
    (
        "distance bands",
        |settings| {
            settings.set_level_quality(LevelQuality {
                distance_bands: true,
                ..CRISP
            });
        },
        |settings| settings.set_level_quality(CRISP),
    ),
    (
        "measured levels",
        |settings| {
            settings.set_level_quality(LevelQuality {
                threshold: 4.0,
                governed: true,
                ..CRISP
            });
        },
        |settings| settings.set_level_quality(CRISP),
    ),
];

fn webgl2() -> World<CpuCulledRenderer> {
    World::build(CpuCulledRenderer::new(CpuCulledConfig::default()))
}

fn objects_keep_drawing_while_a_setting_switches<B: FrameBuilder>(world: impl Fn() -> World<B>) {
    for (name, on, off) in CHANGES {
        println!("{name}");
        let plain = Switching::new(world()).wait(|_| {});

        // On: the old picture stays until the builds arrive, and the new one then comes whole.
        let mut switching = Switching::new(world());
        assert_eq!(switching.wait(on), plain, "{name}: waits");
        assert!(!switching.late.is_empty(), "{name}: asks for its builds");
        let changed = switching.arrive();
        assert_ne!(changed, plain, "{name}: draws");

        // Off again, and back on: the builds are there.
        assert_eq!(switching.wait(off), plain, "{name}: off");
        assert_eq!(switching.wait(on), changed, "{name}: on again");

        // Two changes during one wait end on the last one.
        let mut switching = Switching::new(world());
        switching.wait(on);
        assert_eq!(switching.wait(off), plain);
        assert_eq!(switching.arrive(), plain, "{name}: taken back");

        // A setting that is on from the first frame keeps its picture while the plain builds are
        // late.
        let mut switching = Switching::with(world(), on);
        let started = switching.wait(|_| {});
        assert_eq!(started, changed, "{name}: on from the start");
        // The plain builds of a fade draw beside it, so it turns off at once.
        let waiting = switching.wait(off);
        assert!(
            waiting == started || waiting == plain,
            "{name}: waits to turn off, {waiting:?}"
        );
        assert_eq!(switching.arrive(), plain, "{name}: turned off");
    }
}

#[test]
fn objects_keep_drawing_while_a_setting_switches_on_webgpu() {
    objects_keep_drawing_while_a_setting_switches(World::new);
}

#[test]
fn objects_keep_drawing_while_a_setting_switches_on_webgl2() {
    objects_keep_drawing_while_a_setting_switches(webgl2);
}
