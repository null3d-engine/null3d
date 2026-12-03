#import "AppDelegate.h"

#import <JavaScriptCore/JavaScriptCore.h>

#include <cstdio>
#include <string>

#include "zc_bridge.h"

static FILE *gLogFile = NULL;

static void LogLine(const char *line, void *) {
	if (gLogFile) {
		fprintf(gLogFile, "%s\n", line);
		fflush(gLogFile);
	}
	NSLog(@"ZC %s", line);
}

static bool ReadFile(const char *path, std::string *out) {
	FILE *file = fopen(path, "rb");
	if (!file) return false;
	fseek(file, 0, SEEK_END);
	long size = ftell(file);
	fseek(file, 0, SEEK_SET);
	out->assign(static_cast<size_t>(size), '\0');
	size_t read = fread(out->data(), 1, out->size(), file);
	fclose(file);
	return read == out->size();
}

static void WriteText(const char *path, const std::string &text) {
	FILE *file = fopen(path, "wb");
	if (!file) return;
	fwrite(text.data(), 1, text.size(), file);
	fclose(file);
}

static NSString *DocumentsPath(void) {
	NSArray<NSString *> *paths =
	    NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES);
	return paths.firstObject;
}

static void RunProof(void) {
	NSString *documents = DocumentsPath();
	NSString *resultPath = [documents stringByAppendingPathComponent:@"zero-copy-result.json"];
	NSString *logPath = [documents stringByAppendingPathComponent:@"zero-copy-log.txt"];
	gLogFile = fopen(logPath.UTF8String, "wb");

	std::string source;
	NSString *harness = [[NSBundle mainBundle] pathForResource:@"harness" ofType:@"js"];
	if (!ReadFile(harness.UTF8String, &source)) {
		WriteText(resultPath.UTF8String, "{\"error\":\"the harness is missing\"}");
		return;
	}

	JSGlobalContextRef context = JSGlobalContextCreate(nullptr);
	if (!context) {
		WriteText(resultPath.UTF8String, "{\"error\":\"JavaScriptCore made no context\"}");
		return;
	}
#if TARGET_OS_SIMULATOR
	const char *platform = "ios-simulator";
#else
	const char *platform = "ios-device";
#endif
	ZCInstall(context, resultPath.UTF8String, platform, LogLine, nullptr);

	JSStringRef script = JSStringCreateWithUTF8CString(source.c_str());
	JSValueRef exception = nullptr;
	JSEvaluateScript(context, script, nullptr, nullptr, 1, &exception);
	if (exception) {
		JSStringRef text = JSValueToStringCopy(context, exception, nullptr);
		size_t capacity = JSStringGetMaximumUTF8CStringSize(text);
		std::string message(capacity, '\0');
		size_t written = JSStringGetUTF8CString(text, message.data(), capacity);
		message.resize(written == 0 ? 0 : written - 1);
		LogLine(("ZC_JS_ERROR " + message).c_str(), nullptr);
		std::string error = "{\"error\":\"" + message + "\"}";
		WriteText(resultPath.UTF8String, error);
		JSStringRelease(text);
	}
	JSStringRelease(script);
	JSGlobalContextRelease(context);

	if (gLogFile) {
		fclose(gLogFile);
		gLogFile = NULL;
	}
}

@implementation AppDelegate

- (BOOL)application:(UIApplication *)application
    didFinishLaunchingWithOptions:(NSDictionary<NSString *, id> *)launchOptions {
	(void)application;
	(void)launchOptions;
	self.window = [[UIWindow alloc] initWithFrame:UIScreen.mainScreen.bounds];
	UIViewController *controller = [[UIViewController alloc] init];
	controller.view.backgroundColor = UIColor.blackColor;
	UILabel *label = [[UILabel alloc] initWithFrame:self.window.bounds];
	label.text = @"zero-copy bridge proof";
	label.textColor = UIColor.whiteColor;
	label.textAlignment = NSTextAlignmentCenter;
	[controller.view addSubview:label];
	self.window.rootViewController = controller;
	[self.window makeKeyAndVisible];
	RunProof();
	return YES;
}

@end
