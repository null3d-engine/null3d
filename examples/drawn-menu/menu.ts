// The menu's layout: a panel with a list of paints that scrolls, the price, and the buttons of the
// render scale. It writes the words and panels into the rows of its sheets (sheet.ts), in CSS
// pixels from the canvas's top left corner, and says what a press at a place hits.
import { math, type SketchContext } from '@null3d/engine';
import { type Cell, WordAtlas } from './atlas';
import { type Ink, Sheet } from './sheet';

/** The paints: a name, a finish, the sRGB color and the price. */
export const PAINTS = [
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
export const LAST = PAINTS.length - 1;

/** The render scales of the control: a word, and the lowest and highest scale that it allows. */
export const SCALES = [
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

/** What a press at a place hits: a paint's row, a button of the render scale, or neither. */
export interface Hit {
	paint?: number;
	scale?: number;
}

/**
 * Creates the menu on an overlay's layer, with words in a font family that has loaded. The batches
 * take their rows once, and a layout writes them again with no new allocation.
 */
export function createMenu(ctx: SketchContext, layer: number, family: string) {
	const atlas = new WordAtlas(ctx.textures, family);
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
	const frame = new Sheet(ctx, atlas, layer, 0);
	const list = new Sheet(ctx, atlas, layer, 2);
	/** The place of the list's mark in rows, and the button that is on. */
	let row = 0;
	let scale = 0;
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

	/** Lays the menu out for a canvas's size. Returns the width of the panel. */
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
		return wide;
	};

	return {
		/**
		 * Shows a place of the mark and a button, and returns the width of the panel, or 0 when
		 * nothing changed. A new device pixel ratio paints the words again.
		 */
		show(atRow: number, atScale: number): number {
			const { width, height, pixelRatio } = ctx.engine.viewport;
			if (pixelRatio !== atlas.ratio) atlas.paint(pixelRatio);
			if (
				width === shown.width &&
				height === shown.height &&
				pixelRatio === shown.ratio &&
				atRow === shown.row &&
				atScale === shown.scale
			)
				return 0;
			shown.width = width;
			shown.height = height;
			shown.ratio = pixelRatio;
			row = shown.row = atRow;
			scale = shown.scale = atScale;
			return layout(width, height);
		},
		/** Says what a press at a place hits. */
		hit(x: number, y: number): Hit {
			const within = ([left = 0, top = 0, width = 0, height = 0]: readonly number[]) =>
				x >= left && x < left + width && y >= top && y < top + height;
			const [buttonsLeft = 0] = scaleBox;
			const [, listTop = 0, , listTall = 0] = listBox;
			if (within(scaleBox)) return { scale: Math.floor((x - buttonsLeft) / (BUTTON + 4)) };
			if (!within(listBox)) return {};
			const at = Math.floor((y - listTop + scrolled(listTall)) / ROW);
			return { paint: math.clamp(at, 0, LAST) };
		},
	};
}
