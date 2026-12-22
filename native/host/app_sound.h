#pragma once

#include "audio_mixer.h"
#include "platform.h"

#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace null3d::host {

/** What an app's sound has played since the last reading, and how its output stands. */
struct SoundStats {
	SoundLevel level;
	uint64_t underruns = 0;
	bool running = false;
	/** True while sounds from a place go through the ear filters. */
	bool hrtf = false;
};

/**
 * An app's sound: its mixer, the platform's output that takes the mixer's samples, and a thread that
 * decodes sound files. The output stops when the sketch's frames stop, and starts again at a copy of
 * the table whose frame count has moved. It also starts again when the platform loses it.
 *
 * The JavaScript thread calls every method but `SetMuted` and `StopEarMaking`, which any thread may
 * call.
 */
class AppSound {
public:
	using DecodeCallback = std::function<void(bool ok, AudioClip clip, std::string error)>;

	explicit AppSound(Platform& platform) : platform_(platform) {}
	~AppSound() { Close(); }
	AppSound(const AppSound&) = delete;
	AppSound& operator=(const AppSound&) = delete;

	/** Makes a new mixer and opens the output, in the place of the last script context's. */
	bool Open(std::string* error);
	/** Stops the output, then lets the mixer and its clips go, and joins the threads of its own. */
	void Close();
	/** The open mixer, or null. */
	AudioMixer* mixer() { return mixer_.get(); }

	bool UseTable(const SoundTableLayout& layout);
	/** Hands the mixer the sketch's table. Returns false while the output stands still. */
	bool CopyTable(const float* table, size_t length);

	/** Decodes a sound file to a clip at the mixer's rate, and calls `done` on the decode thread. */
	void Decode(std::vector<uint8_t> bytes, DecodeCallback done);

	/**
	 * Pans each sound from a place as the browser's `HRTF` model does, or by equal power. The first use
	 * of that model makes its filters on a thread of its own, and sounds pan by equal power until then.
	 */
	void UseHrtf(bool hrtf);

	/**
	 * Stops the making of the ear filters, for a script whose player leaves. The maker returns at its
	 * next check, and the filters are not made. This waits for nothing.
	 */
	void StopEarMaking();

	/** Mutes or unmutes every sound, of this script context and of those after it. */
	void SetMuted(bool muted);

	SoundStats TakeStats();

#ifdef NULL3D_HOST_TEST_FAILURE
	/** For the host test: 1 while the ear maker runs, 0 after it made the filters, -1 after it stopped. */
	int EarMakerStateForTest() const {
		if (!ear_maker_.joinable() || !ears_made_.load(std::memory_order_acquire)) return 1;
		return made_ears_ != nullptr ? 0 : -1;
	}
#endif

private:
	struct DecodeJob {
		std::vector<uint8_t> bytes;
		DecodeCallback done;
	};

	bool StartOutput(std::string* error);
	void TakeEars();
	void DecodeLoop();
	bool DecodeFile(const std::vector<uint8_t>& bytes, AudioClip* clip, std::string* error);

	Platform& platform_;
	/** Guards the mixer's making and its end against a mute from another thread. */
	std::mutex mixer_mutex_;
	std::unique_ptr<AudioMixer> mixer_;
	bool muted_ = false;

	/** True once the mixer has said that the sketch's frames stopped, until the output restarts. */
	std::atomic<bool> idle_{false};
	bool starts_ = false;
	double retry_at_ms_ = 0;
	uint32_t frame_slot_ = 0;
	uint32_t last_frame_ = 0;

	/** The filters of the `HRTF` model, which stay for the app's life, and the thread that makes them. */
	std::shared_ptr<const EarModel> ears_;
	std::shared_ptr<const EarModel> made_ears_;
	std::thread ear_maker_;
	std::atomic<bool> ears_made_{false};
	std::atomic<bool> ears_stop_{false};
	bool hrtf_ = false;

	std::thread decoder_;
	std::mutex decode_mutex_;
	std::condition_variable decode_wake_;
	std::deque<DecodeJob> decode_jobs_;
	std::atomic<bool> decode_stops_{false};
};

} // namespace null3d::host
