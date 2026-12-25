use crate::layout::*;
use crate::math::{Quat, V3};
use crate::motion::{self, *};
use crate::rows::Rows;

/// A page's ground and lists for a test, laid out as the page lays them out.
struct Page {
    side: usize,
    size: f32,
    count: usize,
    moving: usize,
    rate: f32,
    wind: f32,
    /// The strength of the long gusts.
    surge: f32,
    height: fn(f32, f32) -> f32,
    /// The current at a place, or none where there is no water.
    flow: fn(f32, f32) -> Option<[f32; 2]>,
    water: [f32; 3],
    stones: Vec<[f32; 4]>,
    /// True for stones that are domes with a map of their surface.
    domes: bool,
    crowns: Vec<[f32; 4]>,
}

fn flat() -> Page {
    Page {
        side: 101,
        size: 30.0,
        count: 600,
        moving: 128,
        rate: 6.0,
        wind: 2.5,
        surge: 0.0,
        height: |_, _| 0.0,
        flow: |_, _| None,
        water: [0.0; 3],
        stones: vec![],
        domes: false,
        crowns: vec![[0.0, 5.0, 0.0, 3.0]],
    }
}

fn lay(page: &Page) -> Vec<f32> {
    let samples = page.side * page.side;
    let mut b = vec![0.0; HEADER];
    b[H_COUNT] = page.count as f32;
    b[H_MOVING] = page.moving as f32;
    b[H_SEED] = 7.0;
    b[H_RATE] = page.rate;
    b[H_SIZE] = 0.05;
    b[H_SIZE + 1] = 0.09;
    b[H_SIDE] = page.side as f32;
    b[H_CORNER] = -page.size / 2.0;
    b[H_CORNER + 1] = -page.size / 2.0;
    let cell = page.size / (page.side - 1) as f32;
    b[H_CELL] = cell;
    b[H_CROWNS] = page.crowns.len() as f32;
    b[H_STONES] = page.stones.len() as f32;
    b[H_SHADE] = 0.6;
    b[H_SHADE + 1] = 1.0;
    b[H_FALL] = 0.9;
    b[H_DRY] = 0.33;
    b[H_RISE] = 0.005;
    b[H_LOST] = -20.0;
    let air = [
        page.wind, 0.0, 0.5, 3.0, 0.0, 14.0, 2.0, 6.0, 0.0, 0.08, 1.2, 6.0, 0.0, page.surge, 13.0,
        4.5, 1.2,
    ];
    b[H_AIR..H_AIR + air.len()].copy_from_slice(&air);
    let list = |b: &mut Vec<f32>, place: usize, numbers: Vec<f32>| {
        b[place] = b.len() as f32;
        b.extend(numbers);
    };
    list(&mut b, H_WATER_AT, page.water.to_vec());
    let crowns = page
        .crowns
        .iter()
        .flat_map(|c| [c[0], c[1], c[2], c[3], 0.0, 1.0]);
    list(&mut b, H_CROWN_AT, crowns.collect());
    list(&mut b, H_COLOR_AT, vec![0.6, 0.02, 0.018]);
    let caps = b.len() + page.stones.len() * STONE;
    let stones = page.stones.iter().enumerate().flat_map(|(k, s)| {
        let cap = if page.domes { caps + k * CAP * CAP } else { 0 };
        [s[0], s[1], s[2], s[3], cap as f32]
    });
    list(&mut b, H_STONE_AT, stones.collect());
    if page.domes {
        for s in &page.stones {
            let at = |n: usize| (2.0 * n as f32 / (CAP - 1) as f32 - 1.0) * s[2];
            b.extend((0..CAP * CAP).map(|n| dome(s, at(n % CAP), at(n / CAP))));
        }
    }
    let places = || {
        (0..samples).map(|s| {
            let at = |n: usize| n as f32 * cell - page.size / 2.0;
            (at(s % page.side), at(s / page.side))
        })
    };
    list(
        &mut b,
        H_HEIGHT_AT,
        places().map(|(x, z)| (page.height)(x, z)).collect(),
    );
    let flows = places().flat_map(|(x, z)| (page.flow)(x, z).unwrap_or([0.0; 2]));
    list(&mut b, H_FLOW_AT, flows.collect());
    let wet = places().map(|(x, z)| f32::from(u8::from((page.flow)(x, z).is_some())));
    list(&mut b, H_WET_AT, wet.collect());
    for place in [H_SHELTER_AT, H_NEAR_AT, H_FILL_AT, H_HEAD_AT] {
        list(&mut b, place, vec![0.0; samples]);
    }
    let squares = page.side.div_ceil(SQUARE);
    list(&mut b, H_GUST_AT, vec![0.0; squares * squares * GUST]);
    list(&mut b, H_LEAF_AT, vec![0.0; page.count * LEAF]);
    list(&mut b, H_ACTIVE_AT, vec![0.0; page.count]);
    b
}

/// The height of a dome at a way from its middle, or no number past its edge.
fn dome(&[_, _, r, top]: &[f32; 4], dx: f32, dz: f32) -> f32 {
    top - r + (r * r - dx * dx - dz * dz).sqrt()
}

/// The leaves as they stand at the sketch's start.
fn start(page: &Page) -> Vec<f32> {
    let mut b = lay(page);
    motion::begin(&mut b);
    while b[H_STEP] < 0.0 {
        motion::step(&mut b);
    }
    b
}

fn leaves(b: &[f32]) -> impl Iterator<Item = Leaf> + '_ {
    (0..b[H_COUNT] as usize).map(|leaf| read(b, leaf))
}

fn with_state(b: &[f32], state: f32) -> Vec<Leaf> {
    leaves(b).filter(|l| l[L_STATE] == state).collect()
}

/// Sends a gust from a place on the x axis, at the step that the leaves stand at.
fn gust(b: &mut [f32], x: f32, strength: f32) {
    let sent = H_AIR + 17 + 12;
    let born = b[H_STEP] / 30.0;
    b[sent..sent + 4].copy_from_slice(&[x, 0.0, strength, born]);
}

/// Puts one leaf of a block in the air at a place, with every other leaf out of use.
fn only(page: &Page, place: V3) -> Vec<f32> {
    let mut b = lay(&Page {
        rate: 0.0,
        ..Page {
            stones: page.stones.clone(),
            domes: page.domes,
            crowns: page.crowns.clone(),
            ..*page
        }
    });
    crate::ground::survey(&mut b);
    let mut l = born(&b, 0, 0.0);
    l[L_PLACE..L_PLACE + 3].copy_from_slice(&place);
    l[L_LAST_PLACE..L_LAST_PLACE + 3].copy_from_slice(&place);
    write(&mut b, 0, &l);
    activate(&mut b, 0);
    b
}

#[test]
fn most_leaves_lie_on_the_ground_at_the_start() {
    let b = start(&flat());
    let lying = with_state(&b, LYING);
    assert!(lying.len() > 450, "{} leaves lie", lying.len());
    for l in &lying {
        let up = l[L_PLACE + 1];
        assert!(
            (0.004..0.045).contains(&up),
            "a leaf lies {up} m over the ground"
        );
    }
    assert!(b[H_ACTIVE] > 0.0 && b[H_ACTIVE] <= b[H_MOVING]);
}

#[test]
fn the_same_page_gives_the_same_leaves() {
    let bits = |b: &[f32]| b.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
    let run = || {
        let mut b = start(&flat());
        for _ in 0..200 {
            motion::step(&mut b);
        }
        b
    };
    assert_eq!(bits(&run()), bits(&run()));
}

#[test]
fn the_fill_counts_the_leaves_that_lie_or_float() {
    let mut b = start(&stream());
    for _ in 0..600 {
        motion::step(&mut b);
    }
    let at = b[H_FILL_AT] as usize;
    let filled: f32 = b[at..at + 101 * 101].iter().sum();
    let held = [LYING, SETTLE, FLOAT, SINK].map(|s| with_state(&b, s).len());
    assert_eq!(filled, held.iter().sum::<usize>() as f32, "{held:?}");
}

#[test]
fn leaves_gather_in_a_hollow() {
    let page = Page {
        height: |x, z| -0.3 * (1.0 - ((x - 3.0).powi(2) + z * z).sqrt() / 1.2).max(0.0),
        wind: 3.5,
        ..flat()
    };
    let b = start(&page);
    let near = |x: f32| {
        let inside = |l: &Leaf| (l[L_PLACE] - x).powi(2) + l[L_PLACE + 2].powi(2) < 1.0;
        with_state(&b, LYING).iter().filter(|l| inside(l)).count()
    };
    // The hollow lies as far down the wind from the crown as the open place lies up it.
    let (hollow, open) = (
        near(3.0),
        start(&Page {
            wind: 3.5,
            ..flat()
        }),
    );
    let same = with_state(&open, LYING)
        .iter()
        .filter(|l| (l[L_PLACE] - 3.0).powi(2) + l[L_PLACE + 2].powi(2) < 1.0)
        .count();
    assert!(
        hollow as f32 > 1.3 * same as f32,
        "{hollow} in the hollow, {same} without it"
    );
}

#[test]
fn no_leaf_lies_inside_a_stone_and_some_lie_at_its_foot() {
    let page = Page {
        stones: vec![[2.0, 0.0, 0.6, 0.8]],
        ..flat()
    };
    let b = start(&page);
    let away: Vec<f32> = with_state(&b, LYING)
        .iter()
        .map(|l| ((l[L_PLACE] - 2.0).powi(2) + l[L_PLACE + 2].powi(2)).sqrt())
        .collect();
    assert!(
        away.iter().all(|&away| away > 0.58),
        "a leaf lies in the stone"
    );
    assert!(away.iter().filter(|&&away| away < 0.9).count() > 3);
}

#[test]
fn a_leaf_slides_off_a_stone_with_no_jump() {
    let page = Page {
        wind: 0.0,
        stones: vec![[0.0, 0.0, 1.0, 1.0]],
        ..flat()
    };
    let mut b = only(&page, [0.05, 1.6, 0.0]);
    for _ in 0..400 {
        motion::step(&mut b);
        let l = read(&b, 0);
        let moved = (0..3)
            .map(|c| (l[L_PLACE + c] - l[L_LAST_PLACE + c]).powi(2))
            .sum::<f32>()
            .sqrt();
        assert!(moved < 0.12, "a leaf jumped {moved} m in one step");
    }
    assert_eq!(read(&b, 0)[L_STATE], LYING);
}

#[test]
fn a_gust_lifts_leaves_that_then_lie_down_again() {
    let page = Page {
        rate: 0.0,
        wind: 1.0,
        ..flat()
    };
    let mut b = start(&page);
    for _ in 0..300 {
        motion::step(&mut b);
    }
    let before = with_state(&b, LYING).len();
    assert_eq!(b[H_ACTIVE], 0.0, "a light wind moves no leaf");
    gust(&mut b, 0.0, 14.0);
    let mut most = 0.0f32;
    for _ in 0..90 {
        motion::step(&mut b);
        most = most.max(b[H_ACTIVE]);
    }
    assert!(most > 20.0, "the gust lifted {most} leaves");
    for _ in 0..900 {
        motion::step(&mut b);
    }
    assert_eq!(b[H_ACTIVE], 0.0);
    assert!(with_state(&b, LYING).len() + 20 >= before);
}

/// Many leaves that fall in a wind with long gusts, as under a grove in autumn.
fn grove() -> Page {
    Page {
        count: 2500,
        moving: 512,
        rate: 60.0,
        wind: 1.6,
        surge: 3.0,
        crowns: vec![
            [-4.0, 5.0, 2.0, 3.0],
            [1.0, 5.0, -4.0, 3.0],
            [4.0, 5.0, 4.0, 3.0],
        ],
        ..flat()
    }
}

/// Runs some steps, and returns the share of the lying leaves that the wind lifted in them.
fn lifted(b: &mut [f32], steps: usize) -> f32 {
    let lay: Vec<bool> = leaves(b).map(|l| l[L_STATE] == LYING).collect();
    let mut flew = vec![false; lay.len()];
    for _ in 0..steps {
        let before: Vec<bool> = leaves(b).map(|l| l[L_STATE] == LYING).collect();
        motion::step(b);
        for (leaf, l) in leaves(b).enumerate() {
            flew[leaf] |= lay[leaf] && before[leaf] && l[L_STATE] == AIR;
        }
    }
    let count = |of: &[bool]| of.iter().filter(|&&is| is).count() as f32;
    count(&flew) / count(&lay)
}

#[test]
fn a_gust_lifts_a_part_of_the_litter_while_many_other_leaves_fall() {
    let mut b = start(&grove());
    let lay = with_state(&b, LYING).len();
    gust(&mut b, 0.0, 14.0);
    let share = lifted(&mut b, 120);
    assert!(
        (0.05..0.15).contains(&share),
        "the gust lifted {share} of the leaves"
    );
    lifted(&mut b, 180);
    let lies = with_state(&b, LYING).len();
    assert!(
        lies * 20 > lay * 19,
        "{lay} leaves lay, and {lies} lie after the gust"
    );
}

#[test]
fn the_ordinary_wind_stirs_a_few_leaves_and_keeps_the_ground_covered() {
    let mut b = start(&grove());
    let lay = with_state(&b, LYING).len();
    let share = lifted(&mut b, 1800);
    let lies = with_state(&b, LYING).len();
    assert!(
        lies * 20 > lay * 19,
        "{lay} leaves lay, and {lies} lie a minute later"
    );
    assert!(
        (0.002..0.1).contains(&share),
        "the wind lifted {share} of the leaves"
    );
}

#[test]
fn a_storm_lifts_litter_that_a_light_wind_left() {
    let mut b = start(&Page {
        wind: 1.0,
        ..flat()
    });
    assert_eq!(lifted(&mut b, 300), 0.0, "a light wind lifts no leaf");
    b[H_AIR] = 12.0;
    let share = lifted(&mut b, 300);
    assert!(share > 0.1, "the storm lifted {share} of the leaves");
}

/// Water 4 m wide that runs along x, over a bed, until it drops into a pool far under it.
fn stream() -> Page {
    Page {
        height: |x, z| {
            if x > 9.0 {
                -8.0
            } else if z.abs() < 2.0 {
                -0.3
            } else {
                0.3
            }
        },
        flow: |x, z| (z.abs() < 2.0 && x < 9.0).then_some([0.8, 0.0]),
        water: [0.0, 0.1, 0.0035],
        ..flat()
    }
}

/// The height of the water's surface under a leaf at a time.
fn surface(b: &[f32], x: f32, z: f32, t: f64) -> f32 {
    let air = Air::drawn(b, t).over_water(x, z);
    crate::ground::Land::new(b).surface(1, x, z, t, air)
}

#[test]
fn a_leaf_floats_down_the_stream_and_falls_over_its_edge() {
    let page = Page {
        wind: 0.0,
        ..stream()
    };
    let mut b = only(&page, [0.0, 1.0, 0.0]);
    let mut rows = Rows::default();
    rows.reset(&b);
    let (mut floated, mut fell) = (0, 0);
    let mut last = f32::MAX;
    for step in 1..900 {
        motion::step(&mut b);
        let l = read(&b, 0);
        if l[L_STATE] == FLOAT {
            floated += 1;
            for part in [0.25, 0.5, 1.0] {
                let t = (f64::from(step) - 1.0 + part) / RATE;
                rows.draw(&b, t);
                let ([x, y, z], ..) = rows.row(0);
                let over = y - surface(&b, x, z, t);
                assert!(over > 0.004, "a leaf stands {over} m over the water");
                assert!(
                    over < 0.05 || floated < 12,
                    "a leaf hangs {over} m over the water"
                );
            }
        }
        if l[L_STATE] == motion::FALL {
            fell += 1;
            assert!(
                l[L_PLACE] > 8.8,
                "the leaf left the water at x {}",
                l[L_PLACE]
            );
            assert!(l[L_PLACE + 1] <= last + 1e-3);
            last = l[L_PLACE + 1];
        }
    }
    assert!(
        floated > 200 && fell > 15,
        "{floated} steps afloat, {fell} steps in the fall"
    );
}

#[test]
fn no_leaf_floats_past_the_bank() {
    // The wind is light, so most leaves come down on the stream and not past its end.
    let mut b = start(&Page {
        wind: 1.0,
        ..stream()
    });
    for _ in 0..900 {
        motion::step(&mut b);
        for l in with_state(&b, FLOAT) {
            assert!(l[L_PLACE + 2].abs() < 2.2);
        }
    }
    assert!(!with_state(&b, FLOAT).is_empty());
}

#[test]
fn the_ground_stays_covered_while_the_wind_carries_leaves_away() {
    let page = Page {
        wind: 7.0,
        size: 16.0,
        ..flat()
    };
    let mut b = start(&page);
    let before = with_state(&b, LYING).len();
    for _ in 0..3600 {
        motion::step(&mut b);
    }
    let after = with_state(&b, LYING).len();
    assert!(
        after * 5 > before * 4,
        "{before} leaves lay at the start, and {after} lie two minutes later"
    );
}

#[test]
fn a_leaf_under_others_makes_room_before_the_oldest_one() {
    let page = Page {
        rate: 0.0,
        wind: 0.0,
        count: 60,
        ..flat()
    };
    let mut b = lay(&page);
    crate::ground::survey(&mut b);
    // Every leaf lies: the first ones alone, and the last twenty in one spot, laid down later.
    for leaf in 0..60 {
        let mut l = born(&b, leaf, 0.0);
        let piled = leaf >= 40;
        let place = if piled {
            [0.0, 0.005, 0.0]
        } else {
            [leaf as f32 * 0.3 - 9.0, 0.005, 5.0]
        };
        l[L_PLACE..L_PLACE + 3].copy_from_slice(&place);
        l[L_STATE] = LYING;
        l[L_SINCE] = leaf as f32;
        lay_down(&mut b, leaf, &mut l);
        write(&mut b, leaf, &l);
        // Past the deepest pile, every leaf has the height over its top.
        let height = if piled { (leaf - 40).min(7) } else { 0 };
        assert_eq!(l[L_LAYER], height as f32);
    }
    b[H_STEP] = 100.0;
    b[H_RATE] = 0.01;
    motion::step(&mut b);
    let gone = |b: &[f32]| -> Vec<usize> {
        (0..60)
            .filter(|&leaf| read(b, leaf)[L_STATE] == SINK)
            .collect()
    };
    assert_eq!(gone(&b), [40], "the lowest leaf of the pile goes first");
    // With room in the spot, the pile's leaves are no longer the first to go.
    let sample = crate::ground::Land::new(&b).sample(0.0, 0.0).unwrap();
    let fill = b[H_FILL_AT] as usize + sample;
    b[fill] = 1.0;
    b[H_RATE] = 0.5;
    motion::step(&mut b);
    motion::step(&mut b);
    assert!(
        gone(&b).contains(&0),
        "then the oldest one goes: {:?}",
        gone(&b)
    );
}

/// Where a leaf is drawn: its place, its turn and its size, from the row that shows it.
fn seen(rows: &Rows, moving: usize, leaf: usize, slot: Option<usize>) -> Vec<(V3, Quat, f32)> {
    slot.into_iter()
        .chain([moving + leaf])
        .map(|row| rows.row(row))
        .filter(|&(_, _, size)| size > 0.0)
        .collect()
}

#[test]
fn a_leaf_that_rests_or_wakes_keeps_its_pose_and_shows_once() {
    // One leaf alone, so the first row in motion is its own.
    let page = Page {
        wind: 0.0,
        ..flat()
    };
    let mut b = only(&page, [0.0, 0.6, 0.0]);
    // The leaf is a loose one, which the gust below lifts.
    let mut loose = read(&b, 0);
    loose[L_CHANCE] = 0.0264;
    write(&mut b, 0, &loose);
    let mut rows = Rows::default();
    rows.reset(&b);
    let mut last: Option<(V3, Quat, f32)> = None;
    let (mut rests, mut wakes) = (0, 0);
    let mut lay = false;
    for frame in 1..1400 {
        let time = f64::from(frame) / 60.0 + 0.004;
        while f64::from(b[H_STEP]) < (time * RATE).ceil() {
            motion::step(&mut b);
        }
        if frame == 700 {
            gust(&mut b, -2.0, 45.0);
        }
        rows.draw(&b, time);
        let now = seen(&rows, page.moving, 0, Some(0));
        if frame > 30 {
            assert_eq!(
                now.len(),
                1,
                "frame {frame} shows the leaf {} times",
                now.len()
            );
        }
        let Some(&now) = now.first() else { continue };
        if let Some(last) = last {
            let far = (0..3)
                .map(|c| (now.0[c] - last.0[c]).powi(2))
                .sum::<f32>()
                .sqrt();
            let same: f32 = (0..4).map(|c| now.1[c] * last.1[c]).sum::<f32>().abs();
            assert!(far < 0.09, "frame {frame}: the leaf jumped {far} m");
            assert!(same > 0.9, "frame {frame}: the leaf turned at once, {same}");
            if frame > 30 {
                assert!((now.2 - last.2).abs() < 1e-6);
            }
            let lies = read(&b, 0)[L_STATE] == LYING;
            if lies != lay {
                assert!(far < 0.03 && same > 0.995, "frame {frame}: {far} m, {same}");
                if lies {
                    rests += 1
                } else {
                    wakes += 1
                }
                lay = lies;
            }
        }
        last = Some(now);
    }
    assert!(rests >= 2 && wakes >= 1, "{rests} rests and {wakes} wakes");
}

#[test]
fn a_row_stands_at_its_new_place_for_a_frame_before_it_shows() {
    let mut b = start(&flat());
    let mut rows = Rows::default();
    rows.reset(&b);
    let count = b[H_COUNT] as usize + b[H_MOVING] as usize;
    let mut last: Vec<(V3, Quat, f32)> = vec![];
    for frame in 1..600 {
        let time = f64::from(frame) / 60.0;
        while f64::from(b[H_STEP]) < (time * RATE).ceil() {
            motion::step(&mut b);
        }
        rows.draw(&b, time);
        let now: Vec<_> = (0..count).map(|row| rows.row(row)).collect();
        for ((place, _, size), (was, ..)) in now.iter().zip(&last) {
            let far = (0..3)
                .map(|c| (place[c] - was[c]).powi(2))
                .sum::<f32>()
                .sqrt();
            assert!(
                *size == 0.0 || far < 0.4,
                "a shown row went {far} m in a frame"
            );
        }
        last = now;
    }
}

#[test]
fn a_row_without_a_leaf_stands_out_of_reach_of_every_view() {
    let mut b = start(&grove());
    let mut rows = Rows::default();
    rows.reset(&b);
    let count = b[H_COUNT] as usize + b[H_MOVING] as usize;
    for step in 1..=900 {
        motion::step(&mut b);
        rows.draw(&b, f64::from(step) / RATE);
        // A hidden row stands in the scene only where a leaf is about to take it: a loose leaf's
        // row for one frame, and the row at rest of a leaf that settles.
        let near = (0..count)
            .map(|row| rows.row(row))
            .filter(|&(place, _, size)| size == 0.0 && place[1] > -1.0e4)
            .count();
        let settle = with_state(&b, SETTLE).len();
        let started = if step == 1 { count } else { 40 };
        assert!(
            near <= settle + started,
            "step {step}: {near} hidden rows, {settle} settle"
        );
    }
}

#[test]
fn leaves_lie_on_the_tops_of_stones_that_have_a_map() {
    let page = Page {
        stones: vec![[1.0, 0.0, 0.8, 0.7], [-1.0, 0.5, 0.6, 0.5]],
        domes: true,
        // Few leaves fall and little wind blows, so the leaves of the start still lie at the end.
        rate: 1.0,
        wind: 1.2,
        ..flat()
    };
    let mut b = start(&page);
    for _ in 0..900 {
        motion::step(&mut b);
    }
    let mut on_top = 0;
    for l in with_state(&b, LYING) {
        let [x, y, z] = v3(&l, L_PLACE);
        for s in &page.stones {
            let (dx, dz) = (x - s[0], z - s[1]);
            let top = dome(s, dx, dz);
            if top > 0.1 {
                on_top += 1;
                let over = y - top;
                assert!(
                    (-0.04..0.08).contains(&over),
                    "a leaf lies {over} m over a stone"
                );
                assert!(dx.hypot(dz) < 0.75 * s[2], "a leaf lies on a steep side");
            }
        }
    }
    assert!(on_top >= 4, "{on_top} leaves lie on the stones");
}

/// The leaves in the list of a place's cell, the last one to lie down first. It stops after as many
/// leaves as the block holds, so a list that runs in a circle ends too.
fn listed(b: &[f32], x: f32, z: f32) -> Vec<usize> {
    let sample = crate::ground::Land::new(b).sample(x, z).unwrap();
    let after = |at: usize| (b[at] > 0.0).then(|| b[at] as usize - 1);
    let first = after(b[H_HEAD_AT] as usize + sample);
    std::iter::successors(first, |&leaf| after(leaf_at(b, leaf) + L_NEXT))
        .take(b[H_COUNT] as usize)
        .collect()
}

#[test]
fn a_leaf_lies_down_in_the_lowest_height_that_is_free() {
    let mut b = lay(&flat());
    let mut pile = |leaf: usize| {
        let mut l = born(&b, leaf, 0.0);
        l[L_PLACE..L_PLACE + 3].copy_from_slice(&[0.0, 0.005, 0.0]);
        l[L_STATE] = LYING;
        lay_down(&mut b, leaf, &mut l);
        write(&mut b, leaf, &l);
        l[L_LAYER]
    };
    assert_eq!([0, 1, 2].map(&mut pile), [0.0, 1.0, 2.0]);
    let lowest = read(&b, 0);
    take_up(&mut b, 0, &lowest);
    assert_eq!(
        listed(&b, 0.0, 0.0),
        [2, 1],
        "the leaf left the spot's list"
    );
    let mut l = born(&b, 3, 0.0);
    l[L_PLACE..L_PLACE + 3].copy_from_slice(&[0.0, 0.005, 0.0]);
    lay_down(&mut b, 3, &mut l);
    assert_eq!(
        l[L_LAYER], 0.0,
        "the leaf takes the place of the one that left"
    );
}

/// The leaves that lie, and the greatest height in a pile that one of them lies in.
fn piles(b: &[f32]) -> (usize, f32) {
    let lying = with_state(b, LYING);
    let top = lying.iter().map(|l| l[L_LAYER]).fold(0.0, f32::max);
    (lying.len(), top)
}

#[test]
fn leaves_come_to_rest_in_a_crease_between_two_steep_sides() {
    for wind in [0.0, 1.5] {
        let mut b = start(&Page {
            height: |x, _| x.abs(),
            wind,
            ..flat()
        });
        for _ in 0..1800 {
            motion::step(&mut b);
        }
        let (lying, top) = piles(&b);
        assert!(lying > 80, "{lying} leaves lie in a wind of {wind}");
        assert!(top <= DEEPEST, "a leaf lies {top} leaves high");
        let slides = with_state(&b, SLIDE);
        assert!(slides.len() < 40, "{} leaves still slide", slides.len());
        for l in with_state(&b, LYING) {
            assert!(l[L_PLACE].abs() < 0.5, "a leaf lies on the steep side");
        }
    }
}

#[test]
fn piles_stay_as_deep_as_they_are_drawn_at_the_foot_of_a_slope() {
    let mut b = start(&Page {
        height: |x, _| (0.9 * x).clamp(-3.0, 3.0),
        wind: 1.0,
        ..grove()
    });
    for _ in 0..9000 {
        motion::step(&mut b);
        let (_, top) = piles(&b);
        assert!(top <= DEEPEST, "a leaf lies {top} leaves high");
    }
    let (lying, _) = piles(&b);
    assert!(lying > 1000, "{lying} leaves lie");
    // The counts that the piles and the spots are read from still agree with the leaves.
    let at = b[H_FILL_AT] as usize;
    let filled: f32 = b[at..at + 101 * 101].iter().sum();
    let held = [LYING, SETTLE, FLOAT, SINK].map(|s| with_state(&b, s).len());
    assert_eq!(filled, held.iter().sum::<usize>() as f32, "{held:?}");
}

#[test]
fn litter_settles_in_a_wind_that_grows_and_stays() {
    let mut grown = start(&grove());
    let lies_after = |b: &mut [f32], steps: u32| {
        for _ in 0..steps {
            motion::step(b);
        }
        with_state(b, LYING).len()
    };
    let before = lies_after(&mut grown, 1800);
    grown[H_AIR] = 6.0;
    let (first, later) = (lies_after(&mut grown, 3600), lies_after(&mut grown, 5400));
    assert!(
        first * 10 > before * 7 && first.abs_diff(later) * 50 < first,
        "{before} leaves lie before the wind grows, {first} soon after, and {later} later"
    );
    let share = lifted(&mut grown, 900);
    assert!(share < 0.2, "the wind still lifts {share} of the leaves");
}

#[test]
fn the_steps_go_on_past_every_round() {
    let mut b = start(&grove());
    let mut rows = Rows::default();
    rows.reset(&b);
    // The leaves stand two steps before the end of a round, days into the sketch.
    let ahead = ROUND - 2.0;
    b[H_PAST] = 40.0;
    b[H_STEP] += ahead;
    b[H_FIRST] += ahead;
    for leaf in 0..b[H_COUNT] as usize {
        let at = leaf_at(&b, leaf);
        b[at + L_SINCE] += ahead;
        b[at + L_BIRTH] += ahead;
    }
    let from = steps(&b, b[H_STEP]);
    rows.draw(&b, from / RATE);
    let lay = with_state(&b, LYING).len();
    for n in 1..=300 {
        motion::step(&mut b);
        assert_eq!(steps(&b, b[H_STEP]), from + f64::from(n));
        rows.draw(&b, (from + f64::from(n) - 0.5) / RATE);
        for l in leaves(&b).filter(|l| l[L_STATE] != FREE) {
            let far = (0..3).map(|c| (l[L_PLACE + c] - l[L_LAST_PLACE + c]).abs());
            assert!(far.fold(0.0, f32::max) < 0.6, "a leaf jumped");
            assert!(l[L_SINCE] <= b[H_STEP] && l[L_BIRTH] <= b[H_STEP]);
        }
    }
    assert_eq!(b[H_PAST], 41.0);
    let lies = with_state(&b, LYING).len();
    assert!(lies * 20 > lay * 19, "{lay} leaves lay, and {lies} lie");
}

#[test]
fn a_leaf_on_a_full_spot_goes_on_to_the_next_one() {
    let page = Page {
        wind: 0.0,
        ..flat()
    };
    let mut b = only(&page, [0.0, 0.6, 0.0]);
    while read(&b, 0)[L_STATE] != SLIDE {
        motion::step(&mut b);
    }
    let spot = |b: &[f32]| {
        let l = read(b, 0);
        let land = crate::ground::Land::new(b);
        land.sample(l[L_PLACE], l[L_PLACE + 2]).unwrap()
    };
    let full = spot(&b);
    let fill = b[H_FILL_AT] as usize + full;
    b[fill] = 1000.0;
    for _ in 0..150 {
        motion::step(&mut b);
    }
    assert_eq!(read(&b, 0)[L_STATE], LYING);
    assert_ne!(spot(&b), full, "the leaf lies in the full spot");
}
