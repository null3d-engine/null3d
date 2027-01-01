//! The full-screen draws that the blended layers and the copies of the scene's depth share: each
//! draws one triangle over its render pass's target, from textures of the plan. The weighted, the
//! moment and the single layers record their depth copies, their composites and their filters with
//! them.

use null3d_gpu::drawlist::{
    DrawList, Op, format, layout as bind_layout, permutation, resource_kind, state_flags,
};

use crate::frame::RecordError;
use crate::frame_graph::DEPTH_FORMAT;
use crate::frame_step::{BuilderPart, StepDevice};
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};

/// The most textures of the plan that one draw reads.
const TEXTURES: usize = 2;
/// The most entries of a draw's bind group: its textures, then what else it reads.
const ENTRIES: usize = 4;
/// The words of an entry in the draw list: its binding, kind and id, then its range.
const ENTRY_WORDS: usize = 5;

/// One triangle over a render pass's target, with its pipeline and its bind group.
#[derive(Debug)]
pub(crate) struct TrianglePass {
    /// The id of the bind group.
    group: u32,
    /// The pipeline's id, with the key it was asked for.
    asked: Option<(u32, PipelineKey)>,
    /// The textures that the bind group reads, or zeros before it exists.
    bound: [u32; TEXTURES],
}

impl TrianglePass {
    /// The draw, whose bind group takes the id `group`.
    pub(crate) fn new(group: u32) -> Self {
        Self {
            group,
            asked: None,
            bound: [0; TEXTURES],
        }
    }

    /// The id of the pipeline of `key`, which the cache searches for only when the key changed.
    pub(crate) fn request(&mut self, pipelines: &mut PipelineCache, key: PipelineKey) -> u32 {
        match self.asked {
            Some((id, had)) if had == key => id,
            _ => {
                let id = pipelines.id(key);
                self.asked = Some((id, key));
                id
            }
        }
    }

    /// Binds the draw to `textures` of the plan, and after them to `rest`, each a resource kind and
    /// an id that stay the same. The group is made when it is new, a texture moved, or the frame
    /// made the plan's textures again.
    #[optimize(size)]
    pub(crate) fn bind(
        &mut self,
        list: &mut DrawList,
        layout: u32,
        textures: &[u32],
        rest: &[(u32, u32)],
        textures_made: bool,
    ) -> Result<(), RecordError> {
        let mut bound = [0; TEXTURES];
        bound[..textures.len()].copy_from_slice(textures);
        if !textures_made && self.bound == bound {
            return Ok(());
        }
        let count = textures.len() + rest.len();
        let mut words = [0; 3 + ENTRIES * ENTRY_WORDS];
        words[..3].copy_from_slice(&[self.group, layout, count as u32]);
        let textures = textures.iter().map(|&id| (resource_kind::TEXTURE, id));
        let entries = textures.chain(rest.iter().copied());
        for (place, (kind, id)) in entries.enumerate() {
            let at = 3 + place * ENTRY_WORDS;
            words[at..at + 3].copy_from_slice(&[place as u32, kind, id]);
        }
        list.push(Op::CreateBindGroup, &words[..3 + count * ENTRY_WORDS])?;
        self.bound = bound;
        Ok(())
    }

    /// Records the draw inside the render pass that the render graph began, with its bind group at
    /// index 0.
    pub(crate) fn record(&self, list: &mut DrawList) -> Result<(), RecordError> {
        self.record_at(list, 0, &mut |_| Ok(()))
    }

    /// Records the draw with its bind group at index 1, and the camera's frame group at index 0,
    /// which `builder` binds.
    pub(crate) fn record_with_camera(
        &self,
        list: &mut DrawList,
        builder: BuilderPart<'_>,
    ) -> Result<(), RecordError> {
        self.record_at(list, 1, builder)
    }

    #[inline(never)]
    fn record_at(
        &self,
        list: &mut DrawList,
        index: u32,
        builder: BuilderPart<'_>,
    ) -> Result<(), RecordError> {
        let Some((pipeline, _)) = self.asked else {
            return Ok(());
        };
        list.push(Op::SetPipeline, &[pipeline])?;
        list.push(Op::SetBindGroup, &[index, self.group, 0])?;
        builder(list)?;
        list.push(Op::Draw, &[3, 1, 0, 0])?;
        Ok(())
    }

    /// Forgets the textures that the bind group names, so the next frame makes it again.
    pub(crate) fn forget_sources(&mut self) {
        self.bound = [0; TEXTURES];
    }
}

/// Records a draw of the triangle that covers the target, with `pipeline` and with `group` at index 0.
#[inline(never)]
pub(crate) fn draw_triangle(
    list: &mut DrawList,
    pipeline: u32,
    group: u32,
) -> Result<(), RecordError> {
    list.push(Op::SetPipeline, &[pipeline])?;
    list.push(Op::SetBindGroup, &[0, group, 0])?;
    list.push(Op::Draw, &[3, 1, 0, 0])?;
    Ok(())
}

/// Keeps the draws that follow in the render pass to the target's first corner.
#[inline(never)]
pub(crate) fn set_corner(
    list: &mut DrawList,
    (width, height): (u32, u32),
) -> Result<(), RecordError> {
    let depth = [0f32.to_bits(), 1f32.to_bits()];
    list.push(Op::SetViewport, &[0, 0, width, height, depth[0], depth[1]])?;
    list.push(Op::SetScissor, &[0, 0, width, height])?;
    Ok(())
}

/// The pipeline of `template` that draws into a target of `color_format` with one sample, and
/// nothing else.
pub(crate) fn plain_key(template: u32, color_format: u32) -> PipelineKey {
    PipelineKey {
        template,
        permutation: 0,
        vertex_format: 0,
        color_format,
        depth_format: format::NONE,
        samples: 1,
        state: state_flags::CULL_NONE,
        bias: DepthBias::NONE,
    }
}

/// The pipeline of `template` that blends a layer over the scene color. On the 8-bit path it takes
/// the build that applies the output transform to the layer's light.
pub(crate) fn composite_key(template: u32, device: StepDevice) -> PipelineKey {
    PipelineKey {
        permutation: if device.color.is_hdr() {
            0
        } else {
            permutation::TONE_MAP
        },
        samples: device.scene_samples,
        state: state_flags::CULL_NONE | state_flags::BLEND_NORMAL,
        ..plain_key(template, device.color.format())
    }
}

/// The pipeline of `template` that copies one sample of the scene depth into a layer's own depth
/// target. It draws first in the layer's pass, whose color target of `color_format` it names and
/// leaves alone.
pub(crate) fn depth_key(template: u32, color_format: u32) -> PipelineKey {
    PipelineKey {
        depth_format: DEPTH_FORMAT,
        state: state_flags::CULL_NONE | state_flags::NO_COLOR_WRITE,
        ..plain_key(template, color_format)
    }
}

/// The layout of a group that reads one sample of the scene depth: `multisampled`, or the layout of
/// one plain texture for a depth of one sample. WebGL2's backend binds a copy of one sample in place
/// of a multisampled depth.
pub(crate) fn depth_layout(device: StepDevice, multisampled: u32) -> u32 {
    if device.depth_samples() > 1 {
        multisampled
    } else {
        bind_layout::VIEW_COPY
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use null3d_gpu::drawlist::{decode, template};

    fn groups(list: &DrawList) -> Vec<Vec<u32>> {
        decode(list.words())
            .map(Result::unwrap)
            .filter(|command| command.op == Op::CreateBindGroup)
            .map(|command| command.operands.to_vec())
            .collect()
    }

    #[test]
    fn a_pipeline_is_asked_for_again_only_when_its_key_changes() {
        let mut pipelines = PipelineCache::default();
        let mut pass = TrianglePass::new(7);
        let key = plain_key(template::WEIGHTED_COMPOSITE, format::RGBA16_FLOAT);
        let first = pass.request(&mut pipelines, key);
        assert_eq!(pass.request(&mut pipelines, key), first);
        let other = depth_key(template::WEIGHTED_DEPTH, format::RGBA16_FLOAT);
        assert_ne!(pass.request(&mut pipelines, other), first);
    }

    #[test]
    fn a_group_is_made_again_only_when_its_textures_change() {
        let mut list = DrawList::with_capacity(128);
        let mut pass = TrianglePass::new(7);
        let sampler = [(resource_kind::SAMPLER, 9)];
        pass.bind(&mut list, 20, &[3, 4], &sampler, false).unwrap();
        pass.bind(&mut list, 20, &[3, 4], &sampler, false).unwrap();
        let (texture, kind) = (resource_kind::TEXTURE, resource_kind::SAMPLER);
        #[rustfmt::skip]
        let made = [7, 20, 3, 0, texture, 3, 0, 0, 1, texture, 4, 0, 0, 2, kind, 9, 0, 0];
        assert_eq!(groups(&list), [made]);
        pass.bind(&mut list, 20, &[3, 5], &sampler, false).unwrap();
        pass.bind(&mut list, 20, &[3, 5], &sampler, true).unwrap();
        pass.forget_sources();
        pass.bind(&mut list, 20, &[3, 5], &sampler, false).unwrap();
        assert_eq!(groups(&list).len(), 4);
    }
}
