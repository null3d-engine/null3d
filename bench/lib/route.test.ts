import { describe, expect, it } from 'bun:test';
import { countPerSecond } from '../../packages/engine/src/shared/stats';
import { BusyComputerError } from '../../tests/lib/cost-runs';
import {
	answerWithin,
	displayRate,
	FLIGHT_TRIES,
	type FlightReadings,
	type FrameTime,
	flightFaults,
	flightMiss,
	flightOf,
	flightsTable,
	flyAll,
	flyTries,
	type HudMessage,
	judgeRoute,
	leftOut,
	longestText,
	measuredSeconds,
	middleOf,
	missedSeconds,
	missLines,
	neededFrames,
	offeredEffects,
	outcome,
	type PictureSample,
	partFloor,
	partsTable,
	type RouteFlight,
	type RouteTrack,
	type RouteValues,
	routeOptions as readOptions,
	routeCounts,
	type SpoiledTry,
	screenLines,
	shortStretch,
	shownRate,
	slowedFrames,
	slowestParts,
	slowSeconds,
	spoiledBy,
	trackOf,
	verdictLines,
	worstPicture,
} from './route';
import { routeFlight, routePart } from './route-fixture';

/** The options of a run, in a whole check of these two scenes. */
const routeOptions = (values: RouteValues, trial?: boolean) =>
	readOptions(values, ['creek', 'island'], trial);

const HIGH = routeOptions({});
/** A run of one flight, the fixture's. */
const ONE = routeOptions({ scenes: 'island', hours: 'day', rounds: '1' });
const VIDEO_HZ = 60_000 / 1001;

/** Every flight of a run, each one whole. */
const flightsOf = ({ scenes, hours, rounds }: typeof HIGH): RouteFlight[] =>
	Array.from({ length: rounds }, (_, k) => k + 1).flatMap((round) =>
		scenes.flatMap((scene) => hours.map((hour) => routeFlight({ scene, hour, round }))),
	);

const withSecond = (at: number, frames: number) =>
	Array.from({ length: 11 }, (_, second) => (second === at ? frames : 60));

/** The frames of each second for frames that follow each other at these intervals, in ms. */
const secondsOf = (intervals: readonly number[]) => countPerSecond(intervals);

describe('judgeRoute', () => {
	it('passes a whole check whose every second holds the floor', () => {
		const verdict = judgeRoute(flightsOf(HIGH), HIGH);
		expect(verdict).toEqual({
			faults: [],
			misses: [],
			judgesNothing: [],
			leftOut: [],
			passed: true,
		});
		expect(outcome(verdict, HIGH)).toEqual({ text: 'pass', failed: false });
	});

	it('fails a whole check for one slow second in one flight', () => {
		const flights = flightsOf(HIGH);
		flights[11] = routeFlight({ hour: 'night', round: 2, perSecond: withSecond(7, 41) });
		const verdict = judgeRoute(flights, HIGH);
		expect(verdict.misses).toEqual([
			'island at night, round 2: 1 of 11 seconds under 59 frames, the worst 41 at 7 s',
		]);
		expect(verdict.passed).toBe(false);
		expect(outcome(verdict, HIGH).failed).toBe(true);
	});

	it('names the flights that a run which stopped early lacks, and passes none', () => {
		const flights = flightsOf(HIGH);
		const verdict = judgeRoute(flights.slice(0, 1), HIGH);
		expect(verdict.passed).toBe(false);
		expect(verdict.faults).toHaveLength(11);
		expect(verdict.faults[0]).toBe('creek at a low sun, round 1: the flight did not run');
		expect(judgeRoute([], HIGH).faults).toHaveLength(12);
	});

	it('compares the flights by name and not by their number', () => {
		const flights = flightsOf(HIGH);
		flights[11] = routeFlight({ scene: 'creek' });
		expect(judgeRoute(flights, HIGH).faults).toEqual([
			'island at night, round 2: the flight did not run',
			'creek by day, round 1: the flight is there twice',
		]);
		const extra = routeFlight({ hour: 19 });
		expect(judgeRoute([routeFlight(), extra], ONE).faults).toEqual([
			'island at 19 h, round 1: the run does not name this flight',
		]);
	});

	it.each([
		[{ scenes: 'creek' }, 'Not judged: island.'],
		[{ hours: 'day,night' }, 'Not judged: the route at a low sun.'],
		[{ hours: 'day,19,22' }, 'Not judged: the route at a low sun, the route at night.'],
		[{ rounds: '1' }, 'Not judged: round 2.'],
		[{ size: '320x200' }, 'Not judged: a canvas of 1512 by 860 points at 2 pixels each.'],
		[{ ratio: '1' }, 'Not judged: a canvas of 1512 by 860 points at 2 pixels each.'],
	] as [RouteValues, string][])(
		'says what a run with %o left out, and never pass',
		(values, left) => {
			const options = routeOptions(values);
			const flights = flightsOf(options).map((flight) => ({
				...flight,
				canvas: options.size,
				pixelRatio: options.ratio,
			}));
			const verdict = judgeRoute(flights, options);
			expect(verdict).toMatchObject({ faults: [], misses: [], passed: false });
			const { text, failed } = outcome(verdict, options);
			expect(failed).toBe(false);
			expect(text).toStartWith(
				'These flights held the floor, and this is not the whole route check.',
			);
			expect(text).toEndWith(left);
		},
	);

	it.each([
		[{ software: true }, false, 'it drew on the software GPU'],
		[{ seconds: '20' }, false, 'it flew 20 seconds and not the whole route'],
		[{ preset: 'ultra' }, false, 'the preset ultra has no floor, only high has'],
		[{}, true, 'NULL3D_COST_TRIAL skipped the wait for a quiet machine'],
	] as [RouteValues, boolean, string][])(
		'judges no rate with %o, trial %p',
		(values, trial, why) => {
			const options = routeOptions(values, trial);
			const flights = flightsOf(options).map((flight) => ({ ...flight, preset: options.preset }));
			const verdict = judgeRoute(flights, options);
			expect(verdict).toMatchObject({ faults: [], passed: false });
			expect(outcome(verdict, options)).toEqual({
				text: `This run judges no frame rate: ${why}.`,
				failed: false,
			});
		},
	);

	it('holds another preset to no floor, and still fails it without a figure', () => {
		const options = routeOptions({ preset: 'ultra', scenes: 'island', hours: 'day', rounds: '1' });
		const slow = routeFlight({ preset: 'ultra', perSecond: withSecond(3, 20) });
		expect(judgeRoute([slow], options)).toMatchObject({ faults: [], misses: [], passed: false });
		const verdict = judgeRoute([{ ...slow, load: [9, 40] }], options);
		expect(outcome(verdict, options).failed).toBe(true);
	});
});

describe('the rate of a flight', () => {
	const miss = (perSecond: readonly number[], displayHz = 120) =>
		flightMiss(routeFlight({ perSecond, displayHz }));
	const steady = (frames: number, seconds = 98) => Array.from({ length: seconds }, () => frames);

	it('takes one second of 59 among seconds of 60, and no second of 58', () => {
		expect(miss(withSecond(3, 59))).toBeUndefined();
		expect(miss(withSecond(3, 58))).toBe('1 of 11 seconds under 59 frames, the worst 58 at 3 s');
	});

	it('fails a steady 59, on any display', () => {
		expect(miss(steady(59))).toBe(
			'the 98 seconds from 0 s lack 98 frames of 5880, and a border cuts 1 at most',
		);
		expect(miss(steady(59), VIDEO_HZ)).toBeDefined();
		expect(miss(steady(59), 59.5)).toBeDefined();
	});

	it('fails two seconds of 59 that no second makes up for', () => {
		const two = withSecond(3, 59).with(7, 59);
		expect(miss(two)).toBe(
			'the 5 seconds from 3 s lack 2 frames of 300, and a border cuts 1 at most',
		);
		// A frame that moves over a border into the next second is not lost.
		expect(miss(two.with(5, 61))).toBeUndefined();
	});

	it('holds a steady 59.94 on a display of 59.94 Hz, and not on a faster one', () => {
		const frames = secondsOf(Array.from({ length: 98 * 60 }, () => 1000 / VIDEO_HZ));
		expect(frames).toContain(59);
		expect(miss(frames, VIDEO_HZ)).toBeUndefined();
		expect(miss(frames, 120)).toBeDefined();
	});

	it.each([60, VIDEO_HZ])('passes %d a second whose frames come early and late', (hz) => {
		// Each frame stands up to 3 ms from its own refresh, and the refreshes stay even.
		for (let seed = 0; seed < 40; seed++) {
			const shift = (k: number) => 3 * Math.sin((k + seed) * 12.9898);
			const intervals = Array.from(
				{ length: 98 * 60 },
				(_, k) => 1000 / hz + shift(k + 1) - shift(k),
			);
			const frames = secondsOf(intervals);
			expect(new Set(frames).size).toBeGreaterThan(1);
			expect(miss(frames, hz)).toBeUndefined();
		}
	});

	/** A second or more of frames on a display, each up to `jitter` ms late or early. */
	const shown = (
		hz: number,
		seconds: number,
		jitter: number,
		seed: number,
		drops: number[] = [],
	) => {
		// A small generator of even noise, so that each run of the test plays the same frames.
		let state = seed + 1;
		const noise = () => {
			state = (state * 48_271) % 2_147_483_647;
			return state / 2_147_483_647;
		};
		const phase = (noise() * 1000) / hz;
		return Array.from(
			{ length: Math.floor(seconds * hz) + 1 },
			(_, k) => phase + (k * 1000) / hz + (2 * noise() - 1) * jitter,
		).filter((_, k) => !drops.includes(k));
	};
	const intervalsOf = (times: readonly number[]) =>
		times.slice(1).map((time, k) => time - (times[k] as number));
	const ISLAND = 247;

	it.each([59.5, 59.93, VIDEO_HZ, 59.96, 59.982, 59.99, 59.994, 59.997, 60, 60.01, 60.4, 119.98])(
		'passes every frame of a display of %d Hz over four minutes, whose rate it measured',
		(hz) => {
			for (let seed = 0; seed < 25; seed++) {
				const rate = displayRate(shown(hz, 5, 0.5, seed));
				// A display at the very limit may measure just under it, and gives no figure then.
				if (hz === 59.5 && shownRate(rate) === null) continue;
				const frames = secondsOf(intervalsOf(shown(hz, ISLAND + 1, 0.5, seed + 1000)));
				expect(miss(frames.slice(0, ISLAND), rate as number)).toBeUndefined();
			}
		},
	);

	it.each([59.5, VIDEO_HZ, 59.99, 60, 60.4, 120])(
		'fails a steady 59 over four minutes on a display of %d Hz',
		(hz) => {
			expect(miss(steady(59, ISLAND), hz)).toBeDefined();
			const even59 = secondsOf(Array.from({ length: ISLAND * 59 }, () => 1000 / 59));
			expect(miss(even59, hz)).toBeDefined();
		},
	);

	it('fails a display of 60 Hz that drops one frame in half a minute', () => {
		const drops = Array.from({ length: 8 }, (_, k) => 900 + k * 1800);
		for (let seed = 0; seed < 10; seed++) {
			const frames = secondsOf(intervalsOf(shown(60, ISLAND + 1, 0.05, seed, drops)));
			expect(miss(frames.slice(0, ISLAND), 60)).toBeDefined();
		}
	});

	it('fails nearly every flight on a display of 60 Hz that drops a single frame', () => {
		let missed = 0;
		for (let seed = 0; seed < 50; seed++) {
			const frames = secondsOf(intervalsOf(shown(60, ISLAND + 1, 0.05, seed, [7000])));
			if (miss(frames.slice(0, ISLAND), 60)) missed++;
		}
		expect(missed).toBeGreaterThan(40);
	});

	it('passes 120 a second, and a dip of it to 60 but not under', () => {
		expect(miss(steady(120))).toBeUndefined();
		expect(miss([120, 120, 60, 120])).toBeUndefined();
		expect(miss([120, 120, 57, 120])).toBeDefined();
		// Fast seconds before and after make up for nothing.
		expect(miss([120, 59, 59, 120])).toBe(
			'the 2 seconds from 1 s lack 2 frames of 120, and a border cuts 1 at most',
		);
	});

	it('names the stretch that lacks the most', () => {
		expect(shortStretch([60, 60], 120)).toBeNull();
		expect(shortStretch([59, 59], 59.94)).toBeNull();
		expect(shortStretch([59, 59, 59], 59.94)).toEqual({ from: 0, seconds: 3, lacks: 2 });
		expect(shortStretch([60, 58, 60, 57, 60], 60)).toEqual({ from: 1, seconds: 3, lacks: 5 });
	});

	it('needs the whole frames that a display shows, less the error of its measured rate', () => {
		// A display of 59.94 Hz shows 119 whole frames in 2 seconds, and 179 in 3.
		expect([1, 2, 3].map((seconds) => neededFrames(59.94, seconds))).toEqual([59, 119, 179]);
		expect(neededFrames(60, 49)).toBe(49 * 60);
		expect(neededFrames(60, 247)).toBe(247 * 60 - 4);
		expect(neededFrames(60.4, 247)).toBe(247 * 60 - 4);
		// A faster display has refreshes to spare.
		expect(neededFrames(120, 247)).toBe(247 * 60);
	});

	it('reads the rate of a display from the times of its callbacks', () => {
		const times = (hz: number, skip: (k: number) => boolean = () => false) =>
			Array.from({ length: 300 }, (_, k) => (k * 1000) / hz).filter((_, k) => !skip(k));
		expect(displayRate(times(60))).toBeCloseTo(60, 6);
		expect(displayRate(times(VIDEO_HZ))).toBeCloseTo(59.94, 2);
		expect(displayRate(times(120, (k) => k % 7 === 3))).toBeCloseTo(120, 6);
		expect(displayRate([])).toBeNull();
		expect(displayRate([4])).toBeNull();
	});

	it('asks a display for 60, or for its own rate where that is just under', () => {
		expect(shownRate(120)).toBe(60);
		expect(shownRate(59.99)).toBe(59.99);
		expect(shownRate(59.94)).toBe(59.94);
		expect(shownRate(59.5)).toBe(59.5);
		expect(shownRate(59.4)).toBeNull();
		expect(shownRate(null)).toBeNull();
	});
});

describe('flightFaults', () => {
	const track = (more: Partial<RouteTrack>): Partial<RouteFlight> => ({
		track: { ...routeFlight().track, ...more },
	});

	it.each([
		['a page error', { errors: ['lost the GPU'] }, 'the page reported an error: lost the GPU'],
		['another preset', { preset: 'medium' }, 'the engine ran the preset medium, not high'],
		['a lower resolution', { renderScale: 0.95 }, 'the engine drew at 0.95 of the full resolution'],
		['the lowest tier', { lowestTier: true }, 'the engine drew in its lowest quality tier'],
		[
			'a narrower canvas',
			{ canvas: [1272, 860] },
			'the canvas was 1272 by 860 points at 2 pixels each, not 1512 by 860 at 2',
		],
		[
			'a lower pixel ratio',
			{ pixelRatio: 1.5 },
			'the canvas was 1512 by 860 points at 1.5 pixels each, not 1512 by 860 at 2',
		],
		[
			'a pixel ratio just under the one asked for',
			{ pixelRatio: 1.99 },
			'the canvas was 1512 by 860 points at 1.99 pixels each, not 1512 by 860 at 2',
		],
		[
			'another GPU path',
			{ gpu: { tier: 'webgl2', name: 'Apple M3 Max' } },
			'the engine drew with webgl2, not with webgpu',
		],
		[
			'the compatibility path',
			{ gpu: { tier: 'webgpu-compat', name: 'apple metal-3' } },
			'the engine drew with webgpu-compat, not with webgpu',
		],
		[
			'a software GPU',
			{ gpu: { tier: 'webgpu', name: 'google swiftshader' } },
			'the browser drew on the software GPU google swiftshader',
		],
		[
			'a GPU without a name',
			{ gpu: { tier: 'webgpu', name: '' } },
			'the browser did not name its GPU',
		],
		['no display rate', { displayHz: null }, 'the page measured no display rate'],
		['a slow display', { displayHz: 59.4 }, 'the display runs at 59.40 Hz, which cannot show 60'],
		['a display problem', { displayProblem: 'it slept' }, 'it slept'],
		['a lost record', { lostRecords: 1 }, '1 frame records were read too late to count'],
		[
			'a missed end',
			{ perSecond: withSecond(0, 60).slice(1) },
			'the measurement ended after 10 of the 11 seconds that the route needs',
		],
		[
			'a machine busy before',
			{ load: [8, 9] },
			'the 1-minute load was 8.0 before the flight, not under 8',
		],
		[
			'another program',
			{ otherWork: { start: [], end: [], during: [{ pid: 7, name: 'indexer', cores: 1.5 }] } },
			'other processes used more than a core during the page: indexer (7) 1.50 cores',
		],
		[
			'no controls',
			track({ readings: 0, hours: null, startedAt: null, flown: 0, governor: null }),
			'the scene sent none of its controls, as it does when the camera is not in Auto',
		],
		['no hour', track({ hours: null }), "the scene's controls showed no hour of the day"],
		[
			'another hour',
			track({ hours: [10, 22] }),
			'the scene stood at 10.00 to 22.00 h, not at 10 h',
		],
		[
			'an hour that is a little off',
			track({ hours: [10, 10.05] }),
			'the scene stood at 10.00 to 10.05 h, not at 10 h',
		],
		[
			'a camera out of Auto',
			track({ notAuto: 1 }),
			'the camera was not in Auto for the whole flight',
		],
		[
			'a camera that never started over',
			track({ startedAt: null }),
			"the camera did not go to the route's start",
		],
		[
			'a route clock that lags',
			track({ drift: 0.6 }),
			"the route's clock moved by 0.6 s against the wall clock, which no slow frame explains: the display may have slept, the window may have been hidden, or the page may have stopped",
		],
		[
			'a route not flown to its end',
			track({ flown: 9.9 }),
			"the camera flew 9.9 of the route's 10.0 seconds",
		],
		[
			'a governor that runs',
			track({ governor: true, governorSteps: 2 }),
			'the quality governor ran, which may lower the picture, and took 2 steps',
		],
		[
			'a governor that nothing tells of',
			track({ governor: null }),
			"the scene's controls did not say whether the quality governor ran",
		],
	] as [string, Partial<RouteFlight>, string][])('names %s', (_name, change, fault) => {
		const flight = routeFlight(change);
		expect(flightFaults(flight, HIGH)).toEqual([fault]);
		expect(judgeRoute([flight], ONE).faults).toEqual([`island by day, round 1: ${fault}`]);
	});

	it('leaves the highest load of a flight unjudged', () => {
		expect(flightFaults(routeFlight({ load: [7.9, 40] }), HIGH)).toEqual([]);
	});

	it('leaves the GPU of a run on the software GPU, and of another preset, unjudged', () => {
		const gpu = { tier: 'webgl2', name: 'google swiftshader' };
		expect(flightFaults(routeFlight({ gpu }), routeOptions({ software: true }))).toEqual([]);
		const low = routeFlight({ gpu, preset: 'low' });
		expect(flightFaults(low, routeOptions({ preset: 'low' }))).toEqual([]);
	});

	it('leaves the picture of another preset to the preset, but not its canvas', () => {
		const options = routeOptions({ preset: 'low' });
		const low = routeFlight({
			preset: 'low',
			renderScale: 0.7,
			pixelRatio: 1,
			lowestTier: true,
			...track({ governor: true }),
		});
		expect(flightFaults(low, options)).toEqual([]);
		expect(flightFaults({ ...low, canvas: [1272, 860] }, options)).toHaveLength(1);
	});

	it('keeps a slow scene apart from a slow display', () => {
		const slow = routeFlight({ callbackHz: 40, perSecond: withSecond(3, 40) });
		expect(flightFaults(slow, HIGH)).toEqual([]);
		expect(flightMiss(slow)).toBeDefined();
	});
});

/** The scene's controls at a moment of the flight. */
function hud(route: number, more: { hour?: number; mode?: string; steps?: number } = {}): unknown {
	const { hour = 10, mode = 'Auto', steps = 0 } = more;
	const buttons = ['Auto', 'Manual'].map((id) => ({ id, active: id === mode }));
	const slider = { value: Math.round(route * 10) / 10 };
	return {
		groups: [
			{ name: 'camera', buttons, ...(mode === 'Auto' && { slider }) },
			{ name: 'hour', buttons: [], slider: { value: hour, dial: {} } },
			{ name: 'quality', buttons: [], governor: { runs: steps > 0, steps } },
		],
	};
}

/** The messages of a flight of `seconds` over a route of 10, started after 0.1 s. */
const messagesOf = (
	seconds = 12,
	route = (at: number) => (at < 0.1 ? 4 + at : (at - 0.1) % 10),
	more: Parameters<typeof hud>[1] = {},
): HudMessage[] =>
	Array.from({ length: Math.floor(seconds / 0.15) }, (_, k) => k * 0.15).map((at) => ({
		at,
		data: hud(route(at), more),
	}));

describe('trackOf', () => {
	it('follows the route from its start and over its end', () => {
		const track = trackOf(messagesOf(), 10);
		expect(track).toMatchObject({ notAuto: 0, hours: [10, 10], governor: false, governorSteps: 0 });
		// The slider gives tenths of a second.
		expect(Math.abs((track.startedAt as number) - 0.1)).toBeLessThan(0.06);
		expect(track.flown).toBeGreaterThan(11);
		expect(track.drift).toBeLessThan(0.2);
	});

	describe('on a scene too slow for the clock', () => {
		/** The frames of a scene for 20 seconds, from the length and the work of each, in ms. */
		const framesOf = (of: (k: number, endMs: number) => Partial<FrameTime> & { ms: number }) => {
			const frames: FrameTime[] = [];
			for (let endMs = 0; endMs < 20_000; ) {
				const frame = of(frames.length, endMs);
				endMs += frame.ms;
				frames.push({ endMs, gpuMs: null, threads: { sketch: 4 }, ...frame });
			}
			return frames;
		};
		/** The controls of a scene that sends them with each frame, and steps 0.25 s at most. */
		const stepping = (frames: readonly FrameTime[], most = 250): HudMessage[] => {
			let route = 0;
			return frames.map(({ ms, endMs }) => {
				route += Math.min(ms, most) / 1000;
				return { at: endMs / 1000, data: hud(route % 100) };
			});
		};
		const timed = (k: number, ms: number) => (k % 11 === 5 ? ms : null);
		const slow = framesOf((k) => ({ ms: 400, gpuMs: timed(k, 380) }));

		it('takes the step that the engine limits for the scene, not for the clock', () => {
			const track = trackOf(stepping(slow), 100, slow);
			expect(track.drift).toBeLessThan(0.2);
			// Each frame of 0.4 s counts 0.25, so 20 seconds fly 12.5 of the route.
			expect(track.flown).toBeCloseTo(12.5, 0);
			expect(track.behind).toBeGreaterThan(6);
			expect(track.places[16]).toBeCloseTo(10, 0);
		});

		it('takes a thread that is too slow, and one long stall of it, the same way', () => {
			const busy = framesOf(() => ({ ms: 500, threads: { sketch: 480 } }));
			expect(trackOf(stepping(busy), 100, busy).drift).toBeLessThan(0.2);
			const stall = framesOf((k) =>
				k === 300 ? { ms: 1500 } : { ms: 1000 / 60, threads: { render: k === 299 ? 1450 : 3 } },
			);
			expect(trackOf(stepping(stall), 100, stall).drift).toBeLessThan(0.2);
		});

		it('takes steps that differ from the times on the display', () => {
			const even = framesOf((k) => ({ ms: 200, gpuMs: timed(k, 190) }));
			// The scene stepped 50 and 350 ms in turn, and each pair lost 100.
			const steps = even.map(({ ms, endMs }, k) => ({ ms, endMs: endMs - (k % 2 ? 0 : 150) }));
			let route = 0;
			const messages = steps.map(({ endMs }, k) => {
				route += k % 2 ? 0.25 : 0.05;
				return { at: endMs / 1000, data: hud(route) };
			});
			expect(trackOf(messages, 100, even).drift).toBeLessThan(0.5);
		});

		it.each([
			[
				'a display that sleeps for three seconds',
				framesOf((k) => ({ ms: k === 300 ? 3000 : 1000 / 60, gpuMs: timed(k, 9) })),
			],
			['a tab that draws once a second', framesOf((k) => ({ ms: 1000, gpuMs: timed(k, 9) }))],
			[
				'a stop in a scene that is slow',
				framesOf((k) => ({ ms: k === 20 ? 5000 : 400, gpuMs: timed(k, 380) })),
			],
		])('sees %s', (_name, frames) => {
			expect(trackOf(stepping(frames), 100, frames).drift).toBeGreaterThan(2);
		});

		it('sees a clock that stops while the scene draws ten slow frames a second', () => {
			// The engine counts such a frame whole, so it explains no part of the gap.
			const tenth = framesOf((k) => ({ ms: 100, gpuMs: timed(k, 95) }));
			expect(slowedFrames(tenth)).toEqual([]);
			const stopped = tenth.map(({ endMs }) => ({
				at: endMs / 1000,
				data: hud(Math.min(endMs / 1000, 8) + Math.max(0, endMs / 1000 - 11)),
			}));
			expect(trackOf(stopped, 100, tenth).drift).toBeGreaterThan(2.5);
		});

		it('takes the longest of the four timed frames around a long one for its GPU time', () => {
			const around = (...gpu: number[]) => {
				const frames = gpu.map((gpuMs, k) => ({ ms: 20, endMs: (k + 1) * 20, gpuMs, threads: {} }));
				const long = { ms: 600, endMs: 700, gpuMs: null, threads: {} };
				const half = gpu.length / 2;
				return slowedFrames([...frames.slice(0, half), long, ...frames.slice(half)]);
			};
			expect(around(500, 9, 9, 9)).toHaveLength(1);
			expect(around(9, 9, 9, 500)).toHaveLength(1);
			expect(around(500, 9, 9, 9, 9, 500)).toEqual([]);
		});

		it('sees a clock that stands or jumps between slow frames', () => {
			const moved = (by: number) =>
				trackOf(
					stepping(slow).map(({ at, data }, k) => ({
						at: at + (k > 25 ? by : 0),
						data,
					})),
					100,
					slow,
				).drift;
			expect(moved(8)).toBeGreaterThan(1);
			expect(moved(-4)).toBeGreaterThan(1);
		});
	});

	it('sees a camera that ignored the start, and one that stands', () => {
		const ignored = trackOf(
			messagesOf(12, (at) => (4 + at) % 10),
			10,
		);
		expect(ignored.flown).toBeLessThan(10);
		const still = trackOf(
			messagesOf(12, () => 0),
			10,
		);
		expect(still.flown).toBe(0);
		expect(still.drift).toBeGreaterThan(5);
	});

	it('sees a clock that runs slow, that stalls, and that jumps', () => {
		const drift = (route: (at: number) => number) => trackOf(messagesOf(12, route), 10).drift;
		expect(drift((at) => at * 0.9)).toBeGreaterThan(0.5);
		expect(drift((at) => Math.min(at, 5) + Math.max(0, at - 6))).toBeGreaterThan(0.5);
		expect(drift((at) => (at < 5 ? at : (at + 2) % 10))).toBeGreaterThan(0.5);
	});

	it('takes messages that come late, one or a burst of them, for no gap', () => {
		const onTime = messagesOf();
		/** The messages of a page whose thread stood between two times. */
		const stalled = (from: number, to: number) =>
			onTime.map(({ at, data }) => ({ at: at > from && at < to ? to : at, data }));
		for (const [from, to] of [
			[5, 5.6],
			[5, 8.5],
			// The first message and the last ones.
			[0, 0.9],
			[11, 11.9],
		] as const) {
			const track = trackOf(stalled(from, to), 10);
			expect(track.drift, `${from} to ${to}`).toBeLessThan(0.2);
			expect(track.startedAt, `${from} to ${to}`).toBeCloseTo(0.1, 0);
			expect(track.flown).toBeGreaterThan(10);
		}
	});

	it('takes no time from the start for a slow frame that still runs', () => {
		const slow = { ms: 2000, endMs: 4000, gpuMs: null, threads: { render: 1900 } };
		// The clock counts 0.25 s of the frame, which begins at 2 s and ends at 4 s.
		const messages = messagesOf(12, (at) => (at < 4 ? at - 0.3 : at - 2.05) % 10);
		const heard = messages.filter(({ at }) => at < 2.4 || at >= 4);
		const track = trackOf(heard, 10, [slow]);
		expect(track.startedAt).toBeCloseTo(0.3, 1);
		expect(track.drift).toBeLessThan(0.2);
	});

	it('takes messages that a busy page works off one by one for no gap', () => {
		const slowly = messagesOf().map(({ at, data }) => ({
			at: at > 5 && at < 6.8 ? 5.9 + (at - 5) / 2 : at,
			data,
		}));
		expect(trackOf(slowly, 10).drift).toBeLessThan(0.2);
	});

	it('still sees a route that stood for a moment near its end', () => {
		const stood = messagesOf(12, (at) => (at < 9 ? at : Math.max(9, at - 0.7)) % 10);
		expect(trackOf(stood, 10).drift).toBeGreaterThan(0.5);
	});

	it('sees Manual, another hour, the studio and the governor in a single message', () => {
		const messages = messagesOf();
		const at = (k: number, more: Parameters<typeof hud>[1]) =>
			trackOf(messages.with(k, { at: k * 0.15, data: hud(k * 0.15 - 0.1, more) }), 10);
		expect(at(20, { mode: 'Manual' }).notAuto).toBe(1);
		expect(at(20, { hour: 11 }).hours).toEqual([10, 11]);
		expect(at(20, { steps: 3 })).toMatchObject({ governor: true, governorSteps: 3 });
		const studio = hud(3) as { groups: { slider?: { dial?: object } }[] };
		(studio.groups[1] as { slider: object }).slider = { value: 10, dial: { off: 'Studio' } };
		expect(trackOf(messages.with(20, { at: 3, data: studio }), 10).hours).toBeNull();
	});

	it('takes no messages, and messages without the controls, for no reading', () => {
		expect(trackOf([], 10)).toMatchObject({ readings: 0, startedAt: null, hours: null });
		const renamed = [{ at: 1, data: { groups: [] } }];
		expect(trackOf(renamed, 10)).toMatchObject({
			startedAt: null,
			hours: null,
			notAuto: 1,
			governor: null,
		});
	});
});

describe('flightOf', () => {
	const picture: PictureSample = {
		preset: 'high',
		renderScale: 1,
		lowestTier: false,
		canvas: [1512, 860],
		pixelRatio: 2,
	};
	const readings = (more: Partial<FlightReadings> = {}): FlightReadings => ({
		scene: 'island',
		hour: 'day',
		round: 1,
		attempt: 1,
		gpu: { tier: 'webgpu', name: 'apple metal-3' },
		clock: 10,
		routeSeconds: 10,
		loopSeconds: 10,
		displayHz: 120,
		parts: [routePart(0), routePart(5, { longestMs: 22 })],
		errors: [],
		load: [2, 3],
		otherWork: { start: [], end: [], during: [] },
		sharing: [],
		measured: {
			seconds: measuredSeconds(10),
			perSecond: Array.from({ length: 12 }, () => 60),
			lostRecords: 0,
			callbackHz: 120,
			frames: [
				{ ms: 17, endMs: 6017, gpuMs: 8, threads: { sketch: 4 } },
				{ ms: 22, endMs: 7022, gpuMs: null, threads: { sketch: 4 } },
			],
		},
		messages: messagesOf(),
		pictures: [picture, picture],
		...more,
	});
	const measured = (more: Partial<FlightReadings['measured']>) =>
		readings({ measured: { ...readings().measured, ...more } });

	it('gives a flight that holds from readings that hold', () => {
		const flight = flightOf(readings(), ONE);
		expect(judgeRoute([flight], ONE)).toMatchObject({ faults: [], misses: [] });
		expect(flight.perSecond).toHaveLength(11);
	});

	it('hands on every reading that can be a fault', () => {
		const faults = (more: Partial<FlightReadings>) =>
			flightFaults(flightOf(readings(more), ONE), ONE).length;
		expect(faults({})).toBe(0);
		expect(faults({ errors: ['lost'] })).toBe(1);
		expect(faults({ displayProblem: 'it slept' })).toBe(1);
		expect(faults({ displayHz: null })).toBe(1);
		expect(faults({ clock: 22 })).toBe(1);
		expect(faults({ load: [9, 40] })).toBe(1);
		expect(faults({ gpu: { tier: 'webgl2', name: 'Apple M3 Max' } })).toBe(1);
		expect(faults({ messages: [] })).toBe(1);
		expect(faults({ messages: messagesOf(12, undefined, { mode: 'Manual' }) })).toBe(2);
		expect(faults({ pictures: [picture, { ...picture, renderScale: 0.8 }, picture] })).toBe(1);
		expect(flightFaults(flightOf(measured({ lostRecords: 1 }), ONE), ONE)).toHaveLength(1);
	});

	/** A flight of ten seconds, at one length of frame and its GPU time in ms. */
	const slowFlight = (ms: number, gpuMs: number, counted = 12) => {
		const frames = Array.from({ length: Math.floor(12_000 / ms) }, (_, k) => ({
			ms,
			endMs: (k + 1) * ms,
			gpuMs: k % 11 === 0 ? gpuMs : null,
			threads: { sketch: 4 },
		}));
		const messages = frames.map(({ endMs }, k) => ({
			at: endMs / 1000,
			data: hud((((k + 1) * Math.min(ms, 250)) / 1000) % 10),
		}));
		const perSecond = Array.from({ length: counted }, () => Math.round(1000 / ms));
		return flightOf(
			{ ...measured({ frames, perSecond, seconds: 12 }), messages, displayHz: 60 },
			ONE,
		);
	};

	it('fails a scene that is too slow to fly the whole route, with its figures', () => {
		const flight = slowFlight(400, 380);
		const verdict = judgeRoute([flight], ONE);
		expect(verdict.faults).toEqual([]);
		expect(verdict.misses).toHaveLength(1);
		expect(flightMiss(flight)).toMatch(
			/^12 of 12 seconds under 59 frames, the worst 3 at 0 s\. Frames over 0\.25 s held the route back by [34]\.\d s, so the camera flew 7\.5 of its 10\.0 seconds$/,
		);
		expect(spoiledBy(flight, ONE)).toEqual([]);
		expect(spoiledBy({ ...flight, load: [9, 9] }, ONE)).toEqual([]);
		expect(missLines(flight).some((line) => /^at 7 s, at 4\.\d s of the route: /.test(line))).toBe(
			true,
		);
	});

	it.each([
		['1.5', 667],
		['1', 1000],
		['0.5', 2000],
		// The last frame here ends 0.7 s before the route's 10 seconds do, with the next one on its way.
		['0.32', 3100],
	])('fails a scene at %s frames a second with its figures alone', (_name, ms) => {
		const verdict = judgeRoute([slowFlight(ms, 0.95 * ms)], ONE);
		expect(verdict.faults).toEqual([]);
		expect(verdict.misses).toHaveLength(1);
		expect(verdict.misses[0]).toContain('held the route back by');
	});

	it('gives no figure for a slow scene whose controls stop before the route ends', () => {
		const { track, ...flight } = slowFlight(667, 640);
		expect(flightFaults({ ...flight, track }, ONE)).toEqual([]);
		// The measurement runs two seconds past the route, so messages that stop sooner miss its end.
		const until = track.until - 2.5;
		expect(flightFaults({ ...flight, track: { ...track, until } }, ONE)).toHaveLength(1);
	});

	it('takes frames for the scene from half their length in work', () => {
		// The sketch thread works for 4 ms beside the GPU.
		expect(flightFaults(slowFlight(400, 0.55 * 400 - 4), ONE)).toEqual([]);
		expect(flightFaults(slowFlight(400, 0.45 * 400 - 4), ONE)).toHaveLength(2);
	});

	it('counts the seconds that froze at the end of a scene that fell behind', () => {
		expect(slowFlight(400, 380, 9).perSecond).toEqual([3, 3, 3, 3, 3, 3, 3, 3, 3, 0, 0, 0]);
	});

	it('gives the place on the route of a part, where the camera was', () => {
		const flight = slowFlight(400, 380);
		expect(middleOf(flight, routePart(5))).toBe(flight.track.places[8] as number);
		expect(middleOf(flight, routePart(5))).toBeLessThan(6);
		expect(middleOf({ track: { ...flight.track, places: [] } }, routePart(5))).toBe(7.5);
	});

	it('gives no figure for the same frames without the work', () => {
		const flight = slowFlight(400, 9);
		const faults = flightFaults(flight, ONE);
		expect(faults).toHaveLength(2);
		expect(faults[0]).toContain('which no slow frame explains');
		expect(spoiledBy(flight, ONE)).toEqual([]);
	});

	it('gives no figure for a route that a flight without a miss did not finish', () => {
		const flight = routeFlight({ perSecond: Array.from({ length: 11 }, () => 80) });
		const track = { ...flight.track, flown: 9, behind: 2 };
		expect(flightFaults({ ...flight, track }, ONE)).toEqual([
			"the camera flew 9.0 of the route's 10.0 seconds",
		]);
		const short = { ...track, until: 10 };
		const missed = routeFlight({ perSecond: withSecond(3, 5), track: short });
		expect(flightFaults(missed, ONE)).toHaveLength(1);
	});

	it('counts the seconds until a scene that fell behind ends the route', () => {
		const frames = Array.from({ length: 700 }, (_, k) => ({
			ms: k === 100 ? 1100 : 17,
			endMs: (k + 1) * 17 + (k < 100 ? 0 : 1083),
			gpuMs: null,
			threads: { sketch: k === 100 ? 1000 : 4 },
		}));
		// The stall of the thread counts 0.25 s of its 1.1.
		const messages = messagesOf(12, (at) => {
			const flown = at < 1.7 ? at : Math.max(1.7, at - 0.85);
			return flown < 0.1 ? 4 + flown : (flown - 0.1) % 10;
		});
		const flight = flightOf({ ...measured({ frames }), messages }, ONE);
		expect(flight.track.drift).toBeLessThan(0.5);
		expect(flight.track.behind).toBeCloseTo(0.85, 0);
		expect(flight.perSecond).toHaveLength(11);
		const later = { ...measured({ frames, seconds: 13 }), messages, routeSeconds: 10.5 };
		expect(flightOf(later, ONE).perSecond).toHaveLength(12);
	});

	it('counts a freeze at the end of the route as seconds under the floor', () => {
		const frozen = flightOf(measured({ perSecond: Array.from({ length: 9 }, () => 120) }), ONE);
		expect(frozen.perSecond.slice(8)).toEqual([120, 0, 0]);
		expect(judgeRoute([frozen], ONE)).toMatchObject({ faults: [], passed: false });
		expect(flightMiss(frozen)).toBe('2 of 11 seconds under 59 frames, the worst 0 at 9 s');
	});

	it('gives no figure for a measurement that ended early', () => {
		const short = flightOf(
			measured({ seconds: 9, perSecond: Array.from({ length: 9 }, () => 60) }),
			ONE,
		);
		expect(short.perSecond).toHaveLength(9);
		expect(flightFaults(short, ONE)).toHaveLength(1);
		expect(routeCounts([60, 60, 60], 4, 2)).toEqual([60, 60]);
	});

	it('keeps the worst picture of the flight, whatever came after it', () => {
		const samples: PictureSample[] = [
			picture,
			{ preset: 'medium', renderScale: 0.75, lowestTier: true, canvas: [1272, 860], pixelRatio: 1 },
			picture,
		];
		expect(worstPicture(samples, HIGH)).toEqual(samples[1] as PictureSample);
		expect(() => worstPicture([], HIGH)).toThrow('no reading of its picture');
	});

	it('gives each second the times of its own frames, and its longest frame', () => {
		const frame = (ms: number, endMs: number, gpuMs: number | null, threads = {}): FrameTime => ({
			ms,
			endMs,
			gpuMs,
			threads,
		});
		const frames = [
			frame(17, 2990, 5, { sketch: 1 }),
			frame(34, 3010, 9, { sketch: 2, render: 6 }),
			frame(16, 3026, null, { sketch: 3, render: 1 }),
			frame(17, 3043, 12, { sketch: 20 }),
			frame(16, 3059, 10, {}),
			frame(900, 5400, null),
		];
		const { seconds, longest } = flightOf(measured({ frames }), ONE);
		expect(longest).toEqual({ ms: 900, at: 4.5 });
		expect(seconds).toHaveLength(11);
		expect(seconds[3]).toEqual({
			at: 3,
			frames: 60,
			gpuMs: 10,
			gpuMaxMs: 12,
			cpuMs: 4.5,
			cpuMaxMs: 20,
			longest: frames[1] as FrameTime,
		});
		// A frame that spans a border belongs to the times of one second, and shows in both.
		expect(seconds[2]).toMatchObject({ gpuMs: 5, gpuMaxMs: 5, cpuMs: 1, longest: { ms: 34 } });
		expect([4, 5].map((at) => seconds[at]?.longest?.ms)).toEqual([900, 900]);
		expect(seconds[4]).toMatchObject({ gpuMs: null, gpuMaxMs: null, cpuMs: null, cpuMaxMs: null });
		expect(seconds[8]?.longest).toBeNull();
	});

	it('places the longest frame on the route', () => {
		expect(longestText(flightOf(readings(), ONE))).toBe('22.0 ms at 7.0 s');
		expect(longestText(flightOf(measured({ frames: [] }), ONE))).toBe('-');
	});
});

describe('verdictLines', () => {
	const slept = (drift: number) => {
		const flight = routeFlight({ perSecond: withSecond(3, 0).with(4, 0) });
		return { ...flight, track: { ...flight.track, drift } };
	};
	const linesOf = (flight: RouteFlight, options = ONE) =>
		verdictLines([flight], judgeRoute([flight], options), options);

	it('says that a stopped clock may explain the misses, before it gives them', () => {
		const lines = linesOf(slept(4));
		expect(lines[0]).toMatch(
			/^NO FIGURE: island by day, round 1: the route's clock moved by 4\.0 s .* the display may have slept, the window may have been hidden/,
		);
		expect(lines[1]).toBe(
			'island by day, round 1: its misses below may come from the stopped clock, not from the scene',
		);
		expect(lines[2]).toMatch(/^FAIL: island by day, round 1: 2 of 11 seconds under 59 frames/);
		expect(lines.slice(3)).toHaveLength(2);
		expect(lines[3]).toStartWith('  island by day, round 1, at 3 s: 0 frames');
	});

	it('gives the misses of a scene alone, and nothing for a flight that holds', () => {
		expect(linesOf(slept(0)).map((line) => line.slice(0, 5))).toEqual(['FAIL:', '  isl', '  isl']);
		expect(linesOf(routeFlight())).toEqual([]);
		const ultra = routeOptions({ scenes: 'island', hours: 'day', rounds: '1', preset: 'ultra' });
		expect(linesOf({ ...slept(0), preset: 'ultra' }, ultra)).toEqual([]);
	});
});

describe('answerWithin', () => {
	it('gives the answer of a page that answers, and its error', async () => {
		expect(await answerWithin(Promise.resolve(7), 1000, 'it')).toBe(7);
		await expect(answerWithin(Promise.reject(new Error('lost')), 1000, 'it')).rejects.toThrow(
			'lost',
		);
	});

	it('fails once a page gives no answer in time', async () => {
		await expect(answerWithin(new Promise(() => {}), 10, 'the flight')).rejects.toThrow(
			'the page hung: the flight took over 0.01 s',
		);
	});
});

describe('missLines', () => {
	/** A flight with one missed second, of these times. */
	const missed = (more: Partial<RouteFlight['seconds'][number]>, frames = 52) => {
		const flight = routeFlight({ perSecond: withSecond(7, frames), displayHz: 60 });
		const seconds = flight.seconds.map((one) => (one.at === 7 ? { ...one, ...more } : one));
		return missLines({ ...flight, seconds });
	};
	const frame = { ms: 84.1, endMs: 7484.1, gpuMs: null, threads: { sketch: 3 } };

	it('gives the place, the longest frame and the times of a missed second', () => {
		expect(missed({ longest: frame })).toEqual([
			'at 7 s: 52 frames, longest frame 84.1 ms from 7.40 s, GPU 8.0 ms, 9.0 at most, CPU 4.0 ms, 6.0 at most: the engine timed no long work: look at the display, the window server and shader builds',
		]);
	});

	it.each([
		['a costly picture', { gpuMs: 16 }, 'the whole second is too costly for the GPU'],
		['a costly sketch', { cpuMs: 17 }, 'the whole second is too costly for the processor'],
		[
			'a thread that stalled',
			{ longest: { ...frame, threads: { sketch: 3, render: 71 } } },
			'a stall: render worked for 71.0 ms in one frame',
		],
		[
			'a GPU that stalled in the frame',
			{ longest: { ...frame, gpuMs: 60 } },
			'a stall: the GPU took one frame longer than a refresh',
		],
		[
			'a GPU that stalled beside it',
			{ gpuMaxMs: 40 },
			'a stall: the GPU took one frame longer than a refresh',
		],
		[
			'a processor that stalled',
			{ cpuMaxMs: 40 },
			'a stall: the processor took one frame longer than a refresh',
		],
	] as [string, Partial<RouteFlight['seconds'][number]>, string][])(
		'tells %s',
		(_name, times, cause) => {
			expect(missed(times)).toHaveLength(1);
			expect(missed(times)[0]).toEndWith(`: ${cause}`);
		},
	);

	it('says that a GPU without a timer was not timed', () => {
		expect(missed({ gpuMs: null, gpuMaxMs: null })[0]).toContain('GPU not timed, CPU 4.0 ms');
	});

	it('gives the seconds under 60 of a stretch that lacks frames', () => {
		const perSecond = withSecond(3, 59).with(7, 59);
		const flight = routeFlight({ perSecond, displayHz: 60 });
		const seconds = flight.seconds.map((one) => (one.at === 7 ? { ...one, longest: frame } : one));
		expect(missedSeconds({ ...flight, seconds }).map(({ at }) => at)).toEqual([7, 3]);
		expect(missLines(routeFlight({ perSecond: withSecond(3, 59) }))).toEqual([]);
	});

	it('keeps the report of a slow flight short', () => {
		const lines = missLines(routeFlight({ perSecond: Array.from({ length: 11 }, () => 30) }));
		expect(lines).toHaveLength(9);
		expect(lines.at(-1)).toBe('and 3 more, in route.json');
	});
});

describe('screenLines', () => {
	const display = { name: 'HDP-V105', points: [1920, 1080], scale: 2, maxHz: 60 } as const;

	it('names the display, its measured rate and the screen sharing programs', () => {
		const flights = [
			routeFlight({ displayHz: 59.95, sharing: ['screensharingd'] }),
			routeFlight({ displayHz: 60.01 }),
		];
		expect(screenLines(display, flights)).toEqual([
			'Display: HDP-V105, 1920 by 1080 points at 2 pixels each, 60 Hz at most, measured 59.95 to 60.01 Hz.',
			'Screen sharing: screensharingd ran.',
		]);
		expect(screenLines(null, [routeFlight({ displayHz: null })])).toEqual([
			'Display: not named by this machine, no rate measured.',
			'Screen sharing: no program found.',
		]);
	});
});

describe('a flight that the machine spoiled', () => {
	const busy = { load: [9, 10] } as const;

	it('flies again for a fault of the machine alone', () => {
		expect(spoiledBy(routeFlight(), ONE)).toEqual([]);
		expect(spoiledBy(routeFlight(busy), ONE)).toHaveLength(1);
		expect(spoiledBy(routeFlight({ displayProblem: 'it slept' }), ONE)).toEqual(['it slept']);
		expect(spoiledBy(routeFlight({ displayHz: null }), ONE)).toHaveLength(1);
		const during = [{ pid: 7, name: 'indexer', cores: 1.5 }];
		expect(spoiledBy(routeFlight({ otherWork: { start: [], end: [], during } }), ONE)).toHaveLength(
			1,
		);
	});

	it('never flies again after a miss, for a fault of the page, or on a display that is slow', () => {
		expect(spoiledBy(routeFlight({ ...busy, perSecond: withSecond(3, 40) }), ONE)).toEqual([]);
		expect(spoiledBy(routeFlight({ perSecond: withSecond(3, 40) }), ONE)).toEqual([]);
		expect(spoiledBy(routeFlight({ ...busy, errors: ['lost the GPU'] }), ONE)).toEqual([]);
		expect(spoiledBy(routeFlight({ ...busy, renderScale: 0.9 }), ONE)).toEqual([]);
		expect(spoiledBy(routeFlight({ displayHz: 50 }), ONE)).toEqual([]);
		expect(spoiledBy(routeFlight(busy), routeOptions({ seconds: '6' }))).toEqual([]);
		// Ultra has no floor to miss.
		const ultra = routeFlight({ ...busy, preset: 'ultra', perSecond: withSecond(3, 40) });
		expect(spoiledBy(ultra, routeOptions({ preset: 'ultra' }))).toHaveLength(1);
	});

	/** Flies these tries, and gives the last one with every spoiled one before it. */
	async function tries(...flights: (Partial<RouteFlight> | Error)[]) {
		const spoiled: SpoiledTry[] = [];
		const flown: number[] = [];
		const done = await flyTries(
			'island by day, round 1',
			ONE,
			async (attempt) => {
				flown.push(attempt);
				const next = flights[attempt - 1];
				if (next instanceof Error) throw next;
				return { flight: routeFlight({ attempt, ...next }) };
			},
			(one) => spoiled.push(one),
		).catch((error: Error) => error);
		return { done, spoiled, flown };
	}

	it('keeps each spoiled try, and gives the first one that the machine left alone', async () => {
		const { done, spoiled, flown } = await tries(busy, new BusyComputerError('too busy'), {});
		expect(flown).toEqual([1, 2, 3]);
		expect(done).toMatchObject({ flight: { attempt: 3 } });
		expect(spoiled.map(({ attempt, faults }) => [attempt, faults])).toEqual([
			[1, ['the 1-minute load was 9.0 before the flight, not under 8']],
			[2, ['too busy']],
		]);
		expect(spoiled[0]?.flight?.load).toEqual([9, 10]);
	});

	it('stops at a miss, and after three tries', async () => {
		const miss = { perSecond: withSecond(3, 40) };
		expect((await tries(miss, {})).flown).toEqual([1]);
		expect((await tries(busy, miss, {})).flown).toEqual([1, 2]);
		const all = await tries(busy, busy, busy, {});
		expect(all.flown).toHaveLength(FLIGHT_TRIES);
		expect(all.spoiled).toHaveLength(FLIGHT_TRIES - 1);
		expect(judgeRoute([(all.done as { flight: RouteFlight }).flight], ONE).faults).toHaveLength(1);
	});

	it('flies no try beside a page that still draws', async () => {
		for (const after of [{ unclosed: 'open' }, { stopped: 'hung' }]) {
			let flown = 0;
			const fly = async () => {
				flown++;
				return { flight: routeFlight(busy), ...after };
			};
			await flyTries('island by day, round 1', ONE, fly, () => {});
			expect(flown).toBe(1);
		}
	});

	it('stops the run for another error at once, and for a machine that stays busy', async () => {
		const lost = new Error('the queue closed the window');
		expect(await tries(lost, {})).toMatchObject({ done: lost, flown: [1], spoiled: [] });
		const wait = new BusyComputerError('too busy');
		expect(await tries(wait, wait, wait, {})).toMatchObject({ done: wait, flown: [1, 2, 3] });
	});
});

describe('flyAll', () => {
	const options = routeOptions({ scenes: 'island', hours: 'day,low', rounds: '2' });
	/** A run in which one flight, by its place in the order, ends another way. */
	async function run(place: number, end: { stopped?: string; unclosed?: string } | Error) {
		const flights: RouteFlight[] = [];
		let next = 0;
		const stopped = await flyAll(
			options,
			async (at) => {
				const special = next++ === place;
				if (special && end instanceof Error) throw end;
				const perSecond = withSecond(3, 40);
				return { flight: routeFlight({ ...at, perSecond }), ...(special && end) };
			},
			({ flight }) => flights.push(flight),
		);
		return { flights, stopped, verdict: judgeRoute(flights, options) };
	}

	it('flies every flight in order', async () => {
		const { flights, stopped } = await run(-1, {});
		expect(stopped).toBeUndefined();
		expect(flights.map(({ hour, round }) => [hour, round])).toEqual([
			['day', 1],
			['low', 1],
			['day', 2],
			['low', 2],
		]);
	});

	it.each([
		['an error', new Error('lost'), 1, 'lost'],
		['a page that hung after its flight', { stopped: 'hung', unclosed: 'open' }, 2, 'hung'],
		['a page that did not close', { unclosed: 'open' }, 2, 'open'],
	])('keeps the misses before %s, and flies no more', async (_name, end, kept, why) => {
		const { flights, stopped, verdict } = await run(1, end);
		expect(flights).toHaveLength(kept);
		expect(stopped).toBe(`island at a low sun, round 1: ${why}`);
		expect(verdict.misses).toHaveLength(kept);
		expect(verdict.faults).toHaveLength(4 - kept);
	});

	it('takes a last page that did not close for the end of a whole run', async () => {
		expect((await run(3, { unclosed: 'open' })).stopped).toBeUndefined();
		expect((await run(3, { stopped: 'hung' })).stopped).toEndWith('round 2: hung');
	});
});

describe('offeredEffects', () => {
	it("keeps the effects that the scene's controls have", () => {
		const controls = { groups: [{ name: 'lighting', buttons: [{ id: 'ao' }] }] };
		const effects = [
			['lighting', 'ao'],
			['lighting', 'contact'],
			['post', 'ao'],
		] as const;
		expect(offeredEffects(controls, effects)).toEqual([['lighting', 'ao']]);
		expect(offeredEffects(undefined, effects)).toEqual([]);
	});
});

describe('the parts of a route', () => {
	const slow = routeFlight({
		perSecond: withSecond(6, 50),
		parts: [routePart(0, { gpuP95Ms: 15 }), routePart(5)],
	});

	it('take the slowest of their own seconds', () => {
		expect(slow.parts.map((one) => partFloor(slow, one))).toEqual([60, 50]);
		expect(partFloor(slow, routePart(40))).toBeNull();
	});

	it('rank by the slowest second, then by the GPU time', () => {
		expect(slowestParts(slow)[0]?.at).toBe(5);
		const even = routeFlight({ parts: slow.parts });
		expect(slowestParts(even)[0]?.at).toBe(0);
		expect(slowSeconds(slow)).toEqual([{ at: 6, frames: 50 }]);
	});

	it('give a table with the costliest passes first', () => {
		expect(partsTable(slow).at(-1)).toBe(
			'| 5 to 10 | 50 | 10.00 | 12.00 | 4.00 | 2.50 | 300 | scene 5.00, shadows 3.00, sky 1.00 |',
		);
		expect(flightsTable([slow]).at(-1)).toBe(
			'| island by day, round 1 | 1 | 10 | 11 | 1 | 50 | 18.0 ms at 5.0 s | 15.00 | 2.0, 3.0 | webgpu, apple metal-3 |',
		);
	});

	it('say nothing of a GPU without a timer', () => {
		const untimed = routeFlight({
			parts: [routePart(0, { gpuMs: null, gpuP95Ms: null, passes: {} })],
		});
		expect(partsTable(untimed).at(-1)).toBe('| 0 to 5 | 60 | - | - | 4.00 | 2.50 | 300 | - |');
		expect(flightsTable([untimed]).at(-1)).toContain('| - | 2.0, 3.0 | webgpu');
	});
});

describe('routeOptions', () => {
	it('flies both scenes at High, twice, by day, at a low sun and at night', () => {
		expect(HIGH).toEqual({
			allScenes: ['creek', 'island'],
			scenes: ['creek', 'island'],
			preset: 'high',
			hours: ['day', 'low', 'night'],
			rounds: 2,
			size: [1512, 860],
			ratio: 2,
			part: 5,
			seconds: null,
			effects: false,
			front: false,
			software: false,
			trial: false,
		});
	});

	it('flies and asks for every scene that it is given', () => {
		const three = readOptions({}, ['creek', 'island', 'meadow']);
		expect(three.scenes).toEqual(['creek', 'island', 'meadow']);
		const two = readOptions({ scenes: 'creek,island' }, ['creek', 'island', 'meadow']);
		expect(leftOut(two)).toEqual(['meadow']);
	});

	it('takes plain hours, and each value of a list once', () => {
		const { scenes, hours } = routeOptions({ scenes: 'creek,creek', hours: '19,night,19,17.5' });
		expect(scenes).toEqual(['creek']);
		expect(hours).toEqual([19, 'night', 17.5]);
	});

	it.each([
		[{ scenes: 'skyway' }, '--scenes takes creek, island, not skyway'],
		[{ preset: 'max' }, '--preset takes low, medium, high, ultra, not max'],
		[{ hours: '24' }, '--hours takes day, low, night or hours from 0 up to 24, not 24'],
		[{ hours: 'day,' }, '--hours takes day, low, night or hours from 0 up to 24, not '],
		[{ rounds: '1.5' }, '--rounds takes a whole number, not 1.5'],
		[{ rounds: '0' }, '--rounds takes a number above 0, not 0'],
		[{ size: '1512' }, '--size takes a width and a height such as 1512x860, not 1512'],
		[{ seconds: 'all' }, '--seconds takes a number above 0, not all'],
	])('refuses %o', (values, message) => {
		expect(() => routeOptions(values)).toThrow(message);
	});
});
