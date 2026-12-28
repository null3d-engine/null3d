// One card whose every texel stores the same normal: to the right and away from the viewer. The card
// is a leaf, or a solid part with `?part=solid`. The sun shines from the viewer's side, or from the
// right with `?sun=right`.
import { defineSketch } from '@null3d/engine';
import { createImpostors, octahedralAtlas } from '@null3d/impostors';

/** The stored normal's parts across the picture and toward the viewer. */
const ACROSS = 0.8;
const TOWARD = -0.6;
/** The side of each atlas, in texels. */
const SIDE = 40;

export default defineSketch((ctx) => {
	const { scene, materials, geometry, textures, post, engine } = ctx;
	const params = new URL(import.meta.url).searchParams;
	scene.setBackground('#000000');
	post.set({ toneMapping: 'none', ao: false });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 20, position: [0, 0.5, 8], target: [0, 0.5, 0] }),
	);
	scene.createDirectionalLight({
		direction: params.get('sun') === 'right' ? [-1, 0, 0] : [0, 0, -1],
		intensity: 3,
	});
	const byte = (part: number) => Math.round((part * 0.5 + 0.5) * 255);
	const filled = (texel: readonly number[], colorSpace: 'srgb' | 'linear') =>
		textures.fromData({
			width: SIDE,
			height: SIDE,
			data: Uint8Array.from({ length: SIDE * SIDE * 4 }, (_, i) => texel[i % 4] as number),
			colorSpace,
			wrap: 'clamp',
			mipmaps: true,
		});
	const mask = params.get('part') === 'solid' ? 0 : 1;
	createImpostors(
		{ scene, materials, geometry, engine },
		{
			color: filled([200, 200, 200, byte(TOWARD)], 'srgb'),
			surface: filled([byte(ACROSS), byte(0), 128, 255], 'linear'),
			atlas: octahedralAtlas(25),
			positions: [0, 0, 0],
			roughness: 1,
			leafLight: { share: 0.01, color: [1, 1, 1], mask: [mask, mask, mask] },
		},
	);
	return {};
});
