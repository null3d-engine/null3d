// The native side of the host interface. It reads the hooks that the JavaScriptCore host installs
// on `globalThis.__null3dHost`, and supplies the helpers that JavaScriptCore does not have, such
// as URL, Blob, Response and structured clone, in TypeScript. The hooks are read on each call, so
// a test can replace them and a worker thread can share the same implementation.

import { createNativeCanvas } from './canvas.ts';
import { deviceFactsFrom, evaluateMediaQuery } from './device-facts.ts';
import {
	cloneValue,
	decodeBase64,
	encodeBase64,
	HostAbortController,
	HostBlob,
	HostHeaders,
	HostResponse,
	type TextCodec,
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
import { NATIVE_ASSET_BASE, requireNativeHostHooks } from './native-hooks.ts';
import { createNativeAudioService } from './services/audio.native.ts';
import { createNativeDebugService } from './services/debug.native.ts';
import {
	createImageBitmap as createNativeImageBitmap,
	createImageData as createNativeImageData,
} from './services/images.native.ts';
import { sceneInput } from './services/input.native.ts';
import { createNativeLifecycleService } from './services/lifecycle.native.ts';
import { log } from './services/log.native.ts';
import { createNativeMediaService } from './services/media.native.ts';
import { createNativeNetworkService, resolveAssetAddress } from './services/network.native.ts';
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
import { importMetaUrl, url, urlSearchParams } from './services/url.native.ts';
import { createNativeViewService } from './services/view.native.ts';
import type {
	Host,
	HostBlobPart,
	HostDeviceFacts,
	HostHeadersInit,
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
} from './types.ts';

/** The engine's own workers that a native host starts. They load and unpack, and save nothing. */
const NEVER_SAVE: ReadonlySet<string | undefined> = new Set([
	'null3d-gltf',
	'null3d-panorama',
	'null3d-probe',
	'null3d-tasks',
]);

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

function validateRange(offset: number, length: number): void {
	if (!Number.isInteger(offset) || offset < 0)
		throw new RangeError('the read offset must be a non-negative integer.');
	if (!Number.isInteger(length) || length < 0)
		throw new RangeError('the read length must be a non-negative integer.');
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
		const locationUrl = url(facts().locationHref || NATIVE_ASSET_BASE);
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
		urlSearchParams,
		importMetaUrl,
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
			requireNativeHostHooks();
			return network.fetch(input, init);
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
		createImageBitmap(source, options) {
			return createNativeImageBitmap(source, options);
		},
		createImageData(dataOrWidth, widthOrHeight, height?) {
			return createNativeImageData(dataOrWidth, widthOrHeight, height);
		},
		createWorker(script: string | URL, options?: { type?: string; name?: string }) {
			const hooks = requireNativeHostHooks();
			if (
				typeof hooks.startWorker !== 'function' ||
				typeof hooks.postToWorker !== 'function' ||
				typeof hooks.terminateWorker !== 'function'
			)
				throw new Error('null3D: the native host cannot start workers in this context.');
			const baseHref = facts().locationHref || NATIVE_ASSET_BASE;
			const workerUrl = url(String(script), baseHref);
			const key = workerUrl.searchParams.get('worker');
			if (key === null || key === '')
				throw new Error(
					`null3D: the native Worker script URL has no worker key: ${workerUrl.href}`,
				);
			return new NativeWorker(key, hooks, NEVER_SAVE.has(options?.name));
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
		input: sceneInput,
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
