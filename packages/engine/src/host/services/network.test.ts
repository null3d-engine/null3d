import { afterEach, describe, expect, test } from 'bun:test';
import { HostAbortController, HostBlob } from '../helpers.ts';
import type { NativeHostHooks, NativeNetworkRequest, NativeNetworkResponse } from '../types.ts';
import { HostURLSearchParams } from '../url.ts';
import {
	createNativeNetworkService,
	MAX_KEEPALIVE_BODY_BYTES,
	MAX_NETWORK_BODY_BYTES,
	MAX_NETWORK_REQUEST_BODY_BYTES,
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

	test('rejects invalid methods, bodies, URLs and missing hooks', async () => {
		const requests: NativeNetworkRequest[] = [];
		const hooks: NativeHostHooks = {
			network: {
				async networkFetch(request: NativeNetworkRequest) {
					requests.push(request);
					return {
						status: 200,
						statusText: 'OK',
						finalUrl: request.url,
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
			await expect(
				network.fetch('https://example.com/x', { method: 'POST' }),
			).resolves.toBeDefined();
			expect(requests.at(-1)?.method).toBe('POST');
			await expect(
				network.fetch('https://example.com/x', { method: 'patch' }),
			).resolves.toBeDefined();
			expect(requests.at(-1)?.method).toBe('patch');
			await expect(
				network.fetch('https://example.com/x', { method: 'GET', body: 'hello' }),
			).rejects.toThrow(TypeError);
			await expect(
				network.fetch('https://example.com/x', { method: 'HEAD', body: new ArrayBuffer(0) }),
			).rejects.toThrow(/request body/);
			for (const method of ['TRACE', 'trace', 'Connect', 'track', 'TRACK', 'bad method', '']) {
				await expect(network.fetch('https://example.com/x', { method })).rejects.toThrow(TypeError);
			}
			await expect(network.fetch('ftp://example.com/x')).rejects.toThrow(/http and https/);
			await expect(network.fetch('http://[')).rejects.toThrow(/invalid network URL/);
		});
		await withHooks(hooks, async () => {
			const network = createNativeNetworkService();
			class FormData {
				entry = 1;
			}
			class ReadableStream {
				locked = false;
			}
			for (const body of [new FormData(), new ReadableStream(), { a: 1 }]) {
				let error: unknown;
				try {
					await network.fetch('https://example.com/x', { method: 'POST', body: body as never });
				} catch (caught) {
					error = caught;
				}
				expect(error).toBeInstanceOf(TypeError);
				expect(String(error)).not.toContain('[object');
			}
		});
		GLOBALS.__null3dHost = {} as unknown as NativeHostHooks;
		const network = createNativeNetworkService();
		expect(network.available()).toBe(false);
		await expect(network.fetch('https://example.com/data.json')).rejects.toThrow(
			/https:\/\/example\.com\/data\.json/,
		);
	});

	test('encodes every body type, applies default types and copies at the call', async () => {
		const requests: NativeNetworkRequest[] = [];
		const hooks: NativeHostHooks = {
			network: {
				async networkFetch(request: NativeNetworkRequest) {
					requests.push(request);
					return {
						status: 200,
						statusText: 'OK',
						finalUrl: request.url,
						redirected: false,
						headers: [],
						body: new ArrayBuffer(0),
					};
				},
				networkCancel() {},
			},
		} as unknown as NativeHostHooks;
		const last = () => requests.at(-1) as NativeNetworkRequest;
		const header = (request: NativeNetworkRequest, name: string) =>
			request.headers.find(([key]) => key === name)?.[1];
		const bodyBytes = (request: NativeNetworkRequest) =>
			request.body === undefined ? undefined : Array.from(new Uint8Array(request.body));
		await withHooks(hooks, async () => {
			const network = createNativeNetworkService();
			await network.fetch('https://example.com/x', { method: 'POST', body: 'héllo' });
			expect(bodyBytes(last())).toEqual([104, 195, 169, 108, 108, 111]);
			expect(header(last(), 'content-type')).toBe('text/plain;charset=UTF-8');

			await network.fetch('https://example.com/x', {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-script' },
				body: 'text',
			});
			expect(header(last(), 'content-type')).toBe('application/x-script');

			const source = new Uint8Array([0, 1, 2, 3, 4, 5]);
			const view = new Uint8Array(source.buffer, 2, 2);
			const promise = network.fetch('https://example.com/x', { method: 'PUT', body: view });
			source[2] = 99;
			source[3] = 99;
			await promise;
			expect(bodyBytes(last())).toEqual([2, 3]);
			expect(last().body).toBeInstanceOf(ArrayBuffer);
			expect(header(last(), 'content-type')).toBeUndefined();

			const array = new Uint8Array([7, 8]).buffer;
			const arrayPromise = network.fetch('https://example.com/x', {
				method: 'POST',
				body: array,
			});
			new Uint8Array(array)[0] = 99;
			await arrayPromise;
			expect(bodyBytes(last())).toEqual([7, 8]);
			expect(header(last(), 'content-type')).toBeUndefined();

			await network.fetch('https://example.com/x', {
				method: 'POST',
				body: new HostBlob(['blob-bytes'], { type: 'application/x-blob' }),
			});
			expect(bodyBytes(last())).toEqual([98, 108, 111, 98, 45, 98, 121, 116, 101, 115]);
			expect(header(last(), 'content-type')).toBe('application/x-blob');
			await network.fetch('https://example.com/x', {
				method: 'POST',
				body: new HostBlob(['plain']),
			});
			expect(header(last(), 'content-type')).toBeUndefined();

			const params = new HostURLSearchParams('a=b c&d=%26');
			await network.fetch('https://example.com/x', { method: 'POST', body: params });
			expect(new TextDecoder().decode(last().body)).toBe('a=b+c&d=%26');
			expect(header(last(), 'content-type')).toBe(
				'application/x-www-form-urlencoded;charset=UTF-8',
			);

			await network.fetch('https://example.com/x', { method: 'POST', body: '' });
			expect(last().body).toBeInstanceOf(ArrayBuffer);
			expect(last().body?.byteLength).toBe(0);
			expect(header(last(), 'content-type')).toBe('text/plain;charset=UTF-8');
			await network.fetch('https://example.com/x', {
				method: 'POST',
				body: new ArrayBuffer(0),
			});
			expect(last().body?.byteLength).toBe(0);
			expect(header(last(), 'content-type')).toBeUndefined();
			await network.fetch('https://example.com/x', { method: 'POST', body: null });
			expect('body' in last()).toBe(false);
			expect(header(last(), 'content-type')).toBeUndefined();

			const foreignChunk = {
				size: 3,
				type: 'x/test',
				async arrayBuffer() {
					return new ArrayBuffer(3);
				},
				slice() {
					return foreignChunk;
				},
			};
			await expect(
				network.fetch('https://example.com/x', {
					method: 'POST',
					body: new HostBlob([foreignChunk as never]),
				}),
			).rejects.toThrow(/synchronous/);
		});
	});

	test('refuses bodies and non-GET methods for blob URLs', async () => {
		const blob = {
			bytes: new TextEncoder().encode('blob-data').buffer,
			type: 'text/plain',
		};
		const hooks = {
			deviceFacts: () => ({
				locationHref: 'https://appassets.androidplatform.net/index.html',
			}),
			blobUrlRead(url: string) {
				return url === 'blob:https://appassets.androidplatform.net/1' ? blob : undefined;
			},
		} as unknown as NativeHostHooks;
		await withHooks(hooks, async () => {
			const ok = await nativeFetch('blob:https://appassets.androidplatform.net/1');
			expect(await ok.text()).toBe('blob-data');
			await expect(
				nativeFetch('blob:https://appassets.androidplatform.net/1', { body: 'x' }),
			).rejects.toThrow(TypeError);
			await expect(
				nativeFetch('blob:https://appassets.androidplatform.net/1', { method: 'HEAD' }),
			).rejects.toThrow(/not supported/);
			await expect(
				nativeFetch('blob:https://appassets.androidplatform.net/1', { method: 'POST' }),
			).rejects.toThrow(/not supported/);
			await expect(
				nativeFetch('blob:https://appassets.androidplatform.net/1', { credentials: 'include' }),
			).rejects.toThrow(/credentials/);
			await expect(
				nativeFetch('blob:https://appassets.androidplatform.net/1', { mode: 'no-cors' }),
			).rejects.toThrow(/mode/);
		});
	});

	test('enforces request and keepalive caps on encoded bytes', async () => {
		const requests: NativeNetworkRequest[] = [];
		const hooks: NativeHostHooks = {
			network: {
				async networkFetch(request: NativeNetworkRequest) {
					requests.push(request);
					return {
						status: 200,
						statusText: 'OK',
						finalUrl: request.url,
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
			const exact = 'é'.repeat(MAX_KEEPALIVE_BODY_BYTES / 2);
			await network.fetch('https://example.com/x', {
				method: 'POST',
				keepalive: true,
				body: exact,
			});
			expect(requests.at(-1)?.keepalive).toBe(true);
			const over = `${exact}a`;
			await expect(
				network.fetch('https://example.com/x', { method: 'POST', keepalive: true, body: over }),
			).rejects.toThrow(TypeError);
			const foreign = {
				size: MAX_NETWORK_REQUEST_BODY_BYTES + 1,
				type: 'x/test',
				async arrayBuffer() {
					return new ArrayBuffer(0);
				},
				slice() {
					return foreign;
				},
			};
			await expect(
				network.fetch('https://example.com/x', {
					method: 'POST',
					body: new HostBlob([foreign as never]),
				}),
			).rejects.toThrow(TypeError);
			await expect(
				network.fetch('https://example.com/x', { method: 'POST', body: foreign as never }),
			).rejects.toThrow(TypeError);
			await expect(
				network.fetch('https://example.com/x', {
					method: 'POST',
					body: new HostBlob([foreign as never]),
				}),
			).rejects.toThrow(TypeError);
			expect(requests).toHaveLength(1);
		});
	});

	test('drops forbidden headers and validates every option', async () => {
		const requests: NativeNetworkRequest[] = [];
		const hooks: NativeHostHooks = {
			network: {
				async networkFetch(request: NativeNetworkRequest) {
					requests.push(request);
					return {
						status: 200,
						statusText: 'OK',
						finalUrl: request.url,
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
			const forbidden = [
				'Cookie',
				'Host',
				'Content-Length',
				'Connection',
				'Transfer-Encoding',
				'Upgrade',
				'Proxy-Authorization',
				'Sec-Fetch-Site',
				'Expect',
				'Keep-Alive',
				'TE',
				'Trailer',
				'Via',
				'Referer',
				'Accept-Charset',
				'Date',
				'DNT',
				'Access-Control-Request-Headers',
				'Access-Control-Request-Method',
			];
			const sent: Record<string, string> = { 'X-Probe': 'yes', Origin: 'https://app.test' };
			for (const name of forbidden) sent[name] = 'drop';
			await network.fetch('https://example.com/x', {
				method: 'POST',
				headers: sent,
				body: 'a',
			});
			const headers = Object.fromEntries(requests.at(-1)?.headers ?? []);
			expect(headers).toEqual({
				'content-type': 'text/plain;charset=UTF-8',
				origin: 'https://app.test',
				'x-probe': 'yes',
			});
			await network.fetch('https://example.com/x', {
				method: 'POST',
				headers: { 'Accept-Encoding': 'identity' },
				body: 'a',
			});
			expect(Object.fromEntries(requests.at(-1)?.headers ?? [])['accept-encoding']).toBe(
				'identity',
			);
			await expect(
				network.fetch('https://example.com/x', {
					method: 'POST',
					headers: { 'X-Bad': 'a\nb' },
					body: 'a',
				}),
			).rejects.toThrow(TypeError);

			for (const options of [
				{ redirect: 'manual' },
				{ redirect: 'other' },
				{ credentials: 'include' },
				{ mode: 'no-cors' },
				{ mode: 'same-origin' },
				{ mode: 'navigate' },
				{ cache: 'reload' },
				{ cache: 'no-cache' },
				{ cache: 'force-cache' },
				{ cache: 'only-if-cached' },
				{ priority: 'high' },
				{ priority: 'low' },
				{ integrity: 'sha256-abc' },
				{ keepalive: 'yes' as never },
			]) {
				await expect(
					network.fetch('https://example.com/x', { method: 'POST', body: 'a', ...options }),
				).rejects.toThrow(TypeError);
			}
			await network.fetch('https://example.com/x', {
				method: 'POST',
				body: 'a',
				redirect: 'follow',
				credentials: 'omit',
				mode: 'cors',
				cache: 'no-store',
				priority: 'auto',
				integrity: '',
				keepalive: false,
			});
			expect('redirect' in (requests.at(-1) as object)).toBe(false);
			expect('keepalive' in (requests.at(-1) as object)).toBe(false);
		});
	});

	test('passes redirect error mode and rejects only a redirect with Location', async () => {
		let nextResponse: NativeNetworkResponse = {
			status: 302,
			statusText: 'Found',
			finalUrl: 'https://example.com/start',
			redirected: false,
			headers: [['location', '/next']],
			body: new ArrayBuffer(0),
		};
		const requests: NativeNetworkRequest[] = [];
		const hooks: NativeHostHooks = {
			network: {
				async networkFetch(request: NativeNetworkRequest) {
					requests.push(request);
					return nextResponse;
				},
				networkCancel() {},
			},
		} as unknown as NativeHostHooks;
		await withHooks(hooks, async () => {
			const network = createNativeNetworkService();
			await expect(
				network.fetch('https://example.com/start', { redirect: 'error' }),
			).rejects.toThrow(TypeError);
			expect(requests.at(-1)?.redirect).toBe('error');
			nextResponse = {
				status: 302,
				statusText: 'Found',
				finalUrl: 'https://example.com/start',
				redirected: false,
				headers: [],
				body: new TextEncoder().encode('ordinary').buffer,
			};
			const ordinary = await network.fetch('https://example.com/start', { redirect: 'error' });
			expect(ordinary.status).toBe(302);
			expect(await ordinary.text()).toBe('ordinary');
			nextResponse = {
				status: 302,
				statusText: 'Found',
				finalUrl: 'https://example.com/start',
				redirected: false,
				headers: [['location', '/next']],
				body: new ArrayBuffer(0),
			};
			const followed = await network.fetch('https://example.com/start', { redirect: 'follow' });
			expect(followed.status).toBe(302);
			expect('redirect' in (requests.at(-1) as object)).toBe(false);
		});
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
			await expect(
				nativeFetch('https://appassets.androidplatform.net/app/assets/data.json', {
					body: 'x',
				}),
			).rejects.toThrow(TypeError);
			await expect(nativeFetch('assets/data.json', { method: 'POST' })).rejects.toThrow(
				/not supported/,
			);
			await expect(nativeFetch('assets/data.json', { method: 'POST', body: 'x' })).rejects.toThrow(
				/not supported/,
			);
			await expect(nativeFetch('assets/data.json', { credentials: 'include' })).rejects.toThrow(
				/credentials/,
			);
			await expect(nativeFetch('assets/data.json', { redirect: 'manual' })).rejects.toThrow(
				/redirect/,
			);
			await expect(nativeFetch('assets/data.json', { mode: 'no-cors' })).rejects.toThrow(/mode/);
			expect(reads).toEqual(['app/assets/data.json', 'app/assets/data.json']);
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
			const timeoutReason = new Error('timed out');
			timeoutReason.name = 'TimeoutError';
			pre.abort(timeoutReason);
			const timeoutController = new HostAbortController();
			timeoutController.abort(timeoutReason);
			await expect(
				network.fetch('https://example.com/x', { signal: timeoutController.signal }),
			).rejects.toBe(timeoutReason);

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
