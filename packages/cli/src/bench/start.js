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
import { START_MARKS } from './marks.js';
import { NETWORKS, PROFILE_NAMES, PROFILES } from './profiles.js';
import { timeStart } from './start-run.js';

/** @import { Environment } from '../browser.js' */
/** @import { StartBudget, StartLimits } from '../assets/budget-file.js' */
/** @import { StartMark } from './marks.js' */
/** @import { ProfileName, StartProfile } from './profiles.js' */
/** @import { StartRun } from './start-run.js' */

/** Cold starts under each profile, by default. */
const RUNS = 3;

/** The profile of a run without `--profile`. */
const DEFAULT_PROFILE = 'phone-20';

const OPTIONS = /** @type {const} */ ({
	page: { type: 'string', default: '/' },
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
and its compression. It prints the median of each mark, and saves every run in a JSON file.

Options:
  --page <path>             The page to open, from the server's root (/)
  --profile <names>         The profiles to time, joined by commas (${DEFAULT_PROFILE}):
${PROFILE_HELP}
  --runs <count>            Cold starts under each profile (${RUNS})
  --budget <file.json>      A budget file whose start section limits the marks, the first frame's
                            pipelines and its bytes. The command exits with 1 when a limit fails
  --config <file>           The project's Vite config file, when Vite would not find it by itself
  --out <file.json>         The JSON file to write (bench-start.json)
  --timeout <seconds>       How long a start may take to its last mark (600)

It times in Chrome for Testing on this computer's GPU, and downloads it on first use. When the CI
variable is set, it times in Playwright's Chromium on SwiftShader. A profile slows this computer's
CPU and network; the GPU stays this computer's own.`;

/**
 * @typedef {object} StartOptions
 * @property {string} page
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
	const { page, out, budget, config, help } = values;
	readPage(page);
	if (!/\.json$/i.test(out)) throw new UsageError(`--out must name a .json file, not "${out}"`);
	if (budget !== undefined && !/\.json$/i.test(budget))
		throw new UsageError(`--budget must name a .json file, not "${budget}"`);
	const runs = values.runs.trim() === '' ? Number.NaN : Number(values.runs);
	if (!(Number.isSafeInteger(runs) && runs >= 1))
		throw new UsageError(`--runs takes a whole number from 1, such as 3, not "${values.runs}"`);
	return {
		page,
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
 * The medians of a profile's runs that drew a first frame: each mark that one of them reached,
 * the pipeline count, and the bytes of the requests that ended before the first frame.
 *
 * @typedef {object} StartMedians
 * @property {number} runs The runs that the medians take.
 * @property {Partial<Record<StartMark, number>>} marks
 * @property {number | null} pipelines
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
 * @property {number | null} value The median, or null when no run reached it.
 * @property {number} max
 * @property {boolean} ok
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
 * The medians of the runs that drew a first frame.
 *
 * @param {readonly StartRun[]} runs
 * @returns {StartMedians}
 */
export function startMedians(runs) {
	const drawn = runs.filter((run) => run.ok);
	/** @type {Partial<Record<StartMark, number>>} */
	const marks = {};
	for (const name of START_MARKS) {
		const value = knownMedian(drawn.map((run) => run.marks[name]));
		if (value !== null) marks[name] = value;
	}
	return {
		runs: drawn.length,
		marks,
		pipelines: knownMedian(drawn.map((run) => run.pipelines)),
		firstFrameBytes: knownMedian(drawn.map((run) => run.totals.beforeFirstFrame?.transferBytes)),
		transferBytes: knownMedian(drawn.map((run) => run.totals.all.transferBytes)),
		decodedBytes: knownMedian(drawn.map((run) => run.totals.all.decodedBytes)),
		requests: knownMedian(drawn.map((run) => run.totals.all.requests)),
	};
}

/**
 * Each limit that a profile's limits set, against the profile's medians.
 *
 * @param {ProfileName} profile
 * @param {StartLimits} limits
 * @param {StartMedians} medians
 * @returns {BudgetCheck[]}
 */
export function budgetChecks(profile, limits, medians) {
	/** @type {[string, number | null, number | undefined][]} */
	const rows = [
		...START_MARKS.map(
			(name) =>
				/** @type {[string, number | null, number | undefined]} */ ([
					`maxMs.${name}`,
					medians.marks[name] ?? null,
					limits.maxMs[name],
				]),
		),
		['maxPipelines', medians.pipelines, limits.maxPipelines],
		['maxFirstFrameBytes', medians.firstFrameBytes, limits.maxFirstFrameBytes],
	];
	return rows.flatMap(([limit, value, max]) =>
		max === undefined ? [] : [{ profile, limit, value, max, ok: value !== null && value <= max }],
	);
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
 * @param {StartRun | undefined} run
 */
function storedListOf(run) {
	const list = run?.pipelineLists.find((stored) => stored.conditions !== null);
	if (!list) return null;
	let where = '';
	try {
		const [, tier, , preset] = JSON.parse(list.conditions ?? 'null') ?? [];
		if (typeof tier === 'string' && typeof preset === 'string') where = `, on ${tier} at ${preset}`;
	} catch {
		// A list whose conditions do not parse still has its counts.
	}
	return `${list.render} render and ${list.compute} compute${where}`;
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
 * The lines of one profile's runs: the median of each mark, the pipelines and the requests.
 *
 * @param {ProfileReport} report
 * @param {string} page
 */
function profileLines({ name, profile, medians, runs }, page) {
	const all = counted(runs.length, 'start');
	const count = medians.runs === runs.length ? all : `${medians.runs} of ${all}`;
	const lines = [`${page} under ${name}, ${profile.label}: ${count}.`];
	const last = runs.findLast((run) => run.ok);
	if (medians.runs > 0 && last) {
		lines.push('Median time of each mark from navigation:');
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
		// The canvas counts the pipelines that the first frame's own work built, and the stored list
		// every pipeline that the start built for it, so the two differ when a warm-up built them before.
		const stored = storedListOf(last);
		lines.push(
			`Pipelines of the first frame: ${medians.pipelines ?? 'none'} on the canvas${stored ? `; the stored list holds ${stored}` : ', and no stored list'}.`,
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
	if (report.budget) {
		lines.push('', `Budget ${report.budget.file}:`);
		for (const check of report.budget.checks) {
			const shown = check.limit.startsWith('maxMs.')
				? (/** @type {number | null} */ v) => (v === null ? 'not reached' : shownMs(v))
				: check.limit === 'maxFirstFrameBytes'
					? (/** @type {number | null} */ v) => (v === null ? 'no first frame' : megabytes(v))
					: (/** @type {number | null} */ v) => (v === null ? 'not on the canvas' : String(v));
			lines.push(
				`${check.ok ? 'PASS' : 'FAIL'}  ${check.limit} under ${check.profile}: ${shown(check.value)}, at most ${shown(check.max)}`,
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
	return `${label}: first frame at ${first === undefined ? 'n/a' : shownMs(first)}, textures resident ${resident === undefined ? 'not yet' : `at ${shownMs(resident)}`}, ${run.pipelines ?? 'no'} pipelines, ${counted(run.totals.all.requests, 'request')}, ${megabytes(run.totals.all.transferBytes)} over the network.`;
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
		`Timing the start of ${page} in a production build: ${counted(options.runs, 'cold start')} under ${profiles.join(', ')}.`,
	);
	const environment = defaultEnvironment();
	/** @type {StartReport} */
	let report;
	let server;
	try {
		server = await startBuildServer({ switches: false, configFile: options.config });
		unbuiltPage(page, server.hasFile);
		const url = new URL(page, server.url).href;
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
		const serverErrors = server.errors.length;
		for (let round = 1; round <= options.runs; round++)
			for (const [index, name] of profiles.entries()) {
				const timed = await timeStart({
					launch,
					url,
					profile: PROFILES[name],
					timeoutMs: options.timeoutMs,
				});
				runs[index]?.push(timed.run);
				for (const error of timed.errors) errors.add(error);
				for (const warning of timed.warnings) warnings.add(warning);
				console.log(runLine(timed.run, `Start ${round} of ${options.runs} under ${name}`));
			}
		for (const error of server.errors.slice(serverErrors)) errors.add(`server error: ${error}`);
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
