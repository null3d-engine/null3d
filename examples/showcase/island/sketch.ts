// Island: a showcase scene of a Mediterranean town on a hilly island, alone in the open sea. Villages
// crown three hills, olive terraces and forest cover their slopes, a crescent of beach curves along the
// south-east, a golf course lies on the eastern headland, and the town stands around its church and
// square above the harbour. A town plan lays out its roads, houses and trees. The land comes from the
// terrain add-on, the sea from the water add-on, and the trees from models built in Blender and moved
// by the wind add-on.
//
// The camera runs a cinematic route made for this scene (see SHOTS). `c` toggles between the route
// (Auto) and the engine's orbit controls, which the user drives (Manual); `h` opens and closes the
// controls. Manual turns around the whole island, and zooms and pans down to any place on it. The
// controls pick a time of day (a summer morning at its start) and turn the effects on and off, among them a
// "DSLR" lens with depth of field. For held frames, the sketch's address takes the mood:
// `?mood=Midday&dslr`. `?grown` grows the trees before the first frame, as a held frame does, so a
// test that compares live frames sees the whole scene from its first frame on. A live page loads
// the trees, the town's models and the people in a later residency group, with progressive first
// maps: the first frame does not wait for them, and their textures upload behind the first view's.
import {
	type CloudLayers,
	type DirectionalLight,
	defineSketch,
	type Environment,
	type SketchContext,
	type StarMap,
} from '@null3d/engine';
import type { Wind } from '@null3d/wind';
import type { BounceGrid } from '../../lib/bounce-grid';
import {
	type CameraBounds,
	createCinematic,
	routePosition,
	routeShots,
	routeStart,
	routeTimeline,
	type Shot,
} from '../../lib/cinematic';
import { CAMERA_LAYERS, SUN_LAYERS } from '../../lib/layers';
import { createShowcaseEffects } from '../../lib/showcase-effects';
import { highShowcaseSettings, keepHighShowcaseSettings } from '../../lib/showcase-high';
import { createMoods, HOURS, isMood, type Stage, type StageMap } from '../../lib/stage';
import { loadStars } from '../../lib/stars';
import { tierWishes } from '../../lib/tier-wishes';
import { BIRD_COUNT, createBirds, ROOST_LAMPS } from './birds';
import { createBounce } from './bounce';
import { createIslandCloth } from './cloth';
import { wrongFiles } from './files';
import { HARBOUR_BOAT_FOAM, HARBOUR_BOAT_RADIUS, harbourBoatMoorings } from './harbour-state';
import { valueAt } from './hours';
import { GOLF, SEA_LEVEL } from './island';
import { createLand } from './land';
import { LIFE_MODEL, loadLifeModels, plantFiles } from './models';
import { inTurns } from './pace';
import {
	ISLAND_OWN,
	islandOwnValues,
	islandSteps,
	islandTierCuts,
	islandTierValues,
	partsOf,
} from './parts';
import { groundHeight, ROADS } from './plan';
import { createPoolWater } from './poolwater';
import { type RoadPoint, SPINE } from './routes';
import { createSea } from './sea';
import { SHADOW_DISTANCE, SHADOW_REACH } from './shadow';
import { createIslandShimmer } from './shimmer';
import { createIslandSound } from './sound';
import { createTown, mooringSpots, TOWN_FILES, type TownNight } from './town';
import { createPlaceholderModels, createTraffic, type TrafficOptions } from './traffic';
import { CASTER_LAYER, createIslandWind, createTrees } from './trees';
import { contextOf, partsWithout } from './without';

export { SHADOW_REACH };

/** The camera's vertical field of view in degrees, and the DSLR lens's focal length in millimetres. */
const FOV = 45;
const DSLR_FOCAL_LENGTH = 50;
/**
 * The sun's path leans to the south at noon, as it does for a scene north of the equator, with one
 * heading all day: it rises in the east over the bay, crosses the south and sets in the west over
 * the sea. The morning sun lights the town's fronts, and the evening sun rakes across the square.
 */
const HEADING = 0;
const SUN_SIDE = 'south' as const;

/**
 * Midday's sun stands as it does in the late morning, so walls, trees and chairs cast shadows with
 * length. Dawn's sun stands over the bay and Golden's over the sea in the west, each clear of the
 * roofs around the square while still lower than midday, so they warm the walls and reach the
 * beach. Dusk's has just set in the west, so the sky still glows over the place where it went down.
 * The night's moon is still low over the open bay, so its path lies on the water in front of the
 * harbor.
 */
const SUN_HOUR = { Dawn: 8.2, Midday: 10, Golden: 16.2, Dusk: 18.1, Night: 20 } as const;

/** The sun's path: its one heading, its south side and its mood hours, shared with the sun-path test. */
export const SUN_PATH = {
	heading: HEADING,
	noonSide: SUN_SIDE,
	sunHourAt: SUN_HOUR,
} as const;

/** The hour that the scene starts at. */
export const MORNING = 10;

/**
 * Where the Manual camera may go: far enough back to see the whole island, and down to any place on
 * it, above the ground and the sea.
 */
export const BOUNDS: Omit<CameraBounds, 'ground'> = {
	center: [0, 0],
	focus: 700,
	focusHeight: [0.5, 280],
	distance: 1700,
};

/** The coast road's leg of the route: its shots' spacing and look-ahead, in meters. */
const DRIVE = {
	every: 25,
	ahead: 45,
	/**
	 * The camera's height over the road, which is over the roof of a bus and under the trees' branches,
	 * and its height where the leg joins the road.
	 */
	height: 4.12,
	high: 45,
	/** How far along the road the camera glides down to its height, in meters. */
	descent: 110,
	/**
	 * The speed along the road, and the slower speed of the leg's last stretch through the corner
	 * into the main street, in meters a second, with the distance over which the speed eases down.
	 */
	speed: 22,
	slow: 9,
	slowFor: 260,
	ease: 200,
	/** Where the leg joins the coast road under the highest hill, x and z. */
	join: [20, -528],
	/** How far down the main street the leg runs, as the street's z. */
	streetEnd: 155,
	/** The church's dome, which the view turns to over the leg's last stretch, in meters. */
	dome: [-92, 27, 186],
	turnFor: 60,
	/**
	 * How near the golf course's middle the road comes where the view turns to the course, in meters,
	 * and over how far along the road the view turns to it and back.
	 */
	golfReach: 185,
	golfEase: 110,
	/** The widest angle off the road ahead at which the view still holds the course, in radians. */
	golfSide: 1.75,
} as const;

/**
 * How far above the ground a turned view's point stays, and the farthest it moves out, in meters.
 * The route's curve between shots dips below its points, and a far point would race between them.
 */
const LOOK_ABOVE_GROUND = 6;
const LOOK_OUT_MOST = 90;

/** The signed turn from one bearing to another, the short way round, in radians. */
function bearingGap(from: number, to: number): number {
	return ((((to - from) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
}

/**
 * The point that the view looks at from `eye`: the road's point, turned toward `toward` by a share
 * of the angle between them. The view turns through the angle, so it sweeps at an even rate however
 * far to the side the second point lies. The point moves out toward the second point's distance as
 * the view turns, and stays a little above the ground there, so a turn over a hillside never looks
 * into it.
 */
function lookToward(
	eye: readonly number[],
	road: readonly number[],
	toward: readonly number[],
	share: number,
): [number, number, number] {
	const [x, , z] = eye as [number, number, number];
	const reach = Math.hypot((road[0] as number) - x, (road[2] as number) - z);
	const from = Math.atan2((road[0] as number) - x, (road[2] as number) - z);
	const bearing =
		from +
		bearingGap(from, Math.atan2((toward[0] as number) - x, (toward[2] as number) - z)) * share;
	const far = Math.min(
		LOOK_OUT_MOST,
		Math.hypot((toward[0] as number) - x, (toward[2] as number) - z),
	);
	const out = reach + (far - reach) * share;
	const [px, pz] = [x + Math.sin(bearing) * out, z + Math.cos(bearing) * out];
	const level = (road[1] as number) + ((toward[1] as number) - (road[1] as number)) * share;
	return [px, Math.max(level, groundHeight(px, pz) + LOOK_ABOVE_GROUND), pz];
}

/** The index of the road point nearest to x and z. */
function nearestPoint(points: readonly RoadPoint[], x: number, z: number): number {
	let best = 0;
	let distance = Number.POSITIVE_INFINITY;
	for (let k = 0; k < points.length; k++) {
		const point = points[k] as RoadPoint;
		const d = Math.hypot(point.x - x, point.z - z);
		if (d < distance) [best, distance] = [k, d];
	}
	return best;
}

/**
 * The shots that follow the coast road, from under the highest hill east around the island to the
 * main street, then down the street toward the church. The path is the town plan's own roads: the
 * coast road, which closes on itself, from the point nearest the join round to where the main
 * street meets it, then the main street. A shot stands every few meters along it, near enough that
 * the route keeps to the road through its tightest bends, each looking along the road ahead.
 */
function driveShots(): Shot[] {
	const ring = ROADS.find((road) => road.end === 'loop')?.points ?? [];
	const street = [...(ROADS.find((road) => road.half === SPINE)?.points ?? [])].sort(
		(a, b) => a.z - b.z,
	);
	const top = street[0];
	if (ring.length === 0 || !top) return [];
	const from = nearestPoint(ring, DRIVE.join[0], DRIVE.join[1]);
	const to = nearestPoint(ring, top.x, top.z);
	const path: RoadPoint[] = [];
	for (let k = from; k !== to; k = (k + 1) % ring.length) path.push(ring[k] as RoadPoint);
	path.push(...street.filter((point) => point.z > top.z + 4 && point.z < DRIVE.streetEnd));
	const along = [0];
	for (let k = 1; k < path.length; k++) {
		const [a, b] = [path[k - 1] as RoadPoint, path[k] as RoadPoint];
		along.push((along[k - 1] as number) + Math.hypot(b.x - a.x, b.z - a.z));
	}
	const total = along[along.length - 1] as number;
	/** The road's point at a distance along the path, and the camera's lift over its height there. */
	const at = (distance: number): [number, number, number] => {
		const d = Math.min(total, Math.max(0, distance));
		let k = 1;
		while (k < path.length - 1 && (along[k] as number) < d) k++;
		const [a, b] = [path[k - 1] as RoadPoint, path[k] as RoadPoint];
		const span = (along[k] as number) - (along[k - 1] as number);
		const t = span > 0 ? (d - (along[k - 1] as number)) / span : 0;
		const glide = Math.max(0, 1 - d / DRIVE.descent);
		const lift = DRIVE.height + (DRIVE.high - DRIVE.height) * glide * glide;
		return [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t + lift, a.z + (b.z - a.z) * t];
	};
	// The stretch of the road beside the golf course, as distances along the path.
	const golf = [GOLF.x, GOLF.height, GOLF.z];
	let golfFrom = Number.POSITIVE_INFINITY;
	let golfTo = Number.NEGATIVE_INFINITY;
	for (let d = 0; d < total; d += 1) {
		const [x, , z] = at(d);
		const [rx, , rz] = at(d + DRIVE.ahead);
		// The course counts while it lies near and beside or ahead of the camera, never behind it.
		const off = Math.abs(
			bearingGap(Math.atan2(rx - x, rz - z), Math.atan2(GOLF.x - x, GOLF.z - z)),
		);
		if (Math.hypot(x - GOLF.x, z - GOLF.z) >= DRIVE.golfReach || off > DRIVE.golfSide) continue;
		golfFrom = Math.min(golfFrom, d);
		golfTo = d;
	}
	/** How far the view has turned to the golf course at a distance along the path, from 0 to 1. */
	const golfTurn = (d: number): number => {
		const into = (d - golfFrom + DRIVE.golfEase) / DRIVE.golfEase;
		const out = (golfTo + DRIVE.golfEase - d) / DRIVE.golfEase;
		const t = Math.max(0, Math.min(1, into, out));
		return t * t * (3 - 2 * t);
	};
	const shots: Shot[] = [];
	for (let d = 0; d < total; d += DRIVE.every) {
		const fast = Math.min(1, Math.max(0, (total - d - DRIVE.slowFor) / DRIVE.ease));
		const speed = DRIVE.slow + (DRIVE.speed - DRIVE.slow) * fast;
		// The view turns from the road ahead to the golf course while the road runs beside it, then
		// to the church's dome over the leg's last stretch.
		const ahead = lookToward(at(d), at(d + DRIVE.ahead), golf, golfTurn(d));
		const turn = Math.min(1, Math.max(0, 1 - (total - d) / DRIVE.turnFor));
		const toDome = turn * turn * (3 - 2 * turn);
		shots.push({
			position: at(d),
			target: [0, 1, 2].map(
				(k) => (ahead[k] as number) + ((DRIVE.dome[k] as number) - (ahead[k] as number)) * toDome,
			) as [number, number, number],
			seconds: Math.min(DRIVE.every, total - d) / speed,
		});
	}
	return shots;
}

/**
 * The cinematic route. It opens high off the south-east, showing the whole island. Then it drops to
 * the bay and flies in low toward the beach, turns along the town's waterfront to the harbour and the
 * square, climbs over the south face to the highest hill's tower, and circles it with the keep's crown
 * in view. It then drops to the coast road under the north cliffs and follows it at road level, past
 * the golf course and around the island's east end, back to the town. It comes down the main street,
 * stops facing the church's blue dome, and pulls slowly back and up to the opening view.
 * The first shot holds still, so a held frame lands on the opening view.
 */
export const SHOTS: readonly Shot[] = [
	// The opening view holds only briefly, so the camera starts moving soon after the page loads.
	{ position: [600, 280, 540], target: [40, 80, -40], seconds: 0.8, move: 'hold' },
	// Drop from the high south-east toward the bay.
	{ position: [600, 280, 540], target: [40, 80, -40], seconds: 8 },
	{ position: [440, 195, 565], target: [170, 45, 175], seconds: 8 },
	// Down to the beach and low along the shore.
	{ position: [290, 105, 555], target: [280, 20, 240], seconds: 8.5 },
	{ position: [120, 44, 505], target: [-60, 30, 230], seconds: 8.5 },
	{ position: [-55, 34, 445], target: [-92, 30, 210], seconds: 6 },
	// The harbour front, then the town square, climbing.
	{ position: [-150, 58, 350], target: [-92, 34, 195], seconds: 5.5 },
	{ position: [-152, 135, 255], target: [-98, 40, 190], seconds: 7.5 },
	{ position: [-115, 205, 115], target: [-105, 110, -90], seconds: 10 },
	// High over the south face, then down to the tower in steps: each step slows the camera more, so
	// the turn into the close pass has no jolt.
	{ position: [-60, 258, -125], target: [-118, 196, -375], seconds: 9.5 },
	{ position: [-88, 220, -268], target: [-118, 202, -375], seconds: 6 },
	{ position: [-100, 205, -320], target: [-118, 202, -375], seconds: 7 },
	// Close in on the highest hill's tower and go most of the way around it. The aim is the keep's
	// crown, so the tower's top and base both stay inside the view.
	{ position: [-158, 202, -335], target: [-118, 202, -375], seconds: 7 },
	{ position: [-180, 201, -390], target: [-118, 202, -375], seconds: 6 },
	{ position: [-150, 201, -432], target: [-118, 202, -375], seconds: 7.3 },
	{ position: [-88, 201, -425], target: [-118, 202, -375], seconds: 7 },
	{ position: [-62, 202, -373], target: [-118, 202, -375], seconds: 11.4 },
	// Drop off the hill's north side to the coast road under the cliffs, high over the road, and
	// follow it: down to road level along the gap that it cuts through the forest, east along the
	// cliffs, past the golf course, around the island's east end, west above the bay and down the
	// main street ([`driveShots`](#driveShots)).
	{ position: [-95, 170, -470], target: [10, 100, -590], seconds: 6 },
	...driveShots(),
	// Down the main street, then stop facing the church's blue dome.
	{ position: [-58, 17, 165], target: DRIVE.dome, seconds: 6 },
	// Pull slowly back and up from the dome, then rise out to the opening view.
	{ position: [-58, 60, 125], target: [-92, 25, 186], seconds: 10 },
	{ position: [150, 150, 250], target: [-40, 40, 100], seconds: 18 },
];

/**
 * The light that the sky above and the dry ground below throw back into the scene, by day and by
 * night: the day's warm light lifts the shadows' undersides, and the night's keeps a faint, cool
 * glow so nothing reads as black.
 */
const AMBIENT_DAY = { sky: '#8fa3bf', ground: '#c2965c', intensity: 0.2 } as const;
/** The sky's own light in the shade just after sunrise, before the sun warms the air. */
const AMBIENT_DAWN = { sky: '#6a92dc', ground: '#9a8f8c', intensity: 0.34 } as const;
const AMBIENT_NIGHT = { sky: '#2a3550', ground: '#14161c', intensity: 0.14 } as const;

/**
 * The island's lit fog: the dry haze over the sea and the town, with the low sun's shafts through
 * it and the lamps' cones at night. The haze is very thin across the island's kilometres, so the
 * lit part is strong and reaches far. The same strength would lay a gray veil over the whole sky at
 * dawn, and over the harbor by night, so both take less of it.
 */
const SHAFTS = { day: 2, dawn: 1, night: 0.5, anisotropy: 0.6, distance: 2200 } as const;
/** The share of the lamps' power above which the twilight is over and the air turns to its night. */
const LAMPS_AFTER_DUSK = 0.4;

/**
 * A fair summer sky: heaps of cumulus over the sea, with blue between them.
 */
const SUMMER_CLOUDS: CloudLayers = {
	layers: [{ kind: 'cumulus', base: 1000, thickness: 500, coverage: 0.45, towers: 0.5, top: 2600 }],
	wind: 6,
	windDirection: 60,
	definition: 0.65,
	seed: 7,
};

/**
 * The clouds whose shade drifts over the land. They ride the same wind as the sky's clouds, and are
 * smaller, so that sun and shade share one view of the town. They start upwind, so the first view
 * has some shade and the town itself has sun.
 */
const SHADE_CLOUDS: CloudLayers = {
	...SUMMER_CLOUDS,
	layers: [
		{
			kind: 'cumulus',
			base: 1000,
			thickness: 500,
			coverage: 0.45,
			size: 700,
			density: 2,
			towers: 0,
		},
	],
	windOffset: -1600,
	seed: 9,
};

/** How dark the clouds' shade is, and how far from the camera its patches keep their shapes. */
const CLOUD_SHADE = { intensity: 0.9, distance: 2200 } as const;

/** The effects that the island's HUD offers, which its controls answer. */
export const SUPPORTED = {
	atmosphere: ['sky', 'fog', 'shafts'],
	lighting: ['shadows', 'contact', 'ao', 'environment'],
	post: ['bloom', 'dof', 'exposure', 'vignette'],
} as const;

/** How much of an hour is dawn: 1 at the mood's own hour, and 0 from an hour before and after it. */
const dawnShare = (hours: number): number => Math.max(0, 1 - Math.abs(hours - HOURS.Dawn));
/** How much of an hour is dusk: 1 at the mood's own hour, and 0 from an hour before and after it. */
const duskShare = (hours: number): number => Math.max(0, 1 - Math.abs(hours - HOURS.Dusk));
/**
 * The share of the scene's even light that stays at dusk. The lens is wide open then, and the bright
 * sky lights the town from its own side, which gives the crowns and the roofs their form.
 */
const AMBIENT_AT_DUSK = 0.25;
/** The share of their light that the town's lamps keep at dawn, so the first of the day still finds them lit. */
const LAMPS_AT_DAWN = 0.8;

/**
 * The light between the day's and the night's, by the share of a town's lamps that are lit, and how
 * much of the hour is dawn.
 */
function ambientAt(
	night: number,
	dawn: number,
): {
	sky: [number, number, number];
	ground: [number, number, number];
	intensity: number;
} {
	const mix = (day: string, dark: string, early: string): [number, number, number] => {
		const [a, b, c] = [hexOf(day), hexOf(dark), hexOf(early)];
		const at = (k: 0 | 1 | 2): number => {
			const usual = a[k] + (b[k] - a[k]) * night;
			return usual + (c[k] - usual) * dawn;
		};
		return [at(0), at(1), at(2)];
	};
	const usual = AMBIENT_DAY.intensity + (AMBIENT_NIGHT.intensity - AMBIENT_DAY.intensity) * night;
	return {
		sky: mix(AMBIENT_DAY.sky, AMBIENT_NIGHT.sky, AMBIENT_DAWN.sky),
		ground: mix(AMBIENT_DAY.ground, AMBIENT_NIGHT.ground, AMBIENT_DAWN.ground),
		intensity: usual + (AMBIENT_DAWN.intensity - usual) * dawn,
	};
}

/** A hex color as three numbers from 0 to 1, in its own sRGB values. */
function hexOf(hex: string): [number, number, number] {
	const value = Number.parseInt(hex.slice(1), 16);
	return [((value >> 16) & 0xff) / 255, ((value >> 8) & 0xff) / 255, (value & 0xff) / 255];
}

/** How dark the lens turns the picture's corners by day and by night, whose corners are dark already. */
const VIGNETTE = { day: 0.3, night: 0.1, size: 1.1 } as const;
/**
 * The island's brightness through the day, in stops from middle gray, averaged over views of the
 * hill, the square, the harbor and the lane. The hours run from one night to the next.
 */
const BRIGHTNESS = [
	[4.5, -2.15],
	[6.2, 0.07],
	[9, 0.6],
	[15, 0.6],
	[HOURS.Golden, 0.07],
	[HOURS.Dusk, -0.9],
	[19.5, -2.15],
] as const;
/**
 * The most that the eye opens in a dark view, by day and by night, and closes in a bright one, in
 * stops. It opens less by day, so the hazy view from the hill keeps its depth.
 */
const EYE = { day: 1 / 6, night: 1 / 3, close: 1 / 3 } as const;
/**
 * How high the sun stands for the lens, from 0 to 1 by hour: in full daylight the picture runs from
 * deep shade to near white, and toward the low sun it closes up again.
 */
const FULL_SUN = [
	[7, 0],
	[9, 1],
	[15, 1],
	[HOURS.Golden, 0],
] as const;
/** The stops that full daylight adds, so sunlit lime wash and the clouds' edges come near white. */
const SUN_LIFT = 0.5;
/**
 * How much of its distance from middle gray a dark and a bright place keeps, under a low sun or by
 * night, and in full daylight. At noon nearly the whole view is brighter than middle gray, and
 * drawing it in would turn white walls gray.
 */
const KEPT = {
	low: { shadows: 0.7, highlights: 0.85 },
	high: { shadows: 0.85, highlights: 1 },
} as const;
/** The least change of the lens that is worth a write. */
const LENS_STEP = 0.004;

/**
 * How much farther the eye opens through the twilights, in stops, by hour. The moon stands low then
 * and gives little, and the sun is still down. The morning opens more, so the land comes up evenly
 * with the sky toward the sunrise.
 */
const TWILIGHT = [
	[4.2, 0],
	[4.6, 0.4],
	[5, 1.1],
	[5.3, 1.55],
	[5.6, 1.55],
	[5.8, 1.2],
	[6, 0.6],
	[6.2, 0],
	[19, 0],
	[19.4, 0.5],
	[20, 0.45],
	[22, 0],
] as const;

/** The glow around the sun's glints on the sea, the white walls in full sun and the lamps at night. */
const BLOOM = { blend: 'mix', intensity: 0.06 } as const;

const params = new URL(import.meta.url).searchParams;
/** The words of `?without=`, or null when the address names none. */
const omittedWords = params.get('without');
/** What the scene asks for: `?without=` leaves out effects, so a cost run can measure each alone. */
const PARTS = partsOf(new Set((omittedWords ?? '').split(',').filter(Boolean)));

/** The parts that a cost run leaves out, by `?without=`. A visitor's page names none. */
const OMITTED = partsWithout(omittedWords);

/**
 * The load options of the live page's models: a later residency group, whose textures upload after
 * the first view's, and a progressive first map, so each model joins with reduced maps and gains its
 * full detail over the frames that follow. A held frame, a replay and `?grown` load the models in
 * the first view instead, so their first frame shows the finished scene.
 */
const LATER = { group: 'detail', progressive: true } as const;

/** The shots that the Auto camera plays: this scene's own, or the ones that the address gives. */
const ROUTE = routeShots(params, SHOTS);

/** The places that the camera's route visits, where the island's people walk as models. */
const WATCH = ROUTE.map((shot) => shot.position);

/** What the Island stage takes from its caller, beyond the scene and the engine. */
export interface IslandStageHooks {
	/** The star map for the night sky; the sky's own loader by default. */
	starMap?: () => Promise<StarMap>;
}

/**
 * Builds the Island's stage and all its mood options. The sketch calls this with its scene, and the
 * sun and moon path test calls it with stubs, so both use the same path, mood hours and look.
 */
export function createIslandStage(
	ctx: SketchContext,
	sun: DirectionalLight,
	sky: Environment | Promise<Environment>,
	room: StageMap = () => ctx.assets.builtinEnvironment('room'),
	hooks: IslandStageHooks = {},
): Stage {
	let stage: Stage;
	stage = createMoods(ctx, sun, sky, room, {
		...SUN_PATH,
		// The sky of a late summer night over the Mediterranean, with the Milky Way in the south.
		starScale: 3,
		starMap: hooks.starMap ?? (() => loadStars(ctx.assets)),
		starLatitude: 40,
		sunRightAscension: 160,
		fogDensity: 0.00005,
		// The haze lies low over the sea and thins above the hills, so the far water fades into the
		// sky that it meets and the crowns stay clear.
		fogHeight: { height: 0, falloff: 0.0005 },
		// The studio's own haze would hide the island from an opening view hundreds of meters out.
		studioFog: 0.00006,
		backgroundFog: Number(params.get('background-fog') ?? 0.1),
		exposureScale: 4.4,
		environmentScale: 0.75,
		sunScale: 1.2,
		aerialPerspective: 1.5,
		ozone: 1.6,
		cloudCoverage: 0.3,
		clouds: SUMMER_CLOUDS,
		// The eye sees little color by moonlight, and the lamps keep their own.
		nightEye: 0.8,
		exposureAt: {
			Dawn: 1.2,
			Golden: 2,
			Dusk: 4.2,
			Night: 0.8,
		},
		// A clear moon lights the sea's own blue over the dim sky, and the sea then glows. This moon is
		// weak and almost white, so the sea stays darker than the sky at the horizon and the lamps
		// lead. The sky's light makes up for a part of it in the town.
		sunAt: { Night: 0.5 },
		// The low sun keeps the walls warm, and a little more blue in it leaves blue in the shade and on
		// the sea. At dawn it also leans to pink, which warms the band at the horizon.
		sunTintAt: { Dawn: [1.04, 0.96, 1.14], Golden: [0.85, 1, 1.35], Night: [1.55, 1.35, 1] },
		environmentAt: { Dawn: 1.5, Dusk: 5.5, Night: 1.8 },
		// A morning haze pales the hills with distance and leaves the near walls clear. It is gray at
		// dusk, and would cover the last light over the sea.
		// At noon it would gray the blue sky and the clouds that stand in it.
		haze: { Dawn: 0.7, Midday: 0.35, Golden: 0.35, Dusk: 0.03 },
		skyFog: PARTS.skyFog,
		volumetric: {
			// The stage reads this with each write of the look, so it follows the eased hour.
			get intensity() {
				const dark = Math.max(0, stage.lamps - LAMPS_AFTER_DUSK) / (1 - LAMPS_AFTER_DUSK);
				const lit = SHAFTS.day + (SHAFTS.dawn - SHAFTS.day) * dawnShare(stage.hours);
				return lit + (SHAFTS.night - lit) * dark;
			},
			anisotropy: SHAFTS.anisotropy,
			distance: SHAFTS.distance,
		},
		backdrop: [0.02, 0.025, 0.04],
	});
	return stage;
}

export default defineSketch(
	async (ctx) => {
		const { scene, assets, post, page, time } = ctx;
		const preset = ctx.quality.preset;
		/** True while the lowest quality tier draws the island's plainer form. */
		let tier = ctx.quality.governor.lowest;
		/** The island's cuts in the lowest quality tier, or its fuller look above it. */
		const cuts = islandTierCuts(tier);
		/**
		 * The current preset's far sun shadow steps, which the tier sets to none and gives back. The
		 * preset owns the setting, so every preset change writes its own value and the sketch reads it.
		 */
		const steps = islandSteps(ctx.quality.settings.landShadowSteps);
		// A phone's range stands still. The stretchable range follows the town as the camera draws back,
		// which on a phone would grow the shadow maps again over the far hills.
		const stretchable = preset !== 'low';
		page.post('loading', 'Raising the island');
		// The species and the lawns take seconds to grow. A live page draws the island without them,
		// on either GPU path, and lets them appear as they land; a held picture, a replay, or a page
		// that asks with `?grown` waits, so its first frame shows the finished scene. A page that
		// starts in the lowest tier does the same on either GPU path: its late models and pipelines
		// stand before the first frame rather than paced across a growth that can outlast the
		// settle wait.
		const forceGrown = ctx.engine.held || params.has('grown');
		const grownFirst = forceGrown || tier;
		// The tier draws no moving people or vehicles: their models, skills and shaders cost the
		// weakest GPUs more than the life they add. Held pictures keep them.
		const skipTraffic = tier && !forceGrown;
		// Older sample files draw an older town. A picture or a page that waits for the finished scene
		// must never show one, and a live visitor still gets the scene, with the error in the log.
		const wrong = wrongFiles();
		if (wrong && forceGrown) throw wrong;
		if (wrong) console.error(wrong);
		// A first frame that waits for every model starts every download now, beside the build, and
		// each load below takes its bytes from memory. A file that fails is reported by its load. The
		// tier makes no people or vehicles, so their model is not fetched.
		if (grownFirst)
			void assets
				.preload([...TOWN_FILES, ...plantFiles(), ...(skipTraffic ? [] : [LIFE_MODEL])])
				.catch(() => {});
		// The sky's light map builds on the GPU, and on a software GPU that takes minutes. Nothing that
		// the visitor's controls need depends on it, so it builds beside the scene's own build and the
		// stage takes it when it arrives. The room lights the studio alone, so the stage makes its map
		// the first time the studio is picked.
		const sky = assets.skyEnvironment();
		const sun = scene.createDirectionalLight({
			castShadows: true,
			layers: SUN_LAYERS | CASTER_LAYER,
			// The offsets keep the ground from shadowing itself in the far cascades, whose wide texels would
			// band it in rings around the camera. One texel of each cascade caps them, so near things stay tight.
			shadow: {
				distance: SHADOW_DISTANCE[preset],
				normalBias: 1,
				bias: 1,
				contactDistance: 0.25,
				// The sun's true size in the sky: a shadow is sharp at a wall's foot and soft far from its edge.
				// The lowest quality tier keeps hard edges.
				angularSize: cuts.angularSize,
				// The range covers the whole town, so the near shadows of chairs and railings need a fourth, shorter
				// cascade. Ultra also takes finer texels. High keeps its own 2,048, which draws its frames sooner:
				// only leaf shadows close to the camera get softer, and the thinnest lines fade.
				...((preset === 'high' || preset === 'ultra') && { cascades: 4 }),
				...(preset === 'ultra' && { mapSize: 4096 }),
			},
		});
		// Warm light thrown back from the dry ground lifts the shadows' undersides, so they do not read sky blue
		// by day. It follows the hour: by night it fades to a faint, cool moonlit glow, so the beaches and
		// houses settle into the dark instead of glowing.
		const ambient = scene.createHemisphereLight({
			skyColor: AMBIENT_DAY.sky,
			groundColor: AMBIENT_DAY.ground,
			// The first frame may draw before the sky's light is ready, with neither sun nor moon up.
			intensity: AMBIENT_NIGHT.intensity,
		});
		// Ambient occlusion and a light bloom start on, so the shade and the bright glints both read.
		// The shaded lanes and the sunlit walls keep their own detail in one picture, by day and by
		// lamplight. The HUD's Post buttons turn each effect on or off.
		post.set({
			ao: PARTS.ao,
			bloom: BLOOM,
		});
		const camera = scene.createPerspectiveCamera({
			fov: FOV,
			near: 0.3,
			far: 42000,
			layers: CAMERA_LAYERS,
		});
		scene.setActiveCamera(camera);
		const opening = ROUTE[0]?.target ?? [0, 25, 0];
		const target: [number, number, number] = [opening[0], opening[1], opening[2]];

		// The analytic sky that Low would draw matches the physical sky only in its mean light over the whole
		// sphere, so away from the sun it reads far darker and deeper in hue. The island's sky fills half of many
		// views, so it keeps the physical sky on every preset.
		// The island draws no screen-space bounce light on any preset: its open daylight gains little from
		// it, and the frame keeps the time.
		// Above Low, a quality governor that runs would trade resolution for frames while the route moves,
		// and the flythrough would soften. Those presets keep the full render scale instead. So the scene's
		// own content and settings have to hold the frame rate that High needs (D-554). Low keeps its own
		// range, as its devices need the smaller picture to play at all.
		ctx.quality.set({
			// The Island draws its physical sky, its far shadow cadence and full anisotropic filtering on
			// every preset. The tier replaces the sky, the cadence and the anisotropy while it draws, and
			// gives these back when it ends.
			physicalSky: ISLAND_OWN.physicalSky,
			bounceRays: 0,
			// High fills its frame with its own cheaper values: the sky marches fewer cloud steps and
			// ambient occlusion, with the effects that share its grid, draws on a smaller share of the
			// render size than Ultra's fuller values.
			...(highShowcaseSettings(preset) ?? {}),
			...(preset !== 'low' && { minRenderScale: 1, maxRenderScale: 1 }),
			// The governor may lower the render scale and the effects on a phone at Low, and leaves the
			// level threshold alone. At the threshold's limit the church draws without its rose window from
			// across the square, and the keep without half its windows, its corner stones and its
			// battlements.
			governorLevels: false,
			// The walls, the roads and the crowns are seen across the ground at a glancing angle, where a
			// texture without anisotropy blurs into its own average.
			maxAnisotropy: ISLAND_OWN.maxAnisotropy,
			// The sun's disk blurs a shadow's edge over more than a texel or two of its map, so a caster may
			// change by that much unseen. The town's shutters and tiles then cast from their plain levels.
			// A start in the lowest tier keeps the engine's tier cut, which the exit gives this value back over.
			...(!tier && { lodShadowThreshold: ISLAND_OWN.lodShadowThreshold }),
			// The far shadow maps draw in every other frame, which saves many triangles. A far moving shadow
			// then lags behind its caster by up to a frame, and more shows on a slow device. The nearest map
			// draws in each frame.
			followMovingCasters: false,
			farCascadeInterval: ISLAND_OWN.farCascadeInterval,
		});
		// The engine's first check can still settle on another preset after this start, with the scale as
		// the sketch left it. Low then takes a range whose floor is the lowest quality tier's, since a
		// floor that the sketch sets wins over the tier's. Every other preset takes the whole scale. The
		// tier keeps its own scale while it applies, and its end calls the handler again.
		const keepHigh = keepHighShowcaseSettings(ctx.quality);
		ctx.quality.onChange((quality) => {
			// A preset change can happen while the lowest tier applies, so the keeper runs before the
			// tier's early return. The engine keeps a sketch's values across that tier.
			keepHigh();
			if (quality.governor.lowest) return;
			const { minRenderScale } = quality.settings;
			if (quality.preset !== 'low') {
				if (minRenderScale !== 1) quality.set({ minRenderScale: 1, maxRenderScale: 1 });
			} else if (minRenderScale === 1) quality.set({ minRenderScale: 1 / 3 });
		});

		// The mood: a summer morning at its start, with a little cloud and a thin haze for depth. `Auto`
		// moves the sun and the moon across the sky; the other moods hold an hour. The controls and the
		// camera's route come before the town: they need no part of it, and they post the HUD, so a
		// visitor gets the controls while the island is still rising.
		const stage = createIslandStage(ctx, sun, sky);
		// The lowest tier starts with clear air, no lit shafts and no aerial perspective, so it asks
		// for no fog volume's shaders and pays for no fog in each pixel.
		if (tier) {
			stage.show('fog', false);
			stage.setShafts(false);
			stage.setAerialPerspective(cuts.aerialPerspective);
		}
		// The lens follows the hour. The vignette eases from its strength by day to its strength by
		// night. The eye settles around the hour's own brightness, so a dark lane and a bright harbor
		// come a little closer, and the night stays night.
		const lens = { vignette: true, exposure: true };
		let shade = Number.NaN;
		let least = Number.NaN;
		let high = Number.NaN;
		const byLamps = ({ day, night }: { day: number; night: number }): number =>
			day + (night - day) * stage.lamps;
		const updateLens = (): void => {
			const dark = byLamps(VIGNETTE);
			if (lens.vignette && !(Math.abs(dark - shade) < LENS_STEP)) {
				shade = dark;
				post.set({ vignette: { intensity: dark, size: VIGNETTE.size } });
			}
			const sunny = valueAt(FULL_SUN, stage.hours);
			const opened = !(Math.abs(sunny - high) < LENS_STEP);
			if (opened) {
				high = sunny;
				// The lowest tier draws no local exposure, so it writes none; the tier's end
				// clears the held value and the next frame writes the look again.
				if (!tier) {
					const { low, high: day } = KEPT;
					post.set({
						localExposure: {
							shadows: low.shadows + (day.shadows - low.shadows) * sunny,
							highlights: low.highlights + (day.highlights - low.highlights) * sunny,
						},
					});
				}
			}
			const mean = valueAt(BRIGHTNESS, stage.hours);
			const low = mean - byLamps(EYE) - valueAt(TWILIGHT, stage.hours);
			if (lens.exposure && (opened || !(Math.abs(low - least) < LENS_STEP))) {
				least = low;
				post.set({
					autoExposure: {
						minEv: low,
						maxEv: mean + EYE.close,
						compensation: mean + SUN_LIFT * sunny,
					},
				});
			}
		};
		const start = params.get('mood');
		if (isMood(start)) stage.set(start);
		else stage.setHour(MORNING);

		// The scene's controls: which effects its HUD offers, what each of its own does, and the state each
		// starts in. The shared part, the sky, the fog, the environment light, the shadows and the lens,
		// lives in `createShowcaseEffects`.
		const controls = createShowcaseEffects(ctx, {
			camera,
			sun,
			...(stretchable && { shadowReach: SHADOW_REACH }),
			stage,
			start: {
				lod: true,
				sky: true,
				// The haze is part of the summer light, so it starts on. The HUD's Fog switch clears the air,
				// and `?fog=off` starts the scene without it.
				fog: params.get('fog') !== 'off',
				// `?shafts=off` starts without the lit part of the air, for a cost run or a bisect.
				shafts: params.get('shafts') !== 'off',
				shadows: true,
				contact: true,
				ao: PARTS.ao !== false,
				environment: true,
				bloom: true,
				dof: false,
				exposure: true,
				vignette: true,
			},
			supported: SUPPORTED,
			own: ['exposure', 'vignette'],
			apply(id, on) {
				switch (id) {
					case 'contact':
						sun.setShadow({ contactDistance: on ? 0.25 : 0 });
						break;
					case 'fog':
						if (tier && on) controls.set('fog', false);
						break;
					case 'shafts':
						if (tier && on) controls.set('shafts', false);
						break;
					case 'ao':
						post.set({ ao: on ? { radius: 0.7 } : false });
						break;
					case 'bloom':
						post.set({ bloom: on ? BLOOM : false });
						break;
					case 'vignette':
						lens.vignette = on;
						shade = Number.NaN;
						if (!on) post.set({ vignette: false });
						break;
					case 'exposure':
						lens.exposure = on;
						least = Number.NaN;
						if (!on) post.set({ autoExposure: false });
						break;
				}
			},
			mood: (picked) => stage.set(picked),
			hour: (hours) => stage.setHour(hours),
			film: () => film,
			fov: FOV,
			focalLength: DSLR_FOCAL_LENGTH,
			focus: target,
			dslr: params.has('dslr'),
		});

		const film = createCinematic(ctx, camera, {
			shots: ROUTE,
			start: routeStart(params),
			target,
			groups: controls.groups,
			// The island spans kilometres, so a scroll flies eight times as far as the default, and the
			// keys pan twice as fast. R and F rise four times as fast as the pan speed's default.
			wheelSpeed: 8,
			speed: 840,
			riseSpeed: 28,
			bounds: {
				...BOUNDS,
				// The camera keeps just above the turf and the sea, so a scroll reaches the ground.
				clearance: 0.6,
				ground: (x, z) => Math.max(groundHeight(x, z), SEA_LEVEL),
			},
		});
		// The camera stands at the route's opening pose now, so the shadows reach as far as it needs.
		controls.fitShadows();

		// The island's one wind field: the trees, the lawns and the pools' water read the same air.
		const wind = createIslandWind(ctx, camera);
		const land = createLand(
			ctx,
			PARTS.farShadows && cuts.farShadows,
			cuts.terrainWetness,
			cuts.terrainCoarse,
		);
		// The ground's first blocks start to build for the first view while the rest of the setup
		// runs, and the page's loading card waits for them.
		const first = new Float32Array(6);
		routePosition(routeTimeline(ROUTE), routeStart(params), first);
		land.update(first);
		ctx.engine.settleAfter(land.ready);
		// `?harbour-state=off` leaves the harbour's state grid out, for a cost run or a look comparison.
		// The sea add-on starts without it in the lowest tier and makes it when the tier ends.
		const sea = OMITTED.has('sea')
			? undefined
			: createSea(ctx, camera, params.get('harbour-state') !== 'off', PARTS.shore, tier);
		const boatMoorings = harbourBoatMoorings(mooringSpots());
		const boatPush = {
			x: 0,
			z: 0,
			radius: HARBOUR_BOAT_RADIUS,
			strength: 0.3,
			foam: HARBOUR_BOAT_FOAM,
		};
		let night: TownNight | undefined;
		// `?pool=N` sets how many lights follow the view, so a cost run compares counts.
		const askedPool = params.get('pool');
		const pool = askedPool === null ? undefined : Number(askedPool);
		// The parts that arrive after a live page's first frame stand one after another.
		const pace = inTurns(scene);
		const town = createTown(contextOf(ctx, 'town', OMITTED), {
			...(pool !== undefined && Number.isFinite(pool) && { lights: Math.max(0, pool) }),
			...(grownFirst ? {} : { load: LATER, pace }),
			ground: land.ground(),
			parts: PARTS,
			wind,
		});
		// The town's models stand in the kit's place once they land, and its night takes over then.
		const settleTown = async (): Promise<unknown> => {
			const made = await town.settle();
			night = made.night;
			return made.failure;
		};
		// A first frame that waits for the town starts its models' loads now, beside the trees' build.
		const townSettled = grownFirst ? settleTown() : undefined;
		// `?poolwater=off` is a documented cost switch, like `?walkers`: the pools within reach of the
		// camera draw with the water add-on, and the switch leaves them as the gardens' flat quads for
		// a cost run. Every far pool keeps its quad either way. A page that starts in the lowest tier
		// leaves the pools as the flat quads too: a pool body's surface brings a mirror view of its
		// own, with its culling buffers and pipelines, to a tier that has little memory to spare.
		const poolAsked = params.get('poolwater');
		const poolwater =
			poolAsked === 'off' || OMITTED.has('town') || tier
				? undefined
				: createPoolWater(ctx, camera, wind.field);
		page.post('loading', 'Growing the trees');
		// The people and the vehicles move by one motion system, as models or as placeholders. A held frame waits for them, so it never catches a placeholder, and
		// it fails with a file that is missing.
		const life = grownFirst && !skipTraffic ? await loadLifeModels(ctx) : undefined;
		// `?walkers=12` sets how many people draw as skinned walkers, so a cost run can compare counts.
		const walkers = Number(params.get('walkers'));
		const trafficOptions: TrafficOptions = {
			watch: WATCH,
			...(Number.isFinite(walkers) && walkers > 0 && { walkers }),
		};
		let traffic = life && createTraffic(ctx, life, trafficOptions);
		// The crows fly their own errands between the perches, and roost while the town's lamps are
		// lit. `?birds=N` sets how many fly, so a cost run can compare counts.
		const asked = params.get('birds');
		const birdCount = asked === null ? BIRD_COUNT : Number(asked);
		const birds = createBirds(ctx, camera, {
			count: Number.isFinite(birdCount) ? birdCount : BIRD_COUNT,
			night: () => stage.lamps >= ROOST_LAMPS,
		});
		// A live page loads the models after its first frame, so the load never holds the first frame.
		// The loading card hides the roads meanwhile, so placeholders stand only when a model fails.
		const settleTraffic = async (): Promise<void> => {
			try {
				const models = await loadLifeModels(ctx, LATER);
				await pace();
				traffic = createTraffic(ctx, models, trafficOptions);
			} catch (error) {
				console.error(
					'island: the people and vehicle models did not load or stand, so placeholders move',
					error,
				);
				traffic = createTraffic(ctx, createPlaceholderModels(ctx), trafficOptions);
				throw error;
			} finally {
				if (traffic) sound.setTraffic(traffic);
			}
		};
		// The sea, the surf, the wind, the leaves and the traffic, which the page's speaker button starts.
		const sound = createIslandSound(ctx, camera);
		if (traffic) sound.setTraffic(traffic);
		let trees: { update(): void; wind: Wind } | undefined;
		let cloth: { update(): void } | undefined;
		/** The light that sunlit walls and paving send into the town's shade, once its grid is here. */
		let bounce: BounceGrid | undefined;
		/** The town's baked bounce light: no grid is made in the tier, and one loads when it ends. */
		const makeBounce = (): BounceGrid | undefined =>
			params.get('bounce') === 'off' ? undefined : createBounce(ctx, params, () => night);
		/**
		 * The downloads that a live page starts once its first frame has drawn: the forest's species
		 * and lawns, the town's models and the people and vehicles. Started with the setup, they would
		 * take every connection of a server that speaks HTTP/1.1, and the first frame's own code and
		 * shader files would wait behind them. Each appears as it lands, and the page's growth bar
		 * counts the three.
		 */
		const batches = skipTraffic ? 2 : 3;
		let stood = 0;
		// The page's loading card waits for the three, for the light that the stage's maps give and for
		// the bounce light. The cloth stands before any of the three can end. A
		// batch that failed fails the whole once all have ended, so an island without a part never
		// chooses the quality preset.
		let end: (failure?: unknown) => void = () => {};
		const grown = new Promise<void>((resolve, reject) => {
			end = (failure) => (failure === undefined ? resolve() : reject(failure));
		});
		let failure: unknown;
		const landed = (error?: unknown): void => {
			failure ??= error;
			page.post('growing', { done: ++stood, total: batches });
			if (stood === batches) end(failure);
		};
		if (!grownFirst) {
			page.post('growing', { done: 0, total: batches });
			ctx.engine.settleAfter(grown);
			ctx.engine.settleAfter(stage.ready());
		}
		const loadLater = (): void => {
			if (!OMITTED.has('town')) cloth = createIslandCloth(ctx, camera, wind);
			void createTrees(ctx, camera, { wind, load: LATER, pace, without: OMITTED })
				.then((grown) => {
					trees = grown;
					sound.setWind(grown.wind);
					return grown.failure;
				})
				.then(
					(failed) => landed(failed),
					(error: unknown) => {
						console.error(error);
						landed(error);
					},
				);
			void settleTown().then(landed, landed);
			if (!tier) bounce = makeBounce();
			if (!skipTraffic) void settleTraffic().then(() => landed(), landed);
		};
		// A step that throws ends the wait as a failure, so the loading card never waits for ever.
		if (!grownFirst) void ctx.engine.firstFrame.then(loadLater).catch(end);
		if (grownFirst) {
			if (!OMITTED.has('town')) cloth = createIslandCloth(ctx, camera, wind);
			const grown = await createTrees(ctx, camera, { wind, without: OMITTED });
			trees = grown;
			sound.setWind(grown.wind);
			// A held frame waits for the town's models too, so it never catches the code-built
			// landmarks beside the model ones. A file that failed ends the page here, so a picture
			// never shows the plainer town that a live page falls back to.
			const missing = (await townSettled) ?? grown.failure;
			if (missing !== undefined) throw missing;
			if (!tier) {
				bounce = makeBounce();
				await bounce?.ready;
			}
			// The stage writes the light its maps give before the first frame draws.
			await stage.ready();
		}

		// The clouds shade the land while the sky and the shadows both show, and never in the studio.
		// `?cloud-shade=off` starts without them, for a cost run or a bisect.
		const shaded = params.get('cloud-shade') !== 'off';
		const cloudShade = { ...CLOUD_SHADE, clouds: SHADE_CLOUDS, time: 0, intensity: 0 };
		/** True once the cloud shadows reached the scene, so a live tier change can clear them. */
		let cloudShadeAsked = false;
		const updateCloudShade = (): void => {
			const lit = controls.on.sky && controls.on.shadows && stage.mood !== 'Studio';
			cloudShade.intensity = lit ? CLOUD_SHADE.intensity : 0;
			cloudShade.time = time.now;
			scene.setCloudShadows(cloudShade);
			cloudShadeAsked = true;
		};
		// The air over the town's paving and roofs wobbles in the sun, and never in the studio.
		// `?shimmer=off` starts without it, for a cost run or a pair of pictures.
		const shimmer = params.get('shimmer') === 'off' ? undefined : createIslandShimmer(ctx, camera);
		/** The visitor's fog and shaft wishes, which the lowest tier gives back when it ends. */
		const wishes = tierWishes(controls);
		/**
		 * Lightens the island in the lowest quality tier without touching the four presets: the air
		 * goes clear and the lit shafts leave, the aerial perspective clears, the sun's shadows
		 * harden, the physical sky gives way to the analytic one, the cloud shade leaves, the far
		 * shadow cadence thins, far sun shadows stop, the probe grid leaves, the local exposure's
		 * passes leave, the anisotropic filtering drops and the water and sea add-ons lighten or
		 * pause their state grids. Each cut comes
		 * back when the tier ends, apart from the terrain's wet band and far height map, which are
		 * made only at creation.
		 */
		const applyTier = (): void => {
			const next = islandTierCuts(tier);
			stage.setAerialPerspective(next.aerialPerspective);
			sun.setShadow({ angularSize: next.angularSize });
			// The tier's finishing passes leave the local exposure out. Its light, grid and atlas
			// passes draw nothing, and the lens's own values come back when the tier ends.
			post.set({ localExposure: tier ? false : {} });
			high = Number.NaN;
			if (next.bounce) {
				bounce ??= makeBounce();
				bounce?.update();
			} else bounce?.clear();
			// A preset picked while the tier draws clears the sketch's own settings and writes its
			// own, and the cuts are written again over them; the tier's end gives back the sketch's
			// own sky, cadence and anisotropy and the current preset's far sun shadow steps.
			if (tier) {
				wishes.enter();
				if (cloudShadeAsked) scene.setCloudShadows(null);
				void ctx.quality.set(islandTierValues(next));
			} else {
				wishes.leave();
				if (shaded) updateCloudShade();
				// A preset picked above the tier resets the sketch's own settings to that preset's, and a
				// later exit from the tier writes the sketch's own values back over them.
				void ctx.quality.set(islandOwnValues(steps.preset));
			}
		};
		if (tier) {
			applyTier();
			film.refresh();
		}
		/** The preset the scene last saw, so a change chosen in the tier writes its cuts again. */
		let lastPreset = ctx.quality.preset;
		ctx.quality.onChange(() => {
			const low = ctx.quality.governor.lowest;
			const presetNow = ctx.quality.preset;
			const presetChanged = presetNow !== lastPreset;
			if (presetChanged) {
				lastPreset = presetNow;
				// A preset writes its own far sun shadow steps, which the tier then sets to none again.
				steps.picked(ctx.quality.settings);
			}
			if (low !== tier) {
				tier = low;
				applyTier();
				film.refresh();
			} else if (tier && presetChanged) applyTier();
		});
		const eye: [number, number, number] = [0, 0, 0];
		return {
			onUpdate(dt) {
				const t = time.now;
				stage.update(dt);
				if (shaded && !tier) updateCloudShade();
				// The scene's own ambient takes the hour, eased by the same share as the town's lamps.
				const dawn = dawnShare(stage.hours);
				const ambientNow = ambientAt(stage.lamps, dawn);
				ambient.setColor(ambientNow.sky);
				ambient.setGroundColor(ambientNow.ground);
				ambient.setIntensity(
					ambientNow.intensity * (1 - (1 - AMBIENT_AT_DUSK) * duskShare(stage.hours)),
				);
				updateLens();
				controls.update(t);
				film.update(dt);
				const lens = controls.lens();
				if (lens) post.set(lens);
				camera.getPosition(eye);
				// The shared field follows the camera and its gusts fade, so it steps before every reader:
				// the trees sway with it and the pools' ripples and surface take it next.
				wind.update();
				night?.update(eye, Math.max(stage.lamps, LAMPS_AT_DAWN * dawn), stage.hours);
				// The town's lamps take their hour first, since their bounce burns as they do.
				if (!tier) bounce?.update();
				land.update(eye);
				town.update(t);
				if (sea?.state) {
					for (let k = 0; k < boatMoorings.length; k++) {
						const mooring = boatMoorings[k] as readonly [number, number, number];
						boatPush.x = mooring[0];
						boatPush.z = mooring[1];
						boatPush.strength = 0.28 + 0.12 * Math.sin(t * 1.3 + k);
						sea.state.push(boatPush);
					}
				}
				sea?.update();
				traffic?.update(film.clock);
				birds.update();
				trees?.update();
				cloth?.update();
				poolwater?.update();
			},
			onLateUpdate(dt) {
				shimmer?.update(dt, stage.mood === 'Studio' ? undefined : stage.hours);
				sound.update(dt);
			},
		};
	},
	// Above Low the fixed render scale keeps the governor out of its lowest tier. At Low the tier
	// stays open, for the devices that cannot play the island otherwise.
	{ lowestTier: true },
);
