//! The solver of one near piece: points with mass, links that keep their lengths, pins that follow
//! the piece, the air's push on each triangle, and simple shapes that the points stay out of. It
//! takes small substeps with one pass over the links in each (extended position based dynamics), so
//! the cloth keeps its stiffness whatever the count of substeps.

use crate::bend::RATE;
use crate::layout::*;
use crate::math::*;

/// The mass of a cubic meter of air, in kilograms.
const AIR: f32 = 1.2;
const GRAVITY: f32 = -9.81;
/// The share of the air's push that rubs along the cloth and not against it.
const RUB: f32 = 0.06;
/// The push of the shed eddies, as a share of the air's own push for each share of ripple.
const SHED: f32 = 1.6;
/// The same for a flag, whose edges shed more.
const FLAG_SHED: f32 = 2.6;
/// The share of a point's speed that the cloth's own folds take away in a second.
const DAMPING: f32 = 0.35;
/// How far a point stays off a collider, in meters.
const SKIN: f32 = 0.01;
/// The fastest that a point may move, in meters a second.
const FASTEST: f32 = 40.0;

/// The air at a piece over one step: its velocity at three places across the piece, and the
/// ripples that the piece itself sheds into it.
pub struct Air {
    pub at: [V3; 3],
    pub from: f32,
    pub to: f32,
    pub phase: f32,
    pub shed: f32,
    /// The way that a flag streams, level and of unit length, or zero for cloth that hangs.
    pub stream: V3,
}

impl Air {
    /// The air's velocity `a` meters across the piece.
    fn velocity(&self, a: f32) -> V3 {
        let t = ((a - self.from) / (self.to - self.from).max(1e-6)).clamp(0.0, 1.0) * 2.0;
        if t < 1.0 {
            mix(self.at[0], self.at[1], t)
        } else {
            mix(self.at[1], self.at[2], t - 1.0)
        }
    }
}

fn v3(f: &[f32], at: usize) -> V3 {
    [f[at], f[at + 1], f[at + 2]]
}
fn put(f: &mut [f32], at: usize, v: V3) {
    f[at..at + 3].copy_from_slice(&v);
}

/// One collider at one time. A capsule's second vector runs from its first end to its other end,
/// and a plane's is its normal.
struct Shape {
    kind: usize,
    a: V3,
    b: V3,
    radius: f32,
}

fn collider(f: &[f32], t: f32, origin: V3) -> Shape {
    Shape {
        kind: f[0] as usize,
        a: sub(mix(v3(f, 8), v3(f, 1), t), origin),
        b: mix(v3(f, 11), v3(f, 4), t),
        radius: f[7],
    }
}

/// Moves a point out of a collider, and takes away most of its slide along it.
fn keep_out(shape: &Shape, p: &mut V3, before: V3) {
    let (normal, depth) = match shape.kind {
        1 | 2 => {
            let mut center = shape.a;
            if shape.kind == 2 {
                let along = shape.b;
                let t =
                    (dot(sub(*p, shape.a), along) / dot(along, along).max(1e-9)).clamp(0.0, 1.0);
                center = add(shape.a, scale(along, t));
            }
            let out = sub(*p, center);
            let reach = shape.radius + SKIN;
            let l2 = dot(out, out);
            if l2 >= reach * reach {
                return;
            }
            let l = l2.sqrt();
            (unit(out, [0.0, 1.0, 0.0]), reach - l)
        }
        3 => {
            let height = dot(sub(*p, shape.a), shape.b) - SKIN;
            if height >= 0.0 {
                return;
            }
            (shape.b, -height)
        }
        _ => return,
    };
    let out = add(*p, scale(normal, depth));
    let moved = sub(out, before);
    let slide = sub(moved, scale(normal, dot(moved, normal)));
    *p = sub(out, scale(slide, 0.4));
}

/// The most pairs of points that one step holds apart.
const MOST_PAIRS: usize = 2048;
/// The cells of the grid that finds the points near each other.
const CELLS: usize = 1024;

/// The room that finds the parts of a cloth that touch, made once for all pieces.
pub struct Touch {
    /// The first point in each cell, and the next point in the same cell.
    first: [u16; CELLS],
    next: Vec<u16>,
    pairs: Vec<[u16; 2]>,
}

impl Default for Touch {
    fn default() -> Self {
        Touch {
            first: [u16::MAX; CELLS],
            next: Vec::new(),
            pairs: Vec::new(),
        }
    }
}

impl Touch {
    /// Lists the pairs of points that lie closer than `gap` in the air and farther apart than twice
    /// that on the flat cloth, which are the layers of a fold.
    fn find(&mut self, points: &[f32], rest: &[f32], from: usize, gap: f32) {
        self.pairs.clear();
        self.first.fill(u16::MAX);
        self.next.clear();
        self.next.resize(points.len() / 6, u16::MAX);
        let cell = |v: f32| (v / gap).floor() as i32;
        let hash = |x: i32, y: i32, z: i32| {
            (x.wrapping_mul(73_856_093) ^ y.wrapping_mul(19_349_663) ^ z.wrapping_mul(83_492_791))
                as usize
                % CELLS
        };
        for p in from..points.len() / 6 {
            let at = v3(points, p * 6);
            let [x, y, z] = at.map(cell);
            for k in 0..27 {
                let mut other = self.first[hash(x + k % 3 - 1, y + k / 3 % 3 - 1, z + k / 9 - 1)];
                while other != u16::MAX {
                    let q = other as usize;
                    let apart = sub(v3(points, q * 6), at);
                    if dot(apart, apart) < gap * gap {
                        let flat = sub(v3(rest, q * REST), v3(rest, p * REST));
                        // Two cells can share a place in the table, so a pair can come up twice. The
                        // second time finds the pair already apart.
                        if dot(flat, flat) > 4.0 * gap * gap && self.pairs.len() < MOST_PAIRS {
                            self.pairs.push([p as u16, other]);
                        }
                    }
                    other = self.next[q];
                }
            }
            let own = hash(x, y, z);
            self.next[p] = self.first[own];
            self.first[own] = p as u16;
        }
    }

    /// Pushes the listed pairs apart to `gap`.
    fn part(&self, points: &mut [f32], rest: &[f32], gap: f32) {
        for pair in &self.pairs {
            let [i, j] = pair.map(usize::from);
            let (wi, wj) = (rest[i * REST + 3], rest[j * REST + 3]);
            let (a, b) = (v3(points, i * 6), v3(points, j * 6));
            let d = sub(b, a);
            let l = length(d);
            if l >= gap || l < 1e-6 || wi + wj == 0.0 {
                continue;
            }
            let s = 0.5 * (l - gap) / (l * (wi + wj));
            put(points, i * 6, add(a, scale(d, s * wi)));
            put(points, j * 6, sub(b, scale(d, s * wj)));
        }
    }
}

/// Runs one fixed step of a slot's points. `shape` holds the header and the shapes, and `points`
/// each point's place and velocity, counted from the slot's origin.
#[allow(clippy::too_many_arguments)]
pub fn step(
    shape: &[f32],
    pattern: &[f32],
    points: &mut [f32],
    before: &Place,
    now: &Place,
    origin: V3,
    air: &Air,
    colliders: &[f32],
    substeps: usize,
    touch: &mut Touch,
) {
    let count = pattern[P_POINTS] as usize;
    let rest = &shape[pattern[P_REST_AT] as usize..][..count * REST];
    let bends = &shape[pattern[P_BEND_AT] as usize..][..count * BEND];
    let links = &shape[pattern[P_LINK_AT] as usize..][..pattern[P_LINKS] as usize * LINK];
    let triangles =
        &shape[pattern[P_TRIANGLE_AT] as usize..][..pattern[P_TRIANGLES] as usize * TRIANGLE];
    let h = 1.0 / (RATE * substeps as f32);
    let keep = 1.0 - DAMPING * h;
    let rope = pattern[P_ROPE] as usize;
    let push = 0.5 * AIR * h;
    let hang = pattern[P_KIND] == 0.0;
    let ripple = air.shed * pattern[P_RIPPLE] * if hang { SHED } else { FLAG_SHED };
    let gap = pattern[P_GAP];
    if gap > 0.0 {
        touch.find(points, rest, rope, gap);
    }
    for sub_step in 0..substeps {
        let t = (sub_step + 1) as f32 / substeps as f32;
        // The air pushes on each triangle against its speed through the air, along its normal.
        for tri in triangles.as_chunks::<TRIANGLE>().0 {
            let (i, j, k) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
            let (pi, pj, pk) = (v3(points, i * 6), v3(points, j * 6), v3(points, k * 6));
            // Twice the triangle's area, along its normal.
            let n = cross(sub(pj, pi), sub(pk, pi));
            let area2 = length(n);
            if area2 < 1e-9 {
                continue;
            }
            let bend = &bends[i * BEND..][..BEND];
            let speed = scale(
                add(
                    add(v3(points, i * 6 + 3), v3(points, j * 6 + 3)),
                    v3(points, k * 6 + 3),
                ),
                1.0 / 3.0,
            );
            let flow = sub(air.velocity(bend[0]), speed);
            let across = dot(flow, n) / area2;
            let l = length(flow);
            // The eddies that the cloth sheds run along it and push its sides in turn.
            let turn = if hang {
                air.phase - bend[1] * pattern[P_WAVE_ALONG] + bend[0] * pattern[P_WAVE_ACROSS]
            } else {
                air.phase - bend[0] * pattern[P_WAVE_ALONG] + bend[1] * pattern[P_WAVE_ACROSS]
            };
            // The waves of a flag start close to its pole and grow toward its free end.
            let share = if hang { bend[3] } else { 0.4 + 0.6 * bend[3] };
            let shed = ripple * share * l * l * (0.7 * turn.sin() + 0.3 * (1.7 * turn).sin());
            // Cloth that hangs spills the air as it leans. A flag lies along the air, where the push
            // grows with the angle alone.
            let grip = if hang { across.abs() } else { l };
            let pressure = push * 0.5 * (across * grip + shed) / 3.0;
            let force = add(
                scale(n, pressure),
                scale(flow, push * 0.5 * area2 * l * RUB / 3.0),
            );
            for p in [i, j, k] {
                let w = rest[p * REST + 3];
                let v = add(v3(points, p * 6 + 3), scale(force, w));
                put(points, p * 6 + 3, v);
            }
        }
        for p in 0..rope {
            let w = rest[p * REST + 3];
            if w > 0.0 {
                let v = v3(points, p * 6 + 3);
                let flow = sub(air.velocity(bends[p * BEND]), v);
                let f = push * pattern[P_ROPE_AREA] * length(flow) * w;
                put(points, p * 6 + 3, add(v, scale(flow, f)));
            }
        }
        // Each point moves by its speed, and the pins move with the piece. The velocity's place
        // holds the point's last place until the links are done.
        for p in 0..count {
            let at = v3(points, p * 6);
            let r = &rest[p * REST..][..REST];
            let next = if r[3] == 0.0 {
                let local = [r[0], r[1], r[2]];
                sub(mix(before.out(local), now.out(local), t), origin)
            } else {
                let mut v = scale(v3(points, p * 6 + 3), keep);
                v[1] += GRAVITY * h;
                let speed = length(v);
                if speed > FASTEST {
                    v = scale(v, FASTEST / speed);
                }
                add(at, scale(v, h))
            };
            put(points, p * 6, next);
            put(points, p * 6 + 3, at);
        }
        for link in links.as_chunks::<LINK>().0 {
            let (i, j) = (link[0] as usize, link[1] as usize);
            let (wi, wj) = (rest[i * REST + 3], rest[j * REST + 3]);
            let (a, b) = (v3(points, i * 6), v3(points, j * 6));
            let d = sub(b, a);
            let l = length(d);
            let w = wi + wj;
            if w == 0.0 || l < 1e-9 {
                continue;
            }
            let s = (l - link[2]) / (l * (w + link[3] / (h * h)));
            put(points, i * 6, add(a, scale(d, s * wi)));
            put(points, j * 6, sub(b, scale(d, s * wj)));
        }
        if gap > 0.0 {
            touch.part(points, rest, gap);
        }
        // A flag's pole takes the place on the wind's side of its hoist, so no point goes there.
        if air.stream != [0.0; 3] {
            let pole = sub(mix(before.at, now.at, t), origin);
            for p in (0..count).filter(|p| rest[p * REST + 3] > 0.0) {
                let at = v3(points, p * 6);
                let past = dot(sub(at, pole), air.stream);
                if past < 0.0 {
                    put(points, p * 6, sub(at, scale(air.stream, past)));
                }
            }
        }
        for c in colliders.as_chunks::<COLLIDER>().0 {
            if c[0] == 0.0 {
                continue;
            }
            let shape = collider(c, t, origin);
            for p in 0..count {
                if rest[p * REST + 3] > 0.0 {
                    let mut at = v3(points, p * 6);
                    keep_out(&shape, &mut at, v3(points, p * 6 + 3));
                    put(points, p * 6, at);
                }
            }
        }
        for p in 0..count {
            let v = scale(sub(v3(points, p * 6), v3(points, p * 6 + 3)), 1.0 / h);
            put(points, p * 6 + 3, v);
        }
    }
}
