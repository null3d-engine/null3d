// A field of grass seen from inside it. `tests/image/grass-view.spec.ts` measures the pictures.
//
// ?look=edge looks level across the field through a wide lens, so tall tufts stand at the picture's
// sides, with bare ground between the tufts, so that a missing one shows. ?look=cover looks down a
// little at a field that shows much of its ground. ?turn= picks the way that both look, in quarter
// turns. ?look=light is the view of `cover` without a tone curve, so the light of two pictures adds
// up. ?clump=0 plants it as a lawn, and ?color=white plants white blades, so
// that the picture shows the tint alone.
//
// ?cull=tiles lets the compute pass build the blade list and drop the tiles out of view, and
// ?cull=views leaves every tuft to an instance batch, which tests each one against the view.
//
// ?look=above draws the field from high above, while the grass takes a second camera that stands in
// the field's middle and looks toward the top of the picture. The page gives no wind, so it makes no
// call for the grass in a frame, and the picture shows which tufts the blade list still holds.
//
// ?lens=wide gives that second camera a lens so wide that a tuft a few steps away is under a pixel.
//
// ?camera=gone destroys the camera that the grass follows after a few frames of `above`. The grass
// then keeps the last view, and the page draws on.
//
// ?look=near holds the camera a hand's width from the blades, under a sun from the side.
import { defineSketch } from '@null3d/engine';
import { createGrass } from '@null3d/grass';

const params = new URL(import.meta.url).searchParams;
const LOOK = params.get('look');
const NEAR = LOOK === 'near';
const ABOVE = LOOK === 'above';
const LIGHT = LOOK === 'light';
const COVER = LOOK === 'cover' || LIGHT;
/** The turn off the tiles' own rows, so that the picture's sides cut through tiles. */
const ASKEW = LOOK === 'edge' ? 0.4 : 0;
const WIDE = params.get('lens') === 'wide';
const TURN = (Number(params.get('turn') ?? 0) * Math.PI) / 2 + ASKEW;
/** The height of the camera's eye, and how far below it the camera looks a meter ahead. */
const EYE = COVER ? 1.2 : 0.9;
const DIP = COVER ? 0.15 : 0;

/** The frames that ran before the page destroys the camera, so the grass has seen its view. */
const FRAMES_WITH_CAMERA = 4;
/** The frames that ran. */
let frames = 0;

export default defineSketch(async (ctx) => {
	const { scene, post } = ctx;
	if (LIGHT) post.set({ toneMapping: 'none' });
	scene.setBackground('#000000');
	scene.createAmbientLight({ intensity: NEAR ? 0.5 : LIGHT ? 1 : 3 });
	if (NEAR) scene.createDirectionalLight({ direction: [-1, -0.6, -0.3], intensity: 3 });
	const camera = scene.createPerspectiveCamera({
		fov: NEAR ? 45 : WIDE ? 179 : 60,
		near: 0.02,
		far: 30,
		position: NEAR ? [0, 0.16, 0.2] : [0, EYE, 0],
		target: NEAR ? [0, 0.14, 0] : [Math.sin(TURN), EYE - DIP, -Math.cos(TURN)],
	});
	scene.setActiveCamera(
		ABOVE
			? scene.createPerspectiveCamera({
					fov: 60,
					far: 60,
					position: [0, 30, 0.1],
					target: [0, 0, 0],
				})
			: camera,
	);
	// Black ground hides the ends of the blades that stand in it, and does not count as grass.
	scene.createMesh({
		mesh: ctx.geometry.plane({ width: 40, height: 40 }),
		material: ctx.materials.unlit({ color: '#000000' }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
	});
	await createGrass(ctx, {
		height: () => 0,
		area: { x: 0, z: 0, size: NEAR ? 0.3 : ABOVE ? 34 : COVER ? 30 : 18 },
		count: NEAR ? 12 : COVER ? 2500 : ABOVE ? 6000 : 2000,
		seed: 5,
		...(params.has('clump') ? { clump: Number(params.get('clump')) } : {}),
		...(params.get('color') === 'white' ? { color: '#ffffff' } : {}),
		camera,
		compute: params.get('cull') !== 'views',
	});
	if (params.get('camera') !== 'gone') return;
	return {
		onUpdate() {
			if (frames++ === FRAMES_WITH_CAMERA) camera.destroy();
		},
	};
});
