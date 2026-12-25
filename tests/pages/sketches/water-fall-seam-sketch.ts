// The last meters of a river before its fall, seen from straight above, over a bed of light and dark
// bars. `?without` leaves the fall out, and `?straight` gives the lip no notches.
import { defineSketch } from '@null3d/engine';
import { createWater, createWaterfall, type WaterLip } from '@null3d/water';

const switches = new URL(import.meta.url).searchParams;
const HALF = 1.6;
const LIP: WaterLip = {
	lip: [0, 0],
	direction: [1, 0],
	...(!switches.has('straight') && {
		lipForm: [
			[-1.1, 0],
			[-1, -0.16],
			[-0.7, -0.13],
			[-0.6, 0.03],
			[0.3, 0],
			[0.45, -0.18],
			[0.7, 0.02],
		],
	}),
};

export default defineSketch(async (ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground('#202428');
	scene.createHemisphereLight({ skyColor: '#ffffff', groundColor: '#808080', intensity: 1.6 });
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 0.05,
		far: 100,
		position: [-0.7, 3, 0.001],
		target: [-0.7, 0, 0],
	});
	scene.setActiveCamera(camera);
	for (let k = 0; k < 20; k++)
		scene.createMesh({
			mesh: geometry.box({ width: 0.2, height: 0.2, depth: 6 }),
			material: materials.unlit({ color: k % 2 ? '#8a7a5c' : '#2c2a26' }),
			position: [-0.13 - k * 0.2, -0.3, 0],
		});
	const water = createWater(ctx, {
		shapes: {
			kind: 'river',
			middle: [
				[-12, 0],
				[0, 0],
			],
			halfWidth: HALF,
			depth: 0.3,
			speed: 0.4,
			bed: () => 0.2,
			lips: { end: LIP },
		},
		camera,
		waveAmplitude: 0,
		ripple: 0,
	});
	const fall = switches.has('without')
		? undefined
		: await createWaterfall(ctx, { ...LIP, halfWidth: HALF, speed: 0.4, drop: 8, spray: 0 });
	return {
		onUpdate: () => water.update(),
		onLateUpdate: () => fall?.update(),
	};
});
