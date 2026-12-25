// Reads the result that a test or benchmark page publishes on its window when it finishes. The
// command-line tool's page module reads other values that a page publishes, and the result of the
// engine's hold mode.
import { type ConsoleMessage, errors, type Page, type Request, test } from '@playwright/test';
import { windowValue } from '../../packages/cli/src/page.js';
import { neighbourNote } from './running-tests.ts';
import { type ItemResult, lastSteps } from './runs.ts';
import { stallMessage } from './stall-message.ts';
import { calibrationNote, noteCalibration } from './start-calibrations.ts';

/** The page's name for the run's readings: its sketch and tier where the address names them. */
function pageName(page: Page): string {
	try {
		const url = new URL(page.url());
		const sketch = url.searchParams.get('sketch') ?? url.pathname;
		const gpu = url.searchParams.get('gpu');
		return gpu === null ? sketch : `${sketch} on ${gpu}`;
	} catch {
		return page.url();
	}
}

/** Records a page's start reading for the run. */
function recordCalibration(page: Page, calibrationMs: unknown): void {
	noteCalibration(pageName(page), calibrationMs);
}

/**
 * Watches the start reading that the page sets as its start begins, from the first moment the page
 * answers. A page that later stalls in a long synchronous phase cannot answer a question, but the
 * reading it set before the stall still counts.
 */
function readingFromStart(page: Page): () => number | undefined {
	let ms: number | undefined;
	page
		.evaluate(() => (globalThis as { __null3dStartCalibration?: number }).__null3dStartCalibration)
		.then((value) => {
			if (typeof value === 'number' && Number.isFinite(value) && value > 0) ms = value;
		})
		.catch(() => {});
	return () => ms;
}

/**
 * Waits until the page publishes its result, and returns it. Throws when the time runs out, with
 * the page's last steps and the tests that other workers ran beside it added to the message: a page
 * that published nothing still says where its time went, and a bare timeout says nothing. Each page
 * also gives the run its start reading, which says whether this page stood out.
 */
export async function pageResult<T>(page: Page, timeoutMs: number): Promise<T> {
	// Start the reading now, so a page that stalls later has already answered.
	const startReading = readingFromStart(page);
	try {
		const result = await windowValue<T>(page, '__null3dResult', timeoutMs);
		const published = (result as { calibrationMs?: unknown } | null)?.calibrationMs;
		recordCalibration(page, published ?? startReading());
		return result;
	} catch (e) {
		if (e instanceof errors.TimeoutError) {
			// The page may have answered before its stall, so take the reading kept from its start.
			// A page that never answered still names the missing reading: zero, not undefined.
			const calibrationMs = startReading() ?? 0;
			recordCalibration(page, calibrationMs);
			// A page that closed keeps its own timeout: reading it would throw in its place.
			try {
				e.message +=
					lastSteps(await pageTrail(page)) + calibrationNote(calibrationMs) + neighbourNote();
			} catch {}
			// The caller's failure text names the reading's place among the run's pages.
			(e as { calibrationMs?: number }).calibrationMs = calibrationMs;
		}
		throw e;
	}
}

/**
 * Collects what goes wrong in a page from now on: a crash, uncaught errors, errors that the page or
 * its workers write to the console, and files that fail to load. A page that publishes no result in
 * time gives no cause of its own, so these explain it.
 */
export function watchPageProblems(page: Page): string[] {
	const problems: string[] = [];
	const onConsole = (message: ConsoleMessage) => {
		if (message.type() === 'error') problems.push(`console: ${message.text()}`);
	};
	page.on('crash', () => problems.push('the page crashed'));
	page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`));
	page.on('console', onConsole);
	page.on('worker', (worker) => worker.on('console', onConsole));
	page.on('requestfailed', (request) =>
		problems.push(
			`failed to load ${request.url()}: ${request.failure()?.errorText ?? 'no answer'}`,
		),
	);
	page.on('response', (response) => {
		if (response.status() >= 400) problems.push(`HTTP ${response.status()} for ${response.url()}`);
	});
	return problems;
}

/** The steps that the page has noted in its trail so far. */
const pageTrail = (page: Page): Promise<string[]> =>
	page.evaluate(() => (globalThis as { __null3dProgress?: string[] }).__null3dProgress ?? []);

/**
 * Waits until the page publishes its result, for as long as the page keeps noting steps in its
 * trail. Each wait lasts `stallMs`, and a wait in which the page noted no new step throws, with the
 * trail's last steps, the page's start reading and the tests that ran beside it. A page whose work
 * takes longer on a busy machine gets the time it needs. A stuck page fails at the end of the first
 * whole wait without a new step, so at most two waits after its last one. With `limitMs`, the
 * whole wait ends there too, so a page that notes steps without end fails within the test's own
 * time limit, with its trail, where that limit holds `limitMs`.
 */
export async function pageResultWhileProgressing<T>(
	page: Page,
	stallMs: number,
	limitMs = Number.POSITIVE_INFINITY,
): Promise<T> {
	const end = Date.now() + limitMs;
	let steps = -1;
	for (;;) {
		try {
			return await pageResult<T>(page, Math.min(stallMs, end - Date.now()));
		} catch (e) {
			if (!(e instanceof errors.TimeoutError)) throw e;
			const trail = await pageTrail(page);
			const calibrationMs = (e as { calibrationMs?: number }).calibrationMs;
			if (trail.length <= steps) throw new Error(stallMessage(trail, stallMs, calibrationMs));
			if (Date.now() >= end) throw new Error(stallMessage(trail, stallMs, calibrationMs, limitMs));
			steps = trail.length;
		}
	}
}

/** The most time that a page's scripts may take to arrive before the page fails, in milliseconds. */
const SCRIPT_WAIT_MS = 300_000;

/** The scripts that a page and its workers still wait for, and when the last one arrived. */
interface ScriptLoads {
	readonly open: Set<Request>;
	arrivedAt: number;
}

/** Follows the scripts that a page and its workers ask for from now on. */
function scriptLoads(page: Page): ScriptLoads {
	const loads: ScriptLoads = { open: new Set(), arrivedAt: Date.now() };
	page.on('request', (request) => {
		if (request.resourceType() === 'script') loads.open.add(request);
	});
	const end = (request: Request) => {
		if (loads.open.delete(request)) loads.arrivedAt = Date.now();
	};
	page.on('requestfinished', end);
	page.on('requestfailed', end);
	return loads;
}

/**
 * Opens a page and returns the result it publishes, as the runner page records it: a page that
 * publishes nothing in time gives a failure with the steps it got through, and never throws. The
 * dev server compiles a module's shaders when a page first asks for it, which can take longer than
 * the page's own work. So the time counts from the last script that arrived, and a page whose
 * scripts never arrive fails with their names.
 */
export async function loadResult(page: Page, path: string, timeoutMs: number): Promise<ItemResult> {
	const loads = scriptLoads(page);
	const openedAt = Date.now();
	const giveUpAt = openedAt + SCRIPT_WAIT_MS;
	await page.goto(path);
	let wait = timeoutMs;
	for (;;) {
		try {
			return await pageResult<ItemResult>(page, wait);
		} catch (e) {
			if (!(e instanceof errors.TimeoutError)) throw e;
			const now = Date.now();
			// A script that still loads may take the time that is left to the scripts. Once all are
			// here, the page has its whole limit from the last one that came within that time.
			wait =
				loads.open.size > 0
					? Math.min(timeoutMs, giveUpAt - now)
					: Math.min(loads.arrivedAt, giveUpAt) + timeoutMs - now;
			if (wait > 0) {
				// A test that runs without a limit has none to extend.
				const { timeout } = test.info();
				if (timeout > 0) test.info().setTimeout(timeout + wait);
				continue;
			}
			const waitsFor = [...loads.open].map((request) => new URL(request.url()).pathname);
			return {
				ok: false,
				error:
					waitsFor.length > 0
						? `the server did not send ${waitsFor.join(', ')} within ${Math.round((now - openedAt) / 1000)} s`
						: `no result within ${timeoutMs / 1000} s`,
				trail: await pageTrail(page),
				// Zero, not undefined: the page ran the instrument, and the reading is missing.
				calibrationMs: (e as { calibrationMs?: number }).calibrationMs ?? 0,
			};
		}
	}
}
