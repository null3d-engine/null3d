// Four surface-mask rules beside matching controls and negative faces: moss on top, dirt low and in
// cavities, rust on porous vertical faces and wear on convex edges. The camera is rolled half a
// turn so world space differs from view space, and the page turns the rules off and on again while
// it captures frames.
import { defineSketch, type Material, type Texture } from '@null3d/engine';

/** The channels of each rule's mask: red occlusion, green curvature, blue porosity, alpha lowness. */
const MASKS = {
	moss: [128, 128, 0, 0],
	dirt: [128, 128, 0, 255],
	rust: [255, 128, 255, 0],
	wear: [255, 255, 0, 0],
	'moss-negative': [255, 128, 0, 0],
	'dirt-negative': [255, 128, 0, 0],
	'rust-negative': [255, 128, 255, 0],
	'wear-negative': [255, 64, 0, 0],
} as const;

type Rule = 'moss' | 'dirt' | 'rust' | 'wear';
const RULES: readonly Rule[] = ['moss', 'dirt', 'rust', 'wear'];

/** The world places of the four columns and the four rows of planes. */
export const COLUMNS = [-1.2, -0.4, 0.4, 1.2] as const;
export const ROWS = {
	masked: 0.84,
	control: 0.28,
	negative: -0.28,
	negativeControl: -0.84,
} as const;
export const VIEW_HEIGHT = 2.4;

/** The orientation of a rule's face: moss needs an upward normal, rust needs a vertical face. */
function turnOf(rule: Rule, negative: boolean): number {
	if (rule === 'moss') return negative ? 0 : -Math.PI / 3;
	if (rule === 'rust') return negative ? -Math.PI / 3 : 0;
	return 0;
}

export default defineSketch(({ scene, materials, geometry, textures, page, post }) => {
	post.set({ toneMapping: 'none', exposure: 1 });
	scene.setBackground('#000000');
	const camera = scene.createOrthographicCamera({
		height: VIEW_HEIGHT,
		near: 0.1,
		far: 10,
		position: [0, 0, 5],
		target: [0, 0, 0],
	});
	// A half turn about the view axis tests that the rules anchor to world space, not the view.
	camera.setRotationEuler(0, 0, Math.PI);
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({ direction: [-0.4, -1, -1], color: '#ffffff', intensity: 3 });
	scene.createAmbientLight({ color: '#ffffff', intensity: 0.5 });
	const plane = geometry.plane({ width: 0.52, height: 0.42 });
	const texture = (rgba: readonly number[]): Texture => {
		const data = new Uint8Array(4 * 4);
		for (let at = 0; at < data.length; at += 4) data.set(rgba, at);
		return textures.fromData({ width: 2, height: 2, data, colorSpace: 'linear', wrap: 'clamp' });
	};
	const masks = Object.fromEntries(
		Object.entries(MASKS).map(([name, rgba]) => [name, texture(rgba)]),
	) as Record<keyof typeof MASKS, Texture>;
	const masked: { material: Material; amounts: Partial<Record<Rule, number>> }[] = [];
	const amounts = { moss: 1, dirt: 1, rust: 1, wear: 1 };
	const opaque = { color: '#808080', roughness: 0.8, metalness: 0 };
	const make = (rule: Rule, negative: boolean, texturesFor: typeof masks) => {
		const name = `${rule}${negative ? '-negative' : ''}` as keyof typeof MASKS;
		const turn = turnOf(rule, negative);
		const mask = texturesFor[name];
		// The red channel of moss and dirt is half occlusion, so their controls carry the same map as
		// aoMap; the rules off must match those controls and leave the occlusion shade in place.
		const keepsOcclusion = !negative && (rule === 'moss' || rule === 'dirt');
		const occlusion = keepsOcclusion ? { aoMapDirectIntensity: 1 } : {};
		const control = materials.standard({
			...opaque,
			...occlusion,
			...(keepsOcclusion && { aoMap: mask }),
		});
		const own = negative ? { moss: 0, dirt: 0, rust: 0, wear: 0, [rule]: 1 } : amounts;
		const withMasks = materials.standard({
			...opaque,
			...occlusion,
			surfaceMasks: { texture: mask, ...own },
		});
		masked.push({ material: withMasks, amounts: own });
		const x = COLUMNS[RULES.indexOf(rule)] as number;
		const maskRow = negative ? ROWS.negative : ROWS.masked;
		const controlRow = negative ? ROWS.negativeControl : ROWS.control;
		scene
			.createMesh({ mesh: plane, material: control, position: [x, controlRow, 0] })
			.setRotationEuler(turn, 0, 0);
		scene
			.createMesh({ mesh: plane, material: withMasks, position: [x, maskRow, 0] })
			.setRotationEuler(turn, 0, 0);
	};
	for (const rule of RULES) {
		make(rule, false, masks);
		make(rule, true, masks);
	}
	page.onMessage((name, data) => {
		if (name !== 'masks') return;
		for (const entry of masked) {
			if (data === false) entry.material.setSurfaceMasks(false);
			else entry.material.setSurfaceMasks(entry.amounts);
		}
		page.post('masks');
	});
	return {};
});
