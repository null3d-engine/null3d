#pragma once

#include "audio_nodes.h"

#include <atomic>
#include <cstdint>
#include <memory>

// The panner of the browser's `HRTF` panning model, which places a sound around the head on
// headphones. It uses Chromium's ear measurements and arithmetic, so a scene sounds as it does in
// Chrome. The source files in Chromium's `third_party/blink/renderer/platform/audio` are
// `hrtf_panner.cc`, `hrtf_database.cc`, `hrtf_elevation.cc`, `hrtf_kernel.cc`, `fft_frame.cc`,
// `fft_convolver.cc` and `delay.cc`.
namespace null3d::host {

/** The sample rate that the ear filters suit. */
inline constexpr uint32_t kEarModelRate = 48000;

/** The filters that a head gives a sound on its way to each ear, from every direction. */
class EarModel;

/**
 * Makes the filters from the ear measurements that the library holds. This is long work for a phone,
 * so it runs on a helper thread. Returns null once `stops` turns true.
 */
std::shared_ptr<const EarModel> MakeEarModel(const std::atomic<bool>& stops);

/** Makes a panner that filters each sound as `ears` does. */
std::unique_ptr<AudioPanner> MakeHrtfPanner(std::shared_ptr<const EarModel> ears);

} // namespace null3d::host
