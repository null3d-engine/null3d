// Boxes on a floor in the sun, for the test that switches the sun's shadows during play.
// `?casters=none` lets the boxes receive shadows and cast none. `?coat=first` gives the first box a
// clear coat, so that its shader builds come in files of their own.
import { defineSketch } from '@null3d/engine';
import { followQuality } from '../lib/follow-quality';

const params = new URL(import.meta.url).searchParams;
const casts = params.get('casters') !== 'none';
const coat = params.get('coat') === 'first';

export default defineSketch(({ scene, geometry, materials, page, quality }) => {
	followQuality({ page, quality, scene }, import.meta.url);
	scene.setBackground('#8fb4d8');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 45, position: [0, 6, 9], target: [0, 0.5, 0] }),
	);
	scene.createHemisphereLight({ skyColor: '#cfe0ff', groundColor: '#8a7f70', intensity: 0.4 });
	scene.createDirectionalLight({ direction: [-1, -1, -0.4], intensity: 3, castShadows: true });
	scene.createMesh({
		mesh: geometry.box({ width: 12, height: 0.2, depth: 12 }),
		material: materials.standard({ color: '#c9c2b4', roughness: 0.9 }),
		position: [0, -0.1, 0],
		receiveShadows: true,
	});
	const mesh = geometry.box({ width: 1.2, height: 2, depth: 1.2 });
	for (const [i, color] of ['#b0483a', '#4a7f58', '#3f6390'].entries())
		scene.createMesh({
			mesh,
			material: materials.standard({ color, roughness: 0.7, clearcoat: coat && i === 0 ? 0.5 : 0 }),
			position: [(i - 1) * 2.8, 1, 0],
			castShadows: casts,
			receiveShadows: true,
		});
});
