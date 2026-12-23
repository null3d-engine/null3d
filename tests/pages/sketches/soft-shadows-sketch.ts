// Shadows whose edges soften with the distance to the caster: a sun with an angular size, over a
// floor. A row of tall posts throws long shadows across the camera's view, whose edges start sharp
// at each post's foot and widen toward its top. Slabs hang at rising heights, so each one's shadow
// has a wider edge than the last's. A roof of leaves hangs over the middle distance, and boxes
// stand on the floor, where their shadows must meet their feet. ?angle= sets the sun's angular size
// in radians, ?samples= the samples of each edge, ?cascades= the cascade count and ?distance= the
// shadow distance. ?bias= and ?normalBias= set the light's biases. ?hero gives one box a shadow tile
// of its own. ?view=far looks from further away, so the same shadows lie in coarser cascades. ?move=
// shifts the camera to the side by that many meters, and ?sway= shifts the leaves. ?preset leaves
// the quality settings to the preset.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const number = (name: string, fallback: number): number => {
	const value = Number(params.get(name) ?? fallback);
	if (!Number.isFinite(value)) throw new Error(`?${name}= must be a number`);
	return value;
};
const FAR = params.get('view') === 'far';
const MOVE = number('move', 0);
const SWAY = number('sway', 0);

export default defineSketch(({ scene, materials, geometry, quality }) => {
	if (!params.has('preset'))
		quality.set({
			shadowFilter: 3,
			farCascadeInterval: 1,
			softShadowSamples: number('samples', 24) as 0 | 16 | 24 | 32,
		});
	scene.setBackground('#9fb4c8');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 45,
			near: 0.1,
			far: 200,
			position: FAR ? [MOVE - 8, 14, 34] : [MOVE, 3.2, 11],
			target: FAR ? [MOVE, 0, -2] : [MOVE, 0.4, 0],
		}),
	);
	const both = { castShadows: true, receiveShadows: true };
	const grey = materials.standard({ color: '#b9b4aa', roughness: 0.9 });
	const red = materials.standard({ color: '#c8503c', roughness: 0.7 });
	const green = materials.standard({ color: '#4d8a3c', roughness: 0.8 });
	const box = scene.createMesh({
		mesh: geometry.box({ width: 0.9, height: 0.9, depth: 0.9 }),
		material: red,
		position: [2.6, 0.45, 4],
		rotation: [0, 0.38, 0, 0.92],
		...both,
	});
	scene.createDirectionalLight({
		direction: [-0.62, -0.62, -0.42],
		intensity: 3.2,
		castShadows: !params.has('noshadow'),
		shadow: {
			contactDistance: number('contact', 0),
			cascades: number('cascades', 3),
			mapSize: 2048,
			distance: number('distance', 60),
			angularSize: number('angle', 0.06),
			bias: number('bias', 0.01),
			normalBias: number('normalBias', 0.02),
			hero: params.has('hero') ? box : null,
		},
	});
	scene.createAmbientLight({ color: '#b8cce6', intensity: 0.7 });
	scene.createMesh({
		mesh: geometry.box({ width: 160, height: 0.2, depth: 160 }),
		material: grey,
		position: [0, -0.1, 0],
		receiveShadows: true,
	});
	const post = geometry.box({ width: 0.25, height: 7, depth: 0.25 });
	for (let k = 0; k < 4; k++)
		scene.createMesh({ mesh: post, material: grey, position: [7 - k * 3, 3.5, 1.6], ...both });
	const slab = geometry.box({ width: 1.4, height: 0.08, depth: 1.4 });
	for (let k = 0; k < 5; k++) {
		const height = 0.3 + k * k * 0.55;
		scene.createMesh({
			mesh: slab,
			material: red,
			position: [-4 + k * 1.9 + height, height, 5.4 + height * 0.677],
			...both,
		});
	}
	const leaf = geometry.box({ width: 0.26, height: 0.02, depth: 0.18 });
	for (let k = 0; k < 700; k++) {
		const turn = k * 2.399963;
		const out = Math.sqrt((k + 0.5) / 700) * 4;
		const tilt = Math.sin(k * 12.9898) * 0.5;
		scene.createMesh({
			mesh: leaf,
			material: green,
			position: [
				4 + Math.cos(turn) * out + SWAY,
				6 + Math.sin(k * 78.233) * 0.8,
				-4 + Math.sin(turn) * out,
			],
			rotation: [tilt, Math.sin(turn / 2), 0, Math.cos(turn / 2)],
			...both,
		});
	}
});
