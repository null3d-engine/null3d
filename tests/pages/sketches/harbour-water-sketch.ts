// A low view over open sea with thin masts for the software GPU's check of the harbour's reflections
// in tests/image/island-water.spec.ts: the island showcase's own three ocean bands and body color,
// without the island's terrain, town, trees or people. A ripple finer than a pixel would bend each
// pixel's reflection its own way, and the thin masts would break into dashes that change every frame.
import { defineSketch } from '@null3d/engine';
import { createOcean, type OceanBand } from '@null3d/water';

/** The bay's waves, as the island showcase sets them: swell, wind sea and chop. */
const BAY_BANDS: readonly OceanBand[] = [
	{ tile: 180, height: 0.5, wind: 7.5, direction: 3.94, seed: 11 },
	{ tile: 64, height: 0.28, wind: 5.5, direction: 3.7, seed: 12 },
	{ tile: 24, height: 0.12, wind: 4.2, direction: 3.4, seed: 13 },
];

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground('#8aa6c8');
	scene.createAmbientLight({ color: '#ffffff', intensity: 0.8 });
	scene.createDirectionalLight({ direction: [-0.4, -0.7, -0.5], intensity: 2.5 });
	const camera = scene.createPerspectiveCamera({
		fov: 45,
		near: 0.1,
		far: 500,
		position: [0, 2.4, 8],
		target: [0, 0.3, -12],
	});
	scene.setActiveCamera(camera);
	// Thin masts and hulls along the water, each a small box, which the rippled surface mirrors.
	const mast = materials.standard({ color: '#2a2622', roughness: 0.7 });
	const hull = materials.standard({ color: '#e0d6c4', roughness: 0.6 });
	for (const [x, z, h] of [
		[-3.2, -14, 6],
		[1.4, -18, 7],
		[4.6, -13, 5.5],
	] as const) {
		scene.createMesh({
			mesh: geometry.box({ width: 0.06, height: h, depth: 0.06 }),
			material: mast,
			position: [x, h / 2, z],
		});
		scene.createMesh({
			mesh: geometry.box({ width: 1.4, height: 0.25, depth: 0.5 }),
			material: hull,
			position: [x, 0.1, z + 0.4],
		});
	}
	const ocean = createOcean(ctx, {
		camera,
		bands: BAY_BANDS,
		body: { color: [0.014, 0.06, 0.105], distance: 8 },
		material: { color: '#ffffff', attenuationColor: '#38b9e4', attenuationDistance: 12 },
	});
	return {
		onUpdate() {
			ocean.update();
		},
	};
});
