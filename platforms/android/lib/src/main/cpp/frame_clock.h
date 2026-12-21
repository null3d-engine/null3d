#pragma once

#include <cstdint>
#include <functional>
#include <map>
#include <mutex>

namespace null3d::host {

// Receives Android's frame times on one thread that lives as long as the process. Android keeps the
// event loop and the sockets of a frame thread open after that thread ends, so a thread for each
// host would leave them behind each time a game closes.
class FrameClock {
public:
	static FrameClock& Shared();

	// Starts to serve a host and returns its number. `wants_frame` says whether the host waits for a
	// new frame, and `on_frame` takes the time of that frame. Both run on the clock's thread.
	uint64_t Attach(std::function<bool()> wants_frame, std::function<void(int64_t)> on_frame);

	// Stops serving the host. Neither of its functions runs after this returns.
	void Detach(uint64_t id);

	// Makes the thread ask each host again whether it waits for a frame.
	void Wake();

private:
	struct Client {
		std::function<bool()> wants_frame;
		std::function<void(int64_t)> on_frame;
	};

	FrameClock();

	void ThreadMain();
	static void OnFrame(int64_t frame_time_nanos, void* id);

	int wake_fd_ = -1;
	// Held while a function of a host runs, so Detach waits for its end.
	std::mutex mutex_;
	uint64_t last_id_ = 0;
	std::map<uint64_t, Client> clients_;
};

} // namespace null3d::host
