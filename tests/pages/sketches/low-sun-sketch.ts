// Rolling ground of terrain blocks that casts and receives the sun's shadows, with boxes standing on
// it. A sun near the horizon grazes the ground, where a surface that shadows itself draws stripes.
// ?sun= sets the sun's height above the horizon in degrees, ?angle= its angular size in radians and
// ?filter= the filter's square of texels. ?normalBias= sets the light's bias and ?cast=off stops the
// ground's own shadows, for a frame to compare with. ?skirt= sets the depth of the blocks' skirts.
import { defineSketch, math } from '@null3d/engine';
import { createTerrain, terrainTextures } from '@null3d/terrain';

const params = new URL(import.meta.url).searchParams;
const number = (name: string, fallback: number): number => {
	const value = Number(params.get(name) ?? fallback);
	if (!Number.isFinite(value)) throw new Error(`?${name}= must be a number`);
	return value;
};

/** Low hills with small folds, whose slopes turn past a low sun's edge. */
const ground = (x: number, z: number): number =>
	6 * Math.sin(x * 0.021) * Math.cos(z * 0.017) +
	1.1 * Math.sin(x * 0.11 + z * 0.07) +
	0.25 * Math.sin(x * 0.43 - z * 0.31);

export default defineSketch((ctx) => {
	const { scene, quality } = ctx;
	quality.set({
		shadowFilter: number('filter', 5) as 3 | 5,
		farCascadeInterval: 1,
		softShadowSamples: 24,
	});
	scene.setBackground('#8fb4d8');
	const height = math.degToRad(number('sun', 6));
	scene.createDirectionalLight({
		direction: [-Math.cos(height) * 0.8, -Math.sin(height), -Math.cos(height) * 0.6],
		intensity: 4,
		castShadows: true,
		shadow: {
			distance: number('distance', 320),
			cascades: 4,
			mapSize: 2048,
			contactDistance: 0,
			angularSize: number('angle', 0),
			...(params.has('normalBias') ? { normalBias: number('normalBias', 0) } : {}),
		},
	});
	scene.createAmbientLight({ intensity: 0.35 });
	const eye = [-20, 11, 60] as const;
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		near: 0.3,
		far: 1500,
		position: [...eye],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	const layers = terrainTextures(ctx.textures, { size: 96, seed: 3 });
	const terrain = createTerrain(ctx, {
		size: 512,
		height: ground,
		resolution: 256,
		layers: [{ map: layers.soil, tile: 9 }],
		maxLevel: 5,
		camera,
		castShadows: params.get('cast') !== 'off',
		...(params.has('skirt') ? { skirt: number('skirt', 0) } : {}),
	});
	const grey = ctx.materials.standard({ color: '#b9b4aa', roughness: 0.9 });
	const box = ctx.geometry.box({ width: 1.5, height: 3, depth: 1.5 });
	for (let k = 0; k < 9; k++) {
		const x = -24 + (k % 3) * 16;
		const z = 40 - Math.floor(k / 3) * 26;
		scene.createMesh({
			mesh: box,
			material: grey,
			position: [x, ground(x, z) + 1.3, z],
			castShadows: true,
			receiveShadows: true,
		});
	}
	terrain.update([...eye]);
});
