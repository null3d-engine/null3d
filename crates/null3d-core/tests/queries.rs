//! Scene queries against brute force: every raycast and overlap query over a scene of objects
//! and instance rows must give the answer of testing every triangle of every item in turn. The
//! scene changes across frames: objects are created, destroyed, hidden, moved across cells and
//! put on other layers, batches change their active rows, and static rows are marked dirty.

mod common;

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};

use common::{Rng, Workers, sphere, terrain};
use null3d_core::bvh::format::HEADER_BYTES;
use null3d_core::bvh::mesh::{IndexedTriangles, MeshBvh, Side, Triangles, ray_triangle};
use null3d_core::bvh::query::{
    QueryHit, QueryMeshes, QueryScene, SceneQueries, box_touches_triangle, sphere_touches_triangle,
    triangle_in_cell,
};
use null3d_core::bvh::scene::{SAH_ON_FRAME_ITEMS, Source};
use null3d_core::bvh::top::{WorldRay, in_cell};
use null3d_core::bvh::{Aabb, NODE_BYTES, Ray};
use null3d_core::cells::{CELL_SIZE, CellCoords};
use null3d_core::handle::Handle;
use null3d_core::instances::BatchTable;
use null3d_core::jobs::{BackgroundTask, JobSystem, WorkerId};
use null3d_core::math::Affine;
use null3d_core::scene::{Command, SceneStorage, flags};

/// Meshes by id from 1, and the materials that draw both faces, by id.
struct Meshes {
    meshes: Vec<(Vec<f32>, Vec<u32>)>,
    double: Vec<bool>,
}

impl QueryMeshes for Meshes {
    type Mesh<'a> = IndexedTriangles<'a, u32>;

    fn count(&self) -> u32 {
        self.meshes.len() as u32
    }

    fn mesh(&self, id: u32) -> Option<IndexedTriangles<'_, u32>> {
        let (positions, indices) = self.meshes.get(id.checked_sub(1)? as usize)?;
        Some(IndexedTriangles { positions, indices })
    }

    fn side(&self, material: u32) -> Side {
        if self.double.get(material as usize) == Some(&true) {
            Side::Double
        } else {
            Side::Front
        }
    }
}

/// A sphere, a height field and a box, the shapes the scenes use.
fn meshes(rng: &mut Rng) -> Meshes {
    let (p, i) = sphere(6, 10);
    let (tp, ti) = terrain(rng, 8);
    let cube_p = vec![
        -1.0, -1.0, -1.0, 1.0, -1.0, -1.0, 1.0, 1.0, -1.0, -1.0, 1.0, -1.0, //
        -1.0, -1.0, 1.0, 1.0, -1.0, 1.0, 1.0, 1.0, 1.0, -1.0, 1.0, 1.0,
    ];
    let cube_i = vec![
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5,
        0, 4, 7, 0, 7, 3,
    ];
    Meshes {
        meshes: vec![
            (p, i.into_iter().map(u32::from).collect()),
            (tp, ti),
            (cube_p, cube_i),
        ],
        // Material 2 draws both faces.
        double: vec![false, false, true],
    }
}

/// One item that brute force tests: its source, world matrix, cell, mesh, faces and layers.
struct BruteItem {
    source: Source,
    matrix: Affine,
    coords: CellCoords,
    mesh: u32,
    side: Side,
}

/// The layer of an overlay, whose objects draw over the scene, so no query finds them.
const OVERLAY: u32 = 0b100;

/// True when a query of `layers` finds what draws on the layers `on`.
fn found(on: u32, layers: u32) -> bool {
    on & layers != 0 && on & OVERLAY == 0
}

/// Every item a query may find, as the scene and batches hold them after the frame's updates.
fn brute_items(
    scene: &SceneStorage,
    batches: &BatchTable,
    meshes: &Meshes,
    layers: u32,
) -> Vec<BruteItem> {
    let mut items = Vec::new();
    let world = scene.world(scene.parity());
    let table = scene.cell_table();
    for slot in scene.created().iter_ones() {
        let s = slot as usize;
        if scene.meshes()[s] == 0 || world.radii()[s] < 0.0 || !found(scene.layers()[s], layers) {
            continue;
        }
        items.push(BruteItem {
            source: Source::Object(slot),
            matrix: *world.matrix(s),
            coords: table.coords(scene.cells()[s]),
            mesh: scene.meshes()[s],
            side: meshes.side(scene.materials()[s]),
        });
    }
    for (id, batch) in batches.iter() {
        if batch.frame() == 0 || !found(batch.layers(), layers) {
            continue;
        }
        let world = batch.current_world();
        for row in 0..batch.frame_active_count((batch.frame() & 1) as usize) {
            let r = row as usize;
            if world.radii()[r] < 0.0 {
                continue;
            }
            items.push(BruteItem {
                source: Source::Row { batch: id, row },
                matrix: *world.matrix(r),
                coords: table.coords(batch.cells()[r]),
                mesh: batch.mesh(),
                side: meshes.side(batch.material()),
            });
        }
    }
    items
}

/// Every hit of the ray on every triangle of every item: distance bits, source and triangle.
fn brute_hits(items: &[BruteItem], meshes: &Meshes, ray: &WorldRay) -> Vec<(u32, String, u32)> {
    let mut hits = Vec::new();
    for item in items {
        let Some(local) = ray.in_cell(item.coords).to_local(&item.matrix) else {
            continue;
        };
        let mesh = meshes.mesh(item.mesh).unwrap();
        for tri in 0..mesh.count() {
            if let Some((t, ..)) = ray_triangle(&local, &mesh.triangle(tri), item.side) {
                hits.push((t.to_bits(), format!("{:?}", item.source), tri));
            }
        }
    }
    hits.sort();
    hits
}

/// The closest distance by brute force, as the trees narrow the ray: each item tested with the
/// far limit at the nearest hit so far.
fn brute_closest(items: &[BruteItem], meshes: &Meshes, ray: &WorldRay) -> Option<f32> {
    let mut best: Option<f32> = None;
    for item in items {
        let mut local: Ray = ray.in_cell(item.coords);
        local.t_max = best.unwrap_or(ray.t_max);
        let Some(local) = local.to_local(&item.matrix) else {
            continue;
        };
        let mesh = meshes.mesh(item.mesh).unwrap();
        for tri in 0..mesh.count() {
            let mut limited = local;
            limited.t_max = best.unwrap_or(ray.t_max);
            if let Some((t, ..)) = ray_triangle(&limited, &mesh.triangle(tri), item.side) {
                best = Some(t);
            }
        }
    }
    best
}

/// The nearest hit by brute force, as its item's source and its distance's bits. Of items hit
/// at the same distance the first counts: `brute_items` lists items in the order of the trees'
/// ids, and the queries take the lowest id. Also returns whether another item ties with it.
fn brute_nearest(
    items: &[BruteItem],
    meshes: &Meshes,
    ray: &WorldRay,
) -> (Option<(String, u32)>, bool) {
    let mut best: Option<(String, f32)> = None;
    let mut tied = false;
    for item in items {
        let Some(local) = ray.in_cell(item.coords).to_local(&item.matrix) else {
            continue;
        };
        let mesh = meshes.mesh(item.mesh).unwrap();
        let nearest = (0..mesh.count())
            .filter_map(|tri| ray_triangle(&local, &mesh.triangle(tri), item.side))
            .map(|(t, ..)| t)
            .reduce(f32::min);
        let Some(t) = nearest else { continue };
        match &best {
            Some((_, b)) if t > *b => {}
            Some((_, b)) if t == *b => tied = true,
            _ => {
                best = Some((format!("{:?}", item.source), t));
                tied = false;
            }
        }
    }
    (best.map(|(source, t)| (source, t.to_bits())), tied)
}

/// The items with a triangle that `touches` passes, in their cells' frames.
fn brute_overlaps(
    items: &[BruteItem],
    meshes: &Meshes,
    touches: impl Fn(&BruteItem, &[[f64; 3]; 3]) -> bool,
) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    for item in items {
        let mesh = meshes.mesh(item.mesh).unwrap();
        if (0..mesh.count())
            .any(|tri| touches(item, &triangle_in_cell(&item.matrix, &mesh.triangle(tri))))
        {
            found.insert(format!("{:?}", item.source));
        }
    }
    found
}

fn sources(hits: &[QueryHit]) -> BTreeSet<String> {
    hits.iter().map(|h| format!("{:?}", h.source)).collect()
}

/// The world position of a world matrix's translation, from the origin of the world.
fn world_point(coords: CellCoords, m: &Affine) -> [f64; 3] {
    std::array::from_fn(|k| f64::from(coords[k]) * f64::from(CELL_SIZE) + f64::from(m[k * 4 + 3]))
}

#[test]
fn queries_give_brute_force_answers_as_the_scene_changes() {
    let workers = Workers::start(3);
    let jobs = workers.jobs();
    let mut rng = Rng::new(31);
    let meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(2000);
    let mut batches = BatchTable::with_capacity(8);
    let mut queries = SceneQueries::new();
    let far = [6_378_000.0f32, 0.0, 0.0];
    let position = |rng: &mut Rng| -> [f32; 3] {
        let base = if rng.below(4) == 0 { far } else { [0.0; 3] };
        std::array::from_fn(|k| base[k] + rng.range(-300.0, 300.0))
    };
    let static_rows = batches.create(200, false, false, 1, 1, 1.0).unwrap();
    let moving_rows = batches.create(150, true, false, 3, 2, 1.8).unwrap();
    let menu_rows = batches.create(20, false, false, 1, 1, 1.0).unwrap();
    for id in [static_rows, moving_rows, menu_rows] {
        let batch = batches.get_mut(id).unwrap();
        for r in 0..batch.capacity() as usize {
            let p = position(&mut rng);
            batch.positions_mut()[r * 3..r * 3 + 3].copy_from_slice(&p);
            batch.rotations_mut()[r * 4..r * 4 + 4].copy_from_slice(&rng.quaternion());
            let s = rng.range(0.5, 6.0);
            batch.scales_mut()[r * 3..r * 3 + 3].copy_from_slice(&[s, s * 0.7, s * 1.3]);
        }
    }
    batches.get_mut(moving_rows).unwrap().set_layers(0b10);
    batches
        .get_mut(menu_rows)
        .unwrap()
        .set_layers(0b1 | OVERLAY);
    scene.set_overlay_layers(OVERLAY);
    batches.set_overlay_layers(OVERLAY);
    let mut live: Vec<(Handle, bool)> = Vec::new();
    let mut checked = [0u32; 4];
    for frame in 1..=10u32 {
        let mut commands = Vec::new();
        for _ in 0..if frame == 1 { 300 } else { 20 } {
            let h = scene.reserve().unwrap();
            let dynamic = rng.below(3) == 0;
            scene.set_position(h, position(&mut rng)).unwrap();
            scene.set_rotation(h, rng.quaternion()).unwrap();
            let s = [(); 3].map(|_| rng.range(0.5, 12.0));
            scene.set_scale(h, s).unwrap();
            let mesh = 1 + rng.below(3);
            // A small radius: the trees take each object's box from its mesh, not its sphere.
            scene.set_local_radius(h, 0.25).unwrap();
            let f = flags::VISIBLE | if dynamic { flags::DYNAMIC } else { 0 };
            commands.push(Command::create(h, Handle::NONE, mesh, f));
            commands.push(Command::set_material(h, 1 + rng.below(2)));
            if rng.below(4) == 0 {
                commands.push(Command::set_layers(h, 0b10));
            }
            if rng.below(12) == 0 {
                commands.push(Command::set_layers(h, 0b10 | OVERLAY));
            }
            live.push((h, dynamic));
        }
        // A group, which has no mesh, is never found.
        let group = scene.reserve().unwrap();
        commands.push(Command::create(group, Handle::NONE, 0, flags::VISIBLE));
        if frame > 1 {
            for _ in 0..10 {
                let k = rng.below(live.len() as u32) as usize;
                commands.push(Command::destroy(live.swap_remove(k).0));
            }
            for _ in 0..10 {
                let k = rng.below(live.len() as u32) as usize;
                commands.push(Command::set_visible(live[k].0, rng.below(2) == 0));
            }
        }
        scene.apply_commands(&commands, frame).unwrap();
        for &(h, dynamic) in &live {
            if dynamic || rng.below(15) == 0 {
                let slot = scene.resolve(h).unwrap() as usize;
                let at = position(&mut rng);
                if dynamic {
                    scene.positions_mut()[slot * 3..slot * 3 + 3].copy_from_slice(&at);
                } else {
                    scene.set_position(h, at).unwrap();
                }
            }
        }
        // The static batch moves some rows in some frames; the dynamic batch moves every frame
        // and changes its active rows.
        if frame % 3 == 0 {
            let batch = batches.get_mut(static_rows).unwrap();
            for r in (0..200).step_by(17) {
                let p = position(&mut rng);
                batch.positions_mut()[r * 3..r * 3 + 3].copy_from_slice(&p);
                batch.mark_dirty(r as u32, 1).unwrap();
            }
        }
        {
            let batch = batches.get_mut(moving_rows).unwrap();
            for r in 0..150 {
                batch.positions_mut()[r * 3 + 1] += rng.range(-2.0, 2.0);
            }
            batch.set_active_count(100 + rng.below(51)).unwrap();
        }
        scene.update_transforms(jobs);
        batches.update(jobs, frame, scene.cell_table_mut());
        let view = QueryScene {
            scene: &scene,
            batches: &batches,
            meshes: &meshes,
            rows: Default::default(),
        };
        queries.sync(&view, jobs, u32::MAX).unwrap();
        // A second sync of the same frame changes nothing.
        queries.sync(&view, jobs, u32::MAX).unwrap();
        for layers in [u32::MAX, 0b1, 0b10] {
            let items = brute_items(&scene, &batches, &meshes, layers);
            // Rays toward random items, from up to 400 m away.
            let mut rays = Vec::new();
            for _ in 0..60 {
                let target = &items[rng.below(items.len() as u32) as usize];
                let goal = world_point(target.coords, &target.matrix);
                let origin: [f64; 3] =
                    std::array::from_fn(|k| goal[k] + f64::from(rng.range(-400.0, 400.0)));
                let direction: [f32; 3] =
                    std::array::from_fn(|k| (goal[k] - origin[k]) as f32 + rng.range(-3.0, 3.0));
                let len = direction.iter().map(|v| v * v).sum::<f32>().sqrt();
                let mut ray = WorldRay::new(origin, direction.map(|v| v / len));
                if rng.below(4) == 0 {
                    ray.t_max = rng.range(0.0, 500.0);
                }
                rays.push(ray);
            }
            for (r, ray) in rays.iter().enumerate() {
                let want = brute_closest(&items, &meshes, ray);
                let got = queries
                    .ask(&view, jobs, |q| q.raycast(&view, ray, layers))
                    .unwrap();
                assert_eq!(
                    got.map(|h| h.distance.to_bits()),
                    want.map(f32::to_bits),
                    "frame {frame}, layers {layers:b}, ray {r}"
                );
                if let Some(hit) = got {
                    checked[0] += 1;
                    // The point lies on the ray at the hit's distance, and the normal faces the
                    // ray's origin.
                    let along: f64 = (0..3)
                        .map(|k| (hit.point[k] - ray.origin[k]) * f64::from(ray.direction[k]))
                        .sum();
                    assert!((along - f64::from(hit.distance)).abs() < 1e-3);
                    let facing: f32 = (0..3).map(|k| hit.normal[k] * ray.direction[k]).sum();
                    assert!(facing <= 0.0, "the normal faces away: {facing}");
                }
                let any = queries
                    .ask(&view, jobs, |q| q.raycast_any(&view, ray, layers))
                    .unwrap();
                assert_eq!(any, want.is_some());
                let all: Vec<(u32, String, u32)> = queries
                    .ask(&view, jobs, |q| q.raycast_all(&view, ray, layers).to_vec())
                    .unwrap()
                    .iter()
                    .map(|h| (h.distance.to_bits(), format!("{:?}", h.source), h.triangle))
                    .collect();
                let mut sorted = all.clone();
                sorted.sort();
                assert_eq!(
                    sorted,
                    brute_hits(&items, &meshes, ray),
                    "frame {frame}, ray {r}"
                );
                // Nearest first.
                assert!(
                    all.windows(2)
                        .all(|w| f32::from_bits(w[0].0) <= f32::from_bits(w[1].0))
                );
                checked[1] += all.len() as u32;
            }
            // The batch on the job workers gives each ray's closest hit, as one call does.
            let singles: Vec<Option<QueryHit>> = rays
                .iter()
                .map(|ray| queries.raycast(&view, ray, layers))
                .collect();
            let batch = queries
                .raycast_batch(
                    &view,
                    jobs,
                    rays.len() as u32,
                    &|i| Some(rays[i as usize]),
                    layers,
                )
                .unwrap();
            assert_eq!(batch, &singles[..]);
            for _ in 0..20 {
                let target = &items[rng.below(items.len() as u32) as usize];
                let goal = world_point(target.coords, &target.matrix);
                let center: [f64; 3] =
                    std::array::from_fn(|k| goal[k] + f64::from(rng.range(-20.0, 20.0)));
                let radius = rng.range(0.0, 25.0);
                let got = queries
                    .ask(&view, jobs, |q| {
                        sources(q.overlap_sphere(&view, center, radius, layers))
                    })
                    .unwrap();
                let want = brute_overlaps(&items, &meshes, |item, v| {
                    let c = in_cell(center, item.coords).map(f64::from);
                    sphere_touches_triangle(c, f64::from(radius), v)
                });
                assert_eq!(got, want, "sphere, frame {frame}, layers {layers:b}");
                checked[2] += got.len() as u32;
                let half: [f64; 3] = std::array::from_fn(|_| f64::from(rng.range(0.0, 20.0)));
                let min: [f64; 3] = std::array::from_fn(|k| center[k] - half[k]);
                let max: [f64; 3] = std::array::from_fn(|k| center[k] + half[k]);
                let got = queries
                    .ask(&view, jobs, |q| {
                        sources(q.overlap_box(&view, min, max, layers))
                    })
                    .unwrap();
                let want = brute_overlaps(&items, &meshes, |item, v| {
                    let b = Aabb {
                        min: in_cell(min, item.coords),
                        max: in_cell(max, item.coords),
                    };
                    box_touches_triangle(&b, v)
                });
                assert_eq!(got, want, "box, frame {frame}, layers {layers:b}");
                checked[3] += got.len() as u32;
            }
        }
    }
    // The checks found enough hits to mean something.
    assert!(checked.iter().all(|&n| n > 200), "{checked:?}");
}

/// A query after a late transform update in the same frame sees the late moves of static
/// objects, and a query in the next frame's update sees the batches' update.
#[test]
fn static_changes_refit_the_static_tree_without_listing_it() {
    // Objects that go, a static object that changes cell and a static batch whose active rows
    // fall and rise again keep the static tree's listing: every hit stays that of brute force,
    // and no source is found twice when a new object takes the slot of one that went.
    let workers = Workers::start(2);
    let jobs = workers.jobs();
    let mut rng = Rng::new(53);
    let meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(256);
    let mut batches = BatchTable::with_capacity(2);
    let lamps = batches.create(120, false, false, 3, 1, 1.0).unwrap();
    let batch = batches.get_mut(lamps).unwrap();
    for r in 0..120 {
        let p: [f32; 3] = std::array::from_fn(|_| rng.range(-100.0, 100.0));
        batch.positions_mut()[r * 3..r * 3 + 3].copy_from_slice(&p);
    }
    let mut live = Vec::new();
    let mut commands = Vec::new();
    for _ in 0..80 {
        let h = scene.reserve().unwrap();
        let p: [f32; 3] = std::array::from_fn(|_| rng.range(-100.0, 100.0));
        scene.set_position(h, p).unwrap();
        scene.set_scale(h, [3.0; 3]).unwrap();
        commands.push(Command::create(
            h,
            Handle::NONE,
            1 + rng.below(3),
            flags::VISIBLE,
        ));
        live.push(h);
    }
    scene.apply_commands(&commands, 1).unwrap();
    let mut queries = SceneQueries::new();
    let mut listed = 0;
    for frame in 1..=8u32 {
        if frame > 1 {
            scene.begin_frame(frame);
            let mut commands = Vec::new();
            match frame {
                2 | 5 => {
                    for _ in 0..3 {
                        let k = rng.below(live.len() as u32) as usize;
                        commands.push(Command::destroy(live.swap_remove(k)));
                    }
                }
                3 | 6 => {
                    // New objects, which take the slots that the ones that went left.
                    for _ in 0..3 {
                        let h = scene.reserve().unwrap();
                        let p: [f32; 3] = std::array::from_fn(|_| rng.range(-100.0, 100.0));
                        scene.set_position(h, p).unwrap();
                        scene.set_scale(h, [3.0; 3]).unwrap();
                        commands.push(Command::create(h, Handle::NONE, 3, flags::VISIBLE));
                        live.push(h);
                    }
                }
                4 => {
                    // A static object moves a few cells away.
                    let h = live[0];
                    scene.set_position(h, [3.5 * CELL_SIZE, 0.0, 0.0]).unwrap();
                }
                _ => {}
            }
            scene.apply_commands(&commands, frame).unwrap();
            let active = [120, 120, 30, 120, 0, 90, 120, 60][frame as usize - 1];
            batches
                .get_mut(lamps)
                .unwrap()
                .set_active_count(active)
                .unwrap();
        }
        scene.update_transforms(jobs);
        batches.update(jobs, frame, scene.cell_table_mut());
        let view = QueryScene {
            scene: &scene,
            batches: &batches,
            meshes: &meshes,
            rows: Default::default(),
        };
        queries.sync(&view, jobs, u32::MAX).unwrap();
        let held = queries.scene_bvh().statics().len();
        if frame == 1 {
            listed = held;
        }
        assert_eq!(held, listed, "frame {frame} keeps the listing");
        let items = brute_items(&scene, &batches, &meshes, u32::MAX);
        for r in 0..30 {
            let target = &items[rng.below(items.len() as u32) as usize];
            let goal = world_point(target.coords, &target.matrix);
            let origin: [f64; 3] =
                std::array::from_fn(|k| goal[k] + f64::from(rng.range(-60.0, 60.0)));
            let direction: [f32; 3] = std::array::from_fn(|k| (goal[k] - origin[k]) as f32);
            let len = direction.iter().map(|v| v * v).sum::<f32>().sqrt();
            let ray = WorldRay::new(origin, direction.map(|v| v / len));
            let all: Vec<(u32, String, u32)> = queries
                .ask(&view, jobs, |q| {
                    q.raycast_all(&view, &ray, u32::MAX).to_vec()
                })
                .unwrap()
                .iter()
                .map(|h| (h.distance.to_bits(), format!("{:?}", h.source), h.triangle))
                .collect();
            let mut all = all;
            all.sort();
            assert_eq!(
                all,
                brute_hits(&items, &meshes, &ray),
                "frame {frame}, ray {r}"
            );
        }
    }
}

/// A job worker held by a background task until the test opens it, so a static tree's job waits
/// behind it for as long as the test needs. The gate is leaked, so it outlives the task.
struct Gate(&'static AtomicBool);

impl Gate {
    /// Holds the only job worker of `jobs` until [`Gate::open`].
    fn hold(jobs: &JobSystem) -> Self {
        fn wait(arg: u64, _: WorkerId) {
            // SAFETY: the address of a leaked flag, which lives for good.
            let open = unsafe { &*(arg as usize as *const AtomicBool) };
            while !open.load(Ordering::Acquire) {
                std::thread::yield_now();
            }
        }
        let open: &'static AtomicBool = Box::leak(Box::new(AtomicBool::new(false)));
        let task = BackgroundTask {
            run: wait,
            arg: open as *const AtomicBool as usize as u64,
        };
        jobs.spawn_background(task).unwrap();
        Gate(open)
    }

    fn open(&self) {
        self.0.store(true, Ordering::Release);
    }
}

/// A large static batch of cubes, more rows than a sync builds a SAH tree over in the frame.
fn large_static_batch(batches: &mut BatchTable, rng: &mut Rng) -> Handle {
    let rows = SAH_ON_FRAME_ITEMS + 2_000;
    let id = batches.create(rows, false, false, 3, 1, 1.0).unwrap();
    let batch = batches.get_mut(id).unwrap();
    for r in 0..rows as usize {
        let p: [f32; 3] = std::array::from_fn(|_| rng.range(-400.0, 400.0));
        batch.positions_mut()[r * 3..r * 3 + 3].copy_from_slice(&p);
    }
    id
}

/// A scene of one sphere 10 m from the origin, its frame's transforms updated, for the look-ahead
/// tests.
fn one_sphere(jobs: &JobSystem) -> SceneStorage {
    let mut scene = SceneStorage::with_capacity(4);
    let sphere = scene.reserve().unwrap();
    scene.set_position(sphere, [10.0, 0.0, 0.0]).unwrap();
    scene
        .apply_commands(
            &[Command::create(sphere, Handle::NONE, 1, flags::VISIBLE)],
            1,
        )
        .unwrap();
    scene.update_transforms(jobs);
    scene
}

/// Syncs until the sync takes the trees that a look ahead started.
#[allow(clippy::disallowed_methods)]
fn settle_ahead(queries: &mut SceneQueries, view: &QueryScene<'_, Meshes>, jobs: &JobSystem) {
    let start = std::time::Instant::now();
    while queries.looking_ahead() {
        assert!(
            start.elapsed().as_secs() < 30,
            "the job worker's trees never came"
        );
        std::thread::sleep(std::time::Duration::from_millis(1));
        queries.sync(view, jobs, u32::MAX).unwrap();
    }
}

/// A ray looks ahead: a job worker builds the tree of a mesh past the ray's end, the tree that a
/// query would build, and the next ray that meets the mesh builds no tree in its frame. A ray away
/// from the mesh starts nothing.
#[test]
fn a_ray_looks_ahead_so_the_next_ray_near_a_mesh_builds_no_tree() {
    let workers = Workers::start(1);
    let jobs = workers.jobs();
    let meshes = meshes(&mut Rng::new(5));
    let batches = BatchTable::with_capacity(1);
    let scene = one_sphere(jobs);
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &meshes,
        rows: Default::default(),
    };
    let mut queries = SceneQueries::new();
    queries.sync(&view, jobs, u32::MAX).unwrap();
    // A ray that stops short of the sphere, whose look ahead reaches it.
    let short = WorldRay::new([0.0; 3], [1.0, 0.0, 0.0]).with_max(3.0);
    let missed = queries
        .ask(&view, jobs, |q| q.raycast(&view, &short, u32::MAX))
        .unwrap();
    assert!(missed.is_none());
    assert!(queries.mesh_bvh(1).is_none(), "no ray met the sphere");
    let away = WorldRay::new([0.0; 3], [-1.0, 0.0, 0.0]).with_max(3.0);
    queries.look_ahead(&view, jobs, &away, u32::MAX);
    assert!(!queries.looking_ahead());
    queries.look_ahead(&view, jobs, &short, u32::MAX);
    assert!(queries.looking_ahead());
    settle_ahead(&mut queries, &view, jobs);
    let want = MeshBvh::build(&meshes.mesh(1).unwrap()).unwrap();
    assert_eq!(queries.mesh_bvh(1).unwrap().to_bytes(), want.to_bytes());
    let toward = WorldRay::new([0.0; 3], [1.0, 0.0, 0.0]);
    let mut runs = 0;
    let hit = queries
        .ask(&view, jobs, |q| {
            runs += 1;
            q.raycast(&view, &toward, u32::MAX)
        })
        .unwrap();
    assert!(hit.is_some());
    assert_eq!(runs, 1, "the ray found the tree built");
}

/// A mesh whose triangles change before each ray never starts a look ahead, so a frame never
/// copies and builds a tree that the next change would drop.
#[test]
fn a_mesh_that_changes_each_frame_starts_no_look_ahead() {
    let workers = Workers::start(1);
    let jobs = workers.jobs();
    let meshes = meshes(&mut Rng::new(5));
    let batches = BatchTable::with_capacity(1);
    let scene = one_sphere(jobs);
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &meshes,
        rows: Default::default(),
    };
    let mut queries = SceneQueries::new();
    queries.sync(&view, jobs, u32::MAX).unwrap();
    let short = WorldRay::new([0.0; 3], [1.0, 0.0, 0.0]).with_max(3.0);
    for frame in 0..6 {
        queries.mesh_changed(1);
        queries.sync(&view, jobs, u32::MAX).unwrap();
        queries.look_ahead(&view, jobs, &short, u32::MAX);
        assert!(!queries.looking_ahead(), "frame {frame}");
    }
    // Once it holds still, the next look ahead builds it.
    queries.sync(&view, jobs, u32::MAX).unwrap();
    queries.look_ahead(&view, jobs, &short, u32::MAX);
    assert!(queries.looking_ahead());
}

/// The look ahead's copies share their lists, so after looks at two meshes of different sizes
/// they hold the room of the larger one alone, not of both.
#[test]
fn look_ahead_copies_keep_the_room_of_the_largest_look_alone() {
    let workers = Workers::start(1);
    let jobs = workers.jobs();
    let meshes = meshes(&mut Rng::new(5));
    let batches = BatchTable::with_capacity(1);
    // The cube mesh to the east and the sphere mesh to the west.
    let mut scene = SceneStorage::with_capacity(4);
    for (mesh, x) in [(3, 10.0), (1, -10.0)] {
        let object = scene.reserve().unwrap();
        scene.set_position(object, [x, 0.0, 0.0]).unwrap();
        let create = Command::create(object, Handle::NONE, mesh, flags::VISIBLE);
        scene.apply_commands(&[create], 1).unwrap();
    }
    scene.update_transforms(jobs);
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &meshes,
        rows: Default::default(),
    };
    let east = WorldRay::new([0.0; 3], [1.0, 0.0, 0.0]).with_max(3.0);
    let west = WorldRay::new([0.0; 3], [-1.0, 0.0, 0.0]).with_max(3.0);
    let room_after = |rays: &[&WorldRay]| {
        let mut queries = SceneQueries::new();
        for ray in rays {
            queries.sync(&view, jobs, u32::MAX).unwrap();
            queries.look_ahead(&view, jobs, ray, u32::MAX);
            assert!(queries.looking_ahead());
            settle_ahead(&mut queries, &view, jobs);
        }
        queries.look_ahead_room()
    };
    let (alone_east, alone_west) = (room_after(&[&east]), room_after(&[&west]));
    assert_ne!(alone_east, alone_west, "the two meshes differ in size");
    assert_eq!(room_after(&[&east, &west]), alone_east.max(alone_west));
    assert_eq!(room_after(&[&west, &east]), alone_east.max(alone_west));
}

/// A mesh that loses its tree while a look ahead builds it does not get the tree of the old
/// triangles: the next query that meets it builds one from the new triangles.
#[test]
fn a_look_ahead_tree_of_a_mesh_that_changed_is_not_taken() {
    let workers = Workers::start(1);
    let jobs = workers.jobs();
    let meshes = meshes(&mut Rng::new(5));
    let batches = BatchTable::with_capacity(1);
    let scene = one_sphere(jobs);
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &meshes,
        rows: Default::default(),
    };
    let mut queries = SceneQueries::new();
    queries.sync(&view, jobs, u32::MAX).unwrap();
    let gate = Gate::hold(jobs);
    let short = WorldRay::new([0.0; 3], [1.0, 0.0, 0.0]).with_max(3.0);
    queries.look_ahead(&view, jobs, &short, u32::MAX);
    assert!(queries.looking_ahead());
    queries.mesh_changed(1);
    gate.open();
    settle_ahead(&mut queries, &view, jobs);
    assert!(queries.mesh_bvh(1).is_none());
}

/// Syncs until the sync takes the job worker's tree.
#[allow(clippy::disallowed_methods)]
fn settle(queries: &mut SceneQueries, view: &QueryScene<'_, Meshes>, jobs: &JobSystem) {
    let start = std::time::Instant::now();
    while queries.scene_bvh().refining() {
        assert!(
            start.elapsed().as_secs() < 30,
            "the job worker's build never came"
        );
        std::thread::sleep(std::time::Duration::from_millis(1));
        queries.sync(view, jobs, u32::MAX).unwrap();
    }
}

#[test]
fn a_static_object_that_moves_while_the_job_runs_is_found_where_it_went() {
    // The job builds from a copy of the boxes, so a static object that moves within its cell
    // after the copy must move in the tree that the sync takes too.
    let workers = Workers::start(1);
    let jobs = workers.jobs();
    let mut rng = Rng::new(71);
    let meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(64);
    let mut batches = BatchTable::with_capacity(2);
    large_static_batch(&mut batches, &mut rng);
    let mover = scene.reserve().unwrap();
    scene.set_position(mover, [450.0, 0.0, 0.0]).unwrap();
    scene.set_scale(mover, [4.0; 3]).unwrap();
    scene
        .apply_commands(
            &[Command::create(mover, Handle::NONE, 3, flags::VISIBLE)],
            1,
        )
        .unwrap();
    let gate = Gate::hold(jobs);
    let mut queries = SceneQueries::new();
    for frame in 1..=2u32 {
        if frame == 2 {
            // Far past its old box, in the same cell.
            scene.begin_frame(frame);
            scene.apply_commands(&[], frame).unwrap();
            scene.set_position(mover, [-450.0, 0.0, 0.0]).unwrap();
        }
        scene.update_transforms(jobs);
        batches.update(jobs, frame, scene.cell_table_mut());
        let view = QueryScene {
            scene: &scene,
            batches: &batches,
            meshes: &meshes,
            rows: Default::default(),
        };
        queries.sync(&view, jobs, u32::MAX).unwrap();
        assert!(
            queries.scene_bvh().refining(),
            "frame {frame} walks the Morton tree"
        );
    }
    gate.open();
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &meshes,
        rows: Default::default(),
    };
    settle(&mut queries, &view, jobs);
    let items = brute_items(&scene, &batches, &meshes, u32::MAX);
    let moved = format!("{:?}", Source::Object(scene.resolve(mover).unwrap()));
    for r in 0..20 {
        // Down onto the object's new place, from above every row.
        let x = -450.0 + f64::from(rng.range(-3.0, 3.0));
        let z = f64::from(rng.range(-3.0, 3.0));
        let ray = WorldRay::new([x, 500.0, z], [0.0, -1.0, 0.0]);
        let (want, _) = brute_nearest(&items, &meshes, &ray);
        assert_eq!(want.as_ref().map(|w| &w.0), Some(&moved), "ray {r}");
        let got = queries
            .ask(&view, jobs, |q| q.raycast(&view, &ray, u32::MAX))
            .unwrap();
        assert_eq!(
            got.map(|h| (format!("{:?}", h.source), h.distance.to_bits())),
            want,
            "ray {r}"
        );
    }
}

#[test]
fn a_job_for_an_older_listing_of_the_same_size_is_not_taken() {
    // A listing that changes while the job runs, with the same number of static items, makes the
    // job's tree unused: the sync takes the tree of a job for the new listing.
    let workers = Workers::start(1);
    let jobs = workers.jobs();
    let serial = JobSystem::new(0);
    let mut rng = Rng::new(73);
    let meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(8);
    let mut batches = BatchTable::with_capacity(4);
    large_static_batch(&mut batches, &mut rng);
    let one_row = |batches: &mut BatchTable, at: [f32; 3]| {
        let id = batches.create(1, false, false, 3, 1, 1.0).unwrap();
        batches
            .get_mut(id)
            .unwrap()
            .positions_mut()
            .copy_from_slice(&at);
        id
    };
    let old = one_row(&mut batches, [300.0, 0.0, 0.0]);
    let gate = Gate::hold(jobs);
    let mut queries = SceneQueries::new();
    for frame in 1..=2u32 {
        scene.apply_commands(&[], frame).unwrap();
        if frame == 2 {
            // One static row goes and another comes elsewhere: a new listing of the same size.
            batches.destroy(old, frame, scene.cell_table_mut()).unwrap();
            one_row(&mut batches, [-300.0, 0.0, 0.0]);
        }
        scene.update_transforms(jobs);
        batches.update(jobs, frame, scene.cell_table_mut());
        let view = QueryScene {
            scene: &scene,
            batches: &batches,
            meshes: &meshes,
            rows: Default::default(),
        };
        queries.sync(&view, jobs, u32::MAX).unwrap();
        assert!(
            queries.scene_bvh().refining(),
            "frame {frame} walks the Morton tree"
        );
    }
    let listed = queries.scene_bvh().statics().len();
    gate.open();
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &meshes,
        rows: Default::default(),
    };
    settle(&mut queries, &view, jobs);
    let mut in_frame = SceneQueries::new();
    in_frame.sync(&view, &serial, u32::MAX).unwrap();
    let (taken, built) = (
        queries.scene_bvh().statics(),
        in_frame.scene_bvh().statics(),
    );
    assert_eq!(taken.len(), listed);
    assert_eq!(taken.nodes(), built.nodes());
    assert_eq!(taken.roots(), built.roots());
    let items = brute_items(&scene, &batches, &meshes, u32::MAX);
    for r in 0..20 {
        let x = -300.0 + f64::from(rng.range(-0.5, 0.5));
        let z = f64::from(rng.range(-0.5, 0.5));
        let ray = WorldRay::new([x, 500.0, z], [0.0, -1.0, 0.0]);
        let (want, _) = brute_nearest(&items, &meshes, &ray);
        let got = queries
            .ask(&view, jobs, |q| q.raycast(&view, &ray, u32::MAX))
            .unwrap();
        assert_eq!(
            got.map(|h| (format!("{:?}", h.source), h.distance.to_bits())),
            want,
            "ray {r}"
        );
    }
}

#[test]
fn a_large_static_tree_answers_the_same_while_a_job_worker_builds_it() {
    // A rebuild of a large static tree walks a Morton tree until a job worker's SAH build is
    // taken. Rays find the same nearest hits as brute force all the while, a rebuild that comes
    // while a build runs makes that build's tree unused, and the tree that a sync takes is the
    // one that a SAH build in the frame makes.
    let workers = Workers::start(2);
    let jobs = workers.jobs();
    let serial = null3d_core::jobs::JobSystem::new(0);
    let mut rng = Rng::new(47);
    let meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(512);
    let mut batches = BatchTable::with_capacity(4);
    let rows = SAH_ON_FRAME_ITEMS + 4_000;
    // Cubes, whose few triangles keep the brute-force answers quick. Each odd row stands where
    // the row before it stands, so a ray that hits one hits both at the same distance, and the
    // hit that a query reports must not depend on which tree it walks.
    let static_rows = batches.create(rows, false, false, 3, 1, 1.0).unwrap();
    let batch = batches.get_mut(static_rows).unwrap();
    let mut p = [0.0f32; 3];
    for r in 0..rows as usize {
        if r % 2 == 0 {
            p = std::array::from_fn(|_| rng.range(-600.0, 600.0));
        }
        batch.positions_mut()[r * 3..r * 3 + 3].copy_from_slice(&p);
    }
    let mut ties = 0;
    let mut live = Vec::new();
    let mut commands = Vec::new();
    for _ in 0..200 {
        let h = scene.reserve().unwrap();
        let p: [f32; 3] = std::array::from_fn(|_| rng.range(-600.0, 600.0));
        scene.set_position(h, p).unwrap();
        scene.set_scale(h, [4.0; 3]).unwrap();
        commands.push(Command::create(
            h,
            Handle::NONE,
            1 + rng.below(3),
            flags::VISIBLE,
        ));
        live.push(h);
    }
    scene.apply_commands(&commands, 1).unwrap();
    let mut queries = SceneQueries::new();
    let mut in_frame = SceneQueries::new();
    let check = |queries: &mut SceneQueries,
                 scene: &SceneStorage,
                 batches: &BatchTable,
                 rng: &mut Rng,
                 ties: &mut u32,
                 what: &str| {
        let view = QueryScene {
            scene,
            batches,
            meshes: &meshes,
            rows: Default::default(),
        };
        let items = brute_items(scene, batches, &meshes, u32::MAX);
        for r in 0..12 {
            let target = &items[rng.below(items.len() as u32) as usize];
            let goal = world_point(target.coords, &target.matrix);
            let origin: [f64; 3] =
                std::array::from_fn(|k| goal[k] + f64::from(rng.range(-300.0, 300.0)));
            let direction: [f32; 3] = std::array::from_fn(|k| (goal[k] - origin[k]) as f32);
            let len = direction.iter().map(|v| v * v).sum::<f32>().sqrt();
            let ray = WorldRay::new(origin, direction.map(|v| v / len));
            let (want, tied) = brute_nearest(&items, &meshes, &ray);
            let got = queries
                .ask(&view, jobs, |q| q.raycast(&view, &ray, u32::MAX))
                .unwrap();
            assert_eq!(
                got.map(|h| (format!("{:?}", h.source), h.distance.to_bits())),
                want,
                "{what}, ray {r}"
            );
            *ties += u32::from(tied);
        }
    };
    // Syncs until the job worker's tree is taken, waiting on the native thread between syncs.
    #[allow(clippy::disallowed_methods)]
    let settle = |queries: &mut SceneQueries, scene: &SceneStorage, batches: &BatchTable| {
        let view = QueryScene {
            scene,
            batches,
            meshes: &meshes,
            rows: Default::default(),
        };
        let start = std::time::Instant::now();
        while queries.scene_bvh().refining() {
            assert!(
                start.elapsed().as_secs() < 30,
                "the job worker's build never came"
            );
            std::thread::sleep(std::time::Duration::from_millis(1));
            queries.sync(&view, jobs, u32::MAX).unwrap();
        }
    };
    for frame in 1..=3u32 {
        if frame > 1 {
            // An object goes, and a new batch comes, so the next sync lists the scene and
            // rebuilds the static tree.
            scene.begin_frame(frame);
            let k = rng.below(live.len() as u32) as usize;
            scene
                .apply_commands(&[Command::destroy(live.swap_remove(k))], frame)
                .unwrap();
            let added = batches.create(1, false, false, 2, 1, 1.0).unwrap();
            let p: [f32; 3] = std::array::from_fn(|_| rng.range(-600.0, 600.0));
            batches
                .get_mut(added)
                .unwrap()
                .positions_mut()
                .copy_from_slice(&p);
        }
        scene.update_transforms(jobs);
        batches.update(jobs, frame, scene.cell_table_mut());
        let view = QueryScene {
            scene: &scene,
            batches: &batches,
            meshes: &meshes,
            rows: Default::default(),
        };
        queries.sync(&view, jobs, u32::MAX).unwrap();
        assert!(
            queries.scene_bvh().refining(),
            "frame {frame} builds a Morton tree first"
        );
        check(
            &mut queries,
            &scene,
            &batches,
            &mut rng,
            &mut ties,
            &format!("frame {frame}, Morton tree"),
        );
        // The second frame rebuilds again before its job's tree is taken.
        if frame == 2 {
            continue;
        }
        settle(&mut queries, &scene, &batches);
        check(
            &mut queries,
            &scene,
            &batches,
            &mut rng,
            &mut ties,
            &format!("frame {frame}, SAH tree"),
        );
        in_frame.sync(&view, &serial, u32::MAX).unwrap();
        assert!(!in_frame.scene_bvh().refining());
        let (taken, built) = (
            queries.scene_bvh().statics(),
            in_frame.scene_bvh().statics(),
        );
        assert_eq!(taken.nodes(), built.nodes(), "frame {frame}");
        assert_eq!(taken.roots(), built.roots(), "frame {frame}");
    }
    assert!(ties > 10, "{ties} rays hit two rows at the same distance");
}

/// A query after a late transform update in the same frame sees the late moves of static
/// objects, and a query in the next frame's update sees the batches' update.
#[test]
fn queries_follow_late_updates_and_batch_updates() {
    let workers = Workers::start(2);
    let jobs = workers.jobs();
    let mut rng = Rng::new(5);
    let meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(16);
    let mut batches = BatchTable::with_capacity(2);
    let mut queries = SceneQueries::new();
    let h = scene.reserve().unwrap();
    scene.set_position(h, [0.0, 0.0, -10.0]).unwrap();
    scene.set_local_radius(h, 2.0).unwrap();
    scene
        .apply_commands(&[Command::create(h, Handle::NONE, 3, flags::VISIBLE)], 1)
        .unwrap();
    scene.update_transforms(jobs);
    let batch = batches.create(1, false, false, 3, 1, 2.0).unwrap();
    batches.get_mut(batch).unwrap().positions_mut()[..3].copy_from_slice(&[5.0, 0.0, -10.0]);
    let forward = WorldRay::new([0.0; 3], [0.0, 0.0, -1.0]);
    let right = WorldRay::new([5.0, 0.0, 0.0], [0.0, 0.0, -1.0]);
    let distance = |queries: &mut SceneQueries, scene: &SceneStorage, batches: &BatchTable, ray| {
        let view = QueryScene {
            scene,
            batches,
            meshes: &meshes,
            rows: Default::default(),
        };
        queries.sync(&view, jobs, u32::MAX).unwrap();
        queries
            .ask(&view, jobs, |q| q.raycast(&view, &ray, u32::MAX))
            .unwrap()
            .map(|h| h.distance)
    };
    // The batch has not updated yet, so its row is not in the trees.
    assert_eq!(distance(&mut queries, &scene, &batches, forward), Some(9.0));
    assert_eq!(distance(&mut queries, &scene, &batches, right), None);
    // A late move of the static object in the same frame.
    scene.set_position(h, [0.0, 0.0, -20.0]).unwrap();
    scene.update_late_transforms();
    assert_eq!(
        distance(&mut queries, &scene, &batches, forward),
        Some(19.0)
    );
    batches.update(jobs, 1, scene.cell_table_mut());
    assert_eq!(distance(&mut queries, &scene, &batches, right), Some(9.0));
    // The static row moves when marked dirty.
    let rows = batches.get_mut(batch).unwrap();
    rows.positions_mut()[2] = -30.0;
    rows.mark_dirty(0, 1).unwrap();
    scene.begin_frame(2);
    scene.update_transforms(jobs);
    batches.update(jobs, 2, scene.cell_table_mut());
    assert_eq!(distance(&mut queries, &scene, &batches, right), Some(29.0));
    // No active rows: nothing to find.
    batches.get_mut(batch).unwrap().set_active_count(0).unwrap();
    scene.begin_frame(3);
    scene.update_transforms(jobs);
    batches.update(jobs, 3, scene.cell_table_mut());
    assert_eq!(distance(&mut queries, &scene, &batches, right), None);
    // A destroyed batch leaves the trees.
    batches.get_mut(batch).unwrap().set_active_count(1).unwrap();
    batches.update(jobs, 3, scene.cell_table_mut());
    assert_eq!(distance(&mut queries, &scene, &batches, right), Some(29.0));
    batches.destroy(batch, 3, scene.cell_table_mut()).unwrap();
    assert_eq!(distance(&mut queries, &scene, &batches, right), None);
}

/// A query that tests every face finds a surface that encloses the ray's origin, and says that it
/// met the surface's back. A light probe bake reads it to find the probes inside geometry.
#[test]
fn a_query_that_tests_every_face_finds_the_inside_of_a_box() {
    let workers = Workers::start(1);
    let jobs = workers.jobs();
    let mut rng = Rng::new(9);
    let meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(4);
    let batches = BatchTable::with_capacity(1);
    let mut queries = SceneQueries::new();
    let boxed = scene.reserve().unwrap();
    scene.set_local_radius(boxed, 2.0).unwrap();
    scene
        .apply_commands(
            &[Command::create(boxed, Handle::NONE, 3, flags::VISIBLE)],
            1,
        )
        .unwrap();
    scene.update_transforms(jobs);
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &meshes,
        rows: Default::default(),
    };
    queries.sync(&view, jobs, u32::MAX).unwrap();
    let inside = WorldRay::new([0.0; 3], [0.0, 0.0, 1.0]);
    // The material draws front faces only, so a ray that starts inside the box meets nothing.
    let missed = queries.ask(&view, jobs, |q| q.raycast(&view, &inside, u32::MAX));
    assert!(missed.unwrap().is_none());
    // A query that tests every face meets the inside of the box, whose back faces it.
    queries.set_all_faces(true);
    let hit = queries
        .ask(&view, jobs, |q| q.raycast(&view, &inside, u32::MAX))
        .unwrap()
        .expect("the box encloses the ray's origin");
    assert!(hit.back_facing);
    assert_eq!(hit.distance, 1.0);
    // A ray from outside meets the front of the same box, with or without both faces.
    let outside = WorldRay::new([0.0, 0.0, -10.0], [0.0, 0.0, 1.0]);
    let hit = queries
        .raycast(&view, &outside, u32::MAX)
        .expect("the ray reaches the box");
    assert!(!hit.back_facing);
    assert_eq!(hit.distance, 9.0);
}

/// A static object that a late update moves right after a query keeps its new place in the
/// queries of later frames, as a door that a sketch opens in `onLateUpdate` after a raycast.
#[test]
fn a_late_move_after_a_query_counts_in_later_frames() {
    let workers = Workers::start(2);
    let jobs = workers.jobs();
    let mut rng = Rng::new(5);
    let meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(4);
    let batches = BatchTable::with_capacity(1);
    let mut queries = SceneQueries::new();
    let door = scene.reserve().unwrap();
    scene.set_position(door, [0.0, 0.0, -10.0]).unwrap();
    scene.set_local_radius(door, 2.0).unwrap();
    scene
        .apply_commands(&[Command::create(door, Handle::NONE, 3, flags::VISIBLE)], 1)
        .unwrap();
    scene.update_transforms(jobs);
    let mut distance = |scene: &SceneStorage, height: f64| {
        let view = QueryScene {
            scene,
            batches: &batches,
            meshes: &meshes,
            rows: Default::default(),
        };
        queries.sync(&view, jobs, u32::MAX).unwrap();
        let forward = WorldRay::new([0.0, height, 0.0], [0.0, 0.0, -1.0]);
        queries
            .ask(&view, jobs, |q| q.raycast(&view, &forward, u32::MAX))
            .unwrap()
            .map(|h| h.distance)
    };
    // In frame 1's late update: a query, then the move up, out of the box the trees held.
    assert_eq!(distance(&scene, 0.0), Some(9.0));
    scene.set_position(door, [0.0, 50.0, -10.0]).unwrap();
    scene.update_late_transforms();
    // The next frames move nothing, and their queries find the door where it went.
    for frame in 2..5 {
        scene.begin_frame(frame);
        scene.update_transforms(jobs);
        assert_eq!(distance(&scene, 50.0), Some(9.0), "frame {frame}");
        assert_eq!(distance(&scene, 0.0), None, "frame {frame}");
    }
    // A query after the late update of the same frame finds it too.
    scene.set_position(door, [0.0, -50.0, -10.0]).unwrap();
    scene.update_late_transforms();
    assert_eq!(distance(&scene, -50.0), Some(9.0));
    assert_eq!(distance(&scene, 50.0), None);
}

/// A batch's rays that are not rays, such as one with a direction of length 0, miss, and the
/// others find their hits.
#[test]
fn missing_rays_of_a_batch_miss() {
    let workers = Workers::start(2);
    let jobs = workers.jobs();
    let mut rng = Rng::new(6);
    let meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(4);
    let batches = BatchTable::with_capacity(1);
    let mut queries = SceneQueries::new();
    let h = scene.reserve().unwrap();
    scene.set_position(h, [0.0, 0.0, -10.0]).unwrap();
    scene.set_local_radius(h, 2.0).unwrap();
    scene
        .apply_commands(&[Command::create(h, Handle::NONE, 3, flags::VISIBLE)], 1)
        .unwrap();
    scene.update_transforms(jobs);
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &meshes,
        rows: Default::default(),
    };
    queries.sync(&view, jobs, u32::MAX).unwrap();
    let directions = [
        [0.0, 0.0, -1.0],
        [0.0; 3],
        [0.0, 0.0, -1e-200],
        [f64::NAN; 3],
    ];
    let ray = |i: u32| WorldRay::toward([0.0; 3], directions[i as usize]);
    let found = queries
        .ask(&view, jobs, |q| {
            let hits = q.raycast_batch(&view, jobs, 4, &ray, u32::MAX).unwrap();
            hits.iter()
                .map(|hit| hit.map(|h| h.distance))
                .collect::<Vec<_>>()
        })
        .unwrap();
    assert_eq!(found, [Some(9.0), None, Some(9.0), None]);
}

/// Before the first frame's transform update nothing has a place, so queries find nothing.
#[test]
fn queries_before_the_first_frame_find_nothing() {
    let mut rng = Rng::new(9);
    let meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(4);
    let batches = BatchTable::with_capacity(1);
    let h = scene.reserve().unwrap();
    scene.set_position(h, [0.0, 0.0, -5.0]).unwrap();
    let jobs = null3d_core::jobs::JobSystem::new(0);
    let mut queries = SceneQueries::new();
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &meshes,
        rows: Default::default(),
    };
    queries.sync(&view, &jobs, u32::MAX).unwrap();
    let ray = WorldRay::new([0.0; 3], [0.0, 0.0, -1.0]);
    assert!(queries.raycast(&view, &ray, u32::MAX).is_none());
    assert!(
        queries
            .overlap_sphere(&view, [0.0; 3], 100.0, u32::MAX)
            .is_empty()
    );
}

/// Runs a query that meets every item of a scene near the origin, which builds every tree.
fn build_all(queries: &mut SceneQueries, view: &QueryScene<'_, Meshes>, jobs: &JobSystem) {
    queries
        .ask(view, jobs, |q| {
            q.overlap_sphere(view, [0.0; 3], 1e4, u32::MAX).len()
        })
        .unwrap();
}

/// A query builds the trees of the meshes whose boxes it meets on its layers, and no others. Each
/// kind of query finds a mesh whose tree no query has built yet.
#[test]
fn a_query_builds_the_trees_it_needs_alone() {
    let workers = Workers::start(2);
    let jobs = workers.jobs();
    let mut rng = Rng::new(41);
    let meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(4);
    let batches = BatchTable::with_capacity(1);
    let mut commands = Vec::new();
    // The sphere on another layer and the box stand on the ray, and the terrain far beside it.
    for (mesh, position, layers) in [
        (1, [0.0, 0.0, -10.0], 0b10),
        (2, [500.0, 0.0, 0.0], 0b1),
        (3, [0.0, 0.0, -20.0], 0b1),
    ] {
        let h = scene.reserve().unwrap();
        scene.set_position(h, position).unwrap();
        commands.push(Command::create(h, Handle::NONE, mesh, flags::VISIBLE));
        commands.push(Command::set_layers(h, layers));
    }
    scene.apply_commands(&commands, 1).unwrap();
    scene.update_transforms(jobs);
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &meshes,
        rows: Default::default(),
    };
    let ray = WorldRay::new([0.0; 3], [0.0, 0.0, -1.0]);
    let on_box = [0.0, 0.0, -20.0];
    let kinds: [&dyn Fn(&mut SceneQueries) -> usize; 6] = [
        &|q| {
            usize::from(
                q.raycast(&view, &ray, 0b1)
                    .is_some_and(|h| h.distance == 19.0),
            )
        },
        &|q| usize::from(q.raycast_any(&view, &ray, 0b1)),
        &|q| q.raycast_all(&view, &ray, 0b1).len().min(1),
        &|q| {
            let hits = q
                .raycast_batch(&view, jobs, 1, &|_| Some(ray), 0b1)
                .unwrap();
            hits.iter().flatten().count()
        },
        &|q| q.overlap_sphere(&view, on_box, 1.0, 0b1).len(),
        &|q| {
            q.overlap_box(&view, on_box, on_box.map(|v| v + 1.0), 0b1)
                .len()
        },
    ];
    for (kind, query) in kinds.iter().enumerate() {
        let mut queries = SceneQueries::new();
        queries.sync(&view, jobs, u32::MAX).unwrap();
        assert_eq!(queries.ask(&view, jobs, query).unwrap(), 1, "kind {kind}");
        let built = [1, 2, 3].map(|mesh| queries.mesh_bvh(mesh).is_some());
        assert_eq!(built, [false, false, true], "kind {kind}");
    }
}

/// The trees hold the rows of a batch only once a query names one of its layers, and a batch that
/// moves to such a layer joins them.
#[test]
fn batches_on_layers_that_no_query_names_stay_out_of_the_trees() {
    let workers = Workers::start(1);
    let jobs = workers.jobs();
    let meshes = meshes(&mut Rng::new(43));
    let mut scene = SceneStorage::with_capacity(4);
    let mut batches = BatchTable::with_capacity(2);
    let id = batches.create(5, false, false, 3, 1, 1.0).unwrap();
    let batch = batches.get_mut(id).unwrap();
    batch.set_layers(0b10);
    for r in 0..5 {
        batch.positions_mut()[r * 3 + 2] = -10.0 - r as f32;
    }
    scene.begin_frame(1);
    scene.update_transforms(jobs);
    batches.update(jobs, 1, scene.cell_table_mut());
    let ray = WorldRay::new([0.0; 3], [0.0, 0.0, -1.0]);
    let mut queries = SceneQueries::new();
    let mut look = |batches: &BatchTable, layers: u32| {
        let view = QueryScene {
            scene: &scene,
            batches,
            meshes: &meshes,
            rows: Default::default(),
        };
        queries.sync(&view, jobs, layers).unwrap();
        let hit = queries.ask(&view, jobs, |q| q.raycast(&view, &ray, layers));
        let hit = hit.unwrap().map(|h| h.distance);
        (hit, queries.scene_bvh().statics().len())
    };
    assert_eq!(look(&batches, 0b1), (None, 0));
    assert_eq!(look(&batches, 0b10), (Some(9.0), 5));
    // The rows stay for the next query of their layer.
    assert_eq!(look(&batches, 0b1), (None, 5));
    batches.get_mut(id).unwrap().set_layers(0b100);
    assert_eq!(look(&batches, 0b1), (None, 0));
    batches.get_mut(id).unwrap().set_layers(0b1);
    assert_eq!(look(&batches, 0b1), (Some(9.0), 5));
}

/// A stored tree's bytes with every box grown on each side: still a tree for the mesh, since each
/// box still holds what lies under it, but with bytes that no build of the mesh gives.
fn grown_tree(bytes: &[u8], by: f32) -> Vec<u8> {
    let mut out = bytes.to_vec();
    let mut grow = |at: usize, sign: f32| {
        let v = f32::from_le_bytes(std::array::from_fn(|i| out[at + i]));
        out[at..at + 4].copy_from_slice(&(v + sign * by).to_le_bytes());
    };
    // The header's box: three minimum floats, then three maximum floats.
    for k in 0..3 {
        grow(24 + k * 4, -1.0);
        grow(36 + k * 4, 1.0);
    }
    // Each node, as many as the header counts: its children's minimums, four floats per axis,
    // then their maximums.
    let nodes = u32::from_le_bytes(std::array::from_fn(|i| bytes[12 + i])) as usize;
    for node in 0..nodes {
        let at = HEADER_BYTES + node * NODE_BYTES;
        for f in 0..12 {
            grow(at + f * 4, -1.0);
            grow(at + 48 + f * 4, 1.0);
        }
    }
    out
}

/// A mesh given a stored tree before its first query keeps that tree, and the tree answers rays as
/// brute force does. A mesh that already has a tree keeps its own.
#[test]
fn stored_trees_take_the_place_of_builds() {
    let workers = Workers::start(2);
    let jobs = workers.jobs();
    let mut rng = Rng::new(17);
    let meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(4);
    let batches = BatchTable::with_capacity(1);
    let mut queries = SceneQueries::new();
    let mut commands = Vec::new();
    for (mesh, position) in [(1, [-6.0, 1.0, 0.0]), (2, [0.0, 0.0, 0.0])] {
        let h = scene.reserve().unwrap();
        scene.set_position(h, position).unwrap();
        scene.set_local_radius(h, 0.25).unwrap();
        commands.push(Command::create(h, Handle::NONE, mesh, flags::VISIBLE));
    }
    scene.apply_commands(&commands, 1).unwrap();
    scene.update_transforms(jobs);
    let terrain = meshes.mesh(2).unwrap();
    let built = MeshBvh::build(&terrain).unwrap().to_bytes();
    let stored = grown_tree(&built, 0.25);
    assert_ne!(stored, built);
    let tree = MeshBvh::from_bytes(&stored, &terrain).unwrap();
    queries.store_mesh_bvh(2, tree).unwrap();
    // Mesh id 0 names no mesh, and is left alone.
    queries.store_mesh_bvh(0, MeshBvh::default()).unwrap();
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &meshes,
        rows: Default::default(),
    };
    queries.sync(&view, jobs, u32::MAX).unwrap();
    build_all(&mut queries, &view, jobs);
    assert_eq!(queries.mesh_bvh(2).unwrap().to_bytes(), stored);
    let sphere = MeshBvh::build(&meshes.mesh(1).unwrap()).unwrap().to_bytes();
    assert_eq!(queries.mesh_bvh(1).unwrap().to_bytes(), sphere);
    // A tree stored after a query built one leaves the built tree in place.
    let late = MeshBvh::from_bytes(&grown_tree(&sphere, 0.5), &meshes.mesh(1).unwrap()).unwrap();
    queries.store_mesh_bvh(1, late).unwrap();
    queries.sync(&view, jobs, u32::MAX).unwrap();
    assert_eq!(queries.mesh_bvh(1).unwrap().to_bytes(), sphere);
    let items = brute_items(&scene, &batches, &meshes, u32::MAX);
    let mut hits = 0;
    for _ in 0..400 {
        let origin = [
            f64::from(rng.range(-12.0, 12.0)),
            f64::from(rng.range(3.0, 10.0)),
            f64::from(rng.range(-4.0, 12.0)),
        ];
        let target = [
            rng.range(-7.0, 8.0),
            rng.range(0.0, 2.0),
            rng.range(-1.0, 8.0),
        ];
        let d: [f32; 3] = std::array::from_fn(|k| target[k] - origin[k] as f32);
        let ray = WorldRay::new(origin, d);
        let found = queries.raycast(&view, &ray, u32::MAX).map(|h| h.distance);
        assert_eq!(found, brute_closest(&items, &meshes, &ray));
        hits += u32::from(found.is_some());
    }
    assert!(hits > 200, "{hits} of 400 rays hit");
}

/// A removed mesh's tree goes, and the next mesh with its id gets a tree of its own at the next
/// query: a stored one when it brings one, or one built for it.
#[test]
fn a_removed_mesh_gives_its_tree_to_the_next_mesh_with_its_id() {
    let workers = Workers::start(2);
    let jobs = workers.jobs();
    let mut rng = Rng::new(23);
    let mut meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(4);
    let batches = BatchTable::with_capacity(1);
    let mut queries = SceneQueries::new();
    let build = |meshes: &Meshes, id: u32| MeshBvh::build(&meshes.mesh(id).unwrap()).unwrap();
    let h = scene.reserve().unwrap();
    scene.set_local_radius(h, 2.0).unwrap();
    let create = [Command::create(h, Handle::NONE, 1, flags::VISIBLE)];
    scene.apply_commands(&create, 1).unwrap();
    scene.update_transforms(jobs);
    let sync = |queries: &mut SceneQueries, meshes: &Meshes| {
        let view = QueryScene {
            scene: &scene,
            batches: &batches,
            meshes,
            rows: Default::default(),
        };
        queries.sync(&view, jobs, u32::MAX).unwrap();
        build_all(queries, &view, jobs);
    };
    sync(&mut queries, &meshes);
    let sphere = build(&meshes, 1).to_bytes();
    assert_eq!(queries.mesh_bvh(1).unwrap().to_bytes(), sphere);
    // Mesh 1 goes, and the box takes its id.
    queries.forget_meshes(&[1, 99]);
    assert!(queries.mesh_bvh(1).is_none());
    meshes.meshes.swap(0, 2);
    sync(&mut queries, &meshes);
    assert_eq!(
        queries.mesh_bvh(1).unwrap().to_bytes(),
        build(&meshes, 1).to_bytes()
    );
    // The terrain takes the id next, with a tree that its file stored.
    queries.forget_meshes(&[1]);
    meshes.meshes.swap(0, 1);
    let stored = grown_tree(&build(&meshes, 1).to_bytes(), 0.25);
    let tree = MeshBvh::from_bytes(&stored, &meshes.mesh(1).unwrap()).unwrap();
    queries.store_mesh_bvh(1, tree).unwrap();
    sync(&mut queries, &meshes);
    assert_eq!(queries.mesh_bvh(1).unwrap().to_bytes(), stored);
}

/// A ray of a batch costs far more than a row of an instance batch's update, so a batch on the
/// job workers counts each ray as the rows that take as long.
#[test]
fn a_ray_batch_hands_out_each_ray_as_370_rows() {
    const RAYS: u32 = 200;
    let workers = Workers::start(2);
    let jobs = workers.jobs();
    let mut rng = Rng::new(6);
    let meshes = meshes(&mut rng);
    let mut scene = SceneStorage::with_capacity(4);
    let batches = BatchTable::with_capacity(1);
    let mut queries = SceneQueries::new();
    let h = scene.reserve().unwrap();
    scene.set_position(h, [0.0, 0.0, -10.0]).unwrap();
    scene.set_local_radius(h, 2.0).unwrap();
    scene
        .apply_commands(&[Command::create(h, Handle::NONE, 3, flags::VISIBLE)], 1)
        .unwrap();
    scene.update_transforms(jobs);
    let view = QueryScene {
        scene: &scene,
        batches: &batches,
        meshes: &meshes,
        rows: Default::default(),
    };
    queries.sync(&view, jobs, u32::MAX).unwrap();
    let ray = |_: u32| WorldRay::toward([0.0; 3], [0.0, 0.0, -1.0]);
    jobs.take_handed_work();
    queries
        .raycast_batch(&view, jobs, RAYS, &ray, u32::MAX)
        .unwrap();
    assert_eq!(jobs.take_handed_work(), RAYS * 370);
}
