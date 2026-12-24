// The light of a sketch's picture by squares of pixels, for tests that compare the light that two
// scenes give the same places.
import { expect, type Page } from '@playwright/test';
import { pageResult } from './page-result.ts';

interface ImageResult {
	error?: string;
	pixels: string;
}

const [WIDTH, HEIGHT] = [320, 180];
/** The side in pixels of a square. */
const SQUARE = 10;

/** The linear value of an sRGB byte. */
const linear = (byte: number) => {
	const v = byte / 255;
	return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** The light of each square in the lowest `rows` rows of the picture of `sketch`, a test sketch. */
export async function lightSquares(
	page: Page,
	gpu: string,
	sketch: string,
	rows: number,
): Promise<number[]> {
	const path = encodeURIComponent(`/tests/pages/sketches/${sketch}`);
	await page.goto(`image.html?gpu=${gpu}&hold=1&size=${WIDTH}x${HEIGHT}&sketch=${path}`);
	const result = await pageResult<ImageResult>(page, 120_000);
	expect(result.error).toBeUndefined();
	const rgba = Buffer.from(result.pixels, 'base64');
	const squares: number[] = [];
	for (let top = HEIGHT - rows * SQUARE; top < HEIGHT; top += SQUARE)
		for (let left = 0; left < WIDTH; left += SQUARE) {
			let sum = 0;
			for (let y = top; y < top + SQUARE; y++)
				for (let x = left; x < left + SQUARE; x++)
					for (let c = 0; c < 3; c++) sum += linear(rgba[(y * WIDTH + x) * 4 + c] ?? 0);
			squares.push(sum);
		}
	return squares;
}
