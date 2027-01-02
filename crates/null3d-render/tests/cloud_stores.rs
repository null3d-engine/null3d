//! What the layered clouds store, on both frame builders: the towers' shapes draw once, and the light
//! draws again only as far as the clouds, the lights or the camera moved. Checked through the mock
//! backend, which rejects what a real GPU would, and by decoding the lists that the builders record.

mod common;

use std::collections::HashMap;

use common::World;
use null3d_gpu::drawlist::{Op, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::background::{Background, BackgroundSource};
use null3d_render::cloud_layers::{CloudLayer, CloudLayers};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::FrameBuilder;
use null3d_render::physical_sky::Atmosphere;

/// The vertices that draw one row of the light: six for each of its eight columns, a slice for each
/// (lib/cloud_store.wgsl's `LIGHT_COLUMNS`).
const ROW_VERTICES: u32 = 6 * 8;

/// A sky with one layer of towers that the wind has carried `offset` meters.
fn sky(offset: f32, layered: bool) -> Atmosphere {
    let mut clouds = CloudLayers {
        on: layered,
        count: 1,
        wind_offset: offset,
        ..CloudLayers::default()
    };
    clouds.layers[0] = CloudLayer::default();
    Atmosphere {
        clouds,
        cloud_coverage: 0.4,
        ..Atmosphere::default()
    }
}

/// The frames of one world, and the pipelines that they drew the stores with.
struct Stores<B: FrameBuilder> {
    world: World<B>,
    mock: MockBackend,
    pipelines: HashMap<u32, u32>,
    /// The big textures that the GPU holds for the stores.
    held: Vec<u32>,
}

impl<B: FrameBuilder> Stores<B> {
    fn new(world: World<B>) -> Self {
        let mut stores = Self {
            world,
            mock: MockBackend::default(),
            pipelines: HashMap::new(),
            held: Vec::new(),
        };
        stores.world.renderer.settings_mut().set_cloud_steps(32);
        stores
    }

    fn sky(&mut self, sky: Atmosphere) {
        let settings = self.world.renderer.settings_mut();
        settings.set_background_source(Some(Background {
            source: BackgroundSource::Atmosphere(sky),
            intensity: 1.0,
            blur: 0.0,
            rotation: [0.0; 3],
            sun_visibility: 1.0,
        }));
    }

    /// Records a frame: the draws of the shapes in it, and the first row and the count of each draw of
    /// the light. The light's shader draws one tile of six vertices for each slice, so a row of eight
    /// slices takes the vertices of its columns: a draw that names fewer is not a row of the store.
    fn frame(&mut self) -> (usize, Vec<(u32, u32)>) {
        let commands = self.world.step(&mut self.mock, false);
        let mut drawing = 0;
        let (mut shapes, mut light) = (0, Vec::new());
        for (op, o) in &commands {
            match op {
                Op::CreateRenderPipeline => {
                    self.pipelines.insert(o[0], o[1]);
                }
                Op::CreateTexture if o[1] == 1024 && [480, 992].contains(&o[2]) => {
                    self.held.push(o[0]);
                }
                Op::DestroyTexture => self.held.retain(|id| *id != o[0]),
                Op::SetPipeline => drawing = self.pipelines.get(&o[0]).copied().unwrap_or(0),
                Op::Draw if drawing == template::CLOUD_BUBBLES => shapes += 1,
                Op::Draw if drawing == template::CLOUD_LIGHT => {
                    assert_eq!(
                        o[2] % ROW_VERTICES,
                        0,
                        "a light draw starts at a row's first tile"
                    );
                    assert_eq!(
                        o[0] % ROW_VERTICES,
                        0,
                        "a light draw names whole rows of eight slices"
                    );
                    light.push((o[2] / ROW_VERTICES, o[0] / ROW_VERTICES));
                }
                _ => {}
            }
        }
        (shapes, light)
    }

    /// Records frames until nothing draws into the stores, and says how many did.
    fn settle(&mut self) -> usize {
        let drawn = (0..12).filter(|_| self.frame() != (0, vec![])).count();
        assert_eq!(self.frame(), (0, vec![]), "a still sky draws no light");
        drawn
    }
}

const ALL: [(u32, u32); 1] = [(0, 4)];

fn the_stores_draw_what_changed<B: FrameBuilder>(world: World<B>) {
    let mut stores = Stores::new(world);
    stores.sky(sky(0.0, true));
    // The first frame to draw makes both textures' shapes and the whole light.
    let first = (0..4)
        .map(|_| stores.frame())
        .find(|drawn| drawn.0 > 0)
        .expect("a frame draws the stores");
    assert_eq!(first, (2, ALL.to_vec()));
    assert_eq!(stores.held.len(), 2);
    stores.settle();

    // A breath of wind moves the light by less than anyone sees.
    stores.sky(sky(1.0, true));
    assert_eq!(stores.frame(), (0, vec![]));

    // The wind moves the clouds a little in each frame, and each frame draws the next row.
    let rows: Vec<_> = (1..=5)
        .map(|k| {
            stores.sky(sky(20.0 * k as f32, true));
            stores.frame()
        })
        .collect();
    let turns: Vec<_> = rows.iter().map(|(_, light)| light[0]).collect();
    assert!(
        rows.iter()
            .all(|(shapes, light)| *shapes == 0 && light.len() == 1)
    );
    assert!(turns.iter().all(|&(_, count)| count == 1), "{turns:?}");
    for pair in turns.windows(2) {
        assert_eq!(pair[1].0, (pair[0].0 + 1) % 4, "{turns:?}");
    }
    assert_eq!(stores.settle(), 3, "the other rows follow the last change");

    // A jump of the clouds draws all of the light in its own frame.
    stores.sky(sky(40_000.0, true));
    assert_eq!(stores.frame(), (0, ALL.to_vec()));
    stores.settle();
}

/// Switches to clouds without layers and back, and loses the GPU. The mock refuses an object that its
/// GPU does not hold.
fn the_stores_come_and_go<B: FrameBuilder>(world: World<B>) {
    let mut stores = Stores::new(world);
    for _ in 0..3 {
        stores.sky(sky(0.0, true));
        stores.settle();
        assert_eq!(stores.held.len(), 2);
        stores.sky(sky(0.0, false));
        assert_eq!(stores.settle(), 0);
        assert!(stores.held.is_empty(), "plain clouds hold no stores");
    }
    stores.sky(sky(0.0, true));
    stores.settle();
    stores.world.renderer.reset_gpu();
    stores.mock = MockBackend::default();
    stores.pipelines.clear();
    let shapes: usize = (0..4).map(|_| stores.frame().0).sum();
    assert_eq!(shapes, 2, "the new GPU draws the shapes");
}

fn webgl2() -> World<CpuCulledRenderer> {
    World::build(CpuCulledRenderer::new(CpuCulledConfig::default()))
}

#[test]
fn the_stores_draw_what_changed_on_webgpu() {
    the_stores_draw_what_changed(World::new());
}

#[test]
fn the_stores_draw_what_changed_on_webgl2() {
    the_stores_draw_what_changed(webgl2());
}

#[test]
fn the_stores_come_and_go_on_webgpu() {
    the_stores_come_and_go(World::new());
}

#[test]
fn the_stores_come_and_go_on_webgl2() {
    the_stores_come_and_go(webgl2());
}
