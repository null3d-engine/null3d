// The native side of the zero-copy bridge proof. Blocks are reference counted: the app holds one
// reference, and each ArrayBuffer made without a copy holds another. JavaScriptCore calls a
// deallocator when a buffer dies, and that releases one reference, so native memory lives as long
// as the last JavaScript object that views it.
//
// JavaScriptCore can call the deallocator on its collector's thread, while the JavaScript thread
// waits for the collection inside any API call. So the deallocator calls no JavaScriptCore function,
// allocates nothing, and takes no lock that is held across one. It counts the dropped buffers on
// their block and puts the block on a lock-protected list once, and every bridge function drains
// that list on entry, on the JavaScript thread. Several buffers can share one block, so a block
// holds a count of pending releases rather than one list entry per release. Everything else here
// runs on the JavaScript thread alone.

#include "zc_bridge.h"

#include <sys/mman.h>
#include <time.h>

#if defined(__APPLE__)
#include <mach/mach_time.h>
#endif

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <mutex>
#include <string>

namespace {

struct Block {
	int id;
	void* ptr;
	size_t size;
	int refs;
	bool reservation;
	JSObjectRef cached;
	/** How many buffer deallocators have run for this block since its last drain. */
	int pendingDrops;
	/** Whether this block is on the dropped list. */
	bool queued;
	/** The next block on the dropped list. */
	Block* droppedNext;
};

JSContextRef gContext = nullptr;
std::map<int, Block*> gBlocks;
/** Head of the list of blocks with dropped buffers. The lock covers this list and its counts. */
Block* gDropped = nullptr;
std::mutex gDroppedLock;
int gNextId = 1;
int gDeallocated = 0;
int gFreed = 0;
long long gLiveBytes = 0;
int gLiveBlocks = 0;
std::string gOutputPath;
std::string gPlatform;
ZCLogFn gLog = nullptr;
void* gLogContext = nullptr;

JSValueRef ThrowError(JSContextRef context, JSValueRef* exception, const char* text) {
	if (exception) {
		JSStringRef message = JSStringCreateWithUTF8CString(text);
		JSValueRef argument = JSValueMakeString(context, message);
		*exception = JSObjectMakeError(context, 1, &argument, nullptr);
		JSStringRelease(message);
	}
	return JSValueMakeUndefined(context);
}

double NumberArg(JSContextRef context, const JSValueRef* argv, size_t argc, size_t index) {
	if (index >= argc) return 0;
	JSValueRef exception = nullptr;
	double value = JSValueToNumber(context, argv[index], &exception);
	return exception ? 0 : value;
}

std::string StringArg(JSContextRef context, const JSValueRef* argv, size_t argc, size_t index) {
	if (index >= argc) return std::string();
	JSStringRef string = JSValueToStringCopy(context, argv[index], nullptr);
	if (!string) return std::string();
	size_t capacity = JSStringGetMaximumUTF8CStringSize(string);
	std::string out(capacity, '\0');
	size_t written = JSStringGetUTF8CString(string, out.data(), capacity);
	out.resize(written == 0 ? 0 : written - 1);
	JSStringRelease(string);
	return out;
}

void Release(Block* block) {
	if (!block) return;
	if (--block->refs > 0) return;
	if (block->cached) {
		JSValueUnprotect(gContext, block->cached);
		block->cached = nullptr;
	}
	if (block->reservation) {
		munmap(block->ptr, block->size);
	} else {
		free(block->ptr);
	}
	gBlocks.erase(block->id);
	gLiveBytes -= static_cast<long long>(block->size);
	gLiveBlocks--;
	gFreed++;
	delete block;
}

/** Releases the buffer references that the collector dropped. JavaScript thread only. */
void ReleaseDropped() {
	while (true) {
		Block* block = nullptr;
		int count = 0;
		{
			std::lock_guard<std::mutex> guard(gDroppedLock);
			block = gDropped;
			if (!block) break;
			gDropped = block->droppedNext;
			block->droppedNext = nullptr;
			block->queued = false;
			count = block->pendingDrops;
			block->pendingDrops = 0;
		}
		for (int index = 0; index < count; index++) {
			gDeallocated++;
			Release(block);
		}
	}
}

Block* BlockById(JSContextRef context, JSValueRef* exception, double id) {
	int key = static_cast<int>(id);
	auto found = gBlocks.find(key);
	if (found == gBlocks.end()) {
		ThrowError(context, exception, "unknown native block");
		return nullptr;
	}
	return found->second;
}

bool CheckRange(JSContextRef context, JSValueRef* exception, Block* block, double offset,
                size_t bytes) {
	double end = offset + static_cast<double>(bytes);
	if (!block || offset < 0 || offset != std::floor(offset) || end > static_cast<double>(block->size)) {
		ThrowError(context, exception, "native block range is out of bounds");
		return false;
	}
	return true;
}

void NoopDeallocator(void* bytes, void* context) {
	(void)bytes;
	(void)context;
}

void BufferDeallocator(void* bytes, void* context) {
	(void)bytes;
	Block* block = static_cast<Block*>(context);
	std::lock_guard<std::mutex> guard(gDroppedLock);
	block->pendingDrops++;
	if (!block->queued) {
		block->queued = true;
		block->droppedNext = gDropped;
		gDropped = block;
	}
}

double MonotonicNs() {
#if defined(__APPLE__)
	static double nanosecondsPerTick = 0;
	if (nanosecondsPerTick == 0) {
		mach_timebase_info_data_t scale;
		mach_timebase_info(&scale);
		nanosecondsPerTick = static_cast<double>(scale.numer) / static_cast<double>(scale.denom);
	}
	return static_cast<double>(mach_absolute_time()) * nanosecondsPerTick;
#else
	struct timespec now;
	clock_gettime(CLOCK_MONOTONIC, &now);
	return static_cast<double>(now.tv_sec) * 1e9 + static_cast<double>(now.tv_nsec);
#endif
}

JSValueRef NowNs(JSContextRef context, JSObjectRef, JSObjectRef, size_t, const JSValueRef[],
                 JSValueRef*) {
	ReleaseDropped();
	return JSValueMakeNumber(context, MonotonicNs());
}

JSValueRef Alloc(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                 const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	double requested = NumberArg(context, argv, argc, 0);
	if (requested <= 0 || requested > 1.0e9) {
		return ThrowError(context, exception, "allocation size is out of range");
	}
	void* pointer = nullptr;
	if (posix_memalign(&pointer, 64, static_cast<size_t>(requested)) != 0 || !pointer) {
		return ThrowError(context, exception, "native allocation failed");
	}
	memset(pointer, 0, static_cast<size_t>(requested));
	Block* block = new Block{gNextId++, pointer, static_cast<size_t>(requested), 1, false, nullptr, 0, false, nullptr};
	gBlocks[block->id] = block;
	gLiveBytes += static_cast<long long>(block->size);
	gLiveBlocks++;
	return JSValueMakeNumber(context, block->id);
}

JSValueRef Free(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc, const JSValueRef argv[],
                JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	if (block) Release(block);
	return JSValueMakeUndefined(context);
}

/** Frees a block that no ArrayBuffer views. Test helper only. */
JSValueRef ForceFree(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                     const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	if (!block) return JSValueMakeUndefined(context);
	block->refs = 1;
	Release(block);
	return JSValueMakeUndefined(context);
}

JSValueRef GrowCopy(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                    const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	Block* old = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	double requested = NumberArg(context, argv, argc, 1);
	if (!old) return JSValueMakeUndefined(context);
	if (requested <= 0 || requested > 1.0e9) {
		return ThrowError(context, exception, "allocation size is out of range");
	}
	void* pointer = nullptr;
	if (posix_memalign(&pointer, 64, static_cast<size_t>(requested)) != 0 || !pointer) {
		return ThrowError(context, exception, "native allocation failed");
	}
	size_t copied = old->size < static_cast<size_t>(requested) ? old->size
	                                                          : static_cast<size_t>(requested);
	memcpy(pointer, old->ptr, copied);
	if (static_cast<size_t>(requested) > copied) {
		memset(static_cast<unsigned char*>(pointer) + copied, 0,
		       static_cast<size_t>(requested) - copied);
	}
	Block* block = new Block{gNextId++, pointer, static_cast<size_t>(requested), 1, false, nullptr, 0, false, nullptr};
	gBlocks[block->id] = block;
	gLiveBytes += static_cast<long long>(block->size);
	gLiveBlocks++;
	return JSValueMakeNumber(context, block->id);
}

double PointerValue(const void* pointer) {
	uintptr_t value = reinterpret_cast<uintptr_t>(pointer);
	// Android's heap allocator can return memory-tagged pointers; the tag lives above the address.
	return static_cast<double>(value & 0x0000ffffffffffffULL);
}

JSValueRef BlockPointer(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                        const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	if (!block) return JSValueMakeUndefined(context);
	return JSValueMakeNumber(context, PointerValue(block->ptr));
}

JSValueRef BlockSize(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc, const JSValueRef argv[],
                JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	if (!block) return JSValueMakeUndefined(context);
	return JSValueMakeNumber(context, static_cast<double>(block->size));
}

JSObjectRef WrapBlock(JSContextRef context, Block* block, size_t length, JSValueRef* exception) {
	return JSObjectMakeArrayBufferWithBytesNoCopy(context, block->ptr, length, BufferDeallocator,
	                                              block, exception);
}

JSValueRef Wrap(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc, const JSValueRef argv[],
                JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	double requested = NumberArg(context, argv, argc, 1);
	if (!block) return JSValueMakeUndefined(context);
	if (requested <= 0 || requested > static_cast<double>(block->size)) {
		return ThrowError(context, exception, "buffer length is out of range");
	}
	block->refs++;
	JSObjectRef buffer = WrapBlock(context, block, static_cast<size_t>(requested), exception);
	if (!buffer) return JSValueMakeUndefined(context);
	return buffer;
}

JSValueRef WrapNoop(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                    const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	double requested = NumberArg(context, argv, argc, 1);
	if (!block) return JSValueMakeUndefined(context);
	if (requested <= 0 || requested > static_cast<double>(block->size)) {
		return ThrowError(context, exception, "buffer length is out of range");
	}
	JSObjectRef buffer = JSObjectMakeArrayBufferWithBytesNoCopy(
	    context, block->ptr, static_cast<size_t>(requested), NoopDeallocator, nullptr, exception);
	return buffer ? buffer : JSValueMakeUndefined(context);
}

JSValueRef WrapCached(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                      const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	double requested = NumberArg(context, argv, argc, 1);
	if (!block) return JSValueMakeUndefined(context);
	if (requested <= 0 || requested > static_cast<double>(block->size)) {
		return ThrowError(context, exception, "buffer length is out of range");
	}
	JSObjectRef buffer = JSObjectMakeArrayBufferWithBytesNoCopy(
	    context, block->ptr, static_cast<size_t>(requested), NoopDeallocator, nullptr, exception);
	if (!buffer) return JSValueMakeUndefined(context);
	if (block->cached) JSValueUnprotect(context, block->cached);
	block->cached = buffer;
	JSValueProtect(context, buffer);
	return buffer;
}

JSValueRef CurrentBuffer(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                         const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	if (!block || !block->cached) return JSValueMakeUndefined(context);
	return block->cached;
}

JSValueRef Reserve(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                   const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	double requested = NumberArg(context, argv, argc, 0);
	if (requested <= 0 || requested > 4.0e9) {
		return ThrowError(context, exception, "reservation size is out of range");
	}
	size_t size = static_cast<size_t>(requested);
	void* pointer = mmap(nullptr, size, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	if (pointer == MAP_FAILED) {
		return ThrowError(context, exception, "address space reservation failed");
	}
	Block* block = new Block{gNextId++, pointer, size, 1, true, nullptr, 0, false, nullptr};
	gBlocks[block->id] = block;
	gLiveBytes += static_cast<long long>(block->size);
	gLiveBlocks++;
	return JSValueMakeNumber(context, block->id);
}

JSValueRef Commit(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                  const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	double requested = NumberArg(context, argv, argc, 1);
	if (!block) return JSValueMakeUndefined(context);
	if (!block->reservation || requested <= 0 ||
	    requested > static_cast<double>(block->size)) {
		return ThrowError(context, exception, "commit is out of the reservation");
	}
	if (mprotect(block->ptr, static_cast<size_t>(requested), PROT_READ | PROT_WRITE) != 0) {
		return ThrowError(context, exception, "commit failed");
	}
	return JSValueMakeUndefined(context);
}

JSValueRef WrapReserved(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                        const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	double requested = NumberArg(context, argv, argc, 1);
	if (!block) return JSValueMakeUndefined(context);
	if (!block->reservation || requested <= 0 ||
	    requested > static_cast<double>(block->size)) {
		return ThrowError(context, exception, "buffer length is out of the reservation");
	}
	JSObjectRef buffer = JSObjectMakeArrayBufferWithBytesNoCopy(
	    context, block->ptr, static_cast<size_t>(requested), NoopDeallocator, nullptr, exception);
	return buffer ? buffer : JSValueMakeUndefined(context);
}

JSValueRef WrapTyped(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                     const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	double requested = NumberArg(context, argv, argc, 1);
	std::string type = StringArg(context, argv, argc, 2);
	if (!block) return JSValueMakeUndefined(context);
	if (requested <= 0 || requested > static_cast<double>(block->size)) {
		return ThrowError(context, exception, "typed array length is out of range");
	}
	JSTypedArrayType arrayType;
	size_t elementSize;
	if (type == "f32") {
		arrayType = kJSTypedArrayTypeFloat32Array;
		elementSize = 4;
	} else if (type == "f64") {
		arrayType = kJSTypedArrayTypeFloat64Array;
		elementSize = 8;
	} else if (type == "u8") {
		arrayType = kJSTypedArrayTypeUint8Array;
		elementSize = 1;
	} else if (type == "u32") {
		arrayType = kJSTypedArrayTypeUint32Array;
		elementSize = 4;
	} else if (type == "i32") {
		arrayType = kJSTypedArrayTypeInt32Array;
		elementSize = 4;
	} else {
		return ThrowError(context, exception, "unknown typed array type");
	}
	if (static_cast<size_t>(requested) % elementSize != 0) {
		return ThrowError(context, exception, "typed array length is not a whole element count");
	}
	JSObjectRef array = JSObjectMakeTypedArrayWithBytesNoCopy(
	    context, arrayType, block->ptr, static_cast<size_t>(requested), NoopDeallocator, nullptr,
	    exception);
	return array ? array : JSValueMakeUndefined(context);
}

JSValueRef ArrayBufferPointer(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                              const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	if (argc < 1) return ThrowError(context, exception, "missing ArrayBuffer");
	JSObjectRef object = JSValueToObject(context, argv[0], exception);
	if (!object) return JSValueMakeUndefined(context);
	void* pointer = JSObjectGetArrayBufferBytesPtr(context, object, exception);
	if (!pointer) return JSValueMakeNumber(context, 0);
	return JSValueMakeNumber(context, PointerValue(pointer));
}

JSValueRef TypedArrayPointer(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                             const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	if (argc < 1) return ThrowError(context, exception, "missing typed array");
	JSObjectRef object = JSValueToObject(context, argv[0], exception);
	if (!object) return JSValueMakeUndefined(context);
	void* pointer = JSObjectGetTypedArrayBytesPtr(context, object, exception);
	if (!pointer) return JSValueMakeNumber(context, 0);
	return JSValueMakeNumber(context, PointerValue(pointer));
}

/**
 * Reaches a typed array's bytes from native code and changes the first 32-bit word. This proves
 * that a shared buffer allocated in JavaScript can be written by the core without a copy.
 */
JSValueRef SharedBufferProbe(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                             const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	if (argc < 2) return ThrowError(context, exception, "missing typed array or value");
	JSObjectRef object = JSValueToObject(context, argv[0], exception);
	if (!object) return JSValueMakeUndefined(context);
	void* pointer = JSObjectGetTypedArrayBytesPtr(context, object, exception);
	if (!pointer) return ThrowError(context, exception, "the object has no bytes");
	uint32_t before = 0;
	memcpy(&before, pointer, sizeof(before));
	uint32_t after = before + static_cast<uint32_t>(NumberArg(context, argv, argc, 1));
	memcpy(pointer, &after, sizeof(after));
	JSValueRef values[3] = {JSValueMakeNumber(context, PointerValue(pointer)),
	                        JSValueMakeNumber(context, before),
	                        JSValueMakeNumber(context, after)};
	return JSObjectMakeArray(context, 3, values, exception);
}

template <typename T>
JSValueRef ReadValue(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                     const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	double offset = NumberArg(context, argv, argc, 1);
	if (!CheckRange(context, exception, block, offset, sizeof(T))) {
		return JSValueMakeUndefined(context);
	}
	T value;
	memcpy(&value, static_cast<unsigned char*>(block->ptr) + static_cast<size_t>(offset), sizeof(T));
	return JSValueMakeNumber(context, static_cast<double>(value));
}

template <typename T>
JSValueRef WriteValue(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                      const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	double offset = NumberArg(context, argv, argc, 1);
	double number = NumberArg(context, argv, argc, 2);
	if (!CheckRange(context, exception, block, offset, sizeof(T))) {
		return JSValueMakeUndefined(context);
	}
	T value = static_cast<T>(number);
	memcpy(static_cast<unsigned char*>(block->ptr) + static_cast<size_t>(offset), &value,
	       sizeof(T));
	return JSValueMakeUndefined(context);
}

JSValueRef Memmove(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                   const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	Block* block = BlockById(context, exception, NumberArg(context, argv, argc, 0));
	double destination = NumberArg(context, argv, argc, 1);
	double source = NumberArg(context, argv, argc, 2);
	double bytes = NumberArg(context, argv, argc, 3);
	if (bytes < 0 || !CheckRange(context, exception, block, destination,
	                             static_cast<size_t>(bytes)) ||
	    !CheckRange(context, exception, block, source, static_cast<size_t>(bytes))) {
		return JSValueMakeUndefined(context);
	}
	memmove(static_cast<unsigned char*>(block->ptr) + static_cast<size_t>(destination),
	        static_cast<unsigned char*>(block->ptr) + static_cast<size_t>(source),
	        static_cast<size_t>(bytes));
	return JSValueMakeUndefined(context);
}

JSValueRef Collect(JSContextRef context, JSObjectRef, JSObjectRef, size_t, const JSValueRef[],
                   JSValueRef*) {
	ReleaseDropped();
	JSGarbageCollect(context);
	return JSValueMakeUndefined(context);
}

JSValueRef Counter(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                   const JSValueRef argv[], JSValueRef* exception) {
	ReleaseDropped();
	(void)exception;
	std::string name = StringArg(context, argv, argc, 0);
	long long value = 0;
	if (name == "deallocated") value = gDeallocated;
	else if (name == "freed") value = gFreed;
	else if (name == "liveBytes") value = gLiveBytes;
	else if (name == "liveBlocks") value = gLiveBlocks;
	return JSValueMakeNumber(context, static_cast<double>(value));
}

JSValueRef Log(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc, const JSValueRef argv[],
               JSValueRef*) {
	ReleaseDropped();
	std::string text = StringArg(context, argv, argc, 0);
	if (gLog) gLog(text.c_str(), gLogContext);
	return JSValueMakeUndefined(context);
}

JSValueRef Finish(JSContextRef context, JSObjectRef, JSObjectRef, size_t argc,
                  const JSValueRef argv[], JSValueRef*) {
	ReleaseDropped();
	std::string json = StringArg(context, argv, argc, 0);
	FILE* file = fopen(gOutputPath.c_str(), "wb");
	if (file) {
		fwrite(json.data(), 1, json.size(), file);
		fclose(file);
	}
	if (gLog) {
		std::string line = "ZC_RESULT " + gOutputPath + " " + std::to_string(json.size()) + " bytes";
		gLog(line.c_str(), gLogContext);
	}
	return JSValueMakeUndefined(context);
}

void SetFunction(JSContextRef context, JSObjectRef object, const char* name,
                 JSObjectCallAsFunctionCallback callback) {
	JSStringRef key = JSStringCreateWithUTF8CString(name);
	JSObjectRef function = JSObjectMakeFunctionWithCallback(context, key, callback);
	JSObjectSetProperty(context, object, key, function, kJSPropertyAttributeNone, nullptr);
	JSStringRelease(key);
}

void SetString(JSContextRef context, JSObjectRef object, const char* name, const std::string& value) {
	JSStringRef key = JSStringCreateWithUTF8CString(name);
	JSStringRef text = JSStringCreateWithUTF8CString(value.c_str());
	JSObjectSetProperty(context, object, key, JSValueMakeString(context, text),
	                    kJSPropertyAttributeNone, nullptr);
	JSStringRelease(text);
	JSStringRelease(key);
}

}  // namespace

void ZCInstall(JSContextRef context, const char* outputPath, const char* platform, ZCLogFn log,
               void* logContext) {
	gContext = context;
	gOutputPath = outputPath ? outputPath : "";
	gPlatform = platform ? platform : "";
	gLog = log;
	gLogContext = logContext;

	JSObjectRef global = JSContextGetGlobalObject(context);
	JSObjectRef api = JSObjectMake(context, nullptr, nullptr);
	SetString(context, api, "platform", gPlatform);
	SetFunction(context, api, "nowNs", NowNs);
	SetFunction(context, api, "alloc", Alloc);
	SetFunction(context, api, "free", Free);
	SetFunction(context, api, "forceFree", ForceFree);
	SetFunction(context, api, "growCopy", GrowCopy);
	SetFunction(context, api, "ptr", BlockPointer);
	SetFunction(context, api, "size", BlockSize);
	SetFunction(context, api, "wrap", Wrap);
	SetFunction(context, api, "wrapNoop", WrapNoop);
	SetFunction(context, api, "wrapCached", WrapCached);
	SetFunction(context, api, "currentBuffer", CurrentBuffer);
	SetFunction(context, api, "reserve", Reserve);
	SetFunction(context, api, "commit", Commit);
	SetFunction(context, api, "wrapReserved", WrapReserved);
	SetFunction(context, api, "wrapTyped", WrapTyped);
	SetFunction(context, api, "getArrayBufferPointer", ArrayBufferPointer);
	SetFunction(context, api, "getTypedArrayPointer", TypedArrayPointer);
	SetFunction(context, api, "sharedBufferProbe", SharedBufferProbe);
	SetFunction(context, api, "readU8", ReadValue<uint8_t>);
	SetFunction(context, api, "readU32", ReadValue<uint32_t>);
	SetFunction(context, api, "readF32", ReadValue<float>);
	SetFunction(context, api, "readF64", ReadValue<double>);
	SetFunction(context, api, "writeU8", WriteValue<uint8_t>);
	SetFunction(context, api, "writeU32", WriteValue<uint32_t>);
	SetFunction(context, api, "writeF32", WriteValue<float>);
	SetFunction(context, api, "writeF64", WriteValue<double>);
	SetFunction(context, api, "memmove", Memmove);
	SetFunction(context, api, "gc", Collect);
	SetFunction(context, api, "counter", Counter);
	SetFunction(context, api, "log", Log);
	SetFunction(context, api, "finish", Finish);

	JSStringRef name = JSStringCreateWithUTF8CString("__zc");
	JSObjectSetProperty(context, global, name, api, kJSPropertyAttributeNone, nullptr);
	JSStringRelease(name);
}
