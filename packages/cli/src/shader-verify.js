// null3d shaders verify: builds the project for production with its shader list, serves the
// build, drives each live page on the GPU paths, and fails when the engine reports a word that the
// list lacks. A pipeline or pass whose word is missing is skipped, so the scene stays and the
// check finds the word. A page that the check cannot load, start or drive fails it too, and only a
// device that cannot start the engine on a path skips that page and path.
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { readArguments, readMilliseconds, UsageError } from './args.js';
import { defaultEnvironment, launchBrowser } from './browser.js';
import { ENGINE_GLOBAL, switchedPath } from './page.js';
import { failure, within } from './runner.js';
import { startBuildServer } from './server.js';
import { waitForLoads } from './shader-loading.js';
import { loadSteps, requestWatch, scrollToEnd, sweepHud } from './shader-record.js';
import { counted } from './text.js';

/** @import { Page } from 'playwright-core' */

/** The GPU paths that `verify` drives unless `--gpu` names one. */
const TIERS = ['webgpu', 'compat', 'webgl2'];

/** How long a page may take to load and start, in ms. */
const LOAD_MS = 120_000;

/** How long the page rests after its states are driven, so a late pipeline reports its word. */
const SETTLE_MS = 5_000;

/** How often the check looks for the engine while the page starts, in ms. */
const POLL_MS = 100;

/** How long the element that `--click` names may take to appear, in ms. */
const CLICK_MS = 30_000;

/**
 * The engine's error for a start that found no GPU path that the address allows: the device lacks
 * WebGPU or WebGL2, whichever the check forces.
 */
const NO_PATH = /\bE1301\b/;

/** A code of the engine's errors, which an error that stopped the engine's start carries. */
const ENGINE_CODE = /\bE1\d{3}\b/;

/** The page errors that a failure's line quotes. */
const QUOTED_ERRORS = 3;

const OPTIONS = /** @type {const} */ ({
	base: { type: 'string' },
	live: { type: 'string', multiple: true },
	click: { type: 'string' },
	scroll: { type: 'boolean', default: false },
	'scroll-dwell': { type: 'string' },
	steps: { type: 'string' },
	gpu: { type: 'string' },
	'settle-ms': { type: 'string' },
	'max-ms': { type: 'string' },
	'timeout-ms': { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli shaders verify [options]

Builds the project for production with the shader list that the Vite plugin's shaders.list option
names, serves the build, drives each live page on each GPU path, and fails when the engine reports
a permutation word that the list lacks. A pipeline or pass whose word is missing is skipped, so the
scene stays, and this check names the state that reached it. Record the pages again with
bunx @null3d/cli shaders record, or add the word with --extra, and build again.

Options:
  --base <url>              The address of a server that serves a production build with the
                            project's shader list. The build must read the check's address
                            switches: build it with null3d({ urlSwitches: true }). Without it, the
                            command builds the project and serves the build itself
  --live <path>             A page to drive. Repeat it for each page (/)
  --click <selector>        An element to press after each page loads, for a page whose engine
                            starts on a click, such as "#play"
  --steps <file>            A module whose default export, or steps export, is a function of
                            { page, log, path } that drives the page through its states. Use it
                            for action-gated and time-based states
  --scroll                  Scroll each live page down to its end, one window's height at a time
  --scroll-dwell <ms>       Rest after each scroll step, so a state that arrives with time reaches
                            its word (0)
  --gpu <paths>             Check some of webgpu, compat and webgl2, joined by commas
                            (webgpu,compat,webgl2)
  --settle-ms <ms>          Wait after the states are driven until every named residency group
                            is resident and no pipeline has built for this time (5000)
  --max-ms <ms>             The longest a page may draw before the check reads its words (60000)
  --timeout-ms <ms>         The longest a page may take to load, start the engine and draw its
                            first frame (120000)

The check fails as a whole when any page on any path lacks a word. It prints each missing word,
the page, the path and the pipeline that asked for it. It also fails when a page does not load,
does not start the engine or draw its first frame, or cannot be driven. A page and path are skipped
when the browser offers no WebGPU adapter or WebGL2 context for the path, or when the engine
reports E1301. A run that skips every page and path fails, because it checked nothing.`;

/**
 * The options that `args` gives the verify subcommand.
 *
 * @param {readonly string[]} args The arguments after `verify`.
 */
export function parseVerifyArgs(args) {
	const { values } = readArguments(args, OPTIONS, false);
	const { base, click, scroll, steps, gpu, help } = values;
	if (base !== undefined && !/^https?:\/\//.test(base))
		throw new UsageError(`--base takes an address such as https://localhost:5173, not "${base}"`);
	const live = values.live ?? [];
	for (const path of live)
		if (/^[a-z][a-z0-9+.-]*:/i.test(path) || !path.startsWith('/'))
			throw new UsageError(`--live takes a path from the server's root, such as /, not "${path}"`);
	const tiers = gpu === undefined ? [...TIERS] : gpu.split(',').filter((tier) => tier !== '');
	for (const tier of tiers)
		if (!TIERS.includes(tier))
			throw new UsageError(`--gpu takes ${TIERS.join(', ')}, not "${tier}"`);
	if (tiers.length === 0) throw new UsageError('--gpu names no GPU path');
	return {
		base,
		live: live.length === 0 ? ['/'] : live,
		click,
		scroll,
		scrollDwell:
			values['scroll-dwell'] === undefined
				? 0
				: readMilliseconds('--scroll-dwell', values['scroll-dwell']),
		steps,
		tiers,
		settleMs:
			values['settle-ms'] === undefined
				? SETTLE_MS
				: readMilliseconds('--settle-ms', values['settle-ms']),
		maxMs:
			values['max-ms'] === undefined
				? 60_000
				: readMilliseconds('--max-ms', values['max-ms'], { above: true }),
		timeoutMs:
			values['timeout-ms'] === undefined
				? LOAD_MS
				: readMilliseconds('--timeout-ms', values['timeout-ms'], { above: true }),
		help,
	};
}

/**
 * The address that checks `path` on `tier`. The `bench` switch publishes the engine on the page,
 * so the check waits for the first frame instead of guessing when the page is ready, and
 * `shader-tools` turns on the engine's live loading state.
 *
 * @param {string} base
 * @param {string} path
 * @param {string} tier
 */
export function verifyUrl(base, path, tier) {
	const address = new URL(`${base.replace(/\/$/, '')}${path.startsWith('/') ? '' : '/'}${path}`);
	const switched = new URL(
		switchedPath(`${address.pathname}${address.search}`, {
			gpu: tier,
			bench: '',
			'shader-tools': '',
		}),
		base,
	);
	return switched.href;
}

/**
 * What one page on one GPU path gave: the words that it lacked, or why the check skipped it or
 * could not read its words.
 *
 * @typedef {{ status: 'ok' }
 *   | { status: 'missing', missing: { pipeline: string, word: number }[] }
 *   | { status: 'skipped' | 'failed', reason: string }} PageOutcome
 */

/**
 * What the check runs on: the address of the server of the build, a new browser tab for each page
 * and path, and the end of both.
 *
 * @typedef {object} VerifyHost
 * @property {string} base
 * @property {() => Promise<Page>} newPage
 * @property {() => Promise<void>} close
 */

/**
 * The first line of an error, or of a text.
 *
 * @param {unknown} error
 */
const firstLine = (error) =>
	(error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '';

/**
 * Runs in the page: whether the `bench` switch has published the engine, which it does once the
 * engine has started.
 *
 * @param {string} name
 */
function engineStarted(name) {
	return name in globalThis;
}

/**
 * Runs in the page: waits for the engine's first frame, and gives an empty text once it drew, or
 * the error that stopped the engine before it.
 *
 * @param {string} name
 * @returns {Promise<string>}
 */
function firstFrameOf(name) {
	const engine = /** @type {{ firstFrame: Promise<void> }} */ (
		/** @type {Record<string, unknown>} */ (globalThis)[name]
	);
	return engine.firstFrame.then(
		() => '',
		(error) => (error instanceof Error ? error.message : String(error)),
	);
}

/**
 * Runs in the page: whether the browser offers the GPU path that `tier` names: a WebGPU adapter,
 * or a WebGL2 context, which it then gives up. A page can catch the engine's failed start and show
 * it, so the check tests the path itself rather than wait for the engine's error. A compatibility
 * adapter answers only a request that names its level, so the compatibility path asks for that
 * level.
 *
 * @param {string} tier
 * @returns {Promise<boolean>}
 */
async function offersPath(tier) {
	const page = /** @type {{
	 *   navigator: { gpu?: { requestAdapter(options?: { featureLevel?: string }): Promise<unknown> } },
	 *   document: { createElement(tag: string): { getContext(kind: string): {
	 *     getExtension(name: string): { loseContext(): void } | null,
	 *   } | null } },
	 * }} */ (/** @type {unknown} */ (globalThis));
	if (tier === 'webgl2') {
		const context = page.document.createElement('canvas').getContext('webgl2');
		context?.getExtension('WEBGL_lose_context')?.loseContext();
		return context !== null;
	}
	const gpu = page.navigator.gpu;
	if (gpu === undefined) return false;
	const adapter = await gpu.requestAdapter(
		tier === 'compat' ? { featureLevel: 'compatibility' } : undefined,
	);
	return adapter !== null;
}

/**
 * Runs in the page: the words that the engine reported missing.
 *
 * @returns {number[]}
 */
function publishedWords() {
	return /** @type {{ __null3dMissingWords?: number[] }} */ (globalThis).__null3dMissingWords ?? [];
}

/**
 * What the check makes of a page's start so far. The engine has started once the `bench` switch
 * publishes it. An error that carries E1301 means that this device cannot start the engine on the
 * path, so the page and path are skipped. An uncaught error with another of the engine's codes
 * stopped the start, and fails them at once. A crashed tab or a start past its time fails them
 * too, and quotes the page's errors. Any other error waits, since a script that is not the engine
 * can throw while the engine still starts. Gives undefined while the start goes on.
 *
 * @param {{
 *   engine: boolean,
 *   thrown: readonly string[],
 *   logged: readonly string[],
 *   crashed: boolean,
 *   overdue: boolean,
 *   seconds: number,
 * }} page Whether the engine is published, the page's uncaught errors and console errors so far,
 *   whether its tab crashed, and whether the start's time of `seconds` has run out.
 * @returns {'started' | PageOutcome | undefined}
 */
export function startState({ engine, thrown, logged, crashed, overdue, seconds }) {
	if (engine) return 'started';
	const errors = [...thrown, ...logged];
	const noPath = errors.find((text) => NO_PATH.test(text));
	if (noPath !== undefined) return { status: 'skipped', reason: firstLine(noPath) };
	const stopped = thrown.find((text) => ENGINE_CODE.test(text));
	if (stopped !== undefined)
		return { status: 'failed', reason: `the engine did not start: ${firstLine(stopped)}` };
	const quoted =
		errors.length > 0
			? ` The page's errors: ${errors.slice(0, QUOTED_ERRORS).map(firstLine).join(' | ')}`
			: '';
	if (crashed)
		return {
			status: 'failed',
			reason: `the browser tab crashed before the engine started.${quoted}`,
		};
	if (overdue)
		return {
			status: 'failed',
			reason: `the page did not publish the started engine within ${seconds} s. A page that catches a failed start, as a loading screen does, keeps its error from the check. A page whose engine starts on a click needs --click. The build must read the ?bench switch: a --base build reads it only with the Vite plugin's urlSwitches option, and urlSwitches: false turns it off in every build.${quoted}`,
		};
	return undefined;
}

/**
 * Loads one page on one GPU path, asks the browser whether it offers the path, presses the
 * `--click` element, waits until the engine starts and draws its first frame, drives the page's
 * states, and gives the words that the engine reported missing with those that a page error names.
 * A browser without the path, or a start that the engine reports as E1301, skips the page. Any
 * other failure gives a failure, or throws.
 *
 * @param {Page} page
 * @param {string} url
 * @param {{
 *   path: string,
 *   tier: string,
 *   settleMs: number,
 *   maxMs: number,
 *   timeoutMs: number,
 *   click?: string,
 *   scroll: boolean,
 *   scrollDwell: number,
 *   steps?: (context: { page: Page, log: (line: string) => void, path: string }) => Promise<void> | void,
 *   log: (line: string) => void,
 * }} options
 * @returns {Promise<PageOutcome>}
 */
async function checkPage(page, url, options) {
	const { path, tier, settleMs, maxMs, timeoutMs, click, scroll, scrollDwell, steps, log } =
		options;
	const deadline = performance.now() + timeoutMs;
	const seconds = timeoutMs / 1000;
	/** @type {string[]} */
	const thrown = [];
	/** @type {string[]} */
	const logged = [];
	let crashed = false;
	page.on('pageerror', (error) => thrown.push(error.message));
	page.on('console', (message) => {
		// The browser asks for a site icon by itself, and a page need not have one.
		if (message.type() === 'error' && !message.location().url.endsWith('/favicon.ico'))
			logged.push(message.text());
	});
	page.on('crash', () => {
		crashed = true;
	});
	const response = await page.goto(url, { waitUntil: 'load', timeout: timeoutMs });
	// A server answers a page that it lacks with an error page, which starts no engine.
	const answer = response?.status() ?? 200;
	if (answer >= 400)
		return { status: 'failed', reason: `the server answered ${answer} for the page` };
	// The browser's answer comes before the click, so a page that catches its failed start is
	// skipped at once on a device without the path.
	const needed = tier === 'webgl2' ? 'WebGL2 context' : 'WebGPU adapter';
	const offered = await within(
		page
			.evaluate(offersPath, tier)
			.catch((error) => failure(`the browser's test for a ${needed} failed: ${firstLine(error)}`)),
		Math.max(0, deadline - performance.now()),
		`the browser did not say within ${seconds} s whether it offers a ${needed}`,
	);
	if (typeof offered !== 'boolean') return { status: 'failed', reason: offered.error };
	if (!offered) return { status: 'skipped', reason: `this browser offers no ${needed}` };
	// A page whose engine starts on a click starts nothing until the press.
	if (click !== undefined) {
		try {
			await page.locator(click).first().click({ timeout: CLICK_MS });
		} catch (error) {
			return { status: 'failed', reason: `--click could not press ${click}: ${firstLine(error)}` };
		}
	}
	// The engine publishes its word list as its start begins, and itself once the start is done. A
	// start that fails, such as on a device without the forced GPU path, never publishes itself.
	for (;;) {
		const engine = await page.evaluate(engineStarted, ENGINE_GLOBAL).catch(() => false);
		const overdue = performance.now() > deadline;
		const state = startState({ engine, thrown, logged, crashed, overdue, seconds });
		if (state === 'started') break;
		if (state !== undefined) return state;
		await sleep(POLL_MS);
	}
	// The first frame builds the scene's first pipelines.
	const frame = await within(
		page.evaluate(firstFrameOf, ENGINE_GLOBAL),
		Math.max(0, deadline - performance.now()),
		`the engine did not draw its first frame within ${seconds} s`,
	);
	if (typeof frame !== 'string') return { status: 'failed', reason: frame.error };
	if (frame !== '')
		return {
			status: 'failed',
			reason: `the engine stopped before its first frame: ${firstLine(frame)}`,
		};
	if (steps !== undefined) {
		try {
			await steps({ page, log, path });
		} catch (error) {
			return { status: 'failed', reason: `the --steps module failed: ${firstLine(error)}` };
		}
	} else {
		await sweepHud(page);
		if (scroll) await scrollToEnd(page, requestWatch(page), scrollDwell);
	}
	// Every residency group that the page named must be resident before the check reads its words,
	// so a word that only a group after the first frame needs reaches the check. A page that writes
	// no live state settles as it always has.
	try {
		const loads = await waitForLoads(page, { maxMs, settleMs });
		if (!loads.available) await sleep(Math.min(settleMs, maxMs));
	} catch (error) {
		return { status: 'failed', reason: firstLine(error) };
	}
	const missing = missingWordsOf(await page.evaluate(publishedWords), [...thrown, ...logged]);
	return missing.length > 0 ? { status: 'missing', missing } : { status: 'ok' };
}

/**
 * The words that a page lacked: those that it published, and those that a page error named. A word
 * from an error is negative, because the error carries the text and not the number.
 *
 * @param {readonly number[]} reported
 * @param {readonly string[]} problems
 * @returns {{ pipeline: string, word: number }[]}
 */
export function missingWordsOf(reported, problems) {
	const named = problems.filter((text) => /permutation word/.test(text));
	return [
		...reported.map((word) => ({ pipeline: 'a pipeline or pass', word })),
		...named.map((text) => ({ pipeline: text.split('.')[0] ?? text, word: -1 })),
	];
}

/**
 * The lines that the check prints for one page on one path.
 *
 * @param {string} path
 * @param {string} tier
 * @param {PageOutcome} outcome
 * @returns {string[]}
 */
function outcomeLines(path, tier, outcome) {
	const where = `${path} on ${tier}`;
	if (outcome.status === 'ok') return [`OK      ${where}`];
	if (outcome.status === 'missing')
		return outcome.missing.map(
			({ pipeline, word }) =>
				`MISSING ${where}: ${
					word < 0
						? pipeline
						: `the permutation word 0x${(word >>> 0).toString(16).padStart(8, '0')}`
				}`,
		);
	return [`${outcome.status === 'skipped' ? 'SKIPPED' : 'FAILED '} ${where}: ${outcome.reason}`];
}

/**
 * The check's exit code and its last lines, from the outcome of every page and path. A missing
 * word fails the check, and so does a page that failed before its words could be read. A skipped
 * page and path judged nothing, so a run that skipped every one fails too.
 *
 * @param {readonly PageOutcome[]} outcomes
 * @returns {{ code: number, lines: string[] }}
 */
export function verifyVerdict(outcomes) {
	const count = (/** @type {PageOutcome['status']} */ status) =>
		outcomes.filter((outcome) => outcome.status === status).length;
	const missing = count('missing');
	const failed = count('failed');
	/** @type {string[]} */
	const lines = [];
	if (missing > 0)
		lines.push(
			`${counted(missing, 'page and path check')} lacked a word. Record the pages again with bunx @null3d/cli shaders record, or add the word with --extra, then build again.`,
		);
	if (failed > 0)
		lines.push(
			`${counted(failed, 'page and path check')} failed before the check could read their words. Each FAILED line says why.`,
		);
	if (lines.length > 0) return { code: 1, lines };
	if (count('skipped') === outcomes.length)
		return {
			code: 1,
			lines: [
				'This device started the engine on no page and path, so the check judged nothing. Run it on a device that has the GPU paths that --gpu names.',
			],
		};
	return {
		code: 0,
		lines: [
			count('skipped') > 0
				? 'Every page drew with the words of the shader list on the GPU paths that this device starts. Each SKIPPED line names a path that it cannot start.'
				: 'Every page drew with the words of the shader list.',
		],
	};
}

/**
 * Starts the server of a production build of the project when `base` is undefined, and the browser
 * that opens the pages.
 *
 * @param {string | undefined} base
 * @returns {Promise<VerifyHost>}
 */
async function openBrowser(base) {
	const server = base === undefined ? await startBuildServer() : undefined;
	try {
		const browser = await launchBrowser(defaultEnvironment());
		return {
			base: base ?? /** @type {{ url: string }} */ (server).url,
			newPage: () => browser.newPage({ ignoreHTTPSErrors: true }),
			async close() {
				try {
					await browser.close();
				} finally {
					await server?.close();
				}
			},
		};
	} catch (error) {
		await server?.close();
		throw error;
	}
}

/**
 * Builds and serves the project when `base` is undefined, drives every page on every path, prints
 * each result and the verdict, and returns the exit code. `open` and `log` stand in for the browser
 * and the terminal in tests.
 *
 * @param {ReturnType<typeof parseVerifyArgs>} options
 * @param {{
 *   open?: (base: string | undefined) => Promise<VerifyHost>,
 *   log?: (line: string) => void,
 * }} [io]
 * @returns {Promise<number>}
 */
export async function runVerify(options, { open = openBrowser, log = console.log } = {}) {
	const steps = options.steps === undefined ? undefined : await loadSteps(options.steps);
	const host = await open(options.base);
	/** @type {PageOutcome[]} */
	const outcomes = [];
	try {
		for (const path of options.live) {
			for (const tier of options.tiers) {
				log(`Checking ${path} on ${tier} at ${host.base}`);
				const page = await host.newPage();
				/** @type {PageOutcome} */
				let outcome;
				try {
					const url = verifyUrl(host.base, path, tier);
					outcome = await checkPage(page, url, { ...options, path, tier, steps, log });
				} catch (error) {
					outcome = { status: 'failed', reason: firstLine(error) };
				} finally {
					await page.close();
				}
				outcomes.push(outcome);
				for (const line of outcomeLines(path, tier, outcome)) log(line);
			}
		}
	} finally {
		await host.close();
	}
	const { code, lines } = verifyVerdict(outcomes);
	for (const line of lines) log(line);
	return code;
}

/**
 * Runs the verify subcommand with its arguments, and returns the exit code.
 *
 * @param {readonly string[]} args The arguments after `verify`.
 * @returns {Promise<number>}
 */
export async function run(args) {
	const options = parseVerifyArgs(args);
	if (options.help) {
		console.log(HELP);
		return 0;
	}
	return runVerify(options);
}
