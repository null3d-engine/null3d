import { describe, expect, it } from 'bun:test';
import { EngineError } from '../../../engine/src/errors/engine-error.ts';
import {
	type AnswerKind,
	answerOfDevice,
	answerOfRun,
	memoryGrowth,
	memoryRules,
	newestVersions,
	playMemoryLimitMb,
} from './device-rules.js';
import {
	codeOfError,
	type DeviceRun,
	exitReason,
	NOT_TOLD,
	problemsOfRun,
	runForFile,
} from './device-run.js';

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
	inFront: NOT_TOLD,
	tellsLowMemory: NOT_TOLD,
	code: NOT_TOLD,
	at: NOT_TOLD,
};

/** Memory readings every 10 seconds, with the amount that `at` gives for each second. */
const readings = (at: (second: number) => number, seconds = 600) =>
	Array.from({ length: seconds / 10 + 1 }, (_, i) => [i * 10, at(i * 10)] as const);

/** An app that worked for ten minutes on a phone with 5,500 MB. */
const GOOD: DeviceRun = {
	format: 1,
	date: '2026-12-20T18:00:00.000Z',
	game: { version: '1.4' },
	engine: { version: '0.3.2', commit: '1fa8bdc3a04db420f0225464cd7e3201fba1d062' },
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
	gpu: { path: 'webgpu', why: 'best' },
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
				const [problem, ...others] = problemsOfRun(copy);
				expect([problem?.split(':')[0], others]).toEqual([`${path} is missing`, []]);
				const part = !at && typeof held === 'object' && !Array.isArray(held);
				return part && !['first', 'last'].includes(name) ? without(held, name) : [];
			});
		without(GOOD, '');
	});

	it('is refused with a field that the format does not know', () => {
		const account = { ...GOOD, device: { ...GOOD.device, serial: 'R5CT' } };
		expect(problemsOfRun(account)).toEqual(['device.serial is no field of a run']);
	});

	it('takes the names that phones, chips and browsers have', () => {
		const device = (changes: Partial<DeviceRun['device']>) =>
			problemsOfRun(run({ device: changes }));
		const models = ['SM-S931B', 'SM-G991B/DS', 'Pixel 9 Pro XL', 'moto g(60)', 'Nokia 3.4'];
		const codes = ['CPH2363', 'M2012K11AG', '23078PND5G', '22101316UCP', 'ASUSAI2501A'];
		for (const model of [...models, 'Nokia 5.1 Plus', 'Nokia 8.3 5G', ...codes])
			expect([model, device({ model })]).toEqual([model, []]);
		for (const gpu of [
			'Mali-G68 MC4',
			'Adreno (TM) 830',
			'Apple GPU',
			'PowerVR B-Series BXM-8-256',
			'IMG BXM-8-256',
			'Samsung Xclipse 940',
			'adreno-7xx',
		])
			expect([gpu, device({ gpu })]).toEqual([gpu, []]);
		for (const browser of ['Chrome 152.0.7977.54', 'Samsung Internet 30.0', 'Safari 26.6'])
			expect([browser, device({ browser })]).toEqual([browser, []]);
		for (const maker of ['samsung', 'HMD Global', 'HUAWEI'])
			expect([maker, device({ maker })]).toEqual([maker, []]);
	});

	it('takes the forms that versions have, and no network address', () => {
		const problems = (version: string) => problemsOfRun(run({ game: { version } }));
		const plain = ['7', '1.4', '0.3.2', '1.0.0-rc1', '1.0.0-rc.1', '1.0.0-beta.1.2'];
		const built = ['0.0.0-20261220', '1.4.2+5', '1.4.2-pr-879', '1.4.2-rc.1+1fa8bdc'];
		for (const version of [...plain, ...built])
			expect([version, problems(version)]).toEqual([version, []]);
		for (const version of ['192.168.1.7', '10.0.0.1-5', '1.4.2-R5CT20ABCDE', '1.4 of Jane', '1.4+'])
			expect(problems(version)[0]).toStartWith('game.version must be a version such as');
	});

	it('keeps no address, account or folder, and no usual form of a serial number', () => {
		const single = ['R5CT20ABCDE', '351234567890123', '1A2B3C4D5E6F7G', 'a1b2c3d4'];
		const private_ = [
			...single,
			'jane@example.com',
			// A folder of a home, which no file of this repository may hold as one text.
			['', 'Users', 'jane', 'game', 'a.ts'].join('/'),
			'192.168.1.7',
			'192.168.1.7:8443',
		];
		const held = (found: unknown) => JSON.stringify(found);
		for (const value of private_) {
			const everywhere = (one: unknown): unknown =>
				typeof one === 'object' && one !== null && !Array.isArray(one)
					? Object.fromEntries([
							...Object.entries(one).map(([name, inner]) => [name, everywhere(inner)]),
							['note', value],
						])
					: value;
			expect(held(runForFile(everywhere(GOOD)))).not.toContain(value);
			const named = run({ device: { model: value, maker: value, gpu: value, browser: value } });
			expect(problemsOfRun(named).length).toBeGreaterThan(0);
			expect(problemsOfRun(runForFile(named))).toEqual([]);
			expect(held(runForFile(named))).not.toContain(value);
		}
	});

	it('changes nothing in a run that fits, and names what the rules need', () => {
		expect(runForFile(GOOD)).toEqual(GOOD);
		expect(problemsOfRun(runForFile({ ...GOOD, seconds: undefined }))).toEqual([
			'seconds is missing: it must be a number of 0 or more',
		]);
		expect(problemsOfRun(runForFile(null)).length).toBeGreaterThan(5);
	});

	it('keeps the code alone of an engine error', () => {
		const error = new EngineError('E1305', "the page's GPU rejected a command");
		expect(error.message).toContain('https://');
		const code = codeOfError(String(error));
		expect(code).toBe('E1305');
		const failed = run({ end: { how: 'error', code, at: 'engine' } });
		expect(problemsOfRun(failed)).toEqual([]);
		expect(answerOfRun(failed)).toMatchObject({ kind: 'engine-fault' });
		expect(codeOfError('TypeError: x is undefined')).toBe(NOT_TOLD);
	});

	it("knows Android's memory limit for one app under each name that Android gave it", () => {
		expect(exitReason('OTHER', 'MemoryLimiter:AnonSwap')).toBe('MEMORY_LIMITER');
		expect(exitReason('MEMORY_LIMITER')).toBe('MEMORY_LIMITER');
		expect(exitReason('OTHER', 'remove task')).toBe('OTHER');
		expect(exitReason('LOW_MEMORY', null)).toBe('LOW_MEMORY');
		expect(exitReason('A_NEW_REASON')).toBe('OTHER');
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
			[{ reason: 'OTHER' }, 'closed-unknown'],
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
			for (const reason of ['LOW_MEMORY', 'MEMORY_LIMITER', 'SIGNALED'] as const)
				expect(closedKind({ reason, inFront })).toBe('not-known');
	});

	it('tells a fault of the game from one of the engine', () => {
		const error = (end: Partial<DeviceRun['end']>) => kind({ end: { how: 'error', ...end } });
		expect(error({ at: 'game' })).toBe('game-fault');
		expect(error({ at: 'game', code: 'E1402' })).toBe('game-fault');
		expect(error({ at: 'engine', code: 'E1303' })).toBe('engine-fault');
		expect(error({ code: 'E1303' })).toBe('engine-fault');
		expect(error({ at: 'engine' })).toBe('engine-fault');
		expect(error({})).toBe('closed-unknown');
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

describe('the answer of a device', () => {
	const device = (...runs: DeviceRun[]) => answerOfDevice(runs, NOW);

	it('is sure of a close only after the second one with the same reason', () => {
		const unknown = closed({ reason: 'OTHER' });
		expect(device(closed())).toMatchObject({ kind: 'closed-low-memory', sure: false });
		expect(device(closed()).text).toEndWith('once: run it again');
		expect(device(closed(), unknown)).toMatchObject({ kind: 'closed-low-memory', sure: false });
		expect(device(closed(), closed())).toMatchObject({ kind: 'closed-low-memory', sure: true });
		expect(device(closed(), unknown, unknown)).toMatchObject({
			kind: 'closed-unknown',
			sure: true,
		});
	});

	it('works only when each run that tells something worked', () => {
		const silent = run({ end: { how: 'silent' } });
		expect(device(run(), run(), silent)).toMatchObject({ kind: 'works', sure: true });
		const slow = run({ last: { fps: 9, slowShare: 1 } });
		const broken = run({ end: { how: 'error', code: 'E1303' } });
		for (const other of [slow, broken, closed(), run({ memory: readings((second) => second) })])
			expect(device(run(), other, silent)).toMatchObject({ kind: 'unstable', sure: true });
		expect(device(run(), slow, run()).text).toStartWith('unstable: it worked in 2 of 3 runs');
		expect(device(slow, slow).kind).toBe('slow');
		expect(device(slow, broken).kind).toBe('engine-fault');
	});

	it('asks for a new run when only older versions worked', () => {
		const old = run({ engine: { version: '0.3.1' }, date: '2026-12-01T10:00:00.000Z' });
		expect(device(old)).toEqual({
			kind: 'not-known',
			text: 'worked with version 1.4 on engine 0.3.1: run it again',
			sure: false,
		});
		expect(device(old, run()).kind).toBe('works');
		expect(device(closed({}, { game: { version: '1.3' } })).text).toBe('no run of this version');
		expect(device()).toMatchObject({ kind: 'not-known', sure: false });
	});

	it('knows the versions of the newest run', () => {
		const old = run({ game: { version: '1.3' }, date: '2026-12-01T10:00:00.000Z' });
		expect(newestVersions([run(), old])).toEqual(NOW);
		expect(newestVersions([old, run()])).toEqual(NOW);
		expect(newestVersions([])).toBeNull();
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
	): [DeviceRun, DeviceRun] => [
		closed(end, on(model, memoryMb, changes)),
		closed(end, on(model, memoryMb, changes)),
	];
	const opens = (model: string, memoryMb: number, changes: Changes = {}) =>
		run(on(model, memoryMb, changes));
	const SMALL = [...closes('A', 3600), ...closes('A2', 3500)];
	const LARGE = opens('B', 5500);
	const GROWS: Changes = { memory: readings((second) => 900 + second) };
	const SLOW: Changes = { last: { fps: 12, slowShare: 1 } };
	const WEBGL2 = { gpu: { path: 'webgl2' } } as const;
	const PERHAPS = { reason: 'SIGNALED', signal: 9, tellsLowMemory: false } as const;
	const rule = (...runs: DeviceRun[]) => memoryRules(runs, NOW)[0];
	const reason = (...runs: DeviceRun[]) => {
		expect(rule(...runs)?.belowMb).toBeNull();
		return rule(...runs)?.text;
	};

	it('shuts out the class of two models that closed below one that works', () => {
		const found = rule(...SMALL, LARGE);
		expect(found).toMatchObject({ path: 'webgpu', belowMb: 4800, notCovered: [] });
		expect(found?.text).toStartWith('Exclude phones with less than 4800 MB. From 3 phones');
		// A phone with exactly the memory of a limit would pass that limit, so the next one counts.
		const edge = rule(...closes('A', 4800), ...closes('A2', 5000), opens('B', 7400));
		expect(edge?.belowMb).toBe(6800);
		const names = ['Maker A (3.5 GB)', 'Maker A2 (3.4 GB)'];
		expect(found?.failed.map(({ name }) => name)).toEqual(names);
		expect(found?.shutOut.map(({ name }) => name)).toEqual(names);
	});

	it('asks for a run at Low when the phones closed at a higher level', () => {
		const medium = { level: 'medium' } as const;
		const runs = [...closes('A', 3600, medium), ...closes('A2', 3500, medium), LARGE];
		expect(reason(...runs)).toStartWith('start Maker A (3.5 GB), Maker A2 (3.4 GB) at the Low');
		const playsAtLow = opens('A', 3600);
		expect(reason(...runs, playsAtLow)).toStartWith('start Maker A2 (3.4 GB) at the Low level');
		expect(reason(...runs, playsAtLow, opens('A2', 3500))).toEndWith(
			'stayed open at the Low level: let the game start there at Low',
		);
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
			[{}, PERHAPS],
		];
		for (const [changes, end] of others) {
			const runs = [...closes('A', 3600, changes, end), ...closes('A2', 3500, changes, end), LARGE];
			expect(memoryRules(runs, NOW)).toEqual([]);
		}
	});

	it('waits while the memory of any phone still grows', () => {
		const grows = 'the memory still grows on Maker C (7.2 GB)';
		expect(reason(...SMALL, LARGE, opens('C', 7400, GROWS))).toStartWith(grows);
		expect(reason(...SMALL, LARGE, opens('C', 7400, { ...GROWS, ...WEBGL2 }))).toStartWith(grows);
	});

	it('needs a phone with more memory on the same GPU path, which works in each run', () => {
		const runs = [...closes('A', 3600, WEBGL2), ...closes('A2', 3500, WEBGL2)];
		const none = 'no phone with more memory works in each of its runs yet';
		expect(reason(...runs, LARGE)).toStartWith(none);
		const found = rule(...runs, LARGE, opens('B', 5500, WEBGL2));
		expect(found).toMatchObject({ path: 'webgl2', belowMb: 4800 });
		expect(reason(...SMALL)).toStartWith(none);
		expect(reason(...SMALL, LARGE, opens('B', 5500, SLOW))).toStartWith(none);
		expect(reason(...SMALL, LARGE, ...closes('B', 5500, {}, PERHAPS))).toStartWith(none);
		const atMedium = opens('B', 5500, { level: 'medium', ...SLOW });
		expect(rule(...SMALL, LARGE, atMedium)?.belowMb).toBe(4800);
	});

	it('is stopped by a phone with as much memory that stayed open, at any speed, level or path', () => {
		const cause = 'no memory limit separates the phones';
		expect(reason(...SMALL, LARGE, opens('D', 3500, SLOW))).toStartWith(cause);
		expect(reason(...SMALL, LARGE, opens('D', 3600, { level: 'high' }))).toStartWith(cause);
		expect(reason(...SMALL, LARGE, opens('A', 3600, WEBGL2))).toStartWith(cause);
		expect(reason(...SMALL, LARGE, opens(NOT_TOLD, 3500))).toStartWith(cause);
		expect(rule(...SMALL, LARGE, opens('D', 3500))?.failed).toHaveLength(2);
		expect(rule(...SMALL, LARGE, opens('A', 3600, { build: 'development' }))?.belowMb).toBe(4800);
	});

	it('is stopped by a phone below the limit that stayed open, at any speed, level or path', () => {
		const between = 'Maker D (3.9 GB) stayed open, and Google has no limit between';
		for (const changes of [{}, WEBGL2, SLOW, { level: 'high' }] as Changes[])
			expect(reason(...SMALL, LARGE, opens('D', 4000, changes))).toStartWith(between);
	});

	it('is stopped by a full run that tells too little for an answer', () => {
		const quiet: Changes[] = [
			{ memory: NOT_TOLD },
			{ leftFront: 1 },
			{ first: NOT_TOLD, last: NOT_TOLD },
			{ end: { how: 'exit', reason: 'USER_REQUESTED', inFront: true } },
		];
		for (const changes of quiet) {
			expect(kind(changes)).toBe('not-known');
			expect(reason(...SMALL, LARGE, opens('D', 3400, changes))).toStartWith(
				'no memory limit separates the phones',
			);
			expect(reason(...SMALL, LARGE, opens('D', 4000, changes))).toStartWith('Maker D (3.9 GB)');
			expect(reason(...SMALL, LARGE, opens('A', 3600, changes))).toStartWith(
				'Maker A (3.5 GB) closed in some runs only',
			);
		}
		const tellsNothing: Changes[] = [
			{ memory: NOT_TOLD, seconds: 599 },
			{ end: { how: 'silent' } },
			{ end: { how: 'exit', reason: 'LOW_MEMORY', inFront: false } },
		];
		for (const changes of tellsNothing)
			expect(rule(...SMALL, LARGE, opens('D', 3400, changes))?.belowMb).toBe(4800);
	});

	it('reads nothing of an emulator', () => {
		const emulator = { device: { emulator: true } };
		const found = rule(...SMALL, LARGE, opens('D', 3400, emulator), ...closes('E', 3400, emulator));
		expect(found?.belowMb).toBe(4800);
		expect(found?.shutOut).toHaveLength(2);
	});

	it('takes one phone as one model, however it writes its maker and its model', () => {
		const other = closes('a', 3600, { device: { maker: 'MAKER' } });
		const untold = closes('A', 3600, { device: { maker: NOT_TOLD } });
		expect(reason(...closes('A', 3600), ...other, ...untold, LARGE)).toStartWith(
			'Maker A (3.5 GB) closed: try a second model',
		);
	});

	it('says so when a phone closed in some runs only', () => {
		expect(reason(...SMALL, LARGE, opens('A', 3600))).toStartWith(
			'Maker A (3.5 GB) closed in some runs only',
		);
	});

	it('needs two closes of each phone for the same reason, and two models under the limit', () => {
		const [first] = closes('A2', 3500);
		const [other] = closes('A2', 3500, {}, { reason: 'OTHER' });
		const once = 'Maker A2 (3.4 GB) closed for memory once: run it again';
		expect(reason(...closes('A', 3600), first, LARGE)).toBe(once);
		expect(reason(...closes('A', 3600), first, other, LARGE)).toBe(once);
		const second = 'Maker A (3.5 GB) closed: try a second model';
		expect(reason(...closes('A', 3600), LARGE)).toStartWith(second);
		expect(reason(...closes('A', 3600), ...closes('Z', 1900), LARGE)).toStartWith(second);
	});

	it('takes two memory sizes of one model as two phones', () => {
		const [small] = closes('A', 3600);
		const [large] = closes('A', 5400);
		const works = opens('B', 7400);
		expect(reason(small, large, ...closes('E', 5300), works)).toStartWith(
			'Maker A (3.5 GB), Maker A (5.3 GB) closed for memory once',
		);
		expect(rule(...SMALL, opens('A', 7400))?.belowMb).toBe(4800);
	});

	it('counts no phone that does not tell its model', () => {
		const runs = [...closes(NOT_TOLD, 3600), ...closes('A2', 3500), LARGE];
		expect(reason(...runs)).toStartWith('a phone that closed does not tell its model');
	});

	it('has nothing to say above the largest limit', () => {
		const most = [...closes('A', 15000), ...closes('A2', 15500)];
		expect(reason(...most, opens('B', 17000))).toStartWith('phones with the most memory');
	});

	it('names the phones above the limit that it does not help', () => {
		const found = rule(...SMALL, ...closes('E', 5500, {}, PERHAPS), opens('F', 7400));
		expect(found?.belowMb).toBe(4800);
		expect(found?.notCovered).toEqual([
			{ name: 'Maker E (5.4 GB)', memoryMb: 5500, text: 'closed, perhaps for memory' },
		]);
	});

	it("says to make the game smaller first when it met Android's limit for one app", () => {
		const limit = { reason: 'MEMORY_LIMITER' } as const;
		const runs = [...closes('A', 3600, {}, limit), ...closes('A2', 3500, {}, limit), LARGE];
		expect(rule(...runs)?.text).toStartWith('First make the game smaller');
		expect(rule(...SMALL, LARGE)?.text).not.toContain('smaller');
	});
});
