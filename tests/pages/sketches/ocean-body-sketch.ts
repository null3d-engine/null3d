// A calm sea from straight above, over an even slope that falls from one meter deep at the left edge
// of the bed to forty at the right. The sea scatters a blue of its own. `?bed=red` paints the bed red
// in place of white, so a test can tell where the water still shows it. `?light=` sets the strength
// of the only light, 2 by default. `?look=screen` keeps the engine's own tone curve, and gives the
// bed the color of sand and the water a turquoise tint, as a bay has them. `?view=below` looks up at the sky through the surface instead, and
// `?body=off` leaves the water's own color out.
import { defineSketch } from '@null3d/engine';
import { createOcean } from '@null3d/water';

const params = new URL(import.meta.url).searchParams;
const red = params.get('bed') === 'red';
const screen = params.get('look') === 'screen';
const below = params.get('view') === 'below';

export default defineSketch((ctx) => {
	const { scene, geometry, materials, post } = ctx;
	scene.setBackground(below ? '#87a9c4' : '#000000');
	if (!screen) post.set({ toneMapping: 'none' });
	scene.createAmbientLight({ color: '#ffffff', intensity: Number(params.get('light') ?? 2) });
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 1,
		far: 500,
		position: [0, below ? -20 : 60, 0],
		target: [0, 0, -0.01],
	});
	scene.setActiveCamera(camera);
	if (!below)
		scene.createMesh({
			mesh: geometry.fromArrays({
				positions: [-40, -1, -60, -40, -1, 60, 40, -40, 60, 40, -40, -60],
				normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
				indices: [0, 1, 2, 0, 2, 3],
			}),
			material: materials.standard({
				color: screen ? '#d9c39a' : red ? '#ff0000' : '#ffffff',
				roughness: 1,
			}),
		});
	const ocean = createOcean(ctx, {
		camera,
		bands: [
			{ tile: 200, height: 0.02, wind: 5, direction: 0, seed: 1 },
			{ tile: 40, height: 0.01, wind: 4, direction: 0.4, seed: 2 },
		],
		...(params.get('body') === 'off'
			? {}
			: { body: { color: screen ? [0.03, 0.06, 0.105] : [0.02, 0.1, 0.25], distance: 8 } }),
		material: {
			color: '#ffffff',
			attenuationColor: screen ? '#38b9e4' : '#ffffff',
			attenuationDistance: 12,
		},
	});
	return {
		onUpdate() {
			ocean.update();
		},
	};
});
