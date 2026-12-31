// An open white floor under a sun, which bounces no light onto itself, so the screen-space bounce
// light shows nowhere. The message 'wall' stands a red wall on the floor, whose light the floor
// takes, and 'off' turns the bounce light off. The sketch answers each once its frame has it.
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, materials, geometry, page, quality }) => {
	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		near: 0.1,
		far: 60,
		position: [0, 3, 6],
		target: [0, 0.5, 0],
	});
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({ direction: [0, -1, -1], color: '#ffffff', intensity: 3 });
	const floor = geometry.box({ width: 40, height: 0.2, depth: 40 });
	const white = materials.standard({ color: '#ffffff', roughness: 1 });
	scene.createMesh({ mesh: floor, material: white, position: [0, -0.1, 0] });
	const wall = geometry.box({ width: 4, height: 2.5, depth: 0.2 });
	const red = materials.standard({ color: '#ff1010', roughness: 1 });
	page.onMessage((name) => {
		if (name === 'wall') scene.createMesh({ mesh: wall, material: red, position: [0, 1.25, -1] });
		if (name === 'off') quality.set({ bounceRays: 0 });
		if (typeof name === 'string') page.post(name, true);
	});
	return {};
});
