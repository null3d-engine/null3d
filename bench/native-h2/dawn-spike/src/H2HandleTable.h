#pragma once

#include <cstdint>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include <webgpu/webgpu.h>

enum class H2HandleKind : uint32_t {
  Buffer = 1,
  Texture,
  TextureView,
  Sampler,
  BindGroupLayout,
  PipelineLayout,
  ShaderModule,
  RenderPipeline,
  ComputePipeline,
  BindGroup,
  CommandEncoder,
  RenderPass,
  ComputePass,
  CommandBuffer,
};

const char *H2HandleKindName(H2HandleKind kind);

struct H2Handle {
  uint32_t id = 0;
  H2HandleKind kind = H2HandleKind::Buffer;
  void *native = nullptr;
  bool ownsNative = false;
  uint32_t size = 0;
  uint32_t usage = 0;
  uint32_t width = 0;
  uint32_t height = 0;
  uint32_t depthOrArrayLayers = 0;
  WGPUTextureFormat format = WGPUTextureFormat_Undefined;
  uint32_t sampleCount = 0;
  uint32_t dimension = 0;
  bool compareSampler = false;
  std::string label;
};

/// Maps the packed ABI's numeric ids to live WebGPU resources and their
/// readable fields. The ids come from the create ops; every resource slot in a
/// call names one of them.
class H2HandleTable {
 public:
  H2HandleTable() = default;
  H2HandleTable(const H2HandleTable &) = delete;
  H2HandleTable &operator=(const H2HandleTable &) = delete;
  ~H2HandleTable();

  /// Stores a handle under its ABI id. A zero id takes the next free id. An
  /// existing id releases its old native resource before replacement.
  uint32_t Set(uint32_t id, H2Handle handle);
  const H2Handle *Find(uint32_t id) const;
  size_t Count() const { return handles_.size(); }
  size_t CountOfKind(H2HandleKind kind) const;
  size_t NativeCount() const;
  size_t StandInCount() const;
  uint32_t FirstOfKind(H2HandleKind kind) const;

  void ReleaseAll();

 private:
  std::unordered_map<uint32_t, H2Handle> handles_;
  uint32_t nextId_ = 1;
  uint32_t nextGeneratedId_ = 1000000;
};
