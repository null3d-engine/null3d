// engine.measure() keeps the frames of the same time that its `seconds` names. It opens its window at
// the call and then loads the code that works out the figures, so a slow load must lengthen both the
// time and the list of frames. A page behind a slow network otherwise shows a frame time that is too
// short, because frames divide a time that leaves the load out.

import { expect, test } from '@playwright/test';

/** The figures of a measurement that the test compares. */
interface Figures {
	frames: number;
	seconds: number;
	intervalMs: { mean: number; max: number };
}

/** How long the test holds back the code of the figures. */
const LOAD_MS = 1000;
/** The measurement that the page asks for. */
const SECONDS = 1;

test('engine.measure() counts the time in which its own code loads', async ({ page }) => {
	test.setTimeout(120_000);
	let held = 0;
	await page.route(/\/frame-stats[^/]*\.[jt]s/, async (route) => {
		held++;
		await new Promise((resolve) => setTimeout(resolve, LOAD_MS));
		await route.continue();
	});
	await page.goto('beam-steady.html?still-camera=off&volumetric=off');
	await page.waitForFunction(() => '__null3dEngine' in globalThis, undefined, { timeout: 60_000 });
	const figures = await page.evaluate(async (seconds): Promise<Figures> => {
		const { __null3dEngine: engine } = globalThis as unknown as {
			__null3dEngine: {
				presetChecked: Promise<unknown>;
				measure(seconds: number): Promise<Figures>;
			};
		};
		await engine.presetChecked;
		return engine.measure(seconds);
	}, SECONDS);
	expect(held, 'the page must load the code of the figures during the measurement').toBe(1);
	const { frames, seconds, intervalMs } = figures;
	console.log(
		`${frames} frames of ${intervalMs.mean.toFixed(2)} ms in ${seconds.toFixed(3)} s, the longest ${intervalMs.max.toFixed(2)} ms`,
	);
	expect(frames).toBeGreaterThan(0);
	// A gap ends where its frame starts, and the engine lists the frame once it is drawn. So at the
	// end of the window, one gap and the draw of one frame can be missing from the list.
	const off = Math.abs((frames * intervalMs.mean) / 1000 - seconds);
	expect(off, 'the frame gaps and the seconds must agree within two frames').toBeLessThanOrEqual(
		(2 * intervalMs.max) / 1000,
	);
	expect(seconds).toBeGreaterThanOrEqual(SECONDS + LOAD_MS / 1000);
});
