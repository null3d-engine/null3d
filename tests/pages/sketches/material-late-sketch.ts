// A box whose material the sketch replaces in every frame's late update, after the frame applied
// its changes: the box gets a new red material, its old one is destroyed, and a green material
// that the box never gets is made. The frame still draws the box with the old place, so the green
// material must not take that place before the frame ends.
import { defineSketch, type Material } from '@null3d/engine';

export default defineSketch(({ scene, materials, geometry }) => {
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 60, position: [0, 0, 2], target: [0, 0, 0] }),
	);
	let current: Material = materials.unlit({ color: '#ff0000' });
	const box = scene.createMesh({
		mesh: geometry.box({ width: 4, height: 4, depth: 1 }),
		material: current,
	});
	let spare: Material | undefined;
	return {
		onLateUpdate() {
			const fresh = materials.unlit({ color: '#ff0000' });
			box.setMaterial(fresh);
			current.destroy();
			const next = materials.unlit({ color: '#00ff00' });
			spare?.destroy();
			spare = next;
			current = fresh;
		},
	};
});
