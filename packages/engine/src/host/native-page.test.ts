import { afterEach, describe, expect, test } from 'bun:test';
import type { Engine, EngineOptions } from '../page/engine.ts';
import { SketchMessageRouter } from '../page/sketch-messages.ts';
import { adoptNativeSceneCanvas, NativeCanvas } from './canvas.ts';
import { createNativePageEngine } from './native-page.ts';
import type { NativeHostHooks, NativeViewInfo } from './types.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
});

function viewInfo(viewToken: number, serial: number): NativeViewInfo {
	return {
		serial,
		viewToken,
		width: 800,
		height: 600,
		pixelRatio: 2,
		insets: { top: 0, right: 0, bottom: 0, left: 0 },
		orientation: 'landscape',
		visible: viewToken > 0,
		focused: viewToken > 0,
	};
}

describe('createNativePageEngine', () => {
	test('taps early sketch messages and queues and flushes native messages across attaches', async () => {
		const sent: [string, string][] = [];
		const uiHandlers = new Set<(name: string, json: string) => void>();
		const viewHandlers = new Set<(info: NativeViewInfo) => void>();
		let current = viewInfo(11, 1);
		const hooks = {
			log() {},
			ui: {
				sendMessage(name: string, json: string) {
					sent.push([name, json]);
				},
				onMessage(handler: (name: string, json: string) => void) {
					uiHandlers.add(handler);
					return () => uiHandlers.delete(handler);
				},
				observeLabelBindings() {
					return () => {};
				},
				sendLabelFrame() {},
				clearLabels() {},
			},
			view: {
				info: () => current,
				viewToken: () => current.viewToken,
				observe(_token: number, handler: (info: NativeViewInfo) => void) {
					viewHandlers.add(handler);
					return () => viewHandlers.delete(handler);
				},
			},
		} as unknown as NativeHostHooks;
		GLOBALS.__null3dHost = hooks;
		const canvas = new NativeCanvas(() => hooks);
		const posted: [string, unknown][] = [];
		let stopEngine: (() => void) | undefined;
		const engine = {
			postToSketch(name: string, data?: unknown) {
				posted.push([name, data]);
			},
			onStop(handler: () => void) {
				stopEngine = handler;
				return () => {
					stopEngine = undefined;
				};
			},
		} as unknown as Engine;
		let resolveEngine: (() => void) | undefined;
		const router = new SketchMessageRouter();
		const createEngine = (options: EngineOptions): Promise<Engine> => {
			adoptNativeSceneCanvas(options.canvas as unknown as NativeCanvas, 101);
			// This runs during sketch setup, after the wrapper registered the tap.
			router.deliver('early', { n: 1 });
			return new Promise<Engine>((resolve) => {
				resolveEngine = () => resolve(engine);
			});
		};
		const wrapped = createNativePageEngine(createEngine);
		// Native messages before the engine entry starts wait for the already attached view.
		for (const handler of uiHandlers) handler('prestart', '{"p":0}');
		const pending = wrapped({ canvas } as unknown as EngineOptions);
		expect(sent).toEqual([['early', '{"n":1}']]);
		for (const handler of uiHandlers) handler('queued', '{"n":2}');
		resolveEngine?.();
		await pending;
		expect(posted).toEqual([
			['prestart', { p: 0 }],
			['queued', { n: 2 }],
		]);
		for (const handler of uiHandlers) handler('live', '3');
		expect(posted.at(-1)).toEqual(['live', 3]);
		// A detach clears the view token and drops late native messages; a new view attaches again.
		current = viewInfo(0, 2);
		for (const handler of viewHandlers) handler(current);
		for (const handler of uiHandlers) handler('late', '4');
		expect(posted.at(-1)).toEqual(['live', 3]);
		current = viewInfo(12, 3);
		for (const handler of viewHandlers) handler(current);
		for (const handler of uiHandlers) handler('after', '5');
		expect(posted.at(-1)).toEqual(['after', 5]);
		// Stopping the engine stops the sketch tap and drops later native messages.
		stopEngine?.();
		router.deliver('after-stop', { n: 7 });
		for (const handler of uiHandlers) handler('native-after-stop', '8');
		expect(sent).toEqual([['early', '{"n":1}']]);
		expect(posted.at(-1)).toEqual(['after', 5]);
	});

	test('stops the bridge and clears the observer when engine creation fails', async () => {
		const sent: [string, string][] = [];
		const uiHandlers = new Set<(name: string, json: string) => void>();
		const current = viewInfo(7, 1);
		const hooks = {
			log() {},
			ui: {
				sendMessage(name: string, json: string) {
					sent.push([name, json]);
				},
				onMessage(handler: (name: string, json: string) => void) {
					uiHandlers.add(handler);
					return () => uiHandlers.delete(handler);
				},
				observeLabelBindings() {
					return () => {};
				},
				sendLabelFrame() {},
				clearLabels() {},
			},
			view: {
				info: () => current,
				viewToken: () => current.viewToken,
				observe() {
					return () => {};
				},
			},
		} as unknown as NativeHostHooks;
		GLOBALS.__null3dHost = hooks;
		const canvas = new NativeCanvas(() => hooks);
		const wrapped = createNativePageEngine(async (options) => {
			adoptNativeSceneCanvas(options.canvas as unknown as NativeCanvas, 102);
			throw new Error('setup failed');
		});
		await expect(wrapped({ canvas } as unknown as EngineOptions)).rejects.toThrow(/setup failed/);
		expect(sent).toEqual([]);
		// A fresh engine creation can register the tap again after a failed start.
		const secondCanvas = new NativeCanvas(() => hooks);
		const retry = createNativePageEngine(async (options) => {
			adoptNativeSceneCanvas(options.canvas as unknown as NativeCanvas, 103);
			new SketchMessageRouter().deliver('after-failure', { n: 6 });
			return { postToSketch() {} } as unknown as Engine;
		});
		await retry({ canvas: secondCanvas } as unknown as EngineOptions);
		expect(sent.at(-1)).toEqual(['after-failure', '{"n":6}']);
	});
});
