import { afterEach, describe, expect, test } from 'bun:test';
import { adoptNativeSceneCanvas, NativeCanvas } from '../canvas.ts';
import { createNativeHost } from '../native.ts';
import type { NativeHostHooks } from '../types.ts';
import { createWebHost } from '../web.ts';
import { createNativeAudioService } from './audio.native.ts';
import { createWebAudioService } from './audio.ts';
import { createNativeDebugService } from './debug.native.ts';
import { createWebDebugService } from './debug.ts';
import { createNativeMediaService } from './media.native.ts';
import { createWebMediaService } from './media.ts';
import { adoptSceneCanvas } from './scene-canvas.native.ts';
import { createNativeStorageService } from './storage.native.ts';
import { createWebStorageService } from './storage.ts';
import { createNativeStreamsService } from './streams.native.ts';
import { createWebStreamsService } from './streams.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const saved: Record<string, PropertyDescriptor | undefined> = {};

function setGlobal(name: string, value: unknown): void {
	if (!(name in saved)) saved[name] = Object.getOwnPropertyDescriptor(GLOBALS, name);
	Object.defineProperty(GLOBALS, name, {
		value,
		writable: true,
		configurable: true,
		enumerable: true,
	});
}

afterEach(() => {
	for (const [name, descriptor] of Object.entries(saved)) {
		if (descriptor === undefined) Reflect.deleteProperty(GLOBALS, name);
		else Object.defineProperty(GLOBALS, name, descriptor);
		delete saved[name];
	}
	Reflect.deleteProperty(GLOBALS, '__null3dHost');
});

describe('streams service', () => {
	test('uses web stream constructors and writable sinks when present', async () => {
		class FakeTransform {
			readonly readable = {};
			readonly writable = {};
			constructor(readonly format: string) {}
		}
		const chunks: ArrayBuffer[] = [];
		class FakeWriter {
			constructor(private readonly sink: { write(chunk: unknown): unknown }) {}
			async write(chunk: unknown): Promise<void> {
				await this.sink.write(chunk);
				if (chunk instanceof ArrayBuffer) chunks.push(chunk);
			}
			async close(): Promise<void> {}
			async abort(): Promise<void> {}
		}
		class FakeWritableStream {
			constructor(readonly sink: { write(chunk: unknown): unknown }) {}
			getWriter(): FakeWriter {
				return new FakeWriter(this.sink);
			}
		}
		setGlobal('DecompressionStream', FakeTransform);
		setGlobal('CompressionStream', FakeTransform);
		setGlobal('WritableStream', FakeWritableStream);
		const streams = createWebStreamsService();
		expect(streams.available()).toBe(true);
		expect((streams.decompression('gzip') as unknown as FakeTransform).format).toBe('gzip');
		expect((streams.compression('deflate') as unknown as FakeTransform).format).toBe('deflate');
		const sink = streams.createWritableSink((buffer) => {
			chunks.push(buffer);
		});
		expect(sink).toBeDefined();
		await sink?.write('hi');
		await sink?.close();
		expect(chunks.map((buffer) => buffer.byteLength)).toEqual([2]);
		setGlobal('DecompressionStream', undefined);
		setGlobal('CompressionStream', undefined);
		expect(streams.available()).toBe(false);
		expect(streams.decompression('gzip')).toBeUndefined();
		expect(streams.compression('gzip')).toBeUndefined();
		setGlobal('WritableStream', undefined);
		expect(streams.createWritableSink(() => {})).toBeUndefined();
	});

	test('reports unavailable on native', () => {
		const streams = createNativeStreamsService();
		expect(streams.available()).toBe(false);
		expect(streams.decompression('gzip')).toBeUndefined();
		expect(streams.compression('gzip')).toBeUndefined();
		expect(streams.createWritableSink(() => {})).toBeUndefined();
	});
});

describe('storage service', () => {
	test('reads browser storage APIs on web and rejects native caches', async () => {
		const local = {
			length: 1,
			getItem: (key: string) => (key === 'a' ? '1' : null),
			setItem() {},
			removeItem() {},
			clear() {},
			key: () => 'a',
		};
		const opened: string[] = [];
		setGlobal('crypto', { subtle: { name: 'subtle' } });
		setGlobal('indexedDB', { name: 'idb' });
		setGlobal('caches', {
			async open(name: string) {
				opened.push(name);
				return { name };
			},
		});
		setGlobal('localStorage', local);
		setGlobal('sessionStorage', undefined);
		setGlobal('showOpenFilePicker', () => {});
		setGlobal('navigator', { serviceWorker: { ready: true } });
		const storage = createWebStorageService();
		expect(storage.available()).toBe(true);
		expect(storage.subtle()).toEqual({ name: 'subtle' });
		expect(storage.indexedDb()).toEqual({ name: 'idb' });
		expect(storage.webStorage('local')).toBe(local as never);
		expect(storage.webStorage('session')).toBeUndefined();
		expect(storage.fileHandles()).toBeDefined();
		expect(storage.serviceWorker()).toEqual({ ready: true });
		expect((await storage.cache('v1')) as unknown).toEqual({ name: 'v1' });
		expect(opened).toEqual(['v1']);
		setGlobal('caches', undefined);
		await expect(storage.cache('v1')).rejects.toThrow(/Cache API/);

		const nativeStorage = createNativeStorageService();
		expect(nativeStorage.available()).toBe(false);
		expect(nativeStorage.subtle()).toBeUndefined();
		expect(nativeStorage.indexedDb()).toBeUndefined();
		expect(nativeStorage.webStorage('local')).toBeUndefined();
		expect(nativeStorage.fileHandles()).toBeUndefined();
		expect(nativeStorage.serviceWorker()).toBeUndefined();
		await expect(nativeStorage.cache('v1')).rejects.toThrow(/not available/);
	});
});

describe('media, audio and debug services', () => {
	test('creates a web video source and reports missing browser support', async () => {
		const element: {
			src?: string;
			paused: boolean;
			loaded: boolean;
			play: () => Promise<void>;
			pause: () => void;
			removeAttribute: (name: string) => void;
			load: () => void;
		} = {
			paused: true,
			loaded: false,
			play: async () => {
				element.paused = false;
			},
			pause: () => {
				element.paused = true;
			},
			removeAttribute(name: string) {
				if (name === 'src') element.src = undefined;
			},
			load() {
				element.loaded = true;
			},
		};
		setGlobal('document', {
			createElement(tag: string) {
				expect(tag).toBe('video');
				return element;
			},
		});
		const media = createWebMediaService();
		expect(media.available()).toBe(true);
		const source = media.createVideoSource('video.mp4', { muted: true, loop: true });
		expect(source.element).toBe(element);
		expect(element).toMatchObject({ src: 'video.mp4', muted: true, loop: true });
		await source.play();
		expect(element.paused).toBe(false);
		source.pause();
		expect(element.paused).toBe(true);
		source.close();
		expect(element.src).toBeUndefined();
		expect(element.loaded).toBe(true);
		setGlobal('document', undefined);
		expect(media.available()).toBe(false);
		expect(() => media.createVideoSource('video.mp4')).toThrow(/document/);

		const nativeMedia = createNativeMediaService();
		expect(nativeMedia.available()).toBe(false);
		expect(() => nativeMedia.createVideoSource('video.mp4')).toThrow(/not supported/);
	});

	test('reports audio availability and keeps debug no-ops', () => {
		setGlobal('AudioContext', class {});
		expect(createWebAudioService().available()).toBe(true);
		setGlobal('AudioContext', undefined);
		expect(createWebAudioService().available()).toBe(false);
		expect(createNativeAudioService().available()).toBe(false);
		for (const debug of [createWebDebugService(), createNativeDebugService()]) {
			expect(debug.stats()).toBeUndefined();
			expect(debug.inspector()).toBeUndefined();
			expect(debug.recordButton()).toBeUndefined();
			expect(debug.pageMeters()).toBeUndefined();
		}
	});
});

describe('host service wiring', () => {
	test('web and native hosts expose the grouped services', () => {
		const web = createWebHost();
		expect(web.view.viewToken()).toBe(0);
		expect(web.input.gamepads()).toHaveLength(4);
		expect(web.input.gamepads()[0]).toMatchObject({ slot: 0, connected: false });
		expect(web.lifecycle.hidden()).toBe(false);
		expect(web.ui.stats().messageErrors).toBe(0);
		expect(typeof web.network.available()).toBe('boolean');
		expect(web.streams).toBeDefined();
		expect(web.storage).toBeDefined();
		expect(web.media).toBeDefined();
		expect(web.audio).toBeDefined();
		expect(web.debug).toBeDefined();

		const native = createNativeHost();
		expect(native.view.viewToken()).toBe(0);
		expect(native.input.gamepads()).toHaveLength(4);
		expect(native.input.gamepads()[0]).toMatchObject({ slot: 0, connected: false });
		expect(native.lifecycle.hidden()).toBe(false);
		expect(native.ui.stats()).toMatchObject({ messageErrors: 0, labelCrossingHidden: 0 });
		expect(native.network.available()).toBe(false);
		expect(native.streams.available()).toBe(false);
		expect(native.storage.available()).toBe(false);
		expect(native.media.available()).toBe(false);
		expect(native.audio.available()).toBe(false);
		expect(native.debug.stats()).toBeUndefined();
	});

	test('isolates scene canvas adoption from public canvas options', () => {
		Reflect.deleteProperty(GLOBALS, '__null3dHost');
		const native = createNativeHost();
		const first = native.createCanvas();
		const second = native.createCanvas();
		expect(first.hostToken).toBeGreaterThan(1);
		expect(second.hostToken).toBeGreaterThan(1);
		expect(second.hostToken).not.toBe(first.hostToken);
		expect(() => native.view.info(first)).toThrow(/scene canvas/);
		expect(() => native.view.viewToken(first)).toThrow(/scene canvas/);
		expect(() => native.view.observe(first, () => {})).toThrow(/scene canvas/);
		expect(() => native.input.pointerLocked(first)).toThrow(/scene canvas/);
		expect(() => native.input.observeScene(first, () => {})).toThrow(/scene canvas/);
		const sneaky = native.createCanvas({ hostToken: 1 } as never);
		expect(sneaky.hostToken).toBeGreaterThan(1);
		expect(() => native.view.info(sneaky)).toThrow(/scene canvas/);
		const scene = native.createCanvas();
		adoptNativeSceneCanvas(scene, 3_000_001);
		expect(scene.hostToken).toBe(3_000_001);
		expect(native.view.info(scene)).toMatchObject({ width: 0, visible: false });
		expect(native.input.pointerLocked(scene)).toBe(false);
		const extraAfter = native.createCanvas();
		expect(extraAfter.hostToken).not.toBe(3_000_001);
		expect(() => native.view.info(extraAfter)).toThrow(/scene canvas/);
	});

	test('ignores a raw context token and adopts only through the scene canvas service', () => {
		GLOBALS.__null3dHost = {
			createCanvasContext: () => ({
				canvasToken: 1000,
				resize() {},
				configure() {},
				unconfigure() {},
				getCurrentTexture: () => null,
			}),
			log: () => {},
		} as unknown as NativeHostHooks;
		const native = createNativeHost();
		const scene = native.createCanvas();
		const token = scene.hostToken;
		expect(token).toBeGreaterThan(1);
		if (token === undefined) throw new Error('missing scene token');
		scene.getContext('webgpu');
		expect(scene.hostToken).toBe(token);
		expect(() => native.view.info(scene)).toThrow(/scene canvas/);
		adoptNativeSceneCanvas(scene, token);
		expect(scene.hostToken).toBe(token);
		expect(native.view.info(scene)).toMatchObject({ width: 0, visible: false });
	});

	test('adopts the engine scene canvas with the host token in either creation order', () => {
		const createRaw = () => ({
			resize() {},
			configure() {},
			unconfigure() {},
			getCurrentTexture: () => null,
		});
		GLOBALS.__null3dHost = {
			sceneCanvasToken: () => 5_000_001,
			createCanvasContext: createRaw,
			log: () => {},
		} as unknown as NativeHostHooks;
		const native = createNativeHost();
		const extraBefore = native.createCanvas();
		const scene = native.createCanvas();
		adoptSceneCanvas(scene);
		adoptSceneCanvas(scene);
		expect(scene.hostToken).toBe(5_000_001);
		expect(native.view.info(scene)).toMatchObject({ width: 0, visible: false });
		expect(native.input.pointerLocked(scene)).toBe(false);
		expect(() => native.view.info(extraBefore)).toThrow(/scene canvas/);
		expect(() => native.input.observeScene(extraBefore, () => {})).toThrow(/scene canvas/);
		expect(extraBefore.getContext('webgpu')).not.toBe(scene.getContext('webgpu'));
		expect(extraBefore.hostToken).not.toBe(5_000_001);
	});

	test('adopts a scene canvas created before an extra canvas', () => {
		GLOBALS.__null3dHost = {
			sceneCanvasToken: () => 5_000_002,
			createCanvasContext: () => ({
				resize() {},
				configure() {},
				unconfigure() {},
				getCurrentTexture: () => null,
			}),
			log: () => {},
		} as unknown as NativeHostHooks;
		const native = createNativeHost();
		const scene = native.createCanvas();
		adoptSceneCanvas(scene);
		const extraAfter = native.createCanvas();
		expect(scene.hostToken).toBe(5_000_002);
		expect(native.view.info(scene)).toMatchObject({ width: 0, visible: false });
		expect(() => native.input.pointerLocked(extraAfter)).toThrow(/scene canvas/);
		expect(extraAfter.hostToken).not.toBe(5_000_002);
	});

	test('hides adoption and rejects duplicate or colliding scene tokens', () => {
		const first = new NativeCanvas(() => ({}) as NativeHostHooks);
		const second = new NativeCanvas(() => ({}) as NativeHostHooks);
		const token = 4_000_001;
		adoptNativeSceneCanvas(first, token);
		expect(() => adoptNativeSceneCanvas(second, token)).toThrow(/already allocated/);
		expect(() => adoptNativeSceneCanvas(first, token + 1)).toThrow(/already has a scene token/);
		const extra = new NativeCanvas(() => ({}) as NativeHostHooks);
		const other = new NativeCanvas(() => ({}) as NativeHostHooks);
		expect(() => adoptNativeSceneCanvas(other, extra.hostToken)).toThrow(/already allocated/);
		const self = new NativeCanvas(() => ({}) as NativeHostHooks);
		const selfToken = self.hostToken;
		adoptNativeSceneCanvas(self, selfToken);
		expect(self.hostToken).toBe(selfToken);
		expect((first as unknown as { adoptSceneToken?: unknown }).adoptSceneToken).toBeUndefined();
	});

	test('releases an adopted scene token when its canvas is collected', () => {
		const token = 4_600_001;
		(() => {
			const scene = new NativeCanvas(() => ({}) as NativeHostHooks);
			adoptNativeSceneCanvas(scene, token);
		})();
		const next = new NativeCanvas(() => ({}) as NativeHostHooks);
		let adopted = false;
		for (let attempt = 0; attempt < 10 && !adopted; attempt++) {
			Bun.gc(true);
			try {
				adoptNativeSceneCanvas(next, token);
				adopted = true;
			} catch {
				// The collected canvas may still be waiting for the next collection pass.
			}
		}
		expect(adopted).toBe(true);
		expect(next.hostToken).toBe(token);
	});
});
