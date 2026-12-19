#pragma once

#include "platform.h"

#include <aaudio/AAudio.h>

#include <atomic>
#include <cstdint>
#include <string>
#include <vector>

namespace null3d::host {

/**
 * The app's sound output through AAudio. One thread at a time starts, stops and reads it, and AAudio
 * calls it back on threads of its own. The output keeps a buffer long enough for a busy phone, and
 * grows it by one burst after each underrun.
 */
class AndroidAudioOutput {
public:
	AndroidAudioOutput() = default;
	~AndroidAudioOutput() { Stop(); }
	AndroidAudioOutput(const AndroidAudioOutput&) = delete;
	AndroidAudioOutput& operator=(const AndroidAudioOutput&) = delete;

	bool Start(const AudioSpec& spec, AudioCallback callback, std::string* error);
	/** Closes the output. The callback runs no more once this returns. */
	void Stop();
	AudioOutputState State() const;

private:
	static aaudio_data_callback_result_t OnData(
		AAudioStream* stream, void* self, void* samples, int32_t frames);
	static void OnError(AAudioStream* stream, void* self, aaudio_result_t result);
	void KeepUp(AAudioStream* stream);

	AudioCallback callback_;
	size_t channels_ = 0;
	AAudioStream* stream_ = nullptr;
	/** The stream whose callbacks count, so a late call for a closed one does nothing. */
	std::atomic<AAudioStream*> live_{nullptr};
	/** The calls that are inside the app's callback now. */
	std::atomic<int32_t> inside_{0};
	std::atomic<bool> lost_{false};
	/**
	 * The stream's underruns that the audio thread has met, each of which grew the buffer. An output
	 * that ends by itself also runs dry, which no call meets, so it does not count.
	 */
	std::atomic<int32_t> underruns_{0};
	/** The underruns of the streams that closed. */
	uint64_t past_underruns_ = 0;
};

/**
 * Decodes a sound file of any format that the phone plays, at the file's own rate, and waits for it.
 * Returns false with an error when the phone refuses the file or `cancelled` turns true.
 */
bool DecodeAudioWithCodec(
	const std::vector<uint8_t>& bytes, const std::atomic<bool>& cancelled, DecodedAudio* output,
	std::string* error);

} // namespace null3d::host
