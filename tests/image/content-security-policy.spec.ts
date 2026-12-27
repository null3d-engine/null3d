import { type Browser, expect, type Page, test, type Worker } from '@playwright/test';
import { ALONE } from '../lib/alone.ts';
import {
	POLICY_WITHOUT_WASM,
	STRICT_POLICY,
	STRICT_POLICY_WITH_DATA,
} from '../lib/content-security-policy.ts';
import { ENGINE_MODES, type EngineResult, engineProblems } from '../lib/engine-checks.ts';
import { pageResult } from '../lib/page-result.ts';
import { endRoutes, routeUntilEnded } from '../lib/routes.ts';

// The engine starts under the strict Content-Security-Policy that a WebAssembly app usually sends:
// every file from the page's own origin, WebAssembly allowed, and no other code. The production
// build runs these tests, because a bundler decides which addresses the engine fetches: an
// address that Vite inlines as data: is blocked by such a policy, which the dev server never shows.

// Each test opens pages of its own, and the worker-close checks start 20 browser contexts each, so
// the tests run in parallel rather than hold one worker for the whole file.
test.describe.configure({ mode: 'parallel' });

/**
 * Serves every response to the page with `policy`, as a host that sets the header on every file
 * does: a worker takes the policy of its own script's response, not the page's.
 */
async function withPolicy(page: Page, policy: string): Promise<string[]> {
	const violations: string[] = [];
	page.on('console', (message) => {
		if (/Content.Security.Policy/i.test(message.text())) violations.push(message.text());
	});
	await routeUntilEnded(page, '**/*', async (route) => {
		const response = await route.fetch();
		await route.fulfill({
			response,
			headers: { ...response.headers(), 'content-security-policy': policy },
		});
	});
	return violations;
}

// The engine's files may still be on their way when a test ends, and their routes then fail.
test.afterEach(({ page }) => endRoutes(page));

for (const mode of ENGINE_MODES)
	test(
		`the engine starts under a strict Content-Security-Policy, ${mode.name}`,
		ALONE,
		async ({ page }) => {
			const violations = await withPolicy(page, STRICT_POLICY);
			await page.goto(`engine.html?gpu=webgl2&seconds=1&${mode.query}`);
			const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
			expect(result.error).toBeUndefined();
			expect(engineProblems(result, mode, 'webgl2')).toEqual([]);
			expect(violations).toEqual([]);
		},
	);

for (const mode of ENGINE_MODES.filter(({ name }) =>
	['pipelined', 'single-threaded'].includes(name),
))
	test(`a policy without 'wasm-unsafe-eval' stops the start with E1418, ${mode.name}`, async ({
		page,
	}) => {
		await withPolicy(page, POLICY_WITHOUT_WASM);
		await page.goto(`engine.html?gpu=webgl2&seconds=1&${mode.query}`);
		const result = await pageResult<{ error?: string }>(page, 30_000);
		expect(result.error ?? '').toMatch(
			new RegExp(
				`^E1418: the page's Content-Security-Policy does not let the ${mode.build} engine core compile: `,
			),
		);
	});

// The KTX2 transcoder and the meshopt decoder run in the engine's workers, which take the page's
// policy too: their code makes no code from strings, so the policy needs no 'unsafe-eval'.
for (const mode of ENGINE_MODES.filter(({ name }) =>
	['pipelined', 'single-threaded'].includes(name),
))
	test(`the KTX2 transcoder and the meshopt decoder run under a strict Content-Security-Policy, ${mode.name}`, async ({
		page,
	}) => {
		const violations = await withPolicy(page, STRICT_POLICY_WITH_DATA);
		await page.goto(`ktx2-files.html?gpu=webgl2&decoders&${mode.query}`);
		const result = await pageResult<{ error?: string; recorded: { formats: string[] } }>(
			page,
			60_000,
		);
		expect(result.error).toBeUndefined();
		expect(result.recorded.formats).toHaveLength(8);
		expect(violations).toEqual([]);
	});

/** A worker's URL, which names its script in a production build's hashed file. */
function workerName(worker: Worker): string {
	return worker.url().split('/').pop()?.split('?')[0] ?? worker.url();
}

/** The production build project's base URL, which its worker-close checks load pages from. */
function baseURLOf(): string {
	const baseURL = test.info().project.use.baseURL;
	if (!baseURL) throw new Error('the production build project has no base URL');
	return baseURL;
}

/** How many fresh browser contexts a worker-close check starts. */
const WORKER_RUNS = 20;

/**
 * Starts `path` in fresh browser contexts, as each test starts its own, and gives back the workers
 * that no close event reached once the page published its result, which it does after `destroy()`
 * resolved, and the runs that did not start the worker that `expects` names. `keeps` names a worker
 * that the engine keeps for the next engine.
 *
 * A worker that stays alight holds its thread and its memory for the rest of the page's life, and a
 * command that reaches its session can wait with no time limit. Each run starts its own context
 * because the fault comes and goes on a new context and a reused page rarely shows it: on the main
 * before the glTF fix, 17 of 41 runs left the sketch worker attached.
 */
async function leakedAfterStop(
	browser: Browser,
	baseURL: string,
	path: string,
	keeps: (name: string) => boolean,
	expects?: { name: string; match: (name: string) => boolean },
	/** Serves no job worker's script, so the sketch thread falls back to the task worker. */
	blockJobWorkers = false,
	/** Ignores the engine's report of a failed job worker, which the blocked scripts make. */
	allowEngineErrors = false,
	/** Checks what a run's page reports, such as the thread mode that the engine ran. */
	check?: (result: PageMode) => void,
): Promise<{ leaked: string[]; missing: string[] }> {
	/** The workers that were still open when `destroy()` had resolved, by run. */
	const leaked: string[] = [];
	/** The runs in which the worker that `expects` names did not start. */
	const missing: string[] = [];
	for (let run = 0; run < WORKER_RUNS; run++) {
		const context = await browser.newContext({ baseURL });
		const page = await context.newPage();
		const violations = await withPolicy(page, STRICT_POLICY_WITH_DATA);
		// Registered after the policy's route, so it answers a job worker's script first.
		if (blockJobWorkers) await page.route(/job-worker[^/]*\.js$/, (route) => route.abort());
		const workers: { name: string; closed?: number }[] = [];
		page.on('worker', (worker) => {
			const entry: { name: string; closed?: number } = { name: workerName(worker) };
			workers.push(entry);
			worker.on('close', () => {
				entry.closed = Date.now();
			});
		});
		await page.goto(path);
		const result = await pageResult<PageMode & { error?: string }>(page, 60_000);
		expect(result.error).toBeUndefined();
		const reported = allowEngineErrors
			? violations.filter((message) => !message.startsWith('EngineError: E1405: the job '))
			: violations;
		expect(reported).toEqual([]);
		check?.(result);
		const open = () => workers.filter((w) => w.closed === undefined && !keeps(w.name));
		const until = Date.now() + 5_000;
		while (open().length > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
		if (expects && !workers.some((worker) => expects.match(worker.name)))
			missing.push(`run ${run}: no ${expects.name} worker`);
		if (open().length > 0)
			leaked.push(
				`run ${run}: ${open()
					.map((w) => w.name)
					.join(', ')}`,
			);
		// The route's answers may still be in flight as the context closes.
		endRoutes(context);
		await context.close();
	}
	return { leaked, missing };
}

/** What a page reports about the engine's thread mode. */
interface PageMode {
	mode?: { latency?: string; sketchThread?: string };
}

/** The worker that holds the canvas stays for the next engine, which draws on it. */
const keepsCanvas = (name: string) => /render-worker/.test(name);

const sketchWorker = { name: 'sketch', match: (name: string) => /sketch-worker/.test(name) };
const panoramaWorker = { name: 'panorama', match: (name: string) => /panorama-worker/.test(name) };
const taskWorker = { name: 'task', match: (name: string) => /task-worker/.test(name) };

test('a stopped engine ends every worker except the one that keeps its canvas, pipelined', async ({
	browser,
}) => {
	test.setTimeout(10 * 60_000);
	const { leaked, missing } = await leakedAfterStop(
		browser,
		baseURLOf(),
		'ktx2-files.html?gpu=webgl2&decoders',
		keepsCanvas,
		sketchWorker,
	);
	expect(missing).toEqual([]);
	expect(leaked).toEqual([]);
});

/**
 * The sketch thread reads an HDR file through a panorama worker. A worker that the thread starts
 * is its child, so a stop that ends both can leave the thread attached in Chrome, as the glTF
 * worker once did. The page owns the worker now, and stops it with the engine.
 */
test('a stopped engine ends the panorama worker that read its HDR file, pipelined', async ({
	browser,
}) => {
	test.setTimeout(10 * 60_000);
	const { leaked, missing } = await leakedAfterStop(
		browser,
		baseURLOf(),
		'ktx2-files.html?gpu=webgl2&decoders&environment',
		keepsCanvas,
		panoramaWorker,
	);
	expect(missing).toEqual([]);
	expect(leaked).toEqual([]);
});

/**
 * In low-latency mode the sketch worker keeps the canvas, so it outlives the engine that read the
 * HDR file. The page still ends the panorama worker, and the sketch worker stays for the next one.
 */
test('a stopped engine ends the panorama worker but keeps its canvas, low latency', async ({
	browser,
}) => {
	test.setTimeout(10 * 60_000);
	const { leaked, missing } = await leakedAfterStop(
		browser,
		baseURLOf(),
		'ktx2-files.html?gpu=webgl2&decoders&environment&latency=low',
		(name) => /sketch-worker/.test(name),
		panoramaWorker,
		false,
		false,
		(result) => {
			expect(result.mode?.latency).toBe('low');
			expect(result.mode?.sketchThread).toBe('worker');
		},
	);
	expect(missing).toEqual([]);
	expect(leaked).toEqual([]);
});

/**
 * The single-threaded build runs the sketch on the page, which starts the task worker for the
 * decoders. No worker keeps a canvas here, so a stopped engine ends every worker that it started.
 */
test('a stopped engine ends every worker, single-threaded', async ({ browser }) => {
	test.setTimeout(10 * 60_000);
	const { leaked, missing } = await leakedAfterStop(
		browser,
		baseURLOf(),
		'ktx2-files.html?gpu=webgl2&decoders&threads=off',
		() => false,
		taskWorker,
	);
	expect(missing).toEqual([]);
	expect(leaked).toEqual([]);
});

/**
 * A pipelined page starts a task worker on the sketch thread only where no job worker takes the
 * thread's tasks. Serving no job worker's script reaches that path, as a browser that refuses the
 * workers does. The page owns and ends the task worker; the engine reports the failed job workers.
 */
test('a stopped engine ends the task worker that ran its tasks, pipelined', async ({ browser }) => {
	test.setTimeout(10 * 60_000);
	const { leaked, missing } = await leakedAfterStop(
		browser,
		baseURLOf(),
		'ktx2-files.html?gpu=webgl2&decoders',
		keepsCanvas,
		taskWorker,
		true,
		true,
	);
	expect(missing).toEqual([]);
	expect(leaked).toEqual([]);
});
