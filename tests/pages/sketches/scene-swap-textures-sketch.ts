// A scene whose textures take several frames to upload: eight white boxes, each with a plain
// colored texture as large as one frame's upload budget. The setup ends only when every texture
// has reached the GPU, or after a time limit, so its last message tells whether the textures went
// up during the setup. A box whose texture is missing draws white.
import { defineSketch } from '@null3d/engine';

interface Data {
	/** The texture of each box, as red, green and blue from 0 to 255. */
	colors: [number, number, number][];
	/** The boxes in each row. */
	columns: number;
}

/** The width and height of each texture, in texels. */
const SIDE = 512;
/** The longest wait for the uploads, in milliseconds. */
const LIMIT_MS = 20_000;

export default defineSketch<Data>(
	async ({ scene, geometry, materials, textures, post, data, page }) => {
		const { colors = [], columns = 1 } = data ?? {};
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
		textures.setUploadBudget(SIDE * SIDE * 4);
		const box = geometry.box({ width: 1.6, height: 1.6, depth: 0.2 });
		const rows = Math.ceil(colors.length / columns);
		colors.forEach((color, k) => {
			const texels = new Uint8Array(SIDE * SIDE * 4);
			for (let at = 0; at < texels.length; at += 4) texels.set([...color, 255], at);
			const map = textures.fromData({
				width: SIDE,
				height: SIDE,
				colorSpace: 'srgb',
				data: texels,
			});
			scene.createMesh({
				mesh: box,
				material: materials.unlit({ color: '#ffffff', map }),
				position: [
					2 * ((k % columns) - (columns - 1) / 2),
					2 * ((rows - 1) / 2 - Math.floor(k / columns)),
					0,
				],
			});
		});
		const waitingAtFirst = textures.pendingUploads;
		const until = performance.now() + LIMIT_MS;
		while (textures.pendingUploads > 0 && performance.now() < until)
			await new Promise((resolve) => setTimeout(resolve, 20));
		page.post('uploads', { waitingAtFirst, waitingAtEnd: textures.pendingUploads });
	},
);
