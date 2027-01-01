//! Custom effects: full-screen passes of the sketch's own WGSL, between the scene passes and
//! bloom (see [`crate::frame_graph`]). Each effect draws one triangle over a target of its own,
//! which holds HDR color, after the exposure and before the tone curve. It reads the color that
//! the pass before it left: the scene color, or the target of the effect before it. Bloom and the
//! final pass then read the last effect's target. Effects run only on the HDR path.
//!
//! The effects run in the order the sketch gives them, one pass each. The render graph lets their
//! targets share memory: an effect's target lives until the next effect has read it, so two
//! textures serve any number of effects.
//!
//! An effect that reads the scene's depth binds the depth target after its color: as plain floats
//! on one sample, or a multisampled texture whose sample 0 it reads, on WebGPU with MSAA. WebGL2
//! reads a copy of one sample that the backend keeps. An effect that reads no depth binds a blank
//! texture there, so the scene's render pass need not store its depth.
//!
//! Each effect's block of the uniform buffer holds the render size, the targets' size, the clock,
//! the inverse of the camera's projection and the effect's uniforms. A frame uploads a block only
//! when it changed, so effects whose uniforms stay still upload nothing.
//!
//! An effect's WGSL can declare textures of its own, as a custom material's can ([`EffectMaps`]):
//! the effect binds them in a second bind group of the material maps' layout, and their layers
//! take the last floats of its uniforms. Such an effect draws in a pass of its own: it never joins
//! a group, and nothing folds it into the final pass.
//!
//! Effects can also join: a group of them draws in one pass, with a shader that the engine joins
//! from the effects' pieces at run time (`effect_group.wgsl`), which the sketch's thread gives a
//! template of its own ([`EffectJoins`]). A group binds the whole uniform buffer, and each of its
//! effects reads the block at its own place. A group draws once its pipeline is built; until then
//! its effects draw one pass each, so no frame waits for it. A pass of the frame, a lone effect or
//! a group, is a [`Unit`].

use null3d_gpu::drawlist::{
    DrawList, Op, format, layout as bind_layout, permutation, resource_kind, state_flags,
    texture_usage, view,
};

use null3d_core::handle::Handle;

use crate::bloom::bytes_of;
use crate::camera::Mat4;
use crate::frame::{RecordError, SceneSettings, UploadArena, create_shared_objects};
use crate::frame_graph::{Planned, SCENE_DEPTH};
use crate::frame_step::CompileCache;
use crate::graph::{Pass, PassKind, RenderScale, Size, Target};
use crate::id_table::IdRow;
use crate::materials::MAP_SLOTS;
use crate::pipelines::{DepthBias, KeptPipeline, PipelineCache, PipelineKey};
use crate::textures::TextureStore;
use crate::triangle_pass::draw_triangle;

/// The most effects that run at once.
pub const MAX_EFFECTS: usize = 8;

/// The floats of an effect's uniforms: eight `vec4f`s, as the shader build packs them.
pub const EFFECT_FLOATS: usize = 32;

/// The format of the effects' targets: HDR color, as the scene color holds it.
pub(crate) const FORMAT: u32 = format::RGBA16_FLOAT;

/// Bytes between two effects' blocks in the uniform buffer: the offset alignment that bind groups
/// need for a buffer range.
pub(crate) const BLOCK: usize = 256;

/// The identity matrix, the inverse projection of a frame without a camera.
pub(crate) const IDENTITY: Mat4 = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

/// The most textures that an effect's WGSL declares, as the shader build allows a custom
/// material's.
pub const MAX_TEXTURES: usize = 6;

/// The textures that an effect's or a full-screen pass's WGSL samples, and the bind group that
/// binds them, which the scene settings find each frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EffectMaps {
    /// The texture of each slot, in the order the WGSL declares them, or [`Handle::NONE`].
    pub textures: [Handle; MAX_TEXTURES],
    /// The GPU id of the bind group of the material maps' layout that binds them, or 0 while the
    /// WGSL declares none.
    pub group: u32,
    /// The views whose targets the textures show, as a mask of their places: the pass that draws
    /// with them reads those targets.
    pub views: u32,
}

impl Default for EffectMaps {
    fn default() -> Self {
        Self::NONE
    }
}

impl EffectMaps {
    /// No textures.
    pub const NONE: Self = Self {
        textures: [Handle::NONE; MAX_TEXTURES],
        group: 0,
        views: 0,
    };

    /// True when the WGSL declares textures, which bind in a group of their own.
    pub fn any(&self) -> bool {
        self.textures.iter().any(|texture| !texture.is_none())
    }

    /// The float of the values that holds the layer of texture `slot`: from the last one down.
    pub const fn layer_float(slot: usize) -> usize {
        EFFECT_FLOATS - 1 - slot
    }
}

/// One effect, as the sketch sets it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Effect {
    /// The render pipeline template of the effect's compiled WGSL.
    pub template: u32,
    /// True when the effect reads the scene's depth.
    pub depth: bool,
    /// The level of bloom's chain that the effect reads, from 0 for the narrowest, or `None` for
    /// none. An effect that reads a level draws in a pass of its own.
    pub bloom: Option<u32>,
    /// The effect's uniforms, where the shader build placed each, and its textures' layers in the
    /// last floats.
    pub values: [f32; EFFECT_FLOATS],
    /// The textures that the effect samples.
    pub maps: EffectMaps,
}

/// An effect's block, as `effect.wgsl` lays out its `EffectBlock` struct.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Block {
    pub(crate) size: [f32; 4],
    pub(crate) clock: [f32; 4],
    pub(crate) inverse_projection: Mat4,
    pub(crate) values: [f32; EFFECT_FLOATS],
    /// The output's size and its texture's height, and 1 for a full-screen pass of the render
    /// graph, or zeros for an effect, whose output has the input image's sizes.
    pub(crate) drawn: [f32; 4],
    /// The scale and the offset that place the image's place in the bloom level's texture.
    pub(crate) bloom: [f32; 4],
}

pub(crate) const BLOCK_BYTES: usize = std::mem::size_of::<Block>();
const _: () = assert!(BLOCK_BYTES <= BLOCK);

/// Bytes of the uniform buffer: a block for each effect that can run.
pub(crate) const BUFFER_BYTES: usize = MAX_EFFECTS * BLOCK;

/// How the sketch joins its effects: the group that starts at each place, and the effects that
/// fold into the final pass. The sketch's thread decides both, and makes their shaders' templates.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EffectJoins {
    /// The group that starts at each place: how many effects it holds and the template of its
    /// joined shader. A place where no group starts holds `(0, 0)`.
    pub groups: [(u8, u32); MAX_EFFECTS],
    /// The place of the first effect that folds into the final pass, with the template of the
    /// final pass's fold build, or `None`. Every effect from that place on folds.
    pub fold: Option<(u8, u32)>,
}

impl EffectJoins {
    /// The group that starts at `place` among `count` effects, as its length and template: one
    /// that holds at least two effects and ends by the last one, or `None`.
    pub(crate) fn group_at(&self, place: usize, count: usize) -> Option<(usize, u32)> {
        let (len, template) = *self.groups.get(place)?;
        let len = usize::from(len);
        (template != 0 && len >= 2 && place + len <= count).then_some((len, template))
    }

    /// The fold among `count` effects: its first place and template, when it starts at a place
    /// that holds an effect.
    pub(crate) fn fold_of(&self, count: usize) -> Option<(usize, u32)> {
        self.fold
            .map(|(first, template)| (usize::from(first), template))
            .filter(|&(first, template)| template != 0 && first < count)
    }
}

/// A pass of the effects in a frame: one effect, or a group that draws as one, from the place of
/// its first effect.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Unit {
    pub(crate) first: u8,
    pub(crate) len: u8,
}

impl Unit {
    /// The places of the unit's effects.
    pub(crate) fn places(self) -> std::ops::Range<usize> {
        usize::from(self.first)..usize::from(self.first) + usize::from(self.len)
    }
}

/// The GPU objects of the effects, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct EffectIds {
    /// The uniform buffer of every effect's block.
    pub(crate) buffer: u32,
    /// The linear sampler that effects read their color with.
    pub(crate) sampler: u32,
    /// The bind group of each effect, from this id on, then of the group that starts at each
    /// place: [`EffectPass::GROUPS`] in all.
    pub(crate) first_group: u32,
    /// The texture of one texel that effects which read no depth bind in its place.
    pub(crate) blank_depth: u32,
    /// The texture of one texel that effects which read a level of bloom that the frame does not
    /// draw bind in its place.
    pub(crate) blank_bloom: u32,
}

impl EffectIds {
    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            buffer: ids.buffers(1),
            sampler: ids.samplers(1),
            first_group: ids.groups(EffectPass::GROUPS),
            blank_depth: ids.textures(1),
            blank_bloom: ids.textures(1),
        }
    }
}

/// What an effect reads: its color's texture, the depth texture or the blank one, and the bloom
/// level's texture or the blank one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Sources {
    pub(crate) color: u32,
    pub(crate) depth: u32,
    pub(crate) bloom: (u32, u32),
}

/// What an effect reads of bloom's chain: the textures of the two levels between which its level
/// lies, or 0 while the frame does not draw them, the second one's share, and the scale and offset
/// that place the image's place in the first.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct EffectBloom {
    pub(crate) textures: (u32, u32),
    pub(crate) next: f32,
    pub(crate) map: [f32; 4],
}

/// The pipeline of an effect: one triangle into its target.
const fn pipeline(template: u32, multisampled: bool) -> PipelineKey {
    PipelineKey {
        template,
        permutation: if multisampled {
            permutation::DEPTH_MULTISAMPLED
        } else {
            0
        },
        vertex_format: 0,
        color_format: FORMAT,
        depth_format: format::NONE,
        samples: 1,
        state: state_flags::CULL_NONE,
        bias: DepthBias::NONE,
    }
}

/// The effects' GPU objects and what the GPU holds of them.
#[derive(Debug)]
pub(crate) struct EffectPass {
    ids: EffectIds,
    /// True when the scene's depth is multisampled and the shaders read it as such: on WebGPU
    /// with MSAA.
    multisampled_depth: bool,
    /// Each effect's pipeline.
    pipelines: [KeptPipeline; MAX_EFFECTS],
    /// The pipeline of the group that starts at each place.
    group_pipelines: [KeptPipeline; MAX_EFFECTS],
    created: bool,
    /// The block that each effect's part of the buffer holds, or `None` before its upload.
    uploaded: [Option<Block>; MAX_EFFECTS],
    /// What the bind group of each lone effect, then of each group, reads, with its layout, or
    /// `None` before the group exists.
    bound: [Option<(Sources, u32)>; 2 * MAX_EFFECTS],
}

impl EffectPass {
    /// The bind groups that the effects take from [`EffectIds::first_group`] on: one for each
    /// effect alone, and one for a group at each place.
    pub(crate) const GROUPS: u32 = 2 * MAX_EFFECTS as u32;

    /// The effects' passes, with GPU objects from `ids`, whose depth reads are multisampled when
    /// `multisampled_depth` says.
    pub(crate) fn new(ids: EffectIds, multisampled_depth: bool) -> Self {
        Self {
            ids,
            multisampled_depth,
            pipelines: [None; MAX_EFFECTS],
            group_pipelines: [None; MAX_EFFECTS],
            created: false,
            uploaded: [None; MAX_EFFECTS],
            bound: [None; 2 * MAX_EFFECTS],
        }
    }

    /// Bytes a frame may copy into its arena: every effect's block.
    pub(crate) const UPLOAD_BYTES: usize = MAX_EFFECTS * BLOCK_BYTES;

    /// True when one of `effects` reads depth from a multisampled texture.
    fn reads_multisampled(&self, effects: &[Effect]) -> bool {
        self.multisampled_depth && effects.iter().any(|effect| effect.depth)
    }

    /// Asks `pipelines` for each effect's pipeline, and for each group's once every effect of the
    /// group draws alone, by `pipelines_built`. A frame that adds an effect during play waits for
    /// every pipeline that builds, so a group that asked in that frame would hold it for the group's
    /// build too. Asked later, the group builds while its effects draw alone. Before the first
    /// frame, which waits for every pipeline anyway, a group asks at once, so the first frame draws
    /// it.
    pub(crate) fn request_pipelines(
        &mut self,
        pipelines: &mut PipelineCache,
        effects: &[Effect],
        joins: &EffectJoins,
        pipelines_built: u32,
    ) {
        for (place, effect) in effects.iter().enumerate() {
            let multisampled = self.reads_multisampled(std::slice::from_ref(effect));
            pipelines.keep(
                &mut self.pipelines[place],
                pipeline(effect.template, multisampled),
            );
        }
        for place in 0..effects.len() {
            let Some((len, template)) = joins.group_at(place, effects.len()) else {
                continue;
            };
            let places = place..place + len;
            let key = pipeline(template, self.reads_multisampled(&effects[places.clone()]));
            if self.alone_built(places, pipelines, pipelines_built) {
                pipelines.keep(&mut self.group_pipelines[place], key);
            } else {
                pipelines.drop_other(&mut self.group_pipelines[place], key);
            }
        }
    }

    /// True when the effects at `places` draw alone, each with its own pipeline built, as every
    /// pipeline counts before the first frame.
    pub(crate) fn alone_built(
        &self,
        places: std::ops::Range<usize>,
        pipelines: &PipelineCache,
        pipelines_built: u32,
    ) -> bool {
        self.pipelines[places]
            .iter()
            .all(|slot| slot.is_some_and(|(_, id)| pipelines.built(id, pipelines_built)))
    }

    /// The pipeline of the group that starts at `place`, once a frame asked for it.
    pub(crate) fn group_pipeline(&self, place: usize) -> Option<u32> {
        self.group_pipelines[place].map(|(_, id)| id)
    }

    /// Makes the buffer, the sampler and the blank depth when the GPU lacks them, uploads each
    /// effect's block when it changed, and binds each unit to the color it reads, `colors[k]` for
    /// `units[k]`, and to `depth` when one of its effects reads depth, when its bind group is new
    /// or the frame made the plan's textures again. `render` is the render size in pixels,
    /// `canvas` the targets' size, `clock` the sketch time and the seconds since the frame before,
    /// and `inverse_projection` the inverse of the camera's projection.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        effects: &[Effect],
        (units, colors, depth): (&[Unit], &[u32], u32),
        blooms: &[EffectBloom],
        (canvas, scale): ((u32, u32), RenderScale),
        clock: [f32; 2],
        inverse_projection: Option<Mat4>,
        textures_made: bool,
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        if !self.created {
            create_objects(list, ids)?;
            self.created = true;
        }
        let render = Size::Full.viewport(canvas, scale);
        for (index, effect) in effects.iter().enumerate() {
            let bloom = blooms.get(index).copied().unwrap_or_default();
            let block = Block {
                size: [
                    render.0 as f32,
                    render.1 as f32,
                    canvas.0.max(1) as f32,
                    canvas.1.max(1) as f32,
                ],
                clock: [clock[0], clock[1], bloom.next, 0.0],
                inverse_projection: inverse_projection.unwrap_or(IDENTITY),
                values: effect.values,
                drawn: [0.0; 4],
                bloom: bloom.map,
            };
            if self.uploaded[index] != Some(block) {
                let (at, bytes) = arena.push(bytes_of(&block))?;
                let offset = (index * BLOCK) as u32;
                list.push(Op::WriteBuffer, &[ids.buffer, offset, at, bytes])?;
                self.uploaded[index] = Some(block);
            }
        }
        for (&unit, &color) in units.iter().zip(colors) {
            let members = &effects[unit.places()];
            let reads_bloom = members.iter().any(|effect| effect.bloom.is_some());
            let sources = Sources {
                color,
                depth: if members.iter().any(|effect| effect.depth) {
                    depth
                } else {
                    ids.blank_depth
                },
                bloom: if reads_bloom {
                    let bound = |texture: u32| {
                        if texture == 0 {
                            ids.blank_bloom
                        } else {
                            texture
                        }
                    };
                    let (level, wider) = blooms
                        .get(usize::from(unit.first))
                        .map_or((0, 0), |level| level.textures);
                    (bound(level), bound(wider))
                } else {
                    (ids.blank_bloom, ids.blank_bloom)
                },
            };
            let layout = match (reads_bloom, self.reads_multisampled(members)) {
                (true, true) => bind_layout::EFFECT_BLOOM_DEPTH_MS,
                (true, false) => bind_layout::EFFECT_BLOOM,
                (false, true) => bind_layout::EFFECT_DEPTH_MS,
                (false, false) => bind_layout::EFFECT,
            };
            let slot = Self::bind_slot(unit);
            if !textures_made && self.bound[slot] == Some((sources, layout)) {
                continue;
            }
            // A lone effect binds its own block; a group binds every block, which its effects
            // read by place.
            let (offset, size) = if unit.len == 1 {
                ((usize::from(unit.first) * BLOCK) as u32, BLOCK_BYTES as u32)
            } else {
                (0, BUFFER_BYTES as u32)
            };
            create_effect_group(
                list,
                (ids.first_group + slot as u32, layout),
                (ids.buffer, offset, size),
                (sources.color, ids.sampler, sources.depth),
                sources.bloom,
            )?;
            self.bound[slot] = Some((sources, layout));
        }
        Ok(())
    }

    /// The bind group of a unit among the effects' groups: a lone effect's own, or the one of the
    /// group at its first place.
    fn bind_slot(unit: Unit) -> usize {
        let first = usize::from(unit.first);
        if unit.len == 1 {
            first
        } else {
            MAX_EFFECTS + first
        }
    }

    /// Records a unit inside the render pass that the render graph began into its target: a lone
    /// effect with its own pipeline, or a group with its joined one.
    pub(crate) fn record(&self, list: &mut DrawList, unit: Unit) -> Result<(), RecordError> {
        let first = usize::from(unit.first);
        let slot = if unit.len == 1 {
            self.pipelines[first]
        } else {
            self.group_pipelines[first]
        };
        let (_, pipeline) = slot.expect("each unit asks for its pipeline before it records");
        draw_triangle(
            list,
            pipeline,
            self.ids.first_group + Self::bind_slot(unit) as u32,
        )
    }

    /// Records a unit as [`EffectPass::record`] does, binding the textures of `maps` too when its
    /// lone effect samples textures of its own. An effect whose textures have no group yet draws
    /// nothing.
    pub(crate) fn record_with_maps(
        &self,
        list: &mut DrawList,
        unit: Unit,
        maps: &EffectMaps,
    ) -> Result<(), RecordError> {
        if maps.any() {
            if maps.group == 0 {
                return Ok(());
            }
            list.push(Op::SetBindGroup, &[1, maps.group, 0])?;
        }
        self.record(list, unit)
    }

    /// Forgets the GPU objects, so the next frame makes them again, after the thread that draws
    /// replaced the GPU. The pipelines keep their ids, which the cache creates again.
    pub(crate) fn reset_gpu(&mut self) {
        self.forget_sources();
        self.created = false;
        self.uploaded = [None; MAX_EFFECTS];
    }

    /// Forgets the textures that the bind groups name, as the frame made the plan's textures again.
    /// A pass that sits out that frame then binds the new ones at its next draw.
    pub(crate) fn forget_sources(&mut self) {
        self.bound = [None; 2 * MAX_EFFECTS];
    }
}

/// Each effect's pass, and the target it creates, which the next effect, bloom and the final pass
/// read.
pub(crate) const PASSES: [&str; MAX_EFFECTS] = [
    "Effect0", "Effect1", "Effect2", "Effect3", "Effect4", "Effect5", "Effect6", "Effect7",
];
pub(crate) const TARGETS: [&str; MAX_EFFECTS] = [
    "effectColor0",
    "effectColor1",
    "effectColor2",
    "effectColor3",
    "effectColor4",
    "effectColor5",
    "effectColor6",
    "effectColor7",
];

/// An effect slot that holds no effect.
const NO_EFFECT: Effect = Effect {
    template: 0,
    depth: false,
    bloom: None,
    values: [0.0; EFFECT_FLOATS],
    maps: EffectMaps::NONE,
};

/// The color that each unit reads, and the scene depth's texture, or 0 while no effect reads depth.
pub(crate) type ChainSources = ([u32; MAX_EFFECTS], u32);

/// The custom effects that the sketch runs, their passes as the frame graph declares them, and
/// their GPU objects. The frame graph places the passes, and folds the last effects into the final
/// pass where it may.
#[derive(Debug)]
pub(crate) struct EffectChain {
    /// The GPU objects that the effects take.
    ids: EffectIds,
    /// The passes' pipelines and GPU objects, on the HDR path.
    pass: Option<EffectPass>,
    /// The effects that run, in order: the first `count` slots.
    effects: [Effect; MAX_EFFECTS],
    count: usize,
    /// How the sketch joins its effects into groups and folds them into the final pass.
    joins: EffectJoins,
    /// The effects' passes: each a lone effect, or a group whose pipeline is built. The first
    /// `unit_count` hold units.
    units: [Unit; MAX_EFFECTS],
    unit_count: usize,
    /// The place of the first effect that folds into the final pass, while effects fold.
    folded: Option<usize>,
    /// The textures that the units read, found once for each compile of the graph.
    sources: CompileCache<ChainSources>,
}

impl EffectChain {
    /// No effects, with GPU objects from `ids`. Effects run on HDR color only, as `hdr` says, and
    /// their depth reads are multisampled when `multisampled_depth` says.
    pub(crate) fn new(ids: EffectIds, hdr: bool, multisampled_depth: bool) -> Self {
        Self {
            ids,
            pass: hdr.then(|| EffectPass::new(ids, multisampled_depth)),
            effects: [NO_EFFECT; MAX_EFFECTS],
            count: 0,
            joins: EffectJoins::default(),
            units: [Unit::default(); MAX_EFFECTS],
            unit_count: 0,
            folded: None,
            sources: CompileCache::default(),
        }
    }

    /// The GPU objects that the effects take.
    pub(crate) fn ids(&self) -> EffectIds {
        self.ids
    }

    /// The effects that run.
    fn running(&self) -> &[Effect] {
        &self.effects[..self.count]
    }

    /// Sets the effects that run, at most [`MAX_EFFECTS`] of them, joined by `joins`. Returns true
    /// when the graph must declare its passes again: the number of effects changed, their joins, or
    /// what they read. Each effect then draws alone until [`Self::plan_built`] finds its group's
    /// pipeline built. New templates or uniforms change only what the frames draw.
    #[optimize(size)]
    pub(crate) fn set(&mut self, effects: &[Effect], joins: &EffectJoins) -> bool {
        let count = if self.pass.is_some() {
            effects.len().min(MAX_EFFECTS)
        } else {
            0
        };
        let effects = &effects[..count];
        let same = count == self.count;
        let reads = |effect: &Effect| (effect.depth, effect.bloom, effect.maps.views);
        let reads_same = same
            && effects
                .iter()
                .map(reads)
                .eq(self.running().iter().map(reads));
        let depth_same = same
            && (effects.iter().map(|effect| effect.depth))
                .eq(self.running().iter().map(|effect| effect.depth));
        self.effects[..count].copy_from_slice(effects);
        self.count = count;
        let mut again = !reads_same;
        if !depth_same || *joins != self.joins {
            self.joins = *joins;
            again |= self.plan(|_| false, None);
        }
        if !reads_same {
            self.sources.clear();
        }
        again
    }

    /// Takes the values of `effects`, as the frame's texture work left their textures' layers. The
    /// passes stay as they were declared.
    pub(crate) fn set_values(&mut self, effects: &[Effect]) {
        for (own, given) in self.effects[..self.count].iter_mut().zip(effects) {
            own.values = given.values;
        }
    }

    /// True while effects run.
    pub(crate) fn run(&self) -> bool {
        self.count > 0
    }

    /// The most bytes that the effects upload in one frame.
    pub(crate) fn upload_bound(&self) -> usize {
        if self.run() {
            EffectPass::UPLOAD_BYTES
        } else {
            0
        }
    }

    /// The number of passes that the effects take.
    pub(crate) fn passes(&self) -> usize {
        self.unit_count
    }

    /// The resource that holds the color after the effects' passes, where they read `input`: the
    /// last unit's target, or `input` without one.
    pub(crate) fn output(&self, input: &'static str) -> &'static str {
        self.unit_count
            .checked_sub(1)
            .map_or(input, |last| TARGETS[last])
    }

    /// Pass `index`, which reads `input` or the target of the pass before it, and the scene's depth
    /// as every pass leaves it when one of its effects reads depth, and creates a target of its own.
    /// With it, the views whose targets its effects' textures show.
    ///
    /// An effect that reads a level of bloom's chain runs after the chain. It binds the drawn levels
    /// nearest to its own, which the render scale moves towards the base, so it declares a read of
    /// each of `levels` up to its own. While the frame draws no bloom, nothing writes them: the
    /// effect then reads the blank texture that its sources bind.
    pub(crate) fn pass(
        &self,
        index: usize,
        input: &'static str,
        levels: &[&'static str],
    ) -> (Pass, u32) {
        let mut pass = Pass::new(PASSES[index], PassKind::Fullscreen)
            .reads(index.checked_sub(1).map_or(input, |last| TARGETS[last]))
            .creates(TARGETS[index], Target::color(FORMAT));
        let effects = &self.effects[self.units[index].places()];
        if effects.iter().any(|effect| effect.depth) {
            pass = pass.reads(SCENE_DEPTH);
        }
        if let Some(widest) = effects.iter().filter_map(|effect| effect.bloom).max() {
            for &name in levels.iter().take(widest as usize + 1) {
                pass = pass.reads(name);
            }
        }
        let views = effects
            .iter()
            .fold(0, |mask, effect| mask | effect.maps.views);
        (pass, views)
    }

    /// Asks for the pipelines of the effects and of their groups (see
    /// [`EffectPass::request_pipelines`]).
    pub(crate) fn request_pipelines(
        &mut self,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) {
        if let Some(pass) = self.pass.as_mut() {
            let effects = &self.effects[..self.count];
            pass.request_pipelines(pipelines, effects, &self.joins, pipelines_built);
        }
    }

    /// The fold that the sketch asks for, as the place of its first effect and the template of the
    /// final pass's fold build, once the folded effects draw alone, as a group waits.
    pub(crate) fn wanted_fold(
        &self,
        pipelines: &PipelineCache,
        pipelines_built: u32,
    ) -> Option<(usize, u32)> {
        let pass = self.pass.as_ref()?;
        self.joins
            .fold_of(self.count)
            .filter(|&(first, _)| pass.alone_built(first..self.count, pipelines, pipelines_built))
    }

    /// True when an effect from place `first` on reads the scene's depth.
    pub(crate) fn reads_depth(&self, first: usize) -> bool {
        self.running()[first..].iter().any(|effect| effect.depth)
    }

    /// The place of the first effect that folds into the final pass, while effects fold.
    pub(crate) fn folded(&self) -> Option<usize> {
        self.folded
    }

    /// What the final pass's fold build binds of the effects, while some fold: their uniform
    /// buffer, and the texture that they take for the scene's depth, `depth` when one of them reads
    /// it. With it, whether one does.
    pub(crate) fn fold_sources(&self, depth: impl FnOnce() -> u32) -> Option<(u32, u32, bool)> {
        let reads = self.reads_depth(self.folded?);
        let depth = if reads { depth() } else { self.ids.blank_depth };
        Some((self.ids.buffer, depth, reads))
    }

    /// Plans the effects' passes: the units of the effects before `fold`, with each group whose
    /// pipeline is built as one. Returns true when the plan changed.
    pub(crate) fn plan_built(
        &mut self,
        pipelines: &PipelineCache,
        pipelines_built: u32,
        fold: Option<usize>,
    ) -> bool {
        let (pass, count) = (self.pass.as_ref(), self.count);
        let built: [bool; MAX_EFFECTS] = std::array::from_fn(|place| {
            pass.and_then(|pass| pass.group_pipeline(place))
                .is_some_and(|id| place < count && pipelines.built(id, pipelines_built))
        });
        self.plan(|place| built[place], fold)
    }

    fn plan(&mut self, built: impl Fn(usize) -> bool, fold: Option<usize>) -> bool {
        let mut units = [Unit::default(); MAX_EFFECTS];
        let count = plan_units(self.count, &self.joins, built, fold, &mut units);
        let changed = count != self.unit_count || units != self.units || fold != self.folded;
        if changed {
            self.units = units;
            self.unit_count = count;
            self.folded = fold;
            self.sources.clear();
        }
        changed
    }

    /// The textures that the units read, where the first reads `input`.
    pub(crate) fn find(&self, input: &'static str, textures: &Planned<'_>) -> ChainSources {
        let depth = if self.reads_depth(0) {
            textures.id(SCENE_DEPTH)
        } else {
            0
        };
        let mut colors = [0; MAX_EFFECTS];
        let inputs = std::iter::once(input).chain(TARGETS);
        for (color, name) in colors.iter_mut().zip(inputs).take(self.unit_count) {
            *color = textures.id(name);
        }
        (colors, depth)
    }

    /// The textures that the units read as the last compile found them.
    pub(crate) fn found(&self) -> CompileCache<ChainSources> {
        self.sources
    }

    /// Keeps the textures that a compile found.
    pub(crate) fn keep_sources(&mut self, found: CompileCache<ChainSources>) {
        self.sources = found;
    }

    /// The level of bloom's chain that the effect at each place reads, or `None` for none.
    pub(crate) fn levels(&self) -> [Option<u32>; MAX_EFFECTS] {
        std::array::from_fn(|place| self.running().get(place).and_then(|effect| effect.bloom))
    }

    /// Uploads the effects' blocks and binds each unit (see [`EffectPass::prepare`]).
    pub(crate) fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        (colors, depth): &ChainSources,
        blooms: &[EffectBloom; MAX_EFFECTS],
        input: PostInput,
    ) -> Result<(), RecordError> {
        let units = self.unit_count;
        let pass = self.pass.as_mut().expect(RUNS_ON_HDR);
        pass.prepare(
            list,
            arena,
            &self.effects[..self.count],
            (&self.units[..units], &colors[..units], *depth),
            &blooms[..self.count],
            input.frame,
            input.clock,
            input.inverse_projection,
            input.textures_made,
        )
    }

    /// Records pass `index` inside the render pass that the render graph began into its target.
    pub(crate) fn record(&self, list: &mut DrawList, index: u8) -> Result<(), RecordError> {
        let unit = self.units[usize::from(index)];
        let maps = &self.effects[usize::from(unit.first)].maps;
        let pass = self.pass.as_ref().expect(RUNS_ON_HDR);
        pass.record_with_maps(list, unit, maps)
    }

    /// Forgets the GPU objects (see [`EffectPass::reset_gpu`]).
    pub(crate) fn reset_gpu(&mut self) {
        if let Some(pass) = self.pass.as_mut() {
            pass.reset_gpu();
        }
    }

    /// Forgets the textures that the bind groups name (see [`EffectPass::forget_sources`]).
    pub(crate) fn forget_sources(&mut self) {
        if let Some(pass) = self.pass.as_mut() {
            pass.forget_sources();
        }
    }
}

const RUNS_ON_HDR: &str = "effects run only on the HDR path";

/// What the sketch's own WGSL reads of the frame: the effects, the full-screen passes and the
/// compute passes.
#[derive(Clone, Copy, Debug)]
pub(crate) struct PostInput {
    /// The targets' size in pixels, and the render scale.
    pub(crate) frame: ((u32, u32), RenderScale),
    /// The sketch time and the seconds since the frame before.
    pub(crate) clock: [f32; 2],
    /// The inverse of the camera's projection, or `None` without a camera.
    pub(crate) inverse_projection: Option<Mat4>,
    /// True when the frame made the plan's textures again.
    pub(crate) textures_made: bool,
}

/// The units of `count` effects joined by `joins`: each group whose pipeline `built` says is
/// built draws as one, and each other effect alone. Effects from `fold` on fold into the final
/// pass and take no unit. Returns how many units it wrote into `units`.
pub(crate) fn plan_units(
    count: usize,
    joins: &EffectJoins,
    built: impl Fn(usize) -> bool,
    fold: Option<usize>,
    units: &mut [Unit; MAX_EFFECTS],
) -> usize {
    let end = fold.unwrap_or(count).min(count);
    let mut place = 0;
    let mut written = 0;
    while place < end {
        let len = match joins.group_at(place, count) {
            Some((len, _)) if place + len <= end && built(place) => len,
            _ => 1,
        };
        units[written] = Unit {
            first: place as u8,
            len: len as u8,
        };
        written += 1;
        place += len;
    }
    written
}

/// Records the creation of the uniform buffer, the linear sampler, which clamps at the edges, and
/// the blank depth texture of one texel.
fn create_objects(list: &mut DrawList, ids: EffectIds) -> Result<(), RecordError> {
    create_shared_objects(list, (ids.buffer, BUFFER_BYTES as u32), ids.sampler)?;
    create_texel(list, ids.blank_depth, format::R32_FLOAT)?;
    create_texel(list, ids.blank_bloom, format::RGBA16_FLOAT)
}

/// Records the creation of a sampled texture of one texel in `texel_format` under `texture`, which
/// a bind group binds where it reads nothing.
pub(crate) fn create_texel(
    list: &mut DrawList,
    texture: u32,
    texel_format: u32,
) -> Result<(), RecordError> {
    list.push(
        Op::CreateTexture,
        &[
            texture,
            1,
            1,
            1,
            texel_format,
            texture_usage::TEXTURE_BINDING,
            1,
            1,
            view::D2,
        ],
    )?;
    Ok(())
}

/// Records the creation of bind group `group` of an effect's layout `layout`: the range of the
/// uniform buffer from `offset` of `size` bytes, the input image `color`, read with `sampler`,
/// the depth texture `depth`, and the two levels of bloom's chain `bloom` for a layout that has them.
pub(crate) fn create_effect_group(
    list: &mut DrawList,
    (group, layout): (u32, u32),
    (buffer, offset, size): (u32, u32, u32),
    (color, sampler, depth): (u32, u32, u32),
    bloom: (u32, u32),
) -> Result<(), RecordError> {
    let reads_bloom = matches!(
        layout,
        bind_layout::EFFECT_BLOOM | bind_layout::EFFECT_BLOOM_DEPTH_MS
    );
    let count = if reads_bloom { 6 } else { 4 };
    let mut words = [0u32; 3 + 5 * 6];
    words[..13].copy_from_slice(&[
        group,
        layout,
        count,
        0,
        resource_kind::BUFFER,
        buffer,
        offset,
        size,
        1,
        resource_kind::TEXTURE,
        color,
        0,
        0,
    ]);
    words[13..18].copy_from_slice(&[2, resource_kind::SAMPLER, sampler, 0, 0]);
    words[18..23].copy_from_slice(&[3, resource_kind::TEXTURE, depth, 0, 0]);
    if reads_bloom {
        words[23..28].copy_from_slice(&[4, resource_kind::TEXTURE, bloom.0, 0, 0]);
        words[28..33].copy_from_slice(&[5, resource_kind::TEXTURE, bloom.1, 0, 0]);
    }
    list.push(Op::CreateBindGroup, &words[..3 + 5 * count as usize])?;
    Ok(())
}

/// The custom effects that the sketch sets, and how it joins them.
#[derive(Debug)]
pub(crate) struct EffectSettings {
    /// The effects, in the order they run.
    pub(crate) list: Vec<Effect>,
    /// The groups and the fold that draw them together.
    pub(crate) joins: EffectJoins,
}

impl Default for EffectSettings {
    fn default() -> Self {
        Self {
            list: Vec::with_capacity(MAX_EFFECTS),
            joins: EffectJoins::default(),
        }
    }
}

impl SceneSettings {
    /// The custom effects that run, in order, and none while a debug view draws, whose colors
    /// reach the canvas as its shader writes them.
    pub fn effects(&self) -> &[Effect] {
        if self.debug_view.is_debug() {
            return &[];
        }
        &self.effects.list
    }

    /// Sets the custom effect at place `index` in the order they run, from the next recorded frame
    /// on: a new effect at the end, or a new template or new uniforms at a place that has one.
    /// `None` removes the effect at `index` and every one after it. Places past the end, and past
    /// [`MAX_EFFECTS`], change nothing.
    pub fn set_effect(&mut self, index: usize, effect: Option<Effect>) {
        match effect {
            Some(effect) if index < self.effects.list.len() => self.effects.list[index] = effect,
            Some(effect) if index == self.effects.list.len() && index < MAX_EFFECTS => {
                self.effects.list.push(effect);
            }
            Some(_) => {}
            None => self.effects.list.truncate(index),
        }
    }

    /// Finds the bind group of the textures that each custom effect and each full-screen pass
    /// samples, and writes each texture's layer into its last values, -1 while its image is not on
    /// the GPU. A full-screen pass reads the targets of the views that its textures show. A builder
    /// calls it each frame before it gives the graph the effects and syncs the graph with the
    /// views, and before the texture store records, which makes a new group. It allocates nothing
    /// once each group exists.
    pub(crate) fn prepare_effect_maps(&mut self) {
        let textures = &mut self.textures;
        for effect in &mut self.effects.list {
            resolve_maps(textures, &mut effect.maps, &mut effect.values);
        }
        for view in &mut self.views {
            if let Some(pass) = view.fullscreen_pass_mut() {
                resolve_maps(textures, &mut pass.maps, &mut pass.values);
                let reads = pass.maps.views;
                view.target_mut().reads = reads;
            } else if let Some(pass) = view.compute_pass_mut() {
                resolve_maps(textures, &mut pass.maps, &mut pass.values);
                let reads = pass.maps.views;
                view.target_mut().reads = reads;
            }
        }
    }

    /// Writes the layer of each texture that the custom effects and full-screen passes sample into
    /// their values again, once the frame's texture work has given the passes' targets their
    /// textures and finished uploads, so a texture samples in the frame that makes it ready.
    pub(crate) fn update_post_layers(&mut self) {
        let textures = &self.textures;
        for effect in &mut self.effects.list {
            write_layers(textures, &effect.maps, &mut effect.values);
        }
        for view in &mut self.views {
            if let Some(pass) = view.fullscreen_pass_mut() {
                write_layers(textures, &pass.maps, &mut pass.values);
            } else if let Some(pass) = view.compute_pass_mut() {
                write_layers(textures, &pass.maps, &mut pass.values);
            }
        }
    }

    /// How the sketch joins its effects.
    pub(crate) fn effect_joins(&self) -> &EffectJoins {
        &self.effects.joins
    }

    /// Makes the `length` effects from place `place` on draw as one group with the joined shader
    /// of template `template`, from the next recorded frame on, once its pipeline is built. A
    /// template of 0 ends the group that starts there. Places past [`MAX_EFFECTS`] change nothing.
    pub fn set_effect_group(&mut self, place: usize, length: usize, template: u32) {
        if let Some(group) = self.effects.joins.groups.get_mut(place) {
            *group = if template == 0 {
                (0, 0)
            } else {
                (length.min(MAX_EFFECTS) as u8, template)
            };
        }
    }

    /// Folds the effects from place `first` on into the final pass, with the final pass's fold
    /// build of template `template`, from the next recorded frame on, while nothing reads the image
    /// between them and the pass. A template of 0 folds none.
    pub fn set_effect_fold(&mut self, first: usize, template: u32) {
        self.effects.joins.fold =
            (template != 0 && first < MAX_EFFECTS).then_some((first as u8, template));
    }
}

/// Finds the bind group of the textures of `maps`, and the views whose targets they show, and
/// writes each texture's layer into its float of `values`, -1 while its image is not on the GPU.
/// A slot without a texture leaves its float alone: the sketch's thread writes -1 there for a
/// texture that the WGSL declares and the sketch left out, and the float of a slot past the
/// declared textures holds a uniform. WGSL without textures keeps group 0.
fn resolve_maps(textures: &mut TextureStore, maps: &mut EffectMaps, values: &mut [f32]) {
    if !maps.any() {
        maps.group = 0;
        maps.views = 0;
        return;
    }
    let mut slots = [Handle::NONE; MAP_SLOTS];
    slots[..maps.textures.len()].copy_from_slice(&maps.textures);
    maps.group = textures
        .map_set_group(&slots, Handle::NONE, false, false)
        .unwrap_or(0);
    maps.views = textures.group_pass_views(maps.group);
    write_layers(textures, maps, values);
}

/// Writes the layer of each texture of `maps` into its float of `values`, -1 while its image is
/// not on the GPU. A slot without a texture leaves its float alone.
fn write_layers(textures: &TextureStore, maps: &EffectMaps, values: &mut [f32]) {
    for (slot, &texture) in maps.textures.iter().enumerate() {
        if !texture.is_none() {
            values[EffectMaps::layer_float(slot)] = textures
                .ready_layer(texture)
                .map_or(-1.0, |layer| layer as f32);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use null3d_gpu::drawlist::template::CUSTOM_FIRST as CUSTOM;

    const IDS: EffectIds = EffectIds {
        buffer: 1,
        sampler: 2,
        first_group: 10,
        blank_depth: 3,
        blank_bloom: 4,
    };

    fn effect(template: u32, depth: bool, first: f32) -> Effect {
        let mut values = [0.0; EFFECT_FLOATS];
        values[0] = first;
        Effect {
            template,
            depth,
            bloom: None,
            values,
            maps: EffectMaps::NONE,
        }
    }

    /// The operands of each command `op` in `list`.
    fn operands(list: &DrawList, op: Op) -> Vec<Vec<u32>> {
        null3d_gpu::drawlist::decode(list.words())
            .map(|command| command.unwrap())
            .filter(|command| command.op == op)
            .map(|command| command.operands.to_vec())
            .collect()
    }

    /// Prepares `units` of `effects`, with each unit reading color 40 + its index and the depth 41.
    fn prepare_units(
        pass: &mut EffectPass,
        effects: &[Effect],
        units: &[Unit],
        made: bool,
    ) -> DrawList {
        prepare_blooms(pass, effects, units, &[], made)
    }

    /// Prepares `units` of `effects`, each reading the bloom level that `blooms` gives at its
    /// place, if any.
    fn prepare_blooms(
        pass: &mut EffectPass,
        effects: &[Effect],
        units: &[Unit],
        blooms: &[EffectBloom],
        made: bool,
    ) -> DrawList {
        let mut list = DrawList::with_capacity(512);
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        let colors: Vec<u32> = (0..units.len() as u32).map(|k| 40 + 2 * k).collect();
        pass.prepare(
            &mut list,
            &mut arena,
            effects,
            (units, &colors, 41),
            blooms,
            ((640, 360), RenderScale::FULL),
            [1.5, 0.016],
            None,
            made,
        )
        .unwrap();
        list
    }

    /// Each effect alone.
    fn alone(count: usize) -> Vec<Unit> {
        (0..count as u8)
            .map(|first| Unit { first, len: 1 })
            .collect()
    }

    fn prepare(pass: &mut EffectPass, effects: &[Effect], made: bool) -> DrawList {
        prepare_units(pass, effects, &alone(effects.len()), made)
    }

    #[test]
    fn each_effect_uploads_its_block_and_binds_its_sources_once() {
        let mut pass = EffectPass::new(IDS, false);
        let effects = [effect(CUSTOM, false, 0.5), effect(CUSTOM + 1, true, 2.0)];
        let list = prepare(&mut pass, &effects, true);
        let writes = operands(&list, Op::WriteBuffer);
        assert_eq!(writes.len(), 2);
        assert_eq!((writes[0][1], writes[1][1]), (0, BLOCK as u32));
        let groups = operands(&list, Op::CreateBindGroup);
        assert_eq!(groups.len(), 2);
        // The first effect reads no depth and binds the blank texture; the second binds the depth.
        assert_eq!((groups[0][0], groups[0][1]), (10, bind_layout::EFFECT));
        assert_eq!(groups[0][3 + 5 * 3 + 2], IDS.blank_depth);
        assert_eq!(groups[1][3 + 5 * 3 + 2], 41);
        assert_eq!(groups[1][3 + 5 + 2], 42);

        let again = prepare(&mut pass, &effects, false);
        assert!(operands(&again, Op::WriteBuffer).is_empty());
        assert!(operands(&again, Op::CreateBindGroup).is_empty());

        let changed = [effect(CUSTOM, false, 0.75), effects[1]];
        let list = prepare(&mut pass, &changed, false);
        assert_eq!(operands(&list, Op::WriteBuffer).len(), 1);
    }

    #[test]
    fn an_effect_that_reads_bloom_binds_its_level_and_uploads_the_place_in_it() {
        let mut pass = EffectPass::new(IDS, false);
        let mut effects = [effect(CUSTOM, false, 0.0)];
        effects[0].bloom = Some(2);
        let map = [0.5, 0.5, 0.125, 0.25];
        let level = EffectBloom {
            textures: (77, 78),
            next: 0.25,
            map,
        };
        let list = prepare_blooms(
            &mut pass,
            &effects,
            &alone(1),
            std::slice::from_ref(&level),
            true,
        );
        let groups = operands(&list, Op::CreateBindGroup);
        assert_eq!(
            (groups[0][0], groups[0][1]),
            (10, bind_layout::EFFECT_BLOOM)
        );
        assert_eq!(groups[0][2], 6, "the group binds six resources");
        // The two levels are the last entries, at bindings 4 and 5.
        assert_eq!(
            &groups[0][3 + 5 * 4..3 + 5 * 4 + 3],
            &[4, resource_kind::TEXTURE, 77]
        );
        assert_eq!(
            &groups[0][3 + 5 * 5..3 + 5 * 5 + 3],
            &[5, resource_kind::TEXTURE, 78]
        );
        let block = pass.uploaded[0].expect("the frame uploads the effect's block");
        assert_eq!((block.bloom, block.clock[2]), (map, 0.25));

        // A level that the frame does not draw binds the blank texel.
        let missing = EffectBloom {
            textures: (0, 0),
            ..level
        };
        let list = prepare_blooms(
            &mut pass,
            &effects,
            &alone(1),
            std::slice::from_ref(&missing),
            true,
        );
        let groups = operands(&list, Op::CreateBindGroup);
        assert_eq!(groups[0][3 + 5 * 4 + 2], IDS.blank_bloom);
        assert_eq!(groups[0][3 + 5 * 5 + 2], IDS.blank_bloom);

        // An effect that reads both depth and bloom takes the layout of the two.
        let mut both = [effect(CUSTOM, true, 0.0)];
        both[0].bloom = Some(2);
        let mut multisampled = EffectPass::new(IDS, true);
        let list = prepare_blooms(
            &mut multisampled,
            &both,
            &alone(1),
            std::slice::from_ref(&level),
            true,
        );
        let groups = operands(&list, Op::CreateBindGroup);
        assert_eq!(groups[0][1], bind_layout::EFFECT_BLOOM_DEPTH_MS);
    }

    #[test]
    fn a_multisampled_depth_takes_its_layout_and_its_build() {
        let mut pass = EffectPass::new(IDS, true);
        let effects = [effect(CUSTOM, true, 0.0), effect(CUSTOM + 1, false, 0.0)];
        let mut cache = PipelineCache::default();
        pass.request_pipelines(&mut cache, &effects, &EffectJoins::default(), 0);
        let keys = cache.keys();
        assert_eq!(keys[0].permutation, permutation::DEPTH_MULTISAMPLED);
        assert_eq!(keys[1].permutation, 0);
        let list = prepare(&mut pass, &effects, true);
        let groups = operands(&list, Op::CreateBindGroup);
        assert_eq!(groups[0][1], bind_layout::EFFECT_DEPTH_MS);
        assert_eq!(groups[1][1], bind_layout::EFFECT);
    }

    /// Joins with a group of `len` effects at `place`, whose shader has template `template`.
    fn joined(place: usize, len: u8, template: u32) -> EffectJoins {
        let mut joins = EffectJoins::default();
        joins.groups[place] = (len, template);
        joins
    }

    #[test]
    fn a_group_binds_every_block_and_reads_depth_when_one_of_its_effects_does() {
        let mut pass = EffectPass::new(IDS, true);
        let effects = [
            effect(CUSTOM, false, 0.0),
            effect(CUSTOM + 1, false, 0.0),
            effect(CUSTOM + 2, true, 0.0),
        ];
        let mut cache = PipelineCache::default();
        let joins = joined(1, 2, CUSTOM + 10);
        // Before the first frame, which waits for every pipeline, the group asks at once.
        let mut first = EffectPass::new(IDS, true);
        first.request_pipelines(&mut PipelineCache::default(), &effects, &joins, 0);
        assert!(first.group_pipeline(1).is_some());
        // During play, it waits until its effects draw alone, and asks for its pipeline then.
        pass.request_pipelines(&mut cache, &effects, &joins, 1);
        assert!(pass.group_pipeline(1).is_none(), "the effects are new");
        cache
            .create_new(&mut DrawList::with_capacity(256), 3)
            .unwrap();
        pass.request_pipelines(&mut cache, &effects, &joins, 2);
        assert!(pass.group_pipeline(1).is_none(), "the effects still build");
        pass.request_pipelines(&mut cache, &effects, &joins, 3);
        // The group's pipeline reads the multisampled depth, as one of its effects does.
        let group = pass
            .group_pipeline(1)
            .expect("the group asked for its pipeline");
        let key = cache.keys()[group as usize - 1];
        assert_eq!(
            (key.template, key.permutation),
            (CUSTOM + 10, permutation::DEPTH_MULTISAMPLED)
        );
        assert!(pass.group_pipeline(0).is_none());

        let units = [Unit { first: 0, len: 1 }, Unit { first: 1, len: 2 }];
        let list = prepare_units(&mut pass, &effects, &units, true);
        // Every effect's block uploads, the group's members too.
        assert_eq!(operands(&list, Op::WriteBuffer).len(), 3);
        let groups = operands(&list, Op::CreateBindGroup);
        assert_eq!(groups.len(), 2);
        let group = &groups[1];
        assert_eq!(group[0], IDS.first_group + MAX_EFFECTS as u32 + 1);
        assert_eq!(group[1], bind_layout::EFFECT_DEPTH_MS);
        // The whole buffer, from its start, and the second unit's color.
        assert_eq!((group[3 + 3], group[3 + 4]), (0, BUFFER_BYTES as u32));
        assert_eq!(group[3 + 5 + 2], 42);
        assert_eq!(group[3 + 5 * 3 + 2], 41);

        let mut list = DrawList::with_capacity(64);
        pass.record(&mut list, units[1]).unwrap();
        let bound = operands(&list, Op::SetBindGroup);
        assert_eq!(bound[0][1], IDS.first_group + MAX_EFFECTS as u32 + 1);
        assert_eq!(
            operands(&list, Op::SetPipeline)[0][0],
            pass.group_pipeline(1).unwrap()
        );
    }

    #[test]
    fn units_join_a_group_once_its_pipeline_is_built_and_leave_the_fold_out() {
        let mut units = [Unit::default(); MAX_EFFECTS];
        let joins = joined(1, 3, CUSTOM + 10);
        let plan = |built: bool, fold: Option<usize>, units: &mut [Unit; MAX_EFFECTS]| {
            let count = plan_units(5, &joins, |place| built && place == 1, fold, units);
            units[..count]
                .iter()
                .map(|unit| (unit.first, unit.len))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            plan(false, None, &mut units),
            [(0, 1), (1, 1), (2, 1), (3, 1), (4, 1)]
        );
        assert_eq!(plan(true, None, &mut units), [(0, 1), (1, 3), (4, 1)]);
        // Effects from the fold on take no unit, and a group that crosses into it draws alone.
        assert_eq!(plan(true, Some(4), &mut units), [(0, 1), (1, 3)]);
        assert_eq!(plan(true, Some(3), &mut units), [(0, 1), (1, 1), (2, 1)]);
        // A group past the effects that run, or of one effect, joins nothing.
        let past = joined(3, 3, CUSTOM + 10);
        assert_eq!(past.group_at(3, 5), None);
        assert_eq!(joined(1, 1, CUSTOM + 10).group_at(1, 5), None);
        assert_eq!(
            EffectJoins {
                fold: Some((5, CUSTOM + 11)),
                ..EffectJoins::default()
            }
            .fold_of(5),
            None
        );
    }

    #[test]
    fn the_block_matches_the_shaders_layout() {
        assert_eq!(BLOCK_BYTES, 256);
        // The hosts of joined effects pad each block to the distance between blocks, so their
        // array of every block matches the buffer. Their first spare vector lies where a lone
        // effect's template keeps the output's size, which joined effects never read.
        for host in [
            include_str!("../../null3d-shaders/wgsl/effect_group.wgsl"),
            include_str!("../../null3d-shaders/wgsl/final.wgsl"),
        ] {
            assert!(host.contains("spare1: vec4f"));
            assert!(host.contains(&format!("blocks: array<EffectBlock, {MAX_EFFECTS}>")));
        }
        assert_eq!(BLOCK, 224 + 2 * 16);
        let shader = include_str!("../../null3d-shaders/wgsl/effect.wgsl");
        for field in [
            "size: vec4f",
            "clock: vec4f",
            "inverse_projection: mat4x4f",
            "u7: vec4f",
            "drawn: vec4f",
            "bloom: vec4f",
        ] {
            assert!(shader.contains(field), "effect.wgsl lacks {field}");
        }
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use null3d_gpu::drawlist::template::CUSTOM_FIRST as CUSTOM;

    use super::*;
    use crate::bloom::{BLOOM_DOWN, BLOOM_UP, ChainFrame, LEVELS};
    use crate::capsule::Capsules;
    use crate::frame_graph::FrameGraph;
    use crate::frame_graph::test_graph::{
        IDS, bloom_sources, frame_graph, operands, set_bloom, steps,
    };
    use crate::grading::Grading;
    use crate::output::{Antialias, Output};
    use crate::view::View;

    #[test]
    fn effects_run_in_order_between_the_scene_and_bloom_and_share_two_targets() {
        let canvas = (1280, 720);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        let mut list = DrawList::with_capacity(8192);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let without = frames.graph().plan().unwrap().textures().len();

        let effect = |template, depth| Effect {
            template,
            depth,
            bloom: None,
            values: [0.0; EFFECT_FLOATS],
            maps: EffectMaps::NONE,
        };
        let chain = [
            effect(CUSTOM, false),
            effect(CUSTOM + 1, true),
            effect(CUSTOM + 2, false),
        ];
        frames.set_effects(&chain, &EffectJoins::default(), [0.0; 2], None);
        set_bloom(&mut frames, Some(ChainFrame::default()));
        frames.sync(&[View::default()]);
        let mut pipelines = PipelineCache::default();
        // Bloom draws once a frame drew with its pipelines built.
        frames.request_pipelines(&mut pipelines, 0, 0);
        pipelines.create_new(&mut list, 1).unwrap();
        frames.request_pipelines(&mut pipelines, 1, 1);
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let names: Vec<String> = steps(&frames).into_iter().flatten().collect();
        let place = |name: &str| names.iter().position(|n| n == name).unwrap();
        assert!(place("Opaque") < place("Effect0"));
        assert!(place("Effect0") < place("Effect1") && place("Effect1") < place("Effect2"));
        assert!(place("Effect2") < place(BLOOM_DOWN[0]));
        // The effects' targets live one after another, so they share textures: the chain adds two
        // at most, whatever its length.
        let with = frames.graph().plan().unwrap().textures().len();
        assert!(with <= without + LEVELS + 2, "{with} textures");
        // The effect that reads depth reads the multisampled depth through its build and layout.
        let keys = pipelines.keys();
        let templates: Vec<(u32, u32)> = keys
            .iter()
            .filter(|key| key.template >= CUSTOM)
            .map(|key| (key.template, key.permutation))
            .collect();
        assert_eq!(
            templates,
            [
                (CUSTOM, 0),
                (CUSTOM + 1, permutation::DEPTH_MULTISAMPLED),
                (CUSTOM + 2, 0)
            ]
        );
        // No effect reads the chain, so its first step reads the color that the effects leave.
        let out = frames.color_output();
        let left = frames.sampled_id(out).unwrap();
        let sources = bloom_sources(&mut frames);
        assert_eq!(
            sources.of(0, LEVELS),
            left,
            "the chain reads the effects' output"
        );
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        list.clear();
        frames
            .upload(
                &mut list,
                &mut arena,
                Output::default(),
                Grading::default(),
                Capsules::NONE,
                None,
                0,
            )
            .unwrap();
        let layouts: Vec<u32> = operands(&list, Op::CreateBindGroup)
            .iter()
            .filter(|group| {
                (IDS.effects.first_group..IDS.effects.first_group + EffectPass::GROUPS)
                    .contains(&group[0])
            })
            .map(|group| group[1])
            .collect();
        assert_eq!(
            layouts,
            [
                bind_layout::EFFECT,
                bind_layout::EFFECT_DEPTH_MS,
                bind_layout::EFFECT
            ]
        );

        // Fewer effects declare the chain again; none leave the plan as it was.
        frames.set_effects(&[], &EffectJoins::default(), [0.0; 2], None);
        set_bloom(&mut frames, None);
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        assert_eq!(frames.graph().plan().unwrap().textures().len(), without);
        assert!(frames.graph().find_pass(PASSES[0]).is_none());
    }

    #[test]
    fn an_effect_that_takes_the_place_of_another_reads_the_depth_that_it_asks_for() {
        let canvas = (1280, 720);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::None, true, false);
        let mut list = DrawList::with_capacity(8192);
        let mut arena = UploadArena::default();
        let mut bound = |depth: bool, values: f32| {
            let effect = Effect {
                template: CUSTOM + u32::from(depth),
                depth,
                bloom: None,
                values: [values; EFFECT_FLOATS],
                maps: EffectMaps::NONE,
            };
            frames.set_effects(&[effect], &EffectJoins::default(), [0.0; 2], None);
            frames.sync(&[View::default()]);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            arena.begin_frame().unwrap();
            list.clear();
            frames
                .upload(
                    &mut list,
                    &mut arena,
                    Output::default(),
                    Grading::default(),
                    Capsules::NONE,
                    None,
                    0,
                )
                .unwrap();
            let depth = frames.sampled_id(SCENE_DEPTH);
            let group = operands(&list, Op::CreateBindGroup)
                .into_iter()
                .find(|group| group[0] == IDS.effects.first_group);
            (group.map(|group| group[3 + 3 * 5 + 2]), depth)
        };
        let blank = Some(IDS.effects.blank_depth);
        assert_eq!(bound(false, 0.0).0, blank);
        let (read, depth) = bound(true, 1.0);
        assert!(depth.is_some(), "the effect's pass reads the scene's depth");
        assert_eq!(read, depth);
        assert_eq!(bound(false, 2.0).0, blank);
    }

    #[test]
    fn an_effect_that_reads_bloom_runs_after_the_chain_which_reads_the_scene_before_it() {
        let canvas = (1280, 720);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        let mut list = DrawList::with_capacity(8192);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let effect = |template, bloom| Effect {
            template,
            depth: false,
            bloom,
            values: [0.0; EFFECT_FLOATS],
            maps: EffectMaps::NONE,
        };
        let chain = [effect(CUSTOM, None), effect(CUSTOM + 1, Some(2))];
        frames.set_effects(&chain, &EffectJoins::default(), [0.0; 2], None);
        set_bloom(&mut frames, Some(ChainFrame::default()));
        frames.sync(&[View::default()]);
        let mut pipelines = PipelineCache::default();
        frames.request_pipelines(&mut pipelines, 0, 0);
        pipelines.create_new(&mut list, 1).unwrap();
        frames.request_pipelines(&mut pipelines, 1, 1);
        // As a frame does, the passes are declared after the pipelines are asked for, so the
        // effect declares its read of the chain once bloom's pipelines are built.
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let names: Vec<String> = steps(&frames).into_iter().flatten().collect();
        let place = |name: &str| names.iter().position(|n| n == name).unwrap();
        // The chain fills every level before the effect that reads one runs, and the effect that
        // reads none runs before the chain.
        // The step up into level 2, the level that the second effect reads, writes it last.
        let last = BLOOM_UP[2];
        assert!(place("Effect0") < place(BLOOM_DOWN[0]));
        assert!(place(last) < place("Effect1"));
        // The final pass still mixes the glow into the effect's output.
        assert!(place("Effect1") < place("FinalBloom"));
    }

    #[test]
    fn a_lone_effect_that_reads_bloom_keeps_the_whole_chain_and_the_glow() {
        let canvas = (1280, 720);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        let mut list = DrawList::with_capacity(8192);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let effect = Effect {
            template: CUSTOM,
            depth: false,
            bloom: Some(3),
            values: [0.0; EFFECT_FLOATS],
            maps: EffectMaps::NONE,
        };
        frames.set_effects(&[effect], &EffectJoins::default(), [0.0; 2], None);
        set_bloom(&mut frames, Some(ChainFrame::default()));
        frames.sync(&[View::default()]);
        let mut pipelines = PipelineCache::default();
        frames.request_pipelines(&mut pipelines, 0, 0);
        pipelines.create_new(&mut list, 1).unwrap();
        frames.request_pipelines(&mut pipelines, 1, 1);
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        assert!(frames.features().bloom.draws());
        let names: Vec<String> = steps(&frames).into_iter().flatten().collect();
        let place = |name: &str| names.iter().position(|n| n == name).unwrap();
        // The chain fills every level before the one effect that reads them draws, and the final
        // pass still mixes the glow into that effect's output.
        assert!(place(BLOOM_DOWN[0]) < place("Effect0"));
        assert!(place("Effect0") < place("FinalBloom"));
        // The chain's first step reads the scene color, which the effect has not drawn over yet,
        // as the passes declare.
        let out = frames.scene_output();
        let scene = frames.sampled_id(out).unwrap();
        let out = frames.color_output();
        let effect_target = frames.sampled_id(out).unwrap();
        assert_ne!(scene, effect_target);
        let sources = bloom_sources(&mut frames);
        assert_eq!(
            sources.of(0, LEVELS),
            scene,
            "the chain reads the scene, not the effect"
        );
    }

    #[test]
    fn an_effect_that_reads_bloom_draws_while_bloom_is_off_and_reads_the_chain_once_it_is_on() {
        let canvas = (1280, 720);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        let mut list = DrawList::with_capacity(8192);
        let effect = Effect {
            template: CUSTOM,
            depth: false,
            bloom: Some(2),
            values: [0.0; EFFECT_FLOATS],
            maps: EffectMaps::NONE,
        };
        frames.set_effects(&[effect], &EffectJoins::default(), [0.0; 2], None);
        set_bloom(&mut frames, Some(ChainFrame::default()));
        frames.sync(&[View::default()]);
        let mut pipelines = PipelineCache::default();
        frames.request_pipelines(&mut pipelines, 0, 0);
        pipelines.create_new(&mut list, 1).unwrap();
        frames.request_pipelines(&mut pipelines, 1, 1);
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        assert!(frames.features().bloom.draws());
        // Bloom turns off under the effect: the frame still draws, and the effect reads blank.
        set_bloom(&mut frames, None);
        frames.request_pipelines(&mut pipelines, 1, 1);
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let names: Vec<String> = steps(&frames).into_iter().flatten().collect();
        assert!(names.iter().any(|name| name == "Effect0"), "{names:?}");
        assert!(!names.iter().any(|name| name == BLOOM_DOWN[0]), "{names:?}");
        assert_eq!(frames.effect_blooms()[0].textures, (0, 0));
        // Bloom turns on again: the effect waits for the chain and reads its level.
        set_bloom(&mut frames, Some(ChainFrame::default()));
        frames.request_pipelines(&mut pipelines, 1, 1);
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let names: Vec<String> = steps(&frames).into_iter().flatten().collect();
        let place = |name: &str| names.iter().position(|n| n == name).unwrap();
        assert!(place(BLOOM_UP[2]) < place("Effect0"));
        // The base has 360 rows here, so the effect's level lies between two drawn ones. A lower
        // scale moves the mix with no pass declared again.
        for thousandths in [1000, 800] {
            frames
                .prepare(
                    &mut list,
                    canvas,
                    RenderScale::from_thousandths(thousandths),
                )
                .unwrap();
            let read = frames.effect_blooms()[0];
            assert!(read.next > 0.0 && read.next < 1.0, "{read:?}");
            assert!(read.textures.0 != 0 && read.textures.1 != 0, "{read:?}");
            assert_ne!(read.textures.0, read.textures.1);
        }
    }

    #[test]
    fn effects_join_once_their_group_is_built_and_fold_into_the_final_pass() {
        let canvas = (1280, 720);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        let mut list = DrawList::with_capacity(8192);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let effect = |template, depth| Effect {
            template,
            depth,
            bloom: None,
            values: [0.0; EFFECT_FLOATS],
            maps: EffectMaps::NONE,
        };
        let chain = [
            effect(CUSTOM, false),
            effect(CUSTOM + 1, false),
            effect(CUSTOM + 2, true),
        ];
        let mut joins = EffectJoins::default();
        joins.groups[1] = (2, CUSTOM + 10);
        let mut pipelines = PipelineCache::default();
        // Frames after the first: a pipeline draws once a frame drew with it built.
        let frame = |frames: &mut FrameGraph,
                     pipelines: &mut PipelineCache,
                     joins: &EffectJoins,
                     built: u32,
                     list: &mut DrawList| {
            frames.set_effects(&chain, joins, [0.0; 2], None);
            frames.request_pipelines(pipelines, built, built);
            pipelines.create_new(list, built + 1).unwrap();
            frames.sync(&[View::default()]);
            frames.prepare(list, canvas, RenderScale::FULL).unwrap();
            steps(frames).into_iter().flatten().collect::<Vec<String>>()
        };
        let effect_passes = |names: &[String]| {
            names
                .iter()
                .filter(|name| name.starts_with("Effect"))
                .count()
        };
        // The effects draw alone while they build, and while their group's pipeline builds after
        // them, and then as one.
        let names = frame(&mut frames, &mut pipelines, &joins, 5, &mut list);
        assert_eq!(effect_passes(&names), 3);
        assert!(
            pipelines
                .keys()
                .iter()
                .all(|key| key.template != CUSTOM + 10)
        );
        let names = frame(&mut frames, &mut pipelines, &joins, 6, &mut list);
        assert_eq!(effect_passes(&names), 3);
        let names = frame(&mut frames, &mut pipelines, &joins, 7, &mut list);
        assert_eq!(effect_passes(&names), 2);
        let group = pipelines
            .keys()
            .iter()
            .find(|key| key.template == CUSTOM + 10)
            .expect("the group asked for its pipeline");
        assert_eq!(group.permutation, permutation::DEPTH_MULTISAMPLED);
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        list.clear();
        frames
            .upload(
                &mut list,
                &mut arena,
                Output::default(),
                Grading::default(),
                Capsules::NONE,
                None,
                0,
            )
            .unwrap();
        let bound: Vec<Vec<u32>> = operands(&list, Op::CreateBindGroup)
            .into_iter()
            .filter(|group| group[0] == IDS.effects.first_group + MAX_EFFECTS as u32 + 1)
            .collect();
        assert_eq!(bound.len(), 1, "the group binds once");
        assert_eq!(bound[0][3 + 4], BUFFER_BYTES as u32);

        // Folded, the group's effects leave their passes, and the final pass reads the first
        // effect's target with its fold build, once that build's pipeline is built.
        joins.fold = Some((1, CUSTOM + 11));
        let names = frame(&mut frames, &mut pipelines, &joins, 8, &mut list);
        assert_eq!(effect_passes(&names), 2, "the fold waits for its pipeline");
        let names = frame(&mut frames, &mut pipelines, &joins, 9, &mut list);
        assert_eq!(effect_passes(&names), 1);
        let fold = pipelines
            .keys()
            .iter()
            .position(|key| key.template == CUSTOM + 11)
            .expect("the final pass asked for its fold build") as u32
            + 1;
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        list.clear();
        frames
            .upload(
                &mut list,
                &mut arena,
                Output::default(),
                Grading::default(),
                Capsules::NONE,
                None,
                0,
            )
            .unwrap();
        let layouts: Vec<u32> = operands(&list, Op::CreateBindGroup)
            .iter()
            .map(|group| group[1])
            .collect();
        assert!(layouts.contains(&bind_layout::FINAL_EFFECTS_DEPTH_MS));
        list.clear();
        frames
            .record(
                &mut list,
                |_| [0.0; 4],
                |_| false,
                |_, _| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
            )
            .unwrap();
        assert!(
            operands(&list, Op::SetPipeline)
                .iter()
                .any(|set| set[0] == fold)
        );

        // Bloom reads the effects' image, so nothing folds while it is on, and a new fold builds
        // nothing until bloom is off.
        set_bloom(&mut frames, Some(ChainFrame::default()));
        let names = frame(&mut frames, &mut pipelines, &joins, 10, &mut list);
        assert_eq!(effect_passes(&names), 2);
        joins.fold = Some((1, CUSTOM + 12));
        let names = frame(&mut frames, &mut pipelines, &joins, 11, &mut list);
        assert_eq!(effect_passes(&names), 2);
        let asked = |pipelines: &PipelineCache| {
            pipelines
                .keys()
                .iter()
                .any(|key| key.template == CUSTOM + 12)
        };
        assert!(!asked(&pipelines), "a fold beside bloom builds nothing");
        set_bloom(&mut frames, None);
        let names = frame(&mut frames, &mut pipelines, &joins, 12, &mut list);
        assert_eq!(effect_passes(&names), 2, "the fold waits for its pipeline");
        assert!(asked(&pipelines));
        let names = frame(&mut frames, &mut pipelines, &joins, 13, &mut list);
        assert_eq!(effect_passes(&names), 1);
    }

    #[test]
    fn effects_that_a_restart_adds_draw_alone_until_their_join_is_really_built() {
        let canvas = (1280, 720);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        let mut list = DrawList::with_capacity(8192);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        let effect = |template| Effect {
            template,
            depth: false,
            bloom: None,
            values: [0.0; EFFECT_FLOATS],
            maps: EffectMaps::NONE,
        };
        let chain = [effect(CUSTOM), effect(CUSTOM + 1)];
        let mut joins = EffectJoins::default();
        joins.groups[0] = (2, CUSTOM + 10);
        joins.fold = Some((0, CUSTOM + 11));
        let mut pipelines = PipelineCache::default();
        let mut frame = |frame: u32, built: u32, joins_built: u32| {
            frames.set_effects(&chain, &joins, [0.0; 2], None);
            frames.request_pipelines(&mut pipelines, built, joins_built);
            pipelines.create_new(&mut list, frame).unwrap();
            frames.sync(&[View::default()]);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            let names = steps(&frames)
                .into_iter()
                .flatten()
                .collect::<Vec<String>>();
            let joined = pipelines
                .keys()
                .iter()
                .any(|key| key.template >= CUSTOM + 10);
            let passes = names
                .iter()
                .filter(|name| name.starts_with("Effect"))
                .count();
            (passes, joined)
        };
        // The frames of a restart count every pipeline as built, so the effects draw alone at once
        // and hold the frame for their builds. Their join keeps the real state, so it asks for no
        // pipeline until the effects are really built, and no frame counts a join as built before
        // the thread that draws could report its build failed.
        assert_eq!(frame(5, 0, 4), (2, false));
        assert_eq!(frame(6, 0, 4), (2, false));
        // Once the thread that draws drew the restart, the group and the fold ask, and draw once
        // they are built.
        assert_eq!(frame(7, 6, 6), (2, true));
        assert_eq!(frame(8, 7, 7), (0, true));
    }

    #[test]
    fn the_8_bit_path_runs_no_effects() {
        let mut frames = frame_graph(format::CANVAS, Antialias::Msaa, true, false);
        let effect = Effect {
            template: CUSTOM,
            depth: false,
            bloom: None,
            values: [0.0; EFFECT_FLOATS],
            maps: EffectMaps::NONE,
        };
        frames.set_effects(&[effect], &EffectJoins::default(), [0.0; 2], None);
        frames.sync(&[View::default()]);
        assert!(frames.graph().find_pass(PASSES[0]).is_none());
    }
}
