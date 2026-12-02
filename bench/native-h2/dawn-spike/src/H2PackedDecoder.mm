#include "H2PackedDecoder.h"

#include <algorithm>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <string_view>

namespace {

uint64_t NowNs() {
  return clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
}

WGPUTextureFormat ParseTextureFormat(std::string_view text) {
  if (text == "rgba8unorm") return WGPUTextureFormat_RGBA8Unorm;
  if (text == "rgba8unorm-srgb") return WGPUTextureFormat_RGBA8UnormSrgb;
  if (text == "bgra8unorm") return WGPUTextureFormat_BGRA8Unorm;
  if (text == "bgra8unorm-srgb") return WGPUTextureFormat_BGRA8UnormSrgb;
  if (text == "rgba16float") return WGPUTextureFormat_RGBA16Float;
  if (text == "rgba32float") return WGPUTextureFormat_RGBA32Float;
  if (text == "rgba16uint") return WGPUTextureFormat_RGBA16Uint;
  if (text == "rgba16sint") return WGPUTextureFormat_RGBA16Sint;
  if (text == "rg16float") return WGPUTextureFormat_RG16Float;
  if (text == "rg32float") return WGPUTextureFormat_RG32Float;
  if (text == "rg8unorm") return WGPUTextureFormat_RG8Unorm;
  if (text == "r32uint") return WGPUTextureFormat_R32Uint;
  if (text == "r32sint") return WGPUTextureFormat_R32Sint;
  if (text == "r32float") return WGPUTextureFormat_R32Float;
  if (text == "r16float") return WGPUTextureFormat_R16Float;
  if (text == "r8unorm") return WGPUTextureFormat_R8Unorm;
  if (text == "depth16unorm") return WGPUTextureFormat_Depth16Unorm;
  if (text == "depth24plus") return WGPUTextureFormat_Depth24Plus;
  if (text == "depth24plus-stencil8") return WGPUTextureFormat_Depth24PlusStencil8;
  if (text == "depth32float") return WGPUTextureFormat_Depth32Float;
  if (text == "depth32float-stencil8") return WGPUTextureFormat_Depth32FloatStencil8;
  return WGPUTextureFormat_Undefined;
}

WGPUTextureDimension ParseTextureDimension(std::string_view text) {
  if (text == "1d") return WGPUTextureDimension_1D;
  if (text == "3d") return WGPUTextureDimension_3D;
  return WGPUTextureDimension_2D;
}

WGPUAddressMode ParseAddressMode(std::string_view text) {
  if (text == "repeat") return WGPUAddressMode_Repeat;
  if (text == "mirror-repeat") return WGPUAddressMode_MirrorRepeat;
  return WGPUAddressMode_ClampToEdge;
}

WGPUFilterMode ParseFilterMode(std::string_view text) {
  return text == "linear" ? WGPUFilterMode_Linear : WGPUFilterMode_Nearest;
}

WGPUMipmapFilterMode ParseMipmapFilterMode(std::string_view text) {
  return text == "linear" ? WGPUMipmapFilterMode_Linear : WGPUMipmapFilterMode_Nearest;
}

WGPUCompareFunction ParseCompareFunction(std::string_view text) {
  if (text == "never") return WGPUCompareFunction_Never;
  if (text == "less") return WGPUCompareFunction_Less;
  if (text == "equal") return WGPUCompareFunction_Equal;
  if (text == "less-equal") return WGPUCompareFunction_LessEqual;
  if (text == "greater") return WGPUCompareFunction_Greater;
  if (text == "greater-equal") return WGPUCompareFunction_GreaterEqual;
  if (text == "always") return WGPUCompareFunction_Always;
  return WGPUCompareFunction_Undefined;
}

}  // namespace

/// Reads the packed words for one call. Every scalar read adds one field; a
/// string adds two and an optional string adds its presence word; a sample
/// adds one. These are the bundle's counting rules.
class H2FieldReader {
 public:
  H2FieldReader(const uint32_t *words, uint32_t wordCount)
      : words_(words), at_(words + 2), end_(words + 2 + wordCount) {}

  bool Done() const { return at_ == end_; }
  bool Overflow() const { return overflow_; }
  uint32_t Fields() const { return fields_; }

  uint32_t U32() {
    fields_++;
    return Word();
  }

  int32_t I32() {
    fields_++;
    return static_cast<int32_t>(Word());
  }

  float F32() {
    fields_++;
    uint32_t bits = Word();
    float value;
    memcpy(&value, &bits, sizeof(value));
    return value;
  }

  double F64() {
    fields_++;
    uint64_t low = Word();
    uint64_t high = Word();
    uint64_t bits = low | (high << 32);
    double value;
    memcpy(&value, &bits, sizeof(value));
    return value;
  }

  bool Bool() {
    fields_++;
    return Word() != 0;
  }

  bool Presence() {
    fields_++;
    return Word() != 0;
  }

  uint32_t Count() {
    fields_++;
    return Word();
  }

  std::string_view String() {
    fields_ += 2;
    uint32_t length = Word();
    if (length > Remaining()) {
      overflow_ = true;
      at_ = end_;
      return {};
    }
    text_.clear();
    text_.reserve(std::max<uint32_t>(length, 32));
    for (uint32_t index = 0; index < length; index++) {
      uint32_t unit = *at_++;
      if (unit >= 0xD800 && unit <= 0xDBFF && index + 1 < length) {
        uint32_t low = *at_++;
        index++;
        if (low >= 0xDC00 && low <= 0xDFFF) {
          AppendCodePoint(0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00));
        } else {
          AppendCodePoint(0xFFFD);
          AppendCodePoint(low);
        }
      } else {
        AppendCodePoint(unit);
      }
    }
    return text_;
  }

  bool OptionalString(std::string_view &out) {
    if (!Presence()) {
      out = {};
      return false;
    }
    out = String();
    return true;
  }

  void Sample() {
    fields_++;
    uint32_t words = Word();
    if (words > Remaining()) {
      overflow_ = true;
      at_ = end_;
      return;
    }
    at_ += words;
  }

 private:
  uint32_t Word() {
    if (at_ >= end_) {
      overflow_ = true;
      return 0;
    }
    return *at_++;
  }

  size_t Remaining() const { return static_cast<size_t>(end_ - at_); }

  void AppendCodePoint(uint32_t codePoint) {
    if (codePoint < 0x80) {
      text_.push_back(static_cast<char>(codePoint));
    } else if (codePoint < 0x800) {
      text_.push_back(static_cast<char>(0xC0 | (codePoint >> 6)));
      text_.push_back(static_cast<char>(0x80 | (codePoint & 0x3F)));
    } else if (codePoint < 0x10000) {
      text_.push_back(static_cast<char>(0xE0 | (codePoint >> 12)));
      text_.push_back(static_cast<char>(0x80 | ((codePoint >> 6) & 0x3F)));
      text_.push_back(static_cast<char>(0x80 | (codePoint & 0x3F)));
    } else {
      text_.push_back(static_cast<char>(0xF0 | (codePoint >> 18)));
      text_.push_back(static_cast<char>(0x80 | ((codePoint >> 12) & 0x3F)));
      text_.push_back(static_cast<char>(0x80 | ((codePoint >> 6) & 0x3F)));
      text_.push_back(static_cast<char>(0x80 | (codePoint & 0x3F)));
    }
  }

  const uint32_t *words_;
  const uint32_t *at_;
  const uint32_t *end_;
  uint32_t fields_ = 0;
  bool overflow_ = false;
  std::string text_;
};

H2PackedDecoder::H2PackedDecoder(WGPUDevice device, WGPUQueue queue, H2HandleTable *handles,
                                 H2DecodeLog log)
    : device_(device), queue_(queue), handles_(handles), log_(log) {}

namespace {

void AddStats(H2DecodeStats &total, const H2DecodeStats &frame) {
  total.calls += frame.calls;
  total.fields += frame.fields;
  total.bytes += frame.bytes;
  total.word0Errors += frame.word0Errors;
  total.payloadErrors += frame.payloadErrors;
  total.unknownOps += frame.unknownOps;
  total.overflowErrors += frame.overflowErrors;
  total.createFailures += frame.createFailures;
  total.samplerCompareSkips += frame.samplerCompareSkips;
  total.bufferRefs += frame.bufferRefs;
  total.bufferUnique += frame.bufferUnique;
  total.bufferAmbiguous += frame.bufferAmbiguous;
  total.bufferNone += frame.bufferNone;
  total.textureRefs += frame.textureRefs;
  total.textureUnique += frame.textureUnique;
  total.textureAmbiguous += frame.textureAmbiguous;
  total.textureNone += frame.textureNone;
  total.samplerRefs += frame.samplerRefs;
  total.samplerUnique += frame.samplerUnique;
  total.samplerAmbiguous += frame.samplerAmbiguous;
  total.samplerNone += frame.samplerNone;
  total.pipelineRefs += frame.pipelineRefs;
  total.pipelineUnique += frame.pipelineUnique;
  total.pipelineAmbiguous += frame.pipelineAmbiguous;
  total.pipelineNone += frame.pipelineNone;
  total.bindGroupRefs += frame.bindGroupRefs;
  total.bindGroupUnique += frame.bindGroupUnique;
  total.bindGroupAmbiguous += frame.bindGroupAmbiguous;
  total.bindGroupNone += frame.bindGroupNone;
  total.bindGroupEntries += frame.bindGroupEntries;
  total.bindGroupLayoutEntries += frame.bindGroupLayoutEntries;
  total.bindGroupLayoutAmbiguous += frame.bindGroupLayoutAmbiguous;
  total.frameCreates += frame.frameCreates;
  for (int op = 0; op < 64; op++) {
    total.opCounts[op] += frame.opCounts[op];
  }
}

}  // namespace

void H2PackedDecoder::Log(const char *format, ...) const {
  if (log_ == nullptr) {
    return;
  }
  char buffer[1024];
  va_list arguments;
  va_start(arguments, format);
  vsnprintf(buffer, sizeof(buffer), format, arguments);
  va_end(arguments);
  log_(buffer);
}

bool H2PackedDecoder::LoadTrace(NSString *path, NSError **error) {
  NSData *data = [NSData dataWithContentsOfFile:path options:0 error:error];
  if (data == nil) {
    return false;
  }
  if (data.length < 7 * sizeof(uint32_t)) {
    if (error != nullptr) {
      *error = [NSError errorWithDomain:@"H2Decode" code:1
                               userInfo:@{NSLocalizedDescriptionKey: @"the trace header is truncated"}];
    }
    return false;
  }

  uint32_t header[7];
  memcpy(header, data.bytes, sizeof(header));
  if (memcmp(header, "H2PT", 4) != 0 || header[1] != 2) {
    if (error != nullptr) {
      *error = [NSError errorWithDomain:@"H2Decode" code:2
                               userInfo:@{NSLocalizedDescriptionKey: @"the trace version is not 2"}];
    }
    return false;
  }

  const uint32_t setupCount = header[2];
  const uint32_t frameCount = header[3];
  const uint32_t totalCount = header[4];
  expectedFrameFields_ = header[5];
  expectedFrameBytes_ = header[6];
  if (setupCount + frameCount != totalCount) {
    if (error != nullptr) {
      *error = [NSError errorWithDomain:@"H2Decode" code:3
                               userInfo:@{NSLocalizedDescriptionKey: @"the trace call counts do not add up"}];
    }
    return false;
  }

  const size_t payloadBytes = data.length - sizeof(header);
  if (payloadBytes % sizeof(uint32_t) != 0) {
    if (error != nullptr) {
      *error = [NSError errorWithDomain:@"H2Decode" code:4
                               userInfo:@{NSLocalizedDescriptionKey: @"the trace payload is not word aligned"}];
    }
    return false;
  }
  storage_.resize(payloadBytes / sizeof(uint32_t));
  memcpy(storage_.data(), static_cast<const uint8_t *>(data.bytes) + sizeof(header), payloadBytes);

  setupCalls_.clear();
  frameCalls_.clear();
  size_t at = 0;
  for (uint32_t index = 0; index < totalCount; index++) {
    if (at + 2 > storage_.size()) {
      if (error != nullptr) {
        *error = [NSError errorWithDomain:@"H2Decode" code:5
                                 userInfo:@{NSLocalizedDescriptionKey: @"a trace call header is truncated"}];
      }
      return false;
    }
    H2PackedCall call;
    call.op = storage_[at];
    call.wordCount = storage_[at + 1];
    if (at + 2 + call.wordCount > storage_.size()) {
      if (error != nullptr) {
        *error = [NSError errorWithDomain:@"H2Decode" code:6
                                 userInfo:@{NSLocalizedDescriptionKey: @"a trace call payload is truncated"}];
      }
      return false;
    }
    call.words = storage_.data() + at;
    if (index < setupCount) {
      setupCalls_.push_back(call);
    } else {
      frameCalls_.push_back(call);
    }
    at += 2 + call.wordCount;
  }
  if (at != storage_.size() || setupCalls_.size() != setupCount || frameCalls_.size() != frameCount) {
    if (error != nullptr) {
      *error = [NSError errorWithDomain:@"H2Decode" code:7
                               userInfo:@{NSLocalizedDescriptionKey: @"the trace has trailing or missing words"}];
    }
    return false;
  }
  return true;
}

uint32_t H2PackedDecoder::FirstBufferId() const {
  return handles_ == nullptr ? 0 : handles_->FirstOfKind(H2HandleKind::Buffer);
}

bool H2PackedDecoder::RunSetup(NSError **error) {
  (void)error;
  setupStats_ = H2DecodeStats();
  setupCreateMs_ = 0;
  const uint64_t start = NowNs();
  for (const H2PackedCall &call : setupCalls_) {
    DecodeCall(call, true, setupStats_);
  }
  const double totalMs = static_cast<double>(NowNs() - start) / 1.0e6;
  setupTotalMs_ = totalMs;
  setupDecodeMs_ = std::max(0.0, totalMs - setupCreateMs_);
  return setupStats_.word0Errors == 0 && setupStats_.payloadErrors == 0 &&
         setupStats_.unknownOps == 0 && setupStats_.createFailures == 0;
}

void H2PackedDecoder::RunFrames(uint32_t warmupFrames,
                                uint32_t measuredFrames,
                                uint32_t repeats,
                                std::vector<double> *coldFrames,
                                std::vector<double> *warmFrames,
                                H2DecodeStats *stats) {
  coldFrames->clear();
  warmFrames->clear();
  *stats = H2DecodeStats();

  H2DecodeStats coldStats;
  uint64_t start = NowNs();
  for (const H2PackedCall &call : frameCalls_) {
    DecodeCall(call, false, coldStats);
  }
  coldFrames->push_back(static_cast<double>(NowNs() - start) / 1.0e6);

  for (uint32_t repeat = 0; repeat < repeats; repeat++) {
    H2DecodeStats warmupStats;
    for (uint32_t frame = 0; frame < warmupFrames; frame++) {
      for (const H2PackedCall &call : frameCalls_) {
        DecodeCall(call, false, warmupStats);
      }
    }
    for (uint32_t frame = 0; frame < measuredFrames; frame++) {
      H2DecodeStats frameStats;
      start = NowNs();
      for (const H2PackedCall &call : frameCalls_) {
        DecodeCall(call, false, frameStats);
      }
      warmFrames->push_back(static_cast<double>(NowNs() - start) / 1.0e6);
      AddStats(*stats, frameStats);
    }
  }
}

bool H2PackedDecoder::DecodeCall(const H2PackedCall &call, bool setup, H2DecodeStats &stats) {
  if (call.wordCount != call.words[1]) {
    stats.payloadErrors++;
    return false;
  }
  if (call.words[0] != call.op) {
    stats.word0Errors++;
    return false;
  }
  H2FieldReader reader(call.words, call.wordCount);
  if (!DecodeOp(reader, call.op, setup, stats)) {
    stats.unknownOps++;
    stats.payloadErrors++;
    return false;
  }
  if (reader.Overflow()) {
    stats.overflowErrors++;
    stats.payloadErrors++;
    return false;
  }
  if (!reader.Done()) {
    stats.payloadErrors++;
    return false;
  }
  stats.calls++;
  stats.fields += reader.Fields();
  stats.bytes += (static_cast<uint64_t>(call.wordCount) + 2) * 4;
  stats.opCounts[call.op & 63]++;
  return true;
}

void H2PackedDecoder::AddStandIn(H2HandleKind kind, const std::string &label, uint32_t size) {
  if (handles_ == nullptr) {
    return;
  }
  H2Handle handle;
  handle.kind = kind;
  handle.size = size;
  handle.label = label;
  handles_->Add(std::move(handle));
}

H2PackedDecoder::Resolution H2PackedDecoder::ResolveBuffer(uint32_t size, uint32_t usage,
                                                           const std::string &label) const {
  if (handles_ == nullptr) {
    return Resolution::None;
  }
  size_t matches = 0;
  for (size_t index = 1; index <= handles_->Count(); index++) {
    const H2Handle *handle = handles_->Find(static_cast<uint32_t>(index));
    if (handle == nullptr || handle->kind != H2HandleKind::Buffer) continue;
    if (handle->size != size || handle->usage != usage) continue;
    if (!label.empty() && handle->label != label) continue;
    matches++;
  }
  return matches == 0 ? Resolution::None : matches == 1 ? Resolution::Unique : Resolution::Ambiguous;
}

H2PackedDecoder::Resolution H2PackedDecoder::ResolveTexture(uint32_t width, uint32_t height,
                                                            WGPUTextureFormat format,
                                                            uint32_t sampleCount,
                                                            const std::string &label) const {
  if (handles_ == nullptr) {
    return Resolution::None;
  }
  size_t matches = 0;
  for (size_t index = 1; index <= handles_->Count(); index++) {
    const H2Handle *handle = handles_->Find(static_cast<uint32_t>(index));
    if (handle == nullptr || handle->kind != H2HandleKind::Texture) continue;
    if (handle->width != width || handle->height != height || handle->format != format) continue;
    if (sampleCount != 0 && handle->sampleCount != sampleCount) continue;
    if (!label.empty() && handle->label != label) continue;
    matches++;
  }
  return matches == 0 ? Resolution::None : matches == 1 ? Resolution::Unique : Resolution::Ambiguous;
}

H2PackedDecoder::Resolution H2PackedDecoder::ResolveSampler(const std::string &label) const {
  if (handles_ == nullptr) {
    return Resolution::None;
  }
  size_t matches = 0;
  for (size_t index = 1; index <= handles_->Count(); index++) {
    const H2Handle *handle = handles_->Find(static_cast<uint32_t>(index));
    if (handle == nullptr || handle->kind != H2HandleKind::Sampler) continue;
    if (!label.empty() && handle->label != label) continue;
    matches++;
  }
  return matches == 0 ? Resolution::None : matches == 1 ? Resolution::Unique : Resolution::Ambiguous;
}

H2PackedDecoder::Resolution H2PackedDecoder::ResolveByLabel(H2HandleKind kind,
                                                            const std::string &label) const {
  if (handles_ == nullptr) {
    return Resolution::None;
  }
  size_t matches = 0;
  for (size_t index = 1; index <= handles_->Count(); index++) {
    const H2Handle *handle = handles_->Find(static_cast<uint32_t>(index));
    if (handle == nullptr || handle->kind != kind) continue;
    if (!label.empty() && handle->label != label) continue;
    matches++;
  }
  return matches == 0 ? Resolution::None : matches == 1 ? Resolution::Unique : Resolution::Ambiguous;
}

void H2PackedDecoder::CountBufferRef(uint32_t size, uint32_t usage, const std::string &label,
                                     H2DecodeStats &stats) {
  stats.bufferRefs++;
  switch (ResolveBuffer(size, usage, label)) {
    case Resolution::Unique: stats.bufferUnique++; break;
    case Resolution::Ambiguous: stats.bufferAmbiguous++; break;
    case Resolution::None: stats.bufferNone++; break;
  }
}

void H2PackedDecoder::CountTextureRef(uint32_t width, uint32_t height, WGPUTextureFormat format,
                                      uint32_t sampleCount, const std::string &label,
                                      H2DecodeStats &stats) {
  stats.textureRefs++;
  switch (ResolveTexture(width, height, format, sampleCount, label)) {
    case Resolution::Unique: stats.textureUnique++; break;
    case Resolution::Ambiguous: stats.textureAmbiguous++; break;
    case Resolution::None: stats.textureNone++; break;
  }
}

void H2PackedDecoder::CountSamplerRef(const std::string &label, H2DecodeStats &stats) {
  stats.samplerRefs++;
  switch (ResolveSampler(label)) {
    case Resolution::Unique: stats.samplerUnique++; break;
    case Resolution::Ambiguous: stats.samplerAmbiguous++; break;
    case Resolution::None: stats.samplerNone++; break;
  }
}

void H2PackedDecoder::CountPipelineRef(H2HandleKind kind, const std::string &label,
                                       H2DecodeStats &stats) {
  stats.pipelineRefs++;
  switch (ResolveByLabel(kind, label)) {
    case Resolution::Unique: stats.pipelineUnique++; break;
    case Resolution::Ambiguous: stats.pipelineAmbiguous++; break;
    case Resolution::None: stats.pipelineNone++; break;
  }
}

void H2PackedDecoder::CountBindGroupRef(const std::string &label, H2DecodeStats &stats) {
  stats.bindGroupRefs++;
  switch (ResolveByLabel(H2HandleKind::BindGroup, label)) {
    case Resolution::Unique: stats.bindGroupUnique++; break;
    case Resolution::Ambiguous: stats.bindGroupAmbiguous++; break;
    case Resolution::None: stats.bindGroupNone++; break;
  }
}

bool H2PackedDecoder::CreateBuffer(uint32_t size, uint32_t usage, bool mappedAtCreation,
                                   const std::string &label, H2DecodeStats &stats) {
  const uint64_t before = NowNs();
  WGPUBufferDescriptor descriptor = {};
  descriptor.usage = usage;
  descriptor.size = std::max<uint32_t>(size, 4);
  descriptor.mappedAtCreation = mappedAtCreation;
  descriptor.label = WGPUStringView{label.data(), label.size()};
  WGPUBuffer buffer = wgpuDeviceCreateBuffer(device_, &descriptor);
  setupCreateMs_ += static_cast<double>(NowNs() - before) / 1.0e6;
  if (buffer == nullptr) {
    stats.createFailures++;
    Log("H2DECODE_CREATE: buffer failed size=%u usage=0x%x", size, usage);
    AddStandIn(H2HandleKind::Buffer, label, size);
    return false;
  }
  if (mappedAtCreation) {
    wgpuBufferUnmap(buffer);
  }
  H2Handle handle;
  handle.kind = H2HandleKind::Buffer;
  handle.native = buffer;
  handle.ownsNative = true;
  handle.size = size;
  handle.usage = usage;
  handle.label = label;
  handles_->Add(std::move(handle));
  return true;
}

bool H2PackedDecoder::CreateTexture(uint32_t width, uint32_t height, uint32_t depthOrArrayLayers,
                                    const std::string &format, uint32_t usage, uint32_t sampleCount,
                                    uint32_t mipLevelCount, const std::string &dimension,
                                    const std::string &label, H2DecodeStats &stats) {
  WGPUTextureFormat textureFormat = ParseTextureFormat(format);
  if (textureFormat == WGPUTextureFormat_Undefined) {
    stats.createFailures++;
    Log("H2DECODE_CREATE: unknown texture format %s", format.c_str());
    AddStandIn(H2HandleKind::Texture, label, width * height);
    return false;
  }
  const uint64_t before = NowNs();
  WGPUTextureDescriptor descriptor = {};
  descriptor.usage = usage;
  descriptor.dimension = ParseTextureDimension(dimension);
  descriptor.size = WGPUExtent3D{width, height, depthOrArrayLayers};
  descriptor.format = textureFormat;
  descriptor.mipLevelCount = std::max<uint32_t>(mipLevelCount, 1);
  descriptor.sampleCount = std::max<uint32_t>(sampleCount, 1);
  descriptor.label = WGPUStringView{label.data(), label.size()};
  WGPUTexture texture = wgpuDeviceCreateTexture(device_, &descriptor);
  setupCreateMs_ += static_cast<double>(NowNs() - before) / 1.0e6;
  if (texture == nullptr) {
    stats.createFailures++;
    Log("H2DECODE_CREATE: texture failed %ux%ux%u %s", width, height, depthOrArrayLayers,
        format.c_str());
    AddStandIn(H2HandleKind::Texture, label, width * height);
    return false;
  }
  H2Handle handle;
  handle.kind = H2HandleKind::Texture;
  handle.native = texture;
  handle.ownsNative = true;
  handle.width = width;
  handle.height = height;
  handle.depthOrArrayLayers = depthOrArrayLayers;
  handle.format = textureFormat;
  handle.sampleCount = descriptor.sampleCount;
  handle.dimension = static_cast<uint32_t>(descriptor.dimension);
  handle.label = label;
  handles_->Add(std::move(handle));
  return true;
}

bool H2PackedDecoder::CreateSampler(const std::string &addressU, const std::string &addressV,
                                    const std::string &addressW, const std::string &magFilter,
                                    const std::string &minFilter, const std::string &mipmapFilter,
                                    double lodMinClamp, double lodMaxClamp,
                                    const std::string &compare, bool comparePresent,
                                    uint32_t maxAnisotropy, const std::string &label,
                                    H2DecodeStats &stats) {
  if (comparePresent && !compare.empty()) {
    // The simulator's Metal device reports a GPU family before A9, so Dawn
    // enables its metal_disable_sampler_compare toggle. Keep a stand-in and
    // leave the device alive; a phone without that toggle can create it.
    stats.samplerCompareSkips++;
    Log("H2DECODE_SKIP: sampler compare=%s is disabled on this Metal device", compare.c_str());
    AddStandIn(H2HandleKind::Sampler, label, 0);
    return true;
  }
  const uint64_t before = NowNs();
  WGPUSamplerDescriptor descriptor = {};
  descriptor.addressModeU = ParseAddressMode(addressU);
  descriptor.addressModeV = ParseAddressMode(addressV);
  descriptor.addressModeW = ParseAddressMode(addressW);
  descriptor.magFilter = ParseFilterMode(magFilter);
  descriptor.minFilter = ParseFilterMode(minFilter);
  descriptor.mipmapFilter = ParseMipmapFilterMode(mipmapFilter);
  descriptor.lodMinClamp = static_cast<float>(lodMinClamp);
  descriptor.lodMaxClamp = static_cast<float>(lodMaxClamp);
  descriptor.compare = comparePresent ? ParseCompareFunction(compare) : WGPUCompareFunction_Undefined;
  descriptor.maxAnisotropy = std::max<uint32_t>(maxAnisotropy, 1);
  descriptor.label = WGPUStringView{label.data(), label.size()};
  WGPUSampler sampler = wgpuDeviceCreateSampler(device_, &descriptor);
  setupCreateMs_ += static_cast<double>(NowNs() - before) / 1.0e6;
  if (sampler == nullptr) {
    stats.createFailures++;
    Log("H2DECODE_CREATE: sampler failed");
    AddStandIn(H2HandleKind::Sampler, label, 0);
    return false;
  }
  H2Handle handle;
  handle.kind = H2HandleKind::Sampler;
  handle.native = sampler;
  handle.ownsNative = true;
  handle.label = label;
  handles_->Add(std::move(handle));
  return true;
}

bool H2PackedDecoder::CreateShaderModule(const std::string &code, const std::string &label,
                                         H2DecodeStats &stats) {
  if (code.empty()) {
    AddStandIn(H2HandleKind::ShaderModule, label, 0);
    return true;
  }
  const uint64_t before = NowNs();
  WGPUShaderSourceWGSL wgsl = {};
  wgsl.chain.sType = WGPUSType_ShaderSourceWGSL;
  wgsl.code = WGPUStringView{code.data(), code.size()};
  WGPUShaderModuleDescriptor descriptor = {};
  descriptor.nextInChain = &wgsl.chain;
  descriptor.label = WGPUStringView{label.data(), label.size()};
  WGPUShaderModule module = wgpuDeviceCreateShaderModule(device_, &descriptor);
  setupCreateMs_ += static_cast<double>(NowNs() - before) / 1.0e6;
  if (module == nullptr) {
    stats.createFailures++;
    Log("H2DECODE_CREATE: shader module failed bytes=%zu", code.size());
    AddStandIn(H2HandleKind::ShaderModule, label, static_cast<uint32_t>(code.size()));
    return false;
  }
  H2Handle handle;
  handle.kind = H2HandleKind::ShaderModule;
  handle.native = module;
  handle.ownsNative = true;
  handle.size = static_cast<uint32_t>(code.size());
  handle.label = label;
  handles_->Add(std::move(handle));
  return true;
}

bool H2PackedDecoder::DecodeOp(H2FieldReader &reader, uint32_t op, bool setup, H2DecodeStats &stats) {
  switch (op) {
    case 1: {
      uint32_t size = reader.U32();
      uint32_t usage = reader.U32();
      bool mapped = reader.Bool();
      std::string_view label;
      reader.OptionalString(label);
      if (setup) CreateBuffer(size, usage, mapped, std::string(label), stats);
      return true;
    }
    case 2: {
      uint32_t width = reader.U32();
      uint32_t height = reader.U32();
      uint32_t depth = reader.U32();
      std::string_view format = reader.String();
      std::string formatCopy(format);
      uint32_t usage = reader.U32();
      uint32_t sampleCount = reader.U32();
      uint32_t mipLevelCount = reader.U32();
      std::string_view dimension = reader.String();
      std::string dimensionCopy(dimension);
      std::string_view viewDimension;
      reader.OptionalString(viewDimension);
      std::string_view label;
      reader.OptionalString(label);
      if (setup) {
        CreateTexture(width, height, depth, formatCopy, usage, sampleCount, mipLevelCount,
                      dimensionCopy, std::string(label), stats);
      }
      return true;
    }
    case 3: {
      std::string_view addressU = reader.String();
      std::string addressUCopy(addressU);
      std::string_view addressV = reader.String();
      std::string addressVCopy(addressV);
      std::string_view addressW = reader.String();
      std::string addressWCopy(addressW);
      std::string_view mag = reader.String();
      std::string magCopy(mag);
      std::string_view min = reader.String();
      std::string minCopy(min);
      std::string_view mipmap = reader.String();
      std::string mipmapCopy(mipmap);
      double lodMin = reader.F64();
      double lodMax = reader.F64();
      std::string_view compare;
      bool comparePresent = reader.OptionalString(compare);
      std::string compareCopy(compare);
      uint32_t maxAnisotropy = reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      if (setup) {
        CreateSampler(addressUCopy, addressVCopy, addressWCopy, magCopy, minCopy, mipmapCopy,
                      lodMin, lodMax, compareCopy, comparePresent, maxAnisotropy,
                      std::string(label), stats);
      }
      return true;
    }
    case 4: {
      uint32_t count = reader.Count();
      for (uint32_t index = 0; index < count; index++) {
        reader.U32();  // binding
        uint32_t kind = reader.U32();
        reader.U32();  // offset
        reader.U32();  // size

        uint32_t bufferSize = reader.U32();
        uint32_t bufferUsage = reader.U32();
        std::string_view bufferLabel;
        reader.OptionalString(bufferLabel);
        if (kind == 0) CountBufferRef(bufferSize, bufferUsage, std::string(bufferLabel), stats);

        uint32_t viewWidth = reader.U32();
        uint32_t viewHeight = reader.U32();
        std::string_view viewFormat = reader.String();
        WGPUTextureFormat textureFormat = ParseTextureFormat(viewFormat);
        uint32_t viewSampleCount = reader.U32();
        reader.String();  // view dimension
        std::string_view viewLabel;
        reader.OptionalString(viewLabel);
        if (kind == 1) {
          CountTextureRef(viewWidth, viewHeight, textureFormat, viewSampleCount,
                          std::string(viewLabel), stats);
        }

        std::string_view samplerLabel;
        reader.OptionalString(samplerLabel);
        if (kind == 2) CountSamplerRef(std::string(samplerLabel), stats);
        stats.bindGroupEntries++;
      }
      if (setup) AddStandIn(H2HandleKind::BindGroup, std::string(), count);
      else stats.frameCreates++;
      return true;
    }
    case 5: {
      uint32_t count = reader.Count();
      uint32_t ambiguous = 0;
      for (uint32_t index = 0; index < count; index++) {
        reader.U32();  // binding
        reader.U32();  // visibility
        std::string_view bufferType = reader.String();
        bool isBuffer = !bufferType.empty();
        std::string_view sampleType = reader.String();
        bool isTexture = !sampleType.empty();
        std::string_view viewDimension = reader.String();
        isTexture = isTexture || !viewDimension.empty();
        reader.Bool();  // multisampled
        std::string_view samplerType = reader.String();
        bool isSampler = !samplerType.empty();
        std::string_view storageFormat = reader.String();
        std::string_view storageAccess = reader.String();
        bool isStorage = !storageFormat.empty() || !storageAccess.empty();
        std::string_view label;
        reader.OptionalString(label);
        const int kinds = (isBuffer ? 1 : 0) + (isTexture ? 1 : 0) + (isSampler ? 1 : 0) +
                          (isStorage ? 1 : 0);
        if (kinds != 1) ambiguous++;
        stats.bindGroupLayoutEntries++;
      }
      stats.bindGroupLayoutAmbiguous += ambiguous;
      if (setup) AddStandIn(H2HandleKind::BindGroupLayout, std::string(), count);
      else stats.frameCreates++;
      return true;
    }
    case 6: {
      uint32_t layoutCount = reader.Count();
      reader.Count();  // push constant ranges
      std::string_view label;
      reader.OptionalString(label);
      if (setup) AddStandIn(H2HandleKind::PipelineLayout, std::string(label), layoutCount);
      return true;
    }
    case 7: {
      std::string code(reader.String());
      std::string_view label;
      reader.OptionalString(label);
      if (setup) CreateShaderModule(code, std::string(label), stats);
      return true;
    }
    case 8:
    case 9: {
      std::string_view label;
      reader.OptionalString(label);
      std::string labelCopy(label);
      std::string_view vertexEntry;
      reader.OptionalString(vertexEntry);
      uint32_t bufferCount = reader.Count();
      uint32_t attributeCount = 0;
      for (uint32_t buffer = 0; buffer < bufferCount; buffer++) {
        reader.U32();   // array stride
        reader.String();  // step mode
        uint32_t attributes = reader.Count();
        attributeCount += attributes;
        for (uint32_t attribute = 0; attribute < attributes; attribute++) {
          reader.String();  // format
          reader.U32();    // offset
          reader.U32();    // shader location
        }
      }
      if (reader.Presence()) {
        std::string_view fragmentEntry;
        reader.OptionalString(fragmentEntry);
        uint32_t targetCount = reader.Count();
        for (uint32_t target = 0; target < targetCount; target++) {
          reader.String();  // format
          reader.U32();    // write mask
          if (reader.Presence()) {
            std::string_view operation;
            reader.OptionalString(operation);
            reader.String();  // source factor
            reader.String();  // destination factor
            reader.OptionalString(operation);
            reader.String();
            reader.String();
          }
        }
      }
      if (reader.Presence()) {
        reader.String();  // topology
        std::string_view cullMode;
        reader.OptionalString(cullMode);
        reader.String();  // front face
        std::string_view stripFormat;
        reader.OptionalString(stripFormat);
      }
      if (reader.Presence()) {
        reader.String();  // format
        reader.Bool();    // depth write
        std::string_view depthCompare;
        reader.OptionalString(depthCompare);
        reader.I32();     // depth bias
        reader.F32();     // slope scale
        reader.F32();     // clamp
      }
      if (reader.Presence()) {
        reader.U32();  // sample count
        reader.Bool();  // alpha to coverage
      }
      if (setup) AddStandIn(H2HandleKind::RenderPipeline, labelCopy, attributeCount);
      else stats.frameCreates++;
      return true;
    }
    case 10:
    case 11: {
      std::string_view label;
      reader.OptionalString(label);
      std::string labelCopy(label);
      std::string_view entryPoint;
      reader.OptionalString(entryPoint);
      uint32_t constantCount = reader.Count();
      for (uint32_t constant = 0; constant < constantCount; constant++) {
        reader.String();  // key
        reader.F64();   // value
      }
      if (setup) AddStandIn(H2HandleKind::ComputePipeline, labelCopy, constantCount);
      else stats.frameCreates++;
      return true;
    }
    case 12: {
      if (setup) AddStandIn(H2HandleKind::CommandEncoder, std::string(), 0);
      else stats.frameCreates++;
      return true;
    }
    case 13:
    case 24:
    case 37:
    case 50:
    case 63:
      return true;
    case 20:
      reader.Count();
      return true;
    case 21: {
      uint32_t size = reader.U32();
      uint32_t usage = reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      CountBufferRef(size, usage, std::string(label), stats);
      reader.U32();  // buffer offset
      reader.U32();  // data byte length
      reader.U32();  // data offset
      reader.U32();  // size
      reader.Sample();
      return true;
    }
    case 22: {
      uint32_t width = reader.U32();
      uint32_t height = reader.U32();
      reader.U32();  // origin x
      reader.U32();  // origin y
      reader.U32();  // origin z
      reader.U32();  // mip level
      std::string_view format = reader.String();
      WGPUTextureFormat textureFormat = ParseTextureFormat(format);
      std::string_view label;
      reader.OptionalString(label);
      CountTextureRef(width, height, textureFormat, 0, std::string(label), stats);
      reader.U32();  // data byte length
      reader.U32();  // layout offset
      reader.U32();  // bytes per row
      reader.U32();  // rows per image
      reader.U32();  // size width
      reader.U32();  // size height
      reader.U32();  // size depth
      reader.Sample();
      return true;
    }
    case 23: {
      uint32_t width = reader.U32();
      uint32_t height = reader.U32();
      std::string_view format = reader.String();
      WGPUTextureFormat textureFormat = ParseTextureFormat(format);
      uint32_t sampleCount = reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      reader.U32();  // copy width
      reader.U32();  // copy height
      reader.U32();  // copy depth
      reader.Bool();  // source present
      CountTextureRef(width, height, textureFormat, sampleCount, std::string(label), stats);
      return true;
    }
    case 30: {
      uint32_t count = reader.Count();
      for (uint32_t attachment = 0; attachment < count; attachment++) {
        uint32_t width = reader.U32();
        uint32_t height = reader.U32();
        std::string_view format = reader.String();
        WGPUTextureFormat textureFormat = ParseTextureFormat(format);
        uint32_t sampleCount = reader.U32();
        reader.Presence();  // resolve target
        reader.String();    // load op
        reader.String();    // store op
        reader.F64();
        reader.F64();
        reader.F64();
        reader.F64();
        CountTextureRef(width, height, textureFormat, sampleCount, std::string(), stats);
      }
      if (reader.Presence()) {
        uint32_t width = reader.U32();
        uint32_t height = reader.U32();
        std::string_view format = reader.String();
        WGPUTextureFormat textureFormat = ParseTextureFormat(format);
        uint32_t sampleCount = reader.U32();
        reader.String();  // depth load op
        reader.String();  // depth store op
        reader.F64();     // depth clear
        std::string_view stencilLoad;
        reader.OptionalString(stencilLoad);
        std::string_view stencilStore;
        reader.OptionalString(stencilStore);
        reader.U32();     // stencil clear
        CountTextureRef(width, height, textureFormat, sampleCount, std::string(), stats);
      }
      if (reader.Presence()) {
        reader.Presence();  // query set
        reader.U32();
        reader.U32();
      }
      std::string_view label;
      reader.OptionalString(label);
      reader.Presence();  // occlusion query set
      if (setup) AddStandIn(H2HandleKind::RenderPass, std::string(label), count);
      else stats.frameCreates++;
      return true;
    }
    case 31: {
      if (reader.Presence()) {
        reader.Presence();  // query set
        reader.U32();
        reader.U32();
      }
      std::string_view label;
      reader.OptionalString(label);
      if (setup) AddStandIn(H2HandleKind::ComputePass, std::string(label), 0);
      else stats.frameCreates++;
      return true;
    }
    case 32: {
      uint32_t sourceSize = reader.U32();
      uint32_t sourceUsage = reader.U32();
      std::string_view sourceLabel;
      reader.OptionalString(sourceLabel);
      CountBufferRef(sourceSize, sourceUsage, std::string(sourceLabel), stats);
      reader.U32();  // source offset
      uint32_t destinationSize = reader.U32();
      uint32_t destinationUsage = reader.U32();
      std::string_view destinationLabel;
      reader.OptionalString(destinationLabel);
      CountBufferRef(destinationSize, destinationUsage, std::string(destinationLabel), stats);
      reader.U32();  // destination offset
      reader.U32();  // size
      return true;
    }
    case 33: {
      uint32_t textureWidth = reader.U32();
      uint32_t textureHeight = reader.U32();
      reader.U32();  // mip level
      reader.U32();  // origin x
      reader.U32();  // origin y
      reader.U32();  // origin z
      std::string_view format = reader.String();
      WGPUTextureFormat textureFormat = ParseTextureFormat(format);
      std::string_view textureLabel;
      reader.OptionalString(textureLabel);
      CountTextureRef(textureWidth, textureHeight, textureFormat, 0, std::string(textureLabel), stats);

      uint32_t bufferSize = reader.U32();
      uint32_t bufferUsage = reader.U32();
      std::string_view bufferLabel;
      reader.OptionalString(bufferLabel);
      CountBufferRef(bufferSize, bufferUsage, std::string(bufferLabel), stats);
      reader.U32();  // offset
      reader.U32();  // bytes per row
      reader.U32();  // rows per image
      reader.U32();  // size width
      reader.U32();  // size height
      reader.U32();  // size depth
      return true;
    }
    case 34: {
      uint32_t sourceWidth = reader.U32();
      uint32_t sourceHeight = reader.U32();
      reader.U32();  // mip level
      reader.U32();
      reader.U32();
      reader.U32();
      std::string_view sourceFormat = reader.String();
      WGPUTextureFormat sourceTextureFormat = ParseTextureFormat(sourceFormat);
      std::string_view sourceLabel;
      reader.OptionalString(sourceLabel);
      CountTextureRef(sourceWidth, sourceHeight, sourceTextureFormat, 0, std::string(sourceLabel),
                      stats);

      uint32_t destinationWidth = reader.U32();
      uint32_t destinationHeight = reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      std::string_view destinationFormat = reader.String();
      WGPUTextureFormat destinationTextureFormat = ParseTextureFormat(destinationFormat);
      std::string_view destinationLabel;
      reader.OptionalString(destinationLabel);
      CountTextureRef(destinationWidth, destinationHeight, destinationTextureFormat, 0,
                      std::string(destinationLabel), stats);
      reader.U32();
      reader.U32();
      reader.U32();
      return true;
    }
    case 35: {
      uint32_t bufferSize = reader.U32();
      uint32_t bufferUsage = reader.U32();
      std::string_view bufferLabel;
      reader.OptionalString(bufferLabel);
      CountBufferRef(bufferSize, bufferUsage, std::string(bufferLabel), stats);
      reader.U32();  // offset
      reader.U32();  // bytes per row
      reader.U32();  // rows per image

      uint32_t width = reader.U32();
      uint32_t height = reader.U32();
      reader.U32();  // mip level
      reader.U32();
      reader.U32();
      reader.U32();
      std::string_view format = reader.String();
      WGPUTextureFormat textureFormat = ParseTextureFormat(format);
      std::string_view label;
      reader.OptionalString(label);
      CountTextureRef(width, height, textureFormat, 0, std::string(label), stats);
      reader.U32();  // size width
      reader.U32();  // size height
      reader.U32();  // size depth
      return true;
    }
    case 36: {
      uint32_t size = reader.U32();
      uint32_t usage = reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      CountBufferRef(size, usage, std::string(label), stats);
      reader.U32();  // offset
      reader.U32();  // size
      return true;
    }
    case 40: {
      std::string_view label;
      reader.OptionalString(label);
      CountPipelineRef(H2HandleKind::RenderPipeline, std::string(label), stats);
      return true;
    }
    case 60: {
      std::string_view label;
      reader.OptionalString(label);
      CountPipelineRef(H2HandleKind::ComputePipeline, std::string(label), stats);
      return true;
    }
    case 41:
    case 61: {
      reader.U32();  // index
      std::string_view label;
      reader.OptionalString(label);
      CountBindGroupRef(std::string(label), stats);
      uint32_t offsetCount = reader.U32();
      reader.U32();  // start
      for (uint32_t offset = 0; offset < offsetCount; offset++) {
        reader.U32();
      }
      return true;
    }
    case 42: {
      reader.U32();  // slot
      uint32_t size = reader.U32();
      uint32_t usage = reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      CountBufferRef(size, usage, std::string(label), stats);
      reader.U32();  // offset
      reader.U32();  // size
      return true;
    }
    case 43: {
      uint32_t size = reader.U32();
      uint32_t usage = reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      CountBufferRef(size, usage, std::string(label), stats);
      reader.String();  // format
      reader.U32();     // offset
      reader.U32();     // size
      return true;
    }
    case 44: {
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.F64();
      reader.F64();
      return true;
    }
    case 45:
    case 46: {
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      return true;
    }
    case 47: {
      reader.U32();
      reader.U32();
      reader.U32();
      reader.I32();
      reader.U32();
      return true;
    }
    case 48: {
      uint32_t size = reader.U32();
      uint32_t usage = reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      CountBufferRef(size, usage, std::string(label), stats);
      reader.U32();  // offset
      return true;
    }
    case 49: {
      uint32_t count = reader.Count();
      for (uint32_t bundle = 0; bundle < count; bundle++) {
        std::string_view label;
        reader.OptionalString(label);
      }
      return true;
    }
    case 62: {
      reader.U32();
      reader.U32();
      reader.U32();
      return true;
    }
  }
  return false;
}
