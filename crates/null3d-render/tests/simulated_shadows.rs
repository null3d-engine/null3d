//! Kept shadows beside passes that write textures, on both frame builders. A far cascade and the
//! tiles of the spot, point and hero shadows keep their depth from frame to frame. They must draw
//! again in the frame after a pass writes the texture that moves a caster's vertices or cuts its
//! holes, whether or not the pass's readers change their layer, and rest beside every other pass.
//! The passes are declared as a page's are, and the mock backend rejects what a real GPU would.

mod common;

use common::{World, grid, map_desc};
use null3d_core::handle::Handle;
use null3d_core::lights::value;
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{NO_TARGET, Op, format, template};
use null3d_gpu::mock::MockBackend;
use null3d_gpu::pass_role::{self, PassRole};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::effects::{EFFECT_FLOATS, EffectMaps};
use null3d_render::frame::FrameBuilder;
use null3d_render::gpu_driven::GpuDrivenRenderer;
use null3d_render::materials::{CustomShading, MapSlot, Shading, feature};
use null3d_render::shadow_tiles::{ShadowTiles, TileSettings};
use null3d_render::shadows::ShadowQuality;
use null3d_render::textures::TextureStore;
use null3d_render::view::{Compute, Fullscreen, PassSource, View, ViewId, ViewTarget};

/// The frames that each test counts, which one turn of the far cascades fills.
const FRAMES: usize = 8;
/// The texels along each side of a layer of the sun's map, as [`World::add_sun`] makes it. No pass of
/// these tests writes an image of that size.
const SUN_MAP: u32 = 512;
/// The cascades of the sun.
const CASCADES: usize = 3;
/// The cascades that draw in [`FRAMES`] frames when nothing moves: the near one in each frame, and
/// each far one on its one turn.
const TURNS: usize = FRAMES + (CASCADES - 1);

/// A pass as a page declares it.
#[derive(Clone, Copy)]
struct Pass {
    history: bool,
    steps: u32,
}

/// A simulation that writes the other state in each frame.
const ODD: Pass = Pass {
    history: true,
    steps: 1,
};
/// A simulation that writes both states in each frame, and leaves the newest where it was.
const EVEN: Pass = Pass {
    history: true,
    steps: 2,
};
/// A pass that writes its one image again in each frame.
const PLAIN: Pass = Pass {
    history: false,
    steps: 1,
};

/// What each builder tells the tests, and how it runs a compute pass.
trait Path: FrameBuilder {
    fn tiles(&self) -> &ShadowTiles;
    fn view(pass: Pass, target: ViewTarget) -> View;
}

impl Path for GpuDrivenRenderer {
    fn tiles(&self) -> &ShadowTiles {
        self.shadow_tiles()
    }

    fn view(pass: Pass, target: ViewTarget) -> View {
        let compute = Compute {
            template: template::CUSTOM_FIRST + 7,
            workgroup: [8, 8, 1],
            dispatch: None,
            format: format::RGBA16_FLOAT,
            after_scene: false,
            values: [0.0; EFFECT_FLOATS],
            maps: EffectMaps::NONE,
            buffers: None,
            history: pass.history,
            layers: 1,
            steps: pass.steps,
            reset: 0,
        };
        View::compute(compute, target)
    }
}

impl Path for CpuCulledRenderer {
    fn tiles(&self) -> &ShadowTiles {
        self.shadow_tiles()
    }

    /// WebGL2 runs the fragment form of the pass.
    fn view(pass: Pass, target: ViewTarget) -> View {
        let fragment = Fullscreen {
            template: template::CUSTOM_FIRST + 7,
            fallback: true,
            format: format::RGBA16_FLOAT,
            history: pass.history,
            layers: 1,
            steps: pass.steps,
            reset: 0,
            source: PassSource::None,
            depth: false,
            values: [0.0; EFFECT_FLOATS],
            maps: EffectMaps::NONE,
        };
        View::fullscreen(fragment, target)
    }
}

/// Runs `test` with a builder of each path.
macro_rules! on_both_paths {
    ($test:ident) => {
        $test(|| GpuDrivenRenderer::new(Default::default()), "WebGPU");
        $test(
            || CpuCulledRenderer::new(CpuCulledConfig::default()),
            "WebGL2",
        );
    };
}

/// What reads a texture in the scene.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Reader {
    /// The displacement map of a standard material.
    Heights,
    /// The base color map of a standard material with an alpha mask.
    Mask,
    /// A texture of a custom material whose WGSL cuts its shadow by a coverage function.
    Coverage,
    /// The same, for a material that declares its casters still.
    StillCoverage,
    /// The base color map of an opaque standard material.
    Color,
    /// The base color map of a standard material that an image displaces.
    ColorOfDisplaced,
}

/// A texture with an image on its way.
fn image_of(textures: &mut TextureStore) -> Handle {
    let image = textures.create(map_desc(4)).unwrap();
    textures.set_image(image, 4, 4, 0).unwrap();
    image
}

/// A scene with a sun of [`CASCADES`] cascades and a hero, a spot light and a point light, all over
/// casters, whose far cascades keep to turns of [`FRAMES`] frames.
struct Scene<B: Path> {
    world: World<B>,
    mock: MockBackend,
    /// The tiles that the first frame drew: every tile that the camera's view needs.
    tiles: usize,
}

impl<B: Path> Scene<B> {
    fn new(renderer: B) -> Self {
        let mut world = World::build(renderer);
        world.fills_textures = true;
        let settings = world.renderer.settings_mut();
        settings.set_tile_settings(TileSettings {
            tiles: 12,
            size: 256,
            point_shadows: true,
        });
        settings.set_shadow_quality(ShadowQuality {
            filter: 3,
            far_interval: FRAMES as u32,
            follow_movers: false,
            ..ShadowQuality::default()
        });
        let hero = world.objects[0];
        let casts = flags::CAST_SHADOWS | flags::RECEIVE_SHADOWS;
        let casters: Vec<Command> = world
            .objects
            .iter()
            .map(|&object| Command::set_flags(object, casts, casts))
            .collect();
        world.scene.apply_commands(&casters, world.frame).unwrap();
        let (_, sun) = world.add_sun(CASCADES as u32);
        world.add_spot([-3.0, 4.0, 0.0], 6.0);
        world.add_point([1.0, 3.0, 0.0], 6.0);
        let table = world.light_table.as_mut().unwrap();
        table.set_hero(sun, hero).unwrap();
        table.set_value(sun, value::HERO_SIZE, 256.0).unwrap();
        Self {
            world,
            mock: MockBackend::default(),
            tiles: 0,
        }
    }

    /// Adds `pass`, and returns its view and the texture that shows its target.
    fn simulate(&mut self, pass: Pass) -> (ViewId, Handle) {
        let target = ViewTarget {
            size: Some((64, 64)),
            ..ViewTarget::default()
        };
        let settings = self.world.renderer.settings_mut();
        let view = settings.add_view(B::view(pass, target)).unwrap();
        (view, self.world.show(view))
    }

    /// Adds an object that reads `texture` as `reader` says, and that casts shadows when `casts`.
    fn read(&mut self, reader: Reader, texture: Handle, casts: bool) {
        let custom = |textures| {
            Shading::Custom(CustomShading {
                template: template::CUSTOM_FIRST,
                attributes: 0,
                base_color: true,
                textures,
                transmission: false,
                row_values: false,
                caster: true,
                object_ids: false,
                shapes_depth: false,
            })
        };
        let cuts = feature::ALPHA_MASK | feature::CASTER_COVERAGE;
        let (shading, features) = match reader {
            Reader::Mask => (Shading::Lit, feature::ALPHA_MASK),
            Reader::Coverage => (custom(1), cuts),
            Reader::StillCoverage => (custom(1), cuts | feature::STILL_CASTER),
            _ => (Shading::Lit, 0),
        };
        self.object(shading, features, casts);
        let settings = self.world.renderer.settings_mut();
        let material = settings.materials().len() - 1;
        let displaced = reader == Reader::ColorOfDisplaced;
        let image = displaced.then(|| image_of(settings.textures_mut()));
        let materials = settings.materials_mut();
        if reader == Reader::Heights {
            materials
                .set_displacement_map(material, texture, false)
                .unwrap();
        } else {
            materials
                .set_map(material, MapSlot::BaseColor, texture, false)
                .unwrap();
        }
        if let Some(image) = image {
            materials
                .set_displacement_map(material, image, false)
                .unwrap();
        }
        // A caster that comes after it, both in the table of materials and in the order of the
        // pipelines, reads an image that stays.
        self.object(custom(1), cuts, true);
        let settings = self.world.renderer.settings_mut();
        let material = settings.materials().len() - 1;
        let image = image_of(settings.textures_mut());
        settings
            .materials_mut()
            .set_map(material, MapSlot::BaseColor, image, false)
            .unwrap();
    }

    /// Adds a grid with a material of its own.
    fn object(&mut self, shading: Shading, features: u32, casts: bool) {
        let at = [0.0, 0.0, 1.0];
        let world = &mut self.world;
        let object = world.add_object_at(&grid(1, 1), shading, features, at);
        let cast = if casts { flags::CAST_SHADOWS } else { 0 };
        let command = Command::set_flags(object, flags::CAST_SHADOWS, cast);
        world.scene.apply_commands(&[command], world.frame).unwrap();
    }

    /// Records the next frame. Returns the cascades and the tiles that it draws.
    fn step(&mut self, structure: bool) -> (usize, usize) {
        let commands = self.world.step(&mut self.mock, structure);
        let depth = commands
            .iter()
            .filter(|(op, o)| *op == Op::BeginRenderPass && o[0] == NO_TARGET)
            .count();
        let tiles = self.world.renderer.tiles().drawn();
        (depth - tiles, tiles)
    }

    /// The thread that draws takes every image that is on its way.
    fn arrive(&mut self) {
        let sent = self.world.renderer.settings().textures().images_sent();
        self.world.arrive(&mut self.mock, sent, 4);
    }

    /// Draws the frames that make the scene's textures and pipelines, until a still scene rests.
    fn settle(&mut self) {
        self.tiles = self.step(true).1;
        assert!(self.tiles >= 3, "the spot, point and hero tiles draw");
        self.arrive();
        for _ in 0..3 {
            self.step(false);
        }
    }

    /// The cascades that the next [`FRAMES`] frames draw, and the frames that draw every tile. A
    /// frame that draws some tiles and leaves others fails.
    fn draws(&mut self) -> (usize, usize) {
        let (mut cascades, mut redrawn) = (0, 0);
        for _ in 0..FRAMES {
            let (drawn, tiles) = self.step(false);
            cascades += drawn;
            assert!(tiles == 0 || tiles == self.tiles, "{tiles} tiles");
            redrawn += usize::from(tiles > 0);
        }
        (cascades, redrawn)
    }
}

/// The draws of a scene whose shadows rest: the cascades keep their turns, and no tile draws.
const RESTS: (usize, usize) = (TURNS, 0);
/// The draws of a scene whose shadows follow a pass that writes in each frame.
const FOLLOWS: (usize, usize) = (CASCADES * FRAMES, FRAMES);

/// The draws beside `pass`, which `reader` reads.
fn draws_beside<B: Path>(
    renderer: B,
    pass: Pass,
    reader: Reader,
    casts: bool,
    second: bool,
) -> (usize, usize) {
    let mut scene = Scene::new(renderer);
    let (_, texture) = scene.simulate(pass);
    if second {
        // A pass whose newest state moves in each frame, and that no caster reads.
        scene.simulate(ODD);
    }
    scene.read(reader, texture, casts);
    scene.settle();
    scene.draws()
}

fn follow<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for (pass, name) in [(ODD, "odd"), (EVEN, "even"), (PLAIN, "plain")] {
        for reader in [Reader::Heights, Reader::Mask, Reader::Coverage] {
            for second in [false, true] {
                assert_eq!(
                    draws_beside(renderer(), pass, reader, true, second),
                    FOLLOWS,
                    "{path}: a caster's {reader:?} read the {name} pass, a second pass: {second}"
                );
            }
        }
    }
}

#[test]
fn kept_shadows_follow_a_pass_that_shapes_a_caster() {
    on_both_paths!(follow);
}

/// For each of [`FRAMES`] frames beside `pass`, which `reader` reads, with kept maps of still
/// casters: the cascades that copy their kept layer, then the kept layers that draw in the frame.
fn kept_beside(pass: Pass, reader: Reader) -> Vec<(usize, usize)> {
    let mut scene = Scene::new(GpuDrivenRenderer::new(Default::default()));
    let settings = scene.world.renderer.settings_mut();
    settings.set_shadow_quality(ShadowQuality {
        keep_still: true,
        ..settings.shadow_quality()
    });
    let (_, texture) = scene.simulate(pass);
    scene.read(reader, texture, true);
    scene.settle();
    // The cascades rest for some draws after a layer that served none.
    scene.draws();
    let still = |o: &[u32]| {
        (0..CASCADES as u32).any(|k| o[o.len() - 2] == pass_role::label(PassRole::StillCascade, k))
    };
    let frame = |scene: &mut Scene<GpuDrivenRenderer>| {
        let commands = scene.world.step(&mut scene.mock, false);
        let count = |test: &dyn Fn(Op, &[u32]) -> bool| {
            commands.iter().filter(|(op, o)| test(*op, o)).count()
        };
        (
            count(&|op, o| op == Op::CopyTextureToTexture && o[10] == SUN_MAP),
            count(&|op, o| op == Op::BeginRenderPass && still(o)),
        )
    };
    (0..FRAMES).map(|_| frame(&mut scene)).collect()
}

#[test]
fn a_kept_map_of_still_casters_never_holds_a_shape_that_a_pass_has_changed() {
    for pass in [ODD, EVEN, PLAIN] {
        for reader in [Reader::Heights, Reader::Mask, Reader::Coverage] {
            for (copies, draws) in kept_beside(pass, reader) {
                assert_eq!(
                    copies, draws,
                    "{reader:?}: a layer from before the pass wrote"
                );
            }
        }
        // A pass that only colors a surface leaves the kept layers alone.
        let kept = kept_beside(pass, Reader::Color);
        assert_eq!(kept.iter().map(|&(copies, _)| copies).sum::<usize>(), TURNS);
        assert_eq!(kept.iter().map(|&(_, draws)| draws).sum::<usize>(), 0);
    }
}

fn rest<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for (pass, name) in [(ODD, "odd"), (EVEN, "even"), (PLAIN, "plain")] {
        for (reader, casts) in [
            (Reader::Color, true),
            (Reader::ColorOfDisplaced, true),
            (Reader::StillCoverage, true),
            (Reader::Heights, false),
            (Reader::Mask, false),
        ] {
            assert_eq!(
                draws_beside(renderer(), pass, reader, casts, true),
                RESTS,
                "{path}: {reader:?} read the {name} pass, casts: {casts}"
            );
        }
    }
}

#[test]
fn kept_shadows_rest_beside_a_pass_that_shapes_no_caster() {
    on_both_paths!(rest);
}

fn write_when_it_writes<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for pass in [ODD, EVEN] {
        let mut scene = Scene::new(renderer());
        let (view, texture) = scene.simulate(pass);
        scene.read(Reader::Heights, texture, true);
        scene.settle();
        let set = |scene: &mut Scene<B>, change: &dyn Fn(&mut _)| {
            change(scene.world.renderer.settings_mut());
            // The shadows of the frame before the change still draw.
            scene.step(false);
        };
        set(&mut scene, &|settings| settings.set_compute_steps(view, 0));
        assert_eq!(scene.draws().1, 0, "{path}: a paused simulation");
        // The frame that clears the states writes the heights, though no step runs.
        scene
            .world
            .renderer
            .settings_mut()
            .reset_compute_state(view);
        assert_eq!(
            scene.draws().1,
            1,
            "{path}: a paused simulation starts again"
        );
        set(&mut scene, &|settings| {
            settings.set_compute_steps(view, pass.steps);
        });
        assert_eq!(scene.draws().1, FRAMES, "{path}: it goes on");
        set(&mut scene, &|settings| {
            settings.set_view_enabled(view, false)
        });
        assert_eq!(scene.draws().1, 0, "{path}: its view is off");
        set(&mut scene, &|settings| {
            settings.set_view_enabled(view, true);
            settings.set_view_every(view, 4);
        });
        assert_eq!(scene.draws().1, FRAMES / 4, "{path}: one frame in four");
    }
}

#[test]
fn kept_shadows_follow_a_pass_only_when_it_writes() {
    on_both_paths!(write_when_it_writes);
}

fn readers_layers<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for (pass, layers) in [(ODD, [1, 0, 1, 0]), (EVEN, [1; 4]), (PLAIN, [0; 4])] {
        let mut scene = Scene::new(renderer());
        let (_, texture) = scene.simulate(pass);
        scene.read(Reader::Heights, texture, true);
        scene.step(true);
        let seen = [(); 4].map(|()| {
            scene.step(false);
            let textures = scene.world.renderer.settings().textures();
            textures.ready_layer(texture).unwrap()
        });
        assert_eq!(seen, layers, "{path}: {} steps", pass.steps);
    }
}

#[test]
fn readers_take_the_layer_that_the_pass_s_last_step_wrote() {
    on_both_paths!(readers_layers);
}

fn new_heights<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for casts in [true, false] {
        new_heights_of(renderer(), casts, path);
    }
}

fn new_heights_of<B: Path>(renderer: B, casts: bool, path: &str) {
    let path = format!("{path}, casts: {casts}");
    let redraws = usize::from(casts);
    let mut scene = Scene::new(renderer);
    let heights = image_of(scene.world.renderer.settings_mut().textures_mut());
    scene.read(Reader::Heights, heights, casts);
    scene.settle();
    assert_eq!(scene.draws(), RESTS, "{path}: an image that stays");
    let textures = scene.world.renderer.settings_mut().textures_mut();
    let layer = textures.ready_layer(heights);
    textures.set_image(heights, 4, 4, 0).unwrap();
    scene.arrive();
    assert_eq!(scene.draws().1, redraws, "{path}: a new image in its place");
    let textures = scene.world.renderer.settings().textures();
    assert_eq!(textures.ready_layer(heights), layer, "{path}: its layer");
    scene.world.renderer.settings_mut().mark_heights_moved();
    assert_eq!(scene.draws().1, redraws, "{path}: a new displacement scale");
}

fn first_displaced_caster<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    scene.settle();
    let far_draws = |scene: &mut Scene<B>, change: bool| {
        // Past the turns of the far cascades, which the last draws may have moved on.
        while scene.step(false).0 != 1 {}
        if change {
            let heights = image_of(scene.world.renderer.settings_mut().textures_mut());
            scene.read(Reader::Heights, heights, true);
            scene.world.renderer.settings_mut().mark_heights_moved();
        }
        scene.step(change).0
    };
    assert!(far_draws(&mut scene, false) < CASCADES, "{path}: at rest");
    assert_eq!(far_draws(&mut scene, true), CASCADES, "{path}: it comes");
}

#[test]
fn every_cascade_draws_when_the_first_displaced_caster_comes_with_a_new_scale() {
    on_both_paths!(first_displaced_caster);
}

#[test]
fn kept_shadows_follow_the_new_heights_of_a_caster_alone() {
    on_both_paths!(new_heights);
}

#[test]
fn a_new_layer_of_a_pass_counts_once() {
    let mut scene = Scene::new(GpuDrivenRenderer::new(Default::default()));
    let (view, _) = scene.simulate(ODD);
    let textures = scene.world.renderer.settings_mut().textures_mut();
    let place = view.index() as u32;
    textures.set_pass_layer(place, 1);
    assert!(textures.take_pass_layers_changed());
    assert!(!textures.take_pass_layers_changed(), "once for each change");
    textures.set_pass_layer(place, 1);
    assert!(!textures.take_pass_layers_changed(), "the same layer");
}
