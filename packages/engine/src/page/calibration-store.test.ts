import { describe, expect, it } from 'bun:test';
import type { PresetCheck } from '../quality/check';
import { afterCrashes } from '../quality/chooser';
import { CalibrationStore, endsTell, type PlayEnd } from './calibration-store';
import { StartMarker } from './start-marker';

const GAME = 'my-game';
const MINUTE = 60_000;

const round = (preset: 'low' | 'medium' | 'high', fps = 60) => ({
	preset,
	presentedFps: fps,
	completedFps: fps,
});

/** A calibration of a phone that held Medium and is about to try High, or that ended there. */
const CHECK: PresetCheck = {
	from: 'low',
	targetFps: 60,
	rounds: [round('low'), round('medium')],
	reused: false,
	endedAt: 'medium',
};

/** A calibration whose scene loaded for the whole time. */
const LOADED: PresetCheck = { ...CHECK, rounds: [], endedAt: 'low' };

/** A localStorage stand-in that keeps its items in a map, or refuses every call when `blocked`. */
function memoryStorage(blocked = false) {
	const items = new Map<string, string>();
	const refuse = () => {
		throw new Error('SecurityError');
	};
	const storage = {
		getItem: (key: string) => (blocked ? refuse() : (items.get(key) ?? null)),
		setItem: (key: string, value: string) => (blocked ? refuse() : void items.set(key, value)),
		removeItem: (key: string) => (blocked ? refuse() : void items.delete(key)),
	};
	return { items, storage: storage as unknown as Storage };
}

/** A page load of its own for each end that names none. */
let pages = 0;

/**
 * A start of the game after `crashed` crashed starts, the last of which is the page load `page`:
 * the preset that it runs, or undefined.
 */
function runs(storage: Storage, crashed = 0, page = ++pages) {
	const end = crashed > 0 ? { page } : undefined;
	const result = new CalibrationStore(GAME, { storage }).read(crashed, end);
	return result && afterCrashes(result.check.endedAt as 'high', result.crashes);
}

/** The preset that the store keeps after a game ended at `preset`, `frontMs` into the page load `page`. */
const died = (
	store: CalibrationStore,
	{ preset = 'high', frontMs = 0, page = ++pages, at = Date.now() }: Partial<PlayEnd>,
) => store.read(0, { preset, frontMs, page, at })?.check.endedAt;

/** A game whose calibration ended at High, with its storage. */
function atHigh(highest?: 'medium') {
	const { items, storage } = memoryStorage();
	const store = new CalibrationStore(GAME, { storage, highest });
	store.save({ ...CHECK, endedAt: 'high' }, true, 60);
	return { items, storage, store };
}

describe('endsTell', () => {
	const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36';
	const SAFARI = 'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Safari/605.1.15';

	it('trusts the notes of a phone and a tablet, whose pages hide before the browser ends', () => {
		for (const [kind, agent] of [
			['phone', `Mozilla/5.0 (Linux; Android 10; K) ${CHROME}`],
			['tablet', `Mozilla/5.0 (Linux; Android 10; K) ${CHROME}`],
			['phone', `Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${SAFARI}`],
			['tablet', `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${SAFARI}`],
		] as const)
			expect([agent, endsTell(kind, agent)]).toEqual([agent, true]);
	});

	it('trusts none of a computer, with a touch screen or without, nor of Firefox or a web view', () => {
		for (const [kind, agent] of [
			['desktop', `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME}`],
			['tablet', `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME}`],
			['tablet', `Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${CHROME}`],
			['phone', 'Mozilla/5.0 (Android 14; Mobile; rv:152.0) Gecko/152.0 Firefox/152.0'],
			[
				'phone',
				`Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A; wv) ${CHROME.replace('Chrome', 'Version/4.0 Chrome')}`,
			],
			[
				'phone',
				'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
			],
		] as const)
			expect([agent, endsTell(kind, agent)]).toEqual([agent, false]);
	});
});

describe('CalibrationStore', () => {
	it('gives every later start the result of a calibration that ended', () => {
		const { items, storage } = memoryStorage();
		expect(new CalibrationStore(GAME, { storage }).read(0)).toBeUndefined();
		new CalibrationStore(GAME, { storage }).save(CHECK, true, 60);
		expect([...items.keys()]).toEqual(['null3d.calibration:my-game']);
		const later = new CalibrationStore(GAME, { storage });
		expect(later.read(0)).toEqual({ check: { ...CHECK, reused: true }, crashes: 0 });
		expect(new CalibrationStore('another', { storage }).read(0)).toBeUndefined();
	});

	it('calibrates again after a page that left in the middle', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		store.begin();
		store.save(CHECK, false, 60);
		expect(store.read(0)).toBeUndefined();
	});

	it('keeps the last preset that held for good when a trial of the next one ended the tab', () => {
		const { storage } = memoryStorage();
		new CalibrationStore(GAME, { storage }).save(CHECK, false, 60);
		// The crash counts against the trial, so the preset that held is not lowered for it.
		expect([runs(storage, 1), runs(storage)]).toEqual(['medium', 'medium']);
	});

	it('lowers a stored preset for good once it crashed twice', () => {
		const { storage } = memoryStorage();
		new CalibrationStore(GAME, { storage }).save({ ...CHECK, endedAt: 'high' }, true, 60);
		// High crashes each time, and Medium lives, so the crash note is gone after it.
		expect(runs(storage)).toBe('high');
		expect(runs(storage, 1)).toBe('medium');
		expect(runs(storage)).toBe('high');
		expect(runs(storage, 1)).toBe('medium');
		expect([runs(storage), runs(storage)]).toEqual(['medium', 'medium']);
	});

	it('lowers the start further while crashes follow each other', () => {
		const { storage } = memoryStorage();
		new CalibrationStore(GAME, { storage }).save({ ...CHECK, endedAt: 'high' }, true, 60);
		expect([1, 2, 3].map((crashed) => runs(storage, crashed))).toEqual(['medium', 'low', 'low']);
	});

	it('forgets an end once a page load clearly outlives the one that died', () => {
		const { items, storage, store } = atHigh();
		const counts = () => items.get('null3d.calibration:my-game')?.includes('lastEnd');
		expect(runs(storage, 1)).toBe('medium');
		// Less than ten minutes, or another preset, forgets nothing.
		store.lived('high', 9 * MINUTE);
		store.lived('medium', 60 * MINUTE);
		expect(counts()).toBe(true);
		store.lived('high', 10 * MINUTE);
		expect(counts()).toBe(false);
		// A game that died after twelve minutes may die after twelve again.
		died(store, { frontMs: 12 * MINUTE });
		store.lived('high', 23 * MINUTE);
		expect(counts()).toBe(true);
		store.lived('high', 24 * MINUTE);
		expect([counts(), store.result?.endedAt]).toEqual([false, 'high']);
	});

	it('lowers a game that dies after twelve minutes each time', () => {
		const { store } = atHigh();
		const session = () => {
			const { endedAt = 'low' } = store.result ?? {};
			for (let minute = 1; minute <= 12; minute++) store.lived(endedAt, minute * MINUTE);
			return died(store, { preset: endedAt, frontMs: 12 * MINUTE });
		};
		expect([1, 2, 3, 4, 5, 6].map(session)).toEqual([
			'high',
			'medium',
			'medium',
			'low',
			'low',
			'low',
		]);
	});

	it('lowers a stored preset for good once the game ended twice during play', () => {
		const { store } = atHigh();
		// The first end runs the stored preset again, since it can have another cause.
		const end = { preset: 'high', page: 1, at: Date.now(), frontMs: 0 } as const;
		expect(store.read(0, end)).toEqual({
			check: { ...CHECK, endedAt: 'high', reused: true },
			crashes: 0,
		});
		// An end at another preset is not the stored one's.
		expect(died(store, { preset: 'medium' })).toBe('high');
		expect(died(store, {})).toBe('medium');
		// The counter starts anew for the lighter preset.
		expect(died(store, { preset: 'medium' })).toBe('medium');
		expect(died(store, { preset: 'medium' })).toBe('low');
		// Below Low there is none.
		for (let k = 0; k < 3; k++) expect(died(store, { preset: 'low' })).toBe('low');
	});

	it('counts one end once, however many starts find it', () => {
		// Two windows that start together both take the same play note.
		const windows = atHigh().store;
		for (let k = 0; k < 3; k++) expect(died(windows, { page: 1 })).toBe('high');
		expect(died(windows, { page: 2 })).toBe('medium');
		expect(died(windows, { page: 2, preset: 'medium' })).toBe('medium');
		// A player who reloads before the start has written its own note leaves the old crash note.
		const { storage, store } = atHigh();
		for (let k = 0; k < 3; k++) expect(runs(storage, 1, 1)).toBe('medium');
		expect(store.result?.endedAt).toBe('high');
		// The crash that lowered the preset lowers the next start no further either.
		for (let k = 0; k < 3; k++) expect(runs(storage, 1, 2)).toBe('medium');
		expect(store.result?.endedAt).toBe('medium');
		// An older end that another start counted stays counted after a newer one.
		expect([died(store, { preset: 'medium', page: 1 }), runs(storage)]).toEqual([
			'medium',
			'medium',
		]);
	});

	it('counts the crash of a trial against the trial alone, also when two starts find it', () => {
		const { storage } = memoryStorage();
		new CalibrationStore(GAME, { storage }).save(CHECK, false, 60);
		expect([runs(storage, 1, 1), runs(storage, 1, 1), runs(storage, 1, 1)]).toEqual([
			'medium',
			'medium',
			'medium',
		]);
		// The next crash is the first one of the preset that held.
		expect([runs(storage, 1), runs(storage)]).toEqual(['low', 'medium']);
	});

	it('counts the ends at the preset that the GPU path runs in place of a heavier one', () => {
		const { store } = atHigh('medium');
		expect(died(store, { preset: 'medium' })).toBe('high');
		expect(died(store, { preset: 'medium' })).toBe('low');
	});

	it('drops a damaged count of the ends, and keeps the calibration', () => {
		const { items, storage, store } = atHigh();
		const key = 'null3d.calibration:my-game';
		const sound = JSON.parse(items.get(key) ?? '{}');
		for (const damage of [
			{ lastEnd: null },
			{ lastEnd: 'today' },
			{ lastEnd: { at: 1 } },
			{ counted: 7 },
			{ counted: [null, 'page'] },
			{ loweredFor: 'page' },
		]) {
			items.set(key, JSON.stringify({ ...sound, ...damage }));
			expect([damage, runs(storage)]).toEqual([damage, 'high']);
			expect(died(store, {})).toBe('high');
			expect(died(store, {})).toBe('medium');
		}
	});

	it('counts a crashed start and an end during play together, and only within seven days', () => {
		const DAY = 24 * 3_600_000;
		const now = Date.now();
		const lowers = (first: number, second: number) => {
			const { store } = atHigh();
			store.read(1, { page: ++pages, at: now + first * DAY });
			return died(store, { at: now + second * DAY });
		};
		expect([lowers(-6, 0), lowers(0, 0)]).toEqual(['medium', 'medium']);
		// An end older than that counts nothing, whenever a start finds it.
		expect([lowers(-8, 0), lowers(-8, -7.5), lowers(-1, -8)]).toEqual(['high', 'high', 'high']);
		// A clock that was set back gives an end to come, which counts as one of now.
		expect(lowers(30, 0)).toBe('medium');
	});

	it('takes no later crash for the trial of a calibration that the player left', () => {
		const { storage } = memoryStorage();
		new CalibrationStore(GAME, { storage }).save(CHECK, false, 60);
		// The next start finds no crash, and dies while the scene loads, before it calibrates.
		expect([runs(storage), runs(storage, 1), runs(storage)]).toEqual([
			undefined,
			undefined,
			undefined,
		]);
	});

	it('keeps counting the calibrations that vanished while it forgets their rounds', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		for (let k = 0; k < 3; k++) {
			store.begin();
			store.save(CHECK, false, 60);
			store.forgetLeft();
		}
		expect([store.gaveUp, store.read(0)]).toEqual([true, undefined]);
	});

	it('counts no long load for a first preset that lost the GPU before its first round', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		for (let k = 0; k < 3; k++) store.save(LOADED, false, 60);
		expect(store.loadsLong).toBe(false);
	});

	it('keeps the preset that held when a trial froze or lost the GPU for good', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		store.begin();
		store.keepHeld();
		expect(store.read(0)).toBeUndefined();
		store.save(CHECK, false, 60);
		store.keepHeld();
		store.drop();
		expect(runs(storage)).toBe('medium');
	});

	it('stores no preset from a display that saves power', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		for (let k = 0; k < 4; k++) {
			store.begin();
			store.save({ ...LOADED, targetFps: 30 }, true, 60);
		}
		expect([store.read(0), store.gaveUp, store.loadsLong]).toEqual([undefined, false, false]);
		// A page that asks for 30 frames a second has its full rate there.
		store.save({ ...CHECK, targetFps: 30 }, true, 30);
		expect(runs(storage)).toBe('medium');
	});

	it("gives the result to a start at the player's pick, and counts none of its crashes", () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		expect(store.result).toBeUndefined();
		store.begin();
		store.save(CHECK, false, 60);
		expect(store.result).toBeUndefined();
		store.save(CHECK, true, 60);
		for (let start = 0; start < 3; start++) expect(store.result?.endedAt).toBe('medium');
		expect(store.read(0)).toMatchObject({ crashes: 0, check: { endedAt: 'medium' } });
	});

	it('never stores a preset for a scene that never settled, and tells of the second one', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		for (const long of [false, true, true]) {
			store.save(LOADED, true, 60);
			expect([store.read(0), store.loadsLong]).toEqual([undefined, long]);
		}
		// A player who leaves does not bring the long wait back.
		store.begin();
		store.save(CHECK, false, 60);
		store.save(CHECK, true, 60);
		expect([runs(storage), store.loadsLong]).toEqual(['medium', false]);
	});

	describe('start after start', () => {
		/**
		 * Plays `starts` starts of a game in one browser, through its crash note, its store and the
		 * engine's choice. High crashes the page, at a `start` or on `trial`. `sure` says whether the
		 * browser gives a sure sign of a normal close. `reloads` names starts that the player reloads
		 * before they write their own note. Gives what each start did.
		 */
		function play(
			high: 'start' | 'trial',
			sure: boolean,
			starts: number,
			reloads: number[] = [],
		): string[] {
			const { storage } = memoryStorage();
			const open = () => new CalibrationStore(GAME, { storage, tellsEnds: sure });
			if (high === 'start') open().save({ ...CHECK, endedAt: 'high' }, true, 60);
			return Array.from({ length: starts }, (_, page) => {
				const marker = new StartMarker('sketch.js', page, storage);
				const history = marker.read();
				const store = open();
				const result = store.read(history.crashed, history.end);
				if (reloads.includes(page)) return 'reload';
				if (!result) {
					if (history.crashed > 0 || store.gaveUp) return 'no result';
					marker.begin(history, 'webgpu');
					store.begin();
					store.save(CHECK, false, 60);
					return 'crash on trial';
				}
				const preset = afterCrashes(result.check.endedAt as 'high', result.crashes);
				marker.begin(history, 'webgpu');
				if (preset === 'high') return 'crash at the start';
				marker.end();
				if (history.crashed === 0) store.startLived();
				return preset;
			});
		}

		for (const sure of [true, false])
			it(`ends a game that crashes at each start after the second crash, ${sure ? 'with' : 'without'} a sure sign`, () => {
				const [crash, medium] = ['crash at the start', 'medium'];
				expect(play('start', sure, 10)).toEqual([
					crash,
					medium,
					crash,
					...Array.from({ length: 7 }, () => medium),
				]);
			});

		it('keeps the preset that held after one vanished trial, where the sign is sure', () => {
			expect(play('trial', true, 5)).toEqual([
				'crash on trial',
				'medium',
				'medium',
				'medium',
				'medium',
			]);
		});

		it('rests at the preset that held, calibrates again, and then keeps it, without a sure sign', () => {
			expect(play('trial', false, 6)).toEqual([
				'crash on trial',
				'medium',
				'crash on trial',
				'medium',
				'medium',
				'medium',
			]);
		});

		it('takes no second step for a reload that finds the same crash again', () => {
			expect(play('trial', false, 8, [1, 2, 5])).toEqual([
				'crash on trial',
				'reload',
				'reload',
				'medium',
				'crash on trial',
				'reload',
				'medium',
				'medium',
			]);
		});
	});

	describe('without a sure sign of a normal close', () => {
		const unsure = (storage: Storage) => new CalibrationStore(GAME, { storage, tellsEnds: false });
		/** A page that vanished while it tried High, and the start that found it. */
		const rested = () => {
			const { storage } = memoryStorage();
			const store = unsure(storage);
			store.begin();
			store.save(CHECK, false, 60);
			return { storage, store, rest: store.read(1, { page: 1 }) };
		};

		it('stores no result for the start that rests, whatever ends that start', () => {
			const { store, rest } = rested();
			expect([rest?.check.endedAt, rest?.crashes, store.result]).toEqual(['medium', 0, undefined]);
			store.keepHeld();
			expect(store.result).toBeUndefined();
			// A crash at rest is one of the preset that held, and no trial.
			const next = store.read(2, { page: 2 });
			expect([next?.check.endedAt, next?.crashes, store.result]).toEqual(['medium', 1, undefined]);
			expect([store.read(0), store.gaveUp]).toEqual([undefined, false]);
		});

		it('takes the result of the second calibration, and no second try after a clean leave', () => {
			const { storage, store } = rested();
			store.read(0);
			store.begin();
			store.save({ ...CHECK, endedAt: 'high' }, true, 60);
			expect(unsure(storage).read(0)?.check.endedAt).toBe('high');
			const left = rested().store;
			left.read(0);
			left.begin();
			left.save(CHECK, false, 60);
			left.forgetLeft();
			left.begin();
			left.save(CHECK, false, 60);
			left.read(1, { page: 3 });
			expect(left.result?.endedAt).toBe('medium');
		});

		it('counts no end during play, and forgets a crashed start once one lived', () => {
			const { storage, items } = atHigh();
			const before = [...items];
			const store = unsure(storage);
			for (let k = 0; k < 3; k++) expect(died(store, {})).toBe('high');
			expect([...items]).toEqual(before);
			for (let k = 0; k < 3; k++) {
				expect(store.read(1, { page: ++pages })).toMatchObject({
					check: { endedAt: 'high' },
					crashes: 1,
				});
				store.startLived();
				expect(runs(storage)).toBe('high');
			}
		});
	});

	it('gives up after three calibrations that vanished, and counts none that the player left', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		for (let k = 0; k < 5; k++) {
			store.begin();
			store.shows(false);
		}
		expect(store.gaveUp).toBe(false);
		store.begin();
		store.shows(false);
		store.shows(true);
		store.drop();
		expect(store.gaveUp).toBe(false);
		for (const gaveUp of [false, false, true]) {
			store.begin();
			expect(store.gaveUp).toBe(gaveUp);
		}
	});

	it('counts text that is no calibration, and storage that refuses, as none', () => {
		const { items, storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		const counts = { attempts: 0, loads: 0 };
		for (const text of [
			'',
			'null',
			'7',
			'{"ended":true}',
			JSON.stringify({ ...counts, ended: true }),
			JSON.stringify({ ...counts, check: { ...CHECK, endedAt: 'epic' }, ended: true }),
			JSON.stringify({ ...counts, check: { ...CHECK, rounds: [{}] }, ended: true }),
			JSON.stringify({ ...counts, check: LOADED, ended: true }),
			JSON.stringify({ ...counts, check: CHECK }),
			JSON.stringify({ ...counts, attempts: -1, check: CHECK, ended: true }),
		]) {
			items.set('null3d.calibration:my-game', text);
			expect([text, store.read(1)]).toEqual([text, undefined]);
		}
		const refused = new CalibrationStore(GAME, { storage: memoryStorage(true).storage });
		refused.begin();
		refused.save(CHECK, true, 60);
		expect(refused.read(0)).toBeUndefined();
		expect(new CalibrationStore(GAME).read(0)).toBeUndefined();
	});
});
