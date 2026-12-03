// The city scene's maps on a wall of quads, for the texture load-frames page. The setup awaits
// every map, so the material of each quad names a texture before the engine's first frame. A map
// that is not on the GPU draws the material's magenta base colour, and one that has reached it
// draws the texture. The engine uploads the maps after the setup, in frames that draw or, with
// upload-only frames on, in frames that only upload.
import { defineSketch, type MeshArrays } from '@null3d/engine';

/** A square of side 1 that faces the camera, with the map's whole area on it. */
const QUAD: MeshArrays = {
	positions: [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0],
	normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
	uvs: [0, 0, 1, 0, 1, 1, 0, 1],
	indices: [0, 1, 2, 0, 2, 3],
};

/** The wall's columns: enough for the city's 120 maps in a shallow grid. */
const COLUMNS = 13;
/** The space between a quad's centre and the next. */
const SPACING = 1.1;

export default defineSketch<{ urls: string[] }>(
	async ({ scene, materials, geometry, assets, quality, post, data }) => {
		// A fixed render scale keeps the draw the same on every device, and a low preset keeps the
		// passes that read the frame before from holding the upload frames to draw.
		quality.set({ minRenderScale: 1, maxRenderScale: 1 });
		post.set({ toneMapping: 'none' });
		scene.setBackground('#202020');
		const camera = scene.createPerspectiveCamera({
			fov: 45,
			near: 0.1,
			far: 100,
			position: [0, 0, 26],
			target: [0, 0, 0],
		});
		scene.setActiveCamera(camera);
		const quad = geometry.fromArrays(QUAD);
		const urls = data?.urls ?? [];
		const made = await Promise.all(urls.map((url) => assets.loadTexture(url)));
		const rows = Math.ceil(made.length / COLUMNS);
		for (const [k, map] of made.entries()) {
			const column = k % COLUMNS;
			const row = Math.floor(k / COLUMNS);
			scene.createMesh({
				mesh: quad,
				material: materials.unlit({ color: '#ff00ff', map }),
				position: [(column - (COLUMNS - 1) / 2) * SPACING, ((rows - 1) / 2 - row) * SPACING, 0],
			});
		}
	},
);
