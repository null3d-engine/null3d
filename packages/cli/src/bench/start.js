// null3d bench start: times the start of a project's page, from its navigation to the engine's
// first frame and resident textures. It builds the project for production, as it ships, serves
// the build, and loads the page cold, in a new browser with an empty profile for each run, under
// named device and network profiles. It reads the engine's readiness marks from the page's canvas,
// so it needs no hook in the app, and it records every request of the page and its workers. A
// budget file's start section turns the figures into a pass or a fail.
import { resolve } from 'node:path';
import { readOptions, readSeconds, UsageError } from '../args.js';
import { readBudgetFile, startLimits } from '../assets/budget-file.js';
import { defaultEnvironment, launchBrowser } from '../browser.js';
import { median } from '../protocol.js';
import { unbuiltPage } from '../runner.js';
import { startBuildServer } from '../server.js';
import { readPage, writeJson } from '../shot.js';
import { counted, listed, shownPath } from '../text.js';
import { coreLines, measureCore } from './core-size.js';
import { START_MARKS } from './marks.js';
import { NETWORKS, PROFILE_NAMES, PROFILES } from './profiles.js';
import { listConditions, timeStart } from './start-run.js';

/** @import { Environment } from '../browser.js' */
/** @import { StartBudget, StartLimits } from '../assets/budget-file.js' */
/** @import { StartMark } from './marks.js' */
/** @import { ProfileName, StartProfile } from './profiles.js' */
/** @import { StartRun } from './start-run.js' */
/** @import { CoreSize } from './core-size.js' */
/** @import { ShaderText } from './shader-text.js' */

/** Cold starts under each profile, by default. */
const RUNS = 3;

/** The profile of a run without `--profile`. */
const DEFAULT_PROFILE = 'phone-20';

const OPTIONS = /** @type {const} */ ({
	page: { type: 'string', default: '/' },
	url: { type: 'string' },
	profile: { type: 'string', default: DEFAULT_PROFILE },
	runs: { type: 'string', default: String(RUNS) },
	budget: { type: 'string' },
	config: { type: 'string' },
	out: { type: 'string', default: 'bench-start.json' },
	timeout: { type: 'string', default: '600' },
	help: { type: 'boolean', short: 'h', default: false },
});

/** The profiles as the help lists them. */
const PROFILE_HELP = PROFILE_NAMES.map(
	(name) => `                            ${name}: ${PROFILES[name].label}`,
).join('\n');

export const HELP = `Usage: bunx @null3d/cli bench start [options]

Times the start of the project's page, from its navigation to the engine's first frame and resident
textures. It builds the project for production with its own Vite config, as it ships, and serves
the build. Each run loads the page cold, in a new headless browser with an empty profile, under a
named profile of a device and its network. The command reads the engine's readiness marks from the
page's canvas, and records every request of the page and its workers: its bytes, its HTTP protocol
and its compression. It prints the median of each mark over the runs after the first, the first
run apart, since it can build its shaders cold, and saves every run in a JSON file.

Options:
  --page <path>             The page to open, from the server's root (/)
  --url <address>           Time a deployed site at this address, and build nothing. The command then
                            also compares the core's download with Brotli's best level
  --profile <names>         The profiles to time, joined by commas (${DEFAULT_PROFILE}):
${PROFILE_HELP}
  --runs <count>            Cold starts under each profile (${RUNS})
  --budget <file.json>      A budget file whose start section limits the marks, the first frame's
                            pipelines and its bytes. The command exits with 1 when a limit fails
  --config <file>           The project's Vite config file, when Vite would not find it by itself
  --out <file.json>         The JSON file to write (bench-start.json)
  --timeout <seconds>       How long a start may take to its last mark (600)

It times in Chrome for Testing on this computer's GPU, and downloads it on first use. When the CI
variable is set, it times in Playwright's Chromium on SwiftShader. A profile slows the page's thread
and the network. The workers and the GPU run at this computer's own speed.`;

/**
 * @typedef {object} StartOptions
 * @property {string} page
 * @property {string} [url] The deployed page to time in place of a build.
 * @property {ProfileName[]} profiles
 * @property {number} runs
 * @property {string} [budget] The budget file, from the current folder.
 * @property {string} [config] The Vite config file, from the current folder.
 * @property {string} out
 * @property {number} timeoutMs
 * @property {boolean} help
 */

/**
 * The profiles that `--profile` lists. Throws a UsageError for a name that the table lacks, a
 * repeated name and an empty list.
 *
 * @param {string} text
 * @returns {ProfileName[]}
 */
function readProfiles(text) {
	const names = text.split(',');
	if (
		names.every((name) => PROFILE_NAMES.includes(/** @type {ProfileName} */ (name))) &&
		new Set(names).size === names.length
	)
		return /** @type {ProfileName[]} */ (names);
	throw new UsageError(
		`--profile takes profiles from ${PROFILE_NAMES.join(', ')}, joined by commas, such as phone-20,desktop, not "${text}"`,
	);
}

/**
 * The options that `args` gives the command.
 *
 * @param {readonly string[]} args
 * @returns {StartOptions}
 */
export function parseStartArgs(args) {
	const values = readOptions(args, OPTIONS);
	const { page, url, out, budget, config, help } = values;
	readPage(page);
	if (url !== undefined && !/^https?:\/\/[^/]/i.test(url))
		throw new UsageError(`--url takes a whole address, such as https://example.com/, not "${url}"`);
	if (url !== undefined && (config !== undefined || page !== '/'))
		throw new UsageError('--url names the whole page, so it takes no --page and no --config');
	if (!/\.json$/i.test(out)) throw new UsageError(`--out must name a .json file, not "${out}"`);
	if (budget !== undefined && !/\.json$/i.test(budget))
		throw new UsageError(`--budget must name a .json file, not "${budget}"`);
	const runs = values.runs.trim() === '' ? Number.NaN : Number(values.runs);
	if (!(Number.isSafeInteger(runs) && runs >= 1))
		throw new UsageError(`--runs takes a whole number from 1, such as 3, not "${values.runs}"`);
	return {
		page: url ?? page,
		...(url !== undefined && { url }),
		profiles: readProfiles(values.profile),
		runs,
		...(budget !== undefined && { budget }),
		...(config !== undefined && { config }),
		out,
		timeoutMs: readSeconds('--timeout', values.timeout, { above: true }) * 1000,
		help,
	};
}

/**
 * The medians of a profile's runs that drew a first frame, apart from its first run when a later
 * one drew: each mark that one of them reached, the pipeline counts, and the bytes of the requests
 * that ended before the first frame.
 *
 * @typedef {object} StartMedians
 * @property {number} runs The runs that the medians take.
 * @property {boolean} withoutFirst True when the medians leave out the profile's first run.
 * @property {Partial<Record<StartMark, number>>} marks
 * @property {number | null} pipelines The canvas's count.
 * @property {number | null} listedPipelines The stored list's count.
 * @property {number | null} firstFrameWaitMs From the setup's end to the first frame.
 * @property {ShaderText | null} shaderText The last run's.
 * @property {number | null} firstFrameBytes
 * @property {number | null} transferBytes Every request's bytes over the network.
 * @property {number | null} decodedBytes Every request's bytes after decompression.
 * @property {number | null} requests
 */

/**
 * One limit of the budget file against a profile's median.
 *
 * @typedef {object} BudgetCheck
 * @property {ProfileName} profile
 * @property {string} limit The limit, such as `maxMs.first-frame` or `maxPipelines`.
 * @property {number | null} value The median, or null when no run reached it. For `maxPipelines`,
 *   the larger of the canvas's count and the stored list's.
 * @property {number} max
 * @property {boolean} ok
 * @property {{ canvas: number | null, list: number | null }} [pipelines] For `maxPipelines`, the
 *   two counts that the value takes the larger of.
 */

/**
 * The runs under one profile.
 *
 * @typedef {object} ProfileReport
 * @property {ProfileName} name
 * @property {StartProfile} profile
 * @property {import('./profiles.js').NetworkConditions} network
 * @property {StartMedians} medians
 * @property {StartRun[]} runs
 */

/**
 * What the JSON file holds.
 *
 * @typedef {object} StartReport
 * @property {boolean} ok True when every run drew its first frame and every limit passed.
 * @property {string} page
 * @property {Environment} [environment]
 * @property {string} [browser]
 * @property {ProfileReport[]} profiles
 * @property {{ file: string, ok: boolean, checks: BudgetCheck[] }} [budget]
 * @property {CoreSize} [core] For a deployed site, its core's download against Brotli's best level.
 * @property {string} [error] What stopped the command before its runs, such as a failed build.
 * @property {string[]} errors What the pages and the server logged as errors, each once.
 * @property {string[]} warnings What the pages logged as warnings, each once.
 */

/**
 * The median of the values that are known, or null without one.
 *
 * @param {(number | null | undefined)[]} values
 */
function knownMedian(values) {
	const known = /** @type {number[]} */ (values.filter((value) => typeof value === 'number'));
	return known.length > 0 ? median(known) : null;
}

/**
 * How long a run took from the end of the setup to its first frame, or null without both marks.
 *
 * @param {StartRun} run
 */
function firstFrameWait({ marks }) {
	const first = marks['first-frame'];
	const end = marks['setup-end'];
	return first === undefined || end === undefined ? null : first - end;
}

/**
 * The medians of the runs that drew a first frame. The first run can build its shaders cold, where
 * the later ones can take them from the GPU driver's cache, so the medians leave it out when a
 * later run drew.
 *
 * @param {readonly StartRun[]} runs
 * @returns {StartMedians}
 */
export function startMedians(runs) {
	const drawn = runs.filter((run) => run.ok);
	const later = drawn.filter((run) => run !== runs[0]);
	const taken = later.length > 0 ? later : drawn;
	/** @type {Partial<Record<StartMark, number>>} */
	const marks = {};
	for (const name of START_MARKS) {
		const value = knownMedian(taken.map((run) => run.marks[name]));
		if (value !== null) marks[name] = value;
	}
	return {
		runs: taken.length,
		withoutFirst: taken.length < drawn.length,
		marks,
		pipelines: knownMedian(taken.map((run) => run.pipelines)),
		listedPipelines: knownMedian(taken.map((run) => run.listedPipelines)),
		firstFrameWaitMs: knownMedian(taken.map(firstFrameWait)),
		shaderText: taken.at(-1)?.shaderText ?? null,
		firstFrameBytes: knownMedian(taken.map((run) => run.totals.beforeFirstFrame?.transferBytes)),
		transferBytes: knownMedian(taken.map((run) => run.totals.all.transferBytes)),
		decodedBytes: knownMedian(taken.map((run) => run.totals.all.decodedBytes)),
		requests: knownMedian(taken.map((run) => run.totals.all.requests)),
	};
}

/**
 * Each limit that a profile's limits set, against the profile's medians. The pipeline limit judges
 * the larger of the canvas's count and the stored list's, so a count that the engine gets wrong
 * cannot pass it.
 *
 * @param {ProfileName} profile
 * @param {StartLimits} limits
 * @param {StartMedians} medians
 * @returns {BudgetCheck[]}
 */
export function budgetChecks(profile, limits, medians) {
	/** @type {(limit: string, value: number | null, max: number | undefined) => BudgetCheck[]} */
	const check = (limit, value, max) =>
		max === undefined ? [] : [{ profile, limit, value, max, ok: value !== null && value <= max }];
	const { pipelines: canvas, listedPipelines: list } = medians;
	const known = [canvas, list].filter((count) => count !== null);
	return [
		...START_MARKS.flatMap((name) =>
			check(`maxMs.${name}`, medians.marks[name] ?? null, limits.maxMs[name]),
		),
		...check('maxPipelines', known.length > 0 ? Math.max(...known) : null, limits.maxPipelines).map(
			(row) => ({ ...row, pipelines: { canvas, list } }),
		),
		...check('maxFirstFrameBytes', medians.firstFrameBytes, limits.maxFirstFrameBytes),
	];
}

/** Bytes as a summary gives them, such as `2.1 MB`. */
export function megabytes(/** @type {number} */ bytes) {
	return bytes >= 100_000
		? `${(bytes / 1_000_000).toFixed(1)} MB`
		: `${(bytes / 1000).toFixed(1)} KB`;
}

/** Milliseconds as a summary gives them, with one decimal. */
const shownMs = (/** @type {number} */ ms) => `${ms.toFixed(1)} ms`;

/**
 * What a run's stored pipeline list holds, as one text, such as `11 render and 1 compute, on webgpu
 * at low`, or null without a list.
 *
 * @param {StartRun} run
 */
function storedListOf(run) {
	const list =
		run.pipelineLists.find((stored) => stored.render + stored.compute === run.listedPipelines) ??
		run.pipelineLists[0];
	if (!list) return null;
	const where = listConditions(list.conditions);
	return `${list.render} render and ${list.compute} compute${where ? `, on ${where.tier} at ${where.preset}` : ''}`;
}

/**
 * The fault lines of a profile's runs: each run whose canvas counts other pipelines than its stored
 * list. The engine counts the same pipelines in both.
 *
 * @param {ProfileName} name
 * @param {readonly StartRun[]} runs
 */
export function pipelineFaults(name, runs) {
	return runs.flatMap((run, index) =>
		run.pipelinesAgree === false
			? [
					`FAULT  start ${index + 1} under ${name}: the canvas counts ${run.pipelines} pipelines and the stored list ${run.listedPipelines}. The engine counts the same pipelines in both, so report this to null3D.`,
				]
			: [],
	);
}

/**
 * Counts by name, as one text, such as `h2 40, http/1.1 1`.
 *
 * @param {Record<string, number>} counts
 */
const countsText = (counts) =>
	Object.entries(counts)
		.sort((a, b) => b[1] - a[1])
		.map(([name, count]) => `${name} ${count}`)
		.join(', ') || 'none';

/**
 * The line of a start's shader text.
 *
 * @param {ShaderText | null} text
 */
function shaderLines(text) {
	if (!text) return [];
	const parts = [
		...(text.programs > 0
			? [`${counted(text.programs, 'WebGL2 program')} from ${megabytes(text.glslBytes)} of GLSL`]
			: []),
		...(text.modules > 0
			? [
					`${counted(text.modules, 'WebGPU shader module')} from ${megabytes(text.wgslBytes)} of WGSL`,
				]
			: []),
	];
	return parts.length > 0 ? [`Shaders of the whole start: ${parts.join(' and ')}.`] : [];
}

/**
 * The lines of one profile's runs: the median of each mark, the pipelines and the requests.
 *
 * @param {ProfileReport} report
 * @param {string} page
 */
function profileLines({ name, profile, medians, runs }, page) {
	const lines = [`${page} under ${name}, ${profile.label}: ${counted(runs.length, 'start')}.`];
	const last = runs.findLast((run) => run.ok);
	const [first] = runs;
	if (medians.runs > 0 && last) {
		const taken = `${counted(medians.runs, 'start')}${medians.withoutFirst ? ' after the first' : ''}`;
		lines.push(`Median time of each mark from navigation, over ${taken}:`);
		const rows = [...last.order, ...START_MARKS.filter((m) => !last.order.includes(m))].map(
			(mark) => {
				const value = medians.marks[mark];
				return [mark, value === undefined ? 'not reached' : shownMs(value)];
			},
		);
		const names = Math.max(...rows.map(([mark = '']) => mark.length)) + 2;
		const values = Math.max(...rows.map(([, text = '']) => text.length));
		for (const [mark = '', text = ''] of rows)
			lines.push(`  ${mark.padEnd(names)}${text.padStart(values)}`);
		if (medians.withoutFirst && first?.ok) {
			const { marks } = first;
			const step =
				marks['pipelines-ready'] !== undefined && marks['setup-end'] !== undefined
					? `, ${shownMs(marks['pipelines-ready'] - marks['setup-end'])} from the setup's end to its pipelines`
					: '';
			lines.push(
				`The first start, which can build its shaders cold: first frame at ${marks['first-frame'] === undefined ? 'n/a' : shownMs(marks['first-frame'])}${step}.`,
			);
		}
		if (medians.firstFrameWaitMs !== null)
			lines.push(
				`From the setup's end to the first frame: ${shownMs(medians.firstFrameWaitMs)}. A phone takes many times longer to build pipelines than this computer, so time this step on a real one.`,
			);
		const stored = storedListOf(last);
		lines.push(
			`Pipelines of the first frame: ${medians.pipelines ?? 'none'} on the canvas and ${medians.listedPipelines ?? 'none'} in the stored list${stored ? `: ${stored}` : ''}.`,
			...pipelineFaults(name, runs),
			...shaderLines(medians.shaderText),
		);
		const before = last.totals.beforeFirstFrame;
		lines.push(
			`Requests: ${medians.requests}, ${megabytes(medians.transferBytes ?? 0)} over the network and ${megabytes(medians.decodedBytes ?? 0)} after decompression${before ? `; ${megabytes(medians.firstFrameBytes ?? 0)} over the network before the first frame` : ''}.`,
			`Protocols: ${countsText(last.totals.protocols)}. Compression: ${countsText(last.totals.encodings)}.`,
		);
	}
	runs.forEach((run, index) => {
		if (!run.ok) lines.push(`Start ${index + 1} failed: ${run.error}`);
	});
	return lines;
}

/**
 * The summary that the command prints.
 *
 * @param {StartReport} report
 * @param {string} json The JSON file as the summary names it.
 */
export function startSummary(report, json) {
	const lines = report.error
		? [`Timed nothing on ${report.page}: ${report.error}`]
		: report.profiles.flatMap((profile, index) => [
				...(index > 0 ? [''] : []),
				...profileLines(profile, report.page),
			]);
	if (report.core) lines.push('', ...coreLines(report.core));
	if (report.budget) {
		lines.push('', `Budget ${report.budget.file}:`);
		for (const check of report.budget.checks) {
			const shown = check.limit.startsWith('maxMs.')
				? (/** @type {number | null} */ v) => (v === null ? 'not reached' : shownMs(v))
				: check.limit === 'maxFirstFrameBytes'
					? (/** @type {number | null} */ v) => (v === null ? 'no first frame' : megabytes(v))
					: (/** @type {number | null} */ v) => (v === null ? 'not counted' : String(v));
			const counts = check.pipelines
				? ` (${check.pipelines.canvas ?? 'none'} on the canvas, ${check.pipelines.list ?? 'none'} in the stored list)`
				: '';
			lines.push(
				`${check.ok ? 'PASS' : 'FAIL'}  ${check.limit} under ${check.profile}: ${shown(check.value)}${counts}, at most ${shown(check.max)}`,
			);
		}
	}
	lines.push('', `Saved every start's marks and requests in ${json}.`);
	const logged = [...listed(report.errors, 'error'), ...listed(report.warnings, 'warning')];
	lines.push(...(logged.length > 0 ? logged : ['The page logged no errors or warnings.']));
	return lines.join('\n');
}

/**
 * A run's line as the command prints it after the run.
 *
 * @param {StartRun} run
 * @param {string} label
 */
function runLine(run, label) {
	if (!run.ok) return `${label} failed: ${run.error}`;
	const first = run.marks['first-frame'];
	const resident = run.marks['textures-resident'];
	return `${label}: first frame at ${first === undefined ? 'n/a' : shownMs(first)}, textures resident ${resident === undefined ? 'not yet' : `at ${shownMs(resident)}`}, ${run.pipelines ?? 'no'} pipelines on the canvas and ${run.listedPipelines ?? 'none'} in the stored list, ${counted(run.totals.all.requests, 'request')}, ${megabytes(run.totals.all.transferBytes)} over the network.`;
}

/**
 * Runs the command with its arguments, prints its summary, and returns the exit code: 0 when every
 * start drew its first frame and every limit passed, 1 otherwise.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const options = parseStartArgs(args);
	if (options.help) {
		console.log(HELP);
		return 0;
	}
	const budget = options.budget === undefined ? undefined : readBudgetFile(options.budget);
	if (budget && !budget.start)
		throw new UsageError(
			`its budget file ${shownPath(budget.path)} has no start section, so it limits nothing that a start measures`,
		);
	const json = resolve(options.out);
	const { page, profiles } = options;
	console.log(
		`Timing the start of ${page}${options.url ? '' : ' in a production build'}: ${counted(options.runs, 'cold start')} under ${profiles.join(', ')}.`,
	);
	const environment = defaultEnvironment();
	/** @type {StartReport} */
	let report;
	let server;
	try {
		if (!options.url) {
			server = await startBuildServer({ switches: false, configFile: options.config });
			unbuiltPage(page, server.hasFile);
		}
		const url = options.url ?? new URL(page, server?.url).href;
		/** @type {StartRun[][]} */
		const runs = profiles.map(() => []);
		/** @type {Set<string>} */
		const errors = new Set();
		/** @type {Set<string>} */
		const warnings = new Set();
		let browserName = '';
		const launch = async (/** @type {number} */ port) => {
			const browser = await launchBrowser(environment, [`--remote-debugging-port=${port}`]);
			browserName ||= `${environment === 'chrome-real-gpu' ? 'Chrome' : 'Chromium'} ${browser.version()}`;
			return browser;
		};
		const serverErrors = server?.errors.length ?? 0;
		for (let round = 1; round <= options.runs; round++)
			for (const [index, name] of profiles.entries()) {
				const timed = await timeStart({
					launch,
					url,
					profile: PROFILES[name],
					timeoutMs: options.timeoutMs,
					mayReuseShaders: round > 1,
				});
				runs[index]?.push(timed.run);
				for (const error of timed.errors) errors.add(error);
				for (const warning of timed.warnings) warnings.add(warning);
				console.log(runLine(timed.run, `Start ${round} of ${options.runs} under ${name}`));
			}
		for (const error of server?.errors.slice(serverErrors) ?? [])
			errors.add(`server error: ${error}`);
		/** @type {ProfileReport[]} */
		const reports = profiles.map((name, index) => {
			const profile = PROFILES[name];
			return {
				name,
				profile,
				network: NETWORKS[profile.network].conditions,
				medians: startMedians(runs[index] ?? []),
				runs: runs[index] ?? [],
			};
		});
		const drawn = runs.flat().findLast((one) => one.ok);
		const core = options.url && drawn ? await measureCore(drawn.requests) : null;
		const checks = budget?.start
			? reports.flatMap(({ name, medians }) =>
					budgetChecks(name, startLimits(/** @type {StartBudget} */ (budget.start), name), medians),
				)
			: [];
		report = {
			ok: runs.every((list) => list.every((one) => one.ok)) && checks.every((check) => check.ok),
			page,
			environment,
			browser: browserName,
			profiles: reports,
			...(core && { core }),
			...(budget && {
				budget: {
					file: shownPath(budget.path),
					ok: checks.every((check) => check.ok),
					checks,
				},
			}),
			errors: [...errors],
			warnings: [...warnings],
		};
	} catch (error) {
		report = {
			ok: false,
			page,
			profiles: [],
			error: error instanceof Error ? error.message : String(error),
			errors: [],
			warnings: [],
		};
	} finally {
		await server?.close();
	}
	writeJson(json, report);
	console.log(`\n${startSummary(report, shownPath(json))}`);
	return report.ok ? 0 : 1;
}
