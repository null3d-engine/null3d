// The lens kit's streak adds up reads of one level of bloom's chain at even distances. Around a thin,
// bright tube it must fall away smoothly: reads farther apart than that level's glow is wide draw
// stripes, and reads that go on past that glow draw a bright block with a hard edge. So on a small
// picture the light must fall as evenly as on a large one, and within the same share of the height.
// Low's coarse base and a low render scale must keep both. The test measures the light, so it
// needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { lightOf } from '../lib/bloom-dots.ts';
import { streakOf } from '../lib/lens-tube.ts';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

interface Frame {
	error?: string;
	pixels: string;
}

/** The longest that one page may take to draw its image. */
const PAGE_MS = 60_000;
/** The wait for one page of the half-scale case, which draws the largest picture more slowly. */
const HALF_PAGE_MS = 90_000;
/** The pictures' rows, the largest first: the streaks of the others compare with its streak. */
const HEIGHTS = [2160, 1080, 720, 360, 180];
/**
 * The half-scale case's rows on the software GPU: the same five sizes at half height. Its WebGPU
 * backend draws a picture at half the render scale more slowly than it draws one at the full scale,
 * and these hold the streak's share of the height too.
 */
const SOFTWARE_HEIGHTS = [1080, 540, 360, 180, 90];
/** The most that the light may grow again on the streak's way out, for the display's rounding. */
const STRIPES = 0.02;
/**
 * How much farther than on the largest picture the streak may stay bright, as a share of the height
 * of a picture of 180 rows or more: a pixel of the smallest full-size picture is about half of it.
 */
const FARTHER = 0.012;
/**
 * The reach tolerance for a picture of `height` rows. A pixel covers 1 / height of the height, and
 * the smallest full-size picture has 180 rows; a shrunk picture's tolerance keeps two of its pixels.
 */
const fartherAt = (height: number) => FARTHER * Math.max(1, 180 / height);
/** The cases whose rows are the full list, each with its own bloom level and base. */
const CASES = [
	['level 3', '', 3],
	['level 2', '', 2],
	['level 0', '', 0],
	["level 3 of Low's base", '&size=64', 3],
] as const;

/** Checks the streaks of one case's pictures: each picture's readings, and its reach against the largest's. */
async function streaks(
	page: Page,
	gpu: string,
	name: string,
	size: string,
	level: number,
	rows: readonly number[],
	waitMs: number,
): Promise<void> {
	let reached = 0;
	for (const height of rows) {
		const sketch = `/tests/pages/sketches/lens-tube-sketch.ts?rows=${height}&level=${level}${size}`;
		await page.goto(
			`image.html?gpu=${gpu}&hold=0&preset=high&antialias=none&size=${height}x${height}&sketch=${encodeURIComponent(sketch)}`,
		);
		const frame = await pageResult<Frame>(page, waitMs);
		expect(frame.error).toBeUndefined();
		const {
			beside,
			stripes: rise,
			reach,
		} = streakOf(lightOf(Buffer.from(frame.pixels, 'base64')), height);
		console.log(
			`LENSTUBE ${gpu} ${name} ${height}: beside ${beside.toFixed(3)}, stripes ${rise.toFixed(3)}, reach ${reach.toFixed(4)}`,
		);
		expect.soft(beside, `${height} rows: the streak shows`).toBeGreaterThan(0.02);
		expect.soft(beside, `${height} rows: the streak stays below white`).toBeLessThan(0.98);
		expect.soft(rise, `${height} rows: the streak only falls`).toBeLessThan(STRIPES);
		reached ||= reach;
		expect
			.soft(reach, `${height} rows: the streak ends in time`)
			.toBeLessThan(reached + fartherAt(height));
	}
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const [name, size, level] of CASES)
		test(`a tube's streak from ${name} has no stripes and no hard edge on ${gpu}`, async ({
			page,
		}) => {
			// Five page loads, each waiting at most PAGE_MS.
			test.setTimeout(HEIGHTS.length * PAGE_MS);
			await streaks(page, gpu, name, size, level, HEIGHTS, PAGE_MS);
		});

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`a tube's streak from level 3 at half the render scale has no stripes and no hard edge on ${gpu}`, async ({
		page,
	}) => {
		// Five page loads, each waiting at most HALF_PAGE_MS.
		test.setTimeout(HEIGHTS.length * HALF_PAGE_MS);
		const rows = SOFTWARE_GPU ? SOFTWARE_HEIGHTS : HEIGHTS;
		await streaks(
			page,
			gpu,
			'level 3 at half the render scale',
			'&scale=0.5',
			3,
			rows,
			HALF_PAGE_MS,
		);
	});
