// Exercises the native meshopt and KTX2 decoders from the command line, so a script can compare
// their bytes with the WebAssembly modules that the web build ships. Run by
// tools/native/build-decoders.ts, which gives the input files and checks every output.
#include "decoders.h"

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <iterator>
#include <string>
#include <vector>

namespace {

std::vector<uint8_t> ReadFile(const std::string& path) {
	std::ifstream stream(path, std::ios::binary);
	if (!stream) throw std::runtime_error("cannot read " + path);
	return std::vector<uint8_t>(
		std::istreambuf_iterator<char>(stream), std::istreambuf_iterator<char>());
}

void WriteFile(const std::string& path, const std::vector<uint8_t>& bytes) {
	std::ofstream stream(path, std::ios::binary);
	if (!stream) throw std::runtime_error("cannot write " + path);
	if (!bytes.empty()) stream.write(
		reinterpret_cast<const char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
	if (!stream) throw std::runtime_error("cannot write " + path);
}

size_t Number(const char* text, const char* what) {
	char* end = nullptr;
	unsigned long long value = std::strtoull(text, &end, 10);
	if (end == text || *end != '\0') throw std::runtime_error(std::string("bad ") + what);
	return static_cast<size_t>(value);
}

} // namespace

int main(int argc, char** argv) {
	try {
		if (argc < 2) throw std::runtime_error("usage: decoders meshopt|ktx2 ...");
		const std::string command = argv[1];
		std::string error;
		std::vector<uint8_t> output;
		if (command == "meshopt") {
			if (argc != 8) throw std::runtime_error(
				"usage: decoders meshopt <mode> <filter> <count> <stride> <input> <output>");
			null3d::host::MeshoptMode mode{};
			null3d::host::MeshoptFilter filter{};
			if (!null3d::host::ParseMeshoptMode(argv[2], &mode))
				throw std::runtime_error(std::string("unknown mode ") + argv[2]);
			if (!null3d::host::ParseMeshoptFilter(argv[3], &filter))
				throw std::runtime_error(std::string("unknown filter ") + argv[3]);
			const size_t count = Number(argv[4], "count");
			const size_t stride = Number(argv[5], "stride");
			const std::vector<uint8_t> source = ReadFile(argv[6]);
			if (!null3d::host::DecodeMeshopt(
					source.data(), source.size(), count, stride, mode, filter, &output, &error))
				throw std::runtime_error(error);
			WriteFile(argv[7], output);
		} else if (command == "ktx2") {
			if (argc != 7) throw std::runtime_error(
				"usage: decoders ktx2 <format> <levels> <layers> <input> <output>");
			null3d::host::Ktx2Format format{};
			if (!null3d::host::ParseKtx2Format(argv[2], &format))
				throw std::runtime_error(std::string("unknown format ") + argv[2]);
			const uint32_t levels = static_cast<uint32_t>(Number(argv[3], "levels"));
			const uint32_t layers = static_cast<uint32_t>(Number(argv[4], "layers"));
			const std::vector<uint8_t> file = ReadFile(argv[5]);
			if (!null3d::host::TranscodeKtx2(
					file.data(), file.size(), format, levels, layers, &output, &error))
				throw std::runtime_error(error);
			WriteFile(argv[6], output);
		} else {
			throw std::runtime_error("unknown command " + command);
		}
		return 0;
	} catch (const std::exception& error) {
		std::cerr << error.what() << "\n";
		return 1;
	}
}
