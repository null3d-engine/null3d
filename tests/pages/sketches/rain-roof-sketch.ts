// Rain over a yard with a low roof on posts and a high walkway, in hold mode. Both roofs reach from
// the wall to the camera, so no streak shows under them, and the rain between and above them still
// falls. `roofs=off` lets the rain through.
import { defineSketch } from '@null3d/engine';
import { createRain, type Roof } from '../../../examples/addons/weather/index';
import { applySketchSwitches } from '../lib/sketch-switches';

const ROOFS: readonly Roof[] = [
	{ x: -3, z: 0, width: 5, depth: 30, top: 4.6 },
	{ x: 4, z: 0, width: 3, depth: 30, top: 6.2 },
];
const DRY = new URL(import.meta.url).searchParams.get('roofs') !== 'off';

export default defineSketch((ctx) => {
	const { scene, materials, geometry, quality } = ctx;
	applySketchSwitches(import.meta.url, quality);
	scene.setBackground('#1a2230');
	const camera = scene.createPerspectiveCamera({
		fov: 42,
		position: [0, 2.4, 15],
		target: [0, 3.2, 0],
	});
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({ direction: [0.4, -1, -0.5], color: '#9fb4d8', intensity: 5 });
	scene.createAmbientLight({ color: '#8a9ab6', intensity: 2.5 });
	const stone = materials.standard({ color: '#4a4e57', roughness: 0.9 });
	const box = geometry.box();
	const add = (position: [number, number, number], scale: [number, number, number]) =>
		scene.createMesh({ mesh: box, material: stone, position, scale });
	add([0, -0.1, 0], [40, 0.2, 40]);
	add([0, 5, -4], [40, 12, 0.2]);
	for (const roof of ROOFS) add([roof.x, roof.top - 0.1, roof.z], [roof.width, 0.2, roof.depth]);
	for (const side of [-1, 1]) add([-3 + side * 2.4, 2.2, 0], [0.12, 4.4, 0.12]);
	const rain = createRain(ctx, {
		streaks: 9000,
		reach: 13,
		color: [0.9, 1.1, 1.4],
		...(DRY && { roofs: ROOFS }),
	});
	rain.follow(camera);
	return {};
});
