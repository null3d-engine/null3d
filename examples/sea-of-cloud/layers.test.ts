import { expect, test } from 'bun:test';
import { cloudRenderScale, gradeAt, LOWEST_RENDER_SCALE } from './layers';

/** A color's channels as a grade takes them: the hex channels, from 0 to 1. */
const tint = (r: number, g: number, b: number) => [r / 255, g / 255, b / 255];

test("the grade's tints are the display colors of the day's and the night's looks", () => {
	expect(gradeAt(0).splitToning).toMatchObject({
		shadows: tint(0x8a, 0x90, 0xb0),
		highlights: tint(0xff, 0xd8, 0xa8),
	});
	expect(gradeAt(1).splitToning).toMatchObject({
		shadows: tint(0x6a, 0x74, 0x88),
		highlights: tint(0xc8, 0xd8, 0xff),
	});
});

test('the scene keeps its pixel budget as the canvas grows, and a small canvas draws whole', () => {
	const pixels = 360_000;
	const small = { width: 320, height: 180, pixelRatio: 1 };
	expect(cloudRenderScale(small, pixels)).toBe(1);
	// A canvas at twice the budget's pixels draws at half the scale each way, within its rounding.
	const full = cloudRenderScale({ width: 1600, height: 900, pixelRatio: 1 }, pixels);
	expect(full).toBeCloseTo(0.5, 2);
	expect(1600 * 900 * full * full).toBeCloseTo(pixels, -3);
	// The pixel ratio counts the device pixels the engine draws.
	expect(cloudRenderScale({ width: 800, height: 450, pixelRatio: 2 }, pixels)).toBeCloseTo(full, 5);
	// No canvas draws below the lowest scale.
	expect(cloudRenderScale({ width: 8000, height: 4500, pixelRatio: 2 }, pixels)).toBe(
		LOWEST_RENDER_SCALE,
	);
});
