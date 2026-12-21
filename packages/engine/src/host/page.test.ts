import { afterEach, describe, expect, it } from 'bun:test';
import {
	GIVEN_BYTES_READ,
	type GivenBytesScope,
	readGivenBytes,
} from '../../../../tests/lib/given-bytes';
import { startHelperWorkers, stopHelperWorkers } from '../shared/helper-workers.ts';
import { runTask } from '../shared/run-task.native.ts';
import { jobAsker, setJobTasks } from '../shared/task-host.ts';
import { compileWasm } from '../shared/wasm';
import type { TaskRequest } from '../workers/tasks.ts';
import { installNativePageScope, type NativePageScopeOptions } from './page.ts';
import { createBlob } from './services/blob.native.ts';
import { createOwnedBlob } from './services/owned-blob.native.ts';
import { adoptSceneCanvas } from './services/scene-canvas.native.ts';
import { watchTasks } from './task-watch.ts';
import type {
	HostCanvasLike,
	NativeDeviceFacts,
	NativeHostHooks,
	NativeViewInfo,
} from './types.ts';
import { installWorkerScope } from './worker.ts';

const FACTS: NativeDeviceFacts = {
	userAgent: 'null3D-test/1',
	hardwareConcurrency: 4,
	deviceMemory: 8,
	devicePixelRatio: 2,
	screenWidth: 800,
	screenHeight: 600,
	locationHref: 'https://appassets.androidplatform.net/sketch.js?preset=low',
	crossOriginIsolated: true,
	pointerCoarse: true,
	prefersReducedMotion: true,
	colorScheme: 'dark',
};

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
});

function install(
	options: Omit<NativePageScopeOptions, 'target'> = {},
	target: Record<string, unknown> = {},
	workerContext = false,
	overrides: Record<string, unknown> = {},
) {
	const calls: string[] = [];
	const workerPosts: [number, unknown, unknown][] = [];
	const timers: [number, () => void][] = [];
	const logs: [string, string][] = [];
	let workerMessage: ((data: unknown) => void) | undefined;
	let workerHandler: ((data: unknown) => void) | undefined;
	const workerIncoming: unknown[] = [];
	const hooks: NativeHostHooks = {
		now: () => 1234.5,
		requestFrame: () => 7,
		cancelFrame: () => {},
		setTimeout(callback, delay) {
			timers.push([delay, callback]);
			return 9;
		},
		clearTimeout: () => {},
		setInterval: () => 10,
		clearInterval: () => {},
		queueMicrotask: (callback) => callback(),
		log(level, message) {
			logs.push([level, message]);
		},
		readAsset(path) {
			calls.push(`asset:${path}`);
			return new TextEncoder().encode('{"a":1}').buffer as ArrayBuffer;
		},
		readAssetRange: () => new ArrayBuffer(0),
		utf8Encode: (text) => new TextEncoder().encode(text ?? '').buffer as ArrayBuffer,
		utf8Decode: (bytes, fatal) =>
			new TextDecoder('utf-8', { fatal: fatal === true }).decode(new Uint8Array(bytes)),
		deviceFacts: () => FACTS,
		async decodeImage(bytes, options) {
			calls.push(`decode:${bytes.byteLength}:${JSON.stringify(options)}`);
			return {
				width: 1,
				height: 1,
				format: 'rgba8-srgb',
				pixels: new Uint8ClampedArray([1, 2, 3, 4]).buffer as ArrayBuffer,
			};
		},
		startWorker(key, onMessage) {
			calls.push(`worker:${key}`);
			workerMessage = onMessage;
			return 11;
		},
		postToWorker(id, data) {
			workerPosts.push([id, data, undefined]);
		},
		terminateWorker(id) {
			calls.push(`terminate:${id}`);
		},
		postToMain(data) {
			workerIncoming.push(data);
		},
		setWorkerMessageHandler(handler) {
			workerHandler = handler;
		},
		createCanvasContext() {
			calls.push('context');
			return {
				resize(width, height) {
					calls.push(`resize:${width}x${height}`);
				},
				configure(configuration) {
					calls.push(`configure:${String((configuration as { format?: unknown }).format)}`);
				},
				unconfigure() {
					calls.push('unconfigure');
				},
				getCurrentTexture: () => ({ texture: true }),
				getConfiguration: () => ({
					device: {},
					format: 'bgra8unorm',
					alphaMode: 'opaque',
				}),
			};
		},
	};
	if (workerContext) delete hooks.startWorker;
	const merged = { ...hooks, ...overrides } as NativeHostHooks;
	GLOBALS.__null3dHost = merged;
	const host = installNativePageScope({ target, ...options });
	return {
		target,
		host,
		hooks: merged,
		calls,
		logs,
		workerPosts,
		workerIncoming,
		timers,
		workerMessage: () => workerMessage,
		workerHandler: () => workerHandler,
	};
}

describe('native page bootstrap', () => {
	it('installs URL, location, clocks, logging and device facts', () => {
		const { target, logs, timers } = install();
		const HostURL = target.URL as typeof URL;
		const parsed = new HostURL('a b', 'https://example.com/dir/page');
		expect(parsed.href).toBe('https://example.com/dir/a%20b');
		const params = new (target.URLSearchParams as typeof URLSearchParams)('?a=1&b=two');
		expect(params.get('b')).toBe('two');
		const location = target.location as { href: string; origin: string; search: string };
		expect(location.href).toBe(FACTS.locationHref);
		expect(location.origin).toBe('https://appassets.androidplatform.net');
		expect(location.search).toBe('?preset=low');
		expect(target.origin).toBe('https://appassets.androidplatform.net');
		expect((target.performance as { now(): number }).now()).toBe(1234.5);
		expect(typeof (target.performance as { timeOrigin: number }).timeOrigin).toBe('number');
		const timer = target.setTimeout as (callback: () => void, timeout?: number) => number;
		expect(timer(() => {}, 25)).toBe(9);
		expect(timers[0]?.[0]).toBe(25);
		(target.console as { warn(...args: unknown[]): void }).warn('careful', 2);
		expect(logs).toEqual([['warn', 'careful 2']]);
		expect((target.navigator as { hardwareConcurrency: number }).hardwareConcurrency).toBe(4);
		expect((target.screen as { width: number }).width).toBe(800);
		expect(target.devicePixelRatio).toBe(2);
		expect(target.crossOriginIsolated).toBe(true);
		expect(
			(target.matchMedia as (query: string) => { matches: boolean })('(pointer: coarse)').matches,
		).toBe(true);
	});

	it('maps JavaScriptCore stack lines in direct host log calls', () => {
		const { hooks, logs } = install();
		const map = JSON.stringify({ sources: ['src/a.ts'], mappings: 'AAAA' });
		const read = hooks.readAsset.bind(hooks);
		hooks.readAsset = (path) =>
			path === 'sketch.js.map' ? (new TextEncoder().encode(map).buffer as ArrayBuffer) : read(path);
		hooks.log('error', 'boom at sketch.js:1:1');
		expect(logs).toEqual([['error', 'boom at src/a.ts:1:1']]);
	});

	it('installs fetch, text, clone, base64 and image helpers over the host', async () => {
		const { target, calls } = install();
		const response = await (
			target.fetch as (input: string) => Promise<{
				ok: boolean;
				headers: { get(name: string): string | null };
				json(): Promise<unknown>;
			}>
		)('https://appassets.androidplatform.net/app/data.json');
		expect(calls).toContain('asset:app/data.json');
		expect(response.ok).toBe(true);
		expect(response.headers.get('content-type')).toBe('application/json');
		expect(await response.json()).toEqual({ a: 1 });

		const BlobClass = target.Blob as new (
			parts: unknown[],
			options?: { type?: string },
		) => { text(): Promise<string>; type: string };
		const blob = new BlobClass(['hello'], { type: 'text/plain' });
		expect(await blob.text()).toBe('hello');
		expect(blob.type).toBe('text/plain');

		const encoder = new (target.TextEncoder as new () => { encode(text: string): Uint8Array })();
		const decoder = new (target.TextDecoder as new () => { decode(bytes: Uint8Array): string })();
		expect(decoder.decode(encoder.encode('creek'))).toBe('creek');
		expect((target.btoa as (text: string) => string)('hi')).toBe('aGk=');
		expect((target.atob as (text: string) => string)('aGk=')).toBe('hi');
		const cloned = (target.structuredClone as (value: unknown) => { bytes: Uint8Array })({
			bytes: new Uint8Array([5, 6]),
		});
		expect([...cloned.bytes]).toEqual([5, 6]);

		const ImageDataClass = target.ImageData as new (
			data: Uint8ClampedArray,
			width: number,
			height: number,
		) => { width: number; data: Uint8ClampedArray };
		const pixels = new Uint8ClampedArray([10, 20, 30, 255]);
		const image = await (
			target.createImageBitmap as (
				source: unknown,
				options?: unknown,
			) => Promise<{ width: number; data: Uint8ClampedArray }>
		)(new ImageDataClass(pixels, 1, 1), { resizeWidth: 1, resizeHeight: 1 });
		expect(calls.some((call) => call.startsWith('decode:'))).toBe(false);
		expect(image.width).toBe(1);
		expect([...image.data]).toEqual([10, 20, 30, 255]);
		const blobImage = await (
			target.createImageBitmap as (
				source: unknown,
				options?: unknown,
			) => Promise<{ width: number; data: Uint8ClampedArray }>
		)(new BlobClass([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }), {
			colorSpaceConversion: 'none',
		});
		expect(calls).toContain('decode:4:{"colorSpaceConversion":"none"}');
		expect(blobImage.width).toBe(1);
		expect([...blobImage.data]).toEqual([1, 2, 3, 4]);

		const controller = new (
			target.AbortController as new () => {
				signal: { aborted: boolean };
				abort(): void;
			}
		)();
		controller.abort();
		expect(controller.signal.aborted).toBe(true);
	});

	it('follows native lifecycle events in document visibility', () => {
		let handler: ((event: string) => void) | undefined;
		let hidden = true;
		const { target } = install({}, {}, false, {
			lifecycle: {
				hidden: () => hidden,
				observe(next: (event: string) => void) {
					handler = next;
					return () => {
						handler = undefined;
					};
				},
			},
		});
		const document = target.document as {
			readonly hidden: boolean;
			readonly visibilityState: string;
			addEventListener(type: string, listener: () => void): void;
		};
		expect(document.hidden).toBe(true);
		expect(document.visibilityState).toBe('hidden');
		const events: string[] = [];
		document.addEventListener('visibilitychange', () => {
			events.push(`${document.hidden}:${document.visibilityState}`);
		});
		hidden = false;
		handler?.('shown');
		expect(events).toEqual(['false:visible']);
		handler?.('shown');
		expect(events).toEqual(['false:visible']);
		hidden = true;
		handler?.('hidden');
		expect(events).toEqual(['false:visible', 'true:hidden']);
		handler?.('memory-warning');
		expect(events).toEqual(['false:visible', 'true:hidden']);
	});

	it('hides the page and then leaves it when the host closes', () => {
		let handler: ((event: string) => void) | undefined;
		const { target } = install({}, {}, false, {
			lifecycle: {
				hidden: () => false,
				observe(next: (event: string) => void) {
					handler = next;
					return () => {};
				},
			},
		});
		const events: string[] = [];
		const page = target as unknown as {
			addEventListener(type: string, listener: () => void): void;
		};
		const document = target.document as typeof page & { readonly visibilityState: string };
		document.addEventListener('visibilitychange', () => {
			events.push(document.visibilityState);
		});
		page.addEventListener('pagehide', () => {
			events.push('pagehide');
		});
		handler?.('closing');
		expect(events).toEqual(['hidden', 'pagehide']);
	});

	describe('a close that waits for saves', () => {
		type Page = { addEventListener(type: string, listener: () => unknown): void };
		let handler: (event: string) => void = () => {};
		let open = 0;
		const start = (hiddenAtStart = false) => {
			open = 0;
			const { target, logs } = install({}, {}, false, {
				setTimeout: (callback: () => void, delay: number) => Number(setTimeout(callback, delay)),
				lifecycle: {
					hidden: () => hiddenAtStart,
					observe(next: (event: string) => void) {
						handler = next;
						return () => {};
					},
					beginSave: () => void open++,
					endSave: () => void open--,
				},
			});
			return { page: target as unknown as Page, document: target.document as Page, logs };
		};
		afterEach(() => {
			watchTasks();
			stopHelperWorkers();
			startHelperWorkers();
		});
		/** Waits until `count` holds keep the host open. */
		const expectOpen = async (count: number) => {
			const limit = performance.now() + 4000;
			while (open !== count && performance.now() < limit) await Bun.sleep(1);
			expect(open).toBe(count);
		};

		it('holds a close for the promise of each listener that saves, and for nothing else', async () => {
			start();
			handler('closing');
			expect(open).toBe(0);

			start().page.addEventListener('pagehide', () => 'saved');
			handler('closing');
			expect(open).toBe(0);

			// Both events get the time, and a save that fails ends like one that works.
			let done: () => void = () => {};
			let fail: (error: Error) => void = () => {};
			const { page, document } = start();
			document.addEventListener('visibilitychange', () => new Promise<void>((end) => (done = end)));
			page.addEventListener('pagehide', () => new Promise((_, refuse) => (fail = refuse)));
			handler('hidden');
			expect(open).toBe(1);
			handler('closing');
			expect(open).toBe(2);
			done();
			await expectOpen(1);
			fail(new Error('the disk is full'));
			await expectOpen(0);

			// A page that shows again is no reason to save.
			start().document.addEventListener('visibilitychange', () => new Promise(() => {}));
			handler('hidden');
			handler('shown');
			expect(open).toBe(1);
		});

		it('writes a save that fails into the log', async () => {
			const { page, document, logs } = start();
			page.addEventListener('pagehide', async () => {
				throw new Error('the disk is full');
			});
			document.addEventListener('visibilitychange', () => {
				throw new Error('no such folder');
			});
			handler('closing');
			await expectOpen(0);
			expect(logs.map(([level]) => level)).toEqual(['error', 'error']);
			expect(logs[0]?.[1]).toMatch(/"visibilitychange".*no such folder/s);
			expect(logs[1]?.[1]).toMatch(/"pagehide".*the disk is full/s);
		});

		it('holds the close of a page that was hidden from its start for a task', async () => {
			start(true).page.addEventListener('pagehide', () => {
				runTask({ name: 'pack' }, 1).catch(() => {});
			});
			handler('closing');
			expect(open).toBe(1);
			stopHelperWorkers();
			await expectOpen(0);
		});

		it('holds a close for the tasks that the game runs when the player leaves, without their promises', async () => {
			const channel = new MessageChannel();
			const requests: TaskRequest[] = [];
			channel.port1.onmessage = (event: MessageEvent<TaskRequest>) => requests.push(event.data);
			const answer = () => {
				for (const [id] of requests.splice(0)) channel.port1.postMessage([id, 'packed']);
			};
			setJobTasks({
				ports: [channel.port2],
				running: [0],
				call: () => {},
				want: jobAsker(1, () => {}),
			});
			try {
				const { page } = start();
				// A task that runs already can be part of a save too, and both hold the host once.
				const early = runTask({ name: 'pack' }, 0);
				expect(open).toBe(0);
				let openAtSave = -1;
				page.addEventListener('pagehide', () => {
					runTask({ name: 'pack' }, 1).then(() => (openAtSave = open));
				});
				handler('hidden');
				expect(open).toBe(1);
				handler('closing');
				expect(open).toBe(1);
				while (openAtSave < 0) {
					expect(open).toBe(1);
					answer();
					await Bun.sleep(1);
				}
				await early;
				// The game's own code for the answer ran while the close still waited.
				expect(openAtSave).toBe(1);
				await expectOpen(0);

				start();
				handler('hidden');
				handler('shown');
				const later = runTask({ name: 'play' }, 2);
				expect(open).toBe(0);
				while (requests.length === 0) await Bun.sleep(1);
				answer();
				await later;
			} finally {
				channel.port1.close();
			}
		});
	});

	it('follows the native view size through the scene canvas, document and resizing observers', () => {
		let emitView: ((info: NativeViewInfo) => void) | undefined;
		let unsubscribed = false;
		let view: NativeViewInfo = {
			serial: 1,
			viewToken: 77,
			width: 400,
			height: 200,
			pixelRatio: 3,
			insets: { top: 0, right: 0, bottom: 0, left: 0 },
			orientation: 'landscape',
			visible: true,
			focused: true,
		};
		const { target, calls } = install({}, {}, false, {
			sceneCanvasToken: () => 77,
			view: {
				info: () => view,
				viewToken: () => view.viewToken,
				observe(_token: number, handler: (info: NativeViewInfo) => void) {
					emitView = handler;
					return () => {
						unsubscribed = true;
					};
				},
			},
		});
		const document = target.document as {
			createElement(tag: string): HostCanvasLike;
			documentElement: { readonly clientWidth: number; readonly clientHeight: number };
		};
		const canvas = document.createElement('canvas');
		adoptSceneCanvas(canvas);
		const Observer = target.ResizeObserver as new (
			callback: (entries: readonly unknown[]) => void,
		) => {
			observe(target: Element, options?: unknown): void;
			unobserve(target: Element): void;
			disconnect(): void;
		};
		const seen: unknown[][] = [];
		const observer = new Observer((entries) => seen.push([...entries]));
		observer.observe(canvas as unknown as Element, { box: 'device-pixel-content-box' });
		expect(seen).toHaveLength(1);
		const entry = seen[0]?.[0] as {
			target: unknown;
			contentRect: { width: number; height: number };
			devicePixelContentBoxSize: { inlineSize: number; blockSize: number }[];
		};
		expect(entry.target).toBe(canvas);
		expect(entry.contentRect).toMatchObject({ width: 400, height: 200 });
		expect(entry.devicePixelContentBoxSize[0]).toEqual({ inlineSize: 1200, blockSize: 600 });
		expect(canvas.style.width).toBe('400px');
		expect(canvas.style.height).toBe('200px');
		expect(canvas.clientWidth).toBe(400);
		expect(canvas.clientHeight).toBe(200);
		expect(document.documentElement.clientWidth).toBe(400);
		expect(document.documentElement.clientHeight).toBe(200);
		expect(target.devicePixelRatio).toBe(3);
		expect(target.innerWidth).toBe(400);
		expect(target.innerHeight).toBe(200);
		emitView?.(view);
		expect(seen).toHaveLength(1);
		view = {
			...view,
			serial: 2,
			width: 200,
			height: 400,
			orientation: 'portrait',
		};
		emitView?.(view);
		expect(seen).toHaveLength(2);
		const rotated = seen[1]?.[0] as typeof entry;
		expect(rotated.contentRect).toMatchObject({ width: 200, height: 400 });
		expect(rotated.devicePixelContentBoxSize[0]).toEqual({ inlineSize: 600, blockSize: 1200 });
		expect(canvas.style.width).toBe('200px');
		expect(canvas.style.height).toBe('400px');
		expect(document.documentElement.clientWidth).toBe(200);
		expect(document.documentElement.clientHeight).toBe(400);
		expect(target.innerWidth).toBe(200);
		expect(target.innerHeight).toBe(400);
		observer.disconnect();
		expect(unsubscribed).toBe(true);
		view = { ...view, serial: 3, width: 300, height: 150 };
		emitView?.(view);
		expect(seen).toHaveLength(2);
		expect(calls.filter((call) => call === 'context')).toHaveLength(0);
	});

	it('delivers an initial resize callback for every observation even without a view change', () => {
		const queued: (() => void)[] = [];
		let emitView: ((info: NativeViewInfo) => void) | undefined;
		let view: NativeViewInfo = {
			serial: 1,
			viewToken: 88,
			width: 400,
			height: 300,
			pixelRatio: 2,
			insets: { top: 0, right: 0, bottom: 0, left: 0 },
			orientation: 'landscape',
			visible: true,
			focused: true,
		};
		const { target } = install({}, {}, false, {
			sceneCanvasToken: () => 88,
			queueMicrotask: (callback: () => void) => {
				queued.push(callback);
			},
			view: {
				info: () => view,
				viewToken: () => view.viewToken,
				observe(_token: number, handler: (info: NativeViewInfo) => void) {
					emitView = handler;
					return () => {};
				},
			},
		});
		const document = target.document as {
			createElement(tag: string): HostCanvasLike;
		};
		const canvas = document.createElement('canvas');
		adoptSceneCanvas(canvas);
		const Observer = target.ResizeObserver as new (
			callback: (entries: readonly unknown[]) => void,
		) => {
			observe(target: Element, options?: unknown): void;
			disconnect(): void;
		};
		const first: number[] = [];
		const second: number[] = [];
		const skipped: number[] = [];
		const observer = new Observer((entries) => {
			first.push((entries[0] as { contentRect: { width: number } }).contentRect.width);
		});
		observer.observe(canvas as unknown as Element);
		expect(first).toEqual([]);
		const other = new Observer((entries) => {
			second.push((entries[0] as { contentRect: { width: number } }).contentRect.width);
		});
		other.observe(canvas as unknown as Element);
		const dropped = new Observer((entries) => {
			skipped.push((entries[0] as { contentRect: { width: number } }).contentRect.width);
		});
		dropped.observe(canvas as unknown as Element);
		dropped.disconnect();
		expect(first).toEqual([]);
		expect(second).toEqual([]);
		while (queued.length > 0) queued.shift()?.();
		expect(first).toEqual([400]);
		expect(second).toEqual([400]);
		expect(skipped).toEqual([]);
		view = { ...view, width: 200, height: 150, serial: 2 };
		emitView?.(view);
		expect(first).toEqual([400, 200]);
		expect(second).toEqual([400, 200]);
		observer.disconnect();
		other.disconnect();
	});

	it('draws the pixels of the scene view, whatever screen the platform reports', () => {
		const pixelsOn = (viewToken: number, screenWidth: number, screenHeight: number) => {
			const { target } = install({}, {}, false, {
				deviceFacts: () => ({ ...FACTS, devicePixelRatio: 1.875, screenWidth, screenHeight }),
				sceneCanvasToken: () => viewToken,
				view: {
					info: () => ({
						serial: 1,
						viewToken,
						width: 384,
						height: 785.6,
						pixelRatio: 1.875,
						insets: { top: 0, right: 0, bottom: 0, left: 0 },
						orientation: 'portrait',
						visible: true,
						focused: true,
					}),
					viewToken: () => viewToken,
					observe: () => () => {},
				},
			});
			const document = target.document as { createElement(tag: string): HostCanvasLike };
			const canvas = document.createElement('canvas');
			adoptSceneCanvas(canvas);
			const Observer = target.ResizeObserver as new (
				callback: (entries: readonly unknown[]) => void,
			) => { observe(target: Element, options?: unknown): void };
			const seen: { devicePixelContentBoxSize: unknown[] }[] = [];
			new Observer((entries) => seen.push(entries[0] as (typeof seen)[number])).observe(
				canvas as unknown as Element,
				{ box: 'device-pixel-content-box' },
			);
			return seen[0]?.devicePixelContentBoxSize[0];
		};
		expect(pixelsOn(78, 384, 860)).toEqual({ inlineSize: 720, blockSize: 1473 });
		expect(pixelsOn(79, 720, 1612)).toEqual({ inlineSize: 720, blockSize: 1473 });
	});

	it('sizes the document canvas from the surface global in device pixels', () => {
		const target: Record<string, unknown> = {};
		const GLOBALS = globalThis as unknown as Record<string, unknown>;
		const previous = GLOBALS.__null3dHost;
		GLOBALS.__null3dHost = {
			deviceFacts: () => ({ ...FACTS, devicePixelRatio: 1 }),
		} as unknown as NativeHostHooks;
		target.__null3dSurface = { width: 960, height: 540 };
		try {
			installNativePageScope({ target });
		} finally {
			if (previous === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
			else GLOBALS.__null3dHost = previous;
		}
		const document = target.document as {
			createElement(tag: string): {
				width: number;
				height: number;
				style: { width?: string; height?: string };
				getBoundingClientRect(): { width: number; height: number };
			};
		};
		const canvas = document.createElement('canvas');
		expect(canvas.width).toBe(960);
		expect(canvas.height).toBe(540);
		expect(canvas.style.width).toBe('960px');
		expect(canvas.style.height).toBe('540px');
		expect(canvas.getBoundingClientRect()).toMatchObject({ width: 960, height: 540 });
	});

	it('adopts the page bootstrap scene canvas before extra canvases use native services', () => {
		const { target, host, hooks } = install({ width: 320, height: 180 });
		hooks.sceneCanvasToken = () => 6_000_001;
		const document = target.document as {
			createElement(tag: string): { hostToken?: number; getContext(kind: string): unknown };
		};
		const scene = document.createElement('canvas');
		adoptSceneCanvas(scene as never);
		const extra = document.createElement('canvas');
		expect(scene.hostToken).toBe(6_000_001);
		expect(extra.hostToken).not.toBe(6_000_001);
		expect(host.view.info(scene as never)).toMatchObject({ width: 0, visible: false });
		expect(() => host.view.info(extra as never)).toThrow(/scene canvas/);
		expect(scene.getContext('webgpu')).not.toBeNull();
	});

	it('installs a host canvas, document and worker channel', async () => {
		const { target, calls, workerPosts, workerMessage } = install({ width: 640, height: 360 });
		const document = target.document as {
			createElement(tag: string): Record<string, unknown>;
			createTextNode(text: string): { textContent: string };
			addEventListener(type: string, listener: (event: unknown) => void): void;
			hidden: boolean;
			visibilityState: string;
		};
		const canvas = document.createElement('canvas') as unknown as {
			width: number;
			height: number;
			style: { width?: string; height?: string };
			getContext(kind: string): unknown;
			getBoundingClientRect(): { width: number; height: number };
			setAttribute(name: string, value: string): void;
			getAttribute(name: string): string | null;
		};
		expect(canvas.width).toBe(640);
		expect(canvas.height).toBe(360);
		expect(canvas.style.width).toBe('320px');
		expect(canvas.style.height).toBe('180px');
		expect(canvas.getBoundingClientRect().width).toBe(320);
		expect(canvas.getBoundingClientRect().height).toBe(180);
		const firstToken = (canvas as unknown as { hostToken?: number }).hostToken;
		expect(firstToken).toBeGreaterThan(1);
		const extraCanvas = document.createElement('canvas') as unknown as { hostToken?: number };
		expect(extraCanvas.hostToken).toBeGreaterThan(1);
		expect(extraCanvas.hostToken).not.toBe(firstToken);
		expect(canvas.getContext('webgl2')).toBeNull();
		const context = canvas.getContext('webgpu') as {
			configure(configuration: unknown): void;
			getConfiguration(): { format: string };
		};
		context.configure({ device: {}, format: 'bgra8unorm' });
		expect(calls).toEqual(['context', 'resize:640x360', 'resize:640x360', 'configure:bgra8unorm']);
		expect(context.getConfiguration().format).toBe('bgra8unorm');
		canvas.setAttribute('data-null3d-loading', 'on');
		expect(canvas.getAttribute('data-null3d-loading')).toBe('on');
		expect(document.createElement('div').tagName).toBe('DIV');
		expect(document.createTextNode('x').textContent).toBe('x');
		expect(document.hidden).toBe(false);
		expect(document.visibilityState).toBe('visible');

		const WorkerClass = target.Worker as new (
			script: string,
			options?: { type?: string; name?: string },
		) => {
			onmessage: ((event: { data: unknown }) => void) | null;
			postMessage(data: unknown): void;
			terminate(): void;
		};
		const worker = new WorkerClass('https://appassets.androidplatform.net/worker.js?worker=gltf', {
			type: 'module',
			name: 'null3d-gltf',
		});
		expect(calls).toContain('worker:gltf');
		const received: unknown[] = [];
		worker.onmessage = (event) => received.push(event.data);
		workerMessage()?.({ answer: 2 });
		expect(received).toEqual([{ answer: 2 }]);
		worker.postMessage('request');
		expect(workerPosts[0]?.slice(0, 2)).toEqual([11, 'request']);
		worker.terminate();
		expect(calls).toContain('terminate:11');

		const channel = new (
			target.MessageChannel as new () => {
				port1: { onmessage: ((event: { data: unknown }) => void) | null };
				port2: { postMessage(data: unknown): void };
			}
		)();
		const messages: unknown[] = [];
		channel.port1.onmessage = (event) => messages.push(event.data);
		channel.port2.postMessage('port-message');
		await Promise.resolve();
		expect(messages).toEqual(['port-message']);
	});

	it('keeps the bytes of a blob, a response and a bitmap as a browser does', async () => {
		const { target: globals } = install();
		const scope = { ...globals, createBlob } as unknown as GivenBytesScope;
		const reads = await readGivenBytes(scope);
		expect(reads).toEqual(GIVEN_BYTES_READ);
	});

	it('keeps the bytes of a download without a copy', async () => {
		const asset = new Uint8Array([1, 2, 3]);
		const { host } = install({}, {}, false, { readAsset: () => asset.buffer });
		const blob = await (await host.fetch('file.bin')).blob();
		asset.fill(7);
		expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([7, 7, 7]);
		const owned = createOwnedBlob([asset]);
		asset.fill(8);
		expect([...new Uint8Array(await owned.arrayBuffer())]).toEqual([8, 8, 8]);
	});

	it('reads response bodies', async () => {
		const { target: globals } = install();
		const ResponseClass = globals.Response as new (
			body: unknown,
			init?: { headers?: Record<string, string> },
		) => { body: unknown };
		const response = new ResponseClass(new Uint8Array([0, 97, 115, 109]), {
			headers: { 'content-type': 'application/wasm' },
		});
		const reader = (
			response.body as { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } }
		).getReader();
		expect(await reader.read()).toEqual({ done: false, value: new Uint8Array([0, 97, 115, 109]) });
		expect(await reader.read()).toEqual({ done: true });
	});

	for (const worker of [false, true]) {
		it(`compiles and instantiates WebAssembly without the runtime's asynchronous calls${worker ? ' in a worker' : ''}`, async () => {
			// A module that imports env.f, which returns an i32, and exports g, which calls it.
			const bytes = new Uint8Array([
				0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 2, 9, 1, 3, 101, 110, 118, 1, 102, 0,
				0, 3, 2, 1, 0, 7, 5, 1, 1, 103, 0, 1, 10, 6, 1, 4, 0, 16, 0, 11,
			]);
			const imports = { env: { f: () => 7 } };
			const never = () => new Promise<never>(() => {});
			const target: Record<string, unknown> = {
				WebAssembly: {
					Module: WebAssembly.Module,
					Instance: WebAssembly.Instance,
					compile: never,
					compileStreaming: never,
					instantiate: never,
					instantiateStreaming: never,
				},
			};
			const { target: globals } = install({}, target, worker);
			const wasm = target.WebAssembly as {
				compile(bytes: unknown): Promise<WebAssembly.Module>;
				compileStreaming(source: unknown): Promise<WebAssembly.Module>;
				instantiate(first: unknown, imports?: unknown): Promise<unknown>;
				instantiateStreaming(
					source: unknown,
					imports?: unknown,
				): Promise<{ module: WebAssembly.Module; instance: WebAssembly.Instance }>;
			};
			const ResponseClass = globals.Response as new (body: unknown) => unknown;
			const lookup = (target as Record<PropertyKey, unknown>)[
				Symbol.for('null3d.wasmModuleSource')
			] as (module: unknown) => ArrayBuffer | undefined;
			const call = (instance: unknown) =>
				((instance as WebAssembly.Instance).exports.g as () => number)();

			const streamed = await wasm.compileStreaming(new ResponseClass(bytes));
			expect(streamed).toBeInstanceOf(WebAssembly.Module);
			expect([...new Uint8Array(lookup(streamed) as ArrayBuffer)]).toEqual([...bytes]);
			const direct = await wasm.compile(bytes);
			expect([...new Uint8Array(lookup(direct) as ArrayBuffer)]).toEqual([...bytes]);
			expect(await wasm.compileStreaming(Promise.resolve(new ResponseClass(bytes)))).toBeInstanceOf(
				WebAssembly.Module,
			);
			expect(await wasm.compileStreaming(bytes.slice().buffer)).toBeInstanceOf(WebAssembly.Module);
			await expect(wasm.compileStreaming('nope')).rejects.toThrow(TypeError);
			await expect(wasm.compile(new Uint8Array([1, 2, 3]))).rejects.toBeInstanceOf(
				WebAssembly.CompileError,
			);

			const made = (await wasm.instantiate(bytes, imports)) as {
				module: WebAssembly.Module;
				instance: WebAssembly.Instance;
			};
			expect(made.module).toBeInstanceOf(WebAssembly.Module);
			expect(call(made.instance)).toBe(7);
			const instance = await wasm.instantiate(direct, imports);
			expect(instance).toBeInstanceOf(WebAssembly.Instance);
			expect(call(instance)).toBe(7);
			const fromResponse = await wasm.instantiateStreaming(new ResponseClass(bytes), imports);
			expect(call(fromResponse.instance)).toBe(7);
			await expect(wasm.instantiate(direct, {})).rejects.toBeInstanceOf(TypeError);
		});
	}

	it('feeds a buffered response body to compileWasm progress and head readers', async () => {
		const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
		const { target } = install();
		const ResponseClass = target.Response as new (
			body: unknown,
			init?: { headers?: Record<string, string> },
		) => Response;
		const response = new ResponseClass(bytes, {
			headers: { 'content-type': 'application/wasm', 'content-length': String(bytes.byteLength) },
		});
		const wasm = WebAssembly as { compileStreaming: unknown };
		const original = wasm.compileStreaming;
		const downloads: [number, number][] = [];
		const heads: number[] = [];
		try {
			wasm.compileStreaming = async (source: { arrayBuffer(): Promise<ArrayBuffer> }) =>
				WebAssembly.compile(await source.arrayBuffer());
			const result = await compileWasm(
				new URL('https://appassets.androidplatform.net/core.wasm'),
				'the test module',
				(code, message) => new Error(`${code}: ${message}`) as never,
				async (stream) => {
					const reader = stream.getReader();
					const { value } = await reader.read();
					await reader.cancel();
					heads.push(value?.byteLength ?? 0);
					return heads[0] ?? 0;
				},
				Promise.resolve(response),
				(loaded, total) => downloads.push([loaded, total]),
			);
			expect(result.module).toBeInstanceOf(WebAssembly.Module);
			expect(result.head).toBe(bytes.byteLength);
			expect(heads).toEqual([bytes.byteLength]);
			expect(downloads[0]).toEqual([0, bytes.byteLength]);
			expect(downloads.at(-1)?.[0]).toBe(bytes.byteLength);
		} finally {
			wasm.compileStreaming = original;
		}
	});

	it('omits page-only globals in a worker context and keeps the common ones', () => {
		const { target, hooks } = install({}, {}, true);
		expect(target.performance).toBeDefined();
		expect(typeof (target.performance as { now(): number }).now).toBe('function');
		expect(typeof target.Blob).toBe('function');
		expect(typeof target.fetch).toBe('function');
		expect(typeof target.URL).toBe('function');
		expect(typeof target.TextEncoder).toBe('function');
		expect(typeof target.createImageBitmap).toBe('function');
		expect(typeof target.WritableStream).toBe('function');
		expect(target.window).toBeUndefined();
		expect(target.document).toBeUndefined();
		expect(target.Worker).toBeUndefined();
		expect(target.ResizeObserver).toBeUndefined();
		const scope = installWorkerScope(hooks, target);
		expect(typeof target.postMessage).toBe('function');
		expect(scope.onmessage).toBeNull();
	});

	it('keeps page globals and adds the worker message scope in a worker context', () => {
		const { target, hooks, workerHandler, workerIncoming } = install();
		const workerScope = installWorkerScope(hooks, target);
		const received: unknown[] = [];
		const onMessage = (event: { data?: unknown }) => {
			received.push(event.data);
		};
		target.onmessage = onMessage;
		workerHandler()?.({ request: 1 });
		expect(received).toEqual([{ request: 1 }]);
		(target.postMessage as (message: unknown) => void)({ answer: 2 });
		expect(workerIncoming).toEqual([{ answer: 2 }]);
		expect(workerScope.onmessage).toBe(onMessage);
		expect((target.performance as { now(): number }).now()).toBe(1234.5);
		expect(typeof target.Blob).toBe('function');
		expect(typeof target.createImageBitmap).toBe('function');
		expect(typeof target.WritableStream).toBe('function');
		expect(typeof target.TextEncoder).toBe('function');
		expect(typeof target.setTimeout).toBe('function');
	});
});
