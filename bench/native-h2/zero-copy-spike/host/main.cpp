// A command-line host for the proof on the build machine. It links the system JavaScriptCore and
// writes the same result as the mobile apps, so the bridge can be checked without a simulator.

#include <JavaScriptCore/JavaScript.h>

#include <cstdio>
#include <string>

#include "zc_bridge.h"

static void LogLine(const char* line, void*) {
	printf("%s\n", line);
	fflush(stdout);
}

static bool ReadFile(const char* path, std::string* out) {
	FILE* file = fopen(path, "rb");
	if (!file) return false;
	fseek(file, 0, SEEK_END);
	long size = ftell(file);
	fseek(file, 0, SEEK_SET);
	out->assign(static_cast<size_t>(size), '\0');
	size_t read = fread(out->data(), 1, out->size(), file);
	fclose(file);
	return read == out->size();
}

int main(int argc, char** argv) {
	if (argc < 3) {
		fprintf(stderr, "usage: %s <harness.js> <result.json>\n", argv[0]);
		return 2;
	}
	std::string source;
	if (!ReadFile(argv[1], &source)) {
		perror("harness");
		return 1;
	}
	JSGlobalContextRef context = JSGlobalContextCreate(nullptr);
	ZCInstall(context, argv[2], "macos-host", LogLine, nullptr);
	JSStringRef script = JSStringCreateWithUTF8CString(source.c_str());
	JSValueRef exception = nullptr;
	JSEvaluateScript(context, script, nullptr, nullptr, 1, &exception);
	if (exception) {
		JSStringRef text = JSValueToStringCopy(context, exception, nullptr);
		size_t capacity = JSStringGetMaximumUTF8CStringSize(text);
		std::string message(capacity, '\0');
		size_t written = JSStringGetUTF8CString(text, message.data(), capacity);
		message.resize(written == 0 ? 0 : written - 1);
		fprintf(stderr, "ZC_JS_ERROR %s\n", message.c_str());
		JSStringRelease(text);
	}
	JSStringRelease(script);
	JSGlobalContextRelease(context);
	return exception ? 1 : 0;
}
