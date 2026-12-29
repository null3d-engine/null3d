//! Decals, drawn by both frame builders: an object whose material is a decal's draws in the decal
//! pass after the camera's opaque pass, with the decal templates, which read the scene's depth
//! through a group of their own. It draws in no other pass. Without a decal, the frame records
//! none of it. Checked through the mock backend, which rejects what a real GPU would, and by
//! decoding the lists.

mod common;

use common::{World, grid};
use null3d_core::scene::Command;
use null3d_gpu::drawlist::{Op, format, layout, permutation, state_flags, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::FrameBuilder;
use null3d_render::geometry::Geometry;
use null3d_render::materials::{Shading, decal_mode, feature, param};

/// The operands of each pipeline that a frame's commands create with a decal template.
fn decal_pipelines(commands: &[(Op, Vec<u32>)]) -> Vec<Vec<u32>> {
    commands
        .iter()
        .filter(|(op, o)| {
            *op == Op::CreateRenderPipeline
                && (o[1] == template::DECAL || o[1] == template::DECAL_MAPS)
        })
        .map(|(_, o)| o.clone())
        .collect()
}

/// The groups of the scene's depth that a frame's commands create, by their layouts.
fn depth_groups(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    commands
        .iter()
        .filter(|(op, o)| {
            *op == Op::CreateBindGroup
                && (o[1] == layout::DECAL_DEPTH || o[1] == layout::DECAL_DEPTH_MS)
        })
        .map(|(_, o)| o[1])
        .collect()
}

/// The place in a frame's commands of the first draw with the pipeline `id`, if any.
fn first_draw_with(commands: &[(Op, Vec<u32>)], id: u32) -> Option<usize> {
    let mut current = None;
    commands.iter().enumerate().find_map(|(k, (op, o))| {
        match op {
            Op::SetPipeline => current = Some(o[0]),
            Op::DrawIndexed | Op::MultiDrawIndexed if current == Some(id) => return Some(k),
            _ => {}
        }
        None
    })
}

/// Records three frames, and returns the commands of each.
fn frames<B: FrameBuilder>(
    world: &mut World<B>,
    mock: &mut MockBackend,
) -> Vec<Vec<(Op, Vec<u32>)>> {
    (0..3).map(|k| world.step(mock, k == 0)).collect()
}

fn check<B: FrameBuilder>(mut world: World<B>) {
    let plane = grid(1, 1);
    let mut mock = MockBackend::default();
    // A scene without decals records nothing of them.
    world.add_object(&plane, Shading::Lit);
    for commands in &frames(&mut world, &mut mock) {
        assert!(decal_pipelines(commands).is_empty());
        assert!(depth_groups(commands).is_empty());
    }

    // A decal: its object draws with the decal template alone.
    world.add_object_with(&plane, Shading::Lit, feature::DECAL);
    let decal = frames(&mut world, &mut mock);
    let made: Vec<Vec<u32>> = decal.iter().flat_map(|c| decal_pipelines(c)).collect();
    assert_eq!(made.len(), 1, "one decal pipeline: {made:?}");
    let pipeline = &made[0];
    assert_eq!(pipeline[1], template::DECAL);
    assert_eq!(
        pipeline[4],
        format::NONE,
        "the decal pass has no depth target"
    );
    let state = pipeline[6];
    let wanted = state_flags::CULL_FRONT | state_flags::NO_DEPTH_TEST | state_flags::BLEND_NORMAL;
    assert_eq!(state & wanted, wanted, "back faces, no depth test, blended");
    assert_eq!(
        decal.iter().map(|c| depth_groups(c).len()).sum::<usize>(),
        1,
        "the depth's group is made once"
    );
    // Each frame draws the decal with its pipeline, after the opaque objects.
    let last = decal.last().unwrap();
    let drawn = first_draw_with(last, pipeline[0]).expect("the decal draws");
    // The opaque pass draws first: from its bundle on WebGPU, or with draws on WebGL2.
    let opaque = last
        .iter()
        .position(|(op, _)| {
            matches!(
                op,
                Op::ExecuteBundles | Op::DrawIndexed | Op::MultiDrawIndexed
            )
        })
        .unwrap();
    assert!(opaque < drawn, "the opaque objects draw first");
}

/// The pipelines that a frame's commands create to draw objects again after the decals: they pass
/// where the depth equals or is nearer, and write none.
fn redraw_pipelines(commands: &[(Op, Vec<u32>)]) -> Vec<Vec<u32>> {
    let redraw = state_flags::DEPTH_OR_EQUAL | state_flags::NO_DEPTH_WRITE;
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[6] & redraw == redraw)
        .map(|(_, o)| o.clone())
        .collect()
}

fn check_layers<B: FrameBuilder>(mut world: World<B>) {
    let plane = grid(1, 1);
    let mut mock = MockBackend::default();
    world.add_object_with(&plane, Shading::Lit, feature::DECAL);
    // While decals mark every layer, nothing draws again.
    for commands in &frames(&mut world, &mut mock) {
        assert!(redraw_pipelines(commands).is_empty());
    }
    // An object on layer 1 too, which decals skip, draws again after them with the redraw's
    // pipelines.
    let walker = world.objects[0];
    world
        .scene
        .apply_commands(&[Command::set_layers(walker, 0b11)], world.frame)
        .unwrap();
    world.renderer.settings_mut().set_decal_layers(!0b10);
    let skipped = frames(&mut world, &mut mock);
    let made: Vec<Vec<u32>> = skipped.iter().flat_map(|c| redraw_pipelines(c)).collect();
    assert!(!made.is_empty(), "the skipped object's pipeline is made");
    let last = skipped.last().unwrap();
    assert!(
        made.iter().any(|p| first_draw_with(last, p[0]).is_some()),
        "the skipped object draws again"
    );
    // Back to every layer: the frame draws nothing again.
    world.renderer.settings_mut().set_decal_layers(!0);
    let last = frames(&mut world, &mut mock).pop().unwrap();
    assert!(made.iter().all(|p| first_draw_with(&last, p[0]).is_none()));
}

#[test]
fn objects_on_layers_that_decals_skip_draw_again_on_webgpu() {
    check_layers(World::new());
}

#[test]
fn objects_on_layers_that_decals_skip_draw_again_on_webgl2() {
    check_layers(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

/// The texture that the redraw's frame group binds at the binding of the shadow tint map.
fn tint_of_redraw(all: &[Vec<(Op, Vec<u32>)>]) -> u32 {
    let last = all.last().unwrap();
    let drawn = all
        .iter()
        .flat_map(|c| redraw_pipelines(c))
        .find_map(|p| first_draw_with(last, p[0]))
        .expect("the skipped object draws again");
    let bound = last[..drawn]
        .iter()
        .rev()
        .find(|(op, o)| *op == Op::SetBindGroup && o[0] == 0)
        .map(|(_, o)| o[1])
        .unwrap();
    let group = all
        .iter()
        .flatten()
        .rfind(|(op, o)| *op == Op::CreateBindGroup && o[0] == bound)
        .map(|(_, o)| o.clone())
        .expect("the frames make the group");
    entries(&group)
        .into_iter()
        .find(|e| e[0] == SHADOW_TINT)
        .expect("the group binds a texture there")[2]
}

/// The frame group's binding of the shadow tint map, which the lit shaders read as the copy of the
/// opaque color while no material casts a tinted shadow.
const SHADOW_TINT: u32 = 15;

/// The texture that holds the shadow tint map: the layered one of eight-bit color that the frames
/// draw the casters' colors into.
fn tint_map(all: &[Vec<(Op, Vec<u32>)>]) -> u32 {
    let made: Vec<u32> = all
        .iter()
        .flatten()
        .filter(|(op, o)| {
            *op == Op::CreateTexture && o[4] == format::RGBA8_UNORM && o[1] == TINT_MAP_SIZE
        })
        .map(|(_, o)| o[0])
        .collect();
    assert_eq!(made.len(), 1, "one tint map: {made:?}");
    made[0]
}

/// The texels on each side of the tint map of the common sun's shadows.
const TINT_MAP_SIZE: u32 = 1024;

/// An object that draws again after the decals reads the shadow tint map as the opaque pass does,
/// so its tinted shadows keep their colors.
fn check_redraw_reads_the_tint<B: FrameBuilder>(mut world: World<B>) {
    let plane = grid(1, 1);
    let mut mock = MockBackend::default();
    world.add_object_with(&plane, Shading::Lit, feature::DECAL);
    world.cast_sun_shadows(1);
    let red = [0.8, 0.1, 0.1];
    let settings = world.renderer.settings_mut();
    settings
        .materials_mut()
        .set(1, param::SHADOW_TRANSMISSION, &red)
        .unwrap();
    settings.set_decal_layers(!0b10);
    let walker = world.objects[0];
    let commands = [Command::set_layers(walker, 0b11)];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    let all = frames(&mut world, &mut mock);
    assert_eq!(tint_of_redraw(&all), tint_map(&all));
}

#[test]
fn a_redraw_after_the_decals_reads_the_shadow_tint_on_webgpu() {
    check_redraw_reads_the_tint(World::new());
}

#[test]
fn a_redraw_after_the_decals_reads_the_shadow_tint_on_webgl2() {
    check_redraw_reads_the_tint(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

/// A scattering object that draws again after the decals keeps the build with the lookup for light
/// under the surface, which it draws with while the subsurface blur has no taps.
fn check_redraw_keeps_the_lookup<B: FrameBuilder>(mut world: World<B>) {
    let plane = grid(1, 1);
    let mut mock = MockBackend::default();
    let skin = world.add_object_at(&plane, Shading::Lit, feature::SUBSURFACE, [0.0; 3]);
    world.add_object_with(&plane, Shading::Lit, feature::DECAL);
    let settings = world.renderer.settings_mut();
    settings.set_subsurface_taps(0);
    settings.set_decal_layers(!0b10);
    let commands = [Command::set_layers(skin, 0b11)];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    let all = frames(&mut world, &mut mock);
    let last = all.last().unwrap();
    let templates: Vec<u32> = all
        .iter()
        .flat_map(|c| redraw_pipelines(c))
        .filter(|p| first_draw_with(last, p[0]).is_some())
        .map(|p| p[1])
        .collect();
    assert_eq!(templates, [template::INSTANCED_LIT_LOOKUP]);
}

#[test]
fn a_redraw_after_the_decals_keeps_the_subsurface_lookup_on_webgpu() {
    check_redraw_keeps_the_lookup(World::new());
}

#[test]
fn a_redraw_after_the_decals_keeps_the_subsurface_lookup_on_webgl2() {
    check_redraw_keeps_the_lookup(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

/// The operands of each group of `layout` that a frame's commands create.
fn groups_of(commands: &[(Op, Vec<u32>)], layout: u32) -> Vec<Vec<u32>> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateBindGroup && o[1] == layout)
        .map(|(_, o)| o.clone())
        .collect()
}

/// The entries of a group that a command creates: each one's binding, kind and object.
fn entries(group: &[u32]) -> Vec<&[u32]> {
    group[3..].chunks(5).collect()
}

/// The frame group's binding of the light probe grids' texture, which no decal build reads.
const UNREAD_BY_DECALS: [u32; 1] = [10];

#[test]
fn decals_bind_the_frame_group_without_the_textures_they_never_read_on_webgpu() {
    let plane = grid(1, 1);
    let mut world = World::new();
    let mut mock = MockBackend::default();
    world.add_object(&plane, Shading::Lit);
    let plain = frames(&mut world, &mut mock);
    for commands in &plain {
        assert!(groups_of(commands, layout::DECAL_FRAME).is_empty());
    }
    let camera = groups_of(&plain[0], layout::FRAME).swap_remove(0);

    // The decal pass's frame group binds the camera's without the grid, so a decal with maps reads
    // 16 sampled textures in its fragment stage, within WebGPU's 16. The copy of the opaque color
    // stays: the reflections' lit code reads it in every lit build.
    world.add_object_with(&plane, Shading::Lit, feature::DECAL);
    let decal = frames(&mut world, &mut mock);
    let made: Vec<Vec<u32>> = decal
        .iter()
        .flat_map(|c| groups_of(c, layout::DECAL_FRAME))
        .collect();
    assert_eq!(made.len(), 1, "the decal frame group is made once");
    let kept: Vec<&[u32]> = entries(&camera)
        .into_iter()
        .filter(|e| !UNREAD_BY_DECALS.contains(&e[0]))
        .collect();
    assert_eq!(entries(&made[0]), kept);
    assert_eq!(made[0][2] as usize, kept.len());

    // The decal pass binds it at group 0 before it draws.
    let last = decal.last().unwrap();
    let pipeline = decal
        .iter()
        .flat_map(|c| decal_pipelines(c))
        .next()
        .unwrap();
    let drawn = first_draw_with(last, pipeline[0]).expect("the decal draws");
    let bound = last[..drawn]
        .iter()
        .rev()
        .find(|(op, o)| *op == Op::SetBindGroup && o[0] == 0)
        .map(|(_, o)| o[1]);
    assert_eq!(bound, Some(made[0][0]));

    // New render targets make the camera's frame group again, and the decals' with it.
    world.canvas = (800, 450);
    let resized = world.step(&mut mock, false);
    assert_eq!(groups_of(&resized, layout::DECAL_FRAME).len(), 1);
}

/// The state bits that every decal's pipeline holds, apart from its blend.
const DECAL_STATE: u32 =
    state_flags::CULL_FRONT | state_flags::NO_DEPTH_TEST | state_flags::NO_DEPTH_WRITE;

/// Records a world whose only decal uses `mode`, and checks the pipelines that the mode builds and
/// the order that the decal pass draws them in. A multiply decal builds and draws one unlit tint
/// pipeline with the multiply blend; a gloss decal builds and draws one gloss pipeline with the
/// additive blend; a stain builds both and draws its tint before its gloss.
fn check_modes<B: FrameBuilder>(new_world: impl Fn() -> World<B>) {
    let plane = grid(1, 1);
    for (mode, want) in [
        (
            decal_mode::MULTIPLY,
            vec![(permutation::DECAL_TINT, state_flags::BLEND_MULTIPLY)],
        ),
        (
            decal_mode::GLOSS,
            vec![(permutation::DECAL_GLOSS, state_flags::BLEND_ADDITIVE)],
        ),
        (
            decal_mode::STAIN,
            vec![
                (permutation::DECAL_TINT, state_flags::BLEND_MULTIPLY),
                (permutation::DECAL_GLOSS, state_flags::BLEND_ADDITIVE),
            ],
        ),
    ] {
        let mut world = new_world();
        let mut mock = MockBackend::default();
        world.add_object_with(&plane, Shading::Lit, feature::DECAL);
        let material = world.renderer.settings().materials().len() - 1;
        world
            .renderer
            .settings_mut()
            .materials_mut()
            .set(material, param::DECAL_MODE, &[mode as f32])
            .unwrap();
        let recorded = frames(&mut world, &mut mock);
        let made: Vec<Vec<u32>> = recorded.iter().flat_map(|c| decal_pipelines(c)).collect();
        assert_eq!(made.len(), want.len(), "mode {mode}: one pipeline per pass");
        // Pipelines are made in the order that the layout asks for them, which need not be the
        // order that the decal pass draws them in, so each is named by its build.
        let mut by_bits = std::collections::BTreeMap::new();
        for pipeline in &made {
            assert_eq!(pipeline[1], template::DECAL);
            let word = pipeline[2];
            let bits = word & (permutation::DECAL_TINT | permutation::DECAL_GLOSS);
            assert_ne!(bits, 0, "mode {mode}: a build of the decal's mode");
            assert_ne!(
                bits,
                permutation::DECAL_TINT | permutation::DECAL_GLOSS,
                "mode {mode}: one build per pipeline"
            );
            let blend = want
                .iter()
                .find_map(|&(want_bits, blend)| (want_bits == bits).then_some(blend))
                .unwrap_or_else(|| panic!("mode {mode}: unexpected build {bits:#x}"));
            let state = pipeline[6];
            assert_eq!(state & DECAL_STATE, DECAL_STATE, "mode {mode}: decal state");
            assert_eq!(state & state_flags::BLEND, blend, "mode {mode}: blend");
            by_bits.insert(bits, pipeline[0]);
        }
        for &(bits, _) in &want {
            assert!(
                by_bits.contains_key(&bits),
                "mode {mode}: build {bits:#x} draws"
            );
        }
        // The last frame draws each pass once, and a stain's tint pass comes before its gloss.
        let last = recorded.last().unwrap();
        let tint = by_bits.get(&permutation::DECAL_TINT).copied();
        let gloss = by_bits.get(&permutation::DECAL_GLOSS).copied();
        for (bits, id) in &by_bits {
            first_draw_with(last, *id)
                .unwrap_or_else(|| panic!("mode {mode}: build {bits:#x} draws"));
        }
        if let (Some(tint), Some(gloss)) = (tint, gloss) {
            let tint_at = first_draw_with(last, tint).unwrap();
            let gloss_at = first_draw_with(last, gloss).unwrap();
            assert!(
                tint_at < gloss_at,
                "mode {mode}: the tint draws before the gloss ({tint_at} against {gloss_at})"
            );
        }
    }
    // A replace decal draws once with neither build and the normal blend.
    let mut world = new_world();
    let mut mock = MockBackend::default();
    world.add_object_with(&plane, Shading::Lit, feature::DECAL);
    let recorded = frames(&mut world, &mut mock);
    let made: Vec<Vec<u32>> = recorded.iter().flat_map(|c| decal_pipelines(c)).collect();
    assert_eq!(made.len(), 1);
    assert_eq!(
        made[0][2] & (permutation::DECAL_TINT | permutation::DECAL_GLOSS),
        0
    );
    assert_eq!(made[0][6] & state_flags::BLEND, state_flags::BLEND_NORMAL);
}

#[test]
fn decal_modes_build_and_draw_their_pipelines_on_webgpu() {
    check_modes(World::new);
}

#[test]
fn decal_modes_build_and_draw_their_pipelines_on_webgl2() {
    for multi_draw in [true, false] {
        check_modes(|| {
            World::build(CpuCulledRenderer::new(CpuCulledConfig {
                multi_draw,
                ..CpuCulledConfig::default()
            }))
        });
    }
}

/// The decal draws of a frame in order, each named by the build bits of the pipeline that draws it:
/// the decal pass draws each sorted run's passes one after the next.
fn decal_draw_order(commands: &[(Op, Vec<u32>)], made: &[Vec<u32>]) -> Vec<u32> {
    let builds: std::collections::BTreeMap<u32, u32> = made
        .iter()
        .map(|p| {
            (
                p[0],
                p[2] & (permutation::DECAL_TINT | permutation::DECAL_GLOSS),
            )
        })
        .collect();
    let mut current = None;
    let mut order = Vec::new();
    for (op, o) in commands {
        match op {
            Op::SetPipeline => current = Some(o[0]),
            Op::DrawIndexed | Op::MultiDrawIndexed => {
                if let Some(bits) = current.and_then(|id| builds.get(&id)) {
                    order.push(*bits);
                }
            }
            _ => {}
        }
    }
    order
}

/// Adds a decal object at the camera's center with its own material in `mode`.
fn add_mode_decal<B: FrameBuilder>(world: &mut World<B>, mesh: &Geometry, mode: u32) {
    world.add_object_at(mesh, Shading::Lit, feature::DECAL, [0.0, 0.0, 0.0]);
    let material = world.renderer.settings().materials().len() - 1;
    world
        .renderer
        .settings_mut()
        .materials_mut()
        .set(material, param::DECAL_MODE, &[mode as f32])
        .unwrap();
}

/// Checks that overlapping decals keep their own passes in scene order, and that a stain batch with
/// row colors draws both of its passes with the row-values builds.
fn check_mode_order<B: FrameBuilder>(new_world: impl Fn() -> World<B>) {
    let plane = grid(1, 1);
    let tint = permutation::DECAL_TINT;
    let gloss = permutation::DECAL_GLOSS;
    for (modes, want) in [
        (
            vec![decal_mode::STAIN, decal_mode::STAIN],
            vec![tint, gloss, tint, gloss],
        ),
        (
            vec![decal_mode::STAIN, decal_mode::MULTIPLY],
            vec![tint, gloss, tint],
        ),
        (
            vec![decal_mode::MULTIPLY, decal_mode::STAIN],
            vec![tint, tint, gloss],
        ),
    ] {
        let mut world = new_world();
        let mut mock = MockBackend::default();
        for &mode in &modes {
            add_mode_decal(&mut world, &plane, mode);
        }
        let recorded = frames(&mut world, &mut mock);
        let made: Vec<Vec<u32>> = recorded.iter().flat_map(|c| decal_pipelines(c)).collect();
        let order = decal_draw_order(recorded.last().unwrap(), &made);
        assert_eq!(order, want, "modes {modes:?}");
    }
    // A stain batch of rows with colors draws its tint and then its gloss, both reading the rows'
    // colors.
    let mut world = new_world();
    let mut mock = MockBackend::default();
    let mesh = world.batches.get(world.batch).unwrap().mesh();
    let material = world
        .renderer
        .settings_mut()
        .materials_mut()
        .create(Shading::Lit, feature::DECAL, [1.0; 4])
        .unwrap()
        + 1;
    world
        .renderer
        .settings_mut()
        .materials_mut()
        .set(material - 1, param::DECAL_MODE, &[decal_mode::STAIN as f32])
        .unwrap();
    let rows = 4;
    let batch = world
        .batches
        .create(rows, false, true, mesh, material, 0.9)
        .unwrap();
    let batch_ref = world.batches.get_mut(batch).unwrap();
    for row in 0..rows as usize {
        batch_ref.colors_mut()[row * 4..row * 4 + 4].copy_from_slice(&[0.5, 0.25, 1.0, 0.75]);
    }
    batch_ref.mark_dirty(0, rows).unwrap();
    let recorded = frames(&mut world, &mut mock);
    let made: Vec<Vec<u32>> = recorded.iter().flat_map(|c| decal_pipelines(c)).collect();
    assert_eq!(made.len(), 2, "a stain batch builds its tint and gloss");
    for pipeline in &made {
        assert_ne!(
            pipeline[2] & permutation::ROW_VALUES,
            0,
            "the batch's decal reads its rows' colors"
        );
    }
    let order = decal_draw_order(recorded.last().unwrap(), &made);
    assert_eq!(order, vec![tint, gloss]);
}

#[test]
fn decal_modes_keep_their_order_and_row_colors_on_webgpu() {
    check_mode_order(World::new);
}

#[test]
fn decal_modes_keep_their_order_and_row_colors_on_webgl2() {
    for multi_draw in [true, false] {
        check_mode_order(|| {
            World::build(CpuCulledRenderer::new(CpuCulledConfig {
                multi_draw,
                ..CpuCulledConfig::default()
            }))
        });
    }
}

#[test]
fn decals_draw_after_the_opaque_objects_only_while_one_exists_on_webgpu() {
    check(World::new());
}

#[test]
fn decals_draw_after_the_opaque_objects_only_while_one_exists_on_webgl2() {
    for multi_draw in [true, false] {
        let config = CpuCulledConfig {
            multi_draw,
            ..CpuCulledConfig::default()
        };
        check(World::build(CpuCulledRenderer::new(config)));
    }
}

/// The decal and redraw passes share the transparent pass's upload, so they skip a rewrite of
/// their sorted instances on the same terms: once while the scene is still, and again when the
/// camera moves.
#[test]
fn the_decal_and_redraw_instances_write_once_while_the_scene_is_still() {
    use null3d_render::gpu_driven::{DECAL_INSTANCES, REDRAW_INSTANCES};

    let plane = grid(1, 1);
    // A static batch, so the redraw pass of the world's own opaque rows can settle.
    let mut world = World::build_still(null3d_render::gpu_driven::GpuDrivenRenderer::new(
        null3d_render::gpu_driven::RendererConfig::default(),
    ));
    let mut mock = MockBackend::default();
    world.add_object_with(&plane, Shading::Lit, feature::DECAL);
    // A layer that decals skip draws an object again, so the redraw pass has rows of its own.
    let decal = world.objects[0];
    world
        .scene
        .apply_commands(&[Command::set_layers(decal, 0b11)], world.frame)
        .unwrap();
    world.renderer.settings_mut().set_decal_layers(!0b10);
    let wrote = |commands: &[(Op, Vec<u32>)], buffer: u32| {
        commands
            .iter()
            .any(|(op, o)| *op == Op::WriteBuffer && o[0] == buffer)
    };

    let mut decals = 0;
    let mut redraws = 0;
    for k in 0..6 {
        let commands = world.step(&mut mock, k == 0);
        decals += usize::from(wrote(&commands, DECAL_INSTANCES));
        redraws += usize::from(wrote(&commands, REDRAW_INSTANCES));
    }
    assert_eq!(
        decals, 1,
        "the decal instances write once while nothing moves"
    );
    assert_eq!(redraws, 1, "so do the redraw instances");

    // A camera that moves changes every cell offset, so both passes write again.
    world
        .scene
        .set_position(world.camera, [0.0, 0.0, 19.0])
        .unwrap();
    let commands = world.step(&mut mock, false);
    assert!(
        wrote(&commands, DECAL_INSTANCES),
        "a camera move writes the decals"
    );
    assert!(wrote(&commands, REDRAW_INSTANCES), "and the redraws");
    let commands = world.step(&mut mock, false);
    assert!(
        !wrote(&commands, DECAL_INSTANCES),
        "then the decals are still"
    );
    assert!(
        !wrote(&commands, REDRAW_INSTANCES),
        "and so are the redraws"
    );
}
