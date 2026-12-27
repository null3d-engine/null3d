// Objects with a negative scale draw as the same surfaces with their vertices mirrored and their
// triangles wound back. On the left of each pair the geometry stands at scale [-1, 1, 1], and on
// the right the same geometry has its vertices mirrored in x and its winding reversed at scale 1.
// Both make the same surface translated, so the left object's pixels, moved right by the distance
// between the objects, must match the right object's. The sketch lights the pair from one side
// through an orthographic camera and draws a two-sided sheet and closed sphere, a normal-mapped
// sheet, a masked sheet, a blended mesh, mixed-sign batches, and a shadowed one-sided pair, on
// every GPU path.
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

interface Result {
	error?: string;
	tier: string;
	case: string;
	width: number;
	height: number;
	pixels: string;
	png?: string;
}

/** The pages that each GPU path draws: WebGL2 runs none above Medium. */
const GPUS = ['webgpu', 'compat', 'webgl2'] as const;
const CASES = [
	'sheet',
	'closed',
	'normal',
	'masked',
	'blended',
	'mixed',
	'solid',
	'mixedSolid',
	'shadow',
	'mirror',
] as const;

const PAGE_MS = 90_000;

/**
 * The most mean difference between the pair's pixels, from 0 to 1: one step of 8-bit color is
 * 0.0039. A wrong facing turns the lit side dark on one object and moves the mean by more than
 * 0.02.
 */
const MATCH_MEAN = 0.003;

/**
 * The most share of pixels whose channels differ by more than 8 steps. A shadow map's fixed
 * texels land a little differently on the two translated casters, so their shadow edges differ
 * over up to about 0.9 per cent of the box; a wrong facing moves 6 to 17 per cent of the canvas,
 * and hides a one-sided mirrored object whole. The shadow gets its own limit, since that figure
 * is close to the general one on WebGL2.
 */
const MATCH_SHARE = 0.01;
const SHADOW_SHARE = 0.012;

/**
 * Where a pair sits in the 320 by 180 picture. The sketch places both objects at x -1.2 and 1.2,
 * and its orthographic camera shows 4.8 m over 180 pixels, so their distance is 90 pixels. The
 * box around the left object, shadows included, is 60 to 148 pixels from the left edge; the
 * same box around the right object lies 90 pixels further right.
 */
const SHIFT = 90;
const LEFT = [60, 148] as const;

interface Figures {
	mean: number;
	share: number;
	left: number;
	right: number;
}

/** How the left object's box, shifted right, differs from the same box at the right object. */
function compare(width: number, height: number, pixels: Uint8Array): Figures {
	let sum = 0;
	let changed = 0;
	let count = 0;
	let [left, right] = [0, 0];
	for (let y = 0; y < height; y++)
		for (let x = LEFT[0]; x < LEFT[1]; x++) {
			const a = (y * width + x) * 4;
			const b = (y * width + x + SHIFT) * 4;
			let most = 0;
			for (let c = 0; c < 3; c++) {
				const [p, q] = [pixels[a + c] as number, pixels[b + c] as number];
				const diff = Math.abs(p - q);
				sum += diff / 255;
				most = Math.max(most, diff);
				left += p / 255;
				right += q / 255;
			}
			if (most > 8) changed++;
			count++;
		}
	return {
		mean: sum / (count * 3),
		share: changed / count,
		left: left / (count * 3),
		right: right / (count * 3),
	};
}

for (const gpu of GPUS)
	for (const testCase of CASES)
		test(`${testCase} matches on ${gpu}`, async ({ page }) => {
			test.setTimeout(PAGE_MS);
			await page.goto(`negative-scale.html?gpu=${gpu}&case=${testCase}`);
			const result = await pageResult<Result>(page, PAGE_MS);
			expect(result.error).toBeUndefined();
			expect(result.case).toBe(testCase);
			const pixels = new Uint8Array(Buffer.from(result.pixels, 'base64'));
			const save = process.env.NULL3D_NEGSCALE_SAVE;
			if (save && result.png) {
				mkdirSync(save, { recursive: true });
				writeFileSync(
					`${save}/${gpu}-${testCase}.png`,
					Buffer.from(result.png.split(',')[1] ?? '', 'base64'),
				);
			}
			const figures = compare(result.width, result.height, pixels);
			console.log(`${gpu} ${testCase}: ${JSON.stringify(figures)}`);
			// Both objects draw a surface, so an empty or hidden one cannot pass.
			expect(figures.left, `${testCase}: the left object draws`).toBeGreaterThan(0.002);
			expect(figures.right, `${testCase}: the right object draws`).toBeGreaterThan(0.002);
			expect(figures.mean, `${testCase}: the pair matches`).toBeLessThan(MATCH_MEAN);
			const shareLimit = testCase === 'shadow' ? SHADOW_SHARE : MATCH_SHARE;
			expect(figures.share, `${testCase}: few pixels differ`).toBeLessThan(shareLimit);
		});
