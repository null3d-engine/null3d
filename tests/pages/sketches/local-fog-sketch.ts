// A dark scene through the volumetric fog, with a box of local mist in the middle of the view.
// ?volumes=off draws the same scene without the volume (the way before local volumes), ?wall=front
// puts an opaque wall in front of the volume and ?wall=behind one behind it, ?shadow=1 adds a
// caster that shades the right half of the volume, ?light=off turns the sun light off, ?noise=,
// ?noiseScale=, ?softness=, ?slices=, ?density= and ?color= change the volume's look. ?shift=1
// moves the box by one world offset while the camera stays; ?volumetric=off turns the volumetric
// fog off while the volume is still asked for. Base fog density is 0, so the only light in the
// volume is its own.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const ON = params.get('volumes') !== 'off';
const WALL = params.get('wall') ?? 'none';
const SHADOW = params.get('shadow') === '1';
const LIGHTED = params.get('light') !== 'off';
const NOISE = Number(params.get('noise') ?? 0);
const NOISE_SCALE = Number(params.get('noiseScale') ?? 0.2);
const SOFTNESS = params.get('softness') === null ? 4 : Number(params.get('softness'));
const SLICES = params.get('slices');
const SLICE_COUNT = SLICES === '0' ? 0 : SLICES === '32' ? 32 : SLICES === '96' ? 96 : 64;
const DENSITY = Number(params.get('density') ?? 0.035);
const COLOR = params.get('color') ?? '#ffffff';
const VOLUMETRIC = params.get('volumetric') !== 'off';
const SHIFT: readonly [number, number, number] =
	params.get('shift') === '1' ? [1.5, 0, 0] : [0, 0, 0];

export default defineSketch(({ scene, geometry, materials, quality, post }) => {
	quality.set({ fogSlices: SLICE_COUNT, minRenderScale: 1, maxRenderScale: 1, governor: false });
	post.set({ toneMapping: 'none', exposure: 1 });
	scene.setBackground('#000000');
	const length = Math.hypot(0.2, -0.25, 0.9);
	scene.createDirectionalLight({
		direction: [0.2 / length, -0.25 / length, 0.9 / length],
		intensity: LIGHTED ? 0.8 : 0,
		color: '#ffffff',
		castShadows: SHADOW,
		shadow: { distance: 120, mapSize: 1024 },
	});
	scene.setFog({
		color: '#000000',
		density: 0,
		background: 0,
		volumes: ON
			? [
					{
						center: [SHIFT[0], 8 + SHIFT[1], -40 + SHIFT[2]],
						size: [20, 12, 16],
						density: DENSITY,
						color: COLOR,
						softness: SOFTNESS,
						noise: NOISE,
						noiseScale: NOISE_SCALE,
						drift: [0.5, 0.1, 0],
					},
				]
			: [],
		volumetric: VOLUMETRIC ? { intensity: 0.6, anisotropy: 0.6, distance: 120 } : false,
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
	if (WALL !== 'none') {
		scene.createMesh({
			mesh: geometry.box({ width: 80, height: 50, depth: 2 }),
			material: materials.unlit({ color: '#000000' }),
			position: [0, 8, WALL === 'front' ? -20 : -80],
		});
	}
	if (SHADOW) {
		scene.createMesh({
			mesh: geometry.box({ width: 10, height: 40, depth: 2 }),
			material: materials.unlit({ color: '#000000' }),
			position: [3.5, 13.5, -60],
		});
	}
});
