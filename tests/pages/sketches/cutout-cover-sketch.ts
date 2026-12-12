// A far cut-out surface for the cover check: an unlit black square whose map holds a random alpha in
// every texel, with no mip levels, so each pixel reads several texels and its alpha changes across
// the pixel, as a far crown's leaves do. ?a2c=centered fades it with the fade centered on the
// cutoff, ?a2c=three with three.js's fade from the cutoff up, and ?a2c=off cuts it at the cutoff
// with no fade. The page measures how much of the sky the square hides.
import { defineSketch } from '@null3d/engine';

/** Texels on each side of the map, about four for each pixel of the square. */
const TEXELS = 512;
const asked = new URL(import.meta.url).searchParams.get('a2c');
const a2c = asked === 'centered' ? 'centered' : asked === 'three' ? 'three' : false;

export default defineSketch(({ scene, materials, geometry, textures, quality, post }) => {
	quality.set({ governor: false, minRenderScale: 1, maxRenderScale: 1 });
	post.set({ toneMapping: 'none' });
	scene.setBackground('#ffffff');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 30,
			position: [0, 0, 10],
			target: [0, 0, 0],
			near: 1,
			far: 100,
		}),
	);
	// A fixed integer hash gives every GPU and every run the same alphas.
	const data = new Uint8Array(TEXELS * TEXELS * 4);
	let state = 0x2545f491;
	for (let k = 0; k < TEXELS * TEXELS; k++) {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		data[k * 4 + 3] = (state >>> 0) % 256;
	}
	const map = textures.fromData({ width: TEXELS, height: TEXELS, data, mipmaps: false });
	scene.createMesh({
		mesh: geometry.plane({ width: 1.4, height: 1.4 }),
		material: materials.unlit({
			color: '#000000',
			map,
			alphaMode: 'mask',
			alphaCutoff: 0.5,
			alphaToCoverage: a2c,
			doubleSided: true,
		}),
	});
});
