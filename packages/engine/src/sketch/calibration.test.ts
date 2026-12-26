// The calibration of a first run on a fake thread that draws, which fake-check-host.ts gives.
import { expect, test } from 'bun:test';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { STUCK_BUILD_MS } from '../gpu/running-builds';
import { CalibrationStore } from '../page/calibration-store';
import {
	CALIBRATION_LATE_MS,
	CALIBRATION_LIMIT_MS,
	CALIBRATION_LOAD_MS,
	CALIBRATION_TIMING,
	CHECK_CLEAR_MISS_SHARE,
	CHECK_HOLD_SHARE,
	CHECK_SETTLE_QUIET_MS,
	floorBuildMs,
	type PresetCheck,
	type PresetCheckRound,
	SWITCH_FLOOR_MS,
	slowestSwitches,
} from '../quality/check';
import type { QualityPreset } from '../quality/presets';
import { firstScale } from '../quality/target';
import { FrameRecorder, Role } from '../shared/metrics';
import { type CalibrationPlan, calibratePreset } from './calibration';
import { fakeCheckHost, type HostOptions } from './fake-check-host';
import { checkStart } from './preset-check';

/** The time limits of the checks that wait on real timers, which grow with the run's load. */
const TRIAL_BUDGET_MS = scaledBudget(10_000);
const LONG_TRIAL_BUDGET_MS = scaledBudget(20_000);
const LIMIT_TRIAL_BUDGET_MS = scaledBudget(60_000);

/** Calibrates a phone that starts at Low, up to High, and gives the host, the result and the reports. */
async function calibrate(options: HostOptions = {}, plan: Partial<CalibrationPlan> = {}) {
	const host = fakeCheckHost({ start: 'low', ...options });
	const reports: [done: number, total: number, preset: QualityPreset][] = [];
	const result = await calibratePreset(host, {
		highest: 'high',
		start: checkStart(host.preset, options.refreshHz ?? 60, host.maxTargetFps),
		report: (...report) => reports.push(report),
		...plan,
	});
	return { host, result, reports, measured: result?.rounds.map((round) => round.preset) };
}

/** A localStorage stand-in for the calibration's store. */
function memoryStorage() {
	const items = new Map<string, string>();
	return {
		getItem: (key: string) => items.get(key) ?? null,
		setItem: (key: string, value: string) => void items.set(key, value),
		removeItem: (key: string) => void items.delete(key),
	} as unknown as Storage;
}

/** What the next start of a game plans after it saved `result` as a calibration that ended. */
function nextStart(result: PresetCheck) {
	const storage = memoryStorage();
	const store = new CalibrationStore('game', { storage, page: 1 });
	store.begin();
	store.save(result, true);
	return new CalibrationStore('game', { storage, page: 2 }).plan({ crashed: 0 }, undefined, {
		chooses: true,
		fresh: false,
		replays: false,
		from: 'low',
		ceiling: 'high',
	});
}

/** A frame, and the steps of the fake clock while pipelines build, may pass the limit by this much. */
const FRAME_MS = 50;

test('goes up one preset at a time while each holds, and ends at the ceiling', async () => {
	const { host, result, measured } = await calibrate();
	expect(measured).toEqual(['low', 'medium', 'high']);
	expect(result).toMatchObject({ from: 'low', endedAt: 'high', reused: false, targetFps: 60 });
	expect(host.preset).toBe('high');
	expect(host.backCalls).toEqual([]);
	expect(host.clock).toBeLessThan(CALIBRATION_LIMIT_MS);
});

test(
	'ends a short time past its limit when the frames of a trial stop, keeping the last preset that held',
	async () => {
		const { host, result, measured } = await calibrate({ stallsOn: 'high' });
		expect(measured).toEqual(['low', 'medium']);
		// The preset whose frames stopped counts as one that misses, and the result is final.
		expect(result).toMatchObject({ endedAt: 'medium', times: { stalled: 'high', leftMs: 0 } });
		expect(result?.times?.overrunMs).toBeGreaterThan(0);
		expect(result?.unfinished).toBeUndefined();
		// The calibration switches no more once it ended: the caller does so when frames come again.
		expect(host.preset).toBe('high');
		expect(host.backCalls).toEqual([]);
		// The limit held on the page's own time, though no frame came to end the calibration. The margin
		// holds the fake clock's steps and a timer that a busy machine runs late.
		expect(host.now()).toBeGreaterThan(CALIBRATION_LIMIT_MS);
		expect(host.now()).toBeLessThan(CALIBRATION_LIMIT_MS + 1000 + 500);
	},
	TRIAL_BUDGET_MS,
);

test(
	'keeps a preset that held when its frames stop later, while the climb waits for the next one',
	async () => {
		// Medium holds, then its frames stop while High still builds ahead.
		const { result, measured } = await calibrate({
			prebuilt: ['high'],
			aheadUntil: { high: CALIBRATION_LIMIT_MS * 2 },
			stallsOn: 'medium',
			stallsAfterMs: 1700,
		});
		expect(measured).toEqual(['low', 'medium']);
		expect(result?.endedAt).toBe('medium');
		expect(result?.times?.stalled).toBe('medium');
	},
	TRIAL_BUDGET_MS,
);

test(
	"counts frames that stop in a step down's trial, after its switch built, as a stall of that preset",
	async () => {
		const { host, result, measured } = await calibrate({
			start: 'high',
			rates: { high: 20 },
			prebuilt: ['low', 'medium'],
			aheadUntil: CALIBRATION_LIMIT_MS * 2,
			// The switch to Medium builds and settles, and the frames stop during its trial.
			stallsOn: 'medium',
			stallsAfterMs: 500,
		});
		expect(host.restoreCalls).toEqual(['medium']);
		expect(measured).toEqual(['high']);
		expect(result?.times?.builtAtSwitch).toBe('medium');
		expect(result?.times?.stalled).toBe('medium');
		expect(result?.endedAt).toBe('low');
	},
	TRIAL_BUDGET_MS,
);

/**
 * Calibrates with the switch to Medium holding the frames until well past the limit, from `start`
 * at `rates`, `loses` the GPU meanwhile or not, and waits until the run left behind has gone on.
 * `reportedAtEnd` counts the reports that came before the calibration ended.
 */
const frozenSwitch = async (options: HostOptions = {}, loses = false) => {
	const forMs = CALIBRATION_LIMIT_MS + 2000;
	const run = await calibrate({ ...options, stallsInSwitch: { preset: 'medium', forMs, loses } });
	const reportedAtEnd = run.reports.length;
	await new Promise((resolve) => setTimeout(resolve, forMs - run.host.now() + 2000 + 500));
	return { ...run, reportedAtEnd };
};

test(
	'reports no progress once a stall ended the calibration, though its switch goes on building',
	async () => {
		// Medium's switch still builds when its frames come again, and asks at each frame whether
		// to go on. The page took the end already, and a report then would open its screen again.
		const { host, result, reports, reportedAtEnd } = await frozenSwitch({
			buildMs: { medium: 500 },
		});
		expect(result).toMatchObject({ endedAt: 'low', times: { stalled: 'medium' } });
		expect(host.restoreCalls).toEqual(['medium']);
		expect(reportedAtEnd).toBeGreaterThan(0);
		expect(reports.length).toBe(reportedAtEnd);
	},
	LIMIT_TRIAL_BUDGET_MS,
);

test(
	'switches no more once a stall ended the calibration, though the frames come again',
	async () => {
		// The climb's switch ends with no time left, and the run left behind would switch back to Low.
		const { host, result } = await frozenSwitch();
		expect(result).toMatchObject({ endedAt: 'low', times: { stalled: 'medium' } });
		expect(host.restoreCalls).toEqual(['medium']);
		expect(host.backCalls).toEqual([]);
		expect(host.lowerCalls).toEqual([]);
		// With the GPU lost meanwhile, the switch back would build Low's pipelines on the new device.
		const lost = await frozenSwitch({}, true);
		expect(lost.host.restoreCalls).toEqual(['medium']);
		expect(lost.host.lowerCalls).toEqual([]);
		// A step down's frozen switch ends untested, and the run left behind would hold Medium.
		const down = await frozenSwitch({ start: 'high', rates: { high: 20 } });
		expect(down.result?.times?.stalled).toBe('medium');
		expect(down.host.held).toEqual([]);
	},
	LIMIT_TRIAL_BUDGET_MS,
);

test(
	'ends a short time past its load limit when the frames stop before the scene settles',
	async () => {
		const settleLimitMs = 1000;
		const { host, result } = await calibrate({ stallsOn: 'low', timing: { settleLimitMs } });
		// Nothing was measured, so the preset that runs stays, and no preset counts as stalled.
		expect(result).toMatchObject({ endedAt: 'low', rounds: [] });
		expect(result?.times?.stalled).toBeUndefined();
		expect(host.now()).toBeLessThan(settleLimitMs + 1000 + 500);
	},
	TRIAL_BUDGET_MS,
);

/** The background time of `hidden`: until well past the limit's end on the page's own time. */
const HIDDEN_MS = CALIBRATION_LIMIT_MS + 1500;

/**
 * Calibrates with the page in the background as Medium's first frame waits, for `HIDDEN_MS`, and
 * that frame `gapMs` after the page shows again.
 */
const hidden = (gapMs = 0) => calibrate({ hidesOn: { preset: 'medium', forMs: HIDDEN_MS, gapMs } });

test(
	'a page hidden during a trial for longer than the limit ends no calibration as stalled',
	async () => {
		const forMs = HIDDEN_MS;
		const { host, result, measured } = await hidden();
		// The calibration's clock left the hidden time out, so it went on and climbed as before.
		expect(result?.times?.stalled).toBeUndefined();
		expect(result?.times?.overrunMs).toBeUndefined();
		expect(host.now()).toBeGreaterThan(forMs);
		expect(measured).toEqual(['low', 'medium', 'high']);
		expect(result?.endedAt).toBe('high');
		expect(result?.times?.leftMs).toBeGreaterThan(0);
	},
	LONG_TRIAL_BUDGET_MS,
);

test(
	'ends a climb whose switch builds and freezes past the limit unfinished at the held preset, and the next start skips it',
	async () => {
		const climb = { buildsAtSwitch: true, stallsOn: 'medium' } as const;
		const { host, result, measured } = await calibrate(climb);
		expect(measured).toEqual(['low']);
		// The build at the switch was the calibration's own choice, so Medium is untested, not stalled.
		expect(result).toMatchObject({ endedAt: 'low', unfinished: true });
		expect(result?.times?.stalled).toBeUndefined();
		expect(result?.times?.overrunMs).toBeGreaterThan(0);
		expect(result?.times?.overranSwitch?.preset).toBe('medium');
		const switchMs = result?.times?.overranSwitch?.switchMs as number;
		expect(switchMs).toBeGreaterThan(1000);
		// It ended on time, though the switch's frames never came.
		expect(host.now()).toBeLessThan(CALIBRATION_LIMIT_MS + 1000 + 500);
		// The next start's estimate holds the stored time of that switch, so the climb stops before it.
		const next = await calibrate(climb, {
			switches: { built: [], times: { switchMs, pipelineMs: 0 } },
		});
		expect(next.measured).toEqual(['low']);
		expect(next.result).toMatchObject({ endedAt: 'low', unfinished: true });
		expect(next.host.restoreCalls).toEqual([]);
		expect(next.result?.times?.overrunMs).toBeUndefined();
		// A switch to a preset that the browser built already builds nothing, so its frozen frames are
		// the preset's own: it stalled, and the store keeps no switch time for it.
		const warm = await calibrate(climb, { switches: { built: ['medium'] } });
		expect(warm.result).toMatchObject({ endedAt: 'low', times: { stalled: 'medium' } });
		expect(warm.result?.unfinished).toBeUndefined();
		expect(warm.result?.times?.overranSwitch).toBeUndefined();
	},
	LONG_TRIAL_BUDGET_MS,
);

test(
	'retries once a climb whose cold switch froze, as its build then comes from the cache, and marks a second freeze',
	async () => {
		const stored = { built: [], times: { switchMs: 5000, pipelineMs: 0 } };
		// The stored time alone stops the climb before Medium.
		const held = await calibrate({ buildsAtSwitch: true }, { switches: stored });
		expect(held.measured).toEqual(['low']);
		// The retry leaves that time out of Medium's estimate, and Medium's round comes.
		const retry = { switches: { ...stored, warm: 'medium' as const } };
		const fits = await calibrate({ buildsAtSwitch: true }, retry);
		expect(fits.measured).toEqual(['low', 'medium']);
		// The mark spares Medium's build alone: High's stored estimate still stops the climb.
		expect(fits.result).toMatchObject({ endedAt: 'medium', unfinished: true });
		// A retry that froze too says so, and the store then holds Medium back.
		const froze = await calibrate({ buildsAtSwitch: true, stallsOn: 'medium' }, retry);
		expect(froze.result).toMatchObject({
			endedAt: 'low',
			unfinished: true,
			times: { overranSwitch: { preset: 'medium', warm: true } },
		});
	},
	LONG_TRIAL_BUDGET_MS,
);

test(
	'a first frame back that comes within a second of the return ends no calibration as stalled',
	async () => {
		const { result, measured } = await hidden(400);
		expect(result?.times?.stalled).toBeUndefined();
		expect(measured).toEqual(['low', 'medium', 'high']);
		expect(result?.endedAt).toBe('high');
	},
	LONG_TRIAL_BUDGET_MS,
);

test(
	'a first frame back that does not come within a second of the return ends the calibration stalled',
	async () => {
		const { host, result, measured } = await hidden(3000);
		expect(result?.times?.stalled).toBe('medium');
		expect(measured).toEqual(['low']);
		expect(result?.endedAt).toBe('low');
		// It ended a second after the return, which the watch notices within its look while away.
		const sinceReturn = host.now() - (host.shownAt as number);
		expect(sinceReturn).toBeGreaterThanOrEqual(1000);
		expect(sinceReturn).toBeLessThan(1000 + 250 + 300);
	},
	LONG_TRIAL_BUDGET_MS,
);

test(
	'a slow first frame back in the late trial ends it at the hard limit, not past it',
	async () => {
		const { host, result } = await calibrate(
			{
				start: 'medium',
				rates: { medium: 6, low: 16 },
				// The page hides as the lighter preset's first frame waits, and that frame comes long
				// after the page shows again.
				hidesOn: { preset: 'low', forMs: 300, gapMs: 5000 },
			},
			{ spentMs: 4200 },
		);
		expect(result).toMatchObject({ endedAt: 'low', unfinished: true });
		expect(result?.times?.overrunMs).toBeGreaterThanOrEqual(0);
		expect(result?.times?.overrunMs).toBeLessThanOrEqual(CALIBRATION_LATE_MS + 250);
		expect(host.now() - (host.shownAt as number)).toBeGreaterThanOrEqual(1000);
	},
	TRIAL_BUDGET_MS,
);

test(
	'a long hidden tab and a slow first frame back in the late trial end it at the hard limit',
	async () => {
		const { result } = await calibrate(
			{
				start: 'medium',
				rates: { medium: 6, low: 16 },
				hidesOn: { preset: 'low', forMs: 3000, gapMs: 5000 },
			},
			{ spentMs: 4200 },
		);
		expect(result).toMatchObject({ endedAt: 'low', unfinished: true });
		expect(result?.times?.overrunMs).toBeLessThanOrEqual(CALIBRATION_LATE_MS + 250);
	},
	TRIAL_BUDGET_MS,
);

test(
	'a slow first frame back in the late trial still measures the lighter preset when time remains',
	async () => {
		const { result } = await calibrate(
			{
				start: 'medium',
				rates: { medium: 6, low: 16 },
				hidesOn: { preset: 'low', forMs: 300, gapMs: 800 },
			},
			{ spentMs: 4200 },
		);
		expect(result?.rounds.map((round) => round.preset)).toEqual(['medium', 'low']);
		expect(result).toMatchObject({ endedAt: 'low' });
		expect(result?.unfinished).toBeUndefined();
		expect(result?.times?.overrunMs).toBeUndefined();
	},
	TRIAL_BUDGET_MS,
);

test('a calibration whose frames keep coming ends with no stall and leaves no timer behind', async () => {
	const realSet = globalThis.setTimeout;
	const realClear = globalThis.clearTimeout;
	const pending = new Set<unknown>();
	globalThis.setTimeout = ((run: () => void, ms?: number) => {
		const id = realSet(() => {
			pending.delete(id);
			run();
		}, ms);
		pending.add(id);
		return id;
	}) as typeof setTimeout;
	globalThis.clearTimeout = ((id: Parameters<typeof clearTimeout>[0]) => {
		pending.delete(id);
		realClear(id);
	}) as typeof clearTimeout;
	try {
		const { result, measured } = await calibrate({ buildMs: { medium: 400, high: 600 } });
		expect(measured).toEqual(['low', 'medium', 'high']);
		expect(result?.times?.stalled).toBeUndefined();
		expect(pending.size).toBe(0);
	} finally {
		globalThis.setTimeout = realSet;
		globalThis.clearTimeout = realClear;
	}
});

test('a round after a switch gives the switch time and the pipelines that it built', async () => {
	const { result } = await calibrate({ buildMs: { medium: 400, high: 600 } });
	const [low, medium, high] = result?.rounds ?? [];
	expect(low?.switchMs).toBeUndefined();
	expect(medium?.pipelines).toBeGreaterThan(0);
	expect(medium?.switchMs).toBeGreaterThanOrEqual(400);
	expect(high?.switchMs).toBeGreaterThanOrEqual(600);
});

test('a switch to a preset whose pipelines were built ahead builds none and costs a few frames', async () => {
	const { result } = await calibrate({
		buildMs: { medium: 400, high: 600 },
		prebuilt: ['medium', 'high'],
	});
	const switches = result?.rounds.slice(1) ?? [];
	expect(switches.map((round) => round.pipelines)).toEqual([0, 0]);
	for (const round of switches) expect(round.switchMs).toBeLessThan(100);
});

test('waits for the builds ahead before each switch, so no switch builds a pipeline', async () => {
	// The builds ahead end after the first round, which would otherwise switch to Medium at once.
	const aheadUntil = 2500;
	const { host, result, measured } = await calibrate({
		buildMs: { medium: 400, high: 600 },
		prebuilt: ['medium', 'high'],
		aheadUntil,
	});
	expect(measured).toEqual(['low', 'medium', 'high']);
	expect(result?.rounds.slice(1).map((round) => round.pipelines)).toEqual([0, 0]);
	expect(result?.times?.unbuilt).toBeUndefined();
	expect(host.clock).toBeGreaterThan(aheadUntil);
});

test('climbs to no preset whose builds ahead outlast the limit, and records which one', async () => {
	const { host, result, measured } = await calibrate({
		prebuilt: ['medium', 'high'],
		aheadUntil: CALIBRATION_LIMIT_MS * 2,
	});
	expect(measured).toEqual(['low']);
	expect(result).toMatchObject({ endedAt: 'low', unfinished: true });
	expect(result?.times?.unbuilt).toBe('medium');
	expect(host.restoreCalls).toEqual([]);
});

test('steps down from a preset that misses though the builds ahead outlast the limit, and records the build', async () => {
	const { host, result, measured } = await calibrate({
		start: 'high',
		rates: { high: 20 },
		prebuilt: ['low', 'medium'],
		aheadUntil: CALIBRATION_LIMIT_MS * 2,
	});
	// The step down waited while a trial and its build still fitted, then switched and built.
	expect(host.restoreCalls).toEqual(['medium']);
	expect(measured).toEqual(['high', 'medium']);
	expect(result?.rounds[1]?.pipelines).toBeGreaterThan(0);
	expect(result?.times?.builtAtSwitch).toBe('medium');
	expect(result?.endedAt).toBe('medium');
});

test(
	'keeps the preset of a step down whose switch builds and runs past the limit, and records the overrun',
	async () => {
		const { host, result, measured } = await calibrate({
			start: 'high',
			rates: { high: 20 },
			prebuilt: ['low', 'medium'],
			aheadUntil: CALIBRATION_LIMIT_MS * 2,
			// The switch to Medium builds its pipelines in its frames, which stop until past the limit.
			stallsOn: 'medium',
		});
		expect(host.restoreCalls).toEqual(['medium']);
		expect(measured).toEqual(['high']);
		// The step down was the calibration's own choice and the safe way, so its preset stays.
		expect(result?.endedAt).toBe('medium');
		expect(result?.times?.builtAtSwitch).toBe('medium');
		expect(result?.times?.stalled).toBeUndefined();
		expect(result?.times?.overrunMs).toBeGreaterThan(0);
	},
	TRIAL_BUDGET_MS,
);

test('switches once the target preset has built ahead, while the scene still builds its own content', async () => {
	const aheadUntil = 3000;
	// A game that streams content compiles one shader after another, from before the target preset
	// has built ahead until after.
	const chain = { fromMs: aheadUntil - 1000, eachMs: 500, count: 4, fps: 60 };
	const { host, result } = await calibrate({ prebuilt: ['medium', 'high'], aheadUntil, chain });
	expect(host.restoreCalls[0]).toBe('medium');
	expect(host.changedAt[0]).toBeGreaterThanOrEqual(aheadUntil);
	expect(host.changedAt[0]).toBeLessThan(aheadUntil + FRAME_MS);
	expect(result?.rounds[1]).toMatchObject({ preset: 'medium', pipelines: 0 });
	expect(result?.times?.unbuilt).toBeUndefined();
});

test("switches once the target preset has built ahead, while another preset's builds ahead still run", async () => {
	const { host, result, measured } = await calibrate({
		prebuilt: ['medium', 'high'],
		aheadUntil: { medium: 1500, high: CALIBRATION_LIMIT_MS * 2 },
	});
	expect(host.restoreCalls[0]).toBe('medium');
	expect(measured?.slice(0, 2)).toEqual(['low', 'medium']);
	expect(result?.rounds[1]).toMatchObject({ preset: 'medium', pipelines: 0 });
	// High still builds ahead at the limit, so the climb stops below it and records it.
	expect(result?.times?.unbuilt).toBe('high');
});

test('switches without a wait for the builds ahead where a preset builds at its switch', async () => {
	const { measured } = await calibrate({
		buildsAtSwitch: true,
		prebuilt: ['medium', 'high'],
		aheadUntil: CALIBRATION_LIMIT_MS * 2,
	});
	expect(measured?.slice(0, 2)).toEqual(['low', 'medium']);
});

test('a phone that holds High climbs from Low inside the limit, with time for one more measurement', async () => {
	const { host, result, measured } = await calibrate({
		prebuilt: ['medium', 'high'],
		hitch: { preset: 'medium', fps: 40, untilMs: 600 },
	});
	expect(measured).toEqual(['low', 'medium', 'medium', 'high']);
	expect(result).toMatchObject({ endedAt: 'high' });
	expect(result?.unfinished).toBeUndefined();
	expect(host.clock).toBeLessThan(CALIBRATION_LIMIT_MS);
});

test('a preset that holds a low target settles after its switch, though its frames take long', async () => {
	// Each Medium frame takes longer than the check's settle interval, and still holds 9 fps.
	const { result, measured } = await calibrate(
		{ maxTargetFps: 9, rates: { low: 13, medium: 8.6, high: 6 }, prebuilt: ['medium', 'high'] },
		{ start: checkStart('low', 60, 9) },
	);
	expect(measured?.slice(0, 2)).toEqual(['low', 'medium']);
	expect(result?.rounds[1]?.switchMs).toBeLessThan(1000);
	expect(result?.endedAt).toBe('medium');
});

test('discards a round that a pipeline build shared, and measures again once builds settle', async () => {
	// A build of the scene's pipelines slows Low's frames into its first round.
	const { result, measured } = await calibrate(
		{ prebuilt: ['medium', 'high'], building: { untilMs: 1500, fps: 20 } },
		{ highest: 'medium' },
	);
	expect(measured).toEqual(['low', 'medium']);
	const low = result?.rounds[0];
	expect(low?.presentedFps).toBeGreaterThan(55);
	expect(result).toMatchObject({ endedAt: 'medium' });
	expect(result?.unfinished).toBeUndefined();
});

test('discards a round in which a build started and ended between two reads of the build flag', async () => {
	// The build starts inside Low's first round, and only the count of started builds shows it.
	const { result, measured } = await calibrate(
		{ prebuilt: ['medium', 'high'], quickBuild: { atMs: 1400, untilMs: 1900, fps: 20 } },
		{ highest: 'medium' },
	);
	expect(measured).toEqual(['low', 'medium']);
	expect(result?.rounds[0]?.presentedFps).toBeGreaterThan(55);
	expect(result?.unfinished).toBeUndefined();
});

test('waits for each build of a chain of normal builds, however long the chain runs', async () => {
	// Three builds of 1.5 s each, one after another, from inside Low's first round, as an iPhone
	// builds a few pipelines one at a time.
	const { result } = await calibrate(
		{
			prebuilt: ['medium', 'high'],
			chain: { fromMs: 1000, eachMs: 1500, count: 3, fps: 20 },
			// Time enough for a round after the chain.
			timing: { limitMs: 9000 },
		},
		{ highest: 'medium' },
	);
	const low = result?.rounds[0];
	expect(low?.preset).toBe('low');
	// Low's round comes after the last build, so it reads Low's own rate.
	expect(low?.presentedFps).toBeGreaterThan(55);
});

test('counts a round beside a build that compiled longer than a stuck build, and finishes', async () => {
	// A compile that a driver never ends.
	const { result, measured, host } = await calibrate(
		{ prebuilt: ['medium', 'high'], building: { untilMs: Number.POSITIVE_INFINITY, fps: 60 } },
		{ highest: 'medium' },
	);
	expect(measured).toEqual(['low', 'medium']);
	expect(result).toMatchObject({ endedAt: 'medium' });
	expect(result?.unfinished).toBeUndefined();
	// Low's rounds measured again until the build counted as stuck, and then counted.
	expect(host.now()).toBeGreaterThan(STUCK_BUILD_MS);
});

test('never tries a preset above the ceiling', async () => {
	const { measured, host } = await calibrate({}, { highest: 'medium' });
	expect(measured).toEqual(['low', 'medium']);
	expect(host.preset).toBe('medium');
});

test('the first preset that misses ends it, and the last one that held comes back', async () => {
	const { host, result, measured } = await calibrate({ rates: { medium: 45 } });
	// A preset that misses by a little gets a second measurement.
	expect(measured).toEqual(['low', 'medium', 'medium']);
	expect(result?.endedAt).toBe('low');
	expect(host.backCalls).toEqual(['low']);
	expect(host.preset).toBe('low');
});

test('a desktop that misses High steps down to the first preset that holds, and stores it', async () => {
	const down = await calibrate({ start: 'high', rates: { high: 30, medium: 45, low: 60 } });
	// High misses clearly, so it gets one round. Medium misses by a little, so it gets two.
	expect(down.measured).toEqual(['high', 'medium', 'medium', 'low']);
	expect(down.result).toMatchObject({ endedAt: 'low' });
	expect(down.result?.unfinished).toBeUndefined();
	expect(down.host.preset).toBe('low');
	// Medium holds, so the steps stop there.
	const medium = await calibrate({ start: 'high', rates: { high: 30, medium: 60 } });
	expect(medium.measured).toEqual(['high', 'medium']);
	expect(medium.result?.endedAt).toBe('medium');
	// A step that gains too little is taken back: Low gains under a tenth on Medium.
	const back = await calibrate({ start: 'high', rates: { high: 30, medium: 40, low: 42 } });
	expect(back.measured).toEqual(['high', 'medium', 'low', 'low']);
	expect(back.result?.endedAt).toBe('medium');
	expect(back.host.preset).toBe('medium');
});

test('a step down that gains too little leads on to a lighter preset that gains, or back where none does', async () => {
	// A large canvas: Medium gains under a tenth on High, and Low holds.
	const on = await calibrate({ start: 'high', rates: { high: 18.5, medium: 20, low: 60 } });
	expect(on.measured).toEqual(['high', 'medium', 'low']);
	expect(on.result).toMatchObject({ endedAt: 'low' });
	expect(on.host.preset).toBe('low');
	expect(on.host.backCalls).toEqual([]);
	// No lighter preset gains a tenth on High, so High comes back.
	const back = await calibrate({ start: 'high', rates: { high: 30, medium: 31, low: 32 } });
	expect(back.measured).toEqual(['high', 'medium', 'low']);
	expect(back.result).toMatchObject({ endedAt: 'high' });
	expect(back.host.backCalls).toEqual(['high']);
	expect(back.host.preset).toBe('high');
	// A lighter preset that holds without that gain gives the kept one back too.
	const held = await calibrate({ start: 'high', rates: { high: 50, medium: 52, low: 54.5 } });
	expect(held.measured).toEqual(['high', 'high', 'medium', 'medium', 'low']);
	expect(held.result?.endedAt).toBe('high');
});

test('a desktop that holds High stays there, and tries no Ultra', async () => {
	const { result, measured } = await calibrate({ start: 'high' });
	expect(measured).toEqual(['high']);
	expect(result?.endedAt).toBe('high');
});

test('goes down one step when the first preset misses, and tries nothing above', async () => {
	const { host, result, measured } = await calibrate({
		start: 'medium',
		rates: { medium: 30, low: 45 },
	});
	expect(measured).toEqual(['medium', 'low', 'low']);
	expect(result?.endedAt).toBe('low');
	expect(host.preset).toBe('low');
});

test('takes a step down back when it gains too little', async () => {
	const { host, result } = await calibrate({ start: 'medium', rates: { medium: 30, low: 31 } });
	expect(result?.endedAt).toBe('medium');
	expect(host.backCalls).toEqual(['medium']);
});

test('a device at Low that misses stays there', async () => {
	const { result, measured } = await calibrate({ rates: { low: 20 } });
	expect(measured).toEqual(['low']);
	expect(result?.endedAt).toBe('low');
});

test('ends at the limit while a heavier preset still builds, at the last one that held', async () => {
	const { host, result, measured } = await calibrate({ buildMs: { medium: 60_000 } });
	expect(measured).toEqual(['low']);
	expect(result?.endedAt).toBe('low');
	expect(host.preset).toBe('low');
	expect(host.backCalls).toEqual(['low']);
	expect(host.clock).toBeLessThanOrEqual(CALIBRATION_LIMIT_MS + FRAME_MS);
});

test('keeps a lighter preset whose pipelines outlast the limit, since the first one missed', async () => {
	const { host, result } = await calibrate({
		start: 'medium',
		rates: { medium: 20 },
		buildMs: { low: 60_000 },
	});
	expect(result?.endedAt).toBe('low');
	expect(host.held).toEqual(['low']);
	expect(host.clock).toBeLessThanOrEqual(CALIBRATION_LIMIT_MS + CALIBRATION_LATE_MS + FRAME_MS);
});

test('a scene that never settles is not measured, keeps its preset and shows no progress', async () => {
	const { host, result, reports } = await calibrate({ settledAt: Number.POSITIVE_INFINITY });
	expect(result).toMatchObject({ rounds: [], endedAt: 'low' });
	expect(reports).toEqual([]);
	expect(host.clock).toBeLessThanOrEqual(CALIBRATION_LOAD_MS + FRAME_MS);
});

test('a scene whose settling fails while the calibration waits for it gives no result and no progress', async () => {
	// Such a scene never settles, so the calibration stops at the failure, long before its limit.
	const { host, result, reports } = await calibrate({
		settledAt: Number.POSITIVE_INFINITY,
		failedAt: 500,
	});
	expect(result).toBeUndefined();
	expect(reports).toEqual([]);
	expect(host.clock).toBeLessThan(500 + FRAME_MS);
});

test('a slow download takes none of the time: the clock and the reports start after it', async () => {
	const settledAt = CALIBRATION_LOAD_MS * 0.8;
	const quick = await calibrate();
	const slow = await calibrate({ settledAt });
	expect(slow.measured).toEqual(['low', 'medium', 'high']);
	expect(slow.reports[0]).toEqual([0, CALIBRATION_LIMIT_MS, 'low']);
	expect(Math.abs((slow.reports.at(-1)?.[0] ?? 0) - (quick.reports.at(-1)?.[0] ?? 0))).toBeLessThan(
		FRAME_MS * 3,
	);
	expect(slow.host.clock - settledAt).toBeLessThan(CALIBRATION_LIMIT_MS);
});

test('the result gives where the limit went: the reading, the warm-up, each round and the time left', async () => {
	const spentMs = 400;
	const { result } = await calibrate({ prebuilt: ['medium', 'high'] }, { spentMs });
	const times = result?.times;
	expect(times?.readingMs).toBe(spentMs);
	expect(times?.warmUpMs).toBeGreaterThanOrEqual(CALIBRATION_TIMING.warmUpMs);
	let at = spentMs + (times?.warmUpMs ?? 0);
	for (const round of result?.rounds ?? []) {
		// Each round starts after the one before it, and after the switch to its preset.
		expect(round.startMs).toBeGreaterThanOrEqual(at + (round.switchMs ?? 0));
		expect(round.endMs).toBeGreaterThan(round.startMs ?? Number.POSITIVE_INFINITY);
		at = round.endMs ?? at;
	}
	expect(times?.leftMs).toBeGreaterThan(0);
	expect(at + (times?.leftMs ?? 0)).toBeLessThanOrEqual(CALIBRATION_LIMIT_MS);
	// No probe for a build stall ran, and no room's reading ended, so the result gives neither.
	expect(times && 'stallProbeMs' in times).toBe(false);
	expect(times && 'room' in times).toBe(false);
	const room = {
		round: { preset: 'low', presentedFps: 60, completedFps: 60, gpuMs: 4 } as PresetCheckRound,
		targetFps: 60,
		found: true,
	};
	const probed = await calibrate(
		{ prebuilt: ['medium', 'high'], stallProbeMs: 37, roomReading: room },
		{ spentMs },
	);
	expect(probed.result?.times?.stallProbeMs).toBe(37);
	expect(probed.result?.times?.room).toEqual(room);
});

test('takes the first round after the load as the room where the reading during it found none, and the switches build nothing', async () => {
	const loadReading = {
		round: { preset: 'low', presentedFps: 4, completedFps: 4 } as PresetCheckRound,
		targetFps: 60,
		found: false,
	};
	// The builds ahead begin once the round after the load, which left room, replaced the reading.
	const { host, result, measured } = await calibrate({
		roomReading: loadReading,
		aheadAfterRoomMs: 800,
	});
	expect(host.roomsAfterLoad.map(({ round, found }) => [round.preset, found])).toEqual([
		['low', true],
	]);
	expect(measured).toEqual(['low', 'medium', 'high']);
	// The climb waited for them, so neither switch built a pipeline.
	expect(result?.rounds.slice(1).map((round) => round.pipelines)).toEqual([0, 0]);
	// Medium builds ahead first and its round comes before High builds, so a slow build of High
	// cannot take the time of Medium's round: Medium is measured and kept. One pass of both, which
	// Medium's switch waited for, would leave Medium unmeasured.
	const slowHigh = { roomReading: loadReading, aheadAfterRoomMs: { medium: 300, high: 4000 } };
	const stepwise = await calibrate(slowHigh);
	expect(stepwise.measured).toEqual(['low', 'medium']);
	expect(stepwise.result).toMatchObject({ endedAt: 'medium', unfinished: true });
	expect(stepwise.result?.rounds[1]?.pipelines).toBe(0);
	const whole = await calibrate({ ...slowHigh, aheadAfterRoomWhole: true });
	expect(whole.measured).toEqual(['low']);
	// A Low that leaves no room after the load hands nothing over, so nothing builds ahead.
	const busy = await calibrate({
		roomReading: loadReading,
		aheadAfterRoomMs: 800,
		rates: { low: 20 },
	});
	expect(busy.measured).toEqual(['low']);
	expect(busy.host.roomsAfterLoad).toEqual([]);
	// A Low that holds its target but costs more GPU time than the line leaves no room either: it is
	// kept, and nothing builds ahead during play.
	const held = await calibrate({ roomReading: loadReading, aheadAfterRoomMs: 800, gpuMs: 25 });
	expect(held.measured).toEqual(['low']);
	expect(held.result?.endedAt).toBe('low');
	expect(held.result?.unfinished).toBeFalsy();
	expect(held.host.roomsAfterLoad).toEqual([]);
});

test('the time that went by before the calibration counts in its limit and its reports', async () => {
	const spentMs = 1200;
	const whole = await calibrate({ rates: { medium: 50 } });
	const spent = await calibrate({ rates: { medium: 50 } }, { spentMs });
	expect(spent.reports[0]).toEqual([spentMs, CALIBRATION_LIMIT_MS, 'low']);
	expect(spent.measured).toEqual(whole.measured);
	// A calibration that fills its limit ends earlier by the time that went by.
	const slow = { buildMs: { medium: 60_000 } };
	const [full, rest] = [await calibrate(slow), await calibrate(slow, { spentMs })];
	expect(full.host.clock - rest.host.clock).toBeGreaterThan(spentMs - FRAME_MS * 2);
});

test('a background visit during the load does not end the wait for it', async () => {
	const { measured } = await calibrate({ settledAt: 62_000, resumeAt: 1500, resumeMs: 60_000 });
	expect(measured).toEqual(['low', 'medium', 'high']);
});

test('a slow device ends inside the limit and the late trial, give or take one of its frames', async () => {
	for (const fps of [2, 5, 10]) {
		const { host } = await calibrate({ start: 'medium', rates: { medium: fps, low: fps * 1.5 } });
		const longest = CALIBRATION_LIMIT_MS + CALIBRATION_LATE_MS + 1000 / fps;
		expect([fps, host.clock <= longest]).toEqual([fps, true]);
	}
});

test('measures the lighter preset past the limit after a clear miss, so play has its figures', async () => {
	// The time before the calibration leaves room for Medium's round and no other, as on an iPad.
	const iPad = { start: 'medium', rates: { medium: 6, low: 16 }, gpuMs: 46 } as const;
	const { host, result, measured } = await calibrate(iPad, { spentMs: 4200 });
	expect(measured).toEqual(['medium', 'low']);
	expect(result).toMatchObject({ endedAt: 'low' });
	expect(result?.unfinished).toBeUndefined();
	expect(result?.times?.leftMs).toBe(0);
	expect(host.clock + 4200).toBeGreaterThan(CALIBRATION_LIMIT_MS);
	expect(host.clock + 4200).toBeLessThanOrEqual(
		CALIBRATION_LIMIT_MS + CALIBRATION_LATE_MS + 1000 / 16,
	);
	expect(firstScale(result as PresetCheck, 'low', 30)).toBeLessThan(1);
});

test('ends every trial within its limit and the late time together, at any rate and start', async () => {
	const most = CALIBRATION_LIMIT_MS + CALIBRATION_LATE_MS;
	const rates = [2, 3, 6, 11, 24, 38, 45, 60];
	let late = 0;
	const over: object[] = [];
	for (const spentMs of [0, 1200, 3000, 4200, 4700, 5000])
		for (const high of rates)
			for (const medium of rates.filter((rate) => rate >= high))
				for (const buildMs of [0, 900, 60_000]) {
					const { host, result } = await calibrate(
						{
							start: 'high',
							rates: { high, medium, low: medium * 1.5 },
							buildMs: { medium: buildMs, low: buildMs },
						},
						{ spentMs },
					);
					const ended = result?.rounds.at(-1)?.endMs ?? 0;
					if (ended > CALIBRATION_LIMIT_MS + 2000 / high) late++;
					// The quiet time before the calibration is outside its limit. The last switch draws a
					// few frames more: this host's clock has no timer that ends them, as the page's own
					// time does.
					const took = host.clock + spentMs;
					if (ended > most || took > most + CHECK_SETTLE_QUIET_MS + 2000 / high)
						over.push({ spentMs, high, medium, buildMs, ended, took });
				}
	expect(over).toEqual([]);
	expect(late).toBeGreaterThan(0);
});

test(
	'ends at its longest time when the frames of the late trial stop',
	async () => {
		const { result } = await calibrate(
			{ start: 'medium', rates: { medium: 6 }, stallsOn: 'low' },
			{ spentMs: 4200 },
		);
		expect(result).toMatchObject({ endedAt: 'low', unfinished: true });
		expect(result?.times?.overrunMs).toBeGreaterThan(CALIBRATION_LATE_MS / 2);
		expect(result?.times?.overrunMs).toBeLessThan(CALIBRATION_LATE_MS + 100);
	},
	TRIAL_BUDGET_MS,
);

test(
	'ends the late trial unfinished when its frames stop after its switch settled, and the next start measures it',
	async () => {
		const { result } = await calibrate(
			{
				start: 'high',
				rates: { high: 6, medium: 11, low: 60 },
				stallsOn: 'medium',
				stallsAfterMs: 300,
			},
			{ spentMs: 4200 },
		);
		expect(result).toMatchObject({
			endedAt: 'low',
			unfinished: true,
			times: { stalled: 'medium' },
		});
		expect(result?.rounds.map((round) => round.preset)).toEqual(['high']);
		expect(result?.times?.overrunMs).toBeLessThanOrEqual(CALIBRATION_LATE_MS + 250);
		// The preset that failed had no round, so the store keeps the run unfinished.
		const next = nextStart(result as PresetCheck);
		expect(next.calibrates).toBe(true);
		expect(next.resumes).toMatchObject({ endedAt: 'low' });
	},
	TRIAL_BUDGET_MS,
);

test(
	'ends the late trial unfinished when the lightest preset gets no round, and the next start measures it',
	async () => {
		const { result } = await calibrate(
			{ start: 'medium', rates: { medium: 6, low: 16 }, stallsOn: 'low', stallsAfterMs: 450 },
			{ spentMs: 4200 },
		);
		expect(result).toMatchObject({ endedAt: 'low', unfinished: true, times: { stalled: 'low' } });
		expect(result?.rounds.map((round) => round.preset)).toEqual(['medium']);
		const next = nextStart(result as PresetCheck);
		expect(next.calibrates).toBe(true);
		expect(next.resumes).toMatchObject({ endedAt: 'low' });
	},
	TRIAL_BUDGET_MS,
);

test(
	'ends at its longest time in the switch to a preset that then gets no trial',
	async () => {
		const { result } = await calibrate(
			{
				start: 'high',
				rates: { high: 6, medium: 11 },
				stallsInSwitch: { preset: 'low', forMs: 3000 },
			},
			{ spentMs: 3400 },
		);
		expect(result).toMatchObject({ endedAt: 'low', unfinished: true });
		expect(result?.times?.stalled).toBeUndefined();
		expect(result?.times?.overrunMs).toBeLessThan(CALIBRATION_LATE_MS + 100);
	},
	TRIAL_BUDGET_MS,
);

test('keeps the longest time where the page hides or the GPU is lost during the late trial', async () => {
	const slow = { start: 'medium', rates: { medium: 6, low: 16 } } as const;
	const most = CALIBRATION_LIMIT_MS + CALIBRATION_LATE_MS;
	const hidden = await calibrate(
		{ ...slow, hidesOn: { preset: 'low', forMs: 300 } },
		{ spentMs: 4200 },
	);
	// The time in the background does not count.
	expect(hidden.host.clock + 4200).toBeLessThanOrEqual(most + 300);
	expect(hidden.result?.endedAt).toBe('low');
	const lost = await calibrate({ ...slow, losesAt: 'low' }, { spentMs: 4200 });
	expect(lost.host.clock + 4200).toBeLessThanOrEqual(most);
	expect(lost.result?.endedAt).toBe('low');
});

test('gives the late trial to one step down alone, and none to a climb', async () => {
	// High and Medium both miss clearly, and only the first step down may pass the limit.
	const down = await calibrate(
		{ start: 'high', rates: { high: 6, medium: 8, low: 60 } },
		{ spentMs: 4200 },
	);
	expect(down.host.clock + 4200).toBeLessThanOrEqual(
		CALIBRATION_LIMIT_MS + CALIBRATION_LATE_MS + 1000 / 6,
	);
	const up = await calibrate({ rates: { medium: 6 } }, { spentMs: 4200 });
	expect(up.measured).toEqual(['low']);
	expect(up.host.clock + 4200).toBeLessThanOrEqual(CALIBRATION_LIMIT_MS + FRAME_MS);
});

test('goes on at a lighter preset that got no trial, measures it, and climbs back where it holds', async () => {
	// Medium missed for a reason that has passed, such as a busy browser, and Low got no trial.
	const resumes = {
		...checkStart('medium', 60, 60),
		rounds: [{ preset: 'medium', presentedFps: 6, completedFps: 6 }],
		reused: false,
		unfinished: true,
		endedAt: 'low',
	} as const;
	const well = await calibrate(
		{ start: 'low' },
		{ resumes: { ...resumes, rounds: [...resumes.rounds] } },
	);
	expect(well.measured).toEqual(['medium', 'low', 'medium', 'high']);
	expect(well.result).toMatchObject({ endedAt: 'high' });
	// A device that really is too slow keeps Low, now with its own round.
	const slow = await calibrate(
		{ start: 'low', rates: { low: 16, medium: 6 } },
		{ resumes: { ...resumes, rounds: [...resumes.rounds] } },
	);
	expect(slow.measured).toEqual(['medium', 'low']);
	expect(slow.result).toMatchObject({ endedAt: 'low' });
	expect(slow.result?.unfinished).toBeUndefined();
});

test('time in the background does not count', async () => {
	const { host, measured } = await calibrate({ resumeAt: 1500, resumeMs: 60_000 });
	expect(measured).toEqual(['low', 'medium', 'high']);
	expect(host.clock).toBeGreaterThan(60_000);
});

test(
	'marks a resumed run unfinished when its first trial gets no round, so the next start measures it',
	async () => {
		const resumes = {
			...checkStart('medium', 60, 60),
			rounds: [{ preset: 'medium', presentedFps: 6, completedFps: 6 }],
			reused: false,
			unfinished: true,
			endedAt: 'low',
		} as const;
		// A pipeline starts inside Low's window, so that round measures again, and no time is left.
		const { result } = await calibrate(
			{
				start: 'low',
				rates: { low: 16, medium: 6 },
				quickBuild: { atMs: 1300, untilMs: 1350, fps: 60 },
			},
			{ spentMs: 4200, resumes: { ...resumes, rounds: [...resumes.rounds] } },
		);
		expect(result).toMatchObject({ endedAt: 'low', unfinished: true });
		expect(result?.rounds.map((round) => round.preset)).toEqual(['medium']);
		const next = nextStart(result as PresetCheck);
		expect(next.calibrates).toBe(true);
		expect(next.resumes).toMatchObject({ endedAt: 'low' });
	},
	TRIAL_BUDGET_MS,
);

test('each switch tells the page the preset to keep should the tab die', async () => {
	const { host } = await calibrate();
	expect(host.heard.map((check) => [check.endedAt, check.rounds.length])).toEqual([
		['low', 1],
		['medium', 2],
	]);
});

test('reports the share that has passed, which never falls and never passes the total', async () => {
	const { reports } = await calibrate({ buildMs: { medium: 500 } });
	expect(reports.length).toBeGreaterThan(20);
	let last = -1;
	for (const [done, total] of reports) {
		expect(total).toBe(CALIBRATION_LIMIT_MS);
		expect(done).toBeGreaterThanOrEqual(last);
		expect(done).toBeLessThanOrEqual(total);
		last = done;
	}
	expect(new Set(reports.map(([, , preset]) => preset))).toEqual(
		new Set(['low', 'medium', 'high']),
	);
});

test('goes on from an unfinished calibration whose preset held, trying the preset above without measuring that one again', async () => {
	const earlier = await calibrate({ buildMs: { medium: 3000 } });
	expect(earlier.result).toMatchObject({ endedAt: 'medium', unfinished: true });
	const resumes = earlier.result;
	// The next start runs Medium. High holds, so the run ends there with the earlier rounds first.
	const up = await calibrate({ start: 'medium' }, { resumes });
	expect(up.measured).toEqual(['low', 'medium', 'high']);
	expect(up.result).toMatchObject({ from: 'low', endedAt: 'high' });
	expect(up.result?.unfinished).toBeUndefined();
	// High misses, so Medium is the result that stays, and the run measured Medium no more.
	const missed = await calibrate({ start: 'medium', rates: { high: 20 } }, { resumes });
	expect(missed.measured?.slice(2).every((preset) => preset === 'high')).toBe(true);
	expect(missed.result).toMatchObject({ endedAt: 'medium' });
	expect(missed.result?.unfinished).toBeUndefined();
	expect(missed.host.preset).toBe('medium');
});

test('says that it is unfinished when its time ends before the next preset was measured', async () => {
	const end = async (options: HostOptions) => {
		const { result, measured } = await calibrate(options);
		return [measured, result?.endedAt, result?.unfinished];
	};
	// Shader builds that take all the time, at the first switch, at a later one and on the way down.
	expect(await end({ buildMs: { medium: 60_000 } })).toEqual([['low'], 'low', true]);
	expect(await end({ buildMs: { high: 60_000 } })).toEqual([['low', 'medium'], 'medium', true]);
	expect(await end({ start: 'medium', rates: { medium: 30 }, buildMs: { low: 60_000 } })).toEqual([
		['medium'],
		'low',
		true,
	]);
	// Medium held so late that no trial of High fits, so no switch to it begins.
	const late = await calibrate({ buildMs: { medium: 3000 } });
	expect(late.result).toMatchObject({ endedAt: 'medium', unfinished: true });
	expect(late.reports.map(([, , preset]) => preset)).not.toContain('high');
	// The heaviest preset held, or a preset was measured and missed.
	expect(await end({})).toEqual([['low', 'medium', 'high'], 'high', undefined]);
	expect(await end({ rates: { medium: 45 } })).toEqual([
		['low', 'medium', 'medium'],
		'low',
		undefined,
	]);
	expect(await end({ losesAt: 'medium' })).toEqual([['low'], 'low', undefined]);
	// A lost GPU decides, even where the lighter preset got no measurement after it.
	expect(await end({ start: 'medium', losesAt: 'medium', buildMs: { low: 60_000 } })).toEqual([
		[],
		'low',
		undefined,
	]);
});

test('an engine that stops gives no result', async () => {
	const { result } = await calibrate({ stopsAfterRestore: 'medium' });
	expect(result).toBeUndefined();
});

test('one hitch does not decide: a preset that holds at its second measurement counts', async () => {
	const { result, measured } = await calibrate({
		hitch: { preset: 'medium', fps: 45, untilMs: 1000 },
	});
	expect(measured).toEqual(['low', 'medium', 'medium', 'high']);
	expect(result?.endedAt).toBe('high');
});

test('a round that misses clearly gets no second round, and one that misses by a little gets it', async () => {
	const bound = 60 * CHECK_HOLD_SHARE * CHECK_CLEAR_MISS_SHARE;
	const rounds = async (medium: number) =>
		(await calibrate({ start: 'medium', rates: { medium, low: 60 } })).measured;
	expect(await rounds(bound - 1)).toEqual(['medium', 'low']);
	expect(await rounds(bound + 1)).toEqual(['medium', 'medium', 'low']);
	// On a climb too: a heavier preset that misses clearly is left at once.
	expect((await calibrate({ rates: { medium: bound - 1 } })).measured).toEqual(['low', 'medium']);
});

test('a falsely low first round on the way down is retried, and the preset that holds is kept', async () => {
	// Medium holds, but its first round after the switch reads low, as a hitch gives. Without the
	// second round the steps would go on to Low.
	const { host, result, measured } = await calibrate({
		start: 'high',
		rates: { high: 30, medium: 60 },
		hitch: { preset: 'medium', fps: 45, untilMs: 1000 },
	});
	expect(measured).toEqual(['high', 'medium', 'medium']);
	expect(result).toMatchObject({ endedAt: 'medium' });
	expect(result?.unfinished).toBeUndefined();
	expect(host.preset).toBe('medium');
});

test('a near miss on the way down with no time left for its retry keeps the next lighter preset unmeasured', async () => {
	// The time before the calibration leaves room for two rounds. Medium misses by a little, so the
	// steps go on to Low, which keeps without a round, and the result says that it is unfinished,
	// so the next start calibrates again.
	const { host, result, measured } = await calibrate(
		{ start: 'medium', rates: { medium: 45, low: 60 } },
		{ spentMs: 3000 },
	);
	expect(measured).toEqual(['medium', 'medium']);
	expect(result).toMatchObject({ endedAt: 'low', unfinished: true });
	expect(host.held).toEqual(['low']);
	expect(host.clock + 3000).toBeLessThanOrEqual(CALIBRATION_LIMIT_MS + FRAME_MS);
});

test("a slow display's own rate is the target, and the calibration still measures and climbs", async () => {
	// Whatever the meter read before the calibration's frames.
	for (const known of [30, 0, 60]) {
		const host = fakeCheckHost({
			start: 'low',
			refreshHz: 30,
			rates: { low: 30, medium: 30, high: 15 },
		});
		const result = await calibratePreset(host, {
			highest: 'high',
			start: checkStart('low', known, 60),
			viewShown: true,
		});
		expect([known, result?.targetFps, result?.endedAt]).toEqual([known, 30, 'medium']);
		expect(result?.rounds.map((round) => round.preset)).toEqual(['low', 'medium', 'high']);
	}
});

test("the page's reading counts only from a block of callbacks that began with the scene's frames", async () => {
	// The page read 30 Hz under the loading screen. The block that spans the scene's first frames
	// still reads 30 when the warm-up ends, and only the next one reads the display's 60.
	const host = fakeCheckHost({
		start: 'low',
		refreshHz: 30,
		settledAt: 2000,
		busyMs: 40,
		page: { hz: 60, blockMs: 1000, slowHz: 30, slowUntil: 2200 },
		rates: { low: 30 },
	});
	const result = await calibratePreset(host, {
		highest: 'high',
		start: checkStart('low', 30, 60),
		viewShown: true,
	});
	expect(result).toMatchObject({ targetFps: 60, endedAt: 'low' });
	expect(result?.times?.warmUpMs).toBeLessThan(3000 + 500 + 100);
});

test("a page's reading of the loading screen's 30 Hz never lets presets that hold only 30 pass", async () => {
	// The display runs at 60 in play, and the drawing thread's meter reads 30. Medium and High hold
	// 30 but not 60, so a target of 30 would climb past the preset that holds the display's rate.
	const host = fakeCheckHost({
		start: 'low',
		refreshHz: 30,
		settledAt: 2000,
		page: { hz: 60, blockMs: 1000, slowHz: 30, slowUntil: 2200 },
		rates: { low: 60, medium: 40, high: 30 },
	});
	const result = await calibratePreset(host, {
		highest: 'high',
		start: checkStart('low', 30, 60),
		viewShown: true,
	});
	expect(result).toMatchObject({ targetFps: 60, endedAt: 'low' });
});

test('a slow rate read before the calibration that holds through the warm-up counts, with a busy GPU', async () => {
	const host = fakeCheckHost({ start: 'low', refreshHz: 30, busyMs: 40, rates: { low: 30 } });
	const result = await calibratePreset(host, {
		highest: 'high',
		start: checkStart('low', 30, 60),
		viewShown: true,
	});
	expect(result?.targetFps).toBe(30);
	expect(result?.rounds.length).toBeGreaterThan(0);
});

test('a rate read while the loading screen stood still is no target: the warm-up reads the scene', async () => {
	// The phone slowed its display under the still loading screen, and the scene's frames bring it
	// back to 60 Hz.
	const host = fakeCheckHost({
		start: 'low',
		loadRefreshHz: 24,
		refreshHz: 60,
		settledAt: 2000,
		rates: { low: 60, medium: 60, high: 45 },
	});
	const result = await calibratePreset(host, {
		highest: 'high',
		start: checkStart('low', 24, 60),
		viewShown: true,
	});
	expect(result).toMatchObject({ targetFps: 60, endedAt: 'medium' });
	// A GPU that holds the scene's frames to 30 a second slows the reading too, so the target stays
	// the full rate.
	const busy = fakeCheckHost({
		start: 'low',
		loadRefreshHz: 24,
		refreshHz: 30,
		settledAt: 2000,
		busyMs: 40,
		rates: { low: 30 },
	});
	const held = await calibratePreset(busy, {
		highest: 'high',
		start: checkStart('low', 24, 60),
		viewShown: true,
	});
	expect(held).toMatchObject({ targetFps: 60, endedAt: 'low' });
	expect(held?.rounds.length).toBeGreaterThan(0);
	// Where the setup read 30 too, and the GPU holds the meter's callbacks to 30 in play, the page's
	// own callbacks still measure the display at 60.
	const page = fakeCheckHost({
		start: 'low',
		refreshHz: 30,
		settledAt: 2000,
		page: { hz: 60, blockMs: 533 },
		busyMs: 40,
		rates: { low: 30 },
	});
	expect(
		await calibratePreset(page, {
			highest: 'high',
			start: checkStart('low', 30, 60),
			viewShown: true,
		}),
	).toMatchObject({
		targetFps: 60,
		endedAt: 'low',
	});
});

test('a GPU that falls behind is measured against the full rate, not as a slow display', async () => {
	const host = fakeCheckHost({
		start: 'medium',
		refreshHz: 30,
		busyMs: 33,
		rates: { medium: 30, low: 50 },
	});
	const result = await calibratePreset(host, {
		highest: 'high',
		start: checkStart('medium', 0, 60),
		viewShown: true,
	});
	expect(result).toMatchObject({ targetFps: 60, endedAt: 'low' });
});

test('a slow display counts as one where the GPU kept up once the report delay is left out', async () => {
	// Each frame's delay passes the full rate's period only by the time that the news of its finish
	// takes.
	const slow = async (reportMs: number, busyMs = 17.5) => {
		const host = fakeCheckHost({
			start: 'low',
			refreshHz: 30,
			busyMs,
			reportMs,
			rates: { low: 30 },
		});
		const result = await calibratePreset(host, {
			highest: 'high',
			start: checkStart('low', 0, 60),
			viewShown: true,
		});
		return result?.targetFps;
	};
	expect(await slow(1.5)).toBe(30);
	expect(await slow(0)).toBe(60);
	// A report delay that the start measured too long, as while the GPU still uploaded, counts only
	// a tenth of the period, so a GPU that falls behind still reads as one.
	expect(await slow(16, 20)).toBe(60);
});

test('behind the loading screen, a display held slow through the warm-up is no target', async () => {
	// The phone holds its display at 30 Hz under the game's loading screen through the whole
	// calibration, and every preset holds 30 frames a second. The GPU's work for each frame fits
	// 30 but not 60.
	const held = (viewShown: boolean) =>
		calibratePreset(
			fakeCheckHost({
				start: 'low',
				refreshHz: 30,
				busyMs: 20,
				settledAt: 2000,
				page: { hz: 30, blockMs: 1000 },
				rates: { low: 30, medium: 30, high: 30 },
			}),
			{ highest: 'high', start: checkStart('low', 30, 60), viewShown },
		);
	const behind = await held(false);
	expect(behind).toMatchObject({ targetFps: 60, endedAt: 'low' });
	// The warm-up waits for no reading of the page there.
	expect(behind?.times?.warmUpMs).toBeLessThan(CALIBRATION_TIMING.warmUpMs + FRAME_MS);
	// With the game's own view shown, the display's rate is the target.
	expect(await held(true)).toMatchObject({ targetFps: 30, endedAt: 'high' });
	// A faster display counts behind the loading screen too, where the page asks for its full rate.
	const fast = fakeCheckHost({ start: 'low', refreshHz: 120, rates: { low: 120, medium: 120 } });
	fast.maxTargetFps = Number.POSITIVE_INFINITY;
	const result = await calibratePreset(fast, {
		highest: 'medium',
		start: checkStart('low', 0, Number.POSITIVE_INFINITY),
	});
	expect(result).toMatchObject({ targetFps: 120, endedAt: 'medium' });
	// The drawing thread's own reading counts there: a 120 Hz display that it read in the warm-up
	// stays the target where the GPU's 10 ms frames, too long for 120, later slow its callbacks to
	// 90.
	const { quietMs, warmUpMs } = CALIBRATION_TIMING;
	const slowed = fakeCheckHost({
		start: 'low',
		refreshHz: 120,
		busyMs: 10,
		meterFrom: { at: quietMs + warmUpMs + 500, hz: 90 },
		rates: { low: 90, medium: 90 },
	});
	slowed.maxTargetFps = Number.POSITIVE_INFINITY;
	expect(
		await calibratePreset(slowed, {
			highest: 'medium',
			start: checkStart('low', 0, Number.POSITIVE_INFINITY),
		}),
	).toMatchObject({ targetFps: 120, endedAt: 'low' });
});

test('a preset that a slow display holds passes where its GPU work fits the full rate', async () => {
	// A display limited to 30 Hz, where the frames of every preset hold 30 a second.
	const limited = (busyMs: number, start: QualityPreset = 'low') =>
		calibratePreset(
			fakeCheckHost({
				start,
				refreshHz: 30,
				busyMs,
				rates: { low: 30, medium: 30, high: 30 },
			}),
			{ highest: 'high', start: checkStart(start, 30, 60) },
		);
	// The GPU's work takes 5 ms a frame, within 60's frame time with room to spare: the
	// calibration climbs to High, and a desktop that starts at High keeps it.
	expect(await limited(5)).toMatchObject({ targetFps: 60, endedAt: 'high' });
	const desktop = await limited(5, 'high');
	expect(desktop).toMatchObject({ targetFps: 60, endedAt: 'high' });
	expect(desktop?.rounds.map((round) => round.preset)).toEqual(['high']);
	expect(desktop?.rounds[0]?.gpuDelayMs).toBeCloseTo(5, 0);
	// Work that needs nearly all of 60's frame time leaves no room, so the frames' rate decides.
	const full = await limited(16);
	expect(full).toMatchObject({ targetFps: 60, endedAt: 'low' });
	expect(full?.rounds.map((round) => round.preset)).toEqual(['low']);
	// Where the page's own callbacks read the display at 60, the drawing thread itself held the
	// frames to 30, and the preset misses.
	const held = fakeCheckHost({
		start: 'low',
		refreshHz: 30,
		busyMs: 5,
		settledAt: 2000,
		page: { hz: 60, blockMs: 533 },
		rates: { low: 30, medium: 30, high: 30 },
	});
	expect(
		await calibratePreset(held, { highest: 'high', start: checkStart('low', 30, 60) }),
	).toMatchObject({ targetFps: 60, endedAt: 'low' });
	// A phone's delay counts waits besides the GPU's work: where the GPU timer gives a time that
	// fits, that time decides, and the delay alone would stop short.
	const timed = async (gpuMs?: number, gpuEvery?: number) => {
		const host = fakeCheckHost({
			start: 'low',
			refreshHz: 30,
			busyMs: 17,
			...(gpuMs !== undefined && { gpuMs }),
			...(gpuEvery !== undefined && { gpuEvery }),
			rates: { low: 30, medium: 30, high: 30 },
		});
		const result = await calibratePreset(host, {
			highest: 'high',
			start: checkStart('low', 30, 60),
		});
		// The timer runs only while a round measures.
		expect(new FrameRecorder(host.metrics, Role.Gpu).timesGpu).toBe(false);
		return result;
	};
	const fromTimer = await timed(9);
	expect(fromTimer).toMatchObject({ endedAt: 'high' });
	expect(fromTimer?.rounds[0]).toMatchObject({ gpuMs: 9, gpuDelayMs: 17 });
	expect(await timed()).toMatchObject({ endedAt: 'low' });
	// A timer that timed fewer than ten of a round's frames gives no figure, and the delay decides.
	const fewSamples = await timed(9, 4);
	expect(fewSamples).toMatchObject({ endedAt: 'low' });
	expect(fewSamples?.rounds[0]?.gpuMs).toBeUndefined();
	// A loop that its own CPU work holds to 30 a second reads as a 30 Hz display where it draws on
	// the thread whose callbacks the meter reads, so its CPU work must fit 60's frame time too: the
	// draw and the sketch's step added where one thread runs both, else the larger of the two.
	const busy = (drawMs: number, stepMs?: number, stepSharesDraw = true) =>
		calibratePreset(
			fakeCheckHost({
				start: 'low',
				refreshHz: 30,
				busyMs: 5,
				drawMs,
				stepSharesDraw,
				...(stepMs !== undefined && { stepMs }),
				rates: { low: 30, medium: 30, high: 30 },
			}),
			{ highest: 'high', start: checkStart('low', 30, 60) },
		);
	const cpuHeld = await busy(30);
	expect(cpuHeld).toMatchObject({ endedAt: 'low' });
	expect(cpuHeld?.rounds[0]?.cpuMs).toBeCloseTo(30, 0);
	expect(await busy(8, 8)).toMatchObject({ endedAt: 'low' });
	expect(await busy(4, 6)).toMatchObject({ endedAt: 'high' });
	// Where each runs on its own thread, the two overlap.
	const apart = await busy(8, 8, false);
	expect(apart).toMatchObject({ endedAt: 'high' });
	expect(apart?.rounds[0]?.cpuMs).toBeCloseTo(8, 0);
	expect(await busy(4, 16, false)).toMatchObject({ endedAt: 'low' });
	// A GPU that holds a phone's frames to 30 a second still steps down to Low.
	const phone = fakeCheckHost({
		start: 'medium',
		refreshHz: 30,
		busyMs: 40,
		rates: { medium: 30 },
	});
	expect(
		await calibratePreset(phone, { highest: 'high', start: checkStart('medium', 30, 60) }),
	).toMatchObject({ targetFps: 60, endedAt: 'low' });
});

test('a page that asks for 30 frames a second calibrates at 30', async () => {
	const host = fakeCheckHost({ start: 'low', refreshHz: 30 });
	host.maxTargetFps = 30;
	const result = await calibratePreset(host, {
		highest: 'medium',
		start: checkStart('low', 30, 30),
	});
	expect(result).toMatchObject({ targetFps: 30, endedAt: 'medium' });
});

test('a preset that loses the GPU misses at once, and the one that held comes back', async () => {
	const { host, result } = await calibrate({ losesAt: 'medium' });
	expect(result?.endedAt).toBe('low');
	// The new device has no pipelines, so the way back waits for them.
	expect(host.backCalls).toEqual([]);
	expect(host.restoreCalls).toEqual(['medium', 'low']);
});

test('a first preset that loses the GPU gives way to the lighter one', async () => {
	const { result, measured } = await calibrate({ start: 'medium', losesAt: 'medium' });
	expect(result?.endedAt).toBe('low');
	expect(measured).toEqual(['low']);
});

test('waits for a short load alone where the scene never settled before', async () => {
	const late = await calibrate({ settledAt: 3000 }, { loadMs: 2000 });
	expect(late.result).toMatchObject({ rounds: [], endedAt: 'low' });
	expect(late.host.clock).toBeLessThan(2000 + FRAME_MS);
	const soon = await calibrate({ settledAt: 1000 }, { loadMs: 2000 });
	expect(soon.result?.endedAt).toBe('high');
});

test('a preset that holds without room for the next one up is the last that the calibration tries', async () => {
	// At 60 fps, Low has room up to about 14.8 ms of GPU work a frame.
	const tight = await calibrate({ gpuMs: 15 });
	expect(tight.measured).toEqual(['low']);
	expect(tight.result).toMatchObject({ endedAt: 'low' });
	expect(tight.result?.unfinished).toBeUndefined();
	const roomy = await calibrate({ gpuMs: 14.5 });
	expect(roomy.measured).toEqual(['low', 'medium', 'high']);
});

test("the room for a climb comes from the held preset's last round, not a slow first one", async () => {
	// Medium's first round after its switch reads slow and heavy, as a hitch gives, and its second
	// holds with room for High.
	let switchedAt: number | undefined;
	const options: HostOptions = {
		start: 'low',
		hitch: { preset: 'medium', fps: 45, untilMs: 1000 },
		get gpuMs() {
			if (host.preset !== 'medium') return 10;
			switchedAt ??= host.clock;
			return host.clock - switchedAt < 1000 ? 25 : 10;
		},
	};
	const host = fakeCheckHost(options);
	const result = await calibratePreset(host, {
		highest: 'high',
		start: checkStart(host.preset, 60, host.maxTargetFps),
	});
	expect(result?.rounds.map((round) => round.preset)).toEqual(['low', 'medium', 'medium', 'high']);
	expect(result?.rounds[1]?.gpuMs).toBeGreaterThan(20);
	expect(result?.endedAt).toBe('high');
});

test('where each preset builds at its switch, a heavier preset starts only while its build fits too', async () => {
	// Medium's switch builds for 1.5 s, and High's would too. After Medium's round, a trial of High
	// fits in the time left, but its build beside it does not.
	const slow = { buildMs: { medium: 1500, high: 1500 } };
	const atSwitch = await calibrate({ ...slow, buildsAtSwitch: true });
	expect(atSwitch.measured).toEqual(['low', 'medium']);
	expect(atSwitch.result).toMatchObject({ endedAt: 'medium', unfinished: true });
	expect(atSwitch.host.restoreCalls).not.toContain('high');
	// Where builds ahead run, the switch builds nothing, so the trial alone must fit.
	const ahead = await calibrate(slow);
	expect(ahead.host.restoreCalls).toContain('high');
	// Builds that fit leave the climb as it was.
	const quick = await calibrate({ buildMs: { medium: 400, high: 400 }, buildsAtSwitch: true });
	expect(quick.measured).toEqual(['low', 'medium', 'high']);
});

test('estimates a switch by the pipelines counted for it, at the slowest time for each pipeline', async () => {
	// Medium's switch builds 2 pipelines quickly, and High's builds 16, as on a phone whose builds
	// stall. The longest switch so far, Medium's, says that High's build fits, and it does not.
	const builds = { buildMs: { medium: 400, high: 3200 }, buildsAtSwitch: true };
	const pipelines = { medium: 2, high: 16 };
	const counted = await calibrate({ ...builds, switchPipelines: pipelines });
	expect(counted.measured).toEqual(['low', 'medium']);
	expect(counted.result).toMatchObject({ endedAt: 'medium', unfinished: true });
	expect(counted.host.restoreCalls).not.toContain('high');
	// Without the counts, the longest switch so far lets High's switch start.
	const uncounted = await calibrate(builds);
	expect(uncounted.host.restoreCalls).toContain('high');
});

test('counts the pipelines of the next preset before a switch where nobody counted them, and stays below a build that no calibration holds', async () => {
	// An iPhone 18 Pro on Island: the reading during the load found no room, so nothing counted
	// Medium's 37 pipelines. Its switch then froze the frames for about 20 s behind the card.
	const iPhone = {
		buildsAtSwitch: true,
		rates: { low: 55 },
		buildMs: { medium: 37 * 505 },
		switchPipelines: { medium: 37 },
	};
	const counted = await calibrate({ ...iPhone, countsLate: true });
	expect(counted.measured).toEqual(['low']);
	expect(counted.host.restoreCalls).toEqual([]);
	// The result is final, so the next visit does not try Medium again.
	expect(counted.result).toMatchObject({ endedAt: 'low' });
	expect(counted.result?.unfinished).toBeUndefined();
	expect(counted.host.clock).toBeLessThan(CALIBRATION_LIMIT_MS / 2);
	// No count came, so nothing says that Medium's build fits.
	const never = await calibrate({ ...iPhone, countsLate: 'never' });
	expect(never.host.restoreCalls).toEqual([]);
	expect(never.result?.unfinished).toBeUndefined();
	expect(never.host.clock).toBeLessThanOrEqual(CALIBRATION_LIMIT_MS + FRAME_MS);
	// The wait for a count ends within the limit, however late the climb begins.
	for (const spentMs of [3000, 4000, 4400]) {
		const { host } = await calibrate({ ...iPhone, countsLate: 'never' }, { spentMs });
		const most = CALIBRATION_LIMIT_MS + CHECK_SETTLE_QUIET_MS;
		expect(host.clock + spentMs).toBeLessThanOrEqual(most + FRAME_MS);
	}
	// A build that fits is measured once it is counted.
	const quick = await calibrate({
		buildsAtSwitch: true,
		countsLate: true,
		buildMs: { medium: 400 },
		switchPipelines: { medium: 2, high: 2 },
	});
	expect(quick.measured).toEqual(['low', 'medium', 'high']);
});

test('counts the pipelines that a switch starts beside those that a stall held for it, and names the held ones', async () => {
	// A stall held Medium's 2 pipelines for its switch, which starts 1 more of its own.
	const { measured, result } = await calibrate({
		heldAhead: true,
		switchPipelines: { medium: 2 },
		startsAtSwitch: { medium: 1 },
	});
	expect(measured).toEqual(['low', 'medium', 'high']);
	const [, medium, high] = result?.rounds ?? [];
	expect(medium).toMatchObject({ preset: 'medium', pipelines: 3, held: 2 });
	// High's switch had nothing held, so its round names none.
	expect(high?.held).toBeUndefined();
	const plain = await calibrate();
	expect(plain.result?.rounds.some((round) => 'held' in round)).toBe(false);
});

test('estimates a switch at the slowest time for each pipeline of the switches before it', async () => {
	// Medium's switch builds 2 pipelines at about 120 ms each, and High's 2 at about 620 ms each, so
	// Ultra's 4 take about 2.5 s: more than the time left beside its trial.
	const { measured, result, host } = await calibrate(
		{
			buildsAtSwitch: true,
			buildMs: { medium: 200, high: 1200, ultra: 2400 },
			switchPipelines: { medium: 2, high: 2, ultra: 4 },
			timing: { limitMs: 8000 },
		},
		{ highest: 'ultra' },
	);
	const switches = result?.rounds.filter((round) => round.switchMs !== undefined) ?? [];
	const each = switches.map((round) => (round.switchMs ?? 0) / (round.pipelines ?? 1));
	expect(each[1]).toBeGreaterThan(4 * (each[0] ?? 0));
	expect(measured).toEqual(['low', 'medium', 'high']);
	expect(result).toMatchObject({ endedAt: 'high', unfinished: true });
	expect(host.restoreCalls).not.toContain('ultra');
});

test('estimates the next switch of a run that goes on from an earlier one by the stored switches', async () => {
	// The earlier run's switch to Medium built 2 pipelines in about 3 s, and its time ended there.
	const builds = { buildsAtSwitch: true, switchPipelines: { medium: 2, high: 16 } };
	const earlier = await calibrate({ ...builds, buildMs: { medium: 3000 } });
	expect(earlier.result).toMatchObject({ endedAt: 'medium', unfinished: true });
	expect(earlier.result?.rounds.find((round) => round.switchMs !== undefined)?.pipelines).toBe(2);
	// The next start runs Medium with no switch of its own. High's 16 pipelines at the stored time
	// for each would take far longer than the run's time, so High's switch does not start.
	const resumes = earlier.result;
	const times = slowestSwitches(resumes?.rounds ?? []);
	expect(times?.pipelineMs).toBeGreaterThan(1000);
	const switches = { built: ['medium' as const], times };
	const next = await calibrate({ ...builds, start: 'medium' }, { resumes, switches });
	expect(next.host.restoreCalls).not.toContain('high');
	expect(next.result).toMatchObject({ endedAt: 'medium', unfinished: true });
	// Without the stored switches, the run has no time for a pipeline, and High's switch starts.
	const blind = await calibrate({ ...builds, start: 'medium' }, { resumes });
	expect(blind.host.restoreCalls).toContain('high');
});

test('does not start a cold switch on the stored time for each pipeline, and ignores a damaged one', async () => {
	// High's pipelines come from the cache, so its switch is quick. Ultra's 16 build cold, and the
	// stored time of 800 ms for each says that they cannot fit.
	const builds = {
		buildsAtSwitch: true,
		buildMs: { medium: 100, high: 100, ultra: 12_800 },
		switchPipelines: { medium: 2, high: 2, ultra: 16 },
	};
	const stored = await calibrate(builds, {
		highest: 'ultra',
		switches: { built: [], times: { switchMs: 8000, pipelineMs: 800 } },
	});
	expect(stored.host.restoreCalls).toContain('high');
	expect(stored.host.restoreCalls).not.toContain('ultra');
	// A time that is not a number counts as none, so High's own slow switch, at 800 ms for each
	// pipeline, still stops Ultra's, as it does with no stored time.
	const slowHigh = { ...builds, buildMs: { ...builds.buildMs, high: 1600 } };
	const switches = { built: [], times: { switchMs: Number.NaN, pipelineMs: Number.NaN } };
	const damaged = await calibrate(slowHigh, { highest: 'ultra', switches });
	const none = await calibrate(slowHigh, { highest: 'ultra' });
	expect(none.host.restoreCalls).not.toContain('ultra');
	expect(damaged.host.restoreCalls).toEqual(none.host.restoreCalls);
	expect(
		slowestSwitches([
			{ preset: 'high', presentedFps: 20, completedFps: 20, switchMs: Number.NaN, pipelines: 2 },
		]),
	).toBeUndefined();
	// A damaged round beside a good stored time leaves that time as it was.
	const kept = { switchMs: 500, pipelineMs: 50 };
	const bad = { preset: 'high', presentedFps: 20, completedFps: 20 } as const;
	expect(slowestSwitches([{ ...bad, switchMs: Number.NaN, pipelines: 2 }], kept)).toEqual(kept);
	expect(slowestSwitches([{ ...bad, switchMs: 100, pipelines: Number.NaN }], kept)).toEqual(kept);
});

test("keeps the estimate at the stored times, which no quick switch of the run's own lowers", async () => {
	// Medium's and High's switches are cold, but quick. The stored 800 ms for each pipeline stays
	// the estimate, so Ultra's 16 pipelines do not start.
	const builds = {
		buildsAtSwitch: true,
		buildMs: { medium: 100, high: 100, ultra: 12_800 },
		switchPipelines: { medium: 2, high: 2, ultra: 16 },
		timing: { limitMs: 12_000 },
	};
	const times = { switchMs: 8000, pipelineMs: 800 };
	const run = await calibrate(builds, { highest: 'ultra', switches: { built: [], times } });
	expect(run.result).toMatchObject({ endedAt: 'high', unfinished: true });
	expect(run.host.restoreCalls).not.toContain('ultra');
	// Where the start counted no pipelines for a preset, the stored longest switch stays the estimate.
	const { switchPipelines: _, ...uncounted } = builds;
	const longest = await calibrate(uncounted, { highest: 'ultra', switches: { built: [], times } });
	expect(longest.result).toMatchObject({ endedAt: 'high', unfinished: true });
	expect(longest.host.restoreCalls).not.toContain('ultra');
});

test('times no build by a switch to a preset that the browser built before', async () => {
	// High's switch takes 3 s for its 2 pipelines, as a busy phone's might. Where the browser built
	// High before, the switch found its pipelines in the cache, so its time says nothing of a build:
	// Ultra's 4 take the floor's 1.43 s and start. Where High built cold, its 1.5 s for each pipeline
	// says that Ultra's 6 s cannot fit.
	const builds = {
		buildsAtSwitch: true,
		buildMs: { medium: 100, high: 3000, ultra: 1000 },
		switchPipelines: { medium: 2, high: 2, ultra: 4 },
		timing: { limitMs: 9000 },
	};
	const cached = await calibrate(builds, { highest: 'ultra', switches: { built: ['high'] } });
	expect(cached.host.restoreCalls).toContain('ultra');
	const cold = await calibrate(builds, { highest: 'ultra', switches: { built: [] } });
	expect(cold.host.restoreCalls).not.toContain('ultra');
});

test('builds by the floor that phones measured where no cold switch timed a build', async () => {
	// The stored times lapsed, and the browser built Medium and High before, so their quick switches
	// time nothing. Ultra's 16 pipelines take the floor's 740 ms and 230 ms for each further one,
	// 4.19 s, which does not fit beside its trial.
	const builds = {
		buildsAtSwitch: true,
		buildMs: { medium: 100, high: 100, ultra: 12_800 },
		switchPipelines: { medium: 2, high: 2, ultra: 16 },
	};
	const run = await calibrate(builds, {
		highest: 'ultra',
		switches: { built: ['medium', 'high'] },
	});
	expect(run.measured).toEqual(['low', 'medium', 'high']);
	expect(run.result).toMatchObject({ endedAt: 'high', unfinished: true });
	expect(run.host.restoreCalls).not.toContain('ultra');
	expect(floorBuildMs(16)).toBe(4190);
	expect(floorBuildMs()).toBe(SWITCH_FLOOR_MS.first);
});
