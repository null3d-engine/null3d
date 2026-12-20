import { describe, expect, it } from 'bun:test';
import {
	type AnswerKind,
	answerOfPhone,
	answerOfRun,
	memoryGrowth,
	memoryRules,
	newestVersions,
	playMemoryLimitMb,
} from './device-rules.js';
import { type DeviceRun, NOT_TOLD, problemsOfRun } from './device-run.js';

/** Changes to a made-up run. A part is laid over the part of the good run. */
type Changes = {
	[Name in keyof DeviceRun]?: DeviceRun[Name] extends object
		? Partial<DeviceRun[Name]> | DeviceRun[Name]
		: DeviceRun[Name];
};

const END: DeviceRun['end'] = {
	how: 'finished',
	reason: NOT_TOLD,
	signal: NOT_TOLD,
	description: NOT_TOLD,
	inFront: NOT_TOLD,
	tellsLowMemory: NOT_TOLD,
	code: NOT_TOLD,
	at: NOT_TOLD,
	text: NOT_TOLD,
};

/** Memory readings every 10 seconds, with the amount that `at` gives for each second. */
const readings = (at: (second: number) => number, seconds = 600) =>
	Array.from({ length: seconds / 10 + 1 }, (_, i) => [i * 10, at(i * 10)] as const);

/** An app that worked for ten minutes on a phone with 5,500 MB. */
const GOOD: DeviceRun = {
	format: 1,
	date: '2026-12-20T18:00:00.000Z',
	game: { version: '1.4' },
	engine: { version: '0.3.2', commit: '1fa8bdc3a' },
	build: 'production',
	kind: 'app',
	device: {
		maker: 'Maker',
		model: 'B',
		emulator: false,
		system: 'Android',
		systemVersion: '15',
		browser: NOT_TOLD,
		gpu: 'Mali-G68',
		memoryMb: 5500,
		freeMemoryMb: 2100,
	},
	gpu: { path: 'webgpu', why: 'the best path of this phone' },
	level: 'low',
	canvas: [1600, 720],
	charging: true,
	thermal: { start: 'none', end: 'light' },
	seconds: 600,
	leftFront: 0,
	first: { fps: 60, slowShare: 0.01 },
	last: { fps: 58, slowShare: 0.02 },
	memory: readings(() => 900),
	end: END,
};

/** The good run with changes. */
function run(changes: Changes = {}): DeviceRun {
	const laid = Object.entries(changes).map(([name, value]) => {
		const held = GOOD[name as keyof DeviceRun];
		const part = typeof held === 'object' && !Array.isArray(held) && typeof value === 'object';
		return [name, part ? { ...held, ...value } : value];
	});
	return { ...GOOD, ...Object.fromEntries(laid) };
}

/** An app that Android closed after four minutes, in front, for `reason`. */
const closed = (end: Partial<DeviceRun['end']> = {}, changes: Changes = {}) =>
	run({
		seconds: 240,
		last: NOT_TOLD,
		...changes,
		end: { how: 'exit', reason: 'LOW_MEMORY', inFront: true, ...end },
	});

const kind = (changes: Changes) => answerOfRun(run(changes)).kind;
const closedKind = (end: Partial<DeviceRun['end']>, changes?: Changes) =>
	answerOfRun(closed(end, changes)).kind;

describe('the result file of a run', () => {
	it('is right when every field has a value or says that the device did not tell it', () => {
		expect(problemsOfRun(GOOD)).toEqual([]);
		expect(problemsOfRun(closed())).toEqual([]);
		expect(problemsOfRun(JSON.parse(JSON.stringify(GOOD)))).toEqual([]);
	});

	it('is refused when any field is left out', () => {
		const without = (value: object, at: string): string[] =>
			Object.entries(value).flatMap(([name, held]) => {
				const path = at ? `${at}.${name}` : name;
				const copy = structuredClone(GOOD) as unknown as Record<string, unknown>;
				const parent = at ? (copy[at] as Record<string, unknown>) : copy;
				delete parent[name];
				expect(problemsOfRun(copy)).toEqual([`${path} is missing`]);
				const part = !at && typeof held === 'object' && !Array.isArray(held);
				return part && !['first', 'last'].includes(name) ? without(held, name) : [];
			});
		without(GOOD, '');
	});

	it('is refused with a field that the format does not know, or with an address in a text', () => {
		const account = { ...GOOD, device: { ...GOOD.device, serial: 'R5CT' } };
		expect(problemsOfRun(account)).toEqual(['device.serial is no field of a run']);
		const text = problemsOfRun(run({ end: { text: 'see https://service.example/session/1' } }));
		expect(text).toEqual(['end.text must be a text without an address']);
	});

	it('is refused with a value of the wrong kind', () => {
		const wrong = (changes: object) => problemsOfRun({ ...GOOD, ...changes })[0];
		expect(wrong({ format: 2 })).toBe('format must be one of 1');
		expect(wrong({ date: 'today' })).toBe('date must be a date with its time');
		expect(wrong({ level: 'lowest' })).toStartWith('level must be one of low');
		expect(wrong({ seconds: '600' })).toBe('seconds must be a number of 0 or more');
		expect(wrong({ seconds: NOT_TOLD })).toBe('seconds must be a number of 0 or more');
		expect(wrong({ last: { fps: 30, slowShare: 2 } })).toStartWith('last must be a frame rate');
		expect(
			wrong({
				memory: [
					[10, 1],
					[10, 2],
				],
			}),
		).toStartWith('memory must be pairs');
		expect(wrong({ device: null })).toBe('device must hold fields');
		expect(problemsOfRun(null)).toEqual(['the file must hold fields']);
	});
});

describe('the answer of one run', () => {
	it('works only after ten minutes', () => {
		expect(kind({})).toBe('works');
		expect(kind({ seconds: 599 })).toBe('not-known');
	});

	it('works only with a build for production', () => {
		expect(kind({ build: 'development' })).toBe('not-known');
	});

	it('works only when the player stayed in the game', () => {
		expect(kind({ leftFront: 1 })).toBe('not-known');
	});

	it('is too slow below the lowest frame rate in the last minute, also in a short run', () => {
		const slow = { last: { fps: 24, slowShare: 0.5 } };
		expect(kind(slow)).toBe('slow');
		expect(kind({ ...slow, seconds: 120 })).toBe('slow');
		expect(kind({ ...slow, seconds: 119 })).toBe('not-known');
	});

	it('is too slow when only the first minute was slow, and says so', () => {
		const start = run({ first: { fps: 20, slowShare: 0.6 } });
		expect(answerOfRun(start)).toMatchObject({ kind: 'slow' });
		expect(answerOfRun(start).text).toStartWith('slow at the start');
		expect(kind({ first: { fps: 20, slowShare: 0.6 }, seconds: 300 })).toBe('not-known');
	});

	it("takes the game's own lowest frame rate, in whole frames", () => {
		const steady = run({ first: { fps: 29.7, slowShare: 0 }, last: { fps: 29.6, slowShare: 0 } });
		expect(answerOfRun(steady).kind).toBe('works');
		expect(answerOfRun(steady, 60).kind).toBe('slow');
		expect(kind({ last: { fps: 29.4, slowShare: 0 } })).toBe('slow');
	});

	it('finds memory that still grows in the last five minutes, and not growth before', () => {
		expect(kind({ memory: readings((second) => 900 + second * 0.2) })).toBe('works-memory-grows');
		expect(kind({ memory: readings((second) => 900 + Math.min(second, 280) * 2) })).toBe('works');
		expect(kind({ memory: readings((second) => (second === 590 ? 2000 : 900)) })).toBe('works');
		expect(kind({ memory: readings(() => 900, 300) })).toBe('not-known');
		expect(kind({ memory: NOT_TOLD })).toBe('not-known');
	});

	it("names an app that holds more than Play's limit, from Android 13 on", () => {
		const much = { memory: readings(() => 2900) };
		expect(kind(much)).toBe('works-over-play-limit');
		expect(kind({ ...much, device: { systemVersion: '12' } })).toBe('works');
		expect(kind({ ...much, device: { memoryMb: 7400 } })).toBe('works');
		expect(kind({ ...much, kind: 'web' })).toBe('works');
	});

	it('reads why Android closed an app that was in front', () => {
		const cases: [Partial<DeviceRun['end']>, AnswerKind][] = [
			[{}, 'closed-low-memory'],
			[{ reason: 'MEMORY_LIMITER' }, 'closed-app-limit'],
			[{ reason: 'OTHER', description: 'MemoryLimiter:AnonSwap' }, 'closed-app-limit'],
			[{ reason: 'OTHER', description: 'remove task' }, 'closed-unknown'],
			[{ reason: 'SIGNALED', signal: 9, tellsLowMemory: false }, 'closed-perhaps-memory'],
			[{ reason: 'SIGNALED', signal: 9, tellsLowMemory: true }, 'closed-unknown'],
			[{ reason: 'SIGNALED', signal: 6, tellsLowMemory: false }, 'closed-unknown'],
			[{ reason: NOT_TOLD }, 'closed-unknown'],
			[{ reason: 'USER_REQUESTED' }, 'not-known'],
			[{ reason: 'PACKAGE_UPDATED' }, 'not-known'],
		];
		for (const [end, wanted] of cases) expect([end, closedKind(end)]).toEqual([end, wanted]);
	});

	it('does not count a close behind another app, or one that may have been there', () => {
		for (const inFront of [false, NOT_TOLD] as const)
			for (const reason of ['LOW_MEMORY', 'MEMORY_LIMITER', 'SIGNALED'])
				expect(closedKind({ reason, inFront })).toBe('not-known');
	});

	it('tells a fault of the game from one of the engine', () => {
		const error = (end: Partial<DeviceRun['end']>) => kind({ end: { how: 'error', ...end } });
		expect(error({ at: 'game', text: 'x is undefined' })).toBe('game-fault');
		expect(error({ at: 'game', code: 'E1402' })).toBe('game-fault');
		expect(error({ at: 'engine', code: 'E1303' })).toBe('engine-fault');
		expect(error({ code: 'E1303' })).toBe('engine-fault');
		expect(error({})).toBe('game-fault');
		expect(closedKind({ reason: 'CRASH_NATIVE' })).toBe('engine-fault');
		expect(closedKind({ reason: 'CRASH', at: 'game' })).toBe('game-fault');
		expect(closedKind({ reason: 'ANR', at: 'game' })).toBe('game-fault');
		expect(closedKind({ reason: 'ANR', at: 'engine' })).toBe('engine-fault');
		expect(closedKind({ reason: 'ANR' })).toBe('closed-unknown');
	});

	it('knows a page that started anew, and nothing of one that only went silent', () => {
		expect(kind({ kind: 'web', end: { how: 'restarted' } })).toBe('closed-unknown');
		expect(kind({ kind: 'web', end: { how: 'silent' } })).toBe('not-known');
	});

	it('says nothing about an emulator', () => {
		expect(kind({ device: { emulator: true } })).toBe('not-known');
		expect(closedKind({}, { device: { emulator: true } })).toBe('not-known');
	});
});

describe('the memory figures', () => {
	it("give Play's limit for the phone's total memory", () => {
		expect([3199, 3200, 4799, 4800, 14336, 18432].map(playMemoryLimitMb)).toEqual([
			null,
			2304,
			2304,
			2816,
			5120,
			null,
		]);
	});

	it('need enough readings between the two times', () => {
		expect(
			memoryGrowth(
				readings((second) => second),
				300,
				600,
			),
		).toBe(240);
		expect(
			memoryGrowth(
				readings(() => 1),
				540,
				600,
			),
		).toBeNull();
	});
});

const NOW = { game: '1.4', engine: '0.3.2' };

describe('the answer of a phone', () => {
	const phone = (...runs: DeviceRun[]) => answerOfPhone(runs, NOW);

	it('is sure of a close only after the second one', () => {
		expect(phone(closed())).toMatchObject({ kind: 'closed-low-memory', sure: false });
		expect(phone(closed()).text).toEndWith('once: run it again');
		expect(phone(closed(), closed())).toMatchObject({ kind: 'closed-low-memory', sure: true });
	});

	it('takes the worst run, and no notice of one that says nothing', () => {
		expect(phone(run(), closed(), closed()).kind).toBe('closed-low-memory');
		expect(phone(run(), run({ end: { how: 'silent' } }))).toMatchObject({
			kind: 'works',
			sure: true,
		});
		expect(phone(run(), run({ end: { how: 'error', code: 'E1303' } })).kind).toBe('engine-fault');
	});

	it('asks for a new run when only older versions worked', () => {
		const old = run({ engine: { version: '0.3.1' }, date: '2026-12-01T10:00:00.000Z' });
		expect(phone(old)).toEqual({
			kind: 'not-known',
			text: 'worked with version 1.4 on engine 0.3.1: run it again',
			sure: false,
		});
		expect(phone(old, run()).kind).toBe('works');
		expect(phone(closed({}, { game: { version: '1.3' } })).text).toBe('no run of this version');
	});

	it('knows the versions of the newest run', () => {
		const old = run({ game: { version: '1.3' }, date: '2026-12-01T10:00:00.000Z' });
		expect(newestVersions([run(), old])).toEqual(NOW);
		expect(newestVersions([old, run()])).toEqual(NOW);
	});
});

describe('the memory rule for Google Play', () => {
	const on = (model: string, memoryMb: number, changes: Changes = {}): Changes => ({
		...changes,
		device: { ...changes.device, model, memoryMb },
	});
	const closes = (
		model: string,
		memoryMb: number,
		changes: Changes = {},
		end: Partial<DeviceRun['end']> = {},
	) => [closed(end, on(model, memoryMb, changes)), closed(end, on(model, memoryMb, changes))];
	const opens = (model: string, memoryMb: number, changes: Changes = {}) =>
		run(on(model, memoryMb, changes));
	const SMALL = [...closes('A', 3600), ...closes('A2', 3500)];
	const LARGE = opens('B', 5500);
	const GROWS: Changes = { memory: readings((second) => 900 + second) };
	const rule = (...runs: DeviceRun[]) => memoryRules(runs, NOW)[0];
	const reason = (...runs: DeviceRun[]) => {
		expect(rule(...runs)?.belowMb).toBeNull();
		return rule(...runs)?.text;
	};

	it('shuts out the class of two models that closed below one that works', () => {
		const found = rule(...SMALL, LARGE);
		expect(found).toMatchObject({ path: 'webgpu', belowMb: 4800, notCovered: [] });
		expect(found?.text).toStartWith('Exclude phones with less than 4800 MB. From 3 phones');
		expect(found?.shutOut.map(({ name }) => name)).toEqual(['Maker A', 'Maker A2']);
	});

	it('asks for a run at Low when the phones closed at a higher level', () => {
		const medium = { level: 'medium' } as const;
		const runs = [...closes('A', 3600, medium), ...closes('A2', 3500, medium), LARGE];
		expect(reason(...runs)).toBe('start Maker A, Maker A2 at the Low level and run again');
		const playsAtLow = opens('A', 3600);
		expect(reason(...runs, playsAtLow)).toBe('start Maker A2 at the Low level and run again');
		expect(reason(...runs, playsAtLow, opens('A2', 3500))).toBe(
			'Maker A, Maker A2 stayed open at the Low level: let the game start there at Low',
		);
		expect(reason(...runs, ...closes('A2', 3500), opens('A', 3600))).toContain('A2 closed: try');
	});

	it('does not come from a close in the background, a test build, a page or an emulator', () => {
		const others: [Changes, Partial<DeviceRun['end']>][] = [
			[{}, { inFront: false }],
			[{ build: 'development' }, {}],
			[{ kind: 'web' }, {}],
			[{ device: { emulator: true } }, {}],
			[{ game: { version: '1.3' } }, {}],
			[{ engine: { version: '0.3.1' } }, {}],
			[{ device: { system: 'HarmonyOS' } }, {}],
		];
		for (const [changes, end] of others) {
			const runs = [...closes('A', 3600, changes, end), ...closes('A2', 3500, changes, end), LARGE];
			expect(memoryRules(runs, NOW)).toEqual([]);
		}
	});

	it('does not come from a close that is only perhaps for memory', () => {
		const perhaps = { reason: 'SIGNALED', signal: 9, tellsLowMemory: false };
		const runs = [...closes('A', 3600, {}, perhaps), ...closes('A2', 3500, {}, perhaps)];
		expect(memoryRules([...runs, LARGE], NOW)).toEqual([]);
	});

	it('waits while the memory of any phone still grows', () => {
		expect(reason(...SMALL, LARGE, opens('C', 7400, GROWS))).toStartWith('the memory still grows');
		const webgl2 = { ...GROWS, gpu: { path: 'webgl2' } } as const;
		expect(reason(...SMALL, LARGE, opens('C', 7400, webgl2))).toStartWith('the memory still grows');
	});

	it('needs a phone that works on the same GPU path', () => {
		const webgl2 = { gpu: { path: 'webgl2' } } as const;
		const runs = [...closes('A', 3600, webgl2), ...closes('A2', 3500, webgl2)];
		expect(reason(...runs, LARGE)).toStartWith('no phone with more memory works');
		expect(rule(...runs, LARGE, opens('B', 5500, webgl2))).toMatchObject({
			path: 'webgl2',
			belowMb: 4800,
		});
	});

	it('is stopped by a phone with as much memory that stayed open, at any speed, level or path', () => {
		const cause = 'memory is not the cause';
		const slow = { last: { fps: 20, slowShare: 0.6 } };
		expect(reason(...SMALL, LARGE, opens('D', 3500, slow))).toStartWith(cause);
		expect(reason(...SMALL, LARGE, opens('D', 3600, { level: 'high' }))).toStartWith(cause);
		const webgl2 = { gpu: { path: 'webgl2' } } as const;
		expect(reason(...SMALL, LARGE, opens('A', 3600, webgl2))).toStartWith(cause);
		expect(rule(...SMALL, LARGE, opens('A', 3600, { build: 'development' }))?.belowMb).toBe(4800);
	});

	it('needs two closes of each phone, and two models just under the limit', () => {
		const [first] = closes('A2', 3500);
		if (!first) throw new Error('no run');
		expect(reason(...closes('A', 3600), first, LARGE)).toBe('Maker A2 closed once: run it again');
		expect(reason(...closes('A', 3600), LARGE)).toStartWith('Maker A closed: try a second model');
		expect(reason(...closes('A', 3600), ...closes('Z', 1900), LARGE)).toStartWith(
			'Maker A closed: try a second model',
		);
	});

	it('needs a limit of Google between the phones that closed and those that work', () => {
		expect(reason(...SMALL)).toStartWith('no phone with more memory works');
		expect(reason(...SMALL, opens('E', 4700))).toContain('Google has no limit between');
		expect(reason(...SMALL, opens('E', 4700), LARGE)).toContain('Google has no limit between');
		const most = [...closes('A', 15000), ...closes('A2', 15500)];
		expect(reason(...most, opens('B', 17000))).toStartWith('phones with the most memory');
	});

	it('names the phones above the limit that it does not help', () => {
		const perhaps = { reason: 'SIGNALED', signal: 9, tellsLowMemory: false };
		const found = rule(...SMALL, ...closes('E', 5500, {}, perhaps), opens('F', 7400));
		expect(found?.belowMb).toBe(4800);
		expect(found?.notCovered).toEqual([
			{ name: 'Maker E', memoryMb: 5500, text: 'closed, perhaps for memory' },
		]);
	});

	it("says to make the game smaller first when it met Android's limit for one app", () => {
		const limit = { reason: 'MEMORY_LIMITER' };
		const runs = [...closes('A', 3600, {}, limit), ...closes('A2', 3500, {}, limit), LARGE];
		expect(rule(...runs)?.text).toStartWith('First make the game smaller');
		expect(rule(...SMALL, LARGE)?.text).not.toContain('smaller');
	});
});
