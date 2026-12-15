#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

// The meshoptimizer calls that the runtime level planner makes from JavaScript, in native code:
// simplification with attributes, vertex cache ordering, and meshlet grouping. They hold no platform
// call and take the same inputs as the WebAssembly modules that packages/engine/vendor holds.
namespace null3d::host {

/**
 * Simplifies `indices` over `positions` and `attributes` with meshoptimizer's
 * meshopt_simplifyWithAttributes. Strides are in floats; `lock` may be null. `output` receives the
 * new indices and `result_error`, when given, the largest error of the result.
 */
bool SimplifyWithAttributes(
	const uint32_t* indices, size_t index_count,
	const float* positions, size_t vertex_count, size_t positions_stride_floats,
	const float* attributes, size_t attributes_stride_floats,
	const float* weights, size_t weight_count,
	const uint8_t* lock,
	size_t target_index_count, float target_error, uint32_t options,
	std::vector<uint32_t>* output, float* result_error, std::string* error);

/** Reorders `indices` for the vertex cache with meshoptimizer's meshopt_optimizeVertexCache. */
bool OptimizeVertexCache(
	const uint32_t* indices, size_t index_count, size_t vertex_count,
	std::vector<uint32_t>* output, std::string* error);

/**
 * Builds meshlets with meshoptimizer's meshopt_buildMeshletsFlex, then optimizes each meshlet with
 * meshopt_optimizeMeshlet. `meshlets` holds four numbers per group: its vertex offset, triangle
 * offset, vertex count and triangle count. `vertices` and `triangles` hold each group's optimized
 * data trimmed to the last group's end, as the engine's level planner reads them.
 */
bool BuildMeshletsFlex(
	const uint32_t* indices, size_t index_count,
	const float* positions, size_t vertex_count, size_t positions_stride_floats,
	size_t max_vertices, size_t min_triangles, size_t max_triangles,
	float cone_weight, float split_factor,
	std::vector<uint32_t>* meshlets,
	std::vector<uint32_t>* vertices,
	std::vector<uint8_t>* triangles,
	std::string* error);

} // namespace null3d::host
