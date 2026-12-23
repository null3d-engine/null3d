// High-contrast edges for the anti-aliasing tests: thin white bars at shallow angles on a black
// background, where a frame without anti-aliasing shows stair steps, and a lit box whose sunlit
// faces are far brighter than white, where the HDR path matters. The page's 'move' message moves
// the box a little, once, for the still-camera test: the scene changes for one frame. Its 'add'
// message adds a green box whose coat needs a shader build that no other object uses, so its
// pipeline builds while the view accumulates. Its 'light' message adds the scene's first point
// light, a green one beside the box, whose light clustering pass builds its compute pipelines while
// the view accumulates on WebGPU; 'back' puts the moved box back. Its 'scale' message fixes the
// render scale at the value it carries.
import { defineSketch, type Quat } from '@null3d/engine';

/** A turn of `angle` radians about the view axis. */
const turn = (angle: number): Quat => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];

export default defineSketch(({ scene, materials, geometry, page, quality }) => {
	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 0.1,
		far: 100,
		position: [0, 0, 10],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({ direction: [-0.4, -0.5, -1], intensity: 12 });

	const bar = geometry.box({ width: 6, height: 0.08, depth: 0.08 });
	const white = materials.unlit({ color: '#ffffff' });
	for (let k = 0; k < 6; k++)
		scene.createMesh({
			mesh: bar,
			material: white,
			position: [-1.4, 2.2 - k * 0.8, 0],
			rotation: turn(0.02 + k * 0.1),
		});
	const half = Math.PI / 8;
	const box = scene.createMesh({
		mesh: geometry.box({ width: 1.6, height: 1.6, depth: 1.6 }),
		material: materials.standard({ color: '#ff9a50' }),
		position: [3.6, 0, 0],
		rotation: [Math.sin(half) * 0.6, Math.sin(half) * 0.8, 0, Math.cos(half)],
	});
	page.onMessage((message, data) => {
		if (message === 'move') box.setPosition(3.6, 0.2, 0);
		if (message === 'back') box.setPosition(3.6, 0, 0);
		if (message === 'light')
			scene.createPointLight({
				position: [2.4, 0, 1.4],
				color: '#40ff40',
				intensity: 30,
				range: 6,
			});
		if (message === 'add')
			scene.createMesh({
				mesh: geometry.box({ width: 1, height: 1, depth: 1 }),
				material: materials.standard({ color: '#000000', emissive: '#40ff40', clearcoat: 1 }),
				position: [-4.2, -2.6, 0],
			});
		if (message === 'scale')
			quality.set({ minRenderScale: data as number, maxRenderScale: data as number });
	});
	return {};
});
