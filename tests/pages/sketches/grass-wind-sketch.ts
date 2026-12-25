// A patch of grass seen from the side, in a wind that blows evenly along one heading. The tufts are
// turned every way about up, so their blades lean downwind together only when each tuft bends by the
// world's wind and not by its own turn. `tests/image/grass-wind.spec.ts` compares the pictures.
//
// ?heading= is the wind's heading in quarter turns: 0 blows to the right of the picture, 1 toward the
// camera, and 2 to the left. ?wind=off leaves the air still. ?far=whole and ?far=thinned look at the
// tufts of a sparse patch from above, past the distance where the grass thins, with every tuft and
// with the far share.
import { defineSketch } from '@null3d/engine';
import { createGrass } from '@null3d/grass';
import { createWind } from '@null3d/wind';

const params = new URL(import.meta.url).searchParams;
const HEADING = (Number(params.get('heading') ?? 0) * Math.PI) / 2;
const SPEED = params.get('wind') === 'off' ? 0 : 8;
const FAR = params.get('far');

export default defineSketch(async (ctx) => {
	const { scene } = ctx;
	scene.setBackground('#000000');
	scene.createAmbientLight({ intensity: 3 });
	const camera = scene.createPerspectiveCamera({
		// From afar, a narrow lens fills the picture with the patch.
		fov: FAR ? 5 : 40,
		near: 0.1,
		far: 80,
		position: FAR ? [0, 28, 28] : [0, 0.3, 4],
		target: [0, 0.2, 0],
	});
	scene.setActiveCamera(camera);
	// No box, so every reader works the same even air out and no grid has to settle first.
	const wind = createWind(ctx, { camera, box: 0, air: { gustStrength: 0, swirl: 0 } });
	wind.setBase(SPEED, HEADING);
	const grass = await createGrass(ctx, {
		height: () => 0,
		area: { x: 0, z: 0, size: FAR ? 5 : 1.6 },
		count: 400,
		seed: 5,
		wind: wind.field,
		sway: 0.03,
		...(FAR === 'thinned' ? { camera } : {}),
	});
	return {
		onUpdate() {
			wind.update();
			grass.setWindLayer(wind.field);
		},
	};
});
