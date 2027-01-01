// The limits that an iPad Pro 11-inch 2018 (A12X, iPadOS 26.7, Safari) reports, as the engine reads
// them. Tests use them as the smallest device that a WebGPU scene must fit: a scene that stays
// inside them runs on that iPad, and one that passes a desktop's limits can still fail there. The
// four per-stage vertex and fragment storage limits are absent from this adapter, as WebKit 26.7
// reports them.

import type { DeviceReport } from './limits';

/** Every limit the A12X iPad reports, and the four that it does not. */
export const A12X_LIMITS: Record<string, number | null> = {
	maxBindGroups: 4,
	maxBindGroupsPlusVertexBuffers: 24,
	maxBindingsPerBindGroup: 1000,
	maxBufferSize: 268435456,
	maxColorAttachmentBytesPerSample: 32,
	maxColorAttachments: 8,
	maxComputeInvocationsPerWorkgroup: 256,
	maxComputeWorkgroupSizeX: 256,
	maxComputeWorkgroupSizeY: 256,
	maxComputeWorkgroupSizeZ: 64,
	maxComputeWorkgroupStorageSize: 16384,
	maxComputeWorkgroupsPerDimension: 65535,
	maxDynamicStorageBuffersPerPipelineLayout: 4,
	maxDynamicUniformBuffersPerPipelineLayout: 8,
	maxInterStageShaderComponents: 64,
	maxInterStageShaderVariables: 16,
	maxSampledTexturesPerShaderStage: 16,
	maxSamplersPerShaderStage: 16,
	maxStorageBufferBindingSize: 715827880,
	maxStorageBuffersPerShaderStage: 8,
	maxStorageBuffersInFragmentStage: null,
	maxStorageBuffersInVertexStage: null,
	maxStorageTexturesPerShaderStage: 4,
	maxStorageTexturesInFragmentStage: null,
	maxStorageTexturesInVertexStage: null,
	maxTextureArrayLayers: 256,
	maxTextureDimension1D: 8192,
	maxTextureDimension2D: 8192,
	maxTextureDimension3D: 2048,
	maxUniformBufferBindingSize: 715827880,
	maxUniformBuffersPerShaderStage: 12,
	maxVertexAttributes: 16,
	maxVertexBufferArrayStride: 2048,
	maxVertexBuffers: 8,
	minStorageBufferOffsetAlignment: 256,
	minUniformBufferOffsetAlignment: 256,
};

/** The engine's report from that adapter, without transient attachments. */
export function a12xReport(): DeviceReport {
	return {
		webgpu: {
			limits: A12X_LIMITS,
			features: [
				'core-features-and-limits',
				'rg11b10ufloat-renderable',
				'shader-f16',
				'texture-compression-astc',
				'texture-compression-etc2',
				'timestamp-query',
			],
			transientAttachments: false,
			directDraws: true,
			drawPath: 'probe-faster',
			// This fixture stands for the adapter's limits alone; the conversion is not measured.
			sceneColorRounding: null,
			extendedCanvas: false,
		},
		webgl2: {
			extensions: {},
			maxTextureSize: null,
			maxRenderbufferSize: null,
			maxViewportDims: null,
			sharedMemoryUploads: null,
			floatRenderTargets: null,
		},
	};
}
