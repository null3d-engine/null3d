#include "shader_store.h"

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cinttypes>
#include <cstdio>
#include <cstring>
#include <utility>

#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

#if defined(__linux__)
#include <sys/resource.h>
#include <sys/syscall.h>
#endif

namespace null3d::host::webgpu {

namespace {

constexpr char kStoreName[] = "shaders.bin";
constexpr char kNewStoreName[] = "shaders.new";
constexpr char kGuardName[] = "guard";
constexpr char kNewGuardName[] = "guard.new";
constexpr char kLockName[] = "lock";

// The first bytes of the file. Another layout of the file gets another value.
constexpr uint64_t kMagic = 0x3153444853443348ull;
// The scene is at rest when the driver had nothing to build for this long.
constexpr int64_t kRestMs = 10'000;
// While a scene loads, writes are at least this far apart, and worth at least this many bytes.
constexpr int64_t kWriteEveryMs = 20'000;
constexpr uint64_t kWriteFromBytes = 512u << 10;
constexpr int64_t kTickEveryMs = 250;
constexpr uint32_t kDropsUntilOff = 2;
constexpr uint32_t kLeavesUntilDrop = 2;
constexpr uint32_t kGoodStartsThatForgive = 10;
// So many starts may look for the cause of a failure without old pieces. Then the file goes.
constexpr uint32_t kWatchedStarts = 3;
constexpr int64_t kLookAgainMs = 1'000;
constexpr size_t kRefusedAtMost = 64;
// The engine tries a refused pipeline once more. A pipeline that a device without old pieces refused as
// often as this is refused always, however often a game makes it.
constexpr uint32_t kRefusedAlways = 2;

struct FileHead {
	uint64_t magic = kMagic;
	uint64_t count = 0;
	uint64_t length = 0;
	ShaderStore::Hash library{};
	ShaderStore::Hash system{};
};
static_assert(sizeof(FileHead) == 56);

uint64_t Rotate(uint64_t value, int bits) { return (value << bits) | (value >> (64 - bits)); }

uint64_t Mix(uint64_t value) {
	value ^= value >> 33;
	value *= 0xff51afd7ed558ccdull;
	value ^= value >> 33;
	value *= 0xc4ceb9fe1a85ec53ull;
	return value ^ (value >> 33);
}

// MurmurHash3 with 128 bits, in its form for 64-bit processors. It finds accidents and is no guard
// against an attacker: who can write to the app's own folder controls the app already.
ShaderStore::Hash HashBytes(const void* data, size_t size) {
	constexpr uint64_t c1 = 0x87c37b91114253d5ull, c2 = 0x4cf5ad432745937full;
	const auto* bytes = static_cast<const uint8_t*>(data);
	uint64_t h1 = 0, h2 = 0;
	const size_t blocks = size / 16;
	for (size_t block = 0; block < blocks; ++block) {
		uint64_t k[2];
		std::memcpy(k, bytes + block * 16, sizeof k);
		h1 ^= Rotate(k[0] * c1, 31) * c2;
		h1 = (Rotate(h1, 27) + h2) * 5 + 0x52dce729;
		h2 ^= Rotate(k[1] * c2, 33) * c1;
		h2 = (Rotate(h2, 31) + h1) * 5 + 0x38495ab5;
	}
	uint64_t tail[2] = {0, 0};
	if (size % 16 != 0) std::memcpy(tail, bytes + blocks * 16, size % 16);
	h2 ^= Rotate(tail[1] * c2, 33) * c1;
	h1 ^= Rotate(tail[0] * c1, 31) * c2;
	h1 ^= size;
	h2 ^= size;
	h1 += h2;
	h2 += h1;
	h1 = Mix(h1);
	h2 = Mix(h2);
	h1 += h2;
	h2 += h1;
	return {h1, h2};
}

ShaderStore::Hash HashText(const std::string& text) { return HashBytes(text.data(), text.size()); }

int64_t WallClockMs() {
	return std::chrono::duration_cast<std::chrono::milliseconds>(
		std::chrono::system_clock::now().time_since_epoch()).count();
}

int64_t SteadyMs() {
	return std::chrono::duration_cast<std::chrono::milliseconds>(
		std::chrono::steady_clock::now().time_since_epoch()).count();
}

bool WriteAll(int descriptor, const void* data, size_t size) {
	const auto* at = static_cast<const uint8_t*>(data);
	while (size > 0) {
		const ssize_t done = ::write(descriptor, at, size);
		if (done < 0 && errno == EINTR) continue;
		if (done <= 0) return false;
		at += done;
		size -= static_cast<size_t>(done);
	}
	return true;
}

bool ReadAll(int descriptor, void* data, size_t size, uint64_t place) {
	auto* to = static_cast<uint8_t*>(data);
	while (size > 0) {
		const ssize_t done = ::pread(descriptor, to, size, static_cast<off_t>(place));
		if (done < 0 && errno == EINTR) continue;
		if (done <= 0) return false;
		to += done;
		place += static_cast<uint64_t>(done);
		size -= static_cast<size_t>(done);
	}
	return true;
}

// Makes each folder on the way to this one.
bool MakeFolder(const std::string& folder) {
	for (size_t at = folder.find('/', 1);; at = folder.find('/', at + 1)) {
		const std::string part = folder.substr(0, at);
		if (::mkdir(part.c_str(), 0700) != 0 && errno != EEXIST) return false;
		if (at == std::string::npos) return true;
	}
}

int OpenToWrite(const std::string& path) {
	return ::open(path.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
}

// Closes a new file and puts it in the place of the old one, or deletes it when it is not good.
bool Replace(int descriptor, bool good, const std::string& made, const std::string& path) {
	const bool closed = ::close(descriptor) == 0;
	if (good && closed && ::rename(made.c_str(), path.c_str()) == 0) return true;
	const int error = errno;
	::unlink(made.c_str());
	errno = error;
	return false;
}

int64_t ThreadNumber() {
#if defined(__linux__)
	return static_cast<int64_t>(::syscall(SYS_gettid));
#else
	uint64_t number = 0;
	pthread_threadid_np(nullptr, &number);
	return static_cast<int64_t>(number);
#endif
}

// Lets the writing thread run only when nothing else needs the processor or the disk, or as any other
// thread when the app leaves the screen and the system stops it soon.
void SetWriterPriority(bool low) {
#if defined(__linux__)
	const auto thread = static_cast<id_t>(ThreadNumber());
	::setpriority(PRIO_PROCESS, thread, low ? 19 : 0);
#if defined(SYS_ioprio_set)
	constexpr int kThread = 1, kIdle = 3 << 13, kAsTheProcessor = 0;
	::syscall(SYS_ioprio_set, kThread, static_cast<int>(thread), low ? kIdle : kAsTheProcessor);
#endif
#else
	pthread_set_qos_class_self_np(low ? QOS_CLASS_BACKGROUND : QOS_CLASS_DEFAULT, 0);
#endif
}

// The piece that Dawn's first call found for this thread, until the second call takes it.
thread_local ShaderStore::Hash held_hash{};
thread_local std::shared_ptr<const void> held_piece;

std::atomic<ShaderStore*> process_store{nullptr};

} // namespace

ShaderStore::File::~File() {
	if (descriptor >= 0) ::close(descriptor);
}

ShaderStore::ShaderStore(ShaderStoreSettings settings) : settings_(std::move(settings)) {
	if (!settings_.now_ms) settings_.now_ms = &SteadyMs;
	asked_ms_ = written_ms_ = settings_.now_ms();
	if (!settings_.folder.empty()) Open();
}

ShaderStore::~ShaderStore() {
	if (writer_.joinable()) {
		{
			std::lock_guard<std::mutex> lock(mutex_);
			stopping_ = true;
		}
		writer_wakes_.notify_all();
		writer_.join();
	}
	if (lock_descriptor_ >= 0) ::close(lock_descriptor_);
}

ShaderStore& ShaderStore::OpenForProcess(ShaderStoreSettings settings) {
	static ShaderStore* const store = [&settings] {
		auto* made = new ShaderStore(std::move(settings));
		process_store.store(made, std::memory_order_release);
		return made;
	}();
	return *store;
}

ShaderStore* ShaderStore::ForProcess() { return process_store.load(std::memory_order_acquire); }

// Zero stands for a lost GPU.
uint64_t ShaderStore::NumberOf(const std::string& text) { return HashText(text)[0] | 1; }

void ShaderStore::Log(const std::string& text) const {
	if (settings_.log) settings_.log("shader store: " + text);
}

void ShaderStore::Open() {
	start_read_old_ = false;
	read_nothing_ = false;
	const bool off = settings_.mode == ShaderStoreMode::Off;
	if (!off && !MakeFolder(settings_.folder)) {
		Log(std::string("off, its folder cannot be made: ") + std::strerror(errno));
		return;
	}
	// Two processes of one app never share the store, because the guard speaks for one process.
	lock_descriptor_ = ::open(Path(kLockName).c_str(), O_RDWR | O_CLOEXEC | (off ? 0 : O_CREAT), 0600);
	if (lock_descriptor_ < 0 || ::flock(lock_descriptor_, LOCK_EX | LOCK_NB) != 0) {
		Log(off ? "off, as the app asks" : "off, because another process of the app uses it");
		return;
	}
	::unlink(Path(kNewStoreName).c_str());
	::unlink(Path(kNewGuardName).c_str());
	if (settings_.mode != ShaderStoreMode::On) {
		::unlink(Path(kStoreName).c_str());
		::unlink(Path(kGuardName).c_str());
		if (off) {
			Log("off, as the app asks");
			return;
		}
	}

	std::string note;
	bool changed = false;
	const bool known = ReadGuard(&guard_);
	if (!known || guard_.library != settings_.library || guard_.system != settings_.system) {
		if (!known) note = "the guard file was damaged; ";
		else if (!guard_.library.empty()) note = "the graphics library or the system is new; ";
		// Without a guard file there is nothing to doubt: the file names its library and system itself.
		if (!note.empty()) ::unlink(Path(kStoreName).c_str());
		guard_ = {};
		guard_.library = settings_.library;
		guard_.system = settings_.system;
		changed = true;
	}
	if (guard_.open) {
		// The start before read old pieces and never came to rest.
		guard_.open = false;
		guard_.good = 0;
		changed = true;
	}
	if (guard_.process != 0) {
		const ProcessEnd end = settings_.how_ended ? settings_.how_ended(guard_.process, guard_.since_ms)
												   : ProcessEnd::NotKept;
		const std::string when = guard_.pictures ? "after its first picture" : "before its first picture";
		if (end == ProcessEnd::Harmless) {
			note += "the last start ended while it loaded, not by a fault; ";
			guard_.process = 0;
		} else {
			const char* why = end == ProcessEnd::LikeADriverFault ? "by a crash or a hang"
				: end == ProcessEnd::NotFound                     ? "and the system does not know how"
																  : "and this system does not tell how";
			// Only a marked start reads old pieces, so the guard saw that start with them.
			start_read_old_ = true;
			DropLocked("the last start ended while it loaded, " + when + ", " + why);
			note += "the file was dropped; ";
		}
		changed = true;
	}
	if (guard_.suspicion) {
		if (guard_.watched >= kWatchedStarts) {
			DropLocked("the starts without old pieces did not show the cause of the failure before them");
			note += "the file was dropped; ";
			changed = true;
		}
	}
	if (guard_.left >= kLeavesUntilDrop) {
		DropLocked("starts one after the other were left before any picture");
		note += "the file was dropped; ";
		changed = true;
	}
	left_before_ = guard_.left;
	if (changed && !SaveGuard(ChangeGuardLocked())) {
		Log(note + "off, the guard file cannot be written: " + std::strerror(errno));
		return;
	}
	if (guard_.drops >= kDropsUntilOff) {
		Log(note + "off until the graphics library or the system is new, after " +
			std::to_string(guard_.drops) + " drops");
		return;
	}
	if (guard_.suspicion) {
		state_ = State::Watching;
		doubted_pipeline_ = guard_.suspect_pipeline;
		Log(note + "not used in this start, which shows whether old pieces " +
			(guard_.suspect_pipeline != 0 ? "made the driver refuse a pipeline" : "lost the GPU") + " before");
	} else {
		state_ = State::On;
		std::string why;
		file_ = ReadFile(&why);
		if (file_) {
			Log(note + "on, " + std::to_string(file_->entries.size()) + " pieces, " +
				std::to_string(file_->size) + " bytes");
		} else {
			::unlink(Path(kStoreName).c_str());
			Log(note + "on and empty" + (why.empty() ? "" : ", " + why));
		}
	}
	writer_ = std::thread(&ShaderStore::WriterMain, this);
}

void ShaderStore::ForgetSuspicionLocked() {
	guard_.suspicion = false;
	guard_.suspect_pieces = guard_.suspect_pixels = guard_.suspect_pipeline = 0;
	guard_.suspect_refusals = guard_.watched = 0;
}

// Deletes the file and counts it. The file goes first: an end between the two steps leaves the cause
// of the drop in the guard file, and the next start drops again.
uint64_t ShaderStore::DropLocked(const std::string& why) {
	::unlink(Path(kStoreName).c_str());
	file_.reset();
	fresh_.clear();
	fresh_bytes_ = 0;
	guard_.process = 0;
	guard_.left = 0;
	ForgetSuspicionLocked();
	guard_.good = 0;
	guard_.open = false;
	++guard_.drops;
	Log("drop " + std::to_string(guard_.drops) + ": " + why);
	return ChangeGuardLocked();
}

void ShaderStore::ReadNothing() {
	std::lock_guard<std::mutex> lock(mutex_);
	if (read_nothing_) return;
	read_nothing_ = true;
	if (state_ == State::On) Log("this start reads and writes nothing, as the app asks");
}

ShaderStore::Reader* ShaderStore::AddDevice() {
	std::lock_guard<std::mutex> lock(mutex_);
	if (state_ == State::Off) return nullptr;
	auto reader = std::make_unique<Reader>();
	reader->store = this;
	reader->serial = readers_.size() + 1;
	readers_.push_back(std::move(reader));
	asked_ms_ = settings_.now_ms();
	return readers_.back().get();
}

uint64_t ShaderStore::MarkLocked() {
	guard_.process = ::getpid();
	guard_.since_ms = WallClockMs();
	guard_.pictures = work_.picture;
	if (!counted_good_) guard_.open = true;
	return mark_version_ = ChangeGuardLocked();
}

size_t ShaderStore::Load(
	Reader* reader, const uint8_t* key, size_t key_size, uint8_t* value, size_t value_size) {
	const Hash hash = HashBytes(key, key_size);
	if (value != nullptr) {
		const auto piece = std::static_pointer_cast<const Piece>(std::exchange(held_piece, nullptr));
		if (!piece || held_hash != hash || value_size < piece->bytes.size()) return 0;
		std::memcpy(value, piece->bytes.data(), piece->bytes.size());
		return piece->bytes.size();
	}
	held_piece.reset();
	PieceReference piece;
	std::shared_ptr<File> file;
	Entry entry;
	uint64_t mark = 0;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		asked_ms_ = settings_.now_ms();
		const bool first = reader->asked.insert(hash).second;
		if (state_ != State::On || read_nothing_) return 0;
		if (const auto made = fresh_.find(hash); made != fresh_.end()) {
			piece = made->second;
			if (piece->key_size != key_size) return 0;
		} else {
			if (!file_) return 0;
			const auto place = file_->places.find(hash);
			if (place == file_->places.end()) return 0;
			entry = file_->entries[place->second];
			if (entry.key_size != key_size) return 0;
			file = file_;
			if (made_here_.count(hash) == 0) {
				// Out of sight, the system may end the app at any time, so a mark would say nothing.
				if (stopped_) return 0;
				// The mark stands on the disk before the driver sees the first old piece.
				reader->read_old.store(true, std::memory_order_release);
				if (first) ++reader->old_pieces;
				unrested_reads_ = true;
				if (guard_.process == 0) MarkLocked();
				mark = mark_version_;
			}
		}
	}
	if (mark != 0 && !SaveGuard(mark)) {
		std::lock_guard<std::mutex> lock(mutex_);
		if (state_ == State::On) {
			state_ = State::Off;
			Log(std::string("off, the guard file cannot be written: ") + std::strerror(errno));
		}
		return 0;
	}
	if (!piece) piece = ReadPiece(*file, entry);
	if (!piece) return 0;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		++work_.read;
		used_.push_back(hash);
	}
	held_hash = hash;
	held_piece = piece;
	return piece->bytes.size();
}

void ShaderStore::Store(
	const uint8_t* key, size_t key_size, const uint8_t* value, size_t value_size) {
	if (value == nullptr || value_size == 0 || value_size > UINT32_MAX || key_size > UINT32_MAX) return;
	const Hash hash = HashBytes(key, key_size);
	auto piece = std::make_shared<Piece>();
	piece->key_size = static_cast<uint32_t>(key_size);
	piece->bytes.assign(value, value + value_size);
	std::lock_guard<std::mutex> lock(mutex_);
	asked_ms_ = settings_.now_ms();
	if (state_ != State::On || writes_failed_ || read_nothing_) return;
	PieceReference& slot = fresh_[hash];
	if (slot) fresh_bytes_ -= slot->bytes.size();
	slot = std::move(piece);
	fresh_bytes_ += value_size;
	made_here_.insert(hash);
	used_.push_back(hash);
	++work_.made;
}

ShaderStore::PieceReference ShaderStore::ReadPiece(const File& file, const Entry& entry) const {
	auto piece = std::make_shared<Piece>();
	piece->key_size = entry.key_size;
	piece->bytes.resize(entry.size);
	Hash hash{};
	if (!ReadAll(file.descriptor, hash.data(), sizeof hash, entry.place) || hash != entry.hash ||
		!ReadAll(file.descriptor, piece->bytes.data(), entry.size, entry.place + sizeof hash)) {
		return nullptr;
	}
	return piece;
}

std::shared_ptr<ShaderStore::File> ShaderStore::ReadFile(std::string* why) const {
	auto file = std::make_shared<File>();
	file->descriptor = ::open(Path(kStoreName).c_str(), O_RDONLY | O_CLOEXEC);
	if (file->descriptor < 0) {
		if (errno != ENOENT) *why = std::string("the file cannot be opened: ") + std::strerror(errno);
		return nullptr;
	}
	*why = "the file was damaged";
	struct stat facts {};
	FileHead head;
	Hash sum{};
	if (::fstat(file->descriptor, &facts) != 0) return nullptr;
	file->size = static_cast<uint64_t>(facts.st_size);
	if (file->size < sizeof head + sizeof sum || !ReadAll(file->descriptor, &head, sizeof head, 0)) return nullptr;
	if (head.magic != kMagic || head.length != file->size ||
		head.count > (file->size - sizeof head - sizeof sum) / sizeof(Entry)) {
		return nullptr;
	}
	if (head.library != HashText(settings_.library) || head.system != HashText(settings_.system)) {
		*why = "the file came from another graphics library or system";
		return nullptr;
	}
	const size_t table = static_cast<size_t>(head.count) * sizeof(Entry);
	std::vector<uint8_t> bytes(sizeof head + table);
	std::memcpy(bytes.data(), &head, sizeof head);
	if (!ReadAll(file->descriptor, bytes.data() + sizeof head, table, sizeof head) ||
		!ReadAll(file->descriptor, sum.data(), sizeof sum, bytes.size()) ||
		HashBytes(bytes.data(), bytes.size()) != sum) {
		return nullptr;
	}
	file->entries.resize(static_cast<size_t>(head.count));
	if (table != 0) std::memcpy(file->entries.data(), bytes.data() + sizeof head, table);
	const uint64_t first = bytes.size() + sizeof sum;
	for (size_t at = 0; at < file->entries.size(); ++at) {
		const Entry& entry = file->entries[at];
		if (entry.size == 0 || entry.place < first || entry.place > file->size ||
			file->size - entry.place < sizeof(Hash) + entry.size) {
			return nullptr;
		}
		file->places.emplace(entry.hash, at);
	}
	why->clear();
	return file;
}

bool ShaderStore::ReadGuard(Guard* guard) const {
	*guard = {};
	const int descriptor = ::open(Path(kGuardName).c_str(), O_RDONLY | O_CLOEXEC);
	if (descriptor < 0) return errno == ENOENT;
	std::string text(16u << 10, '\0');
	const ssize_t size = ::pread(descriptor, text.data(), text.size(), 0);
	::close(descriptor);
	if (size <= 0) return false;
	text.resize(static_cast<size_t>(size));
	// The last line is the check sum of all lines before it.
	const size_t last = text.size() < 2 ? std::string::npos : text.rfind('\n', text.size() - 2);
	if (last == std::string::npos) return false;
	const std::string body = text.substr(0, last + 1);
	const Hash sum = HashText(body);
	char expected[48];
	std::snprintf(expected, sizeof expected, "%016" PRIx64 "%016" PRIx64 "\n", sum[0], sum[1]);
	if (text.compare(last + 1, std::string::npos, expected) != 0) return false;
	const size_t one = body.find('\n'), two = body.find('\n', one + 1);
	if (one == std::string::npos || two == std::string::npos) return false;
	guard->library = body.substr(0, one);
	guard->system = body.substr(one + 1, two - one - 1);
	int pictures = 0, suspicion = 0, open = 0, used = 0;
	uint32_t refused = 0;
	const char* at = body.c_str() + two + 1;
	const int fields = std::sscanf(
		at, "%" SCNd64 " %" SCNd64 " %d %" SCNu32 " %d %" SCNu64 " %" SCNu64 " %" SCNx64 " %" SCNu32 " %" SCNu32
			" %" SCNu32 " %" SCNu32 " %d %" SCNu32 "%n",
		&guard->process, &guard->since_ms, &pictures, &guard->left, &suspicion, &guard->suspect_pieces,
		&guard->suspect_pixels, &guard->suspect_pipeline, &guard->suspect_refusals, &guard->watched,
		&guard->drops, &guard->good, &open, &refused, &used);
	if (fields != 14 || refused > kRefusedAtMost) return false;
	guard->pictures = pictures != 0;
	guard->suspicion = suspicion != 0;
	guard->open = open != 0;
	for (at += used; refused != 0; --refused, at += used) {
		uint64_t pipeline = 0;
		uint32_t times = 0;
		if (std::sscanf(at, " %" SCNx64 " %" SCNu32 "%n", &pipeline, &times, &used) != 2) return false;
		guard->refused.emplace_back(pipeline, times);
	}
	return true;
}

bool ShaderStore::SaveGuard(uint64_t version) {
	std::lock_guard<std::mutex> file_lock(guard_file_mutex_);
	if (guard_saved_version_ >= version) return guard_saved_;
	Guard guard;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		guard = guard_;
		guard_saved_version_ = guard_version_;
	}
	char fields[320];
	std::snprintf(
		fields, sizeof fields,
		"%" PRId64 " %" PRId64 " %d %" PRIu32 " %d %" PRIu64 " %" PRIu64 " %" PRIx64 " %" PRIu32 " %" PRIu32
		" %" PRIu32 " %" PRIu32 " %d %zu",
		guard.process, guard.since_ms, guard.pictures ? 1 : 0, guard.left, guard.suspicion ? 1 : 0,
		guard.suspect_pieces, guard.suspect_pixels, guard.suspect_pipeline, guard.suspect_refusals,
		guard.watched, guard.drops, guard.good, guard.open ? 1 : 0, guard.refused.size());
	std::string text = guard.library + "\n" + guard.system + "\n" + fields;
	for (const auto& [pipeline, times] : guard.refused) {
		std::snprintf(fields, sizeof fields, " %" PRIx64 " %" PRIu32, pipeline, times);
		text += fields;
	}
	text += "\n";
	const Hash sum = HashText(text);
	char line[48];
	std::snprintf(line, sizeof line, "%016" PRIx64 "%016" PRIx64 "\n", sum[0], sum[1]);
	text += line;
	// The system may empty the app's cache folder while the app runs.
	guard_saved_ = false;
	if (!MakeFolder(settings_.folder)) return false;
	const std::string made = Path(kNewGuardName);
	const int descriptor = OpenToWrite(made);
	if (descriptor < 0) return false;
	const bool written = WriteAll(descriptor, text.data(), text.size()) && ::fsync(descriptor) == 0;
	guard_saved_ = Replace(descriptor, written, made, Path(kGuardName));
	return guard_saved_;
}

void ShaderStore::AskWriterLocked(Reason reason) {
	if (reason == Reason::None) guard_wanted_ = true;
	else write_wanted_ = std::max(write_wanted_, reason);
	writer_wakes_.notify_one();
}

// A dialog over the app also pauses it. The driver may then still work on old pieces, so the mark stays.
void ShaderStore::Paused() {
	std::lock_guard<std::mutex> lock(mutex_);
	paused_ = true;
}

void ShaderStore::Stopped() {
	std::lock_guard<std::mutex> lock(mutex_);
	// A window can also go while the app stays in front, and then nothing changes.
	if (!paused_ || stopped_) return;
	stopped_ = true;
	if (guard_.process != 0) {
		guard_.process = 0;
		if (!work_.picture) guard_.left = left_before_ + 1;
		ChangeGuardLocked();
		AskWriterLocked(Reason::None);
	}
	if (state_ == State::On && !writes_failed_ && (!fresh_.empty() || OrderIsWorthAWriteLocked()))
		AskWriterLocked(Reason::Away);
}

void ShaderStore::Resumed() {
	std::lock_guard<std::mutex> lock(mutex_);
	paused_ = false;
	// A picture that went to the hidden window may never end.
	waits_for_picture_ = false;
	if (!std::exchange(stopped_, false) || state_ != State::On || !unrested_reads_) return;
	if (!work_.picture) guard_.left = left_before_;
	MarkLocked();
	AskWriterLocked(Reason::None);
}

// True when the file is more than half full and this start used pieces that do not stand in front, so
// that a later write could cut them off.
bool ShaderStore::OrderIsWorthAWriteLocked() const {
	if (!file_ || file_->size <= settings_.file_limit / 2) return false;
	const std::unordered_set<Hash, HashOf> used(used_.begin(), used_.end());
	size_t here = 0;
	for (const Hash& hash : used) here += file_->places.count(hash);
	for (size_t at = 0; at < here; ++at)
		if (used.count(file_->entries[at].hash) == 0) return true;
	return false;
}

void ShaderStore::Reader::PictureEnds() {
	const uint64_t pixels = picture_pixels.exchange(0, std::memory_order_relaxed);
	uint64_t most = most_pixels.load(std::memory_order_relaxed);
	while (pixels > most && !most_pixels.compare_exchange_weak(most, pixels, std::memory_order_relaxed)) {}
}

bool ShaderStore::IsRefusal(const std::string& message) {
	if (message.find("Pipelines failed with") == std::string::npos) return false;
	for (const char* other : {"DEVICE_LOST", "OUT_OF_HOST_MEMORY", "OUT_OF_DEVICE_MEMORY"})
		if (message.find(other) != std::string::npos) return false;
	return true;
}

// A refused pipeline tells apart its devices by itself, so no rest is needed for it.
bool ShaderStore::WaitsForRestLocked() const {
	if (state_ == State::Watching) return guard_.suspect_pipeline == 0;
	return !rested_ || unrested_reads_;
}

uint32_t ShaderStore::KnownRefusalsLocked(uint64_t pipeline) const {
	for (const auto& [known, times] : guard_.refused)
		if (known == pipeline) return times;
	return 0;
}

// The first device that had read old pieces has failed. They are not used again in this process, and
// the next device shows whether they were the cause.
bool ShaderStore::Suspect(const Reader* reader, uint64_t pipeline, uint32_t refusals) {
	uint64_t version = 0;
	std::string work;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		if (reader == nullptr || state_ != State::On || !reader->read_old.load(std::memory_order_acquire)) return false;
		if (pipeline != 0 && refusals <= KnownRefusalsLocked(pipeline)) return false;
		state_ = State::Watching;
		suspected_serial_ = readers_.size();
		file_.reset();
		fresh_.clear();
		fresh_bytes_ = 0;
		waits_for_picture_ = false;
		asked_ms_ = settings_.now_ms();
		guard_.process = 0;
		guard_.suspicion = true;
		guard_.suspect_pieces = reader->old_pieces;
		// The picture that was recorded when the device failed counts too.
		guard_.suspect_pixels = std::max(
			reader->most_pixels.load(std::memory_order_relaxed), reader->picture_pixels.load(std::memory_order_relaxed));
		guard_.suspect_pipeline = pipeline;
		guard_.suspect_refusals = refusals;
		guard_.watched = 0;
		doubted_pipeline_ = pipeline;
		version = ChangeGuardLocked();
		work = " (" + std::to_string(guard_.suspect_pieces) + " pieces, a largest picture of " +
			std::to_string(guard_.suspect_pixels) + " pixels)";
	}
	const bool saved = SaveGuard(version);
	Log(std::string(pipeline != 0 ? "the driver refused a pipeline" : "the GPU was lost") +
		" after the device read old pieces" + work + ". They are not used again in this start" +
		(saved ? "" : ", and the suspicion could not be written"));
	return true;
}

void ShaderStore::DeviceLost(const Reader* reader) {
	if (reader == nullptr || Suspect(reader, 0, 0)) return;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		waits_for_picture_ = false;
		if (built_serial_ == reader->serial) built_serial_ = 0;
		// A lost GPU says nothing about a refused pipeline.
		if (state_ != State::Watching || reader->serial <= suspected_serial_ || guard_.suspect_pipeline != 0) return;
	}
	NotTheCause("the GPU was lost");
}

bool ShaderStore::PipelineRefused(Reader* reader, uint64_t pipeline) {
	if (reader == nullptr) return false;
	uint32_t refusals = 0;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		uint32_t& count = reader->refusals[pipeline];
		refusals = count = std::min(count + 1, kRefusedAlways);
	}
	if (Suspect(reader, pipeline, refusals)) return true;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		if (reader->serial <= suspected_serial_ || reader->read_old.load(std::memory_order_acquire)) return false;
		// The driver refuses this pipeline without old pieces, and it will in each later start.
		const auto known = std::find_if(guard_.refused.begin(), guard_.refused.end(),
			[pipeline](const auto& entry) { return entry.first == pipeline; });
		const bool is_new = known == guard_.refused.end();
		if (is_new ? guard_.refused.size() < kRefusedAtMost : known->second < refusals) {
			if (is_new) guard_.refused.emplace_back(pipeline, refusals);
			else known->second = refusals;
			ChangeGuardLocked();
			AskWriterLocked(Reason::None);
		}
		if (state_ != State::Watching || guard_.suspect_pipeline != pipeline || refusals < guard_.suspect_refusals)
			return false;
	}
	NotTheCause("the same pipeline was refused");
	return false;
}

void ShaderStore::PipelineBuilt(const Reader* reader, uint64_t pipeline) {
	if (reader == nullptr || pipeline != doubted_pipeline_.load(std::memory_order_relaxed)) return;
	std::lock_guard<std::mutex> lock(mutex_);
	if (state_ != State::Watching || reader->serial <= suspected_serial_ || built_serial_ == reader->serial) return;
	// Dawn ends each open build without an error when the GPU is lost, so this alone proves nothing.
	built_serial_ = reader->serial;
	built_ms_ = settings_.now_ms();
}

// The device after the suspicion fails in the same way without old pieces.
void ShaderStore::NotTheCause(const char* what) {
	uint64_t version = 0;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		state_ = State::Off;
		ForgetSuspicionLocked();
		version = ChangeGuardLocked();
	}
	SaveGuard(version);
	Log(std::string(what) + " without old pieces too, so the file stays for the next start");
}

bool ShaderStore::AtRestLocked(int64_t time) const {
	return open_builds_ == 0 && time - asked_ms_ >= kRestMs;
}

bool ShaderStore::WantsPicture(int64_t* handed_over_ms) {
	const int64_t now = settings_.now_ms();
	std::lock_guard<std::mutex> lock(mutex_);
	if (state_ == State::Off || (read_nothing_ && state_ != State::Watching) || waits_for_picture_ || paused_ ||
		now < next_picture_ms_)
		return false;
	if (work_.picture && built_serial_ == 0 && !(WaitsForRestLocked() && AtRestLocked(now))) return false;
	waits_for_picture_ = true;
	*handed_over_ms = now;
	return true;
}

void ShaderStore::PictureLost() {
	std::lock_guard<std::mutex> lock(mutex_);
	waits_for_picture_ = false;
}

void ShaderStore::PictureFinished(const Reader* reader, int64_t handed_over_ms) {
	std::lock_guard<std::mutex> lock(mutex_);
	waits_for_picture_ = false;
	if (state_ == State::Off || reader == nullptr || reader->serial <= suspected_serial_) return;
	if (!work_.picture) {
		work_.picture = true;
		guard_.pictures = true;
		// A start that shows nothing cannot look for a cause, so only this one counts.
		if (state_ == State::Watching && suspected_serial_ == 0) ++guard_.watched;
		// The note of an earlier start ends with the first picture of this one.
		left_before_ = guard_.left = 0;
		ChangeGuardLocked();
		AskWriterLocked(Reason::None);
	}
	if (built_serial_ == reader->serial && handed_over_ms > built_ms_) {
		DropLocked("the driver built the refused pipeline without old pieces, so they were the cause");
		state_ = State::Off;
		AskWriterLocked(Reason::None);
		return;
	}
	if (built_serial_ < reader->serial) built_serial_ = 0;
	if (WaitsForRestLocked() && AtRestLocked(handed_over_ms)) RestLocked(*reader);
}

// The rest of a device without old pieces shows that they were the cause only when it did the same work
// as the device that failed. A smaller picture, or a part of the scene, may live for that reason alone.
bool ShaderStore::ProvesLocked(const Reader& reader) {
	const uint64_t pixels = reader.most_pixels.load(std::memory_order_relaxed);
	const bool proves = reader.asked.size() >= guard_.suspect_pieces && pixels >= guard_.suspect_pixels / 10 * 9;
	if (!proves) next_picture_ms_ = settings_.now_ms() + kLookAgainMs;
	if (proves || !std::exchange(told_undecided_, true)) {
		Log(std::string("the GPU works without old pieces") + (proves ? "" : ", but that proves nothing yet") +
			": it asked for " + std::to_string(reader.asked.size()) + " pieces and drew " + std::to_string(pixels) +
			" pixels, and the device before it had read " + std::to_string(guard_.suspect_pieces) +
			" and drawn " + std::to_string(guard_.suspect_pixels));
	}
	return proves;
}

void ShaderStore::RestLocked(const Reader& reader) {
	if (state_ == State::Watching) {
		if (!ProvesLocked(reader)) return;
		DropLocked("the GPU works without old pieces, so they were the cause");
		state_ = State::Off;
		AskWriterLocked(Reason::None);
		return;
	}
	if (unrested_reads_) {
		unrested_reads_ = false;
		guard_.process = 0;
		if (!counted_good_) {
			counted_good_ = true;
			guard_.open = false;
			if (++guard_.good >= kGoodStartsThatForgive) guard_.good = guard_.drops = 0;
		}
		ChangeGuardLocked();
		AskWriterLocked(Reason::None);
	}
	if (rested_) return;
	rested_ = true;
	Log("at rest: " + std::to_string(work_.read) + " pieces read, " + std::to_string(work_.made) + " new");
	if (!fresh_.empty() && !writes_failed_) AskWriterLocked(Reason::Rest);
}

void ShaderStore::Tick(size_t open_builds) {
	const int64_t now = settings_.now_ms();
	if (now < next_tick_ms_.load(std::memory_order_relaxed)) return;
	next_tick_ms_.store(now + kTickEveryMs, std::memory_order_relaxed);
	std::lock_guard<std::mutex> lock(mutex_);
	open_builds_ = open_builds;
	if (open_builds != 0) asked_ms_ = now;
	if (state_ != State::On || rested_ || writes_failed_ || writer_busy_) return;
	const uint64_t tenth = file_ ? file_->size / 10 : 0;
	if (now - written_ms_ < kWriteEveryMs || fresh_bytes_ < std::max(kWriteFromBytes, tenth)) return;
	AskWriterLocked(Reason::Load);
}

void ShaderStore::WriterMain() {
	SetWriterPriority(true);
	std::unique_lock<std::mutex> lock(mutex_);
	for (;;) {
		writer_wakes_.wait(lock, [this] { return stopping_ || guard_wanted_ || write_wanted_ != Reason::None; });
		if (stopping_) return;
		const uint64_t guard = std::exchange(guard_wanted_, false) ? guard_version_ : 0;
		const Reason reason = std::exchange(write_wanted_, Reason::None);
		writer_busy_ = true;
		lock.unlock();
		if (guard != 0 && !SaveGuard(guard)) Log("the guard file cannot be written");
		if (reason != Reason::None) Write(reason);
		lock.lock();
		writer_busy_ = false;
		writer_rests_.notify_all();
	}
}

void ShaderStore::Settle() {
	std::unique_lock<std::mutex> lock(mutex_);
	writer_rests_.wait(lock, [this] {
		return !writer_.joinable() || (!writer_busy_ && !guard_wanted_ && write_wanted_ == Reason::None);
	});
}

ShaderStore::Work ShaderStore::Done() {
	std::lock_guard<std::mutex> lock(mutex_);
	return work_;
}

void ShaderStore::Write(Reason reason) {
	const auto begin = std::chrono::steady_clock::now();
	std::unordered_map<Hash, PieceReference, HashOf> fresh;
	std::shared_ptr<File> old;
	std::vector<Hash> used;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		if (state_ != State::On) return;
		fresh = fresh_;
		old = file_;
		used = used_;
		written_ms_ = settings_.now_ms();
	}
	const bool away = reason == Reason::Away;
	if (away) SetWriterPriority(false);
	std::string why;
	std::shared_ptr<File> made;
	if (WriteNewFile(Order(used, old.get(), fresh), old.get(), fresh, &why)) made = ReadFile(&why);
	if (made) {
		std::lock_guard<std::mutex> lock(mutex_);
		// A write that ends after the pieces came under suspicion changes nothing more.
		if (state_ == State::On) {
			file_ = made;
			for (const auto& [hash, piece] : fresh) {
				const auto now = fresh_.find(hash);
				if (now == fresh_.end() || now->second != piece) continue;
				fresh_bytes_ -= piece->bytes.size();
				fresh_.erase(now);
			}
		}
	} else {
		std::lock_guard<std::mutex> lock(mutex_);
		writes_failed_ = true;
		fresh_.clear();
		fresh_bytes_ = 0;
	}
	const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
		std::chrono::steady_clock::now() - begin).count();
	const std::string where = " in " + std::to_string(ms) + " ms on thread " + std::to_string(ThreadNumber()) +
		(away ? ", as the app left the screen" : reason == Reason::Rest ? ", as the scene came to rest"
																		: ", while the scene loads");
	if (made) Log("wrote " + std::to_string(made->entries.size()) + " pieces, " + std::to_string(made->size) + " bytes," + where);
	else Log("no more writes in this start: " + why + where);
	if (away) SetWriterPriority(true);
}

// The pieces that this start used, then the rest in their old order, up to the limit of the file.
std::vector<ShaderStore::Entry> ShaderStore::Order(
	const std::vector<Hash>& used, const File* old,
	const std::unordered_map<Hash, PieceReference, HashOf>& fresh) const {
	std::vector<Entry> order;
	std::unordered_set<Hash, HashOf> taken;
	uint64_t length = sizeof(FileHead) + sizeof(Hash);
	const auto take = [&](const Hash& hash) {
		if (taken.count(hash) != 0) return;
		Entry entry;
		if (const auto made = fresh.find(hash); made != fresh.end()) {
			entry = {hash, made->second->key_size, static_cast<uint32_t>(made->second->bytes.size()), 0};
		} else {
			if (old == nullptr) return;
			const auto place = old->places.find(hash);
			if (place == old->places.end()) return;
			entry = old->entries[place->second];
		}
		const uint64_t more = sizeof(Entry) + sizeof(Hash) + entry.size;
		if (length + more > settings_.file_limit) return;
		length += more;
		taken.insert(hash);
		order.push_back(entry);
	};
	for (const Hash& hash : used) take(hash);
	if (old != nullptr)
		for (const Entry& entry : old->entries) take(entry.hash);
	return order;
}

bool ShaderStore::WriteNewFile(
	const std::vector<Entry>& order, const File* old,
	const std::unordered_map<Hash, PieceReference, HashOf>& fresh, std::string* why) {
	const auto failed = [why](const char* what) {
		*why = std::string(what) + ": " + std::strerror(errno);
		return false;
	};
	if (!MakeFolder(settings_.folder)) return failed("the folder cannot be made");
	FileHead head;
	head.count = order.size();
	head.library = HashText(settings_.library);
	head.system = HashText(settings_.system);
	std::vector<Entry> table = order;
	uint64_t place = sizeof head + table.size() * sizeof(Entry) + sizeof(Hash);
	for (Entry& entry : table) {
		entry.place = place;
		place += sizeof(Hash) + entry.size;
	}
	head.length = place;
	std::vector<uint8_t> bytes(sizeof head + table.size() * sizeof(Entry));
	std::memcpy(bytes.data(), &head, sizeof head);
	if (!table.empty()) std::memcpy(bytes.data() + sizeof head, table.data(), bytes.size() - sizeof head);
	const Hash sum = HashBytes(bytes.data(), bytes.size());

	const std::string made = Path(kNewStoreName);
	const int descriptor = OpenToWrite(made);
	if (descriptor < 0) return failed("the new file cannot be opened");
	bool written = WriteAll(descriptor, bytes.data(), bytes.size()) && WriteAll(descriptor, sum.data(), sizeof sum);
	for (size_t at = 0; written && at < order.size(); ++at) {
		const auto mine = fresh.find(order[at].hash);
		const PieceReference piece = mine != fresh.end() ? mine->second : ReadPiece(*old, order[at]);
		if (!piece) {
			::close(descriptor);
			::unlink(made.c_str());
			*why = "an old piece cannot be read";
			return false;
		}
		written = WriteAll(descriptor, order[at].hash.data(), sizeof(Hash)) &&
			WriteAll(descriptor, piece->bytes.data(), piece->bytes.size());
	}
	written = written && ::fsync(descriptor) == 0;
	// A file that comes under suspicion while it is written must not take the old one's place.
	std::lock_guard<std::mutex> lock(mutex_);
	const bool wanted = state_ == State::On;
	if (!Replace(descriptor, written && wanted, made, Path(kStoreName))) {
		if (!wanted) *why = "the old pieces came under suspicion";
		else return failed("the new file cannot be written");
		return false;
	}
	return true;
}

} // namespace null3d::host::webgpu
