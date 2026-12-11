import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ktx2Header, transcodeLevel } from '../../../../tests/lib/basis-transcoder.ts';
import { cutoutCover, needlePicture, texelCover } from '../../../../tests/lib/cutout-cover.ts';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { encodePng } from '../png.js';
import { ENCODER_FILES, encodeTexture, texturePixels } from './encoder.js';
import {
	decodeImage,
	linearToSrgb,
	nearestPowerOfTwo,
	resizeImage,
	srgbToLinear,
	textureSize,
} from './images.js';

// Texture encodes take seconds each on a busy machine or a CI runner of four cores.
setDefaultTimeout(scaledBudget(60_000));

/**
 * The files of the Basis Universal v2.50 encoder build that the tool ships, by SHA-256: the
 * official release's sources (tag v2_50, commit 9bebe16), built by `tools/build-basis-encoder.ts`
 * with the cap on a simple compressor's source texels raised for a 4096-pixel square. Every
 * texture under the release's cap encodes to the same bytes as the release's own build, which the
 * tool checks.
 */
const SHIPPED_BUILD = {
	glue: 'c76a0df08f9f89e44ce5f436114796135333c36ed95cac83e4b24dc833b07284',
	wasm: '8bd001bcbd01680bb3c776cb8c866ecc5e9acf42d5eef446fb42b3797f224211',
};

/** A picture of 64 x 64 texels: soft color bands, with a dark ring. */
function picture(width = 64, height = 64) {
	const data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const ring = Math.abs(Math.hypot(x - width / 2, y - height / 2) - width / 4) < 2;
			data.set(
				ring ? [20, 20, 30, 255] : [(x * 255) / (width - 1), (y * 255) / (height - 1), 140, 255],
				(y * width + x) * 4,
			);
		}
	return { width, height, data };
}

/** The mean difference of the color channels of two RGBA8 images, from 0 to 255. */
function meanError(a: Uint8Array, b: Uint8Array) {
	let sum = 0;
	for (let i = 0; i < a.length; i++) if (i % 4 !== 3) sum += Math.abs(a[i]! - b[i]!);
	return sum / ((a.length / 4) * 3);
}

describe('the encoder', () => {
	it('is the Basis Universal 2.50 build that raises the source cap for 4096', () => {
		const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
		expect({ glue: hash(ENCODER_FILES.glue), wasm: hash(ENCODER_FILES.wasm) }).toEqual(
			SHIPPED_BUILD,
		);
	});

	it('writes ETC1S color maps with every mip level, which transcode to the source picture', async () => {
		const source = picture();
		const texture = await encodeTexture({
			bytes: encodePng(source),
			mimeType: 'image/png',
			kind: 'color',
			codec: 'etc1s',
			maxSide: 2048,
		});
		expect(ktx2Header(texture.ktx2)).toEqual({
			vkFormat: 0,
			width: 64,
			height: 64,
			levels: 7,
			supercompression: 1,
		});
		const { srgb, out } = await transcodeLevel(texture.ktx2);
		expect(srgb).toBe(true);
		// ETC1S at its default quality strays by about 6 of 255 on this picture's gradients.
		expect(meanError(out, source.data)).toBeLessThan(8);
		expect(texture.alpha).toBe(false);
	});

	it('writes UASTC normal maps in linear values with Zstandard, closer to the source', async () => {
		const source = picture();
		const texture = await encodeTexture({
			bytes: encodePng(source),
			mimeType: 'image/png',
			kind: 'normal',
			codec: 'uastc',
			maxSide: 2048,
		});
		expect(ktx2Header(texture.ktx2)).toMatchObject({ vkFormat: 0, levels: 7, supercompression: 2 });
		const { srgb, out } = await transcodeLevel(texture.ktx2);
		expect(srgb).toBe(false);
		// The encoder renormalizes each texel as a normal, so compare it with the renormalized picture.
		const normal = Uint8Array.from(source.data);
		for (let i = 0; i < normal.length; i += 4) {
			const v = [0, 1, 2].map((c) => (normal[i + c]! / 255) * 2 - 1);
			const length = Math.hypot(...v) || 1;
			for (let c = 0; c < 3; c++) normal[i + c] = Math.round(((v[c]! / length) * 0.5 + 0.5) * 255);
		}
		expect(meanError(out, normal)).toBeLessThan(3);
	});

	it('resizes a picture to powers of two within the largest side, and keeps its alpha', async () => {
		const source = picture(100, 40);
		for (let i = 3; i < source.data.length; i += 8) source.data[i] = 128;
		const job = {
			bytes: encodePng(source),
			mimeType: 'image/png',
			kind: 'color',
			codec: 'etc1s',
			maxSide: 64,
		} as const;
		const { pixels, sourceWidth } = await texturePixels(job);
		expect([pixels.width, pixels.height, sourceWidth]).toEqual([64, 16, 100]);
		const texture = await encodeTexture(job);
		expect(ktx2Header(texture.ktx2)).toMatchObject({ width: 64, height: 16, levels: 7 });
		expect(texture.alpha).toBe(true);
	});

	it("keeps a cut-out color map's cover at each mip level, in UASTC, when the job asks", async () => {
		const picture = needlePicture();
		const own = texelCover(picture);
		const job = {
			bytes: encodePng(picture),
			mimeType: 'image/png',
			kind: 'color',
			codec: 'uastc',
			maxSide: 2048,
		} as const;
		const repeat = 10497;
		const kept = await encodeTexture({
			...job,
			keepCover: { cutoff: 0.5, wrapS: repeat, wrapT: repeat },
		});
		expect(ktx2Header(kept.ktx2)).toMatchObject({
			width: 64,
			height: 64,
			levels: 7,
			supercompression: 2,
		});
		for (const level of [1, 2]) {
			const side = 64 >> level;
			const { out } = await transcodeLevel(kept.ktx2, level);
			expect(Math.abs(cutoutCover({ width: side, height: side, data: out }) - own)).toBeLessThan(
				0.05,
			);
		}
		// The encoder's own levels average the needles below the cutoff.
		const { out } = await transcodeLevel((await encodeTexture(job)).ktx2, 1);
		expect(cutoutCover({ width: 32, height: 32, data: out })).toBeLessThan(own / 2);
	});
});

describe('the images', () => {
	it('take the nearest power of two, with ties up, then halve together to fit', () => {
		expect([1, 3, 600, 767, 768, 1000, 4096].map(nearestPowerOfTwo)).toEqual([
			1, 4, 512, 512, 1024, 1024, 4096,
		]);
		expect(textureSize(4096, 1024, 2048)).toEqual([2048, 512]);
		expect(textureSize(4096, 4096, 4096)).toEqual([4096, 4096]);
		// A source that fits a cap above the default keeps its own size, in whole blocks.
		expect(textureSize(2048, 2048, 4096)).toEqual([2048, 2048]);
		expect(textureSize(3840, 2160, 4096)).toEqual([3840, 2160]);
		expect(textureSize(3200, 3200, 4096)).toEqual([3200, 3200]);
		expect(textureSize(1002, 599, 4096)).toEqual([1000, 596]);
		// The default cap keeps the nearest power of two, so existing models write the same files.
		expect(textureSize(3840, 2160, 2048)).toEqual([2048, 1024]);
		expect(textureSize(1002, 599, 2048)).toEqual([1024, 512]);
		expect(textureSize(96, 48, 2048)).toEqual([128, 64]);
		expect(textureSize(8, 4000, 512)).toEqual([4, 512]);
		// Each side is a whole number of the compressed formats' 4 x 4 blocks.
		expect(textureSize(1, 2, 2048)).toEqual([4, 4]);
	});

	it('turn every sRGB value into linear light and back unchanged', () => {
		for (let v = 0; v < 256; v++) expect(linearToSrgb(srgbToLinear(v))).toBe(v);
		expect(linearToSrgb(0)).toBe(0);
		expect(linearToSrgb(65535)).toBe(255);
	});

	it('keep a flat color flat at any size, and mix sRGB colors as light', () => {
		const flat = { width: 3, height: 5, data: new Uint8Array(60).fill(200) };
		const grown = resizeImage(flat, 4, 8, true);
		expect(new Set(grown.data)).toEqual(new Set([200]));
		const halves = {
			width: 2,
			height: 1,
			data: new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]),
		};
		const mixed = resizeImage(halves, 1, 1, true);
		// Half the light of white is 188 in sRGB, not 128.
		expect(Array.from(mixed.data)).toEqual([188, 188, 188, 255]);
		expect(Array.from(resizeImage(halves, 1, 1, false).data)).toEqual([128, 128, 128, 255]);
	});

	it('decode gray and 16-bit PNG files to 8-bit RGBA', () => {
		const { encode } = require('fast-png') as typeof import('fast-png');
		const gray = decodeImage(
			encode({ width: 2, height: 1, data: new Uint16Array([0, 0xffff]), channels: 1, depth: 16 }),
			'image/png',
		);
		expect(Array.from(gray.data)).toEqual([0, 0, 0, 255, 255, 255, 255, 255]);
		expect(() => decodeImage(new Uint8Array(4), 'image/webp')).toThrow('PNG and JPEG');
	});
});
