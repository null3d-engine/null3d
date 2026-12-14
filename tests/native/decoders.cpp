// Exercises the native meshopt and KTX2 decoders from the command line, so a script can compare
// their bytes with the WebAssembly modules that the web build ships. Run by
// tools/native/build-decoders.ts, which gives the input files and checks every output.
#include "decoders.h"
#include "meshopt_levels.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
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

float Float(const char* text, const char* what) {
	char* end = nullptr;
	const float value = std::strtof(text, &end);
	if (end == text || *end != '\0') throw std::runtime_error(std::string("bad ") + what);
	return value;
}

void WriteWords(std::ofstream& stream, const std::vector<uint32_t>& words) {
	if (words.empty()) return;
	stream.write(
		reinterpret_cast<const char*>(words.data()),
		static_cast<std::streamsize>(words.size() * sizeof(uint32_t)));
}

std::vector<uint32_t> Words(const std::vector<uint8_t>& bytes, const char* what) {
	if (bytes.size() % sizeof(uint32_t) != 0)
		throw std::runtime_error(std::string("bad ") + what);
	std::vector<uint32_t> words(bytes.size() / sizeof(uint32_t));
	if (!bytes.empty()) std::memcpy(words.data(), bytes.data(), bytes.size());
	return words;
}

std::vector<float> Floats(const std::vector<uint8_t>& bytes, const char* what) {
	if (bytes.size() % sizeof(float) != 0)
		throw std::runtime_error(std::string("bad ") + what);
	std::vector<float> values(bytes.size() / sizeof(float));
	if (!bytes.empty()) std::memcpy(values.data(), bytes.data(), bytes.size());
	return values;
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
		} else if (command == "simplify") {
			if (argc != 13) throw std::runtime_error(
				"usage: decoders simplify <indices> <positions> <pos-stride-floats> <attributes> "
				"<attr-stride-floats> <weights> <lock|-> <target-index-count> <error> <options> <output>");
			const std::vector<uint32_t> indices = Words(ReadFile(argv[2]), "indices");
			const std::vector<float> positions = Floats(ReadFile(argv[3]), "positions");
			const size_t pos_stride = Number(argv[4], "position stride");
			const std::vector<float> attributes = Floats(ReadFile(argv[5]), "attributes");
			const size_t attr_stride = Number(argv[6], "attribute stride");
			const std::vector<float> weights = Floats(ReadFile(argv[7]), "weights");
			const std::vector<uint8_t> lock = std::string(argv[8]) == "-"
				? std::vector<uint8_t>{}
				: ReadFile(argv[8]);
			const size_t target = Number(argv[9], "target index count");
			const float target_error = Float(argv[10], "target error");
			const uint32_t options = static_cast<uint32_t>(Number(argv[11], "options"));
			if (pos_stride == 0 || positions.size() % pos_stride != 0)
				throw std::runtime_error("positions do not match the stride");
			const size_t vertex_count = positions.size() / pos_stride;
			std::vector<uint32_t> simplified;
			float result_error = 0.0f;
			if (!null3d::host::SimplifyWithAttributes(
					indices.data(), indices.size(),
					positions.data(), vertex_count, pos_stride,
					attributes.empty() ? nullptr : attributes.data(), attr_stride,
					weights.empty() ? nullptr : weights.data(), weights.size(),
					lock.empty() ? nullptr : lock.data(),
					target, target_error, options,
					&simplified, &result_error, &error))
				throw std::runtime_error(error);
			std::ofstream stream(argv[12], std::ios::binary);
			if (!stream) throw std::runtime_error("cannot write the simplified indices");
			stream.write(reinterpret_cast<const char*>(&result_error), sizeof(result_error));
			WriteWords(stream, simplified);
			if (!stream) throw std::runtime_error("cannot write the simplified indices");
		} else if (command == "cache-order") {
			if (argc != 5) throw std::runtime_error(
				"usage: decoders cache-order <indices> <vertex-count> <output>");
			const std::vector<uint32_t> indices = Words(ReadFile(argv[2]), "indices");
			const size_t vertex_count = Number(argv[3], "vertex count");
			std::vector<uint32_t> ordered;
			if (!null3d::host::OptimizeVertexCache(
					indices.data(), indices.size(), vertex_count, &ordered, &error))
				throw std::runtime_error(error);
			WriteFile(argv[4], std::vector<uint8_t>(
				reinterpret_cast<const uint8_t*>(ordered.data()),
				reinterpret_cast<const uint8_t*>(ordered.data()) +
					ordered.size() * sizeof(uint32_t)));
		} else if (command == "meshlets") {
			if (argc != 11) throw std::runtime_error(
				"usage: decoders meshlets <indices> <positions> <pos-stride-floats> "
				"<max-vertices> <min-triangles> <max-triangles> <cone-weight> <split-factor> <output>");
			const std::vector<uint32_t> indices = Words(ReadFile(argv[2]), "indices");
			const std::vector<float> positions = Floats(ReadFile(argv[3]), "positions");
			const size_t pos_stride = Number(argv[4], "position stride");
			if (pos_stride == 0 || positions.size() % pos_stride != 0)
				throw std::runtime_error("positions do not match the stride");
			const size_t vertex_count = positions.size() / pos_stride;
			std::vector<uint32_t> meshlets;
			std::vector<uint32_t> vertices;
			std::vector<uint8_t> triangles;
			if (!null3d::host::BuildMeshletsFlex(
					indices.data(), indices.size(),
					positions.data(), vertex_count, pos_stride,
					Number(argv[5], "max vertices"), Number(argv[6], "min triangles"),
					Number(argv[7], "max triangles"), Float(argv[8], "cone weight"),
					Float(argv[9], "split factor"), &meshlets, &vertices, &triangles, &error))
				throw std::runtime_error(error);
			std::ofstream stream(argv[10], std::ios::binary);
			if (!stream) throw std::runtime_error("cannot write the meshlets");
			const uint32_t header[4] = {
				static_cast<uint32_t>(meshlets.size() / 4),
				static_cast<uint32_t>(meshlets.size()),
				static_cast<uint32_t>(vertices.size()),
				static_cast<uint32_t>(triangles.size()),
			};
			stream.write(reinterpret_cast<const char*>(header), sizeof(header));
			WriteWords(stream, meshlets);
			WriteWords(stream, vertices);
			if (!triangles.empty()) stream.write(
				reinterpret_cast<const char*>(triangles.data()),
				static_cast<std::streamsize>(triangles.size()));
			if (!stream) throw std::runtime_error("cannot write the meshlets");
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
