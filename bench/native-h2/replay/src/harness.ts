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

/**
 * The numeric ids that the native-call hook receives, one per mock GPU method. They are stable
 * for a bundle version, so a host can name the call it is timing. `globalThis.__h2NativeCall` is
 * called as `hook(op, a, b, c)` and must return a number, which the harness adds to its sink.
 */
export const NATIVE_OPS = {
	createBuffer: 1,
	createTexture: 2,
	createSampler: 3,
	createBindGroup: 4,
	createBindGroupLayout: 5,
	createPipelineLayout: 6,
	createShaderModule: 7,
	createRenderPipeline: 8,
	createRenderPipelineAsync: 9,
	createComputePipeline: 10,
	createComputePipelineAsync: 11,
	createCommandEncoder: 12,
	deviceDestroy: 13,
	queueSubmit: 20,
	writeBuffer: 21,
	writeTexture: 22,
	copyExternalImageToTexture: 23,
	onSubmittedWorkDone: 24,
	beginRenderPass: 30,
	beginComputePass: 31,
	copyBufferToBuffer: 32,
	copyTextureToBuffer: 33,
	copyTextureToTexture: 34,
	copyBufferToTexture: 35,
	clearBuffer: 36,
	finish: 37,
	setPipeline: 40,
	setBindGroup: 41,
	setVertexBuffer: 42,
	setIndexBuffer: 43,
	setViewport: 44,
	setScissorRect: 45,
	draw: 46,
	drawIndexed: 47,
	drawIndexedIndirect: 48,
	executeBundles: 49,
	endRenderPass: 50,
	computeSetPipeline: 60,
	computeSetBindGroup: 61,
	dispatchWorkgroups: 62,
	endComputePass: 63,
} as const;

/** The host's native binding call: a numeric op id and up to three numbers, returning a number. */
type NativeHook = (op: number, a: number, b: number, c: number) => number;

/** The counters that the mock device and its passes add to. One flat object, no per-call objects. */
interface Calls {
	createBuffer: number;
	createTexture: number;
	createSampler: number;
	createBindGroup: number;
	createRenderPipeline: number;
	createComputePipeline: number;
	createCommandEncoder: number;
	finish: number;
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
	/** Native-call hook invocations and the sum of their return values. */
	nativeCalls: number;
	nativeSink: number;
}

function zeroCalls(): Calls {
	return {
		createBuffer: 0,
		createTexture: 0,
		createSampler: 0,
		createBindGroup: 0,
		createRenderPipeline: 0,
		createComputePipeline: 0,
		createCommandEncoder: 0,
		finish: 0,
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
		nativeCalls: 0,
		nativeSink: 0,
	};
}

/**
 * A mock device: every object is one shared plain object, and every command adds to a counter. It
 * allocates only when the engine makes a GPU object, as a real device does, and buffers hold their
 * bytes so that staging uploads and read maps have somewhere to land.
 *
 * With `hook`, every GPU method calls it once with a numeric op id and up to three numbers from
 * its arguments, and adds its return value to the sink. With no hook the methods keep the plain
 * counting path, so the JavaScript-only figures do not pay for the hook.
 */
function mockDevice(calls: Calls, hook: NativeHook | undefined): GPUDevice {
	const sharedView = {
		label: undefined,
		__view: true,
	};
	const sharedPipeline = { getBindGroupLayout: () => ({}) };
	const sharedLayout = {};

	const pass = {
		setPipeline() {
			calls.setPipeline++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.setPipeline, 0, 0, 0);
			}
		},
		setBindGroup(
			index: number,
			_group: unknown,
			_offsets: unknown,
			start?: number,
			count?: number,
		) {
			calls.setBindGroup++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.setBindGroup, index, count ?? 0, start ?? 0);
			}
		},
		setVertexBuffer(slot: number, _buffer: unknown, offset: number, size?: number) {
			calls.setVertexBuffer++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.setVertexBuffer, slot, offset, size ?? 0);
			}
		},
		setIndexBuffer(_buffer: unknown, format: string, offset: number, size?: number) {
			calls.setIndexBuffer++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(
					NATIVE_OPS.setIndexBuffer,
					offset,
					size ?? 0,
					format === 'uint32' ? 1 : 0,
				);
			}
		},
		setViewport(x: number, y: number, width: number) {
			calls.setViewport++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.setViewport, x, y, width);
			}
		},
		setScissorRect(x: number, y: number, width: number) {
			calls.setScissor++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.setScissorRect, x, y, width);
			}
		},
		draw(vertexCount: number, instanceCount: number, firstVertex: number) {
			calls.draw++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.draw, vertexCount, instanceCount, firstVertex);
			}
		},
		drawIndexed(indexCount: number, instanceCount: number, firstIndex: number) {
			calls.drawIndexed++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.drawIndexed, indexCount, instanceCount, firstIndex);
			}
		},
		drawIndexedIndirect(_buffer: unknown, offset: number) {
			calls.drawIndexedIndirect++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.drawIndexedIndirect, offset, 0, 0);
			}
		},
		executeBundles(bundles: unknown[]) {
			calls.executeBundles++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.executeBundles, bundles?.length ?? 0, 0, 0);
			}
		},
		end() {
			calls.endRenderPass++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.endRenderPass, 0, 0, 0);
			}
		},
	};
	const computePass = {
		setPipeline() {
			calls.setPipeline++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.computeSetPipeline, 0, 0, 0);
			}
		},
		setBindGroup(index: number) {
			calls.setBindGroup++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.computeSetBindGroup, index, 0, 0);
			}
		},
		dispatchWorkgroups(x: number, y: number, z: number) {
			calls.dispatch++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.dispatchWorkgroups, x, y, z);
			}
		},
		end() {
			calls.endComputePass++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.endComputePass, 0, 0, 0);
			}
		},
	};
	const commandBuffer = { __command: true };
	const encoder = {
		beginRenderPass(descriptor: {
			colorAttachments?: unknown[];
			depthStencilAttachment?: unknown;
		}) {
			calls.beginRenderPass++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(
					NATIVE_OPS.beginRenderPass,
					descriptor.colorAttachments?.length ?? 0,
					descriptor.depthStencilAttachment === undefined ? 0 : 1,
					0,
				);
			}
			return pass;
		},
		beginComputePass() {
			calls.beginComputePass++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.beginComputePass, 0, 0, 0);
			}
			return computePass;
		},
		copyBufferToBuffer(
			_source: unknown,
			sourceOffset: number,
			_destination: unknown,
			destinationOffset: number,
			size: number,
		) {
			calls.copyBufferToBuffer++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(
					NATIVE_OPS.copyBufferToBuffer,
					sourceOffset,
					destinationOffset,
					size,
				);
			}
		},
		copyTextureToBuffer(
			_source: unknown,
			_destination: unknown,
			size: { width: number; height: number; depthOrArrayLayers: number },
		) {
			calls.copyTextureToBuffer++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(
					NATIVE_OPS.copyTextureToBuffer,
					size.width,
					size.height,
					size.depthOrArrayLayers,
				);
			}
		},
		copyTextureToTexture(
			_source: unknown,
			_destination: unknown,
			size: { width: number; height: number; depthOrArrayLayers: number },
		) {
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(
					NATIVE_OPS.copyTextureToTexture,
					size.width,
					size.height,
					size.depthOrArrayLayers,
				);
			}
		},
		copyBufferToTexture(
			_source: unknown,
			_destination: unknown,
			size: { width: number; height: number; depthOrArrayLayers: number },
		) {
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(
					NATIVE_OPS.copyBufferToTexture,
					size.width,
					size.height,
					size.depthOrArrayLayers,
				);
			}
		},
		clearBuffer(_buffer: unknown, offset: number, size: number) {
			calls.clearBuffer++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.clearBuffer, offset, size, 0);
			}
		},
		finish() {
			calls.finish++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.finish, 0, 0, 0);
			}
			return commandBuffer;
		},
	};

	const device = {
		createBuffer(descriptor: { size: number; usage: number; mappedAtCreation?: boolean }) {
			calls.createBuffer++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(
					NATIVE_OPS.createBuffer,
					descriptor.size,
					descriptor.usage,
					descriptor.mappedAtCreation === true ? 1 : 0,
				);
			}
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
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(
					NATIVE_OPS.createTexture,
					descriptor.size[0] as number,
					descriptor.size[1] as number,
					descriptor.size[2] ?? 1,
				);
			}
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
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.createSampler, 0, 0, 0);
			}
			return {};
		},
		createBindGroup(descriptor: { entries?: unknown[] }) {
			calls.createBindGroup++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.createBindGroup, descriptor.entries?.length ?? 0, 0, 0);
			}
			return {};
		},
		createBindGroupLayout() {
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.createBindGroupLayout, 0, 0, 0);
			}
			return sharedLayout;
		},
		createPipelineLayout() {
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.createPipelineLayout, 0, 0, 0);
			}
			return sharedLayout;
		},
		createShaderModule(descriptor: { code?: string }) {
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.createShaderModule, descriptor.code?.length ?? 0, 0, 0);
			}
			return {};
		},
		createRenderPipeline(descriptor: {
			fragment?: { targets?: unknown[] };
			multisample?: { count?: number };
			vertex?: { buffers?: unknown[] };
		}) {
			calls.createRenderPipeline++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(
					NATIVE_OPS.createRenderPipeline,
					descriptor.fragment?.targets?.length ?? 0,
					descriptor.multisample?.count ?? 1,
					descriptor.vertex?.buffers?.length ?? 0,
				);
			}
			return sharedPipeline;
		},
		createRenderPipelineAsync(descriptor: {
			fragment?: { targets?: unknown[] };
			multisample?: { count?: number };
			vertex?: { buffers?: unknown[] };
		}) {
			calls.createRenderPipeline++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(
					NATIVE_OPS.createRenderPipelineAsync,
					descriptor.fragment?.targets?.length ?? 0,
					descriptor.multisample?.count ?? 1,
					descriptor.vertex?.buffers?.length ?? 0,
				);
			}
			return Promise.resolve(sharedPipeline);
		},
		createComputePipeline() {
			calls.createComputePipeline++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.createComputePipeline, 0, 0, 0);
			}
			return sharedPipeline;
		},
		createComputePipelineAsync() {
			calls.createComputePipeline++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.createComputePipelineAsync, 0, 0, 0);
			}
			return Promise.resolve(sharedPipeline);
		},
		createCommandEncoder() {
			calls.createCommandEncoder++;
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.createCommandEncoder, 0, 0, 0);
			}
			return encoder;
		},
		queue: {
			submit(list: unknown[]) {
				calls.submit++;
				if (hook !== undefined) {
					calls.nativeCalls++;
					calls.nativeSink += hook(NATIVE_OPS.queueSubmit, list?.length ?? 0, 0, 0);
				}
			},
			writeBuffer(
				_buffer: unknown,
				offset: number,
				data: ArrayBufferView,
				dataOffset: number,
				size?: number,
			) {
				calls.writeBuffer++;
				if (hook !== undefined) {
					calls.nativeCalls++;
					calls.nativeSink += hook(
						NATIVE_OPS.writeBuffer,
						offset,
						dataOffset,
						size ?? data?.byteLength ?? 0,
					);
				}
			},
			writeTexture(
				_destination: unknown,
				_data: ArrayBufferView,
				_layout: unknown,
				size: { width: number; height: number; depthOrArrayLayers: number },
			) {
				calls.writeTexture++;
				if (hook !== undefined) {
					calls.nativeCalls++;
					calls.nativeSink += hook(
						NATIVE_OPS.writeTexture,
						size.width,
						size.height,
						size.depthOrArrayLayers,
					);
				}
			},
			copyExternalImageToTexture() {
				if (hook !== undefined) {
					calls.nativeCalls++;
					calls.nativeSink += hook(NATIVE_OPS.copyExternalImageToTexture, 0, 0, 0);
				}
			},
			onSubmittedWorkDone() {
				if (hook !== undefined) {
					calls.nativeCalls++;
					calls.nativeSink += hook(NATIVE_OPS.onSubmittedWorkDone, 0, 0, 0);
				}
				return Promise.resolve();
			},
		},
		destroy() {
			if (hook !== undefined) {
				calls.nativeCalls++;
				calls.nativeSink += hook(NATIVE_OPS.deviceDestroy, 0, 0, 0);
			}
		},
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
	/**
	 * True to call `globalThis.__h2NativeCall` once for each mock GPU method, and add its return
	 * value to the result's sink. Defaults to true when that global is a function, else false.
	 */
	native?: boolean;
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
	/** True when the native-call hook was active during the measured frames. */
	native: boolean;
	/** Hook invocations per frame, which is one per mock GPU method call. */
	nativeCallsPerFrame: number;
	/** The sum of the hook's return values over the measured frames of the last repeat. */
	nativeCallSink: number;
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
	options: Required<Pick<RunOptions, 'frames' | 'warmup' | 'indirectCopies'>> & {
		hook: NativeHook | undefined;
	},
): { samples: number[]; cpuMs: number; counts: BackendCounts; calls: Calls } {
	installGlobals();
	const calls = zeroCalls();
	const device = mockDevice(calls, options.hook);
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
	const provided = (globalThis as { __h2NativeCall?: unknown }).__h2NativeCall;
	const useNative = options.native ?? typeof provided === 'function';
	if (useNative && typeof provided !== 'function')
		throw new Error('native: true needs globalThis.__h2NativeCall to be a function');
	const hook = useNative ? (provided as NativeHook) : undefined;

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
			{ frames, warmup, indirectCopies, hook },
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
		native: useNative,
		nativeCallsPerFrame: round((frameCalls.nativeCalls as number) / frames),
		nativeCallSink: frameCalls.nativeSink as number,
		workloadBytes: frameBuffer.byteLength,
		workloadWords: WORKLOAD.frameWords,
	};
}

/** The same result as one JSON string, for a host that passes strings across a bridge. */
export function runJSON(options: RunOptions = {}): string {
	return JSON.stringify(run(options));
}

/** Both modes from one launch: the JavaScript-only replay and the replay through the host hook. */
export interface ModesResult {
	/** The replay with no native hook, `native` false and `nativeCallsPerFrame` 0. */
	js: RunResult;
	/** The same frame with the host's `globalThis.__h2NativeCall` active. */
	nativeHook: RunResult;
}

/**
 * Runs both modes in one call, which a device session needs because it gets one launch. The host
 * installs `globalThis.__h2NativeCall` first; the JavaScript-only run ignores it explicitly.
 */
export function runModes(options: RunOptions = {}): ModesResult {
	const provided = (globalThis as { __h2NativeCall?: unknown }).__h2NativeCall;
	if (typeof provided !== 'function')
		throw new Error(
			'runModes needs globalThis.__h2NativeCall to be a function for the nativeHook mode',
		);
	const js = run({ ...options, native: false });
	const nativeHook = run({ ...options, native: true });
	return { js, nativeHook };
}

/** Both modes as one JSON string, shaped `{"js":RunResult,"nativeHook":RunResult}`. */
export function runModesJSON(options: RunOptions = {}): string {
	return JSON.stringify(runModes(options));
}

export { VERSION as version, WORKLOAD as workload };
