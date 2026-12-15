// The network host service, native side. It validates A2's GET/HEAD rules, forwards requests to
// the native network hook group, and turns the platform result into the host's Response shape.

import { HostAbortController, HostHeaders, HostResponse, toArrayBuffer } from '../helpers.ts';
import { nativeHostHooks } from '../native-hooks.ts';
import type {
	HostAbortControllerLike,
	HostAbortSignalLike,
	HostNetwork,
	HostRequestInit,
	HostResponseBody,
	HostResponseInit,
	HostResponseLike,
	NativeNetworkResponse,
} from '../types.ts';
import { HostURL } from '../url.ts';

/** The largest buffered response body; larger responses fail and use ranged GETs instead. */
export const MAX_NETWORK_BODY_BYTES = 64 * 1024 * 1024;

function defaultAbortError(reason: unknown): unknown {
	if (reason !== undefined && reason !== null) return reason;
	const error = new Error('The operation was aborted.');
	error.name = 'AbortError';
	return error;
}

function abortFor(signal: HostAbortSignalLike | undefined): Promise<never> {
	if (signal === undefined) return Promise.reject(new Error('the request was aborted.'));
	return Promise.reject(defaultAbortError(signal.reason));
}

function normalizeHeaders(
	headers: HostRequestInit['headers'],
): readonly (readonly [string, string])[] {
	if (headers === undefined) return [];
	return [...new HostHeaders(headers).entries()];
}

function validateUrl(input: string | URL): string {
	const href = String(input);
	let parsed: HostURL;
	try {
		parsed = new HostURL(href);
	} catch {
		throw new Error(`null3D: invalid network URL: ${href}`);
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
		throw new Error(
			`null3D: network fetch supports only http and https URLs, not ${parsed.protocol}`,
		);
	return parsed.href;
}

/** Makes the native network service over the native network hook group. */
export function createNativeNetworkService(): HostNetwork {
	let nextId = 1;
	return {
		available(): boolean {
			return typeof nativeHostHooks()?.network?.networkFetch === 'function';
		},
		async fetch(input: string | URL, init?: HostRequestInit): Promise<HostResponseLike> {
			const hooks = nativeHostHooks();
			const network = hooks?.network;
			const href = validateUrl(input);
			const method = (init?.method ?? 'GET').toUpperCase();
			if (method !== 'GET' && method !== 'HEAD')
				throw new Error(`null3D: fetch ${method} ${href} is not supported by the native host yet.`);
			if (init?.body !== undefined && init.body !== null)
				throw new Error(`null3D: fetch ${method} ${href} with a request body is not supported.`);
			if (typeof network?.networkFetch !== 'function')
				throw new Error(`null3D: the network URL ${href} is not supported by the native host yet.`);
			const signal = init?.signal;
			if (signal?.aborted) return abortFor(signal);
			const id = nextId++;
			return new Promise<HostResponseLike>((resolve, reject) => {
				let settled = false;
				const cleanup = (): void => signal?.removeEventListener('abort', onAbort);
				const finish = (action: () => void): void => {
					if (settled) return;
					settled = true;
					cleanup();
					action();
				};
				const onAbort = (): void => {
					try {
						network.networkCancel?.(id);
					} catch {
						// The request is already being refused; cancellation errors do not change it.
					}
					finish(() => reject(defaultAbortError(signal?.reason)));
				};
				signal?.addEventListener('abort', onAbort, { once: true });
				let pending: Promise<NativeNetworkResponse>;
				try {
					pending = network.networkFetch({
						id,
						method,
						url: href,
						headers: normalizeHeaders(init?.headers),
					});
				} catch (error) {
					finish(() => reject(error instanceof Error ? error : new Error(String(error))));
					return;
				}
				Promise.resolve(pending).then(
					(response) => {
						if (settled) return;
						if (response.cancelled === true) {
							finish(() => reject(defaultAbortError(undefined)));
							return;
						}
						try {
							const rawBody = response.body;
							const declaredLength =
								typeof (rawBody as { readonly byteLength?: unknown })?.byteLength === 'number'
									? (rawBody as { readonly byteLength: number }).byteLength
									: 0;
							if (declaredLength > MAX_NETWORK_BODY_BYTES) {
								finish(() =>
									reject(
										new Error(
											`null3D: response body from ${href} exceeds the ${MAX_NETWORK_BODY_BYTES}-byte limit.`,
										),
									),
								);
								return;
							}
							const body = toArrayBuffer(rawBody);
							if (body.byteLength > MAX_NETWORK_BODY_BYTES) {
								finish(() =>
									reject(
										new Error(
											`null3D: response body from ${href} exceeds the ${MAX_NETWORK_BODY_BYTES}-byte limit.`,
										),
									),
								);
								return;
							}
							const headers = new HostHeaders();
							for (const [name, value] of response.headers) headers.append(name, value);
							const result = new HostResponse(
								body,
								{
									status: response.status,
									statusText: response.statusText,
									headers,
									redirected: response.redirected === true,
								},
								undefined,
								response.finalUrl || href,
							);
							finish(() => resolve(result));
						} catch (error) {
							finish(() => reject(error instanceof Error ? error : new Error(String(error))));
						}
					},
					(error: unknown) => {
						finish(() => reject(error instanceof Error ? error : new Error(String(error))));
					},
				);
			});
		},
	};
}

const networkService = createNativeNetworkService();

/** True when the native network hook group is available. */
export function available(): boolean {
	return networkService.available();
}

/** Makes a network request through the native network hooks. */
export function fetch(input: string | URL, init?: HostRequestInit): Promise<HostResponseLike> {
	return networkService.fetch(input, init);
}

/** Makes a response with `body` and `init`. */
export function createResponse(body?: HostResponseBody, init?: HostResponseInit): HostResponseLike {
	return new HostResponse(body as HostResponseBody, init as HostResponseInit);
}

/** Makes an abort controller. */
export function createAbortController(): HostAbortControllerLike {
	return new HostAbortController();
}

/** The request options, response and abort controller shapes that a service caller uses. */
export type NetworkRequestInit = HostRequestInit;
export type NetworkResponse = HostResponseLike;
export type NetworkAbortController = HostAbortControllerLike;
