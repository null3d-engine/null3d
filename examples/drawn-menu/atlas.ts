// The words of the menu, painted once on an OffscreenCanvas at the canvas's own pixels. Each word
// gets a cell, and a quad of the cell's size shows it: with its corner on a pixel of the canvas,
// every texel lies on one pixel, and the text looks as the browser painted it.
import type { SketchContext, Texture } from '@null3d/engine';

/** The atlas's sides in texels, which hold the menu's words at three texels for each CSS pixel. */
const [WIDTH, HEIGHT] = [1024, 1024];
/** Texels around each word, for the parts of a letter that stand outside its advance. */
const PAD = 2;

/** A word's place in the atlas, in texels. */
export interface Cell {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** Loads the menu's font. A sketch on a worker has the worker's own fonts, and no document. */
export async function loadFont(family: string, url: URL): Promise<void> {
	const font = await new FontFace(family, `url(${url.href})`).load();
	const scope = globalThis as { fonts?: FontFaceSet; document?: Document };
	(scope.fonts ?? scope.document?.fonts)?.add(font);
}

export class WordAtlas {
	readonly texture: Texture;
	/** The texels for each CSS pixel, or 0 before the first painting. */
	ratio = 0;
	private readonly context: OffscreenCanvasRenderingContext2D;
	private readonly words: { size: number; word: string; cell: Cell }[] = [];

	constructor(
		textures: SketchContext['textures'],
		private readonly family: string,
	) {
		const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
		const context = canvas.getContext('2d');
		if (!context) throw new Error('the atlas needs a 2D canvas');
		this.context = context;
		this.texture = textures.fromCanvas(canvas, { mipmaps: false, filter: 'nearest' });
	}

	/** Adds a word of a size in CSS pixels, and returns the cell that each painting fills in. */
	add(size: number, word: string): Cell {
		const cell = { left: 0, top: 0, width: 0, height: 0 };
		this.words.push({ size, word, cell });
		return cell;
	}

	/** Paints every word again for a pixel ratio. */
	paint(ratio: number): void {
		this.ratio = ratio;
		const { context } = this;
		context.clearRect(0, 0, WIDTH, HEIGHT);
		context.fillStyle = '#ffffff';
		context.textBaseline = 'alphabetic';
		let [left, top, row] = [0, 0, 0];
		for (const { size, word, cell } of this.words) {
			context.font = `${size * ratio}px "${this.family}"`;
			const width = Math.ceil(context.measureText(word).width) + 2 * PAD;
			const height = Math.ceil(size * ratio * 1.3);
			if (left + width > WIDTH) {
				left = 0;
				top += row;
				row = 0;
			}
			context.fillText(word, left + PAD, top + Math.round(size * ratio));
			Object.assign(cell, { left, top, width, height });
			left += width;
			row = Math.max(row, height);
		}
		if (top + row > HEIGHT) throw new Error(`the atlas is too small for a ratio of ${ratio}`);
		this.texture.refresh();
	}
}
