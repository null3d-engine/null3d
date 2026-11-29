import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { ktx2Header, transcodeLevel } from '../../../../tests/lib/basis-transcoder.ts';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { encodePng } from '../png.js';
import { encodeTexture } from './encoder.js';

// A 4096-pixel encode holds the source, its mip chain and the encoder's own work: about a gigabyte
// on the Mac, and minutes on a loaded machine. The heavy run gives it a process of its own.
setDefaultTimeout(scaledBudget(600_000));

/** A picture with gradients and fine bands, which exercise every step of the encoder. */
function picture(width = 4096, height = width) {
	const data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++)
			data.set(
				[
					Math.floor((x * 255) / width),
					Math.floor((y * 255) / height),
					(x * 7 + y * 13) & 255,
					255,
				],
				(y * width + x) * 4,
			);
	return { width, height, data };
}

/** The mean difference of the color channels of two RGBA8 images, from 0 to 255. */
function meanError(a: Uint8Array, b: Uint8Array) {
	let sum = 0;
	for (let i = 0; i < a.length; i++) if (i % 4 !== 3) sum += Math.abs(a[i]! - b[i]!);
	return sum / ((a.length / 4) * 3);
}

describe('a 4096-pixel texture', () => {
	it('keeps its size in ETC1S colour with every mip level', async () => {
		const source = picture();
		const texture = await encodeTexture({
			bytes: encodePng(source),
			mimeType: 'image/png',
			kind: 'color',
			codec: 'etc1s',
			maxSide: 4096,
		});
		expect(ktx2Header(texture.ktx2)).toMatchObject({
			width: 4096,
			height: 4096,
			levels: 13,
			supercompression: 1,
		});
		expect([texture.width, texture.height, texture.sourceWidth, texture.sourceHeight]).toEqual([
			4096, 4096, 4096, 4096,
		]);
		const { srgb, out } = await transcodeLevel(texture.ktx2);
		expect(srgb).toBe(true);
		expect(out.length).toBe(4096 * 4096 * 4);
		// ETC1S at its default quality strays by about 12 of 255 on a picture of this size.
		expect(meanError(out, source.data)).toBeLessThan(14);
	});

	it('keeps a source that fits the cap at its own size, which the larger cap never enlarges', async () => {
		const source = picture(3840, 2160);
		const texture = await encodeTexture({
			bytes: encodePng(source),
			mimeType: 'image/png',
			kind: 'color',
			codec: 'etc1s',
			maxSide: 4096,
		});
		expect(ktx2Header(texture.ktx2)).toMatchObject({
			width: 3840,
			height: 2160,
			levels: 12,
		});
		expect([texture.sourceWidth, texture.sourceHeight]).toEqual([3840, 2160]);
	});

	it('keeps its size in UASTC normal data with Zstandard and every mip level', async () => {
		const source = picture();
		const texture = await encodeTexture({
			bytes: encodePng(source),
			mimeType: 'image/png',
			kind: 'normal',
			codec: 'uastc',
			maxSide: 4096,
		});
		expect(ktx2Header(texture.ktx2)).toMatchObject({
			width: 4096,
			height: 4096,
			levels: 13,
			supercompression: 2,
		});
		expect(texture.width).toBe(4096);
	});
});
