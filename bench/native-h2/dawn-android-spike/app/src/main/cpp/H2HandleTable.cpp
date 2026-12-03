#include "H2HandleTable.h"

namespace {

void ReleaseHandle(H2Handle &handle) {
  if (!handle.ownsNative || handle.native == nullptr) {
    return;
  }
  switch (handle.kind) {
    case H2HandleKind::Buffer:
      wgpuBufferRelease(static_cast<WGPUBuffer>(handle.native));
      break;
    case H2HandleKind::Texture:
      wgpuTextureRelease(static_cast<WGPUTexture>(handle.native));
      break;
    case H2HandleKind::TextureView:
      wgpuTextureViewRelease(static_cast<WGPUTextureView>(handle.native));
      break;
    case H2HandleKind::Sampler:
      wgpuSamplerRelease(static_cast<WGPUSampler>(handle.native));
      break;
    case H2HandleKind::BindGroupLayout:
      wgpuBindGroupLayoutRelease(static_cast<WGPUBindGroupLayout>(handle.native));
      break;
    case H2HandleKind::PipelineLayout:
      wgpuPipelineLayoutRelease(static_cast<WGPUPipelineLayout>(handle.native));
      break;
    case H2HandleKind::ShaderModule:
      wgpuShaderModuleRelease(static_cast<WGPUShaderModule>(handle.native));
      break;
    case H2HandleKind::RenderPipeline:
      wgpuRenderPipelineRelease(static_cast<WGPURenderPipeline>(handle.native));
      break;
    case H2HandleKind::ComputePipeline:
      wgpuComputePipelineRelease(static_cast<WGPUComputePipeline>(handle.native));
      break;
    case H2HandleKind::BindGroup:
      wgpuBindGroupRelease(static_cast<WGPUBindGroup>(handle.native));
      break;
    case H2HandleKind::CommandEncoder:
      wgpuCommandEncoderRelease(static_cast<WGPUCommandEncoder>(handle.native));
      break;
    case H2HandleKind::RenderPass:
      wgpuRenderPassEncoderRelease(static_cast<WGPURenderPassEncoder>(handle.native));
      break;
    case H2HandleKind::ComputePass:
      wgpuComputePassEncoderRelease(static_cast<WGPUComputePassEncoder>(handle.native));
      break;
    case H2HandleKind::CommandBuffer:
      wgpuCommandBufferRelease(static_cast<WGPUCommandBuffer>(handle.native));
      break;
  }
  handle.native = nullptr;
  handle.ownsNative = false;
}

}  // namespace

const char *H2HandleKindName(H2HandleKind kind) {
  switch (kind) {
    case H2HandleKind::Buffer: return "buffer";
    case H2HandleKind::Texture: return "texture";
    case H2HandleKind::TextureView: return "texture-view";
    case H2HandleKind::Sampler: return "sampler";
    case H2HandleKind::BindGroupLayout: return "bind-group-layout";
    case H2HandleKind::PipelineLayout: return "pipeline-layout";
    case H2HandleKind::ShaderModule: return "shader-module";
    case H2HandleKind::RenderPipeline: return "render-pipeline";
    case H2HandleKind::ComputePipeline: return "compute-pipeline";
    case H2HandleKind::BindGroup: return "bind-group";
    case H2HandleKind::CommandEncoder: return "command-encoder";
    case H2HandleKind::RenderPass: return "render-pass";
    case H2HandleKind::ComputePass: return "compute-pass";
    case H2HandleKind::CommandBuffer: return "command-buffer";
  }
  return "unknown";
}

H2HandleTable::~H2HandleTable() {
  ReleaseAll();
}

uint32_t H2HandleTable::Set(uint32_t id, H2Handle handle) {
  if (id == 0) {
    // Generated resources never take an id from the trace's canonical range;
    // a later create op would otherwise replace the generated handle.
    id = nextGeneratedId_++;
  } else if (id >= nextId_) {
    nextId_ = id + 1;
  }
  handle.id = id;
  auto existing = handles_.find(id);
  if (existing != handles_.end()) {
    ReleaseHandle(existing->second);
    existing->second = std::move(handle);
  } else {
    handles_.emplace(id, std::move(handle));
  }
  return id;
}

const H2Handle *H2HandleTable::Find(uint32_t id) const {
  auto found = handles_.find(id);
  return found == handles_.end() ? nullptr : &found->second;
}

size_t H2HandleTable::CountOfKind(H2HandleKind kind) const {
  size_t count = 0;
  for (const auto &entry : handles_) {
    if (entry.second.kind == kind) {
      count++;
    }
  }
  return count;
}

size_t H2HandleTable::NativeCount() const {
  size_t count = 0;
  for (const auto &entry : handles_) {
    if (entry.second.ownsNative) {
      count++;
    }
  }
  return count;
}

size_t H2HandleTable::StandInCount() const {
  size_t count = 0;
  for (const auto &entry : handles_) {
    if (!entry.second.ownsNative) {
      count++;
    }
  }
  return count;
}

uint32_t H2HandleTable::FirstOfKind(H2HandleKind kind) const {
  uint32_t first = 0;
  for (const auto &entry : handles_) {
    if (entry.second.kind == kind && (first == 0 || entry.first < first)) {
      first = entry.first;
    }
  }
  return first;
}

void H2HandleTable::ReleaseAll() {
  for (auto &entry : handles_) {
    ReleaseHandle(entry.second);
  }
  handles_.clear();
  nextId_ = 1;
  nextGeneratedId_ = 1000000;
}
