// The shot command, run as a developer runs it: in a project's folder, where it starts the
// project's own Vite dev server and a headless browser in the environment of this Playwright
// project. On each GPU tier, the shot command's image must match the image test manifest's
// references of the project's sketch. A page that fails must say why at once, and leave no image.
// The bench frames command must report figures of the project's production build on both GPU
// paths. The test checks the figures' presence, not their values, which depend on the machine and
// its load. The bench start command must read every readiness mark of a cold start under a phone
// profile and a desktop one, with the requests and the stored pipeline list, and fail a budget's
// limit with exit code 1.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { BenchReport } from '../../packages/cli/src/bench/frames.js';
import { START_MARKS } from '../../packages/cli/src/bench/marks.js';
import type { StartReport } from '../../packages/cli/src/bench/start.js';
import { TIERS } from '../../packages/cli/src/page.js';
import { readPng } from '../../packages/cli/src/png.js';
import type { ShotReport } from '../../packages/cli/src/shot.js';
import { runCli } from '../lib/cli.ts';
import {
	borrowedRun,
	clearCandidate,
	compareWithReference,
	environmentNamed,
	REPORTED_TIERS,
} from '../lib/images.ts';
import { REPO_ROOT } from '../lib/server.ts';
import { manifestRun } from './manifest.ts';

const PROJECT = join(REPO_ROOT, 'tests/fixtures/project');
/** A page that fails must say so long before the command's own 60 seconds run out. */
const FAST_FAILURE_MS = 30_000;
/**
 * The same limit for a bench run, whose command builds the project for production first. On CI that
 * build takes about a minute, so the limit must leave room for the build and stay under the build
 * plus the command's own 60 seconds for a page that does not start.
 */
const BENCH_FAILURE_MS = 120_000;

/**
 * Runs a command of the command-line tool in the project, with its output in the test's folder.
 * Returns the exit code, what it printed, and the JSON report it saved.
 */
async function run<T>(
	command: 'shot' | 'bench frames' | 'bench start',
	args: string[],
): Promise<{ code: number | null; output: string; report: T }> {
	const out = test.info().outputPath(command === 'shot' ? 'shot.png' : 'bench.json');
	const { code, output } = await runCli(PROJECT, [...command.split(' '), '--out', out, ...args]);
	const report = JSON.parse(readFileSync(out.replace(/\.png$/, '.json'), 'utf8'));
	return { code, output, report };
}

/** Runs the shot command in the project. */
const null3d = (args: string[]) => run<ShotReport>('shot', args);

for (const tier of TIERS)
	test(`null3d shot draws the project's page on ${tier}`, async () => {
		const { code, output, report } = await null3d([
			'--time',
			'1.5',
			'--size',
			'320x180',
			'--gpu',
			tier,
		]);
		expect(code, output).toBe(0);
		expect(output).toContain(
			`Drew / at 1.5 s, frame 91, on ${REPORTED_TIERS[tier]}: 320 x 180 pixels.`,
		);
		expect(output).toMatch(
			/It made \d+ draw calls?, uploaded [\d.]+ \w+ and built \d+ pipelines?\./,
		);
		const environment = environmentNamed(test.info().project.name);
		expect(report).toMatchObject({
			ok: true,
			page: `/?hold=1.5&gpu=${tier}`,
			environment,
			time: 1.5,
			frame: 91,
			tier: REPORTED_TIERS[tier],
			width: 320,
			height: 180,
			image: 'shot.png',
			stats: { frames: 1 },
			errors: [],
		});
		const place = { environment };
		const run = borrowedRun(manifestRun('project', tier, 'pipelined'), 'cli-shot');
		clearCandidate(run, place);
		const image = readPng(test.info().outputPath('shot.png'));
		expect(compareWithReference(run, place, image)).toEqual([]);
	});

test('null3d shot says at once why a sketch stopped the hold, and leaves no image', async () => {
	const out = test.info().outputPath('shot.png');
	mkdirSync(dirname(out), { recursive: true });
	writeFileSync(out, 'an image from an earlier run');
	const started = Date.now();
	const { code, output, report } = await null3d(['--page', '/throws.html', '--time', '1']);
	expect(Date.now() - started).toBeLessThan(FAST_FAILURE_MS);
	expect(code, output).toBe(1);
	expect(existsSync(out)).toBe(false);
	expect(output).toContain(
		'Drew no frame of /throws.html: E1408: hold mode stopped at 0.5 seconds, in frame 31: the throwing sketch threw on purpose',
	);
	expect(report).toMatchObject({ ok: false, page: '/throws.html?hold=1', code: 'E1408' });
	expect(report.errors).toContainEqual(
		expect.stringContaining('at Object.onUpdate (/throwing-sketch.ts:'),
	);
});

test('null3d shot stops at once when the page throws before it starts the engine', async () => {
	const started = Date.now();
	const { code, output, report } = await null3d(['--page', '/broken.html']);
	expect(Date.now() - started).toBeLessThan(FAST_FAILURE_MS);
	expect(code, output).toBe(1);
	expect(output).toContain(
		'Drew no frame of /broken.html: the page failed before it started the engine in hold mode',
	);
	expect(report).toMatchObject({
		ok: false,
		code: null,
		errors: ['page error: the broken page threw on purpose (at /broken.html:2:10)'],
	});
});

test('null3d shot refuses a page that the project does not have', async () => {
	const { code, output, report } = await null3d(['--page', '/missing.html']);
	expect(code, output).toBe(1);
	expect(report).toMatchObject({ ok: false, error: 'the project has no page /missing.html' });
});

/** A bench run short enough for a test: two runs on each path, for a spread. */
const SHORT_BENCH = ['--runs', '2', '--seconds', '1', '--warmup', '1', '--size', '320x180'];

test("null3d bench frames reports the figures of the project's production build on both GPU paths", async () => {
	test.setTimeout(180_000);
	const gpus = ['webgpu', 'webgl2'] as const;
	const { code, output, report } = await run<BenchReport>('bench frames', [
		...SHORT_BENCH,
		'--gpu',
		gpus.join(','),
	]);
	expect(code, output).toBe(0);
	expect(report).toMatchObject({
		ok: true,
		page: '/',
		environment: environmentNamed(test.info().project.name),
		warmupSeconds: 1,
		measureSeconds: 1,
		errors: [],
	});
	expect(report.paths.map(({ gpu, tier }) => [gpu, tier])).toEqual(
		gpus.map((gpu) => [gpu, REPORTED_TIERS[gpu]]),
	);
	for (const { tier, summary, runs } of report.paths) {
		expect(output).toContain(`/ on ${tier}: 2 runs of 1 s, each after 1 s of warm-up.`);
		expect(runs.map((one) => one.ok && one.tier)).toEqual([tier, tier]);
		expect(summary?.runs).toBe(2);
		const { cpuMs, threadsMs = {}, presentedFps = 0 } = summary ?? {};
		expect(cpuMs?.median).toBeGreaterThan(0);
		expect(cpuMs?.min).toBeLessThanOrEqual(cpuMs?.max ?? 0);
		expect(Object.keys(threadsMs).length).toBeGreaterThan(0);
		expect(presentedFps).toBeGreaterThan(0);
	}
	expect(output).toContain('CPU time per frame, the median of the runs:');
	expect(output).toContain('Frames per second: ');
});

test('null3d bench frames stops a run at once when the page throws before it starts the engine', async () => {
	// The command builds the project for production before it opens the page.
	test.setTimeout(180_000);
	const started = Date.now();
	const { code, output, report } = await run<BenchReport>('bench frames', [
		...SHORT_BENCH,
		'--runs',
		'1',
		'--page',
		'/broken.html',
	]);
	expect(Date.now() - started).toBeLessThan(BENCH_FAILURE_MS);
	expect(code, output).toBe(1);
	expect(report.paths[0]?.runs).toEqual([
		{
			ok: false,
			code: null,
			error: 'the page threw before the engine started: the broken page threw on purpose',
		},
	]);
	expect(output).toContain(
		'Run 1 failed: the page threw before the engine started: the broken page threw on purpose',
	);
});

test('null3d bench start reads every mark of a cold start under a phone and a desktop, and fails a limit', async () => {
	// The command builds the project for production, then starts a fresh browser for each run.
	test.setTimeout(240_000);
	const budget = test.info().outputPath('budget.json');
	mkdirSync(dirname(budget), { recursive: true });
	writeFileSync(
		budget,
		JSON.stringify({
			start: {
				maxMs: { 'first-frame': 120_000 },
				profiles: { desktop: { maxMs: { 'first-frame': 0.1 } } },
			},
		}),
	);
	const { code, output, report } = await run<StartReport>('bench start', [
		'--profile',
		'phone-20,desktop',
		'--runs',
		'1',
		'--budget',
		budget,
	]);
	expect(code, output).toBe(1);
	expect(report).toMatchObject({
		ok: false,
		page: '/',
		environment: environmentNamed(test.info().project.name),
		errors: [],
	});
	const [phone, desktop] = report.profiles;
	expect([phone?.name, desktop?.name]).toEqual(['phone-20', 'desktop']);
	for (const profile of [phone, desktop]) {
		const [start] = profile?.runs ?? [];
		expect(start?.ok, start?.error).toBe(true);
		if (!start) continue;
		expect(start.missing).toEqual([]);
		// The JSON holds the canvas's times, which the page's performance marks hold to a tenth of a
		// millisecond.
		for (const mark of START_MARKS)
			expect(
				Math.abs((start.marks[mark] ?? 0) - (start.performanceMarks[mark] ?? -1)),
			).toBeLessThan(0.051);
		// The orders that hold for every start, as the testing guide gives them.
		const at = (mark: (typeof START_MARKS)[number]) => start.marks[mark] ?? Number.NaN;
		expect(at('engine-start')).toBeLessThan(at('core-ready'));
		expect(at('core-ready')).toBeLessThan(at('setup-start'));
		for (const mark of START_MARKS.slice(3))
			expect(at(mark)).toBeGreaterThanOrEqual(at('setup-start'));
		expect(at('pipelines-ready')).toBeLessThanOrEqual(at('first-frame'));
		expect(at('decode-done')).toBeLessThanOrEqual(at('upload-done'));
		expect(at('upload-done')).toBeLessThanOrEqual(at('textures-resident'));
		expect(start.pipelines).toBeGreaterThan(0);
		expect(start.pipelineLists).toHaveLength(1);
		// The canvas and the stored list count the same pipelines.
		expect([start.listedPipelines, start.pipelinesAgree]).toEqual([start.pipelines, true]);
		const [, tier, , preset] = JSON.parse(start.pipelineLists[0]?.conditions ?? '[]');
		expect(Object.values(REPORTED_TIERS)).toContain(tier);
		// A phone starts at the Low preset, and a desktop above it.
		expect(preset === 'low').toBe(profile === phone);
		expect(start.totals.all.requests).toBeGreaterThan(0);
		expect(start.totals.beforeFirstFrame?.transferBytes).toBeGreaterThan(0);
		expect(start.requests.some((request) => request.thread === 'worker')).toBe(true);
		// The answer to each worker's own script reaches the worker's session, and the log reads it.
		const unanswered = start.requests.filter(
			(request) => request.protocol === null && request.failed === undefined,
		);
		expect(unanswered.map((request) => request.url)).toEqual([]);
		// The plugin's preview compresses the engine's scripts and core.
		expect(start.totals.encodings.br).toBeGreaterThan(0);
	}
	expect(phone?.runs[0]?.device).toMatchObject({
		coarsePointer: true,
		screen: [412, 915],
		devicePixelRatio: 2.625,
		processors: 8,
		memoryGB: expect.any(Number),
	});
	expect(phone?.runs[0]?.device).toHaveProperty('textureCompression');
	// Under phone-20, the largest request, and the largest that a worker made, take at least their
	// bytes at 20 Mbit/s and one round trip of 100 ms.
	const requests = phone?.runs[0]?.requests ?? [];
	const largest = (list: typeof requests) =>
		list.reduce<(typeof requests)[number] | undefined>(
			(most, request) => (request.transferBytes > (most?.transferBytes ?? -1) ? request : most),
			undefined,
		);
	for (const request of [
		largest(requests),
		largest(requests.filter(({ thread }) => thread === 'worker')),
	]) {
		expect(request?.endMs, request?.url).not.toBeNull();
		if (!request || request.endMs === null) continue;
		expect(request.endMs - request.startMs, request.url).toBeGreaterThanOrEqual(
			(request.transferBytes * 8) / 20_000 + 100,
		);
	}
	// Chrome slows the page's thread alone, and refuses the slowdown in a worker. The docs state it,
	// so a browser that slows workers fails here until they change. Every worker takes the network
	// limits.
	const workers = phone?.runs[0]?.workers;
	expect(workers).toMatchObject({
		cpuSlowed: 0,
		cpuRefused: expect.stringContaining('only supported for pages'),
		networkLimited: workers?.attached,
	});
	expect(workers?.attached).toBeGreaterThan(0);
	expect(desktop?.runs[0]?.workers).toMatchObject({ cpuSlowed: 0, networkLimited: 0 });
	expect(desktop?.runs[0]?.device).toMatchObject({
		coarsePointer: false,
		screen: [1280, 720],
		devicePixelRatio: 1,
	});
	expect(report.budget?.checks.map(({ profile, limit, ok }) => [profile, limit, ok])).toEqual([
		['phone-20', 'maxMs.first-frame', true],
		['desktop', 'maxMs.first-frame', false],
	]);
	expect(output).toContain(
		'/ under phone-20, a phone at 20 Mbit/s with its page thread 4x slower: 1 start.',
	);
	expect(output).toMatch(/FAIL {2}maxMs\.first-frame under desktop: [\d.]+ ms, at most 0\.1 ms/);
});
