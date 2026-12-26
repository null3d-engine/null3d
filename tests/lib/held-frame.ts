// The held frame of a page that gives its pixels, for the specs that compare two of them to the
// pixel.
import { expect, type Page } from '@playwright/test';
import { pageResult } from './page-result.ts';

/** Each GPU path that a page asks for, with the tier that the engine then names. */
export const PATHS = [
	{ path: 'webgpu', tier: 'webgpu' },
	{ path: 'compat', tier: 'webgpu-compat' },
	{ path: 'webgl2', tier: 'webgl2' },
] as const;

/** A frame's tier, its size and its pixels, four bytes each. */
export interface HeldFrame {
	readonly tier: string;
	readonly width: number;
	readonly height: number;
	readonly pixels: Buffer;
}

/** The held frame of the page `name`, opened with the switches of `search`. */
export async function heldFrame(page: Page, name: string, search: string): Promise<HeldFrame> {
	await page.goto(`${name}.html?hold=1&${search}`);
	const result = await pageResult<Omit<HeldFrame, 'pixels'> & { error?: string; pixels: string }>(
		page,
		100_000,
	);
	expect(result.error).toBeUndefined();
	return { ...result, pixels: Buffer.from(result.pixels, 'base64') };
}

/** How many pixels of two frames of one size differ. */
export function pixelsThatDiffer(a: HeldFrame, b: HeldFrame): number {
	expect([b.width, b.height]).toEqual([a.width, a.height]);
	let differ = 0;
	for (let at = 0; at < a.pixels.length; at += 4)
		if (a.pixels.compare(b.pixels, at, at + 4, at, at + 4) !== 0) differ++;
	return differ;
}
