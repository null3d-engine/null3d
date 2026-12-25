// The real-browser plan's page times on CI, by which its shards split a browser's plan. Each real-
// browser job keeps the time of each of its pages (tests/real-browsers.ts, page-times.json), and
// `bun tools/real-browser-times.ts` writes their medians here. Pages run at very different speeds
// in Safari on CI's Macs and in Firefox on its Linux machines, and a model of a few slow pages at
// fixed times put up to twice the mean of either browser's shards in one shard.
import table from './page-seconds.json' with { type: 'json' };

/** The table's file, from the repository's root. */
export const PAGE_TIMES_FILE = 'tests/lib/page-seconds.json';

/**
 * The least time that a page counts, in seconds. A page that a browser skips ends at once, and CI's
 * Safari skips the pages that draw while its machines' image buffers fail. With a time of its own,
 * each such page still spreads over the shards, so a machine that draws again meets no shard that
 * holds them all.
 */
export const LEAST_SECONDS = 0.5;

/** Each browser's median time of each page, in seconds, by page id. */
export type BrowserTimes = Record<string, Record<string, number>>;

/** The table: the CI runs that it comes from, and each browser's page times. */
export interface PageTimes {
	runs: number[];
	browsers: BrowserTimes;
}

/** One shard's page times, by its browser. */
export interface ShardTimes {
	browser: string;
	pages: { id: string; seconds: number }[];
}

/** A CI run's page times: how many of its shards the tool read, and the times of each. */
export interface RunReading {
	shards: number;
	times: ShardTimes[];
}

/**
 * The reading of a CI run that `text` holds, or undefined when it is cut or lacks a shard's times.
 */
export function wholeReading(text: string): RunReading | undefined {
	let reading: Partial<RunReading> | null;
	try {
		reading = JSON.parse(text);
	} catch {
		return undefined;
	}
	const { shards = 0, times } = reading ?? {};
	const whole =
		shards > 0 &&
		Array.isArray(times) &&
		times.length >= shards &&
		times.every(
			({ browser, pages }) =>
				browser &&
				pages?.length > 0 &&
				pages.every(({ id, seconds }) => id && Number.isFinite(seconds) && seconds >= 0),
		);
	return whole ? (reading as RunReading) : undefined;
}

/**
 * Each browser's page times from the page times of real-browser shards: each page's median over
 * the shards that ran it, which come from several runs when the tool takes several.
 */
export function pageTimesOf(shards: readonly ShardTimes[]): BrowserTimes {
	const byBrowser = new Map<string, Map<string, number[]>>();
	for (const { browser, pages } of shards) {
		const byPage = byBrowser.get(browser) ?? new Map<string, number[]>();
		byBrowser.set(browser, byPage);
		for (const { id, seconds } of pages) byPage.set(id, [...(byPage.get(id) ?? []), seconds]);
	}
	const byName = <T>([a]: readonly [string, T], [b]: readonly [string, T]) => a.localeCompare(b);
	return Object.fromEntries(
		[...byBrowser]
			.sort(byName)
			.map(([browser, byPage]) => [
				browser,
				Object.fromEntries(
					[...byPage].map(([id, seconds]) => [id, median(seconds)] as const).sort(byName),
				),
			]),
	);
}

/** The middle value of `values`, or the mean of the middle two. */
function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? (sorted[middle] as number)
		: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/**
 * A page's kind, whose pages take about the same time in a browser: its set for a part of the
 * shaders page, else the first word of its id, with the GPU path that it draws on.
 */
export function pageKind(id: string): string {
	const name = id.startsWith('shaders-') ? id.replace(/-\d+$/, '') : id.split('-', 1)[0];
	const path = /-(webgpu|webgl2?|compat)(?:-|$)/.exec(id)?.[1];
	return path ? `${name} on ${path}` : `${name}`;
}

/** The time that a page counts, and whether CI measured it. */
export interface PageTime {
	seconds: number;
	measured: boolean;
}

/**
 * About how long a page takes in `browser` by `times`, or undefined without that browser: its own
 * time, else for a page that no run holds, the middle time of the pages of its kind, else the mean
 * of all pages. No page counts less than the least time.
 */
export function pageTime(
	id: string,
	browser: string,
	times: BrowserTimes = (table as PageTimes).browsers,
): PageTime | undefined {
	const pages = times[browser];
	if (!pages) return undefined;
	const own = pages[id];
	const seconds = own ?? kindTimes(pages).get(pageKind(id)) ?? meanOf(Object.values(pages));
	return { seconds: Math.max(LEAST_SECONDS, seconds), measured: own !== undefined };
}

const kinds = new WeakMap<Record<string, number>, Map<string, number>>();

/** The middle time of each kind of page of a browser, worked out once. */
function kindTimes(pages: Record<string, number>): Map<string, number> {
	let known = kinds.get(pages);
	if (!known) {
		const byKind = Map.groupBy(Object.entries(pages), ([id]) => pageKind(id));
		known = new Map(
			[...byKind].map(([kind, entries]) => [kind, median(entries.map(([, time]) => time))]),
		);
		kinds.set(pages, known);
	}
	return known;
}

const meanOf = (values: readonly number[]) =>
	values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
