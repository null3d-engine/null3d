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
//! ([`crate::light_tables`]), past the area lights' tables. Each cascade's part draws right after the
//! cascade's own pass, so the two always hold the same casters, and a cascade that keeps its layer
//! keeps its part. A part that has never drawn holds zeros, and the search then reads every place.
//! The pass draws nothing in frames without soft edges, whose parts grow old. The first frame with
//! soft edges again therefore draws every cascade, and every part with it
//! (`SceneSettings::shadow_frame`).
//!
//! Only WebGPU has the pass. WebGL2's search reads every place.

use null3d_gpu::drawlist::{
    DrawList, NO_TARGET, Op, format, layout as bind_layout, pass_flags, resource_kind, state_flags,
    template,
};
use null3d_gpu::pass_role::{self, PassRole};

use crate::frame::RecordError;
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};
use crate::shadows::MAX_CASCADES;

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
    /// and the group of the shadow map `map`, of `map_size` texels a side, which `remade` says the
    /// frame made again. The pass draws nothing without soft edges, while its pipeline is not `built`,
    /// or while the array or the shadow map has no room for it.
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        array: Option<((u32, u32), u32)>,
        (map, remade): (u32, bool),
        map_size: Option<u32>,
        built: impl Fn(u32) -> bool,
    ) -> Result<(), RecordError> {
        self.side = None;
        let ids = self.ids;
        if remade {
            self.bound = None;
        }
        let (Some((array, size)), Some(map_size), true) = (
            array,
            map_size,
            self.soft && self.pipeline.is_some_and(built),
        ) else {
            return Ok(());
        };
        let side = map_size / BLOCK;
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
        Ok(())
    }

    /// Records the part of `cascade`, whose layer of the shadow map the pass before drew.
    pub(crate) fn record(&self, list: &mut DrawList, cascade: usize) -> Result<(), RecordError> {
        let (Some(side), Some(pipeline)) = (self.side, self.pipeline) else {
            return Ok(());
        };
        let (layer, x, y) = PARTS[cascade];
        let zero = 0f32.to_bits();
        list.push(
            Op::BeginRenderPass,
            &[
                self.ids.views + layer - FIRST_LAYER,
                NO_TARGET,
                NO_TARGET,
                zero,
                zero,
                zero,
                zero,
                zero,
                pass_flags::STORE_COLOR,
                pass_role::label(PassRole::SunReach, cascade as u32),
            ],
        )?;
        list.push(Op::SetViewport, &[x, y, side, side, zero, 1f32.to_bits()])?;
        list.push(Op::SetPipeline, &[pipeline])?;
        list.push(Op::SetBindGroup, &[0, self.ids.group, 0])?;
        list.push(Op::Draw, &[3, 1, 3 * cascade as u32, 0])?;
        list.push(Op::EndRenderPass, &[])?;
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
