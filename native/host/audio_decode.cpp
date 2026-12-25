#include "audio_decode.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <numbers>
#include <numeric>
#include <utility>

namespace null3d::host {

namespace {

/** The level below which a sample at a clip's end is silence, and the most samples to pass over. */
constexpr float kPaddingLevel = 1e-4f;
constexpr size_t kPaddingMost = 2048;

/** The delay of an MP3 decoder, in samples. */
constexpr size_t kMp3Delay = 529;
/** How far into an MP3 file, past its tags, its first frame may start, in bytes. */
constexpr size_t kMp3Search = 4096;

constexpr uint16_t kPcm = 1;
constexpr uint16_t kFloat = 3;
constexpr uint16_t kExtensible = 0xfffe;

uint16_t Read16(const uint8_t* at) {
	return static_cast<uint16_t>(at[0] | (at[1] << 8));
}

uint32_t Read32(const uint8_t* at) {
	return static_cast<uint32_t>(at[0]) | (static_cast<uint32_t>(at[1]) << 8) |
		   (static_cast<uint32_t>(at[2]) << 16) | (static_cast<uint32_t>(at[3]) << 24);
}

/** What a WAV file says of its samples. */
struct WavFormat {
	uint16_t encoding = 0;
	uint16_t channels = 0;
	uint32_t sample_rate = 0;
	uint16_t frame_bytes = 0;
	uint16_t bits = 0;
};

/** Reads one sample as a float in which full scale is 1. */
float ReadSample(const uint8_t* at, const WavFormat& format) {
	if (format.encoding == kFloat) {
		if (format.bits == 32) {
			float value;
			std::memcpy(&value, at, sizeof(value));
			return value;
		}
		double value;
		std::memcpy(&value, at, sizeof(value));
		return static_cast<float>(value);
	}
	switch (format.bits) {
	case 8:
		return static_cast<float>(at[0] - 128) / 128;
	case 16:
		return static_cast<float>(static_cast<int16_t>(Read16(at))) / 32768;
	case 24:
		// The three bytes fill the top of a 32-bit number, so its sign is theirs.
		return static_cast<float>(
				   static_cast<int32_t>((Read16(at) << 8) | (static_cast<uint32_t>(at[2]) << 24)) /
				   256) /
			   8388608;
	default:
		return static_cast<float>(static_cast<int32_t>(Read32(at)) / 2147483648.0);
	}
}

/** True when the second byte of an MP3 frame names MPEG 1, whose frames are twice as long. */
bool IsFirstMpeg(uint8_t byte) {
	return ((byte >> 3) & 3) == 3;
}

bool Fail(std::string* error, const char* message) {
	if (error != nullptr) *error = message;
	return false;
}

/** The samples on each side of a place that make one resampled sample. */
constexpr int kReach = 16;
constexpr int kTaps = 2 * kReach;
/** The share of the narrower rate's range that the resampler keeps clear of its edge. */
constexpr double kEdge = 0.9;

/**
 * The resampler's weights for every place between two source samples that a resampled sample falls
 * on. Two rates have a whole ratio, so the places repeat and the table is exact.
 */
std::vector<float> ResampleWeights(uint32_t places, double step) {
	const double cutoff = kEdge * std::min(1.0, 1 / step);
	std::vector<float> weights(static_cast<size_t>(places) * kTaps);
	for (uint32_t place = 0; place < places; ++place) {
		const double share = static_cast<double>(place) / places;
		for (int tap = 0; tap < kTaps; ++tap) {
			const double window_at = 2 * std::numbers::pi * (tap - share) / kTaps;
			const double window = 0.42 - 0.5 * std::cos(window_at) + 0.08 * std::cos(2 * window_at);
			const double away = std::numbers::pi * (tap - kReach - share);
			const double wave = away == 0 ? cutoff : std::sin(cutoff * away) / away;
			weights[static_cast<size_t>(place) * kTaps + tap] = static_cast<float>(window * wave);
		}
	}
	return weights;
}

/** How much of each channel of a frame one channel of a clip takes. */
using Share = std::array<float, 6>;

/**
 * The channels of a clip as shares of its file's channels. The browser mixes four and six channels
 * down for a stereo node by these shares, and takes the first two of any other count past two.
 */
std::vector<Share> ClipShares(uint32_t channels) {
	constexpr float kSide = std::numbers::sqrt2_v<float> / 2;
	if (channels == 1) return {{1}};
	if (channels == 4) return {{0.5f, 0, 0.5f, 0}, {0, 0.5f, 0, 0.5f}};
	if (channels == 6) return {{1, 0, kSide, 0, kSide, 0}, {0, 1, kSide, 0, 0, kSide}};
	return {{1, 0}, {0, 1}};
}

} // namespace

bool IsWavAudio(const uint8_t* bytes, size_t length) {
	return length >= 12 && std::memcmp(bytes, "RIFF", 4) == 0 &&
		   std::memcmp(bytes + 8, "WAVE", 4) == 0;
}

bool DecodeWavAudio(
	const uint8_t* bytes, size_t length, DecodedAudio* output, std::string* error) {
	if (bytes == nullptr || !IsWavAudio(bytes, length)) return Fail(error, "not a WAV file");
	WavFormat format;
	const uint8_t* data = nullptr;
	size_t data_length = 0;
	for (size_t at = 12; length - at >= 8;) {
		const uint8_t* id = bytes + at;
		const size_t size = Read32(id + 4);
		const uint8_t* body = id + 8;
		const size_t held = std::min(size, length - at - 8);
		if (std::memcmp(id, "fmt ", 4) == 0 && held >= 16) {
			format = {Read16(body), Read16(body + 2), Read32(body + 4), Read16(body + 12),
					  Read16(body + 14)};
			// The longer header names its encoding in the first bytes of its sub-format.
			if (format.encoding == kExtensible && held >= 26) format.encoding = Read16(body + 24);
		} else if (std::memcmp(id, "data", 4) == 0 && data == nullptr) {
			data = body;
			data_length = held;
		}
		const size_t step = held + (held & 1);
		if (step > length - at - 8) break;
		at += 8 + step;
	}
	if (format.sample_rate == 0 || data == nullptr)
		return Fail(error, "the WAV file lacks its format or its samples");
	if (format.channels == 0) return Fail(error, "the WAV file has no channels");
	const bool known = format.encoding == kPcm ? format.bits == 8 || format.bits == 16 ||
													 format.bits == 24 || format.bits == 32
											   : format.encoding == kFloat &&
													 (format.bits == 32 || format.bits == 64);
	const size_t sample_bytes = format.bits / 8;
	if (!known || format.frame_bytes < sample_bytes * format.channels)
		return Fail(error, "the WAV file's sample format is not supported");
	const size_t frames = data_length / format.frame_bytes;
	if (frames * format.channels > kMostAudioSamples)
		return Fail(error, "the sound file is too long");
	output->sample_rate = format.sample_rate;
	output->channels = format.channels;
	output->samples.resize(frames * format.channels);
	float* out = output->samples.data();
	for (size_t f = 0; f < frames; ++f)
		for (size_t c = 0; c < format.channels; ++c)
			*out++ = ReadSample(data + f * format.frame_bytes + c * sample_bytes, format);
	return true;
}

bool HasMp3Header(const uint8_t* bytes, size_t length) {
	const auto at = [&](size_t i) { return i < length ? bytes[i] : uint8_t{0}; };
	size_t frame = 0;
	// An ID3v2 tag comes first, with a size of four 7-bit bytes, and a footer when its flag says so.
	if (at(0) == 'I' && at(1) == 'D' && at(2) == '3') {
		const size_t size = (at(6) << 21) | (at(7) << 14) | (at(8) << 7) | at(9);
		frame = 10 + size + ((at(5) & 0x10) != 0 ? 10 : 0);
	}
	// A frame starts with eleven set bits.
	const size_t stop = frame + kMp3Search;
	while (frame < stop && !(at(frame) == 0xff && (at(frame + 1) & 0xe0) == 0xe0)) ++frame;
	if (frame == stop) return false;
	// The header's name follows the frame's side data, whose size the version and the channels set.
	const bool first_version = IsFirstMpeg(at(frame + 1));
	const bool mono = (at(frame + 3) >> 6) == 3;
	const size_t side = first_version ? (mono ? 17 : 32) : (mono ? 9 : 17);
	const size_t name = frame + 4 + side;
	return name + 4 <= length && (std::memcmp(bytes + name, "Xing", 4) == 0 ||
								  std::memcmp(bytes + name, "Info", 4) == 0);
}

std::vector<uint8_t> SilentMp3Frame(const std::vector<uint8_t>& frame) {
	constexpr size_t kHeader = 4;
	constexpr uint8_t kLayerThree = 1;
	if (frame.size() <= kHeader || frame[0] != 0xff || (frame[1] & 0xe0) != 0xe0 ||
		((frame[1] >> 1) & 3) != kLayerThree)
		return {};
	// Side data of zeros names no bytes of sound. The last bit says that no checksum follows.
	std::vector<uint8_t> silent(frame.size());
	std::copy_n(frame.begin(), kHeader, silent.begin());
	silent[1] |= 1;
	return silent;
}

void CutSilentMp3Frame(const std::vector<uint8_t>& silent, size_t frames, DecodedAudio* audio) {
	const size_t length = IsFirstMpeg(silent[1]) ? 1152 : 576;
	std::vector<float>& samples = audio->samples;
	const size_t lead = std::min(samples.size(), (length - kMp3Delay) * audio->channels);
	samples.erase(samples.begin(), samples.begin() + static_cast<ptrdiff_t>(lead));
	// A decoder may end with as much silence as it cut from the start.
	samples.resize(std::min(samples.size(), frames * length * audio->channels));
}

bool MakeAudioClip(
	const DecodedAudio& audio, uint32_t sample_rate, AudioClip* clip, std::string* error) {
	if (audio.channels == 0) return Fail(error, "the sound file has no channels");
	const size_t frames = audio.samples.size() / audio.channels;
	if (frames == 0 || audio.sample_rate == 0 || sample_rate == 0)
		return Fail(error, "the sound file holds no samples");
	const uint32_t common = std::gcd(audio.sample_rate, sample_rate);
	const uint32_t places = sample_rate / common;
	const uint32_t step = audio.sample_rate / common;
	const bool same = places == step;
	const double length = static_cast<double>(frames) * places / step;
	const std::vector<Share> shares = ClipShares(audio.channels);
	if (length * static_cast<double>(shares.size()) > static_cast<double>(kMostAudioSamples))
		return Fail(error, "the sound file is too long");
	const size_t out_frames = std::max<size_t>(static_cast<size_t>(length), 1);
	clip->sample_rate = sample_rate;
	clip->channels.assign(shares.size(), {});
	const std::vector<float> weights =
		same ? std::vector<float>{} : ResampleWeights(places, static_cast<double>(step) / places);
	// One channel's samples in a row, with silence past each end for the resampler's reach.
	std::vector<float> row(frames + 2 * kTaps);
	const size_t shared = std::min<size_t>(audio.channels, Share{}.size());
	for (size_t c = 0; c < shares.size(); ++c) {
		for (size_t f = 0; f < frames; ++f) {
			const float* from = audio.samples.data() + f * audio.channels;
			row[kTaps + f] =
				std::inner_product(from, from + shared, shares[c].begin(), 0.0f);
		}
		std::vector<float>& out = clip->channels[c];
		if (same) {
			out.assign(row.begin() + kTaps, row.begin() + kTaps + static_cast<ptrdiff_t>(frames));
			continue;
		}
		out.resize(out_frames);
		size_t at = 0;
		uint32_t place = 0;
		for (float& sample : out) {
			const float* from = row.data() + kTaps - kReach + at;
			const float* weight = weights.data() + static_cast<size_t>(place) * kTaps;
			float sum = 0;
			for (int tap = 0; tap < kTaps; ++tap) sum += from[tap] * weight[tap];
			sample = sum;
			place += step;
			at += place / places;
			place %= places;
		}
	}
	return true;
}

AudioBounds AudioBoundsOf(const AudioClip& clip) {
	const size_t length = clip.frames();
	if (length == 0 || clip.sample_rate == 0) return {};
	const auto silent = [&](size_t frame) {
		return std::none_of(clip.channels.begin(), clip.channels.end(), [&](const auto& samples) {
			return std::abs(samples[frame]) > kPaddingLevel;
		});
	};
	size_t first = 0;
	while (first < std::min(kPaddingMost, length - 1) && silent(first)) ++first;
	size_t last = length - 1;
	const size_t stop = std::max(first, last > kPaddingMost ? last - kPaddingMost : 0);
	while (last > stop && silent(last)) --last;
	return {
		static_cast<double>(first) / clip.sample_rate,
		static_cast<double>(last + 1) / clip.sample_rate,
	};
}

} // namespace null3d::host
