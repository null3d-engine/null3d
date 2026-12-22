#include "app_sound.h"

#include "audio_decode.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <exception>
#include <utility>

namespace null3d::host {

namespace {

/** The output's sample rate, which every decoded file is brought to. */
constexpr uint32_t kOutputRate = 48000;
static_assert(kOutputRate == kEarModelRate);

/** How long an output that did not start rests before the next try, in milliseconds. */
constexpr double kRetryMs = 1000;

/**
 * Cuts the samples at full scale, and silences one that is not a number. The limiter lets short peaks
 * over full scale through, as the browser's does. Chrome cuts them in the same way before the device
 * takes them, and each phone would treat them in its own way.
 */
void CutAtFullScale(float* samples, size_t count) {
	for (size_t i = 0; i < count; i++)
		samples[i] = std::isnan(samples[i]) ? 0.0f : std::clamp(samples[i], -1.0f, 1.0f);
}

} // namespace

bool AppSound::Open(std::string* error) {
	Close();
	{
		const std::lock_guard<std::mutex> lock(mixer_mutex_);
		mixer_ = AudioMixer::Create(kOutputRate, error);
		if (mixer_ == nullptr) return false;
		if (muted_) mixer_->SetMuted(true);
	}
	if (StartOutput(error)) return true;
	Close();
	return false;
}

void AppSound::Close() {
	// The audio thread reads the mixer, so the output ends first.
	platform_.StopAudio();
	{
		const std::lock_guard<std::mutex> lock(mixer_mutex_);
		mixer_.reset();
	}
	starts_ = false;
	hrtf_ = false;
	ears_stop_.store(true, std::memory_order_release);
	if (ear_maker_.joinable()) {
		ear_maker_.join();
		TakeEars();
	}
	ears_stop_.store(false, std::memory_order_release);
	if (!decoder_.joinable()) return;
	{
		const std::lock_guard<std::mutex> lock(decode_mutex_);
		decode_stops_.store(true, std::memory_order_release);
		decode_jobs_.clear();
	}
	decode_wake_.notify_all();
	decoder_.join();
	decode_stops_.store(false, std::memory_order_release);
}

bool AppSound::StartOutput(std::string* error) {
	platform_.StopAudio();
	idle_.store(false, std::memory_order_release);
	const AudioSpec spec{kOutputRate, 2};
	starts_ = platform_.StartAudio(
		spec,
		[this, channels = spec.channels](float* samples, size_t frames) {
			const bool runs = mixer_->Render(samples, frames);
			CutAtFullScale(samples, frames * channels);
			if (!runs) idle_.store(true, std::memory_order_release);
			return runs;
		},
		error);
	if (!starts_) retry_at_ms_ = platform_.NowMs() + kRetryMs;
	return starts_;
}

bool AppSound::UseTable(const SoundTableLayout& layout) {
	if (mixer_ == nullptr || !mixer_->UseTable(layout)) return false;
	frame_slot_ = layout.frame;
	last_frame_ = 0;
	return true;
}

void AppSound::UseHrtf(bool hrtf) {
	if (mixer_ == nullptr || std::exchange(hrtf_, hrtf) == hrtf) return;
	if (!hrtf || ears_ != nullptr) {
		mixer_->UseEars(hrtf ? ears_ : nullptr);
		return;
	}
	if (ear_maker_.joinable()) return;
	ear_maker_ = std::thread([this] {
		try {
			made_ears_ = MakeEarModel(ears_stop_);
		} catch (const std::exception&) {
			made_ears_ = nullptr;
		}
		ears_made_.store(true, std::memory_order_release);
	});
}

void AppSound::StopEarMaking() {
	ears_stop_.store(true, std::memory_order_release);
}

void AppSound::TakeEars() {
	if (!ears_made_.exchange(false, std::memory_order_acquire)) return;
	if (ear_maker_.joinable()) ear_maker_.join();
	ears_ = std::move(made_ears_);
	if (!hrtf_) return;
	if (ears_ != nullptr)
		mixer_->UseEars(ears_);
	else if (!ears_stop_.load(std::memory_order_acquire))
		platform_.LogFault(
			"null3D sound: the ear filters could not be made, so sounds pan by equal power");
}

bool AppSound::CopyTable(const float* table, size_t length) {
	TakeEars();
	if (mixer_ == nullptr || !mixer_->CopyTable(table, length)) return false;
	uint32_t frame = 0;
	std::memcpy(&frame, table + frame_slot_, sizeof(frame));
	const bool moved = std::exchange(last_frame_, frame) != frame;
	if (starts_ && !idle_.load(std::memory_order_acquire) && !platform_.AudioState().lost)
		return true;
	if (!moved || (!starts_ && platform_.NowMs() < retry_at_ms_)) return false;
	const bool first_failure = starts_;
	std::string error;
	if (StartOutput(&error)) return true;
	if (first_failure)
		platform_.LogFault("null3D sound: the audio output did not start again: " + error);
	return false;
}

void AppSound::SetMuted(bool muted) {
	const std::lock_guard<std::mutex> lock(mixer_mutex_);
	if (std::exchange(muted_, muted) != muted && mixer_ != nullptr) mixer_->SetMuted(muted);
}

SoundStats AppSound::TakeStats() {
	if (mixer_ == nullptr) return {};
	const AudioOutputState state = platform_.AudioState();
	return {
		mixer_->TakeLevel(),
		state.underruns,
		starts_ && !state.lost && !idle_.load(std::memory_order_acquire),
		hrtf_ && ears_ != nullptr,
	};
}

// --- The decode thread

void AppSound::Decode(std::vector<uint8_t> bytes, DecodeCallback done) {
	{
		const std::lock_guard<std::mutex> lock(decode_mutex_);
		decode_jobs_.push_back({std::move(bytes), std::move(done)});
	}
	if (!decoder_.joinable()) decoder_ = std::thread([this] { DecodeLoop(); });
	decode_wake_.notify_one();
}

void AppSound::DecodeLoop() {
	for (;;) {
		DecodeJob job;
		{
			std::unique_lock<std::mutex> lock(decode_mutex_);
			decode_wake_.wait(lock, [this] {
				return decode_stops_.load(std::memory_order_acquire) || !decode_jobs_.empty();
			});
			if (decode_stops_.load(std::memory_order_acquire)) return;
			job = std::move(decode_jobs_.front());
			decode_jobs_.pop_front();
		}
		AudioClip clip;
		std::string error;
		bool ok = false;
		try {
			ok = DecodeFile(job.bytes, &clip, &error);
		} catch (const std::exception& failure) {
			error = failure.what();
		}
		job.done(ok, std::move(clip), std::move(error));
	}
}

bool AppSound::DecodeFile(
	const std::vector<uint8_t>& bytes, AudioClip* clip, std::string* error) {
	if (bytes.size() > kMostAudioBytes) {
		*error = "the sound file is too large";
		return false;
	}
	DecodedAudio audio;
	// The platform may know a WAV file of a kind that the shared reader refuses.
	const bool decoded = DecodeWavAudio(bytes.data(), bytes.size(), &audio, error) ||
						 platform_.DecodeAudio(bytes, decode_stops_, &audio, error);
	return decoded && MakeAudioClip(audio, kOutputRate, clip, error);
}

} // namespace null3d::host
