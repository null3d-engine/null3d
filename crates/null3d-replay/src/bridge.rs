//! The operations that the replay asks of the host bridge.

use crate::error::BridgeError;

/// What the bridge reports after binding a render pipeline.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RenderPipelineBinding {
    /// True when the bridge bound a ready pipeline; false while the pipeline builds.
    pub ready: bool,
    /// True when the pipeline draws line lists rather than triangles.
    pub lines: bool,
}

/// Carries out the GPU operations that the replay loop decodes.
///
/// The native host implements this trait over the C ABI wrapper around the Dawn bridge. Tests
/// use [`crate::trace::TraceBridge`]. Resource ids are draw-list ids; the bridge resolves them and
/// reports a missing id as [`BridgeError::Missing`]. Slices passed to the bridge are valid only for
/// the duration of the call.
pub trait ReplayBridge {
    // Resource lifecycle and uploads.

    fn create_buffer(&mut self, id: u32, size: u32, usage: u32) -> Result<(), BridgeError>;
    fn write_buffer(
        &mut self,
        id: u32,
        offset: u32,
        source: u32,
        size: u32,
    ) -> Result<(), BridgeError>;
    fn destroy_buffer(&mut self, id: u32) -> Result<(), BridgeError>;
    fn create_texture(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn destroy_texture(&mut self, id: u32) -> Result<(), BridgeError>;
    fn create_texture_view(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn create_bind_view(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn create_sampler(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn create_bind_group(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn clear_buffer(&mut self, id: u32, offset: u32, size: u32) -> Result<(), BridgeError>;
    fn write_texture(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn upload_image(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn release_image(&mut self, id: u32) -> Result<(), BridgeError>;
    fn resize_canvas(&mut self, width: u32, height: u32) -> Result<(), BridgeError>;

    // Pipelines.

    fn create_render_pipeline(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn create_compute_pipeline(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn destroy_pipeline(&mut self, id: u32) -> Result<(), BridgeError>;
    /// Binds a ready render pipeline, or reports that its build is pending.
    fn set_render_pipeline(&mut self, id: u32) -> Result<RenderPipelineBinding, BridgeError>;
    /// Binds a ready compute pipeline and returns true, or returns false while it builds.
    fn set_compute_pipeline(&mut self, id: u32) -> Result<bool, BridgeError>;

    // Render pass state and draws.

    fn begin_render_pass(
        &mut self,
        operands: &[u32],
        label: u32,
        scope: u32,
    ) -> Result<(), BridgeError>;
    fn end_render_pass(&mut self) -> Result<(), BridgeError>;
    fn set_bind_group(
        &mut self,
        index: u32,
        group: u32,
        offsets: &[u32],
        rebuild: bool,
    ) -> Result<(), BridgeError>;
    fn set_vertex_buffer(
        &mut self,
        slot: u32,
        buffer: u32,
        offset: u32,
        size: u32,
    ) -> Result<(), BridgeError>;
    fn set_index_buffer(
        &mut self,
        buffer: u32,
        format: u32,
        offset: u32,
        size: u32,
    ) -> Result<(), BridgeError>;
    fn set_viewport(
        &mut self,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
        min_depth: f32,
        max_depth: f32,
    ) -> Result<(), BridgeError>;
    fn set_scissor(&mut self, x: u32, y: u32, width: u32, height: u32) -> Result<(), BridgeError>;
    fn draw(
        &mut self,
        vertices: u32,
        instances: u32,
        first_vertex: u32,
        first_instance: u32,
    ) -> Result<(), BridgeError>;
    fn draw_indexed(
        &mut self,
        indices: u32,
        instances: u32,
        first_index: u32,
        base_vertex: i32,
        first_instance: u32,
    ) -> Result<(), BridgeError>;
    fn draw_indexed_indirect(&mut self, buffer: u32, offset: u32) -> Result<(), BridgeError>;

    // Compute pass.

    fn begin_compute_pass(&mut self, label: u32, scope: u32) -> Result<(), BridgeError>;
    fn end_compute_pass(&mut self) -> Result<(), BridgeError>;
    fn dispatch(&mut self, x: u32, y: u32, z: u32) -> Result<(), BridgeError>;

    // Copies, readbacks and texture clears.

    fn copy_buffer_to_buffer(
        &mut self,
        source: u32,
        source_offset: u32,
        destination: u32,
        destination_offset: u32,
        size: u32,
    ) -> Result<(), BridgeError>;
    fn copy_texture_to_texture(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn copy_texture_to_buffer(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn read_buffer(
        &mut self,
        buffer: u32,
        offset: u32,
        size: u32,
        destination: u32,
        slot: u32,
    ) -> Result<(), BridgeError>;
    fn clear_texture(
        &mut self,
        texture: u32,
        base_layer: u32,
        layer_count: u32,
    ) -> Result<(), BridgeError>;

    // Texture generators.

    fn generate_mipmaps(&mut self, texture: u32, layer: u32) -> Result<(), BridgeError>;
    fn generate_texture(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn sky_map_step(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn probe_filter(&mut self, operands: &[u32]) -> Result<(), BridgeError>;
    fn copy_into_image(&mut self, operands: &[u32]) -> Result<(), BridgeError>;

    /// Submits the encoder's work and runs the session's post-submit work.
    fn submit(&mut self) -> Result<(), BridgeError>;
}
