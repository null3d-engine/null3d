// A bright, thin, upright tube on black with the lens kit's streak over it, for the test that the
// streak has no stripes and no hard edge. The view shows one pixel of the canvas as one unit,
// `?rows=` units high. `?level=` names the level of bloom's chain that the streak reads, and
// `?size=64` takes Low's bloomSize. `?scale=` fixes the render scale. Bloom's own glow stays off the picture.
//
// The module uses no type annotations: an address whose last value holds a dot makes the dev server
// read the module as JavaScript.
import { defineSketch } from '@null3d/engine';
import { createLensKit } from '../../../examples/addons/lens-kit/index';
import { TUBE_HALF } from '../../lib/lens-tube';

const params = new URL(import.meta.url).searchParams;
const rows = Number(params.get('rows'));
const scale = Number(params.get('scale') ?? 1);

export default defineSketch((ctx) => {
	const { scene, materials, geometry, post, quality } = ctx;
	quality.set({ minRenderScale: scale, maxRenderScale: scale, governor: false });
	quality.set({ bloomSize: params.get('size') === '64' ? 64 : 512 });
	post.set({ toneMapping: 'none', bloom: { blend: 'add', intensity: 1e-4, threshold: 1 } });
	createLensKit(ctx, { streak: 0.4, bloomLevel: Number(params.get('level')) });
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createOrthographicCamera({
			height: rows,
			position: [0, 0, rows],
			target: [0, 0, 0],
			near: 1,
			far: 2 * rows,
		}),
	);
	scene.createMesh({
		mesh: geometry.box({ width: 2 * TUBE_HALF * rows, height: 0.6 * rows, depth: 1 }),
		material: materials.standard({
			color: '#000000',
			roughness: 1,
			emissive: '#ffffff',
			emissiveIntensity: 5,
		}),
	});
});
