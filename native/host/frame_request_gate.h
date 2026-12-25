#pragma once

namespace null3d::host {

// Holds frame requests made while a display frame's callbacks run. Several callbacks that ask for
// the next frame share one platform tick, and no callback requests it before the frame's own work
// has ended. A request made outside a delivery passes at once.
class FrameRequestGate {
public:
	void BeginDelivery() { delivering_ = true; }

	// True when the caller must request the platform frame now.
	bool Request() {
		if (!delivering_) return true;
		requested_ = true;
		return false;
	}

	// True when the platform frame must be requested after the delivery ends.
	bool EndDelivery(bool has_callbacks) {
		delivering_ = false;
		const bool request = requested_ && has_callbacks;
		requested_ = false;
		return request;
	}

private:
	bool delivering_ = false;
	bool requested_ = false;
};

} // namespace null3d::host
