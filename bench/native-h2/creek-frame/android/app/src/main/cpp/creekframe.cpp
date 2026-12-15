// The Android side of the replay: it maps the record in the app's assets, replays it on Vulkan,
// draws the picture on the window and logs the result.

#include <jni.h>

#include <android/asset_manager_jni.h>
#include <android/log.h>
#include <android/native_window_jni.h>

#include <cstdio>
#include <fstream>
#include <memory>
#include <regex>
#include <stdexcept>

#include "enums.h"
#include "json.h"
#include "replay.h"

namespace {

void Log(const std::string& line) {
  __android_log_print(ANDROID_LOG_INFO, "CREEK", "%s", line.c_str());
}

using Asset = std::unique_ptr<AAsset, decltype(&AAsset_close)>;

/** Maps one file of the assets. The bytes stay in place while the asset is open. */
std::string_view Open(AAssetManager* assets, const std::string& path, std::vector<Asset>& open) {
  open.emplace_back(AAssetManager_open(assets, path.c_str(), AASSET_MODE_BUFFER), &AAsset_close);
  AAsset* asset = open.back().get();
  const void* bytes = asset ? AAsset_getBuffer(asset) : nullptr;
  if (!bytes) throw std::runtime_error("cannot read " + path);
  return {static_cast<const char*>(bytes), static_cast<size_t>(AAsset_getLength64(asset))};
}

/**
 * Works around MoltenVK, which the emulator uses on a Mac's GPU. Its Metal code leaves out a
 * workgroup atomic that a function only loads, so the shader does not compile. An atomic add of
 * zero reads the same value, and MoltenVK passes the variable on for it.
 */
std::string RewriteForMoltenVk(const wgpu::Adapter& adapter, const std::string& code) {
  wgpu::AdapterInfo info;
  adapter.GetInfo(&info);
  if (std::string_view(info.vendor) != "apple") return code;
  static const std::regex kVariable(R"(var<workgroup> (\w+): atomic<u32>)");
  std::string out = code;
  for (auto at = std::sregex_iterator(code.begin(), code.end(), kVariable);
       at != std::sregex_iterator(); ++at) {
    const std::string name = (*at)[1];
    const std::regex load(R"(atomicLoad\(\(?&)" + name + R"(\)?\))");
    out = std::regex_replace(out, load, "atomicAdd(&" + name + ", 0u)");
  }
  return out;
}

constexpr const char* kShowShader = R"(
@group(0) @binding(0) var picture: texture_2d<f32>;
@group(0) @binding(1) var smooth_sampler: sampler;
struct Corner { @builtin(position) position: vec4f, @location(0) uv: vec2f }
@vertex fn vertex(@builtin(vertex_index) i: u32) -> Corner {
  let uv = vec2f(f32(i & 1u) * 2.0, f32(i >> 1u) * 2.0);
  return Corner(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
}
@fragment fn fragment(corner: Corner) -> @location(0) vec4f {
  return vec4f(textureSample(picture, smooth_sampler, corner.uv).rgb, 1.0);
}
)";

/** Draws the picture on the window, as large as fits with its own shape. */
void Show(const wgpu::Instance& instance, const wgpu::Surface& surface, const ReplayResult& result,
          uint32_t width, uint32_t height) {
  const wgpu::Device& device = result.device;
  wgpu::SurfaceCapabilities offers;
  surface.GetCapabilities(result.adapter, &offers);
  wgpu::SurfaceConfiguration setup;
  setup.device = device;
  setup.format = offers.formats[0];
  setup.width = width;
  setup.height = height;
  setup.alphaMode = offers.alphaModes[0];
  setup.presentMode = wgpu::PresentMode::Fifo;
  surface.Configure(&setup);

  wgpu::ShaderSourceWGSL source;
  source.code = kShowShader;
  wgpu::ShaderModuleDescriptor moduleDescriptor;
  moduleDescriptor.nextInChain = &source;
  const wgpu::ShaderModule module = device.CreateShaderModule(&moduleDescriptor);
  wgpu::ColorTargetState target;
  target.format = setup.format;
  wgpu::FragmentState fragment;
  fragment.module = module;
  fragment.targetCount = 1;
  fragment.targets = &target;
  wgpu::RenderPipelineDescriptor descriptor;
  descriptor.vertex.module = module;
  descriptor.fragment = &fragment;
  const wgpu::RenderPipeline pipeline = device.CreateRenderPipeline(&descriptor);

  wgpu::SamplerDescriptor samplerDescriptor;
  samplerDescriptor.magFilter = wgpu::FilterMode::Linear;
  samplerDescriptor.minFilter = wgpu::FilterMode::Linear;
  wgpu::BindGroupEntry entries[2];
  entries[0].binding = 0;
  entries[0].textureView = result.canvas.CreateView();
  entries[1].binding = 1;
  entries[1].sampler = device.CreateSampler(&samplerDescriptor);
  wgpu::BindGroupDescriptor groupDescriptor;
  groupDescriptor.layout = pipeline.GetBindGroupLayout(0);
  groupDescriptor.entryCount = 2;
  groupDescriptor.entries = entries;
  const wgpu::BindGroup group = device.CreateBindGroup(&groupDescriptor);

  const float scale = std::min(static_cast<float>(width) / result.picture.width,
                               static_cast<float>(height) / result.picture.height);
  const float shownWidth = result.picture.width * scale;
  const float shownHeight = result.picture.height * scale;
  // A window can miss its first frame, so the picture goes to every image of the swapchain.
  for (int i = 0; i < 4; i++) {
    wgpu::SurfaceTexture texture;
    surface.GetCurrentTexture(&texture);
    if (!texture.texture) throw std::runtime_error("the window gave no texture");
    wgpu::RenderPassColorAttachment color;
    color.view = texture.texture.CreateView();
    color.loadOp = wgpu::LoadOp::Clear;
    color.storeOp = wgpu::StoreOp::Store;
    color.clearValue = {0, 0, 0, 1};
    wgpu::RenderPassDescriptor passDescriptor;
    passDescriptor.colorAttachmentCount = 1;
    passDescriptor.colorAttachments = &color;
    const wgpu::CommandEncoder encoder = device.CreateCommandEncoder();
    const wgpu::RenderPassEncoder pass = encoder.BeginRenderPass(&passDescriptor);
    pass.SetPipeline(pipeline);
    pass.SetBindGroup(0, group);
    pass.SetViewport((width - shownWidth) / 2, (height - shownHeight) / 2, shownWidth, shownHeight,
                     0, 1);
    pass.Draw(3);
    pass.End();
    const wgpu::CommandBuffer commands = encoder.Finish();
    device.GetQueue().Submit(1, &commands);
    surface.Present();
    instance.ProcessEvents();
  }
}

/** The message as the text of a JSON string. */
std::string Escape(const std::string& message) {
  std::string out;
  for (const char c : message) {
    if (c == '"' || c == '\\') out += '\\';
    out += static_cast<unsigned char>(c) < 0x20 ? ' ' : c;
  }
  return out;
}

/** The engine build object of a record, or an error when the record does not name one. */
std::string EngineJson(const Json& root) {
  const Json* engine = root.Find("engine");
  if (!engine) throw std::runtime_error("a missing field: engine");
  const Json* commit = engine->Find("commit");
  const Json* core = engine->Find("coreSha256");
  if (!commit || !core) throw std::runtime_error("a missing field: engine build");
  return "{\"commit\":\"" + Escape(commit->Text()) + "\",\"coreSha256\":\"" +
         Escape(core->Text()) + "\"}";
}

}  // namespace

extern "C" JNIEXPORT jbyteArray JNICALL Java_dev_null3d_creekframe_MainActivity_replay(
    JNIEnv* env, jclass, jobject assetManager, jstring folderText, jobject window, jint width,
    jint height, jstring outputText, jboolean passes, jintArray size) {
  const auto text = [&](jstring value) {
    const char* chars = env->GetStringUTFChars(value, nullptr);
    std::string copy = chars;
    env->ReleaseStringUTFChars(value, chars);
    return copy;
  };
  const std::string folder = text(folderText);
  const std::string output = text(outputText);
  const std::string name = folder.substr(folder.rfind('/') + 1);
  bool diagnostic = false;
  try {
    std::vector<Asset> open;
    AAssetManager* assets = AAssetManager_fromJava(env, assetManager);
    const std::string_view blobs = Open(assets, folder + "/blobs.bin", open);
    const std::string_view trace =
        Open(assets, folder + (passes ? "/trace-passes.jsonl" : "/trace.jsonl"), open);
    const std::string_view meta = Open(assets, folder + "/meta.json", open);
    const Json root = Json::Parse(meta);
    const Json* flag = root.Find("diagnostic");
    diagnostic = flag && flag->Bool();
    const Record record = {trace, reinterpret_cast<const uint8_t*>(blobs.data()), blobs.size(), meta};

    const wgpu::Instance instance = wgpu::CreateInstance();
    const std::unique_ptr<ANativeWindow, decltype(&ANativeWindow_release)> native(
        ANativeWindow_fromSurface(env, window), &ANativeWindow_release);
    wgpu::SurfaceSourceAndroidNativeWindow source;
    source.window = native.get();
    wgpu::SurfaceDescriptor surfaceDescriptor;
    surfaceDescriptor.nextInChain = &source;
    const wgpu::Surface surface = instance.CreateSurface(&surfaceDescriptor);

    ReplayOptions options;
    options.backend = wgpu::BackendType::Vulkan;
    options.surface = surface;
    options.rewriteShader = RewriteForMoltenVk;
    options.log = [](const std::string& line) { Log("CREEK_" + line); };
    std::ofstream targets;
    std::string list;
    if (passes) {
      targets.open(output + "/passes-native.bin", std::ios::binary);
      options.onTarget = [&](uint32_t pass, const Image& image) {
        targets.write(reinterpret_cast<const char*>(image.bytes.data()),
                      static_cast<std::streamsize>(image.bytes.size()));
        list += std::string(list.empty() ? "" : ",") + "{\"pass\":" + std::to_string(pass) +
                ",\"width\":" + std::to_string(image.width) +
                ",\"height\":" + std::to_string(image.height) + ",\"format\":\"" +
                std::string(FormatWord(image.format)) +
                "\",\"size\":" + std::to_string(image.bytes.size()) + "}";
      };
    }
    const ReplayResult result = RunReplay(instance, record, options);
    if (passes) std::ofstream(output + "/passes-native.json") << '[' << list << ']';

    const Image& picture = result.picture;
    const jint sides[2] = {static_cast<jint>(picture.width), static_cast<jint>(picture.height)};
    env->SetIntArrayRegion(size, 0, 2, sides);
    const bool same = passes || RecordedCalls(meta) == result.frame;
    Show(instance, surface, result, static_cast<uint32_t>(width), static_cast<uint32_t>(height));

    char times[120];
    std::snprintf(times, sizeof times, "{\"device\":%.1f,\"calls\":%.1f,\"gpuWait\":%.1f}",
                  result.deviceMs, result.callsMs, result.gpuWaitMs);
    Log("CREEK_COUNTS: " + CountsJson(result.frame));
    std::string repairs;
    for (const std::string& shader : result.repairs)
      repairs += (repairs.empty() ? "\"" : ",\"") + Escape(shader) + "\"";
    Log("CREEK_RESULT: {\"record\":\"" + name + "\",\"engine\":" + EngineJson(root) +
        ",\"diagnostic\":" + (diagnostic ? "true" : "false") +
        ",\"shaderChanges\":" + std::to_string(result.repairs.size()) +
        ",\"changedShaders\":[" + repairs +
        "],\"validationErrors\":" + std::to_string(result.errors) + ",\"firstError\":\"" +
        Escape(result.firstError) + "\",\"counts\":\"" +
        (passes ? "not compared" : same ? "equal" : "different") + "\",\"ms\":" + times + "}");

    const auto length = static_cast<jsize>(picture.bytes.size());
    const jbyteArray bytes = env->NewByteArray(length);
    env->SetByteArrayRegion(bytes, 0, length, reinterpret_cast<const jbyte*>(picture.bytes.data()));
    return bytes;
  } catch (const std::exception& error) {
    Log("CREEK_RESULT: {\"record\":\"" + name + "\",\"diagnostic\":" +
        (diagnostic ? "true" : "false") + ",\"firstError\":\"" + Escape(error.what()) + "\"}");
    return nullptr;
  }
}
