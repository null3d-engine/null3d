// Two square meadows of one size, side by side on black ground. Their tuft data takes textures of
// one size too, which the engine keeps as layers of one texture array.
// `tests/image/grass-view.spec.ts` measures the pictures.
//
// ?show=first, second or both picks the meadows, and ?show=destroyed makes both and destroys the
// first one during play. ?show=shapes draws one sparse meadow of two shapes of tuft instead.
//
// ?cull=views leaves every tuft to an instance batch, where a compute pass builds the list.
import { defineSketch } from '@null3d/engine';
import { createGrass, type Grass } from '@null3d/grass';

const params = new URL(import.meta.url).searchParams;
const SHOW = params.get('show') ?? 'both';
const SHAPES = SHOW === 'shapes';
/** The frame in which the first meadow goes, after some frames drew both. */
const GOES = 4;

export default defineSketch(async (ctx) => {
	const { scene } = ctx;
	scene.setBackground('#000000');
	scene.createAmbientLight({ intensity: 3 });
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		near: 0.1,
		far: 30,
		position: [0, 3, 6.5],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	// Black ground hides the ends of the blades that stand in it, and does not count as grass.
	scene.createMesh({
		mesh: ctx.geometry.plane({ width: 40, height: 40 }),
		material: ctx.materials.unlit({ color: '#000000' }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
	});
	const meadow = (x: number): Promise<Grass> =>
		createGrass(ctx, {
			height: () => 0,
			area: { x, z: 0, size: 3 },
			count: SHAPES ? 100 : 400,
			shapes: SHAPES ? 2 : 1,
			seed: 5,
			camera,
			compute: params.get('cull') !== 'views',
		});
	const first = SHOW === 'second' ? undefined : await meadow(SHAPES ? 0 : -2.2);
	if (SHOW === 'second' || SHOW === 'both' || SHOW === 'destroyed') await meadow(2.2);
	let frames = 0;
	return {
		onUpdate() {
			frames++;
			if (SHOW === 'destroyed' && frames === GOES) first?.destroy();
		},
	};
});
