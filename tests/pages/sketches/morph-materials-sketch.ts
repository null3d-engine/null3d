// One morphing square for each of 18 materials, in front of a wall that takes their shadows. Each
// square rests low in its cell, and its one morph target lifts it. A material whose builds do not
// morph draws its square low, and a material with no build for a morphed mesh draws none. A cut-out
// square has a hole in its left half. The sun shines past the squares to the right, so each shadow
// lies beside its square and must morph and keep the hole too. The spec knows the cells by the
// order here. ?bare leaves the wall out.
import { defineSketch, type StandardOptions } from '@null3d/engine';

const [COLUMNS, SIDE, LIFT] = [6, 0.36, 0.9];

export default defineSketch(({ scene, geometry, materials, textures, post }) => {
	post.set({ outline: { color: '#00ff00', width: 3 } });
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createOrthographicCamera({ height: 6, near: 1, far: 20, position: [0, 0, 8] }),
	);
	scene.createAmbientLight({ intensity: 0.6 });
	scene.createDirectionalLight({
		direction: [0.4, 0, -0.6],
		intensity: 2,
		castShadows: true,
		shadow: { distance: 20, cascades: 1, mapSize: 2048 },
	});
	if (!new URL(import.meta.url).searchParams.has('bare'))
		scene.createMesh({
			mesh: geometry.box({ width: 6, height: 6, depth: 0.1 }),
			material: materials.standard({ color: '#b0b0b0', roughness: 1 }),
			position: [0, 0, -0.65],
			receiveShadows: true,
		});
	const texture = (texel: (k: number) => number, colorSpace: 'srgb' | 'linear') => {
		const data = new Uint8Array(16 * 16 * 4).map((_, k) => texel(k));
		return textures.fromData({ width: 16, height: 16, data, colorSpace });
	};
	// The left half of the texture is clear.
	const cut = texture((k) => (k % 4 === 3 && k % 64 < 32 ? 0 : 255), 'srgb');
	const flat = texture((k) => [128, 128, 255, 255][k % 4] as number, 'linear');
	const level = texture(() => 128, 'linear');
	const mask = { map: cut, alphaMode: 'mask' } as const;
	const thin = { diffuseTransmission: 0.9 };
	const glass = { transmission: 0.8, roughness: 0.2 };
	const skin = { subsurfaceRadius: 0.01 };
	const cases: StandardOptions[] = [
		{},
		mask,
		{ ...mask, alphaMode: 'hash' },
		{ alphaMode: 'blend', opacity: 0.9 },
		{ clearcoat: 1 },
		// Its red comes from the target's colors alone.
		{ color: '#ffffff', vertexColors: true, ...thin },
		thin,
		{ ...mask, ...thin },
		glass,
		{ ...mask, ...glass },
		skin,
		{ ...mask, ...skin },
		{ sheenColor: '#402010' },
		{ normalMap: flat },
		{ bumpMap: level, anisotropy: 0.5 },
		{ displacementMap: level, displacementScale: 0.02 },
	];

	const [a, b] = [SIDE / 2, -SIDE / 2];
	const corners = (each: readonly number[]) => [0, 1, 2, 3].flatMap(() => each);
	const square = geometry.fromArrays({
		positions: [b, b, 0, a, b, 0, a, a, 0, b, a, 0],
		normals: corners([0, 0, 1]),
		uvs: [0, 1, 1, 1, 1, 0, 0, 0],
		computeTangents: true,
		colors: corners([1, 1, 1]),
		indices: [0, 1, 2, 0, 2, 3],
		morphTargets: {
			positions: [corners([0, LIFT, 0])],
			colors: [corners([0, -0.9, -0.9])],
		},
	});
	const made = [
		...cases.map((options) =>
			materials.standard({ color: '#ff3020', roughness: 1, doubleSided: true, ...options }),
		),
		materials.unlit({ color: '#ff3020', doubleSided: true, toneMapped: false }),
		materials.standard({ color: '#ff3020', roughness: 1, doubleSided: true }),
	];
	made.forEach((material, k) => {
		const [column, row] = [k % COLUMNS, Math.floor(k / COLUMNS)];
		const mesh = scene.createMesh({
			mesh: square,
			material,
			position: [column - 2.75, 1.5 - row * 2, 0],
			castShadows: true,
			receiveShadows: true,
		});
		mesh.setMorphWeight(0, 1);
		// The last square alone wears an outline.
		if (k === made.length - 1) mesh.setOutlined(true);
	});
});
