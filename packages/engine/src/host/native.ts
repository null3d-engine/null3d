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
	toArrayBuffer,
	transformDecodedImage,
} from './helpers.ts';
import {
	cloneForMessage,
	createLocalMessageChannel,
	LocalBroadcastChannel,
	type MessageRuntime,
	NativeBroadcastChannel,
	NativeWorker,
	normalizeTransfer,
} from './messages.ts';
import { requireNativeHostHooks } from './native-hooks.ts';
import { createNativeAudioService } from './services/audio.native.ts';
import { createNativeDebugService } from './services/debug.native.ts';
import { createNativeInputService } from './services/input.native.ts';
import { createNativeLifecycleService } from './services/lifecycle.native.ts';
import { log } from './services/log.native.ts';
import { createNativeMediaService } from './services/media.native.ts';
import { createNativeNetworkService } from './services/network.native.ts';
import { createNativeStorageService } from './services/storage.native.ts';
import { createNativeStreamsService } from './services/streams.native.ts';
import { utf8Decode, utf8Encode } from './services/text.native.ts';
import {
	clearInterval,
	clearTimeout,
	now,
	queueMicrotask,
	setInterval,
	setTimeout,
} from './services/timers.native.ts';
import { createNativeUiService } from './services/ui.native.ts';
import { url } from './services/url.native.ts';
import { createNativeViewService } from './services/view.native.ts';
import type {
	Host,
	HostBlobPart,
	HostDeviceFacts,
	HostHeadersInit,
	HostImageBitmapLike,
	HostImageBitmapOptions,
	HostImageDataLike,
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
import { HostURLSearchParams } from './url.ts';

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

function textCodec(): TextCodec {
	return {
		encode(text: string): Uint8Array {
			return utf8Encode(text);
		},
		decode(bytes: Uint8Array, fatal = false): string {
			return utf8Decode(bytes, fatal);
		},
	};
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

interface ResolvedAddress extends AssetAddress {
	readonly asset: boolean;
}

function resolveUrlAddress(hooks: NativeHostHooks, address: string | URL): ResolvedAddress {
	const facts = deviceFactsFrom(hooks);
	const baseHref = facts.locationHref || DEFAULT_ASSET_BASE;
	let resolved: URL;
	try {
		resolved = url(String(address), baseHref);
	} catch {
		throw new Error(`null3D: invalid app asset URL: ${String(address)}`);
	}
	if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:')
		throw new Error(`null3D: cannot read ${resolved.href} as a native app asset.`);
	const base = url(baseHref);
	if (resolved.origin !== base.origin) return { href: resolved.href, path: '', asset: false };
	let path = resolved.pathname.replace(/^\/+/, '');
	try {
		path = decodeURIComponent(path);
	} catch {
		// Keep the encoded path when it holds a percent sequence that is not text.
	}
	return { href: resolved.href, path, asset: true };
}

function resolveAssetAddress(hooks: NativeHostHooks, address: string | URL): AssetAddress {
	const resolved = resolveUrlAddress(hooks, address);
	if (!resolved.asset)
		throw new Error(
			`null3D: readAsset and readAssetRange cannot load the network URL ${resolved.href}; use fetch for network URLs.`,
		);
	return { href: resolved.href, path: resolved.path };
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

function isImageDataLike(value: HostImageSource): value is HostImageDataLike {
	if (value === null || typeof value !== 'object') return false;
	const image = value as Partial<HostImageDataLike>;
	return (
		typeof image.width === 'number' &&
		typeof image.height === 'number' &&
		ArrayBuffer.isView(image.data)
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
			requireNativeHostHooks().queueMicrotask(callback);
		},
	};
	const unsupported = (api: string): never => {
		throw new Error(`null3D: ${api} is not supported by the native host yet.`);
	};
	const network = createNativeNetworkService();
	const facts = (): HostDeviceFacts => deviceFactsFrom(requireNativeHostHooks());
	const locationLike = (): HostLocationLike => {
		const locationUrl = url(facts().locationHref || DEFAULT_ASSET_BASE);
		return {
			get href() {
				return locationUrl.href;
			},
			get origin() {
				return locationUrl.origin;
			},
			get protocol() {
				return locationUrl.protocol;
			},
			get host() {
				return locationUrl.host;
			},
			get hostname() {
				return locationUrl.hostname;
			},
			get port() {
				return locationUrl.port;
			},
			get pathname() {
				return locationUrl.pathname;
			},
			get search() {
				return locationUrl.search;
			},
			get hash() {
				return locationUrl.hash;
			},
			get searchParams() {
				return locationUrl.searchParams as unknown as URLSearchParams;
			},
			toString() {
				return locationUrl.href;
			},
		};
	};
	const host: Host = {
		kind: 'native',
		now,
		requestAnimationFrame(callback: (time: number) => void): number {
			if (typeof callback !== 'function')
				throw new TypeError('requestAnimationFrame expects a function.');
			return requireNativeHostHooks().requestFrame(callback);
		},
		cancelAnimationFrame(id: number): void {
			requireNativeHostHooks().cancelFrame(id);
		},
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		queueMicrotask,
		log,
		url,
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
			const hooks = requireNativeHostHooks();
			const { path } = resolveAssetAddress(hooks, address);
			return hooks.readAsset(path);
		},
		async readAssetRange(
			address: string | URL,
			offset: number,
			length: number,
		): Promise<ArrayBuffer> {
			validateRange(offset, length);
			const hooks = requireNativeHostHooks();
			const { path } = resolveAssetAddress(hooks, address);
			return hooks.readAssetRange(path, offset, length);
		},
		async fetch(input: string | URL, init?: HostRequestInit) {
			const hooks = requireNativeHostHooks();
			const resolved = resolveUrlAddress(hooks, input);
			if (!resolved.asset) return network.fetch(resolved.href, init);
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
				method === 'HEAD' ? null : new Uint8Array(asset),
				{ status: 200, statusText: 'OK', headers: responseHeaders },
				codec,
				href,
			);
		},
		utf8Encode,
		utf8Decode,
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
			return createNativeCanvas(requireNativeHostHooks, options);
		},
		deviceFacts(): HostDeviceFacts {
			return facts();
		},
		navigator(): HostNavigatorLike {
			const current = facts();
			const hooks = requireNativeHostHooks() as NativeHostHooks & { gpu?: unknown };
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
			if (isImageDataLike(source)) {
				const format = options?.colorSpaceConversion === 'none' ? 'rgba8' : 'rgba8-srgb';
				return transformDecodedImage(
					new HostImageBitmap(source.width, source.height, source.data, format),
					options,
				);
			}
			const hooks = requireNativeHostHooks();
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
			const hooks = requireNativeHostHooks();
			if (
				typeof hooks.startWorker !== 'function' ||
				typeof hooks.postToWorker !== 'function' ||
				typeof hooks.terminateWorker !== 'function'
			)
				throw new Error('null3D: the native host cannot start workers in this context.');
			const baseHref = facts().locationHref || DEFAULT_ASSET_BASE;
			const workerUrl = url(String(script), baseHref);
			const key = workerUrl.searchParams.get('worker');
			if (key === null || key === '')
				throw new Error(
					`null3D: the native Worker script URL has no worker key: ${workerUrl.href}`,
				);
			return new NativeWorker(key, hooks);
		},
		createMessageChannel() {
			return createLocalMessageChannel(runtime);
		},
		createBroadcastChannel(name: string) {
			const hooks = requireNativeHostHooks();
			const { broadcastOpen, broadcastPost, broadcastClose } = hooks;
			if (
				typeof broadcastOpen === 'function' &&
				typeof broadcastPost === 'function' &&
				typeof broadcastClose === 'function'
			)
				return new NativeBroadcastChannel(
					name,
					{ broadcastOpen, broadcastPost, broadcastClose },
					runtime,
				);
			return new LocalBroadcastChannel(name, runtime);
		},
		workerPostMessage(message: unknown, transfer?: HostTransferOptions): void {
			const hooks = requireNativeHostHooks();
			if (typeof hooks.postToMain !== 'function')
				throw new Error('null3D: this context is not a native worker thread.');
			if (transfer === undefined) hooks.postToMain(message);
			else hooks.postToMain(message, normalizeTransfer(transfer));
		},
		workerSetMessageHandler(handler: ((data: unknown) => void) | null): void {
			const hooks = requireNativeHostHooks();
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
		view: createNativeViewService(),
		input: createNativeInputService(),
		lifecycle: createNativeLifecycleService(),
		ui: createNativeUiService(),
		network,
		streams: createNativeStreamsService(),
		storage: createNativeStorageService(),
		media: createNativeMediaService(),
		audio: createNativeAudioService(),
		debug: createNativeDebugService(),
		unsupported,
	};
	return host;
}
