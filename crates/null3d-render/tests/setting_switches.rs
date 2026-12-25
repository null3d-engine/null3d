//! A quality setting that changes in play and swaps the objects' shader builds: each object keeps
//! drawing with the build that it has until the new one is ready, on both frame builders. The
//! thread that draws finishes no build from the change on, as while a shader file still loads.

mod common;

use std::collections::{HashMap, HashSet};

use common::{Rng, World, base_sphere};
use null3d_core::handle::Handle;
use null3d_core::levels::Switch;
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{Op, format, permutation, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::ao::Ao;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{FrameBuilder, LevelQuality, SceneSettings};
use null3d_render::gpu_driven::RendererConfig;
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
                    assert!(
                        self.world.pipelines_built == u32::MAX || !self.late.contains(&o[0]),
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
        let settings = self.world.renderer.settings_mut();
        change(settings);
        settings.set_builds_ahead(BuildsAhead {
            ahead: true,
            stalled,
        });
        self.world.draws = false;
        self.frame(false);
        self.world.draws = true;
        let settings = self.world.renderer.settings_mut();
        back(settings);
        settings.set_builds_ahead(BuildsAhead {
            ahead: false,
            stalled,
        });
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

/// Changes a flag of every object, which the next frame draws.
fn set_flags<B: FrameBuilder>(switching: &mut Switching<B>, mask: u32, value: u32) {
    let world = &mut switching.world;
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
    set_flags(&mut switching, flags::CAST_SHADOWS, flags::CAST_SHADOWS);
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
            |switching| set_flags(switching, flags::CAST_SHADOWS, flags::CAST_SHADOWS),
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
            |switching| set_flags(switching, flags::NOT_OCCLUDER, flags::NOT_OCCLUDER),
            |switching| set_flags(switching, flags::NOT_OCCLUDER, 0),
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
