//! Full-screen passes: views without a camera that run a custom effect's shader over the whole of
//! a texture of their own. A pass that reads only other passes' textures runs before the camera's
//! passes that show it. A pass that reads the scene color runs after them, and a custom effect
//! that binds its texture reads it in the same frame. Passes and effects bind their own textures in
//! a second bind group. Steady frames whose uniforms change allocate nothing.
#![allow(clippy::disallowed_methods)] // Native job workers are threads.

mod common;

use common::{World, count, grid};
use null3d_core::handle::Handle;
use null3d_core::scene::{Command, flags};
use null3d_core::testing::CountingAllocator;
use null3d_gpu::caps::Capabilities;
use null3d_gpu::drawlist::{Op, format, state_flags, template};
use null3d_gpu::mock::MockBackend;
use null3d_gpu::pass_role::{self, PassRole};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::effects::{EFFECT_FLOATS, Effect, EffectMaps, MAX_TEXTURES};
use null3d_render::frame::{CanvasOutput, FrameBuilder};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::graph::RenderGraph;
use null3d_render::materials::{MapSlot, Shading, feature};
use null3d_render::output::{Antialias, SceneColor};
use null3d_render::view::{Fullscreen, PassSource, View, ViewId, ViewNames, ViewTarget};

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

/// The template of the passes' and the effect's compiled WGSL.
const PASS_TEMPLATE: u32 = template::CUSTOM_FIRST + 1;

/// A canvas of HDR color, on which custom effects run.
fn hdr(antialias: Antialias) -> CanvasOutput {
    CanvasOutput {
        scene_color: SceneColor::from_format(format::RGBA16_FLOAT),
        antialias,
        transparent: false,
    }
}

/// The world on WebGPU and on WebGL2, with HDR color and `antialias`.
fn worlds(antialias: Antialias) -> (World<GpuDrivenRenderer>, World<CpuCulledRenderer>) {
    let canvas = hdr(antialias);
    let webgpu = World::build(GpuDrivenRenderer::new(RendererConfig {
        canvas,
        ..RendererConfig::default()
    }));
    let webgl2 = World::build(CpuCulledRenderer::new(CpuCulledConfig {
        canvas,
        multi_draw: true,
        ..CpuCulledConfig::default()
    }));
    (webgpu, webgl2)
}

/// The textures of a pass or an effect: `texture` in the first slot.
fn one_texture(texture: Handle) -> EffectMaps {
    let mut textures = [Handle::NONE; MAX_TEXTURES];
    textures[0] = texture;
    EffectMaps {
        textures,
        ..EffectMaps::NONE
    }
}

/// Adds a full-screen pass named `name` that reads `source` and the textures of `maps`, at half
/// the canvas's size, and returns its view.
fn add_fullscreen<B: FrameBuilder>(
    world: &mut World<B>,
    name: &str,
    source: PassSource,
    maps: EffectMaps,
) -> ViewId {
    add_fullscreen_switched(world, name, source, maps, true)
}

/// Adds a full-screen pass as [`add_fullscreen`] does, switched `on` or off from its first frame.
/// A pass that starts switched off has never drawn, so its passes stay out of the plan.
fn add_fullscreen_switched<B: FrameBuilder>(
    world: &mut World<B>,
    name: &str,
    source: PassSource,
    maps: EffectMaps,
    on: bool,
) -> ViewId {
    let pass = Fullscreen {
        template: PASS_TEMPLATE,
        fallback: false,
        format: 0,
        history: false,
        layers: 1,
        steps: 1,
        reset: 0,
        source,
        depth: source == PassSource::SceneColor,
        values: [0.0; EFFECT_FLOATS],
        maps,
    };
    let target = ViewTarget {
        halvings: 1,
        enabled: on,
        ..ViewTarget::default()
    };
    let names = ViewNames {
        pass: name.into(),
        target: name.to_lowercase(),
        reads: Vec::new(),
    };
    world
        .renderer
        .settings_mut()
        .add_named_view(View::fullscreen(pass, target), names)
        .unwrap()
}

/// Adds an unlit screen in front of the camera whose material maps `texture`.
fn add_screen<B: FrameBuilder>(world: &mut World<B>, texture: Handle) {
    add_screen_with(world, texture, 0);
}

/// Adds a screen as [`add_screen`] does, whose material has the bits of `features`.
fn add_screen_with<B: FrameBuilder>(world: &mut World<B>, texture: Handle, features: u32) {
    let settings = world.renderer.settings_mut();
    let mesh = settings.meshes_mut().add(&grid(1, 1)).unwrap() + 1;
    let material = settings
        .materials_mut()
        .create(Shading::UnlitMap, features, [1.0; 4])
        .unwrap();
    settings
        .materials_mut()
        .set_map(material, MapSlot::BaseColor, texture, false)
        .unwrap();
    let object = world.scene.reserve().unwrap();
    world.scene.set_local_radius(object, 1.0).unwrap();
    let commands = [
        Command::create(object, Handle::NONE, mesh, flags::VISIBLE),
        Command::set_material(object, material + 1),
    ];
    world.scene.apply_commands(&commands, world.frame).unwrap();
}

/// A world with a scene pass whose texture a full-screen pass reads, which a screen shows, and a
/// full-screen pass of the scene color whose texture an effect reads and a second screen shows,
/// as the frame before. Returns the two full-screen passes' views.
fn chain<B: FrameBuilder>(world: &mut World<B>) -> (ViewId, ViewId) {
    let map = world.add_view([0.0, 10.0, 6.0]);
    let map_texture = world.show(map);
    let posterized = add_fullscreen(
        world,
        "Posterize",
        PassSource::None,
        one_texture(map_texture),
    );
    let poster_texture = world.show(posterized);
    add_screen(world, poster_texture);
    let echo = add_fullscreen(world, "Echo", PassSource::SceneColor, EffectMaps::NONE);
    let echo_texture = world.show(echo);
    add_screen(world, echo_texture);
    let effect = Effect {
        template: PASS_TEMPLATE,
        depth: false,
        bloom: None,
        values: [0.0; EFFECT_FLOATS],
        maps: one_texture(echo_texture),
    };
    world.renderer.settings_mut().set_effect(0, Some(effect));
    world.renderer.check_graph().unwrap();
    (posterized, echo)
}

/// The names of the passes of each step of the compiled plan.
fn steps(graph: &RenderGraph) -> Vec<Vec<String>> {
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

/// The step of the pass named `name`.
fn step_of(steps: &[Vec<String>], name: &str) -> usize {
    steps
        .iter()
        .position(|step| step.iter().any(|pass| pass == name))
        .unwrap_or_else(|| panic!("{name} runs: {steps:?}"))
}

/// Replays frames of `world`'s chain, and checks the order of its passes and what each draws with.
fn check_chain<B: FrameBuilder>(
    mut world: World<B>,
    graph: impl Fn(&B) -> &RenderGraph,
    path: &str,
) {
    let mut mock = MockBackend::default();
    let (posterized, echo) = chain(&mut world);
    for frame in 0..4 {
        world.step(&mut mock, frame == 0);
    }
    let steps = steps(graph(&world.renderer));
    let map = step_of(&steps, "Opaque1");
    let poster = step_of(&steps, "Posterize");
    let camera = step_of(&steps, "Opaque");
    let after = step_of(&steps, "Echo");
    let effect = step_of(&steps, "Effect0");
    assert!(map < poster && poster < camera, "{path}: {steps:?}");
    assert!(camera < after && after < effect, "{path}: {steps:?}");
    assert!(
        graph(&world.renderer).find_pass("Culling2").is_none(),
        "{path}: a full-screen pass culls nothing"
    );
    // Each pass and the effect draw one triangle, with their textures in group 1.
    world.record(false);
    mock.replay(world.renderer.list(world.frame).words())
        .unwrap();
    let commands = world.commands();
    let textured_groups: Vec<u32> = commands
        .iter()
        .filter(|(op, operands)| *op == Op::SetBindGroup && operands[0] == 1)
        .map(|(_, operands)| operands[1])
        .collect();
    let settings = world.renderer.settings();
    let pass_group = settings.views()[posterized.index()]
        .fullscreen_pass()
        .unwrap()
        .maps
        .group;
    let effect_group = settings.effects()[0].maps.group;
    assert!(pass_group != 0 && effect_group != 0, "{path}");
    assert!(textured_groups.contains(&pass_group), "{path}");
    assert!(textured_groups.contains(&effect_group), "{path}");
    assert!(
        settings.views()[echo.index()]
            .fullscreen_pass()
            .is_some_and(Fullscreen::reads_scene)
    );
    assert!(count(&commands, Op::Draw) >= 3, "{path}");
    // The textures are ready, and the effect and the pass read their layers in the frame.
    let ready = |values: &[f32; EFFECT_FLOATS]| values[EffectMaps::layer_float(0)] >= 0.0;
    assert!(ready(&settings.effects()[0].values), "{path}");
    let pass = settings.views()[posterized.index()]
        .fullscreen_pass()
        .unwrap();
    assert!(ready(&pass.values), "{path}");
}

#[test]
fn passes_chain_before_and_after_the_camera_and_bind_their_textures_on_both_paths() {
    for antialias in [Antialias::None, Antialias::Fxaa] {
        let (webgpu, webgl2) = worlds(antialias);
        check_chain(
            webgpu,
            |r| r.render_graph(),
            &format!("WebGPU, {antialias:?}"),
        );
        check_chain(
            webgl2,
            |r| r.render_graph(),
            &format!("WebGL2, {antialias:?}"),
        );
    }
}

/// Checks that a scene pass draws the objects that sample a texture made before the scene draws,
/// without a name for it, and leaves out those that sample one made from the scene.
fn check_scene_pass_samples<B: FrameBuilder>(
    mut world: World<B>,
    graph: impl Fn(&B) -> &RenderGraph,
    path: &str,
) {
    let mut mock = MockBackend::default();
    let map = world.add_view([0.0, 0.0, 3.0]);
    let map_texture = world.show(map);
    let field = add_fullscreen(&mut world, "Field", PassSource::None, EffectMaps::NONE);
    let field_texture = world.show(field);
    add_screen(&mut world, field_texture);
    // A pass that reads the field alone, so its own texture is ready before the scene too.
    let second = add_fullscreen(
        &mut world,
        "Second",
        PassSource::None,
        one_texture(field_texture),
    );
    let second_texture = world.show(second);
    add_screen(&mut world, second_texture);
    let chained = add_fullscreen(
        &mut world,
        "Chained",
        PassSource::None,
        one_texture(map_texture),
    );
    let last_texture = world.show(chained);
    let last = add_fullscreen(
        &mut world,
        "Last",
        PassSource::None,
        one_texture(last_texture),
    );
    let shown = world.show(last);
    add_screen(&mut world, shown);
    let echo = add_fullscreen(&mut world, "Echo", PassSource::SceneColor, EffectMaps::NONE);
    let echo_texture = world.show(echo);
    add_screen(&mut world, echo_texture);
    // A pass that carries on what the scene drew in the frame before, as a trail does.
    let trail = add_fullscreen(
        &mut world,
        "Trail",
        PassSource::None,
        one_texture(echo_texture),
    );
    world.renderer.check_graph().unwrap();
    // The rule holds in the frames that a pass draws and in those that it rests, by its cadence or
    // since the page switched it off, while its texture keeps its last image.
    let mut hidden = 0;
    for frame in 0..16 {
        let settings = world.renderer.settings_mut();
        match frame {
            4 => settings.set_view_every(field, 3),
            7 => settings.set_view_enabled(field, false),
            10 => settings.set_view_enabled(field, true),
            _ => {}
        }
        world.step(&mut mock, frame == 0);
        let now = world.renderer.settings().hidden_targets(map);
        assert!(frame == 0 || now == hidden, "{path}: frame {frame}");
        hidden = now;
    }
    let hides = |view: ViewId| hidden & (1 << view.index()) != 0;
    assert!(!hides(field), "{path}: the field is ready before the map");
    assert!(!hides(second), "{path}: so is a pass that reads the field");
    assert!(hides(map), "{path}: the map does not show itself");
    assert!(
        hides(chained) && hides(last),
        "{path}: a pass that reads the map, or a pass after it, runs too late"
    );
    assert!(
        hides(echo) && hides(trail),
        "{path}: a pass that reads the scene, or a pass after it, runs too late"
    );
    let steps = steps(graph(&world.renderer));
    assert!(
        step_of(&steps, "Field") <= step_of(&steps, "Opaque1"),
        "{path}: {steps:?}"
    );
    assert!(
        step_of(&steps, "Opaque1") < step_of(&steps, "Chained"),
        "{path}: {steps:?}"
    );
}

#[test]
fn a_scene_pass_draws_what_samples_a_texture_made_before_the_scene_on_both_paths() {
    let (webgpu, webgl2) = worlds(Antialias::None);
    check_scene_pass_samples(webgpu, |r| r.render_graph(), "WebGPU");
    check_scene_pass_samples(webgl2, |r| r.render_graph(), "WebGL2");
}

/// Checks that a scene pass draws one blended screen of two: the one that shows a texture made
/// before the scene draws, and not the one that shows the pass's own.
fn check_blended_samples<B: FrameBuilder>(mut world: World<B>, path: &str) {
    let mut mock = MockBackend::default();
    let map = world.add_view([0.0, 0.0, 3.0]);
    let map_texture = world.show(map);
    add_screen_with(&mut world, map_texture, feature::BLEND);
    let field = add_fullscreen(&mut world, "Field", PassSource::None, EffectMaps::NONE);
    let field_texture = world.show(field);
    add_screen_with(&mut world, field_texture, feature::BLEND);
    world.renderer.check_graph().unwrap();
    let mut commands = world.step(&mut mock, true);
    let built = commands.len();
    commands.extend(world.step(&mut mock, false));
    let draws = |view| blended_draws(&commands, built, view);
    assert_eq!(draws(ViewId::CAMERA), 2, "{path}: the camera shows both");
    assert_eq!(draws(map), 1, "{path}: the pass shows the field alone");
}

#[test]
fn a_scene_pass_draws_blended_objects_that_sample_a_texture_made_before_the_scene() {
    let (webgpu, webgl2) = worlds(Antialias::None);
    check_blended_samples(webgpu, "WebGPU");
    check_blended_samples(webgl2, "WebGL2");
}

/// The number of draws with a blended pipeline in `view`'s render passes, from the commands that
/// follow the first `built`. All the commands name the pipelines and how each blends.
fn blended_draws(commands: &[(Op, Vec<u32>)], built: usize, view: ViewId) -> usize {
    let labels = [PassRole::Opaque, PassRole::Transparent]
        .map(|role| pass_role::label(role, view.index() as u32));
    let mut blends = std::collections::HashMap::new();
    let (mut inside, mut blended, mut count) = (false, false, 0);
    for (at, (op, o)) in commands.iter().enumerate() {
        match op {
            Op::CreateRenderPipeline => {
                blends.insert(o[0], o[6] & state_flags::BLEND != 0);
            }
            Op::BeginRenderPass => {
                inside = at >= built && o.len() >= 2 && labels.contains(&o[o.len() - 2]);
            }
            Op::EndRenderPass => inside = false,
            Op::SetPipeline => blended = blends[&o[0]],
            Op::DrawIndexed if inside && blended => count += 1,
            Op::MultiDrawIndexed if inside && blended => count += o[0] as usize,
            _ => {}
        }
    }
    count
}

/// The number of draws that `view`'s full-screen pass makes in a frame's commands.
fn fullscreen_draws(commands: &[(Op, Vec<u32>)], view: ViewId) -> usize {
    let label = pass_role::label(PassRole::Fullscreen, view.index() as u32);
    let mut inside = false;
    let mut count = 0;
    for (op, operands) in commands {
        match op {
            Op::BeginRenderPass => {
                let at = operands.len().saturating_sub(2);
                inside = operands.len() >= 2 && operands[at] == label;
            }
            Op::EndRenderPass => inside = false,
            Op::Draw if inside => count += 1,
            _ => {}
        }
    }
    count
}

/// Steps `world` six times with a cadence of two on its full-screen pass, and returns how many
/// frames of each drew it: one turn, then a frame without, and so on.
fn cadence_draws<B: FrameBuilder>(mut world: World<B>, path: &str) {
    let view = add_fullscreen(
        &mut world,
        "Cadence",
        PassSource::SceneColor,
        EffectMaps::NONE,
    );
    // A target that nothing shows is culled, so a screen reads this pass's texture.
    let shown = world.show(view);
    add_screen(&mut world, shown);
    let mut mock = MockBackend::default();
    world.renderer.check_graph().unwrap();
    // The frame that builds the pass draws it once, so the cadence starts after it.
    world.step(&mut mock, true);
    world.renderer.settings_mut().set_view_every(view, 2);
    let mut draws = Vec::new();
    for _ in 0..6 {
        let commands = world.step(&mut mock, false);
        draws.push(fullscreen_draws(&commands, view));
    }
    // A cadence of two draws in the first frame of each pair, and its target keeps the last image
    // in the frame between.
    assert_eq!(draws, vec![1, 0, 1, 0, 1, 0], "{path}");
}

#[test]
fn a_cadenced_full_screen_pass_draws_in_one_frame_of_two() {
    let (webgpu, webgl2) = worlds(Antialias::None);
    cadence_draws(webgpu, "WebGPU");
    cadence_draws(webgl2, "WebGL2");
}

// These tests drive a full-screen view alone. A transparent pass's place in the plan also waits on
// whether the frame blends, and no test here drives that branch.
/// A pass that carries a cadence keeps its place in the plan: neither the frame that its turn
/// comes round nor the frame that it skips compiles the graph. The enabled switch beside it is the
/// control: it changes what the plan holds, so the counter moves when the switch does.
fn cadence_compiles_no_plan<B: FrameBuilder>(
    mut world: World<B>,
    graph: impl Fn(&B) -> &RenderGraph,
    path: &str,
) {
    let mut mock = MockBackend::default();
    // A pass that starts switched off has never drawn, so its passes stay out of the plan.
    let view = add_fullscreen_switched(
        &mut world,
        "Cadence",
        PassSource::SceneColor,
        EffectMaps::NONE,
        false,
    );
    let shown = world.show(view);
    add_screen(&mut world, shown);
    world.renderer.check_graph().unwrap();
    for frame in 0..3 {
        world.step(&mut mock, frame == 0);
    }

    // The control: switching the pass on adds its passes to the plan, which compiles the graph.
    let settled = graph(&world.renderer).compiles();
    world.renderer.settings_mut().set_view_enabled(view, true);
    let commands = world.step(&mut mock, false);
    assert_eq!(
        graph(&world.renderer).compiles(),
        settled + 1,
        "{path}: the enabled switch moves the counter"
    );
    assert_eq!(
        fullscreen_draws(&commands, view),
        1,
        "{path}: the switched-on pass draws"
    );

    // The cadence changes nothing that the plan holds, so the counter does not move on either kind
    // of frame, and the pass still draws in one frame of two.
    world.renderer.settings_mut().set_view_every(view, 2);
    let mut draws = Vec::new();
    for _ in 0..6 {
        let commands = world.step(&mut mock, false);
        draws.push(fullscreen_draws(&commands, view));
        assert_eq!(
            graph(&world.renderer).compiles(),
            settled + 1,
            "{path}: a cadence compiles no plan"
        );
    }
    assert_eq!(draws, vec![1, 0, 1, 0, 1, 0], "{path}: one turn in two");
}

#[test]
fn a_cadence_compiles_no_plan_while_the_enabled_switch_compiles() {
    let (webgpu, webgl2) = worlds(Antialias::None);
    cadence_compiles_no_plan(webgpu, |r| r.render_graph(), "WebGPU");
    cadence_compiles_no_plan(webgl2, |r| r.render_graph(), "WebGL2");
}

/// A cadenced pass that is also switched keeps the two mechanisms apart: a frame that it rests
/// draws nothing, a frame after the switch moves nothing in the plan, and the turns pace it again
/// once it is switched on.
fn resting_cadenced_pass_compiles_no_plan<B: FrameBuilder>(
    mut world: World<B>,
    graph: impl Fn(&B) -> &RenderGraph,
    path: &str,
) {
    let mut mock = MockBackend::default();
    let view = add_fullscreen(
        &mut world,
        "Cadence",
        PassSource::SceneColor,
        EffectMaps::NONE,
    );
    let shown = world.show(view);
    add_screen(&mut world, shown);
    world.renderer.check_graph().unwrap();
    for frame in 0..3 {
        world.step(&mut mock, frame == 0);
    }
    world.renderer.settings_mut().set_view_every(view, 2);
    // One frame with the pass and one without, so the cadence is in effect before the switch.
    let mut draws = Vec::new();
    for _ in 0..2 {
        let commands = world.step(&mut mock, false);
        draws.push(fullscreen_draws(&commands, view));
    }
    assert_eq!(draws, vec![1, 0], "{path}: the cadence is in effect");
    let settled = graph(&world.renderer).compiles();

    // The pass has drawn, so its passes stay in the plan while it rests: the switch stops the
    // drawing without compiling anything.
    world.renderer.settings_mut().set_view_enabled(view, false);
    for _ in 0..4 {
        let commands = world.step(&mut mock, false);
        assert_eq!(
            fullscreen_draws(&commands, view),
            0,
            "{path}: a resting pass draws nothing"
        );
        assert_eq!(
            graph(&world.renderer).compiles(),
            settled,
            "{path}: a switch of a pass that has drawn compiles no plan"
        );
    }

    // Switched on again, it draws in one frame of two, and the plan is still the same.
    world.renderer.settings_mut().set_view_enabled(view, true);
    let mut draws = Vec::new();
    for _ in 0..4 {
        let commands = world.step(&mut mock, false);
        draws.push(fullscreen_draws(&commands, view));
        assert_eq!(
            graph(&world.renderer).compiles(),
            settled,
            "{path}: the cadence and the switch do not compile the plan"
        );
    }
    assert_eq!(
        draws,
        vec![1, 0, 1, 0],
        "{path}: the cadence paces the turns again"
    );
}

#[test]
fn a_resting_cadenced_pass_compiles_no_plan() {
    let (webgpu, webgl2) = worlds(Antialias::None);
    resting_cadenced_pass_compiles_no_plan(webgpu, |r| r.render_graph(), "WebGPU");
    resting_cadenced_pass_compiles_no_plan(webgl2, |r| r.render_graph(), "WebGL2");
}

/// Adds a full-screen pass that starts switched off, with a cadence of four, that a screen shows,
/// and draws its first frames. Returns the pass's view.
fn switched_off_cadenced_pass<B: FrameBuilder>(
    world: &mut World<B>,
    mock: &mut MockBackend,
    frames: u32,
) -> ViewId {
    let view = add_fullscreen_switched(
        world,
        "Cadence",
        PassSource::SceneColor,
        EffectMaps::NONE,
        false,
    );
    let shown = world.show(view);
    add_screen(world, shown);
    world.renderer.settings_mut().set_view_every(view, 4);
    world.renderer.check_graph().unwrap();
    for frame in 0..frames {
        world.step(mock, frame == 0);
    }
    view
}

/// A cadenced pass that is switched on only in frames that are not its turn draws nothing, but its
/// passes joined the plan the first time it was on. Switching it off and on again compiles
/// nothing after that.
fn pass_on_between_its_turns_compiles_once<B: FrameBuilder>(
    mut world: World<B>,
    graph: impl Fn(&B) -> &RenderGraph,
    path: &str,
) {
    let mut mock = MockBackend::default();
    let view = switched_off_cadenced_pass(&mut world, &mut mock, 3);
    let start = graph(&world.renderer).compiles();
    let mut draws = Vec::new();
    let mut compiles = Vec::new();
    for frame in 3..15u32 {
        world
            .renderer
            .settings_mut()
            .set_view_enabled(view, frame % 2 == 1);
        let commands = world.step(&mut mock, false);
        draws.push(fullscreen_draws(&commands, view));
        compiles.push(graph(&world.renderer).compiles() - start);
    }
    assert!(
        draws.iter().all(|&count| count == 0),
        "{path}: the pass is never on in its turn: {draws:?}"
    );
    assert_eq!(
        compiles,
        vec![1; 12],
        "{path}: only the first switch on compiles the plan"
    );
}

#[test]
fn a_cadenced_pass_switched_on_between_its_turns_compiles_once() {
    let (webgpu, webgl2) = worlds(Antialias::None);
    pass_on_between_its_turns_compiles_once(webgpu, |r| r.render_graph(), "WebGPU");
    pass_on_between_its_turns_compiles_once(webgl2, |r| r.render_graph(), "WebGL2");
}

/// A cadenced pass that starts switched off, is switched on for the one frame that is its turn,
/// draws once and is switched off in the next frame: its passes stay in the plan, so the switch
/// off compiles nothing.
fn pass_on_for_one_turn_keeps_its_plan<B: FrameBuilder>(
    mut world: World<B>,
    graph: impl Fn(&B) -> &RenderGraph,
    path: &str,
) {
    let mut mock = MockBackend::default();
    let view = switched_off_cadenced_pass(&mut world, &mut mock, 4);
    let start = graph(&world.renderer).compiles();
    world.renderer.settings_mut().set_view_enabled(view, true);
    let on = world.step(&mut mock, false);
    assert_eq!(
        fullscreen_draws(&on, view),
        1,
        "{path}: it draws in its turn"
    );
    let after_on = graph(&world.renderer).compiles() - start;
    world.renderer.settings_mut().set_view_enabled(view, false);
    for _ in 0..3 {
        let commands = world.step(&mut mock, false);
        assert_eq!(fullscreen_draws(&commands, view), 0, "{path}: it rests");
        assert_eq!(
            graph(&world.renderer).compiles() - start,
            after_on,
            "{path}: a pass that drew stays in the plan while it is off"
        );
    }
}

#[test]
fn a_cadenced_pass_on_for_one_turn_keeps_its_plan() {
    let (webgpu, webgl2) = worlds(Antialias::None);
    pass_on_for_one_turn_keeps_its_plan(webgpu, |r| r.render_graph(), "WebGPU");
    pass_on_for_one_turn_keeps_its_plan(webgl2, |r| r.render_graph(), "WebGL2");
}

/// The format of the target that a fallback pass declaring `declared` draws into, on the WebGL2
/// path with an 8-bit canvas, where the scene color cannot hold a compute pass's own values.
fn fallback_target_format(declared: u32) -> u32 {
    let canvas = CanvasOutput {
        scene_color: SceneColor::EIGHT_BIT,
        antialias: Antialias::None,
        transparent: false,
    };
    let mut world = World::build(CpuCulledRenderer::new(CpuCulledConfig {
        canvas,
        multi_draw: true,
        ..CpuCulledConfig::default()
    }));
    let pass = Fullscreen {
        template: PASS_TEMPLATE,
        fallback: true,
        format: declared,
        history: false,
        layers: 1,
        steps: 1,
        reset: 0,
        source: PassSource::None,
        depth: false,
        values: [0.0; EFFECT_FLOATS],
        maps: EffectMaps::NONE,
    };
    let view = world
        .renderer
        .settings_mut()
        .add_named_view(
            View::fullscreen(
                pass,
                ViewTarget {
                    shown: true,
                    ..ViewTarget::default()
                },
            ),
            ViewNames {
                pass: "Fallback".into(),
                target: "fallback".into(),
                reads: Vec::new(),
            },
        )
        .unwrap();
    // A target that nothing shows is culled, so a screen reads this pass's texture.
    let shown = world.show(view);
    add_screen(&mut world, shown);
    world.renderer.check_graph().unwrap();
    let mut mock = MockBackend::default();
    let mut commands = Vec::new();
    for frame in 0..3 {
        commands.extend(world.step(&mut mock, frame == 0));
    }
    let label = pass_role::label(PassRole::Fullscreen, view.index() as u32);
    let target = commands
        .iter()
        .find_map(|(op, operands)| {
            (*op == Op::BeginRenderPass
                && operands.len() >= 2
                && (operands[operands.len() - 1] == label || operands[operands.len() - 2] == label))
                .then(|| operands[0])
        })
        .expect("the fallback pass draws");
    // The pass draws into a view of the target's only layer, so a view names its texture.
    let texture = commands
        .iter()
        .find_map(|(op, operands)| {
            (*op == Op::CreateTextureView && operands[0] == target && operands.len() > 1)
                .then(|| operands[1])
        })
        .unwrap_or(target);
    commands
        .iter()
        .find_map(|(op, operands)| {
            (*op == Op::CreateTexture && operands[0] == texture && operands.len() > 4)
                .then(|| operands[4])
        })
        .expect("the pass's target is made")
}

#[test]
fn a_fallback_pass_keeps_the_format_its_compute_pass_declares() {
    assert_eq!(
        fallback_target_format(format::RGBA16_FLOAT),
        format::RGBA16_FLOAT,
        "the fragment form writes its compute pass's format"
    );
    // A fragment form that declares no format keeps the scene's own.
    assert_eq!(
        fallback_target_format(0),
        format::RGBA8_UNORM_SRGB,
        "a pass without a declared format keeps the scene's"
    );
}

/// Records warm-up frames of `world`'s chain, then frames in which the passes' uniforms and the
/// effect's change every frame, and returns what those allocated.
fn uniform_allocations<B: FrameBuilder>(mut world: World<B>) -> u64 {
    let (posterized, echo) = chain(&mut world);
    let step = |world: &mut World<B>, last: u32| {
        while world.frame < last {
            world.frame += 1;
            let mut values = [0.0; EFFECT_FLOATS];
            values[0] = world.frame as f32;
            let settings = world.renderer.settings_mut();
            for view in [posterized, echo] {
                let textures = settings.views()[view.index()]
                    .fullscreen_pass()
                    .unwrap()
                    .maps
                    .textures;
                settings.set_fullscreen_values(view, &values, &textures);
            }
            let mut effect = settings.effects()[0];
            effect.values = values;
            settings.set_effect(0, Some(effect));
            world.record(false);
        }
    };
    world.record(true);
    step(&mut world, 12);
    CountingAllocator::arm();
    step(&mut world, 100);
    CountingAllocator::disarm()
}

#[test]
fn passes_whose_uniforms_change_every_frame_allocate_nothing() {
    let _only = CountingAllocator::exclusive();
    CountingAllocator::track_this_thread();
    let (webgpu, webgl2) = worlds(Antialias::Fxaa);
    assert_eq!(uniform_allocations(webgpu), 0, "WebGPU");
    assert_eq!(uniform_allocations(webgl2), 0, "WebGL2");
}

/// Replays frames of `world` with a full-screen pass of the scene color that only a screen shows.
fn replay_shown_echo<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    let echo = add_fullscreen(&mut world, "Echo", PassSource::SceneColor, EffectMaps::NONE);
    let texture = world.show(echo);
    add_screen(&mut world, texture);
    world.renderer.check_graph().unwrap();
    for frame in 0..4 {
        world.step(&mut mock, frame == 0);
    }
    let textures = world.renderer.settings().textures();
    assert_eq!(
        textures.ready_layer(texture),
        Some(0),
        "the screen shows the pass"
    );
}

#[test]
fn a_screen_samples_a_pass_that_runs_after_the_camera_on_both_paths() {
    let (webgpu, webgl2) = worlds(Antialias::Fxaa);
    replay_shown_echo(webgpu);
    replay_shown_echo(webgl2);
}

/// A full-screen pass and an effect that go, with a material whose end lets the engine free the
/// pipelines that nothing uses, and then come back in the same places with the same shaders. They
/// draw with new pipelines, as the old ones are gone.
fn passes_that_come_back_get_new_pipelines<B: FrameBuilder>(mut world: World<B>) {
    const EFFECT_TEMPLATE: u32 = PASS_TEMPLATE + 1;
    let mut mock = MockBackend::with_capabilities(Capabilities::MSAA_FLOAT16);
    let mut record = |world: &mut World<B>| {
        world.record(true);
        let commands = world.commands();
        mock.replay(world.renderer.list(world.frame).words())
            .unwrap();
        world.frame += 1;
        commands
    };
    let effect = Effect {
        template: EFFECT_TEMPLATE,
        depth: false,
        bloom: None,
        values: [0.0; EFFECT_FLOATS],
        maps: EffectMaps::NONE,
    };
    for round in 0..3 {
        let pass = add_fullscreen(&mut world, "Echo", PassSource::SceneColor, EffectMaps::NONE);
        let settings = world.renderer.settings_mut();
        settings.set_effect(0, Some(effect));
        let materials = settings.materials_mut();
        let material = materials.create(Shading::Unlit, 0, [1.0; 4]).unwrap();
        let commands = record(&mut world);
        for template in [PASS_TEMPLATE, EFFECT_TEMPLATE] {
            let made = commands
                .iter()
                .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template);
            assert_eq!(made.count(), 1, "template {template} in round {round}");
        }
        record(&mut world);
        let settings = world.renderer.settings_mut();
        settings.remove_view(pass);
        settings.set_effect(0, None);
        settings.materials_mut().destroy(material).unwrap();
        let commands = record(&mut world);
        assert_eq!(count(&commands, Op::DestroyPipeline), 2);
        record(&mut world);
    }
}

#[test]
fn a_pass_or_an_effect_that_comes_back_gets_a_new_pipeline() {
    for antialias in [Antialias::None, Antialias::Msaa] {
        let (webgpu, webgl2) = worlds(antialias);
        passes_that_come_back_get_new_pipelines(webgpu);
        passes_that_come_back_get_new_pipelines(webgl2);
    }
}

/// How the effects of a check draw as one: in a group of their own, or folded into the final pass.
#[derive(Clone, Copy)]
enum Joined {
    Group,
    Fold,
}

/// Two effects that join, of which the second goes and comes back, with a material whose end lets
/// the engine free the joined pipeline and the second effect's. Another effect then takes the second
/// one's place, with a joined shader of its own, while the first joined pipeline still lives. The
/// effects draw alone until the joined pipeline of the present ones is built.
fn joined_effects_draw_with_their_own_pipeline<B: FrameBuilder>(mut world: World<B>, how: Joined) {
    const FIRST: u32 = PASS_TEMPLATE + 1;
    const SECOND: u32 = PASS_TEMPLATE + 2;
    const JOINED: u32 = PASS_TEMPLATE + 3;
    const THIRD: u32 = PASS_TEMPLATE + 4;
    const OTHER_JOINED: u32 = PASS_TEMPLATE + 5;
    let mut mock = MockBackend::with_capabilities(Capabilities::MSAA_FLOAT16);
    let mut templates = std::collections::HashMap::new();
    // Records and replays a frame, and returns the effects' templates that it draws with.
    let mut frame = |world: &mut World<B>| {
        world.record(true);
        let commands = world.commands();
        mock.replay(world.renderer.list(world.frame).words())
            .unwrap();
        world.frame += 1;
        let mut drawn: Vec<u32> = Vec::new();
        for (op, o) in &commands {
            match op {
                Op::CreateRenderPipeline => {
                    templates.insert(o[0], o[1]);
                }
                Op::SetPipeline => drawn.extend(templates.get(&o[0]).filter(|&&t| t >= FIRST)),
                _ => {}
            }
        }
        drawn
    };
    let effect = |template| Effect {
        template,
        depth: false,
        bloom: None,
        values: [0.0; EFFECT_FLOATS],
        maps: EffectMaps::NONE,
    };
    let join = |world: &mut World<B>, template| {
        let settings = world.renderer.settings_mut();
        match how {
            Joined::Group => settings.set_effect_group(0, 2, template),
            Joined::Fold => settings.set_effect_fold(0, template),
        }
    };
    // Runs frames until the effects draw with `template`, which `alone` draw before.
    let mut settle = |world: &mut World<B>, alone: [u32; 2], template: u32| {
        let mut waited = 0;
        loop {
            let drawn = frame(world);
            if drawn == [template] {
                break;
            }
            assert_eq!(drawn, alone, "the effects draw alone before they join");
            waited += 1;
            assert!(waited < 10, "the effects never joined");
        }
        waited
    };
    world.pipelines_built = 0;
    let settings = world.renderer.settings_mut();
    settings.set_effect(0, Some(effect(FIRST)));
    settings.set_effect(1, Some(effect(SECOND)));
    join(&mut world, JOINED);
    settle(&mut world, [FIRST, SECOND], JOINED);
    world.pipelines_built = u32::MAX;
    for _ in 0..3 {
        let materials = world.renderer.settings_mut().materials_mut();
        let material = materials.create(Shading::Unlit, 0, [1.0; 4]).unwrap();
        settle(&mut world, [FIRST, SECOND], JOINED);
        let settings = world.renderer.settings_mut();
        settings.set_effect(1, None);
        settings.materials_mut().destroy(material).unwrap();
        join(&mut world, 0);
        settle(&mut world, [FIRST, FIRST], FIRST);
        let settings = world.renderer.settings_mut();
        settings.set_effect(1, Some(effect(SECOND)));
        join(&mut world, JOINED);
        let waited = settle(&mut world, [FIRST, SECOND], JOINED);
        assert!(waited > 0, "the second effect builds before the two join");
    }
    world
        .renderer
        .settings_mut()
        .set_effect(1, Some(effect(THIRD)));
    join(&mut world, OTHER_JOINED);
    let waited = settle(&mut world, [FIRST, THIRD], OTHER_JOINED);
    assert!(waited > 0, "the third effect builds before the two join");
}

#[test]
fn joined_effects_never_draw_with_a_pipeline_that_is_gone_or_of_other_effects() {
    for how in [Joined::Group, Joined::Fold] {
        for antialias in [Antialias::None, Antialias::Msaa] {
            let (webgpu, webgl2) = worlds(antialias);
            joined_effects_draw_with_their_own_pipeline(webgpu, how);
            joined_effects_draw_with_their_own_pipeline(webgl2, how);
        }
    }
}
