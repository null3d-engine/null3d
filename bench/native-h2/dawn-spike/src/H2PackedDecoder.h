#pragma once

#import <Foundation/Foundation.h>

#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>

#include <webgpu/webgpu.h>

#include "H2HandleTable.h"

struct H2PackedCall {
  uint32_t op = 0;
  uint32_t wordCount = 0;
  const uint32_t *words = nullptr;
  const uint32_t *handles = nullptr;
  uint32_t handleCount = 0;
  const uint32_t *aux = nullptr;
  uint32_t auxCount = 0;
};

struct H2DecodeStats {
  uint64_t calls = 0;
  uint64_t fields = 0;
  uint64_t bytes = 0;
  uint64_t recordBytes = 0;
  uint64_t word0Errors = 0;
  uint64_t payloadErrors = 0;
  uint64_t unknownOps = 0;
  uint64_t overflowErrors = 0;
  uint64_t handleErrors = 0;
  uint64_t createFailures = 0;
  uint64_t samplerCompareSkips = 0;

  uint64_t bufferRefs = 0;
  uint64_t bufferUnique = 0;
  uint64_t bufferWrongKind = 0;
  uint64_t bufferNone = 0;
  uint64_t textureRefs = 0;
  uint64_t textureUnique = 0;
  uint64_t textureWrongKind = 0;
  uint64_t textureNone = 0;
  uint64_t samplerRefs = 0;
  uint64_t samplerUnique = 0;
  uint64_t samplerWrongKind = 0;
  uint64_t samplerNone = 0;
  uint64_t pipelineRefs = 0;
  uint64_t pipelineUnique = 0;
  uint64_t pipelineWrongKind = 0;
  uint64_t pipelineNone = 0;
  uint64_t bindGroupRefs = 0;
  uint64_t bindGroupUnique = 0;
  uint64_t bindGroupWrongKind = 0;
  uint64_t bindGroupNone = 0;
  uint64_t layoutRefs = 0;
  uint64_t layoutUnique = 0;
  uint64_t layoutWrongKind = 0;
  uint64_t layoutNone = 0;
  uint64_t bindGroupEntries = 0;
  uint64_t bindGroupLayoutEntries = 0;
  uint64_t bindGroupLayoutAmbiguous = 0;
  uint64_t frameCreates = 0;

  uint64_t nativeBindGroupLayouts = 0;
  uint64_t nativePipelineLayouts = 0;
  uint64_t nativeComputePipelines = 0;
  uint64_t renderPipelineStandIns = 0;
  uint64_t nativeBindGroups = 0;
  uint64_t bindGroupFailures = 0;
  uint64_t generatedLayouts = 0;
  uint64_t opCounts[64] = {};
};

using H2DecodeLog = void (*)(const char *line);

class H2FieldReader;
class H2HandleCursor;

struct H2LayoutEntrySummary {
  uint32_t binding = 0;
  uint32_t kind = 0;
  uint32_t visibility = 0;
  uint32_t bufferType = 0;
  uint32_t sampleType = 0;
  uint32_t viewDimension = 0;
  uint32_t samplerType = 0;
};

struct H2LayoutSummary {
  std::vector<H2LayoutEntrySummary> entries;
};

/// Replays an ABI v3 trace: the packed v2 fields plus a handle list per call.
/// Every resource slot names a handle; the decoder resolves it in the handle
/// table instead of matching descriptor fields. Create ops carry the id of the
/// resource they make.
class H2PackedDecoder {
 public:
  H2PackedDecoder(WGPUDevice device, WGPUQueue queue, H2HandleTable *handles, H2DecodeLog log);

  bool LoadTrace(NSString *path, NSError **error);
  bool RunSetup(NSError **error);
  void RunFrames(uint32_t warmupFrames,
                 uint32_t measuredFrames,
                 uint32_t repeats,
                 std::vector<double> *coldFrames,
                 std::vector<double> *warmFrames,
                 H2DecodeStats *stats);

  uint32_t SetupCalls() const { return static_cast<uint32_t>(setupCalls_.size()); }
  uint32_t FrameCalls() const { return static_cast<uint32_t>(frameCalls_.size()); }
  uint32_t ExpectedFrameFields() const { return expectedFrameFields_; }
  uint32_t ExpectedFrameBytes() const { return expectedFrameBytes_; }
  uint32_t FirstBufferId() const;

  double SetupDecodeMilliseconds() const { return setupDecodeMs_; }
  double SetupCreateMilliseconds() const { return setupCreateMs_; }
  double SetupTotalMilliseconds() const { return setupTotalMs_; }
  const H2DecodeStats &SetupStats() const { return setupStats_; }

 private:
  bool DecodeCall(const H2PackedCall &call, bool setup, H2DecodeStats &stats);
  bool DecodeOp(H2FieldReader &reader, H2HandleCursor &cursor, const H2PackedCall &call,
                bool setup, H2DecodeStats &stats);

  bool CreateBuffer(uint32_t id, uint32_t size, uint32_t usage, bool mappedAtCreation,
                    const std::string &label, H2DecodeStats &stats);
  bool CreateTexture(uint32_t id, uint32_t width, uint32_t height, uint32_t depthOrArrayLayers,
                     const std::string &format, uint32_t usage, uint32_t sampleCount,
                     uint32_t mipLevelCount, const std::string &dimension, const std::string &label,
                     H2DecodeStats &stats);
  bool CreateSampler(uint32_t id, const std::string &addressU, const std::string &addressV,
                     const std::string &addressW, const std::string &magFilter,
                     const std::string &minFilter, const std::string &mipmapFilter,
                     double lodMinClamp, double lodMaxClamp, const std::string &compare,
                     bool comparePresent, uint32_t maxAnisotropy, const std::string &label,
                     H2DecodeStats &stats);
  bool CreateShaderModule(uint32_t id, const std::string &code, const std::string &label,
                          H2DecodeStats &stats);
  bool CreateBindGroupLayout(uint32_t id, const std::vector<WGPUBindGroupLayoutEntry> &entries,
                             uint32_t entryCount, H2DecodeStats &stats);
  bool CreatePipelineLayout(uint32_t id, const std::vector<uint32_t> &layoutIds,
                            H2DecodeStats &stats);
  bool CreateComputePipeline(uint32_t id, uint32_t layoutId, uint32_t moduleId,
                             const std::string &entryPoint, H2DecodeStats &stats);
  bool CreateBindGroup(uint32_t id, uint32_t layoutId, const std::vector<uint32_t> &entryIds,
                       const std::vector<uint32_t> &viewDimensions, uint32_t entryCount,
                       const std::vector<WGPUBindGroupEntry> &entries, H2DecodeStats &stats);
  void AddStandIn(uint32_t id, H2HandleKind kind, const std::string &label, uint32_t size);
  void CountBufferRef(uint32_t id, H2DecodeStats &stats);
  void CountTextureRef(uint32_t id, H2DecodeStats &stats);
  void CountSamplerRef(uint32_t id, H2DecodeStats &stats);
  void CountPipelineRef(uint32_t id, H2DecodeStats &stats);
  void CountBindGroupRef(uint32_t id, H2DecodeStats &stats);
  void CountLayoutRef(uint32_t id, H2DecodeStats &stats);
  void Log(const char *format, ...) const;

  WGPUDevice device_ = nullptr;
  WGPUQueue queue_ = nullptr;
  H2HandleTable *handles_ = nullptr;
  H2DecodeLog log_ = nullptr;

  std::vector<uint32_t> storage_;
  std::vector<H2PackedCall> setupCalls_;
  std::vector<H2PackedCall> frameCalls_;
  std::unordered_map<uint32_t, H2LayoutSummary> layoutSummaries_;
  uint32_t expectedFrameFields_ = 0;
  uint32_t expectedFrameBytes_ = 0;

  double setupDecodeMs_ = 0;
  double setupCreateMs_ = 0;
  double setupTotalMs_ = 0;
  H2DecodeStats setupStats_;
};
