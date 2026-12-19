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
};

/**
 * An app's sound: its mixer, the platform's output that takes the mixer's samples, and a thread that
 * decodes sound files. The output stops when the sketch's frames stop, and starts again at a copy of
 * the table whose frame count has moved. It also starts again when the platform loses it.
 *
 * The JavaScript thread calls every method but `SetMuted`, which any thread may call.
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
	/** Stops the output, then lets the mixer and its clips go. */
	void Close();
	/** The open mixer, or null. */
	AudioMixer* mixer() { return mixer_.get(); }

	bool UseTable(const SoundTableLayout& layout);
	/** Hands the mixer the sketch's table. Returns false while the output stands still. */
	bool CopyTable(const float* table, size_t length);

	/** Decodes a sound file to a clip at the mixer's rate, and calls `done` on the decode thread. */
	void Decode(std::vector<uint8_t> bytes, DecodeCallback done);

	/** Mutes or unmutes every sound, of this script context and of those after it. */
	void SetMuted(bool muted);

	SoundStats TakeStats();

private:
	struct DecodeJob {
		std::vector<uint8_t> bytes;
		DecodeCallback done;
	};

	bool StartOutput(std::string* error);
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

	std::thread decoder_;
	std::mutex decode_mutex_;
	std::condition_variable decode_wake_;
	std::deque<DecodeJob> decode_jobs_;
	std::atomic<bool> decode_stops_{false};
};

} // namespace null3d::host
