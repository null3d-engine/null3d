#pragma once

#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <mutex>
#include <string>
#include <string_view>
#include <thread>

namespace null3d::host {

// Writes how long each step of a close takes, and how much processor time the process used in it. A step
// with much time and little work waited, or the system held the app. Each line also tells how long after
// the start of the close its step ended. A step that takes long is named while it still runs, and so is
// the step that holds a close past its limit, so a log shows what a stuck close waits for.
class CloseLog {
public:
	using Write = std::function<void(const std::string&)>;

	explicit CloseLog(Write write) : write_(std::move(write)) {}
	~CloseLog() { End(); }
	CloseLog(const CloseLog&) = delete;
	CloseLog& operator=(const CloseLog&) = delete;

	// Ends the step that runs and begins the next one. The name must outlive the log.
	void Step(std::string_view name);
	// Ends the last step and writes the time of the whole close.
	void End();

private:
	using Clock = std::chrono::steady_clock;
	struct Moment {
		Clock::time_point time{};
		std::chrono::nanoseconds work{};
	};

	static Moment Now();
	void WriteStep(const Moment& now);
	// Watches the steps of one close, and stops when that close has ended.
	void Watch(uint64_t close);

	Write write_;
	std::mutex mutex_;
	std::condition_variable changed_;
	std::thread watcher_;
	std::string_view step_;
	uint64_t steps_ = 0;
	uint64_t closes_ = 0;
	Moment close_start_;
	Moment step_start_;
};

} // namespace null3d::host
