// Skyway: flying a hover car through a rainy megacity. Sky lanes stacked at many heights carry
// thousands of hover cars above the streets, and the towers around them are windows, shop fronts and
// signs drawn in the shader. The wet roads mirror the light, rain falls through everything, and the
// hero car leads the camera down the canyons.
//
// The camera runs a cinematic route made for this scene (see SHOTS), the same way the other
// showcase scenes do: `c` switches between Auto, which flies the route, and Manual. In Manual the
// user drives the hero car: W, A, S and D fly it, and R and F climb and sink, in place of the other
// showcases' Manual camera. `v` and the View buttons put the camera behind the car or in its seat,
// in either mode. The time of day runs the full day, as it does in the other showcases: the dial
// holds any hour, Auto moves the sun and the moon, and Studio opens its own light. The city's own
// lights follow the hour, so its windows and street lamps go out by day and light it at night. The
// HUD's Traffic buttons change how busy the lanes are, and the Quality buttons change the preset.
// The stats overlay starts collapsed to its frame rate, as every demo's does.
import {
	type DirectionalLight,
	defineSketch,
	type GradingSettings,
	type LocalFogVolumeOptions,
	type SketchContext,
	vec3,
} from '@null3d/engine';
import { createLensKit } from '../../addons/lens-kit/index';
import {
	createRain,
	createSplashes,
	createSteam,
	type Rain,
	type Splashes,
	type Steam,
} from '../../addons/weather/index';
import {
	type CameraBounds,
	type Cinematic,
	createCinematic,
	routeStart,
	type Shot,
} from '../../lib/cinematic';
import { type HudGroup, radioGroup } from '../../lib/controls';
import { EFFECT_LAYER } from '../../lib/layers';
import { createShowcaseEffects, type ShowcaseEffects } from '../../lib/showcase-effects';
import { enableReflections } from '../../lib/ssr';
import { createMoods, isMood, type Stage, type StageOptions } from '../../lib/stage';
import { createCity } from './city';
import { cityTowers, flightBridges } from './drive';
import { type AirEffects, createAirEffects } from './effects';
import { createFacades } from './facades';
import { createHero, DRIVE_KEYS, type View } from './hero';
import { HALF } from './layout';
import { createReflection } from './reflection';
import { createRoamers } from './roamers';
import { SHOTS } from './route';
import { bridgeRoofs, planSkyline } from './skyline';
import { createSkywaySound } from './sound';
import { TierCuts } from './tier';
import { CAR_LOOK, CARS, createTraffic } from './traffic';
import { createSkywayWet, WET_RAIN } from './wet';
import { partsWithout } from './without';

export { SHOTS };

/** How far from the camera the towers cast shadows, in meters. */
const SHADOW_DISTANCE = 700;
/** The sun's shadow cascades on the four presets. */
const SHADOW_CASCADES = 3;
/** How far the sun's shadows reach in the lowest tier, in meters: near the camera alone. */
export const LOWEST_SHADOW_DISTANCE = 260;
/** The sun's shadow cascades in the lowest tier: its single near cascade alone. */
export const LOWEST_SHADOW_CASCADES = 1;
/** The screen-space reflections' look, which the four presets draw and the tier leaves out. */
const SSR_LOOK = { maxDistance: 260, thickness: 2, maxRoughness: 0.4, intensity: 1 };
/** The lens marks that the four presets draw, which the lowest tier leaves out. */
const LENS_MARKS = { aberration: 0.8, streak: 0.45, grain: 0.035 };
/** The sun's angular size, which softens a shadow as its distance from its caster grows. */
export const SUN_ANGULAR_SIZE = 0.0093;
/** The camera's vertical field of view in degrees. */
const FOV = 58;
/** The path of the sun and the moon: the bearing of the sky's light about +Y. */
export const SUN_PATH = { heading: 2.1 } as const;

/** The effects that Skyway's HUD offers, which its controls answer. */
export const SUPPORTED = {
	atmosphere: ['sky', 'fog', 'shafts', 'rain', 'storm'],
	lighting: ['shadows', 'ao', 'environment'],
	post: ['bloom', 'dof', 'exposure', 'vignette'],
} as const;
/** The fog's density in the ordinary weather, and the lit fog that the sun and the lamps show. */
export const FOG_DENSITY = 0.0032;
export const FOG_LIT = { intensity: 1.5, anisotropy: 0.42, distance: 430 };
/** The factor of the fog's density at each fixed mood: the rain air thickens at dusk and dawn. */
export const HAZE = {
	Dawn: 1.2,
	Morning: 0.95,
	Midday: 0.7,
	Afternoon: 0.85,
	Golden: 1.15,
	Dusk: 1.3,
	Night: 0.9,
} as const;
/** The factor of the air's own scattering on far objects, above the real air. */
export const AERIAL_PERSPECTIVE = 2;
/**
 * Boxes of low mist over the streets that the route flies down. The lit fog scatters the lamps'
 * light in them and they dim what lies behind them, so the canyons have wet air over the roads
 * while the heights stay clear. Each lies within the lit fog's reach of the route.
 */
export const MIST_VOLUMES: readonly LocalFogVolumeOptions[] = [
	{
		center: [-525, 14, 150],
		size: [30, 26, 220],
		density: 0.007,
		color: '#b9c6d8',
		softness: 8,
		noise: 0.5,
		noiseScale: 0.03,
		drift: [1.2, 0, 0.3],
	},
	{
		center: [-525, 15, -300],
		size: [30, 28, 200],
		density: 0.006,
		color: '#b9c6d8',
		softness: 8,
	},
	{
		center: [-80, 15, -75],
		size: [300, 28, 30],
		density: 0.007,
		color: '#b9c6d8',
		softness: 8,
		noise: 0.5,
		noiseScale: 0.03,
		drift: [0.8, 0, 0],
	},
	{
		center: [220, 14, -525],
		size: [300, 26, 30],
		density: 0.006,
		color: '#b9c6d8',
		softness: 8,
	},
];
/** How much denser the storm's fog is, and how much heavier its rain. */
const STORM_FOG = 2.4;
const STORM_RAIN = 1.8;
/** The boxes of local mist that the scene sets, or none when the address leaves mist out or the lowest tier draws dry air. */
export function skywayMist(
	without: ReadonlySet<string>,
	lowest = false,
): readonly LocalFogVolumeOptions[] {
	return lowest || without.has('mist') ? [] : MIST_VOLUMES;
}

/** The storm's weather over the hour: full cloud, thick fog, and a sky and light cut by cloud. */
const STORM_WEATHER = { fog: STORM_FOG, cloud: 1, light: 0.35, sky: 0.5 };
/** The ordinary weather, which the Storm button gives back. */
const CLEAR_WEATHER = { fog: 1, light: 1, sky: 1 };
/** The lens's vignette, which the lens kit writes. */
const VIGNETTE = { intensity: 0.55, size: 1.05, falloff: 2.2 };
/** The half axes of the hero car's glass bubble, in meters, which the rain keeps out of. */
const CANOPY_REACH = [1.45, 0.85, 2.45] as const;
/** The bubble's middle and heading, which the hero car writes each frame. */
const shelter = new Float32Array(4);
/** The share of the speed blur that the view from the hover car's seat keeps. */
const INSIDE_BLUR = 0.25;
/**
 * Makes the scene's stage of moods, with its air. The scene opens at night, when the city's own
 * lights carry it. `options` adds to the scene's own, as a measurement does.
 */
export function createSkywayStage(
	ctx: SketchContext,
	sun: DirectionalLight,
	sky: Parameters<typeof createMoods>[2],
	room: Parameters<typeof createMoods>[3],
	options: Partial<StageOptions> = {},
): Stage {
	return createMoods(ctx, sun, sky, room, {
		...SUN_PATH,
		fogDensity: FOG_DENSITY,
		// The fog takes the sky's own color in each direction, so the far towers meet the sky they
		// stand against. The air between the camera and the towers carries the real air's scattering
		// several times over, which gives the city depth, and the haze follows the hour.
		skyFog: true,
		aerialPerspective: AERIAL_PERSPECTIVE,
		haze: HAZE,
		cloudCoverage: 0.45,
		backdrop: [0.01, 0.012, 0.02],
		volumetric: FOG_LIT,
		// The city's own lights carry it: the physical night alone leaves the streets black. The
		// scales hold at every hour, as the physical model's own exposure already falls by day.
		exposureScale: 4.5,
		environmentScale: 2.2,
		skyScale: 2.6,
		// The city's glow and the rain hide all but the brightest stars.
		starScale: 0.12,
		...options,
	});
}

/** The point that the lens focuses on, kept up to date by the route or the driven car. */
const TARGET: [number, number, number] = [-525, 90, 560];

/** The warm, cool-shadowed grade that a rainy city at every hour keeps. */
const NIGHT_GRADE: GradingSettings = {
	lift: [-0.02, -0.02, -0.02],
	gain: [1.05, 1.05, 1.05],
	saturation: 1.08,
	splitToning: {
		shadows: [0.35, 0.55, 1],
		highlights: [1, 0.86, 0.66],
		balance: 0,
		strength: 0.06,
	},
};

/**
 * Where the Manual camera may go: anywhere over the city, above the streets and under the tallest
 * towers, so the user never drops through the ground or leaves the plan.
 */
export const BOUNDS: Omit<CameraBounds, 'ground'> = {
	center: [0, 0],
	focus: HALF * 0.9,
	focusHeight: [12, 240],
	distance: 420,
};

/** The counts that the Traffic buttons offer. */
const TRAFFIC_OPTIONS = [
	{ id: String(CARS.low), label: 'Light', tip: 'Light traffic, with long gaps between the cars.' },
	{ id: String(CARS.high), label: 'Busy', tip: 'Busy traffic, a car about every hundred meters.' },
	{ id: String(CARS.ultra), label: 'Rush hour', tip: 'Rush hour, with every lane close to full.' },
] as const;

/** The View buttons: the camera behind the hero car, or in its seat. */
const VIEW_OPTIONS = [
	{ id: 'chase', label: 'Behind', tip: 'The camera follows the hover car from behind.' },
	{ id: 'cockpit', label: 'Inside', tip: "The camera rides in the hover car's seat.", key: 'V' },
] as const;

export default defineSketch(async (ctx) => {
	const { scene, assets, post, quality, page, time } = ctx;
	const params = new URL(import.meta.url).searchParams;
	// The parts of the scene that a measurement leaves out, so it can time one cost on its own. A
	// visitor's address names none of them.
	const WITHOUT = partsWithout(params.get('without'));
	/** True while the lowest quality tier draws the scene's plainer form. */
	const tier = quality.governor.lowest;
	page.post('loading', 'Opening the skyway');
	// The sky, the sun, the fog and the exposure follow the shared stage, which eases between hours
	// and lights the scene from the sky. The scene gives the stage its lit fog, so the lamps and the
	// searchlights stay visible through the air in every mood. The sky's light map builds on the GPU
	// beside the city, and the stage takes it as it arrives; the room lights the studio alone, so the
	// stage makes it when the studio is picked.
	const skyLight = assets.skyEnvironment();
	const sun = scene.createDirectionalLight({
		direction: [-0.32, -0.62, 0.42],
		color: '#a8c0ee',
		intensity: 0.6,
		// The towers shade the streets and one another, down the whole of a canyon. The sun's own
		// angular size softens an edge with the distance to its caster: a wall's foot is sharp and a
		// shadow far up a tower is soft. The preset's soft shadow samples set the cost, and the
		// quality control lowers them when the frame rate needs it.
		castShadows: !WITHOUT.has('shadows'),
		shadow: {
			distance: tier ? LOWEST_SHADOW_DISTANCE : SHADOW_DISTANCE,
			cascades: tier ? LOWEST_SHADOW_CASCADES : SHADOW_CASCADES,
			normalBias: 1.5,
			bias: 1,
			// Hard edges in the lowest tier, and soft ones with the sun's size above it.
			angularSize: tier ? 0 : SUN_ANGULAR_SIZE,
		},
	});
	scene.createAmbientLight({ color: '#28324a', intensity: 1.2 });
	const stage = createSkywayStage(ctx, sun, skyLight, () => assets.builtinEnvironment('room'), {
		backgroundFog: Number(params.get('background-fog')) || 0,
		volumes: skywayMist(WITHOUT, tier),
	});

	const start = params.get('mood');
	// A held frame has no buttons, so its address may ask for the storm as well as the hour.
	const storm = params.has('storm');
	/** The rain's strength on the wet surfaces, before the lowest tier draws them dry. */
	let wetRain = storm ? WET_RAIN.storm : WET_RAIN.clear;
	// A tier start hides the air before the first mood, so the stage never writes the fog that asks
	// for the fog-volume shaders.
	if (tier) {
		stage.show('fog', false);
		stage.setShafts(false);
	}
	stage.set(isMood(start) ? start : 'Night');
	const lensOff = params.get('lens') === 'off';
	// A measurement of a preset turns the governor off, so every frame draws the same way, and may
	// fix the render scale that the scene draws at.
	const GOVERNOR = params.get('governor') !== 'off';
	const RENDER_SCALE = Number(params.get('render-scale')) || undefined;

	const camera = scene.createPerspectiveCamera({
		fov: FOV,
		near: 0.1,
		far: 3200,
		layers: 1 | EFFECT_LAYER,
	});
	scene.setActiveCamera(camera);
	const reflections = !WITHOUT.has('ssr');
	if (reflections) enableReflections(ctx);
	post.set({
		toneMapping: 'agx-punchy',
		// The lowest tier leaves the screen-space reflections out, with their passes and depth read.
		ssr: reflections && !tier ? SSR_LOOK : false,
		bloom: { intensity: 0.55, threshold: 1 },
		ao: { radius: 1.4 },
		// The lanes and the hovering camera move fast, so the traffic smears along its path. The
		// preset's motion blur samples set the cost; the lowest tier leaves the blur out.
		...(tier ? {} : { motionBlur: { shutter: 0.5 } }),
	});
	// The governor settles the render scale while it runs, so a measurement that must compare one
	// drawing with another fixes the scale and stops the governor's steps.
	if (!GOVERNOR || RENDER_SCALE !== undefined)
		quality.set({
			...(GOVERNOR ? {} : { governor: false }),
			...(RENDER_SCALE === undefined
				? {}
				: { minRenderScale: RENDER_SCALE, maxRenderScale: RENDER_SCALE }),
		});
	// The lens kit gives the picture its grade, its sharpening, its vignette and the camera's own
	// marks: the fringes, the streak on the brightest light, grain and a little speed blur.
	const lensKit = createLensKit(ctx, {
		sharpen: 0.35,
		vignette: VIGNETTE,
		grading: NIGHT_GRADE,
		aberration: lensOff || tier ? 0 : LENS_MARKS.aberration,
		streak: lensOff || tier ? 0 : LENS_MARKS.streak,
		bloomLevel: 2,
		grain: lensOff || tier ? 0 : LENS_MARKS.grain,
		// The speed blur follows the camera's own travel, below, so a held frame has none.
		speedBlur: 0,
	});

	page.post('loading', 'Raising the towers');
	const skyline = planSkyline();
	const bridges = flightBridges(WITHOUT.has('bridges') ? [] : skyline.bridges);
	// The rain's water on the ground, whose wetness the city's walls, roofs, steel and car follow.
	// The lowest tier starts dry and turns the wetness off while it draws.
	const wet = createSkywayWet(ctx, tier ? 0 : wetRain);
	const facades = createFacades(ctx, WITHOUT, skyline, wet.apply, tier);
	// The hero car's own reflection, which the wet road reads under it. A tier start leaves the
	// pass unmade until the road is wet and the tier leaves.
	const reflection = createReflection(ctx, camera, !tier);
	const city = createCity(ctx, reflection.mirror, WITHOUT, wet, tier);
	page.post('loading', 'Streaming the lanes');
	const traffic = WITHOUT.has('traffic') ? undefined : createTraffic(ctx);
	// The roaming cars turn, change height and stop at the kerb, among the lanes' straight flow.
	const roamers = WITHOUT.has('roamers') ? undefined : createRoamers(ctx, CAR_LOOK, bridges);
	/** The camera's place, which the real lights follow. */
	const eye = vec3.create();
	/** The camera's place, which the lens's speed blur follows. */
	const eyeForSpeed = vec3.create();
	const hero = createHero(
		ctx,
		camera,
		{ position: (SHOTS[0] as Shot).position, target: TARGET },
		TARGET,
		cityTowers(WITHOUT.has('roofs') ? [] : skyline.upper),
		bridges,
		wet.apply,
	);
	// A held frame has no buttons, so its address may ask for the driver's seat.
	if (params.get('view') === 'cockpit') hero.setView('cockpit');

	// The scene's controls and the lowest tier's cuts, declared before the lazy makers below so
	// they read the current state when they run.
	let controls!: ShowcaseEffects;
	let cuts: TierCuts | undefined;
	/** The rain, its splashes and the vapour, which a tier start leaves unmade. */
	let rain: Rain | undefined;
	let spray: Splashes | undefined;
	let vapour: Steam | undefined;
	let weatherMade: Promise<void> | undefined;
	/** The hero's trails and the broken sign's sparks, which a tier start leaves unmade. */
	let air: AirEffects | undefined;
	let airMade: Promise<void> | undefined;

	/** Shows or hides the rain, its splashes and vapour, and the car's own drops. */
	const setRainVisible = (on: boolean): void => {
		rain?.setVisible(on);
		spray?.setVisible(on);
		vapour?.setVisible(on);
		hero.setRain(on ? 1 : 0);
	};

	/** Makes the rain, the splashes and the vapour once, when the weather first draws. */
	const makeWeather = (): Promise<void> => {
		if (WITHOUT.has('rain')) return Promise.resolve();
		if (weatherMade) return weatherMade;
		weatherMade = (async () => {
			const madeRain = createRain(ctx, {
				layers: EFFECT_LAYER,
				...(!WITHOUT.has('bridges') && { roofs: bridgeRoofs(skyline.bridges) }),
			});
			// The splashes land on the car's roof and body, and the vapour leaves its engine nozzles.
			// The hero group is not scaled, so these sizes are meters.
			const [madeSpray, madeVapour] = await Promise.all([
				createSplashes(ctx, {
					parent: hero.group,
					position: [0, 2.45, 0],
					size: [2.4, 0.08, 6.2],
					rate: 70,
					lit: !WITHOUT.has('lit'),
				}),
				createSteam(ctx, {
					parent: hero.group,
					position: [0, 1.2, -4.4],
					size: [1.2, 0.12, 0.25],
					rate: 14,
					wind: [0, 0.5, -1.2],
					lit: !WITHOUT.has('lit'),
				}),
			]);
			rain = madeRain;
			spray = madeSpray;
			vapour = madeVapour;
			setRainVisible(controls?.on.rain !== false);
			madeRain.setStrength(controls?.on.storm ? STORM_RAIN : 1);
		})();
		return weatherMade;
	};

	/** Shows or hides the weather, starting its particles when the tier allows them. */
	const showRain = (on: boolean): void => {
		setRainVisible(on);
		if (on && !cuts?.lowest) void makeWeather();
	};

	/** Makes the hero's trails and the broken sign's sparks once, when the tier allows them. */
	const makeAir = (): Promise<void> => {
		if (airMade) return airMade;
		airMade = createAirEffects(
			ctx,
			hero.nozzles,
			WITHOUT.has('neon') ? undefined : skyline.sparking,
			WITHOUT,
		).then((made) => {
			air = made;
			air.setVisible(!cuts?.lowest);
		});
		return airMade;
	};

	// A tier start leaves the particles unmade, so it asks for no particle shaders or pipelines.
	if (!tier) await Promise.all([makeWeather(), makeAir()]);

	const fit = (lowest: boolean): void => {
		facades.fit(quality.preset, lowest);
		city.fit(quality.preset, lowest);
		traffic?.fit(quality.preset, lowest);
		roamers?.fit(quality.preset);
		air?.setVisible(!lowest);
	};
	fit(tier);

	/** The share of the city's own lights already in the scene, so a settled hour writes none again. */
	let lit = Number.NaN;
	/** The local exposure's values, kept and written in place, so a settled hour allocates nothing. */
	const local = { shadows: 0.85, highlights: 1 };
	/** Keeps the canyon's shade and the signs' light together, and dims the bright places by night. */
	const showExposure = (share: number): void => {
		local.shadows = 0.85 - 0.15 * share;
		local.highlights = 1 - 0.15 * share;
		post.set({ localExposure: local });
	};
	/** Turns the city's windows, signs and street lamps to the share that the hour gives them. */
	const showLights = (share: number): void => {
		// The stage eases its lamps in small steps through dusk and dawn. Below a step nothing
		// visible changes, so a settled hour writes none of them again.
		if (Math.abs(share - lit) < 0.002) return;
		lit = share;
		facades.power(share);
		city.power(share);
		if (!quality.governor.lowest) showExposure(share);
	};
	// The held frame runs no update, so the city already holds the hour's light.
	showLights(stage.lamps);

	/** The lens's settings, which follow the point the route looks at. */
	const lens = { aperture: 1.8, maxBlur: 0.025, focusPoint: TARGET };
	/** The post settings of the lens while it is on, written once so a frame allocates nothing. */
	const lensSettings = { dof: lens };
	let film: Cinematic;

	// The scene's controls: the same time of day dial, Auto and Studio as the other showcase scenes,
	// and its own rain, storm, traffic and ambient occlusion.
	controls = createShowcaseEffects(ctx, {
		camera,
		sun,
		stage,
		start: {
			sky: true,
			// The rain's haze and the lit fog start on, as every showcase's air does. `?fog=off`
			// clears the air, and `?shafts=off` turns the lit fog's shafts off alone.
			fog: new URL(import.meta.url).searchParams.get('fog') !== 'off',
			shafts: new URL(import.meta.url).searchParams.get('shafts') !== 'off',
			rain: true,
			storm,
			shadows: !WITHOUT.has('shadows'),
			ao: true,
			environment: true,
			bloom: true,
			dof: false,
			exposure: false,
			vignette: true,
		},
		supported: SUPPORTED,
		// The lens kit owns the vignette, and the scene's own lens owns the depth of field, so their
		// switches answer here rather than through the shared post cases. The fog and shafts answer
		// here too, so the lowest tier can keep them off and the HUD returns to the off state.
		own: ['dof', 'vignette', 'fog', 'shafts'],
		apply(id, on) {
			switch (id) {
				case 'fog':
					if (cuts) cuts.fog(on);
					else stage.show('fog', on);
					break;
				case 'shafts':
					if (cuts) cuts.shafts(on);
					else stage.setShafts(on);
					break;
				case 'rain':
					if (cuts) cuts.rain(on);
					else showRain(on);
					break;
				case 'storm':
					stage.setWeather(on ? STORM_WEATHER : CLEAR_WEATHER);
					rain?.setStrength(on ? STORM_RAIN : 1);
					wetRain = on ? WET_RAIN.storm : WET_RAIN.clear;
					if (!cuts?.lowest) wet.setRain(wetRain);
					break;
				case 'ao':
					post.set({ ao: on ? { radius: 1.4 } : false });
					break;
				case 'bloom':
					post.set({ bloom: on ? { intensity: 0.55, threshold: 1 } : false });
					break;
				case 'dof':
					post.set(on ? lensSettings : { dof: false });
					break;
				case 'vignette':
					lensKit.set({ vignette: on ? VIGNETTE : false });
					break;
			}
		},
		mood: (next) => stage.set(next),
		hour: (hours) => stage.setHour(hours),
		film: () => film,
		fov: FOV,
		focalLength: FOV,
		focus: TARGET,
		extra: (): readonly HudGroup[] => [
			radioGroup('view', 'View', VIEW_OPTIONS, hero.view),
			radioGroup('traffic', 'Traffic', TRAFFIC_OPTIONS, String(traffic?.picked ?? CARS.low)),
		],
	});
	// The lowest tier's cuts reach the parts that do not read the HUD, and give back the visitor's
	// fog, shaft and rain wishes when the tier leaves. The held frame's storm then reaches its switch.
	cuts = new TierCuts(
		{
			stage,
			sun,
			wet,
			reflection,
			city,
			hud: controls,
			aerialPerspective: AERIAL_PERSPECTIVE,
			sunAngularSize: SUN_ANGULAR_SIZE,
			shadowDistance: SHADOW_DISTANCE,
			lowestShadowDistance: LOWEST_SHADOW_DISTANCE,
			shadowCascades: SHADOW_CASCADES,
			lowestShadowCascades: LOWEST_SHADOW_CASCADES,
			rain: showRain,
			mist: () => skywayMist(WITHOUT),
			post: (lowest) => {
				if (lowest) {
					post.set({ motionBlur: false, localExposure: false, ssr: false });
					lensKit.set({ aberration: 0, streak: 0, grain: 0, speedBlur: 0 });
				} else {
					post.set({ motionBlur: { shutter: 0.5 }, ssr: reflections ? SSR_LOOK : false });
					showExposure(lit);
					lensKit.set({
						aberration: lensOff ? 0 : LENS_MARKS.aberration,
						streak: lensOff ? 0 : LENS_MARKS.streak,
						grain: lensOff ? 0 : LENS_MARKS.grain,
					});
				}
			},
			refresh: () => film?.refresh(),
		},
		tier,
	);
	if (tier) cuts.apply(true, wetRain);
	if (storm) controls.set('storm', true);
	// The tier's cuts reach the scene while the page plays, and a new preset fits its lamps and
	// hulls. The engine holds the last frame until the pipelines that a switch asks for are built.
	quality.onChange(() => {
		const low = quality.governor.lowest;
		if (cuts && low !== cuts.lowest) cuts.apply(low, wetRain);
		fit(low);
		if (!low) void makeAir();
	});
	// The View and Traffic buttons are the scene's own, so they answer here; the shared controls own
	// the rest.
	// The driving pad of a touch screen sends its stick and buttons as three numbers, and its View
	// button toggles the view.
	page.onMessage((name, value) => {
		if (name === 'drive') {
			const [throttle = 0, steer = 0, lift = 0] = String(value).split(' ').map(Number);
			hero.setPad(throttle, steer, lift);
			return;
		}
		if (name === 'view')
			hero.setView(
				value === 'toggle' ? (hero.view === 'chase' ? 'cockpit' : 'chase') : (value as View),
			);
		else if (name === 'traffic') traffic?.setCount(Number(value));
		else return;
		film.refresh();
	});

	film = createCinematic(ctx, camera, {
		shots: SHOTS,
		start: routeStart(params),
		target: TARGET,
		groups: controls.groups,
		bounds: { ...BOUNDS, ground: () => 0 },
		// The camera belongs to the hover car, so a double press focuses nothing.
		focus: false,
		keys: [
			{
				code: 'KeyV',
				does: 'put the camera behind the hover car or in its seat',
				press: () => {
					hero.setView(hero.view === 'chase' ? 'cockpit' : 'chase');
					film.refresh();
				},
			},
		],
		// The hero car's console repeats the controls for a driver in the seat.
		onControls: (groups) => hero.showControls(groups),
		// Back in Auto, the camera and the car fly back onto the route at a cruising speed.
		glideSpeed: 40,
		// In Manual the user drives the hero car, which places the camera itself.
		driver: {
			keys: DRIVE_KEYS,
			take: () => hero.take(),
			update: (dt, held) => hero.drive(dt, held),
		},
	});

	// The engines, the rain, the thunder and the city, which the page's speaker button starts.
	const sound = createSkywaySound(ctx, { camera, hero, roamers, traffic });
	/** The camera's place a frame ago, for the speed that the lens smears by. */
	const was = vec3.create();
	// The camera keeps its distance from where it turns, so the change of its place is its travel.
	camera.getWorldPosition(was);
	let smear = 0;
	// A held frame draws the light that its mood describes.
	if (ctx.engine.held) await stage.ready();
	return {
		onUpdate(dt) {
			const t = time.now;
			stage.update(dt);
			showLights(stage.lamps);
			camera.getWorldPosition(eyeForSpeed);
			const travel = Math.hypot(
				(eyeForSpeed[0] as number) - (was[0] as number),
				(eyeForSpeed[1] as number) - (was[1] as number),
				(eyeForSpeed[2] as number) - (was[2] as number),
			);
			vec3.copy(was, eyeForSpeed);
			// A fraction of a frame's travel, settling over a few frames, so the smear never jumps.
			smear = Math.min(
				0.12,
				smear + (travel / Math.max(dt, 1e-3) / 900 - smear) * Math.min(1, dt * 6),
			);
			// From the seat the dashboard travels with the camera, so the smear stays light there.
			// The lowest tier leaves the lens marks out, so it keeps no smear.
			if (!cuts?.lowest)
				lensKit.set({ speedBlur: hero.view === 'cockpit' ? smear * INSIDE_BLUR : smear });
			film.update(dt);
			city.update(t);
			hero.update(dt, t, film.mode === 'auto');
			// The road's mirror follows the camera, once the camera has moved.
			reflection.update();
			rain?.follow(camera);
			// The rain keeps out of the hero car's glass bubble, so none falls in the cockpit.
			hero.canopy(shelter);
			rain?.shelter(shelter, CANOPY_REACH);
			camera.getWorldPosition(eye);
			traffic?.update(eye, t);
			roamers?.update(dt, eye);
			if (controls.on.dof) post.set(lensSettings);
			controls.update(t);
		},
		onLateUpdate() {
			// The particles move in the late update, where every object's world place is this frame's.
			spray?.update();
			vapour?.update();
			air?.update();
			sound.update(time.now, controls.on.rain === true, controls.on.storm === true);
		},
	};
});
