#pragma once

#include <cstddef>
#include <deque>
#include <functional>
#include <utility>

namespace null3d::host::webgpu {

// The background pipeline builds of one device, in the order in which the script asked for them. The
// GPU library gets only as many as its threads work on, because it waits for every build that it holds
// before it lets a device go, also for a device that the driver took away. The rest waits here and can
// be dropped. Use it on the script's thread only.
class BuildQueue {
public:
	// The library builds with this many threads. One build more for each thread would only lengthen the
	// wait for a device that ends.
	static constexpr size_t kAtOnce = 2;

	void Add(std::function<void()> build) { waiting_.push_back(std::move(build)); }

	// Hands waiting builds over until the library has enough. A lost device takes them all, because the
	// library then answers each one at once and builds nothing.
	void Start() {
		while (!waiting_.empty() && (lost_ || running_ < kAtOnce)) {
			const std::function<void()> build = std::move(waiting_.front());
			waiting_.pop_front();
			++running_;
			build();
		}
	}

	// Notes the answer to a build that was handed over.
	void Answered() { --running_; }
	void Lose() { lost_ = true; }
	void Drop() { waiting_.clear(); }

	size_t waiting() const { return waiting_.size(); }
	size_t running() const { return running_; }

private:
	std::deque<std::function<void()>> waiting_;
	size_t running_ = 0;
	bool lost_ = false;
};

} // namespace null3d::host::webgpu
