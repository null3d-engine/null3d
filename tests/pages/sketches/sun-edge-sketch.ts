// The sun of a clear physical sky in the middle of the view, or with `?moon` the full moon, which
// stands across from it. `?hour=` is the time of day, `?fov=` the view's height in degrees, `?right=`
// and `?up=` turn the camera from the disc by parts of the view's height, and `?bloom` turns bloom on.
import { defineSketch, timeOfDay } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const number = (name: string, otherwise: number) => Number(params.get(name) ?? otherwise);
const DEGREE = Math.PI / 180;

export default defineSketch(({ scene, post, quality }) => {
	quality.set({ physicalSky: true });
	const { atmosphere, exposure } = timeOfDay(number('hour', 10), { model: 'physical' });
	post.set({ exposure, toneMapping: 'agx', bloom: params.has('bloom') ? {} : false });
	const fov = number('fov', 5);
	const [px, py, pz] = atmosphere.sunPosition;
	const far = Math.hypot(px, py, pz) * (params.has('moon') ? -1 : 1);
	const [x, y, z] = [px / far, py / far, pz / far];
	const flat = Math.hypot(x, z);
	// The view's right is level, and its up is square to both.
	const height = 2 * Math.tan((fov * DEGREE) / 2);
	const right = (number('right', 0) * height) / flat;
	const up = (number('up', 0) * height) / flat;
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov,
			position: [0, 0, 0],
			target: [x - z * right - x * y * up, y + flat * flat * up, z + x * right - y * z * up],
		}),
	);
	scene.setBackground({ atmosphere: { ...atmosphere, cloudCoverage: 0, stars: 0 } });
});
