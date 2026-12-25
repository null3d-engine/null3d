// White water of every strength over a black bed, seen from straight above. Bands across the view hold
// the strengths, weakest first, and they keep their width in the picture at every height. `?up` sets
// the camera's height over the water, in meters, and `?at` moves the view to another place on it.
import { defineSketch } from '@null3d/engine';
import { createWater } from '@null3d/water';
import { FOV, STRENGTHS, WIDE } from './water-foam-amount-scene';

const switches = new URL(import.meta.url).searchParams;
const up = Number(switches.get('up') ?? 3);
const at = Number(switches.get('at') ?? 0);
/** How far the water reaches on each side of the middle, in meters. */
const REACH = 80;

export default defineSketch((ctx) => {
	const { scene, geometry, materials, textures } = ctx;
	scene.setBackground('#000000');
	scene.createHemisphereLight({ skyColor: '#ffffff', groundColor: '#808080', intensity: 1.6 });
	const camera = scene.createPerspectiveCamera({
		fov: FOV,
		near: 0.05,
		far: 200,
		position: [at, up, at + 0.001],
		target: [at, 0, at],
	});
	scene.setActiveCamera(camera);
	scene.createMesh({
		mesh: geometry.box({ width: 2 * REACH, height: 0.2, depth: 2 * REACH }),
		material: materials.unlit({ color: '#000000' }),
		position: [0, -0.7, 0],
	});
	const texels = 100;
	const width = STRENGTHS * texels;
	const data = new Uint8Array(width * 4);
	for (let x = 0; x < width; x++) {
		const strength = (Math.floor(x / texels) + 1) / STRENGTHS;
		data.set([128, Math.round(strength * 255), 0, 255], x * 4);
	}
	const across = 2 * up * Math.tan((FOV * Math.PI) / 360) * WIDE;
	const water = createWater(ctx, {
		shapes: {
			kind: 'river',
			middle: [
				[0, -REACH],
				[0, 0],
				[0, REACH],
			],
			halfWidth: REACH,
			depth: 0.6,
			speed: 0.8,
			bed: () => 0.6,
		},
		camera,
		ripple: 0,
		waveAmplitude: 0,
		foam: {
			texture: textures.fromData({ width, height: 1, data, colorSpace: 'linear' }),
			origin: [at - across / 2, -REACH],
			size: [across, 2 * REACH],
			solid: true,
		},
	});
	return { onUpdate: () => water.update() };
});
