// Impostors and merged far geometry: a forest over wooded hills in the late afternoon. Every tree
// past the hand-over is one card, which blends the three pictures of the tree nearest the view and takes the
// scene's own sun, so a card follows a moving sun as its model does. The trees' pictures come from
// files that a build baked. The boulders between them are made in code and drawn three ways: an
// instance batch near, one merged mesh per cell of ground in the middle, and cards from pictures that
// the sketch bakes at its start. Press L for models in place of the trees' cards. Press T to sweep the
// sun from morning to evening and back, and watch the far cards relight as the models do.
import { defineSketch, timeOfDay, vec3 } from '@null3d/engine';
import { followDay } from '../lib/day';
import { interact, overLand } from '../lib/interact';
import { createPinewood, flight, hills, WOOD } from '../lib/pinewood';
import { reportLoading } from '../lib/progress';
import { layBoulders } from './forest';

/** Where the full models of the trees hand over to their cards, in meters. */
const HAND_OVER = 130;
/** The sun's path and the hour the demo opens at. */
const PATH = { heading: -0.9, model: 'physical' } as const;
const OPENING_HOUR = 15.5;
/** The daylight hours that the sun sweeps between, and how fast it crosses them. */
const [FIRST_HOUR, LAST_HOUR] = [7, 17];
const HOURS_PER_SECOND = 1.2;

export default defineSketch(async (ctx) => {
	const { scene, assets, materials, post, input, time, page } = ctx;
	reportLoading(ctx);
	// The same afternoon as the levels of detail demo's, seen from higher up.
	const day = timeOfDay(OPENING_HOUR, PATH);
	const sky = { atmosphere: { ...day.atmosphere, cloudCoverage: 0.3, aerialPerspective: 3 } };
	scene.setBackground(sky);
	const skyLight = assets.skyEnvironment();
	// No fog color, so the haze over the far wood takes the sky's color.
	scene.setFog({
		density: 0.002,
		heightFalloff: 0.03,
		sunGlow: day.fog.sunGlow,
	});
	const grade = {
		exposure: day.exposure * 3.6,
		bloom: { intensity: 0.14, threshold: 1 },
		ao: { radius: 0.6 },
		localExposure: {},
		vignette: { intensity: 0.35 },
		sharpen: 0.25,
	};
	post.set(grade);
	const sun = scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: 170, angularSize: 0.0093 },
	});
	const camera = scene.createPerspectiveCamera({ fov: 50, near: 0.3, far: 6000 });
	scene.setActiveCamera(camera);
	const [eye, look] = [vec3.create(), vec3.create()];
	/** The flight keeps high, between the tallest crowns and over them, where the most cards show. */
	const fly = (now: number) => {
		flight(now * 0.8 + 17, eye, look);
		eye[1] += 9;
		look[1] += 17;
	};
	fly(time.now);
	const view = interact(ctx, camera, { target: look, ...overLand(hills, 160, WOOD) });
	const forest = await createPinewood(ctx, camera, { switchDistance: HAND_OVER });
	layBoulders(ctx, forest.trees, materials.standard({ vertexColors: true, roughness: 0.92 }));
	forest.update(eye);
	await forest.ready;

	let cardsOn = true;
	// T sweeps the sun through the day, and the sky and the cards' light follow it: the bake holds
	// no sun at all.
	let sweeping = false;
	let hour = OPENING_HOUR;
	let towardsEvening = true;
	scene.setEnvironment(await skyLight);
	return {
		onUpdate(dt) {
			if (input.wasPressed('KeyT')) {
				sweeping = !sweeping;
				page.post(
					'toast',
					sweeping
						? 'Sun sweep on: far cards relight with the sun, as the models do'
						: 'Sun sweep paused',
				);
			}
			// The sky environment map keeps the opening 15:30 sky while the sun sweeps. The sun, sky
			// background, fog glow and exposure follow the hour, as in the time-of-day demo.
			if (sweeping) {
				hour += (towardsEvening ? 1 : -1) * dt * HOURS_PER_SECOND;
				if (hour >= LAST_HOUR) {
					hour = LAST_HOUR;
					towardsEvening = false;
				} else if (hour <= FIRST_HOUR) {
					hour = FIRST_HOUR;
					towardsEvening = true;
				}
				timeOfDay(hour, PATH, day);
				followDay(sun, day);
				Object.assign(sky.atmosphere, day.atmosphere);
				scene.setBackground(sky);
				scene.setFog({ density: 0.002, heightFalloff: 0.03, sunGlow: day.fog.sunGlow });
				grade.exposure = day.exposure * 3.6;
				post.set(grade);
			}
			if (input.wasPressed('KeyL')) {
				cardsOn = !cardsOn;
				forest.setCards(cardsOn);
				page.post('toast', `Far cards: ${cardsOn ? 'on' : 'off, every tree draws as a model'}`);
			}
			if (!view.userCamera) {
				fly(time.now);
				camera.setPosition(eye[0], eye[1], eye[2]);
				camera.lookAt(look[0], look[1], look[2]);
			}
			view.update(dt);
			camera.getPosition(eye);
			forest.update(eye);
		},
	};
});
