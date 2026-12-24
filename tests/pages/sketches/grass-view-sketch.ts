// A field of grass seen from inside it. `tests/image/grass-view.spec.ts` measures the pictures.
//
// ?look=edge looks level across the field through a wide lens, so tall tufts stand at the picture's
// sides. ?look=cover looks down a little at a field that shows much of its ground. ?turn= picks the
// way that both look, in quarter turns.
//
// ?cull=tiles lets the compute pass build the blade list and drop the tiles out of view, and
// ?cull=views leaves every tuft to an instance batch, which tests each one against the view.
//
// ?look=near holds the camera a hand's width from the blades, under a sun from the side.
import { defineSketch } from '@null3d/engine';
import { createGrass } from '@null3d/grass';

const params = new URL(import.meta.url).searchParams;
const LOOK = params.get('look');
const NEAR = LOOK === 'near';
const COVER = LOOK === 'cover';
const TURN = (Number(params.get('turn') ?? 0) * Math.PI) / 2;
/** The height of the camera's eye, and how far below it the camera looks a meter ahead. */
const EYE = COVER ? 1.2 : 0.9;
const DIP = COVER ? 0.15 : 0;

export default defineSketch(async (ctx) => {
	const { scene } = ctx;
	scene.setBackground('#000000');
	scene.createAmbientLight({ intensity: NEAR ? 0.5 : 3 });
	if (NEAR) scene.createDirectionalLight({ direction: [-1, -0.6, -0.3], intensity: 3 });
	const camera = scene.createPerspectiveCamera({
		fov: NEAR ? 45 : 60,
		near: 0.02,
		far: 30,
		position: NEAR ? [0, 0.16, 0.2] : [0, EYE, 0],
		target: NEAR ? [0, 0.14, 0] : [Math.sin(TURN), EYE - DIP, -Math.cos(TURN)],
	});
	scene.setActiveCamera(camera);
	await createGrass(ctx, {
		height: () => 0,
		area: { x: 0, z: 0, size: NEAR ? 0.3 : COVER ? 30 : 18 },
		count: NEAR ? 12 : COVER ? 2500 : 9000,
		seed: 5,
		camera,
		compute: params.get('cull') !== 'views',
	});
});
