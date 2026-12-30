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
//! Only WebGPU has the pass. WebGL2's search reads every place, except in the coarse cascades that
//! need no search on either path.

use null3d_gpu::drawlist::{
    DrawList, NO_TARGET, Op, format, layout as bind_layout, pass_flags, resource_kind, state_flags,
    template,
};
use null3d_gpu::pass_role::{self, PassRole};

use crate::frame::RecordError;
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
            short.parts |= 1 << k | 1 << holds.unwrap_or(k);
            if !cannot_shorten(widest + spare, spare, used[far].texel) {
                short.parts |= 1 << far;
            }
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

/// The ids of the pass's GPU objects.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SunReachIds {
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
    /// The texels along each side of a part, while the pass draws.
    side: Option<u32>,
    /// The parts that the frame's searches read.
    parts: u32,
    /// The cascades whose layers drew after their parts did.
    old: u32,
}

impl SunReachPass {
    pub(crate) fn new(ids: SunReachIds) -> Self {
        Self {
            ids,
            soft: false,
            pipeline: None,
            viewed: None,
            bound: None,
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
        if self.bound != Some(map) {
            list.push(
                Op::CreateBindGroup,
                &[
                    ids.group,
                    bind_layout::SUN_REACH,
                    2,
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
    use crate::shadows::{CascadeDepth, DEFAULT_BLEND, ShadowUniform};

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
        slack: 0.0,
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
