// Runs of the runner page. A run is a plan of test pages that each browser works through, one page
// after another, with one result file per browser and page. The command-line tools write the plan,
// choose which browsers may run it now, and read the results; the runner page and the dev server
// move everything in between.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	exportsName,
	isLoadFault,
	missingExport,
	WORKER_NOT_LOADED,
} from '../pages/lib/load-faults.ts';
import { MEMORY_REFUSED } from '../pages/lib/room.ts';
import { HEARTBEAT_NAME, MOST_TIME_SHARE } from '../pages/lib/runner-rules.ts';
import { type DeviceFacts, webKitOnIos } from './device-record.ts';
import type { GpuPath, MissingAllowed } from './gpu-paths.ts';
import { CURRENT_RUN_FILE, RUNS_DIR } from './report-collector.ts';
import { neighbourNote } from './running-tests.ts';
import { calibrationNote } from './start-calibrations.ts';

export interface PlanItem<Check = unknown> {
	/** The item's name, which is also its result's file name. */
	id: string;
	/**
	 * The page to open: a path on the dev server, with its switches. The runner page puts its run and
	 * its own name where the path has `{run}` and `{runner}`.
	 */
	path: string;
	/** How long the page may take to publish its result, with the rest before it. */
	timeoutSeconds: number;
	/**
	 * Seconds that the runner page waits before it opens the page, so that a phone or a tablet cools
	 * down between long timed runs.
	 */
	restSeconds?: number;
	/**
	 * How long the runner page may send nothing on this page before it counts as stopped, for a page
	 * that posts its progress as it goes, so a dead tab shows sooner than at the page's timeout.
	 */
	quietSeconds?: number;
	/**
	 * The page may end its tab on purpose, as the tab memory page does. It posts its progress under
	 * its progress name, and a dead tab then counts as its result, not as a stopped runner page.
	 */
	endsTab?: true;
	/**
	 * The page runs in a runner page of its own: where the runner tool can open runner pages, the
	 * runner page hands the run to a new one before the page and after it, and closes. Safari can keep
	 * the memory of engines in a removed frame for minutes, and a new tab does not inherit it.
	 */
	ownTab?: true;
	/**
	 * The page's check times its frames, so the runner page keeps the page's frame on top in a plan
	 * that draws its report over pages. Under an opaque report, a canvas that a worker draws changes
	 * nothing on the screen. The browser then sends the screen a few frames a second, and Android
	 * may lower the display to its lowest content rate, 24 Hz on the Galaxy S24+. Every frame
	 * callback of the browser then comes at that rate.
	 */
	timesFrames?: true;
	/** The GPU path that the page needs, which the runner page skips it for on a device that lacks it. */
	gpu?: GpuPath;
	/** What the command-line tool checks in the result. */
	check: Check;
}

export interface Plan<Check = unknown> {
	run: string;
	createdAt: string;
	items: PlanItem<Check>[];
	/**
	 * The runner page draws its report over each page's frame, which stays full size underneath, so
	 * the screen does not flash between pages. Only plans that check results set it: over a timed
	 * page, the report would add to what the browser composites. An item that `timesFrames` still
	 * shows its frame.
	 */
	reportOnTop?: true;
	/**
	 * The runner page measures the display's refresh rate before each page, and adds it to the
	 * page's result as `runnerRefreshHz`. Only plans that time frames or loads set it: their figures
	 * depend on the rate, and the measurement adds a second to each page.
	 */
	measureRefresh?: true;
	/**
	 * Lets a device lack GPU paths. Once the result of the item that `report` names gives the
	 * device's GPU paths, the runner page skips each later page that needs a path the device lacks,
	 * where `allowed` lets it lack that path, and posts a skip as the page's result.
	 */
	skipMissing?: { report: string; allowed: MissingAllowed };
	/**
	 * Lets the browser's image buffers fail, as they do in a browser on some virtual machines. Once
	 * the result of the item that `report` names lists such faults, the runner page skips each later
	 * page that draws, and posts a skip with the faults as the page's result.
	 */
	skipImageFaults?: { report: string };
	/**
	 * Where the runner tool can open runner pages, a runner page hands the run to a new one after it
	 * has run this many pages. Memory that earlier pages left held builds up in one Safari process,
	 * such as what a removed frame reaches. A new runner page starts with none of it.
	 */
	tabEvery?: number;
}

/** How the runner page runs a plan's pages. */
export type PlanFlags = Pick<
	Plan,
	'reportOnTop' | 'measureRefresh' | 'skipMissing' | 'skipImageFaults' | 'tabEvery'
>;

/**
 * The pages that a runner page runs before it hands the run to a new one: fewer than Safari's 8 fast
 * slots, so the engines of one runner page never use them all up (D-94).
 */
export const PAGES_PER_TAB = 6;

/**
 * The failures that memory Safari kept from earlier pages explains: a refused memory (E1109, or the
 * browser's own "Out of memory"), a lost GPU or context (E1302), and room for shared memory that
 * did not come back.
 */
const HELD_MEMORY_FAILURE =
	/\bE1109\b|\bE1302\b|Out of memory|lost (its|the) (GPU|context)|context lost|did not get back the memory/i;

/**
 * A sketch, render or job worker that did not start because its script, or a module it imports, did
 * not load (E1405). The engine names each job worker by its number, as `job 2`, and the one that
 * failed in CI by its role alone. In CI's Firefox on Linux, a worker's load failed now and then on pages that load
 * the same files every time, so a new runner page sorts a passing fault from a page that cannot load
 * its files.
 */
const MODULE_LOAD_FAILURE =
	/\bE1405: the (sketch|render|job(?: \d+)?) worker did not start: (its script( at \S+?, or a file that it imports,)? did not load|error loading dynamically imported module|.+\(the (sketch|render|job(?: \d+)?) worker's script is )/;

/**
 * A sketch module that did not arrive (E1410), in the words of Safari, Firefox and Chrome. A phone
 * in a device cloud loads the pages through a tunnel, which loses a file now and then on a weak
 * link: on the cloud iPhone 17, two visits in a row lost the same sketch's imports, and the server
 * never heard the asks. A sketch module whose own code threw names its error instead.
 */
const SKETCH_LOAD_FAILURE =
	/\bE1410: the sketch module \S+ did not load: (Importing a module script failed|error loading dynamically imported module|Failed to fetch dynamically imported module)/;

/**
 * Whether a page's failure earns one more run in a new runner page. A browser that draws with WebKit
 * keeps memory that pages before it dropped, in a way that a new runner page does not inherit
 * (D-92). Safari is the WebKit browser on a Mac. Every browser on iOS draws with WebKit, so a phone
 * or tablet that reports iOS counts whatever the browser's own name says. In any browser, a worker
 * whose files did not load, or a sketch module that did not arrive, runs once more too, and fails
 * only if it fails again. The failed page keeps its result in the run's folder, apart from the
 * rerun's.
 */
export function rerunsInNewTab(
	browser: string,
	verdict: readonly string[],
	device: Pick<DeviceFacts, 'userAgent' | 'maxTouchPoints'> = {},
): boolean {
	if (
		verdict.some(
			(problem) => MODULE_LOAD_FAILURE.test(problem) || SKETCH_LOAD_FAILURE.test(problem),
		)
	)
		return true;
	return (
		(browser === 'Safari' || webKitOnIos(device)) &&
		verdict.some((problem) => HELD_MEMORY_FAILURE.test(problem))
	);
}

/** A module that a failure names, and the export that a thread read it without, if that is how. */
export interface UnloadedModule {
	url: string;
	missingExport?: string;
}

/**
 * The module that a failure names as broken, if any: a module that a thread read without an
 * export that its importer names, under any error code, or else a sketch module that did not load
 * (E1410), or a module that a worker could not import (E1405). The missing export comes first: in
 * an E1410 for it, the sketch module is only the importer.
 */
export function unloadedModule(verdict: readonly string[]): UnloadedModule | undefined {
	for (const problem of verdict) {
		const missing = missingExport(problem);
		if (missing) return { url: missing.url, missingExport: missing.name };
	}
	for (const problem of verdict) {
		const loadFailure =
			/\bE1405: the \w+(?: \d+)? worker did not start: (?:error loading dynamically imported module: (\S+?)\.?(?:\s|$)|its script at (\S+?), or a file that it imports, did not load)/.exec(
				problem,
			);
		const url =
			/\bE1410: the sketch module (\S+) did not load/.exec(problem)?.[1] ??
			loadFailure?.[1] ??
			loadFailure?.[2];
		if (url) return { url };
	}
	return undefined;
}

/** How long the runner waits for the test server to send a module again, for a failure's note. */
const MODULE_NOTE_MS = 60_000;

/**
 * A note that names a module that a page could not import, with what the test server sends for it
 * now: its size and time, or the server's own failure. A module that the server sends in full
 * points at the browser, and its size shows whether the module was too large. For a module that a
 * thread read without an export, the note says whether the server's text has that export: when it
 * has, the thread read another copy than the server's.
 */
export async function moduleNote({ url, missingExport }: UnloadedModule): Promise<string> {
	const start = performance.now();
	const what = missingExport
		? `module ${url} reached a thread without its export ${missingExport}`
		: `module import failed: ${url}`;
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(MODULE_NOTE_MS) });
		const body = await response.arrayBuffer();
		const ms = Math.round(performance.now() - start);
		const served = `The test server now answers ${response.status} with ${(body.byteLength / 1e6).toFixed(2)} MB in ${ms} ms`;
		if (!missingExport) return `${what}. ${served}`;
		const has = exportsName(new TextDecoder().decode(body), missingExport) ? 'has' : 'lacks';
		return `${what}. ${served}, and its text ${has} the export`;
	} catch (e) {
		return `${what}. The test server does not send it now either: ${(e as Error).message}`;
	}
}

/**
 * The steps of a page's trail that name a module that did not load at first: a worker whose
 * script, or a module it imports, did not load, or a sketch module that the engine imports again.
 * The engine starts a second copy of such a worker and imports such a sketch once more, so a page
 * that passes can hold them. A sketch worker reports its second import as a progress step, and a
 * sketch on the page's thread only as the engine's console warning, so each fault appears once.
 */
export function loadFaults(result: ItemResult): string[] {
	const trail = Array.isArray(result.trail) ? result.trail : [];
	return trail
		.filter((step): step is string => typeof step === 'string' && isLoadFault(step))
		.map((step) => (step.includes(WORKER_NOT_LOADED) ? (step.split(';')[0] as string) : step));
}

/** The run that waiting runner pages start, and the runners that may start it now. */
export interface CurrentRun {
	run: string;
	turns: string[];
}

/** A result the runner page stored: the page's own report, or a timeout it recorded instead. */
export interface ItemResult {
	ok: boolean;
	error?: string;
	[key: string]: unknown;
}

/** Text as a name that is safe in files and URLs: lowercase words joined by dashes. */
export const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/** How many of a page's last steps a failure's message quotes. */
const LAST_STEPS = 6;

/** The last steps of a page's trail, as a failure's message quotes them, or nothing without one. */
export function lastSteps(trail: unknown): string {
	const steps = Array.isArray(trail) ? trail.map(String) : [];
	return steps.length > 0 ? `; the page's last steps: ${steps.slice(-LAST_STEPS).join('; ')}` : '';
}

/**
 * What a failed page's result says went wrong: the page's last steps, where its start reading falls
 * among the run's pages, and the tests that other workers ran beside it.
 */
export const failureText = (result: ItemResult) =>
	`${result.error ?? 'the page failed without a message'}${lastSteps(result.trail)}${calibrationNote(result.calibrationMs)}${neighbourNote()}`;

/** How many of a runner's latest pages the out-of-memory guard looks at. */
export const OOM_WINDOW_PAGES = 5;
/**
 * How many pages among a runner's latest that fail for lack of memory end its turn. As many in a row
 * end it too, since they lie among the latest pages.
 */
export const OOM_STOP_PAGES = 3;

/** The engine's code for a shared memory that the browser refused, and the browser's own words. */
const OUT_OF_MEMORY = /\bE1109\b|out of memory/i;

/**
 * Whether a page failed because the browser refused it memory: with E1109 or the browser's own
 * error, or with no result in time while the engine still waited for its memory.
 */
export const outOfMemory = (result: ItemResult | undefined): boolean =>
	result?.ok === false &&
	(OUT_OF_MEMORY.test(String(result.error ?? '')) ||
		(String(result.error).startsWith('no result within') &&
			Array.isArray(result.trail) &&
			result.trail.some((step) => String(step).includes(MEMORY_REFUSED))));

/**
 * Whether a runner's browser keeps refusing memory, from whether each of its pages failed for lack
 * of memory, oldest first: enough of the latest pages did that the rest of its turn would fail too.
 */
export function keepsRefusingMemory(failedForMemory: readonly boolean[]): boolean {
	let count = 0;
	for (const failed of failedForMemory.slice(-OOM_WINDOW_PAGES)) if (failed) count++;
	return count >= OOM_STOP_PAGES;
}

/** A run name from its plan's name and the time: sortable, and safe as a folder name. */
export function runName(planName: string, now = new Date()): string {
	const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
	return `${stamp}-${planName}`.toLowerCase();
}

export function writePlan<Check>(
	run: string,
	items: PlanItem<Check>[],
	flags: PlanFlags = {},
): Plan<Check> {
	const plan: Plan<Check> = { run, createdAt: new Date().toISOString(), items, ...flags };
	mkdirSync(join(RUNS_DIR, run), { recursive: true });
	writeFileSync(join(RUNS_DIR, run, 'plan.json'), JSON.stringify(plan, null, '\t'));
	return plan;
}

/** Lets these runners start the run; any other waiting runner page keeps waiting. */
export function setTurns(run: string, turns: string[]): void {
	mkdirSync(RUNS_DIR, { recursive: true });
	const current: CurrentRun = { run, turns };
	writeFileSync(CURRENT_RUN_FILE, JSON.stringify(current));
}

function readJson<T>(path: string): T | undefined {
	return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : undefined;
}

const resultPath = (run: string, runner: string, id: string) =>
	join(RUNS_DIR, run, runner, `${id}.json`);

export function readResult(run: string, runner: string, id: string): ItemResult | undefined {
	return readJson(resultPath(run, runner, id));
}

/** Writes a file of a runner's results, such as a result with facts added after the run. */
export function writeRunnerFile(run: string, runner: string, name: string, value: unknown): void {
	mkdirSync(join(RUNS_DIR, run, runner), { recursive: true });
	writeFileSync(join(RUNS_DIR, run, runner, `${name}.json`), JSON.stringify(value, null, '\t'));
}

/** Adds facts that the runner page could not record to one of a runner's results, if it has one. */
export function addToResult(
	run: string,
	runner: string,
	id: string,
	facts: Record<string, unknown>,
): void {
	const result = readResult(run, runner, id);
	if (result) writeRunnerFile(run, runner, id, { ...result, ...facts });
}

/** When the dev server received a result, in milliseconds since 1970, or undefined without one. */
export function receivedAt(
	result: ItemResult | Record<string, unknown> | undefined,
): number | undefined {
	const time = Date.parse(String(result?.receivedAt));
	return Number.isFinite(time) ? time : undefined;
}

/** What the runner page learned about its browser and device. */
export function readDevice(
	run: string,
	runner: string,
): (DeviceFacts & Record<string, unknown>) | undefined {
	return readJson(join(RUNS_DIR, run, runner, 'device.json'));
}

/**
 * The plan items at which a runner page handed the run to a new runner page, that `handled` does
 * not name yet, in order.
 */
export function handovers(run: string, runner: string, handled: ReadonlySet<number>): number[] {
	const dir = join(RUNS_DIR, run, runner);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.map((name) => /^handover-(\d+)\.json$/.exec(name)?.[1])
		.filter((from) => from !== undefined)
		.map(Number)
		.filter((from) => !handled.has(from))
		.sort((a, b) => a - b);
}

export function finished(run: string, runner: string): boolean {
	return existsSync(join(RUNS_DIR, run, runner, 'done.json'));
}

/** One shard of a plan: the index-th of `count` shards, counting from 1. */
export interface Shard {
	index: number;
	count: number;
}

/** What a tool's `--shard` option takes, for its error message. */
export const SHARD_FORMAT = '<i>/<n>, such as 1/2, with i from 1 to n';

/** Reads a shard written as `<i>/<n>`, or null when the text is not one. */
export function readShard(text: string | undefined): Shard | null {
	const [, index = 0, count = 0] = /^(\d+)\/(\d+)$/.exec(text ?? '')?.map(Number) ?? [];
	return index >= 1 && index <= count ? { index, count } : null;
}

/**
 * The items of each of a plan's `count` shards, in the plan's order. An item stays in the shard of
 * the items that `together` names for it, so each group of items that need each other moves as one.
 * The groups, the longest first by the seconds that `seconds` expects of each item, go each to the
 * shard with the fewest seconds so far, the first such shard on a tie. Groups of the same length
 * keep the plan's order. So the split depends only on the plan, and the slow pages spread over the
 * shards in place of meeting in one. Throws on an item whose time is not above 0, which no shard's
 * total would show.
 */
export function splitItems<Check>(
	items: readonly PlanItem<Check>[],
	count: number,
	together: (item: PlanItem<Check>) => readonly string[],
	seconds: (item: PlanItem<Check>) => number,
): PlanItem<Check>[][] {
	// Each item points to another item of its group, and the group's root points to itself.
	const parent = new Map(items.map((item) => [item.id, item.id]));
	const root = (id: string): string => {
		const up = parent.get(id) as string;
		return up === id ? id : root(up);
	};
	for (const item of items)
		for (const id of together(item)) if (parent.has(id)) parent.set(root(item.id), root(id));
	const lengths = new Map<string, number>();
	for (const item of items) {
		const time = seconds(item);
		if (!(Number.isFinite(time) && time > 0))
			throw new Error(`the page ${item.id} counts ${time} seconds, not a time above 0`);
		lengths.set(root(item.id), (lengths.get(root(item.id)) ?? 0) + time);
	}
	const totals = new Array<number>(count).fill(0);
	const shardOf = new Map<string, number>();
	for (const [group, length] of [...lengths].sort(([, a], [, b]) => b - a)) {
		const shortest = totals.indexOf(Math.min(...totals));
		shardOf.set(group, shortest);
		totals[shortest] = (totals[shortest] ?? 0) + length;
	}
	const shards = Array.from({ length: count }, (): PlanItem<Check>[] => []);
	for (const item of items) {
		const shard = shards[shardOf.get(root(item.id)) ?? -1];
		if (!shard) throw new Error(`the page ${item.id} has no shard`);
		shard.push(item);
	}
	return shards;
}

/**
 * The items of a plan that `ids` name, in the plan's order, with each item that `needs` names for
 * them, such as the first thread mode of an image test. Throws on an id that the plan lacks.
 */
export function pickItems<Check>(
	items: readonly PlanItem<Check>[],
	ids: readonly string[],
	needs: (item: PlanItem<Check>) => readonly string[],
): PlanItem<Check>[] {
	const byId = new Map(items.map((item) => [item.id, item]));
	const unknown = ids.filter((id) => !byId.has(id));
	if (unknown.length > 0) throw new Error(`the plan has no item ${unknown.join(', ')}`);
	const picked = new Set<string>();
	const pick = (id: string) => {
		const item = byId.get(id);
		if (!item || picked.has(id)) return;
		picked.add(id);
		for (const needed of needs(item)) pick(needed);
	};
	for (const id of ids) pick(id);
	return items.filter((item) => picked.has(item.id));
}

/**
 * The items `rounds` times over, one round after another, as when a fault comes only now and then.
 * Each later round's items get the round's number after their ids, so each keeps its own result.
 */
export function repeatItems<Check>(
	items: readonly PlanItem<Check>[],
	rounds: number,
): PlanItem<Check>[] {
	return Array.from({ length: rounds }, (_, round) =>
		items.map((item) => (round === 0 ? item : { ...item, id: `${item.id}-round-${round + 1}` })),
	).flat();
}

/** A runner page in one browser, and the physical device that browser runs on. */
export interface Runner {
	name: string;
	device: string;
}

/**
 * Batches of runners that may run at the same time: at most one per physical device, so two
 * browsers never compete for one device's processor and GPU. Batch k holds the k-th runner of each
 * device, in the order given.
 */
export function turnBatches(runners: readonly Runner[]): string[][] {
	const byDevice = new Map<string, string[]>();
	for (const { name, device } of runners)
		byDevice.set(device, [...(byDevice.get(device) ?? []), name]);
	const batches: string[][] = [];
	for (const list of byDevice.values()) {
		list.forEach((runner, k) => {
			if (!batches[k]) batches[k] = [];
			batches[k]?.push(runner);
		});
	}
	return batches;
}

/**
 * Runs `work` for each item, at most `lanes` at a time: each lane takes the next item as soon as its
 * last one ends. Waits for every lane, then throws the first error that any lane threw.
 */
export async function inLanes<T>(
	items: readonly T[],
	lanes: number,
	work: (item: T) => Promise<void>,
): Promise<void> {
	let next = 0;
	const lane = async () => {
		while (next < items.length) await work(items[next++] as T);
	};
	const count = Math.max(1, Math.min(lanes, items.length));
	const ended = await Promise.allSettled(Array.from({ length: count }, lane));
	const failed = ended.find((result) => result.status === 'rejected');
	if (failed) throw failed.reason;
}

/**
 * Time a batch may take: the most time that each page may get, a few times its timeout where its
 * loads or its own pace ask for it, plus time to open the browser and pause between pages.
 */
export function batchTimeoutMs(plan: Plan): number {
	const PER_ITEM_SLACK_SECONDS = 5;
	const START_SECONDS = 120;
	return (
		(START_SECONDS +
			plan.items.reduce(
				(sum, item) => sum + item.timeoutSeconds * MOST_TIME_SHARE + PER_ITEM_SLACK_SECONDS,
				0,
			)) *
		1000
	);
}

/** Time to open the next page, on top of its timeout, before a quiet runner page counts as stopped. */
const LOAD_SECONDS = 30;

/**
 * How long a runner page may send nothing on a page before it counts as stopped, as when its tab
 * closes: the page's timeout, after which the runner page reports a timeout itself, or the page's
 * quiet time where it posts progress, and time to open the page.
 */
export const quietLimitMs = (item: PlanItem) =>
	((item.quietSeconds ?? item.timeoutSeconds) + LOAD_SECONDS) * 1000;

/**
 * The quiet limit of each page, at most `capSeconds`, for runner pages that write their heartbeat
 * on time, as a browser in front does: a stop then shows within the cap instead of the page's whole
 * time limit. A page that sets a quiet time of its own, as one that ends its tab does, keeps it.
 */
export const cappedQuietLimitMs = (capSeconds: number) => (item: PlanItem) =>
	item.quietSeconds === undefined
		? Math.min(quietLimitMs(item), capSeconds * 1000)
		: quietLimitMs(item);

/** A plan item and its place in the plan. */
export interface PlanPlace<Check = unknown> {
	index: number;
	item: PlanItem<Check>;
}

/**
 * The page that a runner works on now: the first item of the plan without a result, since the
 * runner page works through the items in order. Undefined once every item has a result.
 */
export function currentItem<Check>(
	plan: Plan<Check>,
	runner: string,
): PlanPlace<Check> | undefined {
	const index = plan.items.findIndex((item) => !existsSync(resultPath(plan.run, runner, item.id)));
	return index < 0 ? undefined : { index, item: plan.items[index] as PlanItem<Check> };
}

/**
 * When a runner last wrote a file of the run, and last wrote one other than its heartbeat:
 * undefined before its runner page starts.
 */
function lastWrites(run: string, runner: string): { any?: number; beyondBeat?: number } {
	const dir = join(RUNS_DIR, run, runner);
	if (!existsSync(dir)) return {};
	let any: number | undefined;
	let beyondBeat: number | undefined;
	for (const name of readdirSync(dir)) {
		const time = statSync(join(dir, name)).mtimeMs;
		if (any === undefined || time > any) any = time;
		if (name !== `${HEARTBEAT_NAME}.json` && (beyondBeat === undefined || time > beyondBeat))
			beyondBeat = time;
	}
	return { any, beyondBeat };
}

/** What a runner page's heartbeat says: the page it waits on and how many of its steps it saw. */
function readBeat(run: string, runner: string): { item?: string; step?: number } | undefined {
	try {
		const record = JSON.parse(
			readFileSync(join(RUNS_DIR, run, runner, `${HEARTBEAT_NAME}.json`), 'utf8'),
		) as { item?: string; step?: number };
		return typeof record === 'object' && record !== null ? record : undefined;
	} catch {
		return undefined;
	}
}

/** What a wait reports, and the quiet time after which a started runner counts as stopped. */
export interface WaitOptions<Check = unknown> {
	onFinish?: (runner: string) => void;
	/**
	 * Reports a runner page that went quiet on a page, or after its last page. Returns true when it
	 * opened a new runner page for the runner, which the wait then gives the page's time again.
	 */
	onQuiet?: (runner: string, quietSeconds: number, at: PlanPlace<Check> | undefined) => boolean;
	/** The quiet time for a page, by default the page's timeout and time to open it. */
	quietMs?: (item: PlanItem<Check>) => number;
	/**
	 * How long a runner page may take to start, for runners whose pages the tool opens itself on a
	 * remote device. Without it, a runner that never starts waits for the plan's time.
	 */
	startMs?: number;
	/** Reports a runner page that did not start within `startMs`. */
	onNoStart?: (runner: string, seconds: number) => void;
	/**
	 * Looks at a runner's new results, and returns true when its turn must end now, as when its
	 * browser keeps refusing memory. The wait then stops waiting for it.
	 */
	endTurn?: (runner: string) => boolean;
	/**
	 * Opens a new runner page at the plan's item `from`, for a runner page that handed the run over
	 * there, and says whether it opened. Without it, a handover ends the runner's turn.
	 */
	onHandover?: (runner: string, from: number) => boolean;
	/**
	 * Reports, once the wait ends, each runner's longest time between two writes of one runner page,
	 * in milliseconds, and the page it was on: the longest silence after which a runner page wrote
	 * again.
	 * A silence that a new runner page ended is left out. It shows how long a working runner page
	 * goes without a heartbeat, which the quiet time must exceed.
	 */
	onSilence?: (runner: string, ms: number, item: string | undefined) => void;
}

/**
 * Waits until each runner has finished the run, or has gone quiet after it started, or `endTurn`
 * ended its turn, or the plan's time runs out. A runner that never starts waits for the plan's time,
 * as a page on a tablet may need someone to open it, or for `startMs` where given. A runner page
 * that `onQuiet` replaces adds its quiet time to the plan's time. Returns the runners that finished.
 */
export async function waitForRunners<Check>(
	plan: Plan<Check>,
	runners: readonly string[],
	{
		onFinish = () => {},
		onQuiet = () => false,
		quietMs = quietLimitMs,
		endTurn = () => false,
		startMs,
		onNoStart = () => {},
		onHandover = () => false,
		onSilence,
	}: WaitOptions<Check> = {},
): Promise<string[]> {
	const startedAt = Date.now();
	let deadline = startedAt + batchTimeoutMs(plan);
	const done: string[] = [];
	const waiting = new Set(runners);
	/** When the runner tool last opened a new runner page for a runner. */
	const reopenedAt = new Map<string, number>();
	/** For each runner, the plan items at which its runner pages handed the run over. */
	const handled = new Map<string, Set<number>>();
	/** For each runner, its last write, the page it was on then, and its longest silence. */
	const silences = new Map<string, { written: number; at?: string; ms: number; item?: string }>();
	const noteWrite = (runner: string, written: number) => {
		const silence = silences.get(runner);
		const at = currentItem(plan, runner)?.item.id;
		if (!silence) {
			silences.set(runner, { written, at, ms: 0 });
			return;
		}
		if (written > silence.written) {
			const ms = written - silence.written;
			// A new runner page ended the silence, so it was the old page's stop, not a working gap.
			const reopened = (reopenedAt.get(runner) ?? 0) > silence.written;
			if (!reopened && ms > silence.ms) {
				silence.ms = ms;
				silence.item = silence.at;
			}
			silence.written = written;
		}
		silence.at = at;
	};
	/** For each runner, the page that its heartbeat last showed, and when that page got on. */
	const advances = new Map<string, { at: number; item?: string; step?: number }>();
	while (waiting.size > 0 && Date.now() < deadline) {
		for (const runner of waiting) {
			const writes = lastWrites(plan.run, runner);
			if (writes.any !== undefined) noteWrite(runner, writes.any);
			// A runner page beats while it waits, so a beat on its own shows nothing about the page
			// under it. The beat counts as getting on only when the page's steps rise or the page
			// changes; a page that waits without getting on then goes quiet like a stopped tab.
			const beat = readBeat(plan.run, runner);
			const seenBeat = advances.get(runner);
			if (
				beat !== undefined &&
				(seenBeat === undefined || seenBeat.item !== beat.item || seenBeat.step !== beat.step)
			) {
				advances.set(runner, { at: Date.now(), item: beat.item, step: beat.step });
			}
			const last =
				writes.beyondBeat === undefined && advances.get(runner) === undefined
					? undefined
					: Math.max(
							writes.beyondBeat ?? 0,
							advances.get(runner)?.at ?? 0,
							reopenedAt.get(runner) ?? 0,
						);
			if (writes.any !== undefined && endTurn(runner)) {
				waiting.delete(runner);
				continue;
			}
			if (finished(plan.run, runner)) {
				waiting.delete(runner);
				done.push(runner);
				onFinish(runner);
				continue;
			}
			const seen = handled.get(runner) ?? new Set<number>();
			handled.set(runner, seen);
			const pending = handovers(plan.run, runner, seen);
			const handedAt = pending.at(-1);
			if (handedAt !== undefined) {
				for (const from of pending) seen.add(from);
				if (onHandover(runner, handedAt)) reopenedAt.set(runner, Date.now());
				else waiting.delete(runner);
				continue;
			}
			if (last === undefined) {
				const waited = Date.now() - startedAt;
				if (startMs !== undefined && waited > startMs) {
					waiting.delete(runner);
					onNoStart(runner, Math.round(waited / 1000));
				}
				continue;
			}
			const at = currentItem(plan, runner);
			const limit = at ? quietMs(at.item) : LOAD_SECONDS * 1000;
			const quiet = Date.now() - last;
			if (quiet <= limit) continue;
			if (onQuiet(runner, Math.round(quiet / 1000), at)) {
				reopenedAt.set(runner, Date.now());
				deadline += quiet;
			} else waiting.delete(runner);
		}
		if (waiting.size > 0) await new Promise((resolve) => setTimeout(resolve, 500));
	}
	if (onSilence) for (const [runner, { ms, item }] of silences) onSilence(runner, ms, item);
	return done;
}
