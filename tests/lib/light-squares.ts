// The light of a sketch's picture by squares of pixels, for tests that compare the light that two
// scenes give the same places.
import { expect, type Page } from '@playwright/test';
import { pageResult } from './page-result.ts';

interface ImageResult {
	error?: string;
	pixels: string;
}

/** The side in pixels of a square. */
const SQUARE = 10;

/** The linear value of an sRGB byte. */
const linear = (byte: number) => {
	const v = byte / 255;
	return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** Options that a test sets on the picture page. */
export interface LightSquaresOptions {
	/** Switches that the picture page takes besides its GPU path, hold and size. */
	switches?: readonly string[];
	/** How long the page may take to publish its image. */
	waitMs?: number;
	/** The picture's size, 320 x 180 unless the test asks for another. */
	size?: readonly [number, number];
}

/** The light of each square in the lowest `rows` rows of the picture of `sketch`, a test sketch. */
export async function lightSquares(
	page: Page,
	gpu: string,
	sketch: string,
	rows: number,
	{ switches = [], waitMs = 120_000, size = [320, 180] }: LightSquaresOptions = {},
): Promise<number[]> {
	const [width, height] = size;
	const path = encodeURIComponent(`/tests/pages/sketches/${sketch}`);
	const extra = switches.length > 0 ? `&${switches.join('&')}` : '';
	await page.goto(`image.html?gpu=${gpu}&hold=1&size=${width}x${height}&sketch=${path}${extra}`);
	const result = await pageResult<ImageResult>(page, waitMs);
	expect(result.error).toBeUndefined();
	const rgba = Buffer.from(result.pixels, 'base64');
	const squares: number[] = [];
	for (let top = height - rows * SQUARE; top < height; top += SQUARE)
		for (let left = 0; left < width; left += SQUARE) {
			let sum = 0;
			for (let y = top; y < top + SQUARE; y++)
				for (let x = left; x < left + SQUARE; x++)
					for (let c = 0; c < 3; c++) sum += linear(rgba[(y * width + x) * 4 + c] ?? 0);
			squares.push(sum);
		}
	return squares;
}
