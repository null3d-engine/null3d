import { expect, type Page, test } from '@playwright/test';
import { ENGINE_MODES } from '../lib/engine-checks.ts';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';
import {
	instanceFloors,
	type OverlayBoxes,
	type OverlayView,
	type StatsResult,
	statsProblems,
	tenths,
} from '../lib/stats-checks.ts';

/** The overlay's element, which the page adds to its body. */
const OVERLAY = '[data-null3d-stats]';
/** The overlay's header button, which shows and hides its card. */
const HEADER = `${OVERLAY} button[aria-controls="card"]`;
/** The overlay's card of figures. */
const CARD = `${OVERLAY} .card`;
/** The card's figures under its tabs, which scroll when the card's height stops them. */
const FIGURES = `${OVERLAY} .panes`;
/** The header's chevron, which points the way the card opens or closes. */
const CHEVRON = `${OVERLAY} .chevron`;
/** The button of the frame mode's symbol, and its tooltip. */
const MODE_BUTTON = `${OVERLAY} button[aria-describedby=mode-tip]`;
const TOOLTIP = `${OVERLAY} #mode-tip`;
/** The button of the target's symbol, and its tooltip. */
const TARGET_BUTTON = `${OVERLAY} button[aria-describedby=target-tip]`;
const TARGET_TIP = `${OVERLAY} #target-tip`;

// Each test that compares the overlay with the engine's mode fixes the preset, so both show one
// preset while the test reads them: an automatic start can change the preset during play.
const MODES = [
	...ENGINE_MODES.map((mode) => ({ ...mode, query: `gpu=webgpu&preset=high&${mode.query}` })),
	{ ...ENGINE_MODES[0], name: 'pipelined, WebGL2', query: 'gpu=webgl2&preset=high' },
	{
		...ENGINE_MODES[0],
		name: 'pipelined, WebGL2, from the ?stats switch',
		query: 'gpu=webgl2&preset=high&stats',
	},
];

/** Runs in the page: asks the sketch to show or hide the overlay. */
const show = (on: boolean) =>
	(globalThis as { showStats?: (show: boolean) => void }).showStats?.(on);
/** Runs in the page: asks the page to show or hide the overlay, or to change its options. */
const showFromPage = (
	request: boolean | { collapsed?: boolean; corner?: 'top-right' | 'bottom-right' },
) => (globalThis as { showPageStats?: (show: unknown) => void }).showPageStats?.(request);
/**
 * Opens the stats page and waits for its result. The page itself waits up to 20 s for the figures
 * after the engine starts, then reports what it has, so this wait is longer.
 */
async function openStats(page: Page, query: string): Promise<StatsResult & { error?: string }> {
	await page.goto(`stats.html?${query}`);
	const result = await pageResult<StatsResult & { error?: string }>(page, 45_000);
	expect(result.error).toBeUndefined();
	return result;
}

/** Calls one of the page's helpers by its name, and returns what it returns. */
function call<T>(page: Page, name: string, ...args: unknown[]): Promise<T> {
	return page.evaluate(
		([helper, values]) =>
			(globalThis as unknown as Record<string, (...each: unknown[]) => unknown>)[
				helper as string
			]?.(...(values as unknown[])) as T,
		[name, args] as const,
	);
}

/** The boxes of the canvas, the overlay's element and its header button, in the page. */
const boxes = (page: Page) => call<OverlayBoxes>(page, 'overlayBoxes');

/** The figures that the overlay shows now, by their names, read again in the page. */
const shownFigures = async (page: Page) =>
	(await call<OverlayView | null>(page, 'readOverlay'))?.figures ?? {};

/** Checks that the overlay sits on the canvas's top-right corner. */
function expectTopRight(at: OverlayBoxes): void {
	expect(at.host.right).toBeCloseTo(at.canvas.right, 0);
	expect(at.host.top).toBeCloseTo(at.canvas.top, 0);
}

/** Checks that the overlay sits on the canvas's bottom-right corner. */
function expectBottomRight(at: OverlayBoxes): void {
	expect(at.host.right).toBeCloseTo(at.canvas.right, 0);
	expect(at.host.bottom).toBeCloseTo(at.canvas.bottom, 0);
}

/** The computed turn of the header's chevron while it is turned half round, which points it up. */
const HALF_TURN = /^matrix\(-1, /;

/** Checks that the header button has the same right and top edges in two sets of boxes. */
function expectButtonKept(before: OverlayBoxes, after: OverlayBoxes): void {
	expect(after.button.right).toBeCloseTo(before.button.right, 0);
	expect(after.button.top).toBeCloseTo(before.button.top, 0);
}

for (const mode of MODES)
	test(`the stats overlay and the sketch's frame figures, ${mode.name}`, async ({
		page,
	}, testInfo) => {
		// The built overlay is one file in every thread mode, and the dev server's run covers the modes.
		test.skip(
			SOFTWARE_GPU &&
				testInfo.project.name === 'production build' &&
				ENGINE_MODES.slice(1).some(({ name }) => name === mode.name),
			'one thread mode covers the built overlay on a software GPU',
		);
		const result = await openStats(page, mode.query);
		expect(statsProblems(result)).toEqual([]);
		// Chrome's GPU paths time frames wherever they offer the timer.
		if (result.gpuTimer) expect(result.figures?.gpuMs).not.toBeNull();

		// The overlay keeps to the canvas's top-right corner, and its button stays put as the card
		// closes and opens again.
		const open = await boxes(page);
		expectTopRight(open);
		await page.evaluate(showFromPage, { collapsed: true });
		await expect(page.locator(CARD)).toBeHidden();
		const closed = await boxes(page);
		expectTopRight(closed);
		expectButtonKept(open, closed);
		await page.evaluate(showFromPage, { collapsed: false });
		await expect(page.locator(CARD)).toBeVisible();
		expectButtonKept(open, await boxes(page));

		// Hidden and shown again by the sketch and by the page, then gone with the engine.
		const overlay = page.locator(OVERLAY);
		await page.evaluate(show, false);
		await expect(overlay).toHaveCount(0);
		await page.evaluate(show, true);
		await expect(overlay).toHaveCount(1);
		await page.evaluate(showFromPage, false);
		await expect(overlay).toHaveCount(0);
		await page.evaluate(showFromPage, true);
		await expect(overlay).toHaveCount(1);
		await page.evaluate(() => (globalThis as { stopEngine?: () => Promise<void> }).stopEngine?.());
		await expect(overlay).toHaveCount(0);
	});

test('the stats overlay counts the draws of a WebGPU page that culls on the CPU', async ({
	page,
}) => {
	const result = await openStats(page, 'gpu=webgpu&preset=high&direct=on');
	// The forced switch proves that this page draws directly, where no culled readback will come.
	expect(result.drawPath).toBe('forced');
	expect(result.directDraws).toBe(true);
	expect(statsProblems(result)).toEqual([]);
});

/** The instance rows of the GPU memory test: twice the instances demo's. */
const ROWS = 20_000;
const MIB = 1024 * 1024;

for (const gpu of ['webgpu', 'webgl2'])
	test(`the stats overlay counts the GPU memory of instance rows and a shadow map, on ${gpu}`, async ({
		page,
	}) => {
		const result = await openStats(page, `gpu=${gpu}&preset=high&instances=${ROWS}`);
		expect(statsProblems(result)).toEqual([]);
		const { figures, instances, overlay } = result;
		if (!figures || !instances || !overlay) throw new Error('the page gave no figures');
		// Each row takes its 64 bytes in a GPU buffer, and each shadow cascade at least 2 bytes per
		// texel in a texture. The engine holds more besides, such as the canvas's targets.
		const floors = instanceFloors(instances);
		expect(figures.gpuBufferBytes).toBeGreaterThanOrEqual(floors.buffers);
		expect(figures.gpuTextureBytes).toBeGreaterThanOrEqual(floors.textures);
		expect(tenths(overlay.figures['gpu-buffers'])).toBeGreaterThanOrEqual(
			Math.floor((floors.buffers * 10) / MIB),
		);
		expect(tenths(overlay.figures['gpu-textures'])).toBeGreaterThanOrEqual(
			Math.floor((floors.textures * 10) / MIB),
		);
	});

test("the stats overlay shows an add-on feature's setting, budget, memory and GPU scope", async ({
	page,
}) => {
	const result = await openStats(page, 'gpu=webgl2&preset=medium&feature');
	const { feature } = result;
	if (!feature) throw new Error('the page added no feature');
	// The feature's own row names it, its one GPU scope, the preset's value of its setting, its
	// budget and the memory that it reports.
	expect(feature.added).toEqual({
		samples: 22,
		budgetMs: 4,
		budgetScale: 1,
		bytes: 1024 * 1024,
		gpuMs: null,
	});
	expect(feature.before).toBe(
		'test-glow gpu not measured samples 22 budget 4.0 of 4.0 ms memory 1.0 MiB',
	);
	// Low sets the setting's lighter value and the budget's shorter time, and the overlay follows.
	expect(feature.lowered).toEqual({
		samples: 0,
		budgetMs: 2,
		budgetScale: 1,
		bytes: 1024 * 1024,
		gpuMs: null,
	});
	expect(feature.after).toBe(
		'test-glow gpu not measured samples 0 budget 2.0 of 2.0 ms memory 1.0 MiB',
	);
});

test('the stats overlay leaves out the figures that the browser does not give, and its memory adds up', async ({
	page,
}) => {
	const result = await openStats(page, 'gpu=webgl2&preset=high&no-page-memory');
	expect(statsProblems(result)).toEqual([]);
	expect(Object.keys(result.overlay?.figures ?? {})).not.toContain('js-heap');
	expect(Object.keys(result.overlay?.figures ?? {})).not.toContain('page-memory');
});

test('the stats overlay opens and closes by pointer and keyboard, and keeps its button in place', async ({
	page,
}) => {
	await openStats(page, 'gpu=webgl2');
	await page.evaluate(showFromPage, { collapsed: true });
	const header = page.locator(HEADER);
	await expect(header).toHaveAttribute('aria-expanded', 'false');
	await expect(page.locator(CARD)).toBeHidden();
	await expect(header).toHaveText(/^\d+ fps$/);
	let at = await boxes(page);
	expectTopRight(at);

	// A click opens the card and a second closes it, and the button stays where it was.
	const collapsed = at;
	await header.click();
	await expect(header).toHaveAttribute('aria-expanded', 'true');
	await expect(page.locator(CARD)).toBeVisible();
	expectButtonKept(collapsed, await boxes(page));
	await header.click();
	await expect(header).toHaveAttribute('aria-expanded', 'false');
	expectButtonKept(collapsed, await boxes(page));

	// Enter and Space toggle it from the keyboard, with a focus ring, and the sketch's keyboard
	// input hears neither key.
	const keysBefore = (await call<{ keys: string[] }>(page, 'inputSeen')).keys.length;
	await header.focus();
	await page.keyboard.press('Enter');
	await expect(header).toHaveAttribute('aria-expanded', 'true');
	expect(await call(page, 'focusRing')).toEqual({ focused: true, outline: 'solid' });
	await page.keyboard.press(' ');
	await expect(header).toHaveAttribute('aria-expanded', 'false');
	expect((await call<{ keys: string[] }>(page, 'inputSeen')).keys.slice(keysBefore)).toEqual([]);

	// Over the open card, the pointer reaches the canvas: a drag there starts on the canvas.
	await page.keyboard.press('Enter');
	at = await boxes(page);
	const card = await page.locator(CARD).boundingBox();
	if (!card) throw new Error('the card has no box');
	const x = Math.max(card.x, at.canvas.left) + 10;
	const y = Math.min(card.y + card.height, at.canvas.bottom) - 10;
	const target = await call(page, 'elementAt', x, y);
	const downs = (await call<{ canvasDowns: number }>(page, 'inputSeen')).canvasDowns;
	expect(target).toBe('CANVAS');
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x - 20, y - 5);
	await page.mouse.up();
	expect((await call<{ canvasDowns: number }>(page, 'inputSeen')).canvasDowns).toBe(downs + 1);
});

test("the stats overlay's button shows the number alone, and its card shows the rate with its unit", async ({
	page,
}, info) => {
	await openStats(page, 'gpu=webgl2');
	await page.evaluate(showFromPage, { collapsed: true });
	const header = page.locator(HEADER);
	// Screen readers hear the unit, which takes no place in the button.
	await expect(header).toHaveAccessibleName(/^\d+ fps$/);
	const unit = await page.locator(`${OVERLAY} .fps-unit`).boundingBox();
	expect(unit?.width).toBeLessThanOrEqual(1);
	for (const [name, size] of [
		['desktop', { width: 1280, height: 720 }],
		['phone', { width: 320, height: 640 }],
	] as const) {
		await page.setViewportSize(size);
		await header.click();
		await expect(page.locator(`${OVERLAY} [data-figure="rate"]`)).toHaveText(/^\d+$/);
		await expect(page.locator(`${OVERLAY} .fig`).first()).toHaveText(/^\d+fps$/);
		// The largest counts of a heavy scene stay inside their columns.
		const crowded = await page.locator(`${OVERLAY} .figs`).evaluate((row) => {
			const values = [...row.querySelectorAll('b')];
			for (const [index, text] of ['120', '9999', '123.45 M', '12.30 M'].entries()) {
				const node = values[index]?.firstChild;
				if (node) node.textContent = text;
			}
			return values
				.filter((value) => value.scrollWidth > value.clientWidth)
				.map((value) => value.textContent);
		});
		expect(crowded).toEqual([]);
		await page.screenshot({ path: info.outputPath(`${name}-open.png`) });
		await header.click();
		await page.screenshot({ path: info.outputPath(`${name}.png`) });
	}
});

test('the stats overlay sits at the bottom right from the ?stats switch, opens above its button, and moves between corners', async ({
	page,
}) => {
	await openStats(page, 'gpu=webgl2&stats=bottom-right');
	const card = page.locator(CARD);
	const open = await boxes(page);
	expectBottomRight(open);
	// The card opens above the button, and the chevron points down, the way it closes.
	let box = await card.boundingBox();
	if (!box) throw new Error('the card has no box');
	expect(box.y + box.height).toBeLessThanOrEqual(open.button.top);
	await expect(page.locator(CHEVRON)).toHaveCSS('transform', 'none');

	// The card stops at the room on screen above the button, and its figures scroll there. The
	// stats page's canvas is short, so the card has less room than its figures need.
	expect(box.y).toBeGreaterThanOrEqual(0);
	const figures = page.locator(FIGURES);
	await expect(figures).toHaveAttribute('data-scrolls', '');
	await figures.hover();
	await page.mouse.wheel(0, 200);
	await expect.poll(() => figures.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

	// Closed, the chevron points up, the way the card opens, and the button stays put both ways.
	await page.evaluate(showFromPage, { collapsed: true });
	await expect(card).toBeHidden();
	const closed = await boxes(page);
	expectBottomRight(closed);
	expectButtonKept(open, closed);
	await expect(page.locator(CHEVRON)).toHaveCSS('transform', HALF_TURN);
	await page.locator(HEADER).click();
	await expect(card).toBeVisible();
	expectButtonKept(open, await boxes(page));

	// The page moves the overlay to the top right, where the card opens under the button.
	await page.evaluate(showFromPage, { corner: 'top-right' as const });
	const top = await boxes(page);
	expectTopRight(top);
	box = await card.boundingBox();
	if (!box) throw new Error('the card has no box');
	expect(box.y).toBeGreaterThanOrEqual(top.button.bottom);
	await expect(page.locator(CHEVRON)).toHaveCSS('transform', HALF_TURN);
});

test('the stats overlay keeps to the part of the canvas on screen, and its card within the screen', async ({
	page,
}) => {
	await openStats(page, 'gpu=webgl2&stats=bottom-right');
	const panel = page.locator(`${OVERLAY} .panel`);
	// A screen shorter than the canvas hides the canvas's bottom, so the button sits at the screen's
	// bottom, clear of a phone's home bar.
	await page.setViewportSize({ width: 1280, height: 150 });
	await expect.poll(async () => Math.round((await boxes(page)).host.bottom)).toBe(150);
	await expect(panel).toHaveAttribute('data-home-bar', '');
	await page.setViewportSize({ width: 1280, height: 720 });
	await expect
		.poll(async () => (await boxes(page)).host.bottom)
		.toBeCloseTo((await boxes(page)).canvas.bottom, 0);
	await expect(panel).not.toHaveAttribute('data-home-bar');

	// At the top right, a short screen stops the card at its bottom edge, and the figures scroll.
	await page.evaluate(showFromPage, { corner: 'top-right' as const });
	await page.setViewportSize({ width: 1280, height: 300 });
	const figures = page.locator(FIGURES);
	await expect(figures).toHaveAttribute('data-scrolls', '');
	const box = await page.locator(CARD).boundingBox();
	if (!box) throw new Error('the card has no box');
	expect(box.y + box.height).toBeLessThanOrEqual(300);
	// With room for the whole card, the figures do not scroll, and drags over them reach the canvas.
	await page.setViewportSize({ width: 1280, height: 720 });
	await expect(figures).not.toHaveAttribute('data-scrolls');
});

for (const { name, query, latency } of [
	{ name: 'pipelined', query: 'gpu=webgl2', latency: 'pipelined' },
	{ name: 'low latency', query: 'gpu=webgl2&latency=low', latency: 'low' },
])
	test(`the stats overlay names the ${name} mode with a symbol and a tooltip`, async ({ page }) => {
		const result = await openStats(page, query);
		const figures = result.overlay?.figures ?? {};
		expect(Object.keys(figures).filter((figure) => figure.startsWith('mode:'))).toEqual([
			`mode:${latency}`,
		]);
		expect('sketch-drawing' in figures).toBe(latency === 'low');
		expect('sketch' in figures).toBe(latency !== 'low');
		const button = page.locator(MODE_BUTTON);
		const tooltip = page.locator(TOOLTIP);
		await expect(button).toHaveAttribute(
			'aria-label',
			latency === 'low' ? 'Low-latency mode: what it means' : 'Pipelined mode: what it means',
		);
		await expect(tooltip).toBeHidden();
		// The keyboard's focus shows the tooltip, and moving it on hides it.
		await page.locator(HEADER).focus();
		await page.keyboard.press('Tab');
		await expect(button).toBeFocused();
		await expect(tooltip).toBeVisible();
		await page.keyboard.press('Shift+Tab');
		await expect(tooltip).toBeHidden();
		// A tap shows it with the pointer away, and a second tap hides it again.
		await button.click();
		await page.mouse.move(0, 0);
		await expect(tooltip).toBeVisible();
		await button.click();
		await page.mouse.move(0, 0);
		await expect(tooltip).toBeHidden();
	});

test("the stats overlay shows the display's rate above a lower target, with a faint mark on each bar", async ({
	page,
}) => {
	// A target of 30 fps sits below the rate of any display that the tests run on.
	const result = await openStats(page, 'gpu=webgl2&preset=high&target-fps=30');
	expect(statsProblems(result)).toEqual([]);
	// The page's result can come before the engine measures the display's refresh rate, and until
	// then the overlay shows the target alone, with no sign and no display mark. The checks wait for
	// the display's rate, then read the figures again.
	await expect.poll(async () => (await shownFigures(page)).display).toMatch(/^\d+ Hz$/);
	const figures = await shownFigures(page);
	expect(figures.target).toBe('≥30 fps · 33.3 ms');
	const hz = Number(figures.display?.match(/^(\d+) Hz$/)?.[1]);
	expect(hz).toBeGreaterThan(30);
	// Each bar spans twice the target's interval, so the display's mark sits at this share of it.
	const left = `${Math.round((30 / (2 * hz)) * 200) / 2}%`;
	const marks = page.locator(`${OVERLAY} .lane:not([hidden]) .mark.display`);
	expect(await marks.count()).toBeGreaterThan(0);
	for (const mark of await marks.all()) {
		await expect(mark).toBeVisible();
		expect(
			await mark.evaluate((node) => (node as unknown as { style: { left: string } }).style.left),
		).toBe(left);
	}
	const button = page.locator(TARGET_BUTTON);
	await expect(button).toHaveAttribute('aria-label', 'Target frame rate: what it means');
	await expect(page.locator(TARGET_TIP)).toContainText(`The display runs at ${hz} Hz`);
	await expect(page.locator(TARGET_TIP)).toContainText('It defends 30 fps.');
	// A tap shows the words, as for the mode's symbol.
	await button.click();
	await page.mouse.move(0, 0);
	await expect(page.locator(TARGET_TIP)).toBeVisible();
});

test("the stats overlay shows the target once where it is the display's full rate", async ({
	page,
}) => {
	const result = await openStats(page, 'gpu=webgl2&preset=high&target-fps=display');
	expect(statsProblems(result)).toEqual([]);
	const figures = result.overlay?.figures ?? {};
	expect(figures.display).toBeUndefined();
	expect(figures.target).toMatch(/^\d+ fps · \d+\.\d ms$/);
	await expect(page.locator(`${OVERLAY} .mark.display:not([hidden])`)).toHaveCount(0);
	await expect(page.locator(TARGET_TIP)).toContainText(
		"The engine defends the display's full rate",
	);
});

/**
 * True on CI's software GPU, whose frames are too slow for a display-rate window. CI draws with
 * SwiftShader in every Chrome project, the production build among them; only the plain project
 * says so in its name.
 */
const softwareGpu = () =>
	Boolean(process.env.CI) || test.info().project.name.startsWith('chromium-swiftshader');

for (const gpu of ['webgpu', 'webgl2'])
	test(`the collapsed stats overlay makes the GPU time and read back nothing, on ${gpu}`, async ({
		page,
	}) => {
		// The page draws, so it sees the GPU calls, and the sketch reads no figures of its own.
		const result = await openStats(
			page,
			`gpu=${gpu}&render=main&quiet&stats=collapsed&preset=medium`,
		);
		expect(result.overlay?.expanded).toBe('false');
		const calls = () =>
			page.evaluate(() =>
				(
					globalThis as {
						gpuCalls?: () => { timerQueries: number; resolves: number; readbacks: number };
					}
				).gpuCalls?.(),
			);
		// The engine samples GPU time on one frame in every few, so a slow GPU needs a longer window
		// than the display's rate suggests: CI's software GPU draws a frame every third of a second
		// or so, and two seconds can hold no sampled frame at all.
		const counted = async (waitMs = 2000) => {
			const before = await calls();
			await page.waitForTimeout(waitMs);
			const after = await calls();
			if (!before || !after) throw new Error('the page counts no GPU calls');
			return {
				timerQueries: after.timerQueries - before.timerQueries,
				resolves: after.resolves - before.resolves,
				readbacks: after.readbacks - before.readbacks,
			};
		};
		// The engine's start-up calibration measures frames on its own, and on a slow GPU that
		// measurement still runs after the card is ready; the timer samples while any measurement
		// runs, so the count waits for the first window that shows none.
		let quiet = await counted();
		for (
			let tries = 1;
			tries < 6 && quiet.readbacks + quiet.resolves + quiet.timerQueries > 0;
			tries++
		)
			quiet = await counted();
		expect(quiet).toEqual({ timerQueries: 0, resolves: 0, readbacks: 0 });
		// The open card samples, which shows that the page counts what the GPU path does.
		await page.evaluate(showFromPage, { collapsed: false });
		await page.waitForTimeout(500);
		const open = await counted(softwareGpu() ? 8000 : 2000);
		// The software GPU advertises the timer but reports none: 0 queries in 8 seconds, with the
		// card open. Its own page reports the timer from the adapter's list.
		if (result.gpuTimer && !softwareGpu())
			expect(open.timerQueries + open.resolves + open.readbacks).toBeGreaterThan(0);
	});

/** The overlay's tabs, and the pane that each one shows. */
const TABS = `${OVERLAY} [role=tab]`;
const pane = (page: Page, name: string) => page.locator(`${OVERLAY} #pane-${name}`);

test('the stats overlay shows one tab at a time, and each tab keeps its figures', async ({
	page,
}) => {
	const result = await openStats(page, 'gpu=webgl2');
	const tabs = page.locator(TABS);
	await expect(tabs).toHaveText(['Frame', 'Memory', 'Steps', 'Systems']);
	await expect(pane(page, 'frame')).toBeVisible();
	for (const name of ['memory', 'steps', 'systems']) await expect(pane(page, name)).toBeHidden();
	// The frame tab holds the GPU's time and the geometry figures.
	const gpu = page.locator(`${OVERLAY} #pane-frame [data-figure="gpu"]`);
	await expect(gpu).toBeVisible();
	await expect(page.locator(`${OVERLAY} [data-figure="triangles"]`)).toBeVisible();
	await expect(page.locator(`${OVERLAY} [data-figure="draws"]`)).toBeVisible();
	// A figure in a tab that does not show is not drawn, though the overlay keeps it current.
	const memory = page.locator(`${OVERLAY} #pane-memory [data-figure="memory"]`);
	await expect(memory).toBeHidden();
	await tabs.nth(1).click();
	await expect(pane(page, 'memory')).toBeVisible();
	await expect(pane(page, 'frame')).toBeHidden();
	await expect(memory).toBeVisible();
	await expect(memory).toHaveText(/^\d+\.\d MiB$/);
	// Each cost that the preset limits shows beside its limit.
	for (const name of ['textures', 'geometry', 'shadow maps'])
		await expect(page.locator(`${OVERLAY} [data-figure="limit:${name}"]`)).toHaveText(
			/^\d+\.\d of \d+\.\d MiB$/,
		);
	// The frame tab's figures keep their values while another tab shows.
	await expect(gpu).toBeHidden();
	// The systems tab holds the register, or the note that says this build reports none.
	await tabs.nth(3).click();
	await expect(pane(page, 'systems')).toBeVisible();
	await expect(page.locator(`${OVERLAY} [data-figure="draws"]`)).toBeHidden();
	if (result.register)
		await expect(page.locator(`${OVERLAY} [data-figure="area:scene"]`)).toBeVisible();
	else await expect(page.locator(`${OVERLAY} #pane-systems .empty`)).toBeVisible();
	// Back on the frame tab, the figures are still correct.
	await tabs.nth(0).click();
	await expect(pane(page, 'frame')).toBeVisible();
	await expect(page.locator(`${OVERLAY} [data-figure="triangles"]`)).toHaveText(/^[1-9]/);
	await expect(gpu).toHaveText(/^\d+\.\d ms$|^not measured$/);
});

test('the stats overlay keeps the card width and takes its height from the tab', async ({
	page,
}) => {
	const result = await openStats(page, 'gpu=webgl2');
	const card = page.locator(`${OVERLAY} .card`);
	const tabs = page.locator(TABS);
	const heights: number[] = [];
	for (const index of [0, 1, 2, 3]) {
		await tabs.nth(index).click();
		const box = await card.boundingBox();
		if (!box) throw new Error('the card has no box');
		// The card is 360 pixels wide whatever the tab holds, and its height is the tab's content,
		// so no tab leaves an empty card below its figures.
		expect(box.width).toBeCloseTo(360, 0);
		heights.push(box.height);
	}
	if (result.register) {
		await tabs.nth(3).click();
		expect(await page.locator(`${OVERLAY} #pane-systems .area`).count()).toBe(10);
	}
	// No tab leaves an empty card: the card's lower edge sits within its padding of the lowest
	// figure the tab draws.
	for (const index of [0, 1, 2, 3]) {
		await tabs.nth(index).click();
		const gap = Number(
			await page.evaluate(`(() => {
				const root = document.querySelector('[data-null3d-stats]')?.shadowRoot;
				const card = root?.querySelector('.card')?.getBoundingClientRect();
				const pane = root?.querySelector('.pane:not([hidden])');
				if (!card || !pane) return -1;
				let lowest = -Infinity;
				for (const node of pane.querySelectorAll('*')) {
					const box = node.getBoundingClientRect();
					if (box.width > 0 && box.height > 0) lowest = Math.max(lowest, box.bottom);
				}
				return card.bottom - lowest;
			})()`),
		);
		expect(gap).toBeGreaterThanOrEqual(0);
		expect(gap).toBeLessThan(16);
	}
	// The tabs hold different amounts, so a card that followed its content changes height.
	expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(20);
});
