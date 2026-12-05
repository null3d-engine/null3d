// Compares a progressive first map with the GPU's own level 1 of the same image, for an sRGB
// cutout and a linear normal map. Each pair lies on two 32 x 32 quads: the full texture's quad
// samples level 1, because its 64 x 64 texels cover 32 pixels, and the progressive texture's quad
// samples its reduced 32 x 32 first map at level 0. The page compares the two captures. The
// known difference: the engine's mip generator filters an sRGB texture in linear light, while the
// browser's resize filters the encoded values, so a colour with local contrast can differ.
import { defineSketch, type MeshArrays, type Texture } from '@null3d/engine';

const CUTOUT = new URL('../assets/textures/progressive-cutout.png', import.meta.url);
const NORMAL = new URL('../assets/textures/progressive-normal.png', import.meta.url);

/** A quad of `size` world units at (`x`, `y`), with the map's whole area on it. */
function quad(size: number, x: number, y: number): MeshArrays {
	return {
		positions: [x, y, 0, x + size, y, 0, x + size, y + size, 0, x, y + size, 0],
		normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
		uvs: [0, 0, 1, 0, 1, 1, 0, 1],
		indices: [0, 1, 2, 0, 2, 3],
	};
}

export default defineSketch(
	async ({ scene, materials, geometry, assets, page, post, quality, time, engine }) => {
		// The smallest upload budget. The progressive full chains upload in the frame after the
		// first frame at this size, and the swap comes a frame later, so the capture after the first
		// frame still draws the reduced first maps.
		quality.set({ uploadBytesPerFrame: 65536, minRenderScale: 1, maxRenderScale: 1 });
		post.set({ toneMapping: 'none' });
		scene.setBackground('#000000');
		const camera = scene.createOrthographicCamera({
			left: 0,
			right: 128,
			top: 128,
			bottom: 0,
			near: 0.1,
			far: 10,
			position: [0, 0, 5],
			target: [0, 0, 0],
		});
		scene.setActiveCamera(camera);
		const options = { filter: 'nearest', wrap: 'clamp' } as const;
		const [cutout, cutoutFirst, normal, normalFirst] = await Promise.all([
			assets.loadTexture(CUTOUT, options),
			assets.loadTexture(CUTOUT, { ...options, progressive: true }),
			assets.loadTexture(NORMAL, { ...options, colorSpace: 'linear' }),
			assets.loadTexture(NORMAL, { ...options, colorSpace: 'linear', progressive: true }),
		]);
		/** Places a 32 x 32 quad whose map samples the texture at one texel a pixel. */
		const place = (texture: Texture, x: number, y: number) =>
			scene.createMesh({
				mesh: geometry.fromArrays(quad(32, x, y)),
				material: materials.unlit({ color: '#ffffff', map: texture, alphaMode: 'blend' }),
			});
		// The full textures' level 1 at the left, and each progressive first map at the right.
		place(cutout, 16, 16);
		place(cutoutFirst, 64, 16);
		place(normal, 16, 64);
		place(normalFirst, 64, 64);
		// The first frame's maps, and the levels that the progressive first maps still hold back.
		const report = () =>
			page.post('first-frame', {
				frame: time.frame,
				heldBack: [cutoutFirst.heldBackLevels, normalFirst.heldBackLevels],
				uploaded: [cutout.uploaded, cutoutFirst.uploaded, normal.uploaded, normalFirst.uploaded],
			});
		void engine.firstFrame.then(report);
		return {};
	},
);
