#include "meshopt_levels.h"

#include "meshoptimizer.h"

#include <limits>
#include <utility>
#include <vector>

namespace null3d::host {

namespace {

constexpr size_t kMaxAttributes = 32;
constexpr size_t kMinPositionStrideBytes = 12;
constexpr size_t kMaxStrideBytes = 256;
constexpr uint32_t kSimplifyInternalFlags = (1u << 29) | (1u << 30);

void SetError(std::string* error, const char* message) {
	if (error != nullptr) *error = message;
}

bool Overflows(size_t a, size_t b) {
	return b != 0 && a > std::numeric_limits<size_t>::max() / b;
}

bool PositionStrideBytes(size_t floats, size_t* bytes) {
	if (Overflows(floats, sizeof(float))) return false;
	*bytes = floats * sizeof(float);
	return *bytes >= kMinPositionStrideBytes && *bytes <= kMaxStrideBytes &&
		*bytes % sizeof(float) == 0;
}

bool AttributeStrideBytes(size_t floats, size_t weight_count, size_t* bytes) {
	if (Overflows(floats, sizeof(float))) return false;
	*bytes = floats * sizeof(float);
	if (*bytes > kMaxStrideBytes || *bytes % sizeof(float) != 0) return false;
	return weight_count == 0 || *bytes >= weight_count * sizeof(float);
}

bool IndicesInRange(const uint32_t* indices, size_t index_count, size_t vertex_count) {
	for (size_t i = 0; i < index_count; i++) {
		if (indices[i] >= vertex_count) return false;
	}
	return true;
}

} // namespace

bool SimplifyWithAttributes(
	const uint32_t* indices, size_t index_count,
	const float* positions, size_t vertex_count, size_t positions_stride_floats,
	const float* attributes, size_t attributes_stride_floats,
	const float* weights, size_t weight_count,
	const uint8_t* lock,
	size_t target_index_count, float target_error, uint32_t options,
	std::vector<uint32_t>* output, float* result_error, std::string* error) {
	if (error != nullptr) error->clear();
	if (output != nullptr) output->clear();
	if (result_error != nullptr) *result_error = 0.0f;
	if (output == nullptr) {
		SetError(error, "the output buffer is missing");
		return false;
	}
	if (index_count % 3 != 0) {
		SetError(error, "the index count must be a multiple of three");
		return false;
	}
	if (target_index_count > index_count) {
		SetError(error, "the target index count exceeds the index count");
		return false;
	}
	if (!(target_error >= 0.0f)) {
		SetError(error, "the target error must be zero or more");
		return false;
	}
	if ((options & kSimplifyInternalFlags) != 0) {
		SetError(error, "the simplifier options hold an internal flag");
		return false;
	}
	size_t positions_stride = 0;
	size_t attributes_stride = 0;
	if (!PositionStrideBytes(positions_stride_floats, &positions_stride)) {
		SetError(error, "the position stride must be a multiple of four bytes from 12 to 256");
		return false;
	}
	if (weight_count > kMaxAttributes) {
		SetError(error, "too many attribute weights");
		return false;
	}
	if (!AttributeStrideBytes(attributes_stride_floats, weight_count, &attributes_stride)) {
		SetError(error, "the attribute stride is out of range for the attribute weights");
		return false;
	}
	if (weight_count > 0 && weights == nullptr) {
		SetError(error, "the attribute weights are missing");
		return false;
	}
	if (weight_count > 0 && attributes == nullptr) {
		SetError(error, "the attributes are missing");
		return false;
	}
	for (size_t i = 0; i < weight_count; i++) {
		if (!(weights[i] >= 0.0f)) {
			SetError(error, "an attribute weight is negative or not finite");
			return false;
		}
	}
	if (index_count == 0) return true;
	if (indices == nullptr || vertex_count == 0 || positions == nullptr) {
		SetError(error, "the mesh has no vertices or indices");
		return false;
	}
	if (!IndicesInRange(indices, index_count, vertex_count)) {
		SetError(error, "an index is outside the vertex count");
		return false;
	}
	std::vector<uint32_t> result(index_count);
	float largest_error = 0.0f;
	const size_t count = meshopt_simplifyWithAttributes(
		result.data(), indices, index_count,
		positions, vertex_count, positions_stride,
		attributes, attributes_stride,
		weights, weight_count, lock,
		target_index_count, target_error, options, &largest_error);
	if (count > index_count) {
		SetError(error, "the simplifier returned more indices than it was given");
		return false;
	}
	result.resize(count);
	*output = std::move(result);
	if (result_error != nullptr) *result_error = largest_error;
	return true;
}

bool OptimizeVertexCache(
	const uint32_t* indices, size_t index_count, size_t vertex_count,
	std::vector<uint32_t>* output, std::string* error) {
	if (error != nullptr) error->clear();
	if (output != nullptr) output->clear();
	if (output == nullptr) {
		SetError(error, "the output buffer is missing");
		return false;
	}
	if (index_count % 3 != 0) {
		SetError(error, "the index count must be a multiple of three");
		return false;
	}
	if (index_count == 0) return true;
	if (indices == nullptr) {
		SetError(error, "the indices are missing");
		return false;
	}
	if (vertex_count == 0) {
		SetError(error, "the mesh has no vertices");
		return false;
	}
	if (!IndicesInRange(indices, index_count, vertex_count)) {
		SetError(error, "an index is outside the vertex count");
		return false;
	}
	std::vector<uint32_t> result(index_count);
	meshopt_optimizeVertexCache(result.data(), indices, index_count, vertex_count);
	*output = std::move(result);
	return true;
}

bool BuildMeshletsFlex(
	const uint32_t* indices, size_t index_count,
	const float* positions, size_t vertex_count, size_t positions_stride_floats,
	size_t max_vertices, size_t min_triangles, size_t max_triangles,
	float cone_weight, float split_factor,
	std::vector<uint32_t>* meshlets,
	std::vector<uint32_t>* vertices,
	std::vector<uint8_t>* triangles,
	std::string* error) {
	if (error != nullptr) error->clear();
	if (meshlets != nullptr) meshlets->clear();
	if (vertices != nullptr) vertices->clear();
	if (triangles != nullptr) triangles->clear();
	if (meshlets == nullptr || vertices == nullptr || triangles == nullptr) {
		SetError(error, "the output buffers are missing");
		return false;
	}
	if (index_count % 3 != 0) {
		SetError(error, "the index count must be a multiple of three");
		return false;
	}
	size_t positions_stride = 0;
	if (!PositionStrideBytes(positions_stride_floats, &positions_stride)) {
		SetError(error, "the position stride must be a multiple of four bytes from 12 to 256");
		return false;
	}
	if (max_vertices < 3 || max_vertices > 256) {
		SetError(error, "the maximum meshlet vertices must be from 3 to 256");
		return false;
	}
	if (min_triangles < 1 || min_triangles > max_triangles || max_triangles > 512) {
		SetError(error, "the meshlet triangle range is out of bounds");
		return false;
	}
	if (!(cone_weight >= 0.0f && cone_weight <= 1.0f)) {
		SetError(error, "the cone weight must be from 0 to 1");
		return false;
	}
	if (!(split_factor >= 0.0f)) {
		SetError(error, "the split factor must be zero or more");
		return false;
	}
	if (index_count == 0) return true;
	if (indices == nullptr || positions == nullptr || vertex_count == 0) {
		SetError(error, "the mesh has no vertices or indices");
		return false;
	}
	if (!IndicesInRange(indices, index_count, vertex_count)) {
		SetError(error, "an index is outside the vertex count");
		return false;
	}
	const size_t bound = meshopt_buildMeshletsBound(index_count, max_vertices, min_triangles);
	if (bound == 0) {
		SetError(error, "the meshlet buffer size could not be found");
		return false;
	}
	std::vector<meshopt_Meshlet> groups(bound);
	std::vector<uint32_t> group_vertices(index_count);
	std::vector<uint8_t> group_triangles(index_count);
	const size_t count = meshopt_buildMeshletsFlex(
		groups.data(), group_vertices.data(), group_triangles.data(),
		indices, index_count, positions, vertex_count, positions_stride,
		max_vertices, min_triangles, max_triangles, cone_weight, split_factor);
	if (count > bound) {
		SetError(error, "the clusterizer returned more meshlets than its bound");
		return false;
	}
	if (count == 0) return true;
	groups.resize(count);
	for (size_t k = 0; k < count; k++) {
		const meshopt_Meshlet& group = groups[k];
		if (static_cast<size_t>(group.vertex_offset) + group.vertex_count > group_vertices.size() ||
			static_cast<size_t>(group.triangle_offset) +
					static_cast<size_t>(group.triangle_count) * 3 > group_triangles.size()) {
			SetError(error, "the clusterizer returned out-of-range meshlet data");
			return false;
		}
		meshopt_optimizeMeshlet(
			group_vertices.data() + group.vertex_offset,
			group_triangles.data() + group.triangle_offset,
			group.triangle_count, group.vertex_count);
	}
	const meshopt_Meshlet& last = groups.back();
	const size_t used_vertices = static_cast<size_t>(last.vertex_offset) + last.vertex_count;
	const size_t used_triangles =
		static_cast<size_t>(last.triangle_offset) + static_cast<size_t>(last.triangle_count) * 3;
	if (used_vertices > group_vertices.size() || used_triangles > group_triangles.size()) {
		SetError(error, "the clusterizer returned out-of-range meshlet data");
		return false;
	}
	meshlets->resize(count * 4);
	for (size_t k = 0; k < count; k++) {
		const meshopt_Meshlet& group = groups[k];
		(*meshlets)[k * 4] = group.vertex_offset;
		(*meshlets)[k * 4 + 1] = group.triangle_offset;
		(*meshlets)[k * 4 + 2] = group.vertex_count;
		(*meshlets)[k * 4 + 3] = group.triangle_count;
	}
	vertices->assign(group_vertices.begin(), group_vertices.begin() + used_vertices);
	triangles->assign(group_triangles.begin(), group_triangles.begin() + used_triangles);
	return true;
}

} // namespace null3d::host
