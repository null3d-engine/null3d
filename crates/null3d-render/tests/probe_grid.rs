//! The scene's light probe grid on both frame builders: a 3D texture of half floats, which the
//! camera views' frame groups bind once its texels are on the GPU, with its values in the frame
//! uniform, and a blank 3D texture before. A texture array of the same size never binds. Checked
//! through the mock backend and by decoding the lists the builders record.

mod common;

use common::World;
use null3d_core::handle::Handle;
use null3d_core::lights::{FillLight, MAX_FILL_DIRECTIONAL_LIGHTS};
use null3d_gpu::drawlist::{Op, format, layout, template, view};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::FrameBuilder;
use null3d_render::gpu_driven::GpuDrivenRenderer;
use null3d_render::output::{Antialias, SceneColor};
use null3d_render::probe_grid::{ProbeGrid, ProbeGridUniform};
use null3d_render::textures::{Sampling, TextureDesc};
use null3d_render::view::{ViewFrame, ViewId};

/// The binding of the grid's 3D texture in the frame's group.
const MAP_BINDING: u32 = 10;
/// The probes along each axis.
const COUNTS: [u32; 3] = [3, 2, 4];

/// The operands of each command of a kind in a frame.
fn operands(commands: &[(Op, Vec<u32>)], op: Op) -> Vec<Vec<u32>> {
    commands
        .iter()
        .filter(|(o, _)| *o == op)
        .map(|(_, o)| o.clone())
        .collect()
}

/// The 3D textures that the frame groups that a frame makes bind, one per group.
fn bound_maps(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    operands(commands, Op::CreateBindGroup)
        .into_iter()
        .filter(|o| o[1] == layout::FRAME)
        .filter_map(|o| Some(o[3..].chunks(5).find(|e| e[0] == MAP_BINDING)?[2]))
        .collect()
}

/// The grid's texels along each axis: three sub-volumes along z, each with a padding slice at
/// either end.
fn texels() -> [u32; 3] {
    [COUNTS[0], COUNTS[1], 3 * (COUNTS[2] + 2)]
}

fn grid(texture: Handle) -> ProbeGrid {
    ProbeGrid {
        texture,
        origin: [-1.0, 0.0, -2.0],
        spacing: [1.0, 2.0, 0.5],
        counts: COUNTS,
        intensity: 0.5,
        environment_weight: 1.0,
        live_bounce: false,
        lamp_intensity: 1.0,
        later_bounces: false,
        sees_sky: false,
    }
}

fn check_grid<B: FrameBuilder>(
    mut world: World<B>,
    frame_of: impl Fn(&B) -> Option<ProbeGridUniform>,
) {
    let mut mock = MockBackend::default();
    let first = world.step(&mut mock, true);
    let maps = bound_maps(&first);
    let blank = *maps
        .first()
        .expect("the first frame binds a 3D texture in its frame groups");
    assert!(maps.iter().all(|&map| map == blank));
    let made = operands(&first, Op::CreateTexture);
    let blank_made = made.iter().find(|o| o[0] == blank).unwrap();
    assert_eq!(blank_made[8], view::D3);

    // A texture array of the grid's size is not a volume, and the frame groups never bind it.
    let [width, height, depth] = texels();
    let textures = world.renderer.settings_mut().textures_mut();
    let array = textures
        .create(TextureDesc {
            width,
            height,
            depth,
            format: format::RGBA16_FLOAT,
            mipmaps: false,
            levels: 1,
            sampling: Sampling::default(),
        })
        .unwrap();
    assert!(!textures.is_volume(array));
    let volume = textures
        .create_volume(width, height, depth, format::RGBA16_FLOAT)
        .unwrap();
    assert!(textures.is_volume(volume));
    let (words, _) = textures.set_data(volume, width, height).unwrap();
    assert_eq!(words.len(), (width * height * depth * 2) as usize);
    words.fill(0x3c00_3c00);
    textures.upload_all_next_frame();

    // The grid's 3D texture binds in the frame after its texels went up, with the grid's values.
    world
        .renderer
        .settings_mut()
        .set_probe_grid(Some(grid(volume)));
    let commands = world.step(&mut mock, false);
    let made = operands(&commands, Op::CreateTexture);
    let map = made
        .iter()
        .find(|o| o[8] == view::D3)
        .expect("the frame makes the grid's 3D texture");
    assert_eq!(
        (map[1], map[2], map[3], map[4]),
        (width, height, depth, format::RGBA16_FLOAT)
    );
    let maps = bound_maps(&commands);
    assert!(!maps.is_empty() && maps.iter().all(|&m| m == map[0] && m != blank));
    let uniform = frame_of(&world.renderer).expect("the camera's view draws");
    assert_eq!(uniform.origin, [-1.0, 0.0, -2.0, 1.0]);
    assert_eq!(uniform.inverse_spacing, [1.0, 0.5, 2.0, 0.0]);
    assert_eq!(uniform.counts, [3.0, 2.0, 4.0, 6.0]);
    // The probes hold the bounce itself, so its factor is the grid's intensity whatever lights the
    // scene has, and no surface's facing changes it.
    assert_eq!(uniform.bounce, [0.5, 0.5, 0.5, 1.0]);
    assert_eq!(uniform.bounce_x, [0.0, 0.0, 0.0, 0.5]);
    assert_eq!(uniform.bounce_z, [0.0; 4]);

    // The same grid with a live bounce takes the frame's directional lights: the first one, high in
    // the south, and a second one. The scene has no environment, so no sky adds to them.
    let settings = world.renderer.settings_mut();
    settings.set_probe_grid(Some(ProbeGrid {
        live_bounce: true,
        sees_sky: true,
        ..grid(volume)
    }));
    settings.set_sun([0.0, -0.8, -0.6], [1.0, 2.0, 4.0]);
    let mut fills = [FillLight::default(); MAX_FILL_DIRECTIONAL_LIGHTS];
    fills[0].direction = [0.6, -0.8, 0.0];
    fills[0].color = [1.0, 0.0, 0.0];
    settings.set_fills(&fills, 1);
    world.step(&mut mock, false);
    let uniform = frame_of(&world.renderer).expect("the camera's view draws");
    // Its probes see the sky, so the mark that ends its light past its box is set.
    assert_eq!(uniform.inverse_spacing, [1.0, 0.5, 2.0, 1.0]);
    let strength = 0.8 * std::f32::consts::FRAC_1_PI * 0.5;
    near(
        uniform.bounce,
        [2.0 * strength, 2.0 * strength, 4.0 * strength, 1.0],
    );
    near(uniform.bounce_x, [0.6 * strength, 0.0, 0.0, 0.5]);
    near(
        uniform.bounce_z,
        [-0.6 * strength, -1.2 * strength, -2.4 * strength, 0.5],
    );

    // Its lamps take a factor of their own, and the mark of later bounces adds 2 to the grid's own.
    settings_lamps(&mut world, volume, 0.25, true);
    world.step(&mut mock, false);
    let uniform = frame_of(&world.renderer).expect("the camera's view draws");
    assert_eq!(uniform.origin[3], 4.0);
    assert!((uniform.bounce_z[3] - 0.125).abs() < 1e-6);
    assert_eq!(
        uniform.bounce_x[3], 0.5,
        "the sky keeps the grid's own factor"
    );
    settings_lamps(&mut world, volume, 0.0, false);
    world.step(&mut mock, false);
    let uniform = frame_of(&world.renderer).expect("the camera's view draws");
    assert_eq!((uniform.origin[3], uniform.bounce_z[3]), (2.0, 0.0));
    world
        .renderer
        .settings_mut()
        .set_probe_grid(Some(ProbeGrid {
            later_bounces: true,
            ..grid(volume)
        }));
    world.step(&mut mock, false);
    let uniform = frame_of(&world.renderer).expect("the camera's view draws");
    assert_eq!(uniform.origin[3], 3.0, "a plain grid with later bounces");
    settings_lamps(&mut world, volume, 1.0, false);

    // With no directional light and no environment, the bounce gives nothing.
    let settings = world.renderer.settings_mut();
    settings.set_sun([0.0, -1.0, 0.0], [0.0; 3]);
    settings.set_fills(&fills, 0);
    world.step(&mut mock, false);
    let uniform = frame_of(&world.renderer).expect("the camera's view draws");
    assert_eq!(uniform.bounce, [0.0, 0.0, 0.0, 1.0]);
}

/// Sets the grid with a live bounce, its lamps' factor and its mark of later bounces.
fn settings_lamps<B: FrameBuilder>(world: &mut World<B>, volume: Handle, lamps: f32, later: bool) {
    world
        .renderer
        .settings_mut()
        .set_probe_grid(Some(ProbeGrid {
            live_bounce: true,
            sees_sky: true,
            lamp_intensity: lamps,
            later_bounces: later,
            ..grid(volume)
        }));
}

/// Checks that two rows of a uniform agree but for rounding.
fn near(got: [f32; 4], want: [f32; 4]) {
    for (a, b) in got.iter().zip(want) {
        assert!((a - b).abs() < 1e-5, "{got:?} is not {want:?}");
    }
}

fn camera_grid(frame: Option<&ViewFrame>) -> Option<ProbeGridUniform> {
    frame.map(|frame| frame.uniform.probe_grid)
}

/// A grid that the sketch sets before the page's first frame draws that frame with it, and the
/// frame's values name the grid: hold mode and `engine.captureFrame` read a first frame, so a grid
/// that waited for its texels to reach the GPU could never appear there. The lit builds carry the
/// grid's sampling, so the first frame creates them.
fn check_first_frame<B: FrameBuilder>(
    mut world: World<B>,
    frame_of: impl Fn(&B) -> Option<ProbeGridUniform>,
) {
    let mut mock = MockBackend::default();
    let [width, height, depth] = texels();
    // The setup makes the grid's 3D texture and fills it, before any frame draws.
    let textures = world.renderer.settings_mut().textures_mut();
    let volume = textures
        .create_volume(width, height, depth, format::RGBA16_FLOAT)
        .unwrap();
    let (words, _) = textures.set_data(volume, width, height).unwrap();
    words.fill(0x3c00_3c00);
    world
        .renderer
        .settings_mut()
        .set_probe_grid(Some(grid(volume)));
    // The page's first frame: the thread that draws has built no pipeline yet.
    world.pipelines_built = 0;
    let commands = world.step(&mut mock, true);
    let templates: Vec<u32> = operands(&commands, Op::CreateRenderPipeline)
        .iter()
        .map(|o| o[1])
        .collect();
    assert!(
        templates.contains(&template::INSTANCED_LIT),
        "the first frame creates the lit builds, which sample the grid: {templates:?}"
    );
    let made = operands(&commands, Op::CreateTexture);
    let map = made
        .iter()
        .find(|o| o[8] == view::D3 && o[1] == width && o[2] == height && o[3] == depth)
        .expect("the first frame makes the grid's 3D texture");
    let maps = bound_maps(&commands);
    assert!(
        maps.contains(&map[0]),
        "the frame that uploads the grid's texels binds them: {maps:?}, the grid's map is {}",
        map[0]
    );
    let uniform = frame_of(&world.renderer).expect("the camera's view draws");
    assert_eq!(uniform.origin, [-1.0, 0.0, -2.0, 1.0]);
}

#[test]
fn a_grid_binds_its_3d_texture_once_its_texels_are_up_and_an_array_is_no_volume() {
    check_grid(World::new(), |r: &GpuDrivenRenderer| {
        camera_grid(r.view_frame(ViewId::CAMERA))
    });
    let webgl2 = World::build(CpuCulledRenderer::new(CpuCulledConfig {
        multi_draw: true,
        ..CpuCulledConfig::default()
    }));
    check_grid(webgl2, |r: &CpuCulledRenderer| {
        camera_grid(r.view_frame(ViewId::CAMERA))
    });
}

#[test]
fn a_grid_set_before_the_first_frame_draws_that_frame_with_it() {
    check_first_frame(World::new(), |r: &GpuDrivenRenderer| {
        camera_grid(r.view_frame(ViewId::CAMERA))
    });
    let webgl2 = World::build(CpuCulledRenderer::new(CpuCulledConfig {
        multi_draw: true,
        ..CpuCulledConfig::default()
    }));
    check_first_frame(webgl2, |r: &CpuCulledRenderer| {
        camera_grid(r.view_frame(ViewId::CAMERA))
    });
}

/// A plain grid holds the bounce of one hour, so the screen's bounce light stops beside it. A grid
/// with a live bounce knows only its probes, so the screen's bounce light goes on beside it.
#[test]
fn the_screens_bounce_light_draws_beside_a_live_grid_and_stops_beside_a_plain_one() {
    let mut world: World<GpuDrivenRenderer> = World::new();
    // Only an HDR scene color holds light that a surface can send on.
    world.renderer.set_canvas_output(
        SceneColor::from_format(format::RGBA16_FLOAT),
        Antialias::Fxaa,
    );
    let settings = world.renderer.settings_mut();
    settings.set_bounce_rays(4);
    assert!(settings.bounce().is_some(), "no grid");
    let [width, height, depth] = texels();
    let texture = settings
        .textures_mut()
        .create_volume(width, height, depth, format::RGBA16_FLOAT)
        .unwrap();
    settings.set_probe_grid(Some(grid(texture)));
    assert!(settings.bounce().is_none(), "a plain grid");
    settings.set_probe_grid(Some(ProbeGrid {
        live_bounce: true,
        sees_sky: true,
        ..grid(texture)
    }));
    assert!(settings.bounce().is_some(), "a live grid");
}
