import { describe, expect, it } from 'bun:test';
import type { PresetCheck } from '../quality/check';
import { afterCrashes } from '../quality/chooser';
import type { QualityPreset } from '../quality/presets';
import { CalibrationStore, useShaderStoreAtStart } from './calibration-store';
import { NO_HISTORY, StartMarker } from './start-marker';

const GAME = 'my-game';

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

/** A calibration of the same phone whose time ended before High got its measurement. */
const UNFINISHED: PresetCheck = { ...CHECK, unfinished: true };

/** A calibration that held Low and is about to try Medium, or that ended there. */
const LOW: PresetCheck = { ...CHECK, rounds: [round('low')], endedAt: 'low' };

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
 * A start of the game after `crashed` crashed starts, the last of which is the page load `page`, or
 * after a death during play at `died`: the preset that it runs, or undefined.
 */
function runs(
	storage: Storage,
	crashed = 0,
	page = ++pages,
	died?: 'low' | 'medium' | 'high',
	highest?: 'medium',
) {
	const result = new CalibrationStore(GAME, { storage, highest, page: ++pages }).read(
		{ crashed, page: crashed > 0 ? page : undefined },
		died,
	);
	return result && afterCrashes(result.check.endedAt as 'high', result.crashes);
}

/** A game whose calibration ended at High, with its storage. */
function atHigh(highest?: 'medium') {
	const { items, storage } = memoryStorage();
	const store = new CalibrationStore(GAME, { storage, highest });
	store.save({ ...CHECK, endedAt: 'high' }, true, 60);
	return { items, storage, store };
}

/** A calibration that ends with `check`, and the preset that the next start runs, if any. */
function calibrate(store: CalibrationStore, check: PresetCheck) {
	store.begin();
	store.save(LOW, false, 60);
	store.save(check, true, 60);
	store.startLived();
	return store.read(NO_HISTORY)?.check.endedAt;
}

describe('CalibrationStore', () => {
	it('gives every later start the result of a calibration that ended', () => {
		const { items, storage } = memoryStorage();
		expect(new CalibrationStore(GAME, { storage }).read(NO_HISTORY)).toBeUndefined();
		new CalibrationStore(GAME, { storage }).save(CHECK, true, 60);
		expect([...items.keys()]).toEqual(['null3d.calibration:my-game']);
		const later = new CalibrationStore(GAME, { storage });
		expect(later.read(NO_HISTORY)).toEqual({ check: { ...CHECK, reused: true }, crashes: 0 });
		expect(new CalibrationStore('another', { storage }).read(NO_HISTORY)).toBeUndefined();
	});

	it('calibrates again after a page that left in the middle', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		store.begin();
		store.save(CHECK, false, 60);
		expect(store.read(NO_HISTORY)).toBeUndefined();
	});

	it('lowers the start further while crashes follow each other', () => {
		const { storage } = memoryStorage();
		new CalibrationStore(GAME, { storage }).save({ ...CHECK, endedAt: 'high' }, true, 60);
		expect([1, 2, 3].map((crashed) => runs(storage, crashed))).toEqual(['medium', 'low', 'low']);
	});

	it('rests for one start after each death during play, and lowers nothing for good', () => {
		const { storage, store } = atHigh();
		const dies = (died: 'medium' | 'high') => runs(storage, 0, undefined, died);
		for (let k = 0; k < 4; k++) expect([dies('high'), runs(storage)]).toEqual(['medium', 'high']);
		// A death at another preset, such as that of a start at rest, says nothing of the stored one.
		expect(dies('medium')).toBe('high');
		expect(store.result?.endedAt).toBe('high');
		// A game that never calibrated has no preset to rest from.
		expect(runs(memoryStorage().storage, 0, undefined, 'high')).toBeUndefined();
	});

	it('answers a death in the first seconds once, when it left both notes', () => {
		const both = (died?: 'high') => {
			const { items, storage } = atHigh();
			const started = ++pages;
			new CalibrationStore(GAME, { storage, page: started }).read(NO_HISTORY);
			const first = runs(storage, 1, started, died);
			const { vanished, rests } = JSON.parse(items.get('null3d.calibration:my-game') ?? '{}');
			return [first, vanished, rests, runs(storage)];
		};
		expect(both('high')).toEqual(['medium', 1, 0, 'high']);
		expect(both('high')).toEqual(both());
	});

	it('leaves a row and its rests alone after a death during play', () => {
		const { items, storage } = atHigh();
		const key = 'null3d.calibration:my-game';
		const inRow = (rests: number) => {
			items.set(key, JSON.stringify({ ...JSON.parse(items.get(key) ?? '{}'), vanished: 2, rests }));
			const ran = runs(storage, 0, undefined, 'high');
			const left = JSON.parse(items.get(key) ?? '{}');
			return [ran, left.vanished, left.rests];
		};
		expect([inRow(0), inRow(1), inRow(3)]).toEqual([
			['medium', 2, 0],
			['medium', 2, 0],
			['medium', 2, 2],
		]);
	});

	it('counts no death at Low, and none in a calibration that has not ended', () => {
		const { items, storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage, page: ++pages });
		store.save({ ...CHECK, endedAt: 'low' }, true, 60);
		expect(store.read(NO_HISTORY, 'low')).toMatchObject({ crashes: 0, check: { endedAt: 'low' } });
		items.clear();
		store.save(CHECK, false, 60);
		expect(store.read(NO_HISTORY, 'medium')).toBeUndefined();
		expect(store.waits).toBe(false);
	});

	it('rests after a death at the preset that the GPU path runs in place of a heavier one', () => {
		const { storage } = atHigh('medium');
		expect(runs(storage, 0, undefined, 'medium', 'medium')).toBe('medium');
		expect(runs(storage, 0, undefined, undefined, 'medium')).toBe('high');
	});

	it('drops a damaged count, and keeps the calibration', () => {
		const { items, storage } = atHigh();
		const key = 'null3d.calibration:my-game';
		const sound = JSON.parse(items.get(key) ?? '{}');
		for (const damage of [
			{ answersFor: 'page' },
			{ running: 'page' },
			{ vanished: 'twice' },
			{ rests: null },
			{ unfinished: LOADED },
		]) {
			items.set(key, JSON.stringify({ ...sound, ...damage }));
			expect([damage, runs(storage)]).toEqual([damage, 'high']);
		}
	});

	it('takes no later crash for the trial of a calibration that the player left', () => {
		const { storage } = memoryStorage();
		new CalibrationStore(GAME, { storage, page: -1 }).save(CHECK, false, 60);
		// The next start finds no crash, and dies while the scene loads, before it calibrates.
		expect([runs(storage), runs(storage, 1), runs(storage)]).toEqual([
			undefined,
			undefined,
			undefined,
		]);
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
		expect(store.read(NO_HISTORY)).toBeUndefined();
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
		expect([store.read(NO_HISTORY), store.waits, store.loadsLong]).toEqual([
			undefined,
			false,
			false,
		]);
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
		expect(store.read(NO_HISTORY)).toMatchObject({ crashes: 0, check: { endedAt: 'medium' } });
	});

	it('never stores a preset for a scene that never settled, and tells of the second one', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		for (const long of [false, true, true]) {
			store.save(LOADED, true, 60);
			expect([store.read(NO_HISTORY), store.loadsLong]).toEqual([undefined, long]);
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
		 * engine's choice. High ends the page with no word, at a `start` or on `trial`, unless the start
		 * is in `lives`. It leaves its crash note, unless the page `told` of its end. `reloads` names starts that the player reloads
		 * before they write their own note. Gives what each start did.
		 */
		function play(
			high: 'start' | 'trial' | 'first level',
			starts: number,
			{
				reloads = [],
				lives = [],
				told = false,
			}: { reloads?: number[]; lives?: number[]; told?: boolean } = {},
		): string {
			const { storage } = memoryStorage();
			if (high === 'start')
				new CalibrationStore(GAME, { storage }).save({ ...CHECK, endedAt: 'high' }, true, 60);
			return Array.from({ length: starts }, (_, k) => {
				const page = k + 1;
				const marker = new StartMarker('sketch.js', page, storage);
				const history = marker.read();
				const store = new CalibrationStore(GAME, { storage, page });
				const result = store.read(history);
				if (reloads.includes(page)) return 'reload';
				if (!result) {
					marker.begin(history, 'webgpu');
					if (history.crashed > 0 || store.waits) {
						marker.end();
						return 'waits';
					}
					store.begin();
					if (high !== 'first level') store.save(CHECK, false, 60);
					if (told) marker.end();
					return 'trial';
				}
				const preset = afterCrashes(result.check.endedAt as 'high', result.crashes);
				marker.begin(history, 'webgpu');
				if (preset === 'high' && !lives.includes(page)) {
					if (told) marker.end();
					return 'crash';
				}
				marker.end();
				store.startLived();
				return preset;
			}).join(' ');
		}

		it('rests longer each time a start vanishes at the stored preset, and never for good', () => {
			expect(play('start', 18)).toBe(
				'crash medium crash medium medium crash medium medium medium medium crash medium medium medium medium crash medium medium',
			);
		});

		it('rests longer each time a trial vanishes, and then calibrates again', () => {
			expect(play('trial', 16)).toBe(
				'trial medium trial medium medium trial medium medium medium medium trial medium medium medium medium trial',
			);
			expect(play('first level', 11)).toBe(
				'trial waits trial waits waits trial waits waits waits waits trial',
			);
		});

		it('begins with one rest again once a start lived at the stored preset', () => {
			expect(play('start', 8, { lives: [3] })).toBe(
				'crash medium high crash medium crash medium medium',
			);
		});

		it('uses up no rest for a reload that finds the same page again', () => {
			expect(play('start', 9, { reloads: [2, 3, 5] })).toBe(
				'crash reload reload medium reload crash medium medium crash',
			);
			expect(play('trial', 8, { reloads: [2, 5] })).toBe(
				'trial reload medium trial reload medium medium trial',
			);
		});

		it('counts nothing for a page that the browser hid or told of its end', () => {
			expect(play('trial', 5, { told: true })).toBe('trial trial trial trial trial');
			expect(play('start', 3, { told: true })).toBe('crash crash crash');
		});
	});

	it('lowers a start at rest once for a crash of its own, and stores nothing for it', () => {
		const { storage } = memoryStorage();
		new CalibrationStore(GAME, { storage, page: -1 }).save(CHECK, false, 60);
		expect(runs(storage, 1, -1)).toBe('medium');
		// The start at rest crashes too, and the player reloads before the next one writes its note.
		const crash = ++pages;
		for (let k = 0; k < 2; k++) expect(runs(storage, 2, crash)).toBe('low');
		const store = new CalibrationStore(GAME, { storage, page: ++pages });
		expect([store.read(NO_HISTORY), store.result, store.waits]).toEqual([
			undefined,
			undefined,
			false,
		]);
	});

	it('lowers the next start for a crash in a later rest too', () => {
		const { storage } = memoryStorage();
		const trial = (page: number) => {
			const store = new CalibrationStore(GAME, { storage, page });
			store.begin();
			store.save(CHECK, false, 60);
		};
		trial(-1);
		expect([runs(storage, 1, -1), runs(storage)]).toEqual(['medium', undefined]);
		trial(-2);
		// The second rest crashes, and the crash is its own: no crash of a trial stands before it.
		expect([runs(storage, 1, -2), runs(storage)]).toEqual(['medium', 'medium']);
		expect([runs(storage, 1, ++pages), runs(storage)]).toEqual(['low', undefined]);
	});

	it('rests for four starts at most, whatever the storage says', () => {
		const { items, storage } = atHigh();
		const key = 'null3d.calibration:my-game';
		items.set(key, JSON.stringify({ ...JSON.parse(items.get(key) ?? '{}'), rests: 1e300 }));
		expect([1, 2, 3, 4, 5].map(() => runs(storage))).toEqual([
			'medium',
			'medium',
			'medium',
			'medium',
			'high',
		]);
	});

	it('rests on when the game at rest dies during play', () => {
		const { storage, store } = atHigh();
		store.read(NO_HISTORY);
		const [first, second] = [++pages, ++pages];
		new CalibrationStore(GAME, { storage, page: first }).read(NO_HISTORY);
		expect(runs(storage, 1, first)).toBe('medium');
		new CalibrationStore(GAME, { storage, page: second }).read(NO_HISTORY);
		expect(runs(storage, 1, second)).toBe('medium');
		const rest = new CalibrationStore(GAME, { storage, page: ++pages });
		expect(rest.read(NO_HISTORY, 'medium')?.crashes).toBe(1);
		expect(runs(storage)).toBe('high');
	});

	it('calibrates once more after one that ran out of time, and keeps the second one', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		expect([calibrate(store, UNFINISHED), store.settled]).toEqual([undefined, false]);
		expect([calibrate(store, UNFINISHED), store.settled]).toEqual(['medium', true]);
		// The result no longer says that it is none.
		expect([store.read(NO_HISTORY)?.check.unfinished, store.result?.unfinished]).toEqual([
			undefined,
			undefined,
		]);
	});

	it('takes the result of a calibration that ended after one that ran out of time', () => {
		for (const endedAt of ['low', 'high'] as const) {
			const store = new CalibrationStore(GAME, { storage: memoryStorage().storage });
			calibrate(store, UNFINISHED);
			expect(calibrate(store, { ...CHECK, endedAt })).toBe(endedAt);
		}
	});

	it('keeps the heavier preset of two that ran out of time, unless the second one measured it', () => {
		const light: PresetCheck = { ...LOW, unfinished: true };
		const cases: [first: PresetCheck, second: PresetCheck, kept: QualityPreset][] = [
			[UNFINISHED, light, 'medium'],
			[light, UNFINISHED, 'medium'],
			[UNFINISHED, { ...light, rounds: [round('medium', 30)] }, 'low'],
		];
		for (const [first, second, kept] of cases) {
			const store = new CalibrationStore(GAME, { storage: memoryStorage().storage });
			calibrate(store, first);
			expect(calibrate(store, second)).toBe(kept);
		}
	});

	it('keeps the one that ran out of time while the next ones give no result', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		calibrate(store, UNFINISHED);
		for (const leaves of [
			() => {},
			() => store.drop(),
			() => store.save(LOADED, true, 60),
			() => store.save({ ...LOADED, targetFps: 30 }, true, 60),
		]) {
			store.begin();
			store.save(LOW, false, 60);
			leaves();
			expect([store.read(NO_HISTORY), store.result?.endedAt]).toEqual([undefined, 'medium']);
		}
		expect(calibrate(store, { ...LOW, unfinished: true })).toBe('medium');
	});

	it('rests after a trial that vanished in the second run, and then calibrates again', () => {
		const { storage } = memoryStorage();
		calibrate(new CalibrationStore(GAME, { storage }), UNFINISHED);
		const second = new CalibrationStore(GAME, { storage, page: ++pages });
		second.begin();
		second.save(LOW, false, 60);
		expect([runs(storage, 1, pages), runs(storage)]).toEqual(['low', undefined]);
		const store = new CalibrationStore(GAME, { storage });
		expect([store.waits, store.result?.endedAt]).toEqual([false, 'medium']);
		expect(calibrate(store, { ...LOW, unfinished: true })).toBe('medium');
	});

	it('rests when the game vanishes right after a run that ran out of time', () => {
		const { storage } = memoryStorage();
		const first = new CalibrationStore(GAME, { storage, page: ++pages });
		first.begin();
		first.save(UNFINISHED, true, 60);
		const next = new CalibrationStore(GAME, { storage });
		expect(next.read({ crashed: 1, page: pages })).toBeUndefined();
		// The crashed start itself calibrates nothing, and the start after it does.
		const later = new CalibrationStore(GAME, { storage });
		expect([later.read(NO_HISTORY), later.waits]).toEqual([undefined, false]);
		expect(later.result?.endedAt).toBe('medium');
	});

	it('keeps the note to measure without the store until a result is stored', () => {
		const { storage } = memoryStorage();
		const first = new CalibrationStore(GAME, { storage, page: ++pages });
		first.save({ ...CHECK, withoutStore: true }, true, 60);
		expect([first.withoutStore, first.settled, first.result]).toEqual([true, false, undefined]);
		// A start that is cut off in the middle of the second try leaves the note.
		const cut = new CalibrationStore(GAME, { storage, page: ++pages });
		expect(cut.withoutStore).toBe(true);
		cut.read(NO_HISTORY);
		cut.begin();
		cut.save(LOW, false, 60);
		const later = new CalibrationStore(GAME, { storage, page: ++pages });
		expect(later.withoutStore).toBe(true);
		expect(later.read(NO_HISTORY)).toBeUndefined();
		// The full start stores a result and clears the note.
		later.begin();
		later.save(LOW, false, 60);
		later.save(CHECK, true, 60);
		expect([later.withoutStore, later.settled]).toEqual([false, true]);
		expect(new CalibrationStore(GAME, { storage }).withoutStore).toBe(false);
	});

	it('asks the store to read nothing in every start that finds the note', () => {
		const { storage } = memoryStorage();
		const calls: string[] = [];
		const host = (crashWithOld: boolean) => ({
			startReadOldPieces: () => crashWithOld,
			readNothing: () => calls.push('read nothing'),
		});
		const loss = new CalibrationStore(GAME, { storage, page: ++pages });
		useShaderStoreAtStart(loss, true, true, host(false));
		loss.save({ ...CHECK, withoutStore: true }, true, 60);
		// A start after a loss with old pieces asks the store to read nothing, and is cut off.
		const cut = new CalibrationStore(GAME, { storage, page: ++pages });
		expect(useShaderStoreAtStart(cut, true, true, host(false))).toBe(true);
		cut.begin();
		cut.save(LOW, false, 60);
		// The full start asks again and stores the result.
		const full = new CalibrationStore(GAME, { storage, page: ++pages });
		expect(useShaderStoreAtStart(full, true, true, host(false))).toBe(true);
		full.begin();
		full.save(LOW, false, 60);
		full.save(CHECK, true, 60);
		expect([calls.length, full.withoutStore, full.result?.endedAt]).toEqual([2, false, 'medium']);
	});

	it('stores no level and leaves the note after a crash the guard saw with old pieces', () => {
		const { storage } = memoryStorage();
		const calls: string[] = [];
		const host = (crashWithOld: boolean) => ({
			startReadOldPieces: () => crashWithOld,
			readNothing: () => calls.push('read nothing'),
		});
		const crash = new CalibrationStore(GAME, { storage, page: ++pages });
		expect(useShaderStoreAtStart(crash, false, true, host(true))).toBe(false);
		expect([crash.withoutStore, crash.settled, crash.result, calls]).toEqual([
			true,
			false,
			undefined,
			[],
		]);
		const next = new CalibrationStore(GAME, { storage, page: ++pages });
		expect(useShaderStoreAtStart(next, true, true, host(false))).toBe(true);
		expect(calls).toHaveLength(1);
		next.begin();
		next.save(CHECK, true, 60);
		expect([next.withoutStore, next.result?.endedAt]).toEqual([false, 'medium']);
		// A start after a marked crash does not calibrate, but still leaves the note for the next.
		const { storage: afterCrash } = memoryStorage();
		const waiting = new CalibrationStore(GAME, { storage: afterCrash, page: ++pages });
		expect(useShaderStoreAtStart(waiting, false, true, host(true))).toBe(false);
		expect(waiting.withoutStore).toBe(true);
		// A start that never calibrates leaves no note that could not be cleared.
		const { storage: noCalibration } = memoryStorage();
		const never = new CalibrationStore(GAME, { storage: noCalibration, page: ++pages });
		expect(useShaderStoreAtStart(never, false, false, host(true))).toBe(false);
		expect(never.withoutStore).toBe(false);
	});

	it('leaves the note after an old-shader loss in a later calibration on a settled result', () => {
		const { storage } = memoryStorage();
		const settled = new CalibrationStore(GAME, { storage });
		expect(calibrate(settled, CHECK)).toBe('medium');
		expect(settled.settled).toBe(true);
		// A play-time loss leaves the result alone, without the note.
		settled.lostOnOldPieces(false);
		expect([settled.settled, settled.result?.endedAt, settled.withoutStore]).toEqual([
			true,
			'medium',
			false,
		]);
		// A loss during a menu calibration on that settled result ends it without a level and writes
		// the note to measure without the store.
		settled.lostOnOldPieces(true);
		expect([settled.settled, settled.result, settled.withoutStore]).toEqual([
			false,
			undefined,
			true,
		]);
		const fresh = new CalibrationStore(GAME, { storage: memoryStorage().storage });
		fresh.lostOnOldPieces(false);
		expect([fresh.settled, fresh.result, fresh.withoutStore]).toEqual([false, undefined, true]);
	});

	it('counts text that is no calibration, and storage that refuses, as none', () => {
		const { items, storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		const counts = { loads: 0 };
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
			JSON.stringify({ ...counts, loads: -1, check: CHECK, ended: true }),
		]) {
			items.set('null3d.calibration:my-game', text);
			expect([text, store.read({ crashed: 1, page: 1 })]).toEqual([text, undefined]);
		}
		const refused = new CalibrationStore(GAME, { storage: memoryStorage(true).storage });
		refused.begin();
		refused.save(CHECK, true, 60);
		expect(refused.read(NO_HISTORY)).toBeUndefined();
		expect(new CalibrationStore(GAME).read(NO_HISTORY)).toBeUndefined();
	});
});
