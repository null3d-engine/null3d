#pragma once

#include <JavaScriptCore/JavaScript.h>

#include <cstddef>

namespace null3d::host {

// Installs every core call named by NULL3D_FUNCTIONS in null3d.h as a function property of glue.
bool InstallGlue(
	JSContextRef context, JSObjectRef glue, size_t* function_count, JSValueRef* exception);

} // namespace null3d::host
