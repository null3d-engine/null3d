// The public list of the devices that pass null3D's device tests: the docs page of tested devices
// and the README's short list. Both come from the record of tested devices, so neither names a
// device that the record lacks. A run's "Check:" lines say which build the run checked, how far it
// got and what it ran on, and `device-models.ts` gives each model's kind and first sale.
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
	'We support devices first sold in the last five years. Older devices may work, but we do not test them or promise that they work.';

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

/** The newest check of a device and browser, when it passed. */
export interface DevicePass {
	row: DeviceRow;
	/** The day of the check's last run, as `YYYY-MM-DD`. */
	date: string;
	version: string;
	commit: string;
	/** The pages that passed, and all the pages that ran. */
	passed: number;
	pages: number;
	/** The known failures that the check met. */
	known: string[];
	on: NonNullable<Check['on']>;
}

const runDate = (run: Run) => {
	const digits = run.path.match(/\/(\d{4})(\d{2})(\d{2})-[^/]+$/);
	return digits ? digits.slice(1).join('-') : '';
};

/**
 * The newest check of a device and browser, when it passed. A check is every run of one build: a
 * run that stopped early goes on in a later one, and a page that failed may pass again in a later
 * one. It passes when it got to its end and the only pages still failing are known failures. Runs
 * of a part of the pages check one change, not the device, so they do not count.
 */
export function newestPass(row: DeviceRow): DevicePass | undefined {
	const checks = row.runs.flatMap((run) =>
		run.check && run.check.extent !== 'part' ? [{ run, check: run.check }] : [],
	);
	const newest = checks.at(-1);
	if (!newest) return undefined;
	const { commit, version } = newest.check;
	const round = checks.filter(({ check }) => check.commit === commit);
	const last = round.findLast(
		({ check: { extent } }) => extent === 'complete' || extent === 'the rest',
	);
	if (!last?.check.on) return undefined;
	const failing = new Set<string>();
	let pages = 0;
	for (const { check } of round) {
		for (const page of check.passedAgain) failing.delete(page);
		for (const page of check.failed) failing.add(page);
		if (check.extent !== 'again') pages += check.passed + check.failed.length;
	}
	const known = [...failing];
	if (known.some((page) => !(page in KNOWN_FAILURES))) return undefined;
	const { on } = last.check;
	const date = runDate(newest.run);
	return { row, date, version, commit, passed: pages - known.length, pages, known, on };
}

/** Whether a row's runs are runs of the native app, not of a browser. */
const isApp = ({ facts }: DeviceRow) => browserName(facts.Browser) === 'null3D app';

const KINDS = [
	['phone', 'Phones'],
	['tablet', 'Tablets'],
	['computer', 'Computers'],
] as const;

const modelOf = (row: DeviceRow) => DEVICE_MODELS[modelName(row.facts)];

/** Whether a model is young enough to be supported. A computer may have no known date. */
const isSupported = (row: DeviceRow) => {
	const sold = modelOf(row)?.firstSold;
	return sold === undefined || sold >= oldestSupported();
};

const monthText = (month: string) => {
	const [year = '', number = ''] = month.split('-');
	return `${MONTHS[Number(number) - 1]} ${year}`;
};

const dayText = (date: string) => `${Number(date.slice(8))} ${monthText(date.slice(0, 7))}`;

/** Where a device ran: at a service that rents out real devices, or at hand. */
const placeText = ({ facts }: DeviceRow) => {
	const service = facts.Where.match(/BrowserStack|TestingBot|TestMu/)?.[0];
	return service ? `Real device at ${service}` : 'Our own device';
};

const COLUMNS = [
	'Device',
	'Memory',
	'System',
	'Browser',
	'GPU paths',
	'Pages passed',
	'Last pass',
	'null3D',
	'Where it ran',
] as const;

/** One device's line of a table. The app has no browser, so its tables leave that column out. */
function passCells({ row, date, version, commit, passed, pages, known, on }: DevicePass): string[] {
	return [
		deviceName(row.facts.Device),
		row.memory || 'Not known',
		on.system,
		...(isApp(row) ? [] : [on.browser]),
		on.paths,
		`${passed} of ${pages}${known.length ? ' ([note](#a-known-failure))' : ''}`,
		dayText(date),
		`${version === '0.0.0' ? 'Before 0.1' : version} (\`${commit}\`)`,
		placeText(row),
	];
}

const byDevice = (a: DevicePass, b: DevicePass) =>
	deviceName(a.row.facts.Device).localeCompare(deviceName(b.row.facts.Device), 'en', {
		numeric: true,
	}) || a.on.browser.localeCompare(b.on.browser, 'en', { numeric: true });

/** A table of each kind of device, under headings of `level`. */
function kindTables(passes: readonly DevicePass[], level: string): string {
	return KINDS.flatMap(([kind, heading]) => {
		const own = passes.filter(({ row }) => modelOf(row)?.kind === kind).sort(byDevice);
		const [first] = own;
		if (!first) return [];
		const columns = isApp(first.row) ? COLUMNS.filter((column) => column !== 'Browser') : COLUMNS;
		const lines = own.map((pass) => tableRow(passCells(pass)));
		return [`${level} ${heading}\n\n${tableHead(columns)}\n${lines.join('\n')}`];
	}).join('\n\n');
}

/** The passes of the record: in browsers on supported and on older devices, and in the app. */
function splitPasses(rows: readonly DeviceRow[]) {
	// A container or a CI machine passes too, and is no device.
	const devices = rows.filter((row) => KINDS.some(([kind]) => kind === modelOf(row)?.kind));
	const passes = devices.flatMap((row) => newestPass(row) ?? []);
	const inBrowsers = passes.filter(({ row }) => !isApp(row));
	return {
		supported: inBrowsers.filter(({ row }) => isSupported(row)),
		older: inBrowsers.filter(({ row }) => !isSupported(row)),
		app: passes.filter(({ row }) => isApp(row) && isSupported(row)),
	};
}

/** What the page says of Windows while no Windows computer with a GPU is in the list. */
const WINDOWS_TEXT = `## Windows

The list has no Windows computer. Our Windows runs were on rented computers without a graphics chip, where Chrome and Edge drew with the processor. So the gap says nothing against null3D on Windows: no Windows computer with a graphics chip has run the device tests.`;

/** The docs page of tested devices. */
export function devicePage(rows: readonly DeviceRow[], text: PageText): string {
	const { supported, older, app } = splitPasses(rows);
	const known = [...new Set([...supported, ...older, ...app].flatMap((pass) => pass.known))];
	const sections = [
		`# ${text.title}

> null3D's device tests pass on these phones, tablets and computers, in the browser that each row names. The tests run on the device itself, not in an emulator.

${aimText()} That is an aim, and nobody has measured the share yet. ${OUTSIDE_DATE_NOTE}

${SUPPORT_TEXT} The age counts from the model's first sale in any country, and the list below takes every model first sold in ${monthText(oldestSupported())} or later. ${OUTSIDE_DATE_NOTE}

We choose the next device to test by its share of the market: its brand, its GPU family and its system version. A device that is not in these lists is not tested. That does not mean that it fails.`,
		`## What the list says

A row is here when the newest check of that device and browser passed. The device had to pass these test pages on each [GPU path](backends.md) that the browser offers there:

- Start the engine, stop it and start it again, with threads and without.
- Read what the browser and the GPU can do.
- Upload textures, with compressed formats and smaller versions of each image.
- Compile the engine's shaders, and compare the results of the shader library with known values.
- Change the quality preset while the scene draws.
- Draw test scenes, and compare each picture with its reference. The scenes cover textures, models, animation, shadows, lights, transparency, post effects and custom shaders.

Each row gives the number of test pages and the version of null3D that ran. A device leaves the list when its newest check fails. Most of the devices stand in the data centre of a service that rents out real phones, tablets and computers.

The list says nothing about speed, because the test scenes are small. [Phones](../guides/phones.md) shows how to build a scene that runs well on a phone.

Some models are sold with different amounts of memory under one name. A large game can run on one and fail on the other. The Memory column gives the size of the device that ran, or the sizes that the model is sold with.`,
		`## Devices that pass\n\n${kindTables(supported, '###')}`,
		...(app.length ? [`## Devices that pass in the native app\n\n${kindTables(app, '###')}`] : []),
		...(known.length
			? [`## A known failure\n\n${known.map((page) => KNOWN_FAILURES[page]).join('\n\n')}`]
			: []),
		...(supported.some(({ on }) => on.system.startsWith('Windows')) ? [] : [WINDOWS_TEXT]),
		...(older.length
			? [
					`## Older devices that passed\n\nThese models passed, but they were first sold more than five years ago. We do not promise that they work.\n\n${kindTables(older, '###')}`,
				]
			: []),
	];
	return `${generatedFrontMatter(DEVICE_PAGE_ID, text.title, text.summary)}\n${sections.join('\n\n')}\n`;
}

const README_START =
	'<!-- tested devices: bun tools/tested-devices.ts --readme writes this part -->';
const README_END = '<!-- end of tested devices -->';

/** The README's part about tested devices: the aim, and the names of the supported devices. */
export function readmePart(rows: readonly DeviceRow[]): string {
	// A machine whose model and date nobody knows proves nothing about a model, so it stays out.
	const supported = splitPasses(rows).supported.filter(({ row }) => modelOf(row)?.firstSold);
	const names = (values: readonly string[]) =>
		[...new Set(values)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).join(', ');
	const lists = KINDS.flatMap(([kind, heading]) => {
		const own = supported.filter(({ row }) => modelOf(row)?.kind === kind);
		return own.length
			? [`- **${heading}:** ${names(own.map(({ row }) => modelName(row.facts)))}.`]
			: [];
	});
	return `${README_START}

${aimText()} ${SUPPORT_TEXT} ${OUTSIDE_DATE_NOTE}

The engine's device tests pass on these real devices:

${lists.join('\n')}
- **Browsers:** ${names(supported.map(({ on }) => browserName(on.browser)))}.

[Tested devices](${DEVICE_PAGE_URL}) gives the memory, the system, the browser version, the GPU path and the date for each one.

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
