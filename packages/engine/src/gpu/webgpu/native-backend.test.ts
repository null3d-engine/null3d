import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { SHADING_CUSTOM_FIRST } from '../../generated/core';
import * as G from '../../generated/gpu';
import type { DeviceShaders } from '../../generated/shaders';
import { HostImageBitmap } from '../../host/helpers';
import type {
	NativeGpuReplayCallbacks,
	NativeGpuReplayHooks,
	NativeGpuReplaySession,
	NativeGpuReplayStats,
} from '../../host/types';
import { ImageTable } from '../../shared/images';
import { NativeWebGPUBackend } from './native-backend';

const scope = globalThis as Record<string, unknown>;
const GLOBALS = {
	GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
	GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8 },
	GPUTextureUsage: { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 },
	GPUMapMode: { READ: 1, WRITE: 2 },
};
beforeAll(() => Object.assign(scope, GLOBALS));
afterAll(() => {
	for (const name of Object.keys(GLOBALS)) delete scope[name];
});

const SHADER = {
	main: {
		permutation: 0,
		wgsl: {
			source: 'a shader',
			pipelines: new Proxy({}, { get: () => ({ vertex: 'vs', fragment: 'fs' }) }),
		},
		glsl: null,
	},
};
const SHADERS = new Proxy({}, { get: () => SHADER }) as unknown as DeviceShaders;

const EMPTY_STATS: NativeGpuReplayStats = {
	uploadBytes: 0,
	drawCalls: 0,
	dispatches: 0,
	pipelines: 0,
	objects: 0,
	skippedDraws: 0,
	triangles: 0,
	instances: 0,
	submits: 0,
	bufferBytes: 0,
	textureBytes: 0,
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

interface FakeTexture {
	width: number;
	height: number;
	format: string;
	dimension: string;
	mipLevelCount: number;
	sampleCount: number;
	usage: number;
	destroyed: boolean;
	createView(descriptor?: unknown): { of: FakeTexture; descriptor?: unknown };
	destroy(): void;
}

function fakeTexture(width = 16, height = 16, format = 'rgba8unorm', mips = 1): FakeTexture {
	const texture: FakeTexture = {
		width,
		height,
		format,
		dimension: '2d',
		mipLevelCount: mips,
		sampleCount: 1,
		usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
		destroyed: false,
		createView(descriptor?: unknown) {
			return { of: texture, descriptor };
		},
		destroy() {
			texture.destroyed = true;
		},
	};
	return texture;
}

function fakeDevice() {
	const pipeline = { getBindGroupLayout: () => ({}) };
	const pass = {
		setPipeline() {},
		setBindGroup() {},
		draw() {},
		end() {},
	};
	const device = {
		lost: new Promise<{ reason: string; message: string }>(() => {}),
		limits: {
			maxBufferSize: 268435456,
			maxStorageBufferBindingSize: 134217728,
			maxTextureDimension2D: 8192,
			maxTextureArrayLayers: 256,
		},
		createBindGroupLayout: () => ({}),
		createPipelineLayout: () => ({}),
		createShaderModule: () => ({}),
		createSampler: () => ({}),
		createBindGroup: () => ({}),
		createComputePipeline: () => pipeline,
		createComputePipelineAsync: () => Promise.resolve(pipeline),
		createRenderPipeline: () => pipeline,
		createRenderPipelineAsync: () => Promise.resolve(pipeline),
		createTexture(descriptor: GPUTextureDescriptor) {
			const [width, height] = descriptor.size as number[];
			return fakeTexture(width, height, descriptor.format, descriptor.mipLevelCount);
		},
		createBuffer(descriptor: GPUBufferDescriptor) {
			return {
				size: descriptor.size,
				usage: descriptor.usage,
				destroyed: false,
				destroy() {},
				mapAsync: () => Promise.resolve(),
				getMappedRange: () => new ArrayBuffer(descriptor.size),
				unmap() {},
			};
		},
		createCommandEncoder: () => ({
			beginRenderPass: () => pass,
			beginComputePass: () => pass,
			finish: () => ({}),
		}),
		queue: {
			submit() {},
			writeBuffer() {},
			writeTexture() {},
			copyExternalImageToTexture() {},
			onSubmittedWorkDone: () => Promise.resolve(),
		},
	};
	return device as unknown as GPUDevice;
}

class FakeSession implements NativeGpuReplaySession {
	callbacks: NativeGpuReplayCallbacks = {};
	layouts = new Map<number, GPUBindGroupLayout>();
	renderPipelines = new Map<number, GPURenderPipeline | null>();
	computePipelines = new Map<number, GPUComputePipeline | null>();
	images = new Map<number, { width: number; height: number; format: number; bytes: number }>();
	textureLookups = new Map<number, number>();
	textures = new Map<number, GPUTexture>();
	buffers = new Map<number, GPUBuffer>();
	executeCalls: {
		words: Uint32Array;
		start: number;
		end: number;
		memory: ArrayBufferLike;
		control: ArrayBufferLike;
		draws: boolean;
		capture: boolean;
	}[] = [];
	captureTarget: GPUTexture | null = null;
	captureSet = 0;
	captureCleared = 0;
	statsValue: NativeGpuReplayStats = { ...EMPTY_STATS };
	resets = 0;
	destroyed = false;
	readonly encoderValue = {
		beginRenderPass: () => ({
			setPipeline() {},
			setBindGroup() {},
			setScissorRect() {},
			draw() {},
			end() {},
		}),
	};

	registerLayout(id: number, layout: GPUBindGroupLayout): void {
		this.layouts.set(id, layout);
	}
	clearLayout(id: number): void {
		this.layouts.delete(id);
	}
	setRenderPipeline(id: number, pipeline: GPURenderPipeline | null, _lines: boolean): void {
		this.renderPipelines.set(id, pipeline);
	}
	clearRenderPipeline(id: number): void {
		this.renderPipelines.delete(id);
	}
	setComputePipeline(id: number, pipeline: GPUComputePipeline | null): void {
		this.computePipelines.set(id, pipeline);
	}
	clearComputePipeline(id: number): void {
		this.computePipelines.delete(id);
	}
	setImage(id: number, width: number, height: number, format: number, pixels: ArrayBufferView) {
		this.images.set(id, { width, height, format, bytes: pixels.byteLength });
	}
	setCallbacks(callbacks: NativeGpuReplayCallbacks): void {
		this.callbacks = callbacks;
	}
	texture(id: number): GPUTexture | null {
		this.textureLookups.set(id, (this.textureLookups.get(id) ?? 0) + 1);
		return this.textures.get(id) ?? null;
	}
	buffer(id: number): GPUBuffer | null {
		return this.buffers.get(id) ?? null;
	}
	encoder(): GPUCommandEncoder {
		return this.encoderValue as unknown as GPUCommandEncoder;
	}
	setCaptureTarget(texture: GPUTexture | null): void {
		this.captureTarget = texture;
		this.captureSet++;
	}
	clearCaptureTarget(): void {
		this.captureTarget = null;
		this.captureCleared++;
	}
	execute(
		words: Uint32Array,
		start: number,
		end: number,
		memory: ArrayBufferLike,
		control: ArrayBufferLike,
		draws: boolean,
		capture: boolean,
	): void {
		this.executeCalls.push({ words, start, end, memory, control, draws, capture });
	}
	stats(): NativeGpuReplayStats {
		return this.statsValue;
	}
	resetStats(): void {
		this.resets++;
		this.statsValue = { ...this.statsValue };
	}
	startTimer(): void {}
	beginTimerFrame(_frame: number): boolean {
		return false;
	}
	timerReady(): boolean {
		return false;
	}
	timerReadyCount(): number {
		return 0;
	}
	timerResult(): null {
		return null;
	}
	consumeTimer(): void {}
	destroy(): void {
		this.destroyed = true;
	}
}

function createBackend(session: FakeSession, device = fakeDevice(), images?: ImageTable) {
	const hooks: NativeGpuReplayHooks = {
		abi: 1,
		create: () => session,
	};
	const control = new ArrayBuffer(4000);
	const backend = new NativeWebGPUBackend(
		device,
		undefined,
		'rgba8unorm',
		SHADERS,
		images,
		control,
		hooks,
	);
	return { backend, control };
}

describe('NativeWebGPUBackend', () => {
	afterEach(() => {
		Reflect.deleteProperty(scope, '__null3dGpuReplay');
	});

	it('replays through the session, publishes its counters and resets its statistics', () => {
		const session = new FakeSession();
		const { backend, control } = createBackend(session);
		const words = Uint32Array.from([(2 << 8) | G.OP_SUBMIT, 0, 0]);
		const memory = new ArrayBuffer(64);
		session.statsValue = {
			...EMPTY_STATS,
			uploadBytes: 128,
			drawCalls: 3,
			dispatches: 1,
			objects: 7,
			skippedDraws: 1,
			triangles: 12,
			instances: 4,
			bufferBytes: 1024,
			textureBytes: 2048,
		};
		backend.counts.pipelines = 5;
		backend.replay(words, new Float32Array(words.buffer), 1, 3, memory, false);
		expect(session.executeCalls).toHaveLength(1);
		expect(session.executeCalls[0]).toMatchObject({
			words,
			start: 1,
			end: 3,
			memory,
			control,
			draws: false,
			capture: false,
		});
		expect(backend.counts).toMatchObject({
			uploadBytes: 128,
			drawCalls: 3,
			dispatches: 1,
			objects: 7,
			skippedDraws: 1,
			triangles: 12,
			instances: 4,
			pipelines: 5,
		});
		expect(backend.gpuMemory.bytes[0]).toBe(2048);
		expect(backend.gpuMemory.bytes[1]).toBe(1024);
		backend.resetCounts();
		expect(session.resets).toBe(1);
		expect(backend.counts.drawCalls).toBe(0);
		expect(backend.counts.pipelines).toBe(0);
	});

	it('sets the capture target for a capture replay and clears it afterwards', () => {
		const session = new FakeSession();
		const { backend } = createBackend(session);
		const texture = fakeTexture();
		backend.canvasTarget = texture as unknown as GPUTexture;
		const words = Uint32Array.from([(2 << 8) | G.OP_SUBMIT, 0, 0]);
		backend.replay(words, new Float32Array(words.buffer), 0, words.length, new ArrayBuffer(0));
		expect(session.captureSet).toBe(1);
		expect(session.captureCleared).toBe(1);
		expect(session.captureTarget).toBeNull();
		expect(session.executeCalls[0]?.capture).toBe(true);
		backend.endCapture();
		expect(backend.canvasTarget).toBeUndefined();
	});

	it('registers layouts when the session resolves them', () => {
		const session = new FakeSession();
		const { backend } = createBackend(session);
		backend.defineLayout(900, 'custom layout', []);
		expect(session.callbacks.layoutResolver?.(900)).toBe(true);
		expect(session.layouts.get(900)).toBeDefined();
		const missing = session.callbacks.layoutResolver?.(901);
		expect(typeof missing).toBe('string');
		expect(missing as string).toContain('unknown bind group layout');
	});

	it('registers decoded image pixels and releases images with the table', () => {
		const session = new FakeSession();
		const images = new ImageTable();
		const { backend } = createBackend(session, fakeDevice(), images);
		const data = new Uint8ClampedArray(2 * 2 * 4).fill(7);
		backend.setImage(3, new HostImageBitmap(2, 2, data, 'bgra8') as unknown as ImageBitmap);
		expect(session.callbacks.imageResolver?.(3)).toBe(true);
		expect(session.images.get(3)).toEqual({ width: 2, height: 2, format: 3, bytes: 16 });
		session.callbacks.imageRelease?.(3);
		expect(images.get(3)).toBeUndefined();
		const missing = session.callbacks.imageResolver?.(4);
		expect(typeof missing).toBe('string');
		expect(missing as string).toBe('draw list names image 4, which does not exist');
	});

	it('builds pipelines that the session creates and mirrors their slots', async () => {
		const session = new FakeSession();
		const images = new ImageTable();
		images.setShader(SHADING_CUSTOM_FIRST, {
			kind: 'compute',
			variants: {
				compute: {
					permutation: 0,
					wgsl: { source: '@compute @workgroup_size(1) fn main() {}', pipelines: {} },
					glsl: null,
				},
			},
			locations: [],
			textures: 0,
		});
		const { backend } = createBackend(session, fakeDevice(), images);
		session.callbacks.pipeline?.(G.OP_CREATE_COMPUTE_PIPELINE, [
			1,
			SHADING_CUSTOM_FIRST,
			G.FORMAT_RGBA16_FLOAT,
		]);
		expect(session.computePipelines.get(1)).toBeDefined();
		expect(Array.from(backend.takeListing()?.list ?? [])).toEqual([
			G.OP_CREATE_COMPUTE_PIPELINE,
			SHADING_CUSTOM_FIRST,
			G.FORMAT_RGBA16_FLOAT,
		]);
		session.callbacks.pipeline?.(G.OP_DESTROY_PIPELINE, [1]);
		expect(session.computePipelines.has(1)).toBe(false);
		await settle();
	});

	it('passes the native canvas context beneath the page wrapper to the session', () => {
		const session = new FakeSession();
		const contexts: unknown[] = [];
		const hooks: NativeGpuReplayHooks = {
			abi: 1,
			create: (_device, context) => {
				contexts.push(context);
				return session;
			},
		};
		const raw = { configure() {}, unconfigure() {} };
		const context = { nativeContext: raw } as unknown as GPUCanvasContext;
		new NativeWebGPUBackend(
			fakeDevice(),
			context,
			'rgba8unorm',
			SHADERS,
			undefined,
			new ArrayBuffer(8),
			hooks,
		);
		expect(contexts[0]).toBe(raw);
		new NativeWebGPUBackend(
			fakeDevice(),
			undefined,
			'rgba8unorm',
			SHADERS,
			undefined,
			new ArrayBuffer(8),
			hooks,
		);
		expect(contexts[1]).toBeNull();
	});

	it('keeps one wrapper object per texture id for generators and forgets it on release', () => {
		const session = new FakeSession();
		const texture = fakeTexture(16, 16, 'rgba8unorm', 3);
		session.textures.set(1, texture as unknown as GPUTexture);
		createBackend(session);
		const encoder = session.encoderValue as unknown as {
			beginRenderPass: () => unknown;
		};
		const original = encoder.beginRenderPass;
		let passes = 0;
		encoder.beginRenderPass = () => {
			passes++;
			return original();
		};
		session.callbacks.generator?.(G.OP_GENERATE_MIPMAPS, [1, 0]);
		expect(passes).toBe(2);
		session.callbacks.generator?.(60, [1]);
		session.callbacks.generator?.(G.OP_GENERATE_MIPMAPS, [1, 0]);
		expect(passes).toBe(4);
		session.callbacks.generator?.(60, [1]);
		encoder.beginRenderPass = original;
	});
});
