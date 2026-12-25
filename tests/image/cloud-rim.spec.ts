// The light of a sun on the horizon runs smoothly over the clouds. Where the light skims a cloud's
// base, no pixel stands out from its neighbors, as it does when the march places the cloud's edge
// roughly. No hard line crosses a thick cloud, as it does when a ray toward the sun stops too early.
// Each check counts pixels in one part of the picture, so it needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	pixels: string;
}

const [WIDTH, HEIGHT] = [640, 360];
/** The longest that one page may take to draw its image. */
const PAGE_MS = 180_000;
/** A part of the picture: its left and right side, then its top and bottom, in pixels. */
type Part = readonly [number, number, number, number];
/** The lower rim of a large dark cloud, and the inside of the cloud over it. */
const RIM: Part = [85, 150, 181, 199];
const INSIDE: Part = [105, 150, 108, 140];
/** The levels of 255 by which a pixel stands out from both its neighbors, and those of a jump. */
const STANDS_OUT = 6;
const JUMP = 12;

/** How many pixels of a part `matches` holds for, given a pixel's red and its neighbors' reds. */
function count(
	reds: Uint8Array,
	[left, right, top, bottom]: Part,
	matches: (before: number, here: number, after: number) => boolean,
): number {
	let found = 0;
	for (let y = top; y < bottom; y++)
		for (let x = left; x < right; x++) {
			const at = y * WIDTH + x;
			const [before = 0, here = 0, after = 0] = reds.subarray(at - 1, at + 2);
			if (matches(before, here, after)) found++;
		}
	return found;
}

async function reds(page: Page, gpu: string): Promise<Uint8Array> {
	const sketch = encodeURIComponent('/tests/pages/sketches/cloud-rim-sketch.ts');
	await page.goto(
		`image.html?gpu=${gpu}&hold=0&preset=high&cloudSteps=32&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	return Buffer.from(frame.pixels, 'base64').filter((_, at) => at % 4 === 0);
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`a low sun lights the clouds without specks or hard lines on ${gpu}`, async ({ page }) => {
		test.setTimeout(PAGE_MS + 60_000);
		const picture = await reds(page, gpu);
		const specks = count(
			picture,
			RIM,
			(a, b, c) =>
				(b - a) * (b - c) > 0 && Math.min(Math.abs(b - a), Math.abs(b - c)) >= STANDS_OUT,
		);
		const jumps = count(picture, INSIDE, (a, b) => Math.abs(b - a) >= JUMP);
		// The clouds are in the picture, both the dark one and the lit one beside it.
		expect(count(picture, [205, 270, 170, 200], (_, b) => b > 140)).toBeGreaterThan(200);
		console.log(`CLOUDRIM ${gpu}: ${specks} specks, ${jumps} jumps`);
		expect(specks).toBeLessThan(8);
		expect(jumps).toBeLessThan(6);
	});
