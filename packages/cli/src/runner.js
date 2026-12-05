// The headless runner: a server of the project, its own Vite dev server or a production build, and
// a headless browser. It opens the project's pages with the engine's switches, such as hold mode,
// and returns what the engine gave, such as the held frame or the error that stopped it, with what
// the page and the server logged meanwhile.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { defaultEnvironment, launchBrowser } from './browser.js';
import { HOLD_SCRIPT_GLOBAL, holdPath, readHold, switchedPath, watchConsole } from './page.js';
import { RECORDING_PATH } from './recording-page.js';
import { startBuildServer, startDevServer } from './server.js';

/** @import { Browser, Page } from 'playwright-core' */
/** @import { Environment } from './browser.js' */
/** @import { HoldFailure, HoldReport, HoldScript, Tier } from './page.js' */
/** @import { PluginOption } from 'vite' */
/** @import { DevServer } from './server.js' */

/**
 * @typedef {object} Runner
 * @property {DevServer} server The project's server: its dev server, or a server of its build.
 * @property {Browser} browser
 * @property {Environment} environment Where the browser draws.
 * @property {string} browserName The browser's name and version, such as `Chrome 141.0.7390.54`.
 * @property {() => Promise<void>} close Stops the browser and the server.
 */

/**
 * @typedef {object} HoldOptions
 * @property {string} path The page, from the server's root, with any query of its own.
 * @property {number} [time] The sketch time to hold at, in seconds. Without it, the engine holds
 *   at the page's own hold time, or at 0.
 * @property {Tier} [gpu] The GPU tier to force. Without it, the engine picks one.
 * @property {readonly [number, number]} size The browser window's size in CSS pixels, at one
 *   device pixel per CSS pixel.
 * @property {number} timeoutMs How long the page may take to publish the held frame.
 * @property {HoldScript} [script] A timed script for the engine to perform as it holds.
 */

/**
 * @template T
 * @typedef {object} VisitedPage
 * @property {string} path The page with its switches.
 * @property {T | HoldFailure} result What the visit gave, or why the page could not open.
 * @property {string[]} errors The page's uncaught errors and console errors, then the server's
 *   errors.
 * @property {string[]} warnings The page's console warnings.
 * @property {number} ms Time from the page's navigation to the result, in milliseconds.
 */

/**
 * A page opened in hold mode: its result is the held frame, or the error that stopped the hold.
 *
 * @typedef {VisitedPage<HoldReport>} HeldPage
 */

/** How often the runner looks for hold mode's result. */
const POLL_MS = 100;

/**
 * Starts a server of the project in the current folder and a headless browser. The server is the
 * project's Vite dev server, with any `plugins` besides the project's own, or with `production`, a
 * server of a production build of the project, whose files carry source maps with `sourcemap`, and
 * whose engine shader builds are the files that the shared shader build wrote rather than copies
 * that the build emitted. `browserArgs` adds flags to the browser's own.
 *
 * @param {{ environment?: Environment, production?: boolean, sourcemap?: boolean, plugins?: PluginOption[], browserArgs?: readonly string[] }} [options]
 * @returns {Promise<Runner>}
 */
export async function startRunner({
	environment = defaultEnvironment(),
	production = false,
	sourcemap = false,
	plugins,
	browserArgs = [],
} = {}) {
	const server = await (production ? startBuildServer({ sourcemap }) : startDevServer({ plugins }));
	try {
		const browser = await launchBrowser(environment, browserArgs);
		return {
			server,
			browser,
			environment,
			browserName: `${environment === 'chrome-real-gpu' ? 'Chrome' : 'Chromium'} ${browser.version()}`,
			async close() {
				await browser.close();
				await server.close();
			},
		};
	} catch (error) {
		await server.close();
		throw error;
	}
}

/**
 * A failed hold with no error code, for a page that failed outside the engine.
 *
 * @param {string} error
 * @returns {HoldFailure}
 */
export const failure = (error) => ({ ok: false, code: null, error });

/**
 * Resolves with `promise`, or with a failure once `ms` milliseconds have passed.
 *
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {string} error
 * @returns {Promise<T | HoldFailure>}
 */
export async function within(promise, ms, error) {
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let timer;
	const late = new Promise((resolve) => {
		timer = setTimeout(() => resolve(failure(error)), ms);
	});
	try {
		return await Promise.race([promise, /** @type {Promise<HoldFailure>} */ (late)]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Opens a page in a new browser window, and returns what `visit` gives with what the page and the
 * server logged meanwhile. `visit` loads the page's address itself, and reads the page's errors as
 * they come.
 *
 * @template T
 * @param {Runner} runner
 * @param {{ path: string, size: readonly [number, number], timeoutMs: number, script?: HoldScript }} options The page
 *   with its switches, the window's size in CSS pixels, how long the page may take, and the timed
 *   script that the engine performs in hold mode.
 * @param {(page: Page, errors: readonly string[], url: string, timeoutMs: number) => Promise<T>} visit
 * @returns {Promise<VisitedPage<T>>}
 */
export async function visitPage({ server, browser }, { path, size, timeoutMs, script }, visit) {
	const url = new URL(path, server.url);
	// Vite answers an address that has no file with the project's main page, so a mistyped page
	// would draw that page instead.
	if (url.pathname.endsWith('.html') && !server.hasFile(decodeURIComponent(url.pathname)))
		return {
			path,
			result: failure(`the project has no page ${url.pathname}`),
			errors: [],
			warnings: [],
			ms: 0,
		};
	const [width, height] = size;
	const context = await browser.newContext({
		viewport: { width, height },
		deviceScaleFactor: 1,
		ignoreHTTPSErrors: true,
	});
	// The engine reads the script from the page's global as it starts in hold mode. A page's own
	// scripts run after this one, so the global is there before the engine looks for it.
	if (script !== undefined)
		await context.addInitScript(
			({ key, value }) => {
				/** @type {Record<string, unknown>} */ (globalThis)[key] = value;
			},
			{ key: HOLD_SCRIPT_GLOBAL, value: script },
		);
	const serverErrors = server.errors.length;
	// Stacks name the server's address, whose port changes on every run: paths from its root stay.
	const fromRoot = (/** @type {string} */ text) => text.replaceAll(url.origin, '');
	try {
		const page = await context.newPage();
		const log = watchConsole(page);
		const started = performance.now();
		const result = await visit(page, log.errors, url.href, timeoutMs);
		const logged = server.errors.slice(serverErrors).map((error) => `server error: ${error}`);
		return {
			path,
			result,
			errors: [...log.errors, ...logged].map(fromRoot),
			warnings: log.warnings.map(fromRoot),
			ms: Math.round(performance.now() - started),
		};
	} finally {
		await context.close();
	}
}

/**
 * Opens a page in hold mode in a new browser window, and returns hold mode's result with what the
 * page and the dev server logged.
 *
 * @param {Runner} runner
 * @param {HoldOptions} options
 * @returns {Promise<HeldPage>}
 */
export function holdPage(runner, { path, time, gpu, size, timeoutMs, script }) {
	return visitPage(
		runner,
		{ path: holdPath(path, { time, gpu }), size, timeoutMs, script },
		waitForHold,
	);
}

/**
 * Opens a page that replays a recording, and waits for its last frame. The recording's address is
 * the one that the run's plugin serves; a replay needs no hold time, because the recording gives
 * each frame's step.
 *
 * @param {Runner} runner
 * @param {{ path: string, gpu?: Tier, size: readonly [number, number], timeoutMs: number }} options
 * @returns {Promise<HeldPage>}
 */
export function replayPage(runner, { path, gpu, size, timeoutMs }) {
	return visitPage(
		runner,
		{ path: switchedPath(path, { replay: RECORDING_PATH, gpu }), size, timeoutMs },
		waitForHold,
	);
}

/**
 * Loads a page, then calls `poll` until it gives a result. `poll` hears whether the time has run
 * out, and must then give one. A page that does not load, or whose tab crashes, fails at once.
 *
 * @template T
 * @param {Page} page
 * @param {string} url
 * @param {number} timeoutMs
 * @param {(overdue: boolean) => Promise<T | undefined>} poll
 * @returns {Promise<T | HoldFailure>}
 */
export async function pollPage(page, url, timeoutMs, poll) {
	const deadline = performance.now() + timeoutMs;
	let crashed = false;
	page.on('crash', () => {
		crashed = true;
	});
	try {
		await page.goto(url, { timeout: timeoutMs });
	} catch (error) {
		return failure(`the page did not load: ${error instanceof Error ? error.message : error}`);
	}
	for (;;) {
		if (crashed) return failure('the browser tab crashed before the engine published a result');
		const result = await poll(performance.now() > deadline);
		if (result !== undefined) return result;
		await sleep(POLL_MS);
	}
}

/**
 * Loads a page and waits for hold mode's result. A page that logged an error and has not started
 * the engine in hold mode by the time it loaded fails at once: a page script that throws, or a
 * module that fails to load, stops the page before it can start the engine.
 *
 * @param {Page} page
 * @param {readonly string[]} errors The page's errors so far, which grow while it runs.
 * @param {string} url
 * @param {number} timeoutMs
 * @returns {Promise<HoldReport>}
 */
function waitForHold(page, errors, url, timeoutMs) {
	const seconds = timeoutMs / 1000;
	return pollPage(page, url, timeoutMs, async (overdue) => {
		// A page that reloads, as Vite's dev server asks after it bundles new dependencies, has no
		// state to read for a moment.
		const state = await readHold(page).catch(() => ({ started: true, report: undefined }));
		if (state.report) return state.report;
		if (!state.started && errors.length > 0)
			return failure('the page failed before it started the engine in hold mode');
		if (overdue)
			return failure(
				state.started
					? `the engine published no held frame within ${seconds} s`
					: `the page did not start the engine in hold mode within ${seconds} s. Hold mode needs a page that starts the engine as it loads, with no click`,
			);
		return undefined;
	});
}

/**
 * Throws when the project has a page that its production build left out. Vite builds `index.html`
 * alone unless the config lists more pages.
 *
 * @param {string} page
 * @param {(path: string) => boolean} built Whether the build has a file, from its root.
 */
export function unbuiltPage(page, built) {
	const file = decodeURIComponent(new URL(page, 'http://localhost').pathname);
	if (file.endsWith('.html') && !built(file) && existsSync(join(process.cwd(), file)))
		throw new Error(
			`the production build has no page ${file}. Vite builds index.html alone, unless build.rolldownOptions.input in the project's Vite config lists more pages`,
		);
}
