// The sky's cloud tier. `?mode=sky` draws the sky alone, and `?mode=environment` the sky with its
// environment map on spheres from mirror to rough, which shows whether the map holds the clouds.
// `?mode=physical` draws the physical sky and its map. `?mode=layers` draws the physical sky's
// layered clouds from the ground: a cumulus layer with towers, a storm tower's layer and a cirrus
// sheet. `?mode=sea` draws them from 3 km up, over a deck of stratocumulus, with the map on the
// spheres. `?fog=full` adds fog that hides the background, and
// `?layer=cover` an add-on's sky layer that covers the whole sky. The step count comes from the page's
// `?cloudSteps=` switch, which the manifest sets for each tier, so a GPU path whose preset stops at
// Medium draws the tier too.
import { defineFeature, defineSketch, timeOfDay } from '@null3d/engine';
import cover from './sky-layer-light.wgsl';

const params = new URL(import.meta.url).searchParams;
const mode = params.get('mode') ?? 'sky';

/** The sky that the tests draw: a low sun and a broken deck of cloud above the camera. */
const SKY = {
	sunPosition: [0.35, 0.22, -0.9] as [number, number, number],
	turbidity: 6,
	rayleigh: 2,
	mieCoefficient: 0.005,
	mieDirectionalG: 0.75,
	cloudCoverage: 0.5,
	cloudDensity: 0.5,
	cloudElevation: 0.45,
	cloudScale: 0.0002,
	cloudSpeed: 0,
	time: 12,
};

/** The physical sky's clouds, in the air and the light that `timeOfDay` gives. */
const PHYSICAL_CLOUDS = {
	cloudCoverage: 0.5,
	cloudDensity: 0.5,
	cloudElevation: 0.45,
	cloudScale: 0.0002,
	cloudSpeed: 0,
	time: 12,
};

/** The layered clouds of `?mode=layers`, seen from the ground, still in the clock's time. */
const LAYERS = {
	layers: [
		{ kind: 'cumulus', coverage: 0.45, towers: 0.35 },
		{ kind: 'cumulonimbus', coverage: 0.15 },
		{ kind: 'cirrus', coverage: 0.5 },
	],
	wind: 0,
	boil: 0,
	growth: 0,
	seed: 2,
} as const;

/** The layered clouds of `?mode=sea`: a deck below a camera 3 km up, and cirrus above it. */
const SEA = {
	layers: [
		{ kind: 'stratocumulus', base: 1500, thickness: 600, coverage: 0.8 },
		{ kind: 'cumulus', base: 1700, coverage: 0.3, towers: 0.5, top: 4200 },
		{ kind: 'cirrus', coverage: 0.4 },
	],
	wind: 0,
	boil: 0,
	growth: 0,
	seed: 5,
} as const;

export default defineSketch(async ({ scene, geometry, materials, assets, post }) => {
	const sea = mode === 'sea';
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 65,
			near: 0.1,
			far: 100,
			position: [0, 0, 0],
			target: sea ? [0, -0.1, -1] : [0, 0.28, -1],
		}),
	);
	const layered = mode === 'layers' || sea;
	const physical = mode === 'physical' || layered;
	// The physical sky draws its own light, so its exposure, its light and its map come from
	// `timeOfDay`, as the physical sky's own tests take them.
	const day = physical ? timeOfDay('goldenHour', { heading: 2.2 }) : undefined;
	const clouds = layered
		? { clouds: sea ? SEA : LAYERS, altitude: sea ? 3000 : 0, time: 1200 }
		: PHYSICAL_CLOUDS;
	scene.setBackground(day ? { atmosphere: { ...day.atmosphere, ...clouds } } : { sky: SKY });
	// Fog that hides the whole background, whose color every cloud must then take.
	if (params.get('fog') === 'full')
		scene.setFog({ color: '#8fa3b8', density: 1, background: 1, sunGlow: 0 });
	if (params.get('layer') === 'cover')
		scene.setSkyLayer(
			defineFeature({
				name: 'test-cover',
				frame: 'background',
				kind: 'draw',
				provides: ['sky'],
				views: ['main', 'scenePass', 'reflection'],
			}),
			{ wgsl: cover, refresh: 0 },
		);
	if (day) {
		post.set({ exposure: day.exposure });
		scene.createDirectionalLight({
			direction: day.light.direction,
			color: day.light.color,
			intensity: day.light.intensity,
		});
	}
	if (mode !== 'sky') {
		scene.setEnvironment(await assets.skyEnvironment());
		const sphere = geometry.sphere({ radius: 0.55, widthSegments: 48, heightSegments: 32 });
		const roughness = [0, 0.25, 0.5, 0.75, 1];
		for (let i = 0; i < roughness.length; i++) {
			const material = materials.standard({
				color: '#ffffff',
				metalness: 1,
				roughness: roughness[i] as number,
			});
			scene.createMesh({
				mesh: sphere,
				material,
				position: [-1.6 + i * 0.8, -0.25, -3],
			});
		}
	}
	return {};
});
