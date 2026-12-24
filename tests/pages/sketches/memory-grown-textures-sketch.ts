// Textures of one size that share an array, in rounds. Each round doubles their number, so the array
// grows and copies its layers into a larger texture. The memory then fills one, two or three frames
// later, which stops the frames, and empties again. The sketch posts each fill and free, and whether
// the heap's reserve is spent after it.
import { defineSketch, type Texture } from '@null3d/engine';

/** The side of each texture, in texels. */
const SIZE = 64;
/** The rounds, and the frames between two of them, in which the engine recovers. */
const ROUNDS = 6;
const ROUND_FRAMES = 40;
/** The most frames between an array's growth and the full memory. */
const LONGEST_WAIT = 3;
/** The frames that the memory stays full. */
const FULL_FRAMES = 8;

export default defineSketch(({ scene, geometry, materials, textures, page, time }) => {
	const camera = scene.createPerspectiveCamera({ fov: 50, near: 0.1, far: 100 });
	camera.setPosition(0, 0, 4);
	camera.lookAt(0, 0, 0);
	scene.setActiveCamera(camera);
	const data = new Uint8Array(SIZE * SIZE * 4).fill(200);
	const add = (): Texture => textures.fromData({ width: SIZE, height: SIZE, data });
	let count = 1;
	scene.createMesh({
		mesh: geometry.plane({ width: 2, height: 2 }),
		material: materials.standard({ map: add() }),
	});
	const glue = (scene as unknown as { core: { glue: { fillHeapForTest(fill: boolean): boolean } } })
		.core.glue;
	const post = (step: 'fill' | 'free') =>
		page.post('step', { step, spent: glue.fillHeapForTest(step === 'fill') });
	return {
		onUpdate() {
			const round = Math.floor(time.frame / ROUND_FRAMES) - 1;
			if (round < 0) return;
			const at = time.frame % ROUND_FRAMES;
			if (round === ROUNDS) {
				if (at === 0) page.post('done', null);
				return;
			}
			const fillAt = 1 + (round % LONGEST_WAIT);
			if (at === 0) for (const end = 2 * count; count < end; count++) add();
			else if (at === fillAt) post('fill');
			else if (at === fillAt + FULL_FRAMES) post('free');
		},
	};
});
