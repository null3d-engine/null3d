// The preset check on a fake thread that draws. The clock and the frames come from the host, so a
// test covers a warm-up and a sustained window without waiting: each drawn frame advances the
// host's clock by the current preset's frame interval, and records that interval.
import { expect, test } from 'bun:test';
import { CHECK_SETTLE_FRAMES, type CheckTiming, type PresetCheck } from '../quality/check';
import type { QualityPreset } from '../quality/presets';
import { createMetricsBuffer, FrameRecorder, Role } from '../shared/metrics';
import { type CheckHost, type CheckStart, checkPreset, checkStart } from './preset-check';

/** What a test's host answers. */
interface HostOptions {
	/** The frame rate at each preset; an absent preset draws at 60. */
	rates?: Partial<Record<QualityPreset, number>>;
	start?: QualityPreset;
	/** The time, in ms on the host's clock, at which the scene has settled. */
	settledAt?: number;
	/** The longest completed interval, in ms, of the first `slowFrames` frames. */
	slowFrames?: number;
	/** An interval, in ms, carried by one frame part way through the check, as a hidden page's. */
	resumeMs?: number;
	/** The clock time, in ms, at which that frame comes. */
	resumeAt?: number;
	/** The check's times, where a test shortens them. */
	timing?: Partial<CheckTiming>;
	/** The engine stops once the check has switched back to this preset. */
	stopsAfterRestore?: QualityPreset;
	highest?: QualityPreset;
	desktop?: boolean;
	userChosen?: boolean;
}

/**
 * A host whose presets draw at the given rates. It records what it measured, what the check asked
 * for, the rounds that it handed on and the frames that it drew.
 */
function host(options: HostOptions = {}) {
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
	presented.setRefreshHz(60);
	let clock = 0;
	let frame = 0;
	let preset = start;
	let resumed = false;
	let resumes = 0;
	const lowerCalls: QualityPreset[] = [];
	const restoreCalls: QualityPreset[] = [];
	const heard: PresetCheck[] = [];
	let draws = 0;
	let restoredAt = 0;
	const host: CheckHost & {
		lowerCalls: QualityPreset[];
		restoreCalls: QualityPreset[];
		heard: PresetCheck[];
		draws: number;
		drawsSinceRestore: number;
		clock: number;
	} = {
		metrics,
		get preset() {
			return preset;
		},
		now: () => clock,
		settled: () => clock >= settledAt,
		highest: options.highest ?? 'ultra',
		desktop: options.desktop ?? false,
		userChosen: options.userChosen ?? false,
		timing: options.timing,
		lowerCalls,
		restoreCalls,
		heard,
		get draws() {
			return draws;
		},
		get drawsSinceRestore() {
			return draws - restoredAt;
		},
		get clock() {
			return clock;
		},
		async lower(check, to) {
			lowerCalls.push(to);
			heard.push(check);
			preset = to;
		},
		async restore(check, to) {
			restoreCalls.push(to);
			heard.push(check);
			preset = to;
			restoredAt = draws;
		},
		async drawFrame() {
			const { stopsAfterRestore } = options;
			if (stopsAfterRestore && restoreCalls.at(-1) === stopsAfterRestore) return false;
			draws++;
			frame++;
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
			const interval = 1000 / (rates[preset] ?? 60);
			clock += interval;
			const completedInterval = draws <= slowFrames ? 1000 : interval;
			presented.begin(frame);
			presented.interval(interval);
			presented.commit(1);
			completed.begin(frame);
			completed.interval(completedInterval);
			completed.commit(1);
			return true;
		},
		uploading: () => false,
		maxTargetFps: 60,
		resumes: () => resumes,
	};
	return host;
}

test('the check waits for the scene to settle, then warms it up, before it measures', async () => {
	// The scene settles a second in, and the check then draws the warm-up and a grace before its
	// first sustained window.
	const check = host({ settledAt: 1000 });
	const result = await checkPreset(check);
	expect(result?.rounds).toHaveLength(1);
	// A second of settling, 300 ms of quiet, the warm-up and the grace all pass before the window.
	expect(check.clock).toBeGreaterThan(1000 + 300 + 3000 + 500 + 1500);
});

test('a scene that never settles is measured once the settle limit passes', async () => {
	// The scene stays busy past the settle limit, and the check warms it up and measures anyway.
	const check = host({ settledAt: Number.POSITIVE_INFINITY, timing: { settleLimitMs: 3000 } });
	const result = await checkPreset(check);
	expect(result?.rounds).toHaveLength(1);
	// The wait ends at the limit, and the warm-up, grace and window follow it.
	expect(check.clock).toBeGreaterThan(3000 + 3000 + 500 + 1500);
});

test('the first frame’s long finish stays inside the warm-up', async () => {
	// The GPU takes a second over each of the first three frames, as it finishes the first frame.
	const check = host({ slowFrames: 3 });
	const result = await checkPreset(check);
	expect(result?.rounds).toHaveLength(1);
	expect(result?.rounds[0]?.completedFps).toBeGreaterThan(50);
});

test('a page that holds its frame rate keeps its preset', async () => {
	const check = host();
	const result = await checkPreset(check);
	expect(result?.rounds).toHaveLength(1);
	expect(check.lowerCalls).toEqual([]);
	expect(result?.endedAt).toBe('high');
});

test('a round during which the page resumed measures again, and keeps the preset', async () => {
	const check = host({ resumeAt: 4000, resumeMs: 10_000 });
	const result = await checkPreset(check);
	expect(check.lowerCalls).toEqual([]);
	expect(result?.rounds).toHaveLength(1);
	expect(result?.rounds[0]?.presentedFps).toBeGreaterThan(50);
});

test('a preset that misses lowers one step, and a step that gains little is taken back', async () => {
	// Both presets draw at 25 frames a second: the lighter preset costs picture and gains nothing.
	const check = host({ rates: { high: 25, medium: 25 } });
	const result = await checkPreset(check);
	expect(check.lowerCalls).toEqual(['medium']);
	expect(check.restoreCalls).toEqual(['high']);
	expect(result?.rounds.map((round) => round.preset)).toEqual(['high', 'medium']);
	expect(result?.endedAt).toBe('high');
	// The take-back tells the page that the check ended at the preset it restored.
	expect(check.heard.at(-1)?.endedAt).toBe('high');
});

test('a check that takes a preset back ends once that preset draws at play’s rate', async () => {
	for (const options of [
		{ rates: { high: 25, medium: 25 } },
		{ rates: { high: 60, ultra: 40 }, desktop: true },
	]) {
		const check = host(options);
		expect((await checkPreset(check))?.endedAt).toBe('high');
		expect(check.drawsSinceRestore).toBeGreaterThanOrEqual(CHECK_SETTLE_FRAMES);
	}
});

test('an engine that stops while the check takes a preset back gives no result', async () => {
	const check = host({ rates: { high: 25, medium: 25 }, stopsAfterRestore: 'high' });
	expect(await checkPreset(check)).toBeUndefined();
	expect(check.restoreCalls).toEqual(['high']);
});

test('a lowering that improves the frame rate is kept', async () => {
	const check = host({ rates: { high: 25, medium: 55 } });
	const result = await checkPreset(check);
	expect(check.lowerCalls).toEqual(['medium']);
	expect(check.restoreCalls).toEqual([]);
	expect(result?.rounds.map((round) => round.preset)).toEqual(['high', 'medium']);
	expect(result?.endedAt).toBe('medium');
});

test('a check lowers at most one step from the preset it started with', async () => {
	// High is far below the target and Low would be faster, but one check never falls to Low.
	const check = host({ rates: { high: 8, medium: 20, low: 60 } });
	const result = await checkPreset(check);
	expect(check.lowerCalls).toEqual(['medium']);
	expect(result?.rounds.map((round) => round.preset)).toEqual(['high', 'medium']);
	expect(result?.endedAt).toBe('medium');
});

test('a check from Low lowers nothing, and ends there', async () => {
	const check = host({ start: 'low', rates: { low: 20 } });
	const result = await checkPreset(check);
	expect(check.lowerCalls).toEqual([]);
	expect(result?.rounds.map((round) => round.preset)).toEqual(['low']);
	expect(result?.endedAt).toBe('low');
});

test('each switch hands on the rounds so far, whose last missed the target', async () => {
	const check = host({ rates: { high: 25, medium: 55 } });
	await checkPreset(check);
	expect(check.heard).toHaveLength(1);
	expect(check.heard[0]?.from).toBe('high');
	expect(check.heard[0]?.rounds.map((round) => round.preset)).toEqual(['high']);
});

test("a check goes on from an earlier start's rounds, and reports them with its own", async () => {
	const earlier: PresetCheck = {
		from: 'high',
		targetFps: 60,
		rounds: [{ preset: 'high', presentedFps: 60, completedFps: 50 }],
		reused: true,
	};
	// The earlier start lowered High to Medium, where this start begins.
	const check = host({ start: 'medium' });
	const result = await checkPreset(check, checkStart('medium', 0, 60, earlier));
	expect(check.lowerCalls).toEqual([]);
	expect(result?.from).toBe('high');
	expect(result?.reused).toBe(false);
	expect(result?.rounds.map((round) => round.preset)).toEqual(['high', 'medium']);
	expect(result?.rounds[0]).toEqual(earlier.rounds[0]);
});

test('a desktop with core WebGPU trials Ultra after High holds comfortably', async () => {
	const check = host({ rates: { high: 60, ultra: 60 }, desktop: true, highest: 'ultra' });
	const result = await checkPreset(check);
	expect(check.restoreCalls).toEqual(['ultra']);
	expect(result?.rounds.map((round) => round.preset)).toEqual(['high', 'ultra']);
	expect(result?.endedAt).toBe('ultra');
});

test('a missing Ultra trial takes High back, and the start keeps it', async () => {
	const check = host({ rates: { high: 60, ultra: 40 }, desktop: true, highest: 'ultra' });
	const result = await checkPreset(check);
	expect(check.restoreCalls).toEqual(['ultra', 'high']);
	expect(result?.rounds.map((round) => round.preset)).toEqual(['high', 'ultra']);
	expect(result?.endedAt).toBe('high');
});

test('no upward trial runs off a desktop, above a visitor choice, or where the path caps High', async () => {
	for (const options of [
		{ desktop: false, highest: 'ultra' as const },
		{ desktop: true, highest: 'ultra' as const, userChosen: true },
		{ desktop: true, highest: 'medium' as const },
	]) {
		const check = host({ ...options, rates: { high: 60 } });
		const result = await checkPreset(check);
		expect(check.restoreCalls).toEqual([]);
		expect(result?.endedAt).toBe('high');
	}
});

test('High that holds only just does not trial Ultra', async () => {
	// 57 frames a second holds the target at 90%, but not comfortably.
	const check = host({ rates: { high: 57 }, desktop: true, highest: 'ultra' });
	const result = await checkPreset(check);
	expect(check.restoreCalls).toEqual([]);
	expect(result?.endedAt).toBe('high');
});

test('a check starts its target at the rate that the meter read before it, once it read one', () => {
	expect(checkStart('high', 0, 60)).toEqual({ from: 'high', targetFps: 0, rounds: [] });
	expect(checkStart('high', 90, 60).targetFps).toBe(60);
	expect(checkStart('high', 30, 60).targetFps).toBe(30);
	expect(checkStart('high', 90, 30).targetFps).toBe(30);
	const earlier: CheckStart = {
		from: 'ultra',
		targetFps: 60,
		rounds: [{ preset: 'ultra', presentedFps: 30, completedFps: 30 }],
	};
	const resumed = checkStart('high', 30, 60, earlier);
	// The earlier start's target stays: a target never falls during a check.
	expect(resumed).toEqual({ from: 'ultra', targetFps: 60, rounds: [...earlier.rounds] });
	expect(resumed.rounds).not.toBe(earlier.rounds);
});
