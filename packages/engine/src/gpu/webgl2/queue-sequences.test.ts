// Seeded random sequences over the real WebGL2 backend without background compiles, the frame
// replay and the frame loop: load-only and drawn frames, new programs of objects and of passes,
// hidden objects that show later, holds, captures, frames that stop as in a hidden tab, slow
// phones, and lost contexts. After each step the test checks three properties of the compile
// queue:
//
// 1. Progress: a frame that waits draws within a bounded number of asks, and a capture's wait ends
//    within a bounded number of polls.
// 2. In play, the queue compiles at most one slow program before any drawn frame.
// 3. No frame skips a draw before a frame drawn with every pipeline built has been published, and
//    no frame skips one while the frames wait for builds.
//
// A failure names its seed and the events up to it. NULL3D_QUEUE_SEEDS sets how many seeds run,
// NULL3D_QUEUE_SEED runs one, and NULL3D_QUEUE_PROBLEMS sets how many failures it lists.
import { describe, expect, it, spyOn } from 'bun:test';
import * as G from '../../generated/gpu';
import { loadGlslShaders, type ShaderVariants } from '../../generated/shaders';
import { Presenter } from '../../render/loop';
import type { Renderer } from '../../render/renderer';
import { FrameReplay, recordCounts } from '../../render/scene-renderer';
import { controlViews, createControlBuffer, Slot } from '../../shared/control';
import { createMetricsBuffer, type FrameRecorder } from '../../shared/metrics';
import { WebGL2Backend } from './backend';

/** How long a slow and a quick compile take, in ms, as on a Mali phone. */
const SLOW_MS = 400;
const QUICK_MS = 2;
/** The asks of a waiting frame, and the polls of a capture, that a wait may take at most. */
const ASK_LIMIT = 400;
const POLL_LIMIT = 400;
/** The templates of the scene's objects and of passes that a sequence draws with. */
const OBJECT_TEMPLATES = 24;
const PASS_TEMPLATES = 4;
const EVENTS = 40;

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

const stage = { source: '', uniformBlocks: [], textures: [] };
const shader: ShaderVariants = {
	table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
};

interface Pipe {
	template: number;
	object: boolean;
	shown: boolean;
}

/** One sequence; returns a problem, or undefined when every property held. */
async function runSequence(seed: number, glsl: Awaited<ReturnType<typeof loadGlslShaders>>) {
	const next = random(seed);
	const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
	const log: string[] = [];
	let now = 1000;
	/** True while a frame replays, so the compiles that it makes count apart from the queue's. */
	let replaying = false;
	let stepCompiles = 0;
	/** The compile time of each program, by its GL object. */
	const slowness = new Map<object, number>();
	const linked: object[] = [];
	const answer = (name: string, args: unknown[]) => {
		if (name === 'createProgram') {
			const program = {};
			slowness.set(program, next() < 0.7 ? SLOW_MS : QUICK_MS);
			return program;
		}
		if (name === 'linkProgram') linked.push(args[0] as object);
		if (name === 'getProgramParameter') {
			const program = args[0] as object;
			const at = linked.indexOf(program);
			if (at >= 0) {
				// A status query waits for the program's compile, once.
				linked.splice(at, 1);
				const ms = slowness.get(program) ?? QUICK_MS;
				now += ms;
				if (!replaying && ms === SLOW_MS) stepCompiles++;
			}
			return true;
		}
		return undefined;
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
					const answered = answer(name, args);
					if (answered !== undefined) return answered;
					if (name === 'checkFramebufferStatus') return constant('FRAMEBUFFER_COMPLETE');
					if (name === 'getExtension') return null;
					if (name === 'getParameter') return 4;
					if (name === 'isContextLost') return false;
					if (name.startsWith('create')) return {};
					return null;
				};
			},
		},
	) as WebGL2RenderingContext;
	const canvas = { width: 4, height: 4 } as OffscreenCanvas;
	const memory = new ArrayBuffer(1 << 16);
	const heap = new Uint32Array(memory);
	const control = createControlBuffer(false);
	const { slots } = controlViews(control);
	Atomics.store(slots, Slot.Running, 1);

	let backend!: WebGL2Backend;
	let replay!: FrameReplay;
	let presenter!: Presenter;
	let loadOnly = false;
	let skipped = 0;
	let problem: string | undefined;
	const fail = (what: string) => {
		problem ??= `seed ${seed}: ${what}\n  events: ${log.join(', ')}`;
	};
	const start = () => {
		backend = new WebGL2Backend(gl, canvas, glsl, true, 'reversed');
		for (let k = 0; k < OBJECT_TEMPLATES; k++)
			backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST + k, {
				shader,
				pipeline: 'main',
				objects: true,
			});
		for (let k = 0; k < PASS_TEMPLATES; k++)
			backend.defineTemplate(G.TEMPLATE_CUSTOM_FIRST + OBJECT_TEMPLATES + k, {
				shader,
				pipeline: 'main',
			});
		replay = new FrameReplay(backend, { buffer: memory } as WebAssembly.Memory, control);
		const renderer = {
			prepare: (frame: number) => replay.prepare(frame),
			get building() {
				return backend.building;
			},
			get holding() {
				return backend.holding;
			},
			drawFrame: (input: { frame: number }, record: FrameRecorder) => {
				const waits = (backend as { waitForPrograms?: boolean }).waitForPrograms === true;
				backend.resetCounts();
				replaying = true;
				replay.replay(input.frame, !loadOnly);
				replaying = false;
				skipped = backend.counts.skippedDraws;
				if (skipped > 0 && Atomics.load(slots, Slot.PipelinesBuilt) === 0)
					fail(`frame ${input.frame} skipped ${skipped} draws while the built frame read 0`);
				if (skipped > 0 && waits)
					fail(`frame ${input.frame} skipped ${skipped} draws while the frames waited`);
				recordCounts(record, backend, replay);
			},
			firstFramePipelines: 0,
			finished: () => Promise.resolve(true),
			confirmLoss: () => Promise.resolve(undefined),
			resize() {},
		} as unknown as Renderer;
		presenter = new Presenter(slots, renderer, createMetricsBuffer(false, 0), {});
	};
	start();

	/** The pipelines by id, which the next list creates when `created` lacks them. */
	const pipes = new Map<number, Pipe>();
	let created = new Set<number>();
	let nextId = 1;
	let frame = 0;
	/** The gap between frames, in ms: a desktop, a phone, or a phone below ten frames a second. */
	let gap = pick([16, 50, 300]);
	/** True while frames come one after another with no stop, hold or loss between them. */
	let flowing = false;

	const drawFrame = () => {
		frame++;
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		for (const [id, pipe] of pipes) {
			if (created.has(id)) continue;
			push(G.OP_CREATE_RENDER_PIPELINE, [
				...[id, pipe.template, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
				...[0, 0],
			]);
			created.add(id);
		}
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		for (const [id, pipe] of pipes) {
			if (!pipe.shown) continue;
			push(G.OP_SET_PIPELINE, [id]);
			push(G.OP_DRAW, [3, 1, 0, 0]);
		}
		push(G.OP_END_RENDER_PASS, []);
		const at = (frame & 1) * (1 << 14);
		heap.set(words, at / 4);
		Atomics.store(slots, Slot.DrawListAddress0 + (frame & 1), at);
		Atomics.store(slots, Slot.DrawListWords0 + (frame & 1), words.length);
		Atomics.store(slots, Slot.DrawListFrame0 + (frame & 1), frame);
		const inPlay = flowing && (backend as { waitForPrograms?: boolean }).waitForPrograms === false;
		stepCompiles = 0;
		let asks = 0;
		while (!presenter.ready(frame)) {
			if (++asks > ASK_LIMIT) {
				fail(`frame ${frame} still waited after ${ASK_LIMIT} asks`);
				return;
			}
			now += 16;
		}
		if (inPlay && stepCompiles > 1)
			fail(`frame ${frame} in play met ${stepCompiles} slow compiles of the queue`);
		presenter.draw(frame, now);
		now += gap;
		flowing = true;
	};

	// A capture's wait, as `FrameReplay.builtTaken` polls: a step, then the builds that the frames
	// wait for. Then its replay of the last list, as `FrameReplay.replayForCapture` makes it, which
	// skips no draw.
	const capture = () => {
		let polls = 0;
		for (;;) {
			backend.compileStep?.();
			if (!(backend.building && backend.holding)) break;
			if (++polls > POLL_LIMIT) {
				fail(`a capture still waited after ${POLL_LIMIT} polls`);
				return;
			}
			now += 50;
		}
		if (frame === 0 || !created.size) return;
		const start = ((frame & 1) * (1 << 14)) / 4;
		const end = start + Atomics.load(slots, Slot.DrawListWords0 + (frame & 1));
		const from = backend.restStart(heap, start, end);
		const waits = (backend as { waitForPrograms?: boolean }).waitForPrograms;
		(backend as { waitForPrograms?: boolean }).waitForPrograms = true;
		backend.resetCounts();
		replaying = true;
		backend.replay(heap, new Float32Array(memory), from, end, memory);
		replaying = false;
		(backend as { waitForPrograms?: boolean }).waitForPrograms = waits;
		if (backend.counts.skippedDraws > 0)
			fail(`a capture of frame ${frame} skipped ${backend.counts.skippedDraws} draws`);
	};

	const clock = spyOn(performance, 'now').mockImplementation(() => now);
	try {
		for (let event = 0; event < EVENTS && !problem; event++) {
			const roll = next();
			if (roll < 0.3) {
				// A frame that brings new objects, shown or hidden, or a new pass.
				const count = 1 + Math.floor(next() * 3);
				const added: string[] = [];
				for (let k = 0; k < count; k++) {
					const object = next() < 0.8;
					const template = object
						? G.TEMPLATE_CUSTOM_FIRST + Math.floor(next() * OBJECT_TEMPLATES)
						: G.TEMPLATE_CUSTOM_FIRST + OBJECT_TEMPLATES + Math.floor(next() * PASS_TEMPLATES);
					const shown = !object || next() < 0.6;
					pipes.set(nextId++, { template, object, shown });
					added.push(`${object ? 'object' : 'pass'}${shown ? '' : ' hidden'}`);
				}
				loadOnly = next() < 0.3;
				log.push(`frame +${added.join('+')}${loadOnly ? ' load-only' : ''}`);
				drawFrame();
			} else if (roll < 0.45) {
				// A hidden object shows.
				const hidden = [...pipes.values()].filter((pipe) => !pipe.shown);
				if (hidden.length > 0) pick(hidden).shown = true;
				loadOnly = false;
				log.push('show');
				drawFrame();
			} else if (roll < 0.7) {
				loadOnly = next() < 0.3;
				log.push(loadOnly ? 'load-only frame' : 'frame');
				drawFrame();
			} else if (roll < 0.78) {
				// A hold from the next frame on, as a change of preset makes.
				Atomics.store(slots, Slot.PipelineHold, frame + 1);
				flowing = false;
				log.push('hold');
			} else if (roll < 0.86) {
				log.push('capture');
				capture();
			} else if (roll < 0.93) {
				// The frames stop for a while, as in a hidden tab.
				now += pick([200, 1000, 5000]);
				flowing = false;
				log.push('stop');
			} else if (roll < 0.97) {
				gap = pick([16, 50, 300]);
				log.push(`gap ${gap}`);
			} else {
				// The context is lost: a new backend starts, and the next list creates every pipeline.
				log.push('lost context');
				Atomics.store(slots, Slot.PipelinesBuilt, 0);
				Atomics.store(slots, Slot.FramePipelinesBuilt, 0);
				created = new Set();
				flowing = false;
				start();
			}
		}
	} finally {
		clock.mockRestore();
	}
	return problem;
}

describe('the WebGL2 compile queue over random sequences', () => {
	it('lets every wait end, compiles one slow program a frame in play, and skips no draw before a built frame', async () => {
		const glsl = await loadGlslShaders(0);
		const one = process.env.NULL3D_QUEUE_SEED;
		const seeds = one ? [Number(one)] : [];
		if (!one) {
			const count = Number(process.env.NULL3D_QUEUE_SEEDS ?? 2000);
			for (let seed = 1; seed <= count; seed++) seeds.push(seed);
		}
		const problems: string[] = [];
		for (const seed of seeds) {
			const problem = await runSequence(seed, glsl);
			if (problem) problems.push(problem);
			if (problems.length >= Number(process.env.NULL3D_QUEUE_PROBLEMS ?? 3)) break;
		}
		expect(problems).toEqual([]);
	}, 600_000);
});
