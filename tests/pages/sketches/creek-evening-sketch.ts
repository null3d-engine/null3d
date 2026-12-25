// The evening layer that Creek's dome lays over the sky, alone: its violet and blue bands and the
// low sun's glow, over a plain grey sky, soon after sunset. The camera looks at right angles to the
// set sun, which lies to the left, so one picture holds the sun's side and the far side. ?sky=black
// makes the sky behind the layer black, and ?clouds=off leaves the dome out.
import { defineSketch } from '@null3d/engine';
import { createClouds } from '../../../examples/showcase/creek/clouds';

const params = new URL(import.meta.url).searchParams;
/** The direction toward the sun, just under the horizon, where the evening's violet is whole. */
const SUNWARD: [number, number, number] = [-Math.cos(0.04), -Math.sin(0.04), 0];

export default defineSketch(async (ctx) => {
	const { scene, post } = ctx;
	post.set({ toneMapping: 'none' });
	scene.setBackground(params.get('sky') === 'black' ? '#000000' : '#404040');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 70,
			near: 1,
			far: 9000,
			position: [0, 0, 0],
			target: [0, 0, -1],
		}),
	);
	if (params.get('clouds') !== 'off') {
		const clouds = await createClouds(ctx, 'low', { hidden: true });
		clouds.update([0.02, 0.03, 0.09], { toward: [0, 1, 0], color: [0, 0, 0] }, SUNWARD);
	}
	return {};
});
