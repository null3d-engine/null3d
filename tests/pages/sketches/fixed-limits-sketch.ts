// A sphere whose triangles take more memory than the page's geometry limit, with planned levels of
// detail that the engine can drop. The page's 'set' message changes the limits during play.
import { defineSketch } from '@null3d/engine';

export default defineSketch((ctx) => {
	const { scene, geometry, materials, page, quality } = ctx;
	scene.setBackground('#181c20');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 45, near: 0.1, far: 50, position: [0, 0, 4] }),
	);
	scene.createDirectionalLight({ direction: [-1, -2, -2], intensity: 3 });
	scene.createMesh({
		mesh: geometry.sphere({ widthSegments: 768, heightSegments: 576, levels: true }),
		material: materials.standard({ color: '#c08040' }),
	});
	page.onMessage((name, data) => {
		if (name === 'set') quality.set(data as Parameters<typeof quality.set>[0]);
	});
});
