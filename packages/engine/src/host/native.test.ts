import { describe, expect, it } from 'bun:test';
import { HostBlob, HostHeaders, HostImageBitmap, HostResponse, utf8Codec } from './helpers.ts';
import { createNativeHost, currentHost, host, isNativeHost } from './index.ts';
import type { HostCanvasConfiguration, NativeDeviceFacts, NativeHostHooks } from './types.ts';
import { HostURL, HostURLSearchParams } from './url.ts';

const DEFAULT_FACTS: NativeDeviceFacts = {
	userAgent: 'null3D-test/1',
	hardwareConcurrency: 3,
	deviceMemory: 6,
	devicePixelRatio: 2,
	screenWidth: 800,
	screenHeight: 600,
	locationHref: 'https://appassets.androidplatform.net/',
	crossOriginIsolated: true,
};

interface DecodeCall {
	readonly bytes: number[];
	readonly options: unknown;
}

interface StartedWorker {
	readonly id: number;
	readonly key: string;
	readonly onMessage: (data: unknown) => void;
	readonly onError: (message: string) => void;
	neverSaves?: boolean;
}

function createMock(overrides: Partial<NativeHostHooks> = {}) {
	const facts: NativeDeviceFacts = { ...DEFAULT_FACTS };
	const assets = new Map<string, Uint8Array>([
		['assets/model.bin', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])],
		['assets/data.json', new TextEncoder().encode('{"a":1}')],
	]);
	const logs: [string, string][] = [];
	const decodeCalls: DecodeCall[] = [];
	const readPaths: string[] = [];
	const rangeCalls: [string, number, number][] = [];
	const setTimeouts: [number, () => void][] = [];
	const frames = new Map<number, (time: number) => void>();
	const timers = new Map<number, () => void>();
	const microtasks: (() => void)[] = [];
	const startedWorkers: StartedWorker[] = [];
	const workerPosts: [number, unknown, Transferable[] | undefined][] = [];
	const terminated: number[] = [];
	const jobCalls: string[] = [];
	let workerHandler: ((data: unknown) => void) | undefined;
	let nextId = 100;
	const workerPostsMain: [unknown, Transferable[] | undefined][] = [];

	const hooks: NativeHostHooks = {
		now: () => 1234.5,
		requestFrame(callback) {
			const id = nextId++;
			frames.set(id, callback);
			return id;
		},
		cancelFrame(id) {
			frames.delete(id);
		},
		setTimeout(callback, delay) {
			const id = nextId++;
			setTimeouts.push([delay, callback]);
			timers.set(id, callback);
			return id;
		},
		clearTimeout(id) {
			timers.delete(id);
		},
		setInterval(callback, delay) {
			const id = nextId++;
			setTimeouts.push([delay, callback]);
			timers.set(id, callback);
			return id;
		},
		clearInterval(id) {
			timers.delete(id);
		},
		queueMicrotask(callback) {
			microtasks.push(callback);
		},
		log(level, message) {
			logs.push([level, message]);
		},
		readAsset(path) {
			readPaths.push(path);
			const bytes = assets.get(path);
			if (!bytes) throw new Error(`missing asset: ${path}`);
			return bytes.slice().buffer as ArrayBuffer;
		},
		readAssetRange(path, offset, length) {
			rangeCalls.push([path, offset, length]);
			const bytes = assets.get(path);
			if (!bytes) throw new Error(`missing asset: ${path}`);
			return bytes.slice(offset, offset + length).buffer as ArrayBuffer;
		},
		utf8Encode(text) {
			return new TextEncoder().encode(text ?? '').buffer as ArrayBuffer;
		},
		utf8Decode(bytes, fatal) {
			return new TextDecoder('utf-8', { fatal: fatal === true }).decode(new Uint8Array(bytes));
		},
		deviceFacts() {
			return facts;
		},
		async decodeImage(bytes, options) {
			decodeCalls.push({ bytes: Array.from(new Uint8Array(bytes)), options });
			return {
				width: 2,
				height: 1,
				format: 'rgba8-srgb',
				pixels: new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7, 8]).buffer as ArrayBuffer,
			};
		},
		startWorker(key, onMessage, onError, neverSaves) {
			const id = nextId++;
			startedWorkers.push({ id, key, onMessage, onError, neverSaves });
			return id;
		},
		postToWorker(id, data, transfer) {
			workerPosts.push([id, data, transfer]);
		},
		terminateWorker(id) {
			terminated.push(id);
		},
		postToMain(data, transfer) {
			workerPostsMain.push([data, transfer]);
		},
		setWorkerMessageHandler(handler) {
			workerHandler = handler;
		},
		setJobWorkersYielded(value) {
			jobCalls.push(`yield:${value}`);
			return true;
		},
		stopJobWorkersThroughControlBlock() {
			jobCalls.push('stop');
			return true;
		},
		wakeJobWorkers() {
			jobCalls.push('wake');
		},
		...overrides,
	};
	const restore = () => {
		const globals = globalThis as Record<string, unknown>;
		if (previous === undefined) Reflect.deleteProperty(globals, '__null3dHost');
		else globals.__null3dHost = previous;
	};
	const globals = globalThis as Record<string, unknown>;
	const previous = globals.__null3dHost;
	globals.__null3dHost = hooks;
	return {
		hooks,
		facts,
		assets,
		logs,
		decodeCalls,
		readPaths,
		rangeCalls,
		setTimeouts,
		frames,
		timers,
		microtasks,
		startedWorkers,
		workerPosts,
		workerPostsMain,
		terminated,
		jobCalls,
		workerHandler: () => workerHandler,
		nextId: () => nextId,
		restore,
		flush: () => {
			while (microtasks.length > 0) (microtasks.shift() as () => void)();
		},
	};
}

function withMock(
	run: (
		mock: ReturnType<typeof createMock>,
		api: ReturnType<typeof createNativeHost>,
	) => void | Promise<void>,
	overrides: Partial<NativeHostHooks> = {},
): Promise<void> {
	const mock = createMock(overrides);
	return Promise.resolve(run(mock, createNativeHost())).finally(() => mock.restore());
}

function restoreGlobals(names: readonly string[]): void {
	const globals = globalThis as Record<string, unknown>;
	for (const name of names) Reflect.deleteProperty(globals, name);
}

describe('host selection', () => {
	it('chooses the native host when the host hooks exist, and forwards through host', async () => {
		expect(isNativeHost()).toBe(false);
		expect(currentHost().kind).toBe('web');
		await withMock(async () => {
			expect(isNativeHost()).toBe(true);
			expect(currentHost().kind).toBe('native');
			expect(host.kind).toBe('native');
			expect(host.now()).toBe(1234.5);
		});
		expect(isNativeHost()).toBe(false);
		expect(currentHost().kind).toBe('web');
	});
});

describe('native clock, timers and log', () => {
	it('delegates the clock, frame requests, timers and microtasks to the hooks', async () => {
		await withMock(async (mock, api) => {
			expect(api.now()).toBe(1234.5);
			const frameTimes: number[] = [];
			const id = api.requestAnimationFrame((time) => frameTimes.push(time));
			expect(id).toBe(100);
			mock.frames.get(id)?.(12.5);
			expect(frameTimes).toEqual([12.5]);
			api.cancelAnimationFrame(id);
			expect(mock.frames.has(id)).toBe(false);

			const calls: string[] = [];
			const timerId = api.setTimeout((value: unknown) => calls.push(`t:${value}`), 5, 'x');
			expect(mock.setTimeouts.at(-1)?.[0]).toBe(5);
			mock.timers.get(timerId)?.();
			api.clearTimeout(timerId);
			expect(mock.timers.has(timerId)).toBe(false);
			const intervalId = api.setInterval(() => calls.push('i'), -4);
			expect(mock.setTimeouts.at(-1)?.[0]).toBe(0);
			api.clearInterval(intervalId);
			expect(mock.timers.has(intervalId)).toBe(false);
			let microtask = false;
			api.queueMicrotask(() => {
				microtask = true;
			});
			mock.flush();
			expect(microtask).toBe(true);
			expect(calls).toEqual(['t:x']);
			expect(() => api.setTimeout(42 as never)).toThrow(TypeError);
			expect(() => api.requestAnimationFrame(42 as never)).toThrow(TypeError);
			expect(() => api.queueMicrotask(42 as never)).toThrow(TypeError);
		});
	});

	it('formats log arguments and forwards the level', async () => {
		await withMock(async (mock, api) => {
			api.log('warn', 'value', { a: 1 }, undefined);
			expect(mock.logs).toEqual([['warn', 'value {"a":1} undefined']]);
		});
	});

	it('logs the reason of an error whose stack leaves it out, and names it once', async () => {
		await withMock(async (mock, api) => {
			const failure = new TypeError('no window');
			api.log('error', Object.assign(failure, { stack: 'draw@sketch.js:1:2' }));
			api.log('error', Object.assign(failure, { stack: 'TypeError: no window\n    at draw' }));
			expect(mock.logs).toEqual([
				['error', 'TypeError: no window\ndraw@sketch.js:1:2'],
				['error', 'TypeError: no window\n    at draw'],
			]);
		});
	});

	it('logs the cause of an error, also when two errors name each other', async () => {
		await withMock(async (mock, api) => {
			const cause = Object.assign(new Error('device lost'), { stack: 'submit@sketch.js:3:4' });
			const failure = Object.assign(new Error('no frame', { cause }), { stack: '' });
			cause.cause = failure;
			api.log('error', failure);
			expect(mock.logs).toEqual([
				['error', 'Error: no frame\nCaused by: Error: device lost\nsubmit@sketch.js:3:4'],
			]);
		});
	});
});

describe('native URLs and import.meta.url', () => {
	it('resolves and modifies URLs and search parameters', async () => {
		await withMock(async (_mock, api) => {
			const url = api.url('a/b?x=1#h', 'https://example.com/dir/page') as unknown as HostURL;
			expect(url).toBeInstanceOf(HostURL);
			expect(url.href).toBe('https://example.com/dir/a/b?x=1#h');
			expect(url.origin).toBe('https://example.com');
			expect(url.pathname).toBe('/dir/a/b');
			expect(url.searchParams.get('x')).toBe('1');
			url.searchParams.set('y', 'two words');
			expect(url.search).toBe('?x=1&y=two+words');
			expect(url.href).toContain('?x=1&y=two+words#h');
			url.search = '?z=3';
			expect(url.searchParams.get('x')).toBeNull();
			expect(url.searchParams.get('z')).toBe('3');
			expect(url.origin).toBe('https://example.com');
			expect((api.url('http://example.com:80/p') as unknown as HostURL).href).toBe(
				'http://example.com/p',
			);
			expect((api.url('https://example.com:8443/p') as unknown as HostURL).port).toBe('8443');
			expect((api.url('../x', 'https://example.com/a/b/c') as unknown as HostURL).pathname).toBe(
				'/a/x',
			);
			expect((api.url('https://example.com') as unknown as HostURL).pathname).toBe('/');

			const params = api.urlSearchParams('?a=1&a=2&b=hi+there') as unknown as HostURLSearchParams;
			expect(params).toBeInstanceOf(HostURLSearchParams);
			expect(params.get('a')).toBe('1');
			expect(params.getAll('a')).toEqual(['1', '2']);
			expect(params.get('b')).toBe('hi there');
			params.append('c', '!');
			params.set('a', '3');
			params.delete('b');
			expect(params.toString()).toBe('a=3&c=%21');
			expect(params.has('a')).toBe(true);
			expect([...params.entries()]).toEqual([
				['a', '3'],
				['c', '!'],
			]);
			const fromArray = api.urlSearchParams([
				['k', 'v'],
				['k', 'w'],
			] as never) as unknown as HostURLSearchParams;
			expect(fromArray.getAll('k')).toEqual(['v', 'w']);
			expect(fromArray.toString()).toBe('k=v&k=w');
		});
	});

	it('reads import.meta.url from the native global and falls back to the app base', async () => {
		await withMock(async (_mock, api) => {
			const globals = globalThis as Record<string, unknown>;
			try {
				globals.__null3dImportMetaUrl =
					'https://appassets.androidplatform.net/sketch.js?mood=Night';
				expect(api.importMetaUrl()).toBe(
					'https://appassets.androidplatform.net/sketch.js?mood=Night',
				);
				Reflect.deleteProperty(globals, '__null3dImportMetaUrl');
				globals.__null3dStartOptions = '?mood=Night';
				expect(api.importMetaUrl()).toBe('https://appassets.androidplatform.net/?mood=Night');
			} finally {
				restoreGlobals(['__null3dImportMetaUrl', '__null3dStartOptions']);
			}
		});
	});
});

describe('native assets and fetch', () => {
	it('reads app assets by resolved path and rejects network URLs', async () => {
		await withMock(async (mock, api) => {
			const bytes = new Uint8Array(
				await api.readAsset('https://appassets.androidplatform.net/assets/model.bin'),
			);
			expect([...bytes]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
			expect(mock.readPaths).toEqual(['assets/model.bin']);
			const relative = new Uint8Array(await api.readAsset('assets/model.bin?ignored=1#hash'));
			expect(relative.length).toBe(8);
			expect(mock.readPaths).toEqual(['assets/model.bin', 'assets/model.bin']);
			await api.readAsset('assets/my%20file.bin').catch(() => undefined);
			expect(mock.readPaths.at(-1)).toBe('assets/my file.bin');

			await expect(api.readAsset('https://example.com/file.bin')).rejects.toThrow(
				/https:\/\/example\.com\/file\.bin/,
			);
			await expect(api.readAsset('file:///etc/passwd')).rejects.toThrow(/file:\/\/\/etc\/passwd/);

			const piece = new Uint8Array(await api.readAssetRange('assets/model.bin', 2, 3));
			expect([...piece]).toEqual([3, 4, 5]);
			expect(mock.rangeCalls).toEqual([['assets/model.bin', 2, 3]]);
			await expect(api.readAssetRange('assets/model.bin', -1, 1)).rejects.toThrow(/non-negative/);
			await expect(api.readAssetRange('assets/model.bin', 0, 1.5)).rejects.toThrow(/non-negative/);
		});
	});

	it('serves app asset fetches as responses and rejects network fetches', async () => {
		await withMock(async (mock, api) => {
			const response = await api.fetch('https://appassets.androidplatform.net/assets/data.json');
			expect(response.ok).toBe(true);
			expect(response.status).toBe(200);
			expect(response.statusText).toBe('OK');
			expect(response.url).toBe('https://appassets.androidplatform.net/assets/data.json');
			expect(response.headers.get('content-type')).toBe('application/json');
			expect(response.headers.get('content-length')).toBe('7');
			expect(await response.json()).toEqual({ a: 1 });
			const clone = response.clone();
			expect(await clone.text()).toBe('{"a":1}');
			const blob = await response.blob();
			expect(blob.size).toBe(7);
			expect(blob.type).toBe('application/json');
			expect(await blob.text()).toBe('{"a":1}');
			const typed = await api
				.createResponse('text', {
					headers: { 'content-type': 'text/plain' },
				})
				.blob();
			expect(typed.type).toBe('text/plain');
			expect(mock.readPaths).toEqual(['assets/data.json']);

			const head = await api.fetch('assets/data.json', { method: 'HEAD' });
			expect(head.headers.get('content-length')).toBe('7');
			expect(await head.arrayBuffer()).toEqual(new ArrayBuffer(0));

			await expect(api.fetch('https://example.com/data.json')).rejects.toThrow(
				/https:\/\/example\.com\/data\.json/,
			);
			const controller = api.createAbortController();
			controller.abort('stop now');
			await expect(api.fetch('assets/data.json', { signal: controller.signal })).rejects.toBe(
				'stop now',
			);
		});
	});

	it('routes network fetches through the network hook group and keeps assets local', async () => {
		const requests: unknown[] = [];
		await withMock(
			async (_mock, api) => {
				expect(api.network.available()).toBe(true);
				expect(api.fetch).toBeFunction();
				const response = await api.fetch('https://example.com/data.json', {
					headers: { Range: 'bytes=1-2' },
				});
				expect(requests).toEqual([
					{
						id: 1,
						method: 'GET',
						url: 'https://example.com/data.json',
						headers: [['range', 'bytes=1-2']],
					},
				]);
				expect(response.status).toBe(206);
				expect(response.url).toBe('https://example.com/final.json');
				expect(response.redirected).toBe(true);
				expect(response.clone().redirected).toBe(true);
				expect(await response.text()).toBe('{"ok":true}');
				expect(api.createResponse('x').redirected).toBe(false);
				await expect(api.readAsset('https://example.com/data.json')).rejects.toThrow(
					/use fetch for network URLs/,
				);
			},
			{
				network: {
					async networkFetch(request) {
						requests.push(request);
						return {
							status: 206,
							statusText: 'Partial Content',
							finalUrl: 'https://example.com/final.json',
							redirected: true,
							headers: [['content-type', 'application/json']],
							body: new TextEncoder().encode('{"ok":true}').buffer as ArrayBuffer,
						};
					},
					networkCancel() {},
				},
			},
		);
	});
});

describe('native text, copies and web-like helpers', () => {
	it('delegates UTF-8 and performs base64 in TypeScript', async () => {
		await withMock(async (_mock, api) => {
			const encoded = api.utf8Encode('hé ✓');
			expect(encoded).toBeInstanceOf(Uint8Array);
			expect(api.utf8Decode(encoded)).toBe('hé ✓');
			const wrapped = new Uint8Array(encoded.length + 2);
			wrapped.set(encoded, 1);
			expect(api.utf8Decode(wrapped.subarray(1, encoded.length + 1))).toBe('hé ✓');
			expect(() => api.utf8Decode(new Uint8Array([0xff]), true)).toThrow(TypeError);
			expect(api.utf8Encode()).toEqual(new Uint8Array(0));

			expect(api.encodeBase64('hello')).toBe('aGVsbG8=');
			expect(api.decodeBase64('aGVsbG8=')).toBe('hello');
			expect(api.decodeBase64('aGVs bG8')).toBe('hello');
			expect(api.decodeBase64('YQ')).toBe('a');
			expect(() => api.encodeBase64('€')).toThrow(/Latin1/);
			expect(() => api.decodeBase64('a')).toThrow(/encoded/);
			expect(() => api.decodeBase64('**')).toThrow(/encoded/);
			for (const invalid of ['AB=', 'AA=A', 'YQ=', '====', 'A']) {
				let error: Error | undefined;
				try {
					api.decodeBase64(invalid);
				} catch (failure) {
					error = failure as Error;
				}
				expect(error?.name).toBe('InvalidCharacterError');
				expect(() => api.decodeBase64(invalid)).toThrow(/encoded/);
			}
			const valid = 'hello world!';
			const encodedValid = api.encodeBase64(valid);
			expect(api.decodeBase64(encodedValid)).toBe(valid);
			expect(api.decodeBase64(encodedValid)).toBe(globalThis.atob(encodedValid));
		});
	});

	it('clones structured values and transfers buffers', async () => {
		await withMock(async (_mock, api) => {
			const shared = { shared: true };
			const cycle: Record<string, unknown> = { name: 'cycle' };
			cycle.self = cycle;
			const buffer = new Uint8Array([1, 2, 3, 4]).buffer;
			const value = {
				map: new Map([['a', 1]]),
				set: new Set([shared]),
				date: new Date(123),
				regex: /ab+c/gi,
				error: new TypeError('bad'),
				buffer,
				view: new DataView(buffer, 1, 2),
				typed: new Int32Array(buffer, 0, 1),
				cycle,
				undef: undefined,
			};
			const cloned = api.clone(value);
			expect(cloned.map).not.toBe(value.map);
			expect(cloned.map.get('a')).toBe(1);
			expect(cloned.set).not.toBe(value.set);
			expect(cloned.date.getTime()).toBe(123);
			expect(cloned.regex.source).toBe('ab+c');
			expect(cloned.error).toBeInstanceOf(TypeError);
			expect(cloned.buffer).not.toBe(buffer);
			expect([...new Uint8Array(cloned.buffer)]).toEqual([1, 2, 3, 4]);
			expect(cloned.view.buffer).toBe(cloned.buffer);
			expect(cloned.view.byteOffset).toBe(1);
			expect(cloned.view.byteLength).toBe(2);
			expect(cloned.typed.buffer).toBe(cloned.buffer);
			expect(cloned.cycle.self).toBe(cloned.cycle);
			expect(cloned.undef).toBeUndefined();

			const transfer = new Uint8Array([9, 8, 7]).buffer;
			const moved = api.clone({ buffer: transfer }, { transfer: [transfer] });
			expect([...new Uint8Array(moved.buffer)]).toEqual([9, 8, 7]);
			expect(transfer.byteLength).toBe(0);
			expect(() => api.clone({ fn: () => 1 })).toThrow(/clon/i);
			expect(() => api.clone({ buffer: transfer }, { transfer: [transfer, transfer] })).toThrow(
				/more than once/,
			);

			const cyclic = new TypeError('bad');
			cyclic.cause = cyclic;
			const clonedCyclic = api.clone(cyclic);
			expect(clonedCyclic).toBeInstanceOf(TypeError);
			expect(clonedCyclic.cause).toBe(clonedCyclic);

			const repeatedDate = new Date(123);
			const repeatedRegex = /ab+c/gi;
			const repeatedError = new RangeError('range');
			const repeated = api.clone({
				firstDate: repeatedDate,
				secondDate: repeatedDate,
				firstRegex: repeatedRegex,
				secondRegex: repeatedRegex,
				firstError: repeatedError,
				secondError: repeatedError,
			});
			expect(repeated.firstDate).not.toBe(repeatedDate);
			expect(repeated.firstDate).toBe(repeated.secondDate);
			expect(repeated.firstRegex).not.toBe(repeatedRegex);
			expect(repeated.firstRegex).toBe(repeated.secondRegex);
			expect(repeated.firstError).not.toBe(repeatedError);
			expect(repeated.firstError).toBe(repeated.secondError);

			// The native host's contexts share no memory, so shared memory and WebAssembly objects
			// are refused rather than copied into something that no longer shares.
			const sharedBuffer = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer;
			const empty = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
			for (const unshareable of [
				sharedBuffer,
				new Int32Array(sharedBuffer, 4, 2),
				{ nested: [new DataView(sharedBuffer)] },
				new WebAssembly.Memory({ initial: 1 }),
				new WebAssembly.Module(empty),
			])
				expect(() => api.clone(unshareable)).toThrow(
					expect.objectContaining({ name: 'DataCloneError' }),
				);

			const unused = new Uint8Array([5, 6]).buffer;
			expect(api.clone({ value: 1 }, { transfer: [unused] })).toEqual({ value: 1 });
			expect(unused.byteLength).toBe(0);

			for (const viewFirst of [true, false]) {
				const buffer = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
				const view = new Uint8Array(buffer, 2, 3);
				const moved = api.clone(viewFirst ? { view, buffer } : { buffer, view }, {
					transfer: [buffer],
				});
				expect(buffer.byteLength).toBe(0);
				expect(moved.view.buffer).toBe(moved.buffer);
				expect(moved.view.byteOffset).toBe(2);
				expect(moved.view.length).toBe(3);
				expect([...moved.view]).toEqual([3, 4, 5]);
				expect([...new Uint8Array(moved.buffer)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
			}
			const dataBuffer = new Uint8Array([8, 7, 6, 5, 4, 3, 2, 1]).buffer;
			const dataView = new DataView(dataBuffer, 2, 3);
			const movedData = api.clone({ view: dataView }, { transfer: [dataBuffer] });
			expect(dataBuffer.byteLength).toBe(0);
			expect(movedData.view instanceof DataView).toBe(true);
			expect(movedData.view.byteOffset).toBe(2);
			expect(movedData.view.byteLength).toBe(3);
			expect([...new Uint8Array(movedData.view.buffer)]).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
			const viewBuffer = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
			const firstView = new Uint8Array(viewBuffer, 1, 2);
			const secondView = new DataView(viewBuffer, 3, 2);
			const movedRepeated = api.clone(
				{ first: firstView, second: secondView },
				{ transfer: [viewBuffer] },
			);
			expect(viewBuffer.byteLength).toBe(0);
			expect(movedRepeated.first.buffer).toBe(movedRepeated.second.buffer);
			expect(movedRepeated.first.byteOffset).toBe(1);
			expect(movedRepeated.first.length).toBe(2);
			expect(movedRepeated.second.byteOffset).toBe(3);
			expect(movedRepeated.second.byteLength).toBe(2);
		});
	});

	it('builds blobs, headers, responses and abort controllers', async () => {
		await withMock(async (_mock, _api) => {
			const api = createNativeHost();
			const blob = api.createBlob(['hé', new Uint8Array([0, 1])], { type: 'Text/Plain' });
			expect(blob).toBeInstanceOf(HostBlob);
			expect(blob.type).toBe('text/plain');
			expect(blob.size).toBe(5);
			expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([104, 195, 169, 0, 1]);
			expect(await blob.text()).toBe('hé\u0000\u0001');
			const slice = blob.slice(1, -1);
			expect(slice.size).toBe(3);
			expect(await slice.text()).toBe('é\u0000');
			expect(slice.type).toBe('');
			expect(await api.createBlob([blob.slice(0, 1)]).text()).toBe('h');

			const headers = api.createHeaders([
				['Content-Type', 'application/json'],
				['X-A', '1'],
			]);
			expect(headers).toBeInstanceOf(HostHeaders);
			expect(() => api.createHeaders('X-A: 1' as never)).toThrow(TypeError);
			expect(headers.get('content-type')).toBe('application/json');
			headers.append('x-a', '2');
			expect(headers.get('X-A')).toBe('1, 2');
			headers.set('X-A', '3');
			expect(headers.get('x-a')).toBe('3');
			expect([...headers.entries()]).toEqual([
				['content-type', 'application/json'],
				['x-a', '3'],
			]);
			expect(headers.has('X-A')).toBe(true);
			headers.delete('x-a');
			expect(headers.has('x-a')).toBe(false);
			expect(headers.get('missing')).toBeNull();
			const fromArray = api.createHeaders([
				['A', '1'],
				['B', '2'],
			]);
			expect([...fromArray.keys()]).toEqual(['a', 'b']);
			expect([...fromArray.values()]).toEqual(['1', '2']);
			const seen: string[] = [];
			fromArray.forEach((value, name) => {
				seen.push(`${name}=${value}`);
			});
			expect(seen).toEqual(['a=1', 'b=2']);

			const response = api.createResponse('{"x":1}', {
				status: 201,
				statusText: 'Made',
				headers: { 'Content-Type': 'application/json' },
			});
			expect(response).toBeInstanceOf(HostResponse);
			expect(response.ok).toBe(true);
			expect(response.status).toBe(201);
			expect(response.statusText).toBe('Made');
			expect(response.body).toBeInstanceOf(HostBlob);
			expect(await (response.body as HostBlob).text()).toBe('{"x":1}');
			expect(await response.json()).toEqual({ x: 1 });
			const clone = response.clone();
			expect(await clone.text()).toBe('{"x":1}');
			expect(() => api.createResponse('x', { status: 99 })).toThrow(RangeError);
			expect(api.createResponse(null, { status: 404 }).ok).toBe(false);

			const controller = api.createAbortController();
			const reasons: unknown[] = [];
			let onceCalls = 0;
			const listener = () => reasons.push(controller.signal.reason);
			controller.signal.addEventListener('abort', listener);
			controller.signal.addEventListener(
				'abort',
				() => {
					onceCalls += 1;
				},
				{ once: true },
			);
			expect(controller.signal.aborted).toBe(false);
			controller.signal.throwIfAborted();
			controller.abort('why');
			expect(controller.signal.aborted).toBe(true);
			expect(controller.signal.reason).toBe('why');
			expect(reasons).toEqual(['why']);
			expect(onceCalls).toBe(1);
			expect(() => controller.signal.throwIfAborted()).toThrow('why');
			controller.abort('again');
			expect(controller.signal.reason).toBe('why');
			expect(onceCalls).toBe(1);
			controller.signal.removeEventListener('abort', listener);
			const empty = api.createAbortController();
			empty.abort();
			expect((empty.signal.reason as Error).name).toBe('AbortError');
		});
	});
});

describe('native device facts', () => {
	it('maps device facts to navigator, screen, matchMedia, location and isolation', async () => {
		await withMock(async (_mock, api) => {
			expect(api.deviceFacts()).toEqual({
				userAgent: 'null3D-test/1',
				hardwareConcurrency: 3,
				deviceMemory: 6,
				devicePixelRatio: 2,
				screenWidth: 800,
				screenHeight: 600,
				locationHref: 'https://appassets.androidplatform.net/',
				crossOriginIsolated: true,
			});
			const nav = api.navigator();
			expect(nav.userAgent).toBe('null3D-test/1');
			expect(nav.hardwareConcurrency).toBe(3);
			expect(nav.deviceMemory).toBe(6);
			expect(nav.gpu).toBeUndefined();
			expect(() => nav.getGamepads?.()).toThrow(/navigator\.getGamepads/);
			const screen = api.screen();
			expect(screen.width).toBe(800);
			expect(screen.height).toBe(600);
			expect(screen.availWidth).toBe(800);
			expect(api.matchMedia('(min-width: 800px)').matches).toBe(true);
			expect(api.matchMedia('(max-width: 700px)').matches).toBe(false);
			expect(api.matchMedia('(min-width: 800px) and (max-width: 900px)').matches).toBe(true);
			expect(api.matchMedia('(pointer: coarse)').matches).toBe(false);
			expect(api.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(false);
			expect(api.matchMedia('(unknown-feature: yes)').matches).toBe(false);
			const loc = api.location();
			expect(loc.href).toBe('https://appassets.androidplatform.net/');
			expect(loc.origin).toBe('https://appassets.androidplatform.net');
			expect(loc.protocol).toBe('https:');
			expect(loc.host).toBe('appassets.androidplatform.net');
			expect(loc.pathname).toBe('/');
			expect(loc.search).toBe('');
			expect(loc.toString()).toBe('https://appassets.androidplatform.net/');
			expect(api.crossOriginIsolated()).toBe(true);
			expect(() => api.unsupported('document')).toThrow(/document/);
		});
	});

	it('exposes the WebGPU binding that the native host installed on navigator', async () => {
		const globals = globalThis as Record<string, unknown>;
		const saved = Object.getOwnPropertyDescriptor(globals, 'navigator');
		const gpu = { requestAdapter() {} };
		Object.defineProperty(globals, 'navigator', {
			value: { gpu },
			writable: true,
			configurable: true,
		});
		try {
			await withMock(async (_mock, api) => {
				expect(api.navigator().gpu).toBe(gpu);
			});
		} finally {
			if (saved === undefined) Reflect.deleteProperty(globals, 'navigator');
			else Object.defineProperty(globals, 'navigator', saved);
		}
	});

	it('reads location query parameters and optional facts', async () => {
		const facts: NativeDeviceFacts = {
			userAgent: 'agent',
			hardwareConcurrency: 1,
			devicePixelRatio: 1,
			screenWidth: 360,
			screenHeight: 640,
			locationHref: 'https://appassets.androidplatform.net/app/index.html?mode=Night#top',
			crossOriginIsolated: false,
			pointerCoarse: true,
			prefersReducedMotion: true,
			colorScheme: 'dark',
		};
		await withMock(
			async (_mock, api) => {
				const current = api.deviceFacts();
				expect('deviceMemory' in current).toBe(false);
				expect(api.crossOriginIsolated()).toBe(false);
				const loc = api.location();
				expect(loc.origin).toBe('https://appassets.androidplatform.net');
				expect(loc.pathname).toBe('/app/index.html');
				expect(loc.search).toBe('?mode=Night');
				expect(loc.searchParams.get('mode')).toBe('Night');
				expect(loc.hash).toBe('#top');
				expect(api.deviceFacts().pointerCoarse).toBe(true);
				expect(api.matchMedia('(pointer: coarse)').matches).toBe(true);
				expect(api.matchMedia('(pointer: fine)').matches).toBe(false);
				expect(api.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(true);
				expect(api.matchMedia('(prefers-color-scheme: dark)').matches).toBe(true);
				expect(api.matchMedia('(prefers-color-scheme: light)').matches).toBe(false);
				const params = api.urlSearchParams() as unknown as HostURLSearchParams;
				expect(params.toString()).toBe('');
			},
			{ deviceFacts: () => facts },
		);
	});
});

describe('native images', () => {
	it('wraps decodeImage as createImageBitmap and maps its options', async () => {
		await withMock(async (mock, api) => {
			const blob = api.createBlob([new Uint8Array([9, 8, 7, 6])]);
			const options: ImageBitmapOptions = {
				premultiplyAlpha: 'none',
				colorSpaceConversion: 'default',
				imageOrientation: 'flipY',
				resizeWidth: 20,
				resizeHeight: 10,
				resizeQuality: 'high',
			};
			const image = await api.createImageBitmap(blob, options);
			expect(mock.decodeCalls).toEqual([
				{
					bytes: [9, 8, 7, 6],
					options: {
						premultiplyAlpha: 'none',
						colorSpaceConversion: 'default',
						imageOrientation: 'flipY',
						resizeWidth: 20,
						resizeHeight: 10,
						resizeQuality: 'high',
					},
				},
			]);
			expect(image.width).toBe(2);
			expect(image.height).toBe(1);
			expect(image.format).toBe('rgba8-srgb');
			expect([...(image.data as Uint8ClampedArray)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
			image.close();
			expect((image as unknown as HostImageBitmap).isClosed).toBe(true);

			const view = new Uint8Array([0, 4, 5, 6, 0]).subarray(1, 4);
			await api.createImageBitmap(view, { premultiplyAlpha: 'premultiply' });
			expect(mock.decodeCalls.at(-1)?.bytes).toEqual([4, 5, 6]);
			expect(mock.decodeCalls.at(-1)?.options).toEqual({ premultiplyAlpha: 'premultiply' });
			await api.createImageBitmap(new Uint8Array([1, 2]).buffer);
			expect(mock.decodeCalls.at(-1)?.bytes).toEqual([1, 2]);

			const before = mock.decodeCalls.length;
			const resized = await api.createImageBitmap(image, {
				resizeWidth: 4,
				resizeHeight: 2,
				resizeQuality: 'high',
			});
			expect(mock.decodeCalls.length).toBe(before);
			expect(resized.width).toBe(4);
			expect(resized.height).toBe(2);
			expect(resized.data?.length).toBe(32);
			expect([...(resized.data as Uint8ClampedArray).slice(0, 4)]).toEqual([1, 2, 3, 4]);
			expect([...(resized.data as Uint8ClampedArray).slice(28, 32)]).toEqual([5, 6, 7, 8]);

			await expect(
				api.createImageBitmap(blob, { imageOrientation: 'none' as never }),
			).rejects.toThrow(/imageOrientation/);
			await expect(api.createImageBitmap(blob, { resizeQuality: 'pixelated' })).rejects.toThrow(
				/resizeQuality/,
			);
			await expect(api.createImageBitmap({} as never)).rejects.toThrow(/createImageBitmap/);
		});
	});

	it('accepts ImageData pixels and applies bitmap options without decoding', async () => {
		await withMock(async (mock, api) => {
			const source = new Uint8ClampedArray([100, 200, 0, 128, 10, 20, 30, 255]);
			const image = api.createImageData(source, 2, 1);
			const before = mock.decodeCalls.length;
			const premultiplied = await api.createImageBitmap(image, {
				premultiplyAlpha: 'premultiply',
				colorSpaceConversion: 'none',
			});
			expect(mock.decodeCalls.length).toBe(before);
			expect(premultiplied.width).toBe(2);
			expect(premultiplied.height).toBe(1);
			expect(premultiplied.format).toBe('rgba8');
			expect([...(premultiplied.data as Uint8ClampedArray)]).toEqual([
				50, 100, 0, 128, 10, 20, 30, 255,
			]);
			expect([...source]).toEqual([100, 200, 0, 128, 10, 20, 30, 255]);

			const resized = await api.createImageBitmap(image, {
				resizeWidth: 1,
				resizeHeight: 1,
				colorSpaceConversion: 'default',
			});
			expect(mock.decodeCalls.length).toBe(before);
			expect(resized.width).toBe(1);
			expect(resized.height).toBe(1);
			expect(resized.format).toBe('rgba8-srgb');
			expect([...(resized.data as Uint8ClampedArray)]).toEqual([100, 200, 0, 128]);

			await expect(
				api.createImageBitmap({
					width: 2,
					height: 2,
					data: new Uint8ClampedArray(4),
					colorSpace: 'srgb',
				}),
			).rejects.toThrow(/pixel data/);
		});
	});

	it('creates ImageData from a size or pixels', async () => {
		await withMock(async (_mock, api) => {
			const blank = api.createImageData(2, 3);
			expect(blank.width).toBe(2);
			expect(blank.height).toBe(3);
			expect(blank.data.length).toBe(24);
			expect(blank.colorSpace).toBe('srgb');
			const pixels = new Uint8ClampedArray([1, 2, 3, 4]);
			const image = api.createImageData(pixels, 1, 1);
			expect(image.data).toBe(pixels);
			expect(image.width).toBe(1);
			expect(() => api.createImageData(new Uint8ClampedArray(3), 1, 1)).toThrow(RangeError);
		});
	});
});

describe('native workers and messages', () => {
	it('starts a worker from its URL key and relays messages, errors and termination', async () => {
		await withMock(async (mock, api) => {
			const worker = api.createWorker(
				'https://appassets.androidplatform.net/worker.js?worker=gltf',
				{ type: 'module', name: 'null3d-gltf' },
			);
			expect(mock.startedWorkers).toHaveLength(1);
			const started = mock.startedWorkers[0] as StartedWorker;
			expect(started.key).toBe('gltf');
			expect(started.id).toBe(100);

			const received: unknown[] = [];
			started.onMessage('early');
			worker.onmessage = (event) => received.push(event.data);
			expect(received).toEqual(['early']);
			const listenerEvents: unknown[] = [];
			const listener = (event: { data?: unknown }) => listenerEvents.push(event.data);
			worker.addEventListener('message', listener as never);
			started.onMessage('later');
			expect(received).toEqual(['early', 'later']);
			expect(listenerEvents).toEqual(['later']);
			worker.removeEventListener('message', listener as never);
			started.onMessage('after');
			expect(listenerEvents).toEqual(['later']);

			const buffer = new ArrayBuffer(4);
			worker.postMessage({ value: 1 }, [buffer]);
			worker.postMessage('plain');
			expect(mock.workerPosts).toEqual([
				[100, { value: 1 }, [buffer]],
				[100, 'plain', undefined],
			]);

			const errors: string[] = [];
			const errorListener = (event: { message?: string }) =>
				errors.push(`listener:${event.message}`);
			worker.addEventListener('error', errorListener as never);
			let prevented = false;
			worker.onerror = (event) => {
				event.preventDefault();
				prevented = true;
				errors.push(`handler:${event.message}`);
			};
			started.onError('boom');
			expect(errors).toEqual(['handler:boom', 'listener:boom']);
			expect(prevented).toBe(true);

			worker.terminate();
			worker.terminate();
			expect(mock.terminated).toEqual([100]);
			worker.postMessage('ignored');
			expect(mock.workerPosts).toHaveLength(2);

			const relative = api.createWorker('worker.js?worker=task');
			expect(mock.startedWorkers.at(-1)?.key).toBe('task');
			relative.terminate();
			expect(() => api.createWorker('https://appassets.androidplatform.net/worker.js')).toThrow(
				/worker key.*worker\.js/,
			);
		});
	});

	it('tells the host which workers belong to the engine and never save', async () => {
		await withMock(async (mock, api) => {
			api.createWorker('worker.js?worker=gltf', { type: 'module', name: 'null3d-gltf' });
			api.createWorker('worker.js?worker=save', { type: 'module', name: 'save' });
			api.createWorker('worker.js?worker=save');
			// This one runs the code of the game itself.
			api.createWorker('worker.js?worker=sketch', { type: 'module', name: 'null3d-sketch' });
			const never = mock.startedWorkers.map((worker) => worker.neverSaves);
			expect(never).toEqual([true, false, false, false]);
		});
	});

	it('buffers worker errors until a handler is set and reports missing hooks', async () => {
		await withMock(async (mock, api) => {
			const worker = api.createWorker('worker.js?worker=panic');
			const started = mock.startedWorkers[0] as StartedWorker;
			started.onError('failed early');
			const errors: string[] = [];
			worker.onerror = (event) => errors.push(event.message);
			expect(errors).toEqual(['failed early']);
		});
		const saved = (globalThis as Record<string, unknown>).__null3dHost;
		try {
			(globalThis as Record<string, unknown>).__null3dHost = {
				now: () => 0,
			};
			const api = createNativeHost();
			expect(() => api.workerPostMessage('x')).toThrow(/worker/);
			expect(() => api.workerSetMessageHandler(() => {})).toThrow(/worker/);
			expect(() => api.createWorker('worker.js?worker=x')).toThrow(/cannot start workers/);
		} finally {
			if (saved === undefined) Reflect.deleteProperty(globalThis, '__null3dHost');
			else (globalThis as Record<string, unknown>).__null3dHost = saved;
		}
	});

	it('exposes the worker-side hooks, name and start options', async () => {
		await withMock(async (mock, api) => {
			const globals = globalThis as Record<string, unknown>;
			try {
				globals.__null3dWorkerName = 'gltf-worker';
				globals.__null3dStartOptions = '?mood=Night';
				expect(api.workerName()).toBe('gltf-worker');
				expect(api.workerStartOptions()).toBe('?mood=Night');
				const buffer = new ArrayBuffer(4);
				api.workerPostMessage({ n: 1 }, [buffer]);
				api.workerPostMessage('plain');
				const optionsBuffer = new ArrayBuffer(2);
				api.workerPostMessage({ n: 2 }, { transfer: [optionsBuffer] });
				expect(mock.workerPostsMain).toEqual([
					[{ n: 1 }, [buffer]],
					['plain', undefined],
					[{ n: 2 }, [optionsBuffer]],
				]);
				const handled: unknown[] = [];
				api.workerSetMessageHandler((data) => handled.push(data));
				mock.workerHandler()?.('in');
				expect(handled).toEqual(['in']);
				api.workerSetMessageHandler(null);
				mock.workerHandler()?.('ignored');
				expect(handled).toEqual(['in']);
			} finally {
				restoreGlobals(['__null3dWorkerName', '__null3dStartOptions']);
			}
		});
	});

	it('delivers MessageChannel messages asynchronously with structured copies', async () => {
		await withMock(async (mock, api) => {
			const channel = api.createMessageChannel();
			const received: unknown[] = [];
			channel.port1.onmessage = (event) => received.push(event.data);
			const message = { value: 1 };
			channel.port2.postMessage(message);
			message.value = 2;
			expect(received).toEqual([]);
			mock.flush();
			expect(received).toEqual([{ value: 1 }]);

			const listenerEvents: unknown[] = [];
			const listener = (event: { data?: unknown }) => listenerEvents.push(event.data);
			channel.port1.addEventListener('message', listener as never);
			channel.port2.postMessage('two');
			mock.flush();
			expect(listenerEvents).toEqual(['two']);
			channel.port1.removeEventListener('message', listener as never);
			channel.port2.postMessage('three');
			mock.flush();
			expect(listenerEvents).toEqual(['two']);

			channel.port1.onmessage = null;
			channel.port2.postMessage('queued');
			mock.flush();
			channel.port1.onmessage = (event) => received.push(event.data);
			expect(received).toEqual([{ value: 1 }, 'two', 'three', 'queued']);

			channel.port1.close?.();
			channel.port2.postMessage('dropped');
			mock.flush();
			expect(received).toEqual([{ value: 1 }, 'two', 'three', 'queued']);
		});
	});

	it('transfers ImageBitmap values through a same-context MessageChannel', async () => {
		await withMock(async (mock, api) => {
			const channel = api.createMessageChannel();
			const received: unknown[] = [];
			channel.port1.onmessage = (event) => received.push(event.data);
			const image = new HostImageBitmap(
				2,
				1,
				new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7, 8]),
				'bgra8',
			);
			const buffer = new Uint8Array([9, 10]).buffer;
			channel.port2.postMessage({ image, buffer, label: 'same' }, [image, buffer]);
			expect(image.isClosed).toBe(true);
			expect(buffer.byteLength).toBe(0);
			expect(received).toEqual([]);
			mock.flush();
			const payload = received[0] as {
				image: HostImageBitmap;
				buffer: ArrayBuffer;
				label: string;
			};
			expect(payload.label).toBe('same');
			expect(payload.image).toBeInstanceOf(HostImageBitmap);
			expect(payload.image.width).toBe(2);
			expect(payload.image.height).toBe(1);
			expect(payload.image.format).toBe('bgra8');
			expect([...payload.image.data]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
			expect([...new Uint8Array(payload.buffer)]).toEqual([9, 10]);
		});
	});

	it('uses native broadcast hooks for cross-context channels', async () => {
		const opened: { id: number; name: string; onMessage: (data: unknown) => void }[] = [];
		const posts: [number, unknown][] = [];
		const closed: number[] = [];
		await withMock(
			async (_mock, api) => {
				const a = api.createBroadcastChannel('topic');
				const b = api.createBroadcastChannel('topic');
				expect(opened.map(({ id, name }) => ({ id, name }))).toEqual([
					{ id: 1, name: 'topic' },
					{ id: 2, name: 'topic' },
				]);
				const seenA: unknown[] = [];
				const seenB: unknown[] = [];
				a.onmessage = (event) => seenA.push(event.data);
				b.onmessage = (event) => seenB.push(event.data);
				a.postMessage({ n: 1 });
				expect(posts).toEqual([[1, { n: 1 }]]);
				opened[1]?.onMessage({ n: 1 });
				expect(seenA).toEqual([]);
				expect(seenB).toEqual([{ n: 1 }]);
				const listenerSeen: unknown[] = [];
				const listener = (event: { data?: unknown }) => listenerSeen.push(event.data);
				b.addEventListener('message', listener as never);
				opened[1]?.onMessage('both');
				expect(seenB).toEqual([{ n: 1 }, 'both']);
				expect(listenerSeen).toEqual(['both']);
				b.removeEventListener('message', listener as never);
				opened[1]?.onMessage('one');
				expect(listenerSeen).toEqual(['both']);
				expect(seenB).toEqual([{ n: 1 }, 'both', 'one']);
				b.close();
				b.close();
				expect(closed).toEqual([2]);
				opened[1]?.onMessage('after');
				expect(seenB).toEqual([{ n: 1 }, 'both', 'one']);
				expect(() => b.postMessage(() => {})).toThrow(/clon/i);
				expect(() => b.postMessage('ignored')).not.toThrow();
				a.close();
				expect(closed).toEqual([2, 1]);
			},
			{
				broadcastOpen(name, onMessage) {
					const id = opened.length + 1;
					opened.push({ id, name, onMessage });
					return id;
				},
				broadcastPost(id, data) {
					posts.push([id, data]);
				},
				broadcastClose(id) {
					closed.push(id);
				},
			},
		);
	});

	it('delivers BroadcastChannel messages to other channels of the same name only', async () => {
		await withMock(async (mock, api) => {
			const a = api.createBroadcastChannel('chan');
			const b = api.createBroadcastChannel('chan');
			const c = api.createBroadcastChannel('other');
			const seenA: unknown[] = [];
			const seenB: unknown[] = [];
			const seenC: unknown[] = [];
			a.onmessage = (event) => seenA.push(event.data);
			b.onmessage = (event) => seenB.push(event.data);
			c.onmessage = (event) => seenC.push(event.data);
			const message = { n: 1 };
			a.postMessage(message);
			message.n = 2;
			expect(seenB).toEqual([]);
			mock.flush();
			expect(seenA).toEqual([]);
			expect(seenB).toEqual([{ n: 1 }]);
			expect(seenC).toEqual([]);

			const listenerSeen: unknown[] = [];
			const listener = (event: { data?: unknown }) => listenerSeen.push(event.data);
			b.addEventListener('message', listener as never);
			a.postMessage('both');
			mock.flush();
			expect(seenB).toEqual([{ n: 1 }, 'both']);
			expect(listenerSeen).toEqual(['both']);
			b.removeEventListener('message', listener as never);
			a.postMessage('one');
			mock.flush();
			expect(listenerSeen).toEqual(['both']);
			expect(seenB).toEqual([{ n: 1 }, 'both', 'one']);

			b.close();
			a.postMessage('closed');
			mock.flush();
			expect(seenB).toEqual([{ n: 1 }, 'both', 'one']);
			expect(() => a.postMessage(() => {})).toThrow(/clon/i);
			a.close();
			c.close();
			expect(() => a.postMessage('after close')).not.toThrow();
		});
	});
});

describe('native helpers exported directly', () => {
	it('constructs HostURL, HostHeaders, HostBlob, HostResponse and HostImageBitmap', async () => {
		await withMock(async (_mock, api) => {
			const url = new HostURL('/a b', 'https://example.com');
			expect(url.pathname).toBe('/a%20b');
			expect(new HostURLSearchParams({ a: '1' }).get('a')).toBe('1');
			const headers = new HostHeaders({ A: '1' });
			headers.set('b', '2');
			expect(headers.get('a')).toBe('1');
			const blob = new HostBlob(['hi'], { type: 'TEXT/PLAIN' });
			expect(blob.type).toBe('text/plain');
			const response = new HostResponse(blob, { status: 200 });
			expect(await response.text()).toBe('hi');
			expect(typeof api.createResponse).toBe('function');
			const bitmap = new HostImageBitmap(1, 1, new Uint8ClampedArray(4));
			expect(bitmap.width).toBe(1);
		});
	});
});

describe('native canvas', () => {
	it('wraps one WebGPU context per canvas and calls resize from size changes and configure', async () => {
		const resizes: [number, number][] = [];
		const configs: unknown[] = [];
		let unconfigured = 0;
		let textureCalls = 0;
		const texture = { width: 640, height: 360 };
		let currentConfiguration: HostCanvasConfiguration | null = null;
		const raw = {
			resize(width: number, height: number) {
				resizes.push([width, height]);
			},
			configure(config: HostCanvasConfiguration) {
				configs.push(config);
				currentConfiguration = config;
			},
			unconfigure() {
				unconfigured += 1;
				currentConfiguration = null;
			},
			getCurrentTexture() {
				textureCalls += 1;
				return texture;
			},
			getConfiguration() {
				return currentConfiguration;
			},
		};
		let created = 0;
		await withMock(
			async (_mock, api) => {
				const canvas = api.createCanvas();
				expect(canvas.width).toBe(300);
				expect(canvas.height).toBe(150);
				expect(canvas.isConnected).toBe(true);
				const context = canvas.getContext('webgpu');
				expect(context).not.toBeNull();
				expect(canvas.getContext('webgpu')).toBe(context);
				expect(context?.canvas).toBe(canvas);
				expect(created).toBe(1);
				expect(resizes).toEqual([]);

				canvas.width = 640;
				expect(resizes).toEqual([[640, 150]]);
				canvas.height = 360;
				expect(resizes).toEqual([
					[640, 150],
					[640, 360],
				]);
				const configuration = {
					device: { marker: 'device' },
					format: 'rgba8unorm',
					alphaMode: 'opaque' as const,
					usage: 0x10,
					viewFormats: ['rgba8unorm', 'bgra8unorm'],
					colorSpace: 'srgb',
				};
				context?.configure(configuration);
				expect(context?.getConfiguration()).toBe(configuration);
				expect(resizes).toEqual([
					[640, 150],
					[640, 360],
					[640, 360],
				]);
				expect(configs).toEqual([configuration]);
				expect(context?.getCurrentTexture()).toBe(texture);
				expect(textureCalls).toBe(1);
				context?.unconfigure();
				expect(unconfigured).toBe(1);
				expect(context?.getConfiguration()).toBeNull();

				expect(() => canvas.getContext('webgl2')).toThrow(/WebGPU context.*webgl2/);
				expect(() => {
					canvas.width = 0;
				}).toThrow(RangeError);
				expect(() => {
					canvas.height = Number.NaN;
				}).toThrow(RangeError);
			},
			{
				createCanvasContext() {
					created += 1;
					return raw;
				},
			},
		);
	});

	it('reads the native surface size after a replay resizes the canvas', async () => {
		let size = { width: 300, height: 150 };
		const resizes: [number, number][] = [];
		await withMock(
			async (_mock, api) => {
				const canvas = api.createCanvas();
				const context = canvas.getContext('webgpu');
				expect(context).not.toBeNull();
				size = { width: 540, height: 960 };
				expect(canvas.width).toBe(540);
				expect(canvas.height).toBe(960);
				expect(canvas.clientWidth).toBe(540);
				expect(canvas.clientHeight).toBe(960);
				expect(canvas.getBoundingClientRect()).toMatchObject({ width: 540, height: 960 });
				canvas.width = 640;
				expect(resizes).toEqual([[640, 960]]);
				expect(canvas.height).toBe(960);
			},
			{
				createCanvasContext() {
					return {
						size() {
							return { ...size };
						},
						resize(width: number, height: number) {
							resizes.push([width, height]);
							size = { width, height };
						},
						configure() {},
						unconfigure() {},
						getCurrentTexture() {
							return null;
						},
					};
				},
			},
		);
	});

	it('sizes a pre-sized canvas when its context is created', async () => {
		const resizes: [number, number][] = [];
		await withMock(
			async (_mock, api) => {
				const canvas = api.createCanvas({ width: 800, height: 450 });
				expect(canvas.width).toBe(800);
				expect(canvas.height).toBe(450);
				canvas.getContext('webgpu');
				expect(resizes).toEqual([[800, 450]]);
				expect(() => api.createCanvas({ width: 0 })).toThrow(RangeError);
			},
			{
				createCanvasContext() {
					return {
						resize(width: number, height: number) {
							resizes.push([width, height]);
						},
						configure() {},
						unconfigure() {},
						getCurrentTexture() {
							return null;
						},
					};
				},
			},
		);
	});

	it('gives style, attributes, listeners and clear unsupported canvas errors', async () => {
		await withMock(
			async (_mock, api) => {
				const canvas = api.createCanvas({
					style: { width: '640px', height: '360px', display: 'block' },
				});
				expect(canvas.style).toEqual({
					width: '640px',
					height: '360px',
					display: 'block',
				});
				expect(canvas.clientWidth).toBe(640);
				expect(canvas.clientHeight).toBe(360);
				expect(canvas.getBoundingClientRect()).toEqual({
					x: 0,
					y: 0,
					width: 640,
					height: 360,
					top: 0,
					right: 640,
					bottom: 360,
					left: 0,
				});
				canvas.setAttribute('data-null3d-loading', 'loading');
				expect(canvas.getAttribute('data-null3d-loading')).toBe('loading');
				canvas.removeAttribute('data-null3d-loading');
				expect(canvas.getAttribute('data-null3d-loading')).toBeNull();
				const events: string[] = [];
				const listener = (event: unknown) => events.push((event as { kind: string }).kind);
				canvas.addEventListener('pointermove', listener);
				(
					canvas as unknown as { dispatchEvent(event: { type: string; kind: string }): void }
				).dispatchEvent({ type: 'pointermove', kind: 'move' });
				canvas.removeEventListener('pointermove', listener);
				(
					canvas as unknown as { dispatchEvent(event: { type: string; kind: string }): void }
				).dispatchEvent({ type: 'pointermove', kind: 'move2' });
				expect(events).toEqual(['move']);
				expect(() => canvas.setPointerCapture?.(1)).not.toThrow();
				expect(() => canvas.releasePointerCapture?.(1)).not.toThrow();
				await expect(canvas.requestPointerLock?.()).rejects.toThrow(/pointer lock/);
				expect(() => canvas.transferControlToOffscreen?.()).toThrow(/offscreen/);
				canvas.remove();
			},
			{
				createCanvasContext() {
					return {
						resize() {},
						configure() {},
						unconfigure() {},
						getCurrentTexture() {
							return null;
						},
					};
				},
			},
		);
	});

	it('fails clearly when the canvas context hook is missing or invalid', async () => {
		await withMock(async (_mock, api) => {
			const canvas = api.createCanvas();
			expect(() => canvas.getContext('webgpu')).toThrow(/createCanvasContext/);
		});
		await withMock(
			async (_mock, api) => {
				const canvas = api.createCanvas();
				expect(() => canvas.getContext('webgpu')).toThrow(/invalid canvas context/);
			},
			{ createCanvasContext: () => ({}) as never },
		);
	});
});

describe('native helper fidelity against browser classes', () => {
	it('decodes UTF-8 replacement sequences like TextDecoder', () => {
		const cases = [
			[0xe0, 0x80, 0x80],
			[0xe2, 0x82],
			[0xe2, 0x28, 0xa1],
			[0xed, 0xa0, 0x80],
			[0xf0, 0x9f, 0x98],
			[0xf5, 0x80],
			[0xc2, 0x41],
		];
		const decoder = new TextDecoder('utf-8', { fatal: false });
		for (const bytes of cases) {
			const input = new Uint8Array(bytes);
			expect(utf8Codec.decode(input)).toBe(decoder.decode(input));
		}
		for (const bytes of cases) {
			expect(() => utf8Codec.decode(new Uint8Array(bytes), true)).toThrow(TypeError);
		}
	});

	it('matches URL and URLSearchParams on encoding, IPv6, ports and empty queries', async () => {
		await withMock(async (_mock, api) => {
			const compare = (input: string, base?: string) => {
				const ours = api.url(input, base) as unknown as HostURL;
				const browser = base === undefined ? new URL(input) : new URL(input, base);
				expect(ours.href, input).toBe(browser.href);
				expect(ours.pathname, input).toBe(browser.pathname);
				expect(ours.search, input).toBe(browser.search);
				expect(ours.hash, input).toBe(browser.hash);
				expect(ours.hostname, input).toBe(browser.hostname);
				expect(ours.port, input).toBe(browser.port);
				expect(ours.host, input).toBe(browser.host);
				expect(ours.origin, input).toBe(browser.origin);
			};
			for (const input of [
				'https://example.com/a b',
				'https://example.com/é',
				'https://example.com/?',
				'https://example.com/#',
				'https://example.com/a b?x=a b&y=é#h h',
				'https://example.com/a%20b',
				'https://example.com/%zz',
				'https://example.com/a/./b/../c',
				"https://example.com/é?q=! +~*()'",
				'https://user name:pa ss@example.com/p',
				'https://[::1]:8080/p',
				'https://example.com:443/p',
				'https://example.com:080/p',
				'https://example.com:0/p',
				'https://example.com/a\\b',
				"https://example.com/a'b*c!d(e)f~g",
				'https://example.com/?a=1?b',
				'https://example.com/#a b',
				'https://example.com/a\uD800',
				'https://example.com/a^b',
				'https://example.com/%2e%2e/x',
				'https://example.com/%2e/b',
				'https://example.com/a%2e%2e/b',
				'ftp://example.com/p',
				'ftp://example.com:21/p',
				'ftp://example.com:99/p',
				'data:a b?c d#e f',
				'blob:https://example.com/abc',
				'https:///path',
				'  https://example.com/a  ',
				'\nhttps://example.com/a\tb\n',
				'file:rel',
				'file:../x',
				'file:',
			])
				compare(input);
			compare('a b/é?x y#z z', 'https://example.com/dir/page');
			compare('/a b', 'https://example.com');
			compare('', 'https://x/dir/p?old#old');
			compare('?q', 'https://x/dir/p?old#old');
			compare('#f', 'https://x/dir/p?old#old');
			compare('file:rel', 'file:///a/b/c');
			compare('file:../x', 'file:///a/b/c');
			compare('file:rel', 'https://example.com/x/y');
			compare('  file:rel  ', '  file:///a/b/c  ');
			compare('  rel  ', '  https://example.com/a/b  ');
			expect(() => api.url('https://example.com:abc/p')).toThrow(TypeError);
			expect(() => api.url('https://example.com:65536/p')).toThrow(TypeError);
			expect(() => api.url('https://[::1/p')).toThrow(TypeError);

			const ours = api.url('https://x/p') as unknown as HostURL;
			ours.search = 'a b~';
			expect(ours.href).toBe('https://x/p?a%20b~');
			ours.hash = 'a b~';
			expect(ours.href).toBe('https://x/p?a%20b~#a%20b~');
			ours.pathname = 'a b/é?x';
			expect(ours.href).toBe('https://x/a%20b/%C3%A9%3Fx?a%20b~#a%20b~');

			const setterCases: [string, string][] = [
				['href', '  https://example.com/a  '],
				['href', 'https://example.com/a\tb'],
				['href', 'file:rel'],
				['href', 'relative'],
				['pathname', '/a b\tc\nd?e#f'],
				['pathname', '  a b  '],
				['search', '  ?a b\tc  '],
				['search', '?a\nb'],
				['search', '  '],
				['hash', '  #a b\tc  '],
				['hash', 'a\nb'],
				['hash', '  '],
			];
			for (const [property, value] of setterCases) {
				const mine = api.url('https://example.com/base/path?old#old') as unknown as HostURL;
				const browser = new URL('https://example.com/base/path?old#old');
				let mineError: unknown;
				let browserError: unknown;
				try {
					(mine as unknown as Record<string, string>)[property] = value;
				} catch (error) {
					mineError = error;
				}
				try {
					(browser as unknown as Record<string, string>)[property] = value;
				} catch (error) {
					browserError = error;
				}
				if (browserError !== undefined) {
					expect(mineError, `${property}=${value}`).toBeInstanceOf(TypeError);
					continue;
				}
				expect(mineError, `${property}=${value}`).toBeUndefined();
				expect(mine.href, `${property}=${value}`).toBe(browser.href);
				expect(mine.pathname, `${property}=${value}`).toBe(browser.pathname);
				expect(mine.search, `${property}=${value}`).toBe(browser.search);
				expect(mine.hash, `${property}=${value}`).toBe(browser.hash);
			}

			const paramStrings = [
				"! +~*()'=",
				'?a=1&a=2&b=hi+there',
				'a=%E0%80%80&b=%ZZ&c=%2B+%20',
				'x=1&&y=2&',
				'empty=&noequals',
			];
			for (const input of paramStrings) {
				const oursParams = api.urlSearchParams(input) as unknown as HostURLSearchParams;
				const browserParams = new URLSearchParams(input);
				expect(oursParams.toString(), input).toBe(browserParams.toString());
				for (const key of ['a', 'b', 'c', 'x', 'y', 'empty', 'noequals']) {
					expect(oursParams.get(key), `${input} ${key}`).toBe(browserParams.get(key));
				}
			}
			const appended = new HostURLSearchParams();
			const browserAppended = new URLSearchParams();
			for (const [name, value] of [
				["! +~*()'", ''],
				['~*', '! +~*()'],
				['space', 'a b'],
			] as const) {
				appended.append(name, value);
				browserAppended.append(name, value);
			}
			expect(appended.toString()).toBe(browserAppended.toString());
		});
	});

	it('rejects a Headers string initializer as the browser does', async () => {
		await withMock(async (_mock, api) => {
			expect(() => api.createHeaders('X-A: 1' as never)).toThrow(TypeError);
			let browserThrew = false;
			try {
				new Headers('X-A: 1' as never);
			} catch {
				browserThrew = true;
			}
			expect(browserThrew).toBe(true);
			const headers = api.createHeaders({ 'X-A': '1', 'Content-Type': 'text/plain' });
			const browserHeaders = new Headers({ 'X-A': '1', 'Content-Type': 'text/plain' });
			expect(headers.get('x-a')).toBe(browserHeaders.get('x-a'));
			expect(headers.get('content-type')).toBe(browserHeaders.get('content-type'));
		});
	});
});
