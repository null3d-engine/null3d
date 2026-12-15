#pragma once

#include <JavaScriptCore/JavaScript.h>

#include <cstdint>
#include <vector>

namespace null3d::host {

class EventLoop;

// A structured-clone message between two JavaScript contexts in this process.
struct SerializedMessage {
	std::vector<uint8_t> payload;
	// The bytes of each ArrayBuffer named in the sender's transfer list, in that order.
	std::vector<std::vector<uint8_t>> transfers;
};

// Serializes a value in the loop's context. `transfer` is undefined or an array of ArrayBuffers,
// which are detached when serialization succeeds.
bool SerializeMessage(
	EventLoop& loop, JSValueRef value, JSValueRef transfer, SerializedMessage* message,
	JSValueRef* exception);

// Deserializes a message in the loop's context.
bool DeserializeMessage(
	EventLoop& loop, const SerializedMessage& message, JSValueRef* value,
	JSValueRef* exception);

} // namespace null3d::host
