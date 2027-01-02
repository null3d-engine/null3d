//! Queries over a scene: raycasts and overlap tests against the triangles of its objects and
//! instance rows.
//!
//! [`SceneQueries`] keeps the scene's trees ([`SceneBvh`]) and one tree per mesh. Each query
//! first syncs them with [`SceneQueries::sync`], which costs nothing more in the same frame. A
//! query then walks the scene's trees to the items whose boxes it meets, and tests each item's
//! triangles through its mesh's tree, in the mesh's own space.
//!
//! # What a query tests
//!
//! - Items whose layer mask shares a bit with the query's mask. Hidden objects never count.
//! - Each triangle as its material draws it: front faces only, or both faces for a
//!   double-sided material, as three.js's `Raycaster` tests a material's `side`.
//! - Positions of the scene's last world output: the frame's transform update and any late
//!   update, and each batch's last update.
//! - The rows of sprite, point and line batches as they draw, through the query's camera and
//!   three.js's thresholds ([`RowQuery`]); see [`super::rows`]. Overlap queries do not find them.
//!
//! An overlap query finds the items with a triangle inside the volume or crossing its
//! surface. A volume inside a closed mesh, which touches none of its triangles, does not find
//! it.
//!
//! # Mesh trees
//!
//! A sync measures the box of each new mesh. A mesh's tree waits until a query meets the box of
//! an item that draws the mesh: [`SceneQueries::ask`] runs the query, builds the trees that it
//! asked for on the job workers, and runs it again. So a mesh that no query comes near costs no
//! tree, and the first query near a mesh pays for its tree. A removed mesh's tree goes with it
//! ([`SceneQueries::forget_meshes`]), and the next mesh with its id gets a tree of its own. A mesh
//! from a model file can bring the tree that the asset tool stored
//! ([`SceneQueries::store_mesh_bvh`]), which queries then use instead of building one. A mesh
//! whose vertices change loses its tree and its box too ([`SceneQueries::mesh_changed`]).
//!
//! A large mesh's tree takes longer than a frame to build, so a single ray also looks ahead
//! ([`SceneQueries::look_ahead`]). A job worker builds the trees of the meshes that the ray, made
//! longer, meets past its end, between frames, from a copy of their stored positions, and the
//! next sync takes them. A ray that moves with the camera then finds built the trees of the meshes
//! that it comes to.

use std::cell::UnsafeCell;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};

use super::mesh::{MeshBvh, MeshCopy, Side, Triangles};
use super::rows::{RowQuery, RowShape, row_raycast};
use super::scene::{NO_MESH, SceneBvh, Source};
use super::top::{WorldRay, cell_centre};
use super::{Aabb, Ray, Reach, comes_first};
use crate::CoreError;
use crate::instances::{BatchTable, InstanceBatch};
use crate::jobs::{BackgroundTask, JobSystem, WorkerId};
use crate::math::{Affine, invert64};
use crate::scene::SceneStorage;
use crate::shared::SharedMut;

/// Rays per chunk of [`SceneQueries::raycast_batch`] on the job workers.
pub const RAY_CHUNK: u32 = 64;

/// The work of one ray of a batch, counted as the rows of an instance batch's update that take
/// as long on one thread, in the core's benchmarks. The host counts handed-out work in rows.
const RAY_WORK: u32 = 370;

/// The states of a mesh's tree: none yet, none and a query asked for it, and built.
const NO_TREE: u8 = 0;
const WANTED: u8 = 1;
const BUILT: u8 = 2;

/// The most meshes, and the most triangles in all, whose trees one look ahead builds.
const AHEAD_MESHES: usize = 8;
const AHEAD_TRIANGLES: u32 = 1 << 18;

/// How far a look ahead reaches along a ray, in the ray's lengths, and its least and most reach
/// in metres.
const AHEAD_LENGTHS: f32 = 32.0;
const AHEAD_NEAREST: f32 = 2.0;
const AHEAD_FARTHEST: f32 = 32.0;

/// The lists of a build of mesh trees ahead of the queries (see [`SceneQueries::look_ahead`]),
/// which each build fills again, so they grow only past the largest copy so far.
#[derive(Debug, Default)]
struct AheadLists {
    /// Each mesh's id, and its triangles' generation at the copy.
    meshes: Vec<[u32; 2]>,
    /// The meshes' copies, in the order of `meshes`.
    copy: MeshCopy,
    /// Each mesh's tree, or `None` where memory refused its build.
    trees: Vec<Option<MeshBvh>>,
}

/// Mesh trees that a job worker builds ahead of the queries, in lists that the builds reuse.
///
/// The lists pass from thread to thread with no lock, so the thread that syncs never waits:
/// the worker alone touches them while `busy` is set, and clears it with release order once it
/// is done. The syncing thread touches them only after it reads `busy` clear, with acquire order.
#[derive(Debug, Default)]
struct Ahead {
    lists: UnsafeCell<AheadLists>,
    busy: AtomicBool,
}

// SAFETY: `busy` orders every access to `lists`, as the type's note says, so no two threads touch
// them at once.
unsafe impl Sync for Ahead {}

/// The background task of an [`Ahead`]: its argument is the address of a reference to it, which
/// the task takes over.
fn run_ahead(arg: u64, _: WorkerId) {
    // SAFETY: `SceneQueries::look_ahead` made the address with `Arc::into_raw` for this one task.
    let ahead = unsafe { Arc::from_raw(arg as usize as *const Ahead) };
    // SAFETY: while `busy` is set, only this task touches the lists (see `Ahead`).
    let AheadLists {
        meshes,
        copy,
        trees,
    } = unsafe { &mut *ahead.lists.get() };
    for k in 0..meshes.len() {
        // The list holds room for every mesh, so it never grows here.
        trees.push(MeshBvh::build(&copy.mesh(k)).ok());
    }
    ahead.busy.store(false, Ordering::Release);
}

/// The triangle of a hit on a row of a sprite, point or line batch, which has none.
pub const NO_TRIANGLE: u32 = u32::MAX;

/// The meshes and materials that queries test: each mesh's triangles, in the mesh's own space,
/// and the faces each material draws. Mesh ids run from 1 to [`QueryMeshes::count`].
pub trait QueryMeshes: Sync {
    /// A mesh's triangles.
    type Mesh<'a>: Triangles + Sync
    where
        Self: 'a;

    /// The number of meshes.
    fn count(&self) -> u32;

    /// The triangles of mesh `id`, or `None` for an id that names no mesh.
    fn mesh(&self, id: u32) -> Option<Self::Mesh<'_>>;

    /// The faces that material `id` draws.
    fn side(&self, material: u32) -> Side;
}

/// Everything a query reads: the scene, its instance batches and its meshes, and what rows of
/// sprite, point and line batches need of it.
pub struct QueryScene<'a, M: QueryMeshes> {
    /// The scene's objects.
    pub scene: &'a SceneStorage,
    /// The scene's instance batches.
    pub batches: &'a BatchTable,
    /// The meshes and materials.
    pub meshes: &'a M,
    /// The camera and the thresholds of sprite, point and line rows.
    pub rows: RowQuery,
}

/// A hit of a query.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct QueryHit {
    /// The object or batch row that the query found.
    pub source: Source,
    /// The distance along the ray, in multiples of its direction; 0 for overlap queries.
    pub distance: f32,
    /// The triangle's index in its mesh; 0 for overlap queries, and [`NO_TRIANGLE`] for a row of
    /// a sprite, point or line batch.
    pub triangle: u32,
    /// Where the ray hit, from the origin of the world.
    pub point: [f64; 3],
    /// The unit normal of the triangle in the world, on the side that faces the ray's origin.
    pub normal: [f32; 3],
    /// True when the ray met the back of the triangle: the mesh's outward normal points along the
    /// ray, so the ray's origin lies behind the surface. A query that tests both faces of every
    /// triangle reports this for geometry that encloses the ray's origin, as a light probe inside
    /// a wall is enclosed. A mesh whose transform mirrors it keeps its outside its own: the
    /// outward normal turns by the matrix's determinant's sign, as the mesh's vertex normals do.
    pub back_facing: bool,
    /// The first texture coordinates at the hit, blended across the hit triangle's three corners,
    /// or `None` for a hit on a mesh with no first texture coordinate set, and for a hit on a
    /// sprite, a point or a line.
    pub uv: Option<[f32; 2]>,
    /// The second texture coordinates at the hit, blended across the hit triangle's three corners,
    /// or `None` for a hit on a mesh with no second set, and for a hit on a sprite, a point or a
    /// line.
    pub uv1: Option<[f32; 2]>,
    /// The mesh's interpolated vertex normal at the hit, in the world, or `None` for a hit on a
    /// mesh without vertices' normals, and for a hit on a sprite, a point or a line.
    pub mesh_normal: Option<[f32; 3]>,
}

impl QueryHit {
    /// A hit on `source` with no ray, as overlap queries find them.
    fn overlap(source: Source) -> QueryHit {
        QueryHit {
            source,
            distance: 0.0,
            triangle: 0,
            point: [0.0; 3],
            normal: [0.0; 3],
            back_facing: false,
            uv: None,
            uv1: None,
            mesh_normal: None,
        }
    }
}

/// What a query needs of one item that places a mesh: its world matrix relative to its cell,
/// its mesh and the faces its material draws.
struct Item<'a> {
    matrix: &'a Affine,
    mesh: u32,
    side: Side,
}

/// What a query tests of one item.
enum Target<'a> {
    /// An object, or a row of a batch of meshes.
    Mesh(Item<'a>),
    /// A row of a sprite, point or line batch: its packed matrix, what a ray tests of it, and the
    /// centre of its cell.
    Row {
        matrix: &'a Affine,
        shape: RowShape,
        centre: [f64; 3],
    },
}

/// A ray's hit on one item, before its point and normal are known.
#[derive(Clone, Copy, Debug, Default)]
struct RawHit {
    id: u32,
    t: f32,
    triangle: u32,
    /// The barycentric weights of the hit triangle's second and third corners, or `None` for a
    /// hit on a row of a sprite, point or line batch, which has no triangle. A matrix keeps them,
    /// so the weights of a hit in a mesh's own space weigh the vertices' texture coordinates.
    barycentric: Option<[f32; 2]>,
}

/// The scene's trees, each mesh's tree, and the reused lists that queries fill. See the module
/// documentation.
#[derive(Debug, Default)]
pub struct SceneQueries {
    bvh: SceneBvh,
    /// Each mesh's tree, by mesh id less one, empty until its state is [`BUILT`].
    trees: Vec<MeshBvh>,
    /// The state of each tree in `trees`. Queries on the job workers ask for trees through it.
    states: Vec<AtomicU8>,
    /// True once a query asked for a tree.
    asked: AtomicBool,
    /// The box around each mesh's triangles, by mesh id less one.
    boxes: Vec<Aabb>,
    /// Stored trees of meshes that no sync has seen yet, by mesh id.
    stored: Vec<(u32, MeshBvh)>,
    /// Each mesh's generation, by mesh id less one: it counts the times that the mesh lost its
    /// tree, so a tree built from an older copy of its triangles is not taken.
    generations: Vec<u32>,
    /// The lists of the trees that a job worker builds ahead of the queries, made at the first
    /// look ahead.
    ahead: Option<Arc<Ahead>>,
    /// True from a look ahead that queued a build until the sync that takes its trees.
    ahead_running: bool,
    /// For each mesh, by mesh id less one: the generation that the mesh's measure or the last
    /// look ahead saw, and one more than the generation that a look ahead last built. A look
    /// ahead builds a mesh whose generation was seen before, so a mesh that changes each frame
    /// waits until it holds still, and it builds each generation once, so a build that memory
    /// refused is not tried again.
    ahead_marks: Vec<[u32; 2]>,
    /// The ids of removed meshes whose places in `trees` wait for the next mesh with the id.
    forgotten: Vec<u32>,
    raw: Vec<RawHit>,
    hits: Vec<QueryHit>,
    batch: Vec<Option<QueryHit>>,
    /// True while a query tests both faces of every triangle, whatever its material says.
    all_faces: bool,
}

#[inline(always)]
fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

#[inline(always)]
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline(always)]
fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

/// A point moved by a 3 × 4 matrix, in 64-bit floats.
#[inline(always)]
fn apply(m: &Affine, p: [f32; 3]) -> [f64; 3] {
    std::array::from_fn(|r| {
        f64::from(m[r * 4]) * f64::from(p[0])
            + f64::from(m[r * 4 + 1]) * f64::from(p[1])
            + f64::from(m[r * 4 + 2]) * f64::from(p[2])
            + f64::from(m[r * 4 + 3])
    })
}

/// A triangle's corners moved by `m`, an item's world matrix, into its cell's frame: the
/// corners that overlap queries test.
#[inline(always)]
pub fn triangle_in_cell(m: &Affine, v: &[[f32; 3]; 3]) -> [[f64; 3]; 3] {
    v.map(|p| apply(m, p))
}

/// The squared distance from `p` to the segment from `a` to `b`.
fn segment_distance2(p: [f64; 3], a: [f64; 3], b: [f64; 3]) -> f64 {
    let ab = sub(b, a);
    let ap = sub(p, a);
    let len2 = dot(ab, ab);
    let s = if len2 > 0.0 {
        (dot(ap, ab) / len2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let d = sub(ap, ab.map(|v| v * s));
    dot(d, d)
}

/// True when the sphere touches the triangle: some point of the triangle lies within `radius`
/// of the centre. A triangle with no area is tested as its edges.
pub fn sphere_touches_triangle(center: [f64; 3], radius: f64, v: &[[f64; 3]; 3]) -> bool {
    let r2 = radius * radius;
    let n = cross(sub(v[1], v[0]), sub(v[2], v[0]));
    let n2 = dot(n, n);
    if n2 > 0.0 {
        // Inside the triangle's prism, the nearest point lies on its face.
        let inside = (0..3).all(|k| {
            let (a, b) = (v[k], v[(k + 1) % 3]);
            dot(cross(sub(b, a), sub(center, a)), n) >= 0.0
        });
        if inside {
            let h = dot(sub(center, v[0]), n);
            return h * h <= r2 * n2;
        }
    }
    (0..3).any(|k| segment_distance2(center, v[k], v[(k + 1) % 3]) <= r2)
}

/// True when the triangle touches the box, by the separating axis test of Akenine-Möller
/// ("Fast 3D triangle-box overlap testing", 2001): the box's three axes, the triangle's normal,
/// and the nine cross products of the box's axes with the triangle's edges.
pub fn box_touches_triangle(b: &Aabb, v: &[[f64; 3]; 3]) -> bool {
    let c: [f64; 3] = std::array::from_fn(|k| (f64::from(b.min[k]) + f64::from(b.max[k])) * 0.5);
    let h: [f64; 3] = std::array::from_fn(|k| (f64::from(b.max[k]) - f64::from(b.min[k])) * 0.5);
    let p = v.map(|q| sub(q, c));
    // The box's axes.
    for k in 0..3 {
        let lo = p[0][k].min(p[1][k]).min(p[2][k]);
        let hi = p[0][k].max(p[1][k]).max(p[2][k]);
        if lo > h[k] || hi < -h[k] {
            return false;
        }
    }
    let edges = [sub(p[1], p[0]), sub(p[2], p[1]), sub(p[0], p[2])];
    let separates = |axis: [f64; 3]| {
        let r = h[0] * axis[0].abs() + h[1] * axis[1].abs() + h[2] * axis[2].abs();
        let d = p.map(|q| dot(q, axis));
        let lo = d[0].min(d[1]).min(d[2]);
        let hi = d[0].max(d[1]).max(d[2]);
        lo > r || hi < -r
    };
    // The triangle's plane.
    if separates(cross(edges[0], edges[1])) {
        return false;
    }
    for e in edges {
        for k in 0..3 {
            let mut unit = [0.0; 3];
            unit[k] = 1.0;
            if separates(cross(unit, e)) {
                return false;
            }
        }
    }
    true
}

/// The box around `b`, a box in the frame of an item's cell, in the item's own space; `None`
/// when the item's matrix cannot be inverted.
fn local_box(m: &Affine, b: &Aabb) -> Option<Aabb> {
    let inverse = invert64(&m.map(f64::from))?;
    Some(b.transformed(&inverse.map(|v| v as f32)))
}

/// The unit normal in the world of a triangle that `m` moves, on the side that faces against
/// `direction`, and whether the ray met the triangle's back. The normal moves by the inverse
/// transpose of the matrix, which is the matrix of its cofactors up to a scale; a negative
/// determinant turns that normal toward the mesh's inside, so its sign restores the outside. The
/// normal then turns to face the ray.
fn world_normal(m: &Affine, v: &[[f32; 3]; 3], direction: [f32; 3]) -> ([f32; 3], bool) {
    let p = v.map(|q| q.map(f64::from));
    let n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
    let column = |k: usize| [m[k], m[4 + k], m[8 + k]].map(f64::from);
    let (a0, a1, a2) = (column(0), column(1), column(2));
    let (c0, c1, c2) = (cross(a1, a2), cross(a2, a0), cross(a0, a1));
    let facing = if dot(a0, c0) < 0.0 { -1.0 } else { 1.0 };
    let mut w: [f64; 3] =
        std::array::from_fn(|k| (c0[k] * n[0] + c1[k] * n[1] + c2[k] * n[2]) * facing);
    let back_facing = dot(w, direction.map(f64::from)) > 0.0;
    if back_facing {
        w = w.map(|x| -x);
    }
    let len = dot(w, w).sqrt();
    if len > 0.0 {
        (w.map(|x| (x / len) as f32), back_facing)
    } else {
        ([0.0; 3], back_facing)
    }
}

/// The first texture coordinates at a hit: the triangle's three corners' coordinates, which
/// `corners` gives in the order of [`Triangles::triangle`], blended by `weights`, the barycentric
/// weights of its second and third corners.
#[inline(always)]
fn blend_uv(corners: [[f32; 2]; 3], weights: [f32; 2]) -> [f32; 2] {
    let [u, v] = weights;
    let first = 1.0 - u - v;
    std::array::from_fn(|k| first * corners[0][k] + u * corners[1][k] + v * corners[2][k])
}

/// The unit normal in the world at a hit, from the triangle's three corner normals, which
/// `corners` gives in the order of [`Triangles::triangle`], blended by `weights`, the barycentric
/// weights of its second and third corners. The matrix's inverse transpose turns the blended
/// normal, as it turns a face's, and the result is normalized.
#[inline(always)]
fn blend_normal(m: &Affine, corners: [[f32; 3]; 3], weights: [f32; 2]) -> [f32; 3] {
    let [u, v] = weights;
    let first = 1.0 - u - v;
    let blended: [f64; 3] = std::array::from_fn(|k| {
        f64::from(first * corners[0][k] + u * corners[1][k] + v * corners[2][k])
    });
    let column = |k: usize| [m[k], m[4 + k], m[8 + k]].map(f64::from);
    let (a0, a1, a2) = (column(0), column(1), column(2));
    let (c0, c1, c2) = (cross(a1, a2), cross(a2, a0), cross(a0, a1));
    let facing = if dot(a0, c0) < 0.0 { -1.0 } else { 1.0 };
    let w: [f64; 3] = std::array::from_fn(|k| {
        (c0[k] * blended[0] + c1[k] * blended[1] + c2[k] * blended[2]) * facing
    });
    let len = dot(w, w).sqrt();
    if len > 0.0 {
        w.map(|x| (x / len) as f32)
    } else {
        [0.0; 3]
    }
}

/// The triangles of the meshes with `ids`, together: the work of reading them all.
fn triangles_of<M: QueryMeshes>(meshes: &M, ids: &[u32]) -> u32 {
    ids.iter()
        .filter_map(|&id| meshes.mesh(id).map(|mesh| mesh.count()))
        .fold(0, u32::saturating_add)
}

impl SceneQueries {
    /// Empty trees and lists. They allocate nothing until the first sync.
    pub fn new() -> Self {
        Self::default()
    }

    /// Tests both faces of every triangle from the next query on, whatever its material's side
    /// says, or only the faces that materials draw for none. A caller that finds geometry that
    /// encloses a point sets it for its query and clears it after.
    pub fn set_all_faces(&mut self, all_faces: bool) {
        self.all_faces = all_faces;
    }

    /// Makes room for `hits` hits in the lists that queries fill, so queries that find at most
    /// that many allocate nothing. The lists also grow as queries need, and never shrink.
    ///
    /// # Errors
    /// [`CoreError::OutOfMemory`] when the lists cannot grow.
    pub fn reserve(&mut self, hits: u32) -> Result<(), CoreError> {
        let n = hits as usize;
        let oom = |_| CoreError::OutOfMemory {
            bytes: hits.saturating_mul(std::mem::size_of::<QueryHit>() as u32),
        };
        self.raw
            .try_reserve(n.saturating_sub(self.raw.len()))
            .map_err(oom)?;
        self.hits
            .try_reserve(n.saturating_sub(self.hits.len()))
            .map_err(oom)
    }

    /// The scene's trees.
    pub fn scene_bvh(&self) -> &SceneBvh {
        &self.bvh
    }

    /// The bytes that the mesh trees built so far hold.
    pub fn tree_bytes(&self) -> usize {
        (1..=self.trees.len() as u32)
            .filter_map(|id| self.mesh_bvh(id))
            .map(MeshBvh::memory_bytes)
            .sum()
    }

    /// The tree of mesh `id`, once a query needed it or the mesh brought it.
    pub fn mesh_bvh(&self, id: u32) -> Option<&MeshBvh> {
        let index = id.checked_sub(1)? as usize;
        (self.states.get(index)?.load(Ordering::Relaxed) == BUILT).then(|| &self.trees[index])
    }

    /// Gives mesh `id` a tree that was built before, such as one that a model file stores, which
    /// a sync then uses instead of building one. The caller has checked it against the mesh's
    /// triangles with [`MeshBvh::from_bytes`]. A mesh that has a tree already keeps it: both give
    /// the same hits.
    ///
    /// # Errors
    /// [`CoreError::OutOfMemory`] when the list of stored trees cannot grow.
    pub fn store_mesh_bvh(&mut self, id: u32, tree: MeshBvh) -> Result<(), CoreError> {
        let Some(index) = id.checked_sub(1) else {
            return Ok(());
        };
        if self.mesh_bvh(id).is_some() {
            return Ok(());
        }
        if (index as usize) < self.trees.len() && !self.forgotten.contains(&id) {
            self.set_tree(index as usize, tree);
            return Ok(());
        }
        self.stored
            .try_reserve(1)
            .map_err(|_| CoreError::OutOfMemory {
                bytes: std::mem::size_of::<(u32, MeshBvh)>() as u32,
            })?;
        self.stored.retain(|(m, _)| *m != id);
        self.stored.push((id, tree));
        Ok(())
    }

    fn set_tree(&mut self, index: usize, tree: MeshBvh) {
        self.trees[index] = tree;
        *self.states[index].get_mut() = BUILT;
    }

    /// Frees the trees of the meshes with `ids`, which a removal took out, by their ids that count
    /// from 1. The next mesh with one of the ids gets a tree of its own at a sync.
    pub fn forget_meshes(&mut self, ids: &[u32]) {
        for &id in ids {
            self.stored.retain(|(m, _)| *m != id);
            let Some(tree) = id
                .checked_sub(1)
                .and_then(|index| self.trees.get_mut(index as usize))
            else {
                continue;
            };
            *tree = MeshBvh::default();
            let index = id as usize - 1;
            *self.states[index].get_mut() = NO_TREE;
            self.generations[index] = self.generations[index].wrapping_add(1);
            if !self.forgotten.contains(&id) {
                self.forgotten.push(id);
            }
        }
    }

    /// Drops the tree of the live mesh with id `id`, which counts from 1, after its vertices
    /// changed. The next sync measures its box from the new vertices, and takes the boxes of the
    /// objects that draw the mesh again, and of no others, so the boxes follow it without listing
    /// the scene. A frame without queries pays for neither.
    pub fn mesh_changed(&mut self, id: u32) {
        self.forget_meshes(&[id]);
        self.bvh.mesh_changed(id);
    }

    /// Measures the boxes of the meshes that have none, on the job workers, and brings the
    /// scene's trees up to date (see [`SceneBvh::sync`]). Call it before the queries of a frame,
    /// with the layers that they test. A query on a layer that no sync named misses the instance
    /// batches there.
    ///
    /// # Errors
    /// [`CoreError::OutOfMemory`] when a tree cannot grow. Queries then find nothing until a
    /// sync succeeds.
    pub fn sync<M: QueryMeshes>(
        &mut self,
        view: &QueryScene<'_, M>,
        jobs: &JobSystem,
        layers: u32,
    ) -> Result<(), CoreError> {
        self.bvh.want_layers(layers);
        self.take_ahead(jobs);
        self.measure_meshes(view.meshes, jobs, true)?;
        let boxes = &self.boxes;
        let bounds = |mesh: u32| match mesh.checked_sub(1) {
            Some(i) => boxes.get(i as usize).copied().unwrap_or(Aabb::EMPTY),
            None => Aabb::EMPTY,
        };
        self.bvh.sync(view.scene, view.batches, jobs, &bounds)
    }

    /// Answers `query` after a sync. Where the query meets a mesh that has no tree yet, this
    /// builds the tree and runs the query again, so `query` can run more than once and must give
    /// its answer afresh each time. A query that runs outside this call misses such meshes.
    ///
    /// # Errors
    /// [`CoreError::OutOfMemory`] when a tree cannot grow. The next query that needs the tree
    /// tries again.
    pub fn ask<M: QueryMeshes, R>(
        &mut self,
        view: &QueryScene<'_, M>,
        jobs: &JobSystem,
        mut query: impl FnMut(&mut Self) -> R,
    ) -> Result<R, CoreError> {
        loop {
            let answer = query(self);
            if !std::mem::take(self.asked.get_mut()) {
                return Ok(answer);
            }
            self.build_wanted(view.meshes, jobs)?;
        }
    }

    /// Measures the box of each mesh created since the last call or sync, on the job workers. The
    /// engine calls it each frame, so a load spreads the passes over the frames that make the
    /// meshes, and the first query after it takes none. A mesh that took a removed mesh's id waits
    /// for the next sync, so a frame without queries pays only for its new meshes.
    ///
    /// # Errors
    /// [`CoreError::OutOfMemory`] when a list cannot grow; the next sync tries again.
    pub fn note_new_meshes<M: QueryMeshes>(
        &mut self,
        meshes: &M,
        jobs: &JobSystem,
    ) -> Result<(), CoreError> {
        self.measure_meshes(meshes, jobs, false)
    }

    /// Measures the box of each new mesh, and with `reuse` of each mesh that took a removed
    /// mesh's id, and gives the stored trees their places.
    fn measure_meshes<M: QueryMeshes>(
        &mut self,
        meshes: &M,
        jobs: &JobSystem,
        reuse: bool,
    ) -> Result<(), CoreError> {
        let first = self.trees.len() as u32;
        let count = meshes.count().max(first);
        // The ids to measure: those of removed meshes that new meshes took, then the new ones.
        let taken = |id: &&u32| reuse && meshes.mesh(**id).is_some();
        let reused = self.forgotten.iter().filter(taken).count();
        if reused == 0 && count == first {
            return Ok(());
        }
        let more = (count - first) as usize;
        let oom = |error| CoreError::refused(&error);
        let mut ids: Vec<u32> = Vec::new();
        ids.try_reserve_exact(reused + more).map_err(oom)?;
        ids.extend(self.forgotten.iter().filter(taken));
        self.trees.try_reserve_exact(more).map_err(oom)?;
        self.states.try_reserve_exact(more).map_err(oom)?;
        self.boxes.try_reserve_exact(more).map_err(oom)?;
        self.generations.try_reserve_exact(more).map_err(oom)?;
        self.ahead_marks.try_reserve_exact(more).map_err(oom)?;
        self.trees.resize_with(count as usize, MeshBvh::default);
        self.states
            .resize_with(count as usize, || AtomicU8::new(NO_TREE));
        self.boxes.resize(count as usize, Aabb::EMPTY);
        self.generations.resize(count as usize, 0);
        self.ahead_marks.resize(count as usize, [0, 0]);
        ids.extend(first + 1..=count);
        self.forgotten.retain(|id| !ids[..reused].contains(id));
        // The stored trees of these meshes take their places, in place, so no list grows.
        let mut k = 0;
        while k < self.stored.len() {
            if ids.contains(&self.stored[k].0) {
                let (id, tree) = self.stored.swap_remove(k);
                self.set_tree(id as usize - 1, tree);
            } else {
                k += 1;
            }
        }
        let boxes = SharedMut::new(&mut self.boxes[..]);
        let (ids, trees, states) = (&ids, &self.trees, &self.states);
        let work = triangles_of(meshes, ids);
        jobs.parallel_for_work(ids.len() as u32, 1, work, &|range, _| {
            for k in range {
                let id = ids[k as usize];
                let index = id as usize - 1;
                let mut bounds = Aabb::EMPTY;
                if states[index].load(Ordering::Relaxed) == BUILT {
                    bounds = trees[index].bounds();
                } else if let Some(mesh) = meshes.mesh(id) {
                    for i in 0..mesh.count() {
                        bounds.grow(&Aabb::of_triangle(&mesh.triangle(i)));
                    }
                }
                // SAFETY: the ids differ, and each chunk writes only the boxes of its own meshes.
                unsafe { boxes.write(index, bounds) };
            }
        });
        Ok(())
    }

    /// Starts the trees of the meshes ahead of `ray` on a job worker, between frames: the meshes
    /// on `layers` without a tree that the ray, made many times longer up to a reach in metres,
    /// meets before its first hit. The longer ray walks the scene as any raycast does, so it finds
    /// them as a query would. A later sync takes the trees, so a ray that moves with the camera
    /// finds built the trees of the meshes that it comes to, and its frame builds none. A mesh
    /// that changed since its last look waits for one that sees the same triangles, and each of
    /// its generations is built once (see `ahead_marks`). Does nothing while an earlier build
    /// runs, and on a page with no job workers. Lists that memory cannot grow start nothing: the
    /// query that needs a tree builds it.
    pub fn look_ahead<M: QueryMeshes>(
        &mut self,
        view: &QueryScene<'_, M>,
        jobs: &JobSystem,
        ray: &WorldRay,
        layers: u32,
    ) {
        if self.ahead_running || jobs.worker_count() == 0 {
            return;
        }
        let reach = (AHEAD_LENGTHS * ray.t_max).clamp(AHEAD_NEAREST, AHEAD_FARTHEST);
        // The ray's own query built the trees of the meshes up to its end, so a reach no longer
        // than the ray finds nothing.
        if reach <= ray.t_max {
            return;
        }
        // The walk asks for the tree of each mesh without one that it meets; the look ahead
        // takes those asks instead of building the trees in the frame. A walk that asked for
        // none leaves no mesh to find.
        self.raycast(view, &ray.with_max(reach), layers);
        if !std::mem::take(self.asked.get_mut()) {
            return;
        }
        let mut near = [0u32; AHEAD_MESHES];
        let (mut found, mut triangles) = (0, 0u32);
        let marks = self
            .states
            .iter_mut()
            .zip(&self.generations)
            .zip(&mut self.ahead_marks);
        for (id, ((state, &generation), marks)) in (1..).zip(marks) {
            if *state.get_mut() != WANTED {
                continue;
            }
            *state.get_mut() = NO_TREE;
            let seen = std::mem::replace(&mut marks[0], generation) == generation;
            let more = view.meshes.mesh(id).map_or(0, |mesh| mesh.count());
            if found < AHEAD_MESHES
                && seen
                && marks[1] != generation.wrapping_add(1)
                && triangles + more <= AHEAD_TRIANGLES
            {
                marks[1] = generation.wrapping_add(1);
                near[found] = id;
                found += 1;
                triangles += more;
            }
        }
        if found == 0 {
            return;
        }
        let ahead = self.ahead.get_or_insert_with(Arc::default);
        // SAFETY: no build runs (see `Ahead`), so the lists are this thread's.
        let lists = unsafe { &mut *ahead.lists.get() };
        lists.meshes.clear();
        lists.copy.clear();
        if lists.meshes.try_reserve(found).is_err() || lists.trees.try_reserve(found).is_err() {
            return;
        }
        for &id in &near[..found] {
            if !view
                .meshes
                .mesh(id)
                .is_some_and(|mesh| mesh.copy_into(&mut lists.copy))
            {
                return;
            }
            lists.meshes.push([id, self.generations[id as usize - 1]]);
        }
        ahead.busy.store(true, Ordering::Relaxed);
        let task = BackgroundTask {
            run: run_ahead,
            arg: Arc::into_raw(Arc::clone(ahead)) as usize as u64,
        };
        if jobs.spawn_background(task).is_err() {
            // The queue is full: a later ray tries again.
            ahead.busy.store(false, Ordering::Relaxed);
            // SAFETY: the task was never queued, so its reference is still this one.
            drop(unsafe { Arc::from_raw(task.arg as usize as *const Ahead) });
            return;
        }
        self.ahead_running = true;
    }

    /// True from a look ahead that queued a build until the sync that takes its trees.
    pub fn looking_ahead(&self) -> bool {
        self.ahead_running
    }

    /// The bytes of room that the look ahead's copies hold, or none while a build runs.
    pub fn look_ahead_room(&self) -> usize {
        match &self.ahead {
            // SAFETY: no build runs (see `Ahead`), so the lists are this thread's.
            Some(ahead) if !self.ahead_running => unsafe { (*ahead.lists.get()).copy.room() },
            _ => 0,
        }
    }

    /// Takes the trees that a job worker built ahead, once it is done, for the meshes that kept
    /// the triangles of the copy and have no tree yet. Never waits.
    fn take_ahead(&mut self, jobs: &JobSystem) {
        let Some(ahead) = self.ahead.as_ref().filter(|_| self.ahead_running) else {
            return;
        };
        if ahead.busy.load(Ordering::Acquire) {
            return;
        }
        let ahead = Arc::clone(ahead);
        self.ahead_running = false;
        // The job worker may have grown the memory for the trees.
        jobs.refresh_memory();
        // SAFETY: the worker cleared `busy` after its last access, so the lists are this thread's.
        let AheadLists { meshes, trees, .. } = unsafe { &mut *ahead.lists.get() };
        for (&[id, generation], tree) in meshes.iter().zip(trees.drain(..)) {
            let index = id as usize - 1;
            if let Some(tree) = tree
                && self.generations.get(index) == Some(&generation)
                && *self.states[index].get_mut() != BUILT
            {
                self.set_tree(index, tree);
            }
        }
    }

    /// Builds the trees that queries asked for, on the job workers. A build works in room of its
    /// own, several times its tree's size. Builds that found no room beside the others run again
    /// one by one.
    fn build_wanted<M: QueryMeshes>(
        &mut self,
        meshes: &M,
        jobs: &JobSystem,
    ) -> Result<(), CoreError> {
        // The list of ids asks the heap for room first, so a refusal names its size and leaves
        // the meshes wanted for the next query.
        let wanted = self
            .states
            .iter_mut()
            .filter_map(|state| (*state.get_mut() == WANTED).then_some(()))
            .count();
        let mut ids = Vec::new();
        ids.try_reserve_exact(wanted)
            .map_err(|error| CoreError::refused(&error))?;
        for (index, state) in self.states.iter_mut().enumerate() {
            if *state.get_mut() == WANTED {
                *state.get_mut() = NO_TREE;
                ids.push(index as u32 + 1);
            }
        }
        let build = |id: u32| {
            meshes
                .mesh(id)
                .map_or(Ok(MeshBvh::default()), |mesh| MeshBvh::build(&mesh))
        };
        let out = SharedMut::new(&mut self.trees[..]);
        let (ids, states) = (&ids, &self.states);
        let work = triangles_of(meshes, ids);
        jobs.parallel_for_work(ids.len() as u32, 1, work, &|range, _| {
            for k in range {
                let index = ids[k as usize] as usize - 1;
                if let Ok(tree) = build(ids[k as usize]) {
                    // SAFETY: the ids differ, and each chunk writes only the trees of its own
                    // meshes. A mesh without a tree holds an empty one, with no memory to drop.
                    unsafe { out.write(index, tree) };
                    states[index].store(BUILT, Ordering::Relaxed);
                }
            }
        });
        for &id in ids {
            if self.mesh_bvh(id).is_none() {
                self.set_tree(id as usize - 1, build(id)?);
            }
        }
        Ok(())
    }

    /// The item with id `id`, when its layer mask shares a bit with `layers` and it is shown.
    fn item<'a, M: QueryMeshes>(
        &self,
        view: &QueryScene<'a, M>,
        id: u32,
        layers: u32,
    ) -> Option<Target<'a>> {
        // A query that tests every face reads the geometry's own sides, which finds a surface that
        // encloses the ray's origin.
        let side = |material: u32| match view.meshes.side(material) {
            Side::Neither => None,
            _ if self.all_faces => Some(Side::Double),
            side => Some(side),
        };
        match self.bvh.source(id) {
            Source::Object(slot) => {
                let (scene, s) = (view.scene, slot as usize);
                let world = scene.world(scene.parity());
                let shown = world.radii()[s] >= 0.0 && scene.layers()[s] & layers != 0;
                // An overlay draws over the scene, in another space.
                let shown = shown && !scene.in_overlay(s);
                if !shown {
                    return None;
                }
                Some(Target::Mesh(Item {
                    matrix: world.matrix(s),
                    mesh: scene.meshes()[s],
                    side: side(scene.materials()[s])?,
                }))
            }
            Source::Row { batch, row } => {
                let batch = view.batches.get(batch).ok()?;
                let world = batch.current_world();
                let r = row as usize;
                let shown = world.radii()[r] >= 0.0 && batch.layers() & layers != 0;
                let shown = shown && !view.batches.in_overlay(batch);
                if !shown {
                    return None;
                }
                let matrix = world.matrix(r);
                if !batch.packed() {
                    return Some(Target::Mesh(Item {
                        matrix,
                        mesh: batch.mesh(),
                        side: side(batch.material())?,
                    }));
                }
                let coords = view.scene.cell_table().coords(batch.cells()[r]);
                Some(Target::Row {
                    matrix,
                    shape: self.row_shape(&view.rows, batch)?,
                    centre: cell_centre(coords),
                })
            }
        }
    }

    /// What a ray tests of the rows of a sprite, point or line batch, or `None` for rows that it
    /// never hits, such as segments of no width.
    fn row_shape(&self, rows: &RowQuery, batch: &InstanceBatch) -> Option<RowShape> {
        if let Some(look) = batch.sprite_look() {
            if look.points
                && let Some(threshold) = rows.point_threshold
            {
                return Some(RowShape::Near(threshold));
            }
            let quad = *self.boxes.get(batch.mesh().checked_sub(1)? as usize)?;
            return Some(RowShape::Quad {
                quad,
                screen: look.screen_size,
            });
        }
        let look = batch.line_look()?;
        if look.width == 0.0 {
            return None;
        }
        Some(match rows.line_threshold {
            Some(threshold) => RowShape::Segment {
                half_width: threshold,
                world: true,
            },
            None => RowShape::Segment {
                half_width: 0.5 * look.width,
                world: look.world_units,
            },
        })
    }

    /// The camera's position relative to a cell's centre.
    fn eye_in(rows: &RowQuery, centre: [f64; 3]) -> [f64; 3] {
        rows.camera
            .map_or([0.0; 3], |c| std::array::from_fn(|k| c.eye[k] - centre[k]))
    }

    /// The mesh tree and triangles of an item's mesh. Asks for the tree where there is none yet.
    fn mesh_of<'m, M: QueryMeshes>(
        &self,
        meshes: &'m M,
        mesh: u32,
    ) -> Option<(&MeshBvh, M::Mesh<'m>)> {
        if mesh == NO_MESH {
            return None;
        }
        let triangles = meshes.mesh(mesh)?;
        let tree = self.mesh_bvh(mesh);
        if tree.is_none()
            && let Some(state) = self.states.get(mesh as usize - 1)
        {
            state.store(WANTED, Ordering::Relaxed);
            self.asked.store(true, Ordering::Relaxed);
        }
        Some((tree?, triangles))
    }

    /// The ray's closest hit on an item, within the ray's limits: its distance, its triangle and
    /// the barycentric weights of that triangle at the hit.
    fn item_raycast<M: QueryMeshes>(
        &self,
        view: &QueryScene<'_, M>,
        id: u32,
        ray: &Ray,
        layers: u32,
    ) -> Option<RawHit> {
        match self.item(view, id, layers)? {
            Target::Mesh(item) => {
                let (tree, mesh) = self.mesh_of(view.meshes, item.mesh)?;
                let local = ray.to_local(item.matrix)?;
                tree.raycast(&mesh, &local, item.side).map(|hit| RawHit {
                    id,
                    t: hit.t,
                    triangle: hit.triangle,
                    barycentric: Some([hit.u, hit.v]),
                })
            }
            Target::Row {
                matrix,
                shape,
                centre,
            } => {
                let eye = Self::eye_in(&view.rows, centre);
                row_raycast(&shape, matrix, ray, &view.rows, eye).map(|t| RawHit {
                    id,
                    t,
                    triangle: NO_TRIANGLE,
                    barycentric: None,
                })
            }
        }
    }

    /// A hit with its point, normal and texture coordinates in the world.
    fn finish<M: QueryMeshes>(
        &self,
        view: &QueryScene<'_, M>,
        ray: &WorldRay,
        hit: RawHit,
    ) -> QueryHit {
        let mut normal = [0.0; 3];
        let mut back_facing = false;
        let mut uv = None;
        let mut uv1 = None;
        let mut mesh_normal = None;
        match self.item(view, hit.id, u32::MAX) {
            Some(Target::Mesh(item)) => {
                if let Some(mesh) = view.meshes.mesh(item.mesh) {
                    (normal, back_facing) =
                        world_normal(item.matrix, &mesh.triangle(hit.triangle), ray.direction);
                    uv = hit
                        .barycentric
                        .zip(mesh.triangle_uv(hit.triangle))
                        .map(|(weights, corners)| blend_uv(corners, weights));
                    uv1 = hit
                        .barycentric
                        .zip(mesh.triangle_uv1(hit.triangle))
                        .map(|(weights, corners)| blend_uv(corners, weights));
                    mesh_normal = hit
                        .barycentric
                        .zip(mesh.triangle_normal(hit.triangle))
                        .map(|(weights, corners)| blend_normal(item.matrix, corners, weights));
                }
            }
            Some(Target::Row { shape, .. }) => {
                normal = shape.normal(ray.direction, view.rows.camera.as_ref());
            }
            None => {}
        }
        let t = f64::from(hit.t);
        QueryHit {
            source: self.bvh.source(hit.id),
            distance: hit.t,
            triangle: hit.triangle,
            point: std::array::from_fn(|k| ray.origin[k] + t * f64::from(ray.direction[k])),
            normal,
            back_facing,
            uv,
            uv1,
            mesh_normal,
        }
    }

    /// The ray's closest hit on the items on `layers`, or `None`. Of hits at the same distance,
    /// the item with the lowest id counts, as in [`SceneQueries::raycast_all`]'s order.
    // One copy serves the query and the look ahead's longer cast.
    #[inline(never)]
    pub fn raycast<M: QueryMeshes>(
        &self,
        view: &QueryScene<'_, M>,
        ray: &WorldRay,
        layers: u32,
    ) -> Option<QueryHit> {
        let reach = self.bvh.reach(view.batches, &view.rows, layers);
        self.raycast_reaching(view, ray, layers, &reach)
    }

    /// The closest hit as [`SceneQueries::raycast`] finds it, with the trees' boxes grown by
    /// `reach`, which [`SceneBvh::reach`] gives for the query.
    fn raycast_reaching<M: QueryMeshes>(
        &self,
        view: &QueryScene<'_, M>,
        ray: &WorldRay,
        layers: u32,
        reach: &Reach,
    ) -> Option<QueryHit> {
        let mut hit = None;
        self.bvh.raycast(ray, reach, |id, ray| {
            // The walk narrows the ray to the closest hit so far, and keeps the hit that comes
            // first by the trees' own order. An item whose box it meets but whose triangles the
            // ray misses reports none and leaves that hit alone.
            let found = self.item_raycast(view, id, ray, layers)?;
            if comes_first(id, found.t, hit.map(|h: RawHit| (h.id, h.t))) {
                hit = Some(found);
            }
            Some(found.t)
        })?;
        Some(self.finish(view, ray, hit?))
    }

    /// True when the ray hits any item on `layers`. It stops at the first hit it finds.
    pub fn raycast_any<M: QueryMeshes>(
        &self,
        view: &QueryScene<'_, M>,
        ray: &WorldRay,
        layers: u32,
    ) -> bool {
        let reach = self.bvh.reach(view.batches, &view.rows, layers);
        self.bvh
            .raycast_any(ray, &reach, |id, ray| match self.item(view, id, layers) {
                Some(Target::Mesh(item)) => {
                    let Some((tree, mesh)) = self.mesh_of(view.meshes, item.mesh) else {
                        return false;
                    };
                    ray.to_local(item.matrix)
                        .is_some_and(|local| tree.raycast_any(&mesh, &local, item.side))
                }
                Some(Target::Row {
                    matrix,
                    shape,
                    centre,
                }) => {
                    let eye = Self::eye_in(&view.rows, centre);
                    row_raycast(&shape, matrix, ray, &view.rows, eye).is_some()
                }
                None => false,
            })
    }

    /// Every hit of the ray on the items on `layers`, one per triangle it crosses, nearest
    /// first. Hits at the same distance come in the order of their items' ids, then of their
    /// triangles.
    pub fn raycast_all<M: QueryMeshes>(
        &mut self,
        view: &QueryScene<'_, M>,
        ray: &WorldRay,
        layers: u32,
    ) -> &[QueryHit] {
        let mut raw = std::mem::take(&mut self.raw);
        raw.clear();
        let reach = self.bvh.reach(view.batches, &view.rows, layers);
        self.bvh.raycast_all(ray, &reach, |id, cell_ray| {
            match self.item(view, id, layers) {
                Some(Target::Mesh(item)) => {
                    let Some((tree, mesh)) = self.mesh_of(view.meshes, item.mesh) else {
                        return;
                    };
                    if let Some(local) = cell_ray.to_local(item.matrix) {
                        tree.raycast_all(&mesh, &local, item.side, |hit| {
                            raw.push(RawHit {
                                id,
                                t: hit.t,
                                triangle: hit.triangle,
                                barycentric: Some([hit.u, hit.v]),
                            });
                        });
                    }
                }
                Some(Target::Row {
                    matrix,
                    shape,
                    centre,
                }) => {
                    let eye = Self::eye_in(&view.rows, centre);
                    if let Some(t) = row_raycast(&shape, matrix, cell_ray, &view.rows, eye) {
                        raw.push(RawHit {
                            id,
                            t,
                            triangle: NO_TRIANGLE,
                            barycentric: None,
                        });
                    }
                }
                None => {}
            }
        });
        super::heap_sort_by(&mut raw, |a, b| {
            a.t.total_cmp(&b.t)
                .then(a.id.cmp(&b.id))
                .then(a.triangle.cmp(&b.triangle))
                .is_lt()
        });
        let mut hits = std::mem::take(&mut self.hits);
        hits.clear();
        hits.extend(raw.iter().map(|&hit| self.finish(view, ray, hit)));
        self.raw = raw;
        self.hits = hits;
        &self.hits
    }

    /// The closest hit of each of `count` rays, which `ray` gives by index, on the items on
    /// `layers`, on the job workers. The result of ray `i` is entry `i`, and a miss where `ray`
    /// gives `None`.
    pub fn raycast_batch<M: QueryMeshes>(
        &mut self,
        view: &QueryScene<'_, M>,
        jobs: &JobSystem,
        count: u32,
        ray: &(dyn Fn(u32) -> Option<WorldRay> + Sync),
        layers: u32,
    ) -> Result<&[Option<QueryHit>], CoreError> {
        let mut out = std::mem::take(&mut self.batch);
        out.clear();
        if out.capacity() < count as usize {
            out.try_reserve_exact(count as usize)
                .map_err(|_| CoreError::OutOfMemory {
                    bytes: count.saturating_mul(std::mem::size_of::<QueryHit>() as u32),
                })?;
        }
        out.resize(count as usize, None);
        {
            let shared = SharedMut::new(&mut out);
            let queries = &*self;
            let reach = self.bvh.reach(view.batches, &view.rows, layers);
            jobs.parallel_for_work(
                count,
                RAY_CHUNK,
                count.saturating_mul(RAY_WORK),
                &|range, _| {
                    for i in range {
                        let hit = ray(i)
                            .and_then(|ray| queries.raycast_reaching(view, &ray, layers, &reach));
                        // SAFETY: each chunk writes only the results of its own rays.
                        unsafe { shared.write(i as usize, hit) };
                    }
                },
            );
        }
        self.batch = out;
        Ok(&self.batch)
    }

    /// Every item on `layers` with a triangle within `radius` of `center`, in no set order.
    pub fn overlap_sphere<M: QueryMeshes>(
        &mut self,
        view: &QueryScene<'_, M>,
        center: [f64; 3],
        radius: f32,
        layers: u32,
    ) -> &[QueryHit] {
        let mut hits = std::mem::take(&mut self.hits);
        hits.clear();
        self.bvh.overlap_sphere(center, radius, |id, c| {
            let around = Aabb::of_sphere(c, radius);
            let c = c.map(f64::from);
            let r = f64::from(radius);
            if self.item_overlaps(view, id, layers, &around, |v| {
                sphere_touches_triangle(c, r, v)
            }) {
                hits.push(QueryHit::overlap(self.bvh.source(id)));
            }
        });
        self.hits = hits;
        &self.hits
    }

    /// Every item on `layers` with a triangle inside the box from `min` to `max`, or crossing
    /// it, in no set order.
    pub fn overlap_box<M: QueryMeshes>(
        &mut self,
        view: &QueryScene<'_, M>,
        min: [f64; 3],
        max: [f64; 3],
        layers: u32,
    ) -> &[QueryHit] {
        let mut hits = std::mem::take(&mut self.hits);
        hits.clear();
        self.bvh.overlap_box(min, max, |id, b| {
            if self.item_overlaps(view, id, layers, b, |v| box_touches_triangle(b, v)) {
                hits.push(QueryHit::overlap(self.bvh.source(id)));
            }
        });
        self.hits = hits;
        &self.hits
    }

    /// True when `touches` passes a triangle of the item, moved into its cell's frame, among the
    /// triangles near `around`, a box in that frame.
    fn item_overlaps<M: QueryMeshes>(
        &self,
        view: &QueryScene<'_, M>,
        id: u32,
        layers: u32,
        around: &Aabb,
        touches: impl Fn(&[[f64; 3]; 3]) -> bool,
    ) -> bool {
        let Some(Target::Mesh(item)) = self.item(view, id, layers) else {
            return false;
        };
        let Some((tree, mesh)) = self.mesh_of(view.meshes, item.mesh) else {
            return false;
        };
        let Some(local) = local_box(item.matrix, around) else {
            return false;
        };
        tree.overlap(&local, |tri| {
            touches(&triangle_in_cell(item.matrix, &mesh.triangle(tri)))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TRI: [[f64; 3]; 3] = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];

    #[test]
    fn spheres_touch_faces_edges_and_corners() {
        // Above the face.
        assert!(sphere_touches_triangle([0.25, 0.25, 0.5], 0.5, &TRI));
        assert!(!sphere_touches_triangle([0.25, 0.25, 0.5], 0.49, &TRI));
        // Beside the long edge, and past a corner.
        // Half a meter out from the middle of the long edge, along its outward normal.
        let off = 0.5 + 0.5 / 2f64.sqrt();
        assert!(sphere_touches_triangle([off, off, 0.0], 0.51, &TRI));
        assert!(!sphere_touches_triangle([off, off, 0.0], 0.49, &TRI));
        assert!(sphere_touches_triangle([-1.0, 0.0, 0.0], 1.0, &TRI));
        assert!(!sphere_touches_triangle([-1.0, -1.0, 0.0], 1.0, &TRI));
        // A triangle with no area is its edges.
        let line = [[0.0, 0.0, 0.0], [2.0, 0.0, 0.0], [1.0, 0.0, 0.0]];
        assert!(sphere_touches_triangle([1.0, 1.0, 0.0], 1.0, &line));
        assert!(!sphere_touches_triangle([1.0, 1.0, 0.0], 0.9, &line));
    }

    #[test]
    fn boxes_touch_triangles_that_cross_them() {
        let b = |min: [f32; 3], max: [f32; 3]| Aabb { min, max };
        assert!(box_touches_triangle(
            &b([0.2, 0.2, -1.0], [0.3, 0.3, 1.0]),
            &TRI
        ));
        // Beyond the long edge: only the edge's cross product separates them.
        assert!(!box_touches_triangle(
            &b([0.6, 0.6, -1.0], [0.7, 0.7, 1.0]),
            &TRI
        ));
        // Above the face: the plane separates them.
        assert!(!box_touches_triangle(
            &b([0.1, 0.1, 0.1], [0.2, 0.2, 0.2]),
            &TRI
        ));
        // A triangle inside the box.
        assert!(box_touches_triangle(
            &b([-1.0, -1.0, -1.0], [2.0, 2.0, 2.0]),
            &TRI
        ));
    }

    #[test]
    fn normals_face_the_ray_through_any_matrix() {
        let tri = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
        // Scaled by -2 along x: a mirror, which turns the winding over.
        let m = [
            -2.0, 0.0, 0.0, 0.0, //
            0.0, 1.0, 0.0, 0.0, //
            0.0, 0.0, 1.0, 0.0,
        ];
        let (front, front_back) = world_normal(&m, &tri, [0.0, 0.0, -1.0]);
        assert_eq!(front, [0.0, 0.0, 1.0]);
        // The mirror keeps the mesh's outside its own, as transform_normal does: a ray from +z
        // meets the outside, and one from -z meets the back.
        assert!(!front_back);
        let (back, back_facing) = world_normal(&m, &tri, [0.0, 0.0, 1.0]);
        assert_eq!(back, [0.0, 0.0, -1.0]);
        assert!(back_facing);
        // The blended vertex normals keep the mesh's outside under the mirror too.
        let corners = [[0.0, 0.0, 1.0]; 3];
        assert_eq!(blend_normal(&m, corners, [0.25, 0.25]), [0.0, 0.0, 1.0]);
        // Sheared: the normal stays at right angles to the moved triangle.
        let shear = [
            1.0, 0.0, 1.0, 0.0, //
            0.0, 1.0, 0.0, 0.0, //
            0.0, 0.0, 1.0, 0.0,
        ];
        let tilted = [[0.0, 0.0, 0.0], [1.0, 0.0, 1.0], [0.0, 1.0, 0.0]];
        let n = world_normal(&shear, &tilted, [0.0, 0.0, -1.0])
            .0
            .map(f64::from);
        let moved = triangle_in_cell(&shear, &tilted);
        assert!(dot(n, sub(moved[1], moved[0])).abs() < 1e-6);
        assert!(dot(n, sub(moved[2], moved[0])).abs() < 1e-6);
    }
}
