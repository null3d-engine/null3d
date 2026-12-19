#pragma once

#include <cstdint>

// The sound add-on's mixer exports, which `crates/null3d-native/src/sound.rs` exposes for native
// hosts. Each one forwards to the same arithmetic the browser's audio thread runs.
extern "C" {
void n3d_sound_setup(uint32_t voices, float sample_rate);
float* n3d_sound_table(
	uint32_t capacity,
	uint32_t frame,
	uint32_t volume,
	uint32_t listener_at,
	uint32_t listener_turn,
	uint32_t places,
	uint32_t levels,
	uint32_t rates,
	uint32_t tones);
int32_t* n3d_sound_scratch(void);
void n3d_sound_add(
	int32_t id,
	uint32_t kind,
	uint32_t first,
	uint32_t count,
	uint32_t positional,
	float near,
	float far,
	uint32_t muffle,
	uint32_t voices);
void n3d_sound_remove(int32_t id);
void n3d_sound_ready(uint32_t voice);
void n3d_sound_shot(uint32_t voice);
uint32_t n3d_sound_render(uint32_t frames);
const float* n3d_sound_gains(void);
const float* n3d_sound_columns(void);
uint32_t n3d_sound_max_frames(void);
uint32_t n3d_sound_max_table(void);
}
