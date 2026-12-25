// An unlit red wall that fills the view, so no pixel shows the green background. On the page's
// `add` message, the sketch puts a box with a new custom material in front of the wall, with no
// warm-up, and posts `added`. The box shares its vertex format with the wall, so on WebGPU the
// pipeline that draws its depth is there at once, while the material's own pipeline still builds.
// The page finds the box by its exact magenta, and a hole by the background's green.
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, materials, geometry, page, post, quality }) => {
	quality.set({ governor: false });
	post.set({ toneMapping: 'none' });
	scene.setBackground('#00ff00');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 40, position: [0, 0, 10], near: 1, far: 40 }),
	);
	scene.createMesh({
		mesh: geometry.box({ width: 40, height: 40, depth: 1 }),
		material: materials.unlit({ color: '#ff0000' }),
		position: [0, 0, -4],
	});
	page.onMessage((type) => {
		if (type !== 'add') return;
		scene.createMesh({
			mesh: geometry.box({ width: 3, height: 3, depth: 1 }),
			material: materials.shader({
				wgsl: /* wgsl */ `
fn unlit(input: SurfaceInput) -> vec4f {
    return vec4f(1.0, 0.0, 1.0, 1.0);
}
`,
			}),
		});
		page.post('added');
	});
});
