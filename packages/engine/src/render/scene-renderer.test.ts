import { describe, expect, it, spyOn } from 'bun:test';
import { OP_CREATE_RENDER_PIPELINE } from '../generated/gpu';
import type { PipelineList } from '../gpu/early-builds';
import { JoinedBuilds } from '../gpu/effect-join';
import { GpuMemory } from '../gpu/memory';
import {
	BEFORE_LOAD_FRAMES,
	controlViews,
	createControlBuffer,
	nextFrame,
	Slot,
} from '../shared/control';
import {
	createMetricsBuffer,
	FrameRecorder,
	MemoryFigure,
	MetricsReader,
	memoryFigures,
	Role,
	sampleFrames,
} from '../shared/metrics';
import {
	BUILD_WAIT_LIMIT_MS,
	FrameReplay,
	figuresUncounted,
	recordCounts,
	STOPPED_WAIT_MS,
} from './scene-renderer';

/**
 * A backend whose pipelines build while `building` is true, and the frames wait for all of them,
 * and whose lists draw with a pipeline that still builds while `drawsWithBuilding` is true as well.
 * Each list it prepares is seen with one pipeline op at its front, and each list it scans holds
 * three, so a list that the sketch records again after a prepare moves its draw section. It lists
 * where each list it prepared starts, whether that list built ahead, and where each replay started.
 */
/** A pipeline list that the fake backend lists. */
const LISTED: PipelineList = {
	commands: [{ op: OP_CREATE_RENDER_PIPELINE, template: 1, operands: [0, 1, 2, 1, 0, 3, 0, 0] }],
};

function fakeBackend() {
	return {
		building: false,
		drawsWithBuilding: true,
		get holding(): boolean {
			return this.building;
		},
		pendingBuilds: 0,
		replaced: 0,
		holdBuilds: false,
		holdAhead: false,
		aheadUnbuilt: 0,
		waiting: 0,
		aheadWaiting() {
			return this.waiting;
		},
		buildsCompiling: 0,
		replayed: 0,
		prepared: [] as number[],
		preparedAhead: [] as boolean[],
		preparedFor: [] as number[],
		replayedFrom: [] as number[],
		drawFlags: [] as boolean[],
		counts: {
			uploadBytes: 0,
			drawCalls: 0,
			pipelines: 0,
			skippedDraws: 0,
			objects: 0,
			triangles: 0,
			instances: 0,
		},
		prepare(_words: Uint32Array, start: number, _end: number, ahead = false, preset = -1) {
			this.prepared.push(start);
			this.preparedAhead.push(ahead);
			this.preparedFor.push(preset);
			return start + 1;
		},
		restStart(_words: Uint32Array, start: number) {
			return start + 3;
		},
		waitsFor() {
			return this.building && this.drawsWithBuilding;
		},
		replay(
			_words: Uint32Array,
			_floats: Float32Array,
			from: number,
			_end: number,
			_memory: ArrayBufferLike,
			draws = true,
		) {
			this.replayed++;
			this.replayedFrom.push(from);
			this.drawFlags.push(draws);
		},
		resetCounts() {},
		gpuMemory: new GpuMemory(),
		joins: new JoinedBuilds(new Map()),
		readSink: undefined,
		early: [] as PipelineList[],
		lostBuilds: [] as number[],
		listings: 0,
		buildEarly(list: PipelineList) {
			this.early.push(list);
		},
		takeListing() {
			this.listings++;
			return this.listings === 1 ? { pipelines: 1, list: LISTED } : undefined;
		},
	};
}

function setup() {
	const control = createControlBuffer(false);
	const { slots } = controlViews(control);
	const backend = fakeBackend();
	const memory = new WebAssembly.Memory({ initial: 1 });
	const replay = new FrameReplay(backend, memory, control);
	return { slots, backend, replay, words: new Uint32Array(memory.buffer) };
}

describe('FrameReplay', () => {
	it('tells the backend of an earlier stall before it asks for the hidden draws', () => {
		const control = createControlBuffer(false);
		Atomics.store(controlViews(control).slots, Slot.BuildsAheadStall, 1);
		const heard: string[] = [];
		const backend = {
			...fakeBackend(),
			watchStall: (slots: Int32Array) => {
				heard.push(`stall ${Atomics.load(slots, Slot.BuildsAheadStall)}`);
			},
			startWarm: () => {
				heard.push('hidden draws');
			},
		};
		new FrameReplay(backend, new WebAssembly.Memory({ initial: 1 }), control);
		expect(heard).toEqual(['stall 1', 'hidden draws']);
	});

	it('gives the sketch thread every joined shader that failed in one step, in a place of its own', () => {
		const { slots, backend, replay } = setup();
		const places = () => slots.subarray(Slot.JoinFailed0, Slot.JoinFailed7 + 1);
		for (let template = 130; template < 140; template++) backend.joins.onFailed(template);
		expect(Array.from(places())).toEqual([130, 131, 132, 133, 134, 135, 136, 137]);
		// The sketch thread takes them, and the next frame brings those that found no free place.
		places().fill(0);
		replay.publishBuilds(0);
		expect(Array.from(places())).toEqual([138, 139, 0, 0, 0, 0, 0, 0]);
		places().fill(0);
		replay.publishBuilds(0);
		expect(Array.from(places())).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
	});

	it('tells the sketch thread of each pipeline that can never be built before it says that none builds', () => {
		const { slots, backend, replay } = setup();
		const places = () => slots.subarray(Slot.PipelineLost0, Slot.PipelinesLostWaiting + 1);
		// The last builds fail as the replay asks whether one still builds.
		Object.defineProperty(backend, 'building', {
			get() {
				if (backend.lostBuilds.length === 0 && Atomics.load(slots, Slot.PipelineLost0) === 0)
					for (let id = 30; id < 40; id++) backend.lostBuilds.push(id);
				return false;
			},
		});
		expect(replay.building).toBe(false);
		expect(Array.from(places())).toEqual([30, 31, 32, 33, 34, 35, 36, 37, 2]);
		places().fill(0, 1, 8);
		expect(replay.building).toBe(false);
		expect(Array.from(places())).toEqual([30, 38, 39, 0, 0, 0, 0, 0, 0]);
	});

	it('finds the lists of the frames that only load before the first frame', () => {
		const { slots, backend, replay } = setup();
		const load = nextFrame(BEFORE_LOAD_FRAMES);
		Atomics.store(slots, Slot.DrawListAddress0 + (load & 1), 400);
		replay.replay(load, false);
		expect(backend.replayedFrom).toEqual([101]);
		replay.replay(load, false);
		expect(backend.prepared).toEqual([100]);
		Atomics.store(slots, Slot.DrawListAddress0 + 1, 800);
		replay.replay(1);
		expect(backend.replayedFrom).toEqual([101, 101, 201]);
	});

	it('tells the sketch thread before each frame how many pipelines a new version replaced', () => {
		const { slots, backend, replay } = setup();
		replay.prepare(1);
		replay.replay(1);
		expect(Atomics.load(slots, Slot.PipelinesReplaced)).toBe(0);
		// The frames of a view at rest are prepared and never replayed.
		backend.replaced = 2;
		replay.prepare(2);
		expect(Atomics.load(slots, Slot.PipelinesReplaced)).toBe(2);
	});

	it('says how many builds are left while the first frame waits for them', () => {
		const { slots, backend, replay } = setup();
		const published = () => [
			Atomics.load(slots, Slot.PipelinesStarted),
			Atomics.load(slots, Slot.PipelinesPending),
			Atomics.load(slots, Slot.PipelinesBuilding),
		];
		backend.counts.pipelines = 5;
		Object.assign(backend, { building: true, pendingBuilds: 5 });
		expect(replay.prepare(1)).toBe(false);
		expect(published()).toEqual([5, 5, 1]);
		Object.assign(backend, { pendingBuilds: 2 });
		expect(replay.prepare(1)).toBe(false);
		expect(published()).toEqual([5, 2, 1]);
		Object.assign(backend, { building: false, pendingBuilds: 0 });
		expect(replay.prepare(1)).toBe(true);
		expect(published()).toEqual([5, 0, 0]);
		// The frame that draws adds its builds to the total once.
		replay.publishBuilds(5);
		expect(published()).toEqual([5, 0, 0]);
	});

	it('publishes the pipelines that a stall held for the frames building ahead', () => {
		const { slots, backend, replay } = setup();
		Object.assign(backend, { aheadUnbuilt: 12 });
		replay.publishBuilds(0);
		expect(Atomics.load(slots, Slot.PipelinesHeldAhead)).toBe(12);
	});

	it('publishes the builds that run now apart from those that wait for a file', () => {
		const { slots, backend, replay } = setup();
		Object.assign(backend, { building: true, pendingBuilds: 3, buildsCompiling: 1 });
		replay.publishBuilds(0);
		expect(Atomics.load(slots, Slot.PipelinesPending)).toBe(3);
		expect(Atomics.load(slots, Slot.PipelinesCompiling)).toBe(1);
		Object.assign(backend, { building: false, pendingBuilds: 0, buildsCompiling: 0 });
		replay.publishBuilds(0);
		expect(Atomics.load(slots, Slot.PipelinesCompiling)).toBe(0);
	});

	it('publishes, as it prepares each frame, the presets whose pipelines built ahead still build', () => {
		const control = createControlBuffer(false);
		const { slots } = controlViews(control);
		const backend = fakeBackend();
		const replay = new FrameReplay(backend, new WebAssembly.Memory({ initial: 1 }), control, {});
		backend.waiting = 0b110;
		replay.prepare(1);
		expect(Atomics.load(slots, Slot.AheadWaiting)).toBe(0b110);
		backend.waiting = 0;
		replay.prepare(1);
		expect(Atomics.load(slots, Slot.AheadWaiting)).toBe(0);
	});

	it('holds the builds of later frames until the GPU has finished the first one', async () => {
		const control = createControlBuffer(false);
		const backend = fakeBackend();
		const memory = new WebAssembly.Memory({ initial: 1 });
		for (const end of ['finished', 'lost', 'failed']) {
			const wait = Promise.withResolvers<boolean>();
			const replay = new FrameReplay(backend, memory, control, {}, () => wait.promise);
			replay.prepare(1);
			// A frame that only loads draws nothing, so nothing of it waits for the screen.
			replay.replay(1, false);
			expect(backend.holdBuilds).toBe(false);
			replay.replay(2);
			expect(backend.holdBuilds).toBe(true);
			if (end === 'failed') wait.reject(new Error('no answer'));
			else wait.resolve(end === 'finished');
			await Promise.resolve();
			await Promise.resolve();
			expect(backend.holdBuilds).toBe(false);
		}
	});

	it('names the slowest shaders when the first frame of a start waits long for them', () => {
		const warned: string[] = [];
		const warn = spyOn(console, 'warn').mockImplementation((text) => void warned.push(text));
		const clock = spyOn(performance, 'now');
		const memory = new WebAssembly.Memory({ initial: 1 });
		const start = (waited: number, slowest: string[], { listed = true, software = false } = {}) => {
			const backend = Object.assign(fakeBackend(), {
				building: true,
				slowestBuilds: () => slowest,
			});
			const lists = {
				...(listed && { listBuilds: () => {} }),
				device: { softwareRenderer: software, leaveOut: [] },
			};
			const replay = new FrameReplay(backend, memory, createControlBuffer(false), lists);
			clock.mockReturnValue(1000);
			replay.prepare(1);
			clock.mockReturnValue(1000 + waited);
			backend.building = false;
			replay.prepare(1);
			replay.replay(1);
			return warned.splice(0);
		};
		try {
			const [text] = start(8000, ['src/sketch.ts#2 (2.5 s)']);
			expect(text).toContain('waited 8.0 s');
			expect(text).toContain('src/sketch.ts#2 (2.5 s)');
			expect(start(500, ['src/sketch.ts#2 (0.1 s)'])).toEqual([]);
			// A software renderer turns the warning off, and a recording keeps no list.
			expect(start(8000, [], { software: true })).toEqual([]);
			expect(start(8000, [], { listed: false })).toEqual([]);
		} finally {
			clock.mockRestore();
			warn.mockRestore();
		}
	});

	it("builds the last start's list at once, and gives the list of the first frame once it has drawn", () => {
		const control = createControlBuffer(false);
		const backend = fakeBackend();
		const memory = new WebAssembly.Memory({ initial: 1 });
		const heard: PipelineList[] = [];
		const early: PipelineList = {
			commands: [
				{ op: OP_CREATE_RENDER_PIPELINE, template: 7, operands: [1, 0, 0, 1, 0, 0, 0, 0] },
			],
		};
		const replay = new FrameReplay(backend, memory, control, {
			earlyBuilds: early,
			listBuilds: (list) => heard.push(list),
		});
		expect(backend.early).toEqual([early]);
		replay.prepare(1);
		expect(heard).toEqual([]);
		replay.replay(1);
		replay.prepare(2);
		replay.replay(2);
		expect(heard).toEqual([LISTED]);
		expect(backend.listings).toBe(1);
	});

	it('lists the pipelines up to the first frame that draws, past the load-only frames before it', () => {
		const control = createControlBuffer(false);
		const backend = fakeBackend();
		const memory = new WebAssembly.Memory({ initial: 1 });
		const heard: PipelineList[] = [];
		const replay = new FrameReplay(backend, memory, control, {
			listBuilds: (list) => heard.push(list),
		});
		replay.prepare(1);
		replay.replay(1, false);
		replay.prepare(2);
		replay.replay(2, false);
		// A load-only frame draws nothing, so the list and its count wait for a frame that does.
		expect(backend.listings).toBe(0);
		expect(replay.firstFramePipelines).toBe(0);
		replay.prepare(3);
		replay.replay(3);
		expect(backend.listings).toBe(1);
		expect(heard).toEqual([LISTED]);
		expect(replay.firstFramePipelines).toBe(1);
		replay.replay(4);
		expect(backend.listings).toBe(1);
	});

	it('replays a load-only frame without its draws, and every other frame with them', () => {
		const { backend, replay } = setup();
		replay.replay(1, false);
		replay.replay(2);
		expect(backend.drawFlags).toEqual([false, true]);
	});

	it('holds the first frame until its pipelines are built, and later frames draw at once', () => {
		const { backend, replay } = setup();
		backend.building = true;
		expect(replay.prepare(1)).toBe(false);
		backend.building = false;
		expect(replay.prepare(1)).toBe(true);
		replay.replay(1);
		// The frame after one that drew finds no build running, so the frames wait no more.
		expect(replay.prepare(2)).toBe(true);
		replay.replay(2);
		backend.building = true;
		expect(replay.prepare(3)).toBe(true);
	});

	it.each([
		[1, true],
		[0, false],
	])(
		'ends the wait before builds of a frame whose list names frame %d as built: %p',
		(named, draws) => {
			const { slots, backend, replay } = setup();
			backend.building = true;
			expect(replay.prepare(1)).toBe(false);
			backend.building = false;
			expect(replay.prepare(1)).toBe(true);
			replay.replay(1);
			// The next frame asks for pipelines that it waits for. A list that names the first frame
			// lets them build behind the frames, as the order passes do after a live start's first
			// frame. A list that counts every pipeline as built may skip no draw, so it waits.
			Atomics.store(slots, Slot.FrameBuilt0, named);
			const prepareList = backend.prepare.bind(backend);
			backend.prepare = (words: Uint32Array, start: number, end: number) => {
				backend.building = true;
				return prepareList(words, start, end);
			};
			expect(replay.prepare(2)).toBe(draws);
			expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(1);
		},
	);

	it('keeps the frames waiting after a load-only frame, which draws nothing', () => {
		const { backend, replay } = setup();
		expect(replay.prepare(1)).toBe(true);
		replay.replay(1, false);
		backend.building = true;
		expect(replay.prepare(2)).toBe(false);
	});

	it('holds frames again from the frame that a change of preset names', () => {
		const { slots, backend, replay } = setup();
		replay.prepare(1);
		replay.replay(1);
		Atomics.store(slots, Slot.PipelineHold, 3);
		// A frame recorded before the change still draws at once.
		expect(replay.prepare(2)).toBe(true);
		replay.replay(2);
		backend.building = true;
		expect(replay.prepare(3)).toBe(false);
		expect(replay.prepare(4)).toBe(false);
		backend.building = false;
		expect(replay.prepare(4)).toBe(true);
		replay.replay(4);
		// The hold ends at the frame after one that drew, once no build runs.
		expect(replay.prepare(5)).toBe(true);
		replay.replay(5);
		backend.building = true;
		expect(replay.prepare(6)).toBe(true);
	});

	it('makes each frame wait for the programs it draws with until no build runs at all', () => {
		const { backend, replay } = setup();
		let holding = false;
		Object.defineProperty(backend, 'holding', { get: () => holding });
		// Each replay tells the backend whether the frames wait, so that a draw whose program still
		// waits builds it rather than skip.
		const waits: (boolean | undefined)[] = [];
		const replayList = backend.replay.bind(backend);
		backend.replay = (...args: Parameters<typeof backend.replay>) => {
			waits.push((backend as { waitForPrograms?: boolean }).waitForPrograms);
			replayList(...args);
		};
		// The first frame draws while programs that it does not draw with still build.
		backend.building = true;
		expect(replay.prepare(1)).toBe(true);
		replay.replay(1);
		// A later frame that draws with one of them waits for it, so it skips no draw whose result a
		// cache keeps, as a shadow map's.
		holding = true;
		expect(replay.prepare(2)).toBe(false);
		holding = false;
		expect(replay.prepare(2)).toBe(true);
		replay.replay(2);
		// Once no build runs before a frame, that frame draws with every pipeline, and later frames
		// wait no more.
		backend.building = false;
		expect(replay.prepare(3)).toBe(true);
		replay.replay(3);
		backend.building = true;
		holding = true;
		expect(replay.prepare(4)).toBe(true);
		replay.replay(4);
		expect(waits).toEqual([true, true, false, false]);
	});

	it('waits for new versions of what is drawn only until a frame of the wait has drawn', () => {
		const { slots, backend, replay } = setup();
		const waits: (boolean | undefined)[] = [];
		(backend as { compileStep?: () => void }).compileStep = () =>
			waits.push((backend as { waitForReplacements?: boolean }).waitForReplacements);
		// Hidden objects' programs build on, so the wait itself lasts through every frame here.
		Object.defineProperty(backend, 'holding', { value: false });
		backend.building = true;
		replay.prepare(1);
		replay.replay(1, false);
		replay.prepare(2);
		replay.replay(2);
		replay.prepare(3);
		replay.replay(3);
		Atomics.store(slots, Slot.PipelineHold, 4);
		replay.prepare(4);
		replay.replay(4);
		replay.prepare(5);
		expect(waits).toEqual([true, true, false, true, false]);
	});

	it('holds a frame only for the pipelines that it draws with, not for builds ahead for another preset', () => {
		const { slots, backend, replay } = setup();
		replay.replay(1);
		// Another preset's pipelines build ahead, and a step of the governor holds frame 2, which
		// draws with none of them.
		backend.building = true;
		backend.drawsWithBuilding = false;
		Atomics.store(slots, Slot.PipelineHold, 2);
		expect(replay.prepare(2)).toBe(true);
		replay.replay(2);
		expect(replay.prepare(3)).toBe(true);
		// A frame that draws with a pipeline that still builds waits for it, though it built ahead.
		Atomics.store(slots, Slot.PipelineHold, 4);
		backend.drawsWithBuilding = true;
		expect(replay.prepare(4)).toBe(false);
		backend.drawsWithBuilding = false;
		expect(replay.prepare(4)).toBe(true);
	});

	it('carries the hold of a load-only frame to the next frame that draws', () => {
		const { slots, backend, replay } = setup();
		replay.replay(1);
		// A frame that builds ahead draws nothing, though an effect turned on in it.
		backend.building = true;
		Atomics.store(slots, Slot.LoadFrame0, 2);
		Atomics.store(slots, Slot.BuildAheadFrame0, 2);
		Atomics.store(slots, Slot.BuildAheadPreset0, 2);
		Atomics.store(slots, Slot.PipelineHold, 2);
		expect(replay.prepare(2)).toBe(true);
		replay.replay(2, false);
		expect(replay.prepare(3)).toBe(false);
		backend.drawsWithBuilding = false;
		expect(replay.prepare(3)).toBe(true);
		replay.replay(3);
		// A load-only frame that paces the setup's texture uploads builds nothing ahead.
		Atomics.store(slots, Slot.LoadFrame0, 4);
		expect(replay.prepare(4)).toBe(true);
		// The backend hears which list built ahead, so its builds keep no other frame waiting, and
		// the builds of every other list keep a held frame waiting.
		expect(backend.preparedAhead).toEqual([false, true, false, false]);
		// It hears the preset that the list builds ahead, so it keeps that preset's pipelines apart.
		expect(backend.preparedFor).toEqual([-1, 2, -1, -1]);
		// Once a build ahead stalled a frame, the next list holds the builds ahead that remain.
		expect(backend.holdAhead).toBe(false);
		Atomics.store(slots, Slot.BuildsAheadStall, 1);
		expect(replay.prepare(5)).toBe(true);
		expect(backend.holdAhead).toBe(true);
		// A frame of odd number reads its preset from its own slot, beside an even frame's.
		replay.replay(5);
		Atomics.store(slots, Slot.BuildAheadFrame1, 7);
		Atomics.store(slots, Slot.BuildAheadPreset1, 3);
		replay.prepare(7);
		expect(backend.preparedFor.at(-1)).toBe(3);
	});

	it("publishes the presets that still build ahead only after it noted the frame's own, so no taken frame reads as built", () => {
		const { slots, backend, replay } = setup();
		replay.replay(1);
		// The backend counts a preset's builds once its list is prepared.
		const prepare = backend.prepare.bind(backend);
		backend.prepare = (words, start, end, ahead = false, preset = -1) => {
			if (ahead) backend.waiting |= 1 << preset;
			return prepare(words, start, end, ahead, preset);
		};
		Atomics.store(slots, Slot.LoadFrame0, 2);
		Atomics.store(slots, Slot.BuildAheadFrame0, 2);
		Atomics.store(slots, Slot.BuildAheadPreset0, 1);
		replay.prepare(2);
		expect(Atomics.load(slots, Slot.AheadWaiting)).toBe(1 << 1);
	});

	it('holds the first frame for every build, also those that it draws with none of', () => {
		const { backend, replay } = setup();
		backend.building = true;
		backend.drawsWithBuilding = false;
		expect(replay.prepare(1)).toBe(false);
	});

	it('holds again for each new change, and never for the same one twice', () => {
		const { slots, backend, replay } = setup();
		replay.prepare(1);
		replay.replay(1);
		Atomics.store(slots, Slot.PipelineHold, 2);
		expect(replay.prepare(2)).toBe(true);
		replay.replay(2);
		expect(replay.prepare(3)).toBe(true);
		replay.replay(3);
		backend.building = true;
		expect(replay.prepare(4)).toBe(true);
		Atomics.store(slots, Slot.PipelineHold, 5);
		expect(replay.prepare(5)).toBe(false);
	});

	it('waits for the builds, then gives the frame taken last, whose list the sketch has not reused', async () => {
		const { slots, backend, replay, words } = setup();
		// The sketch thread records a list for the frame the loop takes.
		Atomics.store(slots, Slot.DrawListAddress0, 400);
		Atomics.store(slots, Slot.DrawListWords0, 10);
		Atomics.store(slots, Slot.DrawListAddress1, 800);
		Atomics.store(slots, Slot.DrawListWords1, 10);
		Atomics.store(slots, Slot.DrawListFrame0, 4);
		Atomics.store(slots, Slot.DrawListFrame1, 5);
		words[100] = 0x0104;
		words[103] = 5;
		words[200] = 0x0104;
		words[203] = 5;
		Atomics.store(slots, Slot.FramesTaken, 3);
		backend.building = true;
		const taken = replay.builtTaken();
		// Frames go on during the wait, and the sketch thread records frame 5 into frame 3's list.
		Atomics.store(slots, Slot.FramesTaken, 4);
		backend.building = false;
		expect((await taken).frame).toBe(4);
	});

	it('starts the builds of each list once, though a capture replays a frame the loop has passed', async () => {
		const { slots, backend, replay, words } = setup();
		// The lists of even and odd frames start at word 100 and word 200.
		Atomics.store(slots, Slot.DrawListAddress0, 400);
		Atomics.store(slots, Slot.DrawListAddress1, 800);
		Atomics.store(slots, Slot.DrawListWords0, 10);
		Atomics.store(slots, Slot.DrawListWords1, 10);
		Atomics.store(slots, Slot.DrawListFrame0, 4);
		Atomics.store(slots, Slot.DrawListFrame1, 5);
		words[100] = 0x0104;
		words[103] = 5;
		words[200] = 0x0104;
		words[203] = 5;
		expect(replay.prepare(4)).toBe(true);
		replay.replay(4);
		Atomics.store(slots, Slot.FramesTaken, 4);
		// The loop prepares frame 5 before its turn comes, and a capture of frame 4 comes first.
		expect(replay.prepare(5)).toBe(true);
		const list = await replay.builtTaken();
		expect(list.frame).toBe(4);
		replay.replay(list.frame);
		expect(replay.prepare(5)).toBe(true);
		replay.replay(5);
		expect(backend.prepared).toEqual([100, 200]);
		expect(backend.replayedFrom).toEqual([101, 101, 201]);
	});

	it('waits for a frame whose list holds a draw, after a GPU loss', async () => {
		const { slots, replay, words } = setup();
		// The loss cleared the lists that both frames in the slots recorded.
		Atomics.store(slots, Slot.DrawListAddress0, 400);
		Atomics.store(slots, Slot.DrawListWords0, 10);
		Atomics.store(slots, Slot.DrawListAddress1, 800);
		Atomics.store(slots, Slot.DrawListWords1, 10);
		Atomics.store(slots, Slot.FramesTaken, 2);
		const taken = replay.builtTaken();
		// The next frame records a list whose draw section holds an op.
		words[200] = 0x0104;
		words[203] = 5;
		Atomics.store(slots, Slot.DrawListFrame1, 3);
		Atomics.store(slots, Slot.FramesTaken, 3);
		const list = await taken;
		expect(list.frame).toBe(3);
	});

	it('waits for a list that the GPU device that draws now recorded, after a GPU loss', async () => {
		const { slots, replay, words } = setup();
		// A new device took over, and the lists that both frames in the slots hold name the old one.
		Atomics.store(slots, Slot.GpuEpoch, 1);
		Atomics.store(slots, Slot.DrawListAddress0, 400);
		Atomics.store(slots, Slot.DrawListWords0, 10);
		Atomics.store(slots, Slot.DrawListAddress1, 800);
		Atomics.store(slots, Slot.DrawListWords1, 10);
		words[100] = 0x0104;
		words[103] = 5;
		words[200] = 0x0104;
		words[203] = 5;
		Atomics.store(slots, Slot.FramesTaken, 2);
		const taken = replay.builtTaken();
		// The next frame records for the device that draws now.
		Atomics.store(slots, Slot.FrameEpoch0 + 1, 1);
		Atomics.store(slots, Slot.DrawListFrame1, 3);
		Atomics.store(slots, Slot.FramesTaken, 3);
		const list = await taken;
		expect(list.frame).toBe(3);
	});

	it('waits for a list that the plan that draws now recorded, after its targets were made again', async () => {
		const { slots, replay, words } = setup();
		// A plan change made some targets again, and both slots hold lists of the plan before.
		Atomics.store(slots, Slot.PlanEpoch, 2);
		Atomics.store(slots, Slot.DrawListAddress0, 400);
		Atomics.store(slots, Slot.DrawListWords0, 10);
		Atomics.store(slots, Slot.DrawListAddress1, 800);
		Atomics.store(slots, Slot.DrawListWords1, 10);
		words[100] = 0x0104;
		words[103] = 5;
		words[200] = 0x0104;
		words[203] = 5;
		Atomics.store(slots, Slot.FramesTaken, 2);
		const taken = replay.builtTaken();
		// The next frame records under the current plan.
		Atomics.store(slots, Slot.FramePlan0 + 1, 2);
		Atomics.store(slots, Slot.DrawListFrame1, 3);
		Atomics.store(slots, Slot.FramesTaken, 3);
		const list = await taken;
		expect(list.frame).toBe(3);
	});

	it('gives the frame drawn last while the next frame, of a newer plan, waits for its pipelines', async () => {
		const { slots, backend, replay, words } = setup();
		Atomics.store(slots, Slot.DrawListAddress0, 400);
		Atomics.store(slots, Slot.DrawListWords0, 10);
		Atomics.store(slots, Slot.DrawListAddress1, 800);
		Atomics.store(slots, Slot.DrawListWords1, 10);
		for (const start of [100, 200]) {
			words[start] = 0x0104;
			words[start + 3] = 5;
		}
		Atomics.store(slots, Slot.PlanEpoch, 1);
		Atomics.store(slots, Slot.FramePlan0 + 1, 1);
		Atomics.store(slots, Slot.DrawListFrame1, 23);
		Atomics.store(slots, Slot.FramesTaken, 23);
		expect(replay.prepare(23)).toBe(true);
		replay.replay(23);
		// A restart's first frame has new targets and pipelines, and the loop has not prepared it, so
		// no pipeline of its list builds yet. The GPU still holds the targets of the frame on screen.
		Atomics.store(slots, Slot.PlanEpoch, 2);
		Atomics.store(slots, Slot.FramePlan0, 2);
		Atomics.store(slots, Slot.DrawListFrame0, 24);
		expect((await replay.builtTaken()).frame).toBe(23);
		// Once that frame draws, its list is the one to give, and the older list's targets are gone.
		Atomics.store(slots, Slot.FramesTaken, 24);
		expect(replay.prepare(24)).toBe(true);
		replay.replay(24);
		expect((await replay.builtTaken()).frame).toBe(24);
		words[100] = 0;
		backend.building = true;
		const taken = replay.builtTaken();
		Atomics.store(slots, Slot.FramePlan0 + 1, 2);
		Atomics.store(slots, Slot.DrawListFrame1, 25);
		backend.building = false;
		expect((await taken).frame).toBe(25);
	});

	it("names the other frame's list when a failed device cleared the taken one", async () => {
		const { slots, backend, replay, words } = setup();
		// Frame 2's list begins with zero, where a cleared list begins; the other slot holds frame
		// 5's list, which the sketch recorded ahead of the frame taken last.
		Atomics.store(slots, Slot.DrawListAddress0, 400);
		Atomics.store(slots, Slot.DrawListWords0, 10);
		Atomics.store(slots, Slot.DrawListAddress1, 800);
		Atomics.store(slots, Slot.DrawListWords1, 10);
		Atomics.store(slots, Slot.DrawListFrame0, 2);
		Atomics.store(slots, Slot.DrawListFrame1, 5);
		words[200] = 5;
		Atomics.store(slots, Slot.FramesTaken, 2);
		const list = await replay.builtTaken();
		// The capture draws the other slot's list and names the frame that the list holds, even
		// when that frame is ahead of the one taken last.
		expect(list.frame).toBe(5);
		replay.replayForCapture(list);
		expect(backend.replayedFrom).toEqual([200]);
	});

	it("finds the draw section again once the sketch recorded into the frame's list again", async () => {
		const { slots, backend, replay, words } = setup();
		// The renderer prepared frame 4 when its list created one pipeline, and the sketch then
		// recorded into that list again, so the place found then holds a word of the pipeline.
		Atomics.store(slots, Slot.DrawListAddress0, 400);
		Atomics.store(slots, Slot.DrawListWords0, 20);
		Atomics.store(slots, Slot.DrawListFrame0, 4);
		words[100] = 0x0104;
		words[101] = 0;
		words[103] = 5;
		Atomics.store(slots, Slot.FramesTaken, 4);
		const list = await replay.builtTaken();
		expect(list.frame).toBe(4);
		replay.replayForCapture(list);
		expect(backend.replayedFrom).toEqual([103]);
	});

	it('fails a capture with the error that stopped the frames, once neither list draws', async () => {
		const { slots, replay, words } = setup();
		// Both frames stopped, so their lists hold no word.
		Atomics.store(slots, Slot.DrawListAddress0, 400);
		Atomics.store(slots, Slot.DrawListAddress1, 800);
		Atomics.store(slots, Slot.DrawListFrame0, 4);
		Atomics.store(slots, Slot.DrawListFrame1, 5);
		Atomics.store(slots, Slot.FramesTaken, 5);
		Atomics.store(slots, Slot.FrameStopped, 1109);
		await expect(replay.builtTaken()).rejects.toMatchObject({ code: 'E1109' });
		// A frame that stopped leaves the other parity's list to draw.
		Atomics.store(slots, Slot.DrawListWords0, 10);
		words[100] = 0x0104;
		words[103] = 5;
		expect((await replay.builtTaken()).frame).toBe(4);
	});

	it('names the error that stopped the frames while only programs that no frame waits for build', async () => {
		const { slots, backend, replay } = setup();
		Atomics.store(slots, Slot.DrawListAddress0, 400);
		Atomics.store(slots, Slot.DrawListAddress1, 800);
		Atomics.store(slots, Slot.DrawListFrame0, 4);
		Atomics.store(slots, Slot.DrawListFrame1, 5);
		Atomics.store(slots, Slot.FramesTaken, 5);
		Atomics.store(slots, Slot.FrameStopped, 1109);
		// A hidden object's program waits in the queue, which steps only as frames draw.
		Object.defineProperty(backend, 'holding', { get: () => false });
		backend.building = true;
		const late = new Promise((resolve) => setTimeout(resolve, 4 * STOPPED_WAIT_MS, 'still waits'));
		await expect(Promise.race([replay.builtTaken(), late])).rejects.toMatchObject({
			code: 'E1109',
		});
	});

	it('captures a frame that draws soon after the newest frames stopped', async () => {
		const { slots, replay, words } = setup();
		Atomics.store(slots, Slot.DrawListAddress0, 400);
		Atomics.store(slots, Slot.DrawListAddress1, 800);
		Atomics.store(slots, Slot.DrawListFrame0, 4);
		Atomics.store(slots, Slot.DrawListFrame1, 5);
		Atomics.store(slots, Slot.FramesTaken, 5);
		Atomics.store(slots, Slot.FrameStopped, 1109);
		const taken = replay.builtTaken();
		Atomics.store(slots, Slot.DrawListFrame0, 6);
		Atomics.store(slots, Slot.DrawListWords0, 10);
		Atomics.store(slots, Slot.FramesTaken, 6);
		Atomics.store(slots, Slot.FrameStopped, 0);
		words[100] = 0x0104;
		words[103] = 5;
		expect((await taken).frame).toBe(6);
	});

	it('waits for the builds that the frames wait for before a capture, and has its draws compile the rest', async () => {
		const { slots, backend, replay, words } = setup();
		Atomics.store(slots, Slot.DrawListAddress0, 400);
		Atomics.store(slots, Slot.DrawListWords0, 10);
		Atomics.store(slots, Slot.DrawListFrame0, 4);
		words[100] = 0x0104;
		words[103] = 5;
		Atomics.store(slots, Slot.FramesTaken, 4);
		let holding = true;
		Object.defineProperty(backend, 'holding', { get: () => holding });
		backend.building = true;
		let resolved = false;
		const taken = replay.builtTaken().then((list) => {
			resolved = true;
			return list;
		});
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(resolved).toBe(false);
		// Only builds that hold no frame are left, as a hidden object's program in a queue: before
		// the first drawn frame those wait for that frame, so the capture goes on without them.
		holding = false;
		const list = await taken;
		expect(list.frame).toBe(4);
		// Its replay has each draw whose program still waits compile that program at once.
		const waits: (boolean | undefined)[] = [];
		const replayList = backend.replay.bind(backend);
		backend.replay = (...args: Parameters<typeof backend.replay>) => {
			waits.push((backend as { waitForPrograms?: boolean }).waitForPrograms);
			replayList(...args);
		};
		replay.replayForCapture(list);
		expect(waits).toEqual([true]);
	});

	it('waits before a capture for the new versions of what the frames draw with, which hold no frame', async () => {
		const { slots, backend, replay, words } = setup();
		Atomics.store(slots, Slot.DrawListAddress0, 400);
		Atomics.store(slots, Slot.DrawListWords0, 10);
		Atomics.store(slots, Slot.DrawListFrame0, 4);
		words[100] = 0x0104;
		words[103] = 5;
		Atomics.store(slots, Slot.FramesTaken, 4);
		const state = { building: true, replacing: true };
		Object.defineProperties(backend, {
			building: { get: () => state.building },
			holding: { value: false },
			replacing: { get: () => state.replacing },
		});
		let resolved = false;
		const taken = replay.builtTaken().then((list) => {
			resolved = true;
			return list;
		});
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(resolved).toBe(false);
		state.replacing = false;
		expect((await taken).frame).toBe(4);
	});

	it('stops a capture that waits for builds when the renderer is destroyed', async () => {
		const { slots, backend, replay } = setup();
		Atomics.store(slots, Slot.FramesTaken, 1);
		backend.building = true;
		const taken = replay.builtTaken();
		replay.abandon();
		await expect(taken).rejects.toThrow('the GPU was lost or the engine stopped');
	});

	it('stops a capture whose builds take longer than the limit', async () => {
		const { slots, backend, replay } = setup();
		Atomics.store(slots, Slot.FramesTaken, 1);
		backend.building = true;
		const clock = performance.now;
		let now = 0;
		performance.now = () => now;
		try {
			const taken = replay.builtTaken();
			now = BUILD_WAIT_LIMIT_MS;
			await expect(taken).rejects.toThrow(`still building after ${BUILD_WAIT_LIMIT_MS / 1000} s`);
		} finally {
			performance.now = clock;
		}
	});

	it('says that no frame came when a paused engine outlasts the limit after a GPU loss', async () => {
		const { slots, replay } = setup();
		// The list of the taken frame is from before the loss, and no builds run.
		Atomics.store(slots, Slot.FramesTaken, 1);
		Atomics.store(slots, Slot.GpuEpoch, 1);
		Atomics.store(slots, Slot.Paused, 1);
		const clock = performance.now;
		let now = 0;
		performance.now = () => now;
		try {
			const taken = replay.builtTaken();
			now = BUILD_WAIT_LIMIT_MS;
			await expect(taken).rejects.toThrow('no frame came to capture');
		} finally {
			performance.now = clock;
		}
	});
});

describe('figuresUncounted', () => {
	it('leaves a frame’s counts out only while the GPU culls and no readback has come back', () => {
		// A page that samples frames, whose GPU culls them: the first frames do not know the counts.
		expect(figuresUncounted(true, true, false)).toBe(true);
		expect(figuresUncounted(true, true, true)).toBe(false);
		// A path that culls on the CPU counts each draw as it records it, so no readback is coming
		// and the frame's counts are known at once.
		expect(figuresUncounted(true, false, false)).toBe(false);
		expect(figuresUncounted(true, false, true)).toBe(false);
		// A page that reads no figures marks nothing.
		expect(figuresUncounted(false, true, false)).toBe(false);
	});
});

describe('recordCounts', () => {
	it('publishes the GPU memory while a measurement or the overlay samples, and not otherwise', () => {
		const metrics = createMetricsBuffer(false, 0);
		const record = new FrameRecorder(metrics, Role.Render);
		const gpuMemory = new GpuMemory();
		gpuMemory.addTextures(3 * 2 ** 31);
		gpuMemory.addBuffers(1024);
		const backend = {
			counts: {
				uploadBytes: 0,
				drawCalls: 0,
				pipelines: 0,
				skippedDraws: 0,
				objects: 0,
				triangles: 0,
				instances: 0,
			},
			gpuMemory,
			resetCounts() {},
		} as unknown as Parameters<typeof recordCounts>[1];
		const figures = memoryFigures(metrics);
		const frame = (n: number) => {
			record.begin(n);
			recordCounts(record, backend);
			record.commit(1);
			return [figures[MemoryFigure.GpuTextureBytes], figures[MemoryFigure.GpuBufferBytes]];
		};
		expect(frame(1)).toEqual([0, 0]);
		const measurement = new MetricsReader(metrics);
		measurement.begin();
		expect(measurement.gpuMemoryPublished).toBe(false);
		expect(frame(2)).toEqual([3 * 2 ** 31, 1024]);
		expect(measurement.gpuMemoryPublished).toBe(true);
		measurement.end();
		// A measurement that the thread that draws draws no frame for sees no publish of its own.
		const short = new MetricsReader(metrics);
		short.begin();
		expect(short.gpuMemoryPublished).toBe(false);
		short.end();
		figures.fill(0);
		sampleFrames(metrics, true);
		expect(frame(3)).toEqual([3 * 2 ** 31, 1024]);
		sampleFrames(metrics, false);
		figures.fill(0);
		expect(frame(4)).toEqual([0, 0]);
	});
});
