// A scene that shows each quality setting whose change swaps the objects' shader builds. Pebbles on
// a floor take contact shadows, a red wall bounces its light onto the floor, and a ball stands at
// the far edge of its distance band, where the levels' fade dithers it.
import { defineSketch } from '@null3d/engine';
import { followQuality } from '../lib/follow-quality';

export default defineSketch(async (context) => {
	const { scene, geometry, materials, assets } = context;
	followQuality(context, import.meta.url);
	scene.setEnvironment(await assets.builtinEnvironment('room'), { intensity: 0.15 });
	scene.setBackground('#20242c');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			position: [0.4, 1.3, 3.2],
			target: [-0.2, 0.2, 0.2],
			near: 0.1,
			far: 100,
		}),
	);
	scene.createDirectionalLight({
		direction: [0.75, -0.45, -0.5],
		intensity: 3,
		castShadows: true,
		shadow: { cascades: 2, mapSize: 512, distance: 40, contactDistance: 0.3 },
	});
	const solid = { castShadows: true, receiveShadows: true };
	const box = (color: string, [width, height, depth]: number[], position: number[]) =>
		scene.createMesh({
			mesh: geometry.box({ width, height, depth }),
			material: materials.standard({ color, roughness: 0.9 }),
			position: position as [number, number, number],
			...solid,
		});
	box('#d8d4cc', [6, 0.2, 6], [0, -0.1, 0]);
	box('#d81810', [0.2, 2, 2], [1.4, 1, 0]);
	const sphere = geometry.sphere({ radius: 1, widthSegments: 16, heightSegments: 12 });
	const stone = materials.standard({ color: '#8a8580', roughness: 0.8 });
	for (const [x, z, radius] of [
		[-0.9, 0.5, 0.07],
		[-0.6, 0.75, 0.05],
		[-0.4, 0.35, 0.09],
		[-0.2, 0.9, 0.04],
		[0.1, 0.6, 0.06],
	] as const)
		scene.createMesh({
			mesh: sphere,
			material: stone,
			position: [x, radius * 0.4, z],
			scale: [radius, radius * 0.5, radius * 1.2],
			...solid,
		});
	const ball = scene.createMesh({
		mesh: sphere,
		material: materials.standard({ color: '#3b6ea8', roughness: 0.6 }),
		position: [0.9, 0.3, -0.4],
		scale: [0.25, 0.25, 0.25],
		...solid,
	});
	ball.setDrawRange(0, 3.7);
});
