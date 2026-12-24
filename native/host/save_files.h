#pragma once

#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <mutex>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace null3d::host {

/** Why a call of a game's store failed. The script gives each reason its own error code. */
enum class SaveFault { kNone, kStorage, kDamaged, kTotal, kNoRoom };

/** A value that a game saves: text in UTF-8, or bytes. */
struct SaveValue {
	bool text = false;
	std::vector<uint8_t> bytes;
};

/** The answer to one call. A value that was never saved is no fault and has no `value`. */
struct SaveAnswer {
	SaveFault fault = SaveFault::kNone;
	std::string message;
	std::optional<SaveValue> value;
	std::vector<std::string> names;
};

/**
 * The files of every store of an app, one file for each value.
 *
 * One writer serves the whole process on a thread of its own, so the calls of every scene and worker
 * run one after another, also across a scene that closes and one that opens. A write goes to a second
 * file first. Once the disk holds that file, it takes the place of the old one in one step. So an app
 * that ends at any moment leaves the old value or the new one, and never a part of one.
 */
class SaveFiles {
public:
	using Done = std::function<void(SaveAnswer)>;

	/** The writer of this process. It lives until the process ends. */
	static SaveFiles& App();

	/**
	 * Sets the folder of the values, and the folder of the file that is being written. Both must be on
	 * one disk. The second stays out of the phone's backup. Only the first call counts.
	 */
	void UseFolders(std::string values, std::string scratch);

	/**
	 * Each call answers on the writer's thread, in the order of the calls. Where that thread cannot
	 * start, the call answers at once with a fault.
	 */
	void Get(std::string store, std::string name, Done done);
	void Set(std::string store, std::string name, SaveValue value, Done done);
	void Delete(std::string store, std::string name, Done done);
	void Names(std::string store, Done done);

private:
	using Key = std::pair<std::string, std::string>;

	SaveFiles() = default;
	void Ask(std::function<SaveAnswer()> work, Done done);
	void Run();
	SaveAnswer Open();
	SaveAnswer Read(const Key& key);
	SaveAnswer Write(const Key& key, const SaveValue& value);
	SaveAnswer Remove(const Key& key);
	std::string Folder(const std::string& store) const;
	std::string File(const Key& key) const;

	std::mutex mutex_;
	std::condition_variable wake_;
	std::deque<std::pair<std::function<SaveAnswer()>, Done>> calls_;
	bool runs_ = false;
	std::string values_;
	std::string scratch_;
	/** The bytes of every value, which the writer's thread counts once and then keeps. */
	std::optional<std::map<Key, uint64_t>> sizes_;
};

} // namespace null3d::host
