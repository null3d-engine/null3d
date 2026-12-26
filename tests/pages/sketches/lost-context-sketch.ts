// Everything that the engine makes on the GPU for itself, in one scene: a sky with clouds, its
// environment map, a reflection probe, wind on a river, a waterfall with its spray, and a sun with
// shadows.
// After a lost context, each must be there again. `?without=water,fall` leaves parts out.
import { defineSketch } from '@null3d/engine';
import { createWater, createWaterfall } from '@null3d/water';
import { createWind } from '@null3d/wind';

const params = new URL(import.meta.url).searchParams;
const without = new Set((params.get('without') ?? '').split(','));
const has = (part: string) => !without.has(part);

/** Where the river ends at the fall, half its width, and how far the fall drops, in meters. */
const LIP = 6;
const HALF = 1.5;
const DROP = 3;

export default defineSketch(async (ctx) => {
	const { scene, assets, geometry, materials } = ctx;
	if (has('sky')) {
		scene.setBackground({
			sky: {
				sunPosition: [0.5, 0.6, 0.4],
				cloudCoverage: has('clouds') ? 0.5 : 0,
				cloudSpeed: 0,
			},
		});
		scene.setEnvironment(await assets.skyEnvironment(), { intensity: 0.6 });
	} else scene.setBackground('#8aa6c8');
	scene.createDirectionalLight({
		direction: [-0.5, -0.6, -0.4],
		intensity: 3,
		castShadows: has('shadows'),
	});
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		near: 0.1,
		far: 300,
		position: [9, 3.2, 10],
		target: [2, 0.4, 0],
	});
	scene.setActiveCamera(camera);
	const ground = materials.standard({ color: '#5d6b3a', roughness: 0.95 });
	for (const side of [-1, 1])
		scene.createMesh({
			mesh: geometry.box({ width: 18, height: 4, depth: 6 }),
			material: ground,
			position: [LIP - 9, -1.8, side * (HALF + 3)],
			receiveShadows: true,
		});
	scene.createMesh({
		mesh: geometry.box({ width: 60, height: 1, depth: 60 }),
		material: ground,
		position: [0, -DROP - 1, 0],
		receiveShadows: true,
	});
	scene.createMesh({
		mesh: geometry.box({ width: 18, height: 3, depth: 2 * HALF }),
		material: ground,
		position: [LIP - 9, -2.2, 0],
	});
	const metal = materials.standard({ color: '#dddddd', metalness: 1, roughness: 0.15 });
	for (const [x, z] of [
		[-2, 3],
		[1.5, 3.4],
		[3.5, -3.2],
	] as const)
		scene.createMesh({
			mesh: geometry.sphere({ radius: 0.9 }),
			material: metal,
			position: [x, 1.1, z],
			castShadows: true,
			receiveShadows: true,
		});
	if (has('probe'))
		scene.createReflectionProbe({ box: { min: [-6, -1, 1.5], max: [6, 5, 8] }, blend: 1 });
	const wind = has('wind') ? createWind(ctx, { camera, air: { speed: 1.5 } }) : undefined;
	const water = has('water')
		? createWater(ctx, {
				shapes: [
					{
						kind: 'river',
						middle: [
							[-12, 0],
							[LIP, 0],
						],
						halfWidth: HALF,
						current: () => [0.8, 0],
					},
				],
				waveAmplitude: 0.1,
				...(wind && { ripple: 0.4, wind: wind.field }),
			})
		: undefined;
	const fall = has('fall')
		? await createWaterfall(ctx, {
				lip: [LIP, 0],
				direction: [1, 0],
				halfWidth: HALF,
				drop: DROP,
				speed: 1,
			})
		: undefined;
	return {
		onLateUpdate() {
			wind?.update();
			water?.update();
			fall?.update();
		},
	};
});
