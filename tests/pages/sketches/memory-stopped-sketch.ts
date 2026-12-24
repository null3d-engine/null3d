// Squares that move while full memory stops the frames, and stay where they are afterwards: an
// object from the left half to the right half, an object from outside the view, and a static batch
// from outside the view. The batch has enough rows for clusters, whose bounds must follow the move.
// ?move=first moves them in the first frame that stops, and ?move=later in a frame after it.
// ?stop=none fills no memory. The sketch posts 'full' once frames have stopped, frees the memory
// when the page says so, and posts 'done' once frames have drawn again for a while. ?taa turns
// temporal anti-aliasing on, whose history then crosses the stop.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const stops = params.get('stop') !== 'none';

/** The first frame that fills the memory, once the scene has drawn for a while. */
const FILL_AT = 30;
/** The frames from there to a later move, and to the message that the memory is full. */
const LATER = 4;
const FULL = 8;
/** The frames that draw before the result. */
const SETTLE = 60;
/** The batch's rows, on the sides of a square. */
const SIDE = 24;
/** Where a square waits outside the view. */
const OUTSIDE = -60;

export default defineSketch(({ scene, geometry, materials, page, post, time }) => {
	const camera = scene.createPerspectiveCamera({ fov: 50, near: 0.1, far: 100 });
	camera.setPosition(0, 0, 4);
	camera.lookAt(0, 0, 0);
	scene.setActiveCamera(camera);
	if (params.has('taa')) post.set({ taa: true });
	const material = materials.unlit({ color: '#ffffff' });
	const mesh = geometry.plane({ width: 0.8, height: 0.8 });
	const crossing = scene.createMesh({ mesh, material });
	crossing.setPosition(-1.5, 0.9, 0);
	const entering = scene.createMesh({ mesh, material });
	entering.setPosition(OUTSIDE, -0.9, 0);
	const tile = geometry.plane({ width: 0.8 / SIDE, height: 0.8 / SIDE });
	const batch = scene.createInstances(tile, SIDE * SIDE, { material, dynamic: false });
	const place = (x: number) => {
		for (let k = 0; k < SIDE * SIDE; k++) {
			const [column, row] = [k % SIDE, Math.floor(k / SIDE)];
			batch.positions.set(
				[x + ((column + 0.5) / SIDE - 0.5) * 0.8, -0.9 + ((row + 0.5) / SIDE - 0.5) * 0.8, 0],
				k * 3,
			);
			batch.markDirty(k);
		}
	};
	place(OUTSIDE);
	const glue = (scene as unknown as { core: { glue: { fillHeapForTest(fill: boolean): boolean } } })
		.core.glue;
	const moveAt = FILL_AT + (params.get('move') === 'later' ? LATER : 0);
	let endAt = Number.POSITIVE_INFINITY;
	let freed = false;
	page.onMessage((name) => {
		if (name !== 'free') return;
		freed = true;
		if (stops) glue.fillHeapForTest(false);
		endAt = time.frame + SETTLE;
	});
	return {
		onUpdate() {
			if (time.frame === moveAt) {
				crossing.setPosition(1.5, 0.9, 0);
				entering.setPosition(-1.5, -0.9, 0);
				place(1.5);
			}
			// The fill comes after the moves, as the memory that it grows leaves the views that a move
			// writes through behind. It comes in every frame, as the engine frees memory meanwhile.
			if (time.frame >= FILL_AT && stops && !freed) glue.fillHeapForTest(true);
			if (time.frame === FILL_AT + FULL) page.post('full', null);
			if (time.frame === endAt) page.post('done', null);
		},
	};
});
