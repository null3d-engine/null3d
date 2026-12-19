import { expect, test } from 'bun:test';
import { roundToHalf } from './half';

test('rounding to half precision gives what Math.f16round gives', () => {
	const values = [0, 1e-9, 1.2, 0.1, 4.5, 65_504, 65_519, 65_520, 1e9, Number.POSITIVE_INFINITY];
	// Every place where the step changes, and the numbers halfway between two steps.
	for (let exponent = -26; exponent <= 16; exponent++)
		for (const share of [1, 1 + 2 ** -11, 1 + 3 * 2 ** -11, 2 - 2 ** -11, 2 - 2 ** -40])
			values.push(share * 2 ** exponent);
	// A fixed walk over the whole range.
	for (let i = 1; i <= 20_000; i++) values.push(2 ** (((i * 0.618) % 1) * 44 - 27));
	for (const value of values)
		for (const signed of [value, -value])
			if (!Object.is(roundToHalf(signed), Math.f16round(signed)))
				throw new Error(`${signed} gives ${roundToHalf(signed)}, not ${Math.f16round(signed)}`);
	expect(roundToHalf(Number.NaN)).toBeNaN();
});
