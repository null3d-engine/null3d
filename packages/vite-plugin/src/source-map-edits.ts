// Replacements in a finished file, and the source map that follows them. A built file is mostly
// one long line, so a replacement of another length moves every later position on its line. The
// map's columns move with it, or each position after the replacement names another function's
// source: a profile of the build would then charge one function's work to its neighbour.
import type { Rollup } from 'vite';
import { contentHash } from './paragraphs.ts';

/** A replacement on one line of a file: the columns where it starts and ends, and its change of length. */
export interface LineEdit {
	readonly line: number;
	readonly start: number;
	readonly end: number;
	readonly delta: number;
}

/**
 * `text` with each match of `pattern`, which must be global, replaced by what `replace` gives
 * for it, and the edits that the replacements made. No replacement may hold a line break.
 */
export function replaceOnLines(
	text: string,
	pattern: RegExp,
	replace: (match: RegExpExecArray) => string,
): { text: string; edits: LineEdit[] } {
	const edits: LineEdit[] = [];
	const parts: string[] = [];
	let line = 0;
	let lineStart = 0;
	let last = 0;
	for (const match of text.matchAll(pattern)) {
		const at = match.index;
		for (let next = text.indexOf('\n', lineStart); next !== -1 && next < at; ) {
			line++;
			lineStart = next + 1;
			next = text.indexOf('\n', lineStart);
		}
		const replacement = replace(match);
		parts.push(text.slice(last, at), replacement);
		last = at + match[0].length;
		edits.push({
			line,
			start: at - lineStart,
			end: last - lineStart,
			delta: replacement.length - match[0].length,
		});
	}
	if (edits.length === 0) return { text, edits };
	parts.push(text.slice(last));
	return { text: parts.join(''), edits };
}

/** The digits of a source map's base64 numbers. */
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const DIGITS = new Map([...BASE64].map((char, digit) => [char, digit]));

/** The first number of a segment, and where the rest of the segment starts. */
function firstNumber(segment: string): [number, number] {
	let value = 0;
	let shift = 0;
	for (let at = 0; at < segment.length; at++) {
		const digit = DIGITS.get(segment[at] as string);
		if (digit === undefined)
			throw new Error(`a source map holds "${segment[at]}", which is not base64`);
		value += (digit & 31) << shift;
		if (digit & 32) {
			shift += 5;
			continue;
		}
		return [value & 1 ? -(value >>> 1) : value >>> 1, at + 1];
	}
	throw new Error(`a source map's segment "${segment}" ends inside a number`);
}

/** A number in a source map's base64 form. */
function base64Number(value: number): string {
	let rest = value < 0 ? (-value << 1) | 1 : value << 1;
	let text = '';
	do {
		const digit = rest & 31;
		rest >>>= 5;
		text += BASE64[rest > 0 ? digit | 32 : digit];
	} while (rest > 0);
	return text;
}

/**
 * A source map's `mappings` after `edits`, in the order of the text. Each segment after an edit on
 * its line moves by the edit's change of length, and a segment inside a replaced span moves to the
 * span's start. Only the first number of a segment, its column, changes. The other numbers carry
 * on from segment to segment across lines, so they keep their text.
 */
export function shiftedMappings(mappings: string, edits: readonly LineEdit[]): string {
	if (edits.length === 0) return mappings;
	const byLine = new Map<number, LineEdit[]>();
	for (const edit of edits) {
		const list = byLine.get(edit.line);
		if (list === undefined) byLine.set(edit.line, [edit]);
		else list.push(edit);
	}
	const lines = mappings.split(';');
	for (const [line, lineEdits] of byLine) {
		const text = lines[line];
		if (text === undefined || text === '') continue;
		let column = 0;
		let previous = 0;
		lines[line] = text
			.split(',')
			.map((segment) => {
				if (segment === '') return segment;
				const [step, rest] = firstNumber(segment);
				column += step;
				let shift = 0;
				let moved: number | undefined;
				for (const edit of lineEdits) {
					if (column >= edit.end) shift += edit.delta;
					else {
						if (column > edit.start) moved = edit.start + shift;
						break;
					}
				}
				moved ??= column + shift;
				const out = base64Number(moved - previous) + segment.slice(rest);
				previous = moved;
				return out;
			})
			.join(',');
	}
	return lines.join(';');
}

/** A source map's JSON text after `edits`, in the order of the text that it maps. */
export function shiftedMapText(json: string, edits: readonly LineEdit[]): string {
	if (edits.length === 0) return json;
	const map = JSON.parse(json) as { mappings: string };
	map.mappings = shiftedMappings(map.mappings, edits);
	return JSON.stringify(map);
}

/** The comment that carries a whole source map in base64, as a bundler ends a file with it. */
const INLINE_MAP =
	/sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,([A-Za-z0-9+/]*=*)/y;

/** Each comment of a text that carries a whole source map in base64, wherever it stands. */
const INLINE_MAPS =
	/(sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,)([A-Za-z0-9+/]*=*)/g;

/**
 * `text` after `edit`, with each source map that a comment of it carries in base64 after the same
 * edit. Base64 holds no dot, so an edit of file names leaves the encoded text alone.
 */
export function editedWithInlineMaps(text: string, edit: (text: string) => string): string {
	return inlineMapsEdited(edit(text), edit);
}

/** `text` with each source map that a comment of it carries in base64 after `edit`. */
function inlineMapsEdited(text: string, edit: (json: string) => string): string {
	return text.replace(INLINE_MAPS, (comment, start: string, data: string) => {
		const json = Buffer.from(data, 'base64').toString('utf8');
		const edited = edit(json);
		return edited === json ? comment : `${start}${Buffer.from(edited, 'utf8').toString('base64')}`;
	});
}

/** An asset's text in the bundle, as UTF-8. */
export function sourceText(source: string | Uint8Array): string {
	return typeof source === 'string' ? source : new TextDecoder().decode(source);
}

/**
 * The expression by which a module names a file that the build emits, until the bundler puts in
 * the file's address: the bundler's reference to the file, then, from Vite, the key of the
 * address's query.
 */
const FILE_REFERENCE = /(import\.meta\.ROLL(?:UP|DOWN)_FILE_URL_)([\w$]{22})((?:_[a-f\d]{24})?)/g;

/**
 * Gives each reference to an emitted file in the source maps of a build's scripts a stand-in that
 * follows the file alone. The bundler numbers its references in the order in which the build
 * emits files, and that order can change from build to build. Its code holds addresses in their
 * place, but its maps keep the expressions that held the references, among their names. The
 * stand-in is the hash of the referenced file's name, at the length of what it replaces, so two
 * builds of one input write the same maps, and no column of a map moves. A reference that
 * `fileNameOf` does not know stays as it is. A build without source maps has nothing to edit.
 */
export function stableFileReferences(
	bundle: Rollup.OutputBundle,
	fileNameOf: (reference: string) => string,
	build: {
		readonly sourcemap: Rollup.NormalizedOutputOptions['sourcemap'];
		readonly worker: boolean;
	},
): void {
	if (!build.sourcemap) return;
	const stable = (text: string) =>
		text.includes('_FILE_URL_')
			? text.replace(FILE_REFERENCE, (whole, start: string, reference: string, query: string) => {
					let name: string;
					try {
						name = fileNameOf(reference);
					} catch {
						return whole;
					}
					return `${start}${contentHash(name, reference.length + query.length)}`;
				})
			: text;
	for (const file of Object.values(bundle)) {
		if (file.type !== 'chunk') continue;
		const mapFile = file.sourcemapFileName === null ? undefined : bundle[file.sourcemapFileName];
		if (mapFile?.type !== 'asset') {
			const code = inlineMapsEdited(file.code, stable);
			if (code !== file.code) file.code = code;
			continue;
		}
		const text = sourceText(mapFile.source);
		const edited = stable(text);
		if (edited === text) continue;
		mapFile.source = edited;
		// The bundler writes the edited map file. Vite writes the map file of a worker's entry from
		// the entry's map object instead, and the bundle keeps an edit of that object only once the
		// script's map is set.
		if (!build.worker || !file.isEntry) continue;
		const map = file.map;
		if (map === null) continue;
		map.names = map.names.map(stable);
		map.sourcesContent = map.sourcesContent?.map((text) =>
			typeof text === 'string' ? stable(text) : text,
		);
		file.map = map;
	}
}

/** The mark that Vite puts beside each on-demand import, where its preload list goes later. */
export const PRELOAD_MARK = '__VITE_PRELOAD__';

/**
 * Writes the map object of each script in `edited` into its map file. `edited` holds the names
 * that the bundler gives the scripts before it hashes them, for each script whose code held
 * Vite's preload mark. Vite's step that writes the preload lists edits those scripts after the
 * bundler. It replaces each mark, which changes the length of its line, and it puts a line before
 * the code when an import has files to preload. It moves the script's map object by those edits,
 * but it writes the map file only under the script's name with `.map` after it. A project's own
 * pattern for map names gives the file another name, so that file still maps the code from before
 * Vite's step. A map file under the script's name is Vite's own, and stays as it is. So does the
 * map file of each other script, which may hold another plugin's edits.
 */
export function syncMapFiles(bundle: Rollup.OutputBundle, edited: ReadonlySet<string>): void {
	if (edited.size === 0) return;
	for (const file of Object.values(bundle)) {
		if (file.type !== 'chunk' || file.sourcemapFileName === null) continue;
		if (!edited.has(file.preliminaryFileName)) continue;
		if (file.sourcemapFileName === `${file.fileName}.map`) continue;
		const mapFile = bundle[file.sourcemapFileName];
		if (mapFile?.type !== 'asset') continue;
		const map = file.map;
		if (map !== null) mapFile.source = map.toString();
	}
}

/**
 * `text` with the source map that its last comment carries moved by `edits`, which `text` already
 * holds. A text that does not end with such a comment comes back as it is.
 */
export function shiftedInlineMap(text: string, edits: readonly LineEdit[]): string {
	if (edits.length === 0) return text;
	const at = text.lastIndexOf('sourceMappingURL=data:');
	if (at === -1) return text;
	INLINE_MAP.lastIndex = at;
	const match = INLINE_MAP.exec(text);
	if (match === null) return text;
	const end = at + match[0].length;
	const tail = text.slice(end).trim();
	if (tail !== '' && tail !== '*/') return text;
	const data = match[1] as string;
	const json = Buffer.from(data, 'base64').toString('utf8');
	const moved = Buffer.from(shiftedMapText(json, edits), 'utf8').toString('base64');
	return `${text.slice(0, end - data.length)}${moved}${text.slice(end)}`;
}

/**
 * Gives a file of the bundle its `text`, which already holds `edits`, and moves by the same edits
 * the copies of its source map that the build writes: the map inside its last comment and each of
 * its map files. A script's map file has the name that the bundler gave it, by the project's
 * pattern. A file that the bundle holds as an asset, such as a worker build's script, has the map
 * files that `assetMaps` names. A script's map object stays as the bundler made it, because the
 * bundler writes no file from it.
 */
export function rewriteWithMaps(
	bundle: Rollup.OutputBundle,
	file: Rollup.OutputChunk | Rollup.OutputAsset,
	text: string,
	edits: readonly LineEdit[],
	assetMaps: readonly string[] = [],
): void {
	const moved = shiftedInlineMap(text, edits);
	if (file.type === 'chunk') file.code = moved;
	else file.source = moved;
	const maps =
		file.type === 'asset'
			? assetMaps
			: file.sourcemapFileName === null
				? []
				: [file.sourcemapFileName];
	for (const name of maps) {
		const mapFile = bundle[name];
		if (mapFile?.type === 'asset')
			mapFile.source = shiftedMapText(sourceText(mapFile.source), edits);
	}
}
