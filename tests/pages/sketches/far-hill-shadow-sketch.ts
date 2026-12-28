// A valley floor below a hill, seen from high above it, and the same hill at low eye level in dark
// volumetric fog. A low sun stands behind the hill, so the hill's far shadow falls across the
// valley floor, beyond the last shadow cascade, and through the fog's air. The terrain casts no
// shadow maps, so every shade that the hill makes comes from its height map. `?hill=off` removes
// the hill, so the same valley and air lie in the sun. `?far=off` keeps the hill but stops the
// terrain giving the scene its height map, so the far shadow is off. `?fog=on` fills the scene
// with the fog and shortens the cascade range, so the fog's near air lies past its last cascade.
// The scene sets the trace to 24 steps and 32 fog slices, so every GPU tier draws both shadows.
import { defineSketch } from '@null3d/engine';
import { createTerrain, terrainTextures } from '@null3d/terrain';

const params = new URL(import.meta.url).searchParams;
const hill = params.get('hill') !== 'off';
const fog = params.get('fog') === 'on';

/** The ground: a hill at the origin, 140 m high, and a flat valley around it. */
const height = (x: number, z: number): number =>
	hill ? 140 * Math.exp(-((x * x) / (70 * 70) + (z * z) / (80 * 80))) : 0;

const ELEVATION = (15 * Math.PI) / 180;

export default defineSketch(async (ctx) => {
	const { scene, quality, textures } = ctx;
	quality.set({
		landShadowSteps: 24,
		governor: false,
		minRenderScale: 1,
		maxRenderScale: 1,
		...(fog ? { fogSlices: 32 as const } : {}),
	});
	scene.setBackground(fog ? '#000000' : '#8fb4d8');
	scene.createDirectionalLight({
		direction: [0, -Math.sin(ELEVATION), -Math.cos(ELEVATION)],
		intensity: fog ? 5 : 6,
		castShadows: true,
		shadow: { distance: fog ? 10 : 80, cascades: 1, bias: 0.05, normalBias: 0.05 },
	});
	if (!fog) scene.createAmbientLight({ intensity: 0.25 });
	const eye: [number, number, number] = fog ? [0, 25, -300] : [0, 260, -420];
	const camera = scene.createPerspectiveCamera({
		fov: 55,
		near: 1,
		far: 2500,
		position: eye,
		target: fog ? [0, 45, -20] : [0, 0, -160],
	});
	scene.setActiveCamera(camera);
	const maps = terrainTextures(textures, { size: 32, seed: 5 });
	const terrain = createTerrain(ctx, {
		size: 900,
		height,
		resolution: 129,
		camera,
		maxLevel: 5,
		error: 24,
		layers: [{ map: maps.soil, tile: 8, roughness: 0.95 }],
		castShadows: false,
		farShadows: params.get('far') !== 'off',
	});
	terrain.update(eye);
	await terrain.ready;
	if (fog)
		scene.setFog({
			color: '#000000',
			density: 0.01,
			volumetric: { distance: 600, intensity: 2, anisotropy: 0.5 },
		});
	return {};
});
