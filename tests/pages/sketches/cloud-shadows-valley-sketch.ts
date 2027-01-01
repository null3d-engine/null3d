// The terrain demo's valley under deep cumulus clouds, in hold mode, for the picture of the clouds'
// shadows in the docs. The clouds stand at a moment when a big one hides the sun from the green
// slope in the middle of the view, while the shore stays lit. `shade=off` draws the same clouds
// without their shadows.
import { defineSketch, timeOfDay } from '@null3d/engine';
import { createTerrain, terrainMaps } from '@null3d/terrain';
import { createWater } from '@null3d/water';
import { besideLake, ground, layerWeights, SHORE, SIZE } from '../../../examples/terrain/valley';

const shade = new URL(import.meta.url).searchParams.get('shade') !== 'off';
/** The camera's place along the shore, as an angle round the lake. */
const PLACE = 1.57;

export default defineSketch(async (ctx) => {
	const { scene, assets, post, textures } = ctx;
	const day = timeOfDay(14, { heading: -1.8, model: 'physical' });
	scene.setBackground(
		{
			atmosphere: {
				...day.atmosphere,
				time: 1225,
				clouds: {
					wind: 6,
					seed: 5,
					layers: [
						{
							kind: 'cumulus',
							base: 450,
							thickness: 500,
							top: 1250,
							size: 500,
							density: 2,
							coverage: 0.45,
						},
					],
				},
			},
		},
		{ intensity: day.skyIntensity },
	);
	scene.setEnvironment(await assets.skyEnvironment(), { intensity: day.skyIntensity * 0.7 });
	scene.setFog({ color: day.fog.color, density: 0.0005, sunGlow: day.fog.sunGlow });
	post.set({ exposure: day.exposure * 4, ao: {} });
	scene.createDirectionalLight({ ...day.light, castShadows: true, shadow: { distance: 320 } });
	if (shade) scene.setCloudShadows({ distance: 1200 });

	const [x, z] = besideLake(PLACE, 13);
	const [ahead, aside] = besideLake(PLACE + 0.55, 14);
	const camera = scene.createPerspectiveCamera({
		fov: 52,
		near: 0.3,
		far: 4000,
		position: [x, ground(x, z) + 2.4, z],
		target: [ahead, 7, aside],
	});
	scene.setActiveCamera(camera);

	const terrain = createTerrain(ctx, {
		size: SIZE,
		height: ground,
		resolution: 512,
		splat: layerWeights,
		splatResolution: 512,
		steepFaces: true,
		camera,
		maps: terrainMaps(textures, { layers: ['grass', 'soil', 'rock', 'snow'], seed: 7 }),
		layers: [
			{ tile: 3.5 },
			{ tile: 4 },
			{ tile: 11, farTile: 90, porosity: 0.7, normalStrength: 1.3 },
			{ tile: 9, farTile: 70, variation: 0.25 },
		],
		variation: true,
		wetness: { height: 0, band: 1.1, roughness: 0.32 },
	});
	const water = createWater(ctx, {
		shapes: { kind: 'lake', shore: SHORE, depth: 9, shoreWidth: 60 },
		ripple: 0.12,
		waveAmplitude: 0.4,
	});
	terrain.update([x, ground(x, z) + 2.4, z]);
	await terrain.ready;
	return { onUpdate: () => water.update() };
});
