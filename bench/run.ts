// Runs the benchmark protocol in a visible Chrome or Brave window on this computer: each scene's null3d
// page, three.js pages and scene-code page, several fresh runs each, then prints and saves a
// summary. The scene-code page times the scene code both engines run, so the summary also compares
// each engine's own work. With --sweep it runs each scene from one object up to far more than the
// protocol's count, on the null3d paths and both three.js renderers, and reports and charts each
// path against three.js's faster renderer and against three.js on the same API at every count.
// With --jobs it runs the null3d pages at each job worker count instead, and reports each count.
// With --compare it runs the null3d pages of two built checkouts in turns and judges the second
// against the first, as the benchmark job in CI does; with --shard it runs one share of those pages,
// and --merge joins the shares' runs into one report. Every run measures the production build of the
// benchmark pages, as a developer ships the engine: without development checks. --dev measures the
// dev server's pages instead.
// From the repository root:
//   bun run bench:run                                (S1: 5 runs of 5 s warm-up and 30 s measured)
//   bun run bench:run -- --scenes s1,s1-static,s2 --runs 3 --seconds 10
//   bun run bench:run -- --pages null3d-webgpu,null3d-webgpu-low
//   bun run bench:run -- --jobs 1,2,4,8,16
//   bun run bench:run -- --sweep --seconds 5
//   bun run bench:run -- --browser brave
//   bun run bench:run -- --compare ../baseline,. --runs 3 --seconds 10
//   bun run bench:run -- --compare ../baseline,. --runs 3 --seconds 10 --shard 1/3
//   bun run bench:run -- --merge target/bench/shards
//   bun run bench:run -- --dev --scenes s2 --pages null3d-webgpu
//   bun run bench:run -- --scenes s2 --pages null3d-webgpu,threejs-webgpu --switches shadows=3
//   bun run bench:run -- --scenes desert --switches view=aerial&shadows=3
// Options:
//   --scenes <list>   s1, s1-static, s1-cells, s2, s3, s4, s5, s6, s7, and the match scene desert;
//                     the default is s1, and every scene but the match scenes with --sweep or
//                     --compare. The desert runs in the protocol only: it builds its model files
//                     first, and runs Chrome without its frame cap
//   --pages <list>    page kinds; the default is null3d-webgpu, threejs-webgpu, threejs-webgl and
//                     scene-code. With --jobs or --compare it is null3d-webgpu and null3d-webgl2,
//                     and with --sweep every kind but null3d-compat. The kinds that end in -low run
//                     null3d in low-latency mode. A match scene has its own pages: the desert's are
//                     threejs-webgpu and null3d-webgpu
//   --runs <n>        rounds of fresh runs, each of which opens every page once, in turns; with
//                     --compare, runs of each build; the default is 5
//   --uncapped        Chrome without its frame cap, so each page draws as fast as it can and the
//                     time between frames measures each engine's whole frame. The display check
//                     then measures nothing
//   --seconds <n>     warm-up and measured time of each run; the default is the protocol's 5 and 30
//   --jobs <list>     job worker counts, such as 1,2,4,8: runs each null3d page at each count
//   --sweep           each scene at the object counts in SWEEP_COUNTS, one run each, instead of
//                     the runs above
//   --compare <a>,<b> two checkouts, each built with bun run build: the baseline a and the new
//                     build b. Each checkout's pages get a production build of their own, served
//                     on its own port, NULL3D_PORT's and the next. The build stays in
//                     target/bench-pages-baseline or -new, and the next comparison reuses it while
//                     the checkout's sources and engine build stay the same. The baseline a may
//                     also be a prepared baseline from the GPU check's cache, whose pages are
//                     built already (bench/lib/baseline-cache.ts). Every page runs at the High
//                     preset, within each GPU path's ceiling, with the quality governor off and
//                     every animated character posed in every frame, unless --switches names
//                     them. The command fails when b is slower than
//                     the rules in bench/lib/compare.ts allow and no Bench-Expected trailer in
//                     the commits from a to b names it. When those commits change the benchmark
//                     pages or the comparison's switches, the measurement changed: the command
//                     reports every page and fails none. The run also writes its record,
//                     runs.json, from which --merge can judge it again
//   --shard <i>/<n>   with --compare, the i-th of n shares of the pages: every n-th page of the
//                     scenes and pages above, from the i-th. CI runs each share on a machine of
//                     its own. The command fails when b is slower on a page of the share
//   --merge <folder>  judges the records of every share under the folder as one comparison, with
//                     no browser. Each page of the plan must be in exactly one share. It fails
//                     only when the records do not make a whole comparison: summary.json holds
//                     the verdict, which CI's next step reads
//   --dev             the dev server's pages, where the engine runs its development checks,
//                     instead of the production build; with --compare, each checkout's dev server
//                     serves its own pages
//   --browser <name>  chrome (the default), the pinned Chrome for Testing of
//                     tests/lib/chrome-for-testing.ts; brave, which NULL3D_BRAVE, PATH or the
//                     usual install folder finds; or
//                     chromium: Playwright's Chromium without a window, drawing with SwiftShader as
//                     CI's Linux machines do
//   --switches <q>    page switches that every page gets, such as shadows=3: S2 with the sun's
//                     shadows in 3 cascades on null3d, and in one map on three.js
// Every browser starts with GPU timing on: WebGPU's developer features, and Dawn's timestamp
// quantization off, so the timestamps are not rounded before the page reads them. Each result
// keeps the computer's 1-minute load average before its page opened and after it closed, and the
// report gives the range.
import { execFileSync } from 'node:child_process';
import {
	accessSync,
	constants,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { cpus, loadavg, platform } from 'node:os';
import { basename, delimiter, join, relative, resolve } from 'node:path';
import type { Browser } from '@playwright/test';
import { GPU_TIMING_ARGS, launchChromium, SWIFTSHADER_ARGS } from '../packages/cli/src/browser.js';
import { RUNS } from '../packages/cli/src/protocol.js';
import { displayRateCheck, launchInWindow, newParkedPage } from '../tests/lib/app-window.ts';
import { chromeForTesting } from '../tests/lib/chrome-for-testing.ts';
import { waitForQuietLoad } from '../tests/lib/cost-runs.ts';
import { jobWorkersProblem } from '../tests/lib/engine-checks.ts';
import { pageResult, watchPageProblems } from '../tests/lib/page-result.ts';
import { readShard, runName, SHARD_FORMAT, type Shard } from '../tests/lib/runs.ts';
import { type DevServer, HTTP_PORT, REPO_ROOT } from '../tests/lib/server.ts';
import { refuseInQuietWindow } from '../tools/lib/quiet-window.ts';
import {
	type PreparedBaseline,
	preparedPages,
	readPreparedBaseline,
	switchesOf,
} from './lib/baseline-cache';
import {
	BUILDS,
	type Build,
	type BuildRun,
	type ComparisonRecord,
	comparisonSwitches,
	judgeRecord,
	measurementChanges,
	mergeRecords,
	PAGE_SOURCES,
	roundOrder,
	shardPages,
} from './lib/compare';
import { ensureDesertFiles } from './lib/desert-files';
import { otherWork, type ProcessList, parseProcessList } from './lib/other-work';
import {
	BENCH_PAGE_KINDS,
	BENCH_SCENES,
	type BenchPageKind,
	type BenchScene,
	isBenchScene,
	isMatchScene,
	isNull3dPage,
	JOBS_PAGES,
	MATCH_PAGES,
	pagePath,
	RUN_SCENES,
	type RunScene,
	readJobCounts,
	readSwitches,
	SCENE_CODE,
} from './lib/parity';
import {
	type BenchResult,
	benchReport,
	type ChartSeries,
	drawnSizeProblem,
	drawPathOf,
	figureProblem,
	lineChartSvg,
	ms,
	type SummaryRow,
	type SweepPoint,
	summarizeRuns,
	summaryRow,
	sweepReport,
} from './lib/report';
import {
	comparePagesDir,
	DEV_OPTION,
	pagesText,
	serveBenchPages,
	serveBuiltPages,
} from './lib/serve';
import { S5_DEFAULT_COUNT } from './scenes/s5';
import { S6_FULL_COUNT } from './scenes/s6';
import { S7_COUNT } from './scenes/s7';
import {
	createS4,
	MEASURE_SECONDS,
	S2_NODES_PER_TREE,
	S2_ROOTS,
	S3_DEFAULT_COUNT,
	WARMUP_SECONDS,
} from './scenes/spec';

/** The names that Brave's executable takes on each supported system. */
const BRAVE_NAMES = ['brave-browser', 'brave'] as const;
/** Where Brave usually stands on each supported system. */
const BRAVE_PATHS: Partial<Record<NodeJS.Platform, readonly string[]>> = {
	darwin: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
	linux: ['/usr/bin/brave-browser', '/usr/bin/brave', '/snap/bin/brave'],
};

/** The first of `names` that stands in a PATH folder, as an absolute path. */
function onPath(names: readonly string[]): string | undefined {
	for (const folder of (process.env.PATH ?? '').split(delimiter))
		for (const name of names) {
			const candidate = join(folder, name);
			try {
				accessSync(candidate, constants.X_OK);
				return candidate;
			} catch {
				// Not in this folder.
			}
		}
	return undefined;
}

/**
 * The Brave executable for `--browser brave`: the path that NULL3D_BRAVE names, one on PATH, or a
 * usual install path for this system.
 */
function braveExecutable(): string {
	const named = process.env.NULL3D_BRAVE;
	if (named) return named;
	const found = onPath(BRAVE_NAMES) ?? BRAVE_PATHS[process.platform]?.find(existsSync);
	if (found) return found;
	throw new Error(
		'Brave was not found: set NULL3D_BRAVE to its executable, or install it where PATH finds it.',
	);
}
/**
 * Object counts of a sweep, per scene: from one object, where each engine's fixed cost per frame
 * shows, to far more than the protocol's count. S2's counts are whole trees: 1, 3, 14 and 42.
 */
const SWEEP_COUNTS: Record<BenchScene, readonly number[]> = {
	s1: [1, 10, 100, 1_000, 10_000, 100_000],
	's1-static': [1, 10, 100, 1_000, 10_000, 100_000],
	's1-cells': [1, 10, 100, 1_000, 10_000, 100_000],
	s2: [1, 3, S2_ROOTS, 3 * S2_ROOTS].map((trees) => trees * S2_NODES_PER_TREE),
	// S3's counts are boxes; every count has the same 256 point lights.
	s3: [1, 100, 1_000, 5_000, S3_DEFAULT_COUNT, 4 * S3_DEFAULT_COUNT],
	// S4 is one town, which ignores the count.
	s4: [createS4().count],
	// S5's counts are characters.
	s5: [1, 10, 50, 100, 250, S5_DEFAULT_COUNT, 2 * S5_DEFAULT_COUNT],
	// S6's counts are the objects nearest the route's start, up to the whole city.
	s6: [1, 100, 1_000, 5_000, 10_000, S6_FULL_COUNT],
	// S7 is one surface, which ignores the count.
	s7: [S7_COUNT],
};
const DEFAULT_PAGES: BenchPageKind[] = [
	'null3d-webgpu',
	'threejs-webgpu',
	'threejs-webgl',
	SCENE_CODE,
];
/** Time for a page to start, beyond its warm-up and measured seconds. */
const START_MARGIN_MS = 60_000;
/**
 * More time to start for a scene that streams in before its warm-up. S6's whole city took more than
 * the start margin on CI's Mac machines, so every run of its pages failed there. The desert's
 * three.js page builds the meshlets of about seven million triangles before its first frame.
 */
const STREAM_MARGIN_MS: Partial<Record<RunScene, number>> = { s6: 240_000, desert: 600_000 };
/** The browsers the command can drive. */
const BROWSERS = ['chrome', 'brave', 'chromium'] as const;
/** Chrome's switches that turn off its frame cap: the display's sync and the frame rate limit. */
const UNCAPPED_ARGS = ['--disable-gpu-vsync', '--disable-frame-rate-limit'];
/**
 * Rounds in a row in which a page fails in both builds before a comparison stops running it. Such a
 * page is broken in both, so more rounds only spend the job's time: S6's pages once timed out in
 * every round and ran CI's shards past their time limit.
 */
const FAILED_ROUNDS_TO_STOP = 2;
/** A comparison of two builds needs this many runs of each page per build, or more. */
const MIN_COMPARE_RUNS = 3;

export interface BenchOptions {
	/** The scenes and page kinds to run; null takes the default of the run's kind. */
	scenes: RunScene[] | null;
	pages: BenchPageKind[] | null;
	runs: number;
	seconds: number | null;
	/** Job worker counts, at each of which the null3d pages run; null for the engine's own count. */
	jobs: number[] | null;
	sweep: boolean;
	/** The checkouts of the baseline and the new build to compare, or null for another kind of run. */
	compare: [string, string] | null;
	/** The share of a comparison's pages to run, or null for all of them. */
	shard: Shard | null;
	/** The folder of the shard records to merge, or null for another kind of run. */
	merge: string | null;
	browser: (typeof BROWSERS)[number];
	/** The dev server's pages, with the engine's development checks, instead of the production build. */
	dev: boolean;
	/** Page switches that every page gets, such as `shadows=3`, or an empty string. */
	switches: string;
	/** Chrome without its frame cap; a match scene turns it on. */
	uncapped: boolean;
}

/** A run's warm-up and measured seconds: `--seconds` for both, or the protocol's. */
const runSeconds = (seconds: number | null) => ({
	warmup: seconds ?? WARMUP_SECONDS,
	measure: seconds ?? MEASURE_SECONDS,
});

/** How long a page of a scene may take to publish its result. */
function pageTimeoutMs(seconds: number | null, scene: RunScene): number {
	const { warmup, measure } = runSeconds(seconds);
	return (warmup + measure) * 1000 + START_MARGIN_MS + (STREAM_MARGIN_MS[scene] ?? 0);
}

function list<T extends string>(
	value: string | undefined,
	allowed: readonly T[],
	what: string,
): T[] {
	const items = (value ?? '').split(',').filter(Boolean);
	const unknown = items.filter((item) => !allowed.includes(item as T));
	if (items.length === 0 || unknown.length > 0)
		throw new Error(`${what}: use a comma-separated list of ${allowed.join(', ')}`);
	return items as T[];
}

/** A page address's switches: `own`, then those of `--switches`. */
function withSwitches(own: readonly string[], options: BenchOptions): string {
	return [...own, options.switches].filter(Boolean).join('&');
}

export function parseBenchArgs(args: readonly string[]): BenchOptions {
	const options: BenchOptions = {
		scenes: null,
		pages: null,
		runs: RUNS,
		seconds: null,
		jobs: null,
		sweep: false,
		compare: null,
		shard: null,
		merge: null,
		browser: 'chrome',
		dev: false,
		switches: '',
		uncapped: false,
	};
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		const value = () => args[++i];
		if (arg === '--scenes') options.scenes = list(value(), RUN_SCENES, '--scenes');
		else if (arg === '--uncapped') options.uncapped = true;
		else if (arg === '--pages') options.pages = list(value(), BENCH_PAGE_KINDS, '--pages');
		else if (arg === '--runs') options.runs = Number(value());
		else if (arg === '--seconds') options.seconds = Number(value());
		else if (arg === '--jobs') options.jobs = readJobCounts(value());
		else if (arg === '--sweep') options.sweep = true;
		else if (arg === '--compare') {
			const dirs = (value() ?? '').split(',');
			const [baseline, next] = dirs;
			if (dirs.length !== 2 || !baseline || !next)
				throw new Error('--compare: name two checkouts, the baseline first, such as ../main,.');
			options.compare = [baseline, next];
		} else if (arg === '--shard') {
			options.shard = readShard(value());
			if (!options.shard) throw new Error(`--shard: use ${SHARD_FORMAT}`);
		} else if (arg === '--merge') {
			options.merge = value() ?? '';
			if (!options.merge) throw new Error('--merge: name the folder of the shard records');
		} else if (arg === '--browser')
			options.browser = list(value(), BROWSERS, '--browser')[0] as BenchOptions['browser'];
		else if (arg === DEV_OPTION) options.dev = true;
		else if (arg === '--switches') options.switches = readSwitches(value(), '--switches');
		else throw new Error(`unknown option ${arg}`);
	}
	if (!(Number.isInteger(options.runs) && options.runs > 0))
		throw new Error('--runs: use a whole number above 0');
	if (options.seconds !== null && !(options.seconds > 0))
		throw new Error('--seconds: use a number above 0');
	if (
		[options.jobs, options.sweep || null, options.compare, options.merge].filter(Boolean).length > 1
	)
		throw new Error('use one of --jobs, --sweep, --compare and --merge');
	if (options.shard && !options.compare) throw new Error('--shard: use it with --compare');
	if (options.compare && options.runs < MIN_COMPARE_RUNS)
		throw new Error(
			`--compare: use --runs ${MIN_COMPARE_RUNS} or more, so that a median still rests on two runs when one is dropped`,
		);
	const mode = options.jobs ? '--jobs' : options.compare ? '--compare' : null;
	const other = mode && options.pages?.filter((kind) => !isNull3dPage(kind));
	if (other && other.length > 0)
		throw new Error(`${mode}: runs null3d pages only; leave out ${other.join(', ')}`);
	const matches = (options.scenes ?? []).filter(isMatchScene);
	const protocolOnly = mode ?? (options.sweep ? '--sweep' : null);
	if (matches.length > 0 && protocolOnly)
		throw new Error(`${protocolOnly}: ${matches.join(', ')} runs in the protocol only`);
	for (const scene of matches) {
		const extra = options.pages?.filter((kind) => !MATCH_PAGES[scene].includes(kind as never));
		if (extra && extra.length > 0)
			throw new Error(
				`--pages: ${scene} has the pages ${MATCH_PAGES[scene].join(' and ')} only; leave out ${extra.join(', ')}`,
			);
	}
	// A match scene compares the engines' whole frames, which a frame cap would hide.
	if (matches.length > 0) options.uncapped = true;
	return options;
}

/** The page kinds that a protocol run opens for a scene. */
function pagesOf(scene: RunScene, options: BenchOptions): readonly BenchPageKind[] {
	if (isMatchScene(scene)) return options.pages ?? MATCH_PAGES[scene];
	return options.pages ?? (options.jobs ? JOBS_PAGES : DEFAULT_PAGES);
}

/**
 * Starts the browser: Chrome or Brave in a window, or Chromium without one on SwiftShader, with its
 * frame cap off when `uncapped`. A browser in a window gives focus back to the app that was in
 * front.
 */
function launchBrowser(name: BenchOptions['browser'], uncapped: boolean): Promise<Browser> {
	const args = [...GPU_TIMING_ARGS, ...(uncapped ? UNCAPPED_ARGS : [])];
	if (name === 'chromium')
		return launchChromium({ headless: true, args: [...SWIFTSHADER_ARGS, ...args] });
	return launchInWindow({
		...(name === 'brave' ? { executablePath: braveExecutable() } : chromeForTesting()),
		args,
	});
}

/** The computer's 1-minute load average. */
const load = () => loadavg()[0] ?? 0;

/** Problems of a failed page that its error carries: enough to name the cause, few to print. */
const PAGE_PROBLEMS = 8;

/**
 * Opens one benchmark page in a fresh parked window and waits for its result. The window's display
 * rate is measured first, unless the browser runs without its frame cap, and a result whose rate fell
 * short of the display's says why. The result keeps the computer's load before and after the page. A
 * page that fails gives its first problems with its error.
 */
async function runPage(
	browser: Browser,
	url: string,
	timeoutMs: number,
	uncapped: boolean,
): Promise<BenchResult> {
	const before = load();
	const page = await newParkedPage(browser, { viewport: { width: 1400, height: 800 } });
	const problems = watchPageProblems(page);
	let result: BenchResult;
	try {
		const displayProblem = uncapped ? undefined : await displayRateCheck(page);
		if (displayProblem)
			console.warn(`${url}: ${displayProblem}, so its timing figures do not compare with others`);
		await page.goto(url);
		result = await pageResult<BenchResult>(page, timeoutMs);
		if (displayProblem) result = { ...result, displayProblem };
		if (problems.length > 0) result = { ...result, problems: problems.slice(0, PAGE_PROBLEMS) };
	} catch (e) {
		const error = [(e as Error).message, ...problems.slice(0, PAGE_PROBLEMS)].join('\n  ');
		result = { ok: false, error } as BenchResult;
	} finally {
		await page.close();
	}
	return { ...result, machineLoad: { before, after: load() } };
}

/** Every process now, and when the list was taken. */
function listProcesses(): ProcessList {
	const text = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,%cpu=,time=,comm='], {
		encoding: 'utf8',
		maxBuffer: 16 * 1024 * 1024,
	});
	return { atMs: Date.now(), processes: parseProcessList(text) };
}

/** Tries of a page in each round of a protocol run or comparison, while its result is no figure. */
const PAGE_TRIES = 3;

/**
 * Runs a page of a protocol run or comparison until its result is a timing figure, at most `PAGE_TRIES` times.
 * Each try first waits for a quiet computer, and lists every process as the page opens and as it
 * closes. A try whose page failed, logged a problem, ran with another job worker count than it
 * asked for, opened at the quiet limit's load, or shared the computer with another process that
 * used more than a core runs again, and `rejected` hears why. Returns the last try's result, with the reason it is no figure when no try
 * gave one.
 */
async function runPageForFigure(
	browser: Browser,
	url: string,
	timeoutMs: number,
	uncapped: boolean,
	jobs: number | undefined,
	rejected: (result: BenchResult, problem: string, attempt: number) => void,
): Promise<{ result: BenchResult; problem: string | undefined }> {
	for (let attempt = 1; ; attempt++) {
		let result: BenchResult;
		try {
			await waitForQuietLoad();
			const start = listProcesses();
			result = await runPage(browser, url, timeoutMs, uncapped);
			result = { ...result, otherWork: otherWork(start, listProcesses(), process.pid) };
		} catch (e) {
			result = { ok: false, error: (e as Error).message } as BenchResult;
		}
		// A page that ran with another job worker count would put its times under the wrong count.
		const problem = figureProblem(result) ?? jobWorkersProblem(result.mode?.jobWorkers, jobs);
		if (problem === undefined || attempt === PAGE_TRIES) return { result, problem };
		rejected(result, problem, attempt);
	}
}

/** A page of a protocol run: its scene, kind and job worker count, and the name of its results. */
interface PlannedPage {
	scene: RunScene;
	kind: BenchPageKind;
	jobs: number | undefined;
	name: string;
}

/** The pages of a protocol run, in the order that each round opens them. */
function protocolPlan(options: BenchOptions): PlannedPage[] {
	return (options.scenes ?? ['s1']).flatMap((scene) =>
		(options.jobs ?? [undefined]).flatMap((jobs) =>
			pagesOf(scene, options).map((kind) => ({
				scene,
				kind,
				jobs,
				name: jobs === undefined ? `${scene}-${kind}` : `${scene}-${kind}-jobs${jobs}`,
			})),
		),
	);
}

/** A run's result in a line of the log: its CPU time, and a match scene's frame and size. */
function resultText(result: BenchResult): string {
	const desert = result.desert;
	const cpu = `${ms(result.cpuMs.median)} ms`;
	if (!desert) return cpu;
	const { width, height } = desert.drawn;
	return `${cpu}, interval ${ms(desert.intervalMs)} ms, GPU ${ms(desert.gpuMs)} ms, drawn ${width} x ${height}, ${drawPathOf(desert)} path`;
}

/**
 * Runs every page of the plan once in each round, so a slow spell of the computer falls on each
 * page alike, and reports each page's runs. A match scene whose engines drew different sizes fails
 * the run.
 */
async function runProtocol(
	browser: Browser,
	baseUrl: string,
	options: BenchOptions,
	dir: string,
): Promise<string> {
	const seconds = options.seconds;
	const failures: string[] = [];
	const plan = protocolPlan(options);
	const passed = new Map<string, BenchResult[]>();
	const matchRuns: { scene: RunScene; kind: string; result: BenchResult }[] = [];
	for (let run = 1; run <= options.runs; run++)
		for (const { scene, kind, jobs, name } of plan) {
			const switches = withSwitches(
				[
					...(seconds === null ? [] : [`seconds=${seconds}`]),
					...(jobs === undefined ? [] : [`jobs=${jobs}`]),
				],
				options,
			);
			const { result, problem } = await runPageForFigure(
				browser,
				`${baseUrl}${pagePath(scene, kind, switches)}`,
				pageTimeoutMs(seconds, scene),
				options.uncapped,
				jobs,
				(tryResult, tryProblem, attempt) => {
					writeFileSync(
						join(dir, `${name}-${run}-try${attempt}.json`),
						JSON.stringify({ ...tryResult, ok: false, error: tryProblem }, null, '\t'),
					);
					console.log(
						`${name} run ${run} try ${attempt}: no figure, so it runs again: ${tryProblem}`,
					);
				},
			);
			// A result that is no figure is kept as a failure, so the archive leaves it out too.
			const kept = problem === undefined ? result : { ...result, ok: false, error: problem };
			writeFileSync(join(dir, `${name}-${run}.json`), JSON.stringify(kept, null, '\t'));
			if (problem === undefined) passed.set(name, [...(passed.get(name) ?? []), result]);
			else failures.push(`${name} run ${run}: ${problem}`);
			if (isMatchScene(scene)) matchRuns.push({ scene, kind, result });
			console.log(
				`${name} run ${run}: ${problem === undefined ? resultText(result) : `failed: ${problem}`}`,
			);
		}
	for (const scene of new Set(matchRuns.map((run) => run.scene))) {
		const problem = drawnSizeProblem(matchRuns.filter((run) => run.scene === scene));
		if (!problem) continue;
		failures.push(`${scene}: ${problem}, so its figures do not compare`);
		process.exitCode = 1;
	}
	const rows: SummaryRow[] = plan.flatMap(({ scene, kind, jobs, name }) => {
		const results = passed.get(name) ?? [];
		return results.length > 0 ? [summaryRow({ scene, kind, jobs }, results)] : [];
	});
	const lines = benchReport(rows);
	for (const failure of failures) lines.push(`Failed: ${failure}`);
	writeFileSync(join(dir, 'summary.json'), JSON.stringify(rows, null, '\t'));
	return lines.join('\n');
}

/**
 * The page kinds a sweep runs: both null3d paths in both latency modes, both three.js renderers
 * and the scene code.
 */
const SWEEP_PAGES: BenchPageKind[] = [
	'null3d-webgpu',
	'null3d-webgl2',
	'null3d-webgpu-low',
	'null3d-webgl2-low',
	'threejs-webgpu',
	'threejs-webgl',
	SCENE_CODE,
];

/** Chart lines of a sweep, by page kind: low-latency mode dashed, in its path's color. */
const SWEEP_LINES: Record<string, Omit<ChartSeries, 'points'>> = {
	'null3d-webgpu': { name: 'null3d WebGPU, whole frame', color: '#2a6fdb' },
	'null3d-webgl2': { name: 'null3d WebGL2, whole frame', color: '#18a058' },
	'null3d-webgpu-low': {
		name: 'null3d WebGPU, low latency, whole frame',
		color: '#2a6fdb',
		dashed: true,
	},
	'null3d-webgl2-low': {
		name: 'null3d WebGL2, low latency, whole frame',
		color: '#18a058',
		dashed: true,
	},
	'threejs-webgpu': { name: 'three.js WebGPU, whole frame', color: '#e8554e' },
	'threejs-webgl': { name: 'three.js WebGL, whole frame', color: '#f2a13e' },
	[SCENE_CODE]: { name: 'scene code both engines run', color: '#9a9a9a' },
};

async function runSweep(
	browser: Browser,
	baseUrl: string,
	options: BenchOptions,
	dir: string,
): Promise<string> {
	const seconds = options.seconds ?? 5;
	const report: string[] = [];
	// A window larger than the charts; each picture is of its chart alone.
	const chartPage = await newParkedPage(browser, { viewport: { width: 1200, height: 800 } });
	for (const scene of (options.scenes ?? BENCH_SCENES).filter(isBenchScene)) {
		const points: SweepPoint[] = [];
		const series: Record<string, { x: number; y: number }[]> = {};
		for (const n of SWEEP_COUNTS[scene]) {
			const summaries: SweepPoint['summaries'] = {};
			for (const kind of options.pages ?? SWEEP_PAGES) {
				const result = await runPage(
					browser,
					`${baseUrl}${pagePath(scene, kind, withSwitches([`seconds=${seconds}`, `n=${n}`], options))}`,
					pageTimeoutMs(seconds, scene),
					options.uncapped,
				);
				writeFileSync(
					join(dir, `sweep-${scene}-${kind}-${n}.json`),
					JSON.stringify(result, null, '\t'),
				);
				if (!result.ok) {
					console.log(`sweep ${scene} ${kind} n=${n}: failed: ${result.error}`);
					report.push(`Failed: ${scene} ${kind} at ${n}: ${result.error}`);
					continue;
				}
				// The count the page drew, which a scene of whole parts rounds up.
				const drawn = result.n;
				console.log(`sweep ${scene} ${kind} n=${drawn}: ${ms(result.cpuMs.median)} ms`);
				summaries[kind] = summarizeRuns([result]);
				series[kind] = [...(series[kind] ?? []), { x: drawn, y: result.cpuMs.median }];
			}
			points.push({ n, summaries });
		}
		const svg = lineChartSvg(
			`${scene}: CPU time per frame`,
			'objects (log scale)',
			'milliseconds per frame',
			Object.entries(series).map(([key, points]) => ({
				...(SWEEP_LINES[key] ?? { name: key, color: '#000000' }),
				points,
			})),
		);
		const svgFile = join(dir, `sweep-${scene}.svg`);
		writeFileSync(svgFile, svg);
		await chartPage.setContent(svg);
		await chartPage.locator('svg').screenshot({ path: join(dir, `sweep-${scene}.png`) });
		report.push(...sweepReport(scene, points), `Chart: ${relative(REPO_ROOT, svgFile)}`, '');
	}
	await chartPage.close();
	return report.join('\n');
}

/** A file that only a built checkout holds: the threaded core. */
const BUILT_CORE = 'packages/engine/dist/wasm/threaded/null3d_bg-webgpu.wasm';

function git(dir: string, ...args: string[]): string {
	return execFileSync('git', ['-C', dir, ...args], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'ignore'],
		// A range of a few thousand commits holds megabytes of message text, and the default buffer
		// cuts it off: the call then throws and a caller that catches it reads an empty range.
		maxBuffer: 256 * 1024 * 1024,
	}).trim();
}

/**
 * Each checkout's commit as its short hash and subject, the messages of the commits that the new
 * build adds to the baseline, where expected-change trailers are, and the page sources that those
 * commits change. A checkout outside git goes by its folder, with no messages and no page changes,
 * and a prepared baseline by the commit that its record names.
 */
function commitsOf(
	roots: Record<Build, string>,
	preparedBaseline: PreparedBaseline | null,
): {
	labels: Record<Build, string>;
	messages: string[];
	pageFiles: string[];
} {
	const shas: Partial<Record<Build, string>> = {};
	const labels = { ...roots };
	for (const build of BUILDS)
		try {
			const record = build === 'baseline' ? preparedBaseline : null;
			const sha = record?.commit ?? git(roots[build], 'rev-parse', 'HEAD');
			const subject = record?.subject ?? git(roots[build], 'log', '-1', '--format=%s', sha);
			shas[build] = sha;
			labels[build] = `${sha.slice(0, 7)} "${subject}"`;
		} catch {}
	if (!shas.baseline || !shas.new) return { labels, messages: [], pageFiles: [] };
	const range = `${shas.baseline}..${shas.new}`;
	try {
		const log = git(roots.new, 'log', '--format=%B%x00', range);
		const changed = git(roots.new, 'diff', '--name-only', range, '--', ...PAGE_SOURCES);
		return {
			labels,
			messages: log.split('\0').filter((message) => message.trim() !== ''),
			pageFiles: changed.split('\n').filter(Boolean),
		};
	} catch (error) {
		// An unread range is not an empty one: a check that cannot see the commits must say so rather
		// than judge a page change list that came back blank.
		const said = error instanceof Error ? error.message : String(error);
		throw new Error(`could not read ${range} to list its messages and page changes: ${said}`);
	}
}

/** The browser and the machine, in a few words for the report. */
function machineText(browser: Browser, name: BenchOptions['browser']): string {
	const cores = cpus();
	const engine = { chrome: 'Chrome', brave: 'Brave', chromium: 'Chromium on SwiftShader' }[name];
	const system = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }[platform() as string];
	return `${engine} ${browser.version()} on ${system ?? platform()}, ${cores.length} cores of ${cores[0]?.model.trim() ?? 'an unknown processor'}`;
}

/** The file in which a comparison keeps its record, which `--merge` reads. */
const RECORD_FILE = 'runs.json';

/**
 * Runs the null3d pages of two built checkouts in turns, and returns the record of the runs. Each
 * checkout's pages get a production build of their own, which a server of their own serves, and a
 * prepared baseline's pages are built already; with `--dev`, each checkout's dev server serves its
 * pages. Every run waits for a quiet computer and retries a result that is no figure. Every run's
 * result goes to `dir`. With `--shard`, only the shard's share of the pages runs.
 */
async function runComparison(
	browser: Browser,
	options: BenchOptions,
	[baselineDir, newDir]: [string, string],
	dir: string,
): Promise<ComparisonRecord> {
	const roots: Record<Build, string> = { baseline: resolve(baselineDir), new: resolve(newDir) };
	const preparedBaseline = readPreparedBaseline(roots.baseline);
	if (preparedBaseline && options.dev)
		throw new Error(`${roots.baseline} holds a production build only: leave out ${DEV_OPTION}`);
	const isPrepared = (build: Build) => build === 'baseline' && preparedBaseline !== null;
	for (const build of BUILDS)
		if (!isPrepared(build) && !existsSync(join(roots[build], BUILT_CORE)))
			throw new Error(`${roots[build]} holds no built engine: run bun run build there first`);
	// The folder that holds each build's pages: a prepared baseline's build, or the checkout itself.
	const pageRoots: Record<Build, string> = {
		baseline: preparedBaseline ? preparedPages(roots.baseline) : roots.baseline,
		new: roots.new,
	};
	const plan = (options.scenes ?? BENCH_SCENES)
		.filter(isBenchScene)
		.flatMap((scene) => (options.pages ?? JOBS_PAGES).map((kind) => ({ scene, kind })));
	const share = options.shard ? shardPages(plan, options.shard) : plan;
	// A scene that one checkout lacks, such as a benchmark that the new build adds, has nothing to
	// compare with, so it runs in neither.
	const hasScene = (scene: BenchScene) =>
		Object.values(pageRoots).every((root) =>
			existsSync(join(root, pagePath(scene, 'null3d-webgpu').split('?')[0] as string)),
		);
	for (const scene of new Set(share.map((page) => page.scene)))
		if (!hasScene(scene))
			console.log(`${scene}: skipped, because one of the checkouts has no page for it`);
	const pages = share.filter((page) => hasScene(page.scene));
	// A page's switches: the seconds of its run, then the preset and governor rules of every
	// comparison, then the switches that its scene's compared pages need. S5's page takes one, so
	// the two builds animate their crowds alike.
	const switchesOfScene = (scene: BenchScene): string =>
		withSwitches(
			[
				...(options.seconds === null ? [] : [`seconds=${options.seconds}`]),
				...comparisonSwitches(scene, options.switches),
			],
			options,
		);
	const servers: DevServer[] = [];
	const results: BuildRun[] = [];
	try {
		// The new build takes the port after the dev server's, where the HTTPS server would be.
		const urls = {} as Record<Build, string>;
		for (const [index, build] of BUILDS.entries()) {
			const port = HTTP_PORT + index;
			const server = isPrepared(build)
				? await serveBuiltPages(pageRoots[build], port)
				: await serveBenchPages({
						dev: options.dev,
						root: roots[build],
						port,
						outDir: comparePagesDir(build),
						reuse: true,
					});
			servers.push(server);
			urls[build] = server.url;
		}
		// Rounds in a row in which a page failed in both builds, by page.
		const failedRounds = new Map<string, number>();
		for (let round = 1; round <= options.runs; round++)
			for (const { scene, kind } of pages) {
				const page = `${scene}-${kind}`;
				if ((failedRounds.get(page) ?? 0) >= FAILED_ROUNDS_TO_STOP) continue;
				let failed = 0;
				for (const build of roundOrder(round)) {
					const name = `${build}-${page}-${round}`;
					const { result, problem } = await runPageForFigure(
						browser,
						`${urls[build]}${pagePath(scene, kind, switchesOfScene(scene))}`,
						pageTimeoutMs(options.seconds, scene),
						options.uncapped,
						undefined,
						(tryResult, tryProblem, attempt) => {
							writeFileSync(
								join(dir, `${name}-try${attempt}.json`),
								JSON.stringify({ ...tryResult, ok: false, error: tryProblem }, null, '\t'),
							);
							console.log(`${name} try ${attempt}: no figure, so it runs again: ${tryProblem}`);
						},
					);
					// A result that is no figure is kept as a failure, so the comparison drops it too.
					const kept = problem === undefined ? result : { ...result, ok: false, error: problem };
					writeFileSync(join(dir, `${name}.json`), JSON.stringify(kept, null, '\t'));
					results.push({ build, scene, kind, round, result: kept });
					if (problem !== undefined) failed++;
					console.log(
						`${name}: ${problem === undefined ? `${ms(result.cpuMs.median)} ms` : `failed: ${problem}`}${result.load ? `, whole after ${(result.load.wholeMs / 1000).toFixed(1)} s` : ''}`,
					);
				}
				const streak = failed === BUILDS.length ? (failedRounds.get(page) ?? 0) + 1 : 0;
				failedRounds.set(page, streak);
				if (streak === FAILED_ROUNDS_TO_STOP)
					console.log(`${page}: failed in both builds in ${streak} rounds in a row, so it stops`);
			}
	} finally {
		for (const server of servers) server.stop();
	}
	const { labels, messages, pageFiles } = commitsOf(roots, preparedBaseline);
	const { warmup, measure } = runSeconds(options.seconds);
	const baselineSwitches = preparedBaseline?.switches ?? (await switchesOf(roots.baseline));
	return {
		shard: options.shard,
		plan,
		pages: share,
		commits: labels,
		messages,
		measurementChanges: measurementChanges(pageFiles, baselineSwitches),
		browser: `${machineText(browser, options.browser)}, on each commit's ${pagesText(options.dev)}`,
		runs: options.runs,
		warmupSeconds: warmup,
		measureSeconds: measure,
		results,
	};
}

/**
 * Judges a comparison's record, and writes the record and its summary to `dir`. Returns the
 * report, and sets the exit code when the new build fails and `failSlower` is true.
 */
function judgeComparison(record: ComparisonRecord, dir: string, failSlower: boolean): string {
	const { report, verdict, summary } = judgeRecord(record, {
		scenes: BENCH_SCENES,
		kinds: BENCH_PAGE_KINDS,
	});
	writeFileSync(join(dir, RECORD_FILE), JSON.stringify(record, null, '\t'));
	writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, '\t'));
	if (failSlower && !verdict.pass) process.exitCode = 1;
	return report.join('\n');
}

/** The records of every shard under a folder, or none when the folder does not exist. */
function readRecords(folder: string): ComparisonRecord[] {
	if (!existsSync(folder)) return [];
	return readdirSync(folder, { recursive: true, encoding: 'utf8' })
		.filter((path) => basename(path) === RECORD_FILE)
		.map((path) => JSON.parse(readFileSync(join(folder, path), 'utf8')) as ComparisonRecord);
}

/** Runs the pages in the browser, and returns the run's report. */
async function runInBrowser(options: BenchOptions, dir: string): Promise<string> {
	// A match scene's model files build before the browser starts, so no page waits for them.
	if (options.scenes?.includes('desert')) await ensureDesertFiles(REPO_ROOT);
	const browser = await launchBrowser(options.browser, options.uncapped);
	try {
		if (options.compare)
			return judgeComparison(
				await runComparison(browser, options, options.compare, dir),
				dir,
				true,
			);
		const server = await serveBenchPages({ dev: options.dev });
		try {
			const report = options.sweep
				? await runSweep(browser, server.url, options, dir)
				: await runProtocol(browser, server.url, options, dir);
			const cap = options.uncapped ? ', in a browser without its frame cap' : '';
			return `Benchmark pages: the ${pagesText(options.dev)}${cap}.\n\n${report}`;
		} finally {
			server.stop();
		}
	} finally {
		await browser.close();
	}
}

async function main(): Promise<void> {
	refuseInQuietWindow('The benchmark run');
	const options = parseBenchArgs(process.argv.slice(2));
	const kind =
		options.compare || options.merge
			? 'compare'
			: options.sweep
				? 'sweep'
				: options.jobs
					? 'jobs'
					: 'bench';
	const dir = join(REPO_ROOT, 'target/bench', runName(kind));
	mkdirSync(dir, { recursive: true });
	const report = options.merge
		? judgeComparison(mergeRecords(readRecords(options.merge)), dir, false)
		: await runInBrowser(options, dir);
	writeFileSync(join(dir, 'summary.md'), `${report}\n`);
	console.log(`\n${report}\n\nresults: ${relative(REPO_ROOT, dir)}`);
}

if (import.meta.main) {
	main().catch((e) => {
		console.error(`error: ${(e as Error).message}`);
		process.exit(1);
	});
}
