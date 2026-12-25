import { afterEach, describe, expect, test } from 'bun:test';
import type { Engine, EngineOptions } from '../page/engine.ts';
import { SketchMessageRouter } from '../page/sketch-messages.ts';
import { adoptNativeSceneCanvas, NativeCanvas } from './canvas.ts';
import { createNativePageEngine } from './native-page.ts';
import type { NativeHostHooks, NativeViewInfo } from './types.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;
const PREVIOUS_DOCUMENT = GLOBALS.document;
const PREVIOUS_SKETCH = GLOBALS.Null3dSketch;

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
	if (PREVIOUS_DOCUMENT === undefined) Reflect.deleteProperty(GLOBALS, 'document');
	else GLOBALS.document = PREVIOUS_DOCUMENT;
	if (PREVIOUS_SKETCH === undefined) Reflect.deleteProperty(GLOBALS, 'Null3dSketch');
	else GLOBALS.Null3dSketch = PREVIOUS_SKETCH;
});

function startFunction(): (
	token: number,
	entry: string,
	preset: string,
	input: boolean,
) => Promise<void> {
	return GLOBALS.__null3dNativeStart as (
		token: number,
		entry: string,
		preset: string,
		input: boolean,
	) => Promise<void>;
}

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
		const stopHandlers = new Set<() => void>();
		const engine = {
			postToSketch(name: string, data?: unknown) {
				posted.push([name, data]);
			},
			onStop(handler: () => void) {
				stopHandlers.add(handler);
				return () => {
					stopHandlers.delete(handler);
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
		for (const handler of [...stopHandlers]) handler();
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
	test('starts the native sketch entry and reports ready or the failure', async () => {
		const reports: Array<[number, boolean, string | null]> = [];
		const hooks = {
			log() {},
			reportStart(token: number, ok: boolean, error: string | null) {
				reports.push([token, ok, error]);
			},
			ui: {
				sendMessage() {},
				onMessage() {
					return () => {};
				},
				observeLabelBindings() {
					return () => {};
				},
				sendLabelFrame() {},
				clearLabels() {},
			},
			view: {
				info: () => viewInfo(3, 1),
				viewToken: () => 3,
				observe() {
					return () => {};
				},
			},
		} as unknown as NativeHostHooks;
		GLOBALS.__null3dHost = hooks;
		const canvas = { fake: 'canvas' };
		GLOBALS.document = { createElement: (tag: string) => (tag === 'canvas' ? canvas : {}) };
		let seen: unknown;
		GLOBALS.Null3dSketch = {
			async createEngine(options: unknown) {
				seen = options;
				return { firstFrame: Promise.resolve() };
			},
		};
		createNativePageEngine(async () => ({}) as unknown as Engine);
		await startFunction()(5, 'sketch.js', 'low', true);
		expect(seen).toMatchObject({
			canvas,
			sketch: 'https://appassets.androidplatform.net/sketch.js',
			preset: 'low',
			input: true,
		});
		expect(reports).toEqual([[5, true, null]]);
		// An app that names no preset leaves the choice to the engine.
		await startFunction()(7, 'sketch.js', '', true);
		expect(seen).not.toHaveProperty('preset');
		reports.pop();
		GLOBALS.Null3dSketch = {
			async createEngine() {
				// JavaScriptCore leaves the message out of the stack.
				throw Object.assign(new Error('setup failed'), { stack: 'createEngine@sketch.js:1:2' });
			},
		};
		await startFunction()(6, 'other.js', '', false);
		expect(reports).toHaveLength(2);
		expect(reports[1]?.[0]).toBe(6);
		expect(reports[1]?.[1]).toBe(false);
		expect(reports[1]?.[2]).toBe('Error: setup failed\ncreateEngine@sketch.js:1:2');
	});
	test('reports an engine stop through the host hook once the native sketch is ready', async () => {
		const reports: Array<[number, boolean, string | null]> = [];
		const stops: [string | null, boolean][] = [];
		const hooks = {
			log() {},
			reportStart(token: number, ok: boolean, error: string | null) {
				reports.push([token, ok, error]);
			},
			reportSketchStopped(failure: string | null, tooHeavy: boolean) {
				stops.push([failure, tooHeavy]);
			},
			ui: {
				sendMessage() {},
				onMessage() {
					return () => {};
				},
				observeLabelBindings() {
					return () => {};
				},
				sendLabelFrame() {},
				clearLabels() {},
			},
			view: {
				info: () => viewInfo(3, 1),
				viewToken: () => 3,
				observe() {
					return () => {};
				},
			},
		} as unknown as NativeHostHooks;
		GLOBALS.__null3dHost = hooks;
		const canvas = { fake: 'canvas' };
		GLOBALS.document = { createElement: (tag: string) => (tag === 'canvas' ? canvas : {}) };
		const stopHandlers = new Set<() => void>();
		const failureHandlers = new Set<(failure: Error) => void>();
		const engine = {
			firstFrame: Promise.resolve(),
			postToSketch() {},
			onFailure(handler: (failure: Error) => void) {
				failureHandlers.add(handler);
				return () => failureHandlers.delete(handler);
			},
			onStop(handler: () => void) {
				stopHandlers.add(handler);
				return () => {
					stopHandlers.delete(handler);
				};
			},
		} as unknown as Engine;
		const wrapped = createNativePageEngine(async () => engine);
		GLOBALS.Null3dSketch = {
			async createEngine(options: unknown) {
				return wrapped(options as EngineOptions);
			},
		};
		await startFunction()(9, 'sketch.js', 'low', false);
		expect(reports).toEqual([[9, true, null]]);
		expect(stops).toEqual([]);
		for (const handler of [...stopHandlers]) handler();
		expect(stops).toEqual([[null, false]]);
		for (const handler of [...stopHandlers]) handler();
		expect(stops).toEqual([[null, false]]);
		// The next engine ends with a failure, whose text names the code.
		stopHandlers.clear();
		failureHandlers.clear();
		await startFunction()(10, 'sketch.js', 'low', false);
		const lost = Object.assign(new Error('E1302: the GPU is lost'), {
			stack: 'lose@engine.js:1:2',
		});
		for (const handler of [...failureHandlers]) handler(lost);
		for (const handler of [...stopHandlers]) handler();
		expect(stops[1]).toEqual(['Error: E1302: the GPU is lost\nlose@engine.js:1:2', false]);
		// The engine can name the cause of the same failure.
		for (const [cause, heavy] of [
			['lost', false],
			['too-heavy', true],
		] as const) {
			stopHandlers.clear();
			failureHandlers.clear();
			await startFunction()(11, 'sketch.js', 'low', false);
			const failure = Object.assign(new Error('E1302: the GPU is lost'), { gpu: { cause } });
			for (const handler of [...failureHandlers]) handler(failure);
			for (const handler of [...stopHandlers]) handler();
			expect(stops.at(-1)?.[1]).toBe(heavy);
		}
		// A failure that the engine draws on after is not the reason of a later stop.
		stopHandlers.clear();
		await startFunction()(12, 'sketch.js', 'low', false);
		for (const handler of [...failureHandlers]) handler(new Error('E1304: out of memory'));
		await Promise.resolve();
		for (const handler of [...stopHandlers]) handler();
		expect(stops).toHaveLength(5);
		expect(stops[4]).toEqual([null, false]);
	});
});
