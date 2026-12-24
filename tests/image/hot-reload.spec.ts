// Hot updates of WGSL on the dev server, on every GPU tier. A copy of the hot reload fixture runs
// on a dev server of its own, which watches the copy's files. The test edits the WGSL of each of
// the three custom materials in turn: a surface function in a `.wgsl` file, one in a tagged
// template literal, and a full shader in a tagged template literal. Each edit must show in the
// frame with no page reload, and the frames must draw every object meanwhile. WGSL that does not
// compile shows in Vite's overlay while the old shader keeps drawing, and an edit that changes a
// material's uniforms reloads the page. WGSL that fails only with a feature that the scene uses shows
// its error too, as the page asks for that build. A failure prints what each part of the update path saw,
// with times: the server's file watcher, the plugin's messages, the page's console, where the hot
// client notes each update that reaches it, and any page load.
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { createLogger, createServer } from 'vite';
import { TIERS } from '../../packages/cli/src/page.js';
import null3d from '../../packages/vite-plugin/src/index.ts';
import { sourceResolve } from '../../tools/lib/source-condition.ts';
import { REPO_ROOT } from '../lib/server.ts';

/** What the engine's measurements give the test. */
interface HotStats {
	skippedDraws: number;
	pipelines: number;
}

/** What the fixture's page publishes for the test, and the measurement that the test runs there. */
interface HotPage {
	__hot: {
		engine: { measure(seconds: number): Promise<HotStats> };
		colors(): Promise<number[][]>;
		load: number;
	};
	__measuring?: { running: boolean; done: Promise<HotStats> };
}

/** How long each of the back-to-back measurements lasts, in seconds. */
const MEASURE_WINDOW_S = 1;

/**
 * How long an edit may take to show. A busy machine can take more than ten seconds for the first
 * edit.
 */
const EDIT_TIMEOUT_MS = 90_000;

/**
 * The channel that a pixel shows most clearly, or `other` for a dark pixel or one without a clear
 * channel. The tone curve brightens the other channels of a bright pure color a little.
 */
function colorOf([r = 0, g = 0, b = 0]: number[]): string {
	const [second = 0, most = 0] = [r, g, b].sort((x, y) => x - y).slice(1);
	if (most < 60 || most - second < 40) return 'other';
	return most === r ? 'red' : most === g ? 'green' : 'blue';
}

/** The color of each column of the frame: left, middle and right. None while the page loads. */
async function columns(page: Page): Promise<string[]> {
	const colors = await page
		.evaluate(() => (globalThis as unknown as Partial<HotPage>).__hot?.colors() ?? [])
		.catch(() => []);
	return colors.map(colorOf);
}

/** Waits until the columns show `expected`, and returns how long that took in milliseconds. */
async function shows(page: Page, expected: string[], timeoutMs = EDIT_TIMEOUT_MS): Promise<number> {
	const start = performance.now();
	await expect.poll(() => columns(page), { timeout: timeoutMs, intervals: [50] }).toEqual(expected);
	return performance.now() - start;
}

/** The number that the page draws anew each time it loads. */
function loadOf(page: Page): Promise<number> {
	return page.evaluate(() => (globalThis as unknown as HotPage).__hot.load);
}

/**
 * Starts measuring the engine in back-to-back windows until `stopMeasuring`, so that the totals
 * cover every edit however long the edits take. One fixed window would miss an edit that lands
 * after it ends.
 */
function startMeasuring(page: Page): Promise<void> {
	return page.evaluate((windowS) => {
		const hot = globalThis as unknown as HotPage;
		const measuring = { running: true, done: Promise.resolve({ skippedDraws: 0, pipelines: 0 }) };
		measuring.done = (async () => {
			const totals = { skippedDraws: 0, pipelines: 0 };
			while (measuring.running) {
				const stats = await hot.__hot.engine.measure(windowS);
				totals.skippedDraws += stats.skippedDraws;
				totals.pipelines += stats.pipelines;
			}
			return totals;
		})();
		hot.__measuring = measuring;
	}, MEASURE_WINDOW_S);
}

/** Ends the measurement that `startMeasuring` started, and returns its totals. */
function stopMeasuring(page: Page): Promise<HotStats> {
	return page.evaluate(() => {
		const measuring = (globalThis as unknown as HotPage).__measuring;
		if (!measuring) throw new Error('no measurement is running');
		measuring.running = false;
		return measuring.done;
	});
}

/** Replaces text in a file of the copy, which must hold it. */
function editFile(file: string, from: string, to: string): void {
	const text = readFileSync(file, 'utf8');
	if (!text.includes(from)) throw new Error(`${file} does not hold ${from}`);
	writeFileSync(file, text.replace(from, to));
}

for (const tier of TIERS) {
	test(`WGSL edits show without a page reload on ${tier}`, async ({ page }) => {
		test.setTimeout(420_000);
		const root = join(REPO_ROOT, 'target/hot-reload', `${tier}-${process.pid}`);
		rmSync(root, { recursive: true, force: true });
		mkdirSync(root, { recursive: true });
		cpSync(join(REPO_ROOT, 'tests/fixtures/hot-reload'), root, { recursive: true });
		// The copy imports the engine as the test pages do, from the packages that they install.
		symlinkSync(join(REPO_ROOT, 'tests/node_modules'), join(root, 'node_modules'));
		// What each part of the update path saw, with the time since the test began, for a failure.
		const began = Date.now();
		const seen: string[] = [];
		const note = (what: string) =>
			seen.push(
				`${((Date.now() - began) / 1000).toFixed(2)} s ${what.replace(/\s+/g, ' ').slice(0, 600)}`,
			);
		const logger = createLogger('info', { allowClearScreen: false });
		logger.info = (message) => note(`server: ${message}`);
		logger.warn = (message) => note(`server warning: ${message}`);
		logger.warnOnce = logger.warn;
		logger.error = (message) => note(`server error: ${message}`);
		page.on('console', (message) => note(`page ${message.type()}: ${message.text()}`));
		page.on('pageerror', (error) => note(`page error: ${String(error)}`));
		page.on('framenavigated', (frame) => {
			if (frame === page.mainFrame()) note(`page load: ${frame.url()}`);
		});
		const server = await createServer({
			root,
			configFile: false,
			customLogger: logger,
			cacheDir: join(root, '.vite'),
			plugins: [null3d()],
			resolve: sourceResolve,
			optimizeDeps: { noDiscovery: true },
			server: { host: 'localhost', port: 0 },
		});
		await server.listen();
		server.watcher.on('change', (file) => note(`watcher: ${file.slice(root.length)} changed`));
		const edit = (file: string, from: string, to: string) => {
			note(`edit: ${file.slice(root.length)}, ${from} to ${to}`);
			editFile(file, from, to);
		};
		let passed = false;
		try {
			await page.goto(`${server.resolvedUrls?.local[0]}?gpu=${tier}`);
			await page.waitForFunction(() => '__hot' in globalThis, null, { timeout: 60_000 });
			await shows(page, ['red', 'blue', 'green'], 30_000);
			const load = await loadOf(page);
			const tint = join(root, 'tint.wgsl');
			const sketch = join(root, 'sketch.ts');

			// Each edit shows with every object drawn in every frame meanwhile.
			await startMeasuring(page);
			edit(tint, 'vec3f(1.0, 0.0, 0.0)', 'vec3f(0.0, 1.0, 0.0)');
			const fileMs = await shows(page, ['green', 'blue', 'green']);
			edit(sketch, 's.emissive = vec3f(0.0, 0.0, 1.0)', 's.emissive = vec3f(1.0, 0.0, 0.0)');
			const literalMs = await shows(page, ['green', 'red', 'green']);
			edit(sketch, 'finish(vec3f(0.0, 1.0, 0.0)', 'finish(vec3f(0.0, 0.0, 1.0)');
			const fullMs = await shows(page, ['green', 'red', 'blue']);
			const stats = await stopMeasuring(page);
			// The times from each edit to its first frame read back, for the guides' figures.
			const description = `${tier}: file ${fileMs.toFixed(0)} ms, literal ${literalMs.toFixed(0)} ms, full shader ${fullMs.toFixed(0)} ms`;
			test.info().annotations.push({ type: 'hot update', description });
			console.log(`hot update ${description}`);
			expect(stats.skippedDraws).toBe(0);
			expect(stats.pipelines).toBeGreaterThan(0);
			expect(await loadOf(page)).toBe(load);

			// WGSL that does not compile shows in the overlay, and the old shader keeps drawing.
			edit(tint, 'vec3f(0.0, 1.0, 0.0)', 'vec3f(0.0, 1.0, 0.0) 2.0');
			const overlay = page.locator('vite-error-overlay');
			await expect(overlay).toBeAttached({ timeout: EDIT_TIMEOUT_MS });
			const message = await overlay.evaluate(
				(element) => element.shadowRoot?.querySelector('.message-body')?.textContent ?? '',
			);
			expect(message).toContain('null3D could not compile the WGSL:\ntint.wgsl:6:');
			expect(await columns(page)).toEqual(['green', 'red', 'blue']);
			// The fix closes the overlay and shows. It is saved as soon as the overlay shows, which can
			// come within the window after the broken save in which Vite's watcher drops a change, as
			// an editor's format on save does. The plugin reads the file again past that window, so
			// the fix still reaches the page.
			edit(tint, 'vec3f(0.0, 1.0, 0.0) 2.0', 'vec3f(0.0, 0.0, 1.0)');
			await shows(page, ['blue', 'red', 'blue']);
			await expect(overlay).not.toBeAttached();
			expect(await loadOf(page)).toBe(load);

			// A new uniform changes what the page keeps of the material, so the page reloads.
			edit(
				tint,
				'struct Uniforms { strength: f32 }',
				'struct Uniforms { strength: f32, gain: f32 }',
			);
			await expect.poll(() => loadOf(page).catch(() => load), { timeout: 30_000 }).not.toBe(load);
			await shows(page, ['blue', 'red', 'blue']);

			// WGSL that fails only in the builds that receive shadows compiles alone, so the update goes
			// to the page. The page asks for the build that it draws with, and the error shows.
			const end = '    return s;';
			edit(tint, end, `#ifdef RECEIVE_SHADOWS\n    let bad = 1.0 2.0;\n#endif\n${end}`);
			await expect(overlay).toBeAttached({ timeout: EDIT_TIMEOUT_MS });
			const later = await overlay.evaluate(
				(element) => element.shadowRoot?.querySelector('.message-body')?.textContent ?? '',
			);
			expect(later).toContain('null3D could not compile the WGSL:\ntint.wgsl:8:');
			expect(later).toContain('receive_shadows');
			expect(await columns(page)).toEqual(['blue', 'red', 'blue']);
			edit(tint, 'let bad = 1.0 2.0;', 's.emissive = vec3f(0.0, 1.0, 0.0);');
			await shows(page, ['green', 'red', 'blue']);
			passed = true;
		} finally {
			if (!passed) for (const line of seen) console.log(`hot update path on ${tier}: ${line}`);
			await server.close();
			rmSync(root, { recursive: true, force: true });
		}
	});
}
