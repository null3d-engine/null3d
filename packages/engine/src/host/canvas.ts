// The native canvas object in TypeScript. The shared host owns the platform surface and its
// WebGPU context; this wrapper exposes the small canvas shape that the engine reads, calls the
// host context's resize when its width or height changes and before configure, and gives clear
// errors for missing hooks and unsupported context kinds.

import type {
	HostCanvasConfiguration,
	HostCanvasContextLike,
	HostCanvasLike,
	HostCanvasOptions,
	HostCanvasRectLike,
	HostCanvasStyle,
	NativeCanvasContextHooks,
	NativeHostHooks,
} from './types.ts';

const DEFAULT_WIDTH = 300;
const DEFAULT_HEIGHT = 150;
const MAX_DIMENSION = 0xffff_ffff;

function normalizeSize(value: number, name: 'width' | 'height'): number {
	const number = Number(value);
	if (!Number.isFinite(number) || number < 1)
		throw new RangeError(`The canvas ${name} must be a positive number.`);
	const size = Math.trunc(number);
	if (size < 1 || size > MAX_DIMENSION)
		throw new RangeError(
			`The canvas ${name} must be a positive integer within the unsigned 32-bit range.`,
		);
	return size;
}

function cssPixels(value: unknown, fallback: number): number {
	if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (trimmed.endsWith('px')) {
			const parsed = Number(trimmed.slice(0, -2));
			if (Number.isFinite(parsed)) return Math.max(0, parsed);
		} else if (trimmed === '') {
			return fallback;
		}
	}
	return fallback;
}

interface ListenerOptions {
	readonly signal?: {
		readonly aborted?: boolean;
		addEventListener?(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
	};
}

/** The WebGPU context wrapper over the native host's canvas context. */
export class NativeCanvasContext implements HostCanvasContextLike {
	readonly canvas: NativeCanvas;

	constructor(
		canvas: NativeCanvas,
		readonly nativeContext: NativeCanvasContextHooks,
	) {
		this.canvas = canvas;
	}

	configure(configuration: HostCanvasConfiguration): void {
		// The platform surface needs the canvas size before the context configures it.
		this.nativeContext.resize(this.canvas.width, this.canvas.height);
		this.nativeContext.configure(configuration);
	}

	unconfigure(): void {
		this.nativeContext.unconfigure();
	}

	getCurrentTexture(): unknown {
		return this.nativeContext.getCurrentTexture();
	}

	getConfiguration(): HostCanvasConfiguration | null {
		if (typeof this.nativeContext.getConfiguration !== 'function')
			throw new Error('null3D: the native host canvas context does not provide getConfiguration.');
		return this.nativeContext.getConfiguration();
	}
}

const adoptedSceneTokens = new Set<number>();
const sceneTokens = new WeakMap<NativeCanvas, number>();
const canvasTokenOwners = new Map<number, NativeCanvas>();
let nextExtraCanvasToken = 2;

function allocateExtraToken(canvas: NativeCanvas): number {
	let token = nextExtraCanvasToken;
	while (adoptedSceneTokens.has(token) || canvasTokenOwners.has(token)) {
		token = token >= 0xffff_ffff ? 2 : token + 1;
	}
	nextExtraCanvasToken = token >= 0xffff_ffff ? 2 : token + 1;
	canvasTokenOwners.set(token, canvas);
	return token;
}

function normalizeHostToken(value: unknown): number {
	const token = Number(value);
	if (!Number.isInteger(token) || token < 1 || token > 0xffff_ffff)
		throw new RangeError('The canvas host token must be a positive 32-bit integer.');
	return token;
}

/** A canvas in TypeScript over the native host's platform surface and WebGPU context hook. */
export class NativeCanvas implements HostCanvasLike {
	private extraToken: number;
	private widthValue: number;
	private heightValue: number;
	private context: NativeCanvasContext | undefined;
	private rawContext: NativeCanvasContextHooks | undefined;
	private readonly attributes = new Map<string, string>();
	private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
	readonly style: HostCanvasStyle;

	constructor(
		private readonly hooks: () => NativeHostHooks,
		options: HostCanvasOptions = {},
	) {
		this.widthValue =
			options.width === undefined ? DEFAULT_WIDTH : normalizeSize(options.width, 'width');
		this.heightValue =
			options.height === undefined ? DEFAULT_HEIGHT : normalizeSize(options.height, 'height');
		this.extraToken = allocateExtraToken(this);
		this.style = { ...(options.style ?? {}) };
	}

	/** The scene token once adopted, or the unique extra-canvas token from 2 up. */
	get hostToken(): number {
		return sceneTokens.get(this) ?? this.extraToken;
	}

	get width(): number {
		return this.widthValue;
	}

	set width(value: number) {
		const next = normalizeSize(value, 'width');
		if (this.rawContext !== undefined) this.rawContext.resize(next, this.heightValue);
		this.widthValue = next;
	}

	get height(): number {
		return this.heightValue;
	}

	set height(value: number) {
		const next = normalizeSize(value, 'height');
		if (this.rawContext !== undefined) this.rawContext.resize(this.widthValue, next);
		this.heightValue = next;
	}

	get clientWidth(): number {
		const styled = (this.style as Record<string, unknown>).width;
		return styled === undefined ? this.widthValue : cssPixels(styled, this.widthValue);
	}

	get clientHeight(): number {
		const styled = (this.style as Record<string, unknown>).height;
		return styled === undefined ? this.heightValue : cssPixels(styled, this.heightValue);
	}

	get isConnected(): boolean {
		return true;
	}

	getContext(contextId: string, _options?: unknown): HostCanvasContextLike | null {
		if (String(contextId).toLowerCase() !== 'webgpu')
			throw new Error(
				`null3D: the native canvas supports only the WebGPU context, not '${String(contextId)}'.`,
			);
		if (this.context !== undefined) return this.context;
		const hooks = this.hooks();
		if (typeof hooks.createCanvasContext !== 'function')
			throw new Error(
				'null3D: the native host does not provide createCanvasContext for WebGPU canvas contexts.',
			);
		const raw = hooks.createCanvasContext();
		if (
			raw === null ||
			typeof raw !== 'object' ||
			typeof raw.resize !== 'function' ||
			typeof raw.configure !== 'function' ||
			typeof raw.unconfigure !== 'function' ||
			typeof raw.getCurrentTexture !== 'function'
		)
			throw new Error('null3D: the native host returned an invalid canvas context.');
		if (raw.canvasToken !== undefined) adoptNativeSceneCanvas(this, raw.canvasToken);
		if (this.widthValue !== DEFAULT_WIDTH || this.heightValue !== DEFAULT_HEIGHT)
			raw.resize(this.widthValue, this.heightValue);
		this.rawContext = raw;
		this.context = new NativeCanvasContext(this, raw);
		return this.context;
	}

	getBoundingClientRect(): HostCanvasRectLike {
		const width = this.clientWidth;
		const height = this.clientHeight;
		return {
			x: 0,
			y: 0,
			width,
			height,
			top: 0,
			right: width,
			bottom: height,
			left: 0,
		};
	}

	addEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void {
		if (typeof listener !== 'function')
			throw new TypeError('A canvas listener must be a function.');
		const signal = (options as ListenerOptions | undefined)?.signal;
		if (signal?.aborted === true) return;
		let set = this.listeners.get(type);
		if (set === undefined) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(listener);
		if (signal?.addEventListener !== undefined)
			signal.addEventListener('abort', () => this.removeEventListener(type, listener), {
				once: true,
			});
	}

	removeEventListener(type: string, listener: (event: unknown) => void): void {
		const set = this.listeners.get(type);
		if (set === undefined) return;
		set.delete(listener);
		if (set.size === 0) this.listeners.delete(type);
	}

	/** Calls every listener of an event's type. */
	dispatchEvent(event: { readonly type?: string } & Record<string, unknown>): boolean {
		const type = event.type;
		if (typeof type === 'string') {
			for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
		}
		return true;
	}

	setAttribute(name: string, value: string): void {
		this.attributes.set(String(name), String(value));
	}

	removeAttribute(name: string): void {
		this.attributes.delete(String(name));
	}

	getAttribute(name: string): string | null {
		return this.attributes.get(String(name)) ?? null;
	}

	remove(): void {}

	setPointerCapture(_pointerId: number): void {}

	releasePointerCapture(_pointerId: number): void {}

	requestPointerLock(): Promise<void> {
		return Promise.reject(new Error('null3D: pointer lock is not supported by the native canvas.'));
	}

	transferControlToOffscreen(): never {
		throw new Error('null3D: the native canvas cannot move to an offscreen worker.');
	}
}

/** Makes the native canvas wrapper, reading the host hooks when it first asks for WebGPU. */
export function createNativeCanvas(
	hooks: () => NativeHostHooks,
	options?: HostCanvasOptions,
): HostCanvasLike {
	return new NativeCanvas(hooks, options);
}

/**
 * Adopts a successfully created native canvas as the scene canvas for the host-assigned token.
 * The bootstrap uses this internal path; public canvas options cannot claim the scene token.
 */
export function adoptNativeSceneCanvas(canvas: HostCanvasLike, token: number): void {
	if (!(canvas instanceof NativeCanvas))
		throw new TypeError('Only a native canvas can be adopted as the scene canvas.');
	if (sceneTokens.has(canvas)) throw new Error('this native canvas already has a scene token.');
	const normalized = normalizeHostToken(token);
	const owner = canvasTokenOwners.get(normalized);
	// A late host-reported token can equal one already allocated to an extra canvas. The host must
	// report the scene token before creating extra canvases, or choose one that is not in use.
	if (owner !== undefined && owner !== canvas)
		throw new RangeError(`the canvas token ${normalized} is already allocated to another canvas.`);
	sceneTokens.set(canvas, normalized);
	adoptedSceneTokens.add(normalized);
	canvasTokenOwners.set(normalized, canvas);
}

/** True when `canvas` was adopted through the internal scene-canvas path. */
export function isNativeSceneCanvas(canvas: HostCanvasLike | undefined): boolean {
	return canvas instanceof NativeCanvas && sceneTokens.has(canvas);
}
