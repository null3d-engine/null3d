// Checks a showcase as a visitor opens it: much of its scene arrives after the first frame, where a
// held picture has it all before. A draw that arrives late can stop the frames, and only a live page
// shows that. Each test opens the scene on one way to draw, and waits until its loading card would
// leave.
import { expect } from '@playwright/test';
import { SOFTWARE_GPU } from './matrix.ts';
import { testInOwnBrowser as test } from './own-browser.ts';

/** How long the scene may take to load, in milliseconds. */
const LOAD_MS = SOFTWARE_GPU ? 180_000 : 240_000;
/** The window on the software GPU: a smaller canvas settles in time there. */
const SOFTWARE_WINDOW = { width: 320, height: 200 };

/**
 * Declares the tests that open the showcase `demo` live on the ways that can show a fault. The
 * software GPU opens the light environment demo, whose studio and dusk maps arrive after its first
 * frame and cover the same late-load fault, since the showcase scenes take minutes to load there.
 */
export function testLiveDemo(demo: string): void {
	// The loading work is shared between the paths, so the software GPU draws WebGL2 alone.
	const cases = SOFTWARE_GPU
		? ([['WebGL2', 'gpu=webgl2']] as const)
		: ([
				['WebGPU with direct draws', 'gpu=webgpu&direct=on'],
				['WebGPU without direct draws', 'gpu=webgpu&direct=off'],
				['compatibility mode', 'gpu=compat'],
				['WebGL2', 'gpu=webgl2'],
			] as const);
	const opened = SOFTWARE_GPU ? 'environment' : demo;
	for (const [name, query] of cases)
		test(`the live ${opened} loads the parts that follow its first frame, ${name}`, async ({
			page,
		}) => {
			test.setTimeout(LOAD_MS);
			if (SOFTWARE_GPU) await page.setViewportSize(SOFTWARE_WINDOW);
			const errors: string[] = [];
			page.on('pageerror', (error) => errors.push(error.message));
			page.on('console', (message) => {
				if (message.type() === 'error') errors.push(message.text());
			});
			await page.goto(`/examples/index.html?demo=${opened}&preset=low&${query}`);
			const settled = page.locator('.stage[data-scene-ready]');
			// A frame that failed may leave the scene unsettled, so an error ends the wait too.
			await expect
				.poll(async () => errors.length > 0 || (await settled.count()) > 0, { timeout: LOAD_MS })
				.toBe(true);
			expect(errors).toEqual([]);
		});
}
