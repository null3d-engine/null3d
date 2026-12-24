import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { SHADING_CUSTOM_FIRST } from '../../generated/core';
import * as G from '../../generated/gpu';
import type { DeviceShaders } from '../../generated/shaders';
import { HostImageBitmap } from '../../host/helpers';
import type {
	NativeGpuProbeDraw,
	NativeGpuReplayCallbacks,
	NativeGpuReplayHooks,
	NativeGpuReplaySession,
	NativeGpuReplayStats,
	NativeGpuReplayTimerResult,
	NativeGpuSkyMapResources,
} from '../../host/types';
import { ImageTable } from '../../shared/images';
import { createMetricsBuffer, MetricsReader, Role } from '../../shared/metrics';
import { setSampleEvery } from './gpu-timer';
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

/** The words that a create command of a render pipeline holds after its header. */
const RENDER_PIPELINE_OPERANDS = 10;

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
		features: { has: (name: string) => name === 'timestamp-query' },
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
	textureTokens = new Map<number, number>();
	clearedImages: number[] = [];
	generatorPipelines = new Map<string, GPURenderPipeline | null>();
	skyMaps = new Map<number, NativeGpuSkyMapResources>();
	probeDraws: readonly NativeGpuProbeDraw[] = [];
	setupCalls = 0;
	timerCancelled = 0;
	timerThrows = false;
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
	timerStarted = 0;
	timerFrames: number[] = [];
	timerResults: NativeGpuReplayTimerResult[] = [];
	timerConsumed = 0;
	timerAccept = true;
	throwOnExecute = false;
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
	setGeneratorPipeline(
		kind: number,
		format: GPUTextureFormat,
		pipeline: GPURenderPipeline | null,
	): void {
		this.generatorPipelines.set(`${kind}:${format}`, pipeline);
	}
	setSkyMap(targetId: number, resources: NativeGpuSkyMapResources): void {
		this.skyMaps.set(targetId, resources);
	}
	setProbeFilter(draws: readonly NativeGpuProbeDraw[]): void {
		this.probeDraws = draws;
	}
	generatorSetupCalls(): number {
		return this.setupCalls;
	}
	generatorHandles(): { skyMaps: number; mipChains: number; probeFilters: number } {
		return { skyMaps: this.skyMaps.size, mipChains: 0, probeFilters: this.probeDraws.length };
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
	clearImage(id: number): void {
		this.clearedImages.push(id);
	}
	setCallbacks(callbacks: NativeGpuReplayCallbacks): void {
		this.callbacks = callbacks;
	}
	texture(id: number): GPUTexture | null {
		this.textureLookups.set(id, (this.textureLookups.get(id) ?? 0) + 1);
		return this.textures.get(id) ?? null;
	}
	textureToken(id: number): number {
		if (!this.textures.has(id)) return 0;
		return this.textureTokens.get(id) ?? 1;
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
		if (this.throwOnExecute) throw new Error('execute failed');
	}
	statsInto(target: NativeGpuReplayStats): void {
		Object.assign(target, this.statsValue);
	}
	resetStats(): void {
		this.resets++;
		this.statsValue = { ...this.statsValue };
	}
	startTimer(): void {
		this.timerStarted++;
	}
	beginTimerFrame(frame: number): boolean {
		if (!this.timerAccept) return false;
		this.timerFrames.push(frame);
		return true;
	}
	timerReady(): boolean {
		if (this.timerThrows) throw new Error('the replay session is destroyed');
		return this.timerResults.length > 0;
	}
	timerReadyCount(): number {
		return this.timerResults.length;
	}
	timerResult(): NativeGpuReplayTimerResult | null {
		return this.timerResults[0] ?? null;
	}
	consumeTimer(): void {
		this.timerConsumed++;
		this.timerResults.shift();
	}
	cancelTimerFrame(): void {
		if (this.timerThrows) throw new Error('the replay session is destroyed');
		this.timerCancelled++;
	}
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
		undefined,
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
		expect(session.clearedImages).toContain(3);
		images.set(
			5,
			new HostImageBitmap(1, 1, new Uint8ClampedArray(4), 'rgba8') as unknown as ImageBitmap,
		);
		expect(session.clearedImages).toContain(5);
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

	it('puts off the shaders of a frame that the player leaves, until the game has heard', async () => {
		let unheard = false;
		scope.__null3dHost = { lifecycle: { unheard: () => unheard } };
		const session = new FakeSession();
		const device = fakeDevice() as unknown as { createShaderModule: () => unknown };
		let translated = 0;
		device.createShaderModule = () => {
			translated++;
			return {};
		};
		const { backend } = createBackend(session, device as unknown as GPUDevice);
		const create = (op: number, length: number, ...first: number[]) => [
			((length + 1) << 8) | op,
			...first,
			...new Array(length - first.length).fill(0),
		];
		const render = (id: number, template: number) =>
			create(
				G.OP_CREATE_RENDER_PIPELINE,
				RENDER_PIPELINE_OPERANDS,
				id,
				template,
				0,
				G.FORMAT_RGBA8_UNORM,
			);
		try {
			await settle();
			const before = translated;
			const drawn = Uint32Array.from(render(1, G.TEMPLATE_INSTANCED_LIT));
			const rest = Uint32Array.from([
				...render(2, G.TEMPLATE_INSTANCED_LIT + 1),
				...create(G.OP_CREATE_COMPUTE_PIPELINE, 3, 3, G.TEMPLATE_CULL),
			]);
			backend.prepare(drawn, 0, drawn.length);
			expect(translated).toBe(before + 1);
			// The player leaves before the frame comes to its other pipelines.
			unheard = true;
			backend.prepare(rest, 0, rest.length);
			await settle();
			expect(translated).toBe(before + 1);
			expect(session.renderPipelines.get(1)).toBeTruthy();
			expect(session.renderPipelines.get(2)).toBeNull();
			expect(session.computePipelines.get(3)).toBeNull();
			// A capture waits while a pipeline is missing, so it can give no incomplete picture.
			expect(backend.building).toBe(true);
			expect(translated).toBe(before + 1);
			unheard = false;
			expect(backend.building).toBe(true);
			await settle();
			// The fake shader set has one shader, which both builds share.
			expect(translated).toBe(before + 2);
			expect(session.renderPipelines.get(2)).toBeTruthy();
			expect(session.computePipelines.get(3)).toBeTruthy();
			expect(backend.building).toBe(false);
		} finally {
			Reflect.deleteProperty(scope, '__null3dHost');
		}
	});

	it('prepares no shader of a preload that arrives after the player left', async () => {
		let leaving = false;
		scope.__null3dHost = { lifecycle: { leaving: () => leaving } };
		const device = fakeDevice() as unknown as { createShaderModule: () => unknown };
		let translated = 0;
		device.createShaderModule = () => {
			translated++;
			return {};
		};
		const { backend } = createBackend(new FakeSession(), device as unknown as GPUDevice);
		const module = (source: string) =>
			({ bloom: { main: { ...SHADER.main, wgsl: { ...SHADER.main.wgsl, source } } } }) as never;
		try {
			await settle();
			const before = translated;
			backend.precompile(['bloom'], module('one'));
			expect(translated).toBe(before + 1);
			leaving = true;
			backend.precompile(['bloom'], module('two'));
			expect(translated).toBe(before + 1);
		} finally {
			Reflect.deleteProperty(scope, '__null3dHost');
		}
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
		expect(session.textureLookups.get(1)).toBe(1);
		session.callbacks.generator?.(60, [1]);
		session.callbacks.generator?.(G.OP_GENERATE_MIPMAPS, [1, 0]);
		expect(passes).toBe(4);
		expect(session.textureLookups.get(1)).toBe(2);
		session.textureTokens.set(1, 2);
		session.callbacks.generator?.(G.OP_GENERATE_MIPMAPS, [1, 0]);
		expect(session.textureLookups.get(1)).toBe(3);
		session.callbacks.generator?.(60, [1]);
		encoder.beginRenderPass = original;
	});

	it('registers the mip pipeline for mipmaps and copy-into-image', () => {
		const session = new FakeSession();
		session.textures.set(1, fakeTexture(16, 16, 'rgba8unorm', 3) as unknown as GPUTexture);
		session.textures.set(2, fakeTexture(8, 8, 'rgba16float', 3) as unknown as GPUTexture);
		const { backend } = createBackend(session);
		const holder = backend as unknown as {
			mipPipeline: (format: GPUTextureFormat) => GPURenderPipeline | undefined;
			scalePipeline: (format: GPUTextureFormat) => GPURenderPipeline | undefined;
		};
		const mip = {} as GPURenderPipeline;
		const scale = {} as GPURenderPipeline;
		holder.mipPipeline = () => mip;
		holder.scalePipeline = () => scale;
		expect(session.callbacks.generatorSetup?.(G.OP_GENERATE_MIPMAPS, [1, 0])).toBe(true);
		expect(session.generatorPipelines.get('0:rgba8unorm')).toBe(mip);
		expect(session.callbacks.generatorSetup?.(G.OP_COPY_INTO_IMAGE, [1, 0, 2, 0, 8, 3])).toBe(true);
		expect(session.generatorPipelines.get('1:rgba16float')).toBe(scale);
		expect(session.generatorPipelines.has('0:rgba16float')).toBe(true);
		expect(session.generatorPipelines.get('0:rgba16float')).toBe(mip);
		// An absent mip shader registers a null entry so the session skips the levels.
		holder.mipPipeline = () => undefined;
		expect(session.callbacks.generatorSetup?.(G.OP_GENERATE_MIPMAPS, [1, 0])).toBe(true);
		expect(session.generatorPipelines.has('0:rgba8unorm')).toBe(true);
		expect(session.generatorPipelines.get('0:rgba8unorm')).toBeNull();
		// A missing scale shader keeps copy-into-image on the JS callback path.
		holder.scalePipeline = () => undefined;
		expect(session.callbacks.generatorSetup?.(G.OP_COPY_INTO_IMAGE, [1, 0, 2, 0, 8, 3])).toBe(
			false,
		);
	});

	it('keeps custom and unknown generators on the JS callback path', () => {
		const session = new FakeSession();
		const { backend } = createBackend(session);
		const holder = backend as unknown as {
			images: { generatorCodeFor: () => unknown };
		};
		holder.images.generatorCodeFor = () => ({
			environment: { run() {}, skyStage() {}, release() {} },
			probes: { run() {} },
		});
		expect(session.callbacks.generatorSetup?.(G.OP_SKY_MAP_STEP, new Array(31).fill(0))).toBe(
			false,
		);
		expect(session.callbacks.generatorSetup?.(G.OP_PROBE_FILTER, new Array(10).fill(0))).toBe(
			false,
		);
		expect(session.callbacks.generatorSetup?.(123, [])).toBe(false);
	});

	it('keeps sky map layers and light captures on the JS callback path', () => {
		const session = new FakeSession();
		const { backend } = createBackend(session);
		let nativeSkyCalls = 0;
		const holder = backend as unknown as {
			images: { generatorCodeFor: () => unknown };
		};
		holder.images.generatorCodeFor = () => ({
			environment: {
				run() {},
				skyStage() {},
				release() {},
				nativeSky() {
					nativeSkyCalls++;
					return {
						resources: {},
						created: false,
						textureBytes: 0,
						bufferBytes: 0,
					};
				},
			},
			probes: { run() {} },
		});
		const plain = new Array(31).fill(0);
		const layer = plain.slice();
		layer[20] = 5;
		expect(session.callbacks.generatorSetup?.(G.OP_SKY_MAP_STEP, layer)).toBe(false);
		const capture = plain.slice();
		capture[28] = 9;
		expect(session.callbacks.generatorSetup?.(G.OP_SKY_MAP_STEP, capture)).toBe(false);
		expect(nativeSkyCalls).toBe(0);
	});

	it('drives the native GPU timer and records each finished result', () => {
		const session = new FakeSession();
		const { backend } = createBackend(session);
		setSampleEvery(1);
		const metrics = createMetricsBuffer(false, 0);
		const reader = new MetricsReader(metrics);
		reader.begin();
		const memoryBefore = backend.gpuMemory.bytes[1] as number;
		const timer = backend.createTimer(metrics);
		backend.timer = timer;
		expect(timer).toBeDefined();
		expect(session.timerStarted).toBe(1);
		expect(backend.gpuMemory.bytes[1] as number).toBeGreaterThan(memoryBefore);
		timer?.beginFrame(10);
		expect(session.timerFrames).toEqual([10]);
		const times = Array<number>(18).fill(Number.NaN);
		times[0] = -1e6;
		times[1] = 0;
		times[2] = 0;
		times[3] = 2e6;
		times[4] = 2e6;
		times[5] = 4e6;
		session.timerResults.push({
			frame: 10,
			slot: 0,
			passCount: 2,
			renderMask: 1,
			times,
			passLabels: [5, 0, 0, 0, 0, 0, 0],
			passScopes: [7, 0, 0, 0, 0, 0, 0],
		});
		timer?.beginFrame(11);
		expect(session.timerConsumed).toBe(1);
		expect(session.timerFrames).toEqual([10, 11]);
		session.timerAccept = false;
		timer?.beginFrame(12);
		expect(session.timerFrames).toEqual([10, 11]);
		session.timerResults.push({
			frame: 20,
			slot: 1,
			passCount: 1,
			renderMask: 1,
			times: [-1e6, 0, 0, 1e6, ...Array<number>(14).fill(Number.NaN)],
			passLabels: Array<number>(7).fill(0),
			passScopes: Array<number>(7).fill(0),
		});
		timer?.destroy();
		expect(session.timerConsumed).toBe(2);
		expect(backend.gpuMemory.bytes[1] as number).toBeGreaterThan(memoryBefore);
		backend.destroy();
		expect(backend.gpuMemory.bytes[1] as number).toBeCloseTo(memoryBefore, 5);
		reader.end();
		setSampleEvery(11);
		const records = reader.records[Role.Gpu];
		expect(records?.frames).toEqual([10, 20]);
		expect(records?.busy[0]).toBeCloseTo(5, 5);
	});

	it('ignores timer calls after a callback destroys the session', () => {
		const session = new FakeSession();
		const { backend } = createBackend(session);
		const timer = backend.createTimer(createMetricsBuffer(false, 0));
		backend.timer = timer;
		session.timerThrows = true;
		const words = Uint32Array.from([(2 << 8) | G.OP_SUBMIT, 0, 0]);
		expect(() =>
			backend.replay(words, new Float32Array(words.buffer), 0, words.length, new ArrayBuffer(0)),
		).not.toThrow();
		expect(() => backend.destroy()).not.toThrow();
	});

	it('syncs counters when a replay fails', () => {
		const session = new FakeSession();
		const { backend } = createBackend(session);
		session.statsValue = { ...EMPTY_STATS, drawCalls: 4, bufferBytes: 128 };
		session.throwOnExecute = true;
		const words = Uint32Array.from([(2 << 8) | G.OP_SUBMIT, 0, 0]);
		const timer = backend.createTimer(createMetricsBuffer(false, 0));
		backend.timer = timer;
		const timerBytes = backend.gpuMemory.bytes[1] as number;
		timer?.beginFrame(1);
		expect(() =>
			backend.replay(words, new Float32Array(words.buffer), 0, words.length, new ArrayBuffer(0)),
		).toThrow('execute failed');
		expect(session.timerCancelled).toBe(1);
		expect(backend.counts.drawCalls).toBe(4);
		expect(backend.gpuMemory.bytes[1] as number).toBeCloseTo(timerBytes + 128, 5);
	});
});
