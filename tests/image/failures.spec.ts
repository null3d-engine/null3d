// Failures after the start reach the page's failure handler instead of freezing the engine, and a
// thread that runs the sketch on the page never hangs the page. Engines follow one another on one
// canvas, as React's StrictMode starts them, and code that outlives an engine never reaches the next.
import { expect, type Page, test } from '@playwright/test';
import {
	DRAWING_STOP_LIMIT_MS,
	STOP_TIMEOUT_MS,
} from '../../packages/engine/src/page/stop-jobs.ts';
import {
	ENGINE_MODES,
	type SameCanvasResult,
	sameCanvasProblems,
	THREADED_MODES,
} from '../lib/engine-checks.ts';
import { failMaterialBuilds } from '../lib/material-builds.ts';
import { pageResult } from '../lib/page-result.ts';

// Each test opens its own page, so the file runs in parallel and its tests can spread over shards.
test.describe.configure({ mode: 'parallel' });

interface FailureResult {
	codes: string[];
	messages: string[];
	ticks: number;
	/** How often `onStop`'s handler ran before the page destroyed the engine, and whether a late one ran. */
	stops?: number;
	lateStop?: boolean;
	/** The failure and stop handlers in the order they ran. */
	order?: string[];
	error?: string;
}

/** The page's console errors that `fragment` is part of. */
function consoleErrors(page: Page, fragment: string): string[] {
	const errors: string[] = [];
	page.on('console', (message) => {
		if (message.type() === 'error' && message.text().includes(fragment))
			errors.push(message.text());
	});
	return errors;
}

/**
 * Rewrites the job worker's script so that job worker 0 fails inside the job system: its clock,
 * which the core reads around each chunk of a parallel loop, throws once after some reads. The
 * worker then dies holding a chunk, as a trap in the core leaves it.
 */
async function failingJobWorker(page: Page): Promise<void> {
	await page.context().route(/\/job-worker[^/]*\.(js|ts)(\?|$)/, async (route) => {
		const response = await route.fetch();
		const fault = `if (self.name === 'null3d-job-0') {
			const now = performance.now.bind(performance);
			let reads = 0;
			performance.now = () => {
				if (++reads === 40) throw new Error('job worker 0 failed on purpose');
				return now();
			};
		}\n`;
		await route.fulfill({ response, body: fault + (await response.text()) });
	});
}

for (const mode of ENGINE_MODES) {
	test(`a frame step that throws reaches onFailure as E1404, ${mode.name}`, async ({ page }) => {
		const thrown = consoleErrors(page, 'a stop handler failed on purpose');
		await page.goto(`failures.html?case=fault&${mode.query}`);
		const result = await pageResult<FailureResult>(page, 30_000);
		expect(result.error).toBeUndefined();
		expect(result.codes[0]).toBe('E1404');
		expect(result.messages[0]).toContain('the frame step failed on purpose');
		expect(result.ticks).toBeGreaterThan(0);
		// E1404 ends the frames, so onStop's handler heard it once, and not again at destroy().
		expect(result.stops).toBe(1);
		expect(result.lateStop).toBe(true);
		// The failure handler hears why before the stop handlers hear that the frames ended, and the
		// stop handler that throws, which runs first, stops neither the other nor the destroy.
		expect(result.order?.slice(0, 3)).toEqual(['failure', 'throwing stop', 'stop']);
		expect(thrown).toHaveLength(1);
	});
}

for (const mode of ENGINE_MODES) {
	test(`onStop's handlers run as destroy() begins, after the stop, past one that throws, ${mode.name}`, async ({
		page,
	}) => {
		const thrown = consoleErrors(page, 'stop handler failed on purpose');
		await page.goto(`failures.html?case=stop-order&${mode.query}`);
		const result = await pageResult<{ order: string[]; captureCode: string; error?: string }>(
			page,
			30_000,
		);
		expect(result.error).toBeUndefined();
		expect(result.order).toEqual([
			'destroy called',
			'throwing stop',
			'stop',
			'destroy returned',
			'destroyed',
			'late handler added',
		]);
		// The engine had stopped when its handlers ran, so a capture they asked for failed.
		expect(result.captureCode).toBe('E1414');
		expect(thrown.map((text) => text.includes('a late'))).toEqual([false, true]);
	});
}

/** The console's notes of a second import, from the page and its workers, as they come. */
function secondImports(page: Page): string[] {
	const notes: string[] = [];
	page.on('console', (message) => {
		if (message.text().includes('so the engine imports it once more')) notes.push(message.text());
	});
	return notes;
}

// An engine can fail before a page attaches its handler, as a page that does its own work first
// does. The first handler that attaches must still hear the failure.
for (const mode of ENGINE_MODES) {
	test(`a failure reported before the page listens reaches onFailure, ${mode.name}`, async ({
		page,
	}) => {
		await page.goto(`failures.html?case=late-handler&${mode.query}`);
		const result = await pageResult<FailureResult>(page, 30_000);
		expect(result.error).toBeUndefined();
		expect(result.codes[0]).toBe('E1404');
		expect(result.messages[0]).toContain('the frame step failed on purpose');
		expect(result.ticks).toBeGreaterThan(0);
	});
}

for (const mode of ENGINE_MODES) {
	test(`a custom material whose builds do not download reaches onFailure as E1424, ${mode.name}`, async ({
		page,
	}) => {
		await failMaterialBuilds(page);
		const notes = secondImports(page);
		await page.goto(`failures.html?case=material-fault&${mode.query}`);
		const result = await pageResult<FailureResult>(page, 30_000);
		expect(result.error).toBeUndefined();
		expect(result.codes[0]).toBe('E1424');
		expect(result.messages[0]).toContain('the builds of a custom shader did not load: ');
		expect(result.ticks).toBeGreaterThan(0);
		// E1424 ends the frames, so the stop handler heard it before the page destroyed the engine.
		expect(result.stops).toBe(1);
		// The engine imported the set once more before it reported the failure.
		expect(notes.join('\n')).toContain('the builds of a custom shader did not load (');
	});
}

for (const mode of ENGINE_MODES) {
	test(`a device module of shaders whose download fails is imported once more, ${mode.name}`, async ({
		page,
	}) => {
		// The device module on the dev server and its file in a build both carry the path's name.
		// Chromium keeps a failed module download, so its second import fails too, and the start
		// fails; Firefox and Safari download the module again.
		await page
			.context()
			.route(/\/shaders-(wgsl|glsl)(-[0-9a-f]{8})?\.(js|ts)(\?|$)/, (route) => route.abort());
		const notes = secondImports(page);
		await page.goto(`failures.html?case=stop-order&${mode.query}`);
		const result = await pageResult<FailureResult>(page, 30_000);
		expect(result.error).toMatch(/dynamically imported module: .*\/shaders-(wgsl|glsl)/);
		expect(notes.join('\n')).toContain("the device's shaders did not load (");
	});
}

test('a custom material whose builds the server fails to give reaches onFailure as E1424', async ({
	page,
}) => {
	await failMaterialBuilds(page, (route) => route.fulfill({ status: 500 }));
	await page.goto('failures.html?case=material-fault');
	const result = await pageResult<FailureResult>(page, 30_000);
	expect(result.error).toBeUndefined();
	expect(result.codes[0]).toBe('E1424');
	expect(result.messages[0]).toContain('the builds of a custom shader did not load: ');
	expect(result.stops).toBe(1);
});

for (const mode of THREADED_MODES) {
	test(`a job worker that fails reaches onFailure, and the page never hangs, ${mode.name}`, async ({
		page,
	}) => {
		// The engine starts job workers only once its frames show enough parallel work, and a slow
		// GPU draws those frames slowly: the page waits for one before its own wait for the failure,
		// so a slow run reports late rather than not at all.
		test.setTimeout(150_000);
		await failingJobWorker(page);
		await page.goto(`failures.html?case=job-fault&jobs=2&${mode.query}`);
		const result = await pageResult<FailureResult>(page, 140_000);
		expect(result.error).toBeUndefined();
		// E1404 after the start; on a slow GPU the failure can come during the start's setup, which
		// then fails with E1405, as a setup that throws does.
		expect(result.codes.join(' ')).toMatch(/E1404|E1405/);
		// The job worker reports, or the sketch thread whose wait for its chunk ended does.
		expect(result.messages.join('\n')).toMatch(
			/the job 0 worker failed|the sketch .*(failed|did not start)/,
		);
		// The page's own timer ran through the failure.
		expect(result.ticks).toBeGreaterThan(0);
	});
}

// On WebGL2 an engine that stops loses the canvas's context, to free its GPU memory at once, and the
// next engine on the canvas gets that context back.
for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	for (const mode of ENGINE_MODES)
		for (const pattern of ['then', 'abort'])
			test(`engines follow one another on one canvas, ${pattern}, ${mode.name} on ${gpu}`, async ({
				page,
			}) => {
				await page.goto(
					`failures.html?case=same-canvas&pattern=${pattern}&gpu=${gpu}&${mode.query}`,
				);
				const result = await pageResult<SameCanvasResult & { error?: string }>(page, 60_000);
				expect(result.error).toBeUndefined();
				expect(sameCanvasProblems(result, mode)).toEqual([]);
			});

test('a second engine on the canvas of a running one fails with E1419', async ({ page }) => {
	await page.goto('failures.html?case=two-live');
	const result = await pageResult<{ code: string; frames: number; error?: string }>(page, 30_000);
	expect(result.error).toBeUndefined();
	expect(result.code).toBe('E1419');
	expect(result.frames).toBeGreaterThan(0);
});

/** How long the rewritten render worker keeps its thread busy before it answers the stop. */
const SLOW_STOP_MS = STOP_TIMEOUT_MS + 1_000;

/**
 * Rewrites what the render worker does as it answers the engine's stop. `slow` keeps its thread
 * busy for `SLOW_STOP_MS` first, as a WebGL2 context's release does while a slow GPU, such as CI's
 * SwiftShader, finishes the frames that it was given. `silent` never answers, as a worker whose GPU
 * hangs.
 */
async function rewriteRenderStop(page: Page, how: 'slow' | 'silent'): Promise<void> {
	const answer =
		how === 'slow'
			? `const until = performance.now() + ${SLOW_STOP_MS};
				while (performance.now() < until);`
			: 'return;';
	await page.context().route(/\/render-worker\.ts/, async (route) => {
		const response = await route.fetch();
		const body = await response.text();
		const rewrite = `{
			const original = self.postMessage.bind(self);
			self.postMessage = (message, transfer) => {
				if (message && message.type === 'stopped') {
					${answer}
				}
				return original(message, transfer);
			};
		}\n`;
		await route.fulfill({ response, body: rewrite + body });
	});
}

// A render worker that answers its stop after the other workers' limit still keeps the canvas for
// the next engine: the stop waits for it, and the next start on the canvas draws. A canvas whose
// worker missed its answer would fail that start with E1419.
for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`a render worker that is slow to stop keeps the canvas for the next engine on ${gpu}`, async ({
		page,
	}) => {
		await rewriteRenderStop(page, 'slow');
		await page.goto(`failures.html?case=slow-stop&gpu=${gpu}`);
		const result = await pageResult<{ stopMs: number; frames: number; error?: string }>(
			page,
			60_000,
		);
		expect(result.error).toBeUndefined();
		expect(result.stopMs, 'the destroy waited for the render worker').toBeGreaterThanOrEqual(
			SLOW_STOP_MS,
		);
		expect(result.frames).toBeGreaterThan(0);
	});

// A render worker that never answers its stop ends at the drawing worker's limit. destroy()
// resolves then, with a warning, and a start that waited for the stop fails with E1419, which names
// the limit, as does a start after it.
test('a render worker that never answers its stop ends at the limit, and the canvas fails with E1419', async ({
	page,
}) => {
	test.setTimeout(DRAWING_STOP_LIMIT_MS + 90_000);
	const warnings: string[] = [];
	page.on('console', (message) => {
		if (message.type() === 'warning' && message.text().includes('did not answer the stop'))
			warnings.push(message.text());
	});
	await rewriteRenderStop(page, 'silent');
	await page.goto('failures.html?case=silent-stop&gpu=webgl2');
	const result = await pageResult<{
		stopMs: number;
		waitedMs: number;
		waiting: string;
		later: string;
		error?: string;
	}>(page, DRAWING_STOP_LIMIT_MS + 60_000);
	expect(result.error).toBeUndefined();
	const limit = DRAWING_STOP_LIMIT_MS / 1000;
	const named = `E1419: createEngine() got a canvas that no engine can draw on again: its render worker did not answer the stop within ${limit} s.`;
	expect(result.stopMs, 'the destroy ended at the limit').toBeGreaterThanOrEqual(
		DRAWING_STOP_LIMIT_MS,
	);
	expect(result.stopMs, 'the destroy ended at the limit').toBeLessThan(
		DRAWING_STOP_LIMIT_MS + 15_000,
	);
	expect(
		result.waiting.startsWith(named),
		`the start that waited for the stop: ${result.waiting}`,
	).toBe(true);
	expect(result.waitedMs, 'the waiting start ended with the stop').toBeGreaterThanOrEqual(
		DRAWING_STOP_LIMIT_MS,
	);
	expect(result.later.startsWith(named), `a start after the stop: ${result.later}`).toBe(true);
	expect(warnings).toHaveLength(1);
});

// A start whose sketch's setup throws leaves its canvas to a retry in every mode: the worker that
// holds the canvas still runs and answers the stop, so the stop keeps it clean.
for (const query of ['latency=low', '', 'threads=off', 'sketch-thread=main'])
	test(`a retry after a start whose setup throws draws on the same canvas, ${query || 'pipelined'}`, async ({
		page,
	}) => {
		await page.goto(`failures.html?case=setup-retry&gpu=webgpu&${query}`);
		const result = await pageResult<{ firstError: string; frames: number; error?: string }>(
			page,
			90_000,
		);
		expect(result.error).toBeUndefined();
		expect(result.firstError.startsWith('E1204:'), result.firstError).toBe(true);
		expect(result.frames).toBeGreaterThan(0);
	});

for (const query of ['threads=off', 'sketch-thread=main'])
	test(`sketch code that outlives its engine fails with E1420, ${query}`, async ({ page }) => {
		await page.goto(`failures.html?case=after-destroy&${query}`);
		const result = await pageResult<{
			afterDestroy: string;
			whileAnotherRuns: string;
			destroyed: number;
			frames: number;
			error?: string;
		}>(page, 30_000);
		expect(result.error).toBeUndefined();
		expect(result.afterDestroy).toBe('E1420');
		expect(result.whileAnotherRuns).toBe('E1420');
		expect(result.destroyed).toBe(1);
		expect(result.frames).toBeGreaterThan(0);
	});

/**
 * How long after a failure the page's signals may end: a few frames on a loaded machine, and far
 * less than the calibration waits for a scene to settle.
 */
const SIGNAL_MS = 5000;

/** What the page heard of work that its sketch named with `ctx.engine.settleAfter`. */
interface NamedWorkResult {
	built: { code: string; message: string };
	settled: { code: string; message: string };
	/**
	 * How long after the failure the signals and the calibration ended, and whether it found a
	 * result.
	 */
	after: {
		built: number;
		settled: number;
		checked: number;
		measured: boolean;
		calibrates: boolean;
	};
	/** The messages that the `onSketchError` option and `engine.onSketchError` received. */
	option: string[];
	handler: string[];
	/** The rejections that the page or the sketch's thread left unhandled. */
	unhandled: string[];
	frames: number;
	/** The readiness marks of a whole scene that the canvas holds. */
	marks: string[];
	error?: string;
}

interface HeldWorkResult {
	listAsked: boolean;
	listBeforeFirstFrame: boolean;
	/** The hidden frame's control slot, where the page can read the control block. */
	hiddenFrame?: number;
	frames: number;
	error?: string;
}

for (const mode of ENGINE_MODES) {
	test(`named work that fails rejects sceneBuilt and settled, ${mode.name}`, async ({ page }) => {
		const errors = consoleErrors(page, 'missing.png');
		await page.context().route('**/missing.png', (route) => route.fulfill({ status: 404 }));
		await page.goto(`failures.html?case=named-work&${mode.query}`);
		const result = await pageResult<NamedWorkResult>(page, 45_000);
		expect(result.error).toBeUndefined();
		// The page hears the work's own failure once, in each handler.
		expect(result.option).toEqual([expect.stringContaining('missing.png')]);
		expect(result.handler).toEqual(result.option);
		expect(errors).toHaveLength(1);
		for (const signal of [result.built, result.settled]) {
			expect(signal.code).toBe('E1448');
			expect(signal.message).toContain('missing.png');
		}
		// The engine draws on, and no tool reads the scene as whole.
		expect(result.frames).toBeGreaterThan(0);
		expect(result.marks).toEqual([]);
		expect(result.unhandled).toEqual([]);
		// The calibration waited for the scene, which never settles now: its wait ends at the failure,
		// with no result, and no signal waits for it.
		expect(result.after.calibrates).toBe(true);
		expect(result.after.measured).toBe(false);
		expect(result.after.built).toBeLessThan(SIGNAL_MS);
		expect(result.after.settled).toBeLessThan(SIGNAL_MS);
		expect(result.after.checked).toBeLessThan(SIGNAL_MS);
	});

	test(`an onSketchError handler that throws fails neither the start nor the other handlers, ${mode.name}`, async ({
		page,
	}) => {
		const thrown = consoleErrors(page, 'the page handler failed on purpose');
		const pageErrors: string[] = [];
		page.on('pageerror', (error) => pageErrors.push(error.message));
		await page.context().route('**/missing.png', (route) => route.fulfill({ status: 404 }));
		await page.goto(`failures.html?case=named-work&work=setup&${mode.query}`);
		const result = await pageResult<NamedWorkResult>(page, 45_000);
		// The setup's failure reached the option's handler, whose throw the start went past.
		expect(result.error).toBeUndefined();
		for (const signal of [result.built, result.settled]) {
			expect(signal.code).toBe('E1448');
			expect(signal.message).toContain('the setup named work that failed');
		}
		// The later failure reached both handlers, past the one that throws, which the console shows.
		expect(result.option).toEqual([
			'the setup named work that failed',
			expect.stringContaining('missing.png'),
		]);
		expect(result.handler).toEqual([expect.stringContaining('missing.png')]);
		expect(thrown).toHaveLength(2);
		expect(pageErrors).toEqual([]);
		expect(result.unhandled).toEqual([]);
	});

	test(`marked work holds the first frame while the sketch downloads the build's materials list, ${mode.name}`, async ({
		page,
	}) => {
		const errors = consoleErrors(page, '');
		const asked: string[] = [];
		await page.context().route('**/held-start-materials.json', async (route) => {
			asked.push(new URL(route.request().url()).pathname);
			await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
			await page.evaluate(() => {
				(globalThis as { listAsked?: boolean }).listAsked = true;
			});
		});
		await page.goto(`failures.html?case=held-work&${mode.query}`);
		const result = await pageResult<HeldWorkResult>(page, 60_000);
		expect(result.error).toBeUndefined();
		// The page hands the list's address on to the sketch's thread, wherever it runs, and the
		// sketch downloads it once while the hold stands.
		expect(asked).toEqual(['/tests/pages/held-start-materials.json']);
		expect(result.listBeforeFirstFrame).toBe(true);
		// One frame drew hidden under the hold. The page reads the control block where the sketch
		// runs in a worker, from the message that starts it.
		if (mode.sketchThread === 'worker') expect(result.hiddenFrame).toBe(2);
		expect(result.frames).toBeGreaterThan(0);
		expect(errors).toEqual([]);
	});

	test(`destroy() with named work in flight reports nothing of it, ${mode.name}`, async ({
		page,
	}) => {
		const errors = consoleErrors(page, '');
		// The load still runs when the page destroys the engine. Its answer comes once the stop has
		// begun, with bytes that no decoder reads, so the load fails after the stop.
		await page.context().route('**/held.png', async (route) => {
			await page.waitForFunction(() => (globalThis as { destroying?: boolean }).destroying);
			// A sketch thread that the stop ended takes no answer.
			await route
				.fulfill({ status: 200, contentType: 'image/png', body: 'not a png' })
				.catch(() => {});
			await page.evaluate(() => (globalThis as { heldAnswered?: () => void }).heldAnswered?.());
		});
		await page.goto(`failures.html?case=named-work&work=stopped&${mode.query}`);
		const result = await pageResult<NamedWorkResult>(page, 45_000);
		expect(result.error).toBeUndefined();
		expect(result.built.code).toBe('E1420');
		expect(result.settled.code).toBe('E1420');
		expect(result.option).toEqual([]);
		expect(result.handler).toEqual([]);
		expect(result.unhandled).toEqual([]);
		expect(errors).toEqual([]);
	});
}
