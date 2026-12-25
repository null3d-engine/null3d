import { describe, expect, test } from 'bun:test';
import { FEATURE_STATS_MESSAGE } from '../../shared/feature-stats.ts';
import { RESIDENT_WAIT } from '../../shared/texture-progress.ts';
import { VIDEO_FOLLOW, VIDEO_FRAME } from '../../shared/videos.ts';
import {
	isReservedMessageName,
	MAX_MESSAGE_BYTES,
	MAX_MESSAGE_DEPTH,
	MAX_MESSAGE_NAME_BYTES,
	parseStrictJson,
	StrictJsonError,
	serializeStrictJson,
	utf8ByteLength,
	validateMessageName,
} from './strict-json.ts';

describe('strict JSON', () => {
	test('parses strict JSON values and keeps object order', () => {
		expect(parseStrictJson('null')).toBeNull();
		expect(parseStrictJson('true')).toBe(true);
		expect(parseStrictJson(' false ')).toBe(false);
		expect(parseStrictJson('123')).toBe(123);
		expect(parseStrictJson('-12.5e2')).toBe(-1250);
		expect(parseStrictJson('"hé\\n\\u2713"')).toBe('hé\n✓');
		expect(parseStrictJson('"\\uD83D\\uDE00"')).toBe('😀');
		const object = parseStrictJson('{"a":1,"b":[true,null,{"c":"d"}]}');
		expect(object).toEqual({ a: 1, b: [true, null, { c: 'd' }] });
		expect(Object.keys(object as Record<string, unknown>)).toEqual(['a', 'b']);
		expect(parseStrictJson('{"__proto__":1}')).toEqual(Object.fromEntries([['__proto__', 1]]));
	});

	test('rejects duplicate keys, trailing data and malformed syntax', () => {
		expect(() => parseStrictJson('{"a":1,"a":2}')).toThrow(/duplicate object key/);
		expect(() => parseStrictJson('{"a":1}x')).toThrow(/trailing/);
		expect(() => parseStrictJson('')).toThrow(/empty/);
		expect(() => parseStrictJson('01')).toThrow(/leading zero/);
		expect(() => parseStrictJson('+1')).toThrow(/unexpected character/);
		expect(() => parseStrictJson('1.')).toThrow(/fraction/);
		expect(() => parseStrictJson('1e')).toThrow(/exponent/);
		expect(() => parseStrictJson('NaN')).toThrow(/unexpected character/);
		expect(() => parseStrictJson('"\u0001"')).toThrow(/control character/);
		expect(() => parseStrictJson('"\\x"')).toThrow(/invalid escape/);
		expect(() => parseStrictJson('"\\u12G4"')).toThrow(/unicode escape/);
		expect(() => parseStrictJson('"unterminated')).toThrow(/unterminated/);
		expect(() => parseStrictJson('{"a":}')).toThrow();
		expect(() => parseStrictJson('[1,]')).toThrow();
	});

	test('rejects non-finite numbers and lone surrogates', () => {
		expect(() => parseStrictJson('1e400')).toThrow(/finite/);
		expect(() => parseStrictJson('-1e400')).toThrow(/finite/);
		expect(() => parseStrictJson('"\\uD800"')).toThrow(/lone high surrogate/);
		expect(() => parseStrictJson('"\\uDC00"')).toThrow(/lone low surrogate/);
		expect(() => parseStrictJson(`"${String.fromCharCode(0xd800)}"`)).toThrow(/surrogate/);
		expect(() => parseStrictJson(`"${String.fromCharCode(0xdc00)}"`)).toThrow(/surrogate/);
		expect(() => parseStrictJson(`{"${String.fromCharCode(0xd800)}":1}`)).toThrow(/surrogate/);
		expect(() => utf8ByteLength(`a${String.fromCharCode(0xd800)}`)).toThrow(StrictJsonError);
	});

	test('enforces depth and size bounds', () => {
		const nested = (depth: number) => '['.repeat(depth) + '0' + ']'.repeat(depth);
		expect(parseStrictJson(nested(MAX_MESSAGE_DEPTH))).toBeDefined();
		expect(() => parseStrictJson(nested(MAX_MESSAGE_DEPTH + 1))).toThrow(/nesting/);
		const big = `"${'a'.repeat(MAX_MESSAGE_BYTES + 1)}"`;
		expect(() => parseStrictJson(big)).toThrow(/exceeds/);
	});

	test('serializes JSON-compatible values and rejects other values', () => {
		expect(serializeStrictJson({ b: 1, a: [true, null, 'x'] })).toBe('{"b":1,"a":[true,null,"x"]}');
		expect(serializeStrictJson(null)).toBe('null');
		expect(serializeStrictJson(Object.create(null))).toBe('{}');
		const cycle: Record<string, unknown> = {};
		cycle.self = cycle;
		expect(() => serializeStrictJson(cycle)).toThrow(/cycle/);
		expect(() => serializeStrictJson(undefined)).toThrow(/cannot be serialized/);
		expect(() => serializeStrictJson(() => 1)).toThrow(/cannot be serialized/);
		expect(() => serializeStrictJson(Symbol('x'))).toThrow(/cannot be serialized/);
		expect(() => serializeStrictJson(10n)).toThrow(/cannot be serialized/);
		expect(() => serializeStrictJson(Number.NaN)).toThrow(/finite/);
		expect(() => serializeStrictJson(Number.POSITIVE_INFINITY)).toThrow(/finite/);
		expect(() => serializeStrictJson(new Date())).toThrow(/plain object/);
		expect(() => serializeStrictJson(new Uint8Array([1]))).toThrow(/plain object/);
		expect(() => serializeStrictJson({ [Symbol('s')]: 1 })).toThrow(/symbol keys/);
		expect(() => serializeStrictJson(`a${String.fromCharCode(0xdc00)}`)).toThrow(/surrogate/);
		let deep: unknown = 0;
		for (let i = 0; i < MAX_MESSAGE_DEPTH; i++) deep = [deep];
		expect(serializeStrictJson(deep)).toBeDefined();
		expect(() => serializeStrictJson([deep])).toThrow(/nesting/);
		expect(() => serializeStrictJson('a'.repeat(MAX_MESSAGE_BYTES + 1))).toThrow(/exceeds/);
	});

	test('validates message names and reserved names', () => {
		expect(() => validateMessageName('score')).not.toThrow();
		expect(() => validateMessageName('')).toThrow(/empty/);
		expect(() => validateMessageName(3)).toThrow(/string/);
		expect(() => validateMessageName('a'.repeat(MAX_MESSAGE_NAME_BYTES + 1))).toThrow(/bytes/);
		expect(() => validateMessageName('__null3dThing')).toThrow(/reserved/);
		expect(() => validateMessageName('null3d:feature-stats')).toThrow(/reserved/);
		expect(() => validateMessageName('null3d:video-follow')).toThrow(/reserved/);
		expect(() => validateMessageName('null3d:resident-wait')).toThrow(/reserved/);
		expect(() => validateMessageName(`a${String.fromCharCode(0xd800)}`)).toThrow(/surrogate/);
		for (const name of [FEATURE_STATS_MESSAGE, VIDEO_FRAME, VIDEO_FOLLOW, RESIDENT_WAIT])
			expect(isReservedMessageName(name)).toBe(true);
	});
});
