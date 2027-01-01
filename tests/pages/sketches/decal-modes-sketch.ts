// Three decals that change the surface under them, on a checker wall in light fog: from the left, a
// multiply decal, a gloss decal and a stain, with bare wall between them. The checker shows through
// all three. The gloss and the stain each reflect a light at their center, and the film between
// that reflection and the edge of the box adds no light of the fog's own.
import { defineSketch } from '@null3d/engine';

/** Where each decal stands along the wall, and the distance from the camera to the wall. */
const [MULTIPLY_X, GLOSS_X, STAIN_X] = [-2.3, 0, 2.3];
const DISTANCE = 5;
const TINT = '#b07050';
const FILM_ROUGHNESS = 0.2;

export default defineSketch(({ scene, geometry, materials, textures }) => {
	scene.setBackground('#8c98a4');
	// At the wall's distance this fog hides about a third of the light.
	scene.setFog({ curve: 'exponential', color: '#8c98a4', density: 0.08 });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 45, position: [0, 0, DISTANCE], target: [0, 0, 0] }),
	);
	scene.createAmbientLight({ intensity: 0.6 });
	// The sun shines straight at the wall, so the gloss decal reflects it at the middle of the view.
	scene.createDirectionalLight({ direction: [0, 0, -1], intensity: 1.5 });
	// As far from the wall as the camera, and twice as far to the side as the stain, so the stain
	// reflects this light at its center.
	scene.createPointLight({ position: [2 * STAIN_X, 0, DISTANCE], intensity: 30, range: 14 });

	const size = 64;
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const value = ((x >> 3) + (y >> 3)) % 2 === 0 ? 200 : 120;
			data.set([value, value, value, 255], (y * size + x) * 4);
		}
	const map = textures.fromData({
		width: size,
		height: size,
		data,
		colorSpace: 'srgb',
		filter: 'nearest',
	});
	scene.createMesh({
		mesh: geometry.plane({ width: 9, height: 9 }),
		material: materials.standard({ roughness: 0.95, metalness: 0, map }),
	});

	const box = geometry.box();
	for (const [x, material] of [
		[MULTIPLY_X, materials.decal({ mode: 'multiply', color: TINT })],
		[GLOSS_X, materials.decal({ mode: 'gloss', roughness: FILM_ROUGHNESS })],
		[STAIN_X, materials.decal({ mode: 'stain', color: TINT, roughness: FILM_ROUGHNESS })],
	] as const)
		scene.createMesh({ mesh: box, material, position: [x, 0, 0], scale: [1.7, 2.6, 0.6] });
	return {};
});
