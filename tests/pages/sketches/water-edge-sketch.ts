// A wide lake drawn by @null3d/water among dark hills under a bright sky, seen from just above the
// water. At so low an angle the far water covers a few rows of the screen, and the waves bend its
// mirror by many more. The hills rise from the shore all around, so the far water mirrors hill alone,
// and a pale band along the shore is a lookup that left the mirrored hills. The `sea` switch draws the
// open sea in the lake's place.
import { defineSketch } from '@null3d/engine';
import { createOcean, createWater } from '@null3d/water';

/** True when the page asks for the open sea. */
const SEA = new URL(import.meta.url).searchParams.has('sea');

/** The lake's radius, and the hills' outer radius and height, in meters. */
const LAKE = 200;
const HILLS = 420;
const HEIGHT = 120;
const SIDES = 96;

const around = (index: number, radius: number): [number, number] => {
	const angle = (index / SIDES) * Math.PI * 2;
	return [Math.cos(angle) * radius, Math.sin(angle) * radius];
};

export default defineSketch(async (ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground({ sky: { sunPosition: [-0.3, 0.35, -0.9], cloudCoverage: 0 } });
	scene.createDirectionalLight({ direction: [0.3, -0.5, 0.8], intensity: 3 });
	scene.createAmbientLight({ intensity: 0.5 });
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		near: 0.1,
		far: 1000,
		position: [0, 2.4, LAKE - 8],
		target: [0, 1, 0],
	});
	scene.setActiveCamera(camera);
	// One slope from under the water up to the ridge, all around the lake.
	const positions: number[] = [];
	const indices: number[] = [];
	for (let k = 0; k <= SIDES; k++) {
		const [ax, az] = around(k, LAKE - 12);
		const [bx, bz] = around(k, HILLS);
		positions.push(ax, -6, az, bx, HEIGHT, bz);
		if (k < SIDES) indices.push(k * 2, k * 2 + 1, k * 2 + 2, k * 2 + 2, k * 2 + 1, k * 2 + 3);
	}
	scene.createMesh({
		mesh: geometry.fromArrays({
			positions: new Float32Array(positions),
			indices: new Uint32Array(indices),
			computeNormals: true,
		}),
		material: materials.standard({ color: '#1f3a1c', roughness: 1, doubleSided: true }),
	});
	const water = SEA
		? createOcean(ctx, { camera })
		: createWater(ctx, {
				shapes: {
					kind: 'lake',
					shore: Array.from({ length: SIDES }, (_, k) => around(k, LAKE)),
					depth: 9,
					shoreWidth: 20,
				},
				waveAmplitude: 0.4,
			});
	return {
		onUpdate() {
			water.update();
		},
	};
});
