// A sea that reaches to the camera's far plane, under a physical sky that takes the whole of the
// scene's fog, with the volumetric fog lit by a low sun, or with ?light=moon by a low moon. The haze
// is thin and thins with height, over kilometers, and the volumetric fog's grid ends long before the
// horizon. ?strength= sets the volumetric fog's intensity in tenths; 0 leaves its light out.
// ?exposure= sets the exposure in thousandths, with no tone curve, and ?look draws with the ACES
// curve. ?background= sets the share of the fog that the sky takes, in hundredths.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const MOON = params.get('light') === 'moon';
const STRENGTH = Number(params.get('strength') ?? 10) / 10;
const EXPOSURE = Number(params.get('exposure') ?? 1000) / 1000;
const BACKGROUND = Number(params.get('background') ?? 100) / 100;

/** The camera's height over the sea, which sets the horizon a few pixels under the view's middle. */
const EYE = 300;
/** The light's height over the horizon in degrees, and its turn from the view's middle. */
const HEIGHT = MOON ? 26 : 9;
const TURN = 8;

const radians = (degrees: number) => (degrees * Math.PI) / 180;

export default defineSketch(({ scene, geometry, materials, quality, post }) => {
	quality.set({ fogSlices: 32, minRenderScale: 1, maxRenderScale: 1, governor: false });
	post.set({ toneMapping: params.has('look') ? 'aces' : 'none', exposure: EXPOSURE });
	const up = Math.sin(radians(HEIGHT));
	const along = Math.cos(radians(HEIGHT));
	const toLight: [number, number, number] = [
		along * Math.sin(radians(TURN)),
		up,
		-along * Math.cos(radians(TURN)),
	];
	scene.createDirectionalLight({
		direction: [-toLight[0], -toLight[1], -toLight[2]],
		color: MOON ? '#cfdcff' : '#ffd29a',
		intensity: MOON ? 0.3 : 3,
	});
	scene.setBackground({
		atmosphere: {
			sunPosition: MOON ? [0, -0.6, 0.8] : toLight,
			...(MOON && { moonPosition: toLight }),
			showSunDisc: false,
			aerialPerspective: 0,
		},
	});
	scene.setFog({
		color: MOON ? '#1a2230' : '#8f9cb0',
		density: 0.00005,
		heightFalloff: 0.0005,
		background: BACKGROUND,
		volumetric: { intensity: STRENGTH, anisotropy: 0.6, distance: 2200 },
	});
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			near: 1,
			far: 42000,
			position: [0, EYE, 0],
			target: [0, EYE, -1],
		}),
	);
	scene.createMesh({
		mesh: geometry.box({ width: 120_000, height: 10, depth: 120_000 }),
		material: materials.standard({ color: '#16303c', roughness: 0.9 }),
		position: [0, -5, 0],
	});
});
