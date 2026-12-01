#include <jni.h>
#include <android/log.h>

#include <JavaScriptCore/JavaScript.h>

#include <atomic>
#include <cstdlib>
#include <ctime>
#include <string>

namespace {

constexpr const char* kTag = "H2JSC";

std::atomic<uint64_t> gNativeCalls{0};

std::string jsToUtf8(JSContextRef context, JSValueRef value) {
    if (value == nullptr) {
        return {};
    }

    JSValueRef exception = nullptr;
    JSStringRef string = JSValueToStringCopy(context, value, &exception);
    if (string == nullptr) {
        return {};
    }

    const size_t maxSize = JSStringGetMaximumUTF8CStringSize(string);
    std::string result(maxSize, '\0');
    const size_t written = JSStringGetUTF8CString(string, result.data(), maxSize);
    JSStringRelease(string);

    if (written > 0) {
        result.resize(written - 1);
    } else {
        result.clear();
    }
    return result;
}

JSValueRef hostLog(JSContextRef context, JSObjectRef, JSObjectRef, size_t count,
                   const JSValueRef arguments[], JSValueRef*) {
    std::string line;
    for (size_t index = 0; index < count; ++index) {
        if (index > 0) {
            line += ' ';
        }
        line += jsToUtf8(context, arguments[index]);
    }
    __android_log_print(ANDROID_LOG_INFO, "H2JS", "%s", line.c_str());
    return JSValueMakeUndefined(context);
}

JSValueRef hostNow(JSContextRef context, JSObjectRef, JSObjectRef, size_t,
                   const JSValueRef[], JSValueRef*) {
    timespec time{};
    clock_gettime(CLOCK_MONOTONIC, &time);
    const double milliseconds =
        static_cast<double>(time.tv_sec) * 1000.0 + static_cast<double>(time.tv_nsec) / 1.0e6;
    return JSValueMakeNumber(context, milliseconds);
}

// A stand-in for one native GPU method: it converts up to four numeric arguments, counts the
// call and returns a number. It does no work that a real device would do.
JSValueRef hostNativeCall(JSContextRef context, JSObjectRef, JSObjectRef, size_t count,
                          const JSValueRef arguments[], JSValueRef*) {
    double total = 0.0;
    for (size_t index = 0; index < count && index < 4; ++index) {
        JSValueRef exception = nullptr;
        total += JSValueToNumber(context, arguments[index], &exception);
    }
    gNativeCalls.fetch_add(1, std::memory_order_relaxed);
    return JSValueMakeNumber(context, total);
}

void defineFunction(JSContextRef context, JSObjectRef target, const char* name,
                    JSObjectCallAsFunctionCallback callback) {
    JSStringRef property = JSStringCreateWithUTF8CString(name);
    JSObjectRef function = JSObjectMakeFunctionWithCallback(context, property, callback);
    JSObjectSetProperty(context, target, property, function, kJSPropertyAttributeNone, nullptr);
    JSStringRelease(property);
}

void defineObject(JSContextRef context, JSObjectRef global, const char* name, JSObjectRef object) {
    JSStringRef property = JSStringCreateWithUTF8CString(name);
    JSObjectSetProperty(context, global, property, object, kJSPropertyAttributeNone, nullptr);
    JSStringRelease(property);
}

void installHostObjects(JSContextRef context) {
    JSObjectRef global = JSContextGetGlobalObject(context);

    JSObjectRef console = JSObjectMake(context, nullptr, nullptr);
    defineFunction(context, console, "log", hostLog);
    defineFunction(context, console, "info", hostLog);
    defineFunction(context, console, "warn", hostLog);
    defineFunction(context, console, "error", hostLog);
    defineFunction(context, console, "debug", hostLog);
    defineObject(context, global, "console", console);

    defineFunction(context, global, "print", hostLog);
    defineFunction(context, global, "__h2NativeCall", hostNativeCall);

    JSObjectRef performance = JSObjectMake(context, nullptr, nullptr);
    defineFunction(context, performance, "now", hostNow);
    defineObject(context, global, "performance", performance);
}

void throwJavaException(JNIEnv* environment, const std::string& message) {
    __android_log_print(ANDROID_LOG_ERROR, kTag, "JavaScript error: %s", message.c_str());

    jclass exceptionClass = environment->FindClass("java/lang/IllegalStateException");
    if (exceptionClass != nullptr) {
        environment->ThrowNew(exceptionClass, message.c_str());
    }
}

}  // namespace

extern "C" JNIEXPORT jlong JNICALL
Java_dev_null3d_h2bench_MainActivity_nativeCreateContext(JNIEnv*, jclass, jboolean useJit) {
    // JSC reads these overrides while it initializes the VM. They must be set before the
    // first JavaScriptCore call in this process, and they cannot be changed afterwards.
    setenv("JSC_useJIT", useJit ? "true" : "false", 1);
    if (!useJit) {
        setenv("JSC_useDFGJIT", "false", 1);
        setenv("JSC_useFTLJIT", "false", 1);
    }

    JSGlobalContextRef context = JSGlobalContextCreate(nullptr);
    if (context == nullptr) {
        __android_log_print(ANDROID_LOG_ERROR, kTag, "JSGlobalContextCreate returned null");
        return 0;
    }

    installHostObjects(context);
    return reinterpret_cast<jlong>(context);
}

extern "C" JNIEXPORT jstring JNICALL
Java_dev_null3d_h2bench_MainActivity_nativeEvaluate(JNIEnv* environment, jclass, jlong handle,
                                                    jstring source, jstring sourceName) {
    if (handle == 0) {
        throwJavaException(environment, "JavaScript context is not initialized");
        return nullptr;
    }

    auto context = reinterpret_cast<JSGlobalContextRef>(handle);

    const char* sourceChars = environment->GetStringUTFChars(source, nullptr);
    const char* nameChars = environment->GetStringUTFChars(sourceName, nullptr);
    if (sourceChars == nullptr || nameChars == nullptr) {
        throwJavaException(environment, "Could not read the script text");
        return nullptr;
    }

    JSStringRef script = JSStringCreateWithUTF8CString(sourceChars);
    JSStringRef name = JSStringCreateWithUTF8CString(nameChars);

    JSValueRef exception = nullptr;
    JSValueRef value = JSEvaluateScript(context, script, nullptr, name, 1, &exception);

    JSStringRelease(script);
    JSStringRelease(name);
    environment->ReleaseStringUTFChars(source, sourceChars);
    environment->ReleaseStringUTFChars(sourceName, nameChars);

    if (exception != nullptr) {
        throwJavaException(environment, jsToUtf8(context, exception));
        return nullptr;
    }

    const std::string result = jsToUtf8(context, value);
    return environment->NewStringUTF(result.c_str());
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_h2bench_MainActivity_nativeDispose(JNIEnv*, jclass, jlong handle) {
    if (handle != 0) {
        JSGlobalContextRelease(reinterpret_cast<JSGlobalContextRef>(handle));
    }
}

extern "C" JNIEXPORT jlong JNICALL
Java_dev_null3d_h2bench_MainActivity_nativeNativeCallCount(JNIEnv*, jclass) {
    return static_cast<jlong>(gNativeCalls.load(std::memory_order_relaxed));
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_h2bench_MainActivity_nativeResetNativeCalls(JNIEnv*, jclass) {
    gNativeCalls.store(0, std::memory_order_relaxed);
}
