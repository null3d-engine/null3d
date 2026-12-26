// One batch whose matrices together are larger than one round of WebGL2's texture writes. The first
// rows tile the left half of the view, and the rows past the round's room tile the right half in
// another color. The page asks for the rows at rest, for every row to change places in every frame,
// or for the last rows to leave the view.
import { defineSketch } from '@null3d/engine';

const dynamic = new URL(import.meta.url).searchParams.get('batch') === 'dynamic';
/** The rows that a round of 8 MiB holds, at 48 bytes a matrix, and the rows of the batch. */
const ROUND_ROWS = Math.floor((8 << 20) / 48);
const ROWS = 200_000;
/** Frames after a change before the page may look. */
const SETTLE = 4;

export default defineSketch(({ scene, geometry, materials, page, quality }) => {
	quality.set({ governor: false });
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ position: [0, 0, 6], target: [0, 0, 0], fov: 30 }),
	);
	const mesh = geometry.fromArrays({
		positions: new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]),
		indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
		computeNormals: true,
		levels: false,
	});
	const batch = scene.createInstances(mesh, ROWS, {
		material: materials.unlit({ color: '#ffffff' }),
		dynamic,
		colors: true,
	});
	const { positions, scales, colors } = batch;
	if (!colors) throw new Error('the batch has no colors');
	/** Tiles the half of the view at `side` with `count` rows from `from`, each `shift` tiles on. */
	const place = (from: number, count: number, side: -1 | 1, shift: number, away = 0) => {
		const across = Math.floor(Math.sqrt(count));
		const up = Math.floor(count / across);
		const tiles = across * up;
		const width = 3.2 / across;
		const height = 3.6 / up;
		for (let k = 0; k < count; k++) {
			const tile = (k + shift) % tiles;
			const at = (from + k) * 3;
			positions[at] =
				side < 0 ? -3.2 + ((tile % across) + 0.5) * width : ((tile % across) + 0.5) * width;
			positions[at + 1] = -1.8 + (Math.floor(tile / across) + 0.5) * height;
			positions[at + 2] = away;
			// A tile reaches under its neighbors, and a little past the view's middle line at most.
			scales[at] = width * 1.5;
			scales[at + 1] = height * 1.5;
			scales[at + 2] = 1;
		}
	};
	for (let row = 0; row < ROWS; row++)
		colors.set(row < ROUND_ROWS ? [0.05, 0.35, 1, 1] : [1, 0.35, 0.05, 1], row * 4);
	const layOut = (shift: number, away = 0) => {
		place(0, ROUND_ROWS, -1, shift * 1009);
		place(ROUND_ROWS, ROWS - ROUND_ROWS, 1, shift * 1013, away);
		batch.markDirty();
	};
	layOut(0);

	let state = '';
	let since = 0;
	page.onMessage((name, data) => {
		if (name !== 'state') return;
		state = data as string;
		since = 0;
	});
	return {
		onUpdate() {
			if (state === 'move') layOut(since + 1);
			else if (state !== '' && since === 0) layOut(0, state === 'away' ? 50 : 0);
			if (state !== '' && since++ === SETTLE) page.post('state', state);
		},
	};
});
