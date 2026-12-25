import { describe, expect, test } from 'bun:test';
import { checkRules, phoneProblems, type Reading, SECONDS } from '../native/sound-rules.ts';

const RATE = 48_000;

/** A minute of readings: all silent for the control, or the sound scene with the ear filters. */
function readings(silent: boolean): Reading[] {
	return Array.from({ length: SECONDS }, (_, i) => ({
		second: i + 1,
		silent,
		frames: RATE,
		silentFrames: silent ? RATE : 0,
		peak: silent ? 0 : 0.5,
		underruns: 0,
		running: true,
		hrtf: !silent,
	}));
}

describe('the rules of a phone sound run', () => {
	test('a silent control with no ear filters has no problems', () => {
		const silent = readings(true);
		expect(silent.every((reading) => !reading.hrtf)).toBe(true);
		expect(phoneProblems(silent, '', true)).toEqual([]);
	});

	test('a normal reading without the ear filters after 5 seconds fails', () => {
		const normal = readings(false);
		expect(phoneProblems(normal, '', false)).toEqual([]);
		const plain = normal.map((reading) =>
			reading.second === SECONDS / 2 + 1 ? { ...reading, hrtf: false } : reading,
		);
		expect(phoneProblems(plain, '', false)).toEqual(['1 reading ran without the ear filters']);
	});

	test('an equal-power reading is still refused by the controls', () => {
		const refused = checkRules(readings(false), '');
		expect(refused).toContain('equal-power panning');
		expect(refused).toHaveLength(6);
	});
});
