//! The solver on small shapes built here: what it holds, what it repeats, and how it passes a piece
//! between the bend and itself.

use crate::layout::*;
use crate::{cloth_block, cloth_run};

/// How a test's piece of cloth is made and where it hangs.
struct Case {
    flies: bool,
    air: f32,
    camera: f32,
    columns: usize,
    rows: usize,
    collider: Option<[f32; 8]>,
}

impl Default for Case {
    fn default() -> Self {
        Case {
            flies: false,
            air: 0.0,
            camera: 5.0,
            columns: 9,
            rows: 9,
            collider: None,
        }
    }
}

const WIDE: f32 = 1.0;
const MASS: f32 = 0.2;

/// A block with one square of cloth of a meter: held along its top, or along its left for a flag.
fn block(case: &Case) -> Vec<f32> {
    let (columns, rows) = (case.columns, case.rows);
    let points = columns * rows;
    let mut rest = Vec::new();
    let mut bends = Vec::new();
    let mut links: Vec<f32> = Vec::new();
    let mut triangles = Vec::new();
    let mut vertices = Vec::new();
    let mut mass = vec![0.0f32; points];
    let cell = (WIDE / (columns - 1) as f32, WIDE / (rows - 1) as f32);
    for row in 0..rows {
        for column in 0..columns {
            let k = row * columns + column;
            let (u, v) = (column as f32 * cell.0, row as f32 * cell.1);
            let x = if case.flies { u } else { u - 0.5 * WIDE };
            rest.extend([x, -v, 0.0, 0.0]);
            bends.extend([x, v, 0.0, if case.flies { u } else { v }]);
            vertices.extend([k as f32, 0.0, 0.0, x, -v, 0.0]);
            let mut join = |right: usize, down: usize, give: f32| {
                if column + right < columns && row + down < rows {
                    let l = (right as f32 * cell.0).hypot(down as f32 * cell.1);
                    links.extend([k as f32, (k + down * columns + right) as f32, l, give]);
                }
            };
            join(1, 0, 1e-7);
            join(0, 1, 1e-7);
            join(1, 1, 0.01);
            join(2, 0, 0.05);
            join(0, 2, 0.05);
            if column + 1 < columns && row + 1 < rows {
                let (a, b, c, d) = (k, k + 1, k + columns, k + columns + 1);
                for tri in [[a, c, b], [b, c, d]] {
                    triangles.extend(tri.map(|p| p as f32));
                    for p in tri {
                        mass[p] += MASS * cell.0 * cell.1 / 6.0;
                    }
                }
            }
        }
    }
    for k in 0..points {
        let held = if case.flies {
            k % columns == 0
        } else {
            k < columns
        };
        rest[k * REST + 3] = if held { 0.0 } else { 1.0 / mass[k] };
    }
    let mut b = vec![0.0f32; HEADER + PATTERN];
    let p = HEADER;
    let put = |b: &mut Vec<f32>, list: &[f32]| {
        let at = b.len();
        b.extend_from_slice(list);
        at as f32
    };
    let lists = [&rest, &bends, &links, &triangles, &vertices].map(|list| put(&mut b, list));
    for (at, value) in [
        (P_KIND, f32::from(case.flies)),
        (P_POINTS, points as f32),
        (P_REST_AT, lists[0]),
        (P_BEND_AT, lists[1]),
        (P_LINKS, (links.len() / LINK) as f32),
        (P_LINK_AT, lists[2]),
        (P_TRIANGLES, (triangles.len() / TRIANGLE) as f32),
        (P_TRIANGLE_AT, lists[3]),
        (P_VERTICES, points as f32),
        (P_VERTEX_AT, lists[4]),
        (P_LENGTH, WIDE),
        (P_MASS, MASS),
        (P_RIPPLE, 0.1),
        (P_WAVE_ACROSS, 2.0),
        (P_WAVE_ALONG, 8.0),
        (P_CENTER, if case.flies { 0.5 } else { 0.0 }),
        (P_CENTER + 1, -0.5),
        (P_RADIUS, 0.8),
        (P_EDGE_ON, 0.15),
        (P_EXPOSURE, 1.0),
    ] {
        b[p + at] = value;
    }
    let live = b.len();
    let piece = put(&mut b, &[0.0; PIECE]) as usize;
    let slot = put(&mut b, &[0.0; SLOT]) as usize;
    let solid = put(&mut b, &[0.0; COLLIDER]) as usize;
    let moves = put(&mut b, &[0.0; MOVE * 4]);
    let row = put(&mut b, &[0.0; 4]);
    let state = put(&mut b, &vec![0.0; points * 6]);
    let offsets = put(&mut b, &vec![0.0; points * 4]);
    let shorts = put(&mut b, &vec![0.0; (points * 7).div_ceil(2)]);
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

/// The drawn place of point `k` one step before the end.
fn drawn(b: &[f32], k: usize) -> [f32; 3] {
    let rest = b[HEADER + P_REST_AT] as usize + k * REST;
    let offsets = b[b[H_SLOT_AT] as usize + S_OFFSET_AT] as usize + k * 4;
    std::array::from_fn(|c| b[rest + c] + b[offsets + c])
}

#[test]
fn hangs_still_and_keeps_its_length_in_still_air() {
    let mut b = block(&Case::default());
    run(&mut b, 0, 240);
    let before = drawn(&b, 76);
    run(&mut b, 240, 60);
    let after = drawn(&b, 76);
    assert!((after[1] + 1.0).abs() < 0.03, "the hem hangs at {after:?}");
    for c in 0..3 {
        assert!(
            (after[c] - before[c]).abs() < 0.01,
            "the hem still moves: {before:?} to {after:?}"
        );
    }
}

#[test]
fn pins_hold_the_top_edge_in_a_strong_wind() {
    let mut b = block(&Case {
        air: 12.0,
        ..Case::default()
    });
    run(&mut b, 0, 120);
    for k in 0..9 {
        let at = drawn(&b, k);
        assert!(
            (at[0] - (k as f32 / 8.0 - 0.5)).abs() < 1e-4
                && at[1].abs() < 1e-4
                && at[2].abs() < 1e-4
        );
    }
}

#[test]
fn a_stronger_wind_lifts_the_cloth_higher() {
    let hem = |air: f32| {
        let mut b = block(&Case {
            air,
            ..Case::default()
        });
        run(&mut b, 0, 300);
        drawn(&b, 76)
    };
    let (still, light, strong) = (hem(0.0), hem(2.5), hem(7.0));
    assert!(
        light[2] > still[2] + 0.05 && strong[2] > light[2],
        "{still:?} {light:?} {strong:?}"
    );
    assert!(strong[1] > light[1]);
}

#[test]
fn a_flag_streams_down_the_wind_and_never_past_its_pole() {
    let mut b = block(&Case {
        flies: true,
        air: 8.0,
        ..Case::default()
    });
    run(&mut b, 0, 300);
    for step in 0..60 {
        run(&mut b, 300 + step, 1);
        assert!(
            drawn(&b, 44)[0] > 0.7,
            "the free end hangs at {:?}",
            drawn(&b, 44)
        );
        for k in 0..81 {
            assert!(
                drawn(&b, k)[0] > -0.02,
                "point {k} lies behind the pole at {:?}",
                drawn(&b, k)
            );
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
    run(&mut one, 0, 90);
    for step in 0..90 {
        run(&mut many, step, 1);
    }
    let points = |b: &[f32]| {
        let at = b[b[H_SLOT_AT] as usize + S_POINT_AT] as usize;
        b[at..at + 81 * 6]
            .iter()
            .map(|x| x.to_bits())
            .collect::<Vec<_>>()
    };
    assert_eq!(points(&one), points(&many));
}

#[test]
fn stays_out_of_a_sphere_that_moves_into_it() {
    let sphere = [1.0, 0.0, 2.4, -0.6, 0.0, 0.0, 0.0, 0.25];
    let mut b = block(&Case {
        collider: Some(sphere),
        ..Case::default()
    });
    run(&mut b, 0, 60);
    // The page sends the sphere to the cloth's own plane, a little in each step.
    let moves = b[H_MOVE_AT] as usize;
    for step in 60..120 {
        let z = -0.6 + 0.5 * (step - 59) as f32 / 60.0;
        b[moves..moves + 9].copy_from_slice(&[
            MOVE_COLLIDER,
            0.0,
            (step + 1) as f32,
            0.0,
            2.4,
            z,
            0.0,
            0.0,
            0.0,
        ]);
        b[H_MOVES] = 1.0;
        run(&mut b, step, 1);
    }
    b[H_MOVES] = 0.0;
    run(&mut b, 120, 1);
    for k in 0..81 {
        let at = drawn(&b, k);
        let d = (at[0].powi(2) + (at[1] + 0.6).powi(2) + (at[2] + 0.1).powi(2)).sqrt();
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
    run(&mut b, 0, 200);
    let slot = b[H_SLOT_AT] as usize;
    assert_eq!(b[slot + S_PIECE], -1.0, "a far piece takes no slot");
    b[H_CAMERA + 2] = 5.0;
    run(&mut b, 200, 1);
    assert_eq!(b[slot + S_PIECE], 0.0, "a near piece takes a slot");
    // The solver takes over at the bend's own shape, so the first steps move the cloth very little,
    // and later ones no faster than cloth swings.
    let mut last = drawn(&b, 76);
    let mut farthest = [0.0f32; 2];
    for step in 201..260 {
        run(&mut b, step, 1);
        let now = drawn(&b, 76);
        let moved = (0..3)
            .map(|c| (now[c] - last[c]).powi(2))
            .sum::<f32>()
            .sqrt();
        let part = usize::from(step > 204);
        farthest[part] = farthest[part].max(moved);
        last = now;
    }
    assert!(
        farthest[0] < 0.02 && farthest[1] < 0.1,
        "the hem jumps {farthest:?} m in one step"
    );
    assert_eq!(b[slot + S_BLEND], 1.0);
    // Out of reach again, it fades back and gives the slot away.
    b[H_CAMERA + 2] = 80.0;
    run(&mut b, 260, 1);
    for step in 261..300 {
        run(&mut b, step, 1);
    }
    assert_eq!(b[slot + S_PIECE], -1.0);
}

#[test]
fn a_moved_piece_takes_its_cloth_along() {
    let mut b = block(&Case::default());
    run(&mut b, 0, 60);
    let moves = b[H_MOVE_AT] as usize;
    let mut trail = 0.0f32;
    for step in 60..180 {
        let x = 0.02 * (step - 59) as f32;
        let place = [
            MOVE_PIECE,
            0.0,
            (step + 1) as f32,
            x,
            3.0,
            0.0,
            0.0,
            0.0,
            0.0,
            1.0,
            1.0,
            1.0,
            1.0,
        ];
        b[moves..moves + MOVE].copy_from_slice(&place);
        b[H_MOVES] = 1.0;
        run(&mut b, step, 1);
        trail = trail.min(drawn(&b, 76)[0]);
    }
    // The hem trails the pins at first and then catches up, and no link stretches much.
    assert!(trail < -0.05 && trail > -0.6, "the hem trails by {trail}");
    assert!(drawn(&b, 76)[0].abs() < 0.05);
    let (a, c) = (drawn(&b, 40), drawn(&b, 49));
    let gap = (0..3).map(|k| (a[k] - c[k]).powi(2)).sum::<f32>().sqrt();
    assert!(
        (gap - 0.125).abs() < 0.01,
        "a link of 0.125 m is {gap} m long"
    );
}
