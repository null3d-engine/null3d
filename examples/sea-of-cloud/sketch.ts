// Sea of cloud: a sunset timelapse over the physical sky's layered clouds. The camera stands above
// a sea of stratocumulus and looks a little above the horizon, so a large cumulus fills the view
// while the sun sets behind it. Cumulus towers rise from the sea. The physical sky gives the sun's
// path and the air's reddening, and timeOfDay gives the sun's light and the exposure for each hour.
// The clock runs the afternoon, sunset, the blue hour and the night at a timelapse's speed: the
// wind carries the clouds from the view's right to its left while the towers grow, stand and fade,
// and at still they hold their shapes. The panel sets the hour, its Auto or Manual flow, the
// timelapse's play state and speed, the camera's height, the clouds' speed, cover, growth, size and
// the haze (./panel.ts). The scene's layers, sun path and march settings are in ./layers.ts.
import { defineSketch, emptyTimeOfDay, math, timeOfDay } from '@null3d/engine';
import { interact } from '../lib/interact';
import {
	applyCloudPreset,
	DAY,
	DUSK_STOPS,
	EYE,
	GRADE_STEPS,
	gradeAt,
	LAYERS,
	NIGHT_LIFT,
	NIGHT_MOON,
	NIGHT_STOPS,
	PANEL_EVERY,
	TARGET,
} from './layers';
import {
	applyCloudControl,
	type CloudClock,
	type CloudControls,
	cloudPanel,
	cloudSettings,
	startState,
	tick,
} from './panel';

const START_STATE = startState(new URL(import.meta.url).searchParams);

export default defineSketch(
	async (ctx) => {
		const { scene, post, page, quality, engine } = ctx;
		const rescale = applyCloudPreset(quality, engine.viewport);
		post.set({ bloom: false, vignette: false, grading: gradeAt(0) });
		const camera = scene.createPerspectiveCamera({ fov: 28, near: 0.1, far: 100, position: EYE });
		camera.lookAt(...TARGET);
		scene.setActiveCamera(camera);
		// The look moves from the sunset to the moon as night falls, and the user's own drag takes the
		// camera over at the first gesture. The controls' target follows this point until then.
		const look = [...TARGET] as [number, number, number];
		const view = interact(ctx, camera, {
			target: look,
			minDistance: 1,
			maxDistance: 1,
			enablePan: false,
			enableZoom: false,
		});

		// The layered clouds, at their real heights above the ground, with a wind that carries them
		// across the view. The camera looks toward -X, and its right hand is -Z, so a wind toward +Z
		// moves the sea from the view's right to its left. Each frame fills in the sun, the moon, the
		// stars, the haze, the clouds' values and the exposure, so a frame makes no garbage.
		const clouds = {
			layers: LAYERS,
			wind: 0,
			windDirection: 180,
			boil: START_STATE.growth * 2,
			growth: START_STATE.growth * 2,
			variety: START_STATE.variety,
			definition: START_STATE.definition,
			seed: 5,
		};
		const day = emptyTimeOfDay();
		const sky = {
			haze: START_STATE.haze,
			altitude: START_STATE.altitude,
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

		let state: CloudControls = START_STATE;
		const clock: CloudClock = { hour: START_STATE.hour, cloud: 0, drift: 0 };
		let graded = 0;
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
				rescale(engine.viewport);
				tick(clock, state, ctx.time.now - last);
				last = ctx.time.now;
				timeOfDay(clock.hour, DAY, day);
				sky.sunIntensity = day.atmosphere.sunIntensity;
				sky.moonIntensity = day.atmosphere.moonIntensity * NIGHT_MOON;
				sky.stars = day.atmosphere.stars;
				// The extra stops grow from sunset into the blue hour, and close before the
				// moon's light grows, so the picture only darkens until night. The night stops join once
				// the sun is deep below the horizon, so the moonlit sea stays visible.
				const below = -math.radToDeg(Math.asin(day.atmosphere.sunPosition[1]));
				const nightfall = math.smoothstep(below, 5, 12);
				const dusk = math.smoothstep(below, 0, 7) * (1 - nightfall);
				const night = math.smoothstep(below, 9, 16);
				cloudSettings(clock, state, sky);
				// The view rises above the cloud tops as night falls, so the moon's light shows on the
				// tops instead of leaving the camera under a dark base.
				sky.altitude = state.altitude + night * NIGHT_LIFT;
				scene.setBackground(background);
				const step = Math.round(nightfall * GRADE_STEPS);
				if (step !== graded) {
					graded = step;
					post.set({ grading: gradeAt(step / GRADE_STEPS) });
				}
				// As night falls the view rises above the tops and looks down on them, so the moon's
				// light shows on the faces that the camera sees.
				const nightLook = [-0.98, -0.12, 0] as const;
				for (let k = 0; k < 3; k++) look[k] = TARGET[k] + (nightLook[k] - TARGET[k]) * night;
				if (!view.userCamera) camera.lookAt(look[0], look[1], look[2]);
				view.update(dt);
				exposure.exposure = day.exposure * 2 ** (DUSK_STOPS * dusk + NIGHT_STOPS * night);
				post.set(exposure);
				if (ctx.time.now - posted >= (state.auto ? PANEL_EVERY : Number.POSITIVE_INFINITY))
					postPanel(ctx.time.now);
			},
		};
	},
	{
		// The clouds fill the whole view, so the lowest tier's cuts cannot make a frame cheaper; they
		// only rebuild pipelines, which starts the cloud history again and shows its sampling grid.
		lowestTier: false,
	},
);
