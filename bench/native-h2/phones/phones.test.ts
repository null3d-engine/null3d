// The pass list must refuse a broken run on each line, the runner must act when the app asks, and
// the table must count no phone that failed. No test here reaches a phone or a service.

import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { EngineError } from '../../../packages/engine/src/errors/engine-error.ts';
import { errorText } from '../../../packages/engine/src/host/error-text.ts';
import { scaledBudget } from '../../../tests/lib/run-budget.ts';
import { loadPng } from '../creek-frame/web/page.mjs';
import { deathIn } from '../runner/lib/app-log.mjs';
import { appiumPhone } from '../runner/lib/phone-service.mjs';
import { lockPhone, phonesOf, picturesIn, takePhone } from './phone.mjs';
import {
	brokenCopies,
	engineGpuFallback,
	HELD_FILES,
	judgeRun,
	kindOf,
	LIMITS,
	LINES,
	noPicture,
	playMemoryLimitKb,
	RULE_FILES,
	RUNS,
	reachesEnd,
	rulesHash,
	sceneReference,
	wrongPhone,
} from './rules.mjs';
import { takeRun } from './runs.mjs';
import {
	coverage,
	picturesOf,
	rowState,
	tableOf,
	tooOld,
	withLook,
	withSetAside,
} from './table.mjs';

/** A phone of the class table. */
interface Phone {
	readonly device: string;
	readonly later?: boolean;
	readonly standsInFor?: string;
	readonly noBrowser?: string;
	readonly ageException?: string;
	readonly key: string;
	/** The class of the phone, which the table puts beside the phone's own facts. */
	readonly class: string;
	readonly service: string;
	readonly listed: string;
	readonly brand: string;
	readonly firstSold: string;
	readonly firstSoldSource: string;
}

const RESULTS = resolve(import.meta.dir, '../creek-frame/results');
const read = (name: string) => readFileSync(resolve(RESULTS, name), 'utf8');
const table = JSON.parse(readFileSync(resolve(import.meta.dir, 'classes.json'), 'utf8'));

/** The same table as if the service gave every phone of it. */
const allGiven = structuredClone(table);
for (const { phones } of allGiven.classes)
	for (const phone of phones) if (phone.listed === 'not-now') phone.listed = 'api';

/** The time that a test of whole game pictures may take, in milliseconds. */
const WHOLE_PICTURES_MS = scaledBudget(60_000);

const PHONE = {
	key: 'galaxy-s20',
	device: 'Samsung Galaxy S20',
	osVersion: '10.0',
	brand: 'Samsung',
	gpu: 'Mali-G77',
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

interface Picture {
	width: number;
	height: number;
	rgb: Uint8Array;
}
interface SceneRun {
	log: string;
	holds: { log: string; picture?: Picture }[];
	reference: Picture;
	limits: { whole: object; tiles: object[] };
}

/** The evidence of three holds: one picture twice, and then a picture of a later time. */
function threeHolds(log: string, picture: Picture, later = turned(picture)) {
	const [first, again, third] = LIMITS.scene.holds;
	const at = (time?: number) =>
		log.replaceAll('"hold":1,', `"hold":${time},`).replaceAll('"time":1,', `"time":${time},`);
	return [
		{ log: at(first), picture },
		{ log: at(again), picture },
		{ log: at(third), picture: later },
	];
}

/** A picture whose rows start some pixels further on, as after a move of the camera. */
const turned = ({ rgb, ...size }: Picture): Picture => ({
	...size,
	rgb: Buffer.concat([rgb.subarray(30), rgb.subarray(0, 30)]),
});

/** The game picture of a Galaxy S25 that its own browser's picture already confirmed. */
const sceneRun = (picture = 'galaxys25-native-creek.png'): SceneRun => {
	const log = read('galaxys25-native-creek-log.txt');
	return {
		log,
		holds: threeHolds(log, loadPng(resolve(RESULTS, picture))),
		reference: loadPng(resolve(RESULTS, 'pixel9-native-creek.png')),
		limits: JSON.parse(read('limits-release-creek.json')),
	};
};

/** The top left part of a game picture's evidence, of some tiles, which is judged much faster. */
function partOf(run: SceneRun, across = 4, down = 3, side = 32) {
	const cut = ({ width, rgb }: Picture) => ({
		width: across * side,
		height: down * side,
		rgb: Buffer.concat(
			Array.from({ length: down * side }, (_, y) =>
				rgb.subarray(y * width * 3, (y * width + across * side) * 3),
			),
		),
	});
	const rowTiles = Math.ceil(run.reference.width / side);
	return {
		...run,
		holds: run.holds.map(({ log, picture }) => ({ log, picture: picture && cut(picture) })),
		reference: cut(run.reference),
		limits: {
			...run.limits,
			tiles: Array.from({ length: down }, (_, y) =>
				run.limits.tiles.slice(y * rowTiles, y * rowTiles + across),
			).flat(),
		},
	};
}

/** A small picture with a pattern, of which `moved` pixels have another color. */
function screen(moved = 0) {
	const [width, height] = [40, 50];
	const rgb = Buffer.from(Array.from({ length: width * height * 3 }, (_, i) => (i * 7) % 200));
	for (let i = 0; i < moved * 3; i++) rgb[i] = (rgb[i] ?? 0) + 50;
	return { width, height, rgb };
}
const SCREENS = [screen(), screen(200)];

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

const SOUND_END = creek('NULL3D_SOUND_END');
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
	const rate = { secondsExact: 60, frames: 3590, refreshHz: 60, slowMs: 50, slowFrames: 4 };
	lines.push(line('null3d', `NULL3D_CREEK_RUN_START ${JSON.stringify({ ...rate, ...start })}`));
	lines.push(more);
	if (ended) {
		const last = {
			...rate,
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
		for (const run of ['long', 'long-again'])
			expect(passes(run, { log: longLog(), screens: SCREENS })).toEqual({
				'long-run': true,
				memory: true,
				'frame-rate': true,
			});
	});
	test(
		'the recorded game picture of a Galaxy S25',
		() => {
			expect(passes('scene', sceneRun())).toEqual({ scene: true });
		},
		WHOLE_PICTURES_MS,
	);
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
	test(
		'game picture',
		() => {
			const good = sceneRun();
			refused('scene', 'scene', sceneRun('s24-native-creek.png'));
			const part = partOf(good);
			const picture = part.holds[0]?.picture as Picture;
			const holding = (first: Picture) => ({ ...part, holds: threeHolds(good.log, first) });
			expect(passes('scene', part)).toEqual({ scene: true });
			for (const copy of Object.values(brokenCopies(picture)))
				refused('scene', 'scene', holding(copy as Picture));
			refused('scene', 'scene', { ...part, holds: [] });
			refused('scene', 'scene', part, { ...PHONE, tier: 'webgpu-compat' });
		},
		WHOLE_PICTURES_MS,
	);
	test('game picture: one time gives one picture, and another time another one', () => {
		const good = sceneRun();
		const part = partOf(good);
		const [first, again, third] = part.holds;
		const picture = first?.picture as Picture;
		const late = third?.log ?? '';
		const holding = (...holds: object[]) => ({ ...part, holds });
		// The game stands still: a later time gives the first picture again.
		refused('scene', 'scene', holding(...threeHolds(good.log, picture, picture)));
		// One pixel of the second picture differs.
		const other = {
			...picture,
			rgb: Uint8Array.from(picture.rgb, (v, i) => (i === 9 ? v ^ 1 : v)),
		};
		refused('scene', 'scene', holding({ ...first }, { ...again, picture: other }, { ...third }));
		// The app held another time than the runner asked for, or gave fewer pictures.
		refused('scene', 'scene', holding({ ...first }, { log: late, picture }, { ...third }));
		refused('scene', 'scene', holding({ ...first }, { ...again }, { ...third, log: good.log }));
		refused('scene', 'scene', holding({ ...first }, { ...again }));
		refused('scene', 'scene', {
			...part,
			log: `${good.log}\n${creek('NULL3D_CREEK_SKETCH_ERROR TypeError')}`,
		});
	});
	test(
		"game picture: the phone's own Chrome is the reference, where it has WebGPU",
		() => {
			const phone = { ...PHONE, device: 'Samsung Galaxy S25', osVersion: '17.0' };
			const record = JSON.parse(read('reference-chrome-galaxys25-creek.png.json'));
			const drawn = resolve(RESULTS, 'reference-chrome-galaxys25-creek.png');
			const browser = { ...record, picture: loadPng(drawn) };
			const good = sceneRun();
			const line = judgeRun('scene', { ...good, browser }, phone).scene;
			expect(line.passed).toBe(true);
			expect(line.figures.against).toContain('own Chrome');
			// The other phone's wide limits accept its own picture, and one GPU's limits do not.
			const other = threeHolds(good.log, loadPng(resolve(RESULTS, 'pixel9-native-creek.png')));
			expect(passes('scene', { ...good, holds: other })).toEqual({ scene: true });
			refused('scene', 'scene', { ...good, holds: other, browser }, phone);
			const asked = (change?: object) =>
				sceneReference({ ...good, browser: change && { ...browser, ...change } }, phone);
			expect(asked().problem).toBeDefined();
			for (const change of [
				{ device: 'Google Pixel 9' },
				{ osVersion: '15.0' },
				{ picture: undefined },
				{ held: { ...record.held, time: 3 } },
				{ held: { ...record.held, tier: 'webgpu-compat' } },
			])
				expect(asked(change).problem).toBeDefined();
			// A browser without the app's GPU path leaves the other phone's picture, and the text says so.
			const without = asked({ webgpu: false, offered: 'only the compatibility mode' });
			expect(without.limits).toBe(good.limits);
			expect(without.text).toContain('only the compatibility mode');
			const old = sceneReference(good, { ...phone, osVersion: '11.0' });
			expect(old.reference).toBe(good.reference);
			expect(old.text).toContain('Android 11');
		},
		WHOLE_PICTURES_MS,
	);
	test(
		'game picture: a phone whose service offers no Chrome uses the Pixel 9 reference',
		() => {
			const pixel = phonesOf(table).find((phone: Phone) => phone.key === 'pixel-9') as Phone;
			expect(pixel.noBrowser).toBeUndefined();
			const without = { ...pixel, noBrowser: 'the service offers no Chrome on this phone' };
			const good = sceneRun();
			const declared = sceneReference(good, without);
			expect(declared.reference).toBe(good.reference);
			expect(declared.limits).toBe(good.limits);
			expect(declared.text).toContain(without.noBrowser);
			expect(judgeRun('scene', good, without).scene.passed).toBe(true);
			// A phone with no declared reason still needs its own Chrome picture.
			expect(sceneReference(good, pixel).problem).toBe(
				"nobody asked this phone's Chrome for its picture",
			);
			expect(judgeRun('scene', good, pixel).scene.passed).toBe(false);
		},
		WHOLE_PICTURES_MS,
	);
	test(
		'black, one color and noise are no game picture, and each kept picture is one',
		() => {
			const size = { width: 320, height: 240 };
			const filled = (value: (i: number) => number) => ({
				...size,
				rgb: Uint8Array.from({ length: size.width * size.height * 3 }, (_, i) => value(i)),
			});
			let seed = 1;
			const random = () => {
				seed = (seed * 48_271) % 2_147_483_647;
				return seed;
			};
			const noise = filled(() => random() % 256);
			expect(noPicture(filled(() => 0))).toContain('one color');
			expect(noPicture(filled(() => 130 + (random() % 5)))).toContain('one color');
			// A black game area under a panel and a status bar that the app still draws.
			const under = filled((i) => (i < 60 * size.width * 3 ? random() % 256 : 0));
			expect(noPicture(under)).toContain('one color');
			expect(noPicture(noise)).toContain('noise');
			for (const name of ['pixel9-native-creek', 'galaxys25-native-creek', 's24-native-creek'])
				expect(noPicture(loadPng(resolve(RESULTS, `${name}.png`)))).toBeUndefined();
			const good = partOf(sceneRun());
			const [first, again, third] = good.holds;
			if (!first?.picture) throw new Error('the kept run has a first picture');
			const { width, height } = first.picture;
			for (const bad of [
				{ width, height, rgb: new Uint8Array(width * height * 3) },
				{ width, height, rgb: noise.rgb.subarray(0, width * height * 3) },
			])
				refused('scene', 'scene', { ...good, holds: [first, again, { ...third, picture: bad }] });
			for (const value of [() => 0, () => random() % 256]) {
				const bad = { ...SCREENS[1], rgb: Uint8Array.from(SCREENS[1]?.rgb ?? [], value) };
				const line = judgeRun('long', { log: longLog(), screens: [SCREENS[0], bad] }, PHONE);
				expect(line['long-run'].text).toContain('shows no game');
			}
		},
		WHOLE_PICTURES_MS,
	);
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
	test('a long run whose screen is missing, blank or still', () => {
		const log = longLog();
		const blank = { ...screen(), rgb: Buffer.alloc(screen().rgb.length) };
		refused('long', 'long-run', { log });
		refused('long', 'long-run', { log, screens: [screen()] });
		refused('long', 'long-run', { log, screens: [screen(), blank] });
		refused('long', 'long-run', { log, screens: [screen(), screen()] });
		refused('long', 'long-run', { log, screens: [screen(), screen(10)] });
	});
	test('long run', () => {
		refused('long', 'long-run', { screens: SCREENS, log: longLog({ ended: false }) });
		refused('long', 'long-run', { screens: SCREENS, log: longLog({ steady: { gpuLosses: 1 } }) });
		refused('long', 'long-run', {
			screens: SCREENS,
			log: longLog({ steady: { updateErrors: 1 } }),
		});
		refused('long', 'long-run', {
			screens: SCREENS,
			log: longLog({ memory: { elapsedMs: 599_000 } }),
		});
		refused('long', 'long-run', {
			screens: SCREENS,
			log: longLog({ steady: { visibility: { changes: 1, hiddenAtEnd: false } } }),
		});
		refused('long', 'long-run', {
			screens: SCREENS,
			log: longLog({
				more: line('null3d', 'null3D: the browser took the GPU away (x); the engine started'),
			}),
		});
		// The sketch can fail at one place of the route alone, and the app then draws on.
		refused('long', 'long-run', {
			screens: SCREENS,
			log: longLog({ more: line('null3d', '[warn] NULL3D_CREEK_SKETCH_ERROR TypeError: null') }),
		});
	});
	test('an error of the engine fails every kind of run, also in the run with the planned GPU call', () => {
		const error = new EngineError(
			'E1305',
			"the render worker's GPU rejected a command: too large.",
		);
		const fault = line('null3d', `[error] ${errorText(error)}`);
		const picture = pictureRun();
		refused('picture', 'start', { ...picture, log: `${picture.log}\n${fault}` });
		refused('picture', 'start', { ...picture, invalidLog: `${picture.invalidLog}\n${fault}` });
		const scene = sceneRun();
		refused('scene', 'scene', { ...scene, log: `${scene.log}\n${fault}` });
		const play = passes('play', { log: `${playLog()}\n${fault}` });
		expect(play).toEqual({ touch: false, rotation: false, pause: false });
		refused('sound', 'sound', { log: `${soundLog()}\n${fault}` });
		for (const run of ['long', 'long-again'])
			refused(run, 'long-run', { screens: SCREENS, log: longLog({ more: fault }) });
	});
	test('the long run takes the camera through the whole route more than once', () => {
		const shots = resolve(import.meta.dir, '../../../examples/showcase/creek/route.ts');
		const route = [...readFileSync(shots, 'utf8').matchAll(/\bseconds: ([\d.]+)/g)].reduce(
			(total, [, seconds]) => total + Number(seconds),
			0,
		);
		// The route lasts more than a minute, so a smaller sum means that the text changed its form.
		expect(route).toBeGreaterThan(60);
		expect(LIMITS.runSeconds).toBeGreaterThan(2 * route);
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
		refused('long', 'frame-rate', { log: longLog({ start: { slowFrames: 1000 } }) });
		refused('long', 'frame-rate', { log: longLog({ steady: { mode: {} } }) });
		refused('long', 'frame-rate', {
			log: longLog({ steady: { view: { canvasWidth: 64, canvasHeight: 64 } } }),
		});
		const slowDisplay = { frames: 1190, refreshHz: 20 };
		refused('long', 'frame-rate', { log: longLog({ start: slowDisplay, steady: slowDisplay }) });
		const half = { log: longLog({ start: { frames: 1800 }, steady: { frames: 1800 } }) };
		refused('long', 'frame-rate', half);
		expect(passes('long', half, { ...PHONE, targetFps: 30 })['frame-rate']).toBe(true);
	});
});

describe('a death of the app', () => {
	const app = '12-19 11:16:42.534 14624 14650 I null3d  : drawing';
	const found = (more: string) => deathIn(`${app}\n${more}`) !== undefined;

	test('shows in each form of the log', () => {
		expect(found('12-19 11:17:00.000 E/AndroidRuntime(14624): FATAL EXCEPTION: main')).toBe(true);
		expect(found('12-19 11:17:00.000 14624 14650 F libc    : Fatal signal 11 (SIGSEGV)')).toBe(
			true,
		);
		expect(
			found(
				"12-19 11:17:00.000 I/lowmemorykiller(  567): Kill 'dev.null3d.nativehost.live' (14624)",
			),
		).toBe(true);
		expect(
			found('12-19 11:17:00.000 E/ActivityManager( 900): ANR in dev.null3d.nativehost.live'),
		).toBe(true);
	});
	test('shows when the system ends the app for a reason of its own', () => {
		const manager = '12-19 11:17:00.000 I/ActivityManager( 900):';
		const app = 'dev.null3d.nativehost.live';
		expect(found(`${manager} Process ${app} (pid 14624) has died: fg TOP`)).toBe(true);
		expect(found(`${manager} Killing 14624:${app}/u0a1 (adj 0): excessive cpu`)).toBe(true);
	});
	test("is not another app's crash, nor the normal end of a session", () => {
		expect(found('12-19 11:17:00.000 E/AndroidRuntime(999): FATAL EXCEPTION: main')).toBe(false);
		expect(
			found(
				'12-19 11:17:00.000 I/ActivityManager( 900): Killing 14624:dev.null3d.nativehost.live/u0a1 (adj 0): stop dev.null3d.nativehost.live due to from pid 5',
			),
		).toBe(false);
	});
});

test('the long run goes round the camera route at least two times', () => {
	// Some parts of the scene show only late on the route, so a shorter run would miss them.
	const route = readFileSync(
		resolve(import.meta.dir, '../../../examples/showcase/creek/route.ts'),
		'utf8',
	);
	const shots = [...route.matchAll(/\bseconds: ([\d.]+)/g)].map(([, seconds]) => Number(seconds));
	expect(shots.length).toBeGreaterThan(10);
	const seconds = shots.reduce((total, one) => total + one, 0);
	expect(LIMITS.runSeconds).toBeGreaterThanOrEqual(2 * seconds);
});

test('another phone than the one of the table is refused', () => {
	const facts = { manufacturer: 'samsung', model: 'SM-G981B', platformVersion: '10' };
	const wrong = (change: object, more = {}) =>
		wrongPhone(PHONE, { ...facts, ...change }, more).length > 0;
	expect(wrong({}, { model: 'SM-G981B', gpu: 'Mali-G77' })).toBe(false);
	expect(wrong({ manufacturer: 'Xiaomi' })).toBe(true);
	expect(wrong({ platformVersion: '11' })).toBe(true);
	expect(wrong({ model: 'SM-A125F' }, { model: 'SM-G981B' })).toBe(true);
	expect(wrong({}, { gpu: 'PowerVR Rogue GE8320' })).toBe(true);
	expect(wrong({}, { gpu: undefined })).toBe(false);
	const two = { ...PHONE, gpu: 'Xclipse 920 or Adreno 730' };
	expect(wrongPhone(two, facts, { gpu: 'Adreno (TM) 730' })).toEqual([]);
	expect(wrongPhone(two, facts, { gpu: 'Samsung Xclipse 920' })).toEqual([]);
});

/** The Moto G22 row and the system facts that phone reports. */
const MOTO = {
	key: 'moto-g22',
	device: 'Motorola Moto G22',
	osVersion: '12',
	brand: 'Motorola',
	gpu: 'PowerVR GE8320',
	tier: 'webgpu-compat',
	targetFps: 30,
	class: 'cheap-powervr',
	service: 'fake',
};
const MOTO_FACTS = {
	manufacturer: 'motorola',
	model: 'moto g22',
	platformVersion: '12',
	gpu: { renderer: 'PowerVR Rogue GE8320' },
};

test('an engine fallback is not another phone', () => {
	// The engine marker names no device, names the Null backend, or carries no vendor and architecture.
	expect(engineGpuFallback({ gpu: 'Null backend', vendor: '', architecture: '' })).toBe(true);
	expect(engineGpuFallback({ gpu: 'NULL BACKEND', vendor: 'arm', architecture: 'valhall' })).toBe(
		true,
	);
	expect(engineGpuFallback({ gpu: '', vendor: 'arm', architecture: 'valhall' })).toBe(true);
	expect(engineGpuFallback({ gpu: 'Adreno 730', vendor: '', architecture: '' })).toBe(true);
	expect(engineGpuFallback({ gpu: 'Mali-G57', vendor: 'arm', architecture: 'valhall' })).toBe(
		false,
	);
	expect(engineGpuFallback({ gpu: 'Mali-G57' })).toBe(false);
	expect(engineGpuFallback({ gpu: 'x', vendor: 'img-tec', architecture: '' })).toBe(false);
	expect(engineGpuFallback({ gpu: 'x', vendor: '', architecture: '' })).toBe(true);
	expect(engineGpuFallback({ gpu: '  null backend  ' })).toBe(true);
	expect(engineGpuFallback({ gpu: 'Adreno 730' })).toBe(false);
	expect(
		engineGpuFallback({
			gpu: 'PowerVR C-Series CXTP-48-1536 MC1',
			vendor: 'img-tec',
			architecture: '',
		}),
	).toBe(false);

	expect(wrongPhone(MOTO, MOTO_FACTS, { gpu: 'Null backend' })).toEqual([]);
	expect(wrongPhone(MOTO, MOTO_FACTS, { gpu: 'NULL BACKEND' })).toEqual([]);
	expect(wrongPhone(MOTO, MOTO_FACTS, { gpu: '' })).toEqual([]);
	expect(wrongPhone(MOTO, MOTO_FACTS, { gpu: undefined })).toEqual([]);
	expect(wrongPhone(MOTO, MOTO_FACTS, { gpu: 'Adreno 730', fallback: true })).toEqual([]);
	expect(wrongPhone(MOTO, MOTO_FACTS, { gpu: 'PowerVR Rogue GE8320' })).toEqual([]);

	// A real GPU that differs from the table is still another phone.
	expect(wrongPhone(MOTO, MOTO_FACTS, { gpu: 'Mali-G57' })).toEqual([
		'the GPU is Mali-G57, and the table names PowerVR GE8320',
		"the engine runs on Mali-G57, and the phone's system names PowerVR Rogue GE8320",
	]);
	// The system GPU is checked even when the engine reported a fallback.
	expect(
		wrongPhone(MOTO, { ...MOTO_FACTS, gpu: { renderer: 'Adreno 610' } }, { gpu: 'Null backend' }),
	).toEqual(['the GPU is Adreno 610, and the table names PowerVR GE8320']);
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
			facts: async () => ({ manufacturer: 'samsung', model: 'SM-G981B', platformVersion: '10' }),
			screenshot: async () => {
				act('screenshot');
				return Buffer.from('screen');
			},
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
	test('the long run takes two pictures of the screen between its two measured parts', async () => {
		const time = clock();
		const phone = fakePhone({
			'open CreekActivity': [line('null3d', 'NULL3D_CREEK_RUN_START {}')],
		});
		const at: number[] = [];
		const shot = phone.screenshot;
		phone.screenshot = async () => {
			at.push(Math.round(time.now() / 1000));
			return shot();
		};
		const given = (await takeRun('long', phone, time)) as { screenBytes: Buffer[] };
		expect(given.screenBytes).toHaveLength(2);
		expect(at.map((second) => Math.abs(second - (at[0] ?? 0)))).toEqual([0, 170]);
	});
	test('the game picture is copied once the app has saved it', async () => {
		const phone = fakePhone({
			'open CreekActivity': LIMITS.scene.holds.map(() => creek('NULL3D_CREEK_CAPTURE_PICTURE: {}')),
		});
		interface Given {
			pictureBytes: Buffer | null;
			holds: { pictureBytes: Buffer | null }[];
		}
		const given = (await takeRun('scene', phone, clock())) as Given;
		expect(given.pictureBytes?.toString()).toBe('picture');
		expect(given.holds).toHaveLength(LIMITS.scene.holds.length);
		const silent = (await takeRun('scene', fakePhone({}), clock())) as Given;
		expect(silent.pictureBytes).toBeNull();
		expect(silent.holds).toHaveLength(1);
	});

	/** Takes one run on a phone that the test describes, and gives the run of the row. */
	function taker({
		run = 'sound',
		log = soundLog(),
		invalidLog = '',
		whole,
		facts,
		phone = PHONE,
		evidenceOf = (_run: string, given: object) => given,
		noUpload,
		noSession,
	}: {
		run?: string;
		log?: string;
		invalidLog?: string;
		whole?: string;
		facts?: object;
		phone?: typeof PHONE;
		evidenceOf?: (run: string, given: object) => object;
		/** What the service says when it refuses the app file, or opens no session. */
		noUpload?: string;
		noSession?: string;
	} = {}) {
		const marked: boolean[] = [];
		const uploads: unknown[] = [];
		const uploaded = new Map();
		const wholeLog =
			whole ?? (run === 'picture' ? `${log}\n${invalidLog}` : `${log}\n${SOUND_END}`);
		const service = {
			name: 'fake',
			redact: (text: string) => text,
			upload: async (app: unknown) => {
				if (noUpload) throw new Error(noUpload);
				return uploads.push(app);
			},
			open: async () => {
				if (noSession) throw new Error(noSession);
				const phone = fakePhone(
					run === 'picture'
						? { 'open CiActivity': [log, invalidLog] }
						: { 'open SoundActivity': [`${log}\n${SOUND_END}`] },
				);
				return facts ? { ...phone, facts: async () => facts } : phone;
			},
			close: async () => ({
				log: wholeLog,
				mark: async (passed: boolean) => {
					marked.push(passed);
				},
			}),
		};
		const app = { record: { commit: 'c', sha256: 's' } };
		const take = async (row: object = {}) =>
			takePhone({
				service,
				phone,
				apps: { picture: app, creek: app, sound: app },
				runs: [run],
				row,
				rules: 'r',
				evidenceOf,
				log: () => {},
				clock: clock(),
				uploaded,
			});
		return { take, marked, uploads };
	}

	test('a good run passes, and the app file is sent once', async () => {
		const { take, marked, uploads } = taker();
		const row = await take(await take());
		expect(row.runs.sound.lines.sound.passed).toBe(true);
		expect(row.runs.sound.facts.model).toBe('SM-G981B');
		expect(row.runs.sound.rules).toBe('r');
		expect(row.runs.sound.earlier).toHaveLength(1);
		expect(marked).toEqual([true, true]);
		expect(uploads).toHaveLength(1);
	});
	test('a silent app ends the wait, and the try counts against it', async () => {
		const { take, marked } = taker({ log: creek('NULL3D_CREEK_START') });
		const { sound } = (await take()).runs;
		expect(sound.lines.sound.passed).toBe(false);
		expect(sound.fault).toBeUndefined();
		expect(marked).toEqual([false]);
	});
	test('a crash after the last mark fails the run', async () => {
		const crash = '12-19 11:20:00.000 E/AndroidRuntime(14624): FATAL EXCEPTION: main';
		const { sound } = (await taker({ whole: `${soundLog()}\n${crash}` }).take()).runs;
		expect(sound.lines.sound.passed).toBe(false);
		expect(sound.lines.sound.text).toContain('FATAL EXCEPTION');
		expect(sound.fault).toBeUndefined();
	});
	test('a sketch error after the last mark fails the run', async () => {
		const error = creek('[warn] NULL3D_CREEK_SKETCH_ERROR TypeError: null');
		const { sound } = (await taker({ whole: `${soundLog()}\n${error}` }).take()).runs;
		expect(sound.lines.sound.passed).toBe(false);
		expect(sound.lines.sound.text).toContain('SKETCH_ERROR');
	});
	test('an error of the engine after the last mark fails the run', async () => {
		const error = line(
			'null3d',
			"[error] EngineError: E1305: the page's GPU rejected a command: x.",
		);
		const { sound } = (await taker({ whole: `${soundLog()}\n${error}\n${SOUND_END}` }).take()).runs;
		expect(sound.lines.sound.passed).toBe(false);
		expect(sound.lines.sound.text).toContain('E1305');
		expect(sound.fault).toBeUndefined();
	});
	test('a run with no whole log passes nothing, and counts as a fault of the service', async () => {
		const { sound } = (await taker({ whole: '' }).take()).runs;
		expect(sound.lines.sound.passed).toBe(false);
		expect(sound.fault).toContain('no whole log');
		const bad = (await taker({ log: creek('NULL3D_CREEK_START'), whole: '' }).take()).runs.sound;
		expect(bad.fault).toBeUndefined();
	});
	test('a log that the service cut short is not judged', async () => {
		const start = soundLog().split('\n').slice(0, 5).join('\n');
		const marked = `${soundLog()}\n${SOUND_END}\nTHIS LOG FILE IS TRUNCATED`;
		for (const whole of [start, marked]) {
			const { sound } = (await taker({ whole }).take()).runs;
			expect(sound.lines.sound.passed).toBe(false);
			expect(sound.lines.sound.text).toContain('not judged');
			expect(sound.fault).toContain('lacks the end');
		}
	});
	test('each kind of run has an end that its log must reach', () => {
		const ends = {
			picture: `${read('galaxys20-ci-log.txt')}\n${read('galaxys20-ci-invalid-call-log.txt')}`,
			scene: LIMITS.scene.holds.map(() => creek('NULL3D_CREEK_CAPTURE_PICTURE: {}')).join('\n'),
			play: playLog(),
			sound: `${soundLog()}\n${SOUND_END}`,
			long: longLog(),
		};
		for (const run of RUNS) {
			const log = ends[kindOf(run) as keyof typeof ends];
			expect(reachesEnd(run, log)).toBe(true);
			expect(reachesEnd(run, log.slice(0, log.length / 2))).toBe(false);
		}
	});
	test('a row names each picture that someone must look at', () => {
		const bytes = Buffer.from('a');
		const hold = { pictureBytes: bytes };
		const scene = picturesIn('scene', { pictureBytes: bytes, holds: [hold, hold, hold] });
		expect(Object.keys(scene)).toEqual(['scene', 'scene-later']);
		const long = picturesIn('long', { screenBytes: [bytes, bytes] });
		expect(Object.keys(long)).toEqual(['long-screen-1', 'long-screen-2']);
		expect(picturesIn('play', {})).toEqual({});
	});
	test('another phone passes nothing', async () => {
		const facts = { manufacturer: 'samsung', model: 'SM-A125F', platformVersion: '12' };
		const { sound } = (await taker({ facts }).take()).runs;
		expect(sound.lines.sound.passed).toBe(false);
		expect(sound.fault).toContain('Android 12');
	});
	test('a session that never opens is in the row, with what stopped it', async () => {
		const soundOf = async (answers: object) => (await taker(answers).take()).runs.sound;
		const busy = await soundOf({ noSession: 'Device is currently unavailable' });
		expect(busy.lines.sound.text).toContain('no session opened');
		expect(busy.session).toBeNull();
		expect(busy.closed).toBe('phone');
		expect(busy.fault).toContain('currently unavailable');
		const odd = await soundOf({ noSession: 'status 502' });
		expect([odd.closed, odd.fault]).toEqual(['unknown', 'no session opened: status 502']);
		const refused = await soundOf({ noUpload: 'the web firewall refused the upload' });
		expect(refused.closed).toBe('upload');
		expect(refused.fault).toContain('did not take the app file');
		// An app that does not install is the app's fault, so nothing excuses the try.
		const broken = await soundOf({ noSession: 'INSTALL_FAILED_NO_MATCHING_ABIS' });
		expect(broken.closed).toBe('app');
		expect(broken.fault).toBeUndefined();
		expect(broken.lines.sound.text).toContain('does not install or start');
		const launch = await soundOf({ noSession: 'App could not be launched' });
		expect(launch.closed).toBe('app');
		const helper = 'Could not install io.appium.uiautomator2.server';
		expect((await soundOf({ noSession: helper })).closed).toBe('unknown');
		// The service's helper reports a fault of our app too, and its name then stands in the answer.
		const start = "Cannot start the 'dev.null3d.nativehost.live' application. at io.appium.handler";
		expect((await soundOf({ noSession: start })).closed).toBe('app');
		expect((await soundOf({ noSession: `${start}: device offline` })).closed).toBe('app');
	});
	test('an app that stops before it names its GPU fails, and is not another phone', async () => {
		const whole = line('null3d', 'NULL3D_CI_START');
		const { picture } = (await taker({ run: 'picture', whole }).take()).runs;
		expect(picture.lines.picture.text).toContain('the app named no GPU');
		expect(picture.lines.picture.passed).toBe(false);
		expect(picture.fault).toBeUndefined();
	});
	/** A picture run of the accepted Galaxy S20 fixture, with another phone and GPU marker in its log. */
	function pictureOn(device: string, gpu: string) {
		const base = pictureRun();
		const swap = (text: string) =>
			text
				.replaceAll(
					'"manufacturer":"samsung","model":"SM-G981B","device":"x1s","hardware":"exynos990","release":"10","apiLevel":29',
					device,
				)
				.replace(/\{"vendor":"arm","architecture":"valhall","device":"Mali-G77"[^}]*\}/g, gpu);
		const log = swap(base.log);
		const invalidLog = swap(base.invalidLog);
		expect(log).toContain(device);
		expect(log).toContain(gpu);
		const evidence = (_run: string, given: object) => ({
			...given,
			picture: base.picture,
			reference: base.reference,
			limits: base.limits,
		});
		return { log, invalidLog, evidence };
	}
	const MOTO_DEVICE =
		'"manufacturer":"motorola","model":"moto g22","device":"hawaiip","hardware":"mt6765","release":"12","apiLevel":31';
	const NULL_BACKEND = '{"vendor":"","architecture":"","device":"Null backend","description":""}';

	test('a Moto G22 Null backend run is an app outcome with the true tier finding', async () => {
		const { log, invalidLog, evidence } = pictureOn(MOTO_DEVICE, NULL_BACKEND);
		const { take } = taker({
			run: 'picture',
			phone: MOTO,
			log,
			invalidLog,
			facts: MOTO_FACTS,
			evidenceOf: evidence,
		});
		const picture = (await take()).runs.picture;
		expect(picture.lines.start.passed).toBe(true);
		expect(picture.lines.picture.passed).toBe(false);
		expect(picture.lines.picture.text).toContain(
			'the held frame drew on webgpu, not on webgpu-compat',
		);
		expect(picture.lines.picture.text).not.toContain('the GPU is Null backend');
		expect(picture.lines.picture.text).not.toContain('the engine runs on');
		expect(picture.fault).toBeUndefined();
	});
	test('a different phone with a real GPU is still an excused wrong phone', async () => {
		const { log, invalidLog, evidence } = pictureOn(
			'"manufacturer":"xiaomi","model":"M2216","device":"dandelion","hardware":"mt6765","release":"12","apiLevel":31',
			'{"vendor":"arm","architecture":"valhall","device":"Mali-G57","description":"Mali-G57"}',
		);
		const { take } = taker({
			run: 'picture',
			phone: MOTO,
			log,
			invalidLog,
			facts: {
				manufacturer: 'xiaomi',
				model: 'M2216',
				platformVersion: '12',
				gpu: { renderer: 'Mali-G57' },
			},
			evidenceOf: evidence,
		});
		const picture = (await take()).runs.picture;
		expect(picture.lines.picture.passed).toBe(false);
		expect(picture.fault).toContain('the phone is from xiaomi');
		expect(picture.fault).toContain('the GPU is Mali-G57, and the table names PowerVR GE8320');
	});
	test('a real phone whose system GPU differs from the table still fails', async () => {
		const { log, invalidLog, evidence } = pictureOn(MOTO_DEVICE, NULL_BACKEND);
		const { take } = taker({
			run: 'picture',
			phone: MOTO,
			log,
			invalidLog,
			facts: { ...MOTO_FACTS, gpu: { renderer: 'Adreno 610' } },
			evidenceOf: evidence,
		});
		const picture = (await take()).runs.picture;
		expect(picture.lines.picture.passed).toBe(false);
		expect(picture.lines.picture.text).toContain(
			'the GPU is Adreno 610, and the table names PowerVR GE8320',
		);
		expect(picture.fault).toContain('the GPU is Adreno 610, and the table names PowerVR GE8320');
	});
	test('one runner at a time takes a phone', () => {
		const path = resolve(mkdtempSync(resolve(tmpdir(), 'phones-')), 'lock');
		const unlock = lockPhone(path);
		expect(() => lockPhone(path)).toThrow('already takes this phone');
		unlock();
		lockPhone(path)();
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
	interface Run {
		commit: string;
		rules?: string;
		session?: string | null;
		pictures?: Record<string, string>;
		fault?: string;
		closed?: string;
		at?: string;
		earlier?: object[];
		lines: Record<string, { passed: boolean; text: string }>;
	}
	/** The endings of the names of the pictures that each kind of run gives. */
	const SHOWN: Record<string, string[]> = {
		picture: [''],
		scene: ['', '-later'],
		long: ['-screen-1', '-screen-2'],
	};
	const RULES = rulesHash();
	const goodRun = (run: string): Run => ({
		commit: 'c',
		rules: RULES,
		session: 's',
		pictures: Object.fromEntries(
			(SHOWN[kindOf(run)] ?? []).map((name) => [run + name, `${run}-1`]),
		),
		lines: Object.fromEntries(
			LINES.filter((one) => one.run === kindOf(run)).map(({ id }) => [
				id,
				{ passed: true, text: '' },
			]),
		),
	});
	const look = { by: 'an agent', verdict: 'same', text: 'the same' };
	const looked = (row: object, change = {}) =>
		withLook(row, { ...look, saw: Object.keys(picturesOf(row)), ...change });
	/** A row that passes, with one of its runs changed after the look. */
	function rowWith(run = 'sound', change: (old: Run) => Run | undefined = (old) => old) {
		const row = looked({ runs: Object.fromEntries(RUNS.map((one) => [one, goodRun(one)])) });
		const changed = change(goodRun(run));
		const { [run]: _, ...others } = row.runs;
		return { ...row, runs: changed ? { ...others, [run]: changed } : others };
	}
	const failed = (old: Run): Run => ({
		...old,
		lines: Object.fromEntries(
			Object.keys(old.lines).map((id) => [id, { passed: false, text: '' }]),
		),
	});
	const every = (change: (key: string) => object | undefined) =>
		Object.fromEntries(phonesOf(table).map((phone: Phone) => [phone.key, change(phone.key)]));

	test('a row passes only with every line, one commit and a look', () => {
		expect(rowState(rowWith())).toBe('pass');
		expect(rowState(undefined)).toBe('not run');
		expect(rowState({ ...rowWith(), look: undefined })).toBe('look open');
		expect(rowState(rowWith('sound', failed))).toBe('fail');
		expect(rowState(rowWith('long', () => undefined))).toBe('not complete');
		expect(rowState(rowWith('long', (old) => ({ ...old, commit: 'd' })))).toBe(
			'apps of two commits',
		);
	});
	test('a pass of other rules is no pass, and a failure of other rules stays one', () => {
		for (const rules of ['older', undefined])
			for (const run of RUNS) {
				const other = (old: Run) => ({ ...old, rules });
				const row = rowWith(run, other);
				expect(rowState(row)).toBe('judged with other rules');
				expect(tableOf(table, { 'vivo-y22': row })).toContain('| other rules |');
				expect(rowState(rowWith(run, (old) => other(failed(old))))).toBe('fail');
			}
		const earlier = [{ ...goodRun('long'), rules: 'older' }];
		expect(rowState(rowWith('long', (old) => ({ ...old, earlier })))).toBe('pass');
	});
	test('the hash of the rules changes with each file that decides a verdict', () => {
		const copy = resolve(mkdtempSync(resolve(tmpdir(), 'null3d-rules-')), 'rule');
		for (const [i, path] of RULE_FILES.entries()) {
			writeFileSync(copy, `${readFileSync(path, 'utf8')}\n`);
			expect(rulesHash(undefined, RULE_FILES.with(i, copy))).not.toBe(RULES);
		}
		writeFileSync(copy, '{}');
		for (const name of Object.keys(HELD_FILES))
			expect(rulesHash({ ...HELD_FILES, [name]: copy })).not.toBe(RULES);
	});
	test('the hash covers each file of ours that the rules take a check from', () => {
		const rules = RULE_FILES[0] as string;
		const imports = [...readFileSync(rules, 'utf8').matchAll(/from '(\.[^']+)'/g)]
			.map(([, path]) => resolve(dirname(rules), path as string))
			.filter((path) => !path.endsWith('util.mjs'));
		expect(imports.length).toBeGreaterThan(0);
		expect(imports.filter((path) => !RULE_FILES.includes(path))).toEqual([]);
	});
	test('the frame rate needs both long runs', () => {
		expect(rowState(rowWith('long-again', () => undefined))).toBe('not complete');
		expect(rowState(rowWith('long-again', failed))).toBe('fail');
	});
	test('a look holds only for the pictures that it saw', () => {
		const names = Object.keys(picturesOf(rowWith()));
		expect(names).toHaveLength(7);
		for (const run of ['picture', 'scene', 'long', 'long-again'])
			for (const name of Object.keys(goodRun(run).pictures ?? {})) {
				const row = rowWith(run, (old) => ({
					...old,
					pictures: { ...old.pictures, [name]: 'new' },
				}));
				expect(rowState(row)).toBe('look open');
				expect(tableOf(table, { 'vivo-y22': row })).toContain(`needs a look: ${name}`);
			}
		expect(rowState(looked(rowWith(), { verdict: 'different' }))).toBe('fail');
	});
	test('a look names each picture that it saw', () => {
		const saw = Object.keys(picturesOf(rowWith())).slice(1);
		expect(() => looked(rowWith(), { saw })).toThrow('does not name picture');
	});
	test('a run cannot be repeated until it passes', () => {
		const again = (earlier: object) =>
			rowState(rowWith('long', (old) => ({ ...old, earlier: [earlier] })));
		const bad = failed(goodRun('long'));
		expect(again(bad)).toBe('fail');
		expect(again({ ...bad, commit: 'older' })).toBe('pass');
		expect(again({ ...bad, fault: 'the phone went away' })).toBe('pass');
	});
	test('an excused try shows beside the result, and a third one stops the row', () => {
		const bad = failed(goodRun('long'));
		const away = { ...bad, fault: 'the phone went away' };
		const crash = {
			...bad,
			lines: { 'long-run': { passed: false, text: 'SIGSEGV' } },
			setAside: { by: 'an agent', text: 'a mistake of the runner' },
		};
		const row = (earlier: object[]) => rowWith('long', (old) => ({ ...old, earlier }));
		expect(rowState(row([away, crash]))).toBe('pass');
		const text = tableOf(table, { 'vivo-y22': row([away, crash]) });
		expect(text).toContain('| pass | 2 |');
		expect(text).toContain('long, excused: the phone went away');
		expect(text).toContain('a mistake of the runner. The try itself said: SIGSEGV');
		expect(rowState(row([away, crash, away]))).toBe('too many excused tries');
		// A phone that was not free says nothing about the app.
		const closed = { ...away, session: null, closed: 'phone' };
		expect(rowState(row([closed, closed, closed]))).toBe('pass');
		const last = tableOf(table, { 'vivo-y22': rowWith('long', () => away) });
		expect(last).toContain('not judged');
	});
	/** A row whose phone was never free, in some tries with some minutes between them. */
	function noPhone(count: number, minutes = 60) {
		const tries = Array.from({ length: count }, (_, i) => ({
			...failed(goodRun('picture')),
			session: null,
			closed: 'phone',
			fault: 'no session opened: Device is currently unavailable',
			at: new Date(i * minutes * 60_000).toISOString(),
		}));
		return { runs: { picture: { ...tries.at(-1), earlier: tries.slice(0, -1) } } };
	}
	/** A row whose six runs all ended before a session opened. */
	const stopped = (closed: string, fault?: string) => ({
		runs: Object.fromEntries(
			RUNS.map((run, i) => [
				run,
				{
					...failed(goodRun(run)),
					session: null,
					closed,
					...(fault && { fault }),
					at: new Date(i * 86_400_000).toISOString(),
				},
			]),
		),
	});
	/** Good rows for the phones of this round, with the rows of some phones changed. */
	const round = (change: (phone: Phone) => object | undefined) =>
		Object.fromEntries(
			phonesOf(table)
				.filter((phone: Phone) => !phone.later && !phone.standsInFor)
				.map((phone: Phone) => [phone.key, change(phone) ?? rowWith()]),
		);

	test('phones whose app the service refuses stay in the count, and their classes stay open', () => {
		const refusal = 'the service did not take the app file: the web firewall refused the upload';
		const refused = ['cheap-powervr', 'narrow-powervr'];
		const rows = round((phone) =>
			refused.includes(phone.class) ? stopped('upload', refusal) : undefined,
		);
		const all = coverage(table, rows);
		expect([all.passing, all.phones]).toEqual([19, 21]);
		expect(all.brandShare).toBeNull();
		for (const id of refused)
			expect(all.openClasses).toContain(
				table.classes.find((group: { id: string }) => group.id === id).name,
			);
		const text = tableOf(table, rows);
		expect(text).toContain('19 of 21 phones');
		expect(text).toContain('| app refused by the service |');
		expect(text).not.toContain('%');
	});
	test('an app that does not install fails its phone, however often it is tried', () => {
		const rows = round((phone) =>
			phone.key === 'galaxy-tab-a9-plus' ? stopped('app') : undefined,
		);
		const all = coverage(table, rows);
		expect([all.passing, all.phones]).toEqual([20, 21]);
		expect(all.brandShare).toBeNull();
		expect(all.brands).not.toContain('Samsung');
		expect(tableOf(table, rows)).toContain('| app does not install or start |');
	});
	test('a phone that never opened stays in the count and keeps the share away', () => {
		const rows = round((phone) => (phone.key === 'huawei-p50-pro' ? noPhone(3) : undefined));
		const all = coverage(table, rows);
		expect([all.passing, all.phones]).toEqual([20, 21]);
		expect(all.brandShare).toBeNull();
		expect(tableOf(table, rows)).toContain('| not opened by the service |');
	});
	test('a class shows as open when no phone of it passes', () => {
		const realme = phonesOf(table).find((phone: Phone) => phone.standsInFor);
		const only = {
			...table,
			classes: table.classes.map((group: { id: string; phones: Phone[] }) => ({
				...group,
				phones: group.phones.filter(
					(phone) => group.id !== realme.class || phone.brand === realme.brand,
				),
			})),
		};
		const rows = {
			...round(() => undefined),
			[realme.standsInFor]: noPhone(3),
			[realme.key]: noPhone(3),
		};
		const { name } = table.classes.find((group: { id: string }) => group.id === realme.class);
		expect(coverage(table, rows).openClasses).toEqual([]);
		expect(coverage(only, rows).openClasses).toEqual([name]);
	});
	test('a stand-in counts only once its phone never opened', () => {
		const spare = phonesOf(table).find((phone: Phone) => phone.standsInFor);
		const key = spare.standsInFor;
		const count = (first: object | undefined, second: object | undefined) =>
			coverage(allGiven, {
				...every((one) => (later.has(one) ? undefined : rowWith())),
				[key]: first,
				[spare.key]: second,
			});
		const later = new Set(
			phonesOf(table)
				.filter((phone: Phone) => phone.later)
				.map((phone: Phone) => phone.key),
		);
		expect(count(rowWith(), undefined).brandShare).toBe(82.08);
		// Two closed tries are not enough, so the phone itself is still missing.
		expect(count(noPhone(2), rowWith()).brandShare).toBeNull();
		expect(count(noPhone(3), rowWith()).brandShare).toBe(82.08);
		expect(count(noPhone(3), undefined).brandShare).toBeNull();
		expect(count(noPhone(3), noPhone(3)).brandShare).toBe(77.29);
		// Three tries in one hour say only that the phone is in use.
		expect(count(noPhone(3, 20), rowWith()).brandShare).toBeNull();
		expect(tableOf(allGiven, { [key]: noPhone(3) })).toContain('Never opened by the service');
	});
	test('a phone that the service does not give stays in the count, and its brand counts for nothing', () => {
		const taken = (phone: Phone) => phone.listed !== 'not-now';
		const row = (change: (key: string) => object | undefined, withLater: boolean) =>
			Object.fromEntries(
				phonesOf(table)
					.filter((phone: Phone) => taken(phone) && (withLater || !phone.later))
					.map((phone: Phone) => [phone.key, change(phone.key) ?? rowWith()]),
			);
		const now = coverage(
			table,
			row(() => undefined, false),
		);
		expect([now.passing, now.phones]).toEqual([19, 21]);
		expect(now.brandShare).toBe(71.97);
		expect(now.supportedVersionShare).toBe(93.9);
		const rows = row(() => undefined, true);
		const later = coverage(table, rows);
		expect(later.brandShare).toBe(80.9);
		expect(later.brandShareAtMost).toBe(80.9);
		const text = tableOf(table, rows);
		expect(text).toContain('so a release does not pass');
		expect(text).toContain('Not given by the service now: HONOR X9a 5G');
		expect(text).toContain('the brands stay under the goal');
		// A run that reached the phone counts, whatever the list says.
		const again = { ...rows, 'honor-x9a': rowWith() };
		expect(coverage(table, again).brandShare).toBe(86.22);
		expect(
			coverage(table, { ...rows, 'honor-x9a': rowWith('sound', failed) }).brandShare,
		).toBeNull();
		expect(coverage(allGiven, {}).brandShareAtMost).toBe(91.01);
	});
	test('starts that fail again and again stop the row, also when someone sets them aside', () => {
		const start = (closed: string, change: object) => ({
			...failed(goodRun('long')),
			session: null,
			closed,
			...change,
		});
		const after = (one: object, count: number) =>
			rowState(rowWith('long', (old) => ({ ...old, earlier: Array(count).fill(one) })));
		const odd = start('unknown', { fault: 'no session opened: status 502' });
		const aside = start('app', { setAside: { by: 'an agent', text: 'a wrong file' } });
		for (const one of [odd, aside]) {
			expect(after(one, 2)).toBe('pass');
			expect(after(one, 3)).toBe('too many excused tries');
		}
		expect(after(start('upload', { fault: 'refused' }), 9)).toBe('pass');
	});
	test('a try is set aside only with a reason, and only when it failed', () => {
		const row = rowWith('long', failed);
		const why = { by: 'an agent', text: 'the runner read the wrong file' };
		const aside = withSetAside(row, 'long', why);
		expect(aside.runs.long.setAside).toEqual(why);
		expect(rowState(aside)).toBe('not complete');
		expect(() => withSetAside(rowWith(), 'long', why)).toThrow('passed');
	});
	test('the phones of a later round are named as not run, and add nothing to the share', () => {
		const later = phonesOf(table).filter((phone: Phone) => phone.later);
		expect(later.length).toBeGreaterThan(0);
		const now = every((key) =>
			later.some((one: Phone) => one.key === key) ? undefined : rowWith(),
		);
		const first = coverage(table, now);
		expect(first.later).toEqual(later.map((phone: Phone) => phone.device));
		expect(first.brands).not.toContain('Infinix');
		expect(first.brandShare).toBeLessThan(90);
		const text = tableOf(table, now);
		expect(text).toContain('does not reach the goal');
		for (const phone of later) expect(text).toContain(phone.device);
		const all = coverage(
			table,
			every(() => rowWith()),
		);
		expect(all.later).toEqual([]);
		expect(all.brandShare).toBeGreaterThan(90);
		expect(all.versions).not.toContain('10');
		expect(all.versionShare).toBe(88.2);
		expect(all.supportedVersionShare).toBe(93.9);
		expect(
			tableOf(
				table,
				every(() => rowWith()),
			),
		).toContain('are over 90%, as a release needs');
	});
	test('no phone is too old for the day of the count, and an older one is found', () => {
		for (const phone of phonesOf(table)) {
			expect(phone.firstSold).toMatch(/^\d{4}-\d{2}(-\d{2})?$/);
			expect(phone.firstSoldSource).toMatch(/^https:\/\//);
		}
		expect(tooOld(table, table.age.countedOn)).toEqual([]);
		const soldOn = (firstSold: string) => ({
			...table,
			classes: [{ ...table.classes[0], phones: [{ ...table.classes[0].phones[0], firstSold }] }],
		});
		const count = (firstSold: string, day: string) => tooOld(soldOn(firstSold), day).length;
		expect(count('2021-12-20', '2026-12-20')).toBe(0);
		expect(count('2021-12-19', '2026-12-20')).toBe(1);
		expect(count('2021-12', '2026-12-20')).toBe(1);
		expect(count('2021-12-20', '2026-12-21')).toBe(1);
	});
	test('the owner can take one old phone for a reason, and no other', () => {
		const taken = phonesOf(table).filter((phone: Phone) => phone.ageException);
		expect(taken.map((phone: Phone) => phone.key)).toEqual(['huawei-p50-pro']);
		const plain = structuredClone(table);
		for (const group of plain.classes) for (const phone of group.phones) delete phone.ageException;
		const old = tooOld(plain, table.age.countedOn).map((phone: Phone) => phone.key);
		expect(old).toEqual(['huawei-p50-pro']);
	});
	test('a release does not pass with a phone that is too old, also when every phone passes', () => {
		const older = structuredClone(table);
		older.classes[0].phones[0].firstSold = '2020-01';
		const text = tableOf(
			older,
			every(() => rowWith()),
		);
		expect(text).toContain(older.classes[0].phones[0].device);
		expect(text).toContain('A phone of the list is too old, so a release does not pass.');
	});
	test('a phone of a later round that fails keeps every share away', () => {
		const rows = every((key) => rowWith('sound', key === 'infinix-smart-8' ? failed : undefined));
		expect(coverage(table, rows).brandShare).toBeNull();
	});
	test('no share shows before every phone of the round passes', () => {
		for (const group of table.classes) {
			const keys = group.phones
				.filter((phone: Phone) => !phone.later && !phone.standsInFor)
				.map((phone: Phone) => phone.key);
			const rows = every((key) => (keys.includes(key) ? undefined : rowWith()));
			const without = coverage(allGiven, rows);
			expect(without.brandShare).toBeNull();
			expect(without.openClasses).toEqual([group.name]);
			const text = tableOf(allGiven, rows);
			const counted = phonesOf(table).filter((phone: Phone) => !phone.standsInFor);
			expect(text).toContain(`${counted.length - keys.length} of`);
			expect(text).toContain(group.name);
			expect(text).not.toContain('%');
		}
	});
	test('a brand counts only when each of its phones passes', () => {
		const one = coverage(
			table,
			every((key) => (key === 'oppo-a96' ? undefined : rowWith())),
		);
		expect(one.brands).not.toContain('Oppo');
		expect(one.brands).toContain('Xiaomi');
		expect(one.versions).not.toContain('11');
	});
	test('every phone has a class, a service and a source for its GPU', () => {
		const phones = phonesOf(table);
		expect(new Set(phones.map((phone: Phone) => phone.key)).size).toBe(phones.length);
		for (const phone of phones) {
			const sources = [phone.gpuSource].flat();
			expect(sources).toHaveLength(phone.gpu ? phone.gpu.split(' or ').length : 0);
			for (const source of sources) expect(source).toMatch(/^https:\/\//);
			expect(Object.keys(table.services)).toContain(phone.service);
			expect(Object.keys(table.listed)).toContain(phone.listed);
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
