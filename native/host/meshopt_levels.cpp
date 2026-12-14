#include "meshopt_levels.h"

#include "meshoptimizer.h"

#include <limits>
#include <utility>
#include <vector>

namespace null3d::host {

namespace {

void SetError(std::string* error, const char* message) {
	if (error != nullptr) *error = message;
}

bool Overflows(size_t a, size_t b) {
	return b != 0 && a > std::numeric_limits<size_t>::max() / b;
}

bool StrideBytes(size_t floats, size_t* bytes) {
	if (Overflows(floats, sizeof(float))) return false;
	*bytes = floats * sizeof(float);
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
	if (index_count == 0) return true;
	if (indices == nullptr || vertex_count == 0 || positions == nullptr) {
		SetError(error, "the mesh has no vertices or indices");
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
	size_t positions_stride = 0;
	size_t attributes_stride = 0;
	if (!StrideBytes(positions_stride_floats, &positions_stride)) {
		SetError(error, "the position stride is too large");
		return false;
	}
	if (!StrideBytes(attributes_stride_floats, &attributes_stride)) {
		SetError(error, "the attribute stride is too large");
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
	if (index_count == 0) return true;
	if (indices == nullptr) {
		SetError(error, "the indices are missing");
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
	if (index_count == 0) return true;
	if (indices == nullptr || positions == nullptr || vertex_count == 0) {
		SetError(error, "the mesh has no vertices or indices");
		return false;
	}
	if (max_vertices == 0 || max_vertices > 256 || min_triangles == 0 ||
		min_triangles > max_triangles || max_triangles > 512) {
		SetError(error, "the meshlet sizes are out of range");
		return false;
	}
	size_t positions_stride = 0;
	if (!StrideBytes(positions_stride_floats, &positions_stride)) {
		SetError(error, "the position stride is too large");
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
	if (count == 0) {
		SetError(error, "the clusterizer returned no meshlets");
		return false;
	}
	groups.resize(count);
	for (size_t k = 0; k < count; k++) {
		const meshopt_Meshlet& group = groups[k];
		meshopt_optimizeMeshlet(
			group_vertices.data() + group.vertex_offset,
			group_triangles.data() + group.triangle_offset,
			group.triangle_count, group.vertex_count);
	}
	const meshopt_Meshlet& last = groups.back();
	const size_t used_vertices = static_cast<size_t>(last.vertex_offset) + last.vertex_count;
	const size_t used_triangles =
		static_cast<size_t>(last.triangle_offset) + static_cast<size_t>(last.triangle_count) * 3;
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
