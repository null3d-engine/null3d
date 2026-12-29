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
//! projection, and reads the history there. A camera that moves without turning sees the same
//! clouds in the same pixels. One that turns reads the history at the place the clouds moved to.
//! Clouds that drift, as they do while a sketch moves the sky's time, moved across the sky since
//! the last frame, so the step first takes their drift back along the flat layer's place.
//!
//! [`CloudHistoryState`] decides how much of the history each frame keeps. A frame that changes
//! nothing adds its march at the share of one frame in all those blended so far, so the history
//! holds their plain average. After 64 frames the history holds what the march converges on, and
//! the step stops: the frame draws from the history alone, and its draw list matches the frame
//! before, which lets still-camera accumulation start and the thread that draws rest. A frame that
//! turns the camera keeps a share of at least a quarter for its own march, so the history follows
//! within a few frames and shows no trail. The share then falls again once the turn stops. New
//! clouds after a steady history start it again, since the old clouds would linger at any share;
//! clouds that change in every frame keep a few frames, as a turn does. A leap in one
//! frame, of the sun or the moon as another hour of the day moves it, or of the clouds as another
//! weather sets them, also starts the history again, even while the clouds drift: that frame marches
//! every pixel, so it holds a whole picture of the new sky.
//!
//! Drifting clouds are the same clouds, moved, and they never settle. A still view under them
//! marches one block of pixels in sixteen in each frame, and the other pixels keep their history,
//! moved with the drift, so sixteen frames march every pixel once at a sixteenth of the cost. Each
//! pixel's history then averages up to 16 of its marches. A drift too fast for that, more than a
//! pixel in a frame, marches every pixel and keeps a few frames, as a turn does, and a jump of the
//! sky's time counts as new clouds.
//!
//! The step writes one of two histories, the kept targets of the frame graph, and reads the other.
//! Its pipelines, its uniform block and the bind groups of the histories belong to the background
//! pass, which draws the clouds that the step leaves.

use null3d_gpu::drawlist::{
    DrawList, Op, address, buffer_usage as usage, compare, filter, format, layout as bind_layout,
    resource_kind, state_flags, template,
};

use crate::background::{Background, BackgroundSource};
use crate::bloom::bytes_of;
use crate::camera::{Mat4, invert};
use crate::cloud_layers::leaps;
use crate::frame::{RecordError, UploadArena};
use crate::physical_sky::table_hold;
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};

/// The format of the histories: the clouds' light, premultiplied by their opacity, then the share
/// of the light behind them that they let through. The draw applies the intensity, the exposure and
/// the fog, and adds the glow of a sun or a moon behind the clouds.
pub(crate) const FORMAT: u32 = format::RGBA16_FLOAT;

/// The frames that a history averages before the step stops.
pub(crate) const SETTLED_FRAMES: u32 = 64;

/// The most frames that a history averages while the clouds change, and the most marches of each
/// pixel that it averages while the camera turns.
pub(crate) const MOVING_FRAMES: u32 = 4;

/// The most marches of each pixel that a history averages while the camera flies past clouds at real
/// heights. The history follows one height of the clouds, so those above and below it blur a little
/// more with each march that it keeps.
const FLYING_FRAMES: u32 = 2;

/// The most marches of each pixel that a history averages while a still view's clouds drift.
pub(crate) const DRIFTING_FRAMES: u32 = 16;

/// The frames that march every pixel once while the clouds drift or the camera moves, as
/// `cloud_volume.wgsl` takes its blocks in turn (`CLOUD_TURNS`). A frame also marches each pixel that
/// the last frame did not see.
const TURNS: u32 = 16;

/// The most pixels that drifting clouds, or clouds that the camera flies past, may cross in a frame
/// while the view marches its pixels in turns. The drift's correction carries each pixel's history to where the clouds moved, so a
/// faster wind or a longer frame keeps the turns instead of marching every pixel.
const DRIFT_PIXELS: f32 = 40.0;

/// The most pixels that a change of the sky's time may move the clouds in a frame and still count
/// as their drift. A larger change, such as a sketch that sets another time, brings new clouds.
const JUMP_PIXELS: f32 = 80.0;

/// The most degrees that the sun or the moon may turn in a frame and still light the same clouds. A
/// longer step, such as a sketch that sets another hour, starts the history again, since drifting
/// clouds would otherwise show the old light and lose it block by block. A day that runs in half a
/// minute stays under it even at ten frames a second.
const LIGHT_JUMP_DEGREES: f32 = 3.0;

/// The most that one value of the clouds may change in a frame and still leave the same clouds, as
/// a share of its full step. A setting that a hand drags, or a weather that comes in over a second
/// or more, stays under it.
const CLOUD_LEAP: f32 = 0.1;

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

/// The farthest that a camera moves between two frames, in kilometres, for the clouds to keep a
/// share of their history, as a turn does: a longer jump starts it again.
const PLACE_STEP: f32 = 1.0;

/// What the clouds' light depends on apart from the camera's direction: the background without its
/// intensity, which the draw applies, the march's step count, the height of the physical sky's
/// tables, which light the clouds as the camera's height sees them, and the camera's place in
/// kilometres, for clouds at real heights, which a camera passes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct CloudSource {
    background: Background,
    steps: u32,
    sky_height: Option<f32>,
    place: [f32; 3],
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

    /// How far the clouds moved from these clouds to `next` along the place's x and z, when `next`
    /// differs from them only by the sky's time, as drifting clouds do, or by a short step of the
    /// camera's place and of the sky's tables, as a camera that flies makes. The place is `d.xz / d.y`,
    /// so the two numbers are the direction's shift for each unit of the view's height. The flat
    /// keys' field moves by the drift at every height of its slab, which moves the clouds along the
    /// place by the drift over the plane's distance: exactly at the flat layer's plane, in the
    /// middle of the slab, and a little more or less at its floor and its ceiling. A layered sky's
    /// clouds move with the wind at their own heights, so the drift follows the layer that hides
    /// most of the sky, measured from the camera's height, and a camera that flies one way moves them
    /// the other way. `None` for clouds that did not move, and for any other change.
    fn drift_to(&self, next: &Self) -> Option<[f32; 2]> {
        let from = self.background.cloud_clock()?;
        let to = next.background.cloud_clock()?;
        let offset = |background: &Background| match background.source {
            BackgroundSource::Atmosphere(atmosphere) => atmosphere.clouds.wind_offset,
            _ => 0.0,
        };
        let previous_offset = offset(&self.background);
        let next_offset = offset(&next.background);
        let mut moved = Self {
            background: self.background.at_time(to.time),
            ..*next
        };
        if let BackgroundSource::Atmosphere(atmosphere) = &mut moved.background.source {
            atmosphere.clouds.wind_offset = next_offset;
        }
        let flown = self.place != next.place;
        let still = from.time == to.time && previous_offset == next_offset && !flown;
        if still || moved != *next || self.steps != next.steps || !self.near(next) {
            return None;
        }
        if let BackgroundSource::Atmosphere(atmosphere) = next.background.source
            && atmosphere.clouds.on
        {
            let layer = atmosphere.clouds.drawn().iter().max_by(|a, b| {
                let weight = |l: &crate::cloud_layers::CloudLayer| {
                    l.coverage * l.density * l.thickness.max(1.0)
                };
                weight(a).total_cmp(&weight(b))
            })?;
            let middle = f64::from((layer.base + layer.thickness * 0.5).max(1.0)) * 1e-3;
            let height = middle - f64::from(next.place[1]);
            if height.abs() < 1e-3 {
                return None;
            }
            let faster = 1.0 + middle.clamp(0.0, 10.0) / 10.0;
            let travel = f64::from(atmosphere.clouds.wind) * f64::from(to.time - from.time)
                + f64::from(next_offset - previous_offset);
            let heading = f64::from(atmosphere.clouds.wind_direction).to_radians();
            let shift = -travel * 1e-3 * faster / height;
            let flight = |k: usize| f64::from(next.place[k] - self.place[k]) / height;
            return Some([
                (heading.sin() * shift + flight(0)) as f32,
                (-heading.cos() * shift + flight(2)) as f32,
            ]);
        }
        let elevation = 1.0 + (0.1 - 1.0) * to.elevation;
        let drift = (to.time - from.time) * to.speed * DRIFT_TEXELS;
        let flat = drift * elevation / (to.scale * PATTERN_TEXELS).max(f32::MIN_POSITIVE);
        Some([flat, flat])
    }

    /// True while the physical sky draws its own layered clouds, which can lie under the camera.
    fn layered(&self) -> bool {
        matches!(self.background.source, BackgroundSource::Atmosphere(atmosphere) if atmosphere.clouds.on)
    }

    /// True while the clouds' shapes change apart from their drift, which the history cannot
    /// reproject: the boil raises the field and the tower clock grows the towers.
    fn evolves(&self) -> bool {
        match self.background.source {
            BackgroundSource::Atmosphere(atmosphere) if atmosphere.clouds.on => {
                atmosphere.clouds.boil > 0.0 || atmosphere.clouds.growth > 0.0
            }
            _ => false,
        }
    }

    /// True when `next` differs too much from these clouds for their history to stand for it: the
    /// sun or the moon, shining over both, turned far, or the clouds themselves changed much.
    fn leaps_to(&self, next: &Self) -> bool {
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
        let most = LIGHT_JUMP_DEGREES.to_radians().cos();
        let jumped = |from: [f32; 3], to: [f32; 3], shines: bool| {
            let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
            shines && dot(from, to) < most * (dot(from, from) * dot(to, to)).sqrt()
        };
        cloud_leap
            || jumped(
                from.sun_position,
                to.sun_position,
                from.sun_intensity > 0.0 && to.sun_intensity > 0.0,
            )
            || jumped(
                from.moon_position,
                to.moon_position,
                from.moon_intensity > 0.0 && to.moon_intensity > 0.0,
            )
    }

    /// True when the camera and the sky's tables of `next` stand no more than a short step from
    /// where these clouds had them.
    fn near(&self, next: &Self) -> bool {
        let heights = match (self.sky_height, next.sky_height) {
            (Some(from), Some(to)) => (to - from).abs() <= 2.0 * table_hold(from.max(to)),
            (from, to) => from == to,
        };
        let moved: f32 = (0..3)
            .map(|k| (next.place[k] - self.place[k]).powi(2))
            .sum();
        heights && moved <= PLACE_STEP * PLACE_STEP
    }

    /// True when `next` differs from these clouds only by a short step of the physical sky's
    /// tables, as a camera that climbs or descends makes, or of the camera's place: their light
    /// changes as little as a turn changes the clouds that a pixel sees.
    fn stepped_to(&self, next: &Self) -> bool {
        self != next
            && self.near(next)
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
    /// The corner of the canvas that the frame draws, in pixels.
    pub(crate) size: (u32, u32),
    /// The canvas, in pixels, which the histories match.
    pub(crate) canvas: (u32, u32),
}

/// The points across each side of the view at which [`CloudView::drift_pixels`] measures the drift.
const DRIFT_SAMPLES: u16 = 5;

impl CloudView {
    /// The most pixels of the drawn corner that clouds cross for a step of `drift` along the
    /// place's x and z: the most among a grid of points over the view, including at the zenith when
    /// the view holds it, where the clouds overhead cross the most pixels. A layered sky's clouds
    /// can lie under the camera, so its rays below the horizon count too; the flat keys' slab
    /// cannot, and a ray that sees no cloud crosses nothing. `to_direction` is the inverse of the
    /// view's matrix.
    fn drift_pixels(&self, to_direction: &Mat4, drift: [f32; 2], below: bool) -> f32 {
        let half = [self.size.0 as f32 * 0.5, self.size.1 as f32 * 0.5];
        let pixel = |d: [f32; 3]| {
            let clip = apply(&self.view_proj, [d[0], d[1], d[2], 0.0]);
            (clip[3] > 0.0).then(|| [clip[0] / clip[3] * half[0], clip[1] / clip[3] * half[1]])
        };
        let crossed = |d: [f32; 3]| {
            if !below && d[1] <= 0.0 {
                return 0.0;
            }
            let then = [d[0] + drift[0] * d[1], d[1], d[2] + drift[1] * d[1]];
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
        if pixel([0.0, 1.0, 0.0]).is_some_and(|at| at[0].abs() <= half[0] && at[1].abs() <= half[1])
        {
            most = most.max(crossed([0.0, 1.0, 0.0]));
        }
        most
    }
}

/// The column-major matrix `m` applied to `v`.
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
    /// How far the clouds drifted since the last frame along the place's x and z, for each unit of
    /// the view's height.
    drift: [f32; 2],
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
    pub(crate) reference: bool,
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
            drift: [0.0; 2],
            sequence: 1,
            turns: 1,
            turn: 0,
            steps: 1,
            parity,
            marches,
            reference: false,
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
    /// The frames that the step marched.
    steps: u32,
    /// The history that the last march wrote.
    parity: u8,
}

impl CloudHistoryState {
    /// The step of a frame that sees the clouds of `source` through `view`, or `None` for a view
    /// whose matrix has no inverse. A still view averages `settled` frames, then stops marching.
    /// Call it once per recorded frame.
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
        // The histories are as large as the canvas, so a new canvas makes them again, empty.
        let reset = self.frames == 0 || last.is_none_or(|last| last.view.canvas != view.canvas);
        let changed = last.is_some_and(|last| last != seen);
        let drift = last
            .and_then(|last| last.source.drift_to(&source))
            .map(|drift| {
                (
                    drift,
                    view.drift_pixels(&to_direction, drift, source.layered()),
                )
            })
            .filter(|&(_, pixels)| pixels <= JUMP_PIXELS);
        let new_clouds = drift.is_none()
            && last.is_some_and(|last| last.source != source && !last.source.stepped_to(&source));
        // New clouds after clouds that held still: the history holds the old clouds, and kept at
        // any share they would linger in the settled picture. Clouds that change in most frames,
        // as a dragged setting does, keep a few frames, as a turn does, and so do clouds that a
        // climbing camera's tables light a step apart.
        let renewed = new_clouds && self.frames > MOVING_FRAMES && self.held > MOVING_FRAMES;
        self.held = if new_clouds { 0 } else { self.held + 1 };
        // A leap starts the history again however few frames it holds. A sky that leaps in every
        // frame starts it once, then keeps a few frames, as a turn does, and starts it again as it
        // comes to rest, so nothing of the skies on the way stays in the picture.
        let leaps = last.is_some_and(|last| last.source.leaps_to(&source));
        let leapt = if leaps {
            self.leaps == 0
        } else {
            self.leaps > 1
        };
        self.leaps = if leaps { self.leaps + 1 } else { 0 };
        // A camera that turns or flies marches in turns as a still one does: a frame finds the rest
        // of its pixels in the history, and marches those that the last frame did not see.
        let turned = last.is_some_and(|last| last.view != view);
        let flown = last.is_some_and(|last| last.source.place != source.place);
        let in_turns = !leapt
            && !reset
            && !view.orthographic
            && last.is_some_and(|last| !last.view.orthographic)
            && match drift {
                Some((_, pixels)) => pixels <= DRIFT_PIXELS,
                None => turned && !new_clouds,
            };
        let evolving = source.evolves();
        if !in_turns {
            self.turn = 0;
        }
        let marches = if reset || renewed || leapt || (changed && view.orthographic) {
            // An orthographic camera that turns looks a new way at every pixel, and no pixel's
            // history holds that direction.
            self.frames = 1;
            true
        } else if in_turns {
            // Each round of turns adds one march to every pixel's history. Clouds that also evolve
            // keep fewer frames, since the history cannot reproject their shape change.
            if self.turn == 0 {
                let most = if flown {
                    FLYING_FRAMES
                } else if evolving || turned {
                    MOVING_FRAMES
                } else {
                    DRIFTING_FRAMES
                };
                self.frames = (self.frames + 1).min(most);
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
            self.turn = (self.turn + 1) % TURNS;
        }
        let last = last.map_or(view, |last| last.view);
        Some(CloudFrame {
            to_direction,
            last_view_proj: last.view_proj,
            size: view.size,
            last_size: last.size,
            share: 1.0 / self.frames as f32,
            orthographic: view.orthographic,
            drift: drift.map_or([0.0; 2], |(drift, _)| drift),
            sequence: self.sequence,
            turns: if in_turns { TURNS } else { 1 },
            turn,
            steps: self.steps,
            parity: self.parity,
            marches,
            reference: false,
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
            last: [last_width, last_height, frame.drift[0], frame.drift[1]],
            blend: [
                frame.share,
                if frame.orthographic { 1.0 } else { 0.0 },
                if frame.reference { 1.0 } else { 0.0 },
                0.0,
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

/// The ids of the step's GPU objects.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct CloudHistoryIds {
    /// The uniform buffer of the step's block.
    pub(crate) buffer: u32,
    /// The linear sampler that the step reads the last history with.
    pub(crate) sampler: u32,
    /// The bind group of each history, at this id and the next.
    pub(crate) first_group: u32,
}

/// The step's pipeline, block and bind groups, and whether this frame draws with them.
#[derive(Debug)]
pub(crate) struct CloudHistory {
    ids: CloudHistoryIds,
    /// The step's pipeline for the frame's sky, or 0 while none is wanted.
    pipeline: u32,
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
            created: false,
            written: None,
            bound: None,
            frame: None,
        }
    }

    /// Asks `pipelines` for the step's pipeline of the sky that `cloud` draws, the template of the
    /// sky's cloud draw, or for none with 0.
    pub(crate) fn request_pipeline(&mut self, pipelines: &mut PipelineCache, cloud: u32) {
        let template = match cloud {
            template::BACKGROUND_CLOUDS => template::CLOUD_MARCH,
            template::BACKGROUND_CLOUDS_ATMOSPHERE => template::CLOUD_MARCH_ATMOSPHERE,
            template::BACKGROUND_CLOUD_LAYERS => template::CLOUD_MARCH_LAYERS,
            _ => 0,
        };
        self.pipeline = if template == 0 {
            0
        } else {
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
        };
    }

    /// Makes what the frame's step binds, when `steps` has a frame, its pipeline is built and the
    /// frame graph names the histories: the buffer and the sampler when the GPU lacks them, the
    /// block when it changed, and the histories' groups when their textures changed or were made
    /// again. Without them the frame draws the clouds as other views do.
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
        let (Some(frame), Some(histories)) = (frame, histories) else {
            return Ok(());
        };
        if self.pipeline == 0 || !pipelines.built(self.pipeline, built) {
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
        if textures_made || self.bound != Some(histories) {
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

    /// Records the step's draw into the history of the frame's parity: its pipeline, the camera's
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
        list.push(Op::SetPipeline, &[self.pipeline])?;
        crate::frame::bind_frame_group(list, frame_group, offsets)?;
        list.push(Op::SetBindGroup, &[1, cloud_group, 0])?;
        let read = self.ids.first_group + u32::from(frame.parity ^ 1);
        list.push(Op::SetBindGroup, &[2, read, 0])?;
        list.push(Op::Draw, &[3, 1, 0, 0])?;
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
            view.drift_pixels(&to_direction, [0.01, 0.01], true) > 0.0,
            "a deck below the camera crosses pixels as the place drifts"
        );
        assert_eq!(
            view.drift_pixels(&to_direction, [0.01, 0.01], false),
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
    fn a_turn_keeps_a_quarter_for_the_frame_and_new_clouds_start_again() {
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
            assert_eq!(frame.share, 1.0 / MOVING_FRAMES as f32, "turn {turn}");
        }
        let still = state
            .advance(view(0.05), source(0.4), SETTLED_FRAMES)
            .unwrap();
        assert_eq!(still.share, 1.0 / (MOVING_FRAMES + 1) as f32);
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

    #[test]
    fn a_camera_that_moves_through_layered_clouds_keeps_a_share_and_a_jump_starts_again() {
        let at = |x: f32| source(0.4).at([x, 2.0, 0.0]);
        let mut state = CloudHistoryState::default();
        for _ in 0..SETTLED_FRAMES + 2 {
            state.advance(view(0.0), at(0.0), SETTLED_FRAMES);
        }
        // A camera that flies a few metres each frame keeps a share, as a turn does.
        let mut x = 0.0;
        for _ in 0..5 {
            x += 0.005;
            let frame = state.advance(view(0.0), at(x), SETTLED_FRAMES).unwrap();
            assert!(frame.marches);
            assert_eq!(frame.share, 1.0 / FLYING_FRAMES as f32, "at {x} km");
        }
        for _ in 0..SETTLED_FRAMES {
            state.advance(view(0.0), at(x), SETTLED_FRAMES);
        }
        let jumped = state
            .advance(view(0.0), at(x + 5.0), SETTLED_FRAMES)
            .unwrap();
        assert_eq!(
            jumped.share, 1.0,
            "a jump of kilometres starts the history again"
        );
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
            .drift_to(&drifted(0.4, 0.5, 1.0))
            .expect("a new time alone is a drift");
        let elevation = 1.0 + (0.1 - 1.0) * sky.cloud_elevation;
        let expected =
            0.5 * sky.cloud_speed * DRIFT_TEXELS * elevation / (sky.cloud_scale * PATTERN_TEXELS);
        assert!(
            (drift[0] - expected).abs() <= expected * 1e-5
                && (drift[1] - expected).abs() <= expected * 1e-5,
            "{drift:?} {expected}"
        );
        assert_eq!(
            drifted(0.4, 0.5, 1.0).drift_to(&source(0.4)),
            Some([-drift[0], -drift[1]]),
            "a time that runs back drifts the other way"
        );
        assert_eq!(source(0.4).drift_to(&source(0.4)), None);
        assert_eq!(
            source(0.4).drift_to(&drifted(0.5, 0.5, 1.0)),
            None,
            "new coverage is no drift"
        );
    }

    #[test]
    fn layered_clouds_drift_with_the_wind_from_the_cameras_height() {
        // The layer's middle stands at 1.55 km, in a 10 m/s wind toward +X. The place is the
        // direction's shift for each unit of the view's height, so a camera at the ground sees a
        // negative x shift, and a camera 3 km up, above the deck, sees it turn positive.
        let speed = 10.0 * 1e-3 * (1.0 + 1.55 / 10.0);
        let drift = layered([0.0, 0.0, 0.0], 0.0)
            .drift_to(&layered([0.0, 0.0, 0.0], 1.0))
            .expect("a new time alone is a drift");
        let expected = -(speed / 1.55);
        assert!(
            (drift[0] - expected).abs() <= expected.abs() * 1e-5,
            "{drift:?} {expected}"
        );
        assert!(
            drift[1].abs() < 1e-7,
            "a wind toward +X moves the place along x alone"
        );
        let above = layered([0.0, 3.0, 0.0], 0.0)
            .drift_to(&layered([0.0, 3.0, 0.0], 1.0))
            .expect("a new time alone is a drift");
        let expected = -(speed / (1.55 - 3.0));
        assert!(
            (above[0] - expected).abs() <= expected.abs() * 1e-5,
            "{above:?} {expected}"
        );
        assert_eq!(
            layered([0.0, 0.0, 0.0], 0.0).drift_to(&layered([0.0, 0.0, 0.0], 0.0)),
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
    fn a_still_view_marches_drifting_clouds_in_turns() {
        let mut state = settled(source(0.4));
        let mut sequences = Vec::new();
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
        }
        // Each pixel marches once in each round of turns, with the next start of its sequence.
        for round in sequences.chunks(TURNS as usize) {
            assert!(round.iter().all(|&sequence| sequence == round[0]));
        }
        assert!(sequences.windows(2).all(|pair| pair[1] - pair[0] <= 1));
        // The clouds stop: the view marches every pixel until the history settles again.
        let time = (3 * TURNS) as f32 / 60.0;
        let held = state
            .advance(view(0.0), drifted(0.4, time, 1.0), SETTLED_FRAMES)
            .unwrap();
        assert_eq!((held.turns, held.turn), (1, 0));
        assert_eq!(held.share, 1.0 / (DRIFTING_FRAMES + 1) as f32);
        assert_eq!(held.drift, [0.0; 2]);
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
                assert_eq!(turning.share, 1.0 / MOVING_FRAMES as f32);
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
        // Clouds that cross several pixels in a frame keep the turns: the drift's correction
        // carries their history to where they moved.
        let mut state = settled(drifted(0.4, 0.0, 20.0));
        for n in 1..=6 {
            let frame = state
                .advance(
                    view(0.0),
                    drifted(0.4, n as f32 / 60.0, 20.0),
                    SETTLED_FRAMES,
                )
                .unwrap();
            assert_eq!(frame.turns, TURNS, "frame {n}");
            assert_eq!(frame.share, 1.0 / DRIFTING_FRAMES as f32, "frame {n}");
            assert!(frame.drift[0] > 0.0, "frame {n}");
        }
        // A time far from the last brings new clouds: the settled history starts again.
        let mut state = settled(source(0.4));
        let jumped = state
            .advance(view(0.0), drifted(0.4, 100.0, 1.0), SETTLED_FRAMES)
            .unwrap();
        assert_eq!(jumped.share, 1.0);
        assert_eq!(jumped.drift, [0.0; 2]);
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
            assert_eq!(frame.share, 1.0 / FLYING_FRAMES as f32, "frame {n}");
            let expected = (speed - wind) / (1.55 - 0.05);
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
        assert_eq!((jumped.turns, jumped.drift), (1, [0.0; 2]));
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
        let mut state = settled(source(0.4));
        let frame = state
            .advance(view(0.0), drifted(0.4, 1.0 / 60.0, 1.0), SETTLED_FRAMES)
            .unwrap();
        let block = Block::of(&frame, (640, 480));
        assert_eq!([block.last[2], block.last[3]], frame.drift);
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
        assert_eq!((next.share, next.turns), (0.5, TURNS));
    }

    #[test]
    fn a_light_that_moves_in_every_frame_keeps_a_share() {
        // The frames that start again while the sun moves by `degrees` in each frame after a rest.
        let starts = |degrees: f32| {
            let mut state = CloudHistoryState::default();
            for n in 0..200 {
                state.advance(view(0.0), lit(n, 20.0), SETTLED_FRAMES);
            }
            (0..240)
                .filter(|&n| {
                    let sun = 20.0 + degrees * (n + 1) as f32;
                    let frame = state.advance(view(0.0), lit(200 + n, sun), SETTLED_FRAMES);
                    let frame = frame.unwrap();
                    assert_eq!(frame.turns, 1, "each frame marches every pixel");
                    frame.share == 1.0
                })
                .count()
        };
        // A day in half a minute, at 60 frames a second and at ten, over sunset and sunrise.
        assert_eq!(starts(0.2), 0);
        assert_eq!(starts(1.2), 0);
        assert_eq!(starts(LIGHT_JUMP_DEGREES * 0.95), 0);
        // Above the limit the first frame starts again, and the frames after it keep a share.
        assert_eq!(starts(LIGHT_JUMP_DEGREES * 1.05), 1);
    }

    /// The shares of the frames after the clouds of [`lit`] drifted under a still view, with `edit`
    /// made to the layered clouds at each step from 1.
    fn shares_after(steps: u32, edit: impl Fn(&mut CloudLayers, f32)) -> Vec<f32> {
        let mut state = CloudHistoryState::default();
        let mut share = |n: u32| {
            let mut clouds = lit(n, 20.0);
            if let BackgroundSource::Atmosphere(atmosphere) = &mut clouds.background.source {
                edit(&mut atmosphere.clouds, n.saturating_sub(199) as f32);
            }
            let frame = state.advance(view(0.0), clouds, SETTLED_FRAMES).unwrap();
            // A frame that keeps nothing of the history must draw the whole picture itself.
            assert!(frame.share < 1.0 || (frame.marches && frame.turns == 1));
            frame.share
        };
        (0..200).for_each(|n| {
            share(n);
        });
        (200..200 + steps).map(share).collect()
    }

    #[test]
    fn clouds_that_change_at_once_start_again_and_a_blend_keeps_a_share() {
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
            let shares = shares_after(2, edit);
            assert_eq!(shares[0], 1.0, "{name}");
            assert!(shares[1] < 1.0, "{name}");
        }
        let blends: [(&str, Edit); 4] = [
            ("cover", |c, n| c.layers[0].coverage += 0.09 * n.min(5.0)),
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
            let shares = shares_after(10, edit);
            assert!(
                shares.iter().all(|&share| share < 1.0),
                "{name}: {shares:?}"
            );
        }
        // Clouds that leap in every frame start the history once.
        let leaping = shares_after(5, |c, n| c.layers[0].base += 400.0 * n);
        assert_eq!(leaping[0], 1.0);
        assert!(leaping[1..].iter().all(|&share| share < 1.0));
    }

    #[test]
    fn a_sky_that_stops_after_leaps_in_a_row_keeps_nothing_of_them() {
        for leaps in 1..=6 {
            let shares = shares_after(leaps + 40, |c, n| {
                c.layers[0].base += 400.0 * n.min(leaps as f32);
            });
            // The weight that the frames before the last sky still have in the picture.
            let old = |shares: &[f32]| shares.iter().map(|share| 1.0 - share).product::<f32>();
            let stop = leaps as usize - 1;
            assert_eq!(old(&shares[stop..stop + 2]), 0.0, "{leaps} leaps");
            assert!(
                shares[stop + 2..].iter().all(|&share| share < 1.0),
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
        assert_eq!(cut.unwrap().share, 1.0 / MOVING_FRAMES as f32);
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
        assert!(moved.unwrap().share < 1.0);
    }

    #[test]
    fn a_wind_offset_carries_the_history_without_restarting_it() {
        // The demo's own motion: the clouds evolve, the clock carries the pattern on by its wind
        // offset, and the camera stands still. The history must keep its few frames throughout.
        let place = [0.0, 2.8, 0.0];
        let mut state = CloudHistoryState::default();
        let mut time = 0.0_f32;
        let mut offset = 0.0_f32;
        let mut least = f32::INFINITY;
        for frame in 0..600 {
            let source = layered_with(place, time, 0.0, offset);
            let advance = state.advance(view(0.0), source, SETTLED_FRAMES).unwrap();
            if frame > 50 {
                least = least.min(advance.share);
            }
            time += 1.5;
            offset += 12.0 * 0.025;
        }
        assert!(
            least >= 1.0 / MOVING_FRAMES as f32,
            "the history restarted: its share fell to {least}"
        );
    }
}
