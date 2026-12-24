// Terrain: a mountain lake in a 1.2 km valley, drawn by the terrain add-on. The height field is a
// function of the place, and the ground near the camera draws at about a meter of detail while the
// hills far away draw coarser blocks. Each block moves toward its parent block's surface as the
// camera pulls away, so nothing pops, and a skirt covers the seams.
// Grass, gravel, rock and snow each carry a color, a height, a normal, a roughness and an occlusion,
// which the add-on makes in code and packs into two texture arrays. The crag maps its rock from the
// sides, wide patches vary the slopes, no layer shows its repeat, far slopes keep their relief, and
// the shore is dark and wet at the water's edge. `?maps=plain` draws the ground from color maps
// alone, for a comparison.
import { defineSketch, timeOfDay, vec3 } from '@null3d/engine';
import { groundedMaterial, groundPicture } from '@null3d/engine/ground';
import { createTerrain, terrainMaps, terrainTextures } from '@null3d/terrain';
import { createWater } from '@null3d/water';
import { routeStart } from '../lib/cinematic';
import { interact } from '../lib/interact';
import { textureSet } from '../lib/procedural';
import {
	BOULDER_SHAPES,
	BOULDERS,
	besideLake,
	ground,
	layerWeights,
	SHORE,
	SIZE,
	stoneTexel,
} from './valley';

// A cost page spells one change at a time on the sketch's address: ?morph=off leaves every block
// at its own surface, ?still holds the camera at one point of its circle, and ?follow=off keeps the
// far shadow cascades to their turns.
const params = new URL(import.meta.url).searchParams;
const STILL = params.has('still');
// `?at=<seconds>` starts the camera that far along its circle.
const start = routeStart(params);

export default defineSketch(async (ctx) => {
	const { scene, assets, geometry, materials, post, quality, textures, time } = ctx;
	if (params.get('follow') === 'off') void quality.set({ followMovingCasters: false });
	const day = timeOfDay(15.4, { heading: -1.8 });
	scene.setBackground(
		{ sky: { ...day.sky, cloudCoverage: 0.35 } },
		{ intensity: day.skyIntensity },
	);
	scene.setEnvironment(await assets.skyEnvironment(), { intensity: day.skyIntensity });
	scene.setFog({ color: day.fog.color, density: 0.0005, sunGlow: day.fog.sunGlow });
	post.set({
		exposure: day.exposure * 1.7,
		bloom: { intensity: 0.12, threshold: 1 },
		ao: {},
		vignette: {},
	});
	scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: 320 },
	});
	const camera = scene.createPerspectiveCamera({ fov: 52, near: 0.3, far: 4000 });
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, { target: [0, 6, 0], groundY: 0 });

	// The ground: four layers made in code, with the valley choosing which shows.
	const plain = params.get('maps') === 'plain' ? terrainTextures(textures, { seed: 7 }) : undefined;
	const terrain = createTerrain(ctx, {
		size: SIZE,
		height: ground,
		resolution: 512,
		splat: layerWeights,
		splatResolution: 512,
		steepFaces: true,
		error: 10 * quality.settings.lodThreshold,
		camera,
		...(plain
			? {
					layers: [
						{ map: plain.grass, tile: 6, heightFrom: 'alpha' as const },
						{ map: plain.soil, tile: 11, heightFrom: 'alpha' as const },
						{ map: plain.rock, tile: 7, roughness: 0.85, heightFrom: 'alpha' as const },
						{ map: plain.snow, tile: 14, roughness: 0.7, heightFrom: 'alpha' as const },
					],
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
		ripple: 0.12,
		waveAmplitude: 0.4,
	});

	// Boulders seated on the ground, each where the height field says the ground is. The ground's own
	// maps climb their feet, where the ground has maps to lend.
	const stoneMaps = textureSet(textures, 256, stoneTexel);
	const stone = plain
		? materials.standard({ ...stoneMaps, roughness: 1 })
		: groundedMaterial(ctx, {
				ground: groundPicture(ctx, terrain.ground()),
				map: stoneMaps.map,
				normalMap: stoneMaps.normalMap,
				roughness: 0.88,
				height: 0.12,
			});
	BOULDER_SHAPES.forEach((shape, k) => {
		const own = BOULDERS.filter((boulder) => boulder.shape === k);
		const batch = scene.createInstances(geometry.fromArrays(shape), own.length, {
			material: stone,
			castShadows: true,
			receiveShadows: true,
		});
		own.forEach(({ x, y, z, turn, size }, row) => {
			batch.positions.set([x, y, z], row * 3);
			batch.rotations.set([0, Math.sin(turn / 2), 0, Math.cos(turn / 2)], row * 4);
			batch.scales.set([size, size, size], row * 3);
		});
		batch.markDirty();
	});

	/** Poses the camera on its slow circle along the shore, or in the view that a cost page holds. */
	const circle = (now: number): void => {
		const t = STILL ? 1.57 : 3.3 + (now + start) * 0.03;
		const [x, z] = besideLake(t, 13);
		camera.setPosition(x, ground(x, z) + 2.4, z);
		const [ahead, aside] = besideLake(t + 0.55, 14);
		camera.lookAt(ahead, 7, aside);
	};

	// The first view's ground builds while the setup runs, so the first frame never lacks it.
	const eye = vec3.create();
	circle(0);
	camera.getPosition(eye);
	terrain.update(eye);
	await terrain.ready;
	return {
		onUpdate(dt) {
			if (!view.userCamera) circle(time.now);
			camera.getWorldPosition(eye);
			terrain.update(eye);
			water.update();
			view.update(dt);
		},
	};
});
