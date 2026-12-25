// A boat's hull on a calm, clear sea, over a sand bed with rocks and pebbles several meters down.
// `?hull=off` leaves the hull out, so a test can tell what the hull does to the water around it, and
// `?hull=round` draws a round hull, turned so that its waterline runs askew over the picture's rows.
// `?hull=off&thin=on` lays a white rope and a narrow sand bar a little under the water.
// `?soft=` gives the gap to the ground over which the sea fades out, in meters.
// `?view=beach` looks at a pebble beach that falls from the shore to three meters instead, and
// `?view=deep` at the bed under eight meters of water. `?dx=` moves the camera to the side, and `?low`
// takes it down to a swimmer's height over the sea.
import { defineSketch } from '@null3d/engine';
import { createOcean } from '@null3d/water';

const params = new URL(import.meta.url).searchParams;
const view = params.get('view') ?? 'hull';
const side = Number(params.get('dx') ?? 0);
/** The bed's depth at the near and the far edge of the scene, in meters. */
const [NEAR, FAR] = view === 'beach' ? [3.5, -0.5] : view === 'deep' ? [8, 8] : [4, 4];
/** Half the length of the bed, along the view and across it, in meters. */
const HALF = 14;

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground('#9db8cc');
	scene.createHemisphereLight({ skyColor: '#dfe9f2', groundColor: '#8a7f6a', intensity: 1.6 });
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], intensity: 2 });
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 0.1,
		far: 400,
		position: [side, params.has('low') ? 1.5 : 7, 13],
		target: [side, 0, -1],
	});
	scene.setActiveCamera(camera);
	const bedAt = (z: number) => -(FAR + ((z + HALF) / (2 * HALF)) * (NEAR - FAR));
	scene.createMesh({
		mesh: geometry.fromArrays({
			positions: [
				...[-3 * HALF, -FAR, -HALF, -3 * HALF, -NEAR, HALF],
				...[3 * HALF, -NEAR, HALF, 3 * HALF, -FAR, -HALF],
			],
			normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
			indices: [0, 1, 2, 0, 2, 3],
		}),
		material: materials.standard({ color: '#cdb78c', roughness: 1 }),
	});
	// The stones lie at places that a fixed run of numbers gives, so every picture holds the same.
	let seed = 11;
	const next = () => {
		seed = (seed * 16807) % 2147483647;
		return seed / 2147483647;
	};
	const stone = geometry.sphere({ radius: 1, widthSegments: 12, heightSegments: 8 });
	const paints = ['#4d4a45', '#7d7464', '#5f6a63'].map((color) =>
		materials.standard({ color, roughness: 1 }),
	);
	for (let k = 0; k < 220; k++) {
		const z = (next() * 2 - 1) * HALF;
		const size = k < 12 ? 0.5 + next() * 0.7 : 0.08 + next() * 0.16;
		scene.createMesh({
			mesh: stone,
			material: paints[k % paints.length] as (typeof paints)[number],
			position: [(next() * 2 - 1) * HALF, bedAt(z), z],
			scale: [size, size * 0.6, size],
		});
	}
	const hull = params.get('hull') ?? 'box';
	const round = hull === 'round';
	if (view === 'hull' && hull !== 'off')
		scene.createMesh({
			mesh: round
				? geometry.sphere({ radius: 1, widthSegments: 48, heightSegments: 24 })
				: geometry.box({ width: 4, height: 0.9, depth: 1.5 }),
			material: materials.standard({ color: '#3f8f72', roughness: 0.8 }),
			position: [0, 0.2, 1],
			...(round && { rotation: [0, -0.174, 0, 0.985], scale: [2.2, 0.7, 0.8] }),
			castShadows: false,
		});
	// Each is about two pixels wide in the picture, and runs askew over its rows.
	if (params.get('thin') === 'on')
		for (const [z, under, color] of [
			[1, 0.3, '#ffffff'],
			[4, 0.06, '#cdb78c'],
		] as const)
			scene.createMesh({
				mesh: geometry.box({ width: 7, height: 0.03, depth: 0.05 }),
				material: materials.standard({ color, roughness: 1 }),
				position: [0, -under, z],
				rotation: [0, 0.07, 0, 0.9975],
				castShadows: false,
			});
	const ocean = createOcean(ctx, {
		camera,
		bands: [
			{ tile: 200, height: 0.02, wind: 5, direction: 0, seed: 1 },
			{ tile: 40, height: 0.01, wind: 4, direction: 0.4, seed: 2 },
		],
		...(params.has('soft') && { softness: Number(params.get('soft')) }),
		material: { color: '#ffffff', attenuationColor: '#38b9e4', attenuationDistance: 12 },
	});
	return {
		onUpdate() {
			ocean.update();
		},
	};
});
