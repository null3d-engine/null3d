//! The cloth add-on's per-frame work as a WebAssembly module for the engine's job workers.
//!
//! The add-on keeps every piece in one block of 32-bit floats (`layout.rs`). A request copies the
//! block in, calls `cloth_run`, and copies the numbers that changed back, so the module keeps no
//! state of its own and any job worker can take the next request.
//!
//! A request runs a count of fixed steps. In each step, the air sways every piece, and the solver
//! moves the points of the few pieces nearest the camera. After the last step, the module writes
//! each piece's row, and for each solved piece the smooth curve of its shape through the last three
//! steps, which the page follows until the next answer.
//!
//! The module imports nothing. It exports its memory, `cloth_block(floats)`, which makes room for a
//! block and returns where it starts, and `cloth_run()`.

#![feature(portable_simd)]

pub mod bend;
mod drawn;
mod grid;
pub mod layout;
pub mod math;
mod solve;
#[cfg(test)]
mod tests;

use std::cell::RefCell;

use bend::{PHASE_WRAP, RATE, Sway, Waves, ripple_rate};
use drawn::{Drawn, Shapes};
use grid::Grid;
use layout::*;
use math::*;
use null3d_wind::{GUST_SLOT, RING_SLOTS, SETTINGS_FLOATS, SLOT_FLOATS, Settings, Slot, velocity};
use solve::{Air, FASTEST, Rope};

/// The steps that a piece takes to pass between its bend and the solver.
const BLEND_STEPS: f32 = 15.0;
/// How much nearer another piece must be to take the slot of a solved one.
const HOLD: f32 = 1.25;
/// The largest lean, as the sine of its angle.
const LEAN: f32 = 0.999;
/// The least that a flag stands open when the solver takes it.
const OPEN: f32 = 0.7;
/// The most slots that one request can hand out.
const MOST_SOLVED: usize = 64;
/// The turn and the damping of a piece's sway, in radians and shares a second.
const SWAY_TURN: f32 = 5.0;
const SWAY_DAMPING: f32 = 0.45;
/// The square of the air's speed at which a flag flies halfway up.
const FLAG_LIFTS: f32 = 0.18;
/// The most that a piece's radius counts for in how far away it is solved, in meters. A long line of
/// small pennants shows no more from afar than a short one.
const MOST_RADIUS: f32 = 1.6;
/// How fast the air's measured speed follows the air, in shares a second.
const SPEED_FOLLOWS: f32 = 3.0;
/// How far a solved piece may go from the place that its points count from, in meters. A number that
/// counts from farther away holds its place less exactly.
const FAR_FROM_ORIGIN: f32 = 32.0;

/// The room that the module works in, made once and grown when a page adds pieces.
#[derive(Default)]
struct Room {
    block: Vec<f32>,
    grid: Grid,
    rope: Rope,
    drawn: Drawn,
    /// The solved places one step before the end and at the end, in the piece's own space.
    last: Vec<V3>,
    next: Vec<V3>,
}

thread_local! {
    static ROOM: RefCell<Room> = RefCell::new(Room::default());
}

/// Makes room for a block of `floats` and gives where it starts.
#[unsafe(no_mangle)]
pub extern "C" fn cloth_block(floats: usize) -> *mut f32 {
    ROOM.with_borrow_mut(|room| {
        if room.block.len() < floats {
            room.block.resize(floats, 0.0);
        }
        room.block.as_mut_ptr()
    })
}

/// Runs the steps that the block's header asks for.
#[unsafe(no_mangle)]
pub extern "C" fn cloth_run() {
    ROOM.with_borrow_mut(run);
}

fn waves(pattern: &[f32]) -> Waves {
    Waves {
        flies: pattern[P_KIND] == 1.0,
        length: pattern[P_LENGTH],
        ripple: pattern[P_RIPPLE],
        across: pattern[P_WAVE_ACROSS],
        along: pattern[P_WAVE_ALONG],
    }
}

fn sway_of(piece: &[f32]) -> Sway {
    let s = &piece[C_SWAY..];
    Sway {
        x: s[0],
        z: s[1],
        phase: s[4],
        speed: s[5],
    }
}

fn read_air(header: &[f32]) -> (Settings, [Slot; RING_SLOTS]) {
    let at = |i: usize| header[H_AIR + i] as f64;
    let settings = Settings {
        speed: at(0),
        heading: at(1),
        ground: at(2),
        seed: at(3),
        gust_strength: at(4),
        gust_radius: at(5),
        gust_wave: at(6),
        gust_speed: at(7),
        swirl: at(8),
        swirl_scale: at(9),
        swirl_drift: at(10),
        push_radius: at(11),
        time: at(12),
        surge_strength: at(13),
        surge_every: at(14),
        surge_hold: at(15),
        surge_turn: at(16),
    };
    let ring = std::array::from_fn(|i| {
        let base = SETTINGS_FLOATS + i * SLOT_FLOATS;
        Slot {
            x: at(base),
            z: at(base + 1),
            strength: at(base + 2),
            born: at(base + 3),
        }
    });
    (settings, ring)
}

fn run(room: &mut Room) {
    let Room {
        block,
        grid,
        rope,
        drawn,
        last,
        next,
    } = room;
    if block.len() < HEADER {
        return;
    }
    let live = block[H_LIVE_AT] as usize;
    let (fixed, moving) = block.split_at_mut(live);
    let count = |i: usize| fixed[i] as usize;
    let (steps, pieces, slots) = (count(H_STEPS), count(H_PIECES), count(H_SLOTS));
    let first_step = fixed[H_STEP];
    let (mut settings, sent) = read_air(fixed);
    let mut ring = sent;
    let patterns = count(H_PATTERN_AT);
    let pattern = |k: f32| &fixed[patterns + k as usize * PATTERN..][..PATTERN];
    let (piece_at, slot_at) = (count(H_PIECE_AT) - live, count(H_SLOT_AT) - live);
    let (collider_at, colliders) = (count(H_COLLIDER_AT) - live, count(H_COLLIDERS));
    let (move_at, moves) = (count(H_MOVE_AT) - live, count(H_MOVES));
    choose(fixed, moving, &pattern, piece_at, pieces, slot_at, slots);
    let lost = fixed[H_LOST];
    for m in 0..moves {
        let at = move_at + m * MOVE;
        if lost == 0.0 || moving[at] != MOVE_PIECE {
            continue;
        }
        // The cloth goes along whole over the steps that the page left out, and swings in the rest.
        let from = piece_at + moving[at + 1] as usize * PIECE;
        let before = Place::read(&moving[from + C_PLACE..]);
        let now = before.toward(
            &Place::read(&moving[at + 2..]),
            lost / (lost + steps as f32),
        );
        now.write(&mut moving[from + C_PLACE..]);
        let shape = pattern(moving[from + C_PATTERN]);
        carry(fixed, moving, shape, from, &before, &now);
    }
    for n in 0..steps {
        let step = first_step + 1.0 + n as f32;
        // The curve that an answer draws passes through the last three steps. The first of the three
        // stays in the block from one request to the next.
        if n + 2 == steps {
            solved(fixed, moving, &pattern, piece_at, slot_at, slots, last);
            keep(fixed, moving, &pattern, slot_at, slots, last);
        } else if n + 1 == steps {
            solved(fixed, moving, &pattern, piece_at, slot_at, slots, last);
        }
        for p in 0..pieces {
            let piece = &mut moving[piece_at + p * PIECE..][..PIECE];
            piece.copy_within(C_PLACE..C_PLACE + PLACE, C_PLACE_BEFORE);
        }
        for c in 0..colliders {
            moving.copy_within(
                collider_at + c * COLLIDER + 1..collider_at + c * COLLIDER + 7,
                collider_at + c * COLLIDER + 8,
            );
        }
        // A move names the place at the last step, and the steps before it lie on the way there.
        let part = 1.0 / (steps - n) as f32;
        for m in 0..moves {
            let at = move_at + m * MOVE;
            let k = moving[at + 1] as usize;
            if moving[at] == MOVE_PIECE {
                let to = piece_at + k * PIECE + C_PLACE;
                let place =
                    Place::read(&moving[to..]).toward(&Place::read(&moving[at + 2..]), part);
                place.write(&mut moving[to..]);
            } else if moving[at] == MOVE_COLLIDER {
                for c in 0..7 {
                    let to = collider_at + k * COLLIDER + 1 + c;
                    let end = moving[at + 2 + c];
                    let way = end - moving[to];
                    moving[to] = if part < 1.0 {
                        moving[to] + way * part
                    } else {
                        end
                    };
                }
            }
        }
        settings.time = f64::from(step) / f64::from(RATE);
        ring[GUST_SLOT] = sent[GUST_SLOT].waned(settings.time);
        for p in 0..pieces {
            let from = piece_at + p * PIECE;
            if moving[from + C_ALIVE] == 0.0 {
                continue;
            }
            let shape = pattern(moving[from + C_PATTERN]);
            let now = Place::read(&moving[from + C_PLACE..]);
            let slot = moving[from + C_SLOT];
            let mut air = Air {
                at: [[0.0; 3]; 3],
                from: shape[P_CENTER] - shape[P_RADIUS],
                to: shape[P_CENTER] + shape[P_RADIUS],
                phase: 0.0,
                shed: 0.0,
                stream: [0.0; 3],
            };
            let center = v3(shape, P_CENTER);
            let places = if slot >= 0.0 { 3 } else { 1 };
            for k in 0..places {
                let mut local = center;
                if places == 3 {
                    local[0] = [air.from, center[0], air.to][k];
                }
                let world = now.out(local);
                let mut v = [0.0f64; 3];
                velocity(&settings, &ring, world.map(f64::from), &mut v);
                air.at[k] = v.map(|x| x as f32 * shape[P_EXPOSURE]);
            }
            if places == 1 {
                air.at = [air.at[0]; 3];
            }
            let middle = air.at[places / 2];
            sway(&mut moving[from..][..PIECE], shape, &now, middle);
            if slot >= 0.0 {
                let mut before = Place::read(&moving[from + C_PLACE_BEFORE..]);
                air.phase = moving[from + C_SWAY + 4];
                air.shed = 1.0;
                let (x, z) = (moving[from + C_SWAY], moving[from + C_SWAY + 1]);
                if shape[P_KIND] == 1.0 && x.hypot(z) > 1e-3 {
                    air.stream = turn(now.turn, unit([x, 0.0, z], [1.0, 0.0, 0.0]));
                }
                let s = slot_at + slot as usize * SLOT;
                let rest = &fixed[shape[P_REST_AT] as usize..][..shape[P_POINTS] as usize * REST];
                if farthest_pin(rest, &before, &now) > FASTEST / RATE {
                    carry(fixed, moving, shape, from, &before, &now);
                    before = now;
                } else if length(sub(now.at, v3(moving, s + S_ORIGIN))) > FAR_FROM_ORIGIN {
                    carry(fixed, moving, shape, from, &now, &now);
                }
                let origin = v3(moving, s + S_ORIGIN);
                let state = moving[s + S_POINT_AT] as usize - live;
                let points = shape[P_POINTS] as usize * POINT;
                // The colliders lie before the points in the block, so the two part cleanly.
                let (head, tail) = moving.split_at_mut(state);
                let points = &mut tail[..points];
                let solids = &head[collider_at..][..colliders * COLLIDER];
                let substeps = fixed[H_SUBSTEPS].max(shape[P_STEPS]) as usize;
                if shape[P_COLUMNS] > 0.0 {
                    grid.read(fixed, shape, points);
                    grid.step(fixed, shape, &before, &now, origin, &air, solids, substeps);
                    grid.write(points);
                } else {
                    solve::step(
                        fixed, shape, points, &before, &now, origin, &air, solids, substeps, rope,
                    );
                }
                if !points.iter().all(|x| x.is_finite()) {
                    begin(fixed, moving, shape, from, s);
                }
                let blend = moving[s + S_BLEND] + (moving[s + S_WANTED] * 2.0 - 1.0) / BLEND_STEPS;
                moving[s + S_BLEND] = blend.clamp(0.0, 1.0);
            }
            if n + 3 >= steps {
                hang(fixed, moving, shape, from);
            }
        }
    }
    if steps > 0 {
        solved(fixed, moving, &pattern, piece_at, slot_at, slots, next);
        let mut from = 0;
        for s in 0..slots {
            let slot: [f32; SLOT] = std::array::from_fn(|k| moving[slot_at + s * SLOT + k]);
            if slot[S_PIECE] < 0.0 {
                continue;
            }
            let shape = pattern(slot[S_PATTERN]);
            let own = from..from + shape[P_POINTS] as usize;
            from = own.end;
            let shapes = Shapes {
                last: &last[own.clone()],
                next: &next[own],
            };
            let was = moving[slot[S_POINT_AT] as usize - live..]
                .as_chunks::<POINT>()
                .0;
            let most = shapes
                .last
                .iter()
                .zip(shapes.next)
                .zip(was)
                .map(|((b, c), a)| length(sub(*b, v3(a, 6))).max(length(sub(*c, *b))))
                .fold(0.0, f32::max);
            moving[piece_at + slot[S_PIECE] as usize * PIECE + C_FASTEST] = most * RATE;
            drawn.write(fixed, moving, shape, &slot, &shapes);
        }
        keep(fixed, moving, &pattern, slot_at, slots, last);
    }
    rows(fixed, moving, &pattern, piece_at, pieces);
}

fn v3(f: &[f32], at: usize) -> V3 {
    [f[at], f[at + 1], f[at + 2]]
}

/// Steps the sway of one piece: a damped swing toward the lean that the air holds it at.
fn sway(piece: &mut [f32], shape: &[f32], now: &Place, air: V3) {
    let h = 1.0 / RATE;
    let wind = now.unturn(air);
    let speed = wind[0].hypot(wind[2]);
    let mut to = [0.0, 0.0];
    if shape[P_KIND] == 1.0 {
        // A flag streams with the air, and the harder it blows the higher the flag flies.
        let lift = speed * speed / (speed * speed + FLAG_LIFTS);
        if speed > 1e-3 {
            to = [wind[0] / speed * lift, wind[2] / speed * lift];
        }
    } else {
        let weight = shape[P_MASS] * 9.81;
        // The air pushes on the cloth's face, and only drags along its width.
        for (k, wind) in [
            (0, wind[0] * speed * shape[P_EDGE_ON]),
            (1, wind[2] * wind[2].abs()),
        ] {
            let push = 0.7 * wind / weight;
            to[k] = push / (1.0 + push.abs());
        }
    }
    if !piece[C_SWAY..C_SWAY + 6].iter().all(|x| x.is_finite()) {
        piece[C_SWAY..C_SWAY + 6].fill(0.0);
    }
    piece.copy_within(C_SWAY..C_SWAY + 2, C_LEAN_BEFORE);
    let s = &mut piece[C_SWAY..C_SWAY + 6];
    for k in 0..2 {
        s[k + 2] += ((to[k] * LEAN - s[k]) * SWAY_TURN * SWAY_TURN
            - 2.0 * SWAY_DAMPING * SWAY_TURN * s[k + 2])
            * h;
        s[k] += s[k + 2] * h;
    }
    let lean = s[0].hypot(s[1]);
    if lean > LEAN {
        s[0] *= LEAN / lean;
        s[1] *= LEAN / lean;
    }
    s[5] += (speed - s[5]) * SPEED_FOLLOWS * h;
    s[4] = (s[4] + ripple_rate(s[5], shape[P_LENGTH]) * h) % PHASE_WRAP;
}

/// Gives the slots to the pieces nearest the camera for their size, and starts a new one from the
/// piece's bend. A solved piece keeps its slot until another is nearer by a margin.
fn choose<'a>(
    fixed: &'a [f32],
    moving: &mut [f32],
    pattern: &impl Fn(f32) -> &'a [f32],
    piece_at: usize,
    pieces: usize,
    slot_at: usize,
    slots: usize,
) {
    let camera = v3(fixed, H_CAMERA);
    let forward = v3(fixed, H_FORWARD);
    let cone = fixed[H_CONE];
    let spread = (1.0 - cone * cone).max(0.0).sqrt();
    let budget = (fixed[H_BUDGET] as usize).min(MOST_SOLVED);
    // The nearest pieces so far, nearest first.
    let mut best = [(f32::MAX, 0usize); MOST_SOLVED];
    for s in 0..slots {
        let slot = &mut moving[slot_at + s * SLOT..][..SLOT];
        slot[S_WANTED] = 0.0;
    }
    for p in 0..pieces {
        let piece = &moving[piece_at + p * PIECE..][..PIECE];
        if piece[C_ALIVE] == 0.0 || piece[C_SLOTS] == 0.0 || budget == 0 {
            continue;
        }
        let shape = pattern(piece[C_PATTERN]);
        let place = Place::read(&piece[C_PLACE..]);
        let radius = shape[P_RADIUS];
        let to = sub(place.out(v3(shape, P_CENTER)), camera);
        let along = dot(to, forward);
        let aside = (dot(to, to) - along * along).max(0.0).sqrt();
        // The distance outside the cone that holds the camera's view.
        if aside * cone - along * spread > radius * 1.5 {
            continue;
        }
        let held = piece[C_SLOT] >= 0.0;
        let score = length(to) / radius.min(MOST_RADIUS) / if held { HOLD } else { 1.0 };
        if score > fixed[H_REACH] || score >= best[budget - 1].0 {
            continue;
        }
        let mut k = budget - 1;
        while k > 0 && best[k - 1].0 > score {
            best[k] = best[k - 1];
            k -= 1;
        }
        best[k] = (score, p);
    }
    for (_, p) in best.iter().take(budget).filter(|b| b.0 < f32::MAX) {
        let slot = moving[piece_at + p * PIECE + C_SLOT];
        if slot >= 0.0 {
            moving[slot_at + slot as usize * SLOT + S_WANTED] = 1.0;
        }
    }
    // A slot that faded away gives its piece back to the bend.
    for s in 0..slots {
        let at = slot_at + s * SLOT;
        let p = moving[at + S_PIECE];
        if p >= 0.0 && moving[at + S_WANTED] == 0.0 && moving[at + S_BLEND] == 0.0 {
            moving[at + S_PIECE] = -1.0;
            moving[piece_at + p as usize * PIECE + C_SLOT] = -1.0;
        }
    }
    let busy = (0..slots)
        .filter(|s| moving[slot_at + s * SLOT + S_PIECE] >= 0.0)
        .count();
    let mut free = budget.saturating_sub(busy);
    for &(score, p) in best.iter().take(budget) {
        let from = piece_at + p * PIECE;
        if score == f32::MAX || free == 0 || moving[from + C_SLOT] >= 0.0 {
            continue;
        }
        let first = moving[from + C_SLOT_FIRST] as usize;
        let own = first..first + moving[from + C_SLOTS] as usize;
        let Some(s) = own
            .into_iter()
            .find(|s| moving[slot_at + s * SLOT + S_PIECE] < 0.0)
        else {
            continue;
        };
        free -= 1;
        let at = slot_at + s * SLOT;
        moving[from + C_SLOT] = s as f32;
        moving[at + S_PIECE] = p as f32;
        moving[at + S_WANTED] = 1.0;
        moving[at + S_BLEND] = 0.0;
        begin(fixed, moving, pattern(moving[from + C_PATTERN]), from, at);
    }
}

/// Starts the points of the slot at `at` from the bend of the piece at `from`.
fn begin(fixed: &[f32], moving: &mut [f32], shape: &[f32], from: usize, at: usize) {
    let place = Place::read(&moving[from + C_PLACE..]);
    moving[at + S_ORIGIN..at + S_ORIGIN + 3].copy_from_slice(&place.at);
    let waves = waves(shape);
    let swung: [f32; PIECE] = std::array::from_fn(|k| moving[from + k]);
    let now = sway_of(&swung);
    let before = Sway {
        x: swung[C_LEAN_BEFORE],
        z: swung[C_LEAN_BEFORE + 1],
        phase: now.phase - bend::ripple_rate(now.speed, waves.length) / RATE,
        ..now
    };
    let mut sway = now;
    if waves.flies {
        // A flag that hangs limp in the bend has no width, and cloth with no width never opens.
        let lean = sway.x.hypot(sway.z);
        if lean < 1e-3 {
            sway.x = OPEN;
        } else if lean < OPEN {
            sway.x *= OPEN / lean;
            sway.z *= OPEN / lean;
        }
    }
    let state = moving[at + S_POINT_AT] as usize - fixed[H_LIVE_AT] as usize;
    for k in 0..shape[P_POINTS] as usize {
        let (rest, bend) = point(fixed, shape, k);
        let local = add(rest, bend::bend(&waves, &sway, bend));
        let world = sub(place.out(local), place.at);
        let to = &mut moving[state + k * POINT..][..POINT];
        // The solver goes on from the bend at the bend's own speed, and the first curve that an
        // answer draws starts a step back in the bend.
        let was = add(rest, bend::bend(&waves, &before, bend));
        let is = add(rest, bend::bend(&waves, &now, bend));
        to[..3].copy_from_slice(&world);
        to[3..6].copy_from_slice(&scale(sub(place.out(is), place.out(was)), RATE));
        to[6..].copy_from_slice(&was);
    }
}

/// How far the farthest pin of a piece moves from one place to another.
fn farthest_pin(rest: &[f32], before: &Place, now: &Place) -> f32 {
    rest.as_chunks::<REST>()
        .0
        .iter()
        .filter(|r| r[3] == 0.0)
        .map(|r| {
            let pin = v3(r, 0);
            length(sub(now.out(pin), before.out(pin)))
        })
        .fold(0.0, f32::max)
}

/// Takes the points of the piece at `from` along from one place to another as one rigid body, with
/// their speeds, and counts them from the new place.
fn carry(
    fixed: &[f32],
    moving: &mut [f32],
    shape: &[f32],
    from: usize,
    before: &Place,
    now: &Place,
) {
    let slot = moving[from + C_SLOT];
    if slot < 0.0 {
        return;
    }
    let live = fixed[H_LIVE_AT] as usize;
    let s = fixed[H_SLOT_AT] as usize - live + slot as usize * SLOT;
    let origin = v3(moving, s + S_ORIGIN);
    moving[s + S_ORIGIN..s + S_ORIGIN + 3].copy_from_slice(&now.at);
    let state = moving[s + S_POINT_AT] as usize - live;
    let points = &mut moving[state..][..shape[P_POINTS] as usize * POINT];
    let old = Place {
        at: sub(before.at, origin),
        ..*before
    };
    let new = Place {
        at: [0.0; 3],
        ..*now
    };
    for point in points.as_chunks_mut::<POINT>().0 {
        let at = new.out(old.back(v3(point, 0)));
        let speed = turn(now.turn, before.unturn(v3(point, 3)));
        point[..3].copy_from_slice(&at);
        point[3..6].copy_from_slice(&speed);
    }
}

/// A point's place at rest, and where it lies in the bend.
fn point(fixed: &[f32], shape: &[f32], k: usize) -> (V3, [f32; 4]) {
    let bend = &fixed[shape[P_BEND_AT] as usize + k * BEND..];
    (
        v3(fixed, shape[P_REST_AT] as usize + k * REST),
        [bend[0], bend[1], bend[2], bend[3]],
    )
}

/// Works out the place of every point of a slot in its piece's own space, between the bend and the
/// solver, into `out`.
fn shape_of(
    fixed: &[f32],
    shape: &[f32],
    piece: &[f32],
    slot: &[f32],
    points: &[f32],
    out: &mut [V3],
) {
    let place = Place::read(&piece[C_PLACE..]);
    let origin = v3(slot, S_ORIGIN);
    let t = slot[S_BLEND];
    let share = t * t * (3.0 - 2.0 * t);
    let (waves, sway) = (waves(shape), sway_of(piece));
    for (k, out) in out.iter_mut().enumerate() {
        let solved = place.back(add(v3(points, k * POINT), origin));
        *out = if share >= 1.0 {
            solved
        } else {
            let (rest, at) = point(fixed, shape, k);
            mix(add(rest, bend::bend(&waves, &sway, at)), solved, share)
        };
    }
}

/// Writes the places of every solved piece's points, one piece after the other, into `places`.
fn solved<'a>(
    fixed: &'a [f32],
    moving: &[f32],
    pattern: &impl Fn(f32) -> &'a [f32],
    piece_at: usize,
    slot_at: usize,
    slots: usize,
    places: &mut Vec<V3>,
) {
    places.clear();
    for slot in moving[slot_at..][..slots * SLOT].as_chunks::<SLOT>().0 {
        if slot[S_PIECE] < 0.0 {
            continue;
        }
        let shape = pattern(slot[S_PATTERN]);
        let count = shape[P_POINTS] as usize;
        let piece = &moving[piece_at + slot[S_PIECE] as usize * PIECE..][..PIECE];
        let state = slot[S_POINT_AT] as usize - fixed[H_LIVE_AT] as usize;
        let from = places.len();
        places.resize(from + count, [0.0; 3]);
        let points = &moving[state..][..count * POINT];
        shape_of(fixed, shape, piece, slot, points, &mut places[from..]);
    }
}

/// Keeps the places that `solved` wrote in the block, for the next answer's curve.
fn keep<'a>(
    fixed: &'a [f32],
    moving: &mut [f32],
    pattern: &impl Fn(f32) -> &'a [f32],
    slot_at: usize,
    slots: usize,
    places: &[V3],
) {
    let mut from = 0;
    for s in 0..slots {
        let slot = &moving[slot_at + s * SLOT..][..SLOT];
        if slot[S_PIECE] < 0.0 {
            continue;
        }
        let count = pattern(slot[S_PATTERN])[P_POINTS] as usize;
        let state = slot[S_POINT_AT] as usize - fixed[H_LIVE_AT] as usize;
        let points = moving[state..][..count * POINT].as_chunks_mut::<POINT>().0;
        for (point, place) in points.iter_mut().zip(&places[from..]) {
            point[6..].copy_from_slice(place);
        }
        from += count;
    }
}

/// Two shares from -1 to 1 in one float, to a two-thousandth each.
fn pair(a: f32, b: f32) -> f32 {
    let whole = |x: f32| (x.clamp(-1.0, 1.0) * 2047.0).round() + 2048.0;
    whole(a) * 4096.0 + whole(b)
}

/// The longest way from a hinge of a shape to one of its points.
fn arm(fixed: &[f32], shape: &[f32]) -> f32 {
    let bends = &fixed[shape[P_BEND_AT] as usize..][..shape[P_POINTS] as usize * BEND];
    let flies = shape[P_KIND] == 1.0;
    let way = |at: &[f32; BEND]| if flies { at[0] } else { at[1] + at[2] };
    bends
        .as_chunks::<BEND>()
        .0
        .iter()
        .map(way)
        .fold(0.0, f32::max)
}

/// Writes each piece's row, and how fast each piece that bends moves.
fn rows<'a>(
    fixed: &'a [f32],
    moving: &mut [f32],
    pattern: &impl Fn(f32) -> &'a [f32],
    piece_at: usize,
    pieces: usize,
) {
    let live = fixed[H_LIVE_AT] as usize;
    for p in 0..pieces {
        let from = piece_at + p * PIECE;
        let sway = sway_of(&moving[from..]);
        let shown = moving[from + C_ALIVE] != 0.0 && moving[from + C_SLOT] < 0.0;
        let speed = if shown { sway.speed } else { ROW_HIDDEN };
        let was = [
            moving[from + C_LEAN_BEFORE],
            moving[from + C_LEAN_BEFORE + 1],
        ];
        if shown {
            let shape = pattern(moving[from + C_PATTERN]);
            let most = bend::fastest(&waves(shape), &sway, was, arm(fixed, shape));
            moving[from + C_FASTEST] = most;
        }
        let lean = [
            pair(sway.x, (sway.x - was[0]) / LEAN_SCALE),
            pair(sway.z, (sway.z - was[1]) / LEAN_SCALE),
        ];
        let row = fixed[H_ROW_AT] as usize - live + p * 4;
        moving[row..row + 4].copy_from_slice(&[lean[0], lean[1], sway.phase, speed]);
    }
}

/// Keeps the places at the last three steps of what hangs from the piece at `from`, in the piece's
/// own space.
fn hang(fixed: &[f32], moving: &mut [f32], shape: &[f32], from: usize) {
    if moving[from + C_HANG_AT] == 0.0 {
        return;
    }
    let live = fixed[H_LIVE_AT] as usize;
    let to = moving[from + C_HANG_AT] as usize - live;
    let place = Place::read(&moving[from + C_PLACE..]);
    let slot = moving[from + C_SLOT];
    let (waves, sway) = (waves(shape), sway_of(&moving[from..]));
    for h in 0..shape[P_HANGS] as usize {
        let k = fixed[shape[P_HANG_AT] as usize + h] as usize;
        let (rest, at) = point(fixed, shape, k);
        let mut local = add(rest, bend::bend(&waves, &sway, at));
        if slot >= 0.0 {
            let s = fixed[H_SLOT_AT] as usize - live + slot as usize * SLOT;
            let t = moving[s + S_BLEND];
            let state = moving[s + S_POINT_AT] as usize - live + k * POINT;
            let solved = place.back(add(v3(moving, state), v3(moving, s + S_ORIGIN)));
            local = mix(local, solved, t * t * (3.0 - 2.0 * t));
        }
        let own = &mut moving[to + h * HANG..][..HANG];
        own.copy_within(3.., 0);
        own[6..].copy_from_slice(&local);
    }
}
