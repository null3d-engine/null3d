// The native side of the host interface. It reads the hooks that the JavaScriptCore host installs
// on `globalThis.__null3dHost`, and supplies the helpers that JavaScriptCore does not have, such
// as URL, Blob, Response and structured clone, in TypeScript. The hooks are read on each call, so
// a test can replace them and a worker thread can share the same implementation.

import { createNativeCanvas } from './canvas.ts';
import {
	cloneValue,
	decodeBase64,
	encodeBase64,
	HostAbortController,
	HostBlob,
	HostHeaders,
	HostImageBitmap,
	HostImageData,
	HostResponse,
	type TextCodec,
	transformDecodedImage,
} from './helpers.ts';
import {
	cloneForMessage,
	createLocalMessageChannel,
	LocalBroadcastChannel,
	type MessageRuntime,
	NativeWorker,
	normalizeTransfer,
} from './messages.ts';
import { nativeHostHooks } from './native-hooks.ts';
import type {
	Host,
	HostBlobPart,
	HostDeviceFacts,
	HostHeadersInit,
	HostImageBitmapLike,
	HostImageBitmapOptions,
	HostImageSource,
	HostLocationLike,
	HostMediaQueryListLike,
	HostNavigatorLike,
	HostRequestInit,
	HostResponseBody,
	HostResponseInit,
	HostScreenLike,
	HostTransferable,
	HostTransferOptions,
	NativeDeviceFacts,
	NativeHostHooks,
	NativeImageDecodeOptions,
} from './types.ts';
import { HostURL, HostURLSearchParams } from './url.ts';

const DEFAULT_ASSET_BASE = 'https://appassets.androidplatform.net/';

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

function requireHooks(): NativeHostHooks {
	const hooks = nativeHostHooks();
	if (hooks === undefined) throw new Error('null3D: the native host hooks are not available.');
	return hooks;
}

function textCodec(): TextCodec {
	return {
		encode(text: string): Uint8Array {
			return new Uint8Array(requireHooks().utf8Encode(text));
		},
		decode(bytes: Uint8Array, fatal = false): string {
			return requireHooks().utf8Decode(toArrayBuffer(bytes), fatal);
		},
	};
}

function toArrayBuffer(value: unknown): ArrayBuffer {
	if (value instanceof ArrayBuffer) return value;
	if (ArrayBuffer.isView(value)) {
		const view = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
		if (
			value.buffer instanceof ArrayBuffer &&
			value.byteOffset === 0 &&
			value.byteLength === value.buffer.byteLength
		)
			return value.buffer;
		const copy = new Uint8Array(view.byteLength);
		copy.set(view);
		return copy.buffer;
	}
	throw new TypeError('UTF-8 decode expects an ArrayBuffer or a byte view.');
}

function formatLogArg(value: unknown): string {
	if (typeof value === 'string') return value;
	if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
	if (typeof value === 'bigint' || typeof value === 'symbol') return value.toString();
	if (value === undefined) return 'undefined';
	if (typeof value === 'object' && value !== null) {
		try {
			return JSON.stringify(value);
		} catch {
			return String(value);
		}
	}
	return String(value);
}

function deviceFactsFrom(hooks: NativeHostHooks): HostDeviceFacts {
	const facts: NativeDeviceFacts = hooks.deviceFacts();
	return {
		userAgent: String(facts.userAgent ?? ''),
		hardwareConcurrency: Number(facts.hardwareConcurrency ?? 0),
		...(typeof facts.deviceMemory === 'number' ? { deviceMemory: facts.deviceMemory } : {}),
		devicePixelRatio: Number(facts.devicePixelRatio ?? 1),
		screenWidth: Number(facts.screenWidth ?? 0),
		screenHeight: Number(facts.screenHeight ?? 0),
		locationHref: String(facts.locationHref ?? ''),
		crossOriginIsolated: facts.crossOriginIsolated === true,
		...(typeof facts.pointerCoarse === 'boolean' ? { pointerCoarse: facts.pointerCoarse } : {}),
		...(typeof facts.prefersReducedMotion === 'boolean'
			? { prefersReducedMotion: facts.prefersReducedMotion }
			: {}),
		...(facts.colorScheme === 'light' || facts.colorScheme === 'dark'
			? { colorScheme: facts.colorScheme }
			: {}),
	};
}

interface AssetAddress {
	readonly href: string;
	readonly path: string;
}

function resolveAssetAddress(hooks: NativeHostHooks, address: string | URL): AssetAddress {
	const facts = deviceFactsFrom(hooks);
	const baseHref = facts.locationHref || DEFAULT_ASSET_BASE;
	let url: HostURL;
	try {
		url = new HostURL(String(address), baseHref);
	} catch {
		throw new Error(`null3D: invalid app asset URL: ${String(address)}`);
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:')
		throw new Error(`null3D: cannot read ${url.href} as a native app asset.`);
	const base = new HostURL(baseHref);
	if (url.origin !== base.origin)
		throw new Error(
			`null3D: readAsset, readAssetRange and fetch cannot load the network URL ${url.href} in the native app yet.`,
		);
	let path = url.pathname.replace(/^\/+/, '');
	try {
		path = decodeURIComponent(path);
	} catch {
		// Keep the encoded path when it holds a percent sequence that is not text.
	}
	return { href: url.href, path };
}

function validateRange(offset: number, length: number): void {
	if (!Number.isInteger(offset) || offset < 0)
		throw new RangeError('the read offset must be a non-negative integer.');
	if (!Number.isInteger(length) || length < 0)
		throw new RangeError('the read length must be a non-negative integer.');
}

function isBitmapLike(value: HostImageSource): value is HostImageBitmapLike {
	if (value === null || typeof value !== 'object') return false;
	const bitmap = value as Partial<HostImageBitmapLike>;
	return (
		typeof bitmap.width === 'number' &&
		typeof bitmap.height === 'number' &&
		ArrayBuffer.isView(bitmap.data) &&
		typeof bitmap.close === 'function'
	);
}

async function imageSourceBytes(source: HostImageSource): Promise<ArrayBuffer> {
	if (source === null || typeof source !== 'object')
		throw new Error('null3D: createImageBitmap source is not supported by the native host.');
	const blob = source as Partial<HostBlob>;
	if (typeof blob.arrayBuffer === 'function' && typeof blob.size === 'number') {
		const buffer = await blob.arrayBuffer();
		if (!(buffer instanceof ArrayBuffer))
			throw new TypeError('The image source did not give an ArrayBuffer.');
		return buffer;
	}
	if (source instanceof ArrayBuffer) return source;
	if (ArrayBuffer.isView(source)) return toArrayBuffer(source);
	throw new Error('null3D: createImageBitmap source is not supported by the native host.');
}

function mapImageOptions(options?: HostImageBitmapOptions): NativeImageDecodeOptions {
	const mapped: NativeImageDecodeOptions = {};
	if (options === undefined) return mapped;
	const premultiply = options.premultiplyAlpha;
	if (premultiply !== undefined) {
		if (premultiply === 'none' || premultiply === 'premultiply')
			mapped.premultiplyAlpha = premultiply;
		else if (premultiply !== 'default')
			throw new TypeError(`Unsupported premultiplyAlpha value: ${String(premultiply)}`);
	}
	const color = options.colorSpaceConversion;
	if (color !== undefined) {
		if (color === 'none' || color === 'default') mapped.colorSpaceConversion = color;
		else throw new TypeError(`Unsupported colorSpaceConversion value: ${String(color)}`);
	}
	const orientation = options.imageOrientation;
	if (orientation !== undefined) {
		if (orientation === 'from-image' || orientation === 'flipY')
			mapped.imageOrientation = orientation;
		else
			throw new Error(
				`null3D: createImageBitmap imageOrientation '${String(orientation)}' is not supported by the native host.`,
			);
	}
	const quality = options.resizeQuality;
	if (quality !== undefined) {
		if (quality === 'low' || quality === 'medium' || quality === 'high')
			mapped.resizeQuality = quality;
		else
			throw new Error(
				`null3D: createImageBitmap resizeQuality '${String(quality)}' is not supported by the native host.`,
			);
	}
	if (options.resizeWidth !== undefined) {
		if (!Number.isFinite(options.resizeWidth) || options.resizeWidth <= 0)
			throw new RangeError('The requested image width must be positive and finite.');
		mapped.resizeWidth = options.resizeWidth;
	}
	if (options.resizeHeight !== undefined) {
		if (!Number.isFinite(options.resizeHeight) || options.resizeHeight <= 0)
			throw new RangeError('The requested image height must be positive and finite.');
		mapped.resizeHeight = options.resizeHeight;
	}
	return mapped;
}

function evaluateMediaQuery(query: string, facts: HostDeviceFacts): boolean {
	const text = query.toLowerCase();
	const predicates: boolean[] = [];
	for (const match of text.matchAll(
		/\(\s*(min|max)-(width|height)\s*:\s*([0-9]*\.?[0-9]+)px\s*\)/g,
	)) {
		const bound = match[1] as string;
		const edge = match[2] as string;
		const value = Number(match[3]);
		const actual = edge === 'width' ? facts.screenWidth : facts.screenHeight;
		predicates.push(bound === 'min' ? actual >= value : actual <= value);
	}
	if (/\(\s*pointer\s*:\s*coarse\s*\)/.test(text)) predicates.push(facts.pointerCoarse === true);
	if (/\(\s*pointer\s*:\s*fine\s*\)/.test(text)) predicates.push(facts.pointerCoarse === false);
	if (/\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/.test(text))
		predicates.push(facts.prefersReducedMotion === true);
	if (/\(\s*prefers-color-scheme\s*:\s*dark\s*\)/.test(text))
		predicates.push(facts.colorScheme === 'dark');
	if (/\(\s*prefers-color-scheme\s*:\s*light\s*\)/.test(text))
		predicates.push(facts.colorScheme === 'light');
	if (predicates.length === 0) return false;
	return predicateAll(text, predicates);
}

function predicateAll(text: string, predicates: readonly boolean[]): boolean {
	const negated = /^\s*not\s+/.test(text);
	const all = predicates.every(Boolean);
	return negated ? !all : all;
}

/** Makes the native host, which delegates to `globalThis.__null3dHost`. */
export function createNativeHost(): Host {
	const codec = textCodec();
	const runtime: MessageRuntime = {
		clone<T>(value: T, transfer?: HostTransferable[]): T {
			return cloneForMessage(value, transfer);
		},
		schedule(callback: () => void): void {
			requireHooks().queueMicrotask(callback);
		},
	};
	const unsupported = (api: string): never => {
		throw new Error(`null3D: ${api} is not supported by the native host yet.`);
	};
	const facts = (): HostDeviceFacts => deviceFactsFrom(requireHooks());
	const locationLike = (): HostLocationLike => {
		const url = new HostURL(facts().locationHref || DEFAULT_ASSET_BASE);
		return {
			get href() {
				return url.href;
			},
			get origin() {
				return url.origin;
			},
			get protocol() {
				return url.protocol;
			},
			get host() {
				return url.host;
			},
			get hostname() {
				return url.hostname;
			},
			get port() {
				return url.port;
			},
			get pathname() {
				return url.pathname;
			},
			get search() {
				return url.search;
			},
			get hash() {
				return url.hash;
			},
			get searchParams() {
				return url.searchParams as unknown as URLSearchParams;
			},
			toString() {
				return url.href;
			},
		};
	};
	const host: Host = {
		kind: 'native',
		now(): number {
			return requireHooks().now();
		},
		requestAnimationFrame(callback: (time: number) => void): number {
			if (typeof callback !== 'function')
				throw new TypeError('requestAnimationFrame expects a function.');
			return requireHooks().requestFrame(callback);
		},
		cancelAnimationFrame(id: number): void {
			requireHooks().cancelFrame(id);
		},
		setTimeout(
			callback: (...args: unknown[]) => void,
			timeout?: number,
			...args: unknown[]
		): number {
			if (typeof callback !== 'function') throw new TypeError('setTimeout expects a function.');
			const delay = timeout === undefined ? 0 : Math.max(0, Number(timeout) || 0);
			return requireHooks().setTimeout(() => callback(...args), delay);
		},
		clearTimeout(id?: number): void {
			if (typeof id === 'number') requireHooks().clearTimeout(id);
		},
		setInterval(
			callback: (...args: unknown[]) => void,
			timeout?: number,
			...args: unknown[]
		): number {
			if (typeof callback !== 'function') throw new TypeError('setInterval expects a function.');
			const delay = timeout === undefined ? 0 : Math.max(0, Number(timeout) || 0);
			return requireHooks().setInterval(() => callback(...args), delay);
		},
		clearInterval(id?: number): void {
			if (typeof id === 'number') requireHooks().clearInterval(id);
		},
		queueMicrotask(callback: () => void): void {
			if (typeof callback !== 'function') throw new TypeError('queueMicrotask expects a function.');
			requireHooks().queueMicrotask(callback);
		},
		log(level, ...args: unknown[]): void {
			requireHooks().log(level, args.map(formatLogArg).join(' '));
		},
		url(input: string | URL, base?: string | URL): URL {
			return new HostURL(
				String(input),
				base === undefined ? undefined : String(base),
			) as unknown as URL;
		},
		urlSearchParams(init?): URLSearchParams {
			return new HostURLSearchParams(
				init as ConstructorParameters<typeof HostURLSearchParams>[0],
			) as unknown as URLSearchParams;
		},
		importMetaUrl(): string {
			const meta = (globalThis as { __null3dImportMetaUrl?: unknown }).__null3dImportMetaUrl;
			if (typeof meta === 'string') return meta;
			const href = facts().locationHref || DEFAULT_ASSET_BASE;
			const options = (globalThis as { __null3dStartOptions?: unknown }).__null3dStartOptions;
			if (typeof options !== 'string' || options === '') return href;
			const suffix = options.startsWith('?') ? options : `?${options}`;
			return `${href}${href.includes('?') ? `&${suffix.slice(1)}` : suffix}`;
		},
		async readAsset(address: string | URL): Promise<ArrayBuffer> {
			const hooks = requireHooks();
			const { path } = resolveAssetAddress(hooks, address);
			return hooks.readAsset(path);
		},
		async readAssetRange(
			address: string | URL,
			offset: number,
			length: number,
		): Promise<ArrayBuffer> {
			validateRange(offset, length);
			const hooks = requireHooks();
			const { path } = resolveAssetAddress(hooks, address);
			return hooks.readAssetRange(path, offset, length);
		},
		async fetch(input: string | URL, init?: HostRequestInit) {
			const hooks = requireHooks();
			const { href, path } = resolveAssetAddress(hooks, input);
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
				method === 'HEAD' ? null : new Uint8Array(asset),
				{ status: 200, statusText: 'OK', headers: responseHeaders },
				codec,
				href,
			);
		},
		utf8Encode(text?: string): Uint8Array {
			const hooks = requireHooks();
			return new Uint8Array(hooks.utf8Encode(text === undefined ? undefined : String(text)));
		},
		utf8Decode(bytes: ArrayBuffer | ArrayBufferView, fatal?: boolean): string {
			return requireHooks().utf8Decode(toArrayBuffer(bytes), fatal);
		},
		clone<T>(value: T, options?: { transfer?: ArrayBuffer[] }): T {
			return cloneValue(value, options);
		},
		encodeBase64(text: string): string {
			return encodeBase64(String(text));
		},
		decodeBase64(text: string): string {
			return decodeBase64(String(text));
		},
		createBlob(parts?: HostBlobPart[], options?: { type?: string }) {
			return new HostBlob(parts ?? [], options, codec);
		},
		createHeaders(init?: HostHeadersInit) {
			return new HostHeaders(init);
		},
		createResponse(body?: HostResponseBody, init?: HostResponseInit) {
			return new HostResponse(body, init, codec);
		},
		createAbortController() {
			return new HostAbortController();
		},
		createCanvas(options) {
			return createNativeCanvas(requireHooks, options);
		},
		deviceFacts(): HostDeviceFacts {
			return facts();
		},
		navigator(): HostNavigatorLike {
			const current = facts();
			const hooks = requireHooks() as NativeHostHooks & { gpu?: unknown };
			const nativeNavigator = (globalThis as { navigator?: { gpu?: unknown } }).navigator;
			const gpu = nativeNavigator?.gpu ?? hooks.gpu;
			return {
				userAgent: current.userAgent,
				hardwareConcurrency: current.hardwareConcurrency,
				...(current.deviceMemory !== undefined ? { deviceMemory: current.deviceMemory } : {}),
				...(gpu !== undefined ? { gpu } : {}),
				getGamepads() {
					return unsupported('navigator.getGamepads');
				},
			};
		},
		screen(): HostScreenLike {
			const current = facts();
			return {
				width: current.screenWidth,
				height: current.screenHeight,
				availWidth: current.screenWidth,
				availHeight: current.screenHeight,
				colorDepth: 24,
				pixelDepth: 24,
			};
		},
		matchMedia(query: string): HostMediaQueryListLike {
			const matches = evaluateMediaQuery(query, facts());
			return {
				matches,
				media: String(query),
				onchange: null,
				addEventListener() {},
				removeEventListener() {},
				addListener() {},
				removeListener() {},
			};
		},
		location(): HostLocationLike {
			return locationLike();
		},
		crossOriginIsolated(): boolean {
			return facts().crossOriginIsolated;
		},
		async createImageBitmap(
			source: HostImageSource,
			options?: HostImageBitmapOptions,
		): Promise<HostImageBitmapLike> {
			if (isBitmapLike(source)) return transformDecodedImage(source, options);
			const hooks = requireHooks();
			const bytes = await imageSourceBytes(source);
			const decoded = await hooks.decodeImage(bytes, mapImageOptions(options));
			return new HostImageBitmap(
				decoded.width,
				decoded.height,
				new Uint8ClampedArray(decoded.pixels),
				decoded.format,
			);
		},
		createImageData(dataOrWidth, widthOrHeight, height?) {
			return new HostImageData(dataOrWidth, widthOrHeight, height);
		},
		createWorker(script: string | URL, _options?: { type?: string; name?: string }) {
			const hooks = requireHooks();
			if (
				typeof hooks.startWorker !== 'function' ||
				typeof hooks.postToWorker !== 'function' ||
				typeof hooks.terminateWorker !== 'function'
			)
				throw new Error('null3D: the native host cannot start workers in this context.');
			const baseHref = facts().locationHref || DEFAULT_ASSET_BASE;
			const url = new HostURL(String(script), baseHref);
			const key = url.searchParams.get('worker');
			if (key === null || key === '')
				throw new Error(`null3D: the native Worker script URL has no worker key: ${url.href}`);
			return new NativeWorker(key, hooks);
		},
		createMessageChannel() {
			return createLocalMessageChannel(runtime);
		},
		createBroadcastChannel(name: string) {
			return new LocalBroadcastChannel(name, runtime);
		},
		workerPostMessage(message: unknown, transfer?: HostTransferOptions): void {
			const hooks = requireHooks();
			if (typeof hooks.postToMain !== 'function')
				throw new Error('null3D: this context is not a native worker thread.');
			if (transfer === undefined) hooks.postToMain(message);
			else hooks.postToMain(message, normalizeTransfer(transfer));
		},
		workerSetMessageHandler(handler: ((data: unknown) => void) | null): void {
			const hooks = requireHooks();
			if (typeof hooks.setWorkerMessageHandler !== 'function')
				throw new Error('null3D: this context is not a native worker thread.');
			hooks.setWorkerMessageHandler(handler ?? (() => {}));
		},
		workerName(): string | undefined {
			const name = (globalThis as { __null3dWorkerName?: unknown }).__null3dWorkerName;
			return typeof name === 'string' ? name : undefined;
		},
		workerStartOptions(): string | undefined {
			const options = (globalThis as { __null3dStartOptions?: unknown }).__null3dStartOptions;
			return typeof options === 'string' ? options : undefined;
		},
		unsupported,
	};
	return host;
}
