// An even ground that runs from far behind the focus of the lens to close in front of it, so each
// row of the image has a blur of its own and the blur grows from row to row. The spec
// dof-ramp.spec.ts reads the rows. ?dof turns depth of field on, focused at 8 m; without it the
// ground stays sharp. ?stripes lays thin light stripes on the ground, which run away from the
// camera, so the rows show how much of the detail the blur keeps. ?lamps stands small bright lamps
// in front of the focus and behind it, over a black ground. ?slide= moves the camera to its right
// by that many meters.
//
// The module uses no type annotations: an address whose last value holds a dot, such as slide=0.5,
// makes the dev server read the module as JavaScript.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const STRIPES = params.has('stripes');
const LAMPS = params.has('lamps');
const SLIDE = Number(params.get('slide') ?? 0);

export default defineSketch(({ scene, materials, geometry, post, quality }) => {
	quality.set({ dofSamples: 43 });
	// No tone curve, so the image's rows hold the light itself.
	post.set({ toneMapping: 'none' });
	if (params.has('dof'))
		post.set({ dof: { aperture: 1.4, focalLength: 85, focusDistance: 8, maxBlur: 0.05 } });
	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({
		near: 0.1,
		far: 100,
		position: [SLIDE, 1, 0],
		target: [SLIDE, 0, -4.7],
	});
	camera.setFocalLength(85);
	scene.setActiveCamera(camera);
	scene.createMesh({
		mesh: geometry.box({ width: 40, height: 0.02, depth: 80 }),
		material: materials.unlit({ color: LAMPS ? '#000000' : '#808080' }),
		position: [0, -0.01, -30],
	});
	// Two posts of the ground's own light, in front of the focus and behind it, so their edges mix a
	// near blur with a far one and the image still holds one light everywhere.
	if (!STRIPES && !LAMPS)
		for (const [x, z] of [
			[-0.25, -4],
			[0.4, -9.5],
		] as const)
			scene.createMesh({
				mesh: geometry.box({ width: 0.08, height: 0.6, depth: 0.08 }),
				material: materials.unlit({ color: '#808080' }),
				position: [x, 0.3, z],
			});
	if (STRIPES) {
		const mesh = geometry.box({ width: 0.05, height: 0.001, depth: 80 });
		const material = materials.unlit({ color: '#c0c0c0' });
		for (let k = -25; k <= 25; k++)
			scene.createMesh({ mesh, material, position: [k * 0.1, 0.001, -30] });
	}
	if (LAMPS) {
		const mesh = geometry.sphere({ radius: 0.012 });
		const lamp = materials.unlit({ color: '#ffffff' });
		// Each lamp stands clear of the others in the image, from nearest to farthest.
		for (const [x, z] of [
			[-0.35, -3.6],
			[0.2, -5],
			[-0.5, -6.5],
			[0.4, -8],
			[-0.4, -10],
			[0.6, -12.5],
		] as const)
			scene.createMesh({ mesh, material: lamp, position: [x, 0.02, z] });
	}
	return {};
});
