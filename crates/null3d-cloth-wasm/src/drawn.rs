//! The drawn shape of a solved piece: the mesh of a woven piece is finer than the grid that the
//! solver moves, and lies on the smooth curves through its points. In time, each vertex follows the
//! smooth curve through three steps, from halfway between the first two to halfway between the last
//! two, so the next answer goes on with the same place and speed.

use std::simd::prelude::*;

use crate::layout::*;
use crate::math::*;
use crate::pair;

/// A place in the first three lanes.
type P4 = f32x4;

/// A solved piece's points at the last two steps. The block holds those of the step before.
pub struct Shapes<'a> {
    pub last: &'a [V3],
    pub next: &'a [V3],
}

/// The room that the drawn shapes are worked out in, kept between requests.
#[derive(Default)]
pub struct Drawn {
    /// Where each point starts, its move over the step, and that move's change.
    points: [Vec<V3>; 3],
    curves: [Vec<P4>; 3],
    middle: Vec<P4>,
    wider: Vec<P4>,
    normals: Vec<V3>,
}

/// The least part of a scalloped edge's height that hangs between two scallops.
const SCALLOP: f32 = 0.62;

fn four(v: V3) -> P4 {
    P4::from_array([v[0], v[1], v[2], 0.0])
}

impl Drawn {
    /// Writes each vertex's place at the curve's start, its move and its normal.
    pub fn write(
        &mut self,
        fixed: &[f32],
        moving: &mut [f32],
        shape: &[f32],
        slot: &[f32; SLOT],
        shapes: &Shapes,
    ) {
        let live = fixed[H_LIVE_AT] as usize;
        let columns = shape[P_COLUMNS] as usize;
        let state = slot[S_POINT_AT] as usize - live;
        let count = shape[P_POINTS] as usize;
        let [starts, moves, turns] = &mut self.points;
        for list in [&mut *starts, &mut *moves, &mut *turns] {
            list.clear();
        }
        let points = moving[state..][..count * POINT].as_chunks::<POINT>().0;
        for (point, (b, c)) in points.iter().zip(shapes.last.iter().zip(shapes.next)) {
            let a = [point[6], point[7], point[8]];
            starts.push(mix(a, *b, 0.5));
            moves.push(sub(*b, a));
            turns.push(sub(sub(*c, *b), sub(*b, a)));
        }
        let total = shape[P_VERTICES] as usize;
        if columns == 0 {
            self.gather(fixed, shape, shapes.next);
            return self.strung(fixed, moving, shape, slot);
        }
        let doubles = shape[P_DOUBLES] as usize;
        let wide = ((columns - 1) << doubles) + 1;
        for (curve, points) in self.curves.iter_mut().zip(&self.points) {
            finer(points, columns, doubles, curve, &mut self.wider);
            if shape[P_SCALLOPS] > 0.0 {
                scallop(curve, wide, shape);
            }
        }
        let [starts, moves, turns] = &self.curves;
        self.middle.clear();
        self.middle.extend(
            starts
                .iter()
                .zip(moves.iter().zip(turns))
                .map(|(s, (d, e))| s + d * P4::splat(0.5) + e * P4::splat(0.125)),
        );
        let (offsets, shorts) = room(moving, slot, live, total);
        let (changes, normals) = shorts.split_at_mut(total * 4);
        let rows = total / wide;
        let vertices = fixed[shape[P_VERTEX_AT] as usize..][..total * VERTEX]
            .as_chunks::<VERTEX>()
            .0;
        for row in 0..rows {
            let (up, down) = (row.saturating_sub(1) * wide, (row + 1).min(rows - 1) * wide);
            for column in 0..wide {
                let v = row * wide + column;
                let (left, right) = (column.saturating_sub(1), (column + 1).min(wide - 1));
                let x = self.middle[row * wide + right] - self.middle[row * wide + left];
                let y = self.middle[up + column] - self.middle[down + column];
                let n = simd_swizzle!(x, [1, 2, 0, 3]) * simd_swizzle!(y, [2, 0, 1, 3])
                    - simd_swizzle!(x, [2, 0, 1, 3]) * simd_swizzle!(y, [1, 2, 0, 3]);
                let l = (n * n).reduce_sum().sqrt().max(1e-12);
                let from = &vertices[v];
                put(
                    offsets,
                    changes,
                    normals,
                    v,
                    starts[v] - P4::from_array([from[3], from[4], from[5], 0.0]),
                    moves[v],
                    turns[v],
                    n / P4::splat(l),
                );
            }
        }
    }

    /// The normals of a shape's points, from the triangles around each.
    fn gather(&mut self, fixed: &[f32], shape: &[f32], now: &[V3]) {
        self.normals.clear();
        self.normals.resize(now.len(), [0.0; 3]);
        let triangles =
            &fixed[shape[P_TRIANGLE_AT] as usize..][..shape[P_TRIANGLES] as usize * TRIANGLE];
        for tri in triangles.as_chunks::<TRIANGLE>().0 {
            let [i, j, k] = tri.map(|p| p as usize);
            let n = cross(sub(now[j], now[i]), sub(now[k], now[i]));
            for p in [i, j, k] {
                self.normals[p] = add(self.normals[p], n);
            }
        }
    }

    /// Writes a rope and the pennants on it, whose vertices draw points of their own.
    fn strung(&self, fixed: &[f32], moving: &mut [f32], shape: &[f32], slot: &[f32; SLOT]) {
        let rope = shape[P_ROPE] as usize;
        let total = shape[P_VERTICES] as usize;
        let [starts, moves, turns] = &self.points;
        let (offsets, shorts) = room(moving, slot, fixed[H_LIVE_AT] as usize, total);
        let (changes, normals) = shorts.split_at_mut(total * 4);
        let vertices = &fixed[shape[P_VERTEX_AT] as usize..][..total * VERTEX];
        for (v, from) in vertices.as_chunks::<VERTEX>().0.iter().enumerate() {
            let k = from[0] as usize;
            let mut start = sub(starts[k], [from[3], from[4], from[5]]);
            let mut normal = unit(self.normals[k], [0.0, 0.0, 1.0]);
            if k < rope && (from[1] != 0.0 || from[2] != 0.0) {
                let (side, up) = around(starts, k, rope);
                let out = add(scale(side, from[1]), scale(up, from[2]));
                start = add(start, out);
                normal = unit(out, up);
            }
            put(
                offsets,
                changes,
                normals,
                v,
                four(start),
                four(moves[k]),
                four(turns[k]),
                four(normal),
            );
        }
    }
}

/// The two directions out from a rope's middle at one of its points.
fn around(places: &[V3], k: usize, rope: usize) -> (V3, V3) {
    let ahead = places[(k + 1).min(rope - 1)];
    let behind = places[k.saturating_sub(1)];
    let along = unit(sub(ahead, behind), [1.0, 0.0, 0.0]);
    let side = unit(cross(along, [0.0, 1.0, 0.0]), [0.0, 0.0, 1.0]);
    (side, cross(side, along))
}

/// The slot's room for its vertices' starts, and for their moves and normals.
fn room<'a>(
    moving: &'a mut [f32],
    slot: &[f32; SLOT],
    live: usize,
    total: usize,
) -> (&'a mut [f32], &'a mut [i16]) {
    let offsets = slot[S_OFFSET_AT] as usize - live;
    let shorts = slot[S_SHORT_AT] as usize - live;
    let (head, tail) = moving.split_at_mut(shorts);
    let floats = &mut tail[..(total * 7).div_ceil(2)];
    // SAFETY: a 16-bit number takes any bits and half the alignment of a float, and the slice covers
    // these floats alone, which nothing else holds while it lives.
    let shorts =
        unsafe { std::slice::from_raw_parts_mut(floats.as_mut_ptr().cast::<i16>(), total * 7) };
    (&mut head[offsets..offsets + total * 4], shorts)
}

/// Writes one vertex. The change of its move goes into the numbers that its place and its move leave
/// over.
#[allow(clippy::too_many_arguments)]
fn put(
    offsets: &mut [f32],
    changes: &mut [i16],
    normals: &mut [i16],
    v: usize,
    start: P4,
    moved: P4,
    turned: P4,
    normal: P4,
) {
    let curve = turned / P4::splat(CURVE_SCALE);
    let mut start = start.to_array();
    start[3] = pair(curve[0], curve[1]);
    offsets[v * 4..v * 4 + 4].copy_from_slice(&start);
    let mut moved = moved / P4::splat(STEP_SCALE);
    moved[3] = curve[2];
    changes[v * 4..v * 4 + 4].copy_from_slice(&small(moved));
    normals[v * 3..v * 3 + 3].copy_from_slice(&small(normal)[..3]);
}

/// Shares from -1 to 1 as 16-bit numbers.
fn small(x: P4) -> [i16; 4] {
    let whole = x.simd_clamp(P4::splat(-1.0), P4::splat(1.0)) * P4::splat(32767.0);
    whole.cast::<i16>().to_array()
}

/// Draws a grid finer: twice the rows, and the columns doubled `doubles` times. The points stay, and
/// each new one lies on the smooth curve through its four neighbors.
fn finer(places: &[V3], columns: usize, doubles: usize, out: &mut Vec<P4>, wider: &mut Vec<P4>) {
    let rows = places.len() / columns;
    let wide = ((columns - 1) << doubles) + 1;
    let tall = rows * 2 - 1;
    let step = 1 << doubles;
    out.clear();
    out.resize(wide * tall, P4::splat(0.0));
    for (places, line) in places.chunks_exact(columns).zip(out.chunks_mut(wide * 2)) {
        for (k, place) in places.iter().enumerate() {
            line[k * step] = four(*place);
        }
        for halving in 0..doubles {
            let step = step >> halving;
            curve(&mut line[..wide], step);
        }
    }
    // The new rows, a whole row at a time.
    wider.clear();
    wider.resize(wide, P4::splat(0.0));
    for row in 0..rows - 1 {
        let at = |row: usize| row * 2 * wide;
        for column in 0..wide {
            let (b, c) = (out[at(row) + column], out[at(row + 1) + column]);
            let a = if row > 0 {
                out[at(row - 1) + column]
            } else {
                b + b - c
            };
            let d = if row + 2 < rows {
                out[at(row + 2) + column]
            } else {
                c + c - b
            };
            wider[column] = between(a, b, c, d);
        }
        out[at(row) + wide..][..wide].copy_from_slice(wider);
    }
}

/// The place halfway along a smooth curve from `b` to `c`.
fn between(a: P4, b: P4, c: P4, d: P4) -> P4 {
    (b + c) * P4::splat(0.5625) - (a + d) * P4::splat(0.0625)
}

/// Fills the place halfway between each two places that lie `step` apart. Past an end, the line goes
/// on straight.
fn curve(line: &mut [P4], step: usize) {
    let last = line.len() - 1;
    for at in (0..last).step_by(step) {
        let (b, c) = (line[at], line[at + step]);
        let a = if at > 0 { line[at - step] } else { b + b - c };
        let d = if at + step < last {
            line[at + 2 * step]
        } else {
            c + c - b
        };
        line[at + step / 2] = between(a, b, c, d);
    }
}

/// Draws up the lower edge between scallops: each column's rows below the edge's start share the
/// part of the cloth that its scallop leaves.
fn scallop(places: &mut [P4], wide: usize, shape: &[f32]) {
    let first = shape[P_EDGE_ROW] as usize;
    let rows = places.len() / wide;
    for column in 0..wide {
        let u = column as f32 / (wide - 1) as f32;
        let round = (std::f32::consts::PI * u * shape[P_SCALLOPS])
            .sin()
            .abs()
            .sqrt();
        let share = SCALLOP + (1.0 - SCALLOP) * round;
        // Each row takes a place above its own, so the rows go from the edge up.
        for row in (first + 1..rows).rev() {
            let from = (row - first) as f32 * share;
            let above = first + from as usize;
            let below = (above + 1).min(rows - 1);
            let t = P4::splat(from.fract());
            let (a, b) = (places[above * wide + column], places[below * wide + column]);
            places[row * wide + column] = a + (b - a) * t;
        }
    }
}
