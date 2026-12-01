// A live engine whose memory fills and empties twice. Each fill ends with a small request that
// spends the heap's reserve, so frames stop with E1109. Each free gives the memory back, so the frame
// that stops can take the reserve back and the frames after it draw. The sketch posts each step and
// whether the reserve is spent after it, so the page can place each stop it hears between them.
import { defineSketch } from '@null3d/engine';

/** The steps, and the frame at which the sketch takes each one. */
const STEPS: [step: 'fill' | 'free' | 'done', frame: number][] = [
	['fill', 10],
	['free', 40],
	['fill', 80],
	['free', 110],
	['done', 150],
];

export default defineSketch(({ scene, geometry, materials, page, time }) => {
	const camera = scene.createPerspectiveCamera({ fov: 50, near: 0.1, far: 100 });
	camera.setPosition(0, 2, 6);
	camera.lookAt(0, 0, 0);
	scene.setActiveCamera(camera);
	scene.createMesh({
		mesh: geometry.box({ width: 1, height: 1, depth: 1 }),
		material: materials.standard({ color: '#808080' }),
	});
	const glue = (scene as unknown as { core: { glue: { fillHeapForTest(fill: boolean): boolean } } })
		.core.glue;
	let next = 0;
	return {
		onUpdate() {
			const [step, frame] = STEPS[next] ?? [];
			if (step === undefined || time.frame < (frame ?? 0)) return;
			next++;
			if (step === 'done') page.post('done', null);
			else page.post('step', { step, spent: glue.fillHeapForTest(step === 'fill') });
		},
	};
});
