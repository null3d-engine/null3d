// The network host service, native side. It routes app-asset addresses to readAsset and network
// addresses to the native network hook group, validating A2's GET/HEAD rules and turning the
// platform result into the host's Response shape.

import {
	HostAbortController,
	HostBlob,
	HostHeaders,
	HostResponse,
	toArrayBuffer,
	utf8Codec,
} from '../helpers.ts';
import { NATIVE_ASSET_BASE, nativeHostHooks } from '../native-hooks.ts';
import type {
	HostAbortControllerLike,
	HostAbortSignalLike,
	HostNetwork,
	HostRequestInit,
	HostResponseBody,
	HostResponseInit,
	HostResponseLike,
	NativeHostHooks,
	NativeNetworkResponse,
} from '../types.ts';
import { HostURL } from '../url.ts';

/** The largest buffered response body; larger responses fail and use ranged GETs instead. */
export const MAX_NETWORK_BODY_BYTES = 64 * 1024 * 1024;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
	avif: 'image/avif',
	css: 'text/css',
	glb: 'model/gltf-binary',
	gltf: 'model/gltf+json',
	html: 'text/html',
	jpeg: 'image/jpeg',
	jpg: 'image/jpeg',
	js: 'text/javascript',
	json: 'application/json',
	ktx2: 'image/ktx2',
	mjs: 'text/javascript',
	png: 'image/png',
	svg: 'image/svg+xml',
	text: 'text/plain',
	txt: 'text/plain',
	wasm: 'application/wasm',
	webp: 'image/webp',
	wgsl: 'text/plain',
};

function contentTypeFor(path: string): string | undefined {
	const name = path.slice(path.lastIndexOf('/') + 1);
	const dot = name.lastIndexOf('.');
	if (dot < 0) return undefined;
	return CONTENT_TYPES[name.slice(dot + 1).toLowerCase()];
}

interface AssetAddress {
	readonly href: string;
	readonly path: string;
}

interface ResolvedAddress extends AssetAddress {
	readonly asset: boolean;
}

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

/** The address that relative addresses resolve against on the native host. */
export function baseHrefOf(hooks: NativeHostHooks | undefined): string {
	const facts = hooks?.deviceFacts?.();
	const href = facts && typeof facts.locationHref === 'string' ? facts.locationHref : '';
	return href || NATIVE_ASSET_BASE;
}

function resolveUrlAddress(
	hooks: NativeHostHooks | undefined,
	address: string | URL,
): ResolvedAddress {
	const baseHref = baseHrefOf(hooks);
	let resolved: HostURL;
	try {
		resolved = new HostURL(String(address), baseHref);
	} catch {
		throw new Error(`null3D: invalid network URL: ${String(address)}`);
	}
	if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:')
		throw new Error(
			`null3D: cannot read ${resolved.href} as a native app asset; network fetch supports only http and https URLs, not ${resolved.protocol}`,
		);
	const base = new HostURL(baseHref);
	if (resolved.origin !== base.origin) return { href: resolved.href, path: '', asset: false };
	let path = resolved.pathname.replace(/^\/+/, '');
	try {
		path = decodeURIComponent(path);
	} catch {
		// Keep the encoded path when it holds a percent sequence that is not text.
	}
	return { href: resolved.href, path, asset: true };
}

/** Resolves an app-asset address, refusing a network URL. */
export function resolveAssetAddress(hooks: NativeHostHooks, address: string | URL): AssetAddress {
	const resolved = resolveUrlAddress(hooks, address);
	if (!resolved.asset)
		throw new Error(
			`null3D: readAsset and readAssetRange cannot load the network URL ${resolved.href}; use fetch for network URLs.`,
		);
	return { href: resolved.href, path: resolved.path };
}

function fetchAsset(
	hooks: NativeHostHooks,
	resolved: ResolvedAddress,
	init: HostRequestInit | undefined,
): HostResponseLike {
	const { href, path } = resolved;
	const signal = init?.signal;
	if (signal?.aborted) throw signal.reason;
	const method = (init?.method ?? 'GET').toUpperCase();
	if (method !== 'GET' && method !== 'HEAD')
		throw new Error(`null3D: fetch ${method} ${href} is not supported by the native host yet.`);
	const asset = hooks.readAsset(path);
	if (signal?.aborted) throw signal.reason;
	const responseHeaders = new HostHeaders();
	responseHeaders.set('content-length', String(asset.byteLength));
	const type = contentTypeFor(path);
	if (type !== undefined) responseHeaders.set('content-type', type);
	return new HostResponse(
		method === 'HEAD' ? null : HostBlob.owning([asset]),
		{ status: 200, statusText: 'OK', headers: responseHeaders },
		utf8Codec,
		href,
	);
}

/** Reads an object address from the host's table, as a fetch of a blob address does. */
function fetchBlob(
	hooks: NativeHostHooks | undefined,
	href: string,
	init: HostRequestInit | undefined,
): HostResponseLike {
	const signal = init?.signal;
	if (signal?.aborted) throw signal.reason;
	const method = (init?.method ?? 'GET').toUpperCase();
	if (method !== 'GET') throw new TypeError(`null3D: fetch ${method} ${href} is not supported.`);
	const entry = hooks?.blobUrlRead?.(href);
	if (!entry) throw new TypeError(`null3D: ${href} names no blob, or it was revoked.`);
	const headers = new HostHeaders();
	headers.set('content-length', String(entry.bytes.byteLength));
	if (entry.type !== '') headers.set('content-type', entry.type);
	return new HostResponse(
		HostBlob.owning([entry.bytes]),
		{ status: 200, statusText: 'OK', headers },
		utf8Codec,
		href,
	);
}

/** Makes the native network service over the native network hook group. */
export function createNativeNetworkService(): HostNetwork {
	let nextId = 1;
	return {
		available(): boolean {
			const hooks = nativeHostHooks();
			return (
				typeof hooks?.network?.networkFetch === 'function' || typeof hooks?.readAsset === 'function'
			);
		},
		async fetch(input: string | URL, init?: HostRequestInit): Promise<HostResponseLike> {
			const hooks = nativeHostHooks();
			if (String(input).startsWith('blob:')) return fetchBlob(hooks, String(input), init);
			const resolved = resolveUrlAddress(hooks, input);
			if (resolved.asset) {
				if (hooks === undefined)
					throw new Error('null3D: the native host hooks are not available.');
				return fetchAsset(hooks, resolved, init);
			}
			const network = hooks?.network;
			const href = resolved.href;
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
								HostBlob.owning([body]),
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

/** True when the native host can serve asset or network fetches. */
export function available(): boolean {
	return networkService.available();
}

/** Makes a request for an app asset or a network URL through the native host. */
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
