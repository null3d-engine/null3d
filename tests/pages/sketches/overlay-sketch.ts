// A menu that an overlay draws over a lit scene, for the tests of overlays. The menu holds patches of
// known colors, drawn by each kind of object that an overlay takes, a checkerboard of one-pixel
// squares, and objects that lie in one place (tests/pages/lib/overlay.ts). The scene under it is
// bright and turns every effect on, so an effect that touches the menu changes its pixels. A box of
// the scene stands right in front of the camera, which the menu must cover.
//
// `dark` starts with the scene of the `plain` message. In the picture tests, `text` adds three sizes of text on a see-through panel, and `scale` and `views`
// do what the messages of those names do.
//
// The page's messages: `scale` fixes the render scale, `ratio` caps the pixel ratio, `plain` swaps
// the scene for an empty black one, `views` adds two more views of the scene, `show` shows or hides
// the overlay, `move` moves one square, `slide` moves the group that the square is under, `paint` refreshes the canvas texture, `box` moves the scene's
// box, and `end` removes the overlay.
import { defineSketch, type SketchContext, type Vec3 } from '@null3d/engine';
import { loadFont } from '../../../examples/drawn-menu/atlas';
import { type Box, CHECKER, COLORS, HALVES, MOVER, patchBox, STACKS, srgbOf } from '../lib/overlay';

const MENU = 1 << 8;
/** Texels along each side of one color's cell in the atlas. */
const CELL = 16;

/** Reads the cell of the atlas, of 6, that the row's first value names. */
const atlasCell = /* wgsl */ `
var atlas: texture_2d<f32>;

fn unlit(input: SurfaceInput) -> vec4f {
    let uv = vec2f((input.uv.x + object.values.x) / 6.0, input.uv.y);
    return textureSampleLevel(atlas, atlasSampler, uv, 0.0) * input.vertexColor;
}
`;

/** The linear values of an sRGB color. */
const linearOf = (hex: string) =>
	srgbOf(hex).map((value) => {
		const v = value / 255;
		return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	});

/** The middle of a box in the overlay's units, where y points up. */
const middle = ([x, y, width, height]: Box, z = 0): Vec3 => [x + width / 2, -(y + height / 2), z];

/** Three lines of text of 12, 16 and 24 pixels, painted by the browser with a font from a file. */
async function words(
	textures: SketchContext['textures'],
	materials: SketchContext['materials'],
	width: number,
	height: number,
) {
	const family = 'Overlay text';

	await loadFont(
		family,
		new URL('../../../examples/drawn-menu/barlow-condensed.woff2', import.meta.url),
	);
	const canvas = new OffscreenCanvas(width, height);
	const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
	context.fillStyle = '#ffffff';
	[12, 16, 24].reduce((top, size) => {
		context.font = `${size}px "${family}"`;
		context.fillText(`Text of ${size} pixels, 0123456789`, 8, top + size);
		return top + size + 10;
	}, 6);
	const map = textures.fromCanvas(canvas, { mipmaps: false });
	return materials.unlit({ color: '#ffffff', map, alphaMode: 'blend' });
}

export default defineSketch(
	async ({ scene, geometry, materials, textures, post, page, quality }) => {
		const params = new URL(import.meta.url).searchParams;
		const camera = scene.createPerspectiveCamera({
			fov: 50,
			position: [0, 2, 8],
			target: [0, 1, 0],
		});
		scene.setActiveCamera(camera);
		scene.setBackground('#ffd8a0');
		scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 8 });
		const box = geometry.box();
		const lit = materials.standard({ color: '#e0e0e0', emissive: '#ffffff', emissiveIntensity: 2 });
		const near = scene.createMesh({
			mesh: box,
			material: lit,
			position: [0, 1.9, 6.5],
			dynamic: true,
		});
		const ground = scene.createMesh({
			mesh: box,
			material: lit,
			position: [0, -1, 0],
			scale: [30, 1, 30],
		});
		if (!params.has('plain-look')) {
			scene.setFog({ color: '#ff8040', density: 0.05 });
			post.set({
				toneMapping: 'agx-punchy',
				exposure: 1.7,
				bloom: { intensity: 0.4 },
				grading: { saturation: 1.5, gain: [1.3, 1, 0.8] },
				vignette: { intensity: 1 },
				sharpen: 1,
				autoExposure: {},
				localExposure: {},
			});
		}

		const overlay = scene.createOverlay({ layers: MENU });
		const quad = geometry.plane({ width: 1, height: 1 });
		const paint = (color: string, blend = false, opacity = 1) =>
			materials.unlit({ color, opacity, ...(blend && { alphaMode: 'blend' as const }) });
		const put = (at: Box, material: ReturnType<typeof paint>, order = 0) => {
			const mesh = scene.createMesh({
				mesh: quad,
				material,
				position: middle(at),
				scale: [at[2], at[3], 1],
				layers: MENU,
			});
			mesh.setRenderOrder(order);
			return mesh;
		};
		/** A batch of quads, each with a color, back to front by row. */
		const batchOf = (boxes: readonly Box[], colors: readonly string[], order = 0) => {
			const rows = scene.createInstances(quad, boxes.length, {
				material: paint('#ffffff', true),
				colors: true,
				layers: MENU,
			});
			boxes.forEach((at, row) => {
				rows.positions.set(middle(at), row * 3);
				rows.scales.set([at[2], at[3], 1], row * 3);
				rows.colors?.set([...linearOf(colors[row] as string), 1], row * 4);
			});
			rows.markDirty();
			rows.setRenderOrder(order);
			return rows;
		};

		COLORS.forEach((color, k) => {
			put(patchBox(0, k), paint(color));
		});
		batchOf(
			COLORS.map((_, k) => patchBox(1, k)),
			COLORS,
		);

		const sprites = await scene.createSprites({ count: COLORS.length, layers: MENU });
		COLORS.forEach((color, k) => {
			const at = patchBox(2, k);
			sprites.positions.set(middle(at), k * 3);
			sprites.sizes.set([at[2], at[3]], k * 2);
			sprites.colors.set([...linearOf(color), 1], k * 4);
		});
		sprites.markDirty();

		const canvas = new OffscreenCanvas(CELL * COLORS.length, CELL);
		const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
		const fill = (colors: readonly string[]) =>
			colors.forEach((color, k) => {
				context.fillStyle = color;
				context.fillRect(k * CELL, 0, CELL, CELL);
			});
		fill(COLORS);
		const atlas = textures.fromCanvas(canvas, { mipmaps: false });
		const cells = scene.createInstances(quad, COLORS.length, {
			material: materials.shader({ wgsl: atlasCell, textures: { atlas }, alphaMode: 'blend' }),
			colors: true,
			values: true,
			layers: MENU,
		});
		COLORS.forEach((_, k) => {
			const at = patchBox(3, k);
			cells.positions.set(middle(at), k * 3);
			cells.scales.set([at[2], at[3], 1], k * 3);
			if (cells.values) cells.values[k * 4] = k;
		});
		cells.markDirty();

		for (const { box: at, under } of HALVES) {
			put(at, paint(under));
			put(at, paint('#ffffff', true, 0.5), 1);
		}
		const [meshes, batches, rows] = STACKS;
		put(meshes.box, paint(meshes.top), 2);
		put(meshes.box, paint(meshes.under), 1);
		batchOf([batches.box], [batches.top], 2);
		batchOf([batches.box], [batches.under], 1);
		batchOf([rows.box, rows.box], [rows.under, rows.top]);

		const [, , side] = CHECKER;
		const texels = new Uint8Array(side * side * 4);
		for (let at = 0; at < side * side; at++)
			texels
				.fill((at + Math.floor(at / side)) % 2 ? 255 : 0, at * 4, at * 4 + 3)
				.fill(255, at * 4 + 3, at * 4 + 4);
		const checker = textures.fromData({
			data: texels,
			width: side,
			height: side,
			colorSpace: 'srgb',
		});
		put(CHECKER, materials.unlit({ color: '#ffffff', map: checker }));
		// The group stays on the scene's layer, as a sketch makes it.
		const slider = scene.createGroup();
		const mover = put(MOVER.from, paint(MOVER.color, true));
		mover.setParent(slider);

		if (params.has('text')) {
			const at: Box = [128, 16, 176, 88];
			put(at, paint('#101828', true, 0.7));
			put(at, await words(textures, materials, at[2], at[3]), 1);
		}
		const views = () => {
			scene.createView({ camera, rect: [0, 0, 0.5, 0.5] });
			scene.createView({ camera, rect: [0.25, 0.25, 0.5, 0.5] });
		};
		if (params.has('views')) views();
		const plain = () => {
			scene.setBackground('#000000');
			scene.setFog(null);
			near.setVisible(false);
			ground.setVisible(false);
		};
		if (params.has('dark')) plain();
		const scale = Number(params.get('scale') ?? 0);
		if (scale) quality.set({ minRenderScale: scale, maxRenderScale: scale });

		page.onMessage((message, data) => {
			if (message === 'scale')
				quality.set({ minRenderScale: data as number, maxRenderScale: data as number });
			if (message === 'ratio') quality.set({ maxPixelRatio: data as number });
			if (message === 'plain') plain();
			if (message === 'views') views();
			if (message === 'show') overlay.setEnabled(data as boolean);
			if (message === 'move') mover.setPosition(...middle(data ? MOVER.to : MOVER.from));
			if (message === 'slide')
				slider.setPosition(MOVER.to[0] - MOVER.from[0], MOVER.from[1] - MOVER.to[1], 0);
			if (message === 'box') near.setPosition(0.2, 1.9, 6.5);
			if (message === 'paint') {
				fill([...COLORS].reverse());
				atlas.refresh();
			}
			if (message === 'end') overlay.destroy();
		});
		return {};
	},
);
