import { describe, expect, it } from 'bun:test';
import type { Rollup } from 'vite';
import { decodeMappings } from '../../cli/src/source-names.js';
import {
	type LineEdit,
	replaceOnLines,
	shiftedInlineMap,
	shiftedMappings,
	shiftedMapText,
	stableFileReferences,
} from './source-map-edits';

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

describe('shiftedInlineMap', () => {
	const map = { version: 3, sources: ['a.js'], names: [], mappings: 'AAAA,UACA' };
	const edits: LineEdit[] = [{ line: 0, start: 2, end: 4, delta: 5 }];
	const comment = (value: object) =>
		`//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(value)).toString('base64')}`;

	it('moves the map that the last comment carries, and keeps the rest of the text', () => {
		const shifted = shiftedInlineMap(`code;\n${comment(map)}\n`, edits);
		expect(shifted).toBe(
			`code;\n${comment({ ...map, mappings: shiftedMappings(map.mappings, edits) })}\n`,
		);
		expect(decodeMappings(shiftedMappings(map.mappings, edits))[0]?.[1]?.[0]).toBe(15);
	});

	it('leaves a text whose map address is not its last comment', () => {
		const text = `const url = "${comment(map)}";\nmore();\n`;
		expect(shiftedInlineMap(text, edits)).toBe(text);
		expect(shiftedInlineMap('code;\n', edits)).toBe('code;\n');
	});
});

describe('shiftedMapText', () => {
	it('moves the mappings and keeps the other fields', () => {
		const json = JSON.stringify({
			version: 3,
			sources: ['a.js'],
			file: 'a.js',
			mappings: 'AAAA,UACA',
		});
		const edits: LineEdit[] = [{ line: 0, start: 2, end: 4, delta: -1 }];
		const moved = JSON.parse(shiftedMapText(json, edits));
		expect(moved).toEqual({ ...JSON.parse(json), mappings: shiftedMappings('AAAA,UACA', edits) });
		expect(decodeMappings(moved.mappings)[0]?.[1]?.[0]).toBe(9);
	});
});

describe('stableFileReferences', () => {
	const known = 'P4DPfwIRieI8P6q8r4JZRw';
	const unknown = '8HSUfh7cJHNFxCkInNzNXw';
	const map = (names: string[]) =>
		JSON.stringify({ version: 3, names, sources: ['a.ts'], sourcesContent: [names.join(';')] });

	it('gives each known reference in a map file and an inline map a stand-in of its length', () => {
		const names = [
			`import.meta.ROLLDOWN_FILE_URL_${known}`,
			`import.meta.ROLLDOWN_FILE_URL_${known}_930ea2be1a65dd92e9dfb2e2`,
			`import.meta.ROLLUP_FILE_URL_${unknown}`,
		];
		const inline = `x;\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(map(names)).toString('base64')}`;
		const bundle = {
			'a.js': {
				type: 'chunk',
				fileName: 'a.js',
				code: 'x;',
				sourcemapFileName: 'a.js.map',
				map: null,
			},
			'a.js.map': { type: 'asset', fileName: 'a.js.map', source: map(names) },
			'b.js': { type: 'chunk', fileName: 'b.js', code: inline, sourcemapFileName: null, map: null },
		} as unknown as Rollup.OutputBundle;
		const fileNameOf = (reference: string) => {
			if (reference !== known) throw new Error('unknown reference');
			return 'assets/a-1234.bin';
		};
		stableFileReferences(bundle, fileNameOf);
		const fromFile = JSON.parse((bundle['a.js.map'] as Rollup.OutputAsset).source as string);
		const code = (bundle['b.js'] as Rollup.OutputChunk).code;
		const fromInline = JSON.parse(
			Buffer.from(/base64,(\S+)/.exec(code)?.[1] ?? '', 'base64').toString('utf8'),
		);
		for (const edited of [fromFile, fromInline]) {
			expect(edited.names.map((name: string) => name.length)).toEqual(
				names.map((name) => name.length),
			);
			expect(edited.names[0]).toMatch(/^import\.meta\.ROLLDOWN_FILE_URL_[0-9a-f]{22}$/);
			expect(edited.names[1]).toMatch(/^import\.meta\.ROLLDOWN_FILE_URL_[0-9a-f]{47}$/);
			expect(edited.names[2]).toBe(names[2]);
			expect(edited.sourcesContent).toEqual([edited.names.join(';')]);
		}
		expect(fromInline.names).toEqual(fromFile.names);
	});
});
