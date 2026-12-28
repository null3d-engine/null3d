// The lens kit's streak adds up reads of one level of bloom's chain at even distances. Around a thin,
// bright tube it must fall away smoothly: reads farther apart than that level's glow is wide draw
// stripes, and reads that go on past that glow draw a bright block with a hard edge. So on a small
// picture the light must fall as evenly as on a large one, and within the same share of the height.
// Low's coarse base and a low render scale must keep both. The test measures the light, so it
// needs no reference picture.
import { expect, test } from '@playwright/test';
import { lightOf } from '../lib/bloom-dots.ts';
import { streakOf } from '../lib/lens-tube.ts';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

interface Frame {
	error?: string;
	pixels: string;
}

/** The longest that one page may take to draw its image. */
const PAGE_MS = 180_000;
/** The pictures' rows, the largest first: the streaks of the others compare with its streak. */
const HEIGHTS = [2160, 1080, 720, 360, 180];
/** The most that the light may grow again on the streak's way out, for the display's rounding. */
const STRIPES = 0.02;
/**
 * How much farther than on the largest picture the streak may stay bright, as a share of the height.
 * A pixel of the smallest picture is about half of it.
 */
const FARTHER = 0.012;

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const [name, size, level] of [
		['level 3', '', 3],
		['level 2', '', 2],
		['level 0', '', 0],
		["level 3 of Low's base", '&size=64', 3],
		['level 3 at half the render scale', '&scale=0.5', 3],
	] as const)
		test(`a tube's streak from ${name} has no stripes and no hard edge on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(PAGE_MS * HEIGHTS.length + 60_000);
			let reached = 0;
			for (const rows of HEIGHTS) {
				const sketch = `/tests/pages/sketches/lens-tube-sketch.ts?rows=${rows}&level=${level}${size}`;
				await page.goto(
					`image.html?gpu=${gpu}&hold=0&preset=high&antialias=none&size=${rows}x${rows}&sketch=${encodeURIComponent(sketch)}`,
				);
				const frame = await pageResult<Frame>(page, PAGE_MS);
				expect(frame.error).toBeUndefined();
				const { beside, stripes, reach } = streakOf(
					lightOf(Buffer.from(frame.pixels, 'base64')),
					rows,
				);
				console.log(
					`LENSTUBE ${gpu} ${name} ${rows}: beside ${beside.toFixed(3)}, stripes ${stripes.toFixed(3)}, reach ${reach.toFixed(4)}`,
				);
				expect.soft(beside, `${rows} rows: the streak shows`).toBeGreaterThan(0.02);
				expect.soft(beside, `${rows} rows: the streak stays below white`).toBeLessThan(0.98);
				expect.soft(stripes, `${rows} rows: the streak only falls`).toBeLessThan(STRIPES);
				reached ||= reach;
				expect.soft(reach, `${rows} rows: the streak ends in time`).toBeLessThan(reached + FARTHER);
			}
		});
