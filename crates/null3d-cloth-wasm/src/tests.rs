//! The solver on small shapes built here: what it holds, what it repeats, and how it passes a piece
//! between the bend and itself.

use crate::layout::*;
use crate::{RATE, cloth_block, cloth_run};

/// How a test's piece of cloth is made and where it hangs.
struct Case {
    flies: bool,
    air: f32,
    camera: f32,
    collider: Option<[f32; 8]>,
}

impl Default for Case {
    fn default() -> Self {
        Case {
            flies: false,
            air: 0.0,
            camera: 5.0,
            collider: None,
        }
    }
}

const MASS: f32 = 0.2;
/// The points along each side of the test's square of cloth, and the vertices that draw it.
const SIDE: usize = 9;
const DRAWN: usize = SIDE * 2 - 1;
const POINTS: usize = SIDE * SIDE;
/// The middle of the free edge.
const HEM: usize = POINTS - SIDE.div_ceil(2);

/// Where a share along a row and down the rows lies on a square of a meter: below its pins, or down
/// the wind from its pole for a flag.
fn on(case: &Case, u: f32, v: f32) -> ([f32; 3], [f32; 4]) {
    if case.flies {
        ([v, u - 1.0, 0.0], [v, 1.0 - u, 0.0, v])
    } else {
        ([u - 0.5, -v, 0.0], [u - 0.5, v, 0.0, v])
    }
}

/// A block with one square of cloth of a meter, held along its first row.
fn block(case: &Case) -> Vec<f32> {
    let mut rest = Vec::new();
    let mut bends = Vec::new();
    let mut vertices = Vec::new();
    let share = |k: usize, count: usize| k as f32 / (count - 1) as f32;
    for row in 0..SIDE {
        for column in 0..SIDE {
            let (at, bend) = on(case, share(column, SIDE), share(row, SIDE));
            let inner = |k: usize| if k == 0 || k == SIDE - 1 { 0.5 } else { 1.0 };
            let area = inner(row) * inner(column) * share(1, SIDE).powi(2);
            rest.extend(at);
            rest.push(if row == 0 { 0.0 } else { 1.0 / (MASS * area) });
            bends.extend(bend);
        }
    }
    for row in 0..DRAWN {
        for column in 0..DRAWN {
            vertices.extend([(row * DRAWN + column) as f32, 0.0, 0.0]);
            vertices.extend(on(case, share(column, DRAWN), share(row, DRAWN)).0);
        }
    }
    let mut b = vec![0.0f32; HEADER + PATTERN];
    let p = HEADER;
    let put = |b: &mut Vec<f32>, list: &[f32]| {
        let at = b.len();
        b.extend_from_slice(list);
        at as f32
    };
    let lists = [&rest, &bends, &vertices].map(|list| put(&mut b, list));
    for (at, value) in [
        (P_KIND, f32::from(case.flies)),
        (P_POINTS, POINTS as f32),
        (P_REST_AT, lists[0]),
        (P_BEND_AT, lists[1]),
        (P_VERTICES, (DRAWN * DRAWN) as f32),
        (P_VERTEX_AT, lists[2]),
        (P_COLUMNS, SIDE as f32),
        (P_DOUBLES, 1.0),
        (P_SKEW, 0.01),
        (P_FOLD_ACROSS, 0.05),
        (P_FOLD_ALONG, 0.05),
        (P_GAP, 0.05),
        (P_LENGTH, 1.0),
        (P_MASS, MASS),
        (P_RIPPLE, 0.1),
        (P_WAVE_ACROSS, 2.0),
        (P_WAVE_ALONG, 8.0),
        (P_CENTER, if case.flies { 0.5 } else { 0.0 }),
        (P_CENTER + 1, -0.5),
        (P_RADIUS, 0.8),
        (P_EDGE_ON, 0.15),
        (P_EXPOSURE, 1.0),
        (P_MOST_AIR, 20.0),
        (P_ROUNDS, 2.0),
    ] {
        b[p + at] = value;
    }
    let live = b.len();
    let piece = put(&mut b, &[0.0; PIECE]) as usize;
    let slot = put(&mut b, &[0.0; SLOT]) as usize;
    let solid = put(&mut b, &[0.0; COLLIDER]) as usize;
    let moves = put(&mut b, &[0.0; MOVE * 4]);
    let row = put(&mut b, &[0.0; 4]);
    let state = put(&mut b, &[0.0; POINTS * POINT]);
    let offsets = put(&mut b, &[0.0; DRAWN * DRAWN * 4]);
    let shorts = put(&mut b, &[0.0; (DRAWN * DRAWN * 7).div_ceil(2)]);
    let place = [0.0, 3.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0];
    b[piece + C_PLACE..piece + C_PLACE + PLACE].copy_from_slice(&place);
    b[piece + C_PLACE_BEFORE..piece + C_PLACE_BEFORE + PLACE].copy_from_slice(&place);
    b[piece + C_SLOT] = -1.0;
    b[piece + C_SLOTS] = 1.0;
    b[piece + C_ALIVE] = 1.0;
    b[slot + S_PIECE] = -1.0;
    b[slot + S_POINT_AT] = state;
    b[slot + S_OFFSET_AT] = offsets;
    b[slot + S_SHORT_AT] = shorts;
    if let Some(shape) = case.collider {
        b[solid..solid + 8].copy_from_slice(&shape);
        b.copy_within(solid + 1..solid + 7, solid + 8);
    }
    for (at, value) in [
        (H_PIECES, 1.0),
        (H_SLOTS, 1.0),
        (H_COLLIDERS, f32::from(case.collider.is_some())),
        (H_SUBSTEPS, 8.0),
        (H_BUDGET, 1.0),
        (H_REACH, 20.0),
        (H_PATTERN_AT, p as f32),
        (H_PIECE_AT, piece as f32),
        (H_SLOT_AT, slot as f32),
        (H_COLLIDER_AT, solid as f32),
        (H_MOVE_AT, moves),
        (H_LIVE_AT, live as f32),
        (H_ROW_AT, row),
        (H_CAMERA + 1, 2.5),
        (H_CAMERA + 2, case.camera),
        (H_FORWARD + 2, -1.0),
        (H_CONE, 0.5),
        (H_AIR, case.air),
        // The wind blows along x for a flag and into the cloth for the rest.
        (
            H_AIR + 1,
            if case.flies {
                0.0
            } else {
                std::f32::consts::FRAC_PI_2
            },
        ),
        (H_AIR + 5, 10.0),
        (H_AIR + 6, 2.0),
        (H_AIR + 9, 0.1),
        (H_AIR + 11, 6.0),
        (H_AIR + 14, 13.0),
        (H_AIR + 15, 4.0),
        (H_AIR + 16, 1.0),
    ] {
        b[at] = value;
    }
    b
}

/// Runs the module on a block, as a job worker does.
fn run(b: &mut [f32], step: usize, steps: usize) {
    b[H_STEP] = step as f32;
    b[H_STEPS] = steps as f32;
    let at = cloth_block(b.len());
    // SAFETY: the module made room for the whole block, and nothing else holds it.
    unsafe { std::slice::from_raw_parts_mut(at, b.len()) }.copy_from_slice(b);
    cloth_run();
    // SAFETY: as above. The run is over.
    b.copy_from_slice(unsafe { std::slice::from_raw_parts(at, b.len()) });
}

/// Where a point of the cloth is drawn as an answer starts.
fn drawn(b: &[f32], k: usize) -> [f32; 3] {
    let v = k / SIDE * 2 * DRAWN + k % SIDE * 2;
    let rest = b[HEADER + P_VERTEX_AT] as usize + v * VERTEX + 3;
    let offsets = b[b[H_SLOT_AT] as usize + S_OFFSET_AT] as usize + v * 4;
    std::array::from_fn(|c| b[rest + c] + b[offsets + c])
}

/// Where the same point is drawn at a share of the way to the next answer, as the shader does it.
fn drawn_at(b: &[f32], k: usize, t: f32) -> [f32; 3] {
    let v = k / SIDE * 2 * DRAWN + k % SIDE * 2;
    let slot = b[H_SLOT_AT] as usize;
    let packed = b[b[slot + S_OFFSET_AT] as usize + v * 4 + 3];
    let short = |n: usize| {
        let float = b[b[slot + S_SHORT_AT] as usize + (v * 4 + n) / 2].to_bits();
        f32::from((float >> ((v * 4 + n) % 2 * 16)) as u16 as i16) / 32767.0
    };
    let first = (packed / 4096.0).floor();
    let curve = [
        (first - 2048.0) / 2047.0,
        (packed - first * 4096.0 - 2048.0) / 2047.0,
        short(3),
    ];
    let start = drawn(b, k);
    std::array::from_fn(|c| {
        start[c] + t * (short(c) * STEP_SCALE + 0.5 * t * curve[c] * CURVE_SCALE)
    })
}

fn apart(a: [f32; 3], b: [f32; 3]) -> f32 {
    (0..3).map(|c| (a[c] - b[c]).powi(2)).sum::<f32>().sqrt()
}

#[test]
fn hangs_still_and_keeps_its_length_in_still_air() {
    let mut b = block(&Case::default());
    run(&mut b, 0, 120);
    let before = drawn(&b, HEM);
    run(&mut b, 120, 30);
    let after = drawn(&b, HEM);
    assert!((after[1] + 1.0).abs() < 0.03, "the hem hangs at {after:?}");
    assert!(
        apart(before, after) < 0.01,
        "the hem still moves: {before:?} to {after:?}"
    );
}

#[test]
fn pins_and_threads_hold_in_a_strong_wind() {
    let mut b = block(&Case {
        air: 12.0,
        ..Case::default()
    });
    run(&mut b, 0, 60);
    for k in 0..SIDE {
        assert!(apart(drawn(&b, k), [k as f32 / 8.0 - 0.5, 0.0, 0.0]) < 1e-3);
    }
    for k in 0..POINTS - SIDE {
        let long = apart(drawn(&b, k), drawn(&b, k + SIDE));
        assert!(long < 0.125 * 1.03, "thread {k} is {long} m long");
    }
}

#[test]
fn a_stronger_wind_lifts_the_cloth_higher() {
    let hem = |air: f32| {
        let mut b = block(&Case {
            air,
            ..Case::default()
        });
        run(&mut b, 0, 150);
        drawn(&b, HEM)
    };
    let (still, light, strong) = (hem(0.0), hem(2.5), hem(7.0));
    assert!(
        light[2] > still[2] + 0.05 && strong[2] > light[2],
        "{still:?} {light:?} {strong:?}"
    );
    assert!(strong[1] > light[1]);
}

#[test]
fn a_gust_that_the_page_sent_moves_the_cloth_and_wanes_away() {
    // A gust with no speed of its own stays where the page sent it, so its age alone ends it.
    let gust = H_AIR + 17 + 12;
    let hung = |strength: f32, step: usize| {
        let mut b = block(&Case::default());
        b[gust..gust + 4].copy_from_slice(&[3.0, 0.0, strength, 0.0]);
        run(&mut b, step, 60);
        drawn(&b, HEM).map(f32::to_bits)
    };
    assert_ne!(hung(9.0, 0), hung(0.0, 0), "the gust blows as it is sent");
    let late = 8 * RATE as usize;
    assert_eq!(
        hung(9.0, late),
        hung(0.0, late),
        "8 seconds later it is gone"
    );
}

#[test]
fn a_flag_streams_down_the_wind_and_never_past_its_pole() {
    let mut b = block(&Case {
        flies: true,
        air: 8.0,
        ..Case::default()
    });
    run(&mut b, 0, 150);
    for step in 150..180 {
        run(&mut b, step, 1);
        let end = drawn(&b, HEM);
        assert!(end[0] > 0.7, "the free end hangs at {end:?}");
        for k in 0..POINTS {
            let at = drawn(&b, k);
            assert!(at[0] > -0.02, "point {k} lies behind the pole at {at:?}");
        }
    }
}

#[test]
fn steps_in_one_request_or_in_many_give_the_same_bits() {
    let case = Case {
        air: 6.0,
        ..Case::default()
    };
    let (mut one, mut many) = (block(&case), block(&case));
    run(&mut one, 0, 45);
    for step in 0..45 {
        run(&mut many, step, 1);
    }
    let shapes = |b: &[f32]| {
        let slot = b[H_SLOT_AT] as usize;
        b[b[slot + S_POINT_AT] as usize..]
            .iter()
            .map(|x| x.to_bits())
            .collect::<Vec<_>>()
    };
    assert_eq!(shapes(&one), shapes(&many));
}

#[test]
fn an_answer_goes_on_with_the_place_and_the_speed_of_the_one_before() {
    let mut b = block(&Case {
        air: 6.0,
        ..Case::default()
    });
    run(&mut b, 0, 60);
    for step in 60..90 {
        let ends = [0.98, 1.0].map(|t| drawn_at(&b, HEM, t));
        run(&mut b, step, 1);
        let starts = [0.0, 0.02].map(|t| drawn_at(&b, HEM, t));
        assert!(
            apart(ends[1], starts[0]) < 5e-4,
            "the hem jumps at step {step}"
        );
        for c in 0..3 {
            let (old, new) = (ends[1][c] - ends[0][c], starts[1][c] - starts[0][c]);
            assert!(
                (old - new).abs() < 4e-4,
                "its speed jumps from {old} to {new}"
            );
        }
    }
}

#[test]
fn stays_out_of_a_sphere_that_moves_into_it() {
    let sphere = [1.0, 0.0, 2.4, -0.6, 0.0, 0.0, 0.0, 0.25];
    let mut b = block(&Case {
        collider: Some(sphere),
        ..Case::default()
    });
    run(&mut b, 0, 30);
    // The page sends the sphere to the cloth's own plane, a little in each step.
    let moves = b[H_MOVE_AT] as usize;
    for step in 30..60 {
        let z = -0.6 + 0.5 * (step - 29) as f32 / 30.0;
        let to = [0.0, 2.4, z, 0.0, 0.0, 0.0, 0.25];
        b[moves..moves + 2].copy_from_slice(&[MOVE_COLLIDER, 0.0]);
        b[moves + 2..moves + 9].copy_from_slice(&to);
        b[H_MOVES] = 1.0;
        run(&mut b, step, 1);
    }
    b[H_MOVES] = 0.0;
    run(&mut b, 60, 2);
    for k in 0..POINTS {
        let d = apart(drawn(&b, k), [0.0, -0.6, -0.1]);
        assert!(d > 0.24, "point {k} lies {d} m from the sphere's center");
    }
}

#[test]
fn passes_from_the_bend_to_the_solver_with_no_jump() {
    let mut b = block(&Case {
        air: 5.0,
        camera: 80.0,
        ..Case::default()
    });
    run(&mut b, 0, 100);
    let slot = b[H_SLOT_AT] as usize;
    assert_eq!(b[slot + S_PIECE], -1.0, "a far piece takes no slot");
    b[H_CAMERA + 2] = 5.0;
    run(&mut b, 100, 1);
    assert_eq!(b[slot + S_PIECE], 0.0, "a near piece takes a slot");
    // The solver takes over at the bend's own shape, so the first steps move the cloth very little,
    // and later ones no faster than cloth swings.
    let mut last = drawn(&b, HEM);
    let mut farthest = [0.0f32; 2];
    for step in 101..130 {
        run(&mut b, step, 1);
        let now = drawn(&b, HEM);
        let part = usize::from(step > 102);
        farthest[part] = farthest[part].max(apart(now, last));
        last = now;
    }
    assert!(
        farthest[0] < 0.04 && farthest[1] < 0.2,
        "the hem jumps {farthest:?} m in one step"
    );
    assert_eq!(b[slot + S_BLEND], 1.0);
    // Out of reach again, it fades back and gives the slot away.
    b[H_CAMERA + 2] = 80.0;
    for step in 130..150 {
        run(&mut b, step, 1);
    }
    assert_eq!(b[slot + S_PIECE], -1.0);
}

#[test]
fn a_moved_piece_takes_its_cloth_along() {
    let mut b = block(&Case::default());
    run(&mut b, 0, 30);
    let moves = b[H_MOVE_AT] as usize;
    let mut trail = 0.0f32;
    for step in 30..90 {
        let x = 0.04 * (step - 29) as f32;
        let place = [x, 3.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0];
        b[moves..moves + 2].copy_from_slice(&[MOVE_PIECE, 0.0]);
        b[moves + 2..moves + MOVE].copy_from_slice(&place);
        b[H_MOVES] = 1.0;
        run(&mut b, step, 1);
        trail = trail.min(drawn(&b, HEM)[0]);
    }
    // The hem trails the pins at first and then catches up, and no thread stretches much.
    assert!(trail < -0.02 && trail > -0.6, "the hem trails by {trail}");
    assert!(drawn(&b, HEM)[0].abs() < 0.1);
    let gap = apart(drawn(&b, 40), drawn(&b, 49));
    assert!(
        (gap - 0.125).abs() < 0.01,
        "a thread of 0.125 m is {gap} m long"
    );
}
