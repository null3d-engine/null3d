// Times each comparison with three.js on a Mac's GPU: the full ramp of the device class at
// 1280 x 720 CSS pixels, every effect on, in a Chrome for Testing window that keeps drawing behind
// other windows. three.js runs on WebGPU through each drawing pipeline (standard, meshlets and
// visibility) and on WebGL2; null3D runs on both paths for reference. Each ramp writes its result as
// JSON into this folder's results, named by comparison, engine, path and pipeline, and the run ends
// with a table of each ramp's held count and its CPU time per frame at the first and last steps.
//
// Run it as a timing run of the job queue, from the repository's root:
//   QUIET_OK=1 zsh <coordination>/heavy.sh bun bench/research/r187-compare-ramps/run.ts [filter]
// A filter keeps the ramps whose name holds it, such as `factory` or `threejs-webgpu`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RampResult } from '../../../examples/lib/ramp.ts';
import { browserOptions, readyChromeForTesting } from '../../../packages/cli/src/browser.js';
import { launchInWindow, newParkedPage } from '../../../tests/lib/app-window.ts';
import { pageResult, watchPageProblems } from '../../../tests/lib/page-result.ts';
import { REPO_ROOT, startServerAt } from '../../../tests/lib/server.ts';

const COMPARISONS = ['battle', 'factory', 'night-town'] as const;

/** One ramp: an engine on a GPU path, and three.js's drawing pipeline where it has a choice. */
interface Run {
	compare: (typeof COMPARISONS)[number];
	engine: 'null3d' | 'threejs';
	gpu: 'webgpu' | 'webgl2';
	pipeline?: 'standard' | 'meshlets' | 'visibility';
}

const RUNS: Run[] = COMPARISONS.flatMap((compare) => [
	{ compare, engine: 'threejs', gpu: 'webgpu', pipeline: 'standard' },
	{ compare, engine: 'threejs', gpu: 'webgpu', pipeline: 'meshlets' },
	{ compare, engine: 'threejs', gpu: 'webgpu', pipeline: 'visibility' },
	{ compare, engine: 'threejs', gpu: 'webgl2' },
	{ compare, engine: 'null3d', gpu: 'webgpu' },
	{ compare, engine: 'null3d', gpu: 'webgl2' },
]);

const name = (run: Run) =>
	[run.compare, run.engine, run.gpu, run.pipeline].filter(Boolean).join('-');

/** The longest a full ramp may take, warm-up and loading included. */
const RAMP_TIMEOUT_MS = 15 * 60_000;
const PORT = Number(process.env.NULL3D_PORT ?? 6271);
const RESULTS = join(import.meta.dirname, 'results');

interface PageReport {
	label: string;
	tier: string;
	ramp: RampResult;
	error?: string;
}

const filter = process.argv[2];
const runs = RUNS.filter((run) => !filter || name(run).includes(filter));
mkdirSync(RESULTS, { recursive: true });
const server = await startServerAt(REPO_ROOT, PORT);
const chrome = await readyChromeForTesting({ fallback: false });
const browser = await launchInWindow(browserOptions('chrome-real-gpu', chrome));
const rows: string[] = [];
try {
	for (const run of runs) {
		const page = await newParkedPage(browser, { viewport: { width: 1280, height: 720 } });
		const problems = watchPageProblems(page);
		const query = new URLSearchParams({
			compare: run.compare,
			engine: run.engine,
			gpu: run.gpu,
			ramp: 'full',
			size: '1280x720',
			...(run.pipeline && { pipeline: run.pipeline }),
		});
		const started = Date.now();
		let report: PageReport | { error: string };
		try {
			await page.goto(`${server.url}/tests/pages/compare.html?${query}`);
			report = await pageResult<PageReport>(page, RAMP_TIMEOUT_MS);
		} catch (error) {
			report = { error: error instanceof Error ? error.message : String(error) };
		}
		await page.close();
		const seconds = (Date.now() - started) / 1000;
		writeFileSync(
			join(RESULTS, `${name(run)}.json`),
			`${JSON.stringify({ run, seconds, problems, report }, null, '\t')}\n`,
		);
		const ramp = 'ramp' in report ? report.ramp : undefined;
		const first = ramp?.steps[0];
		const last = ramp?.steps.at(-1);
		const cpu = (ms: number | null | undefined) => (ms == null ? '-' : ms.toFixed(2));
		rows.push(
			ramp
				? `${name(run)}: held ${ramp.held}, drew ${ramp.drew}, stop ${ramp.stopReason}; CPU ms ${cpu(first?.cpuMs)} at ${first?.count}, ${cpu(last?.cpuMs)} at ${last?.count}, ${last?.fps.toFixed(1)} fps; ${'label' in report ? report.label : ''}`
				: `${name(run)}: failed: ${report.error?.split('\n')[0]}`,
		);
		console.log(rows.at(-1));
	}
} finally {
	await browser.close();
	await server.stop();
}
console.log(`\n${rows.join('\n')}`);
