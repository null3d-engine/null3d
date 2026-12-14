// The web side of the host interface. Every call goes to the browser's own global at the time it
// runs, so the browser's behaviour stays the same and a test that replaces a global is seen.

import type {
	Host,
	HostAbortControllerLike,
	HostBlobLike,
	HostBlobPart,
	HostDeviceFacts,
	HostHeadersInit,
	HostHeadersLike,
	HostImageBitmapLike,
	HostImageBitmapOptions,
	HostImageDataLike,
	HostImageSource,
	HostLocationLike,
	HostMediaQueryListLike,
	HostMessageChannelLike,
	HostNavigatorLike,
	HostRequestInit,
	HostResponseBody,
	HostResponseInit,
	HostResponseLike,
	HostScreenLike,
	HostTransferable,
	HostTransferOptions,
	HostWorkerLike,
} from './types.ts';

function browserNavigator(): Navigator | undefined {
	return (globalThis as { navigator?: Navigator }).navigator;
}

function browserScreen(): Screen | undefined {
	return (globalThis as { screen?: Screen }).screen;
}

/** Makes the web host, which delegates to the browser's globals. */
export function createWebHost(): Host {
	const unsupported = (api: string): never => {
		throw new Error(`null3D: ${api} is not supported by the web host.`);
	};
	const facts = (): HostDeviceFacts => {
		const nav = browserNavigator();
		const screen = browserScreen();
		const memory = (nav as { deviceMemory?: number } | undefined)?.deviceMemory;
		return {
			userAgent: nav?.userAgent ?? '',
			hardwareConcurrency: nav?.hardwareConcurrency ?? 0,
			...(typeof memory === 'number' ? { deviceMemory: memory } : {}),
			devicePixelRatio: (globalThis as { devicePixelRatio?: number }).devicePixelRatio ?? 1,
			screenWidth: screen?.width ?? 0,
			screenHeight: screen?.height ?? 0,
			locationHref: (globalThis as { location?: Location }).location?.href ?? '',
			crossOriginIsolated:
				(globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true,
		};
	};
	const locationLike = (): HostLocationLike => {
		const loc = (globalThis as { location?: Location }).location;
		const href = loc?.href ?? '';
		const url = (): URL => new globalThis.URL(href);
		const searchParams = (): URLSearchParams => {
			try {
				return url().searchParams;
			} catch {
				return new globalThis.URLSearchParams();
			}
		};
		if (loc === undefined) {
			return {
				href: '',
				origin: 'null',
				protocol: '',
				host: '',
				hostname: '',
				port: '',
				pathname: '',
				search: '',
				hash: '',
				get searchParams() {
					return searchParams();
				},
				toString() {
					return '';
				},
			};
		}
		return {
			get href() {
				return loc.href;
			},
			get origin() {
				return loc.origin;
			},
			get protocol() {
				return loc.protocol;
			},
			get host() {
				return loc.host;
			},
			get hostname() {
				return loc.hostname;
			},
			get port() {
				return loc.port;
			},
			get pathname() {
				return loc.pathname;
			},
			get search() {
				return loc.search;
			},
			get hash() {
				return loc.hash;
			},
			get searchParams() {
				return searchParams();
			},
			toString() {
				return loc.href;
			},
		};
	};
	const host: Host = {
		kind: 'web',
		now(): number {
			return globalThis.performance.now();
		},
		requestAnimationFrame(callback: (time: number) => void): number {
			return globalThis.requestAnimationFrame(callback);
		},
		cancelAnimationFrame(id: number): void {
			if (id !== undefined) globalThis.cancelAnimationFrame(id);
		},
		setTimeout(
			callback: (...args: unknown[]) => void,
			timeout?: number,
			...args: unknown[]
		): number {
			return globalThis.setTimeout(callback, timeout, ...args) as unknown as number;
		},
		clearTimeout(id?: number): void {
			if (id !== undefined) globalThis.clearTimeout(id);
		},
		setInterval(
			callback: (...args: unknown[]) => void,
			timeout?: number,
			...args: unknown[]
		): number {
			return globalThis.setInterval(callback, timeout, ...args) as unknown as number;
		},
		clearInterval(id?: number): void {
			if (id !== undefined) globalThis.clearInterval(id);
		},
		queueMicrotask(callback: () => void): void {
			globalThis.queueMicrotask(callback);
		},
		log(level, ...args: unknown[]): void {
			const method = globalThis.console[level] ?? globalThis.console.log;
			(method as (...values: unknown[]) => void).apply(globalThis.console, args);
		},
		url(input: string | URL, base?: string | URL): URL {
			return base === undefined
				? new globalThis.URL(String(input))
				: new globalThis.URL(String(input), String(base));
		},
		urlSearchParams(init?): URLSearchParams {
			return init === undefined
				? new globalThis.URLSearchParams()
				: new globalThis.URLSearchParams(
						init as unknown as ConstructorParameters<typeof URLSearchParams>[0],
					);
		},
		importMetaUrl(): string {
			return import.meta.url;
		},
		async readAsset(address: string | URL): Promise<ArrayBuffer> {
			const url = String(address);
			const response = await globalThis.fetch(url);
			if (!response.ok) throw new Error(`null3D: could not read ${url}: HTTP ${response.status}.`);
			return response.arrayBuffer();
		},
		async readAssetRange(
			address: string | URL,
			offset: number,
			length: number,
		): Promise<ArrayBuffer> {
			if (!Number.isInteger(offset) || offset < 0)
				throw new RangeError('the read offset must be a non-negative integer.');
			if (!Number.isInteger(length) || length < 0)
				throw new RangeError('the read length must be a non-negative integer.');
			if (length === 0) return new ArrayBuffer(0);
			const url = String(address);
			const end = offset + length - 1;
			const response = await globalThis.fetch(url, {
				headers: { Range: `bytes=${offset}-${end}` },
			});
			if (!response.ok && response.status !== 206)
				throw new Error(`null3D: could not read ${url}: HTTP ${response.status}.`);
			const buffer = await response.arrayBuffer();
			if (response.status === 206) return buffer;
			const bytes = new Uint8Array(buffer);
			return bytes.slice(offset, Math.min(bytes.length, offset + length)).buffer;
		},
		async fetch(input: string | URL, init?: HostRequestInit): Promise<HostResponseLike> {
			const response =
				init === undefined
					? await globalThis.fetch(String(input))
					: await globalThis.fetch(String(input), init as RequestInit);
			return response as unknown as HostResponseLike;
		},
		utf8Encode(text?: string): Uint8Array {
			return new globalThis.TextEncoder().encode(text);
		},
		utf8Decode(bytes: ArrayBuffer | ArrayBufferView, fatal?: boolean): string {
			return new globalThis.TextDecoder('utf-8', { fatal: fatal === true }).decode(
				bytes as unknown as AllowSharedBufferSource,
			);
		},
		clone<T>(value: T, options?: { transfer?: ArrayBuffer[] }): T {
			return options === undefined
				? globalThis.structuredClone(value)
				: globalThis.structuredClone(value, options as StructuredSerializeOptions);
		},
		encodeBase64(text: string): string {
			return globalThis.btoa(text);
		},
		decodeBase64(text: string): string {
			return globalThis.atob(text);
		},
		createBlob(parts?: HostBlobPart[], options?: { type?: string }): HostBlobLike {
			return new globalThis.Blob(
				parts as unknown as BlobPart[],
				options,
			) as unknown as HostBlobLike;
		},
		createHeaders(init?: HostHeadersInit): HostHeadersLike {
			return new globalThis.Headers(init as unknown as HeadersInit) as unknown as HostHeadersLike;
		},
		createResponse(body?: HostResponseBody, init?: HostResponseInit): HostResponseLike {
			return new globalThis.Response(
				body as unknown as BodyInit | null | undefined,
				init as ResponseInit,
			) as unknown as HostResponseLike;
		},
		createAbortController(): HostAbortControllerLike {
			return new globalThis.AbortController() as unknown as HostAbortControllerLike;
		},
		createCanvas(options) {
			const doc = (
				globalThis as {
					document?: {
						createElement?: (tag: string) => {
							width?: number;
							height?: number;
							style?: Record<string, unknown>;
						};
					};
				}
			).document;
			if (doc === undefined || typeof doc.createElement !== 'function')
				throw new Error('null3D: a canvas cannot be created in this context without document.');
			const canvas = doc.createElement('canvas');
			if (options?.width !== undefined) canvas.width = options.width;
			if (options?.height !== undefined) canvas.height = options.height;
			if (options?.style !== undefined && canvas.style !== undefined)
				Object.assign(canvas.style, options.style);
			return canvas as unknown as ReturnType<Host['createCanvas']>;
		},
		deviceFacts(): HostDeviceFacts {
			return facts();
		},
		navigator(): HostNavigatorLike {
			const nav = browserNavigator();
			if (nav !== undefined) return nav as unknown as HostNavigatorLike;
			const current = facts();
			return {
				userAgent: current.userAgent,
				hardwareConcurrency: current.hardwareConcurrency,
				...(current.deviceMemory !== undefined ? { deviceMemory: current.deviceMemory } : {}),
				getGamepads() {
					return unsupported('navigator.getGamepads');
				},
			};
		},
		screen(): HostScreenLike {
			const screen = browserScreen();
			if (screen !== undefined) return screen as unknown as HostScreenLike;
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
			const match = (globalThis as { matchMedia?: (value: string) => MediaQueryList }).matchMedia;
			if (typeof match !== 'function')
				return {
					matches: false,
					media: String(query),
					onchange: null,
					addEventListener() {},
					removeEventListener() {},
					addListener() {},
					removeListener() {},
				};
			return match.call(globalThis, query) as unknown as HostMediaQueryListLike;
		},
		location(): HostLocationLike {
			return locationLike();
		},
		crossOriginIsolated(): boolean {
			return (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
		},
		async createImageBitmap(
			source: HostImageSource,
			options?: HostImageBitmapOptions,
		): Promise<HostImageBitmapLike> {
			return (await globalThis.createImageBitmap(
				source as unknown as ImageBitmapSource,
				options as unknown as ImageBitmapOptions,
			)) as unknown as HostImageBitmapLike;
		},
		createImageData(
			dataOrWidth: Uint8ClampedArray | number,
			widthOrHeight: number,
			height?: number,
		): HostImageDataLike {
			const ImageDataConstructor = globalThis.ImageData as unknown as new (
				dataOrWidth: number | Uint8ClampedArray,
				widthOrHeight: number,
				height?: number,
			) => ImageData;
			if (typeof dataOrWidth === 'number')
				return new ImageDataConstructor(dataOrWidth, widthOrHeight) as unknown as HostImageDataLike;
			return (height === undefined
				? new ImageDataConstructor(dataOrWidth, widthOrHeight)
				: new ImageDataConstructor(
						dataOrWidth,
						widthOrHeight,
						height,
					)) as unknown as HostImageDataLike;
		},
		createWorker(script: string | URL, options?: { type?: string; name?: string }): HostWorkerLike {
			return new globalThis.Worker(
				script as string | URL,
				options as unknown as WorkerOptions,
			) as unknown as HostWorkerLike;
		},
		createMessageChannel(): HostMessageChannelLike {
			return new globalThis.MessageChannel() as unknown as HostMessageChannelLike;
		},
		createBroadcastChannel(name: string) {
			return new globalThis.BroadcastChannel(name) as unknown as ReturnType<
				Host['createBroadcastChannel']
			>;
		},
		workerPostMessage(message: unknown, transfer?: HostTransferOptions): void {
			const target = globalThis as unknown as {
				postMessage(message: unknown, transfer?: HostTransferable[]): void;
			};
			if (transfer === undefined) target.postMessage(message);
			else {
				const list = Array.isArray(transfer) ? transfer : (transfer.transfer ?? []);
				target.postMessage(message, list);
			}
		},
		workerSetMessageHandler(handler: ((data: unknown) => void) | null): void {
			const target = globalThis as unknown as {
				onmessage: ((event: { data: unknown }) => void) | null;
			};
			target.onmessage = handler === null ? null : (event) => handler(event.data);
		},
		workerName(): string | undefined {
			const target = globalThis as unknown as Record<string, unknown>;
			const name = Reflect.get(target, 'name');
			return typeof name === 'string' && name !== '' ? name : undefined;
		},
		workerStartOptions(): string | undefined {
			const target = globalThis as unknown as { __null3dStartOptions?: unknown };
			return typeof target.__null3dStartOptions === 'string'
				? target.__null3dStartOptions
				: undefined;
		},
		unsupported,
	};
	return host;
}
