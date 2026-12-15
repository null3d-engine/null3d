#pragma once

#include "platform.h"

#include <cstddef>
#include <cstdint>
#include <deque>
#include <functional>
#include <mutex>
#include <utility>

namespace null3d::host {

// The bounded input queue that platform producers write and the host drains on its JavaScript
// thread. Discrete state changes keep their order; moves, wheel deltas, key repeats and gamepad
// axes coalesce with the latest matching event in the same run of coalescable events. Sequence
// numbers increase for every pushed event and gaps mark drops and coalesced events.
class InputQueue {
public:
	static constexpr size_t kCapacity = 1024;

	struct Stats {
		uint64_t dropped_coalescable = 0;
		uint64_t dropped_discrete = 0;
		uint64_t sequence = 0;
		size_t queued = 0;
	};

	// The wake callback to call after an event is queued. Replaces the previous callback.
	void SetNotify(std::function<void()> notify) {
		std::lock_guard<std::mutex> lock(mutex_);
		notify_ = std::move(notify);
	}

	// Gives the wake callback to a test that needs the queue without the host draining it.
	std::function<void()> TakeNotify() {
		std::lock_guard<std::mutex> lock(mutex_);
		std::function<void()> taken;
		taken.swap(notify_);
		return taken;
	}

	void Push(InputEvent event) {
		std::function<void()> notify;
		{
			std::lock_guard<std::mutex> lock(mutex_);
			event.sequence = next_sequence_++;
			bool coalesced = false;
			if (IsCoalescable(event)) {
				auto match = CoalescableMatch(event);
				if (match != queue_.end()) {
					Merge(*match, event);
					queue_.erase(match);
					queue_.push_back(std::move(event));
					coalesced = true;
				}
			}
			if (!coalesced) {
				if (queue_.size() >= kCapacity) DropForRoom(event);
				queue_.push_back(std::move(event));
			}
			notify = notify_;
		}
		if (notify) notify();
	}

	bool Poll(InputEvent* event) {
		std::lock_guard<std::mutex> lock(mutex_);
		if (queue_.empty()) return false;
		if (event != nullptr) *event = std::move(queue_.front());
		queue_.pop_front();
		return true;
	}

	Stats stats() const {
		std::lock_guard<std::mutex> lock(mutex_);
		Stats result;
		result.dropped_coalescable = dropped_coalescable_;
		result.dropped_discrete = dropped_discrete_;
		result.sequence = next_sequence_ - 1;
		result.queued = queue_.size();
		return result;
	}

private:
	static bool IsCoalescable(const InputEvent& event) {
		switch (event.type) {
		case InputEventType::PointerMove:
		case InputEventType::Wheel:
			return true;
		case InputEventType::GamepadAxis:
			return !event.gamepad_release;
		case InputEventType::KeyDown:
			return event.key_repeat;
		default:
			return false;
		}
	}

	static bool IsRelease(const InputEvent& event) {
		switch (event.type) {
		case InputEventType::PointerUp:
		case InputEventType::KeyUp:
			return true;
		case InputEventType::PointerLock:
			return !event.locked;
		case InputEventType::GamepadButton:
			return event.gamepad_axis <= 0;
		case InputEventType::GamepadAxis:
			return event.gamepad_release;
		default:
			return false;
		}
	}

	static bool SameReleaseFamily(const InputEvent& first, const InputEvent& second) {
		if (first.type != second.type) return false;
		switch (first.type) {
		case InputEventType::PointerUp:
			return first.pointer_id == second.pointer_id;
		case InputEventType::KeyUp:
			return first.key == second.key;
		case InputEventType::PointerLock:
			return true;
		case InputEventType::GamepadButton:
		case InputEventType::GamepadAxis:
			return first.gamepad_slot == second.gamepad_slot &&
				first.gamepad_button == second.gamepad_button;
		default:
			return false;
		}
	}

	static bool CanCoalesce(const InputEvent& existing, const InputEvent& incoming) {
		switch (incoming.type) {
		case InputEventType::PointerMove:
			return existing.type == incoming.type &&
				existing.pointer_id == incoming.pointer_id &&
				existing.locked == incoming.locked;
		case InputEventType::Wheel:
			return existing.type == incoming.type &&
				existing.pointer.modifiers == incoming.pointer.modifiers;
		case InputEventType::KeyDown:
			return existing.type == incoming.type && existing.key_repeat &&
				incoming.key_repeat && existing.key == incoming.key;
		case InputEventType::GamepadAxis:
			return existing.type == incoming.type && !existing.gamepad_release &&
				!incoming.gamepad_release &&
				existing.gamepad_slot == incoming.gamepad_slot &&
				existing.gamepad_button == incoming.gamepad_button;
		default:
			return false;
		}
	}

	static void Merge(InputEvent& existing, InputEvent& incoming) {
		if (incoming.type == InputEventType::PointerMove && incoming.locked) {
			incoming.pointer.movement_x += existing.pointer.movement_x;
			incoming.pointer.movement_y += existing.pointer.movement_y;
		} else if (incoming.type == InputEventType::Wheel) {
			incoming.wheel_x += existing.wheel_x;
			incoming.wheel_y += existing.wheel_y;
		}
	}

	std::deque<InputEvent>::iterator CoalescableMatch(const InputEvent& incoming) {
		// Scan back only through the latest run of coalescable events, so a discrete event always
		// keeps its place between the events before and after it.
		for (auto it = queue_.rbegin(); it != queue_.rend(); ++it) {
			if (!IsCoalescable(*it)) return queue_.end();
			if (CanCoalesce(*it, incoming)) {
				auto forward = it.base();
				--forward;
				return forward;
			}
		}
		return queue_.end();
	}

	void DropForRoom(const InputEvent& incoming) {
		for (auto it = queue_.begin(); it != queue_.end(); ++it) {
			if (!IsCoalescable(*it)) continue;
			queue_.erase(it);
			++dropped_coalescable_;
			return;
		}
		for (auto it = queue_.begin(); it != queue_.end(); ++it) {
			if (IsRelease(*it)) continue;
			queue_.erase(it);
			++dropped_discrete_;
			return;
		}
		if (IsRelease(incoming)) {
			bool removed = false;
			for (auto it = queue_.begin(); it != queue_.end();) {
				if (!IsRelease(*it) || !SameReleaseFamily(*it, incoming)) {
					++it;
					continue;
				}
				it = queue_.erase(it);
				++dropped_discrete_;
				removed = true;
			}
			if (removed) return;
		}
		// Every queued event is a release and no repeated release matches. The oldest release makes
		// room; releases still keep their order for the events that remain.
		queue_.pop_front();
		++dropped_discrete_;
	}

	mutable std::mutex mutex_;
	std::deque<InputEvent> queue_;
	std::function<void()> notify_;
	uint64_t next_sequence_ = 1;
	uint64_t dropped_coalescable_ = 0;
	uint64_t dropped_discrete_ = 0;
};

} // namespace null3d::host
