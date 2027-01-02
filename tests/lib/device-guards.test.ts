import { describe, expect, it } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { MEMORY_REFUSED } from '../pages/lib/room.ts';
import {
	type EndedEarly,
	finishInNewSessions,
	memoryResetText,
	mergedSummary,
	noFramesTodo,
	refreshProblem,
	refreshText,
	summaryLine,
	TIMED_PLANS,
	TurnGuard,
} from '../real-browsers.ts';
import { cloudDevice } from './cloud-devices.ts';
import { NO_FRAMES } from './device-record.ts';
import type { Check } from './plans.ts';
import { RUNS_DIR } from './report-collector.ts';
import {
	type ItemResult,
	keepsRefusingMemory,
	OOM_STOP_PAGES,
	OOM_WINDOW_PAGES,
	outOfMemory,
	type Plan,
	type PlanItem,
	pagesLeft,
	readResult,
	runName,
	waitForRunners,
	writePlan,
	writeRunnerFile,
} from './runs.ts';

const E1109 = {
	ok: false,
	error:
		"E1109: the browser refused the engine's shared memory of 1024 MiB 7 times: Out of memory.",
};
const BROWSER_OOM = { ok: false, error: 'Out of memory' };
const PASSED = { ok: true };
const OTHER_FAILURE = { ok: false, error: 'the image differs from its reference in 3% of pixels' };

describe('the out-of-memory guard', () => {
	// Whether each page failed for lack of memory, oldest first.
	const X = true;
	const o = false;

	it('ends a turn after pages in a row that fail for lack of memory', () => {
		expect(OOM_STOP_PAGES).toBe(3);
		expect(keepsRefusingMemory([o, o, X, X])).toBe(false);
		expect(keepsRefusingMemory([o, o, X, X, X])).toBe(true);
		expect(keepsRefusingMemory([X, X, X])).toBe(true);
	});

	it('ends a turn after 3 such pages within the last 5, with others between them', () => {
		expect(OOM_WINDOW_PAGES).toBe(5);
		expect(keepsRefusingMemory([X, o, X, o, X])).toBe(true);
		expect(keepsRefusingMemory([o, o, o, X, o, X, X])).toBe(true);
		// The first failure is no longer among the last 5 pages.
		expect(keepsRefusingMemory([X, o, o, o, X, X])).toBe(false);
	});

	it('lets a run go on after a single page that fails for lack of memory', () => {
		expect(keepsRefusingMemory([X])).toBe(false);
		expect(keepsRefusingMemory([o, X, o, o, o])).toBe(false);
		expect(keepsRefusingMemory([o, o, o, o, X])).toBe(false);
	});

	it("knows E1109 and the browser's own out-of-memory error, and only on failed pages", () => {
		expect(outOfMemory(E1109)).toBe(true);
		expect(outOfMemory(BROWSER_OOM)).toBe(true);
		expect(
			outOfMemory({ ok: false, error: 'RangeError: WebAssembly.Memory(): out of memory' }),
		).toBe(true);
		expect(outOfMemory(OTHER_FAILURE)).toBe(false);
		// A page that ran out of time while the engine still waited for its memory.
		const waiting = ['10 ms null3d-sketch: started', `20 ms ${MEMORY_REFUSED}: Out of memory`];
		expect(outOfMemory({ ok: false, error: 'no result within 30 s', trail: waiting })).toBe(true);
		expect(outOfMemory({ ok: false, error: 'no result within 30 s', trail: [] })).toBe(false);
		expect(outOfMemory({ ok: false, error: 'the first frame took 20 s', trail: waiting })).toBe(
			false,
		);
		expect(outOfMemory({ ok: true, error: E1109.error })).toBe(false);
		expect(outOfMemory(undefined)).toBe(false);
	});
});

describe('TurnGuard', () => {
	const ids = ['a', 'b', 'room', 'c', 'd', 'e', 'f'];
	/** A run of these items, where `room` pushes the memory limit on purpose. */
	async function withPlan(test: (plan: Plan<Check>) => Promise<void> | void): Promise<void> {
		const plan = writePlan<Check>(
			`${runName('test')}-oom-guard-${process.pid}`,
			ids.map((id) => ({
				id,
				path: `/${id}`,
				timeoutSeconds: 30,
				check: id === 'room' ? { kind: 'room', maximumMiB: 4096 } : { kind: 'isolation' },
			})),
		);
		try {
			await test(plan);
		} finally {
			rmSync(join(RUNS_DIR, plan.run), { recursive: true, force: true });
		}
	}
	const store = (plan: Plan<Check>, runner: string, results: Record<string, ItemResult>) => {
		for (const [id, result] of Object.entries(results))
			writeRunnerFile(plan.run, runner, id, result);
	};

	it('ends the turn of a browser that keeps refusing memory, and records what to run again', () =>
		withPlan((plan) => {
			const stopped: string[] = [];
			const guard = new TurnGuard(plan, new Map([['ipad-safari', { kind: 'lan' }]]), (runner) =>
				stopped.push(runner),
			);
			// One page short of a result, and a refused page that only looks for the limit.
			store(plan, 'ipad-safari', { a: PASSED, b: E1109, room: E1109, c: PASSED });
			expect(guard.endTurn('ipad-safari')).toBe(false);
			store(plan, 'ipad-safari', { d: BROWSER_OOM });
			expect(guard.endTurn('ipad-safari')).toBe(false);
			store(plan, 'ipad-safari', { e: E1109 });
			expect(guard.endTurn('ipad-safari')).toBe(true);
			expect(stopped).toEqual(['ipad-safari']);
			const ended = guard.ended.get('ipad-safari') as EndedEarly;
			expect(ended).toMatchObject({
				reason:
					"the browser keeps refusing the engine's memory (E1109 and Out of memory on 3 of its last 5 pages)",
				pages: ['b', 'd', 'e'],
				// The pages without a result, and those that failed for lack of memory.
				only: ['b', 'room', 'd', 'e', 'f'],
				todo: 'Quit and reopen Safari on the iPad, bring the runner page to the front, then run again with --only b,room,d,e,f',
			});
			expect(readResult(plan.run, 'ipad-safari', 'ended-early')).toMatchObject(ended);
		}));

	it('ends the turn on refused pages that passed pages followed before the guard looked', () =>
		withPlan((plan) => {
			const guard = new TurnGuard(plan, new Map(), () => {});
			store(plan, 'ipad-safari', { a: E1109, b: E1109, room: PASSED, c: E1109, d: PASSED });
			store(plan, 'ipad-safari', { e: PASSED, f: PASSED });
			expect(guard.endTurn('ipad-safari')).toBe(true);
			expect(guard.ended.get('ipad-safari')?.pages).toEqual(['a', 'b', 'c']);
		}));

	it('keeps a browser going after one refused page, and watches each runner apart', () =>
		withPlan((plan) => {
			const guard = new TurnGuard(plan, new Map(), () => {});
			store(plan, 'ipad-safari', { a: E1109, b: PASSED, room: PASSED, c: OTHER_FAILURE });
			store(plan, 'ipad-brave', { a: E1109, b: E1109 });
			expect(guard.endTurn('ipad-safari')).toBe(false);
			expect(guard.endTurn('ipad-brave')).toBe(false);
			store(plan, 'ipad-safari', { d: PASSED, e: PASSED, f: PASSED });
			expect(guard.endTurn('ipad-safari')).toBe(false);
			expect(guard.ended.size).toBe(0);
		}));

	it('names the browser, the device and the next step for each kind of runner', () => {
		const only = ['a', 'b'];
		expect(memoryResetText('mac-safari', { kind: 'mac', app: 'Safari' }, only)).toBe(
			'Quit and reopen Safari on this computer, then run again with --only a,b',
		);
		expect(
			memoryResetText('sm-s926b-chrome-beta', { kind: 'android', browser: 'chrome-beta' }, only),
		).toBe('Quit and reopen Chrome Beta on the phone, then run again with --only a,b');
		expect(memoryResetText('ipad-brave', { kind: 'lan' }, only)).toBe(
			'Quit and reopen Brave on the iPad, bring the runner page to the front, then run again with --only a,b',
		);
	});

	it("gives --only an item's own id when it failed in a later round", () =>
		withPlan((plan) => {
			plan.items = [
				...plan.items,
				...plan.items.map((item) => ({ ...item, id: `${item.id}-round-2` })),
			];
			const guard = new TurnGuard(plan, new Map(), () => {});
			for (const id of ids) writeRunnerFile(plan.run, 'ipad-safari', id, PASSED);
			store(plan, 'ipad-safari', {
				'a-round-2': E1109,
				'b-round-2': E1109,
				'room-round-2': PASSED,
			});
			expect(guard.endTurn('ipad-safari')).toBe(false);
			store(plan, 'ipad-safari', { 'c-round-2': E1109 });
			expect(guard.endTurn('ipad-safari')).toBe(true);
			expect(guard.ended.get('ipad-safari')?.only).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
		}));

	it('ends the turn of a runner page that got no animation frames, at once, and says what to do', () =>
		withPlan(async (plan) => {
			const runner = 'tmgalaxys25-chrome';
			const launch = { kind: 'cloud' as const, device: cloudDevice(runner)! };
			const stopped: string[] = [];
			const guard = new TurnGuard(plan, new Map([[runner, launch]]), (name) => stopped.push(name));
			writeRunnerFile(plan.run, runner, 'device', { refreshRateHz: null, visibility: 'hidden' });
			expect(guard.endTurn(runner)).toBe(false);
			writeRunnerFile(plan.run, runner, NO_FRAMES, { visibility: 'hidden', step: 'device' });
			const started = Date.now();
			expect(await waitForRunners(plan, [runner], { endTurn: guard.endTurn })).toEqual([]);
			expect(Date.now() - started).toBeLessThan(5_000);
			expect(stopped).toEqual([runner]);
			const ended = {
				reason: 'the browser reports the page hidden, so it gets no animation frames',
				pages: ['device'],
				todo: `The session could not bring the page to the front. Run it again with bun run devices:cloud --only ${runner} for a new session, or test this browser in a live session on TestMu's site, where a person holds the device`,
				only: [],
			};
			expect(guard.ended.get(runner)).toMatchObject(ended);
			expect(readResult(plan.run, runner, 'ended-early')).toMatchObject(ended);
			expect(guard.endTurn(runner)).toBe(true);
			expect(stopped).toEqual([runner]);
		}));

	it('tells the person at a device on the network to bring its runner page to the front', () => {
		expect(noFramesTodo('ipad-safari', { kind: 'lan' })).toBe(
			'Bring the runner page to the front in Safari on the iPad, keep the screen on, then run again',
		);
	});

	it('stops waiting for a runner whose turn the guard ended, and goes on with the others', () =>
		withPlan(async (plan) => {
			writeRunnerFile(plan.run, 'ipad-safari', 'device', {});
			writeRunnerFile(plan.run, 'sm-s926b-chrome', 'device', {});
			writeRunnerFile(plan.run, 'sm-s926b-chrome', 'done', {});
			const finished = await waitForRunners(plan, ['ipad-safari', 'sm-s926b-chrome'], {
				endTurn: (runner) => runner === 'ipad-safari',
			});
			expect(finished).toEqual(['sm-s926b-chrome']);
		}));

	it("says in the run's summary that a turn ended early, and how many pages never ran", () => {
		const endedEarly: EndedEarly = {
			reason: "the browser keeps refusing the engine's memory (E1109 on 3 of its last 3 pages)",
			pages: ['b', 'c', 'd'],
			todo: '',
			only: [],
			endedAt: '',
		};
		expect(summaryLine('ipad-safari', { pass: 6, skip: 0, fail: 3, notRun: 481, endedEarly })).toBe(
			"ipad-safari: 6 passed, 0 skipped, 3 failed, 481 not run; ended early: the browser keeps refusing the engine's memory (E1109 on 3 of its last 3 pages)",
		);
		expect(
			summaryLine('ipad-safari', {
				pass: 6,
				skip: 0,
				fail: 3,
				notRun: 481,
				endedEarly,
				browser: 'Safari 26',
			}),
		).toMatch(
			/^ipad-safari \(Safari 26\): 6 passed, 0 skipped, 3 failed, 481 not run; ended early: /,
		);
	});
});

describe('the refresh rate guard', () => {
	it('times frames and loads in the plans that measure them', () => {
		for (const plan of ['bench', 'startup', 'governor', 'skinning', 'overload', 'soak'])
			expect(TIMED_PLANS.has(plan)).toBe(true);
		expect(TIMED_PLANS.has('checks')).toBe(false);
	});

	it('accepts a rate that holds near the expected one', () => {
		expect(refreshProblem([59, 60, 59, 60])).toBeUndefined();
		expect(refreshProblem([120, 120])).toBeUndefined();
		expect(refreshProblem([])).toBeUndefined();
	});

	it('marks a rate well below the expected one', () => {
		expect(refreshProblem([59, 37, 59])).toBe('the display ran at 37 Hz (expected 60)');
		expect(refreshProblem([54])).toBe('the display ran at 54 Hz (expected 60)');
	});

	it('marks a rate that changes by more than a tenth between pages', () => {
		expect(refreshProblem([120, 60, 120])).toBe(
			"the display's rate changed between 60 and 120 Hz through the run",
		);
		expect(refreshProblem([60, 66])).toBeUndefined();
	});

	it('says what to check on each kind of device, and that the figures are unreliable', () => {
		const problem = 'the display ran at 37 Hz (expected 60)';
		expect(refreshText('ipad-safari', { kind: 'lan' }, problem)).toBe(
			'ipad-safari: the display ran at 37 Hz (expected 60): the iPad is hot, or Limit Frame Rate is off, or Low Power Mode or Reduce Motion is on; let it cool and check its settings. Its timing figures in this run are unreliable.',
		);
		expect(refreshText('sm-s926b-chrome', { kind: 'android', browser: 'chrome' }, problem)).toBe(
			'sm-s926b-chrome: the display ran at 37 Hz (expected 60): the phone is hot, or Motion smoothness is not Standard, or battery saver is on; let it cool and check its settings. Its timing figures in this run are unreliable.',
		);
		expect(
			summaryLine('ipad-safari', { pass: 4, skip: 0, fail: 0, unreliableTiming: problem }),
		).toBe(
			'ipad-safari: 4 passed, 0 skipped, 0 failed; timing figures unreliable: the display ran at 37 Hz (expected 60)',
		);
	});
});

describe('the pages that a cloud browser had no memory left for', () => {
	const pages = (count: number) =>
		Array.from({ length: count }, (_, i) => ({ id: `page-${i}` }) as PlanItem<Check>);
	/** A new session that leaves this many pages, or none. */
	const session = (left: number) => ({
		left: new Map(left > 0 ? [['tmiphone17-safari', pages(left)]] : []),
	});
	const finish = async (sessions: ReturnType<typeof session>[]) => {
		const asked: number[] = [];
		const outcomes = await finishInNewSessions('tmiphone17-safari', pages(12), async (items) => {
			asked.push(items.length);
			return sessions[asked.length - 1] as ReturnType<typeof session>;
		});
		expect(outcomes).toHaveLength(asked.length);
		return asked;
	};

	it('are those with no result and those that failed for lack of memory', () => {
		const results: Record<string, ItemResult> = {
			'page-0': PASSED,
			'page-1': E1109,
			'page-2': OTHER_FAILURE,
		};
		expect(pagesLeft(pages(4), (id) => results[id]).map(({ id }) => id)).toEqual([
			'page-1',
			'page-3',
		]);
	});

	it('run in one new session after another until none is left', async () => {
		expect(await finish([session(5), session(0)])).toEqual([12, 5]);
	});

	it('stop when a new session gets no further', async () => {
		expect(await finish([session(5), session(5)])).toEqual([12, 5]);
	});
});

describe("a runner's result over several runs", () => {
	const summary = (
		passed: string[],
		failed: string[],
		notRun = 0,
		skipped: string[] = [],
		pageless = 0,
		handedOn: string[] = [],
	) => ({
		pass: passed.length,
		skip: skipped.length,
		fail: failed.length + pageless,
		passed,
		failed,
		skipped,
		handedOn,
		...(notRun > 0 && { notRun }),
	});

	it('counts each page once, by its last result', () => {
		const merged = mergedSummary([
			summary(['a'], ['b', 'c'], 2, [], 0, ['b', 'c']),
			summary(['b', 'd'], ['c', 'e'], 0, [], 0, ['e']),
			summary(['e'], []),
		]);
		expect(merged).toEqual(summary(['a', 'b', 'd', 'e'], ['c']));
	});

	it('counts a page that two runs skipped once, and still shows one that never ran', () => {
		const merged = mergedSummary([
			summary(['a'], ['b'], 2, ['c'], 0, ['b']),
			summary(['b'], [], 0, ['c']),
		]);
		expect(merged).toEqual(summary(['a', 'b'], [], 2, ['c']));
	});

	it('keeps a failure that belongs to no page, as a runner page that never started', () => {
		const merged = mergedSummary([summary(['a'], ['b']), summary([], [], 0, [], 1)]);
		expect(merged).toEqual(summary(['a'], ['b'], 0, [], 1));
	});

	it('counts the pages that no run reached', () => {
		expect(mergedSummary([summary(['a'], ['b'], 3), summary(['b'], ['c'], 2)]).notRun).toBe(2);
	});

	it('keeps a failure of its own when the page draws again for a page that is compared with it', () => {
		const merged = mergedSummary([
			summary(['a'], ['b', 'c'], 0, [], 0, ['c']),
			summary(['b', 'c'], []),
		]);
		expect(merged).toEqual(summary(['a', 'c'], ['b']));
	});
});
