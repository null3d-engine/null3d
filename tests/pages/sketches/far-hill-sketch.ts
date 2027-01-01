// The shadow of a far hill, past the last shadow cascade. A low sun stands behind a hill in a flat
// valley. The terrain casts no shadow maps, so every shade that the hill makes comes from its height
// map. ?view= picks what the camera sees:
// - floor, the default: the hill's shadow across the valley floor, from high above it.
// - floor-band: the near edge of the picture lies in the last cascade's fade band, where a hidden
//   box shades the floor in the shadow map too. The floor must stay dark through the band.
// - air: the hill's shadow through dark volumetric fog, with a shadow distance of 10 m.
// - air-band: the same air with a shadow distance of 100 m, whose fade band of 90 to 100 m lies in the
//   hill's shadow, and a hidden box that shades the middle of the picture up to the band's end. The
//   middle must stay one dark strip: light that leaks through the band shows there. A black wall
//   stands just inside the fog grid's reach, as the air past the grid takes no shadows.
import { defineSketch } from '@null3d/engine';
import { createTerrain, terrainTextures } from '@null3d/terrain';

const params = new URL(import.meta.url).searchParams;
const view = params.get('view') ?? 'floor';
const air = view === 'air' || view === 'air-band';
const SHADOW_DISTANCE: Record<string, number> = {
	floor: 80,
	'floor-band': 284,
	air: 10,
	'air-band': 100,
};
/** How far the fog's grid reaches from the camera, in meters. */
const GRID_REACH = 600;

/** The ground: a hill at the origin, 140 m high, and a flat valley around it. */
const height = (x: number, z: number): number =>
	140 * Math.exp(-((x * x) / (70 * 70) + (z * z) / (80 * 80)));

const ELEVATION = (15 * Math.PI) / 180;

export default defineSketch(async (ctx) => {
	const { scene, quality, textures, geometry, materials } = ctx;
	quality.set({
		landShadowSteps: 24,
		governor: false,
		minRenderScale: 1,
		maxRenderScale: 1,
		...(air ? { fogSlices: 64 as const } : {}),
	});
	scene.setBackground(air ? '#000000' : '#8fb4d8');
	scene.createDirectionalLight({
		direction: [0, -Math.sin(ELEVATION), -Math.cos(ELEVATION)],
		intensity: air ? 5 : 6,
		castShadows: true,
		shadow: { distance: SHADOW_DISTANCE[view] ?? 80, cascades: 1, bias: 0.05, normalBias: 0.05 },
	});
	if (!air) scene.createAmbientLight({ intensity: 0.25 });
	const eye: [number, number, number] = air ? [0, 65, -300] : [0, 260, -420];
	const target: [number, number, number] = air
		? [0, 85, -20]
		: view === 'floor-band'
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
	});
	terrain.update(eye);
	await terrain.ready;
	/** A box that casts into the shadow maps and draws nothing. */
	const hide = (size: [number, number, number], position: [number, number, number]) =>
		scene.createMesh({
			mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
			material: materials.unlit({
				colorWrite: false,
				depthWrite: false,
				shadowSide: 'both',
				color: '#000000',
			}),
			position,
			castShadows: true,
		});
	if (view === 'floor-band') hide([100, 4, 2], [0, 3, -258]);
	if (view === 'air-band') {
		hide([60, 200, 2], [0, 60, eye[2] + 101]);
		scene.createMesh({
			mesh: geometry.box({ width: 1400, height: 900, depth: 2 }),
			material: materials.unlit({ color: '#000000' }),
			position: [0, 0, eye[2] + GRID_REACH * 0.9],
		});
	}
	if (air)
		scene.setFog({
			color: '#000000',
			density: 0.01,
			volumetric: { distance: GRID_REACH, intensity: 2, anisotropy: 0.5 },
		});
	return {};
});
