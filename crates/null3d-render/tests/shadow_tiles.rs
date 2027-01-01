//! The shadow atlas of point and spot lights on both frame builders: which lights get tiles, and
//! which tiles draw in each frame. A still scene draws no tile, and a caster that moves draws only
//! the tiles of the lights within its reach. Checked through the mock backend, which rejects what
//! a real GPU would, and by decoding the lists the builders record.

mod common;

use std::collections::{HashMap, HashSet};

use common::{BATCH_ROWS, LENS, Rng, World, count};
use null3d_core::animation::{Channel, Interpolation, Play, SourceTrack, resample};
use null3d_core::handle::Handle;
use null3d_core::lights::{LightTable, kind, value};
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{NO_TARGET, Op, format, template, texture_usage, view};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{FrameBuilder, NO_MESH, RecordError};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::light_grid::LightGrid;
use null3d_render::materials::{Shading, feature, param};
use null3d_render::shadow_tiles::{AtlasShape, MAX_REDRAWS, ShadowTiles, TileSettings};
use null3d_render::shadows::{CascadeDepth, ShadowQuality};
use null3d_render::view::ViewId;

/// Two tiles of 256 texels, without point light shadows.
const TWO_TILES: TileSettings = TileSettings {
    tiles: 2,
    size: 256,
    point_shadows: false,
};

/// What each builder tells the tests.
trait Tiles: FrameBuilder {
    fn tiles(&self) -> &ShadowTiles;
    fn grid(&self) -> &LightGrid;
}

impl Tiles for GpuDrivenRenderer {
    fn tiles(&self) -> &ShadowTiles {
        self.shadow_tiles()
    }
    fn grid(&self) -> &LightGrid {
        self.light_grid()
    }
}

impl Tiles for CpuCulledRenderer {
    fn tiles(&self) -> &ShadowTiles {
        self.shadow_tiles()
    }
    fn grid(&self) -> &LightGrid {
        self.light_grid()
    }
}

/// The common world drawn by `renderer`, with a light table, the atlas set up as `settings`, and
/// the lit box at x = -3 and the ball at x = 1 casting shadows. The object at x = 3 casts too, out
/// of every light's reach.
fn world<B: Tiles>(renderer: B, settings: TileSettings) -> World<B> {
    let mut world = World::build(renderer);
    world.light_table = Some(LightTable::new());
    world.renderer.settings_mut().set_tile_settings(settings);
    let [lit_box, unlit_box, ball, hidden] = world.objects[..] else {
        panic!("four objects")
    };
    let casts = flags::CAST_SHADOWS | flags::RECEIVE_SHADOWS;
    let commands = [
        Command::set_flags(lit_box, casts, casts),
        Command::set_flags(ball, casts, casts),
        Command::set_flags(unlit_box, flags::CAST_SHADOWS, flags::CAST_SHADOWS),
        Command::set_flags(hidden, flags::CAST_SHADOWS, flags::CAST_SHADOWS),
    ];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    world
}

/// Records the next frame and replays it, and returns its commands.
fn step<B: Tiles>(
    world: &mut World<B>,
    mock: &mut MockBackend,
    structure: bool,
) -> Vec<(Op, Vec<u32>)> {
    world.frame += 1;
    world.record(structure);
    mock.replay(world.renderer.list(world.frame).words())
        .unwrap();
    world.commands()
}

/// The render passes that draw depth alone: the shadow passes.
fn depth_passes(commands: &[(Op, Vec<u32>)]) -> usize {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::BeginRenderPass && o[0] == NO_TARGET)
        .count()
}

/// Checks that a still scene draws no tile, and that only casters within a light's reach draw its
/// tile again, on either builder.
fn tiles_draw_only_when_their_casters_or_lights_move<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    let [lit_box, _, _, far] = world.objects[..] else {
        panic!("four objects")
    };
    let light = world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    let first = step(&mut world, &mut mock, true);

    // One light casts, so the atlas has one layer of 256 texels, which the frame draws.
    let atlases: Vec<_> = first
        .iter()
        .filter(|(op, o)| {
            *op == Op::CreateTexture && o[4] == format::DEPTH32_FLOAT && o[8] == view::D2_ARRAY
        })
        .map(|(_, o)| o[1..4].to_vec())
        .collect();
    assert!(atlases.contains(&vec![256, 256, 1]), "{atlases:?}");
    assert_eq!(world.renderer.tiles().drawn(), 1);
    assert_eq!(depth_passes(&first), 1);
    assert!(world.renderer.tiles().frame(0).is_some());
    assert!(world.renderer.casts_tile_shadows());

    // A still frame draws no tile, and its light still casts shadows.
    let still = step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
    assert_eq!(depth_passes(&still), 0);
    assert!(world.renderer.casts_tile_shadows());

    // A caster beyond the light's reach moves: still no tile.
    world.scene.set_position(far, [3.0, 0.5, 0.0]).unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // A caster within its reach moves: the tile draws once, then rests.
    world.scene.set_position(lit_box, [-3.0, 0.5, 0.0]).unwrap();
    let moved = step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    assert_eq!(depth_passes(&moved), 1);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // A caster that leaves the light's reach draws it once more, as its shadow goes.
    world.scene.set_position(lit_box, [30.0, 0.0, 0.0]).unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // The light moves: its tile draws again.
    world.scene.set_position(light, [-3.0, 4.5, 0.0]).unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
}

/// Follows the shadow tint map through a test's frames: which of its layers, the cascades' first
/// and the tiles' after them, a pass has drawn since the map was made or [`TintMap::forget`] ran.
#[derive(Default)]
struct TintMap {
    /// The map's id. A frame that makes the map again names another.
    texture: u32,
    /// How often a frame made the map.
    made: usize,
    /// The layer that each render target of the map draws into.
    targets: HashMap<u32, usize>,
    full: Vec<bool>,
    /// The layers that the last frame drew.
    drawn: Vec<usize>,
}

impl TintMap {
    fn follow(&mut self, commands: &[(Op, Vec<u32>)]) {
        self.drawn.clear();
        for (op, o) in commands {
            match op {
                Op::CreateTexture
                    if o[4] == format::RGBA8_UNORM
                        && o[5] & texture_usage::RENDER_ATTACHMENT != 0
                        && o[8] == view::D2_ARRAY
                        // Another view's targets are as wide as its picture, and a stand-in for a
                        // texture has one texel.
                        && o[1] == o[2]
                        && o[1] > 1 =>
                {
                    self.texture = o[0];
                    self.made += 1;
                    self.full = vec![false; o[3] as usize];
                    self.targets = HashMap::from([(o[0], 0)]);
                }
                Op::CreateTextureView if self.texture > 0 && o[1] == self.texture => {
                    self.targets.insert(o[0], o[3] as usize);
                }
                // Another texture may take the id of one that is gone.
                Op::DestroyTexture if o[0] == self.texture => {
                    self.texture = 0;
                    self.targets.clear();
                }
                Op::DestroyTexture => {
                    self.targets.remove(&o[0]);
                }
                Op::BeginRenderPass => {
                    if let Some(&layer) = self.targets.get(&o[0]) {
                        self.full[layer] = true;
                        self.drawn.push(layer);
                    }
                }
                _ => {}
            }
        }
    }

    /// Counts every layer as one with an old color.
    fn forget(&mut self) {
        self.full.fill(false);
    }
}

/// Draws the next frame and follows its tints. Each tile that draws writes its own layer, after
/// those of the cascades, and no other.
fn step_tints<B: Tiles>(world: &mut World<B>, mock: &mut MockBackend, tints: &mut TintMap) {
    let commands = step(world, mock, false);
    tints.follow(&commands);
    if tints.made > 0 {
        let tiles = world.renderer.tiles();
        let layers = tiles.shape().map_or(0, |shape| shape.layers as usize);
        let first = tints.full.len() - layers;
        let drawn: Vec<usize> = (tints.drawn.iter().copied())
            .filter(|&layer| layer >= first)
            .collect();
        let expected: Vec<usize> = (0..layers)
            .filter(|&tile| tiles.frame(tile).is_some())
            .map(|tile| first + tile)
            .collect();
        assert_eq!(drawn, expected, "the layers of the tiles that drew");
    }
}

/// Sets a value of the material of the casters.
fn set_caster<B: Tiles>(world: &mut World<B>, at: usize, values: &[f32]) {
    let materials = world.renderer.settings_mut().materials_mut();
    materials.set(1, at, values).unwrap();
}

/// The shadows of these tests: far cascades take turns, so a layer that must draw outside its turn
/// shows.
fn with_far_turns<B: Tiles>(world: &mut World<B>, far_interval: u32) {
    let quality = ShadowQuality {
        far_interval,
        ..ShadowQuality::default()
    };
    world.renderer.settings_mut().set_shadow_quality(quality);
}

/// Runs a check on every way that a frame is built: the GPU's culling, its direct draws, and the
/// CPU's culling with and without multi-draw.
macro_rules! on_every_builder {
    ($($name:ident: $check:ident;)*) => {$(
        #[test]
        fn $name() {
            for direct_draws in [false, true] {
                $check(GpuDrivenRenderer::new(RendererConfig {
                    direct_draws,
                    ..Default::default()
                }));
            }
            for multi_draw in [true, false] {
                $check(CpuCulledRenderer::new(CpuCulledConfig {
                    multi_draw,
                    ..CpuCulledConfig::default()
                }));
            }
        }
    )*};
}

on_every_builder! {
    a_new_shadow_color_draws_what_rests: check_new_shadow_color;
    a_new_shape_of_the_tint_map_draws_every_layer: check_new_shape_of_the_tint_map;
    without_a_tint_a_new_cascade_count_draws_no_tile: check_new_cascades_without_a_tint;
    a_new_tint_map_waits_for_no_later_frame: check_new_tint_map_under_the_cap;
    tints_are_whole_when_the_camera_comes_back: check_tints_without_a_camera;
    no_tile_waits_once_the_first_tint_has_its_pipelines: check_late_tints_of_many_tiles;
    cascades_wait_for_the_last_late_tint_pipeline: check_later_tint_pipelines;
    tints_are_whole_after_a_break: check_tints_after_a_break;
    cascades_draw_again_once_late_tint_pipelines_are_built: check_late_tint_pipelines;
}

/// A new color of a tinted shadow draws the resting lamp, the hero and every far cascade in the
/// same frame, whichever of the material's values changed it. A value that the material holds
/// already draws nothing.
fn check_new_shadow_color<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    with_far_turns(&mut world, 4);
    let lamp = world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let (_, sun) = world.add_sun(3);
    let hero = world.objects[0];
    let table = world.light_table.as_mut().unwrap();
    table.set_hero(sun, hero).unwrap();
    table.set_value(sun, value::HERO_SIZE, 256.0).unwrap();
    // Without a tint, the volume of a material changes no shadow map.
    set_caster(&mut world, param::THICKNESS, &[0.5]);
    set_caster(&mut world, param::ATTENUATION_DISTANCE, &[2.0]);
    let (mut mock, mut tints) = (MockBackend::default(), TintMap::default());
    world.frame = 0;
    step(&mut world, &mut mock, true);
    step(&mut world, &mut mock, false);
    set_caster(&mut world, param::THICKNESS, &[0.6]);
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!((world.renderer.tiles().drawn(), tints.made), (0, 0));

    let changes: [(usize, &[f32]); 6] = [
        (param::SHADOW_TRANSMISSION, &[0.8, 0.1, 0.1]),
        (param::SHADOW_TRANSMISSION, &[0.1, 0.8, 0.1]),
        (param::THICKNESS, &[0.2]),
        (param::ATTENUATION_COLOR, &[0.9, 0.3, 0.1]),
        (param::ATTENUATION_DISTANCE, &[0.4]),
        (param::ATTENUATION_DISTANCE, &[0.0]),
    ];
    for (at, values) in changes {
        set_caster(&mut world, at, values);
        tints.forget();
        step_tints(&mut world, &mut mock, &mut tints);
        // Three cascades, the lamp's tile and the hero's.
        assert_eq!(tints.full, [true; 5], "{at} to {values:?}");
        set_caster(&mut world, at, values);
        step_tints(&mut world, &mut mock, &mut tints);
        assert_eq!(world.renderer.tiles().drawn(), 0, "{at} at {values:?}");
        assert!(tints.drawn.len() < 3, "{at} at {values:?}");
    }
    assert_eq!(tints.made, 1);

    // The lamp moves: its layer alone draws, beside those of the cascades whose turn it is.
    world.scene.set_position(lamp, [-3.0, 4.5, 0.0]).unwrap();
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(world.renderer.tiles().drawn(), 1);

    // The last tint goes: the lamp's plain shadow draws once more.
    set_caster(&mut world, param::SHADOW_TRANSMISSION, &[0.0; 3]);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 2);
}

/// The shadow tint map holds the cascades' layers and the tiles' in one texture. Whatever changes
/// its shape makes it again, empty, so all of its layers draw in the same frame, also those of
/// lamps and far cascades that rest.
fn check_new_shape_of_the_tint_map<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    with_far_turns(&mut world, 4);
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let (sun, light) = world.add_sun(3);
    let hero = world.objects[0];
    set_caster(&mut world, param::SHADOW_TRANSMISSION, &[0.8, 0.1, 0.1]);
    let (mut mock, mut tints) = (MockBackend::default(), TintMap::default());
    world.frame = 0;
    let first = step(&mut world, &mut mock, true);
    tints.follow(&first);
    assert_eq!(tints.full, [true; 4]);

    type Change<'a, B> = (&'a str, usize, &'a dyn Fn(&mut World<B>));
    let set = |world: &mut World<B>, at, v| {
        let table = world.light_table.as_mut().unwrap();
        table.set_value(light, at, v).unwrap();
    };
    let casts = |world: &mut World<B>, on: u32| {
        let casting = [Command::set_flags(sun, flags::CAST_SHADOWS, on)];
        world.scene.apply_commands(&casting, world.frame).unwrap();
    };
    let changes: [Change<'_, B>; 10] = [
        ("two cascades", 3, &|w| set(w, value::SHADOW_CASCADES, 2.0)),
        ("four cascades", 5, &|w| set(w, value::SHADOW_CASCADES, 4.0)),
        ("finer cascades", 5, &|w| {
            set(w, value::SHADOW_MAP_SIZE, 1024.0)
        }),
        ("coarser cascades", 5, &|w| {
            set(w, value::SHADOW_MAP_SIZE, 512.0)
        }),
        ("a second lamp", 6, &|w| {
            w.add_spot([1.0, 4.0, 0.0], 6.0);
        }),
        ("a hero", 7, &|w| {
            let table = w.light_table.as_mut().unwrap();
            table.set_hero(light, hero).unwrap();
            table.set_value(light, value::HERO_SIZE, 256.0).unwrap();
        }),
        ("finer tiles", 7, &|w| {
            let settings = TileSettings {
                size: 1024,
                ..TWO_TILES
            };
            w.renderer.settings_mut().set_tile_settings(settings);
        }),
        ("no hero", 6, &|w| {
            let table = w.light_table.as_mut().unwrap();
            table.set_hero(light, Handle::NONE).unwrap();
        }),
        ("no sun", 2, &|w| casts(w, 0)),
        ("the sun again", 6, &|w| casts(w, flags::CAST_SHADOWS)),
    ];
    for (name, layers, change) in changes {
        // The turns move on, so a change that forgets a far cascade meets it between two turns.
        step_tints(&mut world, &mut mock, &mut tints);
        assert_eq!(world.renderer.tiles().drawn(), 0, "before {name}");
        let made = tints.made;
        change(&mut world);
        step_tints(&mut world, &mut mock, &mut tints);
        assert_eq!(tints.made, made + 1, "{name}");
        assert_eq!(tints.full, vec![true; layers], "{name}");
    }
}

/// Without a tint there is no such map, so a lamp's tile rests while the cascades change.
fn check_new_cascades_without_a_tint<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let (_, light) = world.add_sun(3);
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    for cascades in [2, 4, 1] {
        let table = world.light_table.as_mut().unwrap();
        table
            .set_value(light, value::SHADOW_CASCADES, cascades as f32)
            .unwrap();
        let commands = step(&mut world, &mut mock, false);
        assert_eq!(depth_passes(&commands), cascades, "the new cascades alone");
        assert_eq!(world.renderer.tiles().drawn(), 0, "{cascades} cascades");
    }
}

/// More tiles than a frame draws again: all of them draw in the frame that makes the tint map, as
/// a layer that waited would have no color. A new color alone keeps the cap. A frame that only
/// loads draws nothing, so the next frame draws every tile too.
fn check_new_tint_map_under_the_cap<B: Tiles>(renderer: B) {
    let mut world = world(renderer, FOUR_CUBES);
    for x in [-4.5, -1.5, 1.5, 4.5] {
        world.add_point([x, 1.5, 0.0], 6.0);
    }
    let (_, light) = world.add_sun(3);
    let (mut mock, mut tints) = (MockBackend::default(), TintMap::default());
    world.frame = 0;
    world.draws = false;
    step(&mut world, &mut mock, true);
    world.draws = true;
    step(&mut world, &mut mock, false);
    assert_eq!(
        world.renderer.tiles().drawn(),
        24,
        "after a frame of loading"
    );
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    set_caster(&mut world, param::SHADOW_TRANSMISSION, &[0.8, 0.1, 0.1]);
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(tints.full, [true; 27], "the first tint");
    let table = world.light_table.as_mut().unwrap();
    table.set_value(light, value::SHADOW_CASCADES, 2.0).unwrap();
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!((tints.made, &tints.full[..]), (2, &[true; 26][..]));

    set_caster(&mut world, param::SHADOW_TRANSMISSION, &[0.1, 0.8, 0.1]);
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(world.renderer.tiles().drawn(), MAX_REDRAWS);
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(world.renderer.tiles().drawn(), 24 - MAX_REDRAWS);
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(world.renderer.tiles().drawn(), 0);
}

/// Four point lights, whose 24 tiles are more than a frame draws again, and a sun with three
/// cascades that take turns.
fn with_many_tiles<B: Tiles>(renderer: B) -> World<B> {
    let mut world = world(renderer, FOUR_CUBES);
    with_far_turns(&mut world, 4);
    for x in [-4.5, -1.5, 1.5, 4.5] {
        world.add_point([x, 1.5, 0.0], 6.0);
    }
    world.add_sun(3);
    world.frame = 0;
    world
}

/// Without a camera the sun has no cascades to draw, so the tint map holds the tiles alone, and the
/// camera's return makes it again, empty. All of its layers draw in that frame.
fn check_tints_without_a_camera<B: Tiles>(renderer: B) {
    let mut world = with_many_tiles(renderer);
    set_caster(&mut world, param::SHADOW_TRANSMISSION, &[0.8, 0.1, 0.1]);
    let (mut mock, mut tints) = (MockBackend::default(), TintMap::default());
    let first = step(&mut world, &mut mock, true);
    tints.follow(&first);
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!((tints.made, &tints.full[..]), (1, &[true; 27][..]));

    let camera = world.camera;
    world.renderer.settings_mut().set_camera(Handle::NONE, LENS);
    step(&mut world, &mut mock, false);
    step(&mut world, &mut mock, false);
    world.renderer.settings_mut().set_camera(camera, LENS);
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!((tints.made, &tints.full[..]), (2, &[true; 27][..]));
}

/// The tiles of the first tint draw in every frame until its pipelines are built, as each may still
/// hold no color. None waits under the cap then, and all of them rest after it.
fn check_late_tints_of_many_tiles<B: Tiles>(renderer: B) {
    let mut world = with_many_tiles(renderer);
    let (mut mock, mut tints) = (MockBackend::default(), TintMap::default());
    step(&mut world, &mut mock, true);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    set_caster(&mut world, param::SHADOW_TRANSMISSION, &[0.8, 0.1, 0.1]);
    let before = world.frame;
    world.pipelines_built = before;
    for frame in 0..4 {
        step_tints(&mut world, &mut mock, &mut tints);
        assert_eq!(world.renderer.tiles().drawn(), 24, "frame {frame}");
    }
    // The next frame hears that the pipelines are built, so its tiles have their colors.
    world.pipelines_built = world.frame;
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(world.renderer.tiles().drawn(), 24);
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // A new color keeps the cap, also while a pipeline builds, and the tiles take turns.
    world.pipelines_built = before;
    set_caster(&mut world, param::SHADOW_TRANSMISSION, &[0.1, 0.8, 0.1]);
    tints.forget();
    for _ in 0..2 {
        step_tints(&mut world, &mut mock, &mut tints);
        assert_eq!(world.renderer.tiles().drawn(), MAX_REDRAWS);
    }
    assert_eq!(tints.full, [true; 27]);
}

/// A caster draws nothing while its pipeline builds. Once the tints' pipelines are built, every
/// cascade draws once more, not only those whose turn it is.
fn check_late_tint_pipelines<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    with_far_turns(&mut world, 8);
    world.add_sun(4);
    let (mut mock, mut tints) = (MockBackend::default(), TintMap::default());
    world.frame = 0;
    step(&mut world, &mut mock, true);
    for _ in 0..5 {
        step(&mut world, &mut mock, false);
    }
    set_caster(&mut world, param::SHADOW_TRANSMISSION, &[0.8, 0.1, 0.1]);
    world.pipelines_built = world.frame;
    for _ in 0..4 {
        step_tints(&mut world, &mut mock, &mut tints);
        assert!(tints.drawn.contains(&0), "{:?}", tints.drawn);
    }
    assert!(tints.drawn.len() < 4, "the far cascades take turns");
    // The next frame hears that the pipelines are built, and the one after it draws all.
    world.pipelines_built = world.frame;
    step_tints(&mut world, &mut mock, &mut tints);
    tints.forget();
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(tints.full, [true; 4]);
    step_tints(&mut world, &mut mock, &mut tints);
    assert!(tints.drawn.len() < 4, "once is enough");
}

/// A caster whose own pipeline comes later draws its color into every cascade once that pipeline is
/// built, not when the first one is.
fn check_later_tint_pipelines<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    with_far_turns(&mut world, 8);
    world.add_sun(4);
    let (mut mock, mut tints) = (MockBackend::default(), TintMap::default());
    world.frame = 0;
    step(&mut world, &mut mock, true);
    let color = &[0.8, 0.1, 0.1];
    set_caster(&mut world, param::SHADOW_TRANSMISSION, color);
    world.pipelines_built = world.frame;
    step_tints(&mut world, &mut mock, &mut tints);
    let first = world.frame;

    let materials = world.renderer.settings_mut().materials_mut();
    let sheet = materials
        .create(Shading::Lit, feature::DOUBLE_SIDED, [1.0; 4])
        .unwrap();
    materials
        .set(sheet, param::SHADOW_TRANSMISSION, color)
        .unwrap();
    let change = [Command::set_material(world.objects[0], sheet + 1)];
    world.scene.apply_commands(&change, world.frame).unwrap();
    let commands = step(&mut world, &mut mock, true);
    tints.follow(&commands);
    let creates = |(op, _): &(Op, Vec<u32>)| *op == Op::CreateRenderPipeline;
    assert!(commands.iter().any(creates), "the sheet's own pipeline");
    let last = world.frame;

    world.pipelines_built = first;
    for _ in 0..3 {
        step_tints(&mut world, &mut mock, &mut tints);
    }
    assert!(tints.drawn.len() < 4, "the far cascades take turns");
    world.pipelines_built = last;
    step_tints(&mut world, &mut mock, &mut tints);
    tints.forget();
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(tints.full, [true; 4]);
}

/// With more tiles than a frame draws again, the tint map has all of its layers in the first frame
/// after the tint went and came back with the same shape of the map, after it came back in a frame
/// that only loaded, and after the GPU was lost. A new color that such a frame took reaches the
/// tiles under the cap, as any new color does.
fn check_tints_after_a_break<B: Tiles>(renderer: B) {
    let mut world = with_many_tiles(renderer);
    let color = &[0.8, 0.1, 0.1];
    set_caster(&mut world, param::SHADOW_TRANSMISSION, color);
    let (mut mock, mut tints) = (MockBackend::default(), TintMap::default());
    let first = step(&mut world, &mut mock, true);
    tints.follow(&first);
    assert_eq!(tints.full, [true; 27]);

    set_caster(&mut world, param::SHADOW_TRANSMISSION, &[0.0; 3]);
    step(&mut world, &mut mock, false);
    step(&mut world, &mut mock, false);
    set_caster(&mut world, param::SHADOW_TRANSMISSION, color);
    tints.forget();
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(tints.full, [true; 27], "the tint came back");
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    set_caster(&mut world, param::SHADOW_TRANSMISSION, &[0.0; 3]);
    step(&mut world, &mut mock, false);
    step(&mut world, &mut mock, false);
    world.draws = false;
    set_caster(&mut world, param::SHADOW_TRANSMISSION, color);
    step(&mut world, &mut mock, false);
    world.draws = true;
    tints.forget();
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(tints.full, [true; 27], "the tint came back while loading");

    world.draws = false;
    set_caster(&mut world, param::SHADOW_TRANSMISSION, &[0.1, 0.8, 0.1]);
    step(&mut world, &mut mock, false);
    world.draws = true;
    tints.forget();
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(world.renderer.tiles().drawn(), MAX_REDRAWS);
    step_tints(&mut world, &mut mock, &mut tints);
    assert_eq!(
        tints.full, [true; 27],
        "a new color from a frame of loading"
    );

    world.renderer.reset_gpu();
    (mock, tints) = (MockBackend::default(), TintMap::default());
    let first = step(&mut world, &mut mock, true);
    tints.follow(&first);
    assert_eq!((tints.made, &tints.full[..]), (1, &[true; 27][..]));
}

/// How many scenes the random test of the tints draws, and the frames of each. They take a few
/// seconds. For a longer search, raise the scenes here. Every pipeline is built at once in these
/// scenes, so late pipelines have tests of their own.
const TINT_SCENES: u64 = 16;
const TINT_FRAMES: u32 = 120;

/// Random scenes, whose lights, tiles, hero, camera, canvas, tints and GPU come and go. In each
/// frame that shows a tint, every cascade holds the last color, and so does every tile that a light
/// reads, unless some tiles wait for their turn: then each holds a color at least. Without a tint no
/// pass draws one.
fn check_tints_of_random_scenes<B: Tiles>(renderer: impl Fn() -> B, name: &str) {
    for seed in 0..TINT_SCENES {
        let mut rng = Rng::new(seed * 7919 + 13);
        let mut world = world(
            renderer(),
            TileSettings {
                tiles: 24,
                size: 128,
                point_shadows: true,
            },
        );
        with_far_turns(&mut world, 1 + (seed % 5) as u32);
        let mut spots: Vec<Handle> = (0..4 + seed % 18)
            .map(|k| world.add_spot([(k % 7) as f32 - 3.0, 4.0 + (k / 7) as f32 * 0.1, 0.0], 6.0))
            .collect();
        let (sun, light) = world.add_sun(3);
        if seed % 3 == 0 {
            world.add_view([2.0, 1.0, 15.0]);
        }
        // The thickness colors the shadow only within an attenuation distance.
        set_caster(&mut world, param::ATTENUATION_DISTANCE, &[1.0]);
        let hero = world.objects[0];
        let (mut mock, mut tints) = (MockBackend::default(), TintMap::default());
        // Which color each layer of the map holds, if any.
        let mut held: Vec<Option<u32>> = Vec::new();
        let (mut color, mut tint, mut sun_on, mut camera_on) = (1u32, false, true, true);
        world.frame = 0;
        let mut log = Vec::new();
        for frame in 0..TINT_FRAMES {
            world.draws = !rng.chance(0.06);
            if frame > 0 && rng.chance(0.5) {
                let change = rng.range(0.0, 15.0) as u32;
                log.push((frame, change));
                let table = world.light_table.as_mut().unwrap();
                match change {
                    0 | 1 => {
                        let cascades = 1.0 + rng.range(0.0, 3.99).floor();
                        table
                            .set_value(light, value::SHADOW_CASCADES, cascades)
                            .unwrap();
                    }
                    2 => {
                        let size = if rng.chance(0.5) { 512.0 } else { 1024.0 };
                        table
                            .set_value(light, value::SHADOW_MAP_SIZE, size)
                            .unwrap();
                    }
                    3 => {
                        let settings = TileSettings {
                            tiles: if rng.chance(0.5) { 24 } else { 8 },
                            size: if rng.chance(0.5) { 128 } else { 256 },
                            point_shadows: true,
                        };
                        world.renderer.settings_mut().set_tile_settings(settings);
                    }
                    4 if spots.len() < 22 => {
                        let x = rng.range(-3.0, 3.0);
                        spots.push(world.add_spot([x, 4.0, 0.0], 6.0));
                    }
                    4 => {}
                    5 => {
                        let spot = spots[rng.range(0.0, spots.len() as f32 - 0.01) as usize];
                        casts(&mut world, spot, rng.chance(0.5));
                    }
                    6 => {
                        let who = if rng.chance(0.5) { hero } else { Handle::NONE };
                        table.set_hero(light, who).unwrap();
                        table.set_value(light, value::HERO_SIZE, 256.0).unwrap();
                    }
                    7 | 8 => {
                        tint = !tint;
                        color += 1;
                        let through = if tint {
                            [0.8, 0.1, rng.next()]
                        } else {
                            [0.0; 3]
                        };
                        set_caster(&mut world, param::SHADOW_TRANSMISSION, &through);
                    }
                    9 | 10 => {
                        color += 1;
                        set_caster(&mut world, param::THICKNESS, &[0.1 + rng.next()]);
                    }
                    11 => {
                        camera_on = !camera_on;
                        let camera = if camera_on {
                            world.camera
                        } else {
                            Handle::NONE
                        };
                        world.renderer.settings_mut().set_camera(camera, LENS);
                    }
                    12 => {
                        sun_on = !sun_on;
                        casts(&mut world, sun, sun_on);
                    }
                    13 => {
                        let wide = world.canvas.0 == 640;
                        world.canvas = if wide { (320, 200) } else { (640, 360) };
                    }
                    _ => {
                        world.renderer.reset_gpu();
                        (mock, tints) = (MockBackend::default(), TintMap::default());
                    }
                }
            }
            let structure = world.scene.take_structure_changed() || world.frame == 0;
            let made = tints.made;
            let commands = step(&mut world, &mut mock, structure);
            tints.follow(&commands);
            if tints.made != made {
                held = vec![None; tints.full.len()];
            }
            // The passes of a frame that only loads do not run.
            for &layer in tints.drawn.iter().filter(|_| world.draws) {
                held[layer] = Some(color);
            }
            let at = || {
                let last = &log[log.len().saturating_sub(6)..];
                format!("{name}, scene {seed}, frame {frame}, changes {last:?}")
            };
            if !tint {
                assert!(tints.drawn.is_empty(), "{}: a pass without a tint", at());
                continue;
            }
            let atlas = world.renderer.tiles();
            let Some(shape) = atlas.shape() else { continue };
            if !world.draws || !camera_on || tints.made == 0 {
                continue;
            }
            let layers = shape.layers as usize;
            assert!(held.len() >= layers, "{}: too few layers", at());
            let (cascades, lamps) = held.split_at(held.len() - layers);
            assert!(
                cascades.iter().all(|&held| held == Some(color)),
                "{}: cascades {cascades:?}",
                at()
            );
            let lights = &world.shadow_lights;
            let mut read: Vec<usize> = (lights.iter())
                .map(|l| atlas.tile_of(l.light, lights) as usize)
                .filter(|&tile| tile > 0)
                .map(|tile| tile - 1)
                .collect();
            if atlas.hero_uniform().params[3] > 0.0 {
                read.push(layers - 1);
            }
            for tile in read {
                let fits = match atlas.waiting() {
                    0 => lamps[tile] == Some(color),
                    _ => lamps[tile].is_some(),
                };
                assert!(fits, "{}: tile {tile} of {lamps:?}, not {color}", at());
            }
        }
    }
}

/// Makes the light object `light` cast shadows, or not.
fn casts<B: Tiles>(world: &mut World<B>, light: Handle, on: bool) {
    let on = if on { flags::CAST_SHADOWS } else { 0 };
    let change = [Command::set_flags(light, flags::CAST_SHADOWS, on)];
    world.scene.apply_commands(&change, world.frame).unwrap();
}

#[test]
fn tints_of_random_scenes_are_whole_on_webgpu() {
    for direct_draws in [false, true] {
        let config = RendererConfig {
            direct_draws,
            ..RendererConfig::default()
        };
        let name = if direct_draws {
            "direct draws"
        } else {
            "webgpu"
        };
        check_tints_of_random_scenes(|| GpuDrivenRenderer::new(config), name);
    }
}

#[test]
fn tints_of_random_scenes_are_whole_on_webgl2() {
    check_tints_of_random_scenes(|| CpuCulledRenderer::new(Default::default()), "webgl2");
}

#[test]
fn webgpu_tiles_draw_only_when_their_casters_or_lights_move() {
    tiles_draw_only_when_their_casters_or_lights_move(GpuDrivenRenderer::new(Default::default()));
}

/// The sun's hero keeps the atlas's last tile to itself. With more spot lights than the other tiles
/// hold, the lights that win a tile rest in it, instead of losing every tile in each frame.
fn check_a_hero_beside_too_many_lights<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    let hero = world.objects[0];
    let (_, sun) = world.add_sun(1);
    let table = world.light_table.as_mut().unwrap();
    table.set_hero(sun, hero).unwrap();
    table.set_value(sun, value::HERO_SIZE, 256.0).unwrap();
    for x in [-3.0, 0.0, 3.0] {
        world.add_spot([x, 4.0, 0.0], 6.0);
    }
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    assert_eq!(world.renderer.tiles().shape().unwrap().layers, 3);
    assert_eq!(world.renderer.tiles().drawn(), 3, "two lights and the hero");
    for _ in 0..3 {
        step(&mut world, &mut mock, false);
        assert_eq!(world.renderer.tiles().drawn(), 0);
    }
}

#[test]
fn a_hero_beside_too_many_lights_leaves_their_tiles_at_rest() {
    check_a_hero_beside_too_many_lights(GpuDrivenRenderer::new(Default::default()));
    check_a_hero_beside_too_many_lights(CpuCulledRenderer::new(Default::default()));
}

#[test]
fn webgl2_tiles_draw_only_when_their_casters_or_lights_move() {
    for multi_draw in [true, false] {
        let config = CpuCulledConfig {
            multi_draw,
            ..CpuCulledConfig::default()
        };
        tiles_draw_only_when_their_casters_or_lights_move(CpuCulledRenderer::new(config));
    }
}

/// Checks that the sun's hero object draws into the atlas's last tile, that the tile rests while
/// nothing moves, and that it draws again when the hero or a caster near it moves, on either
/// builder.
fn the_hero_draws_its_own_tile<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    let [hero, _, ball, far] = world.objects[..] else {
        panic!("four objects")
    };
    let (_, sun) = world.add_sun(2);
    let table = world.light_table.as_mut().unwrap();
    table.set_hero(sun, hero).unwrap();
    // The hero's tile takes its own size, which the preset sets in a page and the atlas holds.
    table.set_value(sun, value::HERO_SIZE, 256.0).unwrap();
    let mut mock = MockBackend::default();
    world.frame = 0;
    let first = step(&mut world, &mut mock, true);

    // The hero alone fills the atlas: one layer of 256 texels, which the frame draws, while the
    // sun's cascades keep their own map.
    assert_eq!(
        world.renderer.tiles().shape(),
        Some(AtlasShape {
            layers: 1,
            size: 256
        })
    );
    assert_eq!(world.renderer.tiles().drawn(), 1);
    assert!(world.renderer.tiles().frame(0).is_some());
    assert_eq!(
        depth_passes(&first),
        1 + 2,
        "the hero's tile and two cascades"
    );
    // Receivers read the tile's layer plus one, and the object's own texel size.
    let kernel = world.renderer.tiles().uniform().kernel;
    assert_eq!(kernel, [256.0, 1.0 / 256.0, 3.0, 0.0]);
    let read = world.renderer.tiles().hero_uniform().params;
    assert_eq!(read[3], 1.0);
    assert!(read[0] > 0.0 && read[0] < 0.02, "{read:?}");

    // A still frame keeps the tile, as a still frame keeps a light's.
    let still = step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
    assert_eq!(depth_passes(&still), 2);

    // A caster far from the hero moves: still no tile.
    world.scene.set_position(far, [3.0, 0.5, 0.0]).unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // A caster inside the hero's box moves: its shadow can change the tile, which draws again.
    world.scene.set_position(ball, [-2.3, 0.5, 0.0]).unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    world.scene.set_position(ball, [-2.1, 0.5, 0.0]).unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // The hero moves: its tile draws once, then rests.
    world.scene.set_position(hero, [-2.5, 0.5, 0.0]).unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // The light stops drawing a hero: the atlas goes, as no light draws into it.
    world
        .light_table
        .as_mut()
        .unwrap()
        .set_hero(sun, Handle::NONE)
        .unwrap();
    let off = step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().shape(), None);
    assert_eq!(world.renderer.tiles().drawn(), 0);
    assert_eq!(depth_passes(&off), 2);
    assert_eq!(world.renderer.tiles().hero_uniform().params[3], 0.0);
}

/// A hero tile finer than the preset's spot and point tiles sets the size of every atlas layer, on
/// either builder, and a light keeps its layer while the hero changes the size.
fn a_hero_tile_sizes_every_layer<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    let hero = world.objects[0];
    let (_, sun) = world.add_sun(2);
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    world
        .light_table
        .as_mut()
        .unwrap()
        .set_hero(sun, hero)
        .unwrap();
    world
        .light_table
        .as_mut()
        .unwrap()
        .set_value(sun, value::HERO_SIZE, 512.0)
        .unwrap();
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    // One spot tile and the hero's, both as large as the hero's tile asks: an array texture has
    // one size for every layer.
    assert_eq!(
        world.renderer.tiles().shape(),
        Some(AtlasShape {
            layers: 2,
            size: 512
        })
    );
    assert_eq!(world.renderer.tiles().drawn(), 2);

    // The hero's size falls back below the preset's tile size: the preset's size holds.
    world
        .light_table
        .as_mut()
        .unwrap()
        .set_value(sun, value::HERO_SIZE, 256.0)
        .unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(
        world.renderer.tiles().shape(),
        Some(AtlasShape {
            layers: 2,
            size: 256
        })
    );
}

/// The shadow memory limit halves the side of the maps that take the most until the sun's cascades
/// and the atlas fit, on either builder, and every light keeps its tile. Room gives the sides back.
fn the_shadow_limit_halves_the_largest_maps<B: Tiles>(renderer: B) {
    const MIB: u64 = 1 << 20;
    let settings = TileSettings {
        tiles: 4,
        size: 512,
        point_shadows: false,
    };
    let mut world = world(renderer, settings);
    let hero = world.objects[0];
    let (_, sun) = world.add_sun(2);
    let table = world.light_table.as_mut().unwrap();
    table
        .set_value(sun, value::SHADOW_MAP_SIZE, 2048.0)
        .unwrap();
    table.set_hero(sun, hero).unwrap();
    table.set_value(sun, value::HERO_SIZE, 2048.0).unwrap();
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    // Without a limit: two cascades of 8 MiB and two layers of 16 MiB.
    step(&mut world, &mut mock, true);
    let fit = world.renderer.settings_mut().shadow_fit();
    assert_eq!((fit.sun, fit.atlas), (2048, 2048));
    assert_eq!((fit.bytes, fit.wanted), (48 * MIB, 48 * MIB));
    // The atlas halves to 8 MiB, then the cascades to 4 MiB.
    world.renderer.settings_mut().set_shadow_limit(20 * MIB);
    step(&mut world, &mut mock, false);
    let fit = world.renderer.settings_mut().shadow_fit();
    assert_eq!((fit.sun, fit.atlas), (1024, 1024));
    assert_eq!((fit.bytes, fit.wanted), (12 * MIB, 48 * MIB));
    assert_eq!(
        world.renderer.tiles().shape(),
        Some(AtlasShape {
            layers: 2,
            size: 1024
        })
    );
    assert_eq!(world.renderer.settings_mut().sun_shadow_cascades(), 2);
    // The new maps draw every light's tile again.
    assert_eq!(world.renderer.tiles().drawn(), 2);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
    // The limit's end gives the sides back.
    world.renderer.settings_mut().set_shadow_limit(0);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.settings_mut().shadow_fit().bytes, 48 * MIB);
    assert_eq!(world.renderer.tiles().shape().unwrap().size, 2048);
}

#[test]
fn webgpu_the_shadow_limit_halves_the_largest_maps() {
    the_shadow_limit_halves_the_largest_maps(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_the_shadow_limit_halves_the_largest_maps() {
    the_shadow_limit_halves_the_largest_maps(CpuCulledRenderer::new(CpuCulledConfig::default()));
}

/// A hero tile that makes the atlas larger than the engine allows fails the frame, on either
/// builder, with the atlas's bytes, rather than asking a device for a texture it cannot hold.
fn too_large_an_atlas_fails_the_frame<B: Tiles>(renderer: B) {
    let settings = TileSettings {
        tiles: 24,
        size: 512,
        point_shadows: false,
    };
    let mut world = world(renderer, settings);
    let hero = world.objects[0];
    let (_, sun) = world.add_sun(2);
    let table = world.light_table.as_mut().unwrap();
    table.set_hero(sun, hero).unwrap();
    table.set_value(sun, value::HERO_SIZE, 4096.0).unwrap();
    for k in 0..24 {
        world.add_spot([k as f32 - 12.0, 4.0, 0.0], 6.0);
    }
    world.frame = 1;
    // The atlas keeps one of its layers for the hero, so 23 light tiles and the hero's tile take
    // 24 layers of 64 MiB: 1,536 MiB, past the 1 GiB ceiling.
    match world.try_record(true) {
        Err(RecordError::ShadowAtlasTooLarge { megabytes }) => assert_eq!(megabytes, 1536),
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn webgpu_too_large_an_atlas_fails_the_frame() {
    too_large_an_atlas_fails_the_frame(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_too_large_an_atlas_fails_the_frame() {
    for multi_draw in [true, false] {
        let config = CpuCulledConfig {
            multi_draw,
            ..CpuCulledConfig::default()
        };
        too_large_an_atlas_fails_the_frame(CpuCulledRenderer::new(config));
    }
}

#[test]
fn webgpu_a_hero_tile_sizes_every_layer() {
    a_hero_tile_sizes_every_layer(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_a_hero_tile_sizes_every_layer() {
    for multi_draw in [true, false] {
        let config = CpuCulledConfig {
            multi_draw,
            ..CpuCulledConfig::default()
        };
        a_hero_tile_sizes_every_layer(CpuCulledRenderer::new(config));
    }
}

#[test]
fn webgpu_the_hero_draws_its_own_tile() {
    the_hero_draws_its_own_tile(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_the_hero_draws_its_own_tile() {
    for multi_draw in [true, false] {
        let config = CpuCulledConfig {
            multi_draw,
            ..CpuCulledConfig::default()
        };
        the_hero_draws_its_own_tile(CpuCulledRenderer::new(config));
    }
}

/// Checks that a caster which moves while every tile must draw already is still remembered where
/// it went: its next move, far from every light, draws no tile, on either builder.
fn casters_that_move_while_every_tile_must_draw_are_remembered<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    let lit_box = world.objects[0];
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // Larger tiles leave every tile to draw, and the box leaves the light's reach meanwhile.
    let larger = TileSettings {
        size: 512,
        ..TWO_TILES
    };
    world.renderer.settings_mut().set_tile_settings(larger);
    world.scene.set_position(lit_box, [30.0, 0.0, 0.0]).unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // It moves on, out of reach before and after: no tile draws.
    world.scene.set_position(lit_box, [40.0, 0.0, 0.0]).unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
}

#[test]
fn webgpu_casters_that_move_while_every_tile_must_draw_are_remembered() {
    casters_that_move_while_every_tile_must_draw_are_remembered(GpuDrivenRenderer::new(
        Default::default(),
    ));
}

#[test]
fn webgl2_casters_that_move_while_every_tile_must_draw_are_remembered() {
    casters_that_move_while_every_tile_must_draw_are_remembered(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    ));
}

#[test]
fn a_tile_cull_and_draw_on_webgpu_reads_the_casters_alone() {
    let mut world = world(GpuDrivenRenderer::new(Default::default()), TWO_TILES);
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    // Each frame with lights fits the slices, lists the lights of the camera's clusters in three
    // dispatches, and reduces the depth in a clear and a dispatch.
    let clustering = 4;
    let depth = 2;
    let commands = step(&mut world, &mut mock, true);
    // The camera's culling dispatch, its order pass and the two passes that place its large
    // bucket's copies through its table, the tile's culling dispatch, and two bundles run: the
    // camera's and the tile's.
    let camera = 4;
    assert_eq!(
        count(&commands, Op::Dispatch),
        clustering + depth + camera + 1
    );
    assert_eq!(count(&commands, Op::ExecuteBundles), 2);
    let still = step(&mut world, &mut mock, false);
    assert_eq!(count(&still, Op::Dispatch), clustering + depth + camera);
    assert_eq!(count(&still, Op::ExecuteBundles), 1);
}

/// Checks that a spot light's tile, which keeps its depth while the camera moves, thins its leaf
/// cards by the tile's own texels rather than the camera's pixels, whatever the screen's density,
/// while its casters pick their levels in its texels, on either builder.
fn a_tile_thins_leaf_cards_by_its_own_texels<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    world
        .renderer
        .settings_mut()
        .set_level_quality(null3d_render::frame::LevelQuality {
            card_pixels: 12.0,
            card_ratio: 2.0,
            ..Default::default()
        });
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    let rule = |world: &World<B>| {
        world
            .renderer
            .settings()
            .shadow_rule(ViewId::tile(0), None, world.renderer.tiles(), world.canvas)
            .expect("the tile draws")
    };
    let plain = rule(&world);
    assert!(plain.on());
    assert!(plain.cards > 0.0, "{}", plain.cards);
    world.renderer.settings_mut().set_pixel_ratio(2.0);
    assert_eq!(rule(&world).cards, plain.cards);
}

#[test]
fn webgpu_a_tile_thins_leaf_cards_by_its_own_texels() {
    a_tile_thins_leaf_cards_by_its_own_texels(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_a_tile_thins_leaf_cards_by_its_own_texels() {
    a_tile_thins_leaf_cards_by_its_own_texels(CpuCulledRenderer::new(CpuCulledConfig::default()));
}

#[test]
fn the_lights_that_look_largest_take_the_tiles_and_their_records_name_them() {
    let mut world = world(GpuDrivenRenderer::new(Default::default()), TWO_TILES);
    // From the camera at z = 20: the near light looks largest, the far one smallest.
    world.add_spot([-3.0, 4.0, -40.0], 6.0);
    world.add_spot([1.0, 4.0, 10.0], 6.0);
    world.add_spot([3.0, 4.0, -10.0], 6.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    // The budget of two tiles holds two of the three lights, so the atlas has two layers.
    assert_eq!(world.renderer.tiles().shape().unwrap().layers, 2);
    assert_eq!(world.renderer.tiles().drawn(), 2);
    let grid = &world.lights;
    let [a, b, c] = grid[..] else {
        panic!("three lights are visible")
    };
    let rows = [a.light, b.light, c.light];
    let tile = |world: &World, row: u32| world.renderer.tiles().tile_of(row, &world.shadow_lights);
    // Spot lights take tiles from the last one down: the largest takes tile 1, the next tile 0.
    let tiles = |world: &World| rows.map(|row| tile(world, row));
    assert_eq!(tiles(&world), [0.0, 2.0, 1.0]);
    // The records that the shaders read hold the same tiles.
    let records = |world: &World| {
        let grid = world.renderer.light_grid().lights();
        rows.map(|row| grid.iter().find(|l| l.light == row).unwrap().shadow)
    };
    assert_eq!(records(&world), [0.0, 2.0, 1.0]);

    // The far light comes near: it looks largest now and takes the tile of the light that looks
    // smallest, which draws for it. The other light keeps its tile, which does not draw.
    let table = world.light_table.as_ref().unwrap();
    let far_object = table.object(rows[0]).unwrap();
    world
        .scene
        .set_position(far_object, [-3.0, 4.0, 15.0])
        .unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(tiles(&world), [1.0, 2.0, 0.0]);
    assert_eq!(records(&world), [1.0, 2.0, 0.0]);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    assert!(world.renderer.tiles().frame(0).is_some());
}

#[test]
fn tiles_draw_again_while_a_pipeline_may_still_build() {
    let mut world = world(GpuDrivenRenderer::new(Default::default()), TWO_TILES);
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let mut mock = MockBackend::default();
    world.pipelines_built = 0;
    world.frame = 0;
    step(&mut world, &mut mock, true);
    // Frame 1 created pipelines, and the thread that draws has not drawn a frame with every
    // pipeline built yet, so the tile draws in the next frames too.
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    world.pipelines_built = 2;
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
}

/// Checks that a spot light's tile and the sun's hero tile stay waiting through frames that load
/// only, whose draws the thread that draws drops, and draw in the first frame that draws, on either
/// builder.
fn tiles_wait_for_a_frame_that_draws<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    let hero = world.objects[0];
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let (_, sun) = world.add_sun(2);
    world
        .light_table
        .as_mut()
        .unwrap()
        .set_hero(sun, hero)
        .unwrap();
    let mut mock = MockBackend::default();
    world.frame = 0;
    world.draws = false;
    step(&mut world, &mut mock, true);
    let planned = world.renderer.tiles().drawn();
    assert_eq!(planned, 2, "the spot light's tile and the hero's");
    for _ in 0..3 {
        step(&mut world, &mut mock, false);
        assert_eq!(
            world.renderer.tiles().drawn(),
            planned,
            "a frame that loads only leaves every tile waiting"
        );
    }
    world.draws = true;
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), planned);
    step(&mut world, &mut mock, false);
    assert_eq!(
        world.renderer.tiles().drawn(),
        0,
        "a frame that drew them leaves them drawn"
    );
}

#[test]
fn webgpu_tiles_wait_for_a_frame_that_draws() {
    tiles_wait_for_a_frame_that_draws(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_tiles_wait_for_a_frame_that_draws() {
    tiles_wait_for_a_frame_that_draws(CpuCulledRenderer::new(CpuCulledConfig::default()));
}

#[test]
fn without_tiles_in_the_budget_spot_lights_cast_no_shadows() {
    let none = TileSettings {
        tiles: 0,
        ..TWO_TILES
    };
    let mut world = world(GpuDrivenRenderer::new(Default::default()), none);
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    let commands = step(&mut world, &mut mock, true);
    assert!(world.renderer.tiles().shape().is_none());
    assert!(!world.renderer.casts_tile_shadows());
    assert_eq!(depth_passes(&commands), 0);
    let tiles = world.renderer.tiles();
    assert!(
        world
            .lights
            .iter()
            .all(|l| tiles.tile_of(l.light, &world.shadow_lights) == 0.0)
    );
    assert!(world.renderer.view_frame(ViewId::tile(0)).is_none());
}

/// Eight tiles of 128 texels, with point light shadows.
const POINT_TILES: TileSettings = TileSettings {
    tiles: 8,
    size: 128,
    point_shadows: true,
};

/// Checks that a point light draws six tiles, then none while the scene stands still, and the tile of
/// the one face that a caster below it touches when the caster moves, on either builder.
fn a_point_light_draws_six_tiles_when_its_casters_move<B: Tiles>(renderer: B) {
    let mut world = world(renderer, POINT_TILES);
    let lit_box = world.objects[0];
    world.add_point([-3.0, 3.0, 0.0], 5.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    let first = step(&mut world, &mut mock, true);
    assert_eq!(world.renderer.tiles().shape().unwrap().layers, 6);
    assert_eq!(world.renderer.tiles().drawn(), 6);
    assert_eq!(depth_passes(&first), 6);
    let still = step(&mut world, &mut mock, false);
    assert_eq!(depth_passes(&still), 0);
    world.scene.set_position(lit_box, [-3.0, 0.2, 0.0]).unwrap();
    let moved = step(&mut world, &mut mock, false);
    assert_eq!(depth_passes(&moved), 1);
    // Its record names its first tile, and the tiles' block says that it has six, with the
    // light's shadow strength in the half step past the count.
    let row = world.lights[0].light;
    assert_eq!(world.renderer.grid().lights()[0].shadow, 1.0);
    assert_eq!(
        world.renderer.tiles().tile_of(row, &world.shadow_lights),
        1.0
    );
    let params = world.renderer.tiles().uniform().params;
    assert!(params[..6].iter().all(|p| p[3] == 6.5));
}

#[test]
fn webgpu_point_lights_draw_six_tiles_when_their_casters_move() {
    a_point_light_draws_six_tiles_when_its_casters_move(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_point_lights_draw_six_tiles_when_their_casters_move() {
    for multi_draw in [true, false] {
        let config = CpuCulledConfig {
            multi_draw,
            ..CpuCulledConfig::default()
        };
        a_point_light_draws_six_tiles_when_its_casters_move(CpuCulledRenderer::new(config));
    }
}

#[test]
fn point_lights_take_blocks_from_the_first_tile_and_spot_lights_from_the_last() {
    let mut world = world(GpuDrivenRenderer::new(Default::default()), POINT_TILES);
    world.add_spot([3.0, 4.0, 0.0], 6.0);
    world.add_point([-3.0, 3.0, 0.0], 5.0);
    world.add_spot([0.0, 4.0, -5.0], 6.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    // One point light and two spot lights fill the eight tiles.
    assert_eq!(world.renderer.tiles().shape().unwrap().layers, 8);
    assert_eq!(world.renderer.tiles().drawn(), 8);
    let tiles = world.renderer.tiles();
    let mut firsts: Vec<(u32, f32)> = world
        .shadow_lights
        .iter()
        .map(|l| (l.kind, tiles.tile_of(l.light, &world.shadow_lights)))
        .collect();
    firsts.sort_by(|a, b| a.1.total_cmp(&b.1));
    assert_eq!(firsts[0], (kind::POINT, 1.0));
    assert_eq!([firsts[1].1, firsts[2].1], [7.0, 8.0]);
}

#[test]
fn point_lights_cast_no_shadows_where_the_preset_turns_them_off() {
    let off = TileSettings {
        point_shadows: false,
        ..POINT_TILES
    };
    let mut world = world(GpuDrivenRenderer::new(Default::default()), off);
    world.add_point([-3.0, 3.0, 0.0], 5.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    let commands = step(&mut world, &mut mock, true);
    assert!(world.renderer.tiles().shape().is_none());
    assert_eq!(depth_passes(&commands), 0);
}

#[test]
fn a_point_light_beyond_the_budget_casts_none_and_a_spot_light_takes_a_tile() {
    let five = TileSettings {
        tiles: 5,
        ..POINT_TILES
    };
    let mut world = world(GpuDrivenRenderer::new(Default::default()), five);
    world.add_point([-3.0, 3.0, 0.0], 5.0);
    world.add_spot([3.0, 4.0, 0.0], 6.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    // Six tiles do not fit five, so only the spot light casts.
    assert_eq!(world.renderer.tiles().shape().unwrap().layers, 5);
    assert_eq!(world.renderer.tiles().drawn(), 1);
}

/// The tiles among the first `count` that the frame planned last draws.
fn drawn_tiles<B: Tiles>(world: &World<B>, count: usize) -> Vec<usize> {
    let tiles = world.renderer.tiles();
    (0..count).filter(|&t| tiles.frame(t).is_some()).collect()
}

/// Checks that a caster that moves near a point light redraws only the faces of the cube that it
/// touches, before or after its move, on either builder.
fn a_moved_caster_redraws_only_the_faces_it_touches<B: Tiles>(renderer: B) {
    let mut world = world(renderer, POINT_TILES);
    let [lit_box, _, ball, _] = world.objects[..] else {
        panic!("four objects")
    };
    world.add_point([-3.0, 3.0, 0.0], 5.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    assert_eq!(world.renderer.tiles().drawn(), 6);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // The box stands straight below the light, inside the -y face alone.
    world.scene.set_position(lit_box, [-3.0, 0.2, 0.0]).unwrap();
    let moved = step(&mut world, &mut mock, false);
    assert_eq!(drawn_tiles(&world, 6), [3], "the -y face");
    assert_eq!(depth_passes(&moved), 1);

    // The ball moves from +x and below the light to straight beside it: the +x and -y faces.
    world.scene.set_position(ball, [1.0, 2.5, 0.0]).unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(drawn_tiles(&world, 6), [0, 3]);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
}

#[test]
fn webgpu_a_moved_caster_redraws_only_the_faces_it_touches() {
    a_moved_caster_redraws_only_the_faces_it_touches(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_a_moved_caster_redraws_only_the_faces_it_touches() {
    for multi_draw in [true, false] {
        let config = CpuCulledConfig {
            multi_draw,
            ..CpuCulledConfig::default()
        };
        a_moved_caster_redraws_only_the_faces_it_touches(CpuCulledRenderer::new(config));
    }
}

#[test]
fn faces_outside_the_camera_s_view_wait_until_they_come_into_it() {
    let mut world = world(GpuDrivenRenderer::new(Default::default()), POINT_TILES);
    // The camera at z = 20 looks down -z. The light stands 5 m behind it, and its range reaches
    // 5 m into the view, through its -z face alone.
    world.add_point([0.0, 0.0, 25.0], 10.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    assert_eq!(drawn_tiles(&world, 6), [5], "the -z face");
    assert_eq!(world.lights.len(), 1);
    assert_eq!(world.renderer.grid().lights()[0].shadow, 1.0);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // The camera turns to face the light: the five faces that waited draw now, and the one that
    // drew does not draw again.
    world.aim([0.0, 0.0, 20.0], std::f32::consts::PI, 0.0);
    step(&mut world, &mut mock, false);
    assert_eq!(drawn_tiles(&world, 6), [0, 1, 2, 3, 4]);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
}

/// Checks that a caster whose layers stop sharing a bit with its light's draws the light's tile
/// again, as its shadow goes, and again when they share one once more, on either builder.
fn a_caster_s_layer_change_draws_its_light_s_tile<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    let lit_box = world.objects[0];
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
    for layers in [0b10, 0b11] {
        world
            .scene
            .apply_commands(&[Command::set_layers(lit_box, layers)], world.frame + 1)
            .unwrap();
        let structure = world.scene.take_structure_changed();
        step(&mut world, &mut mock, structure);
        assert_eq!(world.renderer.tiles().drawn(), 1, "layers {layers:#b}");
        step(&mut world, &mut mock, false);
        assert_eq!(world.renderer.tiles().drawn(), 0);
    }
}

#[test]
fn webgpu_a_caster_s_layer_change_draws_its_light_s_tile() {
    a_caster_s_layer_change_draws_its_light_s_tile(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_a_caster_s_layer_change_draws_its_light_s_tile() {
    a_caster_s_layer_change_draws_its_light_s_tile(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    ));
}

/// Places every row of the world's batch at `x` on the ground line, and the first row at `first`,
/// and marks the rows for the next update.
fn place_rows<B: Tiles>(world: &mut World<B>, x: f32, first: [f32; 3]) {
    let batch = world.batches.get_mut(world.batch).unwrap();
    for position in batch.positions_mut().as_chunks_mut::<3>().0 {
        position.copy_from_slice(&[x, 0.5, 0.0]);
    }
    batch.positions_mut()[..3].copy_from_slice(&first);
    batch.mark_dirty(0, BATCH_ROWS).unwrap();
}

/// Checks that a row of a batch that casts draws its light's tile when it moves within the light's
/// reach, and no tile when it moves beyond it, and that a batch that does not cast draws none, on
/// either builder.
fn a_casting_batch_s_moved_row_draws_its_light_s_tile<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let far = [30.0, 0.5, 0.0];
    place_rows(&mut world, far[0], far);
    let mut mock = MockBackend::default();
    let casts = |world: &mut World<B>, bits: u32| {
        world
            .batches
            .get_mut(world.batch)
            .unwrap()
            .set_shadows(bits);
    };
    casts(&mut world, flags::CAST_SHADOWS);
    world.frame = 0;
    step(&mut world, &mut mock, true);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // A row beyond the light's reach moves: no tile.
    place_rows(&mut world, far[0], [31.0, 0.5, 0.0]);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // A row moves into its reach: the tile draws once, then rests.
    place_rows(&mut world, far[0], [-3.0, 0.5, 0.0]);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // The batch stops casting: the tile draws once more, as its shadow goes. A row that then
    // moves within the light's reach draws no tile.
    casts(&mut world, flags::RECEIVE_SHADOWS);
    step(&mut world, &mut mock, true);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    place_rows(&mut world, far[0], [-2.5, 0.5, 0.0]);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
}

#[test]
fn webgpu_a_casting_batch_s_moved_row_draws_its_light_s_tile() {
    a_casting_batch_s_moved_row_draws_its_light_s_tile(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_a_casting_batch_s_moved_row_draws_its_light_s_tile() {
    for multi_draw in [true, false] {
        let config = CpuCulledConfig {
            multi_draw,
            ..CpuCulledConfig::default()
        };
        a_casting_batch_s_moved_row_draws_its_light_s_tile(CpuCulledRenderer::new(config));
    }
}

/// Checks that a skinned caster that stands still while its clip moves an inner joint draws its
/// light's tile in each frame whose pose changed, though its bounding sphere stays the same, and
/// in no other, on either builder.
fn a_still_animated_caster_draws_its_light_s_tile_as_its_pose_changes<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    let column = world.add_skinned([-3.0, -1.0, 0.0]);
    // The middle joint steps up a quarter of a meter for half a second, and its child steps down
    // as far, so the top ring stays where it is and the column's sphere does not change.
    let animations = world.animations.as_mut().unwrap();
    let up = [0.0, 1.0, 0.0, 0.0, 1.25, 0.0, 0.0, 1.0, 0.0];
    let down = [0.0, 1.0, 0.0, 0.0, 0.75, 0.0, 0.0, 1.0, 0.0];
    let tracks = [(1, &up), (2, &down)].map(|(joint, values)| SourceTrack {
        joint,
        channel: Channel::Translation,
        interpolation: Interpolation::Step,
        times: &[0.0, 0.5, 1.0],
        values,
    });
    let clip = resample(animations.skeleton(0).unwrap(), &tracks, 30.0).unwrap();
    let clip = animations.add_clip(0, clip).unwrap();
    animations.play(0, clip, Play::default()).unwrap();
    world.add_spot([-3.0, 4.0, 0.0], 8.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    let sphere = |world: &World<B>| {
        let slot = world.scene.resolve(column).unwrap() as usize;
        world.scene.world(world.scene.parity()).sphere(slot)
    };
    step(&mut world, &mut mock, false);
    let first = sphere(&world);
    // Two loops of the clip at 60 frames per second: the pose changes four times.
    let mut changes = Vec::new();
    for frame in 3..=122 {
        step(&mut world, &mut mock, false);
        assert_eq!(sphere(&world), first, "frame {frame}");
        if world.renderer.tiles().drawn() > 0 {
            changes.push(frame);
        }
    }
    assert_eq!(changes.len(), 4, "{changes:?}");
}

#[test]
fn webgpu_a_still_animated_caster_draws_its_light_s_tile_as_its_pose_changes() {
    a_still_animated_caster_draws_its_light_s_tile_as_its_pose_changes(GpuDrivenRenderer::new(
        Default::default(),
    ));
}

#[test]
fn webgl2_a_still_animated_caster_draws_its_light_s_tile_as_its_pose_changes() {
    a_still_animated_caster_draws_its_light_s_tile_as_its_pose_changes(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    ));
}

/// Checks that a still caster draws its light's tile again when its mesh's vertices change, and
/// that the frame uploads only the vertex that changed.
fn a_caster_whose_vertices_change_draws_its_light_s_tile<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    let lit_box = world.objects[0];
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
    let slot = world.scene.resolve(lit_box).unwrap() as usize;
    let mesh = world.scene.meshes()[slot] - 1;
    let corner = |at: f32| {
        [at; 3]
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .collect::<Vec<u8>>()
    };
    // The mesh's first update changes the structure once, as the engine's call does.
    let first = world
        .renderer
        .update_mesh_vertices(mesh, 0, 3, 0, 1, &corner(0.25));
    assert_eq!(first, Ok(true));
    step(&mut world, &mut mock, true);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
    // A later update draws the tile again with no structure change, and uploads one vertex.
    let later = world
        .renderer
        .update_mesh_vertices(mesh, 0, 3, 0, 1, &corner(0.3));
    assert_eq!(later, Ok(false));
    let [(_, first_byte, end_byte)] = world.renderer.settings().meshes().updated()[..] else {
        panic!("one changed range")
    };
    let changed = step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    let writes = changed
        .iter()
        .filter(|(op, o)| *op == Op::WriteBuffer && o[1] == first_byte as u32)
        .filter(|(_, o)| o[3] == (end_byte - first_byte) as u32)
        .count();
    assert_eq!(writes, 1);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
}

#[test]
fn webgpu_a_caster_whose_vertices_change_draws_its_light_s_tile() {
    a_caster_whose_vertices_change_draws_its_light_s_tile(GpuDrivenRenderer::new(
        Default::default(),
    ));
}

#[test]
fn webgl2_a_caster_whose_vertices_change_draws_its_light_s_tile() {
    a_caster_whose_vertices_change_draws_its_light_s_tile(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    ));
}

#[test]
fn turning_one_light_s_shadows_off_and_on_keeps_the_atlas_and_the_graph() {
    let three = TileSettings {
        tiles: 3,
        ..TWO_TILES
    };
    let mut world = world(GpuDrivenRenderer::new(Default::default()), three);
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let toggled = world.add_spot([1.0, 4.0, 0.0], 6.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().shape().unwrap().layers, 2);
    let compiles = world.renderer.render_graph().compiles();
    let atlas_made = |commands: &[(Op, Vec<u32>)]| {
        commands.iter().any(|(op, o)| {
            *op == Op::CreateTexture && o[4] == format::DEPTH32_FLOAT && o[8] == view::D2_ARRAY
        })
    };
    for casts in [0, flags::CAST_SHADOWS, 0, flags::CAST_SHADOWS] {
        world
            .scene
            .apply_commands(
                &[Command::set_flags(toggled, flags::CAST_SHADOWS, casts)],
                world.frame + 1,
            )
            .unwrap();
        let structure = world.scene.take_structure_changed();
        let commands = step(&mut world, &mut mock, structure);
        assert!(!atlas_made(&commands), "casts {casts}");
        assert_eq!(world.renderer.tiles().shape().unwrap().layers, 2);
        assert_eq!(world.renderer.render_graph().compiles(), compiles);
        let lights = world.shadow_lights.len();
        assert_eq!(lights, if casts == 0 { 1 } else { 2 });
    }
}

/// Twenty-four tiles of 128 texels, with point light shadows.
const FOUR_CUBES: TileSettings = TileSettings {
    tiles: 24,
    size: 128,
    point_shadows: true,
};

#[test]
fn a_burst_of_redraws_spreads_over_frames_under_the_cap() {
    let mut world = world(GpuDrivenRenderer::new(Default::default()), FOUR_CUBES);
    for x in [-4.5, -1.5, 1.5, 4.5] {
        world.add_point([x, 1.5, 0.0], 6.0);
    }
    let mut mock = MockBackend::default();
    world.frame = 0;
    // Tiles that hold no depth of their light yet draw at once, whatever the cap.
    step(&mut world, &mut mock, true);
    assert_eq!(world.renderer.tiles().shape().unwrap().layers, 24);
    assert_eq!(world.renderer.tiles().drawn(), 24);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);

    // A structure change marks every tile: they draw again over two frames, the cap's worth in
    // the first, and every light keeps its shadows meanwhile.
    let cap = MAX_REDRAWS;
    step(&mut world, &mut mock, true);
    assert_eq!(world.renderer.tiles().drawn(), cap);
    assert_eq!(world.renderer.tiles().waiting(), 24 - cap);
    let grid = world.renderer.grid().lights();
    assert!(grid.iter().all(|l| l.shadow > 0.0), "{grid:?}");
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 24 - cap);
    assert_eq!(world.renderer.tiles().waiting(), 0);
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 0);
}

/// The depth formats of the shadow casters' pipelines that a list creates.
fn caster_formats(commands: &[(Op, Vec<u32>)]) -> HashSet<u32> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateRenderPipeline && o[1] == template::SHADOW_DEPTH)
        .map(|(_, o)| o[4])
        .collect()
}

/// The formats of the depth textures bound as arrays that a list creates.
fn shadow_map_formats(commands: &[(Op, Vec<u32>)]) -> HashSet<u32> {
    commands
        .iter()
        .filter(|(op, o)| {
            *op == Op::CreateTexture && format::is_depth(o[4]) && o[8] == view::D2_ARRAY
        })
        .map(|(_, o)| o[4])
        .collect()
}

/// Checks that the cascades store `depth` and the tiles 32-bit floats, and that the casters get
/// a pipeline for each format only while a light draws into it. The mock backend rejects a
/// pipeline or a bundle whose depth format differs from its pass's.
fn casters_draw_with_a_pipeline_for_each_depth_format<B: Tiles>(renderer: B, depth: CascadeDepth) {
    let mut world = world(renderer, TWO_TILES);
    let (sun, _) = world.add_sun(3);
    let mut mock = MockBackend::default();
    world.frame = 0;
    let (cascades, tiles) = (depth.format(), format::DEPTH32_FLOAT);

    // The sun alone: the casters draw into the cascades only.
    let first = step(&mut world, &mut mock, true);
    let maps = shadow_map_formats(&first);
    assert!(
        maps.contains(&cascades) && maps.contains(&tiles),
        "{maps:?}"
    );
    assert_eq!(caster_formats(&first), HashSet::from([cascades]));

    // A spot light casts too: the casters get the tiles' pipelines, which the tile draws with.
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let both = step(&mut world, &mut mock, true);
    assert_eq!(world.renderer.tiles().drawn(), 1);
    let new = caster_formats(&both);
    if depth == CascadeDepth::Float32 {
        assert!(
            new.is_empty(),
            "the cascades' pipelines serve the tiles: {new:?}"
        );
    } else {
        assert_eq!(new, HashSet::from([tiles]));
    }

    // Without the sun's shadows, the tile still draws with its own pipelines.
    world
        .scene
        .apply_commands(
            &[Command::set_flags(sun, flags::CAST_SHADOWS, 0)],
            world.frame,
        )
        .unwrap();
    step(&mut world, &mut mock, true);
    world
        .scene
        .set_position(world.objects[0], [-3.0, 0.6, 0.0])
        .unwrap();
    step(&mut world, &mut mock, false);
    assert_eq!(world.renderer.tiles().drawn(), 1);
}

#[test]
fn webgpu_casters_draw_with_a_pipeline_for_each_depth_format() {
    for depth in [CascadeDepth::Unorm16, CascadeDepth::Float32] {
        let config = RendererConfig {
            cascade_depth: depth,
            ..RendererConfig::default()
        };
        casters_draw_with_a_pipeline_for_each_depth_format(GpuDrivenRenderer::new(config), depth);
    }
}

#[test]
fn webgl2_casters_draw_with_a_pipeline_for_each_depth_format() {
    for (multi_draw, depth) in [
        (true, CascadeDepth::Unorm16),
        (false, CascadeDepth::Unorm16),
        (true, CascadeDepth::Float32),
    ] {
        let config = CpuCulledConfig {
            multi_draw,
            cascade_depth: depth,
            ..CpuCulledConfig::default()
        };
        casters_draw_with_a_pipeline_for_each_depth_format(CpuCulledRenderer::new(config), depth);
    }
}

/// A rectangle light's record keeps its image's layer in a field of its own, and its shadow tile's
/// place free, so marking the tiles leaves that layer alone: the shader reads it as the layer of the
/// light tables' texture that holds the light's picture. The bench's rectangle-light tests drew the
/// picture-less scene for four days while every mark of the tiles wiped the layer, and their
/// references were pictures of nothing.
#[test]
fn marking_the_tiles_leaves_an_area_lights_image_alone() {
    let mut world = world(GpuDrivenRenderer::new(Default::default()), TWO_TILES);
    // The area lights' tables arrive, as they do before an area light lights anything.
    let tables = world.renderer.settings_mut().light_tables_mut();
    tables.area_texels_mut().unwrap();
    tables.finish_area();
    world.add_spot([1.0, 4.0, 10.0], 6.0);
    // A rectangle light of the scene at layer 3 of the tables, in the shape that `area_record`
    // takes: half the width along X, half the height along Y.
    let object = world.scene.reserve().unwrap();
    world.scene.set_position(object, [2.4, 4.0, -1.5]).unwrap();
    world
        .scene
        .apply_commands(
            &[Command::create(
                object,
                Handle::NONE,
                NO_MESH,
                flags::VISIBLE,
            )],
            world.frame,
        )
        .unwrap();
    let table = world.light_table.as_mut().unwrap();
    let rect = table.create(object, kind::RECT).unwrap();
    for (which, number) in [
        (value::RANGE, 8.0),
        (value::WIDTH, 2.0),
        (value::HEIGHT, 2.0),
        (value::IMAGE, 3.0),
    ] {
        table.set_value(rect, which, number).unwrap();
    }
    // The frame that waits for every pipeline its own list creates, which is the frame a hold mode
    // picture keeps, turns area shading on at once and lists the rectangle light.
    world.pipelines_built = 0;
    let mut mock = MockBackend::default();
    step(&mut world, &mut mock, true);
    let grid = world.renderer.light_grid().lights();
    let record = |window: u32| {
        let light = grid.iter().find(|light| light.kind == window).unwrap();
        (light.shadow, light.image)
    };
    assert_eq!(
        record(kind::SPOT),
        (1.0, 0.0),
        "the spot light takes tile 1 and holds no image"
    );
    assert_eq!(
        record(kind::RECT),
        (0.0, 3.0),
        "the rectangle light keeps its image's layer and takes no tile"
    );
}

/// Reproduces the 0.2.8 fault: once every fresh slot of the scene has been handed out, the
/// highest slot is the scene's capacity and the slot allocator's high-water mark is one past it,
/// equal to the world arrays' row count. A frame with a structure change then lists every caster
/// again, and must not read a row past the world arrays. Most of the objects are destroyed again
/// before the frame, so the scene holds fewer objects than its capacity, as after churn.
fn a_full_relist_after_every_fresh_slot_was_used_stays_in_the_world<B: Tiles>(renderer: B) {
    let mut world = world(renderer, TWO_TILES);
    world.add_spot([-3.0, 4.0, 0.0], 6.0);
    let mut mock = MockBackend::default();
    world.frame = 0;
    step(&mut world, &mut mock, true);

    let capacity = world.scene.capacity();
    let mut made = Vec::new();
    while world.scene.slots().high_water() <= capacity {
        let object = world.scene.reserve().unwrap();
        world.scene.set_local_radius(object, 0.5).unwrap();
        made.push(object);
    }
    let mut commands: Vec<Command> = made
        .iter()
        .map(|&object| Command::create(object, Handle::NONE, NO_MESH, flags::VISIBLE))
        .collect();
    commands.extend(
        made.iter()
            .take(made.len() / 2)
            .map(|&o| Command::destroy(o)),
    );
    world
        .scene
        .apply_commands(&commands, world.frame + 1)
        .unwrap();
    assert_eq!(world.scene.slots().high_water(), capacity + 1);
    assert_eq!(
        world.scene.world(0).rows() as u32,
        capacity + 1,
        "the world arrays have one row per slot, slot 0 included"
    );
    assert!(world.scene.slots().live_count() < capacity);
    step(&mut world, &mut mock, true);
}

#[test]
fn a_full_relist_after_every_fresh_slot_was_used_stays_in_the_world_on_webgpu() {
    a_full_relist_after_every_fresh_slot_was_used_stays_in_the_world(GpuDrivenRenderer::new(
        RendererConfig::default(),
    ));
}

#[test]
fn a_full_relist_after_every_fresh_slot_was_used_stays_in_the_world_on_webgl2() {
    a_full_relist_after_every_fresh_slot_was_used_stays_in_the_world(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    ));
}
