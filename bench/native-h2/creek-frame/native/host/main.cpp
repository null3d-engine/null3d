// Replays a record on this computer's GPU with the same Dawn release as the Android app. It tells
// a fault of the replay from a fault of a phone's driver, and needs no device.
//
//   creek-frame <record folder> <output folder> [--passes]
//
// It writes the picture as native.rgba, and with --passes what each render pass stored, as
// passes-native.bin and passes-native.json.

#include <cstdio>
#include <cstring>
#include <exception>
#include <fstream>
#include <iterator>

#include "enums.h"
#include "replay.h"

namespace {

std::string ReadFile(const std::string& path) {
  std::ifstream file(path, std::ios::binary);
  if (!file) throw std::runtime_error("cannot read " + path);
  return {std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
}

void WriteFile(const std::string& path, const void* bytes, size_t size) {
  std::ofstream file(path, std::ios::binary);
  file.write(static_cast<const char*>(bytes), static_cast<std::streamsize>(size));
  if (!file) throw std::runtime_error("cannot write " + path);
}

}  // namespace

int main(int count, char** words) {
  if (count < 3) {
    std::fprintf(stderr, "usage: creek-frame <record folder> <output folder> [--passes]\n");
    return 2;
  }
  try {
    const std::string from = words[1];
    const std::string to = words[2];
    const bool passes = count > 3 && std::strcmp(words[3], "--passes") == 0;
    const std::string trace = ReadFile(from + (passes ? "/trace-passes.jsonl" : "/trace.jsonl"));
    const std::string blobs = ReadFile(from + "/blobs.bin");
    const std::string meta = ReadFile(from + "/meta.json");
    const Record record = {trace, reinterpret_cast<const uint8_t*>(blobs.data()), blobs.size(), meta};

    ReplayOptions options;
    options.log = [](const std::string& line) { std::printf("%s\n", line.c_str()); };
    std::ofstream bytes;
    std::string list;
    if (passes) {
      bytes.open(to + "/passes-native.bin", std::ios::binary);
      options.onTarget = [&](uint32_t pass, const Image& image) {
        bytes.write(reinterpret_cast<const char*>(image.bytes.data()),
                    static_cast<std::streamsize>(image.bytes.size()));
        list += std::string(list.empty() ? "" : ",") + "{\"pass\":" + std::to_string(pass) +
                ",\"width\":" + std::to_string(image.width) +
                ",\"height\":" + std::to_string(image.height) + ",\"format\":\"" +
                std::string(FormatWord(image.format)) +
                "\",\"size\":" + std::to_string(image.bytes.size()) + "}";
      };
    }
    const wgpu::Instance instance = wgpu::CreateInstance();
    const ReplayResult result = RunReplay(instance, record, options);
    WriteFile(to + "/native.rgba", result.picture.bytes.data(), result.picture.bytes.size());
    if (passes) {
      list = "[" + list + "]";
      WriteFile(to + "/passes-native.json", list.data(), list.size());
    }
    std::printf("validation errors: %u %s\n", result.errors, result.firstError.c_str());
    std::printf("frame %s\n", CountsJson(result.frame).c_str());
    std::printf("device %.1f ms, calls %.1f ms, GPU wait %.1f ms\n", result.deviceMs, result.callsMs,
                result.gpuWaitMs);
    return result.errors == 0 ? 0 : 1;
  } catch (const std::exception& error) {
    std::fprintf(stderr, "FAILED: %s\n", error.what());
    return 1;
  }
}
