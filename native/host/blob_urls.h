#pragma once

#include <JavaScriptCore/JavaScript.h>

namespace null3d::host {

class EventLoop;

/**
 * Installs the object address hooks on a host controls object. One table in the process holds the
 * bytes and type of each address, so an address that one context makes reads in every context,
 * as a page's blob addresses do in its workers.
 */
bool InstallBlobUrlHooks(EventLoop& loop, JSObjectRef controls, JSValueRef* exception);

/** Drops every address and its bytes, as a browser does when a page ends. */
void ClearBlobUrls();

} // namespace null3d::host
