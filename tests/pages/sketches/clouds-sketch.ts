// The sky's cloud tier. `?mode=sky` draws the sky alone, and `?mode=environment` the sky with its
// environment map on spheres from mirror to rough, which shows whether the map holds the clouds.
// `?mode=physical` draws the physical sky and its map. `?mode=layers` draws the physical sky's
// layered clouds from the ground: a cumulus layer with towers, a storm tower's layer and a cirrus
// sheet. `?mode=sea` draws them from 3 km up, over a deck of stratocumulus, with the map on the
// spheres. `?mode=up` looks straight up at a layer about as deep as one step of the march, which
// must draw whole; the sky is the whole of its picture, so it builds no environment map. `?fog=full`
// adds fog of one color that hides the background, `?fog=sky` such fog in the sky's color, and `?layer=cover` an add-on's sky layer that covers the
// whole sky. In `?mode=sky`, `?away=0.035` turns the camera from the sun and puts the sun that
// high, and `?clear` leaves the clouds out, as it does in `?mode=physical`. The step count comes from the page's `?cloudSteps=`
// switch, which the manifest sets for each tier, so compatibility mode, whose preset stops at
// Medium, draws the tier too.
import { type CloudLayers, defineFeature, defineSketch, timeOfDay } from '@null3d/engine';
import cover from './sky-layer-light.wgsl';

const params = new URL(import.meta.url).searchParams;
const mode = params.get('mode') ?? 'sky';
/** The height of the sun behind the camera, as a share of its distance, or 0 for the usual sun ahead. */
const away = Number(params.get('away') ?? 0);

/** The sky that the tests draw: a low sun and a broken deck of cloud above the camera. */
const SKY = {
	sunPosition: [0.35, away || 0.22, -0.9] as [number, number, number],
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

/**
 * The layered clouds of `?mode=up`: a thin sheet high overhead and small clouds under it. A march
 * whose steps miss the sheet draws rings of open sky in it.
 */
const THIN = {
	layers: [
		{ kind: 'stratocumulus', base: 1000, thickness: 300, coverage: 0.1 },
		{ kind: 'stratus', base: 7000, thickness: 80, coverage: 0.75 },
	],
	wind: 0,
	boil: 0,
	growth: 0,
	seed: 2,
} as const;

/** The layers and the camera's height in meters of each mode that draws layered clouds. */
const LAYERED: Record<string, { clouds: CloudLayers; altitude: number }> = {
	layers: { clouds: LAYERS, altitude: 0 },
	sea: { clouds: SEA, altitude: 3000 },
	up: { clouds: THIN, altitude: 0 },
};

/** Where the camera looks: at the horizon by default, a little down from above the deck, or up. */
const TARGETS: Record<string, [number, number, number]> = {
	sea: [0, -0.1, -1],
	up: [0, 1, -0.001],
};

export default defineSketch(async ({ scene, geometry, materials, assets, post }) => {
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 65,
			near: 0.1,
			far: 100,
			position: [0, 0, 0],
			target: TARGETS[mode] ?? [0, 0.28, away ? 1 : -1],
		}),
	);
	const layered = LAYERED[mode];
	const physical = mode === 'physical' || layered !== undefined;
	// The physical sky draws its own light, so its exposure, its light and its map come from
	// `timeOfDay`, as the physical sky's own tests take them.
	const day = physical ? timeOfDay('goldenHour', { heading: 2.2 }) : undefined;
	const clouds = layered
		? { ...layered, time: 1200 }
		: params.has('clear')
			? { ...PHYSICAL_CLOUDS, cloudCoverage: 0 }
			: PHYSICAL_CLOUDS;
	scene.setBackground(
		day
			? { atmosphere: { ...day.atmosphere, ...clouds } }
			: { sky: params.has('clear') ? { ...SKY, cloudCoverage: 0 } : SKY },
	);
	// Fog that hides the whole background, whose color every cloud must then take.
	if (params.get('fog') === 'full')
		scene.setFog({ color: '#8fa3b8', density: 1, background: 1, sunGlow: 0 });
	if (params.get('fog') === 'sky') scene.setFog({ density: 1, background: 1 });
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
	// The up view shows the sky alone, with no sphere to reflect the sky map, so it builds neither
	// the map nor the spheres. The map marches the clouds across its six faces, which a view that
	// never shows it does not need.
	if (mode !== 'sky' && mode !== 'up') {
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
