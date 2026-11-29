// The first scene of the swap test: a large unlit sphere of the color that the start data names,
// with a small data texture that the engine must free when another scene replaces it. The marker
// moves a little every frame, so a swap runs while its animation loop is busy.
import { defineSketch } from '@null3d/engine';

interface Data {
	color?: string;
}

export default defineSketch<Data>(
	async ({ scene, geometry, materials, textures, assets, post, time, data, page }) => {
		const color = data?.color ?? '#ff0000';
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
		const marker = scene.createMesh({
			mesh: geometry.sphere({ radius: 1 }),
			material: materials.unlit({ color }),
			name: 'a-marker',
		});
		// A texture of the scene, which its teardown must free with the objects.
		textures.fromData({
			width: 2,
			height: 2,
			data: new Uint8Array(16).fill(255),
		});
		// File textures, whose decode and upload the swap reports in its progress.
		const loaded = await Promise.all(
			Array.from({ length: 3 }, () => assets.loadTexture('./assets/textures/quadrants.png')),
		);
		page.post('scene', {
			name: 'a',
			color,
			textureBytes: textures.decodedBytes,
			geometryBytes: geometry.memoryBytes,
			loaded: loaded.length,
		});
		return {
			onUpdate() {
				marker.setPosition(Math.sin(time.now) * 0.05, 0, 0);
			},
			onDestroy() {
				page.post('destroyed', { name: 'a' });
			},
		};
	},
);
