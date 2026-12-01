// The sky, the sun and the air that every stop shares. One hour drives them, through the engine's
// physical sky and `timeOfDay`: by day the scroll runs from the afternoon to the golden hour, and at
// night from the blue hour to a moonlit night. The hour eases, so a flip of the colour mode turns
// the sky over a second or two instead of cutting.
import { type DirectionalLight, emptyTimeOfDay, type FogOptions, type FogVolumeOptions, type SketchContext, timeOfDay } from '@null3d/engine';
import { lerp } from '../lib/util.ts';
import type { Frame } from './stage.ts';
import { STOP } from './stops.ts';

/** The hour at each stop, by day and at night. The city stop sits in the late afternoon, so its haze stays light. */
const DAY_HOURS = [15.2, 16.25, 16.4, 13, 16.8, 14.5, 16.9, 17.2, 17.7];
const PHYSICAL = { model: 'physical' } as const;
const NIGHT_HOURS = [22.5, 19.6, 21.5, 23, 22, 21, 22.5, 21.5, 22.8];
/**
 * How much of the rain's low mist each stop has, from 0 to 1. The mist is thicker air near the
 * ground that the lamps and the sun light through their shadows: the volumetric fog.
 */
const MIST = [0, 0, 0, 0, 1, 0, 0, 0, 0];
/** The clear air of the city, and the rain's mist at full strength. */
const AIR = { density: 0.00035, heightFalloff: 0.004 };
const RAIN_AIR = { density: 0.005, heightFalloff: 0.045, light: 2.2 };

export interface SkyOptions {
	/**
	 * Lights the clear air with the sun and the point and spot lights, through their shadows, where
	 * the preset draws lit fog, as the street's lamps need. The rain's mist adds to it at its stops.
	 */
	volumetric?: FogVolumeOptions;
}
/** How much brighter each stop is exposed than the sky's hour asks: the presets stop is indoors. */
const EXPOSURE_GAIN = [1, 1, 1, 1, 1, 1, 2.4, 1, 1];

export interface Sky {
	readonly sun: DirectionalLight;
	/** The city's haze. */
	readonly fog: Readonly<FogOptions>;
	/** The hour drawn this frame, from 0 to 24. */
	readonly hour: number;
	/**
	 * Turns the lit fog on from now on. It stays off until then, which keeps its pipelines out of
	 * the first frame. It turns on with its light at nothing, so a warm-up can build its pipelines
	 * before it shows.
	 */
	letAirIn(): void;
	/** `air`, from 0 to 1, fades the lit fog's light in once it is on. */
	update(frame: Frame, air: number): void;
}

export async function createSky(ctx: SketchContext, options: SkyOptions = {}): Promise<Sky> {
	const { scene, assets, post } = ctx;
	const day = emptyTimeOfDay();
	let hour = hourFor(null, 1);
	timeOfDay(hour, PHYSICAL, day);
	const atmosphere = { ...day.atmosphere, aerialPerspective: 1, metersPerUnit: 1, cloudCoverage: 0.35, time: 0 };
	const background = { atmosphere };
	scene.setBackground(background);
	scene.setEnvironment(await assets.skyEnvironment(), { intensity: 1 });
	const sun = scene.createDirectionalLight({ ...day.light, castShadows: true });
	const base = options.volumetric?.intensity ?? 0;
	const lit: FogVolumeOptions = { anisotropy: 0.55, distance: 110, ...options.volumetric, intensity: base };
	const fog: FogOptions = { color: [day.fog.color[0], day.fog.color[1], day.fog.color[2]], density: AIR.density, heightFalloff: AIR.heightFalloff, height: 0, background: 0.6, volumetric: false };
	scene.setFog(fog);
	const look = { exposure: day.exposure };
	post.set(look);
	let airIn = false;

	return {
		sun,
		fog,
		get hour() {
			return hour;
		},
		letAirIn() {
			airIn = true;
			lit.intensity = 0;
			if (base > 0) fog.volumetric = lit;
			scene.setFog(fog);
		},
		update(frame, air) {
			const target = hourFor(frame.presence, frame.day);
			// Close nine tenths of the gap in a second, at any frame rate.
			hour += (target - hour) * (frame.reducedMotion ? 1 : 1 - 0.1 ** frame.dt);
			timeOfDay(hour, PHYSICAL, day);
			Object.assign(atmosphere, day.atmosphere);
			atmosphere.time = frame.t;
			scene.setBackground(background);
			sun.setDirection(day.light.direction[0], day.light.direction[1], day.light.direction[2]);
			sun.setColor(day.light.color);
			sun.setIntensity(day.light.intensity);
			look.exposure = day.exposure * gainFor(frame.presence);
			post.set(look);
			let mist = 0;
			for (let i = 0; i < MIST.length; i++) mist += frame.presence[i] * MIST[i];
			// By day the rain has eased, and the sun would light thick mist white, so it thins.
			const lift = lerp(1, 0.4, frame.day);
			fog.color = day.fog.color;
			// Daylight thins the clear air a little, so the city reads through it.
			fog.density = lerp(AIR.density, RAIN_AIR.density, mist * lift) * lerp(0.7, 1, 1 - frame.day);
			fog.heightFalloff = lerp(AIR.heightFalloff, RAIN_AIR.heightFalloff, mist);
			const rain = RAIN_AIR.light * mist * lift;
			lit.intensity = base * air + rain;
			fog.volumetric = airIn && (base > 0 || rain > 0.002) ? lit : false;
			scene.setFog(fog);
		},
	};
}

/** The hour the stops' presence asks for, blended between the night and day columns. */
function hourFor(presence: Float32Array | null, day: number): number {
	let d = 0;
	let n = 0;
	if (!presence) return day * DAY_HOURS[STOP.hero] + (1 - day) * NIGHT_HOURS[STOP.hero];
	for (let i = 0; i < presence.length; i++) {
		d += presence[i] * DAY_HOURS[i];
		n += presence[i] * NIGHT_HOURS[i];
	}
	return day * d + (1 - day) * n;
}

/** The exposure's gain that the stops' presence asks for, blended in stops of light. */
function gainFor(presence: Float32Array): number {
	let log = 0;
	for (let i = 0; i < presence.length; i++) log += presence[i] * Math.log(EXPOSURE_GAIN[i]);
	return Math.exp(log);
}
