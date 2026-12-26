// A masked card with relief, seen at a grazing view: a lattice whose sunken gaps the base color's
// alpha cuts away, displaced and shifted by parallax, over a floor of another color. Parallax moves
// where the card reads its maps, the alpha among them, most at grazing views, so the holes' edges
// move with the view. The depth prepass must cut the card with the same shifted reads as its
// shading: a pixel that one keeps and the other cuts shows the sky's color, or the floor's, in the
// prepass copies of this test. The screen effects that read the prepass's depth are off, so the
// prepass follows the preset and the copies' switch: the copies then draw with it and without it.
import { defineSketch } from '@null3d/engine';

/** Texels along each side of each map. */
const SIZE = 128;

/** Cells of the lattice along each side of the map. */
const CELLS = 6;

/** The lattice's height at u and v from 0 to 1: raised cells with bevelled edges, sunken gaps. */
const lattice = (u: number, v: number) => {
	const x = u * CELLS - Math.floor(u * CELLS);
	const y = v * CELLS - Math.floor(v * CELLS);
	const edge = Math.min(x, 1 - x, y, 1 - y) * 6;
	return Math.min(Math.max(edge - 0.3, 0), 1);
};

/** A map's texels from `texel`, which gives the RGBA bytes of the texel at u and v. */
function texels(texel: (u: number, v: number) => readonly number[]): Uint8Array {
	const data = new Uint8Array(SIZE * SIZE * 4);
	for (let y = 0; y < SIZE; y++)
		for (let x = 0; x < SIZE; x++)
			data.set(texel((x + 0.5) / SIZE, (y + 0.5) / SIZE), (y * SIZE + x) * 4);
	return data;
}

export default defineSketch(({ scene, materials, geometry, textures, quality }) => {
	void quality.set({ aoScale: 0, contactShadowSteps: 0, bounceRays: 0, ssrScale: 0 });
	scene.setBackground('#9cc4e8');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 40, position: [0, 0.55, 3.2], target: [0, 0, 0] }),
	);
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.6], intensity: 3 });
	scene.createAmbientLight({ color: '#c8d4ff', intensity: 0.6 });

	const map = (data: Uint8Array, colorSpace: 'linear' | 'srgb') =>
		textures.fromData({
			width: SIZE,
			height: SIZE,
			data,
			colorSpace,
			mipmaps: true,
			wrap: 'repeat',
		});
	const heights = map(
		texels((u, v) => {
			const h = Math.round(lattice(u, v) * 255);
			return [h, h, h, 255];
		}),
		'linear',
	);
	// The cells take a warm shade each; the gaps between them have no alpha, so the mask cuts them.
	const colors = map(
		texels((u, v) => {
			const h = lattice(u, v);
			const shade =
				0.75 + 0.25 * Math.sin(Math.floor(u * CELLS) * 3.1 + Math.floor(v * CELLS) * 5.7);
			return [220 * shade, 150 * shade, 70 * shade, h > 0.12 ? 255 : 0];
		}),
		'srgb',
	);

	// The card lies almost flat, so the camera sees it at a grazing angle, with few vertices, so
	// parallax draws the relief that the vertices do not hold.
	scene.createMesh({
		mesh: geometry.plane({ width: 3, height: 3, widthSegments: 2, heightSegments: 2 }),
		material: materials.standard({
			map: colors,
			roughness: 0.7,
			displacementMap: heights,
			displacementScale: 0.12,
			parallax: true,
			alphaMode: 'mask',
			alphaCutoff: 0.5,
			alphaToCoverage: false,
		}),
		position: [0, 0, 0],
		rotation: [-Math.sin(0.68), 0, 0, Math.cos(0.68)],
	});
	// A floor below the card, which shows through its holes.
	scene.createMesh({
		mesh: geometry.plane({ width: 6, height: 6 }),
		material: materials.standard({ color: '#3f7a4a', roughness: 0.9 }),
		position: [0, -0.4, 0],
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
	});
});
