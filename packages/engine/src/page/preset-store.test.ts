import { describe, expect, it } from 'bun:test';
import type { PresetCheck } from '../quality/check';
import { checkedPreset, isCheck, readPresetChoice, savePresetChoice } from './preset-store';

const SKETCH = 'https://example.com/game/';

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

describe('checkedPreset', () => {
	const rounds = [
		{ preset: 'low', presentedFps: 60, completedFps: 60 },
		{ preset: 'medium', presentedFps: 41, completedFps: 40 },
	] as const;
	it('gives the preset that the calibration recorded, though its last round missed', () => {
		expect(checkedPreset({ from: 'low', rounds: [...rounds], endedAt: 'low' })).toBe('low');
	});

	it("gives the last round's preset without a record, and the first preset without rounds", () => {
		expect(checkedPreset({ from: 'low', rounds: [...rounds] })).toBe('medium');
		expect(checkedPreset({ from: 'high', rounds: [] })).toBe('high');
	});
});

describe('isCheck', () => {
	const check: PresetCheck = {
		from: 'low',
		targetFps: 60,
		rounds: [{ preset: 'low', presentedFps: 60, completedFps: 60 }],
		reused: false,
		endedAt: 'low',
	};
	it('takes a result with rounds, and nothing else', () => {
		expect(isCheck(check)).toBe(true);
		expect(isCheck({ ...check, rounds: [] })).toBe(false);
		expect(isCheck({ ...check, endedAt: 'epic' })).toBe(false);
		expect(isCheck({ ...check, rounds: [{ preset: 'low' }] })).toBe(false);
		expect(isCheck(null)).toBe(false);
	});
});

describe('the preset that a player picked', () => {
	it('keeps one choice for each game, and reads it back', () => {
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
