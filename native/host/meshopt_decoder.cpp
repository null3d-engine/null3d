#include "decoders.h"

#include "meshoptimizer.h"

#include <cstring>
#include <limits>
#include <string>

namespace null3d::host {

namespace {

void SetError(std::string* error, const char* message) {
	if (error != nullptr) *error = message;
}

void SetError(std::string* error, const std::string& message) {
	if (error != nullptr) *error = message;
}

bool Overflows(size_t a, size_t b) {
	return b != 0 && a > std::numeric_limits<size_t>::max() / b;
}

} // namespace

bool ParseMeshoptMode(std::string_view name, MeshoptMode* mode) {
	if (mode == nullptr) return false;
	if (name == "ATTRIBUTES") {
		*mode = MeshoptMode::Attributes;
		return true;
	}
	if (name == "TRIANGLES") {
		*mode = MeshoptMode::Triangles;
		return true;
	}
	if (name == "INDICES") {
		*mode = MeshoptMode::Indices;
		return true;
	}
	return false;
}

bool ParseMeshoptFilter(std::string_view name, MeshoptFilter* filter) {
	if (filter == nullptr) return false;
	if (name == "NONE") {
		*filter = MeshoptFilter::None;
		return true;
	}
	if (name == "OCTAHEDRAL") {
		*filter = MeshoptFilter::Octahedral;
		return true;
	}
	if (name == "QUATERNION") {
		*filter = MeshoptFilter::Quaternion;
		return true;
	}
	if (name == "EXPONENTIAL") {
		*filter = MeshoptFilter::Exponential;
		return true;
	}
	if (name == "COLOR") {
		*filter = MeshoptFilter::Color;
		return true;
	}
	return false;
}

bool DecodeMeshopt(
	const uint8_t* source, size_t source_length,
	size_t count, size_t stride,
	MeshoptMode mode, MeshoptFilter filter,
	std::vector<uint8_t>* output, std::string* error) {
	if (error != nullptr) error->clear();
	if (output != nullptr) output->clear();
	if (output == nullptr) {
		SetError(error, "the output buffer is missing");
		return false;
	}
	if (source == nullptr && source_length != 0) {
		SetError(error, "the compressed buffer is missing");
		return false;
	}
	if (count > std::numeric_limits<size_t>::max() - 3) {
		SetError(error, "the vertex count is too large");
		return false;
	}
	const size_t count4 = (count + 3) & ~size_t{3};
	if (Overflows(count4, stride) || Overflows(count, stride)) {
		SetError(error, "the decoded buffer is too large");
		return false;
	}
	const size_t target_bytes = count * stride;
	if (target_bytes > 0 && stride == 0) {
		SetError(error, "the element stride is zero");
		return false;
	}
	const auto shape_error = [&]() -> const char* {
		if (mode == MeshoptMode::Attributes) {
			if (stride < 4 || stride > 256 || stride % 4 != 0)
				return "the attribute stride must be a multiple of four from 4 to 256";
		} else if (stride != 2 && stride != 4) {
			return "the index stride must be 2 or 4";
		}
		switch (filter) {
			case MeshoptFilter::None:
				return nullptr;
			case MeshoptFilter::Octahedral:
			case MeshoptFilter::Color:
				return stride == 4 || stride == 8 ? nullptr : "the filter needs an element stride of 4 or 8";
			case MeshoptFilter::Quaternion:
				return stride == 8 ? nullptr : "the quaternion filter needs an element stride of 8";
			case MeshoptFilter::Exponential:
				return stride % 4 == 0 ? nullptr : "the exponential filter needs a stride that is a multiple of 4";
		}
		return nullptr;
	};
	if (const char* problem = shape_error()) {
		SetError(error, problem);
		return false;
	}
	// The SIMD filters read groups of four elements, so the working buffer holds whole groups.
	std::vector<uint8_t> decoded(count4 * stride + 1, 0);
	const uint8_t empty = 0;
	const uint8_t* bytes = source != nullptr ? source : &empty;
	int result = -1;
	switch (mode) {
		case MeshoptMode::Attributes:
			result = meshopt_decodeVertexBuffer(
				decoded.data(), count, stride, bytes, source_length);
			break;
		case MeshoptMode::Triangles:
			result = meshopt_decodeIndexBuffer(
				decoded.data(), count, stride, bytes, source_length);
			break;
		case MeshoptMode::Indices:
			result = meshopt_decodeIndexSequence(
				decoded.data(), count, stride, bytes, source_length);
			break;
	}
	if (result != 0) {
		SetError(error, "Malformed buffer data: " + std::to_string(result));
		return false;
	}
	switch (filter) {
		case MeshoptFilter::None:
			break;
		case MeshoptFilter::Octahedral:
			meshopt_decodeFilterOct(decoded.data(), count4, stride);
			break;
		case MeshoptFilter::Quaternion:
			meshopt_decodeFilterQuat(decoded.data(), count4, stride);
			break;
		case MeshoptFilter::Exponential:
			meshopt_decodeFilterExp(decoded.data(), count4, stride);
			break;
		case MeshoptFilter::Color:
			meshopt_decodeFilterColor(decoded.data(), count4, stride);
			break;
	}
	output->assign(decoded.begin(), decoded.begin() + target_bytes);
	return true;
}

} // namespace null3d::host
