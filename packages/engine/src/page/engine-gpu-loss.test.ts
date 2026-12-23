import { describe, expect, it } from 'bun:test';
import type { PresetCheck } from '../quality/check';
import { CalibrationProgress } from './calibration-progress';
import { CalibrationStore } from './calibration-store';
import { reportGpuLoss } from './engine';
import { NO_HISTORY } from './start-marker';

const GAME = 'my-game';
const KEY = `null3d.calibration:${GAME}`;

const round = (preset: 'low' | 'medium', fps = 60) => ({
	preset,
	presentedFps: fps,
	completedFps: fps,
});

const CHECK: PresetCheck = {
	from: 'low',
	targetFps: 60,
	rounds: [round('low'), round('medium')],
	reused: false,
	endedAt: 'medium',
};

function memoryStorage() {
	const items = new Map<string, string>();
	const storage = {
		getItem: (key: string) => items.get(key) ?? null,
		setItem: (key: string, value: string) => void items.set(key, value),
		removeItem: (key: string) => void items.delete(key),
	};
	return { items, storage: storage as unknown as Storage };
}

function settledStore(storage: Storage): CalibrationStore {
	const store = new CalibrationStore(GAME, { storage });
	store.begin();
	store.save({ ...CHECK, rounds: [round('low')], endedAt: 'low' }, false, 60);
	store.save(CHECK, true, 60);
	store.startLived();
	expect(store.settled).toBe(true);
	expect(store.read(NO_HISTORY)?.check.endedAt).toBe('medium');
	return store;
}

function progress() {
	return new CalibrationProgress(() => {}, undefined, {
		began: () => {},
		froze: () => {},
		ended: () => {},
	});
}

function report(
	store: CalibrationStore,
	calibration: CalibrationProgress,
	preset: 'low' | 'medium' = 'medium',
	readOldPieces = true,
) {
	let forgotten = 0;
	const failures: { message: string; gpu?: { preset: string } }[] = [];
	reportGpuLoss(
		{
			calibrationStore: store,
			calibration,
			preset,
			renderScale: () => 1,
			forgetWorkerProbe: () => {
				forgotten += 1;
			},
			onFailure: (error) => failures.push(error),
		},
		'the page',
		'lost',
		{
			cause: 'lost',
			losses: 1,
			...(readOldPieces ? { readOldPieces: true as const } : {}),
		},
	);
	return { failures, forgotten };
}

describe('a GPU loss that read old kept shaders', () => {
	it('clears a settled result and leaves the note during a late menu calibration', () => {
		const { items, storage } = memoryStorage();
		const store = settledStore(storage);
		const calibration = progress();
		// The menu's calibrate() reports at once that it waits for the scene.
		calibration.report(0, 5000, 'medium', true);
		expect(calibration.active).toBe(true);
		// The engine keeps its running preset while the stored result becomes no result.
		const preset = 'medium';
		const { failures, forgotten } = report(store, calibration, preset);
		calibration.end('medium');
		expect([forgotten, failures.length]).toEqual([1, 1]);
		expect(failures[0]?.message).toStartWith('E1302: the page lost its GPU: lost.');
		expect(failures[0]?.gpu?.preset).toBe('medium');
		expect(preset).toBe('medium');
		expect([store.settled, store.result, store.withoutStore]).toEqual([false, undefined, true]);
		const stored = JSON.parse(items.get(KEY) ?? '{}') as {
			endedAt?: string;
			withoutStore?: boolean;
		};
		expect([stored.endedAt, stored.withoutStore]).toEqual([undefined, true]);
	});

	it('keeps a settled result and writes no note after a play-time loss', () => {
		const { items, storage } = memoryStorage();
		const store = settledStore(storage);
		const calibration = progress();
		calibration.report(0, 5000, 'medium');
		calibration.end('medium');
		const before = items.get(KEY);
		const { failures } = report(store, calibration);
		expect(failures[0]?.gpu?.preset).toBe('medium');
		expect([store.settled, store.withoutStore]).toEqual([true, false]);
		expect(store.result?.endedAt).toBe('medium');
		expect(items.get(KEY)).toBe(before);
	});

	it('keeps a settled result during a calibration that did not read old pieces', () => {
		const { storage } = memoryStorage();
		const store = settledStore(storage);
		const calibration = progress();
		calibration.report(0, 5000, 'medium', true);
		report(store, calibration, 'medium', false);
		calibration.end('medium');
		expect([store.settled, store.withoutStore]).toEqual([true, false]);
		expect(store.result?.endedAt).toBe('medium');
	});
});
