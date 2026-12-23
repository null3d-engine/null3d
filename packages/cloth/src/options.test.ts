// A wrong option stops the call with an error that names the option and says what it takes.
import { expect, test } from 'bun:test';
import { checkOptions, type Rules } from './options';

const RULES: Rules = { at: 'places', size: 'size', through: 'share', edge: 'edge' };
const check = (options: object) => () => checkOptions('flag', options, RULES, ['at']);

test('takes options that fit their rules, and an option left undefined', () => {
	expect(check({ at: [0, 1, 2], size: [1, 2], through: 0.5, edge: 'straight' })).not.toThrow();
	expect(
		check({
			at: [
				[0, 1, 2],
				[3, 4, 5],
			],
			size: undefined,
		}),
	).not.toThrow();
});

test('names an option that the call does not have', () => {
	expect(check({ at: [0, 1, 2], colour: 'red' })).toThrow('flag() has no option "colour"');
});

test('names an option with a value that it cannot use', () => {
	expect(check({ at: [0, 1, 2], through: 2 })).toThrow('got 2 for "through"');
	expect(check({ at: [0, Number.NaN, 2] })).toThrow('"at"');
	expect(check({ at: [0, 1, 2], edge: 'round' })).toThrow('"scalloped" or "straight"');
});

test('names an option that the call needs', () => {
	expect(check({ size: [1, 1] })).toThrow('needs the option "at"');
});
