#pragma once

#include <cstdint>
#include <string>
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
  std::string label;
};

/// Maps host-assigned numeric ids to live WebGPU resources and their readable
/// fields. The packed schema has no handle words, so frame calls cannot yet
/// name these ids; the decoder matches their descriptor fields instead.
class H2HandleTable {
 public:
  H2HandleTable() = default;
  H2HandleTable(const H2HandleTable &) = delete;
  H2HandleTable &operator=(const H2HandleTable &) = delete;
  ~H2HandleTable();

  uint32_t Add(H2Handle handle);
  const H2Handle *Find(uint32_t id) const;
  size_t Count() const { return handles_.size(); }
  size_t CountOfKind(H2HandleKind kind) const;
  size_t NativeCount() const;
  size_t StandInCount() const;
  uint32_t FirstOfKind(H2HandleKind kind) const;

  void ReleaseAll();

 private:
  std::vector<H2Handle> handles_;
  uint32_t nextId_ = 1;
};
