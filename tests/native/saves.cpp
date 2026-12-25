// Drives the writer of an app's saved games with no app around it, for tests/native/saves.ts.
//   saves check <folder>   holds it to known answers
//   saves again <folder>   holds a new process to what the check before left in the folder
//   saves once <folder>    saves the next number, prints it once it is kept, and then stands still
//   saves write <folder>   saves one numbered value after another, and prints each number once the
//                          writer says that it is kept, until the process is ended from outside
//   saves read <folder>    prints the number of the value that the folder holds, or the fault

#include "save_files.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <future>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#include <unistd.h>
#include <zlib.h>

namespace {

namespace fs = std::filesystem;
using null3d::host::SaveAnswer;
using null3d::host::SaveFault;
using null3d::host::SaveFiles;
using null3d::host::SaveValue;

void Check(const std::string& what, bool passes) {
	if (passes) return;
	std::printf("failed: %s\n", what.c_str());
	std::exit(1);
}

/** Makes one call and waits for its answer. */
template <typename Call>
SaveAnswer Wait(const Call& call) {
	const auto answer = std::make_shared<std::promise<SaveAnswer>>();
	call(SaveFiles::App(), [answer](SaveAnswer given) { answer->set_value(std::move(given)); });
	return answer->get_future().get();
}

SaveValue Text(const std::string& text) {
	return {true, {text.begin(), text.end()}};
}

SaveAnswer Get(const std::string& store, const std::string& name) {
	return Wait([&](SaveFiles& files, auto done) { files.Get(store, name, done); });
}

SaveFault Set(const std::string& store, const std::string& name, const SaveValue& value) {
	return Wait([&](SaveFiles& files, auto done) { files.Set(store, name, value, done); }).fault;
}

SaveFault Delete(const std::string& store, const std::string& name) {
	return Wait([&](SaveFiles& files, auto done) { files.Delete(store, name, done); }).fault;
}

std::vector<std::string> Names(const std::string& store) {
	return Wait([&](SaveFiles& files, auto done) { files.Names(store, done); }).names;
}

bool Holds(const std::string& store, const std::string& name, const SaveValue& value) {
	const SaveAnswer answer = Get(store, name);
	return answer.value && answer.value->text == value.text && answer.value->bytes == value.bytes;
}

/** The value of a number: the number, and bytes whose count and content follow from it. */
SaveValue Numbered(uint32_t number) {
	SaveValue value;
	for (int i = 0; i < 4; ++i) value.bytes.push_back(static_cast<uint8_t>(number >> (8 * i)));
	value.bytes.resize(4 + number * 7919 % 200'000, static_cast<uint8_t>(number));
	return value;
}

/** The number that the folder holds, 0 for none, or nothing for a value that is not whole. */
std::optional<uint32_t> Found() {
	const SaveAnswer answer = Get("game", "progress");
	if (answer.fault != SaveFault::kNone) return std::nullopt;
	if (!answer.value) return 0;
	const std::vector<uint8_t>& bytes = answer.value->bytes;
	if (bytes.size() < 4) return std::nullopt;
	uint32_t number = 0;
	for (int i = 0; i < 4; ++i) number |= static_cast<uint32_t>(bytes[i]) << (8 * i);
	if (bytes != Numbered(number).bytes) return std::nullopt;
	return number;
}

/** The bytes of a value that the check leaves for a later process. */
constexpr size_t kHeld = 3'000'000;
/** The file of a process whose number no system gives. */
constexpr char kOldPart[] = "part-2000000000";

SaveValue Filled(size_t length) {
	return {false, std::vector<uint8_t>(length, 7)};
}

void CheckAnswers(const fs::path& root) {
	// A write of another living process lies in the scratch folder. It takes no room of the stores.
	fs::create_directories(root / "scratch");
	const fs::path living = root / ("scratch/part-" + std::to_string(getppid()));
	{
		std::ofstream part(living, std::ios::binary);
		const std::vector<char> filler(10 << 20, 'x');
		part.write(filler.data(), static_cast<std::streamsize>(filler.size()));
	}
	Check("a value that was never saved is no fault",
		Get("game", "x").fault == SaveFault::kNone && !Get("game", "x").value);
	Check("the file of a living process stays", fs::exists(living));
	Check("text is kept", Set("game", "x", Text("one")) == SaveFault::kNone);
	Check("text comes back", Holds("game", "x", Text("one")));
	Check("empty bytes are a value",
		Set("game", "empty", {}) == SaveFault::kNone && Holds("game", "empty", {}));

	std::string order;
	std::promise<void> last;
	for (int i = 0; i < 5; ++i)
		SaveFiles::App().Set("game", "x", Text(std::to_string(i)), [&, i](const SaveAnswer&) {
			order += std::to_string(i);
			if (i == 4) last.set_value();
		});
	last.get_future().wait();
	Check("the calls end in their order", order == "01234" && Holds("game", "x", Text("4")));

	const std::vector<std::string> odd = {".", "..", "A", "a", "con"};
	for (const std::string& name : odd) Set("..", name, Text(name));
	for (const std::string& name : odd) Check("the name " + name, Holds("..", name, Text(name)));
	Check("the names are sorted", Names("..") == odd);
	Check("a store lists its own names only", Names("game").size() == 2);
	for (const auto& entry : fs::directory_iterator(root))
		Check("no file lies outside the two folders",
			entry.path().filename() == "values" || entry.path().filename() == "scratch");
	for (const auto& entry : fs::recursive_directory_iterator(root / "values"))
		Check("a file's name holds no character of a path",
			entry.path().filename().string().find_first_not_of("0123456789abcdef") ==
				std::string::npos);

	Check("a value past its limit is refused",
		Set("game", "bigger", Filled((4 << 20) + 1)) == SaveFault::kTotal);
	Check("a refused value leaves nothing", !Get("game", "bigger").value);
	Check("a value of twenty megabytes is refused",
		Set("game", "big", {false, std::vector<uint8_t>(20 << 20)}) == SaveFault::kTotal);
	Check("a refused large value leaves nothing", !Get("game", "big").value);

	const fs::path file = root / "values/67616d65/78";
	{
		std::fstream changed(file, std::ios::in | std::ios::out | std::ios::binary);
		changed.seekp(-1, std::ios::end);
		changed.put('9');
	}
	Check("a changed byte is found", Get("game", "x").fault == SaveFault::kDamaged);
	std::ofstream(file, std::ios::trunc).close();
	Check("an empty file is damaged", Get("game", "x").fault == SaveFault::kDamaged);
	{
		// A well-formed file whose text bytes are not UTF-8 is damaged, not text.
		const uint8_t bad[] = {0xc0, 0xaf};
		uint8_t head[16] = {'N', '3', 'D', 'S', 1, 1, 0, 0};
		const uint32_t length = sizeof bad;
		for (int i = 0; i < 4; ++i) head[8 + i] = static_cast<uint8_t>(length >> (8 * i));
		const uint8_t flag = 1;
		uint32_t check = crc32(0, &flag, 1);
		check = crc32(check, bad, sizeof bad);
		for (int i = 0; i < 4; ++i) head[12 + i] = static_cast<uint8_t>(check >> (8 * i));
		std::ofstream raw(root / "values/67616d65/696e76616c6964", std::ios::binary);
		raw.write(reinterpret_cast<const char*>(head), sizeof head);
		raw.write(reinterpret_cast<const char*>(bad), sizeof bad);
	}
	Check("invalid UTF-8 text is damaged", Get("game", "invalid").fault == SaveFault::kDamaged);
	fs::remove(root / "values/67616d65/696e76616c6964");
	Check("a damaged value can be replaced",
		Set("game", "x", Text("new")) == SaveFault::kNone && Holds("game", "x", Text("new")));

	const fs::path folder = file.parent_path();
	fs::permissions(folder, fs::perms::none);
	Check("a read that fails is no missing value", Get("game", "x").fault == SaveFault::kStorage);
	Check("a write that fails says so", Set("game", "x", Text("no")) == SaveFault::kStorage);
	fs::permissions(folder, fs::perms::owner_all);
	Check("the value before is still there", Holds("game", "x", Text("new")));

	Check("a value can be deleted", Delete("game", "x") == SaveFault::kNone);
	Check("a deleted value is gone",
		Get("game", "x").fault == SaveFault::kNone && !Get("game", "x").value);
	Check("a second delete is no fault", Delete("game", "x") == SaveFault::kNone);
	Check("a value for the next process is kept", Set("game", "held", Filled(kHeld)) == SaveFault::kNone);
	// A process that ended in the middle of a write leaves such a file.
	std::ofstream(root / "scratch" / kOldPart) << "half";
	std::puts("passed");
}

/** Holds a new process to the values of the one before, and to the room that they leave. */
void CheckAgain(const fs::path& root) {
	uint64_t held = 0;
	for (const std::string& store : {std::string("game"), std::string("..")})
		for (const std::string& name : Names(store)) held += Get(store, name).value->bytes.size();
	Check("the values are there", held > kHeld && Holds("game", "held", Filled(kHeld)));
	Check("what an ended process left is gone", !fs::exists(root / "scratch" / kOldPart));
	const uint64_t room = (20 << 20) - held;
	uint64_t left = room;
	uint32_t rest = 0;
	while (left > 0) {
		const uint64_t chunk = left > (4 << 20) ? (4 << 20) : left;
		Check("the rest of the room is there",
			Set("game", "rest" + std::to_string(rest++), Filled(chunk)) == SaveFault::kNone);
		left -= chunk;
	}
	Check("a byte past the total is refused",
		Set("game", "over", Filled(1)) == SaveFault::kTotal);
	std::puts("passed");
}

/** Saves the numbers after the one in the folder, without end or just the next one. */
void Write(bool once) {
	const std::optional<uint32_t> found = Found();
	if (!found) {
		std::puts("damaged");
		return;
	}
	for (uint32_t number = *found + 1;; ++number) {
		if (Set("game", "progress", Numbered(number)) != SaveFault::kNone) {
			std::puts("refused");
			return;
		}
		std::printf("%u\n", number);
		std::fflush(stdout);
		// Any later write would also put this one's name on the disk.
		while (once) std::this_thread::sleep_for(std::chrono::hours(1));
	}
}

} // namespace

int main(int argc, char** argv) {
	if (argc != 3) return 2;
	const std::string mode = argv[1];
	const fs::path root = argv[2];
	SaveFiles::App().UseFolders(root / "values", root / "scratch");
	if (mode == "check") CheckAnswers(root);
	if (mode == "again") CheckAgain(root);
	if (mode == "write" || mode == "once") Write(mode == "once");
	if (mode == "read") {
		const std::optional<uint32_t> found = Found();
		std::puts(found ? std::to_string(*found).c_str() : "damaged");
	}
	std::fflush(stdout);
	// The writer's thread never ends, so the process ends without waiting for it.
	std::_Exit(0);
}
