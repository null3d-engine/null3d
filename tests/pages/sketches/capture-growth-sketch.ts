// Adds boxes and changes the frame's passes in the same frames, for the capture growth test. Each
// step fills more of the picture with boxes that keep their place, enough to outgrow the buffers
// that hold a value for each object, and turns bloom on or off, which makes the frame's textures
// again. Nothing in the scene is bright enough to bloom, so bloom changes no pixel. The page's
// 'start' begins the steps, and the sketch posts 'over' some frames after the last one.
import { defineSketch } from '@null3d/engine';

/** The boxes in the picture after each step. */
const BOXES = [60, 200, 520, 1_300, 3_200];
/** Boxes in one row of the picture. */
const ROW = 80;
/** Frames before the page may look, and frames from one step to the next: several pictures' worth. */
const FRAMES = 12;

export default defineSketch(({ scene, geometry, materials, page, post, quality, time }) => {
	// The page slows every frame, so the governor would lower the render scale.
	quality.set({ governor: false, bloom: true });
	post.set({ bloom: { threshold: 100 } });
	scene.setBackground('#101418');
	scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 0, 5], target: [0, 0, 0] }));
	const paint = materials.unlit({ color: '#c8a060' });
	const box = geometry.box();
	let made = 0;
	const fill = (count: number) => {
		for (; made < count; made++)
			scene.createMesh({
				mesh: box,
				material: paint,
				position: [((made % ROW) - ROW / 2) * 0.08, 1.7 - Math.floor(made / ROW) * 0.08, 0],
				scale: [0.05, 0.05, 0.05],
			});
	};
	fill(BOXES[0] as number);
	let asked = false;
	let from = -1;
	page.onMessage(() => {
		asked = true;
	});
	return {
		onUpdate() {
			if (time.frame === FRAMES) page.post('still', null);
			if (asked && from < 0) from = time.frame;
			if (from < 0 || (time.frame - from) % FRAMES !== 0) return;
			const step = (time.frame - from) / FRAMES + 1;
			const count = BOXES[step];
			if (count !== undefined) {
				fill(count);
				post.set({ bloom: step % 2 === 0 ? { threshold: 100 } : false });
			} else if (step === BOXES.length + 1) page.post('over', BOXES.length);
		},
	};
});
