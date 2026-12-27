// Tests of the rule of the WebGL2 compile queue of a context without background compiles, with
// the real backend and frame replay: only a program of the scene's objects waits in the queue;
// while the frames wait for builds, no frame skips a draw; a slow compile holds at most one frame;
// and the frame builder reads a built frame other than 0 before any frame skips a draw.
import { describe, expect, it, spyOn } from 'bun:test';
import * as G from '../../generated/gpu';
import {
	type DeviceShaders,
	type FirstUseShaders,
	loadGlslShaders,
	type ShaderVariants,
} from '../../generated/shaders';
import { Presenter } from '../../render/loop';
import type { Renderer } from '../../render/renderer';
import { FrameReplay, recordCounts } from '../../render/scene-renderer';
import { controlViews, createControlBuffer, Slot } from '../../shared/control';
import { type CustomShader, ImageTable } from '../../shared/images';
import { createMetricsBuffer, type FrameRecorder } from '../../shared/metrics';
import { type DeviceShaderSet, loadError } from '../device-shaders';
import type { ListedCommand, PipelineList } from '../early-builds';
import { WebGL2Backend } from './backend';

/** A WebGL2 context without extensions that lists its calls; every program links. */
function fakeContext(answer: (name: string, args: unknown[]) => unknown = () => undefined) {
	const calls: string[] = [];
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
					const answered = answer(name, args);
					if (answered !== undefined) return answered;
					if (name === 'checkFramebufferStatus') return constant('FRAMEBUFFER_COMPLETE');
					if (name === 'getExtension') return null;
					if (name === 'getParameter') return 4;
					if (name === 'getProgramParameter') return true;
					if (name === 'isContextLost') return false;
					if (name.startsWith('create')) return {};
					return null;
				};
			},
		},
	);
	return { gl: gl as WebGL2RenderingContext, calls };
}

const stage = { source: '', uniformBlocks: [], textures: [] };
const shader: ShaderVariants = {
	table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
};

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

function pipelineOperands(id: number, template: number): number[] {
	return [id, template, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL, 0, 0];
}

/** A list that creates `created` at its front and draws with each pipeline of `drawn`. */
function frameList(created: [number, number][], drawn: number[]): number[] {
	const words: number[] = [];
	const push = (op: number, operands: number[]) =>
		words.push(op | ((operands.length + 1) << 8), ...operands);
	for (const [id, template] of created)
		push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(id, template));
	const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
	push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
	push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
	for (const id of drawn) {
		push(G.OP_SET_PIPELINE, [id]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
	}
	push(G.OP_END_RENDER_PASS, []);
	return words;
}

/**
 * A backend with a compile queue: `queued` programs wait, `wanted` of them a prepared frame draws
 * with. `stepAfterReplay` makes the next read of `building` after a replay run a step that empties
 * the queue.
 */
function queueBackend() {
	const backend = {
		queued: 0,
		wanted: 0,
		stepAfterReplay: false,
		bringOnPrepare: 0,
		waitForPrograms: true as boolean | undefined,
		skipped: 0,
		joins: { onFailed: undefined as unknown },
		readSink: undefined as unknown,
		counts: {
			uploadBytes: 0,
			drawCalls: 0,
			pipelines: 0,
			skippedDraws: 0,
			objects: 0,
			triangles: 0,
			instances: 0,
		},
		gpuMemory: { bytes: 0 },
		get building(): boolean {
			if (backend.stepAfterReplay) {
				backend.stepAfterReplay = false;
				backend.queued = 0;
				backend.wanted = 0;
			}
			return backend.queued > 0;
		},
		get holding(): boolean {
			return backend.wanted > 0;
		},
		get pendingBuilds(): number {
			return backend.queued;
		},
		get buildsCompiling(): number {
			return backend.queued;
		},
		// Every queued program is the scene's own: none builds ahead for another preset.
		holdAhead: false,
		aheadUnbuilt: 0,
		aheadWaiting: () => 0,
		waitsFor: () => backend.queued > 0,
		prepare(_words: Uint32Array, start: number) {
			// New content's programs join the queue, and the list draws with them.
			backend.queued += backend.bringOnPrepare;
			backend.wanted += backend.bringOnPrepare;
			backend.bringOnPrepare = 0;
			return start + 1;
		},
		restStart(_words: Uint32Array, start: number) {
			return start + 1;
		},
		replay() {
			// A draw whose program still waits skips unless the frames wait for builds.
			if (backend.wanted > 0 && !backend.waitForPrograms) backend.skipped++;
		},
		buildEarly() {},
		takeListing() {
			return undefined;
		},
		resetCounts() {},
	};
	return backend;
}

describe('the WebGL2 compile queue', () => {
	it("compiles no program of the scene's objects from a stored list before a frame draws with it, as on a first visit", async () => {
		const { gl, calls } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const first = G.TEMPLATE_CUSTOM_FIRST;
		const count = 8;
		for (let k = 0; k < count; k++)
			backend.defineTemplate(first + k, { shader, pipeline: 'main', objects: true });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		// The page's stored list: every pipeline that the last start's first frame created, of which
		// that frame drew with few. On a phone without background compiles, each compile here waits
		// in Chrome's GPU process ahead of the first frame's first status query.
		const list: number[] = [];
		for (let k = 0; k < count; k++)
			list.push(G.OP_CREATE_RENDER_PIPELINE, ...pipelineOperands(0, first + k).slice(1));
		const before = links();
		backend.buildEarly(earlyList(...list));
		expect(links() - before).toBe(0);
	});

	it('builds ahead the mask program of a mask pipeline that a list creates among its draws', async () => {
		let now = 1000;
		const { gl, calls } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const template = G.TEMPLATE_CUSTOM_FIRST;
		backend.defineTemplate(template, { shader, pipeline: 'main', objects: true });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_R8_UNORM, usage, 1, 1, G.VIEW_2D]);
		// The pipeline comes after other commands and draws into an `r8unorm` target.
		push(G.OP_CREATE_RENDER_PIPELINE, [
			...[4, template, 0, G.FORMAT_R8_UNORM, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
			...[0, 0],
		]);
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		push(G.OP_SET_PIPELINE, [4]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		const clock = spyOn(performance, 'now').mockImplementation(() => (now += 1));
		try {
			const from = backend.prepare(list, 0, list.length);
			expect(backend.pendingBuilds).toBe(1);
			// The program that waits is the one that the pipeline draws with: its draw compiles it,
			// and no other program is left to build.
			const before = links();
			backend.resetCounts();
			backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
			expect(links()).toBe(before + 1);
			expect(backend.counts.skippedDraws).toBe(0);
			expect(backend.pendingBuilds).toBe(0);
		} finally {
			clock.mockRestore();
		}
	});

	it('keeps the frames waiting after a load-only frame, so the first drawn frame skips no draw', async () => {
		const { gl } = fakeContext();
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const [a, b] = [G.TEMPLATE_CUSTOM_FIRST, G.TEMPLATE_CUSTOM_FIRST + 1];
		backend.defineTemplate(a, { shader, pipeline: 'main', objects: true });
		backend.defineTemplate(b, { shader, pipeline: 'main', objects: true });
		const memory = new ArrayBuffer(8192);
		const control = createControlBuffer(false);
		const { slots } = controlViews(control);
		const replay = new FrameReplay(backend, { buffer: memory } as WebAssembly.Memory, control);
		const heap = new Uint32Array(memory);
		const place = (frame: number, words: number[], at: number) => {
			heap.set(words, at / 4);
			Atomics.store(slots, Slot.DrawListAddress0 + (frame & 1), at);
			Atomics.store(slots, Slot.DrawListWords0 + (frame & 1), words.length);
			Atomics.store(slots, Slot.DrawListFrame0 + (frame & 1), frame);
		};
		let now = 1000;
		const clock = spyOn(performance, 'now').mockImplementation(() => (now += 1));
		try {
			// Frame 1 is a load-only frame of the start: it creates and draws pipeline 4.
			place(1, frameList([[4, a]], [4]), 0);
			for (let k = 0; k < 20 && !replay.prepare(1); k++) now += 200;
			expect(replay.prepare(1)).toBe(true);
			replay.replay(1, false);
			// Frame 2 is the first frame that draws. Its list brings pipeline 5.
			place(2, frameList([[5, b]], [4, 5]), 4096);
			// The frame waits for its new program, and its wait ends once the program compiles.
			let ready = false;
			for (let k = 0; k < 50 && !ready; k++) {
				ready = replay.prepare(2);
				if (!ready) now += 200;
			}
			expect(ready).toBe(true);
			backend.resetCounts();
			replay.replay(2, true);
			// No frame has drawn yet, so the first drawn frame skips no draw.
			expect(backend.counts.skippedDraws).toBe(0);
		} finally {
			clock.mockRestore();
		}
	});

	it('compiles at most one slow program of the queue for each frame that a loop draws', async () => {
		let now = 1000;
		// Each compile takes far longer than a step's budget, as on a Mali phone.
		const { gl, calls } = fakeContext((name) => {
			if (name === 'getProgramParameter') now += 400;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const first = G.TEMPLATE_CUSTOM_FIRST;
		const hidden = 6;
		for (let k = 0; k <= hidden; k++)
			backend.defineTemplate(first + k, { shader, pipeline: 'main', objects: true });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		const created: [number, number][] = [];
		for (let k = 0; k <= hidden; k++) created.push([4 + k, first + k]);
		// The list draws with one pipeline; the others belong to hidden objects and wait in the queue.
		const list = new Uint32Array(frameList(created, [4]));
		const floats = new Float32Array(list.buffer);
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			const from = backend.prepare(list, 0, list.length);
			// The first frame: its own program compiles, then it draws.
			while (backend.building && backend.holding) now += 200;
			backend.replay(list, floats, from, list.length, new ArrayBuffer(64));
			backend.waitForPrograms = false;
			now += 100;
			// One loop turn as the presenter and the renderer make it: the frame replay takes a step of
			// the queue before the frame, `ready` reads `building`, the replay draws (taking a frame's
			// time on the phone), and later reads of `building` follow it in the same task.
			const turn = () => {
				const before = links();
				backend.compileStep();
				void backend.building;
				now += 30;
				backend.replay(list, floats, from, list.length, new ArrayBuffer(64));
				void backend.building;
				void backend.building;
				now += 5;
				return links() - before;
			};
			const perTurn = [turn(), turn(), turn()];
			expect(perTurn).toEqual([1, 1, 1]);
		} finally {
			clock.mockRestore();
		}
	});
	it('takes one slow compile per frame in play on a phone that draws fewer than ten frames a second', async () => {
		let now = 1000;
		// Each compile takes 400 ms, as on a Mali phone.
		const { gl, calls } = fakeContext((name) => {
			if (name === 'getProgramParameter') now += 400;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const first = G.TEMPLATE_CUSTOM_FIRST;
		for (let k = 0; k < 6; k++)
			backend.defineTemplate(first + k, { shader, pipeline: 'main', objects: true });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			const start = new Uint32Array(frameList([[4, first]], [4]));
			const from = backend.prepare(start, 0, start.length);
			while (backend.building && backend.holding) now += 200;
			backend.replay(
				start,
				new Float32Array(start.buffer),
				from,
				start.length,
				new ArrayBuffer(64),
			);
			// The start's wait has ended. New content shows five new programs at once.
			backend.waitForPrograms = false;
			const created: [number, number][] = [];
			for (let k = 1; k < 6; k++) created.push([4 + k, first + k]);
			const shown = new Uint32Array(frameList(created, [4, 5, 6, 7, 8, 9]));
			const at = backend.prepare(shown, 0, shown.length);
			backend.replay(shown, new Float32Array(shown.buffer), at, shown.length, new ArrayBuffer(64));
			// The phone draws a frame every 300 ms, as Creek does at Low on a Pixel 7.
			now += 300;
			const before = links();
			backend.compileStep();
			expect(links() - before).toBe(1);
		} finally {
			clock.mockRestore();
		}
	});

	it('publishes a built frame before the first frame that skips a draw, with the real backend', async () => {
		let now = 1000;
		const { gl } = fakeContext((name) => {
			if (name === 'getProgramParameter') now += 5;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const [a, hidden, b] = [0, 1, 2].map((k) => G.TEMPLATE_CUSTOM_FIRST + k) as [
			number,
			number,
			number,
		];
		for (const template of [a, hidden, b])
			backend.defineTemplate(template, { shader, pipeline: 'main', objects: true });
		const memory = new ArrayBuffer(16384);
		const control = createControlBuffer(false);
		const { slots } = controlViews(control);
		Atomics.store(slots, Slot.Running, 1);
		const replay = new FrameReplay(backend, { buffer: memory } as WebAssembly.Memory, control);
		const heap = new Uint32Array(memory);
		const place = (frame: number, words: number[]) => {
			const at = (frame & 1) * 8192;
			heap.set(words, at / 4);
			Atomics.store(slots, Slot.DrawListAddress0 + (frame & 1), at);
			Atomics.store(slots, Slot.DrawListWords0 + (frame & 1), words.length);
			Atomics.store(slots, Slot.DrawListFrame0 + (frame & 1), frame);
		};
		let skipped = 0;
		const renderer = {
			prepare: (frame: number) => replay.prepare(frame),
			get building() {
				return backend.building;
			},
			get holding() {
				return backend.holding;
			},
			drawFrame: (input: { frame: number }, record: FrameRecorder) => {
				now += 30;
				replay.replay(input.frame);
				skipped += backend.counts.skippedDraws;
				if (backend.counts.skippedDraws > 0)
					skippedWith.push(Atomics.load(slots, Slot.PipelinesBuilt));
				recordCounts(record, backend, replay);
			},
			firstFramePipelines: 0,
			finished: () => Promise.resolve(true),
			confirmLoss: () => Promise.resolve(undefined),
			resize() {},
		} as unknown as Renderer;
		const skippedWith: number[] = [];
		const presenter = new Presenter(slots, renderer, createMetricsBuffer(false, 0), {});
		const clock = spyOn(performance, 'now').mockImplementation(() => (now += 1));
		const drawFrame = (frame: number, words: number[]) => {
			place(frame, words);
			for (let k = 0; k < 50 && !presenter.ready(frame); k++) now += 200;
			presenter.draw(frame, now);
			now += 16;
		};
		try {
			drawFrame(
				1,
				frameList(
					[
						[4, a],
						[5, hidden],
					],
					[4],
				),
			);
			// Frames go on until the hidden program has compiled and the frames stop waiting.
			for (let f = 2; f < 6; f++) drawFrame(f, frameList([], [4]));
			expect(backend.waitForPrograms).toBe(false);
			// New content then waits its turn, and its draw skips.
			drawFrame(6, frameList([[6, b]], [4, 6]));
			expect(skipped).toBeGreaterThan(0);
			// Every frame that skipped a draw was preceded by a published built frame.
			expect(skippedWith.every((built) => built !== 0)).toBe(true);
		} finally {
			clock.mockRestore();
		}
	});

	it('compiles every program that a waiting frame draws with in one step, and one a frame in play or at rest', async () => {
		let now = 1000;
		const { gl, calls } = fakeContext((name) => {
			if (name === 'getProgramParameter') now += 400;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const first = G.TEMPLATE_CUSTOM_FIRST;
		for (let k = 0; k < 7; k++)
			backend.defineTemplate(first + k, { shader, pipeline: 'main', objects: true });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			// The first frame waits for its three programs: one step before it compiles them all.
			const start = new Uint32Array(
				frameList(
					[
						[4, first],
						[5, first + 1],
						[6, first + 2],
					],
					[4, 5, 6],
				),
			);
			const from = backend.prepare(start, 0, start.length);
			let before = links();
			backend.compileStep();
			expect(links() - before).toBe(3);
			expect(backend.holding).toBe(false);
			backend.replay(
				start,
				new Float32Array(start.buffer),
				from,
				start.length,
				new ArrayBuffer(64),
			);
			backend.waitForPrograms = false;
			// In play, four new programs show at once: the step before each frame compiles one.
			const shown = new Uint32Array(
				frameList(
					[
						[7, first + 3],
						[8, first + 4],
						[9, first + 5],
						[10, first + 6],
					],
					[7, 8, 9, 10],
				),
			);
			const at = backend.prepare(shown, 0, shown.length);
			backend.replay(shown, new Float32Array(shown.buffer), at, shown.length, new ArrayBuffer(64));
			now += 300;
			before = links();
			backend.compileStep();
			expect(links() - before).toBe(1);
			// No frame replays after that step for a while, as in a resting view: the frames are
			// held, but in play they wait for none of these, so a step still compiles one.
			now += 200;
			before = links();
			backend.compileStep();
			expect(links() - before).toBe(1);
			// A hold makes the frames wait: the next step compiles the rest together.
			backend.waitForPrograms = true;
			now += 200;
			before = links();
			backend.compileStep();
			expect(links() - before).toBe(2);
			expect(backend.building).toBe(false);
		} finally {
			clock.mockRestore();
		}
	});

	it("starts the first frame's programs together while its late shader files download, the late ones together once they arrive, and particles with a map need none", async () => {
		let now = 1000;
		const { gl, calls } = fakeContext((name) => {
			if (name === 'getProgramParameter') now += 400;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const images = new ImageTable();
		const particles = { particle_map: shader };
		const shaders = { ...(await loadGlslShaders(0)), ...particles } as unknown as DeviceShaders;
		const backend = new WebGL2Backend(gl, canvas, shaders, true, 'reversed', images);
		backend.moreShaders = { shaders, ready: () => true } as unknown as DeviceShaderSet;
		// The particles' file arrives during the start: the build of particles with a map compiles.
		backend.precompile(['particles'], particles as unknown as FirstUseShaders);
		const front = G.TEMPLATE_CUSTOM_FIRST;
		const among = front + 1;
		const lateFront = front + 2;
		const lateAmong = front + 3;
		for (const template of [front, among])
			backend.defineTemplate(template, { shader, pipeline: 'main', objects: true });
		// The two late materials' shaders come in files that arrive after the list.
		const custom = { variants: shader, locations: [], textures: 0 } as unknown as CustomShader;
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(4, front));
		push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(5, lateFront));
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		// Two pipelines come among the list's other commands, one of them with a late shader.
		push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(6, among));
		push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(7, lateAmong));
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		for (const id of [4, 5, 6, 7]) {
			push(G.OP_SET_PIPELINE, [id]);
			push(G.OP_DRAW, [3, 1, 0, 0]);
		}
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			const early = links();
			const from = backend.prepare(list, 0, list.length);
			// While two files that the frame needs download, one step starts the two programs whose
			// shaders are here and waits for neither, and the frame goes on waiting.
			const startsTogether = (count: number, step: () => void) => {
				const start = calls.length;
				step();
				const made = calls.slice(start);
				expect(made.filter((name) => name === 'linkProgram').length).toBe(count);
				expect(made).not.toContain('getProgramParameter');
			};
			now += 400;
			startsTogether(2, () => backend.compileStep());
			expect(backend.building).toBe(true);
			expect(backend.holding).toBe(true);
			images.setShader(lateFront, custom);
			images.setShader(lateAmong, custom);
			// Once the files arrive, the next step starts both late programs, again waiting for neither.
			now += 400;
			startsTogether(2, () => expect(backend.building).toBe(false));
			// The frame draws every pipeline with no compile of its own.
			backend.resetCounts();
			backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
			expect(links()).toBe(early + 4);
			expect(backend.counts.skippedDraws).toBe(0);
			// Particles whose map turned live while the frame waited come in a newer list, after the
			// step: their program compiled as their file arrived, so the frame waits for no compile.
			const later: number[] = [];
			const add = (op: number, operands: number[]) =>
				later.push(op | ((operands.length + 1) << 8), ...operands);
			add(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(8, G.TEMPLATE_PARTICLE_MAP));
			add(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
			add(G.OP_SET_PIPELINE, [8]);
			add(G.OP_END_RENDER_PASS, []);
			const next = new Uint32Array(later);
			const at = backend.prepare(next, 0, next.length);
			expect(backend.building).toBe(false);
			backend.replay(next, new Float32Array(next.buffer), at, next.length, new ArrayBuffer(64));
			expect(links()).toBe(early + 4);
		} finally {
			clock.mockRestore();
		}
	});

	for (const where of ['front', 'among'] as const)
		it(`starts the first frame's other programs in one step once a file that it waits for fails to load (${where})`, async () => {
			let now = 1000;
			const { gl, calls } = fakeContext((name) => {
				if (name === 'getProgramParameter') now += 400;
				return undefined;
			});
			const canvas = { width: 4, height: 4 } as OffscreenCanvas;
			const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
			const failing: ShaderVariants = {
				table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
			};
			let failed = false;
			backend.moreShaders = {
				ready: (variants: ShaderVariants) => {
					if (variants !== failing) return true;
					if (failed) throw loadError('the shaders that a pipeline needs', new Error('404'));
					return false;
				},
			} as unknown as DeviceShaderSet;
			const a = G.TEMPLATE_CUSTOM_FIRST;
			const b = a + 1;
			const bad = a + 2;
			backend.defineTemplate(a, { shader, pipeline: 'main', objects: true });
			backend.defineTemplate(b, { shader, pipeline: 'main', objects: true });
			backend.defineTemplate(bad, { shader: failing, pipeline: 'main', objects: true });
			const words: number[] = [];
			const push = (op: number, operands: number[]) =>
				words.push(op | ((operands.length + 1) << 8), ...operands);
			push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(4, a));
			if (where === 'front') push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(6, bad));
			const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
			push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
			push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(5, b));
			if (where === 'among') push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(6, bad));
			push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
			for (const id of [4, 5, 6]) {
				push(G.OP_SET_PIPELINE, [id]);
				push(G.OP_DRAW, [3, 1, 0, 0]);
			}
			push(G.OP_END_RENDER_PASS, []);
			const list = new Uint32Array(words);
			const links = () => calls.filter((name) => name === 'linkProgram').length;
			const clock = spyOn(performance, 'now').mockImplementation(() => now);
			const warn = spyOn(console, 'warn').mockImplementation(() => {});
			const error = spyOn(console, 'error').mockImplementation(() => {});
			try {
				const early = links();
				const from = backend.prepare(list, 0, list.length);
				// While the file is due, one step starts the two programs whose shaders are here.
				now += 400;
				const start = calls.length;
				backend.compileStep();
				const step = calls.slice(start);
				const waitingBefore = backend.building;
				failed = true;
				now += 400;
				let building = backend.building;
				for (let k = 0; k < 8 && building; k++) {
					now += 400;
					backend.compileStep();
					building = backend.building;
				}
				backend.resetCounts();
				backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
				// Once the file fails, the frame stops waiting, and only the failed pipeline's draw skips.
				expect({
					waitingBefore,
					stepLinks: step.filter((name) => name === 'linkProgram').length,
					waitsInStep: step.includes('getProgramParameter'),
					building,
					links: links() - early,
					skipped: backend.counts.skippedDraws,
				}).toEqual({
					waitingBefore: true,
					stepLinks: 2,
					waitsInStep: false,
					building: false,
					links: 2,
					skipped: 1,
				});
			} finally {
				clock.mockRestore();
				warn.mockRestore();
				error.mockRestore();
			}
		});

	it("starts the waiting frame's programs while builds are held, so the hold, which waits for a frame, ends", async () => {
		let now = 1000;
		const { gl, calls } = fakeContext((name) => {
			if (name === 'getProgramParameter') now += 400;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const [a, b] = [G.TEMPLATE_CUSTOM_FIRST, G.TEMPLATE_CUSTOM_FIRST + 1];
		backend.defineTemplate(a, { shader, pipeline: 'main', objects: true });
		backend.defineTemplate(b, { shader, pipeline: 'main', objects: true });
		const links = () => calls.filter((name) => name === 'linkProgram').length;
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			// A hold waits for a frame on screen to finish: a pipeline that a list asks for then waits
			// parked, by choice and not for a file, while the frame's own program waits in the queue.
			const first = new Uint32Array(frameList([[4, a]], [4]));
			backend.prepare(first, 0, first.length);
			backend.holdBuilds = true;
			const held = new Uint32Array(frameList([[5, b]], [4]));
			backend.prepare(held, 0, held.length);
			const before = links();
			now += 400;
			backend.compileStep();
			// The waiting frame's program compiles, so the frame comes and the hold can end.
			expect(links()).toBe(before + 1);
			expect(backend.holding).toBe(true);
			backend.holdBuilds = false;
			expect(backend.building).toBe(true);
		} finally {
			clock.mockRestore();
		}
	});

	it("starts a waiting frame's programs together after a load-only frame too", async () => {
		let now = 1000;
		const { gl, calls } = fakeContext((name) => {
			if (name === 'getProgramParameter') now += 400;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const [a, b, c] = [0, 1, 2].map((k) => G.TEMPLATE_CUSTOM_FIRST + k) as [number, number, number];
		for (const template of [a, b, c])
			backend.defineTemplate(template, { shader, pipeline: 'main', objects: true });
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			// A load-only frame of the start replays once its program has compiled.
			const loads = new Uint32Array(frameList([[4, a]], [4]));
			const from = backend.prepare(loads, 0, loads.length);
			backend.compileStep();
			backend.replay(
				loads,
				new Float32Array(loads.buffer),
				from,
				loads.length,
				new ArrayBuffer(64),
				false,
			);
			// The next frame, which the frames still wait for, brings two programs: the step before
			// it starts both and waits for neither.
			const next = new Uint32Array(
				frameList(
					[
						[5, b],
						[6, c],
					],
					[4, 5, 6],
				),
			);
			backend.prepare(next, 0, next.length);
			now += 16;
			const start = calls.length;
			backend.compileStep();
			const step = calls.slice(start);
			expect(step.filter((name) => name === 'linkProgram').length).toBe(2);
			expect(step).not.toContain('getProgramParameter');
		} finally {
			clock.mockRestore();
		}
	});

	it('on a normal network, compiles the late first-frame programs together in the next step and none at its draw', async () => {
		let now = 1000;
		let arrived = false;
		let started = false;
		const { gl, calls } = fakeContext((name) => {
			if (name === 'getProgramParameter') now += 400;
			// The late files arrive while the browser links the frame's first programs.
			if (name === 'linkProgram' && started) arrived = true;
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const late: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		const late2: ShaderVariants = {
			table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
		};
		backend.moreShaders = {
			ready: (variants: ShaderVariants) =>
				variants === late || variants === late2 ? arrived : true,
		} as unknown as DeviceShaderSet;
		const a = G.TEMPLATE_CUSTOM_FIRST;
		const [b, lateFront, lateAmong] = [a + 1, a + 2, a + 3];
		backend.defineTemplate(a, { shader, pipeline: 'main', objects: true });
		backend.defineTemplate(b, { shader, pipeline: 'main', objects: true });
		backend.defineTemplate(lateFront, { shader: late, pipeline: 'main', objects: true });
		backend.defineTemplate(lateAmong, { shader: late2, pipeline: 'main', objects: true });
		const words: number[] = [];
		const push = (op: number, operands: number[]) =>
			words.push(op | ((operands.length + 1) << 8), ...operands);
		push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(4, a));
		push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(5, lateFront));
		const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
		push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
		push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(6, b));
		push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(7, lateAmong));
		push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
		for (const id of [4, 5, 6, 7]) {
			push(G.OP_SET_PIPELINE, [id]);
			push(G.OP_DRAW, [3, 1, 0, 0]);
		}
		push(G.OP_END_RENDER_PASS, []);
		const list = new Uint32Array(words);
		const linksIn = (from: number) =>
			calls.slice(from).filter((name) => name === 'linkProgram').length;
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			const from = backend.prepare(list, 0, list.length);
			started = true;
			// The loop asks before each frame: a step, then whether the frame may draw.
			const steps: number[] = [];
			let asks = 0;
			for (; asks < 10; asks++) {
				now += 16;
				const at = calls.length;
				backend.compileStep();
				const waiting = backend.building && backend.holding;
				steps.push(linksIn(at));
				if (!waiting) break;
			}
			const beforeDraw = calls.length;
			backend.resetCounts();
			backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
			expect({
				steps,
				atDraw: linksIn(beforeDraw),
				skipped: backend.counts.skippedDraws,
			}).toEqual({ steps: [2, 2], atDraw: 0, skipped: 0 });
		} finally {
			clock.mockRestore();
		}
	});

	it('names a frame before any frame may skip a draw', () => {
		const control = createControlBuffer(false);
		const { slots } = controlViews(control);
		Atomics.store(slots, Slot.Running, 1);
		const memory = { buffer: new ArrayBuffer(4096) } as WebAssembly.Memory;
		for (const parity of [0, 1]) {
			Atomics.store(slots, Slot.DrawListAddress0 + parity, 400 + parity * 400);
			Atomics.store(slots, Slot.DrawListWords0 + parity, 10);
		}
		new Uint32Array(memory.buffer).fill(1);
		const backend = queueBackend();
		const replay = new FrameReplay(backend as never, memory, control);
		const renderer = {
			prepare: (frame: number) => replay.prepare(frame),
			get building() {
				return backend.building;
			},
			get holding() {
				return backend.holding;
			},
			drawFrame: (input: { frame: number }) => replay.replay(input.frame),
			firstFramePipelines: 0,
			finished: () => Promise.resolve(true),
			confirmLoss: () => Promise.resolve(undefined),
			resize() {},
		} as unknown as Renderer;
		const presenter = new Presenter(slots, renderer, createMetricsBuffer(false, 0), {});
		// The start: one program that no frame draws with waits in the queue, so no frame is built.
		backend.queued = 1;
		expect(presenter.ready(1)).toBe(true);
		// A step that runs at a read after the frame's replay empties the queue.
		backend.stepAfterReplay = true;
		presenter.draw(1, 16);
		// The next frame brings new content, whose program waits its turn. Its list was recorded
		// while the frame builder read 0, which counts every pipeline as built, so it may skip no
		// draw: it waits, and a kept result, such as a probe's capture, never lacks a draw.
		backend.bringOnPrepare = 1;
		expect(presenter.ready(2)).toBe(false);
		// The frame before it drew with every pipeline built, and the frame builder hears of it,
		// so the frames after it may draw while the program builds.
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(1);
	});
});
