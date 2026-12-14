#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

// The native decoders that replace the engine's meshopt and KTX2 WebAssembly modules. Both calls
// take the same inputs and write the same bytes as the modules the web build ships, and hold no
// platform call.
namespace null3d::host {

/** The modes of glTF's meshopt extension. */
enum class MeshoptMode : uint8_t {
	Attributes,
	Triangles,
	Indices,
};

/** The filters of glTF's meshopt extension. */
enum class MeshoptFilter : uint8_t {
	None,
	Octahedral,
	Quaternion,
	Exponential,
	Color,
};

/** Reads a glTF meshopt mode name, such as `ATTRIBUTES`, into `mode`. */
bool ParseMeshoptMode(std::string_view name, MeshoptMode* mode);

/** Reads a glTF meshopt filter name, such as `OCTAHEDRAL`, or `NONE`, into `filter`. */
bool ParseMeshoptFilter(std::string_view name, MeshoptFilter* filter);

/**
 * Decodes one meshopt buffer view, as meshoptimizer's decoder script does for glTF. `source` holds
 * the compressed bytes; `output` receives `count * stride` bytes. On failure `output` is empty and
 * `error`, when given, says why.
 */
bool DecodeMeshopt(
	const uint8_t* source, size_t source_length,
	size_t count, size_t stride,
	MeshoptMode mode, MeshoptFilter filter,
	std::vector<uint8_t>* output, std::string* error);

/** The KTX2 output formats that the engine asks Basis Universal's transcoder for. */
enum class Ktx2Format : uint8_t {
	Astc4x4Rgba,
	Bc6h,
	Bc7Rgba,
	Etc1Rgb,
	Etc2Rgba,
	Rgba32,
	Rgb9e5,
};

/** Reads a Basis transcoder format name, such as `cTFBC7_RGBA`, into `format`. */
bool ParseKtx2Format(std::string_view name, Ktx2Format* format);

/** The bounds that the engine applies to a KTX2 file before its transcoder allocates. */
struct Ktx2Limits {
	/** The widest and tallest texture that the device takes, as the engine's `maxSize`. */
	uint32_t maxSize = 4096;
	/** The most layers that one texture may hold. */
	uint32_t maxLayers = 256;
	/** The most bytes that one texture's texels may take. */
	uint64_t itemBytes = 256ull * 1024 * 1024;
};

/**
 * Transcodes a KTX2 file with Basis Universal's transcoder, as the engine's KTX2 task does: reads
 * the file's header and level index against the engine's rules and `limits` before the transcoder
 * allocates, then writes every requested mip level in turn, and each level's layers in turn, into
 * `format`. `levels` or `layers` of 0 select all that the file holds, with one layer for a texture
 * that holds none. `output` receives the concatenated texels on success; on failure it is empty
 * and `error`, when given, says why.
 */
bool TranscodeKtx2(
	const uint8_t* file, size_t file_length,
	Ktx2Format format, uint32_t levels, uint32_t layers,
	std::vector<uint8_t>* output, std::string* error,
	const Ktx2Limits* limits = nullptr);

} // namespace null3d::host
