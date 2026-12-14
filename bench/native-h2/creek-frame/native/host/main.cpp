// Replays a record on this computer's GPU with the same Dawn release as the Android app. It tells
// a fault of the replay from a fault of a phone's driver, and needs no device.
//
//   creek-frame <record folder> <output folder> [--passes | --without-each-draw]
//
// It writes the picture as native.rgba, and with --passes what each render pass stored, as
// passes-native.bin and passes-native.json. With --without-each-draw it replays the record once
// for each draw, without that draw, and writes each picture that changes as without-<line>.rgba.
// The exit code is 1 when Dawn reports an error or the calls differ from the recorded ones.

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

/** Replays the record without each of its draws in turn. */
void WithoutEachDraw(const wgpu::Instance& instance, const Record& record, const std::string& to) {
  const std::vector<uint8_t> whole = RunReplay(instance, record, {}).picture.bytes;
  uint32_t line = 0;
  for (size_t from = 0; from < record.trace.size();) {
    const size_t end = std::min(record.trace.find('\n', from), record.trace.size() - 1) + 1;
    line++;
    if (record.trace.substr(from, 6) == "[\"draw") {
      std::string trace(record.trace.substr(0, from));
      trace += record.trace.substr(end);
      Record changed = record;
      changed.trace = trace;
      const ReplayResult result = RunReplay(instance, changed, {});
      const std::vector<uint8_t>& picture = result.picture.bytes;
      const bool differs = picture != whole;
      if (differs)
        WriteFile(to + "/without-" + std::to_string(line) + ".rgba", picture.data(),
                  picture.size());
      std::printf("line %u %s\n", line, differs ? "changes the picture" : "changes nothing");
      std::fflush(stdout);
    }
    from = end;
  }
}

}  // namespace

int main(int count, char** words) {
  if (count < 3) {
    std::fprintf(stderr, "usage: creek-frame <record folder> <output folder> [--passes | --without-each-draw]\n");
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

    if (count > 3 && std::strcmp(words[3], "--without-each-draw") == 0) {
      WithoutEachDraw(wgpu::CreateInstance(), record, to);
      return 0;
    }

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
    // A replay by passes adds submits of its own, so its counts are not the record's.
    const bool same = passes || RecordedCalls(meta) == result.frame;
    std::printf("calls: %s\n", passes ? "not compared" : same ? "equal to the recorded ones" : "DIFFERENT");
    return result.errors == 0 && same ? 0 : 1;
  } catch (const std::exception& error) {
    std::fprintf(stderr, "FAILED: %s\n", error.what());
    return 1;
  }
}
