// Finds the benchmark results in a text: a device log, an Appium log, a screen dump or a page's
// text. The app writes a marker, such as H2RESULT:, then one JSON object. A run writes one object
// per benchmark mode, so the readers here return every object that the marker leads to, in order.

/** The marker that the benchmark apps write before their result. */
export const DEFAULT_MARKER = 'H2RESULT';

const NAMED_ENTITIES = { quot: '"', apos: "'", lt: '<', gt: '>' };

const codePoint = (value) => {
	const number = Number(value);
	return Number.isFinite(number) && number >= 0 && number <= 0x10ffff
		? String.fromCodePoint(number)
		: '';
};

/**
 * Turns the character entities of an XML or HTML screen dump back into their characters. A
 * marker in a label appears there with its quotes escaped.
 */
export function decodeEntities(text) {
	return String(text)
		.replace(/&(quot|apos|lt|gt);/g, (_, name) => NAMED_ENTITIES[name])
		.replace(/&#(\d+);/g, (_, value) => codePoint(value))
		.replace(/&#x([0-9a-f]+);/gi, (_, value) => codePoint(Number.parseInt(value, 16)))
		.replaceAll('&amp;', '&');
}

/**
 * The JSON object that follows the marker at `from`, with the index of its last character. The
 * colon, or equals sign, and spaces between the marker and the object are the only text that may
 * come between them, so a log tag that repeats the marker does not make the next line's object
 * look like this one's.
 */
function objectAfterAt(text, from) {
	let start = from;
	while (start < text.length && /\s/.test(text[start])) start++;
	if (text[start] === ':' || text[start] === '=') {
		start++;
		while (start < text.length && /\s/.test(text[start])) start++;
	}
	if (text[start] !== '{') return undefined;
	return objectAt(text, start);
}

/** The JSON object that starts at `open`, with the index of its last character. */
function objectAt(text, open) {
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let i = open; i < text.length; i++) {
		const char = text[i];
		if (inString) {
			if (escaped) escaped = false;
			else if (char === '\\') escaped = true;
			else if (char === '"') inString = false;
			continue;
		}
		if (char === '"') inString = true;
		else if (char === '{') depth++;
		else if (char === '}') {
			depth--;
			if (depth === 0) {
				const value = parseJson(text.slice(open, i + 1));
				return value === undefined ? undefined : { value, end: i };
			}
		}
	}
	return undefined;
}

/** Parses a JSON object, and a JSON object whose quotes were escaped once more. */
function parseJson(slice) {
	try {
		return JSON.parse(slice);
	} catch {
		try {
			return JSON.parse(slice.replaceAll('\\"', '"'));
		} catch {
			return undefined;
		}
	}
}

/** The last result in a text, or undefined when the text has no marker with a JSON object. */
export function parseMarker(text, marker = DEFAULT_MARKER) {
	if (typeof text !== 'string' || text.length === 0) return undefined;
	let at = text.lastIndexOf(marker);
	while (at !== -1) {
		const parsed = objectAfterAt(text, at + marker.length);
		if (parsed !== undefined) return parsed.value;
		if (at === 0) break;
		at = text.lastIndexOf(marker, at - 1);
	}
	return undefined;
}

/** Every result that a marker leads to in a text, in the order that the text holds them. */
export function parseMarkers(text, marker = DEFAULT_MARKER) {
	const found = [];
	if (typeof text !== 'string' || text.length === 0) return found;
	let at = text.indexOf(marker);
	while (at !== -1) {
		const parsed = objectAfterAt(text, at + marker.length);
		if (parsed !== undefined) found.push(parsed.value);
		at = text.indexOf(marker, at + marker.length);
	}
	return found;
}

/** Every outermost JSON object in a text, such as the results that an app shows on the screen. */
export function jsonObjects(text) {
	const found = [];
	if (typeof text !== 'string' || text.length === 0) return found;
	let at = text.indexOf('{');
	while (at !== -1) {
		const parsed = objectAt(text, at);
		if (parsed === undefined) {
			at = text.indexOf('{', at + 1);
			continue;
		}
		found.push(parsed.value);
		at = text.indexOf('{', parsed.end + 1);
	}
	return found;
}

/**
 * The outermost JSON object in a text that has no marker, such as a result that an app shows on
 * the screen. The first opening brace that starts a complete object is the outermost one, so a
 * nested object cannot stand in for the whole result.
 */
export function firstJsonObject(text) {
	return jsonObjects(text)[0];
}

/** The text of an Appium log's lines, which may be strings or objects with a message. */
export function logText(lines) {
	return (Array.isArray(lines) ? lines : [])
		.map((line) => (typeof line === 'string' ? line : (line?.message ?? '')))
		.join('\n');
}

/**
 * The prefix that Android's logcat puts before a message: the threadtime form, with the process
 * and thread ids before the priority and tag, and the time form, with the priority and tag joined
 * by a slash and the process id in brackets.
 */
const LOGCAT_PREFIX =
	/^\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+(?:\d+\s+\d+\s+[VDIWEF]\s+[^:]*:\s?|[VDIWEF]\/[^(]*\(\s*\d+\):\s?)/;

/** The prefix that an iOS system log puts before a message. */
const SYSLOG_PREFIX = /^[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\S+\s+<[^>]*>:\s?/;

/**
 * The text of a device log with its line prefixes and line breaks removed. An app that writes a
 * long line splits it across several log lines, so the pieces join back into one text here. The
 * joined text suits a marker search, which reads one JSON object at a time.
 */
export function compactLog(text) {
	return String(text)
		.split('\n')
		.map((line) => line.replace(LOGCAT_PREFIX, '').replace(SYSLOG_PREFIX, ''))
		.join('');
}

/** The last result in a log, from the log as it came and from its joined lines. */
export function parseMarkerFromLog(text, marker = DEFAULT_MARKER) {
	return parseMarker(text, marker) ?? parseMarker(compactLog(text), marker);
}

/** Every result in a log, from the log as it came and from its joined lines. */
export function parseMarkersFromLog(text, marker = DEFAULT_MARKER) {
	const direct = parseMarkers(text, marker);
	const joined = parseMarkers(compactLog(text), marker);
	return joined.length > direct.length ? joined : direct;
}

/** The message of the first H2ERROR line in a text, or undefined when it has none. */
export function errorFromText(text) {
	if (typeof text !== 'string') return undefined;
	const at = text.indexOf('H2ERROR');
	if (at === -1) return undefined;
	const rest = text.slice(at + 'H2ERROR'.length).replace(/^[:\s]+/, '');
	const line = rest.slice(0, 300).split('\n')[0].trim();
	return line || undefined;
}

/** The first error message in a log, from the log as it came and from its joined lines. */
export function errorFromLog(text) {
	return errorFromText(text) ?? errorFromText(compactLog(text));
}
