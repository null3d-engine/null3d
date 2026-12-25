#pragma once

#include <array>
#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace null3d::host::webgpu {

// What the system says about how an earlier process of this app ended.
enum class ProcessEnd {
	// The system keeps no such records.
	NotKept,
	// It keeps them, but has none for that process.
	NotFound,
	// A crash in native code, a hang, or an end without a known reason.
	LikeADriverFault,
	// The player, the system or the app itself ended the process.
	Harmless,
};

enum class ShaderStoreMode { On, Empty, Off };

struct ShaderStoreSettings {
	// The app's own folder for the store. Without one there is no store.
	std::string folder;
	// What made the graphics library, and what made the system with its driver. Another value in either
	// one means that the file's pieces are no longer trusted.
	std::string library;
	std::string system;
	ShaderStoreMode mode = ShaderStoreMode::On;
	// How the process with this number ended, if it ended after this time in milliseconds since 1970.
	std::function<ProcessEnd(int64_t process, int64_t after_ms)> how_ended;
	std::function<void(const std::string&)> log;
	// The time in milliseconds on a clock that never goes back. Tests set their own.
	std::function<int64_t()> now_ms;
	uint64_t file_limit = 32u << 20;
};

// Keeps compiled shaders between the starts of an app, in one file of the app's own folder.
//
// Dawn asks for each piece by key and hands over each new piece, on any thread. The driver trusts its
// own old code, so a driver that fails on it could stop an app at every start. A small guard file
// prevents that. It holds a mark while the scene loads from old pieces, a suspicion after a device
// that had read such pieces was lost, and the number of times that the file was dropped.
class ShaderStore {
public:
	using Hash = std::array<uint64_t, 2>;
	struct HashOf {
		size_t operator()(const Hash& hash) const { return static_cast<size_t>(hash[0]); }
	};
	// One device that uses the store. The store owns it for as long as the process lives.
	struct Reader {
		ShaderStore* store = nullptr;
		// True once the device got a piece that an earlier start had compiled.
		std::atomic<bool> read_old{false};
		uint64_t serial = 0;
		// The pixels of all render passes in the picture that is recorded now, and in the largest
		// picture so far. They tell whether two devices drew the same.
		std::atomic<uint64_t> picture_pixels{0};
		std::atomic<uint64_t> most_pixels{0};
		void Draws(uint64_t pixels) { picture_pixels.fetch_add(pixels, std::memory_order_relaxed); }
		void PictureEnds();
		// The different pieces that the device asked for, and how many of them an earlier start had
		// compiled. The store's lock guards both.
		std::unordered_set<Hash, HashOf> asked;
		uint64_t old_pieces = 0;
		// How often the driver refused each pipeline on this device, counted up to a limit.
		std::unordered_map<uint64_t, uint32_t> refusals;
	};

	explicit ShaderStore(ShaderStoreSettings settings);
	~ShaderStore();

	ShaderStore(const ShaderStore&) = delete;
	ShaderStore& operator=(const ShaderStore&) = delete;

	// The store that all devices of this process share. The first call opens it, and nothing closes it:
	// the driver may still hand over a piece while the process ends.
	static ShaderStore& OpenForProcess(ShaderStoreSettings settings);
	// The same store, or null before it is opened.
	static ShaderStore* ForProcess();

	// True when the start before this one read pieces of an earlier start and ended as a fault that
	// the guard saw. The engine leaves its calibration without a result then.
	bool StartReadOldPieces() const { return start_read_old_; }
	// Asks this start to read nothing from the store and write nothing to it, leaving the file as
	// it is. An open suspicion is still answered, and may drop the file.
	void ReadNothing();

	// A reader for a new device, or null when the device gets no store.
	Reader* AddDevice();

	// Dawn's two calls for a piece, the first one without room to ask for its size. Returns the size, or
	// zero for a piece that is not there. The second call gets the piece of the first one, also when a
	// write has replaced the file between them.
	size_t Load(Reader* reader, const uint8_t* key, size_t key_size, uint8_t* value, size_t value_size);
	void Store(const uint8_t* key, size_t key_size, const uint8_t* value, size_t value_size);

	// The app left the front, came back to it, or went out of sight after it had left the front.
	void Paused();
	void Resumed();
	void Stopped();

	// Tells the store that a device is gone, and not because the app destroyed it.
	void DeviceLost(const Reader* reader);
	// The number of a text, never zero. A pipeline's number stands for its shaders and its whole state.
	static uint64_t NumberOf(const std::string& text);
	// Tells the store that the driver refused a pipeline. Returns true when the device had read old pieces
	// and met more refusals of this pipeline than a device without them, so that the caller ends the
	// device and the next one starts without old pieces.
	bool PipelineRefused(Reader* reader, uint64_t pipeline);
	// Tells the store that a build of this pipeline ended without an error. That may answer a doubt about
	// the pipeline, once a later picture has shown that the GPU was still there.
	void PipelineBuilt(const Reader* reader, uint64_t pipeline);
	// True when this message of Dawn means that the driver refused a pipeline. A lost GPU and a lack of
	// memory also end a build, and they say nothing about the pipeline.
	static bool IsRefusal(const std::string& message);

	// True when the store needs to know the end of a picture that is handed over now.
	bool WantsPicture(int64_t* handed_over_ms);
	// The GPU has finished a picture that was handed over at this time, on a device that still lives.
	void PictureFinished(const Reader* reader, int64_t handed_over_ms);
	// The picture's end did not come, so the store asks for another one.
	void PictureLost();

	// Looks whether a write is due. `open_builds` is the number of pipelines that the driver still makes.
	void Tick(size_t open_builds);

	// Waits until the writing thread has nothing left to do, for tests.
	void Settle();
	// The pieces that this process read from the file and those that it got new, and whether the GPU
	// has finished a picture.
	struct Work {
		uint64_t read = 0;
		uint64_t made = 0;
		bool picture = false;
	};
	Work Done();

private:
	struct Entry {
		Hash hash{};
		uint32_t key_size = 0;
		uint32_t size = 0;
		uint64_t place = 0;
	};
	struct File {
		~File();
		int descriptor = -1;
		uint64_t size = 0;
		std::vector<Entry> entries;
		std::unordered_map<Hash, size_t, HashOf> places;
	};
	struct Piece {
		uint32_t key_size = 0;
		std::vector<uint8_t> bytes;
	};
	using PieceReference = std::shared_ptr<const Piece>;

	// What the guard file holds.
	struct Guard {
		std::string library;
		std::string system;
		// The process that reads old pieces now, or zero, with the time at which it began.
		int64_t process = 0;
		int64_t since_ms = 0;
		bool pictures = false;
		// Starts one after the other that left before any finished picture.
		uint32_t left = 0;
		bool suspicion = false;
		// What the device under suspicion did, which the next one must do too before its rest proves
		// anything: its different old pieces and the pixels of its largest picture.
		uint64_t suspect_pieces = 0;
		uint64_t suspect_pixels = 0;
		// The pipeline that the driver refused on it, or zero for a lost GPU.
		uint64_t suspect_pipeline = 0;
		// How often the driver had refused it there.
		uint32_t suspect_refusals = 0;
		// The starts that began under the suspicion and finished a picture.
		uint32_t watched = 0;
		uint32_t drops = 0;
		// Starts in a row that read old pieces and came to rest.
		uint32_t good = 0;
		// A start has read old pieces and has not yet come to rest.
		bool open = false;
		// The pipelines of this app that the driver refuses also without old pieces, and how often on one
		// device: the engine tries a refused pipeline again, and the second try may work.
		std::vector<std::pair<uint64_t, uint32_t>> refused;
	};
	// On: reads and writes. Watching: a suspicion waits for its proof. Off: neither, until the process ends.
	enum class State { On, Watching, Off };
	enum class Reason { None, Load, Rest, Away };

	void Open();
	std::shared_ptr<File> ReadFile(std::string* why) const;
	PieceReference ReadPiece(const File& file, const Entry& entry) const;
	bool ReadGuard(Guard* guard) const;
	// Writes the guard as it stands now, unless a write at this version or a later one has been made.
	bool SaveGuard(uint64_t version);
	uint64_t ChangeGuardLocked() { return ++guard_version_; }
	uint64_t DropLocked(const std::string& why);
	void ForgetSuspicionLocked();
	uint64_t MarkLocked();
	bool AtRestLocked(int64_t time) const;
	void RestLocked(const Reader& reader);
	bool ProvesLocked(const Reader& reader);
	bool OrderIsWorthAWriteLocked() const;
	bool WaitsForRestLocked() const;
	uint32_t KnownRefusalsLocked(uint64_t pipeline) const;
	bool Suspect(const Reader* reader, uint64_t pipeline, uint32_t refusals);
	void NotTheCause(const char* what);
	void AskWriterLocked(Reason reason);
	void WriterMain();
	void Write(Reason reason);
	std::vector<Entry> Order(
		const std::vector<Hash>& used, const File* old,
		const std::unordered_map<Hash, PieceReference, HashOf>& fresh) const;
	bool WriteNewFile(
		const std::vector<Entry>& order, const File* old,
		const std::unordered_map<Hash, PieceReference, HashOf>& fresh, std::string* why);
	std::string Path(const char* name) const { return settings_.folder + "/" + name; }
	void Log(const std::string& text) const;

	ShaderStoreSettings settings_;
	int lock_descriptor_ = -1;

	std::mutex mutex_;
	State state_ = State::Off;
	std::vector<std::unique_ptr<Reader>> readers_;
	std::shared_ptr<File> file_;
	std::unordered_map<Hash, PieceReference, HashOf> fresh_;
	uint64_t fresh_bytes_ = 0;
	// What this start asked for and got, in order, and what it made itself.
	std::vector<Hash> used_;
	std::unordered_set<Hash, HashOf> made_here_;
	Guard guard_;
	uint64_t guard_version_ = 0;
	uint64_t mark_version_ = 0;
	uint32_t left_before_ = 0;
	uint64_t suspected_serial_ = 0;
	// The app is not in front. It may still stand behind a dialog and load on.
	bool paused_ = false;
	// The app is out of sight too. No old pieces go to the driver then.
	bool stopped_ = false;
	// The first scene has come to rest, so nothing is written during play.
	bool rested_ = false;
	// Old pieces were read since the last rest.
	bool unrested_reads_ = false;
	bool counted_good_ = false;
	bool writes_failed_ = false;
	bool waits_for_picture_ = false;
	bool start_read_old_ = false;
	bool read_nothing_ = false;
	// When the next picture may be asked for, after one that proved nothing.
	int64_t next_picture_ms_ = 0;
	bool told_undecided_ = false;
	// The refused pipeline that a device without old pieces must still build, or zero.
	std::atomic<uint64_t> doubted_pipeline_{0};
	// The device that built it without an error, or zero, and when.
	uint64_t built_serial_ = 0;
	int64_t built_ms_ = 0;
	size_t open_builds_ = 0;
	int64_t asked_ms_ = 0;
	int64_t written_ms_ = 0;
	Work work_;
	std::atomic<int64_t> next_tick_ms_{0};

	std::mutex guard_file_mutex_;
	uint64_t guard_saved_version_ = 0;
	bool guard_saved_ = false;

	std::condition_variable writer_wakes_;
	std::condition_variable writer_rests_;
	Reason write_wanted_ = Reason::None;
	bool guard_wanted_ = false;
	bool writer_busy_ = false;
	bool stopping_ = false;
	std::thread writer_;
};

} // namespace null3d::host::webgpu
