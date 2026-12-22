// Replays recorded calls of the native sound on a device. tests/native/sound-replay.ts records them
// on the computer, where the same calls gave the answers that the file holds, and it reads this
// program's output. Each call is a whole number that names it, and then its values:
//   sound-replay core <calls>              the Rust code: compares each block's values by their hash
//   sound-replay mixer <calls> <samples>   the mixer: compares its answers, and writes its samples

#include "sound.cpp"

#include "sound_api.h"

#include <array>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iterator>
#include <string_view>
#include <vector>

namespace {

/** Reads the values of the calls in their order. */
class Calls {
  public:
	explicit Calls(const char* path) {
		std::ifstream file(path, std::ios::binary);
		bytes_ = {std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
	}

	bool ended() const { return at_ >= bytes_.size(); }
	template <typename T> T Take() {
		T value{};
		Copy(&value, sizeof(value));
		return value;
	}
	/** Takes a list: its length and then its values. */
	template <typename T> std::vector<T> List() {
		std::vector<T> values(Take<uint32_t>());
		Copy(values.data(), values.size() * sizeof(T));
		return values;
	}

  private:
	void Copy(void* to, size_t size) {
		if (at_ + size > bytes_.size()) {
			std::fputs("the recorded calls end early\n", stderr);
			std::exit(1);
		}
		std::memcpy(to, bytes_.data() + at_, size);
		at_ += size;
	}

	std::vector<char> bytes_;
	size_t at_ = 0;
};

uint32_t Hash(uint32_t hash, uint32_t value) {
	return (hash ^ value) * 16777619u;
}

int Unknown(uint32_t call) {
	std::fprintf(stderr, "no call has the number %u\n", call);
	return 1;
}

int ReplayCore(Calls calls) {
	float* table = nullptr;
	uint32_t voices = 0;
	uint32_t blocks = 0;
	uint32_t unequal = 0;
	const uint32_t room = n3d_sound_max_frames();
	while (!calls.ended()) {
		switch (const auto call = calls.Take<uint32_t>()) {
		case 0:
			voices = calls.Take<uint32_t>();
			n3d_sound_setup(voices, calls.Take<float>());
			break;
		case 1: {
			const auto at = calls.Take<std::array<uint32_t, 9>>();
			table = n3d_sound_table(
				at[0], at[1], at[2], at[3], at[4], at[5], at[6], at[7], at[8]);
			break;
		}
		case 2: {
			const auto values = calls.List<float>();
			std::memcpy(table, values.data(), values.size() * sizeof(float));
			break;
		}
		case 3: {
			const auto id = calls.Take<int32_t>();
			const auto at = calls.Take<std::array<uint32_t, 4>>();
			const auto reach = calls.Take<std::array<float, 2>>();
			const auto muffle = calls.Take<uint32_t>();
			const auto list = calls.List<int32_t>();
			std::copy(list.begin(), list.end(), n3d_sound_scratch());
			n3d_sound_add(
				id, at[0], at[1], at[2], at[3], reach[0], reach[1], muffle,
				static_cast<uint32_t>(list.size()));
			break;
		}
		case 4: n3d_sound_remove(calls.Take<int32_t>()); break;
		case 5: n3d_sound_ready(calls.Take<uint32_t>()); break;
		case 6: n3d_sound_shot(calls.Take<uint32_t>()); break;
		case 7: {
			const auto frames = calls.Take<uint32_t>();
			uint32_t hash = Hash(2166136261u, n3d_sound_render(frames));
			const auto add = [&](const float* values, uint32_t runs) {
				for (uint32_t run = 0; run < runs; run++) {
					for (uint32_t i = 0; i < frames; i++) {
						uint32_t bits = 0;
						std::memcpy(&bits, values + run * room + i, sizeof(bits));
						hash = Hash(hash, bits);
					}
				}
			};
			add(n3d_sound_gains(), voices);
			add(n3d_sound_columns(), voices * 5);
			blocks++;
			if (hash != calls.Take<uint32_t>()) unequal++;
			break;
		}
		default: return Unknown(call);
		}
	}
	std::printf("{\"blocks\":%u,\"unequal\":%u}\n", blocks, unequal);
	return 0;
}

int ReplayMixer(Calls calls, const char* path) {
	std::ofstream out(path, std::ios::binary);
	uint32_t answers = 0;
	uint32_t unequal = 0;
	const auto answer = [&](uint32_t value) {
		answers++;
		if (value != calls.Take<uint32_t>()) unequal++;
	};
	while (!calls.ended()) {
		switch (const auto call = calls.Take<uint32_t>()) {
		case 0: answer(sound_test_start(calls.Take<uint32_t>())); break;
		case 1: {
			const auto file = calls.List<uint8_t>();
			std::array<double, 5> facts{};
			answer(sound_test_clip(file.data(), file.size(), facts.data()));
			break;
		}
		case 2: answer(sound_test_table(calls.List<uint32_t>().data())); break;
		case 3: {
			const auto table = calls.List<float>();
			answer(sound_test_copy(table.data(), table.size()));
			break;
		}
		case 4: {
			const auto id = calls.Take<int32_t>();
			const auto at = calls.Take<std::array<uint32_t, 4>>();
			const auto reach = calls.Take<std::array<float, 2>>();
			const auto muffle = calls.Take<uint32_t>();
			const auto list = calls.List<int32_t>();
			sound_test_add(
				id, at[0], at[1], at[2], at[3] != 0, reach[0], reach[1], muffle != 0, list.data(),
				static_cast<uint32_t>(list.size()));
			break;
		}
		case 5: sound_test_remove(calls.Take<int32_t>()); break;
		case 6: sound_test_free(calls.Take<uint32_t>()); break;
		case 7:
		case 8: {
			const auto at = calls.Take<std::array<uint32_t, 2>>();
			const auto times = calls.Take<std::array<double, 3>>();
			const auto play = call == 7 ? &sound_test_loop : &sound_test_shot;
			answer(play(at[0], at[1], times[0], times[1], times[2]));
			break;
		}
		case 9: answer(sound_test_fade(calls.Take<uint32_t>())); break;
		case 10: {
			std::vector<float> samples(calls.Take<uint32_t>() * size_t{2});
			answer(sound_test_render(samples.data(), samples.size() / 2));
			out.write(
				reinterpret_cast<const char*>(samples.data()),
				static_cast<std::streamsize>(samples.size() * sizeof(float)));
			break;
		}
		case 11: sound_test_stop(); break;
		case 12: sound_test_panning(calls.Take<uint32_t>() != 0); break;
		default: return Unknown(call);
		}
	}
	std::printf("{\"answers\":%u,\"unequal\":%u}\n", answers, unequal);
	return out.good() ? 0 : 1;
}

} // namespace

int main(int count, char** args) {
	const std::string_view mode = count > 1 ? args[1] : "";
	if (mode == "core" && count == 3) return ReplayCore(Calls(args[2]));
	if (mode == "mixer" && count == 4) return ReplayMixer(Calls(args[2]), args[3]);
	std::fputs("usage: sound-replay core <calls> | mixer <calls> <samples>\n", stderr);
	return 1;
}
