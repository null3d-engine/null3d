// Measures what each showcase demo takes of the quality presets' fixed limits, and writes the
// figures to `tools/showcase-limits.json`. A unit test (`tools/showcase-limits.test.ts`) judges the
// record against the limits, because no showcase page draws in CI.
//
// Usage, from the repository root, with the pages served by `bun run examples:preview`, which
// serves HTTPS on the port that NULL3D_PORT names, or on 5173:
//   bun tools/showcase-limits.ts [--demo creek] [--preset high] [--seconds 260] [--base <address>]
//     [--page-root /] [--survey]
// Without `--demo` and `--preset` it runs every showcase at Low, Medium and High, one page at a
// time, and keeps the highest figure of each cost. Each page waits for its scene to settle, flies
// the whole camera route once at the scene's opening hour, and opens again at night for the lamps.
//
// `--survey` opens every demo instead, for 20 seconds at its opening view, prints a line of JSON for
// each demo and preset and writes no record. It shows how much room a new limit must leave.
//
// For each cost the record holds what the page took and what it asked for without the limit, so a
// cut scene shows how large the limit would have to be. It reads the page once a second after the
// scene settled. So it misses a peak while the scene loads, and one between two readings.
//
// The figures must not depend on the machine, so the tool fixes what would change them. Its canvas
// is the largest that the preset draws, at a pixel ratio of 1, whatever the window and the display.
// Compressed textures take BC formats, which a computer without ETC2 and ASTC draws with. It stops
// when the page draws another canvas, preset, render scale or format than that. It draws on the
// machine's GPU, or on the software GPU with `CI=1`.
import { writeFileSync } from 'node:fs';
import { DEMOS } from '../examples/demos.ts';
import { defaultEnvironment } from '../packages/cli/src/browser.js';
import { ENGINE_GLOBAL, switchedPath } from '../packages/cli/src/page.js';
import { launchRepoBrowser } from '../tests/lib/chrome-for-testing.ts';
import { HTTP_PORT } from '../tests/lib/server.ts';
import {
	CANVAS,
	COSTS,
	type Cost,
	type Costs,
	demoHash,
	LIMITED_PRESETS,
	type LimitedPreset,
	type LimitsRecord,
	limitOf,
	RECORD_PATH,
	readRecord,
} from './lib/showcase-limits.ts';

/**
 * How long a page flies its route, in seconds of frames. The longest route, the Island's, takes 246.
 */
const ROUTE_SECONDS = 260;
/** How long each demo of a survey runs. */
const SURVEY_SECONDS = 20;
/** How long the night page runs. Its lamps cast their shadows from the first frame. */
const NIGHT_SECONDS = 30;
/** How long the engine may take to start on a page, in ms, before the tool gives the page up. */
const START_MS = 5 * 60_000;
/** How long one page may take in all, in ms. The software GPU takes seconds for a frame. */
const PAGE_MS = 45 * 60_000;

const args = process.argv.slice(2);
const value = (name: string): string | undefined => {
	const at = args.indexOf(name);
	return at < 0 ? undefined : args[at + 1];
};
const base = value('--base') ?? `https://localhost:${HTTP_PORT}`;
const pageRoot = value('--page-root') ?? '/';
const survey = args.includes('--survey');
const seconds = Number(value('--seconds') ?? (survey ? SURVEY_SECONDS : ROUTE_SECONDS));
if (!(seconds > 0)) throw new Error('--seconds takes a number above 0, such as 20.');

/** The items that `--<name>` picks out of `all`, or all of them without the option. */
function picked<T extends string>(name: string, all: readonly T[]): readonly T[] {
	const wanted = value(`--${name}`);
	if (wanted === undefined) return all;
	const found = all.filter((item) => item === wanted);
	if (found.length === 0) throw new Error(`--${name} takes one of ${all.join(', ')}.`);
	return found;
}
const demos = survey ? DEMOS : DEMOS.filter((demo) => demo.group === 'Showcase');
const names = picked(
	'demo',
	demos.map((demo) => demo.name),
);
const presets = picked<LimitedPreset>('preset', LIMITED_PRESETS);

type Browser = Awaited<ReturnType<typeof launchRepoBrowser>>;

/** What a page draws with, and the highest figure of each cost while it ran. */
interface Reading {
	preset: string;
	pixelRatio: number;
	renderScale: number;
	lowestTier: boolean;
	bc: boolean;
	highest: Costs;
}

/** Why a reading does not stand for the preset on every machine, or undefined when it does. */
function readingProblem(reading: Reading, preset: LimitedPreset): string | undefined {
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

/** Runs one page for `seconds` once its scene has settled. */
async function run(
	browser: Browser,
	name: string,
	preset: LimitedPreset,
	seconds: number,
	mood?: string,
): Promise<Costs> {
	const { width, height } = CANVAS[preset];
	const context = await browser.newContext({
		viewport: { width, height },
		deviceScaleFactor: 1,
		ignoreHTTPSErrors: true,
	});
	try {
		const page = await context.newPage();
		page.setDefaultTimeout(PAGE_MS);
		const errors: string[] = [];
		// A page that throws draws no scene that a figure could stand for, so the run ends at once.
		const thrown = new Promise<void>((resolve) => {
			page.on('pageerror', (error) => {
				errors.push(error.message);
				resolve();
			});
		});
		page.on('console', (message) => {
			if (message.type() === 'error') errors.push(message.text());
		});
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
		await page.goto(new URL(path, base).href);
		const stopped = () => new Error(`${name} at ${preset} did not run:\n${errors.join('\n')}`);
		const failed = thrown.then(() => {
			throw stopped();
		});
		// Nothing waits for it once the page is done.
		failed.catch(() => {});
		await Promise.race([
			page
				.waitForFunction((global) => global in globalThis, ENGINE_GLOBAL, { timeout: START_MS })
				.catch(() => {
					throw stopped();
				}),
			failed,
		]);
		const measured = page.evaluate(
			async ({ global, costs, seconds }) => {
				type Cost = { used: number; asked: number; limit: number; cut: boolean };
				type Engine = {
					settled: Promise<void>;
					capabilities: { features: string[] };
					quality: {
						preset: string;
						pixelRatio: number;
						renderScale: number;
						lowestTier: boolean;
					};
					measure(seconds: number): Promise<{ limits: Record<string, Cost> | null }>;
				};
				const engine = (globalThis as unknown as Record<string, Engine>)[global] as Engine;
				await engine.settled;
				const highest: Record<string, Cost> = {};
				const start = performance.now();
				// A slow GPU can draw no frame in a second, so the loop runs until it has figures.
				for (;;) {
					const { limits } = await engine.measure(1);
					if (limits)
						for (const cost of costs) {
							const { used, asked, limit, cut } = limits[cost] as Cost;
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
				return { preset, pixelRatio, renderScale, lowestTier, bc, highest };
			},
			{ global: ENGINE_GLOBAL, costs: COSTS, seconds },
		);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(stopped()), PAGE_MS);
		});
		const reading = (await Promise.race([measured, late, failed]).finally(() =>
			clearTimeout(timer),
		)) as Reading;
		const problem = readingProblem(reading, preset);
		if (problem) throw new Error(`${name} at ${preset} gave no figure: ${problem}`);
		return reading.highest;
	} finally {
		await context.close();
	}
}

/** The highest figure of each cost over the route by the opening hour, and at night. */
async function measure(browser: Browser, name: string, preset: LimitedPreset): Promise<Costs> {
	const runs = [
		await run(browser, name, preset, seconds),
		await run(browser, name, preset, NIGHT_SECONDS, 'Night'),
	];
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

const browser = await launchRepoBrowser(defaultEnvironment());
try {
	for (const name of survey ? names : [])
		for (const preset of presets) {
			// One demo that does not run must not end the survey of the others.
			const costs = await run(browser, name, preset, seconds).catch((error) => String(error));
			console.log(JSON.stringify({ name, preset, costs }));
		}
	for (const name of survey ? [] : names) {
		// The hash is read before the pages open, so a file that changes during a run fails the test.
		const files = demoHash(name);
		for (const preset of presets) {
			const costs = await measure(browser, name, preset);
			const record = readRecord();
			const last = record[name];
			// Figures of older files leave the record, so one preset alone cannot renew a demo's hash.
			const kept = last?.files === files ? last.presets : {};
			const next: LimitsRecord = {
				...record,
				[name]: { files, presets: { ...kept, [preset]: costs } },
			};
			writeFileSync(RECORD_PATH, `${JSON.stringify(next, null, '\t')}\n`);
			const figures = COSTS.map(
				(cost) =>
					`${cost} ${costs[cost].used}${costs[cost].cut ? ` (cut, asks for ${costs[cost].asked})` : ''}`,
			);
			console.log(`${name} at ${preset}: ${figures.join(', ')}`);
		}
	}
} finally {
	await browser.close();
}
