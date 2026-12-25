// The native sound mixer behind C functions, so a test program drives it from JavaScript with no
// device: the test makes the changes that the native page half of the sound add-on makes, and asks
// for the samples that a platform's audio callback would take. tests/native/sound.ts builds it.

#include "audio_decode.h"
#include "audio_mixer.h"
#include "hrtf_panner.h"

#include <algorithm>
#include <atomic>
#include <memory>
#include <string>
#include <utility>

using namespace null3d::host;

namespace {

std::unique_ptr<AudioMixer> mixer;
std::string problem;

/** The ear filters, made once. */
const std::shared_ptr<const EarModel>& Ears() {
	static const std::atomic<bool> never{false};
	static const std::shared_ptr<const EarModel> ears = MakeEarModel(never);
	return ears;
}

} // namespace

extern "C" {

/** Why the last call that can fail did. */
const char* sound_test_error() {
	return problem.c_str();
}

bool sound_test_start(uint32_t sample_rate) {
	mixer.reset();
	mixer = AudioMixer::Create(sample_rate, &problem);
	return mixer != nullptr;
}

/** Asks for a second mixer while the first one lives, which must be refused. */
bool sound_test_second_mixer() {
	return AudioMixer::Create(48000, &problem) != nullptr;
}

void sound_test_stop() {
	mixer.reset();
}

/**
 * Decodes a WAV file into a clip. Writes its frames, channels and rate, then the bounds of its
 * sound in seconds, to `facts`. Returns the clip's number, or 0 for a file that is refused.
 */
uint32_t sound_test_clip(const uint8_t* bytes, size_t length, double* facts) {
	DecodedAudio audio;
	AudioClip clip;
	if (!DecodeWavAudio(bytes, length, &audio, &problem) ||
		!MakeAudioClip(audio, mixer->sample_rate(), &clip, &problem))
		return 0;
	const AudioBounds bounds = AudioBoundsOf(clip);
	facts[0] = static_cast<double>(clip.frames());
	facts[1] = static_cast<double>(clip.channels.size());
	facts[2] = clip.sample_rate;
	facts[3] = bounds.start;
	facts[4] = bounds.end;
	return mixer->AddClip(std::move(clip));
}

bool sound_test_mp3_header(const uint8_t* bytes, size_t length) {
	return HasMp3Header(bytes, length);
}

/** Writes the silent frame for an MP3 frame, and returns its length or 0 for another format. */
size_t sound_test_silent_frame(const uint8_t* frame, size_t length, uint8_t* out) {
	const std::vector<uint8_t> silent = SilentMp3Frame({frame, frame + length});
	std::copy(silent.begin(), silent.end(), out);
	return silent.size();
}

/** Cuts a silent frame from the start of `count` samples in place, and returns how many are left. */
size_t sound_test_cut_frame(
	const uint8_t* silent, size_t length, size_t frames, uint32_t channels, float* samples,
	size_t count) {
	DecodedAudio audio{48000, channels, {samples, samples + count}};
	CutSilentMp3Frame({silent, silent + length}, frames, &audio);
	std::copy(audio.samples.begin(), audio.samples.end(), samples);
	return audio.samples.size();
}

/** Decodes a WAV file at `sample_rate` and copies one channel's samples to `out`. */
size_t sound_test_decode(
	const uint8_t* bytes, size_t length, uint32_t sample_rate, uint32_t channel, float* out,
	size_t room) {
	DecodedAudio audio;
	AudioClip clip;
	if (!DecodeWavAudio(bytes, length, &audio, &problem) ||
		!MakeAudioClip(audio, sample_rate, &clip, &problem) || channel >= clip.channels.size())
		return 0;
	const size_t frames = std::min(room, clip.frames());
	std::copy_n(clip.channels[channel].begin(), frames, out);
	return clip.frames();
}

/** Pans a block of steady levels from a place, and writes what each ear gets. */
void sound_test_pan(const float* place, const float* levels, uint32_t channels, float* ears) {
	AudioBlock block{};
	for (uint32_t c = 0; c < channels; ++c) block[c].fill(levels[c]);
	AudioBlock mix{};
	MakeEqualPowerPanner()->Add({place[0], place[1], place[2]}, channels, block, &mix);
	ears[0] = mix[0].back();
	ears[1] = mix[1].back();
}

/**
 * Filters a click from a place as each ear hears it, and writes `blocks` blocks of the left ear and
 * then of the right one.
 */
void sound_test_ears(const float* place, float* heard, uint32_t blocks) {
	const std::unique_ptr<AudioPanner> panner = MakeHrtfPanner(Ears());
	for (uint32_t b = 0; b < blocks; ++b) {
		AudioBlock block{};
		if (b == 0) block[0][0] = 1;
		AudioBlock mix{};
		panner->Add({place[0], place[1], place[2]}, 1, block, &mix);
		for (uint32_t ear = 0; ear < 2; ++ear)
			std::copy(
				mix[ear].begin(), mix[ear].end(), heard + (ear * blocks + b) * size_t{kAudioBlock});
	}
}

/** Pans the mixer's sounds by the ear filters, or by equal power. */
void sound_test_panning(bool hrtf) {
	mixer->UseEars(hrtf ? Ears() : nullptr);
}

/** Takes a table's layout as ten whole numbers, in the order of the add-on's layout. */
bool sound_test_table(const uint32_t* at) {
	return mixer->UseTable(
		{at[0], at[1], at[2], at[3], at[4], at[5], at[6], at[7], at[8], at[9]});
}

bool sound_test_copy(const float* table, size_t length) {
	return mixer->CopyTable(table, length);
}

void sound_test_add(
	int32_t id, uint32_t kind, uint32_t first, uint32_t count, bool positional, float near,
	float far, bool muffle, const int32_t* voices, uint32_t voice_count) {
	SoundSpec sound{id, kind, first, count, positional, near, far, muffle, voice_count, {}};
	std::copy_n(voices, std::min(voice_count, kSoundVoices), sound.voices.begin());
	mixer->AddSound(sound);
}

void sound_test_remove(int32_t id) {
	mixer->RemoveSound(id);
}

void sound_test_free(uint32_t voice) {
	mixer->FreeVoice(voice);
}

bool sound_test_loop(uint32_t voice, uint32_t clip, double start, double end, double offset) {
	return mixer->StartLoop(voice, clip, start, end, offset);
}

bool sound_test_shot(uint32_t voice, uint32_t clip, double start, double end, double delay) {
	return mixer->StartShot(voice, clip, start, end, delay);
}

bool sound_test_fade(uint32_t voice) {
	return mixer->FadeShot(voice);
}

void sound_test_mute(bool muted) {
	mixer->SetMuted(muted);
}

bool sound_test_render(float* samples, size_t frames) {
	return mixer->Render(samples, frames);
}

/** Writes the frames, the silent frames and the peak since the last reading. */
void sound_test_level(double* out) {
	const SoundLevel level = mixer->TakeLevel();
	out[0] = static_cast<double>(level.frames);
	out[1] = static_cast<double>(level.silent_frames);
	out[2] = level.peak;
}

} // extern "C"
