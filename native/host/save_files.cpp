#include "save_files.h"

#include <algorithm>
#include <array>
#include <cerrno>
#include <charconv>
#include <csignal>
#include <dirent.h>
#include <fcntl.h>
#include <memory>
#include <string_view>
#include <sys/stat.h>
#include <system_error>
#include <thread>
#include <unistd.h>
#include <zlib.h>

namespace null3d::host {

namespace {

/** The most bytes that one value takes, as in the browser's store. */
constexpr uint64_t kMostValue = 4 << 20;

/** The most bytes that the values of all stores take together, as in the browser's store. */
constexpr uint64_t kMostBytes = 20 << 20;

/** What a value's file starts with. The check covers the kind and the value. */
struct FileHead {
	std::array<char, 4> mark = {'N', '3', 'D', 'S'};
	uint8_t version = 1;
	uint8_t text = 0;
	std::array<uint8_t, 2> unused{};
	uint32_t length = 0;
	uint32_t check = 0;
};
static_assert(sizeof(FileHead) == 16, "the head has no gaps");

uint32_t CheckOf(const SaveValue& value) {
	const uint8_t text = value.text ? 1 : 0;
	uLong check = crc32(0, &text, 1);
	// Without an address for its bytes the checksum would start again from nothing.
	if (!value.bytes.empty())
		check = crc32(check, value.bytes.data(), static_cast<uInt>(value.bytes.size()));
	return static_cast<uint32_t>(check);
}

/** True when bytes are valid UTF-8 with no overlong, surrogate or out-of-range value. */
bool ValidUtf8(const std::vector<uint8_t>& bytes) {
	size_t at = 0;
	while (at < bytes.size()) {
		const uint8_t first = bytes[at++];
		if (first < 0x80) continue;
		uint32_t value = 0;
		size_t more = 0;
		if (first >= 0xc2 && first <= 0xdf) {
			value = first & 0x1f;
			more = 1;
		} else if (first >= 0xe0 && first <= 0xef) {
			value = first & 0x0f;
			more = 2;
		} else if (first >= 0xf0 && first <= 0xf4) {
			value = first & 0x07;
			more = 3;
		} else {
			return false;
		}
		if (at + more > bytes.size()) return false;
		for (size_t i = 0; i < more; i++) {
			const uint8_t next = bytes[at++];
			if ((next & 0xc0) != 0x80) return false;
			value = (value << 6) | (next & 0x3f);
		}
		if (more == 1 && value < 0x80) return false;
		if (more == 2 && value < 0x800) return false;
		if (more == 3 && value < 0x10000) return false;
		if (value >= 0xd800 && value <= 0xdfff) return false;
		if (value > 0x10ffff) return false;
	}
	return true;
}

/** An open file or folder, which closes at the end of its block. */
class Handle {
public:
	Handle(const std::string& path, int flags) : file_(open(path.c_str(), flags | O_CLOEXEC, 0600)) {}
	~Handle() { Close(); }
	Handle(const Handle&) = delete;
	Handle& operator=(const Handle&) = delete;
	explicit operator bool() const { return file_ >= 0; }
	int get() const { return file_; }
	bool Close() {
		return file_ < 0 || close(std::exchange(file_, -1)) == 0;
	}

private:
	int file_;
};

/** The fault of the last system call that failed. After the file changed, no room left is storage. */
SaveAnswer Failed(const std::string& what, bool after_commit = false) {
	const int reason = errno;
	const bool full = !after_commit && (reason == ENOSPC || reason == EDQUOT);
	return {
		full ? SaveFault::kNoRoom : SaveFault::kStorage,
		what + ": " + std::strerror(reason),
		std::nullopt,
		{}};
}

/** Waits until the disk holds what was written to a file, or the names that a folder holds. */
bool Flush(int file) {
#ifdef __APPLE__
	return fcntl(file, F_FULLFSYNC) == 0;
#else
	return fsync(file) == 0;
#endif
}

bool FlushFolder(const std::string& path) {
	const Handle folder(path, O_RDONLY | O_DIRECTORY);
	return folder && Flush(folder.get());
}

bool WriteAll(int file, const void* data, size_t length) {
	const auto* at = static_cast<const uint8_t*>(data);
	while (length > 0) {
		const ssize_t wrote = write(file, at, length);
		if (wrote < 0 && errno == EINTR) continue;
		if (wrote <= 0) {
			if (wrote == 0) errno = EIO;
			return false;
		}
		at += wrote;
		length -= static_cast<size_t>(wrote);
	}
	return true;
}

bool ReadExact(int file, void* data, size_t length) {
	auto* at = static_cast<uint8_t*>(data);
	while (length > 0) {
		const ssize_t got = read(file, at, length);
		if (got < 0 && errno == EINTR) continue;
		if (got <= 0) {
			if (got == 0) errno = EIO;
			return false;
		}
		at += got;
		length -= static_cast<size_t>(got);
	}
	return true;
}

/** A name as a file's name: two digits for each character, so that no name means a path. */
std::string ToHex(const std::string& name) {
	constexpr char kDigits[] = "0123456789abcdef";
	std::string hex;
	for (const char character : name) {
		const auto code = static_cast<uint8_t>(character);
		hex += kDigits[code >> 4];
		hex += kDigits[code & 15];
	}
	return hex;
}

/** The name that a file's name stands for, or nothing for a file that no store made. */
std::optional<std::string> FromHex(const std::string& hex) {
	const auto digit = [](char c) {
		return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
	};
	if (hex.empty() || hex.size() % 2 != 0) return std::nullopt;
	std::string name;
	for (size_t i = 0; i < hex.size(); i += 2) {
		const int high = digit(hex[i]);
		const int low = digit(hex[i + 1]);
		if (high < 0 || low < 0) return std::nullopt;
		name += static_cast<char>(high << 4 | low);
	}
	return name;
}

/** The names in a folder, as the stores made them. A folder that is not there holds none. */
bool List(const std::string& path, std::vector<std::string>* names) {
	const std::unique_ptr<DIR, int (*)(DIR*)> folder(opendir(path.c_str()), &closedir);
	if (!folder) return errno == ENOENT;
	errno = 0;
	while (const dirent* entry = readdir(folder.get()))
		if (std::optional<std::string> name = FromHex(entry->d_name)) names->push_back(*name);
	return errno == 0;
}

/** What the file that a process writes starts with. The process's number follows. */
constexpr std::string_view kPart = "part-";

/** Deletes what a process that ended in the middle of a write left behind. */
void DropOldParts(const std::string& scratch) {
	const std::unique_ptr<DIR, int (*)(DIR*)> folder(opendir(scratch.c_str()), &closedir);
	if (!folder) return;
	while (const dirent* entry = readdir(folder.get())) {
		const std::string_view name = entry->d_name;
		if (!name.starts_with(kPart)) continue;
		pid_t process = 0;
		std::from_chars(name.data() + kPart.size(), name.data() + name.size(), process);
		if (process > 0 && process != getpid() && kill(process, 0) != 0)
			unlink((scratch + '/' + entry->d_name).c_str());
	}
}

/** Makes a folder that is missing, and puts its name on the disk. */
bool MakeFolder(const std::string& path) {
	if (mkdir(path.c_str(), 0700) != 0) return errno == EEXIST;
	return FlushFolder(path.substr(0, path.rfind('/')));
}

} // namespace

SaveFiles& SaveFiles::App() {
	// No thread of the process may outlive the writer, so nothing ever destroys it.
	static SaveFiles* const files = new SaveFiles;
	return *files;
}

void SaveFiles::UseFolders(std::string values, std::string scratch) {
	const std::lock_guard<std::mutex> lock(mutex_);
	if (!values_.empty()) return;
	values_ = std::move(values);
	scratch_ = std::move(scratch);
}

void SaveFiles::Get(std::string store, std::string name, Done done) {
	Ask([this, key = Key(std::move(store), std::move(name))] { return Read(key); }, std::move(done));
}

void SaveFiles::Set(std::string store, std::string name, SaveValue value, Done done) {
	Ask(
		[this, key = Key(std::move(store), std::move(name)), value = std::move(value)] {
			return Write(key, value);
		},
		std::move(done));
}

void SaveFiles::Delete(std::string store, std::string name, Done done) {
	Ask(
		[this, key = Key(std::move(store), std::move(name))] { return Remove(key); },
		std::move(done));
}

void SaveFiles::Names(std::string store, Done done) {
	Ask(
		[this, store = std::move(store)] {
			SaveAnswer answer;
			for (const auto& [key, bytes] : *sizes_)
				if (key.first == store) answer.names.push_back(key.second);
			return answer;
		},
		std::move(done));
}

void SaveFiles::Ask(std::function<SaveAnswer()> work, Done done) {
	{
		std::unique_lock<std::mutex> lock(mutex_);
		if (!runs_) {
			try {
				std::thread([this] { Run(); }).detach();
			} catch (const std::system_error& failure) {
				lock.unlock();
				done({SaveFault::kStorage, failure.what(), std::nullopt, {}});
				return;
			}
			runs_ = true;
		}
		calls_.emplace_back(std::move(work), std::move(done));
	}
	wake_.notify_one();
}

void SaveFiles::Run() {
	for (;;) {
		std::unique_lock<std::mutex> lock(mutex_);
		wake_.wait(lock, [this] { return !calls_.empty(); });
		auto [work, done] = std::move(calls_.front());
		calls_.pop_front();
		lock.unlock();
		SaveAnswer answer;
		try {
			answer = Open();
			if (answer.fault == SaveFault::kNone) answer = work();
		} catch (const std::exception& failure) {
			answer = {SaveFault::kStorage, failure.what(), std::nullopt, {}};
		}
		done(std::move(answer));
	}
}

/** Counts the values once. A folder that cannot be read fails this call, and the next one tries again. */
SaveAnswer SaveFiles::Open() {
	if (sizes_) return {};
	if (values_.empty())
		return {SaveFault::kStorage, "the app has no folder for saved games", std::nullopt, {}};
	DropOldParts(scratch_);
	std::map<Key, uint64_t> sizes;
	std::vector<std::string> stores;
	if (!List(values_, &stores)) return Failed("the folder of the saved games cannot be read");
	for (const std::string& store : stores) {
		std::vector<std::string> names;
		if (!List(Folder(store), &names)) return Failed("a folder of saved games cannot be read");
		for (const std::string& name : names) {
			struct stat facts{};
			if (stat(File({store, name}).c_str(), &facts) != 0)
				return Failed("a saved game cannot be read");
			const auto bytes = static_cast<uint64_t>(facts.st_size);
			sizes[{store, name}] = bytes - std::min<uint64_t>(bytes, sizeof(FileHead));
		}
	}
	sizes_ = std::move(sizes);
	return {};
}

SaveAnswer SaveFiles::Read(const Key& key) {
	const std::string what = '"' + key.second + "\" cannot be read";
	const auto damaged = [&key] {
		return SaveAnswer{
			SaveFault::kDamaged, "the file of \"" + key.second + "\" is damaged", std::nullopt, {}};
	};
	const Handle file(File(key), O_RDONLY);
	if (!file) return errno == ENOENT ? SaveAnswer{} : Failed(what);
	struct stat facts{};
	if (fstat(file.get(), &facts) != 0) return Failed(what);
	if (facts.st_size < static_cast<off_t>(sizeof(FileHead))) return damaged();
	FileHead head;
	if (!ReadExact(file.get(), &head, sizeof head)) return Failed(what);
	const FileHead made;
	const uint64_t size = static_cast<uint64_t>(facts.st_size);
	if (head.mark != made.mark || head.version != made.version ||
		(head.text != 0 && head.text != 1) || head.length > kMostValue ||
		size != sizeof(FileHead) + static_cast<uint64_t>(head.length))
		return damaged();
	std::vector<uint8_t> bytes(head.length);
	if (!ReadExact(file.get(), bytes.data(), bytes.size())) return Failed(what);
	SaveValue value{head.text != 0, std::move(bytes)};
	if (head.check != CheckOf(value) || (value.text && !ValidUtf8(value.bytes))) return damaged();
	SaveAnswer answer;
	answer.value = std::move(value);
	return answer;
}

SaveAnswer SaveFiles::Write(const Key& key, const SaveValue& value) {
	if (value.bytes.size() > kMostValue)
		return {
			SaveFault::kTotal,
			'"' + key.second + "\" takes " + std::to_string(value.bytes.size()) +
				" bytes, and one value takes at most " + std::to_string(kMostValue) + ".",
			std::nullopt,
			{}};
	uint64_t others = 0;
	for (const auto& [held, bytes] : *sizes_)
		if (held != key) others += bytes;
	if (others + value.bytes.size() > kMostBytes)
		return {
			SaveFault::kTotal,
			'"' + key.second + "\" takes " + std::to_string(value.bytes.size()) +
				" bytes, and the other saved values take " + std::to_string(others) +
				". All stores together keep at most " + std::to_string(kMostBytes) + " bytes.",
			std::nullopt,
			{}};
	const std::string what = '"' + key.second + "\" was not saved";
	if (!MakeFolder(values_) || !MakeFolder(Folder(key.first)) || !MakeFolder(scratch_))
		return Failed(what);
	// An app may run in more than one process, and each needs a file of its own to write to.
	const std::string part = scratch_ + '/' + std::string(kPart) + std::to_string(getpid());
	FileHead head;
	head.text = value.text ? 1 : 0;
	head.length = static_cast<uint32_t>(value.bytes.size());
	head.check = CheckOf(value);
	Handle file(part, O_WRONLY | O_CREAT | O_TRUNC);
	const bool written = file && WriteAll(file.get(), &head, sizeof head) &&
		WriteAll(file.get(), value.bytes.data(), value.bytes.size()) && Flush(file.get()) &&
		file.Close() && rename(part.c_str(), File(key).c_str()) == 0;
	if (!written) {
		const SaveAnswer answer = Failed(what);
		unlink(part.c_str());
		return answer;
	}
	(*sizes_)[key] = value.bytes.size();
	return FlushFolder(Folder(key.first)) ? SaveAnswer{} : Failed(what, true);
}

SaveAnswer SaveFiles::Remove(const Key& key) {
	const std::string what = '"' + key.second + "\" was not deleted";
	if (unlink(File(key).c_str()) != 0) return errno == ENOENT ? SaveAnswer{} : Failed(what);
	sizes_->erase(key);
	return FlushFolder(Folder(key.first)) ? SaveAnswer{} : Failed(what, true);
}

std::string SaveFiles::Folder(const std::string& store) const {
	return values_ + '/' + ToHex(store);
}

std::string SaveFiles::File(const Key& key) const {
	return Folder(key.first) + '/' + ToHex(key.second);
}

} // namespace null3d::host
