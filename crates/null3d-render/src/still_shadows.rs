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
//! - its box no longer holds the cascade's part of the view;
//! - the light turned by enough to move a shadow by a quarter of a texel;
//! - a still caster in its box moved, came or went, or the scene's structure changed
//!   ([`StillChanges`]);
//! - a material that shapes a still caster changed, or the texels of a map did;
//! - the camera travelled a share of the cascade's reach ([`TRAVEL`]), because a caster with a
//!   distance range, or with a level that follows the camera's distance, draws by that distance;
//! - it grew old ([`MOST_FRAMES`]), as a last resort for a change that no rule above names.
//!
//! A layer that goes stale as soon as it is drawn costs more than it saves: the light turns, or a
//! still caster moves in every frame. Its cascade then draws all its casters into the shadow map
//! for a few draws, as it does without a still map, before it keeps a layer again.

use crate::frame::LevelQuality;
use crate::shadows::{CascadeBox, Cascades, MAX_CASCADES};

/// How much wider than its slice's sphere a box is fitted while still casters are kept, as a share
/// of the radius. The texels grow by the same share.
pub const SLACK: f32 = 1.0 / 32.0;

/// The texels inside a kept box's edge that the cascade's part of the view must stay clear of: the
/// reach that receivers keep free for their filter, and a little more.
const EDGE_TEXELS: f32 = 8.0;

/// The camera's way from where a layer drew, as a share of the cascade's reach from the camera, past
/// which the layer draws again: one part in this many.
const TRAVEL: f32 = 20.0;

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

/// The still casters that changed in one frame: the places where each one stood before and after.
#[derive(Debug, Default)]
pub struct StillChanges {
    spheres: Vec<([f64; 3], f32)>,
    everywhere: bool,
}

impl StillChanges {
    /// Forgets the last frame's changes.
    pub(crate) fn clear(&mut self) {
        self.spheres.clear();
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

/// The layers of the still map, and which of them each frame draws again.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct StillLayers {
    layers: [Option<StillLayer>; MAX_CASCADES],
    /// The draws left for which each cascade keeps no layer.
    rests: [u32; MAX_CASCADES],
    /// The cascade count and the map size that the layers hold.
    shape: (usize, u32),
    /// The layers that the last planned frame draws again.
    redrawn: u32,
}

impl StillLayers {
    /// Plans the frame's still map for `cascades`, of which the mask `drawn` draw, seen from a
    /// camera at `position` from the world's origin, with `map_size` texels on each side of a
    /// layer. `changes` holds the still casters that changed in the frame. `rests` is true while the
    /// view stands still, when a layer never grows old: a new draw of the same casters would only
    /// disturb the picture that the view settles on. A cascade that copies its layer takes the
    /// layer's box in place of its own.
    pub fn plan(
        &mut self,
        cascades: &mut Cascades,
        position: [f64; 3],
        map_size: u32,
        drawn: u32,
        changes: &StillChanges,
        rests: bool,
    ) -> StillMaps {
        let shape = (cascades.count, map_size);
        if shape != self.shape {
            *self = Self {
                shape,
                ..Self::default()
            };
        }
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
        for (k, cascade) in cascades.cascades[..cascades.count].iter_mut().enumerate() {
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
                let good = cascade.held_within(&layer.bounds, position, EDGE_TEXELS / texels)
                    && !cascade.bounds.turned_by(&layer.bounds, texels, 0.25)
                    && way * f64::from(TRAVEL) <= f64::from(cascade.end / units)
                    && (rests || layer.age < MOST_FRAMES + APART * k as u32);
                if !good {
                    self.drop_layer(k);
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

/// The still map's state between frames: its layers, and what may make them stale.
#[derive(Debug, Default)]
pub struct StillShadows {
    layers: StillLayers,
    changes: StillChanges,
    /// True while the frame builder can keep still casters.
    able: bool,
    /// The still casters' materials whose values or maps shape them, by table id, in order.
    shapes: Vec<u32>,
    /// True when a change outside the scene's rows makes every layer stale in the next frame.
    stale: bool,
    /// The settings and the canvas that the layers' casters picked their levels by.
    picked_by: Option<(LevelQuality, (u32, u32))>,
    /// The last frame that created a pipeline.
    last_new_pipeline: u32,
}

impl StillShadows {
    /// True while the frame builder can keep still casters.
    pub(crate) fn able(&self) -> bool {
        self.able
    }

    /// Says whether the frame builder can keep still casters.
    pub(crate) fn set_able(&mut self, able: bool) {
        self.able = able;
    }

    /// Takes the materials that shape still casters, by table id, from a new layout of the casters.
    /// The layout may hold a caster that the one before it did not, as one whose map just arrived.
    /// The frame's plan is made by then, so unless it draws every layer, the next frame does.
    pub(crate) fn set_shapes(&mut self, shapes: impl Iterator<Item = u32>) {
        self.stale |= !self.changes.everywhere();
        self.shapes.clear();
        self.shapes.extend(shapes);
        self.shapes.sort_unstable();
        self.shapes.dedup();
    }

    /// Notes that what cuts or moves the shape of the material with table id `id` changed.
    pub(crate) fn note_material(&mut self, id: u32) {
        self.stale |= self.shapes.binary_search(&id).is_ok();
    }

    /// Notes that a texture got its texels, or lost them.
    pub(crate) fn note_texels(&mut self) {
        self.stale |= !self.shapes.is_empty();
    }

    /// Notes that something moved or cut the shape of casters whose rows stay as they were, as a new
    /// height image or a pass that writes a mask. A pass that writes in every frame makes every layer
    /// stale before it pays, so the cascades then rest from keeping one.
    pub(crate) fn note_moved(&mut self) {
        self.stale = true;
    }

    /// The frame's changed still casters, for the walk that fills them.
    pub(crate) fn changes(&mut self) -> &mut StillChanges {
        &mut self.changes
    }

    /// Plans the frame's still map as [`StillLayers::plan`] tells, once [`Self::changes`] holds the
    /// frame's changed casters. `picks` are the settings and the canvas that casters pick their
    /// levels by, and `changed` is true for a frame that changed the scene's structure.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn plan(
        &mut self,
        cascades: &mut Cascades,
        position: [f64; 3],
        map_size: u32,
        drawn: u32,
        picks: (LevelQuality, (u32, u32)),
        changed: bool,
        rests: bool,
    ) -> StillMaps {
        let repicked = self.picked_by.replace(picks) != Some(picks);
        if std::mem::take(&mut self.stale) || changed || repicked {
            self.changes.add_everywhere();
        }
        self.layers
            .plan(cascades, position, map_size, drawn, &self.changes, rests)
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

    /// Forgets every layer.
    pub(crate) fn reset(&mut self) {
        self.layers.reset();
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
    use crate::debug_lines::LineStore;
    use crate::frame::{FrameBuilder, FrameInput};
    use crate::gpu_driven::{GpuDrivenRenderer, RendererConfig};
    use crate::graph::RenderScale;
    use crate::shadows::{ShadowQuality, ShadowSettings, fit_cascades};

    const MAP: u32 = 4096;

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
        slack: SLACK,
    };

    const LENS: Lens = Lens::Perspective(Perspective {
        fov_degrees: 50.0,
        near: 0.3,
        far: 1000.0,
        shift: [0.0; 2],
    });

    /// A camera that looks along -z.
    const AHEAD: Affine = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

    /// A sun half way down the sky, turned by `turn` radians about the world's up.
    fn sun(turn: f32) -> [f32; 3] {
        let (s, c) = turn.sin_cos();
        [0.6 * c, -0.8, 0.6 * s]
    }

    fn fit(position: [f64; 3], turn: f32, slack: f32) -> Cascades {
        let settings = ShadowSettings { slack, ..SETTINGS };
        fit_cascades(&AHEAD, position, &LENS, 1.6, sun(turn), &settings)
    }

    /// The frame's still map, with every cascade drawing.
    fn plan(layers: &mut StillLayers, position: [f64; 3], changes: &StillChanges) -> StillMaps {
        let mut cascades = fit(position, 0.0, SLACK);
        layers.plan(&mut cascades, position, MAP, 0b111, changes, false)
    }

    /// The still draws of each cascade over `frames` frames of a flight at `speed` meters a second
    /// ahead, at 60 frames a second, with boxes `slack` wider than their slices.
    fn flight(speed: f64, slack: f32, frames: u32) -> [u32; 3] {
        let mut layers = StillLayers::default();
        let none = StillChanges::default();
        let mut redraws = [0; 3];
        for frame in 0..frames {
            let position = [0.0, 20.0, -speed * f64::from(frame) / 60.0];
            let mut cascades = fit(position, 0.0, slack);
            let maps = layers.plan(&mut cascades, position, MAP, 0b111, &none, false);
            // A cascade that rests draws its still casters too.
            for (k, count) in redraws.iter_mut().enumerate() {
                *count += ((maps.redrawn >> k) & 1) + ((!maps.copied >> k) & 1);
            }
        }
        redraws
    }

    #[test]
    fn a_kept_layer_serves_many_frames_of_a_flight_and_a_tight_box_serves_none() {
        let kept = flight(20.0, SLACK, 240);
        // The nearest slice is a few meters across, so its box holds the view for the fewest frames.
        assert!(kept[0] <= 60, "{kept:?}");
        assert!(kept[1] <= 24 && kept[2] <= 12, "{kept:?}");
        // The farthest slice's sphere is as wide as the end of the view, so a box with no slack
        // leaves the view no way to move, and the cascade draws every caster in each frame.
        let tight = flight(20.0, 0.0, 240);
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
        let mut cascades = fit(near, 0.0, SLACK);
        let own = cascades.cascades[1].view_proj;
        let maps = layers.plan(&mut cascades, near, MAP, 0b010, &none, false);
        assert_eq!((maps.redrawn, maps.copied), (0, 0b010));
        // The copied depth and the casters over it take one box, seen from where the camera is now.
        assert_eq!(cascades.cascades[1].bounds, held);
        let mut placed = fit(near, 0.0, SLACK).cascades[1];
        placed.place(&held, near, MAP as f32);
        assert_eq!(cascades.cascades[1].view_proj, placed.view_proj);
        assert!(own != placed.view_proj || held == fit(near, 0.0, SLACK).cascades[1].bounds);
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
            let mut cascades = fit(at, turn, SLACK);
            layers
                .plan(&mut cascades, at, MAP, 0b111, &none, false)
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
                let mut cascades = fit(at, 0.0, SLACK);
                let maps = layers.plan(&mut cascades, at, MAP, 0b111, &none, rests);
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
            let mut cascades = fit(at, 0.0, SLACK);
            still.changes().clear();
            let picks = (LevelQuality::default(), (800, 600));
            let maps = still.plan(&mut cascades, at, MAP, 0b111, picks, false, false);
            still.finish(frame, created, built);
            maps.redrawn
        };
        assert_eq!(step(&mut still, 1, true, 0), 0b111);
        assert_eq!(step(&mut still, 2, false, 0), 0b111);
        assert_eq!(step(&mut still, 3, false, 1), 0b111);
        assert_eq!(step(&mut still, 4, false, 2), 0);
    }

    #[test]
    fn only_what_shapes_a_still_caster_makes_the_layers_stale() {
        let at = [0.0, 20.0, 0.0];
        let mut still = StillShadows::default();
        let picks = (LevelQuality::default(), (800, 600));
        let step = |still: &mut StillShadows, picks, changed: bool| {
            let mut cascades = fit(at, 0.0, SLACK);
            still.changes().clear();
            let maps = still.plan(&mut cascades, at, MAP, 0b111, picks, changed, false);
            maps.redrawn
        };
        still.set_shapes([7, 3, 7].into_iter());
        // Each change comes after enough copies for its layers to have paid.
        let mut after = |change: &dyn Fn(&mut StillShadows), picks, changed| {
            still.reset();
            for _ in 0..4 {
                step(&mut still, picks, false);
            }
            change(&mut still);
            step(&mut still, picks, changed)
        };
        assert_eq!(after(&|_| {}, picks, false), 0);
        assert_eq!(after(&|_| {}, picks, true), 0b111);
        assert_eq!(after(&|s| s.note_material(4), picks, false), 0);
        assert_eq!(after(&|s| s.note_material(3), picks, false), 0b111);
        assert_eq!(after(&|s| s.note_texels(), picks, false), 0b111);
        // Another canvas picks other levels of detail.
        for _ in 0..3 {
            step(&mut still, picks, false);
        }
        let wider = (picks.0, (1600, 600));
        assert_eq!(step(&mut still, wider, false), 0b111);
        assert_eq!(step(&mut still, wider, false), 0);
        for _ in 0..LEAST_USES {
            step(&mut still, wider, false);
        }
        // A pass that shapes a caster in every frame leaves nothing to keep.
        for frame in 0..4 {
            still.note_moved();
            let redrawn = if frame == 0 { 0b111 } else { 0 };
            assert_eq!(step(&mut still, wider, false), redrawn, "frame {frame}");
        }
        for _ in 0..REST_DRAWS {
            step(&mut still, wider, false);
        }
        // With no caster that a map shapes, a texture's texels change no shadow. The new layout of
        // the casters that says so draws them all once.
        still.set_shapes(std::iter::empty());
        assert_eq!(step(&mut still, wider, false), 0b111);
        still.note_texels();
        assert_eq!(step(&mut still, wider, false), 0);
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
            let shadow = settings.shadow_frame(&input).unwrap();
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
