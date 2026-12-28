// A checker wall lit by a light straight toward it, with a decal over the middle that changes the
// surface under it by one property or stains it. ?decal=multiply, gloss or stain picks the mode;
// without it the wall is bare, so the decal property spec can compare the wall with itself.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const mode = params.get('decal');

export default defineSketch(({ scene, geometry, materials, textures, post, quality }) => {
	// Pin the render scale at 1 and the tone curve off, so a linear pixel ratio is the tint's own
	// ratio on both color paths and the wall sits at the same pixels in every run.
	post.set({ toneMapping: 'none' });
	quality.set({ minRenderScale: 1, maxRenderScale: 1, governor: false });
	scene.setBackground('#1c2228');
	// The light travels straight toward the wall, so its view is even over the flat wall and the
	// glossy film's highlight falls at the center of the picture, where its half vector is the
	// wall's normal.
	scene.createDirectionalLight({ direction: [0, 0, -1], color: '#ffffff', intensity: 2 });
	scene.createAmbientLight({ intensity: 0.6 });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 45, position: [0, 0, 5], target: [0, 0, 0] }),
	);

	// Four squares across each way: light and dark checks in sRGB, so the wall holds a pattern that
	// the decal must keep.
	const size = 64;
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const value = ((x >> 4) + (y >> 4)) % 2 === 0 ? 200 : 120;
			const at = (y * size + x) * 4;
			data[at] = value;
			data[at + 1] = value;
			data[at + 2] = value;
			data[at + 3] = 255;
		}
	const map = textures.fromData({
		width: size,
		height: size,
		data,
		colorSpace: 'srgb',
		filter: 'nearest',
	});
	scene.createMesh({
		mesh: geometry.plane({ width: 6, height: 4 }),
		material: materials.standard({ color: '#ffffff', roughness: 0.95, metalness: 0, map }),
	});
	if (mode === null) return {};

	const decal =
		mode === 'gloss'
			? materials.decal({ mode: 'gloss', roughness: 0.08 })
			: mode === 'multiply'
				? materials.decal({ mode: 'multiply', color: '#b07050' })
				: materials.decal({ mode: 'stain', color: '#b07050', roughness: 0.08 });
	scene.createMesh({
		mesh: geometry.box(),
		// The box spans the wall at z = 0, with its +z axis toward the camera.
		material: decal,
		position: [0, 0, 0.2],
		scale: [2.4, 2.4, 0.6],
	});
	return {};
});
