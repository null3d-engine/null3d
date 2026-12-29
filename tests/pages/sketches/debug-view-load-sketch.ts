// A red square in front of the camera, for the test of a debug view's load. It draws in the view
// that the page asks for, and tells the page how many frames ran and when the scene is warm in that view. ?ask-at= has the sketch itself ask
// for the normals view, in the first frame from that time on.
import { type DebugViewName, defineSketch } from '@null3d/engine';

const askAt = new URL(import.meta.url).searchParams.get('ask-at');

export default defineSketch(({ scene, geometry, materials, page, debug, time }) => {
	scene.setBackground('#101418');
	scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 0, 3], target: [0, 0, 0] }));
	scene.createMesh({
		mesh: geometry.box({ width: 2, height: 2, depth: 2 }),
		material: materials.unlit({ color: '#ff0000', toneMapped: false }),
	});
	page.onMessage((_name, view) => {
		debug.view(view as DebugViewName);
		void scene.warmUp().then(() => page.post('warm'));
	});
	let left = askAt === null ? Number.POSITIVE_INFINITY : Number(askAt);
	return {
		onUpdate() {
			page.post('frame', time.frame);
			if (time.now < left) return;
			left = Number.POSITIVE_INFINITY;
			debug.view('normals');
		},
	};
});
