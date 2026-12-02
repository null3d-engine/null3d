#import "H2IntegratedHost.h"

#import <JavaScriptCore/JavaScriptCore.h>
#import <QuartzCore/QuartzCore.h>
#import <UIKit/UIKit.h>

#include <mach/mach.h>
#include <os/proc.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include <dawn/dawn_version.h>
#include <webgpu/webgpu.h>

#include "H2HandleTable.h"
#include "H2PackedDecoder.h"

namespace {

const char *const kDisabledDawnToggles[] = {"metal_disable_sampler_compare"};

NSString *DocumentsDirectory(void) {
  static NSString *directory;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    directory =
        NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES).firstObject;
  });
  return directory;
}

NSString *EvidencePath(void) {
  static NSString *path;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    path = [DocumentsDirectory() stringByAppendingPathComponent:@"h2-integrated-frame.txt"];
  });
  return path;
}

uint64_t NowNs() {
  return clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
}

void LogLine(const char *format, ...) {
  char buffer[4096];
  va_list arguments;
  va_start(arguments, format);
  vsnprintf(buffer, sizeof(buffer), format, arguments);
  va_end(arguments);
  NSLog(@"%s", buffer);

  static FILE *file;
  if (file == nullptr) {
    file = fopen(EvidencePath().fileSystemRepresentation, "w");
  }
  if (file != nullptr) {
    fprintf(file, "%s\n", buffer);
    fflush(file);
  }
}

std::string StringView(WGPUStringView view) {
  if (view.data == nullptr) {
    return std::string();
  }
  size_t length = view.length == WGPU_STRLEN ? strlen(view.data) : view.length;
  return std::string(view.data, length);
}

struct HostState {
  WGPUInstance instance = nullptr;
  WGPUAdapter adapter = nullptr;
  WGPUDevice device = nullptr;
  WGPUQueue queue = nullptr;
  WGPUSurface surface = nullptr;

  JSGlobalContextRef js = nullptr;
  H2HandleTable handles;
  H2PackedDecoder *decoder = nullptr;

  std::atomic<bool> adapterDone{false};
  std::atomic<bool> deviceDone{false};
  std::atomic<WGPURequestAdapterStatus> adapterStatus{WGPURequestAdapterStatus_Error};
  std::atomic<WGPURequestDeviceStatus> deviceStatus{WGPURequestDeviceStatus_Error};
  char adapterMessage[512] = {};
  char deviceMessage[512] = {};

  int validationErrors = 0;
  bool deviceLost = false;
  bool setupOpen = false;
  bool decodePass = false;
  uint64_t frames = 0;
  uint64_t draws = 0;
  uint64_t dispatches = 0;
  uint64_t recordErrors = 0;
  uint64_t uploadCalls = 0;
  uint64_t uploadedBytes = 0;
  uint64_t skippedUploads = 0;
  double submitNs = 0;
  double gpuWaitMs = 0;
};

/// A JavaScriptCore function has no usable private slot, so the app's single host publishes its
/// state here, as the earlier spike's draw callback does.
HostState *gState = nullptr;

void H2DecodeLogLine(const char *line) { LogLine("%s", line); }

void RequestAdapterCallback(WGPURequestAdapterStatus status,
                            WGPUAdapter adapter,
                            WGPUStringView message,
                            void *userdata1,
                            void *userdata2) {
  auto *state = static_cast<HostState *>(userdata1);
  std::string text = StringView(message);
  snprintf(state->adapterMessage, sizeof(state->adapterMessage), "%s", text.c_str());
  state->adapterStatus.store(status);
  if (status == WGPURequestAdapterStatus_Success) {
    state->adapter = adapter;
  }
  state->adapterDone.store(true);
}

void RequestDeviceCallback(WGPURequestDeviceStatus status,
                           WGPUDevice device,
                           WGPUStringView message,
                           void *userdata1,
                           void *userdata2) {
  auto *state = static_cast<HostState *>(userdata1);
  std::string text = StringView(message);
  snprintf(state->deviceMessage, sizeof(state->deviceMessage), "%s", text.c_str());
  state->deviceStatus.store(status);
  if (status == WGPURequestDeviceStatus_Success) {
    state->device = device;
  }
  state->deviceDone.store(true);
}

void UncapturedErrorCallback(WGPUDevice const *device,
                             WGPUErrorType type,
                             WGPUStringView message,
                             void *userdata1,
                             void *userdata2) {
  auto *state = static_cast<HostState *>(userdata1);
  state->validationErrors++;
  LogLine("H2INTEGRATED_ERROR: type=%u message=%s", static_cast<unsigned>(type),
          StringView(message).c_str());
}

void DeviceLostCallback(WGPUDevice const *device,
                        WGPUDeviceLostReason reason,
                        WGPUStringView message,
                        void *userdata1,
                        void *userdata2) {
  auto *state = static_cast<HostState *>(userdata1);
  state->deviceLost = true;
  LogLine("H2INTEGRATED_DEVICE_LOST: reason=%u message=%s", static_cast<unsigned>(reason),
          StringView(message).c_str());
}

struct QueueWait {
  std::atomic<bool> done{false};
};

void QueueDoneCallback(WGPUQueueWorkDoneStatus status,
                       WGPUStringView message,
                       void *userdata1,
                       void *userdata2) {
  auto *wait = static_cast<QueueWait *>(userdata1);
  if (status != WGPUQueueWorkDoneStatus_Success) {
    LogLine("H2INTEGRATED_GPU_WAIT: status=%u message=%s", static_cast<unsigned>(status),
            StringView(message).c_str());
  }
  wait->done.store(true);
}

/// Waits once for the submitted work, so the run reports a completed GPU frame, not a queued one.
double WaitForQueue(HostState *state) {
  QueueWait wait;
  WGPUQueueWorkDoneCallbackInfo callback = {};
  callback.mode = WGPUCallbackMode_AllowSpontaneous;
  callback.callback = QueueDoneCallback;
  callback.userdata1 = &wait;
  const uint64_t start = NowNs();
  wgpuQueueOnSubmittedWorkDone(state->queue, callback);
  for (int elapsed = 0; elapsed < 5000 && !wait.done.load(); elapsed++) {
    wgpuInstanceProcessEvents(state->instance);
    usleep(1000);
  }
  return static_cast<double>(NowNs() - start) / 1.0e6;
}

bool PumpUntil(HostState *state, std::atomic<bool> &done, int timeoutMilliseconds) {
  for (int elapsed = 0; elapsed < timeoutMilliseconds; ++elapsed) {
    wgpuInstanceProcessEvents(state->instance);
    if (done.load()) {
      return true;
    }
    usleep(1000);
  }
  return done.load();
}

/// Reads a typed array's backing store and element count. The pointer stays valid while the
/// argument is on the JavaScript stack, which is the whole callback.
bool ReadArray(JSContextRef context, JSValueRef value, const void **bytes, size_t *elements) {
  JSValueRef exception = nullptr;
  JSObjectRef object = JSValueToObject(context, value, &exception);
  if (object == nullptr || exception != nullptr) {
    return false;
  }
  void *data = JSObjectGetTypedArrayBytesPtr(context, object, &exception);
  if (data == nullptr || exception != nullptr) {
    return false;
  }
  *bytes = data;
  *elements = JSObjectGetTypedArrayLength(context, object, &exception);
  return exception == nullptr;
}

double NumberArgument(JSContextRef context, JSValueRef value) {
  return JSValueToNumber(context, value, nullptr);
}

/// Decodes one call that the JavaScript bridge packed, and returns its decode time in nanoseconds.
JSValueRef CallCommon(JSContextRef context,
                      size_t argumentCount,
                      const JSValueRef arguments[],
                      bool setup) {
  HostState *state = gState;
  if (state == nullptr || state->decoder == nullptr || argumentCount < 8) {
    return JSValueMakeNumber(context, -1);
  }
  const void *packed = nullptr;
  const void *handles = nullptr;
  const void *aux = nullptr;
  const void *data = nullptr;
  size_t packedWords = 0;
  size_t handleWords = 0;
  size_t auxWords = 0;
  size_t dataBytes = 0;
  if (!ReadArray(context, arguments[1], &packed, &packedWords) ||
      !ReadArray(context, arguments[2], &handles, &handleWords) ||
      !ReadArray(context, arguments[4], &aux, &auxWords) ||
      !ReadArray(context, arguments[6], &data, &dataBytes)) {
    return JSValueMakeNumber(context, -1);
  }
  const uint32_t handleCount = static_cast<uint32_t>(NumberArgument(context, arguments[3]));
  const uint32_t auxCount = static_cast<uint32_t>(NumberArgument(context, arguments[5]));
  const uint32_t dataLength = static_cast<uint32_t>(NumberArgument(context, arguments[7]));
  if (packedWords < 2 || handleCount > handleWords || auxCount > auxWords ||
      dataLength > dataBytes) {
    return JSValueMakeNumber(context, -1);
  }
  const uint32_t *words = static_cast<const uint32_t *>(packed);
  const uint32_t wordCount = words[1];
  if (static_cast<uint64_t>(wordCount) + 2 > packedWords) {
    return JSValueMakeNumber(context, -1);
  }

  H2PackedCall call;
  call.op = static_cast<uint32_t>(NumberArgument(context, arguments[0]));
  call.wordCount = wordCount;
  call.words = words;
  call.handles = static_cast<const uint32_t *>(handles);
  call.handleCount = handleCount;
  call.aux = static_cast<const uint32_t *>(aux);
  call.auxCount = auxCount;
  call.data = static_cast<const uint32_t *>(data);
  call.dataBytes = dataLength;

  const uint64_t start = NowNs();
  if (setup) {
    state->decoder->DecodeLiveSetupCall(call);
  } else {
    state->decoder->DecodeLiveFrameCall(call);
  }
  return JSValueMakeNumber(context, static_cast<double>(NowNs() - start));
}

JSValueRef NowCallback(JSContextRef context,
                       JSObjectRef function,
                       JSObjectRef thisObject,
                       size_t argumentCount,
                       const JSValueRef arguments[],
                       JSValueRef *exception) {
  return JSValueMakeNumber(context, static_cast<double>(NowNs()) / 1.0e6);
}

JSValueRef BeginSetupCallback(JSContextRef context,
                              JSObjectRef function,
                              JSObjectRef thisObject,
                              size_t argumentCount,
                              const JSValueRef arguments[],
                              JSValueRef *exception) {
  HostState *state = gState;
  if (state == nullptr || state->decoder == nullptr) {
    return JSValueMakeNumber(context, 0);
  }
  state->setupOpen = state->decoder->BeginLiveSetup();
  return JSValueMakeNumber(context, state->setupOpen ? 1 : 0);
}

JSValueRef SetupCallCallback(JSContextRef context,
                             JSObjectRef function,
                             JSObjectRef thisObject,
                             size_t argumentCount,
                             const JSValueRef arguments[],
                             JSValueRef *exception) {
  return CallCommon(context, argumentCount, arguments, true);
}

JSValueRef WaitGpuCallback(JSContextRef context,
                           JSObjectRef function,
                           JSObjectRef thisObject,
                           size_t argumentCount,
                           const JSValueRef arguments[],
                           JSValueRef *exception) {
  HostState *state = gState;
  if (state == nullptr) {
    return JSValueMakeNumber(context, 0);
  }
  return JSValueMakeNumber(context, WaitForQueue(state));
}

JSValueRef ResetCallback(JSContextRef context,
                         JSObjectRef function,
                         JSObjectRef thisObject,
                         size_t argumentCount,
                         const JSValueRef arguments[],
                         JSValueRef *exception) {
  HostState *state = gState;
  if (state != nullptr) {
    state->frames = 0;
    state->draws = 0;
    state->dispatches = 0;
    state->recordErrors = 0;
    state->uploadCalls = 0;
    state->uploadedBytes = 0;
    state->skippedUploads = 0;
    state->submitNs = 0;
    if (state->decoder != nullptr) {
      state->decoder->ResetLiveStats();
    }
  }
  return JSValueMakeNumber(context, 1);
}

JSValueRef BeginDecodeCallback(JSContextRef context,
                               JSObjectRef function,
                               JSObjectRef thisObject,
                               size_t argumentCount,
                               const JSValueRef arguments[],
                               JSValueRef *exception) {
  HostState *state = gState;
  if (state == nullptr) {
    return JSValueMakeNumber(context, 0);
  }
  state->decodePass = true;
  LogLine("H2INTEGRATED_MODE: decode pass on");
  return JSValueMakeNumber(context, 1);
}

JSValueRef EndDecodeCallback(JSContextRef context,
                             JSObjectRef function,
                             JSObjectRef thisObject,
                             size_t argumentCount,
                             const JSValueRef arguments[],
                             JSValueRef *exception) {
  HostState *state = gState;
  if (state == nullptr) {
    return JSValueMakeNumber(context, 0);
  }
  state->decodePass = false;
  LogLine("H2INTEGRATED_MODE: decode pass off");
  return JSValueMakeNumber(context, 1);
}

JSValueRef BeginFrameCallback(JSContextRef context,
                              JSObjectRef function,
                              JSObjectRef thisObject,
                              size_t argumentCount,
                              const JSValueRef arguments[],
                              JSValueRef *exception) {
  HostState *state = gState;
  if (state == nullptr || state->decoder == nullptr) {
    return JSValueMakeNumber(context, 0);
  }
  if (state->setupOpen) {
    state->decoder->EndLiveSetup();
    state->setupOpen = false;
  }
  static int beginLogs = 0;
  if (beginLogs++ < 6) {
    LogLine("H2INTEGRATED_BEGIN: decode=%d", state->decodePass ? 1 : 0);
  }
  if (state->decodePass) {
    state->decoder->BeginLiveDecodeFrame();
  } else {
    state->decoder->BeginLiveFrame();
  }
  return JSValueMakeNumber(context, 1);
}

JSValueRef FrameCallCallback(JSContextRef context,
                             JSObjectRef function,
                             JSObjectRef thisObject,
                             size_t argumentCount,
                             const JSValueRef arguments[],
                             JSValueRef *exception) {
  return CallCommon(context, argumentCount, arguments, false);
}

JSValueRef EndFrameCallback(JSContextRef context,
                            JSObjectRef function,
                            JSObjectRef thisObject,
                            size_t argumentCount,
                            const JSValueRef arguments[],
                            JSValueRef *exception) {
  HostState *state = gState;
  if (state == nullptr || state->decoder == nullptr) {
    return JSValueMakeNumber(context, 0);
  }
  if (state->decodePass) {
    state->decoder->EndLiveDecodeFrame();
    return JSValueMakeNumber(context, 0);
  }
  state->decoder->EndLiveFrame();
  const double submit = state->decoder->LiveSubmitNanoseconds();
  state->frames++;
  state->draws += state->decoder->LiveRecordedDraws();
  state->dispatches += state->decoder->LiveRecordedDispatches();
  state->recordErrors += state->decoder->LiveRecordErrors();
  state->uploadCalls += state->decoder->LiveUploadCalls();
  state->uploadedBytes += state->decoder->LiveUploadedBytes();
  state->skippedUploads += state->decoder->LiveSkippedUploads();
  state->submitNs += submit;
  return JSValueMakeNumber(context, submit);
}

/// The host's counters as one JSON object, for the bundle to merge into its result.
std::string SummaryJSON() {
  HostState *state = gState;
  if (state == nullptr) {
    return "{}";
  }
  static const H2DecodeStats kEmptyStats;
  const H2DecodeStats &setup =
      state->decoder != nullptr ? state->decoder->SetupStats() : kEmptyStats;
  const H2DecodeStats &frame =
      state->decoder != nullptr ? state->decoder->LiveFrameStats() : kEmptyStats;
  const double frames = static_cast<double>(std::max<uint64_t>(1, state->frames));
  const double submitMs = state->submitNs / 1.0e6 / frames;
  const double setupDecodeMs = state->decoder != nullptr ? state->decoder->SetupDecodeMilliseconds() : 0;
  const double setupCreateMs = state->decoder != nullptr ? state->decoder->SetupCreateMilliseconds() : 0;
  const double setupTotalMs = state->decoder != nullptr ? state->decoder->SetupTotalMilliseconds() : 0;

  char buffer[8192];
  int length = snprintf(
      buffer, sizeof(buffer),
      "{"
      "\"frames\":%llu,"
      "\"setupCalls\":%llu,"
      "\"setupFields\":%llu,"
      "\"setupBytes\":%llu,"
      "\"setupDecodeMs\":%.3f,"
      "\"setupCreateMs\":%.3f,"
      "\"setupTotalMs\":%.3f,"
      "\"frameCalls\":%llu,"
      "\"frameCallsPerFrame\":%.3f,"
      "\"frameFields\":%llu,"
      "\"frameFieldsPerFrame\":%.3f,"
      "\"framePayloadBytes\":%llu,"
      "\"framePayloadBytesPerFrame\":%.3f,"
      "\"frameDataBytes\":%llu,"
      "\"frameDataBytesPerFrame\":%.3f,"
      "\"drawsPerFrame\":%.3f,"
      "\"dispatchesPerFrame\":%.3f,"
      "\"recordErrors\":%llu,"
      "\"word0Errors\":%llu,"
      "\"payloadErrors\":%llu,"
      "\"unknownOps\":%llu,"
      "\"overflowErrors\":%llu,"
      "\"handleErrors\":%llu,"
      "\"createFailures\":%llu,"
      "\"bindGroupFailures\":%llu,"
      "\"skippedUploads\":%llu,"
      "\"uploadCallsPerFrame\":%.3f,"
      "\"uploadedBytesPerFrame\":%.3f,"
      "\"submitMsPerFrame\":%.3f,"
      "\"gpuWaitMs\":%.3f,"
      "\"validationErrors\":%d,"
      "\"deviceLost\":%d,"
      "\"handles\":%zu,"
      "\"handlesNative\":%zu,"
      "\"handlesStandIn\":%zu,"
      "\"buffers\":%zu,"
      "\"textures\":%zu,"
      "\"samplers\":%zu,"
      "\"bindGroupLayouts\":%zu,"
      "\"pipelineLayouts\":%zu,"
      "\"shaderModules\":%zu,"
      "\"renderPipelines\":%zu,"
      "\"computePipelines\":%zu,"
      "\"bindGroups\":%zu"
      "}",
      static_cast<unsigned long long>(state->frames),
      static_cast<unsigned long long>(setup.calls),
      static_cast<unsigned long long>(setup.fields),
      static_cast<unsigned long long>(setup.bytes),
      setupDecodeMs, setupCreateMs, setupTotalMs,
      static_cast<unsigned long long>(frame.calls),
      static_cast<double>(frame.calls) / frames,
      static_cast<unsigned long long>(frame.fields),
      static_cast<double>(frame.fields) / frames,
      static_cast<unsigned long long>(frame.bytes),
      static_cast<double>(frame.bytes) / frames,
      static_cast<unsigned long long>(frame.dataBytes),
      static_cast<double>(frame.dataBytes) / frames,
      static_cast<double>(state->draws) / frames,
      static_cast<double>(state->dispatches) / frames,
      static_cast<unsigned long long>(state->recordErrors),
      static_cast<unsigned long long>(frame.word0Errors),
      static_cast<unsigned long long>(frame.payloadErrors),
      static_cast<unsigned long long>(frame.unknownOps),
      static_cast<unsigned long long>(frame.overflowErrors),
      static_cast<unsigned long long>(frame.handleErrors),
      static_cast<unsigned long long>(frame.createFailures),
      static_cast<unsigned long long>(frame.bindGroupFailures),
      static_cast<unsigned long long>(state->skippedUploads),
      static_cast<double>(state->uploadCalls) / frames,
      static_cast<double>(state->uploadedBytes) / frames,
      submitMs,
      state->gpuWaitMs,
      state->validationErrors,
      state->deviceLost ? 1 : 0,
      state->handles.Count(),
      state->handles.NativeCount(),
      state->handles.StandInCount(),
      state->handles.CountOfKind(H2HandleKind::Buffer),
      state->handles.CountOfKind(H2HandleKind::Texture),
      state->handles.CountOfKind(H2HandleKind::Sampler),
      state->handles.CountOfKind(H2HandleKind::BindGroupLayout),
      state->handles.CountOfKind(H2HandleKind::PipelineLayout),
      state->handles.CountOfKind(H2HandleKind::ShaderModule),
      state->handles.CountOfKind(H2HandleKind::RenderPipeline),
      state->handles.CountOfKind(H2HandleKind::ComputePipeline),
      state->handles.CountOfKind(H2HandleKind::BindGroup));
  if (length < 0) return "{}";
  return std::string(buffer, static_cast<size_t>(std::min<int>(length, sizeof(buffer) - 1)));
}

JSValueRef FinishCallback(JSContextRef context,
                          JSObjectRef function,
                          JSObjectRef thisObject,
                          size_t argumentCount,
                          const JSValueRef arguments[],
                          JSValueRef *exception) {
  if (gState != nullptr) {
    gState->gpuWaitMs = WaitForQueue(gState);
  }
  const std::string json = SummaryJSON();
  NSString *path = [DocumentsDirectory() stringByAppendingPathComponent:@"h2-integrated-native.json"];
  NSString *jsonText = [NSString stringWithUTF8String:json.c_str()];
  [jsonText writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:nil];
  JSStringRef text = JSStringCreateWithUTF8CString(json.c_str());
  JSValueRef value = JSValueMakeString(context, text);
  JSStringRelease(text);
  return value;
}

void InstallFunction(JSGlobalContextRef context,
                     const char *name,
                     JSObjectCallAsFunctionCallback callback) {
  JSStringRef functionName = JSStringCreateWithUTF8CString(name);
  JSObjectRef function = JSObjectMakeFunctionWithCallback(context, functionName, callback);
  JSObjectSetProperty(context, JSContextGetGlobalObject(context), functionName, function,
                      kJSPropertyAttributeNone, nullptr);
  JSStringRelease(functionName);
}

}  // namespace

@implementation H2IntegratedHost {
  HostState *_state;
  JSContext *_context;
  NSTimer *_timer;
}

- (instancetype)init {
  self = [super init];
  if (self != nil) {
    _state = new HostState();
    gState = _state;
  }
  return self;
}

- (void)dealloc {
  [_timer invalidate];
  _timer = nil;
  gState = nullptr;
  delete _state;
}

- (void)stopTimer {
  [_timer invalidate];
  _timer = nil;
}

/// The target's name, for the result: the simulator's device name, or the model and system.
- (NSString *)hostName {
  NSString *simulator = NSProcessInfo.processInfo.environment[@"SIMULATOR_DEVICE_NAME"];
  if (simulator.length > 0) {
    return simulator;
  }
  UIDevice *device = UIDevice.currentDevice;
  return [NSString stringWithFormat:@"%@ %@", device.model, device.systemVersion];
}

- (BOOL)fail:(NSError **)error code:(NSInteger)code format:(NSString *)format, ... {
  va_list arguments;
  va_start(arguments, format);
  NSString *message = [[NSString alloc] initWithFormat:format arguments:arguments];
  va_end(arguments);
  if (error != nullptr) {
    *error = [NSError errorWithDomain:@"H2Integrated" code:code
                             userInfo:@{NSLocalizedDescriptionKey : message}];
  }
  LogLine("H2INTEGRATED_SETUP_ERROR: %s", message.UTF8String);
  return NO;
}

- (BOOL)startWithLayer:(CAMetalLayer *)layer error:(NSError **)error {
  if (_state->device != nullptr) {
    return YES;
  }
  CGSize drawableSize = layer.drawableSize;
  if (drawableSize.width < 1 || drawableSize.height < 1) {
    return [self fail:error code:1 format:@"the Metal layer has no drawable size"];
  }
  LogLine("H2INTEGRATED_SETUP: dawn=%llu metal-layer=%.0fx%.0f scale=%.1f",
          static_cast<unsigned long long>(DAWN_VERSION), drawableSize.width, drawableSize.height,
          layer.contentsScale);
  layer.framebufferOnly = NO;

  WGPUDawnTogglesDescriptor instanceToggles = {};
  instanceToggles.chain.sType = WGPUSType_DawnTogglesDescriptor;
  instanceToggles.disabledToggleCount = 1;
  instanceToggles.disabledToggles = kDisabledDawnToggles;
  WGPUInstanceDescriptor instanceDescriptor = {};
  instanceDescriptor.nextInChain = &instanceToggles.chain;
  _state->instance = wgpuCreateInstance(&instanceDescriptor);
  if (_state->instance == nullptr) {
    return [self fail:error code:2 format:@"wgpuCreateInstance returned null"];
  }

  WGPUSurfaceSourceMetalLayer metalSource = {};
  metalSource.chain.sType = WGPUSType_SurfaceSourceMetalLayer;
  metalSource.layer = (__bridge void *)layer;
  WGPUSurfaceDescriptor surfaceDescriptor = {};
  surfaceDescriptor.nextInChain = &metalSource.chain;
  _state->surface = wgpuInstanceCreateSurface(_state->instance, &surfaceDescriptor);
  if (_state->surface == nullptr) {
    return [self fail:error code:3 format:@"wgpuInstanceCreateSurface returned null"];
  }

  WGPURequestAdapterOptions adapterOptions = {};
  adapterOptions.featureLevel = WGPUFeatureLevel_Core;
  adapterOptions.powerPreference = WGPUPowerPreference_HighPerformance;
  adapterOptions.backendType = WGPUBackendType_Metal;
  adapterOptions.compatibleSurface = _state->surface;
  WGPURequestAdapterCallbackInfo adapterCallback = {};
  adapterCallback.mode = WGPUCallbackMode_AllowSpontaneous;
  adapterCallback.callback = RequestAdapterCallback;
  adapterCallback.userdata1 = _state;
  wgpuInstanceRequestAdapter(_state->instance, &adapterOptions, adapterCallback);
  if (!PumpUntil(_state, _state->adapterDone, 5000) ||
      _state->adapterStatus.load() != WGPURequestAdapterStatus_Success) {
    return [self fail:error code:4 format:@"adapter request failed: status=%u message=%s",
                                      static_cast<unsigned>(_state->adapterStatus.load()),
                                      _state->adapterMessage];
  }

  WGPUUncapturedErrorCallbackInfo errorCallback = {};
  errorCallback.callback = UncapturedErrorCallback;
  errorCallback.userdata1 = _state;
  WGPUDeviceLostCallbackInfo lostCallback = {};
  lostCallback.mode = WGPUCallbackMode_AllowSpontaneous;
  lostCallback.callback = DeviceLostCallback;
  lostCallback.userdata1 = _state;
  WGPUDawnTogglesDescriptor deviceToggles = {};
  deviceToggles.chain.sType = WGPUSType_DawnTogglesDescriptor;
  deviceToggles.disabledToggleCount = 1;
  deviceToggles.disabledToggles = kDisabledDawnToggles;
  WGPUDeviceDescriptor deviceDescriptor = {};
  deviceDescriptor.nextInChain = &deviceToggles.chain;
  deviceDescriptor.uncapturedErrorCallbackInfo = errorCallback;
  deviceDescriptor.deviceLostCallbackInfo = lostCallback;
  WGPURequestDeviceCallbackInfo deviceCallback = {};
  deviceCallback.mode = WGPUCallbackMode_AllowSpontaneous;
  deviceCallback.callback = RequestDeviceCallback;
  deviceCallback.userdata1 = _state;
  wgpuAdapterRequestDevice(_state->adapter, &deviceDescriptor, deviceCallback);
  if (!PumpUntil(_state, _state->deviceDone, 5000) ||
      _state->deviceStatus.load() != WGPURequestDeviceStatus_Success) {
    return [self fail:error code:5 format:@"device request failed: status=%u message=%s",
                                      static_cast<unsigned>(_state->deviceStatus.load()),
                                      _state->deviceMessage];
  }
  _state->queue = wgpuDeviceGetQueue(_state->device);

  // A fresh launch starts with no result, so a host polling for the file never reads the previous
  // session's result.
  NSFileManager *files = [NSFileManager defaultManager];
  [files removeItemAtPath:[DocumentsDirectory()
                              stringByAppendingPathComponent:@"h2-integrated-frame.json"]
                    error:nil];
  [files removeItemAtPath:[DocumentsDirectory()
                              stringByAppendingPathComponent:@"h2-integrated-native.json"]
                    error:nil];

  NSString *shaderPath = [[NSBundle mainBundle] pathForResource:@"h2-shaders" ofType:@"json"];
  _state->decoder =
      new H2PackedDecoder(_state->instance, _state->device, _state->queue, &_state->handles,
                          H2DecodeLogLine);
  NSError *shaderError = nil;
  if (shaderPath == nil || !_state->decoder->LoadShaders(shaderPath, &shaderError)) {
    return [self fail:error code:6 format:@"the real shader file did not load: %@",
                                      shaderError.localizedDescription ?: @"missing"];
  }

  _context = [[JSContext alloc] init];
  if (_context == nil) {
    return [self fail:error code:7 format:@"could not create a JavaScriptCore context"];
  }
  _context.exceptionHandler = ^(JSContext *context, JSValue *exception) {
    LogLine("H2INTEGRATED_JS_ERROR: %s", exception.toString.UTF8String);
    JSValue *stack = exception[@"stack"];
    if (stack != nil && ![stack isUndefined]) {
      LogLine("H2INTEGRATED_JS_STACK: %s", stack.toString.UTF8String);
    }
  };
  _state->js = _context.JSGlobalContextRef;

  InstallFunction(_state->js, "__h2IntegratedNow", NowCallback);
  InstallFunction(_state->js, "__h2IntegratedBeginSetup", BeginSetupCallback);
  InstallFunction(_state->js, "__h2IntegratedSetupCall", SetupCallCallback);
  InstallFunction(_state->js, "__h2IntegratedReset", ResetCallback);
  InstallFunction(_state->js, "__h2IntegratedWaitGpu", WaitGpuCallback);
  InstallFunction(_state->js, "__h2IntegratedBeginDecode", BeginDecodeCallback);
  InstallFunction(_state->js, "__h2IntegratedEndDecode", EndDecodeCallback);
  InstallFunction(_state->js, "__h2IntegratedBeginFrame", BeginFrameCallback);
  InstallFunction(_state->js, "__h2IntegratedFrameCall", FrameCallCallback);
  InstallFunction(_state->js, "__h2IntegratedEndFrame", EndFrameCallback);
  InstallFunction(_state->js, "__h2IntegratedFinish", FinishCallback);

  NSString *bundlePath = [[NSBundle mainBundle] pathForResource:@"integrated-frame" ofType:@"js"];
  NSError *readError = nil;
  NSString *script = bundlePath
                         ? [NSString stringWithContentsOfFile:bundlePath
                                                     encoding:NSUTF8StringEncoding
                                                        error:&readError]
                         : nil;
  if (script == nil) {
    return [self fail:error code:8 format:@"could not read integrated-frame.js: %@",
                                      readError.localizedDescription ?: @"missing from the bundle"];
  }
  [_context evaluateScript:script];
  JSValueRef exception = nullptr;
  JSStringRef probe = JSStringCreateWithUTF8CString("typeof globalThis.Null3DIntegratedFrame");
  JSValueRef probeResult = JSEvaluateScript(_state->js, probe, nullptr, nullptr, 0, &exception);
  JSStringRelease(probe);
  JSStringRef probeText = probeResult != nullptr ? JSValueToStringCopy(_state->js, probeResult, nullptr)
                                                 : nullptr;
  std::string typeName;
  if (probeText != nullptr) {
    char typeBuffer[64];
    JSStringGetUTF8CString(probeText, typeBuffer, sizeof(typeBuffer));
    typeName = typeBuffer;
    JSStringRelease(probeText);
  }
  if (exception != nullptr || typeName != "object") {
    return [self fail:error code:9 format:@"the integrated bundle did not install its entry: %s",
                                      typeName.c_str()];
  }
  LogLine("H2INTEGRATED_READY: device=metal shaders=3 bundle=evaluated");
  return YES;
}

- (NSInteger)infoInteger:(NSString *)key fallback:(NSInteger)fallback {
  NSNumber *value = [[NSBundle mainBundle] objectForInfoDictionaryKey:key];
  if (![value isKindOfClass:[NSNumber class]] || value.integerValue <= 0) {
    return fallback;
  }
  return value.integerValue;
}

/// Starts the run. The setup and the prime frames run here; the measured frames advance one per
/// run-loop tick, so the watchdog never sees the whole interpreted run as one block.
- (BOOL)runBenchmark:(NSError **)error {
  if (_state->js == nullptr || _state->decoder == nullptr) {
    return [self fail:error code:10 format:@"the host is not started"];
  }
  NSNumber *drain = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"H2DrainEvery"];
  NSInteger drainEvery = drain != nil ? drain.integerValue : 0;
  NSDictionary *options = @{
    @"frames" : @([self infoInteger:@"H2Frames" fallback:300]),
    @"warmup" : @([self infoInteger:@"H2Warmup" fallback:30]),
    @"prime" : @([self infoInteger:@"H2Prime" fallback:5]),
    @"decodeFrames" : @([self infoInteger:@"H2DecodeFrames" fallback:30]),
    @"drainEvery" : @(drainEvery),
    @"runtime" : @"javascriptcore",
    @"host" : [self hostName]
  };
  NSData *optionData = [NSJSONSerialization dataWithJSONObject:options options:0 error:nil];
  NSString *optionText = [[NSString alloc] initWithData:optionData encoding:NSUTF8StringEncoding];
  NSString *source = [NSString
      stringWithFormat:@"globalThis.Null3DIntegratedFrame.begin(%@)", optionText];
  const uint64_t start = NowNs();
  JSStringRef script = JSStringCreateWithUTF8CString(source.UTF8String);
  JSValueRef exception = nullptr;
  JSValueRef result = JSEvaluateScript(_state->js, script, nullptr, nullptr, 0, &exception);
  JSStringRelease(script);
  if (exception != nullptr || result == nullptr) {
    NSString *text = @"the begin entry threw";
    if (exception != nullptr) {
      JSStringRef description = JSValueToStringCopy(_state->js, exception, nullptr);
      if (description != nullptr) {
        char buffer[2048];
        JSStringGetUTF8CString(description, buffer, sizeof(buffer));
        text = [NSString stringWithUTF8String:buffer];
        JSStringRelease(description);
      }
    }
    return [self fail:error code:11 format:@"the begin entry threw: %@", text];
  }
  LogLine("H2INTEGRATED_START: setup and prime in %.3f ms",
          static_cast<double>(NowNs() - start) / 1.0e6);
  const double more = JSValueToNumber(_state->js, result, nullptr);
  if (more == 0) {
    return [self finishRun:error];
  }
  _timer = [NSTimer timerWithTimeInterval:0.001
                                   target:self
                                 selector:@selector(runChunk:)
                                 userInfo:nil
                                  repeats:YES];
  [[NSRunLoop mainRunLoop] addTimer:_timer forMode:NSRunLoopCommonModes];
  return YES;
}

/// Runs one frame and finishes the run when no frame remains.
- (void)runChunk:(NSTimer *)timer {
  if (_state->js == nullptr) {
    [self stopTimer];
    return;
  }
  JSStringRef script = JSStringCreateWithUTF8CString("globalThis.Null3DIntegratedFrame.chunk(1)");
  JSValueRef exception = nullptr;
  JSValueRef result = JSEvaluateScript(_state->js, script, nullptr, nullptr, 0, &exception);
  JSStringRelease(script);
  if (exception != nullptr || result == nullptr) {
    [self stopTimer];
    NSError *error = nil;
    [self fail:&error code:14 format:@"a measured frame threw"];
    [self finishRun:&error];
    return;
  }
  const double more = JSValueToNumber(_state->js, result, nullptr);
  static int chunkCount = 0;
  if (chunkCount++ % 20 == 0) {
    struct mach_task_basic_info info = {};
    mach_msg_type_number_t count = MACH_TASK_BASIC_INFO_COUNT;
    task_info(mach_task_self(), MACH_TASK_BASIC_INFO, reinterpret_cast<task_info_t>(&info),
              &count);
    LogLine(
        "H2INTEGRATED_CHUNK: n=%d more=%.0f footprint=%.1fMB available=%.1fMB handles=%zu "
        "groups=%zu layouts=%zu textures=%zu buffers=%zu encoders=%zu commandBuffers=%zu "
        "synthetic=%zu passViews=%zu pendingBuffers=%zu",
        chunkCount, more, static_cast<double>(info.resident_size) / 1.0e6,
        static_cast<double>(os_proc_available_memory()) / 1.0e6, _state->handles.Count(),
        _state->handles.CountOfKind(H2HandleKind::BindGroup),
        _state->handles.CountOfKind(H2HandleKind::BindGroupLayout),
        _state->handles.CountOfKind(H2HandleKind::Texture),
        _state->handles.CountOfKind(H2HandleKind::Buffer),
        _state->handles.CountOfKind(H2HandleKind::CommandEncoder),
        _state->handles.CountOfKind(H2HandleKind::CommandBuffer),
        _state->decoder != nullptr ? _state->decoder->SyntheticTargetCount() : 0,
        _state->decoder != nullptr ? _state->decoder->PendingPassViewCount() : 0,
        _state->decoder != nullptr ? _state->decoder->PendingCommandBufferCount() : 0);
  }
  if (more == 0) {
    [self stopTimer];
    NSError *error = nil;
    [self finishRun:&error];
  }
}

/// Reads the bundle's result, writes it to the documents folder and reports the counters.
- (BOOL)finishRun:(NSError **)error {
  const uint64_t start = NowNs();
  JSStringRef script = JSStringCreateWithUTF8CString("globalThis.Null3DIntegratedFrame.finish()");
  JSValueRef exception = nullptr;
  JSValueRef result = JSEvaluateScript(_state->js, script, nullptr, nullptr, 0, &exception);
  JSStringRelease(script);
  if (exception != nullptr || result == nullptr) {
    BOOL ok = [self fail:error code:12 format:@"the finish entry threw"];
    [self writeSummary];
    if (self.completion != nil) self.completion(NO, error != nullptr ? *error : nil);
    return ok;
  }
  JSStringRef text = JSValueToStringCopy(_state->js, result, nullptr);
  if (text == nullptr) {
    BOOL ok = [self fail:error code:13 format:@"the result was not a string"];
    [self writeSummary];
    if (self.completion != nil) self.completion(NO, error != nullptr ? *error : nil);
    return ok;
  }
  const size_t maximum = JSStringGetMaximumUTF8CStringSize(text);
  std::vector<char> bytes(maximum);
  JSStringGetUTF8CString(text, bytes.data(), maximum);
  JSStringRelease(text);
  NSString *json = [NSString stringWithUTF8String:bytes.data()];
  NSString *path = [DocumentsDirectory() stringByAppendingPathComponent:@"h2-integrated-frame.json"];
  NSError *writeError = nil;
  if (json == nil || ![json writeToFile:path atomically:YES encoding:NSUTF8StringEncoding
                                  error:&writeError]) {
    BOOL ok = [self fail:error code:13 format:@"could not write the result: %@",
                                            writeError.localizedDescription ?: @"unknown"];
    [self writeSummary];
    if (self.completion != nil) self.completion(NO, error != nullptr ? *error : nil);
    return ok;
  }
  LogLine("H2INTEGRATED_RESULT: bytes=%zu ms=%.3f path=%s", strlen(bytes.data()),
          static_cast<double>(NowNs() - start) / 1.0e6, path.fileSystemRepresentation);
  [self writeSummary];
  if (self.completion != nil) self.completion(YES, nil);
  return YES;
}

- (void)writeSummary {
  const double frames = static_cast<double>(std::max<uint64_t>(1, _state->frames));
  LogLine(
      "H2INTEGRATED_SUMMARY: frames=%llu drawsPerFrame=%.3f dispatchesPerFrame=%.3f "
      "validationErrors=%d deviceLost=%d recordErrors=%llu submitMsPerFrame=%.3f "
      "handles=%zu native=%zu standIn=%zu",
      static_cast<unsigned long long>(_state->frames),
      static_cast<double>(_state->draws) / frames,
      static_cast<double>(_state->dispatches) / frames, _state->validationErrors,
      _state->deviceLost ? 1 : 0, static_cast<unsigned long long>(_state->recordErrors),
      _state->submitNs / 1.0e6 / frames, _state->handles.Count(),
      _state->handles.NativeCount(), _state->handles.StandInCount());
}

@end
