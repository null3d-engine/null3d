// The second scene of the swap test: a large unlit box that covers the middle of the view, a
// different mesh and material from the first scene's, and a texture of its own. Its shape and
// color make the first frame of a swap easy to tell apart from the scene before it.
import { defineSketch } from '@null3d/engine';

interface Data {
	color?: string;
}

export default defineSketch<Data>(
	async ({ scene, geometry, materials, textures, assets, post, data, page }) => {
		const color = data?.color ?? '#00ff00';
		scene.setBackground('#000000');
		post.set({ toneMapping: 'none' });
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
			material: materials.unlit({ color }),
			name: 'b-marker',
		});
		textures.fromData({
			width: 4,
			height: 4,
			data: new Uint8Array(64).fill(128),
		});
		const loaded = await Promise.all(
			Array.from({ length: 5 }, () => assets.loadTexture('./assets/textures/quadrants.png')),
		);
		page.post('scene', {
			name: 'b',
			color,
			textureBytes: textures.decodedBytes,
			geometryBytes: geometry.memoryBytes,
			loaded: loaded.length,
		});
		return {
			onDestroy() {
				page.post('destroyed', { name: 'b' });
			},
		};
	},
);
