// A scene that starts with a plain background color, for the test of preloaded backgrounds. Each
// message names what the scene shows next: the analytic sky, a texture, the physical sky, or a
// decal on the ground.
import { defineSketch, timeOfDay } from '@null3d/engine';

/** Turns a plane or a decal's box to face up. */
const FACE_UP: [number, number, number, number] = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];

export default defineSketch(({ scene, geometry, materials, textures, page }) => {
	scene.setBackground('#ff0000');
	scene.createHemisphereLight({ skyColor: '#ffffff', groundColor: '#ffffff', intensity: 1 });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 50, position: [0, 3, 4], target: [0, 0.8, 0] }),
	);
	scene.createMesh({
		mesh: geometry.plane({ width: 2.5, height: 2.5 }),
		material: materials.standard({ color: '#808080', roughness: 1 }),
		rotation: FACE_UP,
	});
	const picture = textures.fromData({
		width: 1,
		height: 1,
		data: new Uint8Array([0, 255, 0, 255]),
		colorSpace: 'srgb',
	});
	// The box keeps the texture on the GPU before it becomes the background.
	scene.createMesh({
		mesh: geometry.box({ width: 0.1, height: 0.1, depth: 0.1 }),
		material: materials.unlit({ map: picture }),
		position: [1.4, 0, 0],
	});
	const { atmosphere } = timeOfDay('afternoon', { model: 'physical' });
	const shows: Record<string, () => void> = {
		sky: () => scene.setBackground({ sky: {} }),
		texture: () => scene.setBackground(picture),
		physical: () => scene.setBackground({ atmosphere }),
		decal: () =>
			scene.createMesh({
				mesh: geometry.box(),
				material: materials.decal({ color: '#0000ff', roughness: 0.7 }),
				scale: [2, 2, 1],
				rotation: FACE_UP,
			}),
	};
	page.onMessage((name) => shows[name]?.());
});
