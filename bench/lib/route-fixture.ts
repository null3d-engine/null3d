// A whole flight for the tests of the route check and of the results archive, which holds the rate
// in every way until a test plants a fault in it.
import type { RouteFlight, RouteHour, RoutePart, RouteScene } from './route';

/** One part of a route of 10 seconds. */
export const routePart = (at: number, more: Partial<RoutePart> = {}): RoutePart => ({
	at,
	seconds: 5,
	gpuMs: 10,
	gpuP95Ms: 12,
	cpuMs: 4,
	longestMs: 18,
	triangles: 2_500_000,
	draws: 300,
	passes: { scene: 5, shadows: 3, sky: 1, post: 0.5 },
	threads: { render: 4 },
	...more,
});

const CLOCKS = { day: 10, low: 18.11, night: 22 };

/** The times of a second whose frames cost well under a refresh of 60 Hz. */
const ROUTE_TIMES = { gpuMs: 8, gpuMaxMs: 9, cpuMs: 4, cpuMaxMs: 6 };

/** A flight over a route of 10 seconds with 60 frames in each, on a display of 120 Hz. */
export function routeFlight(more: Partial<RouteFlight> = {}): RouteFlight {
	const hour: RouteHour = more.hour ?? 'day';
	const scene: RouteScene = more.scene ?? 'island';
	const perSecond = more.perSecond ?? Array.from({ length: 11 }, () => 60);
	const clock = more.clock ?? (typeof hour === 'number' ? hour : CLOCKS[hour]);
	return {
		scene,
		hour,
		round: 1,
		attempt: 1,
		gpu: { tier: 'webgpu', name: 'apple metal-3' },
		clock,
		preset: 'high',
		renderScale: 1,
		lowestTier: false,
		canvas: [1512, 860],
		pixelRatio: 2,
		displayHz: 120,
		callbackHz: 120,
		routeSeconds: 10,
		perSecond,
		seconds: perSecond.map((frames, at) => ({ ...ROUTE_TIMES, at, frames, longest: null })),
		lostRecords: 0,
		longest: { ms: 18, at: 5 },
		track: {
			readings: 80,
			startedAt: 0.1,
			flown: 11.8,
			behind: 0,
			drift: 0.1,
			places: perSecond.map((_, at) => at),
			hours: [clock, clock],
			notAuto: 0,
			governor: false,
			governorSteps: 0,
		},
		parts: [routePart(0), routePart(5)],
		errors: [],
		load: [2, 3],
		otherWork: { start: [], end: [], during: [] },
		sharing: [],
		...more,
	};
}
