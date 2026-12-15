import { afterEach, describe, expect, test } from 'bun:test';
import { adoptNativeSceneCanvas, NativeCanvas } from '../canvas.ts';
import type { HostCanvasLike, NativeHostHooks, NativeViewInfo } from '../types.ts';
import { createNativeViewService } from './view.native.ts';
import { createWebViewService } from './view.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
});

let nextSceneToken = 1_000_001;

function nativeSceneCanvas(token?: number): HostCanvasLike {
	if (token !== undefined && token >= nextSceneToken) nextSceneToken = token + 1;
	const canvas = new NativeCanvas(() => ({}) as NativeHostHooks);
	adoptNativeSceneCanvas(canvas, token ?? nextSceneToken++);
	return canvas;
}

function fakeCanvas(width = 320, height = 180, hostToken?: number): HostCanvasLike {
	return {
		...(hostToken === undefined ? {} : { hostToken }),
		width,
		height,
		style: {},
		clientWidth: width,
		clientHeight: height,
		isConnected: true,
		getContext() {
			return null;
		},
		getBoundingClientRect() {
			return {
				x: 0,
				y: 0,
				width,
				height,
				top: 0,
				right: width,
				bottom: height,
				left: 0,
			};
		},
		addEventListener() {},
		removeEventListener() {},
		setAttribute() {},
		removeAttribute() {},
		getAttribute() {
			return null;
		},
		remove() {},
	};
}

function withGlobals<T>(values: Record<string, unknown>, run: () => T): T {
	const saved = new Map<string, PropertyDescriptor | undefined>();
	for (const name of Object.keys(values))
		saved.set(name, Object.getOwnPropertyDescriptor(GLOBALS, name));
	for (const [name, value] of Object.entries(values)) {
		Object.defineProperty(GLOBALS, name, {
			value,
			writable: true,
			configurable: true,
			enumerable: true,
		});
	}
	try {
		return run();
	} finally {
		for (const [name, descriptor] of saved) {
			if (descriptor === undefined) Reflect.deleteProperty(GLOBALS, name);
			else Object.defineProperty(GLOBALS, name, descriptor);
		}
	}
}

describe('web view service', () => {
	test('computes metrics, emits the current snapshot immediately and updates on changes', () => {
		let resize: (() => void) | undefined;
		let visibility: (() => void) | undefined;
		const canvas = fakeCanvas(320, 180);
		let width = 320;
		canvas.getBoundingClientRect = () => ({
			x: 0,
			y: 0,
			width,
			height: 180,
			top: 0,
			right: width,
			bottom: 180,
			left: 0,
		});
		const doc = {
			hidden: false,
			visibilityState: 'visible',
			hasFocus: () => true,
			addEventListener(type: string, listener: () => void) {
				if (type === 'visibilitychange') visibility = listener;
			},
			removeEventListener() {},
		};
		const win = {
			innerWidth: 320,
			innerHeight: 180,
			addEventListener(type: string, listener: () => void) {
				if (type === 'resize') resize = listener;
			},
			removeEventListener() {},
		};
		withGlobals(
			{
				devicePixelRatio: 2,
				document: doc,
				window: win,
				ResizeObserver: undefined,
			},
			() => {
				const view = createWebViewService();
				expect(view.viewToken()).toBe(0);
				const seen: ReturnType<typeof view.info>[] = [];
				const unsubscribe = view.observe(canvas, (info) => seen.push(info));
				expect(seen).toHaveLength(1);
				expect(seen[0]).toMatchObject({
					serial: 1,
					viewToken: 0,
					width: 320,
					height: 180,
					pixelRatio: 2,
					orientation: 'landscape',
					visible: true,
					focused: true,
				});
				expect(view.info(canvas)).toMatchObject({ width: 320, height: 180, serial: 1 });
				width = 400;
				doc.hidden = true;
				doc.visibilityState = 'hidden';
				resize?.();
				expect(seen).toHaveLength(2);
				expect(seen[1]).toMatchObject({ width: 400, visible: false, serial: 2 });
				visibility?.();
				expect(seen).toHaveLength(2);
				unsubscribe();
			},
		);
	});

	test('returns a neutral detached view when there is no canvas', () => {
		withGlobals({ document: undefined, window: undefined, devicePixelRatio: 1 }, () => {
			const view = createWebViewService();
			expect(view.info()).toMatchObject({
				width: 0,
				height: 0,
				visible: false,
				focused: false,
				viewToken: 0,
			});
		});
	});
});

describe('native view service', () => {
	const info: NativeViewInfo = {
		serial: 7,
		viewToken: 11,
		width: 400,
		height: 200,
		pixelRatio: 3,
		insets: { top: 10, right: 0, bottom: 20, left: 0 },
		orientation: 'landscape',
		visible: true,
		focused: true,
	};

	test('maps hook metrics and view tokens and emits the current snapshot on subscribe', () => {
		let emit: ((next: NativeViewInfo) => void) | undefined;
		let unsubscribed = false;
		const hooks: NativeHostHooks = {
			view: {
				info: () => info,
				viewToken: () => info.viewToken,
				observe(_token: number, handler: (info: NativeViewInfo) => void) {
					emit = handler;
					handler(info);
					return () => {
						unsubscribed = true;
					};
				},
			},
		} as unknown as NativeHostHooks;
		GLOBALS.__null3dHost = hooks;
		const view = createNativeViewService();
		const canvas = nativeSceneCanvas();
		expect(view.info(canvas)).toMatchObject({
			serial: 7,
			viewToken: 11,
			width: 400,
			height: 200,
			pixelRatio: 3,
			insets: { top: 10, bottom: 20 },
			orientation: 'landscape',
		});
		expect(view.info()).toMatchObject({ viewToken: 11 });
		expect(view.viewToken(canvas)).toBe(11);
		const seen: unknown[] = [];
		const off = view.observe(canvas, (next) => seen.push(next));
		expect(seen).toHaveLength(1);
		emit?.({ ...info, serial: 8, viewToken: 12 });
		expect(seen).toHaveLength(2);
		expect(seen[1]).toMatchObject({ serial: 8, viewToken: 12 });
		off();
		expect(unsubscribed).toBe(true);
	});

	test('reports the neutral view when the hook group is absent', () => {
		GLOBALS.__null3dHost = {} as unknown as NativeHostHooks;
		const view = createNativeViewService();
		expect(view.info(nativeSceneCanvas())).toMatchObject({
			width: 0,
			height: 0,
			viewToken: 0,
			visible: false,
		});
		expect(view.viewToken()).toBe(0);
		const seen: unknown[] = [];
		const off = view.observe(nativeSceneCanvas(), (next) => seen.push(next));
		expect(seen).toHaveLength(1);
		expect(seen[0]).toMatchObject({ viewToken: 0, visible: false });
		off();
	});
});

describe('view service edge cases', () => {
	test('notices a device pixel ratio change without a resize', () => {
		const canvas = fakeCanvas(200, 100);
		let ratioEvent: (() => void) | undefined;
		const queries: string[] = [];
		const doc = {
			hidden: false,
			visibilityState: 'visible',
			hasFocus: () => true,
			addEventListener() {},
			removeEventListener() {},
		};
		const win = {
			innerWidth: 200,
			innerHeight: 100,
			addEventListener() {},
			removeEventListener() {},
		};
		const matchMedia = function (this: unknown, query: string) {
			expect(this).toBe(globalThis);
			queries.push(query);
			return {
				addEventListener(type: string, listener: () => void) {
					if (type === 'change') ratioEvent = listener;
				},
				removeEventListener(type: string, listener: () => void) {
					if (type === 'change' && ratioEvent === listener) ratioEvent = undefined;
				},
			};
		};
		withGlobals(
			{
				devicePixelRatio: 2,
				document: doc,
				window: win,
				ResizeObserver: undefined,
				matchMedia,
			},
			() => {
				const view = createWebViewService();
				const seen: ReturnType<typeof view.info>[] = [];
				const off = view.observe(canvas, (info) => seen.push(info));
				expect(seen).toHaveLength(1);
				expect(seen[0]?.pixelRatio).toBe(2);
				GLOBALS.devicePixelRatio = 3;
				ratioEvent?.();
				expect(seen).toHaveLength(2);
				expect(seen[1]?.pixelRatio).toBe(3);
				expect(queries[0]).toBe('(resolution: 2dppx)');
				expect(queries.at(-1)).toBe('(resolution: 3dppx)');
				off();
				expect(ratioEvent).toBeUndefined();
				GLOBALS.devicePixelRatio = 0;
				const invalid: ReturnType<typeof view.info>[] = [];
				const offInvalid = view.observe(canvas, (info) => invalid.push(info));
				expect(invalid[0]?.pixelRatio).toBe(1);
				expect(queries.at(-1)).toBe('(resolution: 1dppx)');
				offInvalid();
			},
		);
	});

	test('rejects non-scene native canvases and clamps the pixel ratio', () => {
		const sample: NativeViewInfo = {
			serial: 7,
			viewToken: 11,
			width: 400,
			height: 200,
			pixelRatio: 0,
			insets: { top: 10, right: 0, bottom: 20, left: 0 },
			orientation: 'landscape',
			visible: true,
			focused: true,
		};
		GLOBALS.__null3dHost = {
			view: {
				info: () => sample,
				viewToken: () => sample.viewToken,
				observe: () => () => {},
			},
		} as unknown as NativeHostHooks;
		const view = createNativeViewService();
		const scene = nativeSceneCanvas();
		expect(view.info(scene).pixelRatio).toBe(1);
		expect(view.info().pixelRatio).toBe(1);
		expect(view.viewToken(scene)).toBe(sample.viewToken);
		expect(() => view.info(new NativeCanvas(() => ({}) as NativeHostHooks))).toThrow(
			/scene canvas/,
		);
		expect(() => view.info(fakeCanvas(10, 10, 2))).toThrow(/scene canvas/);
		expect(() => view.info(fakeCanvas(10, 10))).toThrow(/scene canvas/);
		expect(() => view.viewToken(fakeCanvas(10, 10, 2))).toThrow(/scene canvas/);
		expect(() => view.observe(fakeCanvas(10, 10, 2), () => {})).toThrow(/scene canvas/);
	});
});
