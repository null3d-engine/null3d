//! The solver of a woven piece: a grid of points in rows, held in one array for each number, so that
//! four points go through each sum at once. The rows run away from the pins. Each thread is solved
//! whole, first along the rows and then down them, so it keeps its length whatever hangs from it.

use std::simd::prelude::*;
use std::simd::{Select, StdFloat};

use crate::bend::RATE;
use crate::layout::*;
use crate::math::*;
use crate::solve::{AIR, Air, DAMPING, FASTEST, GRAVITY, RUB, keep_out, shapes_near};

type F4 = f32x4;
/// Four vectors, by axis.
type W3 = [F4; 3];

/// The push of the shed eddies, as a share of the air's own push for each share of ripple.
const SHED: f32 = 1.6;
/// The same for a flag, whose edges shed more.
const FLAG_SHED: f32 = 2.6;
/// The give of a link along a thread.
const TIGHT: f32 = 1e-7;
/// The most pairs of points that one step holds apart.
const MOST_PAIRS: usize = 2048;
/// The cells of the table that finds the points near each other.
const CELLS: usize = 1024;

/// The links from a point, by the columns and the rows to their other end.
const LINKS: [(isize, usize); 6] = [(1, 0), (2, 0), (0, 1), (1, 1), (-1, 1), (0, 2)];

fn splat(x: f32) -> F4 {
    F4::splat(x)
}
fn load(f: &[f32], at: usize) -> F4 {
    F4::from_slice(&f[at..at + 4])
}
fn load3(f: &[Vec<f32>; 3], at: usize) -> W3 {
    [load(&f[0], at), load(&f[1], at), load(&f[2], at)]
}
fn store3(f: &mut [Vec<f32>; 3], at: usize, v: W3) {
    for (f, v) in f.iter_mut().zip(v) {
        v.copy_to_slice(&mut f[at..at + 4]);
    }
}
fn sum(a: W3, b: W3) -> W3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn less(a: W3, b: W3) -> W3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn times(a: W3, s: F4) -> W3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
fn dots(a: W3, b: W3) -> F4 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn crosses(a: W3, b: W3) -> W3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

/// The sine of four angles, to about a thousandth.
fn sines(x: F4) -> F4 {
    let turns = x * splat(1.0 / std::f32::consts::TAU);
    let y = turns - (turns + splat(0.5)).floor();
    let p = y * (splat(8.0) - splat(16.0) * y.abs());
    splat(0.225) * (p * p.abs() - p) + p
}

/// How far each end of four links moves, as a share of the way between them for each unit of the
/// ends' weights. A link with a length below 0 is none.
fn pull(d: W3, length: F4, weights: F4, give: F4) -> F4 {
    let l = dots(d, d).sqrt().simd_max(splat(1e-9));
    let s = (l - length) / (l * (weights + give).simd_max(splat(1e-9)));
    length.simd_ge(splat(0.0)).select(s, splat(0.0))
}

/// A point of four threads: its place, 1 over its mass and the length to the next one.
struct Knot {
    at: W3,
    weight: F4,
    length: F4,
}

/// Four threads side by side, each a chain of links.
#[derive(Default)]
struct Threads {
    points: Vec<Knot>,
    /// For each link: its way, its tie to the next link and its pull.
    links: Vec<(W3, F4, F4)>,
}

impl Threads {
    /// Brings every link to its length at once: a pass down the threads works out what each link
    /// carries for the ones before it, and a pass back hands the pull out.
    fn hold(&mut self, give: F4) {
        self.links.clear();
        // The link before: its way, 1 over what it carries, and its pull.
        let mut last = ([splat(0.0); 3], splat(0.0), splat(0.0));
        for ends in self.points.windows(2) {
            let (a, b) = (&ends[0], &ends[1]);
            let d = less(b.at, a.at);
            let l = dots(d, d).sqrt().simd_max(splat(1e-9));
            let way = times(d, splat(1.0) / l);
            let real = a.length.simd_ge(splat(0.0));
            let short = real.select(a.length - l, splat(0.0));
            // Two links share the point between them, so a pull on one moves the other's end.
            let tie = -dots(last.0, way) * a.weight;
            let share = tie * last.1;
            let carries =
                splat(1.0) / (a.weight + b.weight + give - tie * share).simd_max(splat(1e-9));
            let pull = (short - tie * last.2) * carries;
            if let Some(link) = self.links.last_mut() {
                link.1 = share;
            }
            self.links.push((way, splat(0.0), pull));
            last = (way, carries, pull);
        }
        let mut next = ([splat(0.0); 3], splat(0.0));
        for (k, point) in self.points.iter_mut().enumerate().rev() {
            let (way, pull) = match k.checked_sub(1) {
                Some(link) => {
                    let (way, share, pull) = self.links[link];
                    (way, pull - share * next.1)
                }
                None => ([splat(0.0); 3], splat(0.0)),
            };
            let moved = less(times(way, pull), times(next.0, next.1));
            point.at = sum(point.at, times(moved, point.weight));
            next = (way, pull);
        }
    }
}

/// The room that a piece is solved in, made once and grown for the largest piece.
#[derive(Default)]
pub struct Grid {
    columns: usize,
    rows: usize,
    /// The floats from one row to the next, with room past the end for a whole register.
    stride: usize,
    at: [Vec<f32>; 3],
    was: [Vec<f32>; 3],
    speed: [Vec<f32>; 3],
    /// 1 over each point's mass.
    weight: Vec<f32>,
    lengths: [Vec<f32>; 6],
    /// The air's velocity at each cell, its shed push, and 1 for a cell that holds cloth.
    air: [Vec<f32>; 3],
    shed: Vec<f32>,
    cloth: Vec<f32>,
    /// The push on a quarter of each cell, one row and one column in from the arrays' start.
    push: [Vec<f32>; 3],
    threads: Threads,
    /// The points that the piece holds: where they lie here, and their number.
    pins: Vec<(usize, usize)>,
    touch: Touch,
}

impl Grid {
    /// Takes a piece's points from the block.
    pub fn read(&mut self, fixed: &[f32], shape: &[f32], points: &[f32]) {
        let columns = shape[P_COLUMNS] as usize;
        let rows = shape[P_POINTS] as usize / columns;
        let stride = (columns + 8).next_multiple_of(4);
        (self.columns, self.rows, self.stride) = (columns, rows, stride);
        let room = stride * (rows + 2);
        for list in self
            .at
            .iter_mut()
            .chain(&mut self.was)
            .chain(&mut self.speed)
            .chain(&mut self.air)
            .chain(&mut self.push)
            .chain([&mut self.weight, &mut self.shed, &mut self.cloth])
        {
            list.clear();
            list.resize(room, 0.0);
        }
        self.pins.clear();
        let rest = &fixed[shape[P_REST_AT] as usize..];
        for row in 0..rows {
            for column in 0..columns {
                let (k, to) = (row * columns + column, row * stride + column);
                for c in 0..3 {
                    self.at[c][to] = points[k * POINT + c];
                    self.speed[c][to] = points[k * POINT + 3 + c];
                }
                let weight = rest[k * REST + 3];
                self.weight[to] = weight;
                if weight == 0.0 {
                    self.pins.push((to, k));
                }
                if row + 1 < rows && column + 1 < columns {
                    self.cloth[to] = 1.0;
                }
            }
        }
        for (lengths, (right, down)) in self.lengths.iter_mut().zip(LINKS) {
            lengths.clear();
            lengths.resize(room, -1.0);
            for row in 0..rows.saturating_sub(down) {
                for column in 0..columns {
                    let Some(other) = column.checked_add_signed(right).filter(|c| *c < columns)
                    else {
                        continue;
                    };
                    let place =
                        |row: usize, column: usize| v3(rest, (row * columns + column) * REST);
                    // A link that runs back lies at its left end, as its register loads there.
                    lengths[row * stride + column.min(other)] =
                        length(sub(place(row + down, other), place(row, column)));
                }
            }
        }
    }

    /// Gives the points back to the block.
    pub fn write(&self, points: &mut [f32]) {
        for (k, point) in points.as_chunks_mut::<POINT>().0.iter_mut().enumerate() {
            let from = k / self.columns * self.stride + k % self.columns;
            for c in 0..3 {
                point[c] = self.at[c][from];
                point[3 + c] = self.speed[c][from];
            }
        }
    }

    /// Runs one fixed step.
    #[allow(clippy::too_many_arguments)]
    pub fn step(
        &mut self,
        fixed: &[f32],
        shape: &[f32],
        before: &Place,
        now: &Place,
        origin: V3,
        air: &Air,
        colliders: &[f32],
        substeps: usize,
    ) {
        let rest = &fixed[shape[P_REST_AT] as usize..];
        // A flag's threads turn the fastest, so it takes one small step more.
        let substeps = substeps + usize::from(shape[P_KIND] == 1.0);
        let h = 1.0 / (RATE * substeps as f32);
        let gap = shape[P_GAP];
        self.blow(fixed, shape, air);
        let folded = gap > 0.0 && self.folds();
        if folded {
            self.touch
                .find(self.columns, self.stride, self.rows, &self.at, rest, gap);
        }
        let solids = shapes_near(colliders, origin, before, now, shape[P_RADIUS]);
        let gives = [
            TIGHT,
            shape[P_FOLD_ACROSS],
            TIGHT,
            shape[P_SKEW],
            shape[P_SKEW],
            shape[P_FOLD_ALONG],
        ]
        .map(|give| splat(give / (h * h)));
        for sub_step in 0..substeps {
            let t = (sub_step + 1) as f32 / substeps as f32;
            self.press(h, shape);
            self.go(h);
            for &(to, k) in &self.pins {
                let local = v3(rest, k * REST);
                let place = sub(mix(before.out(local), now.out(local), t), origin);
                for c in 0..3 {
                    self.at[c][to] = place[c];
                }
            }
            if air.stream != [0.0; 3] {
                self.clear_pole(sub(mix(before.at, now.at, t), origin), air.stream);
            }
            if folded {
                self.touch.part(&mut self.at, &self.weight, gap);
            }
            self.hold(&gives, shape[P_ROUNDS] as usize);
            for solid in solids.iter().flatten() {
                let solid = solid.at(t, origin);
                for row in 0..self.rows {
                    for to in row * self.stride..row * self.stride + self.columns {
                        if self.weight[to] > 0.0 {
                            let mut at = [self.at[0][to], self.at[1][to], self.at[2][to]];
                            let was = [self.was[0][to], self.was[1][to], self.was[2][to]];
                            keep_out(&solid, &mut at, was);
                            for c in 0..3 {
                                self.at[c][to] = at[c];
                            }
                        }
                    }
                }
            }
            let rate = splat(1.0 / h);
            for at in (0..self.rows * self.stride).step_by(4) {
                let moved = less(load3(&self.at, at), load3(&self.was, at));
                store3(&mut self.speed, at, times(moved, rate));
            }
        }
    }

    /// Writes the air at each cell for one step, and the push of the eddies that the cloth sheds.
    fn blow(&mut self, fixed: &[f32], shape: &[f32], air: &Air) {
        let bends = &fixed[shape[P_BEND_AT] as usize..];
        let hang = shape[P_KIND] == 0.0;
        let ripple = air.shed * shape[P_RIPPLE] * if hang { SHED } else { FLAG_SHED };
        let (along, across) = (shape[P_WAVE_ALONG], shape[P_WAVE_ACROSS]);
        for row in 0..self.rows.saturating_sub(1) {
            for column in 0..self.columns - 1 {
                let to = row * self.stride + column;
                let bend = &bends[(row * self.columns + column) * BEND..][..BEND];
                let v = air.velocity(bend[0]);
                for c in 0..3 {
                    self.air[c][to] = v[c];
                }
                self.shed[to] = if hang {
                    air.phase - bend[1] * along + bend[0] * across
                } else {
                    air.phase - bend[0] * along + bend[1] * across
                };
                // The waves of a flag start close to its pole and grow toward its free end.
                self.push[0][to] = ripple * if hang { bend[3] } else { 0.4 + 0.6 * bend[3] };
            }
            for column in (0..self.columns).step_by(4) {
                let to = row * self.stride + column;
                let turn = load(&self.shed, to);
                let wave = splat(0.7) * sines(turn) + splat(0.3) * sines(splat(1.7) * turn);
                (wave * load(&self.push[0], to)).copy_to_slice(&mut self.shed[to..to + 4]);
            }
        }
        self.push[0].fill(0.0);
    }

    /// The corners of four cells: the left and the right above, then the left and the right below.
    fn corners(f: &[Vec<f32>; 3], at: usize, stride: usize) -> [W3; 4] {
        [at, at + 1, at + stride, at + stride + 1].map(|at| load3(f, at))
    }

    /// Adds the air's push to each point's speed: against the cloth's speed through the air, along
    /// the cloth's normal, and a little along the cloth.
    fn press(&mut self, h: f32, shape: &[f32]) {
        let hang = shape[P_KIND] == 0.0;
        let push = splat(0.125 * AIR * h);
        let slow = splat(0.5 * AIR * h / shape[P_MASS]);
        let one = splat(1.0);
        let most = splat(shape[P_MOST_AIR]);
        for row in 0..self.rows - 1 {
            for column in (0..self.columns - 1).step_by(4) {
                let at = row * self.stride + column;
                let [a, b, c, d] = Self::corners(&self.at, at, self.stride);
                // The cell's area, along its normal.
                let n = times(crosses(less(d, a), less(b, c)), splat(0.5));
                let area = dots(n, n).sqrt().simd_max(splat(1e-9));
                let [p, q, r, s] = Self::corners(&self.speed, at, self.stride);
                let speed = times(sum(sum(p, q), sum(r, s)), splat(0.25));
                let flow = less(load3(&self.air, at), speed);
                let l = dots(flow, flow).sqrt();
                // A stronger wind pushes no harder than the threads can hold in one small step.
                let flow = times(flow, most / l.simd_max(most));
                let l = l.simd_min(most);
                let across = dots(flow, n) / area;
                // Cloth that hangs spills the air as it leans. A flag lies along the air, where the
                // push grows with the angle alone. Light cloth takes no more speed than the air has.
                let grip = if hang { across.abs() } else { l };
                let pressure = across * grip + load(&self.shed, at) * l * l;
                let share = push * load(&self.cloth, at) / (one + slow * l);
                let force = sum(
                    times(n, pressure * share),
                    times(flow, area * l * splat(RUB) * share),
                );
                store3(&mut self.push, at + self.stride + 1, force);
            }
        }
    }

    /// Moves each point by its speed.
    fn go(&mut self, h: f32) {
        let keep = splat(1.0 - DAMPING * h);
        for row in 0..self.rows {
            for column in (0..self.columns).step_by(4) {
                let at = row * self.stride + column;
                let [a, b, c, d] = Self::corners(&self.push, at, self.stride);
                let weight = load(&self.weight, at);
                let push = times(sum(sum(a, b), sum(c, d)), weight);
                let mut v = times(sum(load3(&self.speed, at), push), keep);
                v[1] += splat(GRAVITY * h);
                let speed = dots(v, v).sqrt().simd_max(splat(FASTEST));
                let v = times(v, splat(FASTEST) / speed);
                let place = load3(&self.at, at);
                store3(&mut self.was, at, place);
                let free = weight.simd_gt(splat(0.0));
                let next = sum(place, times(v, splat(h)));
                store3(
                    &mut self.at,
                    at,
                    std::array::from_fn(|c| free.select(next[c], place[c])),
                );
            }
        }
    }

    /// Brings the links back to their lengths, once each, from the pins' row on.
    fn hold(&mut self, gives: &[F4; 6], rounds: usize) {
        for row in 0..self.rows {
            let from = row * self.stride;
            for first in [0, 2] {
                for at in (from + first..from + self.columns.max(2) - 2).step_by(8) {
                    self.beside(at, gives[1]);
                }
            }
            if row + 1 == self.rows {
                break;
            }
            let below = from + self.stride;
            for (list, left, right) in [(3, 0, 1), (4, 1, 0)] {
                for column in (0..self.columns).step_by(4) {
                    self.between(
                        list,
                        from + column,
                        from + column + left,
                        below + column + right,
                        gives[list],
                    );
                }
            }
            if row + 2 < self.rows {
                for at in (from..from + self.columns).step_by(4) {
                    self.between(5, at, at, at + 2 * self.stride, gives[5]);
                }
            }
        }
        for _ in 0..rounds {
            for row in (0..self.rows).step_by(4) {
                self.hold_rows(row, gives[0]);
            }
            for column in (0..self.columns).step_by(4) {
                self.hold_threads(column, gives[2]);
            }
        }
    }

    /// Solves the threads along four rows, each from end to end. A row past the last repeats it.
    fn hold_rows(&mut self, first: usize, give: F4) {
        let Grid {
            at,
            weight,
            lengths,
            threads,
            stride,
            columns,
            rows,
            ..
        } = self;
        let from: [usize; 4] = std::array::from_fn(|k| (first + k).min(*rows - 1) * *stride);
        let four = |f: &[f32], column: usize| F4::from_array(from.map(|row| f[row + column]));
        threads.points.clear();
        for column in 0..*columns {
            threads.points.push(Knot {
                at: [
                    four(&at[0], column),
                    four(&at[1], column),
                    four(&at[2], column),
                ],
                weight: four(weight, column),
                length: four(&lengths[0], column),
            });
        }
        threads.hold(give);
        for (column, knot) in threads.points.iter().enumerate() {
            for (f, x) in at.iter_mut().zip(knot.at) {
                for (row, x) in from.iter().zip(x.to_array()) {
                    f[row + column] = x;
                }
            }
        }
    }

    /// Solves four threads from the first row to the last.
    fn hold_threads(&mut self, column: usize, give: F4) {
        self.threads.points.clear();
        for row in 0..self.rows {
            let from = row * self.stride + column;
            self.threads.points.push(Knot {
                at: load3(&self.at, from),
                weight: load(&self.weight, from),
                length: load(&self.lengths[2], from),
            });
        }
        self.threads.hold(give);
        for (row, knot) in self.threads.points.iter().enumerate() {
            store3(&mut self.at, row * self.stride + column, knot.at);
        }
    }

    /// Four links between every other point of a row, among the eight points from `at`.
    fn beside(&mut self, at: usize, give: F4) {
        // The same moves split the points into the links' ends and put them back.
        let split = |p: F4, q: F4| {
            (
                simd_swizzle!(p, q, [0, 1, 4, 5]),
                simd_swizzle!(p, q, [2, 3, 6, 7]),
            )
        };
        let ends = |f: &[f32]| split(load(f, at), load(f, at + 4));
        let places = [ends(&self.at[0]), ends(&self.at[1]), ends(&self.at[2])];
        let (wa, wb) = ends(&self.weight);
        let length = ends(&self.lengths[1]).0;
        let d = places.map(|(a, b)| b - a);
        let s = pull(d, length, wa + wb, give);
        for ((f, (a, b)), d) in self.at.iter_mut().zip(places).zip(d) {
            let (p, q) = split(a + d * s * wa, b - d * s * wb);
            p.copy_to_slice(&mut f[at..at + 4]);
            q.copy_to_slice(&mut f[at + 4..at + 8]);
        }
    }

    /// Four links between two rows.
    fn between(&mut self, list: usize, length: usize, a: usize, b: usize, give: F4) {
        let (pa, pb) = (load3(&self.at, a), load3(&self.at, b));
        let (wa, wb) = (load(&self.weight, a), load(&self.weight, b));
        let d = less(pb, pa);
        let s = pull(d, load(&self.lengths[list], length), wa + wb, give);
        store3(&mut self.at, a, sum(pa, times(d, s * wa)));
        store3(&mut self.at, b, less(pb, times(d, s * wb)));
    }

    /// Keeps a flag off the wind's side of its pole, which takes the place there.
    fn clear_pole(&mut self, pole: V3, stream: V3) {
        for at in (0..self.rows * self.stride).step_by(4) {
            let place = load3(&self.at, at);
            let past = dots(less(place, pole.map(splat)), stream.map(splat)).simd_min(splat(0.0));
            let free = load(&self.weight, at).simd_gt(splat(0.0));
            let back = free.select(past, splat(0.0));
            store3(
                &mut self.at,
                at,
                less(place, times(stream.map(splat), back)),
            );
        }
    }

    /// True where a part of the cloth faces away from the whole, so two layers can meet.
    fn folds(&self) -> bool {
        let mut whole = [splat(0.0); 3];
        for pass in 0..2 {
            for row in 0..self.rows - 1 {
                for column in (0..self.columns - 1).step_by(4) {
                    let at = row * self.stride + column;
                    let [a, b, c, d] = Self::corners(&self.at, at, self.stride);
                    let n = times(crosses(less(d, a), less(b, c)), load(&self.cloth, at));
                    if pass == 0 {
                        whole = sum(whole, n);
                    } else if dots(n, whole).simd_lt(splat(0.0)).any() {
                        return true;
                    }
                }
            }
            whole = whole.map(|x| splat(x.reduce_sum()));
        }
        false
    }
}

fn v3(f: &[f32], at: usize) -> V3 {
    [f[at], f[at + 1], f[at + 2]]
}

/// The layers of a fold, which stay a little apart.
struct Touch {
    /// The first point in each cell of the table, and the next point in the same cell.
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
    /// that on the flat cloth.
    fn find(
        &mut self,
        columns: usize,
        stride: usize,
        rows: usize,
        at: &[Vec<f32>; 3],
        rest: &[f32],
        gap: f32,
    ) {
        self.pairs.clear();
        self.first.fill(u16::MAX);
        self.next.clear();
        self.next.resize(stride * rows, u16::MAX);
        // A cell twice as wide as the gap leaves two cells to look in along each axis.
        let share = 0.5 / gap;
        let hash = |x: i32, y: i32, z: i32| {
            (x.wrapping_mul(73_856_093) ^ y.wrapping_mul(19_349_663) ^ z.wrapping_mul(83_492_791))
                as usize
                % CELLS
        };
        let flat = |p: usize| v3(rest, (p / stride * columns + p % stride) * REST);
        // The first row's own neighbors include the pins, which no fold moves.
        for row in 1..rows {
            for p in row * stride..row * stride + columns {
                let place = [at[0][p], at[1][p], at[2][p]];
                let cell = place.map(|v| (v * share).floor());
                let side = std::array::from_fn::<i32, 3, _>(|c| {
                    if place[c] * share - cell[c] < 0.5 {
                        -1
                    } else {
                        1
                    }
                });
                let [x, y, z] = cell.map(|v| v as i32);
                for k in 0..8 {
                    let mut other = self.first[hash(
                        x + side[0] * (k & 1),
                        y + side[1] * (k >> 1 & 1),
                        z + side[2] * (k >> 2),
                    )];
                    while other != u16::MAX {
                        let q = other as usize;
                        let apart = sub([at[0][q], at[1][q], at[2][q]], place);
                        if dot(apart, apart) < gap * gap {
                            let flat = sub(flat(q), flat(p));
                            // Two cells can share a place in the table, so a pair can come up twice.
                            // The second time finds the pair already apart.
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
    }

    /// Pushes the listed pairs apart to `gap`.
    fn part(&self, at: &mut [Vec<f32>; 3], weight: &[f32], gap: f32) {
        for pair in &self.pairs {
            let [i, j] = pair.map(usize::from);
            let weights = weight[i] + weight[j];
            let d: V3 = std::array::from_fn(|c| at[c][j] - at[c][i]);
            let l = length(d);
            if l >= gap || l < 1e-6 || weights == 0.0 {
                continue;
            }
            let s = 0.5 * (l - gap) / (l * weights);
            for c in 0..3 {
                at[c][i] += d[c] * s * weight[i];
                at[c][j] -= d[c] * s * weight[j];
            }
        }
    }
}
