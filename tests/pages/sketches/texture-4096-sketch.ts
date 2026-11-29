// A 4096 x 4096 KTX2 checkerboard on a plane that fills the view, for the 4096 texture test. The
// checker's cells are 2 texels wide, so the plane shows a fraction of the texture at high
// magnification. The sketch waits until every texel is on the GPU and tells the page how many
// frames the upload took, which a downscale to 2048 could not show at this size.
import { defineSketch, type MeshArrays } from '@null3d/engine';

const CHECKER = new URL('../assets/textures/checker-4096-uastc.ktx2', import.meta.url);

/** The part of the texture that the plane shows: 64 of its 4096 texels across. */
const UV = 1 / 64;

/** A square of side 2 that fills the camera's view, with the texture's corner at its own. */
const QUAD: MeshArrays = {
	positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
	normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
	uvs: [0, 0, UV, 0, UV, UV, 0, UV],
	indices: [0, 1, 2, 0, 2, 3],
};

export default defineSketch(
	async ({ assets, textures, scene, materials, geometry, quality, page }) => {
		const map = await assets.loadTexture(CHECKER, { filter: 'nearest', wrap: 'clamp' });
		// The frame must draw at the canvas's full size, so a reduced render scale cannot blur the cells.
		quality.set({ minRenderScale: 1, maxRenderScale: 1 });
		const camera = scene.createPerspectiveCamera({
			fov: 45,
			near: 0.1,
			far: 10,
			position: [0, 0, 1],
			target: [0, 0, 0],
		});
		scene.setActiveCamera(camera);
		scene.setBackground('#000000');
		scene.createMesh({
			mesh: geometry.fromArrays(QUAD),
			material: materials.unlit({ map }),
		});
		let uploadFrames = 0;
		let sent = false;
		return {
			onUpdate() {
				if (sent) return;
				if (textures.pendingUploads > 0 || !map.uploaded) {
					uploadFrames++;
					return;
				}
				sent = true;
				page.post('ready', {
					texture: {
						width: map.width,
						height: map.height,
						format: map.format,
						colorSpace: map.colorSpace,
						bytes: map.bytes,
						decodedBytes: map.decodedBytes,
					},
					uploadFrames,
					maxSize: textures.maxSize,
					memoryBytes: textures.memoryBytes,
					decodedBytes: textures.decodedBytes,
				});
			},
		};
	},
);
