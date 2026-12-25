// The evening layer that Creek's dome lays over the sky, alone: its violet and blue bands and the
// low sun's glow, over a plain grey sky with two black panels that stand past the dome. The camera
// looks at right angles to the set sun, which lies to the left, so one picture holds the sun's side
// and the far side. ?clouds=off leaves the dome out.
import { defineSketch } from '@null3d/engine';
import { createClouds } from '../../../examples/showcase/creek/clouds';

const params = new URL(import.meta.url).searchParams;
/** The distance of the panels, in meters, and the middles, width and height of each. */
const AWAY = 2400;
const PANELS = [-2600, 2600];
const PANEL = { width: 900, height: 4000 };

export default defineSketch(async (ctx) => {
	const { scene, geometry, materials, post } = ctx;
	post.set({ toneMapping: 'none' });
	scene.setBackground('#404040');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 70,
			near: 1,
			far: 9000,
			position: [0, 0, 0],
			target: [0, 0, -1],
		}),
	);
	const black = materials.unlit({ color: '#000000', fog: false });
	for (const x of PANELS)
		scene.createMesh({
			mesh: geometry.plane(PANEL),
			material: black,
			position: [x, PANEL.height / 2, -AWAY],
		});
	if (params.get('clouds') !== 'off') {
		const clouds = await createClouds(ctx, 'low', { hidden: true });
		clouds.update([0.02, 0.03, 0.09], { toward: [0, 1, 0], color: [0, 0, 0] }, [-1, 0, 0]);
	}
	return {};
});
