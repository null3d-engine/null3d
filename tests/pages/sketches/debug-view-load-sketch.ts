// A red square in front of the camera, for the test of a debug view's load. It draws in the view
// that the page asks for.
import { type DebugViewName, defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, page, debug }) => {
	scene.setBackground('#101418');
	scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 0, 3], target: [0, 0, 0] }));
	scene.createMesh({
		mesh: geometry.box({ width: 2, height: 2, depth: 2 }),
		material: materials.unlit({ color: '#ff0000', toneMapped: false }),
	});
	page.onMessage((_name, view) => debug.view(view as DebugViewName));
});
