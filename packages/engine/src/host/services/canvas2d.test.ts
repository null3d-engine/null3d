import { afterEach, describe, expect, test } from 'bun:test';
import {
	create2dCanvas as createNative2dCanvas,
	createOffscreenCanvas as createNativeOffscreenCanvas,
	createProbeCanvas as createNativeProbeCanvas,
	offscreenCanvasAvailable as nativeOffscreenCanvasAvailable,
	transferControlToOffscreenAvailable as nativeTransferControlToOffscreenAvailable,
} from './canvas2d.native.ts';
import {
	create2dCanvas,
	createOffscreenCanvas,
	createProbeCanvas,
	offscreenCanvasAvailable,
	transferControlToOffscreenAvailable,
} from './canvas2d.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const NAMES = ['OffscreenCanvas', 'HTMLCanvasElement', 'document'] as const;
const SAVED = new Map<string, PropertyDescriptor | undefined>();

afterEach(() => {
	for (const name of NAMES) {
		const previous = SAVED.get(name);
		if (previous === undefined) Reflect.deleteProperty(GLOBALS, name);
		else Object.defineProperty(GLOBALS, name, previous);
	}
	SAVED.clear();
});

function define(name: (typeof NAMES)[number], value: unknown): void {
	if (!SAVED.has(name)) SAVED.set(name, Object.getOwnPropertyDescriptor(GLOBALS, name));
	Object.defineProperty(GLOBALS, name, { value, writable: true, configurable: true });
}

describe('the 2D canvas host service', () => {
	test('makes offscreen 2D canvases and probes the canvas capabilities on the web side', () => {
		const context = { kind: '2d' };
		const calls: unknown[] = [];
		class FakeOffscreenCanvas {
			constructor(
				readonly width: number,
				readonly height: number,
			) {}
			getContext(id: string, options?: unknown) {
				calls.push([id, options]);
				return id === '2d' ? context : null;
			}
		}
		define('OffscreenCanvas', FakeOffscreenCanvas);
		class FakeHtmlCanvasElement {}
		(
			FakeHtmlCanvasElement.prototype as unknown as Record<string, unknown>
		).transferControlToOffscreen = () => ({});
		define('HTMLCanvasElement', FakeHtmlCanvasElement);
		define('document', { createElement: () => ({ kind: 'element' }) });
		const made = create2dCanvas(4, 2, { willReadFrequently: true });
		expect(made.canvas.width).toBe(4);
		expect(made.canvas.height).toBe(2);
		expect(made.context).toBe(context as unknown as OffscreenCanvasRenderingContext2D);
		expect(calls).toEqual([['2d', { willReadFrequently: true }]]);
		expect(offscreenCanvasAvailable()).toBe(true);
		expect(createOffscreenCanvas(3, 1).width).toBe(3);
		expect(transferControlToOffscreenAvailable()).toBe(true);
		expect(createProbeCanvas()).toBeInstanceOf(FakeOffscreenCanvas);

		define('OffscreenCanvas', undefined);
		define('HTMLCanvasElement', undefined);
		expect(offscreenCanvasAvailable()).toBe(false);
		expect(transferControlToOffscreenAvailable()).toBe(false);
		expect(createProbeCanvas() as unknown).toEqual({ kind: 'element' });

		class MissingContext {
			constructor(
				readonly width: number,
				readonly height: number,
			) {}
			getContext() {
				return null;
			}
		}
		define('OffscreenCanvas', MissingContext);
		expect(() => create2dCanvas(1, 1)).toThrow(/no 2D context/);
	});

	test('reports no 2D canvas on the native side', () => {
		expect(nativeOffscreenCanvasAvailable()).toBe(false);
		expect(nativeTransferControlToOffscreenAvailable()).toBe(false);
		expect(() => createNative2dCanvas(1, 1)).toThrow(/not available/);
		expect(() => createNativeOffscreenCanvas()).toThrow(
			'null3D: OffscreenCanvas is not available on the native host.',
		);
		expect(() => createNativeProbeCanvas()).toThrow(
			'null3D: WebGL2 is not available on the native host.',
		);
	});
});
