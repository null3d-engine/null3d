// One star of a star map, near the middle of the view of a dark physical sky. `?kelvin=` is the
// star's color temperature, `?ascension=` moves it along its circle of the sky, down to the horizon
// at 0, `?cover=` draws clouds, `?aside=` turns the camera from the star by a part of the view's
// height, and `?map=none` leaves the map out, so the sky scatters its own stars. `?glow` puts an even
// white glow between the stars, `?stars=` is their brightness and `?exposure=` the camera's. The
// picture has no tone curve, so its values stay in step with the light.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
/** The star's place in the sky, by default high enough that it does not twinkle, and its magnitude. */
const RIGHT_ASCENSION = Number(params.get('ascension') ?? 60);
const [DECLINATION, MAGNITUDE] = [30, 1] as const;
/** The view's height in degrees. */
const FOV = 5;
const DEGREE = Math.PI / 180;
const WHITE = new Uint8Array(8 * 4 * 4).fill(255);

export default defineSketch(async ({ assets, scene, post, quality }) => {
	quality.set({ physicalSky: true });
	post.set({ exposure: Number(params.get('exposure') ?? 0.15), toneMapping: 'none', bloom: false });
	const starMap =
		params.get('map') === 'none'
			? undefined
			: await assets.starMapFromData(
					[RIGHT_ASCENSION, DECLINATION, MAGNITUDE, Number(params.get('kelvin') ?? 6500)],
					params.has('glow') ? { glow: { width: 8, height: 4, data: WHITE } } : {},
				);
	const across = Math.cos(DECLINATION * DEGREE);
	const star = [
		across * Math.cos(RIGHT_ASCENSION * DEGREE),
		across * Math.sin(RIGHT_ASCENSION * DEGREE),
		Math.sin(DECLINATION * DEGREE),
	] as const;
	// The camera turns to the side along the level way across the star's direction.
	const flat = Math.hypot(star[0], star[2]);
	const turn = 2 * Math.tan((FOV * DEGREE) / 2) * Number(params.get('aside') ?? 0);
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: FOV,
			position: [0, 0, 0],
			target: [star[0] - (star[2] / flat) * turn, star[1], star[2] + (star[0] / flat) * turn],
		}),
	);
	scene.setBackground({
		atmosphere: {
			sunPosition: [0, -1, 0],
			moonIntensity: 0,
			cloudCoverage: Number(params.get('cover') ?? 0),
			cloudDensity: 1,
			stars: Number(params.get('stars') ?? 1),
			...(starMap && { starMap }),
		},
	});
});
