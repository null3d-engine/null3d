// Runs the Android host's sound output and file decoder as a program of their own, with no app.
// tests/native/sound-android.ts builds it, runs it on a device and reads its answers:
//   sound-android decode <file> <samples>   decodes a file and writes its samples as floats
//   sound-android refuse <file>             requires an error for a file that holds no sound
//   sound-android output                    opens, plays, stops and reopens the output

#include "android_audio.h"

#include "audio_decode.h"

#include <atomic>
#include <chrono>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <string>
#include <thread>
#include <vector>

using namespace null3d::host;

namespace {

int Fail(const std::string& why) {
	std::fprintf(stderr, "%s\n", why.c_str());
	return 1;
}

std::vector<uint8_t> ReadFile(const char* path) {
	std::ifstream file(path, std::ios::binary);
	return {std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
}

int Decode(const char* in, const char* out) {
	const std::atomic<bool> cancelled{false};
	DecodedAudio audio;
	std::string error;
	if (!DecodeAudioWithCodec(ReadFile(in), cancelled, &audio, &error)) return Fail(error);
	std::ofstream samples(out, std::ios::binary);
	samples.write(
		reinterpret_cast<const char*>(audio.samples.data()),
		static_cast<std::streamsize>(audio.samples.size() * sizeof(float)));
	std::printf(
		"{\"rate\":%u,\"channels\":%u,\"samples\":%zu}\n", audio.sample_rate, audio.channels,
		audio.samples.size());
	return samples.good() ? 0 : Fail("cannot write the samples");
}

int Refuse(const char* in) {
	const std::vector<uint8_t> bytes = ReadFile(in);
	DecodedAudio audio;
	std::string error;
	const std::atomic<bool> runs{false};
	if (DecodeAudioWithCodec({1, 2, 3, 4}, runs, &audio, &error) || error.empty())
		return Fail("four bytes of no format were decoded");
	const std::atomic<bool> cancelled{true};
	if (DecodeAudioWithCodec(bytes, cancelled, &audio, &error) ||
		error.find("cancelled") == std::string::npos)
		return Fail("a cancelled decode did not end: " + error);
	return 0;
}

// Opens the output again and again, and requires that each one calls back, that one which ends by
// itself stops, and that none calls back after it has closed.
int Output() {
	AndroidAudioOutput output;
	std::string error;
	std::atomic<uint64_t> frames{0};
	std::atomic<bool> runs{true};
	const auto wait = [](const auto& ready) {
		for (int i = 0; i < 400 && !ready(); i++)
			std::this_thread::sleep_for(std::chrono::milliseconds(5));
		return ready();
	};
	for (int round = 0; round < 20; round++) {
		frames = 0;
		runs = true;
		if (!output.Start(
				AudioSpec{},
				[&](float* samples, size_t count) {
					std::fill(samples, samples + count * 2, 0.0f);
					frames += count;
					return runs.load();
				},
				&error))
			return Fail("the output did not open: " + error);
		if (!wait([&] { return frames > 4800; })) return Fail("the output took no samples");
		if (round % 2 == 1) {
			runs = false;
			std::this_thread::sleep_for(std::chrono::milliseconds(100));
			const uint64_t ended = frames;
			std::this_thread::sleep_for(std::chrono::milliseconds(50));
			if (frames != ended) return Fail("the output went on after its callback ended it");
		}
		output.Stop();
		const uint64_t closed = frames;
		std::this_thread::sleep_for(std::chrono::milliseconds(20));
		if (frames != closed) return Fail("a closed output called back");
	}
	if (output.Start(AudioSpec{}, nullptr, &error)) return Fail("an output with no callback opened");
	std::printf("{\"underruns\":%llu", static_cast<unsigned long long>(output.State().underruns));

	// A callback that comes late now and then must raise the count of underruns, also once the output
	// has closed.
	const uint64_t before = output.State().underruns;
	frames = 0;
	uint64_t next = 24000;
	if (!output.Start(
			AudioSpec{},
			[&](float* samples, size_t count) {
				std::fill(samples, samples + count * 2, 0.0f);
				frames += count;
				if (frames > next) {
					next += 24000;
					std::this_thread::sleep_for(std::chrono::milliseconds(200));
				}
				return true;
			},
			&error))
		return Fail("the output did not open for the late callback: " + error);
	if (!wait([&] { return output.State().underruns > before; }))
		return Fail("a callback that came late counted no underrun");
	output.Stop();
	const uint64_t late = output.State().underruns - before;
	std::printf(",\"underruns of a late callback\":%llu}\n", static_cast<unsigned long long>(late));
	return late > 0 ? 0 : Fail("a closed output forgot its underruns");
}

} // namespace

int main(int argc, char** argv) {
	const std::string mode = argc > 1 ? argv[1] : "";
	if (mode == "decode" && argc == 4) return Decode(argv[2], argv[3]);
	if (mode == "refuse" && argc == 3) return Refuse(argv[2]);
	if (mode == "output") return Output();
	return Fail("usage: sound-android decode <file> <samples> | refuse <file> | output");
}
