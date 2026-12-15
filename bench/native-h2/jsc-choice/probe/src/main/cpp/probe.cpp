// Asks one JavaScriptCore build what it is: the page size it runs on, the C API it exports, the
// memory and executable memory it takes, how it treats modules and promises through the C API, and
// what its JavaScript offers. The answer is one JSON object.

#include <JavaScriptCore/JavaScript.h>
#include <android/log.h>
#include <dlfcn.h>
#include <jni.h>
#include <unistd.h>

#include <cinttypes>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <string>

namespace {

double NowMs() {
	timespec now{};
	clock_gettime(CLOCK_MONOTONIC, &now);
	return static_cast<double>(now.tv_sec) * 1e3 + static_cast<double>(now.tv_nsec) / 1e6;
}

std::string Quote(const std::string& text) {
	std::string out = "\"";
	for (const char character : text) {
		if (character == '"' || character == '\\') {
			out += '\\';
			out += character;
		} else if (static_cast<unsigned char>(character) < 0x20) {
			out += ' ';
		} else {
			out += character;
		}
	}
	return out + "\"";
}

std::string ToUtf8(JSContextRef context, JSValueRef value) {
	JSStringRef text = value ? JSValueToStringCopy(context, value, nullptr) : nullptr;
	if (!text) return {};
	std::string out(JSStringGetMaximumUTF8CStringSize(text), '\0');
	const size_t written = JSStringGetUTF8CString(text, out.data(), out.size());
	JSStringRelease(text);
	out.resize(written > 0 ? written - 1 : 0);
	return out;
}

/** Evaluates a script and returns its value as text, or the exception's text with a prefix. */
std::string Evaluate(JSContextRef context, const std::string& source) {
	JSStringRef script = JSStringCreateWithUTF8CString(source.c_str());
	JSValueRef exception = nullptr;
	JSValueRef value = JSEvaluateScript(context, script, nullptr, nullptr, 1, &exception);
	JSStringRelease(script);
	return exception ? "threw " + ToUtf8(context, exception) : ToUtf8(context, value);
}

JSValueRef HostNow(JSContextRef context, JSObjectRef, JSObjectRef, size_t, const JSValueRef[],
                   JSValueRef*) {
	return JSValueMakeNumber(context, NowMs());
}

/** The process's proportional share of memory, in KiB. */
long PssKib() {
	FILE* file = fopen("/proc/self/smaps_rollup", "r");
	if (!file) return -1;
	char line[256];
	long pss = -1;
	while (fgets(line, sizeof line, file)) {
		if (sscanf(line, "Pss: %ld kB", &pss) == 1) break;
	}
	fclose(file);
	return pss;
}

/**
 * The size of the executable memory that no file backs, in KiB. Android's own runtime names its
 * areas, so only the areas without a runtime name count. A JIT needs such memory; an interpreter
 * does not.
 */
long ExecutableKib() {
	FILE* file = fopen("/proc/self/maps", "r");
	if (!file) return -1;
	char line[512];
	uint64_t total = 0;
	while (fgets(line, sizeof line, file)) {
		uint64_t start = 0;
		uint64_t end = 0;
		char access[5] = {};
		unsigned long inode = 0;
		if (sscanf(line, "%" SCNx64 "-%" SCNx64 " %4s %*s %*s %lu", &start, &end, access, &inode) != 4)
			continue;
		const bool runtime = strstr(line, "dalvik") || strstr(line, "jit-cache") || strstr(line, "[vdso]");
		if (access[2] == 'x' && inode == 0 && !runtime) total += end - start;
	}
	fclose(file);
	return static_cast<long>(total / 1024);
}

std::string ApiReport() {
	static const char* const names[] = {
		"JSObjectMakeArrayBufferWithBytesNoCopy", "JSObjectGetArrayBufferBytesPtr",
		"JSObjectMakeTypedArrayWithBytesNoCopy",  "JSObjectMakeSharedArrayBufferWithBytesNoCopy",
		"JSObjectMakeDeferredPromise",            "JSGlobalContextSetUnhandledRejectionCallback",
		"JSGarbageCollect",                       "JSScriptCreateFromString",
		"JSLoadAndEvaluateModule",                "JSValueToUInt64",
	};
	std::string out = "{";
	for (const char* name : names) {
		if (out.size() > 1) out += ",";
		out += Quote(name) + ":" + (dlsym(RTLD_DEFAULT, name) ? "true" : "false");
	}
	return out + "}";
}

}  // namespace

extern "C" JNIEXPORT jstring JNICALL Java_dev_null3d_jscprobe_MainActivity_nativeRun(
	JNIEnv* env, jclass, jstring source, jboolean useJit) {
	// The engine reads these once, at its first call in the process.
	setenv("JSC_useJIT", useJit ? "true" : "false", 1);
	setenv("JSC_useSharedArrayBuffer", "true", 1);

	const char* chars = env->GetStringUTFChars(source, nullptr);
	const std::string probe(chars);
	env->ReleaseStringUTFChars(source, chars);

	const long pssBefore = PssKib();
	const double start = NowMs();
	JSGlobalContextRef context = JSGlobalContextCreate(nullptr);
	Evaluate(context, "1 + 1");
	const double contextMs = NowMs() - start;
	const long pssContext = PssKib();

	JSStringRef name = JSStringCreateWithUTF8CString("__now");
	JSObjectSetProperty(context, JSContextGetGlobalObject(context), name,
	                    JSObjectMakeFunctionWithCallback(context, name, HostNow),
	                    kJSPropertyAttributeNone, nullptr);
	JSStringRelease(name);

	const std::string moduleScript = Evaluate(context, "export const value = 1;");
	Evaluate(context,
	         "globalThis.__import = 'no answer';"
	         "try { (0, eval)(\"import('./other.js')\").then("
	         "() => { globalThis.__import = 'loaded'; },"
	         "(error) => { globalThis.__import = 'rejected: ' + error; }); }"
	         "catch (error) { globalThis.__import = 'threw: ' + error; }");
	const std::string dynamicImport = Evaluate(context, "globalThis.__import");

	Evaluate(context,
	         "globalThis.__ticked = false;"
	         "Promise.resolve().then(() => { globalThis.__ticked = true; });");
	const std::string ticked = Evaluate(context, "globalThis.__ticked");

	const std::string script = Evaluate(context, probe);
	const long pssAfter = PssKib();

	std::string out = "{";
	out += "\"jitRequested\":" + std::string(useJit ? "true" : "false");
	out += ",\"pageSize\":" + std::to_string(getpagesize());
	out += ",\"contextMs\":" + std::to_string(contextMs);
	out += ",\"pssContextKib\":" + std::to_string(pssContext - pssBefore);
	out += ",\"pssAfterKib\":" + std::to_string(pssAfter - pssBefore);
	out += ",\"executableKib\":" + std::to_string(ExecutableKib());
	out += ",\"api\":" + ApiReport();
	out += ",\"moduleScript\":" + Quote(moduleScript);
	out += ",\"dynamicImport\":" + Quote(dynamicImport);
	out += ",\"promiseRanAfterScript\":" + (ticked == "true" ? std::string("true") : "false");
	out += ",\"script\":" + (script.rfind("{", 0) == 0 ? script : Quote(script)) + "}";

	JSGlobalContextRelease(context);
	return env->NewStringUTF(out.c_str());
}
