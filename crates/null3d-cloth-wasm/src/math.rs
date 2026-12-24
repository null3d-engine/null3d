//! The few vector sums that the solver and the bend share.

pub type V3 = [f32; 3];

pub fn add(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
pub fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
pub fn scale(a: V3, s: f32) -> V3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
pub fn dot(a: V3, b: V3) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
pub fn length(a: V3) -> f32 {
    dot(a, a).sqrt()
}
pub fn mix(a: V3, b: V3, t: f32) -> V3 {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}
/// The unit vector along `a`, or `fallback` where `a` has no length.
pub fn unit(a: V3, fallback: V3) -> V3 {
    let l = length(a);
    if l > 1e-12 {
        scale(a, 1.0 / l)
    } else {
        fallback
    }
}
/// Turns a vector by a unit quaternion.
pub fn turn(q: [f32; 4], v: V3) -> V3 {
    let u = [q[0], q[1], q[2]];
    let t = scale(cross(u, v), 2.0);
    add(add(v, scale(t, q[3])), cross(u, t))
}

/// Where a piece stands: its place, its turn and its scale.
#[derive(Clone, Copy, Debug)]
pub struct Place {
    pub at: V3,
    pub turn: [f32; 4],
    pub scale: V3,
}

impl Place {
    pub fn read(f: &[f32]) -> Place {
        Place {
            at: [f[0], f[1], f[2]],
            turn: [f[3], f[4], f[5], f[6]],
            scale: [f[7], f[8], f[9]],
        }
    }
    pub fn write(&self, f: &mut [f32]) {
        f[..3].copy_from_slice(&self.at);
        f[3..7].copy_from_slice(&self.turn);
        f[7..10].copy_from_slice(&self.scale);
    }
    /// The place a share of the way to another one, and that one itself at the whole way.
    pub fn toward(&self, to: &Place, t: f32) -> Place {
        if t >= 1.0 {
            return *to;
        }
        // Two opposite quaternions are one turn, so the way there is the shorter one.
        let same: f32 = self.turn.iter().zip(to.turn).map(|(a, b)| a * b).sum();
        let side = if same < 0.0 { -1.0 } else { 1.0 };
        let mut turn: [f32; 4] =
            std::array::from_fn(|c| self.turn[c] + (to.turn[c] * side - self.turn[c]) * t);
        let l = turn.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-9);
        turn = turn.map(|x| x / l);
        Place {
            at: mix(self.at, to.at, t),
            turn,
            scale: mix(self.scale, to.scale, t),
        }
    }
    /// The world place of a point in the piece's space.
    pub fn out(&self, p: V3) -> V3 {
        let s = [
            p[0] * self.scale[0],
            p[1] * self.scale[1],
            p[2] * self.scale[2],
        ];
        add(self.at, turn(self.turn, s))
    }
    /// The place in the piece's space of a world point.
    pub fn back(&self, p: V3) -> V3 {
        let v = self.unturn(sub(p, self.at));
        [
            v[0] / self.scale[0],
            v[1] / self.scale[1],
            v[2] / self.scale[2],
        ]
    }
    /// A world direction in the piece's space, without its scale.
    pub fn unturn(&self, v: V3) -> V3 {
        turn(
            [-self.turn[0], -self.turn[1], -self.turn[2], self.turn[3]],
            v,
        )
    }
}
