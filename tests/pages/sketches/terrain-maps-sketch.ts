// The terrain add-on's full material maps, in hold mode: a shore under a cliff, with grass, soil,
// rock and sand that each carry a color, a height, a normal, a roughness and an occlusion. The low
// sun rakes the ground, so the normals show; the cliff maps its layers from the sides; wide patches
// vary the slopes; and the ground darkens and shines toward the water line.
//
// Each switch turns one part off, so a test compares the part with its absence: `surface=off`
// drops the normals, the roughness and the occlusion, `variation=off` the patches, `wetness=off`
// the wet ground, `steep=off` the maps from the sides, and `repeat=on` shows the maps' repeat,
// `far=off` the far tile of the cliff's rock.
// `layers=files` packs two layers of maps given as texels, as a page does with maps of its own.
import { defineSketch } from '@null3d/engine';
import { createTerrain, type TerrainLayerMaps, terrainMaps } from '@null3d/terrain';
import { ground, light, SIZE, splat, WATER } from './terrain-maps-ground';

const switches = new URL(import.meta.url).searchParams;
const off = (name: string) => switches.get(name) === 'off';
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
	light(scene);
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
			{
				tile: 9,
				farTile: switches.get('far') === 'off' ? undefined : 60,
				hideRepeat,
				porosity: 0.6,
			},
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
