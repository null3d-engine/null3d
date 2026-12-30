// Opens one page of a showcase demo at a preset and reads what it takes of the preset's limits. Only
// a whole run on the canvas and the settings of the preset gives a figure: `tools/showcase-limits.ts`
// writes the figures to the record that a unit test judges.
import { ENGINE_GLOBAL, switchedPath } from '../../packages/cli/src/page.js';
import {
	CANVAS,
	COSTS,
	type Cost,
	type Costs,
	type LimitedPreset,
	limitOf,
} from './showcase-limits.ts';

/** How long the engine may take to start on a page, in ms, before the tool gives the page up. */
const START_MS = 5 * 60_000;
/** How long one page may take in all, in ms. The software GPU takes seconds for a frame. */
const PAGE_MS = 45 * 60_000;

/**
 * How long a page flies its route, in seconds of frames. The longest route, the Island's, takes 246.
 */
export const ROUTE_SECONDS = 260;
/** How long each demo of a survey runs. */
const SURVEY_SECONDS = 20;

/**
 * The seconds that each page runs. `given` is the value of `--seconds`, which only a survey takes: a
 * record of a part of the route would look like one of the whole route, and its figures be too low.
 */
export function runSeconds(given: string | undefined, survey: boolean): number {
	if (given === undefined) return survey ? SURVEY_SECONDS : ROUTE_SECONDS;
	if (!survey)
		throw new Error('--seconds goes with --survey: the record holds only whole camera routes.');
	const seconds = Number(given);
	if (!(seconds > 0)) throw new Error('--seconds takes a number above 0, such as 20.');
	return seconds;
}

/** What a page draws with, and the highest figure of each cost while it ran. */
export interface Reading {
	preset: string;
	pixelRatio: number;
	renderScale: number;
	lowestTier: boolean;
	bc: boolean;
	highest: Costs;
}

/** The parts of a browser's page that a run uses. */
export interface RunPage {
	setDefaultTimeout(ms: number): void;
	on(event: 'pageerror', heard: (error: Error) => void): unknown;
	on(event: 'console', heard: (message: { type(): string; text(): string }) => void): unknown;
	goto(address: string): Promise<unknown>;
	waitForFunction(
		test: (name: string) => boolean,
		name: string,
		options: { timeout: number },
	): Promise<unknown>;
	evaluate(read: typeof readCosts, wanted: Parameters<typeof readCosts>[0]): Promise<Reading>;
}

/** The parts of a browser that a run uses. */
export interface RunBrowser {
	newContext(options: {
		viewport: { width: number; height: number };
		deviceScaleFactor: number;
		ignoreHTTPSErrors: boolean;
	}): Promise<{ newPage(): Promise<RunPage>; close(): Promise<void> }>;
}

/** One run of a page. */
export interface RunOptions {
	name: string;
	preset: LimitedPreset;
	/** How long the page draws after its scene settled. */
	seconds: number;
	/** The time of day of the scene, where not its opening hour. */
	mood?: string;
	/** The address of the server, and the path of the examples' page on it. */
	base: string;
	pageRoot: string;
}

/** Why a reading does not stand for the preset on every machine, or undefined when it does. */
export function readingProblem(reading: Reading, preset: LimitedPreset): string | undefined {
	const { highest } = reading;
	if (reading.preset !== preset) return `the page drew the ${reading.preset} preset`;
	if (!reading.bc) return 'the GPU has no BC texture formats, so its textures take other sizes';
	if (reading.lowestTier || reading.renderScale !== 1)
		return `the governor lowered the scene to a render scale of ${reading.renderScale}`;
	if (reading.pixelRatio !== 1 || highest.pixels.used !== limitOf(preset, 'pixels'))
		return `the canvas held ${highest.pixels.used} pixels at a ratio of ${reading.pixelRatio}`;
	for (const cost of COSTS)
		if (highest[cost].limit !== limitOf(preset, cost))
			return `the page ran with a limit of ${highest[cost].limit} on ${cost}, not the preset's`;
	return undefined;
}

/** The highest figures of several runs of one demo at one preset. */
export function highestOf(runs: readonly Costs[], preset: LimitedPreset): Costs {
	const highest = (cost: Cost) => ({
		used: Math.max(...runs.map((costs) => costs[cost].used)),
		asked: Math.max(...runs.map((costs) => costs[cost].asked)),
		limit: limitOf(preset, cost),
		cut: runs.some((costs) => costs[cost].cut),
	});
	return {
		textures: highest('textures'),
		geometry: highest('geometry'),
		shadows: highest('shadows'),
		pixels: highest('pixels'),
	};
}

/**
 * Reads the engine `global` of the page once a second for `seconds` after its scene settled, and
 * gives the highest figure of each of `costs`. It runs in the page, so it names nothing outside
 * itself.
 */
export async function readCosts({
	global,
	costs,
	seconds,
}: {
	global: string;
	costs: readonly Cost[];
	seconds: number;
}): Promise<Reading> {
	type Engine = {
		settled: Promise<void>;
		capabilities: { features: string[] };
		quality: { preset: string; pixelRatio: number; renderScale: number; lowestTier: boolean };
		measure(seconds: number): Promise<{ limits: Costs | null }>;
	};
	const engine = (globalThis as unknown as Record<string, Engine>)[global] as Engine;
	await engine.settled;
	const highest: Partial<Costs> = {};
	const start = performance.now();
	// A slow GPU can draw no frame in a second, so the loop runs until it has figures.
	for (;;) {
		const { limits } = await engine.measure(1);
		if (limits)
			for (const cost of costs) {
				const { used, asked, limit, cut } = limits[cost];
				const last = highest[cost];
				highest[cost] = {
					used: Math.max(used, last?.used ?? 0),
					asked: Math.max(asked, last?.asked ?? 0),
					limit,
					cut: cut || (last?.cut ?? false),
				};
			}
		if (limits && performance.now() - start >= seconds * 1000) break;
	}
	const { preset, pixelRatio, renderScale, lowestTier } = engine.quality;
	const bc = engine.capabilities.features.includes('texture-compression-bc');
	return { preset, pixelRatio, renderScale, lowestTier, bc, highest: highest as Costs };
}

/**
 * Runs one page and gives the highest figure of each cost. It throws when the page did not start,
 * drew something else than the preset on its largest canvas, or reported an error at any time: a
 * part of the scene that failed to load would make each figure too low.
 */
export async function run(browser: RunBrowser, options: RunOptions): Promise<Costs> {
	const { name, preset, seconds, mood, base, pageRoot } = options;
	const context = await browser.newContext({
		viewport: CANVAS[preset],
		deviceScaleFactor: 1,
		ignoreHTTPSErrors: true,
	});
	try {
		const page = await context.newPage();
		page.setDefaultTimeout(PAGE_MS);
		const errors: string[] = [];
		const stopped = () => new Error(`${name} at ${preset} did not run:\n${errors.join('\n')}`);
		// The first error ends the run at once, so a page that fails late costs no whole route.
		const failed = new Promise<never>((_, reject) => {
			const stop = (text: string) => {
				errors.push(text);
				reject(stopped());
			};
			page.on('pageerror', (error) => stop(error.message));
			page.on('console', (message) => {
				if (message.type() === 'error') stop(message.text());
			});
		});
		// Nothing waits for it once the page is done.
		failed.catch(() => {});
		// The scene alone, so the canvas fills the window without the demos' list beside it.
		const path = switchedPath(`${pageRoot}?demo=${name}`, {
			preset,
			mood,
			gpu: 'webgpu',
			compression: 'bc',
			ui: 'off',
			stats: 'off',
			bench: '',
		});
		await Promise.race([page.goto(new URL(path, base).href), failed]);
		const started = page
			.waitForFunction((global) => global in globalThis, ENGINE_GLOBAL, { timeout: START_MS })
			.catch(() => {
				throw stopped();
			});
		await Promise.race([started, failed]);
		const measured = page.evaluate(readCosts, { global: ENGINE_GLOBAL, costs: COSTS, seconds });
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(stopped()), PAGE_MS);
		});
		const reading = await Promise.race([measured, late, failed]).finally(() => clearTimeout(timer));
		if (errors.length > 0) throw stopped();
		const problem = readingProblem(reading, preset);
		if (problem) throw new Error(`${name} at ${preset} gave no figure: ${problem}`);
		return reading.highest;
	} finally {
		await context.close();
	}
}
