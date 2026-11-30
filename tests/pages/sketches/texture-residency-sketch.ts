// Several KTX2 maps on three quads, for the texture residency test. One map is 4096 x 4096, so with
// the small per-frame upload budget that this sketch sets its texels take many frames to reach the
// GPU. Each material has a magenta base color, which the map multiplies: a quad whose map is not
// ready draws magenta, and one whose map has reached the GPU draws the texture. The sketch reports
// the pending upload count each frame until it reaches zero, so the page can place the frame at
// which every map drew. ?maps=0 starts the same scene with no texture, whose residency arrives with
// the first frame.
import { defineSketch, type MeshArrays } from '@null3d/engine';

const CHECKER = new URL('../assets/textures/checker-4096-uastc.ktx2', import.meta.url);
const QUARTERS = new URL('../assets/textures/quarters-uastc.ktx2', import.meta.url);
const ETC1S = new URL('../assets/textures/quarters-etc1s.ktx2', import.meta.url);

/** A square of side 1 that faces the camera, with the map's whole area on it. */
const QUAD: MeshArrays = {
	positions: [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0],
	normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
	uvs: [0, 0, 1, 0, 1, 1, 0, 1],
	indices: [0, 1, 2, 0, 2, 3],
};

/** The three quads' centers, which the page samples at its capture. */
const CENTERS = [-1.1, 0, 1.1];

export default defineSketch<{ maps: number }>(
	async ({ scene, materials, geometry, assets, textures, quality, post, page, data, time }) => {
		// A small budget spreads the large map's texels over many frames, so the start draws before
		// its map is complete on any machine.
		quality.set({ uploadBytesPerFrame: 1024 * 1024, minRenderScale: 1, maxRenderScale: 1 });
		post.set({ toneMapping: 'none' });
		scene.setBackground('#000000');
		const camera = scene.createPerspectiveCamera({
			fov: 45,
			near: 0.1,
			far: 10,
			position: [0, 0, 4],
			target: [0, 0, 0],
		});
		scene.setActiveCamera(camera);
		const quad = geometry.fromArrays(QUAD);
		const maps = data?.maps ?? 3;
		const made =
			maps === 0
				? []
				: await Promise.all([
						assets.loadTexture(CHECKER, { filter: 'linear' }),
						assets.loadTexture(QUARTERS),
						assets.loadTexture(ETC1S),
					]);
		for (const [k, center] of CENTERS.entries()) {
			scene.createMesh({
				mesh: quad,
				material: materials.unlit({ color: '#ff00ff', map: made[k] }),
				position: [center, 0, 0],
			});
		}
		let reported = false;
		return {
			onUpdate() {
				if (reported) return;
				const pending = textures.pendingUploads;
				if (pending === 0) reported = true;
				page.post('pending', { frame: time.frame, pending });
			},
		};
	},
);
