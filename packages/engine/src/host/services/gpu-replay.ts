// The WebGPU scene backend factory, web side. The browser replays draw lists in TypeScript through
// the web backend; the native build replaces this module with one that selects the native replay.

import type { DeviceShaders } from '../../generated/shaders';
import { WebGPUBackend } from '../../gpu/webgpu/backend';
import type { ImageTable } from '../../shared/images';
import type { LeftOutPart } from '../../shared/left-out';

export function createWebGpuBackend(
	device: GPUDevice,
	context: GPUCanvasContext | undefined,
	canvasFormat: GPUTextureFormat,
	shaders: DeviceShaders,
	images: ImageTable | undefined,
	leaveOut: readonly LeftOutPart[] | undefined,
	_control: ArrayBufferLike,
): WebGPUBackend {
	return new WebGPUBackend(device, context, canvasFormat, shaders, undefined, images, leaveOut);
}
