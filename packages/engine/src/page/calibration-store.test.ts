import { describe, expect, it } from 'bun:test';
import {
	CALIBRATION_SHORT_LOAD_MS,
	type PresetCheck,
	RECALIBRATE_AGE_MS,
	RECALIBRATE_BACK_OFFS,
	RECALIBRATE_ROOM_MS,
	RECALIBRATE_STARTS,
} from '../quality/check';
import { afterCrashes } from '../quality/chooser';
import type { QualityPreset } from '../quality/presets';
import { CalibrationStore, calibrationStart, type StartChoice } from './calibration-store';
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
function runs(storage: Storage, crashed = 0, page = ++pages, died?: 'low' | 'medium' | 'high') {
	const result = new CalibrationStore(GAME, { storage, page: ++pages }).read(
		{ crashed, page: crashed > 0 ? page : undefined },
		died,
	);
	return result && afterCrashes(result.check.endedAt as 'high', result.crashes);
}

/** A game whose calibration ended at High, with its storage. */
function atHigh() {
	const { items, storage } = memoryStorage();
	const store = new CalibrationStore(GAME, { storage });
	store.save({ ...CHECK, endedAt: 'high' }, true);
	return { items, storage, store };
}

/** A calibration that ends with `check`, and the preset that the next start runs, if any. */
function calibrate(store: CalibrationStore, check: PresetCheck) {
	store.begin();
	store.save(LOW, false);
	store.save(check, true);
	store.startLived();
	return store.read(NO_HISTORY)?.check.endedAt;
}

describe('CalibrationStore', () => {
	it('gives every later start the result of a calibration that ended', () => {
		const { items, storage } = memoryStorage();
		expect(new CalibrationStore(GAME, { storage }).read(NO_HISTORY)).toBeUndefined();
		new CalibrationStore(GAME, { storage }).save(CHECK, true);
		expect([...items.keys()]).toEqual(['null3d.calibration:webgpu:my-game']);
		const later = new CalibrationStore(GAME, { storage });
		expect(later.read(NO_HISTORY)).toEqual({ check: { ...CHECK, reused: true }, crashes: 0 });
		expect(new CalibrationStore('another', { storage }).read(NO_HISTORY)).toBeUndefined();
	});

	it('calibrates again after a page that left in the middle', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		store.begin();
		store.save(CHECK, false);
		expect(store.read(NO_HISTORY)).toBeUndefined();
	});

	it('lowers the start further while crashes follow each other', () => {
		const { storage } = memoryStorage();
		new CalibrationStore(GAME, { storage }).save({ ...CHECK, endedAt: 'high' }, true);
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
			const { vanished, rests } = JSON.parse(
				items.get('null3d.calibration:webgpu:my-game') ?? '{}',
			);
			return [first, vanished, rests, runs(storage)];
		};
		expect(both('high')).toEqual(['medium', 1, 0, 'high']);
		expect(both('high')).toEqual(both());
	});

	it('leaves a row and its rests alone after a death during play', () => {
		const { items, storage } = atHigh();
		const key = 'null3d.calibration:webgpu:my-game';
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
		store.save({ ...CHECK, endedAt: 'low' }, true);
		expect(store.read(NO_HISTORY, 'low')).toMatchObject({ crashes: 0, check: { endedAt: 'low' } });
		items.clear();
		store.save(CHECK, false);
		expect(store.read(NO_HISTORY, 'medium')).toBeUndefined();
		expect(store.waits).toBe(false);
	});

	it('keeps each GPU path its own result, so a start on another path never runs it', () => {
		const { items, storage } = atHigh();
		for (const tier of ['webgl2', 'webgpu-compat'] as const)
			expect(new CalibrationStore(GAME, { storage, tier }).read(NO_HISTORY)).toBeUndefined();
		const webgl2 = new CalibrationStore(GAME, { storage, tier: 'webgl2' });
		webgl2.save({ ...CHECK, endedAt: 'medium' }, true);
		expect(items.has('null3d.calibration:webgl2:my-game')).toBe(true);
		expect(items.has('null3d.calibration:webgpu:my-game')).toBe(true);
		expect(runs(storage)).toBe('high');
		expect(
			new CalibrationStore(GAME, { storage, tier: 'webgl2' }).read(NO_HISTORY)?.check,
		).toMatchObject({
			endedAt: 'medium',
		});
	});

	it('drops a damaged count, and keeps the calibration', () => {
		const { items, storage } = atHigh();
		const key = 'null3d.calibration:webgpu:my-game';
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
		new CalibrationStore(GAME, { storage, page: -1 }).save(CHECK, false);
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
		for (let k = 0; k < 3; k++) store.save(LOADED, false);
		expect(store.loadsLong).toBe(false);
	});

	it('keeps the preset that held when a trial froze or lost the GPU for good', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		store.begin();
		store.keepHeld();
		expect(store.read(NO_HISTORY)).toBeUndefined();
		store.save(CHECK, false);
		store.keepHeld();
		store.drop();
		expect(runs(storage)).toBe('medium');
	});

	it('stores the preset that a calibration measured against a slow display', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		store.begin();
		store.save({ ...CHECK, targetFps: 30 }, true);
		expect(runs(storage)).toBe('medium');
	});

	it("gives the result to a start at the player's pick, and counts none of its crashes", () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		expect(store.result).toBeUndefined();
		store.begin();
		store.save(CHECK, false);
		expect(store.result).toBeUndefined();
		store.save(CHECK, true);
		for (let start = 0; start < 3; start++) expect(store.result?.endedAt).toBe('medium');
		expect(store.read(NO_HISTORY)).toMatchObject({ crashes: 0, check: { endedAt: 'medium' } });
	});

	it('never stores a preset for a scene that never settled, and tells of the second one', () => {
		const { storage } = memoryStorage();
		const store = new CalibrationStore(GAME, { storage });
		for (const long of [false, true, true]) {
			store.save(LOADED, true);
			expect([store.read(NO_HISTORY), store.loadsLong]).toEqual([undefined, long]);
		}
		// A player who leaves does not bring the long wait back.
		store.begin();
		store.save(CHECK, false);
		store.save(CHECK, true);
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
				new CalibrationStore(GAME, { storage }).save({ ...CHECK, endedAt: 'high' }, true);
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
					if (high !== 'first level') store.save(CHECK, false);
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
		new CalibrationStore(GAME, { storage, page: -1 }).save(CHECK, false);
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
			store.save(CHECK, false);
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
		const key = 'null3d.calibration:webgpu:my-game';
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

	it('goes on from the preset that held in a run that ran out of time, and measures one that a step down reached', () => {
		const choice: StartChoice = {
			chooses: true,
			fresh: false,
			replays: false,
			from: 'low',
			ceiling: 'high',
		};
		const plan = (check: PresetCheck, fresh = false) => {
			const { storage } = memoryStorage();
			calibrate(new CalibrationStore(GAME, { storage }), check);
			return new CalibrationStore(GAME, { storage }).plan(NO_HISTORY, undefined, {
				...choice,
				fresh,
			});
		};
		// Medium held before the time ended, so the next start begins there and tries High.
		expect(plan(UNFINISHED)).toMatchObject({ calibrates: true, resumes: UNFINISHED });
		// Medium missed clearly, and Low got no trial, so the next start begins at Low and measures it.
		const down: PresetCheck = { ...UNFINISHED, rounds: [round('medium', 30)], endedAt: 'low' };
		expect(plan(down)).toMatchObject({ calibrates: true, resumes: down });
		// Medium missed by a little, so the next start measures it again.
		const near: PresetCheck = { ...down, rounds: [round('medium', 45)] };
		expect(plan(near)).toMatchObject({ calibrates: true, resumes: undefined });
		// A new calibration that the page asks for begins from the device's own preset.
		expect(plan(UNFINISHED, true).resumes).toBeUndefined();
	});

	it("waits for headroom before a small tablet's first calibration, and then measures", () => {
		const { storage } = memoryStorage();
		const start = (more: Partial<StartChoice> = {}) =>
			new CalibrationStore(GAME, { storage }).plan(NO_HISTORY, undefined, {
				chooses: true,
				fresh: false,
				replays: false,
				from: 'low',
				ceiling: 'high',
				waitsForRoom: true,
				...more,
			});
		expect(start()).toEqual({ result: undefined, calibrates: false, roomMs: 30_000 });
		// A device that does not wait measures at once, and so does a page that asks for it.
		expect(start({ waitsForRoom: false }).calibrates).toBe(true);
		expect(start({ fresh: true }).calibrates).toBe(true);
		// Play showed lasting headroom, so the next start measures, and its result then runs.
		new CalibrationStore(GAME, { storage }).markRoom();
		expect(start().calibrates).toBe(true);
		calibrate(new CalibrationStore(GAME, { storage }), { ...CHECK, endedAt: 'medium' });
		const later = start();
		expect([later.calibrates, later.result?.check.endedAt]).toEqual([false, 'medium']);
	});

	it('measures a small tablet that ran Low far too slowly again after headroom, never by age', () => {
		const { storage } = memoryStorage();
		let now = 0;
		const store = () => new CalibrationStore(GAME, { storage, now: () => now });
		const start = (waitsForRoom: boolean) =>
			store().plan(NO_HISTORY, undefined, {
				chooses: true,
				fresh: false,
				replays: false,
				from: 'low',
				ceiling: 'high',
				waitsForRoom,
			});
		calibrate(store(), {
			...LOW,
			rounds: [{ ...round('low'), presentedFps: 1.1, completedFps: 1.1 }],
		});
		for (let k = 0; k < 2 * RECALIBRATE_STARTS; k++) expect(start(true).calibrates).toBe(false);
		now = 2 * RECALIBRATE_AGE_MS;
		const old = start(true);
		expect([old.result?.check.endedAt, old.calibrates]).toEqual(['low', false]);
		expect(old.roomMs).toBeGreaterThanOrEqual(RECALIBRATE_ROOM_MS);
		store().markRoom();
		expect(start(true).calibrates).toBe(true);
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
		for (const leaves of [() => {}, () => store.drop(), () => store.save(LOADED, true)]) {
			store.begin();
			store.save(LOW, false);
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
		second.save(LOW, false);
		expect([runs(storage, 1, pages), runs(storage)]).toEqual(['low', undefined]);
		const store = new CalibrationStore(GAME, { storage });
		expect([store.waits, store.result?.endedAt]).toEqual([false, 'medium']);
		expect(calibrate(store, { ...LOW, unfinished: true })).toBe('medium');
	});

	it('rests when the game vanishes right after a run that ran out of time', () => {
		const { storage } = memoryStorage();
		const first = new CalibrationStore(GAME, { storage, page: ++pages });
		first.begin();
		first.save(UNFINISHED, true);
		const next = new CalibrationStore(GAME, { storage });
		expect(next.read({ crashed: 1, page: pages })).toBeUndefined();
		// The crashed start itself calibrates nothing, and the start after it does.
		const later = new CalibrationStore(GAME, { storage });
		expect([later.read(NO_HISTORY), later.waits]).toEqual([undefined, false]);
		expect(later.result?.endedAt).toBe('medium');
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
			items.set('null3d.calibration:webgpu:my-game', text);
			expect([text, store.read({ crashed: 1, page: 1 })]).toEqual([text, undefined]);
		}
		const refused = new CalibrationStore(GAME, { storage: memoryStorage(true).storage });
		refused.begin();
		refused.save(CHECK, true);
		expect(refused.read(NO_HISTORY)).toBeUndefined();
		expect(new CalibrationStore(GAME).read(NO_HISTORY)).toBeUndefined();
	});
});

describe('CalibrationStore, calibrating again', () => {
	const DAY_MS = 24 * 60 * 60 * 1000;
	const ENGINE: StartChoice = {
		chooses: true,
		fresh: false,
		replays: false,
		from: 'high',
		ceiling: 'high',
	};

	/** A game that calibrated to `endedAt` on day 0, and a start of it at `day`. */
	function stored(endedAt: QualityPreset = 'medium') {
		const { items, storage } = memoryStorage();
		let day = 0;
		const store = () => new CalibrationStore(GAME, { storage, now: () => day * DAY_MS });
		store().save({ ...CHECK, endedAt }, true);
		/** A start on `on`, its plan, and its store. */
		const start = (on = day, choice: Partial<StartChoice> = {}) => {
			day = on;
			const at = store();
			const plan = at.plan(NO_HISTORY, undefined, { ...ENGINE, ...choice });
			return { plan, at, preset: plan.result?.check.endedAt };
		};
		return { items, start };
	}

	/** A calibration again in the start `at` that ends at `endedAt`. */
	function again(at: CalibrationStore, endedAt: QualityPreset) {
		at.begin();
		at.save({ ...CHECK, endedAt }, true);
		at.startLived();
	}

	it('calibrates again from the stored preset after lasting headroom, and can rise', () => {
		const { start } = stored();
		const first = start();
		expect([first.preset, first.plan.calibrates, first.plan.roomMs]).toEqual([
			'medium',
			false,
			RECALIBRATE_ROOM_MS,
		]);
		first.at.markRoom();
		const next = start();
		expect([next.preset, next.plan.calibrates]).toEqual(['medium', true]);
		// The sketch gets the ceiling, as at a first run, so it builds the other presets ahead.
		expect(calibrationStart(next.at, next.plan, true, 'high').calibrateTo).toBe('high');
		again(next.at, 'high');
		const after = start();
		// At the ceiling, play watches for no headroom, and the mark is gone.
		expect([after.preset, after.plan.calibrates, after.plan.roomMs]).toEqual([
			'high',
			false,
			undefined,
		]);
	});

	it('gives a start the render scale that play settled at with the same result', () => {
		const { start } = stored();
		const scale = () => start().plan.result?.scale;
		expect(scale()).toBeUndefined();
		// Another preset, such as the player's pick, says nothing of the stored one.
		start().at.markScale('low', 500);
		expect(scale()).toBeUndefined();
		start().at.markScale('medium', 650);
		expect(scale()).toBe(650);
		start().at.markScale('medium', 1000);
		expect(scale()).toBe(1000);
		// A lower scale takes its place, so one that a light menu settled at corrects itself.
		start().at.markScale('medium', 850);
		expect(scale()).toBe(850);
		// A new measurement gives a new first scale.
		start().at.markRoom();
		again(start().at, 'high');
		expect(scale()).toBeUndefined();
	});

	it('gives no settled render scale to a start after a crash, which runs a lower preset', () => {
		const { storage } = memoryStorage();
		const at = () => new CalibrationStore(GAME, { storage, page: 1 });
		at().save(CHECK, true);
		at().markScale('medium', 650);
		expect(at().read(NO_HISTORY)).toMatchObject({ crashes: 0, scale: 650 });
		const crashed = at().read({ crashed: 1, page: 1 });
		expect([crashed?.crashes, crashed?.scale]).toEqual([1, undefined]);
	});

	it("keeps the time of a climb's switch that froze past the limit as the slowest cold switch", () => {
		const overran: PresetCheck = {
			...CHECK,
			rounds: [round('low')],
			unfinished: true,
			times: {
				readingMs: 0,
				warmUpMs: 0,
				leftMs: 0,
				overrunMs: 1000,
				overranSwitch: { preset: 'medium', switchMs: 5000, pipelines: 10 },
			},
		};
		const { storage } = memoryStorage();
		const at = () => new CalibrationStore(GAME, { storage });
		calibrate(at(), overran);
		// Medium's build did not end, so it counts as no preset that the browser built.
		expect(at().plan(NO_HISTORY, undefined, ENGINE)).toMatchObject({
			calibrates: true,
			switches: { built: ['low'], times: { switchMs: 5000, pipelineMs: 500 } },
		});
	});

	it('hands a start that calibrates again or goes on the slowest stored switches', () => {
		// Medium's switch built 2 pipelines in 833 ms, and High's 20 in 1.5 s.
		const switched: PresetCheck = {
			...CHECK,
			rounds: [
				round('low'),
				{ ...round('medium'), switchMs: 833, pipelines: 2 },
				{ ...round('high', 20), switchMs: 1500, pipelines: 20 },
			],
		};
		const slowest = {
			built: ['low', 'medium', 'high'],
			times: { switchMs: 1500, pipelineMs: 416.5 },
		};
		const { storage } = memoryStorage();
		const at = () => new CalibrationStore(GAME, { storage });
		calibrate(at(), { ...switched, unfinished: true });
		expect(at().plan(NO_HISTORY, undefined, ENGINE)).toMatchObject({
			calibrates: true,
			switches: slowest,
		});
		// A start that calibrates again after lasting headroom gets them too.
		const ended = at();
		ended.begin();
		ended.save(switched, true);
		ended.startLived();
		expect(at().plan(NO_HISTORY, undefined, ENGINE).calibrates).toBe(false);
		at().markRoom();
		expect(at().plan(NO_HISTORY, undefined, ENGINE)).toMatchObject({
			calibrates: true,
			switches: slowest,
		});
	});

	it('keeps the slowest cold switches, which a cached switch never changes, for 30 days', () => {
		const times = (switchMs: number) => ({ switchMs, pipelineMs: switchMs / 10 });
		const { storage, items } = memoryStorage();
		let day = 0;
		const at = () => new CalibrationStore(GAME, { storage, now: () => day * DAY_MS });
		const plan = () => at().plan(NO_HISTORY, undefined, { ...ENGINE, ceiling: 'ultra' });
		const switched = (preset: 'high' | 'ultra', ms: number, endedAt: QualityPreset) =>
			({
				...CHECK,
				rounds: [
					round('low'),
					round('medium'),
					{ ...round(preset === 'ultra' ? 'high' : 'medium'), preset, switchMs: ms, pipelines: 10 },
				],
				endedAt,
			}) as PresetCheck;
		const calibrateAgain = (check: PresetCheck) => {
			at().markRoom();
			expect(plan().calibrates).toBe(true);
			const store = at();
			store.begin();
			store.save({ ...check, endedAt: 'medium' }, false);
			store.save(check, true);
			store.startLived();
		};
		// The first visit's switch to High built cold, at 800 ms for each pipeline, and High missed.
		at().save(switched('high', 8000, 'medium'), true);
		// The next switches to High find their pipelines cached: a quick one and a slow one change
		// nothing, since neither was cold.
		calibrateAgain(switched('high', 500, 'medium'));
		day = 3;
		calibrateAgain(switched('high', 12_000, 'high'));
		at().markRoom();
		expect(plan().switches).toEqual({ built: ['low', 'medium', 'high'], times: times(8000) });
		// The first switch to Ultra is cold, and its slower time raises them.
		calibrateAgain(switched('ultra', 15_000, 'high'));
		at().markRoom();
		const all: QualityPreset[] = ['low', 'medium', 'high', 'ultra'];
		expect(plan().switches).toEqual({ built: all, times: times(15_000) });
		// 30 days after they last rose, the times count as none. The built presets mirror the
		// browser's cache and stay, so a switch to one of them still sets no time.
		day = 3 + 30;
		at().markRoom();
		expect(plan()).toMatchObject({ calibrates: true });
		expect(plan().switches).toEqual({ built: all });
		calibrateAgain(switched('high', 3000, 'high'));
		at().markRoom();
		expect(plan().switches).toEqual({ built: all });
		// A damaged stored value counts as none.
		const key = 'null3d.calibration:webgpu:my-game';
		const kept = JSON.parse(items.get(key) as string);
		items.set(
			key,
			JSON.stringify({
				...kept,
				switches: {
					built: ['high', 'fast'],
					times: { pipelineMs: 'slow', switchMs: null, since: day * DAY_MS },
				},
			}),
		);
		expect(plan().switches).toEqual({ built: ['high'] });
		items.set(key, JSON.stringify({ ...kept, switches: { built: 'high', times: times(1000) } }));
		expect(plan().switches).toBeUndefined();
	});

	it("builds the calibration's whole part of the quality start that the page hands the sketch", () => {
		const { storage } = memoryStorage();
		const at = () => new CalibrationStore(GAME, { storage });
		// A first start calibrates up to the ceiling, with nothing stored to carry.
		const first = at();
		expect(
			calibrationStart(first, first.plan(NO_HISTORY, undefined, ENGINE), true, 'high'),
		).toEqual({
			calibrateTo: 'high',
		});
		calibrate(at(), {
			...UNFINISHED,
			rounds: [round('low'), { ...round('medium'), switchMs: 800, pipelines: 2 }],
		});
		const store = at();
		const plan = store.plan(NO_HISTORY, undefined, ENGINE);
		expect(plan.calibrates).toBe(true);
		expect(plan.switches).toBeDefined();
		expect(plan.resumes).toBeDefined();
		expect(calibrationStart(store, plan, true, 'ultra')).toEqual({
			calibrateTo: 'ultra',
			calibrationResumes: plan.resumes,
			calibrationSwitches: plan.switches,
		});
		// A start at the player's pick takes neither the run to go on from nor the switches.
		expect(calibrationStart(store, plan, false, 'ultra')).toEqual({ calibrateTo: 'ultra' });
		// A start that plays the stored preset calibrates nothing, and its play watches for headroom.
		const kept = { ...plan, calibrates: false, roomMs: RECALIBRATE_ROOM_MS };
		expect(calibrationStart(store, kept, true, 'ultra')).toEqual({ roomMs: RECALIBRATE_ROOM_MS });
		// A game whose scene never settled twice waits a shorter time for its load.
		const long = at();
		long.save(LOADED, true);
		long.save(LOADED, true);
		expect(long.loadsLong).toBe(true);
		expect(calibrationStart(long, { ...plan, calibrates: false }, true, 'ultra')).toEqual({
			calibrationLoadMs: CALIBRATION_SHORT_LOAD_MS,
		});
	});

	it('takes in only the new rounds of a run that goes on from an earlier one', () => {
		const { storage } = memoryStorage();
		let day = 0;
		const at = () => new CalibrationStore(GAME, { storage, now: () => day * DAY_MS });
		const plan = () => at().plan(NO_HISTORY, undefined, { ...ENGINE, ceiling: 'ultra' });
		// The earlier run switched to High cold, at 800 ms for each pipeline, and its time ended.
		const earlier: PresetCheck = {
			...UNFINISHED,
			rounds: [round('low'), { ...round('medium'), switchMs: 8000, pipelines: 10 }],
		};
		calibrate(at(), earlier);
		expect(plan().switches).toEqual({
			built: ['low', 'medium'],
			times: { switchMs: 8000, pipelineMs: 800 },
		});
		// Long after, the times have lapsed. The next run carries the earlier rounds, and its own
		// cold switch to High is quick: only that one counts.
		day = 31;
		expect(plan()).toMatchObject({ calibrates: true });
		expect(plan().switches).toEqual({ built: ['low', 'medium'] });
		const store = at();
		store.begin();
		const next: PresetCheck = {
			...earlier,
			rounds: [...earlier.rounds, { ...round('high'), switchMs: 2000, pipelines: 10 }],
			endedAt: 'high',
			unfinished: undefined,
		};
		store.save(next, true);
		store.startLived();
		store.markRoom();
		expect(plan().switches).toEqual({
			built: ['low', 'medium', 'high'],
			times: { switchMs: 2000, pipelineMs: 200 },
		});
	});

	describe("a climb's cold switch that froze past the limit", () => {
		const froze = (warm?: true): PresetCheck => ({
			...CHECK,
			rounds: [round('low')],
			endedAt: 'low',
			unfinished: true,
			times: {
				readingMs: 0,
				warmUpMs: 0,
				leftMs: 0,
				overrunMs: 1000,
				overranSwitch: { preset: 'medium', switchMs: 5000, pipelines: 10, ...(warm && { warm }) },
			},
		});
		const COLD = { switchMs: 5000, pipelineMs: 500 };
		const device = () => {
			const { storage } = memoryStorage();
			const clock = { day: 0 };
			const at = () => new CalibrationStore(GAME, { storage, now: () => clock.day * DAY_MS });
			return { at, clock, plan: () => at().plan(NO_HISTORY, undefined, ENGINE) };
		};

		it('gives the next calibration one warm retry, which measures Medium where it fits', () => {
			const { at, plan } = device();
			// The first freeze gives no result, and the next start calibrates again and may retry
			// Medium, whose build then comes from the browser's cache.
			expect(calibrate(at(), froze())).toBeUndefined();
			expect(plan()).toMatchObject({
				calibrates: true,
				switches: { built: ['low'], times: COLD, warm: 'medium' },
			});
			const retried: PresetCheck = {
				...CHECK,
				rounds: [round('low'), { ...round('medium'), switchMs: 400, pipelines: 0 }],
				endedAt: 'medium',
			};
			expect(calibrate(at(), retried)).toBe('medium');
			// Lasting headroom calibrates again: the retry is used up, and Medium is built.
			at().markRoom();
			expect(plan().switches?.warm).toBeUndefined();
			expect(plan().switches?.built).toEqual(['low', 'medium']);
		});

		it('holds Medium back after the warm retry froze too, with Low as no ceiling', () => {
			const { at, clock, plan } = device();
			expect(calibrate(at(), froze())).toBeUndefined();
			// The warm retry froze as well: the second unfinished run keeps Low, and the retry is gone.
			expect(calibrate(at(), froze(true))).toBe('low');
			const kept = plan();
			expect([kept.result?.check.endedAt, kept.calibrates, kept.roomMs]).toEqual([
				'low',
				false,
				RECALIBRATE_ROOM_MS,
			]);
			// Play watches for headroom at Low, and lasting headroom calibrates again from Low, with
			// Medium unbuilt and the frozen switch's time, so the climb tries Medium only where that
			// build and a round fit.
			at().markRoom();
			const again = plan();
			expect(again).toMatchObject({ calibrates: true, switches: { built: ['low'], times: COLD } });
			expect(again.switches?.warm).toBeUndefined();
			// Once the time has lapsed, the climb's estimate no longer holds Medium back.
			clock.day = 31;
			expect(plan()).toMatchObject({ calibrates: true, switches: { built: ['low'] } });
			expect(plan().switches?.times).toBeUndefined();
		});

		it('keeps the retry through a calibration that never switched to Medium', () => {
			const { at, plan } = device();
			calibrate(at(), froze());
			calibrate(at(), { ...CHECK, rounds: [round('low')], endedAt: 'low', unfinished: true });
			at().markRoom();
			expect(plan()).toMatchObject({ calibrates: true, switches: { warm: 'medium' } });
		});
	});

	it('never calibrates again without the mark while the result is young', () => {
		const { start } = stored();
		for (let k = 0; k < 3 * RECALIBRATE_STARTS; k++) expect(start().plan.calibrates).toBe(false);
	});

	it('watches for no headroom at a preset at the ceiling', () => {
		const { start } = stored('high');
		start().at.markRoom();
		expect([start().plan.calibrates, start().plan.roomMs]).toEqual([false, undefined]);
	});

	it('backs off after each calibration again that ends at the preset it began from', () => {
		const { start } = stored();
		const waits: (number | undefined)[] = [];
		for (let k = 0; k < RECALIBRATE_BACK_OFFS + 2; k++) {
			const watched = start();
			waits.push(watched.plan.roomMs);
			watched.at.markRoom();
			again(start().at, 'medium');
		}
		expect(waits).toEqual([1, 2, 4, 8, 16, 16].map((times) => times * RECALIBRATE_ROOM_MS));
		// A calibration again that moves the preset ends the back-off.
		start().at.markRoom();
		again(start().at, 'low');
		expect(start().plan.roomMs).toBe(RECALIBRATE_ROOM_MS);
	});

	it('keeps the stored preset, and backs off, when a calibration again gives no result', () => {
		const { start } = stored();
		start().at.markRoom();
		const dropped = start();
		dropped.at.begin();
		dropped.at.drop();
		expect([start().preset, start().plan.roomMs]).toEqual(['medium', 2 * RECALIBRATE_ROOM_MS]);
	});

	it('keeps the stored preset, and backs off, when a calibration again vanished and rested', () => {
		const { storage } = memoryStorage();
		let page = 100;
		const store = () => new CalibrationStore(GAME, { storage, page: ++page });
		new CalibrationStore(GAME, { storage }).save(LOW, true);
		const watched = store();
		watched.plan(NO_HISTORY, undefined, ENGINE);
		watched.markRoom();
		// The calibration again climbs from Low, holds Medium, and its page vanishes in High's trial.
		const trial = store();
		expect(trial.plan(NO_HISTORY, undefined, ENGINE).calibrates).toBe(true);
		trial.begin();
		trial.save(CHECK, false);
		const vanished = page;
		const after = store().plan({ crashed: 1, page: vanished }, undefined, ENGINE);
		expect(after.calibrates).toBe(false);
		// Each start rests until the rest is used up. Then Low stays, with its rounds alone, and the
		// next calibration again waits twice as long.
		let plan = store().plan(NO_HISTORY, undefined, ENGINE);
		for (let k = 0; k < 8 && plan.roomMs === undefined; k++)
			plan = store().plan(NO_HISTORY, undefined, ENGINE);
		expect(plan.result?.check.endedAt).toBe('low');
		expect(plan.result?.check.rounds.map((round) => round.preset)).toEqual(['low']);
		expect([plan.calibrates, plan.roomMs]).toEqual([false, 2 * RECALIBRATE_ROOM_MS]);
	});

	it('calibrates again once the result is old and enough starts ran it, and can move down', () => {
		const { start } = stored();
		const age = RECALIBRATE_AGE_MS / DAY_MS;
		// Many starts while the result is young, then one when it is old.
		for (let k = 1; k < RECALIBRATE_STARTS; k++) expect(start(1).plan.calibrates).toBe(false);
		const old = start(age);
		expect([old.preset, old.plan.calibrates]).toEqual(['medium', true]);
		expect(calibrationStart(old.at, old.plan, true, 'high').calibrateTo).toBe('high');
		again(old.at, 'low');
		// The new result's age and starts count from its calibration.
		for (let k = 1; k < RECALIBRATE_STARTS; k++) expect(start(2 * age).plan.calibrates).toBe(false);
		const due = start(2 * age);
		expect([due.preset, due.plan.calibrates]).toEqual(['low', true]);
		// It ends at Low again, so the next one waits twice as long, and twice as many starts.
		again(due.at, 'low');
		for (let k = 1; k < 2 * RECALIBRATE_STARTS; k++)
			expect(start(3 * age).plan.calibrates).toBe(false);
		expect(start(4 * age - 1).plan.calibrates).toBe(false);
		expect(start(4 * age).plan.calibrates).toBe(true);
	});

	it('gives an old result its age from the first start that reads it', () => {
		const { items, start } = stored();
		const key = 'null3d.calibration:webgpu:my-game';
		const { since: _since, starts: _starts, ...older } = JSON.parse(items.get(key) ?? '{}');
		items.set(key, JSON.stringify(older));
		const age = RECALIBRATE_AGE_MS / DAY_MS;
		for (let k = 0; k < RECALIBRATE_STARTS; k++) start(100);
		expect(start(100 + age - 1).plan.calibrates).toBe(false);
		expect(start(100 + age).plan.calibrates).toBe(true);
	});

	it('never calibrates a fixed preset, a replay or a start after a crash again', () => {
		const { start } = stored();
		start().at.markRoom();
		const age = RECALIBRATE_AGE_MS / DAY_MS;
		for (let k = 0; k < RECALIBRATE_STARTS; k++) start(age);
		for (const choice of [{ chooses: false }, { replays: true }]) {
			const { plan } = start(age, choice);
			expect([plan.calibrates, plan.roomMs]).toEqual([false, undefined]);
		}
		const { at } = start(age, { chooses: false });
		const crashed = at.plan({ crashed: 1, page: 1 }, undefined, ENGINE);
		expect([crashed.calibrates, crashed.roomMs]).toEqual([false, undefined]);
		expect(start(age).plan.calibrates).toBe(true);
	});
});
