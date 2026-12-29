// A steep open sea at a low sun, seen from a boat's height. `?glow=` sets how strongly the sun shines
// through the tops of the waves, and `?sun=behind` puts the sun behind the eye, where no wave stands
// between the two, and `?sun=setting` puts it ahead at the horizon. A plain sky color stands behind the sea, so only the waves can change a picture.
import { defineSketch } from '@null3d/engine';
import { createOcean } from '@null3d/water';

const params = new URL(import.meta.url).searchParams;

/** The sun touches the horizon. */
const SETTING = params.get('sun') === 'setting';

export default defineSketch((ctx) => {
	const { scene, post } = ctx;
	post.set({ toneMapping: 'none' });
	scene.setBackground('#405060');
	const ahead = params.get('sun') === 'behind' ? -1 : 1;
	scene.createDirectionalLight({ direction: [0, SETTING ? -0.002 : -0.25, ahead], intensity: 2 });
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 0.1,
		far: 2000,
		position: [0, 3, 0],
		target: [0, 1.6, -20],
	});
	scene.setActiveCamera(camera);
	const ocean = createOcean(ctx, {
		camera,
		bands: [
			{ tile: 120, height: 1.6, wind: 12, direction: Math.PI / 2, seed: 1 },
			{ tile: 31, height: 0.5, wind: 8, direction: 1.3, seed: 2 },
		],
		foam: 4,
		body: { color: [0.03, 0.06, 0.09], distance: 8 },
		glow: Number(params.get('glow') ?? 0),
	});
	return {
		onUpdate() {
			ocean.update();
		},
	};
});
