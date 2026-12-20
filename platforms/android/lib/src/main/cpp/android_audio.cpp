#include "android_audio.h"

#include "audio_decode.h"

#include <media/NdkMediaCodec.h>
#include <media/NdkMediaDataSource.h>
#include <media/NdkMediaError.h>
#include <media/NdkMediaExtractor.h>
#include <media/NdkMediaFormat.h>

#include <algorithm>
#include <chrono>
#include <cstring>
#include <memory>
#include <thread>
#include <utility>

namespace null3d::host {

namespace {

// --- The output

/** The sound that the output holds ahead at its start, as a part of a second. */
constexpr int32_t kBufferParts = 50;
/** The fewest bursts that the output holds ahead. */
constexpr int32_t kFewestBursts = 2;
/** The longest wait for a stream to stop before it closes, in nanoseconds. */
constexpr int64_t kStopWaitNs = 200'000'000;

struct BuilderDeleter {
	void operator()(AAudioStreamBuilder* builder) const { AAudioStreamBuilder_delete(builder); }
};

bool FailAudio(std::string* error, const char* what, aaudio_result_t result) {
	if (error != nullptr)
		*error = std::string(what) + ": " + AAudio_convertResultToText(result);
	return false;
}

// --- The decoder

/** Android's names for the samples of a decoder's output, from android.media.AudioFormat. */
constexpr int32_t kPcm16 = 2;
constexpr int32_t kPcmFloat = 4;
constexpr int32_t kPcm24 = 21;
constexpr int32_t kPcm32 = 22;
constexpr const char* kPcmEncodingKey = "pcm-encoding";

/** How long one wait for a codec's buffer lasts, in microseconds. */
constexpr int64_t kBufferWaitUs = 5000;
/** How long a decode may go on with nothing read and nothing written. */
constexpr auto kLongestStall = std::chrono::seconds(10);

/** Deletes an NDK media object with its own function. */
template <auto release> struct MediaDeleter {
	template <typename T> void operator()(T* object) const { release(object); }
};
using DataSource = std::unique_ptr<AMediaDataSource, MediaDeleter<&AMediaDataSource_delete>>;
using Extractor = std::unique_ptr<AMediaExtractor, MediaDeleter<&AMediaExtractor_delete>>;
using Format = std::unique_ptr<AMediaFormat, MediaDeleter<&AMediaFormat_delete>>;
using Codec = std::unique_ptr<AMediaCodec, MediaDeleter<&AMediaCodec_delete>>;

ssize_t ReadSource(void* source, off64_t offset, void* buffer, size_t size) {
	const auto& bytes = *static_cast<const std::vector<uint8_t>*>(source);
	if (offset < 0) return -1;
	// The end is a read of no bytes. The NDK's header asks for -1 there, but the phone's file readers
	// take that for a broken file, and they drop its last packets or the whole of it.
	if (static_cast<uint64_t>(offset) >= bytes.size()) return 0;
	const size_t length = std::min(size, bytes.size() - static_cast<size_t>(offset));
	std::memcpy(buffer, bytes.data() + offset, length);
	return static_cast<ssize_t>(length);
}

ssize_t SourceSize(void* source) {
	return static_cast<ssize_t>(static_cast<const std::vector<uint8_t>*>(source)->size());
}

void CloseSource(void*) {}

/** Selects the file's first sound track. Returns its format, or null for a file with none. */
Format SelectSoundTrack(AMediaExtractor* extractor, std::string* mime) {
	const size_t tracks = AMediaExtractor_getTrackCount(extractor);
	for (size_t track = 0; track < tracks; track++) {
		Format format(AMediaExtractor_getTrackFormat(extractor, track));
		const char* name = nullptr;
		if (!format || !AMediaFormat_getString(format.get(), AMEDIAFORMAT_KEY_MIME, &name) ||
			std::strncmp(name, "audio/", 6) != 0)
			continue;
		*mime = name;
		if (AMediaExtractor_selectTrack(extractor, track) == AMEDIA_OK) return format;
	}
	return nullptr;
}

/** The bytes of one sample of an encoding, or 0 for one that the host cannot read. */
size_t SampleBytes(int32_t encoding) {
	switch (encoding) {
	case kPcm16: return 2;
	case kPcm24: return 3;
	case kPcm32:
	case kPcmFloat: return 4;
	default: return 0;
	}
}

/** Reads the rate, channels and sample type of decoded samples. They may not change in a file. */
bool ReadSampleFormat(
	AMediaFormat* format, DecodedAudio* output, int32_t* encoding, std::string* error) {
	*error = "the phone's decoder gave samples of a kind that the host cannot read";
	int32_t rate = 0;
	int32_t channels = 0;
	if (format == nullptr || !AMediaFormat_getInt32(format, AMEDIAFORMAT_KEY_SAMPLE_RATE, &rate) ||
		!AMediaFormat_getInt32(format, AMEDIAFORMAT_KEY_CHANNEL_COUNT, &channels) || rate <= 0 ||
		channels <= 0)
		return false;
	*encoding = kPcm16;
	AMediaFormat_getInt32(format, kPcmEncodingKey, encoding);
	if (SampleBytes(*encoding) == 0) return false;
	const auto new_rate = static_cast<uint32_t>(rate);
	const auto new_channels = static_cast<uint32_t>(channels);
	if (!output->samples.empty() &&
		(output->sample_rate != new_rate || output->channels != new_channels))
		return false;
	output->sample_rate = new_rate;
	output->channels = new_channels;
	return true;
}

void AppendSamples(
	const uint8_t* bytes, size_t length, int32_t encoding, std::vector<float>* samples) {
	const size_t size = SampleBytes(encoding);
	const size_t count = length / size;
	const size_t start = samples->size();
	samples->resize(start + count);
	float* out = samples->data() + start;
	if (encoding == kPcmFloat) {
		std::memcpy(out, bytes, count * size);
		return;
	}
	// A whole number fills the top bytes of a word, so one scale serves every width.
	for (size_t i = 0; i < count; i++) {
		uint32_t word = 0;
		std::memcpy(reinterpret_cast<uint8_t*>(&word) + (sizeof(word) - size), bytes + i * size, size);
		out[i] = static_cast<float>(static_cast<int32_t>(word)) / 2147483648.0f;
	}
}

/** False with an error once the decode was cancelled, or the sound has grown too long. */
bool MayGoOn(const std::atomic<bool>& cancelled, const DecodedAudio& output, std::string* error) {
	if (cancelled.load(std::memory_order_acquire)) *error = "the sound's decode was cancelled";
	else if (output.samples.size() > kMostAudioSamples) *error = "the sound is too long";
	else return true;
	return false;
}

/** Copies a track whose file reader gives decoded samples, as the one for FLAC files does. */
bool CopySamples(
	AMediaExtractor* extractor, AMediaFormat* format, const std::atomic<bool>& cancelled,
	DecodedAudio* output, std::string* error) {
	int32_t encoding = kPcm16;
	if (!ReadSampleFormat(format, output, &encoding, error)) return false;
	std::vector<uint8_t> packet;
	for (;;) {
		if (!MayGoOn(cancelled, *output, error)) return false;
		const ssize_t size = AMediaExtractor_getSampleSize(extractor);
		if (size < 0) return true;
		packet.resize(static_cast<size_t>(size));
		const ssize_t length =
			AMediaExtractor_readSampleData(extractor, packet.data(), packet.size());
		if (length < 0) return true;
		AppendSamples(packet.data(), static_cast<size_t>(length), encoding, &output->samples);
		AMediaExtractor_advance(extractor);
	}
}

/** What a codec decodes: the packets of a track, after a first one that may come from elsewhere. */
struct Packets {
	AMediaExtractor* extractor = nullptr;
	std::vector<uint8_t> first;
	/** The packets of the track that the codec took. */
	size_t taken = 0;
	bool first_taken = false;
	bool ended = false;
};

/** The next packet of a track, which stays the next one. */
std::vector<uint8_t> PeekPacket(AMediaExtractor* extractor) {
	std::vector<uint8_t> packet(
		static_cast<size_t>(std::max<ssize_t>(0, AMediaExtractor_getSampleSize(extractor))));
	const ssize_t length = AMediaExtractor_readSampleData(extractor, packet.data(), packet.size());
	packet.resize(static_cast<size_t>(std::max<ssize_t>(0, length)));
	return packet;
}

/** Gives the codec the next packet, or the end. Returns false when it takes none yet. */
bool FeedCodec(AMediaCodec* codec, Packets* packets) {
	const ssize_t index = AMediaCodec_dequeueInputBuffer(codec, 0);
	if (index < 0) return false;
	size_t capacity = 0;
	uint8_t* buffer = AMediaCodec_getInputBuffer(codec, static_cast<size_t>(index), &capacity);
	if (!packets->first_taken) {
		packets->first_taken = true;
		const std::vector<uint8_t>& first = packets->first;
		if (!first.empty() && buffer != nullptr && first.size() <= capacity) {
			std::copy(first.begin(), first.end(), buffer);
			AMediaCodec_queueInputBuffer(codec, static_cast<size_t>(index), 0, first.size(), 0, 0);
			return true;
		}
		packets->first.clear();
	}
	AMediaExtractor* extractor = packets->extractor;
	const ssize_t length =
		buffer != nullptr ? AMediaExtractor_readSampleData(extractor, buffer, capacity) : -1;
	bool* ended = &packets->ended;
	*ended = length < 0;
	const int64_t time = *ended ? 0 : std::max<int64_t>(0, AMediaExtractor_getSampleTime(extractor));
	AMediaCodec_queueInputBuffer(
		codec, static_cast<size_t>(index), 0, *ended ? 0 : static_cast<size_t>(length),
		static_cast<uint64_t>(time), *ended ? AMEDIACODEC_BUFFER_FLAG_END_OF_STREAM : 0);
	if (*ended) return true;
	packets->taken++;
	AMediaExtractor_advance(extractor);
	return true;
}

/** Runs a started codec over all the packets. */
bool DrainCodec(
	AMediaCodec* codec, Packets* packets, const std::atomic<bool>& cancelled,
	DecodedAudio* output, std::string* error) {
	int32_t encoding = kPcm16;
	auto moved = std::chrono::steady_clock::now();
	for (;;) {
		if (!MayGoOn(cancelled, *output, error)) return false;
		const bool fed = !packets->ended && FeedCodec(codec, packets);
		AMediaCodecBufferInfo info{};
		const ssize_t index = AMediaCodec_dequeueOutputBuffer(codec, &info, fed ? 0 : kBufferWaitUs);
		if (index == AMEDIACODEC_INFO_OUTPUT_FORMAT_CHANGED) {
			const Format format(AMediaCodec_getOutputFormat(codec));
			if (!ReadSampleFormat(format.get(), output, &encoding, error)) return false;
		} else if (index >= 0) {
			const bool ended = (info.flags & AMEDIACODEC_BUFFER_FLAG_END_OF_STREAM) != 0;
			size_t capacity = 0;
			const uint8_t* buffer =
				AMediaCodec_getOutputBuffer(codec, static_cast<size_t>(index), &capacity);
			if (buffer != nullptr && info.size > 0)
				AppendSamples(
					buffer + info.offset, static_cast<size_t>(info.size), encoding,
					&output->samples);
			AMediaCodec_releaseOutputBuffer(codec, static_cast<size_t>(index), false);
			if (ended) return true;
		} else if (index != AMEDIACODEC_INFO_TRY_AGAIN_LATER &&
				   index != AMEDIACODEC_INFO_OUTPUT_BUFFERS_CHANGED) {
			*error = "the phone's decoder failed";
			return false;
		}
		const auto now = std::chrono::steady_clock::now();
		if (fed || index != AMEDIACODEC_INFO_TRY_AGAIN_LATER) moved = now;
		if (now - moved > kLongestStall) {
			*error = "the phone's decoder stopped with the sound unfinished";
			return false;
		}
	}
}

/** Decodes a track with the phone's own decoder for it. */
bool DecodeTrack(
	Packets* packets, AMediaFormat* format, const std::string& mime,
	const std::atomic<bool>& cancelled, DecodedAudio* output, std::string* error) {
	const Codec codec(AMediaCodec_createDecoderByType(mime.c_str()));
	if (!codec) {
		*error = "the phone has no decoder for " + mime;
		return false;
	}
	if (AMediaCodec_configure(codec.get(), format, nullptr, nullptr, 0) != AMEDIA_OK ||
		AMediaCodec_start(codec.get()) != AMEDIA_OK) {
		*error = "the phone's decoder for " + mime + " did not start";
		return false;
	}
	const bool decoded = DrainCodec(codec.get(), packets, cancelled, output, error);
	AMediaCodec_stop(codec.get());
	return decoded;
}

} // namespace

// --- The output

bool AndroidAudioOutput::Start(
	const AudioSpec& spec, AudioCallback callback, std::string* error) {
	Stop();
	if (!callback) {
		if (error != nullptr) *error = "the audio output needs a callback";
		return false;
	}
	AAudioStreamBuilder* raw_builder = nullptr;
	aaudio_result_t result = AAudio_createStreamBuilder(&raw_builder);
	if (result != AAUDIO_OK) return FailAudio(error, "cannot make an audio output", result);
	const std::unique_ptr<AAudioStreamBuilder, BuilderDeleter> builder(raw_builder);
	AAudioStreamBuilder_setDirection(raw_builder, AAUDIO_DIRECTION_OUTPUT);
	AAudioStreamBuilder_setSharingMode(raw_builder, AAUDIO_SHARING_MODE_SHARED);
	AAudioStreamBuilder_setPerformanceMode(raw_builder, AAUDIO_PERFORMANCE_MODE_LOW_LATENCY);
	AAudioStreamBuilder_setUsage(raw_builder, AAUDIO_USAGE_GAME);
	AAudioStreamBuilder_setFormat(raw_builder, AAUDIO_FORMAT_PCM_FLOAT);
	AAudioStreamBuilder_setSampleRate(raw_builder, static_cast<int32_t>(spec.sample_rate));
	AAudioStreamBuilder_setChannelCount(raw_builder, static_cast<int32_t>(spec.channels));
	AAudioStreamBuilder_setDataCallback(raw_builder, &OnData, this);
	AAudioStreamBuilder_setErrorCallback(raw_builder, &OnError, this);
	AAudioStream* stream = nullptr;
	result = AAudioStreamBuilder_openStream(raw_builder, &stream);
	if (result != AAUDIO_OK) return FailAudio(error, "cannot open the audio output", result);

	const int32_t burst = AAudioStream_getFramesPerBurst(stream);
	AAudioStream_setBufferSizeInFrames(
		stream, std::max(kFewestBursts * burst,
						 static_cast<int32_t>(spec.sample_rate) / kBufferParts));
	callback_ = std::move(callback);
	channels_ = spec.channels;
	stream_ = stream;
	lost_.store(false);
	live_.store(stream);
	result = AAudioStream_requestStart(stream);
	if (result == AAUDIO_OK) return true;
	Stop();
	return FailAudio(error, "cannot start the audio output", result);
}

void AndroidAudioOutput::Stop() {
	if (stream_ == nullptr) return;
	live_.store(nullptr);
	while (inside_.load() != 0) std::this_thread::yield();
	AAudioStream_requestStop(stream_);
	// A stream that closes while its callback thread still ends can crash on older phones.
	aaudio_stream_state_t state = AAudioStream_getState(stream_);
	if (state == AAUDIO_STREAM_STATE_STOPPING)
		AAudioStream_waitForStateChange(stream_, state, &state, kStopWaitNs);
	AAudioStream_close(stream_);
	past_underruns_ += static_cast<uint64_t>(underruns_.exchange(0));
	stream_ = nullptr;
	callback_ = nullptr;
}

AudioOutputState AndroidAudioOutput::State() const {
	return {lost_.load(), past_underruns_ + static_cast<uint64_t>(underruns_.load())};
}

void AndroidAudioOutput::KeepUp(AAudioStream* stream) {
	const int32_t underruns = AAudioStream_getXRunCount(stream);
	if (underruns <= underruns_.load(std::memory_order_relaxed)) return;
	underruns_.store(underruns);
	AAudioStream_setBufferSizeInFrames(
		stream, AAudioStream_getBufferSizeInFrames(stream) + AAudioStream_getFramesPerBurst(stream));
}

aaudio_data_callback_result_t AndroidAudioOutput::OnData(
	AAudioStream* stream, void* self, void* samples, int32_t frames) {
	auto* output = static_cast<AndroidAudioOutput*>(self);
	bool runs = false;
	output->inside_.fetch_add(1);
	if (output->live_.load() == stream) {
		output->KeepUp(stream);
		runs = output->callback_(static_cast<float*>(samples), static_cast<size_t>(frames));
	} else {
		std::memset(
			samples, 0,
			static_cast<size_t>(frames) * static_cast<size_t>(AAudioStream_getChannelCount(stream)) *
				sizeof(float));
	}
	output->inside_.fetch_sub(1);
	return runs ? AAUDIO_CALLBACK_RESULT_CONTINUE : AAUDIO_CALLBACK_RESULT_STOP;
}

void AndroidAudioOutput::OnError(AAudioStream* stream, void* self, aaudio_result_t) {
	auto* output = static_cast<AndroidAudioOutput*>(self);
	if (output->live_.load() == stream) output->lost_.store(true);
}

// --- The decoder

bool DecodeAudioWithCodec(
	const std::vector<uint8_t>& bytes, const std::atomic<bool>& cancelled, DecodedAudio* output,
	std::string* error) {
	const DataSource source(AMediaDataSource_new());
	const Extractor extractor(AMediaExtractor_new());
	if (!source || !extractor) {
		*error = "the phone gave no media reader";
		return false;
	}
	AMediaDataSource_setUserdata(source.get(), const_cast<std::vector<uint8_t>*>(&bytes));
	AMediaDataSource_setReadAt(source.get(), &ReadSource);
	AMediaDataSource_setGetSize(source.get(), &SourceSize);
	AMediaDataSource_setClose(source.get(), &CloseSource);
	if (AMediaExtractor_setDataSourceCustom(extractor.get(), source.get()) != AMEDIA_OK) {
		*error = "the phone does not know the sound's format";
		return false;
	}
	std::string mime;
	const Format format = SelectSoundTrack(extractor.get(), &mime);
	if (!format) {
		*error = "the file has no sound track";
		return false;
	}
	Packets packets;
	packets.extractor = extractor.get();
	if (mime == "audio/mpeg" && !HasMp3Header(bytes.data(), bytes.size()))
		packets.first = SilentMp3Frame(PeekPacket(extractor.get()));
	const bool decoded =
		mime == "audio/raw"
			? CopySamples(extractor.get(), format.get(), cancelled, output, error)
			: DecodeTrack(&packets, format.get(), mime, cancelled, output, error);
	if (!decoded) return false;
	if (!packets.first.empty()) CutSilentMp3Frame(packets.first, packets.taken, output);
	if (!output->samples.empty() && output->sample_rate > 0) return true;
	*error = "the sound has no samples";
	return false;
}

} // namespace null3d::host
