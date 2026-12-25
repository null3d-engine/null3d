// The public list of the devices that pass null3D's device tests: the docs page of tested devices
// and the README's short list. Both come from the record of tested devices, so neither names a
// device that the record lacks. A row is on the list when the record has at least one passing run
// for that device and browser or app. A later failing run does not remove the row; the row's date
// and build come from its newest passing run. `device-models.ts` gives each model's kind and first
// sale.
import { DEVICE_MODELS } from './device-models';
import { OUTSIDE_DATE } from './docs-style';
import { generatedFrontMatter, type PageText } from './frontmatter';
import {
	browserName,
	type Check,
	type DeviceRow,
	deviceName,
	modelName,
	type Run,
	tableHead,
	tableRow,
} from './tested-devices';

/**
 * The month that the aim and the age rule count from. Renew it here, and then run
 * `bun tools/tested-devices.ts --readme`.
 */
export const AS_OF = { year: 2026, month: 12 } as const;
/** How old a model may be, in years since its first sale, to count as supported. */
const SUPPORTED_YEARS = 5;

export const DEVICE_PAGE_ID = 'concepts/tested-devices';
const DEVICE_PAGE_URL = `https://null3d.dev/docs/${DEVICE_PAGE_ID}/`;

const MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
] as const;

/** What null3D aims for, in the words that the README and the page share. */
export const aimText = () =>
	`null3D aims to support 90% of the phones, tablets and computers first sold in the last five years (as of ${MONTHS[AS_OF.month - 1]} ${AS_OF.year}).`;

/** What null3D supports, in the owner's words. */
export const SUPPORT_TEXT =
	'We support devices first sold in the last five years and promise that the engine works on them. Some older devices have been tested and work on the paths shown; we do not promise that they work.';

/** Marks a paragraph whose date comes from outside the repository, for the check of the docs' style. */
const OUTSIDE_DATE_NOTE = `<!-- ${OUTSIDE_DATE} -->`;

/** The first month of sale that still counts as supported, as `YYYY-MM`. */
export const oldestSupported = () =>
	`${AS_OF.year - SUPPORTED_YEARS}-${String(AS_OF.month).padStart(2, '0')}`;

/** The test pages whose failure does not touch a game, each with what the list's note says of it. */
export const KNOWN_FAILURES: Readonly<Record<string, string>> = {
	'frame-destroyed-restarts-pipelined':
		'One test page starts the engine many times in frames that it then removes from the page. Safari, and every other browser on iPhones and iPads, can keep the memory of the removed frames, and a later start then fails with [E1109](../errors/E1109.md). A game that starts the engine once in its page does not meet this.',
};

const PATH_ORDER = ['WebGPU', 'compatibility mode', 'WebGL2'] as const;
type PathName = (typeof PATH_ORDER)[number];

/** The newest passing run of a device and browser, or of a device and the native app. */
export interface LastPass {
	row: DeviceRow;
	run: Run;
	/** The day of the run, as `YYYY-MM-DD`. */
	date: string;
	/** The release or "after" release, when the record states one. */
	version?: string;
	commit?: string;
	system: string;
	browser: string;
	/** The GPU paths that passing runs named, or the folder's README fact when none named one. */
	paths: string;
	/** True when no passing run named a path, so `paths` comes from the folder README. */
	pathsFromReadme: boolean;
	where: string;
}

const runDate = (run: Run) => {
	const digits = run.path.match(/\/(\d{4})(\d{2})(\d{2})-[^/]+$/);
	return digits ? digits.slice(1).join('-') : '';
};

/**
 * A Result split into clauses at new lines, sentence ends, semicolons and date-stamped run labels,
 * with link targets removed so a path's periods do not split a clause.
 */
function resultClauses(text: string): string[] {
	return text
		.replace(/\]\([^)]*\)/g, ']')
		.split(
			/\n+|(?<=\.)\s+|;\s*|(?=\b(?:smoke|checks|bench|shadow image tests)\s+\d{4}-\d{2}-\d{2}\b)/i,
		)
		.map((clause) => clause.trim())
		.filter(Boolean);
}

/** Words in a clause that say the run, or a page in it, did not pass. */
const FAILURE_CLAUSE =
	/\b[1-9]\d*\s+failed\b|\bfailed\b|\bended\s+(?:early|after)\b|\bstopped\s+(?:early|after|before)\b|\brefused\b|\bdid\s+not\b|\baborted\b|\brerun\b|\bpassed again\b|\bagain\b|\bnot run\b|\bnot judged\b|\bcrash(?:ed)?\b|\bnot offered\b|\bdoes not offer\b/i;

/** A clause with an explicit pass count, verdict or zero failure. */
const PASS_CLAUSE =
	/\b[1-9]\d*\s+passed\b|\b([1-9]\d*)\s+of\s+\1\b|\ball passed\b|\bnone failed\b|\bno\s+[\w\s-]{0,20}failed\b|\bthe check passed\b|\bpasses on every pull request\b|:\s*pass\b|\bpass\s*$/i;

/** Remove "0 failed", "none failed" and "no ... failed" before looking for failure words. */
const withoutZeroFailures = (clause: string) =>
	clause.replace(/\b(?:0|none)\s+failed\b/gi, '').replace(/\bno\s+[\w\s-]{0,20}failed\b/gi, '');

/** A clause that starts a new date-stamped run entry, such as a plan name, a date and a pass count. */
const RUN_ENTRY = /^(?:[A-Za-z][A-Za-z0-9-]*\s+){0,4}\d{4}-\d{2}-\d{2}\b/;

/**
 * Whether an old run's Result, with no Check line, states a passing run. A clause counts only
 * when it holds an explicit pass and no failure or rerun word; a subset sentence inside a run
 * that failed, such as "Every image test on WebGL2 passed", is not a pass. After a clause that
 * states a failure, only a new date-stamped run entry counts: a citation in the explanation to an
 * earlier pass or another build is not a pass of this run.
 */
export function resultPasses(result: string): boolean {
	let failed = false;
	for (const clause of resultClauses(result)) {
		const clean = withoutZeroFailures(clause);
		if (FAILURE_CLAUSE.test(clean)) {
			failed = true;
			continue;
		}
		if (PASS_CLAUSE.test(clean) && (!failed || RUN_ENTRY.test(clause))) return true;
	}
	return false;
}

/** Paths a run's text names, skipping clauses about paths that were skipped, lacked or failed. */
const NEGATIVE_PATH =
	/\bskip(?:ped|s)?\b|\black(?:s|ed)?\b|\bno webgpu\b|\bno webgl2\b|\bno compatibility\b|\bwithout\b|\brefused\b|\bfail(?:ed|s|ure)?\b|\bnot offered\b|\bnot run\b|\boffers neither\b|\bdoes not\b|\bnot available\b|\bnever\b|\babsent\b|\bmissing\b/i;

function pathsInText(text: string): PathName[] {
	const found = new Set<PathName>();
	for (const clause of resultClauses(text)) {
		const lower = clause.toLowerCase();
		if (NEGATIVE_PATH.test(lower)) continue;
		if (/\ball three (?:gpu )?paths\b/.test(lower)) for (const path of PATH_ORDER) found.add(path);
		if (/\bwebgpu\b/.test(lower)) found.add('WebGPU');
		if (/\bcompatib(?:le|ility)(?: mode)?\b|\bcompat\b/.test(lower))
			found.add('compatibility mode');
		if (/\bwebgl2\b/.test(lower)) found.add('WebGL2');
	}
	return PATH_ORDER.filter((path) => found.has(path));
}

/** Paths in an On line or the folder's GPU paths fact. */
function pathsInFact(value: string): PathName[] {
	const found = new Set<PathName>();
	for (const raw of value.split(/[;,]/)) {
		const clause = raw.trim().toLowerCase();
		if (!clause || /^no\b/.test(clause)) continue;
		if (/\bwebgpu\b/.test(clause)) found.add('WebGPU');
		if (/\bcompatib(?:le|ility)(?: mode)?\b|\bcompat\b/.test(clause))
			found.add('compatibility mode');
		if (/\bwebgl2\b/.test(clause)) found.add('WebGL2');
	}
	return PATH_ORDER.filter((path) => found.has(path));
}

const pathsText = (paths: readonly PathName[]) => paths.join(', ');

/** The model whose first sale and kind the list reads. */
const modelOf = (row: DeviceRow) => DEVICE_MODELS[modelName(row.facts)];

/** Whether a row's runs are runs of the native app, not of a browser. */
const isApp = ({ facts }: DeviceRow) => browserName(facts.Browser) === 'null3D app';

/** A passing run before its display facts are added. */
interface RunPass {
	run: Run;
	/** The runs of the whole check, for their paths. */
	runs: Run[];
	date: string;
	version?: string;
	commit?: string;
	on?: Check['on'];
}

interface CheckWithRun extends Check {
	run: Run;
}

/** The passing whole checks of a row's Check runs, using the record's extent and known-failure rules. */
function passesFromChecks(row: DeviceRow): RunPass[] {
	const checks: CheckWithRun[] = row.runs.flatMap((run) =>
		run.check ? [{ ...run.check, run }] : [],
	);
	const out: RunPass[] = [];
	for (let i = 0; i < checks.length; i++) {
		const check = checks[i] as CheckWithRun;
		const { commit, version, extent } = check;
		if (extent === 'complete' || extent === 'short' || extent === 'part') {
			const failed = new Map<string, string>();
			for (const page of check.failed) failed.set(page, commit);
			const involved = [check.run];
			for (let j = i + 1; j < checks.length; j++) {
				const later = checks[j] as CheckWithRun;
				if (later.commit !== commit) break;
				if (later.extent !== 'again') continue;
				involved.push(later.run);
				for (const page of later.passedAgain) if (failed.get(page) === commit) failed.delete(page);
				for (const page of later.failed) failed.set(page, commit);
			}
			const unknown = [...failed.keys()].filter((page) => !(page in KNOWN_FAILURES));
			if (check.passed > 0 && unknown.length === 0)
				out.push({
					run: check.run,
					runs: involved,
					date: runDate(check.run),
					version,
					commit,
					...(check.on ? { on: check.on } : {}),
				});
		}
		if (extent === 'the rest') {
			let start = -1;
			for (let j = i - 1; j >= 0; j--) {
				const earlier = checks[j] as CheckWithRun;
				if (earlier.commit !== commit) continue;
				if (earlier.extent === 'stopped early' && !earlier.notCounted) {
					start = j;
					break;
				}
			}
			if (start < 0) continue;
			const failed = new Map<string, string>();
			const involved: Run[] = [];
			let passed = 0;
			const apply = (part: CheckWithRun) => {
				involved.push(part.run);
				for (const page of part.passedAgain) if (failed.get(page) === commit) failed.delete(page);
				for (const page of part.failed) failed.set(page, commit);
				if (part.extent === 'stopped early' || part.extent === 'the rest') passed += part.passed;
			};
			for (let j = start; j <= i; j++) {
				const part = checks[j] as CheckWithRun;
				if (part.commit === commit) apply(part);
			}
			for (let j = i + 1; j < checks.length; j++) {
				const later = checks[j] as CheckWithRun;
				if (later.commit !== commit) break;
				if (later.extent === 'again') apply(later);
			}
			const unknown = [...failed.keys()].filter((page) => !(page in KNOWN_FAILURES));
			const first = checks[start] as CheckWithRun;
			if (passed > 0 && unknown.length === 0)
				out.push({
					run: check.run,
					runs: involved,
					date: runDate(check.run),
					version,
					commit,
					...((check.on ?? first.on) ? { on: check.on ?? first.on } : {}),
				});
		}
	}
	return out;
}

/** A version an old run states, when it states one. */
const oldVersion = (run: Run): string | undefined =>
	`${run.plans}\n${run.result}`.match(/\bnull3D ((?:after )?\d+\.\d+\.\d+)/)?.[1];

/** A commit an old run's Plans paragraph states. */
function oldCommit(run: Run): string | undefined {
	if (/earlier-runs\.md$/.test(run.path)) return undefined;
	const patterns = [
		/\(([0-9a-f]{7,40}),/,
		/\bat\s+`?([0-9a-f]{7,40})`?/,
		/\bon main\s+`?([0-9a-f]{7,40})`?/,
		/\bhead\s+`?([0-9a-f]{7,40})`?/,
	];
	for (const pattern of patterns) {
		const match = run.plans.match(pattern);
		if (match?.[1]) return match[1];
	}
	return undefined;
}

/** The runs of a row that pass, from Check lines and from old Result text. */
function runPasses(row: DeviceRow): RunPass[] {
	const old: RunPass[] = row.runs
		.filter((run) => !run.check && resultPasses(run.result))
		.map((run) => ({
			run,
			runs: [run],
			date: runDate(run),
			...(oldVersion(run) ? { version: oldVersion(run) } : {}),
			...(oldCommit(run) ? { commit: oldCommit(run) } : {}),
		}));
	return [...passesFromChecks(row), ...old];
}

/** The OS as the record states it, without a source's name or a later note. */
export function osText(facts: DeviceRow['facts']): string {
	const raw = facts.OS.trim();
	if (!raw) return 'not recorded';
	if (/^user agent says\s+/i.test(raw))
		return `${raw.replace(/^user agent says\s+/i, '')} (user agent)`;
	const first = raw.split(';')[0]?.trim() ?? '';
	return first.replace(/\s*\([^)]*(?:device list|BrowserStack|TestingBot)[^)]*\)/gi, '').trim();
}

/** The browser as the record states it, with the service or descriptive clause removed. */
export function browserText(facts: DeviceRow['facts'], run: Run): string {
	const raw = facts.Browser.trim();
	if (!raw) return 'not recorded';
	if (/^null3D app\b/.test(raw)) return raw;
	const clauses = raw
		.split(';')
		.map((clause) => clause.trim())
		.filter(Boolean);
	let text = clauses[0] ?? raw;
	if (clauses.length > 1) {
		const session = run.result;
		const matched = clauses.find((clause) =>
			/automate\.browserstack\.com|app-automate/.test(session)
				? /browserstack/i.test(clause) && !/testingbot/i.test(clause)
				: /testingbot/i.test(session)
					? /testingbot/i.test(clause) && !/browserstack/i.test(clause)
					: false,
		);
		if (matched) text = matched;
	}
	text = text
		.replace(/\s*\((?:BrowserStack|TestingBot)\)/gi, '')
		.replace(/,\s*(?:which|with a Mac user agent|reporting|from the runs'|earlier runs).*$/i, '')
		.trim();
	if (!/\d/.test(text)) text = `${text} (version not recorded)`;
	return text;
}

/** The place where the run happened, named by service or owner device. */
export function whereText(row: DeviceRow, run: Run): string {
	const where = row.facts.Where;
	const lower = where.toLowerCase();
	if (lower.includes("owner's phone")) return "Owner's phone, over USB";
	if (lower.includes("owner's tablet") || lower.startsWith('on the local network'))
		return "Owner's tablet, over the local network";
	if (lower.includes('browserstack app automate')) return 'BrowserStack App Automate';
	if (lower.includes('testmu')) return 'TestMu AI';
	if (lower.includes('browserstack live') && lower.includes('automate'))
		return 'BrowserStack Live and BrowserStack Automate';
	if (lower.includes('device cloud') && lower.includes('automate'))
		return "BrowserStack's device cloud and BrowserStack Automate";
	if (lower.includes('testingbot') && lower.includes('browserstack')) {
		if (/automate\.browserstack\.com|app-automate/.test(run.result)) return 'BrowserStack Automate';
		if (/testmu|lambda/i.test(run.result)) return 'TestMu AI';
		return 'TestingBot and BrowserStack';
	}
	if (lower.includes('testingbot')) return 'TestingBot';
	if (lower.includes('browserstack')) return 'BrowserStack Automate';
	if (lower.includes('github actions')) return 'CI (GitHub Actions)';
	if (/\ba mac\b/.test(lower)) return 'A Mac';
	return where.trim();
}

/**
 * All passing runs of a row, oldest first. Each carries the paths named by the row's passing runs,
 * or the folder README's paths with `pathsFromReadme` set when no passing run named one.
 */
export function passingRuns(row: DeviceRow): LastPass[] {
	const passes = runPasses(row);
	const named = new Set<PathName>();
	for (const pass of passes)
		for (const run of pass.runs) {
			if (run.check?.on) for (const path of pathsInFact(run.check.on.paths)) named.add(path);
			for (const path of pathsInText(`${run.plans}\n${run.result}`)) named.add(path);
		}
	const readmePaths = pathsInFact(row.facts['GPU paths']);
	const fromReadme = named.size === 0;
	const paths = fromReadme
		? readmePaths
		: PATH_ORDER.filter(
				(path) => named.has(path) && (readmePaths.length === 0 || readmePaths.includes(path)),
			);
	const pathsValue = paths.length ? pathsText(paths) : 'not recorded';
	return passes
		.map((pass) => ({
			row,
			run: pass.run,
			date: pass.date,
			...(pass.version !== undefined ? { version: pass.version } : {}),
			...(pass.commit !== undefined ? { commit: pass.commit } : {}),
			system: pass.on?.system ?? osText(row.facts),
			browser: pass.on?.browser ?? browserText(row.facts, pass.run),
			paths: pathsValue,
			pathsFromReadme: fromReadme && paths.length > 0,
			where: whereText(row, pass.run),
		}))
		.sort((a, b) => a.run.path.localeCompare(b.run.path));
}

/** The newest passing run of a device and browser, or of a device and the native app. */
export function lastPass(row: DeviceRow): LastPass | undefined {
	return passingRuns(row).at(-1);
}

const KINDS = [
	['phone', 'Phones'],
	['tablet', 'Tablets'],
] as const;

const monthText = (month: string) => {
	const [year = '', number = ''] = month.split('-');
	return `${MONTHS[Number(number) - 1]} ${year}`;
};

const dayText = (date: string) => `${Number(date.slice(8))} ${monthText(date.slice(0, 7))}`;

const COLUMNS_BROWSER = [
	'Device',
	'System',
	'Browser',
	'GPU paths',
	'Last passed',
	'null3D',
	'Where it ran',
] as const;

const COLUMNS_APP = [
	'Device',
	'System',
	'GPU paths',
	'Last passed',
	'null3D',
	'Where it ran',
] as const;

type BrowserColumn = (typeof COLUMNS_BROWSER)[number];

const null3DText = ({ version, commit }: Pick<LastPass, 'version' | 'commit'>) => {
	if (version !== undefined) {
		const shown = version === '0.0.0' ? 'before 0.1' : version;
		return commit ? `${shown} (\`${commit}\`)` : shown;
	}
	return commit ? `not recorded (commit \`${commit}\`)` : 'not recorded';
};

const cellsOf = (pass: LastPass): Record<BrowserColumn, string> => ({
	Device: deviceName(pass.row.facts.Device),
	System: pass.system,
	Browser: pass.browser,
	'GPU paths': `${pass.paths}${pass.pathsFromReadme ? '*' : ''}`,
	'Last passed': dayText(pass.date),
	null3D: null3DText(pass),
	'Where it ran': pass.where,
});

const byDevice = (a: LastPass, b: LastPass) =>
	deviceName(a.row.facts.Device).localeCompare(deviceName(b.row.facts.Device), 'en', {
		numeric: true,
	}) || a.browser.localeCompare(b.browser, 'en', { numeric: true });

/** One table of each kind of device, under headings of `level`. */
function kindTables<Column extends BrowserColumn>(
	passes: readonly LastPass[],
	level: string,
	columns: readonly Column[],
): string {
	return KINDS.flatMap(([kind, heading]) => {
		const own = passes.filter(({ row }) => modelOf(row)?.kind === kind).sort(byDevice);
		const [first] = own;
		if (!first) return [];
		const lines = own.map((pass) => {
			const cells = cellsOf(pass);
			return tableRow(columns.map((column) => cells[column]));
		});
		return [`${level} ${heading}\n\n${tableHead(columns)}\n${lines.join('\n')}`];
	}).join('\n\n');
}

/** The passes of the record, in browsers and in the native app, for phones and tablets. */
function splitPasses(rows: readonly DeviceRow[]) {
	const devices = rows.filter((row) => {
		const kind = modelOf(row)?.kind;
		return kind === 'phone' || kind === 'tablet';
	});
	const passes = devices.flatMap((row) => lastPass(row) ?? []);
	return {
		browser: passes.filter(({ row }) => !isApp(row)),
		app: passes.filter(({ row }) => isApp(row)),
	};
}

/** The models in the list that are older than the five-year support promise. */
function olderNames(passes: readonly LastPass[]): string[] {
	const names = new Set<string>();
	for (const { row } of passes) {
		const sold = modelOf(row)?.firstSold;
		if (sold !== undefined && sold < oldestSupported()) names.add(deviceName(row.facts.Device));
	}
	return [...names].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

/** The docs page of tested devices. */
export function devicePage(rows: readonly DeviceRow[], text: PageText): string {
	const { browser, app } = splitPasses(rows);
	const older = olderNames([...browser, ...app]);
	const sections = [
		`# ${text.title}

> null3D's device tests pass on these phones and tablets, in the browser or native app that each row names. The tests run on the device itself, not in an emulator.

${aimText()} That is an aim, and nobody has measured the share yet. ${OUTSIDE_DATE_NOTE}

${SUPPORT_TEXT} The age counts from the model's first sale in any country; the five-year promise covers models first sold in ${monthText(oldestSupported())} or later. The list gives every tested model with a recorded passing run, older ones included. ${OUTSIDE_DATE_NOTE}

We choose the next device to test by its share of the market: its brand, its GPU family and its system version. A device that is not in these lists is not tested. That does not mean that it fails.`,
		`## What the list says

A row is here when the record has at least one passing run for that device and browser or app. A later failing, refused or unfinished run does not remove the row. "Last passed" gives the date of the newest passing run, and "null3D" gives the build that run states; an old run with no recorded build says "not recorded". In a browser, a passing run must pass its pages with no failure, except a known failure of the test page's own machinery: the page that starts and stops engines in frames that it removes, which Safari and the other browsers on iPhones and iPads refuse once their memory of removed frames runs out. A game that starts the engine once does not meet that page. A short, part or focused plan counts when it ran engine pages and they passed; an "again" rerun of failed pages alone does not count.

The GPU paths column lists the paths that passing runs named. An asterisk marks a cell whose paths come only from the folder's record of what the device offers, because no passing run named a path.

The native app rows come from a check of the small CI sketch: the sketch starts and draws its first picture, and the picture passes the limits for a phone with no reference. A row there says what the engine did on the phone. It says nothing about a game such as Creek, whose memory and speed are the game's own runs.

The list says nothing about speed, because the test scenes are small. [Phones](../guides/phones.md) shows how to build a scene that runs well on a phone.`,
		`## In a browser\n\n${kindTables(browser, '###', COLUMNS_BROWSER)}`,
		...(app.length ? [`## In the native app\n\n${kindTables(app, '###', COLUMNS_APP)}`] : []),
		...(older.length
			? [
					`## Older tested devices\n\n${older.join(', ')} ${older.length === 1 ? 'is' : 'are'} older than five years. The engine passed the tests shown on ${older.length === 1 ? 'it' : 'them'}, but the five-year support promise does not cover ${older.length === 1 ? 'it' : 'them'}.`,
				]
			: []),
	];
	return `${generatedFrontMatter(DEVICE_PAGE_ID, text.title, text.summary)}\n${sections.join('\n\n')}\n`;
}

const README_START =
	'<!-- tested devices: bun tools/tested-devices.ts --readme writes this part -->';
const README_END = '<!-- end of tested devices -->';

/**
 * The README's part about tested devices: the aim, and the names of the devices that passed, each
 * with the browser in which it passed or as a native app row.
 */
export function readmePart(rows: readonly DeviceRow[]): string {
	const { browser, app } = splitPasses(rows);
	const sorted = (values: Iterable<string>) =>
		[...new Set(values)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
	const lists = KINDS.flatMap(([kind, heading]) => {
		const own = browser.filter(({ row }) => modelOf(row)?.kind === kind).sort(byDevice);
		const entries = own.map(
			(pass) =>
				`${deviceName(pass.row.facts.Device)} (${browserName(pass.browser) || 'an unknown browser'})`,
		);
		return entries.length ? [`- **${heading}:** ${entries.join(', ')}.`] : [];
	});
	const appNames = sorted(app.map(({ row }) => deviceName(row.facts.Device)));
	if (appNames.length) lists.push(`- **Native app:** ${appNames.join(', ')}.`);
	const older = olderNames([...browser, ...app]);
	const olderLine = older.length
		? `\n\n${older.join(', ')} ${older.length === 1 ? 'is' : 'are'} older than five years: the tests passed, but the five-year promise does not cover ${older.length === 1 ? 'it' : 'them'}.`
		: '';
	return `${README_START}

${aimText()} ${SUPPORT_TEXT} ${OUTSIDE_DATE_NOTE}

The engine's device tests pass on these real devices, in the listed browsers or in the native app:

${lists.join('\n')}${olderLine}

[Tested devices](${DEVICE_PAGE_URL}) gives the system, the browser version, the GPU paths, the date, the version and where each ran.

${README_END}`;
}

/** The README with its part about tested devices written again, or undefined when it has none. */
export function withReadmePart(readme: string, rows: readonly DeviceRow[]): string | undefined {
	const start = readme.indexOf(README_START);
	const end = readme.indexOf(README_END);
	if (start === -1 || end < start) return undefined;
	return readme.slice(0, start) + readmePart(rows) + readme.slice(end + README_END.length);
}

/** What is wrong with the README's part about tested devices. */
export function readmePartProblems(readme: string, rows: readonly DeviceRow[]): string[] {
	const written = withReadmePart(readme, rows);
	if (written === readme) return [];
	return [
		written === undefined
			? `README.md: it lacks the part between "${README_START}" and "${README_END}"`
			: 'README.md: its tested devices differ from the record; run bun tools/tested-devices.ts --readme',
	];
}
