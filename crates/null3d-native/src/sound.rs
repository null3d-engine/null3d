//! The sound add-on's mixer C interface for native hosts. The crate `null3d-sound` holds the
//! mixer's arithmetic, compiled once for the browser's audio thread and once here. Each function
//! forwards to its export, so a native host calls the mixer as the worklet calls the WebAssembly
//! module. These names carry the `n3d_sound_` prefix so the core's call check leaves them apart.

use null3d_sound as sound;

#[unsafe(no_mangle)]
pub extern "C" fn n3d_sound_setup(voices: u32, sample_rate: f32) {
    sound::sound_setup(voices, sample_rate);
}

/// Takes the table's layout and returns where the table's floats live in the module's state.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn n3d_sound_table(
    capacity: u32,
    frame: u32,
    volume: u32,
    listener_at: u32,
    listener_turn: u32,
    places: u32,
    levels: u32,
    rates: u32,
    tones: u32,
) -> *mut f32 {
    sound::sound_table(
        capacity,
        frame,
        volume,
        listener_at,
        listener_turn,
        places,
        levels,
        rates,
        tones,
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn n3d_sound_scratch() -> *mut i32 {
    sound::sound_scratch()
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn n3d_sound_add(
    id: i32,
    kind: u32,
    first: u32,
    count: u32,
    positional: u32,
    near: f32,
    far: f32,
    muffle: u32,
    voices: u32,
) {
    sound::sound_add(
        id, kind, first, count, positional, near, far, muffle, voices,
    );
}

#[unsafe(no_mangle)]
pub extern "C" fn n3d_sound_remove(id: i32) {
    sound::sound_remove(id);
}

#[unsafe(no_mangle)]
pub extern "C" fn n3d_sound_ready(voice: u32) {
    sound::sound_ready(voice);
}

#[unsafe(no_mangle)]
pub extern "C" fn n3d_sound_shot(voice: u32) {
    sound::sound_shot(voice);
}

#[unsafe(no_mangle)]
pub extern "C" fn n3d_sound_render(frames: u32) -> u32 {
    sound::sound_render(frames)
}

#[unsafe(no_mangle)]
pub extern "C" fn n3d_sound_gains() -> *const f32 {
    sound::sound_gains()
}

#[unsafe(no_mangle)]
pub extern "C" fn n3d_sound_columns() -> *const f32 {
    sound::sound_columns()
}

#[unsafe(no_mangle)]
pub extern "C" fn n3d_sound_max_frames() -> u32 {
    sound::sound_max_frames()
}

/// The most floats that one table holds.
#[unsafe(no_mangle)]
pub extern "C" fn n3d_sound_max_table() -> u32 {
    sound::MAX_TABLE as u32
}
