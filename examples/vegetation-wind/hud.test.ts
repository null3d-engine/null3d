// The wind demo's control messages: a kind button picks gusts or sway, a slider's string becomes the
// wind's strength or the bearing, and the Hold button toggles still air.
import { describe, expect, test } from 'bun:test';
import { applyWindControl, blowWind, setGusts } from './hud';

/** The panel's state before any message arrives. */
const start = { kind: 'gusts', power: 7, bearing: 35, still: false } as const;

describe('the wind panel messages', () => {
	test('the kind buttons pick long gusts or a sway, and a repeat changes nothing', () => {
		expect(applyWindControl(start, 'kind', 'sway').kind).toBe('sway');
		expect(applyWindControl({ ...start, kind: 'sway' }, 'kind', 'gusts').kind).toBe('gusts');
		expect(applyWindControl(start, 'kind', 'gusts')).toBe(start);
		expect(applyWindControl(start, 'kind', 'storm')).toBe(start);
	});

	test('the strength slider sets the wind strength', () => {
		expect(applyWindControl(start, 'wind', '0').power).toBe(0);
		expect(applyWindControl(start, 'wind', '12').power).toBe(12);
		expect(applyWindControl(start, 'wind', '5.5').power).toBe(5.5);
	});

	test('the Hold button toggles still air, and the slider leaves it alone', () => {
		expect(applyWindControl(start, 'wind', 'still').still).toBe(true);
		expect(applyWindControl({ ...start, still: true }, 'wind', 'still').still).toBe(false);
		expect(applyWindControl({ ...start, still: true }, 'wind', '6').still).toBe(true);
	});

	test('the direction slider sets the bearing', () => {
		expect(applyWindControl(start, 'bearing', '0').bearing).toBe(0);
		expect(applyWindControl(start, 'bearing', '270').bearing).toBe(270);
	});

	test('the long gusts blow in Gusts with the slider’s strength, and stop in Sway or when held', () => {
		const sent: unknown[] = [];
		const wind = { setSurges: (surges: unknown) => sent.push(surges) };
		setGusts(wind, start);
		setGusts(wind, { ...start, kind: 'sway' });
		setGusts(wind, { ...start, still: true });
		expect(sent).toEqual([{ strength: 7 }, null, null]);
	});

	test('a light breeze holds the bearing between gusts, and a sway turns it', () => {
		const bases: [number, number][] = [];
		const wind = { setBase: (speed: number, heading: number) => bases.push([speed, heading]) };
		blowWind(wind, { ...start, bearing: 90 }, 10);
		blowWind(wind, { ...start, bearing: 90, kind: 'sway' }, 10);
		blowWind(wind, { ...start, still: true }, 10);
		expect(bases[0]?.[0]).toBeCloseTo(7 * 0.2, 9);
		expect(bases[0]?.[1]).toBeCloseTo(Math.PI / 2, 9);
		expect(bases[1]?.[1]).toBeCloseTo(Math.PI / 2 + 1.3, 9);
		expect(bases[2]?.[0]).toBe(0);
	});

	test('a message for another group answers the same state', () => {
		expect(applyWindControl(start, 'season', 'winter')).toBe(start);
		expect(applyWindControl(start, 'wind', 'a label')).toBe(start);
	});
});
