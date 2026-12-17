// The WebGPU host service, native side. The shared constants and error check read the objects that
// the native host installs on the global object; the GPU entry point prefers the Dawn hook object.

import { nativeHostHooks } from '../native-hooks.ts';

export {
	GPUBufferUsage,
	GPUMapMode,
	GPUShaderStage,
	GPUTextureUsage,
	isOutOfMemoryError,
} from './gpu.ts';

interface NativeGpuHooks {
	readonly gpu?: GPU & { setPresentAfterWork?(enabled: boolean): void };
}

interface NavigatorWithGpu {
	readonly navigator?: { readonly gpu?: GPU };
}

/** The native host's WebGPU entry point, from the Dawn hooks or the installed navigator. */
export function webgpu(): GPU | undefined {
	const hooks = nativeHostHooks() as NativeGpuHooks | undefined;
	if (hooks?.gpu !== undefined) return hooks.gpu;
	return (globalThis as unknown as NavigatorWithGpu).navigator?.gpu;
}

/**
 * Makes the next canvas presents wait for the device's submitted work, for hold-mode captures
 * whose single software frame takes longer to render than the deferred present takes to run.
 */
export function setPresentAfterWork(enabled: boolean): void {
	const hooks = nativeHostHooks() as NativeGpuHooks | undefined;
	const gpu = hooks?.gpu;
	if (gpu && typeof gpu.setPresentAfterWork === 'function') gpu.setPresentAfterWork(enabled);
}

/** The native host's preferred canvas texture format, or an error without WebGPU. */
export function preferredCanvasFormat(): GPUTextureFormat {
	const gpu = webgpu();
	if (!gpu) throw new Error('null3D: no WebGPU.');
	return gpu.getPreferredCanvasFormat();
}
