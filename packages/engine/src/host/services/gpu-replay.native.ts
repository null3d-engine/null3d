// The WebGPU scene backend factory, native side. It uses the native replay session when the host
// advertises the replay hook at its supported ABI and the switches have not kept the TypeScript
// backend, and otherwise falls back to the web backend for parity runs and rollback.

import type { DeviceShaders } from '../../generated/shaders';
import { WebGPUBackend } from '../../gpu/webgpu/backend';
import { NativeWebGPUBackend } from '../../gpu/webgpu/native-backend';
import type { ImageTable } from '../../shared/images';
import type { LeftOutPart } from '../../shared/left-out';
import { requireNativeHostHooks } from '../native-hooks';
import type { NativeGpuReplayHooks } from '../types';

/** The replay ABI that this adapter speaks. */
const REPLAY_ABI = 1;

export function useNativeReplay(
	replay: NativeGpuReplayHooks | undefined,
	flag: unknown,
	href: string,
): boolean {
	if (!replay || replay.abi !== REPLAY_ABI) return false;
	if (flag === 'ts' || flag === false) return false;
	if (flag === 'native' || flag === true) return true;
	if (!href.includes('?')) return true;
	return !/(?:^|&)gpu-replay=ts(?:&|$)/.test(href.slice(href.indexOf('?') + 1));
}

export function createWebGpuBackend(
	device: GPUDevice,
	context: GPUCanvasContext | undefined,
	canvasFormat: GPUTextureFormat,
	shaders: DeviceShaders,
	images: ImageTable | undefined,
	leaveOut: readonly LeftOutPart[] | undefined,
	control: ArrayBufferLike,
): WebGPUBackend {
	const hooks = requireNativeHostHooks();
	const replay = hooks.gpuReplay;
	const flag = (globalThis as { __null3dGpuReplay?: unknown }).__null3dGpuReplay;
	if (replay && useNativeReplay(replay, flag, hooks.deviceFacts().locationHref))
		return new NativeWebGPUBackend(
			device,
			context,
			canvasFormat,
			shaders,
			images,
			leaveOut,
			control,
			replay,
		);
	return new WebGPUBackend(device, context, canvasFormat, shaders, undefined, images, leaveOut);
}
