//! The steps that the order-independent layers share: a pipeline that a layer asks for again only
//! when its key changes, and a draw of one triangle over a render pass's target. The weighted, the
//! moment and the single layers record their depth copies and most of their composites with them.

use null3d_gpu::drawlist::{DrawList, Op};

use crate::frame::RecordError;
use crate::pipelines::{PipelineCache, PipelineKey};

/// A pipeline id with the key it was asked for.
pub(crate) type Asked = (u32, PipelineKey);

/// The id of the pipeline of `key`, which the cache searches for only when the key changed.
pub(crate) fn request(
    asked: &mut Option<Asked>,
    pipelines: &mut PipelineCache,
    key: PipelineKey,
) -> u32 {
    match *asked {
        Some((id, had)) if had == key => id,
        _ => {
            let id = pipelines.id(key);
            *asked = Some((id, key));
            id
        }
    }
}

/// Records one triangle over the render pass's target with the pipeline of `asked`, and the bind
/// group `group` at index 0.
pub(crate) fn record(
    list: &mut DrawList,
    asked: Option<Asked>,
    group: u32,
) -> Result<(), RecordError> {
    let Some((pipeline, ..)) = asked else {
        return Ok(());
    };
    list.push(Op::SetPipeline, &[pipeline])?;
    list.push(Op::SetBindGroup, &[0, group, 0])?;
    list.push(Op::Draw, &[3, 1, 0, 0])?;
    Ok(())
}
