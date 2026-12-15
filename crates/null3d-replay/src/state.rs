//! The replay state machine over decoded draw lists.

use crate::bridge::ReplayBridge;
use crate::decode::command_at;
use crate::error::{BridgeError, ReplayError, ReplayErrorKind};
use null3d_gpu::drawlist::{Op, buffer_usage, format};
use std::collections::HashMap;
use std::sync::Arc;

/// Options for one replay range.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReplayOptions {
    /// True for a frame that draws, false for a load-only frame.
    pub draws: bool,
    /// True while a capture replays a frame into an offscreen target.
    pub capture: bool,
    /// Length in bytes of the engine memory that 32-bit addresses index.
    pub memory_len: u64,
}

impl ReplayOptions {
    pub const fn new(draws: bool, capture: bool, memory_len: u64) -> Self {
        Self {
            draws,
            capture,
            memory_len,
        }
    }

    pub const fn drawing(memory_len: u64) -> Self {
        Self::new(true, false, memory_len)
    }

    pub const fn load_only(memory_len: u64) -> Self {
        Self::new(false, false, memory_len)
    }

    pub const fn with_capture(mut self, capture: bool) -> Self {
        self.capture = capture;
        self
    }

    pub const fn with_draws(mut self, draws: bool) -> Self {
        self.draws = draws;
        self
    }
}

/// What the replays since the last reset did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ReplayStats {
    pub upload_bytes: u64,
    pub draw_calls: u64,
    pub dispatches: u64,
    pub pipelines: u64,
    pub objects: u64,
    pub skipped_draws: u64,
    pub triangles: u64,
    pub instances: u64,
    pub submits: u64,
}

impl ReplayStats {
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PassKind {
    Render,
    Compute,
}

impl PassKind {
    fn name(self) -> &'static str {
        match self {
            Self::Render => "a render pass",
            Self::Compute => "a compute pass",
        }
    }
}

#[derive(Clone, Copy)]
struct TextureMeta {
    format: u32,
}

#[derive(Clone, Copy)]
struct BufferMeta {
    usage: u32,
}

#[derive(Clone)]
struct Bundle {
    words: Arc<[u32]>,
    /// Index of the bundle's first command in the list that recorded it.
    word: usize,
    /// Serial of the replay call that recorded the bundle.
    origin: u64,
}

/// The state that outlives one replay range: recorded bundles, resource metadata for skip rules
/// and bind-group epochs, and the counters that the host reads after a frame.
pub struct ReplayState {
    bundles: HashMap<u32, Bundle>,
    textures: HashMap<u32, TextureMeta>,
    buffers: HashMap<u32, BufferMeta>,
    texture_epoch: u64,
    bind_group_epochs: HashMap<u32, u64>,
    replay_serial: u64,
    pass: Option<PassKind>,
    skip_draws: bool,
    skip_dispatches: bool,
    lines: bool,
    stats: ReplayStats,
}

impl Default for ReplayState {
    fn default() -> Self {
        Self::new()
    }
}

impl ReplayState {
    pub fn new() -> Self {
        Self {
            bundles: HashMap::new(),
            textures: HashMap::new(),
            buffers: HashMap::new(),
            texture_epoch: 0,
            bind_group_epochs: HashMap::new(),
            replay_serial: 0,
            pass: None,
            skip_draws: false,
            skip_dispatches: false,
            lines: false,
            stats: ReplayStats::default(),
        }
    }

    pub fn stats(&self) -> &ReplayStats {
        &self.stats
    }

    pub fn reset_stats(&mut self) {
        self.stats.reset();
    }

    pub fn texture_epoch(&self) -> u64 {
        self.texture_epoch
    }

    fn bridge_call<T>(
        op: Op,
        word: usize,
        result: Result<T, BridgeError>,
    ) -> Result<T, ReplayError> {
        result.map_err(|error| ReplayError::new(word, Some(op), ReplayErrorKind::Bridge(error)))
    }

    fn outside(op: Op, word: usize, needs: &'static str) -> ReplayError {
        ReplayError::new(word, Some(op), ReplayErrorKind::Outside { needs })
    }

    fn require_render(&self, op: Op, word: usize) -> Result<(), ReplayError> {
        match self.pass {
            Some(PassKind::Render) => Ok(()),
            _ => Err(Self::outside(op, word, "a render pass")),
        }
    }

    fn require_compute(&self, op: Op, word: usize) -> Result<(), ReplayError> {
        match self.pass {
            Some(PassKind::Compute) => Ok(()),
            _ => Err(Self::outside(op, word, "a compute pass")),
        }
    }

    fn require_draw_scope(&self, op: Op, word: usize) -> Result<(), ReplayError> {
        if self.pass.is_some() {
            Ok(())
        } else {
            Err(Self::outside(op, word, "a render pass or compute pass"))
        }
    }

    fn require_no_pass(&self, op: Op, word: usize) -> Result<(), ReplayError> {
        match self.pass {
            Some(pass) => Err(ReplayError::new(
                word,
                Some(op),
                ReplayErrorKind::Busy { open: pass.name() },
            )),
            None => Ok(()),
        }
    }

    fn check_memory(
        op: Op,
        word: usize,
        address: u32,
        length: u32,
        available: u64,
    ) -> Result<(), ReplayError> {
        let end = u64::from(address) + u64::from(length);
        if end <= available {
            Ok(())
        } else {
            Err(ReplayError::new(
                word,
                Some(op),
                ReplayErrorKind::Memory {
                    address,
                    length,
                    available,
                },
            ))
        }
    }

    fn count_draw(&mut self, count: u64, instances: u64) {
        self.stats.draw_calls += 1;
        self.stats.instances += instances;
        if !self.lines {
            self.stats.triangles += (count / 3) * instances;
        }
    }

    fn bind_render_pipeline<B: ReplayBridge>(
        &mut self,
        bridge: &mut B,
        context: (Op, usize),
        operands: &[u32],
    ) -> Result<(), ReplayError> {
        let (op, word) = context;
        self.require_render(op, word)?;
        let binding = Self::bridge_call(op, word, bridge.set_render_pipeline(operands[0]))?;
        self.skip_draws = !binding.ready;
        self.lines = binding.lines;
        Ok(())
    }

    fn bind_compute_pipeline<B: ReplayBridge>(
        &mut self,
        bridge: &mut B,
        context: (Op, usize),
        operands: &[u32],
    ) -> Result<(), ReplayError> {
        let (op, word) = context;
        self.require_compute(op, word)?;
        let ready = Self::bridge_call(op, word, bridge.set_compute_pipeline(operands[0]))?;
        self.skip_dispatches = !ready;
        Ok(())
    }

    fn bind_group_command<B: ReplayBridge>(
        &mut self,
        bridge: &mut B,
        context: (Op, usize),
        operands: &[u32],
    ) -> Result<(), ReplayError> {
        let (op, word) = context;
        self.require_draw_scope(op, word)?;
        let index = operands[0];
        let group = operands[1];
        let offsets = &operands[3..];
        let epoch = self.bind_group_epochs.get(&group).copied();
        let rebuild = epoch.is_some_and(|epoch| epoch != self.texture_epoch);
        Self::bridge_call(
            op,
            word,
            bridge.set_bind_group(index, group, offsets, rebuild),
        )?;
        if epoch.is_some() {
            self.bind_group_epochs.insert(group, self.texture_epoch);
        }
        Ok(())
    }

    fn vertex_buffer_command<B: ReplayBridge>(
        &mut self,
        bridge: &mut B,
        context: (Op, usize),
        operands: &[u32],
    ) -> Result<(), ReplayError> {
        let (op, word) = context;
        self.require_render(op, word)?;
        Self::bridge_call(
            op,
            word,
            bridge.set_vertex_buffer(operands[0], operands[1], operands[2], operands[3]),
        )
    }

    fn index_buffer_command<B: ReplayBridge>(
        &mut self,
        bridge: &mut B,
        context: (Op, usize),
        operands: &[u32],
    ) -> Result<(), ReplayError> {
        let (op, word) = context;
        self.require_render(op, word)?;
        Self::bridge_call(
            op,
            word,
            bridge.set_index_buffer(operands[0], operands[1], operands[2], operands[3]),
        )
    }

    /// Checks the draw scope and the skip rules, and says whether the draw reaches the bridge.
    fn draw_reaches_bridge(
        &mut self,
        op: Op,
        word: usize,
        draws: bool,
    ) -> Result<bool, ReplayError> {
        self.require_render(op, word)?;
        if !draws {
            return Ok(false);
        }
        if self.skip_draws {
            self.stats.skipped_draws += 1;
            return Ok(false);
        }
        Ok(true)
    }

    fn draw_command<B: ReplayBridge>(
        &mut self,
        bridge: &mut B,
        context: (Op, usize),
        operands: &[u32],
        draws: bool,
    ) -> Result<(), ReplayError> {
        let (op, word) = context;
        if !self.draw_reaches_bridge(op, word, draws)? {
            return Ok(());
        }
        let vertices = operands[0];
        let instances = operands[1];
        Self::bridge_call(
            op,
            word,
            bridge.draw(vertices, instances, operands[2], operands[3]),
        )?;
        self.count_draw(u64::from(vertices), u64::from(instances));
        Ok(())
    }

    fn draw_indexed_command<B: ReplayBridge>(
        &mut self,
        bridge: &mut B,
        context: (Op, usize),
        operands: &[u32],
        draws: bool,
    ) -> Result<(), ReplayError> {
        let (op, word) = context;
        if !self.draw_reaches_bridge(op, word, draws)? {
            return Ok(());
        }
        let indices = operands[0];
        let instances = operands[1];
        Self::bridge_call(
            op,
            word,
            bridge.draw_indexed(
                indices,
                instances,
                operands[2],
                operands[3] as i32,
                operands[4],
            ),
        )?;
        self.count_draw(u64::from(indices), u64::from(instances));
        Ok(())
    }

    fn draw_indexed_indirect_command<B: ReplayBridge>(
        &mut self,
        bridge: &mut B,
        context: (Op, usize),
        operands: &[u32],
        draws: bool,
    ) -> Result<(), ReplayError> {
        let (op, word) = context;
        if !self.draw_reaches_bridge(op, word, draws)? {
            return Ok(());
        }
        Self::bridge_call(
            op,
            word,
            bridge.draw_indexed_indirect(operands[0], operands[1]),
        )?;
        self.stats.draw_calls += 1;
        Ok(())
    }

    fn replay_bundle<B: ReplayBridge>(
        &mut self,
        bridge: &mut B,
        bundle: &Bundle,
        draws: bool,
        outer_word: usize,
    ) -> Result<(), ReplayError> {
        let mut at = 0;
        while at < bundle.words.len() {
            let inner_word = bundle.word + at;
            let error_word = if bundle.origin == self.replay_serial {
                inner_word
            } else {
                outer_word
            };
            let instruction = command_at(&bundle.words, at, bundle.words.len())
                .map_err(|error| ReplayError::new(error_word, error.op, error.kind))?;
            let context = (instruction.op, error_word);
            match instruction.op {
                Op::SetPipeline => {
                    self.bind_render_pipeline(bridge, context, instruction.operands)?
                }
                Op::SetBindGroup => {
                    self.bind_group_command(bridge, context, instruction.operands)?
                }
                Op::SetVertexBuffer => {
                    self.vertex_buffer_command(bridge, context, instruction.operands)?
                }
                Op::SetIndexBuffer => {
                    self.index_buffer_command(bridge, context, instruction.operands)?
                }
                Op::Draw => self.draw_command(bridge, context, instruction.operands, draws)?,
                Op::DrawIndexed => {
                    self.draw_indexed_command(bridge, context, instruction.operands, draws)?
                }
                Op::DrawIndexedIndirect => self.draw_indexed_indirect_command(
                    bridge,
                    context,
                    instruction.operands,
                    draws,
                )?,
                op => {
                    return Err(ReplayError::new(
                        error_word,
                        Some(op),
                        ReplayErrorKind::BundleCommand(op),
                    ));
                }
            }
            at = instruction.next_word();
        }
        Ok(())
    }

    fn record_bundle(
        &mut self,
        words: &[u32],
        instruction: crate::decode::Instruction<'_>,
        end: usize,
    ) -> Result<usize, ReplayError> {
        let id = instruction.operands[0];
        let mut scan = instruction.next_word();
        loop {
            if scan >= end {
                return Err(ReplayError::new(
                    instruction.word,
                    Some(Op::BeginBundle),
                    ReplayErrorKind::MissingEndBundle,
                ));
            }
            let sub = command_at(words, scan, end)?;
            match sub.op {
                Op::EndBundle => {
                    let first = instruction.next_word();
                    let slice = &words[first..scan];
                    self.bundles.insert(
                        id,
                        Bundle {
                            words: Arc::from(slice),
                            word: first,
                            origin: self.replay_serial,
                        },
                    );
                    return Ok(sub.next_word());
                }
                Op::BeginBundle => {
                    return Err(ReplayError::new(
                        scan,
                        Some(Op::BeginBundle),
                        ReplayErrorKind::NestedBundle,
                    ));
                }
                Op::SetPipeline
                | Op::SetBindGroup
                | Op::SetVertexBuffer
                | Op::SetIndexBuffer
                | Op::Draw
                | Op::DrawIndexed
                | Op::DrawIndexedIndirect => scan = sub.next_word(),
                op => {
                    return Err(ReplayError::new(
                        scan,
                        Some(op),
                        ReplayErrorKind::BundleCommand(op),
                    ));
                }
            }
        }
    }

    /// Replays the draw list in `words[start..end]`.
    pub fn execute<B: ReplayBridge>(
        &mut self,
        words: &[u32],
        start: usize,
        end: usize,
        options: ReplayOptions,
        bridge: &mut B,
    ) -> Result<(), ReplayError> {
        if start > end || end > words.len() {
            return Err(ReplayError::new(
                start,
                None,
                ReplayErrorKind::Range {
                    start,
                    end,
                    words: words.len(),
                },
            ));
        }
        self.replay_serial = self.replay_serial.wrapping_add(1);
        self.pass = None;
        let mut encoder_dirty = false;
        let mut cursor = start;
        while cursor < end {
            let instruction = command_at(words, cursor, end)?;
            let op = instruction.op;
            let operands = instruction.operands;
            let word = instruction.word;
            let mut next = instruction.next_word();
            match op {
                Op::CreateBuffer => {
                    let id = operands[0];
                    let size = operands[1];
                    let usage = operands[2];
                    if !(options.capture && self.buffers.contains_key(&id)) {
                        Self::bridge_call(op, word, bridge.create_buffer(id, size, usage))?;
                        self.buffers.insert(id, BufferMeta { usage });
                        self.stats.objects += 1;
                    }
                }
                Op::WriteBuffer => {
                    Self::check_memory(op, word, operands[2], operands[3], options.memory_len)?;
                    Self::bridge_call(
                        op,
                        word,
                        bridge.write_buffer(operands[0], operands[1], operands[2], operands[3]),
                    )?;
                    self.stats.upload_bytes += u64::from(operands[3]);
                }
                Op::DestroyBuffer => {
                    let id = operands[0];
                    Self::bridge_call(op, word, bridge.destroy_buffer(id))?;
                    self.buffers.remove(&id);
                }
                Op::CreateTexture => {
                    let id = operands[0];
                    let replacing = self.textures.contains_key(&id);
                    Self::bridge_call(op, word, bridge.create_texture(operands))?;
                    if replacing {
                        self.texture_epoch = self.texture_epoch.wrapping_add(1);
                    }
                    self.textures.insert(
                        id,
                        TextureMeta {
                            format: operands[4],
                        },
                    );
                    self.stats.objects += 1;
                }
                Op::DestroyTexture => {
                    let id = operands[0];
                    Self::bridge_call(op, word, bridge.destroy_texture(id))?;
                    self.textures.remove(&id);
                }
                Op::CreateTextureView => {
                    let id = operands[0];
                    Self::bridge_call(op, word, bridge.create_texture_view(operands))?;
                    self.textures.remove(&id);
                    self.stats.objects += 1;
                }
                Op::CreateBindView => {
                    let id = operands[0];
                    Self::bridge_call(op, word, bridge.create_bind_view(operands))?;
                    self.textures.remove(&id);
                    self.stats.objects += 1;
                }
                Op::CreateSampler => {
                    Self::bridge_call(op, word, bridge.create_sampler(operands))?;
                    self.stats.objects += 1;
                }
                Op::CreateBindGroup => {
                    Self::bridge_call(op, word, bridge.create_bind_group(operands))?;
                    self.bind_group_epochs
                        .insert(operands[0], self.texture_epoch);
                    self.stats.objects += 1;
                }
                Op::ClearBuffer => {
                    self.require_no_pass(op, word)?;
                    Self::bridge_call(
                        op,
                        word,
                        bridge.clear_buffer(operands[0], operands[1], operands[2]),
                    )?;
                    encoder_dirty = true;
                }
                Op::WriteTexture => {
                    Self::check_memory(op, word, operands[8], operands[9], options.memory_len)?;
                    Self::bridge_call(op, word, bridge.write_texture(operands))?;
                    self.stats.upload_bytes += u64::from(operands[9]);
                }
                Op::UploadImage => {
                    Self::bridge_call(op, word, bridge.upload_image(operands))?;
                    if let Some(texture) = self.textures.get(&operands[0]) {
                        let bytes = u64::from(operands[5])
                            * u64::from(operands[6])
                            * u64::from(format::block_bytes(texture.format));
                        self.stats.upload_bytes += bytes;
                    }
                }
                Op::ReleaseImage => {
                    Self::bridge_call(op, word, bridge.release_image(operands[0]))?;
                }
                Op::ResizeCanvas => {
                    self.require_no_pass(op, word)?;
                    Self::bridge_call(op, word, bridge.resize_canvas(operands[0], operands[1]))?;
                }
                Op::GenerateMipmaps => {
                    self.require_no_pass(op, word)?;
                    Self::bridge_call(op, word, bridge.generate_mipmaps(operands[0], operands[1]))?;
                    encoder_dirty = true;
                }
                Op::CopyIntoImage => {
                    self.require_no_pass(op, word)?;
                    Self::bridge_call(op, word, bridge.copy_into_image(operands))?;
                    encoder_dirty = true;
                }
                Op::GenerateTexture => {
                    self.require_no_pass(op, word)?;
                    Self::bridge_call(op, word, bridge.generate_texture(operands))?;
                    encoder_dirty = true;
                }
                Op::SkyMapStep => {
                    self.require_no_pass(op, word)?;
                    Self::bridge_call(op, word, bridge.sky_map_step(operands))?;
                    encoder_dirty = true;
                }
                Op::ProbeFilter => {
                    self.require_no_pass(op, word)?;
                    if options.draws {
                        Self::bridge_call(op, word, bridge.probe_filter(operands))?;
                        encoder_dirty = true;
                    }
                }
                Op::CreateRenderPipeline => {
                    Self::bridge_call(op, word, bridge.create_render_pipeline(operands))?;
                    self.stats.pipelines += 1;
                }
                Op::CreateComputePipeline => {
                    Self::bridge_call(op, word, bridge.create_compute_pipeline(operands))?;
                    self.stats.pipelines += 1;
                }
                Op::DestroyPipeline => {
                    self.require_no_pass(op, word)?;
                    Self::bridge_call(op, word, bridge.destroy_pipeline(operands[0]))?;
                }
                Op::BeginRenderPass => {
                    self.require_no_pass(op, word)?;
                    let label = render_pass_label(operands);
                    let scope = render_pass_scope(operands);
                    Self::bridge_call(op, word, bridge.begin_render_pass(operands, label, scope))?;
                    self.pass = Some(PassKind::Render);
                    self.skip_draws = false;
                    encoder_dirty = true;
                }
                Op::EndRenderPass => {
                    self.require_render(op, word)?;
                    Self::bridge_call(op, word, bridge.end_render_pass())?;
                    self.pass = None;
                }
                Op::SetPipeline => {
                    self.bind_render_pipeline(bridge, (op, word), operands)?;
                }
                Op::SetBindGroup => {
                    self.bind_group_command(bridge, (op, word), operands)?;
                }
                Op::SetVertexBuffer => {
                    self.vertex_buffer_command(bridge, (op, word), operands)?;
                }
                Op::SetIndexBuffer => {
                    self.index_buffer_command(bridge, (op, word), operands)?;
                }
                Op::SetViewport => {
                    self.require_render(op, word)?;
                    Self::bridge_call(
                        op,
                        word,
                        bridge.set_viewport(
                            operands[0],
                            operands[1],
                            operands[2],
                            operands[3],
                            f32::from_bits(operands[4]),
                            f32::from_bits(operands[5]),
                        ),
                    )?;
                }
                Op::SetScissor => {
                    self.require_render(op, word)?;
                    Self::bridge_call(
                        op,
                        word,
                        bridge.set_scissor(operands[0], operands[1], operands[2], operands[3]),
                    )?;
                }
                Op::Draw => {
                    self.draw_command(bridge, (op, word), operands, options.draws)?;
                }
                Op::DrawIndexed => {
                    self.draw_indexed_command(bridge, (op, word), operands, options.draws)?;
                }
                Op::DrawIndexedIndirect => {
                    self.draw_indexed_indirect_command(
                        bridge,
                        (op, word),
                        operands,
                        options.draws,
                    )?;
                }
                Op::ExecuteBundles => {
                    self.require_render(op, word)?;
                    let count = operands[0] as usize;
                    for index in 0..count {
                        let id = operands[1 + index];
                        let missing =
                            || ReplayError::new(word, Some(op), ReplayErrorKind::MissingBundle(id));
                        if options.draws {
                            let bundle = self.bundles.get(&id).cloned().ok_or_else(missing)?;
                            self.replay_bundle(bridge, &bundle, options.draws, word)?;
                        } else if !self.bundles.contains_key(&id) {
                            return Err(missing());
                        }
                    }
                }
                Op::BeginBundle => {
                    self.require_no_pass(op, word)?;
                    next = self.record_bundle(words, instruction, end)?;
                }
                Op::EndBundle => {
                    return Err(Self::outside(op, word, "a bundle"));
                }
                Op::BeginComputePass => {
                    self.require_no_pass(op, word)?;
                    let label = operands.first().copied().unwrap_or(0);
                    let scope = operands.get(1).copied().unwrap_or(0);
                    Self::bridge_call(op, word, bridge.begin_compute_pass(label, scope))?;
                    self.pass = Some(PassKind::Compute);
                    self.skip_dispatches = false;
                    encoder_dirty = true;
                }
                Op::EndComputePass => {
                    self.require_compute(op, word)?;
                    Self::bridge_call(op, word, bridge.end_compute_pass())?;
                    self.pass = None;
                }
                Op::SetComputePipeline => {
                    self.bind_compute_pipeline(bridge, (op, word), operands)?;
                }
                Op::Dispatch => {
                    self.require_compute(op, word)?;
                    if options.draws && !self.skip_dispatches {
                        Self::bridge_call(
                            op,
                            word,
                            bridge.dispatch(operands[0], operands[1], operands[2]),
                        )?;
                        self.stats.dispatches += 1;
                    }
                }
                Op::ClearTexture => {
                    self.require_no_pass(op, word)?;
                    Self::bridge_call(
                        op,
                        word,
                        bridge.clear_texture(operands[0], operands[1], operands[2]),
                    )?;
                    encoder_dirty = true;
                }
                Op::CopyBufferToBuffer => {
                    self.require_no_pass(op, word)?;
                    let destination = operands[2];
                    let read_target = self
                        .buffers
                        .get(&destination)
                        .is_some_and(|buffer| buffer.usage & buffer_usage::MAP_READ != 0);
                    if !(options.capture && read_target) {
                        Self::bridge_call(
                            op,
                            word,
                            bridge.copy_buffer_to_buffer(
                                operands[0],
                                operands[1],
                                destination,
                                operands[3],
                                operands[4],
                            ),
                        )?;
                        encoder_dirty = true;
                    }
                }
                Op::CopyTextureToTexture => {
                    self.require_no_pass(op, word)?;
                    Self::bridge_call(op, word, bridge.copy_texture_to_texture(operands))?;
                    encoder_dirty = true;
                }
                Op::CopyTextureToBuffer => {
                    self.require_no_pass(op, word)?;
                    if !options.capture {
                        Self::bridge_call(op, word, bridge.copy_texture_to_buffer(operands))?;
                        encoder_dirty = true;
                    }
                }
                Op::ReadBuffer => {
                    self.require_no_pass(op, word)?;
                    Self::check_memory(op, word, operands[3], operands[2], options.memory_len)?;
                    if !options.capture {
                        Self::bridge_call(
                            op,
                            word,
                            bridge.read_buffer(
                                operands[0],
                                operands[1],
                                operands[2],
                                operands[3],
                                operands[4],
                            ),
                        )?;
                    }
                }
                Op::MultiDrawIndexed => {
                    return Err(ReplayError::new(
                        word,
                        Some(op),
                        ReplayErrorKind::Unsupported(op),
                    ));
                }
                Op::Submit => {
                    self.require_no_pass(op, word)?;
                    Self::bridge_call(op, word, bridge.submit())?;
                    self.stats.submits += 1;
                    encoder_dirty = false;
                }
            }
            cursor = next;
        }
        if let Some(pass) = self.pass.take() {
            return Err(ReplayError::new(
                end,
                None,
                ReplayErrorKind::Unclosed { scope: pass.name() },
            ));
        }
        if encoder_dirty {
            bridge
                .submit()
                .map_err(|error| ReplayError::new(end, None, ReplayErrorKind::Bridge(error)))?;
            self.stats.submits += 1;
        }
        Ok(())
    }
}

fn render_pass_label(operands: &[u32]) -> u32 {
    if operands.len() > 11 {
        operands[10]
    } else if operands.len() > 9 {
        operands[9]
    } else {
        0
    }
}

fn render_pass_scope(operands: &[u32]) -> u32 {
    if operands.len() > 11 {
        operands[11]
    } else if operands.len() > 10 {
        operands[10]
    } else {
        0
    }
}
