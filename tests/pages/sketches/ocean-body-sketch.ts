// A calm sea from straight above, over a bed that stands one meter deep in the left half of the
// view and thirty in the right half. The sea scatters a blue of its own. `?bed=red` paints the bed
// red in place of white, so a test can tell where the water still shows it. `?light=` sets the
// strength of the only light, 2 by default.
import { defineSketch } from '@null3d/engine';
import { createOcean } from '@null3d/water';

const params = new URL(import.meta.url).searchParams;
const red = params.get('bed') === 'red';

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground('#000000');
	scene.createAmbientLight({ color: '#ffffff', intensity: Number(params.get('light') ?? 2) });
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 1,
		far: 500,
		position: [0, 60, 0],
		target: [0, 0, -0.01],
	});
	scene.setActiveCamera(camera);
	const material = materials.standard({ color: red ? '#ff0000' : '#ffffff', roughness: 1 });
	const slab = geometry.box({ width: 200, height: 1, depth: 200 });
	scene.createMesh({ mesh: slab, material, position: [-100, -1.5, 0] });
	scene.createMesh({ mesh: slab, material, position: [100, -30.5, 0] });
	const ocean = createOcean(ctx, {
		camera,
		bands: [
			{ tile: 200, height: 0.02, wind: 5, direction: 0, seed: 1 },
			{ tile: 40, height: 0.01, wind: 4, direction: 0.4, seed: 2 },
		],
		body: { color: [0.02, 0.1, 0.25], distance: 8 },
		material: { color: '#ffffff', attenuationColor: '#ffffff' },
	});
	return {
		onUpdate() {
			ocean.update();
		},
	};
});
