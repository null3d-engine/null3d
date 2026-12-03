// A scene of large data textures, with a small upload budget so many of them wait for the GPU. The
// sketch fills the engine's heap once the first frames have uploaded some texels, which stops the
// frames and leaves the rest waiting. The page frees it again by posting 'free'. Each report gives
// the sketch's frame, the textures that still wait to upload, and their whole size, so the page can
// see the uploads finish.
import { defineSketch, type Texture } from '@null3d/engine';

/** The side of each texture, in texels, and the number of textures. */
const SIZE = 2048;
const COUNT = 2;
/** The texel bytes that one frame may upload, below the textures' whole size. */
const UPLOAD_BYTES = 512 * 1024;
/** Frames between the reports that the page reads. */
const REPORT_EVERY = 30;
/** The frame after which the heap fills, once the first frames have uploaded some texels. */
const FILL_FRAME = 3;

export default defineSketch(({ scene, geometry, materials, textures, quality, page, time }) => {
	quality.set({ uploadBytesPerFrame: UPLOAD_BYTES });
	const camera = scene.createPerspectiveCamera({ fov: 50, near: 0.1, far: 100 });
	camera.setPosition(0, 0, 4);
	camera.lookAt(0, 0, 0);
	scene.setActiveCamera(camera);
	const data = new Uint8Array(SIZE * SIZE * 4).fill(200);
	let total = 0;
	let map: Texture | undefined;
	for (let k = 0; k < COUNT; k++) {
		const texture = textures.fromData({ width: SIZE, height: SIZE, data });
		total += texture.decodedBytes;
		map ??= texture;
	}
	scene.createMesh({
		mesh: geometry.plane({ width: 2, height: 2 }),
		material: materials.standard({ map }),
	});
	const glue = (scene as unknown as { core: { glue: { fillHeapForTest(fill: boolean): boolean } } })
		.core.glue;
	let freeRequested = false;
	let filled = false;
	page.onMessage((name) => {
		if (name === 'free') freeRequested = true;
	});
	return {
		onUpdate() {
			if (freeRequested) {
				freeRequested = false;
				page.post('freed', { frame: time.frame, spent: glue.fillHeapForTest(false) });
			}
			if (!filled && time.frame > FILL_FRAME) {
				filled = true;
				page.post('filled', { frame: time.frame, spent: glue.fillHeapForTest(true) });
			}
			if (time.frame % REPORT_EVERY === 0)
				page.post('report', { frame: time.frame, pending: textures.pendingUploads, total });
		},
	};
});
