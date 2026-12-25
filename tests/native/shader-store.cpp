// Checks the rules of the store that keeps compiled shaders between the starts of an app: what it
// keeps, when it writes, and how its guard acts on a driver that fails on its own old code. The store
// works on real files here, with a clock that the test sets.

#include "process_record.h"
#include "webgpu/shader_store.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#include <csignal>
#include <sys/file.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

namespace {

using null3d::host::webgpu::ProcessEnd;
using null3d::host::webgpu::ShaderStore;
using null3d::host::webgpu::ShaderStoreMode;
using null3d::host::webgpu::ShaderStoreSettings;
namespace fs = std::filesystem;

int g_failures = 0;

void Check(bool ok, const std::string& what) {
	if (ok) return;
	std::fprintf(stderr, "shader store: %s\n", what.c_str());
	++g_failures;
}

constexpr int64_t kSecond = 1000;

// A phone with one installed app, and its starts one after the other.
class Phone {
public:
	Phone() {
		static int number = 0;
		settings.folder = (fs::temp_directory_path() /
			("null3d-shader-store-" + std::to_string(::getpid()) + "-" + std::to_string(++number)) / "shaders").string();
		settings.library = "library 1";
		settings.system = "system 1";
		settings.how_ended = [this](int64_t process, int64_t after) {
			asked_process = process;
			asked_after = after;
			return ended;
		};
		settings.log = [this](const std::string& line) {
			std::lock_guard<std::mutex> lock(log_mutex);
			log += line + "\n";
		};
		settings.now_ms = [this] { return now.load(); };
	}
	~Phone() {
		store.reset();
		fs::remove_all(fs::path(settings.folder).parent_path());
	}

	void Start(bool readNothing = false) {
		store.reset();
		log.clear();
		store = std::make_unique<ShaderStore>(settings);
		if (readNothing) store->ReadNothing();
		NewDevice();
	}
	// The process is gone without any word to the store.
	void End(ProcessEnd how = ProcessEnd::Harmless) {
		store.reset();
		ended = how;
	}
	void NewDevice() { device = store->AddDevice(); }

	// Dawn's two calls for one piece.
	std::string Load(const std::string& key) {
		if (device == nullptr) return {};
		const auto* bytes = reinterpret_cast<const uint8_t*>(key.data());
		const size_t size = store->Load(device, bytes, key.size(), nullptr, 0);
		if (size == 0) return {};
		std::string piece(size, '\0');
		const size_t got = store->Load(device, bytes, key.size(), reinterpret_cast<uint8_t*>(piece.data()), size);
		return got == size ? piece : std::string();
	}
	void Make(const std::string& key, const std::string& piece) {
		if (device == nullptr) return;
		store->Store(
			reinterpret_cast<const uint8_t*>(key.data()), key.size(),
			reinterpret_cast<const uint8_t*>(piece.data()), piece.size());
	}
	// Takes a piece from the store or compiles it, as Dawn does. Returns true when it was there.
	bool Use(const std::string& key, size_t size = 1000) {
		const std::string piece = Piece(key, size), found = Load(key);
		if (found.empty()) Make(key, piece);
		else Check(found == piece, "the store gave another piece for " + key);
		return !found.empty();
	}
	static std::string Piece(const std::string& key, size_t size) {
		std::string piece;
		while (piece.size() < size) piece += key + ";";
		piece.resize(size);
		return piece;
	}

	void Wait(int64_t ms, size_t open_builds = 0) {
		for (const int64_t end = now + ms; now < end; now += 250) store->Tick(open_builds);
		store->Settle();
	}
	// Hands a picture over, which the GPU finishes.
	void Picture() {
		int64_t handed = 0;
		if (store->WantsPicture(&handed)) store->PictureFinished(device, handed);
		store->Settle();
	}
	// Draws a picture with this many pixels in all its passes.
	void Draw(uint64_t pixels) {
		device->Draws(pixels);
		device->PictureEnds();
		Picture();
	}
	bool Refuse(const std::string& pipeline) { return store->PipelineRefused(device, ShaderStore::NumberOf(pipeline)); }
	void Build(const std::string& pipeline) { store->PipelineBuilt(device, ShaderStore::NumberOf(pipeline)); }
	void ComeToRest() {
		Wait(11 * kSecond);
		Picture();
	}
	void Leave() {
		store->Paused();
		store->Stopped();
		store->Settle();
	}
	// One whole start with these pieces. Returns how many of them were there.
	int Play(const std::vector<std::string>& keys) {
		Start();
		int found = 0;
		for (const std::string& key : keys) found += Use(key) ? 1 : 0;
		Picture();
		ComeToRest();
		Leave();
		End();
		return found;
	}

	fs::path File(const char* name) const { return fs::path(settings.folder) / name; }
	bool Has(const char* name) const { return fs::exists(File(name)); }
	std::string Read(const char* name) const {
		std::ifstream in(File(name), std::ios::binary);
		return {std::istreambuf_iterator<char>(in), {}};
	}
	void Put(const char* name, const std::string& bytes) const {
		std::ofstream(File(name), std::ios::binary) << bytes;
	}
	bool Logged(const std::string& text) {
		std::lock_guard<std::mutex> lock(log_mutex);
		return log.find(text) != std::string::npos;
	}
	size_t Count(const std::string& text) {
		std::lock_guard<std::mutex> lock(log_mutex);
		size_t count = 0;
		for (size_t at = log.find(text); at != std::string::npos; at = log.find(text, at + 1)) ++count;
		return count;
	}

	ShaderStoreSettings settings;
	std::atomic<int64_t> now{1'000'000};
	ProcessEnd ended = ProcessEnd::Harmless;
	int64_t asked_process = 0;
	int64_t asked_after = 0;
	std::mutex log_mutex;
	std::string log;
	std::unique_ptr<ShaderStore> store;
	ShaderStore::Reader* device = nullptr;
};

void TestRoundTrip() {
	Phone phone;
	Check(phone.Play({"a", "b"}) == 0, "an empty store gave a piece");
	Check(phone.Play({"a", "b", "c"}) == 2, "the second start did not get its old pieces");
	Check(phone.Logged("2 pieces read, 1 new"), "only the new piece is new");
	Check(phone.Play({"a", "b", "c"}) == 3, "the third start compiled again");
	Check(phone.Count("wrote") == 0, "a start without a new piece wrote the file");
	phone.Start();
	Check(phone.Logged("on, 3 pieces"), "the log does not name the store's state at the start");
	// Less room than the piece needs: nothing is copied.
	uint8_t little[10] = {};
	const auto* key = reinterpret_cast<const uint8_t*>("a");
	Check(phone.store->Load(phone.device, key, 1, nullptr, 0) == 1000, "the size of a piece is wrong");
	Check(phone.store->Load(phone.device, key, 1, little, sizeof little) == 0, "a piece went into too little room");
	Check(little[0] == 0, "a part of a piece was copied");
}

void TestDamage() {
	Phone phone;
	phone.Play({"a", "b", "c"});
	const std::string good = phone.Read("shaders.bin");
	const auto refused = [&](const std::string& bytes, const std::string& what) {
		phone.Put("shaders.bin", bytes);
		phone.Start();
		Check(!phone.Use("a") && !phone.Use("b") && !phone.Use("c"), what + ": a piece was read");
		Check(phone.Logged("on and empty"), what + ": the log does not say so");
		phone.Picture();
		phone.ComeToRest();
		phone.Leave();
		phone.End();
		Check(phone.Play({"a", "b", "c"}) == 3, what + ": the file was not written anew");
	};
	// Every byte of the head, the table and its check sum.
	for (size_t at = 0; at < 56 + 3 * 32 + 16; at += 5) {
		std::string bytes = good;
		bytes[at] = static_cast<char>(bytes[at] ^ 0x41);
		refused(bytes, "byte " + std::to_string(at) + " changed");
	}
	for (const size_t size : {size_t{0}, size_t{1}, size_t{56}, size_t{72}, size_t{100}, size_t{168}, good.size() - 1})
		refused(good.substr(0, size), "cut off at " + std::to_string(size));
	refused(good + "x", "a byte too many");
	// Whole files of pseudo-random bytes, the same on every run, of lengths around the real file.
	uint64_t state = 0x9e3779b97f4a7c15ULL;
	const auto next = [&state]() {
		state ^= state << 13;
		state ^= state >> 7;
		state ^= state << 17;
		return state;
	};
	for (int round = 0; round < 12; ++round) {
		const size_t size = static_cast<size_t>(next() % (good.size() + 64));
		std::string bytes(size, '\0');
		for (char& byte : bytes) byte = static_cast<char>(next());
		refused(bytes, "random bytes " + std::to_string(round));
	}

	// A whole piece under the entry of another key: its own hash stands in front of it.
	std::string swapped = good;
	const size_t first = 56 + 3 * 32 + 16, piece = 16 + 1000;
	std::swap_ranges(swapped.begin() + first, swapped.begin() + first + piece, swapped.begin() + first + piece);
	phone.Put("shaders.bin", swapped);
	phone.Start();
	Check(phone.Load("a").empty() && phone.Load("b").empty(), "a piece came under another key");
	Check(!phone.Load("c").empty(), "a whole piece was refused");
}

void TestOtherLibraryOrSystem() {
	for (const bool library : {true, false}) {
		Phone phone;
		phone.Play({"a"});
		(library ? phone.settings.library : phone.settings.system) = "another";
		phone.Start();
		Check(phone.Logged("the graphics library or the system is new"), "the log does not name the change");
		Check(!phone.Use("a"), "a piece of another library or system was read");
		phone.End();
		// Without the guard file, the store's own head must say it.
		Phone bare;
		bare.Play({"a"});
		fs::remove(bare.File("guard"));
		(library ? bare.settings.library : bare.settings.system) = "another";
		bare.Start();
		Check(!bare.Use("a"), "the head of the file was not compared");
	}
}

void TestLeftFiles() {
	Phone phone;
	phone.Play({"a"});
	phone.Put("shaders.new", "half a file");
	phone.Put("guard.new", "half a guard");
	Check(phone.Play({"a"}) == 1, "a file left beside the store harmed it");
	Check(!phone.Has("shaders.new") && !phone.Has("guard.new"), "a left file stayed");
	// A guard that cannot be read says nothing good about the file.
	const std::string guard = phone.Read("guard"), file = phone.Read("shaders.bin");
	for (size_t at = 0; at < guard.size(); ++at) {
		std::string bytes = guard;
		bytes[at] = static_cast<char>(bytes[at] ^ 1);
		phone.Put("guard", bytes);
		phone.Put("shaders.bin", file);
		phone.Start();
		Check(!phone.Use("a") && phone.Logged("the guard file was damaged"), "a guard with a changed byte was trusted at " + std::to_string(at));
		phone.End();
	}
}

// Android may delete the cache folder while the app runs.
void TestDeletedFolder() {
	Phone phone;
	phone.Start();
	phone.Use("a");
	phone.Picture();
	fs::remove_all(phone.settings.folder);
	phone.ComeToRest();
	Check(phone.Count("wrote") == 1, "a deleted folder ended the writes");
	phone.End();
	Check(phone.Play({"a"}) == 1, "a deleted folder was not made again");
}

// A disk that takes no more than this many bytes for each file.
void TestFullDisk() {
	Phone phone;
	phone.Play({"a"});
	const std::string before = phone.Read("shaders.bin");
	rlimit usual{};
	getrlimit(RLIMIT_FSIZE, &usual);
	std::signal(SIGXFSZ, SIG_IGN);
	phone.Start();
	phone.Use("a");
	phone.Use("b", 100'000);
	phone.Picture();
	const rlimit small{20'000, usual.rlim_max};
	setrlimit(RLIMIT_FSIZE, &small);
	phone.ComeToRest();
	phone.Use("c");
	phone.Leave();
	setrlimit(RLIMIT_FSIZE, &usual);
	Check(phone.Read("shaders.bin") == before, "a full disk harmed the old file");
	Check(!phone.Has("shaders.new"), "a full disk left a half file");
	Check(phone.Count("no more writes in this start") == 1, "a full disk was not named once");
}

void TestTwoProcesses() {
	Phone phone;
	phone.Play({"a"});
	phone.Start();
	phone.Use("a");
	const std::string guard = phone.Read("guard");
	// flock holds for one opening of the file, so a second store in this process meets the same lock.
	Phone second;
	const std::string own = second.settings.folder;
	second.settings.folder = phone.settings.folder;
	second.Start();
	Check(second.device == nullptr, "a second process got the store");
	Check(second.Logged("another process"), "the log does not name the other process");
	Check(phone.Read("guard") == guard, "a second process changed the mark of a living one");
	second.store.reset();
	second.settings.folder = own;

	// Two devices of one process share the pieces, and a piece made here needs no mark.
	Phone two;
	two.Start();
	two.Use("a");
	two.NewDevice();
	Check(!two.Load("a").empty(), "the second device compiled again");
	Check(!two.device->read_old, "a piece of this process counts as old");
	// The same when the piece comes from the file that this process wrote.
	two.Picture();
	two.ComeToRest();
	Check(two.Count("wrote") == 1, "the rest brought no write");
	two.NewDevice();
	Check(!two.Load("a").empty() && !two.device->read_old, "a written piece of this process counts as old");
	two.End(ProcessEnd::LikeADriverFault);
	two.Start();
	Check(two.Count("drop") == 0, "a start that read nothing old left a mark");
}

void TestMark() {
	const auto loading = [](Phone& phone) {
		phone.Play({"a", "b"});
		phone.Start();
		Check(phone.Use("a"), "no piece to read");
	};
	// The mark stands before the first piece goes to the driver.
	{
		Phone phone;
		loading(phone);
		phone.End(ProcessEnd::LikeADriverFault);
		phone.Start();
		Check(phone.asked_process == ::getpid(), "the system was asked about another process");
		Check(phone.asked_after > 1'600'000'000'000, "the mark has no time");
		Check(phone.Logged("before its first picture, by a crash"), "the log does not name the crash");
		Check(!phone.Use("a"), "a piece was read after a crash");
		phone.End();
		phone.Start();
		Check(phone.Logged("on and empty"), "the mark was not removed");
	}
	{
		Phone phone;
		loading(phone);
		phone.Picture();
		phone.End(ProcessEnd::LikeADriverFault);
		phone.Start();
		Check(phone.Logged("after its first picture, by a crash"), "a crash after the first picture went unseen");
		Check(!phone.Use("a"), "a piece was read after a later crash");
	}
	// A later scene reads again after the first one came to rest.
	{
		Phone phone;
		loading(phone);
		phone.Picture();
		phone.ComeToRest();
		phone.End(ProcessEnd::LikeADriverFault);
		phone.Start();
		Check(phone.Use("a"), "a crash long after the load dropped the file");
		phone.Picture();
		phone.ComeToRest();
		phone.Use("b");
		phone.End(ProcessEnd::LikeADriverFault);
		phone.Start();
		Check(!phone.Use("a"), "a crash in a later scene went unseen");
	}
	// The scene is not at rest while a pipeline is built or while the last picture came before it.
	{
		Phone phone;
		loading(phone);
		phone.Picture();
		phone.Wait(60 * kSecond, 1);
		phone.Picture();
		phone.Wait(9 * kSecond);
		phone.Picture();
		phone.End(ProcessEnd::LikeADriverFault);
		phone.Start();
		Check(!phone.Use("a"), "the mark went while the driver still worked");
	}
	// A picture that a slow GPU finishes after the quiet time, but that came before it, proves nothing.
	{
		Phone phone;
		phone.Play({"a"});
		phone.Start();
		int64_t handed = 0;
		Check(phone.store->WantsPicture(&handed), "the first picture is not watched");
		phone.Use("a");
		phone.Wait(11 * kSecond);
		phone.store->PictureFinished(phone.device, handed);
		phone.store->Settle();
		phone.End(ProcessEnd::LikeADriverFault);
		phone.Start();
		Check(!phone.Use("a"), "a picture from before the last piece took the mark away");
	}
	for (const ProcessEnd end : {ProcessEnd::NotKept, ProcessEnd::NotFound, ProcessEnd::Harmless}) {
		Phone phone;
		loading(phone);
		phone.End(end);
		phone.Start();
		Check(phone.Use("a") == (end == ProcessEnd::Harmless), "an end of kind " + std::to_string(static_cast<int>(end)) + " was judged wrongly");
	}
	// In the back there is no mark, and it comes again with the app.
	{
		Phone phone;
		loading(phone);
		phone.Picture();
		phone.Leave();
		phone.End(ProcessEnd::LikeADriverFault);
		phone.Start();
		Check(phone.Use("a"), "an end in the back dropped the file");
		phone.Picture();
		phone.Leave();
		phone.store->Resumed();
		phone.store->Settle();
		phone.End(ProcessEnd::LikeADriverFault);
		phone.Start();
		Check(!phone.Use("a"), "a crash after the return went unseen");
	}
	// Without a mark nothing is read.
	{
		Phone phone;
		phone.Play({"a"});
		phone.Start();
		fs::create_directory(phone.File("guard.new"));
		Check(phone.Load("a").empty(), "a piece was read without a mark");
		Check(phone.Logged("the guard file cannot be written"), "the log does not name the missing mark");
		fs::remove(phone.File("guard.new"));
	}
}

void TestStartsLeftWithoutPicture() {
	Phone phone;
	phone.Play({"a"});
	const auto leave = [&] {
		phone.Start();
		const bool found = phone.Use("a");
		phone.Leave();
		phone.End();
		return found;
	};
	Check(leave(), "no piece to read");
	phone.Play({"a"});
	Check(leave() && leave(), "a picture between two left starts did not clear the note");
	phone.Start();
	Check(!phone.Use("a"), "two starts left without a picture kept the file");
	phone.End();

	// To the back and forth in one start is one start, and a return with a picture is none.
	Phone once;
	once.Play({"a"});
	once.Start();
	once.Use("a");
	for (int i = 0; i < 3; ++i) {
		once.Leave();
		once.store->Resumed();
	}
	once.Leave();
	once.End();
	once.Start();
	Check(once.Use("a"), "one start counted more than once");
	once.Leave();
	once.store->Resumed();
	once.Picture();
	once.Leave();
	once.End();
	once.Start();
	Check(once.Use("a"), "a start that showed a picture after its return counted");
}

void TestDropsAndForgiving() {
	Phone phone;
	const auto crash = [&] {
		phone.Play({"a"});
		phone.Start();
		phone.Use("a");
		phone.End(ProcessEnd::LikeADriverFault);
	};
	crash();
	crash();
	phone.Start();
	Check(phone.device == nullptr && phone.Logged("off until the graphics library or the system is new"), "two drops left the store on");
	phone.End();
	phone.Start();
	Check(phone.device == nullptr, "the store came back by itself");
	phone.settings.system = "system 2";
	phone.End();
	crash();
	phone.Start();
	Check(phone.device != nullptr, "the count did not begin again with a new system");
	phone.End();

	for (const int good : {9, 10}) {
		Phone calm;
		calm.Play({"a"});
		calm.Start();
		calm.Use("a");
		calm.End(ProcessEnd::LikeADriverFault);
		calm.Play({"a"});
		for (int i = 0; i < good; ++i) Check(calm.Play({"a"}) == 1, "a good start found no piece");
		calm.Start();
		calm.Use("a");
		calm.End(ProcessEnd::LikeADriverFault);
		calm.Start();
		Check((calm.device != nullptr) == (good == 10), std::to_string(good) + " good starts were judged wrongly");
	}
	// A start that read and did not come to rest breaks the row.
	Phone broken;
	broken.Play({"a"});
	broken.Start();
	broken.Use("a");
	broken.End(ProcessEnd::LikeADriverFault);
	broken.Play({"a"});
	for (int i = 0; i < 10; ++i) {
		if (i == 5) {
			broken.Start();
			broken.Use("a");
			broken.End();
		}
		broken.Play({"a"});
	}
	broken.Start();
	broken.Use("a");
	broken.End(ProcessEnd::LikeADriverFault);
	broken.Start();
	Check(broken.device == nullptr, "good starts counted that were not in a row");
}

void TestLostDevice() {
	for (const bool refused : {false, true}) {
		const std::string what = refused ? "a refused pipeline" : "a lost GPU";
		const auto fail = [&](Phone& phone) {
			if (refused) Check(phone.Refuse("rock"), what + " did not ask for a new device");
			phone.store->DeviceLost(phone.device);
		};
		const auto fail_again = [&](Phone& phone) {
			if (refused) Check(!phone.Refuse("rock"), what + " asked for a second new device");
			else phone.store->DeviceLost(phone.device);
		};
		const auto work = [&](Phone& phone) {
			if (refused) phone.Build("rock");
			phone.Wait(kSecond);
			phone.Picture();
			phone.ComeToRest();
		};
		// The next device works: the pieces were the cause.
		Phone phone;
		phone.Play({"a", "b"});
		phone.Start();
		phone.Use("a");
		phone.Picture();
		fail(phone);
		Check(phone.Has("shaders.bin"), what + ": the file went before its proof");
		phone.NewDevice();
		Check(!phone.Use("a") && !phone.Use("b"), what + ": the next device got a piece");
		phone.Picture();
		Check(phone.Has("shaders.bin"), what + ": the proof came too early");
		work(phone);
		Check(!phone.Has("shaders.bin"), what + ": the file stayed after its proof");
		phone.Leave();
		phone.End();
		phone.Start();
		Check(phone.device != nullptr && !phone.Use("a"), what + ": the next start did not begin empty");

		// The next device is lost too: the store was not the cause.
		Phone weak;
		weak.Play({"a"});
		weak.Start();
		weak.Use("a");
		fail(weak);
		weak.NewDevice();
		fail_again(weak);
		weak.NewDevice();
		Check(weak.device == nullptr, what + ": the store came back in the same process");
		weak.End();
		weak.Start();
		Check(weak.Use("a"), what + ": the file went though it was not the cause");

		// The app is closed before the proof: the next start reads nothing and decides.
		for (const bool works : {true, false}) {
			Phone closed;
			closed.Play({"a"});
			closed.Start();
			closed.Use("a");
			fail(closed);
			closed.End();
			closed.Start();
			Check(!closed.Use("a"), what + ": the next start read the suspected pieces");
			if (works) work(closed);
			else fail_again(closed);
			closed.End();
			closed.Start();
			Check(closed.Use("a") == !works, what + ": the next start decided wrongly");
		}
	}
	// Without an old piece the store has no part in it.
	Phone fresh;
	fresh.Start();
	fresh.Use("a");
	Check(!fresh.Refuse("rock"), "a refused pipeline without old pieces asked for a new device");
	fresh.store->DeviceLost(fresh.device);
	fresh.NewDevice();
	Check(!fresh.Load("a").empty(), "a lost GPU without old pieces switched the store off");
}

// The next device proves something only when it did the work of the one that failed.
void TestSameWork() {
	const auto lose = [](Phone& phone, uint64_t pixels) {
		phone.Play({"a", "b", "c"});
		phone.Start();
		for (const char* key : {"a", "a", "b", "c"}) phone.Use(key);
		phone.Draw(pixels);
		phone.store->DeviceLost(phone.device);
		phone.NewDevice();
	};
	// A pause of the load is no rest, and the GPU is lost again when the rest of the scene comes.
	{
		Phone phone;
		lose(phone, 1000);
		phone.Use("a");
		phone.Use("a");
		phone.Draw(1000);
		phone.ComeToRest();
		Check(phone.Has("shaders.bin"), "a pause of the load took the file");
		Check(phone.Logged("it asked for 1 pieces and drew 1000 pixels"), "the log does not say why nothing is decided");
		phone.Use("b");
		phone.Use("c");
		phone.store->DeviceLost(phone.device);
		phone.End();
		phone.Start();
		Check(phone.Use("a"), "the file went for a GPU that is lost without it too");
	}
	// The same pause, and then the whole scene works.
	{
		Phone phone;
		lose(phone, 1000);
		phone.Use("a");
		phone.Draw(1000);
		phone.ComeToRest();
		for (const char* key : {"b", "c"}) phone.Use(key);
		phone.ComeToRest();
		Check(!phone.Has("shaders.bin"), "the whole scene without old pieces proved nothing");
	}
	// Smaller pictures may be the reason that the GPU lives.
	{
		Phone phone;
		lose(phone, 1000);
		for (const char* key : {"a", "b", "c"}) phone.Use(key);
		phone.Draw(500);
		phone.ComeToRest();
		phone.Wait(2 * kSecond);
		phone.Draw(890);
		Check(phone.Has("shaders.bin"), "a smaller picture took the file");
		phone.Wait(2 * kSecond);
		phone.Draw(900);
		Check(!phone.Has("shaders.bin"), "a picture of nearly the same size proved nothing");
	}
	// The picture that the GPU was lost in counts, though it never ended.
	{
		Phone phone;
		phone.Play({"a"});
		phone.Start();
		phone.Use("a");
		phone.Draw(10);
		phone.device->Draws(1000);
		phone.store->DeviceLost(phone.device);
		phone.NewDevice();
		phone.Use("a");
		phone.Draw(10);
		phone.ComeToRest();
		Check(phone.Has("shaders.bin"), "the picture that lost the GPU was not counted");
	}
	// A start that the player leaves before any picture looks for nothing, so it does not count.
	{
		Phone phone;
		lose(phone, 1000);
		for (int start = 1; start <= 6; ++start) {
			phone.End();
			phone.Start();
			phone.Use("a");
		}
		Check(phone.Has("shaders.bin"), "starts without a picture ended the doubt");
	}
	// Starts that never do the same work end the doubt with a new file.
	{
		Phone phone;
		lose(phone, 1000);
		for (int start = 1; start <= 4; ++start) {
			phone.End();
			phone.Start();
			Check(phone.Has("shaders.bin") == (start < 4), "start " + std::to_string(start) + " after the failure kept or dropped the file wrongly");
			phone.Use("a");
			phone.Draw(10);
			phone.ComeToRest();
		}
		Check(phone.Logged("drop 1: the starts without old pieces did not show the cause"), "the log does not name the end of the doubt");
		phone.End();
		phone.Start();
		Check(phone.Use("a"), "the new file was not used");
	}
}

// The GPU is lost after the scene came to rest once. The same process still finds the cause.
void TestLostAfterRest() {
	for (const int kind : {0, 1, 2, 3}) {
		const bool works = kind % 2 == 0, reads_more = kind >= 2;
		Phone phone;
		phone.Play({"a", "b"});
		phone.Start();
		phone.Use("a");
		phone.Picture();
		phone.ComeToRest();
		if (reads_more) phone.Use("b");
		phone.store->DeviceLost(phone.device);
		phone.NewDevice();
		phone.Use("a");
		phone.Use("b");
		phone.Picture();
		if (!works) phone.store->DeviceLost(phone.device);
		phone.ComeToRest();
		Check(phone.Has("shaders.bin") != works, "a loss after the first rest was judged wrongly");
	}
}

// Under a dialog the app loads on, and a crash there is a crash of the load.
void TestDialog() {
	Phone phone;
	for (int start = 1; start <= 2; ++start) {
		phone.Play({"a", "b"});
		phone.Start();
		phone.Use("a");
		phone.store->Paused();
		phone.store->Settle();
		Check(phone.Use("b"), "no piece under a dialog");
		phone.End(ProcessEnd::LikeADriverFault);
		phone.Start();
		Check(phone.Logged("drop " + std::to_string(start)), "a crash under a dialog went unseen");
		phone.End();
	}
	phone.Start();
	Check(phone.device == nullptr, "two crashes under a dialog left the store on");

	// The first old piece comes under the dialog.
	Phone late;
	late.Play({"a"});
	late.Start();
	late.store->Paused();
	late.Use("a");
	late.End(ProcessEnd::LikeADriverFault);
	late.Start();
	Check(!late.Use("a"), "a piece under a dialog was read without a mark");

	// Out of sight no old piece goes to the driver, and the mark stays away.
	Phone hidden;
	hidden.Play({"a", "b"});
	hidden.Start();
	hidden.Use("a");
	hidden.Picture();
	hidden.Leave();
	Check(hidden.Load("b").empty(), "an old piece was read out of sight");
	hidden.End(ProcessEnd::LikeADriverFault);
	hidden.Start();
	Check(hidden.Use("a"), "an end out of sight dropped the file");
	hidden.Leave();
	hidden.store->Resumed();
	Check(!hidden.Load("b").empty(), "no old piece after the return");
}

// A pipeline that the driver refuses in any case is no reason to doubt the old pieces.
void TestPipelineRefusedAnyway() {
	Phone phone;
	phone.Start();
	phone.Use("a");
	Check(!phone.Refuse("rock"), "a refusal without old pieces asked for a new device");
	phone.Picture();
	phone.ComeToRest();
	phone.Leave();
	phone.End();
	phone.Start();
	Check(phone.Use("a"), "no piece to read");
	Check(!phone.Refuse("rock"), "the same refusal asked for a new device in the next start");
	Check(!phone.Load("a").empty(), "the same refusal switched the store off");
	// Another pipeline that fails now was good without old pieces.
	Check(phone.Refuse("water"), "a refusal of another pipeline was not doubted");
	phone.End();

	// The engine tries a refused pipeline again on the same device. A driver that always builds it then is
	// known for one refusal, and a second one on a device with old pieces is new.
	for (const bool works : {true, false}) {
		Phone again;
		again.Start();
		again.Use("a");
		again.Refuse("rock");
		again.Build("rock");
		again.Picture();
		again.ComeToRest();
		again.Leave();
		again.End();
		again.Start();
		again.Use("a");
		Check(!again.Refuse("rock"), "the known first refusal was doubted");
		Check(again.Refuse("rock"), "a second refusal that only a device with old pieces met was not doubted");
		again.store->DeviceLost(again.device);
		again.NewDevice();
		Check(!again.Refuse("rock") && again.Has("shaders.bin"), "the known first refusal gave an answer");
		if (works) again.Build("rock");
		else again.Refuse("rock");
		again.Wait(kSecond);
		again.Picture();
		Check(again.Has("shaders.bin") == !works, "the second try was judged wrongly");
		again.End();
		again.Start();
		again.Use("a");
		if (!works) Check(!again.Refuse("rock") && !again.Refuse("rock"), "two known refusals were doubted");
	}

	// Two refusals are new with old pieces, and the next device meets both too.
	Phone changed;
	changed.Play({"a"});
	changed.Start();
	changed.Use("a");
	Check(changed.Refuse("rock"), "a first refusal after old pieces was not doubted");
	Check(!changed.Refuse("water"), "the device that ends asked for another one");
	changed.store->DeviceLost(changed.device);
	changed.NewDevice();
	changed.Build("grass");
	Check(!changed.Refuse("rock"), "the second refusal asked for a third device");
	Check(!changed.Refuse("water"), "a second pipeline asked for a third device");
	changed.Picture();
	changed.ComeToRest();
	changed.Leave();
	changed.End();
	changed.Start();
	Check(changed.Use("a"), "the file went for a pipeline that is refused in any case");
	Check(!changed.Refuse("rock") && !changed.Refuse("water"), "the app restarts its GPU in each start");
	changed.End();

	// Neither a rest, nor a lost GPU, nor another pipeline says anything about the refused one.
	Phone open;
	open.Play({"a"});
	open.Start();
	open.Use("a");
	open.Refuse("rock");
	open.store->DeviceLost(open.device);
	open.NewDevice();
	open.Use("a");
	open.Build("water");
	Check(!open.Refuse("grass"), "another pipeline asked for a third device");
	open.Picture();
	open.ComeToRest();
	open.store->DeviceLost(open.device);
	open.End();
	open.Start();
	Check(!open.Use("a") && open.Logged("made the driver refuse a pipeline"), "the doubt about a pipeline ended without its answer");
	open.Picture();
	open.Build("rock");
	open.Picture();
	Check(open.Has("shaders.bin"), "a picture from before the build's end proved the build");
	open.Wait(kSecond);
	open.Picture();
	Check(!open.Has("shaders.bin"), "the pipeline that works without old pieces proved nothing");

	// Dawn ends the open builds of a lost GPU without an error, so the pipeline counts as built only when a
	// later picture is finished on the same device.
	Phone gone;
	gone.Play({"a"});
	gone.Start();
	gone.Use("a");
	gone.Refuse("rock");
	gone.store->DeviceLost(gone.device);
	gone.NewDevice();
	gone.Picture();
	gone.Build("rock");
	gone.Wait(kSecond);
	int64_t handed = 0;
	Check(gone.store->WantsPicture(&handed), "no picture was asked for after the build");
	gone.store->PictureLost();
	Check(gone.Has("shaders.bin"), "a picture of a lost GPU proved a build");
	gone.store->DeviceLost(gone.device);
	// The open builds end after the loss.
	gone.Build("rock");
	gone.NewDevice();
	gone.Wait(kSecond);
	gone.Picture();
	Check(gone.Has("shaders.bin"), "the picture of another device proved the build of a lost one");
	Check(!gone.store->WantsPicture(&handed), "pictures are asked for after the device of the build is gone");
	Check(!gone.Refuse("rock"), "the second refusal asked for another device");
	Check(gone.Logged("the same pipeline was refused without old pieces too"), "the refusal after a lost GPU acquitted nothing");
	gone.End();

	// A game that makes the same material again and again meets more refusals in one start than in another.
	Phone often;
	often.Start();
	often.Use("a");
	for (int i = 0; i < 2; ++i) often.Refuse("rock");
	often.Picture();
	often.ComeToRest();
	often.Leave();
	often.End();
	for (int start = 0; start < 3; ++start) {
		often.Start();
		Check(often.Use("a"), "the file went for a pipeline that is refused always");
		for (int i = 0; i < 6; ++i) Check(!often.Refuse("rock"), "a pipeline that is refused always was doubted");
		often.Picture();
		often.End();
	}

	using Store = ShaderStore;
	Check(Store::IsRefusal("CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN\n    at Check") &&
			Store::IsRefusal("CreateComputePipelines failed with VK_ERROR_INITIALIZATION_FAILED"), "a refusal was not known");
	for (const char* other : {"CreateGraphicsPipelines failed with VK_ERROR_DEVICE_LOST",
			 "CreateGraphicsPipelines failed with VK_ERROR_OUT_OF_HOST_MEMORY",
			 "CreateComputePipelines failed with VK_ERROR_OUT_OF_DEVICE_MEMORY", "A valid external Instance reference no longer exists."})
		Check(!Store::IsRefusal(other), std::string("no refusal, but taken for one: ") + other);
}

void TestWhenItWrites() {
	Phone phone;
	phone.Start();
	for (int i = 0; i < 10; ++i) phone.Use("small " + std::to_string(i));
	phone.Wait(30 * kSecond, 1);
	Check(phone.Count("wrote") == 0, "a few small pieces were written while the scene loads");
	phone.Use("large", 600'000);
	phone.Wait(kSecond, 1);
	Check(phone.Count("while the scene loads") == 1, "a large piece was not written while the scene loads");
	phone.Use("large 2", 600'000);
	phone.Wait(18 * kSecond, 1);
	Check(phone.Count("wrote") == 1, "the second write came too soon");
	phone.Wait(3 * kSecond, 1);
	Check(phone.Count("wrote") == 2, "the second write did not come");
	Check(phone.Logged(" bytes, in ") && phone.Logged(" ms on thread "), "the log does not name size, time and thread");
	phone.Use("one more");
	phone.Picture();
	phone.ComeToRest();
	Check(phone.Count("as the scene came to rest") == 1, "the rest brought no write");
	// After that nothing is written during play.
	phone.Use("large 3", 2'000'000);
	phone.Wait(60 * kSecond, 1);
	phone.Wait(60 * kSecond);
	phone.Picture();
	phone.store->Stopped();
	phone.store->Settle();
	Check(phone.Count("wrote") == 3, "the store wrote during play");
	phone.Leave();
	Check(phone.Count("as the app left the screen") == 1, "leaving brought no write");
	phone.End();
	phone.Start();
	Check(phone.Logged("on, 14 pieces"), "a piece is missing after the writes");
	// A write must be worth a tenth of the file.
	phone.Wait(30 * kSecond, 1);
	phone.Use("half", 530'000);
	phone.Wait(kSecond, 1);
	Check(phone.Count("wrote") == 1, "a piece of more than a tenth was not written");
	phone.End();

	// The folder goes while the app runs, as the system may empty it.
	Phone gone;
	gone.Start();
	gone.Use("a");
	fs::remove_all(gone.settings.folder);
	gone.Picture();
	gone.ComeToRest();
	gone.Leave();
	Check(gone.Has("shaders.bin"), "the folder was not made again");
}

void TestLimitAndOrder() {
	Phone phone;
	phone.settings.file_limit = 10'000;
	const std::vector<std::string> one = {"1", "2", "3", "4"}, two = {"5", "6", "7", "8"};
	phone.Play(one);
	phone.Play(two);
	Check(phone.Play(one) == 4 && phone.Play(two) == 4, "eight pieces did not fit");
	// Scene one is the last one used, so its pieces stay and the oldest ones go.
	phone.Play(one);
	Check(phone.Logged("as the app left the screen"), "the order was not written though nothing was new");
	phone.Play({"1", "2", "3", "4", "9", "10"});
	Check(fs::file_size(phone.File("shaders.bin")) <= 10'000, "the file is over its limit");
	Check(phone.Play({"1", "2", "3", "4", "9", "10"}) == 6, "pieces of the last start were cut off");
	// A file that is not half full is not written for its order alone.
	phone.settings.file_limit = 1'000'000;
	phone.Play(two);
	phone.Play(one);
	const size_t writes = phone.Count("wrote");
	Check(writes == 0, "the order was written in a file with room");
}

// Dawn's second call gets the piece of the first one, also when a write has replaced the file.
void TestReadDuringWrite() {
	Phone phone;
	phone.Play({"a", "b"});
	phone.Start();
	const auto* key = reinterpret_cast<const uint8_t*>("a");
	const size_t size = phone.store->Load(phone.device, key, 1, nullptr, 0);
	std::thread([&] {
		phone.Use("c", 5000);
		phone.Leave();
	}).join();
	Check(phone.Count("wrote") == 1, "no write between the two calls");
	fs::remove(phone.File("shaders.bin"));
	std::string piece(size, '\0');
	Check(phone.store->Load(phone.device, key, 1, reinterpret_cast<uint8_t*>(piece.data()), size) == size &&
			  piece == Phone::Piece("a", 1000),
		"the second call got another piece");

	// A piece that Dawn renews while its old form is written goes into the next file.
	Phone renewed;
	renewed.Start();
	renewed.Make("a", "old");
	renewed.Make("large", std::string(25'000'000, 'x'));
	renewed.store->Paused();
	renewed.store->Stopped();
	while (!renewed.Has("shaders.new") && !renewed.Has("shaders.bin")) std::this_thread::yield();
	renewed.Make("a", "new");
	Check(renewed.Has("shaders.new"), "the write was over too early for this test");
	renewed.store->Settle();
	Check(renewed.Load("a") == "new", "the renewed piece was lost at the end of the write");

	// Many threads compile while the file is written.
	Phone busy;
	busy.Start();
	std::vector<std::thread> threads;
	for (int thread = 0; thread < 6; ++thread)
		threads.emplace_back([&busy, thread] {
			for (int i = 0; i < 400; ++i) {
				const int key = (i * 7 + thread * 13) % 300;
				busy.Use("key " + std::to_string(key), 300 + key);
			}
		});
	for (int i = 0; i < 20; ++i) {
		busy.store->Paused();
		busy.store->Stopped();
		busy.store->Settle();
		busy.store->Resumed();
	}
	for (std::thread& thread : threads) thread.join();
	busy.Leave();
	busy.End();
	busy.Start();
	Check(busy.Logged("on, 300 pieces"), "pieces were lost between the writes");
}

void TestSwitch() {
	Phone phone;
	phone.Play({"a"});
	phone.settings.mode = ShaderStoreMode::Empty;
	phone.Start();
	Check(!phone.Use("a"), "a start with an empty store found a piece");
	phone.Leave();
	phone.End();
	phone.settings.mode = ShaderStoreMode::Off;
	phone.Start();
	Check(phone.device == nullptr && phone.Logged("off, as the app asks"), "the switch did not work");
	Check(!phone.Has("shaders.bin") && !phone.Has("guard"), "the switch left files");
	phone.End();
	phone.settings.mode = ShaderStoreMode::On;
	phone.Start();
	Check(!phone.Use("a"), "the switch kept the pieces");

	Phone never;
	never.settings.mode = ShaderStoreMode::Off;
	never.Start();
	Check(!fs::exists(never.settings.folder), "a switched off store made a folder");
}

// A real process that dies by a signal while it reads.
void TestRealCrash() {
	Phone phone;
	phone.Play({"a"});
	const pid_t child = ::fork();
	if (child == 0) {
		phone.Start();
		phone.Use("a");
		::raise(SIGKILL);
	}
	int status = 0;
	::waitpid(child, &status, 0);
	phone.ended = ProcessEnd::LikeADriverFault;
	phone.Start();
	Check(phone.asked_process == child, "the mark names another process");
	Check(!phone.Use("a"), "a piece was read after a real crash");
}

// Android's numbers for the end of a process: 0 unknown, 1 by itself, 2 a signal, 3 low memory, 4 a
// crash in Java, 5 a crash in native code, 6 a hang, 7 initialization failure, 8 changed permission,
// 9 excessive resource use, 10 and 11 the player, 12 a dependency died, 13 other, 14 the freezer,
// 15 package state change and 16 package update. Only the system, the player, an update, changed
// permissions, a Java crash or the app itself counts as harmless: every other reason is a fault.
// A start that asks the store to read nothing leaves the file as it was and keeps nothing it made.
void TestReadNothing() {
	Phone phone;
	phone.Play({"a", "b"});
	const std::string file = phone.Read("shaders.bin");
	const std::string guard = phone.Read("guard");
	phone.Start(true);
	Check(phone.Logged("reads and writes nothing"), "the log does not say that the start reads nothing");
	Check(!phone.Use("a") && !phone.Use("b"), "a piece was read in a start that asked for none");
	phone.Make("c", Phone::Piece("c", 1000));
	Check(phone.Count("wrote") == 0, "a read-nothing start started a write");
	phone.Picture();
	phone.ComeToRest();
	phone.Leave();
	phone.End();
	Check(phone.Read("shaders.bin") == file, "a read-nothing start changed the shader file");
	Check(phone.Read("guard") == guard, "a read-nothing start changed the guard file");
	phone.Start();
	Check(phone.Has("shaders.bin"), "the file went after a read-nothing start");
	Check(!phone.Use("c"), "a piece made in a read-nothing start came back");
	phone.End();

	// An open suspicion is still answered in a start that reads nothing, and may drop the file.
	Phone suspect;
	suspect.Play({"a", "b"});
	suspect.Start();
	Check(suspect.Use("a"), "no old piece to suspect");
	suspect.store->DeviceLost(suspect.device);
	suspect.End(ProcessEnd::NotKept);
	Check(suspect.Has("shaders.bin"), "the file went before the suspicion was answered");
	suspect.Start(true);
	Check(!suspect.Use("a") && !suspect.Use("b"), "a piece was read under a suspicion");
	suspect.Wait(kSecond);
	suspect.Picture();
	suspect.ComeToRest();
	Check(!suspect.Has("shaders.bin"), "an open suspicion was not answered in a read-nothing start");
	suspect.End();
}

// A fault after a marked start with old pieces carries that fact into the start after it.
void TestStartReadOldPieces() {
	Phone phone;
	phone.Play({"a"});
	phone.Start();
	Check(!phone.store->StartReadOldPieces(), "a normal start said that the last crashed with old pieces");
	phone.Use("a");
	phone.End(ProcessEnd::LikeADriverFault);
	phone.Start();
	Check(phone.store->StartReadOldPieces(), "a crash after old pieces was not carried to the next start");
	Check(!phone.Use("a"), "a piece was read after the crash");
	phone.End();

	// A crash before any old piece was read carries no such fact.
	Phone fresh;
	fresh.Play({"a"});
	fresh.Start();
	fresh.End(ProcessEnd::LikeADriverFault);
	fresh.Start();
	Check(!fresh.store->StartReadOldPieces(), "a crash without old pieces carried the fact");
	fresh.End();

	// An end that the guard calls harmless carries no such fact.
	Phone benign;
	benign.Play({"a"});
	benign.Start();
	benign.Use("a");
	benign.End(ProcessEnd::Harmless);
	benign.Start();
	Check(!benign.store->StartReadOldPieces(), "a harmless end carried the crash fact");
	Check(benign.Use("a"), "a harmless end dropped the pieces");
	benign.End();
}

void TestAndroidRecords() {
	using null3d::host::HowEnded;
	using null3d::host::ProcessRecord;
	const auto judge = [](int64_t reason, int64_t status) {
		const std::vector<ProcessRecord> records = {{7, 500, 5, 11}, {8, 2000, 5, 11}, {7, 1500, reason, status}};
		return HowEnded(records, 7, 1000);
	};
	const std::vector<int64_t> harmless = {1, 3, 4, 8, 9, 10, 11, 12, 14, 15, 16};
	for (int64_t reason = 0; reason <= 20; ++reason) {
		if (reason == 2) continue;
		const bool kept = std::find(harmless.begin(), harmless.end(), reason) != harmless.end();
		Check(judge(reason, 0) == (kept ? ProcessEnd::Harmless : ProcessEnd::LikeADriverFault), "Android's reason " + std::to_string(reason) + " was judged wrongly");
	}
	Check(judge(2, 9) == ProcessEnd::Harmless, "the system's kill counts as a fault");
	Check(judge(2, 11) == ProcessEnd::LikeADriverFault, "another signal counts as harmless");
	Check(judge(13, 0) == ProcessEnd::LikeADriverFault, "Android's other reason counts as harmless");
	Check(judge(7, 0) == ProcessEnd::LikeADriverFault, "an initialization failure counts as harmless");
	Check(HowEnded({{7, 500, 3, 0}}, 7, 1000) == ProcessEnd::NotFound, "an older record with the same number was taken");
	Check(HowEnded({{8, 2000, 3, 0}}, 7, 1000) == ProcessEnd::NotFound, "the record of another process was taken");
}

} // namespace

int main() {
	TestRoundTrip();
	TestDamage();
	TestOtherLibraryOrSystem();
	TestLeftFiles();
	TestDeletedFolder();
	TestFullDisk();
	TestTwoProcesses();
	TestMark();
	TestStartsLeftWithoutPicture();
	TestDropsAndForgiving();
	TestLostDevice();
	TestSameWork();
	TestLostAfterRest();
	TestDialog();
	TestPipelineRefusedAnyway();
	TestWhenItWrites();
	TestLimitAndOrder();
	TestReadDuringWrite();
	TestSwitch();
	TestRealCrash();
	TestReadNothing();
	TestStartReadOldPieces();
	TestAndroidRecords();
	if (g_failures != 0) {
		std::fprintf(stderr, "shader store: %d checks failed\n", g_failures);
		return 1;
	}
	std::puts("shader store: every check passed");
	return 0;
}
