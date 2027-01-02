//! Whether a camera can see the surfaces that show a mirror.
//!
//! A mirror view draws the scene a second time, for surfaces that may cover nothing of the screen:
//! they lie outside the view, or behind a hill. A reflection pass that names its surfaces, as boxes
//! in the world, draws only in frames whose cameras can see one of them. The test runs on the CPU
//! before the frame culls, with the matrices that the frame draws with. So its answer is the
//! frame's own: the first frame that shows a surface draws its mirror, also after a camera cut, and
//! no frame waits for the GPU. A frame that skips the mirror records none of its work: no culling,
//! no levels, no clouds and no draws.
//!
//! The test may call a hidden surface seen, and never calls one hidden that shows. A box is out of
//! sight when no part of its six faces lies inside the view ([`in_view`]). The boxes that are in the
//! view may still stand behind the ground ([`Ground::hides`]).
//!
//! The ground comes from a height field as the lowest height of each cell, and of each square of
//! four cells of the level before. The test cuts the ground round the camera into sectors, and walks
//! each sector that the view shows outward in rings. The lowest ground of a ring gives a slope under
//! which every ray of the sector meets the ground. The surfaces stay hidden while their highest
//! place in each ring lies under that slope, or outside the view's own slopes. The walk stops after
//! [`MOST_RINGS`] rings, and the mirror then draws, so no view costs the frame more CPU time.

use std::collections::TryReserveError;

use crate::camera::Mat4;
use crate::view::{MAX_VIEWS, ViewId};

/// The most boxes that one mirror's surfaces take. More of them grow the last one.
pub const MOST_BOXES: usize = 64;
/// The most cells along each side of a ground's finest level.
pub const MOST_CELLS: u32 = 512;
/// The share of the view's width and height that the test adds at each side, which holds the
/// jitter of temporal anti-aliasing.
const ROOM: f64 = 0.01;
/// The sectors of the ground round the camera, and the width of one, in radians.
const SECTORS: usize = 360;
const SECTOR: f64 = std::f64::consts::TAU / SECTORS as f64;
/// How far a ring reaches out, as a share of its distance, and at least in meters. It is also no
/// thinner than one of the ground's finest drawn cells, as thinner ones find little more.
const RING: f64 = 0.03;
const LEAST_RING: f64 = 1.0;
/// The rings that one test walks at most, over all its sectors. A view that needs more, as one from
/// a wide bowl with a far rim, counts as one that sees the surfaces.
const MOST_RINGS: u32 = 12_288;
/// The cells each way of a level that one look at the ground reads at most.
const LOOK: usize = 4;
/// The coarse cells beside a place that shape its drawn height: a block of the ground moves toward
/// the surface of the next coarser one, whose cells are twice as wide.
const CELLS: f64 = 2.0;

/// A box in the world that holds a surface which shows a mirror.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SurfaceBox {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

impl SurfaceBox {
    /// The box round this one and `other`.
    fn with(self, other: Self) -> Self {
        Self {
            min: std::array::from_fn(|k| self.min[k].min(other.min[k])),
            max: std::array::from_fn(|k| self.max[k].max(other.max[k])),
        }
    }
}

/// A camera that looks at the surfaces: its place from the world's origin, the matrix from places
/// relative to it into clip space, with depth 1 at the near plane, and its near plane's distance.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Looker<'a> {
    pub(crate) eye: [f64; 3],
    pub(crate) view_proj: &'a Mat4,
    pub(crate) near: f64,
}

impl Looker<'_> {
    /// Row `row` of the matrix.
    fn row(&self, row: usize) -> [f64; 4] {
        std::array::from_fn(|k| f64::from(self.view_proj[4 * k + row]))
    }

    /// The view's four sides, then its near plane, each as a plane whose inside is positive.
    fn planes(&self) -> [[f64; 4]; 5] {
        let [x, y, z, w] = [0, 1, 2, 3].map(|row| self.row(row));
        let side = |axis: [f64; 4], sign: f64| {
            std::array::from_fn(|k| (1.0 + 2.0 * ROOM) * w[k] + sign * axis[k])
        };
        let near = std::array::from_fn(|k| w[k] - z[k]);
        [
            side(x, 1.0),
            side(x, -1.0),
            side(y, 1.0),
            side(y, -1.0),
            near,
        ]
    }
}

/// True when some part of `surface` lies in the view of `looker`. The view has no far end, so from a
/// camera inside the box it crosses a face too.
fn in_view(surface: &SurfaceBox, looker: &Looker<'_>) -> bool {
    let planes = looker.planes();
    let corner = |k: usize| -> [f64; 3] {
        std::array::from_fn(|axis| {
            let ends = [surface.min[axis], surface.max[axis]];
            ends[k >> axis & 1] - looker.eye[axis]
        })
    };
    (0..3).any(|axis| {
        // The two faces across `axis`, whose corners go round by the other two axes.
        let (u, v) = (1 << ((axis + 1) % 3), 1 << ((axis + 2) % 3));
        [0, 1 << axis].into_iter().any(|side| {
            let mut face = Face::new([side, side | u, side | u | v, side | v].map(corner));
            planes.iter().all(|plane| face.cut(plane))
        })
    })
}

/// A face of a box, cut by the view's planes. Each of five planes adds one corner at most.
struct Face {
    corners: [[f64; 3]; 9],
    count: usize,
}

impl Face {
    fn new(four: [[f64; 3]; 4]) -> Self {
        let mut corners = [[0.0; 3]; 9];
        corners[..4].copy_from_slice(&four);
        Self { corners, count: 4 }
    }

    /// Keeps the part of the face inside `plane`, and returns whether any is left.
    fn cut(&mut self, plane: &[f64; 4]) -> bool {
        let (old, count) = (self.corners, self.count);
        let inside = |p: &[f64; 3]| plane[0] * p[0] + plane[1] * p[1] + plane[2] * p[2] + plane[3];
        self.count = 0;
        for k in 0..count {
            let (a, b) = (old[k], old[(k + 1) % count]);
            let (from, to) = (inside(&a), inside(&b));
            if from >= 0.0 {
                self.push(a);
            }
            if (from >= 0.0) != (to >= 0.0) {
                let t = from / (from - to);
                self.push(std::array::from_fn(|axis| {
                    a[axis] + t * (b[axis] - a[axis])
                }));
            }
        }
        self.count > 0
    }

    fn push(&mut self, corner: [f64; 3]) {
        // A convex face never needs more, but rounding could add a corner of no size.
        if self.count < self.corners.len() {
            self.corners[self.count] = corner;
            self.count += 1;
        }
    }
}

/// How the ground's mesh draws the heights: which cells it drew when, and how wide they are.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GroundDetail {
    /// The camera's place from the world's origin for which the ground picked its cells.
    pub eye: [f64; 3],
    /// The width of the finest cells, in meters.
    pub finest: f64,
    /// The widest cell at a distance from that place, in meters for each meter of the distance.
    pub per_meter: f64,
}

/// A square piece of ground that hides what is behind it.
#[derive(Clone, Debug, Default)]
pub struct Ground {
    /// The width and depth of the square, in meters. Its middle is the world's origin.
    size: f64,
    /// The cells along each side of the finest level, which halve from level to level.
    side: usize,
    /// The lowest height of each cell, row by row from the least z, the finest level first.
    lows: Vec<f32>,
    /// The first cell of each level in `lows`.
    starts: Vec<usize>,
    /// The highest of all the lowest heights.
    highest: f64,
    /// How the ground draws, or `None` while it does not.
    detail: Option<GroundDetail>,
    /// Each sector's first direction over the ground, and the last one's end, each a little longer
    /// than one meter: the line between two of them touches the circle of one meter, so it bounds
    /// every ray of the sector.
    ways: Vec<[f64; 2]>,
}

impl Ground {
    /// The ground of a square of `size` meters with `side` cells along each side, whose lowest
    /// heights are `cells`, row by row. It hides nothing before it has a [`GroundDetail`].
    #[optimize(size)]
    pub fn new(size: f64, side: u32, cells: &[f32]) -> Result<Option<Self>, TryReserveError> {
        let wide = side as usize;
        if !(size > 0.0 && size.is_finite())
            || !(1..=MOST_CELLS).contains(&side)
            || cells.len() != wide * wide
        {
            return Ok(None);
        }
        let mut ground = Self {
            size,
            side: wide,
            highest: f64::from(cells.iter().copied().fold(f32::NEG_INFINITY, f32::max)),
            ..Self::default()
        };
        // Each level is at most a quarter of the one before, with a row and a column more.
        ground.lows.try_reserve_exact(cells.len() * 3 / 2 + 64)?;
        ground.lows.extend_from_slice(cells);
        ground.starts.push(0);
        let mut wide = wide;
        while wide > 1 {
            let from = ground.lows.len() - wide * wide;
            let half = wide.div_ceil(2);
            for row in 0..half {
                for column in 0..half {
                    let mut low = f32::INFINITY;
                    for z in 2 * row..(2 * row + 2).min(wide) {
                        for x in 2 * column..(2 * column + 2).min(wide) {
                            low = low.min(ground.lows[from + z * wide + x]);
                        }
                    }
                    ground.lows.push(low);
                }
            }
            ground.starts.push(from + wide * wide);
            wide = half;
        }
        ground.ways.extend((0..=SECTORS).map(|k| {
            let (sin, cos) = (k as f64 * SECTOR).sin_cos();
            let long = 1.0 / (0.5 * SECTOR).cos();
            [cos * long, sin * long]
        }));
        Ok(Some(ground))
    }

    /// Sets how the ground draws from now on, or `None` while it does not draw.
    pub fn set_detail(&mut self, detail: Option<GroundDetail>) {
        self.detail = detail.filter(|d| {
            d.eye.iter().all(|v| v.is_finite())
                && d.finest >= 0.0
                && d.finest.is_finite()
                && d.per_meter >= 0.0
        });
    }

    /// The lowest ground of a rectangle, or minus infinity where it leaves the ground's square.
    fn lowest(&self, min: [f64; 2], max: [f64; 2]) -> f64 {
        let per_cell = self.side as f64 / self.size;
        let cell = |at: f64| ((at + self.size / 2.0) * per_cell).floor();
        let [left, top, right, bottom] = [min[0], min[1], max[0], max[1]].map(cell);
        let end = self.side as f64;
        if !(left >= 0.0 && top >= 0.0 && right < end && bottom < end) {
            return f64::NEG_INFINITY;
        }
        let [mut left, mut top, mut right, mut bottom] =
            [left, top, right, bottom].map(|v| v as usize);
        let (mut level, mut wide) = (0, self.side);
        while right - left >= LOOK || bottom - top >= LOOK {
            [left, top, right, bottom] = [left, top, right, bottom].map(|v| v >> 1);
            wide = wide.div_ceil(2);
            level += 1;
        }
        let start = self.starts[level];
        let mut low = f32::INFINITY;
        for z in top..=bottom {
            for &height in &self.lows[start + z * wide + left..=start + z * wide + right] {
                low = low.min(height);
            }
        }
        f64::from(low)
    }

    /// True when the ground hides all of `surface` from `looker`. `last` holds the sector that
    /// showed the surface last, which answers first, as most frames see what the frame before saw.
    pub(crate) fn hides(&self, surface: &SurfaceBox, looker: &Looker<'_>, last: &mut u16) -> bool {
        let Some(detail) = &self.detail else {
            return false;
        };
        let planes = looker.planes();
        // Only a perspective view starts at the camera, where each of its sides passes through.
        let through = |p: &[f64; 4]| p[3].abs() <= 1e-6 * (p[0].abs() + p[1].abs() + p[2].abs());
        if !planes[..4].iter().all(through) {
            return false;
        }
        // The near plane cuts away the ground up to its corners.
        let [x, y, w] = [0, 1, 3].map(|row| looker.row(row));
        let length = |v: [f64; 4]| (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
        let wide = length(w) / length(x);
        let high = length(w) / length(y);
        let clip = looker.near.max(0.0) * (1.0 + wide * wide + high * high).sqrt();
        let eye = looker.eye;
        // From a place under a wave, or so close over one that the near plane reaches it, nothing
        // hides the surface for certain. From under the ground neither: the walk takes the ground to
        // rise from below the eye, and ground of a page's own may draw no lower side, as the terrain
        // add-on's does. From just inside a slope of such one-sided ground, over the lowest height of
        // its cell, a camera looks out unhindered, and the test does not know it. That picture shows
        // the inside of the ground with any mirror.
        let over = eye[1] - clip > surface.max[1];
        if !over || eye[1] <= self.lowest([eye[0], eye[2]], [eye[0], eye[2]]) {
            return false;
        }
        let far = (0..4)
            .map(|k| {
                let x = [surface.min[0], surface.max[0]][k & 1] - eye[0];
                let z = [surface.min[2], surface.max[2]][k >> 1] - eye[2];
                x.hypot(z)
            })
            .fold(0.0, f64::max);
        // The cells grow with the distance from the place that picked them, which the camera may
        // have left since, and from which the ground lies lower or higher.
        let moved = (0..3)
            .map(|k| (eye[k] - detail.eye[k]).powi(2))
            .sum::<f64>()
            .sqrt();
        let rise = (eye[1] - surface.min[1])
            .abs()
            .max((self.highest - eye[1]).abs());
        let walk = Walk {
            ground: self,
            surface,
            sides: [planes[0], planes[1], planes[2], planes[3]],
            eye,
            clip,
            far,
            cells: detail.finest,
            per_meter: detail.per_meter,
            before: moved + rise,
        };
        let first = i32::from(*last);
        let mut rings = MOST_RINGS;
        for step in 0..SECTORS as i32 {
            let side = if step & 1 == 1 {
                (step + 1) >> 1
            } else {
                -(step >> 1)
            };
            let sector = (first + side).rem_euclid(SECTORS as i32) as usize;
            if walk.shows(sector, &mut rings) {
                *last = sector as u16;
                return false;
            }
        }
        true
    }
}

/// One look over the ground from a camera.
struct Walk<'a> {
    ground: &'a Ground,
    surface: &'a SurfaceBox,
    sides: [[f64; 4]; 4],
    eye: [f64; 3],
    /// The distance up to which the near plane may cut the ground away.
    clip: f64,
    /// The distance of the surface's farthest corner over the ground.
    far: f64,
    /// The ground's finest cells, and how they grow for each meter past `before`.
    cells: f64,
    per_meter: f64,
    before: f64,
}

impl Walk<'_> {
    /// The least and the greatest slope that the view shows between two directions over the ground,
    /// or `None` where it shows none.
    fn slopes(&self, from: [f64; 2], to: [f64; 2]) -> Option<(f64, f64)> {
        let (mut least, mut most) = (f64::NEG_INFINITY, f64::INFINITY);
        for side in &self.sides {
            // The most that the side's normal gives along the ground, between the two directions or at
            // one of them. A side that faces away from both gives up to one part in 26,000 more
            // than this, which the view's room ([`ROOM`]) holds many times over.
            let along = |way: [f64; 2]| side[0] * way[0] + side[2] * way[1];
            let ground = along(from).max(along(to));
            // The side lets a slope through where its normal and the ray point the same way.
            let up = side[1];
            if up.abs() <= 1e-9 * side[0].hypot(side[2]) {
                if ground < 0.0 {
                    return None;
                }
            } else if up > 0.0 {
                least = least.max(-ground / up);
            } else {
                most = most.min(ground / -up);
            }
        }
        (least <= most).then_some((least, most))
    }

    /// True when the surface may show in sector `sector`, or when the walk ends before it can tell:
    /// `rings` holds the rings that are left to it.
    fn shows(&self, sector: usize, rings: &mut u32) -> bool {
        let (from, to) = (self.ground.ways[sector], self.ground.ways[sector + 1]);
        let Some((least, most)) = self.slopes(from, to) else {
            return false;
        };
        let (top, bottom) = (
            self.surface.max[1] - self.eye[1],
            self.surface.min[1] - self.eye[1],
        );
        // A ray that starts under this slope meets the ground.
        let mut stopped = f64::NEG_INFINITY;
        let mut near = 0.0;
        let least_ring = self.cells.max(LEAST_RING);
        while near <= self.far {
            let far = near + (near * RING).max(least_ring);
            // Past here the surface stands over the view's upper edge or behind the ground, and
            // further out it only rises toward the eye's own height.
            if bottom > most * near || stopped >= most || top <= stopped * self.far {
                return false;
            }
            if *rings == 0 {
                return true;
            }
            *rings -= 1;
            let ends = [near * from[0], far * from[0], near * to[0], far * to[0]];
            let (left, right) = bounds(ends);
            let ends = [near * from[1], far * from[1], near * to[1], far * to[1]];
            let (back, front) = bounds(ends);
            let ring = |room: f64| {
                let [x, _, z] = self.eye;
                (
                    [x + left - room, z + back - room],
                    [x + right + room, z + front + room],
                )
            };
            let grown = CELLS * self.cells.max((far + self.before) * self.per_meter);
            let (min, max) = ring(grown);
            let low = self.ground.lowest(min, max) - self.eye[1];
            let (min, max) = ring(0.0);
            let holds = min[0] <= self.surface.max[0]
                && self.surface.min[0] <= max[0]
                && min[1] <= self.surface.max[2]
                && self.surface.min[2] <= max[1];
            // The surface's highest place in the ring has the ring's greatest slope at its far end.
            if holds && low < top && top > stopped * far && top >= least * far {
                return true;
            }
            // Every ray that starts under the ground's slope meets it in the ring: at the far end
            // where the ground lies lower than the eye, and at the near end where it lies higher.
            if low > f64::NEG_INFINITY && near >= self.clip && near > 0.0 {
                stopped = stopped.max(low / if low > 0.0 { near } else { far });
            }
            near = far;
        }
        false
    }
}

/// The least and the greatest of four numbers.
fn bounds(ends: [f64; 4]) -> (f64, f64) {
    ends.into_iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), v| {
            (low.min(v), high.max(v))
        })
}

/// The surfaces that show each mirror, and the ground that may hide them.
#[derive(Clone, Debug, Default)]
pub(crate) struct Sight {
    /// The boxes of every mirror that names its surfaces, by its view's place.
    boxes: Vec<(u8, SurfaceBox)>,
    /// The views that name their surfaces, one bit for each place.
    named: u32,
    ground: Option<Ground>,
    /// The sector that showed a mirror's surfaces last, by the view's place.
    last: [u16; MAX_VIEWS],
}

impl Sight {
    /// Names the surfaces that show `view`, or no surface at all, for none. Allocates only when the
    /// mirrors name more surfaces than ever before.
    pub(crate) fn set_surfaces(
        &mut self,
        view: ViewId,
        surfaces: impl ExactSizeIterator<Item = SurfaceBox>,
    ) -> Result<(), TryReserveError> {
        let place = view.index() as u8;
        self.boxes.retain(|(of, _)| *of != place);
        // Until all of them are in, the view draws whatever the cameras see.
        self.named &= !(1 << place);
        self.boxes.try_reserve(surfaces.len().min(MOST_BOXES))?;
        for (k, surface) in surfaces.enumerate() {
            match self.boxes.last_mut() {
                Some((_, last)) if k >= MOST_BOXES => *last = last.with(surface),
                _ => self.boxes.push((place, surface)),
            }
        }
        self.named |= 1 << place;
        Ok(())
    }

    /// Lets any surface show `view`, which then draws whatever the cameras see.
    pub(crate) fn clear_surfaces(&mut self, view: ViewId) {
        let place = view.index() as u8;
        self.boxes.retain(|(of, _)| *of != place);
        self.named &= !(1 << place);
    }

    /// The views that name their surfaces, one bit for each place.
    pub(crate) fn named(&self) -> u32 {
        self.named
    }

    pub(crate) fn set_ground(&mut self, ground: Option<Ground>) {
        self.ground = ground;
    }

    pub(crate) fn ground_mut(&mut self) -> Option<&mut Ground> {
        self.ground.as_mut()
    }

    /// True when `looker` may see a surface that shows the mirror at `place`. The ground counts
    /// where the camera `sees_ground`.
    pub(crate) fn sees(&mut self, place: usize, looker: &Looker<'_>, sees_ground: bool) -> bool {
        let shown = self
            .boxes
            .iter()
            .filter(|(of, surface)| usize::from(*of) == place && in_view(surface, looker))
            .map(|&(_, surface)| surface)
            .reduce(SurfaceBox::with);
        let Some(shown) = shown else {
            return false;
        };
        let ground = self.ground.as_ref().filter(|_| sees_ground);
        !ground.is_some_and(|ground| ground.hides(&shown, looker, &mut self.last[place]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::{Affine, Lens, Orthographic, Perspective, multiply, view_matrix};

    const ASPECT: f32 = 16.0 / 9.0;

    /// A small generator of numbers from 0 to 1, the same in each run.
    struct Numbers(u32);

    impl Numbers {
        fn next(&mut self) -> f64 {
            self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            f64::from(self.0 >> 8) / f64::from(1 << 24)
        }

        fn within(&mut self, low: f64, high: f64) -> f64 {
            low + (high - low) * self.next()
        }
    }

    fn lens() -> Lens {
        Lens::Perspective(Perspective {
            fov_degrees: 50.0,
            near: 0.1,
            far: 5000.0,
            shift: [0.0; 2],
        })
    }

    /// The matrix of a camera that turns `yaw` about the world's up, then looks `pitch` up.
    fn matrix(lens: &Lens, yaw: f64, pitch: f64) -> Mat4 {
        let ((sy, cy), (sp, cp)) = (yaw.sin_cos(), pitch.sin_cos());
        let world: Affine = [
            cy,
            sy * sp,
            sy * cp,
            0.0,
            0.0,
            cp,
            -sp,
            0.0,
            -sy,
            cy * sp,
            cy * cp,
            0.0,
        ]
        .map(|v| v as f32);
        multiply(&lens.projection(ASPECT), &view_matrix(&world))
    }

    fn looker(eye: [f64; 3], view_proj: &Mat4) -> Looker<'_> {
        Looker {
            eye,
            view_proj,
            near: 0.1,
        }
    }

    /// True when the view shows the place `at`.
    fn shows(at: [f64; 3], looker: &Looker<'_>) -> bool {
        let p: [f64; 3] = std::array::from_fn(|k| at[k] - looker.eye[k]);
        let [x, y, z, w] = [0, 1, 2, 3].map(|row| {
            let r = looker.row(row);
            r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + r[3]
        });
        w > 0.0 && x.abs() <= w && y.abs() <= w && z >= 0.0 && z <= w
    }

    /// The waves of a sea at height 0 that reaches far past any ground.
    const SEA: SurfaceBox = SurfaceBox {
        min: [-1e6, -1.0, -1e6],
        max: [1e6, 1.0, 1e6],
    };

    #[test]
    fn a_box_in_the_view_counts_and_one_outside_it_does_not() {
        let mut n = Numbers(7);
        let (mut seen, mut unseen) = (0, 0);
        for flat in [false, true] {
            let lens = if flat {
                Lens::Orthographic(Orthographic {
                    height: 60.0,
                    width: None,
                    center: [0.0; 2],
                    near: 0.1,
                    far: 500.0,
                    shift: [0.0; 2],
                })
            } else {
                lens()
            };
            for _ in 0..3000 {
                let low = [
                    n.within(-60.0, 60.0),
                    n.within(-3.0, 0.0),
                    n.within(-60.0, 60.0),
                ];
                let size = [n.within(0.5, 30.0), n.within(0.0, 1.0), n.within(0.5, 30.0)];
                let surface = SurfaceBox {
                    min: low,
                    max: std::array::from_fn(|k| low[k] + size[k]),
                };
                let eye = [0.0, n.within(-1.0, 20.0), 0.0];
                let view_proj = matrix(&lens, n.within(-3.2, 3.2), n.within(-1.4, 0.8));
                let looker = looker(eye, &view_proj);
                let points = (0..200).any(|_| {
                    let at = std::array::from_fn(|k| n.within(surface.min[k], surface.max[k]));
                    shows(at, &looker)
                });
                let answer = in_view(&surface, &looker);
                assert!(answer || !points, "{surface:?} from {eye:?}");
                if points {
                    seen += 1;
                } else if !answer {
                    unseen += 1;
                }
            }
        }
        assert!(seen > 1000 && unseen > 2000, "{seen} {unseen}");
    }

    #[test]
    fn a_wide_sea_behind_a_camera_that_looks_up_is_out_of_its_view() {
        // No single side of the view has all of the box outside, so a test of the box's corners
        // against each side would call the sea seen.
        for (pitch, seen) in [(0.0, true), (0.4, true), (0.6, false), (1.2, false)] {
            let view_proj = matrix(&lens(), 0.3, pitch);
            let looker = looker([20.0, 30.0, 5.0], &view_proj);
            assert_eq!(in_view(&SEA, &looker), seen, "{pitch}");
        }
    }

    #[test]
    fn a_camera_in_the_water_sees_it() {
        for pitch in [-1.5, -0.4, 0.0, 0.4, 1.5] {
            let view_proj = matrix(&lens(), 0.7, pitch);
            assert!(in_view(&SEA, &looker([0.0, 0.5, 0.0], &view_proj)));
        }
    }

    #[test]
    fn a_box_behind_a_camera_whose_rays_are_parallel_is_out_of_its_view() {
        let flat = Lens::Orthographic(Orthographic {
            height: 10.0,
            width: None,
            center: [0.0; 2],
            near: 0.1,
            far: 500.0,
            shift: [0.0; 2],
        });
        let view_proj = matrix(&flat, 0.0, 0.0);
        let looker = looker([0.0; 3], &view_proj);
        for (z, seen) in [(-20.0, true), (20.0, false)] {
            let surface = SurfaceBox {
                min: [-1.0, -1.0, z - 1.0],
                max: [1.0, 1.0, z + 1.0],
            };
            assert_eq!(in_view(&surface, &looker), seen, "{z}");
        }
    }

    #[test]
    fn water_at_the_edge_of_the_view_shows() {
        // Low ground everywhere, which hides nothing.
        let ground = ground(|_, _| -20.0).1;
        // The view reaches about 39.7 degrees to each side.
        for (k, side) in (0..40).flat_map(|k| [(k, -1.0), (k, 1.0)]) {
            let yaw = f64::from(k) * 0.0023;
            let view_proj = matrix(&lens(), yaw, 0.0);
            let looker = looker([0.0, 10.0, 0.0], &view_proj);
            let way = yaw + side * 39.3_f64.to_radians();
            let (x, z) = (-60.0 * way.sin(), -60.0 * way.cos());
            let pond = SurfaceBox {
                min: [x - 0.2, 0.0, z - 0.2],
                max: [x + 0.2, 0.1, z + 0.2],
            };
            assert!(in_view(&pond, &looker), "{yaw} {side}");
            assert!(!ground.hides(&pond, &looker, &mut 0), "{yaw} {side}");
        }
    }

    #[test]
    fn ground_that_the_near_plane_may_cut_away_hides_nothing() {
        let ground = ridge(600.0, 5.0);
        for (near, hidden) in [(0.1, true), (200.0, false)] {
            let lens = Lens::Perspective(Perspective {
                fov_degrees: 50.0,
                near,
                far: 5000.0,
                shift: [0.0; 2],
            });
            let view_proj = matrix(&lens, 0.0, 0.0);
            let looker = Looker {
                near: f64::from(near),
                ..looker([0.0, 400.0, 0.0], &view_proj)
            };
            assert_eq!(ground.hides(&SEA, &looker, &mut 0), hidden, "{near}");
        }
    }

    /// The samples along each side of the tests' ground, and the ground's size.
    const SAMPLES: usize = 129;
    const SIZE: f64 = 512.0;

    /// A ground of hills round a bay, whose heights `height` gives, as its samples and as the ground
    /// that hides.
    fn ground(height: impl Fn(f64, f64) -> f64) -> (Vec<f32>, Ground) {
        let step = SIZE / (SAMPLES - 1) as f64;
        let place = |k: usize| k as f64 * step - SIZE / 2.0;
        let samples: Vec<f32> = (0..SAMPLES * SAMPLES)
            .map(|k| height(place(k % SAMPLES), place(k / SAMPLES)) as f32)
            .collect();
        let side = SAMPLES - 1;
        let cells: Vec<f32> = (0..side * side)
            .map(|k| {
                let at = k / side * SAMPLES + k % side;
                [at, at + 1, at + SAMPLES, at + SAMPLES + 1]
                    .map(|k| samples[k])
                    .into_iter()
                    .fold(f32::INFINITY, f32::min)
            })
            .collect();
        let mut ground = Ground::new(SIZE, side as u32, &cells).unwrap().unwrap();
        ground.set_detail(Some(DETAIL));
        (samples, ground)
    }

    const DETAIL: GroundDetail = GroundDetail {
        eye: [0.0; 3],
        finest: 4.0,
        per_meter: 0.0,
    };

    /// The ground's height at a place, or a depth without end outside its square.
    fn height_at(samples: &[f32], x: f64, z: f64) -> f64 {
        let at = [x, z].map(|v| (v + SIZE / 2.0) / SIZE * (SAMPLES - 1) as f64);
        if at.iter().any(|&v| v < 0.0 || v >= (SAMPLES - 1) as f64) {
            return -1e9;
        }
        let [column, row] = at.map(|v| v as usize);
        let [u, v] = at.map(f64::fract);
        let height = |c: usize, r: usize| f64::from(samples[r * SAMPLES + c]);
        let across = |r: usize| height(column, r) * (1.0 - u) + height(column + 1, r) * u;
        across(row) * (1.0 - v) + across(row + 1) * v
    }

    /// True when a ray from the eye to `at` meets no ground on its way.
    fn free(samples: &[f32], eye: [f64; 3], at: [f64; 3]) -> bool {
        (1..400).all(|k| {
            let t = f64::from(k) / 400.0;
            let p: [f64; 3] = std::array::from_fn(|k| eye[k] + t * (at[k] - eye[k]));
            p[1] > height_at(samples, p[0], p[2])
        })
    }

    #[test]
    fn the_ground_never_hides_a_sea_that_shows() {
        let mut n = Numbers(11);
        let (mut hidden, mut shown) = (0, 0);
        for round in 0..8 {
            let phase = n.within(0.0, 6.0);
            let (samples, ground) = ground(|x, z| {
                let hills = 30.0 * (x / 41.0 + phase).sin() * (z / 37.0).cos();
                hills + 26.0 - 40.0 * (x.hypot(z) / 256.0).powi(4)
            });
            let mut last = 0;
            for _ in 0..500 {
                let (x, z) = (n.within(-200.0, 200.0), n.within(-200.0, 200.0));
                let floor = height_at(&samples, x, z).max(1.2);
                let eye = [x, floor + n.within(0.2, 12.0), z];
                let view_proj = matrix(&lens(), n.within(-3.2, 3.2), n.within(-0.6, 0.4));
                let looker = looker(eye, &view_proj);
                let sees = (0..600).any(|_| {
                    // Places that the view shows, over the sea and over the ground's own square.
                    let (way, turn) = (n.within(0.0, 1.0).powi(2) * 600.0, n.within(0.0, 6.3));
                    let at = [
                        x + way * turn.cos(),
                        n.within(-1.0, 1.0),
                        z + way * turn.sin(),
                    ];
                    shows(at, &looker)
                        && height_at(&samples, at[0], at[2]) < at[1]
                        && free(&samples, eye, at)
                });
                let hides = ground.hides(&SEA, &looker, &mut last);
                assert!(!(hides && sees), "round {round}: {eye:?}");
                hidden += u32::from(hides);
                shown += u32::from(sees);
            }
        }
        assert!(
            hidden > 200 && shown > 200,
            "{hidden} hidden, {shown} shown"
        );
    }

    #[test]
    fn the_two_ends_of_a_sector_bound_all_its_rays() {
        let ground = ground(|_, _| 0.0).1;
        for sector in 0..SECTORS {
            let [from, to] = [ground.ways[sector], ground.ways[sector + 1]];
            let middle = (sector as f64 + 0.5) * SECTOR;
            // How far a place reaches out along the middle of the sector: the line between the two
            // ends has one distance there.
            let out = |[x, z]: [f64; 2]| x * middle.cos() + z * middle.sin();
            assert!((out(from) - out(to)).abs() < 1e-12);
            for k in 0..=8 {
                let way = (sector as f64 + f64::from(k) / 8.0) * SECTOR;
                let ray = [way.cos(), way.sin()];
                assert!(out(ray) <= out(from) + 1e-12, "sector {sector}, {k}");
            }
        }
    }

    #[test]
    fn a_sector_shows_every_slope_that_a_ray_inside_it_shows() {
        let (_, ground) = ground(|_, _| 0.0);
        let mut numbers = Numbers(17);
        let mut rays = 0;
        for _ in 0..40 {
            let (yaw, pitch) = (numbers.within(-3.1, 3.1), numbers.within(-1.2, 1.2));
            let view_proj = matrix(&lens(), yaw, pitch);
            let looker = looker([0.0, 10.0, 0.0], &view_proj);
            let planes = looker.planes();
            let walk = Walk {
                ground: &ground,
                surface: &SEA,
                sides: [planes[0], planes[1], planes[2], planes[3]],
                eye: looker.eye,
                clip: 0.0,
                far: 0.0,
                cells: 1.0,
                per_meter: 0.0,
                before: 0.0,
            };
            for sector in 0..SECTORS {
                let whole = walk.slopes(ground.ways[sector], ground.ways[sector + 1]);
                for k in 0..=4 {
                    let way = (sector as f64 + f64::from(k) / 4.0) * SECTOR;
                    let ray = [way.cos(), way.sin()];
                    let Some((least, most)) = walk.slopes(ray, ray) else {
                        continue;
                    };
                    rays += 1;
                    let holds = whole.is_some_and(|(low, high)| {
                        low - 1e-3 * (1.0 + low.abs()) <= least
                            && high + 1e-3 * (1.0 + high.abs()) >= most
                    });
                    assert!(
                        holds,
                        "sector {sector}, {k}: {whole:?} of {least} to {most}, turned {yaw}, {pitch}"
                    );
                }
            }
        }
        assert!(rays > 1000, "{rays} rays");
    }

    #[test]
    fn a_walk_that_takes_too_many_rings_ends_and_shows_the_surface() {
        // A wide bowl of flat land, and a camera in its middle, whose walk crosses the land up to the
        // rim in every sector of the view.
        const WIDE: f64 = 4096.0;
        let place = |cell: usize| (cell as f64 + 0.5) / 128.0 * WIDE - WIDE / 2.0;
        let cells: Vec<f32> = (0..128 * 128)
            .map(|k| {
                let far = place(k % 128).hypot(place(k / 128));
                if far > 1200.0 { 60.0 } else { 5.0 }
            })
            .collect();
        let mut bowl = Ground::new(WIDE, 128, &cells).unwrap().unwrap();
        bowl.set_detail(Some(GroundDetail {
            finest: 1.0,
            ..DETAIL
        }));
        for (fov_degrees, hidden) in [(5.0, true), (90.0, false)] {
            let lens = Lens::Perspective(Perspective {
                fov_degrees,
                near: 0.1,
                far: 5000.0,
                shift: [0.0; 2],
            });
            let view_proj = matrix(&lens, 0.0, 0.0);
            let looker = looker([0.0, 10.0, 0.0], &view_proj);
            assert_eq!(bowl.hides(&SEA, &looker, &mut 0), hidden, "{fov_degrees}");
        }
    }

    /// A long ridge across the view of a camera that looks down -z, `high` meters over the sea, with
    /// land of `land` meters before it.
    fn ridge(high: f64, land: f64) -> Ground {
        ground(|_, z| {
            if (-180.0..-100.0).contains(&z) {
                high
            } else if z >= -100.0 {
                land
            } else {
                -20.0
            }
        })
        .1
    }

    #[test]
    fn a_ridge_hides_the_sea_behind_it_until_the_camera_looks_over_it() {
        let view_proj = matrix(&lens(), 0.0, 0.0);
        let hides = |ground: &Ground, height: f64| {
            let looker = looker([0.0, height, 0.0], &view_proj);
            ground.hides(&SEA, &looker, &mut 0)
        };
        let ground = ridge(40.0, 5.0);
        assert!(hides(&ground, 10.0));
        assert!(hides(&ground, 35.0));
        // The land before the ridge fills the view's lower part, and the sky the rest.
        assert!(!hides(&ground, 80.0));
        assert!(!hides(&ridge(8.0, 5.0), 10.0), "a low ridge");
        assert!(!hides(&ridge(40.0, -5.0), 10.0), "water before the ridge");
        // A small lake on the near side shows, and one behind the ridge does not.
        let lake = |z: f64| SurfaceBox {
            min: [-10.0, 6.0, z],
            max: [10.0, 6.5, z + 10.0],
        };
        let looker = looker([0.0, 10.0, 0.0], &view_proj);
        assert!(!ground.hides(&lake(-60.0), &looker, &mut 0));
        assert!(ground.hides(&lake(-200.0), &looker, &mut 0));
    }

    #[test]
    fn only_ground_that_draws_and_a_place_over_the_water_and_the_ground_hide_it() {
        let view_proj = matrix(&lens(), 0.0, 0.0);
        let mut ground = ridge(40.0, 5.0);
        let mut hides = |detail: Option<GroundDetail>, eye: [f64; 3]| {
            ground.set_detail(detail);
            ground.hides(&SEA, &looker(eye, &view_proj), &mut 0)
        };
        let eye = [0.0, 10.0, 0.0];
        assert!(hides(Some(DETAIL), eye));
        assert!(!hides(None, eye), "no ground draws");
        assert!(!hides(Some(DETAIL), [0.0, 4.0, 0.0]), "under the ground");
        // Cells of 60 meters draw the ridge as low as the ground beside it.
        let coarse = |finest: f64, per_meter: f64, eye: [f64; 3]| {
            Some(GroundDetail {
                eye,
                finest,
                per_meter,
            })
        };
        assert!(!hides(coarse(60.0, 0.0, eye), eye));
        assert!(!hides(coarse(4.0, 0.6, eye), eye), "the far cells are wide");
        assert!(hides(coarse(4.0, 0.03, eye), eye));
        // A camera that cut here looks at a ground whose cells were picked for another place.
        assert!(!hides(coarse(4.0, 0.03, [2000.0, 10.0, 0.0]), eye));
        assert!(!hides(coarse(4.0, f64::INFINITY, eye), eye));
        // Land that lies just over the waves hides them, until the near plane reaches a wave.
        let low = |height: f64| {
            let looker = looker([0.0, height, 0.0], &view_proj);
            ridge(40.0, 1.02).hides(&SEA, &looker, &mut 0)
        };
        assert!(low(1.3));
        assert!(!low(1.05), "in reach of a wave");
    }

    #[test]
    fn a_ground_hides_nothing_from_a_view_that_does_not_start_at_the_camera() {
        let flat = Lens::Orthographic(Orthographic {
            height: 10.0,
            width: None,
            center: [0.0; 2],
            near: 0.1,
            far: 5000.0,
            shift: [0.0; 2],
        });
        let view_proj = matrix(&flat, 0.0, 0.0);
        let looker = looker([0.0, 10.0, 0.0], &view_proj);
        assert!(!ridge(40.0, 5.0).hides(&SEA, &looker, &mut 0));
    }

    #[test]
    fn a_ground_takes_a_square_of_cells() {
        assert!(Ground::new(10.0, 2, &[0.0; 3]).unwrap().is_none());
        assert!(Ground::new(0.0, 2, &[0.0; 4]).unwrap().is_none());
        assert!(Ground::new(10.0, 0, &[]).unwrap().is_none());
        // Sides that are no power of two halve upward, and each level keeps the lowest height.
        for side in [1u32, 2, 3, 5, 37, 100] {
            let cells: Vec<f32> = (0..side * side).map(|k| (k * 7919 % 1009) as f32).collect();
            let ground = Ground::new(10.0, side, &cells).unwrap().unwrap();
            let least = cells.iter().copied().fold(f32::INFINITY, f32::min);
            assert_eq!(ground.lowest([-5.0; 2], [4.999; 2]), f64::from(least));
            assert_eq!(ground.lowest([-5.0; 2], [5.001; 2]), f64::NEG_INFINITY);
            let own = ground.lowest([4.999; 2], [4.999; 2]);
            assert_eq!(own, f64::from(*cells.last().unwrap()));
        }
    }

    #[test]
    fn a_mirror_draws_while_a_named_surface_shows() {
        let mut sight = Sight::default();
        let (sea, lake) = (ViewId::from_index(1), ViewId::from_index(2));
        assert_eq!(sight.named(), 0);
        let ahead = |z: f64| SurfaceBox {
            min: [-5.0, 0.0, z],
            max: [5.0, 0.0, z + 5.0],
        };
        sight
            .set_surfaces(sea, [ahead(20.0), ahead(-20.0)].into_iter())
            .unwrap();
        sight.set_surfaces(lake, [ahead(20.0)].into_iter()).unwrap();
        assert_eq!(sight.named(), 0b110);
        let view_proj = matrix(&lens(), 0.0, 0.0);
        let looker = looker([0.0, 3.0, 0.0], &view_proj);
        let sees = |sight: &mut Sight| [1, 2].map(|place| sight.sees(place, &looker, true));
        assert_eq!(sees(&mut sight), [true, false]);
        sight.set_surfaces(sea, [].into_iter()).unwrap();
        assert_eq!(sees(&mut sight), [false, false]);
        assert_eq!(sight.named(), 0b110, "an empty list names no surface");
        sight.clear_surfaces(sea);
        assert_eq!(sight.named(), 0b100);
        // More boxes than a mirror takes grow the last one.
        let mut many = vec![ahead(20.0); MOST_BOXES + 3];
        many.push(ahead(-20.0));
        sight.set_surfaces(lake, many.into_iter()).unwrap();
        assert_eq!(sight.boxes.len(), MOST_BOXES);
        assert_eq!(sees(&mut sight), [false, true]);
    }

    #[test]
    fn the_ground_counts_for_a_camera_that_draws_it() {
        let mut sight = Sight::default();
        sight
            .set_surfaces(ViewId::from_index(1), [SEA].into_iter())
            .unwrap();
        let view_proj = matrix(&lens(), 0.0, 0.0);
        let looker = looker([0.0, 10.0, 0.0], &view_proj);
        assert!(sight.sees(1, &looker, true));
        sight.set_ground(Some(ridge(40.0, 5.0)));
        assert!(!sight.sees(1, &looker, true));
        assert!(sight.sees(1, &looker, false));
    }
}
