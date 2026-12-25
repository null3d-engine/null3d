#pragma once

#include <JavaScriptCore/JavaScript.h>

namespace null3d::host {

class EventLoop;

/**
 * Installs the `audio` object on a host controls object. The sound add-on's native half drives the
 * app's mixer through it. An app has one mixer, so only the main context has the object.
 */
bool InstallSoundHooks(EventLoop& loop, JSObjectRef controls, JSValueRef* exception);

} // namespace null3d::host
