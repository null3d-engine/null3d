#include "H2PackedDecoder.h"

#include <algorithm>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <cctype>
#include <ctime>
#include <map>
#include <string_view>
#include <unistd.h>

namespace {

uint64_t NowNs() {
  timespec now{};
  clock_gettime(CLOCK_MONOTONIC, &now);
  return static_cast<uint64_t>(now.tv_sec) * 1000000000ull +
         static_cast<uint64_t>(now.tv_nsec);
}

bool ReadFileBytes(const std::string &path, std::vector<uint8_t> *out, std::string *error) {
  FILE *file = fopen(path.c_str(), "rb");
  if (file == nullptr) {
    if (error != nullptr) *error = "could not open " + path;
    return false;
  }
  if (fseek(file, 0, SEEK_END) != 0) {
    fclose(file);
    if (error != nullptr) *error = "could not seek " + path;
    return false;
  }
  const long size = ftell(file);
  if (size < 0 || fseek(file, 0, SEEK_SET) != 0) {
    fclose(file);
    if (error != nullptr) *error = "could not size " + path;
    return false;
  }
  out->resize(static_cast<size_t>(size));
  const size_t read = out->empty() ? 0 : fread(out->data(), 1, out->size(), file);
  fclose(file);
  if (read != out->size()) {
    if (error != nullptr) *error = "could not read " + path;
    return false;
  }
  return true;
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

WGPUVertexFormat ParseVertexFormat(std::string_view text) {
  if (text == "float32") return WGPUVertexFormat_Float32;
  if (text == "float32x2") return WGPUVertexFormat_Float32x2;
  if (text == "float32x3") return WGPUVertexFormat_Float32x3;
  if (text == "float32x4") return WGPUVertexFormat_Float32x4;
  if (text == "uint32") return WGPUVertexFormat_Uint32;
  if (text == "uint32x2") return WGPUVertexFormat_Uint32x2;
  if (text == "uint32x3") return WGPUVertexFormat_Uint32x3;
  if (text == "uint32x4") return WGPUVertexFormat_Uint32x4;
  if (text == "sint32") return WGPUVertexFormat_Sint32;
  if (text == "sint32x2") return WGPUVertexFormat_Sint32x2;
  if (text == "sint32x3") return WGPUVertexFormat_Sint32x3;
  if (text == "sint32x4") return WGPUVertexFormat_Sint32x4;
  if (text == "unorm8x4") return WGPUVertexFormat_Unorm8x4;
  if (text == "snorm8x4") return WGPUVertexFormat_Snorm8x4;
  if (text == "unorm16x2") return WGPUVertexFormat_Unorm16x2;
  if (text == "unorm16x4") return WGPUVertexFormat_Unorm16x4;
  if (text == "snorm16x2") return WGPUVertexFormat_Snorm16x2;
  if (text == "snorm16x4") return WGPUVertexFormat_Snorm16x4;
  if (text == "float16x2") return WGPUVertexFormat_Float16x2;
  if (text == "float16x4") return WGPUVertexFormat_Float16x4;
  return WGPUVertexFormat_Float32;
}

WGPUVertexStepMode ParseStepMode(std::string_view text) {
  return text == "instance" ? WGPUVertexStepMode_Instance : WGPUVertexStepMode_Vertex;
}

WGPUBlendOperation ParseBlendOperation(std::string_view text) {
  if (text == "subtract") return WGPUBlendOperation_Subtract;
  if (text == "reverse-subtract") return WGPUBlendOperation_ReverseSubtract;
  if (text == "min") return WGPUBlendOperation_Min;
  if (text == "max") return WGPUBlendOperation_Max;
  return WGPUBlendOperation_Add;
}

WGPUBlendFactor ParseBlendFactor(std::string_view text) {
  if (text == "zero") return WGPUBlendFactor_Zero;
  if (text == "one") return WGPUBlendFactor_One;
  if (text == "src") return WGPUBlendFactor_Src;
  if (text == "one-minus-src") return WGPUBlendFactor_OneMinusSrc;
  if (text == "src-alpha") return WGPUBlendFactor_SrcAlpha;
  if (text == "one-minus-src-alpha") return WGPUBlendFactor_OneMinusSrcAlpha;
  if (text == "dst") return WGPUBlendFactor_Dst;
  if (text == "one-minus-dst") return WGPUBlendFactor_OneMinusDst;
  if (text == "dst-alpha") return WGPUBlendFactor_DstAlpha;
  if (text == "one-minus-dst-alpha") return WGPUBlendFactor_OneMinusDstAlpha;
  if (text == "src-alpha-saturated") return WGPUBlendFactor_SrcAlphaSaturated;
  if (text == "constant") return WGPUBlendFactor_Constant;
  if (text == "one-minus-constant") return WGPUBlendFactor_OneMinusConstant;
  return WGPUBlendFactor_One;
}

WGPUPrimitiveTopology ParseTopology(std::string_view text) {
  if (text == "point-list") return WGPUPrimitiveTopology_PointList;
  if (text == "line-list") return WGPUPrimitiveTopology_LineList;
  if (text == "line-strip") return WGPUPrimitiveTopology_LineStrip;
  if (text == "triangle-strip") return WGPUPrimitiveTopology_TriangleStrip;
  return WGPUPrimitiveTopology_TriangleList;
}

WGPUCullMode ParseCullMode(std::string_view text) {
  if (text == "front") return WGPUCullMode_Front;
  if (text == "back") return WGPUCullMode_Back;
  return WGPUCullMode_None;
}

WGPUFrontFace ParseFrontFace(std::string_view text) {
  return text == "cw" ? WGPUFrontFace_CW : WGPUFrontFace_CCW;
}

WGPUIndexFormat ParseIndexFormat(std::string_view text) {
  return text == "uint32" ? WGPUIndexFormat_Uint32 : WGPUIndexFormat_Uint16;
}

WGPULoadOp ParseLoadOp(std::string_view text) {
  return text == "clear" ? WGPULoadOp_Clear : WGPULoadOp_Load;
}

WGPUStoreOp ParseStoreOp(std::string_view text) {
  return text == "discard" ? WGPUStoreOp_Discard : WGPUStoreOp_Store;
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

double MeanOf(const std::vector<double> &values) {
  if (values.empty()) return 0;
  double sum = 0;
  for (double value : values) sum += value;
  return sum / static_cast<double>(values.size());
}

double MedianOf(std::vector<double> values) {
  if (values.empty()) return 0;
  std::sort(values.begin(), values.end());
  const size_t middle = values.size() / 2;
  return values.size() % 2 == 1 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

double P95Of(std::vector<double> values) {
  if (values.empty()) return 0;
  std::sort(values.begin(), values.end());
  const double rank = std::ceil(0.95 * static_cast<double>(values.size())) - 1;
  const size_t index = static_cast<size_t>(
      std::min<double>(static_cast<double>(values.size() - 1), std::max(0.0, rank)));
  return values[index];
}

struct H2QueueWait {
  std::atomic<bool> done{false};
  WGPUQueueWorkDoneStatus status = WGPUQueueWorkDoneStatus_Error;
};

void QueueDoneCallback(WGPUQueueWorkDoneStatus status,
                       WGPUStringView message,
                       void *userdata1,
                       void *userdata2) {
  auto *wait = static_cast<H2QueueWait *>(userdata1);
  wait->status = status;
  wait->done.store(true);
}

struct H2MapWait {
  std::atomic<bool> done{false};
  WGPUMapAsyncStatus status = WGPUMapAsyncStatus_Error;
};

void MapDoneCallback(WGPUMapAsyncStatus status,
                     WGPUStringView message,
                     void *userdata1,
                     void *userdata2) {
  auto *wait = static_cast<H2MapWait *>(userdata1);
  wait->status = status;
  wait->done.store(true);
}

uint32_t TextureBytesPerPixel(WGPUTextureFormat format) {
  switch (format) {
    case WGPUTextureFormat_R8Unorm:
    case WGPUTextureFormat_R8Snorm:
    case WGPUTextureFormat_R8Uint:
    case WGPUTextureFormat_R8Sint:
      return 1;
    case WGPUTextureFormat_R16Uint:
    case WGPUTextureFormat_R16Sint:
    case WGPUTextureFormat_R16Float:
    case WGPUTextureFormat_RG8Unorm:
    case WGPUTextureFormat_RG8Snorm:
    case WGPUTextureFormat_RG8Uint:
    case WGPUTextureFormat_RG8Sint:
      return 2;
    case WGPUTextureFormat_R32Uint:
    case WGPUTextureFormat_R32Sint:
    case WGPUTextureFormat_R32Float:
    case WGPUTextureFormat_RG16Uint:
    case WGPUTextureFormat_RG16Sint:
    case WGPUTextureFormat_RG16Float:
    case WGPUTextureFormat_RGBA8Unorm:
    case WGPUTextureFormat_RGBA8UnormSrgb:
    case WGPUTextureFormat_RGBA8Snorm:
    case WGPUTextureFormat_RGBA8Uint:
    case WGPUTextureFormat_RGBA8Sint:
    case WGPUTextureFormat_BGRA8Unorm:
    case WGPUTextureFormat_BGRA8UnormSrgb:
    case WGPUTextureFormat_RGB10A2Unorm:
    case WGPUTextureFormat_RGB10A2Uint:
    case WGPUTextureFormat_RG11B10Ufloat:
    case WGPUTextureFormat_RGB9E5Ufloat:
    case WGPUTextureFormat_Depth32Float:
    case WGPUTextureFormat_Depth24Plus:
    case WGPUTextureFormat_Depth24PlusStencil8:
    case WGPUTextureFormat_Depth32FloatStencil8:
    case WGPUTextureFormat_Depth16Unorm:
      return 4;
    case WGPUTextureFormat_RGBA16Uint:
    case WGPUTextureFormat_RGBA16Sint:
    case WGPUTextureFormat_RGBA16Float:
    case WGPUTextureFormat_RG32Uint:
    case WGPUTextureFormat_RG32Sint:
    case WGPUTextureFormat_RG32Float:
      return 8;
    case WGPUTextureFormat_RGBA32Uint:
    case WGPUTextureFormat_RGBA32Sint:
    case WGPUTextureFormat_RGBA32Float:
      return 16;
    default:
      return 4;
  }
}

void AddStats(H2DecodeStats &total, const H2DecodeStats &frame) {
  total.calls += frame.calls;
  total.fields += frame.fields;
  total.bytes += frame.bytes;
  total.recordBytes += frame.recordBytes;
  total.dataBytes += frame.dataBytes;
  total.uploadCalls += frame.uploadCalls;
  total.uploadedBytes += frame.uploadedBytes;
  total.skippedOversizeUploads += frame.skippedOversizeUploads;
  total.skippedMultisampleCopies += frame.skippedMultisampleCopies;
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

H2PackedDecoder::H2PackedDecoder(WGPUInstance instance, WGPUDevice device, WGPUQueue queue,
                                 H2HandleTable *handles, H2DecodeLog log)
    : instance_(instance), device_(device), queue_(queue), handles_(handles), log_(log) {
  InitGpuTiming();
}

H2PackedDecoder::~H2PackedDecoder() {
  if (timingReadBuffer_ != nullptr) wgpuBufferRelease(timingReadBuffer_);
  if (timingResolveBuffer_ != nullptr) wgpuBufferRelease(timingResolveBuffer_);
  if (timingQuerySet_ != nullptr) wgpuQuerySetRelease(timingQuerySet_);
  if (currentBundleEncoder_ != nullptr) {
    wgpuRenderBundleEncoderRelease(currentBundleEncoder_);
    currentBundleEncoder_ = nullptr;
  }
  for (const auto &entry : cachedRenderBundles_) {
    if (entry.second != nullptr) wgpuRenderBundleRelease(entry.second);
  }
  cachedRenderBundles_.clear();
  for (const auto &entry : cachedPassViews_) {
    if (entry.second != nullptr) wgpuTextureViewRelease(entry.second);
  }
  cachedPassViews_.clear();
  for (const auto &entry : syntheticColorTargets_) wgpuTextureRelease(entry.second);
  for (const auto &entry : syntheticDepthTargets_) wgpuTextureRelease(entry.second);
  for (WGPUTexture texture : sceneTargets_) {
    if (texture != nullptr) wgpuTextureRelease(texture);
  }
  for (const auto &entry : syntheticBuffers_) wgpuBufferRelease(entry.second);
  for (const auto &entry : fallbackGroups_) wgpuBindGroupRelease(entry.second);
  for (WGPUTextureView view : fallbackViews_) {
    if (view != nullptr) wgpuTextureViewRelease(view);
  }
  for (WGPUTexture texture : fallbackTextures_) {
    if (texture != nullptr) wgpuTextureRelease(texture);
  }
  for (WGPUSampler sampler : fallbackSamplers_) {
    if (sampler != nullptr) wgpuSamplerRelease(sampler);
  }
  if (readbackBuffer_ != nullptr) wgpuBufferRelease(readbackBuffer_);
  for (auto &entry : shaders_) {
    if (entry.second.module != nullptr) wgpuShaderModuleRelease(entry.second.module);
  }
}

/// Creates the timestamp query resources when the device exposes the
/// timestamp-query feature. Timestamp values are copied to a mappable buffer
/// so the record loop can read them after the queue drains.
void H2PackedDecoder::InitGpuTiming() {
  if (device_ == nullptr || !wgpuDeviceHasFeature(device_, WGPUFeatureName_TimestampQuery)) {
    Log("H2DECODE_GPU_TIMING: supported=0");
    return;
  }
  WGPUQuerySetDescriptor queryDescriptor = {};
  queryDescriptor.type = WGPUQueryType_Timestamp;
  queryDescriptor.count = 2;
  timingQuerySet_ = wgpuDeviceCreateQuerySet(device_, &queryDescriptor);

  WGPUBufferDescriptor resolveDescriptor = {};
  resolveDescriptor.size = 2 * sizeof(uint64_t);
  resolveDescriptor.usage = WGPUBufferUsage_QueryResolve | WGPUBufferUsage_CopySrc;
  timingResolveBuffer_ = wgpuDeviceCreateBuffer(device_, &resolveDescriptor);

  WGPUBufferDescriptor readDescriptor = {};
  readDescriptor.size = 2 * sizeof(uint64_t);
  readDescriptor.usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst;
  timingReadBuffer_ = wgpuDeviceCreateBuffer(device_, &readDescriptor);

  if (timingQuerySet_ == nullptr || timingResolveBuffer_ == nullptr ||
      timingReadBuffer_ == nullptr) {
    Log("H2DECODE_GPU_TIMING: supported=0 reason=resource-create-failed");
    return;
  }
  gpuTimingSupported_ = true;
  Log("H2DECODE_GPU_TIMING: supported=1 method=command-encoder-timestamp-query");
}

/// Waits for the queue, maps the two timestamps and returns the elapsed GPU
/// milliseconds. Returns -1 when no valid elapsed time is available.
double H2PackedDecoder::ReadGpuTimingMs() {
  if (!gpuTimingSupported_ || !gpuTimestampPending_) {
    return -1;
  }
  gpuTimestampPending_ = false;
  H2MapWait wait;
  WGPUBufferMapCallbackInfo callback = {};
  callback.mode = WGPUCallbackMode_AllowSpontaneous;
  callback.callback = MapDoneCallback;
  callback.userdata1 = &wait;
  wgpuBufferMapAsync(timingReadBuffer_, WGPUMapMode_Read, 0, 2 * sizeof(uint64_t), callback);
  for (int elapsed = 0; elapsed < 10000 && !wait.done.load(); elapsed++) {
    wgpuInstanceProcessEvents(instance_);
    usleep(1000);
  }
  if (!wait.done.load() || wait.status != WGPUMapAsyncStatus_Success) {
    Log("H2DECODE_GPU_TIMING: map failed status=%u", static_cast<unsigned>(wait.status));
    return -1;
  }
  const uint64_t *stamps = static_cast<const uint64_t *>(
      wgpuBufferGetConstMappedRange(timingReadBuffer_, 0, 2 * sizeof(uint64_t)));
  if (stamps == nullptr) {
    Log("H2DECODE_GPU_TIMING: no mapped range");
    wgpuBufferUnmap(timingReadBuffer_);
    return -1;
  }
  const uint64_t begin = stamps[0];
  const uint64_t end = stamps[1];
  wgpuBufferUnmap(timingReadBuffer_);
  if (end < begin) {
    Log("H2DECODE_GPU_TIMING: non-monotonic begin=%llu end=%llu",
        static_cast<unsigned long long>(begin), static_cast<unsigned long long>(end));
    return -1;
  }
  // Dawn reports timestamp query results in nanoseconds.
  return static_cast<double>(end - begin) / 1.0e6;
}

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

bool H2PackedDecoder::LoadTrace(const std::string &path, std::string *error) {
  std::vector<uint8_t> data;
  if (!ReadFileBytes(path, &data, error)) {
    return false;
  }
  constexpr size_t kHeaderBytes = 9 * sizeof(uint32_t);
  if (data.size() < kHeaderBytes) {
    if (error != nullptr) *error = "the trace header is truncated";
    return false;
  }

  uint32_t header[9];
  memcpy(header, data.data(), sizeof(header));
  if (memcmp(header, "H2PT", 4) != 0 || header[1] != 5) {
    if (error != nullptr) *error = "the trace version is not 5";
    return false;
  }

  const uint32_t setupCount = header[2];
  const uint32_t frameCount = header[3];
  const uint32_t totalCount = header[4];
  expectedFrameFields_ = header[5];
  expectedFrameBytes_ = header[6];
  expectedFrameDataBytes_ = header[8];
  if (setupCount + frameCount != totalCount) {
    if (error != nullptr) *error = "the trace call counts do not add up";
    return false;
  }

  const size_t payloadBytes = data.size() - kHeaderBytes;
  if (payloadBytes % sizeof(uint32_t) != 0) {
    if (error != nullptr) *error = "the trace payload is not word aligned";
    return false;
  }
  storage_.resize(payloadBytes / sizeof(uint32_t));
  memcpy(storage_.data(), data.data() + kHeaderBytes, payloadBytes);

  setupCalls_.clear();
  frameCalls_.clear();
  layoutSummaries_.clear();
  size_t at = 0;
  for (uint32_t index = 0; index < totalCount; index++) {
    if (at + 2 > storage_.size()) {
      if (error != nullptr) *error = "a trace call header is truncated";
      return false;
    }
    H2PackedCall call;
    call.op = storage_[at];
    call.wordCount = storage_[at + 1];
    if (at + 2 + call.wordCount + 2 > storage_.size()) {
      if (error != nullptr) *error = "a trace call payload is truncated";
      return false;
    }
    call.words = storage_.data() + at;
    at += 2 + call.wordCount;

    call.handleCount = storage_[at++];
    if (at + call.handleCount + 1 > storage_.size()) {
      if (error != nullptr) *error = "a trace handle list is truncated";
      return false;
    }
    call.handles = storage_.data() + at;
    at += call.handleCount;

    call.auxCount = storage_[at++];
    if (at + call.auxCount > storage_.size()) {
      if (error != nullptr) *error = "a trace aux list is truncated";
      return false;
    }
    call.aux = storage_.data() + at;
    at += call.auxCount;

    if (at + 1 > storage_.size()) {
      if (error != nullptr) *error = "a trace data block is truncated";
      return false;
    }
    call.dataBytes = storage_[at++];
    const uint32_t dataWords = (call.dataBytes + 3) / 4;
    if (at + dataWords > storage_.size()) {
      if (error != nullptr) *error = "a trace data block is truncated";
      return false;
    }
    call.data = storage_.data() + at;
    at += dataWords;

    if (index < setupCount) {
      setupCalls_.push_back(call);
    } else {
      frameCalls_.push_back(call);
    }
  }
  if (at != storage_.size() || setupCalls_.size() != setupCount || frameCalls_.size() != frameCount) {
    if (error != nullptr) *error = "the trace has trailing or missing words";
    return false;
  }
  return true;
}

uint32_t H2PackedDecoder::FirstBufferId() const {
  return handles_ == nullptr ? 0 : handles_->FirstOfKind(H2HandleKind::Buffer);
}

bool H2PackedDecoder::RunSetup(std::string *error) {
  (void)error;
  setupStats_ = H2DecodeStats();
  setupCreateMs_ = 0;
  if (!CreateShaderPrograms()) {
    Log("H2DECODE_SETUP_ERROR: the real shader programs did not load");
    return false;
  }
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


void H2PackedDecoder::RunRecordedFrames(uint32_t warmupFrames, uint32_t measuredFrames,
                                        H2RecordStats *out) {
  H2RecordStats stats;
  H2DecodeStats scratch;
  for (uint32_t frame = 0; frame < warmupFrames; frame++) {
    RecordFrame(scratch);
    WaitForQueue();
  }
  if (phaseTimingEnabled_) {
    phaseTiming_ = H2PhaseTiming();
  }

  std::vector<double> cpu;
  std::vector<double> submits;
  std::vector<double> waits;
  std::vector<double> gpu;
  for (uint32_t frame = 0; frame < measuredFrames; frame++) {
    H2DecodeStats frameStats;
    const uint64_t start = NowNs();
    RecordFrame(frameStats);
    const double cpuMs = static_cast<double>(NowNs() - start) / 1.0e6;
    const uint64_t waitStart = NowNs();
    WaitForQueue();
    const double waitMs = static_cast<double>(NowNs() - waitStart) / 1.0e6;
    const double gpuMs = ReadGpuTimingMs();
    if (gpuMs >= 0) gpu.push_back(gpuMs);
    cpu.push_back(cpuMs);
    submits.push_back(static_cast<double>(submitNs_) / 1.0e6);
    waits.push_back(waitMs);
    stats.draws += recordedDraws_;
    stats.dispatches += recordedDispatches_;
    stats.recordErrors += recordErrors_;
    stats.skippedUploads += skippedUploads_;
    stats.uploadCalls += uploadCalls_;
    stats.uploadedBytes += uploadedBytes_;
    stats.skippedOversizeUploads += skippedOversizeUploads_;
    stats.skippedMultisampleCopies += skippedMultisampleCopies_;
  }
  stats.frames = measuredFrames;
  stats.cpuMedianMs = MedianOf(cpu);
  stats.cpuP95Ms = P95Of(cpu);
  stats.cpuMeanMs = MeanOf(cpu);
  stats.submitMedianMs = MedianOf(submits);
  stats.gpuWaitMedianMs = MedianOf(waits);
  stats.gpuSamples = static_cast<uint64_t>(gpu.size());
  stats.gpuMedianMs = MedianOf(gpu);
  stats.gpuP95Ms = P95Of(gpu);
  if (!gpu.empty()) {
    stats.gpuMinMs = *std::min_element(gpu.begin(), gpu.end());
    stats.gpuMaxMs = *std::max_element(gpu.begin(), gpu.end());
  }
  stats.gpuTimingSupported = gpuTimingSupported_;
  ReadBackAfterFrame(stats);
  *out = stats;
}

void H2PackedDecoder::SetRenderBundles(bool enabled) {
  if (!enabled) {
    if (currentBundleEncoder_ != nullptr) {
      wgpuRenderBundleEncoderRelease(currentBundleEncoder_);
      currentBundleEncoder_ = nullptr;
    }
    for (const auto &entry : cachedRenderBundles_) {
      if (entry.second != nullptr) wgpuRenderBundleRelease(entry.second);
    }
    cachedRenderBundles_.clear();
    bundlesReady_ = false;
  }
  renderBundles_ = enabled;
}

void H2PackedDecoder::BeginBundleEncoder() {
  WGPURenderBundleEncoderDescriptor descriptor = {};
  descriptor.colorFormatCount = currentPassColorFormats_.size();
  descriptor.colorFormats = currentPassColorFormats_.data();
  descriptor.depthStencilFormat = currentPassDepthFormat_;
  descriptor.sampleCount = currentPassColorSamples_.empty() ? 1 : currentPassColorSamples_[0];
  currentBundleEncoder_ = wgpuDeviceCreateRenderBundleEncoder(device_, &descriptor);
  if (currentBundleEncoder_ == nullptr) {
    recordErrors_++;
    Log("H2DECODE_BUNDLE: create failed");
  }
}

void H2PackedDecoder::RenderSetPipeline(WGPURenderPipeline pipeline) {
  if (currentBundleEncoder_ != nullptr) {
    wgpuRenderBundleEncoderSetPipeline(currentBundleEncoder_, pipeline);
  } else if (currentRenderPass_ != nullptr) {
    wgpuRenderPassEncoderSetPipeline(currentRenderPass_, pipeline);
  }
}

void H2PackedDecoder::RenderSetBindGroup(uint32_t index, WGPUBindGroup group, size_t count,
                                         const uint32_t *offsets) {
  if (currentBundleEncoder_ != nullptr) {
    wgpuRenderBundleEncoderSetBindGroup(currentBundleEncoder_, index, group, count, offsets);
  } else if (currentRenderPass_ != nullptr) {
    wgpuRenderPassEncoderSetBindGroup(currentRenderPass_, index, group, count, offsets);
  }
}

void H2PackedDecoder::RenderSetVertexBuffer(uint32_t slot, WGPUBuffer buffer, uint64_t offset,
                                            uint64_t size) {
  if (currentBundleEncoder_ != nullptr) {
    wgpuRenderBundleEncoderSetVertexBuffer(currentBundleEncoder_, slot, buffer, offset, size);
  } else if (currentRenderPass_ != nullptr) {
    wgpuRenderPassEncoderSetVertexBuffer(currentRenderPass_, slot, buffer, offset, size);
  }
}

void H2PackedDecoder::RenderSetIndexBuffer(WGPUBuffer buffer, WGPUIndexFormat format,
                                           uint64_t offset, uint64_t size) {
  if (currentBundleEncoder_ != nullptr) {
    wgpuRenderBundleEncoderSetIndexBuffer(currentBundleEncoder_, buffer, format, offset, size);
  } else if (currentRenderPass_ != nullptr) {
    wgpuRenderPassEncoderSetIndexBuffer(currentRenderPass_, buffer, format, offset, size);
  }
}

void H2PackedDecoder::RenderDraw(uint32_t vertexCount, uint32_t instanceCount,
                                 uint32_t firstVertex, uint32_t firstInstance) {
  if (currentBundleEncoder_ != nullptr) {
    wgpuRenderBundleEncoderDraw(currentBundleEncoder_, vertexCount, instanceCount, firstVertex,
                                firstInstance);
  } else if (currentRenderPass_ != nullptr) {
    wgpuRenderPassEncoderDraw(currentRenderPass_, vertexCount, instanceCount, firstVertex,
                              firstInstance);
  }
}

void H2PackedDecoder::RenderDrawIndexed(uint32_t indexCount, uint32_t instanceCount,
                                        uint32_t firstIndex, int32_t baseVertex,
                                        uint32_t firstInstance) {
  if (currentBundleEncoder_ != nullptr) {
    wgpuRenderBundleEncoderDrawIndexed(currentBundleEncoder_, indexCount, instanceCount,
                                       firstIndex, baseVertex, firstInstance);
  } else if (currentRenderPass_ != nullptr) {
    wgpuRenderPassEncoderDrawIndexed(currentRenderPass_, indexCount, instanceCount, firstIndex,
                                     baseVertex, firstInstance);
  }
}

void H2PackedDecoder::RenderDrawIndexedIndirect(WGPUBuffer buffer, uint64_t offset) {
  if (currentBundleEncoder_ != nullptr) {
    wgpuRenderBundleEncoderDrawIndexedIndirect(currentBundleEncoder_, buffer, offset);
  } else if (currentRenderPass_ != nullptr) {
    wgpuRenderPassEncoderDrawIndexedIndirect(currentRenderPass_, buffer, offset);
  }
}

void H2PackedDecoder::SetPhaseTiming(bool enabled) {
  phaseTiming_ = H2PhaseTiming();
  phaseTimingEnabled_ = enabled;
}

void H2PackedDecoder::RecordFrame(H2DecodeStats &stats) {
  recording_ = true;
  submitNs_ = 0;
  recordedDraws_ = 0;
  recordedDispatches_ = 0;
  recordErrors_ = 0;
  skippedUploads_ = 0;
  uploadCalls_ = 0;
  uploadedBytes_ = 0;
  skippedOversizeUploads_ = 0;
  skippedMultisampleCopies_ = 0;
  frameCopyBufferId_ = 0;
  currentEncoder_ = nullptr;
  currentRenderPass_ = nullptr;
  currentComputePass_ = nullptr;
  pendingRenderPass_ = false;
  pendingPass_ = H2PendingPass();
  passViews_.clear();
  pendingCommandBuffers_.clear();
  gpuTimestampPending_ = false;
  renderPassCounter_ = 0;

  if (gpuTimingSupported_) {
    WGPUCommandEncoder timingEncoder = wgpuDeviceCreateCommandEncoder(device_, nullptr);
    if (timingEncoder != nullptr) {
      wgpuCommandEncoderWriteTimestamp(timingEncoder, timingQuerySet_, 0);
      WGPUCommandBuffer timingBuffer = wgpuCommandEncoderFinish(timingEncoder, nullptr);
      if (timingBuffer != nullptr) pendingCommandBuffers_.push_back(timingBuffer);
      wgpuCommandEncoderRelease(timingEncoder);
    }
  }

  if (phaseTimingEnabled_) {
    phaseTiming_.frames++;
  }
  for (const H2PackedCall &call : frameCalls_) {
    if (!phaseTimingEnabled_) {
      DecodeCall(call, false, stats);
      continue;
    }
    const uint64_t start = NowNs();
    DecodeCall(call, false, stats);
    const uint64_t elapsed = NowNs() - start;
    switch (call.op) {
      case 4: phaseTiming_.createBindGroupNs += elapsed; break;
      case 40:
      case 60: phaseTiming_.setPipelineNs += elapsed; break;
      case 41:
      case 61: phaseTiming_.setBindGroupNs += elapsed; break;
      case 42: phaseTiming_.setVertexBufferNs += elapsed; break;
      case 46:
      case 47:
      case 48: phaseTiming_.drawNs += elapsed; break;
      case 62: phaseTiming_.dispatchNs += elapsed; break;
      case 30:
      case 31:
      case 37:
      case 50:
      case 63: phaseTiming_.passNs += elapsed; break;
      case 20:
      case 32:
      case 33:
      case 36: phaseTiming_.copyNs += elapsed; break;
      default:
        if (call.dataBytes > 0) {
          phaseTiming_.uploadNs += elapsed;
        } else {
          phaseTiming_.otherNs += elapsed;
        }
        break;
    }
  }

  if (currentRenderPass_ != nullptr) {
    wgpuRenderPassEncoderEnd(currentRenderPass_);
    wgpuRenderPassEncoderRelease(currentRenderPass_);
    currentRenderPass_ = nullptr;
  }
  if (currentComputePass_ != nullptr) {
    wgpuComputePassEncoderEnd(currentComputePass_);
    wgpuComputePassEncoderRelease(currentComputePass_);
    currentComputePass_ = nullptr;
  }
  currentRenderGroupIds_.clear();
  currentRenderGroupOffsets_.clear();
  currentRenderGroupNatives_.clear();
  currentComputeGroupIds_.clear();
  currentComputeGroupOffsets_.clear();
  currentComputeGroupNatives_.clear();
  if (currentEncoder_ != nullptr) {
    WGPUCommandBuffer commandBuffer = wgpuCommandEncoderFinish(currentEncoder_, nullptr);
    if (commandBuffer != nullptr) {
      pendingCommandBuffers_.push_back(commandBuffer);
    }
    currentEncoder_ = nullptr;
  }
  if (gpuTimingSupported_) {
    WGPUCommandEncoder timingEncoder = wgpuDeviceCreateCommandEncoder(device_, nullptr);
    if (timingEncoder != nullptr) {
      wgpuCommandEncoderWriteTimestamp(timingEncoder, timingQuerySet_, 1);
      wgpuCommandEncoderResolveQuerySet(timingEncoder, timingQuerySet_, 0, 2,
                                        timingResolveBuffer_, 0);
      wgpuCommandEncoderCopyBufferToBuffer(timingEncoder, timingResolveBuffer_, 0,
                                           timingReadBuffer_, 0, 2 * sizeof(uint64_t));
      WGPUCommandBuffer timingBuffer = wgpuCommandEncoderFinish(timingEncoder, nullptr);
      if (timingBuffer != nullptr) {
        pendingCommandBuffers_.push_back(timingBuffer);
        gpuTimestampPending_ = true;
      }
      wgpuCommandEncoderRelease(timingEncoder);
    }
  }
  if (!pendingCommandBuffers_.empty()) {
    wgpuQueueSubmit(queue_, pendingCommandBuffers_.size(), pendingCommandBuffers_.data());
    for (WGPUCommandBuffer commandBuffer : pendingCommandBuffers_) {
      wgpuCommandBufferRelease(commandBuffer);
    }
    pendingCommandBuffers_.clear();
  }
  for (WGPUTextureView view : passViews_) {
    wgpuTextureViewRelease(view);
  }
  passViews_.clear();
  if (renderBundles_ && !bundlesReady_ && !cachedRenderBundles_.empty()) {
    bundlesReady_ = true;
  }
  recording_ = false;
}

void H2PackedDecoder::WaitForQueue() {
  H2QueueWait wait;
  WGPUQueueWorkDoneCallbackInfo callback = {};
  callback.mode = WGPUCallbackMode_AllowSpontaneous;
  callback.callback = QueueDoneCallback;
  callback.userdata1 = &wait;
  wgpuQueueOnSubmittedWorkDone(queue_, callback);
  for (int elapsed = 0; elapsed < 10000 && !wait.done.load(); elapsed++) {
    wgpuInstanceProcessEvents(instance_);
    usleep(1000);
  }
  if (!wait.done.load()) {
    Log("H2DECODE_RECORD_WAIT: timed out");
  }
}

void H2PackedDecoder::ReadBackAfterFrame(H2RecordStats &stats) {
  const uint64_t readbackStart = NowNs();
  WGPUBuffer buffer = nullptr;
  size_t size = 0;
  if (readbackBuffer_ != nullptr) {
    buffer = readbackBuffer_;
    size = readbackBufferSize_;
  } else if (frameCopyBufferId_ != 0) {
    const H2Handle *handle = handles_->Find(frameCopyBufferId_);
    if (handle != nullptr && handle->kind == H2HandleKind::Buffer && handle->native != nullptr) {
      buffer = static_cast<WGPUBuffer>(handle->native);
      size = handle->size;
    }
  }
  if (buffer == nullptr || size == 0) {
    Log("H2DECODE_RECORD_READBACK: no copy destination");
    return;
  }
  H2MapWait wait;
  WGPUBufferMapCallbackInfo callback = {};
  callback.mode = WGPUCallbackMode_AllowSpontaneous;
  callback.callback = MapDoneCallback;
  callback.userdata1 = &wait;
  wgpuBufferMapAsync(buffer, WGPUMapMode_Read, 0, size, callback);
  for (int elapsed = 0; elapsed < 10000 && !wait.done.load(); elapsed++) {
    wgpuInstanceProcessEvents(instance_);
    usleep(1000);
  }
  if (!wait.done.load() || wait.status != WGPUMapAsyncStatus_Success) {
    Log("H2DECODE_RECORD_READBACK: map failed status=%u", static_cast<unsigned>(wait.status));
    return;
  }
  const uint8_t *data = static_cast<const uint8_t *>(
      wgpuBufferGetConstMappedRange(buffer, 0, size));
  if (data == nullptr) {
    Log("H2DECODE_RECORD_READBACK: no mapped range");
    wgpuBufferUnmap(buffer);
    return;
  }
  uint64_t nonZero = 0;
  uint64_t checksum = 1469598103934665603ull;
  for (size_t index = 0; index < size; index++) {
    checksum ^= data[index];
    checksum *= 1099511628211ull;
    if (data[index] != 0) nonZero++;
  }
  wgpuBufferUnmap(buffer);
  stats.readbackBytes = size;
  stats.readbackNonZero = nonZero;
  stats.readbackChecksum = checksum;
  stats.readbackOk = nonZero > 0;
  stats.readbackMilliseconds = static_cast<double>(NowNs() - readbackStart) / 1.0e6;
  Log("H2DECODE_RECORD_READBACK: bytes=%zu nonZero=%llu checksum=%llu ok=%d ms=%.3f", size,
      static_cast<unsigned long long>(nonZero),
      static_cast<unsigned long long>(checksum), stats.readbackOk ? 1 : 0,
      stats.readbackMilliseconds);
}

WGPUTextureView H2PackedDecoder::CreatePassView(uint32_t id, WGPUTextureFormat format,
                                                WGPUTextureViewDimension dimension) {
  if (id == 0) {
    return nullptr;
  }
  const H2Handle *handle = handles_->Find(id);
  if (handle == nullptr || handle->kind != H2HandleKind::Texture || handle->native == nullptr) {
    recordErrors_++;
    Log("H2DECODE_RECORD_VIEW: texture id=%u is missing", id);
    return nullptr;
  }
  WGPUTextureViewDescriptor descriptor = {};
  descriptor.format = format;
  descriptor.dimension = dimension;
  descriptor.mipLevelCount = WGPU_MIP_LEVEL_COUNT_UNDEFINED;
  descriptor.arrayLayerCount = WGPU_ARRAY_LAYER_COUNT_UNDEFINED;
  descriptor.aspect = WGPUTextureAspect_All;
  WGPUTextureView view =
      wgpuTextureCreateView(static_cast<WGPUTexture>(handle->native), &descriptor);
  if (view == nullptr) {
    recordErrors_++;
    Log("H2DECODE_RECORD_VIEW: view creation failed for id=%u", id);
    return nullptr;
  }
  passViews_.push_back(view);
  return view;
}

WGPUBuffer H2PackedDecoder::ResolveBufferHandle(uint32_t id) {
  const H2Handle *handle = id == 0 ? nullptr : handles_->Find(id);
  if (handle == nullptr || handle->kind != H2HandleKind::Buffer || handle->native == nullptr) {
    recordErrors_++;
    Log("H2DECODE_RECORD_BUFFER: buffer id=%u is missing", id);
    return nullptr;
  }
  return static_cast<WGPUBuffer>(handle->native);
}


void H2PackedDecoder::BeginRenderPassRecord(const std::vector<H2ColorAttachmentData> &colors,
                                            bool hasDepth, const H2DepthAttachmentData &depth,
                                            const std::string &label) {
  currentPassIndex_ = renderPassCounter_++;
  pendingPass_.colors = colors;
  pendingPass_.hasDepth = hasDepth;
  pendingPass_.depth = depth;
  pendingPass_.label = label;
  currentRenderGroupIds_.clear();
  currentRenderGroupOffsets_.clear();
  currentRenderGroupNatives_.clear();
  uint32_t width = 1280;
  uint32_t height = 720;
  for (const H2ColorAttachmentData &color : colors) {
    if (color.width > width) width = color.width;
    if (color.height > height) height = color.height;
  }
  if (hasDepth) {
    if (depth.width > width) width = depth.width;
    if (depth.height > height) height = depth.height;
  }
  pendingPass_.width = width;
  pendingPass_.height = height;
  pendingRenderPass_ = true;
}

WGPUTexture H2PackedDecoder::SyntheticColorTarget(WGPUTextureFormat format, uint32_t sampleCount,
                                                  uint32_t width, uint32_t height) {
  const uint64_t key = (static_cast<uint64_t>(width) << 48) |
                       (static_cast<uint64_t>(height) << 32) |
                       (static_cast<uint64_t>(sampleCount) << 24) |
                       static_cast<uint32_t>(format);
  auto found = syntheticColorTargets_.find(key);
  if (found != syntheticColorTargets_.end()) return found->second;
  WGPUTextureDescriptor descriptor = {};
  descriptor.size = WGPUExtent3D{width, height, 1};
  descriptor.format = format;
  descriptor.sampleCount = sampleCount;
  descriptor.usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc;
  descriptor.dimension = WGPUTextureDimension_2D;
  descriptor.mipLevelCount = 1;
  WGPUTexture texture = wgpuDeviceCreateTexture(device_, &descriptor);
  if (texture != nullptr) syntheticColorTargets_[key] = texture;
  return texture;
}

WGPUTexture H2PackedDecoder::SyntheticDepthTarget(WGPUTextureFormat format, uint32_t sampleCount,
                                                  uint32_t width, uint32_t height) {
  const uint64_t key = (static_cast<uint64_t>(width) << 48) |
                       (static_cast<uint64_t>(height) << 32) |
                       (static_cast<uint64_t>(sampleCount) << 24) |
                       static_cast<uint32_t>(format);
  auto found = syntheticDepthTargets_.find(key);
  if (found != syntheticDepthTargets_.end()) return found->second;
  WGPUTextureDescriptor descriptor = {};
  descriptor.size = WGPUExtent3D{width, height, 1};
  descriptor.format = format;
  descriptor.sampleCount = sampleCount;
  descriptor.usage = WGPUTextureUsage_RenderAttachment;
  descriptor.dimension = WGPUTextureDimension_2D;
  descriptor.mipLevelCount = 1;
  WGPUTexture texture = wgpuDeviceCreateTexture(device_, &descriptor);
  if (texture != nullptr) syntheticDepthTargets_[key] = texture;
  return texture;
}

WGPUTextureView H2PackedDecoder::CachedPassView(WGPUTexture texture) {
  if (texture == nullptr) return nullptr;
  auto found = cachedPassViews_.find(texture);
  if (found != cachedPassViews_.end()) return found->second;
  WGPUTextureView view = wgpuTextureCreateView(texture, nullptr);
  if (view != nullptr) cachedPassViews_[texture] = view;
  return view;
}

std::string H2PackedDecoder::PassCacheKey() const {
  std::string key = std::to_string(currentPipelineId_);
  key += ':';
  key += std::to_string(pendingPass_.width);
  key += ':';
  key += std::to_string(pendingPass_.height);
  key += ':';
  key += std::to_string(pendingPass_.colors.size());
  for (const H2ColorAttachmentData &color : pendingPass_.colors) {
    key += ':';
    key += std::to_string(color.viewId);
    key += ':';
    key += std::to_string(color.resolveId);
  }
  key += pendingPass_.hasDepth ? ":d:" : ":n:";
  if (pendingPass_.hasDepth) {
    key += std::to_string(pendingPass_.depth.viewId);
  }
  return key;
}

void H2PackedDecoder::EnsureRenderPass() {
  if (currentRenderPass_ != nullptr || !pendingRenderPass_) return;
  if (currentEncoder_ == nullptr) {
    recordErrors_++;
    pendingRenderPass_ = false;
    return;
  }
  std::string passKey;
  if (cachePassSetup_) {
    passKey = PassCacheKey();
    auto cached = cachedPasses_.find(passKey);
    if (cached != cachedPasses_.end()) {
      WGPURenderPassDescriptor descriptor = {};
      descriptor.label = WGPUStringView{pendingPass_.label.data(), pendingPass_.label.size()};
      descriptor.colorAttachmentCount = cached->second.attachments.size();
      descriptor.colorAttachments = cached->second.attachments.data();
      descriptor.depthStencilAttachment =
          cached->second.useDepth ? &cached->second.depth : nullptr;
      currentRenderPass_ = wgpuCommandEncoderBeginRenderPass(currentEncoder_, &descriptor);
      currentPassColorFormats_ = cached->second.colorFormats;
      currentPassColorSamples_ = cached->second.colorSamples;
      currentPassDepthFormat_ = cached->second.depthFormat;
      currentPassDepthSample_ = cached->second.depthSample;
      pendingRenderPass_ = false;
      if (currentRenderPass_ == nullptr) {
        recordErrors_++;
        Log("H2DECODE_RECORD_PASS: cached begin render pass failed");
      } else if (renderBundles_ && !bundlesReady_) {
        BeginBundleEncoder();
      }
      return;
    }
  }
  auto summaryIt = pipelineSummaries_.find(currentPipelineId_);
  if (summaryIt == pipelineSummaries_.end()) {
    recordErrors_++;
    Log("H2DECODE_RECORD_PASS: pipeline %u has no attachment state", currentPipelineId_);
    pendingRenderPass_ = false;
    return;
  }
  const H2PipelineSummary &summary = summaryIt->second;
  std::vector<WGPURenderPassColorAttachment> attachments;
  attachments.reserve(summary.targetCount);
  currentPassColorFormats_.clear();
  currentPassColorSamples_.clear();
  static int fallbackLogs = 0;
  for (uint32_t index = 0; index < summary.targetCount; index++) {
    const H2ColorAttachmentData *traceColor =
        index < pendingPass_.colors.size() ? &pendingPass_.colors[index] : nullptr;
    WGPUTexture colorTexture = nullptr;
    WGPUTextureView colorView = nullptr;
    bool colorHasCopySrc = false;
    bool realColor = false;
    const bool finalPass = summary.label == "final";
    if (traceColor != nullptr &&
        (finalPass || (traceColor->format == summary.targetFormat &&
                       traceColor->sampleCount == summary.sampleCount))) {
      const H2Handle *handle = handles_->Find(traceColor->viewId);
      if (handle != nullptr && handle->kind == H2HandleKind::Texture &&
          handle->native != nullptr && handle->format == traceColor->format &&
          handle->sampleCount == traceColor->sampleCount &&
          (handle->usage & WGPUTextureUsage_RenderAttachment) != 0) {
        colorView = cachePassSetup_
                        ? CachedPassView(static_cast<WGPUTexture>(handle->native))
                        : wgpuTextureCreateView(static_cast<WGPUTexture>(handle->native), nullptr);
        if (colorView != nullptr) {
          colorTexture = static_cast<WGPUTexture>(handle->native);
          colorHasCopySrc = (handle->usage & WGPUTextureUsage_CopySrc) != 0;
          if (!cachePassSetup_) passViews_.push_back(colorView);
          realColor = true;
        }
      }
    }
    if (!realColor && traceColor != nullptr && summary.label != "final") {
      static int traceLogs = 0;
      if (traceLogs < 6) {
        traceLogs++;
        const H2Handle *traceHandle = handles_->Find(traceColor->viewId);
        Log("H2DECODE_PASS_TRACE: pipeline=%u view=%u colorFmt=%d colorSample=%u summaryFmt=%d summarySample=%u handle=%d handleFmt=%d handleSample=%u usage=%u", currentPipelineId_,
            traceColor->viewId, static_cast<int>(traceColor->format), traceColor->sampleCount,
            static_cast<int>(summary.targetFormat), summary.sampleCount,
            traceHandle != nullptr ? 1 : 0,
            traceHandle != nullptr ? static_cast<int>(traceHandle->format) : -1,
            traceHandle != nullptr ? traceHandle->sampleCount : 0,
            traceHandle != nullptr ? traceHandle->usage : 0);
      }
    }
    const bool finalReadbackFallback = summary.label == "final" && !colorHasCopySrc;
    if (!realColor || finalReadbackFallback) {
      realColor = false;
      colorTexture = SyntheticColorTarget(summary.targetFormat, summary.sampleCount,
                                          pendingPass_.width, pendingPass_.height);
      if (colorTexture == nullptr) continue;
      colorView = cachePassSetup_ ? CachedPassView(colorTexture)
                                  : wgpuTextureCreateView(colorTexture, nullptr);
      if (colorView == nullptr) continue;
      colorHasCopySrc = true;
      if (!cachePassSetup_) passViews_.push_back(colorView);
      if (fallbackLogs < 4) {
        fallbackLogs++;
        Log("H2DECODE_PASS_FALLBACK: pipeline=%u color=%u target=%d sample=%u", currentPipelineId_,
            index, static_cast<int>(summary.targetFormat), summary.sampleCount);
      }
      if (sceneReadbackTexture_ == nullptr) {
        WGPUTextureDescriptor colorDescriptor = {};
        colorDescriptor.size = WGPUExtent3D{pendingPass_.width, pendingPass_.height, 1};
        colorDescriptor.format = summary.targetFormat;
        colorDescriptor.sampleCount = summary.sampleCount;
        colorDescriptor.usage = WGPUTextureUsage_RenderAttachment |
                                WGPUTextureUsage_CopySrc |
                                WGPUTextureUsage_TextureBinding;
        colorDescriptor.dimension = WGPUTextureDimension_2D;
        colorDescriptor.mipLevelCount = 1;
        WGPUTexture sceneColor = wgpuDeviceCreateTexture(device_, &colorDescriptor);
        if (sceneColor != nullptr) {
          sceneTargets_.push_back(sceneColor);
          WGPUTextureView sceneColorView =
              cachePassSetup_ ? CachedPassView(sceneColor)
                              : wgpuTextureCreateView(sceneColor, nullptr);
          if (sceneColorView != nullptr) {
            if (!cachePassSetup_) passViews_.push_back(sceneColorView);
            colorTexture = sceneColor;
            colorView = sceneColorView;
            if (summary.sampleCount > 1) {
              WGPUTextureDescriptor resolveDescriptor = colorDescriptor;
              resolveDescriptor.sampleCount = 1;
              WGPUTexture sceneResolve = wgpuDeviceCreateTexture(device_, &resolveDescriptor);
              if (sceneResolve != nullptr) {
                sceneTargets_.push_back(sceneResolve);
                sceneReadbackTexture_ = sceneResolve;
              }
            } else {
              sceneReadbackTexture_ = sceneColor;
            }
            sceneReadbackFormat_ = summary.targetFormat;
            sceneReadbackWidth_ = pendingPass_.width;
            sceneReadbackHeight_ = pendingPass_.height;
            Log("H2DECODE_SCENE_TARGET: %ux%u format=%d sample=%u", pendingPass_.width,
                pendingPass_.height, static_cast<int>(summary.targetFormat),
                summary.sampleCount);
          }
        }
      }
    }

    WGPUTexture resolveTexture = nullptr;
    WGPUTextureView resolveView = nullptr;
    bool resolveHasCopySrc = false;
    if (summary.sampleCount > 1) {
      const H2Handle *resolveHandle =
          traceColor != nullptr && traceColor->resolveId != 0
              ? handles_->Find(traceColor->resolveId)
              : nullptr;
      if (resolveHandle != nullptr && resolveHandle->kind == H2HandleKind::Texture &&
          resolveHandle->native != nullptr && resolveHandle->format == summary.targetFormat &&
          resolveHandle->sampleCount == 1 && traceColor != nullptr &&
          resolveHandle->width == traceColor->width &&
          resolveHandle->height == traceColor->height &&
          (resolveHandle->usage & WGPUTextureUsage_RenderAttachment) != 0) {
        resolveView = cachePassSetup_
                          ? CachedPassView(static_cast<WGPUTexture>(resolveHandle->native))
                          : wgpuTextureCreateView(static_cast<WGPUTexture>(resolveHandle->native),
                                                  nullptr);
        if (resolveView != nullptr) {
          resolveTexture = static_cast<WGPUTexture>(resolveHandle->native);
          resolveHasCopySrc = (resolveHandle->usage & WGPUTextureUsage_CopySrc) != 0;
          if (!cachePassSetup_) passViews_.push_back(resolveView);
        }
      }
      if (resolveView == nullptr) {
        const uint32_t resolveWidth =
            traceColor != nullptr && traceColor->width != 0 ? traceColor->width
                                                            : pendingPass_.width;
        const uint32_t resolveHeight =
            traceColor != nullptr && traceColor->height != 0 ? traceColor->height
                                                             : pendingPass_.height;
        WGPUTextureDescriptor resolveDescriptor = {};
        resolveDescriptor.size = WGPUExtent3D{resolveWidth, resolveHeight, 1};
        resolveDescriptor.format = summary.targetFormat;
        resolveDescriptor.sampleCount = 1;
        resolveDescriptor.usage = WGPUTextureUsage_RenderAttachment |
                                  WGPUTextureUsage_CopySrc |
                                  WGPUTextureUsage_TextureBinding;
        resolveDescriptor.dimension = WGPUTextureDimension_2D;
        resolveDescriptor.mipLevelCount = 1;
        resolveTexture = wgpuDeviceCreateTexture(device_, &resolveDescriptor);
        if (resolveTexture != nullptr) {
          if (sceneTargets_.size() < 32) sceneTargets_.push_back(resolveTexture);
          litResolveTexture_ = resolveTexture;
          litResolveFormat_ = summary.targetFormat;
          litResolveWidth_ = resolveWidth;
          litResolveHeight_ = resolveHeight;
          resolveView = cachePassSetup_ ? CachedPassView(resolveTexture)
                                        : wgpuTextureCreateView(resolveTexture, nullptr);
          if (resolveView != nullptr) {
            resolveHasCopySrc = true;
            if (!cachePassSetup_) passViews_.push_back(resolveView);
            Log("H2DECODE_LIT_RESOLVE: %ux%u format=%d", resolveWidth, resolveHeight,
                static_cast<int>(summary.targetFormat));
          }
        }
      }
    }

    if (resolveTexture != nullptr && resolveHasCopySrc) {
      lastReadbackTexture_ = resolveTexture;
      lastReadbackFormat_ = summary.targetFormat;
      lastReadbackWidth_ = pendingPass_.width;
      lastReadbackHeight_ = pendingPass_.height;
    } else if (summary.sampleCount == 1 && colorTexture != nullptr && colorHasCopySrc) {
      lastReadbackTexture_ = colorTexture;
      lastReadbackFormat_ = summary.targetFormat;
      lastReadbackWidth_ = pendingPass_.width;
      lastReadbackHeight_ = pendingPass_.height;
    }
    if (summary.label == "final") {
      const WGPUTextureFormat finalFormat =
          traceColor != nullptr ? traceColor->format : summary.targetFormat;
      if (resolveTexture != nullptr && resolveHasCopySrc) {
        finalReadbackTexture_ = resolveTexture;
        finalReadbackFormat_ = finalFormat;
        finalReadbackWidth_ = pendingPass_.width;
        finalReadbackHeight_ = pendingPass_.height;
        finalReadbackValid_ = true;
      } else if (summary.sampleCount == 1 && colorTexture != nullptr && colorHasCopySrc) {
        finalReadbackTexture_ = colorTexture;
        finalReadbackFormat_ = finalFormat;
        finalReadbackWidth_ = pendingPass_.width;
        finalReadbackHeight_ = pendingPass_.height;
        finalReadbackValid_ = true;
      }
    }

    WGPURenderPassColorAttachment attachment = {};
    attachment.view = colorView;
    attachment.resolveTarget = resolveView;
    attachment.depthSlice = WGPU_DEPTH_SLICE_UNDEFINED;
    if (traceColor != nullptr) {
      attachment.loadOp = traceColor->loadOp;
      attachment.storeOp = traceColor->storeOp;
      attachment.clearValue = traceColor->clear;
    } else {
      attachment.loadOp = WGPULoadOp_Clear;
      attachment.storeOp = WGPUStoreOp_Store;
      attachment.clearValue = WGPUColor{0.1, 0.2, 0.3, 1.0};
    }
    if (summary.label == "final") {
      Log("H2DECODE_FINAL_TARGET: color=%u format=%d sample=%u load=%d store=%d", index,
          static_cast<int>(traceColor != nullptr ? traceColor->format : summary.targetFormat),
          traceColor != nullptr ? traceColor->sampleCount : summary.sampleCount,
          static_cast<int>(attachment.loadOp), static_cast<int>(attachment.storeOp));
    }
    attachments.push_back(attachment);
    currentPassColorFormats_.push_back(
        summary.label == "final" && traceColor != nullptr ? traceColor->format
                                                          : summary.targetFormat);
    currentPassColorSamples_.push_back(summary.sampleCount);
  }

  WGPURenderPassDepthStencilAttachment depth = {};
  bool useDepth = false;
  if (summary.hasDepth) {
    const H2DepthAttachmentData *traceDepth =
        pendingPass_.hasDepth ? &pendingPass_.depth : nullptr;
    bool realDepth = false;
    if (traceDepth != nullptr && traceDepth->format == summary.depthFormat &&
        traceDepth->sampleCount == summary.sampleCount) {
      const H2Handle *handle = handles_->Find(traceDepth->viewId);
      if (handle != nullptr && handle->kind == H2HandleKind::Texture &&
          handle->native != nullptr && handle->format == summary.depthFormat &&
          handle->sampleCount == summary.sampleCount &&
          (handle->usage & WGPUTextureUsage_RenderAttachment) != 0) {
        WGPUTextureView view =
            cachePassSetup_ ? CachedPassView(static_cast<WGPUTexture>(handle->native))
                            : wgpuTextureCreateView(static_cast<WGPUTexture>(handle->native),
                                                    nullptr);
        if (view != nullptr) {
          if (!cachePassSetup_) passViews_.push_back(view);
          depth.view = view;
          depth.depthLoadOp = traceDepth->depthLoadOp;
          depth.depthStoreOp = traceDepth->depthStoreOp;
          depth.depthClearValue = traceDepth->depthClear;
          depth.stencilLoadOp = traceDepth->stencilLoadOp;
          depth.stencilStoreOp = traceDepth->stencilStoreOp;
          depth.stencilClearValue = traceDepth->stencilClear;
          realDepth = true;
        }
      }
    }
    if (!realDepth) {
      WGPUTexture texture = SyntheticDepthTarget(summary.depthFormat, summary.sampleCount,
                                                 pendingPass_.width, pendingPass_.height);
      if (texture != nullptr) {
        WGPUTextureView view = cachePassSetup_ ? CachedPassView(texture)
                                               : wgpuTextureCreateView(texture, nullptr);
        if (view != nullptr) {
          if (!cachePassSetup_) passViews_.push_back(view);
          depth.view = view;
          depth.depthLoadOp = WGPULoadOp_Clear;
          depth.depthStoreOp = WGPUStoreOp_Store;
          depth.depthClearValue = 1.0;
          depth.stencilLoadOp = WGPULoadOp_Undefined;
          depth.stencilStoreOp = WGPUStoreOp_Undefined;
          realDepth = true;
        }
      }
    }
    useDepth = realDepth && depth.view != nullptr;
  }
  WGPURenderPassDescriptor descriptor = {};
  descriptor.label = WGPUStringView{pendingPass_.label.data(), pendingPass_.label.size()};
  descriptor.colorAttachmentCount = attachments.size();
  descriptor.colorAttachments = attachments.data();
  descriptor.depthStencilAttachment = useDepth ? &depth : nullptr;
  currentRenderPass_ = wgpuCommandEncoderBeginRenderPass(currentEncoder_, &descriptor);
  currentPassDepthFormat_ = useDepth ? summary.depthFormat : WGPUTextureFormat_Undefined;
  currentPassDepthSample_ = useDepth ? summary.sampleCount : 0;
  pendingRenderPass_ = false;
  if (currentRenderPass_ == nullptr) {
    recordErrors_++;
    Log("H2DECODE_RECORD_PASS: begin render pass failed");
  } else if (renderBundles_ && !bundlesReady_) {
    BeginBundleEncoder();
  }
  if (currentRenderPass_ != nullptr && cachePassSetup_) {
    H2CachedPass cached;
    cached.attachments = attachments;
    cached.useDepth = useDepth;
    cached.depth = depth;
    cached.colorFormats = currentPassColorFormats_;
    cached.colorSamples = currentPassColorSamples_;
    cached.depthFormat = currentPassDepthFormat_;
    cached.depthSample = currentPassDepthSample_;
    cachedPasses_[passKey] = std::move(cached);
  }
}

void H2PackedDecoder::RecordReadbackPass() {
  if (currentEncoder_ == nullptr) return;
  // The final target carries no colour while the synthetic lit target's alpha is zero, so the
  // lit resolve is the target that holds the recorded geometry.
  WGPUTexture readbackTexture =
      litResolveTexture_ != nullptr ? litResolveTexture_
          : (finalReadbackValid_ ? finalReadbackTexture_
             : sceneReadbackTexture_ != nullptr ? sceneReadbackTexture_
                                                : lastReadbackTexture_);
  WGPUTextureFormat readbackFormat =
      litResolveTexture_ != nullptr ? litResolveFormat_
          : (finalReadbackValid_ ? finalReadbackFormat_
             : sceneReadbackTexture_ != nullptr ? sceneReadbackFormat_
                                                : lastReadbackFormat_);
  uint32_t readbackWidth =
      litResolveTexture_ != nullptr ? litResolveWidth_
          : (finalReadbackValid_ ? finalReadbackWidth_
             : sceneReadbackTexture_ != nullptr ? sceneReadbackWidth_
                                                : lastReadbackWidth_);
  uint32_t readbackHeight =
      litResolveTexture_ != nullptr ? litResolveHeight_
          : (finalReadbackValid_ ? finalReadbackHeight_
             : sceneReadbackTexture_ != nullptr ? sceneReadbackHeight_
                                                : lastReadbackHeight_);
  if (readbackTexture == nullptr || readbackFormat == WGPUTextureFormat_Undefined ||
      readbackWidth == 0 || readbackHeight == 0) {
    Log("H2DECODE_RECORD_READBACK: no recorded frame target");
    return;
  }
  const uint32_t bytesPerPixel = TextureBytesPerPixel(readbackFormat);
  uint32_t bytesPerRow = readbackWidth * bytesPerPixel;
  bytesPerRow = (bytesPerRow + 255u) & ~255u;
  const uint64_t size = static_cast<uint64_t>(bytesPerRow) * readbackHeight;
  if (readbackBuffer_ == nullptr || readbackBufferSize_ < size) {
    if (readbackBuffer_ != nullptr) wgpuBufferRelease(readbackBuffer_);
    WGPUBufferDescriptor descriptor = {};
    descriptor.size = size;
    descriptor.usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst;
    readbackBuffer_ = wgpuDeviceCreateBuffer(device_, &descriptor);
    readbackBufferSize_ = readbackBuffer_ != nullptr ? size : 0;
  }
  if (readbackBuffer_ == nullptr) return;
  WGPUTexelCopyTextureInfo source = {};
  source.texture = readbackTexture;
  source.mipLevel = 0;
  source.origin = WGPUOrigin3D{0, 0, 0};
  source.aspect = WGPUTextureAspect_All;
  WGPUTexelCopyBufferInfo destination = {};
  destination.buffer = readbackBuffer_;
  destination.layout.offset = 0;
  destination.layout.bytesPerRow = bytesPerRow;
  destination.layout.rowsPerImage = readbackHeight;
  WGPUExtent3D extent = {readbackWidth, readbackHeight, 1};
  wgpuCommandEncoderCopyTextureToBuffer(currentEncoder_, &source, &destination, &extent);
  Log("H2DECODE_RECORD_READBACK_TARGET: %ux%u format=%d bytes=%llu", readbackWidth,
      readbackHeight, static_cast<int>(readbackFormat),
      static_cast<unsigned long long>(size));
}

void H2PackedDecoder::BeginComputePassRecord(const std::string &label) {
  currentComputeGroupIds_.clear();
  currentComputeGroupOffsets_.clear();
  currentComputeGroupNatives_.clear();
  if (currentEncoder_ == nullptr) {
    recordErrors_++;
    Log("H2DECODE_RECORD_PASS: no command encoder");
    return;
  }
  WGPUComputePassDescriptor descriptor = {};
  descriptor.label = WGPUStringView{label.data(), label.size()};
  currentComputePass_ = wgpuCommandEncoderBeginComputePass(currentEncoder_, &descriptor);
  if (currentComputePass_ == nullptr) {
    recordErrors_++;
    Log("H2DECODE_RECORD_PASS: begin compute pass failed");
  }
}

WGPUBuffer H2PackedDecoder::SyntheticBuffer(uint64_t size, WGPUBufferUsage usage) {
  if (size < 256) size = 256;
  size = (size + 3) & ~static_cast<uint64_t>(3);
  const uint64_t keyUsage = static_cast<uint64_t>(usage);
  auto key = std::make_pair(keyUsage, size);
  auto found = syntheticBuffers_.find(key);
  if (found != syntheticBuffers_.end()) return found->second;
  WGPUBufferDescriptor descriptor = {};
  descriptor.size = size;
  descriptor.usage = usage;
  descriptor.mappedAtCreation = false;
  WGPUBuffer buffer = wgpuDeviceCreateBuffer(device_, &descriptor);
  if (buffer != nullptr) syntheticBuffers_[key] = buffer;
  return buffer;
}

WGPUBuffer H2PackedDecoder::BufferForUsage(uint32_t id, WGPUBufferUsage required,
                                           uint64_t minSize, uint32_t traceUsage,
                                           uint64_t traceSize) {
  auto overrideIt = bufferOverrides_.find(id);
  if (overrideIt != bufferOverrides_.end()) return overrideIt->second;
  const H2Handle *handle = id == 0 ? nullptr : handles_->Find(id);
  if (handle != nullptr && handle->kind == H2HandleKind::Buffer && handle->native != nullptr &&
      (handle->usage & required) == required) {
    return static_cast<WGPUBuffer>(handle->native);
  }
  uint64_t size = handle != nullptr ? handle->size : 0;
  if (size < minSize) size = minSize;
  if (size < traceSize) size = traceSize;
  const uint64_t usage = static_cast<uint64_t>(traceUsage) | required | WGPUBufferUsage_CopyDst;
  WGPUBuffer buffer = SyntheticBuffer(size, static_cast<WGPUBufferUsage>(usage));
  if (buffer != nullptr) bufferOverrides_[id] = buffer;
  return buffer;
}

uint32_t H2PackedDecoder::FindTextureByFields(uint32_t width, uint32_t height,
                                                  WGPUTextureFormat format,
                                                  bool requireSingleSample) const {
  for (uint32_t id : textureIds_) {
    const H2Handle *texture = handles_->Find(id);
    if (texture == nullptr || texture->kind != H2HandleKind::Texture ||
        texture->native == nullptr) {
      continue;
    }
    if (texture->width != width || texture->height != height || texture->format != format) continue;
    if (requireSingleSample && texture->sampleCount != 1) continue;
    return id;
  }
  return 0;
}

uint32_t H2PackedDecoder::FindBindGroupForPipeline(uint32_t pipelineId) const {
  auto programIt = pipelinePrograms_.find(pipelineId);
  if (programIt == pipelinePrograms_.end() || programIt->second == nullptr) return 0;
  const H2ShaderProgram &program = *programIt->second;
  uint32_t best = 0;
  size_t bestCount = SIZE_MAX;
  for (const auto &pair : bindGroupBgl_) {
    const H2Handle *group = handles_->Find(pair.first);
    if (group == nullptr || group->kind != H2HandleKind::BindGroup || group->native == nullptr) {
      continue;
    }
    auto summaryIt = layoutSummaries_.find(pair.second);
    if (summaryIt == layoutSummaries_.end()) continue;
    bool all = true;
    for (uint32_t binding : program.groupZeroBindings) {
      auto typeIt = program.bindingTypes.find(binding);
      if (typeIt == program.bindingTypes.end()) {
        all = false;
        break;
      }
      const std::string &type = typeIt->second;
      uint32_t kind = 0;
      if (type.find("texture_storage") != std::string::npos) {
        kind = 3;
      } else if (type.find("texture") != std::string::npos) {
        kind = 1;
      } else if (type.find("sampler") != std::string::npos) {
        kind = 2;
      }
      bool found = false;
      for (const H2LayoutEntrySummary &entry : summaryIt->second.entries) {
        if (entry.binding == binding && entry.kind == kind) {
          found = true;
          break;
        }
      }
      if (!found) {
        all = false;
        break;
      }
    }
    if (all && summaryIt->second.entries.size() < bestCount) {
      best = pair.first;
      bestCount = summaryIt->second.entries.size();
    }
  }
  return best;
}

uint32_t H2PackedDecoder::FindBestBindGroup(uint32_t pipelineId) const {
  auto programIt = pipelinePrograms_.find(pipelineId);
  if (programIt == pipelinePrograms_.end() || programIt->second == nullptr) return 0;
  const H2ShaderProgram &program = *programIt->second;
  uint32_t best = 0;
  size_t bestMatches = 0;
  for (const auto &pair : bindGroupBgl_) {
    const H2Handle *group = handles_->Find(pair.first);
    if (group == nullptr || group->kind != H2HandleKind::BindGroup || group->native == nullptr) {
      continue;
    }
    auto summaryIt = layoutSummaries_.find(pair.second);
    if (summaryIt == layoutSummaries_.end()) continue;
    size_t matches = 0;
    for (uint32_t binding : program.groupZeroBindings) {
      auto typeIt = program.bindingTypes.find(binding);
      if (typeIt == program.bindingTypes.end()) continue;
      const std::string &type = typeIt->second;
      uint32_t kind = 0;
      if (type.find("texture_storage") != std::string::npos) {
        kind = 3;
      } else if (type.find("texture") != std::string::npos) {
        kind = 1;
      } else if (type.find("sampler") != std::string::npos) {
        kind = 2;
      }
      for (const H2LayoutEntrySummary &entry : summaryIt->second.entries) {
        if (entry.binding == binding && entry.kind == kind) {
          matches++;
          break;
        }
      }
    }
    if (matches > bestMatches) {
      best = pair.first;
      bestMatches = matches;
    }
  }
  return best;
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
  stats.dataBytes += call.dataBytes;
  stats.recordBytes += (static_cast<uint64_t>(call.wordCount) + 2) * 4 + 4 +
                       static_cast<uint64_t>(call.handleCount) * 4 + 4 +
                       static_cast<uint64_t>(call.auxCount) * 4 + 4 +
                       static_cast<uint64_t>(((call.dataBytes + 3) / 4) * 4);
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
  handle.usage = usage;
  handle.width = width;
  handle.height = height;
  handle.depthOrArrayLayers = depthOrArrayLayers;
  handle.format = textureFormat;
  handle.sampleCount = descriptor.sampleCount;
  handle.dimension = static_cast<uint32_t>(descriptor.dimension);
  handle.label = label;
  handles_->Set(id, std::move(handle));
  textureIds_.push_back(id);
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

namespace {

struct H2JsonValue {
  enum class Type { Object, String, Other };
  Type type = Type::Other;
  std::string string;
  std::map<std::string, H2JsonValue> object;
};

class H2JsonReader {
 public:
  explicit H2JsonReader(const std::string &text) : text_(text) {}

  bool Parse(H2JsonValue *out) {
    SkipSpace();
    if (!ParseValue(out)) return false;
    SkipSpace();
    return at_ == text_.size();
  }

 private:
  void SkipSpace() {
    while (at_ < text_.size() &&
           (text_[at_] == ' ' || text_[at_] == '\n' || text_[at_] == '\r' || text_[at_] == '\t')) {
      at_++;
    }
  }

  bool ParseValue(H2JsonValue *out) {
    SkipSpace();
    if (at_ >= text_.size()) return false;
    const char c = text_[at_];
    if (c == '{') return ParseObject(out);
    if (c == '"') {
      out->type = H2JsonValue::Type::String;
      return ParseString(&out->string);
    }
    return SkipOther(out);
  }

  bool ParseObject(H2JsonValue *out) {
    out->type = H2JsonValue::Type::Object;
    at_++;  // {
    SkipSpace();
    if (at_ < text_.size() && text_[at_] == '}') {
      at_++;
      return true;
    }
    while (at_ < text_.size()) {
      std::string key;
      if (!ParseString(&key)) return false;
      SkipSpace();
      if (at_ >= text_.size() || text_[at_] != ':') return false;
      at_++;
      H2JsonValue value;
      if (!ParseValue(&value)) return false;
      out->object[key] = std::move(value);
      SkipSpace();
      if (at_ < text_.size() && text_[at_] == ',') {
        at_++;
        SkipSpace();
        continue;
      }
      if (at_ < text_.size() && text_[at_] == '}') {
        at_++;
        return true;
      }
      return false;
    }
    return false;
  }

  bool ParseString(std::string *out) {
    SkipSpace();
    if (at_ >= text_.size() || text_[at_] != '"') return false;
    at_++;
    out->clear();
    while (at_ < text_.size()) {
      const char c = text_[at_++];
      if (c == '"') return true;
      if (c != '\\') {
        out->push_back(c);
        continue;
      }
      if (at_ >= text_.size()) return false;
      const char escape = text_[at_++];
      switch (escape) {
        case '"': out->push_back('"'); break;
        case '\\': out->push_back('\\'); break;
        case '/': out->push_back('/'); break;
        case 'b': out->push_back('\b'); break;
        case 'f': out->push_back('\f'); break;
        case 'n': out->push_back('\n'); break;
        case 'r': out->push_back('\r'); break;
        case 't': out->push_back('\t'); break;
        case 'u': {
          uint32_t code = 0;
          if (at_ + 4 > text_.size()) return false;
          for (int digit = 0; digit < 4; digit++) {
            const char hex = text_[at_++];
            code <<= 4;
            if (hex >= '0' && hex <= '9') code |= static_cast<uint32_t>(hex - '0');
            else if (hex >= 'a' && hex <= 'f') code |= static_cast<uint32_t>(hex - 'a' + 10);
            else if (hex >= 'A' && hex <= 'F') code |= static_cast<uint32_t>(hex - 'A' + 10);
            else return false;
          }
          if (code < 0x80) {
            out->push_back(static_cast<char>(code));
          } else if (code < 0x800) {
            out->push_back(static_cast<char>(0xC0 | (code >> 6)));
            out->push_back(static_cast<char>(0x80 | (code & 0x3F)));
          } else {
            out->push_back(static_cast<char>(0xE0 | (code >> 12)));
            out->push_back(static_cast<char>(0x80 | ((code >> 6) & 0x3F)));
            out->push_back(static_cast<char>(0x80 | (code & 0x3F)));
          }
          break;
        }
        default:
          return false;
      }
    }
    return false;
  }

  bool SkipOther(H2JsonValue *out) {
    out->type = H2JsonValue::Type::Other;
    int depth = 0;
    while (at_ < text_.size()) {
      const char c = text_[at_];
      if (c == '"') {
        std::string ignored;
        if (!ParseString(&ignored)) return false;
        continue;
      }
      if (c == '[' || c == '{') depth++;
      if (c == ']' || c == '}') {
        if (depth == 0) return true;
        depth--;
      }
      if (depth == 0 && (c == ',' || c == '}')) return true;
      at_++;
    }
    return depth == 0;
  }

  const std::string &text_;
  size_t at_ = 0;
};

}  // namespace

bool H2PackedDecoder::LoadShaders(const std::string &path, std::string *error) {
  std::vector<uint8_t> bytes;
  if (!ReadFileBytes(path, &bytes, error)) {
    return false;
  }
  const std::string text(bytes.begin(), bytes.end());
  H2JsonValue root;
  H2JsonReader reader(text);
  if (!reader.Parse(&root) || root.type != H2JsonValue::Type::Object) {
    if (error != nullptr) *error = "the shader file is not a JSON object";
    return false;
  }
  shaders_.clear();
  for (const auto &entry : root.object) {
    if (entry.second.type != H2JsonValue::Type::Object) continue;
    H2ShaderProgram program;
    const auto source = entry.second.object.find("source");
    if (source != entry.second.object.end() &&
        source->second.type == H2JsonValue::Type::String) {
      program.source = source->second.string;
      const std::string &sourceText = program.source;
      size_t at = 0;
      while ((at = sourceText.find("@group(0)", at)) != std::string::npos) {
        size_t binding = sourceText.find("@binding(", at);
        if (binding == std::string::npos) break;
        size_t cursor = binding + 9;
        uint32_t number = 0;
        bool digits = false;
        while (cursor < sourceText.size() && sourceText[cursor] >= '0' &&
               sourceText[cursor] <= '9') {
          number = number * 10 + static_cast<uint32_t>(sourceText[cursor] - '0');
          cursor++;
          digits = true;
        }
        if (digits) {
          program.groupZeroBindings.push_back(number);
          size_t varStart = sourceText.find("var", binding);
          if (varStart != std::string::npos) {
            size_t varEnd = sourceText.find(';', varStart);
            if (varEnd != std::string::npos) {
              program.bindingTypes[number] = sourceText.substr(varStart, varEnd - varStart);
            }
          }
        }
        at = binding + 9;
      }
    }
    const auto pipelines = entry.second.object.find("pipelines");
    if (pipelines != entry.second.object.end() &&
        pipelines->second.type == H2JsonValue::Type::Object) {
      for (const auto &pipeEntry : pipelines->second.object) {
        if (pipeEntry.second.type != H2JsonValue::Type::Object) continue;
        std::string vertex = "vs";
        std::string fragment = "fs";
        const auto vertexValue = pipeEntry.second.object.find("vertex");
        if (vertexValue != pipeEntry.second.object.end() &&
            vertexValue->second.type == H2JsonValue::Type::String) {
          vertex = vertexValue->second.string;
        }
        const auto fragmentValue = pipeEntry.second.object.find("fragment");
        if (fragmentValue != pipeEntry.second.object.end() &&
            fragmentValue->second.type == H2JsonValue::Type::String) {
          fragment = fragmentValue->second.string;
        }
        program.pipelines[pipeEntry.first] = {vertex, fragment};
      }
    }
    shaders_[entry.first] = std::move(program);
  }
  return !shaders_.empty();
}

bool H2PackedDecoder::CreateShaderPrograms() {
  bool ok = true;
  for (auto &entry : shaders_) {
    H2ShaderProgram &program = entry.second;
    if (program.source.empty()) {
      ok = false;
      continue;
    }
    WGPUShaderSourceWGSL wgsl = {};
    wgsl.chain.sType = WGPUSType_ShaderSourceWGSL;
    wgsl.code = WGPUStringView{program.source.data(), program.source.size()};
    WGPUShaderModuleDescriptor descriptor = {};
    descriptor.nextInChain = &wgsl.chain;
    descriptor.label = WGPUStringView{entry.first.data(), entry.first.size()};
    program.module = wgpuDeviceCreateShaderModule(device_, &descriptor);
    if (program.module == nullptr) {
      Log("H2DECODE_SHADER: %s failed", entry.first.c_str());
      ok = false;
    } else {
      setupStats_.shaderModulesLoaded++;
    }
  }
  return ok;
}

const H2ShaderProgram *H2PackedDecoder::ShaderForLabel(const std::string &label,
                                                       std::string &pipeline) const {
  const char *key = nullptr;
  if (label == "mesh lit") {
    key = "lit";
    pipeline = "main";
  } else if (label == "final") {
    key = "final";
    pipeline = "main";
  } else if (label == "mipmaps") {
    key = "mipmap";
    pipeline = "main";
  } else if (label == "mip scale") {
    key = "mipmap";
    pipeline = "scale";
  }
  if (key == nullptr) {
    return nullptr;
  }
  auto found = shaders_.find(key);
  return found == shaders_.end() ? nullptr : &found->second;
}

WGPURenderPipeline H2PackedDecoder::BuildRenderPipeline(const H2RenderPipelineData &data,
                                                         const H2ShaderProgram *program,
                                                         const std::string &vertexEntry,
                                                         const std::string &fragmentEntry,
                                                         WGPUPipelineLayout layout) {
  std::vector<std::vector<WGPUVertexAttribute>> attributeStorage(data.buffers.size());
  std::vector<WGPUVertexBufferLayout> vertexBuffers(data.buffers.size());
  for (size_t index = 0; index < data.buffers.size(); index++) {
    const H2PipelineBuffer &buffer = data.buffers[index];
    attributeStorage[index].reserve(buffer.attributes.size());
    for (const H2PipelineAttribute &attribute : buffer.attributes) {
      WGPUVertexAttribute native = {};
      native.format = attribute.format;
      native.offset = attribute.offset;
      native.shaderLocation = attribute.shaderLocation;
      attributeStorage[index].push_back(native);
    }
    WGPUVertexBufferLayout native = {};
    native.stepMode = buffer.stepMode;
    native.arrayStride = buffer.arrayStride;
    native.attributeCount = attributeStorage[index].size();
    native.attributes = attributeStorage[index].data();
    vertexBuffers[index] = native;
  }

  std::vector<WGPUBlendState> blendStates(data.targets.size());
  std::vector<WGPUColorTargetState> colorTargets(data.targets.size());
  for (size_t index = 0; index < data.targets.size(); index++) {
    const H2PipelineTarget &target = data.targets[index];
    WGPUColorTargetState native = {};
    native.format = target.format;
    native.writeMask = target.writeMask;
    if (target.hasBlend) {
      blendStates[index].color.operation = target.colorOperation;
      blendStates[index].color.srcFactor = target.colorSrcFactor;
      blendStates[index].color.dstFactor = target.colorDstFactor;
      blendStates[index].alpha.operation = target.alphaOperation;
      blendStates[index].alpha.srcFactor = target.alphaSrcFactor;
      blendStates[index].alpha.dstFactor = target.alphaDstFactor;
      native.blend = &blendStates[index];
    }
    colorTargets[index] = native;
  }

  WGPUVertexState vertex = {};
  vertex.module = program->module;
  vertex.entryPoint = WGPUStringView{vertexEntry.data(), vertexEntry.size()};
  vertex.bufferCount = vertexBuffers.size();
  vertex.buffers = vertexBuffers.data();

  WGPUFragmentState fragment = {};
  fragment.module = program->module;
  fragment.entryPoint = WGPUStringView{fragmentEntry.data(), fragmentEntry.size()};
  fragment.targetCount = colorTargets.size();
  fragment.targets = colorTargets.data();

  WGPUPrimitiveState primitive = {};
  primitive.topology = data.hasPrimitive ? data.topology : WGPUPrimitiveTopology_TriangleList;
  primitive.frontFace = data.hasPrimitive ? data.frontFace : WGPUFrontFace_CCW;
  primitive.cullMode = data.hasPrimitive ? data.cullMode : WGPUCullMode_None;
  primitive.stripIndexFormat = data.hasPrimitive ? data.stripIndexFormat : WGPUIndexFormat_Undefined;

  WGPUDepthStencilState depth = {};
  depth.format = data.depth.format;
  depth.depthWriteEnabled =
      data.depth.writeEnabled ? WGPUOptionalBool_True : WGPUOptionalBool_False;
  depth.depthCompare = data.depth.compare;
  depth.depthBias = data.depth.bias;
  depth.depthBiasSlopeScale = data.depth.biasSlopeScale;
  depth.depthBiasClamp = data.depth.biasClamp;

  WGPUMultisampleState multisample = {};
  multisample.count = data.hasMultisample ? data.sampleCount : 1;
  multisample.mask = 0xFFFFFFFFu;
  multisample.alphaToCoverageEnabled = data.alphaToCoverage;

  WGPURenderPipelineDescriptor descriptor = {};
  descriptor.label = WGPUStringView{data.label.data(), data.label.size()};
  descriptor.layout = layout;
  descriptor.vertex = vertex;
  descriptor.primitive = primitive;
  descriptor.depthStencil = data.hasDepth ? &depth : nullptr;
  descriptor.multisample = multisample;
  descriptor.fragment = data.hasFragment ? &fragment : nullptr;
  return wgpuDeviceCreateRenderPipeline(device_, &descriptor);
}

bool H2PackedDecoder::CreateRenderPipeline(uint32_t id, uint32_t layoutId,
                                           const H2RenderPipelineData &data,
                                           H2DecodeStats &stats) {
  std::string pipelineName;
  const H2ShaderProgram *program = ShaderForLabel(data.label, pipelineName);
  if (program == nullptr || program->module == nullptr) {
    AddStandIn(id, H2HandleKind::RenderPipeline, data.label, 0);
    stats.renderPipelineFailures++;
    Log("H2DECODE_PIPELINE: %s has no real shader", data.label.c_str());
    return false;
  }
  auto entry = program->pipelines.find(pipelineName);
  if (entry == program->pipelines.end()) {
    AddStandIn(id, H2HandleKind::RenderPipeline, data.label, 0);
    stats.renderPipelineFailures++;
    Log("H2DECODE_PIPELINE: %s/%s has no entry", data.label.c_str(), pipelineName.c_str());
    return false;
  }

  const uint64_t before = NowNs();
  WGPURenderPipeline pipeline = BuildRenderPipeline(data, program, entry->second.first,
                                                    entry->second.second, nullptr);
  setupCreateMs_ += static_cast<double>(NowNs() - before) / 1.0e6;
  if (pipeline == nullptr) {
    AddStandIn(id, H2HandleKind::RenderPipeline, data.label, 0);
    stats.renderPipelineFailures++;
    Log("H2DECODE_PIPELINE: %s shader=%s pipeline=%s failed", data.label.c_str(),
        pipelineName.c_str(), entry->second.first.c_str());
    return false;
  }
  H2Handle handle;
  handle.kind = H2HandleKind::RenderPipeline;
  handle.native = pipeline;
  handle.ownsNative = true;
  handle.label = data.label;
  handles_->Set(id, std::move(handle));
  renderPipelineData_[id] = data;
  pipelinePrograms_[id] = program;
  H2PipelineSummary summary;
  summary.label = data.label;
  summary.targetCount = data.targets.size();
  if (!data.targets.empty()) summary.targetFormat = data.targets[0].format;
  summary.sampleCount = data.hasMultisample ? data.sampleCount : 1;
  summary.hasDepth = data.hasDepth;
  summary.depthFormat = data.depth.format;
  pipelineSummaries_[id] = summary;
  stats.nativeRenderPipelines++;
  Log("H2DECODE_PIPELINE: %s shader=%s vertex=%s fragment=%s bindings=%zu layout=auto ok=1",
      data.label.c_str(), pipelineName.c_str(), entry->second.first.c_str(),
      entry->second.second.c_str(), program->groupZeroBindings.size());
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
  computePipelineSource_[id] = {moduleId, entryPoint};
  computePipelineBgl_.erase(id);
  stats.nativeComputePipelines++;
  return true;
}

bool H2PackedDecoder::EnsureComputePipelineForBindGroup(uint32_t bglId) {
  if (currentPipelineId_ == 0 || bglId == 0) return false;
  const H2Handle *current = handles_->Find(currentPipelineId_);
  auto builtIt = computePipelineBgl_.find(currentPipelineId_);
  if (current != nullptr && current->kind == H2HandleKind::ComputePipeline &&
      current->native != nullptr && builtIt != computePipelineBgl_.end() &&
      builtIt->second == bglId) {
    currentComputePipeline_ = static_cast<WGPUComputePipeline>(current->native);
    return true;
  }
  auto sourceIt = computePipelineSource_.find(currentPipelineId_);
  if (sourceIt == computePipelineSource_.end()) return false;
  const H2Handle *module = handles_->Find(sourceIt->second.first);
  const H2Handle *layoutHandle = handles_->Find(bglId);
  if (module == nullptr || module->kind != H2HandleKind::ShaderModule ||
      module->native == nullptr || layoutHandle == nullptr ||
      layoutHandle->kind != H2HandleKind::BindGroupLayout ||
      layoutHandle->native == nullptr) {
    return false;
  }
  WGPUBindGroupLayout bindGroupLayout = static_cast<WGPUBindGroupLayout>(layoutHandle->native);
  WGPUPipelineLayoutDescriptor layoutDescriptor = {};
  layoutDescriptor.bindGroupLayoutCount = 1;
  layoutDescriptor.bindGroupLayouts = &bindGroupLayout;
  WGPUPipelineLayout layout = wgpuDeviceCreatePipelineLayout(device_, &layoutDescriptor);
  if (layout == nullptr) return false;
  WGPUComputePipelineDescriptor descriptor = {};
  descriptor.layout = layout;
  descriptor.compute.module = static_cast<WGPUShaderModule>(module->native);
  descriptor.compute.entryPoint =
      WGPUStringView{sourceIt->second.second.data(), sourceIt->second.second.size()};
  WGPUComputePipeline pipeline = wgpuDeviceCreateComputePipeline(device_, &descriptor);
  wgpuPipelineLayoutRelease(layout);
  if (pipeline == nullptr) return false;
  H2Handle handle;
  handle.kind = H2HandleKind::ComputePipeline;
  handle.native = pipeline;
  handle.ownsNative = true;
  handles_->Set(currentPipelineId_, std::move(handle));
  computePipelineBgl_[currentPipelineId_] = bglId;
  currentComputePipeline_ = pipeline;
  return true;
}

uint32_t H2PackedDecoder::GenerateStageBgl(const H2BindGroupTemplate &t,
                                            WGPUShaderStage visibility) {
  std::vector<WGPUBindGroupLayoutEntry> entries;
  std::vector<H2LayoutEntrySummary> summary;
  entries.reserve(t.entries.size());
  for (size_t at = 0; at < t.entries.size(); at++) {
    const H2Handle *resource = handles_->Find(t.entryIds[at]);
    if (resource == nullptr) continue;
    WGPUBindGroupLayoutEntry entry = {};
    entry.binding = t.entries[at].binding;
    entry.visibility = visibility;
    H2LayoutEntrySummary item;
    item.binding = entry.binding;
    item.visibility = visibility;
    if (resource->kind == H2HandleKind::Buffer) {
      if (resource->usage & WGPUBufferUsage_Uniform) {
        entry.buffer.type = WGPUBufferBindingType_Uniform;
        item.bufferType = WGPUBufferBindingType_Uniform;
      } else {
        const bool renderStage =
            (visibility & (WGPUShaderStage_Vertex | WGPUShaderStage_Fragment)) != 0;
        entry.buffer.type = renderStage ? WGPUBufferBindingType_ReadOnlyStorage
                                        : WGPUBufferBindingType_Storage;
        item.bufferType = static_cast<uint32_t>(entry.buffer.type);
      }
      item.kind = 0;
    } else if (resource->kind == H2HandleKind::Texture) {
      entry.texture.sampleType = SampleTypeForFormat(resource->format);
      if (resource->sampleCount > 1 &&
          entry.texture.sampleType == WGPUTextureSampleType_Float) {
        entry.texture.sampleType = WGPUTextureSampleType_UnfilterableFloat;
      }
      entry.texture.multisampled = resource->sampleCount > 1;
      entry.texture.viewDimension =
          t.viewDimensions[at] != 0
              ? static_cast<WGPUTextureViewDimension>(t.viewDimensions[at])
              : WGPUTextureViewDimension_2D;
      item.kind = 1;
      item.sampleType = static_cast<uint32_t>(entry.texture.sampleType);
      item.viewDimension = static_cast<uint32_t>(entry.texture.viewDimension);
    } else if (resource->kind == H2HandleKind::Sampler) {
      entry.sampler.type = resource->compareSampler ? WGPUSamplerBindingType_Comparison
                                                    : WGPUSamplerBindingType_Filtering;
      item.kind = 2;
      item.samplerType = static_cast<uint32_t>(entry.sampler.type);
    } else {
      continue;
    }
    entries.push_back(entry);
    summary.push_back(item);
  }
  if (entries.empty()) return 0;
  WGPUBindGroupLayoutDescriptor descriptor = {};
  descriptor.entryCount = entries.size();
  descriptor.entries = entries.data();
  WGPUBindGroupLayout layout = wgpuDeviceCreateBindGroupLayout(device_, &descriptor);
  if (layout == nullptr) return 0;
  H2Handle handle;
  handle.kind = H2HandleKind::BindGroupLayout;
  handle.native = layout;
  handle.ownsNative = true;
  handle.size = static_cast<uint32_t>(entries.size());
  uint32_t id = handles_->Set(0, std::move(handle));
  H2LayoutSummary layoutSummary;
  layoutSummary.entries = summary;
  layoutSummaries_[id] = layoutSummary;
  return id;
}

bool H2PackedDecoder::EnsureRenderPipelineForBindGroup(uint32_t bglId) {
  if (currentPipelineId_ == 0 || bglId == 0) return false;
  const H2Handle *current = handles_->Find(currentPipelineId_);
  auto builtIt = renderPipelineBgl_.find(currentPipelineId_);
  if (current != nullptr && current->kind == H2HandleKind::RenderPipeline &&
      current->native != nullptr && builtIt != renderPipelineBgl_.end() &&
      builtIt->second == bglId) {
    currentRenderPipeline_ = static_cast<WGPURenderPipeline>(current->native);
    return true;
  }
  auto dataIt = renderPipelineData_.find(currentPipelineId_);
  auto programIt = pipelinePrograms_.find(currentPipelineId_);
  if (dataIt == renderPipelineData_.end() || programIt == pipelinePrograms_.end() ||
      programIt->second == nullptr) {
    return false;
  }
  const H2Handle *layoutHandle = handles_->Find(bglId);
  if (layoutHandle == nullptr || layoutHandle->kind != H2HandleKind::BindGroupLayout ||
      layoutHandle->native == nullptr) {
    return false;
  }
  std::string pipelineName;
  const H2ShaderProgram *program = programIt->second;
  ShaderForLabel(dataIt->second.label, pipelineName);
  auto entry = program->pipelines.find(pipelineName);
  if (entry == program->pipelines.end()) return false;
  H2RenderPipelineData pipelineData = dataIt->second;
  if (pipelineData.label == "final" && !currentPassColorFormats_.empty() &&
      !pipelineData.targets.empty()) {
    pipelineData.targets[0].format = currentPassColorFormats_[0];
    if (!currentPassColorSamples_.empty()) {
      pipelineData.sampleCount = currentPassColorSamples_[0];
    }
  }
  WGPUBindGroupLayout bindGroupLayout = static_cast<WGPUBindGroupLayout>(layoutHandle->native);
  WGPUPipelineLayoutDescriptor layoutDescriptor = {};
  layoutDescriptor.bindGroupLayoutCount = 1;
  layoutDescriptor.bindGroupLayouts = &bindGroupLayout;
  WGPUPipelineLayout layout = wgpuDeviceCreatePipelineLayout(device_, &layoutDescriptor);
  if (layout == nullptr) return false;
  WGPURenderPipeline pipeline =
      BuildRenderPipeline(pipelineData, program, entry->second.first, entry->second.second, layout);
  wgpuPipelineLayoutRelease(layout);
  if (pipeline == nullptr) {
    Log("H2DECODE_RECORD_PIPELINE: recreate failed id=%u bgl=%u", currentPipelineId_, bglId);
    return false;
  }
  H2Handle handle;
  handle.kind = H2HandleKind::RenderPipeline;
  handle.native = pipeline;
  handle.ownsNative = true;
  handle.label = dataIt->second.label;
  handles_->Set(currentPipelineId_, std::move(handle));
  renderPipelineBgl_[currentPipelineId_] = bglId;
  currentRenderPipeline_ = pipeline;
  return true;
}

bool H2PackedDecoder::CreateBindGroupFromTemplate(uint32_t groupId,
                                                  WGPUBindGroupLayout targetLayout,
                                                  const std::vector<uint32_t> *bindings) {
  auto templateIt = bindGroupTemplates_.find(groupId);
  if (templateIt == bindGroupTemplates_.end() || targetLayout == nullptr) return false;
  std::vector<WGPUBindGroupEntry> built;
  std::vector<WGPUTextureView> views;
  for (size_t at = 0; at < templateIt->second.entries.size(); at++) {
    WGPUBindGroupEntry entry = templateIt->second.entries[at];
    if (bindings != nullptr) {
      bool keep = false;
      for (uint32_t binding : *bindings) {
        if (binding == entry.binding) {
          keep = true;
          break;
        }
      }
      if (!keep) continue;
    }
    const H2Handle *resource = handles_->Find(templateIt->second.entryIds[at]);
    if (resource != nullptr && resource->kind == H2HandleKind::Texture &&
        resource->native != nullptr) {
      WGPUTextureViewDescriptor viewDescriptor = {};
      viewDescriptor.format = resource->format;
      viewDescriptor.dimension = templateIt->second.viewDimensions[at] != 0
                                     ? static_cast<WGPUTextureViewDimension>(
                                           templateIt->second.viewDimensions[at])
                                     : WGPUTextureViewDimension_2D;
      viewDescriptor.mipLevelCount = WGPU_MIP_LEVEL_COUNT_UNDEFINED;
      viewDescriptor.arrayLayerCount = WGPU_ARRAY_LAYER_COUNT_UNDEFINED;
      viewDescriptor.aspect = WGPUTextureAspect_All;
      entry.textureView =
          wgpuTextureCreateView(static_cast<WGPUTexture>(resource->native), &viewDescriptor);
      if (entry.textureView != nullptr) views.push_back(entry.textureView);
    }
    built.push_back(entry);
  }
  WGPUBindGroup group = nullptr;
  if (!built.empty()) {
    WGPUBindGroupDescriptor descriptor = {};
    descriptor.layout = targetLayout;
    descriptor.entryCount = built.size();
    descriptor.entries = built.data();
    group = wgpuDeviceCreateBindGroup(device_, &descriptor);
  }
  for (WGPUTextureView view : views) wgpuTextureViewRelease(view);
  if (group == nullptr) {
    Log("H2DECODE_RECORD_GROUP: create failed group=%u entries=%zu", groupId, built.size());
    return false;
  }
  H2Handle handle;
  handle.kind = H2HandleKind::BindGroup;
  handle.native = group;
  handle.ownsNative = true;
  handle.size = built.size();
  handles_->Set(groupId, std::move(handle));
  bindGroupLayoutPtr_[groupId] = targetLayout;
  return true;
}

bool H2PackedDecoder::CreateFallbackBindGroup(const H2ShaderProgram *program) {
  auto found = fallbackGroups_.find(currentPipelineId_);
  if (found != fallbackGroups_.end()) {
    if (currentRenderPass_ != nullptr) {
      RenderSetBindGroup(0, found->second, 0, nullptr);
    }
    return true;
  }
  if (program == nullptr) return false;
  const uint32_t realGroupId = FindBestBindGroup(currentPipelineId_);
  const H2BindGroupTemplate *realTemplate = nullptr;
  if (realGroupId != 0) {
    auto templateIt = bindGroupTemplates_.find(realGroupId);
    if (templateIt != bindGroupTemplates_.end()) realTemplate = &templateIt->second;
  }
  std::vector<WGPUBindGroupEntry> entries;
  std::vector<WGPUBindGroupLayoutEntry> layoutEntries;
  entries.reserve(program->groupZeroBindings.size());
  const WGPUShaderStage visibility = WGPUShaderStage_Vertex | WGPUShaderStage_Fragment;
  for (uint32_t binding : program->groupZeroBindings) {
    auto typeIt = program->bindingTypes.find(binding);
    if (typeIt == program->bindingTypes.end()) continue;
    const std::string &type = typeIt->second;
    WGPUBindGroupEntry entry = {};
    WGPUBindGroupLayoutEntry layoutEntry = {};
    entry.binding = binding;
    layoutEntry.binding = binding;
    layoutEntry.visibility = visibility;
    bool usedReal = false;
    if (binding == 0 && type.find("var<uniform>") != std::string::npos) {
      const uint64_t settingsSize = 4368;
      WGPUBuffer buffer = SyntheticBuffer(settingsSize,
                                          WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst);
      if (buffer != nullptr) {
        std::vector<uint8_t> settings(settingsSize, 0);
        const uint32_t width = pendingPass_.width != 0 ? pendingPass_.width : 1280;
        const uint32_t height = pendingPass_.height != 0 ? pendingPass_.height : 720;
        const uint32_t renderSize = width | (height << 16);
        memcpy(settings.data(), &renderSize, sizeof(renderSize));
        wgpuQueueWriteBuffer(queue_, buffer, 0, settings.data(), settings.size());
        entry.buffer = buffer;
        entry.offset = 0;
        entry.size = settingsSize;
        layoutEntry.buffer.type = WGPUBufferBindingType_Uniform;
        usedReal = true;
      }
    }
    if (!usedReal && binding == 1 && sceneReadbackTexture_ != nullptr) {
      WGPUTextureViewDescriptor viewDescriptor = {};
      viewDescriptor.format = sceneReadbackFormat_;
      viewDescriptor.dimension = WGPUTextureViewDimension_2D;
      viewDescriptor.mipLevelCount = 1;
      viewDescriptor.arrayLayerCount = 1;
      viewDescriptor.aspect = WGPUTextureAspect_All;
      WGPUTextureView view = wgpuTextureCreateView(sceneReadbackTexture_, &viewDescriptor);
      if (view != nullptr) {
        fallbackViews_.push_back(view);
        entry.textureView = view;
        layoutEntry.texture.sampleType = SampleTypeForFormat(sceneReadbackFormat_);
        layoutEntry.texture.viewDimension = WGPUTextureViewDimension_2D;
        usedReal = true;
      }
    }
    if (!usedReal && realTemplate != nullptr) {
      for (size_t at = 0; at < realTemplate->entries.size(); at++) {
        if (realTemplate->entries[at].binding != binding) continue;
        const H2Handle *resource = handles_->Find(realTemplate->entryIds[at]);
        if (resource != nullptr) {
          const uint32_t shaderKind = type.find("sampler") != std::string::npos
                                          ? 2
                                          : type.find("texture") != std::string::npos ? 1 : 0;
          WGPUTextureViewDimension shaderDimension = WGPUTextureViewDimension_2D;
          if (type.find("texture_3d") != std::string::npos) {
            shaderDimension = WGPUTextureViewDimension_3D;
          } else if (type.find("texture_2d_array") != std::string::npos) {
            shaderDimension = WGPUTextureViewDimension_2DArray;
          } else if (type.find("texture_cube") != std::string::npos) {
            shaderDimension = WGPUTextureViewDimension_Cube;
          }
          if (shaderKind == 0 && resource->kind == H2HandleKind::Buffer &&
              resource->native != nullptr) {
            entry.buffer = realTemplate->entries[at].buffer;
            entry.offset = realTemplate->entries[at].offset;
            entry.size = realTemplate->entries[at].size;
            layoutEntry.buffer.type = (resource->usage & WGPUBufferUsage_Uniform)
                                          ? WGPUBufferBindingType_Uniform
                                          : WGPUBufferBindingType_ReadOnlyStorage;
            usedReal = true;
          } else if (shaderKind == 2 && resource->kind == H2HandleKind::Sampler &&
                     resource->native != nullptr) {
            entry.sampler = realTemplate->entries[at].sampler;
            layoutEntry.sampler.type = resource->compareSampler
                                           ? WGPUSamplerBindingType_Comparison
                                           : WGPUSamplerBindingType_Filtering;
            usedReal = true;
          } else if (shaderKind == 1 && resource->kind == H2HandleKind::Texture &&
                     resource->native != nullptr &&
                     (resource->usage & WGPUTextureUsage_TextureBinding) != 0) {
            WGPUTextureViewDimension viewDimension =
                realTemplate->viewDimensions[at] != 0
                    ? static_cast<WGPUTextureViewDimension>(realTemplate->viewDimensions[at])
                    : WGPUTextureViewDimension_2D;
            if (viewDimension == shaderDimension) {
              WGPUTextureViewDescriptor viewDescriptor = {};
              viewDescriptor.format = resource->format;
              viewDescriptor.dimension = viewDimension;
              viewDescriptor.mipLevelCount = WGPU_MIP_LEVEL_COUNT_UNDEFINED;
              viewDescriptor.arrayLayerCount = WGPU_ARRAY_LAYER_COUNT_UNDEFINED;
              viewDescriptor.aspect = WGPUTextureAspect_All;
              WGPUTextureView view = wgpuTextureCreateView(
                  static_cast<WGPUTexture>(resource->native), &viewDescriptor);
              if (view != nullptr) {
                fallbackViews_.push_back(view);
                entry.textureView = view;
                layoutEntry.texture.sampleType = SampleTypeForFormat(resource->format);
                layoutEntry.texture.viewDimension = viewDimension;
                usedReal = true;
              }
            }
          }
        }
        break;
      }
    }
    if (usedReal) {
      entries.push_back(entry);
      layoutEntries.push_back(layoutEntry);
      continue;
    }
    if (type.find("var<uniform>") != std::string::npos) {
      WGPUBuffer buffer = SyntheticBuffer(65536, WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst);
      entry.buffer = buffer;
      entry.offset = 0;
      entry.size = 65536;
      layoutEntry.buffer.type = WGPUBufferBindingType_Uniform;
    } else if (type.find("var<storage") != std::string::npos) {
      WGPUBuffer buffer = SyntheticBuffer(65536, WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst);
      entry.buffer = buffer;
      entry.offset = 0;
      entry.size = 65536;
      layoutEntry.buffer.type = WGPUBufferBindingType_ReadOnlyStorage;
    } else if (type.find("sampler_comparison") != std::string::npos ||
               type.find("sampler") != std::string::npos) {
      WGPUSamplerDescriptor descriptor = {};
      descriptor.addressModeU = WGPUAddressMode_ClampToEdge;
      descriptor.addressModeV = WGPUAddressMode_ClampToEdge;
      descriptor.addressModeW = WGPUAddressMode_ClampToEdge;
      descriptor.magFilter = WGPUFilterMode_Linear;
      descriptor.minFilter = WGPUFilterMode_Linear;
      descriptor.mipmapFilter = WGPUMipmapFilterMode_Nearest;
      descriptor.maxAnisotropy = 1;
      const bool comparison = type.find("sampler_comparison") != std::string::npos;
      if (comparison) descriptor.compare = WGPUCompareFunction_Less;
      WGPUSampler sampler = wgpuDeviceCreateSampler(device_, &descriptor);
      fallbackSamplers_.push_back(sampler);
      entry.sampler = sampler;
      layoutEntry.sampler.type = comparison ? WGPUSamplerBindingType_Comparison
                                            : WGPUSamplerBindingType_Filtering;
    } else if (type.find("texture") != std::string::npos) {
      WGPUTextureFormat format = WGPUTextureFormat_RGBA8Unorm;
      WGPUTextureSampleType sampleType = WGPUTextureSampleType_Float;
      if (type.find("<u32>") != std::string::npos) {
        format = WGPUTextureFormat_R32Uint;
        sampleType = WGPUTextureSampleType_Uint;
      } else if (type.find("<i32>") != std::string::npos) {
        format = WGPUTextureFormat_R32Sint;
        sampleType = WGPUTextureSampleType_Sint;
      } else if (type.find("depth") != std::string::npos) {
        format = WGPUTextureFormat_Depth32Float;
        sampleType = WGPUTextureSampleType_Depth;
      }
      WGPUTextureViewDimension dimension = WGPUTextureViewDimension_2D;
      uint32_t depth = 1;
      if (type.find("texture_2d_array") != std::string::npos) {
        dimension = WGPUTextureViewDimension_2DArray;
      } else if (type.find("texture_3d") != std::string::npos) {
        dimension = WGPUTextureViewDimension_3D;
        depth = 4;
      } else if (type.find("texture_cube") != std::string::npos) {
        dimension = WGPUTextureViewDimension_Cube;
        depth = 6;
      }
      WGPUTextureDescriptor descriptor = {};
      descriptor.size = WGPUExtent3D{4, 4, depth};
      descriptor.format = format;
      descriptor.sampleCount = 1;
      descriptor.usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst;
      descriptor.dimension = dimension == WGPUTextureViewDimension_3D
                                 ? WGPUTextureDimension_3D
                                 : WGPUTextureDimension_2D;
      descriptor.mipLevelCount = 1;
      WGPUTexture texture = wgpuDeviceCreateTexture(device_, &descriptor);
      fallbackTextures_.push_back(texture);
      WGPUTextureViewDescriptor viewDescriptor = {};
      viewDescriptor.format = format;
      viewDescriptor.dimension = dimension;
      viewDescriptor.mipLevelCount = 1;
      viewDescriptor.arrayLayerCount = 1;
      viewDescriptor.aspect = WGPUTextureAspect_All;
      WGPUTextureView view =
          texture != nullptr ? wgpuTextureCreateView(texture, &viewDescriptor) : nullptr;
      fallbackViews_.push_back(view);
      entry.textureView = view;
      layoutEntry.texture.sampleType = sampleType;
      layoutEntry.texture.viewDimension = dimension;
      if (texture != nullptr) {
        const uint32_t layers = dimension == WGPUTextureViewDimension_Cube
                                    ? 6
                                    : depth;
        const size_t dataSize =
            static_cast<size_t>(4) * 4 * layers * 4;
        std::vector<uint8_t> fill(dataSize, 0xFF);
        WGPUTexelCopyTextureInfo destination = {};
        destination.texture = texture;
        destination.mipLevel = 0;
        destination.origin = WGPUOrigin3D{0, 0, 0};
        destination.aspect = WGPUTextureAspect_All;
        WGPUTexelCopyBufferLayout layout = {};
        layout.offset = 0;
        layout.bytesPerRow = 16;
        layout.rowsPerImage = 4;
        WGPUExtent3D extent = {4, 4, layers};
        wgpuQueueWriteTexture(queue_, &destination, fill.data(), fill.size(), &layout, &extent);
      }
    } else {
      continue;
    }
    entries.push_back(entry);
    layoutEntries.push_back(layoutEntry);
  }
  if (entries.empty()) return false;
  WGPUBindGroupLayoutDescriptor layoutDescriptor = {};
  layoutDescriptor.entryCount = layoutEntries.size();
  layoutDescriptor.entries = layoutEntries.data();
  WGPUBindGroupLayout layout = wgpuDeviceCreateBindGroupLayout(device_, &layoutDescriptor);
  if (layout == nullptr) return false;
  H2Handle layoutHandle;
  layoutHandle.kind = H2HandleKind::BindGroupLayout;
  layoutHandle.native = layout;
  layoutHandle.ownsNative = true;
  layoutHandle.size = static_cast<uint32_t>(layoutEntries.size());
  uint32_t layoutId = handles_->Set(0, std::move(layoutHandle));
  if (!EnsureRenderPipelineForBindGroup(layoutId)) {
    wgpuBindGroupLayoutRelease(layout);
    return false;
  }
  if (currentRenderPass_ != nullptr) {
    RenderSetPipeline(currentRenderPipeline_);
  }
  WGPUBindGroupDescriptor descriptor = {};
  descriptor.layout = layout;
  descriptor.entryCount = entries.size();
  descriptor.entries = entries.data();
  WGPUBindGroup group = wgpuDeviceCreateBindGroup(device_, &descriptor);
  if (group == nullptr) {
    Log("H2DECODE_RECORD_FALLBACK: create failed pipeline=%u entries=%zu",
        currentPipelineId_, entries.size());
    return false;
  }
  fallbackGroups_[currentPipelineId_] = group;
  if (currentRenderPass_ != nullptr) {
    RenderSetBindGroup(0, group, 0, nullptr);
  }
  return true;
}

bool H2PackedDecoder::CreateFinalBindGroup() {
  auto dataIt = renderPipelineData_.find(currentPipelineId_);
  if (dataIt == renderPipelineData_.end() || dataIt->second.label != "final") return false;
  auto cached = fallbackGroups_.find(currentPipelineId_);
  if (cached != fallbackGroups_.end()) {
    if (currentRenderPass_ != nullptr) {
      RenderSetPipeline(currentRenderPipeline_);
      RenderSetBindGroup(0, cached->second, 0, nullptr);
    }
    return true;
  }
  const H2Handle *scene = handles_->Find(111);
  WGPUTexture sceneTexture =
      litResolveTexture_ != nullptr
          ? litResolveTexture_
          : (scene != nullptr && scene->kind == H2HandleKind::Texture ? 
                 static_cast<WGPUTexture>(scene->native) : nullptr);
  if (sceneTexture == nullptr) return false;
  const H2Handle *layoutHandle = handles_->Find(16);
  if (layoutHandle == nullptr || layoutHandle->kind != H2HandleKind::BindGroupLayout ||
      layoutHandle->native == nullptr) {
    return false;
  }
  const H2Handle *settings = handles_->Find(95);
  const H2Handle *lut = handles_->Find(106);
  const H2Handle *sampler = handles_->Find(113);
  const H2Handle *outline = handles_->Find(111);
  const H2Handle *exposure = handles_->Find(110);
  if (settings == nullptr || settings->kind != H2HandleKind::Buffer ||
      settings->native == nullptr || lut == nullptr || lut->kind != H2HandleKind::Texture ||
      lut->native == nullptr || sampler == nullptr || sampler->kind != H2HandleKind::Sampler ||
      sampler->native == nullptr || outline == nullptr ||
      outline->kind != H2HandleKind::Texture || outline->native == nullptr ||
      exposure == nullptr || exposure->kind != H2HandleKind::Texture ||
      exposure->native == nullptr) {
    return false;
  }
  auto makeView = [&](const H2Handle *texture, WGPUTextureViewDimension dimension) {
    WGPUTextureViewDescriptor descriptor = {};
    descriptor.format = texture->format;
    descriptor.dimension = dimension;
    descriptor.mipLevelCount = WGPU_MIP_LEVEL_COUNT_UNDEFINED;
    descriptor.arrayLayerCount = WGPU_ARRAY_LAYER_COUNT_UNDEFINED;
    descriptor.aspect = WGPUTextureAspect_All;
    WGPUTextureView view =
        wgpuTextureCreateView(static_cast<WGPUTexture>(texture->native), &descriptor);
    if (view != nullptr) fallbackViews_.push_back(view);
    return view;
  };
  WGPUTextureView sceneView;
  {
    WGPUTextureViewDescriptor descriptor = {};
    descriptor.format = litResolveTexture_ != nullptr ? litResolveFormat_ : scene->format;
    descriptor.dimension = WGPUTextureViewDimension_2D;
    descriptor.mipLevelCount = WGPU_MIP_LEVEL_COUNT_UNDEFINED;
    descriptor.arrayLayerCount = 1;
    descriptor.aspect = WGPUTextureAspect_All;
    sceneView = wgpuTextureCreateView(sceneTexture, &descriptor);
    if (sceneView != nullptr) fallbackViews_.push_back(sceneView);
  }
  WGPUTextureView lutView = makeView(lut, WGPUTextureViewDimension_3D);
  WGPUTextureView outlineView = makeView(outline, WGPUTextureViewDimension_2D);
  WGPUTextureView exposureView = makeView(exposure, WGPUTextureViewDimension_2D);
  WGPUTextureView gradeView = makeView(lut, WGPUTextureViewDimension_3D);
  if (sceneView == nullptr || lutView == nullptr || outlineView == nullptr ||
      exposureView == nullptr || gradeView == nullptr) {
    return false;
  }
  WGPUBindGroupEntry entries[7] = {};
  entries[0].binding = 0;
  entries[0].buffer = static_cast<WGPUBuffer>(settings->native);
  entries[0].offset = 0;
  entries[0].size = settings->size;
  entries[1].binding = 1;
  entries[1].textureView = sceneView;
  entries[2].binding = 9;
  entries[2].textureView = lutView;
  entries[3].binding = 10;
  entries[3].sampler = static_cast<WGPUSampler>(sampler->native);
  entries[4].binding = 11;
  entries[4].textureView = outlineView;
  entries[5].binding = 12;
  entries[5].textureView = exposureView;
  entries[6].binding = 13;
  entries[6].textureView = gradeView;
  WGPUBindGroupDescriptor descriptor = {};
  descriptor.layout = static_cast<WGPUBindGroupLayout>(layoutHandle->native);
  descriptor.entryCount = 7;
  descriptor.entries = entries;
  WGPUBindGroup group = wgpuDeviceCreateBindGroup(device_, &descriptor);
  if (group == nullptr) {
    Log("H2DECODE_FINAL_REAL: group create failed");
    return false;
  }
  if (!EnsureRenderPipelineForBindGroup(16)) {
    wgpuBindGroupRelease(group);
    return false;
  }
  fallbackGroups_[currentPipelineId_] = group;
  if (currentRenderPass_ != nullptr) {
    RenderSetPipeline(currentRenderPipeline_);
    RenderSetBindGroup(0, group, 0, nullptr);
  }
  Log("H2DECODE_FINAL_REAL: group=%u settings=%u scene=%ux%u format=%d sample=%u usage=0x%x viewFormat=%d lut=%u", currentPipelineId_,
      settings->size, litResolveTexture_ != nullptr ? litResolveWidth_ : scene->width,
      litResolveTexture_ != nullptr ? litResolveHeight_ : scene->height,
      static_cast<int>(litResolveTexture_ != nullptr ? litResolveFormat_ : scene->format),
      litResolveTexture_ != nullptr ? 1u : scene->sampleCount,
      litResolveTexture_ != nullptr ? 0x15u : scene->usage,
      static_cast<int>(litResolveTexture_ != nullptr ? litResolveFormat_ : scene->format), lut->format);
  return true;
}

void H2PackedDecoder::EnsureFallbackBindGroup() {
  if (!recording_ || currentRenderPass_ == nullptr) return;
  if (currentRenderGroupIds_.find(0) != currentRenderGroupIds_.end()) return;
  if (CreateFinalBindGroup()) return;
  auto programIt = pipelinePrograms_.find(currentPipelineId_);
  if (programIt == pipelinePrograms_.end() || programIt->second == nullptr) return;
  const uint32_t groupId = FindBindGroupForPipeline(currentPipelineId_);
  if (groupId != 0) {
    const H2Handle *group = handles_->Find(groupId);
    uint32_t bglId = bindGroupBgl_[groupId];
    if (group != nullptr && group->kind == H2HandleKind::BindGroup &&
        group->native != nullptr && bglId != 0 &&
        EnsureRenderPipelineForBindGroup(bglId) && currentRenderPass_ != nullptr) {
      RenderSetPipeline(currentRenderPipeline_);
      RenderSetBindGroup(0, static_cast<WGPUBindGroup>(group->native), 0, nullptr);
      static int groupLogs = 0;
      if (groupLogs < 2) {
        groupLogs++;
        Log("H2DECODE_FINAL_GROUP: pipeline=%u group=%u bgl=%u", currentPipelineId_, groupId,
            bglId);
      }
      return;
    }
  }
  CreateFallbackBindGroup(programIt->second);
}

bool H2PackedDecoder::CreateBindGroup(uint32_t id, uint32_t layoutId,
                                      const std::vector<uint32_t> &entryIds,
                                      const std::vector<uint32_t> &viewDimensions,
                                      uint32_t entryCount,
                                      const std::vector<WGPUBindGroupEntry> &entries, bool setup,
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
  uint32_t matchedBglId = 0;
  const H2Handle *hint = layoutId == 0 ? nullptr : handles_->Find(layoutId);
  auto hintSummary = layoutSummaries_.find(layoutId);
  if (hint != nullptr && hint->kind == H2HandleKind::BindGroupLayout &&
      hintSummary != layoutSummaries_.end() && LayoutsMatch(hintSummary->second, expected)) {
    layout = static_cast<WGPUBindGroupLayout>(hint->native);
    matchedBglId = layoutId;
  } else {
    for (const auto &entry : layoutSummaries_) {
      if (!LayoutsMatch(entry.second, expected)) {
        continue;
      }
      const H2Handle *candidate = handles_->Find(entry.first);
      if (candidate != nullptr && candidate->kind == H2HandleKind::BindGroupLayout &&
          candidate->native != nullptr) {
        layout = static_cast<WGPUBindGroupLayout>(candidate->native);
        matchedBglId = entry.first;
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
    matchedBglId = generatedId;
    stats.generatedLayouts++;
  }

  H2BindGroupTemplate bindGroupTemplate;
  bindGroupTemplate.entryIds = entryIds;
  bindGroupTemplate.viewDimensions = viewDimensions;
  bindGroupTemplate.entries.reserve(entries.size());
  for (const WGPUBindGroupEntry &entry : entries) {
    WGPUBindGroupEntry copy = entry;
    copy.textureView = nullptr;
    bindGroupTemplate.entries.push_back(copy);
  }
  bindGroupTemplates_[id] = std::move(bindGroupTemplate);
  bindGroupBgl_[id] = matchedBglId;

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
  bindGroupBgl_[id] = matchedBglId;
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
      if (recording_ && renderBundles_ && bundlesReady_) return true;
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
          CreateBindGroup(resultId, layoutId, entryIds, viewDimensions, count, entries, setup, stats);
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
      H2RenderPipelineData data;
      std::string_view label;
      reader.OptionalString(label);
      data.label = std::string(label);
      std::string_view vertexEntry;
      reader.OptionalString(vertexEntry);
      data.vertexEntry = std::string(vertexEntry);
      uint32_t bufferCount = reader.Count();
      data.buffers.reserve(bufferCount);
      for (uint32_t buffer = 0; buffer < bufferCount; buffer++) {
        H2PipelineBuffer vertexBuffer;
        vertexBuffer.arrayStride = reader.U32();
        std::string_view stepMode = reader.String();
        vertexBuffer.stepMode = ParseStepMode(stepMode);
        uint32_t attributes = reader.Count();
        vertexBuffer.attributes.reserve(attributes);
        for (uint32_t attribute = 0; attribute < attributes; attribute++) {
          H2PipelineAttribute item;
          std::string_view format = reader.String();
          item.format = ParseVertexFormat(format);
          item.offset = reader.U32();
          item.shaderLocation = reader.U32();
          vertexBuffer.attributes.push_back(item);
        }
        data.buffers.push_back(std::move(vertexBuffer));
      }
      data.hasFragment = reader.Presence();
      if (data.hasFragment) {
        std::string_view fragmentEntry;
        reader.OptionalString(fragmentEntry);
        data.fragmentEntry = std::string(fragmentEntry);
        uint32_t targetCount = reader.Count();
        data.targets.reserve(targetCount);
        for (uint32_t target = 0; target < targetCount; target++) {
          H2PipelineTarget item;
          std::string_view format = reader.String();
          item.format = ParseTextureFormat(format);
          item.writeMask = static_cast<WGPUColorWriteMask>(reader.U32());
          item.hasBlend = reader.Presence();
          if (item.hasBlend) {
            std::string_view operation;
            reader.OptionalString(operation);
            item.colorOperation = ParseBlendOperation(operation);
            std::string_view source = reader.String();
            item.colorSrcFactor = ParseBlendFactor(source);
            std::string_view destination = reader.String();
            item.colorDstFactor = ParseBlendFactor(destination);
            reader.OptionalString(operation);
            item.alphaOperation = ParseBlendOperation(operation);
            std::string_view alphaSource = reader.String();
            item.alphaSrcFactor = ParseBlendFactor(alphaSource);
            std::string_view alphaDestination = reader.String();
            item.alphaDstFactor = ParseBlendFactor(alphaDestination);
          }
          data.targets.push_back(item);
        }
      }
      data.hasPrimitive = reader.Presence();
      if (data.hasPrimitive) {
        std::string_view topology = reader.String();
        data.topology = ParseTopology(topology);
        std::string_view cullMode;
        reader.OptionalString(cullMode);
        data.cullMode = ParseCullMode(cullMode);
        std::string_view frontFace = reader.String();
        data.frontFace = ParseFrontFace(frontFace);
        std::string_view stripFormat;
        reader.OptionalString(stripFormat);
        data.stripIndexFormat =
            stripFormat.empty() ? WGPUIndexFormat_Undefined : ParseIndexFormat(stripFormat);
      }
      data.hasDepth = reader.Presence();
      if (data.hasDepth) {
        std::string_view format = reader.String();
        data.depth.format = ParseTextureFormat(format);
        data.depth.writeEnabled = reader.Bool();
        std::string_view compare;
        reader.OptionalString(compare);
        data.depth.compare = ParseCompareFunction(compare);
        data.depth.bias = reader.I32();
        data.depth.biasSlopeScale = reader.F32();
        data.depth.biasClamp = reader.F32();
      }
      data.hasMultisample = reader.Presence();
      if (data.hasMultisample) {
        data.sampleCount = reader.U32();
        data.alphaToCoverage = reader.Bool();
      }
      uint32_t resultId = cursor.Next();
      uint32_t layoutId = cursor.Next();
      cursor.Next();  // stub vertex shader module id
      cursor.Next();  // stub fragment shader module id
      CountLayoutRef(layoutId, stats);
      if (setup) CreateRenderPipeline(resultId, layoutId, data, stats);
      else stats.frameCreates++;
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
      if (setup) {
        AddStandIn(id, H2HandleKind::CommandEncoder, std::string(), 0);
      } else if (recording_) {
        WGPUCommandEncoderDescriptor descriptor = {};
        WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(device_, &descriptor);
        if (encoder == nullptr) {
          recordErrors_++;
        } else {
          H2Handle handle;
          handle.kind = H2HandleKind::CommandEncoder;
          handle.native = encoder;
          handle.ownsNative = true;
          handles_->Set(id, std::move(handle));
          currentEncoder_ = encoder;
        }
      } else {
        stats.frameCreates++;
      }
      return true;
    }
    case 13:
    case 24:
      return true;
    case 37: {
      if (recording_ && currentEncoder_ != nullptr) {
        if (currentRenderPass_ != nullptr) {
          wgpuRenderPassEncoderEnd(currentRenderPass_);
          wgpuRenderPassEncoderRelease(currentRenderPass_);
          currentRenderPass_ = nullptr;
        }
        if (currentComputePass_ != nullptr) {
          wgpuComputePassEncoderEnd(currentComputePass_);
          wgpuComputePassEncoderRelease(currentComputePass_);
          currentComputePass_ = nullptr;
        }
        RecordReadbackPass();
        WGPUCommandBuffer commandBuffer = wgpuCommandEncoderFinish(currentEncoder_, nullptr);
        if (commandBuffer != nullptr) {
          pendingCommandBuffers_.push_back(commandBuffer);
        } else {
          recordErrors_++;
        }
        currentEncoder_ = nullptr;
      }
      return true;
    }
    case 50: {
      if (recording_ && currentRenderPass_ != nullptr) {
        if (currentBundleEncoder_ != nullptr) {
          WGPURenderBundle bundle = wgpuRenderBundleEncoderFinish(currentBundleEncoder_, nullptr);
          wgpuRenderBundleEncoderRelease(currentBundleEncoder_);
          currentBundleEncoder_ = nullptr;
          if (bundle != nullptr) {
            cachedRenderBundles_[currentPassIndex_] = bundle;
            wgpuRenderPassEncoderExecuteBundles(currentRenderPass_, 1, &bundle);
          } else {
            recordErrors_++;
            Log("H2DECODE_BUNDLE: finish failed pass=%u", currentPassIndex_);
          }
        } else if (renderBundles_ && bundlesReady_) {
          auto bundleIt = cachedRenderBundles_.find(currentPassIndex_);
          if (bundleIt != cachedRenderBundles_.end()) {
            wgpuRenderPassEncoderExecuteBundles(currentRenderPass_, 1, &bundleIt->second);
          } else {
            recordErrors_++;
            Log("H2DECODE_BUNDLE: missing pass=%u", currentPassIndex_);
          }
        }
        wgpuRenderPassEncoderEnd(currentRenderPass_);
        wgpuRenderPassEncoderRelease(currentRenderPass_);
        currentRenderPass_ = nullptr;
        currentRenderPipeline_ = nullptr;
        currentPipelineId_ = 0;
        currentRenderGroupIds_.clear();
        currentRenderGroupOffsets_.clear();
        currentRenderGroupNatives_.clear();
        for (WGPUTextureView view : passViews_) {
          wgpuTextureViewRelease(view);
        }
        passViews_.clear();
      }
      return true;
    }
    case 63: {
      if (recording_ && currentComputePass_ != nullptr) {
        wgpuComputePassEncoderEnd(currentComputePass_);
        wgpuComputePassEncoderRelease(currentComputePass_);
        currentComputePass_ = nullptr;
        currentComputePipeline_ = nullptr;
        currentPipelineId_ = 0;
        currentComputeGroupIds_.clear();
        currentComputeGroupOffsets_.clear();
        currentComputeGroupNatives_.clear();
      }
      return true;
    }
    case 20: {
      uint32_t count = reader.Count();
      for (uint32_t index = 0; index < count; index++) cursor.Next();
      if (recording_ && !pendingCommandBuffers_.empty()) {
        const uint64_t before = NowNs();
        wgpuQueueSubmit(queue_, pendingCommandBuffers_.size(), pendingCommandBuffers_.data());
        submitNs_ += NowNs() - before;
        for (WGPUCommandBuffer commandBuffer : pendingCommandBuffers_) {
          wgpuCommandBufferRelease(commandBuffer);
        }
        pendingCommandBuffers_.clear();
      }
      return true;
    }
    case 21: {
      uint32_t bufferSize = reader.U32();
      uint32_t usage = reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      uint32_t bufferOffset = reader.U32();
      uint32_t dataByteLength = reader.U32();
      uint32_t dataOffset = reader.U32();
      uint32_t writeSize = reader.U32();
      reader.Sample();
      uint32_t bufferId = cursor.Next();
      CountBufferRef(bufferId, stats);
      if ((setup || recording_) && call.dataBytes > 0) {
        const H2Handle *handle = handles_->Find(bufferId);
        WGPUBuffer buffer = handle != nullptr && handle->kind == H2HandleKind::Buffer &&
                                    handle->native != nullptr
                                ? static_cast<WGPUBuffer>(handle->native)
                                : nullptr;
        const uint64_t end = static_cast<uint64_t>(bufferOffset) + writeSize;
        if (buffer != nullptr && handle->size >= end && call.dataBytes >= writeSize) {
          wgpuQueueWriteBuffer(queue_, buffer, bufferOffset, call.data, writeSize);
          stats.uploadCalls++;
          stats.uploadedBytes += writeSize;
          if (recording_) {
            uploadCalls_++;
            uploadedBytes_ += writeSize;
          }
        } else {
          stats.skippedOversizeUploads++;
          if (recording_) skippedOversizeUploads_++;
          static int oversizeLogs = 0;
          if (oversizeLogs < 4) {
            oversizeLogs++;
            Log("H2DECODE_UPLOAD_SKIP: buffer=%u size=%u offset=%u write=%u",
                bufferId, handle != nullptr ? handle->size : 0, bufferOffset, writeSize);
          }
        }
      }
      (void)bufferSize;
      (void)usage;
      (void)dataByteLength;
      (void)dataOffset;
      return true;
    }
    case 22: {
      uint32_t width = reader.U32();
      uint32_t height = reader.U32();
      uint32_t originX = reader.U32();
      uint32_t originY = reader.U32();
      uint32_t originZ = reader.U32();
      uint32_t mipLevel = reader.U32();
      std::string_view format = reader.String();
      WGPUTextureFormat destinationFormat = ParseTextureFormat(format);
      std::string_view label;
      reader.OptionalString(label);
      uint32_t dataByteLength = reader.U32();
      uint32_t layoutOffset = reader.U32();
      uint32_t bytesPerRow = reader.U32();
      uint32_t rowsPerImage = reader.U32();
      uint32_t sizeWidth = reader.U32();
      uint32_t sizeHeight = reader.U32();
      uint32_t sizeDepth = reader.U32();
      reader.Sample();
      uint32_t textureId = cursor.Next();
      uint32_t resolvedTextureId = textureId;
      const H2Handle *texture = handles_->Find(textureId);
      if (!(texture != nullptr && texture->kind == H2HandleKind::Texture &&
            texture->width == width && texture->height == height &&
            texture->format == destinationFormat && texture->sampleCount == 1)) {
        uint32_t found = FindTextureByFields(width, height, destinationFormat, true);
        if (found != 0) {
          resolvedTextureId = found;
          static int fixLogs = 0;
          if (fixLogs < 4) {
            fixLogs++;
            Log("H2DECODE_TEXTURE_FIX: op=22 trace=%u found=%u %ux%u", textureId, found, width,
                height);
          }
        }
      }
      CountTextureRef(textureId, stats);
      texture = handles_->Find(resolvedTextureId);
      if ((setup || recording_) && call.dataBytes > 0) {
        if (texture != nullptr && texture->kind == H2HandleKind::Texture &&
            texture->native != nullptr) {
          WGPUTexelCopyTextureInfo destination = {};
          destination.texture = static_cast<WGPUTexture>(texture->native);
          destination.mipLevel = mipLevel;
          destination.origin = WGPUOrigin3D{originX, originY, originZ};
          destination.aspect = WGPUTextureAspect_All;
          WGPUTexelCopyBufferLayout dataLayout = {};
          dataLayout.offset = 0;
          dataLayout.bytesPerRow = bytesPerRow;
          dataLayout.rowsPerImage = rowsPerImage;
          WGPUExtent3D size = {sizeWidth, sizeHeight, sizeDepth};
          wgpuQueueWriteTexture(queue_, &destination, call.data, call.dataBytes, &dataLayout, &size);
          stats.uploadCalls++;
          stats.uploadedBytes += call.dataBytes;
          if (recording_) {
            uploadCalls_++;
            uploadedBytes_ += call.dataBytes;
          }
        } else {
          recordErrors_++;
        }
      }
      (void)width;
      (void)height;
      (void)dataByteLength;
      (void)layoutOffset;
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
      std::vector<H2ColorAttachmentData> colors;
      colors.reserve(count);
      for (uint32_t attachment = 0; attachment < count; attachment++) {
        uint32_t width = reader.U32();
        uint32_t height = reader.U32();
        std::string_view format = reader.String();
        WGPUTextureFormat textureFormat = ParseTextureFormat(format);
        uint32_t sampleCount = reader.U32();
        bool resolvePresent = reader.Presence();
        std::string_view load = reader.String();
        WGPULoadOp loadOp = ParseLoadOp(load);
        std::string_view store = reader.String();
        WGPUStoreOp storeOp = ParseStoreOp(store);
        double red = reader.F64();
        double green = reader.F64();
        double blue = reader.F64();
        double alpha = reader.F64();
        uint32_t viewId = cursor.Next();
        uint32_t resolveId = cursor.Next();
        CountTextureRef(viewId, stats);
        if (resolvePresent) CountTextureRef(resolveId, stats);
        H2ColorAttachmentData color;
        color.viewId = viewId;
        color.resolveId = resolvePresent ? resolveId : 0;
        color.width = width;
        color.height = height;
        color.sampleCount = sampleCount;
        color.format = textureFormat;
        color.loadOp = loadOp;
        color.storeOp = storeOp;
        color.clear = WGPUColor{red, green, blue, alpha};
        colors.push_back(color);
      }

      bool hasDepth = reader.Presence();
      H2DepthAttachmentData depth = {};
      if (hasDepth) {
        depth.width = reader.U32();
        depth.height = reader.U32();
        std::string_view format = reader.String();
        depth.format = ParseTextureFormat(format);
        depth.sampleCount = reader.U32();
        std::string_view depthLoad = reader.String();
        depth.depthLoadOp = ParseLoadOp(depthLoad);
        std::string_view depthStore = reader.String();
        depth.depthStoreOp = ParseStoreOp(depthStore);
        depth.depthClear = reader.F64();
        std::string_view stencilLoad;
        if (reader.OptionalString(stencilLoad)) depth.stencilLoadOp = ParseLoadOp(stencilLoad);
        std::string_view stencilStore;
        if (reader.OptionalString(stencilStore)) depth.stencilStoreOp = ParseStoreOp(stencilStore);
        depth.stencilClear = reader.U32();
        depth.viewId = cursor.Next();
        CountTextureRef(depth.viewId, stats);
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

      if (recording_) {
        BeginRenderPassRecord(colors, hasDepth, depth, std::string(label));
      } else if (setup) {
        AddStandIn(0, H2HandleKind::RenderPass, std::string(label), count);
      } else {
        stats.frameCreates++;
      }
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
      cursor.Next();
      if (recording_) {
        BeginComputePassRecord(std::string(label));
      } else if (setup) {
        AddStandIn(0, H2HandleKind::ComputePass, std::string(label), 0);
      } else {
        stats.frameCreates++;
      }
      return true;
    }
    case 32: {
      uint32_t sourceSize = reader.U32();
      uint32_t sourceUsage = reader.U32();
      std::string_view sourceLabel;
      reader.OptionalString(sourceLabel);
      uint32_t sourceOffset = reader.U32();
      uint32_t destinationSize = reader.U32();
      uint32_t destinationUsage = reader.U32();
      std::string_view destinationLabel;
      reader.OptionalString(destinationLabel);
      uint32_t destinationOffset = reader.U32();
      uint32_t copySize = reader.U32();
      uint32_t sourceId = cursor.Next();
      uint32_t destinationId = cursor.Next();
      CountBufferRef(sourceId, stats);
      CountBufferRef(destinationId, stats);
      if (recording_) {
        WGPUBuffer source = BufferForUsage(
            sourceId, WGPUBufferUsage_CopySrc,
            static_cast<uint64_t>(sourceOffset) + static_cast<uint64_t>(copySize), sourceUsage,
            sourceSize);
        WGPUBuffer destination = BufferForUsage(
            destinationId, WGPUBufferUsage_CopyDst,
            static_cast<uint64_t>(destinationOffset) + static_cast<uint64_t>(copySize),
            destinationUsage, destinationSize);
        if (source != nullptr && destination != nullptr && currentEncoder_ != nullptr) {
          wgpuCommandEncoderCopyBufferToBuffer(currentEncoder_, source, sourceOffset, destination,
                                              destinationOffset, copySize);
        } else {
          recordErrors_++;
        }
      }
      return true;
    }
    case 33: {
      uint32_t sourceWidth = reader.U32();
      uint32_t sourceHeight = reader.U32();
      uint32_t mipLevel = reader.U32();
      uint32_t originX = reader.U32();
      uint32_t originY = reader.U32();
      uint32_t originZ = reader.U32();
      std::string_view sourceFormatText = reader.String();
      WGPUTextureFormat sourceFormat = ParseTextureFormat(sourceFormatText);
      std::string_view textureLabel;
      reader.OptionalString(textureLabel);
      reader.U32();  // destination buffer size
      reader.U32();  // destination buffer usage
      std::string_view bufferLabel;
      reader.OptionalString(bufferLabel);
      uint32_t offset = reader.U32();
      uint32_t bytesPerRow = reader.U32();
      uint32_t rowsPerImage = reader.U32();
      uint32_t copyWidth = reader.U32();
      uint32_t copyHeight = reader.U32();
      uint32_t copyDepth = reader.U32();
      uint32_t textureId = cursor.Next();
      uint32_t bufferId = cursor.Next();
      uint32_t resolvedTextureId = textureId;
      const H2Handle *texture = handles_->Find(textureId);
      if (!(texture != nullptr && texture->kind == H2HandleKind::Texture &&
            texture->width == sourceWidth && texture->height == sourceHeight &&
            texture->format == sourceFormat && texture->sampleCount == 1)) {
        uint32_t found =
            FindTextureByFields(sourceWidth, sourceHeight, sourceFormat, true);
        if (found != 0) {
          resolvedTextureId = found;
          static int copyFixLogs = 0;
          if (copyFixLogs < 4) {
            copyFixLogs++;
            Log("H2DECODE_TEXTURE_FIX: op=33 trace=%u found=%u %ux%u", textureId, found,
                sourceWidth, sourceHeight);
          }
        }
      }
      CountTextureRef(textureId, stats);
      CountBufferRef(bufferId, stats);
      if (recording_) {
        texture = handles_->Find(resolvedTextureId);
        WGPUBuffer buffer = BufferForUsage(
            bufferId, WGPUBufferUsage_CopyDst,
            static_cast<uint64_t>(offset) +
                static_cast<uint64_t>(bytesPerRow) * static_cast<uint64_t>(copyHeight));
        const bool multisampledPartial =
            texture != nullptr && texture->sampleCount > 1 &&
            (originX != 0 || originY != 0 || copyWidth != texture->width ||
             copyHeight != texture->height);
        if (multisampledPartial) {
          stats.skippedMultisampleCopies++;
          if (recording_) skippedMultisampleCopies_++;
          Log("H2DECODE_COPY_SKIP: texture=%u samples=%u copy=%ux%u full=%ux%u",
              textureId, texture->sampleCount, copyWidth, copyHeight, texture->width,
              texture->height);
        } else if (texture != nullptr && texture->kind == H2HandleKind::Texture &&
            texture->native != nullptr && buffer != nullptr && currentEncoder_ != nullptr) {
          WGPUTexelCopyTextureInfo source = {};
          source.texture = static_cast<WGPUTexture>(texture->native);
          source.mipLevel = mipLevel;
          source.origin = WGPUOrigin3D{originX, originY, originZ};
          source.aspect = WGPUTextureAspect_All;
          WGPUTexelCopyBufferInfo destination = {};
          destination.buffer = buffer;
          destination.layout.offset = offset;
          destination.layout.bytesPerRow = bytesPerRow;
          destination.layout.rowsPerImage = rowsPerImage;
          WGPUExtent3D extent = {copyWidth, copyHeight, copyDepth};
          wgpuCommandEncoderCopyTextureToBuffer(currentEncoder_, &source, &destination, &extent);
          frameCopyBufferId_ = bufferId;
        } else {
          recordErrors_++;
        }
      }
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
      reader.U32();  // buffer size
      reader.U32();  // buffer usage
      std::string_view label;
      reader.OptionalString(label);
      uint32_t offset = reader.U32();
      uint32_t size = reader.U32();
      uint32_t bufferId = cursor.Next();
      CountBufferRef(bufferId, stats);
      if (recording_) {
        WGPUBuffer buffer =
            BufferForUsage(bufferId, WGPUBufferUsage_CopyDst,
                           static_cast<uint64_t>(offset) + static_cast<uint64_t>(size));
        if (buffer != nullptr && currentEncoder_ != nullptr) {
          wgpuCommandEncoderClearBuffer(currentEncoder_, buffer, offset, size);
        } else {
          recordErrors_++;
        }
      }
      return true;
    }
    case 40: {
      std::string_view label;
      reader.OptionalString(label);
      uint32_t pipelineId = cursor.Next();
      CountPipelineRef(pipelineId, stats);
      if (recording_ && renderBundles_ && bundlesReady_) {
        currentPipelineId_ = pipelineId;
        const uint64_t start = phaseTimingEnabled_ ? NowNs() : 0;
        EnsureRenderPass();
        if (phaseTimingEnabled_) {
          phaseTiming_.ensureRenderPassNs += NowNs() - start;
        }
        return true;
      }
      if (recording_) {
        const H2Handle *pipeline = handles_->Find(pipelineId);
        if (pipeline != nullptr && pipeline->kind == H2HandleKind::RenderPipeline &&
            pipeline->native != nullptr) {
          currentRenderPipeline_ = static_cast<WGPURenderPipeline>(pipeline->native);
          currentPipelineId_ = pipelineId;
          const uint64_t ensurePassStart = phaseTimingEnabled_ ? NowNs() : 0;
          EnsureRenderPass();
          if (phaseTimingEnabled_) {
            phaseTiming_.ensureRenderPassNs += NowNs() - ensurePassStart;
          }
          auto groupIt = currentRenderGroupIds_.find(0);
          if (groupIt != currentRenderGroupIds_.end()) {
            uint32_t groupId = groupIt->second;
            uint32_t bglId = bindGroupBgl_[groupId];
            if (bglId != 0 && EnsureRenderPipelineForBindGroup(bglId)) {
              const H2Handle *layoutHandle = handles_->Find(bglId);
              WGPUBindGroupLayout targetLayout =
                  layoutHandle != nullptr ? static_cast<WGPUBindGroupLayout>(layoutHandle->native)
                                          : nullptr;
              const H2Handle *groupHandle = handles_->Find(groupId);
              auto layoutIt = bindGroupLayoutPtr_.find(groupId);
              if (groupHandle != nullptr && groupHandle->native != nullptr &&
                  targetLayout != nullptr && layoutIt != bindGroupLayoutPtr_.end() &&
                  layoutIt->second == targetLayout) {
                const std::vector<uint32_t> &offsets = currentRenderGroupOffsets_[0];
                RenderSetBindGroup(0, static_cast<WGPUBindGroup>(groupHandle->native),
                                   offsets.size(), offsets.data());
              } else if (targetLayout != nullptr &&
                         CreateBindGroupFromTemplate(groupId, targetLayout, nullptr)) {
                const H2Handle *created = handles_->Find(groupId);
                const std::vector<uint32_t> &offsets = currentRenderGroupOffsets_[0];
                if (created != nullptr && created->native != nullptr) {
                  RenderSetBindGroup(0, static_cast<WGPUBindGroup>(created->native),
                                     offsets.size(), offsets.data());
                }
              }
            }
          }
          if (currentRenderPass_ != nullptr) {
            RenderSetPipeline(currentRenderPipeline_);
          } else {
            recordErrors_++;
          }
        } else {
          recordErrors_++;
        }
      }
      return true;
    }
    case 60: {
      std::string_view label;
      reader.OptionalString(label);
      uint32_t pipelineId = cursor.Next();
      CountPipelineRef(pipelineId, stats);
      if (recording_) {
        const H2Handle *pipeline = handles_->Find(pipelineId);
        if (currentComputePass_ != nullptr && pipeline != nullptr &&
            pipeline->kind == H2HandleKind::ComputePipeline && pipeline->native != nullptr) {
          currentComputePipeline_ = static_cast<WGPUComputePipeline>(pipeline->native);
          currentPipelineId_ = pipelineId;
          wgpuComputePassEncoderSetPipeline(currentComputePass_, currentComputePipeline_);
        } else {
          recordErrors_++;
        }
      }
      return true;
    }
    case 41:
    case 61: {
      if (recording_ && renderBundles_ && bundlesReady_ && call.op == 41) return true;
      uint32_t index = reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      uint32_t groupId = cursor.Next();
      CountBindGroupRef(groupId, stats);
      uint32_t offsetCount = reader.U32();
      reader.U32();  // start
      std::vector<uint32_t> offsets;
      offsets.reserve(offsetCount);
      for (uint32_t offset = 0; offset < offsetCount; offset++) {
        offsets.push_back(reader.U32());
      }
      if (recording_) {
        WGPUBindGroup group = nullptr;
        uint32_t bglId = bindGroupBgl_[groupId];
        const WGPUShaderStage stage =
            call.op == 61 ? WGPUShaderStage_Compute
                          : (WGPUShaderStage_Vertex | WGPUShaderStage_Fragment);
        auto templateIt = bindGroupTemplates_.find(groupId);
        if (templateIt != bindGroupTemplates_.end()) {
          auto cached = groupStageBgl_.find(groupId);
          if (cached != groupStageBgl_.end()) {
            bglId = cached->second;
          } else {
            uint32_t stageBglId = GenerateStageBgl(templateIt->second, stage);
            if (stageBglId != 0) {
              bglId = stageBglId;
              groupStageBgl_[groupId] = stageBglId;
            }
          }
        }
        bindGroupBgl_[groupId] = bglId;
        WGPUBindGroupLayout targetLayout = nullptr;
        if (bglId != 0) {
          const H2Handle *layoutHandle = handles_->Find(bglId);
          if (layoutHandle != nullptr && layoutHandle->kind == H2HandleKind::BindGroupLayout &&
              layoutHandle->native != nullptr) {
            targetLayout = static_cast<WGPUBindGroupLayout>(layoutHandle->native);
          }
        }
        if (targetLayout != nullptr && call.op == 41) {
          if (EnsureRenderPipelineForBindGroup(bglId) && currentRenderPass_ != nullptr) {
            RenderSetPipeline(currentRenderPipeline_);
          }
        } else if (targetLayout != nullptr && call.op == 61) {
          if (EnsureComputePipelineForBindGroup(bglId)) {
            targetLayout = wgpuComputePipelineGetBindGroupLayout(currentComputePipeline_, index);
            if (currentComputePass_ != nullptr) {
              wgpuComputePassEncoderSetPipeline(currentComputePass_, currentComputePipeline_);
            }
          }
        }
        if (targetLayout != nullptr) {
          const H2Handle *existing = handles_->Find(groupId);
          auto layoutIt = bindGroupLayoutPtr_.find(groupId);
          if (existing != nullptr && existing->native != nullptr &&
              layoutIt != bindGroupLayoutPtr_.end() && layoutIt->second == targetLayout) {
            group = static_cast<WGPUBindGroup>(existing->native);
          } else if (CreateBindGroupFromTemplate(groupId, targetLayout, nullptr)) {
            const H2Handle *created = handles_->Find(groupId);
            if (created != nullptr && created->native != nullptr) {
              group = static_cast<WGPUBindGroup>(created->native);
            }
          }
        }
        if (group != nullptr) {
          if (call.op == 41 && currentRenderPass_ != nullptr) {
            if (dedupeBindGroups_) {
              auto idIt = currentRenderGroupIds_.find(index);
              auto nativeIt = currentRenderGroupNatives_.find(index);
              auto offsetIt = currentRenderGroupOffsets_.find(index);
              if (idIt != currentRenderGroupIds_.end() && idIt->second == groupId &&
                  nativeIt != currentRenderGroupNatives_.end() &&
                  nativeIt->second == reinterpret_cast<uintptr_t>(group) &&
                  offsetIt != currentRenderGroupOffsets_.end() &&
                  offsetIt->second == offsets) {
                dedupedBindGroups_++;
                return true;
              }
            }
            RenderSetBindGroup(index, group, offsets.size(), offsets.data());
            currentRenderGroupIds_[index] = groupId;
            currentRenderGroupOffsets_[index] = offsets;
            currentRenderGroupNatives_[index] = reinterpret_cast<uintptr_t>(group);
          } else if (call.op == 61 && currentComputePass_ != nullptr) {
            if (dedupeBindGroups_) {
              auto idIt = currentComputeGroupIds_.find(index);
              auto nativeIt = currentComputeGroupNatives_.find(index);
              auto offsetIt = currentComputeGroupOffsets_.find(index);
              if (idIt != currentComputeGroupIds_.end() && idIt->second == groupId &&
                  nativeIt != currentComputeGroupNatives_.end() &&
                  nativeIt->second == reinterpret_cast<uintptr_t>(group) &&
                  offsetIt != currentComputeGroupOffsets_.end() &&
                  offsetIt->second == offsets) {
                dedupedBindGroups_++;
                return true;
              }
            }
            wgpuComputePassEncoderSetBindGroup(currentComputePass_, index, group, offsets.size(),
                                               offsets.data());
            currentComputeGroupIds_[index] = groupId;
            currentComputeGroupOffsets_[index] = offsets;
            currentComputeGroupNatives_[index] = reinterpret_cast<uintptr_t>(group);
          } else {
            recordErrors_++;
          }
        } else {
          recordErrors_++;
          Log("H2DECODE_RECORD_GROUP: setBindGroup id=%u index=%u failed", groupId, index);
        }
      }
      return true;
    }
    case 42: {
      if (recording_ && renderBundles_ && bundlesReady_) return true;
      uint32_t slot = reader.U32();
      reader.U32();  // buffer size
      reader.U32();  // buffer usage
      std::string_view label;
      reader.OptionalString(label);
      uint32_t offset = reader.U32();
      uint32_t size = reader.U32();
      uint32_t bufferId = cursor.Next();
      CountBufferRef(bufferId, stats);
      if (recording_) {
        WGPUBuffer buffer = BufferForUsage(
            bufferId, WGPUBufferUsage_Vertex,
            static_cast<uint64_t>(offset) + static_cast<uint64_t>(size));
        if (currentRenderPass_ != nullptr && buffer != nullptr) {
          RenderSetVertexBuffer(slot, buffer, offset, size == 0 ? WGPU_WHOLE_SIZE : size);
        } else {
          recordErrors_++;
        }
      }
      return true;
    }
    case 43: {
      if (recording_ && renderBundles_ && bundlesReady_) return true;
      reader.U32();  // buffer size
      reader.U32();  // buffer usage
      std::string_view label;
      reader.OptionalString(label);
      std::string_view format = reader.String();
      WGPUIndexFormat indexFormat = ParseIndexFormat(format);
      uint32_t offset = reader.U32();
      uint32_t size = reader.U32();
      uint32_t bufferId = cursor.Next();
      CountBufferRef(bufferId, stats);
      if (recording_) {
        WGPUBuffer buffer = BufferForUsage(
            bufferId, WGPUBufferUsage_Index,
            static_cast<uint64_t>(offset) + static_cast<uint64_t>(size));
        if (currentRenderPass_ != nullptr && buffer != nullptr) {
          RenderSetIndexBuffer(buffer, indexFormat, offset, size == 0 ? WGPU_WHOLE_SIZE : size);
        } else {
          recordErrors_++;
        }
      }
      return true;
    }
    case 44: {
      uint32_t x = reader.U32();
      uint32_t y = reader.U32();
      uint32_t width = reader.U32();
      uint32_t height = reader.U32();
      double minDepth = reader.F64();
      double maxDepth = reader.F64();
      if (recording_) {
        if (currentRenderPass_ != nullptr) {
          wgpuRenderPassEncoderSetViewport(currentRenderPass_, static_cast<float>(x),
                                           static_cast<float>(y), static_cast<float>(width),
                                           static_cast<float>(height), static_cast<float>(minDepth),
                                           static_cast<float>(maxDepth));
        } else {
          recordErrors_++;
        }
      }
      return true;
    }
    case 45: {
      uint32_t x = reader.U32();
      uint32_t y = reader.U32();
      uint32_t width = reader.U32();
      uint32_t height = reader.U32();
      if (recording_) {
        if (currentRenderPass_ != nullptr) {
          wgpuRenderPassEncoderSetScissorRect(currentRenderPass_, x, y, width, height);
        } else {
          recordErrors_++;
        }
      }
      return true;
    }
    case 46: {
      if (recording_ && renderBundles_ && bundlesReady_) {
        recordedDraws_++;
        return true;
      }
      uint32_t vertexCount = reader.U32();
      uint32_t instanceCount = reader.U32();
      uint32_t firstVertex = reader.U32();
      uint32_t firstInstance = reader.U32();
      if (recording_) {
        if (currentRenderPass_ != nullptr) {
          EnsureFallbackBindGroup();
          RenderDraw(vertexCount, instanceCount, firstVertex, firstInstance);
          recordedDraws_++;
        } else {
          recordErrors_++;
        }
      }
      return true;
    }
    case 47: {
      if (recording_ && renderBundles_ && bundlesReady_) {
        recordedDraws_++;
        return true;
      }
      uint32_t indexCount = reader.U32();
      uint32_t instanceCount = reader.U32();
      uint32_t firstIndex = reader.U32();
      int32_t baseVertex = reader.I32();
      uint32_t firstInstance = reader.U32();
      if (recording_) {
        if (currentRenderPass_ != nullptr) {
          EnsureFallbackBindGroup();
          RenderDrawIndexed(indexCount, instanceCount, firstIndex, baseVertex, firstInstance);
          recordedDraws_++;
        } else {
          recordErrors_++;
        }
      }
      return true;
    }
    case 48: {
      if (recording_ && renderBundles_ && bundlesReady_) {
        recordedDraws_++;
        return true;
      }
      uint32_t bufferSize = reader.U32();
      uint32_t bufferUsage = reader.U32();
      std::string_view label;
      reader.OptionalString(label);
      uint32_t offset = reader.U32();
      uint32_t bufferId = cursor.Next();
      CountBufferRef(bufferId, stats);
      if (recording_) {
        WGPUBuffer buffer =
            BufferForUsage(bufferId, WGPUBufferUsage_Indirect,
                           static_cast<uint64_t>(offset) + 32, bufferUsage, bufferSize);
        if (currentRenderPass_ != nullptr && buffer != nullptr) {
          EnsureFallbackBindGroup();
          RenderDrawIndexedIndirect(buffer, offset);
          recordedDraws_++;
        } else {
          recordErrors_++;
        }
      }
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
      uint32_t x = reader.U32();
      uint32_t y = reader.U32();
      uint32_t z = reader.U32();
      if (recording_) {
        if (currentComputePass_ != nullptr) {
          wgpuComputePassEncoderDispatchWorkgroups(currentComputePass_, x, y, z);
          recordedDispatches_++;
        } else {
          recordErrors_++;
        }
      }
      return true;
    }
  }
  return false;
}
