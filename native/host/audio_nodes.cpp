#include "audio_nodes.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <numbers>

namespace null3d::host {

namespace {

/** How fast a replaced play fades out, as a time constant, and after how long it ends, in seconds. */
constexpr double kFadeTime = 0.01;
constexpr double kFadeLength = kFadeTime * 6;

/** The widest playback rate that the browser's source takes. */
constexpr double kMostRate = 1024;

/** The low-pass filter's Q with no peak at its cutoff, in decibels. */
constexpr float kFlatQ = -3.0103f;
/**
 * The same as a plain factor. The library works it out as it loads, because a value worked out at its
 * first use would take a lock on the audio thread.
 */
const double kResonance = std::pow(10.0, static_cast<double>(kFlatQ) / 20);

constexpr double kHalfPi = std::numbers::pi / 2;
constexpr float kHalfPiFloat = static_cast<float>(kHalfPi);

/** A time in a clip as a frame, whole when it lies within rounding of a whole frame. */
double FrameAt(double seconds, double sample_rate) {
	const double frame = seconds * sample_rate;
	const double whole = std::round(frame);
	const double tolerance =
		std::max(whole, 1.0) * 10 * std::numeric_limits<double>::epsilon();
	return std::abs(frame - whole) <= tolerance ? whole : frame;
}

/** Drops a value too small for a normal float, which some processors add very slowly. */
double Flush(double value) {
	return std::abs(value) < std::numeric_limits<float>::min() ? 0 : value;
}

float LinearToDecibels(float linear) {
	return 20 * std::log10(linear);
}

float DecibelsToLinear(float decibels) {
	return std::pow(10.0f, 0.05f * decibels);
}

} // namespace

// --- ClipSource

void ClipSource::Begin(const AudioClip* clip, double offset) {
	*this = ClipSource{};
	if (clip == nullptr || clip->frames() == 0) return;
	clip_ = clip;
	end_ = static_cast<double>(clip->frames());
	at_ = std::clamp(offset, 0.0, clip->seconds()) * clip->sample_rate;
}

void ClipSource::StartLoop(
	const AudioClip* clip, double loop_start, double loop_end, double offset) {
	Begin(clip, offset);
	if (clip_ == nullptr) return;
	loops_ = true;
	const double whole = end_;
	const double seconds = clip->seconds();
	const double start = std::clamp(loop_start, 0.0, seconds);
	const double end = loop_end == 0 ? seconds : std::clamp(loop_end, 0.0, seconds);
	if (start < end) {
		if (start > 0) first_ = FrameAt(start, clip->sample_rate);
		if (end < seconds) end_ = FrameAt(end, clip->sample_rate);
	}
	if (first_ >= end_) {
		first_ = 0;
		end_ = whole;
	}
}

void ClipSource::StartOnce(
	const AudioClip* clip, double offset, double duration, uint64_t start_frame) {
	Begin(clip, offset);
	if (clip_ == nullptr) return;
	start_frame_ = start_frame;
	left_ = std::max(duration, 0.0) * clip->sample_rate;
}

void ClipSource::FadeOut(uint64_t frame, double sample_rate) {
	if (clip_ == nullptr || fades_) return;
	fades_ = true;
	fade_start_ = frame;
	fade_end_ = frame + static_cast<uint64_t>(std::llround(kFadeLength * sample_rate));
	fade_rate_ = 1 / (sample_rate * kFadeTime);
}

void ClipSource::Render(double rate, uint64_t block_start, AudioBlock* out) {
	for (auto& channel : *out) channel.fill(0);
	if (clip_ == nullptr || start_frame_ >= block_start + kAudioBlock) return;
	rate = std::isfinite(rate) ? std::clamp(rate, 0.0, kMostRate) : 1;
	const double span = end_ - first_;
	// The browser plays nothing at a rate that passes the whole loop in one step.
	if (rate > span) return;
	const size_t length = clip_->frames();
	const uint32_t offset =
		start_frame_ > block_start ? static_cast<uint32_t>(start_frame_ - block_start) : 0;
	uint32_t frames = kAudioBlock - offset;
	if (loops_ && at_ >= end_) at_ = std::min(first_, static_cast<double>(length - 1));
	bool ends = false;
	if (!loops_) {
		if (left_ <= 0 || at_ >= end_) {
			clip_ = nullptr;
			return;
		}
		const double until = rate > 0 ? std::ceil(left_ / rate) : frames;
		if (until < frames) {
			frames = static_cast<uint32_t>(until);
			ends = true;
		}
	}
	const size_t count = clip_->channels.size();
	double at = at_;
	for (uint32_t i = 0; i < frames; ++i) {
		const size_t here = std::min(static_cast<size_t>(at), length - 1);
		const double share = at - static_cast<double>(here);
		size_t next = here + 1;
		if (loops_ && static_cast<double>(next) >= end_) {
			// The sample after a loop's last one is in its start, at the same part of a frame.
			const double wrapped =
				span >= 1 ? at + 1 - span : first_ + std::fmod(at + 1 - first_, span);
			next = wrapped > 0 ? std::min(static_cast<size_t>(wrapped), length - 1) : 0;
		} else if (next >= length) {
			next = here;
		}
		for (size_t c = 0; c < count; ++c) {
			const std::vector<float>& samples = clip_->channels[c];
			double sample;
			if (here == next && here >= 1) {
				// Past a clip's last sample, the line through its last two goes on.
				const double before = samples[here - 1];
				const double final = samples[here];
				sample = final + (final - before) * share;
			} else {
				sample = (1 - share) * static_cast<double>(samples[here]) +
						 share * static_cast<double>(samples[next]);
			}
			(*out)[c][offset + i] = static_cast<float>(sample);
		}
		at += rate;
		if (at >= end_) {
			if (!loops_) {
				ends = true;
				break;
			}
			at = first_ + std::fmod(at - end_, span);
		}
	}
	at_ = at;
	left_ -= frames * rate;
	if (fades_) {
		Fade(block_start, out);
		// A play ends in the block that holds its last frame, as in the browser.
		ends = ends || fade_end_ <= block_start + kAudioBlock;
	}
	if (ends) clip_ = nullptr;
}

void ClipSource::Fade(uint64_t block_start, AudioBlock* out) const {
	for (uint32_t i = 0; i < kAudioBlock; ++i) {
		const uint64_t frame = block_start + i;
		if (frame < fade_start_) continue;
		const double past = static_cast<double>(frame - fade_start_);
		const float gain = frame < fade_end_ ? static_cast<float>(std::exp(-past * fade_rate_)) : 0;
		for (auto& channel : *out) channel[i] *= gain;
	}
}

// --- LowPass

void LowPass::Reset() {
	*this = LowPass{};
}

void LowPass::SetCutoff(double normalized) {
	b0_ = b1_ = b2_ = a1_ = a2_ = 0;
	if (normalized >= 1) {
		b0_ = 1;
		return;
	}
	// A cutoff of zero, or one that is not a number, lets nothing through.
	if (!(normalized > 0)) return;
	const double theta = std::numbers::pi * normalized;
	const double alpha = std::sin(theta) / (2 * kResonance);
	const double cosine = std::cos(theta);
	const double scale = 1 / (1 + alpha);
	b0_ = (1 - cosine) / 2 * scale;
	b1_ = (1 - cosine) * scale;
	b2_ = b0_;
	a1_ = -2 * cosine * scale;
	a2_ = (1 - alpha) * scale;
}

void LowPass::MeasureTail(double sample_rate) {
	// The browser's limits: the level at which a sound counts as over, in full scales, and the
	// longest tail in seconds.
	constexpr double kOver = 1 / 32768.0;
	constexpr double kLongest = 30;
	// A filter that lets all or nothing through holds its last two frames.
	constexpr double kHeld = 2;
	if (a2_ == 0) {
		tail_ = kHeld;
		return;
	}
	// This filter rings as a wave that shrinks by a fixed share in each frame.
	const double half_width = std::sqrt(std::max(4 * a2_ - a1_ * a1_, 0.0)) / 2;
	const double loudest = b0_ * (1 - a1_ + a2_) / half_width;
	const double frames = 1 + std::log(kOver / loudest) / (std::log(a2_) / 2);
	// The comparison also holds where the filter barely moves and the division has no result.
	const double longest = kLongest * sample_rate;
	tail_ = frames < longest ? std::max(frames, 0.0) : longest;
}

void LowPass::Process(
	float cutoff, double sample_rate, uint32_t channels, AudioBlock* block) {
	if (cutoff != cutoff_) {
		cutoff_ = cutoff;
		SetCutoff(static_cast<double>(cutoff) / (0.5 * sample_rate));
		MeasureTail(sample_rate);
	}
	for (uint32_t c = 0; c < channels; ++c) {
		Memory m = memory_[c];
		for (float& sample : (*block)[c]) {
			const float x = sample;
			const float y =
				static_cast<float>(b0_ * x + b1_ * m.x1 + b2_ * m.x2 - a1_ * m.y1 - a2_ * m.y2);
			sample = y;
			m.x2 = m.x1;
			m.x1 = x;
			m.y2 = m.y1;
			m.y1 = y;
		}
		memory_[c] = {Flush(m.x1), Flush(m.x2), Flush(m.y1), Flush(m.y2)};
	}
}

// --- The equal-power panner

namespace {

/** Scales a direction to length 1. One with next to no length stays as it is, as in the browser. */
bool Normalize(float* x, float* y, float* z) {
	constexpr double kLeast = 1e-6;
	const double squared = double{*x} * *x + double{*y} * *y + double{*z} * *z;
	if (!(squared >= kLeast * kLeast)) return false;
	const float length = static_cast<float>(std::sqrt(squared));
	*x /= length;
	*y /= length;
	*z /= length;
	return true;
}

} // namespace

double AzimuthOf(const AudioPlace& place) {
	auto [x, y, z] = place;
	if (!Normalize(&x, &y, &z) || !std::isfinite(x + y + z)) return 0;
	// The browser turns the direction into the listener's level plane, and the angle into degrees, in
	// floats. A direction almost straight up or down keeps no length there, so it sounds in the middle
	// and not at a side.
	float level = 0;
	Normalize(&x, &level, &z);
	double azimuth = std::acos(std::clamp(x, -1.0f, 1.0f)) * (180 / std::numbers::pi_v<float>);
	if (z > 0) azimuth = 360 - azimuth;
	return azimuth <= 270 ? 90 - azimuth : 450 - azimuth;
}

double ElevationOf(const AudioPlace& place) {
	auto [x, y, z] = place;
	if (!Normalize(&x, &y, &z) || !std::isfinite(x + y + z)) return 0;
	return 90 - std::acos(std::clamp(y, -1.0f, 1.0f)) * (180 / std::numbers::pi_v<float>);
}

namespace {

class EqualPowerPanner final : public AudioPanner {
public:
	void Reset() override {}
	uint32_t tail() const override { return 0; }

	void Add(
		const AudioPlace& place, uint32_t channels, const AudioBlock& block,
		AudioBlock* mix) override {
		double azimuth = std::clamp(AzimuthOf(place), -180.0, 180.0);
		// A place behind the listener sounds as its mirror ahead.
		if (azimuth < -90) azimuth = -180 - azimuth;
		else if (azimuth > 90) azimuth = 180 - azimuth;
		const bool to_left = azimuth <= 0;
		const double share = channels == 1 ? (azimuth + 90) / 180
							 : to_left	   ? (azimuth + 90) / 90
										   : azimuth / 90;
		const double left = std::cos(kHalfPi * share);
		const double right = std::sin(kHalfPi * share);
		auto& [mix_left, mix_right] = *mix;
		const auto& [in_left, in_right] = block;
		for (uint32_t i = 0; i < kAudioBlock; ++i) {
			if (channels == 1) {
				mix_left[i] += static_cast<float>(in_left[i] * left);
				mix_right[i] += static_cast<float>(in_left[i] * right);
			} else if (to_left) {
				mix_left[i] += static_cast<float>(in_left[i] + in_right[i] * left);
				mix_right[i] += static_cast<float>(in_right[i] * right);
			} else {
				mix_left[i] += static_cast<float>(in_left[i] * left);
				mix_right[i] += static_cast<float>(in_right[i] + in_left[i] * right);
			}
		}
	}
};

} // namespace

std::unique_ptr<AudioPanner> MakeEqualPowerPanner() {
	return std::make_unique<EqualPowerPanner>();
}

// --- Limiter

namespace {

/** The add-on's limiter settings: decibels, a ratio and seconds. Its knee has no width. */
constexpr float kThreshold = -3;
constexpr float kRatio = 20;
constexpr float kAttack = 0.003f;
constexpr float kRelease = 0.25f;

/** The compressor's own times, in seconds: its look-ahead and its detector's release. */
constexpr float kLookAhead = 0.006f;
constexpr float kDetectorRelease = 0.0025f;

/** The frames between two updates of the compressor's envelope. */
constexpr uint32_t kEnvelopeFrames = 32;

/** The shares of the release time at four depths of compression, and the curve through them. */
constexpr std::array<float, 4> kZones = {0.09f, 0.16f, 0.42f, 0.98f};
constexpr float kZoneCurve[5][4] = {
	{0.9999999999999998f, 1.8432219684323923e-16f, -1.9373394351676423e-16f, 8.824516011816245e-18f},
	{-1.5788320352845888f, 2.3305837032074286f, -0.9141194204840429f, 0.1623677525612032f},
	{0.5334142869106424f, -1.272736789213631f, 0.9258856042207512f, -0.18656310191776226f},
	{0.08783463138207234f, -0.1694162967925622f, 0.08588057951595272f, -0.00429891410546283f},
	{-0.042416883008123074f, 0.1115693827987602f, -0.09764676325265872f, 0.028494263462021576f},
};

float FiniteOr(float value, float fallback) {
	return std::isfinite(value) ? value : fallback;
}

} // namespace

Limiter::Limiter(float sample_rate) {
	linear_threshold_ = DecibelsToLinear(kThreshold);
	const float knee = KneeForSlope(1 / kRatio);
	db_knee_level_ = LinearToDecibels(KneeCurve(linear_threshold_, knee));
	post_gain_ = std::pow(1 / Saturate(1), 0.6f);
	attack_frames_ = std::max(0.001f, kAttack) * sample_rate;
	detector_release_frames_ = kDetectorRelease * sample_rate;
	for (size_t i = 0; i < release_curve_.size(); ++i) {
		float value = 0;
		for (size_t z = 0; z < kZones.size(); ++z) value += kZoneCurve[i][z] * kZones[z];
		release_curve_[i] = kRelease * sample_rate * value;
	}
	write_ = std::min(static_cast<uint32_t>(kLookAhead * sample_rate), kDelaySize - 1);
}

float Limiter::KneeCurve(float level, float knee) const {
	if (level < linear_threshold_) return level;
	return linear_threshold_ +
		   (1 - static_cast<float>(std::exp(static_cast<double>(
					-knee * (level - linear_threshold_))))) /
			   knee;
}

float Limiter::KneeForSlope(float slope) const {
	const float x = linear_threshold_;
	const float x2 = static_cast<float>(x * 1.001);
	const float run = LinearToDecibels(x2) - kThreshold;
	float low = 0.1f;
	float high = 10000;
	float knee = 5;
	for (int i = 0; i < 15; ++i) {
		const float rise =
			LinearToDecibels(KneeCurve(x2, knee)) - LinearToDecibels(KneeCurve(x, knee));
		if (rise / run < slope) high = knee;
		else low = knee;
		knee = std::sqrt(low * high);
	}
	return knee;
}

float Limiter::Saturate(float level) const {
	if (level < linear_threshold_) return level;
	return DecibelsToLinear(
		db_knee_level_ + (LinearToDecibels(level) - kThreshold) / kRatio);
}

void Limiter::Process(AudioBlock* block) {
	auto& [left, right] = *block;
	for (uint32_t start = 0; start < kAudioBlock; start += kEnvelopeFrames) {
		detector_ = FiniteOr(detector_, 1);
		const float wanted = std::asin(detector_) / kHalfPiFloat;
		const bool releases = wanted > gain_;
		float db = wanted == 0 ? (releases ? -1 : 1) : LinearToDecibels(gain_ / wanted);
		float envelope;
		if (releases) {
			largest_attack_db_ = -1;
			// A deeper compression releases faster, along the curve through the four zones.
			const float x = 0.25f * (std::clamp(FiniteOr(db, -1), -12.0f, 0.0f) + 12);
			const auto& [a, b, c, d, e] = release_curve_;
			const float frames = a + b * x + c * x * x + d * x * x * x + e * x * x * x * x;
			envelope = DecibelsToLinear(5 / frames);
		} else {
			db = FiniteOr(db, 1);
			largest_attack_db_ = std::max(largest_attack_db_, db);
			envelope =
				1 - std::pow(0.25f / std::max(0.5f, largest_attack_db_), 1 / attack_frames_);
		}
		for (uint32_t i = start; i < start + kEnvelopeFrames; ++i) {
			delay_[0][write_] = left[i];
			delay_[1][write_] = right[i];
			const float level = std::max(std::abs(left[i]), std::abs(right[i]));
			const float shaped = level <= 0.0001f ? 1 : Saturate(level) / level;
			if (shaped > detector_) {
				const float step = std::max(2.0f, -LinearToDecibels(shaped));
				detector_ += (shaped - detector_) *
							 (DecibelsToLinear(step / detector_release_frames_) - 1);
			} else {
				detector_ = shaped;
			}
			detector_ = FiniteOr(std::min(1.0f, detector_), 1);
			if (envelope < 1) gain_ += (wanted - gain_) * envelope;
			else gain_ = std::min(1.0f, gain_ * envelope);
			const float total =
				post_gain_ * static_cast<float>(std::sin(static_cast<double>(kHalfPiFloat * gain_)));
			left[i] = delay_[0][read_] * total;
			right[i] = delay_[1][read_] * total;
			read_ = (read_ + 1) % kDelaySize;
			write_ = (write_ + 1) % kDelaySize;
		}
		detector_ = static_cast<float>(Flush(detector_));
		gain_ = static_cast<float>(Flush(gain_));
	}
}

} // namespace null3d::host
