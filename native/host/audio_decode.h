#pragma once

#include "audio_nodes.h"

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace null3d::host {

/** Decoded audio at its file's own sample rate, as interleaved floats. */
struct DecodedAudio {
	uint32_t sample_rate = 0;
	uint32_t channels = 0;
	std::vector<float> samples;
};

/** The part of a clip that holds sound, in seconds, past the near-silence at its ends. */
struct AudioBounds {
	double start = 0;
	double end = 0;
};

/** The most bytes of one sound file, and the most samples that one may decode to. */
inline constexpr size_t kMostAudioBytes = size_t{64} << 20;
inline constexpr size_t kMostAudioSamples = size_t{128} << 20;

/** True when the bytes start with a RIFF/WAVE header. */
bool IsWavAudio(const uint8_t* bytes, size_t length);

/**
 * Decodes a WAV file. It reads linear PCM at 8, 16, 24 and 32 bits and IEEE floats at 32 and 64
 * bits, and sets `error` for any other file.
 */
bool DecodeWavAudio(
	const uint8_t* bytes, size_t length, DecodedAudio* output, std::string* error);

/**
 * Makes a clip at `sample_rate` from decoded samples. Another rate is resampled with the window,
 * the length and the cutoff of Chromium's `media/base/sinc_resampler.cc`, which decodes a page's
 * sounds. A clip has one or two channels, and more are mixed down as a page's stereo nodes do. Sets
 * `error` for audio with no samples.
 */
bool MakeAudioClip(
	const DecodedAudio& audio, uint32_t sample_rate, AudioClip* clip, std::string* error);

/** The part of a clip past the near-silence at either end, as the add-on's `soundBounds` finds it. */
AudioBounds AudioBoundsOf(const AudioClip& clip);

} // namespace null3d::host
