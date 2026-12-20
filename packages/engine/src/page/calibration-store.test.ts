import { describe, expect, it } from 'bun:test';
import type { PresetCheck } from '../quality/check';
import { afterCrashes } from '../quality/chooser';
import type { QualityPreset } from '../quality/presets';
import { CalibrationStore } from './calibration-store';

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

/** A calibration of the same phone whose time ended before High got its measurement. */
const UNFINISHED: PresetCheck = { ...CHECK, unfinished: true };

/** A calibration whose scene loaded for the whole time. */
const LOADED: PresetCheck = { ...CHECK, rounds: [], endedAt: 'low' };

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

/** A start of the game after `crashed` crashed starts: the preset that it runs, or undefined. */
function runs(storage: Storage, crashed = 0) {
	const result = new CalibrationStore(GAME, storage).read(crashed);
	return result && afterCrashes(result.check.endedAt as 'high', result.crashes);
}

/** A calibration that ends with `check`, and the preset that the next start runs, if any. */
function calibrate(store: CalibrationStore, check: PresetCheck) {
	store.begin();
	store.save(LOW, false, 60);
	store.save(check, true, 60);
	return store.read(0)?.check.endedAt;
}

describe('CalibrationStore', () => {
	it('gives every later start the result of a calibration that ended', () => {
		const { items, storage } = memoryStorage();
		expect(new CalibrationStore(GAME, storage).read(0)).toBeUndefined();
		new CalibrationStore(GAME, storage).save(CHECK, true, 60);
		expect([...items.keys()]).toEqual(['null3d.calibration:my-game']);
		const later = new CalibrationStore(GAME, storage);
		expect(later.read(0)).toEqual({ check: { ...CHECK, reused: true }, crashes: 0 });
		expect(new CalibrationStore('another', storage).read(0)).toBeUndefined();
	});

	it('calibrates again after a page that left in the middle', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, storage);
		store.begin();
		store.save(CHECK, false, 60);
		expect(store.read(0)).toBeUndefined();
	});

	it('keeps the last preset that held for good when a trial of the next one ended the tab', () => {
		const { storage } = memoryStorage();
		new CalibrationStore(GAME, storage).save(CHECK, false, 60);
		// The crash counts against the trial, so the preset that held is not lowered for it.
		expect([runs(storage, 1), runs(storage)]).toEqual(['medium', 'medium']);
	});

	it('lowers a stored preset for good once it crashed twice', () => {
		const { storage } = memoryStorage();
		new CalibrationStore(GAME, storage).save({ ...CHECK, endedAt: 'high' }, true, 60);
		// High crashes each time, and Medium lives, so the crash note is gone after it.
		expect(runs(storage)).toBe('high');
		expect(runs(storage, 1)).toBe('medium');
		expect(runs(storage)).toBe('high');
		expect(runs(storage, 1)).toBe('medium');
		expect([runs(storage), runs(storage)]).toEqual(['medium', 'medium']);
	});

	it('lowers the start further while crashes follow each other', () => {
		const { storage } = memoryStorage();
		new CalibrationStore(GAME, storage).save({ ...CHECK, endedAt: 'high' }, true, 60);
		expect([1, 2, 3].map((crashed) => runs(storage, crashed))).toEqual(['medium', 'low', 'low']);
	});

	it('forgives a crash at the stored preset once a start at it lived', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, storage);
		store.save({ ...CHECK, endedAt: 'high' }, true, 60);
		expect(runs(storage, 1)).toBe('medium');
		store.lived();
		expect(runs(storage, 1)).toBe('medium');
		expect(runs(storage)).toBe('high');
	});

	it('takes no later crash for the trial of a calibration that the player left', () => {
		const { storage } = memoryStorage();
		new CalibrationStore(GAME, storage).save(CHECK, false, 60);
		// The next start finds no crash, and dies while the scene loads, before it calibrates.
		expect([runs(storage), runs(storage, 1), runs(storage)]).toEqual([
			undefined,
			undefined,
			undefined,
		]);
	});

	it('keeps counting the calibrations that vanished while it forgets their rounds', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, storage);
		for (let k = 0; k < 3; k++) {
			store.begin();
			store.save(CHECK, false, 60);
			store.forgetLeft();
		}
		expect([store.gaveUp, store.read(0)]).toEqual([true, undefined]);
	});

	it('counts no long load for a first preset that lost the GPU before its first round', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, storage);
		for (let k = 0; k < 3; k++) store.save(LOADED, false, 60);
		expect(store.loadsLong).toBe(false);
	});

	it('keeps the preset that held when a trial froze or lost the GPU for good', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, storage);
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
		const store = new CalibrationStore(GAME, storage);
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
		const store = new CalibrationStore(GAME, storage);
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
		const store = new CalibrationStore(GAME, storage);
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

	it('gives up after three calibrations that vanished, and counts none that the player left', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, storage);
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

	it('calibrates once more after one that ran out of time, and keeps the second one', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, storage);
		expect(calibrate(store, UNFINISHED)).toBeUndefined();
		expect(calibrate(store, UNFINISHED)).toBe('medium');
		// The result no longer says that it is none.
		expect([store.read(0)?.check.unfinished, store.result?.unfinished]).toEqual([
			undefined,
			undefined,
		]);
	});

	it('runs the preset of the one that ran out of time once the game gave up calibrating', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, storage);
		calibrate(store, UNFINISHED);
		for (let k = 0; k < 3; k++) store.begin();
		// The start after a crash runs the device's preset. Each later one, with a pick or without
		// one, gets the same preset, and it counts as any other result.
		expect([runs(storage, 1), store.gaveUp, store.result?.endedAt]).toEqual([
			undefined,
			true,
			'medium',
		]);
		expect([runs(storage), store.result?.endedAt]).toEqual(['medium', 'medium']);
		expect([runs(storage, 1), runs(storage, 1), runs(storage)]).toEqual(['low', 'low', 'low']);
	});

	it('takes the result of a calibration that ended after one that ran out of time', () => {
		for (const endedAt of ['low', 'high'] as const) {
			const store = new CalibrationStore(GAME, memoryStorage().storage);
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
			const store = new CalibrationStore(GAME, memoryStorage().storage);
			calibrate(store, first);
			expect(calibrate(store, second)).toBe(kept);
		}
	});

	it('keeps the one that ran out of time while the next ones vanish or the player leaves', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, storage);
		for (let k = 0; k < 2; k++) {
			store.begin();
			store.forgetLeft();
		}
		// One that ran out of time did end, so the two that vanished before it count no more.
		calibrate(store, UNFINISHED);
		for (const leaves of [
			() => store.forgetLeft(),
			() => store.drop(),
			() => store.save(LOADED, true, 60),
			() => store.save({ ...LOADED, targetFps: 30 }, true, 60),
		]) {
			store.begin();
			store.save(LOW, false, 60);
			store.shows(false);
			leaves();
			expect([store.gaveUp, store.read(0), store.result?.endedAt]).toEqual([
				false,
				undefined,
				'medium',
			]);
		}
		expect(calibrate(store, { ...LOW, unfinished: true })).toBe('medium');
	});

	it('lowers the preset that two runs out of time left after two crashes, as any result', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, storage);
		calibrate(store, UNFINISHED);
		calibrate(store, UNFINISHED);
		expect([runs(storage, 1), runs(storage, 1), runs(storage)]).toEqual(['low', 'low', 'low']);
	});

	it("takes the preset below a trial that died in the second run, and gives a start at the player's pick the first run's", () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, storage);
		calibrate(store, UNFINISHED);
		expect(store.result?.endedAt).toBe('medium');
		store.begin();
		store.save(LOW, false, 60);
		expect([runs(storage, 1), store.result?.endedAt]).toEqual(['low', 'low']);
	});

	it('counts text that is no calibration, and storage that refuses, as none', () => {
		const { items, storage } = memoryStorage();
		const store = new CalibrationStore(GAME, storage);
		const counts = { attempts: 0, loads: 0, crashes: 0 };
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
			JSON.stringify({ ...counts, unfinished: LOADED, check: CHECK, ended: true }),
		]) {
			items.set('null3d.calibration:my-game', text);
			expect([text, store.read(1)]).toEqual([text, undefined]);
		}
		const refused = new CalibrationStore(GAME, memoryStorage(true).storage);
		refused.begin();
		refused.save(CHECK, true, 60);
		expect(refused.read(0)).toBeUndefined();
		expect(new CalibrationStore(GAME, undefined).read(0)).toBeUndefined();
	});
});
