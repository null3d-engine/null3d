#include "H2PackedDecoder.h"

#include <algorithm>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <map>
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

WGPUTextureViewDimension ParseViewDimension(std::string_view text) {
  if (text == "1d") return WGPUTextureViewDimension_1D;
  if (text == "2d") return WGPUTextureViewDimension_2D;
  if (text == "2d-array") return WGPUTextureViewDimension_2DArray;
  if (text == "cube") return WGPUTextureViewDimension_Cube;
  if (text == "cube-array") return WGPUTextureViewDimension_CubeArray;
  if (text == "3d") return WGPUTextureViewDimension_3D;
  return WGPUTextureViewDimension_2D;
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

WGPUBufferBindingType ParseBufferBindingType(std::string_view text) {
  if (text == "uniform") return WGPUBufferBindingType_Uniform;
  if (text == "storage") return WGPUBufferBindingType_Storage;
  if (text == "read-only-storage") return WGPUBufferBindingType_ReadOnlyStorage;
  return WGPUBufferBindingType_Undefined;
}

WGPUTextureSampleType ParseTextureSampleType(std::string_view text) {
  if (text == "float") return WGPUTextureSampleType_Float;
  if (text == "unfilterable-float") return WGPUTextureSampleType_UnfilterableFloat;
  if (text == "depth") return WGPUTextureSampleType_Depth;
  if (text == "sint") return WGPUTextureSampleType_Sint;
  if (text == "uint") return WGPUTextureSampleType_Uint;
  return WGPUTextureSampleType_Undefined;
}

WGPUSamplerBindingType ParseSamplerBindingType(std::string_view text) {
  if (text == "filtering") return WGPUSamplerBindingType_Filtering;
  if (text == "non-filtering") return WGPUSamplerBindingType_NonFiltering;
  if (text == "comparison") return WGPUSamplerBindingType_Comparison;
  return WGPUSamplerBindingType_Undefined;
}

WGPUStorageTextureAccess ParseStorageTextureAccess(std::string_view text) {
  if (text == "write-only") return WGPUStorageTextureAccess_WriteOnly;
  if (text == "read-only") return WGPUStorageTextureAccess_ReadOnly;
  if (text == "read-write") return WGPUStorageTextureAccess_ReadWrite;
  return WGPUStorageTextureAccess_Undefined;
}

WGPUTextureSampleType SampleTypeForFormat(WGPUTextureFormat format) {
  switch (format) {
    case WGPUTextureFormat_Depth16Unorm:
    case WGPUTextureFormat_Depth24Plus:
    case WGPUTextureFormat_Depth24PlusStencil8:
    case WGPUTextureFormat_Depth32Float:
    case WGPUTextureFormat_Depth32FloatStencil8:
      return WGPUTextureSampleType_Depth;
    case WGPUTextureFormat_R32Sint:
    case WGPUTextureFormat_RGBA16Sint:
      return WGPUTextureSampleType_Sint;
    case WGPUTextureFormat_R32Uint:
    case WGPUTextureFormat_RGBA16Uint:
      return WGPUTextureSampleType_Uint;
    case WGPUTextureFormat_R32Float:
    case WGPUTextureFormat_RG32Float:
    case WGPUTextureFormat_RGBA32Float:
      return WGPUTextureSampleType_UnfilterableFloat;
    default:
      return WGPUTextureSampleType_Float;
  }
}

bool LayoutsMatch(const H2LayoutSummary &summary,
                  const std::map<uint32_t, H2LayoutEntrySummary> &expected) {
  if (summary.entries.size() != expected.size()) {
    return false;
  }
  std::map<uint32_t, H2LayoutEntrySummary> byBinding;
  for (const H2LayoutEntrySummary &entry : summary.entries) {
    byBinding[entry.binding] = entry;
  }
  for (const auto &pair : expected) {
    auto found = byBinding.find(pair.first);
    if (found == byBinding.end() || found->second.kind != pair.second.kind) {
      return false;
    }
    const H2LayoutEntrySummary &layout = found->second;
    const H2LayoutEntrySummary &resource = pair.second;
    if (resource.kind == 0) {
      if (resource.bufferType == WGPUBufferBindingType_Uniform) {
        if (layout.bufferType != WGPUBufferBindingType_Uniform) return false;
      } else if (layout.bufferType != WGPUBufferBindingType_Storage &&
                 layout.bufferType != WGPUBufferBindingType_ReadOnlyStorage) {
        return false;
      }
    } else if (resource.kind == 1) {
      if (layout.sampleType != resource.sampleType &&
          !(layout.sampleType == WGPUTextureSampleType_UnfilterableFloat &&
            resource.sampleType == WGPUTextureSampleType_Float)) {
        return false;
      }
      if (resource.viewDimension != 0 && layout.viewDimension != resource.viewDimension) {
        return false;
      }
    } else if (resource.kind == 2) {
      if (resource.samplerType == WGPUSamplerBindingType_Comparison) {
        if (layout.samplerType != WGPUSamplerBindingType_Comparison) return false;
      } else if (layout.samplerType == WGPUSamplerBindingType_Comparison) {
        return false;
      }
    }
  }
  return true;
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

class H2HandleCursor {
 public:
  explicit H2HandleCursor(const H2PackedCall &call)
      : handles_(call.handles), count_(call.handleCount) {}

  uint32_t Next() { return at_ < count_ ? handles_[at_++] : 0; }
  bool Done() const { return at_ == count_; }

 private:
  const uint32_t *handles_;
  uint32_t count_;
  uint32_t at_ = 0;
};

namespace {

void AddStats(H2DecodeStats &total, const H2DecodeStats &frame) {
  total.calls += frame.calls;
  total.fields += frame.fields;
  total.bytes += frame.bytes;
  total.recordBytes += frame.recordBytes;
  total.word0Errors += frame.word0Errors;
  total.payloadErrors += frame.payloadErrors;
  total.unknownOps += frame.unknownOps;
  total.overflowErrors += frame.overflowErrors;
  total.handleErrors += frame.handleErrors;
  total.createFailures += frame.createFailures;
  total.samplerCompareSkips += frame.samplerCompareSkips;
  total.bufferRefs += frame.bufferRefs;
  total.bufferUnique += frame.bufferUnique;
  total.bufferWrongKind += frame.bufferWrongKind;
  total.bufferNone += frame.bufferNone;
  total.textureRefs += frame.textureRefs;
  total.textureUnique += frame.textureUnique;
  total.textureWrongKind += frame.textureWrongKind;
  total.textureNone += frame.textureNone;
  total.samplerRefs += frame.samplerRefs;
  total.samplerUnique += frame.samplerUnique;
  total.samplerWrongKind += frame.samplerWrongKind;
  total.samplerNone += frame.samplerNone;
  total.pipelineRefs += frame.pipelineRefs;
  total.pipelineUnique += frame.pipelineUnique;
  total.pipelineWrongKind += frame.pipelineWrongKind;
  total.pipelineNone += frame.pipelineNone;
  total.bindGroupRefs += frame.bindGroupRefs;
  total.bindGroupUnique += frame.bindGroupUnique;
  total.bindGroupWrongKind += frame.bindGroupWrongKind;
  total.bindGroupNone += frame.bindGroupNone;
  total.layoutRefs += frame.layoutRefs;
  total.layoutUnique += frame.layoutUnique;
  total.layoutWrongKind += frame.layoutWrongKind;
  total.layoutNone += frame.layoutNone;
  total.bindGroupEntries += frame.bindGroupEntries;
  total.bindGroupLayoutEntries += frame.bindGroupLayoutEntries;
  total.bindGroupLayoutAmbiguous += frame.bindGroupLayoutAmbiguous;
  total.frameCreates += frame.frameCreates;
  total.nativeBindGroupLayouts += frame.nativeBindGroupLayouts;
  total.nativePipelineLayouts += frame.nativePipelineLayouts;
  total.nativeComputePipelines += frame.nativeComputePipelines;
  total.renderPipelineStandIns += frame.renderPipelineStandIns;
  total.nativeBindGroups += frame.nativeBindGroups;
  total.bindGroupFailures += frame.bindGroupFailures;
  total.generatedLayouts += frame.generatedLayouts;
  for (int op = 0; op < 64; op++) {
    total.opCounts[op] += frame.opCounts[op];
  }
}

}  // namespace

H2PackedDecoder::H2PackedDecoder(WGPUDevice device, WGPUQueue queue, H2HandleTable *handles,
                                 H2DecodeLog log)
    : device_(device), queue_(queue), handles_(handles), log_(log) {}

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
  constexpr size_t kHeaderBytes = 8 * sizeof(uint32_t);
  if (data.length < kHeaderBytes) {
    if (error != nullptr) {
      *error = [NSError errorWithDomain:@"H2Decode" code:1
                               userInfo:@{NSLocalizedDescriptionKey: @"the trace header is truncated"}];
    }
    return false;
  }

  uint32_t header[8];
  memcpy(header, data.bytes, sizeof(header));
  if (memcmp(header, "H2PT", 4) != 0 || header[1] != 3) {
    if (error != nullptr) {
      *error = [NSError errorWithDomain:@"H2Decode" code:2
                               userInfo:@{NSLocalizedDescriptionKey: @"the trace version is not 3"}];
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

  const size_t payloadBytes = data.length - kHeaderBytes;
  if (payloadBytes % sizeof(uint32_t) != 0) {
    if (error != nullptr) {
      *error = [NSError errorWithDomain:@"H2Decode" code:4
                               userInfo:@{NSLocalizedDescriptionKey: @"the trace payload is not word aligned"}];
    }
    return false;
  }
  storage_.resize(payloadBytes / sizeof(uint32_t));
  memcpy(storage_.data(), static_cast<const uint8_t *>(data.bytes) + kHeaderBytes, payloadBytes);

  setupCalls_.clear();
  frameCalls_.clear();
  layoutSummaries_.clear();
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
    if (at + 2 + call.wordCount + 2 > storage_.size()) {
      if (error != nullptr) {
        *error = [NSError errorWithDomain:@"H2Decode" code:6
                                 userInfo:@{NSLocalizedDescriptionKey: @"a trace call payload is truncated"}];
      }
      return false;
    }
    call.words = storage_.data() + at;
    at += 2 + call.wordCount;

    call.handleCount = storage_[at++];
    if (at + call.handleCount + 1 > storage_.size()) {
      if (error != nullptr) {
        *error = [NSError errorWithDomain:@"H2Decode" code:7
                                 userInfo:@{NSLocalizedDescriptionKey: @"a trace handle list is truncated"}];
      }
      return false;
    }
    call.handles = storage_.data() + at;
    at += call.handleCount;

    call.auxCount = storage_[at++];
    if (at + call.auxCount > storage_.size()) {
      if (error != nullptr) {
        *error = [NSError errorWithDomain:@"H2Decode" code:8
                                 userInfo:@{NSLocalizedDescriptionKey: @"a trace aux list is truncated"}];
      }
      return false;
    }
    call.aux = storage_.data() + at;
    at += call.auxCount;

    if (index < setupCount) {
      setupCalls_.push_back(call);
    } else {
      frameCalls_.push_back(call);
    }
  }
  if (at != storage_.size() || setupCalls_.size() != setupCount || frameCalls_.size() != frameCount) {
    if (error != nullptr) {
      *error = [NSError errorWithDomain:@"H2Decode" code:9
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
         setupStats_.unknownOps == 0 && setupStats_.handleErrors == 0 &&
         setupStats_.createFailures == 0;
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
  H2HandleCursor cursor(call);
  if (!DecodeOp(reader, cursor, call, setup, stats)) {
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
  if (!cursor.Done()) {
    stats.handleErrors++;
  }
  stats.calls++;
  stats.fields += reader.Fields();
  stats.bytes += (static_cast<uint64_t>(call.wordCount) + 2) * 4;
  stats.recordBytes += (static_cast<uint64_t>(call.wordCount) + 2) * 4 + 4 +
                       static_cast<uint64_t>(call.handleCount) * 4 + 4 +
                       static_cast<uint64_t>(call.auxCount) * 4;
  stats.opCounts[call.op & 63]++;
  return true;
}

void H2PackedDecoder::AddStandIn(uint32_t id, H2HandleKind kind, const std::string &label,
                                 uint32_t size) {
  if (handles_ == nullptr) {
    return;
  }
  H2Handle handle;
  handle.kind = kind;
  handle.size = size;
  handle.label = label;
  handles_->Set(id, std::move(handle));
}

void H2PackedDecoder::CountBufferRef(uint32_t id, H2DecodeStats &stats) {
  stats.bufferRefs++;
  const H2Handle *handle = id == 0 ? nullptr : handles_->Find(id);
  if (handle == nullptr) {
    stats.bufferNone++;
  } else if (handle->kind != H2HandleKind::Buffer) {
    stats.bufferWrongKind++;
  } else {
    stats.bufferUnique++;
  }
}

void H2PackedDecoder::CountTextureRef(uint32_t id, H2DecodeStats &stats) {
  stats.textureRefs++;
  const H2Handle *handle = id == 0 ? nullptr : handles_->Find(id);
  if (handle == nullptr) {
    stats.textureNone++;
  } else if (handle->kind != H2HandleKind::Texture) {
    stats.textureWrongKind++;
  } else {
    stats.textureUnique++;
  }
}

void H2PackedDecoder::CountSamplerRef(uint32_t id, H2DecodeStats &stats) {
  stats.samplerRefs++;
  const H2Handle *handle = id == 0 ? nullptr : handles_->Find(id);
  if (handle == nullptr) {
    stats.samplerNone++;
  } else if (handle->kind != H2HandleKind::Sampler) {
    stats.samplerWrongKind++;
  } else {
    stats.samplerUnique++;
  }
}

void H2PackedDecoder::CountPipelineRef(uint32_t id, H2DecodeStats &stats) {
  stats.pipelineRefs++;
  const H2Handle *handle = id == 0 ? nullptr : handles_->Find(id);
  if (handle == nullptr) {
    stats.pipelineNone++;
  } else if (handle->kind != H2HandleKind::RenderPipeline &&
             handle->kind != H2HandleKind::ComputePipeline) {
    stats.pipelineWrongKind++;
  } else {
    stats.pipelineUnique++;
  }
}

void H2PackedDecoder::CountBindGroupRef(uint32_t id, H2DecodeStats &stats) {
  stats.bindGroupRefs++;
  const H2Handle *handle = id == 0 ? nullptr : handles_->Find(id);
  if (handle == nullptr) {
    stats.bindGroupNone++;
  } else if (handle->kind != H2HandleKind::BindGroup) {
    stats.bindGroupWrongKind++;
  } else {
    stats.bindGroupUnique++;
  }
}

void H2PackedDecoder::CountLayoutRef(uint32_t id, H2DecodeStats &stats) {
  stats.layoutRefs++;
  const H2Handle *handle = id == 0 ? nullptr : handles_->Find(id);
  if (handle == nullptr) {
    stats.layoutNone++;
  } else if (handle->kind != H2HandleKind::BindGroupLayout &&
             handle->kind != H2HandleKind::PipelineLayout) {
    stats.layoutWrongKind++;
  } else {
    stats.layoutUnique++;
  }
}

bool H2PackedDecoder::CreateBuffer(uint32_t id, uint32_t size, uint32_t usage,
                                   bool mappedAtCreation, const std::string &label,
                                   H2DecodeStats &stats) {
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
    Log("H2DECODE_CREATE: buffer failed id=%u size=%u usage=0x%x", id, size, usage);
    AddStandIn(id, H2HandleKind::Buffer, label, size);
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
  handles_->Set(id, std::move(handle));
  return true;
}

bool H2PackedDecoder::CreateTexture(uint32_t id, uint32_t width, uint32_t height,
                                    uint32_t depthOrArrayLayers, const std::string &format,
                                    uint32_t usage, uint32_t sampleCount, uint32_t mipLevelCount,
                                    const std::string &dimension, const std::string &label,
                                    H2DecodeStats &stats) {
  WGPUTextureFormat textureFormat = ParseTextureFormat(format);
  if (textureFormat == WGPUTextureFormat_Undefined) {
    stats.createFailures++;
    Log("H2DECODE_CREATE: unknown texture format %s", format.c_str());
    AddStandIn(id, H2HandleKind::Texture, label, width * height);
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
    Log("H2DECODE_CREATE: texture failed id=%u %ux%ux%u %s", id, width, height, depthOrArrayLayers,
        format.c_str());
    AddStandIn(id, H2HandleKind::Texture, label, width * height);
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
  handles_->Set(id, std::move(handle));
  return true;
}

bool H2PackedDecoder::CreateSampler(uint32_t id, const std::string &addressU,
                                    const std::string &addressV, const std::string &addressW,
                                    const std::string &magFilter, const std::string &minFilter,
                                    const std::string &mipmapFilter, double lodMinClamp,
                                    double lodMaxClamp, const std::string &compare,
                                    bool comparePresent, uint32_t maxAnisotropy,
                                    const std::string &label, H2DecodeStats &stats) {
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
    if (comparePresent) {
      stats.samplerCompareSkips++;
      Log("H2DECODE_SKIP: sampler compare=%s could not be created", compare.c_str());
    } else {
      stats.createFailures++;
      Log("H2DECODE_CREATE: sampler failed id=%u", id);
    }
    H2Handle failed;
    failed.kind = H2HandleKind::Sampler;
    failed.compareSampler = comparePresent;
    failed.label = label;
    handles_->Set(id, std::move(failed));
    return false;
  }
  H2Handle handle;
  handle.kind = H2HandleKind::Sampler;
  handle.native = sampler;
  handle.ownsNative = true;
  handle.compareSampler = comparePresent;
  handle.label = label;
  handles_->Set(id, std::move(handle));
  return true;
}

bool H2PackedDecoder::CreateShaderModule(uint32_t id, const std::string &code,
                                         const std::string &label, H2DecodeStats &stats) {
  if (code.empty()) {
    AddStandIn(id, H2HandleKind::ShaderModule, label, 0);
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
    Log("H2DECODE_CREATE: shader module failed id=%u bytes=%zu", id, code.size());
    AddStandIn(id, H2HandleKind::ShaderModule, label, static_cast<uint32_t>(code.size()));
    return false;
  }
  H2Handle handle;
  handle.kind = H2HandleKind::ShaderModule;
  handle.native = module;
  handle.ownsNative = true;
  handle.size = static_cast<uint32_t>(code.size());
  handle.label = label;
  handles_->Set(id, std::move(handle));
  return true;
}

bool H2PackedDecoder::CreateBindGroupLayout(uint32_t id,
                                            const std::vector<WGPUBindGroupLayoutEntry> &entries,
                                            uint32_t entryCount, H2DecodeStats &stats) {
  const uint64_t before = NowNs();
  WGPUBindGroupLayoutDescriptor descriptor = {};
  descriptor.entryCount = entryCount;
  descriptor.entries = entries.data();
  WGPUBindGroupLayout layout = wgpuDeviceCreateBindGroupLayout(device_, &descriptor);
  setupCreateMs_ += static_cast<double>(NowNs() - before) / 1.0e6;
  if (layout == nullptr) {
    stats.createFailures++;
    Log("H2DECODE_CREATE: bind group layout failed id=%u entries=%u", id, entryCount);
    AddStandIn(id, H2HandleKind::BindGroupLayout, std::string(), entryCount);
    return false;
  }
  H2Handle handle;
  handle.kind = H2HandleKind::BindGroupLayout;
  handle.native = layout;
  handle.ownsNative = true;
  handle.size = entryCount;
  handles_->Set(id, std::move(handle));
  stats.nativeBindGroupLayouts++;
  return true;
}

bool H2PackedDecoder::CreatePipelineLayout(uint32_t id, const std::vector<uint32_t> &layoutIds,
                                           H2DecodeStats &stats) {
  std::vector<WGPUBindGroupLayout> layouts;
  layouts.reserve(layoutIds.size());
  for (uint32_t layoutId : layoutIds) {
    const H2Handle *handle = layoutId == 0 ? nullptr : handles_->Find(layoutId);
    if (handle == nullptr || handle->kind != H2HandleKind::BindGroupLayout ||
        handle->native == nullptr) {
      AddStandIn(id, H2HandleKind::PipelineLayout, std::string(), static_cast<uint32_t>(layoutIds.size()));
      return false;
    }
    layouts.push_back(static_cast<WGPUBindGroupLayout>(handle->native));
  }
  const uint64_t before = NowNs();
  WGPUPipelineLayoutDescriptor descriptor = {};
  descriptor.bindGroupLayoutCount = layouts.size();
  descriptor.bindGroupLayouts = layouts.data();
  WGPUPipelineLayout layout = wgpuDeviceCreatePipelineLayout(device_, &descriptor);
  setupCreateMs_ += static_cast<double>(NowNs() - before) / 1.0e6;
  if (layout == nullptr) {
    stats.createFailures++;
    Log("H2DECODE_CREATE: pipeline layout failed id=%u layouts=%zu", id, layouts.size());
    AddStandIn(id, H2HandleKind::PipelineLayout, std::string(), static_cast<uint32_t>(layouts.size()));
    return false;
  }
  H2Handle handle;
  handle.kind = H2HandleKind::PipelineLayout;
  handle.native = layout;
  handle.ownsNative = true;
  handle.size = static_cast<uint32_t>(layouts.size());
  handles_->Set(id, std::move(handle));
  stats.nativePipelineLayouts++;
  return true;
}

bool H2PackedDecoder::CreateComputePipeline(uint32_t id, uint32_t layoutId, uint32_t moduleId,
                                            const std::string &entryPoint, H2DecodeStats &stats) {
  const H2Handle *module = moduleId == 0 ? nullptr : handles_->Find(moduleId);
  if (module == nullptr || module->kind != H2HandleKind::ShaderModule || module->native == nullptr) {
    AddStandIn(id, H2HandleKind::ComputePipeline, std::string(), 0);
    return false;
  }
  WGPUPipelineLayout layout = nullptr;
  if (layoutId != 0) {
    const H2Handle *layoutHandle = handles_->Find(layoutId);
    if (layoutHandle != nullptr && layoutHandle->kind == H2HandleKind::PipelineLayout) {
      layout = static_cast<WGPUPipelineLayout>(layoutHandle->native);
    }
  }
  const uint64_t before = NowNs();
  WGPUComputePipelineDescriptor descriptor = {};
  descriptor.layout = layout;
  descriptor.compute.module = static_cast<WGPUShaderModule>(module->native);
  descriptor.compute.entryPoint = WGPUStringView{entryPoint.data(), entryPoint.size()};
  WGPUComputePipeline pipeline = wgpuDeviceCreateComputePipeline(device_, &descriptor);
  setupCreateMs_ += static_cast<double>(NowNs() - before) / 1.0e6;
  if (pipeline == nullptr) {
    stats.createFailures++;
    Log("H2DECODE_CREATE: compute pipeline failed id=%u layout=%u module=%u", id, layoutId,
        moduleId);
    AddStandIn(id, H2HandleKind::ComputePipeline, std::string(), 0);
    return false;
  }
  H2Handle handle;
  handle.kind = H2HandleKind::ComputePipeline;
  handle.native = pipeline;
  handle.ownsNative = true;
  handles_->Set(id, std::move(handle));
  stats.nativeComputePipelines++;
  return true;
}

bool H2PackedDecoder::CreateBindGroup(uint32_t id, uint32_t layoutId,
                                      const std::vector<uint32_t> &entryIds,
                                      const std::vector<uint32_t> &viewDimensions,
                                      uint32_t entryCount,
                                      const std::vector<WGPUBindGroupEntry> &entries,
                                      H2DecodeStats &stats) {
  // The replay mock returns one shared object for every bind group layout, so
  // the ABI layout id is the same for many groups. Match the layout by its
  // binding, kind and resource-type set and keep the id lookup for every other
  // resource.
  std::map<uint32_t, H2LayoutEntrySummary> expected;
  for (uint32_t index = 0; index < entryCount; index++) {
    const H2Handle *resource = handles_->Find(entryIds[index]);
    if (resource == nullptr) {
      continue;
    }
    H2LayoutEntrySummary item;
    item.binding = entries[index].binding;
    if (resource->kind == H2HandleKind::Buffer) {
      item.kind = 0;
      item.bufferType = (resource->usage & WGPUBufferUsage_Uniform)
                            ? WGPUBufferBindingType_Uniform
                            : WGPUBufferBindingType_Storage;
    } else if (resource->kind == H2HandleKind::Texture) {
      item.kind = 1;
      item.sampleType = SampleTypeForFormat(resource->format);
      if (resource->sampleCount > 1 && item.sampleType == WGPUTextureSampleType_Float) {
        item.sampleType = WGPUTextureSampleType_UnfilterableFloat;
      }
      item.viewDimension = viewDimensions[index];
    } else if (resource->kind == H2HandleKind::Sampler) {
      item.kind = 2;
      item.samplerType = resource->compareSampler ? WGPUSamplerBindingType_Comparison
                                                  : WGPUSamplerBindingType_Filtering;
    }
    expected[item.binding] = item;
  }

  WGPUBindGroupLayout layout = nullptr;
  const H2Handle *hint = layoutId == 0 ? nullptr : handles_->Find(layoutId);
  auto hintSummary = layoutSummaries_.find(layoutId);
  if (hint != nullptr && hint->kind == H2HandleKind::BindGroupLayout &&
      hintSummary != layoutSummaries_.end() && LayoutsMatch(hintSummary->second, expected)) {
    layout = static_cast<WGPUBindGroupLayout>(hint->native);
  } else {
    for (const auto &entry : layoutSummaries_) {
      if (!LayoutsMatch(entry.second, expected)) {
        continue;
      }
      const H2Handle *candidate = handles_->Find(entry.first);
      if (candidate != nullptr && candidate->kind == H2HandleKind::BindGroupLayout &&
          candidate->native != nullptr) {
        layout = static_cast<WGPUBindGroupLayout>(candidate->native);
        break;
      }
    }
  }

  if (layout == nullptr) {
    static int missLogs = 0;
    if (missLogs < 3) {
      missLogs++;
      Log("H2DECODE_LAYOUT_MISS: entries=%u", entryCount);
      for (const auto &pair : expected) {
        Log("H2DECODE_LAYOUT_WANT: binding=%u kind=%u buffer=%u sample=%u sampler=%u",
            pair.second.binding, pair.second.kind, pair.second.bufferType,
            pair.second.sampleType, pair.second.samplerType);
      }
      for (const auto &summary : layoutSummaries_) {
        if (summary.second.entries.size() != entryCount) continue;
        for (const H2LayoutEntrySummary &item : summary.second.entries) {
          Log("H2DECODE_LAYOUT_HAVE: id=%u binding=%u kind=%u buffer=%u sample=%u sampler=%u",
              summary.first, item.binding, item.kind, item.bufferType, item.sampleType,
              item.samplerType);
        }
      }
    }
    std::vector<WGPUBindGroupLayoutEntry> generated;
    std::vector<uint32_t> generatedKinds;
    generated.reserve(entryCount);
    generatedKinds.reserve(entryCount);
    for (uint32_t index = 0; index < entryCount; index++) {
      const H2Handle *resource = handles_->Find(entryIds[index]);
      WGPUBindGroupLayoutEntry layoutEntry = {};
      layoutEntry.binding = entries[index].binding;
      layoutEntry.visibility = WGPUShaderStage_Vertex | WGPUShaderStage_Fragment;
      uint32_t kind = 0;
      if (resource != nullptr) {
        switch (resource->kind) {
          case H2HandleKind::Buffer:
            if (resource->usage & WGPUBufferUsage_Uniform) {
              layoutEntry.buffer.type = WGPUBufferBindingType_Uniform;
            } else {
              layoutEntry.buffer.type = WGPUBufferBindingType_Storage;
              layoutEntry.visibility = WGPUShaderStage_Compute;
            }
            kind = 0;
            break;
          case H2HandleKind::Texture:
            layoutEntry.texture.sampleType = SampleTypeForFormat(resource->format);
            if (resource->sampleCount > 1 &&
                layoutEntry.texture.sampleType == WGPUTextureSampleType_Float) {
              layoutEntry.texture.sampleType = WGPUTextureSampleType_UnfilterableFloat;
            }
            layoutEntry.texture.multisampled = resource->sampleCount > 1;
            layoutEntry.texture.viewDimension =
                viewDimensions[index] != 0
                    ? static_cast<WGPUTextureViewDimension>(viewDimensions[index])
                    : WGPUTextureViewDimension_2D;
            kind = 1;
            break;
          case H2HandleKind::Sampler:
            layoutEntry.sampler.type = resource->compareSampler
                                           ? WGPUSamplerBindingType_Comparison
                                           : WGPUSamplerBindingType_Filtering;
            kind = 2;
            break;
          default:
            break;
        }
      }
      generated.push_back(layoutEntry);
      generatedKinds.push_back(kind);
    }
    const uint64_t layoutBefore = NowNs();
    WGPUBindGroupLayoutDescriptor layoutDescriptor = {};
    layoutDescriptor.entryCount = generated.size();
    layoutDescriptor.entries = generated.data();
    layout = wgpuDeviceCreateBindGroupLayout(device_, &layoutDescriptor);
    setupCreateMs_ += static_cast<double>(NowNs() - layoutBefore) / 1.0e6;
    if (layout == nullptr) {
      stats.bindGroupFailures++;
      AddStandIn(id, H2HandleKind::BindGroup, std::string(), entryCount);
      return false;
    }
    H2Handle layoutHandle;
    layoutHandle.kind = H2HandleKind::BindGroupLayout;
    layoutHandle.native = layout;
    layoutHandle.ownsNative = true;
    layoutHandle.size = static_cast<uint32_t>(generated.size());
    uint32_t generatedId = handles_->Set(0, std::move(layoutHandle));
    Log("H2DECODE_GENERATED_LAYOUT: bindGroup=%u layoutId=%u totalBgls=%zu", id, generatedId,
        handles_->CountOfKind(H2HandleKind::BindGroupLayout));
    H2LayoutSummary summary;
    for (size_t index = 0; index < generated.size(); index++) {
      H2LayoutEntrySummary item;
      item.binding = generated[index].binding;
      item.kind = generatedKinds[index];
      item.bufferType = static_cast<uint32_t>(generated[index].buffer.type);
      item.sampleType = static_cast<uint32_t>(generated[index].texture.sampleType);
      item.viewDimension = static_cast<uint32_t>(generated[index].texture.viewDimension);
      item.samplerType = static_cast<uint32_t>(generated[index].sampler.type);
      summary.entries.push_back(item);
    }
    layoutSummaries_[generatedId] = summary;
    stats.generatedLayouts++;
  }

  const uint64_t before = NowNs();
  WGPUBindGroupDescriptor descriptor = {};
  descriptor.layout = layout;
  descriptor.entryCount = entryCount;
  descriptor.entries = entries.data();
  WGPUBindGroup group = wgpuDeviceCreateBindGroup(device_, &descriptor);
  setupCreateMs_ += static_cast<double>(NowNs() - before) / 1.0e6;

  for (const WGPUBindGroupEntry &entry : entries) {
    if (entry.textureView != nullptr) {
      wgpuTextureViewRelease(entry.textureView);
    }
  }

  if (group == nullptr) {
    stats.bindGroupFailures++;
    Log("H2DECODE_CREATE: bind group failed id=%u layout=%u entries=%u", id, layoutId, entryCount);
    AddStandIn(id, H2HandleKind::BindGroup, std::string(), entryCount);
    return false;
  }
  H2Handle handle;
  handle.kind = H2HandleKind::BindGroup;
  handle.native = group;
  handle.ownsNative = true;
  handle.size = entryCount;
  handles_->Set(id, std::move(handle));
  stats.nativeBindGroups++;
  return true;
}

bool H2PackedDecoder::DecodeOp(H2FieldReader &reader, H2HandleCursor &cursor,
                               const H2PackedCall &call, bool setup, H2DecodeStats &stats) {
  switch (call.op) {
    case 1: {
      uint32_t size = reader.U32();
      uint32_t usage = reader.U32();
      bool mapped = reader.Bool();
      std::string_view label;
      reader.OptionalString(label);
      uint32_t id = cursor.Next();
      if (setup) CreateBuffer(id, size, usage, mapped, std::string(label), stats);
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
      uint32_t id = cursor.Next();
      if (setup) {
        CreateTexture(id, width, height, depth, formatCopy, usage, sampleCount, mipLevelCount,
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
      uint32_t id = cursor.Next();
      if (setup) {
        CreateSampler(id, addressUCopy, addressVCopy, addressWCopy, magCopy, minCopy, mipmapCopy,
                      lodMin, lodMax, compareCopy, comparePresent, maxAnisotropy,
                      std::string(label), stats);
      }
      return true;
    }
    case 4: {
      uint32_t count = reader.Count();
      uint32_t resultId = cursor.Next();
      uint32_t layoutId = cursor.Next();
      CountLayoutRef(layoutId, stats);

      std::vector<uint32_t> entryIds;
      std::vector<uint32_t> viewDimensions;
      std::vector<WGPUBindGroupEntry> entries;
      entryIds.reserve(count);
      viewDimensions.reserve(count);
      entries.reserve(count);
      bool valid = true;

      for (uint32_t index = 0; index < count; index++) {
        WGPUBindGroupEntry entry = {};
        entry.binding = reader.U32();
        uint32_t kind = reader.U32();
        entry.offset = reader.U32();
        entry.size = reader.U32();

        uint32_t bufferSize = reader.U32();
        uint32_t bufferUsage = reader.U32();
        std::string_view bufferLabel;
        reader.OptionalString(bufferLabel);

        uint32_t viewWidth = reader.U32();
        uint32_t viewHeight = reader.U32();
        std::string_view viewFormat = reader.String();
        WGPUTextureFormat textureFormat = ParseTextureFormat(viewFormat);
        uint32_t viewSampleCount = reader.U32();
        std::string_view viewDimension = reader.String();
        WGPUTextureViewDimension dimension = ParseViewDimension(viewDimension);
        std::string_view viewLabel;
        reader.OptionalString(viewLabel);

        std::string_view samplerLabel;
        reader.OptionalString(samplerLabel);

        uint32_t resourceId = cursor.Next();
        entryIds.push_back(resourceId);
        viewDimensions.push_back(kind == 1 ? static_cast<uint32_t>(dimension) : 0);
        if (kind == 0) entry.size = entry.size == 0 ? WGPU_WHOLE_SIZE : entry.size;

        const H2Handle *resource = resourceId == 0 ? nullptr : handles_->Find(resourceId);
        auto invalid = [&](const char *reason) {
          static int logs = 0;
          if (logs < 12) {
            logs++;
            Log("H2DECODE_BIND_ENTRY_INVALID: binding=%u kind=%u id=%u reason=%s", entry.binding,
                kind, resourceId, reason);
          }
        };
        if (kind == 0) {
          CountBufferRef(resourceId, stats);
          if (resource == nullptr || resource->kind != H2HandleKind::Buffer ||
              resource->native == nullptr) {
            invalid(resource == nullptr ? "buffer-missing" : "buffer-not-native");
            valid = false;
          } else {
            entry.buffer = static_cast<WGPUBuffer>(resource->native);
          }
        } else if (kind == 1) {
          CountTextureRef(resourceId, stats);
          if (resource == nullptr || resource->kind != H2HandleKind::Texture ||
              resource->native == nullptr) {
            invalid(resource == nullptr ? "texture-missing" : "texture-not-native");
            valid = false;
          } else {
            WGPUTextureViewDescriptor viewDescriptor = {};
            viewDescriptor.format = textureFormat;
            viewDescriptor.dimension = dimension;
            viewDescriptor.mipLevelCount = WGPU_MIP_LEVEL_COUNT_UNDEFINED;
            viewDescriptor.arrayLayerCount = WGPU_ARRAY_LAYER_COUNT_UNDEFINED;
            viewDescriptor.aspect = WGPUTextureAspect_All;
            entry.textureView =
                wgpuTextureCreateView(static_cast<WGPUTexture>(resource->native), &viewDescriptor);
            if (entry.textureView == nullptr) {
              invalid("view-create-failed");
              valid = false;
            }
          }
        } else {
          CountSamplerRef(resourceId, stats);
          if (resource == nullptr || resource->kind != H2HandleKind::Sampler ||
              resource->native == nullptr) {
            invalid(resource != nullptr && resource->compareSampler ? "compare-sampler-stand-in"
                                                                    : "sampler-not-native");
            valid = false;
          } else {
            entry.sampler = static_cast<WGPUSampler>(resource->native);
          }
        }
        entries.push_back(entry);
        stats.bindGroupEntries++;
        (void)bufferSize;
        (void)bufferUsage;
        (void)viewWidth;
        (void)viewHeight;
        (void)viewSampleCount;
      }

      if (setup || true) {
        if (valid) {
          CreateBindGroup(resultId, layoutId, entryIds, viewDimensions, count, entries, stats);
        } else {
          for (const WGPUBindGroupEntry &entry : entries) {
            if (entry.textureView != nullptr) wgpuTextureViewRelease(entry.textureView);
          }
          stats.bindGroupFailures++;
          AddStandIn(resultId, H2HandleKind::BindGroup, std::string(), count);
        }
      }
      return true;
    }
    case 5: {
      uint32_t count = reader.Count();
      uint32_t resultId = cursor.Next();
      std::vector<WGPUBindGroupLayoutEntry> entries;
      entries.reserve(count);
      bool valid = true;
      for (uint32_t index = 0; index < count; index++) {
        WGPUBindGroupLayoutEntry entry = {};
        entry.binding = reader.U32();
        entry.visibility = reader.U32();
        std::string bufferType(reader.String());
        std::string sampleType(reader.String());
        std::string viewDimension(reader.String());
        bool multisampled = reader.Bool();
        std::string samplerType(reader.String());
        std::string storageFormat(reader.String());
        std::string storageAccess(reader.String());
        std::string_view label;
        reader.OptionalString(label);

        uint32_t kind = call.auxCount > index ? call.aux[index] : 4;
        switch (kind) {
          case 0:
            entry.buffer.type = ParseBufferBindingType(bufferType);
            if (entry.buffer.type == WGPUBufferBindingType_Undefined) {
              entry.buffer.type = WGPUBufferBindingType_Uniform;
            }
            break;
          case 1:
            entry.texture.sampleType = ParseTextureSampleType(sampleType);
            if (entry.texture.sampleType == WGPUTextureSampleType_Undefined) {
              entry.texture.sampleType = WGPUTextureSampleType_Float;
            }
            if (multisampled && entry.texture.sampleType == WGPUTextureSampleType_Float) {
              entry.texture.sampleType = WGPUTextureSampleType_UnfilterableFloat;
            }
            entry.texture.viewDimension = ParseViewDimension(viewDimension);
            entry.texture.multisampled = multisampled;
            break;
          case 2:
            entry.sampler.type = ParseSamplerBindingType(samplerType);
            if (entry.sampler.type == WGPUSamplerBindingType_Undefined) {
              entry.sampler.type = WGPUSamplerBindingType_Filtering;
            }
            break;
          case 3:
            entry.storageTexture.format = ParseTextureFormat(storageFormat);
            if (entry.storageTexture.format == WGPUTextureFormat_Undefined) {
              entry.storageTexture.format = WGPUTextureFormat_R32Float;
            }
            entry.storageTexture.access = ParseStorageTextureAccess(storageAccess);
            if (entry.storageTexture.access == WGPUStorageTextureAccess_Undefined) {
              entry.storageTexture.access = WGPUStorageTextureAccess_WriteOnly;
            }
            entry.storageTexture.viewDimension = WGPUTextureViewDimension_2D;
            break;
          default:
            valid = false;
            stats.bindGroupLayoutAmbiguous++;
            break;
        }
        entries.push_back(entry);
        stats.bindGroupLayoutEntries++;
      }
      if (setup) {
        if (valid) {
          CreateBindGroupLayout(resultId, entries, count, stats);
          H2LayoutSummary summary;
          for (uint32_t index = 0; index < count; index++) {
            H2LayoutEntrySummary item;
            item.binding = entries[index].binding;
            item.visibility = entries[index].visibility;
            item.kind = call.auxCount > index ? call.aux[index] : 4;
            item.bufferType = static_cast<uint32_t>(entries[index].buffer.type);
            item.sampleType = static_cast<uint32_t>(entries[index].texture.sampleType);
            item.viewDimension = static_cast<uint32_t>(entries[index].texture.viewDimension);
            item.samplerType = static_cast<uint32_t>(entries[index].sampler.type);
            summary.entries.push_back(item);
          }
          layoutSummaries_[resultId] = summary;
        } else {
          AddStandIn(resultId, H2HandleKind::BindGroupLayout, std::string(), count);
        }
      }
      return true;
    }
    case 6: {
      uint32_t layoutCount = reader.Count();
      uint32_t resultId = cursor.Next();
      std::vector<uint32_t> layoutIds;
      layoutIds.reserve(layoutCount);
      for (uint32_t index = 0; index < layoutCount; index++) {
        uint32_t layoutId = cursor.Next();
        layoutIds.push_back(layoutId);
        CountLayoutRef(layoutId, stats);
      }
      reader.Count();
      std::string_view label;
      reader.OptionalString(label);
      if (setup) CreatePipelineLayout(resultId, layoutIds, stats);
      return true;
    }
    case 7: {
      std::string code(reader.String());
      std::string_view label;
      reader.OptionalString(label);
      uint32_t id = cursor.Next();
      if (setup) CreateShaderModule(id, code, std::string(label), stats);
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
      for (uint32_t buffer = 0; buffer < bufferCount; buffer++) {
        reader.U32();
        reader.String();
        uint32_t attributes = reader.Count();
        for (uint32_t attribute = 0; attribute < attributes; attribute++) {
          reader.String();
          reader.U32();
          reader.U32();
        }
      }
      if (reader.Presence()) {
        std::string_view fragmentEntry;
        reader.OptionalString(fragmentEntry);
        uint32_t targetCount = reader.Count();
        for (uint32_t target = 0; target < targetCount; target++) {
          reader.String();
          reader.U32();
          if (reader.Presence()) {
            std::string_view operation;
            reader.OptionalString(operation);
            reader.String();
            reader.String();
            reader.OptionalString(operation);
            reader.String();
            reader.String();
          }
        }
      }
      if (reader.Presence()) {
        reader.String();
        std::string_view cullMode;
        reader.OptionalString(cullMode);
        reader.String();
        std::string_view stripFormat;
        reader.OptionalString(stripFormat);
      }
      if (reader.Presence()) {
        reader.String();
        reader.Bool();
        std::string_view depthCompare;
        reader.OptionalString(depthCompare);
        reader.I32();
        reader.F32();
        reader.F32();
      }
      if (reader.Presence()) {
        reader.U32();
        reader.Bool();
      }
      uint32_t resultId = cursor.Next();
      uint32_t layoutId = cursor.Next();
      uint32_t vertexModuleId = cursor.Next();
      uint32_t fragmentModuleId = cursor.Next();
      CountLayoutRef(layoutId, stats);
      (void)vertexModuleId;
      (void)fragmentModuleId;
      if (setup) {
        AddStandIn(resultId, H2HandleKind::RenderPipeline, labelCopy, 0);
        stats.renderPipelineStandIns++;
      } else {
        stats.frameCreates++;
      }
      return true;
    }
    case 10:
    case 11: {
      std::string_view label;
      reader.OptionalString(label);
      std::string_view entryPoint;
      reader.OptionalString(entryPoint);
      std::string entryPointCopy(entryPoint);
      uint32_t constantCount = reader.Count();
      for (uint32_t constant = 0; constant < constantCount; constant++) {
        reader.String();
        reader.F64();
      }
      uint32_t resultId = cursor.Next();
      uint32_t layoutId = cursor.Next();
      uint32_t moduleId = cursor.Next();
      CountLayoutRef(layoutId, stats);
      if (setup) CreateComputePipeline(resultId, layoutId, moduleId, entryPointCopy, stats);
      return true;
    }
    case 12: {
      uint32_t id = cursor.Next();
      if (setup) AddStandIn(id, H2HandleKind::CommandEncoder, std::string(), 0);
      else stats.frameCreates++;
      return true;
    }
    case 13:
    case 24:
    case 37:
    case 50:
    case 63:
      return true;
    case 20: {
      uint32_t count = reader.Count();
      for (uint32_t index = 0; index < count; index++) cursor.Next();
      return true;
    }
    case 21: {
      uint32_t size = reader.U32();
      uint32_t usage = reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.Sample();
      CountBufferRef(cursor.Next(), stats);
      (void)size;
      (void)usage;
      return true;
    }
    case 22: {
      uint32_t width = reader.U32();
      uint32_t height = reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.String();
      std::string_view label;
      reader.OptionalString(label);
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.Sample();
      CountTextureRef(cursor.Next(), stats);
      (void)width;
      (void)height;
      return true;
    }
    case 23: {
      reader.U32();
      reader.U32();
      reader.String();
      reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      reader.U32();
      reader.U32();
      reader.U32();
      reader.Bool();
      CountTextureRef(cursor.Next(), stats);
      return true;
    }
    case 30: {
      uint32_t count = reader.Count();
      for (uint32_t attachment = 0; attachment < count; attachment++) {
        reader.U32();
        reader.U32();
        reader.String();
        reader.U32();
        reader.Presence();
        reader.String();
        reader.String();
        reader.F64();
        reader.F64();
        reader.F64();
        reader.F64();
        CountTextureRef(cursor.Next(), stats);
      }
      if (reader.Presence()) {
        reader.U32();
        reader.U32();
        reader.String();
        reader.U32();
        reader.String();
        reader.String();
        reader.F64();
        std::string_view stencilLoad;
        reader.OptionalString(stencilLoad);
        std::string_view stencilStore;
        reader.OptionalString(stencilStore);
        reader.U32();
        CountTextureRef(cursor.Next(), stats);
      } else {
        cursor.Next();
      }
      if (reader.Presence()) {
        reader.Presence();
        reader.U32();
        reader.U32();
        cursor.Next();
      } else {
        cursor.Next();
      }
      std::string_view label;
      reader.OptionalString(label);
      reader.Presence();
      cursor.Next();
      uint32_t id = cursor.Next();
      if (setup) AddStandIn(id, H2HandleKind::RenderPass, std::string(label), count);
      else stats.frameCreates++;
      return true;
    }
    case 31: {
      if (reader.Presence()) {
        reader.Presence();
        reader.U32();
        reader.U32();
        cursor.Next();
      } else {
        cursor.Next();
      }
      std::string_view label;
      reader.OptionalString(label);
      uint32_t id = cursor.Next();
      if (setup) AddStandIn(id, H2HandleKind::ComputePass, std::string(label), 0);
      else stats.frameCreates++;
      return true;
    }
    case 32: {
      reader.U32();
      reader.U32();
      std::string_view sourceLabel;
      reader.OptionalString(sourceLabel);
      reader.U32();
      reader.U32();
      reader.U32();
      std::string_view destinationLabel;
      reader.OptionalString(destinationLabel);
      reader.U32();
      reader.U32();
      CountBufferRef(cursor.Next(), stats);
      CountBufferRef(cursor.Next(), stats);
      return true;
    }
    case 33: {
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.String();
      std::string_view textureLabel;
      reader.OptionalString(textureLabel);
      reader.U32();
      reader.U32();
      std::string_view bufferLabel;
      reader.OptionalString(bufferLabel);
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      CountTextureRef(cursor.Next(), stats);
      CountBufferRef(cursor.Next(), stats);
      return true;
    }
    case 34: {
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.String();
      std::string_view sourceLabel;
      reader.OptionalString(sourceLabel);
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.String();
      std::string_view destinationLabel;
      reader.OptionalString(destinationLabel);
      reader.U32();
      reader.U32();
      reader.U32();
      CountTextureRef(cursor.Next(), stats);
      CountTextureRef(cursor.Next(), stats);
      return true;
    }
    case 35: {
      reader.U32();
      reader.U32();
      std::string_view bufferLabel;
      reader.OptionalString(bufferLabel);
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.U32();
      reader.String();
      std::string_view label;
      reader.OptionalString(label);
      reader.U32();
      reader.U32();
      reader.U32();
      CountBufferRef(cursor.Next(), stats);
      CountTextureRef(cursor.Next(), stats);
      return true;
    }
    case 36: {
      reader.U32();
      reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      reader.U32();
      reader.U32();
      CountBufferRef(cursor.Next(), stats);
      return true;
    }
    case 40: {
      std::string_view label;
      reader.OptionalString(label);
      CountPipelineRef(cursor.Next(), stats);
      return true;
    }
    case 60: {
      std::string_view label;
      reader.OptionalString(label);
      CountPipelineRef(cursor.Next(), stats);
      return true;
    }
    case 41:
    case 61: {
      reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      CountBindGroupRef(cursor.Next(), stats);
      uint32_t offsetCount = reader.U32();
      reader.U32();
      for (uint32_t offset = 0; offset < offsetCount; offset++) {
        reader.U32();
      }
      return true;
    }
    case 42: {
      reader.U32();
      reader.U32();
      reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      reader.U32();
      reader.U32();
      CountBufferRef(cursor.Next(), stats);
      return true;
    }
    case 43: {
      reader.U32();
      reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      reader.String();
      reader.U32();
      reader.U32();
      CountBufferRef(cursor.Next(), stats);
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
      reader.U32();
      reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      reader.U32();
      CountBufferRef(cursor.Next(), stats);
      return true;
    }
    case 49: {
      uint32_t count = reader.Count();
      for (uint32_t bundle = 0; bundle < count; bundle++) {
        std::string_view label;
        reader.OptionalString(label);
        cursor.Next();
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
