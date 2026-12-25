import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as G from '../../generated/gpu';
import type { DeviceShaders } from '../../generated/shaders';
import { WebGPUBackend } from './backend';
import { UploadRoutes } from './upload-routes';

const FIXTURE = join(import.meta.dir, '../../../../../tests/fixtures/replay-parity.json');

const scope = globalThis as Record<string, unknown>;
const GLOBALS = {
	GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
	GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8 },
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

type ReplayTrace = (
	op: number,
	words: Uint32Array,
	at: number,
	length: number,
	draws: boolean,
) => void;

interface FixtureEvent {
	op: number;
	operands: number[];
}

interface FixtureFrame {
	words: number[];
	trace: FixtureEvent[];
}

interface FixtureCase {
	name: string;
	frames: FixtureFrame[];
}

interface RawTraceEvent extends FixtureEvent {
	draws: boolean;
}

/** A WebGPU device that accepts the calls the replay loop makes and does no work. */
function fakeDevice() {
	const pipeline = { getBindGroupLayout: () => ({}) };
	const pass = {
		setPipeline() {},
		setBindGroup() {},
		setVertexBuffer() {},
		setIndexBuffer() {},
		setViewport() {},
		setScissorRect() {},
		setBlendConstant() {},
		setStencilReference() {},
		draw() {},
		drawIndexed() {},
		drawIndirect() {},
		drawIndexedIndirect() {},
		end() {},
	};
	const computePass = {
		setPipeline() {},
		setBindGroup() {},
		dispatchWorkgroups() {},
		dispatchWorkgroupsIndirect() {},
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
			const size = Array.isArray(descriptor.size)
				? descriptor.size
				: [descriptor.size.width, descriptor.size.height, descriptor.size.depthOrArrayLayers];
			const texture = {
				width: size[0] as number,
				height: size[1] as number,
				depthOrArrayLayers: size[2] as number,
				format: descriptor.format,
				dimension: descriptor.dimension,
				mipLevelCount: descriptor.mipLevelCount,
				sampleCount: descriptor.sampleCount ?? 1,
				usage: descriptor.usage,
				destroyed: false,
				createView: () => ({ of: texture }),
				destroy() {
					texture.destroyed = true;
				},
			};
			return texture;
		},
		createBuffer(descriptor: GPUBufferDescriptor) {
			const buffer = {
				size: descriptor.size,
				usage: descriptor.usage,
				destroyed: false,
				mapped: false,
				destroy() {
					buffer.destroyed = true;
				},
				mapAsync() {
					buffer.mapped = true;
					return Promise.resolve();
				},
				getMappedRange(_offset?: number, length?: number) {
					return new ArrayBuffer(length ?? descriptor.size);
				},
				unmap() {
					buffer.mapped = false;
				},
			};
			return buffer;
		},
		createCommandEncoder: () => ({
			beginComputePass: () => computePass,
			beginRenderPass: () => pass,
			copyBufferToBuffer() {},
			copyBufferToTexture() {},
			copyTextureToBuffer() {},
			copyTextureToTexture() {},
			clearBuffer() {},
			resolveQuerySet() {},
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

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function waitForBuilds(backend: WebGPUBackend): Promise<void> {
	return (async () => {
		for (let attempt = 0; attempt < 100 && backend.building; attempt++) await settle();
		expect(backend.building).toBe(false);
	})();
}

/** Adds image table entries for the uploads in a frameless list of words. */
function installImages(backend: WebGPUBackend, words: readonly number[]): void {
	for (let at = 0; at < words.length; ) {
		const header = words[at] as number;
		const length = header >>> 8;
		expect(length).toBeGreaterThan(0);
		if ((header & 0xff) === G.OP_UPLOAD_IMAGE) {
			const image = words[at + 1 + 7] as number;
			backend.setImage(image, { width: 16, height: 16, close() {} } as unknown as ImageBitmap);
		}
		at += length;
	}
}

function normalize(raw: readonly RawTraceEvent[]): FixtureEvent[] {
	const events: FixtureEvent[] = [];
	for (const event of raw) {
		if (
			event.op === G.OP_BEGIN_BUNDLE ||
			event.op === G.OP_END_BUNDLE ||
			event.op === G.OP_EXECUTE_BUNDLES
		) {
			continue;
		}
		if (
			!event.draws &&
			(event.op === G.OP_DRAW ||
				event.op === G.OP_DRAW_INDEXED ||
				event.op === G.OP_DRAW_INDEXED_INDIRECT ||
				event.op === G.OP_DISPATCH ||
				event.op === G.OP_PROBE_FILTER)
		) {
			continue;
		}
		let operands = event.operands;
		if (event.op === G.OP_BEGIN_COMPUTE_PASS) {
			operands = [operands[0] ?? 0, operands[1] ?? 0];
		}
		events.push({ op: event.op, operands });
	}
	return events;
}

async function replayCase(testCase: FixtureCase): Promise<void> {
	const device = fakeDevice();
	const canvas = {
		width: 0,
		height: 0,
	};
	const canvasTexture = { createView: () => ({}) };
	const context = {
		canvas,
		getCurrentTexture: () => canvasTexture,
	} as unknown as GPUCanvasContext;
	const backend = new WebGPUBackend(
		device,
		context,
		'rgba8unorm',
		SHADERS,
		new UploadRoutes(false),
	);
	for (const frame of testCase.frames) installImages(backend, frame.words);
	const tracing = backend as unknown as { replayTrace?: ReplayTrace };
	let raw: RawTraceEvent[] = [];
	tracing.replayTrace = (op, words, at, length, draws) => {
		raw.push({
			op,
			operands: Array.from(words.subarray(at + 1, at + length)),
			draws,
		});
	};
	await settle();
	for (const [index, frame] of testCase.frames.entries()) {
		const words = Uint32Array.from(frame.words);
		raw = [];
		const rest = backend.prepare(words, 0, words.length);
		await waitForBuilds(backend);
		backend.replay(words, new Float32Array(words.buffer), rest, words.length, new ArrayBuffer(0));
		const expected = frame.trace;
		const actual = normalize(raw);
		try {
			expect(actual).toEqual(expected);
		} catch (error) {
			console.error(
				`${testCase.name} frame ${index + 1} differs: TS ${actual.length} events, Rust ${expected.length} events`,
			);
			const first = actual.findIndex(
				(event, at) =>
					at >= expected.length ||
					event.op !== expected[at]?.op ||
					event.operands.join() !== expected[at]?.operands.join(),
			);
			if (first >= 0)
				console.error(
					`first difference at ${first}:\nTS   ${JSON.stringify(actual[first])}\nRust ${JSON.stringify(expected[first])}`,
				);
			throw error;
		}
	}
	tracing.replayTrace = undefined;
	backend.destroy();
}

const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { cases: FixtureCase[] };

describe('recorded draw-list parity with the TypeScript replay loop', () => {
	it('matches the Rust trace for the Creek and synthetic recorded frames', async () => {
		for (const testCase of fixture.cases) await replayCase(testCase);
	});
});
