// A sun or a moon that has set shows no disc, also to a camera that sees under the horizon. This
// spec looks straight at the body, over nothing but sky: above the horizon its disc is white, on the
// horizon the line cuts it in half, and below the horizon the sky holds no disc, from the ground and
// from high up. It holds for the analytic sky and its second sun, and for the physical sky's sun and
// moon, on each GPU path. The spec needs no reference picture.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

const [WIDTH, HEIGHT] = [160, 90];
/** The camera's vertical field of view in the sketch, in degrees. */
const FOV = 8;
/** How far beside the body the plain sky is read, in pixels: well clear of the disc. */
const BESIDE = 20;
/** The least that a disc stands over the sky beside it, and the most that a hidden one may, in levels of 255. */
const SHOWN = 100;
const HIDDEN = 12;
/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 40_000;

/** The brightest channel of the 3 x 3 pixels around a place. */
function brightest(pixels: Uint8Array, x: number, y: number): number {
	let most = 0;
	for (let dy = -1; dy <= 1; dy++)
		for (let dx = -1; dx <= 1; dx++)
			for (let c = 0; c < 3; c++)
				most = Math.max(most, pixels[((y + dy) * WIDTH + x + dx) * 4 + c] as number);
	return most;
}

const CASES = [
	{ sky: 'analytic', altitude: 0, under: -1.2 },
	{ sky: 'second', altitude: 0, under: -1.2 },
	{ sky: 'physical', altitude: 0, under: -1.2 },
	{ sky: 'moon', altitude: 0, under: -1.2 },
	// From three kilometers up the ground's edge lies 1.8 degrees under the level line.
	{ sky: 'physical', altitude: 3000, under: -2.6 },
	{ sky: 'moon', altitude: 3000, under: -2.6 },
] as const;

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	for (const { sky, altitude, under } of CASES)
		test(`a set body shows no disc, ${sky} from ${altitude} m on ${gpu}`, async ({ page }) => {
			// A body at the horizon opens three page loads, and one from high up opens two.
			test.setTimeout((altitude > 0 ? 2 : 3) * PAGE_MS);
			const draw = async (elevation: number) => {
				const sketch = `/tests/pages/sketches/set-sun-sketch.ts?sky=${sky}&altitude=${altitude}&elevation=${elevation}`;
				await page.goto(
					`image.html?gpu=${gpu}&hold=0&preset=high&size=${WIDTH}x${HEIGHT}&sketch=${encodeURIComponent(sketch)}`,
				);
				const frame = await pageResult<Frame>(page, PAGE_MS);
				expect(frame.error).toBeUndefined();
				const pixels = new Uint8Array(Buffer.from(frame.pixels, 'base64'));
				/** How far the body's middle stands over the sky beside it, `up` pixels over the middle. */
				return (up = 0) =>
					brightest(pixels, WIDTH / 2, HEIGHT / 2 - up) -
					brightest(pixels, WIDTH / 2 + BESIDE, HEIGHT / 2 - up);
			};
			expect((await draw(1))(), 'above the horizon').toBeGreaterThan(SHOWN);
			expect((await draw(under))(), 'below the horizon').toBeLessThan(HIDDEN);
			if (altitude > 0) return;
			// The disc spans a little over half a degree, so its quarter lies this far from its middle.
			const quarter = Math.round((0.17 * HEIGHT) / FOV);
			const half = await draw(0);
			expect(half(quarter), 'the upper half on the horizon').toBeGreaterThan(SHOWN);
			expect(half(-quarter - 1), 'the lower half on the horizon').toBeLessThan(HIDDEN);
		});
