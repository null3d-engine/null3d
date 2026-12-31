// The hidden draws through the WebGL2 backend itself, on a stand-in for a WebGL2 context that notes
// every call: which pipelines get one, on which target, and what they leave behind.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import * as G from '../../generated/gpu';
import type { ShaderVariants } from '../../generated/shaders';
import { controlViews, createControlBuffer, Slot } from '../../shared/control';
import { WebGL2Backend } from './backend';

/** What the backend's check for a real context accepts. */
class FakeContext {}

type Call = readonly [name: string, ...args: unknown[]];

/** A program's active samplers, by name, as GL reports them. */
type Samplers = readonly (readonly [name: string, type: string])[];

/**
 * A context that answers as a working one does. It keeps the objects that were made and not deleted,
 * and an error for a call that GL would refuse. `lost` and `signaled` change its answers.
 */
function fakeContext(samplers: Samplers) {
	const calls: Call[] = [];
	const errors: string[] = [];
	const live = new Set<object>();
	const constants = new Map<string, number>();
	const state = { lost: false, signaled: true, links: true, framebuffer: null as unknown };
	const constant = (name: string): number => {
		const known = constants.get(name) ?? constants.size + 1;
		constants.set(name, known);
		return known;
	};
	const answers: Record<string, (...args: unknown[]) => unknown> = {
		viewport: (_x, _y, width, height) => {
			if ((width as number) < 0 || (height as number) < 0) errors.push('viewport INVALID_VALUE');
		},
		bindFramebuffer: (_target, framebuffer) => {
			state.framebuffer = framebuffer;
		},
		checkFramebufferStatus: () => constant('FRAMEBUFFER_COMPLETE'),
		getExtension: () => null,
		getSyncParameter: () => constant(state.signaled ? 'SIGNALED' : 'UNSIGNALED'),
		clientWaitSync: (_sync, _flags, timeout) => {
			if ((timeout as number) > 37_000)
				throw new Error('clientWaitSync: timeout > MAX_CLIENT_WAIT_TIMEOUT_WEBGL');
			return constant(state.signaled ? 'ALREADY_SIGNALED' : 'TIMEOUT_EXPIRED');
		},
		getParameter: (name) => (name === constant('FRAMEBUFFER_BINDING') ? state.framebuffer : 16),
		getProgramParameter: (_program, name) => {
			if (name === constant('ACTIVE_UNIFORMS')) return samplers.length;
			return name === constant('LINK_STATUS') ? state.links : true;
		},
		getActiveUniform: (_program, at) => {
			const [name, type] = samplers[at as number] as readonly [string, string];
			return { name, type: constant(type), size: 1 };
		},
		getUniformLocation: (_program, name) =>
			samplers.some(([sampler]) => sampler === name) ? { name } : null,
		getUniformBlockIndex: () => 0,
		getShaderParameter: () => true,
		getProgramInfoLog: () => '',
		getShaderInfoLog: () => '',
		isContextLost: () => state.lost,
	};
	const gl = new Proxy(new FakeContext(), {
		get(target, name) {
			if (typeof name !== 'string') return Reflect.get(target, name);
			if (/^[A-Z0-9_]+$/.test(name)) return constant(name);
			return (...args: unknown[]) => {
				calls.push([name, ...args]);
				const answer = answers[name];
				if (answer) return answer(...args);
				if (name.startsWith('create') || name === 'fenceSync') {
					const made = { made: name };
					live.add(made);
					return made;
				}
				if (name.startsWith('delete')) live.delete(args[0] as object);
				return undefined;
			};
		},
	}) as unknown as WebGL2RenderingContext;
	return { gl, calls, errors, live, constant, state };
}

const TEMPLATE = G.TEMPLATE_CUSTOM_FIRST;
/** The frame callback timestamps for the hidden draws' steps, on the clock that pauses use. */
let frameAt = performance.now();
const nextFrame = (ms = 16): number => (frameAt = Math.max(frameAt + ms, performance.now()));

/** Steps the hidden draws as the drawing thread's frame callbacks do. */
function steps(backend: WebGL2Backend, count = 1, ms = 16): void {
	for (let k = 0; k < count; k++) backend.stepWarm(nextFrame(ms));
}

/** Lets the pending dynamic import and its callbacks settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A backend whose hidden draws have loaded, with one custom template of two builds. */
async function started(
	fragment: { uniformBlocks?: unknown[]; textures?: unknown[] } = {},
	samplers: Samplers = [],
	stalled = false,
	whileLoading: (backend: WebGL2Backend) => void = () => {},
) {
	const context = fakeContext(samplers);
	const backend = new WebGL2Backend(
		context.gl,
		{ width: 4, height: 4 } as OffscreenCanvas,
		new Proxy({}, { get: () => ({}) }) as never,
		true,
		'reversed',
	);
	const { slots } = controlViews(createControlBuffer(false));
	if (stalled) Atomics.store(slots, Slot.BuildsAheadStall, 1);
	backend.watchStall(slots);
	backend.startWarm();
	whileLoading(backend);
	await import('./warm-draws');
	await settle();
	const stage = { source: '', uniformBlocks: [], textures: [] };
	const build = (permutation: number) => ({
		permutation,
		wgsl: null,
		glsl: { main: { vertex: stage, fragment: { ...stage, ...fragment } } },
	});
	const shader = {
		plain: build(0),
		weighted: build(G.PERMUTATION_WEIGHTED),
	} as unknown as ShaderVariants;
	backend.defineTemplate(TEMPLATE, { shader, pipeline: 'main' });
	context.calls.length = 0;
	return { ...context, backend, slots };
}

interface PipelineOptions {
	flags?: number;
	permutation?: number;
	color?: number;
	samples?: number;
}

/** The words of a create command of the custom template. */
const create = (id: number, options: PipelineOptions = {}) => [
	G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
	id,
	TEMPLATE,
	options.permutation ?? 0,
	options.color ?? G.FORMAT_RGBA8_UNORM,
	G.FORMAT_NONE,
	options.samples ?? 1,
	options.flags ?? 0,
	0,
	0,
	0,
];
const setPipeline = (id: number) => [G.OP_SET_PIPELINE | (2 << 8), id];

/** Prepares and replays a list of commands. A frame with `draws` false only uploads. */
function replay(backend: WebGL2Backend, commands: number[], draws: boolean): void {
	const memory = new ArrayBuffer(4096);
	const words = new Uint32Array(memory);
	words.set(commands);
	const from = backend.prepare(words, 0, commands.length);
	backend.replay(words, new Float32Array(memory), from, commands.length, memory, draws);
}

/** The kinds of the live objects, less the programs and shaders, which the scene's pipelines keep. */
const madeForDraws = (live: ReadonlySet<object>) =>
	[...live]
		.map((made) => (made as { made: string }).made)
		.filter((name) => !/Program|Shader/.test(name));

const named = (calls: readonly Call[], name: string) => calls.filter(([call]) => call === name);

describe('the hidden draws of the WebGL2 backend', () => {
	const globals = globalThis as { WebGL2RenderingContext?: unknown };
	const real = globals.WebGL2RenderingContext;
	beforeAll(() => {
		globals.WebGL2RenderingContext = FakeContext;
	});
	afterAll(() => {
		if (real === undefined) delete globals.WebGL2RenderingContext;
		else globals.WebGL2RenderingContext = real;
	});
	it('draw once with each pipeline that a frame creates, and free what they made', async () => {
		const { backend, calls, live, errors } = await started();
		replay(backend, [...create(1), ...create(2, { flags: G.STATE_BLEND_NORMAL })], false);
		steps(backend, 2);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(2);
		expect(madeForDraws(live)).toContain('createFramebuffer');
		// The step polls the fence with getSyncParameter; it never calls clientWaitSync.
		expect(named(calls, 'clientWaitSync')).toEqual([]);
		backend.takeListing();
		expect(madeForDraws(live)).toEqual([]);
		expect(errors).toEqual([]);
		// A pipeline that comes after the first frame gets none.
		replay(backend, create(3, { flags: G.STATE_CULL_NONE }), false);
		steps(backend, 2);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(2);
	});

	it('outlive a frame that only uploads, and end for a pipeline that a frame draws with', async () => {
		const { backend, calls } = await started();
		const blended = { flags: G.STATE_BLEND_NORMAL };
		replay(
			backend,
			[...create(1), ...create(2, blended), ...setPipeline(1), ...setPipeline(2)],
			false,
		);
		steps(backend, 2);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(2);
		const drawn = await started();
		replay(drawn.backend, [...create(1), ...create(2, blended), ...setPipeline(1)], true);
		steps(drawn.backend, 2);
		expect(named(drawn.calls, 'drawArraysInstanced')).toHaveLength(1);
	});

	it('draw into the target of the pipeline: its samples, and both colors of the weighted layer', async () => {
		const { backend, calls, constant } = await started();
		replay(backend, create(1, { samples: 4 }), false);
		steps(backend, 1);
		expect(named(calls, 'renderbufferStorageMultisample').map((call) => call[2])).toEqual([4]);
		calls.length = 0;
		const weighted = {
			permutation: G.PERMUTATION_WEIGHTED,
			color: G.FORMAT_RGBA16_FLOAT,
			flags: G.STATE_BLEND_ADDITIVE,
		};
		replay(backend, create(2, weighted), false);
		steps(backend, 1);
		expect(named(calls, 'renderbufferStorage').map((call) => call[2])).toEqual([
			constant('RGBA16F'),
			constant('R16F'),
		]);
		const [first, second] = named(calls, 'framebufferRenderbuffer').map((call) => call[2]);
		expect(first).toBe(constant('COLOR_ATTACHMENT0'));
		expect(second).toBe(0x8ce1);
		expect(named(calls, 'drawBuffers')).toEqual([['drawBuffers', [0x8ce0, 0x8ce1]]]);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(1);
	});

	it('draw with the red-only write mask and the smallest blend mode of the pipeline', async () => {
		const { backend, calls, constant } = await started();
		replay(backend, create(1, { flags: G.STATE_COLOR_RED_ONLY }), false);
		steps(backend, 1);
		expect(named(calls, 'colorMask').at(-1)).toEqual(['colorMask', true, false, false, false]);
		replay(backend, create(2, { flags: G.STATE_BLEND_MIN }), false);
		steps(backend, 1);
		expect(named(calls, 'blendEquationSeparate').at(-1)).toEqual([
			'blendEquationSeparate',
			constant('MIN'),
			constant('FUNC_ADD'),
		]);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(2);
	});

	it('draw a mirrored pipeline with the opposite cull face, apart from the unmirrored one', async () => {
		const { backend, calls, constant } = await started();
		replay(backend, create(1, { flags: G.STATE_MIRRORED }), false);
		steps(backend, 1);
		expect(named(calls, 'cullFace').at(-1)).toEqual(['cullFace', constant('FRONT')]);
		replay(backend, create(2, { flags: G.STATE_MIRRORED | G.STATE_CULL_FRONT }), false);
		steps(backend, 1);
		expect(named(calls, 'cullFace').at(-1)).toEqual(['cullFace', constant('BACK')]);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(2);
	});

	it("bind a blank texture of each sampler's own kind, and a buffer to each uniform block", async () => {
		const textures = [
			{ name: 'albedo', group: 2, binding: 0 },
			{ name: 'shadow', group: 2, binding: 1 },
			{ name: 'joints', group: 2, binding: 2 },
		].map((texture) => ({ ...texture, sampler: null }));
		const { backend, calls, constant, errors } = await started(
			{ textures, uniformBlocks: [{ name: 'frame', group: 0, binding: 0 }] },
			[
				['albedo', 'SAMPLER_2D'],
				['shadow', 'SAMPLER_2D_ARRAY_SHADOW'],
				['joints', 'UNSIGNED_INT_SAMPLER_2D'],
			],
		);
		replay(backend, create(1), false);
		steps(backend, 1);
		const stores = [...named(calls, 'texStorage2D'), ...named(calls, 'texStorage3D')];
		expect(new Set(stores.map((call) => call[3]))).toEqual(
			new Set([constant('RGBA8'), constant('RGBA32UI'), constant('DEPTH_COMPONENT24')]),
		);
		// The driver refuses a depth texture that a shadow sampler reads without a comparison.
		expect(named(calls, 'texParameteri').map((call) => call[2])).toContain(
			constant('TEXTURE_COMPARE_MODE'),
		);
		expect(named(calls, 'bindBufferRange')).toHaveLength(1);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(1);
		expect(errors).toEqual([]);
	});

	it("put the framebuffer and viewport back, and leave a generator's unknown viewport alone", async () => {
		const { backend, gl, calls, errors, state } = await started();
		const inside = { framebuffer: 'of the scene' };
		gl.bindFramebuffer(gl.FRAMEBUFFER, inside);
		const cache = (backend as unknown as { viewport: number[] }).viewport;
		cache.splice(0, 4, 1, 2, 30, 40);
		replay(backend, create(1), false);
		steps(backend, 1);
		expect(state.framebuffer).toBe(inside);
		expect(named(calls, 'viewport').at(-1)).toEqual(['viewport', 1, 2, 30, 40]);
		cache.fill(-1);
		replay(backend, create(2, { flags: G.STATE_CULL_NONE }), false);
		steps(backend, 1);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(2);
		expect(errors).toEqual([]);
	});

	it('leave a program that does not link to the draw of the scene, with no report', async () => {
		const { backend, calls, state } = await started();
		state.links = false;
		const refused: string[] = [];
		(backend as unknown as { refused: (name: string) => void }).refused = (name) =>
			refused.push(name);
		replay(backend, create(1), false);
		steps(backend, 2);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(0);
		expect(refused).toEqual([]);
		// The scene's own draw links the program again and takes it.
		state.links = true;
		calls.length = 0;
		replay(backend, setPipeline(1), true);
		expect(named(calls, 'getProgramParameter')).not.toHaveLength(0);
		expect(named(calls, 'useProgram')).toHaveLength(1);
	});

	it("wait while the renderer times the GPU's queue, and keep time between two timings", async () => {
		const { backend, calls, state } = await started();
		state.signaled = false;
		replay(backend, create(1), false);
		steps(backend, 1);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(1);
		// One draw is on its way, so no other draw starts, and the timing waits.
		replay(backend, create(2, { flags: G.STATE_CULL_NONE }), false);
		steps(backend, 1);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(1);
		expect(backend.pauseWarm()).toBe(false);
		state.signaled = true;
		steps(backend, 1);
		expect(backend.pauseWarm()).toBe(true);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(1);
		backend.resumeWarm();
		expect(backend.pauseWarm()).toBe(false);
		steps(backend, 1);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(2);
	});

	it('go on after a refused pause that nobody asks for again', async () => {
		const { backend, calls, state } = await started();
		state.signaled = false;
		replay(backend, create(1), false);
		steps(backend, 1);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(1);
		expect(backend.pauseWarm()).toBe(false);
		state.signaled = true;
		replay(backend, create(2, { flags: G.STATE_CULL_NONE }), false);
		steps(backend, 1);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(1);
		steps(backend, 1, 600);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(2);
	});

	it('keep a pause that began while their code loaded', async () => {
		const { backend, calls } = await started({}, [], false, (loading) => {
			expect(loading.pauseWarm()).toBe(true);
		});
		replay(backend, create(1), false);
		steps(backend, 1);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(0);
		backend.resumeWarm();
		steps(backend, 1);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(1);
	});

	it('are not downloaded by a start that an earlier one told of a stall', async () => {
		const asked: boolean[] = [];
		const ask = (backend: WebGL2Backend) =>
			asked.push((backend as unknown as { warmLoading: boolean }).warmLoading);
		await started({}, [], false, ask);
		await started({}, [], true, ask);
		expect(asked).toEqual([true, false]);
	});

	it('draw nothing once a stall shows after the start', async () => {
		const { backend, calls, slots } = await started();
		Atomics.store(slots, Slot.BuildsAheadStall, 1);
		replay(backend, [...create(1), ...create(2, { flags: G.STATE_CULL_NONE })], false);
		steps(backend, 2);
		expect(named(calls, 'drawArraysInstanced')).toHaveLength(0);
	});

	it('draw nothing where builds ahead stall the page, or on a lost context', async () => {
		const stalled = await started({}, [], true);
		replay(stalled.backend, create(1), false);
		steps(stalled.backend, 2);
		expect(named(stalled.calls, 'drawArraysInstanced')).toHaveLength(0);
		const { backend, calls, state } = await started();
		state.signaled = false;
		replay(backend, [...create(1), ...create(2, { flags: G.STATE_CULL_NONE })], false);
		steps(backend, 2);
		state.lost = true;
		calls.length = 0;
		steps(backend, 1);
		expect(calls.filter(([name]) => name !== 'isContextLost')).toEqual([]);
	});
});
