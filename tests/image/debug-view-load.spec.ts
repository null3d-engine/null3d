// The first switch to a debug view downloads its shader file. Until the file is there, the canvas
// must keep the normal picture while the sketch runs on, and then it must show the view. When the
// file does not load, the normal picture must stay and a coded error must come. A second request
// must then load the file and show the view. A warm-up must wait for the view that loads. A held picture must show the view that the sketch asked
// for, or fail.
import { expect, type Page, test } from '@playwright/test';
import { holdResult } from '../../packages/cli/src/page.js';
import { decodePngRgba } from '../../packages/cli/src/png.js';
import { modeCells } from '../lib/matrix.ts';
import { endRoutes, routeUntilEnded } from '../lib/routes.ts';

/** The shader file of the normals view, on either GPU path. */
const VIEW_FILE = /\/shaders-debug-view-(wgsl|glsl)\b/;
/** How long one page of the test may take. */
const PAGE_WAIT_MS = 60_000;
/** The pages that the held-picture test opens in turn. */
const HELD_PAGES = 5;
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

/** The number of the sketch's last frame. */
const lastFrame = (page: Page) =>
	page.evaluate(() => (globalThis as unknown as { lastFrame: number }).lastFrame);

/** True once the scene's warm-up after the last call for a view has ended. */
const isWarm = (page: Page) =>
	page.evaluate(() => (globalThis as unknown as { warm: boolean }).warm);

/** True when each channel of `color` is within 2 of `wanted`. */
const near = (color: number[], wanted: number[]) =>
	color.every((channel, at) => Math.abs(channel - (wanted[at] ?? 0)) <= 2);

test.beforeEach(({ browserName: _browserName }, testInfo) => {
	test.skip(testInfo.project.name === 'production build', 'no debug views in a production build');
});

for (const { gpu, mode } of modeCells({ compat: false })) {
	test(`the picture stays until a debug view's shaders are there on ${gpu}, ${mode.name}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_WAIT_MS);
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
		const before = await lastFrame(page);
		for (let look = 0; look < 10; look++) expect(near(await middle(page), RED)).toBe(true);
		expect(await lastFrame(page), 'the sketch runs on').toBeGreaterThan(before + 5);
		expect(await isWarm(page), 'a warm-up waits for the view').toBe(false);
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
		await expect.poll(() => isWarm(page)).toBe(true);
	});

	test(`a debug view whose shaders do not load keeps the picture and gives E1451, and the next call loads them, on ${gpu}, ${mode.name}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_WAIT_MS);
		const errors: string[] = [];
		page.on('console', (message) => {
			if (message.type() === 'error' && message.text().includes('E1451'))
				errors.push(message.text());
		});
		await routeUntilEnded(page.context(), VIEW_FILE, (route) => route.abort());
		await page.goto(`debug-view-load.html?gpu=${gpu}&${mode.query}`);
		await page.locator('body[data-drawn]').waitFor();
		await expect.poll(async () => near(await middle(page), RED)).toBe(true);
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

	test(`an engine that ends while a debug view loads reports nothing, on ${gpu}, ${mode.name}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_WAIT_MS);
		const errors: string[] = [];
		page.on('console', (message) => {
			if (message.type() === 'error') errors.push(message.text());
		});
		page.on('pageerror', (error) => errors.push(error.message));
		let asked = 0;
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let aborted: () => void = () => {};
		const abortDone = new Promise<void>((resolve) => {
			aborted = resolve;
		});
		await routeUntilEnded(page.context(), VIEW_FILE, async (route) => {
			asked++;
			await gate;
			await route.abort();
			aborted();
		});
		const failed = page.waitForEvent('requestfailed', (request) => VIEW_FILE.test(request.url()));
		await page.goto(`debug-view-load.html?gpu=${gpu}&${mode.query}`);
		await page.locator('body[data-drawn]').waitFor();
		await askNormals(page);
		await expect.poll(() => asked).toBeGreaterThan(0);
		await page.evaluate(() =>
			(globalThis as unknown as { endEngine(): Promise<void> }).endEngine(),
		);
		release();
		await failed;
		await abortDone;
		// The page has seen the request fail. Let its frames run so the failed import's rejection
		// path, and any error a late report would send, has run before the check.
		await page.evaluate(
			() =>
				new Promise<void>((resolve) => {
					const raf = (
						globalThis as unknown as { requestAnimationFrame: (callback: () => void) => void }
					).requestAnimationFrame;
					raf(() => raf(() => resolve()));
				}),
		);
		expect(errors.filter((text) => /E\d{4}/.test(text))).toEqual([]);
	});

	test(`a held picture shows the debug view that the sketch asked for, or fails, on ${gpu}, ${mode.name}`, async ({
		page,
	}) => {
		test.setTimeout(HELD_PAGES * PAGE_WAIT_MS);
		const hold = async (switches: string) => {
			await page.goto(`debug-view-load.html?gpu=${gpu}&${mode.query}&hold=0.5&${switches}`);
			return holdResult(page, 30_000);
		};
		// The page asks before the first frame, and the sketch in the last one.
		for (const switches of ['view=normals', 'ask-at=0.5']) {
			expect(await hold(switches)).toMatchObject({ ok: true });
			expect(near(await middle(page), FACING), switches).toBe(true);
		}
		// The motion view has the hold draw the frame before too, so no later frame can show the view.
		const late = await hold('view=motion&ask-at=0.5');
		expect(late).toMatchObject({ ok: false, code: 'E1408' });
		expect(!late.ok && late.error).toContain('asked for a debug view in the last frame');
		await routeUntilEnded(page.context(), VIEW_FILE, (route) => route.abort());
		for (const switches of ['view=normals', 'ask-at=0.5']) {
			const failed = await hold(switches);
			expect(failed, switches).toMatchObject({ ok: false, code: 'E1408' });
			expect(!failed.ok && failed.error).toContain("the debug drawing 'debug_view' did not load");
		}
	});
}
