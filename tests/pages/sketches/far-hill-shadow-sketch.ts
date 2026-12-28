// A valley floor below a hill, seen from high above it, and the same hill at low eye level in dark
// volumetric fog. A low sun stands behind the hill, so the hill's far shadow falls across the
// valley floor, beyond the last shadow cascade, and through the fog's air. The terrain casts no
// shadow maps, so every shade that the hill makes comes from its height map. `?hill=off` removes
// the hill, so the same valley and air lie in the sun. `?far=off` keeps the hill but stops the
// terrain giving the scene its height map, so the far shadow is off. `?fog=on` fills the scene
// with the fog and shortens the cascade range, so the fog's near air lies past its last cascade.
// `?steps=16` and `?steps=32` test the Low and Ultra step counts; 24 is the default. The scene
// sets 32 fog slices, so every GPU tier draws both shadows. `?handover=on` puts the valley floor in
// the last cascade's fade band, and `?box=on` adds a hidden caster that shades the same floor in the
// cascade map, so a pixel sees both shadows at once.
import { defineSketch } from '@null3d/engine';
import { createTerrain, terrainTextures } from '@null3d/terrain';

const params = new URL(import.meta.url).searchParams;
const hill = params.get('hill') !== 'off';
const fog = params.get('fog') === 'on';
const handover = params.get('handover') === 'on';
const box = params.get('box') === 'on';
const steps = Number(params.get('steps') ?? 24) as 16 | 20 | 24 | 32;

/** The ground: a hill at the origin, 140 m high, and a flat valley around it. */
const height = (x: number, z: number): number =>
	hill ? 140 * Math.exp(-((x * x) / (70 * 70) + (z * z) / (80 * 80))) : 0;

const ELEVATION = (15 * Math.PI) / 180;

export default defineSketch(async (ctx) => {
	const { scene, quality, textures, geometry, materials } = ctx;
	quality.set({
		landShadowSteps: steps,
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
		shadow: { distance: fog ? 10 : handover ? 284 : 80, cascades: 1, bias: 0.05, normalBias: 0.05 },
	});
	if (!fog) scene.createAmbientLight({ intensity: 0.25 });
	const eye: [number, number, number] = fog ? [0, 65, -300] : [0, 260, -420];
	const target: [number, number, number] = fog
		? [0, 85, -20]
		: handover
			? [0, 127, -220]
			: [0, 0, -160];
	const camera = scene.createPerspectiveCamera({
		fov: 55,
		near: 1,
		far: 2500,
		position: eye,
		target,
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
	if (handover && box) {
		const hidden = { colorWrite: false, depthWrite: false, shadowSide: 'both' } as const;
		scene.createMesh({
			mesh: geometry.box({ width: 100, height: 4, depth: 2 }),
			material: materials.unlit({ ...hidden, color: '#000000' }),
			position: [0, 3, -258],
			castShadows: true,
		});
	}
	if (fog)
		scene.setFog({
			color: '#000000',
			density: 0.01,
			volumetric: { distance: 600, intensity: 2, anisotropy: 0.5 },
		});
	return {};
});
