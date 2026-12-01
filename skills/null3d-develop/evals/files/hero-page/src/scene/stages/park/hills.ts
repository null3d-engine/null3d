// The terrain exhibit: the hills behind the park, drawn by @null3d/terrain as a camera-centred
// quadtree of blocks with a splat-mapped surface. The hills stay on screen from every stop that
// looks south once they have loaded, so the terrain follows the camera at every stop.
import { createTerrain, terrainTextures } from '@null3d/terrain';
import type { Exhibit, ExhibitEnv } from './exhibit.ts';
import { hillHeight, TERRAIN_SIZE } from './layout.ts';

export async function build({ sc }: ExhibitEnv): Promise<Exhibit> {
	const { ctx, camera } = sc;
	const maps = terrainTextures(ctx.textures, { size: 128, seed: 7 });
	const terrain = createTerrain(ctx, {
		size: TERRAIN_SIZE,
		height: hillHeight,
		resolution: 512,
		layers: [
			{ map: maps.grass, tile: 9, roughness: 1, heightFrom: 'alpha' },
			{ map: maps.soil, tile: 14, roughness: 1, heightFrom: 'alpha' },
			{ map: maps.rock, tile: 11, roughness: 0.85, heightFrom: 'alpha' },
			{ map: maps.snow, tile: 18, roughness: 0.7, heightFrom: 'alpha' },
		],
		maxLevel: 6,
		camera,
		// The hills lie far from every stop's camera; their shading carries their relief, and they
		// cast no shadow, which keeps them out of the shadow maps.
		castShadows: false,
	});
	terrain.setVisible(false);
	const eye = new Float32Array(3);
	let shown = false;
	return {
		setShown(on) {
			shown = on;
			terrain.setVisible(on);
		},
		update(frame) {
			if (!shown) return;
			eye.set(frame.eye);
			terrain.update(eye);
		},
	};
}
