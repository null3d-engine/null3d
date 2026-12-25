// Orange leaves of @null3d/particles that lie in the sun over a plain background, with no ground
// drawn under them. `?view=over` looks at the faces that the sun lights, and `?view=under` at the
// undersides, which show the light that shines through.
import { defineSketch } from '@null3d/engine';
import { createLeaves } from '@null3d/particles';

const under = new URL(import.meta.url).searchParams.get('view') === 'under';

export default defineSketch(async (ctx) => {
	const { scene } = ctx;
	scene.setBackground('#5a6c88');
	scene.createDirectionalLight({ direction: [-0.2, -1, -0.2], intensity: 3, castShadows: true });
	scene.createAmbientLight({ intensity: 0.3 });
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		near: 0.05,
		far: 20,
		position: [0, under ? -1.3 : 1.3, 0.05],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	const leaves = await createLeaves(ctx, {
		from: [{ at: [0, 4, 0], radius: 0.8 }],
		ground: { size: 8, height: () => 0 },
		count: 120,
		rate: 0,
		size: [0.14, 0.2],
		colors: ['#e0701c'],
		shade: [0.9, 1],
		dry: 0,
	});
	return { onLateUpdate: () => leaves.update() };
});
