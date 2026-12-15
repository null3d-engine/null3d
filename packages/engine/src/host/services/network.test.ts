import { afterEach, describe, expect, test } from 'bun:test';
import { HostAbortController } from '../helpers.ts';
import type { NativeHostHooks, NativeNetworkRequest, NativeNetworkResponse } from '../types.ts';
import {
	createNativeNetworkService,
	MAX_NETWORK_BODY_BYTES,
	available as nativeAvailable,
	createAbortController as nativeCreateAbortController,
	createResponse as nativeCreateResponse,
	fetch as nativeFetch,
} from './network.native.ts';
import {
	available,
	createAbortController,
	createResponse,
	createWebNetworkService,
	fetch as hostFetch,
} from './network.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;
const PREVIOUS_FETCH = Object.getOwnPropertyDescriptor(GLOBALS, 'fetch');

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
	if (PREVIOUS_FETCH === undefined) Reflect.deleteProperty(GLOBALS, 'fetch');
	else Object.defineProperty(GLOBALS, 'fetch', PREVIOUS_FETCH);
});

function withHooks<T>(hooks: NativeHostHooks, run: () => Promise<T>): Promise<T> {
	GLOBALS.__null3dHost = hooks;
	return run();
}

describe('web network service', () => {
	test('delegates to the browser fetch and reports availability', async () => {
		const calls: [string, unknown][] = [];
		const response = { ok: true, status: 200, url: 'https://example.com/a', redirected: false };
		Object.defineProperty(GLOBALS, 'fetch', {
			value: async (input: string, init?: unknown) => {
				calls.push([input, init]);
				return response;
			},
			writable: true,
			configurable: true,
		});
		const network = createWebNetworkService();
		expect(network.available()).toBe(true);
		const init = { method: 'GET', headers: { Range: 'bytes=0-3' } };
		expect(await network.fetch('https://example.com/a', init)).toBe(
			response as unknown as Awaited<ReturnType<typeof network.fetch>>,
		);
		expect(calls).toEqual([['https://example.com/a', init]]);
		Object.defineProperty(GLOBALS, 'fetch', { value: undefined, configurable: true });
		expect(network.available()).toBe(false);
		await expect(network.fetch('https://example.com/a')).rejects.toThrow(/not available/);
	});

	test('functional helpers pass the request through and build responses', async () => {
		const seen: unknown[] = [];
		const response = { ok: true, status: 200 };
		Object.defineProperty(GLOBALS, 'fetch', {
			value: async (input: unknown, init?: unknown) => {
				seen.push([input, init]);
				return response;
			},
			writable: true,
			configurable: true,
		});
		expect(available()).toBe(true);
		const at = new URL('https://example.com/a');
		const init = { method: 'GET' };
		expect(await hostFetch(at, init)).toBe(
			response as unknown as Awaited<ReturnType<typeof hostFetch>>,
		);
		expect(seen).toEqual([[at, init]]);
		expect(await hostFetch(at)).toBe(response as unknown as Awaited<ReturnType<typeof hostFetch>>);
		expect(seen.at(-1)).toEqual([at, undefined]);
		const made = createResponse('text', { status: 201 });
		expect(made.status).toBe(201);
		expect(await made.text()).toBe('text');
		const controller = createAbortController();
		expect(controller.signal.aborted).toBe(false);
		controller.abort();
		expect(controller.signal.aborted).toBe(true);
	});
});

describe('native network service', () => {
	test('sends validated requests and builds a buffered response', async () => {
		const requests: NativeNetworkRequest[] = [];
		const hooks: NativeHostHooks = {
			network: {
				async networkFetch(request: NativeNetworkRequest): Promise<NativeNetworkResponse> {
					requests.push(request);
					return {
						status: 206,
						statusText: 'Partial Content',
						finalUrl: 'https://example.com/final.bin',
						redirected: true,
						headers: [['content-type', 'application/octet-stream']],
						body: new Uint8Array([1, 2, 3, 4]).buffer,
					};
				},
				networkCancel() {},
			},
		} as unknown as NativeHostHooks;
		await withHooks(hooks, async () => {
			const network = createNativeNetworkService();
			expect(network.available()).toBe(true);
			const response = await network.fetch('https://example.com/a.bin', {
				method: 'get',
				headers: { Range: 'bytes=1-2' },
			});
			expect(requests).toEqual([
				{
					id: 1,
					method: 'GET',
					url: 'https://example.com/a.bin',
					headers: [['range', 'bytes=1-2']],
				},
			]);
			expect(response.status).toBe(206);
			expect(response.statusText).toBe('Partial Content');
			expect(response.ok).toBe(true);
			expect(response.redirected).toBe(true);
			expect(response.url).toBe('https://example.com/final.bin');
			expect(response.headers.get('content-type')).toBe('application/octet-stream');
			expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2, 3, 4]);
			const head = await network.fetch('https://example.com/a.bin', { method: 'HEAD' });
			expect(requests.at(-1)?.method).toBe('HEAD');
			expect(head.redirected).toBe(true);
		});
	});

	test('rejects unsupported methods, bodies, URLs and missing hooks', async () => {
		const hooks: NativeHostHooks = {
			network: {
				async networkFetch() {
					return {
						status: 200,
						statusText: 'OK',
						finalUrl: 'https://example.com/x',
						redirected: false,
						headers: [],
						body: new ArrayBuffer(0),
					};
				},
				networkCancel() {},
			},
		} as unknown as NativeHostHooks;
		await withHooks(hooks, async () => {
			const network = createNativeNetworkService();
			await expect(network.fetch('https://example.com/x', { method: 'POST' })).rejects.toThrow(
				/not supported/,
			);
			await expect(
				network.fetch('https://example.com/x', { method: 'GET', body: 'hello' }),
			).rejects.toThrow(/request body/);
			await expect(network.fetch('ftp://example.com/x')).rejects.toThrow(/http and https/);
			await expect(network.fetch('http://[')).rejects.toThrow(/invalid network URL/);
		});
		GLOBALS.__null3dHost = {} as unknown as NativeHostHooks;
		const network = createNativeNetworkService();
		expect(network.available()).toBe(false);
		await expect(network.fetch('https://example.com/data.json')).rejects.toThrow(
			/https:\/\/example\.com\/data\.json/,
		);
	});

	test('serves app assets through readAsset without network hooks and wraps helpers', async () => {
		const reads: string[] = [];
		const hooks = {
			deviceFacts: () => ({
				locationHref: 'https://appassets.androidplatform.net/app/index.html',
			}),
			readAsset(path: string) {
				reads.push(path);
				return new TextEncoder().encode('{"a":1}').buffer;
			},
		} as unknown as NativeHostHooks;
		await withHooks(hooks, async () => {
			expect(nativeAvailable()).toBe(true);
			const response = await nativeFetch('assets/data.json');
			expect(reads).toEqual(['app/assets/data.json']);
			expect(response.ok).toBe(true);
			expect(response.status).toBe(200);
			expect(response.statusText).toBe('OK');
			expect(response.url).toBe('https://appassets.androidplatform.net/app/assets/data.json');
			expect(response.headers.get('content-type')).toBe('application/json');
			expect(response.headers.get('content-length')).toBe('7');
			expect(await response.text()).toBe('{"a":1}');
			const head = await nativeFetch('https://appassets.androidplatform.net/app/assets/data.json', {
				method: 'HEAD',
			});
			expect(head.headers.get('content-length')).toBe('7');
			expect(await head.arrayBuffer()).toEqual(new ArrayBuffer(0));
			await expect(nativeFetch('https://example.com/data.json')).rejects.toThrow(/network URL/);
			const made = nativeCreateResponse('ok', { status: 201 });
			expect(made.status).toBe(201);
			expect(await made.text()).toBe('ok');
			const controller = nativeCreateAbortController();
			expect(controller.signal.aborted).toBe(false);
			controller.abort('stop');
			expect(controller.signal.aborted).toBe(true);
			expect(controller.signal.reason).toBe('stop');
		});
	});

	test('rejects oversized bodies without building a response', async () => {
		const hooks: NativeHostHooks = {
			network: {
				async networkFetch() {
					return {
						status: 200,
						statusText: 'OK',
						finalUrl: 'https://example.com/big',
						redirected: false,
						headers: [],
						body: { byteLength: MAX_NETWORK_BODY_BYTES + 1 } as ArrayBuffer,
					};
				},
				networkCancel() {},
			},
		} as unknown as NativeHostHooks;
		await withHooks(hooks, async () => {
			await expect(createNativeNetworkService().fetch('https://example.com/big')).rejects.toThrow(
				/exceeds/,
			);
		});
	});

	test('cancels before and during a request and ignores late resolution', async () => {
		let resolveFetch: ((response: NativeNetworkResponse) => void) | undefined;
		const cancels: number[] = [];
		const hooks: NativeHostHooks = {
			network: {
				networkFetch() {
					return new Promise<NativeNetworkResponse>((resolve) => {
						resolveFetch = resolve;
					});
				},
				networkCancel(id: number) {
					cancels.push(id);
				},
			},
		} as unknown as NativeHostHooks;
		await withHooks(hooks, async () => {
			const network = createNativeNetworkService();
			const pre = new HostAbortController();
			pre.abort('already stopped');
			await expect(network.fetch('https://example.com/x', { signal: pre.signal })).rejects.toBe(
				'already stopped',
			);

			const controller = new HostAbortController();
			const promise = network.fetch('https://example.com/x', { signal: controller.signal });
			controller.abort('stop during');
			await expect(promise).rejects.toBe('stop during');
			expect(cancels).toEqual([1]);
			resolveFetch?.({
				status: 200,
				statusText: 'OK',
				finalUrl: 'https://example.com/x',
				redirected: false,
				headers: [],
				body: new ArrayBuffer(0),
			});
			await Promise.resolve();

			const cancelledHooks: NativeHostHooks = {
				network: {
					async networkFetch() {
						return {
							status: 200,
							statusText: 'OK',
							finalUrl: 'https://example.com/x',
							redirected: false,
							headers: [],
							body: new ArrayBuffer(0),
							cancelled: true,
						};
					},
					networkCancel() {},
				},
			} as unknown as NativeHostHooks;
			await withHooks(cancelledHooks, async () => {
				await expect(createNativeNetworkService().fetch('https://example.com/x')).rejects.toThrow(
					/aborted/i,
				);
			});
		});
	});
});
