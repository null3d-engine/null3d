// The WebGPU host service, web side. The GPU entry point, usage constants and out-of-memory error
// check reach the browser's WebGPU API at call time, so device checks and tests see the current
// objects.

interface GpuBufferUsageConstants {
	readonly MAP_READ: number;
	readonly MAP_WRITE: number;
	readonly COPY_SRC: number;
	readonly COPY_DST: number;
	readonly INDEX: number;
	readonly VERTEX: number;
	readonly UNIFORM: number;
	readonly STORAGE: number;
	readonly INDIRECT: number;
	readonly QUERY_RESOLVE: number;
}

interface GpuTextureUsageConstants {
	readonly COPY_SRC: number;
	readonly COPY_DST: number;
	readonly TEXTURE_BINDING: number;
	readonly STORAGE_BINDING: number;
	readonly RENDER_ATTACHMENT: number;
	readonly TRANSIENT_ATTACHMENT: number;
}

interface GpuShaderStageConstants {
	readonly VERTEX: number;
	readonly FRAGMENT: number;
	readonly COMPUTE: number;
}

interface GpuMapModeConstants {
	readonly READ: number;
	readonly WRITE: number;
}

interface GpuGlobals {
	readonly GPUBufferUsage?: GpuBufferUsageConstants;
	readonly GPUTextureUsage?: GpuTextureUsageConstants;
	readonly GPUShaderStage?: GpuShaderStageConstants;
	readonly GPUMapMode?: GpuMapModeConstants;
	readonly GPUOutOfMemoryError?: new (...args: never[]) => unknown;
	readonly navigator?: { readonly gpu?: GPU };
}

function constants<T extends object>(name: keyof GpuGlobals): T {
	return new Proxy({} as T, {
		get: (_target, property) =>
			((globalThis as unknown as GpuGlobals)[name] as Record<PropertyKey, unknown> | undefined)?.[
				property
			],
	});
}

/** WebGPU's buffer usage flags. */
export const GPUBufferUsage: GpuBufferUsageConstants = constants('GPUBufferUsage');
/** WebGPU's texture usage flags. */
export const GPUTextureUsage: GpuTextureUsageConstants = constants('GPUTextureUsage');
/** WebGPU's shader stage flags. */
export const GPUShaderStage: GpuShaderStageConstants = constants('GPUShaderStage');
/** WebGPU's map mode flags. */
export const GPUMapMode: GpuMapModeConstants = constants('GPUMapMode');

/** The browser's WebGPU entry point, when it has one. */
export function webgpu(): GPU | undefined {
	return (globalThis as unknown as GpuGlobals).navigator?.gpu;
}

/** A hold-mode present wait needs only the native host; the browser presents as it always has. */
export function setPresentAfterWork(_enabled: boolean): void {}

/** The browser's preferred canvas texture format, or an error when it has no WebGPU. */
export function preferredCanvasFormat(): GPUTextureFormat {
	const gpu = webgpu();
	if (!gpu) throw new Error('null3D: no WebGPU.');
	return gpu.getPreferredCanvasFormat();
}

/** True when `error` is WebGPU's out-of-memory error, where the browser has the class. */
export function isOutOfMemoryError(error: unknown): boolean {
	const ErrorClass = (globalThis as unknown as GpuGlobals).GPUOutOfMemoryError;
	return typeof ErrorClass === 'function' && error instanceof ErrorClass;
}
