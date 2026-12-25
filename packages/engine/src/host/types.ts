/// <reference types="@webgpu/types" />
import type { HostURLSearchParams } from './url.ts';

// The host interface: what the engine's TypeScript asks of the platform it runs on. The web side
// delegates to the browser's own calls; the native side uses the JavaScriptCore host hooks and the
// helpers in this folder. Engine and add-on code imports this folder instead of browser globals.

/** The levels that the host's log takes. */
export type HostLogLevel = 'debug' | 'info' | 'warn' | 'error';

/** A value that an in-thread message or worker post can transfer. */
export type HostTransferable = object;

/** The transfer list of a post, in its array or options form. */
export type HostTransferOptions = HostTransferable[] | { readonly transfer?: HostTransferable[] };

/** A platform canvas's bounding rectangle in CSS pixels. */
export interface HostCanvasRectLike {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly left: number;
}

/** The inline style of a host canvas. */
export interface HostCanvasStyle {
	width?: string;
	height?: string;
	[key: string]: unknown;
}

/** The options of the host canvas configuration. */
export interface HostCanvasConfiguration {
	device: unknown;
	format: string;
	alphaMode?: 'opaque' | 'premultiplied';
	usage?: number;
	viewFormats?: readonly string[];
	colorSpace?: string;
	toneMapping?: unknown;
}

/** What the native host installs for createCanvasContext. */
export interface NativeCanvasContextHooks {
	resize(width: number, height: number): void;
	configure(configuration: HostCanvasConfiguration): void;
	unconfigure(): void;
	getCurrentTexture(): unknown;
	getConfiguration?(): HostCanvasConfiguration | null;
	/** The native surface's current pixel dimensions, when the host exposes them. */
	size?(): { readonly width: number; readonly height: number } | null;
}

/** The WebGPU context operations that a host canvas gives. */
export interface HostCanvasContextLike {
	readonly canvas: HostCanvasLike;
	configure(configuration: HostCanvasConfiguration): void;
	unconfigure(): void;
	getCurrentTexture(): unknown;
	getConfiguration(): HostCanvasConfiguration | null;
}

/** The options of host.createCanvas. */
export interface HostCanvasOptions {
	width?: number;
	height?: number;
	style?: Readonly<Record<string, string>>;
}

/** A canvas that a host makes: the browser's canvas on the web, or the native surface wrapper. */
export interface HostCanvasLike {
	/** The stable native scene-canvas token, when the host assigns one. */
	readonly hostToken?: number;
	width: number;
	height: number;
	readonly style: HostCanvasStyle;
	readonly clientWidth: number;
	readonly clientHeight: number;
	readonly isConnected: boolean;
	getContext(contextId: string, options?: unknown): HostCanvasContextLike | null;
	getBoundingClientRect(): HostCanvasRectLike;
	addEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void;
	removeEventListener(type: string, listener: (event: unknown) => void): void;
	setAttribute(name: string, value: string): void;
	removeAttribute(name: string): void;
	getAttribute(name: string): string | null;
	remove(): void;
	setPointerCapture?(pointerId: number): void;
	releasePointerCapture?(pointerId: number): void;
	requestPointerLock?(options?: unknown): Promise<void>;
	transferControlToOffscreen?(): unknown;
}

/** The image decode options that the host's createImageBitmap takes. */
export interface HostImageBitmapOptions {
	premultiplyAlpha?: 'default' | 'none' | 'premultiply';
	colorSpaceConversion?: 'default' | 'none';
	imageOrientation?: 'from-image' | 'flipY' | 'none';
	resizeWidth?: number;
	resizeHeight?: number;
	resizeQuality?: 'pixelated' | 'low' | 'medium' | 'high';
}

/** Facts about the device and app address that the native hooks report. */
export interface NativeDeviceFacts {
	readonly userAgent: string;
	readonly hardwareConcurrency: number;
	/** The device's memory in GB, in the steps that the platform's browser gives. */
	readonly deviceMemory?: number;
	readonly devicePixelRatio: number;
	/** The whole screen in CSS pixels, not in hardware pixels. */
	readonly screenWidth: number;
	readonly screenHeight: number;
	readonly locationHref: string;
	readonly crossOriginIsolated: boolean;
	/** Optional media facts for matchMedia; absent means unknown. */
	readonly pointerCoarse?: boolean;
	readonly prefersReducedMotion?: boolean;
	readonly colorScheme?: 'light' | 'dark';
}

/** The same facts as the host API gives them. */
export interface HostDeviceFacts {
	readonly userAgent: string;
	readonly hardwareConcurrency: number;
	readonly deviceMemory?: number;
	readonly devicePixelRatio: number;
	readonly screenWidth: number;
	readonly screenHeight: number;
	readonly locationHref: string;
	readonly crossOriginIsolated: boolean;
	/** Optional media facts for matchMedia; absent means unknown. */
	readonly pointerCoarse?: boolean;
	readonly prefersReducedMotion?: boolean;
	readonly colorScheme?: 'light' | 'dark';
}

/** Image decode options that the native hook takes. */
export interface NativeImageDecodeOptions {
	premultiplyAlpha?: 'none' | 'premultiply';
	colorSpaceConversion?: 'none' | 'default';
	imageOrientation?: 'from-image' | 'flipY';
	resizeWidth?: number;
	resizeHeight?: number;
	resizeQuality?: 'low' | 'medium' | 'high';
}

/** A decoded image from the native hook. */
export interface NativeDecodedImage {
	readonly width: number;
	readonly height: number;
	readonly format: 'rgba8' | 'rgba8-srgb' | 'bgra8';
	readonly pixels: ArrayBuffer;
}

/** Bytes accepted by the native decoder hooks: a buffer or any view over one. */
export type NativeBytes = ArrayBuffer | ArrayBufferView;

/** The result of meshoptimizer's simplifier hook. */
export interface NativeMeshoptSimplifyResult {
	readonly indices: ArrayBuffer;
	readonly error: number;
}

/** The result of meshoptimizer's meshlet builder hook. */
export interface NativeMeshoptMeshletsResult {
	readonly meshlets: ArrayBuffer;
	readonly vertices: ArrayBuffer;
	readonly triangles: ArrayBuffer;
}

/** The options of the native KTX2 transcoder hook. */
export interface NativeKtx2TranscodeOptions {
	readonly format: string;
	readonly levels?: number;
	readonly layers?: number;
	readonly maxSize?: number;
}

/** The counters that a native replay session reports after its replays. */
export interface NativeGpuReplayStats {
	uploadBytes: number;
	drawCalls: number;
	dispatches: number;
	pipelines: number;
	objects: number;
	skippedDraws: number;
	triangles: number;
	instances: number;
	submits: number;
	bufferBytes: number;
	textureBytes: number;
}

/** The synchronous host callbacks that a native replay session invokes during execution. */
export interface NativeGpuReplayCallbacks {
	pipeline?(op: number, operands: readonly number[]): undefined | boolean | string;
	generator?(op: number, operands: readonly number[]): undefined | boolean | string;
	generatorSetup?(op: number, operands: readonly number[]): undefined | boolean | string;
	imageResolver?(id: number): boolean | string;
	imageRelease?(id: number): void;
	layoutResolver?(id: number): boolean | string;
}

/** The GPU resources of a sky map that a native replay session records stages with. */
export interface NativeGpuSkyMapResources {
	readonly panoramaId: number;
	readonly noiseId: number;
	readonly layerId: number;
	readonly lightId: number;
	readonly cloudSteps: number;
	readonly chain: GPUTexture;
	readonly fresh: GPUTexture;
	readonly staging: GPUTexture;
	readonly captureTarget: GPUTexture | undefined;
	readonly strip: GPUBuffer;
	readonly finished: GPUBuffer;
	readonly uniforms: GPUBuffer;
	readonly sky: GPUBuffer;
	readonly layerValues: GPUBuffer;
	readonly captureStep: GPUBuffer;
	readonly pipelines: {
		readonly sky: GPURenderPipeline;
		readonly panorama: GPURenderPipeline;
		readonly blend: GPURenderPipeline;
		readonly prefilter: GPURenderPipeline;
		readonly layerSky: GPURenderPipeline | undefined;
		readonly layerPanorama: GPURenderPipeline | undefined;
		readonly feedback: GPURenderPipeline | undefined;
		readonly cloudSky: GPURenderPipeline | undefined;
		readonly cloudPanorama: GPURenderPipeline | undefined;
	};
	readonly groups: {
		readonly sky: GPUBindGroup;
		readonly chain: GPUBindGroup;
		readonly blend: GPUBindGroup;
		readonly layerSky: GPUBindGroup | undefined;
		readonly layerPanorama: GPUBindGroup | undefined;
		readonly panorama: GPUBindGroup | undefined;
		readonly cloudSky: GPUBindGroup | undefined;
		readonly cloudPanorama: GPUBindGroup | undefined;
		readonly noise: GPUBindGroup | undefined;
		readonly capture: GPUBindGroup | undefined;
	};
}

/** One draw of a reflection probe's filter that a native replay session records itself. */
export interface NativeGpuProbeDraw {
	readonly view: GPUTextureView;
	readonly pipeline: GPURenderPipeline;
	readonly group: GPUBindGroup;
	readonly offset: number;
}

/** The timestamps and pass names that one timed replay frame produced. */
export interface NativeGpuReplayTimerResult {
	readonly frame: number;
	readonly slot: number;
	readonly passCount: number;
	readonly renderMask: number;
	readonly times: readonly number[];
	readonly passLabels: readonly number[];
	readonly passScopes: readonly number[];
}

/** One native replay session over a device and optional canvas context. */
export interface NativeGpuReplaySession {
	registerLayout(id: number, layout: GPUBindGroupLayout): void;
	clearLayout(id: number): void;
	setGeneratorPipeline(
		kind: number,
		format: GPUTextureFormat,
		pipeline: GPURenderPipeline | null,
	): void;
	setSkyMap(targetId: number, resources: NativeGpuSkyMapResources): void;
	setProbeFilter(draws: readonly NativeGpuProbeDraw[]): void;
	generatorSetupCalls(): number;
	generatorHandles(): { skyMaps: number; mipChains: number; probeFilters: number };
	setRenderPipeline(id: number, pipeline: GPURenderPipeline | null, lines: boolean): void;
	clearRenderPipeline(id: number): void;
	setComputePipeline(id: number, pipeline: GPUComputePipeline | null): void;
	clearComputePipeline(id: number): void;
	setImage(
		id: number,
		width: number,
		height: number,
		format: number,
		pixels: ArrayBufferView,
	): void;
	clearImage(id: number): void;
	setCallbacks(callbacks: NativeGpuReplayCallbacks): void;
	texture(id: number): GPUTexture | null;
	textureToken(id: number): number;
	buffer(id: number): GPUBuffer | null;
	encoder(): GPUCommandEncoder;
	setCaptureTarget(texture: GPUTexture | null): void;
	clearCaptureTarget(): void;
	execute(
		words: Uint32Array,
		start: number,
		end: number,
		memory: ArrayBufferLike,
		control: ArrayBufferLike,
		draws: boolean,
		capture: boolean,
	): void;
	statsInto(target: NativeGpuReplayStats): void;
	resetStats(): void;
	startTimer(): void;
	beginTimerFrame(frame: number): boolean;
	timerReady(): boolean;
	timerReadyCount(): number;
	timerResult(): NativeGpuReplayTimerResult | null;
	consumeTimer(): void;
	cancelTimerFrame(): void;
	destroy(): void;
}

/** The native host's WebGPU draw-list replay hook. */
export interface NativeGpuReplayHooks {
	readonly abi: number;
	create(
		device: GPUDevice,
		context: GPUCanvasContext | null,
		format: GPUTextureFormat,
	): NativeGpuReplaySession;
}

/**
 * The hooks that the native host installs on `globalThis.__null3dHost`. The worker-only hooks are
 * present in the worker context, and the job and worker lifecycle hooks on the main context.
 */
export interface NativeHostHooks {
	now(): number;
	requestFrame(callback: (time: number) => void): number;
	cancelFrame(id: number): void;
	setTimeout(callback: () => void, delay: number): number;
	clearTimeout(id: number): void;
	setInterval(callback: () => void, delay: number): number;
	clearInterval(id: number): void;
	queueMicrotask(callback: () => void): void;
	log(level: HostLogLevel, message: string): void;
	readAsset(path: string): ArrayBuffer;
	readAssetRange(path: string, offset: number, length: number): ArrayBuffer;
	utf8Encode(text?: string): ArrayBuffer;
	utf8Decode(bytes: ArrayBuffer, fatal?: boolean): string;
	deviceFacts(): NativeDeviceFacts;
	decodeImage(bytes: ArrayBuffer, options?: NativeImageDecodeOptions): Promise<NativeDecodedImage>;
	/** Starts a worker. A host that closes does not wait for one that never saves. */
	startWorker?(
		key: string,
		onMessage: (data: unknown) => void,
		onError: (message: string) => void,
		neverSaves?: boolean,
	): number;
	postToWorker?(id: number, data: unknown, transfer?: HostTransferable[]): void;
	/**
	 * Names the classes whose objects keep their class in a message, in the same order in each context,
	 * and the class of the objects that a message refuses to copy.
	 */
	setMessageClasses?(
		kept: readonly (abstract new (...args: never[]) => object)[],
		moveOnly: abstract new (...args: never[]) => object,
	): void;
	gpuReplay?: NativeGpuReplayHooks;
	terminateWorker?(id: number): void;
	postToMain?(data: unknown, transfer?: HostTransferable[]): void;
	setWorkerMessageHandler?(handler: (data: unknown) => void): void;
	meshoptDecode?(
		source: NativeBytes,
		count: number,
		stride: number,
		mode: string,
		filter?: string,
	): ArrayBuffer;
	meshoptSimplify?(
		indices: NativeBytes,
		positions: NativeBytes,
		positionsStride: number,
		attributes: NativeBytes,
		attributesStride: number,
		weights: NativeBytes,
		lock: NativeBytes | null | undefined,
		targetIndexCount: number,
		targetError: number,
		options: number,
	): NativeMeshoptSimplifyResult;
	meshoptCacheOrder?(indices: NativeBytes): ArrayBuffer;
	meshoptBuildMeshlets?(
		indices: NativeBytes,
		positions: NativeBytes,
		positionsStride: number,
		maxVertices: number,
		minTriangles: number,
		maxTriangles: number,
		coneWeight: number,
		splitFactor: number,
	): NativeMeshoptMeshletsResult;
	ktx2Transcode?(file: NativeBytes, options: NativeKtx2TranscodeOptions): ArrayBuffer;
	heapBytes?(): number;
	/** Decompresses gzip, deflate or deflate-raw bytes, keeping at most `maxBytes` plain bytes. */
	zlibInflate?(format: string, bytes: NativeBytes, maxBytes: number): ArrayBuffer;
	/** Compresses bytes whole as gzip, deflate or deflate-raw. */
	zlibDeflate?(format: string, bytes: NativeBytes): ArrayBuffer;
	/** Keeps a copy of `bytes` under a new address `blob:<origin>/<number>`, which every context reads. */
	blobUrlCreate?(bytes: ArrayBuffer, type: string, origin: string): string;
	/** Forgets an address from `blobUrlCreate`. */
	blobUrlRevoke?(url: string): void;
	/** A copy of an address's bytes and type, or null when no context made it or it was revoked. */
	blobUrlRead?(url: string): { readonly bytes: ArrayBuffer; readonly type: string } | null;
	broadcastOpen?(name: string, onMessage: (data: unknown) => void): number;
	broadcastPost?(id: number, data: unknown): void;
	broadcastClose?(id: number): void;
	createCanvasContext?(): NativeCanvasContextHooks;
	setJobWorkersYielded?(yielded: boolean): boolean;
	stopJobWorkersThroughControlBlock?(): boolean;
	wakeJobWorkers?(): void;
	/** New A2 service hook groups; platforms without them use the documented defaults. */
	view?: NativeViewHooks;
	input?: NativeInputHooks;
	lifecycle?: NativeLifecycleHooks;
	ui?: NativeUiHooks;
	network?: NativeNetworkHooks;
	audio?: NativeAudioHooks;
	reportStart?(token: number, ok: boolean, error: string | null): void;
	/**
	 * Says that the running engine stopped, with the text of the failure that ended it, if one did, and
	 * whether the scene was too heavy for the GPU.
	 */
	reportSketchStopped?(failure: string | null, tooHeavy: boolean): void;
	/** Whether the previous start read kept shaders and ended as a fault the guard saw. */
	shaderStoreStartReadOldPieces?(): boolean;
	/** Asks this start's shader store to read nothing and write nothing. */
	shaderStoreReadNothing?(): void;
	/** The page's persistent local and session notes, when the host keeps them. */
	storageGetItem?(kind: 'local' | 'session', key: string): string | null;
	storageSetItem?(kind: 'local' | 'session', key: string, value: string): void;
	storageRemoveItem?(kind: 'local' | 'session', key: string): void;
	storageClear?(kind: 'local' | 'session'): void;
	storageKeys?(kind: 'local' | 'session'): string[];
	/** The app's saved games, when the host keeps them in files. */
	saves?: NativeSaves;
	sceneCanvasToken?(): number;
	displayIntervalMs?(): number;
	thermal?(): string;
}

/** The native view metrics hook shape. */
export interface NativeViewInfo {
	readonly serial: number;
	readonly viewToken: number;
	readonly width: number;
	readonly height: number;
	readonly pixelRatio: number;
	readonly insets: HostViewInsets;
	readonly orientation: 'portrait' | 'landscape';
	readonly visible: boolean;
	readonly focused: boolean;
}

export interface NativeViewHooks {
	info(canvasToken?: number): NativeViewInfo;
	viewToken(canvasToken?: number): number;
	observe(canvasToken: number, handler: (info: NativeViewInfo) => void): () => void;
}

export interface NativeInputHooks {
	observeScene(canvasToken: number, handler: (event: HostInputEvent) => void): () => void;
	requestPointerLock(
		canvasToken: number,
		options: HostPointerLockOptions | undefined,
		resolve: () => void,
		reject: (error: string) => void,
	): void;
	exitPointerLock(canvasToken: number): void;
	pointerLocked(canvasToken: number): boolean;
	observePointerLock(canvasToken: number, handler: (locked: boolean) => void): () => void;
	gamepads(): readonly HostGamepad[];
	observeGamepads(canvasToken: number, handler: () => void): () => void;
}

export type HostLifecycleEvent =
	| 'hidden'
	| 'shown'
	| 'surface-lost'
	| 'surface-restored'
	| 'memory-warning'
	| 'closing';

export interface NativeLifecycleHooks {
	hidden(): boolean;
	observe(handler: (event: HostLifecycleEvent) => void): () => void;
	/**
	 * True once the app ends. The engine then stops its own work, so that a save need not wait behind it.
	 * Any worker may ask.
	 */
	leaving?(): boolean;
	/**
	 * True from the moment the player leaves until the script hears of it. The engine then puts off
	 * long work of the step that runs, because the script hears at the end of that step.
	 */
	unheard?(): boolean;
	/**
	 * Says that a save has begun. A host that closes waits until each one has ended, up to its time
	 * limit for saves. Each call needs one `endSave`, also after an error. The native page calls these
	 * for the promises of a game's listeners. A game needs no call of its own, and a worker has none.
	 */
	beginSave?(): void;
	endSave?(): void;
}

export interface NativeUiHooks {
	sendMessage(name: string, json: string): void;
	onMessage(handler: (name: string, json: string) => void): () => void;
	observeLabelBindings(handler: (change: HostLabelBindingChange) => void): () => void;
	sendLabelFrame(snapshot: ArrayBuffer): void;
	clearLabels(viewToken: number): void;
	stats?(): Partial<HostUiStats>;
}

/**
 * The app's saved games: named text or bytes kept by one writer of the whole process. Each promise
 * rejects with an error whose `fault` names the reason: `damaged`, `total`, `room` or `storage`.
 */
export interface NativeSaves {
	get(store: string, name: string): Promise<string | ArrayBuffer | undefined>;
	set(store: string, name: string, value: string | ArrayBuffer): Promise<void>;
	delete(store: string, name: string): Promise<void>;
	names(store: string): Promise<string[]>;
}

export interface NativeNetworkRequest {
	readonly id: number;
	readonly method: string;
	readonly url: string;
	readonly headers: readonly (readonly [string, string])[];
	readonly body?: ArrayBuffer;
	readonly keepalive?: boolean;
	readonly redirect?: 'follow' | 'error';
}

export interface NativeNetworkResponse {
	readonly status: number;
	readonly statusText: string;
	readonly finalUrl: string;
	readonly redirected: boolean;
	readonly headers: readonly (readonly [string, string])[];
	readonly body: ArrayBuffer;
	readonly cancelled?: boolean;
}

export interface NativeNetworkHooks {
	networkFetch(request: NativeNetworkRequest): Promise<NativeNetworkResponse>;
	networkCancel(id: number): void;
}

/** Where each block of values lies in a sound table, in float slots. */
export interface NativeAudioTable {
	readonly capacity: number;
	readonly frame: number;
	readonly volume: number;
	readonly listenerAt: number;
	readonly listenerTurn: number;
	readonly places: number;
	readonly levels: number;
	readonly rates: number;
	readonly tones: number;
	readonly length: number;
}

/** A sound file that the host decoded, and the part of it past the near-silence at its ends. */
export interface NativeAudioClip {
	/** The clip's number, which a voice plays it by. */
	readonly clip: number;
	/** The clip's length in samples at the output's rate. */
	readonly frames: number;
	readonly sampleRate: number;
	/** The first and the last sample past the near-silence, in seconds. */
	readonly start: number;
	readonly end: number;
}

/** What the host's sound output has played since the last reading. */
export interface NativeAudioStats {
	readonly frames: number;
	readonly silentFrames: number;
	/** The largest sample, where 1 is full scale. */
	readonly peak: number;
	/** The times that the output ran out of samples since it opened. */
	readonly underruns: number;
	/** True while the output takes samples. */
	readonly running: boolean;
	/** True while sounds from a place go through the ear filters of the `HRTF` model. */
	readonly hrtf: boolean;
}

/** The native host's sound mixer, which the sound add-on drives. */
export interface NativeAudioHooks {
	/** Opens the app's sound output, or throws when the platform cannot. */
	start(): void;
	/** Takes the layout of a new table, whose first copy starts it. */
	table(layout: NativeAudioTable): void;
	/** Copies the sketch's table. Returns false while the output stands still with its frames. */
	copy(table: Float32Array): boolean;
	/** Pans each sound from a place with the browser's `HRTF` model, or by equal power. */
	panning(hrtf: boolean): void;
	/** Adds a sound of kind 0, 1 or 2: a loop, a group or a shot. */
	add(
		id: number,
		kind: number,
		first: number,
		count: number,
		positional: boolean,
		near: number,
		far: number,
		muffle: boolean,
		voices: readonly number[],
	): void;
	/** Fades a sound out. */
	remove(id: number): void;
	/** Stops a voice at once. */
	free(voice: number): void;
	/** Loops a clip on a voice between two times in it, from `offset`, all in seconds. */
	loop(voice: number, clip: number, start: number, end: number, offset: number): void;
	/** Plays a clip once on a voice, after `delay` seconds. */
	shot(voice: number, clip: number, start: number, end: number, delay: number): void;
	/** Fades a voice's shot out quickly. Returns false when none plays there. */
	fade(voice: number): boolean;
	/** Decodes a sound file and keeps it for the app's life. */
	decode(bytes: ArrayBuffer): Promise<NativeAudioClip>;
	/** What the output has played since the last call. */
	stats(): NativeAudioStats;
}

/** A header list, as the host's Headers helper holds it. */
export interface HostHeadersLike {
	get(name: string): string | null;
	set(name: string, value: string): void;
	append(name: string, value: string): void;
	has(name: string): boolean;
	delete(name: string): void;
	entries(): IterableIterator<[string, string]>;
	keys(): IterableIterator<string>;
	values(): IterableIterator<string>;
	forEach(callback: (value: string, name: string, headers: HostHeadersLike) => void): void;
	[Symbol.iterator](): IterableIterator<[string, string]>;
}

/** Things that a header list or Blob can be made from. */
export type HostHeadersInit =
	| HostHeadersLike
	| ReadonlyArray<readonly [string, string]>
	| Readonly<Record<string, string>>;

export type HostBlobPart = string | ArrayBuffer | ArrayBufferView | HostBlobLike;

/** A Blob-like value, on the web a browser Blob and on the native side the TS helper. */
export interface HostBlobLike {
	readonly size: number;
	readonly type: string;
	arrayBuffer(): Promise<ArrayBuffer>;
	text(): Promise<string>;
	slice(start?: number, end?: number, type?: string): HostBlobLike;
}

/** A response-like value, on the web a browser Response and on the native side the TS helper. */
export interface HostResponseLike {
	readonly ok: boolean;
	readonly status: number;
	readonly statusText: string;
	readonly url: string;
	readonly redirected: boolean;
	readonly headers: HostHeadersLike;
	readonly body: unknown;
	arrayBuffer(): Promise<ArrayBuffer>;
	blob(): Promise<HostBlobLike>;
	text(): Promise<string>;
	json(): Promise<unknown>;
	clone(): HostResponseLike;
}

export type HostResponseBody = string | ArrayBuffer | ArrayBufferView | HostBlobLike | null;

/** A request body the host fetch accepts, including the native URLSearchParams type. */
export type HostRequestBody = HostResponseBody | HostURLSearchParams;

/** The options of the host's fetch. */
export interface HostRequestInit {
	method?: string;
	headers?: HostHeadersInit;
	body?: HostRequestBody;
	signal?: HostAbortSignalLike;
	redirect?: string;
	credentials?: string;
	mode?: string;
	cache?: string;
	priority?: string;
	integrity?: string;
	keepalive?: boolean;
	[key: string]: unknown;
}

/** The response init that the host's Response helper takes. */
export interface HostResponseInit {
	status?: number;
	statusText?: string;
	headers?: HostHeadersInit;
	redirected?: boolean;
}

/** An abort signal, matching the parts the engine reads. */
export interface HostAbortSignalLike {
	readonly aborted: boolean;
	readonly reason: unknown;
	addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
	removeEventListener(type: 'abort', listener: () => void): void;
	throwIfAborted(): void;
}

/** An abort controller, matching the parts the engine uses. */
export interface HostAbortControllerLike {
	readonly signal: HostAbortSignalLike;
	abort(reason?: unknown): void;
}

/** The worker event shape that the engine reads. */
export interface HostMessageEventLike {
	readonly data: unknown;
}

/** The error event shape the engine reads. */
export interface HostErrorEventLike {
	readonly message: string;
	readonly error?: unknown;
	preventDefault(): void;
}

/** A Worker-like object over the browser Worker or the native worker hooks. */
export interface HostWorkerLike {
	onmessage: ((event: HostMessageEventLike) => void) | null;
	onerror: ((event: HostErrorEventLike) => void) | null;
	onmessageerror: ((event: HostMessageEventLike) => void) | null;
	postMessage(message: unknown, transfer?: HostTransferOptions): void;
	terminate(): void;
	addEventListener(
		type: string,
		listener: (event: HostMessageEventLike | HostErrorEventLike) => void,
	): void;
	removeEventListener(
		type: string,
		listener: (event: HostMessageEventLike | HostErrorEventLike) => void,
	): void;
}

/** One end of a message channel. */
export interface HostMessagePortLike {
	onmessage: ((event: HostMessageEventLike) => void) | null;
	onmessageerror: ((event: HostMessageEventLike) => void) | null;
	postMessage(message: unknown, transfer?: HostTransferOptions): void;
	start?(): void;
	close?(): void;
	addEventListener(type: string, listener: (event: HostMessageEventLike) => void): void;
	removeEventListener(type: string, listener: (event: HostMessageEventLike) => void): void;
}

/** A pair of message ports. */
export interface HostMessageChannelLike {
	readonly port1: HostMessagePortLike;
	readonly port2: HostMessagePortLike;
}

/** A named message channel on the current thread. */
export interface HostBroadcastChannelLike {
	onmessage: ((event: HostMessageEventLike) => void) | null;
	onmessageerror: ((event: HostMessageEventLike) => void) | null;
	readonly name: string;
	postMessage(message: unknown): void;
	close(): void;
	addEventListener(type: string, listener: (event: HostMessageEventLike) => void): void;
	removeEventListener(type: string, listener: (event: HostMessageEventLike) => void): void;
}

/** A decoded image in the shape that the engine reads from ImageBitmap. The raw pixels and format
 * are present on the native wrapper; a browser ImageBitmap gives the image through the GPU. */
export interface HostImageBitmapLike {
	readonly width: number;
	readonly height: number;
	readonly data?: Uint8ClampedArray;
	readonly format?: string;
	close(): void;
}

/** Image pixels in the shape that ImageData has. */
export interface HostImageDataLike {
	readonly width: number;
	readonly height: number;
	readonly data: Uint8ClampedArray<ArrayBuffer>;
	readonly colorSpace: 'srgb' | 'display-p3';
}

export interface HostMediaQueryListLike {
	readonly matches: boolean;
	readonly media: string;
	onchange: ((event: { matches: boolean; media: string }) => void) | null;
	addEventListener(type: 'change', listener: () => void): void;
	removeEventListener(type: 'change', listener: () => void): void;
	addListener(listener: () => void): void;
	removeListener(listener: () => void): void;
}

export interface HostNavigatorLike {
	readonly userAgent: string;
	readonly hardwareConcurrency: number;
	readonly deviceMemory?: number;
	readonly language?: string;
	readonly languages?: readonly string[];
	readonly gpu?: unknown;
	getGamepads?(): readonly unknown[];
}

export interface HostScreenLike {
	readonly width: number;
	readonly height: number;
	readonly availWidth: number;
	readonly availHeight: number;
	readonly colorDepth: number;
	readonly pixelDepth: number;
}

export interface HostLocationLike {
	readonly href: string;
	readonly origin: string;
	readonly protocol: string;
	readonly host: string;
	readonly hostname: string;
	readonly port: string;
	readonly pathname: string;
	readonly search: string;
	readonly hash: string;
	readonly searchParams: URLSearchParams;
	toString(): string;
}

export type HostImageSource =
	| HostBlobLike
	| ArrayBuffer
	| ArrayBufferView
	| HostImageBitmapLike
	| HostImageDataLike;

/** The view insets in CSS pixels. */
export interface HostViewInsets {
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly left: number;
}

/** The scene view's layout metrics. */
export interface HostViewInfo {
	readonly serial: number;
	/** The per-attachment native view token; 0 when detached or on the web. */
	readonly viewToken: number;
	readonly width: number;
	readonly height: number;
	readonly pixelRatio: number;
	readonly insets: HostViewInsets;
	readonly orientation: 'portrait' | 'landscape';
	readonly visible: boolean;
	readonly focused: boolean;
}

export interface HostView {
	info(canvas?: HostCanvasLike): HostViewInfo;
	viewToken(canvas?: HostCanvasLike): number;
	observe(canvas: HostCanvasLike, listener: (info: HostViewInfo) => void): () => void;
}

export type HostPointerKind = 'mouse' | 'pen' | 'touch';

export type HostInputEventKind =
	| 'pointerdown'
	| 'pointermove'
	| 'pointerup'
	| 'pointercancel'
	| 'pointerleave'
	| 'wheel'
	| 'keydown'
	| 'keyup'
	| 'pointerlock';

export interface HostInputEvent {
	readonly kind: HostInputEventKind;
	readonly pointerId: number;
	readonly pointerType: HostPointerKind;
	readonly primary: boolean;
	readonly x: number;
	readonly y: number;
	readonly movementX: number;
	readonly movementY: number;
	readonly button: number;
	readonly buttons: number;
	readonly modifiers: number;
	readonly wheelDeltaX: number;
	readonly wheelDeltaY: number;
	readonly key: string;
	readonly repeat: boolean;
	/** True while the pointer is locked for pointer events; the new lock state for pointerlock. */
	readonly locked: boolean;
}

export interface HostPointerLockOptions {
	readonly unadjustedMovement?: boolean;
}

/** A gamepad; the gamepads() array is ordered by slot 0..3 on every platform. */
export interface HostGamepad {
	readonly slot: number;
	readonly connected: boolean;
	readonly buttons: readonly number[];
	readonly axes: readonly number[];
}

export interface HostInput {
	observeScene(canvas: HostCanvasLike, listener: (event: HostInputEvent) => void): () => void;
	requestPointerLock(canvas: HostCanvasLike, options?: HostPointerLockOptions): Promise<void>;
	exitPointerLock(canvas: HostCanvasLike): void;
	pointerLocked(canvas: HostCanvasLike): boolean;
	/** Emits the current lock state on subscribe, then each change. */
	observePointerLock(canvas: HostCanvasLike, listener: (locked: boolean) => void): () => void;
	/** Four entries ordered by slot 0..3, with connected false for absent pads. */
	gamepads(): readonly HostGamepad[];
	observeGamepads(canvas: HostCanvasLike, listener: () => void): () => void;
}

export interface HostLabelBindingChange {
	readonly viewToken: number;
	readonly handle: number;
	readonly bindingEpoch: number;
	readonly op: 'bind' | 'unbind' | 'detach';
	readonly id: string;
}

export interface HostUiStats {
	readonly messageErrors: number;
	readonly messageDroppedPreStart: number;
	readonly labelBindingsStale: number;
	readonly labelBindingsEarlyDropped: number;
	readonly labelBindingsCapacityDropped: number;
	readonly labelSnapshotsDropped: number;
	readonly labelSnapshotsStale: number;
	readonly labelMalformed: number;
	readonly labelCrossingHidden: number;
}

export interface HostUi {
	sendMessage(name: string, json: string): void;
	onMessage(handler: (name: string, json: string) => void): () => void;
	observeLabelBindings(handler: (change: HostLabelBindingChange) => void): () => void;
	sendLabelFrame(snapshot: ArrayBuffer): void;
	clearLabels(viewToken: number): void;
	stats(): HostUiStats;
}

export interface HostLifecycle {
	hidden(): boolean;
	onVisibility(listener: (hidden: boolean) => void): () => void;
	onMemoryWarning(listener: () => void): () => void;
	onSurfaceLost(listener: () => void): () => void;
	onSurfaceRestored(listener: () => void): () => void;
}

export interface HostNetwork {
	available(): boolean;
	fetch(input: string | URL, init?: HostRequestInit): Promise<HostResponseLike>;
}

export interface HostTransformStreamLike {
	readonly readable: unknown;
	readonly writable: unknown;
}

export interface HostWritableLike {
	write(chunk: ArrayBuffer | ArrayBufferView | string): Promise<void>;
	close(): Promise<void>;
	abort?(reason?: unknown): Promise<void>;
}

export interface HostStreams {
	available(): boolean;
	decompression(format: string): HostTransformStreamLike | undefined;
	compression(format: string): HostTransformStreamLike | undefined;
	createWritableSink(
		write: (chunk: ArrayBuffer) => void | Promise<void>,
	): HostWritableLike | undefined;
}

export interface HostWebStorageLike {
	readonly length: number;
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
	clear(): void;
	key(index: number): string | null;
}

export interface HostCacheLike {
	match(request: string): Promise<unknown | undefined>;
	put(request: string, response: unknown): Promise<void>;
	delete(request: string): Promise<boolean>;
}

export interface HostStorage {
	available(): boolean;
	subtle(): unknown | undefined;
	cache(name: string): Promise<HostCacheLike>;
	indexedDb(): unknown | undefined;
	webStorage(kind: 'local' | 'session'): HostWebStorageLike | undefined;
	fileHandles(): unknown | undefined;
	serviceWorker(): unknown;
}

export interface HostVideoSourceLike {
	readonly element: unknown;
	play(): Promise<void>;
	pause(): void;
	close(): void;
}

export interface HostMedia {
	available(): boolean;
	createVideoSource(url: string, options?: Record<string, unknown>): HostVideoSourceLike;
}

export interface HostAudio {
	available(): boolean;
}

export interface HostDebug {
	stats(options?: unknown): unknown | undefined;
	inspector(): unknown | undefined;
	recordButton(): unknown | undefined;
	pageMeters(): unknown | undefined;
}

/** The interface that both host implementations provide. */
export interface Host {
	readonly kind: 'web' | 'native';
	now(): number;
	requestAnimationFrame(callback: (time: number) => void): number;
	cancelAnimationFrame(id: number): void;
	setTimeout(callback: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]): number;
	clearTimeout(id?: number): void;
	setInterval(callback: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]): number;
	clearInterval(id?: number): void;
	queueMicrotask(callback: () => void): void;
	log(level: HostLogLevel, ...args: unknown[]): void;
	url(input: string | URL, base?: string | URL): URL;
	urlSearchParams(
		init?:
			| string
			| URLSearchParams
			| ReadonlyArray<readonly [string, string]>
			| Readonly<Record<string, string>>,
	): URLSearchParams;
	importMetaUrl(): string;
	readAsset(address: string | URL): Promise<ArrayBuffer>;
	readAssetRange(address: string | URL, offset: number, length: number): Promise<ArrayBuffer>;
	fetch(input: string | URL, init?: HostRequestInit): Promise<HostResponseLike>;
	utf8Encode(text?: string): Uint8Array;
	utf8Decode(bytes: ArrayBuffer | ArrayBufferView, fatal?: boolean): string;
	clone<T>(value: T, options?: { transfer?: ArrayBuffer[] }): T;
	encodeBase64(text: string): string;
	decodeBase64(text: string): string;
	createBlob(parts?: HostBlobPart[], options?: { type?: string }): HostBlobLike;
	createHeaders(init?: HostHeadersInit): HostHeadersLike;
	createResponse(body?: HostResponseBody, init?: HostResponseInit): HostResponseLike;
	createAbortController(): HostAbortControllerLike;
	createCanvas(options?: HostCanvasOptions): HostCanvasLike;
	deviceFacts(): HostDeviceFacts;
	navigator(): HostNavigatorLike;
	screen(): HostScreenLike;
	matchMedia(query: string): HostMediaQueryListLike;
	location(): HostLocationLike;
	crossOriginIsolated(): boolean;
	createImageBitmap(
		source: HostImageSource,
		options?: HostImageBitmapOptions,
	): Promise<HostImageBitmapLike>;
	createImageData(
		dataOrWidth: Uint8ClampedArray | number,
		widthOrHeight: number,
		height?: number,
	): HostImageDataLike;
	createWorker(script: string | URL, options?: { type?: string; name?: string }): HostWorkerLike;
	createMessageChannel(): HostMessageChannelLike;
	createBroadcastChannel(name: string): HostBroadcastChannelLike;
	workerPostMessage(message: unknown, transfer?: HostTransferOptions): void;
	workerSetMessageHandler(handler: ((data: unknown) => void) | null): void;
	workerName(): string | undefined;
	workerStartOptions(): string | undefined;
	readonly view: HostView;
	readonly input: HostInput;
	readonly lifecycle: HostLifecycle;
	readonly ui: HostUi;
	readonly network: HostNetwork;
	readonly streams: HostStreams;
	readonly storage: HostStorage;
	readonly media: HostMedia;
	readonly audio: HostAudio;
	readonly debug: HostDebug;
	unsupported(api: string): never;
}
