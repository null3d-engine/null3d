// Light shafts: a path through an old beech wood at golden hour. The fog is volumetric, so the low
// sun's light falls through the gaps between the trunks in rays, and the trunks' shadows cut dark
// lanes through the mist. Two boxes of local mist hold thicker air along the path, and drift and
// billow with their own noise, while the air around them stays thinner. The sun stands still, so
// the rays keep their places while the camera moves. The fog's density and height falloff say where
// the air holds mist; its volumetric option lights it. The wood itself, its floor, trees, ferns and
// rocks, is in wood.ts.
import { defineSketch, timeOfDay, vec3 } from '@null3d/engine';
import { type CameraBounds, keepInside } from '../lib/cinematic';
import { interact } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { createWood, height, pathX } from './wood';

/** The hour that the sun stands at, low enough to shine between the trunks. */
const GOLDEN = 17.2;
/** The share of the sky's color that the mist keeps in shade, so the sunlit air stands out. */
const SHADE = 0.5;
/** How much of the sun's light the mist scatters, above the sky's, so the shafts stand out. */
const SHAFT = 3.8;
/** What the camera looks at down the path. */
const TARGET = [0, 2.6, -20] as const;
/** Where the user's camera may go: above the rolling floor, and short of the wood's edges. */
const BOUNDS: CameraBounds = {
	center: [TARGET[0], TARGET[2]],
	focus: 10,
	focusHeight: [1, 6],
	distance: 42,
	ground: height,
	clearance: 0.5,
};

export default defineSketch(async (ctx) => {
	const { scene, assets, post, time } = ctx;
	reportLoading(ctx);
	// The sun's path turned about +Y so that it sets ahead of the camera, a little to the left.
	const day = timeOfDay(GOLDEN, { heading: -Math.PI / 2 + 0.3, model: 'physical' });
	post.set({
		exposure: day.exposure * 3,
		bloom: { intensity: 0.2, threshold: 1 },
		ao: { radius: 0.6 },
		localExposure: {},
		vignette: { intensity: 0.4 },
		sharpen: 0.25,
	});
	scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: 70, angularSize: 0.0093 },
	});
	// The sky lights the wood too, through an environment map made from it.
	scene.setBackground({ atmosphere: { ...day.atmosphere, cloudCoverage: 0.15 } });
	const skyLight = assets.skyEnvironment();
	const [r, g, b] = day.fog.color;
	scene.setFog({
		color: [r * SHADE, g * SHADE, b * SHADE],
		sunGlow: day.fog.sunGlow,
		density: 0.02,
		height: 0,
		heightFalloff: 0.1,
		volumetric: { intensity: SHAFT, anisotropy: 0.7, distance: 60 },
		// Local mist along the path: two low boxes whose edges fade, whose density wanders with noise
		// and drifts slowly across the sun's rays.
		volumes: [
			{
				center: [0.3, 1.4, -2],
				size: [8, 3, 14],
				density: 0.02,
				softness: 1.5,
				noise: 0.55,
				drift: [0.25, 0, 0.05],
			},
			{
				center: [0, 1.7, -22],
				size: [9, 3.4, 16],
				density: 0.018,
				softness: 1.6,
				noise: 0.6,
				drift: [0.2, 0, -0.04],
			},
		],
	});
	const camera = scene.createPerspectiveCamera({ fov: 52, far: 1500, position: [0, 1.7, 14] });
	camera.lookAt(...TARGET);
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, {
		target: TARGET,
		maxDistance: BOUNDS.distance,
		// Low enough to look up into the crowns, and never at the bare sky.
		maxPolarAngle: 1.95,
	});
	const position = vec3.create();
	const wood = await createWood(ctx, camera);
	camera.getPosition(position);
	wood.update(position);
	await wood.ready;

	scene.setEnvironment(await skyLight, { intensity: 0.9 });
	return {
		onUpdate(dt) {
			if (!view.userCamera) {
				// The camera walks slowly down the path and back.
				const walk = 14 - 9 * (0.5 - 0.5 * Math.cos(time.now * 0.08));
				camera.setPosition(pathX(walk) * 0.7, 1.7, walk);
				camera.lookAt(...TARGET);
			}
			view.update(dt);
			camera.getPosition(position);
			wood.update(position);
			if (!view.userCamera) return;
			// A camera that the user takes under the floor rises back over it along its orbit.
			const { target } = view.controls;
			if (!keepInside(BOUNDS, target, position)) return;
			camera.setPosition(position[0], position[1], position[2]);
			camera.lookAt(target[0], target[1], target[2]);
		},
	};
});
