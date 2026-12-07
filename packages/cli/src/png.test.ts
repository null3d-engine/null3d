// The PNG helpers: an image of any 8-bit kind comes back as RGBA, so a browser's screenshot, which
// is often RGB, can be read beside the engine's own frames.
import { describe, expect, it } from 'bun:test';
import { crc32, inflateSync } from 'node:zlib';
import { decode, encode } from 'fast-png';
import { decodePng, decodePngFile, decodePngRgba, storedImageData } from './png.js';

/** A 2 by 2 image of `channels` bytes a pixel, whose bytes rise by ten each. */
function image(channels: number) {
	const width = 2;
	const height = 2;
	const data = new Uint8Array(width * height * channels);
	for (let i = 0; i < data.length; i++) data[i] = (i * 10) % 256;
	return { width, height, data, png: encode({ width, height, data, channels, depth: 8 }) };
}

describe('decodePngRgba', () => {
	it('widens an RGB image to RGBA, with an opaque alpha', () => {
		const read = decodePngRgba(image(3).png, 'the image');
		expect(read.width).toBe(2);
		expect(read.height).toBe(2);
		expect([...read.data]).toEqual([
			0, 10, 20, 255, 30, 40, 50, 255, 60, 70, 80, 255, 90, 100, 110, 255,
		]);
	});

	it('widens a grey image to RGBA', () => {
		const read = decodePngRgba(image(1).png, 'the image');
		expect([...read.data]).toEqual([
			0, 0, 0, 255, 10, 10, 10, 255, 20, 20, 20, 255, 30, 30, 30, 255,
		]);
	});

	it('keeps a grey image its own alpha', () => {
		const read = decodePngRgba(image(2).png, 'the image');
		expect([...read.data]).toEqual([0, 0, 0, 10, 20, 20, 20, 30, 40, 40, 40, 50, 60, 60, 60, 70]);
	});

	it('returns an RGBA image as it is', () => {
		const source = image(4);
		expect([...decodePngRgba(source.png, 'the image').data]).toEqual([...source.data]);
	});

	it('leaves decodePng strict, so a reference image of the wrong kind is still refused', () => {
		expect(() => decodePng(image(3).png, 'the image')).toThrow('is not an 8-bit RGBA image');
	});
});

/**
 * A PNG file of a grey image whose image data is one deflate block of Huffman-coded literals, as
 * some encoders write: each 0 byte takes one bit and each 1 byte two, so a short block holds many
 * rows. The image's last rows hold 1s.
 */
function literalBlockPng(width: number, height: number) {
	const rows = new Uint8Array(height * (width + 1));
	for (let y = Math.floor(height * 0.9); y < height; y++)
		rows.fill(1, y * (width + 1) + 1, (y + 1) * (width + 1));
	const bits: number[] = [];
	// A value's bits, low bit first, as deflate writes header fields.
	const value = (v: number, count: number) => {
		for (let k = 0; k < count; k++) bits.push((v >> k) & 1);
	};
	// A Huffman code's bits, high bit first.
	const code = (text: string) => {
		for (const c of text) bits.push(c === '1' ? 1 : 0);
	};
	// A final block of dynamic codes: 257 literal and length codes, 1 distance code, and the code
	// length codes up to the one for length 1.
	value(1, 1);
	value(2, 2);
	value(0, 5);
	value(0, 5);
	value(14, 4);
	// The code length codes' lengths, in deflate's order: code 18 takes 1 bit, codes 1 and 2 take 2.
	const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1];
	for (const symbol of order) value(symbol === 18 ? 1 : symbol === 1 || symbol === 2 ? 2 : 0, 3);
	// Literal 0 takes 1 bit, literal 1 and the block's end take 2, and the one distance code 1.
	code('10');
	code('11');
	code('0');
	value(138 - 11, 7);
	code('0');
	value(116 - 11, 7);
	code('11');
	code('10');
	for (const byte of rows) code(byte === 0 ? '0' : '10');
	code('11');
	while (bits.length % 8 !== 0) bits.push(0);
	const block = Uint8Array.from({ length: bits.length / 8 }, (_, i) =>
		bits.slice(i * 8, i * 8 + 8).reduce((sum, bit, k) => sum | (bit << k), 0),
	);
	let a = 1;
	let b = 0;
	for (const byte of rows) {
		a = (a + byte) % 65521;
		b = (b + a) % 65521;
	}
	const zlib = new Uint8Array(block.length + 6);
	zlib.set([0x78, 0x01]);
	zlib.set(block, 2);
	new DataView(zlib.buffer).setUint32(block.length + 2, ((b << 16) | a) >>> 0);
	const chunk = (type: string, data: Uint8Array) => {
		const out = new Uint8Array(data.length + 12);
		const view = new DataView(out.buffer);
		view.setUint32(0, data.length);
		out.set(new TextEncoder().encode(type), 4);
		out.set(data, 8);
		view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
		return out;
	};
	const header = new Uint8Array(13);
	new DataView(header.buffer).setUint32(0, width);
	new DataView(header.buffer).setUint32(4, height);
	header.set([8, 0, 0, 0, 0], 8);
	return {
		rows,
		zlib,
		png: Buffer.concat([
			Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
			chunk('IHDR', header),
			chunk('IDAT', zlib),
			chunk('IEND', new Uint8Array(0)),
		]),
	};
}

describe('decodePngFile', () => {
	it('reads every row of image data whose deflate block holds a long run of literal bytes', () => {
		const width = 512;
		const height = 400;
		const { rows, zlib, png } = literalBlockPng(width, height);
		expect(inflateSync(zlib).equals(Buffer.from(rows))).toBe(true);
		const read = decodePngFile(png);
		expect(read.width).toBe(width);
		const pixels = Uint8Array.from(
			{ length: width * height },
			(_, i) => rows[i + Math.floor(i / width) + 1]!,
		);
		expect(Buffer.from(read.data as Uint8Array).equals(Buffer.from(pixels))).toBe(true);
	});

	it('reads a large image of noise to the same pixels', () => {
		const width = 512;
		const data = new Uint8Array(width * width * 3);
		let seed = 1;
		for (let i = 0; i < data.length; i++) {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			data[i] = seed >>> 24;
		}
		const png = encode({ width, height: width, data, channels: 3, depth: 8 });
		const read = decodePngFile(png);
		expect(read.width).toBe(width);
		expect(Buffer.compare(Buffer.from(read.data as Uint8Array), Buffer.from(data))).toBe(0);
	});

	it('gives fast-png a file whose chunks carry valid checks', () => {
		const { rows, png } = literalBlockPng(64, 64);
		expect(decode(storedImageData(png, rows), { checkCrc: true }).width).toBe(64);
	});
});
