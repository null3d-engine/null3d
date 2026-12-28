// The lookup form of light under the surface: a plain sphere and a scattering sphere in a low
// sun, and an opaque panel beside a back-lit panel with diffuse transmission. The lookup draws at
// presets where the blur has no taps (Low and Medium), and the blur draws at High and Ultra. The
// lookup spec measures the scattering sphere's terminator against the plain sphere, the back-lit
// panel's glow, and the lookup against the blur at High.
import { defineSketch } from '@null3d/engine';
import {
	BACK,
	CAMERA,
	PANEL_SIZE,
	PANEL_X,
	PANEL_Y,
	POINT,
	SPHERE_RADIUS,
	SPHERE_X,
	SPHERE_Y,
	SUN,
	SURFACE_COLOR,
	SURFACE_RADIUS,
} from './subsurface-lut-scene';

const params = new URL(import.meta.url).searchParams;
/** The blur's taps that the cost page asks for. */
const TAPS = ([0, 11, 17, 25] as const).find((taps) => taps === Number(params.get('taps'))) ?? 17;
/** True when the cost page's off side keeps the lookup, for a blur-against-lookup run. */
const OFF_LOOKUP = params.get('look') === 'lookup';
/** True when the lookup spec adds a clustered point light and a map to the scattering sphere. */
const CLUSTER = params.get('cluster') === '1';
const MAPS = params.get('maps') === '1';

export default defineSketch(({ scene, materials, geometry, textures, quality, time, page }) => {
	quality.set({
		minRenderScale: 1,
		maxRenderScale: 1,
		governor: false,
		bounceRays: 0,
		aoScale: 0,
		contactShadowSteps: 0,
		ssrScale: 0,
		dofSamples: 0,
		motionBlurSamples: 0,
	});
	scene.setBackground('#20242c');
	scene.setActiveCamera(scene.createPerspectiveCamera(CAMERA));
	scene.createDirectionalLight({
		direction: SUN,
		color: '#fff4e6',
		intensity: 3,
		castShadows: false,
	});
	scene.createDirectionalLight({
		direction: BACK,
		color: '#ffd8a0',
		intensity: 2.5,
		castShadows: false,
	});
	if (CLUSTER) {
		scene.createPointLight({
			position: POINT,
			color: '#fff4e6',
			intensity: 180,
			range: 24,
			castShadows: false,
		});
	}
	scene.createAmbientLight({ color: '#9fb4d8', intensity: 0.15 });
	const skin = { color: '#e0b49c', roughness: 0.5 };
	const around = { ...skin, subsurfaceRadius: SURFACE_RADIUS, subsurfaceColor: SURFACE_COLOR };
	const sphere = geometry.sphere({ radius: SPHERE_RADIUS, widthSegments: 48, heightSegments: 32 });
	const plain = materials.standard(skin);
	const white = MAPS
		? textures.fromData({
				width: 1,
				height: 1,
				data: new Uint8Array([255, 255, 255, 255]),
				colorSpace: 'srgb',
			})
		: undefined;
	const scatter = materials.standard({ ...around, ...(white ? { map: white } : {}) });
	[plain, scatter].forEach((material, k) => {
		scene.createMesh({
			mesh: sphere,
			material,
			position: [SPHERE_X[k] as number, SPHERE_Y, 0],
		});
	});
	const panel = geometry.plane({ width: PANEL_SIZE[0], height: PANEL_SIZE[1] });
	const dark = { color: '#4a3b30', roughness: 0.7, subsurfaceRadius: 0.08 };
	const panels = [
		materials.standard(dark),
		materials.standard({
			...dark,
			diffuseTransmission: 0.9,
			diffuseTransmissionColor: '#ffc08a',
			thickness: 0.02,
		}),
	];
	panels.forEach((material, k) => {
		scene.createMesh({
			mesh: panel,
			material,
			position: [PANEL_X[k] as number, PANEL_Y, 0],
		});
	});
	// For the cost page: the on side draws the blur at `taps`, or the lookup when they are 0. The
	// off side is plain, or the lookup when `look=lookup` asks for the blur against it.
	page.onMessage((message) => {
		if (message !== 'subsurface-lut' && message !== 'subsurface-lut-off') return;
		if (message === 'subsurface-lut-off') {
			scatter.set({ subsurfaceRadius: OFF_LOOKUP ? SURFACE_RADIUS : 0 });
			quality.set({ subsurfaceSamples: 0 });
			return;
		}
		scatter.set({ subsurfaceRadius: SURFACE_RADIUS });
		const frame = time.frame;
		const start = performance.now();
		quality.set({ subsurfaceSamples: TAPS });
		void scene
			.warmUp()
			.then(() =>
				page.post('settled', { frames: time.frame - frame, ms: performance.now() - start }),
			);
	});
});
