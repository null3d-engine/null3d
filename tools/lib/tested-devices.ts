// The record of tested devices. Each device and browser has a folder in `.dev/tested-devices/`:
// its README holds the facts and the known issues, and each other file holds one run. A run is a
// new file, so pull requests that record runs do not edit the same lines. The docs generator makes
// a page of tables of the facts and the known issues from the folders, which git does not keep, and
// `bun run devices:record` prints every run's plans and results as well.
import { posix } from 'node:path';
import { labelledParagraph } from './decisions';
import { DEVICE_MODELS } from './device-models';
import { readIfExists, walkFiles } from './files';

export const RECORD_DIR = '.dev/tested-devices';
export const RECORD_PAGE = '.dev/tested-devices.md';
/** The generated page of tables, beside the written page, so the tables' links read the same. */
export const RECORD_TABLES_PAGE = '.dev/tested-device-tables.md';

/** The facts of a device and browser, in the order of the README's list and the table's columns. */
export const FACTS = ['Device', 'OS', 'Browser', 'GPU', 'GPU paths', 'Where'] as const;
export type Facts = Record<(typeof FACTS)[number], string>;

/** The columns of the full record: the facts, then the runs' plans and results and the issues. */
export const FULL_COLUMNS = [...FACTS, 'Plans', 'Result', 'Known issues'] as const;

const ISSUES_HEADING = '## Known issues';
/** A folder's name: lowercase words joined by hyphens. */
const FOLDER_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A run file's name: the run's date as eight digits, then lowercase words joined by hyphens. */
const RUN_NAME = /^\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

/**
 * How much of its plan a run covers: the whole plan, a short selection that still checks the whole
 * device, the plan's start only, the rest after such a start, pages that failed before, or a part
 * that checks one change and not the device.
 */
const EXTENTS = ['complete', 'short', 'stopped early', 'the rest', 'again', 'part'] as const;

/** What a run checked: the build, the pages with their results, and what it ran on. */
export interface Check {
	commit: string;
	/** The release that the build equals, or "after" and the release that it follows. */
	version: string;
	extent: (typeof EXTENTS)[number];
	/** The number of pages that passed, and of pages that the device's GPU paths left out. */
	passed: number;
	skipped: number;
	failed: string[];
	/** The pages that failed in an earlier run of the same build and passed in this one. */
	passedAgain: string[];
	/** True for a run that stopped and left no counts, whose numbers here are then 0. */
	notCounted?: boolean;
	/** The system, the browser with its version, and the GPU paths that the run found. */
	on?: { system: string; browser: string; paths: string };
}

export interface Run {
	path: string;
	/** The plans that ran, with their dates and commits. */
	plans: string;
	result: string;
	/** What the run says about the whole device, when it checked more than one change. */
	check?: Check;
}

export interface DeviceRow {
	/** The folder's repository path. */
	folder: string;
	facts: Facts;
	/** The memory of the device that ran, or the sizes that the model is sold with. */
	memory: string;
	/** The known issues, one paragraph each. */
	issues: string[];
	/** The runs, oldest first. */
	runs: Run[];
}

/** A Markdown block's paragraphs, each joined onto one line. */
const paragraphs = (text: string) =>
	text
		.split(/\n\s*\n/)
		.map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
		.filter(Boolean);

/**
 * Rewrites the relative links in `text`, written in a file in `fromDir`, so they resolve from a
 * file in `toDir`. Full URLs and links to a heading of the same file stay as they are.
 */
export function rebaseLinks(text: string, fromDir: string, toDir: string): string {
	if (fromDir === toDir) return text;
	return text.replace(/(\]\()([^()\s]+)(\))/g, (whole, open: string, target: string, close) => {
		if (/^[a-z]+:/.test(target) || target.startsWith('#')) return whole;
		const hash = target.indexOf('#');
		const path = hash === -1 ? target : target.slice(0, hash);
		const anchor = hash === -1 ? '' : target.slice(hash);
		const slash = path.endsWith('/') ? '/' : '';
		const moved = posix.relative(toDir, posix.normalize(posix.join(fromDir, path))) || '.';
		return `${open}${moved}${slash}${anchor}${close}`;
	});
}

/**
 * Text with each sentence on a line of its own, for a file that people read and diff. A break
 * goes only where one space follows a full stop outside brackets and code, so joining the lines
 * with a space gives the text back. `atSemicolons` breaks after semicolons too, for a list of
 * plans. No line starts with a Markdown marker.
 */
export function sentenceLines(text: string, atSemicolons = false): string {
	const startsSentence = /[A-Za-z0-9`]/y;
	const startsMarker = /(?:\d+[.)]|[-*+#>|])(?:\s|$)/y;
	const at = (pattern: RegExp, index: number) => {
		pattern.lastIndex = index;
		return pattern.test(text);
	};
	let out = '';
	let depth = 0;
	let code = false;
	for (let i = 0; i < text.length; i++) {
		const char = text[i] as string;
		if (char === '`') code = !code;
		else if (!code && (char === '(' || char === '[')) depth++;
		else if (!code && (char === ')' || char === ']')) depth = Math.max(0, depth - 1);
		const breaks =
			!code &&
			depth === 0 &&
			(char === '.' || (atSemicolons && char === ';')) &&
			text[i + 1] === ' ' &&
			at(startsSentence, i + 2) &&
			!at(startsMarker, i + 2);
		out += char;
		if (breaks) {
			out += '\n';
			i++;
		}
	}
	return out;
}

/** The README of a device and browser's folder: a title, the facts, and the known issues. */
export function readmeText(
	title: string,
	facts: Facts,
	issues: readonly string[],
	memory = '',
): string {
	const line = (name: string, value: string) => `- ${name}:${value ? ` ${value}` : ''}`;
	const list = [...FACTS.map((fact) => line(fact, facts[fact])), line('Memory', memory)];
	const issueText = issues.length
		? issues.map((issue) => sentenceLines(issue)).join('\n\n')
		: 'None recorded.';
	return `# ${title}\n\n${list.join('\n')}\n\n${ISSUES_HEADING}\n\n${issueText}\n`;
}

/** A run file: the plans that ran, what it says about the whole device, then the result. */
export const runText = (plans: string, result: string, check?: Check) =>
	[
		`Plans: ${sentenceLines(plans, true)}`,
		...(check ? [checkText(check)] : []),
		`Result: ${sentenceLines(result)}\n`,
	].join('\n\n');

/**
 * The device's name: its facts up to the first comma outside brackets. It keeps notes in brackets,
 * such as a model number, but not a source's name, such as "BrowserStack's device list".
 */
export function deviceName(device: string): string {
	let depth = 0;
	let end = device.length;
	for (let i = 0; i < device.length; i++) {
		const char = device[i];
		if (char === '(') depth++;
		else if (char === ')') depth--;
		else if (char === ',' && depth === 0) {
			end = i;
			break;
		}
	}
	return device.slice(0, end).replace(/\s*\([^)]*'s\b[^)]*\)/g, '');
}

/** The browser's name without its version or notes, such as "Chrome on iOS" or "Samsung Internet". */
export const browserName = (browser: string) =>
	browser.startsWith('null3D app')
		? 'null3D app'
		: (browser.match(/^[^,(.]*?(?=\s+\d|[,(.]|$)/)?.[0]?.trim() ?? '');

/** The name that `DEVICE_MODELS` knows a device by: its name without the maker's code, such as "(SM-S921B)". */
export const modelName = (facts: Facts) =>
	deviceName(facts.Device).replace(/\s*\((?=[^)]*\d)(?=[^)]*[A-Z])[A-Z0-9]+(?:-[A-Z0-9]+)*\)/g, '');

/** A folder's title, such as "Pixel 9 in Chrome". */
export const rowTitle = (facts: Facts) =>
	`${deviceName(facts.Device)} in ${browserName(facts.Browser) || 'an unknown browser'}`;

/**
 * A folder name for a device and browser that `taken` lacks, from the device's name and the
 * browser's. It adds the browser's major version when the name is taken.
 */
export function folderName(facts: Facts, taken: ReadonlySet<string>): string {
	const slug = `${deviceName(facts.Device)} ${browserName(facts.Browser)}`
		.replaceAll("'s", '')
		.replaceAll('+', ' plus')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '');
	const major = facts.Browser.match(/\d+/)?.[0];
	for (const name of [slug, major ? `${slug}-${major}` : slug]) if (!taken.has(name)) return name;
	let n = 2;
	while (taken.has(`${slug}-${n}`)) n++;
	return `${slug}-${n}`;
}

/** The record's files under `root`, as repository path to text. */
export function recordFiles(root: string): Map<string, string> {
	return new Map(
		walkFiles(root, RECORD_DIR, (p) => p.endsWith('.md')).map((path) => [
			path,
			readIfExists(root, path) ?? '',
		]),
	);
}

/** One README's facts and issues, and what keeps it from being read. */
function readReadme(
	path: string,
	text: string,
): { facts: Facts; memory: string; issues: string[]; problems: string[] } {
	const problems: string[] = [];
	if (!/^# \S/.test(text))
		problems.push(`${path}: start the file with a title line, "# <device> in <browser>"`);
	const line = (name: string) => {
		const match = text.match(new RegExp(`^- ${name}:(?: (.*))?$`, 'm'));
		if (!match) problems.push(`${path}: add the line "- ${name}: <text>", empty when nobody knows`);
		return match?.[1]?.trim() ?? '';
	};
	const facts = Object.fromEntries(FACTS.map((fact) => [fact, line(fact)])) as Facts;
	const memory = line('Memory');
	if (!(modelName(facts) in DEVICE_MODELS))
		problems.push(
			`${path}: add "${modelName(facts)}" to tools/lib/device-models.ts, with its source`,
		);
	const at = text.indexOf(`\n${ISSUES_HEADING}\n`);
	if (at === -1)
		problems.push(
			`${path}: add a "${ISSUES_HEADING}" section, with "None recorded." when there are none`,
		);
	const issues = at === -1 ? [] : paragraphs(text.slice(at + ISSUES_HEADING.length + 2));
	return { facts, memory, issues: issues.join(' ') === 'None recorded.' ? [] : issues, problems };
}

/** The page names in one line of a run file, each in code marks. */
const pageNames = (text: string, label: string) =>
	[...(text.match(new RegExp(`^${label}: (.*)$`, 'm'))?.[1] ?? '').matchAll(/`([^`]+)`/g)].map(
		(match) => match[1] as string,
	);

/** The lines of a run file that say what the run checked, from "Check: abc123def, null3D 0.3.2" on. */
export function checkText(check: Check): string {
	const { commit, version, extent, passed, skipped, failed, passedAgain, on } = check;
	const list = (label: string, pages: readonly string[]) =>
		pages.length ? [`${label}: ${pages.map((page) => `\`${page}\``).join(', ')}`] : [];
	const counts = check.notCounted
		? NOT_COUNTED
		: `${passed} passed, ${skipped} skipped, ${failed.length} failed`;
	return [
		`Check: ${commit}, null3D ${version}, ${extent}, ${counts}`,
		...(on ? [`On: ${on.system}; ${on.browser}; ${on.paths}`] : []),
		...list('Failed', failed),
		...list('Passed again', passedAgain),
	].join('\n');
}

/** Stands for the counts of a run that stopped and left none. */
const NOT_COUNTED = 'counts not recorded';

/** The plans that check a whole device, by the end of the run file's name. */
const CHECKS_DEVICE = /-(?:smoke|devices|checks)\.md$/;
/** The first day whose runs must say what they checked, as the file names give it. */
const CHECK_NEEDED_FROM = '20261201';

/** The fewest pages that a complete or a short check holds. A run of fewer pages checks a part. */
const FEWEST_PAGES = 25;
/** The fewest pages that a whole run of the native app holds: its start and its picture. */
const FEWEST_APP_PAGES = 2;

/**
 * What a run says about the whole device. It needs a "Check:" line when its plan checks a device,
 * so a run that failed cannot hide behind an older one that passed. `checkedBefore` tells that an
 * older run of the device has the line. The counts must be those of the result's text and of the
 * named pages.
 */
function readCheck(
	path: string,
	text: string,
	result: string,
	checkedBefore: boolean,
): { check?: Check; problem?: string } {
	const line = text.match(/^Check: (.*)$/m)?.[1];
	const stopped = line?.match(
		/^([0-9a-f]{7,40}), null3D ((?:after )?\d+\.\d+\.\d+), stopped early, counts not recorded$/,
	);
	if (stopped) {
		const [, commit = '', version = ''] = stopped;
		const counts = { passed: 0, skipped: 0, failed: [], passedAgain: [], notCounted: true };
		return { check: { commit, version, extent: 'stopped early', ...counts } };
	}
	if (line === undefined) {
		const needed =
			CHECKS_DEVICE.test(path) && (checkedBefore || posix.basename(path) >= CHECK_NEEDED_FROM);
		return needed
			? {
					problem:
						'add a "Check:" line: the commit, the version, how much of the plan ran, and the counts',
				}
			: {};
	}
	const [, commit = '', version = '', said, ...counts] =
		line.match(
			/^([0-9a-f]{7,40}), null3D ((?:after )?\d+\.\d+\.\d+), ([a-z ]+), (\d+) passed, (\d+) skipped, (\d+) failed$/,
		) ?? [];
	const extent = EXTENTS.find((name) => name === said);
	if (!extent)
		return {
			problem: `write its Check line as "Check: <commit>, null3D <version, or "after" and the release before it>, <${EXTENTS.join(' | ')}>, N passed, N skipped, N failed"`,
		};
	const [passed = 0, skipped = 0, failedCount = 0] = counts.map(Number);
	const failed = pageNames(text, 'Failed');
	if (failed.length !== failedCount)
		return {
			problem: `its Check line counts ${failedCount} failed pages, and its "Failed:" line names ${failed.length}`,
		};
	const inText = result.match(/(\d+) passed(?:, (\d+) skipped)?, (\d+) failed/);
	if (
		inText &&
		[passed, skipped, failedCount].some((count, i) => count !== Number(inText[i + 1] ?? 0))
	)
		return { problem: `its Check line differs from its result, "${inText[0]}"` };
	const whole = extent === 'complete' || extent === 'short';
	const [, system, browser, paths] = text.match(/^On: ([^;\n]+); ([^;\n]+); ([^;\n]+)$/m) ?? [];
	const on = system && browser && paths ? { system, browser, paths } : undefined;
	if (!on && (whole || extent === 'the rest'))
		return { problem: 'add the line "On: <system>; <browser and version>; <GPU paths>"' };
	const app = browser !== undefined && browserName(browser) === 'null3D app';
	const fewest = app ? FEWEST_APP_PAGES : FEWEST_PAGES;
	if (whole && passed + failedCount < fewest)
		return { problem: `a check of ${passed + failedCount} pages is a part, not ${extent}` };
	return {
		check: {
			commit,
			version,
			extent,
			passed,
			skipped,
			failed,
			passedAgain: pageNames(text, 'Passed again'),
			...(on ? { on } : {}),
		},
	};
}

/**
 * The rows of the record among `files` (repository path to text), in the page's order, and every
 * problem that keeps a file out: a folder without a README, a name that breaks the rules, and a
 * README or run that lacks one of its parts.
 */
export function readRecord(files: ReadonlyMap<string, string>): {
	rows: DeviceRow[];
	problems: string[];
} {
	const problems: string[] = [];
	const folders = new Map<string, { readme?: string; runs: [string, string][] }>();
	for (const [path, text] of files) {
		const rel = posix.relative(RECORD_DIR, path).split('/');
		if (rel.length !== 2) {
			problems.push(`${path}: put each file in the folder of its device and browser`);
			continue;
		}
		const [folder, name] = rel as [string, string];
		if (!FOLDER_NAME.test(folder)) {
			problems.push(`${path}: name the folder in lowercase words joined by hyphens`);
			continue;
		}
		const entry = folders.get(folder) ?? { runs: [] };
		folders.set(folder, entry);
		if (name === 'README.md') entry.readme = text;
		else if (RUN_NAME.test(name)) entry.runs.push([path, text]);
		else
			problems.push(
				`${path}: name a run file <date as YYYYMMDD>-<plan>.md, in lowercase, such as the run's name`,
			);
	}
	const rows: DeviceRow[] = [];
	for (const [name, { readme, runs }] of folders) {
		const folder = posix.join(RECORD_DIR, name);
		if (readme === undefined) {
			problems.push(`${folder}: add a README.md with the device's facts and known issues`);
			continue;
		}
		const read = readReadme(posix.join(folder, 'README.md'), readme);
		problems.push(...read.problems);
		const row: DeviceRow = {
			folder,
			facts: read.facts,
			memory: read.memory,
			issues: read.issues,
			runs: [],
		};
		for (const [path, text] of runs.sort(([a], [b]) => a.localeCompare(b))) {
			const plans = labelledParagraph(text, 'Plans');
			// The result runs to the end of the file, so a long one may take several paragraphs.
			const resultAt = text.search(/^Result: /m);
			const result = resultAt === -1 ? '' : paragraphs(text.slice(resultAt + 8)).join(' ');
			if (!plans)
				problems.push(`${path}: add a "Plans:" paragraph: the plans that ran, with their dates`);
			if (!result) problems.push(`${path}: add a "Result:" paragraph under the plans`);
			const { check, problem } = readCheck(
				path,
				text,
				result,
				row.runs.some((run) => run.check),
			);
			if (problem) problems.push(`${path}: ${problem}`);
			row.runs.push({ path, plans, result, ...(check ? { check } : {}) });
		}
		if (row.runs.length === 0) problems.push(`${folder}: add a file for each run`);
		rows.push(row);
	}
	rows.sort(
		(a, b) =>
			GROUPS.indexOf(groupOf(a)) - GROUPS.indexOf(groupOf(b)) || a.folder.localeCompare(b.folder),
	);
	return { rows, problems };
}

/** The page's sections, each for one kind of place where devices run. */
const GROUPS = ["The owner's devices", 'Device clouds', "CI's machines"] as const;

function groupOf({ facts }: DeviceRow): (typeof GROUPS)[number] {
	if (/\bowner's\b/i.test(facts.Where)) return GROUPS[0];
	if (/\bGitHub Actions\b/.test(facts.Where)) return GROUPS[2];
	return GROUPS[1];
}

/** A table cell's text, with the pipes that would end the cell escaped. */
const cell = (text: string) => text.replaceAll('|', '\\|');

/** A Markdown table row, with an empty cell left as one space. */
export const tableRow = (cells: readonly string[]) =>
	`|${cells.map((text) => (text ? ` ${cell(text)} ` : ' ')).join('|')}|`;

export const tableHead = (columns: readonly string[]) =>
	[`| ${columns.join(' | ')} |`, `| ${columns.map(() => '---').join(' | ')} |`].join('\n');

/** A row's text, with its links rebased from the file that holds it onto the page's folder. */
const onPage = (text: string, from: string) =>
	rebaseLinks(text, posix.dirname(from), posix.dirname(RECORD_PAGE));

const factCells = (row: DeviceRow) =>
	FACTS.map((fact) => onPage(row.facts[fact], posix.join(row.folder, 'README.md')));

const issueCell = (row: DeviceRow) =>
	onPage(row.issues.join(' '), posix.join(row.folder, 'README.md'));

/** A table of each group's devices, with links to their runs. */
export function recordTables(rows: readonly DeviceRow[]): string {
	const byGroup = Map.groupBy(rows, groupOf);
	return GROUPS.filter((group) => byGroup.has(group))
		.map((group) => {
			const lines = (byGroup.get(group) ?? []).map((row) =>
				tableRow([
					...factCells(row),
					issueCell(row),
					`[Runs](${posix.relative(posix.dirname(RECORD_PAGE), row.folder)}/)`,
				]),
			);
			return `## ${group}\n\n${tableHead([...FACTS, 'Known issues', 'Runs'])}\n${lines.join('\n')}`;
		})
		.join('\n\n');
}

/** The generated page of the record's tables. */
export function recordTablesPage(rows: readonly DeviceRow[]): string {
	return `# Tested device tables

The docs generator writes these tables from the README of each folder in [\`tested-devices/\`](tested-devices/). Each row links to its folder of runs. [Tested devices](tested-devices.md) says how to record a run.

${recordTables(rows)}
`;
}

/** The full record as one table, as on the page before the split: each row's plans and results joined. */
export function fullRecord(rows: readonly DeviceRow[]): string {
	const lines = rows.map((row) =>
		tableRow([
			...factCells(row),
			row.runs.map((run) => onPage(run.plans, run.path)).join('; '),
			row.runs.map((run) => onPage(run.result, run.path)).join(' '),
			issueCell(row),
		]),
	);
	return `${tableHead(FULL_COLUMNS)}\n${lines.join('\n')}`;
}

/** The cells of each row of the first table in `markdown` whose header names the full columns. */
export function tableRows(markdown: string): string[][] {
	const lines = markdown.split('\n');
	const head = lines.indexOf(tableHead(FULL_COLUMNS).split('\n')[0] as string);
	if (head === -1) return [];
	const rows: string[][] = [];
	for (const line of lines.slice(head + 2)) {
		if (!line.startsWith('|')) break;
		rows.push(
			line
				.slice(1, -1)
				.split(/(?<!\\)\|/)
				.map((text) => text.trim().replaceAll('\\|', '|')),
		);
	}
	return rows;
}

/** The facts among a full row's cells. */
export const factsOf = (cells: readonly string[]): Facts =>
	Object.fromEntries(FACTS.map((fact, i) => [fact, cells[i] ?? ''])) as Facts;

/**
 * The files of a new folder for one row of the full record: its README and one run file that
 * holds the row's plans and results. Links move from the page's folder into the new files'.
 */
export function rowFiles(
	cells: readonly string[],
	runName: string,
	taken: ReadonlySet<string>,
): Map<string, string> {
	const [plans = '', result = '', issues = ''] = cells.slice(FACTS.length);
	const pageDir = posix.dirname(RECORD_PAGE);
	const facts = factsOf(cells);
	const folder = posix.join(RECORD_DIR, folderName(facts, taken));
	const move = (text: string) => rebaseLinks(text, pageDir, folder);
	const movedFacts = Object.fromEntries(FACTS.map((f) => [f, move(facts[f])])) as Facts;
	return new Map([
		[
			posix.join(folder, 'README.md'),
			readmeText(rowTitle(facts), movedFacts, issues ? [move(issues)] : []),
		],
		[posix.join(folder, `${runName}.md`), runText(move(plans), move(result))],
	]);
}

/**
 * What a branch's edit added to one cell: the inserted text, whether it also removed text, and
 * whether it began with the full stop that closes the old text's last sentence.
 */
export function addedText(
	before: string,
	after: string,
): { text: string; edited: boolean; closes: boolean } {
	if (before === after) return { text: '', edited: false, closes: false };
	let start = 0;
	while (start < before.length && before[start] === after[start]) start++;
	let end = 0;
	while (
		end < before.length - start &&
		end < after.length - start &&
		before[before.length - 1 - end] === after[after.length - 1 - end]
	)
		end++;
	const inserted = after.slice(start, after.length - end);
	return {
		text: inserted.replace(/^[\s;,.]+|[\s;,]+$/g, ''),
		edited: before.length - end > start,
		closes: /^\s*\./.test(inserted),
	};
}

/**
 * The parts of `text` that `known` lacks, sentence by sentence (or plan by plan), so text that main
 * already holds is not recorded twice.
 */
function unknownText(text: string, known: string, atSemicolons = false): string {
	return sentenceLines(text, atSemicolons)
		.split('\n')
		.filter((line) => !known.includes(line.replace(/[.;\s]+$/, '')))
		.join(' ')
		.replace(/[\s;,]+$/, '');
}

/** A run file's name, without `.md`, from the run named in its text or the first date of its plans. */
export function runFileName(plans: string, result: string, taken: ReadonlySet<string>): string {
	const run = `${plans} ${result}`.match(/\b(\d{8}-\d{6}-[a-z0-9]+(?:-[a-z0-9]+)*)\b/)?.[1];
	const date = plans.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
	const plan = plans.match(/^[a-z][a-z0-9-]*/i)?.[0]?.toLowerCase() ?? 'run';
	const name = run ?? `${date ? date.slice(1).join('') : '00000000'}-${plan}`;
	let unique = name;
	for (let n = 2; taken.has(unique); n++) unique = `${name}-${n}`;
	return unique;
}

/** The folder of the record whose device and browser match a row's facts, if one matches. */
export function matchRow(rows: readonly DeviceRow[], facts: Facts): DeviceRow | undefined {
	const device = rows.filter((row) => row.facts.Device === facts.Device);
	return (
		device.find((row) => row.facts.Browser === facts.Browser) ??
		device.find((row) => browserName(row.facts.Browser) === browserName(facts.Browser))
	);
}

/** A README's text with one fact replaced. */
const withFact = (readme: string, fact: string, value: string) =>
	readme.replace(new RegExp(`^- ${fact}:.*$`, 'm'), `- ${fact}:${value ? ` ${value}` : ''}`);

/** Text that ends with a full stop, adding one where its last sentence lacks it. */
const closed = (text: string) => text.trimEnd().replace(/([^.])$/, '$1.');

/** A README's text with one more known issue, and the full stop that the last one lacked. */
function withIssue(readme: string, issue: string, closesLast: boolean): string {
	const text = sentenceLines(issue);
	if (/\nNone recorded\.\n?$/.test(readme))
		return readme.replace(/None recorded\.\n?$/, `${text}\n`);
	return `${closesLast ? closed(readme) : readme.trimEnd()}\n\n${text}\n`;
}

/**
 * The record's files that carry over what a branch added to the old single table: `before` is the
 * page where the branch started and `after` the branch's page. Each row's new plans and results
 * become a run file in its folder, a new row becomes a new folder, and changed facts and new known
 * issues go into the folder's README. `files` holds the record as main has it now. The notes name
 * each cell that the branch changed in place rather than added to, for a person to check.
 */
export function branchEntries(
	before: string,
	after: string,
	files: ReadonlyMap<string, string>,
): { writes: Map<string, string>; notes: string[] } {
	const { rows } = readRecord(files);
	const writes = new Map<string, string>();
	const notes: string[] = [];
	const pageDir = posix.dirname(RECORD_PAGE);
	const oldRows = tableRows(before);
	const folders = new Set(rows.map((row) => posix.basename(row.folder)));
	for (const cells of tableRows(after)) {
		const facts = factsOf(cells);
		const old =
			oldRows.find((o) => o[0] === cells[0] && o[2] === cells[2]) ??
			oldRows.find(
				(o) => o[0] === cells[0] && browserName(o[2] ?? '') === browserName(facts.Browser),
			);
		if (old && old.join('|') === cells.join('|')) continue;
		const row = matchRow(rows, old ? factsOf(old) : facts) ?? matchRow(rows, facts);
		const title = rowTitle(facts);
		if (!row) {
			const name = runFileName(cells[6] ?? '', cells[7] ?? '', new Set());
			const made = rowFiles(cells, name, folders);
			for (const [path, text] of made) writes.set(path, text);
			folders.add(posix.basename(posix.dirname([...made.keys()][0] as string)));
			notes.push(`${title}: a new folder, ${posix.dirname([...made.keys()][0] as string)}`);
			continue;
		}
		const readmePath = posix.join(row.folder, 'README.md');
		const move = (text: string) => rebaseLinks(text, pageDir, row.folder);
		let readme = writes.get(readmePath) ?? files.get(readmePath) ?? '';
		FACTS.forEach((fact, i) => {
			const value = cells[i] ?? '';
			if (old && value === old[i]) return;
			if (onPage(row.facts[fact], readmePath) === value) return;
			readme = withFact(readme, fact, move(value));
			notes.push(`${title}: the ${fact} fact is now "${value}"`);
		});
		const [plans, result, issues] = [6, 7, 8].map((i) => addedText(old?.[i] ?? '', cells[i] ?? ''));
		// Text that main's files already hold, such as another pull request's run that the branch
		// merged, stays out of the new files.
		const known = (pick: (run: Run) => string) =>
			row.runs.map((run) => onPage(pick(run), run.path)).join(' ');
		if (plans)
			plans.text = unknownText(
				plans.text,
				known((run) => run.plans),
				true,
			);
		if (result)
			result.text = unknownText(
				result.text,
				known((run) => run.result),
			);
		if (issues) issues.text = unknownText(issues.text, issueCell(row));
		for (const [label, change] of [
			['Plans', plans],
			['Result', result],
			['Known issues', issues],
		] as const)
			if (change?.edited)
				notes.push(
					`${title}: the branch changed text inside its ${label} cell, not only added to it; check the new files`,
				);
		if (issues?.text) readme = withIssue(readme, move(issues.text), issues.closes);
		// A branch that closed the last result's sentence with its own text gets that full stop.
		const lastRun = row.runs.at(-1);
		const lastText = lastRun ? (files.get(lastRun.path) ?? '') : '';
		if (lastRun && result?.text && result.closes && `${closed(lastText)}\n` !== lastText)
			writes.set(lastRun.path, `${closed(lastText)}\n`);
		if (readme !== (files.get(readmePath) ?? '')) writes.set(readmePath, readme);
		if (plans?.text || result?.text) {
			const taken = new Set(
				[...files.keys(), ...writes.keys()]
					.filter((path) => posix.dirname(path) === row.folder)
					.map((path) => posix.basename(path, '.md')),
			);
			const name = runFileName(plans?.text ?? '', result?.text ?? '', taken);
			writes.set(
				posix.join(row.folder, `${name}.md`),
				runText(move(plans?.text || '(not given)'), move(result?.text || '(not given)')),
			);
			if (!plans?.text || !result?.text)
				notes.push(`${title}: the run lacks its plans or its result; fill in "(not given)"`);
		}
	}
	return { writes, notes };
}

/** True when one text holds the other, in any case. */
const overlaps = (a: string, b: string) => {
	const [x, y] = [a.toLowerCase(), b.toLowerCase()];
	return x.includes(y) || y.includes(x);
};

/**
 * The folders that may hold a device and browser that a runner page described. The page knows
 * less than a person: a model number or "iPad", not "iPad Pro 11-inch". So the browser's name
 * must match and the device's folder must name the page's model. A browser that hides an Android
 * model, such as Brave, gives "Android device", which fits any folder on Android. The screen, the
 * cores and the place narrow the choice when more than one folder fits.
 */
export function findFolders(rows: readonly DeviceRow[], facts: Facts): DeviceRow[] {
	const [model = '', ...details] = facts.Device.split(', ');
	const fitsModel = (row: DeviceRow) =>
		model === 'Android device'
			? row.facts.OS.startsWith('Android')
			: row.facts.Device.toLowerCase().includes(model.toLowerCase());
	let found = rows.filter(
		(row) => browserName(row.facts.Browser) === browserName(facts.Browser) && fitsModel(row),
	);
	const narrowers = [
		...details.map((detail) => (row: DeviceRow) => row.facts.Device.includes(detail)),
		(row: DeviceRow) => overlaps(row.facts.Where, facts.Where),
	];
	for (const fits of narrowers) {
		if (found.length < 2) break;
		const narrower = found.filter(fits);
		if (narrower.length > 0) found = narrower;
	}
	return found;
}

/**
 * The files that record one run from the device runner, as text to paste: the run file, and the
 * folder's README when no folder fits the device and browser. It says where each file goes, and
 * which OS, browser or GPU paths the run found that a fitting folder's README lacks.
 */
export function runEntryText(
	rows: readonly DeviceRow[],
	run: string,
	facts: Facts,
	plans: string,
	result: string,
	check?: Check,
): string {
	const found = findFolders(rows, facts);
	const file = `${run}.md`;
	const body = runText(plans, result, check);
	if (found.length === 1) {
		const row = found[0] as DeviceRow;
		// The README's device, GPU and place hold more than a runner page can find, so only a
		// version that the README lacks is worth a note.
		const differ = (['OS', 'Browser', 'GPU paths'] as const)
			.filter((fact) => facts[fact] && !row.facts[fact].includes(facts[fact]))
			.map(
				(fact) => `  ${fact}: the README says "${row.facts[fact]}"; the run found "${facts[fact]}"`,
			);
		return [
			`${posix.join(row.folder, file)}:`,
			body,
			...(differ.length
				? ['Facts that differ from the folder README, to update if they changed:', ...differ, '']
				: []),
		].join('\n');
	}
	if (found.length > 1)
		return [
			`One of these folders, whichever holds this device: ${found.map((row) => row.folder).join(', ')}`,
			`<folder>/${file}:`,
			body,
		].join('\n');
	const folder = posix.join(
		RECORD_DIR,
		folderName(facts, new Set(rows.map((row) => posix.basename(row.folder)))),
	);
	return [
		`No folder holds this device and browser yet. Check, then add ${folder}/ and run bun run docs.`,
		`${folder}/README.md (fill in the empty facts where you know them):`,
		readmeText(rowTitle(facts), facts, []),
		`${folder}/${file}:`,
		body,
	].join('\n');
}
