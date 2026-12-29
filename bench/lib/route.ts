// The judgment of a showcase's camera route, and its report. A run flies the whole route at one hour
// and measures it without a break, so each second of the route has its own count of presented
// frames. At High, no second may fall under the floor (D-554). Everything here is pure:
// bench/route.ts flies the route and takes the readings, and `flightOf` turns them into a flight.

import { softwareRendererName } from '../../packages/engine/src/shared/software.ts';
import { percentiles } from '../../packages/engine/src/shared/stats.ts';
import { MAX_STEP_SECONDS } from '../../packages/engine/src/sketch/clock.ts';
import { BusyComputerError, QUIET_LOAD } from '../../tests/lib/cost-runs.ts';
import { type OtherWork, otherWorkProblem } from './other-work.ts';

/** The presets that a run may name. */
export const ROUTE_PRESETS = ['low', 'medium', 'high', 'ultra'] as const;
export type RoutePreset = (typeof ROUTE_PRESETS)[number];

/** The preset that must hold the floor. The other presets run for the record alone. */
export const JUDGED_PRESET: RoutePreset = 'high';

/** The rate that the judged preset must hold, in frames a second. */
export const ROUTE_FPS = 60;
/**
 * The frames that one stretch of the route may lack: the stretch's border can cut one frame off. A
 * frame belongs to the second that it is presented in, so at a steady 60 the frame that stands on a
 * border falls to either side of it.
 */
export const BORDER_FRAMES = 1;
/** The fewest frames that a single second may present at the judged preset. */
export const ROUTE_FLOOR = ROUTE_FPS - BORDER_FRAMES;

/** The slowest display that still counts as one of just under 60 Hz. */
export const SLOWEST_DISPLAY_HZ = 59.5;
/** A display under this rate shows no frames to spare over the 60 that the route must hold. */
const SPARE_DISPLAY_HZ = 60.5;
/**
 * How far the measured rate of a display may stand from its true rate, in hertz. A callback that
 * ends the measurement 1 ms late moves it by 0.012. Over a route of four minutes, that is 3 frames.
 */
const DISPLAY_ERROR_HZ = 0.02;

/** The hours that a check flies, by name: the scene's opening hour, a low sun, and the night. */
export const ROUTE_HOURS = ['day', 'low', 'night'] as const;
/** An hour of the check by name, or a plain hour of the scene's day. */
export type RouteHour = number | (typeof ROUTE_HOURS)[number];

/** The flights at each hour in a whole check. */
export const ROUTE_ROUNDS = 2;
/** The canvas of a whole check, in CSS pixels, and the device pixels in each. */
export const ROUTE_SIZE: readonly [number, number] = [1512, 860];
export const ROUTE_RATIO = 2;

/** How often one flight flies at most, while the machine alone spoils it. */
export const FLIGHT_TRIES = 3;

/** How far the scene's hour may stand from the one asked for: under the step of its slider. */
const HOUR_ERROR = 0.02;
/**
 * How far the route's clock may move against the wall clock with no slow frame to explain it, in
 * seconds. The slider gives tenths of a second about seven times a second.
 */
const CLOCK_ERROR = 0.5;
/**
 * The engine counts a quarter of a second at most for one frame (`MAX_STEP_SECONDS`), so a scene
 * under four frames a second runs slower than the wall clock. The steps of a scene and the times of
 * its frames on the display differ: two frames of an eighth of a second can share one step of a
 * quarter. So each frame explains a gap of its time above half that limit, in ms.
 */
const UNSLOWED_MS = (MAX_STEP_SECONDS * 1000) / 2;
/**
 * The share of a long frame that the engine's own work must fill before the frame counts as the
 * scene's. A display that sleeps or a tab that stops leaves a long frame with little work in it.
 */
const WORK_SHARE = 0.5;
/** The timed frames on each side of a frame that give its GPU time: one can be a cheap one. */
const TIMED_AROUND = 2;
/**
 * How long a gap between the two clocks must last to count, in seconds. A message can wait for a
 * busy page's thread, so it can come late and never early. The next message on time closes such a
 * gap, and a route that stood stays behind.
 */
const GAP_SECONDS = 2;
/** How far from a second its messages may lie, which give the camera's place on the route. */
const PLACE_SECONDS = 1;
/** How far a reading may stand ahead of the wall clock and still belong to the flight's start. */
const START_ERROR = 0.2;
/** Whole seconds that a measurement takes past the route's length, for its start and its end. */
const EXTRA_SECONDS = 2;

/** How far the pixel ratio may stand from the one asked for: the engine keeps it in 32 bits. */
const RATIO_ERROR = 0.001;

/** The time that a display of 60 Hz gives a frame, in ms. */
const FRAME_MS = 1000 / ROUTE_FPS;
/** GPU or CPU time of a frame, in ms, from which a whole second is too costly for the rate. */
const COSTLY_MS = 0.9 * FRAME_MS;
/** The slowest seconds of a flight that the report lists on their own. */
const LISTED_SECONDS = 8;

/** One part of the route, a few seconds long, with what the frame's work took there. */
export interface RoutePart {
	/** Seconds from the start of the route. */
	at: number;
	seconds: number;
	/** GPU time of a frame in ms: the median and the 95th percentile, or null without a GPU timer. */
	gpuMs: number | null;
	gpuP95Ms: number | null;
	/** CPU time of a frame on its busiest thread, in ms: the median. */
	cpuMs: number;
	/** The longest time between two presented frames, in ms. */
	longestMs: number;
	triangles: number;
	draws: number;
	/** The median GPU time of each pass, in ms. */
	passes: Record<string, number>;
	/** The median busy time per frame of each thread, in ms. */
	threads: Record<string, number>;
}

/** The longest frame of a flight: the time from the frame before it to its own presentation. */
export interface LongestFrame {
	ms: number;
	/** Seconds into the route at which it began. */
	at: number;
}

/** One presented frame, with the work that the engine timed in it. */
export interface FrameTime {
	/** The time from the frame before it to its own presentation. */
	ms: number;
	/** The time of its presentation, in ms from the measurement's start. */
	endMs: number;
	/** Its GPU time in ms, or null: the engine times one frame in eleven. */
	gpuMs: number | null;
	/** The busy time of each engine thread in the frame, in ms. */
	threads: Record<string, number>;
}

/** One second of the route, with the times of the frames that it presented. */
export interface RouteSecond {
	at: number;
	frames: number;
	/** The median and the longest GPU time of a frame in ms, or null where none was timed. */
	gpuMs: number | null;
	gpuMaxMs: number | null;
	/** The same of the CPU time on a frame's busiest thread. */
	cpuMs: number | null;
	cpuMaxMs: number | null;
	/** The longest frame of which the second holds a part, or null when no frame ended after it. */
	longest: FrameTime | null;
}

/** What the scene's own controls said while the flight ran. */
export interface RouteTrack {
	/** The controls' messages that the page got. */
	readings: number;
	/**
	 * Seconds into the measurement at which the route started, or null when it never did. Slow frames
	 * before the first messages do not move it.
	 */
	startedAt: number | null;
	/**
	 * Seconds into the measurement until which the controls tell of the route: the time of the last
	 * message. Where the scene's work made the last frame slow the route, one frame of that length
	 * counts too, as the next one is still on its way when the measurement ends.
	 */
	until: number;
	/** Seconds that the route's clock advanced from its start to the last message. */
	flown: number;
	/** Seconds that the route fell behind the wall clock, where the scene's slow frames explain it. */
	behind: number;
	/** The most seconds that the route's clock moved by a gap that lasted, less what they explain. */
	drift: number;
	/** The camera's place on the route at each second of the measurement, or null without a message. */
	places: readonly (number | null)[];
	/** The earliest and the latest hour that the scene showed, or null when a message gave none. */
	hours: readonly [number, number] | null;
	/** The messages whose camera was not in Auto. */
	notAuto: number;
	/** Whether the quality governor ran at any time, or null when a message did not say. */
	governor: boolean | null;
	/** The most steps that the quality governor had taken. */
	governorSteps: number;
}

/** How the engine drew at one moment of the flight. */
export interface PictureSample {
	preset: string;
	renderScale: number;
	lowestTier: boolean;
	/** The canvas in CSS pixels, and the device pixels in each. */
	canvas: readonly [number, number];
	pixelRatio: number;
}

/** What drew the flight. */
export interface FlightGpu {
	/** The GPU path that the engine chose: `webgpu`, `webgpu-compat` or `webgl2`. */
	tier: string;
	/** What the browser says of the GPU, or an empty text when it says nothing. */
	name: string;
}

/** One flight over the whole route at one hour. The picture is the worst that the flight drew. */
export interface RouteFlight extends PictureSample {
	/** The scene's id in the demos' address, `?demo=`. */
	scene: string;
	hour: RouteHour;
	round: number;
	/** 1 for the first try of the flight, and more where the machine spoiled the ones before. */
	attempt: number;
	gpu: FlightGpu;
	/** The hour of the scene's day that `hour` stands for. */
	clock: number;
	/** The display's refresh rate, measured on an empty page before the flight, or null. */
	displayHz: number | null;
	/** The rate of the drawing thread's callbacks as the engine measured it, which a full GPU slows. */
	callbackHz: number | null;
	/** The length of the route in seconds. */
	routeSeconds: number;
	/** The frames presented in each whole second, in order. */
	perSecond: readonly number[];
	/** The frame records that were read too late, whose frames the counts miss. */
	lostRecords: number;
	/** The same seconds with the times of their frames. */
	seconds: readonly RouteSecond[];
	longest: LongestFrame | null;
	track: RouteTrack;
	parts: readonly RoutePart[];
	errors: readonly string[];
	/** The machine's 1-minute load before the flight, and the highest during it. */
	load: readonly [number, number];
	/** What other processes did during the flight. */
	otherWork: OtherWork;
	/** The screen sharing programs that ran, by name. */
	sharing: readonly string[];
	/** What was wrong with the display's rate before the flight, or undefined when it held. */
	displayProblem?: string;
}

/** The parts of a `hud` message that the check reads: the scene's controls (examples/lib/controls.ts). */
interface HudGroups {
	groups?: readonly {
		name: string;
		buttons: readonly { id: string; active: boolean }[];
		slider?: { value: number; dial?: { off?: string } };
		governor?: { runs: boolean; steps: number };
	}[];
}

/** One `hud` message: when the page got it, in seconds from the measurement's start, and its data. */
export interface HudMessage {
	at: number;
	data: unknown;
}

/** What one `hud` message says of the flight. A part that the message lacks reads as null. */
export interface HudReading {
	at: number;
	/** Seconds into the route, which the controls show in Auto alone. */
	route: number | null;
	auto: boolean;
	/** The hour of the scene's day. The studio has none. */
	hour: number | null;
	governor: { runs: boolean; steps: number } | null;
}

/** Reads a `hud` message. */
export function readHud({ at, data }: HudMessage): HudReading {
	const groups = (data as HudGroups | null)?.groups ?? [];
	const group = (name: string) => groups.find((one) => one.name === name);
	const camera = group('camera');
	const hour = group('hour')?.slider;
	return {
		at,
		route: camera?.slider?.value ?? null,
		auto: camera?.buttons.some(({ id, active }) => id === 'Auto' && active) ?? false,
		hour: hour && hour.dial?.off === undefined ? hour.value : null,
		governor: group('quality')?.governor ?? null,
	};
}

/** The effects that a scene's controls offer, as the group and the id that a press posts. */
export function offeredEffects(
	data: unknown,
	effects: readonly (readonly [string, string])[],
): (readonly [string, string])[] {
	const groups = (data as HudGroups | null)?.groups ?? [];
	return effects.filter(([name, id]) =>
		groups.some((group) => group.name === name && group.buttons.some((button) => button.id === id)),
	);
}

/**
 * The start that the messages of each `GAP_SECONDS` agree on. A late message gives too late a start,
 * so the earliest one of each stretch is the closest to the truth. Messages that cover less time
 * make one stretch.
 */
function lastingStarts(clocks: readonly { at: number; start: number }[]): number[] {
	const from = clocks[0]?.at ?? 0;
	const whole = clocks.filter(({ at }) => at - from >= GAP_SECONDS);
	return (whole.length > 0 ? whole : clocks.slice(-1)).map((last) =>
		Math.min(
			...clocks
				.filter(({ at }) => at <= last.at && at >= last.at - GAP_SECONDS)
				.map(({ start }) => start),
		),
	);
}

/** The longest rise from a value to a later one of `ends`, which are the same values by default. */
function longestRise(values: readonly number[], ends = values): number {
	let lowest = Number.POSITIVE_INFINITY;
	let rise = 0;
	values.forEach((value, i) => {
		lowest = Math.min(lowest, value);
		rise = Math.max(rise, (ends[i] as number) - lowest);
	});
	return rise;
}

/**
 * The frames that the scene's own work made long enough to slow the route, with the seconds that
 * each explains. The work is the busiest thread's time and the GPU's. A frame's time also waits for
 * the work of the frame before. The engine times one frame in eleven on the GPU, so the longest of
 * the timed frames around it stands for the frame.
 */
export function slowedFrames(
	frames: readonly FrameTime[],
): { from: number; to: number; seconds: number }[] {
	const busy = (frame?: FrameTime) => Math.max(0, ...Object.values(frame?.threads ?? {}));
	const timed = frames.flatMap(({ gpuMs }) => (gpuMs === null ? [] : [gpuMs]));
	/** The timed frames before the frame at hand. */
	let past = 0;
	return frames.flatMap((frame, i) => {
		const near = timed.slice(Math.max(0, past - TIMED_AROUND), past + TIMED_AROUND);
		if (frame.gpuMs !== null) past++;
		const gpu = Math.max(0, ...near);
		const work = Math.max(busy(frame), busy(frames[i - 1])) + gpu;
		if (frame.ms <= UNSLOWED_MS || work < WORK_SHARE * frame.ms) return [];
		return [
			{ from: beganAt(frame), to: frame.endMs / 1000, seconds: (frame.ms - UNSLOWED_MS) / 1000 },
		];
	});
}

/**
 * What the scene's controls say of a flight over a route that loops after `loopSeconds`. The camera
 * goes to the route's start just after the measurement starts, so the messages before that belong to
 * no flight. The clock falls from the route's end to 0 where the route loops. The frames of the
 * flight tell a scene that is slow from a clock that moved for another reason.
 */
export function trackOf(
	messages: readonly HudMessage[],
	loopSeconds: number,
	frames: readonly FrameTime[] = [],
): RouteTrack {
	const readings = messages.map(readHud);
	const first = readings.findIndex(({ route, at }) => route !== null && route <= at + START_ERROR);
	const slowed = slowedFrames(frames);
	let flown = 0;
	/** Each message's time, and the time at which its place on the route would have started at 0. */
	const clocks: { at: number; start: number }[] = [];
	/** The same, less the time that slow frames explain: the ones that ended, and that began. */
	const ended: typeof clocks = [];
	const begun: typeof clocks = [];
	const explains = (counts: (frame: (typeof slowed)[number]) => boolean) =>
		slowed.reduce((sum, frame) => sum + (counts(frame) ? frame.seconds : 0), 0);
	for (const { at, route } of first < 0 ? [] : readings.slice(first)) {
		if (route === null) continue;
		const step = route - (flown % loopSeconds);
		flown += step - Math.round(step / loopSeconds) * loopSeconds;
		clocks.push({ at, start: at - flown });
		ended.push({ at, start: at - flown - explains(({ to }) => to <= at) });
		begun.push({ at, start: at - flown - explains(({ from }) => from <= at) });
	}
	const starts = lastingStarts(clocks);
	const [earliest] = lastingStarts(ended);
	const startedAt = earliest === undefined ? null : Math.max(0, earliest);
	const behind = (starts.at(-1) ?? 0) - (startedAt ?? 0);
	const last = frames.at(-1);
	const slowEnd = last !== undefined && slowed.at(-1)?.to === last.endMs / 1000;
	const hours = readings.flatMap(({ hour }) => (hour === null ? [] : [hour]));
	const governor = readings.map((reading) => reading.governor);
	return {
		readings: readings.length,
		startedAt,
		until: (clocks.at(-1)?.at ?? 0) + (slowEnd ? last.ms / 1000 : 0),
		flown,
		behind: slowed.length > 0 ? Math.max(0, behind) : 0,
		drift: Math.max(
			// The scene can take a long step before or after the display shows its frame.
			longestRise(lastingStarts(ended), lastingStarts(begun)),
			longestRise(starts.map((start) => -start)),
		),
		places: Array.from({ length: Math.ceil(clocks.at(-1)?.at ?? 0) }, (_, second) =>
			placeAt(clocks, second),
		),
		hours:
			hours.length > 0 && hours.length === readings.length
				? [Math.min(...hours), Math.max(...hours)]
				: null,
		notAuto: readings.filter(({ auto }) => !auto).length,
		governor: governor.some((one) => one?.runs)
			? true
			: governor.length === 0 || governor.includes(null)
				? null
				: false,
		governorSteps: Math.max(0, ...governor.map((one) => one?.steps ?? 0)),
	};
}

/**
 * The seconds of the route that the camera had flown at a time of the measurement, or null without
 * a message near it. A message can come late, so the earliest start of the messages around counts.
 */
function placeAt(clocks: readonly { at: number; start: number }[], time: number): number | null {
	const near = clocks.filter(({ at }) => Math.abs(at - time) <= PLACE_SECONDS);
	if (near.length === 0) return null;
	const place = time - Math.min(...near.map(({ start }) => start));
	return Math.max(0, Math.round(place * 100) / 100);
}

/** The refresh rate in hertz that the times of a page's frame callbacks show, in ms, or null. */
export function displayRate(times: readonly number[]): number | null {
	const intervals = times.slice(1).map((time, i) => time - (times[i] as number));
	const sorted = [...intervals].sort((a, b) => a - b);
	const median = sorted[sorted.length >> 1];
	if (median === undefined || !(median > 0)) return null;
	// A late callback skips whole refreshes, so each interval counts the refreshes that it spans.
	const refreshes = intervals.reduce((sum, ms) => sum + Math.round(ms / median), 0);
	return (1000 * refreshes) / ((times.at(-1) as number) - (times[0] as number));
}

/**
 * The frames a second that a display can show of the 60 that the route must hold: 60, or the
 * display's own rate where it is just under 60, such as 59.94 Hz. Null for a slower display, which
 * cannot show the rate.
 */
export function shownRate(displayHz: number | null): number | null {
	if (displayHz === null || displayHz < SLOWEST_DISPLAY_HZ) return null;
	return Math.min(ROUTE_FPS, displayHz);
}

/**
 * The whole frames that a stretch of the route needs on a display, less the frames of its border. A
 * display of 59.94 Hz shows 179.82 frames in 3 seconds. No display shows a part of a frame, so that
 * number is rounded down. A display with no frames to spare gets one frame less for each 50 seconds
 * of the stretch, as its measured rate can stand 0.02 Hz over its true one.
 */
export function neededFrames(displayHz: number | null, seconds: number): number {
	const spares = displayHz === null || displayHz >= SPARE_DISPLAY_HZ;
	const error = spares ? 0 : Math.floor(DISPLAY_ERROR_HZ * seconds);
	return Math.floor((shownRate(displayHz) ?? ROUTE_FPS) * seconds) - error;
}

/** A stretch of whole seconds, and the frames that it lacks. */
export interface ShortStretch {
	from: number;
	seconds: number;
	lacks: number;
}

/**
 * The stretch of the flight that lacks the most of the frames that it needs on a display, the
 * shortest of equal ones, or null when none lacks more than the frame that its border may cut.
 */
export function shortStretch(
	perSecond: readonly number[],
	displayHz: number | null,
): ShortStretch | null {
	let worst: ShortStretch | null = null;
	for (let from = 0; from < perSecond.length; from++) {
		let frames = 0;
		for (let end = from; end < perSecond.length; end++) {
			frames += perSecond[end] as number;
			const seconds = end - from + 1;
			const lacks = neededFrames(displayHz, seconds) - frames;
			if (lacks <= BORDER_FRAMES) continue;
			if (!worst || lacks > worst.lacks || (lacks === worst.lacks && seconds < worst.seconds))
				worst = { from, seconds, lacks };
		}
	}
	return worst;
}

/** The seconds that a measurement of a route of `routeSeconds` takes. */
export const measuredSeconds = (routeSeconds: number) => Math.ceil(routeSeconds) + EXTRA_SECONDS;

/**
 * The frames of each second of the route, from the seconds that the engine counted. The engine
 * counts a second once a later frame closes it. So the seconds of a picture that froze until the end
 * of the measurement are missing from its list, and each of them held no whole second of frames:
 * they count 0 here. A measurement that ended before the route did gets no such seconds.
 */
export function routeCounts(
	counted: readonly number[],
	measured: number,
	needed: number,
): number[] {
	const seconds = counted.slice(0, needed);
	while (measured >= needed && seconds.length < needed) seconds.push(0);
	return seconds;
}

/** The worst of the pictures that a flight drew, each value on its own, against what was asked. */
export function worstPicture(
	samples: readonly PictureSample[],
	asked: Pick<RouteOptions, 'preset' | 'size' | 'ratio'>,
): PictureSample {
	const other = <T>(pick: (sample: PictureSample) => T, same: (value: T) => boolean) =>
		samples.map(pick).find((value) => !same(value));
	const first = samples[0];
	if (!first) throw new Error('the page gave no reading of its picture');
	return {
		preset:
			other(
				({ preset }) => preset,
				(preset) => preset === asked.preset,
			) ?? first.preset,
		renderScale: Math.min(...samples.map(({ renderScale }) => renderScale)),
		lowestTier: samples.some(({ lowestTier }) => lowestTier),
		canvas:
			other(
				({ canvas }) => canvas,
				(canvas) => canvas[0] === asked.size[0] && canvas[1] === asked.size[1],
			) ?? first.canvas,
		pixelRatio: Math.min(...samples.map(({ pixelRatio }) => pixelRatio)),
	};
}

/** What the tool reads during one flight, before anything is worked out from it. */
export interface FlightReadings
	extends Pick<
		RouteFlight,
		| 'scene'
		| 'hour'
		| 'round'
		| 'attempt'
		| 'gpu'
		| 'clock'
		| 'routeSeconds'
		| 'displayHz'
		| 'displayProblem'
		| 'parts'
		| 'errors'
		| 'load'
		| 'otherWork'
		| 'sharing'
	> {
	/** The engine's measurement of the whole flight. */
	measured: {
		seconds: number;
		perSecond: readonly number[];
		lostRecords: number;
		callbackHz: number | null;
		/** Every presented frame, in order. */
		frames: readonly FrameTime[];
	};
	messages: readonly HudMessage[];
	pictures: readonly PictureSample[];
	/** The length of the scene's whole route, where the flight covers a part of it. */
	loopSeconds: number;
}

/** The longest of the frames, or undefined without one. */
const longestOf = (frames: readonly FrameTime[]): FrameTime | undefined =>
	frames.reduce<FrameTime | undefined>(
		(longest, frame) => (longest && longest.ms >= frame.ms ? longest : frame),
		undefined,
	);

/** Seconds from the measurement's start at which a frame began. */
const beganAt = ({ ms, endMs }: FrameTime) => Math.max(0, endMs - ms) / 1000;

/** The middle one of the times and the longest, or nulls without one. */
function middleAndMost(times: readonly number[]): [number | null, number | null] {
	const { count, median, max } = percentiles(times);
	return count > 0 ? [median, max] : [null, null];
}

/** Each counted second, with the times of the frames that it presented. */
function secondsOf(counts: readonly number[], frames: readonly FrameTime[]): RouteSecond[] {
	return counts.map((count, at) => {
		const ended = frames.filter(({ endMs }) => Math.floor(endMs / 1000) === at);
		const [gpuMs, gpuMaxMs] = middleAndMost(
			ended.flatMap((frame) => (frame.gpuMs === null ? [] : [frame.gpuMs])),
		);
		const [cpuMs, cpuMaxMs] = middleAndMost(
			ended.map(({ threads }) => Math.max(0, ...Object.values(threads))),
		);
		const longest = longestOf(
			frames.filter((frame) => beganAt(frame) < at + 1 && frame.endMs / 1000 > at),
		);
		return { at, frames: count, gpuMs, gpuMaxMs, cpuMs, cpuMaxMs, longest: longest ?? null };
	});
}

/** The seconds that a flight over a route needs at the least, from the measurement's start. */
const secondsNeeded = ({ startedAt }: RouteTrack, routeSeconds: number) =>
	Math.ceil((startedAt ?? 0) + routeSeconds);

/** A flight from the tool's readings. */
export function flightOf(readings: FlightReadings, options: RouteOptions): RouteFlight {
	const { measured, messages, pictures, loopSeconds, ...rest } = readings;
	const track = trackOf(messages, loopSeconds, measured.frames);
	const needed = secondsNeeded(track, readings.routeSeconds);
	// A slow scene reaches the route's end later. The seconds until then count too, as far as the
	// measurement went.
	const later = Math.ceil((track.startedAt ?? 0) + readings.routeSeconds + track.behind);
	const counted = Math.max(needed, Math.min(later, Math.floor(measured.seconds)));
	const perSecond = routeCounts(measured.perSecond, measured.seconds, counted);
	const longest = longestOf(measured.frames);
	return {
		...rest,
		...worstPicture(pictures, options),
		callbackHz: measured.callbackHz,
		perSecond,
		seconds: secondsOf(perSecond, measured.frames),
		lostRecords: measured.lostRecords,
		longest: longest ? { ms: longest.ms, at: beganAt(longest) } : null,
		track,
	};
}

/** A second of the route under the floor. */
export interface SlowSecond {
	at: number;
	frames: number;
}

/** The seconds of a flight that presented fewer frames than the floor. */
export const slowSeconds = ({ perSecond }: Pick<RouteFlight, 'perSecond'>): SlowSecond[] =>
	perSecond.flatMap((frames, at) => (frames < ROUTE_FLOOR ? [{ at, frames }] : []));

const seconds = (value: number) => value.toFixed(1);

/** Why the scene's own controls say that the flight is not the one asked for. */
function trackFaults(flight: RouteFlight): string[] {
	const { track, clock, routeSeconds } = flight;
	// Out of Auto the scene sends its controls on a change alone.
	if (track.readings === 0)
		return ['the scene sent none of its controls, as it does when the camera is not in Auto'];
	const faults: string[] = [];
	if (!track.hours) faults.push("the scene's controls showed no hour of the day");
	else if (track.hours.some((hour) => Math.abs(hour - clock) > HOUR_ERROR))
		faults.push(
			`the scene stood at ${track.hours.map((hour) => hour.toFixed(2)).join(' to ')} h, not at ${clock} h`,
		);
	if (track.notAuto > 0) faults.push('the camera was not in Auto for the whole flight');
	if (track.startedAt === null) faults.push("the camera did not go to the route's start");
	else {
		if (track.drift > CLOCK_ERROR)
			faults.push(
				`the route's clock moved by ${seconds(track.drift)} s against the wall clock, which no slow frame explains: the display may have slept, the window may have been hidden, or the page may have stopped`,
			);
		// A scene too slow to reach the end is a miss, once its controls tell of the route's whole time.
		// Without a miss, nobody judged the rest.
		const late =
			track.behind > 0 &&
			track.until - track.startedAt >= routeSeconds &&
			flightMiss(flight) !== undefined;
		if (track.flown < routeSeconds && !late)
			faults.push(
				`the camera flew ${seconds(track.flown)} of the route's ${seconds(routeSeconds)} seconds`,
			);
	}
	return faults;
}

/** Why the GPU path is not the one that the judged preset must hold the floor on. */
function gpuFaults({ gpu }: RouteFlight, { preset, software }: RouteOptions): string[] {
	if (software || preset !== JUDGED_PRESET) return [];
	const faults: string[] = [];
	if (gpu.tier !== 'webgpu') faults.push(`the engine drew with ${gpu.tier}, not with webgpu`);
	if (gpu.name === '') faults.push('the browser did not name its GPU');
	else if (softwareRendererName(gpu.name))
		faults.push(`the browser drew on the software GPU ${gpu.name}`);
	return faults;
}

/** Why the engine drew another picture than the one asked for. */
function pictureFaults(flight: RouteFlight, { preset, size, ratio }: RouteOptions): string[] {
	const faults: string[] = [];
	const { canvas, pixelRatio, renderScale, lowestTier, track } = flight;
	if (flight.preset !== preset)
		faults.push(`the engine ran the preset ${flight.preset}, not ${preset}`);
	const judged = preset === JUDGED_PRESET;
	// A preset may cap the pixel ratio, so only the judged one must draw at the ratio asked for.
	if (
		canvas[0] !== size[0] ||
		canvas[1] !== size[1] ||
		(judged && Math.abs(pixelRatio - ratio) > RATIO_ERROR)
	)
		faults.push(
			`the canvas was ${canvas.join(' by ')} points at ${pixelRatio} pixels each, not ${size.join(' by ')} at ${ratio}`,
		);
	if (!judged) return faults;
	if (renderScale < 1) faults.push(`the engine drew at ${renderScale} of the full resolution`);
	if (lowestTier) faults.push('the engine drew in its lowest quality tier');
	if (track.readings > 0 && track.governor === null)
		faults.push("the scene's controls did not say whether the quality governor ran");
	if (track.governor)
		faults.push(
			`the quality governor ran, which may lower the picture, and took ${track.governorSteps} steps`,
		);
	return faults;
}

/**
 * Why the machine or its display could not give a figure this time. The highest load during the
 * flight is no reason: the page's own threads are part of it, and by how much differs.
 */
function machineFaults({ load, otherWork, displayHz, displayProblem }: RouteFlight): string[] {
	const faults: string[] = [];
	const [before] = load;
	if (before >= QUIET_LOAD)
		faults.push(
			`the 1-minute load was ${before.toFixed(1)} before the flight, not under ${QUIET_LOAD}`,
		);
	const others = otherWorkProblem(otherWork);
	if (others) faults.push(others);
	if (displayProblem) faults.push(displayProblem);
	else if (displayHz === null) faults.push('the page measured no display rate');
	return faults;
}

/**
 * Why a flight gives no figure, one sentence each, or an empty list for a figure that counts: the
 * page failed, the flight or the picture was not the one asked for, the machine did other work, the
 * display was too slow, or the measurement missed a part of the route.
 */
export function flightFaults(flight: RouteFlight, options: RouteOptions): string[] {
	const faults = flight.errors.map((error) => `the page reported an error: ${error}`);
	faults.push(
		...trackFaults(flight),
		...gpuFaults(flight, options),
		...pictureFaults(flight, options),
		...machineFaults(flight),
	);
	const { displayHz, displayProblem } = flight;
	if (!displayProblem && displayHz !== null && shownRate(displayHz) === null)
		faults.push(`the display runs at ${displayHz.toFixed(2)} Hz, which cannot show ${ROUTE_FPS}`);
	if (flight.lostRecords > 0)
		faults.push(`${flight.lostRecords} frame records were read too late to count`);
	const needed = secondsNeeded(flight.track, flight.routeSeconds);
	if (flight.perSecond.length < needed)
		faults.push(
			`the measurement ended after ${flight.perSecond.length} of the ${needed} seconds that the route needs`,
		);
	return faults;
}

/** How far a slow scene fell behind, and what of the route it never reached, or nothing. */
function behindText({ track, routeSeconds }: RouteFlight): string {
	if (track.behind <= CLOCK_ERROR) return '';
	const rest =
		track.flown < routeSeconds
			? `, so the camera flew ${seconds(track.flown)} of its ${seconds(routeSeconds)} seconds`
			: '';
	return `. Frames over ${MAX_STEP_SECONDS} s held the route back by ${seconds(track.behind)} s${rest}`;
}

/** What a flight missed at the judged preset, in one sentence, or undefined when it held the rate. */
export function flightMiss(flight: RouteFlight): string | undefined {
	const slow = slowSeconds(flight);
	const [worst] = [...slow].sort((a, b) => a.frames - b.frames);
	if (worst)
		return `${slow.length} of ${flight.perSecond.length} seconds under ${ROUTE_FLOOR} frames, the worst ${worst.frames} at ${worst.at} s${behindText(flight)}`;
	const short = shortStretch(flight.perSecond, flight.displayHz);
	if (!short) return undefined;
	return `the ${short.seconds} seconds from ${short.from} s lack ${short.lacks} frames of ${neededFrames(flight.displayHz, short.seconds)}, and a border cuts ${BORDER_FRAMES} at most`;
}

/**
 * The seconds behind a miss: each one under the floor, or the ones under 60 of the stretch that
 * lacks frames. The fewest frames come first, and of equal seconds the longest frame.
 */
export function missedSeconds(flight: RouteFlight): RouteSecond[] {
	const slow = new Set(slowSeconds(flight).map(({ at }) => at));
	const short = slow.size > 0 ? null : shortStretch(flight.perSecond, flight.displayHz);
	const long = ({ longest }: RouteSecond) => longest?.ms ?? 0;
	return flight.seconds
		.filter(({ at, frames }) =>
			short
				? at >= short.from && at < short.from + short.seconds && frames < ROUTE_FPS
				: slow.has(at),
		)
		.sort((a, b) => a.frames - b.frames || long(b) - long(a) || a.at - b.at);
}

/** Where a missed second lost its frames, as far as the engine's own times tell. */
function causeOf({ gpuMs, gpuMaxMs, cpuMs, cpuMaxMs, longest }: RouteSecond): string {
	if ((gpuMs ?? 0) >= COSTLY_MS) return 'the whole second is too costly for the GPU';
	if ((cpuMs ?? 0) >= COSTLY_MS) return 'the whole second is too costly for the processor';
	const [thread, busy] = Object.entries(longest?.threads ?? {}).sort(
		([, a], [, b]) => b - a,
	)[0] ?? ['', 0];
	if (busy >= FRAME_MS) return `a stall: ${thread} worked for ${busy.toFixed(1)} ms in one frame`;
	if (Math.max(longest?.gpuMs ?? 0, gpuMaxMs ?? 0) >= FRAME_MS)
		return 'a stall: the GPU took one frame longer than a refresh';
	if ((cpuMaxMs ?? 0) >= FRAME_MS)
		return 'a stall: the processor took one frame longer than a refresh';
	return 'the engine timed no long work: look at the display, the window server and shader builds';
}

/** The time of a frame in a second: the middle one, and the longest. */
const span = (middle: number | null, most: number | null) =>
	middle === null || most === null
		? 'not timed'
		: `${middle.toFixed(1)} ms, ${most.toFixed(1)} at most`;

/** A line for each of a flight's worst missed seconds: its place, its times and their likely cause. */
export function missLines(flight: RouteFlight): string[] {
	const missed = missedSeconds(flight);
	const lines = missed.slice(0, LISTED_SECONDS).map((second) => {
		const { at, frames, longest, gpuMs, gpuMaxMs, cpuMs, cpuMaxMs } = second;
		const frame = longest
			? `longest frame ${longest.ms.toFixed(1)} ms from ${beganAt(longest).toFixed(2)} s`
			: 'no frame ended';
		const place = flight.track.places[at] ?? at;
		const route = Math.abs(place - at) > CLOCK_ERROR ? `, at ${seconds(place)} s of the route` : '';
		return `at ${at} s${route}: ${frames} frames, ${frame}, GPU ${span(gpuMs, gpuMaxMs)}, CPU ${span(cpuMs, cpuMaxMs)}: ${causeOf(second)}`;
	});
	const more = missed.length - lines.length;
	return more > 0 ? [...lines, `and ${more} more, in route.json`] : lines;
}

/**
 * What went wrong in a run, in lines for the report. The reasons for no figure come first. A stopped
 * clock, as of a sleeping display, also leaves seconds without frames, so a line says that before the
 * misses that it can explain.
 */
export function verdictLines(
	flights: readonly RouteFlight[],
	{ faults, misses }: Pick<RouteVerdict, 'faults' | 'misses'>,
	{ preset }: Pick<RouteOptions, 'preset'>,
): string[] {
	const missed = preset === JUDGED_PRESET ? flights.filter((flight) => flightMiss(flight)) : [];
	return [
		...faults.map((fault) => `NO FIGURE: ${fault}`),
		...missed
			.filter(({ track }) => track.drift > CLOCK_ERROR)
			.map(
				(flight) =>
					`${flightName(flight)}: its misses below may come from the stopped clock, not from the scene`,
			),
		...misses.map((miss) => `FAIL: ${miss}`),
		...missed.flatMap((flight) =>
			missLines(flight).map((line) => `  ${flightName(flight)}, ${line}`),
		),
	];
}

/** Waits for a page's answer, and fails once `limitMs` have passed: a page that hangs gives none. */
export async function answerWithin<T>(
	answer: Promise<T>,
	limitMs: number,
	what: string,
): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error(`the page hung: ${what} took over ${limitMs / 1000} s`)),
			limitMs,
		);
	});
	try {
		return await Promise.race([answer, late]);
	} finally {
		clearTimeout(timer);
	}
}

/** A display as the machine names it. */
export interface RouteDisplay {
	name: string;
	points: readonly [number, number];
	scale: number;
	maxHz: number;
}

/** What the flights were shown on, in one line for the display and one for screen sharing. */
export function screenLines(
	display: RouteDisplay | null,
	flights: readonly Pick<RouteFlight, 'displayHz' | 'sharing'>[],
): string[] {
	const rates = flights.flatMap(({ displayHz }) => (displayHz === null ? [] : [displayHz]));
	const measured =
		rates.length > 0
			? `measured ${Math.min(...rates).toFixed(2)} to ${Math.max(...rates).toFixed(2)} Hz`
			: 'no rate measured';
	const named = display
		? `${display.name}, ${display.points.join(' by ')} points at ${display.scale} pixels each, ${display.maxHz} Hz at most`
		: 'not named by this machine';
	const sharing = [...new Set(flights.flatMap((flight) => flight.sharing))];
	return [
		`Display: ${named}, ${measured}.`,
		`Screen sharing: ${sharing.length > 0 ? `${sharing.join(', ')} ran` : 'no program found'}.`,
	];
}

/** A try of a flight that the machine spoiled, so the flight flew again. */
export interface SpoiledTry {
	name: string;
	attempt: number;
	/** What was wrong with the machine. */
	faults: string[];
	/** What the try measured, or nothing when the wait for a quiet machine ran out. */
	flight?: RouteFlight;
}

/**
 * Why a flight flies again: what was wrong with the machine, when nothing else was. It is empty for
 * a flight that gives a figure, and for one with a fault of the page or the scene. It is empty after
 * a miss too, whatever the machine did, or the check would pick the best of its tries.
 */
export function spoiledBy(flight: RouteFlight, options: RouteOptions): string[] {
	if (testsTheTool(options)) return [];
	const machine = machineFaults(flight);
	if (flightFaults(flight, options).length > machine.length) return [];
	return options.preset === JUDGED_PRESET && flightMiss(flight) ? [] : machine;
}

/** What a flight gives once its route is measured, whatever the page does after that. */
export interface FlownRoute {
	flight: RouteFlight;
	/** Why the work on the page after the flight stopped, such as a page that hung in a held view. */
	stopped?: string;
	/** Why the page did not close. It draws on, so no other flight may fly beside it. */
	unclosed?: string;
}

/**
 * Flies each flight that the options name, and hands each one to `kept` at once. A flight without a
 * result ends the run, and so does a page that draws on while another flight waits. The flights
 * before it keep their verdict. Returns why the run stopped, or nothing for a run that went through.
 */
export async function flyAll<T extends FlownRoute>(
	options: Pick<RouteOptions, 'scenes' | 'hours' | 'rounds'>,
	fly: (at: Pick<RouteFlight, 'scene' | 'hour' | 'round'>) => Promise<T>,
	kept: (done: T) => void,
): Promise<string | undefined> {
	const plan = Array.from({ length: options.rounds }, (_, k) => k + 1).flatMap((round) =>
		options.scenes.flatMap((scene) => options.hours.map((hour) => ({ scene, hour, round }))),
	);
	for (const [i, at] of plan.entries()) {
		let done: T;
		try {
			done = await fly(at);
		} catch (error) {
			return `${flightName(at)}: ${(error as Error).message}`;
		}
		kept(done);
		const stopped = done.stopped ?? (i + 1 < plan.length ? done.unclosed : undefined);
		if (stopped) return `${flightName(at)}: ${stopped}`;
	}
	return undefined;
}

/**
 * Flies until the machine leaves a try alone, `FLIGHT_TRIES` times at most, and returns the last try.
 * `spoiled` hears of each try before it. A wait for a quiet machine that runs out is a spoiled try,
 * and its error stops the run after the last one.
 */
export async function flyTries<T extends FlownRoute>(
	name: string,
	options: RouteOptions,
	fly: (attempt: number) => Promise<T>,
	spoiled: (attempt: SpoiledTry) => void,
): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		try {
			const done = await fly(attempt);
			const faults = spoiledBy(done.flight, options);
			if (faults.length === 0 || attempt === FLIGHT_TRIES || done.stopped || done.unclosed)
				return done;
			spoiled({ name, attempt, faults, flight: done.flight });
		} catch (error) {
			if (!(error instanceof BusyComputerError)) throw error;
			spoiled({ name, attempt, faults: [error.message] });
			if (attempt === FLIGHT_TRIES) throw error;
		}
	}
}

export interface RouteVerdict {
	/** Why flights gave no figure, or did not run at all, with the flight's name. */
	faults: string[];
	/** The flights that missed the rate, at the judged preset alone. */
	misses: string[];
	/** Why the run judges no frame rate at all, or an empty list when it judges one. */
	judgesNothing: string[];
	/** The parts of a whole check that the run left out. */
	leftOut: string[];
	/** True for a whole check whose every flight gives a figure and holds the rate. */
	passed: boolean;
}

const HOUR_NAMES = { day: 'by day', low: 'at a low sun', night: 'at night' } as const;
const hourName = (hour: RouteHour) =>
	typeof hour === 'number' ? `at ${hour} h` : HOUR_NAMES[hour];

/** A flight's name in the report, such as `island at a low sun, round 2`. */
export const flightName = ({ scene, hour, round }: Pick<RouteFlight, 'scene' | 'hour' | 'round'>) =>
	`${scene} ${hourName(hour)}, round ${round}`;

/** The names of the flights that a run makes: each scene at each hour, in each round. */
export function flightNames({
	scenes,
	hours,
	rounds,
}: Pick<RouteOptions, 'scenes' | 'hours' | 'rounds'>): string[] {
	return Array.from({ length: rounds }, (_, k) => k + 1).flatMap((round) =>
		scenes.flatMap((scene) => hours.map((hour) => flightName({ scene, hour, round }))),
	);
}

/** The flights that the run should hold and does not, by name. */
export function missingFlights(
	flights: readonly RouteFlight[],
	options: Pick<RouteOptions, 'scenes' | 'hours' | 'rounds'>,
): string[] {
	const flown = new Set(flights.map(flightName));
	return flightNames(options).filter((name) => !flown.has(name));
}

/** True for a run that only tests the tool, whose figures say nothing of the scenes. */
export const testsTheTool = ({
	software,
	trial,
	seconds,
}: Pick<RouteOptions, 'software' | 'trial' | 'seconds'>): boolean =>
	software || trial || seconds !== null;

/** Why a run with these options judges no frame rate. */
export function judgesNothing(options: RouteOptions): string[] {
	const reasons: string[] = [];
	if (options.software) reasons.push('it drew on the software GPU');
	if (options.trial) reasons.push('NULL3D_COST_TRIAL skipped the wait for a quiet machine');
	if (options.seconds !== null)
		reasons.push(`it flew ${options.seconds} seconds and not the whole route`);
	if (options.preset !== JUDGED_PRESET)
		reasons.push(`the preset ${options.preset} has no floor, only ${JUDGED_PRESET} has`);
	return reasons;
}

/** What a whole check holds and a run with these options leaves out. */
export function leftOut(options: RouteOptions): string[] {
	const { allScenes, scenes, hours, rounds, size, ratio } = options;
	const out = allScenes.filter((scene) => !scenes.includes(scene));
	for (const hour of ROUTE_HOURS)
		if (!hours.includes(hour)) out.push(`the route ${hourName(hour)}`);
	if (rounds < ROUTE_ROUNDS) out.push(`round ${ROUTE_ROUNDS}`);
	if (size[0] !== ROUTE_SIZE[0] || size[1] !== ROUTE_SIZE[1] || ratio !== ROUTE_RATIO)
		out.push(`a canvas of ${ROUTE_SIZE.join(' by ')} points at ${ROUTE_RATIO} pixels each`);
	return out;
}

/**
 * Judges the flights of a run. Each flight that the options name must be there once, so a run that
 * stopped early does not pass.
 */
export function judgeRoute(flights: readonly RouteFlight[], options: RouteOptions): RouteVerdict {
	const faults = missingFlights(flights, options).map((name) => `${name}: the flight did not run`);
	const asked = new Set(flightNames(options));
	const seen = new Set<string>();
	const misses: string[] = [];
	for (const flight of flights) {
		const name = flightName(flight);
		if (!asked.has(name)) faults.push(`${name}: the run does not name this flight`);
		if (seen.has(name)) faults.push(`${name}: the flight is there twice`);
		seen.add(name);
		for (const fault of flightFaults(flight, options)) faults.push(`${name}: ${fault}`);
		const miss = options.preset === JUDGED_PRESET ? flightMiss(flight) : undefined;
		if (miss) misses.push(`${name}: ${miss}`);
	}
	const nothing = judgesNothing(options);
	const missing = leftOut(options);
	const held = faults.length === 0 && misses.length === 0;
	return {
		faults,
		misses,
		judgesNothing: nothing,
		leftOut: missing,
		passed: held && nothing.length === 0 && missing.length === 0,
	};
}

/**
 * The last line of a run's report, and whether the run ends as failed. Only a whole check that holds
 * says `pass`. Any other run says in words what it judged and what it did not.
 */
export function outcome(
	verdict: RouteVerdict,
	options: RouteOptions,
): { text: string; failed: boolean } {
	const { faults, misses, passed } = verdict;
	if (passed) return { text: 'pass', failed: false };
	if (verdict.judgesNothing.length > 0) {
		// A run for the record must still give its figures; a trial of the tool may lack them.
		return {
			text: `This run judges no frame rate: ${verdict.judgesNothing.join(', and ')}.`,
			failed: !testsTheTool(options) && faults.length > 0,
		};
	}
	const judged = `${options.scenes.join(' and ')} ${options.hours.map(hourName).join(', ')}, ${options.rounds} ${options.rounds === 1 ? 'round' : 'rounds'}, ${options.size.join(' by ')} points at ${options.ratio} pixels each`;
	const left = verdict.leftOut.length > 0 ? ` Not judged: ${verdict.leftOut.join(', ')}.` : '';
	if (faults.length > 0 || misses.length > 0)
		return { text: `The route check failed. Judged: ${judged}.${left}`, failed: true };
	return {
		text: `These flights held the floor, and this is not the whole route check. Judged: ${judged}.${left}`,
		failed: false,
	};
}

/** The fewest frames in a second of the part, or null when no whole second of it was counted. */
export function partFloor(flight: Pick<RouteFlight, 'perSecond'>, part: RoutePart): number | null {
	const counts = flight.perSecond.slice(
		Math.floor(part.at),
		Math.max(Math.floor(part.at) + 1, Math.ceil(part.at + part.seconds)),
	);
	return counts.length > 0 ? Math.min(...counts) : null;
}

/** A flight's parts, the slowest second first, and the costliest for the GPU first of equal ones. */
export function slowestParts(flight: RouteFlight): RoutePart[] {
	const rank = (part: RoutePart) => partFloor(flight, part) ?? Number.POSITIVE_INFINITY;
	return [...flight.parts].sort(
		(a, b) => rank(a) - rank(b) || (b.gpuP95Ms ?? b.gpuMs ?? 0) - (a.gpuP95Ms ?? a.gpuMs ?? 0),
	);
}

/**
 * The place on the route, in seconds, of the middle of a part. A slow scene stands behind the wall
 * clock, so the controls say where the camera was.
 */
export function middleOf({ track }: Pick<RouteFlight, 'track'>, part: RoutePart): number {
	const middle = part.at + part.seconds / 2;
	return track.places[Math.round(middle)] ?? middle;
}

const TOP_PASSES = 3;
const ms = (value: number | null) => (value === null ? '-' : value.toFixed(2));

/** The passes of a part that take the most GPU time, with their times, the costliest first. */
export const costliestPasses = ({ passes }: Pick<RoutePart, 'passes'>): Record<string, number> =>
	Object.fromEntries(
		Object.entries(passes)
			.sort(([, a], [, b]) => b - a)
			.slice(0, TOP_PASSES),
	);

/** The costliest passes of a part, in words. */
const topPasses = (part: RoutePart): string =>
	Object.entries(costliestPasses(part))
		.map(([name, time]) => `${name} ${time.toFixed(2)}`)
		.join(', ') || '-';

/** The parts of a flight as a Markdown table, in the route's order. */
export function partsTable(flight: RouteFlight): string[] {
	return [
		'| Route, s | Slowest second, frames | GPU ms, median | GPU ms, 95th | CPU ms | Triangles, million | Draws | Largest passes, ms |',
		'| --- | --- | --- | --- | --- | --- | --- | --- |',
		...flight.parts.map((part) =>
			[
				'',
				`${Math.round(part.at)} to ${Math.round(part.at + part.seconds)}`,
				partFloor(flight, part) ?? '-',
				ms(part.gpuMs),
				ms(part.gpuP95Ms),
				ms(part.cpuMs),
				(part.triangles / 1e6).toFixed(2),
				part.draws,
				topPasses(part),
				'',
			]
				.join(' | ')
				.trim(),
		),
	];
}

/** A flight's longest frame, in words: its length, and its place on the route. */
export function longestText({ longest }: Pick<RouteFlight, 'longest'>): string {
	return longest ? `${seconds(longest.ms)} ms at ${seconds(longest.at)} s` : '-';
}

/** One row for each flight, as a Markdown table. */
export function flightsTable(flights: readonly RouteFlight[]): string[] {
	return [
		'| Flight | Try | Hour | Seconds counted | Seconds under the floor | Slowest second, frames | Longest frame | Highest GPU ms, 95th | Load before, and highest | GPU |',
		'| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
		...flights.map((flight) => {
			const gpu = flight.parts.flatMap(({ gpuP95Ms }) => (gpuP95Ms === null ? [] : [gpuP95Ms]));
			const slowest = flight.perSecond.length > 0 ? Math.min(...flight.perSecond) : '-';
			return `| ${flightName(flight)} | ${flight.attempt} | ${flight.clock} | ${flight.perSecond.length} | ${slowSeconds(flight).length} | ${slowest} | ${longestText(flight)} | ${gpu.length > 0 ? Math.max(...gpu).toFixed(2) : '-'} | ${flight.load.map((load) => load.toFixed(1)).join(', ')} | ${flight.gpu.tier}, ${flight.gpu.name || 'no name'} |`;
		}),
	];
}

/** What a run of the tool flies, from its command line. */
export interface RouteOptions {
	/** Every scene that the whole check flies, so a kept run is judged by the scenes of its own day. */
	allScenes: string[];
	scenes: string[];
	preset: RoutePreset;
	hours: RouteHour[];
	rounds: number;
	/** The canvas in CSS pixels, and the device pixels in each. */
	size: [number, number];
	ratio: number;
	/** Seconds of each part of the report. */
	part: number;
	/** Fly this many seconds from the start alone, or null for the whole route. */
	seconds: number | null;
	/** Hold the camera at the slowest part and turn one effect off at a time. */
	effects: boolean;
	/** Keep the window where the person sees it, rather than past the edge of the display. */
	front: boolean;
	/** Draw on the software GPU, which tests the tool and judges nothing. */
	software: boolean;
	/** `NULL3D_COST_TRIAL` skips the wait for a quiet machine, so the run judges nothing. */
	trial: boolean;
}

/** The values that `parseArgs` of `node:util` reads, by option name. */
export type RouteValues = Record<string, string | boolean | undefined>;

const positive = (name: string, text: string): number => {
	const value = Number(text);
	if (!(value > 0) || !Number.isFinite(value))
		throw new Error(`--${name} takes a number above 0, not ${text}`);
	return value;
};

/** One of `known`, or the reason that `text` is none of them. */
function oneOf<T extends string>(name: string, text: string, known: readonly T[]): T {
	const found = known.find((value) => value === text);
	if (!found) throw new Error(`--${name} takes ${known.join(', ')}, not ${text}`);
	return found;
}

/** The values of a list in an option, each one once. */
const listOf = <T>(text: string, read: (one: string) => T): T[] => [
	...new Set(text.split(',').map(read)),
];

function hourOf(text: string): RouteHour {
	const named = ROUTE_HOURS.find((hour) => hour === text);
	if (named) return named;
	const value = text.trim() === '' ? Number.NaN : Number(text);
	if (!(value >= 0 && value < 24))
		throw new Error(
			`--hours takes ${ROUTE_HOURS.join(', ')} or hours from 0 up to 24, not ${text}`,
		);
	return value;
}

/**
 * Reads the options, and throws for a value that no run can fly. `allScenes` are the scenes of the
 * whole check. `trial` says that `NULL3D_COST_TRIAL` is set.
 */
export function routeOptions(
	values: RouteValues,
	allScenes: readonly string[],
	trial = false,
): RouteOptions {
	const text = (name: string, fallback: string) => String(values[name] ?? fallback);
	const size = /^(\d+)x(\d+)$/.exec(text('size', ROUTE_SIZE.join('x')));
	if (!size)
		throw new Error(`--size takes a width and a height such as 1512x860, not ${values.size}`);
	const rounds = positive('rounds', text('rounds', String(ROUTE_ROUNDS)));
	if (!Number.isInteger(rounds)) throw new Error(`--rounds takes a whole number, not ${rounds}`);
	return {
		allScenes: [...allScenes],
		scenes: listOf(text('scenes', allScenes.join()), (scene) => oneOf('scenes', scene, allScenes)),
		preset: oneOf('preset', text('preset', JUDGED_PRESET), ROUTE_PRESETS),
		hours: listOf(text('hours', ROUTE_HOURS.join()), hourOf),
		rounds,
		size: [positive('size', size[1] as string), positive('size', size[2] as string)],
		ratio: positive('ratio', text('ratio', String(ROUTE_RATIO))),
		part: positive('part', text('part', '5')),
		seconds: values.seconds === undefined ? null : positive('seconds', String(values.seconds)),
		effects: values.effects === true,
		front: values.front === true,
		software: values.software === true,
		trial,
	};
}
