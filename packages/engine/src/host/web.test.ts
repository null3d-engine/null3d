import { describe, expect, it } from 'bun:test';
import { createWebHost, currentHost, host, isNativeHost } from './index.ts';

interface SavedDescriptor {
	readonly existed: boolean;
	readonly descriptor?: PropertyDescriptor;
}

function applyGlobals(values: Record<string, unknown>): () => void {
	const globals = globalThis as unknown as Record<string, unknown>;
	const saved = new Map<string, SavedDescriptor>();
	for (const [name, value] of Object.entries(values)) {
		const descriptor = Object.getOwnPropertyDescriptor(globals, name);
		saved.set(name, descriptor === undefined ? { existed: false } : { existed: true, descriptor });
		Object.defineProperty(globals, name, {
			value,
			writable: true,
			configurable: true,
			enumerable: true,
		});
	}
	return () => {
		for (const [name, before] of saved) {
			if (before.existed && before.descriptor !== undefined)
				Object.defineProperty(globals, name, before.descriptor);
			else Reflect.deleteProperty(globals, name);
		}
	};
}

function installGlobals<T>(values: Record<string, unknown>, run: () => T): T {
	const restore = applyGlobals(values);
	try {
		return run();
	} finally {
		restore();
	}
}

async function installGlobalsAsync<T>(
	values: Record<string, unknown>,
	run: () => Promise<T>,
): Promise<T> {
	const restore = applyGlobals(values);
	try {
		return await run();
	} finally {
		restore();
	}
}

function restoreHost(): void {
	Reflect.deleteProperty(globalThis as unknown as Record<string, unknown>, '__null3dHost');
}

describe('web host', () => {
	it('is chosen when no native host hooks exist and delegates clock and log calls', () => {
		restoreHost();
		expect(isNativeHost()).toBe(false);
		expect(currentHost().kind).toBe('web');
		expect(host.kind).toBe('web');
		const api = createWebHost();
		expect(Number.isFinite(api.now())).toBe(true);

		const frameCallbacks = new Map<number, (time: number) => void>();
		const logCalls: unknown[][] = [];
		const timerCalls: unknown[][] = [];
		const microtaskCalls: (() => void)[] = [];
		const originalConsole = globalThis.console;
		const result = installGlobals(
			{
				requestAnimationFrame: (callback: (time: number) => void) => {
					frameCallbacks.set(7, callback);
					return 7;
				},
				cancelAnimationFrame: (id: number) => frameCallbacks.delete(id),
				clearTimeout: (id: number) => timerCalls.push(['clearTimeout', id]),
				clearInterval: (id: number) => timerCalls.push(['clearInterval', id]),
				setTimeout: (
					callback: (...values: unknown[]) => void,
					timeout?: number,
					...args: unknown[]
				) => {
					timerCalls.push(['setTimeout', timeout, args]);
					if (typeof callback === 'function') callback(...args);
					return 11;
				},
				setInterval: (_callback: () => void, timeout?: number, ...args: unknown[]) => {
					timerCalls.push(['setInterval', timeout, args]);
					return 12;
				},
				queueMicrotask: (callback: () => void) => microtaskCalls.push(callback),
				console: {
					debug: (...args: unknown[]) => logCalls.push(['debug', args]),
					info: (...args: unknown[]) => logCalls.push(['info', args]),
					warn: (...args: unknown[]) => logCalls.push(['warn', args]),
					error: (...args: unknown[]) => logCalls.push(['error', args]),
				} as unknown as Console,
			},
			() => {
				const frameTimes: number[] = [];
				const frameId = api.requestAnimationFrame((time) => frameTimes.push(time));
				expect(frameId).toBe(7);
				frameCallbacks.get(7)?.(3.5);
				api.cancelAnimationFrame(7);
				expect(frameCallbacks.size).toBe(0);
				expect(frameTimes).toEqual([3.5]);

				const sawArgs: unknown[] = [];
				const timerId = api.setTimeout((value: unknown) => sawArgs.push(`t:${value}`), 4, 'x');
				expect(timerId).toBe(11);
				const intervalId = api.setInterval(() => {}, 9);
				expect(intervalId).toBe(12);
				api.clearTimeout(timerId);
				api.clearInterval(intervalId);
				expect(timerCalls).toEqual([
					['setTimeout', 4, ['x']],
					['setInterval', 9, []],
					['clearTimeout', 11],
					['clearInterval', 12],
				]);
				expect(sawArgs).toEqual(['t:x']);
				let microtaskRan = false;
				api.queueMicrotask(() => {
					microtaskRan = true;
				});
				expect(microtaskCalls).toHaveLength(1);
				microtaskCalls[0]?.();
				expect(microtaskRan).toBe(true);
				api.log('warn', 'hello', 3);
				expect(logCalls).toEqual([['warn', ['hello', 3]]]);
			},
		);
		expect(result).toBeUndefined();
		expect(globalThis.console).toBe(originalConsole);
	});

	it('delegates URLs, UTF-8, copies, base64 and structured clone', () => {
		const api = createWebHost();
		const url = api.url('a?x=1#h', 'https://example.com/dir/page');
		expect(url.href).toBe('https://example.com/dir/a?x=1#h');
		expect(url).toBeInstanceOf(globalThis.URL);
		const params = api.urlSearchParams('?a=1&a=2');
		expect(params).toBeInstanceOf(globalThis.URLSearchParams);
		expect(params.getAll('a')).toEqual(['1', '2']);
		expect(api.urlSearchParams().toString()).toBe('');
		expect(api.importMetaUrl().length).toBeGreaterThan(0);

		const encoded = api.utf8Encode('hé ✓');
		expect(api.utf8Decode(encoded)).toBe('hé ✓');
		expect(() => api.utf8Decode(new Uint8Array([0xff]), true)).toThrow(TypeError);
		expect(api.encodeBase64('hello')).toBe('aGVsbG8=');
		expect(api.decodeBase64('aGVsbG8=')).toBe('hello');
		expect(() => api.encodeBase64('€')).toThrow();

		const cycle: Record<string, unknown> = { a: 1 };
		cycle.self = cycle;
		const cloned = api.clone(cycle);
		expect(cloned.self).toBe(cloned);
		expect(cloned.a).toBe(1);
		const shared = new Uint8Array([1, 2, 3]).buffer;
		const moved = api.clone({ buffer: shared }, { transfer: [shared] });
		expect(moved.buffer).not.toBe(shared);
		expect(shared.byteLength).toBe(0);
	});

	it('builds blobs, headers, responses and abort controllers with browser classes', async () => {
		const api = createWebHost();
		const blob = api.createBlob(['hello'], { type: 'text/plain' });
		expect(blob).toBeInstanceOf(globalThis.Blob);
		expect(await blob.text()).toBe('hello');
		expect(blob.size).toBe(5);
		const headers = api.createHeaders({ 'Content-Type': 'text/plain' });
		expect(headers).toBeInstanceOf(globalThis.Headers);
		expect(headers.get('content-type')).toBe('text/plain');
		const response = api.createResponse('{"ok":true}', {
			status: 201,
			headers: { 'Content-Type': 'application/json' },
		});
		expect(response).toBeInstanceOf(globalThis.Response);
		expect(response.status).toBe(201);
		expect(await response.json()).toEqual({ ok: true });
		const controller = api.createAbortController();
		expect(controller).toBeInstanceOf(globalThis.AbortController);
		expect(controller.signal.aborted).toBe(false);
		controller.abort('reason');
		expect(controller.signal.aborted).toBe(true);
		expect(controller.signal.reason).toBe('reason');
	});

	it('delegates fetch, readAsset and readAssetRange to the browser fetch', async () => {
		const api = createWebHost();
		const calls: [string, RequestInit | undefined][] = [];
		let fetchCount = 0;
		await installGlobalsAsync(
			{
				fetch: async (input: string | URL | Request, init?: RequestInit) => {
					fetchCount += 1;
					const url = String(input);
					calls.push([url, init]);
					if (url.endsWith('/missing')) return new Response('no', { status: 404 });
					if (url.endsWith('/range')) {
						const range = (init?.headers as Record<string, string> | undefined)?.Range;
						if (range !== undefined) return new Response(new Uint8Array([4, 5]), { status: 206 });
						return new Response(new Uint8Array([3, 4, 5, 6]), { status: 200 });
					}
					if (url.endsWith('/full'))
						return new Response(new Uint8Array([3, 4, 5, 6]), { status: 200 });
					return new Response('hello', { status: 200 });
				},
			},
			async () => {
				const response = await api.fetch('https://example.com/file', { method: 'POST' });
				expect(await response.text()).toBe('hello');
				expect(calls[0]?.[0]).toBe('https://example.com/file');
				expect(calls[0]?.[1]?.method).toBe('POST');

				const bytes = new Uint8Array(await api.readAsset('https://example.com/a'));
				expect(new TextDecoder().decode(bytes)).toBe('hello');

				const until = fetchCount;
				expect(await api.readAssetRange('https://example.com/range', 1, 2)).toEqual(
					new Uint8Array([4, 5]).buffer,
				);
				expect(calls[fetchCount - 1]?.[1]?.headers).toEqual({ Range: 'bytes=1-2' });
				expect(fetchCount).toBe(until + 1);
				expect(new Uint8Array(await api.readAssetRange('https://example.com/full', 1, 2))).toEqual(
					new Uint8Array([4, 5]),
				);
				expect(fetchCount).toBe(until + 2);
				expect(await api.readAssetRange('https://example.com/full', 0, 0)).toEqual(
					new ArrayBuffer(0),
				);
				expect(fetchCount).toBe(until + 2);
				await expect(api.readAsset('https://example.com/missing')).rejects.toThrow(/HTTP 404/);
				await expect(api.readAssetRange('https://example.com/a', -1, 1)).rejects.toThrow(
					/non-negative/,
				);
				await api.fetch('https://example.com/plain');
			},
		);
	});

	it('maps browser device facts, navigator, screen, matchMedia, location and isolation', () => {
		const api = createWebHost();
		const matchQueries: string[] = [];
		const result = installGlobals(
			{
				navigator: {
					userAgent: 'WebTest/1',
					hardwareConcurrency: 4,
					deviceMemory: 8,
				},
				screen: {
					width: 1000,
					height: 700,
					availWidth: 980,
					availHeight: 650,
					colorDepth: 24,
					pixelDepth: 24,
				},
				devicePixelRatio: 3,
				location: {
					href: 'https://page.example/app?x=1#h',
					origin: 'https://page.example',
					protocol: 'https:',
					host: 'page.example',
					hostname: 'page.example',
					port: '',
					pathname: '/app',
					search: '?x=1',
					hash: '#h',
				},
				crossOriginIsolated: true,
				matchMedia: (query: string) => {
					matchQueries.push(query);
					return {
						matches: query === '(min-width: 1000px)',
						media: query,
						onchange: null,
						addEventListener() {},
						removeEventListener() {},
						addListener() {},
						removeListener() {},
					};
				},
			},
			() => {
				expect(api.deviceFacts()).toEqual({
					userAgent: 'WebTest/1',
					hardwareConcurrency: 4,
					deviceMemory: 8,
					devicePixelRatio: 3,
					screenWidth: 1000,
					screenHeight: 700,
					locationHref: 'https://page.example/app?x=1#h',
					crossOriginIsolated: true,
				});
				const nav = api.navigator();
				expect(nav.userAgent).toBe('WebTest/1');
				expect(nav.hardwareConcurrency).toBe(4);
				expect(nav.deviceMemory).toBe(8);
				expect(api.screen().width).toBe(1000);
				expect(api.screen().availWidth).toBe(980);
				expect(api.matchMedia('(min-width: 1000px)').matches).toBe(true);
				expect(api.matchMedia('(max-width: 10px)').matches).toBe(false);
				expect(matchQueries).toEqual(['(min-width: 1000px)', '(max-width: 10px)']);
				const loc = api.location();
				expect(loc.href).toBe('https://page.example/app?x=1#h');
				expect(loc.origin).toBe('https://page.example');
				expect(loc.pathname).toBe('/app');
				expect(loc.searchParams.get('x')).toBe('1');
				expect(loc.toString()).toBe('https://page.example/app?x=1#h');
				expect(api.crossOriginIsolated()).toBe(true);
			},
		);
		expect(result).toBeUndefined();
	});

	it('gives safe defaults when screen, location and matchMedia are absent', () => {
		const api = createWebHost();
		expect(api.deviceFacts().screenWidth).toBe(0);
		expect(api.screen().width).toBe(0);
		expect(api.matchMedia('(pointer: coarse)').matches).toBe(false);
		const loc = api.location();
		expect(loc.href).toBe('');
		expect(loc.searchParams.toString()).toBe('');
		expect(api.crossOriginIsolated()).toBe(false);
	});

	it('delegates images, workers, channels and worker-side messaging', async () => {
		const api = createWebHost();
		const imageCalls: [unknown, unknown][] = [];
		const imageDataCalls: unknown[][] = [];
		const workerCalls: [unknown, unknown][] = [];
		const channelNames: string[] = [];
		const messages: unknown[][] = [];
		await installGlobalsAsync(
			{
				createImageBitmap: async (source: unknown, options: unknown) => {
					imageCalls.push([source, options]);
					return { width: 3, height: 2, close() {} };
				},
				ImageData: class {
					width: number;
					height: number;
					data: Uint8ClampedArray;
					colorSpace = 'srgb';
					constructor(dataOrWidth: Uint8ClampedArray | number, width: number, height?: number) {
						imageDataCalls.push([dataOrWidth, width, height]);
						if (typeof dataOrWidth === 'number') {
							this.width = dataOrWidth;
							this.height = width;
							this.data = new Uint8ClampedArray(dataOrWidth * width * 4);
						} else {
							this.width = width;
							this.height = height ?? 1;
							this.data = dataOrWidth;
						}
					}
				},
				Worker: class {
					constructor(script: unknown, options: unknown) {
						workerCalls.push([script, options]);
					}
				},
				MessageChannel: class {
					readonly port1 = { name: 'p1' };
					readonly port2 = { name: 'p2' };
				},
				BroadcastChannel: class {
					readonly name: string;
					constructor(name: string) {
						this.name = name;
						channelNames.push(name);
					}
				},
				postMessage: (...args: unknown[]) => messages.push(args),
				onmessage: null,
			},
			async () => {
				const blob = api.createBlob(['img']);
				const image = await api.createImageBitmap(blob, { resizeWidth: 4 });
				expect(image.width).toBe(3);
				expect(imageCalls).toEqual([[blob, { resizeWidth: 4 }]]);
				const data = api.createImageData(2, 3);
				expect(data.width).toBe(2);
				expect(data.height).toBe(3);
				expect(data.data.length).toBe(24);
				const fromData = await api.createImageBitmap(data, { premultiplyAlpha: 'none' });
				expect(fromData.width).toBe(3);
				expect(imageCalls.at(-1)).toEqual([data, { premultiplyAlpha: 'none' }]);
				const pixels = new Uint8ClampedArray(4);
				const explicit = api.createImageData(pixels, 1, 1);
				expect(explicit.data).toBe(pixels);
				expect(imageDataCalls).toEqual([
					[2, 3, undefined],
					[pixels, 1, 1],
				]);

				const script = new URL('https://example.com/worker.js');
				const worker = api.createWorker(script, { type: 'module', name: 'w' });
				expect(worker).toBeDefined();
				expect(workerCalls).toEqual([[script, { type: 'module', name: 'w' }]]);
				const channel = api.createMessageChannel();
				expect((channel.port1 as unknown as { name: string }).name).toBe('p1');
				expect((channel.port2 as unknown as { name: string }).name).toBe('p2');
				const broadcast = api.createBroadcastChannel('talk');
				expect(broadcast.name).toBe('talk');
				expect(channelNames).toEqual(['talk']);

				api.workerPostMessage('plain');
				const buffer = new ArrayBuffer(2);
				api.workerPostMessage({ b: buffer }, [buffer]);
				expect(messages).toEqual([['plain'], [{ b: buffer }, [buffer]]]);
				const handled: unknown[] = [];
				const handler = (data: unknown) => handled.push(data);
				api.workerSetMessageHandler(handler);
				const target = globalThis as unknown as {
					onmessage: ((event: { data: unknown }) => void) | null;
				};
				expect(typeof target.onmessage).toBe('function');
				target.onmessage?.({ data: 'in' });
				expect(handled).toEqual(['in']);
				api.workerSetMessageHandler(null);
				expect(target.onmessage).toBeNull();
				api.workerPostMessage('second', []);
				expect(messages.at(-1)).toEqual(['second', []]);
			},
		);
		expect(() => api.unsupported('document')).toThrow(/document/);
	});

	it('reads worker name and start options from the browser globals', () => {
		const api = createWebHost();
		const result = installGlobals(
			{ name: 'page-worker', __null3dStartOptions: '?mood=Night' },
			() => [api.workerName(), api.workerStartOptions()],
		);
		expect(result).toEqual(['page-worker', '?mood=Night']);
		const cleared = installGlobals({ name: '', __null3dStartOptions: undefined }, () => [
			api.workerName(),
			api.workerStartOptions(),
		]);
		expect(cleared).toEqual([undefined, undefined]);
	});
});

describe('web canvas creation', () => {
	it('creates a canvas with document and applies its options', () => {
		const api = createWebHost();
		const made: { tag?: string; canvas?: Record<string, unknown> } = {};
		const style: Record<string, unknown> = {};
		const canvas = {
			width: 300,
			height: 150,
			style,
			getContext: () => null,
		};
		const result = installGlobals(
			{
				document: {
					createElement(tag: string) {
						made.tag = tag;
						made.canvas = canvas;
						return canvas;
					},
				},
			},
			() =>
				api.createCanvas({
					width: 640,
					height: 360,
					style: { width: '50%', display: 'block' },
				}),
		);
		expect(made.tag).toBe('canvas');
		expect(result).toBe(canvas as never);
		expect(canvas.width).toBe(640);
		expect(canvas.height).toBe(360);
		expect(style).toEqual({ width: '50%', display: 'block' });
	});

	it('fails clearly without document', () => {
		const api = createWebHost();
		expect(() => installGlobals({ document: undefined }, () => api.createCanvas())).toThrow(
			/document/,
		);
	});
});
