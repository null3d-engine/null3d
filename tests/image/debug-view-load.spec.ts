// The first switch to a debug view downloads its shader file. Until the file is there, the canvas
// must keep the normal picture, and then it must show the view. When the file does not load, the
// normal picture must stay and a coded error must come. A second request must then load the file
// and show the view.
import { expect, type Page, test } from '@playwright/test';
import { decodePngRgba } from '../../packages/cli/src/png.js';
import { ENGINE_MODES } from '../lib/engine-checks.ts';
import { endRoutes, routeUntilEnded } from '../lib/routes.ts';

/** The shader file of the normals view, on either GPU path. */
const VIEW_FILE = /\/shaders-debug-view-(wgsl|glsl)\b/;
const RED = [255, 0, 0];
/** The normal of a surface that faces the camera, as the view's color. */
const FACING = [128, 128, 255];

/** The color in the middle of the canvas, as the screen shows it. */
async function middle(page: Page): Promise<number[]> {
	const { data, width, height } = decodePngRgba(
		Buffer.from(await page.locator('canvas').screenshot()),
		'the canvas',
	);
	const at = ((height >> 1) * width + (width >> 1)) * 4;
	return [...data.subarray(at, at + 3)];
}

/** Asks the sketch for the normals view. */
const askNormals = (page: Page) =>
	page.evaluate(() =>
		(globalThis as unknown as { showView(view: string): void }).showView('normals'),
	);

/** True when each channel of `color` is within 2 of `wanted`. */
const near = (color: number[], wanted: number[]) =>
	color.every((channel, at) => Math.abs(channel - (wanted[at] ?? 0)) <= 2);

test.beforeEach(({ browserName: _browserName }, testInfo) => {
	test.skip(testInfo.project.name === 'production build', 'no debug views in a production build');
});

for (const gpu of ['webgpu', 'webgl2'] as const)
	for (const mode of ENGINE_MODES) {
		test(`the picture stays until a debug view's shaders are there on ${gpu}, ${mode.name}`, async ({
			page,
		}) => {
			let asked = 0;
			let release: () => void = () => {};
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			await routeUntilEnded(page.context(), VIEW_FILE, async (route) => {
				asked++;
				await gate;
				await route.continue();
			});
			await page.goto(`debug-view-load.html?gpu=${gpu}&${mode.query}`);
			await page.locator('body[data-drawn]').waitFor();
			await expect.poll(async () => near(await middle(page), RED)).toBe(true);
			expect(asked, 'the start downloads no debug shader').toBe(0);
			await askNormals(page);
			await expect.poll(() => asked).toBeGreaterThan(0);
			for (let look = 0; look < 10; look++) expect(near(await middle(page), RED)).toBe(true);
			release();
			const seen: number[][] = [];
			await expect
				.poll(async () => {
					seen.push(await middle(page));
					return near(seen.at(-1) ?? [], FACING);
				})
				.toBe(true);
			// No look between the two pictures shows a frame without the square.
			expect(seen.filter((color) => !near(color, RED) && !near(color, FACING))).toEqual([]);
		});

		test(`a debug view whose shaders do not load keeps the picture and gives E1451, and the next call loads them, on ${gpu}, ${mode.name}`, async ({
			page,
		}) => {
			const errors: string[] = [];
			page.on('console', (message) => {
				if (message.type() === 'error' && message.text().includes('E1451'))
					errors.push(message.text());
			});
			await routeUntilEnded(page.context(), VIEW_FILE, (route) => route.abort());
			await page.goto(`debug-view-load.html?gpu=${gpu}&${mode.query}`);
			await page.locator('body[data-drawn]').waitFor();
			await askNormals(page);
			await expect.poll(() => errors.length).toBeGreaterThan(0);
			expect(errors[0]).toContain("the debug drawing 'debug_view' did not load");
			for (let look = 0; look < 10; look++) expect(near(await middle(page), RED)).toBe(true);
			expect(errors).toHaveLength(1);
			await askNormals(page);
			await expect.poll(() => errors.length).toBe(2);
			expect(near(await middle(page), RED)).toBe(true);
			endRoutes(page);
			await askNormals(page);
			await expect.poll(async () => near(await middle(page), FACING)).toBe(true);
			expect(errors).toHaveLength(2);
		});
	}
