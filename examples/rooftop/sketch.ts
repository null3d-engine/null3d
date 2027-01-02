// Cloth in the wind: a rooftop at the end of the day, with washing on two lines, an awning over the
// door, a flag on its pole and bunting between them, all from the cloth add-on. The low sun stands
// behind the washing, so the light comes through the sheets and the folds draw themselves on it. A
// solver on the job workers moves the pieces near the camera, and the vertex shader bends the ones
// far from it. The place is made in code (./town.ts, ./build.ts).
import { createCloth } from '@null3d/cloth';
import { defineSketch, timeOfDay } from '@null3d/engine';
import { createWind } from '@null3d/wind';
import { interact } from '../lib/interact';
import { palmFlag } from '../lib/palm-flag';
import { DOOR, LINE_ENDS, LINE_MIDDLE, LINE_TOP, rooftop } from './town';

/** The point that the camera looks at, among the washing. */
const TARGET = [0, 1.6, -2] as const;

/** Turns the sun's path, so that it sets behind the washing. */
const HEADING = -0.75;
/** Where a gust starts, upwind of the lines, and how hard it blows. */
const GUST_AT = [-6, 2] as const;
const GUST_STRENGTH = 16;

export default defineSketch(async (ctx) => {
	const { scene, assets, post, time, input, page } = ctx;
	const day = timeOfDay(16.6, { heading: HEADING });
	scene.setBackground(
		{ sky: { ...day.sky, cloudCoverage: 0.25 } },
		{ intensity: day.skyIntensity },
	);
	scene.setEnvironment(await assets.skyEnvironment(), { intensity: day.skyIntensity });
	scene.setFog({ ...day.fog, density: 0.0016, heightFalloff: 0.008 });
	scene.createDirectionalLight({ ...day.light, castShadows: true, shadow: { distance: 70 } });
	scene.createAmbientLight(day.ambient);
	post.set({
		exposure: day.exposure * 1.4,
		bloom: { intensity: 0.12, threshold: 1.4 },
		ao: { radius: 0.5 },
		vignette: {},
		grading: { saturation: 1.06 },
	});

	const camera = scene.createPerspectiveCamera({ fov: 44, near: 0.1, far: 2500 });
	camera.setPosition(0.7, 1.65, 4.6);
	camera.lookAt(...TARGET);
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, { target: TARGET });
	rooftop(ctx);

	// The wind add-on sends the visitor's gust through the air to the cloth. Its air matches the
	// cloth add-on's plain wind, so the pieces move the same until someone triggers a gust.
	const wind = createWind(ctx, {
		camera,
		box: 0,
		air: {
			speed: 4,
			heading: -0.35,
			ground: 0.5,
			seed: 3,
			gustStrength: 2.5,
			swirl: 2.5,
			swirlScale: 0.08,
			swirlDrift: 1.2,
		},
	});
	const cloth = createCloth(ctx, { camera, wind });
	const [left, right] = LINE_ENDS;
	/** Hangs one piece of washing on the front or the back line, `x` from the left post. */
	const wash = (x: number, line: number, width: number, drop: number, look: object) => {
		const z = LINE_MIDDLE + line * 0.68;
		const [l, r, top] = [left + x, left + x + width, LINE_TOP - 0.05];
		cloth.sheet({
			corners: [
				[l, top, z],
				[r, top, z],
				[r, top - drop, z],
				[l, top - drop, z],
			],
			pegs: '#b98b52',
			exposure: 0.55,
			...look,
		});
	};
	wash(0.3, 1, 1.6, 1.45, { color: '#f1ece0', through: 0.45 });
	wash(2.12, 1, 0.55, 0.9, { colors: ['#7c5b86', '#efe6d2', '#c9a24b', '#efe6d2'] });
	wash(3.35, 1, 1.35, 1.25, { color: '#4f7f96', through: 0.4 });
	wash(0.35, -1, 1.2, 1.2, { color: '#f4f0e6', through: 0.45 });
	wash(2.05, -1, 1.5, 1.4, { color: '#dd9a35', through: 0.45 });
	for (const line of [-1, 1])
		cloth.rope({
			from: [left, LINE_TOP, LINE_MIDDLE + line * 0.68],
			to: [right, LINE_TOP, LINE_MIDDLE + line * 0.68],
			sag: 0.03,
			radius: 0.004,
			color: '#d8d2c2',
		});
	cloth.awning({
		at: [DOOR.x, 2.6, DOOR.z],
		width: 2,
		depth: 1.05,
		drop: 0.45,
		colors: ['#efe6d2', '#2f6f6a'],
	});
	cloth.flag({ at: [-4.7, 4.7, -4], size: [1.7, 1], map: palmFlag(ctx.textures, 680, 400) });
	cloth.bunting({
		from: [-4.7, 3.55, -4],
		to: [2, 3, DOOR.z - 0.1],
		sag: 0.4,
		pennants: 20,
		colors: ['#c8443c', '#e6b23a', '#3b7a72', '#f2ead8'],
	});

	return {
		onUpdate(dt: number) {
			if (input.wasPressed('KeyG')) {
				wind.gust(GUST_AT, GUST_STRENGTH);
				page.post('toast', 'Gust');
			}
			// A slow drift, so the light moves through the sheets until the user takes the camera.
			if (!view.userCamera) {
				camera.setPosition(0.7 - 0.5 * Math.sin(time.now * 0.12), 1.65, 4.6);
				camera.lookAt(...TARGET);
			}
			view.update(dt);
			wind.update();
			cloth.update();
		},
	};
});
