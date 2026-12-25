import { afterEach, describe, expect, test } from 'bun:test';
import {
	GPUBufferUsage as nativeBufferUsage,
	isOutOfMemoryError as nativeOutOfMemory,
	preferredCanvasFormat as nativePreferredCanvasFormat,
	setPresentAfterWork as nativeSetPresentAfterWork,
	webgpu as nativeWebgpu,
} from './gpu.native.ts';
import {
	GPUBufferUsage,
	GPUMapMode,
	GPUShaderStage,
	GPUTextureUsage,
	isOutOfMemoryError,
	preferredCanvasFormat,
	setPresentAfterWork,
	webgpu,
} from './gpu.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const NAMES = [
	'GPUBufferUsage',
	'GPUTextureUsage',
	'GPUShaderStage',
	'GPUMapMode',
	'GPUOutOfMemoryError',
	'navigator',
	'__null3dHost',
] as const;
const SAVED = new Map<string, PropertyDescriptor | undefined>();

afterEach(() => {
	for (const name of NAMES) {
		const previous = SAVED.get(name);
		if (previous === undefined) Reflect.deleteProperty(GLOBALS, name);
		else Object.defineProperty(GLOBALS, name, previous);
	}
	SAVED.clear();
});

function define(name: (typeof NAMES)[number], value: unknown): void {
	if (!SAVED.has(name)) SAVED.set(name, Object.getOwnPropertyDescriptor(GLOBALS, name));
	Object.defineProperty(GLOBALS, name, { value, writable: true, configurable: true });
}

describe('the WebGPU host service', () => {
	test('reads constants, the GPU entry point and out-of-memory errors on the web side', () => {
		const usage = { MAP_READ: 1, COPY_DST: 8 };
		const texture = { COPY_SRC: 1, RENDER_ATTACHMENT: 16 };
		const stage = { VERTEX: 1, COMPUTE: 4 };
		const map = { READ: 1 };
		const gpu = { requestAdapter() {}, getPreferredCanvasFormat: () => 'bgra8unorm' };
		class FakeOutOfMemoryError {}
		define('GPUBufferUsage', usage);
		define('GPUTextureUsage', texture);
		define('GPUShaderStage', stage);
		define('GPUMapMode', map);
		define('navigator', { gpu });
		define('GPUOutOfMemoryError', FakeOutOfMemoryError);
		expect(GPUBufferUsage.COPY_DST).toBe(8);
		expect(GPUTextureUsage.RENDER_ATTACHMENT).toBe(16);
		expect(GPUShaderStage.COMPUTE).toBe(4);
		expect(GPUMapMode.READ).toBe(1);
		expect(webgpu()).toBe(gpu as unknown as GPU);
		expect(preferredCanvasFormat()).toBe('bgra8unorm' as GPUTextureFormat);
		expect(isOutOfMemoryError(new FakeOutOfMemoryError())).toBe(true);
		expect(isOutOfMemoryError(new Error('other'))).toBe(false);
		delete GLOBALS.GPUOutOfMemoryError;
		expect(isOutOfMemoryError(new FakeOutOfMemoryError())).toBe(false);
		define('navigator', {});
		expect(webgpu()).toBeUndefined();
		expect(() => preferredCanvasFormat()).toThrow(/no WebGPU/);
	});

	test('uses the Dawn hook GPU and installed constants on the native side', () => {
		const usage = { MAP_READ: 1, COPY_DST: 8 };
		const gpu = { requestAdapter() {}, getPreferredCanvasFormat: () => 'rgba8unorm' };
		define('GPUBufferUsage', usage);
		define('__null3dHost', { gpu });
		define('navigator', { gpu: { requestAdapter: () => null } });
		expect(nativeBufferUsage.COPY_DST).toBe(8);
		expect(nativeWebgpu()).toBe(gpu as unknown as GPU);
		expect(nativePreferredCanvasFormat()).toBe('rgba8unorm' as GPUTextureFormat);
		define('__null3dHost', {});
		expect(nativeWebgpu()).toBe((GLOBALS.navigator as { gpu: GPU }).gpu);
		const seen: boolean[] = [];
		define('__null3dHost', {
			gpu: { setPresentAfterWork: (enabled: boolean) => seen.push(enabled) },
		});
		nativeSetPresentAfterWork(true);
		nativeSetPresentAfterWork(false);
		expect(seen).toEqual([true, false]);
		define('__null3dHost', {});
		expect(() => nativeSetPresentAfterWork(true)).not.toThrow();
		expect(() => setPresentAfterWork(true)).not.toThrow();
		const FakeOutOfMemoryError = class {};
		define('GPUOutOfMemoryError', FakeOutOfMemoryError);
		expect(nativeOutOfMemory(new FakeOutOfMemoryError())).toBe(true);
	});
});
