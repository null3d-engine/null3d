// The native page bootstrap: installs the browser-shaped globals that the engine and sketches read
// on the native page thread, over the native host hooks. The native sketch build imports this
// module first, so these globals exist before any sketch module runs. The host canvas and worker
// wrappers live here too, so native apps need no hand-written page prelude.

import { isNativeSceneCanvas } from './canvas.ts';
import {
	HostAbortController,
	HostAbortSignal,
	HostBlob,
	HostHeaders,
	HostImageData,
	HostResponse,
} from './helpers.ts';
import { createNativeHost } from './native.ts';
import { nativeHostHooks } from './native-hooks.ts';
import { createObjectUrl, revokeObjectUrl } from './services/blob.native.ts';
import { log } from './services/log.native.ts';
import { mapHookLogs } from './source-map-hooks.ts';
import { runningTasks, watchTasks } from './task-watch.ts';
import type { Host, HostCanvasLike, HostImageSource, HostViewInfo } from './types.ts';
import { HostURL, HostURLSearchParams } from './url.ts';

type PageGlobals = Record<string, unknown>;

/** The options of installNativePageScope. */
export interface NativePageScopeOptions {
	/** The global object to install onto. The default is the current global object. */
	readonly target?: PageGlobals;
	/** The initial width of canvases that document.createElement makes. */
	readonly width?: number;
	/** The initial height of canvases that document.createElement makes. */
	readonly height?: number;
}

interface EventLike {
	readonly type?: string;
}

interface NativePageEventTarget {
	addEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void;
	removeEventListener(type: string, listener: (event: unknown) => void): void;
	dispatchEvent(event: EventLike): boolean;
}

/** Writes what a listener threw into the host's log, as a browser's console does. */
function logFailedListener(type: string, error: unknown): void {
	log('error', `A listener of "${type}" failed:`, error);
}

function eventTarget(): NativePageEventTarget & {
	readonly listeners: Map<string, Set<(event: unknown) => void>>;
	/** Calls the listeners of an event type and returns their answers. */
	answersTo(type: string, event?: EventLike): unknown[];
} {
	const listeners = new Map<string, Set<(event: unknown) => void>>();
	const answersTo = (type: string, event: EventLike = new NativePageEvent(type)): unknown[] =>
		[...(listeners.get(type) ?? [])].map((listener): unknown => {
			try {
				return listener(event);
			} catch (error) {
				// A listener that throws does not stop the others, as with a browser event.
				logFailedListener(type, error);
				return undefined;
			}
		});
	return {
		listeners,
		answersTo,
		addEventListener(type, listener, options) {
			if (typeof listener !== 'function')
				throw new TypeError('An event listener must be a function.');
			const signal = (
				options as
					| {
							readonly signal?: { readonly aborted?: boolean; addEventListener?(): void };
					  }
					| undefined
			)?.signal;
			if (signal?.aborted === true) return;
			let set = listeners.get(String(type));
			if (set === undefined) {
				set = new Set();
				listeners.set(String(type), set);
			}
			set.add(listener);
		},
		removeEventListener(type, listener) {
			const set = listeners.get(String(type));
			if (set === undefined) return;
			set.delete(listener);
			if (set.size === 0) listeners.delete(String(type));
		},
		dispatchEvent(event) {
			const type = typeof event?.type === 'string' ? event.type : '';
			if (type !== '') answersTo(type, event);
			return true;
		},
	};
}

class NativePageEvent {
	readonly type: string;
	readonly bubbles: boolean;
	readonly cancelable: boolean;
	readonly target: unknown = null;
	defaultPrevented = false;

	constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean }) {
		this.type = String(type);
		this.bubbles = init?.bubbles === true;
		this.cancelable = init?.cancelable === true;
	}

	preventDefault(): void {
		this.defaultPrevented = true;
	}

	stopImmediatePropagation(): void {}

	stopPropagation(): void {}
}

class NativePageCustomEvent extends NativePageEvent {
	readonly detail: unknown;

	constructor(type: string, init?: { detail?: unknown; bubbles?: boolean; cancelable?: boolean }) {
		super(type, init);
		this.detail = init?.detail;
	}
}

class NativePageErrorEvent extends NativePageEvent {
	readonly message: string;
	readonly error: unknown;

	constructor(
		type: string,
		init?: { message?: unknown; error?: unknown; bubbles?: boolean; cancelable?: boolean },
	) {
		super(type, init);
		this.message = init?.message === undefined ? '' : String(init.message);
		this.error = init?.error;
	}
}

class NativePageMessageEvent extends NativePageEvent {
	readonly data: unknown;
	readonly ports: readonly unknown[];

	constructor(
		type: string,
		init?: { data?: unknown; ports?: readonly unknown[]; bubbles?: boolean; cancelable?: boolean },
	) {
		super(type, init);
		this.data = init?.data;
		this.ports = init?.ports ?? [];
	}
}

function makeElement(tag: string): Record<string, unknown> {
	const target = eventTarget();
	const style: Record<string, unknown> = {
		setProperty(name: string, value: string) {
			style[name] = value;
		},
		removeProperty(name: string) {
			const previous = style[name];
			delete style[name];
			return previous;
		},
	};
	const attributes = new Map<string, string>();
	return {
		tagName: String(tag).toUpperCase(),
		style,
		dataset: {},
		className: '',
		hidden: false,
		textContent: '',
		children: [] as unknown[],
		append(...children: unknown[]) {
			for (const child of children) (this.children as unknown[]).push(child);
		},
		appendChild(child: unknown) {
			(this.children as unknown[]).push(child);
			return child;
		},
		setAttribute(name: string, value: string) {
			attributes.set(String(name), String(value));
		},
		getAttribute(name: string) {
			return attributes.get(String(name)) ?? null;
		},
		removeAttribute(name: string) {
			attributes.delete(String(name));
		},
		toggleAttribute(name: string, force?: boolean) {
			const present = attributes.has(String(name));
			const next = force ?? !present;
			if (next) attributes.set(String(name), '');
			else attributes.delete(String(name));
			return next;
		},
		addEventListener: target.addEventListener,
		removeEventListener: target.removeEventListener,
		dispatchEvent: target.dispatchEvent,
		remove() {},
		blur() {},
		attachShadow() {
			const shadow = { children: [] as unknown[] };
			return {
				...shadow,
				append(...children: unknown[]) {
					shadow.children.push(...children);
				},
				appendChild(child: unknown) {
					shadow.children.push(child);
					return child;
				},
			};
		},
	};
}

function normalSize(value: unknown): number | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return undefined;
	return Math.trunc(value);
}

/** A copy of compiled WebAssembly bytes for a worker that cannot receive the module itself. */
function wasmSourceBytes(source: unknown): ArrayBuffer | undefined {
	if (source instanceof ArrayBuffer) return source.slice(0);
	if (ArrayBuffer.isView(source))
		return new Uint8Array(source.buffer, source.byteOffset, source.byteLength).slice().buffer;
	return undefined;
}

function createPageCanvas(
	host: Host,
	options: { readonly width?: number; readonly height?: number },
	ratio: number,
): HostCanvasLike {
	const style: Record<string, string> = {};
	if (options.width !== undefined) style.width = `${options.width / ratio}px`;
	if (options.height !== undefined) style.height = `${options.height / ratio}px`;
	const canvas = host.createCanvas({
		...options,
		...(Object.keys(style).length > 0 ? { style } : {}),
	});
	const getContext = canvas.getContext.bind(canvas);
	canvas.getContext = (contextId: string, contextOptions?: unknown) => {
		const kind = String(contextId).toLowerCase();
		if (kind === 'webgpu') return getContext(contextId, contextOptions);
		if (kind === 'webgl2' || kind === 'webgl' || kind === '2d') return null;
		throw new Error(
			`null3D: the native canvas supports only the WebGPU context, not '${String(contextId)}'.`,
		);
	};
	return canvas;
}

/**
 * Installs the native page globals over the native host hooks on `target`, or on the current global
 * object. Returns the host whose methods the globals call.
 */
export function installNativePageScope(options: NativePageScopeOptions = {}): Host {
	const target = options.target ?? (globalThis as unknown as PageGlobals);
	const host = createNativeHost();
	const hooks = nativeHostHooks();
	if (hooks !== undefined) mapHookLogs(hooks);
	const workerContext =
		hooks !== undefined &&
		typeof hooks.startWorker !== 'function' &&
		(typeof hooks.postToMain === 'function' || typeof hooks.setWorkerMessageHandler === 'function');
	const facts = host.deviceFacts();
	const events = eventTarget();
	const define = (name: string, value: unknown): void => {
		try {
			Object.defineProperty(target, name, {
				value,
				writable: true,
				configurable: true,
				enumerable: true,
			});
		} catch {
			target[name] = value;
		}
	};
	const defineGetter = (name: string, get: () => unknown, fallback: unknown): void => {
		try {
			Object.defineProperty(target, name, {
				get,
				configurable: true,
				enumerable: true,
			});
		} catch {
			define(name, fallback);
		}
	};
	const ratio = facts.devicePixelRatio > 0 ? facts.devicePixelRatio : 1;
	let pageHidden = false;
	try {
		pageHidden = hooks?.lifecycle?.hidden?.() === true;
	} catch {
		pageHidden = false;
	}
	let viewportWidth = Number(facts.screenWidth) || 0;
	let viewportHeight = Number(facts.screenHeight) || 0;
	let viewportRatio = ratio;
	const surfaceSize = (): { width?: number; height?: number } => {
		const surface = target.__null3dSurface as
			| { readonly width?: unknown; readonly height?: unknown }
			| undefined;
		return {
			width: normalSize(options.width) ?? normalSize(surface?.width),
			height: normalSize(options.height) ?? normalSize(surface?.height),
		};
	};

	define('self', target);
	if (!workerContext) define('window', target);
	define('addEventListener', events.addEventListener);
	define('removeEventListener', events.removeEventListener);
	define('dispatchEvent', events.dispatchEvent);
	define('Event', NativePageEvent);
	define('CustomEvent', NativePageCustomEvent);
	define('ErrorEvent', NativePageErrorEvent);
	define('MessageEvent', NativePageMessageEvent);

	const consoleMethods: Record<string, (...args: unknown[]) => void> = {};
	for (const [name, level] of [
		['log', 'info'],
		['info', 'info'],
		['debug', 'debug'],
		['warn', 'warn'],
		['error', 'error'],
		['trace', 'debug'],
	] as const)
		consoleMethods[name] = (...args: unknown[]) => host.log(level, ...args);
	define('console', consoleMethods);

	define(
		'setTimeout',
		(callback: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]) =>
			host.setTimeout(callback, timeout, ...args),
	);
	define('clearTimeout', (id?: number) => host.clearTimeout(id));
	define(
		'setInterval',
		(callback: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]) =>
			host.setInterval(callback, timeout, ...args),
	);
	define('clearInterval', (id?: number) => host.clearInterval(id));
	define('queueMicrotask', (callback: () => void) => host.queueMicrotask(callback));
	define('requestAnimationFrame', (callback: (time: number) => void) =>
		host.requestAnimationFrame(callback),
	);
	define('cancelAnimationFrame', (id: number) => host.cancelAnimationFrame(id));

	const timeOrigin = Date.now();
	define('performance', {
		now: () => host.now(),
		timeOrigin,
		mark() {},
		measure() {},
		clearMarks() {},
		clearMeasures() {},
		getEntriesByType: () => [],
		getEntries: () => [],
	});

	// Object addresses live in the host's table, so a worker fetches one that this thread made.
	class NativePageURL extends HostURL {
		static createObjectURL(blob: HostBlob): string {
			return createObjectUrl(blob);
		}

		static revokeObjectURL(url: string): void {
			revokeObjectUrl(url);
		}
	}

	define('URL', NativePageURL);
	define('URLSearchParams', HostURLSearchParams);
	const location = host.location();
	define('location', location);
	define('origin', location.origin);

	define('navigator', host.navigator());
	define('screen', host.screen());
	defineGetter('devicePixelRatio', () => viewportRatio, ratio);
	defineGetter('innerWidth', () => viewportWidth, viewportWidth);
	defineGetter('innerHeight', () => viewportHeight, viewportHeight);
	define('crossOriginIsolated', host.crossOriginIsolated());
	define('matchMedia', (query: string) => host.matchMedia(String(query)));

	define('fetch', (input: string | URL, init?: unknown) =>
		host.fetch(input, init as Parameters<Host['fetch']>[1]),
	);
	define('Response', HostResponse);
	define('Headers', HostHeaders);
	define('Blob', HostBlob);
	define('AbortController', HostAbortController);
	define('AbortSignal', HostAbortSignal);
	define('ImageData', HostImageData);
	define('createImageBitmap', (source: unknown, bitmapOptions?: unknown) =>
		host.createImageBitmap(
			source as HostImageSource,
			bitmapOptions as Parameters<Host['createImageBitmap']>[1],
		),
	);
	define('atob', (text: string) => host.decodeBase64(String(text)));
	define('btoa', (text: string) => host.encodeBase64(String(text)));
	define('structuredClone', (value: unknown, cloneOptions?: { transfer?: ArrayBuffer[] }) =>
		host.clone(value, cloneOptions === undefined ? undefined : { transfer: cloneOptions.transfer }),
	);

	class NativeTextEncoder {
		readonly encoding = 'utf-8';

		encode(text = ''): Uint8Array {
			return host.utf8Encode(String(text));
		}
	}

	class NativeTextDecoder {
		readonly encoding = 'utf-8';
		readonly fatal: boolean;
		readonly ignoreBOM: boolean;

		constructor(label = 'utf-8', decoderOptions?: { fatal?: boolean; ignoreBOM?: boolean }) {
			const name = String(label).trim().toLowerCase();
			if (name !== 'utf-8' && name !== 'utf8')
				throw new RangeError(`Encoding not supported: ${label}`);
			this.fatal = decoderOptions?.fatal === true;
			this.ignoreBOM = decoderOptions?.ignoreBOM === true;
		}

		decode(input?: ArrayBuffer | ArrayBufferView): string {
			if (input === undefined) return '';
			return host.utf8Decode(input, this.fatal);
		}
	}

	define('TextEncoder', NativeTextEncoder);
	define('TextDecoder', NativeTextDecoder);

	class NativeWritableStream {
		private readonly sink: {
			write?(chunk: unknown): unknown;
			close?(): unknown;
			abort?(reason?: unknown): unknown;
		};

		constructor(
			sink: {
				write?(chunk: unknown): unknown;
				close?(): unknown;
				abort?(reason?: unknown): unknown;
			} = {},
		) {
			this.sink = sink;
		}

		getWriter(): NativeWritableStream {
			return this;
		}

		async write(chunk: unknown): Promise<void> {
			await this.sink.write?.(chunk);
		}

		async close(): Promise<void> {
			await this.sink.close?.();
		}

		async abort(reason?: unknown): Promise<void> {
			await this.sink.abort?.(reason);
		}
	}

	define('WritableStream', NativeWritableStream);

	interface NativeWebAssembly {
		Module: new (bytes: BufferSource) => object;
		Instance: new (module: object, imports?: unknown) => object;
	}
	const moduleSources = new WeakMap<object, ArrayBuffer>();
	try {
		Object.defineProperty(target, Symbol.for('null3d.wasmModuleSource'), {
			configurable: true,
			value: (module: unknown) =>
				typeof module === 'object' && module !== null ? moduleSources.get(module) : undefined,
		});
	} catch {
		// A locked global keeps the bootstrap from recording compiled module bytes.
	}
	const webAssembly = target.WebAssembly as NativeWebAssembly | undefined;
	if (
		webAssembly !== undefined &&
		typeof webAssembly.Module === 'function' &&
		typeof webAssembly.Instance === 'function'
	) {
		// JavaScriptCore settles its asynchronous compile and instantiate on its own run loop, which
		// the native host does not drive, so those promises never settle. These calls compile and
		// instantiate synchronously and answer in a promise, with the results of the asynchronous
		// API. Each compile records the module's bytes, which a worker request carries in its place.
		const { Module, Instance } = webAssembly;
		const compileNow = (bytes: unknown): object => {
			const copy = wasmSourceBytes(bytes);
			const module = new Module(bytes as BufferSource);
			if (copy !== undefined) moduleSources.set(module, copy);
			return module;
		};
		const streamedBytes = async (pending: unknown): Promise<unknown> => {
			const source = await pending;
			if (source instanceof HostResponse || source instanceof HostBlob) return source.arrayBuffer();
			if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) return source;
			throw new TypeError('null3D: this WebAssembly source is not supported by the native host.');
		};
		const instantiateNow = (first: unknown, imports: unknown) => {
			if (first instanceof Module) return new Instance(first, imports);
			const module = compileNow(first);
			return { module, instance: new Instance(module, imports) };
		};
		const calls: Record<string, (first: unknown, imports?: unknown) => Promise<unknown>> = {
			compile: async (bytes) => compileNow(bytes),
			compileStreaming: async (source) => compileNow(await streamedBytes(source)),
			instantiate: async (first, imports) => instantiateNow(first, imports),
			instantiateStreaming: async (source, imports) =>
				instantiateNow(await streamedBytes(source), imports),
		};
		for (const name of Object.keys(calls)) {
			try {
				Object.defineProperty(webAssembly, name, {
					configurable: true,
					writable: true,
					enumerable: true,
					value: calls[name],
				});
			} catch {
				// A runtime that locks its WebAssembly object keeps its own call.
			}
		}
	}

	class NativeMessageChannel {
		readonly port1: unknown;
		readonly port2: unknown;

		constructor() {
			const channel = host.createMessageChannel();
			this.port1 = channel.port1;
			this.port2 = channel.port2;
		}
	}

	define('MessageChannel', NativeMessageChannel);

	function NativeBroadcastChannel(this: unknown, name: string): unknown {
		return host.createBroadcastChannel(String(name));
	}

	define('BroadcastChannel', NativeBroadcastChannel);

	if (!workerContext) {
		function NativePageWorker(
			this: unknown,
			script: string | URL,
			workerOptions?: { type?: string; name?: string },
		): unknown {
			return host.createWorker(script, workerOptions);
		}

		define('Worker', NativePageWorker);

		interface NativeResizeBox {
			readonly inlineSize: number;
			readonly blockSize: number;
		}
		interface NativeResizeEntry {
			readonly target: HostCanvasLike;
			readonly contentRect: {
				readonly x: number;
				readonly y: number;
				readonly top: number;
				readonly left: number;
				readonly right: number;
				readonly bottom: number;
				readonly width: number;
				readonly height: number;
			};
			readonly contentBoxSize: readonly NativeResizeBox[];
			readonly borderBoxSize: readonly NativeResizeBox[];
			readonly devicePixelContentBoxSize: readonly NativeResizeBox[];
		}
		interface ViewSize {
			readonly cssWidth: number;
			readonly cssHeight: number;
			readonly pixelWidth: number;
			readonly pixelHeight: number;
			readonly ratio: number;
		}
		interface CanvasViewState {
			readonly observers: Set<{ deliver(canvas: HostCanvasLike, entry: NativeResizeEntry): void }>;
			started: boolean;
			stop?: () => void;
			last?: ViewSize;
		}

		const viewStates = new WeakMap<HostCanvasLike, CanvasViewState>();
		const makeEntry = (canvas: HostCanvasLike, size: ViewSize): NativeResizeEntry => ({
			target: canvas,
			contentRect: {
				x: 0,
				y: 0,
				top: 0,
				left: 0,
				right: size.cssWidth,
				bottom: size.cssHeight,
				width: size.cssWidth,
				height: size.cssHeight,
			},
			contentBoxSize: [{ inlineSize: size.cssWidth, blockSize: size.cssHeight }],
			borderBoxSize: [{ inlineSize: size.cssWidth, blockSize: size.cssHeight }],
			devicePixelContentBoxSize: [{ inlineSize: size.pixelWidth, blockSize: size.pixelHeight }],
		});
		const applyCanvasView = (canvas: HostCanvasLike, info: HostViewInfo): void => {
			if (
				!Number.isFinite(info.width) ||
				!Number.isFinite(info.height) ||
				!Number.isFinite(info.pixelRatio) ||
				info.width <= 0 ||
				info.height <= 0 ||
				info.pixelRatio <= 0
			)
				return;
			const state = viewStates.get(canvas);
			if (state === undefined) return;
			const cssWidth = info.width;
			const cssHeight = info.height;
			const ratio = info.pixelRatio;
			const pixelWidth = Math.max(1, Math.round(cssWidth * ratio));
			const pixelHeight = Math.max(1, Math.round(cssHeight * ratio));
			const previousCssWidth = canvas.clientWidth;
			const previousCssHeight = canvas.clientHeight;
			const previous = state.last;
			const previousRatio = previous?.ratio ?? viewportRatio;
			canvas.style.width = `${cssWidth}px`;
			canvas.style.height = `${cssHeight}px`;
			viewportWidth = cssWidth;
			viewportHeight = cssHeight;
			viewportRatio = ratio;
			const next: ViewSize = { cssWidth, cssHeight, pixelWidth, pixelHeight, ratio };
			const changed = previous
				? previous.cssWidth !== cssWidth ||
					previous.cssHeight !== cssHeight ||
					previous.pixelWidth !== pixelWidth ||
					previous.pixelHeight !== pixelHeight ||
					previous.ratio !== ratio
				: previousCssWidth !== cssWidth ||
					previousCssHeight !== cssHeight ||
					previousRatio !== ratio;
			state.last = next;
			if (!changed) return;
			const entry = makeEntry(canvas, next);
			for (const observer of [...state.observers]) observer.deliver(canvas, entry);
		};

		const sizeFromCanvas = (canvas: HostCanvasLike): ViewSize | undefined => {
			const cssWidth = canvas.clientWidth;
			const cssHeight = canvas.clientHeight;
			if (
				!Number.isFinite(cssWidth) ||
				!Number.isFinite(cssHeight) ||
				cssWidth <= 0 ||
				cssHeight <= 0
			)
				return undefined;
			const ratio = viewportRatio > 0 ? viewportRatio : 1;
			return {
				cssWidth,
				cssHeight,
				pixelWidth: Math.max(1, Math.round(cssWidth * ratio)),
				pixelHeight: Math.max(1, Math.round(cssHeight * ratio)),
				ratio,
			};
		};

		class NativeResizeObserver {
			private readonly targets = new Set<HostCanvasLike>();
			/** The initial observation queued for each target, invalidated by a newer observe or callback. */
			private readonly initialPending = new Map<HostCanvasLike, symbol>();

			constructor(private readonly callback: (entries: readonly NativeResizeEntry[]) => void) {
				if (typeof callback !== 'function')
					throw new TypeError('A resize observer callback must be a function.');
			}

			observe(target: unknown, _options?: unknown): void {
				if (target === null || typeof target !== 'object') return;
				const canvas = target as HostCanvasLike;
				if (this.targets.has(canvas)) return;
				this.targets.add(canvas);
				if (!isNativeSceneCanvas(canvas)) return;
				let state = viewStates.get(canvas);
				if (state === undefined) {
					state = { observers: new Set(), started: false };
					viewStates.set(canvas, state);
				}
				if (!state.started) {
					state.started = true;
					state.stop = host.view.observe(canvas, (info) => applyCanvasView(canvas, info));
				}
				state.observers.add(this);
				const token = Symbol();
				this.initialPending.set(canvas, token);
				host.queueMicrotask(() => {
					if (!this.targets.has(canvas)) return;
					if (this.initialPending.get(canvas) !== token) return;
					this.initialPending.delete(canvas);
					const size = viewStates.get(canvas)?.last ?? sizeFromCanvas(canvas);
					if (size !== undefined) this.callback([makeEntry(canvas, size)]);
				});
			}

			unobserve(target: unknown): void {
				if (target === null || typeof target !== 'object') return;
				const canvas = target as HostCanvasLike;
				if (!this.targets.delete(canvas)) return;
				this.remove(canvas);
			}

			disconnect(): void {
				for (const canvas of this.targets) this.remove(canvas);
				this.targets.clear();
				this.initialPending.clear();
			}

			private remove(canvas: HostCanvasLike): void {
				this.initialPending.delete(canvas);
				if (!isNativeSceneCanvas(canvas)) return;
				const state = viewStates.get(canvas);
				if (state === undefined) return;
				state.observers.delete(this);
				if (state.observers.size > 0) return;
				state.started = false;
				const stop = state.stop;
				state.stop = undefined;
				viewStates.delete(canvas);
				stop?.();
			}

			deliver(canvas: HostCanvasLike, entry: NativeResizeEntry): void {
				if (!this.targets.has(canvas)) return;
				this.initialPending.delete(canvas);
				this.callback([entry]);
			}
		}

		define('ResizeObserver', NativeResizeObserver);
		define('getComputedStyle', (element: unknown) => {
			const node = element as
				| {
						readonly style?: Record<string, unknown>;
						readonly width?: unknown;
						readonly height?: unknown;
				  }
				| undefined;
			const style = node?.style ?? {};
			const width = style.width !== undefined ? style.width : `${String(node?.width ?? 0)}px`;
			const height = style.height !== undefined ? style.height : `${String(node?.height ?? 0)}px`;
			return {
				width,
				height,
				getPropertyValue(name: string) {
					return style[name] !== undefined ? String(style[name]) : '';
				},
			};
		});

		const documentEvents = eventTarget();
		const lifecycle = hooks?.lifecycle;
		/** Ends a save once the game's own code for the answer has run. */
		const endSave = (): void => void hooks?.setTimeout(() => lifecycle?.endSave?.(), 0);
		/**
		 * Keeps the host open until an answer has settled and the game's own code for it has run, or up
		 * to the host's limit. An answer that is no promise needs no time. The log names the `event`
		 * whose listener failed.
		 */
		const holdForSave = (answer: unknown, event: string): void => {
			if (typeof (answer as PromiseLike<unknown> | undefined)?.then !== 'function') return;
			lifecycle?.beginSave?.();
			Promise.resolve(answer).then(endSave, (error) => {
				logFailedListener(event, error);
				endSave();
			});
		};
		let pageEnds = false;
		let tasksHold = false;
		/**
		 * Keeps the host open while the game runs a task after its player left. Each task can be part
		 * of a save, also one that began before that, or whose promise no listener returned.
		 */
		const holdForTasks = (): void => {
			const holds = (pageHidden || pageEnds) && runningTasks() > 0;
			if (holds === tasksHold) return;
			tasksHold = holds;
			if (holds) lifecycle?.beginSave?.();
			else endSave();
		};
		const applyHidden = (hidden: boolean): void => {
			if (hidden === pageHidden) return;
			pageHidden = hidden;
			holdForTasks();
			const answers = documentEvents.answersTo('visibilitychange');
			if (hidden) for (const answer of answers) holdForSave(answer, 'visibilitychange');
		};
		watchTasks(holdForTasks);
		if (typeof hooks?.lifecycle?.observe === 'function') {
			hooks.lifecycle.observe((event) => {
				if (event === 'hidden') applyHidden(true);
				else if (event === 'shown') applyHidden(false);
				else if (event === 'closing') {
					// A browser hides a page before it leaves it.
					applyHidden(true);
					pageEnds = true;
					holdForTasks();
					for (const answer of events.answersTo('pagehide')) holdForSave(answer, 'pagehide');
				}
			});
		}
		const document = {
			get hidden() {
				return pageHidden;
			},
			get visibilityState() {
				return pageHidden ? 'hidden' : 'visible';
			},
			pointerLockElement: null as unknown,
			body: makeElement('body'),
			documentElement: {
				get clientWidth() {
					return viewportWidth;
				},
				get clientHeight() {
					return viewportHeight;
				},
			},
			createElement: (tag: string) => {
				const name = String(tag).toLowerCase();
				return name === 'canvas' ? createPageCanvas(host, surfaceSize(), ratio) : makeElement(name);
			},
			createElementNS: (_namespace: string, tag: string) => makeElement(tag),
			createTextNode: (value: unknown) => ({
				nodeValue: String(value),
				textContent: String(value),
				append() {},
				remove() {},
			}),
			addEventListener: documentEvents.addEventListener,
			removeEventListener: documentEvents.removeEventListener,
			dispatchEvent: documentEvents.dispatchEvent,
			exitPointerLock() {},
		};
		define('document', document);
	}

	return host;
}

// The native sketch entry imports this module first, so the bootstrap runs before any sketch
// module evaluates. A web context or a test without native hooks installs nothing.
if (nativeHostHooks() !== undefined) installNativePageScope();
