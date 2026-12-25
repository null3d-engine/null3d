// Strict JSON validation and the message-name rules for the host UI bridge. The standard JSON.parse
// and JSON.stringify cannot reject duplicate object keys, lone UTF-16 surrogates or values that are
// not JSON-compatible, so both sides of the bridge use these small validators instead.

import { FEATURE_STATS_MESSAGE } from '../../shared/feature-stats.ts';
import { RESIDENT_WAIT } from '../../shared/texture-progress.ts';
import { VIDEO_FOLLOW, VIDEO_FRAME } from '../../shared/videos.ts';

/** The deepest nesting a message value may have. */
export const MAX_MESSAGE_DEPTH = 32;
/** The largest message payload, in UTF-8 bytes. */
export const MAX_MESSAGE_BYTES = 1024 * 1024;
/** The largest message name, in UTF-8 bytes. */
export const MAX_MESSAGE_NAME_BYTES = 128;

/** Names that the engine reserves for itself and the native host rejects in both directions. */
export const RESERVED_MESSAGE_NAMES: ReadonlySet<string> = new Set([
	FEATURE_STATS_MESSAGE,
	VIDEO_FRAME,
	VIDEO_FOLLOW,
	RESIDENT_WAIT,
]);

/** An invalid JSON value or message name, with where the validation failed. */
export class StrictJsonError extends Error {
	readonly offset: number;

	constructor(reason: string, offset = 0) {
		super(`${reason} at position ${offset}`);
		this.name = 'StrictJsonError';
		this.offset = offset;
	}
}

function isHighSurrogate(unit: number): boolean {
	return unit >= 0xd800 && unit <= 0xdbff;
}

function isLowSurrogate(unit: number): boolean {
	return unit >= 0xdc00 && unit <= 0xdfff;
}

/** The UTF-8 byte length of a string, rejecting lone surrogates. */
export function utf8ByteLength(text: string): number {
	let bytes = 0;
	for (let i = 0; i < text.length; i++) {
		const unit = text.charCodeAt(i);
		if (unit < 0x80) bytes += 1;
		else if (unit < 0x800) bytes += 2;
		else if (isHighSurrogate(unit)) {
			const next = text.charCodeAt(i + 1);
			if (!isLowSurrogate(next)) throw new StrictJsonError('lone high surrogate', i);
			bytes += 4;
			i++;
		} else if (isLowSurrogate(unit)) throw new StrictJsonError('lone low surrogate', i);
		else bytes += 3;
	}
	return bytes;
}

/** Rejects lone UTF-16 surrogates in a string. */
function assertValidStringUnits(text: string): void {
	utf8ByteLength(text);
}

/** True for a name that the bridge reserves for engine internals. */
export function isReservedMessageName(name: string): boolean {
	return name.startsWith('__null3d') || RESERVED_MESSAGE_NAMES.has(name);
}

/** Validates a message name: non-empty, bounded UTF-8 and not reserved. */
export function validateMessageName(name: unknown): void {
	if (typeof name !== 'string') throw new TypeError('a message name must be a string.');
	if (name.length === 0) throw new RangeError('a message name must not be empty.');
	const bytes = utf8ByteLength(name);
	if (bytes > MAX_MESSAGE_NAME_BYTES)
		throw new RangeError(
			`a message name may take at most ${MAX_MESSAGE_NAME_BYTES} UTF-8 bytes, not ${bytes}.`,
		);
	if (isReservedMessageName(name))
		throw new RangeError(`the message name "${name}" is reserved by the engine.`);
}

class StrictParser {
	private index = 0;

	constructor(private readonly text: string) {}

	parse(): unknown {
		this.skipWhitespace();
		if (this.index >= this.text.length) throw this.error('empty JSON value');
		const value = this.parseValue(0);
		this.skipWhitespace();
		if (this.index !== this.text.length) throw this.error('unexpected trailing data');
		return value;
	}

	private error(reason: string): StrictJsonError {
		return new StrictJsonError(reason, this.index);
	}

	private skipWhitespace(): void {
		while (this.index < this.text.length) {
			const code = this.text.charCodeAt(this.index);
			if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) this.index++;
			else break;
		}
	}

	private parseValue(depth: number): unknown {
		if (this.index >= this.text.length) throw this.error('unexpected end of input');
		const code = this.text.charCodeAt(this.index);
		if (code === 0x7b) return this.parseObject(depth + 1);
		if (code === 0x5b) return this.parseArray(depth + 1);
		if (code === 0x22) return this.parseString();
		if (code === 0x74) return this.parseLiteral('true', true);
		if (code === 0x66) return this.parseLiteral('false', false);
		if (code === 0x6e) return this.parseLiteral('null', null);
		if (code === 0x2d || (code >= 0x30 && code <= 0x39)) return this.parseNumber();
		throw this.error('unexpected character');
	}

	private parseLiteral(word: string, value: unknown): unknown {
		if (!this.text.startsWith(word, this.index)) throw this.error(`invalid literal`);
		this.index += word.length;
		return value;
	}

	private parseObject(depth: number): Record<string, unknown> {
		if (depth > MAX_MESSAGE_DEPTH)
			throw this.error(`JSON nesting is deeper than ${MAX_MESSAGE_DEPTH}`);
		this.index++;
		this.skipWhitespace();
		const result: Record<string, unknown> = {};
		const keys = new Set<string>();
		if (this.text.charCodeAt(this.index) === 0x7d) {
			this.index++;
			return result;
		}
		for (;;) {
			this.skipWhitespace();
			if (this.text.charCodeAt(this.index) !== 0x22)
				throw this.error('expected a quoted object key');
			const key = this.parseString();
			if (keys.has(key)) throw this.error(`duplicate object key "${key}"`);
			keys.add(key);
			this.skipWhitespace();
			if (this.text.charCodeAt(this.index) !== 0x3a) throw this.error('expected ":"');
			this.index++;
			this.skipWhitespace();
			Object.defineProperty(result, key, {
				value: this.parseValue(depth),
				enumerable: true,
				writable: true,
				configurable: true,
			});
			this.skipWhitespace();
			const next = this.text.charCodeAt(this.index);
			if (next === 0x2c) {
				this.index++;
				continue;
			}
			if (next === 0x7d) {
				this.index++;
				return result;
			}
			throw this.error('expected "," or "}"');
		}
	}

	private parseArray(depth: number): unknown[] {
		if (depth > MAX_MESSAGE_DEPTH)
			throw this.error(`JSON nesting is deeper than ${MAX_MESSAGE_DEPTH}`);
		this.index++;
		this.skipWhitespace();
		const result: unknown[] = [];
		if (this.text.charCodeAt(this.index) === 0x5d) {
			this.index++;
			return result;
		}
		for (;;) {
			this.skipWhitespace();
			result.push(this.parseValue(depth));
			this.skipWhitespace();
			const next = this.text.charCodeAt(this.index);
			if (next === 0x2c) {
				this.index++;
				continue;
			}
			if (next === 0x5d) {
				this.index++;
				return result;
			}
			throw this.error('expected "," or "]"');
		}
	}

	private parseString(): string {
		this.index++;
		let result = '';
		let pendingHigh = -1;
		const appendUnit = (unit: number): void => {
			if (pendingHigh >= 0) {
				if (!isLowSurrogate(unit)) throw this.error('lone high surrogate in string');
				result += String.fromCharCode(pendingHigh, unit);
				pendingHigh = -1;
				return;
			}
			if (isHighSurrogate(unit)) {
				pendingHigh = unit;
				return;
			}
			if (isLowSurrogate(unit)) throw this.error('lone low surrogate in string');
			result += String.fromCharCode(unit);
		};
		while (this.index < this.text.length) {
			const unit = this.text.charCodeAt(this.index);
			if (unit === 0x22) {
				if (pendingHigh >= 0) throw this.error('lone high surrogate in string');
				this.index++;
				return result;
			}
			if (unit === 0x5c) {
				const escapeAt = this.index;
				this.index++;
				if (this.index >= this.text.length) throw this.error('unterminated escape');
				const escapeCode = this.text.charCodeAt(this.index);
				this.index++;
				switch (escapeCode) {
					case 0x22:
						appendUnit(0x22);
						break;
					case 0x5c:
						appendUnit(0x5c);
						break;
					case 0x2f:
						appendUnit(0x2f);
						break;
					case 0x62:
						appendUnit(0x08);
						break;
					case 0x66:
						appendUnit(0x0c);
						break;
					case 0x6e:
						appendUnit(0x0a);
						break;
					case 0x72:
						appendUnit(0x0d);
						break;
					case 0x74:
						appendUnit(0x09);
						break;
					case 0x75: {
						if (this.index + 4 > this.text.length) throw this.error('short unicode escape');
						const hex = this.text.slice(this.index, this.index + 4);
						if (!/^[0-9a-fA-F]{4}$/.test(hex))
							throw new StrictJsonError('invalid unicode escape', escapeAt);
						this.index += 4;
						appendUnit(Number.parseInt(hex, 16));
						break;
					}
					default:
						throw new StrictJsonError('invalid escape', escapeAt);
				}
				continue;
			}
			if (unit < 0x20) throw this.error('unescaped control character in string');
			appendUnit(unit);
			this.index++;
		}
		throw this.error('unterminated string');
	}

	private parseNumber(): number {
		const start = this.index;
		if (this.text.charCodeAt(this.index) === 0x2d) this.index++;
		const first = this.text.charCodeAt(this.index);
		if (first === 0x30) {
			this.index++;
			const next = this.text.charCodeAt(this.index);
			if (next >= 0x30 && next <= 0x39) throw this.error('leading zero in number');
		} else if (first >= 0x31 && first <= 0x39) {
			while (this.index < this.text.length) {
				const code = this.text.charCodeAt(this.index);
				if (code < 0x30 || code > 0x39) break;
				this.index++;
			}
		} else {
			throw this.error('invalid number');
		}
		if (this.text.charCodeAt(this.index) === 0x2e) {
			this.index++;
			const digitStart = this.index;
			while (this.index < this.text.length) {
				const code = this.text.charCodeAt(this.index);
				if (code < 0x30 || code > 0x39) break;
				this.index++;
			}
			if (this.index === digitStart) throw this.error('missing fraction digits');
		}
		const exp = this.text.charCodeAt(this.index);
		if (exp === 0x65 || exp === 0x45) {
			this.index++;
			const sign = this.text.charCodeAt(this.index);
			if (sign === 0x2b || sign === 0x2d) this.index++;
			const digitStart = this.index;
			while (this.index < this.text.length) {
				const code = this.text.charCodeAt(this.index);
				if (code < 0x30 || code > 0x39) break;
				this.index++;
			}
			if (this.index === digitStart) throw this.error('missing exponent digits');
		}
		const value = Number(this.text.slice(start, this.index));
		if (!Number.isFinite(value)) throw new StrictJsonError('number is out of finite range', start);
		return value;
	}
}

/**
 * Parses one JSON value with strict rules: one top-level value, no trailing data, no duplicate
 * object keys, finite numbers, valid UTF-16 strings, bounded depth and UTF-8 size.
 */
export function parseStrictJson(text: string): unknown {
	if (typeof text !== 'string') throw new TypeError('JSON text must be a string.');
	if (text.length === 0) throw new StrictJsonError('empty JSON value', 0);
	if (utf8ByteLength(text) > MAX_MESSAGE_BYTES)
		throw new StrictJsonError(`JSON payload exceeds ${MAX_MESSAGE_BYTES} UTF-8 bytes`, 0);
	return new StrictParser(text).parse();
}

/** Rejects a value that is not JSON-compatible or has invalid bounds. */
function checkValue(value: unknown, depth: number, seen: Set<object>): void {
	if (value === null) return;
	switch (typeof value) {
		case 'boolean':
			return;
		case 'string':
			assertValidStringUnits(value);
			return;
		case 'number':
			if (!Number.isFinite(value)) throw new RangeError('a JSON number must be finite.');
			return;
		case 'object':
			break;
		default:
			throw new TypeError(`a value of type ${typeof value} cannot be serialized as JSON.`);
	}
	if (Array.isArray(value)) {
		if (depth + 1 > MAX_MESSAGE_DEPTH)
			throw new RangeError(`JSON nesting is deeper than ${MAX_MESSAGE_DEPTH}.`);
		if (seen.has(value)) throw new TypeError('a JSON value must not contain a cycle.');
		seen.add(value);
		for (const item of value) checkValue(item, depth + 1, seen);
		seen.delete(value);
		return;
	}
	const prototype = Object.getPrototypeOf(value) as unknown;
	if (prototype !== Object.prototype && prototype !== null)
		throw new TypeError('a JSON object must be a plain object.');
	if (Object.getOwnPropertySymbols(value).length > 0)
		throw new TypeError('a JSON object must not have symbol keys.');
	if (depth + 1 > MAX_MESSAGE_DEPTH)
		throw new RangeError(`JSON nesting is deeper than ${MAX_MESSAGE_DEPTH}.`);
	if (seen.has(value)) throw new TypeError('a JSON value must not contain a cycle.');
	seen.add(value);
	for (const key of Object.keys(value)) {
		assertValidStringUnits(key);
		checkValue((value as Record<string, unknown>)[key], depth + 1, seen);
	}
	seen.delete(value);
}

/** Serializes a JSON-compatible value with strict type, depth and size checks. */
export function serializeStrictJson(value: unknown): string {
	checkValue(value, 0, new Set());
	let text: string;
	try {
		text = JSON.stringify(value);
	} catch (error) {
		throw new TypeError(`the value cannot be serialized as JSON: ${String(error)}`);
	}
	if (typeof text !== 'string') throw new TypeError('the value cannot be serialized as JSON.');
	if (utf8ByteLength(text) > MAX_MESSAGE_BYTES)
		throw new RangeError(`JSON payload exceeds ${MAX_MESSAGE_BYTES} UTF-8 bytes.`);
	return text;
}
