#include "replay.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>
#include <limits>
#include <memory>
#include <stdexcept>
#include <unordered_map>

#include "enums.h"
#include "json.h"

namespace {

using Clock = std::chrono::steady_clock;

double MsSince(Clock::time_point start) {
  return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
}

/** Stops the replay when a descriptor has a field that the code below would not pass on. */
void Only(const Json& object, std::initializer_list<std::string_view> names) {
  for (const auto& field : object.fields)
    if (std::find(names.begin(), names.end(), field.first) == names.end())
      throw std::runtime_error("a descriptor field that the replay does not know: " + field.first);
}

uint32_t Uint(const Json& object, std::string_view name, uint32_t otherwise) {
  const Json* value = object.Find(name);
  return value ? value->Uint() : otherwise;
}

uint64_t Uint64(const Json& object, std::string_view name, uint64_t otherwise) {
  const Json* value = object.Find(name);
  return value ? value->Uint64() : otherwise;
}

float Float(const Json& object, std::string_view name, float otherwise) {
  const Json* value = object.Find(name);
  return value ? static_cast<float>(value->Number()) : otherwise;
}

bool Flag(const Json& object, std::string_view name) {
  const Json* value = object.Find(name);
  return value && value->Bool();
}

template <typename Enum>
Enum Word(const Json& object, std::string_view name, Enum otherwise) {
  const Json* value = object.Find(name);
  return value ? FromWord<Enum>(value->Text()) : otherwise;
}

wgpu::StringView Label(const Json& object) {
  const Json* label = object.Find("label");
  return label ? wgpu::StringView(label->Text()) : wgpu::StringView();
}

const Json& Need(const Json& object, std::string_view name) {
  const Json* value = object.Find(name);
  if (!value) throw std::runtime_error("a missing field: " + std::string(name));
  return *value;
}

/** The id in a reference to a GPU object, or 0 when the value is no reference. */
uint32_t IdOf(const Json& value) {
  const Json* id = value.Find("$");
  return id ? id->Uint() : 0;
}

/** An extent, as a list of numbers or as an object with their names. */
wgpu::Extent3D Extent(const Json& value) {
  if (value.IsObject()) {
    Only(value, {"width", "height", "depthOrArrayLayers"});
    return {Uint(value, "width", 1), Uint(value, "height", 1),
            Uint(value, "depthOrArrayLayers", 1)};
  }
  const auto at = [&](size_t i) { return i < value.Size() ? value.At(i).Uint() : 1; };
  return {at(0), at(1), at(2)};
}

wgpu::Origin3D Origin(const Json* value) {
  if (!value) return {};
  if (value->IsObject()) return {Uint(*value, "x", 0), Uint(*value, "y", 0), Uint(*value, "z", 0)};
  const auto at = [&](size_t i) { return i < value->Size() ? value->At(i).Uint() : 0; };
  return {at(0), at(1), at(2)};
}

uint32_t TexelBytes(wgpu::TextureFormat format) {
  const std::string_view word = FormatWord(format);
  return word == "rgba16float" ? 8 : word == "depth16unorm" ? 2 : 4;
}

/** What a view shows of its texture. */
struct ViewOf {
  wgpu::Texture texture;
  uint32_t mipLevel = 0;
  uint32_t layer = 0;
};

struct OpenPass {
  uint32_t encoder = 0;
  std::vector<ViewOf> stored;
};

class Replay {
 public:
  Replay(const wgpu::Instance& instance, const Record& record, const ReplayOptions& options)
      : instance_(instance), record_(record), options_(options) {
    const Json meta = Json::Parse(record.meta);
    for (const Json& place : Need(meta, "blobs").items)
      places_.emplace_back(place.At(0).Uint64(), place.At(1).Uint64());
  }

  ReplayResult Run() {
    const auto start = Clock::now();
    std::string_view rest = record_.trace;
    while (!rest.empty()) {
      const size_t end = rest.find('\n');
      const std::string_view line = rest.substr(0, end);
      rest = end == std::string_view::npos ? std::string_view() : rest.substr(end + 1);
      if (line.empty()) continue;
      line_++;
      try {
        Do(Json::Parse(line));
      } catch (const std::exception& error) {
        throw std::runtime_error("line " + std::to_string(line_) + ": " + error.what());
      }
      if (result_.lost) throw std::runtime_error("line " + std::to_string(line_) + ": the device was lost");
    }
    result_.callsMs = MsSince(start) - result_.deviceMs;
    const auto wait = Clock::now();
    result_.picture = Read({result_.canvas, 0, 0});
    result_.gpuWaitMs = MsSince(wait);
    return std::move(result_);
  }

 private:
  template <typename T>
  using Table = std::unordered_map<uint32_t, T>;

  template <typename T>
  static T& Get(Table<T>& table, uint32_t id) {
    const auto found = table.find(id);
    if (found == table.end()) throw std::runtime_error("no object " + std::to_string(id));
    return found->second;
  }

  void Log(const std::string& text) const {
    if (options_.log) options_.log(text);
  }

  template <typename Done>
  void WaitFor(const Done& done) const {
    while (!done()) {
      if (result_.lost) throw std::runtime_error("the device was lost");
      instance_.ProcessEvents();
    }
  }

  const uint8_t* Blob(const Json& index, size_t& size) const {
    const auto& [at, length] = places_.at(index.Uint());
    if (at + length > record_.blobBytes) throw std::runtime_error("a blob past the end of the file");
    size = length;
    return record_.blobs + at;
  }

  void Do(const Json& op) {
    const std::string& name = op.At(0).Text();
    Run(name, op);
    result_.all[name]++;
    if (frameDone_) {
      result_.frame.clear();
      frameDone_ = false;
    }
    result_.frame[name]++;
    if (name == "present") frameDone_ = true;
  }

  void Run(const std::string& name, const Json& op) {
    const auto found = calls_.find(name);
    if (found == calls_.end()) throw std::runtime_error("a call that the replay does not know: " + name);
    (this->*found->second)(op);
  }

  // --- The device and the canvas ---

  void Device(const Json& op) {
    const auto start = Clock::now();
    wgpu::RequestAdapterOptions adapterOptions;
    adapterOptions.featureLevel = wgpu::FeatureLevel::Core;
    adapterOptions.powerPreference = wgpu::PowerPreference::HighPerformance;
    adapterOptions.backendType = options_.backend;
    adapterOptions.compatibleSurface = options_.surface;
    bool done = false;
    std::string problem;
    instance_.RequestAdapter(
        &adapterOptions, wgpu::CallbackMode::AllowProcessEvents,
        [&](wgpu::RequestAdapterStatus, wgpu::Adapter adapter, wgpu::StringView message) {
          result_.adapter = std::move(adapter);
          problem = std::string(std::string_view(message));
          done = true;
        });
    WaitFor([&] { return done; });
    if (!result_.adapter) throw std::runtime_error("no adapter: " + problem);
    Log("ADAPTER " + DescribeAdapter(result_.adapter));

    CheckNeeds();

    const Json& descriptor = op.At(2);
    Only(descriptor, {"label", "requiredFeatures", "requiredLimits"});
    std::vector<wgpu::FeatureName> features;
    for (const Json& feature : Need(descriptor, "requiredFeatures").items) {
      features.push_back(FromWord<wgpu::FeatureName>(feature.Text()));
      if (!result_.adapter.HasFeature(features.back()))
        throw std::runtime_error("the adapter lacks the feature " + feature.Text());
    }
    wgpu::Limits limits;
    if (const Json* wanted = descriptor.Find("requiredLimits")) {
      Only(*wanted, {"maxStorageBufferBindingSize", "maxBufferSize"});
      limits.maxStorageBufferBindingSize =
          Uint64(*wanted, "maxStorageBufferBindingSize", limits.maxStorageBufferBindingSize);
      limits.maxBufferSize = Uint64(*wanted, "maxBufferSize", limits.maxBufferSize);
    }
    wgpu::DeviceDescriptor device;
    device.requiredFeatureCount = features.size();
    device.requiredFeatures = features.data();
    device.requiredLimits = &limits;
    device.SetUncapturedErrorCallback(
        [](const wgpu::Device&, wgpu::ErrorType, wgpu::StringView message, Replay* replay) {
          replay->Error(std::string(std::string_view(message)));
        },
        this);
    device.SetDeviceLostCallback(
        wgpu::CallbackMode::AllowProcessEvents,
        [](const wgpu::Device&, wgpu::DeviceLostReason reason, wgpu::StringView message,
           Replay* replay) {
          if (reason == wgpu::DeviceLostReason::Destroyed ||
              reason == wgpu::DeviceLostReason::CallbackCancelled)
            return;
          replay->result_.lost = true;
          replay->Log("LOST line " + std::to_string(replay->line_) + ": " +
                      std::string(std::string_view(message)));
        },
        this);
    done = false;
    result_.adapter.RequestDevice(
        &device, wgpu::CallbackMode::AllowProcessEvents,
        [&](wgpu::RequestDeviceStatus, wgpu::Device made, wgpu::StringView message) {
          result_.device = std::move(made);
          problem = std::string(std::string_view(message));
          done = true;
        });
    WaitFor([&] { return done; });
    if (!result_.device) throw std::runtime_error("no device: " + problem);
    device_ = result_.device;
    queue_ = device_.GetQueue();
    result_.deviceMs = MsSince(start);
  }

  /** Compares the record's list of needs with the adapter, and stops when one is missing. */
  void CheckNeeds() const {
    const Json meta = Json::Parse(record_.meta);
    const Json& needs = Need(meta, "needs");
    std::string missing;
    for (const Json& feature : Need(needs, "features").items) {
      const bool has = result_.adapter.HasFeature(FromWord<wgpu::FeatureName>(feature.Text()));
      Log("NEED feature " + feature.Text() + (has ? ": yes" : ": MISSING"));
      if (!has) missing += " " + feature.Text();
    }
    wgpu::Limits offers;
    result_.adapter.GetLimits(&offers);
    const std::pair<std::string_view, uint64_t> known[] = {
        {"maxBufferSize", offers.maxBufferSize},
        {"maxStorageBufferBindingSize", offers.maxStorageBufferBindingSize},
        {"maxUniformBufferBindingSize", offers.maxUniformBufferBindingSize},
        {"maxTextureDimension2D", offers.maxTextureDimension2D},
        {"maxTextureDimension3D", offers.maxTextureDimension3D},
        {"maxTextureArrayLayers", offers.maxTextureArrayLayers},
    };
    for (const auto& [name, value] : Need(needs, "limits").fields) {
      const auto found = std::find_if(std::begin(known), std::end(known),
                                      [&](const auto& limit) { return limit.first == name; });
      if (found == std::end(known))
        throw std::runtime_error("a limit that the replay does not know: " + std::string(name));
      const bool has = found->second >= value.Uint64();
      Log("NEED " + std::string(name) + " " + std::to_string(value.Uint64()) + ", offered " +
          std::to_string(found->second) + (has ? ": yes" : ": MISSING"));
      if (!has) missing += " " + std::string(name);
    }
    if (!missing.empty()) throw std::runtime_error("the GPU lacks what the record needs:" + missing);
  }

  void Error(const std::string& message) {
    if (result_.errors++ == 0) result_.firstError = message;
    if (result_.errors <= 10) Log("ERROR line " + std::to_string(line_) + ": " + message);
  }

  void Configure(const Json&) {}

  void CanvasTexture(const Json& op) {
    wgpu::TextureDescriptor texture;
    texture.label = "canvas";
    texture.format = FromWord<wgpu::TextureFormat>(op.At(2).Text());
    texture.size = Extent(op.At(3));
    texture.usage = wgpu::TextureUsage::RenderAttachment | wgpu::TextureUsage::CopySrc |
                    wgpu::TextureUsage::TextureBinding;
    result_.canvas = device_.CreateTexture(&texture);
    textures_[op.At(1).Uint()] = result_.canvas;
  }

  void Present(const Json&) { instance_.ProcessEvents(); }

  // --- Making objects ---

  void CreateBuffer(const Json& op) {
    const Json& from = op.At(2);
    Only(from, {"label", "size", "usage", "mappedAtCreation"});
    wgpu::BufferDescriptor buffer;
    buffer.label = Label(from);
    buffer.size = Need(from, "size").Uint64();
    buffer.usage = static_cast<wgpu::BufferUsage>(Need(from, "usage").Uint());
    buffer.mappedAtCreation = Flag(from, "mappedAtCreation");
    buffers_[op.At(1).Uint()] = device_.CreateBuffer(&buffer);
  }

  void CreateTexture(const Json& op) {
    const Json& from = op.At(2);
    // The view dimension of a binding matters in WebGPU's compatibility mode alone.
    Only(from, {"label", "size", "usage", "format", "dimension", "mipLevelCount", "sampleCount",
                "viewFormats", "textureBindingViewDimension"});
    wgpu::TextureDescriptor texture;
    texture.label = Label(from);
    texture.size = Extent(Need(from, "size"));
    texture.usage = static_cast<wgpu::TextureUsage>(Need(from, "usage").Uint());
    texture.format = FromWord<wgpu::TextureFormat>(Need(from, "format").Text());
    texture.dimension = Word(from, "dimension", wgpu::TextureDimension::e2D);
    texture.mipLevelCount = Uint(from, "mipLevelCount", 1);
    texture.sampleCount = Uint(from, "sampleCount", 1);
    std::vector<wgpu::TextureFormat> viewFormats;
    if (const Json* formats = from.Find("viewFormats"))
      for (const Json& format : formats->items)
        viewFormats.push_back(FromWord<wgpu::TextureFormat>(format.Text()));
    texture.viewFormatCount = viewFormats.size();
    texture.viewFormats = viewFormats.data();
    if (options_.onTarget && !(texture.usage & wgpu::TextureUsage::TransientAttachment))
      texture.usage |= wgpu::TextureUsage::CopySrc;
    textures_[op.At(1).Uint()] = device_.CreateTexture(&texture);
  }

  void CreateView(const Json& op) {
    const Json& from = op.At(3);
    Only(from, {"label", "format", "dimension", "baseMipLevel", "mipLevelCount", "baseArrayLayer",
                "arrayLayerCount", "aspect", "usage"});
    wgpu::TextureViewDescriptor view;
    view.label = Label(from);
    view.format = Word(from, "format", wgpu::TextureFormat::Undefined);
    view.dimension = Word(from, "dimension", wgpu::TextureViewDimension::Undefined);
    view.baseMipLevel = Uint(from, "baseMipLevel", 0);
    view.mipLevelCount = Uint(from, "mipLevelCount", wgpu::kMipLevelCountUndefined);
    view.baseArrayLayer = Uint(from, "baseArrayLayer", 0);
    view.arrayLayerCount = Uint(from, "arrayLayerCount", wgpu::kArrayLayerCountUndefined);
    view.aspect = Word(from, "aspect", wgpu::TextureAspect::All);
    view.usage = static_cast<wgpu::TextureUsage>(Uint(from, "usage", 0));
    const wgpu::Texture& texture = Get(textures_, op.At(2).Uint());
    const uint32_t id = op.At(1).Uint();
    views_[id] = texture.CreateView(&view);
    shows_[id] = {texture, view.baseMipLevel, view.baseArrayLayer};
  }

  void CreateSampler(const Json& op) {
    const Json& from = op.At(2);
    Only(from, {"label", "addressModeU", "addressModeV", "addressModeW", "magFilter", "minFilter",
                "mipmapFilter", "lodMinClamp", "lodMaxClamp", "compare", "maxAnisotropy"});
    wgpu::SamplerDescriptor sampler;
    sampler.label = Label(from);
    sampler.addressModeU = Word(from, "addressModeU", wgpu::AddressMode::ClampToEdge);
    sampler.addressModeV = Word(from, "addressModeV", wgpu::AddressMode::ClampToEdge);
    sampler.addressModeW = Word(from, "addressModeW", wgpu::AddressMode::ClampToEdge);
    sampler.magFilter = Word(from, "magFilter", wgpu::FilterMode::Nearest);
    sampler.minFilter = Word(from, "minFilter", wgpu::FilterMode::Nearest);
    sampler.mipmapFilter = Word(from, "mipmapFilter", wgpu::MipmapFilterMode::Nearest);
    sampler.lodMinClamp = Float(from, "lodMinClamp", 0);
    sampler.lodMaxClamp = Float(from, "lodMaxClamp", 32);
    sampler.compare = Word(from, "compare", wgpu::CompareFunction::Undefined);
    sampler.maxAnisotropy = static_cast<uint16_t>(Uint(from, "maxAnisotropy", 1));
    samplers_[op.At(1).Uint()] = device_.CreateSampler(&sampler);
  }

  void CreateShaderModule(const Json& op) {
    const Json& from = op.At(2);
    Only(from, {"label", "code"});
    std::string code = Need(from, "code").Text();
    if (options_.rewriteShader) {
      std::string changed = options_.rewriteShader(result_.adapter, code);
      if (changed != code) {
        const Json* label = from.Find("label");
        result_.repairs.push_back(label ? label->Text() : "line " + std::to_string(line_));
        Log("REPAIR the shader " + result_.repairs.back());
        code = std::move(changed);
      }
    }
    wgpu::ShaderSourceWGSL source;
    source.code = wgpu::StringView(code);
    wgpu::ShaderModuleDescriptor module;
    module.label = Label(from);
    module.nextInChain = &source;
    shaders_[op.At(1).Uint()] = device_.CreateShaderModule(&module);
  }

  void CreateBindGroupLayout(const Json& op) {
    const Json& from = op.At(2);
    Only(from, {"label", "entries"});
    std::vector<wgpu::BindGroupLayoutEntry> entries;
    for (const Json& item : Need(from, "entries").items) {
      Only(item, {"binding", "visibility", "buffer", "sampler", "texture", "storageTexture"});
      wgpu::BindGroupLayoutEntry entry;
      entry.binding = Need(item, "binding").Uint();
      entry.visibility = static_cast<wgpu::ShaderStage>(Need(item, "visibility").Uint());
      if (const Json* buffer = item.Find("buffer")) {
        Only(*buffer, {"type", "hasDynamicOffset", "minBindingSize"});
        entry.buffer.type = Word(*buffer, "type", wgpu::BufferBindingType::Uniform);
        entry.buffer.hasDynamicOffset = Flag(*buffer, "hasDynamicOffset");
        entry.buffer.minBindingSize = Uint64(*buffer, "minBindingSize", 0);
      }
      if (const Json* sampler = item.Find("sampler")) {
        Only(*sampler, {"type"});
        entry.sampler.type = Word(*sampler, "type", wgpu::SamplerBindingType::Filtering);
      }
      if (const Json* texture = item.Find("texture")) {
        Only(*texture, {"sampleType", "viewDimension", "multisampled"});
        entry.texture.sampleType = Word(*texture, "sampleType", wgpu::TextureSampleType::Float);
        entry.texture.viewDimension =
            Word(*texture, "viewDimension", wgpu::TextureViewDimension::e2D);
        entry.texture.multisampled = Flag(*texture, "multisampled");
      }
      if (const Json* storage = item.Find("storageTexture")) {
        Only(*storage, {"access", "format", "viewDimension"});
        entry.storageTexture.access =
            Word(*storage, "access", wgpu::StorageTextureAccess::WriteOnly);
        entry.storageTexture.format = FromWord<wgpu::TextureFormat>(Need(*storage, "format").Text());
        entry.storageTexture.viewDimension =
            Word(*storage, "viewDimension", wgpu::TextureViewDimension::e2D);
      }
      entries.push_back(entry);
    }
    wgpu::BindGroupLayoutDescriptor layout;
    layout.label = Label(from);
    layout.entryCount = entries.size();
    layout.entries = entries.data();
    bindGroupLayouts_[op.At(1).Uint()] = device_.CreateBindGroupLayout(&layout);
  }

  void CreatePipelineLayout(const Json& op) {
    const Json& from = op.At(2);
    Only(from, {"label", "bindGroupLayouts"});
    std::vector<wgpu::BindGroupLayout> layouts;
    for (const Json& layout : Need(from, "bindGroupLayouts").items)
      layouts.push_back(Get(bindGroupLayouts_, IdOf(layout)));
    wgpu::PipelineLayoutDescriptor layout;
    layout.label = Label(from);
    layout.bindGroupLayoutCount = layouts.size();
    layout.bindGroupLayouts = layouts.data();
    pipelineLayouts_[op.At(1).Uint()] = device_.CreatePipelineLayout(&layout);
  }

  void CreateBindGroup(const Json& op) {
    const Json& from = op.At(2);
    Only(from, {"label", "layout", "entries"});
    std::vector<wgpu::BindGroupEntry> entries;
    for (const Json& item : Need(from, "entries").items) {
      Only(item, {"binding", "resource"});
      wgpu::BindGroupEntry entry;
      entry.binding = Need(item, "binding").Uint();
      const Json& resource = Need(item, "resource");
      if (const uint32_t id = IdOf(resource)) {
        if (const auto view = views_.find(id); view != views_.end()) entry.textureView = view->second;
        else if (const auto buffer = buffers_.find(id); buffer != buffers_.end())
          entry.buffer = buffer->second;
        else if (const auto texture = textures_.find(id); texture != textures_.end())
          entry.textureView = texture->second.CreateView();
        else entry.sampler = Get(samplers_, id);
      } else {
        Only(resource, {"buffer", "offset", "size"});
        entry.buffer = Get(buffers_, IdOf(Need(resource, "buffer")));
        entry.offset = Uint64(resource, "offset", 0);
        entry.size = Uint64(resource, "size", wgpu::kWholeSize);
      }
      entries.push_back(std::move(entry));
    }
    wgpu::BindGroupDescriptor group;
    group.label = Label(from);
    group.layout = Get(bindGroupLayouts_, IdOf(Need(from, "layout")));
    group.entryCount = entries.size();
    group.entries = entries.data();
    bindGroups_[op.At(1).Uint()] = device_.CreateBindGroup(&group);
  }

  wgpu::PipelineLayout LayoutOf(const Json& from) {
    const Json& layout = Need(from, "layout");
    return IdOf(layout) ? Get(pipelineLayouts_, IdOf(layout)) : nullptr;
  }

  static std::vector<wgpu::ConstantEntry> Constants(const Json& stage) {
    std::vector<wgpu::ConstantEntry> constants;
    if (const Json* from = stage.Find("constants"))
      for (const auto& [name, value] : from->fields) {
        wgpu::ConstantEntry constant;
        constant.key = wgpu::StringView(name);
        constant.value = value.kind == Json::Kind::Bool ? value.Bool() : value.Number();
        constants.push_back(constant);
      }
    return constants;
  }

  static wgpu::BlendComponent Blend(const Json& from) {
    Only(from, {"operation", "srcFactor", "dstFactor"});
    wgpu::BlendComponent blend;
    blend.operation = Word(from, "operation", wgpu::BlendOperation::Add);
    blend.srcFactor = Word(from, "srcFactor", wgpu::BlendFactor::One);
    blend.dstFactor = Word(from, "dstFactor", wgpu::BlendFactor::Zero);
    return blend;
  }

  static wgpu::StencilFaceState Stencil(const Json* from) {
    wgpu::StencilFaceState face;
    face.compare = wgpu::CompareFunction::Always;
    if (!from) return face;
    Only(*from, {"compare", "failOp", "depthFailOp", "passOp"});
    face.compare = Word(*from, "compare", wgpu::CompareFunction::Always);
    face.failOp = Word(*from, "failOp", wgpu::StencilOperation::Keep);
    face.depthFailOp = Word(*from, "depthFailOp", wgpu::StencilOperation::Keep);
    face.passOp = Word(*from, "passOp", wgpu::StencilOperation::Keep);
    return face;
  }

  void CreateRenderPipeline(const Json& op) {
    const Json& from = op.At(2);
    Only(from, {"label", "layout", "vertex", "primitive", "depthStencil", "multisample", "fragment"});
    wgpu::RenderPipelineDescriptor pipeline;
    pipeline.label = Label(from);
    pipeline.layout = LayoutOf(from);

    const Json& vertex = Need(from, "vertex");
    Only(vertex, {"module", "entryPoint", "constants", "buffers"});
    const auto vertexConstants = Constants(vertex);
    pipeline.vertex.module = Get(shaders_, IdOf(Need(vertex, "module")));
    if (const Json* entry = vertex.Find("entryPoint")) pipeline.vertex.entryPoint = wgpu::StringView(entry->Text());
    pipeline.vertex.constantCount = vertexConstants.size();
    pipeline.vertex.constants = vertexConstants.data();
    std::vector<wgpu::VertexBufferLayout> buffers;
    std::vector<std::vector<wgpu::VertexAttribute>> attributes;
    if (const Json* list = vertex.Find("buffers")) {
      attributes.reserve(list->Size());
      for (const Json& item : list->items) {
        wgpu::VertexBufferLayout buffer;
        auto& its = attributes.emplace_back();
        if (item.IsObject()) {
          Only(item, {"arrayStride", "stepMode", "attributes"});
          buffer.arrayStride = Need(item, "arrayStride").Uint64();
          buffer.stepMode = Word(item, "stepMode", wgpu::VertexStepMode::Vertex);
          for (const Json& field : Need(item, "attributes").items) {
            Only(field, {"format", "offset", "shaderLocation"});
            wgpu::VertexAttribute attribute;
            attribute.format = FromWord<wgpu::VertexFormat>(Need(field, "format").Text());
            attribute.offset = Need(field, "offset").Uint64();
            attribute.shaderLocation = Need(field, "shaderLocation").Uint();
            its.push_back(attribute);
          }
        } else {
          buffer.stepMode = wgpu::VertexStepMode::Undefined;
        }
        buffer.attributeCount = its.size();
        buffer.attributes = its.data();
        buffers.push_back(buffer);
      }
    }
    pipeline.vertex.bufferCount = buffers.size();
    pipeline.vertex.buffers = buffers.data();

    if (const Json* primitive = from.Find("primitive")) {
      Only(*primitive, {"topology", "stripIndexFormat", "frontFace", "cullMode", "unclippedDepth"});
      pipeline.primitive.topology =
          Word(*primitive, "topology", wgpu::PrimitiveTopology::TriangleList);
      pipeline.primitive.stripIndexFormat =
          Word(*primitive, "stripIndexFormat", wgpu::IndexFormat::Undefined);
      pipeline.primitive.frontFace = Word(*primitive, "frontFace", wgpu::FrontFace::CCW);
      pipeline.primitive.cullMode = Word(*primitive, "cullMode", wgpu::CullMode::None);
      pipeline.primitive.unclippedDepth = Flag(*primitive, "unclippedDepth");
    }

    wgpu::DepthStencilState depth;
    if (const Json* state = from.Find("depthStencil")) {
      Only(*state, {"format", "depthWriteEnabled", "depthCompare", "stencilFront", "stencilBack",
                    "stencilReadMask", "stencilWriteMask", "depthBias", "depthBiasSlopeScale",
                    "depthBiasClamp"});
      depth.format = FromWord<wgpu::TextureFormat>(Need(*state, "format").Text());
      depth.depthWriteEnabled = Flag(*state, "depthWriteEnabled");
      depth.depthCompare = Word(*state, "depthCompare", wgpu::CompareFunction::Undefined);
      depth.stencilFront = Stencil(state->Find("stencilFront"));
      depth.stencilBack = Stencil(state->Find("stencilBack"));
      depth.stencilReadMask = Uint(*state, "stencilReadMask", 0xffffffff);
      depth.stencilWriteMask = Uint(*state, "stencilWriteMask", 0xffffffff);
      if (const Json* bias = state->Find("depthBias"))
        depth.depthBias = static_cast<int32_t>(bias->Number());
      depth.depthBiasSlopeScale = Float(*state, "depthBiasSlopeScale", 0);
      depth.depthBiasClamp = Float(*state, "depthBiasClamp", 0);
      pipeline.depthStencil = &depth;
    }
    if (const Json* multisample = from.Find("multisample")) {
      Only(*multisample, {"count", "mask", "alphaToCoverageEnabled"});
      pipeline.multisample.count = Uint(*multisample, "count", 1);
      pipeline.multisample.mask = Uint(*multisample, "mask", 0xffffffff);
      pipeline.multisample.alphaToCoverageEnabled = Flag(*multisample, "alphaToCoverageEnabled");
    }

    wgpu::FragmentState fragment;
    std::vector<wgpu::ConstantEntry> fragmentConstants;
    std::vector<wgpu::ColorTargetState> targets;
    std::vector<wgpu::BlendState> blends;
    if (const Json* state = from.Find("fragment")) {
      Only(*state, {"module", "entryPoint", "constants", "targets"});
      fragment.module = Get(shaders_, IdOf(Need(*state, "module")));
      if (const Json* entry = state->Find("entryPoint")) fragment.entryPoint = wgpu::StringView(entry->Text());
      fragmentConstants = Constants(*state);
      fragment.constantCount = fragmentConstants.size();
      fragment.constants = fragmentConstants.data();
      const Json& list = Need(*state, "targets");
      blends.reserve(list.Size());
      for (const Json& item : list.items) {
        wgpu::ColorTargetState target;
        if (item.IsObject()) {
          Only(item, {"format", "blend", "writeMask"});
          target.format = FromWord<wgpu::TextureFormat>(Need(item, "format").Text());
          target.writeMask = static_cast<wgpu::ColorWriteMask>(Uint(item, "writeMask", 15));
          if (const Json* blend = item.Find("blend")) {
            Only(*blend, {"color", "alpha"});
            blends.push_back({Blend(Need(*blend, "color")), Blend(Need(*blend, "alpha"))});
            target.blend = &blends.back();
          }
        }
        targets.push_back(target);
      }
      fragment.targetCount = targets.size();
      fragment.targets = targets.data();
      pipeline.fragment = &fragment;
    }
    renderPipelines_[op.At(1).Uint()] = device_.CreateRenderPipeline(&pipeline);
  }

  void CreateComputePipeline(const Json& op) {
    const Json& from = op.At(2);
    Only(from, {"label", "layout", "compute"});
    const Json& compute = Need(from, "compute");
    Only(compute, {"module", "entryPoint", "constants"});
    const auto constants = Constants(compute);
    wgpu::ComputePipelineDescriptor pipeline;
    pipeline.label = Label(from);
    pipeline.layout = LayoutOf(from);
    pipeline.compute.module = Get(shaders_, IdOf(Need(compute, "module")));
    if (const Json* entry = compute.Find("entryPoint")) pipeline.compute.entryPoint = wgpu::StringView(entry->Text());
    pipeline.compute.constantCount = constants.size();
    pipeline.compute.constants = constants.data();
    computePipelines_[op.At(1).Uint()] = device_.CreateComputePipeline(&pipeline);
  }

  void GetBindGroupLayout(const Json& op) {
    const uint32_t pipeline = op.At(2).Uint();
    const uint32_t index = op.At(3).Uint();
    const auto render = renderPipelines_.find(pipeline);
    bindGroupLayouts_[op.At(1).Uint()] =
        render != renderPipelines_.end()
            ? render->second.GetBindGroupLayout(index)
            : Get(computePipelines_, pipeline).GetBindGroupLayout(index);
  }

  void Destroy(const Json& op) {
    const uint32_t id = op.At(1).Uint();
    if (const auto texture = textures_.find(id); texture != textures_.end()) texture->second.Destroy();
    else Get(buffers_, id).Destroy();
  }

  // --- Uploads ---

  void MapWrite(const Json& op) {
    wgpu::Buffer& buffer = Get(buffers_, op.At(1).Uint());
    if (buffer.GetMapState() != wgpu::BufferMapState::Mapped) {
      bool done = false;
      bool mapped = false;
      buffer.MapAsync(wgpu::MapMode::Write, 0, wgpu::kWholeMapSize,
                      wgpu::CallbackMode::AllowProcessEvents,
                      [&](wgpu::MapAsyncStatus status, wgpu::StringView) {
                        mapped = status == wgpu::MapAsyncStatus::Success;
                        done = true;
                      });
      WaitFor([&] { return done; });
      if (!mapped) throw std::runtime_error("a staging buffer did not map");
    }
    auto* bytes = static_cast<uint8_t*>(buffer.GetMappedRange());
    for (const Json& write : op.At(2).items) {
      size_t size = 0;
      const uint8_t* from = Blob(write.At(1), size);
      std::memcpy(bytes + write.At(0).Uint64(), from, size);
    }
    buffer.Unmap();
  }

  void WriteBuffer(const Json& op) {
    size_t size = 0;
    const uint8_t* bytes = Blob(op.At(3), size);
    queue_.WriteBuffer(Get(buffers_, op.At(1).Uint()), op.At(2).Uint64(), bytes, size);
  }

  wgpu::TexelCopyTextureInfo TextureSide(const Json& from) {
    Only(from, {"texture", "mipLevel", "origin", "aspect", "premultipliedAlpha"});
    wgpu::TexelCopyTextureInfo side;
    side.texture = Get(textures_, IdOf(Need(from, "texture")));
    side.mipLevel = Uint(from, "mipLevel", 0);
    side.origin = Origin(from.Find("origin"));
    side.aspect = Word(from, "aspect", wgpu::TextureAspect::All);
    return side;
  }

  static wgpu::TexelCopyBufferLayout Layout(const Json& from) {
    wgpu::TexelCopyBufferLayout layout;
    layout.offset = Uint64(from, "offset", 0);
    layout.bytesPerRow = Uint(from, "bytesPerRow", wgpu::kCopyStrideUndefined);
    layout.rowsPerImage = Uint(from, "rowsPerImage", wgpu::kCopyStrideUndefined);
    return layout;
  }

  wgpu::TexelCopyBufferInfo BufferSide(const Json& from) {
    Only(from, {"buffer", "offset", "bytesPerRow", "rowsPerImage"});
    wgpu::TexelCopyBufferInfo side;
    side.buffer = Get(buffers_, IdOf(Need(from, "buffer")));
    side.layout = Layout(from);
    return side;
  }

  void WriteTexture(const Json& op) {
    size_t size = 0;
    const uint8_t* bytes = Blob(op.At(2), size);
    const wgpu::TexelCopyTextureInfo destination = TextureSide(op.At(1));
    const wgpu::TexelCopyBufferLayout layout = Layout(op.At(3));
    const wgpu::Extent3D extent = Extent(op.At(4));
    queue_.WriteTexture(&destination, bytes, size, &layout, &extent);
  }

  // --- Encoders ---

  void CreateCommandEncoder(const Json& op) {
    encoders_[op.At(1).Uint()] = device_.CreateCommandEncoder();
  }

  void Finish(const Json& op) {
    commands_[op.At(1).Uint()] = Get(encoders_, op.At(2).Uint()).Finish();
  }

  void Submit(const Json& op) {
    std::vector<wgpu::CommandBuffer> buffers;
    for (const Json& id : op.At(1).items) buffers.push_back(Get(commands_, id.Uint()));
    queue_.Submit(buffers.size(), buffers.data());
    instance_.ProcessEvents();
  }

  void BeginRenderPass(const Json& op) {
    const Json& from = op.At(3);
    Only(from, {"label", "colorAttachments", "depthStencilAttachment"});
    OpenPass open;
    open.encoder = op.At(2).Uint();
    std::vector<wgpu::RenderPassColorAttachment> colors;
    for (const Json& item : Need(from, "colorAttachments").items) {
      wgpu::RenderPassColorAttachment color;
      if (item.IsObject()) {
        Only(item, {"view", "resolveTarget", "depthSlice", "loadOp", "storeOp", "clearValue"});
        const uint32_t view = IdOf(Need(item, "view"));
        color.view = Get(views_, view);
        if (const Json* resolve = item.Find("resolveTarget")) {
          color.resolveTarget = Get(views_, IdOf(*resolve));
          open.stored.push_back(Get(shows_, IdOf(*resolve)));
        }
        color.depthSlice = Uint(item, "depthSlice", wgpu::kDepthSliceUndefined);
        color.loadOp = FromWord<wgpu::LoadOp>(Need(item, "loadOp").Text());
        color.storeOp = FromWord<wgpu::StoreOp>(Need(item, "storeOp").Text());
        if (const Json* clear = item.Find("clearValue")) {
          const bool named = clear->IsObject();
          const auto channel = [&](const char* name, size_t i) {
            return (named ? Need(*clear, name) : clear->At(i)).Number();
          };
          color.clearValue = {channel("r", 0), channel("g", 1), channel("b", 2), channel("a", 3)};
        }
        if (color.storeOp == wgpu::StoreOp::Store && !color.resolveTarget)
          open.stored.push_back(Get(shows_, view));
      }
      colors.push_back(std::move(color));
    }
    wgpu::RenderPassDescriptor pass;
    pass.label = Label(from);
    pass.colorAttachmentCount = colors.size();
    pass.colorAttachments = colors.data();
    wgpu::RenderPassDepthStencilAttachment depth;
    if (const Json* item = from.Find("depthStencilAttachment")) {
      Only(*item, {"view", "depthLoadOp", "depthStoreOp", "depthClearValue", "depthReadOnly",
                   "stencilLoadOp", "stencilStoreOp", "stencilClearValue", "stencilReadOnly"});
      const uint32_t view = IdOf(Need(*item, "view"));
      depth.view = Get(views_, view);
      depth.depthLoadOp = Word(*item, "depthLoadOp", wgpu::LoadOp::Undefined);
      depth.depthStoreOp = Word(*item, "depthStoreOp", wgpu::StoreOp::Undefined);
      depth.depthClearValue =
          Float(*item, "depthClearValue", std::numeric_limits<float>::quiet_NaN());
      depth.depthReadOnly = Flag(*item, "depthReadOnly");
      depth.stencilLoadOp = Word(*item, "stencilLoadOp", wgpu::LoadOp::Undefined);
      depth.stencilStoreOp = Word(*item, "stencilStoreOp", wgpu::StoreOp::Undefined);
      depth.stencilClearValue = Uint(*item, "stencilClearValue", 0);
      depth.stencilReadOnly = Flag(*item, "stencilReadOnly");
      if (depth.depthStoreOp == wgpu::StoreOp::Store) open.stored.push_back(Get(shows_, view));
      pass.depthStencilAttachment = &depth;
    }
    const uint32_t id = op.At(1).Uint();
    renderPasses_[id] = Get(encoders_, open.encoder).BeginRenderPass(&pass);
    openPasses_[id] = std::move(open);
  }

  void BeginComputePass(const Json& op) {
    Only(op.At(3), {"label"});
    wgpu::ComputePassDescriptor pass;
    pass.label = Label(op.At(3));
    computePasses_[op.At(1).Uint()] = Get(encoders_, op.At(2).Uint()).BeginComputePass(&pass);
  }

  void End(const Json& op) {
    const uint32_t id = op.At(1).Uint();
    if (const auto compute = computePasses_.find(id); compute != computePasses_.end()) {
      compute->second.End();
      return;
    }
    Get(renderPasses_, id).End();
    if (!options_.onTarget) return;
    // The pass runs now, so that its targets can be read before the next one changes them.
    const OpenPass& open = Get(openPasses_, id);
    wgpu::CommandEncoder& encoder = Get(encoders_, open.encoder);
    const wgpu::CommandBuffer commands = encoder.Finish();
    queue_.Submit(1, &commands);
    for (const ViewOf& view : open.stored) options_.onTarget(id, Read(view));
    encoder = device_.CreateCommandEncoder();
  }

  void SetPipeline(const Json& op) {
    const uint32_t pass = op.At(1).Uint();
    const uint32_t pipeline = IdOf(op.At(2));
    if (const auto compute = computePasses_.find(pass); compute != computePasses_.end())
      compute->second.SetPipeline(Get(computePipelines_, pipeline));
    else Get(renderPasses_, pass).SetPipeline(Get(renderPipelines_, pipeline));
  }

  void SetBindGroup(const Json& op) {
    const uint32_t pass = op.At(1).Uint();
    const uint32_t index = op.At(2).Uint();
    const uint32_t id = op.At(3).Uint();
    const wgpu::BindGroup group = id ? Get(bindGroups_, id) : nullptr;
    std::vector<uint32_t> offsets;
    for (const Json& offset : op.At(4).items) offsets.push_back(offset.Uint());
    if (const auto compute = computePasses_.find(pass); compute != computePasses_.end())
      compute->second.SetBindGroup(index, group, offsets.size(), offsets.data());
    else Get(renderPasses_, pass).SetBindGroup(index, group, offsets.size(), offsets.data());
  }

  wgpu::RenderPassEncoder& Pass(const Json& op) { return Get(renderPasses_, op.At(1).Uint()); }
  /** The call's argument at `index` as a number, or `otherwise` when the page left it out. */
  static uint64_t Argument(const Json& op, size_t index, uint64_t otherwise) {
    return index < op.Size() ? op.At(index).Uint64() : otherwise;
  }

  void SetVertexBuffer(const Json& op) {
    Pass(op).SetVertexBuffer(op.At(2).Uint(), Get(buffers_, IdOf(op.At(3))), Argument(op, 4, 0),
                             Argument(op, 5, wgpu::kWholeSize));
  }
  void SetIndexBuffer(const Json& op) {
    Pass(op).SetIndexBuffer(Get(buffers_, IdOf(op.At(2))),
                            FromWord<wgpu::IndexFormat>(op.At(3).Text()), Argument(op, 4, 0),
                            Argument(op, 5, wgpu::kWholeSize));
  }
  void Draw(const Json& op) {
    const auto at = [&](size_t i, uint32_t otherwise) {
      return static_cast<uint32_t>(Argument(op, i, otherwise));
    };
    Pass(op).Draw(at(2, 0), at(3, 1), at(4, 0), at(5, 0));
  }
  void DrawIndexed(const Json& op) {
    const auto at = [&](size_t i, uint32_t otherwise) {
      return static_cast<uint32_t>(Argument(op, i, otherwise));
    };
    const int32_t base = op.Size() > 5 ? static_cast<int32_t>(op.At(5).Number()) : 0;
    Pass(op).DrawIndexed(at(2, 0), at(3, 1), at(4, 0), base, at(6, 0));
  }
  void DrawIndirect(const Json& op) {
    Pass(op).DrawIndirect(Get(buffers_, IdOf(op.At(2))), op.At(3).Uint64());
  }
  void DrawIndexedIndirect(const Json& op) {
    Pass(op).DrawIndexedIndirect(Get(buffers_, IdOf(op.At(2))), op.At(3).Uint64());
  }
  void SetViewport(const Json& op) {
    const auto at = [&](size_t i) { return static_cast<float>(op.At(i).Number()); };
    Pass(op).SetViewport(at(2), at(3), at(4), at(5), at(6), at(7));
  }
  void SetScissorRect(const Json& op) {
    Pass(op).SetScissorRect(op.At(2).Uint(), op.At(3).Uint(), op.At(4).Uint(), op.At(5).Uint());
  }
  void DispatchWorkgroups(const Json& op) {
    Get(computePasses_, op.At(1).Uint())
        .DispatchWorkgroups(op.At(2).Uint(), static_cast<uint32_t>(Argument(op, 3, 1)),
                            static_cast<uint32_t>(Argument(op, 4, 1)));
  }
  void DispatchWorkgroupsIndirect(const Json& op) {
    Get(computePasses_, op.At(1).Uint())
        .DispatchWorkgroupsIndirect(Get(buffers_, IdOf(op.At(2))), op.At(3).Uint64());
  }

  void CopyBufferToBuffer(const Json& op) {
    Get(encoders_, op.At(1).Uint())
        .CopyBufferToBuffer(Get(buffers_, IdOf(op.At(2))), op.At(3).Uint64(),
                            Get(buffers_, IdOf(op.At(4))), op.At(5).Uint64(), op.At(6).Uint64());
  }
  void CopyBufferToTexture(const Json& op) {
    const auto source = BufferSide(op.At(2));
    const auto destination = TextureSide(op.At(3));
    const auto extent = Extent(op.At(4));
    Get(encoders_, op.At(1).Uint()).CopyBufferToTexture(&source, &destination, &extent);
  }
  void CopyTextureToBuffer(const Json& op) {
    const auto source = TextureSide(op.At(2));
    const auto destination = BufferSide(op.At(3));
    const auto extent = Extent(op.At(4));
    Get(encoders_, op.At(1).Uint()).CopyTextureToBuffer(&source, &destination, &extent);
  }
  void CopyTextureToTexture(const Json& op) {
    const auto source = TextureSide(op.At(2));
    const auto destination = TextureSide(op.At(3));
    const auto extent = Extent(op.At(4));
    Get(encoders_, op.At(1).Uint()).CopyTextureToTexture(&source, &destination, &extent);
  }
  void ClearBuffer(const Json& op) {
    Get(encoders_, op.At(1).Uint())
        .ClearBuffer(Get(buffers_, IdOf(op.At(2))), Argument(op, 3, 0),
                     Argument(op, 4, wgpu::kWholeSize));
  }

  /** Waits for the GPU and reads one level of a texture back. */
  Image Read(const ViewOf& view) const {
    Image image;
    image.format = view.texture.GetFormat();
    image.width = std::max(1u, view.texture.GetWidth() >> view.mipLevel);
    image.height = std::max(1u, view.texture.GetHeight() >> view.mipLevel);
    const uint32_t tight = image.width * TexelBytes(image.format);
    const uint32_t row = (tight + 255) / 256 * 256;

    wgpu::BufferDescriptor descriptor;
    descriptor.size = uint64_t{row} * image.height;
    descriptor.usage = wgpu::BufferUsage::CopyDst | wgpu::BufferUsage::MapRead;
    const wgpu::Buffer buffer = device_.CreateBuffer(&descriptor);
    wgpu::TexelCopyTextureInfo source;
    source.texture = view.texture;
    source.mipLevel = view.mipLevel;
    source.origin = {0, 0, view.layer};
    wgpu::TexelCopyBufferInfo destination;
    destination.buffer = buffer;
    destination.layout.bytesPerRow = row;
    destination.layout.rowsPerImage = image.height;
    const wgpu::Extent3D extent = {image.width, image.height, 1};
    const wgpu::CommandEncoder encoder = device_.CreateCommandEncoder();
    encoder.CopyTextureToBuffer(&source, &destination, &extent);
    const wgpu::CommandBuffer commands = encoder.Finish();
    queue_.Submit(1, &commands);

    bool done = false;
    wgpu::MapAsyncStatus mapped = wgpu::MapAsyncStatus::Error;
    buffer.MapAsync(wgpu::MapMode::Read, 0, descriptor.size, wgpu::CallbackMode::AllowProcessEvents,
                    [&](wgpu::MapAsyncStatus status, wgpu::StringView) {
                      mapped = status;
                      done = true;
                    });
    WaitFor([&] { return done; });
    if (mapped != wgpu::MapAsyncStatus::Success) throw std::runtime_error("a readback did not map");
    const auto* bytes = static_cast<const uint8_t*>(buffer.GetConstMappedRange(0, descriptor.size));
    image.bytes.resize(size_t{tight} * image.height);
    for (uint32_t y = 0; y < image.height; y++)
      std::memcpy(image.bytes.data() + size_t{y} * tight, bytes + size_t{y} * row, tight);
    buffer.Unmap();
    return image;
  }

  using Call = void (Replay::*)(const Json&);
  static const std::unordered_map<std::string, Call> calls_;

  wgpu::Instance instance_;
  const Record& record_;
  const ReplayOptions& options_;
  std::vector<std::pair<uint64_t, uint64_t>> places_;
  size_t line_ = 0;
  bool frameDone_ = false;
  ReplayResult result_;
  wgpu::Device device_;
  wgpu::Queue queue_;
  Table<wgpu::Buffer> buffers_;
  Table<wgpu::Texture> textures_;
  Table<wgpu::TextureView> views_;
  Table<ViewOf> shows_;
  Table<wgpu::Sampler> samplers_;
  Table<wgpu::ShaderModule> shaders_;
  Table<wgpu::BindGroupLayout> bindGroupLayouts_;
  Table<wgpu::PipelineLayout> pipelineLayouts_;
  Table<wgpu::BindGroup> bindGroups_;
  Table<wgpu::RenderPipeline> renderPipelines_;
  Table<wgpu::ComputePipeline> computePipelines_;
  Table<wgpu::CommandEncoder> encoders_;
  Table<wgpu::CommandBuffer> commands_;
  Table<wgpu::RenderPassEncoder> renderPasses_;
  Table<OpenPass> openPasses_;
  Table<wgpu::ComputePassEncoder> computePasses_;
};

const std::unordered_map<std::string, Replay::Call> Replay::calls_ = {
    {"device", &Replay::Device},
    {"configure", &Replay::Configure},
    {"canvasTexture", &Replay::CanvasTexture},
    {"present", &Replay::Present},
    {"createBuffer", &Replay::CreateBuffer},
    {"createTexture", &Replay::CreateTexture},
    {"createView", &Replay::CreateView},
    {"createSampler", &Replay::CreateSampler},
    {"createShaderModule", &Replay::CreateShaderModule},
    {"createBindGroupLayout", &Replay::CreateBindGroupLayout},
    {"createPipelineLayout", &Replay::CreatePipelineLayout},
    {"createBindGroup", &Replay::CreateBindGroup},
    {"createRenderPipeline", &Replay::CreateRenderPipeline},
    {"createComputePipeline", &Replay::CreateComputePipeline},
    {"getBindGroupLayout", &Replay::GetBindGroupLayout},
    {"destroy", &Replay::Destroy},
    {"mapWrite", &Replay::MapWrite},
    {"writeBuffer", &Replay::WriteBuffer},
    {"writeTexture", &Replay::WriteTexture},
    {"createCommandEncoder", &Replay::CreateCommandEncoder},
    {"finish", &Replay::Finish},
    {"submit", &Replay::Submit},
    {"beginRenderPass", &Replay::BeginRenderPass},
    {"beginComputePass", &Replay::BeginComputePass},
    {"end", &Replay::End},
    {"setPipeline", &Replay::SetPipeline},
    {"setBindGroup", &Replay::SetBindGroup},
    {"setVertexBuffer", &Replay::SetVertexBuffer},
    {"setIndexBuffer", &Replay::SetIndexBuffer},
    {"draw", &Replay::Draw},
    {"drawIndexed", &Replay::DrawIndexed},
    {"drawIndirect", &Replay::DrawIndirect},
    {"drawIndexedIndirect", &Replay::DrawIndexedIndirect},
    {"setViewport", &Replay::SetViewport},
    {"setScissorRect", &Replay::SetScissorRect},
    {"dispatchWorkgroups", &Replay::DispatchWorkgroups},
    {"dispatchWorkgroupsIndirect", &Replay::DispatchWorkgroupsIndirect},
    {"copyBufferToBuffer", &Replay::CopyBufferToBuffer},
    {"copyBufferToTexture", &Replay::CopyBufferToTexture},
    {"copyTextureToBuffer", &Replay::CopyTextureToBuffer},
    {"copyTextureToTexture", &Replay::CopyTextureToTexture},
    {"clearBuffer", &Replay::ClearBuffer},
};

std::string Quoted(std::string_view text) {
  std::string out = "\"";
  for (const char c : text) {
    if (c == '"' || c == '\\') out += '\\';
    out += static_cast<unsigned char>(c) < 0x20 ? ' ' : c;
  }
  return out + '"';
}

}  // namespace

ReplayResult RunReplay(const wgpu::Instance& instance, const Record& record,
                       const ReplayOptions& options) {
  return Replay(instance, record, options).Run();
}

Counts RecordedCalls(std::string_view meta) {
  Counts calls;
  const Json root = Json::Parse(meta);
  for (const auto& [name, count] : Need(Need(Need(root, "counts"), "frame"), "calls").fields)
    calls[name] = count.Uint();
  return calls;
}

std::string CountsJson(const Counts& counts) {
  const auto sum = [&](std::initializer_list<const char*> names) {
    uint32_t total = 0;
    for (const char* name : names)
      if (const auto found = counts.find(name); found != counts.end()) total += found->second;
    return std::to_string(total);
  };
  std::string calls;
  for (const auto& [name, count] : counts)
    calls += (calls.empty() ? "" : ",") + Quoted(name) + ':' + std::to_string(count);
  return "{\"draws\":" + sum({"draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect"}) +
         ",\"dispatches\":" + sum({"dispatchWorkgroups", "dispatchWorkgroupsIndirect"}) +
         ",\"renderPasses\":" + sum({"beginRenderPass"}) +
         ",\"computePasses\":" + sum({"beginComputePass"}) + ",\"submits\":" + sum({"submit"}) +
         ",\"calls\":{" + calls + "}}";
}

std::string DescribeAdapter(const wgpu::Adapter& adapter) {
  wgpu::AdapterInfo info;
  adapter.GetInfo(&info);
  const auto text = [](const wgpu::StringView& view) { return Quoted(std::string_view(view)); };
  std::string features;
  using Name = wgpu::FeatureName;
  const std::pair<Name, const char*> known[] = {
      {Name::RG11B10UfloatRenderable, "rg11b10ufloat-renderable"},
      {Name::TextureCompressionETC2, "texture-compression-etc2"},
      {Name::TextureCompressionASTC, "texture-compression-astc"},
      {Name::TextureCompressionBC, "texture-compression-bc"},
      {Name::ShaderF16, "shader-f16"},
      {Name::TimestampQuery, "timestamp-query"},
      {Name::IndirectFirstInstance, "indirect-first-instance"},
      {Name::Float32Filterable, "float32-filterable"},
  };
  for (const auto& [feature, name] : known)
    if (adapter.HasFeature(feature)) features += (features.empty() ? "" : ",") + Quoted(name);
  return "{\"vendor\":" + text(info.vendor) + ",\"architecture\":" + text(info.architecture) +
         ",\"device\":" + text(info.device) + ",\"driver\":" + text(info.description) +
         ",\"backend\":" + std::to_string(static_cast<uint32_t>(info.backendType)) +
         ",\"type\":" + std::to_string(static_cast<uint32_t>(info.adapterType)) +
         ",\"features\":[" + features + "]}";
}
