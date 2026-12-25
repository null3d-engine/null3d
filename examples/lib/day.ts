// What the demos of a passing day share: the clock that lingers over dawn and dusk, and the main
// light that follows the day's sun and moon.
import { type DirectionalLight, math, type TimeOfDay } from '@null3d/engine';

/** How a demo's day passes. */
export interface DayPace {
	/** The seconds that a day takes. */
	seconds: number;
	/** The share of the day at time 0. */
	start: number;
	/** How much dawn and dusk slow the clock, from 0 for an even clock to below 1. */
	linger: number;
}

/** The hour at a sketch time: the day's share, slowed near 6 and 18 by a sine of twice the day. */
export function dayClock(time: number, { seconds, start, linger }: DayPace): number {
	const share = math.euclideanModulo(start + time / seconds, 1);
	return 24 * (share + (linger * Math.sin(4 * Math.PI * share)) / (4 * Math.PI));
}

/** Gives a directional light the direction, the color and the intensity of the day's sun or moon. */
export function followDay(light: DirectionalLight, day: TimeOfDay): void {
	light.setDirection(...day.light.direction);
	light.setColor(day.light.color);
	light.setIntensity(day.light.intensity);
}
