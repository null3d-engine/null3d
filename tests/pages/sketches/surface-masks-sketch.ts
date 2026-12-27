// Four surface-mask rules beside the same four surfaces without masks: moss on top, dirt low and in
// cavities, rust on porous vertical faces and wear on convex edges. The page turns the rules off
// and on again while it captures frames.
import { defineSketch, type Material, type Texture } from '@null3d/engine';

/** The channels of each rule's mask: red occlusion, green curvature, blue porosity, alpha lowness. */
const MASKS = {
	moss: [255, 128, 0, 0],
	dirt: [255, 51, 0, 255],
	rust: [255, 128, 255, 0],
	wear: [255, 255, 0, 0],
} as const;

/** The world places of the four columns and the two rows of planes. */
export const COLUMNS = [-1.2, -0.4, 0.4, 1.2] as const;
export const ROWS = { masked: 0.55, control: -0.55 } as const;

export default defineSketch(({ scene, materials, geometry, textures, page, post }) => {
	post.set({ toneMapping: 'none', exposure: 1 });
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createOrthographicCamera({
			height: 2,
			near: 0.1,
			far: 10,
			position: [0, 0, 5],
			target: [0, 0, 0],
		}),
	);
	scene.createDirectionalLight({ direction: [-0.4, -1, -1], color: '#ffffff', intensity: 3 });
	scene.createAmbientLight({ color: '#ffffff', intensity: 0.5 });
	const plane = geometry.plane({ width: 0.52, height: 0.42 });
	const texture = (rgba: readonly number[]): Texture => {
		const data = new Uint8Array(4 * 4);
		for (let at = 0; at < data.length; at += 4) data.set(rgba, at);
		return textures.fromData({ width: 2, height: 2, data, colorSpace: 'linear', wrap: 'clamp' });
	};
	const rules = ['moss', 'dirt', 'rust', 'wear'] as const;
	const masks = rules.map((rule) => texture(MASKS[rule]));
	const masked: Material[] = [];
	const amounts = { moss: 1, dirt: 1, rust: 1, wear: 1 };
	rules.forEach((rule, k) => {
		// Moss needs an upward normal; the other rules read lowness, porosity and curvature on vertical faces.
		const turn = rule === 'moss' ? -Math.PI / 3 : 0;
		const surface = materials.standard({ color: '#808080', roughness: 0.8, metalness: 0 });
		scene
			.createMesh({
				mesh: plane,
				material: surface,
				position: [COLUMNS[k] as number, ROWS.control, 0],
			})
			.setRotationEuler(turn, 0, 0);
		const withMasks = materials.standard({
			color: '#808080',
			roughness: 0.8,
			metalness: 0,
			surfaceMasks: { texture: masks[k] as Texture, ...amounts },
		});
		masked.push(withMasks);
		scene
			.createMesh({
				mesh: plane,
				material: withMasks,
				position: [COLUMNS[k] as number, ROWS.masked, 0],
			})
			.setRotationEuler(turn, 0, 0);
	});
	page.onMessage((name, data) => {
		if (name !== 'masks') return;
		for (const material of masked) {
			if (data === false) material.setSurfaceMasks(false);
			else material.setSurfaceMasks(amounts);
		}
		page.post('masks');
	});
	return {};
});
