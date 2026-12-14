#pragma once

#include <JavaScriptCore/JavaScript.h>

namespace null3d::host {

class EventLoop;

// Installs the internal JavaScript helper functions that the host hooks and worker messages use.
bool InstallRuntimeHelpers(EventLoop& loop, JSValueRef* exception);

// Installs the clock, timer, asset, text, device and image hooks on a host controls object.
bool InstallCommonHostHooks(EventLoop& loop, JSObjectRef controls, JSValueRef* exception);

} // namespace null3d::host
