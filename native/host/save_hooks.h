#pragma once

#include <JavaScriptCore/JavaScript.h>

namespace null3d::host {

class EventLoop;

/** Adds the calls of a game's stores to the host's object as `saves`. */
bool InstallSaveHooks(EventLoop& loop, JSObjectRef controls, JSValueRef* exception);

} // namespace null3d::host
