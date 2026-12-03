// Android entry point for the zero-copy proof: reads the harness from the assets, creates one
// JavaScriptCore context with the requested JIT state, and installs the shared bridge.

#include <jni.h>

#include <android/asset_manager.h>
#include <android/asset_manager_jni.h>
#include <android/log.h>

#include <cstdlib>
#include <cstring>
#include <string>

#include "zc_bridge.h"

namespace {

void LogLine(const char* line, void*) {
	__android_log_print(ANDROID_LOG_INFO, "ZCSPIKE", "%s", line);
}

bool ReadAsset(AAssetManager* manager, const char* name, std::string* out) {
	AAsset* asset = AAssetManager_open(manager, name, AASSET_MODE_BUFFER);
	if (!asset) return false;
	off_t length = AAsset_getLength(asset);
	out->assign(static_cast<size_t>(length), '\0');
	int read = AAsset_read(asset, out->data(), static_cast<size_t>(length));
	AAsset_close(asset);
	return read == static_cast<int>(length);
}

std::string ToString(JNIEnv* env, jstring value) {
	const char* chars = env->GetStringUTFChars(value, nullptr);
	std::string out(chars ? chars : "");
	env->ReleaseStringUTFChars(value, chars);
	return out;
}

}  // namespace

extern "C" JNIEXPORT jstring JNICALL
Java_dev_null3d_h2zerocopyspike_MainActivity_nativeRun(JNIEnv* env, jclass, jobject assetManager,
                                                       jstring outputPath, jstring platform,
                                                       jboolean useJit) {
	setenv("JSC_useJIT", useJit ? "true" : "false", 1);
	setenv("JSC_useSharedArrayBuffer", "true", 1);

	std::string output = ToString(env, outputPath);
	std::string name = ToString(env, platform);
	std::string source;
	if (!ReadAsset(AAssetManager_fromJava(env, assetManager), "harness.js", &source)) {
		LogLine("ZC_ERROR harness.js is missing from the assets", nullptr);
		return env->NewStringUTF("{\"error\":\"harness.js is missing from the assets\"}");
	}

	JSGlobalContextRef context = JSGlobalContextCreate(nullptr);
	if (!context) {
		LogLine("ZC_ERROR JavaScriptCore made no context", nullptr);
		return env->NewStringUTF("{\"error\":\"JavaScriptCore made no context\"}");
	}
	ZCInstall(context, output.c_str(), name.c_str(), LogLine, nullptr);

	JSStringRef script = JSStringCreateWithUTF8CString(source.c_str());
	JSValueRef exception = nullptr;
	JSEvaluateScript(context, script, nullptr, nullptr, 1, &exception);
	JSStringRelease(script);

	std::string status = "ok";
	if (exception) {
		JSStringRef text = JSValueToStringCopy(context, exception, nullptr);
		size_t capacity = JSStringGetMaximumUTF8CStringSize(text);
		std::string message(capacity, '\0');
		size_t written = JSStringGetUTF8CString(text, message.data(), capacity);
		message.resize(written == 0 ? 0 : written - 1);
		status = message;
		LogLine(("ZC_JS_ERROR " + message).c_str(), nullptr);
		JSStringRelease(text);
	}
	JSGlobalContextRelease(context);
	return env->NewStringUTF(status.c_str());
}
