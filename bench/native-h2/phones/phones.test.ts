// The pass list must refuse a broken run on each line, the runner must act when the app asks, and
// the table must count no phone that failed. No test here reaches a phone or a service.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadPng } from '../creek-frame/web/page.mjs';
import { phonesOf, takePhone } from './phone.mjs';
import { brokenCopies, judgeRun, LIMITS, LINES, playMemoryLimitKb, RUNS } from './rules.mjs';
import { takeRun } from './runs.mjs';
import { appiumPhone } from './services.mjs';
import { coverage, rowState, tableOf } from './table.mjs';

/** A phone of the class table. */
interface Phone {
	readonly key: string;
}

const RESULTS = resolve(import.meta.dir, '../creek-frame/results');
const read = (name: string) => readFileSync(resolve(RESULTS, name), 'utf8');
const table = JSON.parse(readFileSync(resolve(import.meta.dir, 'classes.json'), 'utf8'));

const PHONE = {
	key: 'galaxy-s20',
	device: 'Samsung Galaxy S20',
	osVersion: '10.0',
	tier: 'webgpu',
	targetFps: 60,
	class: 'any',
	service: 'fake',
};
/** The log line of a message, as a device log holds it. */
const line = (tag: string, message: string) => `12-19 11:16:42.534 I/${tag}(14624): ${message}`;
const creek = (message: string) => line('Null3DCreek', message);
const GIB = 1024 * 1024;

/** The picture run of a Galaxy S20 that another check already accepted. */
const pictureRun = () => ({
	log: read('galaxys20-ci-log.txt'),
	invalidLog: read('galaxys20-ci-invalid-call-log.txt'),
	picture: loadPng(resolve(RESULTS, 'galaxys20-ci.png')),
	reference: loadPng(resolve(RESULTS, 'pixel9-ci.png')),
	limits: JSON.parse(read('limits-galaxy-s20-ci.json')),
});

const CHECKS = [
	'touch-drag',
	'pinch',
	'panel-drag',
	'multitouch-split',
	'finger',
	'rotation-landscape',
	'rotation-portrait',
	'held-touch-pause',
	'home-resume',
	'focus-loss',
];
const playLog = (checks = CHECKS, end = 'NULL3D_CREEK_INTERACTION_OK {}') =>
	[...checks.map((name) => `NULL3D_CREEK_PROBE_CHECK ${name}`), end]
		.map((message) => line('Null3DCreekProbe', message))
		.join('\n');

const soundLog = (change = (reading: Record<string, unknown>) => reading) =>
	Array.from({ length: 60 }, (_, i) =>
		line(
			'null3d',
			`NULL3D_SOUND ${JSON.stringify(
				change({
					second: i + 1,
					running: true,
					frames: 48_000,
					silentFrames: 0,
					underruns: 2,
					peak: 0.5,
				}),
			)}`,
		),
	).join('\n');

interface LongRun {
	start?: object;
	steady?: object;
	memory?: object;
	held?: (second: number) => number;
	more?: string;
	ended?: boolean;
}
/** The log of a good long run on a phone with 4 GB, with some facts changed. */
function longLog({ start, steady, memory, held, more = '', ended = true }: LongRun = {}) {
	const lines = [];
	for (let second = 0; second <= LIMITS.runSeconds; second += 10)
		lines.push(
			creek(
				`NULL3D_CREEK_MEMORY ${JSON.stringify({
					second,
					anonymousAndSwapKb: held ? held(second) : 600_000 + (second % 30) * 100,
					rssKb: 900_000,
					phoneTotalKb: 3_700_000,
				})}`,
			),
		);
	const rate = { secondsExact: 60, frames: 3590, refreshHz: 60 };
	lines.push(line('null3d', `NULL3D_CREEK_RUN_START ${JSON.stringify({ ...rate, ...start })}`));
	lines.push(more);
	if (ended) {
		const last = {
			...rate,
			slowMs: 50,
			slowFrames: 4,
			gpuLosses: 0,
			updateErrors: 0,
			mode: { preset: 'low' },
			visibility: { changes: 0, hiddenAtEnd: false },
			view: { canvasWidth: 720, canvasHeight: 1600 },
			...steady,
		};
		lines.push(line('null3d', `NULL3D_CREEK_STEADY ${JSON.stringify(last)}`));
		lines.push(
			creek(`NULL3D_CREEK_PROBE_MEMORY ${JSON.stringify({ elapsedMs: 601_000, ...memory })}`),
			creek('NULL3D_CREEK_STEADY_PROBE_OK'),
		);
	}
	return lines.join('\n');
}

const passes = (run: string, evidence: object, phone = PHONE) =>
	Object.fromEntries(
		Object.entries(judgeRun(run, evidence, phone)).map(([id, one]) => [
			id,
			(one as { passed: boolean }).passed,
		]),
	);

describe('a good run passes every line', () => {
	test('the recorded picture run of a Galaxy S20', () => {
		expect(passes('picture', pictureRun())).toEqual({ start: true, picture: true });
	});
	test('play, sound and the long run', () => {
		expect(passes('play', { log: playLog() })).toEqual({
			touch: true,
			rotation: true,
			pause: true,
		});
		expect(passes('sound', { log: soundLog() })).toEqual({ sound: true });
		expect(passes('long', { log: longLog() })).toEqual({
			'long-run': true,
			memory: true,
			'frame-rate': true,
		});
	});
});

describe('every line refuses a broken run', () => {
	const refused = (run: string, id: string, evidence: object, phone = PHONE) =>
		expect(passes(run, evidence, phone)[id]).toBe(false);

	test('an empty log passes nothing', () => {
		for (const run of RUNS)
			expect(Object.values(passes(run, { log: '' })).some(Boolean)).toBe(false);
	});
	test('start', () => {
		const good = pictureRun();
		refused('picture', 'start', { ...good, log: good.log.replace(/ms=\d+/g, 'ms=10001') });
		refused('picture', 'start', good, { ...PHONE, osVersion: '11.0' });
		refused('picture', 'start', {
			...good,
			log: `${good.log}\n12-19 11:16:43.000 E/AndroidRuntime(14624): FATAL EXCEPTION: main`,
		});
	});
	test('picture', () => {
		const good = pictureRun();
		for (const copy of Object.values(brokenCopies(good.picture)))
			refused('picture', 'picture', { ...good, picture: copy });
		refused('picture', 'picture', { ...good, picture: undefined });
		refused('picture', 'picture', { ...good, invalidLog: good.log });
		refused('picture', 'picture', good, { ...PHONE, tier: 'webgpu-compat' });
		const wide = { share: 1, mean: 255 };
		refused('picture', 'picture', {
			...good,
			limits: { whole: wide, tiles: good.limits.tiles.map(() => wide) },
		});
	});
	test('touch, rotation, and pause, each alone', () => {
		const without = (name: string) => ({ log: playLog(CHECKS.filter((one) => one !== name)) });
		expect(passes('play', without('finger'))).toEqual({
			touch: false,
			rotation: true,
			pause: true,
		});
		expect(passes('play', without('rotation-portrait')).rotation).toBe(false);
		expect(passes('play', without('home-resume')).pause).toBe(false);
		const death = `${playLog()}\n${line('libc', 'Fatal signal 11 (SIGSEGV)')}`;
		expect(Object.values(passes('play', { log: death })).some(Boolean)).toBe(false);
	});
	test('a probe that stops in the rotation keeps the touch line', () => {
		const log = playLog(
			CHECKS.slice(0, 5),
			'NULL3D_CREEK_INTERACTION_FAIL the view did not rotate',
		);
		expect(passes('play', { log })).toEqual({ touch: true, rotation: false, pause: false });
	});
	test('sound', () => {
		const at30 = (fault: object) => (reading: Record<string, unknown>) =>
			Number(reading.second) >= 30 ? { ...reading, ...fault } : reading;
		refused('sound', 'sound', { log: soundLog(at30({ underruns: 3 })) });
		refused('sound', 'sound', { log: soundLog(at30({ silentFrames: 48_000 })) });
		refused('sound', 'sound', { log: soundLog(at30({ running: false })) });
		refused('sound', 'sound', { log: soundLog().split('\n').slice(1).join('\n') });
	});
	test('long run', () => {
		refused('long', 'long-run', { log: longLog({ ended: false }) });
		refused('long', 'long-run', { log: longLog({ steady: { gpuLosses: 1 } }) });
		refused('long', 'long-run', { log: longLog({ steady: { updateErrors: 1 } }) });
		refused('long', 'long-run', { log: longLog({ memory: { elapsedMs: 599_000 } }) });
		refused('long', 'long-run', {
			log: longLog({ steady: { visibility: { changes: 1, hiddenAtEnd: false } } }),
		});
		refused('long', 'long-run', {
			log: longLog({
				more: line('null3d', 'null3D: the browser took the GPU away (x); the engine started'),
			}),
		});
	});
	test('memory', () => {
		const leak = (second: number) => 600_000 + second * 100;
		refused('long', 'memory', { log: longLog({ held: leak }) });
		refused('long', 'memory', { log: longLog({ held: () => 2.3 * GIB }) });
		refused('long', 'memory', { log: longLog({ held: () => -1 }) });
	});
	test('frame rate', () => {
		refused('long', 'frame-rate', { log: longLog({ start: { frames: 3200 } }) });
		refused('long', 'frame-rate', { log: longLog({ steady: { frames: 3200 } }) });
		refused('long', 'frame-rate', { log: longLog({ steady: { slowFrames: 1000 } }) });
		refused('long', 'frame-rate', { log: longLog({ steady: { mode: {} } }) });
		const half = { log: longLog({ start: { frames: 1800 }, steady: { frames: 1800 } }) };
		refused('long', 'frame-rate', half);
		expect(passes('long', half, { ...PHONE, targetFps: 30 })['frame-rate']).toBe(true);
	});
});

test("Play's memory limit follows the phone's total memory", () => {
	const limit = (mib: number) => (playMemoryLimitKb(mib * 1024) ?? 0) / GIB;
	expect([3000, 3200, 4799, 4800, 7000, 9216, 15_000, 18_432].map(limit)).toEqual([
		0, 2.25, 2.25, 2.75, 3.5, 4, 5, 0,
	]);
});

describe('the runs on a phone', () => {
	/** A phone whose log answers what the runner does. */
	function fakePhone(answers: Record<string, string[]>) {
		const did: string[] = [];
		const queue: string[] = [];
		const act = (name: string) => {
			did.push(name);
			const next = answers[name]?.shift();
			if (next) queue.push(next);
		};
		return {
			did,
			id: 'session',
			open: async (component: string) => act(`open ${component.split('.').at(-1)}`),
			readLog: async () => queue.shift() ?? '',
			pull: async () => Buffer.from('picture'),
			drag: async () => act('drag'),
			home: async () => act('home'),
			bringBack: async () => act('back'),
		};
	}
	/** A clock that moves only when the runner sleeps. */
	function clock() {
		let at = 0;
		return {
			now: () => at,
			sleep: async (ms: number) => {
				at += ms;
			},
		};
	}
	const probe = (text: string) => line('Null3DCreekProbe', text);

	test('play drags again until the app feels the finger, then leaves and comes back', async () => {
		const phone = fakePhone({
			'open CreekActivity': [
				`${creek('NULL3D_CREEK_FRAME_OK width=1080 height=2400')}\n${probe('NULL3D_CREEK_PROBE_STAGE finger-ready')}`,
			],
			drag: [
				'',
				`${probe('NULL3D_CREEK_PROBE_CHECK finger')}\n${probe('NULL3D_CREEK_PROBE_STAGE home-ready')}`,
			],
			home: [probe('NULL3D_CREEK_PROBE_STAGE home-paused')],
			back: [probe('NULL3D_CREEK_INTERACTION_OK {}')],
		});
		const { log } = await takeRun('play', phone, clock());
		expect(phone.did).toEqual(['open CreekActivity', 'drag', 'drag', 'home', 'back']);
		expect(log).toContain('NULL3D_CREEK_INTERACTION_OK');
	});
	test('a silent app ends the wait, and the row fails', async () => {
		const phone = fakePhone({});
		const closed: boolean[] = [];
		const service = {
			name: 'fake',
			redact: (text: string) => text,
			upload: async () => 'app',
			open: async () => phone,
			close: async (_session: object, _phone: object, passed: boolean) => {
				closed.push(passed);
				return '';
			},
		};
		const app = { record: { commit: 'c', sha256: 's' } };
		const take = (row: object) =>
			takePhone({
				service,
				phone: PHONE,
				apps: { picture: app, creek: app, sound: app },
				runs: ['sound'],
				row,
				evidenceOf: (_run: string, given: object) => given,
				log: () => {},
				clock: clock(),
			});
		const first = await take({});
		expect(first.runs.sound.lines.sound.passed).toBe(false);
		expect(closed).toEqual([false]);
		const second = await take(first);
		expect(second.runs.sound.earlier).toHaveLength(1);
	});
	test('a drag goes through the input system of the phone', async () => {
		const calls: unknown[] = [];
		const client = { execute: async (...call: unknown[]) => calls.push(call) };
		await appiumPhone(client, 'id').drag([1, 2], [3, 4]);
		expect(calls[0]).toEqual([
			'id',
			'mobile: dragGesture',
			[{ startX: 1, startY: 2, endX: 3, endY: 4, speed: 600 }],
		]);
	});
});

describe('the table', () => {
	const goodRow = (commit = 'c') => ({
		look: { passed: true, by: 'an agent', text: 'the same' },
		runs: Object.fromEntries(
			RUNS.map((run) => [
				run,
				{
					commit,
					minutes: 1,
					lines: Object.fromEntries(
						LINES.filter((one) => one.run === run).map(({ id }) => [
							id,
							{ passed: true, text: '' },
						]),
					),
				},
			]),
		),
	});
	const every = (change: (key: string) => object | undefined) =>
		Object.fromEntries(phonesOf(table).map((phone: Phone) => [phone.key, change(phone.key)]));

	test('a row passes only with every line, one commit and a look', () => {
		expect(rowState(goodRow())).toBe('pass');
		expect(rowState(undefined)).toBe('not run');
		expect(rowState({ ...goodRow(), look: undefined })).toBe('look open');
		const failed = goodRow();
		(failed.runs.sound as { lines: Record<string, object> }).lines.sound = {
			passed: false,
			text: '',
		};
		expect(rowState(failed)).toBe('fail');
		const partly = goodRow();
		delete (partly.runs as Record<string, unknown>).long;
		expect(rowState(partly)).toBe('not complete');
		const mixed = goodRow();
		(mixed.runs.long as { commit: string }).commit = 'd';
		expect(rowState(mixed)).toBe('apps of two commits');
	});
	test('only phones that pass count for the share', () => {
		const all = coverage(
			table,
			every(() => goodRow()),
		);
		expect(all.brands).toBeGreaterThan(90);
		expect(all.versions).toBeGreaterThan(90);
		expect(coverage(table, {})).toEqual({ brands: 0, versions: 0, jointAtLeast: 0 });
		const withoutSamsung = coverage(
			table,
			every((key) => (key.startsWith('galaxy') ? undefined : goodRow())),
		);
		expect(withoutSamsung.brands).toBeLessThan(90);
	});
	test('every phone has a class, a service and a source for its GPU', () => {
		const phones = phonesOf(table);
		expect(new Set(phones.map((phone: Phone) => phone.key)).size).toBe(phones.length);
		for (const phone of phones) {
			expect(phone.gpuSource ?? '').toMatch(/^https:\/\//);
			expect(Object.keys(table.services)).toContain(phone.service);
			expect(Object.keys(table.brands.shares)).toContain(phone.brand);
			expect([30, 60]).toContain(phone.targetFps);
			expect(['webgpu', 'webgpu-compat']).toContain(phone.tier);
		}
	});
	test('the table names each phone once', () => {
		const text = tableOf(table, {});
		for (const phone of phonesOf(table)) expect(text).toContain(phone.device);
	});
});
