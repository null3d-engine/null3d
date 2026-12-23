#include "web_storage.h"

#include <cerrno>
#include <cstdint>
#include <cstring>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace null3d::host {

namespace {

constexpr char kMagic[8] = {'N', '3', 'W', 'S', 'T', 'R', '1', '\0'};
constexpr size_t kMaxFileBytes = 16u << 20;
constexpr size_t kMaxItems = 4096;
constexpr size_t kMaxKeyBytes = 2048;
constexpr size_t kMaxValueBytes = 1u << 20;

void PutU32(std::vector<uint8_t>* out, uint32_t value) {
	out->push_back(static_cast<uint8_t>(value & 0xffu));
	out->push_back(static_cast<uint8_t>((value >> 8u) & 0xffu));
	out->push_back(static_cast<uint8_t>((value >> 16u) & 0xffu));
	out->push_back(static_cast<uint8_t>((value >> 24u) & 0xffu));
}

bool ReadU32(const std::vector<uint8_t>& in, size_t* at, uint32_t* value) {
	if (*at + 4 > in.size()) return false;
	const size_t p = *at;
	*value = static_cast<uint32_t>(in[p]) | (static_cast<uint32_t>(in[p + 1]) << 8u) |
		(static_cast<uint32_t>(in[p + 2]) << 16u) | (static_cast<uint32_t>(in[p + 3]) << 24u);
	*at += 4;
	return true;
}

bool ReadAll(int fd, std::vector<uint8_t>* bytes, size_t limit) {
	struct stat info {};
	if (fstat(fd, &info) != 0 || info.st_size < 0) return false;
	const auto size = static_cast<uint64_t>(info.st_size);
	if (size > limit) return false;
	bytes->resize(static_cast<size_t>(size));
	size_t got = 0;
	while (got < bytes->size()) {
		const ssize_t n = read(fd, bytes->data() + got, bytes->size() - got);
		if (n < 0) {
			if (errno == EINTR) continue;
			return false;
		}
		if (n == 0) return false;
		got += static_cast<size_t>(n);
	}
	return true;
}

bool WriteAll(int fd, const uint8_t* bytes, size_t size) {
	size_t put = 0;
	while (put < size) {
		const ssize_t n = write(fd, bytes + put, size - put);
		if (n < 0) {
			if (errno == EINTR) continue;
			return false;
		}
		if (n == 0) return false;
		put += static_cast<size_t>(n);
	}
	return true;
}

} // namespace

WebStorage::WebStorage(std::string folder) : folder_(std::move(folder)) {
	if (!folder_.empty()) mkdir(folder_.c_str(), 0700);
}

WebStorage::KindData* WebStorage::Kind(const std::string& kind) {
	if (kind == "local") return &local_;
	if (kind == "session") return &session_;
	return nullptr;
}

const WebStorage::KindData* WebStorage::Kind(const std::string& kind) const {
	if (kind == "local") return &local_;
	if (kind == "session") return &session_;
	return nullptr;
}

std::string WebStorage::Path(const std::string& kind) const {
	return folder_ + (folder_.back() == '/' ? "" : "/") + "web-storage." + kind;
}

bool WebStorage::Load(KindData* data, const std::string& kind) const {
	if (data->loaded) return true;
	data->loaded = true;
	if (kind != "local" || folder_.empty()) return true;
	const std::string path = Path(kind);
	const int fd = open(path.c_str(), O_RDONLY | O_CLOEXEC);
	if (fd < 0) return errno == ENOENT;
	std::vector<uint8_t> bytes;
	const bool read = ReadAll(fd, &bytes, kMaxFileBytes);
	close(fd);
	if (!read || bytes.size() < sizeof(kMagic) + 4) return true;
	if (std::memcmp(bytes.data(), kMagic, sizeof(kMagic)) != 0) return true;
	size_t at = sizeof(kMagic);
	uint32_t count = 0;
	if (!ReadU32(bytes, &at, &count) || count > kMaxItems) return true;
	std::map<std::string, std::string> items;
	for (uint32_t i = 0; i < count; ++i) {
		uint32_t key_size = 0;
		uint32_t value_size = 0;
		if (!ReadU32(bytes, &at, &key_size) || key_size > kMaxKeyBytes ||
			at + key_size > bytes.size())
			return true;
		const std::string key(
			reinterpret_cast<const char*>(bytes.data() + at), static_cast<size_t>(key_size));
		at += key_size;
		if (!ReadU32(bytes, &at, &value_size) || value_size > kMaxValueBytes ||
			at + value_size > bytes.size())
			return true;
		const std::string value(
			reinterpret_cast<const char*>(bytes.data() + at), static_cast<size_t>(value_size));
		at += value_size;
		items[key] = value;
	}
	if (at != bytes.size()) return true;
	data->items = std::move(items);
	return true;
}

bool WebStorage::Save(const KindData& data, const std::string& kind) const {
	if (folder_.empty()) return false;
	if (data.items.size() > kMaxItems) return false;
	if (kind != "local") return true;
	std::vector<uint8_t> bytes;
	bytes.reserve(sizeof(kMagic) + 4);
	bytes.insert(bytes.end(), kMagic, kMagic + sizeof(kMagic));
	PutU32(&bytes, static_cast<uint32_t>(data.items.size()));
	for (const auto& [key, value] : data.items) {
		if (key.size() > kMaxKeyBytes || value.size() > kMaxValueBytes) return false;
		const size_t record = 4 + key.size() + 4 + value.size();
		if (bytes.size() + record > kMaxFileBytes) return false;
		PutU32(&bytes, static_cast<uint32_t>(key.size()));
		bytes.insert(bytes.end(), key.begin(), key.end());
		PutU32(&bytes, static_cast<uint32_t>(value.size()));
		bytes.insert(bytes.end(), value.begin(), value.end());
	}
	const std::string path = Path(kind);
	const std::string temp = path + ".new";
	const int fd = open(temp.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
	if (fd < 0) return false;
	const bool wrote = WriteAll(fd, bytes.data(), bytes.size()) && fsync(fd) == 0;
	const bool closed = close(fd) == 0;
	if (!wrote || !closed) {
		unlink(temp.c_str());
		return false;
	}
	if (rename(temp.c_str(), path.c_str()) != 0) {
		unlink(temp.c_str());
		return false;
	}
	return true;
}

std::optional<std::string> WebStorage::Get(const std::string& kind, const std::string& key) {
	std::lock_guard<std::mutex> lock(mutex_);
	KindData* data = Kind(kind);
	if (data == nullptr || !Load(data, kind)) return std::nullopt;
	const auto found = data->items.find(key);
	if (found == data->items.end()) return std::nullopt;
	return found->second;
}

bool WebStorage::Set(const std::string& kind, const std::string& key, const std::string& value) {
	std::lock_guard<std::mutex> lock(mutex_);
	KindData* data = Kind(kind);
	if (data == nullptr || key.size() > kMaxKeyBytes || value.size() > kMaxValueBytes) return false;
	if (!Load(data, kind)) return false;
	KindData next = *data;
	next.loaded = true;
	next.items[key] = value;
	if (!Save(next, kind)) return false;
	*data = std::move(next);
	return true;
}

bool WebStorage::Remove(const std::string& kind, const std::string& key) {
	std::lock_guard<std::mutex> lock(mutex_);
	KindData* data = Kind(kind);
	if (data == nullptr || !Load(data, kind)) return false;
	if (data->items.find(key) == data->items.end()) return true;
	KindData next = *data;
	next.loaded = true;
	next.items.erase(key);
	if (!Save(next, kind)) return false;
	*data = std::move(next);
	return true;
}

bool WebStorage::Clear(const std::string& kind) {
	std::lock_guard<std::mutex> lock(mutex_);
	KindData* data = Kind(kind);
	if (data == nullptr || !Load(data, kind)) return false;
	KindData next;
	next.loaded = true;
	if (!Save(next, kind)) return false;
	*data = std::move(next);
	return true;
}

std::vector<std::string> WebStorage::Keys(const std::string& kind) {
	std::lock_guard<std::mutex> lock(mutex_);
	KindData* data = Kind(kind);
	if (data == nullptr || !Load(data, kind)) return {};
	std::vector<std::string> keys;
	keys.reserve(data->items.size());
	for (const auto& item : data->items) keys.push_back(item.first);
	return keys;
}

} // namespace null3d::host
