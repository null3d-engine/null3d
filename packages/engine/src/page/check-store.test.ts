import { describe, expect, it } from 'bun:test';
import type { PresetCheck } from '../quality/check';
import type { CapabilityReport } from './capabilities';
import {
	CheckStore,
	checkConditions,
	checkEnded,
	checkedPreset,
	readPresetChoice,
	reusableCheck,
	STORED_CHECK_AREA_RATIO,
	STORED_CHECK_MS,
	savePresetChoice,
} from './check-store';

const SKETCH = 'https://example.com/sketch.js';
const NOW = Date.UTC(2026, 9, 3);
const AREA = 1024 * 768;

/** A check that lowered High to Medium against the highest target. */
const CHECK: PresetCheck = {
	from: 'high',
	targetFps: 60,
	rounds: [
		{ preset: 'high', presentedFps: 41.5, completedFps: 40.2 },
		{ preset: 'medium', presentedFps: 60, completedFps: 59.8 },
	],
	reused: false,
};

/** A check that held High against the highest target. */
const HELD: PresetCheck = {
	from: 'high',
	targetFps: 60,
	rounds: [{ preset: 'high', presentedFps: 60, completedFps: 60 }],
	reused: false,
};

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

/** The parts of a capability report that the conditions read, on a desktop with one GPU. */
function report(change: Partial<CapabilityReport> = {}): CapabilityReport {
	return {
		coarsePointer: false,
		screenMinEdge: 1080,
		deviceMemoryGB: 8,
		devicePixelRatio: 2,
		hardwareConcurrency: 12,
		webgpu: {
			adapterInfo: { vendor: 'apple', architecture: 'metal-3', device: '', description: '' },
			features: ['float32-filterable'],
			limits: { maxTextureDimension2D: 16384 },
			preferredCanvasFormat: 'bgra8unorm',
			directDraws: false,
		},
		webgl2: {
			renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M5 Max)',
			extensions: { EXT_color_buffer_float: true },
			maxSamples: 4,
			maxTextureSize: 16384,
			floatRenderTargets: null,
		},
		...change,
	} as CapabilityReport;
}

const CONDITIONS = checkConditions(report(), 'webgpu', 'high', undefined, 60);

/** A store for a start under `conditions`, with a canvas of `area`, in `storage`. */
const store = (
	storage: Storage,
	conditions = CONDITIONS,
	area = AREA,
	runId = 'run-a',
	startedAt = NOW,
) => new CheckStore(SKETCH, conditions, area, storage, runId, startedAt);

describe('CheckStore', () => {
	it('gives a later start a result that held its preset, marked as reused', () => {
		const { storage } = memoryStorage();
		expect(store(storage).read(NOW)).toBeUndefined();
		store(storage).save(HELD, 60, NOW);
		expect(store(storage, CONDITIONS, AREA, 'run-b', NOW + 1000).read(NOW + 1000)).toEqual({
			...HELD,
			reused: true,
		});
	});

	it('measures a lowered preset again before it stores it for a week', () => {
		const { storage } = memoryStorage();
		store(storage).save(CHECK, 60, NOW);
		// The first lowering is a hint; a start measures the preset itself.
		expect(store(storage, CONDITIONS, AREA, 'run-b', NOW + 1000).read(NOW + 1000)).toBeUndefined();
		// A second start that measures the same lowering confirms it.
		store(storage, CONDITIONS, AREA, 'run-b', NOW + 1000).save(CHECK, 60, NOW + 2000);
		expect(store(storage, CONDITIONS, AREA, 'run-c', NOW + 3000).read(NOW + 3000)).toEqual({
			...CHECK,
			reused: true,
		});
	});

	it('does not confirm a lowering that the same start wrote', () => {
		const { storage } = memoryStorage();
		store(storage).save(CHECK, 60, NOW);
		store(storage).save(CHECK, 60, NOW + 500);
		expect(store(storage, CONDITIONS, AREA, 'run-b', NOW + 1000).read(NOW + 1000)).toBeUndefined();
	});

	it('takes a held result over an unconfirmed lowering', () => {
		const { storage } = memoryStorage();
		store(storage).save(CHECK, 60, NOW);
		store(storage, CONDITIONS, AREA, 'run-b', NOW + 1000).save(HELD, 60, NOW + 2000);
		expect(store(storage, CONDITIONS, AREA, 'run-c', NOW + 3000).read(NOW + 3000)).toEqual({
			...HELD,
			reused: true,
		});
	});

	it('measures again after a lowering that a second start did not repeat', () => {
		const { storage } = memoryStorage();
		const low: PresetCheck = {
			...CHECK,
			rounds: [
				{ preset: 'high', presentedFps: 12, completedFps: 12 },
				{ preset: 'low', presentedFps: 45, completedFps: 45 },
			],
		};
		store(storage).save(CHECK, 60, NOW);
		store(storage, CONDITIONS, AREA, 'run-b', NOW + 1000).save(low, 60, NOW + 2000);
		expect(store(storage, CONDITIONS, AREA, 'run-c', NOW + 3000).read(NOW + 3000)).toBeUndefined();
	});

	it('keeps one result for each sketch', () => {
		const { storage } = memoryStorage();
		store(storage).save(HELD, 60, NOW);
		expect(new CheckStore(`${SKETCH}?n=2`, CONDITIONS, AREA, storage).read(NOW)).toBeUndefined();
	});

	it('stores no result that a start reused, and none against a lowered target', () => {
		const { items, storage } = memoryStorage();
		store(storage).save({ ...HELD, reused: true }, 60, NOW);
		store(storage).save({ ...HELD, targetFps: 30 }, 60, NOW);
		expect(items.size).toBe(0);
		// A frame rate cap lowers the highest target with it.
		store(storage).save({ ...HELD, targetFps: 30 }, 30, NOW);
		expect(items.size).toBe(1);
	});

	it("stores a check of the display's full rate from 60 frames a second up", () => {
		const { items, storage } = memoryStorage();
		const display = Number.POSITIVE_INFINITY;
		const conditions = checkConditions(report(), 'webgpu', 'high', undefined, display);
		store(storage, conditions).save({ ...HELD, targetFps: 30 }, display, NOW);
		expect(items.size).toBe(0);
		const at120: PresetCheck = {
			...HELD,
			targetFps: 120,
			rounds: [{ preset: 'high', presentedFps: 120, completedFps: 120 }],
		};
		store(storage, conditions).save(at120, display, NOW);
		expect(store(storage, conditions).read(NOW)?.targetFps).toBe(120);
		// A start that defends another rate measures again.
		expect(store(storage).read(NOW)).toBeUndefined();
	});

	it('stores and reads nothing for a canvas without an area', () => {
		const { items, storage } = memoryStorage();
		store(storage, CONDITIONS, 0).save(HELD, 60, NOW);
		expect(items.size).toBe(0);
		store(storage).save(HELD, 60, NOW);
		expect(store(storage, CONDITIONS, 0).read(NOW)).toBeUndefined();
	});

	it('counts storage that the browser refuses as empty', () => {
		const { storage } = memoryStorage(true);
		expect(() => store(storage).save(HELD, 60, NOW)).not.toThrow();
		expect(store(storage).read(NOW)).toBeUndefined();
		expect(new CheckStore(SKETCH, CONDITIONS, AREA, undefined).read(NOW)).toBeUndefined();
	});
});

describe('a lowering that takes more than one step', () => {
	/** The rounds that a start reports at each lowering, and once Low holds. */
	const FIRST: PresetCheck = {
		from: 'high',
		targetFps: 60,
		rounds: [{ preset: 'high', presentedFps: 41.5, completedFps: 40.2 }],
		reused: false,
	};
	const SECOND: PresetCheck = {
		...FIRST,
		rounds: [...FIRST.rounds, { preset: 'medium', presentedFps: 34.1, completedFps: 34.5 }],
	};
	const ENDED: PresetCheck = {
		...SECOND,
		rounds: [...SECOND.rounds, { preset: 'low', presentedFps: 49.9, completedFps: 49.8 }],
	};

	/** Runs one start that lowers High to Medium to Low, saving at each lowering and once Low holds. */
	const descend = (storage: Storage, runId: string, startedAt: number) => {
		const start = store(storage, CONDITIONS, AREA, runId, startedAt);
		for (const [step, check] of [FIRST, SECOND, ENDED].entries())
			start.save(check, 60, startedAt + (step + 1) * 1000);
	};

	it('confirms the final preset when a second start descends the same way', () => {
		const { storage } = memoryStorage();
		descend(storage, 'run-a', NOW);
		// The first descent is a hint, so the next start checks from the preset the device hints.
		expect(store(storage, CONDITIONS, AREA, 'run-b', NOW + 4000).read(NOW + 4000)).toBeUndefined();
		descend(storage, 'run-b', NOW + 4000);
		expect(store(storage, CONDITIONS, AREA, 'run-c', NOW + 8000).read(NOW + 8000)).toEqual({
			...ENDED,
			reused: true,
		});
	});

	it('does not confirm the final preset when a second start ends elsewhere', () => {
		const { storage } = memoryStorage();
		descend(storage, 'run-a', NOW);
		const start = store(storage, CONDITIONS, AREA, 'run-b', NOW + 4000);
		start.save(FIRST, 60, NOW + 5000);
		start.save(
			{
				...FIRST,
				rounds: [...FIRST.rounds, { preset: 'medium', presentedFps: 60, completedFps: 60 }],
			},
			60,
			NOW + 6000,
		);
		expect(store(storage, CONDITIONS, AREA, 'run-c', NOW + 8000).read(NOW + 8000)).toBeUndefined();
	});
});

describe('a check that has not ended', () => {
	/** The rounds of the check above when the page closed during its Medium round. */
	const SO_FAR: PresetCheck = { ...CHECK, rounds: CHECK.rounds.slice(0, 1) };

	it('ends at a round that holds the target, or at Low', () => {
		expect(checkEnded(CHECK)).toBe(true);
		expect(checkEnded(SO_FAR)).toBe(false);
		const low = { preset: 'low', presentedFps: 20, completedFps: 20 } as const;
		expect(checkEnded({ ...CHECK, rounds: [...SO_FAR.rounds, { ...low, preset: 'medium' }] })).toBe(
			false,
		);
		expect(checkEnded({ ...CHECK, rounds: [...SO_FAR.rounds, low] })).toBe(true);
	});

	it('leaves the engine at the preset that it lowered to', () => {
		expect(checkedPreset(CHECK)).toBe('medium');
		expect(checkedPreset(SO_FAR)).toBe('medium');
		expect(checkedPreset({ ...SO_FAR, rounds: [] })).toBe('high');
	});

	it('keeps its rounds for a later start, once a second start confirms the lowering', () => {
		const { storage } = memoryStorage();
		store(storage).save(SO_FAR, 60, NOW);
		expect(store(storage, CONDITIONS, AREA, 'run-b', NOW + 1000).read(NOW + 1000)).toBeUndefined();
		store(storage, CONDITIONS, AREA, 'run-b', NOW + 1000).save(SO_FAR, 60, NOW + 2000);
		expect(store(storage, CONDITIONS, AREA, 'run-c', NOW + 3000).read(NOW + 3000)).toEqual({
			...SO_FAR,
			reused: true,
		});
		store(storage, CONDITIONS, AREA, 'run-c', NOW + 3000).save(CHECK, 60, NOW + 4000);
		expect(store(storage, CONDITIONS, AREA, 'run-d', NOW + 5000).read(NOW + 5000)).toEqual({
			...CHECK,
			reused: true,
		});
	});

	it('gives a stored check without a tier, whatever the stored text holds', () => {
		const { items, storage } = memoryStorage();
		const atLow: PresetCheck = {
			from: 'medium',
			targetFps: 60,
			rounds: [
				{ preset: 'medium', presentedFps: 4, completedFps: 4 },
				{ preset: 'low', presentedFps: 9, completedFps: 9 },
			],
			reused: false,
		};
		store(storage).save(atLow, 60, NOW);
		store(storage, CONDITIONS, AREA, 'run-b', NOW + 1000).save(atLow, 60, NOW + 2000);
		expect(checkEnded(atLow)).toBe(true);
		// A field that an earlier build stored changes no other part of the check.
		const [key, text] = [...items][0] as [string, string];
		const stored = JSON.parse(text);
		stored.check.lowest = true;
		items.set(key, JSON.stringify(stored));
		expect(store(storage, CONDITIONS, AREA, 'run-c', NOW + 3000).read(NOW + 3000)).toEqual({
			...atLow,
			reused: true,
		});
	});

	it('leaves the engine one step lower after a round that missed, however far below', () => {
		const far: PresetCheck = {
			...SO_FAR,
			rounds: [{ preset: 'high', presentedFps: 9, completedFps: 9 }],
		};
		expect(checkedPreset(far)).toBe('medium');
	});

	it('keeps no rounds measured against a lowered target', () => {
		const { items, storage } = memoryStorage();
		store(storage).save({ ...SO_FAR, targetFps: 30 }, 60, NOW);
		expect(items.size).toBe(0);
	});
});

describe('a trial that the check took back', () => {
	/** High lowered to Medium, whose rate gained too little, so the check took High back. */
	const REVERTED: PresetCheck = {
		from: 'high',
		targetFps: 60,
		rounds: [
			{ preset: 'high', presentedFps: 40, completedFps: 40 },
			{ preset: 'medium', presentedFps: 41, completedFps: 41 },
		],
		reused: false,
		endedAt: 'high',
	};

	it('ends at the preset that the check recorded, though its last round missed', () => {
		expect(checkEnded(REVERTED)).toBe(true);
		expect(checkedPreset(REVERTED)).toBe('high');
	});

	it('stores the held start preset at once, so the next start runs it', () => {
		const { storage } = memoryStorage();
		store(storage).save(REVERTED, 60, NOW);
		expect(store(storage, CONDITIONS, AREA, 'run-b', NOW + 1000).read(NOW + 1000)).toEqual({
			...REVERTED,
			reused: true,
		});
	});

	it('stores a heavier preset that an upward trial kept at once', () => {
		const raised: PresetCheck = {
			from: 'high',
			targetFps: 60,
			rounds: [
				{ preset: 'high', presentedFps: 60, completedFps: 60 },
				{ preset: 'ultra', presentedFps: 60, completedFps: 60 },
			],
			reused: false,
			endedAt: 'ultra',
		};
		const { storage } = memoryStorage();
		store(storage).save(raised, 60, NOW);
		expect(checkedPreset(raised)).toBe('ultra');
		expect(store(storage, CONDITIONS, AREA, 'run-b', NOW + 1000).read(NOW + 1000)).toEqual({
			...raised,
			reused: true,
		});
	});
});

describe('the preset that a visitor picked', () => {
	it('keeps one choice for each sketch, and reads it back', () => {
		const { storage } = memoryStorage();
		expect(readPresetChoice(SKETCH, storage)).toBeUndefined();
		savePresetChoice(SKETCH, 'high', storage);
		expect(readPresetChoice(SKETCH, storage)).toBe('high');
		expect(readPresetChoice(`${SKETCH}?n=2`, storage)).toBeUndefined();
		savePresetChoice(SKETCH, 'low', storage);
		expect(readPresetChoice(SKETCH, storage)).toBe('low');
		// The engine chooses again.
		savePresetChoice(SKETCH, 'auto', storage);
		expect(readPresetChoice(SKETCH, storage)).toBeUndefined();
	});

	it('counts storage that the browser refuses, or text that is no preset, as no choice', () => {
		const { items, storage } = memoryStorage(true);
		expect(() => savePresetChoice(SKETCH, 'high', storage)).not.toThrow();
		expect(readPresetChoice(SKETCH, storage)).toBeUndefined();
		const open = memoryStorage();
		open.storage.setItem(`null3d.preset:${SKETCH}`, 'epic');
		expect(readPresetChoice(SKETCH, open.storage)).toBeUndefined();
		expect(items.size).toBe(0);
	});
});

describe('reusableCheck', () => {
	const stored = (change: object = {}) =>
		JSON.stringify({
			conditions: CONDITIONS,
			area: AREA,
			savedAt: NOW,
			runId: 'run-a',
			confirmed: true,
			check: CHECK,
			...change,
		});

	it('applies only when a second start confirmed the lowering', () => {
		expect(reusableCheck(stored(), CONDITIONS, AREA, NOW)).toBeDefined();
		expect(reusableCheck(stored({ confirmed: false }), CONDITIONS, AREA, NOW)).toBeUndefined();
		expect(reusableCheck(stored({ runId: undefined }), CONDITIONS, AREA, NOW)).toBeUndefined();
	});

	it('applies for a week after the check', () => {
		expect(reusableCheck(stored(), CONDITIONS, AREA, NOW + STORED_CHECK_MS - 1)).toBeDefined();
		expect(reusableCheck(stored(), CONDITIONS, AREA, NOW + STORED_CHECK_MS)).toBeUndefined();
		// A clock that went back cannot date the result.
		expect(reusableCheck(stored(), CONDITIONS, AREA, NOW - 1)).toBeUndefined();
	});

	it('applies to a canvas close to the measured size only', () => {
		const inside = STORED_CHECK_AREA_RATIO * 0.99;
		const outside = STORED_CHECK_AREA_RATIO * 1.01;
		expect(reusableCheck(stored(), CONDITIONS, AREA * inside, NOW)).toBeDefined();
		expect(reusableCheck(stored(), CONDITIONS, AREA / inside, NOW)).toBeDefined();
		expect(reusableCheck(stored(), CONDITIONS, AREA * outside, NOW)).toBeUndefined();
		expect(reusableCheck(stored(), CONDITIONS, AREA / outside, NOW)).toBeUndefined();
	});

	it('applies under the same conditions only', () => {
		const other = checkConditions(report(), 'webgpu', 'medium', undefined, 60);
		expect(reusableCheck(stored(), other, AREA, NOW)).toBeUndefined();
	});

	it('ignores text that is not a stored check', () => {
		for (const text of [
			null,
			'',
			'{',
			'null',
			'[]',
			stored({ area: '1' }),
			stored({ confirmed: undefined }),
			stored({ runId: undefined }),
			stored({ check: { ...CHECK, rounds: [] } }),
			stored({ check: { ...CHECK, from: 'epic' } }),
			stored({ check: { ...CHECK, rounds: [{ preset: 'low', presentedFps: '60' }] } }),
		])
			expect(reusableCheck(text, CONDITIONS, AREA, NOW)).toBeUndefined();
	});
});

describe('checkConditions', () => {
	it('changes with the GPU path, the start preset, the frame rate cap, the target and the device', () => {
		const variants = [
			checkConditions(report(), 'webgl2', 'high', undefined, 60),
			checkConditions(report(), 'webgpu', 'medium', undefined, 60),
			checkConditions(report(), 'webgpu', 'high', 30, 60),
			checkConditions(report(), 'webgpu', 'high', undefined, 120),
			checkConditions(report(), 'webgpu', 'high', undefined, Number.POSITIVE_INFINITY),
			checkConditions(report({ devicePixelRatio: 1 }), 'webgpu', 'high', undefined, 60),
			checkConditions(report({ screenMinEdge: 1440 }), 'webgpu', 'high', undefined, 60),
			checkConditions(
				report({ webgpu: { ...report().webgpu, adapterInfo: null } }),
				'webgpu',
				'high',
				undefined,
				60,
			),
		];
		expect(new Set([CONDITIONS, ...variants]).size).toBe(variants.length + 1);
	});

	it("reads only the GPU path's own report", () => {
		const otherWebgl2 = report({ webgl2: { ...report().webgl2, renderer: 'another GPU' } });
		expect(checkConditions(otherWebgl2, 'webgpu', 'high', undefined, 60)).toBe(CONDITIONS);
		expect(checkConditions(otherWebgl2, 'webgl2', 'high', undefined, 60)).not.toBe(
			checkConditions(report(), 'webgl2', 'high', undefined, 60),
		);
	});
});
