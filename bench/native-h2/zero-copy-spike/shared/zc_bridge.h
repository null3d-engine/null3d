// The native side of the zero-copy bridge proof: allocations that JavaScript wraps as
// ArrayBuffers without a copy, raw reads and writes for checking what each side sees, and
// high-resolution timing. One JavaScript context per process.

#ifndef ZC_BRIDGE_H
#define ZC_BRIDGE_H

#include <JavaScriptCore/JavaScript.h>

/** Receives one line of evidence; the app sends it to its own log. */
typedef void (*ZCLogFn)(const char* line, void* context);

/**
 * Installs the `__zc` object in `context`. `outputPath` is the file that `__zc.finish` writes its
 * JSON to; `platform` names the host for the result.
 */
void ZCInstall(JSContextRef context, const char* outputPath, const char* platform, ZCLogFn log,
               void* logContext);

#endif
