// A rippled river over a pale and even bed, seen straight from above.
import { defineSketch } from '@null3d/engine';
import { createWater } from '@null3d/water';

/** The river's depth, in meters. */
const DEPTH = 0.45;

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground('#9fb2c0');
	scene.createHemisphereLight({ skyColor: '#cfd8e4', groundColor: '#3a3833', intensity: 1.6 });
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], intensity: 3 });
	const camera = scene.createPerspectiveCamera({
		fov: 45,
		near: 0.05,
		far: 200,
		position: [-0.6, 5, 0.01],
		target: [-0.6, 0, 0],
	});
	scene.setActiveCamera(camera);
	scene.createMesh({
		mesh: geometry.box({ width: 60, height: 1, depth: 30 }),
		material: materials.standard({ color: '#c8b890', roughness: 1 }),
		position: [0, -DEPTH - 0.5, 0],
	});
	const water = createWater(ctx, {
		camera,
		shapes: {
			kind: 'river',
			middle: [
				[-24, 0],
				[24, 0],
			],
			halfWidth: 2.4,
			depth: DEPTH,
			speed: 0.6,
		},
		material: { attenuationColor: '#3f9aa8', attenuationDistance: 2.8 },
	});
	return {
		onUpdate() {
			water.update();
		},
	};
});
