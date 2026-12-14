// Carries out a recorded run of the engine's WebGPU calls on Dawn. The record comes from
// web/record.mjs. The replay holds no call of one platform, so each host gives it an instance, the
// record's files and a place for its log.
#pragma once

#include <cstdint>
#include <functional>
#include <map>
#include <string>
#include <string_view>
#include <vector>

#include <webgpu/webgpu_cpp.h>

/** The files of one record, which stay in place while the replay runs. */
struct Record {
  std::string_view trace;
  const uint8_t* blobs = nullptr;
  size_t blobBytes = 0;
  /** The text of meta.json, which places the blobs. */
  std::string_view meta;
};

/** The texels of one texture level, in rows with no padding, top row first. */
struct Image {
  uint32_t width = 0;
  uint32_t height = 0;
  wgpu::TextureFormat format = wgpu::TextureFormat::Undefined;
  std::vector<uint8_t> bytes;
};

struct ReplayOptions {
  wgpu::BackendType backend = wgpu::BackendType::Undefined;
  /** The surface that the host later draws the picture to, if it has one. */
  wgpu::Surface surface;
  std::function<void(const std::string&)> log;
  /**
   * Gives the shader text to use in place of the recorded one, for an adapter whose driver cannot
   * take it. Without it, every shader goes to Dawn as recorded.
   */
  std::function<std::string(const wgpu::Adapter&, const std::string& code)> rewriteShader;
  /**
   * Gets what each render pass stored in each of its targets, with the pass's id. When set, the
   * replay submits every render pass by itself, so the record must be the trace that
   * web/passes.mjs reorders.
   */
  std::function<void(uint32_t pass, const Image&)> onTarget;
};

/** How many calls the replay made to Dawn, by name. */
using Counts = std::map<std::string, uint32_t>;

struct ReplayResult {
  wgpu::Adapter adapter;
  wgpu::Device device;
  /** The texture that stands for the canvas, after the last frame. */
  wgpu::Texture canvas;
  Image picture;
  Counts all;
  /** The calls of the last frame alone. */
  Counts frame;
  uint32_t errors = 0;
  std::string firstError;
  bool lost = false;
  double deviceMs = 0;
  double callsMs = 0;
  double gpuWaitMs = 0;
};

/** Runs the whole record. Throws when the record asks for something that the replay cannot do. */
ReplayResult RunReplay(const wgpu::Instance& instance, const Record& record,
                       const ReplayOptions& options);

/** The counts as one JSON object, with the draws, dispatches and passes added up. */
std::string CountsJson(const Counts& counts);

/** What an adapter is and which features it offers, as one line of text. */
std::string DescribeAdapter(const wgpu::Adapter& adapter);

/** The differences between two pictures over red, green and blue, from 0 to 255. */
struct Difference {
  double mean = 0;
  int max = 0;
  /** The share of pixels, in percent, with a channel further apart than 0, 1, 4 and 16. */
  double over[4] = {};
};
/** Compares an RGBA picture with a reference whose texels take `stride` bytes. */
Difference Compare(const Image& picture, const uint8_t* reference, size_t stride);
