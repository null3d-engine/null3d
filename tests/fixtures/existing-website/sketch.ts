// A scene of one unlit orange box, which covers the center of the frame.
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials }) => {
	scene.setBackground('#101820');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 45, position: [0, 0, 4], target: [0, 0, 0] }),
	);
	scene.createMesh({ mesh: geometry.box(), material: materials.unlit({ color: '#ff8020' }) });
	return {};
});
