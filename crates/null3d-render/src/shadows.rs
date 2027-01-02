//! Directional light shadows: the cascades that split the camera's view by distance, each drawn
//! from the light into one layer of the shadow map.
//!
//! # Cascades
//!
//! The camera's view, from its near plane out to the shadow distance, splits into slices along its
//! view axis. A perspective camera's near slices are short and its far slices long, so each slice
//! covers about the same share of the screen: the split distances blend a logarithmic spread with
//! an even one. An orthographic camera's slices are even, as each covers the same width. Each slice
//! is a cascade: an orthographic view along the light's direction whose square box holds the
//! sphere around the slice's eight corners.
//!
//! # Stable cascades
//!
//! A slice's sphere depends only on the lens and the split distances, so a box keeps its size as
//! the camera turns, and so do its texels. The box's center snaps to whole texels of a grid that
//! the world's origin fixes, along the light's axes. As the camera moves, a box then moves in
//! whole texels, every caster covers the same texels, and shadow edges stay still instead of
//! shimmering. The snap works in 64-bit floats from the camera's cell, so it holds far from the
//! origin. Along the light, the center snaps to whole steps of the depth that the map stores, so
//! the steps of 16-bit depth stay fixed in the world too, and each caster's stored depth rounds
//! the same way in every frame.
//!
//! Every matrix takes positions relative to the camera, as every shader works, so cascades keep
//! their precision far from the origin.
//!
//! # Casters in front of a cascade
//!
//! The box reaches toward the light past the slice by a margin, so casters between the light and
//! the slice draw into the cascade. Casters beyond the margin draw too: a cascade's culling has no
//! plane on the light's side, and the depth-only vertex shader flattens such casters onto the
//! box's face toward the light, where they hide everything behind them. The depth range grows with
//! the margin, but receivers sit near depth 0 of reversed depth, where floats are most precise.
//!
//! # Update schedule
//!
//! The nearest cascade draws in every frame. The far cascades draw once every few frames, in turn,
//! and keep their layers of the map in between ([`CascadeSchedule`]). A cascade that skips a
//! frame keeps the box it last drew with, fixed in the world, and its matrix follows the camera
//! from that box. Receivers therefore read each layer with the matrix it was drawn with. A kept box
//! that no longer holds its fresh slice, as after a camera cut, draws out of turn, so no part of
//! the view is left without a cascade.
//!
//! A kept layer holds its casters where they stood when it drew, so a caster that moves leaves its
//! shadow behind. A far cascade therefore adds up the largest move of any caster in its box
//! ([`MovingCasters`]) from frame to frame, and draws out of turn once the sum passes a texel of its
//! layer: a shorter move is one that the layer cannot show. An object that travels counts by the
//! way between its places in two frames, and a plant that sways by the most that its material moves
//! a vertex in a second.
//!
//! Where the quality settings ask for it and the frame builder can, a cascade that draws takes its
//! still casters from a kept map, and draws the moving ones over them ([`crate::still_shadows`]).
//!
//! # Receivers
//!
//! Behind a perspective camera, a receiver finds its cascade by its distance from the camera, which
//! stays the same while the camera turns on the spot, so a point keeps its cascade and its shadow.
//! Behind an orthographic camera it uses its distance along the camera's view. The camera's scaled
//! forward axis gives both from a position relative to the camera. A box that skipped frames may
//! not hold a receiver after the camera turned, and the receiver then takes the next cascade whose
//! box holds it. It moves its point along its normal by [`ShadowSettings::normal_bias`] and toward
//! the light by [`ShadowSettings::bias`], both in meters, up to one texel of its cascade, and both
//! scaled by its angle to the light. Offsets in meters keep their size from one cascade to the next.
//! It then compares its depth with the shadow map's over a square of [`ShadowSettings::filter`]
//! texels on each side.
//! Past the shadow distance, in meters whatever the camera's scale, nothing is shadowed, and
//! shadows fade out over the last tenth of the distance.
//!
//! A point near a perspective view's side lies further from the camera than along its view. So a
//! slice's sphere holds every point of the view whose distance from the camera falls in the slice:
//! it starts along the view where the view's corners reach the slice's start.
//!
//! # Blending between cascades
//!
//! Over a band at the far end of each cascade but the last, a receiver blends its cascade's shadow
//! with the next one's, so no line shows where one cascade hands over to the next. The band is a
//! share of the cascade's length ([`ShadowSettings::blend`]). Each cascade's slice starts at the
//! band of the cascade before it, so its box holds the band's receivers too.

use null3d_core::cells::{CELL_SIZE, CellCoords, CellPosition};
use null3d_core::culling::{Frustum, RowRanges, batch_ranges};
use null3d_core::handle::Handle;
use null3d_core::instances::{BatchTable, InstanceBatch};
use null3d_core::levels::LightLens;
use null3d_core::math::max_axis_scale;
use null3d_core::scene::{NO_PARENT, SceneStorage, flags};
use null3d_core::snapshot::{FrameSnapshot, SCENE_TARGET};
use null3d_core::world::{HIDDEN_RADIUS, WorldArrays};
use null3d_gpu::drawlist::sizes::{SHADOW_SETTINGS_BYTES, SHADOW_UNIFORM_BYTES};
use null3d_gpu::drawlist::{
    DrawList, Op, address, buffer_usage, compare, format, permutation, template,
};

use crate::camera::{Affine, Lens, Mat4, ViewDepth, multiply};
use crate::caster_shapes::{Reshaped, changed_rows};
use crate::frame::{
    LINEAR_LEVEL, NEAREST_TEXELS, NO_MATERIAL, RecordError, UploadArena, clamp_sampler,
};
use crate::frame_data::FrameUniform;
use crate::materials::SwaySpeed;
use crate::pipelines::{DrawKey, PassTargets, PipelineCache};
use crate::still_shadows::{SLACK, StillChanges, StillMaps};
use crate::sun_reach::ShortSearches;
use crate::view::{ViewFrame, ViewId};

/// The most cascades a directional light's shadow map has.
pub const MAX_CASCADES: usize = 4;

/// The longest far cascade update interval, in frames.
pub const MAX_INTERVAL: u32 = 8;

/// How far the split distances lean from an even spread toward a logarithmic one, from 0 to 1: the
/// practical split of Zhang et al. A higher value gives the ground just in front of the camera
/// finer texels, which a camera at eye height needs, and the middle distance coarser ones, where a
/// camera high above the ground sees most of it. The value sits a little past halfway, where
/// three.js's cascaded shadows split: halfway made the shadows at eye height visibly coarse, and
/// this value gives the middle distance most of halfway's texels. The shadows docs page gives the
/// texel sizes behind the choice.
const SPLIT_LAMBDA: f32 = 0.65;

/// The share of each cascade's length over which it blends into the next cascade, by default.
pub const DEFAULT_BLEND: f32 = 0.1;

/// The largest share of a cascade's length that blends into the next cascade.
pub const MAX_BLEND: f32 = 0.5;

/// The steps that a box's radius rounds up to, as a share of the radius: fine enough to waste no
/// texels, and coarse enough that rounding in the camera's scale never changes the radius.
const RADIUS_STEPS: f32 = 1024.0;

/// A directional light's shadow settings, as its options and the quality settings give them.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ShadowSettings {
    /// The cascades, from 1 to [`MAX_CASCADES`].
    pub cascades: u32,
    /// Texels on each side of each cascade's layer of the shadow map.
    pub map_size: u32,
    /// How far each receiver's point moves toward the light before the lookup, in meters, up to one
    /// texel of its cascade.
    pub bias: f32,
    /// How far each receiver's point moves along its normal before the lookup, in meters, up to one
    /// texel of its cascade.
    pub normal_bias: f32,
    /// How much of its shadow the light draws, from 0 for none to 1, the default, for all of it.
    pub intensity: f32,
    /// The distance along the camera's view, in meters, out to which shadows fall, whatever the
    /// camera's scale. The camera's far plane ends them sooner.
    pub distance: f32,
    /// The texels on each side of the square of comparisons that blend into each receiver's
    /// shadow: 3 or 5. A smaller value gives the hardware's blend of the four nearest texels.
    pub filter: u32,
    /// The share of each cascade's length, at its far end, over which receivers blend its shadow
    /// with the next cascade's, from 0 to [`MAX_BLEND`]. 0 hands over at once.
    pub blend: f32,
    /// The light's angular size in radians, as a viewer on the ground sees its disc across. Each
    /// shadow's edge then softens with the gap between the caster and the receiver. 0 keeps the
    /// fixed filter.
    pub angular_size: f32,
    /// The taps of the disc that blends a soft edge, or 0 for the fixed filter at any angular
    /// size.
    pub soft_taps: u32,
    /// The cascades that keep their still casters, one bit each, the nearest in bit 0. The box of
    /// each is wider than its slice's sphere by the share [`SLACK`] of the radius, so it still holds
    /// the view after the camera moved a little.
    pub kept: u32,
}

/// The shadow settings that the quality settings give every light: the filter's size, how often
/// far cascades draw, whether a far cascade draws out of turn to follow a caster, and the band over
/// which one cascade blends into the next.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ShadowQuality {
    /// The texels on each side of the square of comparisons that blend into each receiver's
    /// shadow: 3 or 5, or 1 for the four nearest texels alone.
    pub filter: u32,
    /// Far cascades draw once in this many frames, from 1 to [`MAX_INTERVAL`].
    pub far_interval: u32,
    /// True when a far cascade draws out of turn once a caster in its box may have moved by a
    /// texel since its layer drew, so moving shadows follow their casters. False keeps every far
    /// cascade to its turns, and a moving caster's shadow there stays where the layer last drew it
    /// until the next turn.
    pub follow_movers: bool,
    /// The share of each cascade's length over which it blends into the next cascade
    /// ([`ShadowSettings::blend`]).
    pub blend: f32,
    /// The taps of the disc that blends the soft edges of a light with an angular size
    /// ([`ShadowSettings::soft_taps`]).
    pub soft_taps: u32,
    /// True when the cascades keep their still casters in a map of their own
    /// ([`crate::still_shadows`]), on a frame builder that can. Each cascade that does takes as much
    /// memory again as its layer of the shadow map.
    pub keep_still: bool,
    /// The bytes that the shadow maps may take together before the cascades keep no still casters,
    /// or 0 for no limit.
    pub still_limit: u64,
}

impl Default for ShadowQuality {
    fn default() -> Self {
        Self {
            filter: 3,
            far_interval: 1,
            follow_movers: true,
            blend: DEFAULT_BLEND,
            soft_taps: 0,
            keep_still: false,
            still_limit: 0,
        }
    }
}

impl ShadowSettings {
    /// The number of cascades, within 1 to [`MAX_CASCADES`].
    pub fn cascade_count(&self) -> usize {
        (self.cascades as usize).clamp(1, MAX_CASCADES)
    }

    /// True when shadow edges soften with the gap between the caster and the receiver.
    pub fn is_soft(&self) -> bool {
        self.angular_size > 0.0 && self.soft_taps > 0
    }

    /// The soft edges' values as receivers read them, in one number: the taps of the disc that
    /// blends an edge, plus the tangent of half the light's angular size, which stays below 1. It
    /// is 0 without soft edges.
    pub(crate) fn soft(&self) -> f32 {
        if !self.is_soft() {
            return 0.0;
        }
        self.soft_taps as f32 + (self.angular_size * 0.5).tan()
    }
}

/// A cascade's box, fixed in the world: a square across the light around the sphere of its slice,
/// which reaches toward the light past the sphere by a margin.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CascadeBox {
    /// The light's axes: x and y across its view, and z toward the light.
    pub axes: [[f32; 3]; 3],
    /// The sphere's center along each of the light's axes, from the world's origin, with x and y
    /// on whole texels and z on whole steps of 16-bit depth.
    pub center: [f64; 3],
    /// The sphere's radius: half the box's side.
    pub radius: f32,
    /// How far the box reaches toward the light past the sphere.
    pub margin: f32,
}

impl CascadeBox {
    /// True when a sphere at `center` from the world's origin, of radius `radius`, draws into the
    /// box: it reaches into the box across the light, and is not wholly beyond its far face.
    /// Spheres past the face toward the light count, as they draw flattened onto that face.
    pub fn touches(&self, center: [f64; 3], radius: f32) -> bool {
        let reach = f64::from(self.radius) + f64::from(radius);
        let along = |k: usize| dot_far(center, self.axes[k]) - self.center[k];
        along(0).abs() <= reach && along(1).abs() <= reach && along(2) >= -reach
    }

    /// The size in meters of one texel of a layer that holds the box with `map_size` texels on each
    /// side.
    pub fn texel(&self, map_size: f32) -> f32 {
        2.0 * self.radius / map_size
    }

    /// True when the light has turned since `drawn` was fitted, by enough to move the shadow of a
    /// caster half the box's width from its receiver by more than a texel of a layer with
    /// `map_size` texels on each side.
    fn turned_from(&self, drawn: &Self, map_size: f32) -> bool {
        self.turned_by(drawn, map_size, 1.0)
    }

    /// True when the light has turned since `drawn` was fitted, as [`Self::turned_from`] tells, by
    /// enough to move such a shadow by more than `texels` texels.
    pub(crate) fn turned_by(&self, drawn: &Self, map_size: f32, texels: f32) -> bool {
        let [a, b] = [self.axes[2], drawn.axes[2]];
        let turn = (0..3).map(|k| (a[k] - b[k]).powi(2)).sum::<f32>();
        turn * drawn.radius.powi(2) > (texels * drawn.texel(map_size)).powi(2)
    }
}

/// One cascade in one frame.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Cascade {
    /// The matrix from positions relative to the camera into the cascade's clip space. Depth is
    /// reversed: 1 at the box's face toward the light, 0 at its far face.
    pub view_proj: Mat4,
    /// The frustum that culls the cascade's casters, relative to the camera: the box's four sides
    /// and its far face. It has no plane on the light's side.
    pub frustum: Frustum,
    /// The distance along the camera's view where the cascade's slice ends.
    pub end: f32,
    /// Where the cascade's band starts, as receivers measure their distance to pick a cascade:
    /// past it, a receiver blends this cascade's shadow with the next one's. The last cascade's
    /// band starts at its end, as it has none.
    pub band: f32,
    /// The corners of the part of the camera's view that the cascade's box must hold, relative to
    /// the camera that draws: four where the slice starts along the view, then four where it ends.
    pub corners: [[f32; 3]; 8],
    /// The size in meters of one texel of the cascade's layer.
    pub texel: f32,
    /// The change in depth over one meter along the light's direction.
    pub depth_per_meter: f32,
    /// The box in the world that the matrix maps.
    pub bounds: CascadeBox,
}

impl Default for Cascade {
    fn default() -> Self {
        Self {
            view_proj: [0.0; 16],
            frustum: Frustum::from_planes([[0.0; 4]; 6]),
            end: 0.0,
            band: 0.0,
            corners: [[0.0; 3]; 8],
            texel: 0.0,
            depth_per_meter: 0.0,
            bounds: CascadeBox::default(),
        }
    }
}

/// The cascades of one frame.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Cascades {
    /// The cascades in use, nearest first.
    pub count: usize,
    pub cascades: [Cascade; MAX_CASCADES],
    /// The vector whose dot product with a position relative to the camera gives the position's
    /// distance along the camera's view.
    pub forward: [f32; 3],
    /// True when receivers pick their cascade by their distance from the camera, as behind a
    /// perspective camera, and false when by their distance along its view.
    pub by_distance: bool,
    /// The camera that draws, relative to the camera that fitted the cascades. A position relative
    /// to the camera that draws plus this vector is the position relative to the fitting camera,
    /// whose distances pick each receiver's cascade. It is 0 unless another camera fitted them
    /// (see [`Cascades::seen_from`]).
    pub origin: [f32; 3],
}

impl Cascades {
    /// The cascades in use, nearest first.
    pub fn used(&self) -> &[Cascade] {
        &self.cascades[..self.count]
    }

    /// Moves cascades that a camera at `fitted` from the world's origin fitted to the camera that
    /// draws, at `position`, with `map_size` texels on each side of each layer. Each cascade keeps
    /// its box, fixed in the world, and its matrix takes positions relative to the camera that
    /// draws. Receivers still find their cascade by their distance from the fitting camera, or
    /// along its view, so the cascades fall where they fall in that camera's own frames. The debug
    /// API's shadow camera draws them this way, so a still camera can watch how they move.
    pub fn seen_from(&mut self, fitted: [f64; 3], position: [f64; 3], map_size: u32) {
        let map_size = map_size.max(1) as f32;
        self.origin = std::array::from_fn(|k| (position[k] - fitted[k]) as f32);
        for cascade in &mut self.cascades[..self.count] {
            let bounds = cascade.bounds;
            cascade.place(&bounds, position, map_size);
            for corner in &mut cascade.corners {
                *corner = std::array::from_fn(|k| corner[k] - self.origin[k]);
            }
        }
    }
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// The dot product of a position from the world's origin with an axis, in 64-bit floats.
fn dot_far(a: [f64; 3], b: [f32; 3]) -> f64 {
    a[0] * f64::from(b[0]) + a[1] * f64::from(b[1]) + a[2] * f64::from(b[2])
}

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn normalize(v: [f32; 3]) -> [f32; 3] {
    let length = dot(v, v).sqrt();
    v.map(|x| x / length)
}

/// The light's axes: x and y across its view, and z toward the light, against the direction its
/// light travels. `direction` has length 1.
fn light_axes(direction: [f32; 3]) -> [[f32; 3]; 3] {
    let z = direction.map(|v| -v);
    // Any axis across the light works; the world's up keeps it steady while the light turns, and
    // the world's x stands in when the light shines straight up or down.
    let up = if z[1].abs() < 0.99 {
        [0.0, 1.0, 0.0]
    } else {
        [1.0, 0.0, 0.0]
    };
    let x = normalize(cross(up, z));
    let y = cross(z, x);
    [x, y, z]
}

/// The distances along a perspective camera's view where each of `count` slices from `near` to
/// `end` ends. `near` is above 0. `lambda` leans them from an even spread, at 0, toward a
/// logarithmic one, at 1.
pub fn split_distances(near: f32, end: f32, count: usize, lambda: f32) -> [f32; MAX_CASCADES] {
    let mut splits = [end; MAX_CASCADES];
    for (i, split) in splits.iter_mut().enumerate().take(count) {
        let share = (i + 1) as f32 / count as f32;
        let even = near + (end - near) * share;
        let logarithmic = if lambda > 0.0 {
            near * (end / near).powf(share)
        } else {
            even
        };
        *split = lambda * logarithmic + (1.0 - lambda) * even;
    }
    // The last slice ends exactly at the shadow distance, whatever the rounding.
    splits[count - 1] = end;
    splits
}

/// The view-space x and y of the point (`sx`, `sy`) of a lens's view at `distance` along it, for a
/// target of `aspect`: -1 and 1 are the view's edges, and 0 its middle. A lens shift moves the
/// view off the camera's axis by twice its share of the view's half sizes.
fn view_corner(lens: &Lens, aspect: f32, distance: f32, sx: f32, sy: f32) -> (f32, f32) {
    let [shift_x, shift_y] = lens.shift();
    let (sx, sy) = (2.0 * shift_x + sx, 2.0 * shift_y + sy);
    match lens {
        Lens::Perspective(lens) => {
            let tan_y = (lens.fov_degrees.to_radians() / 2.0).tan();
            (sx * tan_y * aspect * distance, sy * tan_y * distance)
        }
        Lens::Orthographic(lens) => {
            let half_height = lens.height / 2.0;
            let half_width = lens.width.unwrap_or(lens.height * aspect) / 2.0;
            let [x, y] = lens.center;
            (x + sx * half_width, y + sy * half_height)
        }
    }
}

/// The sign of each part of a lens's shift, with 1 for no shift: the corner of the view that lies
/// farthest from the camera's axis.
fn far_corner(lens: &Lens) -> (f32, f32) {
    let [x, y] = lens.shift();
    let sign = |v: f32| if v < 0.0 { -1.0 } else { 1.0 };
    (sign(x), sign(y))
}

/// The smallest sphere around the slice of a lens's view from `start` to `end` along it, for a
/// target of `aspect`, in the view's own units: its center's x, y and distance along the view, and
/// its radius. It depends on nothing but the lens, so it keeps its size as the camera turns.
fn slice_sphere(lens: &Lens, aspect: f32, start: f32, end: f32) -> ([f32; 3], f32) {
    let (x, y) = view_corner(lens, aspect, end, 1.0, 1.0);
    match lens {
        Lens::Perspective(_) => {
            // The corners at each end lie on a circle around the view's middle line, which runs
            // from the camera through the middle of the view, at `c` across per unit along the
            // view. The circle's radius is the distance times k. The center sits on that line,
            // where the near and far corners are equally far away, or at the far end when the far
            // corners alone set the radius. Off the axis, a corner's distance from a point of the
            // line has a term in `m`, the corners' reach along the line's slope.
            let (cx, cy) = view_corner(lens, aspect, end, 0.0, 0.0);
            let (hx, hy) = (x - cx, y - cy);
            let k2 = (hx * hx + hy * hy) / (end * end);
            let l = 1.0 + (cx * cx + cy * cy) / (end * end);
            let m = (cx.abs() * hx + cy.abs() * hy) / (end * end);
            let skew = if m > 0.0 {
                2.0 * m / (end - start)
            } else {
                0.0
            };
            let along = (((end + start) * (l + k2) + skew * (end * end + start * start))
                / (2.0 * l + skew * (end + start)))
                .min(end);
            let radius = ((end - along) * (end - along) * l
                + 2.0 * (end - along) * end * m
                + end * end * k2)
                .sqrt();
            ([cx / end * along, cy / end * along, along], radius)
        }
        Lens::Orthographic(_) => {
            // The slice is a box, and the sphere passes through its corners.
            let (left, bottom) = view_corner(lens, aspect, end, -1.0, -1.0);
            let center = [(x + left) / 2.0, (y + bottom) / 2.0, (start + end) / 2.0];
            let half = [(x - left) / 2.0, (y - bottom) / 2.0, (end - start) / 2.0];
            (center, dot(half, half).sqrt())
        }
    }
}

/// `radius` rounded up to a step of about a thousandth of itself, on a power of two.
fn round_radius(radius: f32) -> f32 {
    let step = (radius / RADIUS_STEPS).max(f32::MIN_POSITIVE);
    let step = 2f32.powi(step.log2().floor() as i32);
    (radius / step).ceil() * step
}

/// The cascades of a camera at `position` from the world's origin, with world transform `camera`
/// and `lens`, drawing into a target of `aspect`, for a directional light whose light travels
/// along `direction`, which has length 1.
pub fn fit_cascades(
    camera: &Affine,
    position: [f64; 3],
    lens: &Lens,
    aspect: f32,
    direction: [f32; 3],
    settings: &ShadowSettings,
) -> Cascades {
    let count = settings.cascade_count();
    // The camera's axes with their scale: a point at (x, y, z) in its view is x * right + y * up +
    // z * back, relative to the camera.
    let right = [camera[0], camera[4], camera[8]];
    let up = [camera[1], camera[5], camera[9]];
    let back = [camera[2], camera[6], camera[10]];
    // The distance along the view is minus the view's z, the third row of the axes' inverse.
    let normal = cross(right, up);
    let determinant = dot(normal, back);
    let forward = normal.map(|v| -v / determinant);
    // A sphere in the view's units grows by the camera's largest scale in the world.
    let scale = [right, up, back]
        .map(|axis| dot(axis, axis))
        .into_iter()
        .fold(0.0, f32::max)
        .sqrt();
    // The shadow distance is in meters; the lens and the slices are in the view's units, which the
    // camera's scale stretches. The forward axis's length gives the view's units per meter.
    let distance = settings.distance * dot(forward, forward).sqrt();

    let (near, ends) = match lens {
        Lens::Perspective(lens) => {
            let near = lens.near.max(f32::MIN_POSITIVE);
            let end = distance.min(lens.far).max(near * 1.001);
            (near, split_distances(near, end, count, SPLIT_LAMBDA))
        }
        Lens::Orthographic(lens) => {
            let end = distance.min(lens.far);
            let end = end.max(lens.near + (lens.far - lens.near).abs() * 1e-3);
            (lens.near, split_distances(lens.near, end, count, 0.0))
        }
    };
    // Behind a perspective camera, a receiver picks its cascade by its distance from the camera,
    // which is up to this many times its distance along the view, at the view's corners.
    let reach = match lens {
        Lens::Perspective(_) => {
            let (sx, sy) = far_corner(lens);
            let (x, y) = view_corner(lens, aspect, 1.0, sx, sy);
            (1.0 + x * x + y * y).sqrt()
        }
        Lens::Orthographic(_) => 1.0,
    };
    let blend = settings.blend.clamp(0.0, MAX_BLEND);
    let axes = light_axes(direction);
    let map_size = settings.map_size.max(1) as f32;

    let mut out = Cascades {
        count,
        forward,
        by_distance: matches!(lens, Lens::Perspective(_)),
        ..Cascades::default()
    };
    // Where the slice starts as receivers pick, and where its fitted part of the view starts along
    // the view: the band of the cascade before it, at the view's corners.
    let (mut start, mut from) = (near, near);
    for (k, (cascade, &end)) in out.cascades.iter_mut().zip(&ends).take(count).enumerate() {
        let band = if k + 1 < count {
            end - blend * (end - start)
        } else {
            end
        };
        let ([x, y, along], radius) = slice_sphere(lens, aspect, from, end);
        let slack = if settings.kept & (1 << k) != 0 {
            SLACK
        } else {
            0.0
        };
        let radius = round_radius(radius * scale * (1.0 + slack));
        let margin = (2.0 * radius).max(settings.distance);
        let texel = f64::from(2.0 * radius / map_size);
        let depth_step = f64::from((2.0 * radius + margin) / DEPTH_STEPS);
        let relative: [f32; 3] =
            std::array::from_fn(|k| x * right[k] + y * up[k] - along * back[k]);
        let center = std::array::from_fn(|k| {
            let center = dot_far(position, axes[k]) + f64::from(dot(relative, axes[k]));
            let step = if k < 2 { texel } else { depth_step };
            (center / step).round() * step
        });
        let bounds = CascadeBox {
            axes,
            center,
            radius,
            margin,
        };
        let corner = |at: f32, k: usize| -> [f32; 3] {
            let (sx, sy) = ([-1.0, 1.0][k & 1], [-1.0, 1.0][k >> 1]);
            let (x, y) = view_corner(lens, aspect, at, sx, sy);
            std::array::from_fn(|i| x * right[i] + y * up[i] - at * back[i])
        };
        *cascade = Cascade {
            end,
            band,
            corners: std::array::from_fn(|k| corner(if k < 4 { from } else { end }, k & 3)),
            ..Cascade::default()
        };
        cascade.place(&bounds, position, map_size);
        start = end;
        // A soft edge too wide for its own cascade's texels reads the next one's, so the box of
        // each cascade holds the view from the camera on.
        if !settings.is_soft() {
            from = band / reach;
        }
    }
    out
}

impl Cascade {
    /// Gives the cascade the box `bounds`, for a camera at `position` from the world's origin, with
    /// `map_size` texels on each side of its layer: its matrix, its culling frustum and its texel.
    /// Its slice keeps its ends, its band and its corners.
    pub(crate) fn place(&mut self, bounds: &CascadeBox, position: [f64; 3], map_size: f32) {
        let (view_proj, frustum, depth_per_meter) = box_view(bounds, position);
        self.view_proj = view_proj;
        self.frustum = frustum;
        self.texel = 2.0 * bounds.radius / map_size;
        self.depth_per_meter = depth_per_meter;
        self.bounds = *bounds;
    }

    /// True when the box `bounds` holds every corner of the cascade's part of the view, for a camera
    /// at `position` from the world's origin. The view's far corners lie on the slice's sphere, so
    /// a corner counts as held up to the box's edge, past the filter's reach that receivers keep
    /// inside it. A camera that moves a little then keeps its far cascades to their turns.
    fn held_by(&self, bounds: &CascadeBox, position: [f64; 3]) -> bool {
        self.held_within(bounds, position, 0.0)
    }

    /// True when the box `bounds` holds every corner of the cascade's part of the view, as
    /// [`Self::held_by`] tells, with a free edge of `edge` of the box's side.
    pub(crate) fn held_within(&self, bounds: &CascadeBox, position: [f64; 3], edge: f32) -> bool {
        let radius = f64::from(bounds.radius) * (1.0 - 2.0 * f64::from(edge));
        self.corners.iter().all(|corner| {
            let along = |k: usize| {
                let axis = bounds.axes[k];
                dot_far(position, axis) + f64::from(dot(*corner, axis)) - bounds.center[k]
            };
            along(0).abs() <= radius && along(1).abs() <= radius && along(2) >= -radius
        })
    }
}

/// The view of the box `bounds` for a camera at `position` from the world's origin: its matrix
/// from positions relative to the camera into its clip space, its culling frustum, and the change
/// in depth over one meter along the light's direction.
fn box_view(bounds: &CascadeBox, position: [f64; 3]) -> (Mat4, Frustum, f32) {
    // The box's center relative to the camera, along the light's axes.
    let [cx, cy, cz]: [f32; 3] =
        std::array::from_fn(|k| (bounds.center[k] - dot_far(position, bounds.axes[k])) as f32);
    let radius = bounds.radius;
    ortho_view(
        bounds.axes,
        [cx, cy, cz],
        radius,
        cz - radius,
        cz + radius + bounds.margin,
    )
}

/// The view of a box along the light's `axes`, whose center lies at `center` relative to the
/// camera, half `half` wide across the light and running from `far_face` to `light_face` along it:
/// its matrix, its culling frustum and the change in depth over one meter along the light.
fn ortho_view(
    axes: [[f32; 3]; 3],
    center: [f32; 3],
    half: f32,
    far_face: f32,
    light_face: f32,
) -> (Mat4, Frustum, f32) {
    let [x, y, z] = axes;
    let [cx, cy, _] = center;
    let depth = light_face - far_face;
    let (s, sz) = (1.0 / half, 1.0 / depth);
    let (tx, ty, tz) = (-cx * s, -cy * s, -far_face * sz);
    // Column-major: each column holds one axis's share of x, y and depth in clip space.
    let view_proj = [
        s * x[0],
        s * y[0],
        sz * z[0],
        0.0,
        s * x[1],
        s * y[1],
        sz * z[1],
        0.0,
        s * x[2],
        s * y[2],
        sz * z[2],
        0.0,
        tx,
        ty,
        tz,
        1.0,
    ];
    // The fifth plane of the frustum is the depth-1 face, toward the light: casters beyond it
    // still draw, flattened onto it.
    let mut planes = *Frustum::from_view_projection(&view_proj).planes();
    planes[5] = [0.0; 4];
    (view_proj, Frustum::from_planes(planes), sz)
}

/// How far past the hero object, in multiples of its bounding sphere's radius, its box reaches
/// away from the light: the distance over which its shadow lands on other surfaces. A parallel
/// light stretches an object's shadow without limit, so the box holds as much of it as a low sun
/// makes on the ground near the object, about a dozen radii, with room to spare.
pub const HERO_REACH: f32 = 15.0;

/// The box that the sun's hero shadow draws: a square across the light around the object's
/// bounding sphere, reaching a little past it toward the light and further past it away from the
/// light, where its shadow falls.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct HeroBox {
    /// The light's axes: x and y across its view, and z toward the light.
    pub axes: [[f32; 3]; 3],
    /// The object's bounding sphere center along each of the light's axes, from the world's
    /// origin.
    pub center: [f64; 3],
    /// Half the box's side across the light.
    pub half: f32,
    /// How far the box reaches past the center toward the light.
    pub toward: f32,
    /// How far it reaches past the center away from the light.
    pub away: f32,
}

impl HeroBox {
    /// The box fitted to the bounding sphere of `radius` at `center` from the world's origin, for a
    /// light that travels along `direction`, which has length 1.
    pub fn fit(direction: [f32; 3], center: [f64; 3], radius: f32) -> Self {
        let axes = light_axes(direction);
        Self {
            axes,
            center: std::array::from_fn(|k| dot_far(center, axes[k])),
            half: radius,
            toward: radius,
            away: radius * (1.0 + HERO_REACH),
        }
    }

    /// The size in meters of one texel of a layer of `size` texels on each side.
    pub fn texel(&self, size: u32) -> f32 {
        2.0 * self.half / size.max(1) as f32
    }

    /// The box's view for a camera at `camera` from the world's origin: its matrix from positions
    /// relative to the camera, its culling frustum, and the change in depth over one meter along
    /// the light.
    pub fn view(&self, camera: [f64; 3]) -> (Mat4, Frustum, f32) {
        let [cx, cy, cz]: [f32; 3] =
            std::array::from_fn(|k| (self.center[k] - dot_far(camera, self.axes[k])) as f32);
        ortho_view(
            self.axes,
            [cx, cy, cz],
            self.half,
            cz - self.away,
            cz + self.toward,
        )
    }

    /// True when a sphere of `radius` at `center` from the world's origin touches the box.
    pub fn touches(&self, center: [f64; 3], radius: f32) -> bool {
        let reach = f64::from(self.half + radius);
        let along = |k: usize| dot_far(center, self.axes[k]) - self.center[k];
        along(0).abs() <= reach
            && along(1).abs() <= reach
            && along(2) >= -(f64::from(self.away) + f64::from(radius))
            && along(2) <= f64::from(self.toward) + f64::from(radius)
    }
}

/// The sun's hero object in one frame: the box fitted to it, and the values its receivers read.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HeroShadow {
    pub bounds: HeroBox,
    /// Texels on each side of the tile that holds it.
    pub size: u32,
    /// The light's layer mask: its tile draws the casters whose masks share a bit with it.
    pub layers: u32,
    /// The light's bias toward the light, in meters.
    pub bias: f32,
    /// The light's normal bias, in meters.
    pub normal_bias: f32,
}

impl HeroShadow {
    /// The hero shadow of the object in scene slot `row`, for a light that travels along
    /// `direction`, which has length 1. `None` for an object without bounds, which draws no
    /// shadow.
    #[allow(clippy::too_many_arguments)]
    pub fn of(
        scene: &SceneStorage,
        parity: usize,
        row: u32,
        direction: [f32; 3],
        size: u32,
        layers: u32,
        bias: f32,
        normal_bias: f32,
    ) -> Option<Self> {
        let world = scene.world(parity);
        let [x, y, z, radius] = world.sphere(row as usize);
        if radius.is_nan() || radius <= 0.0 || radius >= null3d_core::world::UNBOUNDED_RADIUS {
            return None;
        }
        // The sphere lies relative to its cell's center, which the object's cell position gives.
        let at = scene.cell_position(row, parity);
        let absolute = at.absolute();
        let center = std::array::from_fn(|k| {
            absolute[k] + (f64::from([x, y, z][k]) - f64::from(at.local[k]))
        });
        Some(Self {
            bounds: HeroBox::fit(direction, center, radius),
            size: size.max(1),
            layers,
            bias,
            normal_bias,
        })
    }
}

/// The frames in the schedule's cycle: a multiple of every interval from 1 to [`MAX_INTERVAL`].
const CYCLE: u32 = 840;

const _: () = assert!(MAX_INTERVAL == 8 && CYCLE.is_multiple_of(3 * 5 * 7 * 8));

/// Which cascades draw in each frame, and the box that each layer of the shadow map holds.
///
/// The nearest cascade draws in every frame. Each far cascade draws once every few frames, and
/// neighboring far cascades take their turns in different frames, so the frames share the cost. A
/// cascade draws at once when its layer holds nothing yet: when the shadows start, when the
/// cascade count or the map size changes, and when the GPU objects are made again. A far cascade
/// also draws once a caster in its box may have moved by more than a texel since its layer drew, so
/// no shadow trails its caster by more than the map can show. It draws out of turn too when the box
/// its layer holds no longer holds the cascade's part of the view, as after a camera cut, so no
/// receiver is left without a cascade, and when the light has turned by enough to move a shadow by a
/// texel.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CascadeSchedule {
    /// The box that each cascade's layer holds, or `None` before it draws.
    drawn: [Option<CascadeBox>; MAX_CASCADES],
    /// The most that a caster can have moved in each layer's box since the layer drew: the sum of
    /// the largest move of each frame, in meters.
    trails: [f32; MAX_CASCADES],
    /// The cascade count and the map size that the layers hold.
    shape: (usize, u32),
    /// The frame's place in the schedule's cycle.
    frame: u32,
}

impl CascadeSchedule {
    /// True when `cascade`, from 0 for the nearest, takes its turn in the frame at `frame` of the
    /// cycle, while far cascades draw every `interval` frames.
    pub fn due(frame: u32, cascade: usize, interval: u32) -> bool {
        cascade == 0 || frame % interval == (cascade as u32 - 1) % interval
    }

    /// Picks the cascades of `cascades` that draw in this frame, for a camera at `position` from
    /// the world's origin, with `map_size` texels on each side of each layer and far cascades that
    /// draw every `interval` frames. `moved` gives the largest move in this frame of a caster that
    /// touches a box, whose texels have the size of its second argument. It may stop at the first
    /// move that is larger than its last argument.
    /// Returns the cascades that draw as a mask with one bit per cascade, the nearest in bit 0. Each
    /// cascade that does not draw takes the box that its layer holds, relative to the camera, so
    /// receivers read the layer as it was drawn.
    pub fn plan(
        &mut self,
        cascades: &mut Cascades,
        position: [f64; 3],
        map_size: u32,
        interval: u32,
        moved: impl Fn(&CascadeBox, f32, f32) -> f32,
    ) -> u32 {
        let shape = (cascades.count, map_size);
        if shape != self.shape {
            *self = Self {
                shape,
                ..Self::default()
            };
        }
        let frame = self.frame;
        self.frame = (frame + 1) % CYCLE;
        let interval = interval.clamp(1, MAX_INTERVAL);
        let map_size = map_size.max(1) as f32;
        let mut drawn = 0;
        for (k, cascade) in cascades.cascades[..cascades.count].iter_mut().enumerate() {
            let kept = self.drawn[k].filter(|bounds| {
                if Self::due(frame, k, interval)
                    || !cascade.held_by(bounds, position)
                    || cascade.bounds.turned_from(bounds, map_size)
                {
                    return false;
                }
                let texel = bounds.texel(map_size);
                self.trails[k] += moved(bounds, texel, texel - self.trails[k]);
                self.trails[k] <= texel
            });
            if let Some(bounds) = kept {
                cascade.place(&bounds, position, map_size);
            } else {
                self.drawn[k] = Some(cascade.bounds);
                self.trails[k] = 0.0;
                drawn |= 1 << k;
            }
        }
        drawn
    }

    /// Takes the boxes of `cascades` that the cascades in the mask `drawn` draw into, where the
    /// frame gave a cascade another box after [`Self::plan`], as the still map does.
    pub fn take_boxes(&mut self, cascades: &Cascades, drawn: u32) {
        for (k, held) in self.drawn[..cascades.count].iter_mut().enumerate() {
            if drawn & (1 << k) != 0 {
                *held = Some(cascades.cascades[k].bounds);
            }
        }
    }

    /// Forgets what the layers hold, so every cascade draws in the next frame.
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

/// One frame's scene, as the walk over the moving casters reads it.
#[derive(Clone, Copy)]
pub struct CasterFrame<'a> {
    pub scene: &'a SceneStorage,
    pub batches: &'a BatchTable,
    /// The frame's parity: the other parity holds the world output of the frame before.
    pub parity: usize,
    /// The light's layer mask, which selects the casters.
    pub layers: u32,
    /// The camera's place from the world's origin.
    pub camera: [f64; 3],
    /// The time since the frame before.
    pub seconds: f32,
}

/// The scene's shadow casters, which each frame tells whether they show: every object with a mesh
/// and casting shadows, and every instance batch that casts shadows. A dynamic object, an object
/// under a dynamic one, or a dynamic instance batch travels, and its matrices of two frames tell
/// how far. A caster whose material moves its vertices by a vertex offset of its own counts by the
/// speed the material gives, unless the material holds its casters still: its offset then follows
/// the view that draws it, so a caster that only shadow passes draw keeps the layer's shadow. A
/// material that gives no speed may sway by any distance. A material whose offset fades out at a
/// distance from the camera carries that distance here, and a caster of it that stands farther
/// away than that does not sway. Any other caster counts only when it appears or disappears. The
/// list follows the scene's structure, so it changes only in frames where the structure changed,
/// and the walk over moving casters visits only those that travel, sway, or came or went in the
/// frame.
#[derive(Debug, Default)]
pub struct MovingCasters {
    slots: Vec<(u32, Mover)>,
    batches: Vec<(Handle, Mover)>,
    /// The indices into `slots` of casters that travel or whose material sways them, which a kept
    /// far cascade follows.
    moving: Vec<u32>,
    /// The indices into `slots` of casters whose material sways them.
    swaying: Vec<u32>,
    /// The indices into `slots` of casters whose showing changed in the frame.
    switched: Vec<u32>,
    /// The largest scale of any row of each batch on any axis, and the version of the rows that it
    /// was read from.
    batch_scale: Vec<(f32, Option<u32>)>,
    /// The scene's presence epoch and the light's layer mask that the casters' showing was last
    /// read for.
    shown_for: (u32, u32),
    /// True once the list matches the scene's structure.
    built: bool,
}

/// How a caster moves.
#[derive(Clone, Copy, Debug)]
struct Mover {
    /// True for a caster whose matrix may change in every frame.
    travels: bool,
    /// The engine id of the material that sways it, or `NO_MATERIAL`.
    material: u32,
    /// The distance from the camera out to which it sways, or 0 at every distance.
    sway: f32,
    /// True while it shows in the light's layers.
    shown: bool,
    /// True in a frame in which it came or went.
    switched: bool,
}

impl Mover {
    /// How a caster moves that travels or not, and whose material sways it out to `sway`. One that
    /// neither travels nor sways counts only when it appears or disappears.
    fn of(travels: bool, material: u32, sway: Option<f32>) -> Self {
        Self {
            travels,
            material: if sway.is_some() {
                material
            } else {
                NO_MATERIAL
            },
            sway: sway.unwrap_or(0.0),
            shown: true,
            switched: false,
        }
    }
}

/// The radius of a caster, in texels of a far cascade's layer, up to which its shadow is a faint
/// spot of a few texels, whose move between two draws of the layer is too small to see.
const SMALL_CASTER: f32 = 2.0;

/// The most that a limb of a skinned or morphed caster is taken to move against its body, in meters
/// a second: a brisk step or wave of a person. The engine keeps one pose, so it cannot measure it. A
/// faster limb's shadow may trail by more than a texel until the cascade's turn.
const LIMB_SPEED: f32 = 3.0;

/// The most rows of a batch whose moves are measured one by one. A larger batch that travels counts
/// as one that moves by any distance, as the walk would cost more than it saves.
pub(crate) const MOST_MEASURED: usize = 4096;

/// True when the caster at scene slot `slot` moves by itself: the object or one above it is
/// dynamic, or the object has a skin or morph targets.
pub(crate) fn moves_alone(scene: &SceneStorage, slot: usize) -> bool {
    travels(scene, slot)
        || scene.skins().get(slot).is_some_and(|&skin| skin != 0)
        || scene.morphs().get(slot).is_some_and(|&morph| morph != 0)
}

/// True when the object at scene slot `slot`, or one above it, is dynamic.
fn travels(scene: &SceneStorage, slot: usize) -> bool {
    let (parents, slot_flags) = (scene.parents(), scene.flags());
    let mut at = slot;
    loop {
        if slot_flags[at] & flags::DYNAMIC != 0 {
            return true;
        }
        match parents[at] {
            NO_PARENT => return false,
            parent => at = parent as usize,
        }
    }
}

impl MovingCasters {
    /// Lists the scene's casters again when its structure changed, or when the list was never
    /// built. `parity` is the frame's parity, whose world tells which casters show, and `layers`
    /// the light's layer mask. `moving` gives a material's sway distance by engine id, or `None`
    /// for a material that does not move its vertices by a vertex offset: 0 sways at every
    /// distance. The casters' showing is read again only when the scene's presence epoch or the
    /// light's layers differ from when it was last read, or when the list is built. Allocates
    /// only when the list grows past its largest size so far.
    pub fn update(
        &mut self,
        scene: &SceneStorage,
        batches: &BatchTable,
        structure_changed: bool,
        parity: usize,
        layers: u32,
        moving: impl Fn(u32) -> Option<f32>,
    ) {
        if !self.built || structure_changed {
            self.built = true;
            self.list(scene, batches, moving);
            self.scan(scene, parity, layers);
            self.shown_for = (scene.presence_epoch(), layers);
        } else {
            let key = (scene.presence_epoch(), layers);
            if key != self.shown_for {
                self.scan(scene, parity, layers);
                self.shown_for = key;
            } else {
                self.clear_switched();
            }
        }
        for ((id, mover), scale) in self.batches.iter_mut().zip(&mut self.batch_scale) {
            let batch = batches.get(*id);
            let shown = batch.is_ok_and(|batch| batch.layers() & layers != 0);
            mover.switched = shown != mover.shown;
            mover.shown = shown;
            if mover.material != NO_MATERIAL
                && let Ok(batch) = batch
                && scale.1 != Some(batch.version())
            {
                let largest = batch.scales().iter().fold(0.0_f32, |m, s| m.max(s.abs()));
                *scale = (largest, Some(batch.version()));
            }
        }
    }

    /// Reads which casters show in the world of `parity` and the light's `layers`, and records the
    /// casters whose showing differs from the frame before.
    fn scan(&mut self, scene: &SceneStorage, parity: usize, layers: u32) {
        self.clear_switched();
        let world = scene.world(parity);
        let radii = world.radii();
        let slot_layers = scene.layers();
        let (slots, switched) = (&mut self.slots, &mut self.switched);
        for (index, (slot, mover)) in slots.iter_mut().enumerate() {
            let s = *slot as usize;
            let shown = radii[s] != HIDDEN_RADIUS && slot_layers[s] & layers != 0;
            mover.switched = shown != mover.shown;
            mover.shown = shown;
            if mover.switched {
                switched.push(index as u32);
            }
        }
    }

    /// Clears the casters that came or went in the frame before.
    fn clear_switched(&mut self) {
        for &index in &self.switched {
            self.slots[index as usize].1.switched = false;
        }
        self.switched.clear();
    }

    /// Lists the scene's moving casters, as [`Self::update`] tells.
    fn list(
        &mut self,
        scene: &SceneStorage,
        batches: &BatchTable,
        moving: impl Fn(u32) -> Option<f32>,
    ) {
        self.slots.clear();
        self.batches.clear();
        self.moving.clear();
        self.swaying.clear();
        self.switched.clear();
        self.batch_scale.clear();
        for (id, batch) in batches.iter() {
            let material = batch.material();
            if batch.shadows() & flags::CAST_SHADOWS != 0 && !batches.in_overlay(batch) {
                let mover = Mover::of(batch.is_dynamic(), material, moving(material));
                self.batches.push((id, mover));
                self.batch_scale.push((0.0, None));
            }
        }
        let (slot_flags, meshes) = (scene.flags(), scene.meshes());
        let materials = scene.materials();
        let high = scene.slots().high_water() as usize;
        for slot in 0..high {
            if meshes[slot] != 0
                && slot_flags[slot] & flags::CAST_SHADOWS != 0
                && !scene.in_overlay(slot)
            {
                let material = materials[slot];
                let mover = Mover::of(travels(scene, slot), material, moving(material));
                let index = self.slots.len() as u32;
                if mover.travels || mover.material != NO_MATERIAL {
                    self.moving.push(index);
                }
                if mover.material != NO_MATERIAL {
                    self.swaying.push(index);
                }
                self.slots.push((slot as u32, mover));
            }
        }
    }

    /// Forgets the list, so the next update builds it again.
    pub fn forget(&mut self) {
        self.built = false;
    }

    /// True when the list holds a visible caster that sways out to where the frame's camera stands,
    /// so no picture of the scene is still.
    pub fn sway(&self, frame: &CasterFrame) -> bool {
        let (scene, parity) = (frame.scene, frame.parity);
        let world = scene.world(parity);
        let slot_layers = scene.layers();
        let sways = |mover: &Mover| mover.material != NO_MATERIAL;
        let near = |mover: &Mover, at, radius| !beyond_sway(at, radius, mover.sway, frame.camera);
        self.swaying.iter().any(|&index| {
            let (slot, mover) = &self.slots[index as usize];
            let s = *slot as usize;
            let radius = world.spheres().radii[s];
            radius != HIDDEN_RADIUS
                && slot_layers[s] & frame.layers != 0
                && near(mover, place(scene, world, scene.cells(), s), radius)
        }) || self.batches.iter().any(|(id, mover)| {
            sways(mover)
                && frame.batches.get(*id).is_ok_and(|batch| {
                    let world = batch.world(parity);
                    let rows = batch.frame_active_count(parity) as usize;
                    batch.layers() & frame.layers != 0
                        && (0..rows).any(|r| {
                            let radius = world.spheres().radii[r];
                            radius != HIDDEN_RADIUS
                                && near(mover, place(scene, world, batch.cells(), r), radius)
                        })
                })
        })
    }

    /// Notes in `changes` the distances at which still casters start or stop to draw by their
    /// distance ranges, as of frame `number`. It reads every caster when the scene's structure
    /// `changed` or `changes` holds none, and else the rows that the frame changed, as only a marked
    /// row takes a new range without a new structure. Call it after the frame's [`Self::update`].
    pub(crate) fn still_edges(
        &self,
        frame: &CasterFrame,
        number: u32,
        changed: bool,
        changes: &mut StillChanges,
    ) {
        let (edges, every) = changes.edges(changed);
        let still = |mover: &Mover| !mover.travels && mover.material == NO_MATERIAL;
        if every {
            let ranges = RowRanges::Rows(frame.scene.draw_ranges());
            for (slot, _) in self.slots.iter().filter(|(_, mover)| still(mover)) {
                edges.add(ranges.range(*slot as usize));
            }
        }
        for (id, _) in self.batches.iter().filter(|(_, mover)| still(mover)) {
            let Ok(batch) = frame.batches.get(*id) else {
                continue;
            };
            let ranges = batch_ranges(frame.batches, batch);
            match ranges {
                RowRanges::One(range) if every => edges.add(range),
                RowRanges::One(_) => {}
                RowRanges::Rows(_) if every => {
                    (0..batch.capacity() as usize).for_each(|row| edges.add(ranges.range(row)));
                }
                RowRanges::Rows(_) if batch.frame() == number => {
                    let rows = batch.changed_ranges().iter();
                    rows.flat_map(|rows| rows.start..rows.start + rows.count)
                        .for_each(|row| edges.add(ranges.range(row as usize)));
                }
                RowRanges::Rows(_) => {}
            }
        }
    }

    /// Finds the still casters that changed in frame `number`: the rows that `snapshot` uploads and
    /// that moved, came or went, those whose showing changed, and the rows of still batches. A
    /// caster that moves by itself, or whose material sways it, is no still caster, so its moves do
    /// not count. `by_values` tells whether a batch's casters take their shape from the rows' colors
    /// or own values. Call it after the frame's [`Self::update`].
    pub(crate) fn still_changes(
        &self,
        frame: &CasterFrame,
        number: u32,
        snapshot: &FrameSnapshot,
        by_values: impl Fn(&InstanceBatch) -> bool,
        changes: &mut StillChanges,
    ) {
        changes.clear();
        if snapshot.overflowed() {
            changes.add_everywhere();
            return;
        }
        let (scene, parity) = (frame.scene, frame.parity);
        let worlds = [scene.world(parity), scene.world(parity ^ 1)];
        let mut add = |worlds: [&WorldArrays; 2], cells: &[u32], s: usize, crossed: bool| {
            let [now, before] = worlds;
            changes.add(place(scene, now, cells, s), now.radii()[s]);
            // A row's cell is known for this frame alone, so a caster that passed into another cell
            // has no place in the frame before, where its shadow may lie in any layer.
            if !crossed {
                changes.add(place(scene, before, cells, s), before.radii()[s]);
            } else if before.radii()[s] != HIDDEN_RADIUS {
                changes.add_everywhere();
            }
            changes.everywhere()
        };
        for &index in &self.switched {
            let (slot, mover) = &self.slots[index as usize];
            if !mover.travels
                && mover.material == NO_MATERIAL
                && add(
                    worlds,
                    scene.cells(),
                    *slot as usize,
                    scene.changed_cell(*slot),
                )
            {
                return;
            }
        }
        for range in snapshot.uploads() {
            if range.target != SCENE_TARGET {
                continue;
            }
            for slot in range.start..range.start + range.count {
                let s = slot as usize;
                // A caster that moved by whole cells has the same row in both frames.
                let crossed = scene.changed_cell(slot);
                if scene.flags()[s] & flags::CAST_SHADOWS == 0
                    || scene.meshes()[s] == 0
                    || scene.in_overlay(s)
                    || !(crossed || row_moved(worlds, s))
                {
                    continue;
                }
                let moves = self.moves(scene, slot);
                if !moves && add(worlds, scene.cells(), s, crossed) {
                    return;
                }
            }
        }
        let mut everywhere = false;
        for (id, mover) in &self.batches {
            if mover.travels || mover.material != NO_MATERIAL || !(mover.shown || mover.switched) {
                continue;
            }
            let Ok(batch) = frame.batches.get(*id) else {
                continue;
            };
            let worlds = [batch.world(parity), batch.world(parity ^ 1)];
            let active = batch.frame_active_count(parity);
            let known = batch.frame_active_count(parity ^ 1);
            if mover.switched || batch.is_dynamic() || active < known {
                everywhere = true;
                break;
            }
            let table = scene.cell_table();
            let at = |cell, world: &WorldArrays, r: usize| {
                let [x, y, z, _] = world.sphere(r);
                far_place(cell, [x, y, z])
            };
            // A new row has no place in the frame before.
            let mut add = |r: usize, left: &[CellCoords]| {
                let cell = table.coords(batch.cells()[r]);
                changes.add(at(cell, worlds[0], r), worlds[0].radii()[r]);
                for &cell in left {
                    changes.add(at(cell, worlds[1], r), worlds[1].radii()[r]);
                }
                !changes.everywhere()
            };
            if !(known as usize..active as usize).all(|r| add(r, &[])) {
                return;
            }
            if batch.frame() != number {
                continue;
            }
            let Some(left) = batch.cells_left() else {
                // Rows left so many cells that where they stood is not known.
                everywhere = true;
                break;
            };
            // The batch knows that a row left one of these cells, not which one.
            let mut changed = |r: usize| {
                if r >= known as usize {
                    return true;
                }
                if batch.changed_cell(r as u32) {
                    return add(r, left);
                }
                add(r, &[table.coords(batch.cells()[r])])
            };
            // A batch holds one copy of its rows' distance ranges, so a marked row may have a new
            // one. A part reads the ranges of the batch whose rows it draws.
            let owner = batch.source().and_then(|id| frame.batches.get(id).ok());
            if owner.unwrap_or(batch).row_ranges().is_empty() {
                changed_rows(batch, parity, by_values(batch), changed);
            } else {
                for range in batch.changed_ranges() {
                    let mut rows = range.start..(range.start + range.count).min(active);
                    if !rows.all(|r| changed(r as usize)) {
                        break;
                    }
                }
            }
            if changes.everywhere() {
                return;
            }
        }
        if everywhere {
            changes.add_everywhere();
        }
    }

    /// Adds the still casters whose shapes changed, those of `reshaped`, to what [`Self::still_changes`]
    /// found. A batch with more rows than are worth a test counts as a change of every box.
    pub(crate) fn still_reshaped(
        &self,
        frame: &CasterFrame,
        reshaped: &Reshaped,
        changes: &mut StillChanges,
    ) {
        let (scene, parity) = (frame.scene, frame.parity);
        let world = scene.world(parity);
        for &slot in &reshaped.still_slots {
            let s = slot as usize;
            if scene.layers()[s] & frame.layers != 0 && !self.moves(scene, slot) {
                changes.add(place(scene, world, scene.cells(), s), world.radii()[s]);
            }
        }
        for &id in &reshaped.still_batches {
            let Ok(batch) = frame.batches.get(id) else {
                continue;
            };
            if batch.layers() & frame.layers == 0 || batch.is_dynamic() {
                continue;
            }
            let rows = batch.frame_active_count(parity) as usize;
            if rows > MOST_MEASURED {
                changes.add_everywhere();
                return;
            }
            let world = batch.world(parity);
            for r in 0..rows {
                changes.add(place(scene, world, batch.cells(), r), world.radii()[r]);
            }
        }
    }

    /// True when the object at scene slot `slot` is no still caster, as it moves by itself or its
    /// material sways it. The draw tables sort a caster by how it moved when the structure last
    /// changed, as this list does. One that turned from still to moving, or back, since then counts
    /// as still.
    fn moves(&self, scene: &SceneStorage, slot: u32) -> bool {
        let s = slot as usize;
        let at = self.slots.binary_search_by_key(&slot, |&(slot, _)| slot);
        at.is_ok_and(|at| {
            let mover = &self.slots[at].1;
            let skinned = scene.skins()[s] != 0 || scene.morphs()[s] != 0;
            mover.material != NO_MATERIAL || skinned || mover.travels && travels(scene, s)
        })
    }

    /// The largest move in the frame of a visible caster of the list that touches `bounds`, a box
    /// whose layer has texels of `texel` meters: the way that it travelled since the frame before
    /// and the most that its material sways it, whose speed `speed` gives by engine id. It stops at
    /// the first move of more than `enough`. Casters beyond the box's face toward the light count,
    /// as they draw into it flattened onto that face. A caster that stood in the box the frame
    /// before counts too, as the layer still holds its shadow, and one that came or went in the
    /// frame moves by any distance. So does one that passed into another cell, whose two places are
    /// relative to two cells and are the same after a move by whole cells. A skinned or morphed caster that
    /// travels counts its limbs too, by a bound ([`LIMB_SPEED`]). One so small that its whole shadow
    /// covers a few texels does not count.
    pub fn largest_move(
        &self,
        frame: &CasterFrame,
        bounds: &CascadeBox,
        texel: f32,
        enough: f32,
        speed: impl Fn(u32) -> SwaySpeed,
    ) -> f32 {
        let (scene, parity) = (frame.scene, frame.parity);
        let mut most = 0.0_f32;
        let sway = |mover: &Mover, scale: f32| match mover.material {
            NO_MATERIAL => 0.0,
            material => speed(material).most(scale, frame.seconds),
        };
        let worlds = [scene.world(parity), scene.world(parity ^ 1)];
        let cells = scene.cells();
        // Casters that came or went in the frame move by any distance.
        for &index in &self.switched {
            let (slot, mover) = &self.slots[index as usize];
            let s = *slot as usize;
            // A hidden caster has no sphere, so one that went counts where it stood before.
            let worlds = if mover.shown { worlds } else { [worlds[1]; 2] };
            most = most.max(measure(
                scene,
                worlds,
                cells,
                Before::object(scene, *slot),
                s,
                f32::INFINITY,
                0.0,
                mover.sway,
                texel,
                bounds,
                frame.camera,
                most,
            ));
            if most > enough {
                return most;
            }
        }
        for &index in &self.moving {
            let (slot, mover) = &self.slots[index as usize];
            if mover.switched || !mover.shown {
                continue;
            }
            let s = *slot as usize;
            let travelled = if !mover.travels {
                0.0
            } else if scene.changed_cell(*slot) {
                f32::INFINITY
            } else if scene.skins()[s] != 0 || scene.morphs()[s] != 0 {
                way(worlds, s) + LIMB_SPEED * frame.seconds
            } else {
                way(worlds, s)
            };
            let swayed = if mover.material == NO_MATERIAL {
                0.0
            } else {
                sway(mover, max_axis_scale(worlds[0].matrix(s)))
            };
            most = most.max(measure(
                scene,
                worlds,
                cells,
                Before::object(scene, *slot),
                s,
                travelled,
                swayed,
                mover.sway,
                texel,
                bounds,
                frame.camera,
                most,
            ));
            if most > enough {
                return most;
            }
        }
        for ((id, mover), scale) in self.batches.iter().zip(&self.batch_scale) {
            let Ok(batch) = frame.batches.get(*id) else {
                continue;
            };
            if !(mover.shown || mover.switched) {
                continue;
            }
            let swayed = sway(mover, scale.0);
            let worlds = [batch.world(parity), batch.world(parity ^ 1)];
            let active = batch.frame_active_count(parity) as usize;
            let known = batch.frame_active_count(parity ^ 1) as usize;
            let rows = if mover.shown { active } else { 0 };
            if !mover.travels && swayed <= most && !mover.switched && rows == known {
                continue;
            }
            for r in 0..rows.max(known) {
                let in_now = r < rows;
                let edge = r >= rows.min(known);
                let row_worlds = if in_now { worlds } else { [worlds[1]; 2] };
                let crossed = batch.changed_cell(r as u32);
                let before = match batch.cells_left() {
                    _ if !crossed => Before::SameCell,
                    Some(left) => Before::Left(left),
                    None => Before::Anywhere,
                };
                let travelled = if mover.switched || edge {
                    f32::INFINITY
                } else if !mover.travels {
                    0.0
                } else if crossed || active > MOST_MEASURED {
                    f32::INFINITY
                } else {
                    way(worlds, r)
                };
                let moved = measure(
                    scene,
                    row_worlds,
                    batch.cells(),
                    before,
                    r,
                    travelled,
                    swayed,
                    mover.sway,
                    texel,
                    bounds,
                    frame.camera,
                    most,
                );
                most = most.max(moved);
                if most > enough {
                    return most;
                }
                // Every row of a batch that only sways moves alike, so the first in the box tells.
                if !mover.travels && moved > 0.0 {
                    break;
                }
            }
        }
        most
    }
}

/// True when a caster of `reshaped` draws into `bounds`, a box whose layer has texels of `texel`
/// meters. A hidden caster and one that shares no layer with the light do not, and one so small that
/// its whole shadow covers a few texels does not count. A batch with more rows than are worth a test
/// counts as one that touches the box.
pub(crate) fn touches_any(
    frame: &CasterFrame,
    reshaped: &Reshaped,
    bounds: &CascadeBox,
    texel: f32,
) -> bool {
    let (scene, parity) = (frame.scene, frame.parity);
    // A hidden caster has a radius below 0.
    let touches = |world: &WorldArrays, cells: &[u32], s: usize| {
        let radius = world.radii()[s];
        radius > SMALL_CASTER * texel && bounds.touches(place(scene, world, cells, s), radius)
    };
    let world = scene.world(parity);
    let layers = scene.layers();
    reshaped.slots.iter().any(|&slot| {
        let s = slot as usize;
        layers[s] & frame.layers != 0 && touches(world, scene.cells(), s)
    }) || reshaped.batches.iter().any(|&id| {
        frame.batches.get(id).is_ok_and(|batch| {
            let rows = batch.frame_active_count(parity) as usize;
            batch.layers() & frame.layers != 0
                && (rows > MOST_MEASURED
                    || (0..rows).any(|r| touches(batch.world(parity), batch.cells(), r)))
        })
    })
}

/// The cells in which a caster may have stood in the frame before, whose world output is relative to
/// them.
#[derive(Clone, Copy)]
enum Before<'a> {
    /// The cell of this frame.
    SameCell,
    /// One of these cells, which the rows of a batch left in the frame.
    Left(&'a [CellCoords]),
    /// A cell that nothing keeps, so its shadow may lie in every box.
    Anywhere,
}

impl Before<'_> {
    /// Where the object in `slot` stood. The scene tells that an object changed cells, not which
    /// cell it left.
    fn object(scene: &SceneStorage, slot: u32) -> Self {
        if scene.changed_cell(slot) {
            Self::Anywhere
        } else {
            Self::SameCell
        }
    }
}

/// The move of row `s` of the two frames' `worlds`, whose cells `cells` names and which stood in
/// `cell_before` the frame before, against the box `bounds` whose texels are `texel` meters: `travels`, the way that it travelled, and `swayed`,
/// the most that its material's vertex offset moves it, which fades out at `sway` meters from
/// `camera`. Returns 0 for a caster that touches nothing, one so small that its whole shadow
/// covers a few texels, or one that moves by no more than `most`, which saves the test of its
/// place.
#[allow(clippy::too_many_arguments)]
fn measure(
    scene: &SceneStorage,
    worlds: [&WorldArrays; 2],
    cells: &[u32],
    cell_before: Before<'_>,
    s: usize,
    travels: f32,
    swayed: f32,
    sway: f32,
    texel: f32,
    bounds: &CascadeBox,
    camera: [f64; 3],
    most: f32,
) -> f32 {
    let [now, before] = worlds;
    let radius = now.spheres().radii[s];
    if radius <= SMALL_CASTER * texel || travels + swayed <= most {
        return 0.0;
    }
    let at = place(scene, now, cells, s);
    // A caster that was hidden left no shadow.
    let stood = || {
        before.radii()[s] != HIDDEN_RADIUS
            && match cell_before {
                Before::SameCell => bounds.touches(place(scene, before, cells, s), radius),
                Before::Left(left) => left
                    .iter()
                    .any(|&cell| bounds.touches(place_in(cell, before, s), radius)),
                Before::Anywhere => true,
            }
    };
    let touches = bounds.touches(at, radius) || travels > 0.0 && stood();
    if !touches {
        0.0
    } else if beyond_sway(at, radius, sway, camera) {
        travels
    } else {
        travels + swayed
    }
}

/// The place from the world's origin of the bounding sphere of row `s` of `world`, whose cells
/// `cells` names.
fn place(scene: &SceneStorage, world: &WorldArrays, cells: &[u32], s: usize) -> [f64; 3] {
    place_in(scene.cell_table().coords(cells[s]), world, s)
}

/// The place from the world's origin of the bounding sphere of row `s` of `world`, which is relative
/// to `cell`.
fn place_in(cell: CellCoords, world: &WorldArrays, s: usize) -> [f64; 3] {
    let spheres = world.spheres();
    far_place(cell, [spheres.xs[s], spheres.ys[s], spheres.zs[s]])
}

/// The place from the world's origin of a point `center` from the center of the cell `cell`.
fn far_place(cell: CellCoords, center: [f32; 3]) -> [f64; 3] {
    std::array::from_fn(|k| f64::from(cell[k]) * f64::from(CELL_SIZE) + f64::from(center[k]))
}

/// True when row `s` differs between two frames' worlds: it moved in its cell, showed, hid or
/// changed its bounds.
fn row_moved(worlds: [&WorldArrays; 2], s: usize) -> bool {
    let [now, before] = worlds;
    now.sphere(s) != before.sphere(s) || now.matrix(s) != before.matrix(s)
}

/// The most that any point in the bounding sphere of row `s` moved between two frames' worlds: the
/// way of its center, and the turn and the growth about it. Both worlds must hold it relative to one
/// cell.
fn way(worlds: [&WorldArrays; 2], s: usize) -> f32 {
    let [now, before] = worlds;
    let (a, b) = (now.matrix(s), before.matrix(s));
    if a == b {
        return 0.0;
    }
    let center = |world: &WorldArrays| {
        let spheres = world.spheres();
        [spheres.xs[s], spheres.ys[s], spheres.zs[s]]
    };
    let (p, q) = (center(now), center(before));
    let gone = (0..3).map(|k| (p[k] - q[k]).powi(2)).sum::<f32>().sqrt();
    let turned = (0..a.len())
        .filter(|k| k % 4 != 3)
        .map(|k| (a[k] - b[k]).powi(2))
        .sum::<f32>()
        .sqrt();
    let radius = now.spheres().radii[s];
    if turned == 0.0 && radius.is_finite() {
        return gone;
    }
    let scale = max_axis_scale(a).max(f32::MIN_POSITIVE);
    gone + turned * radius / scale
}

/// True when a caster whose bounding sphere is at `at` from the world's origin, of `radius`, stands
/// still in a frame whose camera is at `camera`: the material's vertex offset fades out at `sway`
/// meters from the camera, and 0 sways at every distance. The nearest point of the sphere counts, so
/// a caster whose middle is past the distance but whose edge reaches within it still moves.
fn beyond_sway(at: [f64; 3], radius: f32, sway: f32, camera: [f64; 3]) -> bool {
    if sway <= 0.0 {
        return false;
    }
    let away = f64::from(sway) + f64::from(radius);
    (at[0] - camera[0]).powi(2) + (at[1] - camera[1]).powi(2) + (at[2] - camera[2]).powi(2)
        > away * away
}

/// The main directional light's shadows in one frame: its cascades, fitted to the camera's view,
/// and what its shadow passes need.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ShadowFrame {
    pub cascades: Cascades,
    pub settings: ShadowSettings,
    /// The camera's cell, and its position in the cell: the cascades' matrices take positions
    /// relative to it.
    pub camera: CellPosition,
    /// The light's layer mask, which selects the casters.
    pub layers: u32,
    /// The cascades that draw in this frame, one bit each, the nearest in bit 0. The others keep
    /// what their layers hold.
    pub drawn: u32,
    /// True while the cascades may keep their still casters in a map of their own, and what that map
    /// does in this frame. [`ShadowSettings::kept`] tells which cascades have a layer in it.
    pub keeps_still: bool,
    pub still: StillMaps,
    /// How the shadow map stores depth.
    pub depth: CascadeDepth,
    /// The frame's clock, as the camera's view has it, which the vertex offsets of custom
    /// materials' casters read.
    pub clock: [f32; 4],
    /// The scene camera, which a masked custom material's surface reads where its caster runs:
    /// the matrices, planes, place and target size that the built-in values give.
    pub shading: ShadingCamera,
    /// The object whose shadow the light draws into a tile of its own, while it names one.
    pub hero: Option<HeroShadow>,
}

/// The shadow views that draw the casters' layout in a frame, whose rules pick the casters' levels
/// and patches: every cascade of `shadow`, which keeps its box between its draws, and each tile of
/// `tiles` that draws.
pub fn shadow_views<'a>(
    shadow: Option<&ShadowFrame>,
    tiles: &'a crate::shadow_tiles::ShadowTiles,
) -> impl Iterator<Item = ViewId> + 'a {
    let cascades = shadow.map_or(0, |shadow| shadow.cascades.count);
    (0..cascades).map(ViewId::cascade).chain(
        (0..crate::shadow_tiles::MAX_TILES)
            .filter(|&tile| tiles.frame(tile).is_some())
            .map(ViewId::tile),
    )
}

/// The frame of shadow view `view`: a cascade of `shadow`'s, or a tile of `tiles'` that draws in
/// the frame. `None` for a view that is neither.
pub fn shadow_view_frame(
    view: ViewId,
    shadow: Option<&ShadowFrame>,
    tiles: &crate::shadow_tiles::ShadowTiles,
) -> Option<ViewFrame> {
    match (view.cascade_index(), view.tile_index()) {
        (Some(cascade), _) => {
            let shadow = shadow.filter(|shadow| cascade < shadow.cascades.count)?;
            Some(shadow.view_frame(cascade))
        }
        (None, Some(tile)) => tiles.frame(tile).copied(),
        (None, None) => None,
    }
}

/// The camera that a light's view shades for, as a masked custom material's caster reads it: the
/// camera's view-projection, view and projection matrices, the size of its render target in pixels
/// with one over each, its place as a homogeneous point, its near and far distances with the rest
/// of its range values, and its cell. The view's own fields belong to the light, so the surface
/// function would otherwise place its fragment in the shadow map's pixels and read the light where
/// it reads the camera.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ShadingCamera {
    /// The matrix from positions relative to the camera to its clip space.
    pub view_proj: Mat4,
    /// The camera's view matrix, which looks down -z.
    pub view: Mat4,
    /// The camera's projection matrix, with the engine's reversed depth.
    pub projection: Mat4,
    /// The camera's render target's size in pixels, and one over each.
    pub target: [f32; 4],
    /// The camera's place as a homogeneous point, as its view's `camera_position` holds it.
    pub eye: [f32; 4],
    /// The camera's near and far distances, then the rest of its range values.
    pub range: [f32; 4],
    /// The camera's cell, whose absolute position is the world's position that the built-in values
    /// give as `camera.position`.
    pub camera: CellPosition,
}

impl ShadingCamera {
    /// The camera of `frame`, as a light's view gives it to a material.
    pub fn of(frame: &ViewFrame) -> Self {
        Self {
            view_proj: multiply(&frame.uniform.projection, &frame.uniform.view),
            view: frame.uniform.view,
            projection: frame.uniform.projection,
            target: frame.uniform.camera_target,
            eye: frame.uniform.camera_position,
            range: frame.uniform.camera_range,
            camera: frame.camera,
        }
    }
}

impl ShadowFrame {
    /// True when `cascade` draws its layer in this frame.
    pub fn draws(&self, cascade: usize) -> bool {
        cascade < self.cascades.count && self.drawn & (1 << cascade) != 0
    }

    /// The lens of a cascade's view, by which its casters pick their levels and patches in its
    /// texels. A cascade's box keeps its size while the camera moves and turns, so its choice
    /// stays the same between its draws.
    pub fn lens(&self, cascade: usize) -> LightLens {
        LightLens::Parallel {
            texel: self.cascades.cascades[cascade].texel,
        }
    }

    /// The values of a cascade's view: its matrix, its culling frustum, which has no plane on the
    /// light's side, and its depth, which runs from the box's face toward the light. Its culling
    /// moves sources by the offsets from the camera, as the camera's view does. Its camera is the
    /// light, far away, so its position is the direction toward the light, and its target is the
    /// layer, whose texels the casters' offset counts.
    pub fn view_frame(&self, cascade: usize) -> ViewFrame {
        let cascade = &self.cascades.cascades[cascade];
        // Clip depth falls from 1 at the light's face to 0 over the box's length in meters.
        let m = &cascade.view_proj;
        let length = 1.0 / cascade.depth_per_meter;
        let depth = ViewDepth {
            row: [-m[2], -m[6], -m[10], 1.0 - m[14]].map(|v| v * length),
            near: 0.0,
            far: length,
            perspective: false,
        };
        let [x, y, z] = [m[2], m[6], m[10]].map(|v| v * length);
        let size = self.settings.map_size.max(1) as f32;
        ViewFrame {
            uniform: FrameUniform {
                view_proj: cascade.view_proj,
                camera_position: [x, y, z, 0.0],
                target_size: [size, size, 1.0 / size, 1.0 / size],
                clock: self.clock,
                camera_world: camera_world(self.camera),
                // The scene camera, which a material's surface reads where its caster runs.
                view: self.shading.view,
                projection: self.shading.projection,
                camera_range: self.shading.range,
                camera_view_proj: self.shading.view_proj,
                camera_target: self.shading.target,
                camera_eye: self.shading.eye,
                ..FrameUniform::default()
            },
            frustum: cascade.frustum,
            camera: self.camera,
            depth,
            layers: self.layers,
        }
    }

    /// The uniform block that receivers read.
    pub fn uniform(&self) -> ShadowUniform {
        ShadowUniform::new(
            &self.cascades,
            &self.settings,
            self.depth,
            self.hero.is_some(),
        )
    }

    /// The cascades whose receivers read the map of the highest casters, and the parts they read.
    pub(crate) fn short_searches(&self) -> ShortSearches {
        ShortSearches::of(&self.cascades, &self.settings, self.hero.is_some())
    }
}

/// The world position of the camera that a shadow view's sources are relative to, as a view's
/// uniform block holds it, which the built-in values of custom materials' casters read.
pub(crate) fn camera_world(camera: CellPosition) -> [f32; 4] {
    let [x, y, z] = camera.absolute().map(|v| v as f32);
    [x, y, z, 0.0]
}

/// How the cascades' shadow map stores depth. Each cascade's depth runs from 0 to 1 over its box,
/// whose length toward the light is fixed by its sphere and its margin, not by the map's size.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CascadeDepth {
    /// 16-bit unsigned normalized depth: half the memory and half the bandwidth of 32-bit floats,
    /// as Filament, Unity's URP and Godot store their cascades. One step of depth is the box's
    /// length over 65,535: 14 mm in a far cascade 200 m out, so receivers floor their bias toward
    /// the light and their plane's margin at [`DEPTH_STEPS_FLOOR`] steps.
    #[default]
    Unorm16,
    /// 32-bit float depth, kept to compare the two formats on a device.
    Float32,
}

/// The steps of 16-bit depth from a cascade's far face to its face toward the light.
const DEPTH_STEPS: f32 = 65_535.0;

/// The fewest steps of the cascade's stored depth that a receiver's bias toward the light and its
/// plane's margin cover, so that the rounding of a caster's stored depth never shadows the
/// receiver that it lies under.
pub const DEPTH_STEPS_FLOOR: f32 = 1.5;

impl CascadeDepth {
    /// The format of `bits` bits per texel: 32-bit floats for 32, and 16-bit depth otherwise.
    pub const fn from_bits(bits: u32) -> Self {
        if bits == 32 {
            CascadeDepth::Float32
        } else {
            CascadeDepth::Unorm16
        }
    }

    /// The bytes of a texel.
    pub const fn texel_bytes(self) -> u32 {
        match self {
            CascadeDepth::Unorm16 => 2,
            CascadeDepth::Float32 => 4,
        }
    }

    /// The draw list's depth format.
    pub const fn format(self) -> u32 {
        match self {
            CascadeDepth::Unorm16 => format::DEPTH16_UNORM,
            CascadeDepth::Float32 => format::DEPTH32_FLOAT,
        }
    }

    /// The step between two stored depths, in the cascade's depth from 0 to 1, or 0 for floats.
    /// A float stores the depths near receivers finer than the plane's margin needs.
    pub const fn step(self) -> f32 {
        match self {
            CascadeDepth::Unorm16 => 1.0 / DEPTH_STEPS,
            CascadeDepth::Float32 => 0.0,
        }
    }

    /// What the cascades' shadow passes draw into: a depth texture of this format with one
    /// sample, and no color.
    pub const fn targets(self) -> PassTargets {
        PassTargets {
            color_format: format::NONE,
            depth_format: self.format(),
            samples: 1,
            permutation: 0,
            mask_format: format::NONE,
        }
    }
}

/// What the shadow tint passes draw into: linear transmitted color with eight bits a channel, and
/// their own depth buffer. One copy serves every cascade and shadow tile, whichever sizes their
/// depth maps have.
pub const TINT_TARGETS: PassTargets = PassTargets {
    color_format: format::RGBA8_UNORM,
    depth_format: format::DEPTH32_FLOAT,
    samples: 1,
    permutation: 0,
    mask_format: format::NONE,
};

/// The key of the shadow tint pipeline beside a caster's depth key: the tint template for the
/// engine's depth templates, or the template's own tint caster build.
pub const fn tint_caster_key(key: DrawKey) -> DrawKey {
    let template = match key.template {
        template::SHADOW_DEPTH => template::SHADOW_TINT,
        template::SHADOW_CUTOUT => template::SHADOW_TINT_CUTOUT,
        template::SHADOW_CUTOUT_MAP => template::SHADOW_TINT_CUTOUT_MAP,
        template
            if template >= template::CUSTOM_FIRST
                || template == template::INSTANCED_STANDARD_MAPS =>
        {
            return DrawKey {
                permutation: key.permutation | permutation::TINT,
                ..key
            };
        }
        _ => template::SHADOW_TINT,
    };
    DrawKey { template, ..key }
}

/// The shadow passes that shadow casters draw into in a frame, each while its kind of shadow is
/// on: the cascades' and the shadow atlas's tiles. The two can store depth in different formats,
/// and a pipeline draws into one format only, so a caster has a pipeline for each.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CasterPasses {
    /// The cascades' targets while the main directional light casts shadows.
    pub cascades: Option<PassTargets>,
    /// The tiles' targets while a point or spot light casts shadows.
    pub tiles: Option<PassTargets>,
    /// The tint pass's targets while some material casts a tinted shadow.
    pub tint: Option<PassTargets>,
    /// True while a cascade keeps its still casters in a map of their own, so the casters'
    /// layout holds the still ones and the moving ones in buckets of their own.
    pub keeps_still: bool,
}

impl CasterPasses {
    /// True while any light casts shadows, so receivers read the shadow maps.
    pub const fn any(&self) -> bool {
        self.cascades.is_some() || self.tiles.is_some()
    }

    /// The ids of the pipelines that draw a caster with `key` into the cascades, into the tiles
    /// and into the shadow tint map, or 0 for a pass that is off. Where both depth passes store
    /// the same format, the two are one.
    pub fn pipelines(&self, cache: &mut PipelineCache, key: DrawKey) -> (u32, u32, u32) {
        let tint = self
            .tint
            .map_or(0, |t| cache.id(tint_caster_key(key).in_pass(t)));
        let cascades = self.cascades.map_or(0, |t| cache.id(key.in_pass(t)));
        let tiles = self.tiles.map_or(0, |t| cache.id(key.in_pass(t)));
        (cascades, tiles, tint)
    }
}

/// Records the creation of the cascades' uniform block under `uniform`, of the comparison sampler
/// of the shadow atlas under `sampler`, and of the sampler that reads four texels of the shadow
/// map at once under `texels`, where the frame builder's shaders have such reads. Every scene
/// view's frame group binds them.
/// Records the creation of the shadow settings' uniform block, which holds the cascades and the
/// tiles, and of the sampler: linear comparisons, clamped at the edges.
pub(crate) fn create_objects(
    list: &mut DrawList,
    uniform: u32,
    sampler: u32,
    texels: Option<u32>,
) -> Result<(), RecordError> {
    list.push(
        Op::CreateBuffer,
        &[
            uniform,
            SHADOW_SETTINGS_BYTES,
            buffer_usage::UNIFORM | buffer_usage::COPY_DST,
        ],
    )?;
    // Reversed depth: a point is lit where its depth is at least the caster's, nearer the light.
    // The linear filters blend the comparisons of the four nearest texels.
    clamp_sampler(
        list,
        sampler,
        address::CLAMP_TO_EDGE,
        LINEAR_LEVEL,
        0.0,
        compare::GREATER_EQUAL,
    )?;
    // The receivers compare each texel of the shadow map with a depth of their own, so they read
    // the texels' depths unfiltered.
    if let Some(texels) = texels {
        clamp_sampler(
            list,
            texels,
            address::CLAMP_TO_EDGE,
            NEAREST_TEXELS,
            0.0,
            compare::NONE,
        )?;
    }
    Ok(())
}

/// Uploads a frame's cascades into the uniform block `uniform`.
pub(crate) fn upload(
    list: &mut DrawList,
    arena: &mut UploadArena,
    uniform: u32,
    shadow: &ShadowFrame,
) -> Result<(), RecordError> {
    let (at, bytes) = arena.push(shadow.uniform().as_bytes())?;
    list.push(Op::WriteBuffer, &[uniform, 0, at, bytes])?;
    Ok(())
}

/// The share of the shadow distance over which shadows fade out.
pub const FADE_SHARE: f32 = 0.1;

/// The cascades as receivers read them, laid out as the shaders' `ShadowCascades` structure.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ShadowUniform {
    /// Each cascade's matrix from positions relative to the camera into its clip space.
    pub view_proj: [Mat4; MAX_CASCADES],
    /// Where each cascade's slice ends along the camera's view. Past the last, nothing is
    /// shadowed.
    pub ends: [f32; MAX_CASCADES],
    /// The camera's scaled forward axis, then the cascade count plus sixteenths: the mask of the
    /// cascades whose soft edges search less (`ShortSearches` in `sun_reach.rs`).
    pub forward: [f32; 4],
    /// The size in meters of one texel of each cascade's layer.
    pub texels: [f32; MAX_CASCADES],
    /// The light's bias toward the light and its normal bias, in meters, then 1 when receivers pick
    /// their cascade by their distance from the camera, or 0 by their distance along its view, and
    /// the share of its shadow that the light draws, from 0 to 1.
    pub biases: [f32; 4],
    /// The texels on each side of each layer and the size of one texel in texture coordinates,
    /// then the texels on each side of the filter's square, and the step between two stored
    /// depths ([`CascadeDepth::step`]).
    pub kernel: [f32; 4],
    /// The camera that draws, relative to the camera that fitted the cascades
    /// ([`Cascades::origin`]), then the soft edges' values ([`ShadowSettings::soft`]), or 0.
    pub origin: [f32; 4],
    /// Where each cascade's band starts ([`Cascade::band`]). Past it, a receiver blends the
    /// cascade's shadow with the next one's.
    pub bands: [f32; MAX_CASCADES],
}

const _: () = assert!(std::mem::size_of::<ShadowUniform>() == SHADOW_UNIFORM_BYTES as usize);

impl ShadowUniform {
    /// The uniform of a frame's cascades, with the biases and the filter of `settings`, read from
    /// a shadow map that stores `depth`. `hero` says whether the light names a hero shadow.
    pub fn new(
        cascades: &Cascades,
        settings: &ShadowSettings,
        depth: CascadeDepth,
        hero: bool,
    ) -> Self {
        let map_size = settings.map_size.max(1) as f32;
        let mut uniform = ShadowUniform {
            forward: [
                cascades.forward[0],
                cascades.forward[1],
                cascades.forward[2],
                cascades.count as f32
                    + ShortSearches::of(cascades, settings, hero).receivers as f32 / 16.0,
            ],
            biases: [
                settings.bias,
                settings.normal_bias,
                f32::from(u8::from(cascades.by_distance)),
                settings.intensity.clamp(0.0, 1.0),
            ],
            kernel: [
                map_size,
                1.0 / map_size,
                settings.filter as f32,
                depth.step(),
            ],
            origin: [
                cascades.origin[0],
                cascades.origin[1],
                cascades.origin[2],
                settings.soft(),
            ],
            ..Self::default()
        };
        let last = cascades.used().last().map_or(0.0, |c| c.end);
        uniform.ends = [last; MAX_CASCADES];
        uniform.bands = [last; MAX_CASCADES];
        for (k, cascade) in cascades.used().iter().enumerate() {
            uniform.view_proj[k] = cascade.view_proj;
            uniform.ends[k] = cascade.end;
            uniform.bands[k] = cascade.band;
            uniform.texels[k] = cascade.texel;
        }
        uniform
    }

    /// The uniform as bytes, for an upload.
    pub fn as_bytes(&self) -> &[u8] {
        // SAFETY: the struct is `repr(C)` and made only of `f32`s, so it has no padding, and any
        // bytes of it are initialized.
        unsafe {
            std::slice::from_raw_parts(
                (self as *const Self).cast::<u8>(),
                std::mem::size_of::<Self>(),
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::{Orthographic, Perspective};
    use null3d_core::jobs::JobSystem;
    use null3d_core::layers::DEFAULT_LAYERS;
    use null3d_core::scene::Command;

    const PERSPECTIVE: Perspective = Perspective {
        fov_degrees: 60.0,
        near: 0.1,
        far: 1000.0,
        shift: [0.0; 2],
    };
    const LENS: Lens = Lens::Perspective(PERSPECTIVE);

    const SETTINGS: ShadowSettings = ShadowSettings {
        cascades: 3,
        map_size: 2048,
        bias: 1.0,
        normal_bias: 1.0,
        distance: 200.0,
        filter: 3,
        blend: DEFAULT_BLEND,
        intensity: 1.0,
        angular_size: 0.0,
        soft_taps: 0,
        kept: 0,
    };

    /// The cascades of a camera at the world's origin.
    fn fit(
        camera: &Affine,
        lens: &Lens,
        aspect: f32,
        direction: [f32; 3],
        settings: &ShadowSettings,
    ) -> Cascades {
        fit_cascades(camera, [0.0; 3], lens, aspect, direction, settings)
    }

    /// A camera 5 m up, looking along -z and 20 degrees down, at the origin of the shaders' space.
    fn camera() -> Affine {
        turned(0.0)
    }

    /// The same camera turned by `yaw` degrees about the world's up.
    fn turned(yaw: f32) -> Affine {
        let (s, c) = (-20f32).to_radians().sin_cos();
        let (sy, cy) = yaw.to_radians().sin_cos();
        // The yaw about +Y, after the pitch about +X.
        [
            cy,
            sy * s,
            sy * c,
            0.0,
            0.0,
            c,
            -s,
            5.0,
            -sy,
            cy * s,
            cy * c,
            0.0,
        ]
    }

    /// A position relative to the camera through a column-major matrix, after the divide by w.
    fn project(m: &Mat4, p: [f32; 3]) -> [f32; 3] {
        let w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
        std::array::from_fn(|row| {
            (m[row] * p[0] + m[4 + row] * p[1] + m[8 + row] * p[2] + m[12 + row]) / w
        })
    }

    /// A point of the camera's view at `distance` along it, at (`sx`, `sy`) across the view,
    /// where -1 and 1 are the view's edges.
    fn view_point(camera: &Affine, aspect: f32, distance: f32, sx: f32, sy: f32) -> [f32; 3] {
        view_point_of(&LENS, camera, aspect, distance, sx, sy)
    }

    /// The same point of a view through `lens`.
    fn view_point_of(
        lens: &Lens,
        camera: &Affine,
        aspect: f32,
        distance: f32,
        sx: f32,
        sy: f32,
    ) -> [f32; 3] {
        let (x, y) = view_corner(lens, aspect, distance, sx, sy);
        std::array::from_fn(|k| {
            x * camera[k * 4] + y * camera[k * 4 + 1] - distance * camera[k * 4 + 2]
        })
    }

    const DOWN_AND_ACROSS: [f32; 3] = [-0.408_248_3, -0.816_496_6, -0.408_248_3];

    #[test]
    fn the_hero_s_box_holds_the_object_and_the_place_its_shadow_lands() {
        let center = [3.0, 1.5, -2.0];
        let radius = 0.8;
        let hero = HeroBox::fit(DOWN_AND_ACROSS, center, radius);
        assert_eq!(hero.half, radius);
        assert_eq!(hero.toward, radius);
        assert_eq!(hero.away, radius * (1.0 + HERO_REACH));
        // The object's own sphere lies inside it, and so does a surface where its shadow lands,
        // along the light past the object.
        let along = DOWN_AND_ACROSS.map(f64::from);
        let at = |metres: f64| std::array::from_fn(|k| center[k] + along[k] * metres);
        assert!(hero.touches(center, radius), "{hero:?} {center:?} {radius}");
        assert!(hero.touches(at(f64::from(radius) * 2.0), 0.1));
        // A sphere far across the light, or far past where the shadow lands, does not.
        let across = hero.axes[0].map(f64::from);
        let beside = std::array::from_fn(|k| center[k] + across[k] * (radius as f64 * 3.0));
        assert!(!hero.touches(beside, 0.1));
        assert!(!hero.touches(at(-(f64::from(radius) * f64::from(HERO_REACH + 3.0))), 0.1));
    }

    /// The lens of the hero demo's wide window, and the shadow distance that its sun names.
    const DEMO_LENS: Lens = Lens::Perspective(Perspective {
        fov_degrees: 42.0,
        near: 0.05,
        far: 1000.0,
        shift: [0.0; 2],
    });
    const DEMO_DISTANCE: f32 = 60.0;
    /// The radius of the bounding sphere that the demo gives its car to hold the whole vehicle.
    const CAR_RADIUS: f32 = 2.2;

    #[test]
    fn the_hero_s_tile_holds_four_times_the_cascades_texels_at_ten_metres_on_every_preset() {
        // Each preset's cascades, map size and default hero tile size, as the quality settings
        // give them. The cascade that holds 10 m is the comparison: a short shadow distance ends
        // the first cascade before 10 m, and a receiver there reads the next one.
        for (preset, cascades, map_size, hero_size) in [
            ("Low", 2, 1024, 1024),
            ("Medium", 3, 2048, 2048),
            ("High", 3, 2048, 2048),
            ("Ultra", 4, 4096, 4096),
        ] {
            let settings = ShadowSettings {
                cascades,
                map_size,
                distance: DEMO_DISTANCE,
                ..SETTINGS
            };
            let fitted = fit(
                &camera(),
                &DEMO_LENS,
                16.0 / 9.0,
                DOWN_AND_ACROSS,
                &settings,
            );
            let near = fitted
                .used()
                .iter()
                .find(|cascade| cascade.end > 10.0)
                .expect("the cascades reach 10 m");
            let hero = HeroBox::fit(DOWN_AND_ACROSS, [0.0, 1.0, 10.0], CAR_RADIUS).texel(hero_size);
            assert!(
                hero * 4.0 <= near.texel,
                "{preset}: the hero's texel {hero} m against the cascade's {} m",
                near.texel
            );
        }
    }

    #[test]
    fn a_bigger_hero_object_needs_a_bigger_tile_for_the_same_detail() {
        // The ratio is the hero tile's texels over the object's width, so a tile that keeps a
        // car's shadow at four times the cascades' has to grow with the object. The presets give
        // each size a tile of its own: this guards that the setting, not the preset's light tile
        // size, decides the detail.
        let settings = ShadowSettings {
            cascades: 3,
            map_size: 2048,
            distance: DEMO_DISTANCE,
            ..SETTINGS
        };
        let fitted = fit(
            &camera(),
            &DEMO_LENS,
            16.0 / 9.0,
            DOWN_AND_ACROSS,
            &settings,
        );
        let near = fitted
            .used()
            .iter()
            .find(|cascade| cascade.end > 10.0)
            .expect("the cascades reach 10 m");
        let texel = |radius: f32, size: u32| {
            HeroBox::fit(DOWN_AND_ACROSS, [0.0, 1.0, 10.0], radius).texel(size)
        };
        // The car's 4.4 m sphere keeps four times the detail at 2,048 texels, and a sphere twice
        // its size needs 4,096 for the same ratio.
        assert!(texel(CAR_RADIUS, 2048) * 4.0 <= near.texel);
        assert!(texel(CAR_RADIUS * 2.0, 4096) * 4.0 <= near.texel);
    }

    #[test]
    fn cascades_seen_from_another_camera_keep_their_boxes_and_their_distances() {
        let fitted = [3.0, 0.0, -2.0];
        let drawing = [-10.0, 20.0, 15.0];
        let mut cascades = fit_cascades(&camera(), fitted, &LENS, 1.5, DOWN_AND_ACROSS, &SETTINGS);
        let own = cascades;
        cascades.seen_from(fitted, drawing, SETTINGS.map_size);
        // A point of the fitting camera's view, relative to each camera.
        let point = view_point(&camera(), 1.5, 12.0, 0.3, -0.2);
        let from_drawing: [f32; 3] =
            std::array::from_fn(|k| point[k] + (fitted[k] - drawing[k]) as f32);
        for (seen, own) in cascades.used().iter().zip(own.used()) {
            assert_eq!(seen.bounds, own.bounds);
            let [a, b] = [
                project(&own.view_proj, point),
                project(&seen.view_proj, from_drawing),
            ];
            for k in 0..3 {
                assert!((a[k] - b[k]).abs() < 1e-4, "{a:?} {b:?}");
            }
        }
        // The position relative to the fitting camera, so its distance from that camera and along
        // its view, comes out the same from either camera.
        let seen = |p: [f32; 3], origin: [f32; 3]| -> [f32; 3] {
            std::array::from_fn(|k| p[k] + origin[k])
        };
        let [a, b] = [seen(point, own.origin), seen(from_drawing, cascades.origin)];
        for k in 0..3 {
            assert!((a[k] - b[k]).abs() < 1e-4, "{a:?} {b:?}");
        }
        assert_eq!(own.origin, [0.0; 3]);
        let uniform = ShadowUniform::new(&cascades, &SETTINGS, CascadeDepth::default(), false);
        assert_eq!(uniform.origin[..3], cascades.origin);
    }

    #[test]
    fn splits_grow_with_distance_and_the_last_ends_at_the_shadow_distance() {
        for count in 1..=MAX_CASCADES {
            let splits = split_distances(0.1, 200.0, count, SPLIT_LAMBDA);
            assert_eq!(splits[count - 1], 200.0);
            let mut before = 0.1;
            for &split in &splits[..count] {
                assert!(split > before, "{splits:?}");
                before = split;
            }
        }
        // Each split blends the even spread and the logarithmic one, so near slices are shorter
        // than far ones.
        for lambda in [0.0, 0.5, SPLIT_LAMBDA, 1.0] {
            let splits = split_distances(0.1, 200.0, 3, lambda);
            for (i, &split) in splits[..2].iter().enumerate() {
                let share = (i + 1) as f32 / 3.0;
                let even = 0.1 + 199.9 * share;
                let logarithmic = 0.1 * 2000f32.powf(share);
                let blend = lambda * logarithmic + (1.0 - lambda) * even;
                assert!((split - blend).abs() < 1e-3, "{lambda}: {splits:?}");
            }
        }
        let splits = split_distances(0.1, 200.0, 3, SPLIT_LAMBDA);
        assert!(splits[0] < splits[1] - splits[0], "{splits:?}");
    }

    #[test]
    fn every_point_of_each_slice_lands_inside_its_cascade() {
        let orthographic = Lens::Orthographic(Orthographic {
            height: 30.0,
            width: None,
            center: [2.0, -1.0],
            near: -10.0,
            far: 300.0,
            shift: [0.0; 2],
        });
        for (lens, near) in [(LENS, PERSPECTIVE.near), (orthographic, -10.0)] {
            slices_land_inside(&lens, near);
        }
    }

    #[test]
    fn a_shifted_view_s_slices_land_inside_its_cascades_and_its_spheres_hold_their_corners() {
        let perspective = Lens::Perspective(Perspective {
            shift: [0.4, -0.3],
            ..PERSPECTIVE
        });
        let orthographic = Lens::Orthographic(Orthographic {
            height: 30.0,
            width: None,
            center: [2.0, -1.0],
            near: -10.0,
            far: 300.0,
            shift: [-0.5, 0.25],
        });
        for (lens, near) in [(perspective, PERSPECTIVE.near), (orthographic, -10.0)] {
            slices_land_inside(&lens, near);
        }
        // Each slice's sphere holds the eight corners of the slice, and its center lies off the
        // axis, toward the shifted view.
        let aspect = 16.0 / 9.0;
        for (start, end) in [(0.1, 5.0), (5.0, 40.0), (40.0, 200.0)] {
            let ([x, y, along], radius) = slice_sphere(&perspective, aspect, start, end);
            assert!(x > 0.0 && y < 0.0, "({x}, {y})");
            for distance in [start, end] {
                for (sx, sy) in [(-1.0, -1.0), (-1.0, 1.0), (1.0, -1.0), (1.0, 1.0)] {
                    let (cx, cy) = view_corner(&perspective, aspect, distance, sx, sy);
                    let reach =
                        ((cx - x).powi(2) + (cy - y).powi(2) + (distance - along).powi(2)).sqrt();
                    assert!(
                        reach <= radius * (1.0 + 1e-5),
                        "{distance}: {reach} > {radius}"
                    );
                }
            }
        }
        // Without a shift, the sphere sits on the axis, as it always has.
        let ([x, y, _], _) = slice_sphere(&LENS, aspect, 5.0, 40.0);
        assert_eq!((x, y), (0.0, 0.0));
    }

    /// Checks that every point of each slice of a view through `lens`, from `near` on, lands
    /// inside its cascade.
    fn slices_land_inside(lens: &Lens, near: f32) {
        let camera = camera();
        let aspect = 16.0 / 9.0;
        let cascades = fit(&camera, lens, aspect, DOWN_AND_ACROSS, &SETTINGS);
        assert_eq!(cascades.count, 3);
        let mut start = near;
        for cascade in cascades.used() {
            for step in 0..=4 {
                let distance = start + (cascade.end - start) * step as f32 / 4.0;
                for sx in [-1.0, -0.3, 0.0, 1.0] {
                    for sy in [-1.0, 0.5, 1.0] {
                        let p = view_point_of(lens, &camera, aspect, distance, sx, sy);
                        let [x, y, depth] = project(&cascade.view_proj, p);
                        let inside = |v: f32| (-1.0 - 1e-4..=1.0 + 1e-4).contains(&v);
                        assert!(inside(x) && inside(y), "{p:?} -> ({x}, {y})");
                        assert!((-1e-4..1.0).contains(&depth), "{p:?} -> depth {depth}");
                        assert!(cascade.frustum.contains_sphere(p[0], p[1], p[2], 1e-3));
                        // The forward axis gives the distance along the view.
                        let along = dot(p, cascades.forward);
                        assert!((along - distance).abs() < distance.abs() * 1e-4 + 1e-4);
                    }
                }
            }
            start = cascade.end;
        }
    }

    #[test]
    fn casters_toward_the_light_stay_and_casters_beside_or_behind_the_box_go() {
        let camera = camera();
        let cascades = fit(&camera, &LENS, 1.5, DOWN_AND_ACROSS, &SETTINGS);
        let cascade = &cascades.cascades[0];
        let middle = view_point(&camera, 1.5, cascade.end / 2.0, 0.0, 0.0);
        let toward_light = |meters: f32| -> [f32; 3] {
            std::array::from_fn(|k| middle[k] - DOWN_AND_ACROSS[k] * meters)
        };
        // Between the light and the slice, however far: kept, and in front of the slice.
        for meters in [1.0, 50.0, 1.0e5] {
            let p = toward_light(meters);
            assert!(
                cascade.frustum.contains_sphere(p[0], p[1], p[2], 0.5),
                "{meters} m"
            );
        }
        let slice_depth = project(&cascade.view_proj, middle)[2];
        assert!(project(&cascade.view_proj, toward_light(1.0))[2] > slice_depth);
        // Past the far face, away from the light: culled.
        let behind = toward_light(-1.0e4);
        assert!(
            !cascade
                .frustum
                .contains_sphere(behind[0], behind[1], behind[2], 1.0)
        );
        // Beside the box, across the light: culled.
        let [x, _, _] = light_axes(DOWN_AND_ACROSS);
        let beside: [f32; 3] = std::array::from_fn(|k| middle[k] + x[k] * 1.0e3);
        assert!(
            !cascade
                .frustum
                .contains_sphere(beside[0], beside[1], beside[2], 1.0)
        );
    }

    #[test]
    fn the_shadow_distance_and_the_far_plane_end_the_last_cascade() {
        let camera = camera();
        let near_far = Lens::Perspective(Perspective {
            far: 50.0,
            shift: [0.0; 2],
            ..PERSPECTIVE
        });
        for (lens, end) in [(LENS, 200.0), (near_far, 50.0)] {
            let cascades = fit(&camera, &lens, 1.0, DOWN_AND_ACROSS, &SETTINGS);
            assert_eq!(cascades.used().last().unwrap().end, end);
        }
        // Cascade counts outside 1 to 4 clamp.
        for (asked, count) in [(0, 1), (2, 2), (9, MAX_CASCADES)] {
            let settings = ShadowSettings {
                cascades: asked,
                ..SETTINGS
            };
            let cascades = fit(&camera, &LENS, 1.0, DOWN_AND_ACROSS, &settings);
            assert_eq!(cascades.count, count);
        }
    }

    #[test]
    fn a_light_straight_down_and_a_scaled_camera_fit_as_well() {
        // A camera turned a quarter about +Y and scaled by 2: its view sees twice as far.
        let camera: Affine = [0.0, 0.0, 2.0, 0.0, 0.0, 2.0, 0.0, 0.0, -2.0, 0.0, 0.0, 0.0];
        let cascades = fit(&camera, &LENS, 1.0, [0.0, -1.0, 0.0], &SETTINGS);
        for cascade in cascades.used() {
            assert!(cascade.view_proj.iter().all(|v| v.is_finite()));
        }
        // The camera looks along -x, and 10 m along its view is 20 m out.
        let p = [-20.0, 0.0, 0.0];
        assert!((dot(p, cascades.forward) - 10.0).abs() < 1e-4);
    }

    #[test]
    fn the_uniform_holds_the_biases_in_meters_and_each_cascade_s_texel() {
        let cascades = fit(&camera(), &LENS, 1.5, DOWN_AND_ACROSS, &SETTINGS);
        let settings = ShadowSettings {
            bias: 2.0,
            normal_bias: 0.5,
            intensity: 0.25,
            ..SETTINGS
        };
        let uniform = ShadowUniform::new(&cascades, &settings, CascadeDepth::Unorm16, false);
        assert_eq!(uniform.forward[3], 3.0);
        assert_eq!(uniform.as_bytes().len(), SHADOW_UNIFORM_BYTES as usize);
        assert_eq!(uniform.biases, [2.0, 0.5, 1.0, 0.25]);
        for (k, cascade) in cascades.used().iter().enumerate() {
            assert_eq!(uniform.view_proj[k], cascade.view_proj);
            assert_eq!(uniform.ends[k], cascade.end);
            assert_eq!(uniform.texels[k], cascade.texel);
        }
        // Far cascades have larger texels.
        let texels: Vec<f32> = cascades.used().iter().map(|c| c.texel).collect();
        assert!(
            texels.windows(2).all(|pair| pair[0] < pair[1]),
            "{texels:?}"
        );
        // The unused cascade ends where the last one does.
        assert_eq!(uniform.ends[3], 200.0);
        // The filter's values follow the map size and the kernel, then the depth's step.
        assert_eq!(uniform.kernel, [2048.0, 1.0 / 2048.0, 3.0, 1.0 / 65_535.0]);
        let floats = ShadowUniform::new(&cascades, &settings, CascadeDepth::Float32, false);
        assert_eq!(floats.kernel[3], 0.0);
    }

    #[test]
    fn cascades_store_16_bit_depth_unless_32_bits_are_asked_for() {
        assert_eq!(CascadeDepth::default(), CascadeDepth::Unorm16);
        for (bits, depth, format) in [
            (16, CascadeDepth::Unorm16, format::DEPTH16_UNORM),
            (0, CascadeDepth::Unorm16, format::DEPTH16_UNORM),
            (32, CascadeDepth::Float32, format::DEPTH32_FLOAT),
        ] {
            assert_eq!(CascadeDepth::from_bits(bits), depth);
            assert_eq!(depth.targets().depth_format, format);
            assert_eq!(depth.targets().color_format, format::NONE);
        }
        // In the far cascade of 3 over 200 m, one 16-bit step is longer than the 1 cm that a
        // receiver's plane margin covers, so the floor of steps is what keeps acne away there.
        let cascades = fit(&camera(), &LENS, 16.0 / 9.0, DOWN_AND_ACROSS, &SETTINGS);
        let steps: Vec<f32> = cascades
            .used()
            .iter()
            .map(|c| CascadeDepth::Unorm16.step() / c.depth_per_meter)
            .collect();
        assert!(steps.windows(2).all(|pair| pair[0] < pair[1]), "{steps:?}");
        assert!(steps[0] < 0.01 && steps[2] > 0.01, "{steps:?}");
    }

    /// A hero shadow makes every receiver search, so the pass and the receivers must both hear of it:
    /// a part that one of them leaves out and the other reads would hold old casters.
    #[test]
    fn a_frame_s_hero_shadow_reaches_the_receivers_and_the_map_of_the_highest_casters() {
        let mut cascades = Cascades {
            count: 4,
            ..Cascades::default()
        };
        for (cascade, texel) in cascades
            .cascades
            .iter_mut()
            .zip([0.022, 0.047, 0.09, 0.245])
        {
            cascade.texel = texel;
        }
        let mut frame = ShadowFrame {
            keeps_still: false,
            still: StillMaps::default(),
            cascades,
            settings: ShadowSettings {
                cascades: 4,
                angular_size: 0.0093,
                soft_taps: 24,
                ..SETTINGS
            },
            camera: CellPosition::default(),
            layers: 1,
            drawn: 0b1111,
            depth: CascadeDepth::default(),
            clock: [0.0; 4],
            shading: ShadingCamera::default(),
            hero: None,
        };
        let choice = |frame: &ShadowFrame| {
            let short = frame.short_searches();
            (short.receivers, short.parts, frame.uniform().forward[3])
        };
        assert_eq!(choice(&frame), (0b0111, 0b0111, 4.0 + 7.0 / 16.0));
        frame.hero = Some(HeroShadow {
            bounds: HeroBox::fit([0.0, -1.0, 0.0], [0.0; 3], 1.0),
            size: 1024,
            layers: 1,
            bias: 0.01,
            normal_bias: 0.01,
        });
        assert_eq!(choice(&frame), (0, 0, 4.0));
    }

    #[test]
    fn each_cascade_s_pass_sees_the_light_as_its_camera_and_its_layer_as_its_target() {
        let frame = ShadowFrame {
            keeps_still: false,
            still: StillMaps::default(),
            cascades: fit(&camera(), &LENS, 1.5, DOWN_AND_ACROSS, &SETTINGS),
            settings: SETTINGS,
            camera: CellPosition::default(),
            layers: 1,
            drawn: 0b111,
            depth: CascadeDepth::default(),
            clock: [2.5, 0.016, 0.0, 0.0],
            shading: ShadingCamera {
                view_proj: std::array::from_fn(|k| k as f32),
                view: std::array::from_fn(|k| k as f32 + 20.0),
                projection: std::array::from_fn(|k| k as f32 + 40.0),
                target: [640.0, 360.0, 1.0 / 640.0, 1.0 / 360.0],
                eye: [0.0, 0.0, 0.0, 1.0],
                range: [0.1, 40.0, 0.0, 0.0],
                camera: CellPosition::default(),
            },
            hero: None,
        };
        let size = SETTINGS.map_size as f32;
        for (k, cascade) in frame.cascades.used().iter().enumerate() {
            let uniform = frame.view_frame(k).uniform;
            // Custom materials' casters read the frame's clock, as the camera's view has it.
            assert_eq!(uniform.clock, frame.clock);
            // And the camera's view-projection, target and place, not the light's.
            assert_eq!(uniform.camera_view_proj, frame.shading.view_proj);
            assert_eq!(uniform.camera_target, frame.shading.target);
            assert_eq!(uniform.camera_eye, frame.shading.eye);
            // The camera's own fields hold the scene camera, which the built-in `camera` reads.
            assert_eq!(uniform.view, frame.shading.view);
            assert_eq!(uniform.projection, frame.shading.projection);
            assert_eq!(uniform.camera_range, frame.shading.range);
            // The direction toward the light, as an orthographic camera's position gives it.
            let [x, y, z, w] = uniform.camera_position;
            let toward = DOWN_AND_ACROSS.map(|v| -v);
            assert!((x - toward[0]).abs() + (y - toward[1]).abs() + (z - toward[2]).abs() < 1e-5);
            assert_eq!(w, 0.0);
            assert_eq!(uniform.target_size, [size, size, 1.0 / size, 1.0 / size]);
            // The shadow depth shader's texel: two clip units over the texels across, in meters.
            let m = &cascade.view_proj;
            let row = (m[0] * m[0] + m[4] * m[4] + m[8] * m[8]).sqrt();
            let texel = 2.0 * uniform.target_size[2] / row;
            assert!(
                (texel / cascade.texel - 1.0).abs() < 1e-4,
                "{texel} {}",
                cascade.texel
            );
        }
    }

    /// A camera far from the world's origin, in its own cell, as the core places it.
    const FAR_OUT: [f64; 3] = [977.0 * 1024.0 + 3.3, 5.0, -2.0e5 - 0.7];

    #[test]
    fn every_cascade_reads_rows_relative_to_the_main_camera() {
        // A frame converts a feature-instance draw's world rows once, relative to the main camera,
        // and every shadow view reads those rows through its own light's matrix. That matrix takes
        // positions relative to the main camera, so the one conversion serves every view: a
        // conversion for each view would subtract the same position in each of them.
        let camera = CellPosition {
            cell: [7, -3, 11],
            local: [1.5, 0.25, -2.0],
        };
        let frame = ShadowFrame {
            keeps_still: false,
            still: StillMaps::default(),
            cascades: fit_cascades(
                &turned(0.0),
                camera.absolute(),
                &LENS,
                16.0 / 9.0,
                DOWN_AND_ACROSS,
                &SETTINGS,
            ),
            settings: SETTINGS,
            camera,
            layers: 1,
            drawn: 0b111,
            depth: CascadeDepth::default(),
            clock: [0.0; 4],
            shading: ShadingCamera::default(),
            hero: None,
        };
        // A point below the camera and in front of it, and the same point left in world
        // coordinates, as a draw that skipped the conversion would hand the shadow view.
        let relative = [0.0, -4.0, -6.0];
        let world: [f32; 3] = std::array::from_fn(|k| camera.absolute()[k] as f32 + relative[k]);
        let mut held = 0;
        for cascade in 0..SETTINGS.cascades as usize {
            let view = frame.view_frame(cascade);
            assert_eq!(
                view.camera, camera,
                "cascade {cascade} carries the main camera"
            );
            let [x, y, _] = project(&view.uniform.view_proj, relative);
            if x.abs() < 1.0 && y.abs() < 1.0 {
                held += 1;
            }
            let [x, y, _] = project(&view.uniform.view_proj, world);
            assert!(
                x.abs() > 1.0 || y.abs() > 1.0,
                "cascade {cascade} holds world rows, so its matrix takes them unconverted"
            );
        }
        assert!(held > 0, "a cascade holds the camera-relative point");
    }

    /// The texel of each cascade's layer that holds the world's point `point`, as fractions of
    /// texels, seen from a camera at `position` turned by `yaw` degrees, or `None` where the
    /// point is outside a cascade's box.
    fn texels_of(point: [f64; 3], position: [f64; 3], yaw: f32) -> Vec<Option<[f64; 2]>> {
        let cascades = fit_cascades(
            &turned(yaw),
            position,
            &LENS,
            16.0 / 9.0,
            DOWN_AND_ACROSS,
            &SETTINGS,
        );
        texels_in(&cascades, point, position)
    }

    /// The texel of each cascade of `cascades` that holds `point`, for a camera at `position`.
    fn texels_in(
        cascades: &Cascades,
        point: [f64; 3],
        position: [f64; 3],
    ) -> Vec<Option<[f64; 2]>> {
        let relative: [f32; 3] = std::array::from_fn(|k| (point[k] - position[k]) as f32);
        let size = f64::from(SETTINGS.map_size);
        cascades
            .used()
            .iter()
            .map(|cascade| {
                let [x, y, _] = project(&cascade.view_proj, relative);
                let inside = x.abs() < 0.99 && y.abs() < 0.99;
                inside.then(|| {
                    [
                        f64::from(x + 1.0) / 2.0 * size,
                        f64::from(y + 1.0) / 2.0 * size,
                    ]
                })
            })
            .collect()
    }

    /// Checks that each cascade puts `point` at the same place within a texel in every frame in
    /// which its box holds it, and that some cascade holds it in two frames at least.
    fn assert_still(point: [f64; 3], frames: &[Vec<Option<[f64; 2]>>]) {
        let mut compared = 0;
        for cascade in 0..SETTINGS.cascades as usize {
            let seen: Vec<[f64; 2]> = frames.iter().filter_map(|f| f[cascade]).collect();
            for texel in seen.iter().skip(1) {
                for axis in 0..2 {
                    let shift = (texel[axis] - seen[0][axis]).rem_euclid(1.0);
                    let shift = shift.min(1.0 - shift);
                    assert!(
                        shift < 2e-3,
                        "cascade {cascade}: {:?} then {texel:?}",
                        seen[0]
                    );
                }
                compared += 1;
            }
        }
        assert!(compared > 0, "no cascade held {point:?} twice");
    }

    #[test]
    fn a_turning_camera_keeps_each_box_s_size_and_its_texels_on_the_world_s_grid() {
        for position in [[0.0; 3], FAR_OUT] {
            let sizes = |yaw: f32| -> Vec<f32> {
                let camera = turned(yaw);
                let cascades =
                    fit_cascades(&camera, position, &LENS, 1.5, DOWN_AND_ACROSS, &SETTINGS);
                cascades.used().iter().map(|c| c.bounds.radius).collect()
            };
            let first = sizes(0.0);
            // A point on the ground 6 m ahead and one 40 m ahead, in the near and far cascades.
            for ahead in [6.0, 40.0] {
                let point = [position[0] + 1.3, position[1] - 5.0, position[2] - ahead];
                let frames: Vec<_> = (0..24)
                    .map(|step| {
                        let yaw = step as f32 * 0.37 - 4.0;
                        assert_eq!(sizes(yaw), first, "the boxes keep their size");
                        texels_of(point, position, yaw)
                    })
                    .collect();
                assert_still(point, &frames);
            }
        }
    }

    /// The depth of `point` in each cascade that holds it, in steps of 16-bit depth, for a camera
    /// at `position` turned by `yaw` degrees.
    fn depth_steps_of(point: [f64; 3], position: [f64; 3], yaw: f32) -> Vec<Option<f64>> {
        let cascades = fit_cascades(
            &turned(yaw),
            position,
            &LENS,
            16.0 / 9.0,
            DOWN_AND_ACROSS,
            &SETTINGS,
        );
        let relative: [f32; 3] = std::array::from_fn(|k| (point[k] - position[k]) as f32);
        cascades
            .used()
            .iter()
            .map(|cascade| {
                let [x, y, depth] = project(&cascade.view_proj, relative);
                (x.abs() < 0.99 && y.abs() < 0.99).then(|| f64::from(depth * DEPTH_STEPS))
            })
            .collect()
    }

    #[test]
    fn a_moving_camera_keeps_each_point_s_depth_on_the_same_part_of_a_16_bit_step() {
        for start in [[0.0; 3], FAR_OUT] {
            // A point on the ground 30 m ahead, in the second and third cascades.
            let point = [start[0] + 2.1, start[1] - 5.0, start[2] - 30.0];
            let frames: Vec<Vec<Option<f64>>> = (0..24)
                .map(|step| {
                    let step = f64::from(step);
                    let position = [start[0] + step * 0.071, start[1], start[2] - step * 0.113];
                    depth_steps_of(point, position, 10.0 + step as f32 * 0.37)
                })
                .collect();
            let mut compared = 0;
            for cascade in 0..SETTINGS.cascades as usize {
                let seen: Vec<f64> = frames.iter().filter_map(|f| f[cascade]).collect();
                for depth in seen.iter().skip(1) {
                    // The box moves in whole steps, so the point keeps its place within a step,
                    // up to the rounding of 32-bit floats near 1.
                    let shift = (depth - seen[0]).rem_euclid(1.0);
                    assert!(
                        shift.min(1.0 - shift) < 0.02,
                        "cascade {cascade}: {} then {depth}",
                        seen[0]
                    );
                    compared += 1;
                }
            }
            assert!(compared > 0);
        }
    }

    #[test]
    fn a_moving_camera_moves_each_box_in_whole_texels() {
        for start in [[0.0; 3], FAR_OUT] {
            let point = [start[0] + 2.1, start[1] - 5.0, start[2] - 12.0];
            let frames: Vec<_> = (0..24)
                .map(|step| {
                    let step = f64::from(step);
                    let position = [start[0] + step * 0.071, start[1], start[2] - step * 0.113];
                    texels_of(point, position, 10.0)
                })
                .collect();
            assert_still(point, &frames);
        }
    }

    #[test]
    fn the_near_cascade_draws_every_frame_and_far_cascades_take_turns() {
        let due = |frame: u32, interval: u32| -> Vec<usize> {
            (0..4)
                .filter(|&k| CascadeSchedule::due(frame, k, interval))
                .collect()
        };
        for frame in 0..8 {
            assert_eq!(due(frame, 1), [0, 1, 2, 3]);
        }
        // Every second frame: the first and third far cascades, then the second.
        assert_eq!(due(0, 2), [0, 1, 3]);
        assert_eq!(due(1, 2), [0, 2]);
        // Every fourth frame: each far cascade in a frame of its own.
        let turns: Vec<Vec<usize>> = (0..4).map(|frame| due(frame, 4)).collect();
        assert_eq!(turns, [vec![0, 1], vec![0, 2], vec![0, 3], vec![0]]);
        // Each far cascade draws once in every `interval` frames, for every interval.
        for interval in 1..=MAX_INTERVAL {
            for k in 1..MAX_CASCADES {
                let draws = (0..CYCLE)
                    .filter(|&f| CascadeSchedule::due(f, k, interval))
                    .count();
                assert_eq!(draws as u32, CYCLE / interval, "interval {interval}");
            }
        }
    }

    #[test]
    fn a_cascade_that_skips_a_frame_keeps_its_box_where_it_drew() {
        let settings = ShadowSettings {
            cascades: 4,
            ..SETTINGS
        };
        let fit_at = |position: [f64; 3], yaw: f32| {
            fit_cascades(
                &turned(yaw),
                position,
                &LENS,
                1.5,
                DOWN_AND_ACROSS,
                &settings,
            )
        };
        let mut schedule = CascadeSchedule::default();
        // The first frame draws every cascade, as no layer holds anything yet.
        let mut first = fit_at(FAR_OUT, 0.0);
        let fresh = first;
        assert_eq!(schedule.plan(&mut first, FAR_OUT, 2048, 4, still), 0b1111);
        assert_eq!(first, fresh);
        // The camera moves and turns a little: only the near cascade and the next in turn draw.
        let moved = [FAR_OUT[0] + 0.37, FAR_OUT[1], FAR_OUT[2] - 0.29];
        let mut second = fit_at(moved, 0.5);
        let fresh = second;
        assert_eq!(schedule.plan(&mut second, moved, 2048, 4, still), 0b0101);
        assert_eq!(second.cascades[0], fresh.cascades[0]);
        assert_eq!(second.cascades[2], fresh.cascades[2]);
        // The others keep the boxes of the first frame, with their own slices' ends, and map each
        // world point to where the first frame's matrices did.
        let point = [FAR_OUT[0] - 4.0, FAR_OUT[1] - 5.0, FAR_OUT[2] - 30.0];
        let (before, after) = (
            texels_in(&first, point, FAR_OUT),
            texels_in(&second, point, moved),
        );
        for k in [1, 3] {
            assert_eq!(second.cascades[k].bounds, first.cascades[k].bounds);
            assert_eq!(second.cascades[k].end, fresh.cascades[k].end);
            let (Some(a), Some(b)) = (before[k], after[k]) else {
                panic!("cascade {k} holds the point in both frames");
            };
            assert!(
                (a[0] - b[0]).abs() < 2e-3 && (a[1] - b[1]).abs() < 2e-3,
                "{a:?} {b:?}"
            );
        }
        // A new map size draws every cascade again, and so does a reset.
        assert_eq!(
            schedule.plan(&mut fit_at(moved, 25.0), moved, 1024, 4, still),
            0b1111
        );
        schedule.reset();
        assert_eq!(
            schedule.plan(&mut fit_at(moved, 25.0), moved, 1024, 4, still),
            0b1111
        );
    }

    /// No moving caster touches any box.
    fn still(_: &CascadeBox, _: f32, _: f32) -> f32 {
        0.0
    }

    #[test]
    fn a_far_cascade_draws_in_every_frame_while_a_fast_caster_touches_it() {
        let settings = ShadowSettings {
            cascades: 4,
            ..SETTINGS
        };
        let fit = || {
            fit_cascades(
                &turned(0.0),
                FAR_OUT,
                &LENS,
                1.5,
                DOWN_AND_ACROSS,
                &settings,
            )
        };
        // A moving caster in the second cascade's box alone.
        let second = fit().cascades[1].bounds;
        let touching = std::cell::Cell::new(true);
        let moving = |bounds: &CascadeBox, texel: f32, _| {
            if touching.get() && *bounds == second {
                2.0 * texel
            } else {
                0.0
            }
        };
        let mut schedule = CascadeSchedule::default();
        let mut plan = || schedule.plan(&mut fit(), FAR_OUT, 2048, 4, moving);
        assert_eq!(plan(), 0b1111);
        // The second cascade draws out of turn, beside the third, whose turn it is.
        assert_eq!(plan(), 0b0111);
        // With still casters alone, the far cascades keep their layers again.
        touching.set(false);
        assert_eq!(plan(), 0b1001);
        assert_eq!(plan(), 0b0001);
        assert_eq!(plan(), 0b0011);
    }

    #[test]
    fn a_far_cascade_waits_for_its_turn_until_a_caster_has_moved_by_a_texel() {
        let settings = ShadowSettings {
            cascades: 2,
            ..SETTINGS
        };
        let fit = || {
            fit_cascades(
                &turned(0.0),
                FAR_OUT,
                &LENS,
                1.5,
                DOWN_AND_ACROSS,
                &settings,
            )
        };
        let texel = fit().cascades[1].bounds.texel(2048.0);
        // How many of 240 frames draw the far cascade, for a caster that moves by `share` of a
        // texel in each frame.
        let draws = |share: f32| {
            let mut schedule = CascadeSchedule::default();
            (0..240)
                .filter(|_| {
                    let moving = |_: &CascadeBox, _: f32, _: f32| share * texel;
                    schedule.plan(&mut fit(), FAR_OUT, 2048, 4, moving) & 0b10 != 0
                })
                .count()
        };
        // Three frames of it stay under a texel: the cascade draws in its turns alone.
        assert_eq!(draws(0.3), 60);
        // Two frames of it pass a texel, so the layer never trails its caster by more than one.
        assert_eq!(draws(0.6), 120);
        // One that moves more than a texel in a frame draws every frame.
        assert_eq!(draws(1.5), 240);
    }

    #[test]
    fn a_far_cascade_draws_out_of_turn_once_the_light_has_turned_by_a_texel() {
        let settings = ShadowSettings {
            cascades: 2,
            ..SETTINGS
        };
        let fit = |angle: f32| {
            let light = [angle.sin(), -angle.cos(), 0.0];
            fit_cascades(&turned(0.0), FAR_OUT, &LENS, 1.5, light, &settings)
        };
        let mut schedule = CascadeSchedule::default();
        let mut plan = |angle| schedule.plan(&mut fit(angle), FAR_OUT, 2048, 4, still);
        assert_eq!(plan(0.5), 0b11);
        // A turn too small to see waits, and a larger one draws at once.
        assert_eq!(plan(0.5 + 0.2 / 2048.0), 0b01);
        assert_eq!(plan(0.5 + 8.0 / 2048.0), 0b11);
    }

    #[test]
    fn a_sphere_touches_a_box_that_it_draws_into() {
        let bounds = CascadeBox {
            axes: [[1.0, 0.0, 0.0], [0.0, 0.0, -1.0], [0.0, 1.0, 0.0]],
            center: [2048.0, 0.0, 10.0],
            radius: 20.0,
            margin: 5.0,
        };
        let box_test = |at: [f64; 3], r: f32| bounds.touches(at, r);
        // Inside, above the box toward the light, and just touching a side all count.
        assert!(box_test([2048.0, 10.0, 0.0], 1.0));
        assert!(box_test([2048.0, 500.0, 0.0], 1.0));
        assert!(box_test([2048.0 + 20.5, 10.0, 0.0], 1.0));
        // Past a side, or beyond the far face, nothing draws into the box.
        assert!(!box_test([2048.0 + 21.5, 10.0, 0.0], 1.0));
        assert!(!box_test([2048.0, -11.5, 0.0], 1.0));
    }

    /// The texels inside each edge of a cascade's layer that the shader's filter reads past a
    /// receiver, which its box must hold: the reach of the widest filter's square.
    const FILTER_REACH: f32 = 3.0;

    /// A camera at `eye` that looks at `target`, its axes scaled by `scale`.
    fn looking(eye: [f32; 3], target: [f32; 3], scale: f32) -> Affine {
        let back = normalize(std::array::from_fn(|k| eye[k] - target[k]));
        let right = normalize(cross([0.0, 1.0, 0.0], back));
        let up = cross(back, right);
        let [r, u, b] = [right, up, back].map(|axis| axis.map(|v| v * scale));
        [
            r[0], u[0], b[0], eye[0], r[1], u[1], b[1], eye[1], r[2], u[2], b[2], eye[2],
        ]
    }

    /// The cascade that a receiver at `p`, relative to the camera, reads, as the shader's
    /// `sun_shadow` picks it with no bias: the cascade whose slice holds its distance, or the next
    /// one whose box holds it with the filter's reach inside its edges. `None` past the shadow
    /// distance, and where no box holds it, so the receiver would be lit.
    fn pick(cascades: &Cascades, size: f32, p: [f32; 3]) -> Option<usize> {
        let used = cascades.used();
        if dot(p, cascades.forward) >= used.last()?.end {
            return None;
        }
        let distance = pick_distance(cascades, p);
        let first = (0..used.len() - 1)
            .filter(|&k| distance >= used[k].end)
            .count();
        (first..used.len()).find(|&k| holds(&used[k], size, p))
    }

    /// True when a cascade's box holds `p`, relative to the camera, with the filter's reach inside
    /// its edges, as the shader's `sun_holds` tests it.
    fn holds(cascade: &Cascade, size: f32, p: [f32; 3]) -> bool {
        let [x, y, _] = project(&cascade.view_proj, p);
        let inside = 1.0 - 2.0 * FILTER_REACH / size;
        x.abs() <= inside && y.abs() <= inside
    }

    /// The distance from the camera that picks a cascade for `p`, as the shader measures it.
    fn pick_distance(cascades: &Cascades, p: [f32; 3]) -> f32 {
        if cascades.by_distance {
            dot(p, p).sqrt() * dot(cascades.forward, cascades.forward).sqrt()
        } else {
            dot(p, cascades.forward)
        }
    }

    #[test]
    fn every_receiver_in_view_finds_a_box_and_band_receivers_find_the_next_box_too() {
        // Narrow views lost receivers near the screen's sides, where the point lies past its
        // slice's end by its distance from the camera, but the next box held only its own slice.
        let suns = [
            DOWN_AND_ACROSS,
            normalize([-1.0, -2.0, -1.0]),
            normalize([0.3, -0.6, -1.0]),
            normalize([1.0, -0.4, 0.2]),
        ];
        let mut checked = 0;
        // Shifted views too, whose far corners lie farther from the camera's axis.
        let shifted = [(30.0, [0.45, -0.3]), (60.0, [-0.5, 0.5])];
        let views = [20.0, 30.0, 35.0, 40.0, 45.0, 50.0, 60.0, 75.0, 90.0]
            .map(|fov| (fov, [0.0; 2]))
            .into_iter()
            .chain(shifted);
        for (fov, shift) in views {
            let lens = Lens::Perspective(Perspective {
                fov_degrees: fov,
                shift,
                ..PERSPECTIVE
            });
            for cascades in 2..=4 {
                for (aspect, sun, height) in [(16.0 / 9.0, 0, 1.7), (1.5, 1, 42.0), (0.6, 2, 6.0)]
                    .into_iter()
                    .chain([(16.0 / 9.0, 3, 20.0)])
                {
                    let settings = ShadowSettings {
                        cascades,
                        ..SETTINGS
                    };
                    let camera = looking([0.0, height, 0.0], [10.0, 0.0, -40.0], 1.0);
                    let fitted = fit(&camera, &lens, aspect, suns[sun], &settings);
                    let size = settings.map_size as f32;
                    let end = fitted.used().last().unwrap().end;
                    for step in 1..60 {
                        let along = end * step as f32 / 60.0;
                        for sx in -10..=10 {
                            for sy in -10..=10 {
                                let (sx, sy) = (sx as f32 / 10.0, sy as f32 / 10.0);
                                let p = view_point_of(&lens, &camera, aspect, along, sx, sy);
                                let Some(k) = pick(&fitted, size, p) else {
                                    panic!("fov {fov}, {cascades} cascades: {p:?} is lit");
                                };
                                let cascade = &fitted.cascades[k];
                                let distance = pick_distance(&fitted, p);
                                if k + 1 < fitted.count && distance > cascade.band {
                                    let next = &fitted.cascades[k + 1];
                                    assert!(
                                        holds(next, size, p),
                                        "fov {fov}, {cascades} cascades: the band's {p:?} \
                                         falls outside cascade {}",
                                        k + 1
                                    );
                                }
                                checked += 1;
                            }
                        }
                    }
                }
            }
        }
        assert!(checked > 1_000_000, "{checked}");
    }

    #[test]
    fn each_band_is_a_share_of_its_cascade_and_the_last_cascade_has_none() {
        for blend in [0.0, DEFAULT_BLEND, 0.3, 2.0] {
            let settings = ShadowSettings { blend, ..SETTINGS };
            let cascades = fit(&camera(), &LENS, 1.5, DOWN_AND_ACROSS, &settings);
            let share = blend.min(MAX_BLEND);
            let mut start = PERSPECTIVE.near;
            for (k, cascade) in cascades.used().iter().enumerate() {
                let expected = if k + 1 < cascades.count {
                    cascade.end - share * (cascade.end - start)
                } else {
                    cascade.end
                };
                assert!(
                    (cascade.band - expected).abs() < 1e-4,
                    "{blend}: {cascade:?}"
                );
                start = cascade.end;
            }
            let uniform = ShadowUniform::new(&cascades, &settings, CascadeDepth::default(), false);
            let bands: Vec<f32> = cascades.used().iter().map(|c| c.band).collect();
            assert_eq!(uniform.bands[..3], bands[..]);
            assert_eq!(uniform.bands[3], 200.0);
        }
    }

    #[test]
    fn the_shadow_distance_stays_in_meters_under_a_scaled_camera() {
        // The camera's far plane, 1,000 units out, stays past the distance at each scale.
        for scale in [0.25, 1.0, 2.0] {
            let camera = looking([0.0, 5.0, 0.0], [0.0, 0.0, -30.0], scale);
            let cascades = fit(&camera, &LENS, 1.5, DOWN_AND_ACROSS, &SETTINGS);
            // The last cascade ends 200 m along the view, in the view's units.
            let end = cascades.used().last().unwrap().end;
            assert!((end * scale - 200.0).abs() < 1e-2, "{scale}: {end}");
            let p = view_point_of(&LENS, &camera, 1.5, end * 0.5, 0.0, 0.0);
            let meters = dot(p, p).sqrt();
            assert!((meters - 100.0).abs() < 1e-2, "{scale}: {meters}");
        }
    }

    #[test]
    fn a_kept_far_cascade_draws_out_of_turn_after_a_camera_cut() {
        let settings = ShadowSettings {
            cascades: 4,
            ..SETTINGS
        };
        let fit_at = |position: [f64; 3], yaw: f32| {
            fit_cascades(
                &turned(yaw),
                position,
                &LENS,
                1.5,
                DOWN_AND_ACROSS,
                &settings,
            )
        };
        let mut schedule = CascadeSchedule::default();
        assert_eq!(
            schedule.plan(&mut fit_at(FAR_OUT, 0.0), FAR_OUT, 2048, 4, still),
            0b1111
        );
        // A small step keeps the far cascades to their turns.
        let step = [FAR_OUT[0] + 0.2, FAR_OUT[1], FAR_OUT[2] - 0.2];
        assert_eq!(
            schedule.plan(&mut fit_at(step, 0.1), step, 2048, 4, still),
            0b0101
        );
        // A cut 500 m away draws every cascade at once, as no kept box holds the new view.
        let cut = [FAR_OUT[0] + 500.0, FAR_OUT[1], FAR_OUT[2]];
        let mut cascades = fit_at(cut, 0.1);
        assert_eq!(schedule.plan(&mut cascades, cut, 2048, 4, still), 0b1111);
        // Every receiver of the new view finds a box.
        let size = settings.map_size as f32;
        for along in [5.0, 30.0, 90.0, 180.0] {
            for sx in [-1.0, 0.0, 1.0] {
                let p = view_point(&turned(0.1), 1.5, along, sx, -0.5);
                assert!(pick(&cascades, size, p).is_some(), "{p:?}");
            }
        }
        // A camera that turns about as far as the far cascades' boxes reach draws them too.
        let mut turned_away = fit_at(cut, 120.0);
        assert_eq!(
            schedule.plan(&mut turned_away, cut, 2048, 4, still) & 0b1110,
            0b1110
        );
    }

    /// The frames, as a share of all, in which a far cascade draws out of its turn while a camera
    /// follows S4's path at `rate` frames per second with the cascades of a preset.
    fn s4_out_of_turn_share(cascades: u32, map_size: u32, interval: u32, rate: f32) -> f32 {
        let settings = ShadowSettings {
            cascades,
            map_size,
            ..SETTINGS
        };
        let sun = normalize([-1.0, -2.0, -1.0]);
        let mut schedule = CascadeSchedule::default();
        let frames = (60.0 * rate) as u32;
        let mut out_of_turn = 0;
        for frame in 0..frames {
            let angle = std::f32::consts::TAU * frame as f32 / frames as f32;
            let eye = [95.0 * angle.cos(), 42.0, -95.0 * angle.sin()];
            let target = [50.0 * (angle + 0.9).cos(), 0.0, -50.0 * (angle + 0.9).sin()];
            let camera = looking(eye, target, 1.0);
            let position = eye.map(f64::from);
            let mut fitted = fit_cascades(&camera, position, &LENS, 1.5, sun, &settings);
            let drawn = schedule.plan(&mut fitted, position, map_size, interval, still);
            let due = (0..fitted.count)
                .filter(|&k| CascadeSchedule::due(frame % CYCLE, k, interval))
                .fold(0, |mask, k| mask | 1 << k);
            if frame > 0 && drawn & !due != 0 {
                out_of_turn += 1;
            }
        }
        out_of_turn as f32 / frames as f32
    }

    #[test]
    fn s4_s_camera_path_keeps_far_cascades_to_their_turns() {
        // Low draws 2 cascades every 4 frames on phones at 30 to 60 frames a second; Medium 3
        // every 3 frames; High 3 and Ultra 4 every 2 frames.
        for rate in [30.0, 60.0] {
            for (preset, cascades, map_size, interval) in [
                ("Low", 2, 1024, 4),
                ("Medium", 3, 2048, 3),
                ("High", 3, 2048, 2),
                ("Ultra", 4, 4096, 2),
            ] {
                let share = s4_out_of_turn_share(cascades, map_size, interval, rate);
                assert_eq!(share, 0.0, "{preset} at {rate}");
            }
        }
    }

    /// A box at `center` with axis-aligned sides of `radius` meters.
    fn box_at(center: [f64; 3], radius: f32) -> CascadeBox {
        CascadeBox {
            axes: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            center,
            radius,
            margin: 10.0,
        }
    }

    /// A scene of shadow-casting objects, one per entry of `casters`: whether it travels, its
    /// place, its bounding radius, and its material id.
    fn caster_scene(
        casters: &[(bool, [f32; 3], f32, u32)],
    ) -> (SceneStorage, JobSystem, Vec<Handle>) {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(casters.len() as u32 + 1);
        let mut handles = Vec::new();
        let mut commands = Vec::new();
        for &(dynamic, at, radius, material) in casters {
            let h = scene.reserve().unwrap();
            scene.set_position(h, at).unwrap();
            scene.set_local_radius(h, radius).unwrap();
            commands.push(Command::create(
                h,
                Handle::NONE,
                1,
                flags::VISIBLE | flags::CAST_SHADOWS,
            ));
            commands.push(Command::set_material(h, material));
            if dynamic {
                commands.push(Command::set_dynamic(h, true));
            }
            handles.push(h);
        }
        scene.apply_commands(&commands, 1).unwrap();
        scene.update_transforms(&jobs);
        (scene, jobs, handles)
    }

    /// A frame of `scene` at its current parity, with `batches` and a camera at the origin.
    fn caster_frame<'a>(
        scene: &'a SceneStorage,
        batches: &'a BatchTable,
        seconds: f32,
    ) -> CasterFrame<'a> {
        CasterFrame {
            scene,
            batches,
            parity: scene.parity(),
            layers: DEFAULT_LAYERS,
            camera: [0.0; 3],
            seconds,
        }
    }

    /// A frame of `scene` and `batches` at `parity`, with the camera at the origin.
    fn frame_with<'a>(
        scene: &'a SceneStorage,
        batches: &'a BatchTable,
        parity: usize,
    ) -> CasterFrame<'a> {
        CasterFrame {
            scene,
            batches,
            parity,
            layers: DEFAULT_LAYERS,
            camera: [0.0; 3],
            seconds: 1.0 / 60.0,
        }
    }

    #[test]
    fn a_static_caster_is_not_walked_while_it_stays_put() {
        let (scene, _jobs, _handles) = caster_scene(&[(false, [0.0; 3], 1.0, 0)]);
        let batches = BatchTable::with_capacity(1);
        let mut casters = MovingCasters::default();
        casters.update(
            &scene,
            &batches,
            true,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        assert!(casters.moving.is_empty());
        assert!(casters.swaying.is_empty());
        assert!(casters.switched.is_empty());
        let bounds = box_at([0.0; 3], 10.0);
        let frame = caster_frame(&scene, &batches, 1.0 / 60.0);
        let moved = casters.largest_move(&frame, &bounds, 0.01, 0.01, |_| SwaySpeed::UNKNOWN);
        assert_eq!(moved, 0.0);
    }

    #[test]
    fn a_caster_that_appears_or_vanishes_counts_once_and_then_rests() {
        let (mut scene, jobs, handles) = caster_scene(&[(false, [0.0; 3], 1.0, 0)]);
        let batches = BatchTable::with_capacity(1);
        let bounds = box_at([0.0; 3], 10.0);
        let unknown = |_| SwaySpeed::UNKNOWN;
        let mut casters = MovingCasters::default();
        casters.update(
            &scene,
            &batches,
            true,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );

        // A steady frame has no caster to walk.
        casters.update(
            &scene,
            &batches,
            false,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        let frame = caster_frame(&scene, &batches, 1.0 / 60.0);
        assert_eq!(
            casters.largest_move(&frame, &bounds, 0.01, 0.01, unknown),
            0.0
        );

        // Hiding the caster counts in the frame it goes, and the walk rests again after it.
        scene
            .apply_commands(&[Command::set_visible(handles[0], false)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        casters.update(
            &scene,
            &batches,
            false,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        assert_eq!(casters.switched.len(), 1);
        let frame = caster_frame(&scene, &batches, 1.0 / 60.0);
        assert_eq!(
            casters.largest_move(&frame, &bounds, 0.01, 0.01, unknown),
            f32::INFINITY
        );
        casters.update(
            &scene,
            &batches,
            false,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        assert!(casters.switched.is_empty());
        let frame = caster_frame(&scene, &batches, 1.0 / 60.0);
        assert_eq!(
            casters.largest_move(&frame, &bounds, 0.01, 0.01, unknown),
            0.0
        );

        // Showing it again counts.
        scene
            .apply_commands(&[Command::set_visible(handles[0], true)], 3)
            .unwrap();
        scene.update_transforms(&jobs);
        casters.update(
            &scene,
            &batches,
            false,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        let frame = caster_frame(&scene, &batches, 1.0 / 60.0);
        assert_eq!(
            casters.largest_move(&frame, &bounds, 0.01, 0.01, unknown),
            f32::INFINITY
        );

        // A frame later both parities hold the shown caster.
        scene.begin_frame(4);
        scene.update_transforms(&jobs);
        casters.update(
            &scene,
            &batches,
            false,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        assert!(casters.switched.is_empty());

        // A light layer mask that stops showing the caster counts it as one that went.
        let other = DEFAULT_LAYERS << 1;
        casters.update(&scene, &batches, false, scene.parity(), other, |_| None);
        assert_eq!(casters.switched.len(), 1);
        let frame = CasterFrame {
            layers: other,
            ..caster_frame(&scene, &batches, 1.0 / 60.0)
        };
        assert_eq!(
            casters.largest_move(&frame, &bounds, 0.01, 0.01, unknown),
            f32::INFINITY
        );
        casters.update(
            &scene,
            &batches,
            false,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        assert_eq!(casters.switched.len(), 1);

        // Moving the caster to another layer does the same.
        casters.update(
            &scene,
            &batches,
            false,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        scene
            .apply_commands(&[Command::set_layers(handles[0], other)], 5)
            .unwrap();
        scene.update_transforms(&jobs);
        casters.update(
            &scene,
            &batches,
            false,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        assert_eq!(casters.switched.len(), 1);
        let frame = caster_frame(&scene, &batches, 1.0 / 60.0);
        assert_eq!(
            casters.largest_move(&frame, &bounds, 0.01, 0.01, unknown),
            f32::INFINITY
        );
    }

    #[test]
    fn a_travelling_caster_is_measured_by_its_two_frames() {
        let (mut scene, jobs, handles) = caster_scene(&[(true, [0.0; 3], 1.0, 0)]);
        let batches = BatchTable::with_capacity(1);
        let bounds = box_at([0.0; 3], 10.0);
        let unknown = |_| SwaySpeed::UNKNOWN;
        let mut casters = MovingCasters::default();
        casters.update(
            &scene,
            &batches,
            true,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        assert_eq!(casters.moving.len(), 1);

        // The caster moves half a meter along an axis across the light.
        scene.set_position(handles[0], [0.5, 0.0, 0.0]).unwrap();
        scene.begin_frame(2);
        scene.update_transforms(&jobs);
        casters.update(
            &scene,
            &batches,
            false,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        let frame = caster_frame(&scene, &batches, 1.0 / 60.0);
        let moved = casters.largest_move(&frame, &bounds, 0.01, 10.0, unknown);
        assert!((moved - 0.5).abs() < 1e-5, "{moved}");

        // A skinned caster that holds its pose counts its limbs against its body as well.
        scene
            .apply_commands(&[Command::set_skin(handles[0], Some(0))], 3)
            .unwrap();
        scene.update_transforms(&jobs);
        casters.update(
            &scene,
            &batches,
            true,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        let frame = caster_frame(&scene, &batches, 0.5);
        let moved = casters.largest_move(&frame, &bounds, 0.01, 10.0, unknown);
        assert!((moved - LIMB_SPEED * 0.5).abs() < 1e-4, "{moved}");
    }

    #[test]
    fn a_row_that_changes_cells_counts_where_it_stood() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(1);
        scene.begin_frame(1);
        let mut batches = BatchTable::with_capacity(1);
        let rows = 40;
        let id = batches.create(rows, true, false, 1, 0, 1.0).unwrap();
        let batch = batches.get_mut(id).unwrap();
        batch.set_active_count(rows).unwrap();
        batch.set_shadows(flags::CAST_SHADOWS);
        let mut casters = MovingCasters::default();
        let mut frame = 0;
        // Moves row `row` to the cell `cell(row)` along x, and measures against a box in cell 5.
        let mut place = |cell: &dyn Fn(u32) -> f32| {
            frame += 1;
            scene.begin_frame(frame);
            let batch = batches.get_mut(id).unwrap();
            for row in 0..rows {
                batch.positions_mut()[row as usize * 3] = CELL_SIZE * cell(row);
            }
            batch.mark_dirty(0, rows).unwrap();
            batches.update(&jobs, frame, scene.cell_table_mut());
            let parity = scene.parity();
            casters.update(&scene, &batches, frame == 1, parity, DEFAULT_LAYERS, |_| {
                None
            });
            let bounds = box_at([f64::from(CELL_SIZE) * 5.0, 0.0, 0.0], 10.0);
            let casters_now = frame_with(&scene, &batches, parity);
            casters.largest_move(&casters_now, &bounds, 0.01, 10.0, |_| SwaySpeed::UNKNOWN)
        };
        let first = |to: f32| move |row: u32| if row == 0 { to } else { 0.0 };
        place(&first(5.0));
        place(&first(5.0));
        assert_eq!(place(&first(5.0)), 0.0, "every row rests");
        assert_eq!(place(&first(7.0)), f32::INFINITY, "it leaves the box");
        assert_eq!(place(&first(7.0)), 0.0, "it rests out there");
        assert_eq!(place(&first(9.0)), 0.0, "no row was in the box");
        assert_eq!(place(&first(5.0)), f32::INFINITY, "it comes into the box");
        // More cells than the batch keeps, so where the rows stood is not known.
        let apart = |row: u32| 100.0 + row as f32;
        assert_eq!(place(&apart), f32::INFINITY);
        assert_eq!(place(&apart), 0.0);
        assert_eq!(place(&|_| 99.0), f32::INFINITY);
    }

    #[test]
    fn a_swaying_caster_is_followed_and_makes_the_view_not_still() {
        let (mut scene, jobs, handles) = caster_scene(&[(false, [0.0; 3], 1.0, 1)]);
        let batches = BatchTable::with_capacity(1);
        let bounds = box_at([0.0; 3], 10.0);
        let swaying = |material: u32| (material == 1).then_some(5.0);
        let speed = |_: u32| SwaySpeed {
            flat: 10.0,
            scaled: 0.0,
        };
        let mut casters = MovingCasters::default();
        casters.update(
            &scene,
            &batches,
            true,
            scene.parity(),
            DEFAULT_LAYERS,
            swaying,
        );
        assert_eq!(casters.moving.len(), 1);
        assert_eq!(casters.swaying.len(), 1);
        let frame = caster_frame(&scene, &batches, 0.1);
        let moved = casters.largest_move(&frame, &bounds, 0.01, 10.0, speed);
        assert!((moved - 1.0).abs() < 1e-5, "{moved}");
        assert!(casters.sway(&frame));
        // A camera past the material's fade distance sees the caster stand still.
        let far = CasterFrame {
            camera: [100.0, 0.0, 0.0],
            ..frame
        };
        assert!(!casters.sway(&far));
        // A hidden caster does not sway, and counts in the frame it disappears.
        scene
            .apply_commands(&[Command::set_visible(handles[0], false)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        casters.update(
            &scene,
            &batches,
            false,
            scene.parity(),
            DEFAULT_LAYERS,
            swaying,
        );
        let frame = caster_frame(&scene, &batches, 0.1);
        assert!(!casters.sway(&frame));
        assert_eq!(
            casters.largest_move(&frame, &bounds, 0.01, 10.0, speed),
            f32::INFINITY
        );
    }

    #[test]
    fn a_batch_still_counts_the_moves_of_its_travelling_rows() {
        let mut scene = SceneStorage::with_capacity(1);
        let jobs = JobSystem::new(0);
        let mut batches = BatchTable::with_capacity(1);
        let id = batches.create(2, true, false, 1, 0, 1.0).unwrap();
        {
            let batch = batches.get_mut(id).unwrap();
            batch.set_active_count(2).unwrap();
            batch.set_shadows(flags::CAST_SHADOWS);
            batch.positions_mut()[..6].copy_from_slice(&[0.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
        }
        let unknown = |_| SwaySpeed::UNKNOWN;
        let bounds = box_at([0.0; 3], 10.0);
        let mut casters = MovingCasters::default();

        // Two frames put both rows in both parities' worlds.
        for frame in 1..=2 {
            scene.begin_frame(frame);
            scene.update_transforms(&jobs);
            batches.update(&jobs, frame, scene.cell_table_mut());
            casters.update(
                &scene,
                &batches,
                true,
                scene.parity(),
                DEFAULT_LAYERS,
                |_| None,
            );
        }
        let still = casters.largest_move(
            &frame_with(&scene, &batches, 0),
            &bounds,
            0.01,
            10.0,
            unknown,
        );
        assert_eq!(still, 0.0);

        // The first row moves half a meter along an axis across the light.
        {
            let batch = batches.get_mut(id).unwrap();
            batch.positions_mut()[0] = 0.5;
            batch.mark_dirty(0, 1).unwrap();
        }
        scene.begin_frame(3);
        scene.update_transforms(&jobs);
        batches.update(&jobs, 3, scene.cell_table_mut());
        casters.update(
            &scene,
            &batches,
            false,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        let moved = casters.largest_move(
            &frame_with(&scene, &batches, 1),
            &bounds,
            0.01,
            10.0,
            unknown,
        );
        assert!((moved - 0.5).abs() < 1e-5, "{moved}");

        // A layer change that hides the batch counts it as one that went.
        batches.get_mut(id).unwrap().set_layers(DEFAULT_LAYERS << 1);
        casters.update(
            &scene,
            &batches,
            false,
            scene.parity(),
            DEFAULT_LAYERS,
            |_| None,
        );
        assert!(casters.batches[0].1.switched);
        assert_eq!(
            casters.largest_move(
                &frame_with(&scene, &batches, 1),
                &bounds,
                0.01,
                10.0,
                unknown
            ),
            f32::INFINITY
        );
    }

    #[test]
    fn tint_casters_take_their_tint_template_and_keep_their_draw_state() {
        let biased = crate::pipelines::DepthBias::from_polygon_offset(2.0, 0.5);
        let key = DrawKey {
            template: template::SHADOW_DEPTH,
            permutation: permutation::CASTER_OFFSET | permutation::SKIN,
            vertex_format: 3,
            state: 5,
            bias: biased,
        };
        let tint = tint_caster_key(key);
        assert_eq!(tint.template, template::SHADOW_TINT);
        assert_eq!(tint.permutation, key.permutation);
        assert_eq!(tint.vertex_format, key.vertex_format);
        assert_eq!(tint.state, key.state);
        assert_eq!(tint.bias, biased);
        for (source, twin) in [
            (template::SHADOW_CUTOUT, template::SHADOW_TINT_CUTOUT),
            (
                template::SHADOW_CUTOUT_MAP,
                template::SHADOW_TINT_CUTOUT_MAP,
            ),
        ] {
            let tint = tint_caster_key(DrawKey {
                template: source,
                ..key
            });
            assert_eq!(tint.template, twin);
            assert_eq!(tint.permutation, key.permutation);
        }
        // A custom material's caster and an instanced standard caster use their own builds with
        // the tint bit added, since their template's vertex stage reads their own inputs.
        for source in [
            template::CUSTOM_FIRST + 2,
            template::INSTANCED_STANDARD_MAPS,
        ] {
            let source_key = DrawKey {
                template: source,
                ..key
            };
            let tint = tint_caster_key(source_key);
            assert_eq!(tint.template, source);
            assert_eq!(tint.permutation, key.permutation | permutation::TINT);
            assert_eq!(tint.bias, biased);
        }
    }

    #[test]
    fn the_tint_targets_are_color_with_their_own_depth() {
        assert_eq!(TINT_TARGETS.color_format, format::RGBA8_UNORM);
        assert_eq!(TINT_TARGETS.depth_format, format::DEPTH32_FLOAT);
        assert_eq!(TINT_TARGETS.samples, 1);
        assert_eq!(TINT_TARGETS.permutation, 0);
        assert_eq!(TINT_TARGETS.mask_format, format::NONE);
    }

    #[test]
    fn a_sway_that_fades_out_leaves_far_casters_still() {
        let camera = [10.0, 2.0, -4.0];
        // A caster whose offset moves at every distance always counts.
        assert!(!beyond_sway([1000.0, 0.0, 0.0], 1.0, 0.0, camera));
        // Within the material's sway distance the caster counts, and past it it stands still.
        assert!(!beyond_sway([10.0, 2.0, 35.0], 1.0, 40.0, camera));
        assert!(beyond_sway([10.0, 2.0, 38.0], 1.0, 40.0, camera));
        // The distance runs in every direction, so height counts as well.
        assert!(beyond_sway([10.0, 45.0, -4.0], 1.0, 40.0, camera));
        // A caster whose middle is past the distance but whose edge reaches within it still moves.
        assert!(!beyond_sway([10.0, 45.0, -4.0], 4.0, 40.0, camera));
    }
}
