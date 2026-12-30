// A long wall that passes close beside a spot light, with the ground behind it in its shadow. The
// wall reaches past the light on both sides, so its large triangles cross the plane where the
// light's view begins. ?cut= cuts the wall into that many cells on each side: 1 for two triangles,
// or many small ones, of which only a few cross the plane. Both walls have one shape, so both must
// cast one shadow.
import { defineSketch } from '@null3d/engine';

const cut = Number(new URL(import.meta.url).searchParams.get('cut') ?? 1);

/** The wall's length and height, and how far it stands beside the light, in metres. */
const LONG = 12;
const TALL = 3;
const BESIDE = 0.8;

export default defineSketch(({ scene, materials, geometry }) => {
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 50, position: [0, 14, 0.01], target: [0, 0, 0] }),
	);
	scene.createSpotLight({
		position: [0, 1.5, 0],
		direction: [1, -0.2, 0.25],
		angle: 0.9,
		intensity: 300,
		range: 20,
		castShadows: true,
	});
	scene.createMesh({
		mesh: geometry.plane({ width: 30, height: 30 }),
		material: materials.standard({ color: '#c0c0c0', roughness: 0.9 }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});

	const across = Array.from({ length: cut + 1 }, (_, k) => k / cut);
	const corners = across.flatMap((v) => across.map((u) => [u, v] as const));
	const cells = across.slice(1).flatMap((_, r) => across.slice(1).map((_, c) => r * (cut + 1) + c));
	scene.createMesh({
		mesh: geometry.fromArrays({
			positions: new Float32Array(
				corners.flatMap(([u, v]) => [(u - 0.5) * LONG, v * TALL, BESIDE]),
			),
			normals: new Float32Array(corners.flatMap(() => [0, 0, 1])),
			uvs: new Float32Array(corners.flat()),
			indices: new Uint32Array(
				cells.flatMap((a) => [a, a + 1, a + cut + 2, a, a + cut + 2, a + cut + 1]),
			),
			// A simpler level would draw the fine wall as the coarse one.
			levels: false,
		}),
		material: materials.standard({ color: '#884444', doubleSided: true }),
		castShadows: true,
	});
});
