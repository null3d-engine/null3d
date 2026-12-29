// What the scene renderers of both GPU paths share. The sketch thread records each frame into a
// draw list in engine memory; a renderer replays the frame's list straight from that memory, and
// records the frame's GPU time where it has one, its upload bytes and its draw calls. A frame's list
// starts with the pipelines it creates, which begin to build, without blocking, when the frame is
// first prepared. Each path's renderers are in a file of their own, which a thread downloads only
// for the path that it draws with.

import { EngineError } from '../errors/engine-error';
import type { ErrorCode } from '../errors/fixes';
import { longWaitWarning } from '../gpu/build-times';
import type { ListedPipelines, PipelineList } from '../gpu/early-builds';
import type { JoinedBuilds } from '../gpu/effect-join';
import type { GpuMemory } from '../gpu/memory';
import { ReadSink } from '../gpu/readback';
import {
	aheadPresetOf,
	BEFORE_LOAD_FRAMES,
	controlViews,
	DIGEST_FAULT,
	frameAfter,
	frameBuildsAhead,
	frameLoadsOnly,
	frameReached,
	Slot,
} from '../shared/control';
import { DEV } from '../shared/dev';
import { MemoryViews } from '../shared/memory-views';
import { Counter, type FrameRecorder } from '../shared/metrics';
import type { FrameDigests } from './frame-digest';
import type { PipelineLists } from './renderer';

/** How often a capture checks whether the pipelines it waits for are built. */
const BUILD_POLL_MS = 4;

const NO_WARNINGS: readonly string[] = [];
/**
 * The longest that a capture waits for pipelines to build. A software rasteriser builds a
 * showcase's pipelines slower than a GPU: the island needed more than thirty seconds at every
 * load, from forty-five to four, and returned no frame at all under the old limit. Its High preset
 * at 640 x 360 then needed more than two minutes, so the wait takes five, which is half the
 * worker's ten-minute reply limit: a capture that waits for a slow build still reports a stuck one.
 */
export const BUILD_WAIT_LIMIT_MS = 300_000;
/** How long a capture waits for a frame that draws while the newest frames stop with an error. */
export const STOPPED_WAIT_MS = 500;

/** What the scene renderers ask of a GPU backend. */
interface SceneBackend {
	/**
	 * Starts the builds of the pipelines that the list creates at its front, and returns where its
	 * rest starts. `ahead` marks a list that builds another preset's pipelines ahead: that of index
	 * `preset`.
	 */
	prepare(words: Uint32Array, start: number, end: number, ahead?: boolean, preset?: number): number;
	/** Where a list's draw section begins, after the pipelines it creates, starting no build. */
	restStart(words: Uint32Array, start: number, end: number): number;
	readonly building: boolean;
	/**
	 * True while a build that the frames wait for runs. Read it after `building`, which starts
	 * the builds that wait.
	 */
	readonly holding: boolean;
	/**
	 * True while a new version of what the newest frame drew with builds, in a backend that does not
	 * hold the frames for it. Read it after `building`.
	 */
	readonly replacing?: boolean;
	/**
	 * True while a pipeline that the scene of the list in `words[start, end)` needs still builds:
	 * one that a list created other than to build a preset ahead, or one that this list draws or
	 * dispatches with. A failed pipeline is settled. Read it after `building`.
	 */
	waitsFor(words: Uint32Array, start: number, end: number): boolean;
	/** The pipelines that build now, parked ones included. Read it after `building`. */
	readonly pendingBuilds: number;
	/** The pipelines whose new version has taken over from the old one. */
	readonly replaced: number;
	/**
	 * The builds that run now, from the start of each to its end or failure: none that waits for
	 * its shader file or a hold. None once none has ended for a stuck build's time
	 * (`STUCK_BUILD_MS`). Read it after `building`.
	 */
	readonly buildsCompiling: number;
	/**
	 * Set while the frames wait for builds: a backend that would skip a draw for a program that has
	 * not started to build then builds it before the frame draws.
	 */
	waitForPrograms?: boolean;
	/**
	 * Set beside `waitForPrograms` until a frame has drawn: the frames then also wait for the new
	 * versions of what they draw with. Later the old versions draw until each new one is there.
	 */
	waitForReplacements?: boolean;
	/**
	 * Set during a capture's replay, which draws no frame: a backend whose queue steps by the
	 * frames' replays leaves its state as it was.
	 */
	capturing?: boolean;
	/**
	 * Takes one step of a queue of builds that the backend runs between frames, if it has one. The
	 * frame loop calls it once before each frame.
	 */
	compileStep?(): void;
	/** While true, a pipeline that a list asks for in the background waits to start its build. */
	holdBuilds: boolean;
	/**
	 * While true, a pipeline that a list building ahead asks for waits until a list that does not
	 * build ahead sets it.
	 */
	holdAhead: boolean;
	/**
	 * The pipelines that the last list building ahead under `holdAhead` creates or draws with that
	 * are not built: what the switch to its preset builds.
	 */
	readonly aheadUnbuilt: number;
	/**
	 * A bit for each preset, by index, with a pipeline that still builds among those that its lists
	 * building ahead, outside a stall's hold, created or drew with. Read it after `building`, which
	 * settles the builds that ended.
	 */
	aheadWaiting(): number;
	replay(
		words: Uint32Array,
		floats: Float32Array,
		start: number,
		end: number,
		memory: ArrayBufferLike,
		draws?: boolean,
	): void;
	/** What the replays since the last reset did; WebGL2 dispatches no compute work. */
	readonly counts: {
		uploadBytes: number;
		drawCalls: number;
		dispatches?: number;
		pipelines: number;
		skippedDraws: number;
		/** GPU objects other than pipelines that the replays made. */
		objects: number;
		/** Triangles that the draws drew. */
		triangles: number;
		/** Instances that the draws drew. */
		instances: number;
	};
	resetCounts(): void;
	/** The GPU memory that the backend holds. */
	readonly gpuMemory: GpuMemory;
	/** The backend's builds of joined effects' shaders. */
	readonly joins: JoinedBuilds;
	/** The render pipelines that can never be built, by id, which the frame replay takes out. */
	readonly lostBuilds: number[];
	/** Where the bytes of the draw lists' reads land, which the frame replay sets. */
	readSink: ReadSink | undefined;
	/** Has `views` tell a backend that keeps views of engine memory when the memory grows. */
	watchMemory?(views: MemoryViews): void;
	/** Starts to build the pipelines of a pipeline list ahead of their commands. */
	buildEarly(list: PipelineList): void;
	/**
	 * Keeps the control block's slots, so the backend builds nothing ahead where builds ahead stall
	 * the page (`Slot.BuildsAheadStall`).
	 */
	watchStall?(slots: Int32Array): void;
	/** Starts the backend's hidden draws before the first frame, where its path has them. */
	startWarm?(): void;
	/** In development builds, the shaders whose pipelines took longest to build, with their times. */
	slowestBuilds?(): string[] | undefined;
	/** In development builds, a warning for each of the sketch's shaders that is built many times. */
	versionWarnings?(): string[] | undefined;
	/** Ends the list of the pipelines that the frames up to the first drawn one created, once. */
	takeListing(): ListedPipelines | undefined;
}

/**
 * Whether a frame's record leaves its triangles and objects out: the page samples, the GPU culls
 * the frame's draws, and their counts have not come back from the GPU yet. A path that culls on the
 * CPU draws each group of objects directly, with the count that it found, so its frames know their
 * figures at once even though no readback will ever come.
 */
export function figuresUncounted(
	sampling: boolean,
	gpuCulls: boolean,
	countsKnown: boolean,
): boolean {
	return sampling && gpuCulls && !countsKnown;
}

/**
 * Adds what the backend did since its last reset to a frame's record, then resets its counts. While
 * any reader samples, such as the stats overlay or a measurement, it also publishes the GPU memory
 * that the backend holds. The replay publishes the live pipeline state for a tool that follows the
 * page's loads, when a renderer gives it.
 */
export function recordCounts(
	record: FrameRecorder,
	backend: SceneBackend,
	replay?: FrameReplay,
): void {
	const { counts } = backend;
	if (record.measuring) record.publishGpuMemory(backend.gpuMemory.bytes);
	replay?.publishBuilds(counts.pipelines);
	record.count(Counter.UploadBytes, counts.uploadBytes);
	record.count(Counter.DrawCalls, counts.drawCalls);
	record.count(Counter.Dispatches, counts.dispatches ?? 0);
	record.count(Counter.Pipelines, counts.pipelines);
	record.count(Counter.SkippedDraws, counts.skippedDraws);
	record.count(Counter.GpuObjects, counts.objects);
	record.count(Counter.Triangles, counts.triangles);
	record.count(Counter.DrawnObjects, counts.instances);
	backend.resetCounts();
}

/**
 * The list that a capture draws, and the frame whose recording it holds. When the taken frame's
 * own list is missing, the capture draws the other parity's list, whose frame is the one taken
 * before it: frames are taken in order and their parities alternate.
 */
export interface CaptureList {
	/** The sketch frame that the list records, whose draw the captured pixels show. */
	frame: number;
	/** Where the list starts in engine memory. */
	from: number;
	/** Where the list ends. */
	end: number;
}

/**
 * The replay of each frame's draw list, as the sketch thread published it, which both scene
 * renderers share. Its views of engine memory are made again only when the memory grows. A frame's
 * pipelines start to build the first time the frame is prepared or replayed. Until a frame has
 * drawn with every pipeline built, a frame waits for its pipelines. A frame from which the
 * pipelines and targets may all be new starts that wait again: a preset change, a change of
 * effects, or a setup frame, from the frame that the control block's hold names. That wait ends
 * once the pipelines of the frame's scene are built, so builds ahead for other presets hold it only
 * where it draws with them.
 */
export class FrameReplay {
	/** The engine memory's views, which it makes again when the memory grows. */
	private readonly views: MemoryViews;
	/** Where the list that `restOf` found last starts, and where it ends. */
	private start = 0;
	private end = 0;
	/** The plan generation of the list replayed last, whose targets the GPU holds. */
	private drawnPlan: number | undefined;
	/** The digests' code, which loads only for a page whose test switch asks for them. */
	private readonly digestCode: PipelineLists['frameDigests'];
	/** The digests of the replayed lists, while the page's test switch asks for them. */
	private digests: FrameDigests | undefined;
	/** True once the test switch's fault has changed an upload. */
	private faulted = false;
	private readonly slots: Int32Array;
	/** The newest frame whose pipelines started to build. The frames that only load come first. */
	private prepared = BEFORE_LOAD_FRAMES;
	/**
	 * Where the rest of each list starts, after the pipelines it creates, by the parity of the
	 * frame that the list holds.
	 */
	private readonly rests = new Int32Array(2);
	/** True once the renderer is destroyed: a capture that waits then stops waiting. */
	private abandoned = false;
	/**
	 * True once the frames no longer wait for builds, since the last hold began: a frame after one
	 * that drew while they waited found no build running that its scene needs. After the first
	 * frame, builds that a frame of another preset started ahead count only where it draws with them.
	 */
	private complete = false;
	/** True once a frame has drawn while the frames waited for builds, since the last hold began. */
	private drewWaiting = false;
	/** The newest frame that drew while the frames waited for their pipelines. */
	private waitedFrame = 0;
	/** The first frame of the last hold that a prepared frame reached. */
	private held = 0;
	/**
	 * True until the first frame that draws has replayed: the backend lists the pipelines that it
	 * builds. A load-only frame draws nothing, so the listing goes on through it.
	 */
	private listing = true;
	/** Hears the pipelines that the first drawn frame built, once that frame has drawn. */
	private listBuilds: ((list: PipelineList) => void) | undefined;
	/** The pipelines that the first drawn frame built, as `firstFramePipelines` gives them. */
	private builtFirst = 0;
	/** The pipelines that this replay saw start to build since it was made. */
	private builds = 0;
	/** In development builds, when a frame first waited for its pipelines. */
	private waitingSince: number | undefined;
	/**
	 * In development builds, true to warn when the first frame waited long for its pipelines. A
	 * software renderer's times say nothing about a device, so it gives no warning.
	 */
	private readonly warnsOfWaits: boolean;
	/** The joined shaders that failed to build and that the sketch thread has not heard of yet. */
	private readonly failedJoins: number[] = [];

	/**
	 * `lists` gives the pipeline list of the sketch's last start, whose pipelines the backend starts
	 * to build at once, and the listener of this start's list. `finished` resolves once the GPU has
	 * finished the work that it holds: the builds of later frames wait for the first frame's.
	 */
	constructor(
		private readonly backend: SceneBackend,
		memory: WebAssembly.Memory,
		control: ArrayBufferLike,
		lists: PipelineLists = {},
		private readonly finished?: () => Promise<boolean>,
	) {
		this.views = new MemoryViews(memory);
		this.slots = controlViews(control).slots;
		backend.readSink = new ReadSink(this.views, this.slots);
		backend.watchStall?.(this.slots);
		backend.startWarm?.();
		backend.watchMemory?.(this.views);
		backend.joins.onFailed = (template) => {
			this.failedJoins.push(template);
			this.reportFailedJoins();
		};
		if (lists.earlyBuilds) backend.buildEarly(lists.earlyBuilds);
		this.listBuilds = lists.listBuilds;
		this.digestCode = lists.frameDigests;
		this.warnsOfWaits =
			DEV && lists.device?.softwareRenderer !== true && lists.device?.recordsShaders !== true;
	}

	/**
	 * The distinct pipelines that the backend built up to and including the first frame that drew,
	 * or 0 before it: the count of the list that `listBuilds` hears, the ones past its limit too.
	 */
	get firstFramePipelines(): number {
		return this.builtFirst;
	}

	/** Gives the sketch thread each joined shader that failed. */
	private reportFailedJoins(): void {
		this.report(this.failedJoins, Slot.JoinFailed0, Slot.JoinFailed7);
	}

	/**
	 * Gives the sketch thread each of `numbers`, in a free place of its own from `first` to `last`.
	 * Those that find no free place wait for a later frame.
	 */
	private report(numbers: number[], first: number, last: number): void {
		for (let place = first; place <= last; place++) {
			const number = numbers[0];
			if (number === undefined) return;
			if (Atomics.compareExchange(this.slots, place, 0, number) === 0) numbers.shift();
		}
	}

	/**
	 * Publishes the live pipeline state for the page's start progress and for a tool that follows
	 * the page's loads: whether a build runs, how many build now, parked ones included, and how many
	 * pipelines have started to build since the engine started. The count lets a reader see a build
	 * that started and ended between two reads.
	 */
	publishBuilds(started: number): void {
		this.builds += started;
		const { building } = this.backend;
		this.publishState(building, this.builds);
		this.reportFailedJoins();
		// Once the builds end, so that a warning counts them all.
		if (DEV && !building)
			for (const warning of this.backend.versionWarnings?.() ?? NO_WARNINGS) console.warn(warning);
	}

	/**
	 * True while a pipeline is building. It first gives the sketch thread each pipeline that can
	 * never be built, and how many of them still wait for a free place, so the sketch thread hears
	 * of them no later than of the frame that has every pipeline built.
	 */
	get building(): boolean {
		const { building, lostBuilds } = this.backend;
		this.report(lostBuilds, Slot.PipelineLost0, Slot.PipelineLost7);
		Atomics.store(this.slots, Slot.PipelinesLostWaiting, lostBuilds.length);
		return building;
	}

	private publishState(building: boolean, started: number): void {
		Atomics.store(this.slots, Slot.PipelinesBuilding, building ? 1 : 0);
		Atomics.store(this.slots, Slot.PipelinesPending, building ? this.backend.pendingBuilds : 0);
		Atomics.store(this.slots, Slot.PipelinesStarted, started);
		Atomics.store(this.slots, Slot.PipelinesHeldAhead, this.backend.aheadUnbuilt);
		Atomics.store(this.slots, Slot.PipelinesCompiling, building ? this.backend.buildsCompiling : 0);
	}

	/**
	 * Starts the builds of a frame's pipelines, once, and returns true when the frame may draw. While
	 * the frame waits, each call publishes how many builds are left, so a loading screen can move.
	 * The first frame that draws waits for every build. A hold waits for the pipelines of its
	 * frame's scene: each that a list created other than to build a preset ahead, so an object whose
	 * pipeline the held frame created but a later frame draws first does not pop in late, and each
	 * that the frame draws with. Builds that a frame of another preset started ahead keep it waiting
	 * only where it draws with them, and a failed build keeps no frame waiting. A load-only frame
	 * draws nothing, so a hold that names one waits at the next frame that draws.
	 */
	prepare(frame: number): boolean {
		const hold = Atomics.load(this.slots, Slot.PipelineHold);
		if (frameAfter(hold, this.held) && frameReached(frame, hold)) {
			this.held = hold;
			this.complete = false;
			this.drewWaiting = false;
		}
		this.backend.waitForReplacements = !this.complete && !this.drewWaiting;
		this.backend.compileStep?.();
		// The frames stop waiting here, before a frame, once a frame drew while they waited
		// and the builds that it started have ended. A load-only frame draws nothing, so only a
		// frame that drew ends the wait.
		if (!this.complete && this.drewWaiting && !this.backend.building) {
			// The frames that drew while they waited skipped no draw, so the frame builder may
			// count the newest of them as built from here on.
			if (frameAfter(this.waitedFrame, Atomics.load(this.slots, Slot.PipelinesBuilt)))
				Atomics.store(this.slots, Slot.PipelinesBuilt, this.waitedFrame);
			// A frame whose list names such a frame draws again what a later frame skips, so its
			// own builds go on behind the frames, as the order passes do behind a live start's
			// first frame. A frame whose list counts every pipeline as built ends the wait only
			// once its own builds have ended too, below.
			this.complete = Atomics.load(this.slots, Slot.FrameBuilt0 + (frame & 1)) !== 0;
		}
		// A view at rest replays no frame, and it must learn of a new version too.
		Atomics.store(this.slots, Slot.PipelinesReplaced, this.backend.replaced);
		this.backend.waitForPrograms = !this.complete;
		const rest = this.restOf(frame);
		// The builds ahead that remain as the last frame's read of `building` settled them.
		Atomics.store(this.slots, Slot.AheadWaiting, this.backend.aheadWaiting());
		if (this.complete) return true;
		const building = this.backend.building;
		// The first frame waits for every build. After it, the frames wait only for the builds that
		// their scene needs: builds ahead for other presets count only where the frame draws with
		// them.
		const needed =
			building &&
			(this.listing || this.backend.waitsFor(this.views.heap(Uint32Array), rest, this.end));
		// Otherwise the frames stop waiting once a frame drew and no build that this frame's scene
		// needs runs, where the frame loop's read of the same answer names this frame as drawn with
		// every pipeline built. A load-only frame draws nothing, so only a frame that drew ends it.
		if (this.drewWaiting && !needed) {
			this.complete = true;
			return true;
		}
		// A load-only frame draws nothing, so a hold that names one waits at the next frame that
		// draws.
		if (!this.listing && frameLoadsOnly(this.slots, frame)) return true;
		if (DEV && building) this.waitingSince ??= performance.now();
		this.publishState(building, this.builds + this.backend.counts.pipelines);
		return !(needed && this.backend.holding);
	}

	/**
	 * Replays a frame's list, apart from the pipelines it creates, which are building already. With
	 * `draws` false, a load-only frame, the backend runs every resource command but no draw,
	 * dispatch or bundle, so its uploads and creations reach the GPU without drawing.
	 */
	replay(frame: number, draws = true): void {
		const delay = Atomics.load(this.slots, Slot.ReplayDelayMs);
		if (delay > 0) {
			// The test switch's wait: the sketch thread steps the next frame meanwhile.
			const until = performance.now() + delay;
			while (performance.now() < until);
		}
		const from = this.restOf(frame);
		this.drawnPlan = Atomics.load(this.slots, Slot.FramePlan0 + (frame & 1));
		const words = this.views.heap(Uint32Array);
		const digest = Atomics.load(this.slots, Slot.DigestLists);
		const code = this.digestCode;
		if (digest !== 0 && code) {
			const bytes = this.views.heap(Uint8Array);
			if (digest === DIGEST_FAULT && draws && !this.faulted)
				this.faulted = code.plantFault(words, bytes, from, this.end);
			this.digests ??= new code.FrameDigests();
			this.digests.add(frame, draws, words, bytes, this.start, this.end);
		}
		// Until no build runs, each frame waits for the programs that it draws with, so no frame
		// skips a draw whose result a cache keeps, as a shadow map's that nothing redraws.
		this.backend.waitForPrograms = !this.complete;
		this.backend.replay(words, this.views.heap(Float32Array), from, this.end, words.buffer, draws);
		// A load-only frame drew nothing, so it does not count toward the end of the wait. Without
		// this, the next frame could end the wait only when no build ran before it, and such a
		// frame draws every pipeline anyway. The rule stays as a safeguard: the wait ends only after
		// a frame that drew, whatever a later change lets build between the two frames.
		if (draws && !this.complete) {
			this.drewWaiting = true;
			this.waitedFrame = frame;
		}
		if (this.listing && draws) this.endListing();
	}

	/**
	 * Ends the backend's list of the pipelines built up to the first frame that draws, once that
	 * frame has drawn, counts them, and gives the list to its listener. The builds of later frames
	 * wait until the GPU has finished that frame, so that they do not hold it off the screen.
	 */
	private endListing(): void {
		this.listing = false;
		const listed = this.backend.takeListing();
		this.builtFirst = listed?.pipelines ?? 0;
		// Hold mode, a replay and a recording ask for no warning, as nobody waits for their frames.
		if (DEV && this.warnsOfWaits && this.listBuilds && this.waitingSince !== undefined) {
			const slowest = this.backend.slowestBuilds?.() ?? [];
			const warning = longWaitWarning(
				performance.now() - this.waitingSince,
				this.builtFirst,
				slowest,
			);
			if (warning) console.warn(warning);
		}
		if (this.listBuilds && listed?.list) this.listBuilds(listed.list);
		this.listBuilds = undefined;
		if (!this.finished) return;
		this.backend.holdBuilds = true;
		const release = () => {
			this.backend.holdBuilds = false;
		};
		this.finished().then(release, release);
	}

	/**
	 * Replays the list that a capture draws. While the page's test switch asks for digests, returns
	 * those of every list replayed so far and of the capture's.
	 */
	replayForCapture(list: CaptureList): string[] | undefined {
		const words = this.views.heap(Uint32Array);
		const floats = this.views.heap(Float32Array);
		const code = this.digestCode;
		const digests =
			Atomics.load(this.slots, Slot.DigestLists) !== 0 && code
				? (this.digests ?? new code.FrameDigests()).take(
						list.frame,
						words,
						this.views.heap(Uint8Array),
						list.from,
						list.end,
					)
				: undefined;
		// A capture skips no draw: a program that still waits in a queue compiles at its draw.
		this.backend.waitForPrograms = true;
		this.backend.capturing = true;
		try {
			this.backend.replay(words, floats, list.from, list.end, words.buffer);
		} finally {
			this.backend.capturing = false;
			this.backend.waitForPrograms = !this.complete;
		}
		return digests;
	}

	/**
	 * The list that a capture draws, and the frame whose recording it holds. The list of the frame
	 * taken last draws from the place after the pipelines it creates, which the renderer found when
	 * it prepared the frame. A view that rests records every frame, so the sketch rewrites that
	 * frame's list after the renderer took it, and the pipelines at the front then hold different
	 * words: the draw section is found again, starting no build. A list that a failed device cleared
	 * holds no op, so the other frame's slot then holds the list that drew last, which is the frame
	 * the screen shows. Each list names its own frame, so the returned frame matches the pixels even
	 * when the sketch recorded a later frame into the slot than the one taken last. A list that a
	 * device that the browser took away recorded names that device's objects, so neither it nor its
	 * slot draws. Null when no list draws.
	 */
	private captureRange(frame: number): CaptureList | null {
		const words = this.views.heap(Uint32Array);
		const parity = frame & 1;
		const start = (Atomics.load(this.slots, Slot.DrawListAddress0 + parity) >>> 0) / 4;
		this.end = start + Atomics.load(this.slots, Slot.DrawListWords0 + parity);
		const end = this.end;
		// The sketch records a frame into the list before the thread that draws takes it, so each
		// list names its own frame, which may be ahead of the frame taken last.
		const listFrame = Atomics.load(this.slots, Slot.DrawListFrame0 + parity);
		// A list whose first word is zero is the one a failed device cleared.
		if (listFrame > 0 && this.drawable(parity) && end > start && words[start] !== 0) {
			const found = this.restOf(listFrame);
			const rest =
				end > found && words[found] !== 0 ? found : this.backend.restStart(words, start, end);
			if (end > rest && words[rest] !== 0) return { frame: listFrame, from: rest, end };
		}
		const other = parity ^ 1;
		const otherStart = (Atomics.load(this.slots, Slot.DrawListAddress0 + other) >>> 0) / 4;
		const otherEnd = otherStart + Atomics.load(this.slots, Slot.DrawListWords0 + other);
		const otherFrame = Atomics.load(this.slots, Slot.DrawListFrame0 + other);
		// The other slot may hold a frame that the sketch recorded ahead of the one taken last.
		if (otherFrame > 0 && this.drawable(other) && otherEnd > otherStart && words[otherStart] !== 0)
			return { frame: otherFrame, from: otherStart, end: otherEnd };
		return null;
	}

	/**
	 * True when the list of a frame's parity was recorded for the GPU device that draws now and
	 * under the plan of the frame drawn last. A list of an older plan names textures that a frame
	 * drawn since replaced. A list of a newer plan belongs to a frame that has not drawn, as while it
	 * waits for its pipelines after a restart, so a capture of it would leave out those draws and
	 * write to buffers that only the frame itself makes larger. Before any frame has drawn, the
	 * newest plan counts.
	 */
	private drawable(parity: number): boolean {
		return (
			Atomics.load(this.slots, Slot.FrameEpoch0 + parity) ===
				Atomics.load(this.slots, Slot.GpuEpoch) &&
			Atomics.load(this.slots, Slot.FramePlan0 + parity) ===
				(this.drawnPlan ?? Atomics.load(this.slots, Slot.PlanEpoch))
		);
	}

	/**
	 * Resolves with the list that the capture draws and the frame whose recording it holds, once
	 * the builds that the frames wait for are done, those of that list's draws included. A queued
	 * program that no frame waits for, as a hidden object's, compiles at its draw in the capture's
	 * replay (`replayForCapture`), so the capture skips no draw. Frames go on while it waits, and the
	 * sketch thread records into a taken frame's list again once the next frame is taken, so the
	 * caller replays the list at once, before this thread can take another. It fails when the
	 * renderer is destroyed during the wait, as after a GPU loss, or when the builds take longer
	 * than the wait's limit. It fails then too when no frame came that the GPU can draw, as while the
	 * engine is paused after a loss. A frame that a failure cleared recorded no list, so the capture draws
	 * the other parity's list and names that frame, the one before the taken frame. When both frames
	 * stopped, a later one may still draw, so the capture gives the next frames a moment. Then it
	 * fails with the error that stopped them, as while engine memory stays full.
	 */
	async builtTaken(): Promise<CaptureList> {
		const deadline = performance.now() + BUILD_WAIT_LIMIT_MS;
		let stoppedSince: number | undefined;
		for (;;) {
			if (this.abandoned)
				throw new Error('the GPU was lost or the engine stopped during the capture');
			const frame = Atomics.load(this.slots, Slot.FramesTaken);
			// While the view rests, no frame takes the steps of a queue of builds, so the wait does.
			this.backend.compileStep?.();
			// Finding the list prepares it when no frame prepared it yet, and its pipelines then
			// start to build. The capture waits for the builds that the list draws with, as a frame
			// that waits does, and not for programs of hidden objects that a queue holds: before a
			// frame has drawn, those wait for it, and the capture would wait for good.
			const list = this.captureRange(frame);
			// It also waits for new versions of the pipelines that the frames draw with.
			const waits = this.backend.building && (this.backend.holding || !!this.backend.replacing);
			if (list && !waits) return list;
			if (!list && !waits) {
				const stopped = Atomics.load(this.slots, Slot.FrameStopped);
				if (stopped === 0) stoppedSince = undefined;
				else {
					stoppedSince ??= performance.now();
					if (performance.now() - stoppedSince >= STOPPED_WAIT_MS)
						throw new EngineError(
							`E${stopped}` as ErrorCode,
							'no frame could be captured, because the newest frames stopped before they drew',
						);
				}
			}
			if (performance.now() >= deadline)
				throw new Error(
					this.backend.building
						? `the frame's pipelines were still building after ${BUILD_WAIT_LIMIT_MS / 1000} s`
						: `no frame came to capture within ${BUILD_WAIT_LIMIT_MS / 1000} s, as while the engine is paused after the GPU was lost`,
				);
			await new Promise((resolve) => setTimeout(resolve, BUILD_POLL_MS));
		}
	}

	/** Ends every wait for builds, for a renderer that is destroyed. */
	abandon(): void {
		this.abandoned = true;
	}

	/**
	 * Finds the list of `frame`, and returns where the rest of the list starts. Frames only grow,
	 * so the pipelines of a list start to build only for a frame newer than any prepared before.
	 * An older frame, such as one that a capture replays while the loop has prepared the next,
	 * reuses the place that its list's preparation found.
	 */
	private restOf(frame: number): number {
		const parity = frame & 1;
		// The address is stored in the shared Int32 slots, so it reads signed above 2 GiB. The
		// page may raise the memory's maximum to 4096 MiB (hard rule 31).
		const start = (Atomics.load(this.slots, Slot.DrawListAddress0 + parity) >>> 0) / 4;
		this.start = start;
		this.end = start + Atomics.load(this.slots, Slot.DrawListWords0 + parity);
		if (frameAfter(frame, this.prepared)) {
			// Once a build ahead stalled a frame, the builds ahead that remain wait for a switch.
			this.backend.holdAhead = Atomics.load(this.slots, Slot.BuildsAheadStall) !== 0;
			this.rests[parity] = this.backend.prepare(
				this.views.heap(Uint32Array),
				start,
				this.end,
				frameBuildsAhead(this.slots, frame),
				aheadPresetOf(this.slots, frame),
			);
			this.prepared = frame;
		}
		return this.rests[parity] as number;
	}
}
