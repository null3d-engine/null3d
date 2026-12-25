// Changes the instance tables that it draws in every frame, for the instance churn test. Three squares
// of tiles stand side by side. The left one draws a new batch of another size in every frame,
// destroys the last one, and at once fills the room that comes free with batches behind the camera.
// The tiles of the other two change places in every frame: those of a dynamic batch, and those of a
// static one. A strip of objects below them changes places too, while new objects make the scene's
// own tables grow. The tiles cover each shape whole whatever their number and order, so every frame
// must show the same picture. A thread that draws and reads the table of a destroyed batch, or one
// that changed or moved meanwhile, shows holes.
import { defineSketch, type InstanceBatch } from '@null3d/engine';

/** Tiles along each side of the left square, which follow one another. */
const SIDES = [60, 40, 80, 50, 100, 70, 120];
/** Tiles along each side of the squares whose tiles change places. */
const SIDE = 90;
/** Objects in the strip, and the objects that join the scene in every second frame of the churn. */
const STRIP = 24;
const JOINING = 700;
/** Frames before the page may look, and frames of churn before the sketch says that it is over. */
const FRAMES = 6;

export default defineSketch(({ scene, geometry, materials, page, quality, time }) => {
	// The page slows every frame, so the governor would lower the render scale.
	quality.set({ governor: false });
	scene.setBackground('#101418');
	scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 0, 6], target: [0, 0, 0] }));
	const material = materials.unlit({ color: '#c8a060' });
	const mesh = geometry.fromArrays({
		positions: new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]),
		indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
		computeNormals: true,
		levels: false,
	});

	/** Puts the tiles of `batch` over the square around `x`, each `shift` tiles on from its row. */
	const place = (batch: InstanceBatch, side: number, x: number, z: number, shift: number) => {
		const { positions, scales } = batch;
		// A tile reaches under its neighbors, and none past the square.
		const size = Math.min(2 / side + 0.01, 1);
		const count = side * side;
		for (let row = 0; row < count; row++) {
			const tile = (row + shift) % count;
			const across = -1 + size / 2 + ((tile % side) / (side - 1)) * (2 - size);
			const up = -1 + size / 2 + (Math.floor(tile / side) / (side - 1)) * (2 - size);
			positions[row * 3] = x + across;
			positions[row * 3 + 1] = up;
			positions[row * 3 + 2] = z;
			scales[row * 3] = size;
			scales[row * 3 + 1] = size;
		}
		batch.markDirty();
	};
	const square = (side: number, x: number, z: number, dynamic = false): InstanceBatch => {
		const batch = scene.createInstances(mesh, side * side, { material, dynamic });
		place(batch, side, x, z, 0);
		return batch;
	};

	let shown = square(SIDES[0] as number, -2.2, 0);
	const moving = square(SIDE, 0, 0, true);
	const still = square(SIDE, 2.2, 0);

	const strip = Array.from({ length: STRIP }, () =>
		scene.createMesh({ mesh, material, scale: [6.6 / STRIP, 0.3, 1], dynamic: true }),
	);
	const placeStrip = (shift: number) => {
		for (const [k, object] of strip.entries())
			object.setPosition(-3.3 + (((k + shift) % STRIP) + 0.5) * (6.6 / STRIP), -1.4, 0);
	};
	placeStrip(0);

	let fillers: InstanceBatch[] = [];
	let from = -1;
	page.onMessage(() => {
		from = time.frame;
	});
	return {
		onUpdate() {
			if (time.frame === FRAMES) page.post('still', null);
			if (from < 0) return;
			const step = time.frame - from;
			const side = SIDES[step % SIDES.length] as number;
			const last = shown;
			shown = square(side, -2.2, 0);
			last.destroy();
			for (const filler of fillers) filler.destroy();
			// A filler of the last batch's size takes its room, whether or not that joined other room.
			fillers = [square(SIDES[(step + SIDES.length - 1) % SIDES.length] as number, 0, 40)];
			if (step % 2 === 0) fillers.push(square(side, 0, 40));
			place(moving, SIDE, 0, 0, step * 1009);
			place(still, SIDE, 2.2, 0, step * 1013);
			placeStrip(step * 7);
			if (step % 2 === 0)
				for (let k = 0; k < JOINING; k++)
					scene.createMesh({ mesh, material, position: [k % 40, 0, 60] });
			if (step === SIDES.length * 3) page.post('over', null);
		},
	};
});
