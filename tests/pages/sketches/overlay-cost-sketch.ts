// An overlay's cost and a full-size canvas's cost, for the effect cost page, over a wall of small
// boxes that fills the view. The canvas has ?ratio= device pixels per CSS pixel, the screen's own.
//
// The 'overlay' message shows a menu on an overlay and 'overlay-off' hides it: 20 panels that cover
// half the canvas, and 1,000 letters from an atlas, 50 on each panel. Every letter changes its
// color and its cell in every frame, so the CPU time holds the write of every row. ?scale= is the
// scene's render scale on both sides.
//
// The 'canvas' message draws that canvas with the scene at half its size, and 'canvas-off' makes
// the canvas itself half as wide and half as high with the scene at its whole size. Both sides then
// draw the same pixels of the scene, so the difference is what the larger canvas costs, with no
// overlay. Each message that turns a side on posts 'settled' once its pipelines are built.
import { defineSketch, type ShaderOptions } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const SCALE = Number(params.get('scale') ?? '1');
const RATIO = Number(params.get('ratio') ?? '1');
/** Boxes along each side of the wall that covers the view. */
const WALL = 32;
/** The layer of the menu's objects. */
const MENU = 1 << 8;
/** The panels across and down, and the letters across and down on each. */
const [ACROSS, DOWN, COLUMNS, LINES] = [4, 5, 10, 5];
const PANELS = ACROSS * DOWN;
const ON_PANEL = COLUMNS * LINES;
/** The side of a panel as a share of its part of the canvas: the panels cover half the canvas. */
const SHARE = Math.SQRT1_2;
/** The atlas's cells along each side, which the shader below names too, and the texels of a cell. */
const [CELLS, CELL] = [6, 48];

/** Draws the cell of the atlas that the row's first value names, in the row's color. */
const LETTER = /* wgsl */ `
var atlas: texture_2d<f32>;

fn unlit(input: SurfaceInput) -> vec4f {
    let cell = vec2f(object.values.x % 6.0, floor(object.values.x / 6.0));
    let ink = textureSampleLevel(atlas, atlasSampler, (cell + input.uv) / 6.0, 0.0).a;
    return vec4f(input.vertexColor.rgb, input.vertexColor.a * ink);
}
`;

/** Draws a see-through panel with rounded corners, whose size in CSS pixels the row's values give. */
const PANEL = /* wgsl */ `
fn unlit(input: SurfaceInput) -> vec4f {
    let corner = abs((input.uv - 0.5) * object.values.xy) - object.values.xy * 0.5 + 8.0;
    let edge = length(max(corner, vec2f(0.0))) + min(max(corner.x, corner.y), 0.0) - 8.0;
    let pixel = fwidth(input.uv.y) * object.values.y;
    return vec4f(input.vertexColor.rgb, input.vertexColor.a * saturate(0.5 - edge / pixel));
}
`;

export default defineSketch(({ scene, materials, geometry, textures, quality, page, engine }) => {
	/** Gives the canvas a pixel ratio and the scene a fixed render scale, with the governor off. */
	const fix = (maxPixelRatio: number, scale: number) =>
		quality.set({ maxPixelRatio, minRenderScale: scale, maxRenderScale: scale, governor: false });
	fix(RATIO, SCALE);

	scene.setBackground('#8aa4c0');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 50, near: 0.1, far: 100, position: [0, 0, 10] }),
	);
	scene.createDirectionalLight({ direction: [-1, -1.5, -2], color: '#ffffff', intensity: 2.5 });
	scene.createAmbientLight({ color: '#ffffff', intensity: 0.5 });
	const box = geometry.box({ width: 1, height: 1, depth: 1 });
	const light = materials.standard({ color: '#c09070', roughness: 0.5, metalness: 0 });
	const dark = materials.standard({ color: '#3a4c66', roughness: 0.5, metalness: 0 });
	// The view is about 9.3 units high at the wall's distance, and wider: the wall reaches past it.
	const step = 20 / WALL;
	for (let i = 0; i < WALL; i++)
		for (let j = 0; j < WALL; j++)
			scene.createMesh({
				mesh: box,
				material: (i + j) % 2 === 0 ? light : dark,
				position: [(i - (WALL - 1) / 2) * step, (j - (WALL - 1) / 2) * step, 0],
				scale: [step, step, step],
			});

	const canvas = new OffscreenCanvas(CELLS * CELL, CELLS * CELL);
	const context = canvas.getContext('2d');
	if (!context) throw new Error('the worker draws no 2D canvas');
	context.fillStyle = '#ffffff';
	context.font = `${CELL * 0.8}px sans-serif`;
	context.textAlign = 'center';
	context.textBaseline = 'middle';
	for (let k = 0; k < CELLS * CELLS; k++)
		context.fillText(
			'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.charAt(k),
			((k % CELLS) + 0.5) * CELL,
			(Math.floor(k / CELLS) + 0.5) * CELL,
		);
	const atlas = textures.fromCanvas(canvas, { mipmaps: false });

	const overlay = scene.createOverlay({ layers: MENU });
	overlay.setEnabled(false);
	const quad = geometry.plane({ width: 1, height: 1 });
	/** A batch of quads on the overlay that a shader draws. */
	const batch = (count: number, order: number, shader: ShaderOptions) => {
		const material = materials.shader({ ...shader, alphaMode: 'blend' });
		const rows = scene.createInstances(quad, count, {
			material,
			colors: true,
			values: true,
			layers: MENU,
		});
		rows.setRenderOrder(order);
		return rows;
	};
	const panels = batch(PANELS, 0, { wgsl: PANEL });
	const letters = batch(PANELS * ON_PANEL, 1, { wgsl: LETTER, textures: { atlas } });

	/** Puts the panels on a grid over the canvas, and the letters in lines on the panels. */
	const layOut = (width: number, height: number) => {
		const [partWide, partHigh] = [width / ACROSS, height / DOWN];
		const [wide, high] = [partWide * SHARE, partHigh * SHARE];
		for (let p = 0; p < PANELS; p++) {
			const x = ((p % ACROSS) + 0.5) * partWide;
			const y = -(Math.floor(p / ACROSS) + 0.5) * partHigh;
			panels.positions.set([x, y, 0], p * 3);
			panels.scales.set([wide, high, 1], p * 3);
			panels.colors?.set([0.01, 0.015, 0.025, 0.75], p * 4);
			panels.values?.set([wide, high, 0, 0], p * 4);
			for (let k = 0; k < ON_PANEL; k++) {
				const row = (p * ON_PANEL + k) * 3;
				letters.positions[row] = x + (((k % COLUMNS) + 0.5) / COLUMNS - 0.5) * wide;
				letters.positions[row + 1] = y - ((Math.floor(k / COLUMNS) + 0.5) / LINES - 0.5) * high;
				letters.scales.set([(wide / COLUMNS) * 0.9, (high / LINES) * 0.9, 1], row);
			}
		}
		panels.markDirty();
	};

	let shown = false;
	let [laidWide, laidHigh, frame] = [0, 0, 0];
	page.onMessage((message) => {
		if (message === 'overlay' || message === 'overlay-off') {
			shown = message === 'overlay';
			overlay.setEnabled(shown);
		} else if (message === 'canvas') fix(RATIO, 0.5);
		else if (message === 'canvas-off') fix(RATIO / 2, 1);
		if (message === 'overlay' || message === 'canvas')
			void scene.warmUp().then(() => page.post('settled', {}));
	});
	return {
		onUpdate() {
			if (!shown) return;
			const { width, height } = engine.viewport;
			if (width !== laidWide || height !== laidHigh) {
				layOut(width, height);
				[laidWide, laidHigh] = [width, height];
			}
			const { colors, values } = letters;
			if (!colors || !values) return;
			frame++;
			for (let k = 0; k < PANELS * ON_PANEL; k++) {
				const shade = 0.6 + 0.4 * Math.sin(frame * 0.05 + k);
				colors[k * 4] = colors[k * 4 + 1] = colors[k * 4 + 2] = shade;
				colors[k * 4 + 3] = 1;
				values[k * 4] = (k + (frame >> 3)) % (CELLS * CELLS);
			}
			letters.markDirty();
		},
	};
});
