#pragma once

#include <JavaScriptCore/JavaScript.h>

namespace null3d::host {

class EventLoop;

/**
 * Installs the native meshopt and KTX2 decoder hooks on a host controls object. The hooks take
 * ArrayBuffers or ArrayBufferViews and return ArrayBuffers, so callers copy bytes in and out; every
 * input buffer stays detachable. The hooks are installed in every context that runs the common
 * hooks.
 */
bool InstallDecoderHooks(EventLoop& loop, JSObjectRef controls, JSValueRef* exception);

} // namespace null3d::host
