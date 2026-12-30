//! Backgrounds, drawn by both frame builders: the background's pipeline, and its draw in the
//! camera's opaque pass once a texture's texels are on the GPU, for a texture, a cube map of six
//! images and the sky, checked through the mock backend, which rejects what a real GPU would. The
//! background draws after the opaque objects behind the depth test, or before them with no depth
//! test while an opaque material writes no depth.

mod common;

use common::{World, count, grid, map_desc};
use null3d_core::handle::Handle;
use null3d_gpu::drawlist::{Op, format, layout, sizes, state_flags, template};
use null3d_gpu::mock::MockBackend;
use null3d_gpu::pass_role::{self, PassRole};
use null3d_render::background::{Background, BackgroundSource, Sky};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::debug_view::DebugView;
use null3d_render::frame::FrameBuilder;
use null3d_render::materials::{Shading, feature};
use null3d_render::mirror::Mirror;
use null3d_render::physical_sky::Atmosphere;
use null3d_render::view::{View, ViewId};

/// The size of the test's textures.
const SIZE: u32 = 16;

/// The depth state of a background drawn after the opaque objects, where none wrote depth.
const LAST: u32 = state_flags::DEPTH_OR_EQUAL | state_flags::NO_DEPTH_WRITE;
/// The depth state of a background drawn before the opaque objects.
const FIRST: u32 = state_flags::NO_DEPTH_TEST;

/// Makes a texture of the test's size with an image on its way, the scene's background.
fn add_background<B: FrameBuilder>(world: &mut World<B>) -> Handle {
    let settings = world.renderer.settings_mut();
    let textures = settings.textures_mut();
    let texture = textures.create(map_desc(SIZE)).unwrap();
    textures.set_image(texture, SIZE, SIZE, 0).unwrap();
    settings.set_background_source(Some(background(BackgroundSource::Texture(texture))));
    texture
}

/// A background of `source` at its defaults.
fn background(source: BackgroundSource) -> Background {
    Background {
        source,
        intensity: 1.0,
        blur: 0.0,
        rotation: [0.0; 3],
        sun_visibility: 1.0,
    }
}

/// The ids of the background pipelines that a frame's list creates. Each draws with the depth
/// state `depth`.
fn background_pipelines(commands: &[(Op, Vec<u32>)], depth: u32) -> Vec<u32> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template::BACKGROUND)
        .map(|(_, o)| {
            assert_eq!(o[6], depth);
            o[0]
        })
        .collect()
}

/// The ids of the cloud tier's pipelines that a frame's list creates: the sky's depth state, and a
/// blend over the sky that the march's coverage sets.
fn cloud_pipelines(commands: &[(Op, Vec<u32>)], depth: u32) -> Vec<u32> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template::BACKGROUND_CLOUDS)
        .map(|(_, o)| {
            assert_eq!(
                o[6],
                depth | state_flags::CULL_NONE | state_flags::BLEND_NORMAL
            );
            o[0]
        })
        .collect()
}

/// The commands that draw objects.
const DRAWS: [Op; 5] = [
    Op::Draw,
    Op::DrawIndexed,
    Op::DrawIndexedIndirect,
    Op::MultiDrawIndexed,
    Op::ExecuteBundles,
];

/// The draws of the render pass in which the background's `pipeline` draws: those before the
/// background, and those after its draw.
fn draws_around(commands: &[(Op, Vec<u32>)], pipeline: u32) -> (usize, usize) {
    let set = commands
        .iter()
        .position(|(op, o)| *op == Op::SetPipeline && o[0] == pipeline)
        .expect("the background draws");
    let begin = commands[..set]
        .iter()
        .rposition(|(op, _)| *op == Op::BeginRenderPass)
        .expect("the background draws inside a render pass");
    let draw = set
        + commands[set..]
            .iter()
            .position(|(op, _)| *op == Op::Draw)
            .unwrap();
    let end = draw
        + commands[draw..]
            .iter()
            .position(|(op, _)| *op == Op::EndRenderPass)
            .unwrap();
    let count =
        |range: &[(Op, Vec<u32>)]| range.iter().filter(|(op, _)| DRAWS.contains(op)).count();
    (
        count(&commands[begin..set]),
        count(&commands[draw + 1..end]),
    )
}

/// The background's draw in a frame's list: the draw after `SetPipeline` of `pipeline`, with the
/// texture's group that it binds at index 1.
fn background_draw(
    commands: &[(Op, Vec<u32>)],
    pipeline: u32,
    group_index: u32,
) -> Option<(u32, Vec<u32>)> {
    let set = commands
        .iter()
        .position(|(op, o)| *op == Op::SetPipeline && o[0] == pipeline)?;
    let after = &commands[set..];
    let group = after
        .iter()
        .find(|(op, o)| *op == Op::SetBindGroup && o[0] == group_index)
        .map(|(_, o)| o[1])
        .expect("the background binds a group at the named index");
    let (_, draw) = after.iter().find(|(op, _)| *op == Op::Draw)?;
    Some((group, draw.clone()))
}

/// Steps a world that draws a background through its texture's life, on either frame builder.
fn draws_once_the_texels_are_on_the_gpu<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.add_object(&grid(1, 1), Shading::Lit);
    let texture = add_background(&mut world);
    let commands = world.step(&mut mock, true);
    let pipelines = background_pipelines(&commands, LAST);
    assert_eq!(
        pipelines.len(),
        1,
        "the pipeline builds while the texture loads"
    );
    let pipeline = pipelines[0];
    assert_eq!(
        background_draw(&commands, pipeline, 2),
        None,
        "no texels yet"
    );

    world.arrive(&mut mock, 1, SIZE);
    let commands = world.step(&mut mock, false);
    assert_eq!(count(&commands, Op::UploadImage), 1);
    assert!(
        background_pipelines(&commands, LAST).is_empty(),
        "made once"
    );
    let store = world.renderer.settings().textures();
    let group = store.group_id(texture).unwrap();
    let layer = store.ready_layer(texture).unwrap();
    assert_eq!(
        background_draw(&commands, pipeline, 2),
        Some((group, vec![3, 1, layer * 3, 0])),
        "one triangle, whose first vertex names the layer"
    );
    let (before, after) = draws_around(&commands, pipeline);
    assert!(before > 0, "the object draws first");
    assert_eq!(after, 0, "the background ends the opaque pass");
    let draws = mock.draws;
    world.step(&mut mock, false);
    let with_background = mock.draws - draws;

    // Once the texture is destroyed, the view shows the background color.
    let settings = world.renderer.settings_mut();
    settings
        .textures_mut()
        .destroy(texture, world.frame)
        .unwrap();
    let draws = mock.draws;
    let commands = world.step(&mut mock, false);
    assert_eq!(background_draw(&commands, pipeline, 2), None);
    assert_eq!(
        with_background - (mock.draws - draws),
        2,
        "each of the two replays drew the background once"
    );
    assert_eq!(
        world.renderer.settings().background(),
        Some(background(BackgroundSource::Texture(texture))),
        "the scene keeps its choice"
    );
}

#[test]
fn the_background_draws_once_its_texels_are_on_the_gpu_on_webgpu() {
    draws_once_the_texels_are_on_the_gpu(World::new());
}

#[test]
fn the_background_draws_once_its_texels_are_on_the_gpu_on_webgl2() {
    for multi_draw in [true, false] {
        draws_once_the_texels_are_on_the_gpu(World::build(CpuCulledRenderer::new(
            CpuCulledConfig {
                multi_draw,
                ..CpuCulledConfig::default()
            },
        )));
    }
}

#[test]
fn a_scene_without_a_background_texture_makes_no_background_pipeline() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    let texture = add_background(&mut world);
    world.renderer.settings_mut().set_background_source(None);
    let commands = world.step(&mut mock, true);
    assert!(background_pipelines(&commands, LAST).is_empty());
    world.arrive(&mut mock, 1, SIZE);
    let commands = world.step(&mut mock, false);
    assert_eq!(
        count(&commands, Op::UploadImage),
        1,
        "the texture still uploads"
    );
    assert!(background_pipelines(&commands, LAST).is_empty());
    assert!(
        !commands
            .iter()
            .any(|(op, o)| *op == Op::Draw && o[0] == 3 && o[1] == 1),
        "no background draw"
    );
    assert!(world.renderer.settings().textures().is_live(texture));
}

/// The ids of the pipelines of `template` that a frame's list creates. Each draws both faces with
/// the depth state `depth`.
fn box_pipelines(commands: &[(Op, Vec<u32>)], template: u32, depth: u32) -> Vec<u32> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template)
        .map(|(_, o)| {
            assert_eq!(o[6], depth | state_flags::CULL_NONE);
            o[0]
        })
        .collect()
}

/// The ids of the sky layer's pipelines that a frame's list creates: the box's state, and a blend
/// over the sky by the layer's coverage.
fn layer_pipelines(commands: &[(Op, Vec<u32>)], depth: u32) -> Vec<u32> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == LAYER)
        .map(|(_, o)| {
            assert_eq!(
                o[6],
                depth | state_flags::CULL_NONE | state_flags::BLEND_NORMAL
            );
            o[0]
        })
        .collect()
}

/// The uniform buffer that the background's group binds, from the frame that made the group.
fn values_buffer(commands: &[(Op, Vec<u32>)]) -> u32 {
    let (_, words) = commands
        .iter()
        .find(|(op, o)| *op == Op::CreateBindGroup && o[1] == layout::BACKGROUND)
        .expect("the frame makes the background's group");
    assert_eq!(words[7], sizes::BACKGROUND_UNIFORM_BYTES);
    words[5]
}

/// The writes of the background's values into `buffer` in a frame's list.
fn value_writes(commands: &[(Op, Vec<u32>)], buffer: u32) -> usize {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == buffer)
        .count()
}

/// Steps a world through a cube map of six images, then the sky, on either frame builder: each
/// draws the box around the camera with the background's own group, writes its values once, and
/// writes them again only when they change.
fn cube_maps_and_the_sky_draw_a_box<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.add_object(&grid(1, 1), Shading::Lit);
    let settings = world.renderer.settings_mut();
    let textures = settings.textures_mut();
    let cube = textures
        .create_cube(SIZE, 1, format::RGBA8_UNORM_SRGB)
        .unwrap();
    assert_eq!(textures.set_cube_images(cube, 0).unwrap(), 1);
    settings.set_background_source(Some(background(BackgroundSource::Cubemap(cube))));
    let commands = world.step(&mut mock, true);
    let pipelines = box_pipelines(&commands, template::BACKGROUND_CUBE, LAST);
    assert_eq!(
        pipelines.len(),
        1,
        "the pipeline builds while the faces load"
    );
    assert_eq!(
        background_draw(&commands, pipelines[0], 1),
        None,
        "no texels yet"
    );

    world.arrive(&mut mock, 6, SIZE);
    let commands = world.step(&mut mock, false);
    let uploads: Vec<_> = commands
        .iter()
        .filter(|(op, _)| *op == Op::UploadImage)
        .map(|(_, o)| (o[4], o[7]))
        .collect();
    assert_eq!(
        uploads,
        (0..6).map(|face| (face, face + 1)).collect::<Vec<_>>(),
        "each face takes its own image"
    );
    let buffer = values_buffer(&commands);
    assert_eq!(value_writes(&commands, buffer), 1);
    let (_, draw) = background_draw(&commands, pipelines[0], 1).expect("the cube map draws");
    assert_eq!(draw, vec![36, 1, 0, 0], "a box of twelve triangles");
    let (before, after) = draws_around(&commands, pipelines[0]);
    assert!(
        before > 0 && after == 0,
        "the cube map draws after the object"
    );

    // The faces' images go once the thread that draws took a later frame.
    let commands = world.step(&mut mock, false);
    assert_eq!(count(&commands, Op::ReleaseImage), 6);
    assert_eq!(
        value_writes(&commands, buffer),
        0,
        "the same values are not written again"
    );

    // The sky needs no texture, and a change of its values writes them again.
    let mut sky = Sky::default();
    let settings = world.renderer.settings_mut();
    settings.set_background_source(Some(background(BackgroundSource::Sky(sky))));
    let commands = world.step(&mut mock, false);
    let pipelines = box_pipelines(&commands, template::BACKGROUND_SKY, LAST);
    assert_eq!(pipelines.len(), 1);
    assert!(background_draw(&commands, pipelines[0], 1).is_some());
    assert_eq!(
        count(&commands, Op::CreateBindGroup),
        1,
        "the group binds the blank cube"
    );
    assert_eq!(value_writes(&commands, buffer), 1);
    let commands = world.step(&mut mock, false);
    assert_eq!(value_writes(&commands, buffer), 0);
    sky.time = 2.0;
    world
        .renderer
        .settings_mut()
        .set_background_source(Some(background(BackgroundSource::Sky(sky))));
    let commands = world.step(&mut mock, false);
    assert_eq!(value_writes(&commands, buffer), 1, "the clouds moved");
    assert_eq!(count(&commands, Op::CreateBindGroup), 0);
}

/// Steps a world whose sky draws the volumetric cloud tier at `steps`, on either frame builder.
fn the_sky_draws_the_cloud_tier<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.add_object(&grid(1, 1), Shading::Lit);
    world
        .renderer
        .settings_mut()
        .set_background_source(Some(background(BackgroundSource::Sky(Sky::default()))));

    let commands = world.step(&mut mock, true);
    let sky = box_pipelines(&commands, template::BACKGROUND_SKY, LAST);
    assert_eq!(sky.len(), 1, "the sky builds");
    assert!(
        cloud_pipelines(&commands, LAST).is_empty(),
        "no step count draws the flat layer alone"
    );
    assert!(background_draw(&commands, sky[0], 1).is_some());

    // A step count builds the tier's own box, and the box that draws the tier from the step's
    // history, which every scene color keeps. The step marches in a pass of its own, and the
    // camera's box blends its history over the sky in the same pass as the sky.
    world.renderer.settings_mut().set_cloud_steps(32);
    let commands = world.step(&mut mock, false);
    let cloud = cloud_pipelines(&commands, LAST);
    assert_eq!(cloud.len(), 1, "the tier builds its box");
    let made = |template: u32| -> Vec<u32> {
        commands
            .iter()
            .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template)
            .map(|(_, o)| o[0])
            .collect()
    };
    let composite = made(template::BACKGROUND_CLOUDS_HISTORY);
    assert_eq!(composite.len(), 1, "the tier builds its history's box");
    let march = made(template::CLOUD_MARCH);
    assert_eq!(march.len(), 1, "the step builds its march");
    let set_at = |pipeline: u32| {
        commands
            .iter()
            .position(|(op, o)| *op == Op::SetPipeline && o[0] == pipeline)
    };
    let march_at = set_at(march[0]).expect("the step marches");
    let sky_at = set_at(sky[0]).expect("the sky draws");
    let cloud_at = set_at(composite[0]).expect("the history's box draws");
    assert!(
        march_at < sky_at,
        "the step marches before the camera draws"
    );
    assert!(cloud_at > sky_at, "the clouds blend over the sky");
    assert!(
        set_at(cloud[0]).is_none(),
        "the tier's own box draws only in a frame without the history"
    );
    let (group, draw) = background_draw(&commands, composite[0], 1).expect("the box draws");
    assert!(group != 0, "the box binds the noise field's group");
    assert_eq!(draw, vec![36, 1, 0, 0], "a box of twelve triangles");
    let (before, after) = draws_around(&commands, composite[0]);
    assert!(before >= 2, "the object and the sky draw first");
    assert_eq!(after, 0, "the tier's box ends the pass");

    // Zero steps drop the box again, and the sky draws alone.
    world.renderer.settings_mut().set_cloud_steps(0);
    let commands = world.step(&mut mock, false);
    assert!(cloud_pipelines(&commands, LAST).is_empty());
    assert!(background_draw(&commands, cloud[0], 1).is_none());
    assert!(background_draw(&commands, composite[0], 1).is_none());
    assert!(background_draw(&commands, sky[0], 1).is_some());
}

/// The labels of the cloud steps that a frame records, by the place that the label carries.
fn cloud_steps(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    let mut steps: Vec<u32> = commands
        .iter()
        .filter(|(op, _)| *op == Op::BeginRenderPass)
        .filter_map(|(_, o)| (0..16).find(|&at| o[9] == pass_role::label(PassRole::Clouds, at)))
        .collect();
    steps.sort_unstable();
    steps
}

/// The step's draws with `pipelines`, in the order of the frame's list: the place of the pipeline
/// that is set, and the draw's vertices and instances.
fn step_draws(commands: &[(Op, Vec<u32>)], pipelines: [u32; 2]) -> Vec<(usize, [u32; 2])> {
    let mut set = None;
    let mut draws = Vec::new();
    for (op, o) in commands {
        match op {
            Op::SetPipeline => set = pipelines.iter().position(|&pipeline| pipeline == o[0]),
            Op::EndRenderPass => set = None,
            Op::Draw => draws.extend(set.map(|place| (place, [o[0], o[1]]))),
            _ => {}
        }
    }
    draws
}

/// In a round of turns a small shader moves the history at every pixel, and the march then draws
/// over the blocks of its turn alone. A frame that marches every pixel draws the march's triangle
/// and nothing before it.
fn the_march_of_a_turn_draws_over_the_moved_history<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.add_object(&grid(1, 1), Shading::Lit);
    let settings = world.renderer.settings_mut();
    settings.set_background_source(Some(background(BackgroundSource::Sky(Sky::default()))));
    settings.set_cloud_steps(32);
    let commands = world.step(&mut mock, true);
    let made = [template::CLOUD_KEPT, template::CLOUD_MARCH].map(|template| {
        let mut made = commands
            .iter()
            .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template);
        made.next().expect("the step builds both pipelines").1[0]
    });
    assert_eq!(step_draws(&commands, made), [(1, [3, 1])], "every pixel");

    // Squares of 32 pixels over 640 by 360, with one row more, and a block for each turn of 16.
    let squares = 20 * 13;
    let mut turns = 0;
    for n in 1..=12_u8 {
        let (sin, cos) = (f32::from(n) * 0.001).sin_cos();
        world
            .scene
            .set_rotation(world.camera, [0.0, sin, 0.0, cos])
            .unwrap();
        match step_draws(&world.step(&mut mock, false), made)[..] {
            [(1, [3, 1])] => {}
            [(0, [3, 1]), (1, [6, instances])] => {
                assert_eq!(instances % squares, 0, "whole squares: {instances}");
                assert!([1, 2, 4, 8].contains(&(instances / squares)));
                turns += 1;
            }
            ref other => panic!("the step draws {other:?}"),
        }
    }
    assert!(
        turns >= 6,
        "a camera that turns marches in turns: {turns} of 12 frames"
    );
}

#[test]
fn the_march_of_a_turn_draws_over_the_moved_history_on_webgpu() {
    the_march_of_a_turn_draws_over_the_moved_history(World::new());
}

#[test]
fn the_march_of_a_turn_draws_over_the_moved_history_on_webgl2() {
    the_march_of_a_turn_draws_over_the_moved_history(World::build(CpuCulledRenderer::new(
        CpuCulledConfig {
            multi_draw: true,
            ..CpuCulledConfig::default()
        },
    )));
}

/// A mirror's picture shows the clouds of the sky from a history of its own, which a step before it
/// marches in turns, as the camera's does. A march in the mirror's own draw would spend the whole
/// march at every pixel of its sky in every frame.
fn a_mirror_draws_its_clouds_from_a_history<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.add_object(&grid(1, 1), Shading::Lit);
    let water = Mirror::new([0.0, 1.0, 0.0], [0.0, -2.0, 0.0]).unwrap();
    let settings = world.renderer.settings_mut();
    settings.set_background_source(Some(background(BackgroundSource::Sky(Sky::default()))));
    settings.set_cloud_steps(32);
    let add = |settings: &mut null3d_render::frame::SceneSettings| {
        settings
            .add_view(View::mirror(water, Some(1), None))
            .unwrap()
    };
    let mirrors: Vec<ViewId> = (0..3).map(|_| add(settings)).collect();
    for &mirror in &mirrors {
        world.show(mirror);
    }
    let commands = world.step(&mut mock, true);
    let made = |template: u32| -> u32 {
        let mut ids = commands
            .iter()
            .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template);
        let (_, o) = ids.next().expect("the pipeline builds");
        assert!(ids.next().is_none(), "one pipeline serves every view");
        o[0]
    };
    let (march, composite, whole) = (
        made(template::CLOUD_MARCH),
        made(template::BACKGROUND_CLOUDS_HISTORY),
        made(template::BACKGROUND_CLOUDS),
    );
    let sets = |commands: &[(Op, Vec<u32>)], pipeline: u32| {
        commands
            .iter()
            .filter(|(op, o)| *op == Op::SetPipeline && o[0] == pipeline)
            .count()
    };
    // The camera and the first two mirrors step a history. The third mirror marches in its draw.
    let first = cloud_steps(&commands);
    assert_eq!(first.iter().map(|at| at / 2).collect::<Vec<_>>(), [0, 1, 2]);
    assert_eq!(sets(&commands, march), 3);
    assert_eq!(sets(&commands, composite), 3);
    assert_eq!(sets(&commands, whole), 1);

    // Each frame writes the other history of each view, and the sky's own time does not matter.
    let commands = world.step(&mut mock, false);
    let second = cloud_steps(&commands);
    assert_eq!(second, first.iter().map(|at| at ^ 1).collect::<Vec<_>>());

    // A mirror that is switched off takes no step, and the views that draw keep their histories.
    world
        .renderer
        .settings_mut()
        .set_view_enabled(mirrors[0], false);
    let commands = world.step(&mut mock, false);
    let places: Vec<u32> = cloud_steps(&commands).iter().map(|at| at / 2).collect();
    assert_eq!(places, [0, 2]);
    assert_eq!(sets(&commands, composite), 2);
}

#[test]
fn a_mirror_draws_its_clouds_from_a_history_on_webgpu() {
    a_mirror_draws_its_clouds_from_a_history(World::new());
}

#[test]
fn a_mirror_draws_its_clouds_from_a_history_on_webgl2() {
    a_mirror_draws_its_clouds_from_a_history(World::build(CpuCulledRenderer::new(
        CpuCulledConfig {
            multi_draw: true,
            ..CpuCulledConfig::default()
        },
    )));
}

#[test]
fn the_sky_draws_the_cloud_tier_on_webgpu() {
    the_sky_draws_the_cloud_tier(World::new());
}

#[test]
fn the_sky_draws_the_cloud_tier_on_webgl2() {
    the_sky_draws_the_cloud_tier(World::build(CpuCulledRenderer::new(CpuCulledConfig {
        multi_draw: true,
        ..CpuCulledConfig::default()
    })));
}

#[test]
fn cube_maps_and_the_sky_draw_a_box_on_webgpu() {
    cube_maps_and_the_sky_draw_a_box(World::new());
}

#[test]
fn cube_maps_and_the_sky_draw_a_box_on_webgl2() {
    cube_maps_and_the_sky_draw_a_box(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

#[test]
fn a_debug_view_draws_no_background() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    let settings = world.renderer.settings_mut();
    settings.set_background_source(Some(background(BackgroundSource::Sky(Sky::default()))));
    settings.set_debug_view(DebugView::Normals);
    let commands = world.step(&mut mock, true);
    assert!(box_pipelines(&commands, template::BACKGROUND_SKY, LAST).is_empty());
}

/// Steps a world whose objects draw the sky, on either frame builder: while an opaque material
/// writes no depth, the sky draws first with no depth test, so that material shows over it.
fn a_material_without_depth_writes_draws_over_the_sky<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.add_object(&grid(1, 1), Shading::Lit);
    world.add_object_with(&grid(2, 2), Shading::Unlit, feature::NO_DEPTH_WRITE);
    let sky = background(BackgroundSource::Sky(Sky::default()));
    world
        .renderer
        .settings_mut()
        .set_background_source(Some(sky));
    let commands = world.step(&mut mock, true);
    let pipelines = box_pipelines(&commands, template::BACKGROUND_SKY, FIRST);
    assert_eq!(pipelines.len(), 1);
    let (before, after) = draws_around(&commands, pipelines[0]);
    assert_eq!(before, 0, "the sky starts the opaque pass");
    assert!(after > 0, "the objects draw over the sky");
}

#[test]
fn a_material_without_depth_writes_draws_over_the_sky_on_webgpu() {
    a_material_without_depth_writes_draws_over_the_sky(World::new());
}

#[test]
fn a_material_without_depth_writes_draws_over_the_sky_on_webgl2() {
    a_material_without_depth_writes_draws_over_the_sky(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

/// Steps a world with a surface that only casts shadows, on either frame builder: no camera's pass
/// draws it, so the sky still draws last, only where no object covers it.
fn the_sky_draws_last_beside_a_surface_that_only_casts<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.add_object_with(&grid(2, 2), Shading::Unlit, feature::ONLY_CASTS);
    let sky = background(BackgroundSource::Sky(Sky::default()));
    let settings = world.renderer.settings_mut();
    settings.set_background_source(Some(sky));
    let commands = world.step(&mut mock, true);
    let pipelines = box_pipelines(&commands, template::BACKGROUND_SKY, LAST);
    assert_eq!(pipelines.len(), 1);
}

#[test]
fn the_sky_draws_last_beside_a_surface_that_only_casts_on_webgpu() {
    the_sky_draws_last_beside_a_surface_that_only_casts(World::new());
}

#[test]
fn the_sky_draws_last_beside_a_surface_that_only_casts_on_webgl2() {
    the_sky_draws_last_beside_a_surface_that_only_casts(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

/// The render pipeline template of a sky layer: a page's own, as a custom effect's is.
const LAYER: u32 = template::CUSTOM_FIRST;

/// A layer over the test's sky, with the template that its shader would take.
fn sky_layer(sun: f32, opacity: f32) -> null3d_render::background::SkyLayer {
    null3d_render::background::SkyLayer {
        template: LAYER,
        map: 0,
        opacity,
        sun,
        refresh: 0.0,
    }
}

/// The uniform block of a sky layer that a frame's list creates: the buffer that the group binds,
/// and the bytes of its block.
fn layer_buffer(commands: &[(Op, Vec<u32>)]) -> u32 {
    let (_, words) = commands
        .iter()
        .find(|(op, o)| *op == Op::CreateBindGroup && o[1] == layout::BACKGROUND_LAYER)
        .expect("the frame makes the layer's group");
    assert_eq!(words[7], sizes::BACKGROUND_LAYER_UNIFORM_BYTES);
    words[5]
}

/// Steps a world with a sky and a layer over it, on either frame builder: the layer's pipeline
/// draws the box right after the background, in the background's place, and its values are written
/// only when they change.
fn a_sky_layer_draws_after_the_background<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.add_object(&grid(1, 1), Shading::Lit);
    let settings = world.renderer.settings_mut();
    settings.set_background_source(Some(background(BackgroundSource::Sky(Sky::default()))));
    settings.set_sky_layer(Some(sky_layer(0.4, 1.0)), 0);
    let commands = world.step(&mut mock, true);
    let sky = box_pipelines(&commands, template::BACKGROUND_SKY, LAST);
    assert_eq!(sky.len(), 1);
    let layers = layer_pipelines(&commands, LAST);
    assert_eq!(layers.len(), 1, "the layer takes the background's place");
    let layer = layers[0];

    let (_, draw) = background_draw(&commands, layer, 1).expect("the layer draws");
    assert_eq!(draw, vec![36, 1, 0, 0], "the template's box");
    // The layer draws in the background's render pass, after its own draw.
    let set = commands
        .iter()
        .position(|(op, o)| *op == Op::SetPipeline && o[0] == layer)
        .unwrap();
    let end = set
        + commands[set..]
            .iter()
            .position(|(op, _)| *op == Op::EndRenderPass)
            .unwrap();
    let sky_set = commands
        .iter()
        .position(|(op, o)| *op == Op::SetPipeline && o[0] == sky[0])
        .unwrap();
    assert!(sky_set < set, "the layer draws after the sky");
    let between = &commands[sky_set..set];
    assert_eq!(
        between
            .iter()
            .filter(|(op, _)| DRAWS.contains(op) || *op == Op::SetPipeline)
            .count(),
        2,
        "nothing draws between the sky and the layer"
    );
    assert!(end > set);

    // The layer's block holds the sky's clouds and the share of the sun that it hides.
    let buffer = layer_buffer(&commands);
    assert_eq!(value_writes(&commands, buffer), 1);
    let commands = world.step(&mut mock, false);
    assert_eq!(value_writes(&commands, buffer), 0, "the same values");
    world
        .renderer
        .settings_mut()
        .set_sky_layer(Some(sky_layer(0.6, 0.5)), 0);
    let commands = world.step(&mut mock, false);
    assert_eq!(value_writes(&commands, buffer), 1, "the layer changed");
}

#[test]
fn a_sky_layer_draws_after_the_background_on_webgpu() {
    a_sky_layer_draws_after_the_background(World::new());
}

#[test]
fn a_sky_layer_draws_after_the_background_on_webgl2() {
    a_sky_layer_draws_after_the_background(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

/// Destroys a material while a sky layer draws, on either frame builder: the layer keeps its
/// pipeline and draws in every frame. Once the layer is gone, the next material that goes lets the
/// engine free that pipeline, so a layer that comes back gets a new one.
fn a_sky_layer_keeps_its_pipeline<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.add_object(&grid(1, 1), Shading::Lit);
    let settings = world.renderer.settings_mut();
    settings.set_background_source(Some(background(BackgroundSource::Sky(Sky::default()))));
    settings.set_sky_layer(Some(sky_layer(0.4, 1.0)), 0);
    let materials = settings.materials_mut();
    let [first, second] = [(); 2].map(|()| materials.create(Shading::Unlit, 0, [1.0; 4]).unwrap());
    let layer = layer_pipelines(&world.step(&mut mock, true), LAST)[0];

    let destroy = |world: &mut World<B>, material| {
        let materials = world.renderer.settings_mut().materials_mut();
        materials.destroy(material).unwrap();
    };
    destroy(&mut world, first);
    for _ in 0..3 {
        let commands = world.step(&mut mock, true);
        assert!(
            layer_pipelines(&commands, LAST).is_empty(),
            "the layer in use loses its pipeline"
        );
        assert!(background_draw(&commands, layer, 1).is_some());
    }

    world.renderer.settings_mut().set_sky_layer(None, 0);
    destroy(&mut world, second);
    world.step(&mut mock, true);
    let settings = world.renderer.settings_mut();
    settings.set_sky_layer(Some(sky_layer(0.4, 1.0)), 0);
    let commands = world.step(&mut mock, true);
    assert_eq!(layer_pipelines(&commands, LAST).len(), 1);
}

#[test]
fn a_sky_layer_keeps_its_pipeline_when_a_material_goes() {
    a_sky_layer_keeps_its_pipeline(World::new());
    a_sky_layer_keeps_its_pipeline(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

#[test]
fn an_analytic_stand_in_does_not_dim_the_layer() {
    let mut world = World::new();
    // The Aurora demo's night: no sun, and a faint moon that the physical sky lights.
    let atmosphere = Atmosphere {
        sun_intensity: 0.0,
        moon_intensity: 0.2,
        ..Atmosphere::default()
    };
    let sky = Background {
        intensity: 0.5,
        ..background(BackgroundSource::Atmosphere(atmosphere))
    };
    {
        let settings = world.renderer.settings_mut();
        settings.set_background_source(Some(sky));
        settings.set_physical_sky(false);
        settings.set_sky_layer(Some(sky_layer(0.4, 1.0)), 0);
    }
    let settings = world.renderer.settings();
    let shown = settings.background().expect("the stand-in sky draws");
    assert!(
        shown.intensity < 0.5,
        "the stand-in's gain dims its own sky: {}",
        shown.intensity
    );
    assert_eq!(
        settings.layer_intensity(),
        0.5,
        "the layer keeps the background's own intensity"
    );
}

#[test]
fn a_debug_view_or_a_scene_without_a_background_draws_no_layer() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    let settings = world.renderer.settings_mut();
    settings.set_sky_layer(Some(sky_layer(0.4, 1.0)), 0);
    let commands = world.step(&mut mock, true);
    assert!(
        layer_pipelines(&commands, LAST).is_empty(),
        "a layer needs a background to lie over"
    );

    let settings = world.renderer.settings_mut();
    settings.set_background_source(Some(background(BackgroundSource::Sky(Sky::default()))));
    settings.set_debug_view(DebugView::Normals);
    let commands = world.step(&mut mock, true);
    assert!(
        layer_pipelines(&commands, LAST).is_empty(),
        "a debug view draws no background"
    );
}

#[test]
fn a_layer_dims_the_sun_that_the_sky_draws() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    let settings = world.renderer.settings_mut();
    settings.set_background_source(Some(background(BackgroundSource::Sky(Sky::default()))));
    settings.set_sky_layer(Some(sky_layer(0.25, 1.0)), 0);
    assert_eq!(
        world
            .renderer
            .settings()
            .background()
            .unwrap()
            .sun_visibility,
        0.75,
        "the sky draws the rest of the sun"
    );
    // A new background keeps the layer's share.
    let settings = world.renderer.settings_mut();
    settings.set_background_source(Some(background(BackgroundSource::Sky(Sky::default()))));
    assert_eq!(
        world
            .renderer
            .settings()
            .background()
            .unwrap()
            .sun_visibility,
        0.75
    );
    let _ = world.step(&mut mock, true);
}
