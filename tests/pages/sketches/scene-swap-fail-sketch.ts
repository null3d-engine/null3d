// A scene whose setup fails after it has made objects and a texture, so a swap must free the
// half-built scene rather than leave it to draw.
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, textures }) => {
	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({
		fov: 60,
		near: 0.1,
		far: 20,
		position: [0, 0, 4],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	scene.createMesh({
		mesh: geometry.box({ width: 1.6, height: 1.6, depth: 0.2 }),
		material: materials.unlit({ color: '#0000ff' }),
		name: 'fail-marker',
	});
	textures.fromData({ width: 2, height: 2, data: new Uint8Array(16).fill(255) });
	throw new Error('the swap test scene fails on purpose');
});
