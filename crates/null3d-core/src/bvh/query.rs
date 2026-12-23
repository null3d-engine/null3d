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
//! A mesh's tree is built when a query first reaches an item that draws the mesh, so a scene pays
//! only for the trees of the meshes that its queries meet. A scene of many meshes would otherwise
//! build every tree at its first query, meshes that no ray reaches and meshes on layers that no
//! query tests among them, and hold them all at once.
//!
//! A sync takes each new mesh's box in one pass over its triangles, the box that its tree's root
//! would have, to the bit ([`MeshBvh::bounds_of`]). The scene's trees bound items by it, so they
//! need no mesh tree. A query that reaches a mesh with no tree notes the mesh and treats it as a
//! miss. When the query ends with meshes noted, the job workers build their trees, and the query
//! runs again. The second walk finds at least the hits of the first, so its ray narrows at least as
//! soon, and it reaches only items that the first walk reached: every tree it needs is built. A
//! query therefore gives the answer of testing every triangle, whichever trees were built before
//! it.
//!
//! A removed mesh's tree goes with it ([`SceneQueries::forget_meshes`]), and the next mesh with its
//! id gets a tree of its own. A mesh from a model file can bring the tree that the asset tool
//! stored ([`SceneQueries::store_mesh_bvh`]), which the next sync places at once. A mesh whose
//! vertices change loses its tree too ([`SceneQueries::mesh_changed`]), and the next query that
//! reaches it builds a new one.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};

use super::mesh::{MeshBvh, Side, Triangles};
use super::rows::{RowQuery, RowShape, row_raycast};
use super::scene::{SceneBvh, Source};
use super::top::{WorldRay, cell_centre};
use super::{Aabb, Ray, Reach, comes_first};
use crate::CoreError;
use crate::bitset::Bitset;
use crate::instances::{BatchTable, InstanceBatch};
use crate::jobs::JobSystem;
use crate::math::{Affine, invert64};
use crate::scene::SceneStorage;
use crate::shared::SharedMut;

/// Rays per chunk of [`SceneQueries::raycast_batch`] on the job workers.
pub const RAY_CHUNK: u32 = 64;

/// The work of one ray of a batch, counted as the rows of an instance batch's update that take
/// as long on one thread, in the core's benchmarks. The host counts handed-out work in rows.
const RAY_WORK: u32 = 370;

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
    /// True when the ray met the back of the triangle: the triangle's own normal points along the
    /// ray, so the ray's origin lies behind the surface. A query that tests both faces of every
    /// triangle reports this for geometry that encloses the ray's origin, as a light probe inside
    /// a wall is enclosed.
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
    /// Each mesh's tree, by mesh id less one: an empty tree until a query reaches the mesh.
    trees: Vec<MeshBvh>,
    /// Each mesh's box, by mesh id less one: the box that its tree has or will have.
    bounds: Vec<Aabb>,
    /// The meshes, by id less one, whose trees are built.
    built: Bitset,
    /// The meshes, by id less one, that a query reached before their trees were built, one bit
    /// each. Queries on the job workers set them, so each word is atomic.
    wanted: Vec<AtomicU64>,
    /// True when the last walk reached a mesh whose tree is not built.
    missing: AtomicBool,
    /// The mesh ids that a step works through: those whose boxes a sync takes, or whose trees a
    /// query builds.
    listed: Vec<u32>,
    /// Stored trees of meshes that have no tree in `trees` yet, by mesh id.
    stored: Vec<(u32, MeshBvh)>,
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
/// transpose of the matrix, which is the matrix of its cofactors up to a scale; the scale's sign
/// does not matter, because the normal then turns to face the ray.
fn world_normal(m: &Affine, v: &[[f32; 3]; 3], direction: [f32; 3]) -> ([f32; 3], bool) {
    let p = v.map(|q| q.map(f64::from));
    let n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
    let column = |k: usize| [m[k], m[4 + k], m[8 + k]].map(f64::from);
    let (a0, a1, a2) = (column(0), column(1), column(2));
    let (c0, c1, c2) = (cross(a1, a2), cross(a2, a0), cross(a0, a1));
    let mut w: [f64; 3] = std::array::from_fn(|k| c0[k] * n[0] + c1[k] * n[1] + c2[k] * n[2]);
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
    let w: [f64; 3] =
        std::array::from_fn(|k| c0[k] * blended[0] + c1[k] * blended[1] + c2[k] * blended[2]);
    let len = dot(w, w).sqrt();
    if len > 0.0 {
        w.map(|x| (x / len) as f32)
    } else {
        [0.0; 3]
    }
}

/// The failure of a request of `bytes` that memory could not give. A size past 32 bits reads as
/// the largest.
fn out_of_memory(bytes: u64) -> CoreError {
    CoreError::OutOfMemory {
        bytes: u32::try_from(bytes).unwrap_or(u32::MAX),
    }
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

    /// The tree of mesh `id`, once a query that reached the mesh built it, or a sync placed the
    /// tree that a model file stored.
    pub fn mesh_bvh(&self, id: u32) -> Option<&MeshBvh> {
        let index = id.checked_sub(1)?;
        self.built.get(index).then(|| &self.trees[index as usize])
    }

    /// The box of mesh `id` in its own space, once a sync has seen the mesh: the box of its tree,
    /// whether the tree is built or not. The empty box for a mesh with no triangles.
    pub fn mesh_bounds(&self, id: u32) -> Option<Aabb> {
        self.bounds.get(id.checked_sub(1)? as usize).copied()
    }

    /// The scene's two top-level trees.
    pub fn scene_trees(&self) -> &SceneBvh {
        &self.bvh
    }

    /// The bytes that the mesh trees built so far hold.
    pub fn tree_bytes(&self) -> usize {
        self.built
            .iter_ones()
            .map(|index| self.trees[index as usize].memory_bytes())
            .sum()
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
        if (index as usize) < self.trees.len() && !self.forgotten.contains(&id) {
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

    /// Frees the trees of the meshes with `ids`, which a removal took out, by their ids that count
    /// from 1. The next mesh with one of the ids gets a tree of its own at a sync.
    pub fn forget_meshes(&mut self, ids: &[u32]) {
        for &id in ids {
            self.stored.retain(|(m, _)| *m != id);
            let Some(index) = id
                .checked_sub(1)
                .filter(|&index| (index as usize) < self.trees.len())
            else {
                continue;
            };
            self.trees[index as usize] = MeshBvh::default();
            self.bounds[index as usize] = Aabb::EMPTY;
            self.built.clear(index);
            if !self.forgotten.contains(&id) {
                self.forgotten.push(id);
            }
        }
    }

    /// Drops the tree of the live mesh with id `id`, which counts from 1, after its vertices
    /// changed. The next sync takes the mesh's box again from the new vertices, and the boxes of
    /// the objects that draw the mesh, and of no others, so the boxes follow it without listing
    /// the scene. The next query that reaches the mesh builds its tree again. A frame without
    /// queries pays for neither.
    pub fn mesh_changed(&mut self, id: u32) {
        self.forget_meshes(&[id]);
        self.bvh.mesh_changed(id);
    }

    /// Takes the box of each mesh that is new since the last sync, and brings the scene's trees up
    /// to date (see [`SceneBvh::sync`]). Call it before the queries of a frame. It builds no mesh
    /// tree: a query builds the trees of the meshes that it reaches.
    ///
    /// # Errors
    /// [`CoreError::OutOfMemory`] when a list cannot grow. Queries then find nothing until a sync
    /// succeeds.
    pub fn sync<M: QueryMeshes>(
        &mut self,
        view: &QueryScene<'_, M>,
        jobs: &JobSystem,
    ) -> Result<(), CoreError> {
        self.note_meshes(view.meshes, jobs, true)?;
        let bounds = &self.bounds;
        let mesh_box = |mesh: u32| {
            mesh.checked_sub(1)
                .and_then(|i| bounds.get(i as usize))
                .copied()
                .unwrap_or(Aabb::EMPTY)
        };
        self.bvh.sync(view.scene, view.batches, jobs, &mesh_box)
    }

    /// Takes the box of each mesh created since the last call or sync, on the job workers. The
    /// engine calls it each frame, so a load spreads the passes over the frames that make the
    /// meshes, and the first query after it takes none. A removed or changed mesh waits for the
    /// next sync, so meshes whose vertices change every frame cost a frame without queries
    /// nothing.
    ///
    /// # Errors
    /// [`CoreError::OutOfMemory`] when a list cannot grow; the next sync tries again.
    pub fn note_new_meshes<M: QueryMeshes>(
        &mut self,
        meshes: &M,
        jobs: &JobSystem,
    ) -> Result<(), CoreError> {
        self.note_meshes(meshes, jobs, false)
    }

    /// Gives each new mesh its box: the box of the tree that the asset tool stored for it, or one
    /// pass over its triangles on the job workers. With `reuse`, so does each removed mesh's id
    /// that a new mesh took.
    fn note_meshes<M: QueryMeshes>(
        &mut self,
        meshes: &M,
        jobs: &JobSystem,
        reuse: bool,
    ) -> Result<(), CoreError> {
        let first = self.trees.len() as u32;
        let count = meshes.count().max(first);
        let reused = reuse && self.forgotten.iter().any(|&id| meshes.mesh(id).is_some());
        if !reused && count == first {
            return Ok(());
        }
        let more = (count - first) as usize;
        let words = count.div_ceil(64) as usize;
        let oom = |error: std::collections::TryReserveError| CoreError::refused(&error);
        self.trees.try_reserve_exact(more).map_err(oom)?;
        self.bounds.try_reserve_exact(more).map_err(oom)?;
        self.built.try_reserve(count).map_err(oom)?;
        self.wanted
            .try_reserve_exact(words.saturating_sub(self.wanted.len()))
            .map_err(oom)?;
        let listed = if reused { self.forgotten.len() } else { 0 } + more;
        self.listed
            .try_reserve(listed.saturating_sub(self.listed.len()))
            .map_err(oom)?;
        self.trees.resize_with(count as usize, MeshBvh::default);
        self.bounds.resize(count as usize, Aabb::EMPTY);
        self.built.grow(count);
        self.wanted.resize_with(words, || AtomicU64::new(0));
        // The ids to take boxes for: those of removed meshes that new meshes took, then the new
        // ones.
        self.listed.clear();
        if reused {
            self.listed.extend(
                self.forgotten
                    .iter()
                    .copied()
                    .filter(|&id| meshes.mesh(id).is_some()),
            );
            self.forgotten.retain(|&id| meshes.mesh(id).is_none());
        }
        self.listed.extend(first + 1..=count);
        // Stored trees take their places, with their own boxes.
        for (id, tree) in self.stored.drain(..) {
            if self.listed.contains(&id) {
                let index = id - 1;
                self.bounds[index as usize] = tree.bounds();
                self.trees[index as usize] = tree;
                self.built.set(index);
            }
        }
        let (built, listed) = (&self.built, &self.listed);
        let bounds = SharedMut::new(&mut self.bounds[..]);
        let triangles = listed
            .iter()
            .filter_map(|&id| meshes.mesh(id).map(|mesh| u64::from(mesh.count())))
            .sum::<u64>();
        let triangles = u32::try_from(triangles).unwrap_or(u32::MAX);
        jobs.parallel_for_work(listed.len() as u32, 1, triangles, &|range, _| {
            for &id in &listed[range.start as usize..range.end as usize] {
                let index = id - 1;
                if built.get(index) {
                    continue;
                }
                let b = meshes
                    .mesh(id)
                    .map_or(Aabb::EMPTY, |mesh| MeshBvh::bounds_of(&mesh));
                // SAFETY: each id appears once in the list, so each chunk writes only its own
                // meshes' boxes.
                unsafe { bounds.write(index as usize, b) };
            }
        });
        Ok(())
    }

    /// Notes that a query reached mesh `index`, an id less one, whose tree is not built.
    fn want(&self, index: u32) {
        self.wanted[(index / 64) as usize].fetch_or(1 << (index % 64), Ordering::Relaxed);
        self.missing.store(true, Ordering::Relaxed);
    }

    /// Runs `walk` until it reaches no mesh whose tree is missing, building the trees of the
    /// meshes that it reached between the runs. Each build adds at least one tree, so the runs
    /// end.
    fn answer<T>(
        &mut self,
        meshes: &impl QueryMeshes,
        jobs: &JobSystem,
        mut walk: impl FnMut(&Self) -> T,
    ) -> Result<T, CoreError> {
        loop {
            self.missing.store(false, Ordering::Relaxed);
            let found = walk(self);
            if !self.missing.load(Ordering::Relaxed) {
                return Ok(found);
            }
            self.build_wanted(meshes, jobs)?;
        }
    }

    /// Builds the trees of the meshes that the last walk noted, on the job workers, one mesh per
    /// job. A tree that is built stays when another fails, and so does every tree that a model
    /// file stored, so a query that runs again needs no more memory than this one.
    ///
    /// # Errors
    /// [`CoreError::OutOfMemory`] with the size of the largest request that the heap refused, and
    /// [`CoreError::OutOfRange`] for a mesh of more triangles than a tree holds.
    fn build_wanted(
        &mut self,
        meshes: &impl QueryMeshes,
        jobs: &JobSystem,
    ) -> Result<(), CoreError> {
        let noted: u32 = self
            .wanted
            .iter()
            .map(|word| word.load(Ordering::Relaxed).count_ones())
            .sum();
        if let Err(error) = self
            .listed
            .try_reserve((noted as usize).saturating_sub(self.listed.len()))
        {
            self.clear_wanted();
            return Err(CoreError::refused(&error));
        }
        self.listed.clear();
        for (w, word) in self.wanted.iter().enumerate() {
            let mut bits = word.load(Ordering::Relaxed);
            while bits != 0 {
                self.listed.push(w as u32 * 64 + bits.trailing_zeros());
                bits &= bits - 1;
            }
        }
        let refused = AtomicU64::new(0);
        let too_many = AtomicU32::new(0);
        let (listed, wanted) = (&self.listed, &self.wanted);
        let out = SharedMut::new(&mut self.trees[..]);
        let triangles = listed
            .iter()
            .filter_map(|&index| meshes.mesh(index + 1).map(|mesh| u64::from(mesh.count())))
            .sum::<u64>();
        let triangles = u32::try_from(triangles).unwrap_or(u32::MAX);
        jobs.parallel_for_work(listed.len() as u32, 1, triangles, &|range, _| {
            for &index in &listed[range.start as usize..range.end as usize] {
                let tree = meshes
                    .mesh(index + 1)
                    .map_or(Ok(MeshBvh::default()), |mesh| MeshBvh::build(&mesh));
                match tree {
                    Ok(tree) => {
                        // SAFETY: each index appears once in the list, so each chunk writes only
                        // its own meshes' trees, which hold no tree before the build.
                        unsafe { out.write(index as usize, tree) };
                        wanted[(index / 64) as usize]
                            .fetch_and(!(1 << (index % 64)), Ordering::Relaxed);
                    }
                    Err(CoreError::OutOfRange { value, .. }) => {
                        too_many.store(value, Ordering::Relaxed);
                    }
                    Err(CoreError::OutOfMemory { bytes }) => {
                        refused.fetch_max(u64::from(bytes), Ordering::Relaxed);
                    }
                    Err(_) => {
                        refused.fetch_max(u64::MAX, Ordering::Relaxed);
                    }
                }
            }
        });
        // A mesh whose bit the build cleared has its tree now.
        for &index in &self.listed {
            let word = self.wanted[(index / 64) as usize].load(Ordering::Relaxed);
            if word & (1 << (index % 64)) == 0 {
                self.built.set(index);
            }
        }
        self.clear_wanted();
        let too_many = too_many.into_inner();
        if too_many != 0 {
            return Err(CoreError::OutOfRange {
                value: too_many,
                limit: super::child::MAX_PRIMITIVES,
            });
        }
        match refused.into_inner() {
            0 => Ok(()),
            bytes => Err(out_of_memory(bytes)),
        }
    }

    /// Clears every mesh that a walk noted.
    fn clear_wanted(&mut self) {
        for word in &mut self.wanted {
            *word.get_mut() = 0;
        }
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
        let side = |material: u32| {
            if self.all_faces {
                Side::Double
            } else {
                view.meshes.side(material)
            }
        };
        match self.bvh.source(id) {
            Source::Object(slot) => {
                let (scene, s) = (view.scene, slot as usize);
                let world = scene.world(scene.parity());
                let shown = world.radii()[s] >= 0.0 && scene.layers()[s] & layers != 0;
                shown.then(|| {
                    Target::Mesh(Item {
                        matrix: world.matrix(s),
                        mesh: scene.meshes()[s],
                        side: side(scene.materials()[s]),
                    })
                })
            }
            Source::Row { batch, row } => {
                let batch = view.batches.get(batch).ok()?;
                let world = batch.current_world();
                let r = row as usize;
                let shown = world.radii()[r] >= 0.0 && batch.layers() & layers != 0;
                if !shown {
                    return None;
                }
                let matrix = world.matrix(r);
                if !batch.packed() {
                    return Some(Target::Mesh(Item {
                        matrix,
                        mesh: batch.mesh(),
                        side: side(batch.material()),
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
            let quad = self.mesh_bounds(batch.mesh())?;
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

    /// The mesh tree and triangles of an item's mesh. A mesh whose tree is not built gives
    /// `None`, and the walk notes it, so the query builds its tree and runs again.
    fn mesh_of<'m, M: QueryMeshes>(
        &self,
        meshes: &'m M,
        mesh: u32,
    ) -> Option<(&MeshBvh, M::Mesh<'m>)> {
        let index = mesh.checked_sub(1)?;
        if index as usize >= self.trees.len() {
            return None;
        }
        if !self.built.get(index) {
            self.want(index);
            return None;
        }
        Some((&self.trees[index as usize], meshes.mesh(mesh)?))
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
    /// the item with the lowest id counts, as in [`SceneQueries::raycast_all`]'s order. The job workers build the trees of the meshes that
    /// the ray reaches first.
    ///
    /// # Errors
    /// As [`SceneQueries::raycast_all`].
    pub fn raycast<M: QueryMeshes>(
        &mut self,
        view: &QueryScene<'_, M>,
        jobs: &JobSystem,
        ray: &WorldRay,
        layers: u32,
    ) -> Result<Option<QueryHit>, CoreError> {
        let reach = self.bvh.reach(view.batches, &view.rows, layers);
        self.answer(view.meshes, jobs, |queries| {
            queries.raycast_reaching(view, ray, layers, &reach)
        })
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
    ///
    /// # Errors
    /// As [`SceneQueries::raycast_all`].
    pub fn raycast_any<M: QueryMeshes>(
        &mut self,
        view: &QueryScene<'_, M>,
        jobs: &JobSystem,
        ray: &WorldRay,
        layers: u32,
    ) -> Result<bool, CoreError> {
        let reach = self.bvh.reach(view.batches, &view.rows, layers);
        // A hit on a built tree answers the query, so only a walk that found none runs again.
        self.answer(view.meshes, jobs, |queries| {
            let found = queries.raycast_any_reaching(view, ray, layers, &reach);
            if found {
                queries.missing.store(false, Ordering::Relaxed);
            }
            found
        })
    }

    fn raycast_any_reaching<M: QueryMeshes>(
        &self,
        view: &QueryScene<'_, M>,
        ray: &WorldRay,
        layers: u32,
        reach: &Reach,
    ) -> bool {
        self.bvh
            .raycast_any(ray, reach, |id, ray| match self.item(view, id, layers) {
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
    /// triangles. The job workers build the trees of the meshes that the ray reaches first.
    ///
    /// # Errors
    /// [`CoreError::OutOfMemory`] when a mesh's tree cannot be built for memory, with the size of
    /// the request that the heap refused, and [`CoreError::OutOfRange`] for a mesh of more
    /// triangles than a tree holds.
    pub fn raycast_all<M: QueryMeshes>(
        &mut self,
        view: &QueryScene<'_, M>,
        jobs: &JobSystem,
        ray: &WorldRay,
        layers: u32,
    ) -> Result<&[QueryHit], CoreError> {
        let mut raw = std::mem::take(&mut self.raw);
        let reach = self.bvh.reach(view.batches, &view.rows, layers);
        let walked = self.answer(view.meshes, jobs, |queries| {
            raw.clear();
            queries.bvh.raycast_all(ray, &reach, |id, cell_ray| {
                match queries.item(view, id, layers) {
                    Some(Target::Mesh(item)) => {
                        let Some((tree, mesh)) = queries.mesh_of(view.meshes, item.mesh) else {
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
        });
        if let Err(error) = walked {
            raw.clear();
            self.raw = raw;
            return Err(error);
        }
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
        Ok(&self.hits)
    }

    /// The closest hit of each of `count` rays, which `ray` gives by index, on the items on
    /// `layers`, on the job workers. The result of ray `i` is entry `i`, and a miss where `ray`
    /// gives `None`. The job workers build the trees of the meshes that the rays reach first, and
    /// the rays run again.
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
        let reach = self.bvh.reach(view.batches, &view.rows, layers);
        let walked = self.answer(view.meshes, jobs, |queries| {
            let shared = SharedMut::new(&mut out);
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
        });
        if let Err(error) = walked {
            self.batch = out;
            return Err(error);
        }
        self.batch = out;
        Ok(&self.batch)
    }

    /// Every item on `layers` with a triangle within `radius` of `center`, in no set order. The
    /// job workers build the trees of the meshes that the sphere reaches first.
    ///
    /// # Errors
    /// As [`SceneQueries::raycast_all`].
    pub fn overlap_sphere<M: QueryMeshes>(
        &mut self,
        view: &QueryScene<'_, M>,
        jobs: &JobSystem,
        center: [f64; 3],
        radius: f32,
        layers: u32,
    ) -> Result<&[QueryHit], CoreError> {
        self.overlap(view, jobs, |queries, hits| {
            queries.bvh.overlap_sphere(center, radius, |id, c| {
                let around = Aabb::of_sphere(c, radius);
                let c = c.map(f64::from);
                let r = f64::from(radius);
                if queries.item_overlaps(view, id, layers, &around, |v| {
                    sphere_touches_triangle(c, r, v)
                }) {
                    hits.push(QueryHit::overlap(queries.bvh.source(id)));
                }
            });
        })
    }

    /// Every item on `layers` with a triangle inside the box from `min` to `max`, or crossing
    /// it, in no set order. The job workers build the trees of the meshes that the box reaches
    /// first.
    ///
    /// # Errors
    /// As [`SceneQueries::raycast_all`].
    pub fn overlap_box<M: QueryMeshes>(
        &mut self,
        view: &QueryScene<'_, M>,
        jobs: &JobSystem,
        min: [f64; 3],
        max: [f64; 3],
        layers: u32,
    ) -> Result<&[QueryHit], CoreError> {
        self.overlap(view, jobs, |queries, hits| {
            queries.bvh.overlap_box(min, max, |id, b| {
                if queries.item_overlaps(view, id, layers, b, |v| box_touches_triangle(b, v)) {
                    hits.push(QueryHit::overlap(queries.bvh.source(id)));
                }
            });
        })
    }

    /// Runs an overlap query's `walk`, which fills the list of hits, until every tree it reaches
    /// is built.
    fn overlap<M: QueryMeshes>(
        &mut self,
        view: &QueryScene<'_, M>,
        jobs: &JobSystem,
        mut walk: impl FnMut(&Self, &mut Vec<QueryHit>),
    ) -> Result<&[QueryHit], CoreError> {
        let mut hits = std::mem::take(&mut self.hits);
        let walked = self.answer(view.meshes, jobs, |queries| {
            hits.clear();
            walk(queries, &mut hits);
        });
        if walked.is_err() {
            hits.clear();
        }
        self.hits = hits;
        walked.map(|()| &self.hits[..])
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
        // The mirror turns the winding over, so the triangle's own normal is -z and a ray from +z
        // meets its back.
        assert!(front_back);
        let (back, back_facing) = world_normal(&m, &tri, [0.0, 0.0, 1.0]);
        assert_eq!(back, [0.0, 0.0, -1.0]);
        assert!(!back_facing);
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
