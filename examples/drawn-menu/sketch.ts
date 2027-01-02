// A game's menu that the engine draws over the finished picture. A car turns on a stand in a paint
// shop, and an overlay shows a list of paints, the price and a control of the render scale. The
// scene gets softer at a lower scale, and the menu stays sharp, because an overlay draws at the
// canvas's own pixels after the upscale. The font is a file that the sketch loads. The sketch paints
// the words into an atlas (atlas.ts), and each word and panel is a row of an instance batch
// (sheet.ts). The list scrolls inside a window that the shader cuts. It walks down the paints by
// itself until a click, a tap or an arrow key picks one.
import { defineSketch, math } from '@null3d/engine';
import { createCarPaint } from '../addons/car-paint';
import { createCarBody } from '../lib/car-body';
import { interact } from '../lib/interact';
import { type Cell, loadFont, WordAtlas } from './atlas';
import { type Ink, Sheet } from './sheet';

/** The layer of the menu, which the overlay draws and the camera leaves out. */
const MENU = 1 << 8;

/** The paints: a name, a finish, the sRGB color and the price. */
const PAINTS = [
	['Signal red', 'Candy, 3 coats', '#9e0b16', 4200],
	['Harbour blue', 'Metallic, 2 coats', '#0d3f8a', 3650],
	['Lime flash', 'Pearl, 4 coats', '#5f9a12', 5900],
	['Copper', 'Metallic, 3 coats', '#a8501c', 4750],
	['Ivory', 'Gloss, 2 coats', '#d8d0bd', 2400],
	['Violet hour', 'Pearl, 4 coats', '#4a1a86', 6150],
	['Graphite', 'Matte, 2 coats', '#2b2f36', 2950],
	['Sea green', 'Metallic, 3 coats', '#0a6a5c', 4400],
	['Sunflower', 'Gloss, 3 coats', '#d29a06', 3300],
	['Rose', 'Candy, 4 coats', '#b3336b', 5450],
] as const;
const LAST = PAINTS.length - 1;

/** The render scales of the control: a word, and the lowest and highest scale that it allows. */
const SCALES = [
	['Auto', 0, 0],
	['100%', 1, 1],
	['50%', 0.5, 0.5],
	['25%', 0.25, 0.25],
] as const;

/** The height of a row of the list, and of the panel above and below the list, in CSS pixels. */
const [ROW, HEAD, FOOT] = [48, 48, 44];
/** The most rows that the list's window shows, so that the list scrolls on every screen. */
const SHOWN = 7;
/** The width of a button, and the size of the panel of the buttons. */
const BUTTON = 48;
const [SCALES_WIDE, SCALES_TALL] = [SCALES.length * (BUTTON + 4) + 20, 72];
/** The seconds that the list rests on each paint, and the share of them in which it moves on. */
const [REST, MOVE] = [2.6, 0.3];

/** An sRGB color and an opacity as the linear values of a batch's `colors`. */
function ink(hex: string, opacity = 1): Ink {
	const part = (at: number) => {
		const v = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
		return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	};
	return [part(1), part(3), part(5), opacity];
}
const [WHITE, SOFT, GLASS] = [ink('#ffffff'), ink('#aeb9c6'), ink('#0b1017', 0.72)];
const [MARK, KEY] = [ink('#3d8bff', 0.35), ink('#ffffff', 0.1)];

/** The place of the list's mark at a time, in rows: down the paints and up again, with rests. */
function walk(t: number): number {
	const step = Math.floor(t / REST);
	const at = (k: number) => LAST - Math.abs(LAST - (k % (2 * LAST)));
	return math.lerp(at(step), at(step + 1), math.smoothstep((t / REST) % 1, 1 - MOVE, 1));
}

export default defineSketch(async (ctx) => {
	const { scene, assets, geometry, materials, textures, post, quality, time, input, engine } = ctx;
	scene.setBackground('#090b10');
	scene.setEnvironment(await assets.builtinEnvironment('room'), { intensity: 0.6 });
	post.set({ bloom: { intensity: 0.2, threshold: 1.1 }, ao: { radius: 0.4 }, vignette: {} });
	const camera = scene.createPerspectiveCamera({
		fov: 38,
		position: [4.2, 1.9, 5.6],
		target: [0, 0.6, 0],
	});
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, { target: [0, 0.6, 0] });
	scene.createDirectionalLight({
		direction: [0.5, -0.9, -0.35],
		color: '#ffe2bf',
		intensity: 2.4,
		castShadows: true,
		shadow: { distance: 16 },
	});

	// The shop: a smooth floor, two walls with strip lights, and the car on a stand that turns.
	const box = geometry.box();
	scene.createMesh({
		mesh: geometry.plane({ width: 30, height: 30 }),
		material: materials.standard({ color: '#3a4048', roughness: 0.3 }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	const wall = materials.standard({ color: '#59636f', roughness: 0.7 });
	const strip = materials.standard({
		color: '#000000',
		emissive: '#cfe4ff',
		emissiveIntensity: 4,
	});
	for (const turned of [false, true]) {
		// Each wall lies along x or along z, behind the car as the camera starts.
		const at = (along: number, y: number, off = 0): [number, number, number] =>
			turned ? [-5.5 + off, y, along] : [along, y, -5.5 + off];
		const size = (long: number, y: number, deep: number): [number, number, number] =>
			turned ? [deep, y, long] : [long, y, deep];
		scene.createMesh({ mesh: box, material: wall, position: at(0, 4.5), scale: size(24, 9, 0.3) });
		for (let k = -3; k <= 5; k++)
			scene.createMesh({
				mesh: box,
				material: strip,
				position: at(k * 1.5, 2, 0.2),
				scale: size(0.09, 3.2, 0.06),
			});
		// The strips' light on the wall and the floor.
		for (const along of [-1.5, 3])
			scene.createPointLight({
				position: at(along, 2.2, 1.1),
				color: '#cfe4ff',
				intensity: 9,
				range: 7,
			});
	}
	const stand = scene.createMesh({
		mesh: geometry.cylinder({ radiusTop: 2, radiusBottom: 2.05, height: 0.16, radialSegments: 96 }),
		material: materials.standard({ color: '#2a2f38', roughness: 0.4, metalness: 0.7 }),
		position: [0, 0.08, 0],
		dynamic: true,
		castShadows: true,
		receiveShadows: true,
	});
	const paint = createCarPaint(ctx, {
		color: PAINTS[0][2],
		flakes: { cells: [120, 210], tilt: 0.25, angle: 0.38, max: 10 },
		seams: { spacing: [0.34, 0], width: 0.0022, shade: 0.85 },
	});
	const metal = (color: string, roughness: number) =>
		materials.standard({ color, metalness: 1, roughness });
	const lamp = (color: string, emissiveIntensity: number) =>
		materials.standard({ color: '#000000', emissive: color, emissiveIntensity });
	createCarBody(ctx, scene.createGroup({ parent: stand, position: [0, 0.08, 0] }), {
		paint,
		trim: metal('#15171b', 0.35),
		glass: materials.standard({ color: '#020304', roughness: 0.05, clearcoat: 1 }),
		headlamp: lamp('#eaf3ff', 6),
		taillamp: lamp('#ff0000', 2),
		rubber: materials.standard({ color: '#101113', roughness: 0.8 }),
		rim: metal('#cfd3da', 0.22),
		dark: metal('#2a2c30', 0.5),
	});

	// The menu. With no camera of its own, an overlay counts in CSS pixels.
	scene.createOverlay({ layers: MENU });
	const family = 'Menu font';
	await loadFont(family, new URL('./barlow-condensed.woff2', import.meta.url));
	const atlas = new WordAtlas(textures, family);
	const title = atlas.add(24, 'Paint shop');
	const hint = atlas.add(12, 'Pick a finish');
	const totalWord = atlas.add(12, 'Total, credits');
	const scaleWord = atlas.add(12, 'Render scale of the scene');
	const figures = [...'0123456789'].map((figure) => atlas.add(24, figure));
	const comma = atlas.add(24, ',');
	const buttons = SCALES.map(([word]) => atlas.add(16, word));
	const rows = PAINTS.map(([name, finish, color, price]) => ({
		name: atlas.add(16, name),
		finish: atlas.add(12, finish),
		price: atlas.add(16, price.toLocaleString('en')),
		swatch: ink(color),
		cost: price,
	}));
	const frame = new Sheet(ctx, atlas, MENU, 0);
	const list = new Sheet(ctx, atlas, MENU, 2);

	// The preset's own range, which Auto gives back.
	const { minRenderScale, maxRenderScale } = quality.settings;
	let scale = 0;
	const pickScale = (next: number) => {
		scale = next;
		const [, low, high] = SCALES[next] as (typeof SCALES)[number];
		quality.set({
			minRenderScale: low || minRenderScale,
			maxRenderScale: high || maxRenderScale,
		});
	};
	input.actions.define({ up: ['ArrowUp'], down: ['ArrowDown'], scale: ['KeyR'] });

	/** The paint that the user picked, or -1 while the list walks by itself. */
	let picked = -1;
	let row = 0;
	let painted = -1;
	/** What the menu last showed, so a menu that stands still writes nothing. */
	const shown = { width: 0, height: 0, ratio: 0, row: -1, scale: -1 };
	/** Where the list and the buttons take a press: left, top, width and height. */
	const [listBox, scaleBox] = [
		[0, 0, 0, 0],
		[0, 0, 0, 0],
	] as [number[], number[]];
	const place = (box: number[], left: number, top: number, width: number, height: number) => {
		box[0] = left;
		box[1] = top;
		box[2] = width;
		box[3] = height;
	};

	/** How far the list has scrolled in a window of a height: it keeps the mark near the middle. */
	const scrolled = (tall: number) =>
		math.clamp((row + 0.5) * ROW - tall / 2, 0, Math.max(0, rows.length * ROW - tall));

	/** The list of paints in its window. The mark lies under the picked row. */
	const layList = (left: number, top: number, wide: number, tall: number) => {
		const scroll = scrolled(tall);
		place(listBox, left, top, wide, tall);
		list.window(left, top, wide, tall);
		list.begin();
		list.panel(left + 8, top + row * ROW - scroll, wide - 16, ROW - 4, MARK, 8, 1);
		for (let k = 0; k < rows.length; k++) {
			const item = rows[k] as (typeof rows)[number];
			const y = top + k * ROW - scroll;
			if (y + ROW < top || y > top + tall) continue;
			list.panel(left + 16, y + 10, 24, 24, item.swatch, 6, 1);
			list.word(item.name, left + 50, y + 4, WHITE);
			list.word(item.finish, left + 50, y + 24, SOFT);
			list.word(item.price, left + wide - 16, y + 12, WHITE, 1);
		}
		list.end();
	};

	/** The price, which counts from one paint to the next, one figure at a time. */
	const layTotal = (left: number, right: number, top: number) => {
		const low = Math.floor(row);
		const from = rows[low]?.cost ?? 0;
		let rest = Math.round(math.lerp(from, rows[low + 1]?.cost ?? from, row - low));
		frame.word(totalWord, left, top + 10, SOFT);
		let x = right;
		for (let k = 0; rest > 0; k++) {
			if (k === 3) {
				frame.word(comma, x, top, WHITE, 1);
				x -= 5;
			}
			frame.word(figures[rest % 10] as Cell, x, top, WHITE, 1);
			rest = Math.floor(rest / 10);
			x -= 11;
		}
	};

	/** The buttons of the render scale. */
	const layScales = (left: number, top: number) => {
		frame.panel(left, top, SCALES_WIDE, SCALES_TALL, GLASS, 12, 1);
		frame.word(scaleWord, left + 12, top + 8, SOFT);
		place(scaleBox, left + 12, top + 30, buttons.length * (BUTTON + 4), 32);
		for (let k = 0; k < buttons.length; k++) {
			const at = left + 12 + k * (BUTTON + 4);
			const on = k === scale;
			frame.panel(at, top + 30, BUTTON, 32, on ? MARK : KEY, 6, on ? 1 : 0);
			frame.word(buttons[k] as Cell, at + BUTTON / 2, top + 35, WHITE, 0.5);
		}
	};

	/** Lays the menu out again for the canvas's size and the list's place. */
	const layout = (width: number, height: number) => {
		const upright = height > width;
		const gap = Math.min(width, height) < 300 ? 8 : 16;
		// The gallery's own buttons lie along the top of a large canvas.
		const inset = height > 420 ? 64 : gap;
		const wide = Math.min(upright ? 420 : 264, width - 2 * gap);
		const top = upright ? Math.round(height * 0.56) : inset;
		const tall = Math.min(height - top - gap, HEAD + SHOWN * ROW + FOOT);
		const left = upright ? Math.round((width - wide) / 2) : width - gap - wide;
		frame.begin();
		frame.panel(left, top, wide, tall, GLASS, 12, 1);
		frame.word(title, left + 16, top + 8, WHITE);
		frame.word(hint, left + wide - 16, top + 18, SOFT, 1);
		layList(left, top + HEAD, wide, tall - HEAD - FOOT);
		layTotal(left + 16, left + wide - 16, top + tall - FOOT + 6);
		// A small canvas has no room for the buttons.
		place(scaleBox, 0, 0, 0, 0);
		if (upright) layScales(left, top - SCALES_TALL - 8);
		else if (width > wide + SCALES_WIDE + 3 * gap) layScales(gap, height - gap - SCALES_TALL);
		frame.end();

		// The car stands beside the panel, or over it on an upright screen, which is narrow.
		camera.setLensShift(upright ? 0 : wide / width / 2, upright ? -0.2 : 0);
		camera.setFov(upright ? 66 : 38);
	};

	/** Gives a click to the menu: a row of the list, or a button. */
	const press = (x: number, y: number) => {
		const within = ([left = 0, top = 0, width = 0, height = 0]: readonly number[]) =>
			x >= left && x < left + width && y >= top && y < top + height;
		const [buttonsLeft = 0] = scaleBox;
		const [, listTop = 0, , listTall = 0] = listBox;
		if (within(scaleBox)) pickScale(Math.floor((x - buttonsLeft) / (BUTTON + 4)));
		if (!within(listBox)) return;
		picked = math.clamp(Math.floor((y - listTop + scrolled(listTall)) / ROW), 0, LAST);
	};
	let moved = 0;

	return {
		onUpdate(dt) {
			view.update(dt);
			stand.setRotationEuler(0, 0.6 + time.now * 0.2, 0);

			// A press that does not move is a click. A drag turns the camera.
			if (input.wasPressed('Mouse0')) moved = 0;
			moved += Math.abs(input.pointer.dragDx) + Math.abs(input.pointer.dragDy);
			if (input.wasReleased('Mouse0') && moved < 10) press(input.pointer.x, input.pointer.y);
			const step = Number(input.wasPressed('down')) - Number(input.wasPressed('up'));
			if (step !== 0) picked = math.clamp(Math.round(row) + step, 0, LAST);
			if (input.wasPressed('scale')) pickScale((scale + 1) % SCALES.length);

			row = picked < 0 ? walk(time.now) : math.damp(row, picked, 10, dt);
			if (picked >= 0 && Math.abs(row - picked) < 0.002) row = picked;
			const nearest = Math.round(row);
			if (nearest !== painted) {
				painted = nearest;
				paint.set({ color: (PAINTS[nearest] as (typeof PAINTS)[number])[2] });
			}

			const { width, height, pixelRatio } = engine.viewport;
			if (pixelRatio !== atlas.ratio) atlas.paint(pixelRatio);
			if (
				width === shown.width &&
				height === shown.height &&
				pixelRatio === shown.ratio &&
				row === shown.row &&
				scale === shown.scale
			)
				return;
			shown.width = width;
			shown.height = height;
			shown.ratio = pixelRatio;
			shown.row = row;
			shown.scale = scale;
			layout(width, height);
		},
	};
});
