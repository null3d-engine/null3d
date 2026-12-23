// Rolling ground of terrain blocks that casts and receives the sun's shadows, with boxes standing on
// it. A sun near the horizon grazes the ground, where a surface that shadows itself draws stripes.
// ?sun= sets the sun's height above the horizon in degrees, ?angle= its angular size in radians and
// ?filter= the filter's square of texels. ?normalBias= sets the light's bias and ?cast=off stops the
// ground's own shadows, for a frame to compare with. ?view=near looks at thin posts and small stones,
// whose shadows must start at their feet. ?relief= scales the hills and ?objects=off leaves the
// ground bare, for a frame with no shadow but the ground's own, and ?objects=still keeps the objects
// but not their shadows. ?ground=flat and ?ground=folded draw a double-sided mesh for the ground, in
// place of the terrain, or a single-sided one with ?sides=one. ?skirt= sets the depth of the blocks' skirts.
import { defineSketch, math } from '@null3d/engine';
import { createTerrain, terrainTextures } from '@null3d/terrain';

const params = new URL(import.meta.url).searchParams;
const number = (name: string, fallback: number): number => {
	const value = Number(params.get(name) ?? fallback);
	if (!Number.isFinite(value)) throw new Error(`?${name}= must be a number`);
	return value;
};

const GROUND = params.get('ground') ?? 'terrain';
const RELIEF = GROUND === 'flat' ? 0 : number('relief', 1);

/** Low hills with small folds, whose slopes turn past a low sun's edge. */
const ground = (x: number, z: number): number =>
	RELIEF *
	(6 * Math.sin(x * 0.021) * Math.cos(z * 0.017) +
		1.1 * Math.sin(x * 0.11 + z * 0.07) +
		0.25 * Math.sin(x * 0.43 - z * 0.31));

/** A square grid of the ground, `side` meters across, with cells of `cell` meters. */
function floorArrays(side: number, cell: number) {
	const line = side / cell + 1;
	const positions = new Float32Array(line * line * 3);
	const normals = new Float32Array(line * line * 3);
	const indices = new Uint32Array((line - 1) * (line - 1) * 6);
	for (let j = 0, v = 0, i = 0; j < line; j++)
		for (let k = 0; k < line; k++, v++) {
			const [x, z] = [k * cell - side / 2, j * cell - side / 2];
			positions.set([x, ground(x, z), z], v * 3);
			const dx = (ground(x + 0.1, z) - ground(x - 0.1, z)) / 0.2;
			const dz = (ground(x, z + 0.1) - ground(x, z - 0.1)) / 0.2;
			const length = Math.hypot(dx, 1, dz);
			normals.set([-dx / length, 1 / length, -dz / length], v * 3);
			if (j + 1 === line || k + 1 === line) continue;
			indices.set([v, v + line, v + 1, v + 1, v + line, v + line + 1], i);
			i += 6;
		}
	return { positions, normals, indices };
}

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
	const near = params.get('view') === 'near';
	const objects = params.get('objects') !== 'off';
	const objectsCast = params.get('objects') !== 'still';
	const eye = near ? ([12, ground(12, 48) + 1.8, 48] as const) : ([-20, 11, 60] as const);
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		near: 0.3,
		far: 1500,
		position: [...eye],
		target: near ? [14, ground(14, 42) + 0.2, 42] : [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	const cast = params.get('cast') !== 'off';
	if (GROUND === 'terrain') {
		const layers = terrainTextures(ctx.textures, { size: 96, seed: 3 });
		createTerrain(ctx, {
			size: 512,
			height: ground,
			resolution: 256,
			layers: [{ map: layers.soil, tile: 9 }],
			maxLevel: 5,
			camera,
			castShadows: cast,
			...(params.has('skirt') ? { skirt: number('skirt', 0) } : {}),
		}).update([...eye]);
	} else {
		scene.createMesh({
			mesh: ctx.geometry.fromArrays(floorArrays(240, 2)),
			material: ctx.materials.standard({
				color: '#b9b4aa',
				roughness: 0.9,
				doubleSided: !params.has('sides'),
				...(params.get('sides') === 'both' ? { shadowSide: 'both' as const } : {}),
			}),
			castShadows: cast,
			receiveShadows: true,
		});
	}
	const grey = ctx.materials.standard({ color: '#b9b4aa', roughness: 0.9 });
	const box = ctx.geometry.box({ width: 1.5, height: 3, depth: 1.5 });
	for (let k = 0; k < (objects ? 9 : 0); k++) {
		const x = -24 + (k % 3) * 16;
		const z = 40 - Math.floor(k / 3) * 26;
		scene.createMesh({
			mesh: box,
			material: grey,
			position: [x, ground(x, z) + 1.3, z],
			castShadows: objectsCast,
			receiveShadows: true,
		});
	}
	const post = ctx.geometry.box({ width: 0.05, height: 1.2, depth: 0.05 });
	const pebble = ctx.geometry.sphere({ radius: 0.12, widthSegments: 16, heightSegments: 10 });
	for (let k = 0; k < (objects ? 8 : 0); k++) {
		const x = 11.6 + (k % 4) * 1.1;
		const z = 44 - Math.floor(k / 4) * 1.6;
		const stone = k % 2 === 1;
		scene.createMesh({
			mesh: stone ? pebble : post,
			material: grey,
			position: [x, ground(x, z) + (stone ? 0.06 : 0.55), z],
			castShadows: objectsCast,
			receiveShadows: true,
		});
	}
});
