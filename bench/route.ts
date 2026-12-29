// The route check: flies the whole camera route of the showcase scenes in Chrome and counts the
// frames of every second. At High each scene must hold 60 frames a second there (D-554), so the check
// fails when a second presents fewer than 59, or when a longer stretch lacks more than the one frame
// that its border can cut. It measures the route without a break, and beside it each few seconds of
// the route on their own, so the report names the part and the pass that cost the most. It reads the
// hour, the camera and the route's clock back from the scene's own controls. It runs the production
// build of the demos on the computer's own GPU. A flight that the computer alone spoiled flies again,
// up to three times, and the run keeps every try. The computer must stay quiet: start it through the
// job queue, or hold the quiet window yourself. From the repository root:
//   bun run bench:route                                       the whole check: every scene at High, by day, at a low sun and at night, twice
//   bun run bench:route --scenes island --hours day --rounds 1
//   bun run bench:route --preset ultra --rounds 1             for the record: Ultra has no floor
//   bun run bench:route --scenes creek --hours night --effects   then holds the slowest view and turns effects off in turn
// Only the whole check prints `pass`. Any other run says what it judged and what it left out.
// Options:
//   --scenes <list>   scenes of the table in bench/lib/route-scenes.ts: all of them
//   --preset <name>   low, medium, high or ultra: high, the one that must hold the floor
//   --hours <list>    day for the scene's opening hour, low for its evening hour with a low sun,
//                     night, or plain hours of the scene's day: day,low,night
//   --rounds <n>      flights at each hour: 2
//   --size <w>x<h>    the canvas in CSS pixels: 1512x860
//   --ratio <n>       the device pixels in each CSS pixel: 2
//   --part <s>        seconds in each part of the report: 5
//   --seconds <s>     fly the first seconds alone, which judges nothing
//   --effects         after a flight, hold its slowest view and turn one effect off at a time
//   --front           keep the window in view, rather than past the edge of the display
//   --software        draw on the software GPU, to test the tool alone: it judges nothing
// NULL3D_COST_TRIAL=1 skips the wait for a quiet computer, and the run then judges nothing.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Browser, Page } from '@playwright/test';
import { GPU_TIMING_ARGS, launchChromium, SWIFTSHADER_ARGS } from '../packages/cli/src/browser.js';
import type { Engine, FrameMetrics } from '../packages/engine/src/index.ts';
import {
	displayRateProblem,
	launchInWindow,
	mainDisplay,
	mainDisplayHz,
	newParkedPage,
} from '../tests/lib/app-window.ts';
import { chromeForTesting } from '../tests/lib/chrome-for-testing.ts';
import { waitForQuietLoad } from '../tests/lib/cost-runs.ts';
import { PREVIEW_PORT, REPO_ROOT, startPreview } from '../tests/lib/server.ts';
import { refuseInQuietWindow } from '../tools/lib/quiet-window.ts';
import { otherWork, screenSharing } from './lib/other-work';
import { listProcesses } from './lib/process-list';
import {
	answerWithin,
	displayRate,
	type FlightReadings,
	type FlownRoute,
	flightName,
	flightOf,
	flightsTable,
	flyAll,
	flyTries,
	type HudMessage,
	judgeRoute,
	measuredSeconds,
	middleOf,
	offeredEffects,
	outcome,
	type PictureSample,
	partsTable,
	type RouteFlight,
	type RouteHour,
	type RouteOptions,
	type RoutePart,
	routeOptions,
	type SpoiledTry,
	screenLines,
	slowestParts,
	spoiledBy,
	testsTheTool,
	verdictLines,
} from './lib/route';
import { clockHour, ROUTE_SCENES, routeLength } from './lib/route-scenes';
import { sourcesStamp } from './lib/serve';

/** The production build of the demos and the config that makes and serves it. */
const EXAMPLES_DIR = join(REPO_ROOT, 'target/examples');
const EXAMPLES_CONFIG = 'examples/vite.build.config.ts';
const STAMP_FILE = 'sources-stamp.txt';

/** How long a scene may take to start and to settle. The software GPU takes minutes over it. */
const START_TIMEOUT_MS = 900_000;
/**
 * How long the page's thread may take to answer a call, in ms, past the time that the call measures.
 * A page that hangs never answers. The software GPU can hold the thread for a minute.
 */
const ANSWER_MS = 120_000;
/** How long a page may take to close, in ms. */
const CLOSE_MS = 30_000;
/** Time in ms for the scene to take a new hour, a new camera or an effect's change. */
const SETTLE_MS = 1500;
const EFFECT_MS = 700;
/** Seconds that each reading of the held view measures. */
const HELD_SECONDS = 3;

/** The time in ms between two readings of the preset, the resolution and the canvas's size. */
const PICTURE_MS = 250;
/** The time in ms between two readings of the machine's load. */
const LOAD_MS = 5000;
/** How often the check measures the display's rate before a flight goes on without a figure. */
const DISPLAY_TRIES = 3;
/**
 * How long an empty page draws before its frames are timed, how long they are timed, and when the
 * page gives up, in ms. In 5 seconds, a callback that comes 1 ms late moves the rate by a hundredth
 * of a hertz, which keeps 59.94 Hz apart from 60.
 */
const DISPLAY_TIMES = { warmUpMs: 500, timedMs: 5000, limitMs: 30_000 };

/** The groups of the scene's controls that the check reads back during a flight. */
const READ_GROUPS = ['camera', 'hour', 'quality'];

/**
 * The effects that the held view turns off in turn: the group of the page's button, and its id. A
 * scene whose controls lack one keeps it out of the report.
 */
const EFFECTS = [
	['lighting', 'shadows'],
	['lighting', 'contact'],
	['lighting', 'ao'],
	['atmosphere', 'shafts'],
	['atmosphere', 'fog'],
	['atmosphere', 'sky'],
	['post', 'bloom'],
	['post', 'exposure'],
] as const;

/** The running engine, which the page publishes for tools with `?bench`. */
interface ToolPage {
	__null3dEngine?: Pick<
		Engine,
		| 'capabilities'
		| 'measure'
		| 'onSketchMessage'
		| 'postToSketch'
		| 'quality'
		| 'report'
		| 'settled'
	>;
}

/** Builds the demos for production, unless the build there came from the same sources. */
function buildExamples(): void {
	const stamp = sourcesStamp(REPO_ROOT);
	const file = join(EXAMPLES_DIR, STAMP_FILE);
	if (existsSync(file) && readFileSync(file, 'utf8') === stamp) return;
	console.log('Building the demos for production');
	execFileSync('bunx', ['vite', 'build', '--config', EXAMPLES_CONFIG], {
		cwd: REPO_ROOT,
		stdio: ['ignore', 'ignore', 'inherit'],
	});
	writeFileSync(file, stamp);
}

const post = (page: Page, name: string, value: string) =>
	answerWithin(
		page.evaluate(
			([type, data]) => {
				const engine = (globalThis as ToolPage).__null3dEngine;
				if (!engine) throw new Error('the page keeps no engine for tools');
				engine.postToSketch(type, data);
			},
			[name, value] as const,
		),
		ANSWER_MS,
		`the message ${name}`,
	);

/** The figures of a part of the route from the engine's measurement. */
const partOf = (at: number, seconds: number, figures: FrameMetrics): RoutePart => ({
	at,
	seconds,
	gpuMs: figures.gpuMs?.median ?? null,
	gpuP95Ms: figures.gpuMs?.p95 ?? null,
	cpuMs: figures.cpuMs.median,
	longestMs: figures.intervalMs.max,
	triangles: figures.triangles.median,
	draws: figures.drawCalls.median,
	passes: Object.fromEntries((figures.gpuPassMs ?? []).map(({ name, ms }) => [name, ms.median])),
	threads: Object.fromEntries(
		Object.entries(figures.threads).flatMap(([name, thread]) =>
			thread ? [[name, thread.busyMs.median]] : [],
		),
	),
});

/**
 * The times of an empty page's frame callbacks, in ms. Its background changes by one shade on each
 * frame, near white, so a display that slows while nothing moves runs at its full rate unseen. The
 * function runs in the page, so it uses nothing from outside its own body.
 */
function frameTimes({ warmUpMs, timedMs, limitMs }: typeof DISPLAY_TIMES): Promise<number[]> {
	return new Promise((resolve) => {
		const { style } = document.documentElement;
		const times: number[] = [];
		let first: number | undefined;
		const end = () => {
			clearTimeout(limit);
			style.backgroundColor = '';
			resolve(times);
		};
		const limit = setTimeout(end, limitMs);
		const tick = (time: number) => {
			first ??= time;
			style.backgroundColor = style.backgroundColor ? '' : '#fefefe';
			if (time - first >= warmUpMs) times.push(time);
			if (time - first >= warmUpMs + timedMs) end();
			else requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
}

/**
 * The display's rate on an empty page, where no scene slows the callbacks, and what is wrong with it
 * against `expected`, the main display's highest rate, where that is known. A Mac's screen can still
 * rest at a lower rate when the page opens, so a reading that falls short is taken again.
 */
export async function measureDisplay(
	page: Page,
	expected: number | undefined,
): Promise<Pick<FlightReadings, 'displayHz' | 'displayProblem'>> {
	for (let attempt = 1; ; attempt++) {
		const times = await answerWithin(
			page.evaluate(frameTimes, DISPLAY_TIMES),
			DISPLAY_TIMES.limitMs + ANSWER_MS,
			"the reading of the display's rate",
		);
		const displayHz = displayRate(times);
		const shown = displayHz === null ? null : Math.round(displayHz * 100) / 100;
		const displayProblem = expected === undefined ? undefined : displayRateProblem(shown, expected);
		if (!displayProblem || attempt === DISPLAY_TRIES) return { displayHz, displayProblem };
	}
}

/** Opens a scene at a preset and an hour of its day, and waits until it has settled. */
async function openScene(
	browser: Browser,
	url: string,
	{ scene, hour }: { scene: string; hour: RouteHour },
	clock: number,
	options: RouteOptions,
): Promise<
	{ page: Page } & Pick<FlightReadings, 'errors' | 'gpu' | 'displayHz' | 'displayProblem'>
> {
	const [width, height] = options.size;
	const context = { viewport: { width, height }, deviceScaleFactor: options.ratio };
	const page =
		options.front || options.software
			? await browser.newPage(context)
			: await newParkedPage(browser, context);
	const display = await measureDisplay(page, options.software ? undefined : mainDisplayHz());
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('console', (message) => {
		if (message.type() === 'error') errors.push(message.text());
	});
	// Each of the engine's measurements asks Chrome for the memory of the whole page, which every thread
	// must answer. The check reads no memory, so its pages do without: nothing of it runs in a flight.
	await page.addInitScript(() => {
		(performance as { measureUserAgentSpecificMemory?: unknown }).measureUserAgentSpecificMemory =
			undefined;
	});
	// `ui=off` hides the page's sidebar and controls, so the canvas fills the window. The scene still
	// sends its controls to the page, where the check reads them.
	await page.goto(`${url}/?demo=${scene}&preset=${options.preset}&bench&stats=off&ui=off`);
	await page
		.waitForFunction(() => (globalThis as ToolPage).__null3dEngine !== undefined, undefined, {
			timeout: START_TIMEOUT_MS,
		})
		.catch(() => {
			throw new Error(`${scene} did not start: ${errors.join('; ') || 'the page gave no error'}`);
		});
	const settled = page.evaluate(async () => {
		const engine = (globalThis as ToolPage).__null3dEngine;
		if (!engine) throw new Error('the page keeps no engine for tools');
		await engine.settled;
		const { tier } = engine.capabilities;
		const { webgpu, webgl2 } = engine.report;
		const { vendor, architecture, device, description } = webgpu.adapterInfo ?? {};
		const names =
			tier === 'webgl2' ? [webgl2.renderer] : [vendor, architecture, device, description];
		return { tier, name: names.filter(Boolean).join(' ') };
	});
	const gpu = await answerWithin(settled, START_TIMEOUT_MS, `the start of ${scene}`);
	// By day the scene keeps the hour that it opens at, and the flight checks that hour too.
	if (hour !== 'day') await post(page, 'hour', String(clock));
	await page.waitForTimeout(SETTLE_MS);
	return { page, errors, gpu, ...display };
}

/** What `fly` brings back from the page. */
interface Flown extends Pick<FlightReadings, 'measured' | 'messages' | 'pictures' | 'parts'> {
	/** The scene's newest controls, whole. */
	controls: unknown;
}

/**
 * Flies the route once, from its start, and measures it for `seconds`. The measurement starts before
 * the camera goes to the route's start, so the counted seconds hold the whole route.
 */
async function fly(page: Page, seconds: number, part: number): Promise<Flown> {
	const flying = page.evaluate(
		async ({ length, partLength, pictureMs, groups }) => {
			const engine = (globalThis as ToolPage).__null3dEngine;
			const canvas = document.querySelector('canvas');
			if (!engine || !canvas) throw new Error('the page keeps no engine for tools');
			const messages: HudMessage[] = [];
			const pictures: PictureSample[] = [];
			let controls: unknown;
			const start = performance.now();
			const now = () => (performance.now() - start) / 1000;
			const look = () => {
				const { preset, renderScale, lowestTier, pixelRatio } = engine.quality;
				const size = [canvas.clientWidth, canvas.clientHeight] as const;
				pictures.push({ preset, renderScale, lowestTier, pixelRatio, canvas: size });
			};
			const unlisten = engine.onSketchMessage((name, data) => {
				if (name !== 'hud') return;
				controls = data;
				const all = (data as { groups: readonly { name: string }[] }).groups;
				messages.push({
					at: now(),
					data: { groups: all.filter((group) => groups.includes(group.name)) },
				});
			});
			const timer = setInterval(look, pictureMs);
			let flying = true;
			// Every frame took more than 0 ms, so the measurement lists them all.
			const route = engine.measure(length, { slowMs: 0 }).finally(() => {
				flying = false;
			});
			engine.postToSketch('camera', '0');
			const parts: { at: number; seconds: number; figures: FrameMetrics }[] = [];
			while (flying) {
				look();
				const at = now();
				const left = length - at;
				if (left < 1) break;
				const seconds = Math.min(partLength, left);
				parts.push({ at, seconds, figures: await engine.measure(seconds) });
			}
			const { slow = [], ...whole } = await route;
			look();
			clearInterval(timer);
			unlisten();
			const frames = slow.map(({ intervalMs, atMs, gpuMs, threads }) => ({
				ms: intervalMs,
				endMs: atMs,
				gpuMs,
				threads: Object.fromEntries(threads.map(({ name, busyMs }) => [name, busyMs])),
			}));
			return { whole, frames, parts, messages, pictures, controls };
		},
		{
			length: seconds,
			partLength: part,
			pictureMs: PICTURE_MS,
			groups: READ_GROUPS,
		},
	);
	const { whole, parts, ...rest } = await answerWithin(
		flying,
		seconds * 1000 + ANSWER_MS,
		`the measurement of ${seconds} s`,
	);
	const { frames, messages, pictures, controls } = rest;
	return {
		measured: {
			seconds: whole.seconds,
			perSecond: whole.perSecond.map(({ presentedFps }) => presentedFps),
			lostRecords: whole.lostRecords,
			callbackHz: whole.refreshHz,
			frames,
		},
		parts: parts.map(({ at, seconds: length, figures }) => partOf(at, length, figures)),
		messages,
		pictures,
		controls,
	};
}

/** The machine's 1-minute load. */
const loadNow = () => loadavg()[0] as number;

/** What a flight reads of the machine that it runs on. */
export interface Machine {
	/** Waits until the machine is quiet. */
	quiet: () => Promise<void>;
	/** The 1-minute load. */
	load: () => number;
	processes: typeof listProcesses;
}
const THIS_MACHINE: Machine = { quiet: waitForQuietLoad, load: loadNow, processes: listProcesses };

/** Follows the machine's load until the returned function ends it and gives the highest one. */
function watchLoad(load: () => number): () => number {
	let highest = load();
	const look = () => {
		highest = Math.max(highest, load());
	};
	const timer = setInterval(look, LOAD_MS);
	return () => {
		clearInterval(timer);
		look();
		return highest;
	};
}

/**
 * What the held view costs with everything on, and with each effect off in turn that the scene's
 * controls offer.
 */
async function effectCosts(
	page: Page,
	at: number,
	controls: unknown,
): Promise<Record<string, RoutePart>> {
	await post(page, 'camera', at.toFixed(1));
	await post(page, 'camera', 'Manual');
	await page.waitForTimeout(SETTLE_MS);
	const read = async (name: string) => {
		const figures = await answerWithin(
			page.evaluate(
				(seconds) => (globalThis as ToolPage).__null3dEngine?.measure(seconds),
				HELD_SECONDS,
			),
			HELD_SECONDS * 1000 + ANSWER_MS,
			`the measurement of ${HELD_SECONDS} s`,
		);
		if (!figures) throw new Error('the page keeps no engine for tools');
		const held = partOf(at, HELD_SECONDS, figures);
		console.log(
			`  ${name.padEnd(14)} GPU ${held.gpuMs?.toFixed(2) ?? '-'} ms, ${(held.triangles / 1e6).toFixed(2)} million triangles, ${held.draws} draws`,
		);
		return held;
	};
	const costs: Record<string, RoutePart> = { 'all on': await read('all on') };
	for (const [group, id] of offeredEffects(controls, EFFECTS)) {
		await post(page, group, id);
		await page.waitForTimeout(EFFECT_MS);
		costs[`${id} off`] = await read(`${id} off`);
		await post(page, group, id);
		await page.waitForTimeout(EFFECT_MS);
	}
	costs['all on again'] = await read('all on again');
	return costs;
}

/** Opens a scene, flies it once and prints its parts. A flight to fly again holds no slow view. */
export async function flight(
	browser: Browser,
	url: string,
	at: { scene: string; hour: RouteHour; round: number; attempt: number },
	options: RouteOptions,
	folder: string,
	machine = THIS_MACHINE,
): Promise<FlownRoute & { effects?: Record<string, RoutePart> }> {
	if (!options.software) await machine.quiet();
	const before = machine.load();
	const clock = clockHour(at.scene, at.hour);
	const { page, ...readings } = await openScene(browser, url, at, clock, options);
	const close = () => answerWithin(page.close(), CLOSE_MS, 'its close');
	const measure = async () => {
		const loopSeconds = routeLength(at.scene);
		const routeSeconds = options.seconds ?? loopSeconds;
		const processes = machine.processes();
		const highestLoad = watchLoad(machine.load);
		const { controls, ...flown } = await fly(
			page,
			measuredSeconds(routeSeconds),
			options.part,
		).finally(highestLoad);
		const after = machine.processes();
		const result = flightOf(
			{
				...at,
				...readings,
				...flown,
				clock,
				routeSeconds,
				loopSeconds,
				load: [before, highestLoad()],
				otherWork: otherWork(processes, after, process.pid),
				sharing: screenSharing(processes, after),
			},
			options,
		);
		console.log(`\n${flightName(result)}\n\n${partsTable(result).join('\n')}`);
		return { result, controls };
	};
	/** Holds the flight's slowest view and reads what each effect costs there. */
	const hold = async (result: RouteFlight, controls: unknown) => {
		const [slowest] = slowestParts(result);
		if (!options.effects || !slowest || spoiledBy(result, options).length > 0) return {};
		const held = middleOf(result, slowest);
		console.log(`\nHeld at ${held.toFixed(1)} s of the route`);
		const effects = await effectCosts(page, held, controls);
		const picture = `${at.scene}-${at.hour}-${at.round}.png`;
		await page.screenshot({ path: join(folder, picture) });
		return { effects };
	};
	const said = (error: Error) => error.message;
	const { result, controls } = await measure().catch(async (error) => {
		// A page that hangs may not close either. The first error is the one to report.
		await close().catch(said);
		throw error;
	});
	// The route is measured. Nothing that the page does from here on may lose the flight.
	const after = await hold(result, controls).catch((error) => ({ stopped: said(error) }));
	const unclosed = await close().then(() => undefined, said);
	return { flight: result, ...after, ...(unclosed && { unclosed }) };
}

/** A spoiled try, in one line. */
const spoiledText = ({ name, attempt, faults }: SpoiledTry) =>
	`SPOILED: ${name}, try ${attempt}: ${faults.join('; ')}`;

/** The run folder's name: its start in UTC, and the kind of run. */
const runName = (now: Date) =>
	`${now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}-route`;

async function main(): Promise<void> {
	refuseInQuietWindow('The route check');
	const { values } = parseArgs({
		options: {
			scenes: { type: 'string' },
			preset: { type: 'string' },
			hours: { type: 'string' },
			rounds: { type: 'string' },
			size: { type: 'string' },
			ratio: { type: 'string' },
			part: { type: 'string' },
			seconds: { type: 'string' },
			effects: { type: 'boolean' },
			front: { type: 'boolean' },
			software: { type: 'boolean' },
		},
	});
	const options = routeOptions(values, ROUTE_SCENES, Boolean(process.env.NULL3D_COST_TRIAL));
	buildExamples();
	const server = await startPreview(
		EXAMPLES_DIR,
		PREVIEW_PORT,
		'/index.html',
		REPO_ROOT,
		EXAMPLES_CONFIG,
	);
	const browser = options.software
		? await launchChromium({ headless: true, args: [...SWIFTSHADER_ARGS, ...GPU_TIMING_ARGS] })
		: await launchInWindow({ ...chromeForTesting(), args: GPU_TIMING_ARGS });
	const run = runName(new Date());
	const folder = join(REPO_ROOT, 'target/runs', run);
	mkdirSync(folder, { recursive: true });
	const flights: RouteFlight[] = [];
	let stopped: string | undefined;
	const spoiled: SpoiledTry[] = [];
	const display = mainDisplay() ?? null;
	const effects: Record<string, Record<string, RoutePart>> = {};
	const keep = () => {
		const record = { options, browser: browser.version(), display, flights, spoiled, effects };
		writeFileSync(join(folder, 'route.json'), JSON.stringify(record, null, '\t'));
	};
	try {
		stopped = await flyAll(
			options,
			(at) =>
				flyTries(
					flightName(at),
					options,
					(attempt) => flight(browser, server.url, { ...at, attempt }, options, folder),
					(attempt) => {
						spoiled.push(attempt);
						console.log(`\n${spoiledText(attempt)}`);
						keep();
					},
				),
			(done) => {
				flights.push(done.flight);
				if (done.effects) effects[flightName(done.flight)] = done.effects;
				if (done.unclosed) console.error(`\n${flightName(done.flight)}: ${done.unclosed}`);
				keep();
			},
		);
	} finally {
		// A browser that hangs may not close, and the verdict below must print even so.
		const closed = answerWithin(browser.close(), CLOSE_MS, "the browser's close");
		await closed.catch((error: Error) => console.error(`\n${error.message}`));
		await server.stop();
	}
	const verdict = judgeRoute(flights, options);
	console.log(`\n${flightsTable(flights).join('\n')}\n`);
	for (const attempt of spoiled) console.log(spoiledText(attempt));
	for (const line of verdictLines(flights, verdict, options)) console.error(line);
	for (const line of screenLines(display, flights)) console.log(line);
	console.log(`The run is in ${folder}.`);
	if (!testsTheTool(options) && !stopped) console.log(`Keep it with: bun run bench:archive ${run}`);
	const { text, failed } = outcome(verdict, options);
	if (stopped) console.error(`error: the run stopped at ${stopped}`);
	else console.log(text);
	if (failed || stopped) process.exitCode = 1;
}

if (import.meta.main) {
	main().then(
		// A browser that did not close would keep this process open.
		() => process.exit(),
		(error) => {
			console.error(`error: ${(error as Error).message}`);
			process.exit(1);
		},
	);
}
