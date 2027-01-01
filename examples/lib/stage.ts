// The stage of the showcase scenes: the times of day under the physical sky, an Auto mode that moves
// the sun and the moon across the sky, and a studio. Each outdoor hour takes its sun or moon, sky,
// fog and exposure from `timeOfDay`, with the physical model, so the real sun disc lights the scene
// by day and the moon disc at night. The sky's own environment lights the scene, so reflections
// match the sky. A mood is a target: every value eases toward it over a fraction of a second, so a
// change of mood glides and Auto's sun and moon move continuously. A scene gives the turn of the
// sun's path and the density of its fog.
//
// The stage also holds the switches of the sky, the fog and the environment light. It writes the
// look every frame, so a part that the HUD turns off stays off only when the stage itself leaves it
// out: a scene turns a part off through the stage, never with its own call to the scene.
import {
	type CloudLayers,
	type DirectionalLight,
	type Environment,
	type LocalFogVolumeOptions,
	type Lut,
	type SketchContext,
	type StarMap,
	timeOfDay,
} from '@null3d/engine';
import { nightEyeTable, nightShare } from './night-eye';

/** The moods, as the HUD names them. `Auto` eases through the hours and loops. */
export const MOODS = [
	'Auto',
	'Dawn',
	'Morning',
	'Midday',
	'Afternoon',
	'Golden',
	'Dusk',
	'Night',
	'Studio',
] as const;
export type Mood = (typeof MOODS)[number];

/** A fixed outdoor mood: one with an hour of its own. */
export type FixedMood = Exclude<Mood, 'Auto' | 'Studio'>;

/** The hour of each fixed outdoor mood. Auto moves the hour itself. */
export const HOURS: Record<FixedMood, number> = {
	Dawn: 6.2,
	Morning: 9,
	Midday: 12,
	Afternoon: 15,
	Golden: 17.6,
	Dusk: 18.4,
	Night: 23,
};

/** The parts of the look that the HUD turns on and off. The environment light needs the sky too. */
export type StagePart = 'sky' | 'fog' | 'environment';

/**
 * The fixed mood whose hour is nearest to `hours`, around the clock: the mood the stage names while
 * the slider holds an hour. A scene's look blends between moods instead, through `moodMix`.
 */
export function nearestMood(hours: number): FixedMood {
	let best: FixedMood = 'Afternoon';
	let gap = Infinity;
	for (const [mood, at] of Object.entries(HOURS) as [FixedMood, number][]) {
		const around = Math.min(Math.abs(hours - at), 24 - Math.abs(hours - at));
		if (around < gap) {
			gap = around;
			best = mood;
		}
	}
	return best;
}

/** Two moods and how far a look has gone from the first to the second, from 0 to 1. */
export interface MoodMix {
	from: Mood;
	to: Mood;
	share: number;
}

/** How far under the horizon the sun stands, in degrees, once its light has left the sky. */
const NIGHT_DEPTH = 18;

/** The hour between `from` and `to` at which the sun sinks or rises past the night's depth. */
function nightEdge(from: number, to: number): number {
	const limit = Math.sin((-NIGHT_DEPTH * Math.PI) / 180);
	const dark = (hours: number) =>
		(timeOfDay(hours, { model: 'physical' }).atmosphere.sunPosition[1] as number) < limit;
	const darkFirst = dark(from);
	let a = from;
	let b = to;
	for (let k = 0; k < 30; k++) {
		const middle = (a + b) / 2;
		if (dark(middle) === darkFirst) a = middle;
		else b = middle;
	}
	return (a + b) / 2;
}

/**
 * The hours at which the night begins, after dusk, and ends, before dawn. A scene that switches
 * something by hand at night, such as a town's windows, reads the start so that it comes on with
 * the dark hours however the hour is reached.
 */
export const NIGHT_HOURS = { start: nightEdge(HOURS.Dusk, 24), end: nightEdge(0, HOURS.Dawn) };
/** The fixed moods of the lit hours, in the order of their hours. */
const LIT_MOODS = (Object.entries(HOURS) as [FixedMood, number][])
	.filter(([mood]) => mood !== 'Night')
	.sort((a, b) => a[1] - b[1]);

/**
 * The look of an hour, as two fixed moods and the share of the second, written into `out`. The look
 * follows the sky's light rather than the clock. Through the dark hours it holds Night, and only
 * while the sky has light does it move from each mood to the next. So the dawn's look comes in
 * through the morning twilight and is whole at Dawn's hour, and the night's comes in as the dusk
 * deepens. No hour switches a look at once.
 */
export function moodMix(hours: number, out: MoodMix = { from: 'Night', to: 'Night', share: 0 }) {
	const h = ((hours % 24) + 24) % 24;
	out.from = 'Night';
	out.to = 'Night';
	out.share = 0;
	if (h >= NIGHT_HOURS.start || h <= NIGHT_HOURS.end) return out;
	let at = NIGHT_HOURS.end;
	for (const [mood, hour] of LIT_MOODS) {
		if (h < hour) {
			out.to = mood;
			out.share = smoothstep(at, hour, h);
			return out;
		}
		out.from = mood;
		at = hour;
	}
	out.share = smoothstep(at, NIGHT_HOURS.start, h);
	return out;
}

/** The hours from `a` forward to `b`, round the clock. */
const ahead = (a: number, b: number): number => (b - a + 24) % 24;

/**
 * The clock of the sun, from the sun's hour at each mood that has one of its own: a call gives the
 * hour that the sun stands at while the day's own hour is `hours`. Between two moods the sun runs
 * evenly from the one's hour to the other's, so it moves one way through the whole day: it sets once,
 * and stays down until its rise. The twilights run at the clock's own speed, and the dark hours take
 * up the difference. A night whose sun stands close to the twilight shortens it, so the sun never
 * passes the night's place.
 */
export function sunClock(at: Partial<Record<FixedMood, number>>): (hours: number) => number {
	const own = (mood: FixedMood) => at[mood] ?? HOURS[mood];
	const [dawn, dusk, night] = [own('Dawn'), own('Dusk'), own('Night')];
	const morning = Math.min(HOURS.Dawn - NIGHT_HOURS.end, ahead(night, dawn) / 2);
	const evening = Math.min(NIGHT_HOURS.start - HOURS.Dusk, ahead(dusk, night) / 2);
	// Each hour whose sun is known, round the day, with the sun's own hour then.
	const knots: readonly (readonly [number, number])[] = [
		[NIGHT_HOURS.end, dawn - morning],
		...LIT_MOODS.map(([mood, hour]) => [hour, own(mood)] as const),
		[NIGHT_HOURS.start, dusk + evening],
		[HOURS.Night, night],
	];
	return (hours) => {
		// The hours after the last knot and before the first one lie between the two, across midnight.
		let next = 0;
		while (next < knots.length && hours >= (knots[next] as readonly [number, number])[0]) next++;
		const from = knots[(next || knots.length) - 1] as readonly [number, number];
		const to = knots[next % knots.length] as readonly [number, number];
		return from[1] + (ahead(from[1], to[1]) * ahead(from[0], hours)) / ahead(from[0], to[0]);
	};
}

/** The share of `mood` in a mix, from 0 to 1. */
export function moodShare(mix: MoodMix, mood: Mood): number {
	return (mix.from === mood ? 1 - mix.share : 0) + (mix.to === mood ? mix.share : 0);
}

/** The studio's key light, from the front left and high. */
const STUDIO_KEY = [0.45, -0.75, -0.5] as const;
/** The studio's fog: a near-black haze, in linear RGB. */
const STUDIO_FOG = [0.05, 0.05, 0.055] as const;
/** How thick the studio's fog is. */
const STUDIO_FOG_DENSITY = 0.012;
/** How many minutes a whole day takes in Auto, unless a scene says otherwise: 80 seconds. */
const MINUTES_PER_DAY = 4 / 3;
/** Seconds for a value to settle most of the way to its target: a fast, smooth ease. */
const EASE = 0.14;
/** Seconds for the main light to go out most of the way before the other body takes it. */
const HAND_OVER = 0.04;
/** The seconds that the mapped stars take to fade in when their map arrives after the start. */
const STARS_FADE = 2;
/** The seconds from a failed download of the star map to the next try. */
const STARS_RETRY = 30;
/** The strength below which the main light counts as out, so the other body may take it. */
const OUT = 0.01;
/**
 * The height at which the sun or the moon gives its whole light, as the sine of its elevation: a
 * disc's width over the horizon. Under that it gives less, and nothing at the horizon.
 */
const RISEN = 0.0175;
/** How close a value must be to its target before the look counts as settled, in size. */
const STILL = 1e-4;
/** The sun's height, as the sine of its elevation, above which a town's lamps are out. */
const LAMPS_OUT = 0.26;
/** The sun's height below which a town's lamps are at full power. */
const LAMPS_FULL = -0.42;
/** The share of a town's lamps' light at the moment the sun crosses the horizon. */
const LAMPS_DUSK = 0.32;
/** How far the exposure opens up for a sun near the horizon, such as at dawn and golden hour. */
const LOW_SUN_OPEN = 0.5;

/** The value a share `t` of the way from `a` to `b`. */
function blend(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

/** Rises from 0 at `a` to 1 at `b`, smoothly, for either order of `a` and `b`. */
function smoothstep(a: number, b: number, x: number): number {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
}

/**
 * The share of a town's own lights at a sun height, as the sine of the sun's elevation: off while the
 * sun stands high, a little as it sinks below the horizon, and all once the moon has the sky.
 */
export function lampShare(sunHeight: number): number {
	if (sunHeight >= LAMPS_OUT) return 0;
	if (sunHeight >= 0) return LAMPS_DUSK * smoothstep(LAMPS_OUT, 0, sunHeight);
	return LAMPS_DUSK + (1 - LAMPS_DUSK) * smoothstep(0, LAMPS_FULL, sunHeight);
}

/**
 * The multiplier that a surface's own colour takes at full night. A pale surface, such as sand or
 * mown turf, throws back much more moonlight than a roof or a hillside, so without it the brightest
 * open ground reads as a lit patch in a dark island. It leans cool, as moonlight does.
 */
const NIGHT_ALBEDO: readonly [number, number, number] = [0.06, 0.07, 0.1];

/**
 * The multiplier of a surface's colour at a share of the town's lights, from its day colour at 0 to
 * its night colour at 1, so open ground darkens with the hour as the lamps come on. It writes into
 * `out` when a frame calls it every time.
 */
export function nightAlbedo(
	share: number,
	out: [number, number, number] = [1, 1, 1],
): [number, number, number] {
	const t = Math.min(1, Math.max(0, share));
	out[0] = blend(1, NIGHT_ALBEDO[0], t);
	out[1] = blend(1, NIGHT_ALBEDO[1], t);
	out[2] = blend(1, NIGHT_ALBEDO[2], t);
	return out;
}

/** Writes the unit vector along `v` into `out`, turned round where `sign` is -1. */
function unit(v: Vec3, out: Vec3, sign = 1): Vec3 {
	const length = sign * (Math.hypot(v[0], v[1], v[2]) || 1);
	for (let k = 0; k < 3; k++) out[k] = (v[k] as number) / length;
	return out;
}

/** True when two vectors match to within a step nothing can see. */
function near(a: Vec3, b: Vec3): boolean {
	for (let k = 0; k < 3; k++)
		if (Math.abs((a[k] as number) - (b[k] as number)) > STILL) return false;
	return true;
}

/** A scene's settings of its stage. */
export interface StageOptions {
	/** The turn of the sun's path about +Y, in radians, as `timeOfDay` takes it. */
	heading: number;
	/**
	 * The side of the sky where the noon sun stands before `heading` turns the path, as `timeOfDay`
	 * takes it: `'north'`, the default, or `'south'` for a scene north of the equator.
	 */
	noonSide?: 'north' | 'south';
	/**
	 * How far the sun's path turns further in some moods, in radians, for a scene whose hills hide the
	 * low sun of one mood. The turn moves from mood to mood the short way round as the light changes,
	 * and is 0 where none is given.
	 */
	turnAt?: Partial<Record<FixedMood, number>>;
	/**
	 * The hour whose sun stands in the sky in some moods, such as a midday whose sun is still low
	 * enough for shadows with length. The sun runs evenly from each mood's hour to the next one's. A
	 * mood that it leaves out has the sun of its own hour.
	 */
	sunHourAt?: Partial<Record<FixedMood, number>>;
	/** The density of the outdoor fog. */
	fogDensity: number;
	/**
	 * How much of the fog the sky and the background take, from 0 to 1: 1 gives them the fog of a
	 * surface at the camera's far plane, so the haze over the land continues over the sky it meets.
	 * The default is 0, the engine's own default.
	 */
	backgroundFog?: number;
	/** The share of the sky that clouds cover, from 0 to 1. */
	cloudCoverage: number;
	/**
	 * Layered clouds at real heights, which the sky draws in place of the clouds of `cloudCoverage`.
	 * The default is none.
	 */
	clouds?: CloudLayers;
	/**
	 * The time in seconds at which the sky's clouds hold still, so a measurement can compare two
	 * pictures of one sky. Left out, they drift with the scene's time.
	 */
	cloudClock?: number;
	/**
	 * True for a scene whose fog takes the sky's own color in each direction of the view, so the far
	 * land fades into the sky behind it. On the Low preset it takes one haze color of the same sky.
	 * The studio keeps its own fog color. The default is the hour's one color of the air.
	 */
	skyFog?: boolean;
	/** The factor of the air's own haze on far objects. The default is 1, the real air. */
	aerialPerspective?: number;
	/** The factor of the air's ozone, which deepens the blue of the twilight sky. Left out, the sky's own. */
	ozone?: number;
	/**
	 * The share of the sun's light that the land under the horizon gives back to the scene, from 0 to 1,
	 * such as a high one for a scene above a sea of clouds. It holds while the sun gives the main light;
	 * under the moon the sky takes its own share back, so a bright land does not lift the night. Left
	 * out, the sky's own.
	 */
	groundAlbedo?: number;
	/**
	 * A factor on the exposure in some moods, such as a brighter golden hour. It moves between moods
	 * with the light, and multiplies `exposureScale`. A mood that it leaves out takes 1.
	 */
	exposureAt?: Partial<Record<FixedMood, number>>;
	/** A factor on the main light in some moods, over `sunScale`. A mood that it leaves out takes 1. */
	sunAt?: Partial<Record<FixedMood, number>>;
	/**
	 * A factor on each part of the main light's linear color in some moods, such as a less blue moon. A
	 * mood that it leaves out takes 1.
	 */
	sunTintAt?: Partial<Record<FixedMood, readonly [number, number, number]>>;
	/**
	 * A factor on the light that the sky gives the scene in some moods, over `environmentScale`. A mood
	 * that it leaves out takes 1.
	 */
	environmentAt?: Partial<Record<FixedMood, number>>;
	/** A factor of the fog's density in some moods, such as a haze at golden hour. */
	haze?: Partial<Record<FixedMood, number>>;
	/**
	 * Lit fog, for a scene that wants the sun and its lamps to show through the air. The stage
	 * passes it to the scene with every fog it writes, so a mood never drops it.
	 */
	volumetric?: { intensity: number; anisotropy: number; distance: number };
	/**
	 * Boxes of local mist in the volumetric fog, which the stage passes to the scene with every fog
	 * it writes so a mood never drops them. They draw only while `volumetric` draws and the fog is
	 * on. The default is none.
	 */
	volumes?: readonly LocalFogVolumeOptions[];
	/**
	 * Fog that thins with height, for a scene that stands over a low haze, such as an island over a
	 * sea of cloud: the fog has the hour's density at `height` and thins above it by a factor of e
	 * every 1 / `falloff` meters. The studio keeps its even fog. The default is an even fog.
	 */
	fogHeight?: { height: number; falloff: number };
	/**
	 * The curve of the outdoor fog over distance: `'exp2'` for a scene whose near ground should stay
	 * clear while its far things haze, as the fog grows with the square of the distance. The studio
	 * keeps its even fog. The default is the exponential curve.
	 */
	fogCurve?: 'exponential' | 'exp2';
	/**
	 * The studio's fog density, for a scene that reaches far enough that the studio's own thick haze
	 * would hide it: an island seen from hundreds of meters stands inside a near-black fog, and its
	 * frame holds nothing but the backdrop. The default is the studio's thick haze.
	 */
	studioFog?: number;
	/**
	 * A factor on the exposure of every outdoor mood, for a scene whose own lights carry it: a city
	 * at night asks for more than a moonlit field. The default is 1, and the studio keeps its own.
	 */
	exposureScale?: number;
	/**
	 * A factor on the light that the sky gives the scene, for a scene whose own lights carry it.
	 * The default is 1. The studio keeps its own light.
	 */
	environmentScale?: number;
	/**
	 * A factor on the main light that the sun or the moon casts on the scene, for a scene under
	 * heavy cloud whose light comes mostly from the sky, so its shadows stay soft. The sky itself
	 * keeps the sun's full light. The default is 1. The studio keeps its own light.
	 */
	sunScale?: number;
	/**
	 * A factor on the brightness of the sky itself, for a scene whose lights read against a brighter
	 * sky than the hour gives. The default is 1.
	 */
	skyScale?: number;
	/**
	 * A factor on the stars' brightness, for a scene whose own glow hides most of them, such as a
	 * lit city. The faint stars drop out first. The default is 1.
	 */
	starScale?: number;
	/**
	 * How far the picture goes over to the way an eye sees in the dark once the sky's light is gone,
	 * from 0 to 1: dim things lose color, red first, and lean to blue, and a lamp keeps its own. It
	 * follows the sun in the sky. While it shows, it takes the place of a color grading table of the
	 * scene's own. As it goes, the stage leaves the picture with no table at full strength, and
	 * writes neither again until the next dark, so a scene may set its own by day.
	 * The default is 0, which makes no table.
	 */
	nightEye?: number;
	/**
	 * Makes a map of the real stars, such as `() => loadStars(ctx.assets)`. The stage asks for it at the
	 * first hour whose sky shows stars, so a day downloads none. The stars go round once a day. Without
	 * a map the sky scatters its own.
	 */
	starMap?: () => Promise<StarMap>;
	/** The latitude whose stars the map shows, in degrees north. The default follows the sun's path. */
	starLatitude?: number;
	/**
	 * The sun's place among the stars, in degrees, which sets the season of the map's night: 0 in March,
	 * 90 in June, 180 in September and 270 in December. The default is 0.
	 */
	sunRightAscension?: number;
	/** The minutes a whole day takes in Auto. The default is 4/3, a day in 80 seconds. */
	minutesPerDay?: number;
	/** The plain background color, in linear RGB, that shows while the sky is off. */
	backdrop: readonly [number, number, number];
}

/**
 * A scene's own weather, laid over the hour's look. A factor of 1 leaves the hour as it is, so a
 * scene that has no weather passes nothing. The weather eases with the rest of the look.
 */
export interface StageWeather {
	/** A factor on the fog's density. The default is 1. */
	fog?: number;
	/** The share of the sky that clouds cover, from 0 to 1, in place of the scene's own share. */
	cloud?: number;
	/** A factor on the sun's disc, the moon's disc and the light the sky gives. The default is 1. */
	light?: number;
	/** A factor on the brightness of the sky itself. The default is 1. */
	sky?: number;
}

/** The stage of a showcase scene: the mood, the Auto driver, and what its values ease toward. */
export interface Stage {
	/** Sets the target: a fixed time, the studio, or Auto, which moves the sun and the moon. */
	set(mood: Mood): void;
	/** Sets the scene's own weather over the hour's look. */
	setWeather(weather: StageWeather): void;
	/** Holds any hour of the day, from 0 up to 24, as the slider does. Auto stops. */
	setHour(hours: number): void;
	/** The mood now. */
	readonly mood: Mood;
	/** True while Auto moves the hour. */
	readonly auto: boolean;
	/** The hour now, from 0 up to 24. */
	readonly hours: number;
	/**
	 * The share of a town's own lights, from 0 by day to 1 at night. The studio lights them fully.
	 */
	readonly lamps: number;
	/**
	 * The linear color of the air now: the sky's mean light at the hour. The fog takes it, unless
	 * the scene sets `skyFog`, whose fog takes the sky's color by direction. That fog holds to about
	 * the same light over near things, so a cloud or a spray that takes this color stands in the same
	 * air. Only its hue does not turn with the view.
	 */
	readonly airColor: readonly [number, number, number];
	/**
	 * The main light now: the unit direction toward it, and its linear color times its intensity. A
	 * scene's own haze glows toward it. The studio's key is not the sun, so it gives none.
	 */
	readonly light: {
		readonly toward: readonly [number, number, number];
		readonly color: readonly [number, number, number];
	};
	/**
	 * The unit direction toward the sun itself, eased with the look and written in place. It holds
	 * under the horizon too, where the main light no longer comes from the sun. Its height is the sine
	 * of the sun's elevation. The studio keeps the sun of the last hour.
	 */
	readonly sunToward: readonly [number, number, number];
	/**
	 * Resolves once the light maps that the mood on show needs have arrived: the sky's for an hour,
	 * the room's for the studio. A held frame waits for it, so it draws the light its mood describes.
	 */
	ready(): Promise<void>;
	/** Eases toward the target and applies it. Call once per frame with the frame's step. */
	update(dt: number): void;
	/** Turns a part of the look on or off; every part starts on. It stays so in every later mood. */
	show(part: StagePart, on: boolean): void;
	/**
	 * Turns the fog's lit part on or off: the sun and the lamps show through the haze. The rest of
	 * the fog stays as the hour sets it, and a scene without lit fog keeps no shafts.
	 */
	setShafts(on: boolean): void;
	/**
	 * Changes the factor of the air's own scattering on far objects, such as 0 for a scene that
	 * lightens in the lowest quality tier. It stays so in every later mood and frame.
	 */
	setAerialPerspective(factor: number): void;
	/**
	 * Replaces the boxes of local mist that the stage passes to the scene with every fog it writes.
	 * An empty list draws none. It stays so in every later mood and frame.
	 */
	setVolumes(volumes: readonly LocalFogVolumeOptions[]): void;
}

/** True for a mood name. */
export const isMood = (name: unknown): name is Mood => MOODS.includes(name as Mood);

type Vec3 = [number, number, number];

/** The value of the look that holds the place of a body that can give the main light. */
type LightBody = 'sunPosition' | 'moonPosition';

/**
 * A light map as a scene hands it to the stage: made, still being made, or, for a map that only
 * one mood needs, a function that starts making it when that mood is first picked.
 */
export type StageMap = Environment | Promise<Environment> | (() => Promise<Environment>);

/** True for a map that a scene hands over still being made, rather than one already in hand. */
const arrivesLater = (map: StageMap): map is Promise<Environment> =>
	typeof (map as Promise<Environment>).then === 'function';

/** True for a map that the stage makes itself, when its mood is first picked. */
const madeOnUse = (map: StageMap): map is () => Promise<Environment> => typeof map === 'function';

/**
 * Sets the scene's light, sky, fog and exposure, eased from one mood to the next. The room lights
 * the studio alone, so a scene may hand it over as a function, and the stage makes it the first
 * time the studio is picked: the map then costs nothing while the scene starts.
 */
export function createMoods(
	ctx: SketchContext,
	sun: DirectionalLight,
	sky: Environment | Promise<Environment>,
	room: StageMap,
	options: StageOptions,
): Stage {
	const { scene, post, time } = ctx;
	/**
	 * The maps that the hours and the studio light the scene with, once the GPU has made them. A
	 * scene may hand them over still being made: a map that a generator fills takes minutes on a
	 * software GPU, and the scene's controls and its own build need not wait for it. Until a map
	 * arrives the look is written without that part, and the arrival writes the look again.
	 */
	let skyMap: Environment | undefined = arrivesLater(sky) ? undefined : sky;
	let roomMap: Environment | undefined = arrivesLater(room) || madeOnUse(room) ? undefined : room;
	/** The arrival of each map, which `ready` waits on; the room's starts when the studio needs it. */
	const skyArrives = Promise.resolve(sky);
	let roomArrives = madeOnUse(room) ? undefined : Promise.resolve(room);
	const {
		heading,
		turnAt = {},
		sunHourAt = {},
		fogDensity,
		cloudCoverage,
		backdrop,
		haze = {},
		exposureAt = {},
		sunAt = {},
		sunTintAt = {},
		environmentAt = {},
		backgroundFog = 0,
		exposureScale = 1,
		environmentScale = 1,
		sunScale = 1,
		skyScale = 1,
		starScale = 1,
		nightEye = 0,
	} = options;
	const perDay = options.minutesPerDay ?? MINUTES_PER_DAY;
	/** The scene's own weather over the hour's look, which its HUD may change. */
	const weather = { fog: 1, cloud: undefined as number | undefined, light: 1, sky: 1 };
	/** The values in use, which ease toward the target's. */
	const current = {
		dir: [0, -1, 0] as Vec3,
		color: [0, 0, 0] as Vec3,
		intensity: 0,
		skyIntensity: 1,
		fog: [0, 0, 0] as Vec3,
		density: fogDensity,
		glow: 0,
		exposure: 1,
		sunPosition: [0, 0, -1] as Vec3,
		moonPosition: [0, 1, 0] as Vec3,
		sunLight: 0,
		moonLight: 0,
		stars: 0,
		starTurn: [0, 0, 0, 1] as [number, number, number, number],
		clouds: cloudCoverage,
		lamps: 0,
		/** The share of night sight in the picture. */
		night: 0,
	};
	const target = structuredClone(current);
	/** The main light that `light` gives, written in place. */
	const shining = { toward: [0, 1, 0] as Vec3, color: [0, 0, 0] as Vec3 };
	/** The unit direction that the main light travels in, written in place. */
	const travels: Vec3 = [0, -1, 0];
	/** The direction that `sunToward` gives, written in place. */
	const sunToward: Vec3 = [0, 0, -1];
	/**
	 * The main light's strength now. It takes the height of the sun or the moon as the frame draws it,
	 * so neither lights the scene from the horizon or from under it, however the hour moved.
	 */
	const strength = (): number => {
		const body = current[source];
		const height = body[1] / (Math.hypot(body[0], body[1], body[2]) || 1);
		return current.intensity * Math.min(1, Math.max(0, height / RISEN));
	};
	/** The two moods whose looks the target's hour lies between, written in place. */
	const mix = moodMix(HOURS.Afternoon);
	/**
	 * The exposure that midday asks for. The daylight hours hold it, so the sun's own height sets how
	 * bright the picture reads; the physical model's own exposure would even every hour out instead.
	 */
	const noonExposure = timeOfDay(12, { heading, model: 'physical' }).exposure;
	/** The exposure that the moonlit night asks for. */
	const nightExposure = timeOfDay(0, { heading, model: 'physical' }).exposure;
	const clouds = { cloudCoverage, time: 0 };
	let mood: Mood = 'Afternoon';
	let wasAuto = false;
	let autoHours = HOURS.Afternoon;
	/** The hour that the slider holds, or null while a mood or Auto drives the hour. */
	let manualHours: number | null = null;
	/** True once the first target is in use, so the first frame does not fade in from nothing. */
	let started = false;
	/** The body that gives the main light, and the one that the target's hour takes it from. */
	let source: LightBody = 'sunPosition';
	let nextSource: LightBody = source;
	/** The hours that the target was made for, so a fixed mood computes it once. */
	let targetHours = Number.NaN;
	/** The parts of the look that are on. A part that is off is written once, when it turns off. */
	const shown: Record<StagePart, boolean> = { sky: true, fog: true, environment: true };
	/** True while the fog's lit part draws; the scene's light-shaft switch sets it. */
	let shafts = options.volumetric !== undefined;
	/** True while the scene takes its environment light from the background. */
	const lit = () => shown.sky && shown.environment;
	/** The color that the fog takes while it does not take the sky's. */
	const fogColor: Vec3 = [0, 0, 0];
	/**
	 * The settings that the look is written through: one object per call, written in place. The
	 * engine reads each call's values as it takes them, so a stage that builds fresh objects every
	 * frame pays for nothing.
	 */
	const look = {
		background: {
			atmosphere: {
				sunPosition: current.sunPosition,
				sunIntensity: 0,
				moonPosition: current.moonPosition,
				moonIntensity: 0,
				stars: 0,
				starMap: undefined as StarMap | undefined,
				starTurn: current.starTurn,
				cloudCoverage: 0,
				time: 0,
				...(options.clouds !== undefined && { clouds: options.clouds }),
				...(options.aerialPerspective !== undefined && {
					aerialPerspective: options.aerialPerspective,
				}),
				...(options.ozone !== undefined && { ozone: options.ozone }),
				groundAlbedo: undefined as number | undefined,
			},
		},
		backgroundOptions: { intensity: skyScale },
		roomOptions: { blur: 0.7, intensity: 0.18 },
		environment: { intensity: 1 },
		fog: {
			color: fogColor as Vec3 | undefined,
			density: fogDensity,
			sunGlow: 0,
			background: Math.min(1, Math.max(0, backgroundFog)),
			...(options.volumetric === undefined ? {} : { volumetric: options.volumetric }),
			...(options.volumes === undefined ? {} : { volumes: options.volumes }),
			...(options.fogHeight === undefined
				? {}
				: { height: options.fogHeight.height, heightFalloff: options.fogHeight.falloff }),
			...(options.fogCurve === undefined ? {} : { curve: options.fogCurve }),
		},
		post: { exposure: 1 } as { exposure: number; lut?: Lut | false; lutIntensity?: number },
	};
	/** False while any value still eases toward its target, so the frame writes the look again. */
	let still = false;
	/**
	 * True when the scene needs the whole look written once, whatever the eased values say. A new
	 * mood asks for it: the studio writes the scene itself, so the eased values may already sit on
	 * their target while the scene holds the studio's look.
	 */
	let needsLook = false;

	/** The table of night sight once it is made, for a scene that asks for it. */
	let nightTable: Lut | undefined;
	const nightTableArrives = nightEye
		? ctx.assets.lutFromData(nightEyeTable()).then((made) => {
				nightTable = made;
				needsLook = true;
			})
		: undefined;
	// The scene has settled only with the table in the picture.
	if (nightTableArrives) ctx.engine.settleAfter(nightTableArrives);
	/**
	 * Puts a share of night sight into the look's post settings. The write that ends it turns the
	 * table off and gives its strength back, and later writes leave both to the scene.
	 */
	const seeByNight = (share: number): void => {
		const { post } = look;
		if (nightTable && share > 0) {
			post.lut = nightTable;
			post.lutIntensity = share;
		} else if (post.lut) {
			post.lut = false;
			post.lutIntensity = 1;
		} else {
			delete post.lut;
			delete post.lutIntensity;
		}
	};

	/** A scene's own factor at the hour that the look is mixed for. */
	const factor = (of: Partial<Record<FixedMood, number>>) =>
		blend(of[mix.from as FixedMood] ?? 1, of[mix.to as FixedMood] ?? 1, mix.share);
	const sunAtHour = sunClock(sunHourAt);
	/** The options and the values of the day's hour, written in place as Auto aims again every frame. */
	const dayOptions = {
		heading,
		...(options.noonSide !== undefined && { noonSide: options.noonSide }),
		...(options.starLatitude !== undefined && { starLatitude: options.starLatitude }),
		...(options.sunRightAscension !== undefined && {
			sunRightAscension: options.sunRightAscension,
		}),
		model: 'physical' as const,
	};
	const day = timeOfDay(HOURS.Midday, dayOptions);

	/** The star map once a look needs it. The sky shows no stars until the map is made. */
	let starsArrive: Promise<void> | undefined;
	/** The share of the mapped stars that shows, which rises once their map is there. */
	let starsShown = options.starMap ? 0 : 1;
	/** The seconds until the stage may ask for the map again after a failed download. */
	let starsWait = 0;
	let starsFailed = false;
	const askStars = (): void => {
		if (starsArrive || starsWait > 0 || !options.starMap) return;
		const atStart = !started;
		starsArrive = options.starMap().then(
			(made) => {
				look.background.atmosphere.starMap = made;
				if (atStart) starsShown = 1;
			},
			(error: unknown) => {
				// The night goes on without stars, and one report is enough for them all.
				if (!starsFailed) console.error(error);
				starsFailed = true;
				starsWait = STARS_RETRY;
				starsArrive = undefined;
			},
		);
		// A scene that starts at night has settled only with its stars in the picture.
		if (atStart) ctx.engine.settleAfter(starsArrive);
	};
	/** Asks for the star map while the sky needs it, and fades the stars in once it is there. */
	const easeStars = (dt: number): void => {
		starsWait = Math.max(0, starsWait - dt);
		if (target.stars > 0) askStars();
		if (look.background.atmosphere.starMap) starsShown = Math.min(1, starsShown + dt / STARS_FADE);
	};

	/** Works out the target from an hour, with the physical sky. */
	const aimAt = (hours: number): void => {
		// The scene's own values for a mood follow the look of the hour, so they move with the light.
		moodMix(hours, mix);
		const turnFrom = turnAt[mix.from as FixedMood] ?? 0;
		const apart = (turnAt[mix.to as FixedMood] ?? 0) - turnFrom;
		const turn = turnFrom + Math.atan2(Math.sin(apart), Math.cos(apart)) * mix.share;
		dayOptions.heading = heading + turn;
		timeOfDay(sunAtHour(hours), dayOptions, day);
		// The target's own arrays are written, never replaced: Auto aims again every frame.
		for (let k = 0; k < 3; k++) {
			// One mood's tint meets the light of the next while the look moves between them, so the
			// tinted color is held in the range that a light takes.
			target.color[k] = Math.min(
				1,
				(day.light.color[k] as number) *
					blend(
						sunTintAt[mix.from as FixedMood]?.[k] ?? 1,
						sunTintAt[mix.to as FixedMood]?.[k] ?? 1,
						mix.share,
					),
			);
			target.dir[k] = day.light.direction[k] as number;
			target.fog[k] = day.fog.color[k] as number;
			target.sunPosition[k] = day.atmosphere.sunPosition[k] as number;
			target.moonPosition[k] = day.atmosphere.moonPosition[k] as number;
		}
		target.intensity = day.light.intensity * weather.light * sunScale * factor(sunAt);
		target.skyIntensity = day.skyIntensity * weather.light * factor(environmentAt);
		target.density = fogDensity * factor(haze) * weather.fog;
		target.glow = day.fog.sunGlow;
		// The exposure holds the one that midday asks for while the sun stands high, so the day's own
		// light makes midday the brightest hour. It opens up a little as the sun nears the horizon,
		// where a camera would, and goes on to the night's exposure as the sun sinks. It moves one way
		// from midday to night, so the picture never swells after sunset. A scene's own scale then opens
		// it further at every hour, which a scene lit by its own lamps asks for.
		const sunHeight = day.atmosphere.sunPosition[1] as number;
		nextSource = sunHeight > 0 ? 'sunPosition' : 'moonPosition';
		const daylight = noonExposure * (1 + LOW_SUN_OPEN * smoothstep(0.45, 0.08, sunHeight));
		target.lamps = lampShare(sunHeight);
		target.night = nightEye * nightShare(sunHeight);
		target.exposure =
			blend(daylight, nightExposure, smoothstep(0, -0.25, sunHeight)) *
			exposureScale *
			factor(exposureAt);
		target.sunLight = day.atmosphere.sunIntensity * weather.light;
		target.moonLight = day.atmosphere.moonIntensity * weather.light;
		target.stars = day.atmosphere.stars * starScale;
		if (target.stars > 0) askStars();
		// A turn and its negative are one turn, so the target takes the one nearer to the look's own.
		const turned = day.atmosphere.starTurn;
		let along = 0;
		for (let k = 0; k < 4; k++) along += (turned[k] as number) * (current.starTurn[k] as number);
		const side = along < 0 ? -1 : 1;
		for (let k = 0; k < 4; k++) target.starTurn[k] = (turned[k] as number) * side;
		target.clouds = weather.cloud ?? cloudCoverage;
		targetHours = hours;
	};

	/**
	 * Moves the main light toward its target by the frame's `share`. The light follows its body, the
	 * sun or the moon, along its path. When the other body is to take it, it goes out where it stands
	 * and comes back at the other's place, so no lit light turns from the one to the other.
	 */
	const easeLight = (dt: number, share: number): void => {
		const { dir, color } = current;
		if (source !== nextSource) {
			current.intensity *= Math.exp(-dt / HAND_OVER);
			if (strength() > OUT) return;
			current.intensity = 0;
			source = nextSource;
			for (let k = 0; k < 3; k++) {
				dir[k] = target.dir[k] as number;
				color[k] = target.color[k] as number;
			}
		}
		for (let k = 0; k < 3; k++) {
			dir[k] = blend(dir[k] as number, target.dir[k] as number, share);
			color[k] = blend(color[k] as number, target.color[k] as number, share);
		}
		current.intensity = blend(current.intensity, target.intensity, share);
	};

	/** Eases each value toward its target by the frame's share. */
	const ease = (dt: number): void => {
		const share = 1 - Math.exp(-dt / EASE);
		current.skyIntensity = blend(current.skyIntensity, target.skyIntensity, share);
		current.density = blend(current.density, target.density, share);
		current.glow = blend(current.glow, target.glow, share);
		current.exposure = blend(current.exposure, target.exposure, share);
		current.sunLight = blend(current.sunLight, target.sunLight, share);
		current.moonLight = blend(current.moonLight, target.moonLight, share);
		current.stars = blend(current.stars, target.stars, share);
		current.clouds = blend(current.clouds, target.clouds, share);
		current.lamps = blend(current.lamps, target.lamps, share);
		current.night = blend(current.night, target.night, share);
		// The last trace of night sight goes with a write of its own, since a settled look writes none.
		if (current.night > 0 && current.night <= STILL && !target.night) {
			current.night = 0;
			needsLook = true;
		}
		for (let k = 0; k < 3; k++) {
			current.fog[k] = blend(current.fog[k] as number, target.fog[k] as number, share);
			current.sunPosition[k] = blend(
				current.sunPosition[k] as number,
				target.sunPosition[k] as number,
				share,
			);
			current.moonPosition[k] = blend(
				current.moonPosition[k] as number,
				target.moonPosition[k] as number,
				share,
			);
		}
		for (let k = 0; k < 4; k++)
			current.starTurn[k] = blend(
				current.starTurn[k] as number,
				target.starTurn[k] as number,
				share,
			);
		const [x, y, z, w] = current.starTurn;
		const length = Math.hypot(x, y, z, w) || 1;
		for (let k = 0; k < 4; k++) current.starTurn[k] = (current.starTurn[k] as number) / length;
		easeLight(dt, share);
		// Once every value sits on its target, the frame leaves the look alone: the chase is over and
		// the scene already holds these values to within a step nothing can see.
		still =
			source === nextSource &&
			Math.abs(current.intensity - target.intensity) <= STILL &&
			Math.abs(current.skyIntensity - target.skyIntensity) <= STILL &&
			Math.abs(current.density - target.density) <= STILL * Math.max(1, target.density) &&
			Math.abs(current.glow - target.glow) <= STILL &&
			Math.abs(current.exposure - target.exposure) <= STILL &&
			Math.abs(current.sunLight - target.sunLight) <= STILL &&
			Math.abs(current.moonLight - target.moonLight) <= STILL &&
			Math.abs(current.stars - target.stars) <= STILL &&
			Math.abs(current.clouds - target.clouds) <= STILL &&
			Math.abs(current.lamps - target.lamps) <= STILL &&
			Math.abs(current.night - target.night) <= STILL &&
			near(current.dir, target.dir) &&
			near(current.color, target.color) &&
			near(current.fog, target.fog) &&
			near(current.sunPosition, target.sunPosition) &&
			near(current.moonPosition, target.moonPosition);
	};

	/** Copies the target into the values in use, so the first frame is already right. */
	const snap = (): void => {
		current.intensity = target.intensity;
		current.skyIntensity = target.skyIntensity;
		current.density = target.density;
		current.glow = target.glow;
		current.exposure = target.exposure;
		current.sunLight = target.sunLight;
		current.moonLight = target.moonLight;
		current.stars = target.stars;
		current.clouds = target.clouds;
		current.lamps = target.lamps;
		current.night = target.night;
		for (let k = 0; k < 3; k++) {
			current.dir[k] = target.dir[k] as number;
			current.color[k] = target.color[k] as number;
			current.fog[k] = target.fog[k] as number;
			current.sunPosition[k] = target.sunPosition[k] as number;
			current.moonPosition[k] = target.moonPosition[k] as number;
		}
		for (let k = 0; k < 4; k++) current.starTurn[k] = target.starTurn[k] as number;
		started = true;
		source = nextSource;
		apply();
	};

	/** Writes the eased values into the scene, leaving out each part that is off. */
	const apply = (): void => {
		clouds.time = options.cloudClock ?? time.now;
		const air = look.background.atmosphere;
		air.sunIntensity = current.sunLight;
		air.moonIntensity = current.moonLight;
		air.stars = current.stars * starsShown;
		air.cloudCoverage = current.clouds;
		air.groundAlbedo = source === 'sunPosition' ? options.groundAlbedo : undefined;
		air.time = clouds.time;
		// The sky keeps its own call in every frame: its clouds drift with the time.
		if (shown.sky) {
			look.backgroundOptions.intensity = skyScale * weather.sky;
			scene.setBackground(look.background, look.backgroundOptions);
		}
		// A settled look writes nothing else: every value already sits on its target in the scene.
		const full = needsLook || !still;
		needsLook = false;
		if (!full) return;
		// A map that the GPU has not made yet is left out here, and its arrival writes the look again.
		if (lit() && skyMap) {
			look.environment.intensity = current.skyIntensity * environmentScale;
			scene.setEnvironment(skyMap, look.environment);
		}
		sun.setDirection(...unit(current.dir, travels));
		sun.setColor(current.color);
		sun.setIntensity(strength());
		if (shown.fog) {
			// The fog's color is kept apart from the eased one, since the studio writes its own.
			for (let k = 0; k < 3; k++) fogColor[k] = current.fog[k] as number;
			look.fog.color = options.skyFog ? undefined : fogColor;
			look.fog.density = current.density;
			look.fog.sunGlow = current.glow;
			if (options.fogHeight) look.fog.heightFalloff = options.fogHeight.falloff;
			if (options.fogCurve) look.fog.curve = options.fogCurve;
			writeShafts();
			scene.setFog(look.fog);
		}
		look.post.exposure = current.exposure;
		seeByNight(current.night);
		post.set(look.post);
	};

	/**
	 * Puts the studio's own values in place at once: it is a different background, not an hour. Each
	 * part that is off is left out.
	 */
	const toStudio = (): void => {
		if (shown.sky && roomMap) scene.setBackground(roomMap, look.roomOptions);
		if (lit() && roomMap) {
			look.environment.intensity = 0.55;
			scene.setEnvironment(roomMap, look.environment);
		}
		sun.setDirection(STUDIO_KEY[0], STUDIO_KEY[1], STUDIO_KEY[2]);
		sun.setColor('#fff4e6');
		sun.setIntensity(3);
		if (shown.fog) {
			look.fog.density = options.studioFog ?? STUDIO_FOG_DENSITY;
			if (options.fogHeight) look.fog.heightFalloff = 0;
			if (options.fogCurve) look.fog.curve = 'exponential';
			for (let k = 0; k < 3; k++) fogColor[k] = STUDIO_FOG[k] as number;
			look.fog.color = fogColor;
			writeShafts();
			scene.setFog(look.fog);
		}
		look.post.exposure = 1;
		seeByNight(0);
		post.set(look.post);
	};

	/** Puts the fog's lit part into the look that the frame writes, or takes it out. */
	const writeShafts = (): void => {
		if (shafts && options.volumetric) look.fog.volumetric = options.volumetric;
		else delete look.fog.volumetric;
	};

	/** The hour that the look holds now, for a change that re-aims it. */
	const hourNow = (): number => manualHours ?? (wasAuto ? autoHours : HOURS[mood as FixedMood]);

	/** Takes the sky's map once it is made, and writes the hour's look with it. */
	const skyLanded = (made: Environment): void => {
		skyMap = made;
		if (mood === 'Studio' || !started) return;
		needsLook = true;
		still = false;
		apply();
	};
	/** Takes the room's map once it is made, and writes the studio's look with it. */
	const roomLanded = (made: Environment): void => {
		roomMap = made;
		if (mood === 'Studio') toStudio();
	};
	/** Starts making the room's map the first time the studio needs it, when the stage makes it. */
	const askRoom = (): Promise<Environment> => {
		if (!roomArrives) {
			roomArrives = madeOnUse(room) ? room() : Promise.resolve(room);
			void roomArrives.then(roomLanded);
		}
		return roomArrives;
	};

	const stage: Stage = {
		get mood() {
			return mood;
		},
		get auto() {
			return wasAuto;
		},
		get hours() {
			if (manualHours !== null) return manualHours;
			if (wasAuto) return autoHours;
			return mood === 'Studio' ? 12 : mood === 'Auto' ? autoHours : HOURS[mood];
		},
		get lamps() {
			return mood === 'Studio' ? 1 : current.lamps;
		},
		get airColor() {
			return current.fog;
		},
		get light() {
			const given = mood === 'Studio' ? 0 : strength();
			unit(current.dir, shining.toward, -1);
			for (let k = 0; k < 3; k++) shining.color[k] = (current.color[k] as number) * given;
			return shining;
		},
		get sunToward() {
			return unit(current.sunPosition, sunToward);
		},
		set(next) {
			// Auto carries on from the hour on show, so turning it on never jumps the sky; from the
			// studio it carries on from where it last stood.
			if (next === 'Auto' && mood !== 'Studio' && mood !== 'Auto')
				autoHours = manualHours ?? HOURS[mood as FixedMood];
			mood = next;
			manualHours = null;
			wasAuto = next === 'Auto';
			// A mood change writes the whole look, whatever the eased values say.
			needsLook = true;
			still = false;
			if (next === 'Studio') {
				targetHours = Number.NaN;
				void askRoom();
				toStudio();
				return;
			}
			aimAt(next === 'Auto' ? autoHours : HOURS[next]);
			if (!started) snap();
		},
		setHour(hours) {
			// A slider always posts a number; a stray value is ignored rather than poisoning the hour.
			if (!Number.isFinite(hours)) return;
			manualHours = Math.min(24, Math.max(0, hours));
			wasAuto = false;
			mood = nearestMood(manualHours);
			needsLook = true;
			still = false;
			targetHours = Number.NaN;
			aimAt(manualHours);
			if (!started) snap();
		},
		setWeather(next) {
			weather.fog = next.fog ?? 1;
			weather.cloud = next.cloud;
			weather.light = next.light ?? 1;
			weather.sky = next.sky ?? 1;
			// The studio writes its own backdrop and key light, so the weather waits for the sky.
			if (mood === 'Studio') return;
			needsLook = true;
			still = false;
			targetHours = Number.NaN;
			aimAt(hourNow());
			if (!started) snap();
		},
		update(dt) {
			if (mood === 'Studio') return;
			if (manualHours !== null) {
				if (targetHours !== manualHours) aimAt(manualHours);
			} else if (wasAuto) {
				autoHours = (autoHours + (dt * 24) / (perDay * 60)) % 24;
				aimAt(autoHours);
			} else if (mood !== 'Auto') {
				const hours = HOURS[mood];
				if (targetHours !== hours) aimAt(hours);
			}
			easeStars(dt);
			ease(dt);
			apply();
		},
		async ready() {
			await Promise.all([
				mood === 'Studio' ? askRoom() : skyArrives,
				nightTableArrives,
				starsArrive,
			]);
		},
		setShafts(on) {
			shafts = on && options.volumetric !== undefined;
			// The frame writes the fog every time the look moves, so ask for it now.
			needsLook = true;
			still = false;
			if (mood === 'Studio') toStudio();
			else apply();
		},
		setAerialPerspective(factor) {
			// The sky keeps its own call in every frame, so the new factor reaches it at once.
			(look.background.atmosphere as { aerialPerspective?: number }).aerialPerspective = factor;
			if (mood === 'Studio') toStudio();
			else apply();
		},
		setVolumes(volumes) {
			(look.fog as { volumes?: readonly LocalFogVolumeOptions[] }).volumes = volumes;
			needsLook = true;
			still = false;
			if (mood === 'Studio') toStudio();
			else apply();
		},
		show(part, on) {
			shown[part] = on;
			// A part that is off is written once here, since the frame's writes leave it out.
			if (!shown.sky) scene.setBackground(backdrop);
			if (!lit()) scene.setEnvironment(null);
			if (!shown.fog) scene.setFog(null);
			// A part that comes back is written with the rest, settled or not.
			needsLook = true;
			still = false;
			if (mood === 'Studio') toStudio();
			else apply();
		},
	};
	// A map that the scene handed over still being made writes the look as it arrives: the sky's
	// the hours' look, and the room's the studio's. A held frame waits for `ready`, so it draws the
	// light its mood describes.
	if (arrivesLater(sky)) void sky.then(skyLanded);
	if (arrivesLater(room)) void room.then(roomLanded);
	return stage;
}
