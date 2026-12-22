#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <memory>
#include <vector>

// The parts of the sound that the browser's audio nodes do on the web, written with Chromium's
// arithmetic so that a scene sounds the same: a buffer source, a low-pass filter, an equal-power
// panner and a limiter. `hrtf_panner.h` holds the browser's other panner. The source files in Chromium's `third_party/blink/renderer` are
// `modules/webaudio/audio_buffer_source_handler.cc` and `panner_handler.cc`, and
// `platform/audio/biquad.cc`, `equal_power_panner.cc` and `dynamics_compressor.cc`.
//
// Each part works on one block of frames at a time, holds its state in the object, and neither
// locks nor allocates once made, so the audio thread may call it.
namespace null3d::host {

/** The frames of one block, which is the browser's render quantum. */
inline constexpr uint32_t kAudioBlock = 128;

/** One block of one or two channels. */
using AudioBlock = std::array<std::array<float, kAudioBlock>, 2>;

/** A decoded sound at the output's rate, one run of samples for each channel. */
struct AudioClip {
	uint32_t sample_rate = 0;
	std::vector<std::vector<float>> channels;

	size_t frames() const { return channels.empty() ? 0 : channels.front().size(); }
	double seconds() const { return sample_rate == 0 ? 0 : static_cast<double>(frames()) / sample_rate; }
};

/** Plays a clip once or in a loop, at a rate that may change in every block. */
class ClipSource {
public:
	/** Plays `clip` over and over between two times in it, from `offset` seconds into it. */
	void StartLoop(const AudioClip* clip, double loop_start, double loop_end, double offset);
	/** Plays `clip` once from `offset` for `duration` seconds, from output frame `start_frame` on. */
	void StartOnce(const AudioClip* clip, double offset, double duration, uint64_t start_frame);
	/** Fades the play out from output frame `frame` on, and ends it once it is silent. */
	void FadeOut(uint64_t frame, double sample_rate);
	void Stop() { clip_ = nullptr; }

	bool active() const { return clip_ != nullptr; }
	/** True while a play waits for a start that lies after the block at output frame `block_start`. */
	bool waits(uint64_t block_start) const {
		return clip_ != nullptr && start_frame_ >= block_start + kAudioBlock;
	}
	uint32_t channels() const {
		return clip_ == nullptr ? 0 : static_cast<uint32_t>(clip_->channels.size());
	}

	/** Writes the block that starts at output frame `block_start`, silent where nothing plays. */
	void Render(double rate, uint64_t block_start, AudioBlock* out);

private:
	void Begin(const AudioClip* clip, double offset);
	void Fade(uint64_t block_start, AudioBlock* out) const;

	const AudioClip* clip_ = nullptr;
	bool loops_ = false;
	uint64_t start_frame_ = 0;
	/** The part of the clip that plays, and the place in it that plays next, in clip frames. */
	double first_ = 0;
	double end_ = 0;
	double at_ = 0;
	/** The clip frames that a single play has left. */
	double left_ = 0;
	bool fades_ = false;
	uint64_t fade_start_ = 0;
	uint64_t fade_end_ = 0;
	double fade_rate_ = 0;
};

/**
 * Tells when one of a voice's nodes works, by the browser's rule: while a sound comes in, and for a
 * while after it. The while counts even where nothing sounds any more, because a panner that works
 * follows the voice's place, and the voice's next sound starts from there.
 */
class Tail {
public:
	/**
	 * True when the node works in the block at output frame `block_start`. `sounds` tells whether a
	 * sound comes in, and `length` for how many frames the node works on after one.
	 */
	bool Works(bool sounds, uint64_t block_start, double length) {
		const bool works = sounds || static_cast<double>(end_) + length >= static_cast<double>(block_start);
		if (sounds) end_ = block_start + kAudioBlock;
		return works;
	}

private:
	/** The output frame at which the last sound ended. */
	uint64_t end_ = 0;
};

/** A low-pass filter with no peak at its cutoff, whose cutoff may change in every block. */
class LowPass {
public:
	void Reset();
	/** Filters the first `channels` channels of a block in place. */
	void Process(float cutoff, double sample_rate, uint32_t channels, AudioBlock* block);
	/**
	 * The frames for which a sound that has ended still comes out of the filter, above the smallest
	 * step of 16 bits. It has no end before the filter's first block, as in the browser.
	 */
	double tail() const { return tail_; }

private:
	struct Memory {
		double x1 = 0, x2 = 0, y1 = 0, y2 = 0;
	};
	void SetCutoff(double normalized);
	void MeasureTail(double sample_rate);

	float cutoff_ = -1;
	double tail_ = std::numeric_limits<double>::infinity();
	double b0_ = 0, b1_ = 0, b2_ = 0, a1_ = 0, a2_ = 0;
	std::array<Memory, 2> memory_;
};

/** A sound's place in the listener's frame: x to the right, y up and z behind. */
struct AudioPlace {
	float x = 0;
	float y = 0;
	float z = 0;
};

/** Where a place lies around the listener, in degrees: 0 ahead, 90 right and -90 left. */
double AzimuthOf(const AudioPlace& place);
/** How high a place lies from the listener, in degrees: 90 straight above and -90 below. */
double ElevationOf(const AudioPlace& place);

/**
 * Turns a sound at a place into the sound in each ear. The mixer holds one for each voice and calls
 * nothing else to place a sound, so another ear model takes this one's place by this interface.
 */
class AudioPanner {
public:
	virtual ~AudioPanner() = default;
	virtual void Reset() = 0;
	/** The frames for which a sound that has ended still comes out of the panner. */
	virtual uint32_t tail() const = 0;
	/** Adds a block of one or two channels, as heard from `place`, to the stereo `mix`. */
	virtual void Add(
		const AudioPlace& place, uint32_t channels, const AudioBlock& block, AudioBlock* mix) = 0;
};

/** Makes the panner of the browser's `equalpower` panning model. */
std::unique_ptr<AudioPanner> MakeEqualPowerPanner();

/** The browser's dynamics compressor at the settings of the sound add-on's limiter. */
class Limiter {
public:
	explicit Limiter(float sample_rate);
	/** Limits a stereo block in place, which comes out the limiter's look-ahead later. */
	void Process(AudioBlock* block);

private:
	static constexpr uint32_t kDelaySize = 1024;

	float Saturate(float level) const;
	float KneeCurve(float level, float knee) const;
	float KneeForSlope(float slope) const;

	float linear_threshold_ = 0;
	float db_knee_level_ = 0;
	float post_gain_ = 1;
	float attack_frames_ = 1;
	float detector_release_frames_ = 1;
	std::array<float, 5> release_curve_{};

	float detector_ = 0;
	float gain_ = 1;
	float largest_attack_db_ = -1;
	uint32_t read_ = 0;
	uint32_t write_ = 0;
	std::array<std::array<float, kDelaySize>, 2> delay_{};
};

} // namespace null3d::host
