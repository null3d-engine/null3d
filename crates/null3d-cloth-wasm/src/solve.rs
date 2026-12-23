//! The solver of a near rope or a line of pennants: points with mass, links that keep their lengths,
//! pins that follow the piece, the air's push on each triangle, and simple shapes that the points
//! stay out of. It takes small substeps with one pass over the links in each (extended position
//! based dynamics), so a piece keeps its stiffness whatever the count of substeps. `grid.rs` solves
//! the woven pieces by the same rules, and shares the air and the shapes that this file holds.

use crate::bend::RATE;
use crate::layout::*;
use crate::math::*;

/// The mass of a cubic meter of air, in kilograms.
pub const AIR: f32 = 1.2;
pub const GRAVITY: f32 = -9.81;
/// The share of the air's push that rubs along the cloth and not against it.
pub const RUB: f32 = 0.06;
/// The push of the shed eddies, as a share of the air's own push for each share of ripple.
const SHED: f32 = 1.6;
/// The share of a point's speed that the cloth's own folds take away in a second.
pub const DAMPING: f32 = 0.35;
/// How far a point stays off a collider, in meters.
const SKIN: f32 = 0.01;
/// The fastest that a point may move, in meters a second.
pub const FASTEST: f32 = 40.0;
/// The speed of sound along a cord, in meters a second, which says how far a pull stretches it: a
/// bare rope's, about that of nylon, and that of the cord that carries pennants. The pennants'
/// threads give by themselves, and a long line of them shakes on a cord that gives as much as a rope.
const ROPE_SOUND: f32 = 2000.0;
const PENNANT_SOUND: f32 = 16000.0;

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
    pub fn velocity(&self, a: f32) -> V3 {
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
pub struct Shape {
    kind: usize,
    a: V3,
    b: V3,
    radius: f32,
}

/// One collider's floats, from the block.
pub struct Solid<'a>(&'a [f32; COLLIDER]);

impl Solid<'_> {
    /// The collider at a share of the step, counted from `origin`.
    pub fn at(&self, t: f32, origin: V3) -> Shape {
        let f = self.0;
        Shape {
            kind: f[0] as usize,
            a: sub(mix(v3(f, 8), v3(f, 1), t), origin),
            b: mix(v3(f, 11), v3(f, 4), t),
            radius: f[7],
        }
    }
}

/// The rounds in which a rope and its pennants settle in each small step.
const ROUNDS: usize = 3;
/// The most colliders that one piece meets in a step.
const MOST_SOLIDS: usize = 16;

/// The colliders that a piece of `radius` can reach in one step.
pub fn shapes_near<'a>(
    colliders: &'a [f32],
    origin: V3,
    before: &Place,
    now: &Place,
    radius: f32,
) -> [Option<Solid<'a>>; MOST_SOLIDS] {
    let mut near = std::array::from_fn(|_| None);
    let mut count = 0;
    // Cloth hangs within its own size of the place that holds it.
    let reach =
        4.0 * radius * now.scale.into_iter().fold(0.0, f32::max) + length(sub(now.at, before.at));
    for f in colliders.as_chunks::<COLLIDER>().0 {
        let solid = Solid(f);
        let shape = solid.at(1.0, origin);
        let apart = sub(sub(now.at, origin), shape.a);
        let (far, size) = match shape.kind {
            1 => (length(apart), shape.radius),
            2 => (length(apart), shape.radius + length(shape.b)),
            3 => (dot(apart, shape.b), 0.0),
            _ => continue,
        };
        let moved = length(sub(v3(f, 1), v3(f, 8))) + length(sub(v3(f, 4), v3(f, 11)));
        if far < reach + size + moved && count < MOST_SOLIDS {
            near[count] = Some(solid);
            count += 1;
        }
    }
    near
}

/// Moves a point out of a collider, and takes away most of its slide along it.
pub fn keep_out(shape: &Shape, p: &mut V3, before: V3) {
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

/// The flow past the cloth, no faster than `most`: a stronger wind pushes no harder than the links can
/// hold in one small step.
fn held(flow: V3, most: f32) -> V3 {
    scale(flow, (most / length(flow).max(1e-6)).min(1.0))
}

/// The room that a chain of links is solved in: a rope, or a cloth's edge from peg to peg.
#[derive(Default)]
pub struct Chain {
    /// For each link: its way, its tie to the next link and its pull.
    links: Vec<(V3, f32, f32)>,
}

impl Chain {
    /// Brings every link of a chain to its length at once, however long the chain is. One pass over
    /// the links alone would leave a taut rope longer than it is. The lengths are `long` times theirs.
    /// Each link gives a little to its pull, as a cord does: `reach` is how far sound runs along the
    /// cord in a small step. A straight chain between two pins has no single answer without that give.
    pub fn hold(
        &mut self,
        places: &mut [V3],
        weights: &[f32],
        lengths: &[f32],
        long: f32,
        reach: f32,
    ) {
        self.links.clear();
        // The link before: its way, 1 over what it carries, and its pull.
        let mut last = ([0.0; 3], 0.0, 0.0);
        for (k, ends) in places.windows(2).enumerate() {
            let d = sub(ends[1], ends[0]);
            let l = length(d).max(1e-9);
            let way = scale(d, 1.0 / l);
            // Two links share the point between them, so a pull on one moves the other's end.
            let tie = -dot(last.0, way) * weights[k];
            let share = tie * last.1;
            let share_of_reach = lengths[k] * long / reach;
            let give = 1.0 + 0.5 * share_of_reach * share_of_reach;
            let carries = 1.0 / ((weights[k] + weights[k + 1]) * give - tie * share).max(1e-9);
            let pull = (lengths[k] * long - l - tie * last.2) * carries;
            if let Some(link) = self.links.last_mut() {
                link.1 = share;
            }
            self.links.push((way, 0.0, pull));
            last = (way, carries, pull);
        }
        let mut next = ([0.0; 3], 0.0);
        for (k, place) in places.iter_mut().enumerate().rev() {
            let (way, pull) = match k.checked_sub(1) {
                Some(link) => {
                    let (way, share, pull) = self.links[link];
                    (way, pull - share * next.1)
                }
                None => ([0.0; 3], 0.0),
            };
            let moved = sub(scale(way, pull), scale(next.0, next.1));
            *place = add(*place, scale(moved, weights[k]));
            next = (way, pull);
        }
    }
}

/// The room that a rope is solved in, kept between requests.
#[derive(Default)]
pub struct Rope {
    chain: Chain,
    places: Vec<V3>,
    weights: Vec<f32>,
    lengths: Vec<f32>,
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
    cord: &mut Rope,
) {
    let count = pattern[P_POINTS] as usize;
    let rest = &shape[pattern[P_REST_AT] as usize..][..count * REST];
    let bends = &shape[pattern[P_BEND_AT] as usize..][..count * BEND];
    let links = &shape[pattern[P_LINK_AT] as usize..][..pattern[P_LINKS] as usize * LINK];
    let triangles =
        &shape[pattern[P_TRIANGLE_AT] as usize..][..pattern[P_TRIANGLES] as usize * TRIANGLE];
    let h = 1.0 / (RATE * substeps as f32);
    let keep = 1.0 - DAMPING * h;
    let sound = if triangles.is_empty() {
        ROPE_SOUND
    } else {
        PENNANT_SOUND
    };
    let reach = sound * h;
    let rope = pattern[P_ROPE] as usize;
    let push = 0.5 * AIR * h;
    let ripple = air.shed * pattern[P_RIPPLE] * SHED;
    let solids = shapes_near(colliders, origin, before, now, pattern[P_RADIUS]);
    cord.weights.clear();
    cord.weights.extend((0..rope).map(|p| rest[p * REST + 3]));
    cord.lengths.clear();
    cord.lengths
        .extend((1..rope).map(|p| length(sub(v3(rest, p * REST), v3(rest, (p - 1) * REST)))));
    for sub_step in 0..substeps {
        let t = (sub_step + 1) as f32 / substeps as f32;
        // A line grows with the gap between its ends, so it hangs as loose as it was made.
        let long = before.scale[0] + (now.scale[0] - before.scale[0]) * t;
        // The air pushes on each triangle against its speed through the air, along its normal.
        for tri in triangles.as_chunks::<TRIANGLE>().0 {
            let (i, j, k) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
            let (pi, pj, pk) = (
                v3(points, i * POINT),
                v3(points, j * POINT),
                v3(points, k * POINT),
            );
            // Twice the triangle's area, along its normal.
            let n = cross(sub(pj, pi), sub(pk, pi));
            let area2 = length(n);
            if area2 < 1e-9 {
                continue;
            }
            let bend = &bends[i * BEND..][..BEND];
            let speed = scale(
                add(
                    add(v3(points, i * POINT + 3), v3(points, j * POINT + 3)),
                    v3(points, k * POINT + 3),
                ),
                1.0 / 3.0,
            );
            let flow = held(sub(air.velocity(bend[0]), speed), pattern[P_MOST_AIR]);
            let across = dot(flow, n) / area2;
            let l = length(flow);
            // The eddies that the cloth sheds run along it and push its sides in turn.
            let turn =
                air.phase - bend[1] * pattern[P_WAVE_ALONG] + bend[0] * pattern[P_WAVE_ACROSS];
            let shed = ripple * bend[3] * l * l * (0.7 * turn.sin() + 0.3 * (1.7 * turn).sin());
            // Cloth that hangs spills the air as it leans.
            let pressure = push * 0.5 * (across * across.abs() + shed) / 3.0;
            let force = add(
                scale(n, pressure),
                scale(flow, push * 0.5 * area2 * l * RUB / 3.0),
            );
            for p in [i, j, k] {
                let w = rest[p * REST + 3];
                let v = add(v3(points, p * POINT + 3), scale(force, w));
                put(points, p * POINT + 3, v);
            }
        }
        for p in 0..rope {
            let w = rest[p * REST + 3];
            if w > 0.0 {
                let v = v3(points, p * POINT + 3);
                let flow = held(sub(air.velocity(bends[p * BEND]), v), pattern[P_MOST_AIR]);
                let f = push * pattern[P_ROPE_AREA] * length(flow) * w;
                put(points, p * POINT + 3, add(v, scale(flow, f)));
            }
        }
        // Each point moves by its speed, and the pins move with the piece. The velocity's place
        // holds the point's last place until the links are done.
        for p in 0..count {
            let at = v3(points, p * POINT);
            let r = &rest[p * REST..][..REST];
            let next = if r[3] == 0.0 {
                let local = [r[0], r[1], r[2]];
                sub(mix(before.out(local), now.out(local), t), origin)
            } else {
                let mut v = scale(v3(points, p * POINT + 3), keep);
                v[1] += GRAVITY * h;
                let speed = length(v);
                if speed > FASTEST {
                    v = scale(v, FASTEST / speed);
                }
                add(at, scale(v, h))
            };
            put(points, p * POINT, next);
            put(points, p * POINT + 3, at);
        }
        // The pennants pull on their rope and the rope on them, so the two settle in turns.
        for _ in 0..ROUNDS {
            for link in links.as_chunks::<LINK>().0 {
                let (i, j) = (link[0] as usize, link[1] as usize);
                let (wi, wj) = (rest[i * REST + 3], rest[j * REST + 3]);
                let (a, b) = (v3(points, i * POINT), v3(points, j * POINT));
                let d = sub(b, a);
                let l = length(d);
                let w = wi + wj;
                if w == 0.0 || l < 1e-9 {
                    continue;
                }
                let s = (l - link[2] * long) / (l * (w + link[3] / (h * h)));
                put(points, i * POINT, add(a, scale(d, s * wi)));
                put(points, j * POINT, sub(b, scale(d, s * wj)));
            }
            cord.places.clear();
            cord.places.extend((0..rope).map(|p| v3(points, p * POINT)));
            cord.chain
                .hold(&mut cord.places, &cord.weights, &cord.lengths, long, reach);
            for (p, place) in cord.places.iter().enumerate() {
                put(points, p * POINT, *place);
            }
        }
        for solid in solids.iter().flatten() {
            let shape = solid.at(t, origin);
            for p in 0..count {
                if rest[p * REST + 3] > 0.0 {
                    let mut at = v3(points, p * POINT);
                    keep_out(&shape, &mut at, v3(points, p * POINT + 3));
                    put(points, p * POINT, at);
                }
            }
        }
        for p in 0..count {
            let v = scale(
                sub(v3(points, p * POINT), v3(points, p * POINT + 3)),
                1.0 / h,
            );
            put(points, p * POINT + 3, v);
        }
    }
}
