//! The kept maps of still casters. Most of a scene's casters never move, yet a shadow cascade that
//! draws again draws all of them. So each cascade may keep a layer of a second depth array, the
//! still map, that holds its still casters alone. A cascade that draws then copies that layer into
//! the shadow map and draws only the casters that move over it.
//!
//! A kept layer is valid for one box, fixed in the world, so the cascade keeps that box while its
//! part of the camera's view stays inside. Each box is fitted [`SLACK`] wider than its slice, or a
//! camera that moves at all would leave it within a frame or two.
//!
//! A layer draws again when:
//!
//! - its box no longer holds the cascade's part of the view, or is wider than a new one would be, as
//!   after a zoom or a shorter shadow distance ([`WIDER`]);
//! - the light turned by enough to move a shadow by a quarter of a texel;
//! - a still caster in its box moved, came or went, or a row of a still batch got other values or
//!   another distance range, or the scene's structure changed ([`StillChanges`]);
//! - a value of its material or the texels of a map that give a still caster its shape changed, or a
//!   pass wrote such a map ([`crate::caster_shapes`]);
//! - what casters pick their levels of detail by changed ([`Picks`]);
//! - the camera travelled a share of the cascade's reach, or of a shorter distance at which a still
//!   caster in its slice comes or goes ([`TRAVEL`]), because a caster with a distance range, or with
//!   a level that follows the camera's distance, draws by that distance;
//! - the camera stopped anywhere else than where the layer drew ([`STANDS`]), for the same reason:
//!   no later frame would put such a caster right;
//! - it grew old ([`MOST_FRAMES`]), as a last resort for a change that no rule above names.
//!
//! A layer that goes stale as soon as it is drawn costs more than it saves: the light turns, or a
//! still caster moves in every frame. Its cascade then draws all its casters into the shadow map
//! for a few draws, as it does without a still map, before it keeps a layer again.
//!
//! The still map is an extra: a scene looks the same without it. So it takes only the memory that
//! the shadow maps leave of their limit, a layer at a time ([`StillRoom`]). A cascade without a
//! layer draws every caster, in a box that fits its slice.

use null3d_core::levels::DrawRange;

use crate::camera::Lens;
use crate::frame::LevelQuality;
use crate::graph::RenderScale;
use crate::shadows::{CascadeBox, Cascades, MAX_CASCADES};

/// How much wider than its slice's sphere a box is fitted while still casters are kept, as a share
/// of the radius. The texels grow by the same share.
pub const SLACK: f32 = 1.0 / 32.0;

/// The texels inside a kept box's edge that the cascade's part of the view must stay clear of: the
/// reach that receivers keep free for their filter, and a little more.
const EDGE_TEXELS: f32 = 8.0;

/// The camera's way from where a layer drew, as a share of the cascade's reach from the camera, past
/// which the layer draws again: one part in this many. It is half of the band over which a caster
/// fades at the end of its distance range, so no caster that ends there stands whole without its
/// shadow. A caster with a shorter range fades over a shorter band, so the way is then a share of
/// that range ([`RangeEdges`]).
const TRAVEL: f32 = 25.0;

/// The nearest edge of a distance range that counts for a cascade, as a share of the distance where
/// the cascade's slice starts. A caster whose range ends nearer stands in a slice before. A range
/// measures to the near side of a caster's bounding sphere, so this leaves room for large casters.
const NEAREST_EDGE: f32 = 0.8;

/// The bands of distances of [`RangeEdges`], four for each doubling, the first from a sixteenth of a
/// meter.
const EDGE_BANDS: usize = 64;

/// How many times wider than the box fitted now a kept box may be. Both follow one rule, so the two
/// differ by the rounding of their radii alone until the lens or the shadow distance changes.
const WIDER: f32 = 1.01;

/// The frames in one place after which a camera stands. More than the frame or two that a camera
/// waits between two steps where the display is faster than the page's updates.
const STANDS: u32 = 4;

/// The order in which the cascades take the layers that the memory has room for. The nearest comes
/// last: most of what moves or sways draws near the camera, so its still casters save the least.
const FIRST_KEPT: [usize; MAX_CASCADES] = [1, 2, 3, 0];

/// The frames for which there must be room for more layers before the cascades take them, so a light
/// that comes and goes does not make the still map again each time.
const ROOM_FRAMES: u32 = 120;

/// The frames that a layer is kept at most.
const MOST_FRAMES: u32 = 64;

/// The frames between two cascades' ends of that time, so the cascades do not all draw again in one
/// frame.
const APART: u32 = 7;

/// The least draws that a layer must serve to be worth its own.
const LEAST_USES: u32 = 2;

/// The draws for which a cascade keeps no layer after one that served fewer.
const REST_DRAWS: u32 = 8;

/// The most changed casters that a frame tests against the boxes. More count as a change of every
/// box.
const MOST_CHANGES: usize = 256;

/// The distances from the camera at which still casters start or stop to draw, by their distance
/// ranges: the least in each band of distances.
#[derive(Clone, Copy, Debug)]
pub(crate) struct RangeEdges {
    least: [f32; EDGE_BANDS],
}

impl Default for RangeEdges {
    fn default() -> Self {
        Self {
            least: [f32::INFINITY; EDGE_BANDS],
        }
    }
}

impl RangeEdges {
    fn band(distance: f32) -> usize {
        // A cast to an integer clamps what lies under 0, and takes 0 for no number.
        (((distance.log2() + 4.0) * 4.0) as usize).min(EDGE_BANDS - 1)
    }

    /// Adds the edges of a caster's distance range.
    pub(crate) fn add(&mut self, range: DrawRange) {
        for edge in [range.start, range.end] {
            if edge > 0.0 && edge.is_finite() {
                let least = &mut self.least[Self::band(edge)];
                *least = least.min(edge);
            }
        }
    }

    /// A distance no longer than the least edge at `distance` or farther, and no shorter than
    /// `distance`: infinite for no such edge.
    fn past(&self, distance: f32) -> f32 {
        let least = self.least[Self::band(distance)..].iter();
        let next = least.copied().find(|edge| edge.is_finite());
        next.map_or(f32::INFINITY, |edge| edge.max(distance))
    }
}

/// The still casters that changed in one frame: the places where each one stood before and after.
/// It keeps the distances at which still casters come and go from frame to frame.
#[derive(Debug, Default)]
pub struct StillChanges {
    spheres: Vec<([f64; 3], f32)>,
    everywhere: bool,
    edges: RangeEdges,
    /// True once `edges` holds every still caster's.
    edges_known: bool,
}

impl StillChanges {
    /// Forgets the last frame's changes. The first call makes room for the most that a frame lists,
    /// so no later frame allocates.
    pub(crate) fn clear(&mut self) {
        self.spheres.clear();
        self.spheres.reserve(MOST_CHANGES);
        self.everywhere = false;
    }

    /// Adds a bounding sphere at `center` from the world's origin, where a caster stands or stood.
    /// A hidden caster has a radius below 0, which touches nothing.
    pub(crate) fn add(&mut self, center: [f64; 3], radius: f32) {
        if radius < 0.0 || self.everywhere {
            return;
        }
        if self.spheres.len() == MOST_CHANGES {
            self.everywhere = true;
        } else {
            self.spheres.push((center, radius));
        }
    }

    /// Counts the frame as a change of every box.
    pub(crate) fn add_everywhere(&mut self) {
        self.everywhere = true;
    }

    /// The distances at which still casters come and go, for the walk that fills them, and whether
    /// that walk must read every caster, as for a scene whose structure `changed`.
    pub(crate) fn edges(&mut self, changed: bool) -> (&mut RangeEdges, bool) {
        let every = changed || !std::mem::replace(&mut self.edges_known, true);
        if every {
            self.edges = RangeEdges::default();
        }
        (&mut self.edges, every)
    }

    /// True once every box counts as changed, so no caster can add more.
    pub(crate) fn everywhere(&self) -> bool {
        self.everywhere
    }

    fn touches(&self, bounds: &CascadeBox) -> bool {
        self.everywhere
            || self
                .spheres
                .iter()
                .any(|&(center, radius)| bounds.touches(center, radius))
    }
}

/// What the still map does in one frame, one bit for each cascade, the nearest in bit 0.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StillMaps {
    /// The cascades whose layer of the still map draws in this frame.
    pub redrawn: u32,
    /// The cascades that copy their layer of the still map and draw the moving casters over it. The
    /// other cascades that draw clear their layer and draw every caster.
    pub copied: u32,
}

/// One kept layer.
#[derive(Clone, Copy, Debug, PartialEq)]
struct StillLayer {
    bounds: CascadeBox,
    /// The camera's place from the world's origin when the layer drew.
    camera: [f64; 3],
    /// The frames since it drew.
    age: u32,
    /// The draws that copied it since, apart from the one that drew it.
    uses: u32,
}

/// Which cascades have a layer in the still map, by the memory that the other shadow maps leave.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct StillRoom {
    /// The cascades that have a layer, one bit each.
    keeps: u32,
    /// The cascade count and the map size that they were picked for, or `None` while the setting is
    /// off.
    shape: Option<(usize, u32)>,
    /// The frames in a row that had room for more layers than the still map has.
    waited: u32,
}

impl StillRoom {
    /// Picks the cascades that have a layer in this frame, of `count` cascades whose layers have
    /// `map_size` texels on each side at `texel_bytes` a texel, beside other shadow maps of `others`
    /// bytes, where all may take `limit` bytes, or 0 for no limit. The cascades give up layers in the
    /// frame that has no room for them, and take more once there was room for a while.
    fn pick(
        &mut self,
        count: usize,
        map_size: u32,
        texel_bytes: u32,
        others: u64,
        limit: u64,
    ) -> u32 {
        let layer = (u64::from(map_size) * u64::from(map_size) * u64::from(texel_bytes)).max(1);
        let room = if limit == 0 {
            count
        } else {
            let left = limit.saturating_sub(others + layer * count as u64);
            ((left / layer) as usize).min(count)
        };
        let wanted: u32 = FIRST_KEPT
            .into_iter()
            .filter(|&k| k < count)
            .take(room)
            .fold(0, |mask, k| mask | (1 << k));
        let shape = Some((count, map_size));
        let more = wanted.count_ones() > self.keeps.count_ones();
        self.waited = if more { self.waited + 1 } else { 0 };
        if shape != self.shape || !more || self.waited > ROOM_FRAMES {
            *self = Self {
                keeps: wanted,
                shape,
                waited: 0,
            };
        }
        self.keeps
    }
}

/// The layers of the still map, and which of them each frame draws again.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct StillLayers {
    layers: [Option<StillLayer>; MAX_CASCADES],
    /// The draws left for which each cascade keeps no layer.
    rests: [u32; MAX_CASCADES],
    /// The cascade count, the map size and the cascades with a layer that the layers hold.
    shape: (usize, u32, u32),
    /// The layers that the last planned frame draws again.
    redrawn: u32,
    /// The camera's place in the last planned frame, and the frames since it came there.
    stood: ([f64; 3], u32),
}

impl StillLayers {
    /// Plans the frame's still map for `cascades`, of which the mask `drawn` draw and the mask
    /// `keeps` have a layer, seen from a camera at `position` from the world's origin, with
    /// `map_size` texels on each side of a layer. `changes` holds the still casters that changed in
    /// the frame. `rests` is true while the view stands still, when no layer grows old: a new draw of
    /// the same casters would only disturb the picture that the view settles on. A cascade that
    /// copies its layer takes the layer's box in place of its own.
    #[allow(clippy::too_many_arguments)]
    pub fn plan(
        &mut self,
        cascades: &mut Cascades,
        position: [f64; 3],
        map_size: u32,
        drawn: u32,
        keeps: u32,
        changes: &StillChanges,
        rests: bool,
    ) -> StillMaps {
        let shape = (cascades.count, map_size, keeps);
        if shape != self.shape {
            *self = Self {
                shape,
                ..Self::default()
            };
        }
        self.stood = match self.stood {
            (place, frames) if place == position => (place, frames.saturating_add(1)),
            _ => (position, 0),
        };
        let stands = self.stood.1 >= STANDS;
        let texels = map_size.max(1) as f32;
        // The view's units per meter: a cascade's reach is in the view's units.
        let units = cascades
            .forward
            .iter()
            .map(|v| v * v)
            .sum::<f32>()
            .sqrt()
            .max(f32::MIN_POSITIVE);
        let mut maps = StillMaps::default();
        // Where the slice of each cascade starts to show: the band in which it blends with the one
        // before it.
        let mut starts = 0.0;
        for (k, cascade) in cascades.cascades[..cascades.count].iter_mut().enumerate() {
            let start = std::mem::replace(&mut starts, cascade.band);
            if keeps & (1 << k) == 0 {
                continue;
            }
            if let Some(layer) = &mut self.layers[k] {
                layer.age = layer.age.saturating_add(1);
            }
            if self.layers[k].is_some_and(|layer| changes.touches(&layer.bounds)) {
                self.drop_layer(k);
            }
            let bit = 1 << k;
            if drawn & bit == 0 {
                continue;
            }
            if let Some(layer) = self.layers[k] {
                let way = (0..3)
                    .map(|a| (position[a] - layer.camera[a]).powi(2))
                    .sum::<f64>()
                    .sqrt();
                let here = way == 0.0;
                let edge = changes.edges.past(NEAREST_EDGE * start / units);
                let reach = edge.min(cascade.end / units);
                let good = cascade.held_within(&layer.bounds, position, EDGE_TEXELS / texels)
                    && layer.bounds.radius <= WIDER * cascade.bounds.radius
                    && !cascade.bounds.turned_by(&layer.bounds, texels, 0.25)
                    && way * f64::from(TRAVEL) <= f64::from(reach)
                    && (rests || layer.age < MOST_FRAMES + APART * k as u32);
                if !good {
                    self.drop_layer(k);
                } else if stands && !here {
                    // This happens once for each stop, so the cascade needs no rest after it.
                    self.layers[k] = None;
                }
            }
            match &mut self.layers[k] {
                Some(layer) => layer.uses += 1,
                None if self.rests[k] > 0 => {
                    self.rests[k] -= 1;
                    continue;
                }
                None => {
                    self.layers[k] = Some(StillLayer {
                        bounds: cascade.bounds,
                        camera: position,
                        age: 0,
                        uses: 0,
                    });
                    maps.redrawn |= bit;
                }
            }
            if let Some(layer) = &self.layers[k] {
                cascade.place(&layer.bounds, position, texels);
                maps.copied |= bit;
            }
        }
        self.redrawn = maps.redrawn;
        maps
    }

    /// Forgets cascade `k`'s layer, and lets the cascade rest where the layer did not pay.
    fn drop_layer(&mut self, k: usize) {
        if self.layers[k].take().is_some_and(|l| l.uses < LEAST_USES) {
            self.rests[k] = REST_DRAWS;
        }
    }

    /// Forgets the layers that the last planned frame draws again, because a pipeline that it draws
    /// with may still be building: such a draw draws nothing, so the layer may lack casters.
    pub fn forget_redrawn(&mut self) {
        for (k, layer) in self.layers.iter_mut().enumerate() {
            if self.redrawn & (1 << k) != 0 {
                *layer = None;
            }
        }
        self.redrawn = 0;
    }

    /// Forgets every layer, so each cascade draws its still casters again.
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

/// What the casters pick their levels of detail, their distance ranges and their leaf cards by,
/// apart from the camera's place.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Picks {
    pub(crate) quality: LevelQuality,
    pub(crate) canvas: (u32, u32),
    /// The render scale whose pixels they count ([`crate::taa::counted_scale`]).
    pub(crate) scale: RenderScale,
    /// The size at which the camera's view starts to thin its leaf cards, which counts the canvas's
    /// device pixels too.
    pub(crate) card_pixels: f32,
    /// The camera's lens.
    pub(crate) lens: Lens,
}

/// The still map's state between frames: its layers, and what may make them stale.
#[derive(Debug, Default)]
pub struct StillShadows {
    layers: StillLayers,
    room: StillRoom,
    /// The bytes that the atlas of the other lights' shadows takes in this frame.
    atlas: u64,
    changes: StillChanges,
    /// True while the frame builder can keep still casters.
    able: bool,
    /// True while the setting is on and the frame builder can follow it.
    on: bool,
    /// True when a new layout makes every layer stale in the next frame.
    stale: bool,
    /// What the layers' casters picked their levels by.
    picked_by: Option<Picks>,
    /// The last frame that created a pipeline.
    last_new_pipeline: u32,
}

impl StillShadows {
    /// Turns the kept maps on or off as the setting `wanted` says, where the frame builder can keep
    /// still casters. Returns whether they are on, and whether that is new: the shadow map is then a
    /// new texture, as only a map that takes copies has the usage for them, and holds nothing yet.
    pub(crate) fn switch(&mut self, wanted: bool) -> (bool, bool) {
        let on = wanted && self.able;
        if !on {
            self.layers.reset();
            self.changes.edges_known = false;
            self.room = StillRoom::default();
        }
        (on, std::mem::replace(&mut self.on, on) != on)
    }

    /// True while the frame builder can keep still casters.
    pub(crate) fn able(&self) -> bool {
        self.able
    }

    /// Says whether the frame builder can keep still casters.
    pub(crate) fn set_able(&mut self, able: bool) {
        self.able = able;
    }

    /// Says how many bytes the atlas of the other lights' shadows takes in the next planned frame.
    pub(crate) fn set_atlas(&mut self, bytes: u64) {
        self.atlas = bytes;
    }

    /// The cascades that have a layer in this frame, as [`StillRoom::pick`] tells, for shadow maps
    /// that may take `limit` bytes together.
    pub(crate) fn room(
        &mut self,
        count: usize,
        map_size: u32,
        texel_bytes: u32,
        limit: u64,
    ) -> u32 {
        self.room
            .pick(count, map_size, texel_bytes, self.atlas, limit)
    }

    /// The GPU bytes of the layers that [`Self::room`] gave last, at `texel_bytes` a texel.
    pub(crate) fn bytes(&self, texel_bytes: u32) -> u64 {
        let side = self.room.shape.map_or(0, |(_, side)| u64::from(side));
        u64::from(self.room.keeps.count_ones()) * side * side * u64::from(texel_bytes)
    }

    /// Notes a new layout of the casters, which may hold a caster that the one before it did not, as
    /// one whose map just arrived. The frame's plan is made by then, so unless it draws every layer,
    /// the next frame does.
    pub(crate) fn note_layout(&mut self) {
        self.stale |= !self.changes.everywhere();
    }

    /// The frame's changed still casters, for the walk that fills them.
    pub(crate) fn changes(&mut self) -> &mut StillChanges {
        &mut self.changes
    }

    /// Plans the frame's still map as [`StillLayers::plan`] tells, once [`Self::changes`] holds the
    /// frame's changed casters. `picks` is what casters pick their levels by, and `changed` is true
    /// for a frame that changed the scene's structure.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn plan(
        &mut self,
        cascades: &mut Cascades,
        position: [f64; 3],
        map_size: u32,
        drawn: u32,
        keeps: u32,
        picks: Picks,
        changed: bool,
        rests: bool,
    ) -> StillMaps {
        let repicked = self.picked_by.replace(picks) != Some(picks);
        if std::mem::take(&mut self.stale) || changed || repicked {
            self.changes.add_everywhere();
        }
        let changes = &self.changes;
        self.layers
            .plan(cascades, position, map_size, drawn, keeps, changes, rests)
    }

    /// Ends the frame `frame`, which the thread that draws replays later: where a pipeline may still
    /// be building then, the layers that the frame draws may lack casters, so they draw again. The
    /// frame's list created pipelines when `created_pipelines`, and `pipelines_built` is the newest
    /// frame that was drawn with every pipeline built.
    pub(crate) fn finish(&mut self, frame: u32, created_pipelines: bool, pipelines_built: u32) {
        if created_pipelines {
            self.last_new_pipeline = frame;
        }
        if !crate::pipelines::built_by(self.last_new_pipeline, pipelines_built) {
            self.layers.forget_redrawn();
        }
    }

    /// Forgets every layer, and gives its memory back, for a frame whose sun casts no shadows.
    pub(crate) fn release(&mut self) {
        self.reset();
        self.room = StillRoom::default();
    }

    /// Forgets every layer.
    pub(crate) fn reset(&mut self) {
        self.layers.reset();
        self.changes.edges_known = false;
    }
}

#[cfg(test)]
mod tests {
    use null3d_core::handle::Handle;
    use null3d_core::instances::BatchTable;
    use null3d_core::jobs::JobSystem;
    use null3d_core::layers::DEFAULT_LAYERS;
    use null3d_core::lights::SunShadow;
    use null3d_core::morph::MorphWeights;
    use null3d_core::scene::{Command, SceneStorage, flags};
    use null3d_core::snapshot::FrameSnapshot;

    use super::*;
    use crate::camera::{Affine, Lens, Perspective};
    use crate::capsule::Capsules;
    use crate::caster_shapes::CasterShapes;
    use crate::debug_lines::LineStore;
    use crate::frame::{FrameBuilder, FrameInput};
    use crate::gpu_driven::{GpuDrivenRenderer, RendererConfig};
    use crate::graph::RenderScale;
    use crate::shadows::{ShadowQuality, ShadowSettings, fit_cascades};

    const MAP: u32 = 4096;

    /// Every one of the three cascades.
    const ALL: u32 = 0b111;

    const SETTINGS: ShadowSettings = ShadowSettings {
        cascades: 3,
        map_size: MAP,
        bias: 1.0,
        normal_bias: 1.0,
        distance: 300.0,
        filter: 5,
        blend: 0.1,
        intensity: 1.0,
        angular_size: 0.0,
        soft_taps: 0,
        kept: ALL,
    };

    const LENS: Lens = Lens::Perspective(Perspective {
        fov_degrees: 50.0,
        near: 0.3,
        far: 1000.0,
        shift: [0.0; 2],
    });

    const PICKS: Picks = Picks {
        quality: LevelQuality {
            threshold: 1.0,
            shadow_threshold: 1.0,
            card_pixels: 0.0,
            card_ratio: 1.0,
            distance_bands: true,
            governed: false,
        },
        canvas: (800, 600),
        scale: RenderScale::FULL,
        card_pixels: 0.0,
        lens: LENS,
    };

    /// A camera that looks along -z.
    const AHEAD: Affine = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

    /// A sun half way down the sky, turned by `turn` radians about the world's up.
    fn sun(turn: f32) -> [f32; 3] {
        let (s, c) = turn.sin_cos();
        [0.6 * c, -0.8, 0.6 * s]
    }

    fn fit(position: [f64; 3], turn: f32, kept: u32) -> Cascades {
        let settings = ShadowSettings { kept, ..SETTINGS };
        fit_cascades(&AHEAD, position, &LENS, 1.6, sun(turn), &settings)
    }

    /// The frame's still map, with every cascade drawing.
    fn plan(layers: &mut StillLayers, position: [f64; 3], changes: &StillChanges) -> StillMaps {
        let mut cascades = fit(position, 0.0, ALL);
        layers.plan(&mut cascades, position, MAP, ALL, ALL, changes, false)
    }

    /// The still draws of each cascade over `frames` frames of a flight at `speed` meters a second
    /// ahead, at 60 frames a second, with the wider boxes of kept maps for the cascades of `kept`.
    fn flight(speed: f64, kept: u32, frames: u32) -> [u32; 3] {
        let mut layers = StillLayers::default();
        let none = StillChanges::default();
        let mut redraws = [0; 3];
        for frame in 0..frames {
            let position = [0.0, 20.0, -speed * f64::from(frame) / 60.0];
            let mut cascades = fit(position, 0.0, kept);
            let maps = layers.plan(&mut cascades, position, MAP, ALL, ALL, &none, false);
            // A cascade that rests draws its still casters too.
            for (k, count) in redraws.iter_mut().enumerate() {
                *count += ((maps.redrawn >> k) & 1) + ((!maps.copied >> k) & 1);
            }
        }
        redraws
    }

    #[test]
    fn a_kept_layer_serves_many_frames_of_a_flight_and_a_tight_box_serves_none() {
        let kept = flight(20.0, ALL, 240);
        // The nearest slice is a few meters across, so its box holds the view for the fewest frames.
        assert!(kept[0] <= 60, "{kept:?}");
        assert!(kept[1] <= 24 && kept[2] <= 12, "{kept:?}");
        // The farthest slice's sphere is as wide as the end of the view, so a box with no slack
        // leaves the view no way to move, and the cascade draws every caster in each frame.
        let tight = flight(20.0, 0, 240);
        assert!(tight[2] == 240, "{tight:?}");
    }

    #[test]
    fn a_cascade_draws_through_its_kept_layer_s_box_until_the_box_no_longer_holds_the_view() {
        let mut layers = StillLayers::default();
        let none = StillChanges::default();
        let start = [100.0, 20.0, 0.0];
        assert_eq!(
            plan(&mut layers, start, &none),
            StillMaps {
                redrawn: 0b111,
                copied: 0b111
            }
        );
        let held = layers.layers[1].unwrap().bounds;
        let near = [100.1, 20.0, -0.1];
        let mut cascades = fit(near, 0.0, ALL);
        let own = cascades.cascades[1].view_proj;
        let maps = layers.plan(&mut cascades, near, MAP, 0b010, ALL, &none, false);
        assert_eq!((maps.redrawn, maps.copied), (0, 0b010));
        // The copied depth and the casters over it take one box, seen from where the camera is now.
        assert_eq!(cascades.cascades[1].bounds, held);
        let mut placed = fit(near, 0.0, ALL).cascades[1];
        placed.place(&held, near, MAP as f32);
        assert_eq!(cascades.cascades[1].view_proj, placed.view_proj);
        assert!(own != placed.view_proj || held == fit(near, 0.0, ALL).cascades[1].bounds);
        // A camera that jumped sees none of the box, whose layer served enough draws to pay.
        for _ in 0..LEAST_USES {
            plan(&mut layers, start, &none);
        }
        let far = [500.0, 20.0, 0.0];
        assert_eq!(plan(&mut layers, far, &none).redrawn & 0b100, 0b100);
        assert!(layers.layers[2].unwrap().bounds != held);
    }

    #[test]
    fn a_layer_draws_again_once_the_light_turned_by_a_quarter_of_a_texel() {
        let none = StillChanges::default();
        let at = [0.0, 20.0, 0.0];
        let redrawn = |turn: f32| {
            let mut layers = StillLayers::default();
            for _ in 0..3 {
                plan(&mut layers, at, &none);
            }
            let mut cascades = fit(at, turn, ALL);
            layers
                .plan(&mut cascades, at, MAP, ALL, ALL, &none, false)
                .redrawn
        };
        // A turn of t radians about the world's up moves the light's direction by 0.6 t, and a
        // shadow at the edge of a layer by 0.3 t of the layer's side.
        let texels = |count: f32| count / (0.3 * MAP as f32);
        assert_eq!(redrawn(texels(0.2)), 0);
        assert_eq!(redrawn(texels(0.3)), 0b111);
    }

    #[test]
    fn a_changed_still_caster_draws_only_the_layers_that_it_touches() {
        let mut layers = StillLayers::default();
        let at = [0.0, 20.0, 0.0];
        let mut changes = StillChanges::default();
        for _ in 0..3 {
            plan(&mut layers, at, &changes);
        }
        // A caster behind the view of the nearest cascades, in the last one's box alone.
        changes.add([0.0, 0.0, -220.0], 1.0);
        assert_eq!(plan(&mut layers, at, &changes).redrawn, 0b100);
        changes.clear();
        assert_eq!(plan(&mut layers, at, &changes).redrawn, 0);
        // A hidden caster has no place.
        changes.add([0.0, 0.0, -220.0], -1.0);
        assert_eq!(plan(&mut layers, at, &changes).redrawn, 0);
        changes.add_everywhere();
        plan(&mut layers, at, &changes);
        assert!(layers.layers.iter().flatten().all(|layer| layer.age == 0));
        // More changes than a frame tests count as a change of every box.
        changes.clear();
        for _ in 0..=MOST_CHANGES {
            changes.add([0.0, 9000.0, 0.0], 1.0);
        }
        assert!(changes.everywhere());
    }

    #[test]
    fn a_cascade_whose_layer_did_not_pay_draws_all_its_casters_for_a_few_draws() {
        let mut layers = StillLayers::default();
        let at = [0.0, 20.0, 0.0];
        let mut busy = StillChanges::default();
        busy.add_everywhere();
        // The still casters change in every frame: a layer would cost a draw and a copy each time.
        assert_eq!(plan(&mut layers, at, &busy).redrawn, 0b111);
        for _ in 0..REST_DRAWS {
            assert_eq!(plan(&mut layers, at, &busy), StillMaps::default());
        }
        assert_eq!(plan(&mut layers, at, &busy).redrawn, 0b111);
    }

    #[test]
    fn layers_grow_old_at_different_frames_and_never_while_the_view_rests() {
        let at = [0.0, 20.0, 0.0];
        let none = StillChanges::default();
        let redraws = |rests: bool| {
            let mut layers = StillLayers::default();
            let mut redraws = Vec::new();
            for frame in 0..MOST_FRAMES + 3 * APART {
                let mut cascades = fit(at, 0.0, ALL);
                let maps = layers.plan(&mut cascades, at, MAP, ALL, ALL, &none, rests);
                if frame > 0 && maps.redrawn != 0 {
                    redraws.push((frame, maps.redrawn));
                }
            }
            redraws
        };
        assert_eq!(redraws(true), []);
        let old = |k: u32| (MOST_FRAMES + APART * k, 1 << k);
        assert_eq!(redraws(false), [old(0), old(1), old(2)]);
    }

    #[test]
    fn a_layer_that_drew_while_a_pipeline_was_building_draws_again() {
        let at = [0.0, 20.0, 0.0];
        let mut still = StillShadows::default();
        let step = |still: &mut StillShadows, frame: u32, created: bool, built: u32| {
            let mut cascades = fit(at, 0.0, ALL);
            still.changes().clear();
            let maps = still.plan(&mut cascades, at, MAP, ALL, ALL, PICKS, false, false);
            still.finish(frame, created, built);
            maps.redrawn
        };
        assert_eq!(step(&mut still, 1, true, 0), 0b111);
        assert_eq!(step(&mut still, 2, false, 0), 0b111);
        assert_eq!(step(&mut still, 3, false, 1), 0b111);
        assert_eq!(step(&mut still, 4, false, 2), 0);
    }

    #[test]
    fn another_pick_of_levels_or_a_new_layout_makes_the_layers_stale() {
        let at = [0.0, 20.0, 0.0];
        let mut still = StillShadows::default();
        let picks = PICKS;
        let step = |still: &mut StillShadows, picks: Picks, changed: bool| {
            let mut cascades = fit(at, 0.0, ALL);
            still.changes().clear();
            let maps = still.plan(&mut cascades, at, MAP, ALL, ALL, picks, changed, false);
            maps.redrawn
        };
        // Each change comes after enough copies for its layers to have paid.
        let after =
            |still: &mut StillShadows, change: &dyn Fn(&mut StillShadows), picks, changed| {
                still.reset();
                for _ in 0..4 {
                    step(still, picks, false);
                }
                change(still);
                step(still, picks, changed)
            };
        assert_eq!(after(&mut still, &|_| {}, picks, false), 0);
        assert_eq!(after(&mut still, &|_| {}, picks, true), 0b111);
        // Another canvas, render scale or lens picks other levels of detail.
        let zoomed = Lens::Perspective(Perspective {
            fov_degrees: 20.0,
            near: 0.3,
            far: 1000.0,
            shift: [0.0; 2],
        });
        for other in [
            Picks {
                scale: RenderScale::from_thousandths(500),
                ..picks
            },
            Picks {
                lens: zoomed,
                ..picks
            },
        ] {
            assert_eq!(after(&mut still, &|_| {}, other, false), 0);
            assert_eq!(step(&mut still, picks, false), 0b111);
            for _ in 0..3 {
                step(&mut still, picks, false);
            }
        }
        let wider = Picks {
            canvas: (1600, 600),
            ..picks
        };
        assert_eq!(step(&mut still, wider, false), 0b111);
        assert_eq!(step(&mut still, wider, false), 0);
        for _ in 0..LEAST_USES {
            step(&mut still, wider, false);
        }
        // Casters that change in every frame leave nothing to keep.
        for frame in 0..4 {
            still.note_layout();
            let redrawn = if frame == 0 { 0b111 } else { 0 };
            assert_eq!(step(&mut still, wider, false), redrawn, "frame {frame}");
        }
        for _ in 0..REST_DRAWS + LEAST_USES {
            step(&mut still, wider, false);
        }
        // The cascades keep layers again, which the next new layout draws once.
        still.note_layout();
        assert_eq!(step(&mut still, wider, false), 0b111);
        assert_eq!(step(&mut still, wider, false), 0);
    }

    /// The place `way` meters from `from` toward the light, where a cascade's box still holds the
    /// view: it reaches far toward the light.
    fn toward_light(from: [f64; 3], way: f64) -> [f64; 3] {
        let [x, y, z] = sun(0.0).map(f64::from);
        [from[0] - x * way, from[1] - y * way, from[2] - z * way]
    }

    #[test]
    fn a_layer_draws_again_once_the_camera_travelled_a_share_of_the_cascade_s_reach_in_meters() {
        let none = StillChanges::default();
        let start = [0.0, 20.0, 0.0];
        // A camera under a scaled parent has other units along its view, and its layers draw again
        // after the same way in meters.
        for scale in [1.0, 4.0] {
            let camera: Affine = AHEAD.map(|v| v * scale);
            for k in 1..3 {
                let fit_at = |at| fit_cascades(&camera, at, &LENS, 1.6, sun(0.0), &SETTINGS);
                let end = f64::from(fit_at(start).cascades[k].end * scale);
                // The camera moves in every frame, by a small part of the way that a layer serves.
                let limit = end / f64::from(TRAVEL);
                let mut layers = StillLayers::default();
                let redrawn = (0..60).find(|&step| {
                    let at = toward_light(start, limit * (f64::from(step) + 0.5) / 19.5);
                    let bit = 1 << k;
                    let maps = layers.plan(&mut fit_at(at), at, MAP, bit, bit, &none, false);
                    step > 0 && maps.redrawn != 0
                });
                // Twenty steps from the frame that drew it are a little more than the limit.
                assert_eq!(redrawn, Some(20), "cascade {k} of {end} m, scale {scale}");
            }
        }
    }

    #[test]
    fn a_layer_draws_again_before_a_caster_with_a_short_range_stands_whole_without_its_shadow() {
        let start = [0.0, 20.0, 0.0];
        // A camera under a scaled parent measures the ranges in meters too.
        for scale in [1.0, 4.0] {
            let camera: Affine = AHEAD.map(|v| v * scale);
            let fit_at = |at| fit_cascades(&camera, at, &LENS, 1.6, sun(0.0), &SETTINGS);
            // The meters after which cascade 2 draws again, where casters have the ranges `ends`.
            let way = |ends: &[f32]| {
                let mut changes = StillChanges::default();
                for &end in ends {
                    changes.edges(false).0.add(DrawRange::new(0.0, end));
                }
                let mut layers = StillLayers::default();
                let steps = (0..75).map(|step| f64::from(step) * 0.2 * f64::from(scale));
                let mut drawn = steps.filter(|&way| {
                    let at = toward_light(start, way);
                    let maps = layers.plan(&mut fit_at(at), at, MAP, 0b100, 0b100, &changes, false);
                    maps.redrawn != 0
                });
                assert_eq!(drawn.next(), Some(0.0));
                drawn.next().unwrap() as f32
            };
            let cascades = fit_at(start).cascades;
            let [from, end] = [cascades[1].band, cascades[2].end].map(|at| at * scale);
            let near = |way: f32, limit: f32| (limit..limit + 0.21 * scale).contains(&way);
            assert!(near(way(&[]), end / TRAVEL));
            let short = (from + end) * 0.5;
            assert!(near(way(&[short]), short / TRAVEL), "{}", way(&[short]));
            assert!(near(way(&[end * 4.0, short, end * 2.0]), short / TRAVEL));
            // A caster that is gone before the slice starts casts from the slices nearer by.
            assert!(near(way(&[from * 0.5]), end / TRAVEL));
            assert!(near(way(&[from * 0.5, end * 2.0]), end / TRAVEL));
        }
    }

    #[test]
    fn the_edges_of_ranges_give_the_next_one_past_a_distance() {
        let mut edges = RangeEdges::default();
        assert_eq!(edges.past(0.0), f32::INFINITY);
        for (start, end) in [
            (0.0, 40.0),
            (12.0, 300.0),
            (0.0, f32::INFINITY),
            (0.0, 0.01),
        ] {
            edges.add(DrawRange::new(start, end));
        }
        for end in [1.0e6, 2.0e6] {
            edges.add(DrawRange::new(0.0, end));
        }
        assert_eq!(edges.past(0.0), 0.01);
        assert_eq!(edges.past(1.0), 12.0);
        assert_eq!(edges.past(20.0), 40.0);
        assert_eq!(edges.past(100.0), 300.0);
        assert_eq!(edges.past(1_000.0), 1.0e6);
        // Two edges share a band here, so the answer is the distance itself, which is shorter.
        assert_eq!(edges.past(1.5e6), 1.5e6);
    }

    #[test]
    fn a_camera_that_stops_draws_each_layer_once_more_from_where_it_stands() {
        for rests in [false, true] {
            let none = StillChanges::default();
            let mut layers = StillLayers::default();
            let step = |layers: &mut StillLayers, at: [f64; 3], rests: bool| {
                let mut cascades = fit(at, 0.0, ALL);
                layers
                    .plan(&mut cascades, at, MAP, ALL, ALL, &none, rests)
                    .redrawn
            };
            let start = [0.0, 20.0, 0.0];
            step(&mut layers, start, false);
            // A step too short for any other rule, and a camera that pauses between two steps.
            let near = [0.0, 20.02, 0.0];
            assert_eq!(step(&mut layers, near, false), 0);
            assert_eq!(step(&mut layers, near, false), 0);
            let at = [0.0, 20.04, 0.0];
            let redrawn: Vec<u32> = (0..60).map(|_| step(&mut layers, at, rests)).collect();
            let mut once = [0; 60];
            once[STANDS as usize] = 0b111;
            assert_eq!(redrawn, once);
            // The view that rests keeps them for good.
            if rests {
                assert!((0..2000).all(|_| step(&mut layers, at, true) == 0));
            }
        }
    }

    #[test]
    fn a_box_that_is_wider_than_a_new_one_would_be_draws_again() {
        let none = StillChanges::default();
        let at = [0.0, 20.0, 0.0];
        let zoomed = |fov_degrees: f32| {
            Lens::Perspective(Perspective {
                fov_degrees,
                near: 0.3,
                far: 1000.0,
                shift: [0.0; 2],
            })
        };
        let redrawn = |lens: Lens, distance: f32| {
            let mut layers = StillLayers::default();
            for _ in 0..3 {
                plan(&mut layers, at, &none);
            }
            let settings = ShadowSettings {
                distance,
                ..SETTINGS
            };
            let mut cascades = fit_cascades(&AHEAD, at, &lens, 1.6, sun(0.0), &settings);
            let fitted = cascades;
            let maps = layers.plan(&mut cascades, at, MAP, ALL, ALL, &none, true);
            // Every cascade then has the texels that it would have without a kept map.
            for (held, new) in cascades.cascades.iter().zip(&fitted.cascades) {
                assert!(held.texel <= WIDER * new.texel, "{held:?} {new:?}");
            }
            maps.redrawn
        };
        assert_eq!(redrawn(LENS, 300.0), 0);
        assert_eq!(redrawn(zoomed(12.0), 300.0), 0b111);
        assert_eq!(redrawn(zoomed(45.0), 300.0), 0b111);
        assert_eq!(redrawn(LENS, 60.0), 0b111);
    }

    #[test]
    fn a_change_counts_in_the_frames_whose_cascade_does_not_draw() {
        let mut layers = StillLayers::default();
        let at = [0.0, 20.0, 0.0];
        let mut changes = StillChanges::default();
        for _ in 0..3 {
            plan(&mut layers, at, &changes);
        }
        // The caster moves in a frame that draws the nearest cascade alone.
        changes.add([0.0, 0.0, -220.0], 1.0);
        let mut cascades = fit(at, 0.0, ALL);
        let maps = layers.plan(&mut cascades, at, MAP, 0b001, ALL, &changes, false);
        assert_eq!(maps.redrawn, 0);
        changes.clear();
        assert_eq!(plan(&mut layers, at, &changes).redrawn, 0b100);
    }

    #[test]
    fn a_changed_caster_counts_by_its_whole_sphere() {
        let at = [0.0, 20.0, 0.0];
        let redrawn = |radius: f32| {
            let mut layers = StillLayers::default();
            let mut changes = StillChanges::default();
            for _ in 0..3 {
                plan(&mut layers, at, &changes);
            }
            // The caster's center stands 40 m past the side of the farthest box, the side that the
            // nearer boxes are not at.
            let bounds = layers.layers[2].unwrap().bounds;
            let nearest = layers.layers[0].unwrap().bounds.center[0];
            let away = (bounds.center[0] - nearest).signum();
            let along = bounds.center[0] + away * (f64::from(bounds.radius) + 40.0);
            let center = std::array::from_fn(|a| {
                let axis = |k: usize| f64::from(bounds.axes[k][a]);
                along * axis(0) + bounds.center[1] * axis(1) + bounds.center[2] * axis(2)
            });
            changes.add(center, radius);
            plan(&mut layers, at, &changes).redrawn
        };
        assert_eq!(redrawn(30.0), 0);
        assert_eq!(redrawn(50.0), 0b100);
    }

    #[test]
    fn another_map_size_or_another_set_of_layers_draws_every_layer_again() {
        let none = StillChanges::default();
        let at = [0.0, 20.0, 0.0];
        let redrawn = |map: u32, keeps: u32| {
            let mut layers = StillLayers::default();
            for _ in 0..3 {
                plan(&mut layers, at, &none);
            }
            let mut cascades = fit(at, 0.0, ALL);
            let maps = layers.plan(&mut cascades, at, map, ALL, keeps, &none, false);
            assert_eq!(maps.copied, keeps, "a cascade without a layer copies none");
            maps.redrawn
        };
        assert_eq!(redrawn(MAP, ALL), 0);
        assert_eq!(redrawn(MAP / 2, ALL), 0b111);
        assert_eq!(redrawn(MAP, 0b110), 0b110);
    }

    #[test]
    fn the_still_map_takes_the_memory_that_the_shadow_maps_leave_and_gives_it_up_first() {
        const MIB: u64 = 1 << 20;
        let pick = |count, side, atlas: u64, limit: u64| {
            StillRoom::default().pick(count, side, 2, atlas * MIB, limit * MIB)
        };
        // Two cascades of 2,048 texels take 16 MiB, three 24 and four 32. A layer takes 8.
        assert_eq!(pick(2, 2048, 0, 96), 0b11);
        assert_eq!(pick(3, 2048, 0, 96), 0b111);
        assert_eq!(pick(3, 2048, 64, 96), 0b010);
        assert_eq!(pick(4, 2048, 16, 96), 0b1111);
        assert_eq!(pick(4, 2048, 40, 96), 0b1110);
        assert_eq!(pick(4, 2048, 64, 96), 0);
        // Four of 4,096 take 128 MiB alone, and no limit keeps every layer.
        assert_eq!(pick(4, 4096, 0, 96), 0);
        assert_eq!(pick(4, 4096, 64, 0), 0b1111);
        // Exactly the limit is within it.
        assert_eq!(pick(1, 2048, 0, 16), 0b1);
        assert_eq!(pick(1, 2048, 0, 15), 0);
        // Lights that come take the memory in the same frame. It comes back after a while without
        // them, and one frame with them starts that while again.
        let mut room = StillRoom::default();
        let mut step = |atlas: u64| room.pick(3, 2048, 2, atlas * MIB, 96 * MIB);
        assert_eq!(step(0), 0b111);
        assert_eq!(step(64), 0b010);
        for _ in 0..ROOM_FRAMES {
            assert_eq!(step(0), 0b010);
        }
        assert_eq!(step(64), 0b010);
        for _ in 0..ROOM_FRAMES {
            assert_eq!(step(0), 0b010);
        }
        assert_eq!(step(0), 0b111);
        // Another shape is another map in any case.
        assert_eq!(room.pick(3, 1024, 2, 64 * MIB, 96 * MIB), 0b111);
    }

    #[test]
    fn a_cascade_keeps_its_layer_s_box_in_the_frames_that_it_does_not_draw() {
        let mut renderer = GpuDrivenRenderer::new(RendererConfig::default());
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(4);
        let batches = BatchTable::with_capacity(1);
        let mut snapshot = FrameSnapshot::with_capacity(4);
        let camera = scene.reserve().unwrap();
        let commands = [Command::create(camera, Handle::NONE, 0, flags::VISIBLE)];
        scene.apply_commands(&commands, 1).unwrap();
        let settings = renderer.settings_mut();
        settings.still_shadows_mut().set_able(true);
        settings.set_camera(camera, LENS);
        settings.set_sun(sun(0.0), [1.0; 3]);
        settings.set_sun_shadow(Some(SunShadow {
            cascades: 3,
            map_size: 2048,
            bias: 1.0,
            angular_size: 0.0,
            normal_bias: 1.0,
            intensity: 1.0,
            distance: 300.0,
            auto: false,
            contact: 0.0,
            layers: DEFAULT_LAYERS,
            hero: None,
            hero_size: 0,
        }));
        settings.set_shadow_quality(ShadowQuality {
            far_interval: 2,
            keep_still: true,
            ..ShadowQuality::default()
        });
        let (lines, morphs) = (LineStore::default(), MorphWeights::new());
        let mut last: [Option<CascadeBox>; 3] = [None; 3];
        let (mut skipped, mut redrawn, mut served) = (0, 0, 0);
        for frame in 1..=120 {
            if frame > 1 {
                scene.begin_frame(frame);
            }
            let ahead = -0.4 * frame as f32;
            scene.set_position(camera, [0.0, 20.0, ahead]).unwrap();
            scene.update_transforms(&jobs);
            snapshot.record(frame, &scene, &batches);
            let input = FrameInput {
                frame,
                scene: &scene,
                batches: &batches,
                snapshot: &snapshot,
                canvas: (1600, 1000),
                render_scale: RenderScale::FULL,
                structure_changed: frame == 1,
                jobs: &jobs,
                lines: lines.lines(),
                capsules: Capsules::NONE,
                lights: &[],
                shadow_lights: &[],
                light_table: None,
                pipelines_built: frame,
                pipelines_replaced: false,
                joins_built: frame,
                draws: true,
                animations: None,
                morphs: &morphs,
            };
            let settings = renderer.settings_mut();
            let shadow = settings
                .shadow_frame(&input, &CasterShapes::default())
                .unwrap();
            settings.still_shadows_mut().finish(frame, false, frame);
            assert!(shadow.keeps_still);
            served += (shadow.still.copied & !shadow.still.redrawn) >> 2 & 1;
            for (k, last) in last.iter_mut().enumerate() {
                let bounds = shadow.cascades.cascades[k].bounds;
                if shadow.still.redrawn & (1 << k) != 0 {
                    redrawn += 1;
                } else {
                    // Between two draws of the still casters, every frame reads one box: the
                    // frames that draw the moving ones, and the frames that keep the layer.
                    assert_eq!(*last, Some(bounds), "frame {frame}, cascade {k}");
                    skipped += u32::from(shadow.drawn & (1 << k) == 0);
                }
                *last = Some(bounds);
            }
        }
        assert!(skipped > 80 && redrawn > 3, "{skipped} {redrawn}");
        // The farthest cascade draws in 60 of the frames. Its box is wider than its slice, or the
        // flight would leave it before the next draw.
        assert!(served > 40, "{served}");
    }
}
