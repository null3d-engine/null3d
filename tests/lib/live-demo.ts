// Checks a showcase as a visitor opens it: much of its scene arrives after the first frame, where a
// held picture has it all before. A draw that arrives late can stop the frames, and only a live page
// shows that. Each test opens the scene on one way to draw, and waits until its loading card would
// leave.
import { expect, test } from '@playwright/test';

/** How long the scene may take to load, in milliseconds. */
const LOAD_MS = 240_000;

/** Declares the tests that open the showcase `demo` live, one for each way to draw. */
export function testLiveDemo(demo: string): void {
	for (const [name, query] of [
		['WebGPU with direct draws', 'gpu=webgpu&direct=on'],
		['WebGPU without direct draws', 'gpu=webgpu&direct=off'],
		['compatibility mode', 'gpu=compat'],
		['WebGL2', 'gpu=webgl2'],
	] as const)
		test(`the live ${demo} loads the parts that follow its first frame, ${name}`, async ({
			page,
			browserName,
		}, info) => {
			test.skip(
				browserName !== 'chromium' || info.project.name !== 'chrome-real-gpu',
				'the scene takes minutes to load on a software GPU',
			);
			test.setTimeout(LOAD_MS + 60_000);
			const errors: string[] = [];
			page.on('pageerror', (error) => errors.push(error.message));
			page.on('console', (message) => {
				if (message.type() === 'error') errors.push(message.text());
			});
			await page.goto(`/examples/index.html?demo=${demo}&preset=low&${query}`);
			const settled = page.locator('.stage[data-scene-ready]');
			// A frame that failed may leave the scene unsettled, so an error ends the wait too.
			await expect
				.poll(async () => errors.length > 0 || (await settled.count()) > 0, { timeout: LOAD_MS })
				.toBe(true);
			expect(errors).toEqual([]);
		});
}
