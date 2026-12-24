//! A setting that changes in play and swaps the objects' shader builds: each object keeps drawing
//! with the build that it has until the new one is ready, on both frame builders. The thread that
//! draws finishes no build from the change on, as while a shader file still loads.

mod common;

use std::collections::{HashMap, HashSet};

use common::World;
use null3d_gpu::drawlist::{Op, permutation, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{FrameBuilder, SceneSettings};

/// The template and the permutation of a pipeline.
type Build = (u32, u32);

/// A world, and the pipelines that its frames created.
struct Switching<B: FrameBuilder> {
    world: World<B>,
    mock: MockBackend,
    builds: HashMap<u32, Build>,
    /// The pipelines that no thread has built yet.
    late: HashSet<u32>,
}

impl<B: FrameBuilder> Switching<B> {
    /// A world with a wall in relief under a sun that casts shadows, whose settings `start` changes
    /// before the first frame.
    fn new(mut world: World<B>, start: fn(&mut SceneSettings)) -> Self {
        let mut mock = MockBackend::default();
        world.add_parallax(4);
        world.cast_sun_shadows(1);
        world.arrive(&mut mock, 2, 4);
        start(world.renderer.settings_mut());
        let mut switching = Self {
            world,
            mock,
            builds: HashMap::new(),
            late: HashSet::new(),
        };
        switching.frame(true);
        switching.frame(false);
        switching.late.clear();
        switching
    }

    /// Records a frame, and returns the builds that it draws with. On WebGPU a frame records a draw
    /// again only where `structure_changed` or a switch makes it.
    fn frame(&mut self, structure_changed: bool) -> HashSet<Build> {
        let mut drawn = HashSet::new();
        for (op, o) in self.world.step(&mut self.mock, structure_changed) {
            match op {
                Op::CreateRenderPipeline => {
                    self.builds.insert(o[0], (o[1], o[2]));
                    self.late.insert(o[0]);
                }
                Op::SetPipeline => {
                    let build = self.builds[&o[0]];
                    assert!(
                        self.world.pipelines_built == u32::MAX || !self.late.contains(&o[0]),
                        "a draw with a late build: template {}, permutation {:#x}",
                        build.0,
                        build.1
                    );
                    drawn.insert(build);
                }
                _ => {}
            }
        }
        drawn
    }

    /// Changes the settings, and draws frames while no build gets ready.
    fn wait(&mut self, change: fn(&mut SceneSettings)) -> HashSet<Build> {
        if self.world.pipelines_built == u32::MAX {
            self.world.pipelines_built = self.world.frame - 1;
        }
        change(self.world.renderer.settings_mut());
        self.frame(false);
        self.frame(false);
        self.frame(true)
    }

    /// Draws frames after the thread that draws finished every build.
    fn arrive(&mut self) -> HashSet<Build> {
        self.world.pipelines_built = u32::MAX;
        self.late.clear();
        self.frame(false);
        self.frame(false);
        self.frame(true)
    }
}

/// True when a wall draws with its relief.
fn relief(drawn: &HashSet<Build>) -> bool {
    drawn.iter().any(|&(of, bits)| {
        of == template::INSTANCED_STANDARD_MAPS && bits & permutation::PARALLAX != 0
    })
}

fn webgl2() -> World<CpuCulledRenderer> {
    World::build(CpuCulledRenderer::new(CpuCulledConfig::default()))
}

fn a_wall_keeps_drawing_while_parallax_switches<B: FrameBuilder>(world: impl Fn() -> World<B>) {
    let off = |settings: &mut SceneSettings| settings.set_parallax(false);
    let on = |settings: &mut SceneSettings| settings.set_parallax(true);
    for (start, change, before) in [
        (
            on as fn(&mut SceneSettings),
            off as fn(&mut SceneSettings),
            true,
        ),
        (off, on, false),
    ] {
        let mut switching = Switching::new(world(), start);
        assert_eq!(relief(&switching.wait(change)), before, "the old build");
        assert!(!switching.late.is_empty(), "the new builds are asked for");
        assert_eq!(relief(&switching.arrive()), !before, "the new build");
        assert!(switching.late.is_empty(), "no build comes after the switch");

        // Two changes during one wait end on the last one.
        let mut switching = Switching::new(world(), start);
        switching.wait(change);
        assert_eq!(relief(&switching.wait(start)), before);
        assert_eq!(relief(&switching.arrive()), before, "back again");
        assert_eq!(relief(&switching.wait(change)), !before, "built by now");
    }
}

#[test]
fn a_wall_keeps_drawing_while_parallax_switches_on_webgpu() {
    a_wall_keeps_drawing_while_parallax_switches(World::new);
}

#[test]
fn a_wall_keeps_drawing_while_parallax_switches_on_webgl2() {
    a_wall_keeps_drawing_while_parallax_switches(webgl2);
}
