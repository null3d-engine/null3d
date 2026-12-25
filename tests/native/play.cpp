// Plays a recording of the WebAssembly core (recorder.ts) on the native core, and compares every
// result, every error and every byte that the two cores leave in engine memory.
//
// Usage: play <job workers> <recording>
//
// A process plays one recording, because a thread's last error and the memory's maximum stay for the
// rest of a process, and each recording starts with a new WebAssembly module.
//
// The calls go through null3d.h alone, as a JavaScript binding's do: `NULL3D_FUNCTIONS` gives the
// list of calls, and each C signature says how to convert the numbers of JavaScript. A call that
// either side lacks fails here by its name.

#include "null3d.h"

#include <algorithm>
#include <chrono>
#include <cinttypes>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <string>
#include <thread>
#include <type_traits>
#include <utility>
#include <vector>

namespace {

constexpr uint32_t MAGIC = 0x326c6c70;

enum class Step : uint8_t { End, Call, Write, Check, Same, DrawList, Part };
enum class Value : uint8_t { Nothing, Number, Text, Floats, Address, Any };

/** What the player is doing, for its messages. */
std::string recording;
std::string part;
std::string doing;
uint64_t failures = 0;

/** The failures that print before the rest only count. */
constexpr uint64_t PRINTED = 40;

void fail(const std::string &what) {
	if (failures++ < PRINTED)
		std::printf("FAIL %s: %s: %s: %s\n", recording.c_str(), part.c_str(), doing.c_str(),
			what.c_str());
}

[[noreturn]] void stop(const std::string &what) {
	fail(what);
	std::exit(1);
}

/** What the core answers for a clip that a job worker still prepares. */
constexpr double CLIP_PENDING = 4294967295.0;

/** ToUint32 of ECMAScript, which a binding applies to each number that the core takes as 32 bits. */
uint32_t toUint32(double number) {
	if (!std::isfinite(number)) return 0;
	const double whole = std::fmod(std::trunc(number), 4294967296.0);
	return static_cast<uint32_t>(static_cast<int64_t>(whole));
}

/** One argument of a call, or its result. */
struct Datum {
	Value kind = Value::Nothing;
	double number = 0;
	std::string text;
	std::vector<float> floats;
};

/** A count follows each pointer, so it belongs to the argument before it. */
template <typename T> constexpr bool COUNT = std::is_same_v<T, size_t>;

template <typename T> T take(const Datum &from) {
	if constexpr (std::is_same_v<T, bool>) return from.number != 0 && !std::isnan(from.number);
	else if constexpr (std::is_same_v<T, uint32_t>) return toUint32(from.number);
	else if constexpr (std::is_same_v<T, int32_t>) return static_cast<int32_t>(toUint32(from.number));
	else if constexpr (std::is_same_v<T, float>) return static_cast<float>(from.number);
	else if constexpr (std::is_same_v<T, double>) return from.number;
	else if constexpr (std::is_same_v<T, const char *>) return from.text.data();
	else if constexpr (std::is_same_v<T, const float *>) return from.floats.data();
	else {
		static_assert(COUNT<T>, "a type that this player cannot pass");
		return from.kind == Value::Text ? from.text.size() : from.floats.size();
	}
}

template <typename R, typename... P, size_t... K>
Datum pass(R (*function)(P...), const std::vector<Datum> &given, std::index_sequence<K...>) {
	// The argument that each C parameter comes from.
	constexpr bool counts[] = {COUNT<P>..., false};
	const auto source = [&](size_t k) {
		size_t at = 0;
		for (size_t j = 0; j <= k; j++) at += counts[j] ? 0 : 1;
		return at - 1;
	};
	const size_t wanted = sizeof...(P) == 0 ? 0 : source(sizeof...(P) - 1) + 1;
	if (given.size() != wanted)
		stop("the recording gives " + std::to_string(given.size()) + " arguments, and C takes "
			+ std::to_string(wanted));
	Datum result;
	if constexpr (std::is_void_v<R>) function(take<P>(given[source(K)])...);
	else if constexpr (std::is_same_v<R, Null3dText>) {
		const Null3dText text = function(take<P>(given[source(K)])...);
		result.kind = Value::Text;
		result.text.assign(text.bytes, text.length);
	} else {
		result.kind = Value::Number;
		result.number = static_cast<double>(function(take<P>(given[source(K)])...));
	}
	return result;
}

template <auto function> Datum invoke(const std::vector<Datum> &given) {
	return [&]<typename R, typename... P>(R (*f)(P...)) {
		return pass(f, given, std::index_sequence_for<P...>{});
	}(function);
}

using Function = Datum (*)(const std::vector<Datum> &);

const std::map<std::string, Function> FUNCTIONS = {
#define ENTRY(name) {#name, &invoke<&null3d_##name>},
	NULL3D_FUNCTIONS(ENTRY)
#undef ENTRY
};

/** Reads one recording. */
class Input {
public:
	explicit Input(const char *path) {
		std::FILE *file = std::fopen(path, "rb");
		if (file == nullptr) stop("cannot open the recording");
		std::fseek(file, 0, SEEK_END);
		bytes.resize(static_cast<size_t>(std::ftell(file)));
		std::fseek(file, 0, SEEK_SET);
		if (std::fread(bytes.data(), 1, bytes.size(), file) != bytes.size()) stop("cannot read it");
		std::fclose(file);
	}

	template <typename T> T read() {
		T value;
		std::memcpy(&value, span(sizeof value), sizeof value);
		return value;
	}

	const uint8_t *span(size_t length) {
		if (bytes.size() - at < length) stop("the recording ends early");
		const uint8_t *from = bytes.data() + at;
		at += length;
		return from;
	}

	std::string text() {
		const auto length = read<uint32_t>();
		return {reinterpret_cast<const char *>(span(length)), length};
	}

private:
	std::vector<uint8_t> bytes;
	size_t at = 0;
};

/** The bytes behind an address that the core gave, as the WebAssembly core had them. */
struct Region {
	std::string name;
	uint32_t address = 0;
	std::vector<uint8_t> expected;
};

/** The place in this process of engine memory's `length` bytes from `address` on. */
uint8_t *memory(uint32_t address, size_t length) {
	if (address == 0 || uint64_t{address} + length > null3d_memory_size())
		stop("the address " + std::to_string(address) + " with " + std::to_string(length)
			+ " bytes lies outside engine memory, which has "
			+ std::to_string(null3d_memory_size()));
	return null3d_memory_base() + address;
}

std::string hex(const uint8_t *from) {
	uint32_t word;
	float number;
	std::memcpy(&word, from, 4);
	std::memcpy(&number, from, 4);
	char text[48];
	std::snprintf(text, sizeof text, "0x%08x (%.9g)", word, static_cast<double>(number));
	return text;
}

/** The counts that the last line gives. */
struct Totals {
	uint64_t calls = 0;
	uint64_t drawLists = 0;
	uint64_t writes = 0;
	uint64_t comparedBytes = 0;
	uint64_t growths = 0;
	/** The time that the job workers were busy, in recordings that ask for it. */
	uint64_t busyUs = 0;
	bool timedWorkers = false;
} totals;

void compareBytes(const std::string &name, const uint8_t *actual, const uint8_t *expected,
	size_t length) {
	totals.comparedBytes += length;
	if (length == 0 || std::memcmp(actual, expected, length) == 0) return;
	size_t words = 0;
	size_t first = length;
	for (size_t k = 0; k + 4 <= length; k += 4)
		if (std::memcmp(actual + k, expected + k, 4) != 0) {
			if (words++ == 0) first = k;
		}
	if (words == 0) return fail(name + " differs in its last bytes");
	fail(name + " differs in " + std::to_string(words) + " of " + std::to_string(length / 4)
		+ " words, first at byte " + std::to_string(first) + ": " + hex(actual + first)
		+ " instead of " + hex(expected + first));
}

/** The threads that serve the native core's job system. */
std::vector<std::thread> workers;

void startWorkers(uint32_t count) {
	for (uint32_t index = 0; index < count; index++)
		workers.emplace_back([index] {
			for (;;) {
				const uint32_t end = null3d_jobWorkerLoop(index);
				if (end == 0) return;
				if (end == 1) null3d_jobWorkerCallDone(index);
			}
		});
}

void stopWorkers() {
	null3d_stop_job_workers();
	for (std::thread &worker : workers) worker.join();
	workers.clear();
}

Datum readDatum(Input &in, std::map<uint32_t, Region> &regions) {
	Datum datum;
	datum.kind = in.read<Value>();
	switch (datum.kind) {
	case Value::Nothing:
	case Value::Any: break;
	case Value::Number: datum.number = in.read<double>(); break;
	case Value::Text: datum.text = in.text(); break;
	case Value::Floats: {
		datum.floats.resize(in.read<uint32_t>());
		for (float &value : datum.floats) value = static_cast<float>(in.read<double>());
		break;
	}
	case Value::Address: {
		const Region &region = regions.at(in.read<uint32_t>());
		datum.number = region.address + in.read<uint32_t>();
		break;
	}
	}
	return datum;
}

bool sameNumber(double a, double b) {
	uint64_t x = 0;
	uint64_t y = 0;
	std::memcpy(&x, &a, sizeof x);
	std::memcpy(&y, &b, sizeof y);
	return x == y;
}

/** Makes one call, and compares its result and the thread's last error. */
void call(Input &in, const std::vector<std::string> &names, std::map<uint32_t, Region> &regions,
	uint32_t lists[2], uint32_t jobWorkers, bool webThreaded) {
	const std::string &name = names.at(in.read<uint32_t>());
	doing = "call " + std::to_string(totals.calls) + ", " + name;
	const auto count = in.read<uint8_t>();
	std::vector<Datum> given;
	for (uint8_t k = 0; k < count; k++) given.push_back(readDatum(in, regions));
	// A recording that starts job workers itself calls their functions too, with no thread of its own.
	const bool serve = name == "initEngine" && given[0].number == 0;
	if (serve) given[0].number = jobWorkers;
	if (name == "destroyEngine") stopWorkers();
	const uint64_t size = null3d_memory_size();
	Datum result = FUNCTIONS.at(name)(given);
	totals.calls++;
	// A clip that a job worker prepares takes a while, and the recorded core had no such worker.
	for (int tries = 0; name == "clipReady" && result.number == CLIP_PENDING && tries < 10000; tries++) {
		std::this_thread::sleep_for(std::chrono::milliseconds(1));
		result = FUNCTIONS.at(name)(given);
	}
	if (null3d_memory_size() > size) totals.growths++;
	if (name == "takeJobBusyUs") {
		totals.busyUs += static_cast<uint64_t>(result.number);
		totals.timedWorkers = true;
	}
	if (serve && result.number == 0) startWorkers(jobWorkers);
	const auto kind = in.read<Value>();
	switch (kind) {
	case Value::Any: break;
	case Value::Nothing:
		if (result.kind != Value::Nothing) fail("gave a result, and the WebAssembly core gave none");
		break;
	case Value::Text:
		if (const std::string text = in.text(); result.kind != kind || result.text != text)
			fail("gave the text \"" + result.text + "\" instead of \"" + text + "\"");
		break;
	case Value::Number: {
		const auto number = in.read<double>();
		if (name == "isThreadedBuild") {
			if (!sameNumber(result.number, 1.0))
				fail("the native core reports isThreadedBuild false");
			if (!sameNumber(number, webThreaded ? 1.0 : 0.0))
				fail("the recording's isThreadedBuild disagrees with its web build kind");
			break;
		}
		uint64_t actualBits = 0;
		uint64_t expectedBits = 0;
		std::memcpy(&actualBits, &result.number, sizeof actualBits);
		std::memcpy(&expectedBits, &number, sizeof expectedBits);
		char line[160];
		std::snprintf(line, sizeof line,
			"gave %.17g (0x%016" PRIx64 ") instead of %.17g (0x%016" PRIx64 ")", result.number,
			actualBits, number, expectedBits);
		if (result.kind != kind || !sameNumber(result.number, number)) fail(line);
		break;
	}
	case Value::Address: {
		const auto id = in.read<uint32_t>();
		Region &region = regions[id];
		region.name = in.text();
		region.address = static_cast<uint32_t>(result.number);
		region.expected.clear();
		if (region.address == 0) stop("gave no address");
		if (name == "drawListAddress") lists[toUint32(given[0].number) & 1] = region.address;
		break;
	}
	case Value::Floats: stop("the recording gives a result that no call has");
	}
	const uint32_t error[] = {in.read<uint32_t>(), in.read<uint32_t>(), in.read<uint32_t>()};
	const uint32_t actual[] = {null3d_lastErrorCode(), null3d_lastErrorDetail(0),
		null3d_lastErrorDetail(1)};
	if (std::memcmp(error, actual, sizeof error) != 0)
		fail("left the error " + std::to_string(actual[0]) + " (" + std::to_string(actual[1]) + ", "
			+ std::to_string(actual[2]) + ") instead of " + std::to_string(error[0]) + " ("
			+ std::to_string(error[1]) + ", " + std::to_string(error[2]) + ")");
}

/** Compares a frame's draw list, and the bytes behind each address in it. */
void drawList(Input &in, const uint32_t lists[2]) {
	const uint32_t parity = in.read<uint32_t>();
	const auto length = in.read<uint32_t>();
	const uint8_t *expected = in.span(length);
	const uint8_t *from = memory(lists[parity & 1], length);
	std::vector<uint8_t> words(from, from + length);
	const auto sources = in.read<uint32_t>();
	for (uint32_t k = 0; k < sources; k++) {
		const size_t at = size_t{4} * in.read<uint32_t>();
		const auto bytes = in.read<uint32_t>();
		const uint8_t *upload = in.span(bytes);
		uint32_t address;
		std::memcpy(&address, words.data() + at, 4);
		std::memset(words.data() + at, 0, 4);
		compareBytes("the upload " + std::to_string(k) + " of the draw list", memory(address, bytes),
			upload, bytes);
	}
	compareBytes("the draw list", words.data(), expected, length);
	totals.drawLists++;
}

void play(const char *path, uint32_t jobWorkers) {
	recording = std::string(path).substr(std::string(path).rfind('/') + 1);
	part = "start";
	doing = "header";
	Input in(path);
	if (in.read<uint32_t>() != MAGIC) stop("this is no recording");
	const std::string build = in.text();
	const std::string wasmPath = in.text();
	const std::string wasmHash = in.text();
	const std::string stamp = in.text();
	const bool webThreaded = in.read<uint32_t>() != 0;
	const auto hex = [](const std::string &value, size_t length) {
		if (value.size() != length) return false;
		for (const char c : value)
			if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
		return true;
	};
	if (build != "single" && build != "threaded") stop("the recording names no build kind");
	if ((build == "threaded") != webThreaded)
		stop("the recording's web build kind and isThreadedBuild disagree");
	if (!hex(wasmHash, 64) || !hex(stamp, 16)) stop("the recording's web provenance is malformed");
	const Datum threadedCall = FUNCTIONS.at("isThreadedBuild")({});
	if (threadedCall.kind != Value::Number || threadedCall.number == 0)
		stop("the native core says it is not a threaded build");
	std::printf("provenance: web %s %s sha256 %s stamp %s isThreadedBuild %s; native isThreadedBuild true\n",
		build.c_str(), wasmPath.c_str(), wasmHash.c_str(), stamp.c_str(),
		webThreaded ? "true" : "false");
	std::vector<std::string> names(in.read<uint32_t>());
	for (std::string &name : names) name = in.text();
	for (const std::string &name : names)
		if (FUNCTIONS.count(name) == 0) fail("the native core lacks " + name);
	for (const auto &[name, function] : FUNCTIONS)
		if (std::find(names.begin(), names.end(), name) == names.end())
			fail("the WebAssembly core lacks " + name);
	if (failures > 0) std::exit(1);
	std::map<uint32_t, Region> regions;
	uint32_t lists[2] = {0, 0};
	for (;;) {
		switch (in.read<Step>()) {
		case Step::End: return;
		case Step::Part: part = in.text(); break;
		case Step::Call: call(in, names, regions, lists, jobWorkers, webThreaded); break;
		case Step::Write: {
			Region &region = regions.at(in.read<uint32_t>());
			const auto at = in.read<uint32_t>();
			const auto length = in.read<uint32_t>();
			const uint8_t *bytes = in.span(length);
			std::memcpy(memory(region.address, at + length) + at, bytes, length);
			std::memcpy(region.expected.data() + at, bytes, length);
			totals.writes++;
			break;
		}
		case Step::Check: {
			Region &region = regions.at(in.read<uint32_t>());
			const auto length = in.read<uint32_t>();
			region.expected.resize(length);
			const auto ranges = in.read<uint32_t>();
			for (uint32_t k = 0; k < ranges; k++) {
				const auto at = in.read<uint32_t>();
				const auto changed = in.read<uint32_t>();
				std::memcpy(region.expected.data() + at, in.span(changed), changed);
			}
			compareBytes(region.name, memory(region.address, length), region.expected.data(), length);
			break;
		}
		case Step::Same: {
			const Region &region = regions.at(in.read<uint32_t>());
			const size_t length = region.expected.size();
			compareBytes(region.name, memory(region.address, length), region.expected.data(), length);
			break;
		}
		case Step::DrawList: drawList(in, lists); break;
		default: stop("the recording holds an unknown step");
		}
	}
}

} // namespace

int main(int argc, char **argv) {
	std::setvbuf(stdout, nullptr, _IOLBF, 0);
	if (argc != 3) {
		std::printf("usage: play <job workers> <recording>\n");
		return 2;
	}
	const auto jobWorkers = static_cast<uint32_t>(std::atoi(argv[1]));
	play(argv[2], jobWorkers);
	stopWorkers();
	null3d_destroyEngine();
	if (jobWorkers > 0 && totals.timedWorkers && totals.busyUs == 0)
		fail("no job worker took any of the work that the recording times");
	std::printf("%s %s, %u workers: %" PRIu64 " calls, %" PRIu64 " draw lists, %" PRIu64
				" writes and %" PRIu64 " bytes compared, %" PRIu64 " growths, %" PRIu64
				" us on workers\n",
		failures == 0 ? "ok" : "FAILED", recording.c_str(), jobWorkers, totals.calls,
		totals.drawLists, totals.writes, totals.comparedBytes, totals.growths, totals.busyUs);
	if (failures > PRINTED)
		std::printf("%" PRIu64 " failures, of which %" PRIu64 " are printed\n", failures, PRINTED);
	return failures == 0 ? 0 : 1;
}
