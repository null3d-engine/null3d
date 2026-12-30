// What each part of a showcase costs the GPU in one held view: opens a scene of the route check, holds
// its camera at a second of the route, and measures the view as it stands, then with one thing changed
// at a time. The table gives the frames, the time between them, and what each GPU pass adds to a
// frame. It judges nothing. From the repository root, on a computer with a GPU:
//   bun --conditions=null3d-source bench/route-cost.ts --at 12 --try 'softShadowSamples=0;bounceRays=0'
//   bun --conditions=null3d-source bench/route-cost.ts --at 12 --query 'without=clouds'
// Options:
//   --scene <name>    creek or island: creek
//   --preset <name>   high
//   --at <s>          the second of the route: 12
//   --try <list>      changes of quality settings, `name=value` with commas between those of one
//                     change and semicolons between changes. Each is undone at the next.
//   --query <text>    more words for the page's address, such as without=clouds or aa=fxaa
//   --seconds <s>     how long each reading takes: 5
//   --size <w>x<h>, --ratio <n>   the canvas: 1512x860 at 2
//   --fly <s>         also times a flight of the route from --at on, for so many seconds, by the
//                     computer's own clock. Each reading then adds the time between frames, the mean
//                     and the longest, and what each pass took in motion. It flies once untimed, then
//                     twice. A held view hides what a moving camera costs, such as work that the
//                     engine spreads over frames, so compare two builds by both.
//   --rows <n>        the costliest passes to list for each reading: 14
//   --hour <h>        an hour of the scene's day, such as 18.8: the scene's opening hour
//   --pictures <dir>  also saves a picture of the view as set and with each change, before the
//                     readings. The scene's clock stands still for all of them, at the same time of
//                     the scene in each build, so the wind, the water, the clouds and the exposure
//                     stand where they stand in the other build's pictures (lib/step-clock.ts).
//   --flight <n>      also flies the three seconds of the route before the view, by steps of one
//                     length whatever the computer's speed, and saves n pictures on the way. The last
//                     one shows the frame in which the camera arrives, and `at-rest` the same view at
//                     the same time once the picture settled. What those two differ in is what the
//                     frames before left in the picture.
//   --burst <n>       also saves n frames in a row that end the flight at the view, and n more once
//                     the camera holds there while the scene's time runs on. burst-look.ts compares
//                     such rows of two builds with a finer picture: error, sharpness and flicker.
//   --step <fps>      the steps of a flight in a second of the scene: 60. A slow computer's flight is
//                     one of 10, and it draws the same frames on a fast one.
//   --clock <s>       the time of the scene at which its pictures stand: 120. Two builds take one time.
//   --held            also saves the view in hold mode (?hold=), which runs the scene from its start
//                     by fixed steps and draws its last frame alone. Two builds agree to the pixel
//                     there, unless their frames differ, and no earlier frame shows in it. It takes
//                     no --hour: name a mood, such as --query mood=Dusk.
// The scene's clock stops while the camera takes its place, so every run stands at one place to the
// last digit, for the readings too. Beside each folder's pictures stand their moments: the scene's
// time, the frame and the camera's pose. --compare reads them and names each pair that differs in
// one. What can still differ in two runs of one build is what the scene remembers from before the
// last three seconds, since each run loads for another time: a slow swell or a cloth, for one.
// To compare the pictures of two builds, copy this file and lib/step-clock.ts into the older one and
// run both with the same options and a folder each. Run one build twice first: what its two folders
// differ in is the floor under any other difference.
//   bun --conditions=null3d-source bench/route-cost.ts --compare out/before,out/after
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { Page } from '@playwright/test';
import { GPU_TIMING_ARGS } from '../packages/cli/src/browser.js';
import { decodePngRgba } from '../packages/cli/src/png.js';
import type { Engine, FrameMetrics, HoldResult } from '../packages/engine/src/index.ts';
import { launchInWindow, newParkedPage } from '../tests/lib/app-window.ts';
import { chromeForTesting } from '../tests/lib/chrome-for-testing.ts';
import { PREVIEW_PORT, REPO_ROOT, startPreview } from '../tests/lib/server.ts';
import {
	type Arrival,
	burstRuns,
	CHANNEL,
	type FlownFrame,
	FRAME_PERIOD,
	flightRuns,
	flightTimes,
	type Moment,
	type Order,
	placeCamera,
	type Run,
	runsTo,
	serveOnStepClock,
} from './lib/step-clock';
import { buildExamples } from './route';

type Settings = Record<string, number | boolean | string>;
interface ToolPage {
	__null3dEngine?: Pick<Engine, 'measure' | 'postToSketch' | 'quality' | 'settled'>;
}

/** What hold mode leaves on its page. */
interface HeldPage {
	__null3dHold?: HoldResult;
}

/** The frame that hold mode drew, as a PNG file in base64. It runs in the page. */
async function heldPicture(): Promise<(Moment & { png: string }) | { error: string }> {
	const held = (globalThis as HeldPage).__null3dHold;
	if (!held?.ok) return { error: held?.error ?? 'the page holds nothing' };
	const { width, height, pixels, time, frame } = held;
	const canvas = new OffscreenCanvas(width, height);
	const image = new ImageData(new Uint8ClampedArray(pixels), width, height);
	canvas.getContext('2d')?.putImageData(image, 0, 0);
	const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
	let text = '';
	for (let k = 0; k < bytes.length; k += 0x8000)
		text += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
	return { now: time, frame, png: btoa(text) };
}

/** The quality settings of one change, such as `fogSlices=32,bounceRays=0`. */
export function changeOf(text: string): Settings {
	return Object.fromEntries(
		text.split(',').map((part) => {
			const [name = '', value = ''] = part.split('=').map((word) => word.trim());
			if (!name || !value) throw new Error(`a change is name=value, and it is ${part}`);
			if (value === 'true' || value === 'false') return [name, value === 'true'];
			return [name, Number.isNaN(Number(value)) ? value : Number(value)];
		}),
	);
}

/** The name that the files of one run share: what the run drew, so no run overwrites another's. */
export function runLabel(run: {
	scene: string;
	preset: string;
	at: number;
	hour?: string;
	query: string;
	step: number;
}): string {
	const parts = [run.scene, run.preset, `${run.at}s`];
	if (run.hour) parts.push(`${run.hour}h`);
	if (run.query) parts.push(run.query);
	if (run.step !== 60) parts.push(`step${run.step}`);
	return fileName(parts.join('-'));
}

/** `text` with an underscore for each run of letters that a file's name does not take. */
const fileName = (text: string): string => text.replace(/[^\w.=-]+/g, '_');

/** How two pictures of one size differ. */
export interface PictureDifference {
	/** The share of the pixels that differ at all, and by more than 2 of 255 levels. */
	any: number;
	seen: number;
	/** The mean difference of a color channel over all pixels, and the largest one, in levels. */
	mean: number;
	most: number;
}

/** How two pictures of RGBA pixels differ, by their color channels. */
export function pictureDifference(a: Uint8Array, b: Uint8Array): PictureDifference {
	if (a.length !== b.length) throw new Error('the two pictures have different sizes');
	const pixels = a.length / 4;
	let [any, seen, sum, most] = [0, 0, 0, 0];
	for (let i = 0; i < a.length; i += 4) {
		let step = 0;
		for (let c = 0; c < 3; c++) {
			const by = Math.abs((a[i + c] as number) - (b[i + c] as number));
			sum += by;
			step = Math.max(step, by);
		}
		if (step > 0) any++;
		if (step > 2) seen++;
		most = Math.max(most, step);
	}
	return { any: any / pixels, seen: seen / pixels, mean: sum / (pixels * 3), most };
}

/** The moment of each picture of a run, by the picture's file. */
type Moments = Record<string, Moment>;

/** The file that holds the moments of a run's pictures. */
const momentsFile = (label: string) => `${label}.moments.json`;

/** How far two cameras may stand apart and still show one place: the rounding of the engine's
 * 32-bit numbers, in meters and in the parts of a rotation's quaternion. */
const CAMERA_METERS = 1e-3;
const CAMERA_TURN = 1e-6;

/** What the pictures `a` and `b` of one name stand apart by, in words, or nothing for one moment. */
export function momentsApart(a: Moment | undefined, b: Moment | undefined): string | undefined {
	if (!a || !b) return 'one of the runs kept no moment for it';
	if (Math.abs(a.now - b.now) > 1e-6)
		return `they show the scene at ${a.now.toFixed(4)} and ${b.now.toFixed(4)} s`;
	if (a.frame % FRAME_PERIOD !== b.frame % FRAME_PERIOD)
		return `their frames ${a.frame} and ${b.frame} stand at different turns`;
	const [from, to] = [a.camera, b.camera];
	if (from && to) {
		const apart = (first: number, end: number) =>
			Math.hypot(...from.slice(first, end).map((value, k) => value - (to[first + k] as number)));
		const [meters, turn] = [apart(0, 3), apart(3, 7)];
		if (meters > CAMERA_METERS || turn > CAMERA_TURN)
			return `their cameras stand ${meters.toFixed(4)} m and ${((turn * 360) / Math.PI).toFixed(4)} degrees apart`;
	}
	return undefined;
}

/** Prints how each picture differs between the folders of two runs. */
function compareFolders(before: string, after: string): void {
	const momentsOf = (folder: string): Moments =>
		Object.assign(
			{},
			...readdirSync(folder)
				.filter((file) => file.endsWith('.moments.json'))
				.map((file) => JSON.parse(readFileSync(join(folder, file), 'utf8')) as Moments),
		);
	const [from, to] = [momentsOf(before), momentsOf(after)];
	const others = new Set(readdirSync(after));
	const files = readdirSync(before).filter((file) => file.endsWith('.png') && others.has(file));
	if (files.length === 0) throw new Error('the two folders share no picture');
	console.log('any pixel | over 2 levels | mean | most | picture');
	for (const file of files) {
		const [a, b] = [before, after].map(
			(folder) => decodePngRgba(readFileSync(join(folder, file)), file).data,
		) as [Uint8Array, Uint8Array];
		const { any, seen, mean, most } = pictureDifference(a, b);
		const apart = momentsApart(from[file], to[file]);
		console.log(
			`${(any * 100).toFixed(3).padStart(8)}% | ${(seen * 100).toFixed(3).padStart(12)}% | ${mean.toFixed(3)} | ${String(most).padStart(4)} | ${file}${apart ? `, NOT ONE MOMENT: ${apart}` : ''}`,
		);
	}
}

/** How long a scene may take over the frames of one order. */
const ORDER_TIMEOUT_MS = 900_000;
/** Frames in which the picture of a still view settles, and the GPU builds what a change needs. */
const SETTLE: readonly Run[] = [{ frames: FRAME_PERIOD / 2, step: 0 }];
/** Time in ms for a change to reach the sketch, for what it builds, and for the last frame to show. */
const POST_MS = 500;
const BUILD_MS = 2500;
const SHOW_MS = 1000;
/** Seconds of the route that a flight flies before the view. */
const FLIGHT_SECONDS = 3;
/** The time of the scene in hold mode, in which its loads end and its wind and water run in. */
const HELD_SECONDS = 3;

/** A second of the route far from the view, where the camera waits out the time before it. */
const awayFrom = (at: number) => (at > 60 ? 10 : 110);
/** Flights that each reading times, after one that brings the route's shaders and maps in. */
const TIMED_FLIGHTS = 2;
/** The time in seconds that a flight's measurement goes on past the flight, for its start. */
const FLIGHT_MARGIN = 1;

let orders = 0;

/** Runs `runs` in the page's scene, and gives the moment at which its clock then stands. */
async function runFrames(page: Page, runs: readonly Run[]): Promise<Moment> {
	const order: Order = { id: ++orders, runs };
	const moment = await page.evaluate(
		([name, order, limit]) =>
			new Promise<Moment | undefined>((resolve) => {
				const channel = new BroadcastChannel(name);
				const end = (moment?: Moment) => {
					clearTimeout(timer);
					channel.close();
					resolve(moment);
				};
				const timer = setTimeout(end, limit);
				channel.onmessage = ({ data }: MessageEvent<Order | Arrival>) => {
					if ('done' in data && data.done === order.id) {
						const { done: _, ...moment } = data;
						end(moment);
					}
				};
				channel.postMessage(order);
			}),
		[CHANNEL, order, ORDER_TIMEOUT_MS] as const,
	);
	if (!moment)
		throw new Error(
			`the scene's clock did not answer in ${ORDER_TIMEOUT_MS / 1000} s: does this build still call step(performance.now()) in its frame loop?`,
		);
	return moment;
}

/** Lets the scene's clock follow the computer's again. */
const releaseClock = (page: Page) =>
	page.evaluate(
		([name, order]) => {
			const channel = new BroadcastChannel(name);
			channel.postMessage(order);
			// A closed channel still delivers what it sent.
			channel.close();
		},
		[CHANNEL, { id: ++orders, runs: null } satisfies Order] as const,
	);

/**
 * Lets the clock go and measures the frames of the next `seconds`. The measurement opens first, so
 * the flight's first frame is its first frame too.
 */
const measureFlight = (page: Page, seconds: number) =>
	page.evaluate(
		([name, order, length]) => {
			const measured = (globalThis as ToolPage).__null3dEngine?.measure(length, { slowMs: 0 });
			const channel = new BroadcastChannel(name);
			channel.postMessage(order);
			channel.close();
			return measured;
		},
		[CHANNEL, { id: ++orders, runs: null } satisfies Order, seconds] as const,
	);

/** What one pass costs: over all frames, and in the frames where it ran. */
export interface PassCost {
	name: string;
	/** Its time spread over all frames, so the passes' figures add up to a frame. */
	perFrame: number;
	/** The middle time of the frames where it ran. */
	whenRun: number;
	/** Its runs in a frame: 0.5 for a pass of every second frame, 2 for a name that runs twice. */
	share: number;
}

/**
 * The cost of each pass of `figures`, the costliest first, without the gaps between passes. A pass
 * that skips frames, such as a shadow map that is kept, has readings of the frames where it ran
 * alone. The timer moves along the frame in turns and gives each pass the same part of them, so a
 * pass that runs in every frame has a reading in few of them too. The opaque pass runs in every
 * frame, so each share counts against its readings.
 */
export function passCosts(figures: Pick<FrameMetrics, 'gpuPassMs'>): PassCost[] {
	const passes = (figures.gpuPassMs ?? []).filter(({ name }) => name !== 'between passes');
	const every = passes.find(({ name }) => name === 'opaque')?.ms.count ?? 0;
	return passes
		.map(({ name, ms }) => {
			const share = every > 0 ? ms.count / every : 1;
			return { name, perFrame: ms.mean * share, whenRun: ms.median, share };
		})
		.sort((a, b) => b.perFrame - a.perFrame);
}

/** Prints what each pass adds to a frame, the `rows` costliest first. */
function printPasses(figures: FrameMetrics, rows: number): void {
	const costs = passCosts(figures);
	const sum = costs.reduce(
		(all, { name, perFrame }) => all + (name === 'copies' ? 0 : perFrame),
		0,
	);
	console.log(
		`  what each pass adds to a frame, ${sum.toFixed(1)} ms in all but the copies, which hold the wait for the frame before:`,
	);
	for (const { name, perFrame, whenRun, share } of costs.slice(0, rows)) {
		const some =
			share < 0.995
				? `, ${whenRun.toFixed(2)} in the ${Math.round(share * 100)}% of frames where it ran`
				: '';
		console.log(`  ${name.padEnd(28)} ${perFrame.toFixed(2).padStart(7)} ms${some}`);
	}
}

/** The frame times of a flight over `seconds` of the route from `at`, in words. */
export function flightLine(frames: readonly FlownFrame[], at: number, seconds: number): string {
	const times = flightTimes(frames, seconds);
	const ms = (value: number) => value.toFixed(1);
	const short = seconds - times.flown > 0.3 ? `, ONLY ${times.flown.toFixed(1)} s OF IT` : '';
	return `flown from ${at} to ${at + seconds} s${short}: ${ms(times.mean)} ms between frames in the mean, ${ms(times.median)} in the middle, ${ms(times.p95)} for 95 of 100, ${ms(times.worst)} at worst, ${(at + times.worstAt).toFixed(1)} s into the route, ${times.frames} frames`;
}

async function main(): Promise<void> {
	const { values } = parseArgs({
		options: {
			scene: { type: 'string', default: 'creek' },
			preset: { type: 'string', default: 'high' },
			at: { type: 'string', default: '12' },
			try: { type: 'string', default: '' },
			query: { type: 'string', default: '' },
			seconds: { type: 'string', default: '5' },
			size: { type: 'string', default: '1512x860' },
			ratio: { type: 'string', default: '2' },
			rows: { type: 'string', default: '14' },
			hour: { type: 'string' },
			pictures: { type: 'string' },
			flight: { type: 'string', default: '0' },
			burst: { type: 'string', default: '0' },
			fly: { type: 'string', default: '0' },
			step: { type: 'string', default: '60' },
			clock: { type: 'string', default: '120' },
			held: { type: 'boolean', default: false },
			compare: { type: 'string' },
		},
	});
	if (values.compare) {
		const [before, after] = values.compare.split(',');
		if (!before || !after) throw new Error('--compare takes two folders with a comma between them');
		return compareFolders(resolve(before), resolve(after));
	}
	const changes = values.try.split(';').filter(Boolean);
	const [width = 1512, height = 860] = values.size.split('x').map(Number);
	const flight = Number(values.flight);
	const burst = Number(values.burst);
	const fps = Number(values.step);
	const at = Number(values.at);
	const fly = Number(values.fly);
	if (!(fly >= 0)) throw new Error('--fly takes seconds of the route, such as 10');
	if ((flight > 0 || burst > 0 || values.held) && !values.pictures)
		throw new Error('--flight, --burst and --held need a folder in --pictures');
	if (values.held && values.hour)
		throw new Error('--held takes no --hour: name a mood, such as --query mood=Dusk');
	const folder = values.pictures && resolve(values.pictures);
	if (folder) mkdirSync(folder, { recursive: true });
	buildExamples();
	const server = await startPreview(
		`${REPO_ROOT}/target/examples`,
		PREVIEW_PORT,
		'/index.html',
		REPO_ROOT,
		'examples/vite.build.config.ts',
	);
	const stepped = serveOnStepClock(server.url);
	const browser = await launchInWindow({ ...chromeForTesting(), args: GPU_TIMING_ARGS });
	try {
		const open = async (address: string, more = '') => {
			const page = await newParkedPage(browser, {
				viewport: { width, height },
				deviceScaleFactor: Number(values.ratio),
			});
			page.on('pageerror', (error) => console.error(`page error: ${error.message}`));
			page.on('console', (message) => {
				if (message.type() === 'error') console.error(`page: ${message.text()}`);
			});
			const query = values.query ? `&${values.query}` : '';
			await page.goto(
				`${address}/?demo=${values.scene}&preset=${values.preset}&bench&stats=off&ui=off&gpu-samples=turns${more}${query}`,
			);
			return page;
		};
		const label = runLabel({ ...values, at, step: fps });
		const moments: Moments = {};
		/** Keeps a picture of the page, or `png`, with the moment that it shows. */
		const save = async (page: Page, name: string, moment: Moment, png?: Buffer) => {
			if (!folder) return;
			const file = fileName(`${label}-${name}.png`);
			if (png) writeFileSync(join(folder, file), png);
			else {
				await page.waitForTimeout(SHOW_MS);
				await page.screenshot({ path: join(folder, file) });
			}
			moments[file] = moment;
			writeFileSync(join(folder, momentsFile(label)), JSON.stringify(moments, null, '\t'));
			console.log(`${file}: ${moment.now.toFixed(3)} s of the scene, frame ${moment.frame}`);
		};
		if (values.held) {
			const from = Math.max(0, at - HELD_SECONDS);
			const page = await open(server.url, `&hold=${HELD_SECONDS}&at=${from}`);
			await page.waitForFunction(() => (globalThis as HeldPage).__null3dHold, undefined, {
				timeout: ORDER_TIMEOUT_MS,
			});
			const held = await page.evaluate(heldPicture);
			if ('error' in held) throw new Error(`the scene did not hold: ${held.error}`);
			await save(page, 'held', held, Buffer.from(held.png, 'base64'));
			await page.close();
		}
		const page = await open(stepped.url);
		await page.waitForFunction(
			() => (globalThis as ToolPage).__null3dEngine !== undefined,
			undefined,
			{ timeout: 300_000 },
		);
		await page.evaluate(() => (globalThis as ToolPage).__null3dEngine?.settled);
		const post = (name: string, value: unknown) =>
			page.evaluate(
				([type, data]) =>
					(globalThis as ToolPage).__null3dEngine?.postToSketch(type as string, data),
				[name, value] as const,
			);
		if (values.hour) await post('hour', values.hour);
		/** Puts the camera at `seconds` of the route, where it stays, or flies on from there. */
		const place = (seconds: number, stays: boolean) =>
			placeCamera({ freeze: () => runFrames(page, []), post }, seconds, stays);
		if (stepped.changed.length === 0)
			throw new Error('no script of this build holds the frame loop that the step clock drives');
		/** Draws the view until its picture stands, with the scene's time still. */
		const settle = async () => {
			await page.waitForTimeout(POST_MS);
			await runFrames(page, SETTLE);
			await page.waitForTimeout(BUILD_MS);
			return runFrames(page, SETTLE);
		};
		if (folder) {
			// The view brings its shaders and maps in. The camera then waits far away, and cuts back to
			// the view for the steady seconds. Each run so takes the same steps from the same cut on, and
			// ends at one time of the scene however long it loaded.
			await place(at, true);
			const loaded = await settle();
			const [wait, steady] = runsTo(loaded, Number(values.clock), fps) as [Run, Run];
			await place(awayFrom(at), true);
			await runFrames(page, [wait]);
			await place(at, true);
			await runFrames(page, [steady]);
			await save(page, 'as set', await settle());
			for (const change of changes) {
				await post('settings', changeOf(change));
				await save(page, change, await settle());
			}
			if (changes.length > 0) await post('settings', {});
			if (flight > 0) {
				const from = Math.max(0, at - FLIGHT_SECONDS);
				const parts = flightRuns(at - from, fps, flight);
				// The first pass over these seconds brings their shaders and maps in, so the second one
				// shows only what the motion does.
				for (const saved of [false, true]) {
					await place(from, false);
					await settle();
					for (const [n, part] of parts.entries()) {
						const moment = await runFrames(page, [part]);
						if (saved) await save(page, `flight-${n + 1}`, moment);
					}
				}
				await post('camera', 'Manual');
				await save(page, 'at-rest', await settle());
			}
			if (burst > 0) {
				const from = Math.max(0, at - FLIGHT_SECONDS);
				const [way, ...row] = burstRuns(at - from, fps, burst);
				if (!way) throw new Error('a burst flies some frames first');
				for (const saved of [false, true]) {
					await place(from, false);
					await settle();
					await runFrames(page, [way]);
					for (const [n, one] of row.entries()) {
						const moment = await runFrames(page, [one]);
						if (saved) await save(page, `flown-${n + 1}`, moment);
					}
				}
				await post('camera', 'Manual');
				await settle();
				for (const [n, one] of row.entries())
					await save(page, `held-${n + 1}`, await runFrames(page, [one]));
			}
		}
		const read = async (name: string) => {
			await place(at, true);
			await releaseClock(page);
			await page.waitForTimeout(2500);
			const figures = await page.evaluate(
				(seconds) => (globalThis as ToolPage).__null3dEngine?.measure(seconds),
				Number(values.seconds),
			);
			const quality = await page.evaluate(() => (globalThis as ToolPage).__null3dEngine?.quality);
			if (!figures) throw new Error('the page keeps no engine for tools');
			console.log(
				`\n${name}: ${figures.presentedFps.toFixed(1)} frames a second, ${figures.intervalMs.median.toFixed(1)} ms between frames, CPU ${figures.cpuMs.median.toFixed(1)} ms, ${figures.drawCalls.median} draws, ${quality?.preset}, ratio ${quality?.pixelRatio}, scale ${quality?.renderScale}, ${quality?.antialias}`,
			);
			printPasses(figures, Number(values.rows));
			for (let n = 0; fly > 0 && n <= TIMED_FLIGHTS; n++) {
				await place(at, false);
				await settle();
				const flown = await measureFlight(page, fly + FLIGHT_MARGIN);
				if (!flown || n === 0) continue;
				console.log(`${name}, ${flightLine(flown.slow ?? [], at, fly)}`);
				if (n === TIMED_FLIGHTS) printPasses(flown, Number(values.rows));
			}
		};
		await read('as set');
		for (const change of changes) {
			await post('settings', changeOf(change));
			await read(change);
		}
		if (changes.length > 0) {
			await post('settings', {});
			await read('as set, again');
		}
	} finally {
		await browser.close();
		await stepped.stop();
		await server.stop();
	}
}

if (import.meta.main)
	main().catch((error) => {
		console.error(`error: ${(error as Error).message}`);
		process.exit(1);
	});
