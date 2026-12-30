//! The highest casters in each part of the sun's shadow map, which the soft edges read before their
//! search.
//!
//! A receiver under a light with an angular size searches the shadow map around it for the casters
//! that can hide the light. A caster matters only inside the cone that the light's size opens from
//! the receiver, so a low caster matters close by alone. This pass keeps the depth of the caster
//! nearest to the light in each square of [`BLOCK`] x [`BLOCK`] texels of each cascade. The search
//! takes the four squares around the receiver, and leaves out the places farther away than the
//! highest caster there can matter. It finds the same edge from fewer reads (`sun_soft_limit` in
//! `null3d::shadows`).
//!
//! The map takes parts of layers 1 and 2 of the frame group's shared array
//! ([`crate::light_tables`]), past the area lights' tables. The parts of the cascades that drew
//! draw once the frame's last cascade has, and a cascade that keeps its layer keeps its part. So
//! each part that a search reads holds the same casters as its cascade. The parts of one layer
//! share a render pass: a GPU finishes a cascade's map before a pass that reads it starts, so a
//! pass after each cascade would make each one wait. A part that has never drawn holds zeros, and
//! the search then reads every place.
//! The pass draws nothing in frames without soft edges, whose parts grow old. The first frame with
//! soft edges again therefore draws every cascade, and every part with it
//! (`SceneSettings::shadow_frame`).
//!
//! A search leaves out places only where the texels are fine beside the edge. The far cascades of a
//! long shadow distance have coarse ones, whose edges are the narrowest that the texels draw under
//! all but the highest casters. Where the highest caster around a receiver is that low, the receiver
//! needs no search at all, and takes four reads (`sun_soft_only_narrow`). So [`ShortSearches`] picks
//! the cascades whose receivers save enough by either way, and the parts that they read. The shaders
//! take the same choice from the cascades' uniform block, and no other part draws. A cascade that drew
//! without its part draws the part in the first frame that wants it, and until then the part can be
//! older than its cascade.
//!
//! The pass costs as much as the texels that it reads. A cascade's box holds the whole ball around its
//! part of the camera's view, so most of a map lies beside the view, above it or below it. In parts of
//! more than [`WHOLE_SIDE`] squares a side, a square therefore reads its texels only where the view
//! holds something near its casters ([`Seen`]), and stays 0 elsewhere. What a mirror alone shows there
//! searches every place, and finds the same edge.
//!
//! Only WebGPU has the pass. WebGL2's search reads every place, except in the coarse cascades that
//! need no search on either path.

use null3d_core::culling::Frustum;
use null3d_gpu::drawlist::{
    DrawList, NO_TARGET, Op, buffer_usage, format, layout as bind_layout, pass_flags,
    resource_kind, state_flags, template,
};
use null3d_gpu::pass_role::{self, PassRole};

use crate::bloom::bytes_of;
use crate::camera::Mat4;
use crate::frame::{RecordError, UploadArena};
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};
use crate::shadows::{Cascade, Cascades, MAX_CASCADES, ShadowFrame, ShadowSettings};

/// The texels of the shadow map along each side of a square whose highest caster a texel holds, as
/// in the shaders.
const BLOCK: u32 = 32;
/// Texels along each side of the widest cascade's part: one for each square of the largest map.
const PART: u32 = 128;
/// The layer and the first texel of each cascade's part, as the shaders find them. The area lights'
/// tables hold the first 64 texels of both layers.
const PARTS: [(u32, u32, u32); MAX_CASCADES] =
    [(1, PART, 0), (1, 0, PART), (1, PART, PART), (2, PART, 0)];
/// The first of the layers that hold the parts.
const FIRST_LAYER: u32 = 1;
/// The layers that hold the parts.
pub(crate) const LAYERS: u32 = 2;

const _: () = assert!(crate::light_tables::TABLE_SIZE <= PART);
const _: () = assert!(2 * PART <= crate::cloud_shadow::MAP_SIZE);
const _: () = assert!(std::mem::size_of::<Seen>() == 400);

/// The squares along each side of a part that are few enough to read them all: those of a map of 2,048
/// texels, whose parts take about half a millisecond each on an M3 Max.
const WHOLE_SIDE: u32 = 64;
/// How far a receiver stands from the square whose casters it reads, in squares: the four around the
/// corner nearest to it lie within 1.42 of their middles, and the rest is for a camera that moves on
/// while a cascade keeps its layer.
const SEEN_SQUARES: f32 = 1.5;
/// How far above and below a few of a square's casters its receivers stand, in meters: the crown of a
/// tree over its foot. A receiver farther off searches every place.
const SEEN_SPAN: f32 = 8.0;

/// The largest gap to a caster that widens an edge, in meters: `SUN_SOFT_GAP`.
const GAP: f32 = 100.0;
/// The widest radius of an edge, in meters: `SUN_SOFT_RADIUS`.
const RADIUS: f32 = 0.5;
/// The narrowest radius of an edge, in texels: `SUN_SOFT_LEAST_TEXELS`.
const LEAST_TEXELS: f32 = 1.7;
/// The reach of the widest search, in texels of the cascade that it reads: `SUN_SOFT_WIDE_TEXELS`.
const WIDE_TEXELS: f32 = 5.0;
/// The share of a receiver's places, a third, that its search must leave out on open ground to be
/// worth the pass: 1 over this.
const WORTH: u32 = 3;
/// The widest radius of an edge, in texels of a cascade, under which no receiver of the cascade
/// searches, so none reads a part: `SUN_SOFT_COARSE_TEXELS`.
const COARSE_TEXELS: f32 = 2.0;
/// The taps from which on every receiver searches: `SUN_SOFT_WHOLE_TAPS`.
const WHOLE_TAPS: u32 = 32;
/// The least gap to a caster, in meters, that must leave an edge at its narrowest for a part to be
/// worth the pass: about that of a person's shadow. Under such casters, a receiver takes four reads.
const WORTH_GAP: f32 = 2.0;

/// The cascades whose receivers read the map of the highest casters, and the parts that they read, as
/// masks with one bit for each cascade, the nearest in bit 0.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct ShortSearches {
    /// The cascades whose receivers leave out places, or their whole search.
    pub(crate) receivers: u32,
    /// The cascades whose parts those receivers read.
    pub(crate) parts: u32,
    /// The nearest cascade whose receivers read each cascade's part.
    nearest: [usize; MAX_CASCADES],
}

impl ShortSearches {
    /// Picks the cascades of `cascades` whose receivers leave out enough places on open ground, where
    /// the highest caster is the ground itself and a search leaves out the most, and those whose
    /// receivers leave out the whole search under casters of a useful height (`WORTH_GAP`). The
    /// reaches are the shaders' own (`sun_soft_edge` and `sun_soft_only_narrow`).
    ///
    /// With a `hero` shadow, whose finer tile needs the width of each edge, every receiver searches.
    pub(crate) fn of(cascades: &Cascades, settings: &ShadowSettings, hero: bool) -> Self {
        let used = cascades.used();
        let mut short = Self::default();
        let Some(last) = used.last().filter(|_| settings.is_soft()) else {
            return short;
        };
        let taps = settings.soft_taps;
        let (slope, soft) = widest_edge(settings, last.texel);
        let (middle, wide) = (taps / 3, taps * 2 / 3);
        let narrows = taps < WHOLE_TAPS && !hero;
        for (k, cascade) in used.iter().enumerate() {
            if narrows && soft <= COARSE_TEXELS * cascade.texel {
                continue;
            }
            let slack = LEAST_TEXELS * cascade.texel;
            let widest = soft.max(slack);
            let far = cascade_of_widest_search(used, k, widest);
            let between = (slack * widest).sqrt();
            let spare = slack.max(LEAST_TEXELS * used[far].texel);
            // The middle search lies evenly over its disc, and the widest one along its radius.
            let left_out = left_out(middle, between, slack, cascade.texel, f32::sqrt)
                + left_out(wide, widest + spare, spare, used[far].texel, |share| share);
            let short_enough = left_out * WORTH >= middle + wide;
            // The first cascade whose four squares around a receiver hold its whole search. It tells
            // of the high casters past the squares of a finer one.
            let held =
                |other: &usize| soft + slack <= (0.5 * BLOCK as f32 - 2.0) * used[*other].texel;
            let holds = (k..used.len()).find(held).filter(|_| narrows);
            let narrow = holds.is_some() && slack >= slope * WORTH_GAP;
            if !(short_enough || narrow) {
                continue;
            }
            short.receivers |= 1 << k;
            // A receiver whose wide search leaves the far cascade's box reads its own part.
            let mut parts = 1 << k | 1 << holds.unwrap_or(k);
            if !cannot_shorten(widest + spare, spare, used[far].texel) {
                parts |= 1 << far;
            }
            for part in (0..used.len()).filter(|part| parts & !short.parts & (1 << part) != 0) {
                short.nearest[part] = k;
            }
            short.parts |= parts;
        }
        short
    }
}

/// The tangent of half the light's angular size, and the widest radius of an edge in meters, whose
/// last cascade has texels of `last` meters. The shaders unpack the tangent from a sum that has lost
/// its last bits (`sun_soft_settings`), so it comes from the same sum here. Else the two could pick
/// another cascade for the widest search, and a search would read a part that nobody keeps up.
fn widest_edge(settings: &ShadowSettings, last: f32) -> (f32, f32) {
    let packed = settings.soft();
    let taps = packed.floor();
    let slope = packed - taps;
    (slope, (slope * GAP).min(RADIUS).min(0.5 * taps * last))
}

/// The cascade of `used` that the widest search of cascade `k`'s receivers reads, `widest` meters
/// around them: the first one whose texels are not too fine for that reach.
fn cascade_of_widest_search(used: &[Cascade], k: usize, widest: f32) -> usize {
    let mut far = k;
    while far + 1 < used.len() && used[far].texel * WIDE_TEXELS < widest {
        far += 1;
    }
    far
}

/// True for a search of `reach` meters in a cascade of `texel` meters that reads every place whatever
/// the highest caster, so it asks for no part (`sun_soft_limit`).
fn cannot_shorten(reach: f32, slack: f32, texel: f32) -> bool {
    slack + 2.0 * texel >= reach || reach + 2.0 * texel > 0.5 * BLOCK as f32 * texel
}

/// The places, out of `taps` on a disc of `reach` meters, that a search on open ground leaves out in
/// a cascade of `texel` meters (`sun_soft_limit`). `spread` gives a place's distance from the middle
/// as a share of the reach.
fn left_out(taps: u32, reach: f32, slack: f32, texel: f32, spread: impl Fn(f32) -> f32) -> u32 {
    if cannot_shorten(reach, slack, texel) {
        return 0;
    }
    let limit = slack + 2.0 * texel;
    let places = 0..taps;
    places
        .filter(|&k| reach * spread((k as f32 + 0.5) / taps as f32) > limit)
        .count() as u32
}

/// Where the receivers of each cascade's part stand, laid out as the shader's `Seen` structure.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
struct Seen {
    /// Six planes for each cascade, around the part of the camera's view whose receivers read its
    /// part. Each takes a square's place in the part, counted in squares, a depth and 1, and gives the
    /// meters inside it, wider by [`SEEN_SQUARES`].
    planes: [[[f32; 4]; 6]; MAX_CASCADES],
    /// [`SEEN_SPAN`] in each cascade's depth.
    spans: [f32; MAX_CASCADES],
}

/// Planes that hold everything.
const EVERYWHERE: [[f32; 4]; 6] = [[0.0, 0.0, 0.0, 1.0]; 6];

impl Seen {
    /// The planes for `cascades` with maps of `map_size` texels a side, whose parts serve receivers from
    /// the cascades `nearest` on, behind the camera whose matrix is `view_proj`.
    fn of(
        cascades: &Cascades,
        map_size: u32,
        nearest: [usize; MAX_CASCADES],
        view_proj: &Mat4,
    ) -> Self {
        let side = map_size / BLOCK;
        let mut seen = Self {
            planes: [EVERYWHERE; MAX_CASCADES],
            spans: [0.0; MAX_CASCADES],
        };
        if side <= WHOLE_SIDE {
            return seen;
        }
        let [left, right, bottom, top, ..] = *Frustum::from_view_projection(view_proj).planes();
        for (k, cascade) in cascades.used().iter().enumerate() {
            let [near, far] = ends_of_view(cascades, nearest[k], k);
            let room = SEEN_SQUARES * BLOCK as f32 * cascade.texel;
            seen.planes[k] = [left, right, bottom, top, near, far]
                .map(|plane| in_squares(plane, room, cascade, side));
            seen.spans[k] = SEEN_SPAN * cascade.depth_per_meter;
        }
        seen
    }
}

/// The planes across the camera's view, in meters relative to the camera, between which receivers pick
/// a cascade from `nearest` to `last`.
fn ends_of_view(cascades: &Cascades, nearest: usize, last: usize) -> [[f32; 4]; 2] {
    let [x, y, z] = cascades.forward;
    let length = (x * x + y * y + z * z).sqrt().max(f32::MIN_POSITIVE);
    let from_fitting: f32 = (0..3)
        .map(|k| cascades.forward[k] * cascades.origin[k])
        .sum();
    // A receiver blends into its cascade from the band of the one before.
    let start = nearest.checked_sub(1).map_or(0.0, |before| {
        let before = &cascades.cascades[before];
        // A distance from the camera reaches less far along the view, the least at its corners.
        let along = |corner: &[f32; 3]| {
            let seen: [f32; 3] = std::array::from_fn(|k| corner[k] + cascades.origin[k]);
            let [a, b, c] = seen;
            (x * a + y * b + z * c) / (length * (a * a + b * b + c * c).sqrt())
        };
        let least = match cascades.by_distance {
            true => before.corners[4..].iter().map(along).fold(1.0, f32::min),
            false => 1.0,
        };
        before.band * least
    });
    let end = cascades.cascades[last].end;
    let plane = |sign: f32, offset: f32| [x * sign, y * sign, z * sign, offset].map(|v| v / length);
    [
        plane(1.0, from_fitting - start),
        plane(-1.0, end - from_fitting),
    ]
}

/// `plane`, of unit length over positions relative to the camera, `room` meters wider, over a place in
/// `cascade`'s part of `side` squares a side and a depth.
fn in_squares(plane: [f32; 4], room: f32, cascade: &Cascade, side: u32) -> [f32; 4] {
    let m = &cascade.view_proj;
    // The box's axes are square to each other, so a step along one moves the position along its row
    // of the matrix alone.
    let over_clip: [f32; 3] = std::array::from_fn(|k| {
        let row = [m[k], m[4 + k], m[8 + k]];
        let square: f32 = row.iter().map(|v| v * v).sum();
        let along: f32 = row.iter().zip(&plane).map(|(a, b)| a * b).sum();
        along / square
    });
    let [x, y, depth] = over_clip;
    let at_middle = plane[3] + room - x * m[12] - y * m[13] - depth * m[14];
    let step = 2.0 / side as f32;
    // Clip space runs from -1 to 1 across the part, with y up.
    [x * step, -y * step, depth, at_middle - x + y]
}

/// The ids of the pass's GPU objects.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SunReachIds {
    /// The uniform buffer of where the receivers stand.
    pub(crate) buffer: u32,
    /// The views of the layers that hold the parts, at this id and the next.
    pub(crate) views: u32,
    /// The bind group of the shadow map.
    pub(crate) group: u32,
    /// The sampler that reads the shadow map's own texels.
    pub(crate) sampler: u32,
}

/// The pass that keeps the highest casters of each cascade, and its GPU objects.
#[derive(Debug)]
pub(crate) struct SunReachPass {
    ids: SunReachIds,
    /// True in a frame whose sun draws soft edges.
    soft: bool,
    /// The pass's pipeline, once a light has drawn soft edges.
    pipeline: Option<u32>,
    /// The array whose layers the views show, and its generation.
    viewed: Option<(u32, u32)>,
    /// The shadow map that the group binds.
    bound: Option<u32>,
    /// True once the uniform buffer exists, and what it holds.
    made: bool,
    seen: Option<Seen>,
    /// The texels along each side of a part, while the pass draws.
    side: Option<u32>,
    /// The parts that the frame's searches read.
    parts: u32,
    /// The cascades whose layers drew after their parts did.
    old: u32,
}

impl SunReachPass {
    /// Bytes a frame may copy into its arena.
    pub(crate) const UPLOAD_BYTES: usize = std::mem::size_of::<Seen>();

    pub(crate) fn new(ids: SunReachIds) -> Self {
        Self {
            ids,
            soft: false,
            pipeline: None,
            viewed: None,
            bound: None,
            made: false,
            seen: None,
            side: None,
            parts: 0,
            old: 0,
        }
    }

    /// Asks `pipelines` for the pass's pipeline from the first frame with `soft` edges on, and
    /// draws in frames with them alone. True once a frame has asked, and the shared array needs room
    /// for the parts from then on.
    pub(crate) fn request_pipeline(&mut self, pipelines: &mut PipelineCache, soft: bool) -> bool {
        self.soft = soft;
        if soft && self.pipeline.is_none() {
            self.pipeline = Some(pipelines.id(PipelineKey {
                template: template::SUN_REACH,
                permutation: 0,
                vertex_format: 0,
                color_format: format::RGBA16_FLOAT,
                depth_format: format::NONE,
                samples: 1,
                state: state_flags::CULL_NONE | state_flags::NO_DEPTH_TEST,
                bias: DepthBias::NONE,
            }));
        }
        self.pipeline.is_some()
    }

    /// Makes what the frame's draws bind: the views of the shared `array`, of `size` texels a side,
    /// and the group of the shadow map `map`, which `remade` says the frame made again. Also draws the
    /// parts that the searches of `shadow` read and that are older than cascades which keep their
    /// layers in this frame. The pass draws nothing without soft edges, while its pipeline is not
    /// `built`, or while the array or the shadow map has no room for it.
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        array: Option<((u32, u32), u32)>,
        (map, remade): (u32, bool),
        shadow: Option<&ShadowFrame>,
        built: impl Fn(u32) -> bool,
    ) -> Result<(), RecordError> {
        self.side = None;
        let ids = self.ids;
        if remade {
            self.bound = None;
        }
        // A cascade that draws in this frame leaves its part old, unless the part draws too.
        self.old |= shadow.map_or(0, |shadow| shadow.drawn);
        let (Some((array, size)), Some(shadow), true) =
            (array, shadow, self.soft && self.pipeline.is_some_and(built))
        else {
            return Ok(());
        };
        let side = shadow.settings.map_size / BLOCK;
        if size < 2 * PART || !(2..=PART).contains(&side) {
            return Ok(());
        }
        if self.viewed != Some(array) {
            for layer in 0..LAYERS {
                if self.viewed.is_some() {
                    list.push(Op::DestroyTexture, &[ids.views + layer])?;
                }
                list.push(
                    Op::CreateTextureView,
                    &[ids.views + layer, array.0, 0, FIRST_LAYER + layer],
                )?;
            }
            self.viewed = Some(array);
        }
        if !self.made {
            let usage = buffer_usage::UNIFORM | buffer_usage::COPY_DST;
            list.push(
                Op::CreateBuffer,
                &[ids.buffer, Self::UPLOAD_BYTES as u32, usage],
            )?;
            self.made = true;
        }
        if self.bound != Some(map) {
            list.push(
                Op::CreateBindGroup,
                &[
                    ids.group,
                    bind_layout::SUN_REACH,
                    3,
                    0,
                    resource_kind::TEXTURE,
                    map,
                    0,
                    0,
                    1,
                    resource_kind::SAMPLER,
                    ids.sampler,
                    0,
                    0,
                    2,
                    resource_kind::BUFFER,
                    ids.buffer,
                    0,
                    Self::UPLOAD_BYTES as u32,
                ],
            )?;
            self.bound = Some(map);
        }
        self.side = Some(side);
        self.parts = shadow.short_searches().parts;
        let kept = self.old & self.parts & !shadow.drawn;
        self.old &= !self.parts;
        self.record(list, kept)
    }

    /// Writes where the receivers of `shadow` stand, in a frame whose pass draws. The queue takes the
    /// values before the frame's passes, so the parts that [`Self::prepare`] drew read them too.
    pub(crate) fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        shadow: &ShadowFrame,
    ) -> Result<(), RecordError> {
        if self.side.is_none() {
            return Ok(());
        }
        let nearest = shadow.short_searches().nearest;
        let (size, view_proj) = (shadow.settings.map_size, &shadow.shading.view_proj);
        let seen = Seen::of(&shadow.cascades, size, nearest, view_proj);
        if self.seen != Some(seen) {
            let (at, bytes) = arena.push(bytes_of(&seen))?;
            list.push(Op::WriteBuffer, &[self.ids.buffer, 0, at, bytes])?;
            self.seen = Some(seen);
        }
        Ok(())
    }

    /// Records the parts of `cascades`, a bit for each cascade that the passes before drew, that the
    /// frame's searches read, in one render pass for each layer that holds some of them.
    pub(crate) fn record(&self, list: &mut DrawList, cascades: u32) -> Result<(), RecordError> {
        let (Some(side), Some(pipeline)) = (self.side, self.pipeline) else {
            return Ok(());
        };
        let zero = 0f32.to_bits();
        for place in 0..LAYERS {
            let mut began = false;
            for (cascade, &(layer, x, y)) in PARTS.iter().enumerate() {
                if cascades & self.parts & (1 << cascade) == 0 || layer != FIRST_LAYER + place {
                    continue;
                }
                if !began {
                    list.push(
                        Op::BeginRenderPass,
                        &[
                            self.ids.views + place,
                            NO_TARGET,
                            NO_TARGET,
                            zero,
                            zero,
                            zero,
                            zero,
                            zero,
                            pass_flags::STORE_COLOR,
                            pass_role::label(PassRole::SunReach, place),
                        ],
                    )?;
                    list.push(Op::SetPipeline, &[pipeline])?;
                    list.push(Op::SetBindGroup, &[0, self.ids.group, 0])?;
                    began = true;
                }
                list.push(Op::SetViewport, &[x, y, side, side, zero, 1f32.to_bits()])?;
                list.push(Op::Draw, &[3, 1, 3 * cascade as u32, 0])?;
            }
            if began {
                list.push(Op::EndRenderPass, &[])?;
            }
        }
        Ok(())
    }

    /// Forgets the GPU's objects after the thread that draws replaced the GPU.
    pub(crate) fn reset_gpu(&mut self) {
        *self = Self {
            pipeline: self.pipeline,
            ..Self::new(self.ids)
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::{Lens, Perspective, multiply};
    use crate::shadows::{CascadeDepth, DEFAULT_BLEND, ShadowUniform, fit_cascades};

    /// A light without an angular size.
    const HARD: ShadowSettings = ShadowSettings {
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

    /// The choice for cascades of `texels` meters a texel, under a light as wide as the sun with
    /// High's taps, as the masks of the receivers and of the parts.
    fn picked(texels: &[f32]) -> (u32, u32) {
        masks(texels, 24)
    }

    fn masks(texels: &[f32], soft_taps: u32) -> (u32, u32) {
        let (cascades, settings) = soft(texels);
        let settings = ShadowSettings {
            soft_taps,
            ..settings
        };
        let short = ShortSearches::of(&cascades, &settings, false);
        (short.receivers, short.parts)
    }

    fn masks_with_hero(texels: &[f32]) -> (u32, u32) {
        let (cascades, settings) = soft(texels);
        let short = ShortSearches::of(&cascades, &settings, true);
        (short.receivers, short.parts)
    }

    fn soft(texels: &[f32]) -> (Cascades, ShadowSettings) {
        let mut cascades = Cascades {
            count: texels.len(),
            ..Cascades::default()
        };
        for (cascade, &texel) in cascades.cascades.iter_mut().zip(texels) {
            cascade.texel = texel;
        }
        let settings = ShadowSettings {
            angular_size: 0.0093,
            soft_taps: 24,
            ..HARD
        };
        (cascades, settings)
    }

    #[test]
    fn the_uniform_block_holds_the_choice_beside_the_count() {
        let (cascades, settings) = soft(&[0.02, 0.095, 0.4]);
        let uniform = ShadowUniform::new(&cascades, &settings, CascadeDepth::default(), false);
        assert_eq!(uniform.forward[3], 3.0 + 3.0 / 16.0);
    }

    #[test]
    fn fine_texels_search_less() {
        assert_eq!(picked(&[0.01, 0.049]), (0b11, 0b11));
        assert_eq!(masks(&[0.01, 0.049], 32), (0b11, 0b11));
    }

    /// The first three cascades of a long shadow distance draw the narrowest edge under casters up to
    /// 8, 17 and 33 m, so their receivers ask for the highest one. No edge of the last cascade passes 2
    /// of its texels, so its receivers never search, and its part would take a pass of its own.
    #[test]
    fn a_long_shadow_distance_asks_for_casters_that_widen_an_edge() {
        assert_eq!(picked(&[0.022, 0.047, 0.09, 0.245]), (0b0111, 0b0111));
    }

    /// With the most taps every receiver searches. The widest search reads the last cascade there,
    /// whose texels leave out no place, and the middle one of the first cascade leaves out too few to
    /// pay for a pass.
    #[test]
    fn the_most_taps_search_every_place_of_a_long_shadow_distance() {
        assert_eq!(masks(&[0.022, 0.047, 0.09, 0.245], 32), (0, 0));
    }

    /// A hero shadow makes every receiver search, so a part pays only where a search leaves out enough.
    #[test]
    fn a_hero_shadow_asks_for_no_part_that_only_the_narrowest_edge_reads() {
        assert_eq!(masks_with_hero(&[0.022, 0.047, 0.09, 0.245]), (0, 0));
        assert_eq!(masks_with_hero(&[0.01, 0.049]), (0b11, 0b11));
    }

    #[test]
    fn a_receiver_s_wide_search_wants_the_part_of_the_cascade_that_it_reads() {
        // The squares of the first cascade are too small to hold a whole search, and those of the
        // second hold it for both.
        assert_eq!(picked(&[0.02, 0.095, 0.4]), (0b011, 0b011));
        // The coarse second cascade needs no search here, and still tells the first one's receivers
        // of high casters.
        assert_eq!(picked(&[0.02, 0.3]), (0b01, 0b11));
        // Without the short cut for narrow edges, the second cascade's own searches leave out too few
        // places for a part, but the first one's receivers read it.
        assert_eq!(masks(&[0.02, 0.095, 0.4], 32), (0b001, 0b011));
    }

    /// The squares of a cascade hold 14 texels on each side of a receiver, and a whole search here
    /// covers 46.5 cm and 1.7 texels. So from texels of 3.78 cm on, a cascade's own part is enough.
    /// Below that, its receivers also read the next cascade's. The shaders draw the same line.
    #[test]
    fn the_squares_of_a_cascade_hold_14_texels_of_a_search() {
        assert_eq!(picked(&[0.0379, 0.3]), (0b01, 0b01));
        assert_eq!(picked(&[0.0377, 0.3]), (0b01, 0b11));
    }

    /// An edge passes its least width under a caster of 1.3 m in texels of 3.5 mm, so most receivers
    /// of the first cascade would still search, and that search leaves out too few places.
    #[test]
    fn texels_too_fine_for_a_narrow_edge_ask_for_no_part() {
        assert_eq!(picked(&[0.0035, 0.1]), (0b10, 0b10));
    }

    /// The widest radius of an edge and the cascade that the widest search of the first cascade's
    /// receivers reads, by the steps of `sun_soft_settings` and `sun_soft_edge` on the uniform block's
    /// own numbers. The texts of the two are checked below.
    fn as_the_shaders_do(uniform: &ShadowUniform) -> (f32, usize) {
        let count = uniform.forward[3] as usize;
        let taps = uniform.origin[3].floor();
        let slope = uniform.origin[3] - taps;
        let texels = uniform.texels;
        let radius = (slope * GAP)
            .min(RADIUS)
            .min(0.5 * taps * texels[count - 1]);
        let widest = radius.max(LEAST_TEXELS * texels[0]);
        let mut wide = 0;
        for k in 1..count {
            if k == wide + 1 && texels[wide] * WIDE_TEXELS < widest {
                wide = k;
            }
        }
        (radius, wide)
    }

    /// The choice must be the shaders' to the last bit. A search that reads a part which the core did
    /// not ask for reads an old one, and can leave out a caster.
    #[test]
    fn the_core_and_the_shaders_send_the_widest_search_to_the_same_cascade() {
        let around = |texel: f32| (-3000..3000).map(move |step| texel * (1.0 + step as f32 * 1e-7));
        // Around the texel where the widest edge covers the search's texels, by the light's size, and
        // by the last cascade's texels, which hold no wide edge when they are fine.
        for soft_taps in [16, 24, 32] {
            let fine = 0.0001 * soft_taps as f32;
            for (first, middle, last) in [(0.02, 0.093, 0.4), (0.001, fine, 0.001)] {
                let mut picked = [0; 3];
                for middle in around(middle) {
                    let (cascades, settings) = soft(&[first, middle, last]);
                    let settings = ShadowSettings {
                        soft_taps,
                        ..settings
                    };
                    let uniform =
                        ShadowUniform::new(&cascades, &settings, CascadeDepth::default(), false);
                    let (_, radius) = widest_edge(&settings, last);
                    let widest = radius.max(LEAST_TEXELS * first);
                    let far = cascade_of_widest_search(cascades.used(), 0, widest);
                    assert_eq!((radius, far), as_the_shaders_do(&uniform), "{middle}");
                    picked[far] += 1;
                }
                // The band holds the change from one cascade to the next.
                assert!(picked[1] > 0 && picked[2] > 0, "{picked:?}");
            }
        }
    }

    /// The shader's `may_show`: true where a receiver may stand in the column over the square at `place`
    /// of cascade `k`'s part, between two depths.
    fn shows(seen: &Seen, k: usize, place: [f32; 2], top: f32, bottom: f32) -> bool {
        let (mut enters, mut leaves) = (0f32, 1f32);
        for [x, y, depth, offset] in seen.planes[k] {
            let at = |z: f32| x * place[0] + y * place[1] + depth * z + offset;
            let (above, below) = (at(top), at(bottom));
            if above < 0.0 && below < 0.0 {
                return false;
            }
            if above < 0.0 {
                enters = enters.max(above / (above - below));
            }
            if below < 0.0 {
                leaves = leaves.min(above / (above - below));
            }
        }
        enters <= leaves
    }

    const FOV: f32 = 45.0;
    const ASPECT: f32 = 1.75;

    /// A camera that looks `down` degrees below the horizon and `yaw` around it, in a scene whose
    /// shadows reach 600 m: its axes to the right, up and back, its matrix and its cascades.
    fn flight(
        down: f32,
        yaw: f32,
        light: [f32; 3],
        map_size: u32,
    ) -> ([[f32; 3]; 3], Mat4, Cascades, ShadowSettings) {
        let ((s, c), (sy, cy)) = (down.to_radians().sin_cos(), yaw.to_radians().sin_cos());
        let axes = [[cy, 0.0, -sy], [-sy * s, c, -cy * s], [sy * c, s, cy * c]];
        let camera: [f32; 12] =
            std::array::from_fn(|k| if k % 4 == 3 { 0.0 } else { axes[k % 4][k / 4] });
        let lens = Lens::Perspective(Perspective {
            fov_degrees: FOV,
            near: 0.3,
            far: 4000.0,
            shift: [0.0; 2],
        });
        let settings = ShadowSettings {
            cascades: 4,
            map_size,
            distance: 600.0,
            angular_size: 0.0093,
            soft_taps: 24,
            ..HARD
        };
        let view = std::array::from_fn(|k| match (k / 4, k % 4) {
            (3, 3) => 1.0,
            (3, _) | (_, 3) => 0.0,
            (column, row) => axes[row][column],
        });
        let across = 1.0 / (FOV / 2.0).to_radians().tan();
        let mut projection = [0.0; 16];
        (projection[0], projection[5]) = (across / ASPECT, across);
        (projection[11], projection[14]) = (-1.0, 0.3);
        let cascades = fit_cascades(&camera, [0.0; 3], &lens, ASPECT, light, &settings);
        (axes, multiply(&projection, &view), cascades, settings)
    }

    /// The square of a part under a position relative to the camera, not rounded, and its depth.
    fn square_at(cascade: &Cascade, side: u32, p: [f32; 3]) -> [f32; 3] {
        let m = &cascade.view_proj;
        let clip: [f32; 3] =
            std::array::from_fn(|k| m[k] * p[0] + m[4 + k] * p[1] + m[8 + k] * p[2] + m[12 + k]);
        let half = side as f32 / 2.0;
        [(clip[0] + 1.0) * half, (1.0 - clip[1]) * half, clip[2]]
    }

    const LIGHTS: [[f32; 3]; 3] = [
        [0.48, -0.64, -0.6],
        [0.0, -1.0, 0.0],
        [-0.936, -0.28, 0.2136],
    ];

    /// A pixel that finds a square of its four at 0 searches every place, so a square that a pixel of
    /// the view reads must have drawn, wherever its casters stand within the span.
    #[test]
    fn the_squares_that_the_view_s_receivers_read_all_draw() {
        let mut random = 1u32;
        let mut next = || {
            random = random.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (random >> 8) as f32 / 16_777_216.0
        };
        let mut read = [0; MAX_CASCADES];
        for light in LIGHTS {
            for (down, yaw) in [(0.0, 0.0), (35.0, 130.0), (80.0, 250.0)] {
                let (axes, view_proj, cascades, settings) = flight(down, yaw, light, 4096);
                let short = ShortSearches::of(&cascades, &settings, false);
                assert_eq!((short.parts, short.nearest), (0b0111, [0, 0, 2, 0]));
                let seen = Seen::of(&cascades, 4096, short.nearest, &view_proj);
                for _ in 0..4000 {
                    let distance = 220.0 * next().powi(2);
                    let across = (FOV / 2.0).to_radians().tan();
                    let (x, y) = ((2.0 * next() - 1.0) * across, (2.0 * next() - 1.0) * across);
                    let ray = [x * ASPECT, y, -1.0];
                    let length = ray.iter().map(|v| v * v).sum::<f32>().sqrt();
                    let p: [f32; 3] = std::array::from_fn(|k| {
                        (0..3).map(|a| axes[a][k] * ray[a]).sum::<f32>() * distance / length
                    });
                    // Its cascade, and the next one in the band.
                    let own = cascades
                        .used()
                        .iter()
                        .position(|c| distance < c.end)
                        .unwrap();
                    let last = own + usize::from(distance > cascades.cascades[own].band);
                    for k in (own..=last)
                        .chain((own == 0).then_some(1))
                        .filter(|&k| k < 3)
                    {
                        let cascade = &cascades.cascades[k];
                        let [column, row, depth] = square_at(cascade, 128, p);
                        let casters = depth + (2.0 * next() - 1.0) * seen.spans[k];
                        let (top, bottom) = (casters + seen.spans[k], casters - seen.spans[k]);
                        for (dx, dy) in [(-0.5, -0.5), (0.5, -0.5), (-0.5, 0.5), (0.5, 0.5)] {
                            let place = [column.round() + dx, row.round() + dy];
                            let drew = shows(&seen, k, place, top.min(1.0), bottom.max(0.0));
                            assert!(drew, "part {k}, {distance} m, {light:?}, {down}");
                            read[k] += 1;
                        }
                    }
                }
            }
        }
        assert!(read[..3].iter().all(|&read| read > 10_000), "{read:?}");
    }

    /// The share of the squares of each part that read their texels, over ground `height` meters below
    /// a camera.
    fn share(down: f32, height: f32, light: [f32; 3], map_size: u32) -> [f32; 3] {
        let (_, view_proj, cascades, settings) = flight(down, 30.0, light, map_size);
        let short = ShortSearches::of(&cascades, &settings, false);
        let seen = Seen::of(&cascades, map_size, short.nearest, &view_proj);
        let side = map_size / BLOCK;
        std::array::from_fn(|k| {
            let cascade = &cascades.cascades[k];
            // The depth of the ground over a square, from three places on the ground.
            let [a, b, c] = [[0.0, 0.0], [9.0, 0.0], [0.0, 9.0]]
                .map(|[x, z]| square_at(cascade, side, [x, -height, z]));
            let (ux, uy, uz) = (b[0] - a[0], b[1] - a[1], b[2] - a[2]);
            let (vx, vy, vz) = (c[0] - a[0], c[1] - a[1], c[2] - a[2]);
            let turn = ux * vy - uy * vx;
            let drawn = (0..side * side).filter(|at| {
                let place = [(at % side) as f32 + 0.5, (at / side) as f32 + 0.5];
                let (dx, dy) = (place[0] - a[0], place[1] - a[1]);
                let (s, t) = ((dx * vy - dy * vx) / turn, (dy * ux - dx * uy) / turn);
                let ground = a[2] + s * uz + t * vz;
                // Ground past the box's far face draws no caster into it.
                let (top, bottom) = match ground > 0.0 {
                    true => (ground + seen.spans[k], ground - seen.spans[k]),
                    false => (1.0, 0.0),
                };
                shows(&seen, k, place, top.min(1.0), bottom.max(0.0))
            });
            drawn.count() as f32 / (side * side) as f32
        })
    }

    /// The pass costs as much as the texels that it reads, so most squares of a large map must stay
    /// out. A map of 2,048 texels draws them all, which serves its mirrors too.
    #[test]
    fn a_large_map_draws_few_squares_and_a_smaller_one_all() {
        for (down, height) in [(5.0, 40.0), (20.0, 90.0), (25.0, 170.0), (2.0, 1.7)] {
            for light in LIGHTS {
                let shares = share(down, height, light, 4096);
                println!("{down} degrees down, {height} m up, {light:?}: {shares:?}");
                assert!(shares.iter().all(|&share| share < 0.5), "{shares:?}");
                assert_eq!(share(down, height, light, 2048), [1.0; 3]);
            }
        }
    }

    #[test]
    fn hard_edges_search_nothing() {
        assert_eq!(
            ShortSearches::of(&soft(&[0.01, 0.049]).0, &HARD, false),
            ShortSearches::default()
        );
    }

    #[test]
    fn the_choice_takes_the_reaches_of_the_shaders() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../null3d-shaders/wgsl/lib/shadows.wgsl"
        );
        let shaders = std::fs::read_to_string(path).unwrap();
        for (name, value) in [
            ("GAP", GAP),
            ("RADIUS", RADIUS),
            ("LEAST_TEXELS", LEAST_TEXELS),
            ("WIDE_TEXELS", WIDE_TEXELS),
            ("BLOCK", BLOCK as f32),
            ("COARSE_TEXELS", COARSE_TEXELS),
            ("WHOLE_TAPS", WHOLE_TAPS as f32),
        ] {
            let line = format!("const SUN_SOFT_{name}: f32 = {value:?};");
            assert!(shaders.contains(&line), "{line}");
        }
        for text in [
            "u32(soft.y) / 3u, 0.5)",
            "u32(soft.y) * 2u / 3u, 1.0)",
            // The mask that the cascades' uniform block holds in sixteenths beside their count.
            "(u32(shadows.cascades.forward.w * 16.0) >> cascade) & 1u",
            // The widest radius of an edge, and the cascade that the widest search reads.
            "let taps = floor(packed);\n    let slope = packed - taps;",
            "min(min(slope * SUN_SOFT_GAP, SUN_SOFT_RADIUS), 0.5 * taps * shadows.cascades.texels[last])",
            "if k == wide + 1u && k > cascade && shadows.cascades.texels[wide] * SUN_SOFT_WIDE_TEXELS < widest {",
            // What the squares around a receiver hold.
            "let held = (0.5 * SUN_SOFT_BLOCK - 2.0) * texel;",
            "if soft.z + least <= held {",
            "soft.z + least > (0.5 * SUN_SOFT_BLOCK - 2.0) * shadows.cascades.texels[k]",
            // A receiver searches with the most taps, and with a hero shadow.
            "if soft.y >= SUN_SOFT_WHOLE_TAPS || shadows.hero.params.w >= 0.5 {",
        ] {
            assert!(shaders.contains(text), "{text}");
        }
    }
}
