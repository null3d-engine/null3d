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
	HostRequestBody,
	HostRequestInit,
	HostResponseBody,
	HostResponseInit,
	HostResponseLike,
	NativeHostHooks,
	NativeNetworkRequest,
	NativeNetworkResponse,
} from '../types.ts';
import { HostURL, HostURLSearchParams } from '../url.ts';

/** The largest buffered response body; larger responses fail and use ranged GETs instead. */
export const MAX_NETWORK_BODY_BYTES = 64 * 1024 * 1024;

/** The largest request body the native fetch accepts, the same family as the response limit. */
export const MAX_NETWORK_REQUEST_BODY_BYTES = 64 * 1024 * 1024;

/** The largest body a keepalive request may carry, matching the browser's keepalive cap. */
export const MAX_KEEPALIVE_BODY_BYTES = 64 * 1024;

const STANDARD_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']);
const FORBIDDEN_METHODS = new Set(['TRACE', 'CONNECT', 'TRACK']);
const METHOD_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const FORBIDDEN_HEADERS = new Set([
	'accept-charset',
	'access-control-request-headers',
	'access-control-request-method',
	'connection',
	'content-length',
	'cookie',
	'cookie2',
	'date',
	'dnt',
	'expect',
	'host',
	'keep-alive',
	'referer',
	'te',
	'trailer',
	'transfer-encoding',
	'upgrade',
	'via',
]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_TEXT_TYPE = 'text/plain;charset=UTF-8';
const DEFAULT_FORM_TYPE = 'application/x-www-form-urlencoded;charset=UTF-8';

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

function normalizeRequestMethod(value: unknown): string {
	if (value === undefined) return 'GET';
	if (typeof value !== 'string') throw new TypeError('null3D: fetch method must be a string.');
	if (!METHOD_TOKEN.test(value))
		throw new TypeError(
			`null3D: fetch method ${JSON.stringify(value)} is not a valid HTTP method.`,
		);
	const upper = value.toUpperCase();
	if (FORBIDDEN_METHODS.has(upper))
		throw new TypeError(`null3D: fetch method ${value} is forbidden.`);
	return STANDARD_METHODS.has(upper) ? upper : value;
}

interface RequestOptions {
	readonly redirect: 'follow' | 'error';
	readonly keepalive: boolean;
}

function validateRequestOptions(init: HostRequestInit | undefined): RequestOptions {
	const redirect = init?.redirect;
	if (redirect !== undefined && redirect !== 'follow' && redirect !== 'error')
		throw new TypeError(
			`null3D: fetch option redirect=${JSON.stringify(redirect)} is not supported; use follow or error.`,
		);
	const credentials = init?.credentials;
	if (credentials !== undefined && credentials !== 'omit' && credentials !== 'same-origin')
		throw new TypeError(
			`null3D: fetch option credentials=${JSON.stringify(credentials)} is not supported; use omit or same-origin.`,
		);
	const mode = init?.mode;
	if (mode !== undefined && mode !== 'cors')
		throw new TypeError(
			`null3D: fetch option mode=${JSON.stringify(mode)} is not supported; use cors.`,
		);
	const cache = init?.cache;
	if (cache !== undefined && cache !== 'default' && cache !== 'no-store')
		throw new TypeError(
			`null3D: fetch option cache=${JSON.stringify(cache)} is not supported; use default or no-store.`,
		);
	const priority = init?.priority;
	if (priority !== undefined && priority !== 'auto')
		throw new TypeError(
			`null3D: fetch option priority=${JSON.stringify(priority)} is not supported; use auto.`,
		);
	const integrity = init?.integrity;
	if (integrity !== undefined && integrity !== '')
		throw new TypeError('null3D: fetch option integrity is not supported by the native host.');
	const keepalive = init?.keepalive;
	if (keepalive !== undefined && typeof keepalive !== 'boolean')
		throw new TypeError('null3D: fetch option keepalive must be a boolean.');
	return { redirect: redirect === 'error' ? 'error' : 'follow', keepalive: keepalive === true };
}

function isForbiddenHeader(name: string): boolean {
	const lower = name.toLowerCase();
	return FORBIDDEN_HEADERS.has(lower) || lower.startsWith('proxy-') || lower.startsWith('sec-');
}

function prepareHeaders(
	initial: HostRequestInit['headers'],
	defaultContentType: string | undefined,
): readonly (readonly [string, string])[] {
	if (initial === undefined)
		return defaultContentType === undefined ? [] : [['content-type', defaultContentType]];
	const headers = new HostHeaders(initial);
	for (const [name, value] of headers.entries()) {
		if (isForbiddenHeader(name)) headers.delete(name);
		else if (/[\r\n\0]/.test(name) || /[\r\n\0]/.test(value))
			throw new TypeError('null3D: fetch request headers cannot contain control characters.');
	}
	if (defaultContentType !== undefined && !headers.has('content-type'))
		headers.set('content-type', defaultContentType);
	return [...headers.entries()];
}

function copyViewBytes(bytes: ArrayBufferView): ArrayBuffer {
	const view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const copy = new Uint8Array(view.byteLength);
	copy.set(view);
	return copy.buffer;
}

interface EncodedBody {
	readonly present: boolean;
	readonly body?: ArrayBuffer;
	readonly contentType?: string;
}

function checkBodySize(size: number, keepalive: boolean, label: string): void {
	if (size > MAX_NETWORK_REQUEST_BODY_BYTES)
		throw new TypeError(
			`null3D: request body ${label} exceeds the ${MAX_NETWORK_REQUEST_BODY_BYTES}-byte limit.`,
		);
	if (keepalive && size > MAX_KEEPALIVE_BODY_BYTES)
		throw new TypeError(
			`null3D: keepalive request body ${label} exceeds the ${MAX_KEEPALIVE_BODY_BYTES}-byte limit.`,
		);
}

function unsupportedBody(value: unknown): TypeError {
	const kind = (value as { constructor?: { name?: unknown } } | null)?.constructor?.name;
	const label = typeof kind === 'string' && kind.length > 0 ? kind : 'unsupported';
	return new TypeError(
		`null3D: fetch request body type ${label} is not supported by the native host.`,
	);
}

function isBlobLike(value: unknown): value is {
	readonly size: number;
	readonly type?: unknown;
	readonly bytesNow?: unknown;
} {
	if (value === null || typeof value !== 'object') return false;
	const blob = value as { size?: unknown; arrayBuffer?: unknown; slice?: unknown };
	return (
		typeof blob.size === 'number' &&
		typeof blob.arrayBuffer === 'function' &&
		typeof blob.slice === 'function'
	);
}

function isURLSearchParamsLike(value: unknown): boolean {
	if (value === null || typeof value !== 'object') return false;
	const kind = (value as { constructor?: { name?: unknown } }).constructor?.name;
	return kind === 'URLSearchParams';
}

function encodeRequestBody(value: HostRequestBody | undefined, keepalive: boolean): EncodedBody {
	if (value === undefined || value === null) return { present: false };
	if (typeof value === 'string') {
		const bytes = utf8Codec.encode(value);
		checkBodySize(bytes.byteLength, keepalive, 'string');
		const copy = new Uint8Array(bytes.byteLength);
		copy.set(bytes);
		return { present: true, body: copy.buffer, contentType: DEFAULT_TEXT_TYPE };
	}
	if (value instanceof ArrayBuffer) {
		checkBodySize(value.byteLength, keepalive, 'bytes');
		return { present: true, body: value.slice(0) };
	}
	if (ArrayBuffer.isView(value)) {
		checkBodySize(value.byteLength, keepalive, 'view');
		return { present: true, body: copyViewBytes(value) };
	}
	if (value instanceof HostURLSearchParams || isURLSearchParamsLike(value)) {
		const params = value as { toString(): string };
		const bytes = utf8Codec.encode(params.toString());
		checkBodySize(bytes.byteLength, keepalive, 'URLSearchParams');
		const copy = new Uint8Array(bytes.byteLength);
		copy.set(bytes);
		return { present: true, body: copy.buffer, contentType: DEFAULT_FORM_TYPE };
	}
	if (value instanceof HostBlob || isBlobLike(value)) {
		const blob = value as { size: number; type?: unknown; bytesNow?: unknown };
		if (!Number.isFinite(blob.size) || blob.size < 0) throw unsupportedBody(value);
		checkBodySize(blob.size, keepalive, 'blob');
		const bytesNow = blob.bytesNow;
		if (typeof bytesNow !== 'function') throw unsupportedBody(value);
		const bytes = (bytesNow as () => unknown).call(blob);
		if (bytes === undefined || bytes === null)
			throw new TypeError('null3D: fetch request body blob has chunks that are not synchronous.');
		if (!(bytes instanceof Uint8Array) && !ArrayBuffer.isView(bytes))
			throw new TypeError('null3D: fetch request body blob returned invalid bytes.');
		const view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		if (view.byteLength !== blob.size)
			throw new TypeError('null3D: fetch request body blob size changed while copying.');
		const copy = new Uint8Array(view.byteLength);
		copy.set(view);
		const type = typeof blob.type === 'string' && blob.type !== '' ? blob.type : undefined;
		return { present: true, body: copy.buffer, contentType: type };
	}
	throw unsupportedBody(value);
}

function assertNoBody(init: HostRequestInit | undefined, method: string, href: string): void {
	if (init?.body !== undefined && init.body !== null)
		throw new TypeError(`null3D: fetch ${method} ${href} with a request body is not supported.`);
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
	assertNoBody(init, method, href);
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
	assertNoBody(init, method, href);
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
			const options = validateRequestOptions(init);
			if (String(input).startsWith('blob:')) return fetchBlob(hooks, String(input), init);
			const resolved = resolveUrlAddress(hooks, input);
			if (resolved.asset) {
				if (hooks === undefined)
					throw new Error('null3D: the native host hooks are not available.');
				return fetchAsset(hooks, resolved, init);
			}
			const network = hooks?.network;
			const href = resolved.href;
			const method = normalizeRequestMethod(init?.method);
			if ((method === 'GET' || method === 'HEAD') && init?.body !== undefined && init.body !== null)
				throw new TypeError(`null3D: fetch ${method} ${href} cannot have a request body.`);
			const encoded = encodeRequestBody(init?.body, options.keepalive);
			const headers = prepareHeaders(init?.headers, encoded.contentType);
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
				const request: NativeNetworkRequest = {
					id,
					method,
					url: href,
					headers,
					...(encoded.present ? { body: encoded.body } : {}),
					...(options.keepalive ? { keepalive: true } : {}),
					...(options.redirect === 'error' ? { redirect: 'error' } : {}),
				};
				let pending: Promise<NativeNetworkResponse>;
				try {
					pending = network.networkFetch(request);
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
						if (
							options.redirect === 'error' &&
							REDIRECT_STATUSES.has(response.status) &&
							response.headers.some(([name]) => name.toLowerCase() === 'location')
						) {
							finish(() =>
								reject(
									new TypeError(
										`null3D: fetch ${href} received a redirect response with redirect: 'error'.`,
									),
								),
							);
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
