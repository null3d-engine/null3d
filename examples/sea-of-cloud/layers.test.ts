import { expect, test } from 'bun:test';
import { gradeAt } from './layers';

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
