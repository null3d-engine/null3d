//! The shadows of the sky's clouds on both frame builders: a scene without them records nothing of
//! them; their map draws once for a still sky, and again only when the clouds, the sun or the grid's
//! cell under the camera change; and they draw on every quality setting, from the analytic sky's
//! clouds, and from layers that a scene names. Checked through the mock backend, which rejects what
//! a real GPU would, and by decoding the lists that the builders record.

mod common;

use std::collections::HashMap;

use common::World;
use null3d_gpu::drawlist::{Op, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::background::{Background, BackgroundSource, Sky};
use null3d_render::cloud_layers::{CloudLayer, CloudLayers};
use null3d_render::cloud_shadow::CloudShadows;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::FrameBuilder;
use null3d_render::physical_sky::Atmosphere;

const SHADOWS: CloudShadows = CloudShadows {
    intensity: 1.0,
    distance: 1000.0,
    height: 1500.0,
    own: None,
};

fn background(source: BackgroundSource) -> Option<Background> {
    Some(Background {
        source,
        intensity: 1.0,
        blur: 0.0,
        rotation: [0.0; 3],
        sun_visibility: 1.0,
    })
}

/// One layer of clouds that the wind has carried `offset` meters.
fn layers(offset: f32) -> CloudLayers {
    let mut clouds = CloudLayers {
        on: true,
        count: 1,
        wind_offset: offset,
        ..CloudLayers::default()
    };
    clouds.layers[0] = CloudLayer::default();
    clouds
}

/// The map's pipeline and the number of its draws in the frames of one world.
struct Maps<B: FrameBuilder> {
    world: World<B>,
    mock: MockBackend,
    pipeline: Option<u32>,
    /// The texels along each side of the last draw, and the rows above it in its target.
    side: u32,
    top: u32,
    /// The rows of each texture, and the texture that the last view shows a layer of.
    rows: HashMap<u32, u32>,
    viewed: u32,
}

impl<B: FrameBuilder> Maps<B> {
    fn new(world: World<B>) -> Self {
        Self {
            world,
            mock: MockBackend::default(),
            pipeline: None,
            side: 0,
            top: 0,
            rows: HashMap::new(),
            viewed: 0,
        }
    }

    /// Records a frame and counts the draws of the map in it.
    fn drawn(&mut self, structure_changed: bool) -> usize {
        let commands = self.world.step(&mut self.mock, structure_changed);
        for (op, o) in &commands {
            if *op == Op::CreateRenderPipeline && o[1] == template::CLOUD_SHADOW_LAYERS {
                assert_eq!(self.pipeline, None, "one pipeline draws the map");
                self.pipeline = Some(o[0]);
            }
        }
        let mut draws = 0;
        let mut place = (0, 0);
        let mut target = 0;
        let mut views = HashMap::new();
        for (op, o) in &commands {
            if *op == Op::CreateTexture {
                self.rows.insert(o[0], o[2]);
            } else if *op == Op::CreateTextureView {
                views.insert(o[0], o[1]);
            } else if *op == Op::BeginRenderPass {
                target = o[0];
            } else if *op == Op::SetViewport {
                place = (o[1], o[2]);
            } else if *op == Op::SetPipeline && Some(o[0]) == self.pipeline {
                (self.top, self.side) = place;
                self.viewed = views.get(&target).copied().unwrap_or(self.viewed);
                draws += 1;
            }
        }
        draws
    }

    fn sky(&mut self, source: BackgroundSource) {
        let settings = self.world.renderer.settings_mut();
        settings.set_background_source(background(source));
    }

    fn shadows(&mut self, shadows: Option<CloudShadows>) {
        self.world
            .renderer
            .settings_mut()
            .set_cloud_shadows(shadows);
    }
}

/// `rows_from_bottom` says whether the GPU stores the image's last row first, as WebGL2 does.
fn the_map_draws_only_when_it_changes<B: FrameBuilder>(
    world: World<B>,
    steps: u32,
    rows_from_bottom: bool,
) {
    let mut maps = Maps::new(world);
    let settings = maps.world.renderer.settings_mut();
    settings.set_cloud_steps(steps);
    let sky = |offset: f32| {
        BackgroundSource::Atmosphere(Atmosphere {
            clouds: layers(offset),
            ..Atmosphere::default()
        })
    };
    maps.sky(sky(0.0));
    assert_eq!(maps.drawn(true), 0);
    assert_eq!(
        maps.pipeline, None,
        "a scene without the shadows asks for none of it"
    );

    maps.shadows(Some(SHADOWS));
    // The march waits for its noise field, and then draws the map again.
    let first = (0..4).map(|_| maps.drawn(false)).sum::<usize>();
    assert!((1..=2).contains(&first), "{first}");
    assert_eq!(maps.drawn(false), 0, "a still sky draws no map");

    // A texel of the map is about 8 units wide.
    let at = |maps: &mut Maps<B>, camera: [f32; 3]| {
        let world = &mut maps.world;
        world.scene.set_position(world.camera, camera).unwrap();
        maps.drawn(false)
    };
    at(&mut maps, [0.0; 3]);
    assert_eq!(at(&mut maps, [1.0, 2.0, 1.0]), 0, "a step within a texel");
    assert_eq!(
        at(&mut maps, [9.0, 2.0, 1.0]),
        1,
        "a step to the next texel"
    );
    maps.sky(sky(25.0));
    assert_eq!(maps.drawn(false), 1, "the wind moved the clouds");
    let settings = maps.world.renderer.settings_mut();
    settings.set_sun([-1.0, -2.2, -1.0], [3.0; 3]);
    assert_eq!(maps.drawn(false), 1, "the sun moved");
    assert_eq!(maps.side, 256);
    let settings = maps.world.renderer.settings_mut();
    settings.set_sun([-1.0, -0.05, -1.0], [3.0; 3]);
    assert_eq!(maps.drawn(false), 1);
    assert_eq!(maps.side, 4, "a low sun draws the clouds' mean alone");
    let rows = maps.rows[&maps.viewed];
    assert!(rows >= 256, "{rows}");
    let top = if rows_from_bottom { rows - 4 } else { 0 };
    assert_eq!(maps.top, top, "the mean lies in the texels stored first");
    maps.shadows(None);
    assert_eq!(maps.drawn(false), 0);
}

/// Turns the shadows on and off many times, which makes nothing on the GPU,
/// then loses the GPU, whose mock refuses an object that the new one does not hold.
fn the_map_outlives_many_switches_and_a_lost_gpu<B: FrameBuilder>(world: World<B>) {
    let mut maps = Maps::new(world);
    maps.sky(BackgroundSource::Atmosphere(Atmosphere {
        clouds: layers(0.0),
        ..Atmosphere::default()
    }));
    maps.drawn(true);
    maps.shadows(Some(SHADOWS));
    for _ in 0..4 {
        maps.drawn(false);
    }
    for _ in 0..50 {
        for shadows in [None, Some(SHADOWS)] {
            maps.shadows(shadows);
            let commands = maps.world.step(&mut maps.mock, false);
            assert!(!commands.iter().any(|(op, _)| matches!(
                op,
                Op::CreateBuffer | Op::CreateTexture | Op::CreateTextureView | Op::CreateBindGroup
            )));
        }
    }
    assert_eq!(maps.drawn(false), 0, "the GPU still holds the map");

    maps.world.renderer.reset_gpu();
    maps.mock = MockBackend::default();
    maps.pipeline = None;
    let drawn = (0..4).map(|_| maps.drawn(false)).sum::<usize>();
    assert!(drawn >= 1, "the new GPU draws the map");
}

fn every_kind_of_cloud_draws_a_map<B: FrameBuilder>(world: impl Fn() -> World<B>) {
    let flat = Atmosphere {
        cloud_coverage: 0.4,
        ..Atmosphere::default()
    };
    let own = CloudShadows {
        own: Some((layers(0.0), 0.0)),
        ..SHADOWS
    };
    let analytic = BackgroundSource::Sky(Sky::default());
    for (source, shadows, physical, draws) in [
        (Some(BackgroundSource::Atmosphere(flat)), SHADOWS, true, 1),
        (Some(BackgroundSource::Atmosphere(flat)), SHADOWS, false, 1),
        (Some(analytic), SHADOWS, true, 1),
        (Some(analytic), own, true, 1),
        (None, own, true, 1),
        (None, SHADOWS, true, 0),
    ] {
        let mut maps = Maps::new(world());
        let settings = maps.world.renderer.settings_mut();
        settings.set_physical_sky(physical);
        settings.set_background_source(source.and_then(background));
        settings.set_cloud_shadows(Some(shadows));
        let drawn = (0..3).map(|k| maps.drawn(k == 0)).sum::<usize>();
        assert_eq!(drawn, draws, "{source:?} with {:?}", shadows.own.is_some());
    }
}

fn webgl2() -> World<CpuCulledRenderer> {
    World::build(CpuCulledRenderer::new(CpuCulledConfig::default()))
}

#[test]
fn the_map_draws_only_when_it_changes_on_webgpu() {
    the_map_draws_only_when_it_changes(World::new(), 32, false);
    the_map_draws_only_when_it_changes(World::new(), 0, false);
}

#[test]
fn the_map_draws_only_when_it_changes_on_webgl2() {
    the_map_draws_only_when_it_changes(webgl2(), 32, true);
    the_map_draws_only_when_it_changes(webgl2(), 0, true);
}

#[test]
fn the_map_outlives_many_switches_and_a_lost_gpu_on_webgpu() {
    the_map_outlives_many_switches_and_a_lost_gpu(World::new());
}

#[test]
fn the_map_outlives_many_switches_and_a_lost_gpu_on_webgl2() {
    the_map_outlives_many_switches_and_a_lost_gpu(webgl2());
}

#[test]
fn every_kind_of_cloud_draws_a_map_on_webgpu() {
    every_kind_of_cloud_draws_a_map(World::new);
}

#[test]
fn every_kind_of_cloud_draws_a_map_on_webgl2() {
    every_kind_of_cloud_draws_a_map(webgl2);
}
