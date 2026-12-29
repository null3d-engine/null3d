// The scene's fog. The core keeps it, and the lit and unlit shaders mix each object's linear color
// toward the fog color, or the sky's, by its straight-line distance from the camera, along a curve.
// The fog can thin with height and glow toward the main directional light. The sky and the
// background take the fog that a surface at the camera's far plane takes, at the share that a scene
// sets with its `background` option. The volumetric fog lights the same fog with the sun and the
// point and spot lights, through their shadows, in a grid that follows the camera's view (D-133).
// Boxes of local mist add their own density and color to that grid (D-546).

import { checkNumber, DEV, type Described } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import {
	FOG_CURVE_EXP2,
	FOG_CURVE_EXPONENTIAL,
	FOG_CURVE_LINEAR,
	FOG_CURVE_NONE,
	FOG_VOLUME_VALUE_MAX,
	FOG_VOLUME_VALUE_STRIDE,
} from '../generated/core';
import { BRIGHTEST, type ColorInput, writeLinearColor } from './color';
import type { CoreMemory } from './memory';

/**
 * How fog thickens with distance. Exponential fog, `'exponential'`, follows light through an even
 * haze. An object at distance d takes the fog color by a factor of 1 - exp(-density × d).
 * Exponential squared fog, `'exp2'`, thickens with the square of the distance:
 * 1 - exp(-(density × d)²). Linear fog, `'linear'`, is clear up to `near` and hides objects from
 * `far`, with a smooth step between them.
 *
 * @category api/environment
 */
export type FogCurve = 'exponential' | 'exp2' | 'linear';

/**
 * Options of `scene.setFog`. Fog measures each object's straight-line distance from the camera, so
 * an object keeps its fog as the camera turns.
 *
 * @category api/environment
 */
export interface FogOptions {
	/**
	 * The fog's color, whose linear components run from 0 to 65504: above 1, the fog is brighter than
	 * white. The fog keeps this color, and its `sunGlow`, under every sky.
	 *
	 * Leave it out and the fog takes the sky's color. While the physical sky of an atmosphere
	 * background draws, that is the clear sky's color in each viewing direction, whose own glow around
	 * the sun takes the place of `sunGlow`. On the Low preset, and with `aerialPerspective: 0`, it is
	 * one color of the same air, two degrees over the horizon. A scene with a plain background color
	 * takes that color, and any other background gives a pale haze.
	 */
	color?: ColorInput;
	/** How the fog thickens with distance. The default is `'exponential'`. */
	curve?: FogCurve;
	/**
	 * How fast exponential and exponential squared fog thicken with distance: 0 or more. At the
	 * default of 0.01, exponential fog hides about two thirds of an object 100 units away.
	 */
	density?: number;
	/** The distance where linear fog starts. The default is 1. */
	near?: number;
	/** The distance from which linear fog hides every object. It must be above `near`. The default is 1000. */
	far?: number;
	/**
	 * The height where the fog has its `density`, or its `near` and `far` distances. Above it, fog
	 * with a `heightFalloff` thins; below it, the fog thickens. The default is 0.
	 */
	height?: number;
	/**
	 * How fast the fog thins with height, 0 or more: its density falls by a factor of e, to about a
	 * third, every 1 / `heightFalloff` units up. The engine adds up the fog along each line of sight,
	 * so a view down into a valley sees thick fog and a view up sees clear air. The default is 0: the
	 * fog is the same at every height.
	 */
	heightFalloff?: number;
	/**
	 * How much of the main directional light the fog scatters toward the camera, 0 or more. Fog
	 * toward that light then glows in the light's color. The default is 0: no glow.
	 */
	sunGlow?: number;
	/**
	 * How tightly the glow gathers around the light's direction, above 0. Higher values make a
	 * smaller glow. The default is 8.
	 */
	sunGlowExponent?: number;
	/**
	 * How much of the fog the background takes, 0 to 1. At 1, the sky and a cube-map background take
	 * the same fog as a surface at the camera's far plane, so a scene's haze carries on over the sky
	 * it meets and the far edge of the land and the sky read as one. The camera's far plane must be
	 * within the fog's reach for the haze to be full. The default is 0: the background takes no fog.
	 */
	background?: number;
	/**
	 * Lights the fog with the main directional light and the point and spot lights, through their
	 * shadows: sun rays through gaps in trees, and glowing cones under lamps and headlights. `true`
	 * takes the default options. While it draws, it replaces `sunGlow` with its own light of the
	 * sun. It needs HDR color, and the quality setting `fogSlices` above 0: on the Low preset the
	 * fog keeps its sun glow. The default is `false`.
	 */
	volumetric?: boolean | FogVolumeOptions;
	/**
	 * Boxes of local mist that add density and their own color to the volumetric fog inside them,
	 * so a scene can put mist in one valley, hollow or doorway while the rest of the air stays
	 * clear. They draw only while `volumetric` draws: with `volumetric` off, or on the Low preset,
	 * they do nothing. A scene sets up to 8. The default is none.
	 */
	volumes?: readonly LocalFogVolumeOptions[];
}

/**
 * One box of local mist in `scene.setFog`'s `volumes`. The fog adds the volume's density inside
 * the box, smooth at its faces, and scatters the scene's light with the volume's color, and the
 * mist dims what lies behind it by its density. The sun's shadows, cloud shade and the point and spot lights shade it as they do the fog around it. The
 * volume joins the volumetric fog's grid, so it draws within the fog's volumetric `distance`.
 *
 * @category api/environment
 */
export interface LocalFogVolumeOptions {
	/** The box's center in world units. The default is `[0, 0, 0]`. */
	center?: readonly [number, number, number];
	/** The box's size along x, y and z in world units, each above 0. */
	size: readonly [number, number, number];
	/** The extra density inside the box, 0 or more, in the fog's density units. */
	density: number;
	/**
	 * The linear color of the light the volume scatters, in any form that `setBackground` takes.
	 * White scatters as much light as the density dims; a tint colors the mist. The default is
	 * white.
	 */
	color?: ColorInput;
	/**
	 * The width in world units over which the density falls smoothly to zero inside the box's
	 * faces, from 0 for a hard edge to half the shortest side. The default is a quarter of the
	 * shortest side.
	 */
	softness?: number;
	/**
	 * How uneven the mist is, from 0 to 1: 0 is even, and higher values vary the density from about
	 * 0.2 to 1.8 times on the noise field. The default is 0.
	 */
	noise?: number;
	/** The noise field's features per world unit, above 0. The default is 0.05. */
	noiseScale?: number;
	/**
	 * How fast the noise field moves in world units per second along x, y and z, toward positive
	 * axes for positive values. The default is `[0, 0, 0]`, so the mist holds still.
	 */
	drift?: readonly [number, number, number];
}

/**
 * Options of the volumetric fog in `scene.setFog`. The fog's `density` and `heightFalloff` say
 * where the air holds fog, so the light falls through the same fog that dims the objects.
 *
 * @category api/environment
 */
export interface FogVolumeOptions {
	/**
	 * How much of the lights' light the fog scatters toward the camera, 0 or more: 1 scatters as
	 * much as the fog's density gives. Raise it for bolder rays inside the
	 * `distance`. Past it, the fog takes an intensity of 1 at most. The default is 1.
	 */
	intensity?: number;
	/**
	 * How much light the fog scatters forward, from -0.95 to 0.95: 0 scatters it evenly in every
	 * direction, and values toward 0.95 gather it around the lights, as haze around a low sun.
	 * The default is 0.6.
	 */
	anisotropy?: number;
	/**
	 * How far along the view the lit fog reaches, above 0. Past it, the fog still scatters the
	 * sun's light, without shadows, and the sky near the horizon takes that light at the fog's
	 * `background` share. A shorter reach gives finer rays near the camera. The default is 100.
	 */
	distance?: number;
}

const DEFAULT_DENSITY = 0.01;
/** three.js's defaults for `Fog`. */
const DEFAULT_NEAR = 1;
const DEFAULT_FAR = 1000;
const DEFAULT_SUN_GLOW_EXPONENT = 8;
const DEFAULT_VOLUME_INTENSITY = 1;
const DEFAULT_ANISOTROPY = 0.6;
const DEFAULT_VOLUME_DISTANCE = 100;
const DEFAULT_NOISE_SCALE = 0.05;
/** A volume's default softness, as a share of its shortest side. */
const DEFAULT_SOFT_SHARE = 0.25;
/** A volume's default center and drift. */
const ORIGIN: readonly [number, number, number] = [0, 0, 0];
/** A volume's default color. */
const WHITE = 0xffffff;
const MAX_VOLUMES = FOG_VOLUME_VALUE_MAX as number;
const VOLUME_STRIDE = FOG_VOLUME_VALUE_STRIDE as number;
/** The strongest anisotropy, which keeps the phase function finite. */
const MAX_ANISOTROPY = 0.95;

const CURVES: Readonly<Record<FogCurve, number>> = {
	exponential: FOG_CURVE_EXPONENTIAL,
	exp2: FOG_CURVE_EXP2,
	linear: FOG_CURVE_LINEAR,
};

/** The place of the fog's first number in the core's call values, after the color. */
const FIRST = 3;
/** The option that gives each of the fog's numbers, in the order that the core takes them. */
const VALUE_NAMES = [
	'density',
	'near',
	'far',
	'height',
	'heightFalloff',
	'sunGlow',
	'sunGlowExponent',
	'background',
] as const;
/** The place after them of the mark of a fog that takes the sky's color. */
const FROM_SKY = FIRST + VALUE_NAMES.length;

const CALL = 'setFog';
const FOG: Described = { describe: () => 'the fog' };

/** Throws E1108 unless `value` is 0 or more. */
function checkNotNegative(name: string, value: number): void {
	if (!(value >= 0))
		throw new EngineError('E1108', `${CALL}() got the ${name} ${value}; it takes 0 or more.`);
}

/**
 * Throws E1108 for an option that three.js's fog or an older call shape uses, an unknown curve, a
 * far distance that is not beyond the near one, or a value below its range, and E1203 for a value
 * that is not finite. Call it inside `if (DEV)`.
 */
function checkFog(fog: FogOptions, values: Float64Array): void {
	if ('type' in fog)
		throw new EngineError(
			'E1108',
			`${CALL}() got a type option. Name the fog's shape with curve: 'exponential', 'exp2' or 'linear'.`,
		);
	if (fog.curve !== undefined && !(fog.curve in CURVES))
		throw new EngineError(
			'E1108',
			`${CALL}() got the curve ${JSON.stringify(fog.curve)}. It takes 'exponential', 'exp2' or 'linear'.`,
		);
	const value = (k: number) => values[FIRST + k] as number;
	for (const [k, name] of VALUE_NAMES.entries()) checkNumber(CALL, name, value(k), FOG);
	const density = value(0);
	const near = value(1);
	const far = value(2);
	const heightFalloff = value(4);
	const sunGlow = value(5);
	const sunGlowExponent = value(6);
	if (!(far > near))
		throw new EngineError(
			'E1108',
			`${CALL}() got the near distance ${near} and the far distance ${far}. The far distance must be above the near one.`,
		);
	checkNotNegative('density', density);
	checkNotNegative('height falloff', heightFalloff);
	checkNotNegative('sun glow', sunGlow);
	if (!(sunGlowExponent > 0))
		throw new EngineError(
			'E1108',
			`${CALL}() got the sun glow exponent ${sunGlowExponent}; it takes a number above 0.`,
		);
	const background = fog.background;
	if (background !== undefined && !(background >= 0 && background <= 1))
		throw new EngineError(
			'E1108',
			`${CALL}() got the background share ${background}; it takes a number from 0 to 1.`,
		);
}

/**
 * Throws E1108 for a volumetric fog option out of its range, and E1203 for a value that is not
 * finite. Call it inside `if (DEV)`.
 */
function checkVolume(
	volume: FogVolumeOptions | undefined,
	intensity: number,
	anisotropy: number,
	distance: number,
): void {
	checkNumber(CALL, 'volumetric.intensity', intensity, FOG);
	checkNumber(CALL, 'volumetric.anisotropy', anisotropy, FOG);
	checkNumber(CALL, 'volumetric.distance', distance, FOG);
	checkNotNegative('volumetric intensity', intensity);
	if (!(Math.abs(anisotropy) <= MAX_ANISOTROPY))
		throw new EngineError(
			'E1108',
			`${CALL}() got the volumetric anisotropy ${anisotropy}; it takes a number from -0.95 to 0.95.`,
		);
	if (!(distance > 0))
		throw new EngineError(
			'E1108',
			`${CALL}() got the volumetric distance ${distance}; it takes a number above 0.`,
		);
	if (volume && 'density' in volume)
		throw new EngineError(
			'E1108',
			`${CALL}() got a density in volumetric. The volumetric fog takes the fog's own density: set density beside color.`,
		);
}

/** Throws E1108 for a local fog volume option out of its range, and E1203 for a non-finite number. */
function checkVolumes(volumes: readonly LocalFogVolumeOptions[] | undefined): void {
	if (volumes === undefined) return;
	if (!Array.isArray(volumes))
		throw new EngineError('E1108', `${CALL}() got volumes that are not an array.`);
	if (volumes.length > MAX_VOLUMES)
		throw new EngineError(
			'E1108',
			`${CALL}() got ${volumes.length} fog volumes; it takes at most ${MAX_VOLUMES}.`,
		);
	const triple = (name: string, i: number, value: unknown): readonly number[] => {
		if (
			!Array.isArray(value) ||
			value.length !== 3 ||
			!value.every((part) => typeof part === 'number' && Number.isFinite(part))
		)
			throw new EngineError(
				'E1108',
				`${CALL}() got ${String(value)} for volume ${i}'s ${name}; it takes three finite numbers.`,
			);
		return value as readonly number[];
	};
	for (const [i, volume] of volumes.entries()) {
		if (typeof volume !== 'object' || volume === null)
			throw new EngineError('E1108', `${CALL}() got volume ${i} that is not an object.`);
		const size = triple('size', i, volume.size);
		if (!size.every((part) => part > 0))
			throw new EngineError(
				'E1108',
				`${CALL}() got the size ${JSON.stringify(size)} for volume ${i}; each side must be above 0.`,
			);
		if (volume.center !== undefined) triple('center', i, volume.center);
		checkNumber(CALL, `volume ${i} density`, volume.density, FOG);
		checkNotNegative(`volume ${i} density`, volume.density);
		const shortest = Math.min(...size);
		const softness = volume.softness ?? shortest * DEFAULT_SOFT_SHARE;
		checkNumber(CALL, `volume ${i} softness`, softness, FOG);
		if (!(softness >= 0 && softness <= shortest / 2))
			throw new EngineError(
				'E1108',
				`${CALL}() got the softness ${softness} for volume ${i}; it takes 0 to half the shortest side, ${shortest / 2}.`,
			);
		const noise = volume.noise ?? 0;
		checkNumber(CALL, `volume ${i} noise`, noise, FOG);
		if (!(noise >= 0 && noise <= 1))
			throw new EngineError(
				'E1108',
				`${CALL}() got the noise ${noise} for volume ${i}; it takes 0 to 1.`,
			);
		const noiseScale = volume.noiseScale ?? DEFAULT_NOISE_SCALE;
		checkNumber(CALL, `volume ${i} noise scale`, noiseScale, FOG);
		if (!(noiseScale > 0))
			throw new EngineError(
				'E1108',
				`${CALL}() got the noise scale ${noiseScale} for volume ${i}; it takes a number above 0.`,
			);
		if (volume.drift !== undefined) triple('drift', i, volume.drift);
	}
}

/**
 * Writes the scene's local fog volumes into the core's block and sends their count. It reads the
 * options where they lie, so it allocates nothing.
 */
function writeVolumes(
	core: CoreMemory,
	volumes: readonly LocalFogVolumeOptions[] | undefined,
): void {
	const count = volumes === undefined ? 0 : Math.min(volumes.length, MAX_VOLUMES);
	if (count === 0) {
		core.glue.setFogVolumes(0);
		return;
	}
	const block = core.fogVolumeValues();
	block[0] = count;
	for (let i = 0; i < count; i++) {
		const volume = (volumes as readonly LocalFogVolumeOptions[])[i] as LocalFogVolumeOptions;
		const at = 1 + i * VOLUME_STRIDE;
		const { center = ORIGIN, size, drift = ORIGIN } = volume;
		block[at] = center[0];
		block[at + 1] = center[1];
		block[at + 2] = center[2];
		block[at + 3] = volume.density;
		block[at + 4] = size[0] / 2;
		block[at + 5] = size[1] / 2;
		block[at + 6] = size[2] / 2;
		block[at + 7] = volume.softness ?? Math.min(size[0], size[1], size[2]) * DEFAULT_SOFT_SHARE;
		writeLinearColor(block, volume.color ?? WHITE, CALL, at + 8, BRIGHTEST);
		block[at + 11] = volume.noise ?? 0;
		block[at + 12] = volume.noiseScale ?? DEFAULT_NOISE_SCALE;
		block[at + 13] = drift[0];
		block[at + 14] = drift[1];
		block[at + 15] = drift[2];
	}
	core.glue.setFogVolumes(count);
}

/**
 * Gives the scene `fog`, or no fog for null, and its volumetric fog. Returns true while the
 * volumetric fog is on. The linear color and the numbers go to the core through its call values,
 * so the call allocates nothing.
 */
export function setSceneFog(core: CoreMemory, fog: FogOptions | null): boolean {
	if (fog === null) {
		core.glue.setFog(FOG_CURVE_NONE);
		const none = core.callValues();
		none[0] = 0;
		none[1] = 0;
		none[2] = 0;
		none[3] = 0;
		core.glue.setFogVolumes(0);
		core.glue.setFogVolume(false);
		return false;
	}
	const values = core.callValues();
	values[FIRST] = fog.density ?? DEFAULT_DENSITY;
	values[FIRST + 1] = fog.near ?? DEFAULT_NEAR;
	values[FIRST + 2] = fog.far ?? DEFAULT_FAR;
	values[FIRST + 3] = fog.height ?? 0;
	values[FIRST + 4] = fog.heightFalloff ?? 0;
	values[FIRST + 5] = fog.sunGlow ?? 0;
	values[FIRST + 6] = fog.sunGlowExponent ?? DEFAULT_SUN_GLOW_EXPONENT;
	values[FIRST + 7] = Math.min(1, Math.max(0, fog.background ?? 0));
	// `volumetric: true` takes every default. Each number of the sketch's own options goes into a
	// local, read only where the object holds it: a read that can give `undefined` boxes a fraction.
	const { volumetric } = fog;
	const volume = volumetric && typeof volumetric === 'object' ? volumetric : undefined;
	const on = volumetric === true || volume !== undefined;
	let intensity = DEFAULT_VOLUME_INTENSITY;
	let anisotropy = DEFAULT_ANISOTROPY;
	let distance = DEFAULT_VOLUME_DISTANCE;
	if (volume !== undefined) {
		if ('intensity' in volume) intensity = volume.intensity ?? intensity;
		if ('anisotropy' in volume) anisotropy = volume.anisotropy ?? anisotropy;
		if ('distance' in volume) distance = volume.distance ?? distance;
	}
	if (DEV) {
		checkFog(fog, values);
		if (on) checkVolume(volume, intensity, anisotropy, distance);
		checkVolumes(fog.volumes);
	}
	const { color } = fog;
	values[FROM_SKY] = color === undefined ? 1 : 0;
	if (color === undefined) {
		values[0] = 0;
		values[1] = 0;
		values[2] = 0;
	} else writeLinearColor(values, color, CALL, 0, BRIGHTEST);
	writeVolumes(core, fog.volumes);
	core.glue.setFog(CURVES[fog.curve ?? 'exponential']);
	// The volumetric fog reads its four numbers from the call values, which setFog has read.
	const density = values[FIRST] as number;
	values[0] = intensity;
	values[1] = anisotropy;
	values[2] = distance;
	values[3] = density;
	core.glue.setFogVolume(on);
	return on;
}
