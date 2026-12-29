// Impostors and merged far geometry: a forest over wooded hills in the late afternoon. Every tree
// past the hand-over is one card, which blends the three pictures of the tree nearest the view and takes the
// scene's own sun, so a card follows a moving sun as its model does. The trees' pictures come from
// files that a build baked. The boulders between them are made in code and drawn three ways: an
// instance batch near, one merged mesh per cell of ground in the middle, and cards from pictures that
// the sketch bakes at its start. Press L for models in place of the trees' cards, and T to turn the sun.
import { defineSketch, timeOfDay, vec3 } from '@null3d/engine';
import { interact, overLand } from '../lib/interact';
import { createPinewood, flight, hills, WOOD } from '../lib/pinewood';
import { reportLoading } from '../lib/progress';
import { layBoulders, turnSun } from './forest';

/** Where the full models of the trees hand over to their cards, in meters. */
const HAND_OVER = 130;

export default defineSketch(async (ctx) => {
	const { scene, assets, materials, post, input, time, page } = ctx;
	reportLoading(ctx);
	// The same afternoon as the levels of detail demo's, seen from higher up.
	const day = timeOfDay(15.5, { heading: -0.9, model: 'physical' });
	scene.setBackground({
		atmosphere: { ...day.atmosphere, cloudCoverage: 0.3, aerialPerspective: 3 },
	});
	const skyLight = assets.skyEnvironment();
	const [r, g, b] = day.fog.color;
	scene.setFog({
		color: [r * 0.6, g * 0.6, b * 0.6],
		density: 0.002,
		heightFalloff: 0.03,
		sunGlow: day.fog.sunGlow,
	});
	post.set({
		exposure: day.exposure * 3.6,
		bloom: { intensity: 0.14, threshold: 1 },
		ao: { radius: 0.6 },
		localExposure: {},
		vignette: { intensity: 0.35 },
		sharpen: 0.25,
	});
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
	// T sweeps the sun, and the cards' light follows it: the bake holds no sun at all.
	let sweeping = false;
	let hour = 0.35;
	scene.setEnvironment(await skyLight);
	return {
		onUpdate(dt) {
			if (input.wasPressed('KeyT')) {
				sweeping = !sweeping;
				page.post('toast', `Sun sweep: ${sweeping ? 'on' : 'off'}`);
			}
			if (sweeping) {
				hour = (hour + dt * 0.03) % 1;
				turnSun(sun, hour);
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
