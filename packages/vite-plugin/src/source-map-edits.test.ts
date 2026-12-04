import { describe, expect, it } from 'bun:test';
import { decodeMappings } from '../../cli/src/source-names.js';
import { type LineEdit, replaceOnLines, shiftedMappings } from './source-map-edits';

describe('replaceOnLines', () => {
	it('gives the line, columns and change of length of each replacement', () => {
		const { text, edits } = replaceOnLines('ab MARK cd\nMARK MARK\n', /MARK/g, () => 'xy');
		expect(text).toBe('ab xy cd\nxy xy\n');
		expect(edits).toEqual([
			{ line: 0, start: 3, end: 7, delta: -2 },
			{ line: 1, start: 0, end: 4, delta: -2 },
			{ line: 1, start: 5, end: 9, delta: -2 },
		]);
	});

	it('gives the text back with no edits when nothing matches', () => {
		expect(replaceOnLines('plain', /MARK/g, () => 'x')).toEqual({ text: 'plain', edits: [] });
	});
});

describe('shiftedMappings', () => {
	// Line 0 maps columns 0, 10, 20, 30 and 50 to lines 0 to 4 of the one source, and line 1 maps
	// column 4 to line 5 of it.
	const mappings = 'AAAA,UACA,UACA,UACA,oBACA;IACA';

	it('moves the columns after an edit, and a column inside it to its start', () => {
		const edits: LineEdit[] = [{ line: 0, start: 12, end: 28, delta: -6 }];
		const shifted = decodeMappings(shiftedMappings(mappings, edits));
		expect(shifted[0]?.map((segment) => segment[0])).toEqual([0, 10, 12, 24, 44]);
		// The source, its line and column of every segment stay.
		expect(shifted.flat().map((segment) => segment.slice(1))).toEqual(
			decodeMappings(mappings)
				.flat()
				.map((segment) => segment.slice(1)),
		);
		expect(shifted[1]?.[0]?.[0]).toBe(4);
	});

	it('adds up the edits before a column on its line, and leaves the other lines', () => {
		const edits: LineEdit[] = [
			{ line: 0, start: 2, end: 4, delta: 30 },
			{ line: 0, start: 40, end: 45, delta: 100 },
			{ line: 1, start: 0, end: 1, delta: 3 },
		];
		const shifted = decodeMappings(shiftedMappings(mappings, edits));
		expect(shifted[0]?.map((segment) => segment[0])).toEqual([0, 40, 50, 60, 180]);
		expect(shifted[1]?.[0]?.[0]).toBe(7);
	});

	it('keeps the mappings as they are without an edit', () => {
		expect(shiftedMappings(mappings, [])).toBe(mappings);
	});
});
