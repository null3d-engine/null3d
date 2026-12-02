#include <jni.h>
#include <android/log.h>
#include <android/native_window.h>
#include <android/native_window_jni.h>

#include <webgpu/webgpu.h>
#include <JavaScriptCore/JavaScript.h>

#include <atomic>
#include <cmath>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <unistd.h>

namespace {

constexpr const char *kTag = "H2DAWN";
constexpr int kReadbackFrame = 10;
constexpr uint32_t kUniformBytes = 16;

const char *const kWGSL = R"WGSL(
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

struct RendererState {
  WGPUInstance instance = nullptr;
  WGPUAdapter adapter = nullptr;
  WGPUDevice device = nullptr;
  WGPUQueue queue = nullptr;
  WGPUSurface surface = nullptr;
  WGPURenderPipeline pipeline = nullptr;
  WGPUBindGroup bindGroup = nullptr;
  WGPUBuffer vertexBuffer = nullptr;
  WGPUBuffer uniformBuffer = nullptr;
  WGPUBuffer readbackBuffer = nullptr;
  WGPUTextureFormat format = WGPUTextureFormat_Undefined;
  uint32_t width = 0;
  uint32_t height = 0;
  uint32_t rowBytes = 0;
  size_t readbackSize = 0;
  bool canCopySrc = false;

  ANativeWindow *window = nullptr;
  std::string evidenceDirectory;
  FILE *evidenceFile = nullptr;
  std::mutex logMutex;

  std::atomic<bool> running{false};
  std::thread thread;
  std::atomic<int> validationErrors{0};

  int drawnFrames = 0;
  int presentFailures = 0;
  int jsCalls = 0;
  bool readbackDone = false;
  bool readbackOk = false;

  JSGlobalContextRef js = nullptr;

  std::atomic<bool> adapterDone{false};
  std::atomic<bool> deviceDone{false};
  std::atomic<bool> mapDone{false};
  std::atomic<WGPURequestAdapterStatus> adapterStatus{WGPURequestAdapterStatus_Error};
  std::atomic<WGPURequestDeviceStatus> deviceStatus{WGPURequestDeviceStatus_Error};
  std::atomic<WGPUMapAsyncStatus> mapStatus{WGPUMapAsyncStatus_Error};
  char adapterMessage[1024] = {};
  char deviceMessage[1024] = {};
  char mapMessage[1024] = {};
};

RendererState *gState = nullptr;

std::string StringView(WGPUStringView view) {
  if (view.data == nullptr) {
    return std::string();
  }
  const size_t length = view.length == WGPU_STRLEN ? strlen(view.data) : view.length;
  return std::string(view.data, length);
}

WGPUStringView View(const char *text) {
  return WGPUStringView{text, strlen(text)};
}

void LogLine(RendererState *state, const char *format, ...) {
  char buffer[4096];
  va_list arguments;
  va_start(arguments, format);
  vsnprintf(buffer, sizeof(buffer), format, arguments);
  va_end(arguments);

  __android_log_print(ANDROID_LOG_INFO, kTag, "%s", buffer);

  if (state == nullptr) {
    return;
  }
  std::lock_guard<std::mutex> lock(state->logMutex);
  if (state->evidenceFile != nullptr) {
    fprintf(state->evidenceFile, "%s\n", buffer);
    fflush(state->evidenceFile);
  }
}

void UncapturedErrorCallback(WGPUDevice const *device,
                             WGPUErrorType type,
                             WGPUStringView message,
                             void *userdata1,
                             void *userdata2) {
  auto *state = static_cast<RendererState *>(userdata1);
  if (state == nullptr) {
    return;
  }
  state->validationErrors.fetch_add(1);
  LogLine(state, "H2DAWN_ERROR: type=%u message=%s", static_cast<unsigned>(type),
          StringView(message).c_str());
}

void DeviceLostCallback(WGPUDevice const *device,
                        WGPUDeviceLostReason reason,
                        WGPUStringView message,
                        void *userdata1,
                        void *userdata2) {
  auto *state = static_cast<RendererState *>(userdata1);
  LogLine(state, "H2DAWN_DEVICE_LOST: reason=%u message=%s", static_cast<unsigned>(reason),
          StringView(message).c_str());
}

void RequestAdapterCallback(WGPURequestAdapterStatus status,
                            WGPUAdapter adapter,
                            WGPUStringView message,
                            void *userdata1,
                            void *userdata2) {
  auto *state = static_cast<RendererState *>(userdata1);
  if (state == nullptr) {
    return;
  }
  const std::string text = StringView(message);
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
  if (state == nullptr) {
    return;
  }
  const std::string text = StringView(message);
  snprintf(state->deviceMessage, sizeof(state->deviceMessage), "%s", text.c_str());
  state->deviceStatus.store(status);
  if (status == WGPURequestDeviceStatus_Success) {
    state->device = device;
  }
  state->deviceDone.store(true);
}

void MapCallback(WGPUMapAsyncStatus status,
                 WGPUStringView message,
                 void *userdata1,
                 void *userdata2) {
  auto *state = static_cast<RendererState *>(userdata1);
  if (state == nullptr) {
    return;
  }
  const std::string text = StringView(message);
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

bool WritePPM(const uint8_t *pixels, uint32_t width, uint32_t height, uint32_t rowBytes,
              bool bgra, const std::string &path) {
  FILE *file = fopen(path.c_str(), "wb");
  if (file == nullptr) {
    return false;
  }
  fprintf(file, "P6\n%u %u\n255\n", width, height);
  for (uint32_t y = 0; y < height; ++y) {
    const uint8_t *row = pixels + static_cast<size_t>(y) * rowBytes;
    for (uint32_t x = 0; x < width; ++x) {
      const uint8_t *pixel = row + static_cast<size_t>(x) * 4;
      uint8_t rgb[3] = {bgra ? pixel[2] : pixel[0], pixel[1], bgra ? pixel[0] : pixel[2]};
      fwrite(rgb, 1, 3, file);
    }
  }
  fclose(file);
  return true;
}

bool IsBGRA(WGPUTextureFormat format) {
  return format == WGPUTextureFormat_BGRA8Unorm ||
         format == WGPUTextureFormat_BGRA8UnormSrgb;
}

void ReadBack(RendererState *state) {
  if (!state->canCopySrc || state->readbackBuffer == nullptr) {
    state->readbackDone = true;
    LogLine(state, "H2DAWN_READBACK: skipped reason=surface-copy-unsupported");
    return;
  }

  WGPUBufferMapCallbackInfo callback = {};
  callback.mode = WGPUCallbackMode_AllowSpontaneous;
  callback.callback = MapCallback;
  callback.userdata1 = state;
  state->mapDone.store(false);
  wgpuBufferMapAsync(state->readbackBuffer, WGPUMapMode_Read, 0, state->readbackSize, callback);

  if (!PumpUntil(state, state->mapDone, 5000)) {
    LogLine(state, "H2DAWN_READBACK: failed reason=timeout");
    state->readbackDone = true;
    return;
  }
  if (state->mapStatus.load() != WGPUMapAsyncStatus_Success) {
    LogLine(state, "H2DAWN_READBACK: failed status=%u message=%s",
            static_cast<unsigned>(state->mapStatus.load()), state->mapMessage);
    state->readbackDone = true;
    return;
  }

  const uint8_t *pixels = static_cast<const uint8_t *>(
      wgpuBufferGetConstMappedRange(state->readbackBuffer, 0, state->readbackSize));
  if (pixels == nullptr) {
    LogLine(state, "H2DAWN_READBACK: failed reason=no-mapped-range");
    wgpuBufferUnmap(state->readbackBuffer);
    state->readbackDone = true;
    return;
  }

  const bool bgra = IsBGRA(state->format);
  uint64_t orange = 0;
  uint64_t cyan = 0;
  uint64_t nonClear = 0;
  uint64_t checksum = 1469598103934665603ull;
  for (uint32_t y = 0; y < state->height; ++y) {
    const uint8_t *row = pixels + static_cast<size_t>(y) * state->rowBytes;
    for (uint32_t x = 0; x < state->width; ++x) {
      const uint8_t *pixel = row + static_cast<size_t>(x) * 4;
      const uint8_t red = bgra ? pixel[2] : pixel[0];
      const uint8_t green = pixel[1];
      const uint8_t blue = bgra ? pixel[0] : pixel[2];
      if (red >= 200 && green >= 90 && blue <= 90) {
        orange++;
      }
      if (blue >= 200 && green >= 140 && red <= 90) {
        cyan++;
      }
      if (static_cast<int>(red) + green + blue > 120) {
        nonClear++;
      }
      for (int channel = 0; channel < 3; ++channel) {
        const uint8_t value = channel == 0 ? red : (channel == 1 ? green : blue);
        checksum ^= value;
        checksum *= 1099511628211ull;
      }
    }
  }

  const std::string path = state->evidenceDirectory + "/readback.ppm";
  const bool wrotePPM = WritePPM(pixels, state->width, state->height, state->rowBytes, bgra, path);
  wgpuBufferUnmap(state->readbackBuffer);

  state->readbackOk = orange > 1000 && cyan > 1000;
  state->readbackDone = true;
  LogLine(state,
          "H2DAWN_READBACK: width=%u height=%u format=%u orange=%llu cyan=%llu nonClear=%llu "
          "checksum=%llu ppm=%s ok=%d",
          state->width, state->height, static_cast<unsigned>(state->format),
          static_cast<unsigned long long>(orange), static_cast<unsigned long long>(cyan),
          static_cast<unsigned long long>(nonClear),
          static_cast<unsigned long long>(checksum), wrotePPM ? "written" : "failed",
          state->readbackOk ? 1 : 0);
}

double DrawFrame(double angle, double frameIndex) {
  RendererState *state = gState;
  if (state == nullptr || state->device == nullptr || state->surface == nullptr) {
    return -1;
  }

  WGPUSurfaceTexture surfaceTexture = {};
  wgpuSurfaceGetCurrentTexture(state->surface, &surfaceTexture);
  if (surfaceTexture.status != WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal &&
      surfaceTexture.status != WGPUSurfaceGetCurrentTextureStatus_SuccessSuboptimal) {
    LogLine(state, "H2DAWN_FRAME_ERROR: status=%u", static_cast<unsigned>(surfaceTexture.status));
    if (surfaceTexture.texture != nullptr) {
      wgpuTextureRelease(surfaceTexture.texture);
    }
    return -1;
  }

  WGPUTexture texture = surfaceTexture.texture;
  WGPUTextureView view = wgpuTextureCreateView(texture, nullptr);
  if (view == nullptr) {
    LogLine(state, "H2DAWN_FRAME_ERROR: no texture view");
    wgpuTextureRelease(texture);
    return -1;
  }

  struct Uniforms {
    float angle;
    float pad0;
    float pad1;
    float pad2;
  } uniforms = {static_cast<float>(angle), 0, 0, 0};
  wgpuQueueWriteBuffer(state->queue, state->uniformBuffer, 0, &uniforms, sizeof(uniforms));

  const bool copyThisFrame = state->canCopySrc && state->readbackBuffer != nullptr &&
                             !state->readbackDone &&
                             static_cast<int>(frameIndex) == kReadbackFrame;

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
  const WGPUStatus presentStatus = wgpuSurfacePresent(state->surface);

  wgpuCommandBufferRelease(commandBuffer);
  wgpuCommandEncoderRelease(encoder);
  wgpuTextureViewRelease(view);
  wgpuTextureRelease(texture);

  if (presentStatus != WGPUStatus_Success) {
    state->presentFailures++;
    if (state->presentFailures <= 3 || state->presentFailures % 60 == 0) {
      LogLine(state, "H2DAWN_FRAME_ERROR: present status=%u count=%d",
              static_cast<unsigned>(presentStatus), state->presentFailures);
    }
  }

  if (copyThisFrame) {
    ReadBack(state);
  }

  wgpuInstanceProcessEvents(state->instance);
  state->drawnFrames++;
  return presentStatus == WGPUStatus_Success ? 3 : -1;
}

JSValueRef DrawCallback(JSContextRef context,
                        JSObjectRef function,
                        JSObjectRef thisObject,
                        size_t argumentCount,
                        const JSValueRef arguments[],
                        JSValueRef *exception) {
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
  return JSValueMakeNumber(context, DrawFrame(angle, frameIndex));
}

JSValueRef HostLog(JSContextRef context,
                   JSObjectRef function,
                   JSObjectRef thisObject,
                   size_t argumentCount,
                   const JSValueRef arguments[],
                   JSValueRef *exception) {
  std::string line;
  for (size_t index = 0; index < argumentCount; ++index) {
    if (index > 0) {
      line += ' ';
    }
    JSStringRef string = JSValueToStringCopy(context, arguments[index], nullptr);
    if (string != nullptr) {
      const size_t maxSize = JSStringGetMaximumUTF8CStringSize(string);
      std::string text(maxSize, '\0');
      const size_t written = JSStringGetUTF8CString(string, text.data(), maxSize);
      if (written > 0) {
        text.resize(written - 1);
      } else {
        text.clear();
      }
      JSStringRelease(string);
      line += text;
    }
  }
  LogLine(gState, "H2DAWN_JS: %s", line.c_str());
  return JSValueMakeUndefined(context);
}

void DefineFunction(JSContextRef context, JSObjectRef target, const char *name,
                    JSObjectCallAsFunctionCallback callback) {
  JSStringRef property = JSStringCreateWithUTF8CString(name);
  JSObjectRef function = JSObjectMakeFunctionWithCallback(context, property, callback);
  JSObjectSetProperty(context, target, property, function, kJSPropertyAttributeNone, nullptr);
  JSStringRelease(property);
}

bool SetupEngine(RendererState *state) {
  if (state->width == 0 || state->height == 0) {
    LogLine(state, "H2DAWN_ERROR: the surface has no size");
    return false;
  }

  WGPUInstanceDescriptor instanceDescriptor = {};
  state->instance = wgpuCreateInstance(&instanceDescriptor);
  if (state->instance == nullptr) {
    LogLine(state, "H2DAWN_ERROR: wgpuCreateInstance returned null");
    return false;
  }

  WGPUSurfaceSourceAndroidNativeWindow androidWindow = {};
  androidWindow.chain.sType = WGPUSType_SurfaceSourceAndroidNativeWindow;
  androidWindow.window = state->window;

  WGPUSurfaceDescriptor surfaceDescriptor = {};
  surfaceDescriptor.nextInChain = &androidWindow.chain;
  state->surface = wgpuInstanceCreateSurface(state->instance, &surfaceDescriptor);
  if (state->surface == nullptr) {
    LogLine(state, "H2DAWN_ERROR: wgpuInstanceCreateSurface returned null");
    return false;
  }

  WGPURequestAdapterOptions adapterOptions = {};
  adapterOptions.featureLevel = WGPUFeatureLevel_Core;
  adapterOptions.powerPreference = WGPUPowerPreference_HighPerformance;
  adapterOptions.backendType = WGPUBackendType_Vulkan;
  adapterOptions.compatibleSurface = state->surface;

  WGPURequestAdapterCallbackInfo adapterCallback = {};
  adapterCallback.mode = WGPUCallbackMode_AllowSpontaneous;
  adapterCallback.callback = RequestAdapterCallback;
  adapterCallback.userdata1 = state;
  wgpuInstanceRequestAdapter(state->instance, &adapterOptions, adapterCallback);
  if (!PumpUntil(state, state->adapterDone, 5000) ||
      state->adapterStatus.load() != WGPURequestAdapterStatus_Success) {
    LogLine(state, "H2DAWN_ERROR: adapter request failed status=%u message=%s",
            static_cast<unsigned>(state->adapterStatus.load()), state->adapterMessage);
    return false;
  }

  WGPUAdapterInfo info = {};
  if (wgpuAdapterGetInfo(state->adapter, &info) == WGPUStatus_Success) {
    LogLine(state, "H2DAWN_ADAPTER: backend=%u type=%u vendor=0x%04x device=0x%04x name=%s",
            static_cast<unsigned>(info.backendType), static_cast<unsigned>(info.adapterType),
            info.vendorID, info.deviceID, StringView(info.description).c_str());
    LogLine(state, "H2DAWN_ADAPTER_STRINGS: vendor=%s architecture=%s device=%s",
            StringView(info.vendor).c_str(), StringView(info.architecture).c_str(),
            StringView(info.device).c_str());
    const bool isVulkan = info.backendType == WGPUBackendType_Vulkan;
    wgpuAdapterInfoFreeMembers(info);
    if (!isVulkan) {
      LogLine(state, "H2DAWN_ERROR: the adapter is not Vulkan");
      return false;
    }
  } else {
    LogLine(state, "H2DAWN_ERROR: wgpuAdapterGetInfo failed");
    return false;
  }

  WGPUUncapturedErrorCallbackInfo errorCallback = {};
  errorCallback.callback = UncapturedErrorCallback;
  errorCallback.userdata1 = state;

  WGPUDeviceLostCallbackInfo lostCallback = {};
  lostCallback.mode = WGPUCallbackMode_AllowSpontaneous;
  lostCallback.callback = DeviceLostCallback;
  lostCallback.userdata1 = state;

  WGPUDeviceDescriptor deviceDescriptor = {};
  deviceDescriptor.uncapturedErrorCallbackInfo = errorCallback;
  deviceDescriptor.deviceLostCallbackInfo = lostCallback;

  WGPURequestDeviceCallbackInfo deviceCallback = {};
  deviceCallback.mode = WGPUCallbackMode_AllowSpontaneous;
  deviceCallback.callback = RequestDeviceCallback;
  deviceCallback.userdata1 = state;
  wgpuAdapterRequestDevice(state->adapter, &deviceDescriptor, deviceCallback);
  if (!PumpUntil(state, state->deviceDone, 5000) ||
      state->deviceStatus.load() != WGPURequestDeviceStatus_Success) {
    LogLine(state, "H2DAWN_ERROR: device request failed status=%u message=%s",
            static_cast<unsigned>(state->deviceStatus.load()), state->deviceMessage);
    return false;
  }
  state->queue = wgpuDeviceGetQueue(state->device);

  WGPUSurfaceCapabilities capabilities = {};
  const WGPUStatus capabilityStatus =
      wgpuSurfaceGetCapabilities(state->surface, state->adapter, &capabilities);
  if (capabilityStatus != WGPUStatus_Success) {
    LogLine(state, "H2DAWN_ERROR: surface capabilities failed status=%u",
            static_cast<unsigned>(capabilityStatus));
    return false;
  }

  bool hasBGRA = false;
  bool hasRGBA = false;
  for (size_t index = 0; index < capabilities.formatCount; ++index) {
    if (capabilities.formats[index] == WGPUTextureFormat_BGRA8Unorm) {
      hasBGRA = true;
    }
    if (capabilities.formats[index] == WGPUTextureFormat_RGBA8Unorm) {
      hasRGBA = true;
    }
  }

  if (hasBGRA) {
    state->format = WGPUTextureFormat_BGRA8Unorm;
  } else if (hasRGBA) {
    state->format = WGPUTextureFormat_RGBA8Unorm;
  } else {
    LogLine(state, "H2DAWN_ERROR: the surface offers neither BGRA8Unorm nor RGBA8Unorm");
    wgpuSurfaceCapabilitiesFreeMembers(capabilities);
    return false;
  }

  state->canCopySrc = (capabilities.usages & WGPUTextureUsage_CopySrc) != 0;
  LogLine(state,
          "H2DAWN_SURFACE: formats=%zu presentModes=%zu alphaModes=%zu usages=0x%llx "
          "format=%u copySrc=%d",
          capabilities.formatCount, capabilities.presentModeCount, capabilities.alphaModeCount,
          static_cast<unsigned long long>(capabilities.usages),
          static_cast<unsigned>(state->format), state->canCopySrc ? 1 : 0);
  for (size_t index = 0; index < capabilities.alphaModeCount; ++index) {
    LogLine(state, "H2DAWN_SURFACE_ALPHA: index=%zu mode=%u", index,
            static_cast<unsigned>(capabilities.alphaModes[index]));
  }
  for (size_t index = 0; index < capabilities.presentModeCount; ++index) {
    LogLine(state, "H2DAWN_SURFACE_PRESENT: index=%zu mode=%u", index,
            static_cast<unsigned>(capabilities.presentModes[index]));
  }

  WGPUCompositeAlphaMode alphaMode = WGPUCompositeAlphaMode_Auto;
  bool hasOpaque = false;
  for (size_t index = 0; index < capabilities.alphaModeCount; ++index) {
    if (capabilities.alphaModes[index] == WGPUCompositeAlphaMode_Opaque) {
      hasOpaque = true;
    }
  }
  if (hasOpaque) {
    alphaMode = WGPUCompositeAlphaMode_Opaque;
  } else if (capabilities.alphaModeCount > 0) {
    alphaMode = capabilities.alphaModes[0];
  }
  wgpuSurfaceCapabilitiesFreeMembers(capabilities);

  WGPUSurfaceConfiguration configuration = {};
  configuration.device = state->device;
  configuration.format = state->format;
  configuration.usage = WGPUTextureUsage_RenderAttachment;
  if (state->canCopySrc) {
    configuration.usage |= WGPUTextureUsage_CopySrc;
  }
  configuration.width = state->width;
  configuration.height = state->height;
  configuration.alphaMode = alphaMode;
  configuration.presentMode = WGPUPresentMode_Fifo;
  wgpuSurfaceConfigure(state->surface, &configuration);
  LogLine(state, "H2DAWN_SURFACE_CONFIG: alphaMode=%u presentMode=%u",
          static_cast<unsigned>(alphaMode), static_cast<unsigned>(WGPUPresentMode_Fifo));

  WGPUShaderSourceWGSL wgsl = {};
  wgsl.chain.sType = WGPUSType_ShaderSourceWGSL;
  wgsl.code = View(kWGSL);
  WGPUShaderModuleDescriptor shaderDescriptor = {};
  shaderDescriptor.nextInChain = &wgsl.chain;
  WGPUShaderModule shader = wgpuDeviceCreateShaderModule(state->device, &shaderDescriptor);
  if (shader == nullptr) {
    LogLine(state, "H2DAWN_ERROR: wgpuDeviceCreateShaderModule returned null");
    return false;
  }

  WGPUBindGroupLayoutEntry layoutEntry = {};
  layoutEntry.binding = 0;
  layoutEntry.visibility = WGPUShaderStage_Vertex;
  layoutEntry.buffer.type = WGPUBufferBindingType_Uniform;
  layoutEntry.buffer.hasDynamicOffset = false;
  layoutEntry.buffer.minBindingSize = kUniformBytes;

  WGPUBindGroupLayoutDescriptor layoutDescriptor = {};
  layoutDescriptor.entryCount = 1;
  layoutDescriptor.entries = &layoutEntry;
  WGPUBindGroupLayout bindGroupLayout =
      wgpuDeviceCreateBindGroupLayout(state->device, &layoutDescriptor);

  WGPUPipelineLayoutDescriptor pipelineLayoutDescriptor = {};
  pipelineLayoutDescriptor.bindGroupLayoutCount = 1;
  pipelineLayoutDescriptor.bindGroupLayouts = &bindGroupLayout;
  WGPUPipelineLayout pipelineLayout =
      wgpuDeviceCreatePipelineLayout(state->device, &pipelineLayoutDescriptor);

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
  vertexState.module = shader;
  vertexState.entryPoint = View("vs_main");
  vertexState.bufferCount = 1;
  vertexState.buffers = &vertexLayout;

  WGPUColorTargetState target = {};
  target.format = state->format;
  target.writeMask = WGPUColorWriteMask_All;

  WGPUFragmentState fragmentState = {};
  fragmentState.module = shader;
  fragmentState.entryPoint = View("fs_main");
  fragmentState.targetCount = 1;
  fragmentState.targets = &target;

  WGPURenderPipelineDescriptor pipelineDescriptor = {};
  pipelineDescriptor.layout = pipelineLayout;
  pipelineDescriptor.vertex = vertexState;
  pipelineDescriptor.primitive.topology = WGPUPrimitiveTopology_TriangleList;
  pipelineDescriptor.primitive.frontFace = WGPUFrontFace_CCW;
  pipelineDescriptor.primitive.cullMode = WGPUCullMode_None;
  pipelineDescriptor.multisample.count = 1;
  pipelineDescriptor.multisample.mask = 0xFFFFFFFFu;
  pipelineDescriptor.fragment = &fragmentState;
  state->pipeline = wgpuDeviceCreateRenderPipeline(state->device, &pipelineDescriptor);

  wgpuShaderModuleRelease(shader);
  wgpuPipelineLayoutRelease(pipelineLayout);

  if (state->pipeline == nullptr) {
    LogLine(state, "H2DAWN_ERROR: render pipeline creation returned null");
    return false;
  }

  WGPUBufferDescriptor vertexBufferDescriptor = {};
  vertexBufferDescriptor.usage = WGPUBufferUsage_Vertex | WGPUBufferUsage_CopyDst;
  vertexBufferDescriptor.size = sizeof(kVertices);
  state->vertexBuffer = wgpuDeviceCreateBuffer(state->device, &vertexBufferDescriptor);
  wgpuQueueWriteBuffer(state->queue, state->vertexBuffer, 0, kVertices, sizeof(kVertices));

  WGPUBufferDescriptor uniformBufferDescriptor = {};
  uniformBufferDescriptor.usage = WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst;
  uniformBufferDescriptor.size = kUniformBytes;
  state->uniformBuffer = wgpuDeviceCreateBuffer(state->device, &uniformBufferDescriptor);

  WGPUBindGroupEntry bindGroupEntry = {};
  bindGroupEntry.binding = 0;
  bindGroupEntry.buffer = state->uniformBuffer;
  bindGroupEntry.offset = 0;
  bindGroupEntry.size = kUniformBytes;

  WGPUBindGroupDescriptor bindGroupDescriptor = {};
  bindGroupDescriptor.layout = bindGroupLayout;
  bindGroupDescriptor.entryCount = 1;
  bindGroupDescriptor.entries = &bindGroupEntry;
  state->bindGroup = wgpuDeviceCreateBindGroup(state->device, &bindGroupDescriptor);
  wgpuBindGroupLayoutRelease(bindGroupLayout);
  if (state->bindGroup == nullptr) {
    LogLine(state, "H2DAWN_ERROR: bind group creation returned null");
    return false;
  }

  if (state->canCopySrc) {
    state->rowBytes = ((state->width * 4 + 255) / 256) * 256;
    state->readbackSize = static_cast<size_t>(state->rowBytes) * state->height;
    WGPUBufferDescriptor readbackDescriptor = {};
    readbackDescriptor.usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst;
    readbackDescriptor.size = state->readbackSize;
    state->readbackBuffer = wgpuDeviceCreateBuffer(state->device, &readbackDescriptor);
  } else {
    state->readbackDone = true;
    LogLine(state, "H2DAWN_READBACK: skipped reason=surface-copy-unsupported");
  }

  LogLine(state, "H2DAWN_SETUP: ok width=%u height=%u format=%u readback=%d",
          state->width, state->height, static_cast<unsigned>(state->format),
          state->canCopySrc ? 1 : 0);
  return true;
}

void CleanupEngine(RendererState *state) {
  if (state->readbackBuffer != nullptr) {
    wgpuBufferRelease(state->readbackBuffer);
    state->readbackBuffer = nullptr;
  }
  if (state->uniformBuffer != nullptr) {
    wgpuBufferRelease(state->uniformBuffer);
    state->uniformBuffer = nullptr;
  }
  if (state->vertexBuffer != nullptr) {
    wgpuBufferRelease(state->vertexBuffer);
    state->vertexBuffer = nullptr;
  }
  if (state->bindGroup != nullptr) {
    wgpuBindGroupRelease(state->bindGroup);
    state->bindGroup = nullptr;
  }
  if (state->pipeline != nullptr) {
    wgpuRenderPipelineRelease(state->pipeline);
    state->pipeline = nullptr;
  }
  if (state->queue != nullptr) {
    wgpuQueueRelease(state->queue);
    state->queue = nullptr;
  }
  if (state->surface != nullptr) {
    wgpuSurfaceRelease(state->surface);
    state->surface = nullptr;
  }
  if (state->device != nullptr) {
    wgpuDeviceRelease(state->device);
    state->device = nullptr;
  }
  if (state->adapter != nullptr) {
    wgpuAdapterRelease(state->adapter);
    state->adapter = nullptr;
  }
  if (state->instance != nullptr) {
    wgpuInstanceRelease(state->instance);
    state->instance = nullptr;
  }
  if (state->window != nullptr) {
    ANativeWindow_release(state->window);
    state->window = nullptr;
  }
}

void Summary(RendererState *state) {
  LogLine(state,
          "H2DAWN_SUMMARY: frames=%d jsCalls=%d presentFailures=%d validationErrors=%d "
          "readback=%s",
          state->drawnFrames, state->jsCalls, state->presentFailures,
          state->validationErrors.load(),
          state->readbackOk ? "ok" : (state->readbackDone ? "failed" : "missing"));
}

std::string ExceptionText(JSContextRef context, JSValueRef exception) {
  if (exception == nullptr) {
    return std::string();
  }
  JSStringRef text = JSValueToStringCopy(context, exception, nullptr);
  if (text == nullptr) {
    return std::string("unknown");
  }
  const size_t maxSize = JSStringGetMaximumUTF8CStringSize(text);
  std::string result(maxSize, '\0');
  const size_t written = JSStringGetUTF8CString(text, result.data(), maxSize);
  JSStringRelease(text);
  if (written > 0) {
    result.resize(written - 1);
  } else {
    result.clear();
  }
  return result;
}

void RunRenderer(RendererState *state, std::string script) {
  if (!SetupEngine(state)) {
    LogLine(state, "H2DAWN_ERROR: setup failed");
    state->running.store(false);
    Summary(state);
    return;
  }

  state->js = JSGlobalContextCreate(nullptr);
  if (state->js == nullptr) {
    LogLine(state, "H2DAWN_ERROR: could not create a JavaScriptCore context");
    state->running.store(false);
    Summary(state);
    return;
  }

  JSObjectRef global = JSContextGetGlobalObject(state->js);
  DefineFunction(state->js, global, "__h2Draw", DrawCallback);
  DefineFunction(state->js, global, "print", HostLog);
  JSObjectRef console = JSObjectMake(state->js, nullptr, nullptr);
  DefineFunction(state->js, console, "log", HostLog);
  DefineFunction(state->js, console, "info", HostLog);
  DefineFunction(state->js, console, "error", HostLog);
  JSStringRef consoleName = JSStringCreateWithUTF8CString("console");
  JSObjectSetProperty(state->js, global, consoleName, console, kJSPropertyAttributeNone, nullptr);
  JSStringRelease(consoleName);

  JSStringRef source = JSStringCreateWithUTF8CString(script.c_str());
  JSValueRef exception = nullptr;
  JSEvaluateScript(state->js, source, nullptr, nullptr, 1, &exception);
  JSStringRelease(source);
  if (exception != nullptr) {
    LogLine(state, "H2DAWN_JS_ERROR: %s", ExceptionText(state->js, exception).c_str());
    state->running.store(false);
    Summary(state);
    return;
  }

  JSStringRef frameSource = JSStringCreateWithUTF8CString("globalThis.__h2RunFrame()");
  while (state->running.load()) {
    exception = nullptr;
    JSValueRef result = JSEvaluateScript(state->js, frameSource, nullptr, nullptr, 0, &exception);
    if (exception != nullptr) {
      LogLine(state, "H2DAWN_JS_ERROR: the frame entry threw: %s",
              ExceptionText(state->js, exception).c_str());
      state->validationErrors.fetch_add(1);
    } else {
      const double value = result != nullptr ? JSValueToNumber(state->js, result, nullptr) : -1;
      if (state->jsCalls == 0 || state->jsCalls % 120 == 0) {
        LogLine(state, "H2DAWN_JS: call=%d result=%.0f drawn=%d", state->jsCalls, value,
                state->drawnFrames);
      }
    }
    state->jsCalls++;
    usleep(16000);
  }
  JSStringRelease(frameSource);

  Summary(state);
  JSGlobalContextRelease(state->js);
  state->js = nullptr;
}

void StopRenderer() {
  RendererState *state = gState;
  if (state == nullptr) {
    return;
  }
  state->running.store(false);
  if (state->thread.joinable()) {
    state->thread.join();
  }
  CleanupEngine(state);
  if (state->evidenceFile != nullptr) {
    std::lock_guard<std::mutex> lock(state->logMutex);
    fclose(state->evidenceFile);
    state->evidenceFile = nullptr;
  }
  gState = nullptr;
  delete state;
}

}  // namespace

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_h2dawnspike_MainActivity_nativeStart(JNIEnv *environment, jclass,
                                                     jobject surface, jint width, jint height,
                                                     jstring script, jstring evidenceDirectory) {
  StopRenderer();

  ANativeWindow *window = ANativeWindow_fromSurface(environment, surface);
  if (window == nullptr) {
    __android_log_print(ANDROID_LOG_ERROR, kTag, "H2DAWN_ERROR: ANativeWindow_fromSurface failed");
    return;
  }

  const char *scriptChars = environment->GetStringUTFChars(script, nullptr);
  const char *directoryChars = environment->GetStringUTFChars(evidenceDirectory, nullptr);
  if (scriptChars == nullptr || directoryChars == nullptr) {
    if (scriptChars != nullptr) {
      environment->ReleaseStringUTFChars(script, scriptChars);
    }
    if (directoryChars != nullptr) {
      environment->ReleaseStringUTFChars(evidenceDirectory, directoryChars);
    }
    ANativeWindow_release(window);
    __android_log_print(ANDROID_LOG_ERROR, kTag, "H2DAWN_ERROR: could not read the arguments");
    return;
  }
  const std::string scriptText(scriptChars);
  const std::string directory(directoryChars);
  environment->ReleaseStringUTFChars(script, scriptChars);
  environment->ReleaseStringUTFChars(evidenceDirectory, directoryChars);

  auto *state = new RendererState();
  state->window = window;
  state->width = static_cast<uint32_t>(width);
  state->height = static_cast<uint32_t>(height);
  state->evidenceDirectory = directory;

  const std::string path = directory + "/h2-dawn-android.txt";
  state->evidenceFile = fopen(path.c_str(), "w");
  gState = state;
  state->running.store(true);
  state->thread = std::thread(RunRenderer, state, scriptText);
}

extern "C" JNIEXPORT void JNICALL
Java_dev_null3d_h2dawnspike_MainActivity_nativeStop(JNIEnv *, jclass) {
  StopRenderer();
}
