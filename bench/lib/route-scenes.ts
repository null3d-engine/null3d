// What the route check takes from the scenes themselves: the length of each route, and the hour of
// the scene's day that each named hour of the check stands for. The hours come from the scene's own
// sun, so a change of its path moves them. Importing a scene needs Bun's `null3d-source` condition,
// so the judgment in route.ts, which the results archive reads too, stays apart from this file.
import { timeOfDay } from '@null3d/engine';
import { routeTimeline, type Shot } from '../../examples/lib/cinematic';
import { HOURS, type Stage, type StageOptions, sunClock } from '../../examples/lib/stage';
import { STAGE as CREEK_STAGE, createCreekStage } from '../../examples/showcase/creek/look';
import { SHOTS as CREEK_SHOTS } from '../../examples/showcase/creek/route';
import {
	createIslandStage,
	SHOTS as ISLAND_SHOTS,
	MORNING,
	SUN_PATH,
} from '../../examples/showcase/island/sketch';
import type { RouteHour } from './route';

/** The parts of a scene's stage that set its sun's height. */
type SunPath = Pick<StageOptions, 'heading' | 'noonSide' | 'sunHourAt'>;

/** What the check needs to know of a showcase scene. */
export interface RouteEntry {
	/** The shots of its Auto camera, which `createCinematic` plays. */
	shots: readonly Shot[];
	/** The sun's path, as the scene gives it to its stage. */
	path: SunPath;
	/** The hour of its day that the scene opens at. */
	opens: number;
	/** Makes the scene's real stage. The tests compare its sun with the one worked out here. */
	stage: (...parts: never[]) => Stage;
}

/**
 * The scenes that the route check flies, each by its id in `?demo=`. A showcase scene joins the
 * check with one entry here: the tool, its options, the judgment and the tests all read this table.
 */
const SCENES: Record<string, RouteEntry> = {
	// The Creek opens with the mood Morning.
	creek: {
		shots: CREEK_SHOTS,
		path: CREEK_STAGE,
		opens: HOURS.Morning,
		stage: createCreekStage,
	},
	island: { shots: ISLAND_SHOTS, path: SUN_PATH, opens: MORNING, stage: createIslandStage },
};

/** The scenes of the whole check. */
export const ROUTE_SCENES: readonly string[] = Object.keys(SCENES);

/** A scene's entry, or an error for a scene that the check does not know. */
export function routeEntry(scene: string): RouteEntry {
	const entry = SCENES[scene];
	if (!entry) throw new Error(`the route check knows no scene ${scene}`);
	return entry;
}

/** The length of a scene's whole route, in seconds. */
export const routeLength = (scene: string): number => routeTimeline(routeEntry(scene).shots).total;

/**
 * The height of the low sun, in degrees over the horizon. Shadows are then about seven times as long
 * as their casters, and the sun still gives its whole light.
 */
export const LOW_SUN_DEGREES = 8;
/** The hour of the night flights, with the sun well under the horizon. */
const NIGHT_HOUR = 22;

/** The sun's height over the horizon at an hour of the scene's day, in degrees. */
export function sunHeight(scene: string, hour: number): number {
	const { heading, noonSide, sunHourAt } = routeEntry(scene).path;
	const options = { heading, ...(noonSide && { noonSide }), model: 'physical' as const };
	const { atmosphere } = timeOfDay(sunClock(sunHourAt ?? {})(hour), options);
	const [x, y, z] = atmosphere.sunPosition as readonly [number, number, number];
	return (Math.asin(y / Math.hypot(x, y, z)) * 180) / Math.PI;
}

/** The hour after noon at which the scene's sun sinks to `degrees`, to a hundredth of an hour. */
function eveningHour(scene: string, degrees: number): number {
	let [above, below] = [12, NIGHT_HOUR];
	for (let k = 0; k < 30; k++) {
		const middle = (above + below) / 2;
		if (sunHeight(scene, middle) > degrees) above = middle;
		else below = middle;
	}
	return Math.round(above * 100) / 100;
}

/** The hour of the scene's day that an hour of the check stands for. */
export function clockHour(scene: string, hour: RouteHour): number {
	if (hour === 'day') return routeEntry(scene).opens;
	if (hour === 'low') return eveningHour(scene, LOW_SUN_DEGREES);
	return hour === 'night' ? NIGHT_HOUR : hour;
}
