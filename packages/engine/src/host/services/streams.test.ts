import { describe, expect, test } from 'bun:test';
import {
	compress as nativeCompress,
	compressionAvailable as nativeCompressionAvailable,
	decompress as nativeDecompress,
	decompressionAvailable as nativeDecompressionAvailable,
} from './streams.native.ts';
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
		let calls = 0;
		await decompress('gzip', packed, {
			limit: (head) => {
				calls++;
				return head.length;
			},
			headBytes: 32,
		});
		expect(calls).toBe(1);
	});

	test('reports an unsupported format as unavailable', async () => {
		expect(decompressionAvailable('no-such-format')).toBe(false);
		await expect(decompress('no-such-format', new Uint8Array())).rejects.toThrow(
			/cannot decompress/,
		);
	});

	test('reports the native stream wrappers unavailable and rejects work', async () => {
		expect(nativeDecompressionAvailable()).toBe(false);
		expect(nativeCompressionAvailable()).toBe(false);
		await expect(nativeDecompress()).rejects.toThrow(/not available/);
		await expect(nativeCompress()).rejects.toThrow(/not available/);
	});
});
