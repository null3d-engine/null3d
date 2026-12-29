// Smoothing over frames must leave a picture where it is. Each frame shifts the camera by a part of
// a pixel, and the shifts nearly cancel over a few frames, so the kept picture holds the light close
// to the middle of each pixel. A resolve that reads that picture beside its place draws every line beside
// its place too, softens it, and makes a still view shimmer. The page
// (tests/pages/taa-place.ts) draws thin lines at known places and measures how far off they show, on
// a still camera, on a fast turn, and where the lines move by themselves.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

interface Places {
	error?: string;
	lines: number;
	pairs: number;
	right: number;
	down: number;
	off: number;
	spread: number;
	light: number;
	change: number;
}

/** The longest that one page may take to draw its image. */
const PAGE_MS = 150_000;

async function places(
	page: import('@playwright/test').Page,
	gpu: string,
	query: string,
	held = false,
) {
	// On a slow software GPU a capture takes longer than a frame, so the engine advances several
	// frames between captures and no pair follows another. Hold the engine to one frame every four
	// seconds there, so each capture finishes before the next frame is taken.
	await page.goto(`taa-place.html?gpu=${gpu}&preset=high&${query}${held ? '&fps=0.25' : ''}`);
	const found = await pageResult<Places>(page, PAGE_MS);
	expect(found.error).toBeUndefined();
	expect(found.lines).toBeGreaterThan(100);
	expect(found.pairs, 'pairs of frames that follow each other').toBeGreaterThanOrEqual(8);
	console.log(
		`TAAPLACE ${gpu} ${query}: ${found.right.toFixed(3)} right, ${found.down.toFixed(3)} down, ${found.off.toFixed(3)} off, spread ${found.spread.toFixed(3)}, light ${found.light.toFixed(2)}, change ${(100 * found.change).toFixed(1)}% over ${found.pairs} pairs`,
	);
	return found;
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const [name, query] of [
		['on a still view', 'move=still'],
		['on a still view at a lower render scale', 'move=still&scale=0.67'],
		['on a still view on the phone path', 'move=still&phone'],
		['on a still view with motion blur', 'move=still&blur'],
		['while the camera turns fast', 'move=turn'],
		['that move by themselves', 'move=object'],
	] as const)
		test(`smoothing keeps lines at their places ${name} on ${gpu}`, async ({ page }, testInfo) => {
			// Two page loads, each waiting at most PAGE_MS.
			test.setTimeout(2 * PAGE_MS);
			const held = testInfo.project.name.includes('swiftshader');
			const plain = await places(page, gpu, `${query.replace(/&(phone|blur)/, '')}&taa=0`, held);
			const smooth = await places(page, gpu, query, held);
			// Without the resolve the lines show where the page expects them. SwiftShader measures
			// 0.165 px to the side on a fast turn at webgl2, so the limit is 0.2.
			expect(plain.off).toBeLessThan(0.5);
			expect.soft(Math.abs(smooth.right), 'pixels to the side').toBeLessThan(0.2);
			expect.soft(Math.abs(smooth.down), 'pixels down').toBeLessThan(0.2);
			// A still line's light changes by 9.3% at a 0.67 render scale on a real GPU and 10.4% on
			// SwiftShader, against 39% with a faulty resolve.
			if (query.startsWith('move=still'))
				expect.soft(smooth.change, "a still line's change of light").toBeLessThan(0.12);
		});
