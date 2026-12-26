// A round rock that stands out of calm water, in front of a bed whose green rises evenly with the
// distance. The water bends the view of that bed. It is a river that runs toward the camera.
// `?water=ocean` makes it the open sea, and `?water=lake` a lake whose shape describes the bed.
// `?rock=off` leaves the rock out. `?straight` takes a board and three ropes instead, all white, and
// `?flat` a camera without perspective. `?pale` draws a black rock over an even and pale bed, in water that
// takes most of the bed's light.
import { defineSketch } from '@null3d/engine';
import { createOcean, createWater } from '@null3d/water';

const params = new URL(import.meta.url).searchParams;
const kind = params.get('water');
const lake = kind === 'lake';
const pale = params.has('pale');
/** The bed's depth, and the near and the far end of its ramp of green, in meters. */
const BED = 1.5;
const [NEAR, FAR] = [-2, -6];

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground('#000000');
	const view = { near: 0.1, far: 200, position: [0, 4, 9], target: [0, 0, -1] } as const;
	const camera = params.has('flat')
		? scene.createOrthographicCamera({ ...view, height: 7 })
		: scene.createPerspectiveCamera({ ...view, fov: 40 });
	scene.setActiveCamera(camera);
	const [positions, colors, indices]: number[][] = [[], [], []];
	for (const [k, [z, green]] of [
		[20, 0],
		[NEAR, 0],
		[FAR, 1],
		[-40, 1],
	].entries() as Iterable<[number, [number, number]]>) {
		positions?.push(-30, -BED, z, 30, -BED, z);
		colors?.push(0, green, 0, 1, 0, green, 0, 1);
		if (k > 0) indices?.push(2 * k - 2, 2 * k - 1, 2 * k, 2 * k - 1, 2 * k + 1, 2 * k);
	}
	scene.createMesh({
		mesh: geometry.fromArrays({
			positions: positions as number[],
			normals: [0, 1, 2, 3, 4, 5, 6, 7].flatMap(() => [0, 1, 0]),
			colors: colors as number[],
			indices: indices as number[],
		}),
		material: materials.unlit(pale ? { color: '#ffffff' } : { vertexColors: true }),
	});
	if (params.has('straight'))
		for (const [width, height, depth, y, z, turn] of [
			[6, 0.1, 0.5, 0.3, 1, 0],
			[9, 0.03, 0.03, 0.12, 2.5, 0.1],
			[9, 0.06, 0.06, 0.12, -1, 0.1],
			[9, 0.12, 0.12, 0.12, -3, 0.1],
		] as const)
			scene.createMesh({
				mesh: geometry.box({ width, height, depth }),
				material: materials.unlit({ color: '#ffffff' }),
				position: [0, y, z],
				rotation: [0, Math.sin(turn / 2), 0, Math.cos(turn / 2)],
			});
	else if (params.get('rock') !== 'off')
		scene.createMesh({
			mesh: geometry.sphere({ radius: 1, widthSegments: 64, heightSegments: 32 }),
			material: materials.unlit({ color: pale ? '#000000' : '#ff0000' }),
			position: [0, 0, 1],
			scale: [1.6, 0.6, 0.8],
		});
	const clear = {
		attenuationColor: pale ? '#909090' : '#ffffff',
		attenuationDistance: pale ? 1 : Number.POSITIVE_INFINITY,
	} as const;
	const water =
		kind === 'ocean'
			? createOcean(ctx, {
					camera,
					bands: [
						{ tile: 200, height: 0.0005, wind: 3, direction: 0, seed: 1 },
						{ tile: 24, height: 0.0005, wind: 3, direction: 0, seed: 2 },
					],
					material: clear,
				})
			: createWater(ctx, {
					camera,
					shapes: lake
						? {
								kind: 'lake',
								shore: [
									[-20, -20],
									[20, -20],
									[20, 20],
									[-20, 20],
								],
								depth: BED,
								shoreWidth: 0.5,
								bed: () => BED,
							}
						: {
								kind: 'river',
								middle: [
									[0, -30],
									[0, 20],
								],
								halfWidth: 20,
								depth: BED,
								speed: 0.5,
							},
					bed: lake ? 'shape' : 'scene',
					foamOpacity: 0,
					ripple: 0,
					waveAmplitude: 0,
					material: clear,
				});
	return {
		onUpdate() {
			water.update();
		},
	};
});
