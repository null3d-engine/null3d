// The 2D canvas host service, web side. Offscreen canvases, their 2D contexts and the capability
// probes that the page runs reach the browser's canvas API at call time.

/** The options of a 2D canvas context. */
export interface Canvas2dOptions {
	/** True when the page reads the canvas often, so the browser keeps its pixels in software. */
	willReadFrequently?: boolean;
}

/** An offscreen canvas and its 2D context. */
export interface Canvas2d {
	readonly canvas: OffscreenCanvas;
	readonly context: OffscreenCanvasRenderingContext2D;
}

interface CanvasGlobals {
	readonly OffscreenCanvas?: new (width: number, height: number) => OffscreenCanvas;
	readonly HTMLCanvasElement?: { readonly prototype: object };
	readonly document?: { createElement?(tag: string): unknown };
}

function globals(): CanvasGlobals {
	return globalThis as unknown as CanvasGlobals;
}

/** Makes an offscreen canvas and its 2D context. */
export function create2dCanvas(
	width: number,
	height: number,
	options: Canvas2dOptions = {},
): Canvas2d {
	const Canvas = globals().OffscreenCanvas;
	if (typeof Canvas !== 'function') throw new Error('null3D: this context has no 2D canvas.');
	const canvas = new Canvas(width, height);
	const context = canvas.getContext('2d', options) as OffscreenCanvasRenderingContext2D | null;
	if (!context) throw new Error('null3D: the canvas has no 2D context.');
	return { canvas, context };
}

/** Makes a blank offscreen canvas, for the GPU capability probes. */
export function createOffscreenCanvas(width: number, height: number): OffscreenCanvas {
	const Canvas = globals().OffscreenCanvas;
	if (typeof Canvas !== 'function') throw new Error('null3D: this context has no OffscreenCanvas.');
	return new Canvas(width, height);
}

/** True when the browser has OffscreenCanvas. */
export function offscreenCanvasAvailable(): boolean {
	return typeof globals().OffscreenCanvas === 'function';
}

/** True when an HTML canvas can hand its drawing to an offscreen canvas. */
export function transferControlToOffscreenAvailable(): boolean {
	const HtmlCanvas = globals().HTMLCanvasElement as unknown;
	if (typeof HtmlCanvas !== 'function') return false;
	return 'transferControlToOffscreen' in (HtmlCanvas as { readonly prototype: object }).prototype;
}

/** A canvas for the WebGL2 capability probe: an offscreen one where offered, else a document one. */
export function createProbeCanvas(): OffscreenCanvas | HTMLCanvasElement {
	const Canvas = globals().OffscreenCanvas;
	if (typeof Canvas === 'function') return new Canvas(1, 1);
	const doc = globals().document;
	if (typeof doc?.createElement !== 'function')
		throw new Error('null3D: this context cannot create a canvas.');
	return doc.createElement('canvas') as HTMLCanvasElement;
}
