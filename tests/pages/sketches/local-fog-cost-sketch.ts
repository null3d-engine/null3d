// The local fog volume cost scene: volumetric fog with the chosen number of boxes covering the
// whole view (?cover=full) or eight small boxes at one spot (?cover=small), with ?noise= on or off.
// The page turns the volumes off and on to time both sides. The fog's base density and a shadowed
// directional light stay the same on both sides.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const SLICES = params.get('slices');
const SLICE_COUNT = SLICES === '0' ? 0 : SLICES === '32' ? 32 : SLICES === '96' ? 96 : 64;
const COUNT = Math.max(0, Math.min(8, Math.trunc(Number(params.get('count') ?? '0'))));
const NOISE = Number(params.get('noise') ?? '0');
const COVER = params.get('cover') ?? 'full';
const SCALE = Number(params.get('scale') ?? '1');

function volume(index: number) {
	if (COVER === 'small')
		return {
			center: [((index % 2) * 2 - 1) * 1.5, 8, -40],
			size: [20, 12, 16],
			density: 0.035,
			color: '#ffffff',
			softness: 4,
			noise: NOISE,
			noiseScale: 0.2,
			drift: [0.5, 0.1, 0],
		};
	return {
		center: [0, 8, -60],
		size: [400, 200, 320],
		density: 0.01,
		color: '#ffffff',
		softness: 0,
		noise: NOISE,
		noiseScale: 0.2,
		drift: [0.5, 0.1, 0],
	};
}

const VOLUMES = Array.from({ length: COUNT }, (_, index) => volume(index));
const BASE = {
	color: '#8090a0',
	density: 0.004,
	height: 0,
	heightFalloff: 0.05,
	background: 0,
	volumetric: { intensity: 0.6, anisotropy: 0.6, distance: 120 },
};
const WITH = { ...BASE, volumes: VOLUMES };

export default defineSketch(({ scene, quality, page }) => {
	quality.set({
		fogSlices: SLICE_COUNT,
		minRenderScale: SCALE,
		maxRenderScale: SCALE,
		governor: false,
	});
	scene.setBackground('#000000');
	const length = Math.hypot(0.2, -0.25, 0.9);
	scene.createDirectionalLight({
		direction: [0.2 / length, -0.25 / length, 0.9 / length],
		intensity: 0.8,
		color: '#ffffff',
		castShadows: true,
		shadow: { distance: 120, mapSize: 1024 },
	});
	scene.setFog(COUNT > 0 ? WITH : BASE);
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 50,
			near: 1,
			far: 2000,
			position: [0, 8, 0],
			target: [0, 8, -40],
		}),
	);
	page.onMessage((message) => {
		if (message === 'off') scene.setFog(BASE);
		if (message === 'on') {
			scene.setFog(COUNT > 0 ? WITH : BASE);
			page.post('settled', {});
		}
	});
});
