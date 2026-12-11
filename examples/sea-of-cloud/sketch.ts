// Sea of cloud: a sunset timelapse under the engine's volumetric clouds. The physical sky gives the
// sun's path, the air's reddening and the earth's shadow, and timeOfDay gives the sun's light and
// the exposure for each hour. The sky's cloud tier marches a noise volume along each ray, so the
// clouds' tops catch the low sun, their bases stay in shade, and their edges glow toward it. The
// clock runs the evening at a timelapse's speed: the wind carries the clouds, they swell and fade
// in a slow cycle, and they thin after sunset. The panel sets the hour, the timelapse, the clouds'
// speed, thickness, cover, growth and size, and the haze (./panel.ts).
import {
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
/** The camera's height above the ground, in meters, and where it stands and looks. */
const ALTITUDE = 2200;
const EYE = [0, 0, 0] as const;
/** A point a metre ahead, a little above the horizon, so a drag turns the view in place. */
const TARGET = [-0.98, 0.19, 0] as const;
/** The fewest march steps that the clouds take, so every preset draws them as a volume. */
const CLOUD_STEPS = 64;
/**
 * The stops that the exposure opens by at dusk, as a timelapse camera's does, so the blue hour shows
 * its colours. The sky past sunset is about a hundred times darker than at sunset, more than the
 * hour's own exposure makes up for.
 */
const DUSK_STOPS = 3.5;
/** Seconds between two posts of the panel while its hour moves by itself. */
const PANEL_EVERY = 0.5;

export default defineSketch(async (ctx) => {
	const { scene, post, page, quality } = ctx;
	// Low and Medium draw the flat cloud layer, and WebGL2 stops at Medium. The demo shows the
	// volumetric tier, so it asks for the march on every preset.
	if (quality.settings.cloudSteps < CLOUD_STEPS) quality.set({ cloudSteps: CLOUD_STEPS });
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

	// The air over a high ridge, with low clouds. Each frame fills in the sun, the moon, the stars,
	// the haze and the clouds' settings, so a frame makes no garbage.
	const day = emptyTimeOfDay();
	const sky = {
		haze: START.haze,
		altitude: ALTITUDE,
		cloudElevation: 0.85,
		cloudScale: 0,
		cloudCoverage: 0,
		cloudDensity: 0,
		cloudSpeed: 0,
		time: 0,
		sunPosition: day.atmosphere.sunPosition,
		moonPosition: day.atmosphere.moonPosition,
		sunIntensity: 0,
		moonIntensity: 0,
		stars: 0,
	};

	let state: CloudControls = START;
	const clock: CloudClock = { hour: START.hour, drift: 0, growth: 0 };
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
			scene.setBackground({ atmosphere: sky });
			// The extra stops grow from just before sunset to the blue hour's end, then fade into night.
			const below = -math.radToDeg(Math.asin(day.atmosphere.sunPosition[1]));
			const dusk = math.smoothstep(below, -3, 6) * (1 - math.smoothstep(below, 9, 14));
			post.set({ exposure: day.exposure * 2 ** (DUSK_STOPS * dusk) });
			if (ctx.time.now - posted >= (state.playing ? PANEL_EVERY : Number.POSITIVE_INFINITY))
				postPanel(ctx.time.now);
		},
	};
});
