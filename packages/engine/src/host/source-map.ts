// Maps JavaScriptCore stack locations back to source files through a build's source maps. The native
// build writes sketch.js.map and worker.js.map beside its scripts, and a log message logged on
// Android can carry frames such as `name@sketch.js:123:45`. This module replaces each such location
// with the source file, line and column that the map gives, and leaves text without a source alone.

/** A location in an original source file, with one-based lines and columns. */
export interface SourceLocation {
	readonly source: string;
	readonly line: number;
	readonly column: number;
}

/** One source map segment with the source, line and column that persist from segment to segment. */
interface MappingSegment {
	readonly column: number;
	readonly source: number;
	readonly line: number;
	readonly originalColumn: number;
}

/** The decoded form of one source map. */
export interface DecodedSourceMap {
	readonly sources: readonly string[];
	readonly lines: readonly (readonly MappingSegment[])[];
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const DIGITS = new Map([...BASE64].map((char, digit) => [char, digit]));

/** Reads one base64 VLQ number from `text` at `at`, and gives the number and the next position. */
function readVlq(text: string, at: number): [value: number, next: number] {
	let value = 0;
	let multiplier = 1;
	for (; at < text.length; at++) {
		const digit = DIGITS.get(text[at] as string);
		if (digit === undefined) throw new Error(`source map holds "${text[at]}", which is not base64`);
		value += (digit & 31) * multiplier;
		if (digit & 32) {
			multiplier *= 32;
			continue;
		}
		const magnitude = Math.floor(value / 2);
		return [value % 2 === 1 ? -magnitude : magnitude, at + 1];
	}
	throw new Error('source map mapping ends inside a number');
}

/** Decodes a source map's JSON text into its sources and one segment list for each generated line. */
export function decodeSourceMap(json: string): DecodedSourceMap {
	const raw = JSON.parse(json) as { sources?: unknown; mappings?: unknown };
	if (!Array.isArray(raw.sources) || typeof raw.mappings !== 'string')
		throw new Error('source map lacks sources or mappings');
	const sources = raw.sources.map((source) => String(source));
	const lines: MappingSegment[][] = [];
	let source = 0;
	let originalLine = 0;
	let originalColumn = 0;
	for (const lineText of raw.mappings.split(';')) {
		let column = 0;
		const segments: MappingSegment[] = [];
		for (const segmentText of lineText.split(',')) {
			if (segmentText === '') continue;
			let next = 0;
			const columnDelta = readVlq(segmentText, next);
			column += columnDelta[0];
			next = columnDelta[1];
			if (next < segmentText.length) {
				const sourceDelta = readVlq(segmentText, next);
				source += sourceDelta[0];
				const lineDelta = readVlq(segmentText, sourceDelta[1]);
				originalLine += lineDelta[0];
				const columnDeltaValue = readVlq(segmentText, lineDelta[1]);
				originalColumn += columnDeltaValue[0];
				segments.push({
					column,
					source,
					line: originalLine,
					originalColumn,
				});
				next = columnDeltaValue[1];
				if (next < segmentText.length) readVlq(segmentText, next);
			} else {
				// A one-field segment marks a generated column with no source.
				segments.push({ column, source: -1, line: -1, originalColumn: -1 });
			}
		}
		lines.push(segments);
	}
	return { sources, lines };
}

/** The source location that a map gives for a one-based generated line and column, if any. */
function lookup(map: DecodedSourceMap, line: number, column: number): SourceLocation | undefined {
	const segments = map.lines[line - 1];
	if (segments === undefined || segments.length === 0) return undefined;
	const target = column - 1;
	let low = 0;
	let high = segments.length - 1;
	let found = -1;
	while (low <= high) {
		const middle = (low + high) >> 1;
		const segment = segments[middle] as MappingSegment;
		if (segment.column <= target) {
			found = middle;
			low = middle + 1;
		} else high = middle - 1;
	}
	if (found === -1) return undefined;
	const segment = segments[found] as MappingSegment;
	if (segment.source < 0) return undefined;
	const source = map.sources[segment.source];
	if (source === undefined) return undefined;
	return {
		source,
		line: segment.line + 1,
		column: segment.originalColumn + 1,
	};
}

/** The script address that a stack frame's path names, without its origin or query. */
function assetPathOf(script: string): string {
	const scheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*(\/.*)?$/.exec(script);
	let path = scheme ? (scheme[1] ?? '') : script;
	const query = path.search(/[?#]/);
	if (query >= 0) path = path.slice(0, query);
	return path.replace(/^\/+/, '');
}

/** Matches a stack location such as `name@sketch.js:12:34`, `@sketch.js:12:34` or `at a/b.js:1:2`. */
const FRAME_LOCATION = /(^|[\s(@])((?:[a-zA-Z][a-zA-Z0-9+.-]*:\/\/)?[^\s():@]+\.js):(\d+):(\d+)/g;

/** Rewrites stack locations in log text through the source maps that its files name. */
export class SourceMapRemapper {
	private readonly maps = new Map<string, DecodedSourceMap | null>();

	/** @param read Reads an app asset by path, or returns undefined when it is absent. */
	constructor(private readonly read: (path: string) => string | undefined) {}

	/** `text` with each `.js:line:column` stack location mapped to its source, where one is known. */
	remap(text: string): string {
		if (!text.includes('.js:')) return text;
		FRAME_LOCATION.lastIndex = 0;
		return text.replace(
			FRAME_LOCATION,
			(whole: string, lead: string, script: string, line: string, column: string) => {
				const mapped = this.locate(script, Number(line), Number(column));
				return mapped === undefined
					? whole
					: `${lead}${mapped.source}:${mapped.line}:${mapped.column}`;
			},
		);
	}

	private locate(script: string, line: number, column: number): SourceLocation | undefined {
		const path = assetPathOf(script);
		if (path === '') return undefined;
		let map = this.maps.get(path);
		if (map === undefined) {
			map = this.load(path);
			this.maps.set(path, map);
		}
		return map === null ? undefined : lookup(map, line, column);
	}

	private load(path: string): DecodedSourceMap | null {
		let text = this.read(`${path}.map`);
		if (text === undefined) {
			const base = path.slice(path.lastIndexOf('/') + 1);
			if (base !== path) text = this.read(`${base}.map`);
		}
		if (text === undefined) return null;
		try {
			return decodeSourceMap(text);
		} catch {
			return null;
		}
	}
}
