//! The physical sky on both frame builders (D-143): its tables draw once, and again only when what
//! they hold changes; the background draws once every table holds the frame's sky; a scene
//! without it records nothing of it; the aerial perspective's values reach the frame's block; and
//! with the quality setting off, the analytic sky stands in. Settled volumetric clouds march
//! again when the camera's height gives the tables a new height. The tables and the cloud noise go
//! once their tiers stop drawing, and nothing keeps them or a sky map's fill reads them, and come
//! back with them. Checked through the mock backend,
//! which rejects what a real GPU would, and by decoding the lists the builders record.

mod common;

use common::{World, count};
use null3d_core::handle::Handle;
use null3d_gpu::drawlist::{Op, format, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::background::{Background, BackgroundSource};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{CanvasOutput, FrameBuilder};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::graph::RenderScale;
use null3d_render::output::{Antialias, SceneColor};
use null3d_render::physical_sky::{Atmosphere, StarMap};
use null3d_render::physical_sky_light::{AirModel, analytic_stand_in};
use null3d_render::view::ViewId;

/// The physical sky as the scene's background, with `atmosphere`'s settings.
fn physical(atmosphere: Atmosphere) -> Option<Background> {
    Some(Background {
        source: BackgroundSource::Atmosphere(atmosphere),
        intensity: 1.0,
        blur: 0.0,
        rotation: [0.0; 3],
        sun_visibility: 1.0,
    })
}

/// The ids of the pipelines of `template` that a frame's list creates.
fn pipelines_of(commands: &[(Op, Vec<u32>)], template: u32) -> Vec<u32> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template)
        .map(|(_, o)| o[0])
        .collect()
}

/// The steps that a frame's list draws with the tables' pipeline `pipeline`: each draw's first
/// vertex over three.
fn steps(commands: &[(Op, Vec<u32>)], pipeline: u32) -> Vec<u32> {
    let mut bound = false;
    let mut out = Vec::new();
    for (op, o) in commands {
        match op {
            Op::SetPipeline => bound = o[0] == pipeline,
            Op::Draw if bound => out.push(o[2] / 3),
            _ => {}
        }
    }
    out
}

/// True when the frame's list draws with pipeline `pipeline`.
fn draws_with(commands: &[(Op, Vec<u32>)], pipeline: u32) -> bool {
    commands
        .windows(2)
        .any(|w| w[0].0 == Op::SetPipeline && w[0].1[0] == pipeline)
}

fn the_tables_draw_only_when_they_change<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.step(&mut mock, true);
    let commands = world.step(&mut mock, false);
    assert!(
        pipelines_of(&commands, template::SKY_TABLE).is_empty(),
        "a scene without the physical sky asks for none of its pipelines"
    );

    let mut atmosphere = Atmosphere::default();
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(atmosphere));
    let commands = world.step(&mut mock, false);
    let tables = pipelines_of(&commands, template::SKY_TABLE);
    let background = pipelines_of(&commands, template::BACKGROUND_ATMOSPHERE);
    assert_eq!((tables.len(), background.len()), (1, 1));
    let created = commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateTexture && o[4] == format::RGBA16_FLOAT && o[3] == 1)
        .map(|(_, o)| (o[1], o[2]))
        .collect::<Vec<_>>();
    for size in [(256, 64), (32, 32), (256, 128), (512, 256)] {
        assert!(
            created.contains(&size),
            "the {size:?} table is made: {created:?}"
        );
    }
    assert_eq!(
        steps(&commands, tables[0]),
        [0, 1, 2],
        "every table draws, in order"
    );
    assert!(
        draws_with(&commands, background[0]),
        "the sky draws once its tables do"
    );

    // A still sky draws no table, and a moving sun draws only the sky view.
    let commands = world.step(&mut mock, false);
    assert!(steps(&commands, tables[0]).is_empty());
    assert!(draws_with(&commands, background[0]));
    atmosphere.sun_position = [0.3, 0.1, -1.0];
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(atmosphere));
    let commands = world.step(&mut mock, false);
    assert_eq!(steps(&commands, tables[0]), [2]);
    assert_eq!(
        count(&commands, Op::CreateTexture),
        0,
        "the tables are kept"
    );

    // Clouds drawn per pixel draw no table; new air draws them all.
    atmosphere.time = 5.0;
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(atmosphere));
    assert!(steps(&world.step(&mut mock, false), tables[0]).is_empty());
    atmosphere.haze = 3.0;
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(atmosphere));
    assert_eq!(steps(&world.step(&mut mock, false), tables[0]), [0, 1, 2]);
}

#[test]
fn the_tables_draw_only_when_they_change_on_webgpu() {
    the_tables_draw_only_when_they_change(World::new());
}

#[test]
fn the_tables_draw_only_when_they_change_on_webgl2() {
    the_tables_draw_only_when_they_change(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

fn the_sky_waits_for_its_tables<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.step(&mut mock, true);
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(Atmosphere::default()));
    // The thread that draws has not built the frame's pipelines yet.
    world.pipelines_built = 1;
    let commands = world.step(&mut mock, false);
    let background = pipelines_of(&commands, template::BACKGROUND_ATMOSPHERE);
    let tables = pipelines_of(&commands, template::SKY_TABLE);
    assert!(steps(&commands, tables[0]).is_empty());
    assert!(
        !draws_with(&commands, background[0]),
        "the sky shows nothing until its tables are drawn"
    );
    world.pipelines_built = u32::MAX;
    let commands = world.step(&mut mock, false);
    assert_eq!(steps(&commands, tables[0]), [0, 1, 2]);
    assert!(draws_with(&commands, background[0]));
}

#[test]
fn the_sky_waits_for_its_tables_on_webgpu() {
    the_sky_waits_for_its_tables(World::new());
}

#[test]
fn the_sky_waits_for_its_tables_on_webgl2() {
    the_sky_waits_for_its_tables(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

/// Frames that load only, whose draws the thread that draws drops, draw no table and leave every
/// table waiting, so the first frame that draws draws them all and shows the sky. A sky that
/// changes in such a frame draws its sky view in the next frame that draws.
fn the_tables_wait_for_a_frame_that_draws<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.step(&mut mock, true);
    let mut atmosphere = Atmosphere::default();
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(atmosphere));
    world.draws = false;
    let commands = world.step(&mut mock, false);
    let tables = pipelines_of(&commands, template::SKY_TABLE);
    let background = pipelines_of(&commands, template::BACKGROUND_ATMOSPHERE);
    assert_eq!((tables.len(), background.len()), (1, 1));
    assert!(steps(&commands, tables[0]).is_empty());
    assert!(!draws_with(&commands, background[0]));
    let commands = world.step(&mut mock, false);
    assert!(
        steps(&commands, tables[0]).is_empty(),
        "a frame that loads only draws no table"
    );
    world.draws = true;
    let commands = world.step(&mut mock, false);
    assert_eq!(
        steps(&commands, tables[0]),
        [0, 1, 2],
        "the first frame that draws draws every table"
    );
    assert!(draws_with(&commands, background[0]));

    atmosphere.sun_position = [0.3, 0.1, -1.0];
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(atmosphere));
    world.draws = false;
    assert!(steps(&world.step(&mut mock, false), tables[0]).is_empty());
    world.draws = true;
    assert_eq!(
        steps(&world.step(&mut mock, false), tables[0]),
        [2],
        "the moved sun's sky view waits for a frame that draws"
    );
    assert!(steps(&world.step(&mut mock, false), tables[0]).is_empty());
}

#[test]
fn the_tables_wait_for_a_frame_that_draws_on_webgpu() {
    the_tables_wait_for_a_frame_that_draws(World::new());
}

#[test]
fn the_tables_wait_for_a_frame_that_draws_on_webgl2() {
    the_tables_wait_for_a_frame_that_draws(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

#[test]
fn the_air_reaches_the_frame_block_and_the_analytic_sky_stands_in() {
    let mut world = World::new();
    let mut mock = MockBackend::default();
    world.step(&mut mock, true);
    let aerial = |world: &World| {
        world
            .renderer
            .view_frame(ViewId::CAMERA)
            .unwrap()
            .uniform
            .aerial
    };
    assert_eq!(aerial(&world).moon_light[3], 0.0, "no physical sky, no air");
    let atmosphere = Atmosphere::default();
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(atmosphere));
    world.step(&mut mock, false);
    let air = aerial(&world);
    assert_eq!(air.moon_light[3], 1.0);
    assert!(air.rayleigh[2] > air.rayleigh[0], "blue scatters most");
    assert!(
        air.sun_light[0] > air.sun_light[2],
        "the sun reddens through the air"
    );

    // With the quality setting off, the analytic sky draws in its place, and the air stays.
    world.renderer.settings_mut().set_physical_sky(false);
    let commands = world.step(&mut mock, false);
    assert_eq!(pipelines_of(&commands, template::BACKGROUND_SKY).len(), 1);
    assert!(pipelines_of(&commands, template::SKY_TABLE).is_empty());
    assert_eq!(aerial(&world).moon_light[3], 1.0);
    match world.renderer.settings().background().map(|b| b.source) {
        Some(BackgroundSource::Sky(sky)) => {
            let sun = atmosphere.sun();
            let length = sky.sun_position.iter().map(|c| c * c).sum::<f32>().sqrt();
            assert!((sky.sun_position[1] / length - sun[1]).abs() < 1e-5);
        }
        other => panic!("the analytic sky stands in, not {other:?}"),
    }
    let intensity = world.renderer.settings().background().unwrap().intensity;
    assert!(
        intensity > 0.0 && intensity < 1.0,
        "matched brightness: {intensity}"
    );

    // Without the aerial perspective, the shaders skip it.
    let atmosphere = Atmosphere {
        aerial_perspective: 0.0,
        ..atmosphere
    };
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(atmosphere));
    world.step(&mut mock, false);
    assert_eq!(aerial(&world).moon_light[3], 0.0);
}

fn the_analytic_stand_in_follows_the_sky_and_the_preset<B: FrameBuilder>(
    mut world: World<B>,
    mut fresh: World<B>,
) {
    let mut mock = MockBackend::default();
    world.step(&mut mock, true);
    let mut atmosphere = Atmosphere {
        moon_intensity: 0.2,
        time: 8.0,
        ..Atmosphere::default()
    };
    world.renderer.settings_mut().set_physical_sky(false);
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(atmosphere));
    let shown = |world: &World<B>| world.renderer.settings().background().unwrap();
    let first = shown(&world);
    assert!(matches!(first.source, BackgroundSource::Sky(_)));

    // The same sky on the next frame keeps the same stand-in.
    world.step(&mut mock, false);
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(atmosphere));
    assert_eq!(shown(&world), first);

    // A new clock follows the direct stand-in.
    atmosphere.time = 9.0;
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(atmosphere));
    let later = shown(&world);
    let model = AirModel::new(atmosphere.air());
    let (sky, gain) = analytic_stand_in(&atmosphere, &model);
    match later.source {
        BackgroundSource::Sky(shown_sky) => assert_eq!(shown_sky, sky),
        other => panic!("the analytic sky stands in, not {other:?}"),
    }
    assert_eq!(later.intensity, gain);
    assert_ne!(later, first);

    // A preset change to the physical sky and back keeps the stand-in and its inputs.
    world.renderer.settings_mut().set_physical_sky(true);
    assert!(matches!(
        shown(&world).source,
        BackgroundSource::Atmosphere(_)
    ));
    world.step(&mut mock, false);
    world.renderer.settings_mut().set_physical_sky(false);
    assert_eq!(shown(&world), later);

    // A camera move changes no sky value, and a later sky change still follows.
    world
        .scene
        .set_position(world.camera, [0.0, 500.0, 20.0])
        .unwrap();
    assert_eq!(shown(&world), later);
    atmosphere.sun_position = [0.2, 0.3, -0.9];
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(atmosphere));
    let moved = shown(&world);
    assert_ne!(moved, later);

    // A fresh renderer's settings give the same stand-in as the one that kept a cache.
    let fresh_shown = |world: &World<B>| world.renderer.settings().background().unwrap();
    fresh.renderer.settings_mut().set_physical_sky(false);
    fresh
        .renderer
        .settings_mut()
        .set_background_source(physical(atmosphere));
    assert_eq!(
        fresh_shown(&fresh),
        moved,
        "a new device's settings give the same stand-in"
    );
}

#[test]
fn the_analytic_stand_in_follows_the_sky_and_the_preset_on_webgpu() {
    the_analytic_stand_in_follows_the_sky_and_the_preset(World::new(), World::new());
}

#[test]
fn the_analytic_stand_in_follows_the_sky_and_the_preset_on_webgl2() {
    let world = || World::build(CpuCulledRenderer::new(CpuCulledConfig::default()));
    the_analytic_stand_in_follows_the_sky_and_the_preset(world(), world());
}

fn a_camera_that_rises_under_settled_clouds_marches_them_again<B: FrameBuilder>(
    mut world: World<B>,
) {
    let mut mock = MockBackend::default();
    let settings = world.renderer.settings_mut();
    settings.set_cloud_steps(16);
    settings.set_background_source(physical(Atmosphere {
        cloud_coverage: 0.4,
        ..Atmosphere::default()
    }));
    let mut made = pipelines_of(
        &world.step(&mut mock, true),
        template::CLOUD_MARCH_ATMOSPHERE,
    );
    for _ in 0..200 {
        made.extend(pipelines_of(
            &world.step(&mut mock, false),
            template::CLOUD_MARCH_ATMOSPHERE,
        ));
    }
    let [pipeline] = made[..] else {
        panic!("the cloud step's pipeline is made once: {made:?}");
    };
    let mut marches = || draws_with(&world.step(&mut mock, false), pipeline);
    assert!(
        !marches(),
        "a still camera's clouds settle and stop marching"
    );

    // The tables light the clouds as the camera's height sees them: a camera kilometres up, with
    // no turn, gives the settled clouds new light.
    world
        .scene
        .set_position(world.camera, [0.0, 3000.0, 20.0])
        .unwrap();
    let after = (0..3)
        .map(|_| draws_with(&world.step(&mut mock, false), pipeline))
        .collect::<Vec<_>>();
    assert!(after.contains(&true), "the clouds march again: {after:?}");
}

/// A canvas of HDR color, which keeps the camera's cloud histories.
const HDR: CanvasOutput = CanvasOutput {
    scene_color: SceneColor::from_format(format::RGBA16_FLOAT),
    antialias: Antialias::None,
    transparent: false,
};

#[test]
fn a_camera_that_rises_under_settled_clouds_marches_them_again_on_webgpu() {
    a_camera_that_rises_under_settled_clouds_marches_them_again(World::build(
        GpuDrivenRenderer::new(RendererConfig {
            canvas: HDR,
            ..RendererConfig::default()
        }),
    ));
}

#[test]
fn a_camera_that_rises_under_settled_clouds_marches_them_again_on_webgl2() {
    a_camera_that_rises_under_settled_clouds_marches_them_again(World::build(
        CpuCulledRenderer::new(CpuCulledConfig {
            canvas: HDR,
            ..CpuCulledConfig::default()
        }),
    ));
}

/// The ids of the textures that a frame's list makes: the physical sky's four tables, then the
/// cloud tier's noise field.
fn sky_textures(commands: &[(Op, Vec<u32>)]) -> (Vec<u32>, Vec<u32>) {
    let made = |keep: &dyn Fn(&[u32]) -> bool| {
        commands
            .iter()
            .filter(|(op, o)| *op == Op::CreateTexture && keep(o))
            .map(|(_, o)| o[0])
            .collect::<Vec<_>>()
    };
    let tables = made(&|o| {
        o[4] == format::RGBA16_FLOAT
            && o[3] == 1
            && [(256, 64), (32, 32), (256, 128), (512, 256)].contains(&(o[1], o[2]))
    });
    let noise = made(&|o| (o[1], o[2], o[3]) == (64, 64, 64));
    (tables, noise)
}

/// The ids of the textures that a frame's list destroys.
fn destroyed(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    commands
        .iter()
        .filter(|(op, _)| *op == Op::DestroyTexture)
        .map(|(_, o)| o[0])
        .collect()
}

fn the_sky_tiers_hold_no_texture_while_they_do_not_draw_unless_kept<B: FrameBuilder>(
    mut world: World<B>,
) {
    let mut mock = MockBackend::default();
    let atmosphere = Atmosphere {
        cloud_coverage: 0.4,
        ..Atmosphere::default()
    };
    let on = |world: &mut World<B>| {
        let settings = world.renderer.settings_mut();
        settings.set_physical_sky(true);
        settings.set_cloud_steps(16);
        settings.set_background_source(physical(atmosphere));
    };
    on(&mut world);
    let mut commands = world.step(&mut mock, true);
    commands.extend(world.step(&mut mock, false));
    let (tables, noise) = sky_textures(&commands);
    assert_eq!(
        (tables.len(), noise.len()),
        (4, 1),
        "the tiers make their tables and their noise"
    );

    // A lighter preset draws the analytic sky and the flat layer. While a calibration keeps the
    // tiers, their textures stay for its switch.
    let settings = world.renderer.settings_mut();
    settings.set_keep_sky_tiers(true);
    settings.set_physical_sky(false);
    settings.set_cloud_steps(0);
    settings.set_background_source(physical(atmosphere));
    for _ in 0..2 {
        let gone = destroyed(&world.step(&mut mock, false));
        for id in tables.iter().chain(&noise) {
            assert!(!gone.contains(id), "kept texture {id} stays: {gone:?}");
        }
    }

    // Once nothing keeps them, the next frame frees both tiers' textures.
    world.renderer.settings_mut().set_keep_sky_tiers(false);
    let gone = destroyed(&world.step(&mut mock, false));
    for id in tables.iter().chain(&noise) {
        assert!(gone.contains(id), "texture {id} goes: {gone:?}");
    }
    assert!(destroyed(&world.step(&mut mock, false)).is_empty());

    // The heavier preset again makes both, draws every table and marches the clouds, with the
    // mock backend accepting every group that reads them.
    on(&mut world);
    let mut commands = Vec::new();
    for _ in 0..4 {
        commands.extend(world.step(&mut mock, false));
    }
    let (again, noise_again) = sky_textures(&commands);
    assert_eq!((again.len(), noise_again.len()), (4, 1));
    let table_pipeline = commands
        .windows(2)
        .find_map(|w| {
            (w[0].0 == Op::BeginRenderPass && w[0].1[0] == again[0] && w[1].0 == Op::SetPipeline)
                .then_some(w[1].1[0])
        })
        .expect("the transmittance table draws again");
    assert_eq!(steps(&commands, table_pipeline)[..3], [0, 1, 2]);
}

/// The width, levels and stages of a sky map that the tests fill: one stage a frame once filled.
const MAP_SIZE: u32 = 16;
const MAP_LEVELS: u32 = 4;
const MAP_STAGES: u32 = 9;

fn the_tables_stay_while_a_sky_map_fill_reads_the_panorama<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    let at = |degrees: f32| Atmosphere {
        sun_position: [0.0, degrees.to_radians().sin(), degrees.to_radians().cos()],
        ..Atmosphere::default()
    };
    world.step(&mut mock, true);
    let settings = world.renderer.settings_mut();
    settings.set_physical_sky(true);
    settings.set_background_source(physical(at(45.0)));
    let cube = settings
        .textures_mut()
        .create_cube(MAP_SIZE, MAP_LEVELS, format::RGB9E5_UFLOAT)
        .unwrap();
    let generator = settings.textures_mut().set_generated(cube).unwrap();
    settings
        .sky_maps_mut()
        .add(cube, MAP_STAGES, MAP_STAGES - 3);
    let taken = world.frame - 1;
    mock.provide_generator(generator);
    world
        .renderer
        .settings_mut()
        .textures_mut()
        .sync(generator, taken);
    let mut tables = Vec::new();
    for _ in 0..4 {
        tables.extend(sky_textures(&world.step(&mut mock, false)).0);
    }
    assert_eq!(tables.len(), 4, "the tables are made");

    // A sun that moves starts a refresh of the map, one stage a frame, each naming the panorama.
    world
        .renderer
        .settings_mut()
        .set_background_source(physical(at(50.0)));
    let named = |commands: &[(Op, Vec<u32>)]| {
        commands
            .iter()
            .filter(|(op, o)| *op == Op::SkyMapStep && o[3] != 0)
            .count()
    };
    let mut stages = 0;
    for _ in 0..3 {
        stages += named(&world.step(&mut mock, false));
    }
    assert!(stages > 0, "the refresh has begun");

    // A lighter preset draws the analytic sky while the refresh runs: the tables stay until its
    // stages end, which the mock backend would refuse to replay without them, and go after.
    world.renderer.settings_mut().set_physical_sky(false);
    let mut gone = Vec::new();
    for _ in 0..MAP_STAGES + 4 {
        let commands = world.step(&mut mock, false);
        if named(&commands) > 0 {
            assert!(
                gone.is_empty(),
                "no table goes while a stage reads the panorama"
            );
        }
        gone.extend(destroyed(&commands));
    }
    for id in &tables {
        assert!(
            gone.contains(id),
            "table {id} goes once the refresh ends: {gone:?}"
        );
    }
}

#[test]
fn the_tables_stay_while_a_sky_map_fill_reads_the_panorama_on_webgpu() {
    the_tables_stay_while_a_sky_map_fill_reads_the_panorama(World::build(GpuDrivenRenderer::new(
        RendererConfig {
            canvas: HDR,
            ..RendererConfig::default()
        },
    )));
}

#[test]
fn the_tables_stay_while_a_sky_map_fill_reads_the_panorama_on_webgl2() {
    the_tables_stay_while_a_sky_map_fill_reads_the_panorama(World::build(CpuCulledRenderer::new(
        CpuCulledConfig {
            canvas: HDR,
            ..CpuCulledConfig::default()
        },
    )));
}

#[test]
fn the_sky_tiers_hold_no_texture_while_they_do_not_draw_unless_kept_on_webgpu() {
    the_sky_tiers_hold_no_texture_while_they_do_not_draw_unless_kept(World::build(
        GpuDrivenRenderer::new(RendererConfig {
            canvas: HDR,
            ..RendererConfig::default()
        }),
    ));
}

#[test]
fn the_sky_tiers_hold_no_texture_while_they_do_not_draw_unless_kept_on_webgl2() {
    the_sky_tiers_hold_no_texture_while_they_do_not_draw_unless_kept(World::build(
        CpuCulledRenderer::new(CpuCulledConfig {
            canvas: HDR,
            ..CpuCulledConfig::default()
        }),
    ));
}

/// A 3D texture for a star map, whose texels wait for the next frame.
fn star_texture<B: FrameBuilder>(world: &mut World<B>) -> Handle {
    let textures = world.renderer.settings_mut().textures_mut();
    let texture = textures
        .create_volume(4, 4, 6, format::RGBA8_UNORM)
        .unwrap();
    textures.set_data(texture, 4, 4).unwrap().0.fill(0);
    texture
}

/// The GPU id of a star map's texture while the GPU holds it.
fn held<B: FrameBuilder>(world: &mut World<B>, texture: Handle) -> Option<u32> {
    world
        .renderer
        .settings_mut()
        .textures_mut()
        .held_volume(texture)
}

/// A sky with a map of the real stars draws with the map's own pipeline and group once the map and
/// the pipeline are on the GPU, and with the plain sky, whose stars stay out, until then. A map
/// that dies gives the plain sky back, and turning the map draws no table again. The frame that
/// uploads a map draws it, so a held first frame holds its stars.
fn a_star_map_draws_in_place_of_the_scattered_stars<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    world.step(&mut mock, true);
    let texture = star_texture(&mut world);
    let map = StarMap {
        texture,
        turn: [0.0, 0.0, 0.0, 1.0],
    };
    let settings = world.renderer.settings_mut();
    settings.set_background_source(physical(Atmosphere {
        stars: 1.0,
        ..Atmosphere::default()
    }));
    let commands = world.step(&mut mock, false);
    assert!(
        pipelines_of(&commands, template::BACKGROUND_ATMOSPHERE_STARS).is_empty(),
        "a sky without a map asks for nothing of it"
    );
    let plain = pipelines_of(&commands, template::BACKGROUND_ATMOSPHERE)[0];
    let tables = pipelines_of(&commands, template::SKY_TABLE)[0];

    world.renderer.settings_mut().set_star_map(Some(map));
    // The thread that draws has built the pipelines up to the frame before this one.
    world.pipelines_built = world.frame - 1;
    let commands = world.step(&mut mock, false);
    let mapped = pipelines_of(&commands, template::BACKGROUND_ATMOSPHERE_STARS)[0];
    assert!(draws_with(&commands, plain) && !draws_with(&commands, mapped));
    world.pipelines_built = world.frame - 1;
    let commands = world.step(&mut mock, false);
    assert!(draws_with(&commands, mapped) && !draws_with(&commands, plain));

    let first = held(&mut world, texture);
    let turned = StarMap {
        turn: [0.6, 0.0, 0.0, 0.8],
        ..map
    };
    world.renderer.settings_mut().set_star_map(Some(turned));
    let commands = world.step(&mut mock, false);
    assert!(steps(&commands, tables).is_empty());
    assert!(draws_with(&commands, mapped));

    let settings = world.renderer.settings_mut();
    settings.textures_mut().destroy(texture, 0).unwrap();
    let commands = world.step(&mut mock, false);
    assert!(draws_with(&commands, plain) && !draws_with(&commands, mapped));

    // A new map takes the id of the one that died, and the sky's group then holds the new texture.
    let old = held(&mut world, texture);
    let texture = star_texture(&mut world);
    let settings = world.renderer.settings_mut();
    settings.set_star_map(Some(StarMap { texture, ..map }));
    let commands = world.step(&mut mock, false);
    assert!(draws_with(&commands, mapped) && !draws_with(&commands, plain));
    let id = held(&mut world, texture);
    assert_eq!(
        (old, id),
        (None, first),
        "the new map takes the old one's id"
    );
    let made = commands
        .iter()
        .position(|(op, o)| *op == Op::CreateTexture && Some(o[0]) == id)
        .expect("the frame makes the map's texture");
    let names = |(op, o): &(Op, Vec<u32>)| *op == Op::CreateBindGroup && o.contains(&id.unwrap());
    assert!(commands[made..].iter().any(names));
    let commands = world.step(&mut mock, false);
    assert!(!commands.iter().any(names), "the group is kept");

    // A preset without the physical sky frees its tables. When the sky returns, its stars do too.
    world.renderer.settings_mut().set_physical_sky(false);
    let commands = world.step(&mut mock, false);
    assert!(!destroyed(&commands).is_empty() && !draws_with(&commands, mapped));
    world.renderer.settings_mut().set_physical_sky(true);
    let commands = world.step(&mut mock, false);
    assert!(commands.iter().any(names), "the group is made again");
    assert!(draws_with(&commands, mapped) && !draws_with(&commands, plain));

    // A sky that stands still writes its block again only when the map goes or comes.
    let (_, group) = commands.iter().find(|c| names(c)).unwrap();
    let writes = |commands: &[(Op, Vec<u32>)]| {
        commands
            .iter()
            .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == group[5])
            .count()
    };
    assert_eq!(writes(&commands), 1, "the block is written once");
    for (shown, drawn, gone) in [(None, plain, mapped), (Some(texture), mapped, plain)] {
        world
            .renderer
            .settings_mut()
            .set_star_map(shown.map(|texture| StarMap { texture, ..map }));
        for expected in [1, 0] {
            let commands = world.step(&mut mock, false);
            assert!(draws_with(&commands, drawn) && !draws_with(&commands, gone));
            assert!(steps(&commands, tables).is_empty());
            assert_eq!(writes(&commands), expected);
        }
    }

    // A map that dies while the scene names it leaves the block of a scene without one, so the
    // scattered stars come back: taking the map off then writes nothing more.
    let settings = world.renderer.settings_mut();
    settings.textures_mut().destroy(texture, 0).unwrap();
    let commands = world.step(&mut mock, false);
    assert!(draws_with(&commands, plain) && !draws_with(&commands, mapped));
    assert_eq!(writes(&commands), 1);
    world.renderer.settings_mut().set_star_map(None);
    assert_eq!(writes(&world.step(&mut mock, false)), 0);

    // A new render scale writes the block once for the stars' size, and a sky without stars skips it.
    world.renderer.settings_mut().set_render_scaling(true);
    for (stars, scale, expected) in [(1.0, 500, 1), (0.0, 500, 1), (0.0, 750, 0)] {
        world
            .renderer
            .settings_mut()
            .set_background_source(physical(Atmosphere {
                stars,
                ..Atmosphere::default()
            }));
        world.render_scale = RenderScale::from_thousandths(scale);
        let mut written = 0;
        for _ in 0..4 {
            world.pipelines_built = world.frame - 1;
            let commands = world.step(&mut mock, false);
            assert!(steps(&commands, tables).is_empty());
            written += writes(&commands);
        }
        assert_eq!(written, expected, "stars {stars} at a scale of {scale}");
    }
}

/// A scene whose first frame has the sky and its star map at once writes nothing that the frame has
/// read, which the mock backend refuses, and it shows the stars once the pipelines are built.
fn a_first_frame_holds_the_sky_and_its_star_map<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    let texture = star_texture(&mut world);
    let settings = world.renderer.settings_mut();
    settings.set_star_map(Some(StarMap {
        texture,
        turn: [0.0, 0.0, 0.0, 1.0],
    }));
    settings.set_background_source(physical(Atmosphere {
        stars: 1.0,
        ..Atmosphere::default()
    }));
    let commands = world.step(&mut mock, true);
    let mapped = pipelines_of(&commands, template::BACKGROUND_ATMOSPHERE_STARS)[0];
    let mut drawn = draws_with(&commands, mapped);
    for _ in 0..3 {
        drawn |= draws_with(&world.step(&mut mock, false), mapped);
    }
    assert!(drawn, "the stars show");
}

#[test]
fn a_first_frame_holds_the_sky_and_its_star_map_on_webgpu() {
    a_first_frame_holds_the_sky_and_its_star_map(World::new());
}

#[test]
fn a_first_frame_holds_the_sky_and_its_star_map_on_webgl2() {
    a_first_frame_holds_the_sky_and_its_star_map(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

#[test]
fn a_star_map_draws_in_place_of_the_scattered_stars_on_webgpu() {
    a_star_map_draws_in_place_of_the_scattered_stars(World::new());
}

#[test]
fn a_star_map_draws_in_place_of_the_scattered_stars_on_webgl2() {
    a_star_map_draws_in_place_of_the_scattered_stars(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}
