// Backgrounds that the camera shows behind every object, past the background color: a texture, an
// environment, a cube map, three.js's sky, or the physical sky. `scene.setBackground` writes the background's values
// into a block of the core's memory, as the environment's values go, so a sketch can turn a cube
// map or move the sky's sun and clouds every frame with no allocation.

import { DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import {
	BACKGROUND_KIND_ATMOSPHERE,
	BACKGROUND_KIND_CUBEMAP,
	BACKGROUND_KIND_ENVIRONMENT,
	BACKGROUND_KIND_NONE,
	BACKGROUND_KIND_SKY,
	BACKGROUND_KIND_TEXTURE,
	BACKGROUND_VALUE_AERIAL_PERSPECTIVE,
	BACKGROUND_VALUE_ALTITUDE,
	BACKGROUND_VALUE_BLUR,
	BACKGROUND_VALUE_CLOUD_BOIL,
	BACKGROUND_VALUE_CLOUD_COVERAGE,
	BACKGROUND_VALUE_CLOUD_DEFINITION,
	BACKGROUND_VALUE_CLOUD_DENSITY,
	BACKGROUND_VALUE_CLOUD_ELEVATION,
	BACKGROUND_VALUE_CLOUD_GROWTH,
	BACKGROUND_VALUE_CLOUD_LAYER_COUNT,
	BACKGROUND_VALUE_CLOUD_LAYERED,
	BACKGROUND_VALUE_CLOUD_LAYERS,
	BACKGROUND_VALUE_CLOUD_SCALE,
	BACKGROUND_VALUE_CLOUD_SEED,
	BACKGROUND_VALUE_CLOUD_SPEED,
	BACKGROUND_VALUE_CLOUD_VARIETY,
	BACKGROUND_VALUE_CLOUD_WIND,
	BACKGROUND_VALUE_CLOUD_WIND_DIRECTION,
	BACKGROUND_VALUE_CLOUD_WIND_OFFSET,
	BACKGROUND_VALUE_COUNT,
	BACKGROUND_VALUE_GROUND_ALBEDO,
	BACKGROUND_VALUE_HAZE,
	BACKGROUND_VALUE_INTENSITY,
	BACKGROUND_VALUE_METERS_PER_UNIT,
	BACKGROUND_VALUE_MIE_COEFFICIENT,
	BACKGROUND_VALUE_MIE_DIRECTIONAL_G,
	BACKGROUND_VALUE_MOON_INTENSITY,
	BACKGROUND_VALUE_MOON_POSITION,
	BACKGROUND_VALUE_OZONE,
	BACKGROUND_VALUE_RAYLEIGH,
	BACKGROUND_VALUE_ROTATION,
	BACKGROUND_VALUE_SECOND_SKY_WEIGHT,
	BACKGROUND_VALUE_SECOND_SUN_POSITION,
	BACKGROUND_VALUE_SHADE,
	BACKGROUND_VALUE_STAR_TURN,
	BACKGROUND_VALUE_STARS,
	BACKGROUND_VALUE_SUN_DISC,
	BACKGROUND_VALUE_SUN_INTENSITY,
	BACKGROUND_VALUE_SUN_POSITION,
	BACKGROUND_VALUE_TIME,
	BACKGROUND_VALUE_TURBIDITY,
	CLOUD_LAYER_VALUE_BASE,
	CLOUD_LAYER_VALUE_COUNT,
	CLOUD_LAYER_VALUE_COVERAGE,
	CLOUD_LAYER_VALUE_DENSITY,
	CLOUD_LAYER_VALUE_KIND,
	CLOUD_LAYER_VALUE_LIFETIME,
	CLOUD_LAYER_VALUE_MOST,
	CLOUD_LAYER_VALUE_OPACITY,
	CLOUD_LAYER_VALUE_SIZE,
	CLOUD_LAYER_VALUE_THICKNESS,
	CLOUD_LAYER_VALUE_TOP,
	CLOUD_LAYER_VALUE_TOWERS,
} from '../generated/core';
import type { ShaderVariants } from '../generated/shaders';
import { SkyLight } from '../shared/slot';
import { Environment } from './environment';
import type { FeatureDescription } from './features';
import type { CoreMemory, ViewHolder } from './memory';
import type { CompiledWgsl } from './resources';
import { ShaderPreloads } from './shader-preloads';
import type { ShaderTemplates } from './shader-templates';
import type { StarMap } from './star-map';
import { Texture } from './textures';

/**
 * A cube map of six images, which `assets.loadCubemap` loads, for a sky box behind every object:
 * `scene.setBackground(cubemap)`. The engine reads the faces as seen from inside the cube, mirrored
 * across x. It does not light the scene: light comes from an environment.
 *
 * @category api/assets
 */
export class Cubemap {
	/** @internal */
	constructor(
		/** @internal The cube texture of the six faces. */
		readonly texture: Texture,
		/** The width of each face, in texels. */
		readonly size: number,
	) {}

	/** The GPU bytes of its faces. */
	get bytes(): number {
		return this.texture.bytes;
	}

	/**
	 * Frees the faces' GPU memory. If `scene.setBackground` named the cube map last, the view shows
	 * the background color from then on. Passing it to `scene.setBackground` afterwards, or
	 * destroying it again, throws E1101.
	 */
	destroy(): void {
		this.texture.destroy();
	}
}

/**
 * The settings of the analytic sky, the Preetham daylight model with a sun disc and drifting
 * clouds. A call that leaves a setting out takes its default.
 *
 * @category api/environment
 */
export interface SkyOptions {
	/**
	 * A point toward the sun. Its direction places the sun. A point far below the horizon, hundreds
	 * of thousands of units down, also dims the sky. The default is the sun 2 degrees above the
	 * horizon toward -Z: `[0, 0.0349, -0.9994]`.
	 */
	sunPosition?: readonly [number, number, number];
	/** The haze in the air, 0 or more. The default is 2. */
	turbidity?: number;
	/** The scattering by the air's molecules, which makes the sky blue, 0 or more. The default is 1. */
	rayleigh?: number;
	/** The scattering by haze, 0 or more. The default is 0.005. */
	mieCoefficient?: number;
	/** How much the haze scatters toward the sun, from 0 to 1 (below 1). The default is 0.8. */
	mieDirectionalG?: number;
	/** The share of the sky that clouds cover, from 0 to 1. 0 draws no clouds. The default is 0.4. */
	cloudCoverage?: number;
	/** How solid the clouds are, 0 or more. The default is 0.4. */
	cloudDensity?: number;
	/** The height of the clouds, from 0 to 1: higher clouds look smaller. The default is 0.5. */
	cloudElevation?: number;
	/** The size of the clouds' pattern, more than 0: larger values make smaller clouds. The default is 0.0002. */
	cloudScale?: number;
	/** How fast the clouds drift as `time` grows. The default is 0.00002. */
	cloudSpeed?: number;
	/**
	 * The time in seconds that moves the clouds, such as the sketch's `time`. The default is 0, so
	 * the clouds stand still until a sketch sets it.
	 */
	time?: number;
	/** Whether the sky shows the sun's disc. The default is true. */
	showSunDisc?: boolean;
	/**
	 * A point toward the sun of a second sky, which adds its light to this sky's at
	 * `secondSkyWeight`, with the same air and clouds. `timeOfDay` fades the moon's sky in over
	 * the sunset's sky with it. The default is straight up.
	 */
	secondSunPosition?: readonly [number, number, number];
	/**
	 * The weight of the second sky's light beside this sky's, 0 or more. Both then take the
	 * background's `intensity`. The default is 0, no second sky, which costs nothing.
	 */
	secondSkyWeight?: number;
}

/**
 * The analytic sky as a background: `scene.setBackground({ sky: { sunPosition } })`.
 *
 * @category api/environment
 */
export interface SkyBackground {
	/** The sky's settings. */
	sky: SkyOptions;
}

/**
 * The kinds of cloud layer. Each kind sets the shape of a layer's body and the defaults of its
 * other options.
 *
 * - `stratus`: a low, even sheet with soft lumps.
 * - `stratocumulus`: a low layer of rounded lumps.
 * - `cumulus`: heaped clouds with flat bases, from which towers rise.
 * - `cumulonimbus`: storm towers that spread into anvils as they age.
 * - `altocumulus`: a middle layer of small puffs.
 * - `cirrus`: a high, thin sheet of streaks, which takes no thickness.
 *
 * @category api/environment
 */
export type CloudKind =
	| 'stratus'
	| 'stratocumulus'
	| 'cumulus'
	| 'cumulonimbus'
	| 'altocumulus'
	| 'cirrus';

/**
 * One layer of the physical sky's layered clouds. Heights are in meters above the ground, the
 * same ground as `altitude`. A layer that leaves an option out takes its kind's default.
 *
 * @category api/environment
 */
export interface CloudLayer {
	/** The kind of cloud. The default is `'cumulus'`. */
	kind?: CloudKind;
	/**
	 * The height of the layer's base, from 0 to 15,000 meters. The defaults: stratus 400,
	 * stratocumulus 1,000, cumulus and cumulonimbus 1,200, altocumulus 4,500, cirrus 9,000.
	 */
	base?: number;
	/**
	 * The depth of the layer's body above its base, from 0 to 3,000 meters. Towers rise above it.
	 * The defaults: stratus 300, stratocumulus 500, cumulus 700, cumulonimbus 1,000, altocumulus
	 * 600. Cirrus is a sheet and takes no thickness.
	 */
	thickness?: number;
	/** The share of the sky that the layer covers, from 0 to 1. 0 removes the layer. The default is 0.5. */
	coverage?: number;
	/** How dense the clouds are, from 0 to 4: 1 stops about 5% of the light in each meter. The default is 1. */
	density?: number;
	/**
	 * The width of the layer's main features, from 200 to 50,000 meters. The defaults: stratus
	 * 6,000, stratocumulus 1,500, cumulus 2,500, cumulonimbus 15,000, altocumulus 800, cirrus 6,000.
	 */
	size?: number;
	/**
	 * The share of the places for towers that hold one, from 0 to 1. A tower's surface breaks into
	 * lobes as it grows and fades. The defaults: cumulus 0.3, cumulonimbus 1, the other kinds 0.
	 */
	towers?: number;
	/**
	 * The height of the tallest tops, from 0 to 15,000 meters. A top below the body's top raises
	 * no tower. The defaults: cumulus 4,500, cumulonimbus 11,000, the other kinds the body's top.
	 */
	top?: number;
	/**
	 * A tower's average life, from 60 to 14,400 seconds of `time`: it grows, stands, frays and
	 * is replaced by another. The defaults: cumulonimbus 5,400, the other kinds 1,500.
	 */
	lifetime?: number;
	/** The opacity of a cirrus sheet, from 0 to 1. The defaults: cirrus 0.5, the other kinds 1. */
	opacity?: number;
}

/**
 * The physical sky's layered clouds: up to four layers at real heights, which the camera can see
 * from below, from inside or from above. They draw in place of the clouds of the five flat cloud
 * keys, and cost more GPU time. A call that leaves an option out takes its default.
 *
 * @category api/environment
 */
export interface CloudLayers {
	/** The layers, at most four. An empty list draws no clouds. The default is one cumulus layer. */
	layers?: readonly CloudLayer[];
	/**
	 * The wind's speed near the ground, from 0 to 100 meters a second. Higher layers drift faster,
	 * up to twice as fast at 10 km. The default is 5.
	 */
	wind?: number;
	/** The direction that the wind blows toward, from 0 to 360 degrees: 0 toward -Z, 90 toward +X. The default is 90. */
	windDirection?: number;
	/**
	 * How far along the wind's direction the pattern has already moved, in metres, from
	 * -1,000,000,000 to 1,000,000,000. A scene that sets the wind's speed as the player changes it
	 * integrates this distance itself, so the pattern never jumps when the speed changes. The
	 * wind's speed carries it on from there. The default is 0.
	 */
	windOffset?: number;
	/** How fast the clouds' fine detail churns, apart from the drift, from 0 to 4. The default is 1. */
	boil?: number;
	/** The factor on the towers' clock, from 0 to 4: 0 holds each tower still. The default is 1. */
	growth?: number;
	/**
	 * How far the towers differ from each other, and how often neighbouring towers grow together
	 * into one heaped mass, from 0 to 1. At 0 every tower is alike and none joins; at 1 the widest
	 * spread, with three quarters of the cells joining their cluster. The default is 0.6.
	 */
	variety?: number;
	/**
	 * How solid the clouds look, from 0 to 1: 0 draws a soft edge that sprays as the detail moves,
	 * and 1 a crisp, solid edge. The default is 0.5.
	 */
	definition?: number;
	/** A whole number from 0 to 4,095 that places the pattern and the towers. The default is 0. */
	seed?: number;
}

/**
 * The settings of the physical sky: the earth's air, with Rayleigh and Mie scattering and ozone,
 * lit by the sun and the moon. The same air hazes distant objects (aerial perspective). A call
 * that leaves a setting out takes its default.
 *
 * @category api/environment
 */
export interface AtmosphereOptions {
	/**
	 * A point toward the sun. Its direction places the sun. The default is 20 degrees above the
	 * horizon toward -Z: `[0, 0.342, -0.94]`.
	 */
	sunPosition?: readonly [number, number, number];
	/**
	 * The sun's light above the air, in the units of a directional light's intensity, 0 or more.
	 * The air dims it on its way down, more as the sun sinks. The default is 3.6, which gives a
	 * high sun's light about 3.2 at the ground.
	 */
	sunIntensity?: number;
	/** Whether the sky shows the sun's disc. The default is true. */
	showSunDisc?: boolean;
	/** The factor of the scattering by the air's molecules, which makes the sky blue, 0 or more. The default is 1, the earth's. */
	rayleigh?: number;
	/** The factor of the haze in the air (Mie scattering), which whitens the sky and glows around the sun, 0 or more. The default is 1. */
	haze?: number;
	/** The factor of ozone, which keeps the twilight sky blue, 0 or more. The default is 1. */
	ozone?: number;
	/** How much the haze scatters toward the light, from 0 to 1 (below 1). The default is 0.8. */
	mieDirectionalG?: number;
	/** The share of light that the ground below the horizon reflects, from 0 to 1. The default is 0.3. */
	groundAlbedo?: number;
	/** The height of the scene's y = 0 above the ground, in meters, 0 or more. The default is 0. */
	altitude?: number;
	/** The meters in one unit of the scene, more than 0. The default is 1. */
	metersPerUnit?: number;
	/**
	 * The factor of the haze between the camera and each object, 0 or more: 0 for none, 1 for the
	 * real air. A larger value makes a small scene look as large as a landscape. The default is 1.
	 */
	aerialPerspective?: number;
	/** The share of the sky that clouds cover, from 0 to 1. 0 draws no clouds. The default is 0.4. */
	cloudCoverage?: number;
	/** How solid the clouds are, 0 or more. The default is 0.4. */
	cloudDensity?: number;
	/** The height of the clouds, from 0 to 1: higher clouds look smaller. The default is 0.5. */
	cloudElevation?: number;
	/** The size of the clouds' pattern, more than 0: larger values make smaller clouds. The default is 0.0002. */
	cloudScale?: number;
	/** How fast the clouds drift as `time` grows. The default is 0.00002. */
	cloudSpeed?: number;
	/**
	 * The time in seconds that moves the clouds, such as the sketch's `time`. The default is 0, so
	 * the clouds stand still until a sketch sets it.
	 */
	time?: number;
	/** A point toward the moon. The default is straight up. */
	moonPosition?: readonly [number, number, number];
	/**
	 * The moon's light above the air, 0 or more. It lights the air as the sun does, and the sky
	 * shows its disc, lit from the sun's side. The default is 0, no moon.
	 */
	moonIntensity?: number;
	/** The stars' brightness, 0 or more. They show where the sky is dark. The default is 0, no stars. */
	stars?: number;
	/**
	 * A map of the real stars from `assets.starMapFromData`, with their true places, brightness and
	 * colors, which the sky draws in place of the stars it scatters itself. `stars` is the
	 * brightness of both. The first map downloads a shader of its own. The default is none.
	 */
	starMap?: StarMap;
	/**
	 * The turn of the star map, as the quaternion that takes the sky's own directions into the
	 * scene: x points at the March equinox and z at the sky's north pole. `timeOfDay` gives the turn
	 * that goes with its sun and moon, as `atmosphere.starTurn`. The default is `[0, 0, 0, 1]`.
	 */
	starTurn?: readonly [number, number, number, number];
	/**
	 * Layered volumetric clouds at real heights, in place of the clouds of `cloudCoverage`,
	 * `cloudDensity`, `cloudElevation`, `cloudScale` and `cloudSpeed`, which the sky does not read
	 * while this is set. `time` moves both kinds. The default is none, the clouds of those five keys.
	 */
	clouds?: CloudLayers;
}

/**
 * The physical sky as a background: `scene.setBackground({ atmosphere: { sunPosition } })`.
 *
 * @category api/environment
 */
export interface AtmosphereBackground {
	/** The physical sky's settings. */
	atmosphere: AtmosphereOptions;
}

/**
 * The options of `scene.setBackground` for a texture, an environment, a cube map or the sky. A
 * call that leaves an option out takes its default.
 *
 * @category api/environment
 */
export interface BackgroundOptions {
	/** The factor of the background's light, 0 or more. The default is 1. */
	intensity?: number;
	/**
	 * How much an environment blurs, from 0 (sharp) to 1. It reads the environment's light at that
	 * roughness, so a blurred background costs no more than a sharp one. Only environments blur.
	 * The default is 0.
	 */
	blur?: number;
	/**
	 * The turn of a cube map or an environment about the scene, as Euler angles in radians in the
	 * order X, Y, Z. The default is `[0, 0, 0]`.
	 */
	rotation?: readonly [number, number, number];
}

/** The sky's defaults: three.js's `Sky` uniforms, and the sun of its example. */
const SKY_DEFAULTS = {
	sunPosition: [0, 0.0349, -0.9994],
	turbidity: 2,
	rayleigh: 1,
	mieCoefficient: 0.005,
	mieDirectionalG: 0.8,
	cloudCoverage: 0.4,
	cloudDensity: 0.4,
	cloudElevation: 0.5,
	cloudScale: 0.0002,
	cloudSpeed: 0.00002,
	time: 0,
	secondSunPosition: [0, 1, 0],
	secondSkyWeight: 0,
} as const;

/** The sky's settings that take one number. */
type SkyNumber = Exclude<keyof SkyOptions, 'sunPosition' | 'showSunDisc' | 'secondSunPosition'>;

/** The lowest value of each of the sky's numbers, and the highest where it has one. */
const SKY_RANGES: Readonly<Record<SkyNumber, readonly [number, number]>> = {
	turbidity: [0, Number.POSITIVE_INFINITY],
	rayleigh: [0, Number.POSITIVE_INFINITY],
	mieCoefficient: [0, Number.POSITIVE_INFINITY],
	mieDirectionalG: [0, 0.9999],
	cloudCoverage: [0, 1],
	cloudDensity: [0, Number.POSITIVE_INFINITY],
	cloudElevation: [0, 1],
	cloudScale: [Number.MIN_VALUE, Number.POSITIVE_INFINITY],
	cloudSpeed: [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY],
	time: [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY],
	secondSkyWeight: [0, Number.POSITIVE_INFINITY],
};

/** The physical sky's defaults. */
const ATMOSPHERE_DEFAULTS = {
	sunPosition: [0, 0.342, -0.94],
	sunIntensity: 3.6,
	rayleigh: 1,
	haze: 1,
	ozone: 1,
	mieDirectionalG: 0.8,
	groundAlbedo: 0.3,
	altitude: 0,
	metersPerUnit: 1,
	aerialPerspective: 1,
	moonPosition: [0, 1, 0],
	moonIntensity: 0,
	stars: 0,
	starTurn: [0, 0, 0, 1],
} as const;

/** The physical sky's settings that take one number. */
type AtmosphereNumber = Exclude<
	keyof AtmosphereOptions,
	'sunPosition' | 'showSunDisc' | 'moonPosition' | 'clouds' | 'starMap' | 'starTurn'
>;

/** The kinds of cloud layer, in the order of the core's kind numbers. */
const CLOUD_KINDS: readonly CloudKind[] = [
	'stratus',
	'stratocumulus',
	'cumulus',
	'cumulonimbus',
	'altocumulus',
	'cirrus',
];

/**
 * Each kind's defaults, in the order of `CLOUD_KINDS`: base, thickness, size, towers, top (0 for
 * the body's top), lifetime and opacity.
 */
const CLOUD_KIND_DEFAULTS: readonly (readonly number[])[] = [
	[400, 300, 6000, 0, 0, 1500, 1],
	[1000, 500, 1500, 0, 0, 1500, 1],
	[1200, 700, 2500, 0.3, 4500, 1500, 1],
	[1200, 1000, 15000, 1, 11000, 5400, 1],
	[4500, 600, 800, 0, 0, 1500, 1],
	[9000, 0, 6000, 0, 0, 1500, 0.5],
];

/** The layered clouds' defaults. */
const CLOUD_DEFAULTS = {
	wind: 5,
	windDirection: 90,
	windOffset: 0,
	boil: 1,
	growth: 1,
	variety: 0.6,
	definition: 0.5,
	seed: 0,
} as const;

/** The one cumulus layer that layered clouds without a list of layers draw. */
const DEFAULT_LAYERS: readonly CloudLayer[] = [{}];

/** The range of each of a layer's numbers. */
const CLOUD_LAYER_RANGES: Readonly<
	Record<Exclude<keyof CloudLayer, 'kind'>, readonly [number, number]>
> = {
	base: [0, 15000],
	thickness: [0, 3000],
	coverage: [0, 1],
	density: [0, 4],
	size: [200, 50000],
	towers: [0, 1],
	top: [0, 15000],
	lifetime: [60, 14400],
	opacity: [0, 1],
};

/** The range of each of the layered clouds' numbers. */
const CLOUD_RANGES: Readonly<
	Record<Exclude<keyof CloudLayers, 'layers'>, readonly [number, number]>
> = {
	wind: [0, 100],
	windDirection: [0, 360],
	windOffset: [-1_000_000_000, 1_000_000_000],
	boil: [0, 4],
	growth: [0, 4],
	variety: [0, 1],
	definition: [0, 1],
	seed: [0, 4095],
};

/** The lowest value of each of the physical sky's numbers, and the highest where it has one. */
const ATMOSPHERE_RANGES: Readonly<Record<AtmosphereNumber, readonly [number, number]>> = {
	sunIntensity: [0, Number.POSITIVE_INFINITY],
	rayleigh: [0, Number.POSITIVE_INFINITY],
	haze: [0, Number.POSITIVE_INFINITY],
	ozone: [0, Number.POSITIVE_INFINITY],
	mieDirectionalG: [0, 0.9999],
	groundAlbedo: [0, 1],
	altitude: [0, Number.POSITIVE_INFINITY],
	metersPerUnit: [Number.MIN_VALUE, Number.POSITIVE_INFINITY],
	aerialPerspective: [0, Number.POSITIVE_INFINITY],
	cloudCoverage: SKY_RANGES.cloudCoverage,
	cloudDensity: SKY_RANGES.cloudDensity,
	cloudElevation: SKY_RANGES.cloudElevation,
	cloudScale: SKY_RANGES.cloudScale,
	cloudSpeed: SKY_RANGES.cloudSpeed,
	time: SKY_RANGES.time,
	moonIntensity: [0, Number.POSITIVE_INFINITY],
	stars: [0, Number.POSITIVE_INFINITY],
};

/**
 * What `scene.setBackground` draws behind every object in place of a plain color: a texture, an
 * environment, a cube map, the analytic sky or the physical sky.
 *
 * @category api/environment
 */
export type BackgroundSource =
	| Texture
	| Environment
	| Cubemap
	| SkyBackground
	| AtmosphereBackground;

/**
 * The values of a sky layer that `scene.setSkyLayer` takes, and that a later call changes: its
 * opacity, the share of the sun that it hides, and how often the sky's environment map captures it.
 * A value that a later call leaves out keeps its own.
 *
 * @category api/environment
 */
export interface SkyLayerValues {
	/** How much of the layer's color draws, from 0 for none to 1 for all of it. The default is 1. */
	readonly opacity?: number;
	/**
	 * How much of the sun the layer hides, from 0 for none to 1 for all of it. The core sky dims
	 * its disc and glow by the rest, and the layer reads the share to dim its own. The default is
	 * 0.
	 */
	readonly sun?: number;
	/**
	 * How often, in seconds, the sky's environment map captures a layer that its own clock moves:
	 * a second by default. The map lights reflections and the diffuse light of the sky from what it
	 * holds, so a layer that drifts needs the map to follow it. Give 0 for a layer that stands
	 * still: its map then fills only when the sky or the layer's values change. A shorter time
	 * follows a faster layer at a higher cost, one fill of the map spread over a few frames.
	 */
	readonly refresh?: number;
}

/**
 * Options of `scene.setSkyLayer`: the layer's WGSL, compiled by the null3D Vite plugin, and its
 * first values.
 *
 * @category api/environment
 */
export interface SkyLayerOptions extends SkyLayerValues {
	/**
	 * The layer's WGSL, which declares `fn skyLayer(input: SkyLayerInput) -> SkyLayer`. It draws
	 * over the background, under every object, on every GPU path. `SkyLayerInput` gives the
	 * fragment's direction, the core sky's cloud settings, the sketch time and the share of the sun
	 * that the layer hides.
	 */
	readonly wgsl: CompiledWgsl;
}

/**
 * A sky layer that `scene.setSkyLayer` installed over the background. `set` changes its values,
 * and `scene.clearSkyLayer` removes it.
 *
 * @category api/environment
 */
export interface SkyLayer {
	/** Changes the layer's opacity, the share of the sun that it hides, or both. */
	set(values: SkyLayerValues): void;
}

const CALL = 'setBackground';

/** @internal The scene's sky layer, from its compiled WGSL to the core. */
export class SceneSkyLayer implements SkyLayer {
	/** The render pipeline template of the layer's shader, which the draw thread builds, or 0. */
	private template = 0;
	/**
	 * The template of the same WGSL built into the shader that fills the sky's environment map, or
	 * 0. The map's reflections and its light then hold the layer too.
	 */
	private mapTemplate = 0;
	private opacity = 1;
	private sun = 0;
	private refresh = 1;

	constructor(
		private readonly core: CoreMemory,
		private readonly templates: ShaderTemplates,
	) {}

	/**
	 * Installs a layer over the background, or replaces the one there. The description names the
	 * feature and must record at the background point, as a draw, provide the sky, draw in the main
	 * view, the scene passes and the reflections, and read and write no scene resource. Throws E1223
	 * for such a description that it cannot place, E1215 for WGSL that the plugin did not compile as
	 * a sky layer, and the checks of `set` for its values.
	 */
	install(description: FeatureDescription, options: SkyLayerOptions, call: string): void {
		checkSkyLayer(description, call);
		if (DEV && (typeof options !== 'object' || options === null))
			throw new EngineError(
				'E1213',
				`${call}() got ${String(options)}, which is not an object of a sky layer's options. Give { wgsl }, with WGSL that declares fn skyLayer(input: SkyLayerInput) -> SkyLayer.`,
			);
		const compiled = compiledSkyLayer(options.wgsl, call);
		const { opacity, sun, refresh } = options;
		if (DEV) checkLayerValues({ opacity, sun, refresh }, call);
		this.template = this.templates.of(compiled, () => [
			{
				kind: 'skyLayer',
				variants: compiled.variants,
				locations: [],
				textures: 0,
			},
			{
				kind: 'skyLayerMap',
				variants: compiled.map,
				locations: [],
				textures: 0,
			},
		]);
		this.mapTemplate = this.template + 1;
		this.opacity = opacity ?? 1;
		this.sun = sun ?? 0;
		this.refresh = refresh ?? 1;
		this.send(call);
	}

	/** Changes the layer's values. Throws E1101 while no layer is installed. */
	set(values: SkyLayerValues): void {
		const call = 'SkyLayer.set';
		if (DEV) {
			checkLayerLive(this.template, call);
			checkLayerValues(values, call);
		}
		this.opacity = values.opacity ?? this.opacity;
		this.sun = values.sun ?? this.sun;
		this.refresh = values.refresh ?? this.refresh;
		this.send(call);
	}

	/** Removes the layer from the next frame on. */
	clear(): void {
		if (this.template === 0) return;
		this.template = 0;
		this.mapTemplate = 0;
		this.core.check(
			this.core.glue.setSkyLayer(0, 0, 0, 1, 0, SkyLight),
			'clearSkyLayer',
			undefined,
			true,
		);
	}

	/** Writes the layer's templates and values into the core, which the next frame draws. */
	private send(call: string): void {
		const { core } = this;
		core.check(
			core.glue.setSkyLayer(
				this.template,
				this.mapTemplate,
				this.sun,
				this.opacity,
				this.refresh,
				SkyLight,
			),
			call,
			undefined,
			true,
		);
	}
}

/** Throws E1101 unless a layer is installed. Call it inside `if (DEV)`. */
function checkLayerLive(template: number, call: string): void {
	if (template === 0)
		throw new EngineError(
			'E1101',
			`${call}() ran on a sky layer that scene.clearSkyLayer() removed. Install another with scene.setSkyLayer().`,
		);
}

/** The views that a sky layer draws in, which its description must name. */
const SKY_LAYER_VIEWS = ['main', 'scenePass', 'reflection'] as const;

/**
 * Throws E1223 unless the description places a sky layer: the background point, as a draw, with the
 * sky slot and the three views that the engine draws it in, and no reads or writes, because the
 * layer's function reads its own input and returns its color, and it touches no scene resource.
 */
function checkSkyLayer(description: FeatureDescription, call: string): void {
	if (typeof description !== 'object' || description === null)
		throw new EngineError(
			'E1223',
			`${call}() got ${String(description)}, which is not a feature description. Give defineFeature({ name, frame: 'background', kind: 'draw', provides: ['sky'], views: ['main', 'scenePass', 'reflection'] }).`,
		);
	const name = description.name;
	if (description.frame !== 'background')
		throw new EngineError(
			'E1223',
			`${call}() got the feature '${name}' with the frame ${JSON.stringify(description.frame)}; a sky layer records at 'background'.`,
		);
	if (description.kind !== 'draw')
		throw new EngineError(
			'E1223',
			`${call}() got the feature '${name}' with the kind ${JSON.stringify(description.kind)}; a sky layer draws, so give the kind 'draw'.`,
		);
	const provides = description.provides ?? [];
	if (!provides.includes('sky'))
		throw new EngineError(
			'E1223',
			`${call}() got the feature '${name}' with the provides ${JSON.stringify(provides)}; a sky layer provides 'sky'.`,
		);
	const views = description.views ?? [];
	if (views.length !== SKY_LAYER_VIEWS.length || !SKY_LAYER_VIEWS.every((v) => views.includes(v)))
		throw new EngineError(
			'E1223',
			`${call}() got the feature '${name}' with the views ${JSON.stringify(views)}; a sky layer draws in 'main', 'scenePass' and 'reflection'.`,
		);
	const reads = description.reads ?? [];
	if (reads.length > 0)
		throw new EngineError(
			'E1223',
			`${call}() got the feature '${name}' reading ${JSON.stringify(reads)}; a sky layer binds no scene resource. Its function reads SkyLayerInput alone, so leave reads out.`,
		);
	const writes = description.writes ?? [];
	if (writes.length > 0)
		throw new EngineError(
			'E1223',
			`${call}() got the feature '${name}' writing ${JSON.stringify(writes)}; a sky layer writes no scene resource. Its function returns the layer's color, so leave writes out.`,
		);
}

/** Throws E1108 or E1203 for a layer's value outside 0 to 1, or a refresh that is not a time. */
function checkLayerValues(values: SkyLayerValues, call: string): void {
	if (values.opacity !== undefined) checkNumber('opacity', values.opacity, 0, 1, call);
	if (values.sun !== undefined) checkNumber('sun', values.sun, 0, 1, call);
	if (values.refresh !== undefined) checkNumber('refresh', values.refresh, 0, Infinity, call);
}

/** A layer's compiled WGSL, or throws E1215 for WGSL that the plugin did not compile as one. */
function compiledSkyLayer(
	wgsl: unknown,
	call: string,
): CompiledWgsl & { readonly variants: ShaderVariants; readonly map: ShaderVariants } {
	if (typeof wgsl === 'object' && wgsl !== null && (wgsl as CompiledWgsl).kind === 'skyLayer')
		return wgsl as CompiledWgsl & {
			readonly variants: ShaderVariants;
			readonly map: ShaderVariants;
		};
	throw new EngineError(
		'E1215',
		typeof wgsl === 'string'
			? `${call}() got WGSL as text, which the null3D Vite plugin did not compile. Tag the WGSL with a /* wgsl */ comment, or import it from a .wgsl file.`
			: `${call}() got ${JSON.stringify((wgsl as CompiledWgsl)?.kind ?? wgsl)}, which is not a sky layer. A sky layer's WGSL declares fn skyLayer(input: SkyLayerInput) -> SkyLayer.`,
	);
}

/** @internal The scene's background source as the core holds it. */
export class SceneBackground implements ViewHolder {
	/** The core's block of the background's values. */
	private values: Float32Array | undefined;
	/** The memory's generation that `values` was made in. */
	private generation = -1;
	/** True while the background is a sky with clouds, which the cloud tier marches where it is on. */
	clouds = false;

	constructor(
		private readonly core: CoreMemory,
		/** Asks the thread that draws for a feature's shader file, once; it allocates nothing after. */
		private readonly shaders: ShaderPreloads = new ShaderPreloads(),
	) {
		core.holdViews(this);
	}

	/** Forgets the view of the block, which the next write makes again. */
	dropViews(): void {
		this.values = undefined;
	}

	/**
	 * Lets the clouds shade the scene from the next frame on: the sky's, or `clouds` in their place. An
	 * `intensity` below 0 turns the shadows off, and 0 keeps their shaders in use without a shade.
	 */
	shade(
		intensity: number,
		distance: number,
		height: number,
		clouds: CloudLayers | undefined,
		time: number,
	): void {
		if (DEV && clouds !== undefined) checkCloudLayers(clouds, 'clouds', 'setCloudShadows');
		const values = this.block();
		values[BACKGROUND_VALUE_SHADE] = intensity;
		values[BACKGROUND_VALUE_SHADE + 1] = distance;
		values[BACKGROUND_VALUE_SHADE + 2] = height;
		values[BACKGROUND_VALUE_SHADE + 3] = time;
		if (clouds !== undefined) writeCloudLayers(values, clouds);
		this.core.glue.setCloudShadows(clouds !== undefined);
	}

	/**
	 * Draws `source` behind every object from the next frame on, with `options`. Throws E1203 for
	 * a number that is not finite, E1108 for a number out of its range, E1213 for an option that
	 * the source does not take, and E1101 for a texture that was destroyed.
	 */
	set(source: BackgroundSource, options: BackgroundOptions | undefined): void {
		if (DEV) checkBackground(source, options);
		const values = this.block();
		values[BACKGROUND_VALUE_INTENSITY] = options?.intensity ?? 1;
		values[BACKGROUND_VALUE_BLUR] = options?.blur ?? 0;
		const rotation = options?.rotation;
		values[BACKGROUND_VALUE_ROTATION] = rotation ? rotation[0] : 0;
		values[BACKGROUND_VALUE_ROTATION + 1] = rotation ? rotation[1] : 0;
		values[BACKGROUND_VALUE_ROTATION + 2] = rotation ? rotation[2] : 0;
		let kind = BACKGROUND_KIND_SKY;
		let texture = 0;
		const atmosphere = isAtmosphereBackground(source);
		this.shaders.need(atmosphere ? 'physical_sky' : isSkyBackground(source) ? 'sky' : 'background');
		if (atmosphere) {
			kind = BACKGROUND_KIND_ATMOSPHERE;
			writeAtmosphere(values, source.atmosphere);
			const stars = source.atmosphere.starMap;
			if (stars) {
				texture = stars.texture.handle;
				this.shaders.need('star_map');
			}
		} else if (source instanceof Texture) {
			kind = BACKGROUND_KIND_TEXTURE;
			texture = source.handle;
		} else if (source instanceof Environment) {
			kind = BACKGROUND_KIND_ENVIRONMENT;
			texture = source.texture.handle;
		} else if (source instanceof Cubemap) {
			kind = BACKGROUND_KIND_CUBEMAP;
			texture = source.texture.handle;
		} else {
			writeSky(values, (source as SkyBackground).sky);
		}
		// A sky with clouds draws the cloud tier over it where the settings march the tier.
		this.clouds = false;
		if (kind === BACKGROUND_KIND_SKY || kind === BACKGROUND_KIND_ATMOSPHERE) {
			const layered = atmosphere ? (values[BACKGROUND_VALUE_CLOUD_LAYERED] as number) : 0;
			const clouds = layered || (values[BACKGROUND_VALUE_CLOUD_COVERAGE] as number);
			this.clouds = clouds > 0;
			this.shaders.needClouds(clouds, layered > 0);
		}
		const status = this.core.glue.setBackgroundSource(kind, texture);
		this.core.check(status, CALL, atmosphere ? 'a star map' : 'a texture', true);
	}

	/** Draws only the background color from the next frame on. */
	clear(): void {
		this.clouds = false;
		this.core.glue.setBackgroundSource(BACKGROUND_KIND_NONE, 0);
	}

	/** The core's block of values, through a view made again after the memory grew. */
	private block(): Float32Array {
		const { core } = this;
		if (!this.values || this.generation !== core.generation) {
			this.values = core.f32(core.glue.backgroundValues(), BACKGROUND_VALUE_COUNT);
			this.generation = core.generation;
		}
		return this.values;
	}
}

/**
 * Writes the sky's settings into the background's block, each read once by its name and written
 * straight in. A fraction read from an object for a comparison as well, or read by a key that
 * changes, becomes an object of its own in the browser.
 */
function writeSky(values: Float32Array, sky: SkyOptions): void {
	const d = SKY_DEFAULTS;
	const sun = sky.sunPosition ?? d.sunPosition;
	values[BACKGROUND_VALUE_SUN_POSITION] = sun[0];
	values[BACKGROUND_VALUE_SUN_POSITION + 1] = sun[1];
	values[BACKGROUND_VALUE_SUN_POSITION + 2] = sun[2];
	values[BACKGROUND_VALUE_TURBIDITY] = sky.turbidity ?? d.turbidity;
	values[BACKGROUND_VALUE_RAYLEIGH] = sky.rayleigh ?? d.rayleigh;
	values[BACKGROUND_VALUE_MIE_COEFFICIENT] = sky.mieCoefficient ?? d.mieCoefficient;
	values[BACKGROUND_VALUE_MIE_DIRECTIONAL_G] = sky.mieDirectionalG ?? d.mieDirectionalG;
	values[BACKGROUND_VALUE_CLOUD_COVERAGE] = sky.cloudCoverage ?? d.cloudCoverage;
	values[BACKGROUND_VALUE_CLOUD_DENSITY] = sky.cloudDensity ?? d.cloudDensity;
	values[BACKGROUND_VALUE_CLOUD_ELEVATION] = sky.cloudElevation ?? d.cloudElevation;
	values[BACKGROUND_VALUE_CLOUD_SCALE] = sky.cloudScale ?? d.cloudScale;
	values[BACKGROUND_VALUE_CLOUD_SPEED] = sky.cloudSpeed ?? d.cloudSpeed;
	values[BACKGROUND_VALUE_TIME] = sky.time ?? d.time;
	values[BACKGROUND_VALUE_SUN_DISC] = sky.showSunDisc === false ? 0 : 1;
	const second = sky.secondSunPosition ?? d.secondSunPosition;
	values[BACKGROUND_VALUE_SECOND_SUN_POSITION] = second[0];
	values[BACKGROUND_VALUE_SECOND_SUN_POSITION + 1] = second[1];
	values[BACKGROUND_VALUE_SECOND_SUN_POSITION + 2] = second[2];
	values[BACKGROUND_VALUE_SECOND_SKY_WEIGHT] = sky.secondSkyWeight ?? d.secondSkyWeight;
}

/**
 * Writes the physical sky's settings into the background's block, each read once by its name and
 * written straight in. It shares the sky's places for the sun, Rayleigh's factor, the Mie
 * directional g, the clouds, the time and the sun's disc.
 */
function writeAtmosphere(values: Float32Array, atmosphere: AtmosphereOptions): void {
	const d = ATMOSPHERE_DEFAULTS;
	const s = SKY_DEFAULTS;
	const sun = atmosphere.sunPosition ?? d.sunPosition;
	values[BACKGROUND_VALUE_SUN_POSITION] = sun[0];
	values[BACKGROUND_VALUE_SUN_POSITION + 1] = sun[1];
	values[BACKGROUND_VALUE_SUN_POSITION + 2] = sun[2];
	values[BACKGROUND_VALUE_SUN_INTENSITY] = atmosphere.sunIntensity ?? d.sunIntensity;
	values[BACKGROUND_VALUE_SUN_DISC] = atmosphere.showSunDisc === false ? 0 : 1;
	values[BACKGROUND_VALUE_RAYLEIGH] = atmosphere.rayleigh ?? d.rayleigh;
	values[BACKGROUND_VALUE_HAZE] = atmosphere.haze ?? d.haze;
	values[BACKGROUND_VALUE_OZONE] = atmosphere.ozone ?? d.ozone;
	values[BACKGROUND_VALUE_MIE_DIRECTIONAL_G] = atmosphere.mieDirectionalG ?? d.mieDirectionalG;
	values[BACKGROUND_VALUE_GROUND_ALBEDO] = atmosphere.groundAlbedo ?? d.groundAlbedo;
	values[BACKGROUND_VALUE_ALTITUDE] = atmosphere.altitude ?? d.altitude;
	values[BACKGROUND_VALUE_METERS_PER_UNIT] = atmosphere.metersPerUnit ?? d.metersPerUnit;
	values[BACKGROUND_VALUE_AERIAL_PERSPECTIVE] = atmosphere.aerialPerspective ?? d.aerialPerspective;
	values[BACKGROUND_VALUE_CLOUD_COVERAGE] = atmosphere.cloudCoverage ?? s.cloudCoverage;
	values[BACKGROUND_VALUE_CLOUD_DENSITY] = atmosphere.cloudDensity ?? s.cloudDensity;
	values[BACKGROUND_VALUE_CLOUD_ELEVATION] = atmosphere.cloudElevation ?? s.cloudElevation;
	values[BACKGROUND_VALUE_CLOUD_SCALE] = atmosphere.cloudScale ?? s.cloudScale;
	values[BACKGROUND_VALUE_CLOUD_SPEED] = atmosphere.cloudSpeed ?? s.cloudSpeed;
	values[BACKGROUND_VALUE_TIME] = atmosphere.time ?? s.time;
	const moon = atmosphere.moonPosition ?? d.moonPosition;
	values[BACKGROUND_VALUE_MOON_POSITION] = moon[0];
	values[BACKGROUND_VALUE_MOON_POSITION + 1] = moon[1];
	values[BACKGROUND_VALUE_MOON_POSITION + 2] = moon[2];
	values[BACKGROUND_VALUE_MOON_INTENSITY] = atmosphere.moonIntensity ?? d.moonIntensity;
	values[BACKGROUND_VALUE_STARS] = atmosphere.stars ?? d.stars;
	const turn = atmosphere.starTurn ?? d.starTurn;
	values[BACKGROUND_VALUE_STAR_TURN] = turn[0];
	values[BACKGROUND_VALUE_STAR_TURN + 1] = turn[1];
	values[BACKGROUND_VALUE_STAR_TURN + 2] = turn[2];
	values[BACKGROUND_VALUE_STAR_TURN + 3] = turn[3];
	writeCloudLayers(values, atmosphere.clouds);
}

/**
 * Writes the layered clouds into the background's block, each layer's options or its kind's
 * defaults, or marks the block as drawing the clouds of the five flat keys without them.
 */
function writeCloudLayers(values: Float32Array, clouds: CloudLayers | undefined): void {
	values[BACKGROUND_VALUE_CLOUD_LAYERED] = clouds ? 1 : 0;
	if (!clouds) return;
	const c = CLOUD_DEFAULTS;
	values[BACKGROUND_VALUE_CLOUD_WIND] = clouds.wind ?? c.wind;
	values[BACKGROUND_VALUE_CLOUD_WIND_DIRECTION] = clouds.windDirection ?? c.windDirection;
	values[BACKGROUND_VALUE_CLOUD_WIND_OFFSET] = clouds.windOffset ?? c.windOffset;
	values[BACKGROUND_VALUE_CLOUD_BOIL] = clouds.boil ?? c.boil;
	values[BACKGROUND_VALUE_CLOUD_GROWTH] = clouds.growth ?? c.growth;
	values[BACKGROUND_VALUE_CLOUD_VARIETY] = clouds.variety ?? c.variety;
	values[BACKGROUND_VALUE_CLOUD_DEFINITION] = clouds.definition ?? c.definition;
	values[BACKGROUND_VALUE_CLOUD_SEED] = clouds.seed ?? c.seed;
	const layers = clouds.layers ?? DEFAULT_LAYERS;
	const count = Math.min(layers.length, CLOUD_LAYER_VALUE_MOST);
	values[BACKGROUND_VALUE_CLOUD_LAYER_COUNT] = count;
	for (let k = 0; k < count; k++) {
		const layer = layers[k] as CloudLayer;
		const kind = CLOUD_KINDS.indexOf(layer.kind ?? 'cumulus');
		const d = CLOUD_KIND_DEFAULTS[kind] as readonly number[];
		const at = BACKGROUND_VALUE_CLOUD_LAYERS + k * CLOUD_LAYER_VALUE_COUNT;
		const base = layer.base ?? (d[0] as number);
		// Cirrus is a sheet, whatever thickness a layer gives it.
		const thickness = layer.kind === 'cirrus' ? 0 : (layer.thickness ?? (d[1] as number));
		values[at + CLOUD_LAYER_VALUE_KIND] = kind;
		values[at + CLOUD_LAYER_VALUE_BASE] = base;
		values[at + CLOUD_LAYER_VALUE_THICKNESS] = thickness;
		values[at + CLOUD_LAYER_VALUE_COVERAGE] = layer.coverage ?? 0.5;
		values[at + CLOUD_LAYER_VALUE_DENSITY] = layer.density ?? 1;
		values[at + CLOUD_LAYER_VALUE_SIZE] = layer.size ?? (d[2] as number);
		values[at + CLOUD_LAYER_VALUE_TOWERS] = layer.towers ?? (d[3] as number);
		values[at + CLOUD_LAYER_VALUE_TOP] = layer.top ?? ((d[4] as number) || base + thickness);
		values[at + CLOUD_LAYER_VALUE_LIFETIME] = layer.lifetime ?? (d[5] as number);
		values[at + CLOUD_LAYER_VALUE_OPACITY] = layer.opacity ?? (d[6] as number);
	}
}

/**
 * @internal Writes the sky's defaults into the background's block of `values` unless a sky
 * background wrote its settings there, so a sky map shows the default sky until the first one.
 */
export function writeSkyDefaults(values: Float32Array): void {
	const sun = BACKGROUND_VALUE_SUN_POSITION;
	// Only a sky background writes the sun's position, and it is never zero.
	if (values[sun] === 0 && values[sun + 1] === 0 && values[sun + 2] === 0) writeSky(values, {});
}

/** True for a background source of the physical sky. */
export function isAtmosphereBackground(value: unknown): value is AtmosphereBackground {
	return typeof value === 'object' && value !== null && 'atmosphere' in value;
}

/** True for a background source of the sky. */
export function isSkyBackground(value: unknown): value is SkyBackground {
	return typeof value === 'object' && value !== null && 'sky' in value;
}

/** Throws the errors that `SceneBackground.set` names. Call it inside `if (DEV)`. */
function checkBackground(source: BackgroundSource, options: BackgroundOptions | undefined): void {
	const atmosphere = isAtmosphereBackground(source);
	const sky = isSkyBackground(source) || atmosphere;
	if (
		!sky &&
		!(source instanceof Texture || source instanceof Environment || source instanceof Cubemap)
	)
		throw new EngineError(
			'E1213',
			`${CALL}() got ${String(source)}, which takes a color, a texture, an environment, a cube map from assets.loadCubemap(), { sky } or { atmosphere }.`,
		);
	const intensity = options?.intensity ?? 1;
	const blur = options?.blur ?? 0;
	const rotation = options?.rotation;
	checkNumber('intensity', intensity, 0, Number.POSITIVE_INFINITY);
	checkNumber('blur', blur, 0, 1);
	if (blur > 0 && !(source instanceof Environment))
		throw new EngineError(
			'E1213',
			`${CALL}() got a blur of ${blur} for a background that is not an environment. Only environments blur: load one with assets.loadEnvironment() or assets.builtinEnvironment().`,
		);
	checkTriple('rotation', rotation);
	if (rotation !== undefined && (sky || source instanceof Texture))
		throw new EngineError(
			'E1213',
			`${CALL}() got a rotation for ${sky ? 'the sky' : 'a texture'}. Only cube maps and environments turn: move the sky's sun with sunPosition.`,
		);
	if (atmosphere) {
		checkAtmosphere(source.atmosphere);
		return;
	}
	if (!sky) return;
	const settings = (source as SkyBackground).sky;
	if (typeof settings !== 'object' || settings === null)
		throw new EngineError(
			'E1213',
			`${CALL}() got ${String(settings)} for sky, which takes an object of the sky's settings.`,
		);
	for (const name of ['sunPosition', 'secondSunPosition'] as const) {
		checkTriple(`sky.${name}`, settings[name]);
		const sun = settings[name];
		if (sun && sun[0] === 0 && sun[1] === 0 && sun[2] === 0)
			throw new EngineError(
				'E1108',
				`${CALL}() got [0, 0, 0] for sky.${name}, which gives the sun no direction. Give a point toward the sun.`,
			);
	}
	for (const name of Object.keys(SKY_RANGES) as SkyNumber[]) {
		const value = settings[name];
		if (value === undefined) continue;
		const [low, high] = SKY_RANGES[name];
		checkNumber(`sky.${name}`, value, low, high);
	}
}

/** Throws the errors that `SceneBackground.set` names for the physical sky's settings. */
function checkAtmosphere(settings: AtmosphereOptions): void {
	if (typeof settings !== 'object' || settings === null)
		throw new EngineError(
			'E1213',
			`${CALL}() got ${String(settings)} for atmosphere, which takes an object of the physical sky's settings.`,
		);
	for (const name of ['sunPosition', 'moonPosition'] as const) {
		checkTriple(`atmosphere.${name}`, settings[name]);
		const point = settings[name];
		if (point && point[0] === 0 && point[1] === 0 && point[2] === 0)
			throw new EngineError(
				'E1108',
				`${CALL}() got [0, 0, 0] for atmosphere.${name}, which gives no direction. Give a point toward the ${name === 'sunPosition' ? 'sun' : 'moon'}.`,
			);
	}
	for (const name of Object.keys(ATMOSPHERE_RANGES) as AtmosphereNumber[]) {
		const value = settings[name];
		if (value === undefined) continue;
		const [low, high] = ATMOSPHERE_RANGES[name];
		checkNumber(`atmosphere.${name}`, value, low, high);
	}
	if (settings.starMap !== undefined && !(settings.starMap?.texture instanceof Texture))
		throw new EngineError(
			'E1213',
			`${CALL}() got ${String(settings.starMap)} for atmosphere.starMap, which takes a map from assets.starMapFromData().`,
		);
	const turn = settings.starTurn;
	if (turn !== undefined && !(turn.length === 4 && Math.abs(Math.hypot(...turn) - 1) < 1e-3))
		throw new EngineError(
			'E1108',
			`${CALL}() got [${turn}] for atmosphere.starTurn, which takes a quaternion of length 1, such as atmosphere.starTurn of timeOfDay().`,
		);
	if (settings.clouds !== undefined) checkCloudLayers(settings.clouds, 'atmosphere.clouds', CALL);
}

/** Throws the errors that `SceneBackground.set` names for the layered clouds, as `block` of `call`. */
function checkCloudLayers(clouds: CloudLayers, block: string, call: string): void {
	if (typeof clouds !== 'object' || clouds === null)
		throw new EngineError(
			'E1213',
			`${call}() got ${String(clouds)} for ${block}, which takes an object of the layered clouds' settings.`,
		);
	for (const name of Object.keys(CLOUD_RANGES) as (keyof typeof CLOUD_RANGES)[]) {
		const value = clouds[name];
		if (value === undefined) continue;
		const [low, high] = CLOUD_RANGES[name];
		checkNumber(`${block}.${name}`, value, low, high, call);
	}
	if (clouds.seed !== undefined && !Number.isInteger(clouds.seed))
		throw new EngineError(
			'E1108',
			`${call}() got ${clouds.seed} for ${block}.seed, which takes a whole number from 0 to 4095.`,
		);
	const layers = clouds.layers;
	if (layers === undefined) return;
	if (!Array.isArray(layers) || layers.length > CLOUD_LAYER_VALUE_MOST)
		throw new EngineError(
			'E1213',
			`${call}() got ${Array.isArray(layers) ? `${layers.length} layers` : String(layers)} for ${block}.layers, which takes a list of at most ${CLOUD_LAYER_VALUE_MOST} layers.`,
		);
	for (let k = 0; k < layers.length; k++) {
		const layer = layers[k] as CloudLayer;
		const name = `${block}.layers[${k}]`;
		if (typeof layer !== 'object' || layer === null)
			throw new EngineError(
				'E1213',
				`${call}() got ${String(layer)} for ${name}, which takes an object of a layer's settings.`,
			);
		if (layer.kind !== undefined && !CLOUD_KINDS.includes(layer.kind))
			throw new EngineError(
				'E1213',
				`${call}() got ${JSON.stringify(layer.kind)} for ${name}.kind, which takes one of ${CLOUD_KINDS.map((kind) => `'${kind}'`).join(', ')}.`,
			);
		for (const option of Object.keys(CLOUD_LAYER_RANGES) as (keyof typeof CLOUD_LAYER_RANGES)[]) {
			const value = layer[option];
			if (value === undefined) continue;
			const [low, high] = CLOUD_LAYER_RANGES[option];
			checkNumber(`${name}.${option}`, value, low, high, call);
		}
	}
}

/**
 * Throws E1203 for a number that is not finite, and E1108 for one outside `low` to `high`, naming
 * the call that `call` gives.
 */
export function checkNumber(
	name: string,
	value: number,
	low: number,
	high: number,
	call = CALL,
): void {
	if (typeof value !== 'number' || !Number.isFinite(value))
		throw new EngineError('E1203', `${call}() got ${value} for ${name}.`);
	if (value < low || value > high) {
		const range =
			high === Number.POSITIVE_INFINITY
				? low === Number.MIN_VALUE
					? 'more than 0'
					: `${low} or more`
				: `${low} to ${high}`;
		throw new EngineError('E1108', `${call}() got ${value} for ${name}; it takes ${range}.`);
	}
}

/** Throws E1203 unless `value` is left out or holds three finite numbers. */
function checkTriple(name: string, value: readonly number[] | undefined): void {
	if (
		value !== undefined &&
		!(Array.isArray(value) && value.length === 3 && value.every(Number.isFinite))
	)
		throw new EngineError(
			'E1203',
			`${CALL}() got ${String(value)} for ${name}, which takes three finite numbers.`,
		);
}
