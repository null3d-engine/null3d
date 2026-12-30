//! The geometry memory limit on both frame builders: a mesh with levels of detail drops its finest
//! level, and its draws, its shadows and the raycasts that hit it follow, then all come back with
//! the room. The GPU's buffers stay within the limit, and a frame that changes nothing costs
//! nothing.

mod common;

use common::World;
use null3d_core::bvh::mesh::Triangles;
use null3d_core::bvh::query::{QueryScene, SceneQueries};
use null3d_core::bvh::top::WorldRay;
use null3d_core::handle::Handle;
use null3d_core::jobs::JobSystem;
use null3d_core::levels::Switch;
use null3d_core::lights::LightTable;
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{Op, buffer_usage};
use null3d_gpu::mock::MockBackend;
use null3d_render::arrays::{MeshArrays, from_arrays};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::FrameBuilder;
use null3d_render::geometry::Geometry;
use null3d_render::gpu_driven::GpuDrivenRenderer;
use null3d_render::materials::Shading;
use null3d_render::meshes::{FRAME_BYTES, FRAME_STEPS};
use null3d_render::morph::MorphTargets;
use null3d_render::shadow_tiles::TileSettings;

/// The layer that the mesh's object sits on, which nothing else in the test world uses.
const LAYER: u32 = 1 << 3;

/// The squares on each side of the mesh, an even number.
const SIDE: u32 = 32;

/// What each builder tells the tests.
trait Drawn: FrameBuilder {
    fn tiles_drawn(&self) -> usize;
}

impl Drawn for GpuDrivenRenderer {
    fn tiles_drawn(&self) -> usize {
        self.shadow_tiles().drawn()
    }
}

impl Drawn for CpuCulledRenderer {
    fn tiles_drawn(&self) -> usize {
        self.shadow_tiles().drawn()
    }
}

/// The triangles that join every `step`th vertex of the mesh.
fn squares(step: u32) -> Vec<u32> {
    grid_indices(SIDE, step)
}

/// The triangles that join every `step`th vertex of a grid of `side` squares each way.
fn grid_indices(side: u32, step: u32) -> Vec<u32> {
    let row = side + 1;
    let mut indices = Vec::new();
    for y in (0..side).step_by(step as usize) {
        for x in (0..side).step_by(step as usize) {
            let (a, b) = (y * row + x, (y + step) * row + x);
            indices.extend_from_slice(&[a, a + step, b, b, a + step, b + step]);
        }
    }
    indices
}

/// A square of 2 by 2 units facing +z whose odd vertices stand 0.5 above the others, so a level
/// that joins the even ones alone is flat at 0.
fn spikes() -> Geometry {
    let mut positions = Vec::new();
    for y in 0..=SIDE {
        for x in 0..=SIDE {
            let up = if x % 2 == 1 && y % 2 == 1 { 0.5 } else { 0.0 };
            positions.extend_from_slice(&[x as f32 / 16.0 - 1.0, y as f32 / 16.0 - 1.0, up]);
        }
    }
    let indices = squares(1);
    let arrays = MeshArrays {
        positions: (&positions[..]).into(),
        indices: Some(&indices),
        compute_normals: true,
        ..MeshArrays::default()
    };
    from_arrays(&arrays, &JobSystem::new(0)).unwrap()
}

/// A scene with the spikes, one flat level and a spot light whose shadow they cast.
struct Scene<B: FrameBuilder> {
    world: World<B>,
    mock: MockBackend,
    queries: SceneQueries,
    /// The mesh, by the storage's id.
    mesh: u32,
    /// The buffers that the last frame made.
    buffers_made: usize,
}

impl<B: Drawn> Scene<B> {
    fn new(renderer: B) -> Self {
        let mut world = World::build(renderer);
        world.light_table = Some(LightTable::new());
        let settings = world.renderer.settings_mut();
        settings.set_tile_settings(TileSettings {
            tiles: 2,
            size: 256,
            point_shadows: false,
        });
        let mesh = world.add_object(&spikes(), Shading::Lit) - 1;
        let meshes = world.renderer.settings_mut().meshes_mut();
        let level = meshes.add_level(mesh, &squares(2)).unwrap();
        world
            .renderer
            .settings_mut()
            .set_mesh_levels(mesh + 1, &[level + 1], &[0.01], &[Switch::Error], &[0], 0)
            .unwrap();
        let object = world.scene.reserve().unwrap();
        world.scene.set_local_radius(object, 2.0).unwrap();
        let casts = flags::CAST_SHADOWS;
        let commands = [
            Command::create(object, Handle::NONE, mesh + 1, flags::VISIBLE | casts),
            Command::set_material(object, 1),
            Command::set_layers(object, LAYER),
        ];
        world.scene.apply_commands(&commands, 1).unwrap();
        world.add_spot([0.0, 0.0, 4.0], 8.0);
        let mut scene = Scene {
            world,
            mock: MockBackend::default(),
            queries: SceneQueries::default(),
            mesh,
            buffers_made: 0,
        };
        scene.frame(true);
        scene.frame(false);
        scene
    }

    /// Fits the meshes and draws a frame, as the engine does. Returns the meshes that changed.
    fn frame(&mut self, structure: bool) -> Vec<u32> {
        let changed = self.world.renderer.fit_meshes();
        for &id in &changed {
            self.queries.mesh_changed(id + 1);
        }
        let commands = self
            .world
            .step(&mut self.mock, structure || !changed.is_empty());
        self.buffers_made = common::count(&commands, Op::CreateBuffer);
        changed
    }

    /// The height at which a ray down through the top of a spike hits the mesh.
    fn hit(&mut self) -> f64 {
        let view = QueryScene {
            scene: &self.world.scene,
            batches: &self.world.batches,
            meshes: self.world.renderer.settings(),
            rows: Default::default(),
        };
        let jobs = &self.world.jobs;
        self.queries.sync(&view, jobs, u32::MAX).unwrap();
        let ray = WorldRay::new([0.0625, 0.0625, 4.0], [0.0, 0.0, -1.0]);
        let hit = self
            .queries
            .ask(&view, jobs, |q| q.raycast(&view, &ray, LAYER))
            .unwrap();
        4.0 - f64::from(hit.expect("the ray hits the mesh").distance)
    }

    /// Draws frames until one changes no mesh and waits for none, and returns the meshes that
    /// changed on the way.
    fn settle(&mut self) -> Vec<u32> {
        let mut changed = Vec::new();
        loop {
            let now = self.frame(false);
            if now.is_empty() {
                return changed;
            }
            changed.extend(now);
        }
    }

    fn triangles(&self) -> u32 {
        let meshes = self.world.renderer.settings().meshes();
        meshes.triangles(self.mesh).unwrap().count()
    }

    fn limit(&mut self, bytes: u64) {
        let settings = self.world.renderer.settings_mut();
        settings.meshes_mut().set_memory_limit(bytes);
    }
}

fn a_dropped_level_leaves_the_draws_the_shadows_and_the_raycasts<B: Drawn>(renderer: B) {
    let mut scene = Scene::new(renderer);
    let whole = squares(1).len() as u32 / 3;
    let coarse = squares(2).len() as u32 / 3;
    let bytes = scene.world.renderer.settings().meshes().page_bytes();
    assert_eq!(scene.triangles(), whole);
    assert!((scene.hit() - 0.5).abs() < 1e-4);
    scene.frame(false);
    assert_eq!(scene.world.renderer.tiles_drawn(), 0, "a still scene rests");

    // At the limit nothing changes, though the buffers lose their room to grow.
    assert_eq!(scene.world.renderer.mesh_room(), None);
    scene.limit(bytes);
    assert!(scene.frame(false).is_empty());
    assert_eq!(scene.world.renderer.mesh_room(), Some(0));
    scene.limit(bytes + 100);
    assert_eq!(scene.world.renderer.mesh_room(), Some(100));
    assert_eq!(scene.triangles(), whole);

    // A byte past it, the mesh draws its flat level, and so do its shadow and the raycasts.
    let limit = bytes - 1;
    scene.limit(limit);
    assert!(scene.frame(false).contains(&scene.mesh));
    assert_eq!(scene.triangles(), coarse);
    assert_eq!(scene.world.renderer.tiles_drawn(), 1);
    assert!(scene.hit().abs() < 1e-4);
    // The next frame packs the pages over the data that the drop left. The buffers then stay
    // within the limit, short of the step of their sizes.
    scene.settle();
    let slack = 2 * 256 * scene.world.renderer.settings().meshes().pages().len() as u64;
    assert!(scene.world.renderer.mesh_gpu_bytes() <= limit + slack);

    // The frames that follow change nothing, and draw no shadow again.
    for _ in 0..3 {
        assert!(scene.frame(false).is_empty());
        assert_eq!(scene.world.renderer.tiles_drawn(), 0);
        assert_eq!(scene.buffers_made, 0);
    }

    // The room comes back, and everything with it.
    scene.limit(0);
    assert!(scene.frame(false).contains(&scene.mesh));
    assert_eq!(scene.triangles(), whole);
    assert_eq!(scene.world.renderer.tiles_drawn(), 1);
    assert!((scene.hit() - 0.5).abs() < 1e-4);
    scene.settle();
    assert!(scene.frame(false).is_empty());
    assert_eq!(scene.world.renderer.tiles_drawn(), 0);
    assert_eq!(scene.triangles(), whole);
    let pages = scene.world.renderer.settings().meshes().page_bytes();
    assert_eq!(pages, bytes);
}

#[test]
fn webgpu_a_dropped_level_leaves_the_draws_the_shadows_and_the_raycasts() {
    a_dropped_level_leaves_the_draws_the_shadows_and_the_raycasts(GpuDrivenRenderer::new(
        Default::default(),
    ));
}

#[test]
fn webgl2_a_dropped_level_leaves_the_draws_the_shadows_and_the_raycasts() {
    a_dropped_level_leaves_the_draws_the_shadows_and_the_raycasts(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    ));
}

/// The removal of a mesh that dropped a level, and a call that names its own vertices, both find
/// the storage whole.
fn a_dropped_mesh_restores_and_goes<B: Drawn>(renderer: B) {
    let mut scene = Scene::new(renderer);
    let bytes = scene.world.renderer.settings().meshes().page_bytes();
    scene.limit(bytes - 1);
    scene.settle();
    let restored = scene.world.renderer.restore_mesh(scene.mesh);
    assert!(restored.contains(&scene.mesh));
    assert_eq!(scene.triangles(), squares(1).len() as u32 / 3);
    assert!(scene.world.renderer.restore_mesh(scene.mesh).is_empty());
    // The next frame fits it again.
    assert!(scene.frame(true).contains(&scene.mesh));
    assert_eq!(scene.triangles(), squares(2).len() as u32 / 3);
    let mesh = scene.mesh;
    scene.world.renderer.remove_meshes(&[mesh]);
    let meshes = scene.world.renderer.settings().meshes();
    assert!(meshes.mesh(mesh).is_none());
    assert_eq!(meshes.dropped_levels(), 0);
}

#[test]
fn webgpu_a_dropped_mesh_restores_and_goes() {
    a_dropped_mesh_restores_and_goes(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_a_dropped_mesh_restores_and_goes() {
    a_dropped_mesh_restores_and_goes(CpuCulledRenderer::new(CpuCulledConfig::default()));
}

/// The bytes of each page's vertices and indices, as its two GPU buffers hold them.
fn page_bytes<B: FrameBuilder>(world: &World<B>) -> Vec<[Vec<u8>; 2]> {
    let pages = world.renderer.settings().meshes().pages();
    pages
        .iter()
        .map(|page| {
            let indices = page.indices.copied(0..page.indices.len());
            let vertices = page.vertices.copied(0..page.vertices.len());
            [
                vertices,
                indices.into_iter().flat_map(u16::to_le_bytes).collect(),
            ]
        })
        .collect()
}

/// Every byte of the pages that a pass changed reaches the GPU's buffers, those that the frame
/// makes again and those that it keeps.
fn the_gpu_s_copy_follows_each_pass<B: Drawn>(renderer: B) {
    let mut world = World::build(renderer);
    let mesh = world.add_object(&spikes(), Shading::Lit) - 1;
    let meshes = world.renderer.settings_mut().meshes_mut();
    let level = meshes.add_level(mesh, &squares(2)).unwrap();
    world
        .renderer
        .settings_mut()
        .set_mesh_levels(mesh + 1, &[level + 1], &[0.01], &[Switch::Error], &[0], 0)
        .unwrap();
    // A mesh behind it in its page, whose data moves with each pass, and one that goes later.
    world.add_object(&spikes(), Shading::Lit);
    let meshes = world.renderer.settings_mut().meshes_mut();
    let gone = meshes.add(&spikes()).unwrap();
    let bytes = world.renderer.settings().meshes().page_bytes();
    let mut mock = MockBackend::default();
    // The buffers of the pages, and which of their bytes hold the page's.
    let mut buffers: Vec<[u32; 2]> = Vec::new();
    let mut held: Vec<[Vec<u8>; 2]> = Vec::new();
    let (mut kept, mut passes) = (0, 0);
    // The mesh that goes leaves room in buffers that the frames keep, and a pass after that frame
    // gives the level back there.
    let steps = [
        (0, false),
        (bytes - 1, false),
        (0, false),
        (1, false),
        (0, false),
        (bytes - 1, false),
        (bytes - 1, true),
        (bytes - 1, false),
    ];
    // A pass drops or restores a level in one frame, and packs the pages in the next.
    let frames = steps.into_iter().flat_map(|step| [step, (step.0, false)]);
    for (limit, removes) in frames {
        let meshes = world.renderer.settings_mut().meshes_mut();
        meshes.set_memory_limit(limit);
        if removes {
            world.renderer.remove_meshes(&[gone]);
        } else {
            passes += usize::from(!world.renderer.fit_meshes().is_empty());
        }
        let commands = world.step(&mut mock, true);
        let made = commands.iter().filter(|(op, _)| *op == Op::CreateBuffer);
        let mut made_here = Vec::new();
        for (_, o) in made {
            let copied = buffer_usage::COPY_DST;
            if o[2] == buffer_usage::INDEX | copied && !buffers.iter().any(|b| b[1] == o[0]) {
                buffers.push([o[0] - 1, o[0]]);
            }
            made_here.push(o[0]);
        }
        buffers.sort();
        let now = page_bytes(&world);
        held.resize(now.len(), Default::default());
        for (page, wanted) in now.iter().enumerate() {
            for (kind, wanted) in wanted.iter().enumerate() {
                let buffer = buffers[page][kind];
                let remade = made_here.contains(&buffer);
                kept += usize::from(!remade && held[page][kind] != *wanted);
                let mut current = vec![false; wanted.len()];
                if !remade {
                    for (at, byte) in wanted.iter().enumerate() {
                        current[at] = held[page][kind].get(at) == Some(byte);
                    }
                }
                for (op, o) in &commands {
                    if *op == Op::WriteBuffer && o[0] == buffer {
                        let end = (o[1] + o[3]) as usize;
                        let end = end.min(wanted.len());
                        current[(o[1] as usize).min(end)..end].fill(true);
                    }
                }
                let stale = current.iter().filter(|&&byte| !byte).count();
                assert_eq!(
                    stale, 0,
                    "page {page}, buffer {kind}, at a limit of {limit}"
                );
            }
        }
        held = now;
    }
    assert!(passes >= 6, "{passes} passes changed a mesh");
    assert!(kept > 0, "no pass moved data within a buffer that stayed");
}

#[test]
fn webgpu_the_gpu_s_copy_follows_each_pass() {
    the_gpu_s_copy_follows_each_pass(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_the_gpu_s_copy_follows_each_pass() {
    the_gpu_s_copy_follows_each_pass(CpuCulledRenderer::new(CpuCulledConfig::default()));
}

/// A flat grid of `side` squares each way whose vertices all differ.
fn sheet(side: u32) -> Geometry {
    let row = side + 1;
    let mut positions = Vec::new();
    for at in 0..row * row {
        positions.extend_from_slice(&[(at % row) as f32, (at / row) as f32, 0.0]);
    }
    let indices = grid_indices(side, 1);
    let arrays = MeshArrays {
        positions: (&positions[..]).into(),
        indices: Some(&indices),
        compute_normals: true,
        ..MeshArrays::default()
    };
    from_arrays(&arrays, &JobSystem::new(0)).unwrap()
}

/// The frame that drops a level of a large mesh, or gives it back, leaves the data that it replaced
/// out of the GPU's buffers. They held it beside the new data for a frame, at up to twice the bytes.
fn a_large_mesh_never_has_two_copies_on_the_gpu<B: FrameBuilder>(renderer: B) {
    const LARGE: u32 = 400;
    let mut world = World::build(renderer);
    let mut mock = MockBackend::default();
    let settings = world.renderer.settings_mut();
    let base = settings.meshes_mut().add(&sheet(LARGE)).unwrap();
    // A level that keeps half of the triangles, so its data takes about half of the mesh's.
    let half = grid_indices(LARGE, 1);
    let level = settings
        .meshes_mut()
        .add_split_level(base, &half[..half.len() / 2], false)
        .unwrap();
    settings
        .set_mesh_levels(base + 1, &[level + 1], &[0.01], &[Switch::Error], &[0], 0)
        .unwrap();
    let whole = settings.meshes().page_bytes();
    // The step of a buffer's size, for each page's two.
    let slack = 2 * 256 * settings.meshes().pages().len() as u64;
    let mut frame = |world: &mut World<B>, limit: u64| {
        let meshes = world.renderer.settings_mut().meshes_mut();
        meshes.set_memory_limit(limit);
        let changed = !world.renderer.fit_meshes().is_empty();
        world.step(&mut mock, true);
        let dropped = world.renderer.settings().meshes().dropped_levels();
        (changed, dropped, world.renderer.mesh_gpu_bytes())
    };
    // At the limit the buffers hold the mesh, with no room to grow.
    let (_, dropped, held) = frame(&mut world, whole);
    assert_eq!(dropped, 0);
    assert!(held <= whole + slack, "{held} bytes for {whole}");
    // A byte past it the level goes, and the same frame's buffers fit.
    let (changed, dropped, held) = frame(&mut world, whole - 1);
    assert!(changed && dropped == 1);
    assert!(held < whole, "{held} bytes at a limit of {}", whole - 1);
    // A call that names the mesh's own data gives the level back between two frames, and the next
    // frame drops it again before the upload.
    frame(&mut world, whole - 1);
    assert!(world.renderer.restore_mesh(base).contains(&base));
    let (changed, dropped, held) = frame(&mut world, whole - 1);
    assert!(changed && dropped == 1);
    assert!(held < whole, "{held} bytes in the frame after a call");
    // A limit with room for the level gives it back within that limit.
    let room = whole * 100 / 95 + 1000;
    let (changed, dropped, held) = frame(&mut world, room);
    assert!(changed && dropped == 0);
    assert!(held <= room + slack, "{held} bytes at a limit of {room}");
}

#[test]
fn webgpu_a_large_mesh_never_has_two_copies_on_the_gpu() {
    a_large_mesh_never_has_two_copies_on_the_gpu(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_a_large_mesh_never_has_two_copies_on_the_gpu() {
    a_large_mesh_never_has_two_copies_on_the_gpu(
        CpuCulledRenderer::new(CpuCulledConfig::default()),
    );
}

/// The bytes that the frames of a load upload to the mesh buffers: `count` sheets, one a frame, at
/// `share` times the bytes that they take in all, or without a limit.
fn uploaded<B: FrameBuilder>(renderer: B, count: u64, share: Option<f64>) -> (u64, u64) {
    let mut world = World::build(renderer);
    let mut mock = MockBackend::default();
    world.step(&mut mock, true);
    let sheet = sheet(48);
    let own = (sheet.vertices.len() + sheet.indices.len() * 2) as u64;
    let start = world.renderer.settings().meshes().page_bytes();
    let limit = share.map_or(0, |share| ((start + own * count) as f64 * share) as u64);
    let meshes = world.renderer.settings_mut().meshes_mut();
    meshes.set_memory_limit(limit);
    let mut ids = Vec::new();
    let mut sent = 0;
    for _ in 0..count {
        world
            .renderer
            .settings_mut()
            .meshes_mut()
            .add(&sheet)
            .unwrap();
        world.renderer.fit_meshes();
        for (op, o) in &world.step(&mut mock, true) {
            if *op == Op::CreateBuffer && o[2] == buffer_usage::INDEX | buffer_usage::COPY_DST {
                ids.extend([o[0] - 1, o[0]]);
            }
            if *op == Op::WriteBuffer && ids.contains(&o[0]) {
                sent += u64::from(o[3]);
            }
        }
    }
    let gpu = world.renderer.mesh_gpu_bytes();
    if share.is_some_and(|share| share >= 1.0) {
        assert!(
            gpu <= limit + 512 * 8,
            "{gpu} bytes of buffers past {limit}"
        );
    }
    (sent, own * count)
}

/// A load near its limit sends what it sends without one, and a load past it sends each byte a few
/// times, not again with each mesh.
fn a_load_near_the_limit_uploads_no_more_than_one_without<B: FrameBuilder>(renderer: fn() -> B) {
    let count = 120;
    let (free, held) = uploaded(renderer(), count, None);
    // Buffers grow by half of their page, so a load sends its bytes a few times at most.
    assert!((held..held * 4).contains(&free), "{free} bytes for {held}");
    for share in [1.02, 1.2, 2.0] {
        let (sent, _) = uploaded(renderer(), count, Some(share));
        assert!(
            sent <= free * 3 / 2,
            "{sent} bytes at {share} of the scene, and {free} without a limit"
        );
    }
    let (sent, _) = uploaded(renderer(), count, Some(0.5));
    assert!(
        sent <= free * 5,
        "{sent} bytes past the limit, and {free} without one"
    );
}

#[test]
fn webgpu_a_load_near_the_limit_uploads_no_more_than_one_without() {
    a_load_near_the_limit_uploads_no_more_than_one_without(|| {
        GpuDrivenRenderer::new(Default::default())
    });
}

#[test]
fn webgl2_a_load_near_the_limit_uploads_no_more_than_one_without() {
    a_load_near_the_limit_uploads_no_more_than_one_without(|| {
        CpuCulledRenderer::new(CpuCulledConfig::default())
    });
}

/// The deltas of morph targets reach the GPU after the frame's pass over the meshes, and count.
fn morph_deltas_past_the_limit_drop_a_level<B: Drawn>(renderer: B) {
    let mut scene = Scene::new(renderer);
    let world = &mut scene.world;
    let geometry = sheet(64);
    let deltas = vec![0.1f32; geometry.vertex_count() * 3 * 8];
    let targets = MorphTargets {
        targets: 8,
        positions: Some(&deltas),
        normals: None,
        tangents: None,
        colors: None,
    };
    let meshes = world.renderer.settings_mut().meshes_mut();
    let morphed = meshes.add_morphed(&geometry, &targets).unwrap() + 1;
    meshes.set_memory_limit(meshes.page_bytes() + 10_000);
    let block = world.morphs.create(8).unwrap();
    let first = world.morphs.block(block).unwrap().first as usize;
    world.morphs.values_mut()[first..first + 8].copy_from_slice(&[0.5; 8]);
    let object = world.scene.reserve().unwrap();
    world.scene.set_local_radius(object, 100.0).unwrap();
    let commands = [
        Command::create(object, Handle::NONE, morphed, flags::VISIBLE),
        Command::set_material(object, 1),
        Command::set_morph(object, Some(block)),
    ];
    let frame = world.frame;
    world.scene.apply_commands(&commands, frame).unwrap();
    scene.frame(true);
    for _ in 0..4 {
        scene.frame(false);
    }
    assert_eq!(scene.triangles(), squares(2).len() as u32 / 3);
}

#[test]
fn webgpu_morph_deltas_past_the_limit_drop_a_level() {
    morph_deltas_past_the_limit_drop_a_level(GpuDrivenRenderer::new(Default::default()));
}

#[test]
fn webgl2_morph_deltas_past_the_limit_drop_a_level() {
    morph_deltas_past_the_limit_drop_a_level(CpuCulledRenderer::new(CpuCulledConfig::default()));
}

/// Hundreds of models lose their levels and get them back over many frames, each with a fixed most
/// of steps and copied bytes, and the pages move only a few times on the way.
#[test]
fn many_models_drop_and_restore_a_few_in_each_frame() {
    const MODELS: usize = 500;
    let mut world = World::build(GpuDrivenRenderer::new(Default::default()));
    let model = sheet(16);
    let own = (model.vertices.len() + model.indices.len() * 2) as u64;
    for _ in 0..MODELS {
        let settings = world.renderer.settings_mut();
        let meshes = settings.meshes_mut();
        let base = meshes.add(&model).unwrap();
        let levels = [2, 4].map(|step| meshes.add_level(base, &grid_indices(16, step)).unwrap());
        let ids = levels.map(|id| id + 1);
        let switches = [Switch::Error; 2];
        settings
            .set_mesh_levels(base + 1, &ids, &[0.01, 0.02], &switches, &[0, 0], 0)
            .unwrap();
    }
    let meshes = |world: &World<GpuDrivenRenderer>| {
        let meshes = world.renderer.settings().meshes();
        (meshes.page_bytes(), meshes.dropped_levels() as usize)
    };
    let (whole, _) = meshes(&world);
    // The most frames that pack the pages, for a drop and for a return.
    for (limit, dropped, packs) in [(whole / 4, MODELS, 12), (0, 0, 12)] {
        let settings = world.renderer.settings_mut();
        settings.meshes_mut().set_memory_limit(limit);
        let (mut frames, mut packed) = (0, 0);
        loop {
            let (bytes, levels) = meshes(&world);
            let changed = world.renderer.fit_meshes();
            let (now, levels_now) = meshes(&world);
            if changed.is_empty() {
                break;
            }
            frames += 1;
            assert!(levels.abs_diff(levels_now) <= FRAME_STEPS);
            // A step writes the model's new data behind the old, and only a packing takes bytes.
            assert!(now <= bytes + FRAME_BYTES + own);
            if now < bytes {
                packed += 1;
                assert_eq!(levels, levels_now, "a frame that packs takes no step");
            }
        }
        assert!(frames >= MODELS / FRAME_STEPS);
        assert!(
            packed <= packs,
            "the pages packed {packed} times in {frames} frames"
        );
        let (_, levels) = meshes(&world);
        if dropped == 0 {
            assert_eq!(levels, 0);
        } else {
            assert!(levels >= dropped);
        }
    }
    assert_eq!(meshes(&world).0, whole);
}
