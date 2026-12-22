#include "audio_mixer.h"

#include "sound_api.h"

#include <algorithm>
#include <cmath>
#include <type_traits>
#include <utility>

namespace null3d::host {

namespace {

/** The values that the add-on's Rust code gives a voice besides its gain, and their order. */
constexpr uint32_t kVoiceValues = 5;
enum VoiceValue : uint32_t { kX, kY, kZ, kRate, kCutoff };

/** The Rust code's report that the sketch's frames have stopped. */
constexpr uint32_t kStopped = 1;

/** How fast every sound fades as the app mutes or unmutes them, as a time constant in seconds. */
constexpr double kMuteTime = 0.05;
/** How near its end that fade counts as over. */
constexpr float kMuteEnd = 4.54e-5f;

/** The level under which a frame counts as silent, 60 decibels under full scale. */
constexpr float kSilentLevel = 1e-3f;

/**
 * How much louder a voice must be than one with ear filters to take them: 3 decibels. Two voices that
 * are about as loud as each other therefore do not take them in turns.
 */
constexpr float kLouder = 1.41f;
/**
 * The samples in which a voice moves from one way of panning to the other. The two ways do not add up
 * to a steady level, above all for noise and high tones, so the change is short.
 */
constexpr uint32_t kEarBlend = 384;
static_assert(kEarBlend % kAudioBlock == 0, "a change ends with a block");

/** The share of the ear filters at each sample of that change, which starts and ends softly. */
constexpr auto kEarShares = [] {
	std::array<float, kEarBlend + 1> shares{};
	for (size_t i = 0; i < shares.size(); ++i) {
		const float at = static_cast<float>(i) / kEarBlend;
		shares[i] = at * at * (3 - 2 * at);
	}
	return shares;
}();
/** The blocks before the ear filters give their first samples. */
constexpr uint32_t kEarWait = (kEarDelay + kAudioBlock - 1) / kAudioBlock;

/** The changes that the JavaScript thread may leave at once before the list's room grows. */
constexpr size_t kChangesRoom = 256;

std::atomic<bool> mixer_lives{false};

} // namespace

std::unique_ptr<AudioMixer> AudioMixer::Create(uint32_t sample_rate, std::string* error) {
	if (sample_rate == 0 || mixer_lives.exchange(true, std::memory_order_acq_rel)) {
		if (error != nullptr)
			*error = sample_rate == 0 ? "the sound needs a sample rate"
									  : "the app already has a sound mixer";
		return nullptr;
	}
	return std::unique_ptr<AudioMixer>(new AudioMixer(sample_rate));
}

AudioMixer::AudioMixer(uint32_t sample_rate)
	: sample_rate_(sample_rate), limiter_(static_cast<float>(sample_rate)) {
	changes_.reserve(kChangesRoom);
	taken_.reserve(kChangesRoom);
	master_step_ = static_cast<float>(1 - std::exp(-1 / (sample_rate * kMuteTime)));
	voice_frames_ = n3d_sound_max_frames();
	n3d_sound_setup(kSoundVoices, static_cast<float>(sample_rate));
}

AudioMixer::~AudioMixer() {
	mixer_lives.store(false, std::memory_order_release);
}

// --- The JavaScript thread

void AudioMixer::Push(Command command) {
	const std::lock_guard<std::mutex> lock(changes_mutex_);
	changes_.push_back(std::move(command));
}

uint32_t AudioMixer::AddClip(AudioClip clip) {
	clips_.push_back(std::make_unique<const AudioClip>(std::move(clip)));
	return static_cast<uint32_t>(clips_.size());
}

const AudioClip* AudioMixer::Clip(uint32_t number) const {
	if (number == 0 || number > clips_.size()) return nullptr;
	const AudioClip* clip = clips_[number - 1].get();
	return clip->frames() == 0 ? nullptr : clip;
}

bool AudioMixer::UseTable(const SoundTableLayout& layout) {
	// Every block of the table must lie inside it, since the Rust code reads each one unasked.
	const uint64_t length = layout.length;
	const uint64_t capacity = layout.capacity;
	const bool fits =
		capacity > 0 && length <= n3d_sound_max_table() && layout.frame < length &&
		layout.volume < length && layout.listener_at + uint64_t{3} <= length &&
		layout.listener_turn + uint64_t{4} <= length && layout.places + 3 * capacity <= length &&
		layout.levels + capacity <= length && layout.rates + capacity <= length &&
		layout.tones + capacity <= length;
	if (!fits) return false;
	const std::lock_guard<std::mutex> lock(changes_mutex_);
	table_length_ = layout.length;
	// The audio thread copies out of this buffer and never sizes it.
	table_copy_.assign(length, 0);
	table_changed_ = false;
	changes_.push_back(UseTableCommand{layout});
	return true;
}

bool AudioMixer::CopyTable(const float* table, size_t length) {
	if (table == nullptr || length == 0 || length != table_length_) return false;
	const std::lock_guard<std::mutex> lock(changes_mutex_);
	std::copy_n(table, length, table_copy_.begin());
	table_changed_ = true;
	return true;
}

void AudioMixer::AddSound(const SoundSpec& sound) {
	SoundSpec checked = sound;
	checked.voice_count = std::min(checked.voice_count, kSoundVoices);
	// The Rust code passes over a voice of -1, as it does over one that the mixer does not have.
	for (int32_t& voice : checked.voices)
		if (voice < 0 || static_cast<uint32_t>(voice) >= kSoundVoices) voice = -1;
	Push(checked);
}

void AudioMixer::RemoveSound(int32_t id) {
	Push(RemoveCommand{id});
}

void AudioMixer::FreeVoice(uint32_t voice) {
	if (voice < kSoundVoices) Push(FreeCommand{voice});
}

bool AudioMixer::StartLoop(
	uint32_t voice, uint32_t clip, double start, double end, double offset) {
	const AudioClip* found = Clip(clip);
	if (voice >= kSoundVoices || found == nullptr) return false;
	Push(LoopCommand{voice, found, start, end, offset});
	return true;
}

bool AudioMixer::StartShot(uint32_t voice, uint32_t clip, double start, double end, double delay) {
	const AudioClip* found = Clip(clip);
	if (voice >= kSoundVoices || found == nullptr) return false;
	// Zero stands for no play, so a count that runs over passes it.
	if (++started_[voice] == 0) ++started_[voice];
	Push(ShotCommand{voice, found, start, end, std::max(delay, 0.0), started_[voice]});
	return true;
}

bool AudioMixer::FadeShot(uint32_t voice) {
	if (voice >= kSoundVoices || started_[voice] == 0) return false;
	if (ended_[voice].load(std::memory_order_acquire) == started_[voice]) return false;
	Push(FadeCommand{voice});
	return true;
}

void AudioMixer::SetMuted(bool muted) {
	Push(MuteCommand{muted});
}

void AudioMixer::UseEars(std::shared_ptr<const EarModel> ears) {
	if (ears != nullptr && hrtf_panners_.empty())
		for (uint32_t v = 0; v < kEarVoices; ++v) hrtf_panners_.push_back(MakeHrtfPanner(ears));
	Push(PanningCommand{ears != nullptr});
}

SoundLevel AudioMixer::TakeLevel() {
	return {
		level_frames_.exchange(0, std::memory_order_relaxed),
		level_silent_frames_.exchange(0, std::memory_order_relaxed),
		level_peak_.exchange(0, std::memory_order_relaxed),
	};
}

// --- The audio thread

void AudioMixer::TakeChanges() {
	std::unique_lock<std::mutex> lock(changes_mutex_, std::try_to_lock);
	if (!lock.owns_lock()) return;
	taken_.swap(changes_);
	for (const Command& command : taken_)
		if (const auto* use = std::get_if<UseTableCommand>(&command)) Apply(*use);
	if (table_changed_ && table_ != nullptr) {
		// The table arrives with the changes that the sketch made beside it, so a shot that starts
		// now finds the values that the sketch wrote for it.
		std::copy(table_copy_.begin(), table_copy_.end(), table_);
		table_changed_ = false;
		table_ready_ = true;
	}
	lock.unlock();
	for (const Command& command : taken_) {
		std::visit(
			[this](const auto& change) {
				if constexpr (!std::is_same_v<std::decay_t<decltype(change)>, UseTableCommand>)
					Apply(change);
			},
			command);
	}
	taken_.clear();
}

void AudioMixer::Apply(const UseTableCommand& command) {
	const SoundTableLayout& at = command.layout;
	table_ = n3d_sound_table(
		at.capacity, at.frame, at.volume, at.listener_at, at.listener_turn, at.places, at.levels,
		at.rates, at.tones);
	table_ready_ = false;
}

void AudioMixer::Apply(const SoundSpec& sound) {
	std::copy(sound.voices.begin(), sound.voices.end(), n3d_sound_scratch());
	n3d_sound_add(
		sound.id, sound.kind, sound.first, sound.count, sound.positional ? 1 : 0,
		sound.near_distance, sound.far_distance, sound.muffle ? 1 : 0, sound.voice_count);
	for (uint32_t k = 0; k < sound.voice_count; ++k) {
		if (sound.voices[k] < 0) continue;
		const uint32_t index = static_cast<uint32_t>(sound.voices[k]);
		StopVoice(index);
		voices_[index].held = true;
		voices_[index].positional = sound.positional;
	}
}

void AudioMixer::Apply(const RemoveCommand& command) {
	n3d_sound_remove(command.id);
}

void AudioMixer::Apply(const FreeCommand& command) {
	StopVoice(command.voice);
}

void AudioMixer::Apply(const LoopCommand& command) {
	voices_[command.voice].source.StartLoop(
		command.clip, command.start, command.end, command.offset);
	n3d_sound_ready(command.voice);
}

void AudioMixer::Apply(const ShotCommand& command) {
	Voice& voice = voices_[command.voice];
	EndShot(command.voice);
	const uint64_t wait = static_cast<uint64_t>(std::llround(command.delay * sample_rate_));
	voice.source.StartOnce(
		command.clip, command.start, command.end - command.start, frame_ + wait);
	voice.play = command.play;
	n3d_sound_shot(command.voice);
}

void AudioMixer::Apply(const FadeCommand& command) {
	voices_[command.voice].source.FadeOut(frame_, sample_rate_);
}

void AudioMixer::Apply(const MuteCommand& command) {
	master_target_ = command.muted ? 0 : 1;
	// An app that starts muted hears nothing of its first sounds.
	if (frame_ == 0) master_ = master_target_;
}

void AudioMixer::Apply(const PanningCommand& command) {
	if (std::exchange(hrtf_, command.hrtf) == command.hrtf) return;
	// Every voice starts anew in the other way of panning, as in the browser.
	for (Voice& voice : voices_) {
		voice.ears = nullptr;
		voice.pans = false;
		voice.past = {};
	}
}

void AudioMixer::StopVoice(uint32_t index) {
	Voice& voice = voices_[index];
	voice.source.Stop();
	voice.filter.Reset();
	voice.filter_tail = voice.panner_tail = {};
	voice.ears = nullptr;
	voice.past = {};
	voice.held = voice.pans = false;
	EndShot(index);
}

void AudioMixer::EndShot(uint32_t index) {
	Voice& voice = voices_[index];
	if (voice.play == 0) return;
	ended_[index].store(voice.play, std::memory_order_release);
	voice.play = 0;
}

void AudioMixer::PlanVoice(uint32_t index) {
	Voice& voice = voices_[index];
	voice.panned = voice.pans;
	voice.plays = voice.held && voice.source.active();
	voice.filters = voice.held &&
		voice.filter_tail.Works(
			voice.plays && !voice.source.waits(frame_), frame_, voice.filter.tail());
	// A panner at rest keeps the place of the voice's last sound until the next one starts.
	const uint32_t tail = voice.ears != nullptr ? voice.ears->tail()
						  : hrtf_			? kEarDelay
											: 0;
	voice.pans = voice.held && voice.positional &&
		voice.panner_tail.Works(voice.filters, frame_, tail);
	voice.loudness = n3d_sound_gains()[index * voice_frames_ + kAudioBlock - 1];
}

AudioPanner* AudioMixer::FreeEars(bool sounds) {
	for (const auto& ears : hrtf_panners_) {
		const auto user = std::find_if(voices_.begin(), voices_.end(), [&](const Voice& voice) {
			return voice.ears == ears.get();
		});
		if (user == voices_.end()) return ears.get();
		// A voice that rests keeps its ear filters only until a voice that sounds needs them.
		if (!sounds || user->pans) continue;
		user->ears = nullptr;
		return ears.get();
	}
	return nullptr;
}

void AudioMixer::GiveEars() {
	std::array<Voice*, kSoundVoices> waiting;
	size_t waits = 0;
	size_t leaving = 0;
	for (Voice& voice : voices_) {
		if (voice.ears != nullptr && voice.gives_up) {
			if (voice.pans && voice.ear_blend > 0) ++leaving;
			else voice.ears = nullptr;
		}
		if (voice.pans && voice.ears == nullptr) waiting[waits++] = &voice;
	}
	// Voices that are as loud as each other keep their order.
	std::sort(waiting.begin(), waiting.begin() + waits, [](const Voice* a, const Voice* b) {
		return a->loudness != b->loudness ? a->loudness > b->loudness : a < b;
	});
	size_t given = 0;
	for (; given < waits; ++given) {
		Voice& voice = *waiting[given];
		AudioPanner* ears = FreeEars(voice.loudness > 0);
		if (ears == nullptr) break;
		ears->Reset();
		voice.ears = ears;
		voice.gives_up = false;
		// A voice that already sounds fades over, once the ear filters have their first sound.
		voice.ear_blend = voice.panned ? 0 : kEarBlend;
		voice.ear_wait = voice.panned ? kEarWait : 0;
	}
	// The voices that give up their ear filters already make room for the first ones that wait.
	for (size_t w = given + leaving; w < waits; ++w) {
		Voice* quietest = nullptr;
		for (Voice& voice : voices_)
			if (voice.ears != nullptr && !voice.gives_up &&
				(quietest == nullptr || voice.loudness < quietest->loudness))
				quietest = &voice;
		if (quietest == nullptr || waiting[w]->loudness <= kLouder * quietest->loudness) return;
		quietest->gives_up = true;
	}
}

void AudioMixer::Pan(
	Voice* voice, const AudioPlace& place, const AudioBlock& block, AudioBlock* mix) {
	const uint32_t channels = voice->channels;
	if (!hrtf_) {
		plain_panner_->Add(place, channels, block, mix);
		return;
	}
	AudioBlock late{};
	for (uint32_t c = 0; c < channels; ++c) {
		auto& past = voice->past[c];
		static_assert(std::tuple_size_v<std::decay_t<decltype(past)>> % kAudioBlock == 0);
		std::copy(block[c].begin(), block[c].end(), past.begin() + voice->past_at);
		for (uint32_t i = 0; i < kAudioBlock; ++i)
			late[c][i] = past[(voice->past_at + past.size() - kEarDelay + i) % past.size()];
	}
	voice->past_at = (voice->past_at + kAudioBlock) % voice->past[0].size();
	if (voice->ears == nullptr) {
		plain_panner_->Add(place, channels, late, mix);
		return;
	}
	if (voice->ear_blend == kEarBlend && !voice->gives_up) {
		voice->ears->Add(place, channels, block, mix);
		return;
	}
	AudioBlock plain{};
	AudioBlock ears{};
	plain_panner_->Add(place, channels, late, &plain);
	voice->ears->Add(place, channels, block, &ears);
	int32_t step = 0;
	if (voice->gives_up) step = voice->ear_blend > 0 ? -1 : 0;
	else if (voice->ear_wait > 0) --voice->ear_wait;
	else step = 1;
	for (size_t ear = 0; ear < 2; ++ear) {
		const float* share = kEarShares.data() + voice->ear_blend;
		for (uint32_t i = 0; i < kAudioBlock; ++i, share += step)
			(*mix)[ear][i] += std::lerp(plain[ear][i], ears[ear][i], *share);
	}
	voice->ear_blend += step * static_cast<int32_t>(kAudioBlock);
}

void AudioMixer::RenderVoice(uint32_t index, AudioBlock* mix) {
	Voice& voice = voices_[index];
	if (!voice.plays && !voice.filters && !voice.pans) return;
	const float* values = n3d_sound_columns() + index * kVoiceValues * voice_frames_;
	const auto value = [values, this](VoiceValue which) { return values[which * voice_frames_]; };
	if (voice.plays) voice.channels = voice.source.channels();
	const uint32_t channels = voice.channels;
	AudioBlock block;
	voice.source.Render(value(kRate), frame_, &block);
	if (voice.plays && !voice.source.active()) EndShot(index);
	if (voice.filters) {
		voice.filter.Process(value(kCutoff), sample_rate_, channels, &block);
		const float* gains = n3d_sound_gains() + index * voice_frames_;
		for (uint32_t c = 0; c < channels; ++c)
			for (uint32_t i = 0; i < kAudioBlock; ++i) block[c][i] *= gains[i];
	}
	if (voice.positional) {
		if (voice.pans) Pan(&voice, {value(kX), value(kY), value(kZ)}, block, mix);
		return;
	}
	const auto& right = block[channels == 1 ? 0 : 1];
	for (uint32_t i = 0; i < kAudioBlock; ++i) {
		(*mix)[0][i] += block[0][i];
		(*mix)[1][i] += right[i];
	}
}

void AudioMixer::RenderBlock() {
	TakeChanges();
	AudioBlock mix{};
	// Before the first copy of a table the Rust code has nothing to read, and no voice sounds.
	if (table_ready_) {
		if ((n3d_sound_render(kAudioBlock) & kStopped) != 0) stopped_ = true;
		for (uint32_t v = 0; v < kSoundVoices; ++v) PlanVoice(v);
		if (hrtf_) GiveEars();
		for (uint32_t v = 0; v < kSoundVoices; ++v) RenderVoice(v, &mix);
	}
	for (uint32_t i = 0; i < kAudioBlock; ++i) {
		mix[0][i] *= master_;
		mix[1][i] *= master_;
		master_ += (master_target_ - master_) * master_step_;
	}
	if (std::abs(master_target_ - master_) < kMuteEnd) master_ = master_target_;
	limiter_.Process(&mix);
	Measure(mix);
	block_ = mix;
	block_read_ = 0;
	frame_ += kAudioBlock;
}

void AudioMixer::Measure(const AudioBlock& block) {
	float peak = 0;
	uint32_t silent = 0;
	for (uint32_t i = 0; i < kAudioBlock; ++i) {
		const float level = std::max(std::abs(block[0][i]), std::abs(block[1][i]));
		if (level < kSilentLevel) ++silent;
		peak = std::max(peak, level);
	}
	level_frames_.fetch_add(kAudioBlock, std::memory_order_relaxed);
	level_silent_frames_.fetch_add(silent, std::memory_order_relaxed);
	float highest = level_peak_.load(std::memory_order_relaxed);
	while (peak > highest &&
		   !level_peak_.compare_exchange_weak(highest, peak, std::memory_order_relaxed)) {
	}
}

bool AudioMixer::Render(float* samples, size_t frames) {
	for (size_t done = 0; done < frames;) {
		if (block_read_ == kAudioBlock) RenderBlock();
		const size_t take = std::min<size_t>(kAudioBlock - block_read_, frames - done);
		for (size_t i = 0; i < take; ++i) {
			samples[2 * (done + i)] = block_[0][block_read_ + i];
			samples[2 * (done + i) + 1] = block_[1][block_read_ + i];
		}
		block_read_ += static_cast<uint32_t>(take);
		done += take;
	}
	return !std::exchange(stopped_, false);
}

} // namespace null3d::host
