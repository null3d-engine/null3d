// A lit, glowing box that turns, with bloom, so each picture takes many steps. With ?scale the sketch
// sets a render scale that never changes. Without it the sketch asks for none.
import { defineSketch } from '@null3d/engine';
import { BLOOM_MAPPED } from '../../../bench/scenes/bloom';

const scale = new URL(import.meta.url).searchParams.get('scale');

export default defineSketch(({ scene, materials, geometry, post, quality }) => {
	post.set({ bloom: BLOOM_MAPPED.strong });
	quality.set(
		scale === null
			? { governor: false }
			: { minRenderScale: Number(scale), maxRenderScale: Number(scale), governor: false },
	);
	const camera = scene.createPerspectiveCamera({ position: [0, 2, 5], target: [0, 0, 0] });
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({ direction: [-1, -2, -1], color: '#ffffff', intensity: 3 });
	const material = materials.standard({ emissive: '#e8554e', emissiveIntensity: 4 });
	const box = scene.createMesh({ mesh: geometry.box(), material, dynamic: true });
	let angle = 0;
	return {
		// A turning box keeps the view from counting as a still one, which takes other steps.
		onUpdate(dt) {
			angle += dt;
			box.setRotationEuler(0, angle, 0);
		},
	};
});
