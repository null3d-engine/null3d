// Thin posts at several distances before a wall, in one color and lit by ambient light alone. Each
// post hides only a little of the sky from the wall beside it, and less the farther it stands before
// the wall. The depth that ambient occlusion reads shows only the front of a post, so a search that
// takes each depth sample as a slab as deep as its thickness leaves the wall far behind a post its
// light. The color is dark under a strong light, so almost no light bounces back. ?ao turns the
// occlusion on.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;

/** The camera's distance from the wall, in meters, and its field of view, in degrees. */
const AWAY = 3;
const FOV = 50;
/** The posts' width, and how far the front of each stands before the wall, from the left. */
const WIDTH = 0.04;
const FRONTS = [0.1, 0.2, 0.3];
/** The distance between two posts, in meters. */
const APART = 0.9;

export default defineSketch(({ scene, geometry, materials, post, quality }) => {
	quality.set({ governor: false, aoScale: 0.5 });
	post.set({
		ao: params.has('ao') ? { radius: 0.25 } : false,
		bloom: false,
		vignette: false,
		toneMapping: 'none',
	});
	scene.setBackground('#8090a0');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: FOV,
			near: 0.1,
			far: 100,
			position: [0, 0, AWAY],
			target: [0, 0, 0],
		}),
	);
	scene.createAmbientLight({ color: '#ffffff', intensity: 30 });
	const material = materials.standard({ color: [0.02, 0.02, 0.02], roughness: 1, metalness: 0 });
	scene.createMesh({
		mesh: geometry.box({ width: 8, height: 5, depth: 0.2 }),
		material,
		position: [0, 0, -0.1],
	});
	const mesh = geometry.box({ width: WIDTH, height: 4, depth: WIDTH });
	FRONTS.forEach((front, k) => {
		scene.createMesh({ mesh, material, position: [(k - 1) * APART, 0, front - WIDTH / 2] });
	});
});
