import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { SHADING_CUSTOM_FIRST } from '../../generated/core';
import * as G from '../../generated/gpu';
import type { DeviceShaders, FirstUseShaders, WgslShader } from '../../generated/shaders';
import { GpuLostError } from '../../render/loss';
import { controlViews, createControlBuffer, Slot } from '../../shared/control';
import { type CustomShader, ImageTable, SUN_JOIN_PRELOAD } from '../../shared/images';
import { MemoryViews, type ViewHolder } from '../../shared/memory-views';
import { buildsAtOnce } from '../build-queue';
import type { DeviceShaderSet } from '../device-shaders';
import type { ListedCommand, PipelineList } from '../early-builds';
import { JOINED_SHADER } from '../effect-join';
import { ReadSink } from '../readback';
import { STUCK_BUILD_MS } from '../running-builds';
import { ShaderLoadError } from '../shader-load-error';
import { SunJoiner } from '../sun-joiner';
import {
	MissingVariantError,
	receiveMissingVariants,
	receiveUnavailableShaders,
} from '../variants';
import { pipelineFailure, WebGPUBackend } from './backend';
import { needsOwnArguments } from './indirect-arguments';
import { JoinedWrites } from './joined-writes';
import { STAGING_MAX_BYTES, STAGING_MIN_BYTES, UploadRoutes } from './upload-routes';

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

/** A pipeline list from flat create commands: each op, then its operands after its id. */
function earlyList(...words: number[]): PipelineList {
	const commands: ListedCommand[] = [];
	for (let i = 0; i < words.length; ) {
		const op = words[i] as number;
		const count = op === G.OP_CREATE_RENDER_PIPELINE ? 9 : 2;
		const template = words[i + 1] as number;
		commands.push({ op, template, operands: words.slice(i + 2, i + 1 + count) });
		i += 1 + count;
	}
	return { commands };
}

/** The device's shaders: each one a single build, whose every pipeline has the same entry points. */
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
const INDIRECT = G.BUFFER_USAGE_INDIRECT | G.BUFFER_USAGE_STORAGE;
const SAFARI_26 =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.2 Safari/605.1.15';
const MAC_CHROME =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';

/**
 * A device that records the pipelines it builds, at once or in the background, and the buffers it
 * makes, in order with each submit. A buffer maps when its `mapping` settles, and its mapped bytes
 * count up from its offset.
 */
function fakeDevice() {
	const log: string[] = [];
	const passes: GPURenderPassDescriptor[] = [];
	const textures: { sampleCount: number; destroyed: boolean }[] = [];
	const buffers: {
		size: number;
		usage: number;
		destroyed: boolean;
		mapping: Promise<undefined>;
		unmap(): void;
	}[] = [];
	const name = (buffer: unknown) => `buffer ${buffers.indexOf(buffer as (typeof buffers)[number])}`;
	const pass = {
		setPipeline() {},
		setBindGroup() {},
		draw() {},
		drawIndexedIndirect(buffer: unknown, offset: number) {
			log.push(`draw from ${name(buffer)} at ${offset}`);
		},
		end() {
			log.push('end pass');
		},
	};
	const computePass = {
		setPipeline() {},
		setBindGroup() {},
		dispatchWorkgroups(x: number, y: number, z: number) {
			log.push(`dispatch ${x} x ${y} x ${z}`);
		},
		end() {
			log.push('end compute pass');
		},
	};
	const pipeline = { getBindGroupLayout: () => ({}) };
	const device = {
		// A device that stays alive: its loss promise settles only if a test settles it.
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
		createComputePipeline() {
			log.push('build compute');
			return pipeline;
		},
		createComputePipelineAsync() {
			log.push('background build compute');
			return Promise.resolve(pipeline);
		},
		createRenderPipeline(descriptor: GPURenderPipelineDescriptor) {
			log.push(`build ${descriptor.fragment?.targets[0]?.format}`);
			return pipeline;
		},
		createRenderPipelineAsync(descriptor: GPURenderPipelineDescriptor) {
			log.push(`background build ${descriptor.fragment?.targets[0]?.format}`);
			return Promise.resolve(pipeline);
		},
		createTexture(descriptor: GPUTextureDescriptor) {
			const [width, height] = descriptor.size as number[];
			const texture = {
				width,
				height,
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
			textures.push(texture);
			return texture;
		},
		createBuffer({ size, usage }: GPUBufferDescriptor) {
			const buffer = {
				size,
				usage,
				destroyed: false,
				mapping: Promise.resolve(undefined),
				destroy() {
					buffer.destroyed = true;
					// WebKit gives a destroyed buffer no size.
					buffer.size = 0;
					log.push(`destroy ${size}`);
				},
				mapAsync(_mode: number, offset: number, length: number) {
					log.push(`map ${name(buffer)} at ${offset}, ${length} bytes`);
					return buffer.mapping;
				},
				getMappedRange: (offset: number, length: number) =>
					Uint8Array.from({ length }, (_, i) => (offset + i) & 0xff).buffer,
				unmap() {
					log.push(`unmap ${name(buffer)}`);
				},
			};
			buffers.push(buffer);
			return buffer;
		},
		createCommandEncoder: () => ({
			beginComputePass() {
				log.push('begin compute pass');
				return computePass;
			},
			beginRenderPass(descriptor: GPURenderPassDescriptor) {
				// The backend fills one descriptor again for each pass, so the log keeps copies.
				const colors = [...descriptor.colorAttachments].map((color) => ({ ...color }));
				passes.push({ ...descriptor, colorAttachments: colors as GPURenderPassColorAttachment[] });
				log.push('begin pass');
				return pass;
			},
			copyBufferToBuffer(source: unknown, offset: number, target: unknown) {
				log.push(`copy ${name(source)} at ${offset} to ${name(target)}`);
			},
			copyTextureToBuffer(
				_source: unknown,
				{ buffer, offset, bytesPerRow, rowsPerImage }: GPUTexelCopyBufferInfo,
				{ width, height }: { width: number; height: number },
			) {
				log.push(
					`copy ${width} x ${height} to ${name(buffer)} at ${offset}, ${bytesPerRow} per row, ${rowsPerImage} rows`,
				);
			},
			copyBufferToTexture() {},
			finish: () => ({}),
		}),
		queue: {
			submit() {
				log.push('submit');
			},
			writeBuffer() {
				log.push('write buffer');
			},
			// The backend frees a texture that a later creation replaced once this settles.
			onSubmittedWorkDone: () => Promise.resolve(),
		},
	};
	return { device: device as unknown as GPUDevice, log, buffers, passes, textures };
}

/** A draw list of commands, each a code and its operands. */
function drawList(...commands: [number, ...number[]][]): Uint32Array {
	const words: number[] = [];
	for (const [op, ...operands] of commands)
		words.push(op | ((operands.length + 1) << 8), ...operands);
	return Uint32Array.from(words);
}

function replay(backend: WebGPUBackend, words: Uint32Array, draws = true): void {
	backend.replay(words, new Float32Array(words.buffer), 0, words.length, new ArrayBuffer(0), draws);
}

/** Replays a draw list from `from`, after the pipelines that its front creates. */
function replayFrom(backend: WebGPUBackend, words: Uint32Array, from: number, draws = true): void {
	backend.replay(
		words,
		new Float32Array(words.buffer),
		from,
		words.length,
		new ArrayBuffer(0),
		draws,
	);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A texture's operands: id, size, layers, format, usage, samples, mip levels and view dimension. */
function texture(id: number, size: number, layers: number, mips: number, view: number) {
	const usage =
		G.TEXTURE_USAGE_COPY_SRC |
		G.TEXTURE_USAGE_COPY_DST |
		G.TEXTURE_USAGE_TEXTURE_BINDING |
		G.TEXTURE_USAGE_RENDER_ATTACHMENT;
	return [
		G.OP_CREATE_TEXTURE,
		id,
		size,
		size,
		layers,
		G.FORMAT_RGBA8_UNORM,
		usage,
		1,
		mips,
		view,
	] as [number, ...number[]];
}

describe('WebGPUBackend', () => {
	it('builds the mip level pipelines in the background when it starts, and the first upload uses them', async () => {
		const { device, log } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		// The mip build and the cookie copy's own build, each for both formats.
		expect(log).toEqual([
			'background build rgba8unorm',
			'background build rgba8unorm',
			'background build rgba8unorm-srgb',
			'background build rgba8unorm-srgb',
		]);
		await settle();
		replay(backend, drawList(texture(1, 64, 1, 3, G.VIEW_2D_ARRAY), [G.OP_GENERATE_MIPMAPS, 1, 0]));
		expect(log.filter((entry) => entry.startsWith('build'))).toEqual([]);
	});

	/**
	 * A backend whose mesh shader has many builds and whose bloom shader has two, with the count of
	 * the shader modules that its device made.
	 */
	async function preloading() {
		const builds = (shader: string, count: number) =>
			Object.fromEntries(
				Array.from({ length: count }, (_, permutation) => [
					`build${permutation}`,
					{
						...SHADER.main,
						permutation,
						wgsl: { ...SHADER.main.wgsl, source: `${shader} ${permutation}` },
					},
				]),
			);
		const held = { lit: builds('lit', 24), bloom: builds('bloom', 2) };
		const shaders = new Proxy(held, {
			get: (all, name) => (all as Record<string | symbol, unknown>)[name] ?? SHADER,
		}) as unknown as DeviceShaders;
		const { device, log } = fakeDevice();
		let made = 0;
		device.createShaderModule = () => {
			made++;
			return {} as GPUShaderModule;
		};
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', shaders);
		backend.moreShaders = { shaders, ready: () => true } as unknown as DeviceShaderSet;
		// The pipelines that make mip levels build in the background, and let go of their module.
		await settle();
		const start = { made, live: backend.liveModules };
		return {
			backend,
			log,
			objects: { lit: held.lit } as unknown as FirstUseShaders,
			pass: { bloom: held.bloom } as unknown as FirstUseShaders,
			/** The modules made, and those held, since the backend started. */
			modules: () => ({ made: made - start.made, live: backend.liveModules - start.live }),
		};
	}

	it('makes no shader module ahead for the scene’s objects, and drops a pass’s unused ones after the first frame', async () => {
		const { backend, objects, pass, modules } = await preloading();
		backend.precompile(['skinning', 'hash'], objects);
		expect(modules()).toEqual({ made: 0, live: 0 });
		backend.precompile(['bloom'], pass);
		expect(modules()).toEqual({ made: 2, live: 2 });
		backend.takeListing();
		expect(modules()).toEqual({ made: 2, live: 0 });
	});

	it('makes and holds no shader module for files that arrive after the first frame', async () => {
		const { backend, objects, pass, modules } = await preloading();
		backend.takeListing();
		backend.precompile(['skinning', 'hash'], objects);
		backend.precompile(['bloom'], pass);
		await settle();
		expect(modules()).toEqual({ made: 0, live: 0 });
	});

	it('builds the pipeline of a later object from a file that arrived after the first frame, and lets go of its module', async () => {
		const { backend, log, objects, modules } = await preloading();
		backend.takeListing();
		backend.precompile(['skinning', 'hash'], objects);
		log.length = 0;
		const permutation = 0;
		const words = drawList([
			G.OP_CREATE_RENDER_PIPELINE,
			...[1, G.TEMPLATE_INSTANCED_LIT, permutation],
			...[G.FORMAT_RGBA8_UNORM, G.FORMAT_DEPTH32_FLOAT, 1, 0, G.VERTEX_ALL, 0, 0],
		]);
		backend.prepare(words, 0, words.length);
		expect(modules()).toEqual({ made: 1, live: 1 });
		await settle();
		expect(log).toEqual(['background build rgba8unorm']);
		expect(backend.building).toBe(false);
		expect(modules()).toEqual({ made: 1, live: 0 });
	});

	it('skips a compute pass’s dispatches while its pipeline is pending, and runs them once it is built', async () => {
		const { device, log } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		log.length = 0;
		// A compute pass whose pipeline the list's front creates: it builds in the background, so the
		// pass sets a pipeline that is still pending and dispatches into nothing.
		const words = drawList(
			[G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_SKIN, 0],
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_SET_COMPUTE_PIPELINE, 1],
			[G.OP_DISPATCH, 2, 1, 1],
			[G.OP_END_COMPUTE_PASS],
		);
		const from = backend.prepare(words, 0, words.length);
		replayFrom(backend, words, from);
		expect(log.filter((entry) => entry.startsWith('dispatch'))).toEqual([]);
		expect(backend.counts.dispatches).toBe(0);
		await settle();
		replayFrom(backend, words, from);
		expect(log.filter((entry) => entry.startsWith('dispatch'))).toEqual(['dispatch 2 x 1 x 1']);
		expect(backend.counts.dispatches).toBe(1);
	});

	it('skips an add-on compute pass’s dispatches while its pipeline is pending, as it does a built-in pass’s', async () => {
		const { device, log } = fakeDevice();
		// An add-on's pass brings a whole WGSL module of its own, under a template id of its own.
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
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS, undefined, images);
		await settle();
		log.length = 0;
		const words = drawList(
			[G.OP_CREATE_COMPUTE_PIPELINE, 1, SHADING_CUSTOM_FIRST, G.FORMAT_RGBA16_FLOAT],
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_SET_COMPUTE_PIPELINE, 1],
			[G.OP_DISPATCH, 3, 1, 1],
			[G.OP_END_COMPUTE_PASS],
		);
		const from = backend.prepare(words, 0, words.length);
		replayFrom(backend, words, from);
		expect(log.filter((entry) => entry.startsWith('dispatch'))).toEqual([]);
		expect(backend.counts.dispatches).toBe(0);
		await settle();
		replayFrom(backend, words, from);
		expect(log.filter((entry) => entry.startsWith('dispatch'))).toEqual(['dispatch 3 x 1 x 1']);
		expect(backend.counts.dispatches).toBe(1);
	});

	it('draws no depth until the pipeline that shades the same surface is built', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
		await settle();
		const pipeline = (id: number): [number, ...number[]] => [
			G.OP_CREATE_RENDER_PIPELINE,
			...[id, G.TEMPLATE_INSTANCED_LIT, 0],
			...[G.FORMAT_RGBA8_UNORM, G.FORMAT_DEPTH32_FLOAT, 1, 0, G.VERTEX_ALL, 0, 0],
		];
		// The shared depth pipeline is there, and a new material's own builds until the test ends it.
		const shared = drawList(pipeline(2));
		backend.prepare(shared, 0, shared.length);
		await settle();
		const build = device.createRenderPipelineAsync.bind(device);
		let finish = () => {};
		const held = new Promise<void>((resolve) => {
			finish = resolve;
		});
		device.createRenderPipelineAsync = (descriptor) => held.then(() => build(descriptor));
		const words = drawList(
			pipeline(3),
			[G.OP_BEGIN_RENDER_PASS, ...[0, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, G.PASS_CLEAR_COLOR]],
			[G.OP_SET_PIPELINE, 2, 3],
			[G.OP_DRAW, 3, 1, 0, 0],
			[G.OP_SET_PIPELINE, 2],
			[G.OP_DRAW, 6, 1, 0, 0],
			[G.OP_SET_PIPELINE, 3],
			[G.OP_DRAW, 9, 1, 0, 0],
			[G.OP_END_RENDER_PASS],
		);
		const from = backend.prepare(words, 0, words.length);
		replayFrom(backend, words, from);
		// Only the draw that names no other pipeline draws, and the others count as skipped.
		expect([backend.counts.drawCalls, backend.counts.skippedDraws]).toEqual([1, 2]);
		// The counts add up: all three draws draw now, and no more are skipped.
		finish();
		await settle();
		replayFrom(backend, words, from);
		expect([backend.counts.drawCalls, backend.counts.skippedDraws]).toEqual([4, 2]);
	});

	it('keeps a list waiting only for the pipelines that it dispatches or draws with, its bundles’ too', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
		await settle();
		// The preset that runs has built its compute pipeline.
		const running = drawList([G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_SKIN, 0]);
		backend.prepare(running, 0, running.length);
		await settle();
		// A frame of another preset starts its pipelines ahead, a compute pipeline and the render
		// pipeline of a bundle, which build until the test ends them.
		const ends: (() => void)[] = [];
		const later = () =>
			new Promise((resolve) => ends.push(() => resolve({ getBindGroupLayout: () => ({}) })));
		device.createComputePipelineAsync = later as unknown as GPUDevice['createComputePipelineAsync'];
		device.createRenderPipelineAsync = later as unknown as GPUDevice['createRenderPipelineAsync'];
		const ahead = drawList(
			[G.OP_CREATE_COMPUTE_PIPELINE, 2, G.TEMPLATE_CULL, 0],
			[
				G.OP_CREATE_RENDER_PIPELINE,
				...[3, G.TEMPLATE_INSTANCED_LIT, 0],
				...[G.FORMAT_RGBA8_UNORM, G.FORMAT_DEPTH32_FLOAT, 1, 0, G.VERTEX_ALL, 0, 0],
			],
			[G.OP_BEGIN_BUNDLE, 5, G.FORMAT_CANVAS, G.FORMAT_NONE, 1],
			[G.OP_SET_PIPELINE, 3],
			[G.OP_DRAW, 3, 1, 0, 0],
			[G.OP_END_BUNDLE],
		);
		replayFrom(backend, ahead, backend.prepare(ahead, 0, ahead.length, true), false);
		expect(backend.building).toBe(true);
		const dispatches = (id: number) =>
			drawList(
				[G.OP_BEGIN_COMPUTE_PASS],
				[G.OP_SET_COMPUTE_PIPELINE, id],
				[G.OP_DISPATCH, 1, 1, 1],
				[G.OP_END_COMPUTE_PASS],
			);
		const bundle = drawList(
			[G.OP_BEGIN_RENDER_PASS, ...[0, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, G.PASS_CLEAR_COLOR]],
			[G.OP_EXECUTE_BUNDLES, 1, 5],
			[G.OP_END_RENDER_PASS],
		);
		const waits = (words: Uint32Array) => backend.waitsFor(words, 0, words.length);
		expect([waits(dispatches(1)), waits(dispatches(2)), waits(bundle)]).toEqual([
			false,
			true,
			true,
		]);
		for (const end of ends.splice(0)) end();
		await settle();
		expect(backend.building).toBe(false);
		expect([waits(dispatches(2)), waits(bundle)]).toEqual([false, false]);
	});

	it("names each preset whose pipelines built ahead still build, a shared one's too, and counts none of the scene's own", async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
		await settle();
		const ends: (() => void)[] = [];
		const later = () =>
			new Promise((resolve) => ends.push(() => resolve({ getBindGroupLayout: () => ({}) })));
		device.createComputePipelineAsync = later as unknown as GPUDevice['createComputePipelineAsync'];
		device.createRenderPipelineAsync = later as unknown as GPUDevice['createRenderPipelineAsync'];
		const [MEDIUM, ULTRA] = [1, 3];
		// Ultra's frame builds a compute pipeline of its own and a render pipeline that it shares with
		// Medium. Medium's frame, later, builds a compute pipeline and draws with the shared one. The
		// scene builds its own content.
		const ultra = drawList(
			[G.OP_CREATE_COMPUTE_PIPELINE, 2, G.TEMPLATE_CULL, 0],
			[
				G.OP_CREATE_RENDER_PIPELINE,
				...[3, G.TEMPLATE_INSTANCED_LIT, 0],
				...[G.FORMAT_RGBA8_UNORM, G.FORMAT_DEPTH32_FLOAT, 1, 0, G.VERTEX_ALL, 0, 0],
			],
		);
		backend.prepare(ultra, 0, ultra.length, true, ULTRA);
		const medium = drawList(
			[G.OP_CREATE_COMPUTE_PIPELINE, 4, G.TEMPLATE_CULL, 1],
			[G.OP_BEGIN_BUNDLE, 5, G.FORMAT_CANVAS, G.FORMAT_NONE, 1],
			[G.OP_SET_PIPELINE, 3],
			[G.OP_DRAW, 3, 1, 0, 0],
			[G.OP_END_BUNDLE],
		);
		backend.prepare(medium, 0, medium.length, true, MEDIUM);
		const own = drawList([G.OP_CREATE_COMPUTE_PIPELINE, 6, G.TEMPLATE_SKIN, 0]);
		backend.prepare(own, 0, own.length, false);
		// The builds of Ultra's compute, the shared render, Medium's compute and the scene's.
		expect(ends).toHaveLength(4);
		const end = async (k: number) => {
			ends[k]?.();
			await settle();
			return backend.aheadWaiting();
		};
		expect(backend.aheadWaiting()).toBe((1 << MEDIUM) | (1 << ULTRA));
		// Medium waits for the shared pipeline still.
		expect(await end(2)).toBe((1 << MEDIUM) | (1 << ULTRA));
		// Medium's pipelines have built while Ultra's own still builds.
		expect(await end(1)).toBe(1 << ULTRA);
		expect(await end(0)).toBe(0);
		expect(backend.building).toBe(true);
		// A pipeline that builds ahead and is destroyed while it builds keeps no preset waiting.
		const HIGH = 2;
		const high = drawList([
			G.OP_CREATE_RENDER_PIPELINE,
			...[7, G.TEMPLATE_INSTANCED_LIT, 0],
			...[G.FORMAT_RGBA8_UNORM, G.FORMAT_DEPTH32_FLOAT, 1, 0, G.VERTEX_ALL, 0, 0],
		]);
		backend.prepare(high, 0, high.length, true, HIGH);
		expect(backend.aheadWaiting()).toBe(1 << HIGH);
		const destroy = drawList([G.OP_DESTROY_PIPELINE, 7]);
		replayFrom(backend, destroy, 0, false);
		expect(backend.aheadWaiting()).toBe(0);
	});

	it("waits for a scene's build that starts before its pipeline's command, and builds nothing early for a list that builds ahead", async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		const started: number[] = [];
		device.createComputePipelineAsync = (() => {
			started.push(started.length);
			return new Promise(() => {});
		}) as unknown as GPUDevice['createComputePipelineAsync'];
		backend.waitForPrograms = true;
		// A list building ahead creates a compute pipeline after other commands: it builds at its
		// command, and nothing builds early.
		const ahead = drawList(
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_CREATE_COMPUTE_PIPELINE, 4, G.TEMPLATE_SKIN, 0],
			[G.OP_END_COMPUTE_PASS],
		);
		backend.prepare(ahead, 0, ahead.length, true, 1);
		expect(started).toEqual([]);
		// The scene's list does: its pipeline has no entry yet, and the frame waits for the build.
		const scene = drawList(
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_CREATE_COMPUTE_PIPELINE, 5, G.TEMPLATE_SKIN, 0],
			[G.OP_END_COMPUTE_PASS],
		);
		const rest = backend.prepare(scene, 0, scene.length);
		expect(started).toEqual([0]);
		const play = drawList([G.OP_BEGIN_COMPUTE_PASS], [G.OP_END_COMPUTE_PASS]);
		expect([backend.building, backend.waitsFor(scene, rest, scene.length)]).toEqual([true, true]);
		expect(backend.waitsFor(play, 0, play.length)).toBe(true);
	});

	it('holds the builds ahead after a stall until a list that does not build ahead sets them', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		const started: string[] = [];
		const ends: (() => void)[] = [];
		const built = { getBindGroupLayout: () => ({}) };
		device.createComputePipelineAsync = (() => {
			started.push('compute');
			return new Promise((resolve) => ends.push(() => resolve(built)));
		}) as unknown as GPUDevice['createComputePipelineAsync'];
		// One build ahead started before the stall; the next lists that build ahead hand none over.
		const first = drawList([G.OP_CREATE_COMPUTE_PIPELINE, 2, G.TEMPLATE_CULL, 0]);
		backend.prepare(first, 0, first.length, true);
		expect(started).toEqual(['compute']);
		backend.holdAhead = true;
		const second = drawList([G.OP_CREATE_COMPUTE_PIPELINE, 3, G.TEMPLATE_CULL, 1]);
		backend.prepare(second, 0, second.length, true);
		// A pipeline that the list creates after other commands, as an add-on's compute pass does,
		// is held too, and builds neither in the background nor at once.
		device.createComputePipeline = (() => {
			started.push('compute at once');
			return built;
		}) as unknown as GPUDevice['createComputePipeline'];
		const third = drawList(
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_CREATE_COMPUTE_PIPELINE, 4, G.TEMPLATE_SKIN, 0],
			[G.OP_END_COMPUTE_PASS],
		);
		replayFrom(backend, third, backend.prepare(third, 0, third.length, true), false);
		for (const end of ends.splice(0)) end();
		await settle();
		// The last list building ahead counts the one pipeline that it asked for, which is not built.
		expect(backend.aheadUnbuilt).toBe(1);
		// The held builds count as no build, so a switch or a settle that waits for quiet ends.
		expect(backend.building).toBe(false);
		expect(backend.pendingBuilds).toBe(0);
		expect(started).toEqual(['compute']);
		// A frame of the preset that runs, which never dispatches with them, keeps them held, and
		// waits for neither.
		const play = drawList([G.OP_BEGIN_COMPUTE_PASS], [G.OP_END_COMPUTE_PASS]);
		expect(backend.waitsFor(play, backend.prepare(play, 0, play.length), play.length)).toBe(false);
		expect(backend.building).toBe(false);
		expect(started).toEqual(['compute']);
		// The switch to their preset dispatches with one, which then builds, and its frame waits.
		const switched = drawList(
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_SET_COMPUTE_PIPELINE, 3],
			[G.OP_DISPATCH, 1, 1, 1],
			[G.OP_END_COMPUTE_PASS],
		);
		const rest = backend.prepare(switched, 0, switched.length);
		expect(backend.building).toBe(true);
		expect(started).toEqual(['compute', 'compute']);
		expect(backend.waitsFor(switched, rest, switched.length)).toBe(true);
		for (const end of ends.splice(0)) end();
		await settle();
		expect(backend.waitsFor(switched, rest, switched.length)).toBe(false);
		// The one that no list set stays held.
		expect(backend.building).toBe(false);
		expect(started).toEqual(['compute', 'compute']);
	});

	it('builds a held pipeline once a list of the scene creates it again, before any list draws with it', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		const ends: (() => void)[] = [];
		const built = { getBindGroupLayout: () => ({}) };
		let starts = 0;
		device.createComputePipelineAsync = (() => {
			starts++;
			return new Promise((resolve) => ends.push(() => resolve(built)));
		}) as unknown as GPUDevice['createComputePipelineAsync'];
		const create = (id: number) => drawList([G.OP_CREATE_COMPUTE_PIPELINE, id, G.TEMPLATE_CULL, 0]);
		const early = create(2);
		const late = create(3);
		backend.prepare(early, 0, early.length, true);
		backend.holdAhead = true;
		backend.prepare(late, 0, late.length, true);
		expect(starts).toBe(1);
		expect(backend.building).toBe(true);
		for (const end of ends.splice(0)) end();
		await settle();
		expect(backend.building).toBe(false);
		// The core cannot tell which of the two waits, so it creates both again: one build starts, and
		// the pipeline that is there stays.
		const again = Uint32Array.of(...early, ...late);
		backend.prepare(again, 0, again.length);
		expect(backend.building).toBe(true);
		expect(backend.pendingBuilds).toBe(1);
		expect(starts).toBe(2);
		for (const end of ends.splice(0)) end();
		await settle();
		expect(backend.building).toBe(false);
		// A list building ahead that names it later counts nothing.
		const sets = drawList(
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_SET_COMPUTE_PIPELINE, 2],
			[G.OP_SET_COMPUTE_PIPELINE, 3],
			[G.OP_END_COMPUTE_PASS],
		);
		backend.prepare(sets, 0, sets.length, true);
		expect(backend.aheadUnbuilt).toBe(0);
		expect(starts).toBe(2);
	});

	it('releases a held pipeline that only a bundle sets, once a list that does not build ahead runs that bundle', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		const ends: (() => void)[] = [];
		let starts = 0;
		device.createRenderPipelineAsync = (() => {
			starts++;
			return new Promise((resolve) => ends.push(() => resolve({})));
		}) as unknown as GPUDevice['createRenderPipelineAsync'];
		backend.holdAhead = true;
		// After a stall, a frame of another preset creates a pipeline that only its bundle draws with.
		const ahead = drawList(
			[
				G.OP_CREATE_RENDER_PIPELINE,
				...[3, G.TEMPLATE_INSTANCED_LIT, 0],
				...[G.FORMAT_RGBA8_UNORM, G.FORMAT_DEPTH32_FLOAT, 1, 0, G.VERTEX_ALL, 0, 0],
			],
			[G.OP_BEGIN_BUNDLE, 5, G.FORMAT_CANVAS, G.FORMAT_NONE, 1],
			[G.OP_SET_PIPELINE, 3],
			[G.OP_DRAW, 3, 1, 0, 0],
			[G.OP_END_BUNDLE],
		);
		replayFrom(backend, ahead, backend.prepare(ahead, 0, ahead.length, true), false);
		expect([backend.building, starts]).toEqual([false, 0]);
		// The switch's frame runs that bundle, which sets the pipeline, so it builds and the frame
		// waits for it rather than drawing without it.
		const bundle = drawList(
			[G.OP_BEGIN_RENDER_PASS, ...[0, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, G.PASS_CLEAR_COLOR]],
			[G.OP_EXECUTE_BUNDLES, 1, 5],
			[G.OP_END_RENDER_PASS],
		);
		const rest = backend.prepare(bundle, 0, bundle.length);
		expect([backend.building, starts]).toEqual([true, 1]);
		expect(backend.waitsFor(bundle, rest, bundle.length)).toBe(true);
		for (const end of ends.splice(0)) end();
		await settle();
		expect(backend.building).toBe(false);
		expect(backend.waitsFor(bundle, rest, bundle.length)).toBe(false);
	});

	it('counts what each held frame asks for that is not built, whichever frame asked first', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		backend.holdAhead = true;
		const pipeline = (id: number): [number, ...number[]] => [
			G.OP_CREATE_RENDER_PIPELINE,
			...[id, G.TEMPLATE_INSTANCED_LIT, 0],
			...[G.FORMAT_RGBA8_UNORM, G.FORMAT_DEPTH32_FLOAT, 1, 0, G.VERTEX_ALL, 0, 0],
		];
		const pass: [number, ...number[]] = [
			G.OP_BEGIN_RENDER_PASS,
			...[0, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, G.PASS_CLEAR_COLOR],
		];
		// The scene's own frame built a pipeline before the stall, which no switch builds again.
		backend.holdAhead = false;
		const own = drawList(pipeline(2));
		backend.prepare(own, 0, own.length);
		await settle();
		expect(backend.building).toBe(false);
		backend.holdAhead = true;
		// A start at Medium builds Low ahead first. Low's frame creates a pipeline that High draws
		// with too, and draws with the built one.
		const low = drawList(
			pipeline(3),
			pass,
			[G.OP_SET_PIPELINE, 3],
			[G.OP_DRAW, 3, 1, 0, 0],
			[G.OP_SET_PIPELINE, 2],
			[G.OP_DRAW, 3, 1, 0, 0],
			[G.OP_END_RENDER_PASS],
		);
		backend.prepare(low, 0, low.length, true);
		expect(backend.aheadUnbuilt).toBe(1);
		// High's frame creates one of its own and draws with both, so the switch to High builds two,
		// though Low's frame asked for the first.
		const high = drawList(
			pipeline(4),
			pass,
			[G.OP_SET_PIPELINE, 3],
			[G.OP_DRAW, 3, 1, 0, 0],
			[G.OP_SET_PIPELINE, 4],
			[G.OP_DRAW, 3, 1, 0, 0],
			[G.OP_END_RENDER_PASS],
		);
		backend.prepare(high, 0, high.length, true);
		expect(backend.aheadUnbuilt).toBe(2);
		// A frame that draws with a pipeline only through a bundle that an earlier frame recorded
		// counts it too.
		const recorded = drawList(
			pipeline(6),
			[G.OP_BEGIN_BUNDLE, 5, G.FORMAT_CANVAS, G.FORMAT_NONE, 1],
			[G.OP_SET_PIPELINE, 6],
			[G.OP_DRAW, 3, 1, 0, 0],
			[G.OP_END_BUNDLE],
		);
		replayFrom(backend, recorded, backend.prepare(recorded, 0, recorded.length, true), false);
		const bundled = drawList(pass, [G.OP_EXECUTE_BUNDLES, 1, 5], [G.OP_END_RENDER_PASS]);
		backend.prepare(bundled, 0, bundled.length, true);
		expect(backend.aheadUnbuilt).toBe(1);
	});

	it('keeps a held list waiting for every pipeline of its scene, and for no failed one', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		// Each build waits until the test settles it, with a pipeline or with a refusal.
		const builds: { resolve: (value: unknown) => void; reject: (error: unknown) => void }[] = [];
		device.createComputePipelineAsync = (() =>
			new Promise((resolve, reject) =>
				builds.push({ resolve, reject }),
			)) as unknown as GPUDevice['createComputePipelineAsync'];
		const renders: { resolve: (value: unknown) => void; reject: (error: unknown) => void }[] = [];
		device.createRenderPipelineAsync = (() =>
			new Promise((resolve, reject) =>
				renders.push({ resolve, reject }),
			)) as unknown as GPUDevice['createRenderPipelineAsync'];
		const built = { getBindGroupLayout: () => ({}) };
		// A frame of another preset builds a pipeline ahead.
		const ahead = drawList([G.OP_CREATE_COMPUTE_PIPELINE, 2, G.TEMPLATE_CULL, 0]);
		backend.prepare(ahead, 0, ahead.length, true);
		// The held frame creates pipelines that only a later frame dispatches or draws with.
		const held = drawList(
			[G.OP_CREATE_COMPUTE_PIPELINE, 4, G.TEMPLATE_SKIN, 0],
			[
				G.OP_CREATE_RENDER_PIPELINE,
				...[7, G.TEMPLATE_INSTANCED_LIT, 0],
				...[G.FORMAT_RGBA8_UNORM, G.FORMAT_DEPTH32_FLOAT, 1, 0, G.VERTEX_ALL, 0, 0],
			],
		);
		const rest = backend.prepare(held, 0, held.length);
		expect(backend.building).toBe(true);
		expect(backend.waitsFor(held, rest, held.length)).toBe(true);
		(builds[1] as (typeof builds)[number]).resolve(built);
		await settle();
		expect(backend.waitsFor(held, rest, held.length)).toBe(true);
		(renders[0] as (typeof renders)[number]).resolve(built);
		await settle();
		// Only the build ahead is left, which the held frame does not dispatch with.
		expect(backend.building).toBe(true);
		expect(backend.waitsFor(held, rest, held.length)).toBe(false);
		// A pipeline whose build failed keeps no frame waiting, even one that dispatches with it,
		// while the build ahead still runs.
		const failing = drawList(
			[G.OP_CREATE_COMPUTE_PIPELINE, 6, G.TEMPLATE_CULL, 1],
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_SET_COMPUTE_PIPELINE, 6],
			[G.OP_DISPATCH, 1, 1, 1],
			[G.OP_END_COMPUTE_PASS],
		);
		const from = backend.prepare(failing, 0, failing.length);
		expect(backend.waitsFor(failing, from, failing.length)).toBe(true);
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		(builds[2] as (typeof builds)[number]).reject(new Error('the shader is refused'));
		await settle();
		warn.mockRestore();
		expect(backend.building).toBe(true);
		expect(backend.waitsFor(failing, from, failing.length)).toBe(false);
		// The replay still reports the failure.
		expect(() => replayFrom(backend, failing, from)).toThrow('a pipeline failed to build');
	});

	it('keeps the mark of a parked pipeline built ahead once its shader arrives and it builds', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
		await settle();
		let asked = 0;
		device.createRenderPipelineAsync = (() => {
			asked++;
			return new Promise(() => {});
		}) as unknown as GPUDevice['createRenderPipelineAsync'];
		let arrived = false;
		backend.moreShaders = { ready: () => arrived } as unknown as DeviceShaderSet;
		// A frame of another preset creates a pipeline whose shader has not arrived, so it parks.
		const ahead = drawList([
			G.OP_CREATE_RENDER_PIPELINE,
			...[2, G.TEMPLATE_INSTANCED_LIT, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_DEPTH32_FLOAT],
			...[1, 0, G.VERTEX_ALL, 0, 0],
		]);
		backend.prepare(ahead, 0, ahead.length, true);
		const held = drawList([G.OP_BEGIN_COMPUTE_PASS], [G.OP_END_COMPUTE_PASS]);
		const rest = backend.prepare(held, 0, held.length);
		expect(backend.building).toBe(true);
		// A pipeline that waits for its shader file runs no build, so it keeps no round waiting,
		// however long the file takes, or if it never arrives.
		expect(backend.buildsCompiling).toBe(0);
		expect(backend.waitsFor(held, rest, held.length)).toBe(false);
		// The shader arrives while a held frame is prepared, and the pipeline starts to build.
		arrived = true;
		// A whole number of ms, so that adding a stuck build's time to it rounds to nothing.
		const start = Math.ceil(performance.now());
		let now = start;
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			expect(backend.building).toBe(true);
			expect(asked).toBe(1);
			expect(backend.buildsCompiling).toBe(1);
			// The build never ends, so once it compiled for a stuck build's time it no longer counts.
			now = start + STUCK_BUILD_MS;
			expect(backend.building).toBe(true);
			expect(backend.buildsCompiling).toBe(0);
		} finally {
			clock.mockRestore();
		}
		expect(backend.waitsFor(held, rest, held.length)).toBe(false);
	});

	it('lists the pipelines that the lists before the first frame create, once', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		const words = drawList(
			[G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_SKIN, 0],
			[G.OP_CREATE_COMPUTE_PIPELINE, 2, G.TEMPLATE_CULL, 0],
		);
		backend.prepare(words, 0, words.length);
		expect(backend.takeListing()?.list).toEqual(
			earlyList(
				G.OP_CREATE_COMPUTE_PIPELINE,
				G.TEMPLATE_SKIN,
				0,
				G.OP_CREATE_COMPUTE_PIPELINE,
				G.TEMPLATE_CULL,
				0,
			),
		);
		// After the first frame, the lists create pipelines that no list keeps.
		backend.prepare(drawList([G.OP_CREATE_COMPUTE_PIPELINE, 3, G.TEMPLATE_CULL, 0]), 0, 4);
		expect(backend.takeListing()).toBeUndefined();
	});

	it('matches a stored list by content key when custom compute shaders load in the other order', async () => {
		const operands = (permutation: number) => [permutation];
		const keyedList: PipelineList = {
			commands: [
				{
					op: G.OP_CREATE_COMPUTE_PIPELINE,
					template: { key: 'a', place: 0 },
					operands: operands(2),
				},
				{
					op: G.OP_CREATE_COMPUTE_PIPELINE,
					template: { key: 'b', place: 0 },
					operands: operands(4),
				},
			],
		};
		const numericList: PipelineList = {
			commands: [
				{
					op: G.OP_CREATE_COMPUTE_PIPELINE,
					template: G.TEMPLATE_CUSTOM_FIRST,
					operands: operands(2),
				},
				{
					op: G.OP_CREATE_COMPUTE_PIPELINE,
					template: G.TEMPLATE_CUSTOM_FIRST + 1,
					operands: operands(4),
				},
			],
		};
		const start = async (order: readonly (readonly [string, number])[]) => {
			const { device, log } = fakeDevice();
			const images = new ImageTable();
			const backend = new WebGPUBackend(
				device,
				undefined,
				'rgba8unorm',
				SHADERS,
				undefined,
				images,
			);
			await settle();
			log.length = 0;
			for (const [name, template] of order)
				images.setShader(template, {
					kind: 'compute',
					key: name,
					place: 0,
					variants: {
						compute: {
							permutation: 0,
							wgsl: { source: `@compute @workgroup_size(1) fn ${name}() {}`, pipelines: {} },
							glsl: null,
						},
					},
					locations: [],
					textures: 0,
				});
			return {
				backend,
				builds: () => log.filter((entry) => entry.includes('build compute')).length,
			};
		};
		const swapped = [
			['b', G.TEMPLATE_CUSTOM_FIRST],
			['a', G.TEMPLATE_CUSTOM_FIRST + 1],
		] as const;
		const words = drawList(
			[G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_CUSTOM_FIRST, 4],
			[G.OP_CREATE_COMPUTE_PIPELINE, 2, G.TEMPLATE_CUSTOM_FIRST + 1, 2],
		);
		const keyed = await start(swapped);
		keyed.backend.buildEarly(keyedList);
		await settle();
		expect(keyed.builds()).toBe(2);
		keyed.backend.prepare(words, 0, words.length);
		await settle();
		expect(keyed.builds()).toBe(2);
		expect(keyed.backend.takeListing()?.list?.commands.map((command) => command.template)).toEqual([
			{ key: 'b', place: 0 },
			{ key: 'a', place: 0 },
		]);
		const numbered = await start(swapped);
		numbered.backend.buildEarly(numericList);
		await settle();
		expect(numbered.builds()).toBe(2);
		numbered.backend.prepare(words, 0, words.length);
		await settle();
		expect(numbered.builds()).toBe(4);
	});

	it('builds nothing ahead where builds ahead stalled the page', async () => {
		const { device, log } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		log.length = 0;
		const { slots } = controlViews(createControlBuffer(false));
		backend.watchStall(slots);
		Atomics.store(slots, Slot.BuildsAheadStall, 1);
		backend.buildEarly(earlyList(G.OP_CREATE_COMPUTE_PIPELINE, G.TEMPLATE_SKIN, 0));
		expect(log).toEqual([]);
		backend.destroy();
	});

	it('builds a stored list ahead of its commands, which take the builds instead of building again', async () => {
		const { device, log } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		log.length = 0;
		backend.buildEarly(earlyList(G.OP_CREATE_COMPUTE_PIPELINE, G.TEMPLATE_SKIN, 0));
		expect(log).toEqual(['background build compute']);
		await settle();
		const words = drawList(
			[G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_SKIN, 0],
			[G.OP_CREATE_COMPUTE_PIPELINE, 2, G.TEMPLATE_CULL, 0],
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_SET_COMPUTE_PIPELINE, 1],
			[G.OP_DISPATCH, 2, 1, 1],
			[G.OP_END_COMPUTE_PASS],
		);
		const from = backend.prepare(words, 0, words.length);
		// The listed pipeline is built already, and the other one builds now.
		expect(log).toEqual(['background build compute', 'background build compute']);
		expect(backend.counts.pipelines).toBe(2);
		await settle();
		expect(backend.building).toBe(false);
		replayFrom(backend, words, from);
		expect(log.filter((entry) => entry.startsWith('dispatch'))).toEqual(['dispatch 2 x 1 x 1']);
	});

	/** A fresh backend, and how many shader modules and compute pipelines it made since. */
	async function counting() {
		const { device, log } = fakeDevice();
		let modules = 0;
		device.createShaderModule = () => {
			modules++;
			return {} as GPUShaderModule;
		};
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		log.length = 0;
		modules = 0;
		const made = () => ({
			modules,
			builds: log.filter((entry) => entry.endsWith('build compute')).length,
		});
		return { backend, made };
	}

	const OCCLUSION = [
		G.TEMPLATE_OCCLUSION_EARLY,
		G.TEMPLATE_OCCLUSION_LATE,
		G.TEMPLATE_DEPTH_PYRAMID,
	];
	const occlusionCommands = drawList(
		...OCCLUSION.map((template, k): [number, ...number[]] => [
			G.OP_CREATE_COMPUTE_PIPELINE,
			...[k + 1, template, 0],
		]),
	);

	it('makes no shader module for a command that takes a build under way', async () => {
		const { backend, made } = await counting();
		backend.buildEarly(earlyList(G.OP_CREATE_COMPUTE_PIPELINE, G.TEMPLATE_SKIN, 0));
		await settle();
		expect(made()).toEqual({ modules: 1, builds: 1 });
		const words = drawList([G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_SKIN, 0]);
		backend.prepare(words, 0, words.length);
		await settle();
		expect(made()).toEqual({ modules: 1, builds: 1 });
	});

	it('gives the builds of a preloaded feature to the commands that ask for them', async () => {
		const { backend, made } = await counting();
		backend.precompile(['occlusion'], {});
		await settle();
		const first = made();
		expect(first.builds).toBe(OCCLUSION.length);
		backend.prepare(occlusionCommands, 0, occlusionCommands.length);
		await settle();
		expect(made()).toEqual(first);
		expect(backend.building).toBe(false);
		expect(backend.counts.pipelines).toBe(OCCLUSION.length);
	});

	it.each(['before', 'after'])(
		'builds a preloaded feature once whose file comes %s the list of the last start',
		async (when) => {
			const { backend, made } = await counting();
			const list = OCCLUSION.flatMap((template) => [G.OP_CREATE_COMPUTE_PIPELINE, template, 0]);
			if (when === 'before') backend.precompile(['occlusion'], {});
			backend.buildEarly(earlyList(...list));
			if (when === 'after') backend.precompile(['occlusion'], {});
			backend.prepare(occlusionCommands, 0, occlusionCommands.length);
			await settle();
			expect(made().builds).toBe(OCCLUSION.length);
		},
	);

	it('takes the built pipeline of a preloaded feature for a command during play', async () => {
		const { backend, made } = await counting();
		backend.precompile(['occlusion'], {});
		await settle();
		const first = made();
		replay(backend, occlusionCommands);
		expect(made()).toEqual(first);
		expect(backend.counts.pipelines).toBe(OCCLUSION.length);
	});

	it('warns of no pipeline that a stop of the backend keeps from building', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		const rejects: ((error: Error) => void)[] = [];
		device.createComputePipelineAsync = () =>
			new Promise((_, reject) => {
				rejects.push(reject);
			});
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			backend.prepare(occlusionCommands, 0, occlusionCommands.length);
			expect(rejects.length).toBeGreaterThan(0);
			backend.destroy();
			for (const reject of rejects) reject(new Error('the device is gone'));
			await settle();
			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});

	it('waits for a listed build that is still running when its command comes', async () => {
		const { device, log } = fakeDevice();
		let finish: (pipeline: unknown) => void = () => {};
		const later = new Promise((resolve) => {
			finish = resolve;
		});
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		(
			device as unknown as { createComputePipelineAsync: () => Promise<unknown> }
		).createComputePipelineAsync = () => {
			log.push('slow build compute');
			return later;
		};
		log.length = 0;
		backend.buildEarly(earlyList(G.OP_CREATE_COMPUTE_PIPELINE, G.TEMPLATE_SKIN, 0));
		const words = drawList([G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_SKIN, 0]);
		backend.prepare(words, 0, words.length);
		expect(log).toEqual(['slow build compute']);
		expect(backend.building).toBe(true);
		finish({ getBindGroupLayout: () => ({}) });
		await settle();
		expect(backend.building).toBe(false);
	});

	/** The operands after its id of a lit pipeline that receives shadows. */
	const RECEIVER = [
		...[G.TEMPLATE_INSTANCED_LIT, G.PERMUTATION_RECEIVE_SHADOWS, G.FORMAT_RGBA8_UNORM],
		...[G.FORMAT_DEPTH32_FLOAT, 1, 0, G.VERTEX_ALL, 0, 0],
	];
	const PLAIN_BUILD = 'background build rgba8unorm';

	/** The function of a surface shader that the wetness part replaces. */
	const DRY = `fn wet_look(id: u32, relative: vec3<f32>, color: vec3<f32>, roughness: f32, metalness: f32) -> vec4<f32> {
    return vec4<f32>(color, roughness);
}
`;

	/** A function of a surface shader that reads the sun's shadow, which takes the soft edges. */
	const READS_SHADOWS = 'fn sun_reads() -> f32 { return sun_shadow_unmixed(); }\n';

	/** A backend whose shaders all draw surfaces, and the way for a material to ask for wetness. */
	const receiving = async () => {
		const { device, log } = fakeDevice();
		const images = new ImageTable();
		const { wgsl } = SHADER.main;
		const shader = {
			main: {
				...SHADER.main,
				permutation: G.PERMUTATION_RECEIVE_SHADOWS,
				wgsl: wgsl && { ...wgsl, source: `${wgsl.source}\n${DRY}\n${READS_SHADOWS}` },
			},
		};
		const shaders = new Proxy({}, { get: () => shader }) as unknown as DeviceShaders;
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', shaders, undefined, images);
		await settle();
		log.length = 0;
		const built = async () => {
			for (let tries = 0; backend.building && tries < 200; tries++) await Bun.sleep(5);
			expect(backend.building).toBe(false);
		};
		return {
			backend,
			log,
			built,
			wet: () => images.preloads.add('wetness'),
			soften: () => images.preloads.add(SUN_JOIN_PRELOAD),
		};
	};

	// A list from a release that knew no code on first use carries no mark, as one of a start without.
	it('takes the builds of an unmarked list while the surfaces are dry, and builds anew once a material has asked for wetness', async () => {
		for (const asks of [false, true]) {
			const { backend, log, built, wet } = await receiving();
			backend.buildEarly(earlyList(G.OP_CREATE_RENDER_PIPELINE, ...RECEIVER));
			expect(log).toEqual([PLAIN_BUILD]);
			if (asks) wet();
			const words = drawList([G.OP_CREATE_RENDER_PIPELINE, 1, ...RECEIVER]);
			backend.prepare(words, 0, words.length);
			await built();
			expect(log).toEqual(asks ? [PLAIN_BUILD, PLAIN_BUILD] : [PLAIN_BUILD]);
		}
	});

	// A list from a release that knew no code on first use carries no mark, as one of a start without.
	it('takes the builds of an unmarked list while the edges are hard, and builds anew once a light has asked for soft ones', async () => {
		const joins = spyOn(SunJoiner.prototype, 'join').mockImplementation(
			(source: string) => `${source}\n// soft edges`,
		);
		try {
			for (const soft of [false, true]) {
				const { backend, log, built, soften } = await receiving();
				backend.buildEarly(earlyList(G.OP_CREATE_RENDER_PIPELINE, ...RECEIVER));
				expect(log).toEqual([PLAIN_BUILD]);
				if (soft) soften();
				const words = drawList([G.OP_CREATE_RENDER_PIPELINE, 1, ...RECEIVER]);
				backend.prepare(words, 0, words.length);
				await built();
				expect(log).toEqual(soft ? [PLAIN_BUILD, PLAIN_BUILD] : [PLAIN_BUILD]);
			}
		} finally {
			joins.mockRestore();
		}
	});

	it('builds a pipeline inside the frame anew when its shader took code after its build ahead started', async () => {
		for (const asks of [false, true]) {
			const { backend, log, built, wet } = await receiving();
			const words = drawList(
				[G.OP_BEGIN_COMPUTE_PASS],
				[G.OP_END_COMPUTE_PASS],
				[G.OP_CREATE_RENDER_PIPELINE, 1, ...RECEIVER],
			);
			const from = backend.prepare(words, 0, words.length);
			expect(log).toEqual([PLAIN_BUILD]);
			if (asks) wet();
			await built();
			await Bun.sleep(asks ? 50 : 0);
			await built();
			log.length = 0;
			replayFrom(backend, words, from);
			expect(log.filter((entry) => entry.includes('build'))).toHaveLength(asks ? 1 : 0);
		}
	});

	it('counts a pipeline whose build with a part took over from the one without', async () => {
		const { backend, built, wet } = await receiving();
		const words = drawList([G.OP_CREATE_RENDER_PIPELINE, 1, ...RECEIVER]);
		backend.prepare(words, 0, words.length);
		await built();
		expect(backend.replaced).toBe(0);
		wet();
		for (let tries = 0; backend.replaced === 0 && tries < 200; tries++) {
			await built();
			await Bun.sleep(5);
		}
		expect(backend.replaced).toBe(1);
	});

	it('keeps a pipeline whose build with a part the loaded set lacks', async () => {
		const missing: number[] = [];
		receiveMissingVariants((_, word) => missing.push(word));
		const { backend, built, wet } = await receiving();
		const words = drawList([G.OP_CREATE_RENDER_PIPELINE, 1, ...RECEIVER]);
		backend.prepare(words, 0, words.length);
		await built();
		const { renderPipelines } = backend as unknown as { renderPipelines: unknown[] };
		const old = renderPipelines[1];
		expect(old).toBeDefined();
		const logged = spyOn(console, 'error').mockImplementation(() => {});
		const lacks = spyOn(backend as unknown as { buildRender: () => void }, 'buildRender');
		lacks.mockImplementation(() => {
			throw new MissingVariantError(G.PERMUTATION_RECEIVE_SHADOWS, 'no such build');
		});
		wet();
		await built();
		await Bun.sleep(50);
		await built();
		expect(renderPipelines[1]).toBe(old);
		expect(backend.replaced).toBe(0);
		expect([missing, logged.mock.calls]).toEqual([[G.PERMUTATION_RECEIVE_SHADOWS], []]);
		logged.mockRestore();
		receiveMissingVariants();
	});

	it('builds a stored list of a custom shader once the shader arrives, and drops what no command took', async () => {
		const { device, log } = fakeDevice();
		const images = new ImageTable();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS, undefined, images);
		await settle();
		log.length = 0;
		backend.buildEarly(
			earlyList(
				G.OP_CREATE_COMPUTE_PIPELINE,
				SHADING_CUSTOM_FIRST,
				G.FORMAT_RGBA16_FLOAT,
				G.OP_CREATE_COMPUTE_PIPELINE,
				G.TEMPLATE_CULL,
				0,
			),
		);
		expect(log).toEqual(['background build compute']);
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
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(log).toEqual(['background build compute', 'background build compute']);
		// The first frame drew without the culling pipeline, whose listed build no command takes.
		backend.takeListing();
		log.length = 0;
		const words = drawList([G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_CULL, 0]);
		backend.prepare(words, 0, words.length);
		expect(log).toEqual(['background build compute']);
	});

	it('builds a pipeline that a list before the first frame creates after other commands in the background', async () => {
		const { device, log } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		log.length = 0;
		const words = drawList(
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_SKIN, 0],
			[G.OP_SET_COMPUTE_PIPELINE, 1],
			[G.OP_DISPATCH, 2, 1, 1],
			[G.OP_END_COMPUTE_PASS],
		);
		const from = backend.prepare(words, 0, words.length);
		expect(log).toEqual(['background build compute']);
		// The frame waits for it, as for the pipelines at the list's front.
		expect(backend.building).toBe(true);
		await settle();
		expect(backend.building).toBe(false);
		replayFrom(backend, words, from);
		const builtOrDispatched = () =>
			log.filter((entry) => entry.includes('build') || entry.startsWith('dispatch'));
		expect(builtOrDispatched()).toEqual(['background build compute', 'dispatch 2 x 1 x 1']);
		// Once the frames no longer wait for builds, such a command builds its pipeline at once, as
		// the replay needs it.
		backend.takeListing();
		backend.waitForPrograms = false;
		log.length = 0;
		const later = drawList(
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_CREATE_COMPUTE_PIPELINE, 2, G.TEMPLATE_CULL, 0],
			[G.OP_END_COMPUTE_PASS],
		);
		replayFrom(backend, later, backend.prepare(later, 0, later.length));
		expect(builtOrDispatched()).toEqual(['build compute']);
	});

	it('holds a waiting frame for the shader of a pipeline that its list creates after other commands', async () => {
		const { device, log } = fakeDevice();
		const images = new ImageTable();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS, undefined, images);
		await settle();
		log.length = 0;
		const words = drawList(
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_CREATE_COMPUTE_PIPELINE, 1, SHADING_CUSTOM_FIRST, 0],
			[G.OP_SET_COMPUTE_PIPELINE, 1],
			[G.OP_DISPATCH, 2, 1, 1],
			[G.OP_END_COMPUTE_PASS],
		);
		const from = backend.prepare(words, 0, words.length);
		// The add-on's shader has not arrived, so the frame waits for it rather than skip its pass.
		expect(backend.building).toBe(true);
		expect(backend.holding).toBe(true);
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
		expect(backend.building).toBe(false);
		replayFrom(backend, words, from);
		expect(log.filter((entry) => entry.startsWith('dispatch'))).toEqual(['dispatch 2 x 1 x 1']);
	});

	it('counts a missing shader of a pipeline that a list in play creates after other commands as building', async () => {
		const { device } = fakeDevice();
		const images = new ImageTable();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS, undefined, images);
		await settle();
		backend.waitForPrograms = false;
		const words = drawList(
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_CREATE_COMPUTE_PIPELINE, 1, SHADING_CUSTOM_FIRST, 0],
			[G.OP_SET_COMPUTE_PIPELINE, 1],
			[G.OP_DISPATCH, 2, 1, 1],
			[G.OP_END_COMPUTE_PASS],
		);
		backend.prepare(words, 0, words.length);
		// The frame draws on, and the frame loop must not name it as drawn with every pipeline built.
		expect(backend.building).toBe(true);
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
		expect(backend.building).toBe(false);
	});

	it('builds equal pipelines that a list creates after other commands once, for every id', async () => {
		const { device, log } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		log.length = 0;
		const words = drawList(
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_SKIN, 0],
			[G.OP_CREATE_COMPUTE_PIPELINE, 2, G.TEMPLATE_SKIN, 0],
			[G.OP_SET_COMPUTE_PIPELINE, 2],
			[G.OP_DISPATCH, 1, 1, 1],
			[G.OP_END_COMPUTE_PASS],
		);
		const from = backend.prepare(words, 0, words.length);
		expect(log).toEqual(['background build compute']);
		await settle();
		replayFrom(backend, words, from);
		expect(log.filter((entry) => entry.includes('build') || entry.startsWith('dispatch'))).toEqual([
			'background build compute',
			'dispatch 1 x 1 x 1',
		]);
		// The list of the first frame names the pipeline once.
		expect(backend.takeListing()?.list).toEqual(
			earlyList(G.OP_CREATE_COMPUTE_PIPELINE, G.TEMPLATE_SKIN, 0),
		);
	});

	it('draws a capture of a frame that resolves into the canvas into color targets of its own', () => {
		const { device, passes, textures } = fakeDevice();
		const canvas = device.createTexture({ size: [64, 64], format: 'rgba8unorm', usage: 0 });
		const context = { getCurrentTexture: () => canvas } as unknown as GPUCanvasContext;
		const backend = new WebGPUBackend(device, context, 'rgba8unorm', SHADERS);
		const multisampled: [number, ...number[]] = [
			G.OP_CREATE_TEXTURE,
			...[3, 64, 64, 1, G.FORMAT_RGBA8_UNORM, G.TEXTURE_USAGE_RENDER_ATTACHMENT, 4, 1, G.VIEW_2D],
		];
		// The scene's multisampled color resolves into the canvas, id 0.
		const frame = drawList(
			[G.OP_BEGIN_RENDER_PASS, 3, 0, G.NO_TARGET, 0, 0, 0, 0, G.PASS_CLEAR_COLOR],
			[G.OP_END_RENDER_PASS],
		);
		replay(backend, drawList(multisampled));
		replay(backend, frame);
		backend.canvasTarget = device.createTexture({ size: [64, 64], format: 'rgba8unorm', usage: 0 });
		replay(backend, frame);
		replay(backend, frame);
		backend.endCapture();
		replay(backend, frame);
		const drawn = passes.map((pass) => {
			const [color] = pass.colorAttachments as unknown as { view: { of: never } }[];
			return color ? textures.indexOf(color.view.of) : -1;
		});
		const scene = textures.findIndex((texture) => texture.sampleCount === 4);
		const standIn = textures.findLastIndex((texture) => texture.sampleCount === 4);
		expect(standIn).not.toBe(scene);
		expect(drawn).toEqual([scene, standIn, standIn, scene]);
		expect(textures[standIn]?.destroyed).toBe(true);
		expect(textures[scene]?.destroyed).toBe(false);
	});

	it.each([
		['made again on the same id', false],
		['destroyed and made again on its id in a later list', true],
	])('makes a bind group again when a texture it names is %s', (_how, destroyed) => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		const made: GPUBindGroupDescriptor[] = [];
		const groups: GPUBindGroup[] = [];
		device.createBindGroup = (descriptor) => {
			made.push(descriptor);
			const group = {} as GPUBindGroup;
			groups.push(group);
			return group;
		};
		const usage = G.TEXTURE_USAGE_TEXTURE_BINDING;
		replay(
			backend,
			drawList(
				[G.OP_CREATE_TEXTURE, 1, 8, 8, 1, G.FORMAT_RGBA32_FLOAT, usage, 1, 1, G.VIEW_2D],
				[G.OP_CREATE_BIND_GROUP, 1, G.LAYOUT_FRAME, 1, 0, G.RESOURCE_TEXTURE, 1, 0, 0],
			),
		);
		expect(made).toHaveLength(1);
		// A target that a plan leaves out goes, and a later plan makes it again on its id, while
		// the group that names it stays.
		if (destroyed) replay(backend, drawList([G.OP_DESTROY_TEXTURE, 1]));
		// The scene grows: a data texture is made again on its id, as its rows grow.
		replay(
			backend,
			drawList([G.OP_CREATE_TEXTURE, 1, 16, 16, 1, G.FORMAT_RGBA32_FLOAT, usage, 1, 1, G.VIEW_2D]),
		);
		const set = (
			backend as unknown as {
				setBindGroup(
					pass: { setBindGroup(...args: unknown[]): void },
					words: Uint32Array,
					at: number,
				): void;
			}
		).setBindGroup.bind(backend);
		const seen: unknown[] = [];
		set(
			{ setBindGroup: (_slot: unknown, group: unknown) => seen.push(group) },
			Uint32Array.from([0, 1, 0]),
			0,
		);
		// The group is made again from its words, with the texture's new view.
		expect(made).toHaveLength(2);
		expect(seen).toEqual([groups[1]]);
		const [, bound] = made.map((descriptor) => [...descriptor.entries][0]?.resource);
		expect((bound as { of?: { width: number } } | undefined)?.of?.width).toBe(16);
	});

	it('makes no layout with storage buffers in vertex shaders at the start, which compatibility mode refuses', () => {
		const { device } = fakeDevice();
		const made: string[] = [];
		const vertexStorage = (entry: GPUBindGroupLayoutEntry) =>
			(entry.visibility & GPUShaderStage.VERTEX) !== 0 &&
			entry.buffer?.type !== undefined &&
			entry.buffer.type !== 'uniform';
		device.createBindGroupLayout = (descriptor: GPUBindGroupLayoutDescriptor) => {
			const entries = [...descriptor.entries];
			if (entries.some(vertexStorage))
				throw new Error(`${descriptor.label}: no storage buffers in the vertex stage`);
			made.push(descriptor.label ?? '');
			return {} as GPUBindGroupLayout;
		};
		new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		expect(made.length).toBeGreaterThan(0);
		expect(made).not.toContain('instance index');
	});

	it('binds at most 8 storage buffers to each shader stage of a pipeline, the default limit', () => {
		const { device } = fakeDevice();
		const STAGES = { vertex: 1, fragment: 2, compute: 4 };
		const storage = (layout: GPUBindGroupLayoutDescriptor, stage: number) =>
			[...layout.entries].filter(
				(entry) =>
					(entry.visibility & stage) !== 0 &&
					entry.buffer?.type !== undefined &&
					entry.buffer.type !== 'uniform',
			).length;
		const pipelineLayouts: GPUBindGroupLayoutDescriptor[][] = [];
		device.createBindGroupLayout = (descriptor: GPUBindGroupLayoutDescriptor) =>
			descriptor as unknown as GPUBindGroupLayout;
		device.createPipelineLayout = (descriptor: GPUPipelineLayoutDescriptor) => {
			pipelineLayouts.push([
				...descriptor.bindGroupLayouts,
			] as unknown as GPUBindGroupLayoutDescriptor[]);
			return {} as GPUPipelineLayout;
		};
		new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		const cull = pipelineLayouts.find((groups) => groups.some((g) => g.label === 'cull'));
		// Culling sits at the limit: the scene's tables, the compacted instances, which hold the
		// index entries too, the indirect draws, which hold occlusion culling's history too, and the
		// depth pyramid.
		expect(cull?.reduce((sum, group) => sum + storage(group, STAGES.compute), 0)).toBe(8);
		for (const groups of pipelineLayouts)
			for (const [name, stage] of Object.entries(STAGES)) {
				const count = groups.reduce((sum, group) => sum + storage(group, stage), 0);
				const labels = groups.map((group) => group.label).join(', ');
				expect(count, `${name} stage of ${labels}`).toBeLessThanOrEqual(8);
			}
	});

	it('destroys a copy buffer that a larger one replaced, once its copies are submitted', () => {
		const { device, log } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		// Copies of 2D layers into 3D slices pass through the buffer; the second copy needs more.
		const copy = (size: number): [number, ...number[]] => [
			G.OP_COPY_TEXTURE_TO_TEXTURE,
			...[1, 0, 0, 0, 0],
			...[2, 0, 0, 0, 0],
			size,
			size,
			1,
		];
		replay(
			backend,
			drawList(
				texture(1, 32, 1, 1, G.VIEW_2D_ARRAY),
				texture(2, 32, 4, 1, G.VIEW_3D),
				copy(8),
				copy(32),
			),
		);
		const events = log.filter((entry) => !entry.startsWith('background'));
		// Each copy passes through a buffer of its own, and the smaller one goes once its copies
		// are submitted, because the device may still hold them.
		expect(events).toEqual([
			'copy 8 x 8 to buffer 0 at 0, 256 per row, 8 rows',
			'copy 32 x 32 to buffer 1 at 0, 256 per row, 32 rows',
			'submit',
			`destroy ${256 * 8}`,
		]);
		// The buffer that stays counts as GPU memory, with its rows padded to 256 bytes, and the
		// one destroyed no longer does.
		expect(backend.gpuMemory.bytes[1]).toBe(256 * 32);
	});

	it('keeps a running total of the GPU memory that its textures and buffers take', async () => {
		const { device, textures } = fakeDevice();
		const canvas = device.createTexture({ size: [64, 64], format: 'rgba8unorm', usage: 0 });
		const context = { getCurrentTexture: () => canvas } as unknown as GPUCanvasContext;
		const backend = new WebGPUBackend(device, context, 'rgba8unorm', SHADERS);
		const [textureBytes, bufferBytes] = backend.gpuMemory.bytes;
		expect([textureBytes, bufferBytes]).toEqual([0, 0]);
		const target = G.TEXTURE_USAGE_RENDER_ATTACHMENT;
		replay(
			backend,
			drawList(
				[G.OP_CREATE_BUFFER, 1, 1000, G.BUFFER_USAGE_VERTEX],
				[G.OP_CREATE_BUFFER, 2, 512, G.BUFFER_USAGE_UNIFORM],
				// 64 x 64 with its levels of 32 x 32 and 16 x 16, in 2 layers.
				texture(3, 64, 2, 3, G.VIEW_2D_ARRAY),
				[G.OP_CREATE_TEXTURE, 4, 64, 64, 1, G.FORMAT_RGBA8_UNORM, target, 4, 1, G.VIEW_2D],
				[G.OP_CREATE_TEXTURE, 5, 128, 128, 1, G.FORMAT_DEPTH24_PLUS, target, 1, 1, G.VIEW_2D],
				[G.OP_CREATE_TEXTURE_VIEW, 6, 3, 0, 1],
			),
		);
		const layered = 2 * (64 * 64 + 32 * 32 + 16 * 16) * 4;
		const multisampled = 64 * 64 * 4 * 4;
		const depth = 128 * 128 * 4;
		expect([...backend.gpuMemory.bytes]).toEqual([layered + multisampled + depth, 1512]);
		// A buffer made again under its id replaces the old one's bytes, and a destroyed one's go.
		replay(
			backend,
			drawList(
				[G.OP_CREATE_BUFFER, 1, 4000, G.BUFFER_USAGE_VERTEX],
				[G.OP_DESTROY_BUFFER, 2],
				[G.OP_DESTROY_TEXTURE, 5],
				[G.OP_DESTROY_TEXTURE, 6],
			),
		);
		// A texture's bytes leave the total once the GPU reports the work that named it done.
		await settle();
		expect([...backend.gpuMemory.bytes]).toEqual([layered + multisampled, 4000]);
		// A capture's stand-in for a target that resolved into the canvas counts while it lasts.
		const frame = drawList(
			[G.OP_BEGIN_RENDER_PASS, 4, 0, G.NO_TARGET, 0, 0, 0, 0, G.PASS_CLEAR_COLOR],
			[G.OP_END_RENDER_PASS],
		);
		replay(backend, frame);
		backend.canvasTarget = canvas;
		replay(backend, frame);
		expect(backend.gpuMemory.bytes[0]).toBe(layered + 2 * multisampled);
		backend.endCapture();
		expect(backend.gpuMemory.bytes[0]).toBe(layered + multisampled);
		backend.destroy();
		expect([...backend.gpuMemory.bytes]).toEqual([0, 0]);
		// Every texture but the canvas, the first one made, is gone.
		expect(textures.slice(1).filter((made) => !made.destroyed)).toEqual([]);
	});

	/** A backend in a browser with `userAgent`, which replays a list of indirect draws. */
	function drawIndirect(userAgent: string) {
		const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
		Object.defineProperty(globalThis, 'navigator', { value: { userAgent }, configurable: true });
		const { device, log, buffers } = fakeDevice();
		let backend: WebGPUBackend;
		try {
			backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		} finally {
			if (real) Object.defineProperty(globalThis, 'navigator', real);
		}
		backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
		const begin: [number, ...number[]] = [
			G.OP_BEGIN_RENDER_PASS,
			...[0, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, G.PASS_CLEAR_COLOR],
		];
		replay(
			backend,
			drawList(
				[G.OP_CREATE_BUFFER, 1, 40, INDIRECT],
				[G.OP_BEGIN_BUNDLE, 5, G.FORMAT_CANVAS, G.FORMAT_NONE, 1],
				[G.OP_DRAW_INDEXED_INDIRECT, 1, 0],
				[G.OP_END_BUNDLE],
				begin,
				[G.OP_EXECUTE_BUNDLES, 1, 5],
				[G.OP_DRAW_INDEXED_INDIRECT, 1, 20],
				[G.OP_END_RENDER_PASS],
				// A pass with one indirect draw has nothing for it to race with, and copies nothing.
				begin,
				[G.OP_DRAW_INDEXED_INDIRECT, 1, 20],
				[G.OP_END_RENDER_PASS],
			),
		);
		return {
			usage: buffers[0]?.usage,
			log: log.filter((entry) => !entry.startsWith('background')),
		};
	}

	it('copies the arguments of each indirect draw of a pass into a buffer of its own in Safari 26', () => {
		const { usage, log } = drawIndirect(SAFARI_26);
		expect(usage).toBe(INDIRECT | G.BUFFER_USAGE_COPY_SRC);
		expect(log).toEqual([
			'copy buffer 0 at 0 to buffer 1',
			'copy buffer 0 at 20 to buffer 2',
			'begin pass',
			'draw from buffer 1 at 0',
			'draw from buffer 2 at 0',
			'end pass',
			'begin pass',
			'draw from buffer 0 at 20',
			'end pass',
			'submit',
		]);
	});

	it('marks a frame that draws an indirect draw, so a page that draws none asks for no counts', () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
		const begin: [number, ...number[]] = [
			G.OP_BEGIN_RENDER_PASS,
			...[0, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, G.PASS_CLEAR_COLOR],
		];
		expect(backend.culledDrawn).toBe(false);
		replay(backend, drawList([G.OP_CREATE_BUFFER, 1, 40, INDIRECT], begin, [G.OP_END_RENDER_PASS]));
		expect(backend.culledDrawn).toBe(false);
		replay(backend, drawList(begin, [G.OP_DRAW_INDEXED_INDIRECT, 1, 0], [G.OP_END_RENDER_PASS]));
		expect(backend.culledDrawn).toBe(true);
		backend.destroy();
	});

	it('creates and uploads a load-only frame, and runs none of its draws, dispatches or bundles', async () => {
		const { device, log } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
		await settle();
		log.length = 0;
		const begin: [number, ...number[]] = [
			G.OP_BEGIN_RENDER_PASS,
			...[0, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, G.PASS_CLEAR_COLOR],
		];
		const words = drawList(
			[G.OP_CREATE_BUFFER, 1, 40, INDIRECT],
			[G.OP_WRITE_BUFFER, 1, 0, 0, 16],
			[G.OP_BEGIN_BUNDLE, 5, G.FORMAT_CANVAS, G.FORMAT_NONE, 1],
			[G.OP_DRAW_INDEXED_INDIRECT, 1, 0],
			[G.OP_END_BUNDLE],
			[G.OP_CREATE_COMPUTE_PIPELINE, 2, G.TEMPLATE_SKIN, 0],
			begin,
			[G.OP_DRAW_INDEXED_INDIRECT, 1, 20],
			[G.OP_EXECUTE_BUNDLES, 1, 5],
			[G.OP_END_RENDER_PASS],
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_SET_COMPUTE_PIPELINE, 2],
			[G.OP_DISPATCH, 2, 1, 1],
			[G.OP_END_COMPUTE_PASS],
		);
		backend.resetCounts();
		replay(backend, words, false);
		// The frame's buffer, upload, bundle and compute pipeline run; none of its draws or dispatches do.
		expect(backend.counts.objects).toBeGreaterThan(0);
		expect(backend.counts.uploadBytes).toBe(16);
		expect(backend.counts.drawCalls).toBe(0);
		expect(backend.counts.dispatches).toBe(0);
		expect(log.filter((entry) => entry.startsWith('draw') || entry.startsWith('dispatch'))).toEqual(
			[],
		);
		// The same list runs its draws, its dispatch and its bundle normally.
		backend.resetCounts();
		replay(backend, words, true);
		expect(backend.counts.drawCalls).toBe(2);
		expect(backend.counts.dispatches).toBe(1);
	});

	it('records a bundle again into the array that it has, and replays only its new commands', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
		await settle();
		const kept = (Reflect.get(backend, 'bundles') as (Uint32Array | undefined)[]) ?? [];
		const record = (draws: number) => {
			const words = drawList(
				[G.OP_BEGIN_BUNDLE, 5, G.FORMAT_CANVAS, G.FORMAT_NONE, 1],
				...Array.from({ length: draws }, (): [number, ...number[]] => [G.OP_DRAW, 3, 1, 0, 0]),
				[G.OP_END_BUNDLE],
				[
					G.OP_BEGIN_RENDER_PASS,
					...[0, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, G.PASS_CLEAR_COLOR],
				],
				[G.OP_EXECUTE_BUNDLES, 1, 5],
				[G.OP_END_RENDER_PASS],
			);
			backend.resetCounts();
			replay(backend, words, true);
			return [backend.counts.drawCalls, kept[5]] as const;
		};
		const [, first] = record(4);
		// As many commands, and fewer: the same array holds them, and no old draw runs.
		expect(record(4)).toEqual([4, first]);
		expect(kept[5]).toBe(first as Uint32Array);
		expect(record(1)[0]).toBe(1);
		expect(kept[5]).toBe(first as Uint32Array);
		// One that grows takes a longer array once, with room for the next.
		const [draws, grown] = record(6);
		expect(draws).toBe(6);
		expect(grown).not.toBe(first as Uint32Array);
		expect(record(8)[0]).toBe(8);
		expect(kept[5]).toBe(grown as Uint32Array);
	});

	it('skips a probe filter on a load-only frame', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		// The filter names textures and a generator that do not exist, so running it throws.
		const words = drawList([G.OP_PROBE_FILTER, 90, 91, 0, 92, 93, 94, 95, 96, 97, 98]);
		expect(() => replay(backend, words, false)).not.toThrow();
		expect(() => replay(backend, words, true)).toThrow();
		backend.destroy();
	});

	it('draws straight from the shared buffer of arguments in other browsers', () => {
		const { usage, log } = drawIndirect(MAC_CHROME);
		expect(usage).toBe(INDIRECT | G.BUFFER_USAGE_COPY_SRC);
		expect(log).toEqual([
			'begin pass',
			'draw from buffer 0 at 0',
			'draw from buffer 0 at 20',
			'end pass',
			'begin pass',
			'draw from buffer 0 at 20',
			'end pass',
			'submit',
		]);
	});

	it("gives each draw its own arguments in every browser on Apple's WebKit, and in no other", () => {
		const iPhoneChrome =
			'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.7339.122 Mobile/15E148 Safari/604.1';
		const macFirefox =
			'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:156.0) Gecko/20100101 Firefox/156.0';
		const androidChrome =
			'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36';
		expect(needsOwnArguments(SAFARI_26)).toBe(true);
		expect(needsOwnArguments(iPhoneChrome)).toBe(true);
		for (const userAgent of [MAC_CHROME, macFirefox, androidChrome, ''])
			expect(needsOwnArguments(userAgent), userAgent).toBe(false);
	});

	it("leaves a capture's copies into a buffer that a read maps out, and keeps its other copies", () => {
		const { device, log, buffers } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		const copies = G.BUFFER_USAGE_COPY_SRC | G.BUFFER_USAGE_COPY_DST;
		replay(
			backend,
			drawList(
				[G.OP_CREATE_BUFFER, 1, 256, G.BUFFER_USAGE_STORAGE | G.BUFFER_USAGE_COPY_SRC],
				[G.OP_CREATE_BUFFER, 2, 256, G.BUFFER_USAGE_STORAGE | copies],
				[G.OP_CREATE_BUFFER, 3, 256, G.BUFFER_USAGE_MAP_READ | G.BUFFER_USAGE_COPY_DST],
			),
		);
		const [source, kept, read] = [3, 2, 1].map((back) => `buffer ${buffers.length - back}`);
		// The frame copies counts into a GPU buffer and into the buffer that its read maps.
		const frame = drawList(
			[G.OP_COPY_BUFFER_TO_BUFFER, 1, 0, 2, 0, 16],
			[G.OP_COPY_BUFFER_TO_BUFFER, 1, 0, 3, 0, 16],
			[G.OP_READ_BUFFER, 3, 0, 16, 64, 5],
		);
		log.length = 0;
		replay(backend, frame);
		expect(log).toEqual([
			`copy ${source} at 0 to ${kept}`,
			`copy ${source} at 0 to ${read}`,
			'submit',
			`map ${read} at 0, 16 bytes`,
		]);
		// A capture draws the frame again while that map may still be under way.
		log.length = 0;
		backend.canvasTarget = device.createTexture({ size: [8, 8], format: 'rgba8unorm', usage: 0 });
		replay(backend, frame);
		backend.endCapture();
		expect(log).toEqual([`copy ${source} at 0 to ${kept}`, 'submit']);
	});

	it('makes a buffer longer in a capture of a frame that the loop has not drawn, and keeps every other buffer', () => {
		const { device, log, buffers } = fakeDevice();
		const lengths: [number, number][] = [];
		device.queue.writeBuffer = ((target: GPUBuffer, offset: number, ...rest: unknown[]) =>
			lengths.push([target.size, offset + (rest[2] as number)])) as never;
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		const usage = G.BUFFER_USAGE_STORAGE | G.BUFFER_USAGE_COPY_DST;
		const frame = (size: number, bytes: number) =>
			drawList([G.OP_CREATE_BUFFER, 1, size, usage], [G.OP_WRITE_BUFFER, 1, 0, 0, bytes]);
		const capture = (words: Uint32Array) => {
			backend.canvasTarget = device.createTexture({
				size: [8, 8],
				format: 'rgba8unorm',
				usage: 0,
			});
			replay(backend, words);
			backend.endCapture();
		};
		replay(backend, frame(1024, 1000));
		const made = buffers.length;
		log.length = 0;
		// The capture draws the frame that the loop drew: its buffer stays.
		capture(frame(1024, 1000));
		expect(buffers).toHaveLength(made);
		expect(log).not.toContain('destroy 1024');
		// The next frame needs a longer buffer, and the capture draws it before the loop does.
		capture(frame(2048, 1044));
		expect(buffers).toHaveLength(made + 1);
		expect(log).toContain('destroy 1024');
		// The frame before it still draws from the longer buffer.
		capture(frame(1024, 1000));
		expect(buffers).toHaveLength(made + 1);
		expect(lengths).toEqual([
			[1024, 1000],
			[1024, 1000],
			[2048, 1044],
			[2048, 1000],
		]);
	});

	it('reads a copied box into engine memory once the frame is submitted, and raises its slot after the unmap', async () => {
		const { device, log, buffers } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		const memory = new WebAssembly.Memory({ initial: 1 });
		const slots = new Int32Array(8);
		backend.readSink = new ReadSink(new MemoryViews(memory), slots);
		const ids = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_COPY_SRC;
		replay(
			backend,
			drawList(
				[G.OP_CREATE_TEXTURE, 1, 8, 8, 1, G.FORMAT_RGBA32_UINT, ids, 1, 1, G.VIEW_2D],
				[G.OP_CREATE_BUFFER, 2, 1024, G.BUFFER_USAGE_MAP_READ | G.BUFFER_USAGE_COPY_DST],
			),
		);
		const read = buffers.length - 1;
		const buffer = buffers[read];
		if (!buffer) throw new Error('no read buffer');
		// The slot tells the sketch thread that it may use the buffer again, so it rises after the unmap.
		let slotAtUnmap = -1;
		const { unmap } = buffer;
		buffer.unmap = () => {
			slotAtUnmap = slots[5] as number;
			unmap();
		};
		log.length = 0;
		// Two rows of three texels from (2, 4), 256 bytes apart, read into engine memory at 64.
		const frame = drawList(
			[G.OP_COPY_TEXTURE_TO_BUFFER, 1, 0, 2, 4, 0, 2, 0, 256, 2, 3, 2],
			[G.OP_READ_BUFFER, 2, 0, 304, 64, 5],
		);
		replay(backend, frame);
		expect(log).toEqual([
			`copy 3 x 2 to buffer ${read} at 0, 256 per row, 2 rows`,
			'submit',
			`map buffer ${read} at 0, 304 bytes`,
		]);
		expect(slots[5]).toBe(0);
		await settle();
		const bytes = new Uint8Array(memory.buffer, 64, 304);
		expect([...bytes]).toEqual(Array.from({ length: 304 }, (_, i) => i & 0xff));
		expect(slots[5]).toBe(1);
		expect(slotAtUnmap).toBe(0);
		expect(log.at(-1)).toBe(`unmap buffer ${read}`);

		// A capture replays the frame that the loop drew already: its copy and read do not run again.
		log.length = 0;
		backend.canvasTarget = device.createTexture({ size: [8, 8], format: 'rgba8unorm', usage: 0 });
		replay(backend, frame);
		backend.endCapture();
		await settle();
		expect(log.filter((entry) => !entry.startsWith('destroy'))).toEqual([]);
		expect(slots[5]).toBe(1);

		// A buffer destroyed before its read maps drops the read, which never maps.
		replay(backend, drawList([G.OP_READ_BUFFER, 2, 0, 16, 64, 5], [G.OP_DESTROY_BUFFER, 2]));
		await settle();
		expect(log.filter((entry) => entry.startsWith('map'))).toEqual([]);
		expect(slots[5]).toBe(1);

		// A buffer destroyed during its map drops the read too: its slot never rises.
		replay(
			backend,
			drawList([G.OP_CREATE_BUFFER, 3, 256, G.BUFFER_USAGE_MAP_READ | G.BUFFER_USAGE_COPY_DST]),
		);
		const later = buffers.at(-1);
		if (!later) throw new Error('no read buffer');
		later.mapping = Promise.reject(new DOMException('destroyed', 'AbortError'));
		replay(backend, drawList([G.OP_READ_BUFFER, 3, 0, 16, 64, 5]));
		replay(backend, drawList([G.OP_DESTROY_BUFFER, 3]));
		await settle();
		expect(slots[5]).toBe(1);
	});

	it('leaves the right bytes in a buffer whose writes of one frame take both routes', async () => {
		const { device } = fakeDevice();
		const piece = STAGING_MIN_BYTES;
		// Buffers that hold their bytes. A copy reads its source when the submit runs it.
		const held = new Map<unknown, Uint8Array>();
		const create = device.createBuffer.bind(device);
		device.createBuffer = (descriptor: GPUBufferDescriptor) => {
			const bytes = new Uint8Array(descriptor.size);
			const buffer = Object.assign(create(descriptor), { getMappedRange: () => bytes.buffer });
			held.set(buffer, bytes);
			return buffer;
		};
		const copies: (() => void)[] = [];
		const encode = device.createCommandEncoder.bind(device);
		device.createCommandEncoder = () =>
			Object.assign(encode(), {
				copyBufferToBuffer: (
					...[from, at, to, offset, size]: [object, number, object, number, number]
				) =>
					copies.push(() =>
						held.get(to)?.set(held.get(from)?.subarray(at, at + size) ?? [], offset),
					),
			});
		device.queue.writeBuffer = ((
			to: GPUBuffer,
			offset: number,
			from: ArrayBuffer,
			at: number,
			size: number,
		) => held.get(to)?.set(new Uint8Array(from, at, size), offset)) as GPUQueue['writeBuffer'];
		const submit = device.queue.submit.bind(device.queue);
		device.queue.submit = (commands) => {
			for (const copy of copies.splice(0)) copy();
			submit(commands);
		};
		const routes = new UploadRoutes(true);
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS, routes);
		await settle();
		const memory = Uint8Array.from({ length: 4 * piece }, (_, k) => 1 + Math.floor(k / piece));
		const run = (...commands: [number, ...number[]][]) => {
			const words = drawList(...commands);
			backend.resetCounts();
			backend.replay(words, new Float32Array(words.buffer), 0, words.length, memory.buffer);
			return backend.counts.stagedBytes;
		};
		const write = (part: number, value: number): [number, ...number[]] => [
			G.OP_WRITE_BUFFER,
			...[1, part * piece, (value - 1) * piece, piece],
		];
		const pass: [number, ...number[]][] = [[G.OP_BEGIN_COMPUTE_PASS], [G.OP_END_COMPUTE_PASS]];
		run([G.OP_CREATE_BUFFER, 1, 4 * piece, G.BUFFER_USAGE_COPY_DST]);
		const target = [...held.values()].find((bytes) => bytes.length === 4 * piece);
		const values = () =>
			[0, 1, 2, 3].map((part) => [...new Set(target?.subarray(part * piece, (part + 1) * piece))]);
		// Each write after a pass takes the ring's next buffer, and the ring has three, so the fourth
		// write goes through the queue.
		const frame = (...parts: [number, number][]) =>
			run(...parts.flatMap(([part, value]) => [write(part, value), ...pass]));
		expect(frame([0, 1], [1, 2], [2, 3], [3, 4])).toBe(3 * piece);
		expect(values()).toEqual([[1], [2], [3], [4]]);
		await settle();
		// The next frame writes over every part, and the first one takes the other route.
		expect(frame([3, 1], [2, 2], [1, 3], [0, 4])).toBe(3 * piece);
		expect(values()).toEqual([[4], [3], [2], [1]]);
		await settle();
		// While a pipeline builds, every write goes through the queue.
		device.createComputePipelineAsync = () => new Promise(() => {});
		const list = drawList([G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_CULL, 0]);
		backend.prepare(list, 0, list.length);
		expect(frame([0, 1], [1, 2])).toBe(0);
		expect(values()).toEqual([[1], [2], [2], [1]]);
	});

	it('joins the pieces of a write too long for the staging ring into one writeBuffer of that length', async () => {
		const { device, log } = fakeDevice();
		// The staging ring copies into the whole of each buffer's mapped range.
		const create = device.createBuffer.bind(device);
		device.createBuffer = (descriptor: GPUBufferDescriptor) =>
			Object.assign(create(descriptor), { getMappedRange: () => new ArrayBuffer(descriptor.size) });
		// Every upload that the routes choose for takes the ring.
		const backend = new WebGPUBackend(
			device,
			undefined,
			'rgba8unorm',
			SHADERS,
			new UploadRoutes(true),
		);
		// The ring makes no buffer while the backend's own first pipelines build.
		await settle();
		const piece = 256 * 1024;
		const writes = (count: number, first: number) =>
			Array.from(
				{ length: count },
				(_, k) =>
					[G.OP_WRITE_BUFFER, 1, first + k * piece, k * piece, piece] as [number, ...number[]],
			);
		const views = new MemoryViews(new WebAssembly.Memory({ initial: 80, maximum: 100 }));
		const holders: ViewHolder[] = [];
		views.holdViews = (holder) => holders.push(holder);
		backend.watchMemory(views);
		expect(holders).toHaveLength(1);
		const memory = views.heap(Uint8Array).buffer;
		const make: [number, ...number[]] = [
			G.OP_CREATE_BUFFER,
			1,
			64 * 1024 * 1024,
			G.BUFFER_USAGE_COPY_DST,
		];
		const pieces = STAGING_MAX_BYTES / piece;
		const run = (words: Uint32Array) => {
			log.length = 0;
			backend.resetCounts();
			backend.replay(words, new Float32Array(words.buffer), 0, words.length, memory);
			return {
				staged: backend.counts.stagedBytes,
				writes: log.filter((entry) => entry === 'write buffer').length,
			};
		};
		// A run of pieces as long as the ring's limit goes up as one write of that length.
		expect(run(drawList(make, ...writes(pieces, 0)))).toEqual({ staged: 0, writes: 1 });
		// Two runs that each stay below the limit take the ring, though they share a buffer: the
		// second starts at a byte after the first one's end.
		expect(run(drawList(...writes(2, 0), ...writes(2, 4 * piece)))).toEqual({
			staged: 4 * piece,
			writes: 0,
		});
		// The kept views and their timer would hold the engine's memory after the backend.
		const ended = spyOn(JoinedWrites.prototype, 'destroy');
		backend.destroy();
		expect(ended).toHaveBeenCalledTimes(1);
		ended.mockRestore();
	});
});

/** The error of a build that the GPU's driver refused, as Chrome's `GPUPipelineError` gives it. */
const refusal = (
	reason: 'internal' | 'validation',
	text = 'CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN\n    at Check',
) => Object.assign(new Error(text), { reason });

/**
 * A backend whose device refuses the first `refused` render pipelines that it builds after the
 * start, with `reason` and `text`, and the list of a frame that creates pipeline 1 of `template` and draws
 * with it once.
 */
async function refusingBackend(
	refused: number,
	reason: 'internal' | 'validation',
	template: number,
	text?: string,
	early = false,
) {
	const { device } = fakeDevice();
	const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
	backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
	await settle();
	const built = { count: 0 };
	let refusals = refused;
	device.createRenderPipelineAsync = (() => {
		built.count++;
		return refusals-- > 0
			? Promise.reject(refusal(reason, text))
			: Promise.resolve({ getBindGroupLayout: () => ({}) });
	}) as unknown as GPUDevice['createRenderPipelineAsync'];
	const reports: [string, boolean][] = [];
	backend.refused = (message, shader) => reports.push([message, shader]);
	const operands = [
		...[template, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_DEPTH32_FLOAT, 1, 0, G.VERTEX_ALL, 0, 0],
	];
	if (early) backend.buildEarly(earlyList(G.OP_CREATE_RENDER_PIPELINE, ...operands));
	const words = drawList(
		[G.OP_CREATE_RENDER_PIPELINE, 1, ...operands],
		[G.OP_BEGIN_RENDER_PASS, ...[0, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, G.PASS_CLEAR_COLOR]],
		[G.OP_SET_PIPELINE, 1],
		[G.OP_DRAW, 3, 1, 0, 0],
		[G.OP_END_RENDER_PASS],
	);
	const from = backend.prepare(words, 0, words.length);
	return { backend, built, reports, words, from };
}

describe('WebGPUBackend, when the GPU driver refuses a pipeline', () => {
	it("builds a pipeline of the scene's objects once more, alone, and draws with it", async () => {
		const { backend, built, reports, words, from } = await refusingBackend(
			1,
			'internal',
			G.TEMPLATE_INSTANCED_LIT,
		);
		await settle();
		expect(built.count).toBe(1);
		// The refused pipeline still counts as building, and the next check starts its retry once no
		// other build runs.
		expect(backend.building).toBe(true);
		expect(built.count).toBe(2);
		await settle();
		expect(backend.building).toBe(false);
		replayFrom(backend, words, from);
		expect(backend.counts.drawCalls).toBe(1);
		expect(reports).toEqual([]);
	});

	it('skips the draws of a pipeline that it refused twice, reports it once, and draws on', async () => {
		const { backend, built, reports, words, from } = await refusingBackend(
			2,
			'internal',
			G.TEMPLATE_INSTANCED_LIT,
		);
		await settle();
		expect(backend.building).toBe(true);
		await settle();
		expect(built.count).toBe(2);
		// The frames no longer wait for it, and its draws draw nothing.
		expect(backend.building).toBe(false);
		// It keeps no held frame waiting while a build ahead runs either.
		backend.device.createComputePipelineAsync = (() =>
			new Promise(() => {})) as unknown as GPUDevice['createComputePipelineAsync'];
		const ahead = drawList([G.OP_CREATE_COMPUTE_PIPELINE, 2, G.TEMPLATE_CULL, 0]);
		backend.prepare(ahead, 0, ahead.length, true);
		expect(backend.building).toBe(true);
		expect(backend.waitsFor(words, from, words.length)).toBe(false);
		replayFrom(backend, words, from);
		replayFrom(backend, words, from);
		expect(backend.counts.drawCalls).toBe(0);
		expect(backend.counts.skippedDraws).toBe(2);
		expect(backend.lostBuilds).toEqual([words[1] as number]);
		// The report of a refused shader of the engine waits a moment for a loss that would explain it.
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(reports).toEqual([
			[
				'engine template mesh lit, so the objects that draw with it are missing. It failed twice, the second time alone: CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN',
				true,
			],
		]);
	});

	it('skips particles whose pipeline it refused twice, and keeps a refused pass an error', async () => {
		for (const [template, skipped] of [
			[G.TEMPLATE_PARTICLE, true],
			[G.TEMPLATE_PARTICLE_MAP, true],
			[G.TEMPLATE_PARTICLE_DEPTH, false],
		] as const) {
			const { backend, built, words, from } = await refusingBackend(2, 'internal', template);
			await settle();
			expect(backend.building).toBe(skipped);
			await settle();
			expect(built.count).toBe(skipped ? 2 : 1);
			if (skipped) {
				replayFrom(backend, words, from);
				expect(backend.counts.skippedDraws).toBe(1);
			} else expect(() => replayFrom(backend, words, from)).toThrow('refused a shader');
		}
	});

	it("names a shader of the engine that the driver's compiler refused twice", async () => {
		const { backend, built, reports } = await refusingBackend(
			2,
			'internal',
			G.TEMPLATE_INSTANCED_LIT,
			'#version 310 es\nProgram compilation failed:\n0:11: S0032: no default precision\n - While initializing',
		);
		await settle();
		expect(backend.building).toBe(true);
		// The report waits a moment for the loss of the GPU that would explain it.
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(built.count).toBe(2);
		expect(reports).toEqual([
			[
				'engine template mesh lit, so the objects that draw with it are missing. It failed twice, the second time alone: Program compilation failed: 0:11: S0032: no default precision - While initializing',
				true,
			],
		]);
	});

	it('builds a pipeline again whose build from the pipeline list failed', async () => {
		for (const reason of ['validation', 'internal'] as const) {
			const { backend, built, reports, words, from } = await refusingBackend(
				1,
				reason,
				G.TEMPLATE_INSTANCED_LIT,
				undefined,
				true,
			);
			expect(built.count).toBe(1);
			await settle();
			expect(built.count).toBe(2);
			expect(backend.building).toBe(false);
			replayFrom(backend, words, from);
			expect(backend.counts.drawCalls).toBe(1);
			expect(backend.counts.pipelines).toBe(1);
			expect(reports).toEqual([]);
		}
	});

	it('forgets the retry of a pipeline that the list destroys before it builds again', async () => {
		const { backend, built, reports } = await refusingBackend(
			1,
			'internal',
			G.TEMPLATE_INSTANCED_LIT,
		);
		await settle();
		replay(backend, drawList([G.OP_DESTROY_PIPELINE, 1]));
		expect(backend.building).toBe(false);
		expect(built.count).toBe(1);
		expect(reports).toEqual([]);
	});

	it("stops the replays at a refusal by the browser's validation, or of a pass of the frame's own", async () => {
		for (const [reason, template, message] of [
			[
				'validation',
				G.TEMPLATE_INSTANCED_LIT,
				'E1309: the GPU refused a shader of the engine, engine template mesh lit',
			],
			[
				'internal',
				G.TEMPLATE_FINAL,
				'E1309: the GPU refused a shader of the engine, engine template final',
			],
		] as const) {
			const { backend, built, reports, words, from } = await refusingBackend(1, reason, template);
			await settle();
			expect(backend.building).toBe(false);
			expect(built.count).toBe(1);
			// A pipeline refused for good keeps no held frame waiting while a build ahead runs.
			backend.device.createComputePipelineAsync = (() =>
				new Promise(() => {})) as unknown as GPUDevice['createComputePipelineAsync'];
			const ahead = drawList([G.OP_CREATE_COMPUTE_PIPELINE, 2, G.TEMPLATE_CULL, 0]);
			backend.prepare(ahead, 0, ahead.length, true);
			expect(backend.building).toBe(true);
			expect(backend.waitsFor(words, from, words.length)).toBe(false);
			expect(() => replayFrom(backend, words, from)).toThrow(
				`${message}: CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN`,
			);
			expect(reports).toEqual([]);
		}
	});

	/** The command that creates the render pipeline `id` of `template`. */
	const create = (id: number, template: number): [number, ...number[]] => [
		G.OP_CREATE_RENDER_PIPELINE,
		...[id, template, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_DEPTH32_FLOAT, 1, 0, G.VERTEX_ALL, 0, 0],
	];

	it('names a refused shader of the engine, whichever pipeline failed first', async () => {
		for (const first of ['compiler', 'other']) {
			const { device } = fakeDevice();
			const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
			backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
			await settle();
			const errors = [
				refusal('validation', 'Program compilation failed:\n0:11: S0032: no default precision'),
				refusal('internal', 'CreateGraphicsPipelines failed with VK_ERROR_OUT_OF_DEVICE_MEMORY'),
			];
			if (first === 'other') errors.reverse();
			device.createRenderPipelineAsync = (() =>
				Promise.reject(errors.shift())) as unknown as GPUDevice['createRenderPipelineAsync'];
			const words = drawList(create(1, G.TEMPLATE_FINAL), create(2, G.TEMPLATE_FINAL));
			const from = backend.prepare(words, 0, words.length);
			await settle();
			expect(() => replayFrom(backend, words, from)).toThrow(
				'E1309: the GPU refused a shader of the engine, engine template final: Program compilation failed: 0:11: S0032: no default precision',
			);
		}
	});

	/** A backend whose builds after the start stay open until the test ends each, with its reports. */
	async function heldBuilds(lost?: Promise<{ reason: string; message: string }>) {
		const { device } = fakeDevice();
		if (lost) Object.assign(device, { lost });
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
		await settle();
		const builds: PromiseWithResolvers<GPURenderPipeline>[] = [];
		const hold = () => {
			const build = Promise.withResolvers<GPURenderPipeline>();
			builds.push(build);
			return build.promise;
		};
		device.createRenderPipelineAsync = hold;
		device.createComputePipelineAsync = hold as never;
		const reports: string[] = [];
		backend.refused = (message) => reports.push(message);
		const list = (...commands: [number, ...number[]][]) => {
			const words = drawList(...commands);
			replayFrom(backend, words, backend.prepare(words, 0, words.length));
		};
		return { backend, builds, reports, list };
	}
	const PIPELINE = { getBindGroupLayout: () => ({}) } as unknown as GPURenderPipeline;

	it('leaves the place of a pipeline empty that was destroyed while it built', async () => {
		const command = create(1, G.TEMPLATE_INSTANCED_LIT);
		for (const way of ['first build', 'early build', 'second try'])
			for (const ends of ['builds', 'fails']) {
				const { backend, builds, reports, list } = await heldBuilds();
				if (way === 'early build')
					backend.buildEarly(earlyList(G.OP_CREATE_RENDER_PIPELINE, ...command.slice(2)));
				list(command);
				if (way === 'second try') {
					builds[0]?.reject(refusal('internal'));
					await settle();
					expect(backend.building).toBe(true);
				}
				const started = builds.length;
				expect(started).toBe(way === 'second try' ? 2 : 1);
				list([G.OP_DESTROY_PIPELINE, 1]);
				if (ends === 'builds') builds.at(-1)?.resolve(PIPELINE);
				else builds.at(-1)?.reject(refusal('validation'));
				// A report of a refused shader waits a moment for a loss that would explain it.
				await new Promise((resolve) => setTimeout(resolve, 260));
				expect([way, ends, backend.building, builds.length, reports]).toEqual([
					...[way, ends, false, started],
					[],
				]);
				// No failure stops the next frame, which draws without the pipeline.
				list([G.OP_DESTROY_PIPELINE, 1]);
				// A pipeline that stayed gone stops a list that draws with it.
				expect(() =>
					list(
						[
							G.OP_BEGIN_RENDER_PASS,
							...[0, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, G.PASS_CLEAR_COLOR],
						],
						[G.OP_SET_PIPELINE, 1],
					),
				).toThrow();
			}
	});

	it.each([
		['draws with', (id: number): [number, ...number[]] => [G.OP_SET_PIPELINE, id]],
		['creates again', (id: number) => create(id, G.TEMPLATE_INSTANCED_LIT)],
	])(
		'runs a limited number of builds, and lets the ones that a frame %s go first',
		async (_, asks) => {
			const { backend, builds, list } = await heldBuilds();
			const atOnce = buildsAtOnce(navigator.hardwareConcurrency);
			// Another preset's pipelines fill every place, and more of them wait.
			const ahead = drawList(
				...Array.from({ length: atOnce + 3 }, (_, k) => create(k + 1, G.TEMPLATE_INSTANCED_LIT)),
			);
			backend.prepare(ahead, 0, ahead.length, true, 1);
			expect([builds.length, backend.building, backend.buildsCompiling]).toEqual([
				atOnce,
				true,
				atOnce,
			]);
			// The scene comes to need the last of them, and one of its own.
			const last = atOnce + 3;
			const own = last + 1;
			list(create(own, G.TEMPLATE_INSTANCED_LIT), asks(last));
			const scene = drawList([G.OP_SET_PIPELINE, own], [G.OP_SET_PIPELINE, last]);
			const waits = () => {
				void backend.building;
				return backend.waitsFor(scene, 0, scene.length);
			};
			expect(waits()).toBe(true);
			// Two places come free, and the scene's two builds take them before the ones ahead.
			for (const build of builds.slice(0, 2)) build.resolve(PIPELINE);
			await settle();
			expect(builds).toHaveLength(atOnce + 2);
			for (const build of builds.slice(atOnce)) build.resolve(PIPELINE);
			await settle();
			expect([waits(), backend.building, builds.length]).toEqual([false, true, atOnce + 4]);
			for (const build of builds) build.resolve(PIPELINE);
			await settle();
			expect([backend.building, backend.buildsCompiling]).toEqual([false, 0]);
		},
	);

	/** Fills every place of the backend's queue with builds that another preset would draw with. */
	function fillPlaces(backend: WebGPUBackend): number {
		const atOnce = buildsAtOnce(navigator.hardwareConcurrency);
		const ahead = drawList(
			...Array.from({ length: atOnce }, (_, k) => create(k + 100, G.TEMPLATE_INSTANCED_LIT)),
		);
		backend.prepare(ahead, 0, ahead.length, true, 1);
		return atOnce;
	}

	it("starts a waiting build of the last start's list first once the scene creates it", async () => {
		const { backend, builds, list } = await heldBuilds();
		const atOnce = fillPlaces(backend);
		const render = create(1, G.TEMPLATE_INSTANCED_LIT);
		const compute = [G.TEMPLATE_SKIN, 0];
		backend.buildEarly(
			earlyList(render[0] as number, ...render.slice(2), G.OP_CREATE_COMPUTE_PIPELINE, ...compute),
		);
		const computes = spyOn(backend.device, 'createComputePipelineAsync');
		expect(builds).toHaveLength(atOnce);
		list([G.OP_CREATE_COMPUTE_PIPELINE, 2, ...compute]);
		builds[0]?.resolve(PIPELINE);
		await settle();
		// The one free place goes to the second build of the list, which the scene asked for.
		expect([builds.length, computes.mock.calls.length]).toEqual([atOnce + 1, 1]);
	});

	it("drops the waiting builds of the last start's list once the first frame has drawn", async () => {
		const { backend, builds, reports } = await heldBuilds();
		const atOnce = fillPlaces(backend);
		const [op, , ...operands] = create(1, G.TEMPLATE_INSTANCED_LIT);
		backend.buildEarly(earlyList(op, ...operands));
		backend.takeListing();
		for (const build of builds) build.resolve(PIPELINE);
		await settle();
		expect([builds.length, backend.building, reports]).toEqual([atOnce, false, []]);
	});

	it('tries a refused pipeline again while a build that never answers runs', async () => {
		const { backend, builds, reports, list } = await heldBuilds();
		const atOnce = fillPlaces(backend);
		list(create(1, G.TEMPLATE_INSTANCED_LIT));
		expect(builds).toHaveLength(atOnce);
		// No build answers for so long that the oldest one gives its place away.
		await new Promise((resolve) => setTimeout(resolve, STUCK_BUILD_MS + 100));
		expect(builds).toHaveLength(atOnce + 1);
		for (const build of builds.slice(1, atOnce)) build.resolve(PIPELINE);
		builds[atOnce]?.reject(refusal('internal'));
		await settle();
		void backend.building;
		expect(builds).toHaveLength(atOnce + 2);
		builds[atOnce + 1]?.resolve(PIPELINE);
		await settle();
		expect([backend.buildsCompiling, reports]).toEqual([1, []]);
	});

	it('reports no refused shader of an object where the GPU was lost', async () => {
		const loss = Promise.withResolvers<{ reason: string; message: string }>();
		const { backend, builds, reports, list } = await heldBuilds(loss.promise);
		list(create(1, G.TEMPLATE_INSTANCED_LIT));
		builds[0]?.reject(refusal('internal'));
		await settle();
		expect(backend.building).toBe(true);
		builds[1]?.reject(refusal('internal'));
		// The browser can tell of the loss a little after the build that it ended.
		await new Promise((resolve) => setTimeout(resolve, 50));
		loss.resolve({ reason: 'unknown', message: 'GPU crash' });
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(builds).toHaveLength(2);
		expect(reports).toEqual([]);
	});

	it('keeps the newer build of a compute pipeline that the core makes again under its id', async () => {
		const { builds, list, backend } = await heldBuilds();
		const compute: [number, ...number[]] = [G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_SKIN, 0];
		list(compute);
		list(compute);
		const newer = { ...PIPELINE } as unknown as GPURenderPipeline;
		builds[1]?.resolve(newer);
		await settle();
		builds[0]?.resolve(PIPELINE);
		await settle();
		const { computePipelines } = backend as unknown as { computePipelines: unknown[] };
		expect(computePipelines[1]).toBe(newer);
	});

	it('reports a refused shader that makes the smaller copies of textures', async () => {
		const { device } = fakeDevice();
		device.createRenderPipelineAsync = () => Promise.reject(refusal('validation', 'not valid'));
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		const reports: [string, boolean][] = [];
		backend.refused = (message, shader) => reports.push([message, shader]);
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(reports[0]).toEqual(["the textures' smaller copies: not valid", true]);
	});

	it("reports a refused shader that makes the sky's light", async () => {
		const { device } = fakeDevice();
		const images = new ImageTable();
		let warm: ((code: unknown) => Promise<unknown>) | undefined;
		images.warmGeneratorsWith = (prepare) => {
			warm = prepare;
		};
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS, undefined, images);
		const reports: [string, boolean][] = [];
		backend.refused = (message, shader) => reports.push([message, shader]);
		const generators = {
			environment: { prepare: () => Promise.reject(refusal('validation', 'not valid')) },
			probes: { prepare: () => Promise.resolve() },
		};
		await warm?.(generators);
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(reports).toEqual([["the sky's light: not valid", true]]);
	});
});

describe('the failures of a pipeline that refuse the GPU path', () => {
	const S0032 = "0:11: S0032: no default precision defined for variable 'vec3[9]'";
	/**
	 * What Chrome says when the compiler of an OpenGL ES driver refused a shader with `log`, word for
	 * word after the shader's own text. Newer versions add where in Chrome's code it arose.
	 */
	const compilerText = (log: string, newer = false) =>
		`${'#version 310 es\nvoid main() {}\n'.repeat(3000)}\nProgram compilation failed:\n${log}\n - While initializing [RenderPipeline "mesh lit"]\n${newer ? '    at CreateGLShaderObject (../../third_party/dawn/src/dawn/native/opengl/ShaderModuleGL.cpp:590)\n' : ''}`;
	const failure = (
		reason: string | undefined,
		text: string,
		template: number = G.TEMPLATE_INSTANCED_LIT,
	) => pipelineFailure(Object.assign(new Error(text), { reason }), template);

	it("are the browser's refusals of the engine's shaders, with and without the compiler's text", () => {
		for (const [reason, text] of [
			// Chrome 152 on a Galaxy S21, then Chrome 159 on a Huawei P30.
			['validation', compilerText(S0032)],
			['internal', compilerText(S0032, true)],
			['internal', 'Program link failed:\nL0005: too many varyings\n'],
			// The compiler itself, and the GPU's registers.
			['internal', compilerText('Internal compiler error: compilation aborted')],
			['internal', compilerText('register allocation failed')],
			['internal', compilerText('Failed to allocate registers: shader too complex')],
			// Files of two builds on one site.
			['validation', '[Invalid ShaderModule "mesh lit"] is invalid.'],
			// Safari, for a compiler that stopped and for a shader that it refused.
			['validation', 'Compiler encountered an internal error'],
			['validation', 'Vertex module is not valid'],
			['validation', compilerText('')],
			['internal', 'CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN'],
		] as const)
			expect([text.slice(-60), failure(reason, text).refused]).toEqual([text.slice(-60), true]);
	});

	it('are no lost GPU, no full memory, no shader of the sketch and no other failure', () => {
		for (const [reason, text, template] of [
			['validation', 'The GPU device was lost'],
			['validation', compilerText('0:11: Out of memory')],
			['internal', compilerText(`${S0032}\nout of memory`, true)],
			['validation', compilerText('GL_OUT_OF_MEMORY')],
			['internal', compilerText('error: not enough memory')],
			['internal', compilerText('memory exhausted')],
			['internal', compilerText('Memory allocation failure')],
			['internal', compilerText('failed to allocate GPU memory')],
			['internal', 'CreateGraphicsPipelines failed with VK_ERROR_OUT_OF_DEVICE_MEMORY'],
			['internal', 'D3D12 create graphics pipeline state failed with E_OUTOFMEMORY (0x8007000E)'],
			[undefined, 'The operation was aborted'],
			['validation', compilerText(S0032), G.TEMPLATE_CUSTOM_FIRST],
		] as const)
			expect([text.slice(-60), failure(reason, text, template).refused]).toEqual([
				text.slice(-60),
				false,
			]);
	});

	it("quote the compiler's reason in one short line, without the shader", () => {
		const { reason } = failure('internal', compilerText(S0032));
		expect(reason).toStartWith(`Program compilation failed: ${S0032}`);
		expect(reason).not.toContain('\n');
		expect(reason.length).toBeLessThan(400);
	});
});

/** The device's shaders with the named shaders replaced, for a build that a narrowed set lacks. */
function shadersWith(replacements: Record<string, unknown>): DeviceShaders {
	return new Proxy({} as DeviceShaders, {
		get(_, name) {
			if (typeof name !== 'string') return undefined;
			return name in replacements ? replacements[name] : SHADER;
		},
	});
}

/** A pipeline that its shader file's failed load leaves without draws. */
const loadFailure = () =>
	new ShaderLoadError(
		new Error('404 Not Found'),
		'the engine could not download the shaders that a pipeline needs: 404 Not Found',
	);

/** A table of shaders that holds one group of joined effects, and the group's template. */
function joinedImages(): { images: ImageTable; group: number } {
	const images = new ImageTable();
	const group = G.TEMPLATE_CUSTOM_FIRST + 1;
	images.shaders.set(group, {
		kind: 'effectGroup',
		variants: {},
		locations: [],
		textures: 0,
		members: [],
	});
	return { images, group };
}

/** Replays a list that builds the pipeline of joined template `group` and draws with it once. */
function replayGroup(backend: WebGPUBackend, group: number): void {
	const words = drawList(
		[
			G.OP_CREATE_RENDER_PIPELINE,
			...[1, group, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL, 0, 0],
		],
		[G.OP_BEGIN_RENDER_PASS, ...[0, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, G.PASS_CLEAR_COLOR]],
		[G.OP_SET_PIPELINE, 1],
		[G.OP_DRAW, 3, 1, 0, 0],
		[G.OP_END_RENDER_PASS],
	);
	replayFrom(backend, words, backend.prepare(words, 0, words.length));
}

describe('WebGPUBackend, when a shader is missing or failed to load', () => {
	afterEach(() => {
		receiveMissingVariants();
		receiveUnavailableShaders();
	});

	it('skips a full-screen pass whose variant the loaded set lacks, and reports the word', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
		await settle();
		const reports: [string, number][] = [];
		receiveMissingVariants((pipeline, word) => reports.push([pipeline, word]));
		const words = drawList(
			[
				G.OP_CREATE_RENDER_PIPELINE,
				...[1, G.TEMPLATE_FINAL, G.PERMUTATION_BLOOM, G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE],
				...[1, 0, G.VERTEX_ALL, 0, 0],
			],
			[G.OP_BEGIN_RENDER_PASS, ...[0, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, G.PASS_CLEAR_COLOR]],
			[G.OP_SET_PIPELINE, 1],
			[G.OP_DRAW, 3, 1, 0, 0],
			[G.OP_END_RENDER_PASS],
		);
		const from = backend.prepare(words, 0, words.length);
		// The frame does not wait for the pass, and its draw draws nothing.
		expect(backend.building).toBe(false);
		replayFrom(backend, words, from);
		expect(backend.counts.skippedDraws).toBe(1);
		expect(reports).toEqual([['engine template final, its pick build', G.PERMUTATION_BLOOM]]);
		expect(backend.lostBuilds).toEqual([1]);
	});

	it('skips an engine pass whose shader the loaded set lacks, and reports the shader name', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', shadersWith({ skin: {} }));
		await settle();
		const reports: [string, number][] = [];
		receiveMissingVariants((pipeline, word) => reports.push([pipeline, word]));
		const words = drawList(
			[G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_SKIN, 0],
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_SET_COMPUTE_PIPELINE, 1],
			[G.OP_DISPATCH, 2, 1, 1],
			[G.OP_END_COMPUTE_PASS],
		);
		const from = backend.prepare(words, 0, words.length);
		replayFrom(backend, words, from);
		expect(backend.counts.dispatches).toBe(0);
		expect(backend.building).toBe(false);
		expect(reports).toEqual([['the skinning shader', 0]]);
	});

	it('draws without a pass whose shader file failed to load, and reports the failure', async () => {
		const { device } = fakeDevice();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		await settle();
		backend.moreShaders = {
			ready: () => {
				throw loadFailure();
			},
		} as unknown as DeviceShaderSet;
		const reports: [string, string][] = [];
		receiveUnavailableShaders((pipeline, reason) => reports.push([pipeline, reason]));
		const words = drawList(
			[G.OP_CREATE_COMPUTE_PIPELINE, 1, G.TEMPLATE_DEPTH_PYRAMID, 0],
			[G.OP_BEGIN_COMPUTE_PASS],
			[G.OP_SET_COMPUTE_PIPELINE, 1],
			[G.OP_DISPATCH, 1, 1, 1],
			[G.OP_END_COMPUTE_PASS],
		);
		const from = backend.prepare(words, 0, words.length);
		replayFrom(backend, words, from);
		expect(backend.counts.dispatches).toBe(0);
		expect(backend.building).toBe(false);
		expect(reports).toEqual([
			[
				'compute pass 28',
				'the engine could not download the shaders that a pipeline needs: 404 Not Found',
			],
		]);
	});

	it('hands joined effects back to passes of their own when their shader file fails', async () => {
		const { device } = fakeDevice();
		const { images, group } = joinedImages();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS, undefined, images);
		backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
		await settle();
		backend.moreShaders = {
			shaders: {},
			ready: () => {
				throw loadFailure();
			},
		} as unknown as DeviceShaderSet;
		const reports: string[] = [];
		receiveUnavailableShaders((pipeline) => reports.push(pipeline));
		const apart: number[] = [];
		backend.joins.onFailed = (template) => apart.push(template);
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		replayGroup(backend, group);
		expect(backend.counts.skippedDraws).toBe(1);
		expect(apart).toEqual([group]);
		expect(backend.lostBuilds).toEqual([]);
		// The general report says that the engine draws without the shader, which is wrong here.
		expect(reports).toEqual([]);
		warn.mockRestore();
	});

	it('says that joined effects draw one pass each when the loaded set lacks their word', async () => {
		const { device } = fakeDevice();
		const { images, group } = joinedImages();
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS, undefined, images);
		backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
		await settle();
		// A build for another word, so that the joined shader holds builds but not the one it needs.
		const shader = images.shaders.get(group);
		Object.assign(shader?.variants ?? {}, {
			other: { ...Object.values(SHADER)[0], permutation: 1 << 20 },
		});
		const reports: string[] = [];
		receiveMissingVariants((pipeline) => reports.push(pipeline));
		const apart: number[] = [];
		backend.joins.onFailed = (template) => apart.push(template);
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		replayGroup(backend, group);
		expect(backend.counts.skippedDraws).toBe(1);
		expect(apart).toEqual([group]);
		expect(reports).toEqual([JOINED_SHADER]);
		warn.mockRestore();
	});

	for (const waits of [true, false])
		it(`drops a parked pipeline when its shader file fails, and skips its draws, ${waits ? 'while the frames wait' : 'in play'}`, async () => {
			const { device } = fakeDevice();
			const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
			backend.canvasTarget = { createView: () => ({}) } as unknown as GPUTexture;
			await settle();
			let calls = 0;
			backend.moreShaders = {
				ready: () => {
					if (calls++ === 0) return false;
					throw loadFailure();
				},
			} as unknown as DeviceShaderSet;
			const reports: [string, string][] = [];
			receiveUnavailableShaders((pipeline, reason) => reports.push([pipeline, reason]));
			backend.waitForPrograms = waits;
			const words = drawList(
				[
					G.OP_CREATE_RENDER_PIPELINE,
					...[1, G.TEMPLATE_INSTANCED_LIT, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE],
					...[1, 0, G.VERTEX_ALL, 0, 0],
				],
				[
					G.OP_BEGIN_RENDER_PASS,
					...[0, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, G.PASS_CLEAR_COLOR],
				],
				[G.OP_SET_PIPELINE, 1],
				[G.OP_DRAW, 3, 1, 0, 0],
				[G.OP_END_RENDER_PASS],
			);
			const from = backend.prepare(words, 0, words.length);
			expect(backend.counts.pipelines).toBe(1);
			// A later frame counts its own work alone, so the pipeline that it drops takes nothing off.
			backend.resetCounts();
			// The getter sees the parked pipeline, drops it, and the frame stops waiting.
			expect(backend.building).toBe(false);
			expect(backend.counts.pipelines).toBe(0);
			expect(backend.holding).toBe(false);
			expect(backend.pendingBuilds).toBe(0);
			replayFrom(backend, words, from);
			expect(backend.counts.skippedDraws).toBe(1);
			expect(backend.lostBuilds).toEqual([1]);
			expect(reports).toEqual([
				[
					'engine template mesh lit',
					'the engine could not download the shaders that a pipeline needs: 404 Not Found',
				],
			]);
		});
});

describe('WebGPUBackend, with a material whose builds load one by one', () => {
	afterEach(() => receiveMissingVariants());

	const TEMPLATE = SHADING_CUSTOM_FIRST;
	const shader = (): CustomShader => ({
		variants: {},
		locations: [],
		textures: 0,
		builds: true,
		words: true,
	});
	const build = (permutation: number) => ({
		[`build${permutation}`]: { ...SHADER.main, permutation },
	});

	/** A backend that draws the material into the depth prepass and then the canvas, and its asks. */
	async function drawing(shades = 0) {
		const { device, log } = fakeDevice();
		const images = new ImageTable();
		const asks: number[] = [];
		images.askBuilds = (_, word) => asks.push(word);
		images.setShader(TEMPLATE, shader());
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS, undefined, images);
		await settle();
		log.length = 0;
		const target = [G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL, 0, 0];
		const words = drawList(
			[G.OP_CREATE_RENDER_PIPELINE, 1, TEMPLATE, G.PERMUTATION_PREPASS, ...target],
			[G.OP_CREATE_RENDER_PIPELINE, 2, TEMPLATE, shades, ...target],
		);
		backend.prepare(words, 0, words.length);
		const built = () => log.filter((entry) => entry.startsWith('background build')).length;
		return { backend, images, asks, built };
	}

	it('builds the prepass only once the build that it draws with has arrived', async () => {
		const missing: number[] = [];
		receiveMissingVariants((_, word) => missing.push(word));
		const { backend, images, asks, built } = await drawing();
		// The server holds back the build that shades, and answers every other ask.
		for (const word of asks) if (word !== 0) images.addBuilds(TEMPLATE, word, build(word));
		expect(backend.building).toBe(true);
		expect([built(), missing]).toEqual([0, []]);
		images.addBuilds(TEMPLATE, 0, build(0));
		expect(backend.building).toBe(true);
		expect([built(), missing]).toEqual([2, []]);
	});

	it('gives the soft shadow edges to the old shader when an edit fails, whichever comes first', async () => {
		const shades = G.PERMUTATION_RECEIVE_SHADOWS;
		for (const first of ['edit', 'soft'] as const) {
			const { backend, images, built } = await drawing(shades);
			for (const word of [0, shades]) images.addBuilds(TEMPLATE, word, build(word));
			const drain = async () => {
				for (let tries = 0; tries < 5; tries++) {
					expect(backend.building).toBeBoolean();
					await settle();
				}
				expect(backend.building).toBe(false);
			};
			await drain();
			// The code of the soft edges, which marks each shader that it joins.
			const { late } = backend as unknown as { late: object };
			const join = { ready: false, news: true, made: [] as object[] };
			const joined = new WeakMap<object, object>();
			Object.defineProperties(late, {
				arrived: {
					value: () => {
						const news = join.ready && join.news;
						if (news) join.news = false;
						return news;
					},
				},
				wgsl: {
					value: (picked: WgslShader) => {
						if (!join.ready) return picked;
						const made = joined.get(picked) ?? { ...picked };
						joined.set(picked, made);
						join.made.push(made);
						return made;
					},
				},
			});
			const logged = spyOn(console, 'error').mockImplementation(() => {});
			const edit = () => images.setShader(TEMPLATE, shader());
			const fail = () => images.addBuilds(TEMPLATE, shades, { fault: 'the WGSL has a fault' });
			const before = built();
			if (first === 'edit') {
				edit();
				expect(backend.building).toBe(true);
				images.addBuilds(TEMPLATE, 0, build(0));
				fail();
				await drain();
			}
			join.ready = true;
			expect(backend.building).toBe(true);
			if (first === 'soft') {
				edit();
				expect(backend.building).toBe(true);
				images.addBuilds(TEMPLATE, 0, build(0));
				fail();
			}
			await drain();
			expect(built()).toBeGreaterThan(before);
			const told = logged.mock.calls.map(String);
			logged.mockRestore();
			// The prepass took the edit, and the pipeline that shades says why it could not.
			expect(told).toHaveLength(1);
			expect(told[0]).toContain('keep the old shader');
			// Each pipeline draws with a shader that holds the code.
			const { colored } = backend as unknown as {
				colored: Map<number, { shader: WgslShader }>;
			};
			expect(colored.size).toBeGreaterThan(0);
			for (const { shader } of colored.values()) expect(join.made).toContain(shader);
		}
	});

	it('swaps in new WGSL only once its builds have arrived', async () => {
		const { backend, images, asks, built } = await drawing();
		images.addBuilds(TEMPLATE, 0, build(0));
		expect(backend.building).toBe(true);
		await settle();
		expect([built(), backend.building]).toEqual([2, false]);
		const logged = spyOn(console, 'error').mockImplementation(() => {});
		asks.length = 0;
		images.setShader(TEMPLATE, shader());
		expect(backend.building).toBe(true);
		expect([asks, built()]).toEqual([[0], 2]);
		images.addBuilds(TEMPLATE, 0, build(0));
		expect(backend.building).toBe(true);
		await settle();
		expect([built(), backend.building, logged.mock.calls]).toEqual([4, false, []]);
		// New WGSL with a fault, or whose request was lost, leaves the old pipelines, and the frames
		// go on.
		for (const [answer, message] of [
			[{ fault: 'the WGSL has a fault' }, 'the WGSL has a fault'],
			['Failed to fetch', 'E1424: the builds of a custom shader did not load: Failed to fetch.'],
		] as const) {
			logged.mockClear();
			images.setShader(TEMPLATE, shader());
			expect(backend.building).toBe(true);
			images.addBuilds(TEMPLATE, 0, answer);
			expect([backend.building, built()]).toEqual([false, 4]);
			expect(String(logged.mock.calls[0])).toContain(`keep the old shader: ${message}`);
		}
		logged.mockRestore();
	});
});

describe('a device that the browser took away', () => {
	it('reports the loss rather than the command that happened to fail', async () => {
		const fake = fakeDevice();
		let settle: (info: { reason: string; message: string }) => void = () => {};
		const lost = new Promise<{ reason: string; message: string }>((resolve) => {
			settle = resolve;
		});
		const device = Object.assign(fake.device as unknown as GPUDevice, {
			lost,
			createTexture() {
				throw new Error('GPUDevice.createTexture: Unable to create texture.');
			},
		});
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		settle({ reason: 'unknown', message: 'the GPU process ran out of memory' });
		await Promise.resolve();
		const words = drawList([
			G.OP_CREATE_TEXTURE,
			1,
			4,
			4,
			1,
			G.FORMAT_RGBA8_UNORM,
			G.TEXTURE_USAGE_TEXTURE_BINDING,
			1,
			1,
			G.VIEW_2D,
		]);
		expect(() => replay(backend, words)).toThrow(GpuLostError);
	});

	it('reports a range failure as a plain failure while the device stays alive', () => {
		const fake = fakeDevice();
		const device = fake.device as unknown as GPUDevice;
		let wrote = false;
		device.queue.writeBuffer = () => {
			wrote = true;
			throw new Error('Range consisting of offset and length are out of bounds.');
		};
		const backend = new WebGPUBackend(device, undefined, 'rgba8unorm', SHADERS);
		const words = drawList(
			[G.OP_CREATE_BUFFER, 1, 256, G.BUFFER_USAGE_VERTEX | G.BUFFER_USAGE_COPY_SRC],
			[G.OP_WRITE_BUFFER, 1, 0, 0, 4],
		);
		let thrown: unknown;
		try {
			replay(backend, words);
		} catch (error) {
			thrown = error;
		}
		expect(wrote).toBe(true);
		expect(thrown).toBeInstanceOf(Error);
		expect(thrown).not.toBeInstanceOf(GpuLostError);
	});
});
