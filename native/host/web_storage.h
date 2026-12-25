#pragma once

#include <map>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace null3d::host {

// The native page's local and session storage: small key-value notes the engine keeps. Local notes
// stay in one file in the folder that the platform names. Session notes stay in memory for this
// host only. A missing or damaged file counts as empty storage, and a write that fails leaves the
// previous file whole.
class WebStorage {
public:
	// `folder` is the folder that keeps the storage files. An empty folder keeps nothing.
	explicit WebStorage(std::string folder);

	WebStorage(const WebStorage&) = delete;
	WebStorage& operator=(const WebStorage&) = delete;

	// True when a folder was named, so the storage hooks exist.
	bool available() const { return !folder_.empty(); }

	// Reads one item, or nullopt when it is absent or the file cannot be read.
	std::optional<std::string> Get(const std::string& kind, const std::string& key);

	// Stores one item, or reports false when the file cannot be written.
	bool Set(const std::string& kind, const std::string& key, const std::string& value);

	// Removes one item, or reports false when the file cannot be written.
	bool Remove(const std::string& kind, const std::string& key);

	// Removes every item of one kind.
	bool Clear(const std::string& kind);

	// The keys of one kind, in a stable order.
	std::vector<std::string> Keys(const std::string& kind);

private:
	struct KindData {
		std::map<std::string, std::string> items;
		bool loaded = false;
	};

	KindData* Kind(const std::string& kind);
	const KindData* Kind(const std::string& kind) const;
	std::string Path(const std::string& kind) const;
	bool Load(KindData* data, const std::string& kind) const;
	bool Save(const KindData& data, const std::string& kind) const;

	std::string folder_;
	mutable std::mutex mutex_;
	KindData local_;
	KindData session_;
};

} // namespace null3d::host
