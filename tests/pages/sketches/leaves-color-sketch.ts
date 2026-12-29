// Orange leaves of @null3d/particles that lie in the sun over a plain background, with no ground
// drawn under them. `?view=over` looks at the faces that the sun lights, and `?view=under` at the
// undersides, which show the light that shines through. `?mesh=own` gives the leaves a mesh of the
// page's own, which draw with the add-on's plain material, and shows the light with no tone curve.
import { defineSketch } from '@null3d/engine';
import { createLeaves } from '@null3d/particles';

const params = new URL(import.meta.url).searchParams;
const under = params.get('view') === 'under';
const own = params.get('mesh') === 'own';

export default defineSketch(async (ctx) => {
	const { scene, geometry, post } = ctx;
	if (own) post.set({ toneMapping: 'none' });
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
		...(own && {
			mesh: geometry.fromArrays({
				positions: [-0.3, 0, -0.5, -0.3, 0, 0.5, 0.3, 0, 0.5, 0.3, 0, -0.5],
				normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
				indices: [0, 1, 2, 0, 2, 3],
			}),
		}),
	});
	return { onLateUpdate: () => leaves.update() };
});
