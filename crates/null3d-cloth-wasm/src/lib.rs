//! The cloth add-on's per-frame work as a WebAssembly module for the engine's job workers.
//!
//! The add-on keeps every piece in one block of 32-bit floats (`layout.rs`). A request copies the
//! block in, calls `cloth_run`, and copies the numbers that changed back, so the module keeps no
//! state of its own and any job worker can take the next request.
//!
//! A request runs a count of fixed steps. In each step, the air sways every piece, and the solver
//! moves the points of the few pieces nearest the camera. After the last step, the module writes
//! each piece's row, and for each solved piece the shape one step before the end and the change
//! over that step, which the page blends between.
//!
//! The module imports nothing. It exports its memory, `cloth_block(floats)`, which makes room for a
//! block and returns where it starts, and `cloth_run()`.

pub mod bend;
pub mod layout;
pub mod math;
mod solve;
#[cfg(test)]
mod tests;

use std::cell::RefCell;

use bend::{PHASE_WRAP, RATE, Sway, Waves, ripple_rate};
use layout::*;
use math::*;
use null3d_wind::{RING_SLOTS, SETTINGS_FLOATS, SLOT_FLOATS, Settings, Slot, velocity};
use solve::{Air, Touch};

/// The steps that a piece takes to pass between its bend and the solver.
const BLEND_STEPS: f32 = 30.0;
/// How much nearer another piece must be to take the slot of a solved one.
const HOLD: f32 = 1.25;
/// The largest lean, as the sine of its angle.
const LEAN: f32 = 0.97;
/// The least that a flag stands open when the solver takes it.
const OPEN: f32 = 0.7;
/// The most slots that one request can hand out.
const MOST_SOLVED: usize = 64;
/// The turn and the damping of a piece's sway, in radians and shares a second.
const SWAY_TURN: f32 = 5.0;
const SWAY_DAMPING: f32 = 0.45;
/// How fast the air's measured speed follows the air, in shares a second.
const SPEED_FOLLOWS: f32 = 3.0;

/// The room that the module works in, made once and grown when a page adds pieces.
#[derive(Default)]
struct Room {
    block: Vec<f32>,
    /// The solved places one step before the end and at the end, in the piece's own space.
    last: Vec<V3>,
    next: Vec<V3>,
    normals: Vec<V3>,
    /// The drawn places of a grid that is drawn finer than it is solved, at both times.
    fine: [Vec<V3>; 2],
    touch: Touch,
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
        last,
        next,
        normals,
        fine,
        touch,
    } = room;
    if block.len() < HEADER {
        return;
    }
    let live = block[H_LIVE_AT] as usize;
    let (fixed, moving) = block.split_at_mut(live);
    let count = |i: usize| fixed[i] as usize;
    let (steps, pieces, slots) = (count(H_STEPS), count(H_PIECES), count(H_SLOTS));
    let first_step = fixed[H_STEP];
    let (mut settings, ring) = read_air(fixed);
    let patterns = count(H_PATTERN_AT);
    let pattern = |k: f32| &fixed[patterns + k as usize * PATTERN..][..PATTERN];
    let (piece_at, slot_at) = (count(H_PIECE_AT) - live, count(H_SLOT_AT) - live);
    let (collider_at, colliders) = (count(H_COLLIDER_AT) - live, count(H_COLLIDERS));
    let (move_at, moves) = (count(H_MOVE_AT) - live, count(H_MOVES));
    choose(fixed, moving, &pattern, piece_at, pieces, slot_at, slots);
    let mut moved = 0;
    for n in 0..steps {
        let step = first_step + 1.0 + n as f32;
        if n + 1 == steps {
            write(
                fixed, moving, &pattern, piece_at, slot_at, slots, last, normals, fine, None,
            );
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
        while moved < moves {
            let at = move_at + moved * MOVE;
            // The page writes its moves in order. The last step takes any that came early.
            if moving[at + 2] > step && n + 1 < steps {
                break;
            }
            let k = moving[at + 1] as usize;
            if moving[at] == MOVE_PIECE {
                let to = piece_at + k * PIECE + C_PLACE;
                moving.copy_within(at + 3..at + 3 + PLACE, to);
            } else if moving[at] == MOVE_COLLIDER {
                moving.copy_within(at + 3..at + 9, collider_at + k * COLLIDER + 1);
            }
            moved += 1;
        }
        settings.time = f64::from(step) / f64::from(RATE);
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
                let before = Place::read(&moving[from + C_PLACE_BEFORE..]);
                air.phase = moving[from + C_SWAY + 4];
                air.shed = 1.0;
                let (x, z) = (moving[from + C_SWAY], moving[from + C_SWAY + 1]);
                if shape[P_KIND] == 1.0 && x.hypot(z) > 1e-3 {
                    air.stream = turn(now.turn, unit([x, 0.0, z], [1.0, 0.0, 0.0]));
                }
                let s = slot_at + slot as usize * SLOT;
                let origin = v3(moving, s + S_ORIGIN);
                let state = moving[s + S_POINT_AT] as usize - live;
                let points = shape[P_POINTS] as usize * 6;
                // The colliders lie before the points in the block, so the two part cleanly.
                let (head, tail) = moving.split_at_mut(state);
                solve::step(
                    fixed,
                    shape,
                    &mut tail[..points],
                    &before,
                    &now,
                    origin,
                    &air,
                    &head[collider_at..][..colliders * COLLIDER],
                    fixed[H_SUBSTEPS] as usize,
                    touch,
                );
                let blend = moving[s + S_BLEND] + (moving[s + S_WANTED] * 2.0 - 1.0) / BLEND_STEPS;
                moving[s + S_BLEND] = blend.clamp(0.0, 1.0);
            }
        }
    }
    if steps > 0 {
        write(
            fixed,
            moving,
            &pattern,
            piece_at,
            slot_at,
            slots,
            next,
            normals,
            fine,
            Some(last),
        );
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
        let lift = speed * speed / (speed * speed + 6.0);
        if speed > 1e-3 {
            to = [wind[0] / speed * lift, wind[2] / speed * lift];
        }
    } else {
        let weight = shape[P_MASS] * 9.81;
        for (k, wind, share) in [(0, wind[0], shape[P_EDGE_ON]), (1, wind[2], 1.0)] {
            let push = 0.7 * wind * speed * share / weight;
            to[k] = push / (1.0 + push.abs());
        }
    }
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
    let live = fixed[H_LIVE_AT] as usize;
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
        let score = length(to) / radius / if held { HOLD } else { 1.0 };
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
        let place = Place::read(&moving[from + C_PLACE..]);
        moving[at + S_ORIGIN..at + S_ORIGIN + 3].copy_from_slice(&place.at);
        let shape = pattern(moving[from + C_PATTERN]);
        let waves = waves(shape);
        let mut sway = sway_of(&moving[from..]);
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
        let state = moving[at + S_POINT_AT] as usize - live;
        for k in 0..shape[P_POINTS] as usize {
            let (rest, bend) = point(fixed, shape, k);
            let local = add(rest, bend::bend(&waves, &sway, bend));
            let world = sub(place.out(local), place.at);
            moving[state + k * 6..state + k * 6 + 3].copy_from_slice(&world);
            moving[state + k * 6 + 3..state + k * 6 + 6].fill(0.0);
        }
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
        let solved = place.back(add(v3(points, k * 6), origin));
        *out = if share >= 1.0 {
            solved
        } else {
            let (rest, at) = point(fixed, shape, k);
            mix(add(rest, bend::bend(&waves, &sway, at)), solved, share)
        };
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

/// Writes the shapes of the slots that hold a piece. Without `before`, it keeps the places alone in
/// `places`. With it, it writes each vertex's offset one step before the end, its change over the
/// step and its normal.
#[allow(clippy::too_many_arguments)]
fn write<'a>(
    fixed: &'a [f32],
    moving: &mut [f32],
    pattern: &impl Fn(f32) -> &'a [f32],
    piece_at: usize,
    slot_at: usize,
    slots: usize,
    places: &mut Vec<V3>,
    normals: &mut Vec<V3>,
    fine: &mut [Vec<V3>; 2],
    before: Option<&Vec<V3>>,
) {
    let live = fixed[H_LIVE_AT] as usize;
    let mut from = 0;
    for s in 0..slots {
        let slot: [f32; SLOT] = std::array::from_fn(|k| moving[slot_at + s * SLOT + k]);
        if slot[S_PIECE] < 0.0 {
            continue;
        }
        let shape = pattern(slot[S_PATTERN]);
        let count = shape[P_POINTS] as usize;
        if places.len() < from + count {
            places.resize(from + count, [0.0; 3]);
        }
        let own = &mut places[from..from + count];
        let piece = &moving[piece_at + slot[S_PIECE] as usize * PIECE..][..PIECE];
        let state = slot[S_POINT_AT] as usize - live;
        shape_of(
            fixed,
            shape,
            piece,
            &slot,
            &moving[state..][..count * 6],
            own,
        );
        if let Some(before) = before {
            let before = &before[from..from + count];
            let columns = shape[P_COLUMNS] as usize;
            if columns > 0 {
                let [a, b] = fine;
                refine(before, columns, a);
                refine(own, columns, b);
                slopes(b, columns * 2 - 1, normals);
                vertices(fixed, moving, shape, &slot, a, b, normals);
            } else {
                gather(fixed, shape, own, normals);
                vertices(fixed, moving, shape, &slot, before, own, normals);
            }
        }
        from += count;
    }
}

/// Doubles a grid of places: the old ones stay, and each new one lies on the smooth curve through
/// its four neighbors along the row or the column.
fn refine(places: &[V3], columns: usize, out: &mut Vec<V3>) {
    let rows = places.len() / columns;
    let (wide, tall) = (columns * 2 - 1, rows * 2 - 1);
    out.clear();
    out.resize(wide * tall, [0.0; 3]);
    for (k, place) in places.iter().enumerate() {
        out[k / columns * 2 * wide + k % columns * 2] = *place;
    }
    for row in (0..tall).step_by(2) {
        curve(&mut out[row * wide..][..wide], 0, 1, columns);
    }
    for column in 0..wide {
        curve(out, column, wide, rows);
    }
}

/// Fills every other place of a line from the `count` places between them. Past an end, the line
/// goes on straight.
fn curve(out: &mut [V3], from: usize, stride: usize, count: usize) {
    let at = |k: usize| from + k * 2 * stride;
    for k in 0..count - 1 {
        let (b, c) = (out[at(k)], out[at(k + 1)]);
        let a = if k > 0 {
            out[at(k - 1)]
        } else {
            sub(scale(b, 2.0), c)
        };
        let d = if k + 2 < count {
            out[at(k + 2)]
        } else {
            sub(scale(c, 2.0), b)
        };
        out[at(k) + stride] = sub(scale(add(b, c), 0.5625), scale(add(a, d), 0.0625));
    }
}

/// The normals of a grid of places, from the slope to each side.
fn slopes(places: &[V3], columns: usize, normals: &mut Vec<V3>) {
    let rows = places.len() / columns;
    normals.clear();
    for row in 0..rows {
        let (up, down) = (
            row.saturating_sub(1) * columns,
            (row + 1).min(rows - 1) * columns,
        );
        for column in 0..columns {
            let (left, right) = (column.saturating_sub(1), (column + 1).min(columns - 1));
            let x = sub(places[row * columns + right], places[row * columns + left]);
            let y = sub(places[up + column], places[down + column]);
            normals.push(cross(x, y));
        }
    }
}

/// The normals of a shape's points, from the triangles around each.
fn gather(fixed: &[f32], shape: &[f32], now: &[V3], normals: &mut Vec<V3>) {
    normals.clear();
    normals.resize(now.len(), [0.0; 3]);
    let triangles =
        &fixed[shape[P_TRIANGLE_AT] as usize..][..shape[P_TRIANGLES] as usize * TRIANGLE];
    for tri in triangles.as_chunks::<TRIANGLE>().0 {
        let [i, j, k] = [tri[0] as usize, tri[1] as usize, tri[2] as usize];
        let n = cross(sub(now[j], now[i]), sub(now[k], now[i]));
        for p in [i, j, k] {
            normals[p] = add(normals[p], n);
        }
    }
}

fn vertices(
    fixed: &[f32],
    moving: &mut [f32],
    shape: &[f32],
    slot: &[f32; SLOT],
    before: &[V3],
    now: &[V3],
    normals: &[V3],
) {
    let live = fixed[H_LIVE_AT] as usize;
    let rope = shape[P_ROPE] as usize;
    let total = shape[P_VERTICES] as usize;
    let offsets = slot[S_OFFSET_AT] as usize - live;
    let shorts = slot[S_SHORT_AT] as usize - live;
    let short_floats = (total * 7).div_ceil(2);
    // SAFETY: the shorts lie in the block's own floats, whose alignment a 16-bit number shares, and
    // the slice covers the slot's shorts alone. The offsets lie apart from them.
    let shorts = unsafe {
        let floats = &mut moving[shorts..shorts + short_floats];
        std::slice::from_raw_parts_mut(floats.as_mut_ptr().cast::<i16>(), total * 7)
    };
    let (changes, turns) = shorts.split_at_mut(total * 4);
    let offsets = &mut moving[offsets..offsets + total * 4];
    let small = |x: f32| (x.clamp(-1.0, 1.0) * 32767.0).round() as i16;
    let source = &fixed[shape[P_VERTEX_AT] as usize..][..total * VERTEX];
    for (v, from) in source.as_chunks::<VERTEX>().0.iter().enumerate() {
        let k = from[0] as usize;
        let rest = [from[3], from[4], from[5]];
        let (mut a, mut b) = (before[k], now[k]);
        let mut normal = unit(normals[k], [0.0, 0.0, 1.0]);
        if k < rope && (from[1] != 0.0 || from[2] != 0.0) {
            let (side, up) = around(before, k, rope);
            a = add(a, add(scale(side, from[1]), scale(up, from[2])));
            let (side, up) = around(now, k, rope);
            let out = add(scale(side, from[1]), scale(up, from[2]));
            b = add(b, out);
            normal = unit(out, up);
        }
        let offset = sub(a, rest);
        offsets[v * 4..v * 4 + 3].copy_from_slice(&offset);
        let change = sub(b, a);
        for c in 0..3 {
            changes[v * 4 + c] = small(change[c] / STEP_SCALE);
            turns[v * 3 + c] = small(normal[c]);
        }
    }
}

/// Writes each piece's row, and the poses of what hangs from it.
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
        let row = fixed[H_ROW_AT] as usize - live + p * 4;
        moving[row..row + 4].copy_from_slice(&[sway.x, sway.z, sway.phase, speed]);
        let shape = pattern(moving[from + C_PATTERN]);
        let hangs = shape[P_HANGS] as usize;
        if hangs == 0 || moving[from + C_HANG_AT] == 0.0 {
            continue;
        }
        let place = Place::read(&moving[from + C_PLACE..]);
        let slot = moving[from + C_SLOT];
        let waves = waves(shape);
        for h in 0..hangs {
            let k = fixed[shape[P_HANG_AT] as usize + h] as usize;
            let (rest, at) = point(fixed, shape, k);
            let mut local = add(rest, bend::bend(&waves, &sway, at));
            if slot >= 0.0 {
                let s = fixed[H_SLOT_AT] as usize - live + slot as usize * SLOT;
                let t = moving[s + S_BLEND];
                let state = moving[s + S_POINT_AT] as usize - live + k * 6;
                let solved = place.back(add(v3(moving, state), v3(moving, s + S_ORIGIN)));
                local = mix(local, solved, t * t * (3.0 - 2.0 * t));
            }
            let world = place.out(local);
            // What hangs leans with the piece: the turn that takes straight down to the lean.
            let half = (0.5
                * (1.0
                    - (1.0 - 0.6 * (sway.x * sway.x + sway.z * sway.z))
                        .max(0.0)
                        .sqrt()))
            .sqrt();
            let lean = unit([sway.z, 0.0, -sway.x], [1.0, 0.0, 0.0]);
            let tilt = scale(lean, -half);
            let q = join(
                place.turn,
                [tilt[0], tilt[1], tilt[2], (1.0 - half * half).sqrt()],
            );
            let to = moving[from + C_HANG_AT] as usize - live;
            moving[to + h * 3..to + h * 3 + 3].copy_from_slice(&world);
            let turns = to + hangs * 3 + h * 4;
            moving[turns..turns + 4].copy_from_slice(&q);
        }
    }
}

/// The turn `b`, then the turn `a`.
fn join(a: [f32; 4], b: [f32; 4]) -> [f32; 4] {
    let (u, v) = ([a[0], a[1], a[2]], [b[0], b[1], b[2]]);
    let xyz = add(add(scale(v, a[3]), scale(u, b[3])), cross(u, v));
    [xyz[0], xyz[1], xyz[2], a[3] * b[3] - dot(u, v)]
}
