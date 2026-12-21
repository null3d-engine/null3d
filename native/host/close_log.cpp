#include "close_log.h"

#include <ctime>
#include <system_error>
#include <utility>

namespace null3d::host {

namespace {

constexpr auto kLongStep = std::chrono::seconds(2);
constexpr auto kCloseLimit = std::chrono::seconds(5);

std::string Milliseconds(std::chrono::nanoseconds time) {
	return std::to_string(std::chrono::duration_cast<std::chrono::milliseconds>(time).count()) + " ms";
}

} // namespace

CloseLog::Moment CloseLog::Now() {
	timespec work{};
	clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &work);
	return {Clock::now(), std::chrono::seconds(work.tv_sec) + std::chrono::nanoseconds(work.tv_nsec)};
}

void CloseLog::WriteStep(const Moment& now) {
	write_(
		"close: " + Milliseconds(now.time - step_start_.time) + " for " + std::string(step_) + ", work " +
		Milliseconds(now.work - step_start_.work) + ", at " + Milliseconds(now.time - close_start_.time));
}

void CloseLog::Step(std::string_view name) {
	{
		std::lock_guard<std::mutex> lock(mutex_);
		const Moment now = Now();
		if (step_.empty()) close_start_ = now;
		else WriteStep(now);
		step_ = name;
		step_start_ = now;
		++steps_;
		if (!watcher_.joinable()) {
			try {
				watcher_ = std::thread([this, close = closes_] { Watch(close); });
			} catch (const std::system_error&) {
				// A close without a watcher still writes each step at its end.
			}
		}
	}
	changed_.notify_all();
}

void CloseLog::End() {
	std::thread watcher;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		if (step_.empty()) return;
		const Moment now = Now();
		WriteStep(now);
		write_(
			"close: ended after " + Milliseconds(now.time - close_start_.time) + ", work " +
			Milliseconds(now.work - close_start_.work));
		step_ = {};
		++steps_;
		// The next close can begin before the watcher wakes, so the number tells it that its own has ended.
		++closes_;
		watcher.swap(watcher_);
	}
	changed_.notify_all();
	if (watcher.joinable()) watcher.join();
}

void CloseLog::Watch(uint64_t close) {
	std::unique_lock<std::mutex> lock(mutex_);
	uint64_t named_step = 0;
	bool late = false;
	while (closes_ == close) {
		const uint64_t step = steps_;
		const auto next_step = [&] { return steps_ != step; };
		const bool named = named_step == step;
		const Clock::time_point long_step = step_start_.time + kLongStep;
		const Clock::time_point limit = close_start_.time + kCloseLimit;
		if (named && late) {
			changed_.wait(lock, next_step);
		} else if (late || (!named && long_step < limit)) {
			if (changed_.wait_until(lock, long_step, next_step)) continue;
			named_step = step;
			write_("close: waits more than " + Milliseconds(kLongStep) + " for " + std::string(step_));
		} else {
			if (changed_.wait_until(lock, limit, next_step)) continue;
			late = true;
			write_(
				"[error] the host has not closed after " + Milliseconds(kCloseLimit) +
				": it waits for " + std::string(step_));
		}
	}
}

} // namespace null3d::host
