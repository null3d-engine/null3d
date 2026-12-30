// The PNG helpers: an image of any 8-bit kind comes back as RGBA, so a browser's screenshot, which
// is often RGB, can be read beside the engine's own frames.
import { describe, expect, it } from 'bun:test';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { encode } from 'fast-png';
import { pngPixels } from './assets/images.js';
import { decodePng, decodePngFile, decodePngRgba, encodePng, encodeSmallPng } from './png.js';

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

	it('refuses an image with a palette, whose bytes are no colors', () => {
		const png = encode({
			width: 2,
			height: 1,
			data: new Uint8Array([0, 1]),
			channels: 1,
			depth: 8,
			palette: [
				[255, 0, 0],
				[0, 0, 255],
			],
		});
		expect(() => decodePngRgba(png, 'the image')).toThrow('the image has a palette');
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
	return { rows, zlib, png: pngFile(width, height, 8, 0, false, [chunk('IDAT', zlib)]) };
}

/** A PNG chunk of a type and its contents, with its check. */
function chunk(type: string, data: Uint8Array) {
	const out = new Uint8Array(data.length + 12);
	const view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	out.set(new TextEncoder().encode(type), 4);
	out.set(data, 8);
	view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
	return out;
}

/** A PNG file: its header chunk for a size, depth, color type and interlace, the chunks, and its end. */
function pngFile(
	width: number,
	height: number,
	depth: number,
	type: number,
	interlaced: boolean,
	chunks: Uint8Array[],
) {
	const header = new Uint8Array(13);
	new DataView(header.buffer).setUint32(0, width);
	new DataView(header.buffer).setUint32(4, height);
	header.set([depth, type, 0, 0, interlaced ? 1 : 0], 8);
	return Buffer.concat([
		Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
		chunk('IHDR', header),
		...chunks,
		chunk('IEND', new Uint8Array(0)),
	]);
}

/** The passes of an interlaced image: each one's first column and row, and its steps. */
const ADAM7 = [
	[0, 0, 8, 8],
	[4, 0, 8, 8],
	[0, 4, 4, 8],
	[2, 0, 4, 4],
	[0, 2, 2, 4],
	[1, 0, 2, 2],
	[0, 1, 1, 2],
] as const;

/** The channels of each color type. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** The colors of the fixtures' palette, with the alphas that its transparency chunk gives. */
const PALETTE = [
	[0, 17, 34, 0],
	[51, 68, 85, 128],
	[102, 119, 136, 255],
	[153, 170, 187, 255],
	[204, 221, 238, 255],
];

/**
 * Random samples for an image of a size, depth and color type, as a PNG file would hold them,
 * and the file. Each row of each pass takes the filter types in turn, so every type follows every
 * other, and the first row of a pass takes each type too.
 */
function filteredPng(
	width: number,
	height: number,
	depth: number,
	type: number,
	interlaced: boolean,
) {
	const channels = CHANNELS[type] as number;
	const bits = depth * channels;
	let seed = depth * 31 + type * 7 + (interlaced ? 1 : 0);
	const random = () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed >>> 8;
	};
	// A palette image's indices name the five colors of its palette.
	const top = type === 3 ? Math.min(5, 2 ** depth) : 2 ** depth;
	const samples = Array.from({ length: width * height * channels }, () => random() % top);
	// A row of texels from the image's samples, packed as the file packs them.
	const packed = (texels: number[]) => {
		const out = new Uint8Array(Math.ceil((texels.length * channels * depth) / 8));
		texels.forEach((t, k) => {
			for (let c = 0; c < channels; c++) {
				const value = samples[t * channels + c] as number;
				const bit = (k * channels + c) * depth;
				if (depth === 16) out.set([value >> 8, value & 255], bit / 8);
				else out[bit >> 3] = (out[bit >> 3] as number) | (value << (8 - depth - (bit & 7)));
			}
		});
		return out;
	};
	const step = Math.max(1, bits >> 3);
	const passes = interlaced ? ADAM7 : ([[0, 0, 1, 1]] as const);
	const rows: Uint8Array[] = [];
	let filter = 0;
	for (const [x0, y0, dx, dy] of passes) {
		let above: Uint8Array | null = null;
		for (let y = y0; y < height; y += dy) {
			const texels = [];
			for (let x = x0; x < width; x += dx) texels.push(y * width + x);
			if (texels.length === 0) continue;
			const row = packed(texels);
			const prior: Uint8Array = above ?? new Uint8Array(row.length);
			const out = new Uint8Array(row.length + 1);
			out[0] = filter;
			for (let i = 0; i < row.length; i++) {
				const left = i < step ? 0 : (row[i - step] as number);
				const up = prior[i] as number;
				const corner = i < step ? 0 : (prior[i - step] as number);
				const p = left + up - corner;
				const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
				const guess = [
					0,
					left,
					up,
					(left + up) >> 1,
					pa <= pb && pa <= pc ? left : pb <= pc ? up : corner,
				][filter] as number;
				out[i + 1] = ((row[i] as number) - guess) & 255;
			}
			rows.push(out);
			above = row;
			filter = (filter + 1) % 5;
		}
	}
	const chunks = [chunk('IDAT', deflateSync(Buffer.concat(rows)))];
	if (type === 3)
		chunks.unshift(
			chunk('PLTE', Uint8Array.from(PALETTE.flatMap((color) => color.slice(0, 3)))),
			// The colors past the transparency chunk's end stay opaque.
			chunk(
				'tRNS',
				Uint8Array.from(PALETTE.slice(0, 2), (color) => color[3] as number),
			),
		);
	const all = Array.from({ length: height }, (_, y) =>
		packed(Array.from({ length: width }, (_, x) => y * width + x)),
	);
	return {
		png: pngFile(width, height, depth, type, interlaced, chunks),
		rows: Buffer.concat(all),
		samples,
	};
}

describe('encodeSmallPng', () => {
	/** A picture of 48 by 32 texels, whose sample at each place `at` gives. */
	const picture = (at: (x: number, y: number, channel: number) => number) => {
		const [width, height] = [48, 32];
		const data = new Uint8Array(width * height * 4);
		for (let i = 0; i < data.length; i++)
			data[i] = at((i >> 2) % width, Math.floor(i / 4 / width), i % 4);
		return { width, height, data };
	};
	// Each picture suits another row filter: plain noise, steps across, steps down, and slopes.
	const pictures = {
		noise: picture((x, y, c) => (x * 7919 + y * 104_729 + c * 31) ** 2 % 251),
		across: picture((x, y, c) => x * x * 3 + ((y * y * 57) & 255) + c),
		down: picture((x, y, c) => y * y * 3 + ((x * x * 57) & 255) + c),
		slope: picture((x, y, c) => x * 5 + y * 3 + ((x * y) >> 4) + c * 40),
	};

	it('keeps every pixel, whichever row filter packs the picture best', () => {
		for (const [name, image] of Object.entries(pictures))
			expect(decodePng(encodeSmallPng(image), name)).toEqual(image);
	});

	it('writes a check sum that belongs to each chunk', () => {
		const bytes = Buffer.from(encodeSmallPng(pictures.slope));
		for (let at = 8; at < bytes.length; at += bytes.readUInt32BE(at) + 12) {
			const end = at + 8 + bytes.readUInt32BE(at);
			expect(bytes.readUInt32BE(end)).toBe(crc32(bytes.subarray(at + 4, end)));
		}
	});

	it('writes a smooth picture into fewer bytes than the plain writer', () => {
		expect(encodeSmallPng(pictures.slope).length).toBeLessThan(
			encodePng(pictures.slope).length / 2,
		);
	});
});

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
			(_, i) => rows[i + Math.floor(i / width) + 1] as number,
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

	it('undoes every row filter at every depth and color type, interlaced or not', () => {
		const forms = [
			[0, 1],
			[0, 2],
			[0, 4],
			[0, 8],
			[0, 16],
			[2, 8],
			[2, 16],
			[3, 1],
			[3, 4],
			[3, 8],
			[4, 8],
			[4, 16],
			[6, 8],
			[6, 16],
		] as const;
		for (const [type, depth] of forms)
			for (const interlaced of [false, true]) {
				const { png, rows, samples } = filteredPng(13, 11, depth, type, interlaced);
				const read = decodePngFile(png);
				const form = `color type ${type} at ${depth} bits${interlaced ? ', interlaced' : ''}`;
				expect([form, read.width, read.height, read.depth, read.channels]).toEqual([
					form,
					13,
					11,
					depth,
					CHANNELS[type] as number,
				]);
				if (depth === 16) expect([form, ...read.data]).toEqual([form, ...samples]);
				else expect([form, ...read.data]).toEqual([form, ...rows]);
			}
	});

	it('gives a palette image its colors, with the alphas that the file gives', () => {
		const read = decodePngFile(filteredPng(4, 4, 8, 3, false).png);
		expect(read.palette).toEqual(PALETTE);
	});

	it('refuses a row whose filter type no PNG uses', () => {
		const rows = Uint8Array.of(5, 1, 2);
		const png = pngFile(2, 1, 8, 0, false, [chunk('IDAT', deflateSync(rows))]);
		expect(() => decodePngFile(png)).toThrow('a row gives filter type 5');
	});
});

describe('pngPixels', () => {
	it('gives each texel of a palette image its color and alpha, at every depth', () => {
		for (const depth of [1, 2, 4, 8])
			for (const interlaced of [false, true]) {
				const { png, samples } = filteredPng(13, 11, depth, 3, interlaced);
				const { data } = pngPixels(decodePngFile(png));
				expect([depth, interlaced, ...data]).toEqual([
					depth,
					interlaced,
					...samples.flatMap((k) => PALETTE[k] as number[]),
				]);
			}
	});
});
