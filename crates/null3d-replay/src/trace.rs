//! A bridge that records the operations it receives, for tests.

use crate::bridge::{RenderPipelineBinding, ReplayBridge};
use crate::error::BridgeError;
use null3d_gpu::drawlist::state_flags;
use std::collections::HashMap;

/// What the trace bridge holds for a render or compute pipeline slot.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PipelineSlot {
    /// The pipeline builds in the background; draws or dispatches that use it do nothing.
    Building,
    /// The pipeline is ready. `lines` is true for a render pipeline that draws line lists.
    Ready { lines: bool },
}

/// One operation recorded by [`TraceBridge`].
#[derive(Clone, Debug, PartialEq)]
pub enum TraceEntry {
    CreateBuffer {
        id: u32,
        size: u32,
        usage: u32,
    },
    WriteBuffer {
        id: u32,
        offset: u32,
        source: u32,
        size: u32,
    },
    DestroyBuffer {
        id: u32,
    },
    CreateTexture {
        operands: Vec<u32>,
    },
    DestroyTexture {
        id: u32,
    },
    CreateTextureView {
        operands: Vec<u32>,
    },
    CreateBindView {
        operands: Vec<u32>,
    },
    CreateSampler {
        operands: Vec<u32>,
    },
    CreateBindGroup {
        operands: Vec<u32>,
    },
    ClearBuffer {
        id: u32,
        offset: u32,
        size: u32,
    },
    WriteTexture {
        operands: Vec<u32>,
    },
    UploadImage {
        operands: Vec<u32>,
    },
    ReleaseImage {
        id: u32,
    },
    ResizeCanvas {
        width: u32,
        height: u32,
    },
    CreateRenderPipeline {
        operands: Vec<u32>,
    },
    CreateComputePipeline {
        operands: Vec<u32>,
    },
    DestroyPipeline {
        id: u32,
    },
    SetRenderPipeline {
        id: u32,
        ready: bool,
        lines: bool,
    },
    SetComputePipeline {
        id: u32,
        ready: bool,
    },
    BeginRenderPass {
        operands: Vec<u32>,
        label: u32,
        scope: u32,
    },
    EndRenderPass,
    SetBindGroup {
        index: u32,
        group: u32,
        offsets: Vec<u32>,
        rebuild: bool,
    },
    SetVertexBuffer {
        slot: u32,
        buffer: u32,
        offset: u32,
        size: u32,
    },
    SetIndexBuffer {
        buffer: u32,
        format: u32,
        offset: u32,
        size: u32,
    },
    SetViewport {
        x: u32,
        y: u32,
        width: u32,
        height: u32,
        min_depth: f32,
        max_depth: f32,
    },
    SetScissor {
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    },
    Draw {
        vertices: u32,
        instances: u32,
        first_vertex: u32,
        first_instance: u32,
    },
    DrawIndexed {
        indices: u32,
        instances: u32,
        first_index: u32,
        base_vertex: i32,
        first_instance: u32,
    },
    DrawIndexedIndirect {
        buffer: u32,
        offset: u32,
    },
    BeginComputePass {
        label: u32,
        scope: u32,
    },
    EndComputePass,
    Dispatch {
        x: u32,
        y: u32,
        z: u32,
    },
    ClearTexture {
        texture: u32,
        base_layer: u32,
        layer_count: u32,
    },
    CopyBufferToBuffer {
        source: u32,
        source_offset: u32,
        destination: u32,
        destination_offset: u32,
        size: u32,
    },
    CopyTextureToTexture {
        operands: Vec<u32>,
    },
    CopyTextureToBuffer {
        operands: Vec<u32>,
    },
    ReadBuffer {
        buffer: u32,
        offset: u32,
        size: u32,
        destination: u32,
        slot: u32,
    },
    GenerateMipmaps {
        texture: u32,
        layer: u32,
    },
    GenerateTexture {
        operands: Vec<u32>,
    },
    SkyMapStep {
        operands: Vec<u32>,
    },
    ProbeFilter {
        operands: Vec<u32>,
    },
    CopyIntoImage {
        operands: Vec<u32>,
    },
    Submit,
}

/// A bridge that records each operation and holds simple pipeline slots.
pub struct TraceBridge {
    trace: Vec<TraceEntry>,
    auto_ready: bool,
    render_pipelines: HashMap<u32, PipelineSlot>,
    compute_pipelines: HashMap<u32, PipelineSlot>,
}

impl Default for TraceBridge {
    fn default() -> Self {
        Self::new()
    }
}

impl TraceBridge {
    /// A bridge whose pipeline creates become ready immediately.
    pub fn new() -> Self {
        Self::with_auto_ready(true)
    }

    /// A bridge whose pipeline creates enter the building state, or become ready at once.
    pub fn with_auto_ready(auto_ready: bool) -> Self {
        Self {
            trace: Vec::new(),
            auto_ready,
            render_pipelines: HashMap::new(),
            compute_pipelines: HashMap::new(),
        }
    }

    pub fn trace(&self) -> &[TraceEntry] {
        &self.trace
    }

    pub fn clear_trace(&mut self) {
        self.trace.clear();
    }

    pub fn set_render_pipeline_slot(&mut self, id: u32, slot: PipelineSlot) {
        self.render_pipelines.insert(id, slot);
    }

    pub fn set_compute_pipeline_slot(&mut self, id: u32, slot: PipelineSlot) {
        self.compute_pipelines.insert(id, slot);
    }

    pub fn render_pipeline_slot(&self, id: u32) -> Option<PipelineSlot> {
        self.render_pipelines.get(&id).copied()
    }

    pub fn compute_pipeline_slot(&self, id: u32) -> Option<PipelineSlot> {
        self.compute_pipelines.get(&id).copied()
    }

    fn push(&mut self, entry: TraceEntry) {
        self.trace.push(entry);
    }
}

impl ReplayBridge for TraceBridge {
    fn create_buffer(&mut self, id: u32, size: u32, usage: u32) -> Result<(), BridgeError> {
        self.push(TraceEntry::CreateBuffer { id, size, usage });
        Ok(())
    }

    fn write_buffer(
        &mut self,
        id: u32,
        offset: u32,
        source: u32,
        size: u32,
    ) -> Result<(), BridgeError> {
        self.push(TraceEntry::WriteBuffer {
            id,
            offset,
            source,
            size,
        });
        Ok(())
    }

    fn destroy_buffer(&mut self, id: u32) -> Result<(), BridgeError> {
        self.push(TraceEntry::DestroyBuffer { id });
        Ok(())
    }

    fn create_texture(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.push(TraceEntry::CreateTexture {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn destroy_texture(&mut self, id: u32) -> Result<(), BridgeError> {
        self.push(TraceEntry::DestroyTexture { id });
        Ok(())
    }

    fn create_texture_view(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.push(TraceEntry::CreateTextureView {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn create_bind_view(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.push(TraceEntry::CreateBindView {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn create_sampler(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.push(TraceEntry::CreateSampler {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn create_bind_group(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.push(TraceEntry::CreateBindGroup {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn clear_buffer(&mut self, id: u32, offset: u32, size: u32) -> Result<(), BridgeError> {
        self.push(TraceEntry::ClearBuffer { id, offset, size });
        Ok(())
    }

    fn write_texture(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.push(TraceEntry::WriteTexture {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn upload_image(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.push(TraceEntry::UploadImage {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn release_image(&mut self, id: u32) -> Result<(), BridgeError> {
        self.push(TraceEntry::ReleaseImage { id });
        Ok(())
    }

    fn resize_canvas(&mut self, width: u32, height: u32) -> Result<(), BridgeError> {
        self.push(TraceEntry::ResizeCanvas { width, height });
        Ok(())
    }

    fn create_render_pipeline(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        let id = operands[0];
        let lines = operands[6] & state_flags::LINE_LIST != 0;
        let slot = if self.auto_ready {
            PipelineSlot::Ready { lines }
        } else {
            PipelineSlot::Building
        };
        self.render_pipelines.insert(id, slot);
        self.push(TraceEntry::CreateRenderPipeline {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn create_compute_pipeline(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        let id = operands[0];
        let slot = if self.auto_ready {
            PipelineSlot::Ready { lines: false }
        } else {
            PipelineSlot::Building
        };
        self.compute_pipelines.insert(id, slot);
        self.push(TraceEntry::CreateComputePipeline {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn destroy_pipeline(&mut self, id: u32) -> Result<(), BridgeError> {
        self.render_pipelines.remove(&id);
        self.push(TraceEntry::DestroyPipeline { id });
        Ok(())
    }

    fn set_render_pipeline(&mut self, id: u32) -> Result<RenderPipelineBinding, BridgeError> {
        let Some(slot) = self.render_pipelines.get(&id).copied() else {
            return Err(BridgeError::Missing {
                what: "render pipeline",
                id,
            });
        };
        let binding = match slot {
            PipelineSlot::Ready { lines } => RenderPipelineBinding { ready: true, lines },
            PipelineSlot::Building => RenderPipelineBinding {
                ready: false,
                lines: false,
            },
        };
        self.push(TraceEntry::SetRenderPipeline {
            id,
            ready: binding.ready,
            lines: binding.lines,
        });
        Ok(binding)
    }

    fn set_compute_pipeline(&mut self, id: u32) -> Result<bool, BridgeError> {
        let Some(slot) = self.compute_pipelines.get(&id).copied() else {
            return Err(BridgeError::Missing {
                what: "compute pipeline",
                id,
            });
        };
        let ready = matches!(slot, PipelineSlot::Ready { .. });
        self.push(TraceEntry::SetComputePipeline { id, ready });
        Ok(ready)
    }

    fn begin_render_pass(
        &mut self,
        operands: &[u32],
        label: u32,
        scope: u32,
    ) -> Result<(), BridgeError> {
        self.push(TraceEntry::BeginRenderPass {
            operands: operands.to_vec(),
            label,
            scope,
        });
        Ok(())
    }

    fn end_render_pass(&mut self) -> Result<(), BridgeError> {
        self.push(TraceEntry::EndRenderPass);
        Ok(())
    }

    fn set_bind_group(
        &mut self,
        index: u32,
        group: u32,
        offsets: &[u32],
        rebuild: bool,
    ) -> Result<(), BridgeError> {
        self.push(TraceEntry::SetBindGroup {
            index,
            group,
            offsets: offsets.to_vec(),
            rebuild,
        });
        Ok(())
    }

    fn set_vertex_buffer(
        &mut self,
        slot: u32,
        buffer: u32,
        offset: u32,
        size: u32,
    ) -> Result<(), BridgeError> {
        self.push(TraceEntry::SetVertexBuffer {
            slot,
            buffer,
            offset,
            size,
        });
        Ok(())
    }

    fn set_index_buffer(
        &mut self,
        buffer: u32,
        format: u32,
        offset: u32,
        size: u32,
    ) -> Result<(), BridgeError> {
        self.push(TraceEntry::SetIndexBuffer {
            buffer,
            format,
            offset,
            size,
        });
        Ok(())
    }

    fn set_viewport(
        &mut self,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
        min_depth: f32,
        max_depth: f32,
    ) -> Result<(), BridgeError> {
        self.push(TraceEntry::SetViewport {
            x,
            y,
            width,
            height,
            min_depth,
            max_depth,
        });
        Ok(())
    }

    fn set_scissor(&mut self, x: u32, y: u32, width: u32, height: u32) -> Result<(), BridgeError> {
        self.push(TraceEntry::SetScissor {
            x,
            y,
            width,
            height,
        });
        Ok(())
    }

    fn draw(
        &mut self,
        vertices: u32,
        instances: u32,
        first_vertex: u32,
        first_instance: u32,
    ) -> Result<(), BridgeError> {
        self.push(TraceEntry::Draw {
            vertices,
            instances,
            first_vertex,
            first_instance,
        });
        Ok(())
    }

    fn draw_indexed(
        &mut self,
        indices: u32,
        instances: u32,
        first_index: u32,
        base_vertex: i32,
        first_instance: u32,
    ) -> Result<(), BridgeError> {
        self.push(TraceEntry::DrawIndexed {
            indices,
            instances,
            first_index,
            base_vertex,
            first_instance,
        });
        Ok(())
    }

    fn draw_indexed_indirect(&mut self, buffer: u32, offset: u32) -> Result<(), BridgeError> {
        self.push(TraceEntry::DrawIndexedIndirect { buffer, offset });
        Ok(())
    }

    fn begin_compute_pass(&mut self, label: u32, scope: u32) -> Result<(), BridgeError> {
        self.push(TraceEntry::BeginComputePass { label, scope });
        Ok(())
    }

    fn end_compute_pass(&mut self) -> Result<(), BridgeError> {
        self.push(TraceEntry::EndComputePass);
        Ok(())
    }

    fn dispatch(&mut self, x: u32, y: u32, z: u32) -> Result<(), BridgeError> {
        self.push(TraceEntry::Dispatch { x, y, z });
        Ok(())
    }

    fn clear_texture(
        &mut self,
        texture: u32,
        base_layer: u32,
        layer_count: u32,
    ) -> Result<(), BridgeError> {
        self.push(TraceEntry::ClearTexture {
            texture,
            base_layer,
            layer_count,
        });
        Ok(())
    }

    fn copy_buffer_to_buffer(
        &mut self,
        source: u32,
        source_offset: u32,
        destination: u32,
        destination_offset: u32,
        size: u32,
    ) -> Result<(), BridgeError> {
        self.push(TraceEntry::CopyBufferToBuffer {
            source,
            source_offset,
            destination,
            destination_offset,
            size,
        });
        Ok(())
    }

    fn copy_texture_to_texture(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.push(TraceEntry::CopyTextureToTexture {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn copy_texture_to_buffer(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.push(TraceEntry::CopyTextureToBuffer {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn read_buffer(
        &mut self,
        buffer: u32,
        offset: u32,
        size: u32,
        destination: u32,
        slot: u32,
    ) -> Result<(), BridgeError> {
        self.push(TraceEntry::ReadBuffer {
            buffer,
            offset,
            size,
            destination,
            slot,
        });
        Ok(())
    }

    fn generate_mipmaps(&mut self, texture: u32, layer: u32) -> Result<(), BridgeError> {
        self.push(TraceEntry::GenerateMipmaps { texture, layer });
        Ok(())
    }

    fn generate_texture(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.push(TraceEntry::GenerateTexture {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn sky_map_step(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.push(TraceEntry::SkyMapStep {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn probe_filter(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.push(TraceEntry::ProbeFilter {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn copy_into_image(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.push(TraceEntry::CopyIntoImage {
            operands: operands.to_vec(),
        });
        Ok(())
    }

    fn submit(&mut self) -> Result<(), BridgeError> {
        self.push(TraceEntry::Submit);
        Ok(())
    }
}
