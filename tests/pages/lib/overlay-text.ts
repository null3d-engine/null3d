// The text of the overlay's sharpness test, which the sketch draws and the page paints again with
// the same call, as the browser's own picture of it (tests/pages/overlay-text.ts).

/** The panel's sides in CSS pixels, and its left and top edges on the canvas. */
export const PANEL = { left: 12, top: 12, width: 256, height: 120 } as const;
/** The side of the white square in the panel's top right corner. */
export const WHITE_SQUARE = 16;
/** The panel's color, which the picture shows where no letter lies. */
export const GROUND = '#14202e';

const LINES: readonly [size: number, text: string][] = [
	[12, 'Text of 12 pixels: 0123456789'],
	[16, 'Text of 16 pixels: 0123'],
	[24, 'Text of 24 pixels'],
];

/** Paints the panel's text at a pixel ratio, on `ground` or on nothing. */
export function paintText(
	context: OffscreenCanvasRenderingContext2D,
	ratio: number,
	ground?: string,
): void {
	const { width, height } = PANEL;
	context.setTransform(ratio, 0, 0, ratio, 0, 0);
	if (ground) {
		context.fillStyle = ground;
		context.fillRect(0, 0, width, height);
	}
	context.fillStyle = '#ffffff';
	context.fillRect(width - WHITE_SQUARE, 0, WHITE_SQUARE, WHITE_SQUARE);
	let top = 14;
	for (const [size, text] of LINES) {
		context.font = `${size}px sans-serif`;
		context.fillText(text, 10, top + size);
		top += size + 12;
	}
}
