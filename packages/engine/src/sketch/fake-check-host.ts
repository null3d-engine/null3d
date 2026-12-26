// A fake thread that draws for the tests of the calibration. The clock and the
// frames come from the host, so a test covers a warm-up and a sustained window without waiting:
// each drawn frame advances the host's clock by the current preset's frame interval, and records
// that interval.

import { STUCK_BUILD_MS } from '../gpu/running-builds';
import type { CalibrationTiming, PresetCheck, RoomReading } from '../quality/check';
import { presetIndex, QUALITY_PRESETS, type QualityPreset } from '../quality/presets';
import { createMetricsBuffer, FrameRecorder, Role, SAMPLED_EVERY } from '../shared/metrics';
import type { CheckHost } from './preset-check';

/** The clock's step in ms while pipelines build. */
const FRAME_MS = 1000 / 60;

/** How long after the scene settled the GPU is lost, past the check's quiet time. */
const LOSS_MS = 1000;

/** The pipelines that a switch builds for a preset whose pipelines were not built. */
const PRESET_PIPELINES = 12;

/** What a test's host answers. */
export interface HostOptions {
	/** The longest wait of the probe for a build stall before the first frame, in ms. */
	stallProbeMs?: number;
	/**
	 * A pipeline that builds from `fromMs`, or from the start, until the clock reaches `untilMs`,
	 * while the frames draw at `fps`. As the thread that draws does, the host stops counting it as
	 * a build once it has compiled for a stuck build's time.
	 */
	building?: { fromMs?: number; untilMs: number; fps: number };
	/** `count` builds one after another from `fromMs`, each for `eachMs`, while the frames draw at `fps`. */
	chain?: { fromMs: number; eachMs: number; count: number; fps: number };
	/**
	 * A pipeline that starts at `atMs` and builds until `untilMs`, while the frames draw at `fps`,
	 * between two reads of whether a build runs: only the count of started builds shows it.
	 */
	quickBuild?: { atMs: number; untilMs: number; fps: number };
	/** The reading of the room for the next preset up, once one ended. */
	roomReading?: RoomReading;
	/** True where each preset builds its pipelines at the switch to it, not ahead of it. */
	buildsAtSwitch?: boolean;
	/** The frame rate at each preset; an absent preset draws at 60. */
	rates?: Partial<Record<QualityPreset, number>>;
	start?: QualityPreset;
	/** The time, in ms on the host's clock, at which the scene has settled. */
	settledAt?: number;
	/** The time, in ms on the host's clock, at which the scene's settling fails. */
	failedAt?: number;
	/** The longest completed interval, in ms, of the first `slowFrames` frames. */
	slowFrames?: number;
	/** An interval, in ms, carried by one frame part way through the check, as a hidden page's. */
	resumeMs?: number;
	/** The clock time, in ms, at which that frame comes. */
	resumeAt?: number;
	/** The check's times, where a test shortens them. */
	timing?: Partial<CalibrationTiming>;
	/**
	 * The preset whose frames stop coming once it runs: from then, the clock moves on with the
	 * page's own time, as a stalled thread that draws leaves it.
	 */
	stallsOn?: QualityPreset;
	/** With `stallsOn`, the ms on the host's clock that the preset draws before its frames stop. */
	stallsAfterMs?: number;
	/**
	 * The preset whose switch holds the frames for `forMs` of the page's own time, as a thread that
	 * draws holds while it builds at the switch: the clock moves on with the page's time. With
	 * `loses`, the GPU was lost meanwhile.
	 */
	stallsInSwitch?: { preset: QualityPreset; forMs: number; loses?: boolean };
	/**
	 * The preset during whose first frame the page goes into the background for `forMs` of the
	 * page's own time: no frame comes meanwhile, and the page counts a return once it shows again.
	 * The frame then comes `gapMs` after the return, as on a page whose first frame back is slow.
	 */
	hidesOn?: { preset: QualityPreset; forMs: number; gapMs?: number };
	/** The time, in ms, that each preset's pipelines take to build at its first switch. */
	buildMs?: Partial<Record<QualityPreset, number>>;
	/**
	 * True where no frame counted the `switchPipelines` before the calibration, which asks for the
	 * count of each preset and gets it a few frames later, or with 'never' not at all.
	 */
	countsLate?: boolean | 'never';
	/** The pipelines that the switch to each preset builds, which the host counted ahead. */
	switchPipelines?: Partial<Record<QualityPreset, number>>;
	/**
	 * True where the frames of the other presets asked for their pipelines before the calibration,
	 * and a stall held them: the thread that draws counts a held pipeline as started when a frame
	 * asks for it, so the count of started pipelines does not grow when a switch builds it.
	 */
	heldAhead?: boolean;
	/** The pipelines that start while the switch to each preset builds, beside any counted for it. */
	startsAtSwitch?: Partial<Record<QualityPreset, number>>;
	/** The presets whose pipelines were built ahead, before the calibration, besides the start's. */
	prebuilt?: readonly QualityPreset[];
	/**
	 * The clock time, in ms, until which the `prebuilt` presets build ahead behind the frames, for
	 * all of them or for each: a switch to one of them before its time builds its pipelines in its
	 * frames.
	 */
	aheadUntil?: number | Partial<Record<QualityPreset, number>>;
	/**
	 * The ms that the builds ahead of each preset above the start take after the calibration handed
	 * its round after the load as the room's reading, where the reading during the load found none:
	 * the next preset's begin at once, and each later one's when the climb first asks for it.
	 */
	aheadAfterRoomMs?: number | Partial<Record<QualityPreset, number>>;
	/** With `aheadAfterRoomMs`, all of them build in one pass, which each switch waits for. */
	aheadAfterRoomWhole?: boolean;
	/** The engine stops once the check has switched back to this preset. */
	stopsAfterRestore?: QualityPreset;
	/** The display's refresh rate, 60 without it. */
	refreshHz?: number;
	/**
	 * The refresh rate that the meter reads until the scene settles, as a phone's display slows
	 * while a still loading screen shows; `refreshHz` without it.
	 */
	loadRefreshHz?: number;
	/** A rate that the meter reads from a time on the host's clock, as a GPU that falls behind gives. */
	meterFrom?: { at: number; hz: number };
	/**
	 * The page's readings of the display from its own frame callbacks, one at the end of each block
	 * of `blockMs`: `hz`, or `slowHz` for a block that began before `slowUntil`, as under a still
	 * loading screen. Without it the page reads no display.
	 */
	page?: { hz: number; blockMs: number; slowHz?: number; slowUntil?: number };
	/** How long the GPU takes over each frame, in ms. */
	busyMs?: number;
	/**
	 * The GPU time that the timer queries give for each frame while a reader samples them, in ms;
	 * without it, no timer.
	 */
	gpuMs?: number;
	/**
	 * The timer times one frame in this many while a reader asks for every frame, as a timer whose
	 * readbacks lag; 1 without it. Otherwise it times one in `SAMPLED_EVERY`.
	 */
	gpuEvery?: number;
	/** True where one thread runs both the sketch's step and the frame's draw. */
	stepSharesDraw?: boolean;
	/** The CPU time of each frame's draw, in ms, 1 without it. */
	drawMs?: number;
	/** The CPU time of the sketch's step for each frame, in ms; without it, no records. */
	stepMs?: number;
	/** The report delay that the thread that draws measured, in ms, 0 without it. */
	reportMs?: number;
	/** The rate that a preset draws at in its first window only, as a hitch gives. */
	hitch?: { preset: QualityPreset; fps: number; untilMs: number };
	/** The preset whose frames lose the GPU once, a while after the scene has settled. */
	losesAt?: QualityPreset;
	highest?: QualityPreset;
	/** The page's highest target, 60 without it. */
	maxTargetFps?: number;
}

/**
 * A host whose presets draw at the given rates. It records what it measured, what the check asked
 * for, the rounds that it handed on and the frames that it drew.
 */
export function fakeCheckHost(options: HostOptions = {}) {
	const {
		rates = {},
		start = 'high',
		settledAt = 0,
		slowFrames = 0,
		resumeMs,
		resumeAt = Number.POSITIVE_INFINITY,
	} = options;
	const metrics = createMetricsBuffer(false, 0);
	const presented = new FrameRecorder(metrics, Role.Render);
	const completed = new FrameRecorder(metrics, Role.Completion);
	const gpu = new FrameRecorder(metrics, Role.Gpu);
	const sketch = new FrameRecorder(metrics, Role.Sketch);
	presented.setRefreshHz(options.loadRefreshHz ?? options.refreshHz ?? 60);
	completed.setReportMs(options.reportMs ?? 0);
	let clock = 0;
	/** The page's time at which the frames stopped, as `stallsOn` asks. */
	let stalledSince: number | undefined;
	/** The page's time at which the page went into the background, as `hidesOn` asks. */
	let hiddenSince: number | undefined;
	/** The page's time at which it showed again, while its first frame back has not come. */
	let shownSince: number | undefined;
	/** The host's clock when the page showed again. */
	let shownAt: number | undefined;
	let hid = false;
	let frame = 0;
	let preset = start;
	let resumed = false;
	let resumes = 0;
	let losses = 0;
	let pipelines = options.heldAhead
		? Object.values(options.switchPipelines ?? {}).reduce((sum, count) => sum + count, 0)
		: 0;
	/** When the preset that runs drew first. */
	let switchedAt = 0;
	const lowerCalls: QualityPreset[] = [];
	/** The clock when the calibration first asked for the count of each preset's switch. */
	const countAsked = new Map<QualityPreset, number>();
	const counted = (to: QualityPreset) =>
		options.countsLate === true &&
		clock > (countAsked.get(to) ?? Number.POSITIVE_INFINITY) + 2 * FRAME_MS;
	const restoreCalls: QualityPreset[] = [];
	const backCalls: QualityPreset[] = [];
	/** The clock at each switch that lowers or restores. */
	const changedAt: number[] = [];
	const held: QualityPreset[] = [];
	const heard: PresetCheck[] = [];
	/** The presets whose pipelines are built. */
	const built = new Set<QualityPreset>([start]);
	const { aheadUntil = 0 } = options;
	/** The readings of the room that the calibration handed over after the load. */
	const roomsAfterLoad: RoomReading[] = [];
	/** The clock time at which each preset's builds ahead after a reading after the load began. */
	const aheadAfterRoom = new Map<QualityPreset, number>();
	const above = QUALITY_PRESETS.filter((each) => presetIndex(each) > presetIndex(start));
	/** The ms that `preset`'s builds ahead take after a reading after the load. */
	const afterRoomMs = (preset: QualityPreset) => {
		const ms = options.aheadAfterRoomMs ?? 0;
		return typeof ms === 'number' ? ms : (ms[preset] ?? 0);
	};
	/** The clock time at which `preset`'s builds ahead after a reading after the load end. */
	const afterRoomEnd = (preset: QualityPreset): number => {
		const began = aheadAfterRoom.get(preset);
		if (began === undefined) return Number.POSITIVE_INFINITY;
		if (!options.aheadAfterRoomWhole) return began + afterRoomMs(preset);
		return above.reduce((end, each) => end + afterRoomMs(each), began);
	};
	/** The presets that build ahead: the `prebuilt` ones, and those above the start after a reading. */
	const aheadPresets = (): readonly QualityPreset[] =>
		aheadAfterRoom.size === 0 ? (options.prebuilt ?? []) : above;
	/** True while `preset`, one of the presets that build ahead, still builds ahead. */
	const aheadBuilding = (preset: QualityPreset) => {
		if (aheadAfterRoom.size === 0)
			return clock < (typeof aheadUntil === 'number' ? aheadUntil : (aheadUntil[preset] ?? 0));
		// A later preset begins as the climb asks for it, once the one before it has built.
		if (!aheadAfterRoom.has(preset)) {
			const before = above[above.indexOf(preset) - 1];
			if (before === undefined || clock < afterRoomEnd(before)) return true;
			aheadAfterRoom.set(preset, clock);
		}
		return clock < afterRoomEnd(preset);
	};
	/** Adds the presets built ahead once their builds ended. */
	const builtAhead = () => {
		for (const each of aheadPresets())
			if (aheadAfterRoom.size === 0 ? !aheadBuilding(each) : clock >= afterRoomEnd(each))
				built.add(each);
	};
	builtAhead();
	let draws = 0;
	let restoredAt = 0;
	/** The builds of `chain` that have started by the clock. */
	const chainStarted = (chain: NonNullable<HostOptions['chain']>) =>
		clock < chain.fromMs
			? 0
			: Math.min(chain.count, Math.floor((clock - chain.fromMs) / chain.eachMs) + 1);
	/** True while a build of `chain` runs. */
	const chainRuns = (chain: NonNullable<HostOptions['chain']>) =>
		clock >= chain.fromMs && clock < chain.fromMs + chain.count * chain.eachMs;
	const host: CheckHost & {
		lowerCalls: QualityPreset[];
		restoreCalls: QualityPreset[];
		backCalls: QualityPreset[];
		changedAt: number[];
		held: QualityPreset[];
		heard: PresetCheck[];
		roomsAfterLoad: RoomReading[];
		draws: number;
		drawsSinceRestore: number;
		clock: number;
		shownAt: number | undefined;
	} = {
		metrics,
		get preset() {
			return preset;
		},
		now: () =>
			clock +
			(stalledSince === undefined ? 0 : performance.now() - stalledSince) +
			(hiddenSince === undefined ? 0 : performance.now() - hiddenSince) +
			(shownSince === undefined ? 0 : performance.now() - shownSince),
		settled: () => clock >= settledAt,
		failed: () => clock >= (options.failedAt ?? Number.POSITIVE_INFINITY),
		highest: options.highest ?? 'ultra',
		timing: options.timing,
		lowerCalls,
		restoreCalls,
		backCalls,
		changedAt,
		held,
		heard,
		roomsAfterLoad,
		get draws() {
			return draws;
		},
		get drawsSinceRestore() {
			return draws - restoredAt;
		},
		get clock() {
			return clock;
		},
		get shownAt() {
			return shownAt;
		},
		async change(check, to, building) {
			// A step down before the check's end lowers; a step up, or the check's last one, restores.
			const restores = check.endedAt !== undefined || presetIndex(to) > presetIndex(preset);
			(restores ? restoreCalls : lowerCalls).push(to);
			changedAt.push(clock);
			heard.push(check);
			preset = to;
			builtAhead();
			const { stallsInSwitch } = options;
			if (stallsInSwitch?.preset === to) {
				const since = performance.now();
				stalledSince = since;
				await new Promise((resolve) => setTimeout(resolve, stallsInSwitch.forMs));
				clock += performance.now() - since;
				stalledSince = undefined;
				if (stallsInSwitch.loses) losses++;
			}
			// Pipelines that frames counted for the switch started when those frames asked for them.
			if (!built.has(to) && !options.heldAhead && options.switchPipelines?.[to] === undefined)
				pipelines += PRESET_PIPELINES;
			if (!built.has(to)) pipelines += options.startsAtSwitch?.[to] ?? 0;
			const builtAt = clock + (built.has(to) ? 0 : (options.buildMs?.[to] ?? 0));
			while (clock < builtAt) {
				clock += FRAME_MS;
				if (building && !building()) return;
			}
			built.add(to);
			switchedAt = clock;
			if (restores) restoredAt = draws;
		},
		async back(check, to) {
			if (!built.has(to)) throw new Error(`${to} has pipelines to build`);
			backCalls.push(to);
			heard.push(check);
			preset = to;
		},
		async hold() {
			held.push(preset);
		},
		async drawFrame() {
			const { stopsAfterRestore } = options;
			if (stopsAfterRestore && restoreCalls.at(-1) === stopsAfterRestore) return false;
			if (preset === options.stallsOn && clock - switchedAt >= (options.stallsAfterMs ?? 0)) {
				stalledSince ??= performance.now();
				return new Promise<boolean>(() => {});
			}
			const { hidesOn } = options;
			if (hidesOn && preset === hidesOn.preset && !hid) {
				hid = true;
				const since = performance.now();
				hiddenSince = since;
				await new Promise((resolve) => setTimeout(resolve, hidesOn.forMs));
				clock += performance.now() - since;
				hiddenSince = undefined;
				resumes++;
				shownAt = clock;
				const shown = performance.now();
				shownSince = shown;
				await new Promise((resolve) => setTimeout(resolve, hidesOn.gapMs ?? 0));
				clock += performance.now() - shown;
				shownSince = undefined;
			}
			draws++;
			frame++;
			const { meterFrom } = options;
			if (meterFrom && clock >= meterFrom.at) presented.setRefreshHz(meterFrom.hz);
			else if (clock >= settledAt) presented.setRefreshHz(options.refreshHz ?? 60);
			if (!resumed && clock >= resumeAt && resumeMs !== undefined) {
				resumed = true;
				resumes++;
				clock += resumeMs;
				for (const recorder of [presented, completed]) {
					recorder.begin(frame);
					recorder.interval(resumeMs);
					recorder.commit(1);
				}
				return true;
			}
			if (preset === options.losesAt && losses === 0 && clock >= settledAt + LOSS_MS) {
				losses++;
				built.clear();
			}
			const { hitch } = options;
			const slow = hitch?.preset === preset && clock - switchedAt < hitch.untilMs;
			const { building, quickBuild, chain } = options;
			const quick = quickBuild && clock >= quickBuild.atMs && clock < quickBuild.untilMs;
			const busy = building !== undefined && clock < building.untilMs;
			const chained = chain && chainRuns(chain);
			const fps = busy ? building.fps : quick ? quickBuild.fps : chained ? chain.fps : undefined;
			const interval = 1000 / (fps ?? (slow ? hitch.fps : (rates[preset] ?? 60)));
			clock += interval;
			const completedInterval = draws <= slowFrames ? 1000 : interval;
			presented.begin(frame);
			presented.interval(interval);
			presented.commit(options.drawMs ?? 1);
			completed.begin(frame);
			completed.interval(completedInterval);
			completed.commit(options.busyMs ?? 1);
			const lags = gpu.timesEveryFrame && frame % (options.gpuEvery ?? 1) !== 0;
			if (options.gpuMs !== undefined && gpu.timesFrame(frame, SAMPLED_EVERY) && !lags) {
				gpu.begin(frame);
				gpu.commit(options.gpuMs);
			}
			if (options.stepMs !== undefined) {
				sketch.begin(frame);
				sketch.commit(options.stepMs);
			}
			return true;
		},
		uploading: () => false,
		maxTargetFps: options.maxTargetFps ?? 60,
		stepSharesDraw: options.stepSharesDraw,
		pageDisplay: options.page
			? () => {
					const {
						hz,
						blockMs,
						slowHz = hz,
						slowUntil = 0,
					} = options.page as NonNullable<HostOptions['page']>;
					const readings = Math.floor(clock / blockMs);
					const began = (readings - 1) * blockMs;
					return { readings, hz: readings === 0 ? 0 : began < slowUntil ? slowHz : hz };
				}
			: undefined,
		resumes: () => resumes,
		away: () => hiddenSince !== undefined,
		losses: () => losses,
		pipelinesStarted: () =>
			pipelines +
			(options.quickBuild && clock >= options.quickBuild.atMs ? 1 : 0) +
			(options.chain ? chainStarted(options.chain) : 0),
		pipelinesBuilding: () => {
			const { building, chain } = options;
			if (chain && chainRuns(chain)) return true;
			if (!building || clock >= building.untilMs) return false;
			return clock - (building.fromMs ?? 0) < STUCK_BUILD_MS;
		},
		switchPipelines: (to) =>
			options.countsLate && !counted(to) ? undefined : options.switchPipelines?.[to],
		...(options.countsLate && {
			countsSwitch: (to: QualityPreset) => {
				if (!countAsked.has(to)) countAsked.set(to, clock);
				return !counted(to);
			},
		}),
		stallProbeMs: () => options.stallProbeMs ?? 0,
		roomReading: () => options.roomReading,
		roomAfterLoad: (reading: RoomReading) => {
			roomsAfterLoad.push(reading);
			if (options.aheadAfterRoomMs === undefined || options.roomReading?.found !== false) return;
			for (const each of options.aheadAfterRoomWhole ? above : above.slice(0, 1))
				if (!aheadAfterRoom.has(each)) aheadAfterRoom.set(each, clock);
		},
		buildsAtSwitch: () => options.buildsAtSwitch === true,
		...((options.aheadUntil !== undefined || options.aheadAfterRoomMs !== undefined) && {
			aheadBuilding: (to: QualityPreset) => aheadBuilding(to) && aheadPresets().includes(to),
		}),
	};
	return host;
}
