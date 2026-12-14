// The native level planner's meshopt calls: the simplifier, vertex cache order and clusterizer
// hooks replace meshoptimizer's WebAssembly modules, with the same inputs and results.

import {
	GROUP_CONE_WEIGHT,
	GROUP_TRIANGLES,
	GROUP_VERTICES,
	meshletGroups,
} from '../../levels/pieces.js';
import type { Meshopt, SimplifierFlag } from '../../levels/planner.js';
import { requireNativeHostHooks } from '../host/native-hooks';
import { requireDecoderHook } from '../host/services/decoders.native';

/** The simplifier's option bits, by the names that the package's script takes. */
const FLAGS: Readonly<Record<SimplifierFlag, number>> = {
	LockBorder: 1,
	Sparse: 2,
	ErrorAbsolute: 4,
	Prune: 8,
	Regularize: 16,
	Permissive: 32,
};

/** The planner's calls of meshoptimizer, backed by the native host hooks. */
export interface LevelMeshopt extends Meshopt {
	clusterOrder(
		indices: Uint32Array,
		positions: Float32Array,
	): { indices: Uint32Array; counts: Uint32Array };
	heapBytes(): number;
}

/** The planner's calls of meshoptimizer, from the native hooks. */
export async function levelMeshopt(
	_simplifierModule?: unknown,
	_encoderModule?: unknown,
	_clusterizerModule?: unknown,
): Promise<LevelMeshopt> {
	const simplify = requireDecoderHook('meshoptSimplify');
	const cacheOrder = requireDecoderHook('meshoptCacheOrder');
	const buildMeshlets = requireDecoderHook('meshoptBuildMeshlets');
	const heapBytes = requireNativeHostHooks().heapBytes;
	return {
		heapBytes: () => (typeof heapBytes === 'function' ? heapBytes() : 0),
		simplifyWithAttributes(
			indices,
			positions,
			positionsStride,
			attributes,
			attributesStride,
			weights,
			lock,
			target,
			error,
			flags,
		) {
			let options = 0;
			for (const flag of flags) options |= FLAGS[flag];
			const result = simplify(
				indices,
				positions,
				positionsStride,
				attributes,
				attributesStride,
				new Float32Array(weights),
				lock,
				target,
				error,
				options,
			);
			return [new Uint32Array(result.indices), result.error];
		},
		cacheOrder(indices) {
			return new Uint32Array(cacheOrder(indices));
		},
		clusterOrder(indices, positions) {
			const result = buildMeshlets(
				indices,
				positions,
				3,
				GROUP_VERTICES,
				GROUP_TRIANGLES,
				GROUP_TRIANGLES,
				GROUP_CONE_WEIGHT,
				0,
			);
			const meshlets = new Uint32Array(result.meshlets);
			const vertices = new Uint32Array(result.vertices);
			const triangles = new Uint8Array(result.triangles);
			return meshletGroups(meshlets, vertices, triangles, meshlets.length / 4);
		},
	};
}
