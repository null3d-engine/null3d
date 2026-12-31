// Seeded random sequences over the engine's own WebGL2 renderer on a context without background
// compiles, with its frame replay, its capture and the frame loop's presenter. A sequence mixes
// load-only and drawn frames; new programs of objects, of surfaces that take the clouds' shadows
// alone, of mask pipelines and of passes, created at a list's front or among its other commands;
// objects whose shader file comes late; hidden objects that show later; a light that asks for soft
// shadow edges, whose code arrives later; edits of a custom material's shader; a stored list of
// pipelines from the last visit; holds; captures; warm-ups; a
// resting view; frames that stop, as in a hidden tab; slow phones; replays that take time; and
// contexts lost between frames or while a frame waits. The context's compiles run in order, as in
// Chrome's GPU process, so a query waits for every link before it.
//
// After each step the test checks these properties of the compile queue:
//
// 1. Progress: a frame that waits draws within a bounded number of asks, a capture's wait ends
//    within a bounded number of polls, a warm-up ends within a bounded number of frames, and at the
//    end every pipeline builds.
// 2. In play, the queue compiles at most one slow program of the scene's objects from the end of
//    one frame to the end of the next, the frame's replay and every read after it included. The
//    programs that take the place of others, with soft edges or an edited shader, count too, and
//    in play they never hold the frames.
// 3. No frame skips a draw before a frame drawn with every pipeline built has been published, nor
//    while the frames wait for builds; no pass draw ever skips; and a capture skips no draw.
// 4. No program of the scene's objects compiles unless a list created a pipeline that draws with
//    it, as a mask pipeline's program or a plain one.
// 5. An accumulated still view never mixes frames with and without an object: a frame that the
//    frame builder counts toward a still view, recorded once the built frame it read came at or
//    after the newest pipeline's list (`PipelineCache::every_built`), skips no draw.
// 6. A warm-up keeps its promise: once it ends, no frame skips a draw of a pipeline that existed
//    when it began, until the context is lost. A warm-up that began before the first frame on
//    screen promises the pipelines shown then, and a later one every pipeline, hidden ones that
//    show later included. A warm-up never ends in a lost context while programs wait in the queue,
//    since none of them built.
// 7. At the end, every program draws the newest shader of its template, with soft edges once their
//    code has arrived.
//
// A failure names its seed and the events up to it. NULL3D_QUEUE_SEEDS sets how many seeds run,
// NULL3D_QUEUE_SEED runs one, and NULL3D_QUEUE_PROBLEMS sets how many failures it lists.
import { describe, expect, it, spyOn } from 'bun:test';
import { scaledBudget } from '../../../../../tests/lib/run-budget.ts';
import * as G from '../../generated/gpu';
import { type GlslProgram, loadGlslShaders, type ShaderVariants } from '../../generated/shaders';
import { Presenter } from '../../render/loop';
import type { Renderer } from '../../render/renderer';
import { FrameReplay } from '../../render/scene-renderer';
import { webgl2Renderer } from '../../render/webgl2-renderers';
import { controlViews, createControlBuffer, Slot } from '../../shared/control';
import { type CustomShader, ImageTable } from '../../shared/images';
import { createMetricsBuffer } from '../../shared/metrics';
import { DeviceShaderSet } from '../device-shaders';
import type { ListedCommand, PipelineList } from '../early-builds';
import type { WebGL2Backend } from './backend';
import { type ProgramRole, programKey } from './programs';

/** The fake context's number for the extension's completion status of a program. */
const COMPLETION = 0x91b1;
/** The interval in ms at which the renderer checks the fence after the first drawn frame. */
const FENCE_CHECK_MS = 1;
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

/** How long a slow and a quick compile take, in ms, as on a Mali phone. */
const SLOW_MS = 400;
const QUICK_MS = 2;
/** The asks of a waiting frame, the polls of a capture and the frames of a warm-up, at most. */
const ASK_LIMIT = 400;
const POLL_LIMIT = 2000;
const WARM_LIMIT = 300;
/** The frames that the end of a sequence draws, at most, for every pipeline to build. */
const DRAIN_LIMIT = 300;
/** How often a capture polls, in ms, as the frame replay does. */
const CAPTURE_POLL_MS = 4;
/** The latest time after a sequence's start that a late shader file arrives, in ms. */
const LATE_ARRIVAL_MS = 4000;
/** The longest time from a light's ask for soft edges until their code arrives, in ms. */
const SOFT_ARRIVAL_MS = 1000;
const EVENTS = 40;
/** A draw's vertex count is this plus its pipeline's id, so the context knows what drew. */
const DRAW_BASE = 1000;

/** The templates by kind: objects, objects drawn as masks, passes, and objects whose file comes late. */
const OBJECTS = 16;
const MASKS = 4;
const PASSES = 4;
const LATES = 4;
const FIRST = G.TEMPLATE_CUSTOM_FIRST;
const MASK_FIRST = FIRST + OBJECTS;
const PASS_FIRST = MASK_FIRST + MASKS;
const LATE_FIRST = PASS_FIRST + PASSES;
const TEMPLATES = LATE_FIRST + LATES;
type Kind = 'object' | 'mask' | 'pass' | 'late';

function kindOf(template: number): Kind {
	if (template < MASK_FIRST) return 'object';
	if (template < PASS_FIRST) return 'mask';
	if (template < LATE_FIRST) return 'pass';
	return 'late';
}

/** A small seeded random source (mulberry32). */
function random(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** The bits of a template's pipelines: every surface reads the sun's shadow, and no pass does. */
const permutationOf = (template: number) =>
	kindOf(template) === 'pass' ? 0 : G.PERMUTATION_RECEIVE_SHADOWS;

/**
 * A template's shader after `edits` edits. The sources name the template and the edit, so the
 * context knows which program each link is, and say what else they are: the mask build, the build
 * that receives no shadow, which draws a surface that takes the clouds' shadows alone until the code
 * of those arrives, or the build with hard shadow edges, which that code makes soft.
 */
function shaderOf(template: number, edits: number): CustomShader {
	const stage = (name: string) => ({ source: `// ${name}`, uniformBlocks: [], textures: [] });
	const program = (what: string) => {
		const name = `T${template} edit ${edits} ${what}`;
		return { vertex: stage(name), fragment: stage(name) };
	};
	const build = (permutation: number, what: string) => ({
		permutation,
		wgsl: null,
		glsl: { main: program(what), mask: program('mask') },
	});
	const pass = kindOf(template) === 'pass';
	const variants = {
		plain: build(0, pass ? 'pass' : 'clouds plain'),
		...(!pass && { shadows: build(G.PERMUTATION_RECEIVE_SHADOWS, 'hard') }),
	} as unknown as ShaderVariants;
	const shader = { variants, locations: [], textures: 0 };
	return pass ? { ...shader, kind: 'effect' } : shader;
}

/** The role that a program's text draws, by the words that `shaderOf` and the soft edges give it. */
function roleOf(text: string): ProgramRole {
	return text.endsWith(' mask') ? 'mask' : text.includes(' clouds') ? 'clouds' : undefined;
}

interface Pipe {
	template: number;
	kind: Kind;
	role: ProgramRole;
	shown: boolean;
	/** True when its list creates it among other commands, not at the list's front. */
	among: boolean;
}

/** The operands of a pipeline's create command, its id first. */
function createOperands(id: number, template: number, role: ProgramRole): number[] {
	const color = role === 'mask' ? G.FORMAT_R8_UNORM : G.FORMAT_RGBA16_FLOAT;
	const state = role === 'clouds' ? G.STATE_CLOUD_SHADOWS_ONLY : 0;
	const permutation = permutationOf(template);
	return [id, template, permutation, color, G.FORMAT_NONE, 1, state, G.VERTEX_ALL, 0, 0];
}

/** One sequence; returns a problem, or undefined when every property held. */
async function runSequence(
	seed: number,
	glsl: Awaited<ReturnType<typeof loadGlslShaders>>,
	background: boolean,
) {
	const next = random(seed);
	const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
	const log: string[] = [];
	let problem: string | undefined;
	const fail = (what: string) => {
		problem ??= `seed ${seed}: ${what}\n  events: ${log.join(', ')}`;
	};
	let now = 1000;

	// The engine's timers run on the test's clock.
	let timerId = 0;
	const timers = new Map<number, { at: number; run: () => void }>();
	const runTimers = () => {
		for (;;) {
			let first: [number, { at: number; run: () => void }] | undefined;
			for (const entry of timers) if (!first || entry[1].at < first[1].at) first = entry;
			if (!first || first[1].at > now) return;
			timers.delete(first[0]);
			first[1].run();
		}
	};

	// Late shader files arrive at times of their own.
	const images = new ImageTable();
	const arrivals = new Map<number, number>();
	for (let t = LATE_FIRST; t < TEMPLATES; t++) arrivals.set(t, now + next() * LATE_ARRIVAL_MS);
	/** The edits that each template's shader has had. */
	const edits = new Map<number, number>();
	/** When a light asks for soft edges and when their code arrives, or never until the end. */
	const asksAt = pick([0, 0, 1, 2]) * next() * LATE_ARRIVAL_MS;
	const soft = { asksAt: now + asksAt, at: now + asksAt + next() * SOFT_ARRIVAL_MS, ready: false };
	const arrive = (all = false) => {
		if ((all || soft.at <= now) && !soft.ready) {
			soft.ready = true;
			log.push('soft edges');
		}
		for (const [template, at] of arrivals)
			if (all || at <= now) {
				arrivals.delete(template);
				images.setShader(template, shaderOf(template, 0));
			}
	};
	for (let t = FIRST; t < LATE_FIRST; t++) images.setShader(t, shaderOf(t, 0));
	const advance = (ms: number) => {
		now += ms;
		arrive();
		runTimers();
	};

	// The pipelines by id, and the keys of the programs that the lists' pipelines draw with.
	const pipes = new Map<number, Pipe>();
	const listed = new Set<string>();
	/** True while a frame or a capture replays, and while a capture replays. */
	let replaying = false;
	let capturing = false;
	/** The slow compiles of the scene's objects since the end of the last frame. */
	let slowCompiles = 0;
	/** The pipelines whose draws reached the context during the replay. */
	const drew = new Set<number>();
	let lost = false;

	const shaderText = new Map<object, string>();
	const programs = new Map<object, { name?: string; ms: number }>();
	let links: object[] = [];
	/** With background compiles, when each program's compile ends, one after another. */
	const doneAt = new Map<object, number>();
	let compilerFree = 0;
	/** A query waits for every link before it, as Chrome's GPU process runs its commands in order. */
	const finishLinks = () => {
		const done = links;
		links = [];
		for (const program of done) {
			const info = programs.get(program);
			if (!info) continue;
			if (background) {
				// The query waits for the link that the compile thread finishes.
				now = Math.max(now, doneAt.get(program) ?? now);
				continue;
			}
			now += info.ms;
			const match = /T(\d+)/.exec(info.name ?? '');
			if (!match) continue;
			const template = Number(match[1]);
			if (kindOf(template) === 'pass') continue;
			const key = programKey(template, permutationOf(template), roleOf(info.name ?? ''));
			if (!listed.has(key))
				fail(`the program of ${key} compiled, and no list created a pipeline that draws with it`);
			if (info.ms === SLOW_MS && !(replaying && capturing)) slowCompiles++;
		}
	};
	const constants = new Map<string, number>();
	const constant = (name: string) => {
		if (!constants.has(name)) constants.set(name, constants.size + 1);
		return constants.get(name);
	};
	const gl = new Proxy(
		{},
		{
			get(_, name: string) {
				if (/^[A-Z0-9_]+$/.test(name)) return constant(name);
				return (...args: unknown[]) => {
					if (name === 'isContextLost') return lost;
					if (name === 'getExtension')
						return background && args[0] === 'KHR_parallel_shader_compile'
							? { COMPLETION_STATUS_KHR: COMPLETION }
							: null;
					if (name === 'getProgramParameter' && args[1] === COMPLETION)
						return !lost && now >= (doneAt.get(args[0] as object) ?? Number.POSITIVE_INFINITY);
					if (name === 'getParameter') return 4;
					if (/^(get|check|readPixels|clientWaitSync|finish)/.test(name)) {
						finishLinks();
						if (lost) return null;
					}
					switch (name) {
						case 'createProgram': {
							const program = {};
							programs.set(program, { ms: QUICK_MS });
							return program;
						}
						case 'shaderSource':
							shaderText.set(args[0] as object, args[1] as string);
							return null;
						case 'attachShader': {
							const info = programs.get(args[0] as object);
							// The fragment shader comes last, and only its text gets the soft edges.
							if (info) info.name = shaderText.get(args[1] as object);
							return null;
						}
						case 'linkProgram': {
							const info = programs.get(args[0] as object);
							if (info) info.ms = next() < 0.7 ? SLOW_MS : QUICK_MS;
							links.push(args[0] as object);
							if (background) {
								compilerFree = Math.max(compilerFree, now) + (info?.ms ?? QUICK_MS);
								doneAt.set(args[0] as object, compilerFree);
							}
							return null;
						}
						case 'drawArraysInstanced':
							drew.add((args[2] as number) - DRAW_BASE);
							return null;
						case 'checkFramebufferStatus':
							return constant('FRAMEBUFFER_COMPLETE');
						case 'getProgramParameter':
						case 'getShaderParameter':
							return true;
					}
					if (name.startsWith('create')) return {};
					return null;
				};
			},
		},
	) as WebGL2RenderingContext;
	const canvas = Object.assign(new EventTarget(), { width: 4, height: 4 }) as OffscreenCanvas;
	const memory = new ArrayBuffer(1 << 16);
	const heap = new Uint32Array(memory);
	const control = createControlBuffer(false);
	const { slots } = controlViews(control);
	Atomics.store(slots, Slot.Running, 1);
	const shaders = new DeviceShaderSet(glsl, 0, () => Promise.reject(new Error('no file')));

	// A stored list of the pipelines that the last visit's first frame built: some that this visit
	// draws with, some that it does not.
	let stored: PipelineList | undefined;
	if (next() < 0.5) {
		const words: number[] = [];
		const count = 2 + Math.floor(next() * 8);
		for (let k = 0; k < count; k++) {
			const template = FIRST + Math.floor(next() * (LATE_FIRST - FIRST));
			words.push(
				G.OP_CREATE_RENDER_PIPELINE,
				...createOperands(0, template, kindOf(template) === 'mask' ? 'mask' : undefined).slice(1),
			);
		}
		stored = earlyList(...words);
		log.push('stored list');
	}

	let renderer!: Renderer;
	let backend!: WebGL2Backend;
	let presenter!: Presenter;
	/** How long the next replay of a frame takes, in ms. */
	let replayMs = 0;

	/** Checks the draws of a replay of the list in `words[from, end)` against what drew. */
	const checkDraws = (words: Uint32Array, from: number, end: number, waits: boolean) => {
		const skipped: number[] = [];
		let current = -1;
		for (let i = from; i < end; ) {
			const header = words[i] as number;
			const length = header >>> 8;
			if (length === 0) break;
			const op = header & 0xff;
			if (op === G.OP_SET_PIPELINE) current = words[i + 1] as number;
			if (op === G.OP_DRAW && !drew.has(current)) skipped.push(current);
			i += length;
		}
		if (skipped.length === 0) return;
		const where = `frame ${Atomics.load(slots, Slot.FramesTaken)}`;
		if (capturing) fail(`a capture of ${where} skipped the draws of ${skipped.join(', ')}`);
		const passes = skipped.filter((id) => pipes.get(id)?.kind === 'pass');
		// With background compiles, a pass draws once its program has compiled, by design.
		if (!background && passes.length > 0)
			fail(`${where} skipped the pass draws of ${passes.join(', ')}`);
		if (Atomics.load(slots, Slot.PipelinesBuilt) === 0)
			fail(`${where} skipped ${skipped.length} draws while the built frame read 0`);
		if (waits) fail(`${where} skipped ${skipped.length} draws while the frames waited`);
		if (stillFrames.has(Atomics.load(slots, Slot.FramesTaken)))
			fail(`${where} counted toward a still view and skipped ${skipped.length} draws`);
		const warmed = skipped.filter((id) => promised.has(id));
		if (warmed.length > 0)
			fail(`${where} skipped the draws of ${warmed.join(', ')}, which a finished warm-up built`);
	};

	/**
	 * A stand-in for a backend's soft edges, whose code arrives by the test's clock. A light that
	 * asks before the first frame holds the pipelines that read the sun's shadow until then.
	 */
	const softEdges = () => {
		let news = !soft.ready;
		const made = new Map<string, WeakMap<GlslProgram, GlslProgram>>([
			['soft', new WeakMap()],
			['clouds soft', new WeakMap()],
		]);
		return {
			get asked() {
				return soft.ready || soft.asksAt <= now ? 1 : 0;
			},
			want: () => {},
			waits: (permutation: number) =>
				!soft.ready && soft.asksAt <= now && (permutation & G.PERMUTATION_RECEIVE_SHADOWS) !== 0,
			arrived: () => {
				const arrived = news && soft.ready;
				if (arrived) news = false;
				return arrived;
			},
			buildOf: (permutation: number, clouds: boolean) =>
				clouds && !soft.ready ? permutation & ~G.PERMUTATION_RECEIVE_SHADOWS : permutation,
			// The same object each time, as the engine tells by it which programs the code changes.
			glsl: (program: GlslProgram, { clouds = false }: { clouds?: boolean } = {}) => {
				const { fragment } = program;
				if (!soft.ready || !fragment.source.endsWith(' hard')) return program;
				const words = clouds ? 'clouds soft' : 'soft';
				const source = fragment.source.replace(/hard$/, words);
				const known = made.get(words)?.get(program);
				const joined = known ?? { ...program, fragment: { ...fragment, source } };
				made.get(words)?.set(program, joined);
				return joined;
			},
		};
	};

	const start = () => {
		renderer = webgl2Renderer(
			canvas,
			gl,
			{
				tier: 'webgl2',
				scene: { memory: { buffer: memory } as WebAssembly.Memory, control },
				device: {
					sharedUploads: true,
					depth: 'reversed',
					parallelCompile: background,
					transparent: false,
					multiDraw: false,
				},
				imageTable: images,
			} as never,
			shaders,
			undefined,
		);
		backend = (renderer as unknown as { backend: WebGL2Backend }).backend;
		Object.assign(backend, { late: softEdges() });
		// The frame replay does this as it starts, before the stand-in for the soft edges is there.
		if (stored) backend.buildEarly(stored);
		// The hold on builds after the first drawn frame (`holdBuilds`) ends when `finished`
		// settles: the renderer's `contextFinished` checks a fence that follows the frame on a timer,
		// and settles once the GPU has finished, or once the context is lost. Its answer would come
		// in a promise, which this test's loop never waits for, so a timer of the engine's own, on
		// the test's clock, ends the hold as that check would, after the GPU's time for the frame.
		const holder = backend;
		renderer.finished = () => {
			setTimeout(
				() => {
					holder.holdBuilds = false;
				},
				pick([FENCE_CHECK_MS, 16, 200]),
			);
			return new Promise<boolean>(() => {});
		};
		const replayList = backend.replay.bind(backend);
		backend.replay = ((...args: Parameters<WebGL2Backend['replay']>) => {
			const [words, , from, end, , draws = true] = args;
			const waits = backend.waitForPrograms;
			drew.clear();
			replaying = true;
			try {
				replayList(...args);
			} finally {
				replaying = false;
			}
			if (!capturing) advance(replayMs);
			if (draws) checkDraws(words, from, end, waits);
		}) as WebGL2Backend['replay'];
		presenter = new Presenter(slots, renderer, createMetricsBuffer(false, 0), {});
	};

	let created = new Set<number>();
	/** The frame whose list created the newest pipeline, and the frames that a still view counts. */
	let newestCreated = 0;
	const stillFrames = new Set<number>();
	let nextId = 1;
	let frame = 0;
	/** The gap between frames, in ms: a desktop, a phone, or a phone below ten frames a second. */
	let gap = pick([16, 50, 300]);
	/** True while frames come one after another with no stop, hold, loss or waiting capture. */
	let flowing = false;
	/**
	 * The warm-ups that wait, with the frame each waits for, the frames it has waited and the
	 * pipelines it promises: those shown as it began before the first frame on screen, else all.
	 */
	let warmUps: { target: number; frames: number; pipes: number[] }[] = [];
	/** The pipelines that finished warm-ups promise, until the context is lost. */
	let promised = new Set<number>();
	/** The context of the frame taken last, or -1 before the first. */
	let takenEpoch = -1;
	/** The asks after which the next frame that waits loses its context, or 0. */
	let loseAfter = 0;

	/** Records the next frame's list into its parity's slots. */
	const record = (loadOnly: boolean, rests: boolean) => {
		frame++;
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		const create = (among: boolean) => {
			for (const [id, pipe] of pipes) {
				if (created.has(id) || pipe.among !== among) continue;
				push(G.OP_CREATE_RENDER_PIPELINE, createOperands(id, pipe.template, pipe.role));
				listed.add(programKey(pipe.template, permutationOf(pipe.template), pipe.role));
				created.add(id);
				newestCreated = frame;
			}
		};
		create(false);
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		push(G.OP_CREATE_TEXTURE, [2, 4, 4, 1, G.FORMAT_R8_UNORM, usage, 1, 1, G.VIEW_2D]);
		create(true);
		for (const [target, masks] of [
			[1, false],
			[2, true],
		] as const) {
			push(G.OP_BEGIN_RENDER_PASS, [target, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
			for (const [id, pipe] of pipes) {
				if (!pipe.shown || (pipe.kind === 'mask') !== masks) continue;
				push(G.OP_SET_PIPELINE, [id]);
				push(G.OP_DRAW, [DRAW_BASE + id, 1, 0, 0]);
			}
			push(G.OP_END_RENDER_PASS, []);
		}
		const parity = frame & 1;
		const at = parity * (1 << 14);
		heap.set(words, at / 4);
		Atomics.store(slots, Slot.DrawListAddress0 + parity, at);
		Atomics.store(slots, Slot.DrawListWords0 + parity, words.length);
		Atomics.store(slots, Slot.DrawListFrame0 + parity, frame);
		Atomics.store(slots, Slot.LoadFrame0 + parity, loadOnly ? frame : 0);
		Atomics.store(slots, Slot.FrameRest0 + parity, rests && !loadOnly ? 1 : 0);
		Atomics.store(slots, Slot.FrameEpoch0 + parity, Atomics.load(slots, Slot.GpuEpoch));
		const built = Atomics.load(slots, Slot.PipelinesBuilt);
		Atomics.store(slots, Slot.FrameBuilt0 + parity, built);
		if (!loadOnly && (built === 0 || built >= newestCreated)) stillFrames.add(frame);
	};

	/** A new context after a loss, as the recovery makes it: the next list creates every pipeline. */
	const recover = () => {
		renderer.destroy();
		lost = false;
		links = [];
		// A lost context's compiles end with it.
		compilerFree = now;
		doneAt.clear();
		Atomics.store(slots, Slot.PipelinesBuilt, 0);
		Atomics.store(slots, Slot.FramePipelinesBuilt, 0);
		Atomics.add(slots, Slot.GpuEpoch, 1);
		created = new Set();
		flowing = false;
		start();
	};

	/**
	 * A warm-up, which waits for the next frame's pipelines. Until the first frame is on screen it
	 * waits only for those that the frames wait for, and so promises the shown ones.
	 */
	const warmUp = () => {
		const early =
			((presenter as unknown as { lastPresented: Float64Array }).lastPresented[0] ?? -1) < 0;
		const promises = [...pipes].filter(([, pipe]) => !early || pipe.shown).map(([id]) => id);
		warmUps.push({ target: frame + 1, frames: 0, pipes: promises });
		log.push('warm-up');
	};

	/** Ends each warm-up whose frame the loop reports built, and takes on its promise. */
	const endWarmUps = () => {
		const built = Atomics.load(slots, Slot.FramePipelinesBuilt);
		const { queue } = backend as unknown as {
			queue: { waitingCount: number; wantedCount: number };
		};
		const queued = queue.waitingCount + queue.wantedCount;
		warmUps = warmUps.filter((warm) => {
			if (built < warm.target) return true;
			if (lost && queued > 0)
				fail(
					`a warm-up for frame ${warm.target} ended in a lost context, ${queued} programs queued`,
				);
			for (const id of warm.pipes) promised.add(id);
			return false;
		});
	};

	/** Ends warm-ups that ended before a loss, then forgets the promises that the loss breaks. */
	const loseWarmUps = () => {
		endWarmUps();
		promised = new Set();
	};

	/** Ends a frame that the loop handled: checks the compiles since the last one, and the warm-ups. */
	const endFrame = (inPlay: boolean) => {
		if (inPlay && slowCompiles > 1)
			fail(`frame ${frame} in play met ${slowCompiles} slow compiles of the queue`);
		slowCompiles = 0;
		endWarmUps();
		for (const warm of warmUps)
			if (++warm.frames > WARM_LIMIT)
				fail(`a warm-up for frame ${warm.target} still waited after ${WARM_LIMIT} frames`);
	};

	/** Records a frame and has the loop draw it, once it may. */
	const drawFrame = (loadOnly: boolean, rests = false): void => {
		record(loadOnly, rests);
		const inPlay = flowing && backend.waitForPrograms === false;
		replayMs = pick([0, 10, 30]);
		let asks = 0;
		for (;;) {
			let ready: boolean;
			try {
				ready = presenter.ready(frame);
			} catch (error) {
				fail(`frame ${frame} threw while it waited: ${error}`);
				return;
			}
			if (ready) break;
			// With background compiles, the links go on between the loop's asks.
			if (background) advance(16);
			if (++asks > ASK_LIMIT) {
				fail(`frame ${frame} still waited after ${ASK_LIMIT} asks`);
				return;
			}
			if (loseAfter > 0 && asks >= loseAfter) {
				// The context is lost while the frame waits: the loop asks on until the recovery.
				loseAfter = 0;
				loseWarmUps();
				lost = true;
				log.push(`lost after ${asks} asks`);
				// The loss event comes in a task of its own, after the loop has asked again.
				for (let k = pick([1, 3, 10]); k > 0; k--) {
					try {
						presenter.ready(frame);
					} catch (error) {
						fail(`frame ${frame} threw after its context was lost: ${error}`);
						return;
					}
					advance(16);
				}
				endWarmUps();
				recover();
				// The new context's first frame draws, as its list creates every pipeline again.
				drawFrame(loadOnly);
				return;
			}
			advance(16);
		}
		if (inPlay && !background) {
			const waits = backend as unknown as {
				queue: { wantedCount: number };
				parked: { size: number };
				awaited: { size: number };
			};
			const missing = waits.queue.wantedCount + waits.parked.size + waits.awaited.size;
			if (backend.holding && missing === 0)
				fail(`frame ${frame} in play was held, and it lacks no program`);
		}
		Atomics.store(slots, Slot.FramesTaken, frame);
		takenEpoch = Atomics.load(slots, Slot.GpuEpoch);
		try {
			presenter.draw(frame, now);
		} catch (error) {
			fail(`frame ${frame} threw while it drew: ${error}`);
			return;
		}
		endFrame(inPlay);
		advance(gap);
		flowing = true;
	};

	/** A capture through the renderer's own capture, with its waits on the test's clock. */
	const capture = async () => {
		// Until the loop takes a frame of the current context, a capture waits for the loop.
		if (takenEpoch !== Atomics.load(slots, Slot.GpuEpoch)) return;
		let settled = false;
		let error: unknown;
		// The WebGL2 renderer's capture draws the frame taken last and reads nothing of its input.
		void renderer.capture({ frame } as never).then(
			() => {
				settled = true;
			},
			(reason) => {
				settled = true;
				error = reason;
			},
		);
		let polls = 0;
		for (;;) {
			await new Promise((resolve) => setImmediate(resolve));
			if (settled) break;
			if (++polls > POLL_LIMIT) {
				fail(`a capture still waited after ${POLL_LIMIT} polls`);
				return;
			}
			advance(CAPTURE_POLL_MS);
		}
		if (error) fail(`a capture failed: ${error}`);
		// A capture that waited for builds held the frames.
		if (polls > 1) flowing = false;
	};

	/** Edits the shader of a template that a pipeline draws with, as the dev server's update does. */
	const edit = () => {
		const used = [...pipes.values()].map(({ template }) => template);
		const here = used.filter((template) => !arrivals.has(template));
		if (here.length === 0) return;
		const template = pick(here);
		const count = (edits.get(template) ?? 0) + 1;
		edits.set(template, count);
		images.setShader(template, shaderOf(template, count));
		log.push(`edit ${template}`);
	};

	/** Checks that every program draws its template's newest shader, with soft edges. */
	const checkNewest = () => {
		const { programs } = backend as unknown as {
			programs: Map<string, { source: GlslProgram }>;
		};
		for (const [id, { template, role }] of pipes) {
			const key = programKey(template, permutationOf(template), role);
			const text = programs.get(key)?.source.fragment.source ?? '';
			const what = kindOf(template) === 'pass' ? 'pass' : (role ?? 'soft');
			const newest = `// T${template} edit ${edits.get(template) ?? 0} ${what === 'clouds' ? 'clouds soft' : what}`;
			if (text !== newest) fail(`pipeline ${id} drew "${text}" at the end, not "${newest}"`);
		}
	};

	/** Adds new pipelines, at the list's front or among its commands, and names them for the log. */
	const addPipes = (count: number) => {
		const added: string[] = [];
		for (let k = 0; k < count; k++) {
			const kind = pick<Kind>(['object', 'object', 'object', 'mask', 'pass', 'late']);
			const [first, size] = {
				object: [FIRST, OBJECTS],
				mask: [MASK_FIRST, MASKS],
				pass: [PASS_FIRST, PASSES],
				late: [LATE_FIRST, LATES],
			}[kind] as [number, number];
			const template = first + Math.floor(next() * size);
			const shown = kind === 'pass' || next() < 0.6;
			const among = next() < 0.4;
			const clouds = kind === 'object' && next() < 0.3;
			const role = kind === 'mask' ? 'mask' : clouds ? 'clouds' : undefined;
			pipes.set(nextId++, { template, kind, role, shown, among });
			added.push(`${role ?? kind}${shown ? '' : ' hidden'}${among ? ' among' : ''}`);
		}
		return `+${added.join('+')}`;
	};

	const clock = spyOn(performance, 'now').mockImplementation(() => now);
	// No shader of a sequence has a fault, so the engine reports none.
	const errors = spyOn(console, 'error').mockImplementation((message) => {
		fail(`the engine logged "${message}"`);
	});
	const setTimer = spyOn(globalThis, 'setTimeout').mockImplementation(((
		run: () => void,
		ms = 0,
	) => {
		timers.set(++timerId, { at: now + ms, run });
		return timerId;
	}) as unknown as typeof setTimeout);
	const clearTimer = spyOn(globalThis, 'clearTimeout').mockImplementation(((id: number) => {
		timers.delete(id);
	}) as unknown as typeof clearTimeout);
	// A capture's replay counts apart from the frames'.
	const replayForCapture = FrameReplay.prototype.replayForCapture;
	const captureReplay = spyOn(FrameReplay.prototype, 'replayForCapture').mockImplementation(
		function (this: FrameReplay, list) {
			capturing = true;
			try {
				replayForCapture.call(this, list);
			} finally {
				capturing = false;
			}
		},
	);
	try {
		start();
		// A setup that warms its scene up before the first frame, as a sketch's setup does, and
		// sometimes loses the context while that frame waits.
		if (next() < 0.3) {
			log.push(`setup ${addPipes(2 + Math.floor(next() * 4))}`);
			warmUp();
			if (next() < 0.3) {
				loseAfter = 1 + Math.floor(next() * 5);
				log.push('lose in the next wait');
			}
		}
		for (let event = 0; event < EVENTS && !problem; event++) {
			if (next() < 0.06) edit();
			const roll = next();
			if (roll < 0.24) {
				const added = addPipes(1 + Math.floor(next() * 3));
				const loadOnly = next() < 0.3;
				log.push(`frame ${added}${loadOnly ? ' load-only' : ''}`);
				drawFrame(loadOnly);
			} else if (roll < 0.34) {
				const hidden = [...pipes.values()].filter((pipe) => !pipe.shown);
				if (hidden.length > 0) pick(hidden).shown = true;
				log.push('show');
				drawFrame(false);
			} else if (roll < 0.52) {
				const loadOnly = next() < 0.3;
				log.push(loadOnly ? 'load-only frame' : 'frame');
				drawFrame(loadOnly);
			} else if (roll < 0.57) {
				// A hold from the next frame on, as a change of preset makes.
				Atomics.store(slots, Slot.PipelineHold, frame + 1);
				flowing = false;
				log.push('hold');
			} else if (roll < 0.64) {
				log.push('capture');
				await capture();
			} else if (roll < 0.7) {
				// The frames stop for a while, as in a hidden tab.
				advance(pick([200, 1000, 5000]));
				flowing = false;
				log.push('stop');
			} else if (roll < 0.74) {
				gap = pick([16, 50, 300]);
				log.push(`gap ${gap}`);
			} else if (roll < 0.8) {
				// A still view that has accumulated its frames: the loop takes frames without drawing.
				// Only a frame like the one before it rests, so a drawn frame creates the pipelines first.
				// Content that comes just before it may still wait in the queue as the view rests.
				const count = pick([1, 3, 8, 20]);
				const added = next() < 0.5 ? ` after ${addPipes(2 + Math.floor(next() * 4))}` : '';
				log.push(`rest ${count}${added}`);
				drawFrame(false);
				for (let k = 0; k < count && !problem; k++) drawFrame(false, true);
			} else if (roll < 0.86) {
				warmUp();
			} else if (roll < 0.9) {
				log.push('lost context');
				loseWarmUps();
				recover();
			} else if (roll < 0.93) {
				loseAfter = 1 + Math.floor(next() * 5);
				log.push('lose in the next wait');
			} else {
				const loadOnly = next() < 0.5;
				log.push(loadOnly ? 'load-only frame' : 'frame');
				drawFrame(loadOnly);
			}
		}
		// Every shader file arrives, and the frames go on until every pipeline is built.
		arrive(true);
		loseAfter = 0;
		for (let k = 0; !problem; k++) {
			if (k >= DRAIN_LIMIT) {
				fail(`the builds never finished in ${DRAIN_LIMIT} frames`);
				break;
			}
			drawFrame(false);
			if (Atomics.load(slots, Slot.PipelinesBuilt) === frame && warmUps.length === 0) break;
		}
		checkNewest();
	} finally {
		captureReplay.mockRestore();
		clock.mockRestore();
		errors.mockRestore();
		setTimer.mockRestore();
		clearTimer.mockRestore();
	}
	return problem;
}

describe('the WebGL2 compile queue over random sequences', () => {
	it.each([
		['in steps', false],
		['in the background', true],
	])(
		'compiles %s, lets every wait end, and skips no draw that it must draw',
		async (_, background) => {
			const glsl = await loadGlslShaders(0);
			const one = process.env.NULL3D_QUEUE_SEED;
			const seeds = one ? [Number(one)] : [];
			if (!one) {
				const count = Number(process.env.NULL3D_QUEUE_SEEDS ?? 2000);
				for (let seed = 1; seed <= count; seed++) seeds.push(seed);
			}
			const problems: string[] = [];
			for (const seed of seeds) {
				const problem = await runSequence(seed, glsl, background as boolean);
				if (problem) problems.push(problem);
				if (problems.length >= Number(process.env.NULL3D_QUEUE_PROBLEMS ?? 3)) break;
			}
			expect(problems).toEqual([]);
		},
		scaledBudget(600_000),
	);

	// These seeds caught a frame that skipped a draw before the frames stopped waiting, when the
	// check of the builds that a frame's scene needs missed the programs of pipelines that a list
	// creates among its draws. They run whatever count of seeds the run asks for.
	it.each([
		['in steps', false],
		['in the background', true],
	])(
		'compiles %s through the sequences that caught a missed scene build',
		async (_, background) => {
			const glsl = await loadGlslShaders(0);
			const problems: string[] = [];
			for (const seed of [12, 92, 129]) {
				const problem = await runSequence(seed, glsl, background as boolean);
				if (problem) problems.push(problem);
			}
			expect(problems).toEqual([]);
		},
		scaledBudget(60_000),
	);
});
