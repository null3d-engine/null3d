// A lit wall facing the camera. On the page's 'glass' message the sketch puts a pane of glass, a
// material that lets light through, in front of the wall's middle, waits until its pipelines are
// built, and posts the frame it made the pane in as 'settled'. In compatibility mode with MSAA the
// pane moves the engine to HDR color with FXAA (D-499), so the pane's frames restart the output.
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, materials, geometry, time, page }) => {
	scene.setBackground('#202428');
	scene.createDirectionalLight({ direction: [-0.4, -1, -1.2], intensity: 2.5 });
	scene.createAmbientLight({ intensity: 0.6 });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 40, position: [0, 0, 5], target: [0, 0, 0] }),
	);
	scene.createMesh({
		mesh: geometry.plane({ width: 8, height: 5 }),
		material: materials.standard({ color: '#c86a3c', roughness: 0.8 }),
		position: [0, 0, -1],
	});
	page.onMessage((message) => {
		if (message !== 'glass') return;
		const frame = time.frame;
		scene.createMesh({
			mesh: geometry.box({ width: 2.4, height: 1.8, depth: 0.05 }),
			material: materials.standard({
				color: '#5fb0ff',
				roughness: 0.05,
				metalness: 0,
				transmission: 1,
				thickness: 0.05,
			}),
			position: [0, 0, 1],
		});
		void scene.warmUp().then(() => page.post('settled', { frame }));
	});
	return {};
});
