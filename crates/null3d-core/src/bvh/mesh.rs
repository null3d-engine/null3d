//! The bottom level: one tree per mesh, over its triangles.
//!
//! The tree holds no vertex data. It keeps its nodes and the triangle order that its leaves
//! name, and each query reads the triangles from the mesh's own arrays through [`Triangles`]. A
//! mesh kept for queries therefore costs its positions and indices, plus about 16 bytes per
//! triangle for the tree (see [`MeshBvh::memory_bytes`]).
//!
//! Leaves hold up to [`LEAF_TRIANGLES`] triangles. The build is the SAH build (see
//! [`super::build`]): it runs once per mesh, on a job worker when a query first meets the mesh, or in the
//! asset tool, which stores the result in the file (see [`super::format`]).

use super::build::{SahScratch, build_sah};
use super::{
    Aabb, BoxQuery, Node, Ray, child, refit_nodes, walk_any, walk_near_first, walk_overlap,
};
use crate::CoreError;

/// The most triangles per leaf.
pub const LEAF_TRIANGLES: u32 = 4;

/// Triangles that a tree is built over and queried against. An index past the positions gives
/// a triangle of NaN corners, which no ray hits.
pub trait Triangles {
    /// The number of triangles.
    fn count(&self) -> u32;
    /// The three corners of triangle `i`.
    fn triangle(&self, i: u32) -> [[f32; 3]; 3];
    /// The first texture coordinates of triangle `i`'s three corners, in the order that
    /// [`Triangles::triangle`] gives them, or `None` for a mesh with no first texture coordinate
    /// set. A query blends them across the triangle for a hit's `uv`.
    fn triangle_uv(&self, _i: u32) -> Option<[[f32; 2]; 3]> {
        None
    }
    /// The second texture coordinates of triangle `i`'s three corners, in the order that
    /// [`Triangles::triangle`] gives them, or `None` for a mesh with no second texture coordinate
    /// set. A query blends them across the triangle for a hit's `uv1`.
    fn triangle_uv1(&self, _i: u32) -> Option<[[f32; 2]; 3]> {
        None
    }
    /// The vertex normals of triangle `i`'s three corners, in the order that
    /// [`Triangles::triangle`] gives them, or `None` for a mesh without them. A query blends and
    /// normalizes them for a hit's interpolated normal.
    fn triangle_normal(&self, _i: u32) -> Option<[[f32; 3]; 3]> {
        None
    }
    /// Adds a copy of the mesh's triangles to `into`, after the meshes that it holds. The copy
    /// gives the corners that [`Triangles::triangle`] gives. A mesh that stores its positions in
    /// its own encoding copies their bytes and leaves the decoding to the copy's reader, so the
    /// copy costs little more than moving the bytes. Returns false when memory cannot grow.
    fn copy_into(&self, into: &mut MeshCopy) -> bool {
        let n = self.count() as usize;
        if !into.reserve(n * 36, n * 3) {
            return false;
        }
        into.read = read_floats;
        let first = into.bytes.len();
        for i in 0..self.count() {
            for corner in self.triangle(i) {
                into.bytes
                    .extend(corner.iter().flat_map(|v| v.to_le_bytes()));
            }
        }
        into.indices.extend(0..n as u32 * 3);
        into.end_mesh(first, 12, 0);
        true
    }
}

/// Copies of meshes' triangles, which a job worker reads while the meshes themselves may change:
/// each vertex's position in the bytes that its mesh stores, and each triangle's three vertices.
/// The meshes share two lists, so the copies hold the room of the largest set of them that ever
/// came at once.
#[derive(Clone, Debug)]
pub struct MeshCopy {
    /// The positions' bytes, mesh after mesh.
    pub bytes: Vec<u8>,
    /// The vertex of each triangle's corners, three per triangle, mesh after mesh, each counted
    /// from its mesh's first vertex.
    pub indices: Vec<u32>,
    /// Each mesh's end in `indices`, its first byte in `bytes`, the bytes of one of its positions
    /// and its vertex format.
    meshes: Vec<[u32; 4]>,
    /// Reads a position from its bytes, given the vertex format, as the mesh itself reads it. One
    /// reader serves every mesh of the copy, and each mesh that is copied sets it, so the meshes of
    /// one copy must all be of one kind.
    pub read: fn(u32, &[u8]) -> [f32; 3],
}

impl Default for MeshCopy {
    fn default() -> Self {
        Self {
            bytes: Vec::new(),
            indices: Vec::new(),
            meshes: Vec::new(),
            read: |_, _| [f32::NAN; 3],
        }
    }
}

/// A position held as three little-endian 32-bit floats.
fn read_floats(_: u32, bytes: &[u8]) -> [f32; 3] {
    std::array::from_fn(|k| f32::from_le_bytes([0, 1, 2, 3].map(|i| bytes[k * 4 + i])))
}

impl MeshCopy {
    /// Empties the copies and keeps their room.
    pub fn clear(&mut self) {
        self.bytes.clear();
        self.indices.clear();
        self.meshes.clear();
    }

    /// Makes exact room for one more mesh of `bytes` bytes and `indices` indices. False when
    /// memory cannot grow.
    pub fn reserve(&mut self, bytes: usize, indices: usize) -> bool {
        self.bytes.try_reserve_exact(bytes).is_ok()
            && self.indices.try_reserve_exact(indices).is_ok()
            && self.meshes.try_reserve_exact(1).is_ok()
    }

    /// Ends the mesh whose bytes start at byte `first`, with positions of `size` bytes in a vertex of
    /// `format`, after [`MeshCopy::reserve`] made room for it.
    pub fn end_mesh(&mut self, first: usize, size: u32, format: u32) {
        self.meshes
            .push([self.indices.len() as u32, first as u32, size, format]);
    }

    /// The bytes of room that the copies hold.
    pub fn room(&self) -> usize {
        self.bytes.capacity() + self.indices.capacity() * 4 + self.meshes.capacity() * 16
    }

    /// The `k`th mesh copied.
    pub fn mesh(&self, k: usize) -> CopiedMesh<'_> {
        let [end, first, size, format] = self.meshes[k];
        let start = k.checked_sub(1).map_or(0, |k| self.meshes[k][0]);
        CopiedMesh {
            copy: self,
            indices: start as usize..end as usize,
            first: first as usize,
            size: size as usize,
            format,
        }
    }
}

/// One mesh of a [`MeshCopy`].
#[derive(Clone, Debug)]
pub struct CopiedMesh<'a> {
    copy: &'a MeshCopy,
    indices: std::ops::Range<usize>,
    first: usize,
    size: usize,
    format: u32,
}

impl Triangles for CopiedMesh<'_> {
    fn count(&self) -> u32 {
        (self.indices.len() / 3) as u32
    }

    // The tree's build reads each triangle once, so a call costs little beside a second copy
    // of the reading in the build.
    #[inline(never)]
    fn triangle(&self, i: u32) -> [[f32; 3]; 3] {
        std::array::from_fn(|c| {
            let v = self.copy.indices[self.indices.start + i as usize * 3 + c] as usize;
            let at = self.first + v * self.size;
            (self.copy.read)(self.format, &self.copy.bytes[at..at + self.size])
        })
    }
}

/// The corner at `index` of a position array with three floats per vertex, or NaN when the index
/// is past it.
#[inline(always)]
fn vertex(positions: &[f32], index: usize) -> [f32; 3] {
    match positions.get(index * 3..index * 3 + 3) {
        Some(&[x, y, z]) => [x, y, z],
        _ => [f32::NAN; 3],
    }
}

/// Indexed triangles: three floats per vertex, and three indices per triangle.
#[derive(Clone, Copy, Debug)]
pub struct IndexedTriangles<'a, I> {
    /// Vertex positions, x, y and z per vertex.
    pub positions: &'a [f32],
    /// Vertex indices, three per triangle.
    pub indices: &'a [I],
}

impl<I: Copy + Into<u32>> Triangles for IndexedTriangles<'_, I> {
    #[inline(always)]
    fn count(&self) -> u32 {
        (self.indices.len() / 3) as u32
    }

    #[inline(always)]
    fn triangle(&self, i: u32) -> [[f32; 3]; 3] {
        let at = i as usize * 3;
        std::array::from_fn(|c| vertex(self.positions, self.indices[at + c].into() as usize))
    }
}

/// Triangles without indices: nine floats per triangle.
#[derive(Clone, Copy, Debug)]
pub struct TriangleSoup<'a> {
    /// Corner positions, three vertices of x, y and z per triangle.
    pub positions: &'a [f32],
}

impl Triangles for TriangleSoup<'_> {
    #[inline(always)]
    fn count(&self) -> u32 {
        (self.positions.len() / 9) as u32
    }

    #[inline(always)]
    fn triangle(&self, i: u32) -> [[f32; 3]; 3] {
        std::array::from_fn(|c| vertex(self.positions, i as usize * 3 + c))
    }
}

/// Which faces a ray hits, as three.js's material `side` decides: a front face has its corners
/// counterclockwise as the ray sees them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Side {
    /// Front faces only.
    #[default]
    Front,
    /// Back faces only.
    Back,
    /// Both faces.
    Double,
    /// No face: a surface that no picture shows.
    Neither,
}

/// A ray's hit on a triangle.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TriangleHit {
    /// The distance along the ray, in multiples of its direction.
    pub t: f32,
    /// The triangle's index in the mesh.
    pub triangle: u32,
    /// The barycentric weights of the second and third corners at the hit; the first corner's
    /// is `1 - u - v`.
    pub u: f32,
    /// See `u`.
    pub v: f32,
    /// True when the ray hit the front face.
    pub front: bool,
}

/// The ray's hit on one triangle between `ray.t_min` and `ray.t_max`, by the Möller-Trumbore
/// test. Edges and corners count as inside. A triangle with no area, or one the ray runs
/// along, is never hit. A tree query and a loop over every triangle both call this test, so they
/// agree to the bit.
#[inline(always)]
pub fn ray_triangle(ray: &Ray, v: &[[f32; 3]; 3], side: Side) -> Option<(f32, f32, f32, bool)> {
    let sub = |a: [f32; 3], b: [f32; 3]| [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    let cross = |a: [f32; 3], b: [f32; 3]| {
        [
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0],
        ]
    };
    let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let e1 = sub(v[1], v[0]);
    let e2 = sub(v[2], v[0]);
    let p = cross(ray.direction, e2);
    let det = dot(e1, p);
    // A positive determinant is a front face: the corners turn counterclockwise to the ray.
    let front = det > 0.0;
    let wanted = match side {
        Side::Front => front,
        Side::Back => det < 0.0,
        Side::Double => det != 0.0,
        Side::Neither => false,
    };
    if !wanted {
        return None;
    }
    let inv = 1.0 / det;
    let s = sub(ray.origin, v[0]);
    let u = dot(s, p) * inv;
    // Each test fails for NaN.
    if !(0.0..=1.0).contains(&u) {
        return None;
    }
    let q = cross(s, e1);
    let w = dot(ray.direction, q) * inv;
    if !(w >= 0.0 && u + w <= 1.0) {
        return None;
    }
    let t = dot(e2, q) * inv;
    if !(t >= ray.t_min && t <= ray.t_max) {
        return None;
    }
    Some((t, u, w, front))
}

/// The tree over one mesh's triangles.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MeshBvh {
    pub(crate) nodes: Vec<Node>,
    pub(crate) order: Vec<u32>,
    pub(crate) bounds: Aabb,
}

impl MeshBvh {
    /// Builds the tree over a mesh's triangles. A mesh with no triangles gives an empty tree.
    ///
    /// # Errors
    /// [`CoreError::OutOfRange`] when the mesh has more than [`child::MAX_PRIMITIVES`] triangles,
    /// and [`CoreError::OutOfMemory`] when memory cannot grow for the build.
    pub fn build(mesh: &impl Triangles) -> Result<MeshBvh, CoreError> {
        Self::build_over(mesh.count(), &|tri| Aabb::of_triangle(&mesh.triangle(tri)))
    }

    /// The build of every kind of mesh: one copy of the code serves them all.
    fn build_over(n: u32, box_of: &dyn Fn(u32) -> Aabb) -> Result<MeshBvh, CoreError> {
        if n > child::MAX_PRIMITIVES {
            return Err(CoreError::OutOfRange {
                value: n,
                limit: child::MAX_PRIMITIVES,
            });
        }
        let mut order = Vec::new();
        order
            .try_reserve_exact(n as usize)
            .map_err(|error| CoreError::refused(&error))?;
        order.extend(0..n);
        let mut nodes = Vec::new();
        build_sah(
            box_of,
            &mut order,
            0..n,
            LEAF_TRIANGLES,
            &mut nodes,
            &mut SahScratch::default(),
        )
        .map_err(|error| CoreError::refused(&error))?;
        nodes.shrink_to_fit();
        let bounds = nodes.first().map_or(Aabb::EMPTY, Node::bounds);
        Ok(MeshBvh {
            nodes,
            order,
            bounds,
        })
    }

    /// The box that [`MeshBvh::build`] gives the mesh's tree, to the bit, without building the
    /// tree: one pass over the triangles that allocates nothing. A mesh with no triangles gives the
    /// empty box.
    pub fn bounds_of(mesh: &impl Triangles) -> Aabb {
        super::build::tree_bounds(mesh.count(), |tri| Aabb::of_triangle(&mesh.triangle(tri)))
    }

    /// The nodes; node 0 is the root.
    pub fn nodes(&self) -> &[Node] {
        &self.nodes
    }

    /// The triangle index of each leaf entry.
    pub fn order(&self) -> &[u32] {
        &self.order
    }

    /// The box around every triangle.
    pub fn bounds(&self) -> Aabb {
        self.bounds
    }

    /// The number of triangles.
    pub fn triangle_count(&self) -> u32 {
        self.order.len() as u32
    }

    /// The bytes the tree holds, apart from the mesh's own arrays.
    pub fn memory_bytes(&self) -> usize {
        self.nodes.len() * super::NODE_BYTES + self.order.len() * 4
    }

    /// The closest hit of the ray on the mesh, or `None`.
    pub fn raycast(&self, mesh: &impl Triangles, ray: &Ray, side: Side) -> Option<TriangleHit> {
        if self.nodes.is_empty() {
            return None;
        }
        let mut best: Option<TriangleHit> = None;
        let mut near = *ray;
        walk_near_first(&self.nodes, 0, ray, |first, count, t_max| {
            near.t_max = t_max;
            for &tri in &self.order[first as usize..(first + count) as usize] {
                if let Some((t, u, v, front)) = ray_triangle(&near, &mesh.triangle(tri), side) {
                    near.t_max = t;
                    best = Some(TriangleHit {
                        t,
                        triangle: tri,
                        u,
                        v,
                        front,
                    });
                }
            }
            near.t_max
        });
        best
    }

    /// True when the ray hits any triangle. It stops at the first hit it finds.
    pub fn raycast_any(&self, mesh: &impl Triangles, ray: &Ray, side: Side) -> bool {
        !self.nodes.is_empty()
            && walk_any(&self.nodes, 0, ray, |first, count| {
                self.order[first as usize..(first + count) as usize]
                    .iter()
                    .any(|&tri| ray_triangle(ray, &mesh.triangle(tri), side).is_some())
            })
    }

    /// Calls `visit` with every hit of the ray, in no set order.
    pub fn raycast_all(
        &self,
        mesh: &impl Triangles,
        ray: &Ray,
        side: Side,
        mut visit: impl FnMut(TriangleHit),
    ) {
        if self.nodes.is_empty() {
            return;
        }
        walk_any(&self.nodes, 0, ray, |first, count| {
            for &tri in &self.order[first as usize..(first + count) as usize] {
                if let Some((t, u, v, front)) = ray_triangle(ray, &mesh.triangle(tri), side) {
                    visit(TriangleHit {
                        t,
                        triangle: tri,
                        u,
                        v,
                        front,
                    });
                }
            }
            false
        });
    }

    /// Calls `visit` with each triangle whose leaf box touches the box `b`, in no set order,
    /// until `visit` returns true. Returns true when it did. Each triangle's own test is the
    /// caller's.
    pub fn overlap(&self, b: &Aabb, mut visit: impl FnMut(u32) -> bool) -> bool {
        if self.nodes.is_empty() || b.is_empty() {
            return false;
        }
        let query = BoxQuery::new(b);
        walk_overlap(
            &self.nodes,
            0,
            |node| query.test(node),
            |first, count| {
                self.order[first as usize..(first + count) as usize]
                    .iter()
                    .any(|&tri| visit(tri))
            },
        )
    }

    /// Refits the boxes to the mesh's current positions, keeping the tree's shape: for a mesh
    /// whose vertices moved. Queries stay exact; they slow down as the shape drifts from the
    /// build's.
    ///
    /// # Panics
    /// When the mesh has fewer triangles than the tree.
    pub fn refit(&mut self, mesh: &impl Triangles) {
        assert!(mesh.count() >= self.triangle_count());
        refit_nodes(&mut self.nodes, &self.order, |tri| {
            Aabb::of_triangle(&mesh.triangle(tri))
        });
        self.bounds = self.nodes.first().map_or(Aabb::EMPTY, Node::bounds);
    }
}

/// The closest hit by testing every triangle: the reference that tests compare trees with.
pub fn raycast_brute_force(mesh: &impl Triangles, ray: &Ray, side: Side) -> Option<TriangleHit> {
    let mut ray = *ray;
    let mut best = None;
    for tri in 0..mesh.count() {
        if let Some((t, u, v, front)) = ray_triangle(&ray, &mesh.triangle(tri), side) {
            ray.t_max = t;
            best = Some(TriangleHit {
                t,
                triangle: tri,
                u,
                v,
                front,
            });
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn faces_follow_the_winding() {
        let tri = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
        // Counterclockwise seen from +z: a ray down -z sees the front.
        let down = Ray::new([0.25, 0.25, 1.0], [0.0, 0.0, -1.0]);
        let up = Ray::new([0.25, 0.25, -1.0], [0.0, 0.0, 1.0]);
        let (t, u, v, front) = ray_triangle(&down, &tri, Side::Front).unwrap();
        assert_eq!((t, u, v, front), (1.0, 0.25, 0.25, true));
        assert!(ray_triangle(&up, &tri, Side::Front).is_none());
        assert!(!ray_triangle(&up, &tri, Side::Back).unwrap().3);
        assert!(ray_triangle(&up, &tri, Side::Double).is_some());
        assert!(ray_triangle(&down.with_max(0.5), &tri, Side::Front).is_none());
    }

    #[test]
    fn the_box_without_a_tree_is_the_tree_box_to_the_bit() {
        // Coordinates with no short binary form, far from the origin and on both sides of it,
        // so any change in the order or the rounding of the union would show.
        let mut positions = Vec::new();
        let mut x = 0.1f32;
        for i in 0..3 * 3 * 500 {
            x = (x * 1.713 + 0.337).fract();
            positions.push((x - 0.5) * if i % 7 == 0 { 9.0e4 } else { 3.3 });
        }
        for count in [0, 1, 2, 4, 5, 17, 500] {
            let mesh = TriangleSoup {
                positions: &positions[..count * 9],
            };
            let (tree, boxed) = (
                MeshBvh::build(&mesh).unwrap().bounds(),
                MeshBvh::bounds_of(&mesh),
            );
            assert_eq!(
                (tree.min.map(f32::to_bits), tree.max.map(f32::to_bits)),
                (boxed.min.map(f32::to_bits), boxed.max.map(f32::to_bits)),
                "{count} triangles"
            );
        }
    }

    #[test]
    fn small_meshes_build_and_answer() {
        let positions = [
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, //
            0.0, 0.0, -1.0, 1.0, 0.0, -1.0, 0.0, 1.0, -1.0,
        ];
        let mesh = TriangleSoup {
            positions: &positions,
        };
        let bvh = MeshBvh::build(&mesh).unwrap();
        assert_eq!(bvh.nodes().len(), 1);
        let ray = Ray::new([0.2, 0.2, 1.0], [0.0, 0.0, -1.0]);
        let hit = bvh.raycast(&mesh, &ray, Side::Front).unwrap();
        assert_eq!((hit.t, hit.triangle), (1.0, 0));
        assert!(bvh.raycast_any(&mesh, &ray, Side::Front));
        let mut all = Vec::new();
        bvh.raycast_all(&mesh, &ray, Side::Front, |h| all.push(h.triangle));
        all.sort();
        assert_eq!(all, [0, 1]);
        let empty = MeshBvh::build(&TriangleSoup { positions: &[] }).unwrap();
        assert!(empty.raycast(&mesh, &ray, Side::Front).is_none());
        assert!(!empty.raycast_any(&mesh, &ray, Side::Front));
    }

    #[test]
    fn indices_past_the_positions_never_hit() {
        let positions = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        let indices: [u16; 6] = [0, 1, 2, 0, 1, 9];
        let mesh = IndexedTriangles {
            positions: &positions,
            indices: &indices,
        };
        let bvh = MeshBvh::build(&mesh).unwrap();
        let ray = Ray::new([0.2, 0.2, 1.0], [0.0, 0.0, -1.0]);
        let mut all = Vec::new();
        bvh.raycast_all(&mesh, &ray, Side::Double, |h| all.push(h.triangle));
        assert_eq!(all, [0]);
    }
}
