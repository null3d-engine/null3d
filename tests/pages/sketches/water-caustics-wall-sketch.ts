// A clear lake over a flat green bed, with a red wall that stands on the bed and ends just under the
// surface. The sun stands high, so its light lies on the bed and grazes the wall. `?light=off` takes
// the caustics away.
import { defineSketch } from '@null3d/engine';
import { createWater } from '@null3d/water';

const lit = new URL(import.meta.url).searchParams.get('light') !== 'off';

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground('#000000');
	scene.createHemisphereLight({ skyColor: '#ffffff', groundColor: '#ffffff', intensity: 1 });
	scene.createDirectionalLight({ direction: [0.15, -1, -0.15], intensity: 1 });
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 0.1,
		far: 50,
		position: [0, 2.4, 3],
		target: [0, -0.5, 0],
	});
	scene.setActiveCamera(camera);
	const box = (color: string, width: number, height: number, depth: number, at: number[]) =>
		scene.createMesh({
			mesh: geometry.box({ width, height, depth }),
			material: materials.standard({ color, roughness: 1 }),
			position: at as [number, number, number],
		});
	box('#006000', 12, 0.1, 12, [0, -0.65, 0]);
	box('#a00000', 1.6, 0.56, 0.02, [-0.8, -0.32, 0]);
	const lake = createWater(ctx, {
		camera,
		shapes: {
			kind: 'lake',
			shore: [
				[-6, -6],
				[6, -6],
				[6, 6],
				[-6, 6],
			],
			depth: 0.6,
			shoreWidth: 0.5,
			bed: () => 0.6,
		},
		ripple: 0,
		waveAmplitude: 0,
	});
	lake.setCaustics(lit ? [0.5, 0.5, 0.5] : [0, 0, 0]);
	return {
		onUpdate() {
			lake.update();
		},
	};
});
