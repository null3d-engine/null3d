// Replaces the geometry that it draws in every frame, for the mesh churn test. A fine grid fills the
// middle of the picture. Each frame draws a new grid of the same shape, destroys the last one, and
// at once fills the room that comes free with triangles that would cover the whole picture in
// another place. A size that changes from frame to frame also grows and moves the geometry's
// memory. Every frame must show the same picture. A thread that draws and reads the memory of a
// destroyed grid shows holes or the filler's triangles.
import { defineSketch, type Mesh, type MeshGeometry } from '@null3d/engine';

/** Quads along each side of a grid, which follow one another. */
const SIDES = [90, 60, 120, 75, 150, 105, 180];
/** Frames before the page may look, and frames of churn before the sketch says that it is over. */
const FRAMES = 6;

export default defineSketch(({ scene, geometry, materials, page, quality, time }) => {
	// The page slows every frame, so the governor would lower the render scale.
	quality.set({ governor: false });
	scene.setBackground('#101418');
	scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 0, 5], target: [0, 0, 0] }));
	const paint = materials.unlit({ color: '#c8a060' });

	/** A grid of `side` quads a side, over two units, or with `filler`, turned away and moved. */
	const grid = (side: number, filler: boolean): MeshGeometry => {
		const row = side + 1;
		const positions = new Float32Array(row * row * 3);
		const indices = new Uint32Array(side * side * 6);
		let at = 0;
		for (let j = 0; j < row; j++)
			for (let i = 0; i < row; i++) {
				const x = (i / side) * 2 - 1;
				const y = (j / side) * 2 - 1;
				positions.set(filler ? [y * 9 + 4, x * 9 + 4, x + y] : [x, y, 0], (j * row + i) * 3);
				if (i === side || j === side) continue;
				const a = j * row + i;
				indices.set([a, a + 1, a + row, a + 1, a + row + 1, a + row], at);
				at += 6;
			}
		return geometry.fromArrays({ positions, indices, computeNormals: true, levels: false });
	};

	let shown: { mesh: MeshGeometry; object: Mesh } | undefined;
	const show = (side: number) => {
		const mesh = grid(side, false);
		const last = shown;
		shown = { mesh, object: scene.createMesh({ mesh, material: paint, dynamic: true }) };
		last?.object.destroy();
		last?.mesh.destroy();
	};
	show(SIDES[0] as number);

	let fillers: MeshGeometry[] = [];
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
			show(side);
			for (const filler of fillers) filler.destroy();
			// Two fillers take the room of the last grid whether or not its memory joined other room.
			fillers = [grid(SIDES[(step + SIDES.length - 1) % SIDES.length] as number, true)];
			if (step % 2 === 0) fillers.push(grid(side, true));
			if (step === SIDES.length * 3) page.post('over', null);
		},
	};
});
