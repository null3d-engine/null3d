import { describe, expect, test } from 'bun:test';
import { compress, compressionAvailable, decompress, decompressionAvailable } from './streams.ts';

describe('the stream helpers', () => {
	test('round-trip bytes through gzip', async () => {
		expect(compressionAvailable()).toBe(true);
		expect(decompressionAvailable()).toBe(true);
		const source = new Uint8Array(4096).map((_, at) => at % 251);
		const packed = await compress('gzip', source);
		const { bytes, more } = await decompress('gzip', packed);
		expect(more).toBe(false);
		expect(bytes).toEqual(source);
	});

	test('stops at the limit and reports that more bytes remain', async () => {
		const source = new Uint8Array(1024).fill(7);
		const packed = await compress('gzip', source);
		const fixed = await decompress('gzip', packed, { limit: 16 });
		expect(fixed.more).toBe(true);
		expect(fixed.bytes).toEqual(new Uint8Array(16).fill(7));
		const measure = await decompress('gzip', packed, {
			limit: (head) => head.length,
			headBytes: 32,
		});
		expect(measure.more).toBe(true);
		expect(measure.bytes).toEqual(new Uint8Array(32).fill(7));
	});
});
