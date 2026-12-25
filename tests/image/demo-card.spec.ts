// Every demo's loading card closes over a settled scene. The examples page starts each demo live,
// and the card closes when `engine.settled` resolves, which also gives the page's stage
// `data-scene-ready`. Until then the card's solid ground hides the canvas. A scene that has not
// settled within the page's time for it after its first frame keeps its card and logs a console
// warning: here that warning fails the test, as does a card that shows an error or lets the scene
// show through.
//
// The page names the preset, as a returning visitor's stored preset check does: the check of a
// first visit holds back the frames that only load while the first view's textures upload, so a
// start without a preset is not the start that most visits make.
//
// A real GPU opens every demo. CI's software GPU takes minutes over a showcase's first frame and
// over the work after it, past the page's time for it, so there it opens a short list of light demos
// whose settling covers a later texture group and an add-on's own ready promise. A water or glTF
// model scene there settles past that time. The first load of a fresh dev server pays the server's
// compile of the material's shader builds beside the software GPU, and the page's limit counts
// it. So a load that ends in that warning alone opens the demo once more, to check that its card
// closes over a settled scene on the warm server.
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium, expect, type Page, test } from '@playwright/test';
import { DEMOS } from '../../examples/demos.ts';
import { defaultEnvironment } from '../../packages/cli/src/browser.js';

/** The preset that every demo starts at. */
const PRESET = 'medium';
/** True on the software GPU, where the test opens the short list. */
const SOFTWARE_GPU = defaultEnvironment() === 'chromium-swiftshader';
/** The demos that the software GPU opens. */
const SOFTWARE_LIST = new Set(['terrain', 'time-of-day', 'shared-textures']);
/** The start of the page's warning for a scene that did not settle in time. */
const UNSETTLED = 'The scene did not settle within';
/**
 * The page's time from the first frame to its warning, and a margin for the warning to arrive. A
 * test waits no longer than this past the first frame.
 */
const AFTER_FIRST_FRAME_MS = 45_000;
/** How long a demo without a time of its own may take to draw its first frame. */
const FIRST_FRAME_MS = 60_000;
/**
 * How long a demo may take to draw its first frame on the software GPU. A demo's first frame there
 * took up to half a minute alone, and a runner that builds its first pages and runs two workers on
 * four cores takes several times that.
 */
const SOFTWARE_FIRST_FRAME_MS = 300_000;
/**
 * The window of the software GPU: the page's own canvas fills the window, and the software GPU
 * draws each pixel on the CPU, so a smaller window keeps a first frame within reach. The scene
 * settles the same way at any size.
 */
const SOFTWARE_WINDOW = { width: 640, height: 400 };
/**
 * How many loads the software GPU allows: a cold load that may run out the page's limit, and the
 * load after it.
 */
const SOFTWARE_LOADS = 2;
/** How many times the card check opens a demo. */
const LOADS = SOFTWARE_GPU ? SOFTWARE_LOADS : 1;
/** How often the test reads the page's state. */
const POLL_MS = 250;
/**
 * How long a test waits for its own browser to close. A browser still open by then is ended with the
 * worker, so a close that hangs costs the test this wait and no more.
 */
const CLOSE_MS = 30_000;

/** What the page shows of the start. */
interface CardState {
	/** True once the stage has `data-scene-ready`. */
	ready: boolean;
	/** The card's error text, when it shows one. */
	error: string | null;
	/** True while no card covers the canvas, or one that the canvas shows through. */
	bare: boolean;
	/** The readiness marks, in milliseconds from the page's navigation. */
	firstFrame: number | null;
	settled: number | null;
}

const demos = SOFTWARE_GPU ? DEMOS.filter((demo) => SOFTWARE_LIST.has(demo.name)) : DEMOS;

// Each test opens a demo of its own, so they run side by side.
test.describe.configure({ mode: 'parallel' });

for (const gpu of ['webgpu', 'webgl2'] as const)
	for (const demo of demos) {
		test(`the ${demo.name} demo's card closes over a settled scene, on ${gpu}`, async ({
			baseURL,
			headless,
			launchOptions,
		}) => {
			const firstFrameMs = SOFTWARE_GPU
				? SOFTWARE_FIRST_FRAME_MS
				: (demo.timeoutSeconds ?? 0) * 1000 || FIRST_FRAME_MS;
			test.setTimeout(LOADS * (firstFrameMs + AFTER_FIRST_FRAME_MS) + 30_000 + CLOSE_MS);
			// Each demo opens in a browser of its own, which closes with the test. On CI's software
			// GPU, the browser that had shown the terrain demo on WebGL2 opened no new context for the
			// next test in the same worker, which timed out before it started.
			const browser = await chromium.launch({ ...launchOptions, headless });
			try {
				const page = await browser.newPage({
					baseURL,
					...(SOFTWARE_GPU ? { viewport: SOFTWARE_WINDOW } : {}),
				});
				await checkCard(page, demo.name, gpu, firstFrameMs);
			} finally {
				await Promise.race([browser.close(), sleep(CLOSE_MS)]);
			}
		});
	}

/** Opens a demo and checks that its card closes over a settled scene. */
async function checkCard(
	page: Page,
	name: string,
	gpu: string,
	firstFrameMs: number,
): Promise<void> {
	const warnings: string[] = [];
	const faults: string[] = [];
	page.on('console', (message) => {
		if (message.text().startsWith(UNSETTLED)) warnings.push(message.text());
	});
	page.on('pageerror', (error) => faults.push(error.message));
	const url = `/examples/index.html?demo=${name}&preset=${PRESET}&gpu=${gpu}`;
	let state: CardState | undefined;
	let early = false;
	let reading = '';
	for (let load = 1; load <= LOADS; load++) {
		warnings.length = 0;
		faults.length = 0;
		if (load === 1) await page.goto(url);
		else await page.reload();
		const read = await readCard(page, firstFrameMs, warnings);
		state = read.state;
		early ||= read.early;
		const settleMs =
			state.firstFrame !== null && state.settled !== null
				? Math.round(state.settled - state.firstFrame)
				: null;
		reading = `${name} on ${gpu}${load > 1 ? ' on a second load' : ''}: first frame ${state.firstFrame === null ? 'none' : `${Math.round(state.firstFrame)} ms`}, settled ${settleMs === null ? 'never' : `${settleMs} ms after it`}${faults.length ? `; page errors: ${faults.join(' | ')}` : ''}`;
		console.log(reading);
		// Only the software GPU's cold first load may run out the page's limit, with no other fault,
		// and the load after it must settle.
		if (warnings.length === 0 || state.error !== null || faults.length > 0) break;
	}
	if (state === undefined) throw new Error(`${name} on ${gpu}: the card was never read`);
	expect(state.error, reading).toBeNull();
	expect(warnings, reading).toEqual([]);
	expect(state.firstFrame, reading).not.toBeNull();
	expect(state.ready, reading).toBe(true);
	expect(early, `${reading}; the scene showed before it had settled`).toBe(false);
}

/**
 * Waits for the open demo's card to close, its error to show, or the page's own settle limit to
 * run out. `warnings` collects the page's warning that its limit ran out.
 */
async function readCard(
	page: Page,
	firstFrameMs: number,
	warnings: readonly string[],
): Promise<{ state: CardState; early: boolean }> {
	let started = Date.now();
	let early = false;
	let firstSeen: number | undefined;
	for (;;) {
		const state = await page
			.evaluate(() => {
				interface Found {
					textContent: string | null;
					getAttribute(name: string): string | null;
					hasAttribute(name: string): boolean;
				}
				const { document } = globalThis as unknown as {
					document: { querySelector(selector: string): Found | null };
				};
				const { getComputedStyle } = globalThis as unknown as {
					getComputedStyle(element: Found): { backgroundColor: string; opacity: string };
				};
				const card = document.querySelector('.loader');
				const ground = card && getComputedStyle(card);
				const canvas = document.querySelector('main canvas');
				const mark = (name: string) => {
					const value = canvas?.getAttribute(`data-null3d-${name}`);
					return value ? Number(value) : null;
				};
				return {
					// An opaque color computes to rgb(), and one with transparency to rgba().
					bare: !(ground?.opacity === '1' && /^rgb\(/.test(ground.backgroundColor)),
					ready: document.querySelector('main')?.hasAttribute('data-scene-ready') ?? false,
					error: document.querySelector('.loader--error')?.textContent ?? null,
					firstFrame: mark('first-frame'),
					settled: mark('settled'),
				};
			})
			.catch((error: Error) => {
				// The dev server reloads a page when it first bundles a module that the page asks
				// for, which starts the demo again: the wait starts again with it.
				if (!error.message.includes('Execution context was destroyed')) throw error;
				started = Date.now();
				firstSeen = undefined;
				return undefined;
			});
		if (state === undefined) continue;
		if (state.firstFrame !== null && !state.ready && state.bare) early = true;
		if (state.ready || state.error !== null || warnings.length > 0) return { state, early };
		const now = Date.now();
		if (state.firstFrame !== null) firstSeen ??= now;
		const late =
			firstSeen === undefined
				? now - started > firstFrameMs
				: now - firstSeen > AFTER_FIRST_FRAME_MS;
		if (late) return { state, early };
		await page.waitForTimeout(POLL_MS);
	}
}
