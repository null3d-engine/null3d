//! The wind bend that moves a piece far from the camera. The add-on's vertex function holds the same
//! formula, so a piece that passes between the bend and the solver keeps its shape.

/// The fixed steps in a second.
pub const RATE: f32 = 30.0;
/// The phase wraps where every ripple has turned a whole number of times.
pub const PHASE_WRAP: f32 = 20.0 * std::f32::consts::PI;
/// The air's speed at which the ripples reach half their height, in meters a second.
const RIPPLE_HALF: f32 = 6.0;
/// The turns of the ripples for each length of cloth that the air passes.
const RIPPLE_TURNS: f32 = 0.45;

/// The state of the air at a piece, in the piece's own space.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Sway {
    pub x: f32,
    pub z: f32,
    pub phase: f32,
    pub speed: f32,
}

/// The numbers of a shape that the bend reads.
#[derive(Clone, Copy, Debug, Default)]
pub struct Waves {
    pub flies: bool,
    pub length: f32,
    pub ripple: f32,
    pub across: f32,
    pub along: f32,
}

/// How far the ripples' phase turns in a second.
pub fn ripple_rate(speed: f32, length: f32) -> f32 {
    std::f32::consts::TAU * RIPPLE_TURNS * speed / length
}

/// The offset of a thing that hangs `r` meters below a hinge that leans by `x` and `z`.
fn swing(x: f32, z: f32, r: f32) -> [f32; 3] {
    let up = 1.0 - (1.0 - (x * x + z * z).min(1.0)).sqrt();
    [x * r, up * r, z * r]
}

/// How fast a bent piece moves at most, in meters a second. `before` is its lean at the step before,
/// and `arm` is the longest way from a hinge to a point.
pub fn fastest(waves: &Waves, sway: &Sway, before: [f32; 2], arm: f32) -> f32 {
    let (now, was) = (swing(sway.x, sway.z, arm), swing(before[0], before[1], arm));
    let swung = (0..3).map(|k| (now[k] - was[k]).powi(2)).sum::<f32>();
    let height = waves.length * waves.ripple * sway.speed / (sway.speed + RIPPLE_HALF);
    // The bend's two ripples together move no faster than this share of one with the whole height.
    let ripples = 1.25 * height * ripple_rate(sway.speed, waves.length);
    swung.sqrt() * RATE + ripples
}

/// The offset of a point of cloth from its place at rest, in the piece's own space.
pub fn bend(waves: &Waves, sway: &Sway, at: [f32; 4]) -> [f32; 3] {
    let [a, d, g, r] = at;
    let height = r * waves.length * waves.ripple * sway.speed / (sway.speed + RIPPLE_HALF);
    if waves.flies {
        let e2 = (sway.x * sway.x + sway.z * sway.z).min(1.0);
        let e = e2.sqrt().max(0.05);
        let turn = sway.phase - a * waves.along;
        let wave = height
            * (0.7 * (turn + d * waves.across).sin()
                + 0.3 * (1.7 * turn - d * 1.6 * waves.across).sin());
        return [
            a * (sway.x - 1.0) - sway.z / e * wave,
            -a * (1.0 - e2).sqrt(),
            a * sway.z + sway.x / e * wave,
        ];
    }
    let hang = swing(sway.x, sway.z, d);
    let rope = swing(0.8 * sway.x, 0.8 * sway.z, g);
    let turn = sway.phase - d * waves.along;
    let wave = height
        * (0.65 * (turn + a * waves.across).sin()
            + 0.35 * (1.7 * turn - a * 1.9 * waves.across).sin());
    [
        hang[0] + rope[0],
        hang[1] + rope[1],
        hang[2] + rope[2] + wave,
    ]
}
