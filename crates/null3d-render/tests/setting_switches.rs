//! A quality setting that changes in play and swaps the objects' shader builds: each object keeps
//! drawing with the build that it has until the new one is ready, on both frame builders. The
//! thread that draws finishes no build from the change on, as while a shader file still loads.

mod common;

use std::collections::{HashMap, HashSet};

use common::{Rng, World, base_sphere, sun_shadow};
use null3d_core::handle::Handle;
use null3d_core::levels::Switch;
use null3d_core::lights::kind;
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{Op, format, permutation, sizes, state_flags, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::ao::Ao;
use null3d_render::cloud_shadow::CloudShadows;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{FrameBuilder, LevelQuality, SceneSettings};
use null3d_render::gpu_driven::RendererConfig;
use null3d_render::materials::{Shading, feature};
use null3d_render::motion_blur::MotionBlur;
use null3d_render::output::{Antialias, SceneColor};
use null3d_render::pipelines::BuildsAhead;
use null3d_render::ssr::Ssr;

/// The templates that draw the world's meshes for the camera.
const MESH_TEMPLATES: [u32; 3] = [
    template::INSTANCED_LIT,
    template::INSTANCED_UNLIT,
    template::SHADOW_DEPTH,
];

type Change = fn(&mut SceneSettings);

/// A world, and the pipelines that its frames created.
struct Switching<B: FrameBuilder> {
    world: World<B>,
    mock: MockBackend,
    /// The permutation of each pipeline.
    builds: HashMap<u32, u32>,
    /// The template and the permutation of each pipeline, which name its shader's build.
    kinds: HashMap<u32, (u32, u32)>,
    /// The pipelines that draw meshes, and not the whole screen.
    meshes: HashSet<u32>,
    /// The pipelines that no thread has built yet.
    late: HashSet<u32>,
    /// The frame that finds each late pipeline built, where [`Self::play`] gives builds a time.
    ready_at: HashMap<u32, u32>,
    /// The pipelines whose shader file did not load.
    lost: HashSet<u32>,
    /// The render and compute pipelines that only frames building ahead created, by their creation's
    /// command.
    ahead: HashSet<(bool, u32)>,
    /// Those of them that the thread that draws holds, as builds ahead stall: they never build until
    /// a frame of the scene creates them again.
    held: HashSet<(bool, u32)>,
    /// True where a caster may ask for a draw before its build is ready: its shadow then comes later
    /// than the objects.
    late_shadows: bool,
    /// The permutations of the last frame's lit objects.
    lit: HashSet<u32>,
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
            kinds: HashMap::new(),
            meshes: HashSet::new(),
            late: HashSet::new(),
            ready_at: HashMap::new(),
            lost: HashSet::new(),
            ahead: HashSet::new(),
            held: HashSet::new(),
            late_shadows: false,
            lit: HashSet::new(),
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
        let builds = self.world.renderer.settings().builds_ahead();
        self.lit.clear();
        for (op, o) in self.world.step(&mut self.mock, structure_changed) {
            // A second creation keeps a pipeline that is built already.
            let mut keeps = false;
            if let Op::CreateRenderPipeline | Op::CreateComputePipeline = op {
                let pipeline = (op == Op::CreateComputePipeline, o[0]);
                keeps = self.ahead.contains(&pipeline)
                    && !self.held.contains(&pipeline)
                    && !self.late.contains(&o[0]);
                if builds.ahead {
                    self.ahead.insert(pipeline);
                    if builds.stalled {
                        self.held.insert(pipeline);
                    }
                } else {
                    self.ahead.remove(&pipeline);
                    self.held.remove(&pipeline);
                }
            }
            match op {
                Op::CreateRenderPipeline => {
                    self.builds.insert(o[0], o[2]);
                    self.kinds.insert(o[0], (o[1], o[2]));
                    if !keeps && !self.held.contains(&(false, o[0])) {
                        self.late.insert(o[0]);
                    }
                    if MESH_TEMPLATES.contains(&o[1]) {
                        self.meshes.insert(o[0]);
                    }
                }
                Op::SetPipeline | Op::SetComputePipeline if builds.ahead => {}
                Op::SetComputePipeline => {
                    assert!(!self.held.contains(&(true, o[0])), "a held dispatch");
                }
                Op::SetPipeline => {
                    let build = self.builds[&o[0]];
                    if self.late_shadows && build & permutation::CASTER_OFFSET != 0 {
                        continue;
                    }
                    assert!(
                        [0, u32::MAX].contains(&self.world.pipelines_built)
                            || !self.late.contains(&o[0]),
                        "a draw with a late build of permutation {build:#x}"
                    );
                    assert!(
                        !self.held.contains(&(false, o[0])),
                        "a draw with a held build of permutation {build:#x}"
                    );
                    assert!(
                        !self.lost.contains(&o[0]),
                        "a draw with a lost build of permutation {build:#x}"
                    );
                    drawn.insert(build);
                    if self.kinds[&o[0]].0 == template::INSTANCED_LIT {
                        self.lit.insert(build);
                    }
                }
                Op::DrawIndexed | Op::DrawIndexedIndirect => draws += 1,
                _ => {}
            }
        }
        (drawn, draws)
    }

    /// Records a frame that builds ahead what the scene needs with `change`, and draws nothing.
    /// `back` takes the change back.
    fn build_ahead(&mut self, change: Change, back: Change, stalled: bool) {
        change(self.world.renderer.settings_mut());
        self.frame_ahead(false, stalled);
        back(self.world.renderer.settings_mut());
    }

    /// Records a frame that builds ahead what the scene needs, and draws nothing.
    fn frame_ahead(&mut self, structure_changed: bool, stalled: bool) {
        let builds = |ahead| BuildsAhead { ahead, stalled };
        (self.world.renderer.settings_mut()).set_builds_ahead(builds(true));
        self.world.draws = false;
        self.frame(structure_changed);
        self.world.draws = true;
        (self.world.renderer.settings_mut()).set_builds_ahead(builds(false));
    }

    /// Finds the builds ahead stalled: the thread that draws holds each one that has not started, as
    /// one whose shader file still loads, which `waits` picks.
    fn stall(&mut self, mut waits: impl FnMut() -> bool) {
        for &(compute, id) in &self.ahead {
            if compute || (self.late.contains(&id) && waits()) {
                self.late.remove(&id);
                self.ready_at.remove(&id);
                self.held.insert((compute, id));
            }
        }
        (self.world.renderer.settings_mut()).set_builds_ahead(BuildsAhead {
            ahead: false,
            stalled: true,
        });
    }

    /// Whether the last frame's lit objects drew with builds that hold the permutation `bit`: those
    /// without a cut-out surface, and those with one.
    fn takes(&self, bit: u32) -> [HashSet<bool>; 2] {
        [false, true].map(|cut| {
            (self.lit.iter())
                .filter(|&build| (build & permutation::ALPHA_MASK != 0) == cut)
                .map(|build| build & bit != 0)
                .collect()
        })
    }

    /// Whether the last frame's lit objects drew with builds that read the shadow maps.
    fn shadowed(&self) -> HashSet<bool> {
        (self.lit.iter())
            .map(|build| build & permutation::RECEIVE_SHADOWS != 0)
            .collect()
    }

    /// Checks that the last frame drew its lit objects, each with a build that reads the shadow maps
    /// where `shadows`, and with one that does not elsewhere.
    fn assert_shadows(&self, shadows: bool, when: &str) {
        assert_eq!(self.shadowed(), HashSet::from([shadows]), "{when}");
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

    /// Draws a frame of the same objects, which finds every build so far ready.
    fn built(&mut self) -> Drawn {
        self.world.pipelines_built = self.world.frame - 1;
        self.late.clear();
        self.frame(false)
    }

    /// As [`Self::arrive`], where the files of the late builds of meshes that `gone` names did not
    /// load. Their next builds may be lost as well, until none that is new draws.
    fn lose(&mut self, gone: impl Fn(u32) -> bool) -> Drawn {
        for _ in 0..4 {
            let builds = &self.builds;
            let lost: Vec<u32> = (self.late.intersection(&self.meshes).copied())
                .filter(|id| gone(builds[id]))
                .collect();
            for id in lost {
                self.world.renderer.pipeline_lost(id);
                self.lost.insert(id);
            }
            self.late.clear();
            self.world.pipelines_built = self.world.frame - 1;
            self.frame(false);
        }
        self.arrive()
    }

    /// Records a frame while each pipeline takes a random time to build. As in the engine, the
    /// thread that draws reports a frame as built only while it builds nothing.
    fn play(&mut self, rng: &mut Rng, structure_changed: bool) -> Drawn {
        let now = self.world.frame;
        self.ready_at.retain(|_, at| *at > now);
        self.late.retain(|id| self.ready_at.contains_key(id));
        if self.late.is_empty() {
            self.world.pipelines_built = now - 1;
        }
        let drawn = self.frame(structure_changed);
        for &id in &self.late {
            (self.ready_at.entry(id)).or_insert_with(|| now + 1 + rng.range(0.0, 12.0) as u32);
        }
        drawn
    }
}

/// Levels whose measured switches do not fade, and whose distance bands do not either.
const CRISP: LevelQuality = LevelQuality {
    threshold: 1.0,
    shadow_threshold: 0.0,
    card_pixels: 0.0,
    card_ratio: 1.0,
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

/// The pipelines that would shade a lit surface that writes neither color nor depth. The camera
/// draws no such surface, so none is ever built.
fn invisible(commands: &[(Op, Vec<u32>)]) -> usize {
    let nothing = state_flags::NO_COLOR_WRITE | state_flags::NO_DEPTH_WRITE;
    commands
        .iter()
        .filter(|(op, o)| {
            *op == Op::CreateRenderPipeline
                && o[1] == template::INSTANCED_LIT
                && o[6] & nothing == nothing
        })
        .count()
}

fn a_switch_asks_for_no_build_of_an_object_that_only_casts<B: FrameBuilder>(
    world: impl Fn() -> World<B>,
) {
    for (name, on, _) in CHANGES {
        let mut world = world();
        let table = world.renderer.settings_mut().materials_mut();
        let material = table.create(Shading::Lit, feature::ONLY_CASTS, [1.0; 4]);
        let commands = [Command::set_material(
            world.objects[0],
            material.unwrap() + 1,
        )];
        world.scene.apply_commands(&commands, world.frame).unwrap();
        let mut switching = Switching::new(world);
        switching.world.pipelines_built = switching.world.frame - 1;
        on(switching.world.renderer.settings_mut());
        for _ in 0..3 {
            let commands = switching.world.step(&mut switching.mock, true);
            assert_eq!(invisible(&commands), 0, "{name}");
        }
    }
}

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

/// The world of [`Switching::with`], where every object receives shadows, so each shows whether it
/// draws with them.
fn receiving_shadows<B: FrameBuilder>(mut world: World<B>, start: Change) -> Switching<B> {
    let receives = flags::RECEIVE_SHADOWS;
    set_flags(&mut world, receives, receives);
    let batch = world.batch;
    world.batches.get_mut(batch).unwrap().set_shadows(receives);
    let mut switching = Switching::with(world, start);
    switching.late_shadows = true;
    switching
}

/// The sun's shadows go off and come on during play. The objects keep their builds until the ones
/// of the other way are ready, and no draw uses a late one.
fn objects_keep_drawing_while_the_sun_s_shadows_switch<B: FrameBuilder>(
    world: impl Fn() -> World<B>,
) {
    let off: Change = |settings| settings.set_sun_shadow(None);
    let on: Change = |settings| settings.set_sun_shadow(Some(sun_shadow(1)));
    for (first, change, before) in [(on, off, true), (off, on, false)] {
        let mut switching = receiving_shadows(world(), first);
        switching.wait(change);
        switching.assert_shadows(before, "the old build");
        assert!(!switching.late.is_empty(), "the new builds are asked for");
        switching.arrive();
        switching.assert_shadows(!before, "the new build");

        // Two changes during one wait end on the last one.
        let mut switching = receiving_shadows(world(), first);
        switching.wait(change);
        switching.wait(first);
        switching.assert_shadows(before, "taken back");
        switching.arrive();
        switching.assert_shadows(before, "still taken back");
        switching.wait(change);
        switching.assert_shadows(!before, "built by now");
    }
}

#[test]
fn objects_keep_drawing_while_the_sun_s_shadows_switch_on_webgpu() {
    objects_keep_drawing_while_the_sun_s_shadows_switch(World::new);
}

#[test]
fn objects_keep_drawing_while_the_sun_s_shadows_switch_on_webgl2() {
    objects_keep_drawing_while_the_sun_s_shadows_switch(webgl2);
}

/// How the one object with a cut-out surface stands in the scene when the sun's shadows come on.
#[derive(Clone, Copy, Debug, PartialEq)]
enum CutOut {
    /// It receives shadows, and its new build never loads.
    Lost,
    /// It has left the scene.
    Removed,
    /// It receives no shadows.
    Unshadowed,
}

/// The sun's shadows come on for every object that can draw with them. The change asks for the
/// builds that the scene draws with, and no other: none of an object that has left or that receives
/// no shadows. An object whose new build never loads stays on the screen as it was.
fn the_sun_s_shadows_come_on_past_one_object<B: FrameBuilder>(world: impl Fn() -> World<B>) {
    let off: Change = |settings| settings.set_sun_shadow(None);
    let on: Change = |settings| settings.set_sun_shadow(Some(sun_shadow(1)));
    let cut = |build: u32| build & permutation::ALPHA_MASK != 0;
    let shadowed = |build: u32| build & permutation::RECEIVE_SHADOWS != 0;
    for case in [CutOut::Lost, CutOut::Removed, CutOut::Unshadowed] {
        let mut world = world();
        let table = world.renderer.settings_mut().materials_mut();
        let material = table.create(Shading::Lit, feature::ALPHA_MASK, [1.0; 4]);
        let object = world.objects[0];
        let commands = [Command::set_material(object, material.unwrap() + 1)];
        world.scene.apply_commands(&commands, world.frame).unwrap();
        let mut switching = receiving_shadows(world, off);
        let world = &mut switching.world;
        let command = match case {
            CutOut::Lost => None,
            CutOut::Removed => Some(Command::destroy(object)),
            CutOut::Unshadowed => Some(Command::set_flags(object, flags::RECEIVE_SHADOWS, 0)),
        };
        world
            .scene
            .apply_commands(command.as_slice(), world.frame)
            .unwrap();
        let before = switching.frame(true);
        switching.wait(on);
        switching.assert_shadows(false, "waits");
        let of_cut: Vec<u32> = (switching.late.iter().copied())
            .filter(|id| {
                let (template, build) = switching.kinds[id];
                template == template::INSTANCED_LIT && cut(build) && shadowed(build)
            })
            .collect();
        assert_eq!(!of_cut.is_empty(), case == CutOut::Lost, "{case:?}");
        for &id in &of_cut {
            switching.world.renderer.pipeline_lost(id);
            switching.lost.insert(id);
        }
        let (builds, draws) = switching.arrive();
        assert!(draws >= before.1, "{case:?}: every object still draws");
        // The shadowed builds draw, beside the plain one of the cut-out object alone.
        let mixed = case != CutOut::Removed;
        assert_eq!(
            switching.shadowed(),
            if mixed {
                HashSet::from([true, false])
            } else {
                HashSet::from([true])
            },
            "{case:?}"
        );
        assert_eq!(
            builds.iter().any(|&build| cut(build) && !shadowed(build)),
            mixed,
            "{case:?}: the cut-out object draws as before"
        );
        // The way back needs no wait, and ends with no shadow at all.
        switching.wait(off);
        switching.assert_shadows(false, "off again");
    }
}

/// The sun's shadows come on in a scene where no object receives them. No object draws with a
/// shadowed build, so the change asks for none, and the objects draw as before.
fn the_sun_s_shadows_ask_for_no_build_that_nothing_draws_with<B: FrameBuilder>(world: World<B>) {
    let mut switching = Switching::with(world, |settings| settings.set_sun_shadow(None));
    set_flags(&mut switching.world, flags::RECEIVE_SHADOWS, 0);
    let batch = switching.world.batch;
    switching
        .world
        .batches
        .get_mut(batch)
        .unwrap()
        .set_shadows(0);
    switching.late_shadows = true;
    switching.frame(true);
    switching.wait(|settings| settings.set_sun_shadow(Some(sun_shadow(1))));
    switching.arrive();
    let shadowed = (switching.kinds.values())
        .filter(|&&(template, build)| {
            template == template::INSTANCED_LIT && build & permutation::RECEIVE_SHADOWS != 0
        })
        .count();
    assert_eq!(shadowed, 0, "asks for builds that nothing draws with");
    switching.assert_shadows(false, "no object receives shadows");
}

#[test]
fn the_sun_s_shadows_ask_for_no_build_that_nothing_draws_with_on_webgpu() {
    the_sun_s_shadows_ask_for_no_build_that_nothing_draws_with(World::new());
}

#[test]
fn the_sun_s_shadows_ask_for_no_build_that_nothing_draws_with_on_webgl2() {
    the_sun_s_shadows_ask_for_no_build_that_nothing_draws_with(webgl2());
}

#[test]
fn the_sun_s_shadows_come_on_past_one_object_on_webgpu() {
    the_sun_s_shadows_come_on_past_one_object(World::new);
}

#[test]
fn the_sun_s_shadows_come_on_past_one_object_on_webgl2() {
    the_sun_s_shadows_come_on_past_one_object(webgl2);
}

/// A light that comes into a scene and gives the lit objects other builds.
struct Arrival<B: FrameBuilder> {
    name: &'static str,
    turn_on: fn(&mut World<B>),
    /// The permutation bit of the builds that take the light.
    bit: u32,
}

/// The lights whose builds a scene without them does not hold.
fn arrivals<B: FrameBuilder>() -> [Arrival<B>; 2] {
    [
        Arrival {
            name: "the clouds' shadows",
            turn_on: |world| {
                let settings = world.renderer.settings_mut();
                settings.set_cloud_shadows(Some(CloudShadows {
                    intensity: 1.0,
                    distance: 1000.0,
                    height: 1500.0,
                    own: None,
                }));
            },
            bit: permutation::RECEIVE_SHADOWS,
        },
        Arrival {
            name: "an area light",
            turn_on: |world| {
                world.add_light(kind::RECT, [0.0, 3.0, 0.0], 20.0);
                let tables = world.renderer.settings_mut().light_tables_mut();
                assert!(tables.area_texels_mut().is_some());
                tables.finish_area();
            },
            bit: permutation::AREA_LIGHTS,
        },
    ]
}

/// The clouds' shadows and an area light come into a scene while the new build of its one object
/// with a cut-out surface never loads. The change comes for every other object, and that one stays
/// on the screen as it was.
///
/// The page asks for a file that did not load once for each GPU device. So another object that
/// comes with the lost build draws as the first one, and a new device brings both to the change.
fn a_light_comes_on_past_one_object_with_a_lost_build<B: FrameBuilder>(
    world: impl Fn() -> World<B>,
) {
    for Arrival { name, turn_on, bit } in arrivals() {
        let mut world = world();
        let table = world.renderer.settings_mut().materials_mut();
        let cut_out = table.create(Shading::Lit, feature::ALPHA_MASK, [1.0; 4]);
        let cut_out = cut_out.unwrap() + 1;
        let commands = [Command::set_material(world.objects[0], cut_out)];
        world.scene.apply_commands(&commands, world.frame).unwrap();
        let mut switching = Switching::with(world, |settings| settings.set_sun_shadow(None));
        let all = |takes: bool| HashSet::from([takes]);
        let before = switching.frame(true);
        turn_on(&mut switching.world);
        switching.wait(|_| {});
        let lost: Vec<u32> = (switching.late.iter().copied())
            .filter(|id| {
                let (template, build) = switching.kinds[id];
                template == template::INSTANCED_LIT
                    && build & permutation::ALPHA_MASK != 0
                    && build & bit != 0
            })
            .collect();
        assert!(!lost.is_empty(), "{name}: asks for the cut-out build");
        for &id in &lost {
            switching.world.renderer.pipeline_lost(id);
            switching.lost.insert(id);
        }
        let after = switching.arrive();
        assert!(after.1 >= before.1, "{name}: every object still draws");
        assert_eq!(switching.takes(bit), [all(true), all(false)], "{name}");

        // The scene changes: another object comes with the same material.
        let world = &mut switching.world;
        let object = world.scene.reserve().unwrap();
        world.scene.set_local_radius(object, 0.9).unwrap();
        let commands = [
            Command::create(object, Handle::NONE, 1, flags::VISIBLE),
            Command::set_material(object, cut_out),
        ];
        world.scene.apply_commands(&commands, world.frame).unwrap();
        switching.frame(true);
        assert_eq!(switching.takes(bit), [all(true), all(false)], "{name}");

        // A new device loads its files again, so its first frame draws every object with the light.
        switching.world.renderer.reset_gpu();
        switching.mock = MockBackend::default();
        switching.lost.clear();
        switching.world.pipelines_built = 0;
        switching.frame(true);
        assert_eq!(switching.takes(bit), [all(true), all(true)], "{name}");
    }
}

#[test]
fn a_light_comes_on_past_one_object_with_a_lost_build_on_webgpu() {
    a_light_comes_on_past_one_object_with_a_lost_build(World::new);
}

#[test]
fn a_light_comes_on_past_one_object_with_a_lost_build_on_webgl2() {
    a_light_comes_on_past_one_object_with_a_lost_build(webgl2);
}

/// Ambient occlusion goes off, and comes back in the frame that brings the builds of a new light. The
/// builds that it left were made without the light, so the objects wait for new ones.
fn a_setting_comes_back_as_a_light_comes_on<B: FrameBuilder>(world: impl Fn() -> World<B>) {
    let on: Change = |settings| settings.set_ao_scale(0.5);
    let off: Change = |settings| settings.set_ao_scale(0.0);
    for Arrival { name, turn_on, bit } in arrivals() {
        let mut switching = Switching::with(world(), |settings| {
            settings.set_sun_shadow(None);
            settings.set_ao_scale(0.5);
        });
        let (started, _) = switching.arrive();
        // With the same lights, the setting comes back in one frame.
        off(switching.world.renderer.settings_mut());
        for _ in 0..3 {
            switching.built();
        }
        on(switching.world.renderer.settings_mut());
        assert_eq!(switching.built().0, started, "{name}: back at once");
        off(switching.world.renderer.settings_mut());
        for _ in 0..3 {
            switching.built();
        }

        turn_on(&mut switching.world);
        switching.frame(false);
        switching.frame(false);
        assert!(!switching.late.is_empty(), "{name}: asks for its builds");
        on(switching.world.renderer.settings_mut());
        switching.built();
        switching.frame(false);
        switching.frame(false);
        switching.arrive();
        let all = HashSet::from([true]);
        assert_eq!(switching.takes(bit)[0], all, "{name}: comes on");
    }
}

#[test]
fn a_setting_comes_back_as_a_light_comes_on_on_webgpu() {
    a_setting_comes_back_as_a_light_comes_on(World::new);
}

#[test]
fn a_setting_comes_back_as_a_light_comes_on_on_webgl2() {
    a_setting_comes_back_as_a_light_comes_on(webgl2);
}

/// While the objects keep the builds that read the shadow maps, the shadows' uniform holds no
/// cascade, so the sun lights the objects in full from the frame that turns its shadows off.
fn the_sun_s_cascades_go_with_its_shadows<B: FrameBuilder>(world: World<B>) {
    let mut switching = receiving_shadows(world, |_| {});
    let world = &mut switching.world;
    world.pipelines_built = world.frame - 1;
    world.renderer.settings_mut().set_sun_shadow(None);
    let commands = world.step(&mut switching.mock, false);
    let writes = commands
        .iter()
        .filter(|(op, o)| {
            *op == Op::WriteBuffer && o[1] == 0 && o[3] == sizes::SHADOW_UNIFORM_BYTES
        })
        .count();
    assert_eq!(writes, 1);
}

#[test]
fn the_sun_s_cascades_go_with_its_shadows_on_webgpu() {
    the_sun_s_cascades_go_with_its_shadows(World::new());
}

#[test]
fn the_sun_s_cascades_go_with_its_shadows_on_webgl2() {
    the_sun_s_cascades_go_with_its_shadows(webgl2());
}

#[test]
fn objects_keep_drawing_while_a_setting_switches_on_webgpu() {
    objects_keep_drawing_while_a_setting_switches(World::new);
}

#[test]
fn objects_keep_drawing_while_a_setting_switches_on_webgl2() {
    objects_keep_drawing_while_a_setting_switches(webgl2);
}

/// Changes a flag of every object, which the next frame draws.
fn set_flags<B: FrameBuilder>(world: &mut World<B>, mask: u32, value: u32) {
    let commands: Vec<Command> = (world.objects.iter())
        .map(|&object| Command::set_flags(object, mask, value))
        .collect();
    world.scene.apply_commands(&commands, world.frame).unwrap();
}

/// A world whose objects cast shadows, move and reflect.
fn busy_world<B: FrameBuilder>(world: World<B>) -> Switching<B> {
    let mut switching = Switching::with(world, |settings| {
        settings.set_ssr(Some(Ssr::default()));
        settings.set_ssr_scale(0.0);
        settings.set_motion_blur(Some(MotionBlur::default()));
    });
    set_flags(
        &mut switching.world,
        flags::CAST_SHADOWS,
        flags::CAST_SHADOWS,
    );
    switching.frame(true);
    switching.late.clear();
    switching
}

fn every_build_arrives_before_a_draw_needs_it<B: FrameBuilder>(world: impl Fn() -> World<B>) {
    for seed in 1..=6 {
        let mut rng = Rng::new(seed);
        let mut switching = busy_world(world());
        let mut added: Vec<Handle> = Vec::new();
        let mut on = [false; CHANGES.len() + 1];
        for _ in 0..200 {
            if rng.chance(0.15) {
                let k = rng.range(0.0, on.len() as f32) as usize;
                on[k] = !on[k];
                let settings = switching.world.renderer.settings_mut();
                match CHANGES.get(k) {
                    Some((_, set, _)) if on[k] => set(settings),
                    Some((_, _, unset)) => unset(settings),
                    None => settings.set_ssr_scale(if on[k] { 0.5 } else { 0.0 }),
                }
            }
            let objects_change = rng.chance(0.1);
            if objects_change {
                let world = &mut switching.world;
                let commands = if added.len() > 3 {
                    vec![Command::destroy(added.remove(0))]
                } else {
                    let object = world.scene.reserve().unwrap();
                    world.scene.set_position(object, [1.0, 1.0, 0.0]).unwrap();
                    world.scene.set_local_radius(object, 0.9).unwrap();
                    added.push(object);
                    let shown = flags::VISIBLE | flags::CAST_SHADOWS;
                    vec![
                        Command::create(object, Handle::NONE, 1, shown),
                        Command::set_material(object, 1),
                    ]
                };
                world.scene.apply_commands(&commands, world.frame).unwrap();
            }
            switching.play(&mut rng, objects_change);
        }
    }
}

#[test]
fn every_build_arrives_before_a_draw_needs_it_on_webgpu() {
    every_build_arrives_before_a_draw_needs_it(|| {
        World::with_config(RendererConfig {
            gpu_occlusion: true,
            ..RendererConfig::default()
        })
    });
}

#[test]
fn every_build_arrives_before_a_draw_needs_it_on_webgl2() {
    every_build_arrives_before_a_draw_needs_it(webgl2);
}

/// A change swaps the builds of the scene pass alone. So the switch waits for no other pass, and an
/// object that starts to cast a shadow, move or hide others after a first change asks for nothing
/// when the change comes again.
fn no_other_pass_needs_builds_of_its_own_for_a_switch<B: FrameBuilder>(
    world: impl Fn() -> World<B>,
) {
    type Step<B> = fn(&mut Switching<B>);
    let passes: [(&str, Step<B>, Step<B>); 3] = [
        (
            "shadow casters",
            |_| {},
            |switching| {
                set_flags(
                    &mut switching.world,
                    flags::CAST_SHADOWS,
                    flags::CAST_SHADOWS,
                )
            },
        ),
        (
            "motion",
            |_| {},
            |switching| {
                let settings = switching.world.renderer.settings_mut();
                settings.set_motion_blur(Some(MotionBlur::default()));
            },
        ),
        (
            "occluders",
            |switching| {
                set_flags(
                    &mut switching.world,
                    flags::NOT_OCCLUDER,
                    flags::NOT_OCCLUDER,
                )
            },
            |switching| set_flags(&mut switching.world, flags::NOT_OCCLUDER, 0),
        ),
    ];
    for (pass, before, begin) in passes {
        for (name, on, off) in CHANGES {
            println!("{pass}, {name}");
            let mut switching = Switching::new(world());
            before(&mut switching);
            switching.frame(true);
            switching.wait(on);
            switching.arrive();
            switching.wait(off);
            switching.arrive();
            begin(&mut switching);
            switching.frame(true);
            switching.arrive();
            let asked = switching.builds.len();
            switching.wait(on);
            assert_eq!(switching.builds.len(), asked, "{pass}, {name}");
        }
    }
}

#[test]
fn no_other_pass_needs_builds_of_its_own_for_a_switch_on_webgpu() {
    no_other_pass_needs_builds_of_its_own_for_a_switch(|| {
        World::with_config(RendererConfig {
            gpu_occlusion: true,
            ..RendererConfig::default()
        })
    });
}

#[test]
fn no_other_pass_needs_builds_of_its_own_for_a_switch_on_webgl2() {
    no_other_pass_needs_builds_of_its_own_for_a_switch(webgl2);
}

fn the_first_skinned_object_waits_for_the_builds_of_a_switch<B: FrameBuilder>(
    world: impl Fn() -> World<B>,
) {
    for (name, on, _) in CHANGES {
        for (skin_at, set_at) in [(5, 5), (5, 6), (5, 8), (6, 5), (8, 5)] {
            println!("{name}: the object in frame {skin_at}, the setting in frame {set_at}");
            let mut rng = Rng::new(5);
            let mut switching = Switching::new(world());
            for frame in 0..60 {
                if frame == set_at {
                    on(switching.world.renderer.settings_mut());
                }
                if frame == skin_at {
                    switching.world.add_skinned([0.0; 3]);
                }
                switching.play(&mut rng, frame == skin_at);
            }
            let (builds, _) = switching.play(&mut rng, true);
            let skinned = |build: &u32| build & permutation::SKIN != 0;
            assert!(builds.iter().any(skinned), "the object appears");
        }
    }
}

#[test]
fn the_first_skinned_object_waits_for_the_builds_of_a_switch_on_webgpu() {
    the_first_skinned_object_waits_for_the_builds_of_a_switch(World::new);
}

#[test]
fn the_first_skinned_object_waits_for_the_builds_of_a_switch_on_webgl2() {
    the_first_skinned_object_waits_for_the_builds_of_a_switch(webgl2);
}

fn an_object_keeps_its_build_where_the_new_one_never_loads<B: FrameBuilder>(
    world: impl Fn() -> World<B>,
) {
    for (name, on, off) in CHANGES {
        println!("{name}");
        let mut unchanged = Switching::new(world());
        let plain = unchanged.wait(|_| {});
        let plain_builds: HashSet<(u32, u32)> = unchanged.kinds.values().copied().collect();
        let mut switching = Switching::new(world());
        switching.wait(on);
        let meshes = |switching: &Switching<B>, drawn: &Drawn| -> HashSet<u32> {
            let of_meshes: HashSet<u32> = (switching.meshes.iter())
                .map(|id| switching.builds[id])
                .collect();
            drawn.0.intersection(&of_meshes).copied().collect()
        };
        let kept = switching.lose(|_| true);
        assert_eq!(
            meshes(&switching, &kept),
            meshes(&switching, &plain),
            "{name}"
        );
        assert_eq!(kept.1, plain.1, "{name}: every object draws");
        // Off again, nothing is lost.
        assert_eq!(switching.wait(off), plain, "{name}: off");

        // The builds of a scene that starts with the setting are lost after its first frames.
        let mut started = Switching::with(world(), on);
        let new: Vec<u32> = (started.meshes.iter().copied())
            .filter(|id| !plain_builds.contains(&started.kinds[id]))
            .collect();
        for id in new {
            started.world.renderer.pipeline_lost(id);
            started.lost.insert(id);
        }
        // The next frame draws no lost build, though nothing in the scene changed.
        let kept = started.frame(false);
        assert_eq!(kept.1, plain.1, "{name}: every object draws from the start");
    }
}

#[test]
fn an_object_keeps_its_build_where_the_new_one_never_loads_on_webgpu() {
    an_object_keeps_its_build_where_the_new_one_never_loads(World::new);
}

#[test]
fn an_object_keeps_its_build_where_the_new_one_never_loads_on_webgl2() {
    an_object_keeps_its_build_where_the_new_one_never_loads(webgl2);
}

fn a_skinned_object_appears_without_the_build_of_its_shadow<B: FrameBuilder>(world: World<B>) {
    let mut switching = Switching::new(world);
    switching.wait(|_| {});
    switching.world.add_skinned([0.0; 3]);
    switching.frame(true);
    let of_skin = |switching: &Switching<B>, shadow: bool| -> Vec<u32> {
        (switching.kinds.iter())
            .filter(|(_, (template, build))| {
                build & permutation::SKIN != 0 && (*template == template::SHADOW_DEPTH) == shadow
            })
            .map(|(&id, _)| id)
            .collect()
    };
    let shadows = of_skin(&switching, true);
    assert!(!shadows.is_empty(), "the object asked for its shadow");
    for id in shadows {
        // No other build stands in for it: its draws stay in the lists, and the GPU skips them.
        switching.world.renderer.pipeline_lost(id);
    }
    let (builds, _) = switching.arrive();
    let shown = of_skin(&switching, false);
    assert!(
        shown
            .iter()
            .any(|id| builds.contains(&switching.builds[id])),
        "the object appears"
    );
}

#[test]
fn a_skinned_object_appears_without_the_build_of_its_shadow_on_webgpu() {
    a_skinned_object_appears_without_the_build_of_its_shadow(World::new());
}

#[test]
fn a_skinned_object_appears_without_the_build_of_its_shadow_on_webgl2() {
    a_skinned_object_appears_without_the_build_of_its_shadow(webgl2());
}

#[test]
fn a_switch_asks_for_no_build_of_an_object_that_only_casts_on_webgpu() {
    a_switch_asks_for_no_build_of_an_object_that_only_casts(World::new);
}

#[test]
fn a_switch_asks_for_no_build_of_an_object_that_only_casts_on_webgl2() {
    a_switch_asks_for_no_build_of_an_object_that_only_casts(webgl2);
}

/// A skinned object that only casts shadows waits for its shadow's build alone, and then draws in
/// the shadow maps. The camera's passes ask for no build of it.
fn a_skinned_object_that_only_casts_draws_its_shadow<B: FrameBuilder>(world: World<B>) {
    let mut switching = Switching::new(world);
    switching.wait(|_| {});
    let world = &mut switching.world;
    let table = world.renderer.settings_mut().materials_mut();
    let material = table.create(Shading::Lit, feature::ONLY_CASTS, [1.0; 4]);
    let object = world.add_skinned([0.0; 3]);
    let commands = [Command::set_material(object, material.unwrap() + 1)];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    switching.frame(true);
    let asked: HashSet<(u32, u32)> = (switching.late.iter())
        .map(|id| switching.kinds[id])
        .filter(|(_, build)| build & permutation::SKIN != 0)
        .collect();
    assert!(!asked.is_empty(), "the object asks for its shadow");
    assert!(
        asked
            .iter()
            .all(|&(template, _)| template == template::SHADOW_DEPTH),
        "no camera pass asks for it: {asked:x?}"
    );
    let (builds, _) = switching.arrive();
    assert!(
        asked.iter().all(|(_, build)| builds.contains(build)),
        "the shadow draws"
    );
}

#[test]
fn a_skinned_object_that_only_casts_draws_its_shadow_on_webgpu() {
    a_skinned_object_that_only_casts_draws_its_shadow(World::new());
}

#[test]
fn a_skinned_object_that_only_casts_draws_its_shadow_on_webgl2() {
    a_skinned_object_that_only_casts_draws_its_shadow(webgl2());
}

fn a_switch_builds_what_a_stall_held<B: FrameBuilder>(world: impl Fn() -> World<B>) {
    for (name, on, off) in CHANGES {
        println!("{name}");
        let mut rng = Rng::new(3);
        let mut plain = Switching::new(world());
        plain.wait(on);
        let changed = plain.arrive();

        let mut switching = Switching::new(world());
        switching.world.pipelines_built = switching.world.frame - 1;
        switching.build_ahead(on, off, true);
        let held = switching.held.clone();
        assert!(!held.is_empty(), "{name}: the frame ahead asks for builds");
        for _ in 0..8 {
            switching.play(&mut rng, false);
        }
        assert_eq!(switching.held, held, "{name}: no frame starts a held build");
        // A second frame ahead asks for nothing again.
        let known = switching.builds.len();
        switching.build_ahead(on, off, true);
        assert_eq!((switching.builds.len(), &switching.held), (known, &held));

        on(switching.world.renderer.settings_mut());
        for _ in 0..40 {
            switching.play(&mut rng, false);
        }
        assert_eq!(switching.play(&mut rng, true), changed, "{name}: arrives");
        assert_eq!(switching.builds.len(), known, "{name}: the same pipelines");
        assert!(switching.held.len() < held.len(), "{name}: builds them");
    }
}

#[test]
fn a_switch_builds_what_a_stall_held_on_webgpu() {
    a_switch_builds_what_a_stall_held(World::new);
}

#[test]
fn a_switch_builds_what_a_stall_held_on_webgl2() {
    a_switch_builds_what_a_stall_held(webgl2);
}

/// The builds ahead stall at a random time, in the middle of settings that change. Where the first
/// skinned object `comes`, it does so in a frame ahead.
fn no_draw_needs_a_held_build<B: FrameBuilder>(world: impl Fn() -> Switching<B>, comes: bool) {
    for seed in 1..=8 {
        let mut rng = Rng::new(seed);
        let mut switching = world();
        let stalls_at = rng.range(0.0, 120.0) as u32;
        let mut on = [false; CHANGES.len()];
        let mut skinned = !comes;
        for frame in 0..300 {
            if frame == stalls_at {
                switching.stall(|| rng.chance(0.5));
            }
            if rng.chance(0.1) {
                let k = rng.range(0.0, on.len() as f32) as usize;
                on[k] = !on[k];
                let (_, set, unset) = CHANGES[k];
                let settings = switching.world.renderer.settings_mut();
                if on[k] {
                    set(settings)
                } else {
                    unset(settings)
                }
            }
            if rng.chance(0.08) {
                let k = rng.range(0.0, on.len() as f32) as usize;
                let (_, set, unset) = CHANGES[k];
                let (change, back) = if on[k] { (unset, set) } else { (set, unset) };
                // An object that comes in the frame ahead gets its pipelines from that frame.
                if !skinned && rng.chance(0.3) {
                    switching.world.add_skinned([0.0; 3]);
                    skinned = true;
                }
                switching.build_ahead(change, back, frame >= stalls_at);
            }
            switching.play(&mut rng, false);
        }
    }
}

#[test]
fn no_draw_needs_a_held_build_on_webgpu() {
    let config = || RendererConfig {
        gpu_occlusion: true,
        ..RendererConfig::default()
    };
    no_draw_needs_a_held_build(|| busy_world(World::with_config(config())), false);
    no_draw_needs_a_held_build(|| Switching::new(World::new()), true);
}

#[test]
fn no_draw_needs_a_held_build_on_webgl2() {
    no_draw_needs_a_held_build(|| busy_world(webgl2()), false);
    no_draw_needs_a_held_build(|| Switching::new(webgl2()), true);
}

/// An object comes in a frame that builds ahead, so only that frame asked for its pipeline when the
/// scene first draws with it. A stall is then found while the builds of a change are on their way.
fn a_change_waits_for_its_builds_when_a_stall_comes<B: FrameBuilder>(world: impl Fn() -> World<B>) {
    let parallax: fn(&mut World<B>) = |world| world.renderer.settings_mut().set_parallax(true);
    let lights = arrivals().map(|arrival| (arrival.name, arrival.turn_on));
    for (name, turn_on) in [("parallax", parallax)].into_iter().chain(lights) {
        let mut switching = Switching::with(world(), |settings| {
            settings.set_sun_shadow(None);
            settings.set_parallax(false);
        });
        switching.world.pipelines_built = switching.world.frame - 1;
        switching.frame(false);
        switching.world.add_displaced(4, feature::PARALLAX);
        switching.frame_ahead(true, false);
        switching.late.clear();
        switching.world.pipelines_built = switching.world.frame - 1;
        let plain = switching.frame(true);

        turn_on(&mut switching.world);
        switching.frame(false);
        assert!(!switching.late.is_empty(), "{name}: asks for builds");
        switching.stall(|| false);
        for _ in 0..3 {
            // On WebGPU a frame that changes nothing records no draw again.
            let draws = switching.frame(false).1;
            assert!(draws == plain.1 || draws == 0, "{name}: all draw");
        }
        let (builds, draws) = switching.arrive();
        assert_eq!(draws, plain.1, "{name}: all draw at the end");
        assert_ne!(builds, plain.0, "{name}: arrives");
    }
}

#[test]
fn a_change_waits_for_its_builds_when_a_stall_comes_on_webgpu() {
    a_change_waits_for_its_builds_when_a_stall_comes(World::new);
}

#[test]
fn a_change_waits_for_its_builds_when_a_stall_comes_on_webgl2() {
    a_change_waits_for_its_builds_when_a_stall_comes(webgl2);
}
