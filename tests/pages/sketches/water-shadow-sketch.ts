// A river that runs into a lake, drawn by @null3d/water with the Creek's kind of water: opaque,
// tinted by its depth, mirroring the camera's view, foaming round a stone and moved by the wind.
// A sun casts shadows, and the scene has no environment light and no reflection probes: the scene
// of the test that the water's lit builds compile on the page's GPU when the page leaves the
// surrounding light out of its shaders. The stone stands in the river so the sun's shadow falls on
// the water.
import { defineSketch } from '@null3d/engine';
import { createWater, foamMap } from '@null3d/water';
import { createWind } from '@null3d/wind';

/** The stone in the river: its middle and its radius at the surface, in meters. */
const STONE = { x: 2, z: 0.5, r: 0.6 } as const;

/** The lake's middle and its two radii, in meters. */
const LAKE = { x: 18, z: 0, rx: 16, rz: 12 } as const;

/** The river's shape and the lake's, which meet at the river's mouth. */
function shapes() {
	const middle: [number, number][] = [];
	for (let x = -60; x <= 6; x += 2) middle.push([x, 1.4 * Math.sin(x * 0.12 + 0.3)]);
	const shore = Array.from({ length: 48 }, (_, i) => {
		const angle = (i / 48) * Math.PI * 2;
		return [LAKE.x + Math.cos(angle) * LAKE.rx, Math.sin(angle) * LAKE.rz] as [number, number];
	});
	return [
		{
			kind: 'river' as const,
			middle,
			halfWidth: middle.map(([x]) => 2.6 + 0.4 * Math.sin(x * 0.2)),
			depth: 1.3,
			speed: 0.5,
		},
		{ kind: 'lake' as const, shore, depth: 1.3, shoreWidth: 3 },
	];
}

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground('#0b0e14');
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], intensity: 3, castShadows: true });
	scene.createMesh({
		mesh: geometry.box({ width: 90, height: 0.2, depth: 90 }),
		material: materials.standard({ color: '#556b3f', roughness: 1 }),
		position: [0, -1.3, 0],
	});
	scene.createMesh({
		mesh: geometry.box({ width: 1, height: 3, depth: 1 }),
		material: materials.standard({ color: '#8a8070', roughness: 0.8 }),
		position: [STONE.x, 0.5, STONE.z],
	});
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		near: 0.05,
		far: 300,
		position: [-2, 3, 8],
		target: [4, 0, 0],
	});
	scene.setActiveCamera(camera);
	const wind = createWind(ctx, { camera, box: 128 });
	const water = createWater(ctx, {
		shapes: shapes(),
		camera,
		layers: 1,
		wind: wind.field,
		bed: 'shape',
		material: { alphaMode: 'opaque', attenuationColor: '#5b97a2', attenuationDistance: 4 },
		foam: foamMap(ctx, [STONE], { origin: [-20, -10], size: [40, 20], width: 256, height: 128 }),
	});
	return {
		onUpdate() {
			wind.update();
			water.update();
		},
	};
});
