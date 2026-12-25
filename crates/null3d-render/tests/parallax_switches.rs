//! A setting that changes in play and swaps the objects' shader builds: each object keeps drawing
//! with the build that it has until the new one is ready, on both frame builders. The thread that
//! draws finishes no build from the change on, as while a shader file still loads.

mod common;

use std::collections::{HashMap, HashSet};

use common::World;
use null3d_gpu::drawlist::{Op, format, permutation, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::ao::Ao;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{FrameBuilder, SceneSettings};
use null3d_render::materials::feature;
use null3d_render::output::{Antialias, SceneColor};

/// The template and the permutation of a pipeline.
type Build = (u32, u32);

/// A world, and the pipelines that its frames created.
struct Switching<B: FrameBuilder> {
    world: World<B>,
    mock: MockBackend,
    builds: HashMap<u32, Build>,
    /// The pipelines that no thread has built yet.
    late: HashSet<u32>,
    /// The pipelines whose shader file did not load.
    lost: HashSet<u32>,
}

impl<B: FrameBuilder> Switching<B> {
    /// A world with a wall in relief under a sun that casts shadows, whose settings `start` changes
    /// before the first frame.
    fn new(mut world: World<B>, start: fn(&mut SceneSettings)) -> Self {
        world.add_parallax(4);
        Self::started(world, start)
    }

    /// As `new`, with the objects that `world` holds.
    fn started(mut world: World<B>, start: fn(&mut SceneSettings)) -> Self {
        let mut mock = MockBackend::default();
        world.cast_sun_shadows(1);
        world.arrive(&mut mock, 2, 4);
        start(world.renderer.settings_mut());
        let mut switching = Self {
            world,
            mock,
            builds: HashMap::new(),
            late: HashSet::new(),
            lost: HashSet::new(),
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
                        [0, u32::MAX].contains(&self.world.pipelines_built)
                            || !self.late.contains(&o[0]),
                        "a draw with a late build: template {}, permutation {:#x}",
                        build.0,
                        build.1
                    );
                    assert!(
                        !self.lost.contains(&o[0]),
                        "a draw with a lost build: template {}, permutation {:#x}",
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

    /// Changes the settings, and draws a frame of the same objects that finds every build of before
    /// it ready.
    fn built(&mut self, change: fn(&mut SceneSettings)) -> HashSet<Build> {
        self.world.pipelines_built = self.world.frame - 1;
        self.late.clear();
        change(self.world.renderer.settings_mut());
        self.frame(false)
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

/// Ambient occlusion goes off, and comes back in the frame that brings the builds with relief. The
/// builds that it left hold no relief, so the wall waits for new ones.
fn a_setting_comes_back_as_relief_comes_on<B: FrameBuilder>(mut world: World<B>) {
    let on = |settings: &mut SceneSettings| settings.set_ao_scale(0.5);
    let off = |settings: &mut SceneSettings| settings.set_ao_scale(0.0);
    world.renderer.set_canvas_output(
        SceneColor::from_format(format::RGBA16_FLOAT),
        Antialias::Fxaa,
    );
    let mut switching = Switching::new(world, |settings| {
        settings.set_parallax(false);
        settings.set_ao(Some(Ao::default()));
        settings.set_ao_scale(0.5);
    });
    let started = switching.arrive();
    for _ in 0..3 {
        switching.built(off);
    }
    assert_eq!(switching.built(on), started, "back at once");
    for _ in 0..3 {
        switching.built(off);
    }

    let settings = switching.world.renderer.settings_mut();
    settings.set_parallax(true);
    switching.frame(false);
    switching.frame(false);
    assert!(!switching.late.is_empty(), "relief asks for its builds");
    switching.built(on);
    switching.frame(false);
    switching.frame(false);
    assert!(relief(&switching.arrive()), "relief comes on");
}

#[test]
fn a_setting_comes_back_as_relief_comes_on_on_webgpu() {
    a_setting_comes_back_as_relief_comes_on(World::new());
}

#[test]
fn a_setting_comes_back_as_relief_comes_on_on_webgl2() {
    a_setting_comes_back_as_relief_comes_on(webgl2());
}

/// Turns parallax on in a scene whose material moves its vertices by a displacement map and asks for
/// no parallax. The builds with parallax come in shader files of their own, which nothing would draw
/// with.
fn displacement_alone_asks_for_no_parallax<B: FrameBuilder>(mut world: World<B>) {
    world.add_displaced(4, 0);
    let mut switching = Switching::started(world, |settings| settings.set_parallax(false));
    let on = |settings: &mut SceneSettings| settings.set_parallax(true);
    let drawn = switching.wait(on);
    assert!(
        drawn
            .iter()
            .any(|&(_, bits)| bits & permutation::DISPLACEMENT != 0),
        "the wall draws its displacement"
    );
    assert!(!relief(&drawn) && !relief(&switching.arrive()));
    assert!(
        !switching
            .builds
            .values()
            .any(|&(_, bits)| bits & permutation::PARALLAX != 0),
        "a build with parallax was asked for"
    );
}

/// Turns parallax on in a scene of a wall in relief beside walls of displacement alone, whose other
/// features take builds of their own. Only the wall in relief takes a build with parallax.
fn each_material_gets_the_parallax_that_it_asks_for<B: FrameBuilder>(mut world: World<B>) {
    world.add_parallax(4);
    for own in [feature::ALPHA_MASK, feature::TRANSLUCENCY] {
        world.add_displaced(4, own);
    }
    let mut switching = Switching::started(world, |settings| settings.set_parallax(false));
    switching.wait(|settings| settings.set_parallax(true));
    assert!(relief(&switching.arrive()));
    let others = permutation::ALPHA_MASK | permutation::TRANSLUCENCY;
    let builds: Vec<u32> = switching.builds.values().map(|&(_, bits)| bits).collect();
    for own in [permutation::ALPHA_MASK, permutation::TRANSLUCENCY] {
        assert!(
            builds
                .iter()
                .any(|bits| bits & own != 0 && bits & permutation::DISPLACEMENT != 0),
            "a wall draws with {own:#x}"
        );
    }
    assert!(
        !builds
            .iter()
            .any(|bits| bits & permutation::PARALLAX != 0 && bits & others != 0),
        "a build with parallax that nothing draws with"
    );
}

/// Whether the walls without a clear coat draw their relief, and those with one. A pass may leave out
/// a material's mask, but every pass that shades a wall keeps its coat. The shadow maps' builds have
/// neither, so they do not count.
fn reliefs(drawn: &HashSet<Build>) -> [HashSet<bool>; 2] {
    [false, true].map(|coated| {
        (drawn.iter())
            .filter(|&&(of, bits)| {
                of == template::INSTANCED_STANDARD_MAPS
                    && bits & permutation::DISPLACEMENT != 0
                    && bits & permutation::CASTER == 0
                    && (bits & permutation::COAT_SHEEN != 0) == coated
            })
            .map(|(_, bits)| bits & permutation::PARALLAX != 0)
            .collect()
    })
}

/// Parallax goes on, or off, while the new build of the one coated wall never loads. The change comes
/// for every other wall, and that one keeps drawing the way it did. A new device loads its files
/// again, so its first frame draws that wall as the others.
fn parallax_switches_past_one_wall_with_a_lost_build<B: FrameBuilder>(
    world: impl Fn() -> World<B>,
) {
    let off = |settings: &mut SceneSettings| settings.set_parallax(false);
    let on = |settings: &mut SceneSettings| settings.set_parallax(true);
    let all = |relief: bool| HashSet::from([relief]);
    for (start, change, wanted) in [
        (
            off as fn(&mut SceneSettings),
            on as fn(&mut SceneSettings),
            true,
        ),
        (on, off, false),
    ] {
        let mut world = world();
        world.add_parallax(4);
        world.add_displaced(4, feature::PARALLAX | feature::COAT_SHEEN);
        let mut switching = Switching::started(world, start);
        let waiting = switching.wait(change);
        assert_eq!(reliefs(&waiting), [all(!wanted), all(!wanted)], "waits");
        let lost: Vec<u32> = (switching.late.iter().copied())
            .filter(|id| reliefs(&HashSet::from([switching.builds[id]]))[1] == all(wanted))
            .collect();
        assert!(!lost.is_empty(), "asks for the coated wall's build");
        for &id in &lost {
            switching.world.renderer.pipeline_lost(id);
            switching.lost.insert(id);
        }
        assert_eq!(reliefs(&switching.arrive()), [all(wanted), all(!wanted)]);

        switching.world.renderer.reset_gpu();
        switching.mock = MockBackend::default();
        switching.world.arrive(&mut switching.mock, 4, 4);
        switching.lost.clear();
        switching.world.pipelines_built = 0;
        let anew = switching.frame(true);
        assert_eq!(reliefs(&anew), [all(wanted), all(wanted)], "a new device");
    }
}

#[test]
fn parallax_switches_past_one_wall_with_a_lost_build_on_webgpu() {
    parallax_switches_past_one_wall_with_a_lost_build(World::new);
}

#[test]
fn parallax_switches_past_one_wall_with_a_lost_build_on_webgl2() {
    parallax_switches_past_one_wall_with_a_lost_build(webgl2);
}

#[test]
fn each_material_gets_the_parallax_that_it_asks_for_on_webgpu() {
    each_material_gets_the_parallax_that_it_asks_for(World::new());
}

#[test]
fn each_material_gets_the_parallax_that_it_asks_for_on_webgl2() {
    each_material_gets_the_parallax_that_it_asks_for(webgl2());
}

#[test]
fn displacement_alone_asks_for_no_parallax_on_webgpu() {
    displacement_alone_asks_for_no_parallax(World::new());
}

#[test]
fn displacement_alone_asks_for_no_parallax_on_webgl2() {
    displacement_alone_asks_for_no_parallax(webgl2());
}

#[test]
fn a_wall_keeps_drawing_while_parallax_switches_on_webgpu() {
    a_wall_keeps_drawing_while_parallax_switches(World::new);
}

#[test]
fn a_wall_keeps_drawing_while_parallax_switches_on_webgl2() {
    a_wall_keeps_drawing_while_parallax_switches(webgl2);
}
