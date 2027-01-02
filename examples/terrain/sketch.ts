// Terrain: a mountain lake in a 1.2 km valley, drawn by the terrain add-on. The height field is a
// function of the place, and the ground near the camera draws at about a meter of detail while the
// hills far away draw coarser blocks. Each block moves toward its parent block's surface as the
// camera pulls away, so nothing pops, and a skirt covers the seams.
// The shore grows grass, birches and juniper, and boulders lie along it (shore.ts).
// Grass, gravel, rock and snow each carry a color, a height, a normal, a roughness and an occlusion,
// which the add-on makes in code and packs into two texture arrays. The crag maps its rock from the
// sides, wide patches vary the slopes, no layer shows its repeat, far slopes keep their relief, and
// the shore is dark and wet at the water's edge. `?maps=plain` draws the ground from color maps
// alone, for a comparison.
import { defineSketch, timeOfDay, vec3 } from '@null3d/engine';
import { createTerrain, terrainMaps, terrainTextures } from '@null3d/terrain';
import { createWater } from '@null3d/water';
import { routeStart } from '../lib/cinematic';
import { interact, overLand } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { SEEN } from '../lib/wild';
import { dressShore } from './shore';
import { besideLake, ground, layerWeights, plainLayers, SHORE, SIZE } from './valley';

// A cost page spells one change at a time on the sketch's address: ?morph=off leaves every block
// at its own surface, ?still holds the camera at one point of its circle, and ?follow=off keeps the
// far shadow cascades to their turns.
const params = new URL(import.meta.url).searchParams;
const STILL = params.has('still');
// `?at=<seconds>` starts the camera that far along its circle.
const start = routeStart(params);

export default defineSketch(async (ctx) => {
	const { scene, assets, post, quality, textures, time } = ctx;
	reportLoading(ctx);
	if (params.get('follow') === 'off') void quality.set({ followMovingCasters: false });
	// A low, warm sun from the side, so every fold of the hills throws a shade.
	const day = timeOfDay(16.6, { heading: -1.8, model: 'physical' });
	scene.setBackground({
		atmosphere: { ...day.atmosphere, cloudCoverage: 0.4, aerialPerspective: 3.5 },
	});
	// Low, which phones draw, does without the clouds' shade.
	const shade = () =>
		scene.setCloudShadows(quality.preset === 'low' ? null : { distance: 2500, intensity: 0.8 });
	shade();
	quality.onChange(shade);
	const skyLight = assets.skyEnvironment();
	// No fog color: the haze takes the sky's color in each direction, so the far ridges meet the sky.
	scene.setFog({
		density: 0.0009,
		heightFalloff: 0.02,
		sunGlow: day.fog.sunGlow,
	});
	post.set({
		exposure: day.exposure * 3,
		bloom: { intensity: 0.12, threshold: 1 },
		ao: { radius: 0.7 },
		localExposure: {},
		vignette: { intensity: 0.35 },
		sharpen: 0.3,
	});
	scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: 320, angularSize: 0.0093 },
	});
	const camera = scene.createPerspectiveCamera({ fov: 52, near: 0.3, far: 4000, layers: SEEN });
	scene.setActiveCamera(camera);
	const target = vec3.create();
	/** Poses the camera on its slow circle along the shore, or in the view that a cost page holds. */
	const circle = (now: number): void => {
		const t = STILL ? 1.57 : 3.3 + (now + start) * 0.03;
		const [x, z] = besideLake(t, 13);
		camera.setPosition(x, ground(x, z) + 2.4, z);
		const [ahead, aside] = besideLake(t + 0.55, 14);
		vec3.set(target, ahead, 7, aside);
		camera.lookAt(ahead, 7, aside);
	};
	const view = interact(ctx, camera, {
		target,
		...overLand((x, z) => Math.max(ground(x, z), 0), 150, 500),
		// W, A, S and D move the camera and turn it with Shift, and R and F raise and lower it.
		keyboard: true,
		// When the user stops moving the camera, it eases back onto its circle after a few seconds.
		resumeAfter: 4,
		script: () => circle(time.now),
	});

	// The ground: four layers made in code, with the valley choosing which shows.
	const plain = params.get('maps') === 'plain' ? terrainTextures(textures, { seed: 7 }) : undefined;
	const terrain = createTerrain(ctx, {
		size: SIZE,
		height: ground,
		resolution: 512,
		splat: layerWeights,
		splatResolution: 512,
		steepFaces: true,
		error: 12 * quality.settings.lodThreshold,
		camera,
		...(plain
			? {
					layers: plainLayers(plain),
				}
			: {
					maps: terrainMaps(textures, { layers: ['grass', 'soil', 'rock', 'snow'], seed: 7 }),
					layers: [
						{ tile: 3.5 },
						{ tile: 4 },
						{ tile: 11, farTile: 90, porosity: 0.7, normalStrength: 1.3 },
						{ tile: 9, farTile: 70, variation: 0.25 },
					],
					variation: true,
					wetness: { height: 0, band: 1.1, roughness: 0.32 },
				}),
	});
	if (params.get('morph') === 'off') terrain.setMorph(false);
	const water = createWater(ctx, {
		shapes: { kind: 'lake', shore: SHORE, depth: 9, shoreWidth: 60 },
		// The mirror leaves out the grass and the low plants, which would draw a second time unseen.
		layers: 1,
		ripple: 0.12,
		waveAmplitude: 0.4,
	});

	const wind = await dressShore(ctx, camera);

	// The first view's ground builds while the setup runs, so the first frame never lacks it.
	const eye = vec3.create();
	circle(0);
	camera.getPosition(eye);
	terrain.update(eye);
	await terrain.ready;
	scene.setEnvironment(await skyLight);
	return {
		onUpdate(dt) {
			if (!view.userCamera) circle(time.now);
			camera.getPosition(eye);
			terrain.update(eye);
			water.update();
			wind();
			view.update(dt);
		},
	};
});
