#include "blob_urls.h"

#include "event_loop.h"
#include "js_util.h"
#include "text.h"

#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace null3d::host {

namespace {

struct BlobEntry {
	std::shared_ptr<const std::vector<uint8_t>> bytes;
	std::string type;
};

struct BlobTable {
	std::mutex mutex;
	std::unordered_map<std::string, BlobEntry> entries;
	uint64_t next = 1;
};

// The process's table. Its numbers go on after a host ends, so no address ever names other bytes.
BlobTable& Table() {
	static BlobTable* table = new BlobTable();
	return *table;
}

bool ReadText(
	JSContextRef context, JSValueRef value, const char* name, std::string* out,
	JSValueRef* exception) {
	if (!JSValueIsString(context, value)) {
		ThrowTypeError(context, exception, std::string(name) + " must be a string");
		return false;
	}
	return JsValueToUtf8(context, value, *out, exception);
}

// (bytes, type, origin) -> the address "blob:<origin>/<number>" of a copy of the bytes.
JSValueRef HostBlobUrlCreate(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	EventLoop* loop = EventLoop::Current();
	if (loop == nullptr) {
		ThrowError(context, exception, "the JavaScript host thread is not active");
		return JSValueMakeUndefined(context);
	}
	auto bytes = std::make_shared<std::vector<uint8_t>>();
	if (!CopyArrayBufferBytes(*loop, Arg(context, argc, argv, 0), bytes.get(), exception))
		return JSValueMakeUndefined(context);
	std::string type;
	std::string origin;
	if (!ReadText(context, Arg(context, argc, argv, 1), "type", &type, exception) ||
		!ReadText(context, Arg(context, argc, argv, 2), "origin", &origin, exception))
		return JSValueMakeUndefined(context);
	BlobTable& table = Table();
	std::string url;
	{
		std::lock_guard<std::mutex> lock(table.mutex);
		url = "blob:" + origin + "/" + std::to_string(table.next++);
		table.entries[url] = BlobEntry{std::move(bytes), std::move(type)};
	}
	return MakeJsStringValue(context, url.data(), url.size());
}

// (url) -> nothing; the address no longer reads.
JSValueRef HostBlobUrlRevoke(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	std::string url;
	if (!ReadText(context, Arg(context, argc, argv, 0), "url", &url, exception))
		return JSValueMakeUndefined(context);
	BlobTable& table = Table();
	std::lock_guard<std::mutex> lock(table.mutex);
	table.entries.erase(url);
	return JSValueMakeUndefined(context);
}

// (url) -> { bytes, type } with a copy of the address's bytes, or null for an unknown address.
JSValueRef HostBlobUrlRead(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	std::string url;
	if (!ReadText(context, Arg(context, argc, argv, 0), "url", &url, exception))
		return JSValueMakeUndefined(context);
	BlobEntry entry;
	{
		BlobTable& table = Table();
		std::lock_guard<std::mutex> lock(table.mutex);
		auto found = table.entries.find(url);
		if (found == table.entries.end()) return JSValueMakeNull(context);
		entry = found->second;
	}
	JSValueRef bytes = MakeArrayBufferFromBytes(
		context, entry.bytes->data(), entry.bytes->size(), exception);
	if (bytes == nullptr || (exception != nullptr && *exception != nullptr))
		return JSValueMakeUndefined(context);
	JSObjectRef result = JSObjectMake(context, nullptr, nullptr);
	if (result == nullptr ||
		!SetJsProperty(context, result, "bytes", bytes, exception) ||
		!SetJsProperty(
			context, result, "type",
			MakeJsStringValue(context, entry.type.data(), entry.type.size()), exception))
		return JSValueMakeUndefined(context);
	return result;
}

} // namespace

bool InstallBlobUrlHooks(EventLoop& loop, JSObjectRef controls, JSValueRef* exception) {
	JSContextRef context = loop.context();
	return InstallJsFunction(context, controls, "blobUrlCreate", &HostBlobUrlCreate, exception) &&
		InstallJsFunction(context, controls, "blobUrlRevoke", &HostBlobUrlRevoke, exception) &&
		InstallJsFunction(context, controls, "blobUrlRead", &HostBlobUrlRead, exception);
}

void ClearBlobUrls() {
	BlobTable& table = Table();
	std::lock_guard<std::mutex> lock(table.mutex);
	table.entries.clear();
}

} // namespace null3d::host
