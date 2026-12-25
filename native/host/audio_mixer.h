#pragma once

#include "audio_nodes.h"
#include "hrtf_panner.h"
#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <variant>
#include <vector>

namespace null3d::host {

/** Where each block of values lies in the sketch's sound table, in floats. */
struct SoundTableLayout {
	uint32_t capacity = 0;
	uint32_t frame = 0;
	uint32_t volume = 0;
	uint32_t listener_at = 0;
	uint32_t listener_turn = 0;
	uint32_t places = 0;
	uint32_t levels = 0;
	uint32_t rates = 0;
	uint32_t tones = 0;
	uint32_t length = 0;
};

/** The voices that one app plays at once. */
inline constexpr uint32_t kSoundVoices = 32;

/**
 * The voices that go through the ear filters at once, the loudest ones. All voices at once would cost
 * a cheap phone too much of a processor, so the others pan by equal power.
 */
inline constexpr uint32_t kEarVoices = 16;

/**
 * The samples after which a sound comes out of the ear filters at the ear that hears it best. The
 * filters work on half of a transform at a time, and the way to the nearer ear takes 35 to 50 samples.
 */
inline constexpr uint32_t kEarDelay = 296;

/** One sound of the sketch, with the numbers that the sound add-on's Rust code takes. */
struct SoundSpec {
	int32_t id = 0;
	/** 0 for a loop, 1 for a group of emitters that share voices, and 2 for a shot. */
	uint32_t kind = 0;
	uint32_t first = 0;
	uint32_t count = 0;
	bool positional = false;
	float near_distance = 0;
	float far_distance = 0;
	bool muffle = false;
	uint32_t voice_count = 0;
	std::array<int32_t, kSoundVoices> voices{};
};

/** What the mixer has played since the last reading. */
struct SoundLevel {
	uint64_t frames = 0;
	/** The frames that were too quiet to hear, at 60 decibels under full scale or less. */
	uint64_t silent_frames = 0;
	/** The largest sample, which may be over full scale before the output cuts it. */
	float peak = 0;
};

/**
 * Mixes the sound add-on's voices on the platform's audio thread. It does what the add-on's page and
 * worklet do with the browser's audio nodes: in each block, the add-on's Rust code gives each voice
 * its gain, place, rate and cutoff from the sketch's table, and the mixer plays, filters, pans, sums
 * and limits the voices.
 *
 * The JavaScript thread calls every method but `Render`, which the audio thread calls. `Render` waits
 * for no lock, and allocates and frees nothing: a block that finds the JavaScript thread writing
 * takes its changes in the next block.
 *
 * The add-on's Rust code keeps one state for the whole process, so one mixer may live at a time, and
 * its owner stops the platform's output before it lets the mixer go.
 */
class AudioMixer {
public:
	/** Makes the app's mixer, or returns null and sets `error` while another one lives. */
	static std::unique_ptr<AudioMixer> Create(uint32_t sample_rate, std::string* error);
	~AudioMixer();
	AudioMixer(const AudioMixer&) = delete;
	AudioMixer& operator=(const AudioMixer&) = delete;

	uint32_t sample_rate() const { return sample_rate_; }

	/** Keeps a sound at the mixer's rate for the mixer's life and returns its number, from 1. */
	uint32_t AddClip(AudioClip clip);

	/** Takes the layout of a new table. The mixer is silent until the table's first copy. */
	bool UseTable(const SoundTableLayout& layout);
	/** Copies the sketch's table, which later blocks read. Returns false for another length. */
	bool CopyTable(const float* table, size_t length);

	void AddSound(const SoundSpec& sound);
	/** Fades a sound out. Its voices play on until another sound takes them or `FreeVoice`. */
	void RemoveSound(int32_t id);
	/** Stops a voice at once, whose sound has faded out. */
	void FreeVoice(uint32_t voice);

	/** Loops a clip on a voice between two times in it, from `offset` seconds, and fades it in. */
	bool StartLoop(uint32_t voice, uint32_t clip, double start, double end, double offset);
	/** Plays a clip once on a voice, from `start` to `end` seconds in it, after `delay` seconds. */
	bool StartShot(uint32_t voice, uint32_t clip, double start, double end, double delay);
	/** Fades a voice's shot out quickly. Returns false when none plays there. */
	bool FadeShot(uint32_t voice);

	/**
	 * Pans each sound from a place through the filters of `ears`, or by equal power where that is null.
	 * Every call with filters brings the same ones.
	 */
	void UseEars(std::shared_ptr<const EarModel> ears);

	/** Fades every sound out, or back in. Before the first block it takes effect at once. */
	void SetMuted(bool muted);

	/**
	 * Fills `frames` stereo samples as interleaved floats. Returns false in the call where every
	 * voice has faded out because the sketch's frames stopped, so the platform can stop its output.
	 */
	bool Render(float* samples, size_t frames);

	/** What the mixer has played since the last call. */
	SoundLevel TakeLevel();

private:
	struct UseTableCommand {
		SoundTableLayout layout;
	};
	struct RemoveCommand {
		int32_t id;
	};
	struct FreeCommand {
		uint32_t voice;
	};
	struct LoopCommand {
		uint32_t voice;
		const AudioClip* clip;
		double start, end, offset;
	};
	struct ShotCommand {
		uint32_t voice;
		const AudioClip* clip;
		double start, end, delay;
		uint32_t play;
	};
	struct FadeCommand {
		uint32_t voice;
	};
	struct MuteCommand {
		bool muted;
	};
	struct PanningCommand {
		bool hrtf;
	};
	using Command = std::variant<
		UseTableCommand, SoundSpec, RemoveCommand, FreeCommand, LoopCommand, ShotCommand,
		FadeCommand, MuteCommand, PanningCommand>;

	struct Voice {
		/** True while a sound holds the voice. */
		bool held = false;
		bool positional = false;
		/** The channels of the voice's last clip, whose end may still sound in the filter. */
		uint32_t channels = 1;
		/** The number of the shot that plays, or 0. */
		uint32_t play = 0;
		ClipSource source;
		LowPass filter;
		Tail filter_tail;
		Tail panner_tail;
		/** What works in this block, and whether the panner worked in the one before. */
		bool plays = false;
		bool filters = false;
		bool pans = false;
		bool panned = false;
		/** How loud the voice is after its distance and volume, and before it is panned. */
		float loudness = 0;
		/** The ear filters that the voice goes through, or none where it pans by equal power. */
		AudioPanner* ears = nullptr;
		/** True once the voice gives its ear filters to a louder one, until they have faded out. */
		bool gives_up = false;
		/** How far the voice has gone over to its ear filters, in samples of the blend, and the blocks
		 * before that rises. */
		uint32_t ear_blend = 0;
		uint32_t ear_wait = 0;
		/**
		 * The voice's last samples in each channel. Beside the ear filters, a voice pans by equal power
		 * as late as they answer, so the two sound together while it changes from one to the other.
		 */
		std::array<std::array<float, 512>, 2> past{};
		uint32_t past_at = 0;
	};

	explicit AudioMixer(uint32_t sample_rate);
	void Push(Command command);
	const AudioClip* Clip(uint32_t number) const;

	void TakeChanges();
	void Apply(const UseTableCommand& command);
	void Apply(const SoundSpec& sound);
	void Apply(const RemoveCommand& command);
	void Apply(const FreeCommand& command);
	void Apply(const LoopCommand& command);
	void Apply(const ShotCommand& command);
	void Apply(const FadeCommand& command);
	void Apply(const MuteCommand& command);
	void Apply(const PanningCommand& command);
	void StopVoice(uint32_t index);
	void EndShot(uint32_t index);
	void RenderBlock();
	void PlanVoice(uint32_t index);
	void GiveEars();
	AudioPanner* FreeEars(bool sounds);
	void RenderVoice(uint32_t index, AudioBlock* mix);
	void Pan(Voice* voice, const AudioPlace& place, const AudioBlock& block, AudioBlock* mix);
	void Measure(const AudioBlock& block);

	const uint32_t sample_rate_;

	// The JavaScript thread's own state.
	std::vector<std::unique_ptr<const AudioClip>> clips_;
	std::array<uint32_t, kSoundVoices> started_{};
	uint32_t table_length_ = 0;

	// The panners, which the JavaScript thread makes before it tells the audio thread to use them. One
	// that pans by equal power holds no sound, so all voices share it.
	const std::unique_ptr<AudioPanner> plain_panner_ = MakeEqualPowerPanner();
	std::vector<std::unique_ptr<AudioPanner>> hrtf_panners_;

	// What the JavaScript thread leaves for the audio thread, under the lock.
	std::mutex changes_mutex_;
	std::vector<Command> changes_;
	std::vector<float> table_copy_;
	bool table_changed_ = false;

	// The number of the last shot that ended on each voice.
	std::array<std::atomic<uint32_t>, kSoundVoices> ended_{};

	// The audio thread's own state.
	std::vector<Command> taken_;
	float* table_ = nullptr;
	bool table_ready_ = false;
	bool hrtf_ = false;
	uint32_t voice_frames_ = 0;
	std::array<Voice, kSoundVoices> voices_;
	Limiter limiter_;
	float master_ = 1;
	float master_target_ = 1;
	float master_step_ = 0;
	uint64_t frame_ = 0;
	bool stopped_ = false;
	AudioBlock block_{};
	uint32_t block_read_ = kAudioBlock;

	std::atomic<uint64_t> level_frames_{0};
	std::atomic<uint64_t> level_silent_frames_{0};
	std::atomic<float> level_peak_{0};
};

} // namespace null3d::host
