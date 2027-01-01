// A dark unlit plain under broken clouds, with the lit fog lit by a low sun. The clouds shade the
// fog through their shadow map, so rays between cloud patches show in the haze; ?shade=off draws
// the same scene with no cloud shadows, whose fog light is even across the view. ?shade=mean keeps
// the cloud shadows' strength but shrinks their map's reach to almost nothing, so every fog cell
// takes the map's mean shade instead of its own value; the test compares the two patterns. The
// fog has a dark color of its own and takes no background share, so the sun's light in the fog is
// the only difference between the pictures. The sky draws its clouds as flat layers, which a
// software GPU draws in time; their shadow map is the same.
import { type CloudLayers, defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const SHADE = params.get('shade') ?? 'on';
const SUN = Number(params.get('sun') ?? 250);
const ELEV = Number(params.get('elev') ?? 22);
const radians = (degrees: number) => (degrees * Math.PI) / 180;

const CLOUDS: CloudLayers = {
	wind: 0,
	boil: 0,
	growth: 0,
	layers: [
		{
			kind: 'cumulus',
			base: 90,
			thickness: 70,
			coverage: 0.55,
			size: 280,
			towers: 0,
			density: 3,
		},
	],
};

export default defineSketch(({ scene, geometry, materials, quality, post }) => {
	quality.set({
		fogSlices: 32,
		cloudSteps: 0,
		minRenderScale: 1,
		maxRenderScale: 1,
		governor: false,
	});
	post.set({ toneMapping: 'none', exposure: 1 });
	const up = Math.sin(radians(ELEV));
	const along = Math.cos(radians(ELEV));
	const toward = [along * Math.cos(radians(SUN)), up, along * Math.sin(radians(SUN))] as [
		number,
		number,
		number,
	];
	scene.createDirectionalLight({
		direction: [-toward[0], -toward[1], -toward[2]],
		intensity: 4,
		color: '#ffe0b0',
	});
	scene.setBackground({
		atmosphere: {
			sunPosition: toward,
			sunIntensity: 3.6,
			showSunDisc: false,
			clouds: CLOUDS,
			aerialPerspective: 0,
		},
	});
	if (SHADE === 'on') scene.setCloudShadows({ distance: 1400 });
	else if (SHADE === 'mean') scene.setCloudShadows({ distance: 1 });
	scene.setFog({
		color: '#0a0c10',
		density: 0.004,
		background: 0,
		volumetric: { intensity: 1.2, anisotropy: 0.7, distance: 600 },
	});
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 50,
			near: 1,
			far: 12000,
			position: [0, 60, 0],
			target: [0, 0, -600],
		}),
	);
	scene.createMesh({
		mesh: geometry.box({ width: 12000, height: 10, depth: 12000 }),
		material: materials.unlit({ color: '#0b0d10' }),
		position: [0, -5, -3000],
	});
});
