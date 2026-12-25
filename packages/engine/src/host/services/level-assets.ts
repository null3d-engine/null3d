// The addresses of the mesh level builders. Each keeps the literal form that bundlers read, so the builds
// ship the file beside the engine's code.

/** meshoptimizer's simplifier. */
export const meshoptSimplifierUrl = new URL(
	'../../../vendor/meshopt/meshopt_simplifier.wasm',
	import.meta.url,
);

/** meshoptimizer's vertex cache encoder. */
export const meshoptEncoderUrl = new URL(
	'../../../vendor/meshopt/meshopt_encoder.wasm',
	import.meta.url,
);

/** meshoptimizer's clusterizer. */
export const meshoptClusterizerUrl = new URL(
	'../../../vendor/meshopt/meshopt_clusterizer.wasm',
	import.meta.url,
);
