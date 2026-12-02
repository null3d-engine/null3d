#pragma once

#import <Foundation/Foundation.h>

#include <cstdint>
#include <string>
#include <vector>

#include <webgpu/webgpu.h>

#include "H2HandleTable.h"

struct H2PackedCall {
  uint32_t op = 0;
  uint32_t wordCount = 0;
  const uint32_t *words = nullptr;
};

struct H2DecodeStats {
  uint64_t calls = 0;
  uint64_t fields = 0;
  uint64_t bytes = 0;
  uint64_t word0Errors = 0;
  uint64_t payloadErrors = 0;
  uint64_t unknownOps = 0;
  uint64_t overflowErrors = 0;
  uint64_t createFailures = 0;
  uint64_t samplerCompareSkips = 0;

  uint64_t bufferRefs = 0;
  uint64_t bufferUnique = 0;
  uint64_t bufferAmbiguous = 0;
  uint64_t bufferNone = 0;
  uint64_t textureRefs = 0;
  uint64_t textureUnique = 0;
  uint64_t textureAmbiguous = 0;
  uint64_t textureNone = 0;
  uint64_t samplerRefs = 0;
  uint64_t samplerUnique = 0;
  uint64_t samplerAmbiguous = 0;
  uint64_t samplerNone = 0;
  uint64_t pipelineRefs = 0;
  uint64_t pipelineUnique = 0;
  uint64_t pipelineAmbiguous = 0;
  uint64_t pipelineNone = 0;
  uint64_t bindGroupRefs = 0;
  uint64_t bindGroupUnique = 0;
  uint64_t bindGroupAmbiguous = 0;
  uint64_t bindGroupNone = 0;
  uint64_t bindGroupEntries = 0;
  uint64_t bindGroupLayoutEntries = 0;
  uint64_t bindGroupLayoutAmbiguous = 0;
  uint64_t frameCreates = 0;
  uint64_t opCounts[64] = {};
};

using H2DecodeLog = void (*)(const char *line);

class H2FieldReader;

/// Replays captured packed calls, decodes every field, validates the header and
/// the payload length, and resolves resource references against the handle
/// table. The packaged descriptor fields are the only resource key the packed
/// schema carries, so unmatched and ambiguous references are counted.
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
  bool DecodeOp(H2FieldReader &reader, uint32_t op, bool setup, H2DecodeStats &stats);

  bool CreateBuffer(uint32_t size, uint32_t usage, bool mappedAtCreation, const std::string &label,
                    H2DecodeStats &stats);
  bool CreateTexture(uint32_t width, uint32_t height, uint32_t depthOrArrayLayers,
                     const std::string &format, uint32_t usage, uint32_t sampleCount,
                     uint32_t mipLevelCount, const std::string &dimension, const std::string &label,
                     H2DecodeStats &stats);
  bool CreateSampler(const std::string &addressU, const std::string &addressV,
                     const std::string &addressW, const std::string &magFilter,
                     const std::string &minFilter, const std::string &mipmapFilter,
                     double lodMinClamp, double lodMaxClamp, const std::string &compare,
                     bool comparePresent, uint32_t maxAnisotropy, const std::string &label,
                     H2DecodeStats &stats);
  bool CreateShaderModule(const std::string &code, const std::string &label, H2DecodeStats &stats);
  void AddStandIn(H2HandleKind kind, const std::string &label, uint32_t size);
  void CountBufferRef(uint32_t size, uint32_t usage, const std::string &label, H2DecodeStats &stats);
  void CountTextureRef(uint32_t width, uint32_t height, WGPUTextureFormat format,
                       uint32_t sampleCount, const std::string &label, H2DecodeStats &stats);
  void CountSamplerRef(const std::string &label, H2DecodeStats &stats);
  void CountPipelineRef(H2HandleKind kind, const std::string &label, H2DecodeStats &stats);
  void CountBindGroupRef(const std::string &label, H2DecodeStats &stats);
  void Log(const char *format, ...) const;

  enum class Resolution { None, Unique, Ambiguous };
  Resolution ResolveBuffer(uint32_t size, uint32_t usage, const std::string &label) const;
  Resolution ResolveTexture(uint32_t width, uint32_t height, WGPUTextureFormat format,
                            uint32_t sampleCount, const std::string &label) const;
  Resolution ResolveSampler(const std::string &label) const;
  Resolution ResolveByLabel(H2HandleKind kind, const std::string &label) const;

  WGPUDevice device_ = nullptr;
  WGPUQueue queue_ = nullptr;
  H2HandleTable *handles_ = nullptr;
  H2DecodeLog log_ = nullptr;

  std::vector<uint32_t> storage_;
  std::vector<H2PackedCall> setupCalls_;
  std::vector<H2PackedCall> frameCalls_;
  uint32_t expectedFrameFields_ = 0;
  uint32_t expectedFrameBytes_ = 0;

  double setupDecodeMs_ = 0;
  double setupCreateMs_ = 0;
  double setupTotalMs_ = 0;
  H2DecodeStats setupStats_;
};
