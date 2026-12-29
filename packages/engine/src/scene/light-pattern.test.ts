import { describe, expect, test } from 'bun:test';
import { readLampFile } from '../lamps/lamp-file';
import type { LightImagePixels, LightPattern } from './light-images';
import { patternOf, patternToward } from './light-pattern';
import type { Light } from './scene';

const RADIANS = Math.PI / 180;
const steps = (to: number, step: number) =>
	Array.from({ length: to / step + 1 }, (_, k) => k * step);

/**
 * The strength of a lamp that no turn and no mirror maps onto itself: it throws most of its light
 * down and toward the horizontal angle 60, and little up.
 */
const strength = (v: number, h: number) =>
	(1 + Math.cos(v * RADIANS) * 0.6) *
	(1 + 0.7 * Math.sin(v * RADIANS) * Math.cos((h - 60) * RADIANS));

function lamp() {
	const vertical = steps(180, 5);
	const horizontal = steps(360, 10);
	return readLampFile(
		[
			'IESNA:LM-63-2002',
			'TILT=NONE',
			`1 -1 1 ${vertical.length} ${horizontal.length} 1 2 0 0 0`,
			'1 1 20',
			vertical.join(' '),
			horizontal.join(' '),
			...horizontal.map((h) => vertical.map((v) => strength(v, h).toFixed(6)).join(' ')),
		].join('\n'),
	);
}

type Vec3 = [number, number, number];
/** The light's own +X, +Y and -Z axes. */
type Axes = { right: Vec3; up: Vec3; ahead: Vec3 };
const HANGING: Axes = { right: [1, 0, 0], up: [0, 1, 0], ahead: [0, 0, -1] };
/** Turned a quarter about Y, counterclockwise as seen from above. */
const TURNED: Axes = { right: [0, 0, -1], up: [0, 1, 0], ahead: [-1, 0, 0] };
/** Tipped forward about X, so that its straight down points at -Z turned up. */
const TIPPED: Axes = { right: [1, 0, 0], up: [0, 0.6, 0.8], ahead: [0, 0.8, -0.6] };

describe("a lamp's pattern on the CPU", () => {
	test.each([
		['hangs', HANGING],
		['is turned', TURNED],
		['is tipped', TIPPED],
	] as [string, Axes][])(
		"gives the file's strength in every direction for a light that %s",
		(_, axes) => {
			const { pattern, peak } = lamp();
			const out = new Float32Array(3);
			let worst = 0;
			for (let v = 0; v <= 180; v += 7.5)
				for (let h = 0; h < 360; h += 11) {
					// The file's angles run up from straight down, and counterclockwise from ahead as seen
					// from above. A length that is not 1 must not matter.
					const flat = 3 * Math.sin(v * RADIANS);
					const [ahead, left, down] = [
						flat * Math.cos(h * RADIANS),
						flat * Math.sin(h * RADIANS),
						3 * Math.cos(v * RADIANS),
					];
					const at = (k: 0 | 1 | 2) =>
						axes.ahead[k] * ahead - axes.right[k] * left - axes.up[k] * down;
					patternToward(pattern, axes.ahead, axes.up, at(0), at(1), at(2), out);
					worst = Math.max(worst, Math.abs((out[0] as number) - strength(v, h) / peak));
					expect(out[1]).toBe(out[0] as number);
					expect(out[2]).toBe(out[0] as number);
				}
			expect(worst).toBeLessThan(0.01);
		},
	);

	test('is the pattern that the light shows now, or the one that it waits for', () => {
		const shown = lamp().pattern;
		const next: LightPattern = { ...shown };
		const flat: LightImagePixels = { width: 1, height: 1, data: new Uint8Array(4) };
		const light = (pattern: LightPattern | null, pendingImage: LightImagePixels | null) =>
			patternOf({ pattern, pendingImage } as Light);
		expect(light(null, null)).toBeNull();
		expect(light(shown, null)).toBe(shown);
		expect(light(shown, next)).toBe(next);
		expect(light(null, flat)).toBeNull();
	});
});
