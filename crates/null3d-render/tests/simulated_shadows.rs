//! Kept shadows beside passes that write textures and images that arrive late, on both frame
//! builders. A far cascade and the tiles of the spot, point and hero shadows keep their depth from
//! frame to frame. They must draw again in the frame after a pass or an image writes the texture
//! that moves a caster's vertices or cuts its holes, whether or not the texture's readers change
//! their layer, and rest beside every other pass and image. The same goes for a new value of a
//! caster's material and for the rows of a batch.
//! The passes are declared as a page's are, and the mock backend rejects what a real GPU would.

mod common;

use std::f32::consts::FRAC_1_SQRT_2;

use common::{World, grid, map_desc};
use null3d_core::handle::Handle;
use null3d_core::instances::InstanceBatch;
use null3d_core::levels::Switch;
use null3d_core::lights::{kind, value};
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{NO_TARGET, Op, format, template};
use null3d_gpu::mock::MockBackend;
use null3d_gpu::pass_role::{self, PassRole};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::effects::{EFFECT_FLOATS, EffectMaps};
use null3d_render::frame::FrameBuilder;
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::materials::{CustomShading, MapSlot, Shading, SwaySpeed, feature, param};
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

/// The radius of an added object, which reaches into the view of every tile.
const WIDE: f32 = 8.0;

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
            added: 0,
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
    /// The same, for a material that sways at a speed of 0.
    SwayingCoverage,
    /// The base color map of an opaque standard material.
    Color,
    /// The base color map of a standard material that an image displaces.
    ColorOfDisplaced,
}

/// A custom material's shading whose caster runs its WGSL, with `textures` textures of its own, and
/// whose WGSL reads its rows' colors and values when `row_values`.
fn custom(textures: u32, row_values: bool) -> Shading {
    Shading::Custom(CustomShading {
        template: template::CUSTOM_FIRST,
        attributes: 0,
        base_color: true,
        textures,
        transmission: false,
        row_values,
        caster: true,
        object_ids: false,
        shapes_depth: false,
        unlit: false,
        reads_clock: true,
    })
}

/// The features of a custom material whose WGSL cuts its shadow.
const CUTS: u32 = feature::ALPHA_MASK | feature::CASTER_COVERAGE;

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
    /// The objects that [`Scene::object`] added.
    objects: Vec<Handle>,
    /// The last displacement scale that [`Scene::new_scale`] gave.
    scale: f32,
}

impl<B: Path> Scene<B> {
    fn new(renderer: B) -> Self {
        Self::with(renderer, CASCADES, FRAMES, false)
    }

    /// The same scene with a sun of `cascades` cascades, whose far ones draw every `interval`
    /// frames, and sooner beside casters that move while they `follow` those.
    fn with(renderer: B, cascades: usize, interval: usize, follow: bool) -> Self {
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
            far_interval: interval as u32,
            follow_movers: follow,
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
        let (_, sun) = world.add_sun(cascades as u32);
        world.add_spot([-3.0, 4.0, 0.0], 6.0);
        world.add_point([1.0, 3.0, 0.0], 6.0);
        let table = world.light_table.as_mut().unwrap();
        table.set_hero(sun, hero).unwrap();
        table.set_value(sun, value::HERO_SIZE, 256.0).unwrap();
        Self {
            world,
            mock: MockBackend::default(),
            tiles: 0,
            objects: Vec::new(),
            scale: 1.0,
        }
    }

    /// Adds `pass`, and returns its view and the texture that shows its target.
    fn simulate(&mut self, pass: Pass) -> (ViewId, Handle) {
        self.simulate_at(pass, Some((64, 64)))
    }

    /// Adds `pass`, whose target has `size`, or the size of the canvas.
    fn simulate_at(&mut self, pass: Pass, size: Option<(u32, u32)>) -> (ViewId, Handle) {
        let target = ViewTarget {
            size,
            ..ViewTarget::default()
        };
        let settings = self.world.renderer.settings_mut();
        let view = settings.add_view(B::view(pass, target)).unwrap();
        (view, self.world.show(view))
    }

    /// Adds an object that reads `texture` as `reader` says, and that casts shadows when `casts`.
    /// Returns its material's id in the table.
    fn reader(&mut self, reader: Reader, texture: Handle, casts: bool) -> u32 {
        let (shading, features) = match reader {
            Reader::Mask => (Shading::Lit, feature::ALPHA_MASK),
            Reader::Coverage => (custom(1, false), CUTS),
            Reader::StillCoverage => (custom(1, false), CUTS | feature::STILL_CASTER),
            Reader::SwayingCoverage => (custom(1, false), CUTS | feature::MOVING_VERTICES),
            _ => (Shading::Lit, 0),
        };
        self.object(shading, features, casts);
        let settings = self.world.renderer.settings_mut();
        let material = settings.materials().len() - 1;
        let displaced = reader == Reader::ColorOfDisplaced;
        let image = displaced.then(|| image_of(settings.textures_mut()));
        let materials = settings.materials_mut();
        if reader == Reader::SwayingCoverage {
            let still = SwaySpeed {
                flat: 0.0,
                scaled: 0.0,
            };
            materials.set_sway_speed(material, still).unwrap();
        }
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
        material
    }

    /// Adds the object of [`Self::reader`], and then a caster that comes after it, both in the table
    /// of materials and in the order of the pipelines, and that reads an image which stays.
    fn read(&mut self, reader: Reader, texture: Handle, casts: bool) -> u32 {
        let material = self.reader(reader, texture, casts);
        let image = self.image();
        self.reader(Reader::Coverage, image, true);
        material
    }

    /// A texture with an image on its way.
    fn image(&mut self) -> Handle {
        image_of(self.world.renderer.settings_mut().textures_mut())
    }

    /// Gives the material with table id `material` a displacement scale that it never had, where it
    /// has one, as a page does.
    fn new_scale(&mut self, material: u32) {
        self.scale += 1.0;
        let scale = self.scale;
        let materials = self.world.renderer.settings_mut().materials_mut();
        // A custom material has no displacement scale.
        let _ = materials.set_displacement(material, scale, 0.0);
    }

    /// Adds an object whose material `shading` and `features` give and which reads no texture.
    /// Returns its material's id in the table.
    fn plain(&mut self, shading: Shading, features: u32) -> u32 {
        self.object(shading, features, true);
        self.world.renderer.settings().materials().len() - 1
    }

    /// Gives a value of the material with table id `material`, as a page does.
    fn value(&mut self, material: u32, value: Value, to: f32) {
        let materials = self.world.renderer.settings_mut().materials_mut();
        let row = [to; 4];
        match value {
            Value::Opacity => materials.set(material, param::OPACITY, &row[..1]),
            Value::Cutoff => materials.set(material, param::ALPHA_CUTOFF, &row[..1]),
            Value::UvU => materials.set(material, param::UV_U, &row[..3]),
            Value::UvV => materials.set(material, param::UV_V, &row[..3]),
            Value::HeightUvU => materials.set(material, param::map_uv(NORMAL), &row[..3]),
            Value::HeightUvV => materials.set(material, param::map_uv(NORMAL) + 4, &row[..3]),
            Value::Color => materials.set(material, param::COLOR, &row[..3]),
            Value::Roughness => materials.set(material, param::ROUGHNESS, &row[..1]),
            Value::Own => materials.set_values(material, 4, &row[..1]),
            Value::Scale => materials.set_displacement(material, to, 0.0).map(|_| ()),
            Value::Bias => materials.set_displacement(material, 1.0, to).map(|_| ()),
        }
        .unwrap();
    }

    /// Adds a batch of `count` rows, all at the scene's middle, that casts with the mesh and the
    /// material of `object`, whose rows have colors and values of their own.
    fn batch(&mut self, object: Handle, count: u32, dynamic: bool) -> Handle {
        let world = &mut self.world;
        let slot = object.slot() as usize;
        let (mesh, material) = (world.scene.meshes()[slot], world.scene.materials()[slot]);
        let batch = world
            .batches
            .create(count, dynamic, true, mesh, material, WIDE)
            .unwrap();
        self.change(batch, |rows| {
            rows.set_active_count(count).unwrap();
            rows.set_shadows(flags::CAST_SHADOWS);
        });
        batch
    }

    /// Changes the rows of a batch, as a page does: it marks what it wrote.
    fn change(&mut self, batch: Handle, change: impl FnOnce(&mut InstanceBatch)) {
        let rows = self.world.batches.get_mut(batch).unwrap();
        change(rows);
        rows.mark_dirty(0, rows.active_count()).unwrap();
    }

    /// The engine id of an object's mesh.
    fn mesh_of(&self, object: Handle) -> u32 {
        self.world.scene.meshes()[object.slot() as usize]
    }

    /// Moves the first vertex of the mesh with engine id `mesh`, as a page does.
    fn new_vertices(&mut self, mesh: u32, to: f32) {
        let meshes = self.world.renderer.settings_mut().meshes_mut();
        let point = [to; 3].map(f32::to_ne_bytes);
        meshes
            .update_vertices(mesh - 1, 0, 3, 0, 1, point.as_flattened())
            .unwrap();
    }

    /// Adds a grid with a material of its own.
    fn object(&mut self, shading: Shading, features: u32, casts: bool) {
        let at = [0.0, 0.0, 1.0];
        let world = &mut self.world;
        let object = world.add_object_at(&grid(1, 1), shading, features, at);
        world.scene.set_local_radius(object, WIDE).unwrap();
        self.objects.push(object);
        self.cast(object, casts);
    }

    /// Makes an object cast shadows, or stop.
    fn cast(&mut self, object: Handle, casts: bool) {
        let cast = if casts { flags::CAST_SHADOWS } else { 0 };
        let command = Command::set_flags(object, flags::CAST_SHADOWS, cast);
        let world = &mut self.world;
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
        self.arrive_to(sent);
    }

    /// The thread that draws takes the images up to id `last`.
    fn arrive_to(&mut self, last: u32) {
        self.world.arrive(&mut self.mock, last, 4);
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
        for reader in [Reader::Heights, Reader::Mask] {
            for (copies, draws) in kept_beside(pass, reader) {
                assert_eq!(
                    copies, draws,
                    "{reader:?}: a layer from before the pass wrote"
                );
            }
        }
        // A custom material that cuts its shadow draws beside the copy in each frame, so the pass
        // makes every cascade draw and leaves the kept layers as they are.
        assert_eq!(kept_beside(pass, Reader::Coverage), [(CASCADES, 0); FRAMES]);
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

/// Ways for a caster to stand where no shadow map can hold it.
const NOWHERE: [&str; 3] = ["hidden", "on a layer that no light has", "out of reach"];

fn nowhere<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for reader in [Reader::Heights, Reader::Mask, Reader::Coverage] {
        for place in NOWHERE {
            let mut scene = Scene::new(renderer());
            let (_, texture) = scene.simulate(ODD);
            let material = scene.read(reader, texture, true);
            let object = scene.objects[0];
            let put = |scene: &mut Scene<B>, back: bool| {
                let world = &mut scene.world;
                let command = match place {
                    "hidden" => Command::set_visible(object, back),
                    "out of reach" => {
                        let x = if back { 0.0 } else { 5000.0 };
                        world.scene.set_position(object, [x, 0.0, 1.0]).unwrap();
                        return;
                    }
                    _ => Command::set_layers(object, if back { 1 } else { 2 }),
                };
                world.scene.apply_commands(&[command], world.frame).unwrap();
            };
            put(&mut scene, false);
            scene.settle();
            let path = format!("{path}: a {reader:?} caster, {place}");
            assert_eq!(scene.draws(), RESTS, "{path}");
            scene.new_scale(material);
            assert_eq!(scene.draws(), RESTS, "{path}, a new scale");
            // The same caster counts again once a light reaches it.
            put(&mut scene, true);
            scene.step(false);
            assert_eq!(scene.draws(), FOLLOWS, "{path}, and back");
        }
    }
}

#[test]
fn kept_shadows_rest_beside_a_caster_that_no_shadow_map_can_hold() {
    on_both_paths!(nowhere);
}

fn far_from_the_lamps<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    let (_, texture) = scene.simulate(ODD);
    scene.read(Reader::Heights, texture, true);
    // Within the sun's far cascades, and out of the lamps' ranges and the hero's box.
    let object = scene.objects[0];
    let at = [0.0, 0.0, -14.0];
    scene.world.scene.set_position(object, at).unwrap();
    scene.world.scene.set_local_radius(object, 1.0).unwrap();
    scene.settle();
    let (cascades, tiles) = scene.draws();
    assert!(cascades > TURNS, "{path}: a cascade that holds it follows");
    assert_eq!(tiles, 0, "{path}: no tile holds it");
}

#[test]
fn only_the_shadow_maps_that_hold_a_reshaped_caster_draw_again() {
    on_both_paths!(far_from_the_lamps);
}

fn rows<B: Path>(renderer: impl Fn() -> B, path: &str) {
    // A batch of many rows counts as one that reaches every map of the lights on its layers.
    let many = 4097;
    for (place, count, follows) in [
        ("in reach", 2, true),
        (NOWHERE[1], 2, false),
        (NOWHERE[2], 2, false),
        ("in reach", many, true),
        (NOWHERE[1], many, false),
    ] {
        let mut scene = Scene::new(renderer());
        let (_, texture) = scene.simulate(ODD);
        // The object gives the batch its mesh and its material.
        let material = scene.read(Reader::Heights, texture, false);
        let mesh = scene.world.scene.meshes()[scene.objects[0].slot() as usize];
        let world = &mut scene.world;
        let batch = world
            .batches
            .create(count, false, false, mesh, material + 1, WIDE)
            .unwrap();
        let rows = world.batches.get_mut(batch).unwrap();
        rows.set_active_count(count).unwrap();
        rows.set_shadows(flags::CAST_SHADOWS);
        if place == NOWHERE[1] {
            rows.set_layers(2);
        }
        if place == NOWHERE[2] {
            for at in rows.positions_mut().as_chunks_mut::<3>().0 {
                at[0] = 5000.0;
            }
        }
        scene.settle();
        let expected = if follows { FOLLOWS } else { RESTS };
        assert_eq!(scene.draws(), expected, "{path}: {count} rows {place}");
    }
}

#[test]
fn kept_shadows_follow_the_rows_of_a_batch_that_they_can_hold() {
    on_both_paths!(rows);
}

fn new_target<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for (pass, name) in [(ODD, "odd"), (EVEN, "even"), (PLAIN, "plain")] {
        let mut scene = Scene::new(renderer());
        let (view, texture) = scene.simulate_at(pass, None);
        scene.read(Reader::Heights, texture, true);
        scene.settle();
        // A pass with history pauses, and one without is switched off.
        let settings = scene.world.renderer.settings_mut();
        if pass.history {
            settings.set_compute_steps(view, 0);
        } else {
            settings.set_view_enabled(view, false);
        }
        scene.step(false);
        assert_eq!(scene.draws(), RESTS, "{path}: a paused {name} pass");
        scene.world.canvas = (320, 180);
        assert_eq!(scene.draws().1, 1, "{path}: the {name} pass's new target");
        assert_eq!(scene.draws(), RESTS, "{path}: the {name} pass, later");
    }
}

#[test]
fn kept_shadows_follow_a_paused_pass_whose_target_is_made_anew() {
    on_both_paths!(new_target);
}

fn held_frame<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    let (view, texture) = scene.simulate(PLAIN);
    scene.read(Reader::Heights, texture, true);
    scene.settle();
    let set = |scene: &mut Scene<B>, on| {
        let settings = scene.world.renderer.settings_mut();
        settings.set_view_enabled(view, on);
        scene.world.draws = !on;
    };
    set(&mut scene, false);
    scene.step(false);
    assert_eq!(scene.draws(), RESTS, "{path}: the pass is off");
    // The pass is on in a frame that only loads, which runs no pass.
    set(&mut scene, true);
    scene.step(false);
    set(&mut scene, false);
    assert_eq!(scene.draws().1, 0, "{path}: a frame that only loads");
}

#[test]
fn kept_shadows_rest_after_a_pass_in_a_frame_that_only_loads() {
    on_both_paths!(held_frame);
}

fn new_caster<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    scene.settle();
    assert_eq!(scene.draws(), RESTS, "{path}: at rest");
    scene.object(Shading::Lit, 0, true);
    let drawn = scene.step(true).1;
    assert_eq!(
        drawn, scene.tiles,
        "{path}: a new caster, the hero's tile too"
    );
    assert_eq!(scene.draws().1, 0, "{path}: it stays");
    let object = scene.objects[0];
    let world = &mut scene.world;
    let gone = [Command::destroy(object)];
    world.scene.apply_commands(&gone, world.frame).unwrap();
    assert_eq!(scene.step(true).1, scene.tiles, "{path}: it goes");
}

#[test]
fn every_tile_draws_when_a_caster_comes_or_goes() {
    on_both_paths!(new_caster);
}

/// The sun of each demo: its cascades, the frames between two draws of a far one, and whether the
/// far ones follow moving casters. Creek has two cascades, and its preset gives the interval.
/// Island has four at High, and the presets' two or three below.
const DEMO_SUNS: [(&str, usize, usize, bool); 5] = [
    ("Creek at Low", 2, 4, true),
    ("Creek at High", 2, 2, true),
    ("Island at Low", 2, 2, false),
    ("Island at Medium", 3, 2, false),
    ("Island at High", 4, 2, false),
];

fn demo_suns<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for (demo, cascades, interval, follow) in DEMO_SUNS {
        let mut scene = Scene::with(renderer(), cascades, interval, follow);
        // Water that a pass moves and that casts no shadow, and leaves that sway and cast.
        let (_, water) = scene.simulate(EVEN);
        let (_, ripples) = scene.simulate(ODD);
        scene.read(Reader::Heights, water, false);
        scene.read(Reader::Color, ripples, true);
        let leaves = scene.image();
        scene.reader(Reader::SwayingCoverage, leaves, true);
        scene.settle();
        let turns = FRAMES + (cascades - 1) * FRAMES / interval;
        // The leaves draw their tiles in every frame, as they always did.
        assert_eq!(scene.draws(), (turns, FRAMES), "{path}: {demo}");
    }
}

#[test]
fn the_demos_far_cascades_keep_to_their_turns() {
    on_both_paths!(demo_suns);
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

/// Every reader of a texture, and whether the texture shapes its caster.
const READERS: [(Reader, bool); 6] = [
    (Reader::Heights, true),
    (Reader::Mask, true),
    (Reader::Coverage, true),
    (Reader::StillCoverage, true),
    (Reader::Color, false),
    (Reader::ColorOfDisplaced, false),
];

fn late_images<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for (reader, shapes) in READERS {
        for casts in [true, false] {
            let path = format!("{path}, {reader:?}, casts: {casts}");
            let redraws = usize::from(shapes && casts);
            let mut scene = Scene::new(renderer());
            let texture = scene.world.renderer.settings_mut().textures_mut();
            let texture = texture.create(map_desc(4)).unwrap();
            scene.read(reader, texture, casts);
            scene.settle();
            assert_eq!(scene.draws(), RESTS, "{path}: no image yet");
            let mut layer = None;
            for image in ["its first image", "a new image in its place"] {
                let textures = scene.world.renderer.settings_mut().textures_mut();
                textures.set_image(texture, 4, 4, 0).unwrap();
                scene.arrive();
                assert_eq!(scene.draws().1, redraws, "{path}: {image}");
                assert_eq!(scene.draws().1, 0, "{path}: {image}, later");
                let textures = scene.world.renderer.settings().textures();
                let ready = textures.ready_layer(texture);
                assert!(ready.is_some(), "{path}: {image} is up");
                assert_eq!(layer.unwrap_or(ready), ready, "{path}: the same layer");
                layer = Some(ready);
            }
        }
    }
}

#[test]
fn kept_shadows_follow_an_image_that_shapes_a_caster_alone() {
    on_both_paths!(late_images);
}

fn stopped_caster<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for reader in [Reader::Mask, Reader::Heights] {
        let mut scene = Scene::new(renderer());
        let texture = scene.image();
        let material = scene.read(reader, texture, true);
        scene.settle();
        scene.cast(scene.objects[0], false);
        assert_eq!(scene.step(true).1, scene.tiles, "{path}: new draw tables");
        let textures = scene.world.renderer.settings_mut().textures_mut();
        textures.set_image(texture, 4, 4, 0).unwrap();
        scene.arrive();
        assert_eq!(scene.draws().1, 0, "{path}: {reader:?}, a new image");
        scene.new_scale(material);
        assert_eq!(scene.draws().1, 0, "{path}: {reader:?}, a new scale");
    }
}

#[test]
fn kept_shadows_rest_beside_an_object_that_stopped_casting() {
    on_both_paths!(stopped_caster);
}

fn gone_image<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    let mask = scene.image();
    scene.read(Reader::Mask, mask, true);
    scene.settle();
    assert_eq!(scene.draws(), RESTS, "{path}: at rest");
    let textures = scene.world.renderer.settings_mut().textures_mut();
    textures.set_image(mask, 4, 4, 0).unwrap();
    // The surface draws without its mask until the image arrives.
    assert_eq!(scene.draws().1, 1, "{path}: the old image went");
    scene.arrive();
    assert_eq!(scene.draws().1, 1, "{path}: the new image came");
}

#[test]
fn kept_shadows_lose_the_holes_of_a_mask_that_waits_for_its_next_image() {
    on_both_paths!(gone_image);
}

/// The images of a scene that loads, by the last id that each of eight frames has. Images 1 to 5
/// shape casters, and image 6 colors one.
const ARRIVALS: [u32; FRAMES] = [0, 1, 1, 2, 4, 4, 5, 6];

/// What reads each image of that scene.
const LOADED: [Reader; 6] = [
    Reader::Mask,
    Reader::Mask,
    Reader::Coverage,
    Reader::Mask,
    Reader::Heights,
    Reader::Color,
];

fn load<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    for reader in LOADED {
        let texture = scene.image();
        scene.reader(reader, texture, true);
    }
    scene.tiles = scene.step(true).1;
    for _ in 0..3 {
        scene.step(false);
    }
    assert_eq!(scene.draws(), RESTS, "{path}: before the images");
    let mut last = 0;
    let mut waits = false;
    for (frame, images) in ARRIVALS.into_iter().enumerate() {
        if images > last {
            scene.arrive_to(images);
        }
        let (cascades, tiles) = scene.step(false);
        let every = (CASCADES, scene.tiles);
        if waits {
            assert_eq!((cascades, tiles), every, "{path}: frame {frame}");
        } else {
            assert!(cascades < CASCADES, "{path}: frame {frame}");
            assert_eq!(tiles, 0, "{path}: frame {frame}");
        }
        // The frame that uploads a caster's image draws the kept shadows without it.
        waits = images > last && images < 6;
        last = images;
    }
    assert_eq!(scene.draws(), RESTS, "{path}: after the images");
}

#[test]
fn a_loading_scene_draws_its_kept_shadows_once_for_each_frame_that_brings_a_mask() {
    on_both_paths!(load);
}

fn new_scale<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    let displaced = |scene: &mut Scene<B>, casts| {
        let heights = scene.image();
        scene.read(Reader::Heights, heights, casts)
    };
    let casts = displaced(&mut scene, true);
    let lies = displaced(&mut scene, false);
    let last = displaced(&mut scene, true);
    scene.settle();
    for (material, redraws) in [(casts, 1), (lies, 0), (last, 1), (lies, 0)] {
        scene.new_scale(material);
        assert_eq!(scene.draws().1, redraws, "{path}: material {material}");
    }
    let mut each_frame = |material, redraws| {
        for _ in 0..FRAMES {
            scene.new_scale(material);
            let (cascades, tiles) = scene.step(false);
            assert_eq!(tiles > 0, redraws, "{path}: material {material}");
            assert_eq!(cascades == CASCADES, redraws, "{path}: material {material}");
        }
    };
    each_frame(casts, true);
    each_frame(lies, false);
}

#[test]
fn kept_shadows_follow_the_scale_of_a_material_that_casts_alone() {
    on_both_paths!(new_scale);
}

fn first_displaced_caster<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    scene.settle();
    let far_draws = |scene: &mut Scene<B>, change: bool| {
        // Past the turns of the far cascades, which the last draws may have moved on.
        while scene.step(false).0 != 1 {}
        if change {
            let heights = image_of(scene.world.renderer.settings_mut().textures_mut());
            let material = scene.read(Reader::Heights, heights, true);
            scene.new_scale(material);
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

/// The slot of the normal map, whose transform a displacement map shares.
const NORMAL: usize = MapSlot::Normal as usize;

/// A value of a material that a page may set.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Value {
    Opacity,
    Cutoff,
    UvU,
    UvV,
    HeightUvU,
    HeightUvV,
    Color,
    Roughness,
    /// A uniform that a custom material's WGSL declares.
    Own,
    /// The scale of a displacement map.
    Scale,
    /// What a displacement map adds to its heights.
    Bias,
}

/// The values that every material has.
const ROW_VALUES: [Value; 8] = [
    Value::Opacity,
    Value::Cutoff,
    Value::UvU,
    Value::UvV,
    Value::HeightUvU,
    Value::HeightUvV,
    Value::Color,
    Value::Roughness,
];

/// A caster of a value's test: its name, its shading and features, and the values that shape it.
/// The casters of [`Reader`] come with a texture.
type Shaped = (&'static str, Caster, &'static [Value]);

/// How a test makes a caster.
#[derive(Clone, Copy)]
enum Caster {
    Reads(Reader),
    Plain(Shading, u32),
}

/// Every value that the WGSL of a custom material may cut its shape by.
const EVERY: [Value; 9] = [
    Value::Opacity,
    Value::Cutoff,
    Value::UvU,
    Value::UvV,
    Value::HeightUvU,
    Value::HeightUvV,
    Value::Color,
    Value::Roughness,
    Value::Own,
];

fn values<B: Path>(renderer: impl Fn() -> B, path: &str) {
    use Value::*;
    let mask = feature::ALPHA_MASK;
    let casters: [Shaped; 10] = [
        (
            "a mask with a map",
            Caster::Reads(Reader::Mask),
            &[Opacity, Cutoff, UvU, UvV],
        ),
        (
            "a mask without a map",
            Caster::Plain(Shading::Lit, mask),
            &[Opacity, Cutoff],
        ),
        (
            "a hashed mask",
            Caster::Plain(Shading::Lit, mask | feature::ALPHA_HASH),
            &[Opacity],
        ),
        (
            "a displaced surface",
            Caster::Reads(Reader::Heights),
            &[HeightUvU, HeightUvV, Scale, Bias],
        ),
        ("an opaque surface", Caster::Reads(Reader::Color), &[]),
        ("a coverage", Caster::Reads(Reader::Coverage), &EVERY),
        (
            "a coverage without textures",
            Caster::Plain(custom(0, false), CUTS),
            &EVERY,
        ),
        (
            "a still coverage",
            Caster::Reads(Reader::StillCoverage),
            &EVERY,
        ),
        (
            "a still coverage that sways",
            Caster::Plain(
                custom(0, false),
                CUTS | feature::STILL_CASTER | feature::MOVING_VERTICES,
            ),
            &EVERY,
        ),
        (
            "a still offset",
            Caster::Plain(
                custom(0, false),
                feature::STILL_CASTER | feature::MOVING_VERTICES,
            ),
            &[Own],
        ),
    ];
    for (name, caster, shapes) in casters {
        let mut scene = Scene::new(renderer());
        let material = match caster {
            Caster::Reads(reader) => {
                let image = scene.image();
                scene.reader(reader, image, true)
            }
            Caster::Plain(shading, features) => scene.plain(shading, features),
        };
        scene.settle();
        assert_eq!(scene.draws(), RESTS, "{path}: {name} at rest");
        let own: &[Value] = match caster {
            Caster::Reads(Reader::Coverage | Reader::StillCoverage) => &[Own],
            Caster::Plain(Shading::Custom(_), _) => &[Own],
            _ => &[Scale, Bias],
        };
        for &value in ROW_VALUES.iter().chain(own) {
            let path = format!("{path}: {name}, a new {value:?}");
            scene.value(material, value, 0.25);
            if shapes.contains(&value) {
                let every = (CASCADES, scene.tiles);
                assert_eq!(scene.step(false), every, "{path}");
                assert_eq!(scene.draws().1, 0, "{path}, later");
            } else {
                assert_eq!(scene.draws(), RESTS, "{path}");
            }
            for _ in 0..FRAMES {
                // A sketch that gives the same value in each frame changes nothing.
                scene.value(material, value, 0.25);
                assert_eq!(scene.step(false).1, 0, "{path}, the same again");
            }
        }
    }
}

#[test]
fn kept_shadows_follow_the_values_that_shape_a_caster_alone() {
    on_both_paths!(values);
}

fn swaying_value<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    let image = scene.image();
    let material = scene.reader(Reader::SwayingCoverage, image, true);
    scene.settle();
    // Its tiles draw in every frame. The far cascades follow its speed, which is 0.
    assert_eq!(scene.draws(), (TURNS, FRAMES), "{path}: at rest");
    let mut cascades = 0;
    for frame in 0..FRAMES {
        scene.value(material, Value::Own, 1.0 + frame as f32);
        cascades += scene.step(false).0;
    }
    assert_eq!(cascades, TURNS, "{path}: a new value in each frame");
}

#[test]
fn a_new_value_of_a_swaying_material_leaves_the_far_cascades_to_their_turns() {
    on_both_paths!(swaying_value);
}

fn value_beside<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    // Within the sun's far cascades, and out of the lamps' ranges and the hero's box.
    let far = scene.plain(Shading::Lit, feature::ALPHA_MASK);
    let object = scene.objects[0];
    let at = [0.0, 0.0, -14.0];
    scene.world.scene.set_position(object, at).unwrap();
    scene.world.scene.set_local_radius(object, 1.0).unwrap();
    let hidden = scene.plain(Shading::Lit, feature::ALPHA_MASK);
    scene.cast(scene.objects[1], false);
    scene.settle();
    scene.value(far, Value::Opacity, 0.25);
    let (cascades, tiles) = scene.draws();
    assert!(cascades > TURNS, "{path}: a cascade that holds it draws");
    assert_eq!(tiles, 0, "{path}: no tile holds it");
    scene.value(hidden, Value::Opacity, 0.25);
    assert_eq!(scene.draws(), RESTS, "{path}: it casts no shadow");
}

#[test]
fn a_new_value_draws_only_the_shadow_maps_that_hold_its_casters() {
    on_both_paths!(value_beside);
}

/// A quarter turn about the vertical axis.
const TURN: [f32; 4] = [0.0, FRAC_1_SQRT_2, 0.0, FRAC_1_SQRT_2];

/// Gives every row of a batch the four floats `to` in `of`.
fn fill(of: &mut [f32], to: [f32; 4]) {
    for row in of.as_chunks_mut::<4>().0 {
        *row = to;
    }
}

fn batch_rows<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let solid = Caster::Reads(Reader::Color);
    let cuts = Caster::Plain(custom(0, true), CUTS);
    let still = CUTS | feature::STILL_CASTER | feature::MOVING_VERTICES;
    let still = Caster::Plain(custom(0, true), still);
    for (name, caster, by_values) in [
        ("solid", solid, false),
        ("cut by its values", cuts, true),
        ("still", still, true),
    ] {
        for (dynamic, count) in [(false, 3), (true, 3), (true, 200)] {
            let mut scene = Scene::new(renderer());
            match caster {
                Caster::Reads(reader) => {
                    let image = scene.image();
                    scene.reader(reader, image, false);
                }
                Caster::Plain(shading, features) => {
                    scene.plain(shading, features);
                    scene.cast(scene.objects[0], false);
                }
            }
            let object = scene.objects[0];
            let batch = scene.batch(object, count, dynamic);
            scene.settle();
            let path = format!("{path}: {count} {name} rows, dynamic: {dynamic}");
            assert_eq!(scene.draws(), RESTS, "{path}, at rest");
            let mut check = |what: &str, follows: bool, change: &dyn Fn(&mut InstanceBatch)| {
                scene.change(batch, change);
                assert_eq!(scene.draws().1, usize::from(follows), "{path}, {what}");
                scene.change(batch, change);
                assert_eq!(scene.draws().1, 0, "{path}, {what} again");
            };
            check("a turn in place", true, &|rows| {
                fill(rows.rotations_mut(), TURN);
            });
            // The last row alone, past the first block of rows.
            check("one row's turn", true, &|rows| {
                let last = rows.active_count() as usize - 1;
                rows.rotations_mut()[last * 4..][..4].copy_from_slice(&[0.0, 0.0, 0.0, 1.0]);
            });
            check("new colors", by_values, &|rows| {
                fill(rows.colors_mut(), [0.5; 4]);
            });
            check("new values", by_values, &|rows| {
                fill(rows.values_mut(), [0.5; 4]);
            });
            // New vertices of the mesh, where the rows stand.
            scene.new_vertices(scene.mesh_of(object), 0.5);
            assert_eq!(scene.draws().1, 1, "{path}, new vertices");
        }
    }
}

#[test]
fn kept_tiles_follow_the_rows_of_a_batch_that_change_in_place() {
    on_both_paths!(batch_rows);
}

/// Puts every row of a batch at `x`.
fn place(x: f32) -> impl Fn(&mut InstanceBatch) {
    move |rows| {
        for at in rows.positions_mut().as_chunks_mut::<3>().0 {
            at[0] = x;
        }
    }
}

fn rows_away<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    scene.object(Shading::Lit, 0, false);
    let object = scene.objects[0];
    let batch = scene.batch(object, 2, false);
    scene.settle();
    // The rows leave for a cell of their own, and their shadows go with them.
    scene.change(batch, place(5000.0));
    assert_eq!(scene.draws().1, 1, "{path}: the rows leave");
    scene.change(batch, |rows| fill(rows.rotations_mut(), TURN));
    assert_eq!(scene.draws().1, 0, "{path}: they turn out of reach");
    scene.new_vertices(scene.mesh_of(object), 0.5);
    assert_eq!(scene.draws().1, 0, "{path}: new vertices out of reach");
    scene.change(batch, place(9000.0));
    assert_eq!(scene.draws().1, 0, "{path}: they change cells out of reach");
    scene.change(batch, place(0.0));
    assert_eq!(scene.draws().1, 1, "{path}: the rows come back");
    // The first of two rows comes from another cell than the row that leaves the lamps.
    scene.change(batch, |rows| rows.positions_mut()[0] = 20_000.0);
    scene.draws();
    scene.change(batch, place(5000.0));
    assert_eq!(scene.draws().1, 1, "{path}: rows leave two cells");
    // Every row comes from a cell of its own, which are more than a batch records.
    let many = scene.batch(object, 40, false);
    scene.change(many, |rows| {
        for (row, at) in rows
            .positions_mut()
            .as_chunks_mut::<3>()
            .0
            .iter_mut()
            .enumerate()
        {
            at[0] = (39 - row) as f32 * 2000.0;
        }
    });
    scene.step(true);
    assert_eq!(scene.draws().1, 0, "{path}: rows in many cells");
    scene.change(many, place(90_000.0));
    assert_eq!(scene.draws().1, 1, "{path}: rows leave many cells");
}

#[test]
fn kept_tiles_follow_rows_that_leave_their_cell_and_rest_beside_rows_out_of_reach() {
    on_both_paths!(rows_away);
}

fn whole_cells<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for dynamic in [false, true] {
        let mut scene = Scene::new(renderer());
        scene.object(Shading::Lit, 0, false);
        let batch = scene.batch(scene.objects[0], 2, dynamic);
        scene.settle();
        // A cell is 1,024 meters wide, so a row has the same place in each cell but for the last.
        for to in [1024.0, 2048.0, -1024.0, 1030.0] {
            let path = format!("{path}: rows {to} meters away, dynamic: {dynamic}");
            scene.change(batch, place(to));
            assert_eq!(scene.draws().1, 1, "{path}: they leave");
            scene.change(batch, place(to));
            assert_eq!(scene.draws().1, 0, "{path}: they stay");
            scene.change(batch, place(0.0));
            assert_eq!(scene.draws().1, 1, "{path}: they come back");
            let mut origin = |x: f64| {
                let rows = scene.world.batches.get_mut(batch).unwrap();
                rows.set_origin([x, 0.0, 0.0]);
                scene.draws().1
            };
            assert_eq!(origin(f64::from(to)), 1, "{path}: the origin leaves");
            assert_eq!(origin(0.0), 1, "{path}: the origin comes back");
        }
        // The last row alone, past the first block of rows.
        let many = scene.batch(scene.objects[0], 200, dynamic);
        scene.step(true);
        scene.draws();
        for x in [2048.0, 0.0] {
            scene.change(many, |rows| rows.positions_mut()[199 * 3] = x);
            assert_eq!(scene.draws().1, 1, "{path}: the last row goes to {x}");
        }
    }
    let mut scene = Scene::new(renderer());
    scene.object(Shading::Lit, 0, true);
    scene.settle();
    for x in [1024.0, 2048.0, 0.0] {
        let object = scene.objects[0];
        let at = [x, 0.0, 1.0];
        scene.world.scene.set_position(object, at).unwrap();
        let drawn = usize::from(x < 2000.0);
        assert_eq!(scene.draws().1, drawn, "{path}: an object goes to {x}");
    }
}

#[test]
fn kept_tiles_follow_rows_that_move_by_whole_cells() {
    on_both_paths!(whole_cells);
}

fn far_cascades_and_cells<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let places = [1024.0, 2048.0, -1024.0, 1030.0, 1324.0];
    let scene = || {
        let mut scene = Scene::with(renderer(), CASCADES, FRAMES, true);
        scene.object(Shading::Lit, 0, false);
        scene
    };
    // Only one far cascade has its turn in a frame, so a frame that draws all follows a caster.
    let mut one = scene();
    let object = one.objects[0];
    one.cast(object, true);
    let command = |scene: &mut Scene<B>, command: Command| {
        let world = &mut scene.world;
        world.scene.apply_commands(&[command], world.frame).unwrap();
    };
    command(&mut one, Command::set_dynamic(object, true));
    one.settle();
    assert_eq!(one.draws(), RESTS, "{path}: the object rests");
    for to in places {
        for x in [to, 0.0] {
            let path = format!("{path}: the object goes to {x} from {}", to - x);
            let at = [x, 0.0, 1.0];
            one.world.scene.set_position(object, at).unwrap();
            assert_eq!(one.step(false).0, CASCADES, "{path}");
            assert_eq!(one.draws(), RESTS, "{path}: it rests there");
        }
    }
    for (x, shown) in [(1024.0, false), (0.0, true)] {
        let at = [x, 0.0, 1.0];
        one.world.scene.set_position(object, at).unwrap();
        command(&mut one, Command::set_visible(object, shown));
        assert_eq!(one.step(false).0, CASCADES, "{path}: shown: {shown}");
    }
    // It left no shadow while it was hidden, so it draws nothing where no cascade reaches.
    command(&mut one, Command::set_visible(object, false));
    one.draws();
    let away = [51_200.0, 0.0, 1.0];
    one.world.scene.set_position(object, away).unwrap();
    command(&mut one, Command::set_visible(object, true));
    assert_eq!(one.draws(), RESTS, "{path}: it shows out of reach");
    let mut rows = scene();
    let batch = rows.batch(rows.objects[0], 2, true);
    rows.settle();
    for to in places {
        for x in [to, 0.0] {
            let path = format!("{path}: rows go to {x} from {}", to - x);
            rows.change(batch, place(x));
            assert_eq!(rows.step(false).0, CASCADES, "{path}");
            assert_eq!(rows.draws(), RESTS, "{path}: they rest there");
        }
    }
    rows.change(batch, place(51_200.0));
    rows.draws();
    for x in [52_224.0, 53_000.0] {
        rows.change(batch, place(x));
        assert_eq!(rows.draws(), RESTS, "{path}: rows out of reach go to {x}");
    }
}

#[test]
fn far_cascades_follow_casters_that_jump_into_another_cell_in_the_same_frame() {
    on_both_paths!(far_cascades_and_cells);
}

fn cells_out_of_reach<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for dynamic in [false, true] {
        let mut scene = Scene::new(renderer());
        scene.object(Shading::Lit, 0, false);
        let batch = scene.batch(scene.objects[0], 200, dynamic);
        scene.change(batch, place(5000.0));
        scene.settle();
        for frame in 0..FRAMES {
            scene.change(batch, place([9000.0, 5000.0][frame % 2]));
            let tiles = scene.step(false).1;
            assert_eq!(tiles, 0, "{path}: frame {frame}, dynamic: {dynamic}");
        }
        scene.change(batch, place(0.0));
        assert_eq!(scene.draws().1, 1, "{path}: they come to the lamps");
    }
}

#[test]
fn kept_tiles_rest_beside_many_rows_that_change_cells_out_of_reach() {
    on_both_paths!(cells_out_of_reach);
}

fn second_range<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    scene.object(Shading::Lit, 0, false);
    let batch = scene.batch(scene.objects[0], 10, false);
    scene.change(batch, |rows| rows.positions_mut()[0] = 20_000.0);
    scene.settle();
    scene.draws();
    // Two rows change with rows between them that do not, and the second alone is in reach.
    let rows = scene.world.batches.get_mut(batch).unwrap();
    for row in [0, 9] {
        rows.rotations_mut()[row * 4..][..4].copy_from_slice(&TURN);
        rows.mark_dirty(row as u32, 1).unwrap();
    }
    assert_eq!(scene.draws().1, 1, "{path}");
}

#[test]
fn every_part_of_a_batch_that_changed_counts() {
    on_both_paths!(second_range);
}

/// A scene whose first object draws an opaque surface near by, and one far level for each material
/// of `far`; or with `rows` a batch of that mesh. Returns the scene, the far materials' ids in the
/// table, the far meshes' engine ids and the batch.
fn with_levels<B: Path>(
    renderer: B,
    far: &[(Shading, u32)],
    rows: bool,
) -> (Scene<B>, Vec<u32>, Vec<u32>, Option<Handle>) {
    let mut scene = Scene::new(renderer);
    scene.plain(Shading::Lit, 0);
    let object = scene.objects[0];
    let mut materials = Vec::new();
    for &(shading, features) in far {
        materials.push(scene.plain(shading, features));
        scene.cast(*scene.objects.last().unwrap(), false);
    }
    let near = scene.mesh_of(object);
    let settings = scene.world.renderer.settings_mut();
    let meshes = settings.meshes_mut();
    let ids: Vec<u32> = materials.iter().map(|id| id + 1).collect();
    let far: Vec<u32> = ids
        .iter()
        .map(|_| meshes.add(&grid(1, 1)).unwrap() + 1)
        .collect();
    let errors: Vec<f32> = (1..=far.len()).map(|level| level as f32 * 0.1).collect();
    let switches = vec![Switch::Error; far.len()];
    settings
        .set_mesh_levels(near, &far, &errors, &switches, &ids, 0)
        .unwrap();
    let batch = rows.then(|| {
        scene.cast(object, false);
        scene.batch(object, 3, false)
    });
    scene.settle();
    (scene, materials, far, batch)
}

fn levels<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mask = (Shading::Lit, feature::ALPHA_MASK);
    for rows in [false, true] {
        let path = format!("{path}: far levels, a batch: {rows}");
        let far = [mask, mask, mask];
        let (mut scene, masks, meshes, _) = with_levels(renderer(), &far, rows);
        assert_eq!(scene.draws(), RESTS, "{path}: at rest");
        for id in masks {
            scene.value(id, Value::Opacity, 0.25);
            assert_eq!(scene.draws().1, 1, "{path}: a new opacity of {id}");
        }
        for mesh in meshes {
            scene.new_vertices(mesh, 0.4);
            // The first update of a mesh changes the structure, as a page's does.
            scene.step(true);
            assert_eq!(scene.draws().1, 0, "{path}: it rests");
            scene.new_vertices(mesh, 0.8);
            assert_eq!(scene.draws().1, 1, "{path}: new vertices of {mesh}");
        }

        let cuts = (custom(0, true), CUTS);
        let (mut scene, far, _, batch) = with_levels(renderer(), &[cuts], rows);
        scene.value(far[0], Value::Own, 0.75);
        assert_eq!(scene.draws().1, 1, "{path}: a new uniform");
        if let Some(batch) = batch {
            scene.change(batch, |rows| fill(rows.values_mut(), [0.5; 4]));
            assert_eq!(scene.draws().1, 1, "{path}: new values of its rows");
        }

        let sways = (custom(0, false), CUTS | feature::MOVING_VERTICES);
        let far = [(Shading::Lit, 0), sways];
        let (mut scene, ..) = with_levels(renderer(), &far, rows);
        assert_eq!(scene.draws().1, FRAMES, "{path}: the last one sways");
        let still = (sways.0, sways.1 | feature::STILL_CASTER);
        let (mut scene, ..) = with_levels(renderer(), &[still], rows);
        assert_eq!(scene.draws(), RESTS, "{path}: its casters hold still");
    }
}

#[test]
fn kept_shadows_follow_the_materials_and_the_vertices_of_every_level() {
    on_both_paths!(levels);
}

fn joined_values<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    let image = scene.image();
    let mask = scene.reader(Reader::Mask, image, true);
    let cuts = scene.plain(custom(0, false), CUTS);
    scene.settle();
    // Two values in one frame, of which one shapes the caster, in both orders.
    scene.value(mask, Value::Opacity, 0.25);
    scene.value(mask, Value::Roughness, 0.25);
    assert_eq!(scene.draws().1, 1, "{path}: opacity, then roughness");
    scene.value(mask, Value::Roughness, 0.5);
    scene.value(mask, Value::Opacity, 0.5);
    assert_eq!(scene.draws().1, 1, "{path}: roughness, then opacity");
    // The last float of a value alone.
    for (shift, own) in [(0.0, 0.25), (0.5, 0.25), (0.5, 0.5)] {
        let materials = scene.world.renderer.settings_mut().materials_mut();
        let uv = [1.0, 0.0, shift];
        materials.set(mask, param::UV_U, &uv).unwrap();
        materials.set_values(cuts, 4, &[0.25, own]).unwrap();
        let drawn = scene.draws().1;
        assert_eq!(drawn, 1, "{path}: a shift of {shift}, a value of {own}");
    }
}

#[test]
fn every_value_and_every_float_of_a_frame_counts() {
    on_both_paths!(joined_values);
}

fn without_a_sun<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    let mask = scene.plain(Shading::Lit, feature::ALPHA_MASK);
    scene.settle();
    let table = scene.world.light_table.as_ref().unwrap();
    let sun = (0..8).find(|&light| table.kind(light) == kind::DIRECTIONAL);
    let sun = table.object(sun.unwrap()).unwrap();
    scene.cast(sun, false);
    scene.tiles = scene.step(true).1;
    assert_eq!(scene.draws(), (0, 0), "{path}: at rest");
    scene.value(mask, Value::Opacity, 0.25);
    assert_eq!(scene.draws(), (0, 1), "{path}: a new opacity");
}

#[test]
fn kept_tiles_follow_a_value_while_no_sun_casts() {
    on_both_paths!(without_a_sun);
}

fn before_a_rest<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    let mask = scene.plain(Shading::Lit, feature::ALPHA_MASK);
    scene.plain(custom(0, true), CUTS);
    let rows = scene.objects[1];
    scene.cast(rows, false);
    let batch = scene.batch(rows, 3, false);
    scene.settle();
    let mesh = scene.mesh_of(rows);
    scene.new_vertices(mesh, 0.4);
    scene.step(true);
    scene.draws();
    for what in ["a turn", "a cell", "values", "vertices", "an opacity"] {
        match what {
            "a turn" => scene.change(batch, |rows| fill(rows.rotations_mut(), TURN)),
            "a cell" => scene.change(batch, place(2048.0)),
            "values" => {
                scene.change(batch, place(0.0));
                scene.draws();
                scene.change(batch, |rows| fill(rows.values_mut(), [0.5; 4]));
            }
            "vertices" => scene.new_vertices(mesh, 0.9),
            _ => scene.value(mask, Value::Opacity, 0.25),
        }
        // Two frames that load and draw nothing.
        scene.world.draws = false;
        scene.step(false);
        scene.step(false);
        scene.world.draws = true;
        assert_eq!(scene.draws().1, 1, "{path}: {what}");
    }
}

#[test]
fn kept_tiles_follow_what_changed_in_a_frame_that_only_loads() {
    on_both_paths!(before_a_rest);
}

fn last_row<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for near in [0, 2, 4] {
        let mut scene = Scene::new(renderer());
        let mask = scene.plain(Shading::Lit, feature::ALPHA_MASK);
        scene.cast(scene.objects[0], false);
        let batch = scene.batch(scene.objects[0], 5, false);
        scene.change(batch, |rows| {
            for (row, at) in rows
                .positions_mut()
                .as_chunks_mut::<3>()
                .0
                .iter_mut()
                .enumerate()
            {
                at[0] = if row == near { 0.0 } else { 5000.0 };
            }
        });
        scene.settle();
        assert_eq!(scene.draws(), RESTS, "{path}: at rest");
        scene.value(mask, Value::Opacity, 0.25);
        let every = (CASCADES, scene.tiles);
        assert_eq!(scene.step(false), every, "{path}: row {near} alone is near");
    }
}

#[test]
fn every_row_of_a_batch_counts_for_the_shadow_maps_that_hold_it_alone() {
    on_both_paths!(last_row);
}

fn joins<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    // The first caster of the material stands out of reach, and its new value lists it.
    let mask = scene.plain(Shading::Lit, feature::ALPHA_MASK);
    let world = &mut scene.world;
    let first = scene.objects[0];
    let away = [5000.0, 0.0, 1.0];
    world.scene.set_position(first, away).unwrap();
    scene.settle();
    scene.value(mask, Value::Opacity, 0.75);
    assert_eq!(scene.draws(), RESTS, "{path}: out of reach");
    // Past the turns of the far cascades.
    while scene.step(false).0 != 1 {}
    // Another caster takes the material in the frame that changes the value again.
    scene.object(Shading::Lit, 0, true);
    let world = &mut scene.world;
    let joins = [Command::set_material(scene.objects[1], mask + 1)];
    world.scene.apply_commands(&joins, world.frame).unwrap();
    scene.value(mask, Value::Opacity, 0.25);
    assert_eq!(scene.step(true).0, CASCADES, "{path}: it joins");
}

#[test]
fn every_cascade_draws_when_a_caster_takes_a_material_as_its_value_changes() {
    on_both_paths!(joins);
}

fn needless<B: Path>(renderer: impl Fn() -> B, path: &str) {
    // A swaying material keeps to its own rule beside a pass that it reads.
    let mut scene = Scene::new(renderer());
    let (_, texture) = scene.simulate(ODD);
    scene.reader(Reader::SwayingCoverage, texture, true);
    scene.settle();
    assert_eq!(scene.draws(), (TURNS, FRAMES), "{path}: it reads a pass");

    // A batch that casts nothing shares the material of a caster out of reach.
    let mut scene = Scene::new(renderer());
    let mask = scene.plain(Shading::Lit, feature::ALPHA_MASK);
    let object = scene.objects[0];
    let away = [5000.0, 0.0, 1.0];
    scene.world.scene.set_position(object, away).unwrap();
    let batch = scene.batch(object, 2, false);
    let rows = scene.world.batches.get_mut(batch).unwrap();
    rows.set_shadows(0);
    scene.settle();
    scene.value(mask, Value::Opacity, 0.25);
    assert_eq!(scene.draws(), RESTS, "{path}: the batch casts nothing");

    // A caster whose whole shadow covers less than a texel of each far cascade.
    let mut scene = Scene::new(renderer());
    let mask = scene.plain(Shading::Lit, feature::ALPHA_MASK);
    let object = scene.objects[0];
    let at = [0.0, 0.0, -14.0];
    scene.world.scene.set_position(object, at).unwrap();
    scene.world.scene.set_local_radius(object, 0.001).unwrap();
    scene.settle();
    scene.value(mask, Value::Opacity, 0.25);
    assert_eq!(scene.draws(), RESTS, "{path}: a tiny caster");
}

#[test]
fn kept_shadows_rest_beside_changes_that_no_shadow_shows() {
    on_both_paths!(needless);
}

/// Runs `test` with a builder of each path, and with the WebGPU builder that culls on the CPU and
/// draws its instance counts directly.
macro_rules! on_every_path {
    ($test:ident) => {
        on_both_paths!($test);
        let config = RendererConfig {
            direct_draws: true,
            ..Default::default()
        };
        $test(|| GpuDrivenRenderer::new(config), "direct WebGPU");
    };
}

/// What casts within a draw range.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Ranged {
    Object,
    /// A batch whose rows share the batch's range.
    Batch,
    /// The last row of a batch whose other rows draw at every distance.
    LastRow,
}

impl<B: Path> Scene<B> {
    /// Adds a caster at the scene's middle that draws from `start` to `end` meters from the camera,
    /// and returns its batch, or `None` for an object.
    fn ranged(&mut self, who: Ranged, start: f32, end: f32) -> Option<Handle> {
        self.object(Shading::Lit, 0, who == Ranged::Object);
        let object = self.objects[0];
        if who == Ranged::Object {
            let world = &mut self.world;
            world.scene.set_position(object, [0.0; 3]).unwrap();
            let range = [Command::set_draw_range(object, start, end)];
            world.scene.apply_commands(&range, world.frame).unwrap();
            return None;
        }
        let batch = self.batch(object, 200, false);
        self.change(batch, |rows| {
            if who == Ranged::Batch {
                rows.set_draw_range(start, end);
            } else {
                rows.try_row_ranges_mut().unwrap()[398..].copy_from_slice(&[start, end]);
            }
        });
        Some(batch)
    }

    /// Puts the camera `z` meters from the scene's middle and records the next frame. Returns the
    /// tiles that it draws.
    fn look_from(&mut self, z: f32) -> usize {
        let world = &mut self.world;
        world
            .scene
            .set_position(world.camera, [0.0, 0.0, z])
            .unwrap();
        self.step(false).1
    }
}

fn crossing<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for who in [Ranged::Object, Ranged::Batch, Ranged::LastRow] {
        // The camera starts 20 meters from the middle, 12 from the caster's nearest point.
        for (start, end, within, out) in [
            (0.0, 14.0, 21.5, [22.5, 24.0]),
            (10.0, f32::INFINITY, 18.5, [17.5, 16.5]),
            (10.0, 14.0, 21.0, [22.5, 17.5]),
        ] {
            let path = format!("{path}: {who:?} from {start} to {end}");
            let mut scene = Scene::new(renderer());
            scene.ranged(who, start, end);
            scene.settle();
            assert_eq!(scene.draws(), RESTS, "{path}: at rest");
            let every = scene.tiles;
            for step in 1..=4 {
                let z = 20.0 + (within - 20.0) * step as f32 / 4.0;
                assert_eq!(scene.look_from(z), 0, "{path}: {z} is in the range");
            }
            for round in 0..3 {
                let path = format!("{path}, round {round}");
                assert_eq!(scene.look_from(out[0]), every, "{path}: it leaves");
                assert_eq!(scene.draws(), RESTS, "{path}: it left");
                // The third range has the camera jump past both edges at once.
                assert_eq!(scene.look_from(out[1]), 0, "{path}: farther out");
                assert_eq!(scene.look_from(within), every, "{path}: it is back");
                assert_eq!(scene.draws(), RESTS, "{path}: it stays");
            }
        }
    }
}

#[test]
fn kept_tiles_follow_a_caster_that_crosses_its_draw_range_as_the_camera_moves() {
    on_every_path!(crossing);
}

fn crossing_unseen<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for place in NOWHERE {
        let mut scene = Scene::new(renderer());
        let batch = scene.ranged(Ranged::LastRow, 0.0, 14.0).unwrap();
        scene.change(batch, |rows| match place {
            "hidden" => rows.set_active_count(199).unwrap(),
            // It crosses its edge between 21 and 22.5 as the row at the middle does.
            "out of reach" => {
                rows.positions_mut()[199 * 3 + 2] = -5000.0;
                rows.try_row_ranges_mut().unwrap()[399] = 5014.0;
            }
            _ => rows.set_layers(2),
        });
        scene.settle();
        for z in [22.5, 21.0, 24.0, 20.0] {
            assert_eq!(scene.look_from(z), 0, "{path}: {place}, from {z}");
        }
        if place == "hidden" {
            scene.change(batch, |rows| rows.set_active_count(200).unwrap());
            assert_eq!(scene.draws().1, 1, "{path}: it shows");
            let every = scene.tiles;
            assert_eq!(scene.look_from(22.5), every, "{path}: it is followed");
        }
    }
}

#[test]
fn kept_tiles_rest_beside_a_crossing_that_no_light_shows() {
    on_every_path!(crossing_unseen);
}

fn moves_and_crosses<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for who in [Ranged::Object, Ranged::LastRow] {
        let path = format!("{path}: {who:?}");
        let mut scene = Scene::new(renderer());
        let batch = scene.ranged(who, 0.0, 14.0);
        scene.settle();
        let every = scene.tiles;
        let place = |scene: &mut Scene<B>, z: f32| match batch {
            Some(batch) => scene.change(batch, |rows| rows.positions_mut()[199 * 3 + 2] = z),
            None => {
                let world = &mut scene.world;
                let object = scene.objects[0];
                world.scene.set_position(object, [0.0, 0.0, z]).unwrap();
            }
        };
        // It moves, and rests within its range: one draw.
        place(&mut scene, 1.0);
        assert_eq!(scene.draws().1, 1, "{path}: it moves");
        assert_eq!(scene.look_from(22.5), 0, "{path}: 13.5 from its new place");
        // The camera crosses its edge in the first frame that it rests.
        place(&mut scene, 0.0);
        assert_eq!(scene.look_from(21.5), every, "{path}: it moves back");
        assert_eq!(scene.look_from(22.5), every, "{path}: it leaves");
        assert_eq!(scene.draws().1, 0, "{path}: it left");
        // It moves in each frame, and then rests: no draw comes after its last move.
        for step in 0..4 {
            place(&mut scene, 1.0 - step as f32);
            assert_eq!(scene.look_from(22.5), every, "{path}: step {step}");
        }
        assert_eq!(scene.draws().1, 0, "{path}: it rests");
        // It stands 2 meters behind the middle, 12.5 from the camera and then 14.5.
        assert_eq!(scene.look_from(18.5), every, "{path}: it is back");
        assert_eq!(
            scene.look_from(20.5),
            every,
            "{path}: it leaves its new place"
        );
        // It had 2 meters to its edge and moves to half a meter from it, which the camera passes
        // before those 2 meters.
        place(&mut scene, 0.0);
        scene.look_from(20.0);
        scene.draws();
        place(&mut scene, -1.5);
        assert_eq!(scene.draws().1, 1, "{path}: it moves");
        assert_eq!(scene.look_from(21.0), every, "{path}: it leaves early");
        // A row that goes away by a whole cell and comes back is followed from where it is.
        let Some(batch) = batch else { continue };
        let go = |scene: &mut Scene<B>, to: [f32; 3]| {
            scene.change(batch, |rows| {
                rows.positions_mut()[199 * 3..].copy_from_slice(&to);
            });
            scene.draws().1
        };
        go(&mut scene, [0.0; 3]);
        scene.look_from(20.0);
        scene.draws();
        assert_eq!(go(&mut scene, [1024.0, 0.0, 0.0]), 1, "{path}: away");
        assert_eq!(scene.look_from(22.5), 0, "{path}: it is not there");
        assert_eq!(scene.look_from(20.0), 0, "{path}: it is not there");
        assert_eq!(go(&mut scene, [0.0; 3]), 1, "{path}: it is there again");
        assert_eq!(scene.look_from(22.5), every, "{path}: past its edge");
    }
}

#[test]
fn kept_tiles_follow_a_caster_that_crosses_its_range_from_where_it_moved_to() {
    on_every_path!(moves_and_crosses);
}

fn new_range<B: Path>(renderer: impl Fn() -> B, path: &str) {
    let mut scene = Scene::new(renderer());
    let batch = scene.ranged(Ranged::LastRow, 0.0, 14.0).unwrap();
    scene.settle();
    let every = scene.tiles;
    let take = |scene: &mut Scene<B>, start: f32, end: f32| {
        scene.change(batch, |rows| {
            rows.try_row_ranges_mut().unwrap()[398..].copy_from_slice(&[start, end]);
        });
        scene.step(false).1
    };
    // The row stands 12 meters from the camera.
    for (start, end, tiles) in [
        (0.0, 14.0, 0),
        (0.0, 13.0, 0),
        (0.0, 5.0, every),
        (0.0, 6.0, 0),
        (13.0, f32::INFINITY, 0),
        (10.0, f32::INFINITY, every),
        (0.0, f32::INFINITY, 0),
        (13.0, 14.0, every),
        (0.0, 14.0, every),
    ] {
        let path = format!("{path}: from {start} to {end}");
        assert_eq!(take(&mut scene, start, end), tiles, "{path}");
        assert_eq!(scene.draws(), RESTS, "{path}, later");
    }
    // The camera crosses the edges of the range that the row has now.
    assert_eq!(take(&mut scene, 0.0, 16.0), 0, "{path}: a wider range");
    assert_eq!(scene.look_from(22.5), 0, "{path}: past the old edge");
    assert_eq!(scene.look_from(24.5), every, "{path}: past the new edge");
}

#[test]
fn kept_tiles_follow_a_row_that_takes_another_draw_range() {
    on_every_path!(new_range);
}

#[test]
fn the_culling_shader_takes_a_marked_row_s_new_draw_range() {
    let mut scene = Scene::new(GpuDrivenRenderer::new(Default::default()));
    let batch = scene.ranged(Ranged::LastRow, 0.0, 14.0).unwrap();
    scene.settle();
    let mut writes = |end: f32| {
        scene.change(batch, |rows| {
            rows.try_row_ranges_mut().unwrap()[398..].copy_from_slice(&[0.0, end]);
        });
        let commands = scene.world.step(&mut scene.mock, false);
        let written = commands.iter().filter(|(op, _)| *op == Op::WriteTexture);
        written.count()
    };
    // The frame's other textures take the same writes in each frame, as the row 12 meters from the
    // camera stays in its range and draws no tile.
    let others = writes(14.0);
    assert_eq!(writes(13.0), others + 1, "a new range");
    assert_eq!(writes(13.0), others, "the same range again");
}

fn region<B: Path>(renderer: impl Fn() -> B, path: &str) {
    for beside in ["nothing", "a pass", "an image"] {
        let path = format!("{path}: a rectangle in four frames beside {beside}");
        let mut scene = Scene::new(renderer());
        let textures = scene.world.renderer.settings_mut().textures_mut();
        let mask = textures.create(map_desc(16)).unwrap();
        textures.set_data(mask, 16, 16).unwrap().0.fill(0);
        let material = scene.reader(Reader::Mask, mask, true);
        if beside == "a pass" {
            let (_, ripples) = scene.simulate(ODD);
            scene.reader(Reader::Color, ripples, false);
        }
        scene.settle();
        assert_eq!(scene.draws(), RESTS, "{path}: at rest");
        let layer = |scene: &Scene<B>| {
            let materials = scene.world.renderer.settings().materials();
            materials.rows(material..material + 1)[param::MAP_LAYERS]
        };
        let before = layer(&scene);
        let textures = scene.world.renderer.settings_mut().textures_mut();
        // Four rows of 16 texels of 4 bytes a frame.
        textures.set_budget(4 * 16 * 4);
        let words = textures.set_region(mask, 0, 0, 16, 16).unwrap();
        words.unwrap().fill(1);
        if beside == "an image" {
            // It goes first, and its upload changes the layers.
            let image = scene.image();
            let textures = scene.world.renderer.settings_mut().textures_mut();
            textures.set_priority(image, 1).unwrap();
            scene.arrive();
        }
        let mut drawn = 0;
        for frame in 0..FRAMES {
            drawn += usize::from(scene.step(false).1 > 0);
            assert_eq!(layer(&scene), before, "{path}: frame {frame}");
        }
        assert_eq!(drawn, 1, "{path}: the shadow follows its last rows");
    }
}

#[test]
fn a_mask_keeps_its_layer_while_a_rectangle_of_it_uploads_over_several_frames() {
    on_both_paths!(region);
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
