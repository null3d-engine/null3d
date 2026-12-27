// The time-of-day helper: one hour value, or a named preset, gives the settings that a lit outdoor
// scene changes together through the day. They are the sky's sun and air, the main light (the sun
// by day, the moon by night), the fog's color and glow, an ambient light, the sky's intensity and
// the exposure. By default the sky's light comes from three.js's sky model, the one that the sky
// background draws, so the fog's color matches the sky's horizon and the ambient light matches the
// sky's average. With the physical model, the values come from a table of the physical sky's light
// (D-143). The helper only works out values: the sketch applies them to its own light, fog and
// post settings (D-118).

/**
 * The named times of `timeOfDay`: `'afternoon'` (15:00), `'goldenHour'` (17:36, the sun 5 degrees
 * up), `'blueHour'` (18:24, the sun 5 degrees down) and `'night'` (23:00, under the moon).
 *
 * @category api/environment
 */
export type TimeOfDayPreset = 'afternoon' | 'goldenHour' | 'blueHour' | 'night';

/**
 * The options of `timeOfDay`. An option left out takes its default.
 *
 * @category api/environment
 */
export interface TimeOfDayOptions {
	/**
	 * The turn of the sun's path about +Y, in radians. At 0 the sun rises toward +X, stands toward
	 * -Z at noon and sets toward -X. The default is 0.
	 */
	heading?: number;
	/**
	 * How high the noon sun stands above the horizon, in radians, from above 0 to π/2. The default
	 * is π/3, 60 degrees.
	 */
	noonElevation?: number;
	/**
	 * Where the sun stands among the stars, as its right ascension in degrees, which sets the
	 * constellations that the night shows: 0 in March, 90 in June, 180 in September and 270 in
	 * December. The default is 0.
	 */
	sunRightAscension?: number;
	/**
	 * The latitude whose stars the night shows, in degrees: 90 at the north pole, 0 at the equator
	 * and -90 at the south pole. The pole of that half of the world stands as high as the latitude,
	 * and the stars rise on the side where the sun rises. The sun and the moon keep their own path,
	 * so at a northern latitude the noon sun stands on the pole's side of the sky. The default is the
	 * latitude of the sun's path, which is south of the equator: -30 for the default `noonElevation`.
	 */
	starLatitude?: number;
	/**
	 * The sky that the light, the fog, the ambient light and the exposure match: `'analytic'`,
	 * the analytic sky of `scene.setBackground({ sky })`, or `'physical'`, the physical sky of
	 * `scene.setBackground({ atmosphere })`. The default is `'analytic'`.
	 */
	model?: 'analytic' | 'physical';
}

/**
 * The physical sky's settings that a time of day gives, in the form that `timeOfDay` writes them:
 * a call fills the arrays in place, so they are not read-only.
 *
 * @category api/environment
 */
export interface TimeOfDayAtmosphere {
	/** The sun's place, in a unit direction, as `scene.setBackground({ atmosphere })` takes it. */
	sunPosition: [number, number, number];
	/** The sun's own light, in the units of the physical sky. */
	sunIntensity: number;
	/** The moon's place, opposite the sun: it rises as the sun sets, and is under the horizon by day. */
	moonPosition: [number, number, number];
	/** The moon's light on the air, which grows from 0 as the moon rises. It is 0 while the sun is up. */
	moonIntensity: number;
	/** The stars' brightness, rising from 0 as night falls. */
	stars: number;
	/**
	 * The turn of a star map, which goes round once a day. With the default `starLatitude` the stars
	 * keep their places by the sun and the moon through the day.
	 */
	starTurn: [number, number, number, number];
}

/**
 * The settings of one time of day, which `timeOfDay` works out. Apply them to the sky
 * background, the sky's environment, the main directional light, the fog and the exposure.
 *
 * @category api/environment
 */
export interface TimeOfDay {
	/** The hour, from 0 up to 24. */
	hours: number;
	/**
	 * The sky's settings for `scene.setBackground({ sky })`: its sun and its air. At night the
	 * sky's sun stands at the moon's place, so the sky is lit from there and its disc is the moon.
	 * From sunset until night has fallen the moon's sky is the second sky. It shows the rising disc
	 * at first, and then fades in over the sunset's sky; at other times its weight is 0.
	 */
	sky: {
		sunPosition: [number, number, number];
		turbidity: number;
		rayleigh: number;
		mieCoefficient: number;
		mieDirectionalG: number;
		secondSunPosition: [number, number, number];
		secondSkyWeight: number;
	};
	/**
	 * The physical sky's settings for `scene.setBackground({ atmosphere })`: the real sun and its
	 * light, and at night the moon, which lights the air too, and the stars. Spread it into the
	 * scene's own settings, such as its clouds and `aerialPerspective`.
	 */
	atmosphere: TimeOfDayAtmosphere;
	/**
	 * The factor of the sky's light for the background's and the environment's `intensity`. It
	 * dims the analytic sky after sunset, as its model alone keeps a glow. The physical sky dims by
	 * itself, so with the physical model it is 1.
	 */
	skyIntensity: number;
	/**
	 * The main directional light: the sun while it is up, and the moon at night. Its intensity is 0
	 * from sunset until the moon stands clear of the horizon, and in that time it turns from the one
	 * to the other. Dawn is the mirror of dusk. `direction` points from the light into the scene, as
	 * `setDirection` takes it. `color` is linear.
	 */
	light: {
		direction: [number, number, number];
		color: [number, number, number];
		intensity: number;
	};
	/**
	 * The fog's linear color and the glow toward the main light, for `scene.setFog`. With the
	 * analytic model the color is the sky's horizon by day and its average at dusk. With the
	 * physical model it is the sky's mean light by day and through dusk, then the moon sky's
	 * horizon light at night. An atmosphere background with `aerialPerspective` above 0 gives the
	 * fog the sky's own color in each viewing direction instead, so these values apply where
	 * `aerialPerspective` is 0 or the background is another sky.
	 */
	fog: { color: [number, number, number]; sunGlow: number };
	/**
	 * A linear ambient color and intensity of the sky's average light, for a scene that has no
	 * environment. A scene lit by the sky's environment needs no ambient light.
	 */
	ambient: { color: [number, number, number]; intensity: number };
	/** The exposure for `post.set({ exposure })`, higher as the light dims. */
	exposure: number;
}

/** The hour of each preset. */
const PRESET_HOURS: Readonly<Record<TimeOfDayPreset, number>> = {
	afternoon: 15,
	goldenHour: 17.6,
	blueHour: 18.4,
	night: 23,
};

const DEGREE = Math.PI / 180;

/**
 * How low the sky's own sun sinks after sunset, in degrees. three.js's sky gives no sun light once
 * its sun is about 2.3 degrees under the horizon, which leaves only a flat gray that the tone curve
 * maps to black. So after sunset the sky keeps its sun just above that, which keeps the sunset's
 * glow, and `skyIntensity` sets how bright it shows.
 */
const DUSK_SUN = -1.2;

/**
 * The sun heights, in degrees, between which night falls. The sunset's sky fades straight into the
 * moon's sky, each scaled to the dusk table, so no frame goes dark and no glow rises at the moon's
 * horizon. The moon's sky is lit as by day from the moon's place and dimmed by `skyIntensity`, the
 * "day for night" sky of film: a navy sky with a lighter horizon, a faint glow around the moon,
 * and the sun's disc drawn as the moon.
 */
const NIGHTFALL = [-6, -12] as const;
/**
 * The share of the dusk's light that the moon's sky takes while the moon rises, before night falls.
 * It is enough for the disc to show, and too little to change the sky around it.
 */
const MOONRISE_SHARE = 0.002;

/**
 * The moon's heights, in degrees, between which its sky's air clears as the moon sinks: the haze and
 * the air of a high moon above the second, and the air of a low one under the first. The sky's model
 * is made for a sun, so in a hazy air a low moon would draw a sunset's warm, bright glow.
 */
const LOW_MOON = [15, 45] as const;
/** The sun heights, in degrees, over which the dusk's air clears before the moon's sky fades in. */
const AIR_CLEARS = [-4, -8] as const;
/** The sky's haze by day, under a high moon, and under a low one. */
const [HAZE, LOW_MOON_HAZE] = [0.005, 0.0002] as const;
/** How strongly the air scatters blue light under a high moon, and under a low one. */
const [NIGHT_AIR, LOW_MOON_AIR] = [1.2, 0.8] as const;

/**
 * The sky's intensity by day. three.js's sky is about 5 at the horizon. Lights take colors
 * from 0 to 1, and a sun of about 3. This scale brings the sky to the lights' range, so the fog's
 * color can match the horizon and the sun outshines the sky.
 */
const DAY_SKY = 0.15;
/**
 * The luminance of the sky's average light, after `skyIntensity`, as the sun sinks: sun heights
 * in degrees and luminances. Above the first height the sky keeps the model's own light. three.js's
 * sky dims a hundredfold as its sun reaches the horizon, and goes dark 2 degrees below it, so dusk
 * follows this table instead: a deep blue sky at blue hour, and a dim navy one at night.
 */
const DUSK: readonly (readonly [number, number])[] = [
	[8, 0],
	[0, 0.03],
	[-6, 0.008],
	[-12, 0.003],
];

/** The sun's light intensity high in a clear sky, in lux of three.js's scale. */
const SUN_INTENSITY = 3.2;
/** The moon's light: its linear color, and its intensity high in the analytic night sky. */
const MOON_COLOR: Vec3 = [0.55, 0.68, 1];
const MOON_INTENSITY = 0.4;
/** The fog's glow toward the sky's sun once the sun has set. */
const NIGHT_GLOW = 0.3;
/**
 * The sun heights, in degrees, over which the moon's light grows as the night deepens: none above the
 * first height, and all of it below the second. The sun is down and the moon's disc is up by the
 * first, and the twilight has gone by the second, so the growing light never outshines the dusk.
 */
const MOON_LIGHT = [-5, -21] as const;
/**
 * The sun heights, in degrees, over which the sun's light goes out as its disc sets: gone at the
 * first, and full at the second. Once the disc is down, the glowing sky lights the scene through the
 * ambient light and the sky's environment, and no light comes from the sun's own place.
 */
const SUN_LIGHT = [0, 3] as const;

/** The exposure as the sun sinks: sun heights in degrees and exposures, linear between them. */
const EXPOSURE: readonly (readonly [number, number])[] = [
	[15, 1],
	[0, 2],
	[-6, 3],
	[-12, 3.5],
];

/**
 * Works out the settings of a time of day: an hour from 0 to 24, or a named preset. The sun rises
 * at 6, stands highest at 12 and sets at 18. After sunset the sky dims to a deep blue, and then to
 * a navy night sky lit from the moon's place. The moon rises opposite the setting sun, and takes
 * over as the main light once it stands clear of the horizon.
 *
 * Each value comes from the model of the sky that the background draws, so the fog's color and
 * glow follow that sky: the horizon color by day and its average at dusk, or with the physical
 * model the sky's mean light by day and the moon sky's horizon light at night. An atmosphere
 * background with `aerialPerspective` above 0 gives the fog the clear sky's color in each viewing
 * direction instead, so the fog color and glow apply where `aerialPerspective` is 0 or the
 * background is another sky. Throws a `RangeError` for an hour that is not a finite number, or an
 * unknown preset.
 *
 * Give it `out`, an object of a previous call, and it writes the new settings into that object: a
 * day cycle then allocates nothing, so a sketch can move the time in every frame. `bun run
 * bench:allocation --time-of-day` checks that. Without it the call makes a new object.
 * `emptyTimeOfDay()` makes the first one to pass.
 *
 * ```ts
 * const day = emptyTimeOfDay();
 * timeOfDay('goldenHour', {}, day);
 * scene.setBackground({ sky: day.sky }, { intensity: day.skyIntensity });
 * scene.setEnvironment(skyLight, { intensity: day.skyIntensity });
 * sun.setDirection(...day.light.direction);
 * sun.setColor(day.light.color);
 * sun.setIntensity(day.light.intensity);
 * scene.setFog({ color: day.fog.color, density: 0.01, sunGlow: day.fog.sunGlow });
 * post.set({ exposure: day.exposure });
 * ```
 *
 * @category api/environment
 */
export function timeOfDay(
	time: number | TimeOfDayPreset,
	options: TimeOfDayOptions = {},
	out: TimeOfDay = emptyTimeOfDay(),
): TimeOfDay {
	const hours = typeof time === 'number' ? time : PRESET_HOURS[time];
	if (hours === undefined || !Number.isFinite(hours))
		throw new RangeError(
			`timeOfDay() got ${String(time)}, which takes an hour from 0 to 24 or 'afternoon', 'goldenHour', 'blueHour' or 'night'.`,
		);
	const {
		heading = 0,
		noonElevation = Math.PI / 3,
		sunRightAscension = 0,
		starLatitude = noonElevation / DEGREE - 90,
		model: skyModelName = 'analytic',
	} = options;
	const hour = ((hours % 24) + 24) % 24;
	// The sun's path: a tilted circle that rises toward +X at 6 and stands toward -Z at noon.
	const angle = ((hour - 6) / 12) * Math.PI;
	const up = Math.sin(angle);
	SUN[0] = Math.cos(angle);
	SUN[1] = up * Math.sin(noonElevation);
	SUN[2] = -up * Math.cos(noonElevation);
	turn(SUN, SUN, heading);
	const elevation = Math.asin(SUN[1]) / DEGREE;
	// The moon stands opposite the sun, so it rises as the sun sets.
	scale(MOON, SUN, -1);
	// After sunset the sky keeps its sun just under the horizon, where its disc does not show. As
	// night falls the moon's sky fades in over it as a second sky, and once night has fallen the
	// sky's sun is the moon.
	const nightfall = smoothstep(NIGHTFALL[0], NIGHTFALL[1], elevation);
	if (nightfall === 1) copyVec(SKY_SUN, MOON);
	else if (elevation < DUSK_SUN) atElevation(SKY_SUN, SUN, DUSK_SUN);
	else copyVec(SKY_SUN, SUN);
	// Haze and scattering grow as the sky's sun nears the horizon, which warms a low sun. The moon's
	// sky, whose sun stands high, has clear air, and the air clears as it fades in.
	const haze = mix(smoothstep(2, 15, Math.asin(SKY_SUN[1]) / DEGREE), 1, nightfall);
	const lowMoon =
		smoothstep(AIR_CLEARS[0], AIR_CLEARS[1], elevation) *
		smoothstep(LOW_MOON[1], LOW_MOON[0], -elevation);
	const sky = out.sky;
	copyVec(sky.sunPosition, SKY_SUN);
	sky.turbidity = mix(4, 2.5, haze);
	sky.rayleigh = mix(mix(2, NIGHT_AIR, haze), LOW_MOON_AIR, lowMoon);
	sky.mieCoefficient = mix(HAZE, LOW_MOON_HAZE, lowMoon);
	sky.mieDirectionalG = 0.8;
	copyVec(sky.secondSunPosition, MOON);
	sky.secondSkyWeight = 0;
	const atmosphere = out.atmosphere;
	copyVec(atmosphere.sunPosition, SUN);
	atmosphere.sunIntensity = SUN_ABOVE_AIR;
	copyVec(atmosphere.moonPosition, MOON);
	atmosphere.moonIntensity =
		MOON_SKY_LIGHT *
		mix(
			MOON_DISC_SHARE * smoothstep(0, -1, elevation),
			1,
			smoothstep(MOON_SKY_RISE[0], MOON_SKY_RISE[1], elevation),
		);
	atmosphere.stars = nightfall;
	starTurn(
		atmosphere.starTurn,
		heading,
		Math.PI + starLatitude * DEGREE,
		-angle - sunRightAscension * DEGREE,
	);
	if (skyModelName === 'physical') return physicalDay(hour, atmosphere, elevation, out);
	fillAir(AIR_DAY, SKY_SUN, sky.turbidity, sky.rayleigh, sky.mieCoefficient);
	const moonSky = elevation < 0 && nightfall < 1;
	if (moonSky) fillAir(AIR_MOON, MOON, sky.turbidity, sky.rayleigh, sky.mieCoefficient);

	// By day the sky keeps the model's own light. From late afternoon it follows the dusk table.
	// While night falls the two skies share the table's luminance by the nightfall's progress.
	let skyIntensity = DAY_SKY;
	let moonSkyIntensity = 0;
	const [top] = DUSK[0] as readonly [number, number];
	if (elevation < top) {
		atElevation(HIGH_SUN, SUN, top);
		fillAir(AIR_HIGH, HIGH_SUN, sky.turbidity, sky.rayleigh, sky.mieCoefficient);
		airAround(HIGH_AVERAGE, AIR_HIGH, 35, AROUND_DIR, AROUND_LIGHT, FEX);
		const target = between(DUSK, elevation, DAY_SKY * luminance(HIGH_AVERAGE), true);
		const share = moonSky ? mix(MOONRISE_SHARE * smoothstep(0, -1, elevation), 1, nightfall) : 0;
		airAround(DAY_AVERAGE, AIR_DAY, 35, AROUND_DIR, AROUND_LIGHT, FEX);
		skyIntensity = ((1 - share) * target) / Math.max(luminance(DAY_AVERAGE), 1e-9);
		if (moonSky) {
			airAround(MOON_SKY_AVERAGE, AIR_MOON, 35, AROUND_DIR, AROUND_LIGHT, FEX);
			moonSkyIntensity = (share * target) / luminance(MOON_SKY_AVERAGE);
			sky.secondSkyWeight = moonSkyIntensity / skyIntensity;
		}
	}

	// The sun's light, reddened by the air it crosses, and fading as it nears the horizon.
	airExtinction(FEX, AIR_DAY, SKY_SUN);
	const peak = Math.max(FEX[0], FEX[1], FEX[2], 1e-9);
	scale(SUN_COLOR, FEX, 1 / peak);
	const sunIntensity = SUN_INTENSITY * peak * smoothstep(-1, 6, elevation);
	mainLight(out.light, elevation, sunIntensity, MOON_INTENSITY);

	// The fog takes the sky's color along the horizon, and turns to its average color at dusk,
	// when only the side of the sunset glows. The ambient light takes the sky's average.
	const dusk = smoothstep(0, -6, elevation);
	const fogColor = out.fog.color;
	const ambient = out.ambient.color;
	airAround(DAY_AVERAGE, AIR_DAY, 35, AROUND_DIR, AROUND_LIGHT, FEX);
	airAround(DAY_HORIZON, AIR_DAY, 3, AROUND_DIR, AROUND_LIGHT, FEX);
	for (let c = 0; c < 3; c++) {
		fogColor[c] = mix(DAY_HORIZON[c] as number, DAY_AVERAGE[c] as number, dusk) * skyIntensity;
		ambient[c] = (DAY_AVERAGE[c] as number) * skyIntensity;
	}
	if (moonSky) {
		airAround(MOON_SKY_AVERAGE, AIR_MOON, 35, AROUND_DIR, AROUND_LIGHT, FEX);
		airAround(MOON_SKY_HORIZON, AIR_MOON, 3, AROUND_DIR, AROUND_LIGHT, FEX);
		for (let c = 0; c < 3; c++) {
			fogColor[c] =
				(fogColor[c] as number) +
				mix(MOON_SKY_HORIZON[c] as number, MOON_SKY_AVERAGE[c] as number, dusk) * moonSkyIntensity;
			ambient[c] = (ambient[c] as number) + (MOON_SKY_AVERAGE[c] as number) * moonSkyIntensity;
		}
	}
	holdFogPeak(fogColor);
	// An ambient light of intensity 1 and color L lights a surface as a whole sky of light L / π.
	const brightest = Math.max(ambient[0], ambient[1], ambient[2], 1e-9);
	scale(ambient, ambient, 1 / brightest);
	out.hours = hour;
	out.skyIntensity = skyIntensity;
	out.fog.sunGlow = mix(NIGHT_GLOW, mix(1.5, 0.5, haze), sunLightShare(elevation));
	out.ambient.intensity = Math.PI * brightest;
	out.exposure = between(EXPOSURE, elevation, 1, false);
	return out;
}

type Vec3 = [number, number, number];

/** Copies a direction or a color into another of the same length. */
function copyVec(out: Vec3, v: Vec3): void {
	for (let c = 0; c < 3; c++) out[c] = v[c] as number;
}

/**
 * The values that `timeOfDay` works in, made once: a day cycle calls it in every frame, and a value
 * made per call would be a garbage collection in every frame. A call fills them in the order that
 * its steps read them, so a step's result is used before the next step that writes the same array.
 */
const SUN: Vec3 = [0, 0, 0];
const MOON: Vec3 = [0, 0, 0];
const SKY_SUN: Vec3 = [0, 0, 0];
const HIGH_SUN: Vec3 = [0, 0, 0];
const FEX: Vec3 = [0, 0, 0];
const AROUND_DIR: Vec3 = [0, 0, 0];
const AROUND_LIGHT: Vec3 = [0, 0, 0];
const HIGH_AVERAGE: Vec3 = [0, 0, 0];
const DAY_AVERAGE: Vec3 = [0, 0, 0];
const DAY_HORIZON: Vec3 = [0, 0, 0];
const MOON_SKY_AVERAGE: Vec3 = [0, 0, 0];
const MOON_SKY_HORIZON: Vec3 = [0, 0, 0];
const MEAN: Vec3 = [0, 0, 0];
const SET_THROUGH: Vec3 = [0, 0, 0];
const SET_MEAN: Vec3 = [0, 0, 0];
const MOON_MEAN: Vec3 = [0, 0, 0];
const MOON_HORIZON: Vec3 = [0, 0, 0];
const DAY_MEAN: Vec3 = [0, 0, 0];
const SUN_COLOR: Vec3 = [0, 0, 0];
const SKY_MEAN: Vec3 = [0, 0, 0];
const AMBIENT: Vec3 = [0, 0, 0];
const JUNK_A: Vec3 = [0, 0, 0];
const JUNK_B: Vec3 = [0, 0, 0];

/** The three airs that one call works with, made once. */
const AIR_DAY: Air = { sun: [0, 0, 0], betaR: [0, 0, 0], betaM: [0, 0, 0], sunE: 0, lowSun: 0 };
const AIR_MOON: Air = { sun: [0, 0, 0], betaR: [0, 0, 0], betaM: [0, 0, 0], sunE: 0, lowSun: 0 };
const AIR_HIGH: Air = { sun: [0, 0, 0], betaR: [0, 0, 0], betaM: [0, 0, 0], sunE: 0, lowSun: 0 };

/**
 * The settings of a time of day with every array empty, for a call that is given no object.
 *
 * @category api/environment
 */
export function emptyTimeOfDay(): TimeOfDay {
	return {
		hours: 0,
		sky: {
			sunPosition: [0, 0, 0],
			turbidity: 0,
			rayleigh: 0,
			mieCoefficient: 0,
			mieDirectionalG: 0,
			secondSunPosition: [0, 0, 0],
			secondSkyWeight: 0,
		},
		atmosphere: {
			sunPosition: [0, 0, 0],
			sunIntensity: 0,
			moonPosition: [0, 0, 0],
			moonIntensity: 0,
			stars: 0,
			starTurn: [0, 0, 0, 1],
		},
		skyIntensity: 0,
		light: { direction: [0, 0, 0], color: [0, 0, 0], intensity: 0 },
		fog: { color: [0, 0, 0], sunGlow: 0 },
		ambient: { color: [0, 0, 0], intensity: 0 },
		exposure: 1,
	};
}

/**
 * The sun's light above the physical sky's air. Through the air of a sun 60 degrees up, it gives
 * the main light's intensity by day, 3.2.
 */
const SUN_ABOVE_AIR = 3.6;

/**
 * The lowest height, in degrees, of the main light. The light is held here through the sun's last
 * moments and while it is out, so it never shines up from under the ground.
 */
const LIGHT_FLOOR = 1;

/** The share of its light that the sun gives as its disc sets, by its height in degrees. */
function sunLightShare(elevation: number): number {
	return smoothstep(SUN_LIGHT[0], SUN_LIGHT[1], elevation);
}

/** The share of its light that the moon gives as the night deepens, by the sun's height in degrees. */
function moonLightShare(elevation: number): number {
	return smoothstep(MOON_LIGHT[0], MOON_LIGHT[1], elevation);
}

/**
 * Writes the main light of a sun height in degrees, from the light that the sun and the moon would
 * each give in an open sky. The sun's light goes out as its disc sets, and the moon's grows only
 * once the sun is further down. In between, the light gives none, and it turns from the sun's place
 * to the moon's: a light that swept the horizon while still on would light slopes and glint on water
 * from where neither stands.
 */
function mainLight(light: TimeOfDay['light'], elevation: number, sun: number, moon: number): void {
	const turned = smoothstep(SUN_LIGHT[0], MOON_LIGHT[0], elevation);
	const height =
		mix(Math.max(elevation, LIGHT_FLOOR), Math.max(-elevation, LIGHT_FLOOR), turned) * DEGREE;
	const bearing = Math.atan2(SUN[2], SUN[0]) + Math.PI * turned;
	const across = Math.cos(height);
	light.direction[0] = -across * Math.cos(bearing);
	light.direction[1] = -Math.sin(height);
	light.direction[2] = -across * Math.sin(bearing);
	for (let c = 0; c < 3; c++)
		light.color[c] = mix(SUN_COLOR[c] as number, MOON_COLOR[c] as number, turned);
	light.intensity = sun * sunLightShare(elevation) + moon * moonLightShare(elevation);
}

/**
 * The physical sky's light for a light of 1 above the earth's default air, by the light's height
 * in degrees, falling: the share of each primary that reaches the ground from it, the sky's mean
 * light over the whole sphere, and the sky's light 3 degrees up, averaged all around. It comes
 * from the core's model of the physical sky (D-143), the one that draws it.
 */
const PHYSICAL_SKY: readonly (readonly [number, Vec3, Vec3, Vec3])[] = [
	[90, [0.942, 0.8694, 0.7651], [0.05481, 0.0602, 0.07149], [0.05739, 0.08924, 0.1158]],
	[60, [0.9334, 0.8508, 0.7342], [0.04817, 0.05316, 0.06343], [0.0572, 0.08794, 0.1115]],
	[40, [0.9114, 0.8048, 0.6598], [0.0371, 0.04126, 0.04956], [0.05613, 0.08354, 0.1006]],
	[30, [0.8878, 0.7571, 0.5865], [0.02999, 0.03346, 0.04026], [0.05526, 0.07905, 0.09019]],
	[20, [0.8414, 0.668, 0.4601], [0.02207, 0.02454, 0.02927], [0.05449, 0.07167, 0.07358]],
	[15, [0.7974, 0.5899, 0.3609], [0.01781, 0.01958, 0.02292], [0.05379, 0.06546, 0.06084]],
	[10, [0.7185, 0.4638, 0.2251], [0.01327, 0.0141, 0.01586], [0.05129, 0.05496, 0.04314]],
	[6, [0.5959, 0.3034, 0.09522], [0.009301, 0.009196, 0.009614], [0.04539, 0.0403, 0.0244]],
	[3, [0.4208, 0.1411, 0.01863], [0.006084, 0.005313, 0.005226], [0.03588, 0.02432, 0.01081]],
	[1, [0.228, 0.03971, 0.001132], [0.003863, 0.002923, 0.003051], [0.02509, 0.01267, 0.005547]],
	[0, [0.06505, 0.005927, 3.382e-5], [0.002763, 0.001921, 0.002209], [0.01781, 0.007724, 0.004026]],
	[-1, [0, 0, 0], [0.001704, 0.001151, 0.001509], [0.009094, 0.004282, 0.002885]],
	[-2, [0, 0, 0], [0.0009075, 0.000636, 0.000934], [0.004629, 0.002437, 0.001894]],
	[-3, [0, 0, 0], [0.0004261, 0.0002956, 0.0004675], [0.002404, 0.001237, 0.0009745]],
	[-4, [0, 0, 0], [0.0001718, 9.231e-5, 0.0001378], [0.001176, 0.0004513, 0.000264]],
	[-6, [0, 0, 0], [3.511e-5, 2.286e-5, 4.965e-5], [0.000332, 0.0001357, 0.0001316]],
	[-8, [0, 0, 0], [1.091e-5, 9.469e-6, 2.609e-5], [0.000104, 5.607e-5, 7.604e-5]],
	[-10, [0, 0, 0], [3.789e-6, 3.686e-6, 1.094e-5], [3.188e-5, 2.063e-5, 3.195e-5]],
	[-12, [0, 0, 0], [1.172e-7, 7.163e-8, 1.009e-7], [2.906e-6, 1.296e-6, 7.902e-7]],
	[-15, [0, 0, 0], [4.239e-9, 2.605e-9, 7.177e-9], [7.996e-8, 3.029e-8, 2.33e-8]],
	[-18, [0, 0, 0], [1.353e-9, 8.175e-10, 2.312e-9], [6.9e-9, 3.564e-9, 4.966e-9]],
];

/**
 * The moon's light above the physical sky's air. It lights the night sky to about the analytic
 * night sky's navy blue at the night exposure.
 */
const MOON_SKY_LIGHT = 0.12;
/**
 * The moon's lowest height, in degrees, for the physical ambient light and fog. A moon near the
 * horizon lights little, so the twilight's fill is kept at the light of a moon this high instead of
 * falling away before the moon rises.
 */
const MOON_SKY_FLOOR = 40;
/**
 * The sun height, in degrees, at which the sun's own sky light stops falling as it sets. The
 * physical sky's mean drops away fast below the horizon, so its light is held here and then hands
 * over to the moon's, which keeps the twilight's fill from going out between the two skies. The
 * exposure is near its limit at this height, so the held light never grows brighter than the sunset.
 */
const SUN_SKY_HOLD = -1;
/**
 * The sun height, in degrees, below which the sun's sky light keeps its hue. The mean of the sky
 * turns to a dull red at the horizon, which would tint the fog and each shaded surface brown.
 */
const SUN_SKY_HUE = 5;
/** The hue that the sun's sky light turns to in twilight, where the ozone high in the air leaves blue. */
const TWILIGHT_HUE: Vec3 = [0.24, 0.42, 1];
/** The sun heights, in degrees, over which it turns. */
const TWILIGHT = [-1, -6] as const;
/**
 * The sun heights, in degrees, over which the moon's light on the air comes in. A moon near the
 * horizon shines red through the air, so its full light there would set the clouds aglow a second
 * time once the sunset has left them.
 */
const MOON_SKY_RISE = [-5, -14] as const;
/** The share of its light on the air that the rising moon has before that, which shows its disc. */
const MOON_DISC_SHARE = 0.01;
/** The highest exposure of the physical model, at the darkest dusk before the moon's sky. */
const PHYSICAL_EXPOSURE_LIMIT = 4;
/**
 * How far the physical model's exposure makes up for the sun's sky dimming: 1 would show every sky
 * at the same brightness, as an eye that adapts fully. Less keeps dusk darker than day. At 0.6 the
 * day's brighter physical sky is brought down to the analytic model's, so the day keeps contrast,
 * and the sun on the horizon gives about 3, as the analytic model's EXPOSURE table does.
 */
const PHYSICAL_ADAPTATION = 0.6;
/** The physical model's moon light, below the analytic model's 0.4: the physical night is brighter otherwise. */
const PHYSICAL_MOON = 0.3;
/**
 * The sun depths, in degrees below the horizon, over which the physical exposure moves from the
 * dusk's to the night's. The exposure follows the sun alone, so it holds steady through the night
 * and never rises as the moon sinks toward dawn.
 */
const NIGHT_EXPOSURE_DEPTH = [6, 19] as const;
/**
 * The physical model's exposure once night has fallen. It is below the analytic model's 3.5: the
 * physical night sky is brighter.
 */
const NIGHT_EXPOSURE = 1.1;
/**
 * How the moon's light and its sky fade as it sinks. The moon stands opposite the sun, so it is
 * highest at midnight and on the horizon at dusk and dawn. Its share is the sine of its height over
 * the sine of `MOON_FULL_HEIGHT`, raised to this power: a gentle fall from midnight that quickens
 * near the horizon, where its light crosses the most air.
 */
const MOON_FADE = 0.35;
/** The moon's height, in degrees, from which it gives its full light: the default noon height. */
const MOON_FULL_HEIGHT = 60;

/** The share of its full light that the moon gives at `degrees` above the horizon, from 0 to 1. */
function moonShareAt(degrees: number): number {
	if (degrees <= 0) return 0;
	return Math.min(
		1,
		(Math.sin(degrees * DEGREE) / Math.sin(MOON_FULL_HEIGHT * DEGREE)) ** MOON_FADE,
	);
}

/** The physical table's light at a light's height in `degrees`, into `through`, `mean` and `horizon`. */
function physicalAt(through: Vec3, mean: Vec3, horizon: Vec3, degrees: number): void {
	const rows = PHYSICAL_SKY;
	const first = rows[0] as (typeof rows)[number];
	const last = rows[rows.length - 1] as (typeof rows)[number];
	if (degrees >= first[0]) {
		copyVec(through, first[1]);
		copyVec(mean, first[2]);
		copyVec(horizon, first[3]);
		return;
	}
	if (degrees <= last[0]) {
		copyVec(through, last[1]);
		copyVec(mean, last[2]);
		copyVec(horizon, last[3]);
		return;
	}
	for (let k = 1; k < rows.length; k++) {
		const low = rows[k] as (typeof rows)[number];
		if (degrees < low[0]) continue;
		const high = rows[k - 1] as (typeof rows)[number];
		const t = (high[0] - degrees) / (high[0] - low[0]);
		for (let c = 0; c < 3; c++) {
			through[c] = mix(high[1][c] as number, low[1][c] as number, t);
			// The light spans many powers of ten through dusk, so it blends in log space.
			mean[c] = Math.exp(
				mix(Math.log((high[2][c] as number) + 1e-12), Math.log((low[2][c] as number) + 1e-12), t),
			);
			horizon[c] = Math.exp(
				mix(Math.log((high[3][c] as number) + 1e-12), Math.log((low[3][c] as number) + 1e-12), t),
			);
		}
		return;
	}
	copyVec(through, last[1]);
	copyVec(mean, last[2]);
	copyVec(horizon, last[3]);
}

/**
 * The settings of a time of day with the physical model: the main light through the physical air,
 * the fog and the ambient light of its sky, and an exposure that follows the sky's mean light, as
 * an eye adapts.
 */
function physicalDay(
	hours: number,
	atmosphere: TimeOfDay['atmosphere'],
	elevation: number,
	out: TimeOfDay,
): TimeOfDay {
	physicalAt(JUNK_A, MEAN, JUNK_B, elevation);
	// The moon's light and its sky are brightest at midnight, where it stands highest, and fade as
	// it sinks toward dusk and dawn, so a low moon never glows like a sun.
	const moonShare = moonShareAt(-elevation);
	atmosphere.moonIntensity *= moonShare;
	const sunLight = atmosphere.sunIntensity;
	physicalAt(SET_THROUGH, JUNK_A, JUNK_B, Math.max(elevation, 0));
	const sunPeak = Math.max(SET_THROUGH[0], SET_THROUGH[1], SET_THROUGH[2]);
	scale(SUN_COLOR, SET_THROUGH, 1 / Math.max(sunPeak, 1e-9));
	mainLight(out.light, elevation, sunLight * sunPeak, PHYSICAL_MOON * moonShare);
	const handover = moonLightShare(elevation);
	physicalAt(JUNK_A, SET_MEAN, JUNK_B, Math.max(elevation, SUN_SKY_HUE));
	physicalAt(JUNK_A, SKY_MEAN, JUNK_B, Math.max(elevation, SUN_SKY_HOLD));
	const twilight = smoothstep(TWILIGHT[0], TWILIGHT[1], elevation);
	const hueSize = Math.max(luminance(SET_MEAN), 1e-12);
	for (let c = 0; c < 3; c++)
		SET_MEAN[c] = mix(
			(SET_MEAN[c] as number) / hueSize,
			(TWILIGHT_HUE[c] as number) / luminance(TWILIGHT_HUE),
			twilight,
		);
	scale(SET_MEAN, SET_MEAN, luminance(SKY_MEAN));
	physicalAt(JUNK_A, MOON_MEAN, MOON_HORIZON, Math.max(-elevation, MOON_SKY_FLOOR));
	// The sky's horizon and mean light, where the sun's sky cross-fades to the moon's night sky, so
	// the twilight's fill does not fall away between the two.
	const sunShare = sunLight * (1 - handover);
	const moonSkyShare = MOON_SKY_LIGHT * handover * moonShare;
	// The physical model's fog color is the sky's mean light by day and through dusk, then the moon
	// sky's horizon light at night, not the sky's light along the horizon. A fog of the horizon's
	// light carries the brightest band of the sky over the whole scene and washes its shaded
	// surfaces, while the exposure follows the mean; a low sun makes that band its own glow. The
	// analytic model's fog color is the horizon color by day and fades to its average at dusk. With
	// the atmosphere background and aerial perspective on, the fog takes the clear sky's color in
	// each view direction instead; these values are its fallback color at `aerialPerspective` 0 and
	// for other backgrounds.
	const fogColor = out.fog.color;
	scale(fogColor, SET_MEAN, sunShare);
	add(fogColor, fogColor, scale(MOON_HORIZON, MOON_HORIZON, moonSkyShare));
	holdFogPeak(fogColor);
	// The mean over the sphere takes the dark ground below the horizon, so the sky above holds
	// about twice it. An ambient light of intensity 1 and color L lights as a whole sky of L / π.
	scale(SKY_MEAN, SET_MEAN, sunShare);
	add(SKY_MEAN, SKY_MEAN, scale(MOON_MEAN, MOON_MEAN, moonSkyShare));
	scale(AMBIENT, SKY_MEAN, 2);
	const brightest = Math.max(AMBIENT[0], AMBIENT[1], AMBIENT[2], 1e-9);
	// The exposure makes up for the sun's sky as it dims, as an eye adapts, then settles on the night
	// exposure as the sun sinks deeper. It follows the sun alone, so it holds through the night and
	// the moonlit scene is brightest at midnight, under the highest moon.
	physicalAt(JUNK_A, DAY_MEAN, JUNK_B, 15);
	const ratio = luminance(DAY_MEAN) / Math.max(luminance(MEAN), 1e-12);
	const adapted = Math.min(ratio ** PHYSICAL_ADAPTATION, PHYSICAL_EXPOSURE_LIMIT);
	const nightShare = smoothstep(NIGHT_EXPOSURE_DEPTH[0], NIGHT_EXPOSURE_DEPTH[1], -elevation);
	const exposure = Math.exp(mix(Math.log(adapted), Math.log(NIGHT_EXPOSURE), nightShare));
	scale(out.ambient.color, AMBIENT, 1 / brightest);
	out.hours = hours;
	out.skyIntensity = 1;
	out.fog.sunGlow = 0;
	out.ambient.intensity = Math.PI * brightest;
	out.exposure = exposure;
	return out;
}

/** `v` turned about +Y by `angle` radians, into `out`. `out` may be `v`. */
function turn(out: Vec3, v: Vec3, angle: number): Vec3 {
	const x = v[0];
	const z = v[2];
	const c = Math.cos(angle);
	const s = Math.sin(angle);
	out[0] = c * x + s * z;
	out[1] = v[1];
	out[2] = -s * x + c * z;
	return out;
}

/**
 * The quaternion that turns by `day` about the sky's pole, then tilts the pole by `tilt` about +X,
 * then turns by `heading` about +Y, into `out`.
 */
function starTurn(
	out: [number, number, number, number],
	heading: number,
	tilt: number,
	day: number,
): void {
	const sinTilt = Math.sin(tilt / 2);
	const cosTilt = Math.cos(tilt / 2);
	const x = sinTilt * Math.cos(day / 2);
	const y = -sinTilt * Math.sin(day / 2);
	const z = cosTilt * Math.sin(day / 2);
	const w = cosTilt * Math.cos(day / 2);
	const s = Math.sin(heading / 2);
	const c = Math.cos(heading / 2);
	out[0] = c * x + s * z;
	out[1] = c * y + s * w;
	out[2] = c * z - s * x;
	out[3] = c * w - s * y;
}

/** The unit direction with the heading of `v` about +Y and `degrees` of elevation, into `out`. */
function atElevation(out: Vec3, v: Vec3, degrees: number): Vec3 {
	const x = v[0];
	const z = v[2];
	const flat = Math.hypot(x, z) || 1;
	const e = degrees * DEGREE;
	out[0] = (Math.cos(e) * x) / flat;
	out[1] = Math.sin(e);
	out[2] = (Math.cos(e) * z) / flat;
	return out;
}

/**
 * The value of `table` at sun height `x`, from its pairs of heights, falling, and values, between
 * them in log space or linearly. Above the first height it gives the first pair's value, or `first`
 * where that is 0, which also stands for the first value between the first two heights.
 */
function between(
	table: readonly (readonly [number, number])[],
	x: number,
	first: number,
	log: boolean,
): number {
	// A value read here and not through a helper: a day cycle calls this in every frame, and a
	// closure made per call is an object of its own.
	const first0 = (table[0] as readonly [number, number])[1];
	if (x >= (table[0] as readonly [number, number])[0]) return first0 === 0 ? first : first0;
	for (let k = 1; k < table.length; k++) {
		const high = (table[k - 1] as readonly [number, number])[0];
		const low = (table[k] as readonly [number, number])[0];
		if (x < low) continue;
		const t = (high - x) / (high - low);
		const a =
			k === 1 && (table[0] as readonly [number, number])[1] === 0
				? first
				: (table[k - 1] as readonly [number, number])[1];
		const b = (table[k] as readonly [number, number])[1];
		return log ? Math.exp(mix(Math.log(a), Math.log(b), t)) : mix(a, b, t);
	}
	const last = (table[table.length - 1] as readonly [number, number])[1];
	return table.length === 1 && last === 0 ? first : last;
}

/**
 * Scales the fog's color down until its brightest channel is at most 1. `setFog` takes brighter
 * colors, but the look of every day-cycle scene was tuned with this limit, so it holds.
 */
function holdFogPeak(fog: Vec3): void {
	const peak = Math.max(fog[0], fog[1], fog[2]);
	if (peak > 1) scale(fog, fog, 1 / peak);
}

/** `v` scaled by `factor`, into `out`. `out` may be `v`. */
function scale(out: Vec3, v: Vec3, factor: number): Vec3 {
	for (let c = 0; c < 3; c++) out[c] = (v[c] as number) * factor;
	return out;
}

/** The sum of `a` and `b`, into `out`. `out` may be `a` or `b`. */
function add(out: Vec3, a: Vec3, b: Vec3): Vec3 {
	for (let c = 0; c < 3; c++) out[c] = (a[c] as number) + (b[c] as number);
	return out;
}

function luminance(v: Vec3): number {
	return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
}

function mix(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
	const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
	return t * t * (3 - 2 * t);
}

const TOTAL_RAYLEIGH: Vec3 = [5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5];
const MIE_CONST: Vec3 = [1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14];
const CUTOFF_ANGLE = 1.6110731556870734;
/** The directions around the sky that the horizon and the average take. */
const AROUND = 8;
/** The sky model's own tint, which its sun's disc leaves out. */
const TINT: Vec3 = [0, 0.0003, 0.00075];
/** The air's asymmetry, as three.js's sky takes it. */
const G = 0.8;

/**
 * One air of the sky model, three.js's sky without its clouds, as null3d::atmosphere draws it with
 * its sun's disc left out: the sun's direction and the heights that scale its light, and the air's
 * Rayleigh and Mie coefficients. Its values live in arrays made once, because a day cycle calls
 * `timeOfDay` in every frame.
 */
interface Air {
	/** The model's sun, in a unit direction. */
	readonly sun: Vec3;
	readonly betaR: Vec3;
	readonly betaM: Vec3;
	/** The sun's light before the air, and how near the horizon it stands. */
	sunE: number;
	lowSun: number;
}

/** Fills `air` with the sky model's values for a sun in the unit direction `sun`. */
function fillAir(air: Air, sun: Vec3, turbidity: number, rayleigh: number, mie: number): void {
	air.sunE = 1000 * Math.max(0, 1 - Math.exp(-(CUTOFF_ANGLE - Math.acos(sun[1])) / 1.5));
	air.lowSun = Math.min(Math.max((1 - sun[1]) ** 5, 0), 1);
	// Preetham's 0.434 times the 0.2 of three.js's turbidity term.
	const mieFactor = 0.0868 * turbidity * 10e-18 * mie;
	for (let c = 0; c < 3; c++) {
		air.sun[c] = sun[c] as number;
		air.betaR[c] = (TOTAL_RAYLEIGH[c] as number) * rayleigh;
		air.betaM[c] = (MIE_CONST[c] as number) * mieFactor;
	}
}

/** The share of each primary that `air` passes along the unit direction `d`, into `out`. */
function airExtinction(out: Vec3, air: Air, d: Vec3): void {
	const zenith = Math.max(0, d[1] as number);
	const angle = Math.acos(zenith);
	const inverse = 1 / (zenith + 0.15 * (93.885 - (angle * 180) / Math.PI) ** -1.253);
	for (let c = 0; c < 3; c++)
		out[c] = Math.exp(
			-(((air.betaR[c] as number) * 8.4e3 + (air.betaM[c] as number) * 1.25e3) * inverse),
		);
}

/** The sky's light in the unit direction `d`, into `out`. `scratch` holds the air's share of it. */
function airLight(out: Vec3, air: Air, d: Vec3, scratch: Vec3): void {
	airExtinction(scratch, air, d);
	const sun = air.sun;
	const cos =
		(d[0] as number) * (sun[0] as number) +
		(d[1] as number) * (sun[1] as number) +
		(d[2] as number) * (sun[2] as number);
	const rPhase = (3 / (16 * Math.PI)) * (1 + (cos * 0.5 + 0.5) ** 2);
	const base = 1 - 2 * G * cos + G * G;
	const mPhase = (1 / (4 * Math.PI)) * ((1 - G * G) / (base * Math.sqrt(base)));
	for (let c = 0; c < 3; c++) {
		const r = air.betaR[c] as number;
		const m = air.betaM[c] as number;
		const f = scratch[c] as number;
		const scattered = (air.sunE * (r * rPhase + m * mPhase)) / (r + m);
		const lin = (scattered * (1 - f)) ** 1.5 * mix(1, Math.sqrt(scattered * f), air.lowSun);
		out[c] = (lin + 0.1 * f) * 0.04 + (TINT[c] as number);
	}
}

/**
 * The sky's light `degrees` up, averaged all around the horizon, into `out`. `scratch` holds the
 * direction it reads and the light in it, and must not be `out`.
 */
function airAround(
	out: Vec3,
	air: Air,
	degrees: number,
	direction: Vec3,
	light: Vec3,
	fex: Vec3,
): void {
	for (let c = 0; c < 3; c++) out[c] = 0;
	for (let k = 0; k < AROUND; k++) {
		const a = (k / AROUND) * 2 * Math.PI;
		direction[0] = Math.cos(a);
		direction[1] = 0;
		direction[2] = Math.sin(a);
		atElevation(direction, direction, degrees);
		airLight(light, air, direction, fex);
		for (let c = 0; c < 3; c++) out[c] = (out[c] as number) + (light[c] as number) / AROUND;
	}
}
