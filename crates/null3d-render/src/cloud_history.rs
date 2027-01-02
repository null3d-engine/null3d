//! The camera's cloud step: the volumetric cloud tier's march for the camera's view, averaged over
//! the frames.
//!
//! One march of a pixel samples the cloud field at a few dozen points along its ray, and where the
//! march starts within its first step decides which points. The cloud field's own march spreads
//! each pixel's start across a step and across the frames, because its coarse steps would
//! otherwise show as bands; the physical sky's layered march holds every start still and places
//! its soft edges where the field puts them instead. Both blend each frame's march into a history
//! of the frames before, in one full-screen step before the camera's opaque pass. A still view's
//! history converges on the average of many starts, which is the march of many times the steps.
//! The camera's opaque pass then draws the clouds from the history, one read per pixel, where it
//! drew the march before.
//!
//! The clouds stand at the sky's distance, so the history needs no depth and no motion: the step
//! finds where the last frame saw a pixel's direction through the last frame's view and
//! projection, and reads the history there. A camera that turns reads the history at the place the
//! clouds moved to. Clouds that drift, as they do while a sketch moves the sky's time, moved across
//! the sky since the last frame, and a layered sky's clouds stand at real heights, which a camera
//! flies past. The step first takes both ways back: along the flat layer's place, or along the height
//! that the camera sees of the layer that hides most of the sky.
//!
//! [`CloudHistoryState`] decides how much of the history each frame keeps. A frame that changes
//! nothing adds its march at the share of one frame in all those blended so far, so the history
//! holds their plain average. After 64 frames the history holds what the march converges on, and
//! the step stops: the frame draws from the history alone, and its draw list matches the frame
//! before, which lets still-camera accumulation start and the thread that draws rest.
//!
//! While the clouds drift or the camera moves, the view marches in turns: each frame marches one
//! block of pixels in sixteen, and each pixel that the last frame did not see. The other pixels
//! keep their history, moved to where the clouds now stand. Clouds that cross the screen fast and
//! a light that moves fast take shorter rounds of turns, so the blocks of a round never stand far
//! apart. Both count by the second and not by the frame: a march that makes the frames slow would
//! otherwise ask for a shorter round, whose frames march more and are slower still. Each frame's
//! read of the history softens it a little, so layered clouds keep one march of each pixel, whose
//! rays all start at one place. The flat keys' march starts at random places, so they keep two
//! marches while the camera turns and up to 16 in a still view, and fewer under a light that
//! moves, so the average holds nearly one light.
//!
//! The history follows one height of the clouds. A camera among them, inside a layer's height or
//! with clouds both over and under it, sees them move past at many speeds, and in opposite ways. While
//! it moves there, or the clouds do, each frame marches every pixel and keeps nothing.
//!
//! New clouds after a steady history start it again, since the old clouds would linger at any
//! share. Clouds whose settings change in every frame march every pixel and keep a few frames. A
//! leap in one frame, of the sun or the moon as another hour of the day moves it, or of the clouds as
//! another weather sets them, also starts the history again, even while the clouds drift. So does
//! every cut of the camera or jump of the sky's time, which moves the clouds by more than 40 pixels in
//! a sixtieth of a second. That frame marches every pixel, so it holds a whole picture of the new sky.
//! The bounds that tell a leap of the light, a cut and a climb from a steady motion count by the second
//! as well.
//!
//! A mirror sees the same clouds in the directions that it shows, so a planar reflection keeps a
//! history of its own, in the size of its picture, and marches in turns as the camera's view does.
//! The first [`MIRRORS`] mirrors keep one. A mirror that draws once in several frames steps its
//! history in the frames that it draws, so the clouds cross all of those frames' pixels in one step.
//! The march of every view starts at the camera's own height, not at the mirrored one, so the
//! camera's flight and climb move a mirror's clouds with the same signs. Every other view, such as a
//! probe's capture, marches its clouds in its draw.
//!
//! The step writes one of two histories, the kept targets of the frame graph, and reads the other.
//! Its pipelines, its uniform block and the bind groups of the histories belong to the background
//! pass, which draws the clouds that the step leaves.

use null3d_core::scene::SceneStorage;
use null3d_gpu::drawlist::{
    DrawList, Op, address, buffer_usage as usage, compare, filter, format, layout as bind_layout,
    resource_kind, state_flags, template,
};

use crate::background::{Background, BackgroundSource};
use crate::bloom::bytes_of;
use crate::camera::{Lens, Mat4, invert};
use crate::cloud_layers::leaps;
use crate::frame::{RecordError, SceneSettings, UploadArena};
use crate::frame_step::{CompileCache, PlanStamp};
use crate::graph::{Pass, PassKind, RenderScale, Size, Target};
use crate::id_table::IdRow;
use crate::physical_sky::table_hold;
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};
use crate::sky_maps::MapSky;
use crate::view::ViewId;

/// The format of the histories: the clouds' light, premultiplied by their opacity, then the share
/// of the light behind them that they let through. The draw applies the intensity, the exposure and
/// the fog, and adds the glow of a sun or a moon behind the clouds.
const FORMAT: u32 = format::RGBA16_FLOAT;

/// The mirror views that keep a history of their clouds. A scene shows one or two at a time: its
/// water, and a pool or a polished floor. Each takes two targets of its picture's size, so another
/// mirror marches its clouds in its draw instead.
pub(crate) const MIRRORS: usize = 2;

/// The views that can keep a history of their clouds: the camera's at place 0, then the mirrors'.
pub(crate) const HISTORIES: usize = 1 + MIRRORS;

/// The cloud step of the camera's view, then of each mirror, into each of its two histories, and
/// the kept targets that hold the clouds averaged up to the last frame that wrote each.
pub(crate) const PASSES: [[&str; 2]; HISTORIES] = [
    ["Clouds0", "Clouds1"],
    ["MirrorClouds0", "MirrorClouds1"],
    ["SecondMirrorClouds0", "SecondMirrorClouds1"],
];
pub(crate) const TARGETS: [[&str; 2]; HISTORIES] = [
    ["cloudHistory0", "cloudHistory1"],
    ["mirrorCloudHistory0", "mirrorCloudHistory1"],
    ["secondMirrorCloudHistory0", "secondMirrorCloudHistory1"],
];

/// A mirror view that keeps a history of its clouds: the view, the size of its picture, and its
/// step in the frame, or none in a frame that does not draw the mirror.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct MirrorClouds {
    pub(crate) view: ViewId,
    pub(crate) size: Size,
    pub(crate) frame: Option<CloudFrame>,
}

/// The history of one mirror's clouds between frames, and the view that it belongs to.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct MirrorHistory {
    pub(crate) view: Option<ViewId>,
    pub(crate) state: CloudHistoryState,
    /// True when the frame stepped the history.
    pub(crate) stepped: bool,
}

impl MirrorHistory {
    /// Gives the histories to the views of `mirrors`, in the order of the scene's views: a view
    /// that has one keeps it, and a view that has none takes the first free one, which starts
    /// empty.
    pub(crate) fn assign(
        histories: &mut [Self; MIRRORS],
        mirrors: impl Iterator<Item = ViewId> + Clone,
    ) {
        for history in histories.iter_mut() {
            if history
                .view
                .is_some_and(|view| mirrors.clone().all(|other| other != view))
            {
                *history = Self::default();
            }
        }
        for view in mirrors {
            if histories.iter().any(|history| history.view == Some(view)) {
                continue;
            }
            let Some(free) = histories.iter_mut().find(|history| history.view.is_none()) else {
                return;
            };
            *free = Self {
                view: Some(view),
                ..Self::default()
            };
        }
    }

    /// Starts the history again after the frame made its textures again, as
    /// [`CloudHistoryState::restart`] does: a frame that did not step it left the new ones empty.
    pub(crate) fn restart(&mut self, drawn: bool) {
        self.state.restart(drawn && self.stepped);
    }
}

/// The frames that a history averages before the step stops.
pub(crate) const SETTLED_FRAMES: u32 = 64;

/// The most frames that a history averages while the clouds change.
pub(crate) const MOVING_FRAMES: u32 = 4;

/// The most marches of each pixel of layered clouds that a history averages in turns. The layered
/// march starts every ray at the same place in its first step, so one march shows no grain. Each
/// further one is older, and stands where the clouds were, so an average of them is softer.
const LAYERED_FRAMES: u32 = 1;

/// The most marches of each pixel of the flat keys' clouds that a history averages while the camera
/// turns, and while a still view's clouds drift. Their march spreads its starts at random, so it
/// needs more than one. A camera that turns reads the history at a new place in each frame, which
/// softens it a little, so fewer marches keep it sharper.
const TURNING_FRAMES: u32 = 2;
pub(crate) const DRIFTING_FRAMES: u32 = 16;

/// The most frames that march every pixel once while the clouds drift or the camera moves, as
/// `cloud_volume.wgsl` takes its blocks in turn (`CLOUD_TURNS`). A frame also marches each pixel
/// that the last frame did not see.
const TURNS: u32 = 16;

/// The fewest frames that march every pixel once while the clouds move by a drift that the history
/// follows.
const FEWEST_TURNS: u32 = 4;

/// The frames in a second by which the bounds of a round count what changes, and the most seconds
/// that one frame counts, which is the longest step of a sketch's own clock. A round of fewer turns
/// marches more pixels in each frame. Bounds that counted by the frame would therefore take fewer
/// turns for frames that are slow from the march itself, and keep them slow. A display that draws
/// more frames than this counts by its own.
const ROUND_RATE: f32 = 60.0;
const LONGEST_FRAME: f32 = 0.25;

/// The most pixels that clouds may cross in one round of turns, at [`ROUND_RATE`] frames a second.
/// The history follows one height of the clouds, so a cloud at another height falls behind by a share
/// of the pixels that it crosses until its block's next turn. A faster wind and a faster flight
/// therefore take fewer turns.
const ROUND_PIXELS: f32 = 16.0;

/// The most that the light on the clouds may change in one round of turns, as a share of itself,
/// at [`ROUND_RATE`] frames a second: the blocks of a round hold the light of different frames.
/// The rounds that a pixel's average holds change it by no more either, so the average follows a
/// sun that moves.
const ROUND_LIGHT: f32 = 0.03;

/// The most pixels that clouds may cross in a frame of [`ROUND_RATE`] and still count as the same
/// clouds, and as many times more as a slower frame takes longer. A drift under it carries each
/// pixel's history to where the clouds moved. A larger one, such as a sketch that sets another
/// time or a camera that cuts to another place, brings new clouds.
const JUMP_PIXELS: f32 = 40.0;

/// The most pixels that clouds may cross in a frame and still blend with the marches before. A
/// larger step, such as a short seek, keeps nothing of a pixel past its turn, so the old picture is
/// gone once every pixel had a turn after it.
const BLEND_PIXELS: f32 = 12.0;

/// The height in a layer's body that a camera under the layer follows, as a share of the body's
/// depth: from below, a viewer sees the clouds' bases and the lowest part of their sides.
const SEEN_FROM_BELOW: f32 = 0.2;

/// The most degrees that the sun or the moon may turn in a frame of [`ROUND_RATE`] and still light the
/// same clouds, and as many times more as a slower frame takes longer. A longer step, such as a sketch
/// that sets another hour, starts the history again, since drifting clouds would otherwise show the
/// old light and lose it block by block. A step over it in one slow frame can be a fast day or a jump,
/// so it keeps the turns, and nothing of a pixel past its turn, as a step over [`BLEND_PIXELS`] does.
const LIGHT_JUMP_DEGREES: f32 = 3.0;

/// The depth of the air straight up for blue light, which loses the most, and the share of that
/// air that a light along the horizon crosses is one over the second number.
const AIR_DEPTH: f32 = 0.3;
const AIR_CURVE: f32 = 0.05;

/// How far under the horizon the sun or the moon stops lighting the clouds, as the sine of its
/// elevation.
const LIGHT_ENDS: f32 = 0.1;

/// The most that one value of the clouds may change in a frame and still leave the same clouds, as
/// a share of its full step. A setting that a hand drags, or a weather that comes in over a second
/// or more, stays under it. It counts by the frame: such a change marches every pixel by itself, so
/// a leap decides only what the frame keeps.
const CLOUD_LEAP: f32 = 0.1;

/// The most that the flat keys' coverage may change in a frame of [`ROUND_RATE`] and still leave the
/// same clouds, so a weather that comes in over minutes keeps the turns. It moves the clouds' edges
/// alone.
const COVER_STEP: f32 = 0.001;

/// About how much a cloud's opacity changes for each unit of the coverage, at its thin edge. The
/// thinnest edges and those near the horizon change more, and the rest of a cloud hardly changes. A coverage that moves
/// counts by it as light that changes does, so it bounds a round in the same way.
const COVER_SHOWS: f32 = 32.0;

/// The noise field's texels in one unit of the flat layer's pattern at a cloud scale of 1, and
/// those that the clouds drift across in a second at a cloud speed of 1: `cloud_volume.wgsl`'s
/// `CLOUD_PATTERN_TEXELS` and `CLOUD_DRIFT_TEXELS`.
const PATTERN_TEXELS: f32 = 14400.0;
const DRIFT_TEXELS: f32 = 8000.0;

/// The steps of the reference march, which a development build draws to measure the clouds
/// against, far more than any preset spends.
pub(crate) const REFERENCE_STEPS: u32 = 256;

/// The frames that the reference march averages before it stops.
pub(crate) const REFERENCE_FRAMES: u32 = 256;

/// The size of the uniform block, padded to the offset alignment of uniform buffers.
const BLOCK: usize = 256;

/// The farthest that a camera moves in a frame of [`ROUND_RATE`], in kilometres, for the clouds to
/// keep their history, and as many times more as a slower frame takes longer: a longer jump starts it
/// again.
const PLACE_STEP: f32 = 1.0;

/// How long the step from one frame to the next lasted, in frames of [`ROUND_RATE`].
#[derive(Clone, Copy, Debug)]
struct Span {
    frames: f32,
    /// The time that the step of the sky's tables counts by. The tables take the camera's height one
    /// frame after the camera, so the long step of a slow frame arrives in the frame after it: the
    /// longer of the two frames counts.
    tables: f32,
}

/// What the clouds' light depends on apart from the camera's direction: the background without its
/// intensity, which the draw applies, the march's step count, the height of the physical sky's
/// tables, which light the clouds as the camera's height sees them, and the camera's place in
/// kilometres, for clouds at real heights, which a camera passes.
#[derive(Clone, Copy, Debug)]
pub(crate) struct CloudSource {
    background: Background,
    steps: u32,
    sky_height: Option<f32>,
    place: [f32; 3],
}

// By hand, so the core holds the comparison of a sky's many values once and not at each use.
impl PartialEq for CloudSource {
    #[inline(never)]
    fn eq(&self, other: &Self) -> bool {
        let Self {
            steps,
            sky_height,
            place,
            background,
        } = self;
        *steps == other.steps
            && *sky_height == other.sky_height
            && *place == other.place
            && *background == other.background
    }
}

impl CloudSource {
    /// The source of the clouds of `background` marched in `steps` steps, lit by the physical sky's
    /// tables at `sky_height` kilometres, or by no tables.
    pub(crate) fn new(background: Background, steps: u32, sky_height: Option<f32>) -> Self {
        Self {
            background: Background {
                intensity: 1.0,
                ..background
            },
            steps,
            sky_height,
            place: [0.0; 3],
        }
    }

    /// These clouds seen from a camera at `place`, across the ground and up in kilometres, for
    /// clouds at real heights.
    pub(crate) fn at(self, place: [f32; 3]) -> Self {
        Self { place, ..self }
    }

    /// True when `next` differs from these clouds only by the sky's time, as drifting clouds do, by a
    /// short step of the camera's place and of the sky's tables, as a camera that flies makes, by
    /// the light on the clouds, as a day that passes changes it, and by a small step of the flat
    /// keys' coverage under the physical sky, as a weather that comes in slowly makes: a step for each
    /// of the frames of [`ROUND_RATE`] that the frame lasted, by its `span`.
    fn same_clouds(&self, next: &Self, span: Span) -> bool {
        let Some(to) = next.background.cloud_clock() else {
            return false;
        };
        let mut moved = Self {
            background: self.background.at_time(to.time),
            ..*next
        };
        if let BackgroundSource::Atmosphere(atmosphere) = &mut moved.background.source
            && let BackgroundSource::Atmosphere(lit) = next.background.source
        {
            atmosphere.clouds.wind_offset = lit.clouds.wind_offset;
            atmosphere.sun_position = lit.sun_position;
            atmosphere.sun_intensity = lit.sun_intensity;
            atmosphere.moon_position = lit.moon_position;
            atmosphere.moon_intensity = lit.moon_intensity;
            atmosphere.stars = lit.stars;
            if (atmosphere.cloud_coverage - lit.cloud_coverage).abs() <= COVER_STEP * span.frames {
                atmosphere.cloud_coverage = lit.cloud_coverage;
            }
        }
        moved == *next && self.steps == next.steps && self.near(next, span)
    }

    /// How far the clouds moved from these clouds to `next` along x, y and z, by the sky's time, the
    /// wind and the camera's place. The place is `d.xz / d.y`, so the numbers are the direction's
    /// shift for each unit of the view's height. The flat keys' field moves by the drift at every
    /// height of its slab, which moves the clouds along the place by the drift over the plane's
    /// distance: exactly at the flat layer's plane, in the middle of the slab, and a little more or
    /// less at its floor and its ceiling. A layered sky's clouds move with the wind, so the drift
    /// follows the layer that hides most of the sky, at the height that the camera sees of it: near
    /// the base from below, the middle from above. A camera that flies one way moves the clouds the
    /// other way, and one that climbs moves them down. A layered sky's own clock also bores and grows
    /// its clouds, which no shift of the history follows: a tick of that clock without wind or a
    /// camera's move is no movement, and the frame that sees it marches every pixel instead of
    /// holding its blocks. `None` for clouds that did not move, for a camera at the very height that
    /// the drift follows, and for a sky of another kind.
    fn way_to(&self, next: &Self) -> Option<[f32; 3]> {
        let from = self.background.cloud_clock()?;
        let to = next.background.cloud_clock()?;
        let offset = |background: &Background| match background.source {
            BackgroundSource::Atmosphere(atmosphere) => atmosphere.clouds.wind_offset,
            _ => 0.0,
        };
        let previous_offset = offset(&self.background);
        let next_offset = offset(&next.background);
        if from.time == to.time && previous_offset == next_offset && self.place == next.place {
            return None;
        }
        if let BackgroundSource::Atmosphere(atmosphere) = next.background.source
            && atmosphere.clouds.on
        {
            let (height, middle) = next.followed()?;
            if height.abs() < 1e-3 {
                return None;
            }
            let faster = 1.0 + middle.clamp(0.0, 10.0) / 10.0;
            let travel = f64::from(atmosphere.clouds.wind) * f64::from(to.time - from.time)
                + f64::from(next_offset - previous_offset);
            let heading = f64::from(atmosphere.clouds.wind_direction).to_radians();
            let shift = -travel * 1e-3 * faster / height;
            let flight = |k: usize| f64::from(next.place[k] - self.place[k]) / height;
            let drift = [
                (heading.sin() * shift + flight(0)) as f32,
                flight(1) as f32,
                (-heading.cos() * shift + flight(2)) as f32,
            ];
            return (drift != [0.0; 3]).then_some(drift);
        }
        let elevation = 1.0 + (0.1 - 1.0) * to.elevation;
        let drift = (to.time - from.time) * to.speed * DRIFT_TEXELS;
        let flat = drift * elevation / (to.scale * PATTERN_TEXELS).max(f32::MIN_POSITIVE);
        Some([flat, 0.0, flat])
    }

    /// How far over the camera the height stands that the history of a layered sky follows, and the
    /// middle of its layer, in kilometres: of the layer that hides most of the sky, near the base from
    /// below and the middle from above. `None` for clouds of another kind.
    fn followed(&self) -> Option<(f64, f64)> {
        let BackgroundSource::Atmosphere(atmosphere) = self.background.source else {
            return None;
        };
        let layer = atmosphere.clouds.drawn().iter().max_by(|a, b| {
            let weight =
                |l: &crate::cloud_layers::CloudLayer| l.coverage * l.density * l.thickness.max(1.0);
            weight(a).total_cmp(&weight(b))
        })?;
        let up = |share: f32| f64::from((layer.base + layer.thickness * share).max(1.0)) * 1e-3;
        let eye = f64::from(self.place[1]);
        let under = eye < f64::from(layer.base) * 1e-3;
        let middle = up(0.5);
        let height = if under { up(SEEN_FROM_BELOW) } else { middle };
        Some((height - eye, middle))
    }

    /// How much the light on the clouds changes from these clouds to `next`, as a share of itself,
    /// from the turn of the sun and the moon. The light takes more of the air's color the lower its
    /// body stands, so the same turn changes it most at sunrise and at sunset. A step of the flat
    /// keys' coverage adds what it changes of a cloud's edge.
    fn relit(&self, next: &Self) -> f32 {
        let (BackgroundSource::Atmosphere(from), BackgroundSource::Atmosphere(to)) =
            (self.background.source, next.background.source)
        else {
            return 0.0;
        };
        let bodies = [
            (
                from.sun_position,
                to.sun_position,
                [from.sun_intensity, to.sun_intensity],
            ),
            (
                from.moon_position,
                to.moon_position,
                [from.moon_intensity, to.moon_intensity],
            ),
        ];
        // The change of both bodies, and the weight of their light, which ends as they sink under the
        // horizon.
        let (mut change, mut light) = (0.0, 0.0);
        for (a, b, lights) in bodies {
            let unit = |v: [f32; 3]| {
                let length = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
                v.map(|x| x / length.max(f32::MIN_POSITIVE))
            };
            let (a, b) = (unit(a), unit(b));
            let turn = (0..3).map(|k| (b[k] - a[k]).powi(2)).sum::<f32>().sqrt();
            let air = |height: f32| AIR_DEPTH / (height.max(0.0) + AIR_CURVE);
            let most = lights[0].max(lights[1]);
            let dimmed = (lights[1] - lights[0]).abs() / most.max(f32::MIN_POSITIVE);
            let weight = most * ((a[1].max(b[1]) + LIGHT_ENDS) / LIGHT_ENDS).clamp(0.0, 1.0);
            light += weight;
            change += weight * (turn + (air(b[1]) - air(a[1])).abs() + dimmed);
        }
        let covered = if to.clouds.on {
            0.0
        } else {
            (to.cloud_coverage - from.cloud_coverage).abs() * COVER_SHOWS
        };
        change / light.max(f32::MIN_POSITIVE) + covered
    }

    /// True while a layer of the physical sky's own clouds can lie under the camera.
    fn over_clouds(&self) -> bool {
        match self.background.source {
            BackgroundSource::Atmosphere(atmosphere) if atmosphere.clouds.on => atmosphere
                .clouds
                .drawn()
                .iter()
                .any(|layer| self.place[1] >= layer.base * 1e-3),
            _ => false,
        }
    }

    /// True while the physical sky draws its own layered clouds.
    fn layered(&self) -> bool {
        matches!(self.background.source, BackgroundSource::Atmosphere(atmosphere) if atmosphere.clouds.on)
    }

    /// True while the camera stands among the physical sky's own clouds: inside the height of a
    /// layer that draws, its towers too, or with one layer over it and another under it. The clouds
    /// round such a camera move past at many speeds and both ways, and the history follows one height.
    /// The towers count up to the height that their layer allows. Most stand far under it, but a few
    /// under a full cover come close, and a storm's flat top may reach it.
    fn among_clouds(&self) -> bool {
        let BackgroundSource::Atmosphere(atmosphere) = self.background.source else {
            return false;
        };
        let eye = self.place[1];
        let (mut over, mut under) = (false, false);
        for layer in atmosphere.clouds.drawn() {
            if layer.coverage <= 0.0 {
                continue;
            }
            let body = layer.base + layer.thickness;
            let top = if layer.towers > 0.0 && layer.thickness > 0.0 {
                layer.top.max(body)
            } else {
                body
            };
            // A camera at a layer's edge has it on both sides.
            over |= eye <= top * 1e-3;
            under |= eye >= layer.base * 1e-3;
        }
        over && under
    }

    /// True when the sun or the moon, shining over both, turned from these clouds to `next` by more
    /// than [`LIGHT_JUMP_DEGREES`] in each of `frames`.
    fn light_jumps_to(&self, next: &Self, frames: f32) -> bool {
        let (BackgroundSource::Atmosphere(from), BackgroundSource::Atmosphere(to)) =
            (self.background.source, next.background.source)
        else {
            return false;
        };
        let most = (LIGHT_JUMP_DEGREES * frames).to_radians().cos();
        let jumped = |from: [f32; 3], to: [f32; 3], shines: bool| {
            let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
            shines && dot(from, to) < most * (dot(from, from) * dot(to, to)).sqrt()
        };
        jumped(
            from.sun_position,
            to.sun_position,
            from.sun_intensity > 0.0 && to.sun_intensity > 0.0,
        ) || jumped(
            from.moon_position,
            to.moon_position,
            from.moon_intensity > 0.0 && to.moon_intensity > 0.0,
        )
    }

    /// True when `next` differs too much from these clouds for their history to stand for it: the
    /// light on them jumped in a step of `frames`, or the clouds themselves changed much.
    fn leaps_to(&self, next: &Self, frames: f32) -> bool {
        let flat_leap = || {
            let (from, to) = (self.background.clouds(), next.background.clouds());
            (0..4).any(|k| leaps(from[k], to[k], [1.0, 1.0, 1.0, 0.0][k], CLOUD_LEAP))
        };
        let (BackgroundSource::Atmosphere(from), BackgroundSource::Atmosphere(to)) =
            (self.background.source, next.background.source)
        else {
            return flat_leap();
        };
        let cloud_leap = match (from.clouds.on, to.clouds.on) {
            (true, true) => from.clouds.leaps_to(&to.clouds, CLOUD_LEAP),
            (false, false) => flat_leap(),
            _ => true,
        };
        cloud_leap || self.light_jumps_to(next, frames)
    }

    /// True when the camera and the sky's tables of `next` stand no more than a short step from
    /// where these clouds had them: a step for each frame of `span`, so that a climb which a slow
    /// frame lengthens is no cut.
    fn near(&self, next: &Self, span: Span) -> bool {
        let heights = match (self.sky_height, next.sky_height) {
            (Some(from), Some(to)) => {
                (to - from).abs() <= 2.0 * table_hold(from.max(to)) * span.tables
            }
            (from, to) => from == to,
        };
        let moved: f32 = (0..3)
            .map(|k| (next.place[k] - self.place[k]).powi(2))
            .sum();
        heights && moved <= (PLACE_STEP * span.frames).powi(2)
    }

    /// True when `next` differs from these clouds only by a short step of the physical sky's
    /// tables, as a camera that climbs or descends makes, or of the camera's place, in a step of
    /// `span`: their light changes as little as a turn changes the clouds that a pixel sees.
    fn stepped_to(&self, next: &Self, span: Span) -> bool {
        self != next
            && self.near(next, span)
            && *next
                == Self {
                    sky_height: next.sky_height,
                    place: next.place,
                    ..*self
                }
    }
}

/// The camera as the step sees it in one frame.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct CloudView {
    /// The view and projection for positions relative to the camera, without the sub-pixel offset
    /// of anti-aliasing.
    pub(crate) view_proj: Mat4,
    /// True for an orthographic camera, whose pixels all look the same way.
    pub(crate) orthographic: bool,
    /// The corner of the canvas, or of a mirror's target, that the frame draws, in pixels.
    pub(crate) size: (u32, u32),
    /// The canvas, or a mirror's target, in pixels, which the histories match.
    pub(crate) canvas: (u32, u32),
}

/// The points across each side of the view at which [`CloudView::drift_pixels`] measures the drift.
const DRIFT_SAMPLES: u16 = 5;

impl CloudView {
    /// The most pixels of the drawn corner that clouds cross for a step of `drift` along
    /// x, y and z: the most among a grid of points over the view. The clouds near the zenith cross
    /// the most, and those at the edge of a view that holds it cross more than it. Rays below the horizon
    /// count only where clouds lie `below` the camera, as a layered sky's can and the flat keys' slab
    /// cannot: a ray that sees no cloud crosses nothing. `to_direction` is the inverse of the
    /// view's matrix.
    fn drift_pixels(&self, to_direction: &Mat4, drift: [f32; 3], below: bool) -> f32 {
        let half = [self.size.0 as f32 * 0.5, self.size.1 as f32 * 0.5];
        let pixel = |d: [f32; 3]| {
            let clip = apply(&self.view_proj, [d[0], d[1], d[2], 0.0]);
            (clip[3] > 0.0).then(|| [clip[0] / clip[3] * half[0], clip[1] / clip[3] * half[1]])
        };
        let crossed = |d: [f32; 3]| {
            if !below && d[1] <= 0.0 {
                return 0.0;
            }
            let then: [f32; 3] = std::array::from_fn(|k| d[k] + drift[k] * d[1]);
            match (pixel(d), pixel(then)) {
                // A distance too large to square is infinite, which counts as too far, as it is.
                (Some(now), Some(then)) => {
                    ((now[0] - then[0]).powi(2) + (now[1] - then[1]).powi(2)).sqrt()
                }
                _ => f32::INFINITY,
            }
        };
        let last = f32::from(DRIFT_SAMPLES - 1);
        let mut most: f32 = 0.0;
        for row in 0..DRIFT_SAMPLES {
            for column in 0..DRIFT_SAMPLES {
                let ndc = [
                    f32::from(column) / last * 2.0 - 1.0,
                    f32::from(row) / last * 2.0 - 1.0,
                ];
                let p = apply(to_direction, [ndc[0], ndc[1], 0.5, 1.0]);
                most = most.max(crossed([p[0] / p[3], p[1] / p[3], p[2] / p[3]]));
            }
        }
        most
    }
}

/// The frames that march every pixel once while the clouds cross `pixels` in a frame of
/// [`ROUND_RATE`], and their light changes by `relit` in it: the most, halved until a round stays within
/// its bounds. The clouds alone take no fewer turns than the fewest.
fn turns_of_a_round(pixels: f32, relit: f32) -> u32 {
    let mut turns = TURNS;
    while turns > FEWEST_TURNS && turns as f32 * pixels > ROUND_PIXELS {
        turns /= 2;
    }
    while turns > 1 && turns as f32 * relit > ROUND_LIGHT {
        turns /= 2;
    }
    turns
}

/// The column-major matrix `m` applied to `v`.
#[inline(never)]
fn apply(m: &Mat4, v: [f32; 4]) -> [f32; 4] {
    std::array::from_fn(|row| (0..4).map(|column| m[column * 4 + row] * v[column]).sum())
}

/// One frame of the step, as the frame builder works it out.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct CloudFrame {
    /// The inverse of this frame's view and projection, which turns a pixel into its direction.
    to_direction: Mat4,
    /// The last frame's view and projection, which find where it saw a direction.
    last_view_proj: Mat4,
    /// This frame's drawn corner and the last frame's, in pixels.
    size: (u32, u32),
    last_size: (u32, u32),
    /// The share of this frame's march in the history, from just above 0 to 1.
    share: f32,
    orthographic: bool,
    /// The way from where this frame sees the clouds back to where the last frame saw them along x,
    /// y and z, for each unit of the view's height.
    drift: [f32; 3],
    /// The frame's place in the sequence of starts.
    sequence: u32,
    /// The frames that march every pixel once, and this frame's turn among them.
    turns: u32,
    turn: u32,
    /// The frame's number among the frames that the step marched.
    steps: u32,
    /// The history that the frame's draw reads, which its step writes when it marches.
    pub(crate) parity: u8,
    /// True when the frame marches; false once the history settled and nothing changed.
    pub(crate) marches: bool,
    /// True when the frame marches the reference march, whose rays sweep each pixel's area at the
    /// noise's full detail.
    reference: bool,
    /// The size of the history targets that the frame's passes draw into and the sky reads.
    history: Size,
}

impl CloudFrame {
    /// The frame, marching every pixel with no history: after the histories' textures were made
    /// again, when they hold nothing that the frame can blend with.
    pub(crate) fn restart(&mut self) {
        self.marches = true;
        self.share = 1.0;
        self.turns = 1;
        self.turn = 0;
    }

    /// The matrix from this frame's pixels to directions, and the size that the frame draws.
    #[cfg(test)]
    pub(crate) fn seen(&self) -> (Mat4, (u32, u32)) {
        (self.to_direction, self.size)
    }

    /// Where the last frame saw the clouds that this frame sees toward `d`, in its clip space from
    /// -1 to 1, as the shader's `cloud_direction_then` and its view matrix find it.
    #[cfg(test)]
    pub(crate) fn found(&self, d: [f32; 3]) -> [f32; 2] {
        let then: [f32; 3] = std::array::from_fn(|k| d[k] + self.drift[k] * d[1]);
        let clip = apply(&self.last_view_proj, [then[0], then[1], then[2], 0.0]);
        [clip[0] / clip[3], clip[1] / clip[3]]
    }

    /// The frames that march every pixel once, and the share of this frame's march in the history.
    #[cfg(test)]
    pub(crate) fn pace(&self) -> (u32, f32) {
        (self.turns, self.share)
    }

    /// A frame of a still camera whose draw reads history `parity`, which its step writes when it
    /// `marches`.
    #[cfg(test)]
    pub(crate) fn still(parity: u8, marches: bool) -> Self {
        let mut identity = [0.0; 16];
        for k in 0..4 {
            identity[k * 5] = 1.0;
        }
        Self {
            to_direction: identity,
            last_view_proj: identity,
            size: (320, 180),
            last_size: (320, 180),
            share: 0.5,
            orthographic: false,
            drift: [0.0; 3],
            sequence: 1,
            turns: 1,
            turn: 0,
            steps: 1,
            parity,
            marches,
            reference: false,
            history: Size::Full,
        }
    }
}

/// What the camera and the clouds were when the history last blended a frame.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Seen {
    view: CloudView,
    source: CloudSource,
}

/// How much the history holds from frame to frame.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct CloudHistoryState {
    /// What the last frame saw, or `None` before a frame or after a frame that drew no step.
    last: Option<Seen>,
    /// The frames that the history averages, 0 for none.
    frames: u32,
    /// The frames in a row that saw the same clouds as the frame before them.
    held: u32,
    /// The frames in a row whose light or clouds leapt.
    leaps: u32,
    /// The place of the last march in the sequence of starts. A frame that marches every pixel
    /// moves it on, and while a view marches in turns, each round of them does.
    sequence: u32,
    /// The next frame's turn while a view marches in turns, 0 otherwise.
    turn: u32,
    /// The turns of the round that the last frame marched in, 0 when it marched every pixel.
    round: u32,
    /// True while blocks still hold what they marched before a step too large to blend, which came
    /// inside a round: the round after it keeps nothing either.
    stale: bool,
    /// True from a step too large to blend until every block marched after it. Clouds that stop
    /// before that leave blocks of the old picture, so they start again.
    sought: bool,
    /// The frames that the step marched.
    steps: u32,
    /// The history that the last march wrote.
    parity: u8,
    /// The sketch's time in seconds at this frame and at the last frame that the step took, and the
    /// frames between them.
    now: f32,
    then: f32,
    waited: u32,
    /// How many frames of [`ROUND_RATE`] the last step lasted.
    lasted: f32,
}

impl CloudHistoryState {
    /// Tells the history the sketch's time in seconds. Call it in every frame before its step, also in
    /// one where the history waits, as a mirror's does: the next step counts all of them.
    pub(crate) fn set_clock(&mut self, now: f32) {
        self.now = now;
        self.waited += 1;
    }

    /// The step of a frame that sees the clouds of `source` through `view`, or `None` for a view
    /// whose matrix has no inverse. A still view averages `settled` frames, then stops marching.
    /// Call it once per recorded frame.
    #[inline(never)]
    pub(crate) fn advance(
        &mut self,
        view: CloudView,
        source: CloudSource,
        settled: u32,
    ) -> Option<CloudFrame> {
        let Some(to_direction) = invert(&view.view_proj) else {
            self.forget();
            return None;
        };
        let seen = Seen { view, source };
        let last = self.last.replace(seen);
        // How many frames of the rounds' rate each frame since the last step lasted.
        let lasted = (self.now - self.then) / self.waited.max(1) as f32;
        let frames = (lasted * ROUND_RATE).clamp(1.0, LONGEST_FRAME * ROUND_RATE);
        let span = Span {
            frames,
            tables: frames.max(self.lasted),
        };
        self.then = self.now;
        self.waited = 0;
        self.lasted = frames;
        // The histories are as large as the canvas, so a new canvas makes them again, empty.
        let reset = self.frames == 0 || last.is_none_or(|last| last.view.canvas != view.canvas);
        let changed = last.is_some_and(|last| last != seen);
        let moved = last
            .and_then(|last| last.source.way_to(&source))
            .map(|drift| {
                (
                    drift,
                    view.drift_pixels(&to_direction, drift, source.over_clouds()),
                )
            });
        let close = moved.filter(|&(_, pixels)| pixels <= JUMP_PIXELS * frames);
        let same = last.is_some_and(|last| last.source.same_clouds(&source, span));
        let drift = close.filter(|_| same);
        // A camera that cuts to another place, and a jump of the sky's time, bring other clouds to
        // every pixel, or carry the same clouds too far for the drift to find them. They do so in a
        // frame that changes a setting as well.
        let cut = moved.is_some() && close.is_none()
            || last.is_some_and(|last| !last.source.near(&source, span));
        let new_clouds = cut
            || drift.is_none()
                && last.is_some_and(|last| {
                    last.source != source && !last.source.stepped_to(&source, span)
                });
        // New clouds after clouds that were the same for a few frames, still or drifting: the
        // history holds the old clouds, and kept at any share they would linger, over many frames
        // where the view marches in turns. The frame marches every pixel either way. It starts again
        // however few marches the history holds. Layered clouds do so at every change, since one march
        // of them shows no grain. The flat keys' clouds that change in most frames, as a dragged
        // setting does, keep a few frames after the first change, as a turn does, and so do clouds
        // that a climbing camera's tables light a step apart. Every cut starts the history again
        // whatever came before: its history stands in other places.
        let layered = source.layered();
        let renewed = cut || new_clouds && (layered || self.held > MOVING_FRAMES);
        self.held = if new_clouds { 0 } else { self.held + 1 };
        // A leap starts the history again however few frames it holds. A sky that leaps in every
        // frame starts it once, then keeps a few frames, as a turn does, and starts it again as it
        // comes to rest, so nothing of the skies on the way stays in the picture.
        // Under clouds that stand still each change of the light marches every pixel, so a leap there
        // counts by the frame: it asks for no more pixels, and only decides what the frame keeps.
        let counted = if drift.is_some() { frames } else { 1.0 };
        let leaps = last.is_some_and(|last| last.source.leaps_to(&source, counted));
        let leapt = if leaps {
            self.leaps == 0
        } else {
            self.leaps > 1
        };
        self.leaps = if leaps { self.leaps + 1 } else { 0 };
        // A camera that turns or flies marches in turns as a still one does: a frame finds the rest
        // of its pixels in the history, and marches those that the last frame did not see.
        let turned = last.is_some_and(|last| last.view != view);
        // The clouds round a camera among them move at many speeds, as they drift or it flies, so no
        // history stands in the right place for them. A camera that only turns there keeps its own.
        let among = source.among_clouds()
            && last.is_some_and(|last| {
                drift.map_or(last.source != source, |(drift, _)| drift != [0.0; 3])
            });
        let in_turns = !leapt
            && !reset
            && !among
            && !view.orthographic
            && last.is_some_and(|last| !last.view.orthographic)
            && !new_clouds
            && (drift.is_some() || turned);
        let unfinished = !in_turns && self.sought;
        if !in_turns {
            self.turn = 0;
            self.round = 0;
            self.stale = false;
            self.sought = false;
        }
        let crossed = drift.map_or(0.0, |(_, pixels)| pixels);
        let relit = last.map_or(0.0, |last| last.source.relit(&source));
        let swung = last.is_some_and(|last| last.source.light_jumps_to(&source, 1.0));
        // A step that keeps nothing of a pixel past its turn.
        let far = crossed > BLEND_PIXELS || swung;
        // The fewest marches of a pixel that show no grain. While the light moves, they hold nearly
        // one light together, so clouds that need two of them take shorter rounds.
        let least = if layered {
            LAYERED_FRAMES
        } else {
            TURNING_FRAMES
        };
        if in_turns {
            // A round keeps its turns, so it marches every block once. Clouds that move faster than
            // it allows start a shorter one at once.
            let turns = turns_of_a_round(crossed / frames, relit * least as f32 / frames);
            if self.turn == 0 || turns < self.round {
                // A round cut short leaves blocks that did not march since a step too large to
                // blend, so the next one keeps nothing either.
                self.stale |= self.turn > 0 && self.sought;
                self.turn = 0;
                // Once the clouds and their light go on slowly, blocks that still hold what came before
                // a far step go first, in a round no longer than the last. At a speed that makes a far
                // step in the longest frame, the speed alone sets the turns, however short this frame
                // is: far steps come from slow frames, which short rounds make.
                let over = frames / (LONGEST_FRAME * ROUND_RATE);
                let slow = crossed <= BLEND_PIXELS * over
                    && last.is_none_or(|last| !last.source.light_jumps_to(&source, over));
                self.round = if self.stale && slow {
                    turns.min(self.round)
                } else {
                    turns
                };
            }
        }
        let marches =
            if reset || renewed || leapt || among || unfinished || (changed && view.orthographic) {
                // An orthographic camera that turns looks a new way at every pixel, and no pixel's
                // history holds that direction.
                self.frames = 1;
                true
            } else if in_turns {
                // Each round of turns adds one march to every pixel's history.
                if self.turn == 0 {
                    let most = if self.stale {
                        1
                    } else if layered || turned {
                        least
                    } else {
                        // Under a light that moves, more marches would hold more than one light.
                        let lit = ROUND_LIGHT / (self.round as f32 * relit).max(f32::MIN_POSITIVE);
                        (lit as u32).clamp(least, DRIFTING_FRAMES)
                    };
                    self.frames = (self.frames + 1).min(most);
                    self.sought = self.stale;
                    self.stale = false;
                }
                if far {
                    // The blocks that had their turn before the step keep the old picture until the next
                    // round, which then keeps nothing either.
                    self.frames = 1;
                    self.stale |= self.turn > 0;
                    self.sought = true;
                }
                true
            } else if changed {
                self.frames = (self.frames + 1).min(MOVING_FRAMES);
                true
            } else if self.frames >= settled {
                false
            } else {
                self.frames += 1;
                true
            };
        if marches {
            self.parity ^= 1;
            self.steps = self.steps.wrapping_add(1);
            if self.turn == 0 {
                self.sequence = self.sequence.wrapping_add(1);
            }
        }
        let turn = self.turn;
        if in_turns {
            self.turn = (self.turn + 1) % self.round;
        }
        let last = last.map_or(view, |last| last.view);
        Some(CloudFrame {
            to_direction,
            last_view_proj: last.view_proj,
            size: view.size,
            last_size: last.size,
            share: 1.0 / self.frames as f32,
            orthographic: view.orthographic,
            drift: drift.map_or([0.0; 3], |(drift, _)| drift),
            sequence: self.sequence,
            turns: self.round.max(1),
            turn,
            steps: self.steps,
            parity: self.parity,
            marches,
            reference: false,
            history: Size::Full,
        })
    }

    /// The step of a frame that records but draws nothing, as a frame that only loads does: the
    /// frame that [`Self::advance`] gives, marching nothing, with the history left as the last
    /// frame that drew left it.
    pub(crate) fn advance_without_drawing(
        &mut self,
        view: CloudView,
        source: CloudSource,
        settled: u32,
    ) -> Option<CloudFrame> {
        let kept = *self;
        let frame = self.advance(view, source, settled);
        *self = kept;
        frame.map(|frame| CloudFrame {
            marches: false,
            ..frame
        })
    }

    /// Starts the history again after the frame made the histories' textures again: from the
    /// frame that the step just marched with no history, or, for a frame that drew nothing, from
    /// the next frame, since the new textures hold nothing.
    pub(crate) fn restart(&mut self, drawn: bool) {
        if drawn {
            self.frames = self.frames.min(1);
            self.turn = 0;
            self.round = 0;
            self.stale = false;
        } else {
            self.forget();
        }
    }

    /// Forgets the history, so the next frame marches with none: after a frame that drew no step.
    pub(crate) fn forget(&mut self) {
        self.last = None;
        self.frames = 0;
        self.held = 0;
        self.turn = 0;
        self.round = 0;
        self.stale = false;
    }
}

/// The step's uniform block, laid out as `CloudFrame` in `cloud_volume.wgsl` reads it.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
struct Block {
    to_direction: Mat4,
    last_view_proj: Mat4,
    size: [f32; 4],
    last: [f32; 4],
    blend: [f32; 4],
    sequence: [u32; 4],
}

const _: () = assert!(std::mem::size_of::<Block>() <= BLOCK);

impl Block {
    /// The block of `frame`, on a canvas of `canvas` pixels, which the histories match.
    fn of(frame: &CloudFrame, canvas: (u32, u32)) -> Self {
        let pixels = |(width, height): (u32, u32)| [width.max(1) as f32, height.max(1) as f32];
        let [width, height] = pixels(frame.size);
        let [canvas_width, canvas_height] = pixels(canvas);
        let [last_width, last_height] = pixels(frame.last_size);
        Self {
            to_direction: frame.to_direction,
            last_view_proj: frame.last_view_proj,
            size: [width, height, canvas_width, canvas_height],
            last: [last_width, last_height, frame.drift[0], frame.drift[2]],
            blend: [
                frame.share,
                if frame.orthographic { 1.0 } else { 0.0 },
                if frame.reference { 1.0 } else { 0.0 },
                frame.drift[1],
            ],
            sequence: [frame.sequence, frame.turns, frame.turn, frame.steps],
        }
    }
}

/// What the step draws with in one frame: the frame graph's step and its histories' texture ids,
/// the canvas they match, and whether the graph made its textures again.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct CloudSteps {
    pub(crate) frame: Option<CloudFrame>,
    pub(crate) histories: Option<[u32; 2]>,
    pub(crate) canvas: (u32, u32),
    pub(crate) textures_made: bool,
}

/// The cloud steps of a frame: the camera's and the mirrors', by the place of each view's history.
/// The frame graph places their passes, and a frame builder records them.
#[derive(Debug, Default)]
pub(crate) struct CloudPasses {
    /// The camera's step in the frame, while the sky marches its clouds.
    camera: Option<CloudFrame>,
    /// The mirrors that keep a history of their clouds, with their steps in the frame.
    mirrors: [Option<MirrorClouds>; MIRRORS],
    declared: bool,
    /// True when the frame made the histories' textures again, so its steps marched with no
    /// history.
    restarted: bool,
    /// The histories' textures, found once for each compile of the graph.
    textures: [CompileCache<[u32; 2]>; HISTORIES],
}

impl CloudPasses {
    /// Gives the frame the camera's step, or none with `None`. Returns true when the step starts or
    /// stops, so the passes must be declared again.
    pub(crate) fn set_camera(&mut self, clouds: Option<CloudFrame>) -> bool {
        let was = self.camera.is_some();
        let had = self.history(0);
        self.camera = clouds;
        self.restarted = false;
        was != self.camera.is_some() || had != self.history(0)
    }

    /// Gives the frame the mirrors that keep a history of their clouds, with their steps. Returns
    /// true when the passes must be declared again: when another mirror keeps one, or a mirror's
    /// size changes. A mirror that waits for its turn keeps its passes in the plan.
    #[optimize(size)]
    pub(crate) fn set_mirrors(&mut self, mirrors: [Option<MirrorClouds>; MIRRORS]) -> bool {
        let declares = |mirrors: &[Option<MirrorClouds>; MIRRORS]| {
            mirrors.map(|mirror| mirror.map(|mirror| (mirror.view, mirror.size)))
        };
        let changed = declares(&mirrors) != declares(&self.mirrors);
        self.mirrors = mirrors;
        changed
    }

    /// True while the frame keeps the camera's histories.
    pub(crate) fn on(&self) -> bool {
        self.camera.is_some()
    }

    /// True when this frame made the histories' textures again, so the steps marched with no history
    /// and each history starts again from its step.
    pub(crate) fn restarted(&self) -> bool {
        self.restarted
    }

    /// Makes the frame's steps march with no history, into the history that the frame draws, as the
    /// histories' new textures hold no clouds.
    #[optimize(size)]
    pub(crate) fn restart(&mut self) {
        let Some(camera) = self.camera.as_mut() else {
            return;
        };
        camera.restart();
        for mirror in self.mirrors.iter_mut().flatten() {
            if let Some(clouds) = mirror.frame.as_mut() {
                clouds.restart();
            }
        }
        self.restarted = true;
    }

    /// The view and the size of the history at `place`, or `None` while no view keeps it.
    fn kept(&self, place: usize) -> Option<(ViewId, Size)> {
        match place.checked_sub(1) {
            None => Some((ViewId::CAMERA, self.history(0))),
            Some(mirror) => self.mirrors[mirror].map(|mirror| (mirror.view, mirror.size)),
        }
    }

    /// The size of the history at `place`: the camera's clouds' size, or the mirror's picture.
    fn history(&self, place: usize) -> Size {
        match place.checked_sub(1) {
            None => self
                .camera
                .as_ref()
                .map_or(Size::Full, |camera| camera.history),
            Some(mirror) => self.mirrors[mirror].map_or(Size::Full, |mirror| mirror.size),
        }
    }

    /// The step of the history at `place` in the frame.
    fn frame(&self, place: usize) -> Option<&CloudFrame> {
        match place.checked_sub(1) {
            None => self.camera.as_ref(),
            Some(mirror) => self.mirrors[mirror].as_ref()?.frame.as_ref(),
        }
    }

    /// The view of each history, by the history's place: the camera, then the mirrors.
    pub(crate) fn views(&self) -> [Option<ViewId>; HISTORIES] {
        std::array::from_fn(|place| self.kept(place).map(|(view, _)| view))
    }

    /// Notes that the passes are being declared, for a frame that draws views or none.
    pub(crate) fn declare(&mut self, views: bool) {
        self.declared = self.on() && views;
    }

    /// The names, the format and the size of the histories at `place`, while the declared passes
    /// keep them.
    pub(crate) fn histories(&self, place: usize) -> Option<([&'static str; 2], Target, Size)> {
        let (_, size) = self.kept(place).filter(|_| self.declared)?;
        Some((TARGETS[place], Target::color(FORMAT), size))
    }

    /// The names of the histories that the draw of `view` reads, while the declared passes keep
    /// them: the camera and the mirrors draw their clouds from what their step left.
    pub(crate) fn read_by(&self, view: ViewId) -> Option<[&'static str; 2]> {
        let place = (self.views().iter()).position(|&kept| kept == Some(view))?;
        self.declared.then_some(TARGETS[place])
    }

    /// The steps into the two histories at `place`, of `size`: each writes one and reads the other
    /// as the last frame left it. A frame records at most the pass of its parity (see
    /// [`CloudPasses::draws`]), and the view's opaque pass reads both.
    #[optimize(size)]
    pub(crate) fn passes(place: usize, size: Size) -> [Pass; 2] {
        let [even, odd] = PASSES[place];
        let [first, second] = TARGETS[place];
        let pass = |name| Pass::new(name, PassKind::Fullscreen).size(size);
        [
            pass(even).writes(first).reads_so_far(second),
            pass(odd).writes(second).reads(first),
        ]
    }

    /// True when the frame draws the step `step`, twice the place of its history plus its parity. A
    /// frame marches into the history that its draw reads, and a settled one marches none.
    pub(crate) fn draws(&self, step: u8) -> bool {
        self.frame(usize::from(step / 2))
            .is_some_and(|clouds| clouds.marches && clouds.parity == step % 2)
    }

    /// The textures of the histories that the declared passes keep, from `find` once for each
    /// `stamp`, for [`CloudPasses::steps`].
    #[optimize(size)]
    pub(crate) fn find(
        &self,
        stamp: PlanStamp,
        find: impl Fn(&str) -> Option<u32>,
    ) -> [CompileCache<[u32; 2]>; HISTORIES] {
        let mut textures = self.textures;
        for (place, found) in textures.iter_mut().enumerate() {
            if let Some((names, ..)) = self.histories(place) {
                found.get_or(stamp, || {
                    names.map(|name| find(name).expect("the cloud step reads both histories"))
                });
            }
        }
        textures
    }

    /// What each view's step draws with in this frame: the step, its histories' `textures` while the
    /// passes hold it, and the histories' size on a canvas of `canvas` at render scale `scale`.
    /// `textures_made` says that the frame made the plan's textures again.
    #[optimize(size)]
    pub(crate) fn steps(
        &mut self,
        textures: [CompileCache<[u32; 2]>; HISTORIES],
        canvas: (u32, u32),
        scale: RenderScale,
        textures_made: bool,
    ) -> [CloudSteps; HISTORIES] {
        self.textures = textures;
        std::array::from_fn(|place| {
            let kept = self.histories(place).is_some();
            let mirror = self.kept(place).filter(|_| place != 0);
            CloudSteps {
                frame: self.frame(place).copied().filter(|_| kept),
                histories: textures[place].last().filter(|_| kept),
                canvas: match place {
                    0 => self.history(0).made(canvas, scale),
                    _ => mirror.map_or(canvas, |(_, size)| size.made(canvas, scale)),
                },
                textures_made,
            }
        })
    }
}

/// The side in pixels of the squares of blocks that the turns run through, as `cloud_volume.wgsl` has
/// it.
const SQUARE: u32 = 32;

/// The instances of the march's draw in a round of turns: for each square of the picture, the
/// blocks that march in one turn. WebGL2 draws the picture in the last rows of its target, where it
/// can touch one row of squares more, so there is one more row, which draws nothing elsewhere.
fn march_instances(frame: CloudFrame) -> u32 {
    let (width, height) = frame.size;
    width.div_ceil(SQUARE) * (height.div_ceil(SQUARE) + 1) * (TURNS / frame.turns)
}

/// The ids of one step's GPU objects.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct CloudHistoryIds {
    /// The uniform buffer of the step's block.
    pub(crate) buffer: u32,
    /// The linear sampler that the step reads the last history with.
    pub(crate) sampler: u32,
    /// The bind group of each history, at this id and the next.
    pub(crate) first_group: u32,
}

impl CloudHistoryIds {
    /// Takes the ids of every view's step from `ids`.
    pub(crate) const fn take_each(ids: &mut IdRow) -> [Self; HISTORIES] {
        let mut each = [Self {
            buffer: 0,
            sampler: 0,
            first_group: 0,
        }; HISTORIES];
        let mut place = 0;
        while place < HISTORIES {
            each[place] = Self {
                buffer: ids.buffers(1),
                sampler: ids.samplers(1),
                first_group: ids.groups(2),
            };
            place += 1;
        }
        each
    }
}

/// The step's pipeline, block and bind groups, and whether this frame draws with them.
#[derive(Debug)]
pub(crate) struct CloudHistory {
    ids: CloudHistoryIds,
    /// The step's pipeline for the frame's sky, or 0 while none is wanted.
    pipeline: u32,
    /// The pipeline that moves the history at every pixel before the march of a round of turns.
    kept: u32,
    /// True once the GPU has the buffer and the sampler.
    created: bool,
    /// The block in the buffer, once written.
    written: Option<Block>,
    /// The histories' texture ids that the groups bind, once made.
    bound: Option<[u32; 2]>,
    /// This frame's step, once its groups are ready.
    frame: Option<CloudFrame>,
}

impl CloudHistory {
    /// Bytes a frame may copy into its arena: the block.
    pub(crate) const UPLOAD_BYTES: usize = BLOCK;

    pub(crate) fn new(ids: CloudHistoryIds) -> Self {
        Self {
            ids,
            pipeline: 0,
            kept: 0,
            created: false,
            written: None,
            bound: None,
            frame: None,
        }
    }

    /// Asks `pipelines` for the step's two pipelines of the sky that `cloud` draws, the template of the
    /// sky's cloud draw, or for none with 0.
    #[inline(never)]
    pub(crate) fn request_pipeline(&mut self, pipelines: &mut PipelineCache, cloud: u32) {
        let templates = match cloud {
            template::BACKGROUND_CLOUDS => [template::CLOUD_MARCH, template::CLOUD_KEPT],
            template::BACKGROUND_CLOUDS_ATMOSPHERE => [
                template::CLOUD_MARCH_ATMOSPHERE,
                template::CLOUD_KEPT_ATMOSPHERE,
            ],
            template::BACKGROUND_CLOUD_LAYERS => {
                [template::CLOUD_MARCH_LAYERS, template::CLOUD_KEPT_LAYERS]
            }
            _ => [0; 2],
        };
        [self.pipeline, self.kept] = templates.map(|template| {
            if template == 0 {
                return 0;
            }
            pipelines.id(PipelineKey {
                template,
                permutation: 0,
                vertex_format: 0,
                color_format: FORMAT,
                depth_format: format::NONE,
                samples: 1,
                state: state_flags::CULL_NONE,
                bias: DepthBias::NONE,
            })
        });
    }

    /// Makes what the frame's step binds, when `steps` has a frame, its pipeline is built and the
    /// frame graph names the histories: the buffer and the sampler when the GPU lacks them, the
    /// block when it changed, and the histories' groups when their textures changed or were made
    /// again. Without them the frame draws the clouds as other views do.
    #[inline(never)]
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        steps: CloudSteps,
        (pipelines, built): (&PipelineCache, u32),
    ) -> Result<(), RecordError> {
        self.frame = None;
        let CloudSteps {
            frame,
            histories,
            canvas,
            textures_made,
        } = steps;
        // A step whose pipeline still builds binds nothing, and must not keep the old textures.
        if textures_made {
            self.bound = None;
        }
        let (Some(frame), Some(histories)) = (frame, histories) else {
            return Ok(());
        };
        if self.pipeline == 0
            || ![self.pipeline, self.kept]
                .into_iter()
                .all(|pipeline| pipelines.built(pipeline, built))
        {
            return Ok(());
        }
        let ids = self.ids;
        if !self.created {
            list.push(
                Op::CreateBuffer,
                &[ids.buffer, BLOCK as u32, usage::UNIFORM | usage::COPY_DST],
            )?;
            list.push(
                Op::CreateSampler,
                &[
                    ids.sampler,
                    address::CLAMP_TO_EDGE,
                    address::CLAMP_TO_EDGE,
                    address::CLAMP_TO_EDGE,
                    filter::LINEAR,
                    filter::LINEAR,
                    filter::NEAREST,
                    0f32.to_bits(),
                    0f32.to_bits(),
                    compare::NONE,
                    1,
                ],
            )?;
            self.created = true;
        }
        let block = Block::of(&frame, canvas);
        if self.written != Some(block) {
            let (at, bytes) = arena.push(bytes_of(&block))?;
            list.push(Op::WriteBuffer, &[ids.buffer, 0, at, bytes])?;
            self.written = Some(block);
        }
        if self.bound != Some(histories) {
            for (place, history) in histories.into_iter().enumerate() {
                list.push(
                    Op::CreateBindGroup,
                    &[
                        ids.first_group + place as u32,
                        bind_layout::CLOUD_HISTORY,
                        3,
                        0,
                        resource_kind::BUFFER,
                        ids.buffer,
                        0,
                        BLOCK as u32,
                        1,
                        resource_kind::TEXTURE,
                        history,
                        0,
                        0,
                        2,
                        resource_kind::SAMPLER,
                        ids.sampler,
                        0,
                        0,
                    ],
                )?;
            }
            self.bound = Some(histories);
        }
        self.frame = Some(frame);
        Ok(())
    }

    /// True when the frame draws the camera's clouds from the history.
    pub(crate) fn ready(&self) -> bool {
        self.frame.is_some()
    }

    /// True when the frame records the step.
    pub(crate) fn marches(&self) -> bool {
        self.frame.is_some_and(|frame| frame.marches)
    }

    /// The bind group of the history that the frame's draw reads, while the frame draws from it.
    pub(crate) fn drawn_group(&self) -> Option<u32> {
        self.frame
            .map(|frame| self.ids.first_group + u32::from(frame.parity))
    }

    /// Records the step's draws into the history of the frame's parity: in a round of turns the history
    /// at every pixel, then the march over the pixels of its turn. Each binds its pipeline, the camera's
    /// frame group `frame_group` at `offsets`, the cloud draw's group `cloud_group`, and the group
    /// of the other history, which the step reads.
    pub(crate) fn record(
        &self,
        list: &mut DrawList,
        frame_group: u32,
        offsets: &[u32],
        cloud_group: u32,
    ) -> Result<(), RecordError> {
        let Some(frame) = self.frame.filter(|frame| frame.marches) else {
            return Ok(());
        };
        let in_turns = frame.turns > 1;
        let first = if in_turns { self.kept } else { self.pipeline };
        list.push(Op::SetPipeline, &[first])?;
        crate::frame::bind_frame_group(list, frame_group, offsets)?;
        list.push(Op::SetBindGroup, &[1, cloud_group, 0])?;
        let read = self.ids.first_group + u32::from(frame.parity ^ 1);
        list.push(Op::SetBindGroup, &[2, read, 0])?;
        list.push(Op::Draw, &[3, 1, 0, 0])?;
        if in_turns {
            list.push(Op::SetPipeline, &[self.pipeline])?;
            list.push(Op::Draw, &[6, march_instances(frame), 0, 0])?;
        }
        Ok(())
    }

    /// Forgets the GPU's objects after the GPU was lost, so the next frame makes them again.
    pub(crate) fn reset_gpu(&mut self) {
        self.created = false;
        self.written = None;
        self.bound = None;
        self.frame = None;
    }
}

/// What the quality settings ask of the volumetric clouds, and the histories of the camera's clouds
/// and of the mirrors', from frame to frame.
#[derive(Debug, Default)]
pub(crate) struct CloudSettings {
    /// The steps of the march that the quality settings give, or 0 for no volumetric clouds.
    pub(crate) steps: u32,
    /// The camera's history.
    camera: CloudHistoryState,
    /// What the camera's step marched in the frame, and the frames after which it settles, which the
    /// mirrors' steps follow.
    source: Option<(CloudSource, u32)>,
    /// The mirrors' histories.
    mirrors: [MirrorHistory; MIRRORS],
    /// True while the clouds draw with the reference march.
    reference: bool,
    /// The share of the render size that the history targets take, in thousandths.
    resolution: u32,
}

impl SceneSettings {
    /// Sets the steps of each ray of the sky's volumetric cloud tier: 0 draws the flat layer, and a
    /// number greater than 0 the volumetric clouds, at that many steps.
    pub fn set_cloud_steps(&mut self, steps: u32) {
        self.clouds.steps = steps;
    }

    /// The steps of each ray of the sky's volumetric cloud tier: 0 draws the flat layer.
    pub fn cloud_steps(&self) -> u32 {
        if self.clouds.reference && self.clouds.steps > 0 {
            REFERENCE_STEPS
        } else {
            self.clouds.steps
        }
    }

    /// Sets the share of the render size that the volumetric clouds' histories and passes take,
    /// in thousandths: 1000 draws them at the render size, and 500 at half each way.
    pub fn set_cloud_resolution(&mut self, share: u32) {
        self.clouds.resolution = share;
    }

    /// The history size of the volumetric clouds: the render size, or half of it each way.
    pub(crate) fn cloud_history_size(&self) -> Size {
        if self.clouds.resolution == 500 {
            Size::Scaled(1)
        } else {
            Size::Full
        }
    }

    /// Draws the volumetric clouds with the reference march while `on`: far more steps than any
    /// preset spends, averaged over far more frames before a still view stops marching. A
    /// development build's page switch turns it on, to measure the tier's own clouds against it.
    pub fn set_cloud_reference(&mut self, on: bool) {
        self.clouds.reference = on;
    }

    /// The camera's cloud step in this frame of `scene`'s positions of `parity`, on a canvas of
    /// `canvas` pixels at render scale `scale`, or `None` while the sky draws no volumetric
    /// clouds or there is no camera. Call it once per recorded frame. A frame that does not draw,
    /// `draws` false, leaves the history as the last frame that drew left it.
    pub(crate) fn cloud_frame(
        &mut self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
        scale: RenderScale,
        draws: bool,
    ) -> Option<CloudFrame> {
        self.clouds.source = None;
        let steps = self.cloud_steps();
        let settled = if self.clouds.reference {
            REFERENCE_FRAMES
        } else {
            SETTLED_FRAMES
        };
        let background = self.background().filter(|background| {
            steps > 0
                && matches!(
                    background.source,
                    BackgroundSource::Sky(_) | BackgroundSource::Atmosphere(_)
                )
        });
        let Some(background) = background else {
            self.clouds.camera.forget();
            return None;
        };
        let view = self.views.first()?;
        let aspect = canvas.0 as f32 / canvas.1.max(1) as f32;
        let camera = view.transform(scene, parity, aspect)?;
        let history = self.cloud_history_size();
        let seen = CloudView {
            view_proj: camera.view_proj,
            orthographic: camera.eye[3] == 0.0,
            size: history.viewport(canvas, scale),
            canvas: history.made(canvas, scale),
        };
        // The physical sky's tables light the clouds. The step runs before this frame records
        // them, so it reads the height that the last frame drew them for: a camera that rises
        // past what the tables hold marches the clouds again from the next frame.
        let sky_height = match self.sky_maps.sky() {
            Some(MapSky::Physical { height, .. }) => Some(height),
            _ => None,
        };
        let source = CloudSource::new(background, steps, sky_height);
        let source = match background.source {
            BackgroundSource::Atmosphere(atmosphere) if atmosphere.clouds.on => {
                // The camera's place in the scene, from which the march starts too. The view's own
                // `eye` is relative to the camera, and stands at the origin in every frame.
                let place = camera.cell.absolute().map(|v| v as f32);
                source.at(atmosphere.place_of(place).map(|km| km as f32))
            }
            _ => source,
        };
        self.clouds.camera.set_clock(self.clock[0]);
        let mut frame = if draws {
            self.clouds.camera.advance(seen, source, settled)?
        } else {
            self.clouds
                .camera
                .advance_without_drawing(seen, source, settled)?
        };
        frame.reference = self.clouds.reference;
        frame.history = history;
        self.clouds.source = Some((source, settled));
        Some(frame)
    }

    /// The mirror views that keep a history of their clouds, with their steps in this frame, with
    /// the arguments of [`Self::cloud_frame`]. Call it once per recorded frame, after that call and
    /// once the views' turns and sizes are the frame's. A mirror that waits for its turn keeps its
    /// history and takes no step.
    pub(crate) fn mirror_cloud_frames(
        &mut self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
        scale: RenderScale,
        draws: bool,
    ) -> [Option<MirrorClouds>; MIRRORS] {
        let camera = (self.views[ViewId::CAMERA.index()].camera())
            .and_then(|(camera, lens)| Some((scene.resolve(camera).ok()?, lens)))
            .filter(|(_, lens)| matches!(lens, Lens::Perspective(_)));
        let (Some((source, settled)), Some((slot, lens))) = (self.clouds.source, camera) else {
            self.clouds.mirrors = Default::default();
            return [None; MIRRORS];
        };
        let world = *scene.world(parity).matrix(slot as usize);
        let views = &self.views;
        let keeps = views.iter().enumerate().filter(|(_, view)| {
            let target = view.target();
            view.mirrored().is_some()
                && !view.is_removed()
                && view.canvas_rect().is_none()
                && target.shown
                && (target.enabled || target.was_on)
        });
        let keeps = keeps.map(|(index, _)| ViewId::from_index(index));
        MirrorHistory::assign(&mut self.clouds.mirrors, keeps);
        let due = self
            .clouds
            .mirrors
            .map(|history| history.view.is_some_and(|view| self.view_draws(view)));
        let (views, reference, now) = (&self.views, self.clouds.reference, self.clock[0]);
        std::array::from_fn(|place| {
            let history = &mut self.clouds.mirrors[place];
            history.stepped = false;
            history.state.set_clock(now);
            let id = history.view?;
            let view = &views[id.index()];
            let pixels = view.target().size.unwrap_or(canvas);
            let aspect = pixels.0 as f32 / pixels.1.max(1) as f32;
            let seen = (view.mirrored())
                .and_then(|mirror| mirror.directions(&world, &lens, aspect))
                .map(|view_proj| CloudView {
                    view_proj,
                    orthographic: false,
                    size: view.draw_size(canvas, scale),
                    canvas: view.drawn_size(canvas, scale),
                });
            let mut frame = match seen.filter(|_| due[place]) {
                Some(seen) if draws => {
                    history.stepped = true;
                    history.state.advance(seen, source, settled)
                }
                Some(seen) => history.state.advance_without_drawing(seen, source, settled),
                None => None,
            };
            if let Some(frame) = &mut frame {
                frame.reference = reference;
            }
            Some(MirrorClouds {
                view: id,
                size: view.target().graph_size(),
                frame,
            })
        })
    }

    /// Starts the cloud histories again after the frame made their textures again, as
    /// [`CloudHistoryState::restart`] does for a frame that `draws` or not.
    pub(crate) fn restart_clouds(&mut self, draws: bool) {
        self.clouds.camera.restart(draws);
        for history in &mut self.clouds.mirrors {
            history.restart(draws);
        }
    }

    /// Forgets the cloud histories that a frame blended nothing into, though their views took a
    /// step: those whose place `drawn` gives false for.
    pub(crate) fn forget_undrawn_clouds(&mut self, drawn: [bool; HISTORIES]) {
        if !drawn[0] {
            self.clouds.camera.forget();
        }
        for (history, drawn) in self.clouds.mirrors.iter_mut().zip(&drawn[1..]) {
            if history.stepped && !drawn {
                history.state.forget();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::background::BackgroundSource;
    use crate::camera::perspective_reversed;
    use crate::cloud_layers::{CloudKind, CloudLayers};

    fn view(turn: f32) -> CloudView {
        let mut view_proj = perspective_reversed(1.0, 1.5, 0.1, 100.0);
        view_proj[8] += turn;
        CloudView {
            view_proj,
            orthographic: false,
            size: (640, 480),
            canvas: (640, 480),
        }
    }

    /// A camera that looks along the horizon with a canvas of a desktop's window.
    fn wide() -> CloudView {
        let size = (3024, 1720);
        CloudView {
            view_proj: perspective_reversed(0.785, 3024.0 / 1720.0, 0.1, 100.0),
            orthographic: false,
            size,
            canvas: size,
        }
    }

    fn source(coverage: f32) -> CloudSource {
        drifted(coverage, 0.0, 1.0)
    }

    /// The clouds of `coverage` at the sky's time `time`, at `speed` times the default speed.
    fn drifted(coverage: f32, time: f32, speed: f32) -> CloudSource {
        let defaults = crate::background::Sky::default();
        let sky = crate::background::Sky {
            cloud_coverage: coverage,
            cloud_speed: defaults.cloud_speed * speed,
            time,
            ..defaults
        };
        let background = Background {
            source: BackgroundSource::Sky(sky),
            intensity: 1.0,
            blur: 0.0,
            rotation: [0.0; 3],
            sun_visibility: 1.0,
        };
        CloudSource::new(background, 32, None)
    }

    /// The layered clouds at the sky's time `time`, seen from `place`, in a 10 m/s wind toward +X.
    fn layered(place: [f32; 3], time: f32) -> CloudSource {
        layered_with(place, time, 10.0, 0.0)
    }

    /// The layered clouds at the sky's time `time`, seen from `place`, in a `wind` of metres a
    /// second toward +X that has already carried the pattern `offset` metres.
    fn layered_with(place: [f32; 3], time: f32, wind: f32, offset: f32) -> CloudSource {
        let layer = crate::cloud_layers::CloudLayer {
            base: 1200.0,
            thickness: 700.0,
            coverage: 0.5,
            density: 1.0,
            ..Default::default()
        };
        let clouds = crate::cloud_layers::CloudLayers {
            on: true,
            count: 1,
            wind,
            wind_direction: 90.0,
            wind_offset: offset,
            boil: 1.0,
            growth: 1.0,
            layers: [
                layer,
                Default::default(),
                Default::default(),
                Default::default(),
            ],
            ..Default::default()
        };
        let atmosphere = crate::physical_sky::Atmosphere {
            time,
            clouds,
            ..Default::default()
        };
        let background = Background {
            source: BackgroundSource::Atmosphere(atmosphere),
            intensity: 1.0,
            blur: 0.0,
            rotation: [0.0; 3],
            sun_visibility: 1.0,
        };
        CloudSource::new(background, 32, None).at(place)
    }

    #[test]
    fn a_mirror_keeps_its_history_while_others_come_and_go() {
        let ids = |places: &[usize]| {
            (places.iter().map(|&at| ViewId::from_index(at))).collect::<Vec<ViewId>>()
        };
        let mut histories = [MirrorHistory::default(); MIRRORS];
        let assign = |histories: &mut [MirrorHistory; MIRRORS], places: &[usize]| {
            MirrorHistory::assign(histories, ids(places).into_iter());
        };
        let views = |histories: &[MirrorHistory; MIRRORS]| {
            histories.map(|history| history.view.map(|view| view.index()))
        };
        assign(&mut histories, &[3, 5, 7]);
        assert_eq!(views(&histories), [Some(3), Some(5)], "the first mirrors");
        for history in &mut histories {
            history.stepped = true;
            history
                .state
                .advance(view(0.0), source(0.4), SETTLED_FRAMES);
        }
        let second = histories[1];
        // The first mirror goes. Its place goes to the next one, with an empty history, and the
        // other mirror keeps its own.
        assign(&mut histories, &[5, 7]);
        assert_eq!(views(&histories), [Some(7), Some(5)]);
        assert_eq!(histories[0].state, CloudHistoryState::default());
        assert_eq!(histories[1], second);

        // New textures hold the frame of the mirrors that stepped, and nothing of the others.
        histories[0].state = second.state;
        for history in &mut histories {
            history.restart(true);
        }
        assert_eq!(histories[0].state.frames, 0, "it did not step");
        assert_eq!(histories[1].state.frames, 1, "it stepped");
    }

    #[test]
    fn a_camera_above_a_deck_counts_the_decks_drift() {
        // A camera pitched steeply down sees a deck below it at every sampled ray. A step of the
        // place crosses pixels there, so the history may march in turns rather than every pixel.
        let pitch = 60.0_f32.to_radians();
        let (sin, cos) = pitch.sin_cos();
        let rotation = [
            1.0, 0.0, 0.0, 0.0, 0.0, cos, sin, 0.0, 0.0, -sin, cos, 0.0, 0.0, 0.0, 0.0, 1.0,
        ];
        let view_proj =
            crate::camera::multiply(&perspective_reversed(0.5, 1.5, 0.1, 100.0), &rotation);
        let to_direction = invert(&view_proj).unwrap();
        let view = CloudView {
            view_proj,
            orthographic: false,
            size: (640, 480),
            canvas: (640, 480),
        };
        let below = (0..DRIFT_SAMPLES)
            .flat_map(|row| (0..DRIFT_SAMPLES).map(move |column| (row, column)))
            .filter(|&(row, column)| {
                let last = f32::from(DRIFT_SAMPLES - 1);
                let ndc = [
                    f32::from(column) / last * 2.0 - 1.0,
                    f32::from(row) / last * 2.0 - 1.0,
                ];
                let p = apply(&to_direction, [ndc[0], ndc[1], 0.5, 1.0]);
                p[1] / p[3] < 0.0
            })
            .count();
        assert!(below >= 20, "the view looks down: {below}");
        assert!(
            view.drift_pixels(&to_direction, [0.01, 0.0, 0.01], true) > 0.0,
            "a deck below the camera crosses pixels as the place drifts"
        );
        assert_eq!(
            view.drift_pixels(&to_direction, [0.01, 0.0, 0.01], false),
            0.0,
            "the flat keys' slab lies above, so its rays below the horizon cross nothing"
        );
    }

    #[test]
    fn a_still_view_averages_its_frames_evenly_then_stops() {
        for settled_frames in [SETTLED_FRAMES, REFERENCE_FRAMES] {
            let mut state = CloudHistoryState::default();
            let mut parities = Vec::new();
            for n in 1..=settled_frames {
                let frame = state
                    .advance(view(0.0), source(0.4), settled_frames)
                    .unwrap();
                assert!(frame.marches);
                assert_eq!(frame.share, 1.0 / n as f32, "frame {n}");
                parities.push(frame.parity);
            }
            // Each march writes the history that the last one read.
            assert!(parities.windows(2).all(|pair| pair[0] != pair[1]));
            let settled = state
                .advance(view(0.0), source(0.4), settled_frames)
                .unwrap();
            assert!(!settled.marches, "a settled history needs no march");
            assert_eq!(
                settled.parity,
                parities[parities.len() - 1],
                "it draws the last history"
            );
            let again = state
                .advance(view(0.0), source(0.4), settled_frames)
                .unwrap();
            assert_eq!(
                again, settled,
                "the frames after it match, so the draw list does"
            );
        }
    }

    #[test]
    fn a_turn_keeps_half_for_the_frame_and_new_clouds_start_again() {
        let mut state = CloudHistoryState::default();
        for _ in 0..SETTLED_FRAMES + 2 {
            state.advance(view(0.0), source(0.4), SETTLED_FRAMES);
        }
        let turns = [0.01, 0.02, 0.03, 0.04, 0.05];
        for turn in turns {
            let frame = state
                .advance(view(turn), source(0.4), SETTLED_FRAMES)
                .unwrap();
            assert!(frame.marches);
            assert_eq!(frame.share, 1.0 / TURNING_FRAMES as f32, "turn {turn}");
        }
        let still = state
            .advance(view(0.05), source(0.4), SETTLED_FRAMES)
            .unwrap();
        assert_eq!(still.share, 1.0 / (TURNING_FRAMES + 1) as f32);
        for _ in 0..MOVING_FRAMES {
            state.advance(view(0.05), source(0.4), SETTLED_FRAMES);
        }
        let clouds = state
            .advance(view(0.05), source(0.5), SETTLED_FRAMES)
            .unwrap();
        assert_eq!(
            clouds.share, 1.0,
            "new clouds after a steady history start it again"
        );
        // Clouds that change in every frame keep a few frames, as a turn does.
        for (n, coverage) in [0.51, 0.52, 0.53, 0.54, 0.55].into_iter().enumerate() {
            let frame = state
                .advance(view(0.05), source(coverage), SETTLED_FRAMES)
                .unwrap();
            let kept = (n as u32 + 2).min(MOVING_FRAMES);
            assert_eq!(frame.share, 1.0 / kept as f32, "coverage {coverage}");
        }
        // Clouds that change in every other frame, as a setting dragged at half the frame rate
        // does, never start the history again.
        for n in 0..12 {
            let coverage = 0.6 + (n / 2) as f32 * 0.01;
            let frame = state
                .advance(view(0.05), source(coverage), SETTLED_FRAMES)
                .unwrap();
            assert!(frame.share < 1.0, "frame {n}");
        }
        // The background's intensity scales the clouds in their draw, after the history.
        let brighter = CloudSource {
            background: Background {
                intensity: 1.0,
                ..source(0.5).background
            },
            ..source(0.5)
        };
        assert_eq!(
            CloudSource::new(
                Background {
                    intensity: 3.0,
                    ..brighter.background
                },
                32,
                None
            ),
            brighter
        );
    }

    #[test]
    fn a_camera_that_rises_under_settled_clouds_lights_them_again() {
        let lit = |sky_height| CloudSource {
            sky_height,
            ..source(0.4)
        };
        let mut state = CloudHistoryState::default();
        for _ in 0..SETTLED_FRAMES + 2 {
            state.advance(view(0.0), lit(Some(0.2)), SETTLED_FRAMES);
        }
        let held = state
            .advance(view(0.0), lit(Some(0.2)), SETTLED_FRAMES)
            .unwrap();
        assert!(!held.marches, "the clouds settled");
        // A climbing camera's tables take each new height a short step on, and the light changes
        // as little as a turn changes the clouds: the history keeps a share, with no restart.
        let mut height = 0.2;
        for _ in 0..3 {
            height += 0.011;
            let stepped = state
                .advance(view(0.0), lit(Some(height)), SETTLED_FRAMES)
                .unwrap();
            assert!(stepped.marches);
            assert_eq!(stepped.share, 1.0 / MOVING_FRAMES as f32, "height {height}");
            for _ in 0..10 {
                state.advance(view(0.0), lit(Some(height)), SETTLED_FRAMES);
            }
        }
        for _ in 0..SETTLED_FRAMES {
            state.advance(view(0.0), lit(Some(height)), SETTLED_FRAMES);
        }
        // Tables drawn for a camera kilometres up give the clouds new light, with no turn of the
        // camera, and kept at any share the old light would linger.
        let risen = state
            .advance(view(0.0), lit(Some(3.0)), SETTLED_FRAMES)
            .unwrap();
        assert!(risen.marches);
        assert_eq!(risen.share, 1.0, "the old light is not kept");
    }

    /// The layered clouds of [`layered`], with the layers `edit` leaves.
    fn layers(place: [f32; 3], time: f32, edit: impl Fn(&mut CloudLayers)) -> CloudSource {
        let mut clouds = layered(place, time);
        if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
            edit(&mut atmosphere.clouds);
        }
        clouds
    }

    #[test]
    fn a_camera_among_the_clouds_marches_every_pixel_and_keeps_nothing() {
        // The layer stands from 1.2 to 1.9 km, and its towers rise to 4.5 km. A sheet lies at 8 km in
        // the last cases.
        let bare = |clouds: &mut CloudLayers| clouds.layers[0].towers = 0.0;
        let sheet = |clouds: &mut CloudLayers| {
            bare(clouds);
            clouds.count = 2;
            clouds.layers[1] = crate::cloud_layers::CloudLayer {
                base: 8000.0,
                thickness: 0.0,
                ..clouds.layers[1]
            };
        };
        let gone = |clouds: &mut CloudLayers| {
            sheet(clouds);
            clouds.layers[1].coverage = 0.0;
        };
        let towers = |_: &mut CloudLayers| {};
        type Edit<'a> = &'a dyn Fn(&mut CloudLayers);
        let cases: [(&str, f32, Edit, bool); 10] = [
            ("under the layer", 1.1, &towers, false),
            ("inside the body", 1.5, &towers, true),
            ("beside the towers", 2.8, &towers, true),
            ("over the towers", 4.6, &towers, false),
            ("over a body without towers", 2.8, &bare, false),
            ("inside a body without towers", 1.8, &bare, true),
            ("under both layers", 1.0, &sheet, false),
            ("between two layers", 5.0, &sheet, true),
            ("over both layers", 8.1, &sheet, false),
            ("under a layer that draws nothing", 5.0, &gone, false),
        ];
        for (name, height, edit, among) in cases {
            let at = |x: f32, time: f32| layers([x, height, 0.0], time, edit);
            // The clouds drift, then the camera flies while the time stands.
            for (flown, clock) in [(0.0, 1.0 / 60.0), (0.0005, 0.0)] {
                let mut state = settled(at(0.0, 0.0));
                for n in 1..=20 {
                    let n = n as f32;
                    let frame = state
                        .advance(view(0.0), at(n * flown, n * clock), SETTLED_FRAMES)
                        .unwrap();
                    assert!(frame.marches, "{name}");
                    assert_eq!(frame.turns == 1, among, "{name}: {} turns", frame.turns);
                    assert_eq!(frame.share, 1.0, "{name}");
                }
                // The picture settles again once all of it stands still.
                for _ in 0..SETTLED_FRAMES {
                    state.advance(view(0.0), at(20.0 * flown, 20.0 * clock), SETTLED_FRAMES);
                }
                let last = at(20.0 * flown, 20.0 * clock);
                let still = state.advance(view(0.0), last, SETTLED_FRAMES).unwrap();
                assert!(!still.marches, "{name}");
                // A camera that only turns finds every cloud where it stood.
                let turned = state.advance(view(0.01), last, SETTLED_FRAMES).unwrap();
                assert_eq!(turned.turns, TURNS, "{name}");
            }
        }
        // The flat keys' clouds take no place, so a moving camera leaves them as they were.
        assert_eq!(source(0.4), source(0.4).at([0.0; 3]));
    }

    #[test]
    fn a_new_canvas_or_a_forgotten_history_marches_with_no_history() {
        let mut state = CloudHistoryState::default();
        for _ in 0..10 {
            state.advance(view(0.0), source(0.4), SETTLED_FRAMES);
        }
        let resized = CloudView {
            canvas: (800, 600),
            size: (800, 600),
            ..view(0.0)
        };
        assert_eq!(
            state
                .advance(resized, source(0.4), SETTLED_FRAMES)
                .unwrap()
                .share,
            1.0
        );
        state.advance(resized, source(0.4), SETTLED_FRAMES);
        state.forget();
        assert_eq!(
            state
                .advance(resized, source(0.4), SETTLED_FRAMES)
                .unwrap()
                .share,
            1.0
        );
        // The frame after a restart blends with the one frame that the history then holds.
        state.advance(resized, source(0.4), SETTLED_FRAMES);
        state.restart(true);
        assert_eq!(
            state
                .advance(resized, source(0.4), SETTLED_FRAMES)
                .unwrap()
                .share,
            0.5
        );
        // New textures in a frame that drew nothing hold nothing to blend with.
        state.advance_without_drawing(resized, source(0.4), SETTLED_FRAMES);
        state.restart(false);
        assert_eq!(
            state
                .advance(resized, source(0.4), SETTLED_FRAMES)
                .unwrap()
                .share,
            1.0
        );
    }

    #[test]
    fn a_frame_that_draws_nothing_leaves_the_history() {
        let mut state = CloudHistoryState::default();
        for _ in 0..10 {
            state.advance(view(0.0), source(0.4), SETTLED_FRAMES);
        }
        let kept = state;
        for turn in [0.0, 0.01] {
            let frame = state
                .advance_without_drawing(view(turn), source(0.4), SETTLED_FRAMES)
                .unwrap();
            assert!(!frame.marches);
            assert_eq!(state, kept, "turn {turn}");
        }
        let next = state
            .advance(view(0.0), source(0.4), SETTLED_FRAMES)
            .unwrap();
        assert_eq!(next.share, 1.0 / 11.0);
    }

    #[test]
    fn the_block_carries_both_corners_and_the_canvas() {
        let mut state = CloudHistoryState::default();
        state.advance(view(0.0), source(0.4), SETTLED_FRAMES);
        let smaller = CloudView {
            size: (320, 240),
            ..view(0.0)
        };
        let frame = state.advance(smaller, source(0.4), SETTLED_FRAMES).unwrap();
        let block = Block::of(&frame, (640, 480));
        assert_eq!(block.size, [320.0, 240.0, 640.0, 480.0]);
        assert_eq!(block.last, [640.0, 480.0, 0.0, 0.0]);
        assert_eq!(block.blend[1], 0.0, "a perspective camera reprojects");
        assert_eq!(block.blend[2], 0.0, "the tier's own march");
        let reference = CloudFrame {
            reference: true,
            ..frame
        };
        assert_eq!(Block::of(&reference, (640, 480)).blend[2], 1.0);
    }

    /// Settles a still view's history of the clouds of `source`.
    fn settled(source: CloudSource) -> CloudHistoryState {
        let mut state = CloudHistoryState::default();
        for _ in 0..SETTLED_FRAMES + 2 {
            state.advance(view(0.0), source, SETTLED_FRAMES);
        }
        state
    }

    #[test]
    fn drifting_clouds_move_by_their_drift_along_the_flat_layers_place() {
        let sky = crate::background::Sky::default();
        let drift = source(0.4)
            .way_to(&drifted(0.4, 0.5, 1.0))
            .expect("a new time alone is a drift");
        let elevation = 1.0 + (0.1 - 1.0) * sky.cloud_elevation;
        let expected =
            0.5 * sky.cloud_speed * DRIFT_TEXELS * elevation / (sky.cloud_scale * PATTERN_TEXELS);
        assert!(
            (drift[0] - expected).abs() <= expected * 1e-5
                && (drift[2] - expected).abs() <= expected * 1e-5
                && drift[1] == 0.0,
            "{drift:?} {expected}"
        );
        assert_eq!(
            drifted(0.4, 0.5, 1.0).way_to(&source(0.4)),
            Some(drift.map(|k| 0.0 - k)),
            "a time that runs back drifts the other way"
        );
        assert_eq!(source(0.4).way_to(&source(0.4)), None);
        let step = Span {
            frames: 1.0,
            tables: 1.0,
        };
        assert!(source(0.4).same_clouds(&drifted(0.4, 0.5, 1.0), step));
        assert!(
            !source(0.4).same_clouds(&drifted(0.5, 0.5, 1.0), step),
            "new coverage is no drift"
        );
    }

    #[test]
    fn layered_clouds_drift_with_the_wind_from_the_cameras_height() {
        // The layer stands from 1.2 to 1.9 km, in a 10 m/s wind toward +X. The place is the
        // direction's shift for each unit of the view's height, so a camera at the ground, which
        // sees the bases at 1.34 km, sees a negative x shift, and a camera 3 km up, above the deck,
        // sees the layer's middle at 1.55 km shift the other way.
        let speed = 10.0 * 1e-3 * (1.0 + 1.55 / 10.0);
        let drift = layered([0.0, 0.0, 0.0], 0.0)
            .way_to(&layered([0.0, 0.0, 0.0], 1.0))
            .expect("a new time alone is a drift");
        let expected = -(speed / 1.34);
        assert!(
            (drift[0] - expected).abs() <= expected.abs() * 1e-5,
            "{drift:?} {expected}"
        );
        assert!(
            drift[1] == 0.0 && drift[2].abs() < 1e-7,
            "a wind toward +X moves the place along x alone"
        );
        let above = layered([0.0, 3.0, 0.0], 0.0)
            .way_to(&layered([0.0, 3.0, 0.0], 1.0))
            .expect("a new time alone is a drift");
        let expected = -(speed / (1.55 - 3.0));
        assert!(
            (above[0] - expected).abs() <= expected.abs() * 1e-5,
            "{above:?} {expected}"
        );
        assert_eq!(
            layered([0.0, 0.0, 0.0], 0.0).way_to(&layered([0.0, 0.0, 0.0], 0.0)),
            None,
            "no time change is no drift"
        );
        let mut state = settled(layered([0.0, 0.0, 0.0], 0.0));
        let frame = state
            .advance(
                view(0.0),
                layered([0.0, 0.0, 0.0], 1.0 / 60.0),
                SETTLED_FRAMES,
            )
            .unwrap();
        assert_eq!(
            frame.turns, TURNS,
            "a drifting layered sky marches in turns"
        );
    }

    #[test]
    fn a_tick_of_standing_layered_clouds_marches_every_pixel() {
        // The sky's clock bores and grows the clouds, which no shift of the history follows. A tick
        // that neither wind nor the camera carries is therefore no drift: the frame marches every
        // pixel instead of holding blocks of the shapes before the tick.
        let from = layered_with([0.0, 0.0, 0.0], 0.0, 0.0, 0.0);
        let to = layered_with([0.0, 0.0, 0.0], 1.0 / 60.0, 0.0, 0.0);
        assert_eq!(from.way_to(&to), None, "a clock tick alone is no drift");
        let mut state = settled(from);
        let frame = state.advance(view(0.0), to, SETTLED_FRAMES).unwrap();
        assert_eq!(
            (frame.turns, frame.share),
            (1, 1.0),
            "the shapes changed, so every pixel marches"
        );
    }

    #[test]
    fn a_still_view_marches_drifting_clouds_in_turns() {
        let mut state = settled(source(0.4));
        let (mut sequences, mut steps) = (Vec::new(), Vec::new());
        for n in 1..=3 * TURNS {
            let time = n as f32 / 60.0;
            let frame = state
                .advance(view(0.0), drifted(0.4, time, 1.0), SETTLED_FRAMES)
                .unwrap();
            assert!(frame.marches, "frame {n}");
            assert_eq!(frame.turns, TURNS, "frame {n}");
            assert_eq!(frame.turn, (n - 1) % TURNS, "frame {n}");
            assert_eq!(frame.share, 1.0 / DRIFTING_FRAMES as f32, "frame {n}");
            assert!(frame.drift[0] > 0.0, "frame {n}");
            sequences.push(frame.sequence);
            steps.push(frame.steps);
        }
        // Each pixel marches once in each round of turns, with the next start of its sequence.
        for round in sequences.chunks(TURNS as usize) {
            assert!(round.iter().all(|&sequence| sequence == round[0]));
        }
        let rounds: Vec<u32> = (sequences.chunks(TURNS as usize).map(|round| round[0])).collect();
        assert!(rounds.windows(2).all(|pair| pair[1] == pair[0] + 1));
        // The rounding of each frame takes another place in its sequence.
        assert!(steps.windows(2).all(|pair| pair[1] == pair[0] + 1));
        // The clouds stop: the view marches every pixel until the history settles again.
        let time = (3 * TURNS) as f32 / 60.0;
        let held = state
            .advance(view(0.0), drifted(0.4, time, 1.0), SETTLED_FRAMES)
            .unwrap();
        assert_eq!((held.turns, held.turn), (1, 0));
        assert_eq!(held.share, 1.0 / (DRIFTING_FRAMES + 1) as f32);
        assert_eq!(held.drift, [0.0; 3]);
    }

    #[test]
    fn a_history_that_starts_under_drifting_clouds_grows_by_a_march_per_round() {
        let t = TURNS as usize;
        let mut state = CloudHistoryState::default();
        let mut shares = Vec::new();
        for n in 0..1 + 2 * t + 3 {
            let time = n as f32 / 60.0;
            let frame = state
                .advance(view(0.0), drifted(0.4, time, 1.0), SETTLED_FRAMES)
                .unwrap();
            shares.push(frame.share);
        }
        // The first frame has no history and marches every pixel; a round of turns after it adds
        // one march to every pixel's history.
        assert_eq!(shares[0], 1.0);
        assert_eq!(&shares[1..1 + t], &vec![0.5; t][..]);
        assert_eq!(&shares[1 + t..1 + 2 * t], &vec![1.0 / 3.0; t][..]);
        assert_eq!(&shares[1 + 2 * t..], &[0.25; 3]);
    }

    #[test]
    fn a_turning_camera_marches_in_turns_and_a_jump_brings_new_clouds() {
        // A turning camera reads the history where it saw the clouds, drift and turn together, with
        // clouds that drift and with clouds that stand.
        for clock in [1.0 / 60.0, 0.0] {
            let mut state = settled(source(0.4));
            for n in 1..=2 * TURNS {
                let clouds = drifted(0.4, n as f32 * clock, 1.0);
                let turning = state
                    .advance(view(n as f32 * 0.01), clouds, SETTLED_FRAMES)
                    .unwrap();
                assert!(turning.marches);
                assert_eq!((turning.turns, turning.turn), (TURNS, (n - 1) % TURNS));
                // The settled history gives way at the first round, and each pixel keeps two marches.
                assert_eq!(turning.share, 1.0 / TURNING_FRAMES as f32);
                assert_eq!(turning.drift[0] > 0.0, clock > 0.0);
            }
        }
        // A canvas of another size has no history, so the frame marches every pixel.
        let mut state = settled(source(0.4));
        let resized = CloudView {
            canvas: (800, 600),
            size: (800, 600),
            ..view(0.01)
        };
        let made = state.advance(resized, source(0.4), SETTLED_FRAMES).unwrap();
        assert_eq!((made.turns, made.share), (1, 1.0));
        // Clouds that cross several pixels in a frame keep the turns, in shorter rounds: the
        // drift's correction carries their history to where they moved.
        let mut state = settled(drifted(0.4, 0.0, 20.0));
        for n in 1..=6 {
            let frame = state
                .advance(
                    view(0.0),
                    drifted(0.4, n as f32 / 60.0, 20.0),
                    SETTLED_FRAMES,
                )
                .unwrap();
            assert_eq!(frame.turns, FEWEST_TURNS, "frame {n}");
            assert_eq!(frame.share, 1.0 / DRIFTING_FRAMES as f32, "frame {n}");
            assert!(frame.drift[0] > 0.0, "frame {n}");
        }
        // A time far from the last brings new clouds: the settled history starts again.
        let mut state = settled(source(0.4));
        let jumped = state
            .advance(view(0.0), drifted(0.4, 100.0, 1.0), SETTLED_FRAMES)
            .unwrap();
        assert_eq!(jumped.share, 1.0);
        assert_eq!(jumped.drift, [0.0; 3]);
    }

    #[test]
    fn a_camera_that_flies_under_drifting_clouds_marches_in_turns() {
        // The camera flies 30 m/s toward +X and climbs, under a wind of 10 m/s toward +X. The
        // clouds stand still for a camera that flies with them, and shift the other way for this one.
        let speed = 30.0 * 1e-3 / 60.0;
        let wind = 10.0 * 1e-3 / 60.0 * (1.0 + 1.55 / 10.0);
        let at = |n: u32| {
            let n = n as f32;
            CloudSource {
                sky_height: Some(0.05 + n * 1e-5),
                ..layered([n * speed, 0.05, 0.0], n / 60.0)
            }
        };
        let mut state = settled(at(0));
        for n in 1..=3 * TURNS {
            let frame = state
                .advance(view(n as f32 * 0.002), at(n), SETTLED_FRAMES)
                .unwrap();
            assert_eq!((frame.turns, frame.turn), (TURNS, (n - 1) % TURNS));
            assert_eq!(frame.share, 1.0, "frame {n}");
            let expected = (speed - wind) / (1.34 - 0.05);
            assert!(
                (frame.drift[0] - expected).abs() <= expected * 0.01,
                "frame {n}: {} {expected}",
                frame.drift[0]
            );
        }
        // A jump of kilometres sees other clouds.
        let jumped = state
            .advance(view(0.1), layered([5.0, 0.05, 0.0], 0.8), SETTLED_FRAMES)
            .unwrap();
        assert_eq!((jumped.turns, jumped.drift), (1, [0.0; 3]));
    }

    /// The most of the picture before `frames` that a block of pixels still shows after them, over
    /// the blocks of a square, for blocks that the history carried all along.
    fn left_of_the_old_picture(frames: &[CloudFrame]) -> f32 {
        let mut left = [1.0_f32; TURNS as usize];
        for frame in frames {
            for (block, left) in left.iter_mut().enumerate() {
                if frame.marches && block as u32 % frame.turns == frame.turn {
                    *left *= 1.0 - frame.share;
                }
            }
        }
        left.into_iter().fold(0.0, f32::max)
    }

    #[test]
    fn a_cut_leaves_nothing_of_the_old_picture() {
        // Each case shows the view and the clouds of frame `n`, with frame 0 as the cut.
        let flown = |n: i32| layered([n as f32 * 5e-4, 0.05, 0.0], 10.0 + n as f32 / 60.0);
        let shifted = |clouds: CloudSource, x: f32| clouds.at([clouds.place[0] + x, 0.05, 0.0]);
        let still = |n: i32| (view(0.0), flown(n));
        let turning = |n: i32| view(n as f32 * 0.01);
        let after = |n: i32| n >= 0;
        type Case<'a> = (&'a str, &'a dyn Fn(i32) -> (CloudView, CloudSource));
        let cases: [Case; 8] = [
            ("a cut to a place under a kilometre away, in flight", &|n| {
                let clouds = if after(n) {
                    shifted(flown(n), 0.7)
                } else {
                    flown(n)
                };
                (view(if after(n) { 0.3 } else { 0.0 }), clouds)
            }),
            ("a cut to a place kilometres away, in flight", &|n| {
                let clouds = if after(n) {
                    shifted(flown(n), 5.0)
                } else {
                    flown(n)
                };
                (view(0.0), clouds)
            }),
            ("a cut of kilometres straight up, out of the clouds", &|n| {
                let clouds = flown(n);
                let [x, _, z] = clouds.place;
                let height = if after(n) { 6.0 } else { 0.05 };
                (view(0.0), clouds.at([x, height, z]))
            }),
            ("a seek of a minute along the flight", &|n| {
                still(if after(n) { n + 3600 } else { n })
            }),
            ("a cut in a turn while the sky's time stands", &|n| {
                let x = if after(n) { 0.7 } else { 0.0 };
                (turning(n), layered([x, 0.05, 0.0], 10.0))
            }),
            ("a jump of the sky's time over a still view", &|n| {
                let time = 10.0 + n as f32 / 60.0 + if after(n) { 600.0 } else { 0.0 };
                (view(0.0), layered([0.0, 0.05, 0.0], time))
            }),
            ("a jump of the sky's time in a turn while it stands", &|n| {
                let time = if after(n) { 600.0 } else { 10.0 };
                (turning(n), layered([0.0, 0.05, 0.0], time))
            }),
            ("a jump of the flat keys' time in a turn", &|n| {
                let time = if after(n) { 600.0 } else { 10.0 };
                (turning(n), drifted(0.4, time, 1.0))
            }),
        ];
        for (name, seen) in cases {
            let mut state = settled(seen(-60).1);
            for n in -60..0 {
                let (view, clouds) = seen(n);
                state.advance(view, clouds, SETTLED_FRAMES);
            }
            let (view, clouds) = seen(0);
            let cut = state.advance(view, clouds, SETTLED_FRAMES).unwrap();
            assert_eq!(left_of_the_old_picture(&[cut]), 0.0, "{name}");
            // The frame after the cut goes on in turns or settles, and does not start again.
            let (view, clouds) = seen(1);
            let next = state.advance(view, clouds, SETTLED_FRAMES).unwrap();
            assert!(next.turns > 1 || next.share < 1.0, "{name}");
        }
        // A second cut two frames after the first starts again too.
        let mut state = settled(flown(0));
        let turns = [(1, 0.0), (2, 0.7), (3, 0.7), (4, -0.7)].map(|(n, x)| {
            let clouds = shifted(flown(n), x);
            let frame = state.advance(view(0.0), clouds, SETTLED_FRAMES).unwrap();
            assert!(frame.turns > 1 || frame.share == 1.0);
            frame.turns
        });
        assert_eq!([turns[1], turns[3]], [1, 1], "{turns:?}");
    }

    #[test]
    fn every_cut_in_a_row_leaves_nothing_of_the_picture_before_it() {
        // The clouds of frame `n` of a flight that cuts in each of the frames from 0 to `cuts`.
        let eased = |clouds: CloudSource, n: i32| {
            let mut clouds = clouds;
            if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
                atmosphere.clouds.layers[0].coverage += 0.001 * n as f32;
            }
            clouds
        };
        type Case<'a> = (&'a str, i32, &'a dyn Fn(i32) -> CloudSource);
        let time = |n: i32| 10.0 + n as f32 / 60.0;
        let cases: [Case; 5] = [
            ("two cuts of the camera", 2, &|n| {
                layered([0.7 * n.clamp(-1, 1) as f32, 0.05, 0.0], time(n))
            }),
            ("a hand that drags a seek slider", 8, &|n| {
                layered([0.0, 0.05, 0.0], time(n) + 600.0 * n.clamp(-1, 7) as f32)
            }),
            // The sky's tables take a new height one frame after the camera does.
            ("a cut in height", 2, &|n| {
                let height = |n: i32| if n >= 0 { 6.0 } else { 0.05 };
                CloudSource {
                    sky_height: Some(height(n - 1)),
                    ..layered([0.0, height(n), 0.0], time(n))
                }
            }),
            ("a near cut while the cover eases", 1, &|n| {
                let x = if n >= 0 { 0.7 } else { 0.0 };
                eased(layered([x, 0.05, 0.0], time(n)), n)
            }),
            ("a seek while the cover eases", 1, &|n| {
                let seek = if n >= 0 { 600.0 } else { 0.0 };
                eased(layered([0.0, 0.05, 0.0], time(n) + seek), n)
            }),
        ];
        for (name, cuts, seen) in cases {
            let mut state = settled(seen(-60));
            for n in -60..0 {
                state.advance(view(0.0), seen(n), SETTLED_FRAMES);
            }
            for n in 0..cuts {
                let cut = state.advance(view(0.0), seen(n), SETTLED_FRAMES).unwrap();
                assert_eq!(left_of_the_old_picture(&[cut]), 0.0, "{name}, frame {n}");
            }
        }
        // The flat keys' clouds do the same.
        let mut state = settled(source(0.4));
        for n in 1..6 {
            let clouds = drifted(0.4, 100.0 * n as f32, 1.0);
            let cut = state.advance(view(0.0), clouds, SETTLED_FRAMES).unwrap();
            assert_eq!(left_of_the_old_picture(&[cut]), 0.0, "seek {n}");
        }
    }

    #[test]
    fn a_seek_inside_a_round_leaves_nothing_once_every_block_had_its_turn() {
        // Fast clouds march in rounds of four. The time steps on by a few frames after `turn` of them,
        // so the blocks before that turn hold the picture before the step until their next one.
        for turn in 0..FEWEST_TURNS as i32 {
            let time = |n: i32| (n + if n > 100 + turn { 9 } else { 0 }) as f32 / 60.0;
            let at = |n: i32| drifted(0.4, time(n), 3.0);
            let mut state = settled(at(0));
            let mut frames = Vec::new();
            for n in 1..120 {
                let frame = state.advance(wide(), at(n), SETTLED_FRAMES).unwrap();
                if n > 100 + turn {
                    frames.push(frame);
                }
            }
            let crossed = {
                let drift = at(100 + turn).way_to(&at(101 + turn)).unwrap();
                wide().drift_pixels(&invert(&wide().view_proj).unwrap(), drift, false)
            };
            assert!((BLEND_PIXELS..JUMP_PIXELS).contains(&crossed), "{crossed}");
            assert_eq!(frames[0].turns, FEWEST_TURNS);
            let two_rounds = &frames[..2 * FEWEST_TURNS as usize - 1];
            assert_eq!(
                left_of_the_old_picture(two_rounds),
                0.0,
                "after turn {turn}"
            );
            assert!(
                frames[2 * FEWEST_TURNS as usize].share < 1.0,
                "it averages again"
            );
        }
    }

    #[test]
    fn a_perspective_camera_after_an_orthographic_one_marches_every_pixel() {
        let flat = CloudView {
            orthographic: true,
            ..view(0.0)
        };
        let at = |n: u32| drifted(0.4, n as f32 / 60.0, 1.0);
        let mut state = CloudHistoryState::default();
        for n in 0..10 {
            state.advance(flat, at(n), SETTLED_FRAMES);
        }
        let first = state.advance(view(0.0), at(10), SETTLED_FRAMES).unwrap();
        assert_eq!(first.turns, 1);
        let next = state.advance(view(0.0), at(11), SETTLED_FRAMES).unwrap();
        assert_eq!(next.turns, TURNS);
    }

    #[test]
    fn the_clouds_overhead_count_where_the_view_holds_them() {
        // A camera that looks a little beside the zenith, on which no point of the grid falls.
        let (sin, cos) = 80.0_f32.to_radians().sin_cos();
        let rotation = [
            1.0, 0.0, 0.0, 0.0, 0.0, cos, -sin, 0.0, 0.0, sin, cos, 0.0, 0.0, 0.0, 0.0, 1.0,
        ];
        let up = CloudView {
            view_proj: crate::camera::multiply(&wide().view_proj, &rotation),
            ..wide()
        };
        let to_direction = invert(&up.view_proj).unwrap();
        let drift = [0.01, 0.0, 0.0];
        let clip = |d: [f32; 3]| apply(&up.view_proj, [d[0], d[1], d[2], 0.0]);
        let (now, then) = (clip([0.0, 1.0, 0.0]), clip([0.01, 1.0, 0.0]));
        assert!(now[3] > 0.0 && (now[1] / now[3]).abs() < 1.0, "in the view");
        let overhead = [0, 1]
            .map(|k| (now[k] / now[3] - then[k] / then[3]) * [1512.0, 860.0][k])
            .map(|x| x * x);
        let overhead = (overhead[0] + overhead[1]).sqrt();
        let most = up.drift_pixels(&to_direction, drift, false);
        assert!(most >= overhead * 0.9999, "{most} {overhead}");
    }

    #[test]
    fn a_short_seek_shows_nothing_of_the_old_picture_after_a_short_round() {
        // The sky's time steps so far that the clouds move by 30 pixels or so, which the history
        // follows, and then runs on slowly under a still view that averages many marches.
        let at = |n: i32| drifted(0.4, n as f32 / 60.0, 1.0);
        let mut state = settled(at(0));
        for n in 1..200 {
            state.advance(wide(), at(n), SETTLED_FRAMES);
        }
        let (from, to) = (at(199), at(230));
        let drift = from.way_to(&to).unwrap();
        let crossed = wide().drift_pixels(&invert(&wide().view_proj).unwrap(), drift, false);
        assert!((BLEND_PIXELS..JUMP_PIXELS).contains(&crossed), "{crossed}");
        let round: Vec<_> = (230..234)
            .map(|n| state.advance(wide(), at(n), SETTLED_FRAMES).unwrap())
            .collect();
        assert_eq!(round[0].turns, FEWEST_TURNS);
        assert_eq!(left_of_the_old_picture(&round), 0.0);
        let next = state.advance(wide(), at(234), SETTLED_FRAMES).unwrap();
        assert_eq!((next.turns, next.share), (TURNS, 0.5));
    }

    #[test]
    fn a_climb_moves_the_history_to_where_the_camera_saw_the_clouds() {
        // A point of the clouds at the height that the history follows, seen from two places of a
        // camera that flies, climbs and sinks under a wind of none.
        let height = 1.34;
        for climb in [0.01, 0.0, -0.01] {
            let (from, to) = ([0.0, 0.3, 0.0], [0.02, 0.3 + climb, -0.015]);
            let clouds = |place: [f32; 3]| layered_with(place, 0.0, 0.0, 0.0);
            let drift = clouds(from).way_to(&clouds(to)).unwrap();
            for point in [[0.4, height, 1.0], [-2.0, height, 0.3]] {
                let toward = |eye: [f32; 3]| -> [f32; 3] {
                    let d: [f32; 3] = std::array::from_fn(|k| point[k] - eye[k]);
                    let length = d.iter().map(|x| x * x).sum::<f32>().sqrt();
                    d.map(|x| x / length)
                };
                let (then, now) = (toward(from), toward(to));
                let found: [f32; 3] = std::array::from_fn(|k| now[k] + drift[k] * now[1]);
                let length = found.iter().map(|x| x * x).sum::<f32>().sqrt();
                for k in 0..3 {
                    let miss = (found[k] / length - then[k]).abs();
                    assert!(miss < 1e-5, "climb {climb}: {found:?} for {then:?}");
                }
            }
        }
    }

    #[test]
    fn a_flight_keeps_its_turns_at_every_frame_rate() {
        // The frames of a round, for a flight at 40 metres a second and a faster one.
        let round = |rate: f32, speed: f32| {
            let at = |n: u32| layered_with([n as f32 * speed / rate, 0.2, 0.0], 0.0, 0.0, 0.0);
            let mut state = CloudHistoryState::default();
            state.set_clock(1.0);
            state.advance(wide(), at(0), SETTLED_FRAMES);
            let mut marched = [0; TURNS as usize];
            let mut turns = 0;
            for n in 1..=TURNS {
                state.set_clock(1.0 + n as f32 / rate);
                let frame = state.advance(wide(), at(n), SETTLED_FRAMES).unwrap();
                turns = frame.turns;
                for (block, count) in marched.iter_mut().enumerate() {
                    *count += u32::from(block as u32 % frame.turns == frame.turn);
                }
            }
            // Every block marches once in each round.
            assert_eq!(marched, [TURNS / turns; TURNS as usize], "at {rate}");
            turns
        };
        for rate in [60.0, 20.0, 10.0, 4.0] {
            let turns = [0.04, 0.1].map(|speed| round(rate, speed));
            assert_eq!(turns, [TURNS, TURNS / 2], "at {rate}");
        }
        // Faster frames each show a smaller step, so the round grows with them.
        assert_eq!(round(120.0, 0.1), TURNS);
    }

    #[test]
    fn a_camera_that_looks_down_counts_only_the_clouds_that_it_can_see() {
        // Looking down, a camera under a layer sees none of it, however fast it flies.
        let down = CloudView {
            view_proj: crate::camera::multiply(
                &wide().view_proj,
                &[
                    1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0,
                ],
            ),
            ..wide()
        };
        let turns = |height: f32| {
            let at = |n: f32| layered_with([n * 0.004, height, 0.0], 0.0, 0.0, 0.0);
            let mut state = CloudHistoryState::default();
            state.advance(down, at(0.0), SETTLED_FRAMES);
            let frame = state.advance(down, at(1.0), SETTLED_FRAMES).unwrap();
            frame.turns
        };
        assert_eq!(turns(0.6), TURNS);
        // Over the tallest towers it sees them all below it.
        assert!((2..TURNS).contains(&turns(8.0)), "{}", turns(8.0));
    }

    #[test]
    fn clouds_that_speed_up_in_a_round_start_a_shorter_one() {
        let mut state = settled(source(0.4));
        let mut time = 0.0;
        let mut step = |state: &mut CloudHistoryState, speed: f32| {
            time += speed / 60.0;
            let clouds = drifted(0.4, time, 1.0);
            state.advance(view(0.0), clouds, SETTLED_FRAMES).unwrap()
        };
        for turn in 0..3 {
            let frame = step(&mut state, 1.0);
            assert_eq!((frame.turns, frame.turn), (TURNS, turn));
        }
        let fast = step(&mut state, 8.0);
        assert_eq!((fast.turns, fast.turn), (TURNS / 2, 0));
        // Slower clouds let the round go on to its end.
        for turn in 1..TURNS / 2 {
            let frame = step(&mut state, 1.0);
            assert_eq!((frame.turns, frame.turn), (TURNS / 2, turn));
        }
        let next = step(&mut state, 1.0);
        assert_eq!((next.turns, next.turn), (TURNS, 0));
    }

    #[test]
    fn a_passing_day_marches_in_turns_and_a_low_sun_in_fewer() {
        // A day of 80 seconds turns the sun by 0.075 degrees in a frame.
        let turns = |start: f32| {
            let mut state = CloudHistoryState::default();
            let mut frame = None;
            for n in 0..64 {
                let sun = start + n as f32 * 0.075;
                frame = state.advance(view(0.0), lit(n, sun), SETTLED_FRAMES);
            }
            frame.unwrap().turns
        };
        assert_eq!(turns(45.0), TURNS);
        assert!(turns(15.0) < TURNS, "{}", turns(15.0));
        assert!(turns(2.0) < turns(15.0), "{}", turns(2.0));
    }

    #[test]
    fn a_restart_marches_every_pixel_and_starts_the_turns_again() {
        let mut state = settled(source(0.4));
        for n in 1..=2 {
            state.advance(
                view(0.0),
                drifted(0.4, n as f32 / 60.0, 1.0),
                SETTLED_FRAMES,
            );
        }
        let mut frame = state
            .advance(view(0.0), drifted(0.4, 3.0 / 60.0, 1.0), SETTLED_FRAMES)
            .unwrap();
        assert_eq!(frame.turn, 2);
        frame.restart();
        assert_eq!((frame.turns, frame.share), (1, 1.0));
        state.restart(true);
        let next = state
            .advance(view(0.0), drifted(0.4, 4.0 / 60.0, 1.0), SETTLED_FRAMES)
            .unwrap();
        assert_eq!((next.turns, next.turn, next.share), (TURNS, 0, 0.5));
    }

    #[test]
    fn the_block_carries_the_drift_and_the_turns() {
        // A camera that flies and climbs, so all three parts of the drift differ from 0.
        let mut state = settled(layered([0.0, 0.05, 0.0], 0.0));
        let climbed = layered([0.001, 0.051, 0.002], 1.0 / 60.0);
        let frame = state.advance(view(0.0), climbed, SETTLED_FRAMES).unwrap();
        let block = Block::of(&frame, (640, 480));
        assert!(frame.drift.iter().all(|&part| part != 0.0));
        assert_eq!([block.last[2], block.blend[3], block.last[3]], frame.drift);
        assert_eq!(
            block.sequence,
            [frame.sequence, TURNS, 0, frame.steps],
            "the start, the turns and the rounding's frame"
        );
    }

    /// The layered clouds of [`layered`] drifting in frame `n`, lit by a sun `sun` degrees along its
    /// circle and by the moon opposite it.
    fn lit(n: u32, sun: f32) -> CloudSource {
        let mut clouds = layered([0.0, 0.002, 0.0], n as f32 / 60.0);
        if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
            let (sin, cos) = sun.to_radians().sin_cos();
            atmosphere.sun_position = [0.0, sin, -cos];
            atmosphere.moon_position = [0.0, -sin, cos];
            atmosphere.moon_intensity = 0.04;
        }
        clouds
    }

    #[test]
    fn a_light_that_jumps_over_drifting_clouds_starts_them_again() {
        let mut state = CloudHistoryState::default();
        let mut n = 0;
        let mut step = |sun: f32| {
            n += 1;
            state.advance(view(0.0), lit(n, sun), SETTLED_FRAMES)
        };
        for _ in 0..200 {
            step(-3.0);
        }
        // The first frame under the new light marches every pixel and keeps nothing of the old
        // light, so it holds a whole picture. The turns go on from there.
        let jumped = step(-10.0).unwrap();
        assert!(jumped.marches);
        assert_eq!((jumped.share, jumped.turns), (1.0, 1));
        let next = step(-10.0).unwrap();
        assert_eq!(next.turns, TURNS);
    }

    /// The flat keys' clouds under the physical sky of [`lit`], whose march averages many starts.
    fn lit_flat(n: u32, sun: f32) -> CloudSource {
        let mut clouds = lit(n, sun);
        if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
            atmosphere.clouds.on = false;
        }
        clouds
    }

    #[test]
    fn the_average_follows_a_light_that_moves_in_every_frame() {
        // The farthest that the light in the average of a block stands from the true one, as a share of
        // it, with the sun `degrees` lower in each frame.
        let light = |sun: f32| (-AIR_DEPTH / (sun.to_radians().sin().max(0.0) + AIR_CURVE)).exp();
        let lag = |clouds: fn(u32, f32) -> CloudSource, start: f32, degrees: f32| {
            let start_is_random = !clouds(0, start).layered();
            let mut state = CloudHistoryState::default();
            for n in 0..200 {
                state.advance(view(0.0), clouds(n, start), SETTLED_FRAMES);
            }
            let mut blocks = [light(start); TURNS as usize];
            let mut most: f32 = 0.0;
            for n in 0..120 {
                let sun = start - degrees * (n + 1) as f32;
                let frame = state
                    .advance(view(0.0), clouds(200 + n, sun), SETTLED_FRAMES)
                    .unwrap();
                for (block, held) in blocks.iter_mut().enumerate() {
                    if frame.marches && block as u32 % frame.turns == frame.turn {
                        *held += (light(sun) - *held) * frame.share;
                    }
                    // The first rounds still hold the average from before the sun moved.
                    if n >= 40 {
                        // One march of the flat keys shows its random start as grain.
                        let marches = if start_is_random { TURNING_FRAMES } else { 1 };
                        assert!(frame.share <= 1.0 / marches as f32);
                        most = most.max((*held / light(sun) - 1.0).abs());
                    }
                }
            }
            most
        };
        // A day in 80 seconds and one in half a minute, from a high sun to a low one. At the end of the
        // short day one frame changes the light by more than a round may, and two marches hold that.
        for degrees in [0.075, 0.2] {
            for start in [60.0, 40.0, 30.0, 27.0] {
                for (name, clouds) in [("flat", lit_flat as fn(_, _) -> _), ("layered", lit)] {
                    let most = lag(clouds, start, degrees);
                    let end = start - 120.0 * degrees;
                    let step = light(end + degrees) / light(end) - 1.0;
                    assert!(
                        most <= ROUND_LIGHT.max(step) * 1.2,
                        "{name} from {start} by {degrees}: {most}"
                    );
                }
            }
        }
        // A sun that stands keeps the whole average.
        let mut state = CloudHistoryState::default();
        let shares: Vec<f32> = (0..400)
            .map(|n| state.advance(view(0.0), lit_flat(n, 20.0), SETTLED_FRAMES))
            .map(|frame| frame.unwrap().share)
            .collect();
        assert_eq!(shares[399], 1.0 / DRIFTING_FRAMES as f32);
    }

    #[test]
    fn a_light_that_dims_or_turns_fast_takes_fewer_turns() {
        // A sun that loses a share of its light in each frame, and one that turns, at 20 degrees.
        type Clouds = fn(u32, f32) -> CloudSource;
        let turns = |seen: Clouds, dims: f32, degrees: f32| {
            let mut state = CloudHistoryState::default();
            let mut frame = None;
            for n in 0..64 {
                let mut clouds = seen(n, 20.0 + degrees * n as f32);
                if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
                    atmosphere.sun_intensity *= (1.0 - dims).powi(n as i32);
                }
                frame = state.advance(view(0.0), clouds, SETTLED_FRAMES);
            }
            frame.unwrap().turns
        };
        assert_eq!(turns(lit, 0.0, 0.0), TURNS);
        assert_eq!(turns(lit, 0.005, 0.0), 4);
        assert_eq!(turns(lit, 0.04, 0.0), 1, "no two blocks hold one light");
        assert_eq!(turns(lit, 0.0, LIGHT_JUMP_DEGREES * 0.95), 1);
        // The flat keys keep two marches, so their rounds are half as long.
        assert_eq!(turns(lit_flat, 0.0, 0.0), TURNS);
        assert_eq!(turns(lit_flat, 0.005, 0.0), 2);
        // Above the limit the frame starts the clouds again.
        let mut state = CloudHistoryState::default();
        for n in 0..200 {
            state.advance(view(0.0), lit_flat(n, 20.0), SETTLED_FRAMES);
        }
        let sun = 20.0 + LIGHT_JUMP_DEGREES * 1.05;
        let leapt = state.advance(view(0.0), lit_flat(200, sun), SETTLED_FRAMES);
        assert_eq!(leapt.unwrap().pace(), (1, 1.0));
        let next = state.advance(view(0.0), lit_flat(201, sun), SETTLED_FRAMES);
        assert_eq!(next.unwrap().pace(), (TURNS, 0.5));
    }

    /// The share of the old picture that each frame keeps in its blocks after the clouds of [`lit`]
    /// drifted under a still view, with `edit` made to the layered clouds at each step from 1: 0 for a
    /// frame that starts the history again.
    fn kept_after(steps: u32, edit: impl Fn(&mut CloudLayers, f32)) -> Vec<f32> {
        kept_of(lit, steps, |sky, n| edit(&mut sky.clouds, n))
    }

    /// As [`kept_after`], for the clouds of `clouds` with `edit` made to their sky.
    fn kept_of(
        clouds: fn(u32, f32) -> CloudSource,
        steps: u32,
        edit: impl Fn(&mut crate::physical_sky::Atmosphere, f32),
    ) -> Vec<f32> {
        let mut state = CloudHistoryState::default();
        let mut kept = |n: u32| {
            let mut clouds = clouds(n, 20.0);
            if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
                edit(atmosphere, n.saturating_sub(199) as f32);
            }
            let frame = state.advance(view(0.0), clouds, SETTLED_FRAMES).unwrap();
            assert!(frame.marches);
            left_of_the_old_picture(&[frame])
        };
        (0..200).for_each(|n| {
            kept(n);
        });
        (200..200 + steps).map(kept).collect()
    }

    #[test]
    fn layered_clouds_start_again_at_every_change_of_a_setting() {
        type Edit = fn(&mut CloudLayers, f32);
        let once: [(&str, Edit); 6] = [
            ("cover", |c, n| c.layers[0].coverage += 0.11 * n.min(1.0)),
            ("density", |c, n| c.layers[0].density -= 0.11 * n.min(1.0)),
            ("height", |c, n| c.layers[0].base += 200.0 * n.min(1.0)),
            ("kind", |c, n| {
                if n > 0.0 {
                    c.layers[0].kind = CloudKind::Stratus;
                }
            }),
            ("a second layer", |c, n| c.count += n.min(1.0) as u32),
            ("no layers", |c, n| c.on = n == 0.0),
        ];
        for (name, edit) in once {
            let kept = kept_after(2, edit);
            assert_eq!(kept[0], 0.0, "{name}");
            assert!(kept[1] > 0.0, "{name}");
        }
        let blends: [(&str, Edit); 4] = [
            ("cover", |c, n| c.layers[0].coverage += 0.04 * n),
            ("density", |c, n| c.layers[0].density -= 0.09 * n),
            ("height", |c, n| c.layers[0].base += 100.0 * n),
            // Another kind of layer that comes in from nothing.
            ("a second layer", |c, n| {
                c.count = 2;
                c.layers[1].coverage = 0.05 * n;
                if n > 0.0 {
                    c.layers[1].kind = CloudKind::Stratus;
                }
            }),
        ];
        for (name, edit) in blends {
            // One march of layered clouds shows no grain, so nothing of the clouds before stays.
            assert_eq!(kept_after(10, edit), [0.0; 10], "{name}");
        }
    }

    #[test]
    fn the_flat_keys_clouds_start_again_at_the_first_step_of_a_blend_and_keep_a_share_after_it() {
        type Edit = fn(&mut crate::physical_sky::Atmosphere, f32);
        let blends: [(&str, Edit); 3] = [
            ("cover", |sky, n| sky.cloud_coverage += 0.02 * n),
            ("density", |sky, n| sky.cloud_density += 0.02 * n),
            ("haze", |sky, n| sky.haze += 0.02 * n),
        ];
        for (name, edit) in blends {
            let kept = kept_of(lit_flat, 10, edit);
            assert_eq!(kept[0], 0.0, "{name}");
            assert!(kept[1..].iter().all(|&kept| kept > 0.0), "{name}: {kept:?}");
        }
        // Clouds that leap in every frame start the history once.
        let leaping = kept_of(lit_flat, 5, |sky, n| sky.cloud_coverage = 0.05 + 0.15 * n);
        assert_eq!(leaping[0], 0.0);
        assert!(leaping[1..].iter().all(|&kept| kept > 0.0), "{leaping:?}");
        // Five steady frames are enough for a change to count as a sudden one.
        let steady = kept_of(lit_flat, 7, |sky, n| {
            sky.haze += if n > 6.0 { 1.0 } else { 0.5 * n.min(1.0) }
        });
        assert_eq!((steady[0], steady[6]), (0.0, 0.0), "{steady:?}");
        assert!(steady[1..6].iter().all(|&kept| kept > 0.0));
    }

    #[test]
    fn changes_one_after_another_leave_nothing_of_the_layered_skies_between_them() {
        for gap in 1..=6 {
            let kept = kept_after(12, |clouds, n| {
                clouds.wind_direction = if n > 0.0 { 150.0 } else { 90.0 };
                clouds.wind = if n > gap as f32 { 14.0 } else { 10.0 };
            });
            assert_eq!((kept[0], kept[gap]), (0.0, 0.0), "{gap} frames apart");
        }
    }

    #[test]
    fn every_value_that_shapes_the_flat_keys_clouds_makes_new_ones_of_them() {
        type Edit = fn(&mut crate::physical_sky::Atmosphere);
        let edits: [(&str, Edit); 8] = [
            ("scale", |sky| sky.cloud_scale *= 1.01),
            ("speed", |sky| sky.cloud_speed *= 1.01),
            ("density", |sky| sky.cloud_density += 0.005),
            ("elevation", |sky| sky.cloud_elevation += 0.005),
            ("ozone", |sky| sky.ozone += 0.01),
            ("the haze's direction", |sky| sky.mie_directional_g += 0.01),
            ("altitude", |sky| sky.altitude += 5.0),
            ("the air to a surface", |sky| sky.aerial_perspective += 0.01),
        ];
        for (name, edit) in edits {
            let kept = kept_of(lit_flat, 1, |sky, n| {
                if n > 0.0 {
                    edit(sky);
                }
            });
            assert_eq!(kept, [0.0], "{name}");
        }
    }

    /// The layered clouds of [`layered_with`] from `base` to `base + body` metres, with towers up to
    /// `top` metres or none for 0.
    fn stacked(clouds: CloudSource, [base, body, top]: [f32; 3]) -> CloudSource {
        let mut clouds = clouds;
        if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
            let layer = &mut atmosphere.clouds.layers[0];
            (layer.base, layer.thickness) = (base, body);
            (layer.towers, layer.top) = (if top > 0.0 { 0.5 } else { 0.0 }, top);
        }
        clouds
    }

    /// The view of [`wide`], looking `up` degrees over the horizon.
    fn tilted(up: f32) -> CloudView {
        let (sin, cos) = up.to_radians().sin_cos();
        let turned = [
            1.0, 0.0, 0.0, 0.0, 0.0, cos, -sin, 0.0, 0.0, sin, cos, 0.0, 0.0, 0.0, 0.0, 1.0,
        ];
        CloudView {
            view_proj: crate::camera::multiply(&wide().view_proj, &turned),
            ..wide()
        }
    }

    #[test]
    fn a_slow_march_never_keeps_itself_slow() {
        // The time of a frame follows from the pixels that it marches: 131 ms for all of them and 7 ms
        // for the rest of the frame, up to the display's next refresh. The clouds at the sky's time
        // `t` in each view, and the most and the fewest turns that they may settle on.
        const SUMMER: [f32; 3] = [1000.0, 500.0, 2600.0];
        type Case<'a> = (&'a str, f32, &'a dyn Fn(f32) -> CloudSource, [u32; 2]);
        let over = |t: f32, eye: f32, speed: f32| {
            stacked(
                layered_with([speed * t * 1e-3, eye, 0.0], t, 6.0, 0.0),
                SUMMER,
            )
        };
        // A light that loses the share `rate` of itself in a second.
        let dims = |t: f32, rate: f32| {
            let mut clouds = lit(0, 50.0);
            if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
                atmosphere.time = t;
                atmosphere.sun_intensity *= (-rate * t).exp();
            }
            clouds
        };
        // A sun that turns by `rate` degrees in a second at one height.
        let turns = |clouds: CloudSource, t: f32, rate: f32| {
            let mut clouds = clouds;
            if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
                let (sin, cos) = (rate * t).to_radians().sin_cos();
                atmosphere.time = t;
                atmosphere.sun_position = [sin, 0.176, cos];
                atmosphere.moon_intensity = 0.0;
            }
            clouds
        };
        // A camera that climbs and falls at 500 metres a second between 100 and 1,100 metres.
        let climbs = |t: f32| {
            let height = 1.1 - ((t * 0.5).rem_euclid(2.0) - 1.0).abs();
            CloudSource {
                sky_height: Some(height),
                ..stacked(
                    layered_with([0.0, height, 0.0], t, 6.0, 0.0),
                    [12000.0, 500.0, 0.0],
                )
            }
        };
        let cases: [Case; 16] = [
            ("a fast day", 20.0, &|t| turns(lit(0, 0.0), t, 22.5), [4, 4]),
            (
                "a fast day under the flat keys",
                20.0,
                &|t| turns(lit_flat(0, 0.0), t, 22.5),
                [2, 2],
            ),
            ("a fast climb", 20.0, &climbs, [16, 16]),
            // From an orbit the clouds hardly move, however far a frame carries the camera.
            (
                "an orbit",
                -35.0,
                &|t| layered_with([8.0 * t, 300.0, 0.0], t, 6.0, 0.0),
                [16, 16],
            ),
            ("held over tops", -35.0, &|t| over(t, 2.805, 0.0), [16, 16]),
            ("slow over tops", -35.0, &|t| over(t, 2.805, 10.0), [16, 16]),
            ("fast over tops", -35.0, &|t| over(t, 2.805, 40.0), [8, 16]),
            ("250 m over", -35.0, &|t| over(t, 2.85, 40.0), [8, 16]),
            ("500 m over", -35.0, &|t| over(t, 3.1, 40.0), [8, 16]),
            ("100 m under", 20.0, &|t| over(t, 0.9, 10.0), [8, 16]),
            (
                "a low layer over a still camera",
                20.0,
                &|t| {
                    let clouds = layered_with([0.0, 0.002, 0.0], t, 6.0, 0.0);
                    stacked(clouds, [200.0, 200.0, 0.0])
                },
                [16, 16],
            ),
            (
                "a flight close under a low layer",
                20.0,
                &|t| {
                    let clouds = layered_with([0.0, 0.002, -0.06 * t], t, 6.0, 0.0);
                    stacked(clouds, [200.0, 200.0, 0.0])
                },
                [4, 4],
            ),
            // Its clouds cross more than the pixels of a cut, at every frame rate.
            (
                "a fast flight just under a layer",
                20.0,
                &|t| {
                    let clouds = layered_with([0.0, 0.99, -0.1 * t], t, 6.0, 0.0);
                    stacked(clouds, [1000.0, 200.0, 0.0])
                },
                [1, 1],
            ),
            ("a light that dims", 20.0, &|t| dims(t, 0.08), [16, 16]),
            ("a light that dims fast", 20.0, &|t| dims(t, 0.4), [4, 4]),
            (
                "a weather that comes in slowly",
                20.0,
                &|t| {
                    let mut clouds = lit_flat(0, 50.0);
                    if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source
                    {
                        atmosphere.time = t;
                        atmosphere.cloud_coverage = 0.2 + 0.005 * t;
                    }
                    clouds
                },
                [4, 4],
            ),
        ];
        for (name, up, clouds, [least, most]) in cases {
            let camera = tilted(up);
            let run = |display: f32, slow: f32| {
                let mut state = CloudHistoryState::default();
                let (mut time, mut slowed) = (10.0, 0);
                let mut tables: Option<f32> = None;
                let mut turns = Vec::new();
                for n in 0..160 {
                    state.set_clock(time);
                    // The sky's tables take the camera's height after the frame that saw it, and
                    // keep it until the camera left it by their hold.
                    let mut seen = clouds(time);
                    if let Some(height) = seen.sky_height {
                        seen.sky_height = Some(tables.unwrap_or(height));
                        if tables.is_none_or(|held| (height - held).abs() > table_hold(height)) {
                            tables = Some(height);
                        }
                    }
                    let frame = state.advance(camera, seen, SETTLED_FRAMES).unwrap();
                    turns.push(frame.turns);
                    let work = 0.007 + 0.1314 / frame.turns as f32;
                    // One frame in the middle takes much longer than its work.
                    let frame = if n == 80 { slow } else { work };
                    slowed += u32::from(n == 80);
                    time += (frame * display).ceil() / display;
                }
                assert_eq!(slowed, 1);
                turns
            };
            for display in [60.0, 30.0, 10.0] {
                for slow in [0.15, 0.25, 0.6] {
                    let turns = run(display, slow);
                    let settled = turns[79];
                    assert!(
                        (least..=most).contains(&settled),
                        "{name} at {display}: {settled} turns"
                    );
                    // It starts with a whole picture, and stands at its turns two rounds later; so it does
                    // after the slow frame.
                    for from in [1 + 2 * TURNS as usize, 81 + 2 * TURNS as usize] {
                        let after = &turns[from..(from / 80 + 1) * 80];
                        assert!(
                            after.iter().all(|&n| n == settled),
                            "{name} at {display} after {slow} s: {after:?}, not {settled}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn the_nearest_clouds_that_show_stay_near_their_place_and_a_low_layer_keeps_its_turns() {
        // The heights of the camera, of the layer's base, body and towers' top, and of the nearest clouds
        // that show, in metres, then the camera's speed and the wind in metres a second, and the turns
        // and the most pixels expected. The camera looks 20 degrees up or down at the layer. The
        // density thins toward a layer's faces, and a tower's top thins far under the height that its
        // layer allows: in a model of the march 1 cloud in 1,000 shows above the heights here.
        type Case = (&'static str, [f32; 5], [f32; 2], u32, f32);
        let cases: [Case; 9] = [
            (
                "far under",
                [200.0, 1000.0, 500.0, 0.0, 1050.0],
                [20.0, 0.0],
                16,
                5.0,
            ),
            (
                "20 m under",
                [980.0, 1000.0, 500.0, 0.0, 1050.0],
                [10.0, 0.0],
                4,
                9.0,
            ),
            (
                "20 m over",
                [1520.0, 1000.0, 500.0, 0.0, 1330.0],
                [10.0, 0.0],
                16,
                9.0,
            ),
            (
                "over towers, slow",
                [2805.0, 1000.0, 500.0, 2600.0, 1700.0],
                [10.0, 0.0],
                16,
                5.0,
            ),
            (
                "over towers, fast",
                [2805.0, 1000.0, 500.0, 2600.0, 1700.0],
                [40.0, 0.0],
                16,
                9.0,
            ),
            (
                "high over towers",
                [3100.0, 1000.0, 500.0, 2600.0, 1700.0],
                [40.0, 0.0],
                16,
                9.0,
            ),
            (
                "a very low layer",
                [2.0, 100.0, 60.0, 0.0, 105.0],
                [0.0, 6.0],
                8,
                5.0,
            ),
            (
                "a low layer",
                [2.0, 200.0, 200.0, 0.0, 210.0],
                [0.0, 6.0],
                16,
                5.0,
            ),
            (
                "a hill under a low layer",
                [250.0, 400.0, 300.0, 0.0, 415.0],
                [0.0, 6.0],
                16,
                5.0,
            ),
        ];
        for (name, [eye, base, body, top, shows], [speed, wind], turns, most) in cases {
            let up: f32 = if eye > base { -20.0 } else { 20.0 };
            let camera = tilted(up);
            let at = |n: u32| {
                let seconds = n as f32 / 60.0;
                let place = [speed * 1e-3 * seconds, eye * 1e-3, 0.0];
                stacked(layered_with(place, seconds, wind, 0.0), [base, body, top])
            };
            let mut state = CloudHistoryState::default();
            let mut frame = None;
            for n in 0..200 {
                frame = state.advance(camera, at(n), SETTLED_FRAMES);
            }
            let frame = frame.unwrap();
            assert_eq!(frame.turns, turns, "{name}");
            // Where those clouds move on the screen in a frame, and where the history moves them.
            let (sin, cos) = up.to_radians().sin_cos();
            let d = [0.0, sin, -cos];
            let shift = (speed - wind * (1.0 + (base + body * 0.5) * 1e-4)) / 60.0 / (shows - eye);
            let pixel = |shift: f32| {
                let clip = apply(&camera.view_proj, [d[0] + shift * d[1], d[1], d[2], 0.0]);
                clip[0] / clip[3] * camera.size.0 as f32 * 0.5
            };
            let off = (pixel(shift) - pixel(frame.drift[0])).abs() * (turns - 1) as f32;
            assert!(
                off <= most,
                "{name}: {off} pixels off at the end of a round"
            );
        }
    }

    #[test]
    fn a_setting_that_changes_at_once_under_drifting_clouds_keeps_nothing_of_them() {
        type Edit = fn(&mut CloudSource);
        fn sky(clouds: &mut CloudSource) -> &mut crate::physical_sky::Atmosphere {
            match &mut clouds.background.source {
                BackgroundSource::Atmosphere(atmosphere) => atmosphere,
                _ => unreachable!(),
            }
        }
        let edits: [(&str, Edit); 9] = [
            ("wind direction", |c| sky(c).clouds.wind_direction = 150.0),
            ("wind", |c| sky(c).clouds.wind = 11.0),
            ("boil", |c| sky(c).clouds.boil = 0.0),
            ("growth", |c| sky(c).clouds.growth = 0.0),
            ("definition", |c| sky(c).clouds.definition += 0.3),
            ("haze", |c| sky(c).haze += 2.0),
            ("the air's color", |c| sky(c).rayleigh += 0.5),
            ("the ground", |c| sky(c).ground_albedo += 0.4),
            ("steps", |c| c.steps /= 2),
        ];
        for (name, edit) in edits {
            for clouds in [lit as fn(_, _) -> _, lit_flat] {
                let mut state = CloudHistoryState::default();
                for n in 0..150 {
                    state.advance(view(0.0), clouds(n, 20.0), SETTLED_FRAMES);
                }
                let mut next = |n: u32| {
                    let mut clouds = clouds(n, 20.0);
                    edit(&mut clouds);
                    state
                        .advance(view(0.0), clouds, SETTLED_FRAMES)
                        .unwrap()
                        .pace()
                };
                assert_eq!(next(150), (1, 1.0), "{name}");
                assert_eq!(next(151).0, TURNS, "{name}: the turns go on");
            }
        }
    }

    #[test]
    fn a_jump_leaves_nothing_of_the_old_picture_at_every_frame_rate() {
        // Each case shows the clouds of frame `n` at the time `t`, with frame 0 as the jump.
        type Case<'a> = (&'a str, &'a dyn Fn(i32, f32) -> CloudSource);
        let hour = |clouds: CloudSource, n: i32, t: f32| {
            let mut clouds = clouds;
            if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
                let (sin, cos) = if n < 0 { 35.0_f32 } else { 50.0 }.to_radians().sin_cos();
                atmosphere.time = t;
                atmosphere.sun_position = [0.0, sin, -cos];
            }
            clouds
        };
        let cut = |place: [f32; 3], t: f32| CloudSource {
            sky_height: Some(place[1]),
            ..layered(place, t)
        };
        let cases: [Case; 4] = [
            ("another hour", &|n, t| hour(lit(0, 0.0), n, t)),
            ("another hour under the flat keys", &|n, t| {
                hour(lit_flat(0, 0.0), n, t)
            }),
            ("a cut to another place", &|n, t| {
                cut([if n < 0 { 0.0 } else { 5.0 }, 0.05, 0.0], t)
            }),
            ("a cut in height", &|n, t| {
                cut([0.0, if n < 0 { 0.05 } else { 6.0 }, 0.0], t)
            }),
        ];
        for (name, clouds) in cases {
            for rate in [120.0, 60.0, 20.0, 10.0, 4.0] {
                let mut state = CloudHistoryState::default();
                let mut step = |n: i32| {
                    let time = 100.0 + n as f32 / rate;
                    state.set_clock(time);
                    state
                        .advance(wide(), clouds(n, time), SETTLED_FRAMES)
                        .unwrap()
                };
                for n in -100..0 {
                    step(n);
                }
                assert_eq!(left_of_the_old_picture(&[step(0)]), 0.0, "{name} at {rate}");
                assert_eq!(step(1).turns, TURNS, "{name} at {rate}");
            }
        }
    }

    #[test]
    fn a_light_that_moves_in_large_steps_and_stops_leaves_nothing_of_them() {
        // The frames a second, then the degrees of each step of the sun, the frames between two steps
        // and their number. An hour that a hand drags moves the sun so.
        type Case = (f32, f32, i32, i32);
        let stands: &[Case] = &[
            (7.4, 15.0, 1, 8),
            (10.0, 15.0, 3, 3),
            (10.0, 15.0, 1, 2),
            (20.0, 8.0, 1, 10),
        ];
        let runs: &[Case] = &[(10.0, 4.0, 1, 10), (7.4, 5.0, 1, 10), (4.0, 8.0, 1, 10)];
        type Clouds = fn(u32, f32) -> CloudSource;
        for (name, clouds, moves, cases) in [
            ("flat, a standing time", lit_flat as Clouds, false, stands),
            ("flat, a running time", lit_flat, true, runs),
            ("layered, a standing time", lit, false, stands),
            ("layered, a running time", lit, true, runs),
        ] {
            for &(rate, degrees, every, count) in cases {
                // The last step comes in frame 0, at every turn of a round.
                for phase in 0..TURNS as i32 {
                    let mut state = CloudHistoryState::default();
                    let mut blocks = [0.0_f32; TURNS as usize];
                    for n in -(60 + phase)..=1 {
                        let time = 100.0 + n as f32 / rate;
                        let steps = ((n + every * count).div_euclid(every)).clamp(0, count);
                        let sun = 20.0 + degrees * steps as f32;
                        let mut clouds = clouds(0, sun);
                        if let BackgroundSource::Atmosphere(atmosphere) =
                            &mut clouds.background.source
                        {
                            atmosphere.time = if moves { time } else { 0.0 };
                        }
                        state.set_clock(time);
                        let frame = state.advance(wide(), clouds, SETTLED_FRAMES).unwrap();
                        for (block, held) in blocks.iter_mut().enumerate() {
                            if frame.marches && block as u32 % frame.turns == frame.turn {
                                *held += (sun - *held) * frame.share;
                            }
                        }
                    }
                    let end = 20.0 + degrees * count as f32;
                    let old = blocks.iter().map(|held| (held - end).abs());
                    let old = old.fold(0.0, f32::max);
                    assert!(
                        old < 0.01,
                        "{name} at {rate}, {count} steps of {degrees}, phase {phase}: {old} degrees old"
                    );
                }
            }
        }
    }

    #[test]
    fn a_fast_moment_of_the_light_leaves_no_slow_rounds_behind_it() {
        // The seconds of a march of every pixel, the seconds of other work and the frames from one such
        // work to the next, then the degrees that the sun turns in a second and the turns of its speed.
        // Short rounds or the other work make frames so slow that the sun, or the drift of the clouds
        // high in the view, makes a far step in them.
        type Case = (Clouds, f32, f32, u32, f32, u32);
        type Clouds = fn(u32, f32) -> CloudSource;
        let cases: [Case; 5] = [
            (lit, 0.4, 0.0, 1, 15.0, 4),
            (lit, 0.1314, 0.12, 2, 16.0, 4),
            (lit, 0.4, 0.12, 2, 14.0, 4),
            (lit_flat, 0.1314, 0.2, 4, 4.0, 8),
            (lit_flat, 0.4, 0.05, 4, 4.0, 8),
        ];
        let settled = |(clouds, march, other, every, rate, _): Case, phase: u32, fast: bool| {
            let mut state = CloudHistoryState::default();
            let (mut time, mut turned, mut turns) = (10.0_f32, 0.0_f32, 0);
            for n in 0..240 {
                let mut clouds = clouds(0, 0.0);
                if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
                    let (sin, cos) = (turned / 0.94).to_radians().sin_cos();
                    atmosphere.time = time;
                    atmosphere.sun_position = [sin, 0.364, cos];
                    atmosphere.moon_intensity = 0.0;
                }
                state.set_clock(time);
                turns = state
                    .advance(tilted(20.0), clouds, SETTLED_FRAMES)
                    .unwrap()
                    .turns;
                let more = if (n + phase).is_multiple_of(every) {
                    other
                } else {
                    0.0
                };
                let work = 0.0041 + march / turns as f32 + more;
                let lasts = ((work * 60.0).ceil() / 60.0).min(LONGEST_FRAME);
                time += lasts;
                turned += lasts
                    * if fast && (80..120).contains(&n) {
                        rate * 3.0
                    } else {
                        rate
                    };
            }
            turns
        };
        for (at, case) in cases.into_iter().enumerate() {
            for phase in 0..case.3 {
                let turns = [false, true].map(|fast| settled(case, phase, fast));
                assert_eq!(turns, [case.5; 2], "case {at}, phase {phase}");
            }
        }
    }

    #[test]
    fn a_seek_whose_clouds_then_stop_leaves_nothing_of_the_old_picture() {
        // The time steps on by a few frames after `turn` of a round, runs for `on` frames more, and
        // stops, as a page that pauses does.
        for turn in 0..FEWEST_TURNS as i32 {
            for on in 0..5 * FEWEST_TURNS as i32 {
                let stop = 101 + turn + on;
                let time = |n: i32| (n + if n > 100 + turn { 9 } else { 0 }) as f32 / 60.0;
                let at = |n: i32| drifted(0.4, time(n.min(stop)), 3.0);
                let mut state = settled(at(0));
                let mut frames = Vec::new();
                for n in 1..stop + 200 {
                    let frame = state.advance(wide(), at(n), SETTLED_FRAMES).unwrap();
                    if n > 100 + turn {
                        frames.push(frame);
                    }
                }
                let to_stop = &frames[..on as usize + 2];
                let left = left_of_the_old_picture(to_stop);
                assert_eq!(left, 0.0, "stopped {on} frames after turn {turn}");
                assert!(!frames.last().unwrap().marches, "it settles");
                // Once every block marched after the seek, a stop keeps the average.
                let stopped = &frames[on as usize + 1];
                assert!(on < 3 * FEWEST_TURNS as i32 || stopped.share < 1.0);
            }
        }
    }

    #[test]
    fn a_seek_whose_round_a_faster_light_cuts_short_leaves_nothing_of_the_old_picture() {
        // The time steps on inside a round. Then the light starts to change so fast that shorter
        // rounds begin, and the clouds stop at any frame after it.
        for (turn, after, stop) in (0..4).flat_map(|turn| {
            (1..8).flat_map(move |after| (0..12).map(move |on| (turn, after, after + on)))
        }) {
            let seek = 101 + turn;
            let at = |n: i32| {
                let n = n.min(seek + stop);
                let time = (n + if n >= seek { 9 } else { 0 }) as f32 / 60.0;
                let mut clouds = lit_flat(0, 20.0 + 0.15 * (n - seek - after).max(0) as f32);
                if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
                    atmosphere.time = time;
                    atmosphere.cloud_speed *= 3.0;
                }
                clouds
            };
            let mut state = settled(at(0));
            let mut frames = Vec::new();
            for n in 1..=seek + stop + 1 {
                let frame = state.advance(wide(), at(n), SETTLED_FRAMES).unwrap();
                if n >= seek {
                    frames.push(frame);
                }
            }
            assert_eq!(frames[0].turns, FEWEST_TURNS);
            assert_eq!(
                left_of_the_old_picture(&frames),
                0.0,
                "turn {turn}, the light {after} frames after it, stopped after {stop}"
            );
        }
    }

    #[test]
    fn a_change_among_the_clouds_marches_every_pixel_while_the_time_stands() {
        let at = |cover: f32| layers([0.0, 1.5, 0.0], 0.0, |c| c.layers[0].coverage = cover);
        let mut state = settled(at(0.5));
        for n in 1..=10 {
            let source = at(0.5 + 0.01 * n as f32);
            let frame = state.advance(view(0.0), source, SETTLED_FRAMES).unwrap();
            assert_eq!(frame.pace(), (1, 1.0), "step {n}");
        }
    }

    #[test]
    fn a_night_whose_moon_fades_keeps_its_turns_whatever_the_sun_does() {
        // The moon stands high and dims a little in each frame. The sun turns far under the horizon.
        let mut state = CloudHistoryState::default();
        for n in 0..200 {
            let mut clouds = lit(n, -40.0 - 0.3 * n as f32);
            if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
                atmosphere.moon_position = [0.0, 1.0, 0.0];
                atmosphere.moon_intensity = 0.04 * (1.0 - 1e-4 * n as f32);
            }
            let frame = state.advance(view(0.0), clouds, SETTLED_FRAMES).unwrap();
            assert!(n == 0 || frame.turns == TURNS, "frame {n}: {}", frame.turns);
        }
    }

    #[test]
    fn a_coverage_that_eases_keeps_the_turns_and_no_block_falls_far_behind() {
        let cover = |n: u32, cover: f32| {
            let mut clouds = lit_flat(n, 60.0);
            if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
                atmosphere.cloud_coverage = cover;
            }
            clouds
        };
        // The share of the pixels that march, and the farthest that a block's coverage stands from the
        // sky's, while the coverage falls by `step` in each frame and then stands.
        let ease = |step: f32| {
            let mut state = CloudHistoryState::default();
            for n in 0..200 {
                state.advance(view(0.0), cover(n, 0.4), SETTLED_FRAMES);
            }
            let mut blocks = [0.4_f32; TURNS as usize];
            let (mut most, mut marched) = (0.0_f32, 0.0);
            for n in 0..200_u32 {
                let now = 0.4 - step * (n + 1).min(100) as f32;
                let frame = state
                    .advance(view(0.0), cover(200 + n, now), SETTLED_FRAMES)
                    .unwrap();
                for (block, held) in blocks.iter_mut().enumerate() {
                    if block as u32 % frame.turns == frame.turn {
                        *held += (now - *held) * frame.share;
                    }
                    // The first rounds still hold the long average from before the coverage moved.
                    if n >= 40 {
                        most = most.max((*held - now).abs());
                    }
                }
                marched += if n < 100 {
                    1.0 / frame.turns as f32
                } else {
                    0.0
                };
            }
            (marched / 100.0, most)
        };
        for (step, share) in [
            (2.5e-5, 0.13),
            (1e-4, 0.27),
            (2.25e-4, 0.55),
            (4.5e-4, 1.0),
            (9e-4, 1.0),
        ] {
            let (marched, most) = ease(step);
            assert!(marched <= share, "{step}: {marched} of the pixels march");
            assert!(
                most * COVER_SHOWS <= ROUND_LIGHT.max(step * COVER_SHOWS) * 1.5,
                "{step}: a block holds {most} of the coverage before it"
            );
        }
        // A larger step brings other clouds.
        let mut state = CloudHistoryState::default();
        for n in 0..200 {
            state.advance(view(0.0), cover(n, 0.4), SETTLED_FRAMES);
        }
        let step = state.advance(view(0.0), cover(200, 0.405), SETTLED_FRAMES);
        assert_eq!(step.unwrap().pace(), (1, 1.0));
    }

    #[test]
    fn a_sky_that_stops_after_leaps_in_a_row_keeps_nothing_of_them() {
        for leaps in 1..=6 {
            let kept = kept_after(leaps + 40, |c, n| {
                c.layers[0].base += 400.0 * n.min(leaps as f32);
            });
            let stop = leaps as usize - 1;
            let old = kept[stop..stop + 2].iter().product::<f32>();
            assert_eq!(old, 0.0, "{leaps} leaps");
            assert!(
                kept[stop + 2..].iter().all(|&kept| kept > 0.0),
                "{leaps} leaps"
            );
        }
    }

    #[test]
    fn a_camera_cut_and_a_dark_light_do_not_start_the_clouds_again() {
        let mut state = CloudHistoryState::default();
        for n in 0..200 {
            state.advance(view(0.0), lit(n, 20.0), SETTLED_FRAMES);
        }
        let cut = state.advance(view(0.8), lit(200, 20.0), SETTLED_FRAMES);
        assert_eq!(cut.unwrap().turns, TURNS);
        // A moon that gives no light may take any place.
        let dark = |n, at| {
            let mut clouds = lit(n, 20.0);
            if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
                atmosphere.moon_position = at;
                atmosphere.moon_intensity = 0.0;
            }
            clouds
        };
        for n in 0..200 {
            state.advance(view(0.8), dark(201 + n, [0.0, 1.0, 0.0]), SETTLED_FRAMES);
        }
        let moved = state.advance(view(0.8), dark(401, [1.0, 0.0, 0.0]), SETTLED_FRAMES);
        assert_eq!(moved.unwrap().turns, TURNS);
    }

    #[test]
    fn a_wind_offset_carries_the_history_without_restarting_it() {
        // The clock carries the pattern on by its wind offset, and the camera stands still over the
        // clouds. The view must march in turns throughout.
        let place = [0.0, 5.0, 0.0];
        let mut state = CloudHistoryState::default();
        let mut time = 0.0_f32;
        let mut offset = 0.0_f32;
        for frame in 0..600 {
            let source = layered_with(place, time, 0.0, offset);
            let advance = state.advance(view(0.0), source, SETTLED_FRAMES).unwrap();
            assert!(frame == 0 || advance.turns > 1, "frame {frame} restarted");
            time += 1.5;
            offset += 12.0 * 0.025;
        }
    }

    #[test]
    fn the_cloud_passes_are_declared_again_only_for_another_history() {
        let mut clouds = CloudPasses::default();
        let mirror = |size, frame| {
            let view = ViewId::from_index(2);
            [None, Some(MirrorClouds { view, size, frame })]
        };
        assert!(clouds.set_camera(Some(CloudFrame::still(0, true))));
        assert!(!clouds.set_camera(Some(CloudFrame::still(1, false))));
        // A camera's history of another size declares its passes again, and keeps them while it stands.
        let half_history = CloudFrame {
            history: Size::Scaled(1),
            ..CloudFrame::still(1, false)
        };
        assert!(clouds.set_camera(Some(half_history)));
        assert!(!clouds.set_camera(Some(half_history)));
        assert!(clouds.set_camera(Some(CloudFrame::still(1, false))));
        let half = Size::Scaled(1);
        assert!(clouds.set_mirrors(mirror(half, None)));
        // A mirror whose turn comes keeps its passes, and one of another size does not.
        assert!(!clouds.set_mirrors(mirror(half, Some(CloudFrame::still(1, true)))));
        assert!(clouds.set_mirrors(mirror(Size::Full, Some(CloudFrame::still(1, true)))));

        assert!(clouds.histories(0).is_none(), "nothing is declared yet");
        clouds.declare(true);
        let kept = [0, 1, 2].map(|place| clouds.histories(place).is_some());
        assert_eq!(kept, [true, false, true]);
        assert_eq!(clouds.read_by(ViewId::from_index(2)), Some(TARGETS[2]));
        assert_eq!(clouds.read_by(ViewId::from_index(1)), None);
        // The settled camera marches no step, and the mirror marches the step of its parity.
        let drawn: Vec<u8> = (0..6).filter(|&step| clouds.draws(step)).collect();
        assert_eq!(drawn, [5]);
        assert!(!clouds.restarted());
        clouds.restart();
        assert!(clouds.restarted() && clouds.draws(1), "new textures march");
    }
}

/// The cloud steps of a whole scene's camera and mirrors, from the scene's settings.
#[cfg(test)]
mod scene_tests {
    use null3d_core::handle::Handle;
    use null3d_core::jobs::JobSystem;
    use null3d_core::scene::{Command, flags};

    use super::*;
    use crate::camera::Perspective;
    use crate::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
    use crate::frame::FrameBuilder;
    use crate::mirror::Mirror;
    use crate::view::{View, ViewTarget};

    /// The canvas, and a lens a quarter turn high.
    const CANVAS: (u32, u32) = (800, 400);
    const LENS: Perspective = Perspective {
        fov_degrees: 90.0,
        near: 0.1,
        far: 100.0,
        shift: [0.0; 2],
    };

    /// A mirror's cloud step marches the directions that the mirror's own frame draws, at the size of
    /// its picture, and only in the frames that draw the mirror.
    #[test]
    fn a_mirrors_cloud_step_sees_what_the_mirror_draws_when_it_draws() {
        let scale = RenderScale::FULL;
        let mut scene = SceneStorage::with_capacity(1);
        let camera = scene.reserve().unwrap();
        scene.set_position(camera, [3.0, 4.0, 5.0]).unwrap();
        // Turned a little to the side and down.
        scene
            .set_rotation(camera, [-0.149, 0.196, 0.030, 0.9687])
            .unwrap();
        let made = Command::create(camera, Handle::NONE, 1, flags::VISIBLE);
        scene.apply_commands(&[made], 1).unwrap();
        scene.update_transforms(&JobSystem::new(0));
        let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
        let settings = renderer.settings_mut();
        settings.set_camera(camera, LENS);
        settings.set_background_source(Some(Background {
            source: BackgroundSource::Sky(crate::background::Sky::default()),
            intensity: 1.0,
            blur: 0.0,
            rotation: [0.0; 3],
            sun_visibility: 1.0,
        }));
        settings.set_cloud_steps(32);
        let water = Mirror::new([0.0, 1.0, 0.0], [0.0, 1.0, 0.0]).unwrap();
        let mirror = View::mirror(water, Some(1), None).with_target(ViewTarget {
            every: 2,
            ..ViewTarget::default()
        });
        let mirror = settings.add_view(mirror).unwrap();
        let textures = settings.textures_mut();
        let place = mirror.index() as u32;
        textures
            .create_pass(place, 64, 64, null3d_gpu::drawlist::format::RGBA16_FLOAT)
            .unwrap();
        let parity = scene.parity();
        let frame = |settings: &mut SceneSettings| {
            settings.pace_views(&scene, parity, CANVAS, scale, true);
            settings.mark_shown_views();
            settings.cloud_frame(&scene, parity, CANVAS, scale, true);
            let [first, second] = settings.mirror_cloud_frames(&scene, parity, CANVAS, scale, true);
            assert_eq!(second, None);
            first
        };
        let clouds = frame(settings).expect("the mirror keeps a history");
        assert_eq!(clouds.view, mirror);
        let (to_direction, size) = clouds.frame.expect("the mirror draws").seen();
        assert_eq!(size, (400, 200), "half of the canvas");
        let drawn = settings
            .view_frame(mirror, &scene, parity, CANVAS, scale)
            .unwrap()
            .uniform;
        let apply = |m: &Mat4, v: [f32; 4]| -> [f32; 4] {
            std::array::from_fn(|row| (0..4).map(|k| m[k * 4 + row] * v[k]).sum())
        };
        for ndc in [[0.0, 0.0], [0.7, -0.4], [-0.9, -0.8]] {
            let [x, y, z, w] = apply(&to_direction, [ndc[0], ndc[1], 0.5, 1.0]);
            let eye = drawn.camera_position;
            let far = |v: f32, k: usize| eye[k] + v / w * 1e6;
            let shown = apply(&drawn.view_proj, [far(x, 0), far(y, 1), far(z, 2), 1.0]);
            for k in 0..2 {
                let at = shown[k] / shown[3];
                assert!((at - ndc[k]).abs() < 1e-3, "{ndc:?} draws at {shown:?}");
            }
        }

        // The next frame is not the mirror's turn, and the one after it goes on with its history.
        let waits = frame(settings).expect("it keeps its history while it waits");
        assert_eq!(waits.frame, None);
        let kept = settings.clouds.mirrors[0];
        settings.restart_clouds(true);
        assert_ne!(
            settings.clouds.mirrors[0], kept,
            "textures made while it waits hold nothing"
        );
        settings.clouds.mirrors[0] = kept;
        let next = frame(settings).unwrap().frame.expect("its turn");
        assert_ne!(next, clouds.frame.unwrap(), "the average goes on");

        // An orthographic camera looks one way at every pixel, so its mirror keeps no history.
        let flat = crate::camera::Orthographic {
            height: 10.0,
            width: None,
            center: [0.0; 2],
            near: 0.1,
            far: 100.0,
            shift: [0.0; 2],
        };
        settings.set_camera(camera, flat);
        assert_eq!(frame(settings), None);
    }

    /// The camera's cloud step draws the corner that the frame draws at any render scale below one,
    /// whatever size its history takes.
    #[test]
    fn the_cameras_cloud_step_sees_the_drawn_corner_at_every_history_size() {
        let mut scene = SceneStorage::with_capacity(1);
        let camera = scene.reserve().unwrap();
        scene.set_position(camera, [0.0, 5.0, 0.0]).unwrap();
        let made = Command::create(camera, Handle::NONE, 1, flags::VISIBLE);
        scene.apply_commands(&[made], 1).unwrap();
        scene.update_transforms(&JobSystem::new(0));
        let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
        let settings = renderer.settings_mut();
        settings.set_camera(camera, LENS);
        settings.set_background_source(Some(Background {
            source: BackgroundSource::Sky(crate::background::Sky::default()),
            intensity: 1.0,
            blur: 0.0,
            rotation: [0.0; 3],
            sun_visibility: 1.0,
        }));
        settings.set_cloud_steps(32);
        let parity = scene.parity();
        let step = |settings: &mut SceneSettings, scale: RenderScale| {
            settings.pace_views(&scene, parity, CANVAS, scale, true);
            settings.mark_shown_views();
            let frame = settings
                .cloud_frame(&scene, parity, CANVAS, scale, true)
                .expect("the camera keeps a history");
            let seen = settings.clouds.camera.last.expect("the frame's view").view;
            (frame.size, seen.canvas, frame.history)
        };
        // At resolution 1 the history holds the whole canvas while the step draws the render-scaled
        // corner of it, so a render scale below one never stretches the clouds from the canvas size.
        assert_eq!(settings.cloud_history_size(), Size::Full);
        assert_eq!(
            step(settings, RenderScale::from_thousandths(500)),
            ((400, 200), (800, 400), Size::Full)
        );
        settings.set_cloud_resolution(500);
        assert_eq!(settings.cloud_history_size(), Size::Scaled(1));
        assert_eq!(
            step(settings, RenderScale::from_thousandths(500)),
            ((200, 100), (200, 100), Size::Scaled(1))
        );
        settings.set_cloud_resolution(1000);
        assert_eq!(settings.cloud_history_size(), Size::Full);
        assert_eq!(
            step(settings, RenderScale::FULL),
            ((800, 400), (800, 400), Size::Full)
        );
    }

    /// A sea that mirrors a sky of layered clouds once in some frames, under a camera that a test
    /// places in each frame.
    struct Sea {
        scene: SceneStorage,
        renderer: CpuCulledRenderer,
        camera: Handle,
        /// The frames so far, and those of them in which the sky's time ran.
        frames: u32,
        drifted: u32,
        /// The sketch's time, and how long each frame takes, in seconds.
        time: f32,
        lasts: f32,
        /// The camera's own cloud step in the last frame.
        sky: Option<CloudFrame>,
    }

    /// The bases of the sea's clouds and the height of their bodies, in metres.
    const SEA_CLOUDS: (f32, f32) = (1000.0, 500.0);

    impl Sea {
        /// A sea whose mirror draws once in `every` frames.
        fn new(every: u32) -> Self {
            let mut scene = SceneStorage::with_capacity(1);
            let camera = scene.reserve().unwrap();
            // Turned a little to the side and down.
            scene
                .set_rotation(camera, [-0.149, 0.196, 0.030, 0.9687])
                .unwrap();
            let made = Command::create(camera, Handle::NONE, 1, flags::VISIBLE);
            scene.apply_commands(&[made], 1).unwrap();
            let mut renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
            let settings = renderer.settings_mut();
            settings.set_camera(camera, LENS);
            settings.set_cloud_steps(32);
            let water = Mirror::new([0.0, 1.0, 0.0], [0.0; 3]).unwrap();
            let mirror = View::mirror(water, Some(1), None).with_target(ViewTarget {
                every,
                ..ViewTarget::default()
            });
            let mirror = settings.add_view(mirror).unwrap();
            settings
                .textures_mut()
                .create_pass(
                    mirror.index() as u32,
                    64,
                    64,
                    null3d_gpu::drawlist::format::RGBA16_FLOAT,
                )
                .unwrap();
            Self {
                scene,
                renderer,
                camera,
                frames: 0,
                drifted: 0,
                time: 0.0,
                lasts: 1.0 / 60.0,
                sky: None,
            }
        }

        /// The mirror's cloud step in the next frame, with the camera at `place` in metres, or none
        /// while the mirror waits. The sky's time runs only while the sky `drifts`.
        fn frame(&mut self, place: [f32; 3], drifts: bool) -> Option<CloudFrame> {
            self.frames += 1;
            self.drifted += u32::from(drifts);
            self.scene.begin_frame(self.frames);
            self.scene.set_position(self.camera, place).unwrap();
            self.scene.update_transforms(&JobSystem::new(0));
            let mut atmosphere = crate::physical_sky::Atmosphere {
                time: self.drifted as f32 / 60.0,
                ..Default::default()
            };
            atmosphere.clouds.on = true;
            atmosphere.clouds.count = 1;
            atmosphere.clouds.wind = 0.0;
            (
                atmosphere.clouds.layers[0].base,
                atmosphere.clouds.layers[0].thickness,
            ) = SEA_CLOUDS;
            let settings = self.renderer.settings_mut();
            settings.set_background_source(Some(Background {
                source: BackgroundSource::Atmosphere(atmosphere),
                intensity: 1.0,
                blur: 0.0,
                rotation: [0.0; 3],
                sun_visibility: 1.0,
            }));
            let (parity, scale) = (self.scene.parity(), RenderScale::FULL);
            settings.pace_views(&self.scene, parity, CANVAS, scale, true);
            settings.mark_shown_views();
            self.time += self.lasts;
            settings.set_clock(self.time, self.lasts, self.frames);
            self.sky = settings.cloud_frame(&self.scene, parity, CANVAS, scale, true);
            let [mirror, _] =
                settings.mirror_cloud_frames(&self.scene, parity, CANVAS, scale, true);
            mirror.expect("the mirror keeps a history").frame
        }

        /// The mirror's cloud steps over `frames` frames of a flight that starts at `from` and moves
        /// by `step` metres in each, with the camera's place in each.
        fn fly(
            &mut self,
            from: [f32; 3],
            step: [f32; 3],
            frames: u32,
        ) -> Vec<([f32; 3], CloudFrame)> {
            (0..frames)
                .filter_map(|n| {
                    let place = std::array::from_fn(|k| from[k] + step[k] * n as f32);
                    Some((place, self.frame(place, true)?))
                })
                .collect()
        }
    }

    /// A mirror that draws once in three frames finds each cloud where its last picture showed it,
    /// under a camera that flies and climbs. The mirror's march starts at the camera's own height,
    /// so a climb lowers the clouds in the mirror's directions as it does in the sky.
    #[test]
    fn a_climb_moves_a_mirrors_clouds_to_where_its_last_picture_showed_them() {
        let mut sea = Sea::new(3);
        let seen = sea.fly([0.0, 80.0, 0.0], [0.2, 0.5, -0.4], 10);
        assert_eq!(seen.len(), 4, "one frame in three draws the mirror");
        let toward = |m: &Mat4, [x, y]: [f32; 2]| -> [f32; 3] {
            let p: [f32; 4] = std::array::from_fn(|row| {
                m[row] * x + m[4 + row] * y + m[8 + row] * 0.5 + m[12 + row]
            });
            let length = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt() * p[3].signum();
            [p[0] / length, p[1] / length, p[2] / length]
        };
        // The height near the bases that a camera under the clouds sees.
        let clouds = SEA_CLOUDS.0 + 0.2 * SEA_CLOUDS.1;
        for pair in seen.windows(2) {
            let [(before, last), (place, frame)] = pair else {
                unreachable!()
            };
            assert!(frame.pace().0 > 1, "the mirror marches in turns");
            let mut skies = 0;
            for ndc in [
                [0.0, 0.0],
                [0.7, 0.4],
                [-0.8, 0.1],
                [0.4, -0.7],
                [-0.5, 0.8],
            ] {
                let d = toward(&frame.seen().0, ndc);
                if d[1] < 0.05 {
                    continue;
                }
                skies += 1;
                let far = (clouds - place[1]) / d[1];
                let then: [f32; 3] = std::array::from_fn(|k| place[k] + d[k] * far - before[k]);
                let length = (then[0] * then[0] + then[1] * then[1] + then[2] * then[2]).sqrt();
                let found = toward(&last.seen().0, frame.found(d));
                for k in 0..3 {
                    let expected = then[k] / length;
                    assert!(
                        (found[k] - expected).abs() < 1e-5,
                        "{ndc:?} at {place:?}: {found:?}, not {then:?} / {length}"
                    );
                }
            }
            assert!(skies > 2, "the mirror shows the sky at {skies} points");
        }
    }

    /// The clouds cross three frames' pixels between two pictures of a mirror that draws once in
    /// three frames, so the mirror bounds its rounds and finds its cuts by those, and not by the
    /// pixels of one frame.
    #[test]
    fn a_mirror_counts_the_pixels_that_clouds_cross_between_its_own_pictures() {
        // The turns of the first picture of a flight at `step` metres a frame, after a slow second.
        let turns = |every: u32, step: f32| {
            let mut sea = Sea::new(every);
            sea.fly([0.0, 80.0, 0.0], [step / 10.0, 0.0, 0.0], 60);
            let flight = sea.fly([step * 6.0, 80.0, 0.0], [step, 0.0, 0.0], every + 1);
            flight.last().unwrap().1.pace().0
        };
        let most = turns(1, 0.1);
        let (mut shorter, mut cut) = (false, false);
        for step in [0.5, 1.0, 2.0, 4.0, 8.0, 16.0, 32.0, 64.0, 128.0] {
            let (one, third) = (turns(1, step), turns(3, step));
            assert_eq!(third, turns(1, step * 3.0), "at {step} m a frame");
            shorter |= third > 1 && third < most && one == most;
            cut |= third == 1 && one > 1;
        }
        assert!(
            shorter,
            "no round grew shorter for the frames that the mirror waits"
        );
        assert!(
            cut,
            "no step was too long for the frames that the mirror waits"
        );
    }

    /// The sky and a mirror that draws in every frame or once in three take as many turns in slow frames
    /// as in fast ones: a slow march would otherwise ask for a shorter round and stay slow.
    #[test]
    fn slow_frames_take_no_turns_from_the_sky_or_a_mirror() {
        for (every, speed) in [(1, 20.0), (1, 60.0), (3, 20.0)] {
            let turns = |lasts: f32| {
                let mut sea = Sea::new(every);
                sea.lasts = lasts;
                let flight = sea.fly([0.0, 80.0, 0.0], [speed * lasts, 0.0, 0.0], 70);
                let sky = sea.sky.expect("the camera keeps a history");
                [sky.pace().0, flight.last().unwrap().1.pace().0]
            };
            let fast = turns(1.0 / 60.0);
            assert!(fast.iter().all(|&n| n > 1), "{fast:?}");
            for lasts in [1.0 / 30.0, 0.15] {
                let slow = turns(lasts);
                assert_eq!(
                    slow, fast,
                    "{speed} m/s, once in {every}, {lasts} s a frame"
                );
            }
        }
    }

    /// The first picture of a mirror after a cut holds nothing of the sky before it, though the
    /// camera cut while the mirror waited for its turn, and though the sky's time stands.
    #[test]
    fn a_cut_leaves_nothing_of_the_old_sky_in_a_mirror() {
        for drifts in [true, false] {
            for away in [0.7e3, 5.0e3] {
                let mut sea = Sea::new(3);
                let place = |n: u32| [n as f32 * 0.3, 80.0, 0.0];
                let mut drawn = 0;
                for n in 0..62 {
                    drawn = if sea.frame(place(n), drifts).is_some() {
                        n
                    } else {
                        drawn
                    };
                }
                assert!(drawn > 57 && drawn < 61, "the mirror waits at the cut");
                let after = |n: u32| {
                    let [x, y, z] = place(n);
                    [x + away, y, z]
                };
                assert!(
                    sea.frame(after(62), drifts).is_none(),
                    "the mirror waits still"
                );
                let sky = sea.sky.expect("the camera keeps a history").pace();
                assert_eq!(sky, (1, 1.0), "the sky, {away} m, drifts: {drifts}");
                let first = sea.frame(after(63), drifts).expect("the mirror's turn");
                assert_eq!(first.pace(), (1, 1.0), "{away} m, drifts: {drifts}");
                assert!(first.marches);
            }
        }
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use super::*;
    use crate::frame_graph::test_graph::{frame_graph, pass_names, steps};
    use crate::frame_graph::{FrameGraph, Role};
    use crate::graph::Surface;
    use crate::output::Antialias;
    use crate::view::{View, ViewTarget};

    #[test]
    fn the_cloud_step_marches_into_one_history_before_the_camera_draws_until_it_settles() {
        let mut list = DrawList::with_capacity(8192);
        for gpu_culling in [true, false] {
            let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, gpu_culling, false);
            let without = pass_names(&mut frames, &mut list);
            let textures = frames.graph().plan().unwrap().textures().len();

            frames.set_clouds(Some(CloudFrame::still(1, true)));
            let names = pass_names(&mut frames, &mut list);
            let place = |name: &str| {
                names
                    .iter()
                    .position(|n| n == name)
                    .unwrap_or_else(|| panic!("{name} in {names:?}"))
            };
            for pass in PASSES[0] {
                assert!(place(pass) < place("Opaque"), "{names:?}");
            }
            // Both histories stay from frame to frame, and only the frame's own step draws.
            let plan = frames.graph().plan().unwrap();
            assert_eq!(plan.textures().len(), textures + 2);
            assert!(frames.draws(Role::Clouds(1)) && !frames.draws(Role::Clouds(0)));
            let steps = frames.cloud_steps()[0];
            let histories = steps.histories.expect("the step names both histories");
            assert_ne!(histories[0], histories[1]);
            // New histories hold nothing, so the frame that makes them starts the average.
            let mut first = CloudFrame::still(1, true);
            first.restart();
            assert!(frames.clouds_restarted() && steps.textures_made);
            assert_eq!(steps.frame, Some(first));
            frames.set_clouds(Some(CloudFrame::still(1, true)));
            assert_eq!(pass_names(&mut frames, &mut list), names);
            assert!(!frames.clouds_restarted());
            assert_eq!(
                frames.cloud_steps()[0].frame,
                Some(CloudFrame::still(1, true))
            );

            // A settled history keeps both textures and draws from the last one, with no step.
            frames.set_clouds(Some(CloudFrame::still(1, false)));
            assert_eq!(pass_names(&mut frames, &mut list), names);
            assert!(!frames.draws(Role::Clouds(0)) && !frames.draws(Role::Clouds(1)));

            frames.set_clouds(None);
            assert_eq!(pass_names(&mut frames, &mut list), without);
            assert_eq!(frames.graph().plan().unwrap().textures().len(), textures);
            assert_eq!(frames.cloud_steps()[0].histories, None);
        }
    }

    #[test]
    fn a_mirror_steps_its_clouds_before_it_draws_at_the_size_of_its_picture() {
        let mut list = DrawList::with_capacity(8192);
        for gpu_culling in [true, false] {
            let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, gpu_culling, false);
            let floor = crate::mirror::Mirror::new([0.0, 1.0, 0.0], [0.0; 3]).unwrap();
            let mut mirror = View::mirror(floor, Some(1), None).with_target(ViewTarget {
                shown: true,
                ..ViewTarget::default()
            });
            mirror.follow_camera(1, 1);
            let view = ViewId::from_index(1);
            let size = mirror.target().graph_size();
            let clouds = |marches| {
                let frame = Some(CloudFrame::still(1, marches));
                [Some(MirrorClouds { view, size, frame }), None]
            };
            let mut draw = |frames: &mut FrameGraph, mirrors| {
                frames.set_clouds(Some(CloudFrame::still(0, true)));
                frames.set_mirror_clouds(mirrors);
                frames.sync(&[View::default(), mirror]);
                frames
                    .prepare(&mut list, (320, 180), RenderScale::FULL)
                    .unwrap();
                let names: Vec<String> = steps(frames).into_iter().flatten().collect();
                names
            };
            let names = draw(&mut frames, clouds(true));
            let place = |name: &str| {
                (names.iter().position(|n| n == name))
                    .unwrap_or_else(|| panic!("{name} in {names:?}"))
            };
            let opaque = names
                .iter()
                .find(|n| n.contains("1") && n.contains("paque"));
            let opaque = place(opaque.expect("the mirror's opaque pass"));
            for pass in PASSES[1] {
                assert!(place(pass) < opaque, "{names:?}");
            }
            assert_eq!(
                frames.cloud_views(),
                [Some(ViewId::CAMERA), Some(view), None]
            );
            let steps = frames.cloud_steps();
            assert_eq!(
                steps[1].canvas,
                (160, 90),
                "the mirror's picture is half the canvas"
            );
            assert!(steps[1].histories.is_some() && steps[2].histories.is_none());
            assert_ne!(steps[0].histories, steps[1].histories);
            let plan = frames.graph().plan().unwrap();
            for name in TARGETS[1] {
                let history = plan.texture_of(frames.graph().find_resource(name).unwrap());
                let Some(Surface::Texture(index)) = history else {
                    panic!("{name} is a texture")
                };
                assert_eq!(plan.textures()[usize::from(index)].size, size);
            }
            // The camera writes its first history, and the mirror its second.
            let drawn = |frames: &FrameGraph| [0, 1, 2, 3].map(|at| frames.draws(Role::Clouds(at)));
            assert_eq!(drawn(&frames), [true, false, false, true]);

            // A mirror that waits for its turn takes no step, and the plan stays as it was.
            let mut waits = clouds(true);
            waits[0].as_mut().unwrap().frame = None;
            frames.set_mirror_clouds(waits);
            assert!(frames.is_declared(), "its passes stay as they are");
            assert_eq!(draw(&mut frames, waits), names);
            assert!(!frames.clouds_restarted(), "nothing was made again");
            assert_eq!(drawn(&frames), [true, false, false, false]);
        }
    }

    #[test]
    fn the_8_bit_path_keeps_the_cloud_histories_as_hdr_color_does() {
        let mut list = DrawList::with_capacity(8192);
        for gpu_culling in [true, false] {
            let names = |scene_color, list: &mut DrawList| {
                let mut frames = frame_graph(scene_color, Antialias::Msaa, gpu_culling, false);
                let without = pass_names(&mut frames, list);
                frames.set_clouds(Some(CloudFrame::still(0, true)));
                assert!(frames.clouds_on());
                let with = pass_names(&mut frames, list);
                assert_ne!(with, without);
                with.into_iter()
                    .filter(|name| PASSES[0].contains(&name.as_str()))
                    .collect::<Vec<_>>()
            };
            let hdr = names(format::RGBA16_FLOAT, &mut list);
            assert!(!hdr.is_empty());
            assert_eq!(names(format::CANVAS, &mut list), hdr);
        }
    }
}
