// Local exposure's scene: a dark room with a wide opening onto a bright street. The room's wall and
// floor hold boards and boxes in faint light, the street holds pale houses far brighter than white,
// and thin bars cross the opening, as leaves in front of a sky do. A black panel stands beside the
// opening. Every surface shines with a fixed light of its own, so no light or shadow changes the
// picture.
//
// ?local turns local exposure on, with ?shadows= and ?highlights= for the shares that dark and
// bright places keep. ?auto adds automatic exposure, ?bloom adds bloom's glow, ?effect a custom
// effect, ?dof a lens that blurs the street, and ?inset a second view of the scene in a corner of the
// canvas. ?flat gives the wall one even color, and a value of ?flat= sets its light in stops. ?sign
// hangs a long gray sign on it that keeps its display color. ?slide moves the camera sideways, so
// the bars cross the street. ?scale= draws at that render scale, with a range that reaches down to
// 0.5; with ?fixed the range holds that scale alone, and the governor is off, for timing.
//
// On the page's 'local' message it turns local exposure on, waits until its pipelines are built and
// posts 'settled'. The 'local-off' message turns it off and posts 'settled' once its pipelines are
// built.
//
// The module uses no type annotations: an address whose last value holds a dot, such as scale=0.5,
// makes the dev server read the module as JavaScript.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const on = (name = '') => params.has(name);
/** A setting's value from the address, or undefined without it. */
const value = (name = '') => (on(name) ? Number(params.get(name)) : undefined);

/** A custom effect that swaps the red and the blue of the picture. */
const SWAP = /* wgsl */ `
fn effect(input: EffectInput) -> vec4f {
	return input.color.bgra;
}
`;

export default defineSketch(({ scene, materials, geometry, post, quality, time, page }) => {
	const scale = value('scale');
	if (scale !== undefined)
		quality.set({
			minRenderScale: on('fixed') ? scale : Math.min(scale, 0.5),
			maxRenderScale: scale,
			governor: !on('fixed'),
		});
	const local = { shadows: value('shadows'), highlights: value('highlights') };
	post.set({ toneMapping: 'agx' });
	if (on('auto')) post.set({ autoExposure: { minEv: -2, maxEv: 2 } });
	if (on('bloom')) post.set({ bloom: { intensity: 0.2, threshold: 1, blend: 'add' } });
	if (on('effect')) post.addEffect({ wgsl: SWAP });
	if (on('dof')) post.set({ dof: { focusDistance: 6, aperture: 0.4 } });
	if (on('local')) post.set({ localExposure: local });

	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		position: [0, 1.6, 6],
		target: [0, 1.6, 0],
	});
	scene.setActiveCamera(camera);
	if (on('inset')) {
		const street = scene.createPerspectiveCamera({
			fov: 30,
			position: [0, 1.6, 2],
			target: [0, 1.6, -8],
		});
		scene.createView({ camera: street, rect: [0.68, 0.06, 0.28, 0.3] });
	}
	const box = geometry.box({});
	const paint = (color = '#ffffff', stops = 0) =>
		materials.standard({
			color: '#000000',
			roughness: 1,
			emissive: color,
			emissiveIntensity: 2 ** stops,
		});
	const place = (material = paint(), position = [0, 0, 0], size = [1, 1, 1]) =>
		scene.createMesh({
			mesh: box,
			material,
			position: [position[0] ?? 0, position[1] ?? 0, position[2] ?? 0],
			scale: [size[0] ?? 1, size[1] ?? 1, size[2] ?? 1],
		});
	// The room: boards of two shades on the wall around the opening, a floor and three boxes, about
	// five stops under the street.
	const flat = paint('#b08c66', value('flat') || -3.6);
	const boards = on('flat') ? [flat, flat] : [paint('#8a6f55', -4), paint('#b08c66', -3.6)];
	for (let k = 0; k < 24; k++) {
		const x = -5.75 + 0.5 * k;
		const material = boards[k % 2];
		if (Math.abs(x) < 1.5) place(material, [x, 3.6, 0], [0.5, 1.2, 0.2]);
		else place(material, [x, 2, 0], [0.5, 4.4, 0.2]);
	}
	place(paint('#6f6a64', -4.4), [0, -0.1, 3], [12, 0.2, 6.2]);
	const colors = ['#c04436', '#3a78b8', '#4a9a5c'];
	for (let k = 0; k < colors.length; k++)
		place(paint(colors[k], -3.8), [-3.4 + k * 0.7, 0.35, 1.6 + 0.4 * k], [0.55, 0.7, 0.55]);
	place(paint('#000000'), [3.1, 1.7, 0.4], [1.6, 2.4, 0.1]);
	// The street: a sky, houses of three pale colors and their windows, up to three stops over white.
	place(paint('#9cc4ff', 2.6), [0, 5, -14], [40, 20, 0.2]);
	const houses = ['#ffe9c8', '#ffd9a8', '#fff6e6'];
	for (let k = 0; k < 9; k++) {
		const x = -8 + 2 * k;
		const height = 2.6 + (k % 3) * 0.7;
		place(paint(houses[k % 3], 2 + (k % 2) * 0.5), [x, height / 2, -8], [1.9, height, 1]);
		for (let row = 0; row < 2; row++)
			place(paint('#8fa0b8', 0.5), [x, 0.8 + row, -7.45], [0.5, 0.6, 0.1]);
	}
	place(paint('#e8dcc4', 2), [0, -0.1, -6], [20, 0.2, 11.6]);
	if (on('sign'))
		place(materials.unlit({ color: '#808080', toneMapped: false }), [0, 3.4, 0.2], [9, 0.3, 0.05]);
	// Thin dark bars that cross the opening at two slants.
	const bar = paint('#3f5a2c', -4);
	for (let k = 0; k < 14; k++) {
		const mesh = place(bar, [-1.6 + 0.25 * k, 2.35, 0.3], [0.025, 1.6, 0.025]);
		mesh.setRotationEuler(0, 0, k % 2 ? 0.35 : -0.35);
	}
	page.onMessage((message) => {
		if (message === 'local-off') {
			post.set({ localExposure: false });
			void scene.warmUp().then(() => page.post('settled', null));
			return;
		}
		if (message !== 'local') return;
		post.set({ localExposure: local });
		void scene.warmUp().then(() => page.post('settled', null));
	});
	return {
		onUpdate() {
			if (!on('slide')) return;
			const x = -1.2 + 1.2 * time.now;
			camera.setPosition(x, 1.6, 6);
			camera.lookAt(x * 0.5, 1.6, 0);
		},
	};
});
