// The rainbow draws only where a real one can stand: when the view of a fall's spray can lie on one
// of the two rings about the point opposite the sun.
import { expect, test } from 'bun:test';
import { BOW, bowMeets } from './rainbow';

const radians = (degrees: number) => (degrees * Math.PI) / 180;

test('a fall shows its bow only near the two rings', () => {
	expect(bowMeets(radians(41.5), radians(1))).toBe(true);
	expect(bowMeets(radians(52), radians(1))).toBe(true);
	// Near the point opposite the sun, and toward the sun, there is none.
	expect(bowMeets(radians(10), radians(5))).toBe(false);
	expect(bowMeets(radians(120), radians(20))).toBe(false);
	// Wide spray round the middle of the rings reaches out to them.
	expect(bowMeets(radians(10), radians(40))).toBe(true);
});

test('red lies outside in the first ring and inside in the second, with the dark band between', () => {
	const [red, green, blue] = BOW.first;
	expect(red).toBeGreaterThan(green);
	expect(green).toBeGreaterThan(blue);
	expect(BOW.second[0]).toBeLessThan(BOW.second[1]);
	expect(BOW.second[1]).toBeLessThan(BOW.second[2]);
	expect(BOW.second[0] - 2 * BOW.secondWidth).toBeGreaterThan(red + 2 * BOW.firstWidth);
	expect(BOW.secondShare).toBeLessThan(0.5);
});
