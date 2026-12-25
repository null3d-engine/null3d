// The foam round one stone over a black bed, seen from straight above. `?still` makes the water a lake
// and not a river, and `?solid=` gives the stone a share of white water, which it otherwise leaves to
// the water. `?speed=` sets the river's current, and `?opacity=` thins the foam.
import { defineSketch } from '@null3d/engine';
import { createWater, foamMap, type WaterOptions } from '@null3d/water';

const switches = new URL(import.meta.url).searchParams;
const solid = switches.get('solid');
const DEPTH = 0.6;
const bed = () => DEPTH;

const shapes: WaterOptions['shapes'] = switches.has('still')
	? {
			kind: 'lake',
			shore: [
				[-20, -20],
				[20, -20],
				[20, 20],
				[-20, 20],
			],
			depth: DEPTH,
			bed,
		}
	: {
			kind: 'river',
			middle: [
				[-20, 0],
				[0, 0],
				[20, 0],
			],
			halfWidth: 12,
			depth: DEPTH,
			speed: Number(switches.get('speed') ?? 0.8),
			bed,
		};

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground('#000000');
	scene.createHemisphereLight({ skyColor: '#ffffff', groundColor: '#808080', intensity: 1.6 });
	const camera = scene.createPerspectiveCamera({
		fov: 45,
		near: 0.05,
		far: 100,
		position: [1, 4, 0.001],
		target: [1, 0, 0],
	});
	scene.setActiveCamera(camera);
	scene.createMesh({
		mesh: geometry.box({ width: 60, height: 0.2, depth: 60 }),
		material: materials.unlit({ color: '#000000' }),
		position: [0, -0.7, 0],
	});
	const stone = { x: 0, z: 0, r: 0.4 };
	scene.createMesh({
		mesh: geometry.sphere({ radius: stone.r }),
		material: materials.unlit({ color: '#000000' }),
	});
	const water = createWater(ctx, {
		shapes,
		camera,
		ripple: 0,
		waveAmplitude: 0,
		foamOpacity: Number(switches.get('opacity') ?? 1),
		foam: foamMap(ctx, [solid === null ? stone : { ...stone, solid: Number(solid) }], {
			origin: [-4, -2],
			size: [8, 4],
			width: 512,
			height: 256,
			reach: 0.5,
			trail: 2,
		}),
	});
	return { onUpdate: () => water.update() };
});
