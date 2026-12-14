// A close view of one cumulus layer's tower surface, for comparing the thermal lobe model with
// the reference's cauliflower. The scene holds one hour, and the engine's hold switch freezes the
// cloud clock, so two builds can be compared on the same frame. `?hour=` sets the hour, `?altitude=`
// the camera's height above the ground, `?look=` the target's height and `?cover=` the layer's
// coverage, which opens or fills the gaps between the towers.
import { defineSketch, timeOfDay } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const hour = Number(params.get('hour') ?? '17.2');
const altitude = Number(params.get('altitude') ?? '2600');
const look = Number(params.get('look') ?? '0.18');
const cover = Number(params.get('cover') ?? '0.6');
const variety = Number(params.get('variety') ?? '0.6');
const definition = Number(params.get('definition') ?? '0.5');
const day = timeOfDay(hour, { heading: -0.55, model: 'physical' });

/** A cumulus layer whose towers stand near the camera, and the clock that grows and frays them. */
const clouds = {
	layers: [
		{
			kind: 'cumulus' as const,
			base: 3000,
			thickness: 600,
			coverage: cover,
			towers: 0.8,
			top: 7000,
			lifetime: 1800,
			size: 2400,
		},
	],
	wind: 0.2,
	windDirection: 180,
	boil: 1.2,
	growth: 1.2,
	variety,
	definition,
	seed: 5,
};

const sky = {
	altitude,
	haze: 1,
	clouds,
	time: 0,
	sunPosition: day.atmosphere.sunPosition,
	moonPosition: day.atmosphere.moonPosition,
	sunIntensity: day.atmosphere.sunIntensity,
	moonIntensity: 0,
	stars: 0,
};

export default defineSketch(({ scene, quality }) => {
	quality.set({ cloudSteps: 64, physicalSky: true, governor: false });
	scene.setBackground({ atmosphere: sky });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 28,
			near: 0.1,
			far: 100,
			position: [0, 0, 0],
			target: [-0.98, look, 0],
		}),
	);
});
