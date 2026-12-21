import { describe, expect, it } from 'bun:test';
import type { Rollup } from 'vite';
import { decodeMappings } from '../../cli/src/source-names.js';
import {
	type LineEdit,
	replaceOnLines,
	rewriteWithMaps,
	shiftedInlineMap,
	shiftedMappings,
	shiftedMapText,
	stableFileReferences,
	syncMapFiles,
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

describe('rewriteWithMaps', () => {
	const map = { version: 3, sources: ['a.js'], names: [], mappings: 'AAAA,UACA' };
	// The address replaces the two letters of the mark, so the second segment moves on.
	const edits: LineEdit[] = [{ line: 0, start: 2, end: 4, delta: 5 }];
	const moved = { ...map, mappings: shiftedMappings(map.mappings, edits) };
	const comment = (value: object) =>
		`//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(value)).toString('base64')}`;
	/** A bundle with `file` and a map file of each name in `maps`. */
	const bundleOf = (file: Rollup.OutputChunk | Rollup.OutputAsset, maps: readonly string[]) => {
		const bundle: Record<string, object> = { [file.fileName]: file };
		for (const fileName of maps)
			bundle[fileName] = { type: 'asset', fileName, source: JSON.stringify(map) };
		return bundle as unknown as Rollup.OutputBundle;
	};
	/** A script with the code before the rewrite and the name of its map file, and the reads of its map object. */
	const script = (code: string, sourcemapFileName: string | null) => {
		const reads = { count: 0 };
		const file = {
			type: 'chunk',
			fileName: 'a.js',
			code,
			sourcemapFileName,
			get map() {
				reads.count++;
				return { ...map };
			},
		} as unknown as Rollup.OutputChunk;
		return { file, reads };
	};
	const mapFileOf = (bundle: Rollup.OutputBundle, name: string) =>
		JSON.parse((bundle[name] as Rollup.OutputAsset).source as string);

	it("moves a script's map file and inline map, and leaves its map object unread", () => {
		const withFile = script('abMKcd;', 'a.js.map');
		const files = bundleOf(withFile.file, ['a.js.map']);
		rewriteWithMaps(files, withFile.file, 'abADDRESScd;', edits);
		expect(withFile.file.code).toBe('abADDRESScd;');
		expect(mapFileOf(files, 'a.js.map')).toEqual(moved);
		const inline = script(`abMKcd;\n${comment(map)}`, null);
		rewriteWithMaps(bundleOf(inline.file, []), inline.file, `abADDRESScd;\n${comment(map)}`, edits);
		expect(inline.file.code).toBe(`abADDRESScd;\n${comment(moved)}`);
		// The bundler writes neither copy from the map object.
		expect([withFile.reads.count, inline.reads.count]).toEqual([0, 0]);
	});

	it("moves the map file that the bundler named by the project's pattern, and no other", () => {
		const { file } = script('abMKcd;', 'maps/a-1234.js.map');
		const files = bundleOf(file, ['maps/a-1234.js.map', 'a.js.map']);
		rewriteWithMaps(files, file, 'abADDRESScd;', edits);
		expect(mapFileOf(files, 'maps/a-1234.js.map')).toEqual(moved);
		expect(mapFileOf(files, 'a.js.map')).toEqual(map);
	});

	it("moves each map file that a worker build's file has in the bundle", () => {
		const file = { type: 'asset', fileName: 'w.js', source: 'abMKcd;' } as Rollup.OutputAsset;
		const files = bundleOf(file, ['maps/w-1234.js.map', 'w.js.map']);
		rewriteWithMaps(files, file, 'abADDRESScd;', edits, ['maps/w-1234.js.map', 'w.js.map']);
		expect(file.source).toBe('abADDRESScd;');
		expect(mapFileOf(files, 'maps/w-1234.js.map')).toEqual(moved);
		expect(mapFileOf(files, 'w.js.map')).toEqual(moved);
	});
});

describe('syncMapFiles', () => {
	const stale = { version: 3, sources: ['a.js'], names: [], mappings: 'AAAA' };
	// Vite replaced a preload mark on the line, so the object's map has other columns.
	const moved = { version: 3, sources: ['a.js'], names: [], mappings: 'AAAA,cAAC' };
	/** A bundle with a script whose map object Vite's step moved, its map file `mapName`, and the reads of the object. */
	const bundleOf = (mapName: string) => {
		const reads = { count: 0 };
		const bundle = {
			'a-1234.js': {
				type: 'chunk',
				fileName: 'a-1234.js',
				preliminaryFileName: 'a-!~{000}~.js',
				code: 'x;',
				sourcemapFileName: mapName,
				get map() {
					reads.count++;
					return { ...moved, toString: () => JSON.stringify(moved) };
				},
			},
			[mapName]: { type: 'asset', fileName: mapName, source: JSON.stringify(stale) },
		} as unknown as Rollup.OutputBundle;
		const mapFile = () => (bundle[mapName] as Rollup.OutputAsset).source;
		return { bundle, reads, mapFile };
	};
	const edited = new Set(['a-!~{000}~.js']);

	it("writes the map object into a map file that the project's pattern names, for a script that Vite's preload step edited", () => {
		const named = bundleOf('maps/a-1234.js.map');
		syncMapFiles(named.bundle, edited);
		expect(JSON.parse(named.mapFile() as string)).toEqual(moved);
	});

	it("leaves Vite's own map file and the map file of a script that the step did not edit, and reads neither map object", () => {
		const own = bundleOf('a-1234.js.map');
		syncMapFiles(own.bundle, edited);
		// Another plugin's edit of the map file of a script that the step left alone stays.
		const other = bundleOf('maps/a-1234.js.map');
		syncMapFiles(other.bundle, new Set(['b-!~{001}~.js']));
		const unchanged = JSON.stringify(stale);
		expect([own.mapFile(), other.mapFile()]).toEqual([unchanged, unchanged]);
		expect([own.reads.count, other.reads.count]).toEqual([0, 0]);
	});
});

describe('stableFileReferences', () => {
	const known = 'P4DPfwIRieI8P6q8r4JZRw';
	const unknown = '8HSUfh7cJHNFxCkInNzNXw';
	const names = [
		`import.meta.ROLLDOWN_FILE_URL_${known}`,
		`import.meta.ROLLDOWN_FILE_URL_${known}_930ea2be1a65dd92e9dfb2e2`,
		`import.meta.ROLLUP_FILE_URL_${unknown}`,
	];
	const map = () => ({
		version: 3,
		names: [...names],
		sources: ['a.ts'],
		sourcesContent: [names.join(';')],
	});
	const fileNameOf = (reference: string) => {
		if (reference !== known) throw new Error('unknown reference');
		return 'assets/a-1234.bin';
	};
	/** A bundle with an entry script and its map file, and the script's map object and its reads. */
	const withMapFile = () => {
		const object = { value: map(), reads: 0 };
		const bundle = {
			'a.js': {
				type: 'chunk',
				fileName: 'a.js',
				code: 'x;',
				isEntry: true,
				sourcemapFileName: 'a.js.map',
				get map() {
					object.reads++;
					return object.value;
				},
				set map(value) {
					object.value = value;
				},
			},
			'a.js.map': { type: 'asset', fileName: 'a.js.map', source: JSON.stringify(map()) },
		} as unknown as Rollup.OutputBundle;
		const mapFile = () => JSON.parse((bundle['a.js.map'] as Rollup.OutputAsset).source as string);
		return { bundle, object, mapFile };
	};
	const inline = `x;\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map())).toString('base64')}`;
	const withInlineMap = () =>
		({
			'b.js': {
				type: 'chunk',
				fileName: 'b.js',
				code: inline,
				isEntry: true,
				sourcemapFileName: null,
				map: null,
			},
		}) as unknown as Rollup.OutputBundle;
	const inlineMap = (bundle: Rollup.OutputBundle) =>
		JSON.parse(
			Buffer.from(
				/base64,(\S+)/.exec((bundle['b.js'] as Rollup.OutputChunk).code)?.[1] ?? '',
				'base64',
			).toString('utf8'),
		);

	it('gives each known reference in a map file and an inline map a stand-in of its length', () => {
		const page = withMapFile();
		stableFileReferences(page.bundle, fileNameOf, { sourcemap: true, worker: false });
		const inlined = withInlineMap();
		stableFileReferences(inlined, fileNameOf, { sourcemap: 'inline', worker: false });
		for (const edited of [page.mapFile(), inlineMap(inlined)]) {
			expect(edited.names.map((name: string) => name.length)).toEqual(
				names.map((name) => name.length),
			);
			expect(edited.names[0]).toMatch(/^import\.meta\.ROLLDOWN_FILE_URL_[0-9a-f]{22}$/);
			expect(edited.names[1]).toMatch(/^import\.meta\.ROLLDOWN_FILE_URL_[0-9a-f]{47}$/);
			expect(edited.names[2]).toBe(names[2]);
			expect(edited.sourcesContent).toEqual([edited.names.join(';')]);
		}
		expect(inlineMap(inlined).names).toEqual(page.mapFile().names);
		// In the page build, the bundler writes the map file, so the map object stays unread.
		expect(page.object.reads).toBe(0);
	});

	it("gives the map object of a worker build's entry the same stand-ins as its map file", () => {
		const worker = withMapFile();
		stableFileReferences(worker.bundle, fileNameOf, { sourcemap: 'hidden', worker: true });
		const { names: edited, sourcesContent } = worker.mapFile();
		expect(edited).not.toEqual(names);
		expect(worker.object.value).toMatchObject({ names: edited, sourcesContent });
	});

	it('edits nothing in a build without source maps', () => {
		const bundle = withInlineMap();
		stableFileReferences(bundle, fileNameOf, { sourcemap: false, worker: true });
		expect((bundle['b.js'] as Rollup.OutputChunk).code).toBe(inline);
	});
});
