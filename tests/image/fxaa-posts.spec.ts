// A strong color must not run along the edges behind it. FXAA blends up to four pixels along an
// edge, so where a gray edge ends at a colored post, the blend could take the post in and draw a red
// line into the gray. The strips behind the posts must stay gray on every GPU path, in HDR color
// and on the 8-bit path, while their edges are smooth.
//
// The image tests cannot show this fault: their comparison leaves out the pixels of smoothed edges,
// and it colors no others. The unit test tests/lib/fxaa-hue.test.ts runs the same rule on the CPU.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';
import { POST_STEP, POST_WIDTH, POSTS_VIEW } from '../pages/lib/fxaa-posts.ts';

test.describe.configure({ mode: 'parallel' });

interface Frame {
	error?: string;
	tier: string;
	hdr: boolean;
	pixels: string;
}

const [WIDTH, HEIGHT] = POSTS_VIEW;
const SKETCH = '/tests/pages/sketches/fxaa-posts-sketch.ts';
/** The most that the channels of a gray may lie apart, in levels: a step of dither in each. */
const GRAY = 3;
/** How far a gray must lie from both strips' own grays to be a blend of them, in levels. */
const BLENDED = 10;
/** The least blended pixels between the posts. The shader's functions give 2,298 on the CPU. */
const LEAST_BLENDED = 1000;

/** The GPU paths. Compatibility mode draws FXAA in HDR color alone. */
const PATHS = [
	{ name: 'WebGPU', query: 'gpu=webgpu', tier: 'webgpu', hdr: true },
	{ name: 'compatibility mode', query: 'gpu=compat', tier: 'webgpu-compat', hdr: true },
	{ name: 'WebGL2', query: 'gpu=webgl2', tier: 'webgl2', hdr: true },
	{ name: "WebGPU's 8-bit path", query: 'gpu=webgpu&hdr=off', tier: 'webgpu', hdr: false },
	{ name: "WebGL2's 8-bit path", query: 'gpu=webgl2&hdr=off', tier: 'webgl2', hdr: false },
] as const;

for (const path of PATHS)
	test(`colored posts leave the edges behind them gray on ${path.name}`, async ({ page }) => {
		await page.goto(
			`image.html?${path.query}&antialias=fxaa&hold=0&size=${WIDTH}x${HEIGHT}&sketch=${encodeURIComponent(SKETCH)}`,
		);
		const frame = await pageResult<Frame>(page, 50_000);
		expect(frame.error).toBeUndefined();
		expect(frame.tier).toBe(path.tier);
		expect(frame.hdr).toBe(path.hdr);
		const pixels = Buffer.from(frame.pixels, 'base64');
		expect(pixels).toHaveLength(WIDTH * HEIGHT * 4);

		let tinted = 0;
		let worst = 0;
		const greens = new Map<number, number>();
		for (let p = 0; p < WIDTH * HEIGHT; p++) {
			// The pixel on each side of a post may show it: the post's own edge is there.
			const across = (p % WIDTH) % POST_STEP;
			if (across <= POST_WIDTH || across === POST_STEP - 1) continue;
			const [r = 0, g = 0, b = 0] = pixels.subarray(4 * p, 4 * p + 3);
			const apart = Math.max(r, g, b) - Math.min(r, g, b);
			worst = Math.max(worst, apart);
			if (apart > GRAY) tinted++;
			greens.set(g, (greens.get(g) ?? 0) + 1);
		}
		expect(tinted, `the channels lie up to ${worst} levels apart`).toBe(0);

		// The strips' own grays are the two most common ones that lie apart.
		const common = [...greens].sort(([, a], [, b]) => b - a).map(([green]) => green);
		const [one = 0] = common;
		const other = common.find((green) => Math.abs(green - one) > BLENDED) ?? one;
		expect(Math.abs(one - other)).toBeGreaterThan(2 * BLENDED);
		let blended = 0;
		for (const [green, count] of greens)
			if (Math.min(Math.abs(green - one), Math.abs(green - other)) > BLENDED) blended += count;
		expect(blended, 'the edges between the strips are smooth').toBeGreaterThan(LEAST_BLENDED);
	});
