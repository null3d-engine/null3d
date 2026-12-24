// A lit floor under a sun that casts shadows, with no caster at the start, so no shadow pipeline
// is built. On the page's `add` message, the sketch adds a magenta box that casts a shadow, with no
// warm-up, and posts `added`. The frames that draw before the box's shadow pipeline is built skip
// its shadow draws, and the cached shadow map must draw again once that pipeline is built, or the
// shadow never comes. The page finds the box by its exact color and the shadow by the darker floor.
import { defineSketch } from '@null3d/engine';

/** The flat rotation that lays a plane, made in x and y, on the ground. */
const FLAT = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] as const;

export default defineSketch(({ scene, materials, geometry, page, post, quality }) => {
	quality.set({ governor: false });
	post.set({ toneMapping: 'none' });
	scene.setBackground('#2050a0');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			position: [0, 14, 10],
			target: [0, 0, 0],
			near: 1,
			far: 80,
		}),
	);
	scene.createDirectionalLight({
		direction: [0.6, -0.7, 0.2],
		color: '#ffffff',
		intensity: 3,
		castShadows: true,
		shadow: { cascades: 2, mapSize: 512, distance: 40 },
	});
	scene.createAmbientLight({ color: '#ffffff', intensity: 0.3 });
	scene.createMesh({
		mesh: geometry.plane({ width: 40, height: 40 }),
		material: materials.standard({ color: '#c8c8c8', roughness: 1 }),
		rotation: FLAT,
		receiveShadows: true,
	});
	page.onMessage((type) => {
		if (type !== 'add') return;
		scene.createMesh({
			mesh: geometry.box({ width: 2, height: 3, depth: 2 }),
			material: materials.unlit({ color: '#ff00ff' }),
			position: [-2, 1.5, 0],
			castShadows: true,
		});
		page.post('added');
	});
});
