// The sun of a clear physical sky in the middle of the view, or with `?moon` the full moon, which
// stands across from it. `?hour=` is the time of day, `?fov=` the view's height in degrees, and
// `?right=` and `?up=` turn the camera from the disc by parts of the view's height. `?fog=` is the share
// of the sky that fog hides, `?aerial=0` leaves the air's aerial perspective out so the fog keeps one
// colour, and `?veil=` the opacity of an even sheet of high cloud, which stands as
// a plane, or with `?steps=` is marched in so many steps. `?light=` is a share of the usual exposure,
// and `?linear` leaves out the tone curve.
import { defineSketch, timeOfDay } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const number = (name: string, otherwise: number) => Number(params.get(name) ?? otherwise);
const DEGREE = Math.PI / 180;

export default defineSketch(({ scene, post, quality }) => {
	quality.set({ physicalSky: true, cloudSteps: number('steps', 0) });
	const { atmosphere, exposure } = timeOfDay(number('hour', 10), { model: 'physical' });
	post.set({
		exposure: exposure * number('light', 1),
		toneMapping: params.has('linear') ? 'none' : 'agx',
		bloom: false,
	});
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
	const fog = number('fog', 0);
	if (fog) scene.setFog({ color: '#5a6470', density: 1, background: fog });
	const veil = number('veil', 0);
	const sheet = { kind: 'cirrus' as const, coverage: 1, opacity: veil, size: 50_000 };
	scene.setBackground({
		atmosphere: {
			...atmosphere,
			aerialPerspective: number('aerial', 1),
			cloudCoverage: 0,
			stars: 0,
			...(veil && { clouds: { layers: [sheet], wind: 0 } }),
		},
	});
});
