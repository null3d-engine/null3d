#include "hrtf_panner.h"

#include "audio_decode.h"
#include "real_fft.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <numbers>
#include <string>
#include <utility>

#ifdef __APPLE__
#define NULL3D_CONSTANT_DATA ".section __TEXT,__const\n"
#else
#define NULL3D_CONSTANT_DATA ".section .rodata\n"
#endif

// The WAV file of the ear measurements, put in the library as it is.
__asm__(NULL3D_CONSTANT_DATA
		".balign 16\n"
		"null3d_ear_file:\n"
		".incbin \"" NULL3D_EAR_FILE "\"\n"
		"null3d_ear_file_end:\n"
		".text\n");
extern "C" {
[[gnu::visibility("hidden")]] extern const uint8_t ear_file[] __asm__("null3d_ear_file");
[[gnu::visibility("hidden")]] extern const uint8_t ear_file_end[] __asm__("null3d_ear_file_end");
}

namespace null3d::host {

namespace {

constexpr double kCircle = 2 * std::numbers::pi;

// How the measurements lie in their file: both ears of every height, for each direction around.
constexpr int kMeasuredAround = 24;
constexpr int kHeights = 10;
constexpr size_t kMeasuredFrames = 256;
constexpr int kLowestHeight = -45;
constexpr int kHeightStep = 15;
/** The highest place that was measured in each direction around, in degrees. */
constexpr int kHighest[kMeasuredAround] = {90, 45, 60, 45, 75, 45, 60, 45, 75, 45, 60, 45,
										   75, 45, 60, 45, 75, 45, 60, 45, 75, 45, 60, 45};

/** The directions around for which filters are made, which lie between the measured ones too. */
constexpr int kBetween = 8;
constexpr int kAround = kMeasuredAround * kBetween;

/** The longest that a sound may reach one ear after the other, in samples. */
constexpr size_t kMostDelay = kEarModelRate / 500;

/**
 * Blocks of delayed input kept per ear: enough of the sound's recent past to rebuild a resting
 * filter's state and its place in the transform.
 */
constexpr size_t kHistoryBlocks = 2 * (kFftHalf / kAudioBlock) + 1;

using Samples = std::array<float, kFftSize>;

std::complex<double> At(const Spectrum& spectrum, size_t k) {
	return {spectrum.re[k], spectrum.im[k]};
}

void Set(Spectrum* spectrum, size_t k, std::complex<double> value) {
	spectrum->re[k] = static_cast<float>(value.real());
	spectrum->im[k] = static_cast<float>(value.imag());
}

/** An angle brought back within half a circle to either side, if it is at most one circle off. */
double Wrapped(double angle) {
	if (angle > std::numbers::pi) return angle - kCircle;
	if (angle < -std::numbers::pi) return angle + kCircle;
	return angle;
}

/** One ear's filter for one direction: how late the sound comes, and the filter without that wait. */
struct Filter {
	Spectrum spectrum;
	float delay = 0;
};

/**
 * Takes the wait out of a measured response, which lies in the first half of `samples`. Returns the
 * mean wait in samples, weighted by how strong each frequency is.
 */
double TakeDelay(Samples* samples) {
	// The response fills half of the transform, so every second frequency is one of its own.
	constexpr size_t kOwn = kFftHalf / 2;
	constexpr double kTurn = kCircle / kFftHalf;
	Spectrum spectrum;
	ForwardFft(*samples, &spectrum);
	double sum = 0, weight = 0, last = 0;
	for (size_t k = 0; k < kOwn; ++k) {
		// The browser keeps the highest frequency in the place of the steady part's imaginary part.
		const std::complex<double> value =
			k == 0 ? std::complex<double>(spectrum.re[0], spectrum.re[kFftHalf]) : At(spectrum, 2 * k);
		const double phase = std::arg(value);
		sum += std::abs(value) * Wrapped(phase - std::exchange(last, phase));
		weight += std::abs(value);
	}
	// The response keeps a short wait of its own, so that its start is not cut.
	constexpr double kLeft = 20;
	double delay = -sum / weight / kTurn;
	if (delay > kLeft) delay -= kLeft;
	Set(&spectrum, 0, 0);
	for (size_t k = 1; k < kOwn; ++k) {
		const std::complex<double> value = At(spectrum, 2 * k);
		Set(&spectrum, 2 * k,
			std::polar(std::abs(value), std::arg(value) + static_cast<double>(k) * delay * kTurn));
		Set(&spectrum, 2 * k - 1, 0);
	}
	Set(&spectrum, kFftHalf - 1, 0);
	InverseFft(spectrum, samples);
	for (size_t i = 0; i < kFftHalf; ++i) (*samples)[i] /= kFftHalf;
	return delay;
}

/** Makes a filter of a measured response. */
Filter MeasuredFilter(const std::vector<float>& response) {
	Samples samples{};
	std::copy_n(response.begin(), std::min(response.size(), kFftHalf), samples.begin());
	Filter filter;
	filter.delay = static_cast<float>(TakeDelay(&samples));
	// A short fade at the end, so that the cut there makes no noise.
	constexpr size_t kFade = kEarModelRate * 10 / 44100;
	for (size_t i = 0; i < kFade; ++i)
		samples[kFftHalf - kFade + i] *= 1 - static_cast<float>(i) / kFade;
	std::fill(samples.begin() + kFftHalf, samples.end(), 0.0f);
	ForwardFft(samples, &filter.spectrum);
	return filter;
}

/** The filter for a direction between those of `a` and `b`, from 0 at `a` to 1 at `b`. */
Filter FilterBetween(const Filter& a, const Filter& b, float share) {
	Spectrum mixed{};
	for (const size_t end : {size_t{0}, kFftHalf})
		mixed.re[end] = static_cast<float>(
			(1.0 - share) * a.spectrum.re[end] + double{share} * b.spectrum.re[end]);
	double phase = 0, last_a = 0, last_b = 0;
	for (size_t k = 1; k < kFftHalf; ++k) {
		const std::complex<double> at_a = At(a.spectrum, k), at_b = At(b.spectrum, k);
		const double level_a = 20 * std::log10(std::abs(at_a));
		const double level_b = 20 * std::log10(std::abs(at_b));
		double share_a = 1.0 - share, share_b = share;
		// Where one of the two is much weaker, it counts for more, which keeps the notches that tell
		// a listener how high a sound is.
		constexpr size_t kLowFrequencies = 16;
		const double much = k > kLowFrequencies ? 5 : 2;
		if (level_a - level_b < -much && level_a < 0) {
			share_a = std::pow(share_a, 0.75);
			share_b = 1 - share_a;
		} else if (level_a - level_b > much && level_b < 0) {
			share_b = std::pow(share_b, 0.75);
			share_a = 1 - share_b;
		}
		// The phases run on from one frequency to the next, so their steps are mixed.
		const double phase_a = std::arg(at_a), phase_b = std::arg(at_b);
		double step_a = Wrapped(phase_a - std::exchange(last_a, phase_a));
		double step_b = Wrapped(phase_b - std::exchange(last_b, phase_b));
		if (step_a - step_b > std::numbers::pi) step_b += kCircle;
		else if (step_b - step_a > std::numbers::pi) step_a += kCircle;
		phase = Wrapped(phase + share_a * step_a + share_b * step_b);
		Set(&mixed, k,
			std::polar(std::pow(10.0, 0.05 * (share_a * level_a + share_b * level_b)), phase));
	}
	// The filter's length must leave room for the sound that it filters.
	Samples samples;
	InverseFft(mixed, &samples);
	for (size_t i = 0; i < kFftHalf; ++i) samples[i] /= kFftSize;
	std::fill(samples.begin() + kFftHalf, samples.end(), 0.0f);
	Filter filter;
	ForwardFft(samples, &filter.spectrum);
	filter.delay = std::lerp(a.delay, b.delay, share);
	return filter;
}

/** Where the measurements of a direction lie in their file, in responses from its start. */
size_t MeasuredAt(int around, int height) {
	const int degrees = std::min(kLowestHeight + kHeightStep * height, kHighest[around]);
	// The heights start at the listener's level, and those under it come last.
	const int row =
		degrees >= 0 ? degrees / kHeightStep : kHeights + degrees / kHeightStep;
	return static_cast<size_t>(around * kHeights + row);
}

} // namespace

class EarModel {
public:
	/** Reads the measurements and makes every filter. Returns false once `stops` turns true. */
	bool Make(const std::atomic<bool>& stops) {
		DecodedAudio file;
		std::string error;
		if (!DecodeWavAudio(ear_file, static_cast<size_t>(ear_file_end - ear_file), &file, &error) ||
			file.channels != 2 ||
			file.samples.size() != 2 * kMeasuredFrames * kMeasuredAround * kHeights)
			return false;
		for (auto& filters : ears_) filters.resize(kHeights * kAround);
		for (int height = 0; height < kHeights; ++height) {
			if (stops.load(std::memory_order_acquire)) return false;
			std::array<std::array<Filter, kMeasuredAround>, 2> measured;
			for (int around = 0; around < kMeasuredAround; ++around) {
				const auto from =
					file.samples.begin() +
					static_cast<std::ptrdiff_t>(MeasuredAt(around, height) * kMeasuredFrames * 2);
				const DecodedAudio one{file.sample_rate, 2, {from, from + kMeasuredFrames * 2}};
				AudioClip clip;
				if (!MakeAudioClip(one, kEarModelRate, &clip, &error)) return false;
				for (size_t ear = 0; ear < 2; ++ear)
					measured[ear][around] = MeasuredFilter(clip.channels[ear]);
			}
			for (size_t ear = 0; ear < 2; ++ear) {
				for (int around = 0; around < kAround; ++around) {
					const int before = around / kBetween, step = around % kBetween;
					const Filter& a = measured[ear][before];
					Filter& filter = ears_[ear][height * kAround + around];
					filter = step == 0
								 ? a
								 : FilterBetween(
									   a, measured[ear][(before + 1) % kMeasuredAround],
									   static_cast<float>(step) / kBetween);
					// The transform back multiplies by its size, so the filter takes that out.
					for (float& value : filter.spectrum.re) value /= kFftSize;
					for (float& value : filter.spectrum.im) value /= kFftSize;
				}
			}
		}
		return true;
	}

	/** The filter of one direction, by its place in the list. */
	const Filter& At(size_t ear, int direction) const { return ears_[ear][direction]; }

	/** How late a sound reaches an ear, `share` of the way to the next direction around. */
	double DelayAt(size_t ear, int direction, double share) const {
		const int row = direction / kAround * kAround;
		const int next = row + (direction - row + 1) % kAround;
		return std::lerp(double{At(ear, direction).delay}, double{At(ear, next).delay}, share);
	}

private:
	std::array<std::vector<Filter>, 2> ears_;
};

namespace {

/**
 * Holds a sound back by a time that may change in every block and lie between two samples. The wait
 * moves from the previous block's time to this block's across the block, so a sound that moves does
 * not step its wait at the block's edge.
 */
class DelayLine {
public:
	void Process(const std::array<float, kAudioBlock>& in, double delay,
		std::array<float, kAudioBlock>* out) {
		const double target = std::clamp(delay, 0.0, double{kMostDelay});
		const double from = last_delay_ < 0 ? target : last_delay_;
		last_delay_ = target;
		const size_t w = write_;
		const size_t head = std::min<size_t>(kAudioBlock, kSize - w);
		std::copy_n(in.begin(), head, samples_.begin() + static_cast<std::ptrdiff_t>(w));
		std::copy(in.begin() + static_cast<std::ptrdiff_t>(head), in.end(), samples_.begin());
		write_ = (w + kAudioBlock) % kSize;
		for (uint32_t i = 0; i < kAudioBlock; ++i) {
			const double wait = from + (target - from) * (static_cast<double>(i) / kAudioBlock);
			double read = static_cast<double>(w + i) - wait;
			while (read < 0) read += kSize;
			while (read >= kSize) read -= kSize;
			const size_t first = static_cast<size_t>(read);
			const float share = static_cast<float>(read - static_cast<double>(first));
			const size_t next = (first + 1) % kSize;
			const float a = samples_[first];
			// With no wait at all, the sample after the last one has not come yet.
			const float b = share == 0 ? 0.0f : samples_[next];
			(*out)[i] = a + share * (b - a);
		}
	}

private:
	static constexpr size_t kSize = kMostDelay + kAudioBlock;
	std::array<float, kSize> samples_{};
	size_t write_ = 0;
	/** The wait that the previous block ended at, or a negative value before the first block. */
	double last_delay_ = -1;
};

/** Filters a sound block by block. The filtered sound comes out half a transform later. */
class Convolver {
public:
	void Process(const Spectrum& filter, const std::array<float, kAudioBlock>& in,
		std::array<float, kAudioBlock>* out) {
		const auto at = static_cast<std::ptrdiff_t>(at_);
		std::copy(in.begin(), in.end(), in_.begin() + at);
		std::copy_n(out_.begin() + at, kAudioBlock, out->begin());
		at_ += kAudioBlock;
		if (at_ < kFftHalf) return;
		at_ = 0;
		Spectrum spectrum;
		ForwardFft(in_, &spectrum);
		Multiply(spectrum, filter, &spectrum);
		Samples made;
		InverseFft(spectrum, &made);
		for (size_t i = 0; i < kFftHalf; ++i) out_[i] = made[i] + tail_[i];
		std::copy(made.begin() + kFftHalf, made.end(), tail_.begin());
	}

	/** Drops all history, so the next block starts a new first frame. */
	void Reset() {
		in_ = {};
		out_ = {};
		tail_ = {};
		at_ = 0;
	}

	/** How far into the current frame the filter stands. */
	size_t At() const { return at_; }

private:
	static_assert(kFftHalf % kAudioBlock == 0);
	/** The sound since the last transform, with a silent second half for the filter's end. */
	Samples in_{};
	std::array<float, kFftHalf> out_{};
	std::array<float, kFftHalf> tail_{};
	size_t at_ = 0;
};

class HrtfPanner final : public AudioPanner {
public:
	explicit HrtfPanner(std::shared_ptr<const EarModel> ears) : ears_(std::move(ears)) {}

	void Reset() override { state_ = {}; }
	uint32_t tail() const override { return kMostDelay + kFftSize; }

	void Add(
		const AudioPlace& place, uint32_t channels, const AudioBlock& block,
		AudioBlock* mix) override {
		State& now = state_;
		const double height = ElevationOf(place);
		double turn = -AzimuthOf(place);
		if (turn < 0) turn += 360;
		const double step = turn / (360.0 / kAround);
		const int around = std::clamp(static_cast<int>(step), 0, kAround - 1);
		const double share = step - static_cast<int>(step);
		const int row = static_cast<int>(
			(std::clamp(height, double{kLowestHeight}, 90.0) - kLowestHeight) / kHeightStep);
		const Heading heading{row * kAround + around, height};
		if (!now.placed) {
			now.headings = {heading, heading};
			now.placed = true;
		}
		// A sound that moves fades from one filter to the next. One fade ends before another starts.
		// A filter that rested while the sound stood still is first rebuilt to the state it would
		// hold had it run through every block, so the fade starts as it would have.
		const bool changed = now.headings[now.side] != heading;
		if (now.fade == 0 && changed) {
			if (now.resting) {
				ReplayIdle();
				now.resting = false;
			}
			now.fade = now.side == 0 ? kFadeStep : -kFadeStep;
			now.headings[1 - now.side] = heading;
			now.settled = 0;
		}
		for (size_t ear = 0; ear < 2; ++ear) AddEar(ear, share, block[channels == 1 ? 0 : ear], mix);
		if (now.fade != 0) {
			now.mix += now.fade * kAudioBlock;
			if (now.mix > 0 && now.mix < 1) return;
			now.side = now.fade > 0 ? 1 : 0;
			now.fade = 0;
			now.resting = false;
			now.settled = 0;
			return;
		}
		if (!changed) {
			if (++now.settled >= kFilterBlocks) now.resting = true;
		} else {
			now.settled = 0;
		}
	}

private:
	/** How much of the new filter each sample of a fade brings. */
	static constexpr float kFadeStep = 1.0f / 2048;
	static_assert(2048 % kAudioBlock == 0, "a fade ends with a block");
	/** Settled blocks after which the idle filter stops. */
	static constexpr int kFilterBlocks = kFftSize / kAudioBlock;

	/** The filter that a sound gets, and the height that chose it. */
	struct Heading {
		int direction = 0;
		/** A new height starts a fade even where it leads to the same filter, as in the browser. */
		double height = 0;
		bool operator==(const Heading&) const = default;
	};

	struct Ear {
		DelayLine delay;
		std::array<Convolver, 2> sides;
		/** The latest blocks of delayed input that the ear's filters took, oldest overwritten. */
		std::array<std::array<float, kAudioBlock>, kHistoryBlocks> history{};
		size_t historyWrite = 0;

		void Remember(const std::array<float, kAudioBlock>& held) {
			history[historyWrite] = held;
			historyWrite = (historyWrite + 1) % kHistoryBlocks;
		}
	};

	struct State {
		std::array<Ear, 2> ears;
		std::array<Heading, 2> headings;
		bool placed = false;
		/** The filter in use, and while a fade runs, the one that it leaves. */
		size_t side = 0;
		/** How much of the second filter sounds, and how much each sample of the fade adds. */
		float mix = 0;
		float fade = 0;
		/** Settled blocks since the last change, and true while the idle filter rests. */
		int settled = 0;
		bool resting = false;
	};

	/**
	 * Rebuilds the idle filter as if it had run through the resting blocks: its state is cleared,
	 * then the recent input that the ear's filters took is run through it again with the filter
	 * that it held. Enough blocks are replayed to end on the transform place of the filter in use.
	 */
	void ReplayIdle() {
		State& now = state_;
		const size_t idle = 1 - now.side;
		const int direction = now.headings[idle].direction;
		const size_t phase = state_.ears[0].sides[now.side].At();
		const size_t replay = kHistoryBlocks - (phase == 0 ? 1 : 0);
		for (size_t ear = 0; ear < 2; ++ear) {
			Ear& earState = state_.ears[ear];
			Convolver& convolver = earState.sides[idle];
			convolver.Reset();
			std::array<float, kAudioBlock> discard;
			for (size_t k = 0; k < replay; ++k) {
				const size_t at =
					(earState.historyWrite + kHistoryBlocks - replay + k) % kHistoryBlocks;
				convolver.Process(
					ears_->At(ear, direction).spectrum, earState.history[at], &discard);
			}
		}
	}

	void AddEar(
		size_t ear, double share, const std::array<float, kAudioBlock>& in, AudioBlock* mix) {
		const State& now = state_;
		const auto delay = [&](size_t side) {
			return ears_->DelayAt(ear, now.headings[side].direction, share);
		};
		std::array<float, kAudioBlock> held;
		state_.ears[ear].delay.Process(in, std::lerp(delay(0), delay(1), double{now.mix}), &held);
		state_.ears[ear].Remember(held);
		std::array<std::array<float, kAudioBlock>, 2> made;
		const auto filter = [&](size_t side) {
			state_.ears[ear].sides[side].Process(
				ears_->At(ear, now.headings[side].direction).spectrum, held, &made[side]);
		};
		auto& out = (*mix)[ear];
		// Both filters run, except that the idle one rests while a sound is settled.
		if (now.resting) {
			filter(now.side);
			for (uint32_t i = 0; i < kAudioBlock; ++i) out[i] += made[now.side][i];
			return;
		}
		filter(0);
		filter(1);
		if (now.fade == 0) {
			for (uint32_t i = 0; i < kAudioBlock; ++i) out[i] += made[now.side][i];
			return;
		}
		for (uint32_t i = 0; i < kAudioBlock; ++i) {
			const float second = now.mix + now.fade * static_cast<float>(i);
			out[i] += (1 - second) * made[0][i] + second * made[1][i];
		}
	}

	std::shared_ptr<const EarModel> ears_;
	State state_;
};

} // namespace

std::shared_ptr<const EarModel> MakeEarModel(const std::atomic<bool>& stops) {
	auto ears = std::make_shared<EarModel>();
	return ears->Make(stops) ? ears : nullptr;
}

std::unique_ptr<AudioPanner> MakeHrtfPanner(std::shared_ptr<const EarModel> ears) {
	return std::make_unique<HrtfPanner>(std::move(ears));
}

} // namespace null3d::host
