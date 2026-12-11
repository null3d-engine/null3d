// Sea of cloud: a sunset timelapse over the physical sky's layered clouds. The camera stands 3 km
// above the ground, over a sea of stratocumulus, and looks toward the setting sun a little below
// the horizon. Cumulus towers rise from the sea, storm towers climb to anvils, and a thin sheet of
// cirrus crosses the high sky. The physical sky gives the sun's path and the air's reddening, and
// timeOfDay gives the sun's light and the exposure for each hour. The clock runs the evening at a
// timelapse's speed: the wind carries the clouds and the towers grow, boil, stand and fade. The
// panel sets the hour, the timelapse, the camera's height, the clouds' speed, the depth of each
// layer, cover, growth, size and the haze (./panel.ts).
import {
	type CloudLayer,
	defineSketch,
	emptyTimeOfDay,
	math,
	type TimeOfDayOptions,
	timeOfDay,
} from '@null3d/engine';
import { interact } from '../lib/interact';
import {
	applyCloudControl,
	type CloudClock,
	type CloudControls,
	cloudPanel,
	cloudSettings,
	START,
	tick,
} from './panel';

/** The sun's path turned about +Y, so that it sets a little right of the view's middle. */
const DAY: TimeOfDayOptions = { heading: -0.25, model: 'physical' };
/** Where the camera stands, in the scene's units. The sky's altitude lifts it over the sea. */
const EYE = [0, 0, 0] as const;
/**
 * A point a metre ahead and a little below the horizon, so a drag turns the view in place and the
 * sea fills the lower part of the view.
 */
const TARGET = [-0.997, -0.08, 0] as const;
/**
 * The clouds' march steps on each preset. The sky is the whole scene, so each preset marches the
 * steps that the engine gives the preset above it, and Low, which phones run, half of Medium's.
 */
const CLOUD_STEPS = { low: 16, medium: 32, high: 48, ultra: 64 } as const;
/**
 * The layered clouds' GPU time in each frame on a desktop at High, in ms, which their budget
 * reports. The engine does not read it. On a Mac at 1280 by 720 the clouds' pass took 7.4 to 8.0 ms.
 */
const CLOUD_MS = 7.5;
/** The lowest share of a preset's steps that the frame-budget governor cuts the clouds to. */
const CLOUD_FLOOR = 0.5;
/**
 * The stops that the exposure opens by at dusk, as a timelapse camera's does, so the blue hour shows
 * its colours. The sky past sunset is about a hundred times darker than at sunset, more than the
 * hour's own exposure makes up for.
 */
const DUSK_STOPS = 3.5;
/** Seconds between two posts of the panel while its hour moves by itself. */
const PANEL_EVERY = 0.5;

/**
 * The scene's four layers: a sea of stratocumulus, cumulus towers that rise from it, storm towers
 * whose old tops spread into anvils, and a thin sheet of cirrus. The panel sets the depths, the
 * cover and the sizes; the rest stay as here.
 */
const sea = {
	kind: 'stratocumulus',
	base: 1500,
	thickness: START.seaDepth,
	coverage: START.cover,
	size: 1800,
} satisfies CloudLayer as CloudLayer & { thickness: number; coverage: number; size: number };
const towers = {
	kind: 'cumulus',
	base: 1200,
	thickness: START.towerDepth,
	coverage: 0.5,
	towers: 0.4,
	top: 4800,
	lifetime: 1200,
	size: 2600,
} satisfies CloudLayer as CloudLayer & { thickness: number; coverage: number; size: number };
const storms = {
	kind: 'cumulonimbus',
	base: 1200,
	thickness: START.stormDepth,
	coverage: 0.18,
	towers: 1,
	top: 10500,
	lifetime: 2400,
	size: 12000,
} satisfies CloudLayer as CloudLayer & { thickness: number; coverage: number; size: number };
const high = {
	kind: 'cirrus',
	base: 9000,
	thickness: 0,
	coverage: 0.4,
	size: 3000,
	opacity: 0.5,
} satisfies CloudLayer as CloudLayer & { thickness: number; coverage: number; size: number };

export default defineSketch(async (ctx) => {
	const { scene, post, page, quality } = ctx;
	// Low and Medium draw the flat layers, and WebGL2 stops at Medium. The demo shows the march,
	// so it asks for it on every preset, with the steps of the preset that runs. The clouds' budget
	// lets the frame-budget governor cut the steps before it lowers the render scale, and hold mode
	// keeps them whole.
	let share = 1;
	const fitClouds = () => {
		const cloudSteps = Math.round(CLOUD_STEPS[quality.preset] * share);
		if (quality.settings.cloudSteps !== cloudSteps) quality.set({ cloudSteps });
	};
	quality.setBudget({
		name: 'clouds',
		ms: CLOUD_MS,
		min: CLOUD_FLOOR,
		onScale: (scale) => {
			share = scale;
			fitClouds();
		},
	});
	quality.onChange(fitClouds);
	post.set({ bloom: { intensity: 0.3, threshold: 1 }, vignette: {} });
	const camera = scene.createPerspectiveCamera({ fov: 35, near: 0.1, far: 100, position: EYE });
	camera.lookAt(...TARGET);
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, {
		target: TARGET,
		minDistance: 1,
		maxDistance: 1,
		enablePan: false,
		enableZoom: false,
	});

	// The layered clouds, at their real heights above the ground, with a light wind that the clock
	// carries. Each frame fills in the sun, the moon, the stars, the haze, the clouds' values and
	// the exposure, so a frame makes no garbage.
	const clouds = {
		layers: [sea, towers, storms, high],
		wind: 0.5,
		windDirection: 90,
		boil: START.growth * 2,
		growth: START.growth * 2,
		seed: 5,
	};
	const day = emptyTimeOfDay();
	const sky = {
		haze: START.haze,
		altitude: START.altitude,
		clouds,
		time: 0,
		sunPosition: day.atmosphere.sunPosition,
		moonPosition: day.atmosphere.moonPosition,
		sunIntensity: 0,
		moonIntensity: 0,
		stars: 0,
	};
	const background = { atmosphere: sky };
	const exposure = { exposure: 1 };

	let state: CloudControls = START;
	const clock: CloudClock = { hour: START.hour, cloud: 0 };
	let posted = Number.NEGATIVE_INFINITY;
	const postPanel = (now: number) => {
		posted = now;
		page.post('hud', { groups: cloudPanel({ ...state, hour: clock.hour }), visible: true });
	};
	page.onMessage((name, value) => {
		const next = applyCloudControl(state, name, value);
		if (next === state) return;
		if (name === 'hour') clock.hour = next.hour;
		state = next;
		postPanel(ctx.time.now);
	});

	// The clock follows the sketch's time from 0, so a held frame, whose time starts at the hold,
	// shows the hour of its own moment.
	let last = 0;
	return {
		onUpdate(dt) {
			view.update(dt);
			tick(clock, state, ctx.time.now - last);
			last = ctx.time.now;
			timeOfDay(clock.hour, DAY, day);
			sky.sunIntensity = day.atmosphere.sunIntensity;
			sky.moonIntensity = day.atmosphere.moonIntensity;
			sky.stars = day.atmosphere.stars;
			cloudSettings(clock, state, sky);
			scene.setBackground(background);
			// The extra stops grow from just before sunset to the blue hour's end, then fade into night.
			const below = -math.radToDeg(Math.asin(day.atmosphere.sunPosition[1]));
			const dusk = math.smoothstep(below, -3, 6) * (1 - math.smoothstep(below, 9, 14));
			exposure.exposure = day.exposure * 2 ** (DUSK_STOPS * dusk);
			post.set(exposure);
			if (ctx.time.now - posted >= (state.playing ? PANEL_EVERY : Number.POSITIVE_INFINITY))
				postPanel(ctx.time.now);
		},
	};
});
