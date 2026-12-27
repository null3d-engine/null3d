//! The small vectors, turns and random numbers that the leaves use.

pub type V3 = [f32; 3];
pub type Quat = [f32; 4];

pub fn dot(a: V3, b: V3) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn unit(a: V3) -> V3 {
    let l = dot(a, a).sqrt();
    if l > 1e-9 {
        [a[0] / l, a[1] / l, a[2] / l]
    } else {
        [0.0, 1.0, 0.0]
    }
}

/// The turn `a` after the turn `b`.
pub fn compose(a: Quat, b: Quat) -> Quat {
    [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ]
}

/// The vector that the turn `q` takes to `v`.
pub fn turned_back(q: Quat, v: V3) -> V3 {
    let [x, y, z, w] = q;
    let along = 2.0 * dot([x, y, z], v);
    let keeps = 2.0 * w * w - 1.0;
    let side = [
        y * v[2] - z * v[1],
        z * v[0] - x * v[2],
        x * v[1] - y * v[0],
    ];
    let axis = [x, y, z];
    std::array::from_fn(|c| along * axis[c] + keeps * v[c] - 2.0 * w * side[c])
}

/// The turn by `angle` radians about a unit axis.
pub fn about(axis: V3, angle: f32) -> Quat {
    let (s, c) = (angle * 0.5).sin_cos();
    [axis[0] * s, axis[1] * s, axis[2] * s, c]
}

/// The shortest turn that takes the up axis to the unit vector `n`.
pub fn up_to(n: V3) -> Quat {
    unit_turn([n[2], 0.0, -n[0], 1.0 + n[1].max(-0.999)])
}

pub fn unit_turn(q: Quat) -> Quat {
    let l = q.iter().map(|c| c * c).sum::<f32>().sqrt();
    if l > 1e-9 {
        q.map(|c| c / l)
    } else {
        [0.0, 0.0, 0.0, 1.0]
    }
}

/// The turn a share of the way from `a` to `b`, the short way round.
pub fn turn_between(a: Quat, b: Quat, share: f32) -> Quat {
    let same = a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>() >= 0.0;
    let sign = if same { 1.0 } else { -1.0 };
    unit_turn(std::array::from_fn(|c| a[c] + (b[c] * sign - a[c]) * share))
}

/// A random number from 0 up to 1 for three whole numbers.
pub fn random(seed: u32, a: u32, b: u32) -> f32 {
    let mut h = seed ^ a.wrapping_mul(0x9E37_79B9) ^ b.wrapping_mul(0x85EB_CA6B);
    h ^= h >> 16;
    h = h.wrapping_mul(0x7FEB_352D);
    h ^= h >> 15;
    h = h.wrapping_mul(0x846C_A68B);
    h ^= h >> 16;
    (h >> 8) as f32 / 16_777_216.0
}
