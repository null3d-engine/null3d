// A wrong option stops the call with an error that names the option and says what it takes.
import { expect, test } from 'bun:test';
import { checkMove, checkOptions, type Rules } from './options';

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

test('takes the colors that the engine takes, and names a list with any other', () => {
	const colors = (value: unknown) => () =>
		checkOptions('flag', { colors: value }, { colors: 'colors' }, []);
	expect(colors(['#fff', '#4a8cff', 0x4a8cff, [1, 0.5, 0]])).not.toThrow();
	expect(colors(['red', 'white'])).toThrow('for "colors"');
	expect(colors([])).toThrow('for "colors"');
});

test('takes whole counts alone, and only a real camera and a real wind', () => {
	const option = (rule: Rules[string], value: unknown) => () =>
		checkOptions('call', { own: value }, { own: rule }, []);
	expect(option('count', 3)).not.toThrow();
	expect(option('count', 2.5)).toThrow('a whole number above 0');
	expect(option('camera', { getWorldMatrix: () => {} })).not.toThrow();
	expect(option('camera', 'main')).toThrow('a camera');
	expect(option('wind', { field: { air: {} } })).not.toThrow();
	expect(option('wind', {})).toThrow("the wind add-on's wind");
});

test('names an anchor of a move that it cannot use', () => {
	const move = (to: unknown) => () =>
		checkMove('flag move', to as object, { at: 'place', heading: 'finite' });
	expect(move({ at: [0, 1, 2] })).not.toThrow();
	expect(move({ at: [0, 1, 2], heading: -1 })).not.toThrow();
	expect(move({ at: [Number.NaN, 0, 0] })).toThrow('"at"');
	expect(move({})).toThrow('needs the option "at"');
	expect(move({ at: [0, 1, 2], headin: 1 })).toThrow('no option "headin"');
	expect(move({ at: [0, 1, 2], heading: '1' })).toThrow('"heading"');
	expect(move(undefined)).toThrow('needs the option "at"');
	const corners = [
		[0, 0, 0],
		[1, 0, 0],
		[1, 1, 0],
	];
	const sheet = (to: object) => () => checkMove('sheet move', to, { corners: 'corners' });
	expect(sheet({ corners })).toThrow('"corners"');
	expect(sheet({ corners: [...corners, [0, 1, 0]] })).not.toThrow();
});
