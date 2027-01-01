import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as G from '../generated/gpu';
import {
	type DeviceShaders,
	type FirstUseShaders,
	loadGlslShaders,
	type ShaderVariants,
} from '../generated/shaders';
import { DeviceShaderSet } from '../gpu/device-shaders';
import { WebGL2Backend } from '../gpu/webgl2/backend';
import { contextFinished } from '../gpu/webgl2/context';
import { DEPTH_SETUPS } from '../gpu/webgl2/depth';
import { COMPILES_AT_ONCE, programHost } from '../gpu/webgl2/programs';
import type { CoreDevice } from '../page/limits';
import { createControlBuffer, SLOT_COUNT, Slot } from '../shared/control';
import { type CustomShader, ImageTable } from '../shared/images';
import { createMetricsBuffer, FrameRecorder, Role } from '../shared/metrics';
import { ContextHold } from './loss';
import { Drawing } from './recovery';
import { createRenderer, type Renderer } from './renderer';
import { timeFence, webgl2Renderer } from './webgl2-renderers';

/** The timers that the code under test set, which the tests run. */
let timers: { run: () => void; id: number }[] = [];
let timerIds = 0;

beforeEach(() => {
	timers = [];
	spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void) => {
		timers.push({ run, id: ++timerIds });
		return timerIds;
	}) as unknown as typeof setTimeout);
	spyOn(globalThis, 'clearTimeout').mockImplementation(((id: number) => {
		timers = timers.filter((timer) => timer.id !== id);
	}) as unknown as typeof clearTimeout);
});

afterEach(() => mock.restore());

/** Lets the promises settle, and runs the timers that wait, for several rounds. */
async function runTimers(rounds = 5): Promise<void> {
	for (let round = 0; round < rounds; round++) {
		await new Promise((resolve) => setImmediate(resolve));
		for (const { run } of timers.splice(0)) run();
	}
	await new Promise((resolve) => setImmediate(resolve));
}

const parallel = { COMPLETION_STATUS_KHR: 0x91b1 } as KHR_parallel_shader_compile;

/**
 * A canvas and its WebGL2 context, which act out a loss as a browser does. The context counts as
 * lost at once, and then ignores every call. The one that comes back is the same object, and it
 * refuses each object made before. It comes back only if a listener cancelled the loss event.
 * `refused` lists the calls with old objects. Fences signal, and programs finish
 * their compile, once `gpu.done` is true. `made` and `deleted` count the objects.
 */
function strictContext(options: { timer?: boolean } = {}) {
	const gpu = { done: false };
	const refused: string[] = [];
	const count = { made: 0, deleted: 0 };
	/** The loss count at which each object was made, or none for one that a lost context made. */
	const madeAt = new WeakMap<object, number>();
	let losses = 0;
	let lost = false;
	/** False once a loss was not cancelled: the browser then never gives the context back. */
	let offered = true;
	const canvas = Object.assign(new EventTarget(), { width: 4, height: 4, getContext: () => gl });
	const constants = new Map<string, number>();
	const constant = (name: string) => {
		if (!constants.has(name)) constants.set(name, constants.size + 1);
		return constants.get(name);
	};
	const answer = (name: string, args: unknown[]): unknown => {
		if (/^(create|fenceSync)/.test(name)) {
			const object = {};
			if (!lost) {
				madeAt.set(object, losses);
				count.made++;
			}
			return object;
		}
		if (lost) return name === 'getSyncParameter' ? constant('SIGNALED') : null;
		if (
			args.some((arg) => arg && madeAt.has(arg as object) && madeAt.get(arg as object) !== losses)
		)
			refused.push(name);
		if (name.startsWith('delete') && args[0]) count.deleted++;
		if (name === 'checkFramebufferStatus') return constant('FRAMEBUFFER_COMPLETE');
		if (name === 'getSyncParameter') return gpu.done ? constant('SIGNALED') : 0;
		if (name === 'getProgramParameter')
			return args[1] === parallel.COMPLETION_STATUS_KHR ? gpu.done : true;
		if (name === 'getParameter') return 16;
		if (name === 'getExtension') {
			if (args[0] === 'KHR_parallel_shader_compile') return parallel;
			if (options.timer && args[0] === 'EXT_disjoint_timer_query_webgl2')
				return { TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fb6 };
			return null;
		}
		return undefined;
	};
	const gl = new Proxy(
		{},
		{
			get(_, name: string) {
				if (name === 'canvas') return canvas;
				if (name === 'isContextLost') return () => lost;
				if (/^[A-Z0-9_]+$/.test(name)) return constant(name);
				return (...args: unknown[]) => answer(name, args);
			},
		},
	) as WebGL2RenderingContext;
	/** Loses the context, and brings it back where the browser offers it. */
	const loseAndRestore = () => {
		const event = new Event('webglcontextlost', { cancelable: true });
		lost = true;
		canvas.dispatchEvent(event);
		losses++;
		offered &&= event.defaultPrevented;
		if (!offered) return;
		lost = false;
		canvas.dispatchEvent(new Event('webglcontextrestored'));
	};
	return {
		gl,
		canvas: canvas as unknown as HTMLCanvasElement,
		gpu,
		refused,
		count,
		loseAndRestore,
	};
}

/** The templates of more pipelines than compile at once, so that some wait for a turn. */
const TEMPLATES = Array.from(
	{ length: COMPILES_AT_ONCE + 2 },
	(_, k) => G.TEMPLATE_CUSTOM_FIRST + k,
);

/** An effect of the page whose shader says nothing. */
function effect(): CustomShader {
	const stage = { source: '//', uniformBlocks: [], textures: [] };
	const glsl = { main: { vertex: stage, fragment: stage } };
	const variants = { plain: { permutation: 0, wgsl: null, glsl } } as unknown as ShaderVariants;
	return { variants, locations: [], textures: 0, kind: 'effect' };
}

/** The images of a page whose custom effects draw with `TEMPLATES`. */
function customImages(): ImageTable {
	const images = new ImageTable();
	for (const template of TEMPLATES) images.shaders.set(template, effect());
	return images;
}

/**
 * A scene renderer on `context` that drew one frame, whose list made a buffer, a texture and
 * pipelines that still compile or wait for their turn.
 */
async function drawnRenderer(context: ReturnType<typeof strictContext>): Promise<Renderer> {
	const words: number[] = [];
	const push = (op: number, operands: number[]) =>
		words.push(op | ((operands.length + 1) << 8), ...operands);
	const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
	TEMPLATES.forEach((template, k) => {
		push(G.OP_CREATE_RENDER_PIPELINE, [
			...[k + 1, template, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
			...[0, 0],
		]);
	});
	push(G.OP_CREATE_BUFFER, [1, 64, G.BUFFER_USAGE_UNIFORM]);
	push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
	push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
	push(G.OP_END_RENDER_PASS, []);
	const memory = new SharedArrayBuffer(1 << 16);
	new Uint32Array(memory).set(words);
	const control = createControlBuffer(false);
	const slots = new Int32Array(control);
	Atomics.store(slots, Slot.DrawListWords0 + 1, words.length);
	Atomics.store(slots, Slot.DrawListFrame0 + 1, 1);
	Atomics.store(slots, Slot.FramesTaken, 1);
	const metrics = createMetricsBuffer(false, 0);
	const renderer = webgl2Renderer(
		context.canvas,
		context.gl,
		{
			tier: 'webgl2',
			scene: { memory: { buffer: memory }, control },
			metrics,
			imageTable: customImages(),
			device: {
				sharedUploads: true,
				depth: 'reversed',
				parallelCompile: true,
				transparent: false,
				multiDraw: false,
			},
		} as never,
		new DeviceShaderSet(await loadGlslShaders(0), 0, () => Promise.reject(new Error('no file'))),
		undefined,
	);
	renderer.prepare(1);
	renderer.drawFrame({ frame: 1, background: [0, 0, 0] }, new FrameRecorder(metrics, Role.Render));
	return renderer;
}

describe('a WebGL2 context that comes back after a loss', () => {
	it('gets no call with an object of a wait for the GPU that began before the loss', async () => {
		const context = strictContext();
		const { over } = new ContextHold(context.canvas);
		const finished = contextFinished(context.gl, over);
		const timed = timeFence(context.gl, over);
		context.loseAndRestore();
		await runTimers();
		expect(context.refused).toEqual([]);
		expect(await finished).toBe(false);
		expect(await timed).toBeUndefined();
		// A wait that begins after the loss is the lost renderer's too, and makes nothing.
		const { made } = context.count;
		expect(await contextFinished(context.gl, over)).toBe(false);
		expect(context.count.made).toBe(made);
	});

	it('gets no call with a program that compiled in the background at the loss', async () => {
		const context = strictContext();
		const { over } = new ContextHold(context.canvas);
		const host = programHost(context.gl, DEPTH_SETUPS.reversed, parallel, over);
		const template = {
			shader: await loadGlslShaders(0).then((shaders) => shaders.mipmap),
			pipeline: 'main',
		} as never;
		let failure: unknown;
		host.programLater(template).catch((error) => {
			failure = error;
		});
		context.loseAndRestore();
		await runTimers();
		expect(context.refused).toEqual([]);
		// The wait ends, so that a load that waits for the program goes on.
		expect(String(failure)).toContain('context went');
	});

	it('gets no program that was asked for after the loss', async () => {
		const context = strictContext();
		const { over } = new ContextHold(context.canvas);
		const host = programHost(context.gl, DEPTH_SETUPS.reversed, parallel, over);
		const template = {
			shader: await loadGlslShaders(0).then((shaders) => shaders.mipmap),
			pipeline: 'main',
		} as never;
		context.loseAndRestore();
		await runTimers();
		const { made } = context.count;
		const waiting = Symbol('waiting');
		const failure = await Promise.race([
			host.programLater(template).then(
				() => undefined,
				(error) => String(error),
			),
			new Promise<typeof waiting>((resolve) => setImmediate(() => resolve(waiting))),
		]);
		expect(failure).toContain('context went');
		expect(context.count.made).toBe(made);
		expect(context.refused).toEqual([]);
	});

	it('gets no delete from a renderer that stops only after the context came back', async () => {
		const context = strictContext();
		const renderer = await drawnRenderer(context);
		expect(context.count.made).toBeGreaterThan(5);
		const { deleted } = context.count;
		context.loseAndRestore();
		await runTimers();
		expect(context.refused).toEqual([]);
		renderer.destroy();
		await runTimers();
		expect(context.refused).toEqual([]);
		expect(context.count.deleted).toBe(deleted);
	});

	it('gets no timer query delete from a renderer that stops only after the context came back', async () => {
		const context = strictContext({ timer: true });
		const renderer = await drawnRenderer(context);
		const { deleted } = context.count;
		context.loseAndRestore();
		await runTimers();
		renderer.destroy();
		await runTimers();
		expect(context.refused).toEqual([]);
		expect(context.count.deleted).toBe(deleted);
	});

	it('ends a capture that waits for builds at the loss', async () => {
		const context = strictContext();
		const renderer = await drawnRenderer(context);
		let failure: unknown;
		renderer.capture({ frame: 1, background: [0, 0, 0] }).catch((error) => {
			failure = error;
		});
		context.loseAndRestore();
		await runTimers();
		expect(String(failure)).toContain('the GPU was lost');
		expect(context.refused).toEqual([]);
	});

	it('gets no program for a shader file that arrives after the loss', async () => {
		const { plain } = effect().variants;
		const other = { ...plain, permutation: G.PERMUTATION_FXAA };
		const loaded = { ...(await loadGlslShaders(0)), particle_map: { plain, other } };
		const shaders = loaded as unknown as DeviceShaders;
		const context = strictContext();
		const { gl, canvas, count } = context;
		const { over } = new ContextHold(canvas);
		const backend = new WebGL2Backend(
			...([gl, canvas, shaders, true, 'reversed', undefined, true, false, false, over] as const),
		);
		backend.moreShaders = { shaders, ready: () => true } as unknown as DeviceShaderSet;
		const arrive = (builds: object) =>
			backend.precompile(['bump'], { particle_map: builds } as unknown as FirstUseShaders);
		const { made } = count;
		arrive({ plain });
		const atArrival = count.made;
		expect(atArrival).toBeGreaterThan(made);
		context.loseAndRestore();
		arrive({ other });
		expect(count.made).toBe(atArrival);
	});

	it('gets no call from the renderers of two losses in a row', async () => {
		const context = strictContext();
		const first = await drawnRenderer(context);
		void first.finished();
		void first.timeIdleWork?.();
		context.loseAndRestore();
		first.destroy();
		const second = await drawnRenderer(context);
		void second.finished();
		context.loseAndRestore();
		second.destroy();
		const third = await drawnRenderer(context);
		context.gpu.done = true;
		await runTimers();
		expect(context.refused).toEqual([]);
		// The renderer that draws on the context that came back still works.
		expect(await Promise.race([third.lost, 'draws'])).toBe('draws');
	});

	it('starts a new renderer after a second loss while the page is hidden', async () => {
		const context = strictContext();
		const listening = new Set<unknown>();
		const { canvas } = context;
		const add = canvas.addEventListener.bind(canvas);
		spyOn(canvas, 'addEventListener').mockImplementation(((
			name: string,
			run: () => void,
			options?: { signal?: AbortSignal },
		) => {
			add(name, run, options);
			listening.add(options?.signal);
		}) as never);
		const slots = new Int32Array(createControlBuffer(false), 0, SLOT_COUNT);
		const failures: string[] = [];
		const make = () => createRenderer(canvas, { tier: 'webgl2', device: {} as CoreDevice });
		const first = await make();
		const frames: (() => void)[] = [];
		const thread = globalThis as { requestAnimationFrame?: unknown };
		const browserFrames = thread.requestAnimationFrame;
		thread.requestAnimationFrame = (run: () => void) => frames.push(run);
		try {
			const drawing = new Drawing(
				first,
				make,
				() => ({ stop() {} }),
				slots,
				(reason) => {
					failures.push(reason);
				},
			);
			Atomics.store(slots, Slot.Hidden, 1);
			context.loseAndRestore();
			await runTimers();
			// The context came back, and the engine waits for the player with no renderer on it.
			expect(drawing.renderer).toBe(first);
			context.loseAndRestore();
			context.loseAndRestore();
			await runTimers();
			expect(context.gl.isContextLost()).toBe(false);
			Atomics.store(slots, Slot.Hidden, 0);
			for (const run of frames.splice(0)) run();
			await runTimers();
			expect(failures).toEqual([]);
			expect(drawing.renderer).not.toBe(first);
			// Only the new renderer still listens, as a listener would keep the canvas alive.
			const live = [...listening].filter((signal) => !(signal as AbortSignal)?.aborted);
			expect(live).toHaveLength(1);
		} finally {
			thread.requestAnimationFrame = browserFrames;
		}
	});

	it('gets its objects deleted when the renderer gives up a context that was not lost', async () => {
		const context = strictContext();
		const renderer = await drawnRenderer(context);
		const { deleted } = context.count;
		renderer.destroy();
		expect(context.count.deleted).toBeGreaterThan(deleted + 3);
		expect(context.refused).toEqual([]);
	});

	it('ends the hold inside the loss event, and at a stop without calling it a loss', async () => {
		const { canvas, loseAndRestore } = strictContext();
		const hold = new ContextHold(canvas);
		let overAtRestore = false;
		canvas.addEventListener('webglcontextrestored', () => {
			overAtRestore = hold.over.aborted;
		});
		loseAndRestore();
		expect(overAtRestore).toBe(true);
		expect(await hold.lost).toBe('the WebGL2 context was lost');
		const given = new ContextHold(canvas);
		given.end();
		expect(given.over.aborted).toBe(true);
		loseAndRestore();
		expect(await Promise.race([given.lost, 'no loss'])).toBe('no loss');
	});
});
