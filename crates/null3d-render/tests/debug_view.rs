//! Debug views on both frame builders, checked through the mock backend and by decoding the lists
//! they record: each view draws every mesh with the debug view template, in the variant and the
//! pipeline state of the view, the wireframe view draws each part's edge list, and the lit view
//! draws with the materials again. The light-map views draw with their own templates, and a change
//! of the debug switches of the material rows uploads every row.

mod common;

use common::World;
use null3d_core::layers::DEFAULT_LAYERS;
use null3d_core::lights::SunShadow;
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{Op, permutation, state_flags, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::debug_view::{DebugView, RowSwitches, row_switch};
use null3d_render::frame::FrameBuilder;

type Commands = [(Op, Vec<u32>)];

const LOW: u32 = permutation::DEBUG_VIEW_LOW;
const HIGH: u32 = permutation::DEBUG_VIEW_HIGH;

/// One cascade of 512 texels on each side, out to 30 m, on the default layer.
const SUN: SunShadow = SunShadow {
    cascades: 1,
    map_size: 512,
    bias: 0.5,
    angular_size: 0.0,
    normal_bias: 1.0,
    intensity: 1.0,
    distance: 30.0,
    auto: false,
    contact: 0.0,
    layers: DEFAULT_LAYERS,
    hero: None,
    hero_size: 0,
};

/// The permutation, without the bits that the device fixes, and the state flags of each debug view
/// pipeline that a frame's list creates.
fn debug_pipelines(commands: &Commands) -> Vec<(u32, u32)> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template::DEBUG_VIEW)
        .map(|(_, o)| (o[2] & !permutation::DEVICE, o[6]))
        .collect()
}

/// The index counts of the frame's single indexed draws.
fn indexed_counts(commands: &Commands) -> Vec<u32> {
    commands
        .iter()
        .filter(|(op, _)| *op == Op::DrawIndexed)
        .map(|(_, o)| o[0])
        .collect()
}

fn check<B: FrameBuilder>(mut world: World<B>, name: &str) {
    let mut mock = MockBackend::default();
    let lit = world.step(&mut mock, true);
    assert!(debug_pipelines(&lit).is_empty(), "{name}");
    let lit_draws = mock.draws;
    assert!(lit_draws > 0, "{name}");
    let lit_counts = indexed_counts(&lit);
    assert!(
        !world.renderer.settings_mut().set_debug_view(DebugView::Lit),
        "{name}: the scene draws lit already"
    );

    // The scene's materials are lit and unlit, both culling back faces.
    for (view, bits, state) in [
        (DebugView::Normals, 0, 0),
        (DebugView::Depth, LOW, 0),
        (
            DebugView::Overdraw,
            HIGH,
            state_flags::NO_DEPTH_TEST | state_flags::BLEND_ADDITIVE,
        ),
        (DebugView::Wireframe, LOW | HIGH, state_flags::LINE_LIST),
        (
            DebugView::Levels,
            permutation::DEBUG_VIEW_LEVELS | permutation::LOD_FADE,
            0,
        ),
    ] {
        assert!(world.renderer.settings_mut().set_debug_view(view), "{name}");
        let draws = mock.draws;
        let commands = world.step(&mut mock, true);
        let made = debug_pipelines(&commands);
        assert!(!made.is_empty(), "{name}: {view:?} makes its pipeline");
        for pipeline in made {
            assert_eq!(pipeline, (bits, state), "{name}: {view:?}");
        }
        assert!(mock.draws > draws, "{name}: {view:?} draws");
        if view == DebugView::Wireframe && !lit_counts.is_empty() {
            // Single draws take each part's edge list: two indices for each one of its triangles.
            let doubled: Vec<u32> = lit_counts.iter().map(|count| count * 2).collect();
            let mut counts = indexed_counts(&commands);
            counts.sort_unstable();
            let mut expected = doubled;
            expected.sort_unstable();
            assert_eq!(counts, expected, "{name}");
        }
    }

    // The lit view draws with the materials' pipelines again, which the GPU still has.
    assert!(
        world.renderer.settings_mut().set_debug_view(DebugView::Lit),
        "{name}"
    );
    let commands = world.step(&mut mock, true);
    assert!(debug_pipelines(&commands).is_empty(), "{name}");
    assert_eq!(indexed_counts(&commands), lit_counts, "{name}");
}

#[test]
fn each_view_draws_every_mesh_with_its_own_pipelines() {
    check(World::new(), "WebGPU");
    for multi_draw in [true, false] {
        let renderer = CpuCulledRenderer::new(CpuCulledConfig {
            multi_draw,
            ..CpuCulledConfig::default()
        });
        check(
            World::build(renderer),
            &format!("WebGL2, multi-draw {multi_draw}"),
        );
    }
}

/// The local shadows view draws a lit pair whose mesh receives shadows with the high bit, from a
/// spot light that has a tile, and every other pair white.
fn check_local_shadows<B: FrameBuilder>(mut world: World<B>, name: &str) {
    let mut mock = MockBackend::default();
    world.add_spot([0.0, 3.0, 0.0], 10.0);
    let both = flags::VISIBLE | flags::CAST_SHADOWS | flags::RECEIVE_SHADOWS;
    let commands: Vec<Command> = world
        .objects
        .iter()
        .map(|&object| Command::set_flags(object, both, both))
        .collect();
    world
        .scene
        .apply_commands(&commands, world.frame)
        .expect("the objects take the flags");
    world.step(&mut mock, true);
    assert!(
        world
            .renderer
            .settings_mut()
            .set_debug_view(DebugView::ShadowsLocal)
    );
    let commands = world.step(&mut mock, true);
    let made = debug_pipelines(&commands);
    assert!(!made.is_empty(), "{name}: the view makes its pipelines");
    let keys: Vec<u32> = made.iter().map(|(bits, _)| *bits).collect();
    assert!(
        keys.contains(&(permutation::RECEIVE_SHADOWS | HIGH)),
        "{name}: a receiver draws the local lights' coverage, keys {keys:?}"
    );
    assert!(
        keys.iter().any(|key| key & (LOW | HIGH) == (LOW | HIGH)),
        "{name}: a pair that receives no shadows shows white, keys {keys:?}"
    );
}

#[test]
fn the_local_shadows_view_keys_receivers_and_non_receivers_apart() {
    check_local_shadows(World::new(), "WebGPU");
    check_local_shadows(
        World::build(CpuCulledRenderer::new(CpuCulledConfig::default())),
        "WebGL2",
    );
}

/// The template and the permutation, without the bits that the device fixes, of each light-map
/// view pipeline that a frame's list creates.
fn light_map_pipelines(commands: &Commands) -> Vec<(u32, u32)> {
    commands
        .iter()
        .filter(|(op, o)| {
            *op == Op::CreateRenderPipeline
                && [template::LIGHT_MAP_VIEW, template::LIGHT_MAP_VIEW_MAPS].contains(&o[1])
        })
        .map(|(_, o)| (o[1], o[2] & !permutation::DEVICE))
        .collect()
}

/// The world's lit and unlit objects draw no light map, so they take the marker's template in
/// every light-map view. A light-mapped grid takes the view's own build of the template that binds
/// its maps, and a grid whose light map reads the second set, which its mesh lacks, takes the
/// fallback's build in the zero view. A light-mapped grid with parallax takes the builds with the
/// parallax and displacement bits. Under a sun that casts shadows, that grid casts with its own
/// template's caster builds in the lit view, which move its vertices, and through the shadow depth
/// template in the light-map views, which move none.
fn check_light_maps<B: FrameBuilder>(mut world: World<B>, name: &str) {
    let mut mock = MockBackend::default();
    world.add_light_mapped(4, false, 0);
    world.add_light_mapped(4, true, 0);
    world.add_parallax(4);
    world.renderer.settings_mut().set_sun_shadow(Some(SUN));
    let lit = world.step(&mut mock, true);
    assert_eq!(
        casters(&lit),
        [template::INSTANCED_STANDARD_MAPS],
        "{name}: the lit view's casters"
    );
    let mut made = Vec::new();
    for view in [
        DebugView::LightMap,
        DebugView::LightMapDirection,
        DebugView::LightMapZero,
    ] {
        assert!(world.renderer.settings_mut().set_debug_view(view), "{name}");
        let draws = mock.draws;
        let commands = world.step(&mut mock, true);
        assert!(debug_pipelines(&commands).is_empty(), "{name}: {view:?}");
        made.extend(light_map_pipelines(&commands));
        assert!(mock.draws > draws, "{name}: {view:?} draws");
        assert!(casters(&commands).is_empty(), "{name}: {view:?} casters");
    }
    made.sort_unstable();
    let maps = template::LIGHT_MAP_VIEW_MAPS;
    let moved = permutation::DISPLACEMENT | permutation::PARALLAX;
    assert_eq!(
        made,
        [
            (template::LIGHT_MAP_VIEW, 0),
            (maps, 0),
            (maps, LOW),
            (maps, HIGH),
            (maps, LOW | HIGH),
            (maps, moved),
            (maps, LOW | moved),
            (maps, HIGH | moved),
        ],
        "{name}"
    );
}

/// The templates of the pipelines of a template's own caster builds that a frame's list creates.
fn casters(commands: &Commands) -> Vec<u32> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[2] & permutation::CASTER != 0)
        .map(|(_, o)| o[1])
        .collect()
}

#[test]
fn the_light_map_views_bind_the_maps_of_light_mapped_pairs_and_mark_the_rest() {
    check_light_maps(World::new(), "WebGPU");
    check_light_maps(
        World::build(CpuCulledRenderer::new(CpuCulledConfig::default())),
        "WebGL2",
    );
}

/// A change of the debug switches of the material rows uploads every row again, and so does
/// their end, which restores the sketch's values on the GPU.
#[test]
fn a_change_of_the_row_switches_uploads_every_material_row() {
    let mut world = World::new();
    world.step(&mut MockBackend::default(), true);
    let settings = world.renderer.settings_mut();
    let every = Some(0..settings.materials().len());
    assert_eq!(settings.materials_mut().take_changed(), None);
    let on = RowSwitches::from_code(row_switch::NO_LIGHT_MAP_DIRECTIONS);
    settings.set_row_switches(on);
    assert_eq!(settings.materials_mut().take_changed(), every);
    settings.set_row_switches(on);
    assert_eq!(
        settings.materials_mut().take_changed(),
        None,
        "no change, no upload"
    );
    settings.set_row_switches(RowSwitches::default());
    assert_eq!(settings.materials_mut().take_changed(), every);
}

#[test]
fn debug_views_clear_to_black_and_draw_without_tone_mapping_or_a_background() {
    let mut world = World::new();
    let settings = world.renderer.settings_mut();
    settings.set_background([0.5, 0.25, 0.125]);
    let output = settings.output();
    settings.set_debug_view(DebugView::Depth);
    let shown = settings.drawn_output();
    assert_eq!(shown.exposure, 1.0);
    assert_eq!(shown.tone_mapping, null3d_render::output::ToneMapping::None);
    assert_eq!(settings.output(), output, "the scene keeps its own output");
    settings.set_debug_view(DebugView::Lit);
    assert_eq!(settings.drawn_output(), output);
}
