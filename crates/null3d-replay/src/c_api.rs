//! C ABI between the Rust replay loop and the native host session.
//!
//! The exported entry points take raw pointers into engine memory and the control block, and call
//! the C++ session's operations for each decoded command. All failures carry a status code; the
//! session holds its own error detail and the state holds the replay error text and location.

use crate::bridge::{RenderPipelineBinding, ReplayBridge};
use crate::error::{BridgeError, ReplayErrorKind};
use crate::state::{ReplayOptions, ReplayState, ReplayStats};
use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::slice;

/// Opaque native session owned by the host.
#[repr(C)]
pub struct N3dReplaySession {
    _private: [u8; 0],
}

/// The counters that the host reads after a replay.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct N3dReplayStats {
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

impl From<&ReplayStats> for N3dReplayStats {
    fn from(stats: &ReplayStats) -> Self {
        Self {
            upload_bytes: stats.upload_bytes,
            draw_calls: stats.draw_calls,
            dispatches: stats.dispatches,
            pipelines: stats.pipelines,
            objects: stats.objects,
            skipped_draws: stats.skipped_draws,
            triangles: stats.triangles,
            instances: stats.instances,
            submits: stats.submits,
        }
    }
}

/// The replay state that the host keeps between frames, with the last replay error.
pub struct N3dReplayState {
    state: ReplayState,
    last_error: CString,
    last_error_word: u32,
    last_error_op: u32,
}

impl N3dReplayState {
    fn new() -> Self {
        Self {
            state: ReplayState::new(),
            last_error: CString::new("").expect("an empty error message has no null byte"),
            last_error_word: 0,
            last_error_op: 0,
        }
    }

    fn set_error(&mut self, message: &str, word: usize, op: Option<crate::Op>) {
        let safe = message.replace('\0', " ");
        self.last_error = CString::new(safe)
            .unwrap_or_else(|_| CString::new("replay failed").expect("a static error message"));
        self.last_error_word = u32::try_from(word).unwrap_or(u32::MAX);
        self.last_error_op = op.map(|op| op as u8 as u32).unwrap_or(0);
    }

    fn clear_error(&mut self) {
        self.last_error = CString::new("").expect("an empty error message has no null byte");
        self.last_error_word = 0;
        self.last_error_op = 0;
    }
}

fn status_result(status: i32) -> Result<(), BridgeError> {
    if status >= 0 {
        Ok(())
    } else {
        Err(BridgeError::Failed(status))
    }
}

unsafe extern "C" {
    fn n3d_replay_set_memory(
        session: *mut N3dReplaySession,
        base: *const u8,
        size: u64,
        slots: *mut i32,
        slot_count: u32,
    ) -> i32;
    fn n3d_replay_create_buffer(
        session: *mut N3dReplaySession,
        id: u32,
        size: u32,
        usage: u32,
    ) -> i32;
    fn n3d_replay_write_buffer(
        session: *mut N3dReplaySession,
        id: u32,
        offset: u32,
        source: u32,
        size: u32,
    ) -> i32;
    fn n3d_replay_destroy_buffer(session: *mut N3dReplaySession, id: u32) -> i32;
    fn n3d_replay_create_texture(session: *mut N3dReplaySession, operands: *const u32) -> i32;
    fn n3d_replay_destroy_texture(session: *mut N3dReplaySession, id: u32) -> i32;
    fn n3d_replay_create_texture_view(session: *mut N3dReplaySession, operands: *const u32) -> i32;
    fn n3d_replay_create_bind_view(session: *mut N3dReplaySession, operands: *const u32) -> i32;
    fn n3d_replay_create_sampler(session: *mut N3dReplaySession, operands: *const u32) -> i32;
    fn n3d_replay_create_bind_group(
        session: *mut N3dReplaySession,
        operands: *const u32,
        entries: u32,
    ) -> i32;
    fn n3d_replay_clear_buffer(
        session: *mut N3dReplaySession,
        id: u32,
        offset: u32,
        size: u32,
    ) -> i32;
    fn n3d_replay_write_texture(session: *mut N3dReplaySession, operands: *const u32) -> i32;
    fn n3d_replay_upload_image(session: *mut N3dReplaySession, operands: *const u32) -> i32;
    fn n3d_replay_release_image(session: *mut N3dReplaySession, id: u32) -> i32;
    fn n3d_replay_resize_canvas(session: *mut N3dReplaySession, width: u32, height: u32) -> i32;
    fn n3d_replay_create_render_pipeline(
        session: *mut N3dReplaySession,
        operands: *const u32,
        length: u32,
    ) -> i32;
    fn n3d_replay_create_compute_pipeline(
        session: *mut N3dReplaySession,
        operands: *const u32,
        length: u32,
    ) -> i32;
    fn n3d_replay_destroy_pipeline(session: *mut N3dReplaySession, id: u32) -> i32;
    fn n3d_replay_set_pipeline(
        session: *mut N3dReplaySession,
        id: u32,
        ready: *mut u32,
        lines: *mut u32,
    ) -> i32;
    fn n3d_replay_set_compute_pipeline(
        session: *mut N3dReplaySession,
        id: u32,
        ready: *mut u32,
    ) -> i32;
    fn n3d_replay_begin_render_pass(
        session: *mut N3dReplaySession,
        operands: *const u32,
        length: u32,
        label: u32,
        scope: u32,
    ) -> i32;
    fn n3d_replay_end_render_pass(session: *mut N3dReplaySession) -> i32;
    fn n3d_replay_set_bind_group(
        session: *mut N3dReplaySession,
        index: u32,
        group: u32,
        offsets: *const u32,
        count: u32,
        rebuild: u32,
    ) -> i32;
    fn n3d_replay_set_vertex_buffer(
        session: *mut N3dReplaySession,
        slot: u32,
        buffer: u32,
        offset: u32,
        size: u32,
    ) -> i32;
    fn n3d_replay_set_index_buffer(
        session: *mut N3dReplaySession,
        buffer: u32,
        format: u32,
        offset: u32,
        size: u32,
    ) -> i32;
    fn n3d_replay_set_viewport(
        session: *mut N3dReplaySession,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
        min_depth: f32,
        max_depth: f32,
    ) -> i32;
    fn n3d_replay_set_scissor(
        session: *mut N3dReplaySession,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    ) -> i32;
    fn n3d_replay_draw(
        session: *mut N3dReplaySession,
        vertices: u32,
        instances: u32,
        first_vertex: u32,
        first_instance: u32,
    ) -> i32;
    fn n3d_replay_draw_indexed(
        session: *mut N3dReplaySession,
        indices: u32,
        instances: u32,
        first_index: u32,
        base_vertex: i32,
        first_instance: u32,
    ) -> i32;
    fn n3d_replay_draw_indexed_indirect(
        session: *mut N3dReplaySession,
        buffer: u32,
        offset: u32,
    ) -> i32;
    fn n3d_replay_begin_compute_pass(session: *mut N3dReplaySession, label: u32, scope: u32)
    -> i32;
    fn n3d_replay_end_compute_pass(session: *mut N3dReplaySession) -> i32;
    fn n3d_replay_dispatch(session: *mut N3dReplaySession, x: u32, y: u32, z: u32) -> i32;
    fn n3d_replay_copy_buffer_to_buffer(
        session: *mut N3dReplaySession,
        source: u32,
        source_offset: u32,
        destination: u32,
        destination_offset: u32,
        size: u32,
    ) -> i32;
    fn n3d_replay_copy_texture_to_texture(
        session: *mut N3dReplaySession,
        operands: *const u32,
    ) -> i32;
    fn n3d_replay_copy_texture_to_buffer(
        session: *mut N3dReplaySession,
        operands: *const u32,
    ) -> i32;
    fn n3d_replay_read_buffer(
        session: *mut N3dReplaySession,
        buffer: u32,
        offset: u32,
        size: u32,
        destination: u32,
        slot: u32,
    ) -> i32;
    fn n3d_replay_clear_texture(
        session: *mut N3dReplaySession,
        texture: u32,
        base_layer: u32,
        layer_count: u32,
    ) -> i32;
    fn n3d_replay_generate_mipmaps(session: *mut N3dReplaySession, texture: u32, layer: u32)
    -> i32;
    fn n3d_replay_generate_texture(
        session: *mut N3dReplaySession,
        operands: *const u32,
        length: u32,
    ) -> i32;
    fn n3d_replay_sky_map_step(
        session: *mut N3dReplaySession,
        operands: *const u32,
        length: u32,
    ) -> i32;
    fn n3d_replay_probe_filter(
        session: *mut N3dReplaySession,
        operands: *const u32,
        length: u32,
    ) -> i32;
    fn n3d_replay_copy_into_image(
        session: *mut N3dReplaySession,
        operands: *const u32,
        length: u32,
    ) -> i32;
    fn n3d_replay_submit(session: *mut N3dReplaySession) -> i32;
    fn n3d_replay_session_error(session: *mut N3dReplaySession) -> *const c_char;
}

/// The bridge that carries out operations through the native session.
struct NativeBridge {
    session: *mut N3dReplaySession,
}

impl NativeBridge {
    fn call_operands(
        &mut self,
        operands: &[u32],
        operation: unsafe extern "C" fn(*mut N3dReplaySession, *const u32) -> i32,
    ) -> Result<(), BridgeError> {
        status_result(unsafe { operation(self.session, operands.as_ptr()) })
    }

    fn call_operands_len(
        &mut self,
        operands: &[u32],
        operation: unsafe extern "C" fn(*mut N3dReplaySession, *const u32, u32) -> i32,
    ) -> Result<(), BridgeError> {
        status_result(unsafe { operation(self.session, operands.as_ptr(), len(operands)) })
    }
}

fn len(values: &[u32]) -> u32 {
    u32::try_from(values.len()).unwrap_or(u32::MAX)
}

impl ReplayBridge for NativeBridge {
    fn create_buffer(&mut self, id: u32, size: u32, usage: u32) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_create_buffer(self.session, id, size, usage) })
    }

    fn write_buffer(
        &mut self,
        id: u32,
        offset: u32,
        source: u32,
        size: u32,
    ) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_write_buffer(self.session, id, offset, source, size) })
    }

    fn destroy_buffer(&mut self, id: u32) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_destroy_buffer(self.session, id) })
    }

    fn create_texture(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands(operands, n3d_replay_create_texture)
    }

    fn destroy_texture(&mut self, id: u32) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_destroy_texture(self.session, id) })
    }

    fn create_texture_view(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands(operands, n3d_replay_create_texture_view)
    }

    fn create_bind_view(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands(operands, n3d_replay_create_bind_view)
    }

    fn create_sampler(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands(operands, n3d_replay_create_sampler)
    }

    fn create_bind_group(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        let entries = operands.get(2).copied().unwrap_or(0);
        status_result(unsafe {
            n3d_replay_create_bind_group(self.session, operands.as_ptr(), entries)
        })
    }

    fn clear_buffer(&mut self, id: u32, offset: u32, size: u32) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_clear_buffer(self.session, id, offset, size) })
    }

    fn write_texture(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands(operands, n3d_replay_write_texture)
    }

    fn upload_image(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands(operands, n3d_replay_upload_image)
    }

    fn release_image(&mut self, id: u32) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_release_image(self.session, id) })
    }

    fn resize_canvas(&mut self, width: u32, height: u32) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_resize_canvas(self.session, width, height) })
    }

    fn create_render_pipeline(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands_len(operands, n3d_replay_create_render_pipeline)
    }

    fn create_compute_pipeline(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands_len(operands, n3d_replay_create_compute_pipeline)
    }

    fn destroy_pipeline(&mut self, id: u32) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_destroy_pipeline(self.session, id) })
    }

    fn set_render_pipeline(&mut self, id: u32) -> Result<RenderPipelineBinding, BridgeError> {
        let mut ready = 0u32;
        let mut lines = 0u32;
        status_result(unsafe {
            n3d_replay_set_pipeline(self.session, id, &mut ready, &mut lines)
        })?;
        Ok(RenderPipelineBinding {
            ready: ready != 0,
            lines: lines != 0,
        })
    }

    fn set_compute_pipeline(&mut self, id: u32) -> Result<bool, BridgeError> {
        let mut ready = 0u32;
        status_result(unsafe { n3d_replay_set_compute_pipeline(self.session, id, &mut ready) })?;
        Ok(ready != 0)
    }

    fn begin_render_pass(
        &mut self,
        operands: &[u32],
        label: u32,
        scope: u32,
    ) -> Result<(), BridgeError> {
        status_result(unsafe {
            n3d_replay_begin_render_pass(
                self.session,
                operands.as_ptr(),
                len(operands),
                label,
                scope,
            )
        })
    }

    fn end_render_pass(&mut self) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_end_render_pass(self.session) })
    }

    fn set_bind_group(
        &mut self,
        index: u32,
        group: u32,
        offsets: &[u32],
        rebuild: bool,
    ) -> Result<(), BridgeError> {
        status_result(unsafe {
            n3d_replay_set_bind_group(
                self.session,
                index,
                group,
                offsets.as_ptr(),
                len(offsets),
                u32::from(rebuild),
            )
        })
    }

    fn set_vertex_buffer(
        &mut self,
        slot: u32,
        buffer: u32,
        offset: u32,
        size: u32,
    ) -> Result<(), BridgeError> {
        status_result(unsafe {
            n3d_replay_set_vertex_buffer(self.session, slot, buffer, offset, size)
        })
    }

    fn set_index_buffer(
        &mut self,
        buffer: u32,
        format: u32,
        offset: u32,
        size: u32,
    ) -> Result<(), BridgeError> {
        status_result(unsafe {
            n3d_replay_set_index_buffer(self.session, buffer, format, offset, size)
        })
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
        status_result(unsafe {
            n3d_replay_set_viewport(self.session, x, y, width, height, min_depth, max_depth)
        })
    }

    fn set_scissor(&mut self, x: u32, y: u32, width: u32, height: u32) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_set_scissor(self.session, x, y, width, height) })
    }

    fn draw(
        &mut self,
        vertices: u32,
        instances: u32,
        first_vertex: u32,
        first_instance: u32,
    ) -> Result<(), BridgeError> {
        status_result(unsafe {
            n3d_replay_draw(
                self.session,
                vertices,
                instances,
                first_vertex,
                first_instance,
            )
        })
    }

    fn draw_indexed(
        &mut self,
        indices: u32,
        instances: u32,
        first_index: u32,
        base_vertex: i32,
        first_instance: u32,
    ) -> Result<(), BridgeError> {
        status_result(unsafe {
            n3d_replay_draw_indexed(
                self.session,
                indices,
                instances,
                first_index,
                base_vertex,
                first_instance,
            )
        })
    }

    fn draw_indexed_indirect(&mut self, buffer: u32, offset: u32) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_draw_indexed_indirect(self.session, buffer, offset) })
    }

    fn begin_compute_pass(&mut self, label: u32, scope: u32) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_begin_compute_pass(self.session, label, scope) })
    }

    fn end_compute_pass(&mut self) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_end_compute_pass(self.session) })
    }

    fn dispatch(&mut self, x: u32, y: u32, z: u32) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_dispatch(self.session, x, y, z) })
    }

    fn copy_buffer_to_buffer(
        &mut self,
        source: u32,
        source_offset: u32,
        destination: u32,
        destination_offset: u32,
        size: u32,
    ) -> Result<(), BridgeError> {
        status_result(unsafe {
            n3d_replay_copy_buffer_to_buffer(
                self.session,
                source,
                source_offset,
                destination,
                destination_offset,
                size,
            )
        })
    }

    fn copy_texture_to_texture(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands(operands, n3d_replay_copy_texture_to_texture)
    }

    fn copy_texture_to_buffer(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands(operands, n3d_replay_copy_texture_to_buffer)
    }

    fn read_buffer(
        &mut self,
        buffer: u32,
        offset: u32,
        size: u32,
        destination: u32,
        slot: u32,
    ) -> Result<(), BridgeError> {
        status_result(unsafe {
            n3d_replay_read_buffer(self.session, buffer, offset, size, destination, slot)
        })
    }

    fn clear_texture(
        &mut self,
        texture: u32,
        base_layer: u32,
        layer_count: u32,
    ) -> Result<(), BridgeError> {
        status_result(unsafe {
            n3d_replay_clear_texture(self.session, texture, base_layer, layer_count)
        })
    }

    fn generate_mipmaps(&mut self, texture: u32, layer: u32) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_generate_mipmaps(self.session, texture, layer) })
    }

    fn generate_texture(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands_len(operands, n3d_replay_generate_texture)
    }

    fn sky_map_step(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands_len(operands, n3d_replay_sky_map_step)
    }

    fn probe_filter(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands_len(operands, n3d_replay_probe_filter)
    }

    fn copy_into_image(&mut self, operands: &[u32]) -> Result<(), BridgeError> {
        self.call_operands_len(operands, n3d_replay_copy_into_image)
    }

    fn submit(&mut self) -> Result<(), BridgeError> {
        status_result(unsafe { n3d_replay_submit(self.session) })
    }
}

/// Creates a replay state that keeps recorded bundles and counters between frames.
#[unsafe(no_mangle)]
pub extern "C" fn null3d_replay_state_create() -> *mut N3dReplayState {
    Box::into_raw(Box::new(N3dReplayState::new()))
}

/// Frees a replay state made by [`null3d_replay_state_create`].
///
/// # Safety
///
/// `state` must be null or a pointer returned by `null3d_replay_state_create` that has not been
/// freed yet.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn null3d_replay_state_destroy(state: *mut N3dReplayState) {
    if state.is_null() {
        return;
    }
    // SAFETY: the pointer came from Box::into_raw in state_create and is freed once.
    drop(unsafe { Box::from_raw(state) });
}

/// Resets the counters of a replay state.
///
/// # Safety
///
/// `state` must be null or point to a live replay state.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn null3d_replay_state_reset_stats(state: *mut N3dReplayState) {
    if state.is_null() {
        return;
    }
    // SAFETY: the caller passes a live state pointer.
    unsafe {
        (*state).state.reset_stats();
    }
}

/// Copies the counters of a replay state into `out`.
///
/// # Safety
///
/// `state` must be null or point to a live replay state, and `out` must be null or writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn null3d_replay_state_stats(
    state: *const N3dReplayState,
    out: *mut N3dReplayStats,
) {
    if state.is_null() || out.is_null() {
        return;
    }
    // SAFETY: the pointers come from the host and out is a writable stats struct.
    unsafe {
        *out = N3dReplayStats::from((*state).state.stats());
    }
}

/// Replays a draw list range through the native session and updates the counters.
///
/// # Safety
///
/// `state` and `session` must point to a live state and session. `words` must point to
/// `words_len` readable words. `memory_base` must point to `memory_len` readable bytes, `slots`
/// must point to `slot_count` control slots, both must remain valid for the replay and any
/// asynchronous read it starts, and `stats` must be null or writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn null3d_replay_execute(
    state: *mut N3dReplayState,
    session: *mut N3dReplaySession,
    words: *const u32,
    words_len: u32,
    start: u32,
    end: u32,
    memory_base: *const u8,
    memory_len: u64,
    slots: *mut i32,
    slot_count: u32,
    draws: u8,
    capture: u8,
    stats: *mut N3dReplayStats,
) -> u32 {
    if state.is_null() || session.is_null() || (words.is_null() && words_len > 0) {
        return 1;
    }
    // SAFETY: words points to words_len 32-bit words in engine memory, or is empty.
    let words_slice: &[u32] = unsafe {
        if words_len == 0 {
            &[]
        } else {
            slice::from_raw_parts(words, words_len as usize)
        }
    };
    let memory_status =
        unsafe { n3d_replay_set_memory(session, memory_base, memory_len, slots, slot_count) };
    let state_ref = unsafe { &mut *state };
    if memory_status < 0 {
        state_ref.set_error("the session could not take the engine memory", 0, None);
        return 2;
    }
    let mut bridge = NativeBridge { session };
    let options = ReplayOptions::new(draws != 0, capture != 0, memory_len);
    let result = state_ref.state.execute(
        words_slice,
        start as usize,
        end as usize,
        options,
        &mut bridge,
    );
    match result {
        Ok(()) => {
            state_ref.clear_error();
            if !stats.is_null() {
                // SAFETY: out points to a writable stats struct.
                unsafe {
                    *stats = N3dReplayStats::from(state_ref.state.stats());
                }
            }
            0
        }
        Err(error) => {
            let word = error.word;
            let op = error.op;
            let mut message = error.to_string();
            if matches!(error.kind, ReplayErrorKind::Bridge(_)) {
                let detail = unsafe { CStr::from_ptr(n3d_replay_session_error(session)) };
                let detail = detail.to_string_lossy();
                if !detail.is_empty() {
                    message.push_str(": ");
                    message.push_str(&detail);
                }
            }
            state_ref.set_error(&message, word, op);
            2
        }
    }
}

/// Returns the last replay error text, or an empty string.
///
/// # Safety
///
/// `state` must be null or point to a live replay state.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn null3d_replay_last_error(state: *const N3dReplayState) -> *const c_char {
    if state.is_null() {
        return c"".as_ptr();
    }
    // SAFETY: the state lives and its last_error C string stays valid until the next call.
    unsafe { (*state).last_error.as_ptr() }
}

/// Returns the word index of the last replay error.
///
/// # Safety
///
/// `state` must be null or point to a live replay state.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn null3d_replay_last_error_word(state: *const N3dReplayState) -> u32 {
    if state.is_null() {
        return 0;
    }
    // SAFETY: the caller passes a live state pointer.
    unsafe { (*state).last_error_word }
}

/// Returns the opcode of the last replay error, or 0 when none is known.
///
/// # Safety
///
/// `state` must be null or point to a live replay state.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn null3d_replay_last_error_op(state: *const N3dReplayState) -> u32 {
    if state.is_null() {
        return 0;
    }
    // SAFETY: the caller passes a live state pointer.
    unsafe { (*state).last_error_op }
}
