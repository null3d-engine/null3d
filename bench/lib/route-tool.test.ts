// The route check's tool on a stand-in for the browser's page. The page runs the tool's own page
// functions in this process, against a stand-in engine that plays the real camera code of the
// showcases on a clock of its own. So the test shows what the tool sends to the page and what it
// reads back. It shows nothing of a real page's frames.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Browser, Page } from '@playwright/test';
import { createCinematic } from '../../examples/lib/cinematic';
import { SHOTS } from '../../examples/showcase/creek/route';
import { StandInCamera } from '../../tests/pages/lib/stand-in-cameras';
import { flight, type Machine, measureDisplay } from '../route';
import { flightFaults, flightMiss, type RoutePart, routeOptions, slowestParts } from './route';
import { clockHour, ROUTE_SCENES } from './route-scenes';

/** The faults that a test can plant in the page. */
interface Plant {
	/** A message that the scene ignores, as if its name had changed. */
	ignores?: string;
	/** The camera waits in Manual. */
	manual?: boolean;
	/** An error that the page prints as it opens. */
	error?: string;
	/** The render scale while the flight is between these seconds, and 1 at any other time. */
	dip?: readonly [number, number];
	/** The share of its true speed that the scene's clock runs at. */
	speed?: number;
	/** The display's rate at each reading of it, in hertz. */
	displayHz?: number[];
	/** The time that each frame takes, in seconds: the GPU works through nearly all of it. */
	frame?: number;
	/** Whether the page hangs on a call with this value, and so never answers it. */
	hangs?: (value: unknown) => boolean;
	/** The page does not close, though it answers every call. */
	staysOpen?: boolean;
	/** The machine's 1-minute load at each reading of it, the last one for good. */
	loads?: number[];
}

const FRAME = 1 / 60;
/** The most that the engine counts for one frame, in seconds. */
const MAX_STEP = 0.25;
/** From this length in ms, a timer is the tool's own limit on a page that hangs. */
const TOOL_LIMIT_MS = 30_000;
/** Chrome's measurement of the page's memory, which the engine's own measurement calls. */
type MemoryPage = { measureUserAgentSpecificMemory?: unknown };
let memoryReads = 0;
const real = {
	document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
	frame: Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame'),
	now: performance.now,
	setInterval: globalThis.setInterval,
	clearInterval: globalThis.clearInterval,
	setTimeout: globalThis.setTimeout,
	log: console.log,
};
let printed: string[] = [];
/** The camera's messages that the tool sent to the scene. */
let cameras: string[] = [];
/** The tool's limits in ms that ran out on a page that hangs. */
let limits: number[] = [];
/** How often the tool asked the page to close. */
let closes = 0;

beforeEach(() => {
	printed = [];
	memoryReads = 0;
	cameras = [];
	limits = [];
	closes = 0;
	console.log = (text: string) => printed.push(text);
});

afterEach(() => {
	console.log = real.log;
	performance.now = real.now;
	Reflect.deleteProperty(performance, 'measureUserAgentSpecificMemory');
	globalThis.setInterval = real.setInterval;
	globalThis.clearInterval = real.clearInterval;
	globalThis.setTimeout = real.setTimeout;
	for (const [name, was] of [
		['document', real.document],
		['requestAnimationFrame', real.frame],
	] as const)
		if (was) Object.defineProperty(globalThis, name, was);
		else Reflect.deleteProperty(globalThis, name);
	Reflect.deleteProperty(globalThis, '__null3dEngine');
});

/** The statistics of a value that never changes. */
const even = (value: number) => ({
	min: value,
	max: value,
	mean: value,
	median: value,
	p95: value,
	p99: value,
	count: 1,
});

/** A browser whose one page plays the Creek's route, with a fault planted in it. */
function standIn(plant: Plant = {}): { browser: Browser; page: Page; addresses: string[] } {
	const addresses: string[] = [];
	const time = { now: 0 };
	const length = plant.frame ?? FRAME;
	const step = Math.min(length, MAX_STEP) * (plant.speed ?? 1);
	let clock = 0;
	let hour = clockHour('creek', 'day');
	const readers = new Set<(name: string, data: unknown) => void>();
	const context = {
		input: {
			wasPressed: () => false,
			isDown: () => false,
			pointer: { wheel: 0, pinch: 0, buttons: 0, x: 0, y: 0, locked: false, isTouch: false },
			touches: [],
		},
		time,
		page: {
			post: (name: string, data: unknown) => {
				for (const reader of readers) reader(name, data);
			},
			onMessage: () => () => {},
		},
		engine: { viewport: { width: 1512, height: 860, pixelRatio: 2 } },
		scene: { raycast: () => false },
	};
	const film = createCinematic(context as never, new StandInCamera() as never, {
		shots: SHOTS,
		target: [0, 5, 0],
		groups: () => [
			{
				name: 'hour',
				title: 'Time of day',
				radio: false,
				buttons: [],
				slider: { min: 0, max: 24, step: 0.05, value: hour, live: false, marks: [], tip: '' },
			},
			{
				name: 'quality',
				title: 'Quality',
				radio: true,
				buttons: [],
				governor: { runs: false, steps: 0 },
			},
		],
	});
	// The page's timers follow the stand-in's clock, as a measurement of seconds takes far less here.
	const timers = new Map<number, { run: () => void; every: number; due: number }>();
	let turns: { at: number; hour: number } | undefined;
	const play = () => {
		clock += length;
		if (turns && clock >= turns.at) hour = turns.hour;
		for (const timer of timers.values())
			if (clock * 1000 >= timer.due) {
				timer.due += timer.every;
				timer.run();
			}
		time.now += step;
		film.update(step);
	};
	for (let k = 0; k < 90; k++) play();
	if (plant.manual) film.select('Manual');

	let measuring = 0;
	/** Plays frames while a measurement waits, as many measurements as there are. */
	const measure = async (seconds: number, options?: { slowMs?: number }) => {
		if ((performance as MemoryPage).measureUserAgentSpecificMemory) memoryReads++;
		const from = clock;
		measuring++;
		const mine = measuring;
		while (clock - from < seconds) {
			// The last measurement plays on once the first one has ended.
			if (mine === 1 || measuring === 1) play();
			await new Promise((resolve) => setImmediate(resolve));
		}
		measuring--;
		return {
			seconds,
			// A slow scene slows more with each second, so its slowest part comes late.
			perSecond: Array.from({ length: Math.floor(seconds) }, (_, second) => ({
				presentedFps: plant.frame ? 20 - second : 60,
				completedFps: 60,
			})),
			intervalMs: even(1000 / 60),
			cpuMs: even(2),
			gpuMs: null,
			triangles: even(1000),
			drawCalls: even(10),
			threads: {},
			lostRecords: 0,
			refreshHz: 60,
			// The engine times one frame in eleven on the GPU.
			slow: Array.from({ length: Math.round(seconds / length) }, (_, k) => ({
				intervalMs: length * 1000,
				atMs: (k + 0.5) * length * 1000,
				gpuMs: k % 11 !== 0 ? null : plant.frame ? 950 * plant.frame : 7,
				threads: [
					{ name: 'sketch-worker', busyMs: 2 },
					{ name: 'render-worker', busyMs: k === 200 ? 5 : 3 },
				],
			})).filter(({ intervalMs }) => intervalMs > (options?.slowMs ?? Number.POSITIVE_INFINITY)),
		};
	};
	let size = [0, 0];
	const started = clock;
	const engine = {
		capabilities: { tier: 'webgpu' },
		report: {
			webgpu: {
				adapterInfo: { vendor: 'apple', architecture: 'metal-3', device: '', description: '' },
			},
			webgl2: { renderer: 'another name' },
		},
		settled: Promise.resolve(),
		measure,
		quality: {
			preset: 'high',
			lowestTier: false,
			pixelRatio: 2,
			get renderScale() {
				const at = clock - started;
				return plant.dip && at > plant.dip[0] && at < plant.dip[1] ? 0.8 : 1;
			},
		},
		onSketchMessage: (reader: (name: string, data: unknown) => void) => {
			readers.add(reader);
			return () => readers.delete(reader);
		},
		postToSketch: (name: string, value: string) => {
			if (name === plant.ignores) return;
			if (name === 'camera') {
				cameras.push(value);
				film.select(value);
			}
			// The scene takes a second to show another hour, as it eases its light.
			if (name === 'hour') turns = { at: clock + 1, hour: Number(value) };
		},
	};

	const rates = [...(plant.displayHz ?? [60])];
	let ticks = 0;
	Object.assign(globalThis, {
		document: {
			documentElement: { style: {} },
			querySelector: () => ({ clientWidth: size[0], clientHeight: size[1] }),
		},
		requestAnimationFrame: (callback: (time: number) => void) => {
			setImmediate(() => callback((++ticks * 1000) / (rates[0] as number)));
			return ticks;
		},
	});
	performance.now = () => clock * 1000;
	Object.assign(performance, { measureUserAgentSpecificMemory: async () => ({ bytes: 0 }) });
	let timerIds = 0;
	Object.assign(globalThis, {
		setInterval: (run: () => void, every: number) => {
			timers.set(++timerIds, { run, every, due: clock * 1000 + every });
			return timerIds;
		},
		clearInterval: (id: number) => timers.delete(id),
	});

	let hung = false;
	// A page that hangs holds the stand-in's clock too, so the tool's limits on it run out at once.
	globalThis.setTimeout = ((run: () => void, ms: number) => {
		if (!hung || ms < TOOL_LIMIT_MS) return real.setTimeout(run, ms);
		limits.push(ms);
		return real.setTimeout(run, 0);
	}) as typeof setTimeout;

	const handlers: Record<string, (value: unknown) => void> = {};
	let viewport = { width: 0, height: 0 };
	const page = {
		on: (name: string, handler: (value: unknown) => void) => {
			handlers[name] = handler;
		},
		addInitScript: async (run: () => void) => run(),
		goto: async (address: string) => {
			addresses.push(address);
			// The page's sidebar takes 240 points of the window, unless `ui=off` hides it.
			const sidebar = new URL(address).searchParams.get('ui') === 'off' ? 0 : 240;
			size = [viewport.width - sidebar, viewport.height];
			Object.assign(globalThis, { __null3dEngine: engine });
			if (plant.error) handlers.console?.({ type: () => 'error', text: () => plant.error });
		},
		waitForFunction: async (holds: () => boolean) => {
			if (!holds()) throw new Error('timeout');
		},
		waitForTimeout: async (ms: number) => {
			for (const end = clock + ms / 1000; clock < end; ) play();
		},
		evaluate: async (run: (value: unknown) => unknown, value: unknown) => {
			if (hung || plant.hangs?.(value)) {
				hung = true;
				return new Promise(() => {});
			}
			const result = await run(value);
			if (addresses.length === 0 && rates.length > 1) rates.shift();
			return result;
		},
		screenshot: async () => {},
		close: () => {
			closes++;
			hung ||= plant.staysOpen === true;
			return hung ? new Promise(() => {}) : Promise.resolve();
		},
	};
	const browser = {
		newPage: async (options: { viewport: typeof viewport }) => {
			viewport = options.viewport;
			return page;
		},
	};
	return { browser: browser as never, page: page as never, addresses };
}

const OPTIONS = routeOptions(
	{ software: true, seconds: '6', scenes: 'creek', part: '2' },
	ROUTE_SCENES,
);

/** Flies the stand-in at an hour, on a machine with a load of its own. */
async function fly(plant: Plant = {}, hour: 'day' | 'night' = 'night', options = OPTIONS) {
	const { browser, addresses } = standIn(plant);
	const at = { scene: 'creek', hour, round: 1, attempt: 1 } as const;
	const loads = [...(plant.loads ?? [2])];
	const machine: Machine = {
		quiet: async () => {},
		load: () => (loads.length > 1 ? (loads.shift() as number) : (loads[0] as number)),
		processes: () => ({
			atMs: 0,
			processes: [{ pid: 7, ppid: 1, cpuPercent: 0, cpuSeconds: 0, name: '/a/screensharingd' }],
		}),
	};
	const done = await flight(browser, 'http://localhost:1', at, options, '', machine);
	const { flight: flown } = done;
	return { flown, faults: flightFaults(flown, options), addresses, done };
}

describe('a flight', () => {
	it('gives a figure on a page that does what the tool asks', async () => {
		const { flown, faults, addresses } = await fly();
		expect(faults).toEqual([]);
		expect(flightMiss(flown)).toBeUndefined();
		expect(flown).toMatchObject({ clock: 22, canvas: [1512, 860], routeSeconds: 6 });
		expect(flown.displayHz).toBeCloseTo(60, 6);
		expect(flown.track.hours).toEqual([22, 22]);
		expect(flown.gpu).toEqual({ tier: 'webgpu', name: 'apple metal-3' });
		expect(flown.sharing).toEqual(['screensharingd']);
		expect(flown.seconds[3]).toMatchObject({ at: 3, frames: 60, gpuMs: 7, cpuMs: 3, cpuMaxMs: 5 });
		expect(flown.parts.map(({ at }) => Math.round(at))).toEqual([0, 2, 4, 6]);
		expect(addresses).toEqual([
			'http://localhost:1/?demo=creek&preset=high&bench&stats=off&ui=off',
		]);
		expect(printed.join('\n')).toContain('creek at night, round 1');
		// Chrome's measurement of the memory takes time of every thread.
		expect(memoryReads).toBe(0);
		expect(closes).toBe(1);
	});

	it('keeps the load before the flight, and the highest during it', async () => {
		const { flown, faults } = await fly({ loads: [2, 3, 14, 4] });
		expect(flown.load).toEqual([2, 14]);
		expect(faults).toEqual([]);
	});

	it('keeps the hour that the scene opens at by day', async () => {
		const { flown, faults } = await fly({ ignores: 'hour' }, 'day');
		expect(faults).toEqual([]);
		expect(flown.clock).toBe(9);
	});

	it.each([
		['a scene that ignores the hour', { ignores: 'hour' }, 'the scene stood at 9.00 to 9.00 h'],
		['a scene that ignores the camera', { ignores: 'camera' }, 'the camera did not go to'],
		['a camera in Manual', { manual: true }, 'the scene sent none of its controls'],
		['a clock that runs slow', { speed: 0.8 }, "the route's clock moved by"],
		['a page error', { error: 'lost the GPU' }, 'the page reported an error: lost the GPU'],
		['a resolution that dips', { dip: [2.5, 3.5] }, 'the engine drew at 0.8 of the full'],
	] as [string, Plant, string][])('gives no figure for %s', async (_name, plant, fault) => {
		const { faults } = await fly(plant);
		expect(faults.some((one) => one.startsWith(fault))).toBe(true);
	});
});

describe('the slowest view', () => {
	it('is held at the place that a slow camera had reached, not at the wall clock', async () => {
		const { flown } = await fly({ frame: 0.5 }, 'night', { ...OPTIONS, effects: true });
		expect(flown.track.behind).toBeGreaterThan(2);
		const [start, held, mode] = cameras;
		expect([start, mode]).toEqual(['0', 'Manual']);
		const [slowest] = slowestParts(flown) as [RoutePart];
		const wall = slowest.at + slowest.seconds / 2;
		expect(wall).toBeGreaterThan(4);
		expect(Number(held)).toBeGreaterThan(0.3 * wall);
		expect(Number(held)).toBeLessThan(0.7 * wall);
	});
});

describe('a page that hangs', () => {
	it.each([
		["the reading of the display's rate", (value: unknown) => 'timedMs' in Object(value), 150],
		['the start of creek', (value: unknown) => value === undefined, 900],
		['the message hour', (value: unknown) => Array.isArray(value), 120],
		['the measurement of 8 s', (value: unknown) => 'partLength' in Object(value), 128],
	] as [string, (value: unknown) => boolean, number][])(
		'ends the run at %s',
		async (what, hangs, seconds) => {
			// Bun's `rejects` waits without letting the stand-in's frames play on, so read the error here.
			const error = await fly({ hangs }, 'night', { ...OPTIONS, effects: true }).then(
				() => undefined,
				(reason: Error) => reason.message,
			);
			expect(error).toBe(`the page hung: ${what} took over ${seconds} s`);
			expect(limits[0]).toBe(seconds * 1000);
			// Before the page opens a scene there is nothing to close; after it, the page must go.
			expect(closes).toBe(what === 'the measurement of 8 s' ? 1 : 0);
		},
	);

	it('keeps the flight when the held view hangs after it, and still asks the page to close', async () => {
		const hangs = (value: unknown) => value === 3;
		const { done, faults } = await fly({ hangs }, 'night', { ...OPTIONS, effects: true });
		expect(faults).toEqual([]);
		expect(done.stopped).toBe('the page hung: the measurement of 3 s took over 123 s');
		expect(done.unclosed).toBe('the page hung: its close took over 30 s');
		expect(closes).toBe(1);
	});

	it('keeps the flight when the page does not close after it', async () => {
		const { done, faults } = await fly({ staysOpen: true });
		expect(faults).toEqual([]);
		expect(done).toMatchObject({ unclosed: 'the page hung: its close took over 30 s' });
		expect(done.stopped).toBeUndefined();
		expect(closes).toBe(1);
	});
});

describe('the display', () => {
	it('is measured again while its screen still rests at a lower rate', async () => {
		const { page } = standIn({ displayHz: [60, 120, 60] });
		const { displayHz, displayProblem } = await measureDisplay(page, 120);
		expect(displayHz).toBeCloseTo(120, 6);
		expect(displayProblem).toBeUndefined();
	});

	it('gives its problem once it stays slow', async () => {
		const { page } = standIn({ displayHz: [60] });
		const { displayProblem } = await measureDisplay(page, 120);
		expect(displayProblem).toBe('the display ran at 60 Hz (expected 120)');
	});
});
