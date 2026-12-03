#import "H2DawnRenderer.h"

#import <JavaScriptCore/JavaScriptCore.h>
#import <QuartzCore/QuartzCore.h>

#include <atomic>
#include <algorithm>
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

constexpr int kReadbackFrame = 10;
constexpr uint32_t kUniformBytes = 16;

// The simulator reports a GPU family before A9, so Dawn normally disables
// sampler comparison. The simulator's Metal driver can create them, so this
// build turns that workaround off. A real pre-A9 device would keep it on.
const char *const kDisabledDawnToggles[] = {"metal_disable_sampler_compare",
                                            "timestamp_quantization"};
// Dawn guards timestamp query writes behind this toggle in the pinned build.
const char *const kEnabledDawnToggles[] = {"allow_unsafe_apis"};

const char *kWGSL = R"WGSL(
struct Uniforms {
  angle : f32,
  pad0 : f32,
  pad1 : f32,
  pad2 : f32,
};

@group(0) @binding(0) var<uniform> uniforms : Uniforms;

struct VertexOutput {
  @builtin(position) position : vec4f,
  @location(0) color : vec3f,
};

@vertex
fn vs_main(@location(0) position : vec2f, @location(1) color : vec3f) -> VertexOutput {
  let c = cos(uniforms.angle);
  let s = sin(uniforms.angle);
  let rotated = vec2f(position.x * c - position.y * s,
                      position.x * s + position.y * c);
  var output : VertexOutput;
  output.position = vec4f(rotated, 0.0, 1.0);
  output.color = color;
  return output;
}

@fragment
fn fs_main(input : VertexOutput) -> @location(0) vec4f {
  return vec4f(input.color, 1.0);
}
)WGSL";

const float kVertices[] = {
    // x, y, red, green, blue
     0.00f,  0.62f, 1.00f, 0.55f, 0.15f,
    -0.58f, -0.46f, 0.15f, 0.75f, 1.00f,
     0.58f, -0.46f, 0.95f, 0.20f, 0.70f,
};

NSString *DocumentsDirectory(void) {
  static NSString *directory;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    directory = NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES).firstObject;
  });
  return directory;
}

NSString *EvidencePath(void) {
  static NSString *path;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    path = [DocumentsDirectory() stringByAppendingPathComponent:@"h2-dawn-spike.txt"];
  });
  return path;
}

std::string ReadbackPath(void) {
  return [[DocumentsDirectory() stringByAppendingPathComponent:@"readback.ppm"] fileSystemRepresentation];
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
  NSString *line = [NSString stringWithUTF8String:buffer];
  if (line != nil) {
    dispatch_async(dispatch_get_main_queue(), ^{
      [[NSNotificationCenter defaultCenter] postNotificationName:@"H2DawnLogLine" object:line];
    });
  }
}

std::string StringView(WGPUStringView view) {
  if (view.data == nullptr) {
    return std::string();
  }
  size_t length = view.length == WGPU_STRLEN ? strlen(view.data) : view.length;
  return std::string(view.data, length);
}

WGPUStringView View(const char *text) {
  return WGPUStringView{text, strlen(text)};
}

struct RendererState {
  WGPUInstance instance = nullptr;
  WGPUAdapter adapter = nullptr;
  WGPUDevice device = nullptr;
  WGPUQueue queue = nullptr;
  WGPUSurface surface = nullptr;
  WGPUShaderModule shader = nullptr;
  WGPUBindGroupLayout bindGroupLayout = nullptr;
  WGPUPipelineLayout pipelineLayout = nullptr;
  WGPURenderPipeline pipeline = nullptr;
  WGPUBindGroup bindGroup = nullptr;
  WGPUBuffer vertexBuffer = nullptr;
  WGPUBuffer uniformBuffer = nullptr;
  WGPUBuffer readbackBuffer = nullptr;
  WGPUBuffer decodeReadbackBuffer = nullptr;
  uint64_t decodeReadbackBytes = 0;
  WGPUTextureFormat format = WGPUTextureFormat_BGRA8Unorm;
  uint32_t width = 0;
  uint32_t height = 0;
  uint32_t rowBytes = 0;
  size_t readbackSize = 0;
  bool canCopyFromSurface = false;
  bool readbackDone = false;
  bool readbackOk = false;

  JSGlobalContextRef js = nullptr;
  JSObjectRef drawFunction = nullptr;

  std::atomic<bool> adapterDone{false};
  std::atomic<bool> deviceDone{false};
  std::atomic<bool> mapDone{false};
  std::atomic<WGPURequestAdapterStatus> adapterStatus{WGPURequestAdapterStatus_Error};
  std::atomic<WGPURequestDeviceStatus> deviceStatus{WGPURequestDeviceStatus_Error};
  std::atomic<WGPUMapAsyncStatus> mapStatus{WGPUMapAsyncStatus_Error};
  char adapterMessage[512] = {};
  char deviceMessage[512] = {};
  char mapMessage[512] = {};

  int validationErrors = 0;
  int drawnFrames = 0;
  int javaScriptCalls = 0;
  double lastResult = 0;
  int readbackOrange = 0;
  int readbackCyan = 0;
  int readbackNonClear = 0;
  uint64_t readbackChecksum = 0;

  H2HandleTable handles;
};

double ProbeValue(const H2Handle &handle) {
  double value = static_cast<double>(static_cast<uint32_t>(handle.kind)) * 1.0e9 + handle.size;
  if (handle.kind == H2HandleKind::Texture) {
    value = static_cast<double>(static_cast<uint32_t>(handle.kind)) * 1.0e9 +
            static_cast<double>(handle.width) * handle.height;
  }
  return value;
}

void H2DecodeLogLine(const char *line) {
  LogLine("%s", line);
}

double Mean(const std::vector<double> &values) {
  double sum = 0;
  for (double value : values) {
    sum += value;
  }
  return values.empty() ? 0 : sum / static_cast<double>(values.size());
}

double Median(std::vector<double> values) {
  if (values.empty()) {
    return 0;
  }
  std::sort(values.begin(), values.end());
  const size_t middle = values.size() / 2;
  return values.size() % 2 == 1 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

double Percentile(std::vector<double> values, double percent) {
  if (values.empty()) {
    return 0;
  }
  std::sort(values.begin(), values.end());
  const double rank = std::ceil(percent / 100.0 * static_cast<double>(values.size())) - 1;
  const size_t index = static_cast<size_t>(
      std::min<double>(static_cast<double>(values.size() - 1), std::max(0.0, rank)));
  return values[index];
}

/// The callback has no usable private slot on a JavaScriptCore function, so
/// the app's single renderer publishes its state here.
RendererState *gRendererState = nullptr;

void RequestAdapterCallback(WGPURequestAdapterStatus status,
                            WGPUAdapter adapter,
                            WGPUStringView message,
                            void *userdata1,
                            void *userdata2) {
  auto *state = static_cast<RendererState *>(userdata1);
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
  auto *state = static_cast<RendererState *>(userdata1);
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
  auto *state = static_cast<RendererState *>(userdata1);
  state->validationErrors++;
  LogLine("H2SPIKE_ERROR: type=%u message=%s", static_cast<unsigned>(type), StringView(message).c_str());
}

void DeviceLostCallback(WGPUDevice const *device,
                        WGPUDeviceLostReason reason,
                        WGPUStringView message,
                        void *userdata1,
                        void *userdata2) {
  LogLine("H2SPIKE_DEVICE_LOST: reason=%u message=%s",
          static_cast<unsigned>(reason), StringView(message).c_str());
}

void MapCallback(WGPUMapAsyncStatus status,
                 WGPUStringView message,
                 void *userdata1,
                 void *userdata2) {
  auto *state = static_cast<RendererState *>(userdata1);
  std::string text = StringView(message);
  snprintf(state->mapMessage, sizeof(state->mapMessage), "%s", text.c_str());
  state->mapStatus.store(status);
  state->mapDone.store(true);
}

bool PumpUntil(RendererState *state, std::atomic<bool> &done, int timeoutMilliseconds) {
  for (int elapsed = 0; elapsed < timeoutMilliseconds; ++elapsed) {
    wgpuInstanceProcessEvents(state->instance);
    if (done.load()) {
      return true;
    }
    usleep(1000);
  }
  return done.load();
}

bool WritePPM(const uint8_t *pixels, uint32_t width, uint32_t height, uint32_t rowBytes) {
  std::string path = ReadbackPath();
  FILE *file = fopen(path.c_str(), "wb");
  if (file == nullptr) {
    return false;
  }
  fprintf(file, "P6\n%u %u\n255\n", width, height);
  for (uint32_t y = 0; y < height; ++y) {
    const uint8_t *row = pixels + static_cast<size_t>(y) * rowBytes;
    for (uint32_t x = 0; x < width; ++x) {
      const uint8_t *pixel = row + static_cast<size_t>(x) * 4;
      // The surface format is BGRA8; PPM stores RGB.
      uint8_t rgb[3] = {pixel[2], pixel[1], pixel[0]};
      fwrite(rgb, 1, 3, file);
    }
  }
  fclose(file);
  return true;
}

void ReadBack(RendererState *state) {
  if (!state->canCopyFromSurface || state->readbackBuffer == nullptr) {
    state->readbackDone = true;
    LogLine("H2SPIKE_READBACK: skipped reason=surface-copy-unsupported");
    return;
  }

  WGPUBufferMapCallbackInfo callback = {};
  callback.mode = WGPUCallbackMode_AllowSpontaneous;
  callback.callback = MapCallback;
  callback.userdata1 = state;
  state->mapDone.store(false);
  wgpuBufferMapAsync(state->readbackBuffer, WGPUMapMode_Read, 0, state->readbackSize, callback);

  if (!PumpUntil(state, state->mapDone, 5000)) {
    LogLine("H2SPIKE_READBACK: failed reason=timeout");
    state->readbackDone = true;
    return;
  }
  if (state->mapStatus.load() != WGPUMapAsyncStatus_Success) {
    LogLine("H2SPIKE_READBACK: failed status=%u message=%s",
            static_cast<unsigned>(state->mapStatus.load()), state->mapMessage);
    state->readbackDone = true;
    return;
  }

  const uint8_t *pixels = static_cast<const uint8_t *>(
      wgpuBufferGetConstMappedRange(state->readbackBuffer, 0, state->readbackSize));
  if (pixels == nullptr) {
    LogLine("H2SPIKE_READBACK: failed reason=no-mapped-range");
    wgpuBufferUnmap(state->readbackBuffer);
    state->readbackDone = true;
    return;
  }

  uint64_t checksum = 1469598103934665603ull;
  for (uint32_t y = 0; y < state->height; ++y) {
    const uint8_t *row = pixels + static_cast<size_t>(y) * state->rowBytes;
    for (uint32_t x = 0; x < state->width; ++x) {
      const uint8_t *pixel = row + static_cast<size_t>(x) * 4;
      uint8_t blue = pixel[0];
      uint8_t green = pixel[1];
      uint8_t red = pixel[2];
      if (red >= 200 && green >= 90 && blue <= 90) {
        state->readbackOrange++;
      }
      if (blue >= 200 && green >= 140 && red <= 90) {
        state->readbackCyan++;
      }
      if (static_cast<int>(red) + green + blue > 120) {
        state->readbackNonClear++;
      }
      for (int channel = 0; channel < 3; ++channel) {
        checksum ^= pixel[channel];
        checksum *= 1099511628211ull;
      }
    }
  }

  state->readbackChecksum = checksum;
  bool wrotePPM = WritePPM(pixels, state->width, state->height, state->rowBytes);
  wgpuBufferUnmap(state->readbackBuffer);

  state->readbackOk = state->readbackOrange > 1000 && state->readbackCyan > 1000;
  state->readbackDone = true;
  LogLine("H2SPIKE_READBACK: width=%u height=%u orange=%d cyan=%d nonClear=%d checksum=%llu ppm=%s ok=%d",
          state->width, state->height, state->readbackOrange, state->readbackCyan,
          state->readbackNonClear, static_cast<unsigned long long>(checksum),
          wrotePPM ? "written" : "failed", state->readbackOk ? 1 : 0);
}

JSValueRef DrawCallback(JSContextRef context,
                        JSObjectRef function,
                        JSObjectRef thisObject,
                        size_t argumentCount,
                        const JSValueRef arguments[],
                        JSValueRef *exception) {
  auto *state = gRendererState;
  if (state == nullptr || state->device == nullptr) {
    return JSValueMakeUndefined(context);
  }

  double angle = 0;
  double frameIndex = 0;
  if (argumentCount > 0) {
    angle = JSValueToNumber(context, arguments[0], exception);
  }
  if (argumentCount > 1) {
    frameIndex = JSValueToNumber(context, arguments[1], exception);
  }
  if (exception != nullptr && *exception != nullptr) {
    return JSValueMakeUndefined(context);
  }

  WGPUSurfaceTexture surfaceTexture = {};
  wgpuSurfaceGetCurrentTexture(state->surface, &surfaceTexture);
  if (surfaceTexture.status != WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal &&
      surfaceTexture.status != WGPUSurfaceGetCurrentTextureStatus_SuccessSuboptimal) {
    LogLine("H2SPIKE_FRAME_ERROR: status=%u", static_cast<unsigned>(surfaceTexture.status));
    if (surfaceTexture.texture != nullptr) {
      wgpuTextureRelease(surfaceTexture.texture);
    }
    return JSValueMakeNumber(context, -1);
  }

  WGPUTexture texture = surfaceTexture.texture;
  WGPUTextureView view = wgpuTextureCreateView(texture, nullptr);
  if (view == nullptr) {
    LogLine("H2SPIKE_FRAME_ERROR: no texture view");
    wgpuTextureRelease(texture);
    return JSValueMakeNumber(context, -1);
  }

  struct Uniforms {
    float angle;
    float pad0;
    float pad1;
    float pad2;
  } uniforms = {static_cast<float>(angle), 0, 0, 0};
  wgpuQueueWriteBuffer(state->queue, state->uniformBuffer, 0, &uniforms, sizeof(uniforms));

  bool copyThisFrame = !state->readbackDone && static_cast<int>(frameIndex) == kReadbackFrame;

  WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(state->device, nullptr);
  WGPURenderPassColorAttachment attachment = {};
  attachment.view = view;
  attachment.depthSlice = WGPU_DEPTH_SLICE_UNDEFINED;
  attachment.loadOp = WGPULoadOp_Clear;
  attachment.storeOp = WGPUStoreOp_Store;
  attachment.clearValue = WGPUColor{0.04, 0.05, 0.09, 1.0};

  WGPURenderPassDescriptor passDescriptor = {};
  passDescriptor.colorAttachmentCount = 1;
  passDescriptor.colorAttachments = &attachment;

  WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &passDescriptor);
  wgpuRenderPassEncoderSetPipeline(pass, state->pipeline);
  wgpuRenderPassEncoderSetBindGroup(pass, 0, state->bindGroup, 0, nullptr);
  wgpuRenderPassEncoderSetVertexBuffer(pass, 0, state->vertexBuffer, 0, WGPU_WHOLE_SIZE);
  wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
  wgpuRenderPassEncoderEnd(pass);
  wgpuRenderPassEncoderRelease(pass);

  if (copyThisFrame) {
    WGPUTexelCopyTextureInfo source = {};
    source.texture = texture;
    source.mipLevel = 0;
    source.origin = WGPUOrigin3D{0, 0, 0};
    source.aspect = WGPUTextureAspect_All;

    WGPUTexelCopyBufferInfo destination = {};
    destination.buffer = state->readbackBuffer;
    destination.layout.offset = 0;
    destination.layout.bytesPerRow = state->rowBytes;
    destination.layout.rowsPerImage = state->height;

    WGPUExtent3D size = {state->width, state->height, 1};
    wgpuCommandEncoderCopyTextureToBuffer(encoder, &source, &destination, &size);
  }

  WGPUCommandBuffer commandBuffer = wgpuCommandEncoderFinish(encoder, nullptr);
  wgpuQueueSubmit(state->queue, 1, &commandBuffer);
  WGPUStatus presentStatus = wgpuSurfacePresent(state->surface);

  wgpuCommandBufferRelease(commandBuffer);
  wgpuCommandEncoderRelease(encoder);
  wgpuTextureViewRelease(view);
  wgpuTextureRelease(texture);

  if (presentStatus != WGPUStatus_Success) {
    LogLine("H2SPIKE_FRAME_ERROR: present status=%u", static_cast<unsigned>(presentStatus));
  }

  if (copyThisFrame) {
    ReadBack(state);
  }

  wgpuInstanceProcessEvents(state->instance);
  state->drawnFrames++;
  return JSValueMakeNumber(context, presentStatus == WGPUStatus_Success ? 3 : -1);
}

JSValueRef HandleProbeCallback(JSContextRef context,
                               JSObjectRef function,
                               JSObjectRef thisObject,
                               size_t argumentCount,
                               const JSValueRef arguments[],
                               JSValueRef *exception) {
  auto *state = gRendererState;
  if (state == nullptr || argumentCount < 1) {
    return JSValueMakeNumber(context, -1);
  }
  double raw = JSValueToNumber(context, arguments[0], nullptr);
  if (!(raw >= 1) || raw > 4.0e9) {
    return JSValueMakeNumber(context, -1);
  }
  const H2Handle *handle = state->handles.Find(static_cast<uint32_t>(raw));
  if (handle == nullptr) {
    return JSValueMakeNumber(context, -1);
  }
  return JSValueMakeNumber(context, ProbeValue(*handle));
}

JSValueRef ReadBufferCallback(JSContextRef context,
                               JSObjectRef function,
                               JSObjectRef thisObject,
                               size_t argumentCount,
                               const JSValueRef arguments[],
                               JSValueRef *exception) {
  auto *state = gRendererState;
  if (state == nullptr || state->decodeReadbackBuffer == nullptr ||
      state->decodeReadbackBytes == 0) {
    LogLine("H2DECODE_JS_READBACK: no recorded frame buffer");
    return JSValueMakeBoolean(context, false);
  }
  WGPUBufferMapCallbackInfo callback = {};
  callback.mode = WGPUCallbackMode_AllowSpontaneous;
  callback.callback = MapCallback;
  callback.userdata1 = state;
  state->mapDone.store(false);
  wgpuBufferMapAsync(state->decodeReadbackBuffer, WGPUMapMode_Read, 0,
                     static_cast<size_t>(state->decodeReadbackBytes), callback);
  if (!PumpUntil(state, state->mapDone, 10000)) {
    LogLine("H2DECODE_JS_READBACK: failed reason=timeout");
    return JSValueMakeBoolean(context, false);
  }
  if (state->mapStatus.load() != WGPUMapAsyncStatus_Success) {
    LogLine("H2DECODE_JS_READBACK: failed status=%u",
            static_cast<unsigned>(state->mapStatus.load()));
    return JSValueMakeBoolean(context, false);
  }
  const uint8_t *data = static_cast<const uint8_t *>(
      wgpuBufferGetConstMappedRange(state->decodeReadbackBuffer, 0,
                                    static_cast<size_t>(state->decodeReadbackBytes)));
  if (data == nullptr) {
    LogLine("H2DECODE_JS_READBACK: failed reason=no-mapped-range");
    wgpuBufferUnmap(state->decodeReadbackBuffer);
    return JSValueMakeBoolean(context, false);
  }
  uint64_t nonZero = 0;
  uint64_t checksum = 1469598103934665603ull;
  for (uint64_t index = 0; index < state->decodeReadbackBytes; index++) {
    checksum ^= data[index];
    checksum *= 1099511628211ull;
    if (data[index] != 0) nonZero++;
  }
  wgpuBufferUnmap(state->decodeReadbackBuffer);
  const bool ok = nonZero > 0;
  LogLine("H2DECODE_JS_READBACK: bytes=%llu nonZero=%llu checksum=%llu ok=%d",
          static_cast<unsigned long long>(state->decodeReadbackBytes),
          static_cast<unsigned long long>(nonZero),
          static_cast<unsigned long long>(checksum), ok ? 1 : 0);
  JSObjectRef result = JSObjectMake(context, nullptr, nullptr);
  auto setProperty = [&](const char *name, JSValueRef value) {
    JSStringRef key = JSStringCreateWithUTF8CString(name);
    JSObjectSetProperty(context, result, key, value, kJSPropertyAttributeNone, nullptr);
    JSStringRelease(key);
  };
  setProperty("ok", JSValueMakeBoolean(context, ok));
  setProperty("bytes", JSValueMakeNumber(context, static_cast<double>(state->decodeReadbackBytes)));
  setProperty("nonZero", JSValueMakeNumber(context, static_cast<double>(nonZero)));
  char checksumText[32];
  snprintf(checksumText, sizeof(checksumText), "%llu", static_cast<unsigned long long>(checksum));
  JSStringRef checksumString = JSStringCreateWithUTF8CString(checksumText);
  setProperty("checksum", JSValueMakeString(context, checksumString));
  JSStringRelease(checksumString);
  return result;
}

}  // namespace

@interface H2DawnRenderer ()
- (double)evaluateNumber:(NSString *)source;
@end

@implementation H2DawnRenderer {
  RendererState *_state;
  JSContext *_context;
}

- (instancetype)init {
  self = [super init];
  if (self) {
    _state = new RendererState();
  }
  return self;
}

- (void)dealloc {
  [self stop];
  delete _state;
}

- (BOOL)startWithLayer:(CAMetalLayer *)layer error:(NSError **)error {
  if (_state->device != nullptr) {
    return YES;
  }
  CGSize drawableSize = layer.drawableSize;
  if (drawableSize.width < 1 || drawableSize.height < 1) {
    [self fail:error code:1 format:@"the Metal layer has no drawable size"];
    return NO;
  }

  LogLine("H2SPIKE_SETUP: dawn=%llu metal-layer=%.0fx%.0f scale=%.1f",
          static_cast<unsigned long long>(DAWN_VERSION), drawableSize.width, drawableSize.height,
          layer.contentsScale);
  _state->width = static_cast<uint32_t>(drawableSize.width);
  _state->height = static_cast<uint32_t>(drawableSize.height);
  layer.framebufferOnly = NO;

  WGPUDawnTogglesDescriptor instanceToggles = {};
  instanceToggles.chain.sType = WGPUSType_DawnTogglesDescriptor;
  instanceToggles.disabledToggleCount = 2;
  instanceToggles.disabledToggles = kDisabledDawnToggles;
  instanceToggles.enabledToggleCount = 1;
  instanceToggles.enabledToggles = kEnabledDawnToggles;
  WGPUInstanceDescriptor instanceDescriptor = {};
  instanceDescriptor.nextInChain = &instanceToggles.chain;
  _state->instance = wgpuCreateInstance(&instanceDescriptor);
  if (_state->instance == nullptr) {
    [self fail:error code:2 format:@"wgpuCreateInstance returned null"];
    return NO;
  }

  WGPUSurfaceSourceMetalLayer metalSource = {};
  metalSource.chain.sType = WGPUSType_SurfaceSourceMetalLayer;
  metalSource.layer = (__bridge void *)layer;

  WGPUSurfaceDescriptor surfaceDescriptor = {};
  surfaceDescriptor.nextInChain = &metalSource.chain;
  _state->surface = wgpuInstanceCreateSurface(_state->instance, &surfaceDescriptor);
  if (_state->surface == nullptr) {
    [self fail:error code:3 format:@"wgpuInstanceCreateSurface returned null"];
    return NO;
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
    [self fail:error code:4 format:@"adapter request failed: status=%u message=%s",
         static_cast<unsigned>(_state->adapterStatus.load()), _state->adapterMessage];
    return NO;
  }

  WGPUAdapterInfo info = {};
  if (wgpuAdapterGetInfo(_state->adapter, &info) == WGPUStatus_Success) {
    LogLine("H2SPIKE_ADAPTER: backend=%u type=%u vendor=0x%04x device=0x%04x name=%s",
            static_cast<unsigned>(info.backendType), static_cast<unsigned>(info.adapterType),
            info.vendorID, info.deviceID, StringView(info.description).c_str());
    LogLine("H2SPIKE_ADAPTER_STRINGS: vendor=%s architecture=%s device=%s",
            StringView(info.vendor).c_str(), StringView(info.architecture).c_str(),
            StringView(info.device).c_str());
    bool isMetal = info.backendType == WGPUBackendType_Metal;
    wgpuAdapterInfoFreeMembers(info);
    if (!isMetal) {
      [self fail:error code:5 format:@"the adapter is not Metal"];
      return NO;
    }
  }

  WGPUUncapturedErrorCallbackInfo errorCallback = {};
  errorCallback.callback = UncapturedErrorCallback;
  errorCallback.userdata1 = _state;

  WGPUDeviceLostCallbackInfo lostCallback = {};
  lostCallback.mode = WGPUCallbackMode_AllowSpontaneous;
  lostCallback.callback = DeviceLostCallback;
  lostCallback.userdata1 = _state;

  const bool hasTimestampQuery =
      wgpuAdapterHasFeature(_state->adapter, WGPUFeatureName_TimestampQuery);
  const WGPUFeatureName requiredFeatures[1] = {WGPUFeatureName_TimestampQuery};
  LogLine("H2SPIKE_FEATURES: timestampQuery=%d", hasTimestampQuery ? 1 : 0);

  WGPUDawnTogglesDescriptor deviceToggles = {};
  deviceToggles.chain.sType = WGPUSType_DawnTogglesDescriptor;
  deviceToggles.disabledToggleCount = 2;
  deviceToggles.disabledToggles = kDisabledDawnToggles;
  deviceToggles.enabledToggleCount = 1;
  deviceToggles.enabledToggles = kEnabledDawnToggles;
  WGPUDeviceDescriptor deviceDescriptor = {};
  deviceDescriptor.nextInChain = &deviceToggles.chain;
  deviceDescriptor.requiredFeatureCount = hasTimestampQuery ? 1 : 0;
  deviceDescriptor.requiredFeatures = hasTimestampQuery ? requiredFeatures : nullptr;
  deviceDescriptor.uncapturedErrorCallbackInfo = errorCallback;
  deviceDescriptor.deviceLostCallbackInfo = lostCallback;

  WGPURequestDeviceCallbackInfo deviceCallback = {};
  deviceCallback.mode = WGPUCallbackMode_AllowSpontaneous;
  deviceCallback.callback = RequestDeviceCallback;
  deviceCallback.userdata1 = _state;
  wgpuAdapterRequestDevice(_state->adapter, &deviceDescriptor, deviceCallback);
  if (!PumpUntil(_state, _state->deviceDone, 5000) ||
      _state->deviceStatus.load() != WGPURequestDeviceStatus_Success) {
    [self fail:error code:6 format:@"device request failed: status=%u message=%s",
         static_cast<unsigned>(_state->deviceStatus.load()), _state->deviceMessage];
    return NO;
  }
  _state->queue = wgpuDeviceGetQueue(_state->device);

  WGPUSurfaceCapabilities capabilities = {};
  WGPUStatus capabilityStatus = wgpuSurfaceGetCapabilities(_state->surface, _state->adapter, &capabilities);
  if (capabilityStatus != WGPUStatus_Success) {
    [self fail:error code:7 format:@"surface capabilities failed: status=%u",
         static_cast<unsigned>(capabilityStatus)];
    return NO;
  }

  bool hasBGRA = false;
  for (size_t index = 0; index < capabilities.formatCount; ++index) {
    if (capabilities.formats[index] == WGPUTextureFormat_BGRA8Unorm) {
      hasBGRA = true;
    }
  }
  if (!hasBGRA) {
    wgpuSurfaceCapabilitiesFreeMembers(capabilities);
    [self fail:error code:8 format:@"the surface does not offer BGRA8Unorm"];
    return NO;
  }
  _state->format = WGPUTextureFormat_BGRA8Unorm;
  _state->canCopyFromSurface = (capabilities.usages & WGPUTextureUsage_CopySrc) != 0;
  LogLine("H2SPIKE_SURFACE: formats=%zu presentModes=%zu alphaModes=%zu usages=0x%llx copySrc=%d",
          capabilities.formatCount, capabilities.presentModeCount, capabilities.alphaModeCount,
          static_cast<unsigned long long>(capabilities.usages), _state->canCopyFromSurface ? 1 : 0);
  wgpuSurfaceCapabilitiesFreeMembers(capabilities);

  WGPUSurfaceConfiguration configuration = {};
  configuration.device = _state->device;
  configuration.format = _state->format;
  configuration.usage = WGPUTextureUsage_RenderAttachment;
  if (_state->canCopyFromSurface) {
    configuration.usage |= WGPUTextureUsage_CopySrc;
  }
  configuration.width = _state->width;
  configuration.height = _state->height;
  configuration.alphaMode = WGPUCompositeAlphaMode_Opaque;
  configuration.presentMode = WGPUPresentMode_Fifo;
  wgpuSurfaceConfigure(_state->surface, &configuration);

  WGPUShaderSourceWGSL wgsl = {};
  wgsl.chain.sType = WGPUSType_ShaderSourceWGSL;
  wgsl.code = View(kWGSL);
  WGPUShaderModuleDescriptor shaderDescriptor = {};
  shaderDescriptor.nextInChain = &wgsl.chain;
  _state->shader = wgpuDeviceCreateShaderModule(_state->device, &shaderDescriptor);

  WGPUBindGroupLayoutEntry layoutEntry = {};
  layoutEntry.binding = 0;
  layoutEntry.visibility = WGPUShaderStage_Vertex;
  layoutEntry.buffer.type = WGPUBufferBindingType_Uniform;
  layoutEntry.buffer.hasDynamicOffset = false;
  layoutEntry.buffer.minBindingSize = kUniformBytes;

  WGPUBindGroupLayoutDescriptor layoutDescriptor = {};
  layoutDescriptor.entryCount = 1;
  layoutDescriptor.entries = &layoutEntry;
  _state->bindGroupLayout = wgpuDeviceCreateBindGroupLayout(_state->device, &layoutDescriptor);

  WGPUPipelineLayoutDescriptor pipelineLayoutDescriptor = {};
  pipelineLayoutDescriptor.bindGroupLayoutCount = 1;
  pipelineLayoutDescriptor.bindGroupLayouts = &_state->bindGroupLayout;
  _state->pipelineLayout = wgpuDeviceCreatePipelineLayout(_state->device, &pipelineLayoutDescriptor);

  WGPUVertexAttribute attributes[2] = {};
  attributes[0].format = WGPUVertexFormat_Float32x2;
  attributes[0].offset = 0;
  attributes[0].shaderLocation = 0;
  attributes[1].format = WGPUVertexFormat_Float32x3;
  attributes[1].offset = 2 * sizeof(float);
  attributes[1].shaderLocation = 1;

  WGPUVertexBufferLayout vertexLayout = {};
  vertexLayout.stepMode = WGPUVertexStepMode_Vertex;
  vertexLayout.arrayStride = 5 * sizeof(float);
  vertexLayout.attributeCount = 2;
  vertexLayout.attributes = attributes;

  WGPUVertexState vertexState = {};
  vertexState.module = _state->shader;
  vertexState.entryPoint = View("vs_main");
  vertexState.bufferCount = 1;
  vertexState.buffers = &vertexLayout;

  WGPUColorTargetState target = {};
  target.format = _state->format;
  target.writeMask = WGPUColorWriteMask_All;

  WGPUFragmentState fragmentState = {};
  fragmentState.module = _state->shader;
  fragmentState.entryPoint = View("fs_main");
  fragmentState.targetCount = 1;
  fragmentState.targets = &target;

  WGPURenderPipelineDescriptor pipelineDescriptor = {};
  pipelineDescriptor.layout = _state->pipelineLayout;
  pipelineDescriptor.vertex = vertexState;
  pipelineDescriptor.primitive.topology = WGPUPrimitiveTopology_TriangleList;
  pipelineDescriptor.primitive.frontFace = WGPUFrontFace_CCW;
  pipelineDescriptor.primitive.cullMode = WGPUCullMode_None;
  pipelineDescriptor.multisample.count = 1;
  pipelineDescriptor.multisample.mask = 0xFFFFFFFFu;
  pipelineDescriptor.fragment = &fragmentState;
  _state->pipeline = wgpuDeviceCreateRenderPipeline(_state->device, &pipelineDescriptor);
  if (_state->pipeline == nullptr) {
    [self fail:error code:9 format:@"render pipeline creation returned null"];
    return NO;
  }

  WGPUBufferDescriptor vertexBufferDescriptor = {};
  vertexBufferDescriptor.usage = WGPUBufferUsage_Vertex | WGPUBufferUsage_CopyDst;
  vertexBufferDescriptor.size = sizeof(kVertices);
  _state->vertexBuffer = wgpuDeviceCreateBuffer(_state->device, &vertexBufferDescriptor);
  wgpuQueueWriteBuffer(_state->queue, _state->vertexBuffer, 0, kVertices, sizeof(kVertices));

  WGPUBufferDescriptor uniformBufferDescriptor = {};
  uniformBufferDescriptor.usage = WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst;
  uniformBufferDescriptor.size = kUniformBytes;
  _state->uniformBuffer = wgpuDeviceCreateBuffer(_state->device, &uniformBufferDescriptor);

  WGPUBindGroupEntry bindGroupEntry = {};
  bindGroupEntry.binding = 0;
  bindGroupEntry.buffer = _state->uniformBuffer;
  bindGroupEntry.offset = 0;
  bindGroupEntry.size = kUniformBytes;

  WGPUBindGroupDescriptor bindGroupDescriptor = {};
  bindGroupDescriptor.layout = _state->bindGroupLayout;
  bindGroupDescriptor.entryCount = 1;
  bindGroupDescriptor.entries = &bindGroupEntry;
  _state->bindGroup = wgpuDeviceCreateBindGroup(_state->device, &bindGroupDescriptor);
  if (_state->bindGroup == nullptr) {
    [self fail:error code:10 format:@"bind group creation returned null"];
    return NO;
  }

  wgpuShaderModuleRelease(_state->shader);
  _state->shader = nullptr;
  wgpuPipelineLayoutRelease(_state->pipelineLayout);
  _state->pipelineLayout = nullptr;
  wgpuBindGroupLayoutRelease(_state->bindGroupLayout);
  _state->bindGroupLayout = nullptr;

  if (_state->canCopyFromSurface) {
    _state->rowBytes = ((_state->width * 4 + 255) / 256) * 256;
    _state->readbackSize = static_cast<size_t>(_state->rowBytes) * _state->height;
    WGPUBufferDescriptor readbackDescriptor = {};
    readbackDescriptor.usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst;
    readbackDescriptor.size = _state->readbackSize;
    _state->readbackBuffer = wgpuDeviceCreateBuffer(_state->device, &readbackDescriptor);
  }

  _context = [[JSContext alloc] init];
  if (_context == nil) {
    [self fail:error code:11 format:@"could not create a JavaScriptCore context"];
    return NO;
  }
  _context.exceptionHandler = ^(JSContext *context, JSValue *exception) {
    LogLine("H2SPIKE_JS_ERROR: %s", exception.toString.UTF8String);
  };
  _state->js = _context.JSGlobalContextRef;

  JSStringRef name = JSStringCreateWithUTF8CString("__h2Draw");
  _state->drawFunction = JSObjectMakeFunctionWithCallback(_state->js, name, DrawCallback);
  gRendererState = _state;
  JSObjectSetProperty(_state->js, JSContextGetGlobalObject(_state->js), name,
                      _state->drawFunction, kJSPropertyAttributeNone, nullptr);
  JSStringRelease(name);

  JSStringRef probeName = JSStringCreateWithUTF8CString("__h2HandleProbe");
  JSObjectRef probe = JSObjectMakeFunctionWithCallback(_state->js, probeName, HandleProbeCallback);
  JSObjectSetProperty(_state->js, JSContextGetGlobalObject(_state->js), probeName, probe,
                      kJSPropertyAttributeNone, nullptr);
  JSStringRelease(probeName);

  JSStringRef readName = JSStringCreateWithUTF8CString("__h2ReadBuffer");
  JSObjectRef readFunction =
      JSObjectMakeFunctionWithCallback(_state->js, readName, ReadBufferCallback);
  JSObjectSetProperty(_state->js, JSContextGetGlobalObject(_state->js), readName, readFunction,
                      kJSPropertyAttributeNone, nullptr);
  JSStringRelease(readName);

  NSString *scriptPath = [[NSBundle mainBundle] pathForResource:@"triangle" ofType:@"js"];
  NSError *readError = nil;
  NSString *script = scriptPath ? [NSString stringWithContentsOfFile:scriptPath
                                                            encoding:NSUTF8StringEncoding
                                                               error:&readError]
                                : nil;
  if (script == nil) {
    [self fail:error code:12 format:@"could not read triangle.js: %@",
         readError.localizedDescription ?: @"missing from the app bundle"];
    return NO;
  }
  [_context evaluateScript:script];
  if (_state->js == nullptr) {
    [self fail:error code:13 format:@"the JavaScript context is unavailable"];
    return NO;
  }

  LogLine("H2SPIKE_SETUP: ok width=%u height=%u format=%u readback=%d",
          _state->width, _state->height, static_cast<unsigned>(_state->format),
          _state->canCopyFromSurface ? 1 : 0);
  return YES;
}

- (void)runJavaScriptFrame {
  if (_state->js == nullptr) {
    return;
  }
  JSValueRef exception = nullptr;
  JSStringRef source = JSStringCreateWithUTF8CString("globalThis.__h2RunFrame()");
  JSValueRef result = JSEvaluateScript(_state->js, source, nullptr, nullptr, 0, &exception);
  JSStringRelease(source);
  if (exception != nullptr) {
    _state->validationErrors++;
    LogLine("H2SPIKE_JS_ERROR: the frame entry threw");
    return;
  }
  double value = result != nullptr ? JSValueToNumber(_state->js, result, nullptr) : -1;
  _state->javaScriptCalls++;
  _state->lastResult = value;
  if (_state->javaScriptCalls == 1 || _state->javaScriptCalls % 30 == 0) {
    LogLine("H2SPIKE_JS: call=%d result=%.0f drawn=%d", _state->javaScriptCalls, value,
            _state->drawnFrames);
  }
}

- (void)writeSummary {
  LogLine("H2SPIKE_SUMMARY: frames=%d jsCalls=%d lastResult=%.0f validationErrors=%d readback=%s",
          _state->drawnFrames, _state->javaScriptCalls, _state->lastResult,
          _state->validationErrors,
          _state->readbackOk ? "ok" : (_state->readbackDone ? "failed" : "missing"));
}

- (double)evaluateNumber:(NSString *)source {
  if (_state->js == nullptr) {
    return NAN;
  }
  JSStringRef script = JSStringCreateWithUTF8CString(source.UTF8String);
  JSValueRef exception = nullptr;
  JSValueRef result = JSEvaluateScript(_state->js, script, nullptr, nullptr, 0, &exception);
  JSStringRelease(script);
  if (exception != nullptr || result == nullptr) {
    return NAN;
  }
  return JSValueToNumber(_state->js, result, nullptr);
}

- (void)runDecodeBenchmark {
  if (_state->device == nullptr) {
    return;
  }
  NSString *tracePath = [[NSBundle mainBundle] pathForResource:@"h2-steady-frame" ofType:@"trace"];
  if (tracePath == nil) {
    LogLine("H2DECODE_ERROR: the steady-frame trace is missing from the app bundle");
    return;
  }

  H2PackedDecoder decoder(_state->instance, _state->device, _state->queue, &_state->handles,
                          H2DecodeLogLine);
  NSError *error = nil;
  if (!decoder.LoadTrace(tracePath, &error)) {
    LogLine("H2DECODE_ERROR: %s", error.localizedDescription.UTF8String ?: "trace load failed");
    return;
  }
  NSString *shaderPath = [[NSBundle mainBundle] pathForResource:@"h2-shaders" ofType:@"json"];
  if (shaderPath == nil || !decoder.LoadShaders(shaderPath, &error)) {
    LogLine("H2DECODE_ERROR: the real shader file did not load: %s",
            error.localizedDescription.UTF8String ?: "missing");
    return;
  }
  LogLine("H2DECODE_TRACE: setupCalls=%u frameCalls=%u expectedFields=%u expectedBytes=%u expectedDataBytes=%u",
          decoder.SetupCalls(), decoder.FrameCalls(), decoder.ExpectedFrameFields(),
          decoder.ExpectedFrameBytes(), decoder.ExpectedFrameDataBytes());

  const BOOL setupOk = decoder.RunSetup(&error);
  const H2DecodeStats &setup = decoder.SetupStats();
  LogLine("H2DECODE_SETUP: ok=%d calls=%llu fields=%llu bytes=%llu decodeMs=%.3f createMs=%.3f totalMs=%.3f compareSkips=%llu uploadCalls=%llu uploadedBytes=%llu skippedOversize=%llu skippedMultisample=%llu",
          setupOk ? 1 : 0, static_cast<unsigned long long>(setup.calls),
          static_cast<unsigned long long>(setup.fields),
          static_cast<unsigned long long>(setup.bytes), decoder.SetupDecodeMilliseconds(),
          decoder.SetupCreateMilliseconds(), decoder.SetupTotalMilliseconds(),
          static_cast<unsigned long long>(setup.samplerCompareSkips),
          static_cast<unsigned long long>(setup.uploadCalls),
          static_cast<unsigned long long>(setup.uploadedBytes),
          static_cast<unsigned long long>(setup.skippedOversizeUploads),
          static_cast<unsigned long long>(setup.skippedMultisampleCopies));
  LogLine("H2DECODE_RESOURCES: handles=%zu native=%zu standIn=%zu buffers=%zu textures=%zu samplers=%zu layouts=%zu pipelineLayouts=%zu shaderModules=%zu renderPipelines=%zu computePipelines=%zu bindGroups=%zu",
          _state->handles.Count(), _state->handles.NativeCount(),
          _state->handles.StandInCount(),
          _state->handles.CountOfKind(H2HandleKind::Buffer),
          _state->handles.CountOfKind(H2HandleKind::Texture),
          _state->handles.CountOfKind(H2HandleKind::Sampler),
          _state->handles.CountOfKind(H2HandleKind::BindGroupLayout),
          _state->handles.CountOfKind(H2HandleKind::PipelineLayout),
          _state->handles.CountOfKind(H2HandleKind::ShaderModule),
          _state->handles.CountOfKind(H2HandleKind::RenderPipeline),
          _state->handles.CountOfKind(H2HandleKind::ComputePipeline),
          _state->handles.CountOfKind(H2HandleKind::BindGroup));

  const uint32_t bufferId = decoder.FirstBufferId();
  if (bufferId != 0) {
    const H2Handle *handle = _state->handles.Find(bufferId);
    NSString *probeScript = [NSString stringWithFormat:@"__h2HandleProbe(%u)", bufferId];
    const double probe = [self evaluateNumber:probeScript];
    const double expected = handle != nullptr ? ProbeValue(*handle) : -1;
    LogLine("H2DECODE_HANDLE: id=%u kind=%s size=%u js=%.0f expected=%.0f ok=%d", bufferId,
            handle != nullptr ? H2HandleKindName(handle->kind) : "missing",
            handle != nullptr ? handle->size : 0, probe, expected,
            probe == expected ? 1 : 0);
    const double invalid = [self evaluateNumber:@"__h2HandleProbe(4000000000)"];
    LogLine("H2DECODE_HANDLE_INVALID: js=%.0f ok=%d", invalid, invalid < 0 ? 1 : 0);
  }

  std::vector<double> cold;
  std::vector<double> warm;
  H2DecodeStats stats;
  decoder.RunFrames(30, 300, 3, &cold, &warm, &stats);

  const uint64_t callsPerFrame =
      warm.empty() ? 0 : static_cast<uint64_t>(stats.calls / warm.size());
  const uint64_t fieldsPerFrame =
      warm.empty() ? 0 : static_cast<uint64_t>(stats.fields / warm.size());
  const uint64_t bytesPerFrame =
      warm.empty() ? 0 : static_cast<uint64_t>(stats.bytes / warm.size());
  const uint64_t recordBytesPerFrame =
      warm.empty() ? 0 : static_cast<uint64_t>(stats.recordBytes / warm.size());
  const uint64_t dataBytesPerFrame =
      warm.empty() ? 0 : static_cast<uint64_t>(stats.dataBytes / warm.size());
  const BOOL dataOk = dataBytesPerFrame == decoder.ExpectedFrameDataBytes();
  const double coldMs = cold.empty() ? 0 : cold[0];
  const double medianMs = Median(warm);
  const double p95Ms = Percentile(warm, 95);
  const double meanMs = Mean(warm);
  const double minMs = warm.empty() ? 0 : *std::min_element(warm.begin(), warm.end());
  const double maxMs = warm.empty() ? 0 : *std::max_element(warm.begin(), warm.end());
  const double callNs = callsPerFrame > 0 ? meanMs * 1.0e6 / static_cast<double>(callsPerFrame) : 0;
  const double coldCallNs =
      decoder.FrameCalls() > 0 ? coldMs * 1.0e6 / decoder.FrameCalls() : 0;
  const double frameCount = static_cast<double>(warm.size());
  auto perFrame = [frameCount](uint64_t value) -> uint64_t {
    return frameCount > 0 ? static_cast<uint64_t>(static_cast<double>(value) / frameCount) : 0;
  };

  H2RecordStats recordStats;
  decoder.RunRecordedFrames(2, 20, &recordStats);
  _state->decodeReadbackBuffer = decoder.ReadbackBuffer();
  _state->decodeReadbackBytes = decoder.ReadbackBytes();
  JSStringRef readbackScript = JSStringCreateWithUTF8CString("__h2AfterDecode()");
  JSEvaluateScript(_state->js, readbackScript, nullptr, nullptr, 0, nullptr);
  JSStringRelease(readbackScript);
  _state->decodeReadbackBuffer = nullptr;
  _state->decodeReadbackBytes = 0;
  const double recordFrames = static_cast<double>(recordStats.frames);
  const double drawsPerFrame = recordFrames > 0 ? recordStats.draws / recordFrames : 0;
  const double dispatchesPerFrame = recordFrames > 0 ? recordStats.dispatches / recordFrames : 0;
  const double recordOnlyMs = std::max(0.0, recordStats.cpuMedianMs - medianMs);
  const BOOL recordOk = recordStats.recordErrors == 0 && recordStats.readbackOk &&
                        drawsPerFrame == 614 && dispatchesPerFrame == 4;

  const BOOL checksOk = stats.word0Errors == 0 && stats.payloadErrors == 0 &&
                        stats.unknownOps == 0 && stats.overflowErrors == 0 &&
                        stats.handleErrors == 0 && stats.createFailures == 0 &&
                        stats.bindGroupFailures == 0 && recordOk && dataOk &&
                        fieldsPerFrame == decoder.ExpectedFrameFields() &&
                        bytesPerFrame == decoder.ExpectedFrameBytes();

  LogLine("H2DECODE_COLD: ms=%.3f callNs=%.1f", coldMs, coldCallNs);
  LogLine("H2DECODE_WARM: frames=%zu medianMs=%.3f p95Ms=%.3f meanMs=%.3f minMs=%.3f maxMs=%.3f callNs=%.1f",
          warm.size(), medianMs, p95Ms, meanMs, minMs, maxMs, callNs);
  LogLine("H2DECODE_RECORD: frames=%.0f drawsPerFrame=%.0f dispatchesPerFrame=%.0f cpuMedianMs=%.3f cpuP95Ms=%.3f cpuMeanMs=%.3f recordOnlyMs=%.3f submitMs=%.3f gpuWaitMs=%.3f recordErrors=%llu skippedUploads=%llu uploadCalls=%llu uploadedBytes=%llu skippedOversize=%llu skippedMultisample=%llu readbackOk=%d readbackBytes=%llu readbackNonZero=%llu",
          recordFrames, drawsPerFrame, dispatchesPerFrame, recordStats.cpuMedianMs,
          recordStats.cpuP95Ms, recordStats.cpuMeanMs, recordOnlyMs, recordStats.submitMedianMs,
          recordStats.gpuWaitMedianMs,
          static_cast<unsigned long long>(recordStats.recordErrors),
          static_cast<unsigned long long>(recordStats.skippedUploads),
          static_cast<unsigned long long>(recordStats.uploadCalls),
          static_cast<unsigned long long>(recordStats.uploadedBytes),
          static_cast<unsigned long long>(recordStats.skippedOversizeUploads),
          static_cast<unsigned long long>(recordStats.skippedMultisampleCopies),
          recordStats.readbackOk ? 1 : 0,
          static_cast<unsigned long long>(recordStats.readbackBytes),
          static_cast<unsigned long long>(recordStats.readbackNonZero));
  LogLine("H2DECODE_RECORD_GPU: supported=%d samples=%llu medianMs=%.3f p95Ms=%.3f minMs=%.3f maxMs=%.3f",
          recordStats.gpuTimingSupported ? 1 : 0,
          static_cast<unsigned long long>(recordStats.gpuSamples),
          recordStats.gpuMedianMs, recordStats.gpuP95Ms, recordStats.gpuMinMs,
          recordStats.gpuMaxMs);
  LogLine("H2DECODE_PHASES: passBeginMs=%.3f bindGroupMs=%.3f uploadMs=%.3f copyMs=%.3f drawMs=%.3f dispatchMs=%.3f",
          recordStats.passBeginMs, recordStats.bindGroupMs, recordStats.uploadMs,
          recordStats.copyMs, recordStats.drawMs, recordStats.dispatchMs);
  LogLine("H2DECODE_CHECK: callsPerFrame=%llu bytesPerFrame=%llu dataBytesPerFrame=%llu recordBytesPerFrame=%llu fieldsPerFrame=%llu word0Errors=%llu payloadErrors=%llu unknownOps=%llu overflowErrors=%llu handleErrors=%llu createFailures=%llu bindGroupFailures=%llu dataOk=%d ok=%d",
          static_cast<unsigned long long>(callsPerFrame),
          static_cast<unsigned long long>(bytesPerFrame),
          static_cast<unsigned long long>(dataBytesPerFrame),
          static_cast<unsigned long long>(recordBytesPerFrame),
          static_cast<unsigned long long>(fieldsPerFrame),
          static_cast<unsigned long long>(stats.word0Errors),
          static_cast<unsigned long long>(stats.payloadErrors),
          static_cast<unsigned long long>(stats.unknownOps),
          static_cast<unsigned long long>(stats.overflowErrors),
          static_cast<unsigned long long>(stats.handleErrors),
          static_cast<unsigned long long>(stats.createFailures),
          static_cast<unsigned long long>(stats.bindGroupFailures), dataOk ? 1 : 0,
          checksOk ? 1 : 0);

  std::string opMix;
  NSMutableDictionary *opJSON = [NSMutableDictionary dictionary];
  for (int op = 0; op < 64; op++) {
    const uint64_t count = perFrame(stats.opCounts[op]);
    if (count == 0) {
      continue;
    }
    if (!opMix.empty()) {
      opMix += " ";
    }
    opMix += std::to_string(op);
    opMix += "=";
    opMix += std::to_string(count);
    opJSON[[NSString stringWithFormat:@"%d", op]] = @(count);
  }
  LogLine("H2DECODE_OPS: %s", opMix.c_str());
  LogLine("H2DECODE_RESOLVE_PER_FRAME: bufferRefs=%llu bufferUnique=%llu bufferWrongKind=%llu bufferNone=%llu textureRefs=%llu textureUnique=%llu textureWrongKind=%llu textureNone=%llu samplerRefs=%llu samplerUnique=%llu samplerWrongKind=%llu samplerNone=%llu pipelineRefs=%llu pipelineUnique=%llu pipelineWrongKind=%llu pipelineNone=%llu bindGroupRefs=%llu bindGroupUnique=%llu bindGroupWrongKind=%llu bindGroupNone=%llu layoutRefs=%llu layoutUnique=%llu layoutWrongKind=%llu layoutNone=%llu entries=%llu layoutEntries=%llu layoutAmbiguous=%llu frameCreates=%llu",
          static_cast<unsigned long long>(perFrame(stats.bufferRefs)),
          static_cast<unsigned long long>(perFrame(stats.bufferUnique)),
          static_cast<unsigned long long>(perFrame(stats.bufferWrongKind)),
          static_cast<unsigned long long>(perFrame(stats.bufferNone)),
          static_cast<unsigned long long>(perFrame(stats.textureRefs)),
          static_cast<unsigned long long>(perFrame(stats.textureUnique)),
          static_cast<unsigned long long>(perFrame(stats.textureWrongKind)),
          static_cast<unsigned long long>(perFrame(stats.textureNone)),
          static_cast<unsigned long long>(perFrame(stats.samplerRefs)),
          static_cast<unsigned long long>(perFrame(stats.samplerUnique)),
          static_cast<unsigned long long>(perFrame(stats.samplerWrongKind)),
          static_cast<unsigned long long>(perFrame(stats.samplerNone)),
          static_cast<unsigned long long>(perFrame(stats.pipelineRefs)),
          static_cast<unsigned long long>(perFrame(stats.pipelineUnique)),
          static_cast<unsigned long long>(perFrame(stats.pipelineWrongKind)),
          static_cast<unsigned long long>(perFrame(stats.pipelineNone)),
          static_cast<unsigned long long>(perFrame(stats.bindGroupRefs)),
          static_cast<unsigned long long>(perFrame(stats.bindGroupUnique)),
          static_cast<unsigned long long>(perFrame(stats.bindGroupWrongKind)),
          static_cast<unsigned long long>(perFrame(stats.bindGroupNone)),
          static_cast<unsigned long long>(perFrame(stats.layoutRefs)),
          static_cast<unsigned long long>(perFrame(stats.layoutUnique)),
          static_cast<unsigned long long>(perFrame(stats.layoutWrongKind)),
          static_cast<unsigned long long>(perFrame(stats.layoutNone)),
          static_cast<unsigned long long>(perFrame(stats.bindGroupEntries)),
          static_cast<unsigned long long>(perFrame(stats.bindGroupLayoutEntries)),
          static_cast<unsigned long long>(perFrame(stats.bindGroupLayoutAmbiguous)),
          static_cast<unsigned long long>(perFrame(stats.frameCreates)));
  LogLine("H2DECODE_CREATE: bgls=%llu pls=%llu computePipelines=%llu renderPipelines=%llu renderStandIns=%llu renderFailures=%llu shaderModules=%llu setupBindGroups=%llu generatedLayouts=%llu compareSkips=%llu frameBindGroups=%llu frameGeneratedLayouts=%llu frameBindGroupFailures=%llu totalBgls=%zu",
          static_cast<unsigned long long>(setup.nativeBindGroupLayouts),
          static_cast<unsigned long long>(setup.nativePipelineLayouts),
          static_cast<unsigned long long>(setup.nativeComputePipelines),
          static_cast<unsigned long long>(setup.nativeRenderPipelines),
          static_cast<unsigned long long>(setup.renderPipelineStandIns),
          static_cast<unsigned long long>(setup.renderPipelineFailures),
          static_cast<unsigned long long>(setup.shaderModulesLoaded),
          static_cast<unsigned long long>(setup.nativeBindGroups),
          static_cast<unsigned long long>(setup.generatedLayouts),
          static_cast<unsigned long long>(setup.samplerCompareSkips),
          static_cast<unsigned long long>(perFrame(stats.nativeBindGroups)),
          static_cast<unsigned long long>(perFrame(stats.generatedLayouts)),
          static_cast<unsigned long long>(perFrame(stats.bindGroupFailures)),
          _state->handles.CountOfKind(H2HandleKind::BindGroupLayout));
  LogLine("H2DECODE_SUMMARY: ok=%d coldMs=%.3f warmMedianMs=%.3f warmCallNs=%.1f setupCalls=%u frameCalls=%u",
          checksOk && setupOk ? 1 : 0, coldMs, medianMs, callNs, decoder.SetupCalls(),
          decoder.FrameCalls());

  NSDictionary *json = @{
    @"trace" : @{
      @"setupCalls" : @(decoder.SetupCalls()),
      @"frameCalls" : @(decoder.FrameCalls()),
      @"expectedFields" : @(decoder.ExpectedFrameFields()),
      @"expectedBytes" : @(decoder.ExpectedFrameBytes())
    },
    @"setup" : @{
      @"ok" : @(setupOk),
      @"calls" : @(setup.calls),
      @"fields" : @(setup.fields),
      @"bytes" : @(setup.bytes),
      @"decodeMs" : @(decoder.SetupDecodeMilliseconds()),
      @"createMs" : @(decoder.SetupCreateMilliseconds()),
      @"totalMs" : @(decoder.SetupTotalMilliseconds()),
      @"compareSkips" : @(setup.samplerCompareSkips)
    },
    @"cold" : @{@"ms" : @(coldMs), @"callNs" : @(coldCallNs)},
    @"opsPerFrame" : opJSON,
    @"warm" : @{
      @"frames" : @(warm.size()),
      @"medianMs" : @(medianMs),
      @"p95Ms" : @(p95Ms),
      @"meanMs" : @(meanMs),
      @"minMs" : @(minMs),
      @"maxMs" : @(maxMs),
      @"callNs" : @(callNs)
    },
    @"checks" : @{
      @"callsPerFrame" : @(callsPerFrame),
      @"fieldsPerFrame" : @(fieldsPerFrame),
      @"bytesPerFrame" : @(bytesPerFrame),
      @"dataBytesPerFrame" : @(dataBytesPerFrame),
      @"dataOk" : @(dataOk),
      @"recordBytesPerFrame" : @(recordBytesPerFrame),
      @"word0Errors" : @(stats.word0Errors),
      @"payloadErrors" : @(stats.payloadErrors),
      @"unknownOps" : @(stats.unknownOps),
      @"overflowErrors" : @(stats.overflowErrors),
      @"handleErrors" : @(stats.handleErrors),
      @"createFailures" : @(stats.createFailures),
      @"bindGroupFailures" : @(stats.bindGroupFailures),
      @"ok" : @(checksOk)
    },
    @"resolve" : @{
      @"unit" : @"per-frame",
      @"bufferRefs" : @(perFrame(stats.bufferRefs)),
      @"bufferUnique" : @(perFrame(stats.bufferUnique)),
      @"bufferWrongKind" : @(perFrame(stats.bufferWrongKind)),
      @"bufferNone" : @(perFrame(stats.bufferNone)),
      @"textureRefs" : @(perFrame(stats.textureRefs)),
      @"textureUnique" : @(perFrame(stats.textureUnique)),
      @"textureWrongKind" : @(perFrame(stats.textureWrongKind)),
      @"textureNone" : @(perFrame(stats.textureNone)),
      @"samplerRefs" : @(perFrame(stats.samplerRefs)),
      @"samplerUnique" : @(perFrame(stats.samplerUnique)),
      @"samplerWrongKind" : @(perFrame(stats.samplerWrongKind)),
      @"samplerNone" : @(perFrame(stats.samplerNone)),
      @"pipelineRefs" : @(perFrame(stats.pipelineRefs)),
      @"pipelineUnique" : @(perFrame(stats.pipelineUnique)),
      @"pipelineWrongKind" : @(perFrame(stats.pipelineWrongKind)),
      @"pipelineNone" : @(perFrame(stats.pipelineNone)),
      @"bindGroupRefs" : @(perFrame(stats.bindGroupRefs)),
      @"bindGroupUnique" : @(perFrame(stats.bindGroupUnique)),
      @"bindGroupWrongKind" : @(perFrame(stats.bindGroupWrongKind)),
      @"bindGroupNone" : @(perFrame(stats.bindGroupNone)),
      @"layoutRefs" : @(perFrame(stats.layoutRefs)),
      @"layoutUnique" : @(perFrame(stats.layoutUnique)),
      @"layoutWrongKind" : @(perFrame(stats.layoutWrongKind)),
      @"layoutNone" : @(perFrame(stats.layoutNone)),
      @"bindGroupEntries" : @(perFrame(stats.bindGroupEntries)),
      @"layoutEntries" : @(perFrame(stats.bindGroupLayoutEntries)),
      @"layoutAmbiguous" : @(perFrame(stats.bindGroupLayoutAmbiguous)),
      @"frameCreates" : @(perFrame(stats.frameCreates))
    },
    @"create" : @{
      @"nativeBindGroupLayouts" : @(setup.nativeBindGroupLayouts),
      @"nativePipelineLayouts" : @(setup.nativePipelineLayouts),
      @"nativeComputePipelines" : @(setup.nativeComputePipelines),
      @"nativeRenderPipelines" : @(setup.nativeRenderPipelines),
      @"renderPipelineStandIns" : @(setup.renderPipelineStandIns),
      @"renderPipelineFailures" : @(setup.renderPipelineFailures),
      @"shaderModulesLoaded" : @(setup.shaderModulesLoaded),
      @"setupBindGroups" : @(setup.nativeBindGroups),
      @"generatedLayouts" : @(setup.generatedLayouts),
      @"compareSkips" : @(setup.samplerCompareSkips),
      @"frameBindGroups" : @(perFrame(stats.nativeBindGroups)),
      @"frameGeneratedLayouts" : @(perFrame(stats.generatedLayouts)),
      @"frameBindGroupFailures" : @(perFrame(stats.bindGroupFailures))
    },
    @"record" : @{
      @"frames" : @(recordStats.frames),
      @"drawsPerFrame" : @(drawsPerFrame),
      @"dispatchesPerFrame" : @(dispatchesPerFrame),
      @"cpuMedianMs" : @(recordStats.cpuMedianMs),
      @"cpuP95Ms" : @(recordStats.cpuP95Ms),
      @"cpuMeanMs" : @(recordStats.cpuMeanMs),
      @"passBeginMs" : @(recordStats.passBeginMs),
      @"bindGroupMs" : @(recordStats.bindGroupMs),
      @"uploadMs" : @(recordStats.uploadMs),
      @"copyMs" : @(recordStats.copyMs),
      @"drawMs" : @(recordStats.drawMs),
      @"dispatchMs" : @(recordStats.dispatchMs),
      @"recordOnlyMs" : @(recordOnlyMs),
      @"submitMedianMs" : @(recordStats.submitMedianMs),
      @"gpuWaitMedianMs" : @(recordStats.gpuWaitMedianMs),
      @"gpuTimingSupported" : @(recordStats.gpuTimingSupported),
      @"gpuSamples" : @(recordStats.gpuSamples),
      @"gpuMedianMs" : @(recordStats.gpuMedianMs),
      @"gpuP95Ms" : @(recordStats.gpuP95Ms),
      @"gpuMinMs" : @(recordStats.gpuMinMs),
      @"gpuMaxMs" : @(recordStats.gpuMaxMs),
      @"recordErrors" : @(recordStats.recordErrors),
      @"skippedUploads" : @(recordStats.skippedUploads),
      @"uploadCalls" : @(recordStats.uploadCalls),
      @"uploadedBytes" : @(recordStats.uploadedBytes),
      @"skippedOversizeUploads" : @(recordStats.skippedOversizeUploads),
      @"skippedMultisampleCopies" : @(recordStats.skippedMultisampleCopies),
      @"readbackOk" : @(recordStats.readbackOk),
      @"readbackBytes" : @(recordStats.readbackBytes),
      @"readbackNonZero" : @(recordStats.readbackNonZero),
      @"readbackChecksum" : @(recordStats.readbackChecksum)
    },
    @"resources" : @{
      @"handles" : @(_state->handles.Count()),
      @"native" : @(_state->handles.NativeCount()),
      @"standIn" : @(_state->handles.StandInCount()),
      @"buffers" : @(_state->handles.CountOfKind(H2HandleKind::Buffer)),
      @"textures" : @(_state->handles.CountOfKind(H2HandleKind::Texture)),
      @"samplers" : @(_state->handles.CountOfKind(H2HandleKind::Sampler)),
      @"layouts" : @(_state->handles.CountOfKind(H2HandleKind::BindGroupLayout)),
      @"pipelineLayouts" : @(_state->handles.CountOfKind(H2HandleKind::PipelineLayout)),
      @"shaderModules" : @(_state->handles.CountOfKind(H2HandleKind::ShaderModule)),
      @"renderPipelines" : @(_state->handles.CountOfKind(H2HandleKind::RenderPipeline)),
      @"computePipelines" : @(_state->handles.CountOfKind(H2HandleKind::ComputePipeline)),
      @"bindGroups" : @(_state->handles.CountOfKind(H2HandleKind::BindGroup))
    }
  };
  NSData *jsonData = [NSJSONSerialization dataWithJSONObject:json
                                                     options:NSJSONWritingPrettyPrinted
                                                       error:nil];
  NSString *jsonPath = [DocumentsDirectory() stringByAppendingPathComponent:@"h2-decode.json"];
  [jsonData writeToFile:jsonPath atomically:YES];
  LogLine("H2DECODEFILE: %s", jsonPath.UTF8String);
}

- (void)stop {
  if (_state == nullptr) {
    return;
  }
  if (_state->js != nullptr) {
    gRendererState = nullptr;
    _state->drawFunction = nullptr;
    _state->js = nullptr;
  }
  _context = nil;
  _state->handles.ReleaseAll();
  if (_state->readbackBuffer) { wgpuBufferRelease(_state->readbackBuffer); _state->readbackBuffer = nullptr; }
  if (_state->uniformBuffer) { wgpuBufferRelease(_state->uniformBuffer); _state->uniformBuffer = nullptr; }
  if (_state->vertexBuffer) { wgpuBufferRelease(_state->vertexBuffer); _state->vertexBuffer = nullptr; }
  if (_state->bindGroup) { wgpuBindGroupRelease(_state->bindGroup); _state->bindGroup = nullptr; }
  if (_state->pipeline) { wgpuRenderPipelineRelease(_state->pipeline); _state->pipeline = nullptr; }
  if (_state->pipelineLayout) { wgpuPipelineLayoutRelease(_state->pipelineLayout); _state->pipelineLayout = nullptr; }
  if (_state->bindGroupLayout) { wgpuBindGroupLayoutRelease(_state->bindGroupLayout); _state->bindGroupLayout = nullptr; }
  if (_state->shader) { wgpuShaderModuleRelease(_state->shader); _state->shader = nullptr; }
  if (_state->queue) { wgpuQueueRelease(_state->queue); _state->queue = nullptr; }
  if (_state->device) { wgpuDeviceRelease(_state->device); _state->device = nullptr; }
  if (_state->adapter) { wgpuAdapterRelease(_state->adapter); _state->adapter = nullptr; }
  if (_state->surface) { wgpuSurfaceRelease(_state->surface); _state->surface = nullptr; }
  if (_state->instance) { wgpuInstanceRelease(_state->instance); _state->instance = nullptr; }
}

- (void)fail:(NSError **)error code:(NSInteger)code format:(NSString *)format, ... {
  va_list arguments;
  va_start(arguments, format);
  NSString *message = [[NSString alloc] initWithFormat:format arguments:arguments];
  va_end(arguments);
  NSError *failure = [NSError errorWithDomain:@"H2DawnSpike"
                                          code:code
                                      userInfo:@{NSLocalizedDescriptionKey: message}];
  LogLine("H2SPIKE_SETUP_ERROR: code=%ld message=%s", (long)code, message.UTF8String);
  if (error != nullptr) {
    *error = failure;
  }
  [self stop];
}

- (NSInteger)drawnFrames {
  return _state->drawnFrames;
}

- (NSInteger)javaScriptCalls {
  return _state->javaScriptCalls;
}

@end
