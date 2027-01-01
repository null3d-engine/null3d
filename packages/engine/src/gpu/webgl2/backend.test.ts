import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import * as G from '../../generated/gpu';
import {
	type DeviceShaders,
	type FirstUseShaders,
	type GlslProgram,
	loadGlslShaders,
	type ShaderVariants,
} from '../../generated/shaders';
import { Presenter } from '../../render/loop';
import { FrameReplay } from '../../render/scene-renderer';
import { webgl2Renderer } from '../../render/webgl2-renderers';
import { controlViews, createControlBuffer, Slot } from '../../shared/control';
import { type CustomShader, ImageTable } from '../../shared/images';
import { MemoryViews } from '../../shared/memory-views';
import { createMetricsBuffer, type FrameRecorder } from '../../shared/metrics';
import type { DeviceShaderSet } from '../device-shaders';
import type { ListedCommand, PipelineList } from '../early-builds';
import { JOINED_SHADER } from '../effect-join';
import { ReadSink } from '../readback';
import { STUCK_BUILD_MS } from '../running-builds';
import { ShaderLoadError } from '../shader-load-error';
import { receiveMissingVariants, receiveUnavailableShaders } from '../variants';
import { WebGL2Backend, WebGL2TargetRefused } from './backend';
import { METAL_FAULT, RELINK_TAIL } from './program-checks';
import { COMPILES_AT_ONCE, type Program } from './programs';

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

/**
 * A WebGL2 context that lists the calls made on it, with their arguments in `log`. Its constants
 * are numbers, it offers no extension, each create call makes an empty object, every program links
 * and every framebuffer is complete. With `uniforms`, every uniform that a program asks for
 * exists. `answer` gives a call's result in place of the fake's own, when it returns one.
 */
function fakeContext(
	uniforms = false,
	answer: (name: string, args: unknown[]) => unknown = () => undefined,
) {
	const calls: string[] = [];
	const log: [string, ...unknown[]][] = [];
	/** The attachment lists passed to `invalidateFramebuffer`, in call order. */
	const invalidates: number[][] = [];
	let constants = 0;
	const values = new Map<string, number>();
	const constant = (name: string) => {
		if (!values.has(name)) values.set(name, ++constants);
		return values.get(name);
	};
	const gl = new Proxy(
		{},
		{
			get(_, name: string) {
				if (/^[A-Z0-9_]+$/.test(name)) return constant(name);
				return (...args: unknown[]) => {
					calls.push(name);
					log.push([name, ...args]);
					const answered = answer(name, args);
					if (answered !== undefined) return answered;
					if (name === 'invalidateFramebuffer') invalidates.push((args[1] as number[]) ?? []);
					if (name === 'checkFramebufferStatus') return constant('FRAMEBUFFER_COMPLETE');
					if (name === 'getExtension') return null;
					if (name === 'getParameter') return 4;
					if (name === 'getProgramParameter') return true;
					if (name === 'isContextLost') return false;
					if (name.startsWith('create')) return {};
					if (name === 'getUniformLocation') return uniforms ? {} : null;
					return undefined;
				};
			},
		},
	);
	return { gl: gl as WebGL2RenderingContext, calls, invalidates, log };
}

/** The two stages of a program whose code stands for itself. */
const stage = (source: string) => ({ source, uniformBlocks: [], textures: [] });

/** Gives `backend` a stand-in for the soft shadow edges, whose code is there once `ready` is true. */
function softJoin(backend: WebGL2Backend) {
	const join = { ready: false, news: true };
	const soften = (source: string) => source.replace('hard', 'soft');
	const softened = new WeakMap<GlslProgram, GlslProgram>();
	Object.assign(backend, {
		late: {
			asked: 1,
			want: () => {},
			waits: () => false,
			buildOf: (permutation: number) => permutation,
			arrived: () => {
				const news = join.ready && join.news;
				if (news) join.news = false;
				return news;
			},
			glsl: (program: GlslProgram) => {
				if (!join.ready || !program.fragment.source.startsWith('hard')) return program;
				const made = softened.get(program) ?? {
					...program,
					fragment: stage(soften(program.fragment.source)),
				};
				softened.set(program, made);
				return made;
			},
		},
	});
	return join;
}

/**
 * A backend that compiles its first programs of `count` surfaces that read the sun's shadow, while
 * the last two wait. The code of the soft edges counts as there once `join.ready` is true, and the
 * programs that compile are ready once `done.now` is.
 */
async function backendWithWaitingPrograms(images = new ImageTable()) {
	const done = { now: false };
	const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
	const { gl, log } = fakeContext(false, (name, args) =>
		name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile'
			? parallel
			: name === 'getProgramParameter' && args[1] === parallel.COMPLETION_STATUS_KHR
				? done.now
				: undefined,
	);
	const canvas = { width: 4, height: 4 } as OffscreenCanvas;
	const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed', images);
	const permutation = G.PERMUTATION_RECEIVE_SHADOWS;
	const count = COMPILES_AT_ONCE + 2;
	const list = Array.from({ length: count }, (_, k) => {
		const glsl = { main: { vertex: stage('vertex'), fragment: stage(`hard ${k};`) } };
		const shader: ShaderVariants = { table: { permutation, wgsl: null, glsl } };
		backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST + k, { shader, pipeline: 'main' });
		const target = [G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE, 1, G.STATE_CULL_NONE, 0, 0, 0];
		return [G.OP_CREATE_RENDER_PIPELINE, G.TEMPLATE_CUSTOM_FIRST + k, permutation, ...target];
	});
	const join = softJoin(backend);
	log.length = 0;
	backend.buildEarly(earlyList(...list.flat()));
	return { backend, log, done, join, count, permutation };
}

/**
 * A backend on a context without background compiles that has drawn a frame with `drawn` surfaces
 * that read the sun's shadow, and that holds `hidden` more which no frame draws with. All are built,
 * and the frames wait for no build. Every compile is slow. `frame` runs one frame of play, as the
 * frame replay does, and gives what it compiled and drew. `arrive` brings the code of the soft edges.
 */
async function steppedSurfaces(drawn: number, hidden: number) {
	const slow = 400;
	let now = 1000;
	const texts = new Map<object, string>();
	const linking: object[] = [];
	const compiled: string[] = [];
	const deleted = new Set<object>();
	let refused: string | undefined;
	const { gl } = fakeContext(false, (name, args) => {
		if (name === 'createProgram' || name === 'createShader') return {};
		if (name === 'shaderSource') texts.set(args[0] as object, String(args[1]));
		if (name === 'attachShader')
			texts.set(args[0] as object, texts.get(args[1] as object) as string);
		if (name === 'deleteProgram') deleted.add(args[0] as object);
		if (name === 'linkProgram') linking.push(args[0] as object);
		if (/^(get|check)/.test(name) && name !== 'getExtension')
			for (const program of linking.splice(0)) {
				if (deleted.has(program)) continue;
				now += slow;
				compiled.push(texts.get(program) as string);
			}
		const faulty = texts.get(args[0] as object) === refused;
		if (name === 'getProgramInfoLog' && faulty) return METAL_FAULT;
		return name === 'getProgramParameter' ? !faulty : undefined;
	});
	const clock = spyOn(performance, 'now').mockImplementation(() => now);
	const canvas = { width: 4, height: 4 } as OffscreenCanvas;
	const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
	const join = softJoin(backend);
	const permutation = G.PERMUTATION_RECEIVE_SHADOWS;
	const words: number[] = [];
	const push = (op: number, operands: number[]) =>
		words.push(op | ((operands.length + 1) << 8), ...operands);
	for (let k = 0; k < drawn + hidden; k++) {
		const template = G.TEMPLATE_CUSTOM_FIRST + k;
		const glsl = { main: { vertex: stage('vertex'), fragment: stage(`hard ${k};`) } };
		const shader: ShaderVariants = { table: { permutation, wgsl: null, glsl } };
		backend.defineTemplate(template, { shader, pipeline: 'main', objects: true });
		push(G.OP_CREATE_RENDER_PIPELINE, [
			...[k + 1, template, permutation, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE],
			...[1, 0, G.VERTEX_ALL, 0, 0],
		]);
	}
	const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
	push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
	const created = words.length;
	push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
	// The hidden ones came first, so the order of the pipelines alone does not put the drawn ahead.
	for (let k = hidden; k < drawn + hidden; k++) {
		push(G.OP_SET_PIPELINE, [k + 1]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
	}
	push(G.OP_END_RENDER_PASS, []);
	const list = new Uint32Array(words);
	let start = 0;
	let last = drawn + hidden;
	const frame = () => {
		compiled.length = 0;
		backend.resetCounts();
		backend.compileStep();
		const from = backend.prepare(list, start, list.length);
		const building = backend.building;
		const holding = backend.holding;
		if (!(building && holding && backend.waitForPrograms))
			backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
		start = created;
		const { drawCalls, skippedDraws } = backend.counts;
		// The frame loop reads the state again after the replay, and the frames come fast.
		const after = backend.building;
		now += 16;
		return { compiled: [...compiled], building: after, holding, drawCalls, skippedDraws };
	};
	for (let k = 0; (frame().building || backend.waitForPrograms) && k < 100; k++)
		if (!backend.building) backend.waitForPrograms = false;
	return {
		backend,
		frame,
		/** Has the first link of the program with this fragment shader fail as Safari's Metal does. */
		fault: (fragment: string) => {
			refused = fragment;
		},
		advance: (ms: number) => {
			now += ms;
		},
		arrive: () => {
			join.ready = true;
		},
		/** Creates one more surface's pipeline in play, as a list does, with `shows` in its draws too. */
		add: (fragment: string, shows: boolean) => {
			const id = ++last;
			const template = G.TEMPLATE_CUSTOM_FIRST + id;
			const glsl = { main: { vertex: stage('vertex'), fragment: stage(fragment) } };
			const shader: ShaderVariants = { table: { permutation, wgsl: null, glsl } };
			backend.defineTemplate(template, { shader, pipeline: 'main', objects: true });
			const added = [
				G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
				...[id, template, permutation, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE],
				...[1, 0, G.VERTEX_ALL, 0, 0],
				...(shows ? [G.OP_SET_PIPELINE | (2 << 8), id] : []),
			];
			backend.prepare(Uint32Array.from(added), 0, added.length);
		},
		end: () => clock.mockRestore(),
	};
}

describe('WebGL2Backend', () => {
	it('takes flat values from the first vertex where the device lets it choose', async () => {
		// ANGLE on Metal rewrites the whole bound index buffer before each draw with a flat value
		// under GLSL's last-vertex rule, which took a 52.6 MB tree index list to over 100 GB.
		const conventions: number[] = [];
		const provoking = {
			FIRST_VERTEX_CONVENTION_WEBGL: 0x8e4d,
			provokingVertexWEBGL: (convention: number) => conventions.push(convention),
		};
		const { gl } = fakeContext(false, (name, args) =>
			name === 'getExtension' && args[0] === 'WEBGL_provoking_vertex' ? provoking : undefined,
		);
		const canvas = { width: 1, height: 1 } as OffscreenCanvas;
		new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		expect(conventions).toEqual([0x8e4d]);
		// A device without the extension keeps GL's own rule, and the backend still starts.
		const { gl: plain, log } = fakeContext();
		new WebGL2Backend(plain, canvas, await loadGlslShaders(0), true, 'reversed');
		expect(log).toContainEqual(['getExtension', 'WEBGL_provoking_vertex']);
	});

	it('starts to link the mip level and layer copy programs when it starts, without waiting for them', async () => {
		const { gl, calls } = fakeContext();
		const canvas = { width: 1, height: 1 } as OffscreenCanvas;
		new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		// The mip and layer copy programs, and the cookie copy's own.
		expect(calls.filter((name) => name === 'linkProgram')).toHaveLength(3);
		expect(calls).not.toContain('getProgramParameter');
	});

	it('keeps a framebuffer with depth and one without for a target that passes draw into both ways', async () => {
		const { gl, calls } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		push(G.OP_CREATE_TEXTURE, [2, 4, 4, 1, G.FORMAT_DEPTH24_PLUS, usage, 1, 1, G.VIEW_2D]);
		// Three frames, each with a scene pass into the color with the depth, then an effect's pass
		// into the same color without it, as the render graph shares the target between them.
		for (let frame = 0; frame < 3; frame++) {
			for (const depth of [2, G.NO_TARGET]) {
				push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, depth, 0, 0, 0, 0, 0, 0]);
				push(G.OP_END_RENDER_PASS, []);
			}
		}
		const list = new Uint32Array(words);
		backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
		expect(calls.filter((name) => name === 'createFramebuffer')).toHaveLength(2);
		expect(calls.filter((name) => name === 'checkFramebufferStatus')).toHaveLength(2);
	});

	it('names the formats and the lost context when the device takes it away inside a framebuffer check', async () => {
		// A driver can answer a lost context's framebuffer check with FRAMEBUFFER_UNSUPPORTED,
		// before the loss flag is visible; the message must then say the context went, not that the
		// format is refused, or the renderer cannot take the frame as a loss and recover.
		const { gl } = fakeContext(false, (name) =>
			name === 'checkFramebufferStatus' ? 0x8cdd : name === 'isContextLost' ? true : undefined,
		);
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		push(G.OP_CREATE_TEXTURE, [2, 4, 4, 1, G.FORMAT_DEPTH32_FLOAT, usage, 1, 1, G.VIEW_2D]);
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, 2, 0, 0, 0, 0, 0, 0]);
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		const replay = () =>
			backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
		expect(replay).toThrow(
			/WebGL2 lost its context inside a framebuffer check: color RGBA16F .*depth depth32f .*0x8cdd/,
		);
	});

	it('holds refused targets for one frame, then reports them even when two take turns', async () => {
		// A live context's refusal is asked again on the next frame before the engine ends: a
		// driver can report a loss this way one task before the loss flag is set. A cadence can
		// refuse one target on one frame and another on the next, so the retry counts frames rather
		// than comparing names.
		const { gl } = fakeContext(false, (name) =>
			name === 'checkFramebufferStatus' ? 0x8cdd : undefined,
		);
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		const list = (...commands: [number, ...number[]][]) => {
			const words: number[] = [];
			for (const [op, ...operands] of commands)
				words.push(op | ((operands.length + 1) << 8), ...operands);
			const drawn = new Uint32Array(words);
			return () =>
				backend.replay(drawn, new Float32Array(drawn.buffer), 0, drawn.length, new ArrayBuffer(64));
		};
		list(
			[G.OP_CREATE_TEXTURE, 1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D],
			[G.OP_CREATE_TEXTURE, 2, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D],
			[G.OP_CREATE_TEXTURE, 3, 4, 4, 1, G.FORMAT_DEPTH32_FLOAT, usage, 1, 1, G.VIEW_2D],
		)();
		const colourOnly = list(
			[G.OP_BEGIN_RENDER_PASS, 1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0],
			[G.OP_END_RENDER_PASS],
		);
		const withDepth = list(
			[G.OP_BEGIN_RENDER_PASS, 2, G.NO_TARGET, 3, 0, 0, 0, 0, 0, 0],
			[G.OP_END_RENDER_PASS],
		);
		expect(colourOnly).not.toThrow();
		// The second frame refuses a different target, and both are named.
		let thrown: unknown;
		try {
			withDepth();
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(WebGL2TargetRefused);
		expect((thrown as Error).message).toMatch(
			/depth depth32f .*frame before refused WebGL2 cannot draw into color RGBA16F/,
		);
	});

	it('names no draw buffer on a pass that draws into depth alone', async () => {
		const { gl, log } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const replay = (...commands: [number, ...number[]][]) => {
			const words: number[] = [];
			for (const [op, ...operands] of commands)
				words.push(op | ((operands.length + 1) << 8), ...operands);
			const list = new Uint32Array(words);
			backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
		};
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		replay(
			[G.OP_CREATE_TEXTURE, 1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D],
			[G.OP_CREATE_TEXTURE, 2, 4, 4, 1, G.FORMAT_DEPTH24_PLUS, usage, 1, 1, G.VIEW_2D],
		);
		const pass = (color: number, depth: number) =>
			replay(
				[G.OP_BEGIN_RENDER_PASS, color, G.NO_TARGET, depth, 0, 0, 0, 0, 0, 0],
				[G.OP_END_RENDER_PASS],
			);
		// A depth-only pass attaches no color, so it names no draw buffer: Safari's WebGL2 path
		// charges for a color that a pass holds without writing it (D-269).
		log.length = 0;
		pass(G.NO_TARGET, 2);
		expect(log.filter(([name]) => name === 'drawBuffers')).toEqual([['drawBuffers', [0]]]);
		// A pass into color alone keeps the framebuffer's own draw buffer, the first attachment.
		log.length = 0;
		pass(1, G.NO_TARGET);
		expect(log.filter(([name]) => name === 'drawBuffers')).toEqual([]);
	});

	it('invalidates exactly the attachments that a pass has and does not store', async () => {
		const { gl, invalidates } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const replay = (...commands: [number, ...number[]][]) => {
			const words: number[] = [];
			for (const [op, ...operands] of commands)
				words.push(op | ((operands.length + 1) << 8), ...operands);
			const list = new Uint32Array(words);
			backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
			return invalidates.splice(0);
		};
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		replay(
			[G.OP_CREATE_TEXTURE, 1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D],
			[G.OP_CREATE_TEXTURE, 2, 4, 4, 1, G.FORMAT_DEPTH24_PLUS, usage, 1, 1, G.VIEW_2D],
		);
		// The flags sit after the clear values, and a pass without a second color target ends there.
		const pass = (color: number, depth: number, flags: number) =>
			replay(
				[G.OP_BEGIN_RENDER_PASS, color, G.NO_TARGET, depth, 0, 0, 0, 0, 0, flags],
				[G.OP_END_RENDER_PASS],
			);
		// GL's own numbers, which the backend's lists hold whatever the context's constants are.
		const COLOR = 0x8ce0;
		const DEPTH = 0x8d00;
		const none = G.NO_TARGET;
		// A pass that stores everything it has discards nothing.
		expect(pass(1, none, G.PASS_STORE_COLOR)).toEqual([]);
		expect(pass(none, 2, G.PASS_STORE_DEPTH)).toEqual([]);
		expect(pass(1, 2, G.PASS_STORE_COLOR | G.PASS_STORE_DEPTH)).toEqual([]);
		// Each pass discards what it has and does not store, and never names what it lacks: a
		// fullscreen step names no depth, and a depth-only pass no color.
		expect(pass(1, none, 0)).toEqual([[COLOR]]);
		expect(pass(none, 2, 0)).toEqual([[DEPTH]]);
		expect(pass(1, 2, G.PASS_STORE_COLOR)).toEqual([[DEPTH]]);
		expect(pass(1, 2, G.PASS_STORE_DEPTH)).toEqual([[COLOR]]);
		expect(pass(1, 2, 0)).toEqual([[COLOR, DEPTH]]);
	});

	it("makes the levels of a linear render target of one layer with GL's own generateMipmap", async () => {
		const { gl, calls } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		const replay = () => {
			const list = new Uint32Array(words.splice(0));
			backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
		};
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		const array = G.VIEW_2D_ARRAY;
		push(G.OP_CREATE_TEXTURE, [1, 64, 64, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 7, array]);
		push(G.OP_GENERATE_MIPMAPS, [1, 0]);
		replay();
		expect(calls.filter((name) => name === 'generateMipmap')).toHaveLength(1);
		expect(calls).not.toContain('drawArrays');
		// An sRGB target, an array of several layers and a texture of uploaded images draw each level.
		const srgb = G.FORMAT_RGBA8_UNORM_SRGB;
		const uploaded = usage | G.TEXTURE_USAGE_COPY_DST;
		push(G.OP_CREATE_TEXTURE, [2, 64, 64, 1, srgb, usage, 1, 7, array]);
		push(G.OP_CREATE_TEXTURE, [3, 64, 64, 4, G.FORMAT_RGBA16_FLOAT, usage, 1, 7, array]);
		push(G.OP_CREATE_TEXTURE, [4, 64, 64, 1, G.FORMAT_RGBA8_UNORM, uploaded, 1, 7, array]);
		for (const id of [2, 3, 4]) push(G.OP_GENERATE_MIPMAPS, [id, 0]);
		replay();
		expect(calls.filter((name) => name === 'generateMipmap')).toHaveLength(1);
		expect(calls.filter((name) => name === 'drawArrays')).toHaveLength(3 * 6);
	});

	it('creates and uploads a load-only frame, and runs none of its draws', async () => {
		const { gl, calls } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST, { shader, pipeline: 'main' });
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		push(G.OP_CREATE_BUFFER, [1, 8192, G.BUFFER_USAGE_VERTEX | G.BUFFER_USAGE_COPY_DST]);
		push(G.OP_WRITE_BUFFER, [1, 0, 0, 16]);
		// WebGL2 would read this write of no bytes as one of all the memory from its source on.
		push(G.OP_WRITE_BUFFER, [1, 8000, 32, 0]);
		push(G.OP_CREATE_TEXTURE, [
			2,
			4,
			4,
			1,
			G.FORMAT_RGBA8_UNORM,
			G.TEXTURE_USAGE_RENDER_ATTACHMENT,
			1,
			1,
			G.VIEW_2D,
		]);
		push(G.OP_CREATE_RENDER_PIPELINE, [
			3,
			G.TEMPLATE_CUSTOM_FIRST,
			0,
			G.FORMAT_RGBA8_UNORM,
			G.FORMAT_NONE,
			1,
			G.STATE_CULL_NONE,
			0,
			0,
			0,
		]);
		push(G.OP_BEGIN_RENDER_PASS, [2, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		push(G.OP_SET_PIPELINE, [3]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		const replay = (draws: boolean) =>
			backend.replay(
				list,
				new Float32Array(list.buffer),
				0,
				list.length,
				new ArrayBuffer(64),
				draws,
			);
		// The frame's resources reach the GPU while its draw runs none.
		backend.resetCounts();
		replay(false);
		expect(backend.counts.objects).toBeGreaterThan(0);
		expect(backend.counts.uploadBytes).toBe(16);
		expect(backend.counts.drawCalls).toBe(0);
		expect(calls).not.toContain('drawArraysInstanced');
		expect(calls.filter((call) => call === 'bufferSubData')).toHaveLength(1);
		// The same list draws normally.
		backend.resetCounts();
		replay(true);
		expect(backend.counts.drawCalls).toBe(1);
		expect(calls).toContain('drawArraysInstanced');
	});

	it('skips a probe filter on a load-only frame', async () => {
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		// The filter names textures and a generator that do not exist, so running it throws.
		const words = new Uint32Array([
			G.OP_PROBE_FILTER | ((10 + 1) << 8),
			90,
			91,
			0,
			92,
			93,
			94,
			95,
			96,
			97,
			98,
		]);
		const replay = (draws: boolean) =>
			backend.replay(
				words,
				new Float32Array(words.buffer),
				0,
				words.length,
				new ArrayBuffer(64),
				draws,
			);
		expect(() => replay(false)).not.toThrow();
		expect(() => replay(true)).toThrow();
	});

	it('keeps a running total of the GPU memory that its buffers, textures and renderbuffers take', async () => {
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		const replay = () => {
			const list = new Uint32Array(words.splice(0));
			backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
		};
		const sampled = G.TEXTURE_USAGE_TEXTURE_BINDING | G.TEXTURE_USAGE_COPY_DST;
		const target = G.TEXTURE_USAGE_RENDER_ATTACHMENT;
		push(G.OP_CREATE_BUFFER, [1, 1000, G.BUFFER_USAGE_VERTEX]);
		push(G.OP_CREATE_BUFFER, [2, 256, G.BUFFER_USAGE_UNIFORM]);
		// A cube of 16 x 16 faces with its levels of 8 x 8 and 4 x 4.
		push(G.OP_CREATE_TEXTURE, [3, 16, 16, 6, G.FORMAT_RGBA16_FLOAT, sampled, 1, 3, G.VIEW_CUBE]);
		// A multisampled color target, which lives in a renderbuffer of 4 samples.
		push(G.OP_CREATE_TEXTURE, [4, 32, 32, 1, G.FORMAT_RGBA8_UNORM, target, 4, 1, G.VIEW_2D]);
		// A multisampled depth target that shaders read, with its copy of one sample.
		push(G.OP_CREATE_TEXTURE, [
			5,
			32,
			32,
			1,
			G.FORMAT_DEPTH24_PLUS,
			target | G.TEXTURE_USAGE_TEXTURE_BINDING,
			4,
			1,
			G.VIEW_2D,
		]);
		push(G.OP_CREATE_TEXTURE_VIEW, [6, 3, 1, 2]);
		replay();
		const cube = 6 * (16 * 16 + 8 * 8 + 4 * 4) * 8;
		const color = 32 * 32 * 4 * 4;
		const depth = 32 * 32 * 4 * 4 + 32 * 32 * 4;
		expect([...backend.gpuMemory.bytes]).toEqual([cube + color + depth, 1256]);
		push(G.OP_CREATE_BUFFER, [1, 3000, G.BUFFER_USAGE_VERTEX]);
		push(G.OP_DESTROY_BUFFER, [2]);
		push(G.OP_DESTROY_TEXTURE, [5]);
		push(G.OP_DESTROY_TEXTURE, [6]);
		replay();
		expect([...backend.gpuMemory.bytes]).toEqual([cube + color, 3000]);
		backend.destroy();
		expect([...backend.gpuMemory.bytes]).toEqual([0, 0]);
	});

	it('releases targets without walking the sparse table of textures, and frees what they join', async () => {
		const { gl, log } = fakeContext(true);
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const inside = backend as unknown as {
			textures: unknown[];
			textureOf(id: number): unknown;
			colorFramebuffer(color: unknown, depth: unknown): object;
		};
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		const replay = () => {
			const list = new Uint32Array(words.splice(0));
			backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
		};
		const target = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		// The ids of the render graph's targets lie far along the table, as they do in a scene.
		const FIRST = 1_000_000;
		const color = (id: number) => [id, 32, 32, 1, G.FORMAT_RGBA8_UNORM, target, 1, 1, G.VIEW_2D];
		push(G.OP_CREATE_TEXTURE, color(FIRST));
		push(G.OP_CREATE_TEXTURE, [
			FIRST + 1,
			32,
			32,
			1,
			G.FORMAT_DEPTH24_PLUS,
			target,
			1,
			1,
			G.VIEW_2D,
		]);
		replay();
		const table = inside.textures as (object | undefined)[];
		const joined = inside.colorFramebuffer(table[FIRST], table[FIRST + 1]);

		let reads = 0;
		inside.textures = new Proxy(table, {
			get(all, name, receiver) {
				reads++;
				return Reflect.get(all, name, receiver);
			},
		});
		push(G.OP_DESTROY_TEXTURE, [FIRST + 1]);
		replay();
		// A walk of the table would read each of its million places.
		expect(reads).toBeLessThan(100);
		// The framebuffer that held the depth target goes with it, so no pass draws into a freed target.
		expect(log.some(([name, value]) => name === 'deleteFramebuffer' && value === joined)).toBe(
			true,
		);
		backend.destroy();
	});

	it('reads a uniform buffer range that a shader takes as a texture from a copy, made again after each write', async () => {
		const { gl, calls } = fakeContext(true);
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = (
			textures: { name: string; group: number; binding: number; sampler: null }[],
		) => ({
			source: '',
			uniformBlocks: [],
			textures,
		});
		// A shader that reads group 1's binding 0 as a texture, as the multi-draw builds read their records.
		const shader: ShaderVariants = {
			table: {
				permutation: 0,
				wgsl: null,
				glsl: {
					main: {
						vertex: stage([{ name: 'records', group: 1, binding: 0, sampler: null }]),
						fragment: stage([]),
					},
				},
			},
		};
		backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST, { shader, pipeline: 'main' });
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		const uploads = () => calls.filter((name) => name === 'texSubImage2D').length;
		const before = uploads();
		const copies = () => uploads() - before;
		const replay = () => {
			const list = new Uint32Array(words.splice(0));
			backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(8192));
		};
		const target = G.TEXTURE_USAGE_RENDER_ATTACHMENT;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA8_UNORM, target, 1, 1, G.VIEW_2D]);
		push(G.OP_CREATE_BUFFER, [2, 8192, G.BUFFER_USAGE_UNIFORM | G.BUFFER_USAGE_COPY_DST]);
		push(G.OP_CREATE_BIND_GROUP, [3, G.LAYOUT_DRAWS, 1, 0, G.RESOURCE_BUFFER, 2, 0, 4096]);
		push(G.OP_CREATE_RENDER_PIPELINE, [
			4,
			G.TEMPLATE_CUSTOM_FIRST,
			0,
			G.FORMAT_RGBA8_UNORM,
			G.FORMAT_NONE,
			1,
			G.STATE_CULL_NONE,
			0,
			0,
			0,
		]);
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		push(G.OP_SET_PIPELINE, [4]);
		const draw = (offset: number) => {
			push(G.OP_SET_BIND_GROUP, [1, 3, 1, offset]);
			push(G.OP_DRAW, [3, 1, 0, 0]);
		};
		draw(0);
		draw(0);
		draw(4096);
		draw(0);
		replay();
		// One copy of each range, which later draws of the range reuse.
		expect(copies()).toBe(2);
		push(G.OP_WRITE_BUFFER, [2, 0, 0, 16]);
		draw(0);
		draw(0);
		replay();
		expect(copies()).toBe(3);
		// A new range takes the texture of the range that no draw read since the write.
		draw(2048);
		push(G.OP_END_RENDER_PASS, []);
		replay();
		expect(copies()).toBe(4);
		// Each copy is one texel of four 32-bit words per 16 bytes.
		expect([...backend.gpuMemory.bytes]).toEqual([4 * 4 * 4 + 2 * 4096, 8192]);
		backend.destroy();
		expect([...backend.gpuMemory.bytes]).toEqual([0, 0]);
	});

	it("compiles a stored list's programs ahead, and waits for one only once a pipeline takes it", async () => {
		let linked = false;
		const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
		const { gl, calls } = fakeContext(false, (name, args) => {
			if (name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile') return parallel;
			if (name === 'getProgramParameter' && args[1] === parallel.COMPLETION_STATUS_KHR)
				return linked;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST, { shader, pipeline: 'main' });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		const before = links();
		const operands = [
			G.TEMPLATE_CUSTOM_FIRST,
			0,
			G.FORMAT_RGBA8_UNORM,
			G.FORMAT_NONE,
			1,
			G.STATE_CULL_NONE,
			0,
			0,
			0,
		];
		backend.buildEarly(earlyList(G.OP_CREATE_RENDER_PIPELINE, ...operands));
		expect(links()).toBe(before + 1);
		// No frame waits for a program that no pipeline has taken.
		expect(backend.building).toBe(false);
		const words = Uint32Array.of(G.OP_CREATE_RENDER_PIPELINE | (11 << 8), 4, ...operands);
		backend.prepare(words, 0, words.length);
		expect(links()).toBe(before + 1);
		expect(backend.building).toBe(true);
		linked = true;
		expect(backend.building).toBe(false);
		expect(backend.takeListing()?.list).toEqual(
			earlyList(G.OP_CREATE_RENDER_PIPELINE, ...operands),
		);
	});

	it('matches a stored list by content key when custom materials load in the other order', async () => {
		const operands = (permutation: number) => [
			permutation,
			G.FORMAT_RGBA8_UNORM,
			G.FORMAT_NONE,
			1,
			G.STATE_CULL_NONE,
			0,
			0,
			0,
		];
		const keyedList: PipelineList = {
			commands: [
				{
					op: G.OP_CREATE_RENDER_PIPELINE,
					template: { key: 'a', place: 0 },
					operands: operands(2),
				},
				{
					op: G.OP_CREATE_RENDER_PIPELINE,
					template: { key: 'b', place: 0 },
					operands: operands(4),
				},
			],
		};
		const first = G.TEMPLATE_CUSTOM_FIRST;
		const next = first + 1;
		const numericList: PipelineList = {
			commands: [
				{ op: G.OP_CREATE_RENDER_PIPELINE, template: first, operands: operands(2) },
				{ op: G.OP_CREATE_RENDER_PIPELINE, template: next, operands: operands(4) },
			],
		};
		const start = async (order: readonly (readonly [string, number, number])[]) => {
			const { gl, calls } = fakeContext();
			const images = new ImageTable();
			const backend = new WebGL2Backend(
				gl,
				{ width: 4, height: 4 } as OffscreenCanvas,
				await loadGlslShaders(0),
				true,
				'reversed',
				images,
			);
			for (const [name, template] of order) {
				// A material's shader holds every permutation that the device can draw it with.
				const shader: ShaderVariants = {
					two: {
						permutation: 2,
						wgsl: null,
						glsl: { main: { vertex: stage(`${name} 2`), fragment: stage(`${name} 2`) } },
					},
					four: {
						permutation: 4,
						wgsl: null,
						glsl: { main: { vertex: stage(`${name} 4`), fragment: stage(`${name} 4`) } },
					},
				};
				backend.defineTemplate(template, { shader, pipeline: 'main' });
				images.setShader(template, {
					variants: shader,
					locations: [],
					textures: 0,
					key: name,
					place: 0,
				});
			}
			const base = calls.filter((name) => name === 'linkProgram').length;
			return {
				backend,
				links: () => calls.filter((name) => name === 'linkProgram').length - base,
			};
		};
		// The first start gave a the first custom template and b the next. The second loads b first.
		const swapped = [
			['b', first, 4],
			['a', next, 2],
		] as const;
		const words = Uint32Array.of(
			G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
			1,
			first,
			...operands(4),
			G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
			2,
			next,
			...operands(2),
		);
		const keyed = await start(swapped);
		keyed.backend.buildEarly(keyedList);
		expect(keyed.links()).toBe(2);
		keyed.backend.prepare(words, 0, words.length);
		// Both commands take the builds that the keyed list started for them.
		expect(keyed.links()).toBe(2);
		expect(keyed.backend.takeListing()?.list?.commands.map((command) => command.template)).toEqual([
			{ key: 'b', place: 0 },
			{ key: 'a', place: 0 },
		]);
		keyed.backend.destroy();
		// The first order's template numbers name other shaders in the swapped start, so both build again.
		const numbered = await start(swapped);
		numbered.backend.buildEarly(numericList);
		expect(numbered.links()).toBe(2);
		numbered.backend.prepare(words, 0, words.length);
		expect(numbered.links()).toBe(4);
		numbered.backend.destroy();
	});

	it('builds nothing ahead where builds ahead stalled the page', async () => {
		const { gl, calls } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const control = createControlBuffer(false);
		const { slots } = controlViews(control);
		backend.watchStall(slots);
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST, { shader, pipeline: 'main' });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		const before = links();
		Atomics.store(slots, Slot.BuildsAheadStall, 1);
		backend.buildEarly(
			earlyList(
				G.OP_CREATE_RENDER_PIPELINE,
				...[
					G.TEMPLATE_CUSTOM_FIRST,
					0,
					G.FORMAT_RGBA8_UNORM,
					G.FORMAT_NONE,
					1,
					G.STATE_CULL_NONE,
					0,
					0,
					0,
				],
			),
		);
		expect(links()).toBe(before);
		backend.destroy();
	});

	it('draws each pipeline with its own build, whether its meshes have colors or not', async () => {
		const { gl, log } = fakeContext(false, (name) => (name === 'getParameter' ? 16 : undefined));
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const color = G.PERMUTATION_VERTEX_COLOR;
		const rows = G.PERMUTATION_ROW_VALUES;
		const build = (permutation: number) => {
			const stage = { source: `build ${permutation}`, uniformBlocks: [], textures: [] };
			return { permutation, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } };
		};
		const shader: ShaderVariants = {
			plain: build(0),
			colored: build(color),
			rows: build(rows),
			both: build(color | rows),
		};
		backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST, {
			shader,
			pipeline: 'main',
			meshPrepass: true,
			objects: true,
		});
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		const pipelines: [permutation: number, format: number][] = [
			[0, 0],
			[color | rows, G.VERTEX_COLOR],
			[0, G.VERTEX_COLOR],
		];
		for (const [k, [permutation, format]] of pipelines.entries())
			push(G.OP_CREATE_RENDER_PIPELINE, [
				...[k + 1, G.TEMPLATE_CUSTOM_FIRST, permutation, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE],
				...[1, 0, format, 0, 0],
			]);
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		for (const id of [1, 2, 3]) push(G.OP_SET_PIPELINE, [id]);
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		const sources = () =>
			log.filter(([name]) => name === 'shaderSource').map(([, , source]) => source);
		const before = sources().length;
		backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
		// A pipeline without colors on a mesh without them draws with the build without colors, not
		// with the colored build, whose interpolated white need not be exact.
		expect(new Set(sources().slice(before))).toEqual(new Set([`build ${color | rows}`, 'build 0']));
		// No pipeline sets the value that the color location gives a mesh without a color array.
		expect(log.filter(([name]) => name === 'vertexAttrib4f')).toEqual([]);
	});

	it("drops the stored list's programs that no pipeline took and that wait at the first frame", async () => {
		const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
		const { gl, calls } = fakeContext(false, (name, args) =>
			name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile'
				? parallel
				: name === 'getProgramParameter' && args[1] === parallel.COMPLETION_STATUS_KHR
					? false
					: undefined,
		);
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const waiting = 3;
		const list = Array.from({ length: COMPILES_AT_ONCE + waiting }, (_, k) => {
			backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST + k, { shader, pipeline: 'main' });
			const target = [G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE, 1, G.STATE_CULL_NONE, 0, 0, 0];
			return [G.OP_CREATE_RENDER_PIPELINE, G.TEMPLATE_CUSTOM_FIRST + k, 0, ...target];
		});
		const count = (call: string) => calls.filter((name) => name === call).length;
		const [links, deletes] = [count('linkProgram'), count('deleteProgram')];
		backend.buildEarly(earlyList(...list.flat()));
		expect(count('linkProgram')).toBe(links + COMPILES_AT_ONCE);
		backend.takeListing();
		expect(count('deleteProgram')).toBe(deletes + waiting);
		backend.destroy();
	});

	it('gives a program that waits the soft shadow edges in place, and builds a started one again', async () => {
		const { backend, log, done, join, count } = await backendWithWaitingPrograms();
		join.ready = true;
		// While the first frame holds the builds, the soft edges start none.
		backend.holdBuilds = true;
		const before = log.filter(([call]) => call === 'createProgram').length;
		// The early programs that wait in the queue build, and no frame waits for them.
		expect(backend.building).toBe(true);
		expect(backend.holding).toBe(false);
		expect(log.filter(([call]) => call === 'createProgram').length).toBe(before);
		backend.holdBuilds = false;
		done.now = true;
		for (let frame = 0; backend.building && frame < 10; frame++);
		expect(backend.building).toBe(false);
		const compiled = log
			.filter(([call, , text]) => call === 'shaderSource' && text !== 'vertex')
			.map(([, , text]) => String(text));
		const each = (from: number, to: number, kind: string) =>
			Array.from({ length: to - from }, (_, k) => `${kind} ${from + k};`);
		expect(compiled.sort()).toEqual(
			[...each(0, COMPILES_AT_ONCE, 'hard'), ...each(0, count, 'soft')].sort(),
		);
		backend.destroy();
	});

	it('makes programs again for late soft edges one a frame without background compiles, the drawn ones first, while the old ones draw', async () => {
		const [drawn, hidden] = [8, 4];
		const { backend, frame, arrive, end } = await steppedSurfaces(drawn, hidden);
		try {
			expect(frame()).toMatchObject({ compiled: [], building: false, drawCalls: drawn });
			expect([backend.replaced, backend.replacing]).toEqual([0, false]);
			arrive();
			const order: string[] = [];
			for (let k = 0; k < 40; k++) {
				const { compiled, holding, drawCalls, skippedDraws, building } = frame();
				expect(compiled.length).toBeLessThanOrEqual(1);
				expect(holding).toBe(false);
				expect([drawCalls, skippedDraws]).toEqual([drawn, 0]);
				order.push(...compiled);
				// A capture waits while a program that the frames draw with has a new version to come.
				expect(backend.replacing).toBe(backend.replaced < drawn);
				if (!building) break;
			}
			const soft = (from: number, to: number) =>
				Array.from({ length: to - from }, (_, k) => `soft ${from + k};`);
			expect(order.slice(0, drawn).sort()).toEqual(soft(hidden, hidden + drawn).sort());
			expect(order.slice(drawn).sort()).toEqual(soft(0, hidden).sort());
			expect(backend.replaced).toBe(drawn + hidden);
			expect(backend.building).toBe(false);
			expect(backend.pendingBuilds).toBe(0);
			// Every pipeline draws with its new program.
			const { programs } = backend as unknown as { programs: Map<string, Program> };
			const texts = [...programs.values()].map((p) => p.source.fragment.source);
			expect(texts.filter((text) => text.startsWith('hard'))).toEqual([]);
		} finally {
			end();
		}
	});

	it('makes a program that took one part take the next from its first text, not from the joined one', async () => {
		const { backend, frame, arrive, end } = await steppedSurfaces(2, 0);
		const drawn = () => {
			for (let k = 0; frame().building && k < 40; k++);
			const { programs } = backend as unknown as { programs: Map<string, Program> };
			// The copies of layers and mip levels have programs too, whose texts name a version.
			const texts = [...programs.values()].map((p) => p.source.fragment.source);
			return texts.filter((text) => !text.includes('#version')).sort();
		};
		try {
			arrive();
			expect(drawn()).toEqual(['soft 0;', 'soft 1;']);
			const given: string[] = [];
			const { late } = backend as unknown as { late: { arrived(): boolean; glsl: unknown } };
			let news = true;
			late.arrived = () => {
				const said = news;
				news = false;
				return said;
			};
			const made = new WeakMap<GlslProgram, GlslProgram>();
			late.glsl = (program: GlslProgram) => {
				const { source } = program.fragment;
				if (source.includes('#version')) return program;
				given.push(source);
				const wet = made.get(program) ?? { ...program, fragment: stage(`wet ${source}`) };
				made.set(program, wet);
				return wet;
			};
			expect(drawn()).toEqual(['wet hard 0;', 'wet hard 1;']);
			expect(new Set(given)).toEqual(new Set(['hard 0;', 'hard 1;']));
		} finally {
			end();
		}
	});

	it('compiles a program that a frame lacks before the soft edges of those that it has', async () => {
		const { frame, arrive, add, end } = await steppedSurfaces(3, 1);
		try {
			arrive();
			expect(frame().compiled).toEqual([]);
			add('new;', true);
			expect(frame().compiled).toEqual(['new;']);
			expect(frame().compiled[0]).toStartWith('soft');
		} finally {
			end();
		}
	});

	it('starts the soft edges of the drawn programs together while the frames wait for builds, and leaves the hidden ones to the steps', async () => {
		const [drawn, hidden] = [5, 3];
		const { backend, frame, arrive, end } = await steppedSurfaces(drawn, hidden);
		try {
			// A hold, as a change of preset makes, has the frames wait again.
			backend.waitForPrograms = true;
			arrive();
			const held: string[] = [];
			let last = frame();
			for (let k = 0; last.holding && k < 20; k++) {
				held.push(...last.compiled);
				last = frame();
			}
			// The hidden ones have the first numbers.
			const numbers = held
				.concat(last.compiled)
				.map((text) => Number(text.slice('soft '.length, -1)));
			expect(numbers.sort()).toEqual(Array.from({ length: drawn }, (_, k) => hidden + k));
			expect(last.drawCalls).toBe(drawn);
			backend.waitForPrograms = false;
			for (let k = 0; backend.building && k < 20; k++)
				expect(frame().compiled.length).toBeLessThanOrEqual(1);
			expect(backend.pendingBuilds).toBe(0);
		} finally {
			end();
		}
	});

	it('takes one soft edge a frame once a frame of the start has drawn, while hidden programs still wait', async () => {
		const [drawn, hidden] = [5, 6];
		const { backend, frame, arrive, add, end } = await steppedSurfaces(drawn, 0);
		try {
			// The start's wait goes on, as programs of hidden objects still wait in the queue.
			backend.waitForPrograms = true;
			backend.waitForReplacements = false;
			for (let k = 0; k < hidden; k++) add(`hidden ${k};`, false);
			arrive();
			for (let k = 0; k < 60; k++) {
				const { compiled, holding, drawCalls, skippedDraws, building } = frame();
				expect(compiled.length).toBeLessThanOrEqual(1);
				expect(holding).toBe(false);
				expect([drawCalls, skippedDraws]).toEqual([drawn, 0]);
				if (!building) break;
			}
			expect(backend.pendingBuilds).toBe(0);
			expect(backend.replaced).toBeGreaterThanOrEqual(drawn);
		} finally {
			end();
		}
	});

	it("gives the second link after Safari's Metal fault a step of its own", async () => {
		const { frame, arrive, end, fault } = await steppedSurfaces(2, 0);
		try {
			arrive();
			fault('soft 0;');
			const order: string[] = [];
			for (let k = 0; k < 20; k++) {
				const { compiled, drawCalls, building } = frame();
				expect(compiled.length).toBeLessThanOrEqual(1);
				expect(drawCalls).toBe(2);
				order.push(...compiled);
				if (!building) break;
			}
			expect(order).toHaveLength(3);
			expect(order.filter((text) => text.startsWith('soft 0;'))).toEqual([
				'soft 0;',
				`soft 0;${RELINK_TAIL}`,
			]);
		} finally {
			end();
		}
	});

	it('tells the sketch thread that pipelines build until the last program of a hidden object has compiled', async () => {
		// `engine.settled` waits while this is so, so a loading screen that awaits it waits for the
		// programs of objects that nobody sees yet, one a frame.
		const hidden = 5;
		const { backend, frame, add, end } = await steppedSurfaces(2, 0);
		try {
			const control = createControlBuffer(false);
			const { slots } = controlViews(control);
			const memory = { buffer: new ArrayBuffer(64) } as WebAssembly.Memory;
			const replay = new FrameReplay(backend, memory, control);
			for (let k = 0; k < hidden; k++) add(`hidden ${k};`, false);
			const pending: number[] = [];
			for (let k = 0; k < 20; k++) {
				expect(frame()).toMatchObject({ holding: false, drawCalls: 2, skippedDraws: 0 });
				replay.publishBuilds(0);
				if (Atomics.load(slots, Slot.PipelinesBuilding) === 0) break;
				pending.push(Atomics.load(slots, Slot.PipelinesPending));
			}
			expect(pending).toEqual([4, 3, 2, 1]);
		} finally {
			end();
		}
	});

	it('goes on with the replacements while no frame draws', async () => {
		const { backend, arrive, advance, end } = await steppedSurfaces(4, 2);
		try {
			arrive();
			for (let k = 0; backend.building && k < 40; k++) {
				advance(200);
				backend.compileStep();
			}
			expect(backend.building).toBe(false);
		} finally {
			end();
		}
	});

	it('keeps a program whose build for the soft shadow edges the loaded set lacks', async () => {
		const { backend, log, done, join, count, permutation } = await backendWithWaitingPrograms();
		done.now = true;
		while (backend.pendingBuilds > 0) expect(backend.building).toBeBoolean();
		const missing: number[] = [];
		receiveMissingVariants((_, word) => missing.push(word));
		const template = G.TEMPLATE_CUSTOM_FIRST;
		const templates = (backend as unknown as { templates: { shader: ShaderVariants }[] }).templates;
		(templates[template] as { shader: ShaderVariants }).shader = {};
		join.ready = true;
		log.length = 0;
		expect(() => backend.building).not.toThrow();
		expect(missing).toEqual([permutation]);
		expect(log.filter(([call]) => call === 'linkProgram')).toHaveLength(count - 1);
		receiveMissingVariants();
	});

	it('gives the soft shadow edges to the old shader when an edit fails, whichever comes first', async () => {
		for (const first of ['edit', 'soft'] as const) {
			const images = new ImageTable();
			const { backend, log, done, join } = await backendWithWaitingPrograms(images);
			done.now = true;
			while (backend.pendingBuilds > 0) expect(backend.building).toBeBoolean();
			const logged = spyOn(console, 'error').mockImplementation(() => {});
			// The edited shader has no build that the pipeline can take.
			const edit = () => {
				images.shaders.set(G.TEMPLATE_CUSTOM_FIRST, { variants: {}, locations: [], textures: 0 });
				images.setShader(G.TEMPLATE_CUSTOM_FIRST, { variants: {}, locations: [], textures: 0 });
			};
			const soft = () => {
				join.ready = true;
			};
			log.length = 0;
			(first === 'edit' ? edit : soft)();
			done.now = false;
			expect(() => backend.building).not.toThrow();
			(first === 'edit' ? soft : edit)();
			done.now = true;
			for (let frame = 0; frame < 20; frame++) expect(backend.building).toBeBoolean();
			expect(backend.pendingBuilds).toBe(0);
			const { programs } = backend as unknown as { programs: Map<string, Program> };
			const drawn = [...programs.values()].map((program) => program.source.fragment.source);
			expect(drawn.filter((source) => source.startsWith('hard'))).toEqual([]);
			expect(drawn).toContain('soft 0;');
			expect(logged.mock.calls).toHaveLength(1);
			expect(String(logged.mock.calls[0])).toContain('keep the old shader');
			logged.mockRestore();
		}
	});

	it('gives the soft shadow edges to the edited shader of a program that waits', async () => {
		const images = new ImageTable();
		const { backend, log, done, join, count, permutation } =
			await backendWithWaitingPrograms(images);
		const last = G.TEMPLATE_CUSTOM_FIRST + count - 1;
		const glsl = { main: { vertex: stage('vertex'), fragment: stage('hard edited;') } };
		const variants: ShaderVariants = { table: { permutation, wgsl: null, glsl } };
		const shader = (): CustomShader => ({ variants, locations: [], textures: 0 });
		images.shaders.set(last, shader());
		images.setShader(last, shader());
		expect(backend.building).toBe(true);
		join.ready = true;
		done.now = true;
		for (let frame = 0; backend.building && frame < 20; frame++);
		expect(backend.building).toBe(false);
		const compiled = log.filter(([call]) => call === 'shaderSource').map(([, , text]) => text);
		expect(compiled).toContain('soft edited;');
		expect(compiled).not.toContain('hard edited;');
		backend.destroy();
	});

	it('drops the edited shader that waits for a program once that program is deleted', async () => {
		const images = new ImageTable();
		const { backend, done, count, permutation } = await backendWithWaitingPrograms(images);
		const last = G.TEMPLATE_CUSTOM_FIRST + count - 1;
		const edit = (text: string) => {
			const glsl = { main: { vertex: stage('vertex'), fragment: stage(text) } };
			const variants: ShaderVariants = { table: { permutation, wgsl: null, glsl } };
			images.shaders.set(last, { variants, locations: [], textures: 0 });
			images.setShader(last, { variants, locations: [], textures: 0 });
			return backend.building;
		};
		expect(edit('first edit;')).toBe(true);
		// No pipeline took the program, so the first drawn frame deletes it.
		backend.takeListing();
		edit('second edit;');
		const target = [G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE, 1, G.STATE_CULL_NONE, 0, 0, 0];
		const words = [G.OP_CREATE_RENDER_PIPELINE | (11 << 8), 4, last, permutation, ...target];
		backend.prepare(Uint32Array.from(words), 0, words.length);
		done.now = true;
		for (let frame = 0; backend.building && frame < 20; frame++);
		expect(backend.building).toBe(false);
		const { programs } = backend as unknown as { programs: Map<string, Program> };
		const drawn = programs.get(`${last} ${permutation}`);
		expect(drawn?.source?.fragment.source).toBe('second edit;');
		backend.destroy();
	});

	/** A backend whose preloaded `module` adds its shaders, and how many programs of each compiled. */
	const preloading = async (background: boolean) => {
		const stage = (source: string) => ({ source, uniformBlocks: [], textures: [] });
		const builds = (name: string, count: number): ShaderVariants =>
			Object.fromEntries(
				Array.from({ length: count }, (_, permutation) => [
					`build${permutation}`,
					{
						permutation,
						wgsl: null,
						glsl: { main: { vertex: stage(name), fragment: stage(name) } },
					},
				]),
			);
		const module = {
			standard_maps: builds('maps', 8),
			unlit: builds('unlit', 2),
			shadow_cutout: builds('cutout', 4),
			sprite: builds('sprite', 2),
			line: builds('line', 1),
			background: builds('background', 2),
			sky: builds('sky', 1),
			sky_physical: builds('physical sky', 1),
			sky_tables: builds('sky table', 1),
			decal: builds('decal', 2),
			bloom: builds('pass', 3),
			particle: builds('plain particle', 1),
			particle_map: builds('mapped particle', 1),
		};
		const loaded = await loadGlslShaders(0);
		const { gl, log } = fakeContext(false, (name, args) =>
			background && name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile'
				? { COMPLETION_STATUS_KHR: 0x91b1 }
				: undefined,
		);
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const shaders = { ...loaded, ...module } as unknown as DeviceShaders;
		const backend = new WebGL2Backend(gl, canvas, shaders, true, 'reversed');
		backend.moreShaders = { shaders, ready: () => true } as unknown as DeviceShaderSet;
		log.length = 0;
		backend.precompile(['bump'], module as unknown as FirstUseShaders);
		// Each program compiles a vertex and a fragment shader.
		const compiled = () =>
			Object.fromEntries(
				Object.values(module)
					.map((shader) => shader.build0?.glsl?.main?.vertex.source as string)
					.map((name): [string, number] => [
						name,
						log.filter(([call, , text]) => call === 'shaderSource' && text === name).length / 2,
					])
					.filter(([, count]) => count > 0),
			);
		return { backend, compiled };
	};

	/** The list of a frame that creates a pipeline of `template`'s build `permutation`. */
	const creates = (template: number, permutation: number, id: number) => {
		const target = [G.FORMAT_CANVAS, G.FORMAT_NONE, 1, 0, 1, 0, 0];
		const words = [id, template, permutation, ...target];
		return new Uint32Array([G.OP_CREATE_RENDER_PIPELINE | ((words.length + 1) << 8), ...words]);
	};

	it('compiles for the first frame only the preloaded builds that its pipelines ask for, and particles with a map', async () => {
		const { backend, compiled } = await preloading(true);
		expect(compiled()).toEqual({ 'mapped particle': 1 });
		// The frame plan blooms with one of the three builds that the file brought.
		const list = creates(G.TEMPLATE_BLOOM, 1, 4);
		backend.prepare(list, 0, list.length);
		expect(compiled()).toEqual({ 'mapped particle': 1, pass: 1 });
		backend.destroy();
	});

	it('compiles preloaded sprites, lines, backgrounds and decals behind the first frame, so one that comes later draws at once', async () => {
		const { backend, compiled } = await preloading(true);
		// The renderer holds the builds back while the GPU still draws the first frame.
		backend.holdBuilds = true;
		backend.takeListing();
		void backend.building;
		expect(compiled()).toEqual({ 'mapped particle': 1 });
		backend.holdBuilds = false;
		void backend.building;
		const ready = {
			'mapped particle': 1,
			sprite: 2,
			line: 1,
			background: 2,
			sky: 1,
			'physical sky': 1,
			'sky table': 1,
			decal: 2,
		};
		expect(compiled()).toEqual(ready);
		const list = creates(G.TEMPLATE_LINE, 0, 5);
		backend.prepare(list, 0, list.length);
		expect(compiled()).toEqual(ready);
		backend.destroy();
	});

	it('compiles none of those ahead where a compile would hold a frame', async () => {
		const { backend, compiled } = await preloading(false);
		backend.takeListing();
		void backend.building;
		expect(compiled()).toEqual({ 'mapped particle': 1 });
		backend.destroy();
	});

	it('counts queued programs that compile one after another as compiling while each ends in time', async () => {
		const programs: object[] = [];
		const linked = new Set<object>();
		const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
		const { gl } = fakeContext(false, (name, args) => {
			if (name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile') return parallel;
			if (name === 'createProgram') {
				const program = {};
				programs.push(program);
				return program;
			}
			if (name === 'getProgramParameter' && args[1] === parallel.COMPLETION_STATUS_KHR)
				return linked.has(args[0] as object);
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const count = 12;
		for (let k = 0; k <= count; k++)
			backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST + k, { shader, pipeline: 'main' });
		// The queue starts long after the backend began, with no build before it.
		let now = performance.now() + 60_000;
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			// Twelve programs, more than the queue compiles at once, which the browser links one
			// after another, 1 s each, as Safari does.
			const list = Uint32Array.from(
				Array.from({ length: count }, (_, k) => [
					G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
					...[k + 1, G.TEMPLATE_CUSTOM_FIRST + k, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE],
					...[1, G.STATE_CULL_NONE, 0, 0, 0],
				]).flat(),
			);
			const first = programs.length;
			backend.prepare(list, 0, list.length);
			expect(programs.length - first).toBe(count);
			for (let k = 0; k < count; k++) {
				now += 1000;
				expect([backend.building, backend.buildsCompiling]).toEqual([true, count - k]);
				linked.add(programs[first + k] as object);
			}
			expect([backend.building, backend.buildsCompiling]).toEqual([false, 0]);
			// A program that starts after a quiet time waits afresh.
			now += 10_000;
			const late = Uint32Array.of(
				G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
				...[count + 1, G.TEMPLATE_CUSTOM_FIRST + count, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE],
				...[1, G.STATE_CULL_NONE, 0, 0, 0],
			);
			backend.prepare(late, 0, late.length);
			now += 1000;
			expect([backend.building, backend.buildsCompiling]).toEqual([true, 1]);
		} finally {
			clock.mockRestore();
		}
	});

	it('starts no early program for a list that builds ahead, so no frame of the scene waits for it', async () => {
		const programs: object[] = [];
		// No parallel compiles: the programs wait in the queue, and a list's own start them early.
		const { gl } = fakeContext(false, (name) => {
			if (name === 'createProgram') {
				const program = {};
				programs.push(program);
				return program;
			}
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		for (let k = 0; k < 2; k++)
			backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST + k, { shader, pipeline: 'main' });
		const create = (id: number, template: number) => [
			G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
			...[id, template, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE, 1, G.STATE_CULL_NONE, 0, 0, 0],
		];
		// Medium's frame creates one pipeline at its front, of the scene's shader, and one among its
		// draws.
		const list = Uint32Array.of(
			...create(5, G.TEMPLATE_CUSTOM_FIRST),
			G.OP_SET_PIPELINE | (2 << 8),
			5,
			...create(6, G.TEMPLATE_CUSTOM_FIRST + 1),
		);
		backend.waitForPrograms = true;
		const front = Uint32Array.of(...create(4, G.TEMPLATE_CUSTOM_FIRST));
		backend.prepare(front, 0, front.length);
		const one = programs.length;
		backend.prepare(list, 0, list.length, true, 1);
		// The front pipeline shares the scene's program, and the other's program starts only at its
		// command, so nothing that the list builds holds a frame of the scene.
		const scene = Uint32Array.of();
		expect({
			started: programs.length - one,
			waits: (backend.building, backend.waitsFor(scene, 0, 0)),
		}).toEqual({ started: 0, waits: false });
	});

	it("names each preset whose programs built ahead still link, a shared one's too, and counts none of the scene's own", async () => {
		const programs: object[] = [];
		const linked = new Set<unknown>();
		const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
		const { gl } = fakeContext(false, (name, args) => {
			if (name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile') return parallel;
			if (name === 'createProgram') {
				const program = {};
				programs.push(program);
				return program;
			}
			if (name === 'getProgramParameter' && args[1] === parallel.COMPLETION_STATUS_KHR)
				return linked.has(args[0]);
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		for (let k = 0; k < 5; k++)
			backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST + k, { shader, pipeline: 'main' });
		const create = (id: number, template: number) =>
			Uint32Array.of(
				G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
				...[id, template, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE, 1, G.STATE_CULL_NONE, 0, 0, 0],
			);
		// Each list's own programs, so that a test links one list's at a time.
		const prepared = (list: Uint32Array, ahead: boolean, preset = -1) => {
			const from = programs.length;
			backend.prepare(list, 0, list.length, ahead, preset);
			return programs.slice(from);
		};
		const [MEDIUM, HIGH, ULTRA] = [1, 2, 3];
		// Ultra's frame builds its own pipeline and one that it shares with Medium. Medium's frame,
		// later, builds its own and draws with the shared one. The scene builds its own content.
		const ultra = prepared(create(6, G.TEMPLATE_CUSTOM_FIRST + 1), true, ULTRA);
		const shared = prepared(create(9, G.TEMPLATE_CUSTOM_FIRST + 4), true, ULTRA);
		const medium = prepared(
			Uint32Array.of(...create(5, G.TEMPLATE_CUSTOM_FIRST), G.OP_SET_PIPELINE | (2 << 8), 9),
			true,
			MEDIUM,
		);
		prepared(create(7, G.TEMPLATE_CUSTOM_FIRST + 2), false);
		// Each read follows a read of `building`, which settles the compiles that ended.
		const waiting = () => (backend.building, backend.aheadWaiting());
		expect(waiting()).toBe((1 << MEDIUM) | (1 << ULTRA));
		// Medium waits for the shared pipeline still.
		for (const program of medium) linked.add(program);
		expect(waiting()).toBe((1 << MEDIUM) | (1 << ULTRA));
		// Medium's pipelines have built while Ultra's own still build.
		for (const program of shared) linked.add(program);
		expect(waiting()).toBe(1 << ULTRA);
		for (const program of ultra) linked.add(program);
		expect(waiting()).toBe(0);
		expect(backend.building).toBe(true);
		// A pipeline that builds ahead and is destroyed while it links keeps no preset waiting.
		prepared(create(8, G.TEMPLATE_CUSTOM_FIRST + 3), true, HIGH);
		expect(waiting()).toBe(1 << HIGH);
		const destroy = Uint32Array.of(G.OP_DESTROY_PIPELINE | (2 << 8), 8);
		backend.replay(
			destroy,
			new Float32Array(destroy.length),
			0,
			destroy.length,
			destroy.buffer,
			true,
		);
		expect(waiting()).toBe(0);
	});

	it('keeps a held list waiting for the programs of its scene, and for builds ahead only where it draws with them', async () => {
		const programs: object[] = [];
		const linked = new Set<unknown>();
		const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
		const { gl } = fakeContext(false, (name, args) => {
			if (name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile') return parallel;
			if (name === 'createProgram') {
				const program = {};
				programs.push(program);
				return program;
			}
			if (name === 'getProgramParameter' && args[1] === parallel.COMPLETION_STATUS_KHR)
				return linked.has(args[0]);
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST, { shader, pipeline: 'main' });
		backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST + 1, { shader, pipeline: 'main' });
		backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST + 2, { shader, pipeline: 'main' });
		const create = (id: number, template: number) =>
			Uint32Array.of(
				G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
				...[id, template, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE, 1, G.STATE_CULL_NONE, 0, 0, 0],
			);
		const waits = (id: number) =>
			backend.waitsFor(Uint32Array.of(G.OP_SET_PIPELINE | (2 << 8), id), 0, 2);
		// The preset that runs has linked the program of its pipeline.
		const running = create(4, G.TEMPLATE_CUSTOM_FIRST);
		backend.prepare(running, 0, running.length);
		for (const program of programs) linked.add(program);
		expect(backend.building).toBe(false);
		// A frame of another preset starts its pipeline's program ahead.
		const ahead = create(5, G.TEMPLATE_CUSTOM_FIRST + 1);
		backend.prepare(ahead, 0, ahead.length, true);
		expect(backend.building).toBe(true);
		expect([waits(4), waits(5)]).toEqual([false, true]);
		// The held frame creates a pipeline that only a later frame draws with, so every list waits
		// for its program until it links.
		const held = create(6, G.TEMPLATE_CUSTOM_FIRST + 2);
		backend.prepare(held, 0, held.length);
		const program = programs.at(-1);
		expect([waits(4), waits(6)]).toEqual([true, true]);
		linked.add(program as object);
		expect(backend.building).toBe(true);
		expect([waits(4), waits(5), waits(6)]).toEqual([false, true, false]);
		for (const program of programs) linked.add(program);
		expect(backend.building).toBe(false);
		expect(waits(5)).toBe(false);
		// A pipeline whose custom material's shader has not arrived waits too: one built ahead keeps
		// only a list that draws with it waiting, and one that the held frame created every list.
		const parkedAhead = create(7, G.TEMPLATE_CUSTOM_FIRST + 5);
		backend.prepare(parkedAhead, 0, parkedAhead.length, true);
		expect(backend.building).toBe(true);
		expect([waits(4), waits(7)]).toEqual([false, true]);
		const parked = create(8, G.TEMPLATE_CUSTOM_FIRST + 6);
		backend.prepare(parked, 0, parked.length);
		expect([waits(4), waits(8)]).toEqual([true, true]);
	});

	it('counts under each held frame a pipeline that another frame created and that is not built yet', async () => {
		const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
		const { gl } = fakeContext(false, (name, args) => {
			if (name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile') return parallel;
			if (name === 'getProgramParameter' && args[1] === parallel.COMPLETION_STATUS_KHR)
				return false;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST, { shader, pipeline: 'main' });
		const create = Uint32Array.of(
			G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
			...[7, G.TEMPLATE_CUSTOM_FIRST, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE],
			...[1, G.STATE_CULL_NONE, 0, 0, 0],
		);
		// The scene's own frame creates a pipeline whose program still compiles.
		backend.prepare(create, 0, create.length);
		expect(backend.building).toBe(true);
		// After a stall, a frame of another preset draws with it, so its switch waits for it too.
		backend.holdAhead = true;
		const sets = Uint32Array.of(G.OP_SET_PIPELINE | (2 << 8), 7);
		backend.prepare(sets, 0, sets.length, true);
		expect(backend.aheadUnbuilt).toBe(1);
	});

	it('compiles a held program once a list of the scene creates its pipeline again, before any list draws with it', async () => {
		const linked = new Set<object>();
		const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
		let programs = 0;
		const { gl } = fakeContext(false, (name, args) => {
			if (name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile') return parallel;
			if (name === 'getProgramParameter' && args[1] === parallel.COMPLETION_STATUS_KHR)
				return linked.has(args[0] as object);
			if (name === 'linkProgram') {
				programs++;
				linked.add(args[0] as object);
			}
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST, { shader, pipeline: 'main' });
		const create = Uint32Array.of(
			G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
			...[5, G.TEMPLATE_CUSTOM_FIRST, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE],
			...[1, G.STATE_CULL_NONE, 0, 0, 0],
		);
		const before = programs;
		backend.holdAhead = true;
		backend.prepare(create, 0, create.length, true);
		expect(backend.building).toBe(false);
		expect(programs).toBe(before);
		backend.prepare(create, 0, create.length);
		expect(backend.pendingBuilds).toBe(1);
		while (backend.building);
		expect(programs).toBe(before + 1);
		// It is there for a list that draws with it.
		const sets = Uint32Array.of(G.OP_SET_PIPELINE | (2 << 8), 5);
		backend.prepare(sets, 0, sets.length, true);
		expect(backend.aheadUnbuilt).toBe(0);
	});

	it('holds the programs ahead after a stall until a list that does not build ahead draws with them', async () => {
		const linked = new Set<object>();
		const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
		const { gl } = fakeContext(false, (name, args) => {
			if (name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile') return parallel;
			if (name === 'getProgramParameter' && args[1] === parallel.COMPLETION_STATUS_KHR)
				return linked.has(args[0] as object);
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST, { shader, pipeline: 'main' });
		const create = (id: number) =>
			Uint32Array.of(
				G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
				...[
					id,
					G.TEMPLATE_CUSTOM_FIRST,
					0,
					G.FORMAT_RGBA8_UNORM,
					G.FORMAT_NONE,
					1,
					G.STATE_CULL_NONE,
					0,
					0,
					0,
				],
			);
		const sets = (id: number) => Uint32Array.of(G.OP_SET_PIPELINE | (2 << 8), id);
		backend.holdAhead = true;
		const ahead = create(5);
		backend.prepare(ahead, 0, ahead.length, true);
		// The frame counts the program that it asked for, which is not built.
		expect(backend.aheadUnbuilt).toBe(1);
		// A later frame building ahead that draws with it counts it too, and so does its own.
		const later = Uint32Array.of(...create(6), ...sets(5), ...sets(6));
		backend.prepare(later, 0, later.length, true);
		expect(backend.aheadUnbuilt).toBe(2);
		// The held program counts as no build, and stays held for a list that never draws with it.
		expect(backend.building).toBe(false);
		expect(backend.pendingBuilds).toBe(0);
		const play = sets(4);
		backend.prepare(play, 0, play.length);
		expect(backend.building).toBe(false);
		expect(backend.waitsFor(play, 0, play.length)).toBe(false);
		// A list that draws with it lets it compile, and waits for it.
		const switched = sets(5);
		backend.prepare(switched, 0, switched.length);
		expect(backend.building).toBe(true);
		expect(backend.pendingBuilds).toBe(1);
		expect(backend.waitsFor(switched, 0, switched.length)).toBe(true);
		expect(backend.buildsCompiling).toBe(1);
		// A compile that never ends no longer counts once it ran past a stuck build's time.
		const stuck = performance.now() + STUCK_BUILD_MS + 1;
		const clock = spyOn(performance, 'now').mockImplementation(() => stuck);
		try {
			expect(backend.building).toBe(true);
			expect(backend.buildsCompiling).toBe(0);
		} finally {
			clock.mockRestore();
		}
	});

	it('compiles the program of a pipeline that a list before the first frame creates after other commands in the background', async () => {
		let linked = false;
		const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
		const { gl, calls } = fakeContext(false, (name, args) => {
			if (name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile') return parallel;
			if (name === 'getProgramParameter' && args[1] === parallel.COMPLETION_STATUS_KHR)
				return linked;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST, { shader, pipeline: 'main' });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		const before = links();
		const create = [
			G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
			4,
			G.TEMPLATE_CUSTOM_FIRST,
			0,
			G.FORMAT_RGBA8_UNORM,
			G.FORMAT_NONE,
			1,
			G.STATE_CULL_NONE,
			0,
			0,
			0,
		];
		const words = Uint32Array.of(G.OP_RESIZE_CANVAS | (3 << 8), 4, 4, ...create);
		const from = backend.prepare(words, 0, words.length);
		expect(from).toBe(0);
		expect(links()).toBe(before + 1);
		expect(backend.building).toBe(true);
		linked = true;
		expect(backend.building).toBe(false);
		backend.replay(words, new Float32Array(words.buffer), from, words.length, new ArrayBuffer(0));
		expect(links()).toBe(before + 1);
	});

	it('compiles the programs of a frame after the first in steps without background compiles, and skips their draws until then', async () => {
		let now = 1000;
		// Each compile takes longer than a step's share of a frame.
		const { gl, calls } = fakeContext(false, (name) => {
			if (name === 'getProgramParameter') now += 5;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const [first, second] = [G.TEMPLATE_CUSTOM_FIRST, G.TEMPLATE_CUSTOM_FIRST + 1];
		backend.defineTemplate(first, { shader, pipeline: 'main', objects: true });
		backend.defineTemplate(second, { shader, pipeline: 'main', objects: true });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		const drawn = new Uint32Array(0);
		backend.replay(drawn, new Float32Array(0), 0, 0, new ArrayBuffer(64));
		// The start's builds have ended, so the frames no longer wait for builds.
		backend.waitForPrograms = false;
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		for (const [id, template] of [
			[4, first],
			[5, second],
		] as const)
			push(G.OP_CREATE_RENDER_PIPELINE, [
				...[id, template, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
				...[0, 0],
			]);
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		push(G.OP_SET_PIPELINE, [4]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
		push(G.OP_SET_PIPELINE, [5]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			const before = links();
			const from = backend.prepare(list, 0, list.length);
			// No compile starts with the frame's list: each waits its turn.
			expect(links()).toBe(before);
			expect(backend.pendingBuilds).toBe(2);
			// A frame drew, so the step before the next frame compiles one slow program.
			backend.compileStep();
			expect(backend.building).toBe(true);
			expect(links()).toBe(before + 1);
			// No frame drew since that step, so neither a second step nor a read compiles more.
			backend.compileStep();
			expect(backend.building).toBe(true);
			expect(links()).toBe(before + 1);
			backend.resetCounts();
			backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
			expect(backend.counts.skippedDraws).toBe(1);
			expect(backend.counts.drawCalls).toBe(1);
			now += 20;
			backend.compileStep();
			expect(backend.building).toBe(false);
			expect(links()).toBe(before + 2);
			backend.resetCounts();
			backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
			expect(backend.counts.skippedDraws).toBe(0);
			expect(backend.counts.drawCalls).toBe(2);
		} finally {
			clock.mockRestore();
		}
	});

	it('makes the first frame wait only for the programs that it draws with, without background compiles', async () => {
		const { gl, calls } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const [drawn, spare] = [G.TEMPLATE_CUSTOM_FIRST, G.TEMPLATE_CUSTOM_FIRST + 1];
		backend.defineTemplate(drawn, { shader, pipeline: 'main', objects: true });
		backend.defineTemplate(spare, { shader, pipeline: 'main', objects: true });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		for (const [id, template] of [
			[4, drawn],
			[5, spare],
		] as const)
			push(G.OP_CREATE_RENDER_PIPELINE, [
				...[id, template, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
				...[0, 0],
			]);
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		push(G.OP_SET_PIPELINE, [4]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		let now = 1000;
		// Each compile takes longer than a step's share of a frame that draws.
		const clock = spyOn(performance, 'now').mockImplementation(() => (now += 3));
		try {
			const before = links();
			const from = backend.prepare(list, 0, list.length);
			// Only the first frame's own program compiles before that frame, which waits for no other.
			expect(backend.building).toBe(true);
			expect(backend.holding).toBe(false);
			expect(links()).toBe(before + 1);
			backend.resetCounts();
			backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
			expect(backend.counts.skippedDraws).toBe(0);
			expect(backend.counts.drawCalls).toBe(1);
			// The program that no frame draws with compiles in the step before the next frame.
			now += 100;
			backend.compileStep();
			expect(backend.building).toBe(false);
			expect(links()).toBe(before + 2);
			expect(backend.pendingBuilds).toBe(0);
		} finally {
			clock.mockRestore();
		}
	});

	it('compiles a pass program at once without background compiles, so no frame skips a full-screen pass', async () => {
		const { gl, calls } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const [objects, pass] = [G.TEMPLATE_CUSTOM_FIRST, G.TEMPLATE_CUSTOM_FIRST + 1];
		backend.defineTemplate(objects, { shader, pipeline: 'main', objects: true });
		backend.defineTemplate(pass, { shader, pipeline: 'main' });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		// The first frame draws with nothing, so the later frame's programs come after it.
		const empty = new Uint32Array(0);
		backend.replay(empty, new Float32Array(0), 0, 0, new ArrayBuffer(64));
		backend.waitForPrograms = false;
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		for (const [id, template] of [
			[4, objects],
			[5, pass],
		] as const)
			push(G.OP_CREATE_RENDER_PIPELINE, [
				...[id, template, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
				...[0, 0],
			]);
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		push(G.OP_SET_PIPELINE, [4]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
		push(G.OP_SET_PIPELINE, [5]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		let now = 1000;
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			const before = links();
			const from = backend.prepare(list, 0, list.length);
			// The pass's program links with the list; the objects' program waits its turn.
			expect(links()).toBe(before + 1);
			expect(backend.pendingBuilds).toBe(1);
			backend.resetCounts();
			backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
			// A frame that draws before the objects' program compiles still draws the pass.
			expect(backend.counts.skippedDraws).toBe(1);
			expect(backend.counts.drawCalls).toBe(1);
			now += 100;
			backend.compileStep();
			expect(backend.building).toBe(false);
			backend.resetCounts();
			backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
			expect(backend.counts.skippedDraws).toBe(0);
			expect(backend.counts.drawCalls).toBe(2);
		} finally {
			clock.mockRestore();
		}
	});

	it('compiles a queued program at its draw while the frames wait, even one a later pipeline shares', async () => {
		const { gl, calls } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const objects = G.TEMPLATE_CUSTOM_FIRST;
		backend.defineTemplate(objects, { shader, pipeline: 'main', objects: true });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		const create = (id: number) =>
			push(G.OP_CREATE_RENDER_PIPELINE, [
				...[id, objects, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
				...[0, 0],
			]);
		// The list's front makes a pipeline that this frame never draws with, so its program waits
		// in the queue. A pipeline that the list makes among its draws shares that program.
		create(4);
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		create(6);
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		push(G.OP_SET_PIPELINE, [6]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		const before = links();
		const from = backend.prepare(list, 0, list.length);
		expect(backend.pendingBuilds).toBe(1);
		backend.resetCounts();
		backend.waitForPrograms = true;
		backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
		// The frames wait for builds, so the draw compiled the waiting program rather than skip.
		expect(backend.counts.skippedDraws).toBe(0);
		expect(backend.counts.drawCalls).toBe(1);
		expect(links()).toBe(before + 1);
		expect(backend.pendingBuilds).toBe(0);
	});

	it('skips no draw of a parked pipeline while the frames wait, once its shader arrives', async () => {
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const objects = G.TEMPLATE_CUSTOM_FIRST;
		backend.defineTemplate(objects, { shader, pipeline: 'main', objects: true });
		// The shader module that the pipeline's build needs arrives after the frame is prepared.
		let arrived = false;
		backend.waitForPrograms = true;
		backend.moreShaders = { ready: () => arrived } as unknown as DeviceShaderSet;
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		push(G.OP_CREATE_RENDER_PIPELINE, [
			...[4, objects, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
			...[0, 0],
		]);
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		push(G.OP_SET_PIPELINE, [4]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		let now = 1000;
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			const from = backend.prepare(list, 0, list.length);
			expect(backend.building).toBe(true);
			expect(backend.holding).toBe(true);
			// The pipeline is created once its shader arrives, and its program joins the queue. The
			// frames wait for builds, so the frame's draw compiles it rather than skip.
			arrived = true;
			for (let step = 0; step < 10 && backend.building && backend.holding; step++) now += 1000;
			backend.resetCounts();
			backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
			expect(backend.counts.skippedDraws).toBe(0);
			expect(backend.counts.drawCalls).toBe(1);
		} finally {
			clock.mockRestore();
		}
	});

	it('holds a waiting frame for the shader of a pipeline that its list creates among its draws', async () => {
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const objects = G.TEMPLATE_CUSTOM_FIRST;
		backend.defineTemplate(objects, { shader, pipeline: 'main', objects: true });
		let arrived = false;
		backend.moreShaders = { ready: () => arrived } as unknown as DeviceShaderSet;
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		push(G.OP_CREATE_RENDER_PIPELINE, [
			...[4, objects, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
			...[0, 0],
		]);
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		push(G.OP_SET_PIPELINE, [4]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		const from = backend.prepare(list, 0, list.length);
		// The pipeline comes after other commands, and its shader has not arrived: the frame waits.
		expect(backend.building).toBe(true);
		expect(backend.holding).toBe(true);
		// Once the shader arrives, its program joins those that the frame draws with, and the held
		// frame's step compiles it before the frame draws.
		arrived = true;
		expect(backend.building).toBe(false);
		expect(backend.holding).toBe(false);
		backend.resetCounts();
		backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
		expect(backend.counts.skippedDraws).toBe(0);
		expect(backend.counts.drawCalls).toBe(1);
	});

	for (const outcome of ['arrives', 'fails'] as const)
		it(`in play with background compiles, counts a late shader among the draws as building until it ${outcome}`, async () => {
			const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
			const { gl } = fakeContext(false, (name, args) => {
				if (name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile') return parallel;
				if (name === 'getProgramParameter' && args[1] === parallel.COMPLETION_STATUS_KHR)
					return true;
				return undefined;
			});
			const canvas = { width: 4, height: 4 } as OffscreenCanvas;
			const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
			const stage = { source: '', uniformBlocks: [], textures: [] };
			const shader: ShaderVariants = {
				table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
			};
			const objects = G.TEMPLATE_CUSTOM_FIRST;
			backend.defineTemplate(objects, { shader, pipeline: 'main', objects: true });
			let state: 'late' | 'arrives' | 'fails' = 'late';
			backend.moreShaders = {
				ready: () => {
					if (state === 'fails') throw loadFailure();
					return state === 'arrives';
				},
			} as unknown as DeviceShaderSet;
			const words: number[] = [];
			const push = (op: number, operands: number[]) =>
				words.push(op | ((operands.length + 1) << 8), ...operands);
			const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
			push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
			push(G.OP_CREATE_RENDER_PIPELINE, [
				...[4, objects, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
				...[0, 0],
			]);
			push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
			push(G.OP_SET_PIPELINE, [4]);
			push(G.OP_DRAW, [3, 1, 0, 0]);
			push(G.OP_END_RENDER_PASS, []);
			const list = new Uint32Array(words);
			backend.waitForPrograms = false;
			backend.prepare(list, 0, list.length);
			// The frame loop reads this before the replay and names the frame as built when false.
			const late = backend.building;
			state = outcome;
			let after = backend.building;
			for (let k = 0; k < 4 && after; k++) after = backend.building;
			expect({ late, after }).toEqual({ late: true, after: false });
		});

	it('starts the links of every program that a held frame draws with before it waits for one', async () => {
		const { gl, calls } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const templates = [0, 1, 2].map((k) => G.TEMPLATE_CUSTOM_FIRST + k);
		for (const template of templates)
			backend.defineTemplate(template, { shader, pipeline: 'main', objects: true });
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		templates.forEach((template, k) => {
			push(G.OP_CREATE_RENDER_PIPELINE, [
				...[4 + k, template, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
				...[0, 0],
			]);
		});
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		for (const id of [4, 5]) {
			push(G.OP_SET_PIPELINE, [id]);
			push(G.OP_DRAW, [3, 1, 0, 0]);
		}
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		const from = calls.length;
		backend.prepare(list, 0, list.length);
		expect(backend.building).toBe(true);
		expect(backend.holding).toBe(false);
		const step = calls
			.slice(from)
			.filter((n) => n === 'linkProgram' || n === 'getProgramParameter');
		// Both drawn programs link before the step reads a result, and the third waits its turn.
		expect(step.slice(0, 2)).toEqual(['linkProgram', 'linkProgram']);
		expect(step.filter((n) => n === 'linkProgram')).toHaveLength(2);
	});

	it('compiles the steps of the queue back to back while no frame draws', async () => {
		let now = 1000;
		// Each compile takes longer than a step's share of a frame that draws.
		const { gl, calls } = fakeContext(false, (name) => {
			if (name === 'getProgramParameter') now += 5;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const templates = [0, 1, 2].map((k) => G.TEMPLATE_CUSTOM_FIRST + k);
		for (const template of templates)
			backend.defineTemplate(template, { shader, pipeline: 'main', objects: true });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		backend.replay(new Uint32Array(0), new Float32Array(0), 0, 0, new ArrayBuffer(64));
		const words = templates.flatMap((template, k) => [
			G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
			...[4 + k, template, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL, 0, 0],
		]);
		const list = new Uint32Array(words);
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			const before = links();
			backend.prepare(list, 0, list.length);
			// The first step follows a frame that drew, so it compiles one program. No frame draws
			// with these, so none waits for them, while a warm-up still does.
			backend.compileStep();
			expect(backend.building).toBe(true);
			expect(backend.holding).toBe(false);
			expect(links()).toBe(before + 1);
			expect(backend.pendingBuilds).toBe(2);
			// The step's own frame has not drawn yet, so an ask at once compiles nothing more.
			expect(backend.building).toBe(true);
			expect(links()).toBe(before + 1);
			// A held frame replays nothing, so once it has held for a while, the next step compiles
			// the rest at once.
			now += 100;
			expect(backend.building).toBe(false);
			expect(links()).toBe(before + 3);
			expect(backend.pendingBuilds).toBe(0);
		} finally {
			clock.mockRestore();
		}
	});

	it('holds only the pipelines of the scene’s objects while the first frame finishes, without background compiles', async () => {
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const pass = G.TEMPLATE_CUSTOM_FIRST;
		const objects = G.TEMPLATE_CUSTOM_FIRST + 1;
		backend.defineTemplate(pass, { shader, pipeline: 'main' });
		backend.defineTemplate(objects, { shader, pipeline: 'main', objects: true });
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		for (const [id, template] of [
			[4, pass],
			[5, objects],
		] as const)
			push(G.OP_CREATE_RENDER_PIPELINE, [
				...[id, template, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
				...[0, 0],
			]);
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		push(G.OP_SET_PIPELINE, [4]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		// A frame after the first, while the GPU still draws the first one: the builds are held.
		backend.replay(new Uint32Array(0), new Float32Array(0), 0, 0, new ArrayBuffer(64));
		backend.holdBuilds = true;
		const from = backend.prepare(list, 0, list.length);
		backend.resetCounts();
		backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
		// The pass's program compiles at its creation, as it would without the hold: a skipped pass
		// draws no picture. The objects' pipeline waits for the hold's end, as its program would
		// wait in the queue.
		expect(backend.counts.skippedDraws).toBe(0);
		expect(backend.counts.drawCalls).toBe(1);
		expect(backend.holding).toBe(true);
		backend.holdBuilds = false;
		expect(backend.pendingBuilds).toBe(1);
	});

	it('counts a compile at a draw as a step of the queue, so the frames count as held only later', async () => {
		let now = 1000;
		const { gl, calls } = fakeContext(false, (name) => {
			if (name === 'getProgramParameter') now += 5;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const templates = [0, 1, 2].map((k) => G.TEMPLATE_CUSTOM_FIRST + k);
		for (const template of templates)
			backend.defineTemplate(template, { shader, pipeline: 'main', objects: true });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		backend.replay(new Uint32Array(0), new Float32Array(0), 0, 0, new ArrayBuffer(64));
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		for (const [k, template] of templates.entries())
			push(G.OP_CREATE_RENDER_PIPELINE, [
				...[4 + k, template, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
				...[0, 0],
			]);
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		const front = words.length;
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		push(G.OP_SET_PIPELINE, [6]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			// The list's front alone: no frame draws with these programs yet. A step compiles one.
			const from = backend.prepare(list, 0, front);
			backend.compileStep();
			const stepped = links();
			expect(backend.pendingBuilds).toBe(2);
			// Long after that step, a capture's replay draws with a waiting program and compiles it at
			// once. A capture is no frame, so the queue's state stays as the step left it.
			now += 200;
			backend.capturing = true;
			backend.waitForPrograms = true;
			try {
				backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
			} finally {
				backend.capturing = false;
				backend.waitForPrograms = false;
			}
			expect(backend.counts.skippedDraws).toBe(0);
			expect(links()).toBe(stepped + 1);
			// That compile counts as the queue's last step, so an ask at once does not read the frames
			// as held, and compiles nothing more.
			expect(backend.building).toBe(true);
			expect(links()).toBe(stepped + 1);
			now += 100;
			expect(backend.building).toBe(false);
			expect(links()).toBe(stepped + 2);
		} finally {
			clock.mockRestore();
		}
	});

	it('compiles quick programs of the queue together, within a step of a frame', async () => {
		const { gl, calls } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const shader: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const templates = [0, 1, 2].map((k) => G.TEMPLATE_CUSTOM_FIRST + k);
		for (const template of templates)
			backend.defineTemplate(template, { shader, pipeline: 'main', objects: true });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		backend.replay(new Uint32Array(0), new Float32Array(0), 0, 0, new ArrayBuffer(64));
		const words = templates.flatMap((template, k) => [
			G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
			...[4 + k, template, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL, 0, 0],
		]);
		const list = new Uint32Array(words);
		const clock = spyOn(performance, 'now').mockImplementation(() => 1000);
		try {
			const before = links();
			backend.prepare(list, 0, list.length);
			expect(links()).toBe(before);
			backend.compileStep();
			expect(backend.building).toBe(false);
			expect(links()).toBe(before + 3);
		} finally {
			clock.mockRestore();
		}
	});

	it('makes a buffer longer in a capture of a frame that the loop has not drawn, and keeps every other buffer', async () => {
		const { gl, log } = fakeContext(false);
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const usage = G.BUFFER_USAGE_STORAGE | G.BUFFER_USAGE_COPY_DST;
		const sizes = () => log.filter(([call]) => call === 'bufferData').map(([, , size]) => size);
		const frame = (size: number, captured: boolean) => {
			const list = Uint32Array.of(G.OP_CREATE_BUFFER | (4 << 8), 1, size, usage);
			log.length = 0;
			if (captured)
				backend.canvasTarget = { framebuffer: {} as WebGLFramebuffer, width: 4, height: 4 };
			backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
			backend.canvasTarget = undefined;
			return sizes();
		};
		expect(frame(1024, false)).toEqual([1024]);
		// The capture draws the frame that the loop drew: its buffer stays.
		expect(frame(1024, true)).toEqual([]);
		// The next frame needs a longer buffer, and the capture draws it before the loop does.
		expect(frame(2048, true)).toEqual([2048]);
		// The frame before it still draws from the longer buffer.
		expect(frame(1024, true)).toEqual([]);
	});

	it("reads a copied box into engine memory with WebGPU's row spacing once its fence signals, and raises its slot once", async () => {
		let signalled = false;
		const { gl, calls, log } = fakeContext(false, (name, args) => {
			if (name === 'fenceSync') return {};
			if (name === 'clientWaitSync') return signalled ? gl.ALREADY_SIGNALED : gl.TIMEOUT_EXPIRED;
			if (name === 'getBufferSubData') {
				const [, offset, into] = args as [number, number, Uint8Array];
				for (let i = 0; i < into.length; i++) into[i] = (offset + i) & 0xff;
			}
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const memory = new WebAssembly.Memory({ initial: 1 });
		const slots = new Int32Array(8);
		backend.readSink = new ReadSink(new MemoryViews(memory), slots);
		const replay = (...commands: [number, ...number[]][]) => {
			const words: number[] = [];
			for (const [op, ...operands] of commands)
				words.push(op | ((operands.length + 1) << 8), ...operands);
			const list = new Uint32Array(words);
			backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
		};
		const ids = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_COPY_SRC;
		replay(
			[G.OP_CREATE_TEXTURE, 1, 8, 8, 1, G.FORMAT_RGBA32_UINT, ids, 1, 1, G.VIEW_2D],
			[G.OP_CREATE_BUFFER, 2, 1024, G.BUFFER_USAGE_MAP_READ | G.BUFFER_USAGE_COPY_DST],
		);
		log.length = 0;
		// Two rows of three texels from (2, 4), 256 bytes apart, read into engine memory at 64.
		const copy: [number, ...number[]] = [
			G.OP_COPY_TEXTURE_TO_BUFFER,
			1,
			0,
			2,
			4,
			0,
			2,
			0,
			256,
			2,
			3,
			2,
		];
		const read: [number, ...number[]] = [G.OP_READ_BUFFER, 2, 0, 304, 64, 5];
		replay(copy, read);
		const named = (name: string) => log.filter(([call]) => call === name);
		// A row of 256 bytes holds 16 texels of 16 bytes, and the default spacing comes back after.
		expect(named('pixelStorei')).toEqual([
			['pixelStorei', gl.PACK_ROW_LENGTH, 16],
			['pixelStorei', gl.PACK_ROW_LENGTH, 0],
		]);
		expect(named('readPixels')).toEqual([
			['readPixels', 2, 4, 3, 2, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0],
		]);
		expect(named('fenceSync')).toHaveLength(1);
		// The GPU has not run the copy yet: the read waits, and asks again after the next frame.
		expect(calls).not.toContain('getBufferSubData');
		expect(slots[5]).toBe(0);
		signalled = true;
		replay();
		const bytes = new Uint8Array(memory.buffer, 64, 304);
		expect([...bytes]).toEqual(Array.from({ length: 304 }, (_, i) => i & 0xff));
		expect(slots[5]).toBe(1);
		expect(named('deleteSync')).toHaveLength(1);
		replay();
		expect(slots[5]).toBe(1);

		// A capture replays the frame that the loop drew already: its copy and read do not run again.
		log.length = 0;
		backend.canvasTarget = { framebuffer: {} as WebGLFramebuffer, width: 4, height: 4 };
		replay(copy, read);
		backend.canvasTarget = undefined;
		expect(named('readPixels')).toEqual([]);
		expect(named('fenceSync')).toEqual([]);

		// A buffer destroyed while its read waits drops the read: its slot never rises.
		signalled = false;
		replay(read, [G.OP_DESTROY_BUFFER, 2]);
		signalled = true;
		replay();
		expect(slots[5]).toBe(1);
		expect(named('deleteSync')).toHaveLength(1);
	});
});

/**
 * A backend whose context refuses the first `refused` links after the start, and the list of a
 * frame that creates pipeline 1 of the lit template and sets it in a pass, with one draw when
 * `draw` is set.
 */
async function refusingBackend(refused: number, draw: boolean, lost = false) {
	let started = false;
	let refusals = refused;
	const refusedPrograms = new Set<unknown>();
	const { gl, calls } = fakeContext(false, (name, args) => {
		if (name === 'getParameter') return 16;
		if (name === 'linkProgram' && started && refusals-- > 0) refusedPrograms.add(args[0]);
		if (name === 'getProgramParameter' && refusedPrograms.has(args[0])) return false;
		if (name === 'getProgramInfoLog')
			return refusedPrograms.has(args[0]) ? 'L0001 link failed' : '';
		if (name === 'isContextLost') return lost && started;
		return undefined;
	});
	const canvas = { width: 4, height: 4 } as OffscreenCanvas;
	const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
	started = true;
	const reports: [string, string][] = [];
	backend.refused = (pipeline, why) => reports.push([pipeline, why]);
	const words: number[] = [];
	const push = (op: number, operands: number[]) =>
		words.push(op | ((operands.length + 1) << 8), ...operands);
	const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
	push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
	push(G.OP_CREATE_RENDER_PIPELINE, [
		...[1, G.TEMPLATE_INSTANCED_LIT, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
		...[0, 0],
	]);
	const create = words.length;
	push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
	push(G.OP_SET_PIPELINE, [1]);
	if (draw) push(G.OP_DRAW, [3, 1, 0, 0]);
	push(G.OP_END_RENDER_PASS, []);
	const list = new Uint32Array(words);
	const replay = (from = 0) =>
		backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
	const links = () => calls.filter((call) => call === 'linkProgram').length;
	return { backend, reports, replay, create, links };
}

describe('WebGL2Backend, when the driver refuses to link a program', () => {
	it("links a program of the scene's objects once more, and uses it", async () => {
		const { reports, replay, links } = await refusingBackend(1, false);
		const before = links();
		replay();
		expect(links() - before).toBe(2);
		expect(reports).toEqual([]);
	});

	it('skips the draws of a program refused twice, reports it once, and draws on', async () => {
		const { backend, reports, replay, create, links } = await refusingBackend(2, true);
		const before = links();
		replay();
		replay(create);
		// The second frame links nothing more, and its draw draws nothing too.
		expect(links() - before).toBe(2);
		expect(backend.counts.skippedDraws).toBe(2);
		expect(backend.lostBuilds).toEqual([1]);
		expect(reports).toEqual([
			['engine template 1', 'a WebGL2 program failed to link: L0001 link failed'],
		]);
	});

	it('leaves a link that fails on a lost context to the loss, and reports no refusal', async () => {
		const { reports, replay } = await refusingBackend(2, true, true);
		expect(() => replay()).toThrow('a WebGL2 program failed to link');
		expect(reports).toEqual([]);
	});
});

/** A shader file whose load failed, as the device set reports it. */
const loadFailure = () =>
	new ShaderLoadError(
		new Error('404 Not Found'),
		'the engine could not download the shaders that a pipeline needs: 404 Not Found',
	);

/** A draw list that creates pipeline 1 of `template` and draws with it once. */
function pipelineList(template: number, permutation: number): Uint32Array {
	const words: number[] = [];
	const push = (op: number, operands: number[]) =>
		words.push(op | ((operands.length + 1) << 8), ...operands);
	const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
	push(G.OP_CREATE_RENDER_PIPELINE, [
		...[1, template, permutation, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
		...[0, 0],
	]);
	push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
	push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
	push(G.OP_SET_PIPELINE, [1]);
	push(G.OP_DRAW, [3, 1, 0, 0]);
	push(G.OP_END_RENDER_PASS, []);
	return new Uint32Array(words);
}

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

describe('WebGL2Backend, with a material whose builds load one by one', () => {
	it('swaps in new WGSL only once its build has arrived', async () => {
		const TEMPLATE = G.TEMPLATE_CUSTOM_FIRST;
		const shader = (): CustomShader => ({
			variants: {},
			locations: [],
			textures: 0,
			builds: true,
			words: true,
		});
		const stage = { source: '', uniformBlocks: [], textures: [] };
		const build = {
			plain: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const { gl, calls } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const images = new ImageTable();
		images.setShader(TEMPLATE, shader());
		images.addBuilds(TEMPLATE, 0, build);
		const asks: number[] = [];
		images.askBuilds = (_, word) => asks.push(word);
		const shaders = await loadGlslShaders(0);
		const backend = new WebGL2Backend(gl, canvas, shaders, true, 'reversed', images);
		const list = pipelineList(TEMPLATE, 0);
		backend.prepare(list, 0, list.length);
		expect(backend.building).toBe(false);
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		const before = links();
		images.setShader(TEMPLATE, shader());
		expect(backend.building).toBe(true);
		expect([asks, links()]).toEqual([[0], before]);
		images.addBuilds(TEMPLATE, 0, build);
		// The new program waits for the step before a frame, and the old one draws until then.
		expect(backend.building).toBe(true);
		backend.compileStep();
		expect(backend.building).toBe(false);
		expect(links()).toBe(before + 1);
		// New WGSL with a fault, or whose request was lost, leaves the old program, and the frames go
		// on.
		for (const [answer, message] of [
			[{ fault: 'the WGSL has a fault' }, 'the WGSL has a fault'],
			['Failed to fetch', 'E1424: the builds of a custom shader did not load: Failed to fetch.'],
		] as const) {
			const logged = spyOn(console, 'error').mockImplementation(() => {});
			images.setShader(TEMPLATE, shader());
			expect(backend.building).toBe(true);
			images.addBuilds(TEMPLATE, 0, answer);
			expect([backend.building, links()]).toEqual([false, before + 1]);
			expect(String(logged.mock.calls[0])).toContain(`keep the old shader: ${message}`);
			logged.mockRestore();
		}
	});
});

describe('WebGL2Backend, when a shader is missing or failed to load', () => {
	afterEach(() => {
		receiveMissingVariants();
		receiveUnavailableShaders();
	});

	it('skips a full-screen pass whose variant the loaded set lacks, and reports the word', async () => {
		// A copy of the device's set, so that a later test reads the whole set again.
		const shaders = { ...(await loadGlslShaders(0)) } as Record<string, ShaderVariants>;
		const builds = shaders.final as ShaderVariants;
		const plain = Object.entries(builds).find(([, build]) => build.permutation === 0)?.[1];
		// A build of the final pass with the words the scene uses, and no other.
		shaders.final = plain ? { plain } : {};
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(
			gl,
			canvas,
			shaders as unknown as DeviceShaders,
			true,
			'reversed',
		);
		const reports: [string, number][] = [];
		receiveMissingVariants((pipeline, word) => reports.push([pipeline, word]));
		const list = pipelineList(G.TEMPLATE_FINAL, G.PERMUTATION_BLOOM);
		backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
		expect(backend.counts.skippedDraws).toBe(1);
		expect(reports).toEqual([['engine template 7, its pick build', G.PERMUTATION_BLOOM]]);
		expect(backend.lostBuilds).toEqual([1]);
	});

	it('draws without a pipeline whose shader file failed to load, and reports the failure', async () => {
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		backend.moreShaders = {
			ready: () => {
				throw loadFailure();
			},
		} as unknown as DeviceShaderSet;
		const reports: [string, string][] = [];
		receiveUnavailableShaders((pipeline, reason) => reports.push([pipeline, reason]));
		const list = pipelineList(G.TEMPLATE_INSTANCED_LIT, 0);
		backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
		expect(backend.counts.skippedDraws).toBe(1);
		expect(backend.building).toBe(false);
		expect(backend.lostBuilds).toEqual([1]);
		expect(reports).toEqual([
			[
				'engine template 1',
				'the engine could not download the shaders that a pipeline needs: 404 Not Found',
			],
		]);
	});

	it('hands joined effects back to passes of their own when their shader file fails', async () => {
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const { images, group } = joinedImages();
		const shaders = await loadGlslShaders(0);
		const backend = new WebGL2Backend(gl, canvas, shaders, true, 'reversed', images);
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
		const list = pipelineList(group, 0);
		backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
		expect(backend.counts.skippedDraws).toBe(1);
		expect(apart).toEqual([group]);
		// The general report says that the engine draws without the shader, which is wrong here.
		expect(reports).toEqual([]);
		warn.mockRestore();
	});

	it('gives notice of a group and a fold that one frame keeps apart without background compiles', async () => {
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const { images, group } = joinedImages();
		const shaders = await loadGlslShaders(0);
		const fold = group + 1;
		const build = Object.values(shaders.final)[0];
		const joined = {
			variants: { build: { ...build, permutation: 0 } },
			locations: [],
			textures: 0,
		};
		images.shaders.set(group, { kind: 'effectGroup', ...joined } as CustomShader);
		images.shaders.set(fold, { kind: 'effectFold', ...joined } as CustomShader);
		const backend = new WebGL2Backend(gl, canvas, shaders, true, 'reversed', images);
		const control = createControlBuffer(false);
		new FrameReplay(backend, { buffer: new ArrayBuffer(64) } as WebAssembly.Memory, control);
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		const none = new Uint32Array(0);
		backend.replay(none, new Float32Array(0), 0, 0, new ArrayBuffer(64));
		const words: number[] = [];
		for (const [id, template] of [group, fold].entries())
			words.push(
				G.OP_CREATE_RENDER_PIPELINE | (11 << 8),
				...[id + 1, template, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL, 0, 0],
			);
		const list = new Uint32Array(words);
		backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
		const places = controlViews(control).slots.subarray(Slot.JoinFailed0, Slot.JoinFailed7 + 1);
		expect(Array.from(places)).toEqual([group, fold, 0, 0, 0, 0, 0, 0]);
		warn.mockRestore();
	});

	it('says that joined effects draw one pass each when the loaded set lacks their word', async () => {
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const { images, group } = joinedImages();
		const shaders = await loadGlslShaders(0);
		const backend = new WebGL2Backend(gl, canvas, shaders, true, 'reversed', images);
		// A build for another word, so that the joined shader holds builds but not the one it needs.
		const shader = images.shaders.get(group);
		Object.assign(shader?.variants ?? {}, {
			other: { ...Object.values(shaders.final)[0], permutation: 1 << 20 },
		});
		const reports: string[] = [];
		receiveMissingVariants((pipeline) => reports.push(pipeline));
		const apart: number[] = [];
		backend.joins.onFailed = (template) => apart.push(template);
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		const list = pipelineList(group, 0);
		backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
		expect(backend.counts.skippedDraws).toBe(1);
		expect(apart).toEqual([group]);
		expect(reports).toEqual([JOINED_SHADER]);
		warn.mockRestore();
	});

	it('tells a shader that takes the joints itself apart from one that the list lacks', async () => {
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const shaders = await loadGlslShaders(0);
		const images = new ImageTable();
		const template = G.TEMPLATE_CUSTOM_FIRST;
		const word = 1 << 20;
		const variants = { other: { ...Object.values(shaders.final)[0], permutation: word } };
		const reports: boolean[] = [];
		receiveMissingVariants((_, __, joints) => reports.push(joints));
		const reported = (locations: number[], permutation: number) => {
			images.shaders.set(template, { variants, locations, textures: 0 } as unknown as CustomShader);
			const backend = new WebGL2Backend(gl, canvas, shaders, true, 'reversed', images);
			const list = pipelineList(template, permutation);
			backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
			expect(backend.counts.skippedDraws).toBe(1);
			return reports.splice(0);
		};
		expect(reported([0, 1, 6, 7], G.PERMUTATION_SKIN)).toEqual([true]);
		expect(reported([0, 1], G.PERMUTATION_SKIN)).toEqual([false]);
		expect(reported([0, 1, 6, 7], 0)).toEqual([false]);
	});

	it('runs no build for a pipeline whose shader file never arrives, though it still waits', async () => {
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		backend.moreShaders = { ready: () => false } as unknown as DeviceShaderSet;
		const list = pipelineList(G.TEMPLATE_INSTANCED_LIT, 0);
		backend.prepare(list, 0, list.length);
		// It waits for its file, but compiles nothing, so it keeps no round waiting.
		expect(backend.building).toBe(true);
		expect(backend.buildsCompiling).toBe(0);
	});

	it('drops a parked pipeline when its shader file fails, and skips its draws', async () => {
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		let calls = 0;
		backend.moreShaders = {
			ready: () => {
				if (calls++ === 0) return false;
				throw loadFailure();
			},
		} as unknown as DeviceShaderSet;
		const reports: [string, string][] = [];
		receiveUnavailableShaders((pipeline, reason) => reports.push([pipeline, reason]));
		const list = pipelineList(G.TEMPLATE_INSTANCED_LIT, 0);
		const memory = new ArrayBuffer(64);
		const replay = (start: number) =>
			backend.replay(list, new Float32Array(list.buffer), start, list.length, memory);
		// The first replay parks the pipeline; the getter then drops it, and the frame stops waiting.
		replay(0);
		expect(backend.building).toBe(false);
		backend.resetCounts();
		replay(backend.restStart(list, 0, list.length));
		expect(backend.counts.skippedDraws).toBe(1);
		expect(reports).toEqual([
			[
				'engine template 1',
				'the engine could not download the shaders that a pipeline needs: 404 Not Found',
			],
		]);
	});
});

describe('the WebGL2 scene renderer', () => {
	it('times idle work only where programs compile in the background', async () => {
		const timing = async (parallelCompile: boolean) => {
			const { gl } = fakeContext(false, (name, args) => {
				if (name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile') return {};
				if (name === 'fenceSync') return {};
				if (name === 'getSyncParameter') return (gl as unknown as { SIGNALED: number }).SIGNALED;
				return undefined;
			});
			const canvas = {
				width: 4,
				height: 4,
				addEventListener() {},
				removeEventListener() {},
			} as unknown as OffscreenCanvas;
			const control = createControlBuffer(false);
			const shaders = {
				shaders: await loadGlslShaders(0),
				onPreloaded() {},
			} as unknown as DeviceShaderSet;
			const renderer = webgl2Renderer(
				canvas,
				gl,
				{
					tier: 'webgl2',
					scene: { memory: new WebAssembly.Memory({ initial: 1 }), control },
					device: {
						sharedUploads: true,
						depth: 'reversed',
						parallelCompile,
						transparent: false,
						multiDraw: true,
					},
					imageTable: undefined,
				} as never,
				shaders,
				undefined,
			);
			expect(renderer.timeIdleWork).toBeFunction();
			return renderer.timeIdleWork?.();
		};
		expect(await timing(true)).toBeNumber();
		expect(await timing(false)).toBeUndefined();
	});

	it('replays a load-only frame without its draws, and every other frame with them', async () => {
		const { gl } = fakeContext();
		const canvas = {
			width: 4,
			height: 4,
			addEventListener() {},
			removeEventListener() {},
		} as unknown as OffscreenCanvas;
		const control = createControlBuffer(false);
		const { slots } = controlViews(control);
		const memory = new WebAssembly.Memory({ initial: 1 });
		const shaders = {
			shaders: await loadGlslShaders(0),
			onPreloaded() {},
		} as unknown as DeviceShaderSet;
		const renderer = webgl2Renderer(
			canvas,
			gl,
			{
				tier: 'webgl2',
				scene: { memory, control },
				device: {
					sharedUploads: true,
					depth: 'reversed',
					parallelCompile: true,
					transparent: false,
					multiDraw: true,
				},
				imageTable: undefined,
			} as never,
			shaders,
			undefined,
		);
		const record = {
			figures: undefined,
			addPhase() {},
			count() {},
			publishGpuMemory() {},
		} as unknown as FrameRecorder;
		const replay = spyOn(FrameReplay.prototype, 'replay');
		try {
			Atomics.store(slots, Slot.LoadFrame0 + 1, 1);
			renderer.drawFrame({ frame: 1, background: [0, 0, 0] } as never, record);
			expect(replay).toHaveBeenLastCalledWith(1, false);
			Atomics.store(slots, Slot.LoadFrame0 + 1, 0);
			renderer.drawFrame({ frame: 2, background: [0, 0, 0] } as never, record);
			expect(replay).toHaveBeenLastCalledWith(2, true);
		} finally {
			replay.mockRestore();
		}
	});

	it('counts a lost context as holding, so a warm-up before the first frame waits through it', async () => {
		let lost = false;
		const { gl } = fakeContext(false, (name) => (name === 'isContextLost' ? lost : undefined));
		const canvas = {
			width: 4,
			height: 4,
			addEventListener() {},
			removeEventListener() {},
		} as unknown as OffscreenCanvas;
		const control = createControlBuffer(false);
		const { slots } = controlViews(control);
		const memory = new WebAssembly.Memory({ initial: 1 });
		const shaders = {
			shaders: await loadGlslShaders(0),
			onPreloaded() {},
		} as unknown as DeviceShaderSet;
		const renderer = webgl2Renderer(
			canvas,
			gl,
			{
				tier: 'webgl2',
				scene: { memory, control },
				device: {
					sharedUploads: true,
					depth: 'reversed',
					parallelCompile: false,
					transparent: false,
					multiDraw: true,
				},
				imageTable: undefined,
			} as never,
			shaders,
			undefined,
		);
		// A hidden object's program waits in the queue: the frames build, and wait for no program.
		// A lost context reads its compiling programs as done, which leaves the same answers.
		const backend = (renderer as unknown as { backend: WebGL2Backend }).backend;
		Object.defineProperty(backend, 'building', { get: () => true });
		Object.defineProperty(backend, 'holding', { get: () => false });
		const presenter = new Presenter(slots, renderer, createMetricsBuffer(false, 0), {});
		lost = true;
		expect(renderer.holding).toBe(true);
		presenter.ready(1);
		expect(Atomics.load(slots, Slot.FramePipelinesBuilt)).toBe(0);
		// On a live context the warm-up before the first frame waits only for the frames' programs.
		lost = false;
		expect(renderer.holding).toBe(false);
		presenter.ready(1);
		expect(Atomics.load(slots, Slot.FramePipelinesBuilt)).toBe(1);
	});
});

describe('WebGL2Backend, with pipelines that no draw asks for or that never build', () => {
	const objects = G.TEMPLATE_CUSTOM_FIRST;
	const hidden = 6;

	/** A backend with one template of the scene's objects, whose files `ready` answers for. */
	async function objectsBackend(background: boolean, waits: boolean, ready: () => boolean) {
		const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
		const { gl } = fakeContext(false, (name, args) =>
			name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile' ? parallel : undefined,
		);
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const shaders = await loadGlslShaders(0);
		const backend = new WebGL2Backend(
			...([gl, canvas, shaders, true, 'reversed', undefined, background] as const),
		);
		expect(backend.parallelCompile).toBe(background);
		const glsl = { main: { vertex: stage(''), fragment: stage('') } };
		for (let k = 0; k < hidden; k++) {
			const shader: ShaderVariants = { table: { permutation: 0, wgsl: null, glsl } };
			backend.defineTemplate(objects + k, { shader, pipeline: 'main', objects: true });
		}
		backend.moreShaders = { ready } as unknown as DeviceShaderSet;
		backend.waitForPrograms = waits;
		return backend;
	}

	/**
	 * Replays a frame that creates `count` pipelines, after another command where `among`, and draws
	 * with the first where `draws`.
	 */
	function firstFrame(backend: WebGL2Backend, count: number, draws: boolean, among = false): void {
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		const create = () => {
			for (let k = 0; k < count; k++)
				push(G.OP_CREATE_RENDER_PIPELINE, [
					...[1 + k, objects + k, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
					...[0, 0],
				]);
		};
		if (!among) create();
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		if (among) create();
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		if (draws) {
			push(G.OP_SET_PIPELINE, [1]);
			push(G.OP_DRAW, [3, 1, 0, 0]);
		}
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		const from = backend.prepare(list, 0, list.length);
		void backend.building;
		backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
	}

	/**
	 * Steps the queue as the loop does while no frame is replayed, a fifth of a second apart, until
	 * nothing builds, at most `most` times.
	 */
	function settles(backend: WebGL2Backend, most: number): boolean {
		let now = performance.now();
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			for (let step = 0; step < most; step++) {
				now += 200;
				backend.compileStep();
				if (!backend.building) return true;
			}
			return false;
		} finally {
			clock.mockRestore();
		}
	}

	for (const background of [true, false])
		for (const waits of [true, false]) {
			const how = `${background ? 'with' : 'without'} background compiles, ${waits ? 'while the frames wait' : 'in play'}`;

			for (const among of [false, true])
				it(`holds nothing for a pipeline${among ? ' among the draws' : ''} whose file never loads, ${how}`, async () => {
					let failed = false;
					const backend = await objectsBackend(background, waits, () => {
						if (failed) throw loadFailure();
						return false;
					});
					firstFrame(backend, 1, true, among);
					expect(backend.holding).toBe(true);
					failed = true;
					expect(settles(backend, 1)).toBe(true);
					expect(backend.holding).toBe(false);
					expect(backend.pendingBuilds).toBe(0);
					expect(backend.lostBuilds).toEqual([1]);
				});

			it(`ends the builds of objects that no frame draws, ${how}`, async () => {
				const backend = await objectsBackend(background, waits, () => true);
				firstFrame(backend, hidden, false);
				expect(settles(backend, hidden + 1)).toBe(true);
				expect(backend.holding).toBe(false);
				expect(backend.pendingBuilds).toBe(0);
				expect(backend.lostBuilds).toEqual([]);
			});
		}
});
