// The H2 replay benchmark: the engine's real WebGPU replay loop over a fixed draw list, against a
// mock device that records and counts GPU calls without doing GPU work. This file has no imports
// outside the engine's own modules, and the bundle that it builds needs only JavaScript built-ins.

import { WebGPUBackend } from '../../../../packages/engine/src/gpu/webgpu/backend';
import { FRAME_BASE64, SETUP_BASE64, WORKLOAD } from './workload.generated';

const VERSION = '1';

/** The JavaScript engine that runs the benchmark, for the result's runtime field. */
function defaultRuntime(): string {
	const g = globalThis as { process?: { versions?: unknown } };
	return g.process?.versions ? 'node' : 'javascript';
}

/**
 * A clock that exists on every JavaScript engine: `performance.now` when the host offers it, else
 * the date. It looks the clock up on each call, because a host may install `performance` after it
 * evaluates this script.
 */
function now(): number {
	const performance = (globalThis as { performance?: { now?: () => number } }).performance;
	return typeof performance?.now === 'function' ? performance.now() : Date.now();
}

/**
 * The process's CPU time in milliseconds, where the host offers it. On a shared machine this
 * excludes the time that other processes take, so it shows the replay's own work; a phone has no
 * such clock, and the result then keeps to the wall clock alone.
 */
const cpuNow: (() => number) | undefined = (() => {
	const process = (
		globalThis as { process?: { cpuUsage?: () => { user: number; system: number } } }
	).process;
	const usage = process?.cpuUsage;
	if (!process || typeof usage !== 'function') return undefined;
	return () => {
		const value = usage.call(process);
		return (value.user + value.system) / 1000;
	};
})();

/**
 * The WebGPU globals that the engine reads while it builds layouts and descriptors. A native app
 * that embeds the engine provides them through its WebGPU binding; the benchmark defines them here
 * so that the replay code sees the same numbers.
 */
const GPU_GLOBALS: Readonly<Record<string, unknown>> = {
	GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
	GPUBufferUsage: {
		MAP_READ: 1,
		MAP_WRITE: 2,
		COPY_SRC: 4,
		COPY_DST: 8,
		INDEX: 16,
		VERTEX: 32,
		UNIFORM: 64,
		STORAGE: 128,
		INDIRECT: 256,
		QUERY_RESOLVE: 512,
	},
	GPUTextureUsage: {
		COPY_SRC: 1,
		COPY_DST: 2,
		TEXTURE_BINDING: 4,
		STORAGE_BINDING: 8,
		RENDER_ATTACHMENT: 16,
	},
	GPUMapMode: { READ: 1, WRITE: 2 },
};

/** Defines the globals that the engine reads, leaving a runtime's own definitions alone. */
function installGlobals(): void {
	const scope = globalThis as Record<string, unknown>;
	if (scope.performance === undefined) scope.performance = { now: () => Date.now() };
	if (scope.navigator === undefined)
		scope.navigator = {
			userAgent:
				'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
		};
	for (const [name, value] of Object.entries(GPU_GLOBALS)) {
		if (scope[name] !== undefined) continue;
		try {
			scope[name] = value;
		} catch {
			// A read-only global stays as the runtime defines it.
		}
	}
}

/** One shader variant, at permutation word 0, which every template of the list builds against. */
const SHADER_VARIANT = {
	permutation: 0,
	wgsl: {
		source: '@compute @workgroup_size(1) fn main() {}',
		pipelines: new Proxy({}, { get: () => ({ vertex: 'vs', fragment: 'fs' }) }),
	},
	glsl: null,
};
const SHADER = { main: SHADER_VARIANT };
// The pipeline builder reads shaders by template name; this table answers every name with the one
// variant. Shader text never reaches the mock device, which compiles nothing.
const SHADERS = new Proxy({}, { get: () => SHADER }) as never;

/** The counters that the mock device and its passes add to. One flat object, no per-call objects. */
interface Calls {
	createBuffer: number;
	createTexture: number;
	createSampler: number;
	createBindGroup: number;
	createRenderPipeline: number;
	createComputePipeline: number;
	writeBuffer: number;
	writeTexture: number;
	beginRenderPass: number;
	beginComputePass: number;
	setPipeline: number;
	setBindGroup: number;
	setVertexBuffer: number;
	setIndexBuffer: number;
	draw: number;
	drawIndexed: number;
	drawIndexedIndirect: number;
	dispatch: number;
	executeBundles: number;
	setViewport: number;
	setScissor: number;
	copyBufferToBuffer: number;
	copyTextureToBuffer: number;
	clearBuffer: number;
	endRenderPass: number;
	endComputePass: number;
	submit: number;
}

function zeroCalls(): Calls {
	return {
		createBuffer: 0,
		createTexture: 0,
		createSampler: 0,
		createBindGroup: 0,
		createRenderPipeline: 0,
		createComputePipeline: 0,
		writeBuffer: 0,
		writeTexture: 0,
		beginRenderPass: 0,
		beginComputePass: 0,
		setPipeline: 0,
		setBindGroup: 0,
		setVertexBuffer: 0,
		setIndexBuffer: 0,
		draw: 0,
		drawIndexed: 0,
		drawIndexedIndirect: 0,
		dispatch: 0,
		executeBundles: 0,
		setViewport: 0,
		setScissor: 0,
		copyBufferToBuffer: 0,
		copyTextureToBuffer: 0,
		clearBuffer: 0,
		endRenderPass: 0,
		endComputePass: 0,
		submit: 0,
	};
}

/**
 * A mock device: every object is one shared plain object, and every command adds to a counter. It
 * allocates only when the engine makes a GPU object, as a real device does, and buffers hold their
 * bytes so that staging uploads and read maps have somewhere to land.
 */
function mockDevice(calls: Calls): GPUDevice {
	const sharedView = {
		label: undefined,
		__view: true,
	};
	const sharedPipeline = { getBindGroupLayout: () => ({}) };
	const sharedLayout = {};

	const pass = {
		setPipeline() {
			calls.setPipeline++;
		},
		setBindGroup(
			_index: number,
			_group: unknown,
			_offsets: unknown,
			_start?: number,
			_count?: number,
		) {
			calls.setBindGroup++;
		},
		setVertexBuffer() {
			calls.setVertexBuffer++;
		},
		setIndexBuffer() {
			calls.setIndexBuffer++;
		},
		setViewport() {
			calls.setViewport++;
		},
		setScissorRect() {
			calls.setScissor++;
		},
		draw() {
			calls.draw++;
		},
		drawIndexed() {
			calls.drawIndexed++;
		},
		drawIndexedIndirect() {
			calls.drawIndexedIndirect++;
		},
		executeBundles() {
			calls.executeBundles++;
		},
		end() {
			calls.endRenderPass++;
		},
	};
	const computePass = {
		setPipeline() {
			calls.setPipeline++;
		},
		setBindGroup() {
			calls.setBindGroup++;
		},
		dispatchWorkgroups() {
			calls.dispatch++;
		},
		end() {
			calls.endComputePass++;
		},
	};
	const commandBuffer = { __command: true };
	const encoder = {
		beginRenderPass() {
			calls.beginRenderPass++;
			return pass;
		},
		beginComputePass() {
			calls.beginComputePass++;
			return computePass;
		},
		copyBufferToBuffer() {
			calls.copyBufferToBuffer++;
		},
		copyTextureToBuffer() {
			calls.copyTextureToBuffer++;
		},
		copyTextureToTexture() {},
		copyBufferToTexture() {},
		clearBuffer() {
			calls.clearBuffer++;
		},
		finish: () => commandBuffer,
	};

	const device = {
		createBuffer(descriptor: { size: number; usage: number; mappedAtCreation?: boolean }) {
			calls.createBuffer++;
			const data = new ArrayBuffer(descriptor.size);
			let mapped = descriptor.mappedAtCreation === true;
			return {
				size: descriptor.size,
				usage: descriptor.usage,
				destroy() {},
				mapAsync() {
					mapped = true;
					return Promise.resolve();
				},
				getMappedRange: () => data,
				unmap() {
					mapped = false;
				},
				__mapped: () => mapped,
			};
		},
		createTexture(descriptor: { size: number[]; format: string; sampleCount?: number }) {
			calls.createTexture++;
			const texture = {
				width: descriptor.size[0] as number,
				height: descriptor.size[1] as number,
				depthOrArrayLayers: descriptor.size[2] ?? 1,
				format: descriptor.format,
				sampleCount: descriptor.sampleCount ?? 1,
				mipLevelCount: 1,
				usage: 0,
				createView: () => sharedView,
				destroy() {},
			};
			return texture;
		},
		createSampler() {
			calls.createSampler++;
			return {};
		},
		createBindGroup() {
			calls.createBindGroup++;
			return {};
		},
		createBindGroupLayout() {
			return sharedLayout;
		},
		createPipelineLayout() {
			return sharedLayout;
		},
		createShaderModule() {
			return {};
		},
		createRenderPipeline() {
			calls.createRenderPipeline++;
			return sharedPipeline;
		},
		createRenderPipelineAsync() {
			calls.createRenderPipeline++;
			return Promise.resolve(sharedPipeline);
		},
		createComputePipeline() {
			calls.createComputePipeline++;
			return sharedPipeline;
		},
		createComputePipelineAsync() {
			calls.createComputePipeline++;
			return Promise.resolve(sharedPipeline);
		},
		createCommandEncoder() {
			return encoder;
		},
		queue: {
			submit() {
				calls.submit++;
			},
			writeBuffer(_buffer: unknown, _offset: number, _data: ArrayBufferView, _dataOffset: number) {
				calls.writeBuffer++;
			},
			writeTexture() {
				calls.writeTexture++;
			},
			copyExternalImageToTexture() {},
			onSubmittedWorkDone: () => Promise.resolve(),
		},
		destroy() {},
	};
	return device as unknown as GPUDevice;
}

/** Decodes standard base64 without a platform helper. */
function decodeBase64(text: string): Uint8Array {
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
	const values = new Int16Array(128).fill(-1);
	for (let k = 0; k < alphabet.length; k++) values[alphabet.charCodeAt(k)] = k;
	let padding = 0;
	for (let k = text.length - 1; k >= 0 && text.charCodeAt(k) === 61; k--) padding++;
	const length = Math.floor((text.length * 3) / 4) - padding;
	const out = new Uint8Array(length);
	let at = 0;
	for (let i = 0; i < text.length; i += 4) {
		const a = values[text.charCodeAt(i)] as number;
		const b = values[text.charCodeAt(i + 1)] as number;
		const c = text.charCodeAt(i + 2) === 61 ? 0 : (values[text.charCodeAt(i + 2)] as number);
		const d = text.charCodeAt(i + 3) === 61 ? 0 : (values[text.charCodeAt(i + 3)] as number);
		const n = (a << 18) | (b << 12) | (c << 6) | d;
		if (at < length) out[at++] = (n >>> 16) & 0xff;
		if (at < length) out[at++] = (n >>> 8) & 0xff;
		if (at < length) out[at++] = n & 0xff;
	}
	return out;
}

/** Sorted values, with the percentile by nearest rank. */
function percentile(sorted: readonly number[], percent: number): number {
	if (sorted.length === 0) return Number.NaN;
	const rank = Math.ceil((percent / 100) * sorted.length) - 1;
	const at = Math.min(sorted.length - 1, Math.max(0, rank));
	return sorted[at] as number;
}

function median(sorted: readonly number[]): number {
	if (sorted.length === 0) return Number.NaN;
	const middle = sorted.length >> 1;
	return sorted.length % 2 === 1
		? (sorted[middle] as number)
		: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

function mean(samples: readonly number[]): number {
	let sum = 0;
	for (const value of samples) sum += value;
	return samples.length === 0 ? Number.NaN : sum / samples.length;
}

function round(value: number): number {
	return Math.round(value * 1000) / 1000;
}

export interface RunOptions {
	/** Measured frames for each repeat. */
	frames?: number;
	/** Unmeasured frames before each repeat. */
	warmup?: number;
	/** How many times to build a fresh backend and repeat the warm-up and measurement. */
	repeats?: number;
	/** The runtime's name, as the caller reports it. */
	runtime?: string;
	/**
	 * True to copy each indirect draw's arguments into its own buffer, as Apple's WebKit does and
	 * so the iPhone benchmark does. A runtime that already chooses this keeps its choice.
	 */
	indirectCopies?: boolean;
}

export interface RepeatResult {
	medianMs: number;
	p95Ms: number;
	meanMs: number;
	minMs: number;
	maxMs: number;
	frames: number;
}

export interface RunResult {
	runtime: string;
	version: string;
	frames: number;
	warmup: number;
	repeats: number;
	samples: number;
	medianMs: number;
	p95Ms: number;
	meanMs: number;
	minMs: number;
	maxMs: number;
	/** Mean process CPU time per frame, where the host offers a CPU clock. */
	cpuMeanMs?: number;
	perRepeat: RepeatResult[];
	commandCount: number;
	commandsByOp: Readonly<Record<string, number>>;
	drawCallsPerFrame: number;
	dispatchesPerFrame: number;
	trianglesPerFrame: number;
	instancesPerFrame: number;
	skippedDrawsPerFrame: number;
	pipelinesPerFrame: number;
	uploadBytesPerFrame: number;
	objectsPerFrame: number;
	gpuCallsPerFrame: Calls;
	workloadBytes: number;
	workloadWords: number;
}

/** What one replay reports through the backend's own counters. */
interface BackendCounts {
	uploadBytes: number;
	stagedBytes: number;
	drawCalls: number;
	dispatches: number;
	pipelines: number;
	objects: number;
	skippedDraws: number;
	triangles: number;
	instances: number;
}

/** Builds one backend with its resources, then warms up and measures the steady-state frame. */
function measure(
	frameWords: Uint32Array,
	frameFloats: Float32Array,
	frameBuffer: ArrayBuffer,
	setupWords: Uint32Array,
	setupFloats: Float32Array,
	setupBuffer: ArrayBuffer,
	options: Required<Pick<RunOptions, 'frames' | 'warmup' | 'indirectCopies'>>,
): { samples: number[]; cpuMs: number; counts: BackendCounts; calls: Calls } {
	installGlobals();
	const calls = zeroCalls();
	const device = mockDevice(calls);
	const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
	// Apple's WebKit copies each indirect draw's arguments; the iPhone benchmark must measure that.
	if (options.indirectCopies)
		(backend as unknown as { indirect: { copying: boolean } }).indirect.copying = true;

	// The setup list creates the pipelines and every resource once. It replays in one call, with
	// synchronous pipeline builds, because none of it is measured.
	backend.replay(setupWords, setupFloats, 0, setupWords.length, setupBuffer);

	const samples: number[] = new Array(options.frames);
	for (let k = 0; k < options.warmup; k++)
		backend.replay(frameWords, frameFloats, 0, frameWords.length, frameBuffer);

	// Count only the steady-state frames: the setup and the warm-up must not reach the figures.
	const before = { ...calls };
	backend.resetCounts();
	const cpuStart = cpuNow?.() ?? 0;
	for (let k = 0; k < options.frames; k++) {
		const start = now();
		backend.replay(frameWords, frameFloats, 0, frameWords.length, frameBuffer);
		samples[k] = now() - start;
	}
	const cpuMs = cpuNow === undefined ? 0 : cpuNow() - cpuStart;
	const counts: BackendCounts = { ...backend.counts };
	backend.resetCounts();

	const measuredCalls = {} as Calls;
	for (const key of Object.keys(calls) as (keyof Calls)[])
		(measuredCalls[key] as number) = (calls[key] as number) - (before[key] as number);
	return { samples, cpuMs, counts, calls: measuredCalls };
}

/**
 * Runs the benchmark: a fresh backend for each repeat, warm-up frames, measured frames, and the
 * percentiles over every measured frame. It returns the result synchronously, so a native host can
 * call it with no run loop. `indirectCopies` defaults to true, as Apple's WebKit behaves.
 */
export function run(options: RunOptions = {}): RunResult {
	const frames = Math.max(1, Math.floor(options.frames ?? 300));
	const warmup = Math.max(0, Math.floor(options.warmup ?? 30));
	const repeats = Math.max(1, Math.floor(options.repeats ?? 3));
	const runtime = options.runtime ?? defaultRuntime();

	const setupBytes = decodeBase64(SETUP_BASE64);
	const setupBuffer = setupBytes.buffer;
	const setupWords = new Uint32Array(setupBuffer, 0, WORKLOAD.setupWords);
	const setupFloats = new Float32Array(setupBuffer);

	const frameBytes = decodeBase64(FRAME_BASE64);
	const frameBuffer = frameBytes.buffer;
	const frameWords = new Uint32Array(frameBuffer, 0, WORKLOAD.frameWords);
	const frameFloats = new Float32Array(frameBuffer);

	const indirectCopies = options.indirectCopies ?? true;

	const all: number[] = [];
	const perRepeat: RepeatResult[] = [];
	let counts: BackendCounts | undefined;
	let calls: Calls | undefined;
	let totalCpuMs = 0;
	for (let repeat = 0; repeat < repeats; repeat++) {
		const result = measure(
			frameWords,
			frameFloats,
			frameBuffer,
			setupWords,
			setupFloats,
			setupBuffer,
			{ frames, warmup, indirectCopies },
		);
		const sorted = result.samples.slice().sort((a, b) => a - b);
		for (const value of result.samples) all.push(value);
		perRepeat.push({
			medianMs: round(median(sorted)),
			p95Ms: round(percentile(sorted, 95)),
			meanMs: round(mean(sorted)),
			minMs: round(sorted[0] as number),
			maxMs: round(sorted[sorted.length - 1] as number),
			frames,
		});
		counts = result.counts;
		calls = result.calls;
		totalCpuMs += result.cpuMs;
	}

	const sorted = all.slice().sort((a, b) => a - b);
	const measured = counts as BackendCounts;
	const frameCalls = calls as Calls;
	const perFrameCalls = { ...frameCalls };
	for (const key of Object.keys(perFrameCalls) as (keyof Calls)[])
		(perFrameCalls[key] as number) = round((perFrameCalls[key] as number) / frames);

	return {
		runtime,
		version: VERSION,
		frames,
		warmup,
		repeats,
		samples: all.length,
		medianMs: round(median(sorted)),
		p95Ms: round(percentile(sorted, 95)),
		meanMs: round(mean(sorted)),
		minMs: round(sorted[0] as number),
		maxMs: round(sorted[sorted.length - 1] as number),
		cpuMeanMs: cpuNow === undefined ? undefined : round(totalCpuMs / all.length),
		perRepeat,
		commandCount: WORKLOAD.frameCommands,
		commandsByOp: WORKLOAD.frameOps,
		drawCallsPerFrame: round((measured.drawCalls as number) / frames),
		dispatchesPerFrame: round((measured.dispatches as number) / frames),
		trianglesPerFrame: round((measured.triangles as number) / frames),
		instancesPerFrame: round((measured.instances as number) / frames),
		skippedDrawsPerFrame: round((measured.skippedDraws as number) / frames),
		pipelinesPerFrame: round((measured.pipelines as number) / frames),
		uploadBytesPerFrame: round((measured.uploadBytes as number) / frames),
		objectsPerFrame: round((measured.objects as number) / frames),
		gpuCallsPerFrame: perFrameCalls,
		workloadBytes: frameBuffer.byteLength,
		workloadWords: WORKLOAD.frameWords,
	};
}

/** The same result as one JSON string, for a host that passes strings across a bridge. */
export function runJSON(options: RunOptions = {}): string {
	return JSON.stringify(run(options));
}

export { VERSION as version, WORKLOAD as workload };
