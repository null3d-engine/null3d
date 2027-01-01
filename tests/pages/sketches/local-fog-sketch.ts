// A lit floor through the volumetric fog, with a box of local mist in the middle of the view.
// ?volumes=off draws the same scene without the box. ?wall=front puts a bright wall in front of the
// box, which hides it, and ?wall=behind puts one behind it, which the mist dims. ?shadow=1 adds a
// caster that shades the right half of the box, and ?tint colors it. ?noise=1 makes the mist uneven,
// and ?shift=1 moves the box while the camera stays, which its noise must follow. ?softness= and
// ?slices= set the box's soft edge and the grid's slices: 0 slices draw no box. The base fog has no
// density, so the box holds the only fog; ?fog gives it some, which must not dim the scene twice.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const ON = params.get('volumes') !== 'off';
const WALL = params.get('wall') ?? 'none';
const SHADOW = params.get('shadow') === '1';
const NOISE = Number(params.get('noise') ?? 0);
const SOFTNESS = params.get('softness') === null ? 4 : Number(params.get('softness'));
const SLICES = Number(params.get('slices') ?? 64) as 0 | 32 | 64;
/** How far the box stands from the middle of the view. */
const SHIFT = params.get('shift') === '1' ? 1.5 : 0;

export default defineSketch(({ scene, geometry, materials, quality, post }) => {
	quality.set({ fogSlices: SLICES, minRenderScale: 1, maxRenderScale: 1, governor: false });
	post.set({ toneMapping: 'none', exposure: 1 });
	scene.setBackground('#000000');
	const length = Math.hypot(0.2, -0.25, 0.9);
	scene.createDirectionalLight({
		direction: [0.2 / length, -0.25 / length, 0.9 / length],
		intensity: 0.8,
		color: '#ffffff',
		castShadows: SHADOW,
		shadow: { distance: 120, mapSize: 1024 },
	});
	scene.setFog({
		color: params.has('fog') ? '#6a7480' : '#000000',
		density: params.has('fog') ? 0.01 : 0,
		background: 0,
		volumes: ON
			? [
					{
						center: [SHIFT, 8, -40],
						size: [20, 12, 16],
						density: 0.035,
						color: params.has('tint') ? '#ff6040' : '#ffffff',
						softness: SOFTNESS,
						noise: NOISE,
						// Coarse features, so the box's 16 m depth averages the field less.
						noiseScale: 0.06,
						drift: [0.5, 0.1, 0],
					},
				]
			: [],
		volumetric: { intensity: 0.6, anisotropy: 0.6, distance: 120 },
	});
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 50,
			near: 1,
			far: 2000,
			position: [0, 8, 0],
			target: [0, 8, -40],
		}),
	);
	scene.createMesh({
		mesh: geometry.plane({ width: 160, height: 160 }),
		material: materials.standard({ color: '#8c8c8c', roughness: 1 }),
		position: [0, 0, -40],
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
	});
	if (WALL !== 'none') {
		scene.createMesh({
			mesh: geometry.box({ width: 80, height: 50, depth: 2 }),
			material: materials.unlit({ color: '#c8c8c8' }),
			position: [0, 8, WALL === 'front' ? -20 : -80],
		});
	}
	if (SHADOW) {
		scene.createMesh({
			mesh: geometry.box({ width: 10, height: 40, depth: 2 }),
			material: materials.unlit({ color: '#000000' }),
			position: [3.5, 13.5, -60],
			castShadows: true,
		});
	}
});
