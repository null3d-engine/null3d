// Two grounds of one shape for the page that measures what the full material maps cost
// (tests/pages/terrain-maps-cost.ts): one with a color map for each layer, one with full maps. The
// page's messages show one of them at a time, so both sides draw the same blocks over the same
// pixels and differ only in the surface. The camera stands low on the beach, where the ground fills
// most of the frame. `with=maps` leaves out the patches, the wet ground and the far tile, and
// `view=high` lifts the camera, so slopes near and far show several layers at once.
import { defineSketch } from '@null3d/engine';
import { createTerrain, terrainMaps, terrainTextures } from '@null3d/terrain';
import { ground, light, SIZE, splat, WATER } from './terrain-maps-ground';

const asked = new URL(import.meta.url).searchParams;
const full = asked.get('with') !== 'maps';

export default defineSketch(async (ctx) => {
	const { scene, page, textures } = ctx;
	light(scene);
	const eye: [number, number, number] =
		asked.get('view') === 'high' ? [-34, 60, 90] : [-34, 6.5, 40];
	const target: [number, number, number] = [0, 0, 5];
	const camera = scene.createPerspectiveCamera({
		fov: 52,
		near: 0.2,
		far: 900,
		position: eye,
		target,
	});
	scene.setActiveCamera(camera);

	const shared = {
		size: SIZE,
		height: ground,
		splat,
		splatResolution: 512,
		maxLevel: 5,
		camera,
		steepFaces: true,
	};
	const { grass, soil, rock, snow } = terrainTextures(textures, { size: 512 });
	const plain = createTerrain(ctx, {
		...shared,
		layers: [
			{ map: grass, tile: 3, heightFrom: 'alpha' },
			{ map: soil, tile: 4, heightFrom: 'alpha' },
			{ map: rock, tile: 9, heightFrom: 'alpha' },
			{ map: snow, tile: 4, heightFrom: 'alpha' },
		],
	});
	const mapped = createTerrain(ctx, {
		...shared,
		maps: terrainMaps(textures, { size: 512, layers: ['grass', 'soil', 'rock', 'sand'] }),
		layers: [{ tile: 3 }, { tile: 4 }, { tile: 9, farTile: full ? 60 : undefined }, { tile: 4 }],
		variation: full,
		wetness: full ? { height: WATER } : undefined,
	});
	plain.update(eye);
	mapped.update(eye);
	await Promise.all([plain.ready, mapped.ready]);
	mapped.setVisible(false);
	page.onMessage((name) => {
		plain.setVisible(name === 'plain');
		mapped.setVisible(name === 'maps');
		page.post('settled');
	});
	// The camera sways, so no pass keeps a frame that it drew before.
	return {
		onUpdate() {
			camera.lookAt(target[0] + Math.sin(ctx.time.now) * 0.5, target[1], target[2]);
		},
	};
});
