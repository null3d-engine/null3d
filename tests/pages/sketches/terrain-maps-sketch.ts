// The terrain add-on's full material maps, in hold mode: a shore under a cliff, with grass, soil,
// rock and sand that each carry a color, a height, a normal, a roughness and an occlusion. The low
// sun rakes the ground, so the normals show; the cliff maps its layers from the sides; wide patches
// vary the slopes; and the ground darkens and shines toward the water line.
//
// Each switch turns one part off, so a test compares the part with its absence: `surface=off`
// drops the normals, the roughness and the occlusion, `variation=off` the patches, `wetness=off`
// the wet ground, `steep=off` the maps from the sides, and `repeat=on` shows the maps' repeat.
// `layers=files` packs two layers of maps given as texels, as a page does with maps of its own.
import { defineSketch } from '@null3d/engine';
import { createTerrain, type TerrainLayerMaps, terrainMaps } from '@null3d/terrain';

const switches = new URL(import.meta.url).searchParams;
const off = (name: string) => switches.get(name) === 'off';
const SIZE = 256;
/** The height of the water line. */
const WATER = 1;

/** The height of the ground: a beach that climbs from the water to a cliff, then rolling land. */
function ground(x: number, z: number): number {
	const shore = z + 10 * Math.sin(x * 0.045) + 3 * Math.sin(x * 0.13);
	const beach = 5 - shore * 0.11;
	const cliff = 22 / (1 + Math.exp((shore + 24) * 0.55));
	const knolls = 1.6 * Math.sin(x * 0.09 + 1) * Math.cos(z * 0.11);
	return beach + cliff + knolls * Math.min(1, Math.max(0, (12 - shore) / 30));
}

const step = (value: number, low: number, high: number) => {
	const t = Math.min(Math.max((value - low) / (high - low), 0), 1);
	return t * t * (3 - 2 * t);
};

/** Grass on the land, soil toward the cliff's edge, rock on the cliff and sand on the beach. */
function splat(x: number, z: number, out: number[]): void {
	const rise = Math.abs(ground(x, z + 0.5) - ground(x, z - 0.5));
	const rock = step(rise, 0.5, 1.1);
	const sand = 1 - step(ground(x, z), 3.4, 5);
	const soil = step(rise, 0.16, 0.4);
	out[0] = (1 - rock) * (1 - sand) * (1 - soil);
	out[1] = (1 - rock) * (1 - sand) * soil;
	out[2] = rock;
	out[3] = (1 - rock) * sand;
}

/** A layer of maps made here: studs in rows over a flat color, with the height in alpha. */
function studs(size: number, color: readonly [number, number, number]): TerrainLayerMaps {
	const texels = new Uint8Array(size * size * 4);
	for (let i = 0; i < size * size; i++) {
		const u = (((i % size) / size) * 4) % 1;
		const v = ((Math.floor(i / size) / size) * 4) % 1;
		const stud = Math.max(0, 1 - 9 * ((u - 0.5) ** 2 + (v - 0.5) ** 2));
		texels.set(color, i * 4);
		texels[i * 4 + 3] = Math.round(60 + 190 * Math.sqrt(stud));
	}
	return { color: texels, relief: 0.05 };
}

export default defineSketch(async (ctx) => {
	const { scene } = ctx;
	scene.setBackground('#a9c1d6');
	scene.createDirectionalLight({
		direction: [0.8, -0.72, -0.5],
		color: '#ffe9c8',
		intensity: 5,
		castShadows: true,
	});
	scene.createAmbientLight({ color: '#b9cfe8', intensity: 1 });
	const high = switches.get('view') === 'high';
	const eye: [number, number, number] = high ? [-30, 70, 110] : [-34, 4.2, 40];
	const camera = scene.createPerspectiveCamera({
		fov: 52,
		near: 0.2,
		far: 900,
		position: eye,
		target: high ? [0, 0, -10] : [4, 2.2, 14],
	});
	scene.setActiveCamera(camera);

	const files = switches.get('layers') === 'files';
	const size = Number(switches.get('size') ?? 256);
	const packed = terrainMaps(ctx.textures, {
		size,
		seed: 3,
		layers: files
			? [studs(size, [96, 116, 60]), 'soil', studs(size, [128, 120, 112]), 'sand']
			: ['grass', 'soil', 'rock', 'sand'],
	});
	const hideRepeat = switches.get('repeat') !== 'on';
	const terrain = createTerrain(ctx, {
		size: SIZE,
		height: ground,
		resolution: 257,
		splat,
		splatResolution: 512,
		maps: off('surface') ? { color: packed.color } : packed,
		layers: [
			{ tile: 3, hideRepeat },
			{ tile: 4, hideRepeat },
			{ tile: 9, hideRepeat, porosity: 0.6 },
			{ tile: 4, hideRepeat },
		],
		steepFaces: !off('steep'),
		variation: !off('variation'),
		wetness: off('wetness') ? undefined : { height: WATER, band: 1.6 },
		maxLevel: 5,
		castShadows: switches.get('shadows') === 'on',
		camera,
	});
	terrain.update(eye);
	await terrain.ready;
	return {};
});
