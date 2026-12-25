//! The long waves that move the water's surface, as plain functions.
//!
//! The water add-on's module answers a page's questions about the surface with them, and the
//! settling leaves ride on them, so both agree with the surface that the water's shader draws.

/// The seconds over which a pattern rides the current before it fades into a fresh copy.
const CARRY_CYCLE: f64 = 2.0;

/// The long waves that move the water's vertices: direction x and z, wave number and speed.
const LONG_WAVES: [[f64; 4]; 3] = [
    [1.0, 0.15, 2.3, 0.9],
    [0.8, -0.6, 3.7, 0.7],
    [0.6, 0.8, 5.9, 0.5],
];

/// The surface's height at the place `[x, z]` and a sketch time, in meters. `strength` is the
/// water's ripple times its wave amplitude, and `current` is the water's velocity at the place,
/// which carries the waves downstream.
pub fn height(place: [f64; 2], t: f64, level: f64, strength: f64, current: [f64; 2]) -> f64 {
    let [x, z] = place;
    let [current_x, current_z] = current;
    let speed = (current_x * current_x + current_z * current_z).sqrt();
    let moving = speed > 1e-5;
    let cx = if moving { current_x / speed } else { 0.0 };
    let cz = if moving { current_z / speed } else { 0.0 };
    let mut height = level;
    let cycles = t / CARRY_CYCLE;
    let first_share = cycles - cycles.floor();
    let first_time = first_share * CARRY_CYCLE;
    let second_cycles = cycles + 0.5;
    let second_time = (second_cycles - second_cycles.floor()) * CARRY_CYCLE;
    let first_weight = 1.0 - (2.0 * first_share - 1.0).abs();
    let second_weight = 1.0 - first_weight;
    let first_seed_raw = cycles.floor() * 0.618034;
    let first_seed = first_seed_raw - first_seed_raw.floor();
    let second_seed_raw = second_cycles.floor() * 0.618034 + 0.5;
    let second_seed = second_seed_raw - second_seed_raw.floor();
    for (index, wave) in LONG_WAVES.iter().enumerate() {
        let own_x = wave[0];
        let own_z = wave[1];
        let k = wave[2];
        let own_speed = wave[3];
        let length = (own_x * own_x + own_z * own_z).sqrt();
        let along = own_x / length;
        let across = own_z / length;
        let amplitude = (strength * 0.05) / k;
        if !moving {
            height += amplitude * (k * (along * x + across * z) - own_speed * t).sin();
            continue;
        }
        let dx = cx * along - cz * across;
        let dz = cz * along + cx * across;
        let run = k * speed * (dx * cx + dz * cz);
        let base = k * (dx * x + dz * z);
        let turn = 2.0 * std::f64::consts::PI * (index as f64 + 1.0);
        let first = base - run * first_time + first_seed * turn;
        let second = base - run * second_time + second_seed * turn;
        height += amplitude * (first_weight * first.sin() + second_weight * second.sin());
    }
    height
}

/// How far the air lifts the surface at the place `[x, z]`, as a factor of the water's wind lift.
/// `air` is the air's velocity across the surface in meters a second.
pub fn wind_lift(place: [f64; 2], t: f64, air: [f64; 2]) -> f64 {
    let [x, z] = place;
    let along = air[0] * 0.919 + air[1] * 0.394;
    let speed = (air[0] * air[0] + air[1] * air[1]).sqrt();
    speed * ((x * 0.7 + z * 0.3) * 0.5 + t * 2.0 + along).sin()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_surface_without_strength_keeps_its_level() {
        assert_eq!(height([1.0, 2.0], 3.0, 5.0, 0.0, [0.4, 0.0]), 5.0);
    }

    #[test]
    fn still_air_lifts_nothing_and_wind_lifts_by_its_speed_at_most() {
        assert_eq!(wind_lift([1.0, 2.0], 3.0, [0.0, 0.0]), 0.0);
        let most = (0..100)
            .map(|k| wind_lift([f64::from(k), 0.0], 1.0, [3.0, 4.0]).abs())
            .fold(0.0, f64::max);
        assert!(most > 4.5 && most <= 5.0);
    }

    #[test]
    fn a_current_carries_the_waves_without_a_jump_at_the_end_of_a_cycle() {
        let at = |t: f64| height([3.0, 1.0], t, 0.0, 1.0, [0.5, 0.2]);
        for turn in 1..8 {
            let t = f64::from(turn) * CARRY_CYCLE / 2.0;
            assert!((at(t - 1e-7) - at(t + 1e-7)).abs() < 1e-6);
        }
        assert!((at(0.3) - at(0.9)).abs() > 1e-4);
    }
}
