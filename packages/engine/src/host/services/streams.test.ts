import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
	deflateRawSync,
	deflateSync,
	gunzipSync,
	gzipSync,
	inflateRawSync,
	inflateSync,
} from 'node:zlib';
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

	test('reports native compression unavailable on a host without the zlib hooks', async () => {
		expect(nativeDecompressionAvailable()).toBe(false);
		expect(nativeCompressionAvailable()).toBe(false);
		await expect(nativeDecompress('gzip', new Uint8Array())).rejects.toThrow(/zlibInflate/);
		await expect(nativeCompress('gzip', new Uint8Array())).rejects.toThrow(/zlibDeflate/);
	});
});

describe('the native stream helpers', () => {
	// The host's hooks, backed by Bun's zlib: the inflate keeps at most its limit of plain bytes.
	const unpack = { gzip: gunzipSync, deflate: inflateSync, 'deflate-raw': inflateRawSync };
	const pack = { gzip: gzipSync, deflate: deflateSync, 'deflate-raw': deflateRawSync };
	const inflated: number[] = [];
	beforeEach(() => {
		inflated.length = 0;
		(globalThis as { __null3dHost?: unknown }).__null3dHost = {
			zlibInflate(format: keyof typeof unpack, bytes: Uint8Array, maxBytes: number) {
				inflated.push(maxBytes);
				const plain = new Uint8Array(unpack[format](bytes));
				return plain.slice(0, Math.min(plain.length, maxBytes)).buffer;
			},
			zlibDeflate(format: keyof typeof pack, bytes: Uint8Array) {
				return new Uint8Array(pack[format](bytes)).slice().buffer;
			},
		};
	});
	afterEach(() => {
		delete (globalThis as { __null3dHost?: unknown }).__null3dHost;
	});

	test('reports the zlib formats and no others', () => {
		expect(nativeDecompressionAvailable()).toBe(true);
		expect(nativeCompressionAvailable()).toBe(true);
		for (const format of ['gzip', 'deflate', 'deflate-raw'])
			expect(nativeDecompressionAvailable(format)).toBe(true);
		expect(nativeDecompressionAvailable('zstd')).toBe(false);
	});

	test('answers as the web helpers do, limits included', async () => {
		const source = new Uint8Array(4096).map((_, at) => (at * 7) % 251);
		const limits = [
			undefined,
			{ limit: 16 },
			{ limit: source.length },
			{ limit: (head: Uint8Array) => (head[1] as number) * 10, headBytes: 8 },
			{ limit: () => 1, headBytes: source.length + 1 },
		];
		for (const format of ['gzip', 'deflate', 'deflate-raw']) {
			const packed = await nativeCompress(format, source);
			expect((await decompress(format, packed)).bytes).toEqual(source);
			for (const limit of limits)
				expect(await nativeDecompress(format, packed, limit)).toEqual(
					await decompress(format, packed, limit),
				);
		}
	});

	test('asks the host for one byte past a limit, and for the head first', async () => {
		const packed = gzipSync(new Uint8Array(100).fill(3));
		await nativeDecompress('gzip', packed, { limit: 40 });
		expect(inflated).toEqual([41]);
		inflated.length = 0;
		await nativeDecompress('gzip', packed, { limit: () => 50, headBytes: 4 });
		expect(inflated).toEqual([4, 51]);
	});

	test('refuses a format that zlib lacks', async () => {
		await expect(nativeDecompress('zstd', new Uint8Array())).rejects.toThrow(
			/does not support zstd/,
		);
		await expect(nativeCompress('zstd', new Uint8Array())).rejects.toThrow(/does not support zstd/);
	});
});
