// Terrain whose border cuts a hill, with a room under its middle and one inside the hill. Seen from
// the room in the middle, which the ground above must keep dark, or with ?view=dugout from the one
// in the hill, which a low sun must not reach through the hill's cut side. ?view=below looks up at
// the ground's underside and at a steep bank from below. ?sun=off gives the picture without the sun
// and ?cast=off the one without shadows, to compare with. ?maps=on draws the ground with full material maps.
import { defineSketch, math } from '@null3d/engine';
import { createTerrain, terrainMaps, terrainTextures } from '@null3d/terrain';

const params = new URL(import.meta.url).searchParams;
const view = params.get('view') ?? 'cellar';
const SIZE = 128;

/** Level ground that climbs to a hill along the border where the sun stands, past a steep bank. */
const height = (x: number, z: number): number =>
	14 * math.smoothstep(x, 24, 48) +
	3 * math.smoothstep(z, -22, -18) * (1 - math.smoothstep(x, 0, 24)) +
	0.4 * Math.sin(x * 0.3) * Math.cos(z * 0.23);

const VIEWS = {
	cellar: { sun: 50, position: [0, -4, 13], target: [0, -11, 0] },
	dugout: { sun: 9, position: [48, 6, 12], target: [54, 1, -4] },
	below: { sun: 50, position: [-10, -4, -40], target: [-10, 1, -18] },
} as const;

export default defineSketch(async (ctx) => {
	const { scene, geometry, materials, textures } = ctx;
	const shot = VIEWS[view as keyof typeof VIEWS];
	if (!shot) throw new Error(`?view=${view} names no view`);
	scene.setBackground('#203040');
	scene.createAmbientLight({ intensity: 0.6 });
	const sun = math.degToRad(shot.sun);
	const casts = params.get('cast') !== 'off';
	scene.createDirectionalLight({
		direction: [-Math.cos(sun) * 0.96, -Math.sin(sun), -Math.cos(sun) * 0.28],
		intensity: params.get('sun') === 'off' ? 0 : 4,
		castShadows: casts,
		shadow: { distance: 150 },
	});
	const camera = scene.createPerspectiveCamera({
		fov: 55,
		near: 0.1,
		far: 600,
		position: [...shot.position],
		target: [...shot.target],
	});
	scene.setActiveCamera(camera);
	const stone = materials.standard({ color: '#c0c0c0', roughness: 0.9 });
	const box = (size: readonly [number, number, number], at: readonly [number, number, number]) =>
		scene.createMesh({
			mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
			material: stone,
			position: [...at],
			castShadows: casts,
			receiveShadows: true,
		});
	box([30, 1, 30], [0, -11, 0]);
	box([3, 4, 3], [0, -8.5, 0]);
	box([16, 1, 30], [54, 1, 0]);
	const full = params.get('maps') === 'on';
	const soil = full ? undefined : terrainTextures(textures, { size: 64, seed: 3 }).soil;
	const terrain = createTerrain(ctx, {
		size: SIZE,
		height,
		resolution: 129,
		camera,
		castShadows: casts,
		layers: [{ ...(soil ? { map: soil } : {}), tile: 6 }],
		splat: (_x, _z, out) => {
			out[0] = 1;
			out[1] = out[2] = out[3] = 0;
		},
		...(full ? { maps: terrainMaps(textures, { size: 64, layers: ['soil'] }) } : {}),
	});
	terrain.update([...shot.position]);
	await terrain.ready;
});
