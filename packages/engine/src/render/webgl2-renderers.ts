// The renderers of the WebGL2 path. A thread downloads this file only when it draws with WebGL2, so
// a page that draws with WebGPU never downloads the WebGL2 backend.

import { clearWebGL2Canvas } from '../gpu/canvas-release';
import { FenceCompletion } from '../gpu/completion';
import type { DeviceShaderSet } from '../gpu/device-shaders';
import { readbackWebGL2, refusedCalls } from '../gpu/readback';
import { WebGL2Backend } from '../gpu/webgl2/backend';
import { contextFinished, releaseContext, simulateContextLoss } from '../gpu/webgl2/context';
import { WebGL2GpuTimer } from '../gpu/webgl2/gpu-timer';
import { leaveOutOf } from '../gpu/webgl2/programs';
import type { CoreDevice } from '../page/limits';
import { frameLoadsOnly, Slot } from '../shared/control';
import { DEV } from '../shared/dev';
import type { ImageTable } from '../shared/images';
import { type FrameRecorder, Phase } from '../shared/metrics';
import type { CapturedFrame } from '../workers/protocol';
import { ContextHold, contextLoss, type GpuErrorReport, GpuReports, refusalText } from './loss';
import {
	type FrameInput,
	linearToSrgb,
	type PipelineLists,
	type RenderCanvas,
	type Renderer,
	type RendererOptions,
	type Tier,
} from './renderer';
import { FrameReplay, recordCounts } from './scene-renderer';

/** The WebGL call timing of a benchmark page, which loads only with its switch. */
type CallTiming = typeof import('../gpu/webgl2/call-timing');
type ProgramTimes = InstanceType<CallTiming['ProgramTimes']>;

/** How long `timeFence` checks a fence before it gives the time so far. */
const FENCE_CHECK_LIMIT_MS = 10_000;

/**
 * Times a fence placed after no new work, from its placing to the first check that finds it
 * signaled. The browser updates a fence's state only between tasks, so each check comes in a task of
 * its own. A fence still unsignaled at the limit gives the time so far, and a lost context none. The
 * check leaves the fence alone once `over` aborts, as the fence went with its context.
 */
export function timeFence(
	gl: WebGL2RenderingContext,
	over?: AbortSignal,
): Promise<number | undefined> {
	const at = performance.now();
	const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
	if (!fence) return Promise.resolve(undefined);
	gl.flush();
	return new Promise((resolve) => {
		const check = () => {
			const ms = performance.now() - at;
			let signaled: boolean;
			if (over?.aborted) {
				resolve(undefined);
				return;
			}
			try {
				signaled = gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.SIGNALED;
			} catch {
				resolve(undefined);
				return;
			}
			if (!signaled && ms < FENCE_CHECK_LIMIT_MS) {
				setTimeout(check, 0);
				return;
			}
			gl.deleteSync(fence);
			resolve(ms);
		};
		setTimeout(check, 0);
	});
}

/**
 * The renderer on the canvas's WebGL2 context `gl`: the scene's renderer for a thread that draws a
 * scene with `shaders`, through `timing` where the page times each call, else one that clears to
 * each frame's background.
 */
export function webgl2Renderer(
	canvas: RenderCanvas,
	gl: WebGL2RenderingContext,
	options: RendererOptions,
	shaders: DeviceShaderSet | undefined,
	timing: CallTiming | undefined,
): Renderer {
	const { scene, metrics } = options;
	if (!scene || !shaders) return new WebGL2Renderer(canvas, gl, metrics);
	return new WebGL2SceneRenderer(
		canvas,
		timing && options.glTiming && options.glTiming !== 'programs'
			? timing.timeGlCalls(gl, metrics, options.glTiming)
			: gl,
		scene.memory,
		scene.control,
		metrics,
		options.device,
		options.imageTable,
		shaders,
		options,
		options.gpuError,
		timing && options.glTiming === 'programs' ? new timing.ProgramTimes() : undefined,
	);
}

/** Fails a capture whose context is gone: a lost context gives a black picture and no error. */
function failIfLost(gl: WebGL2RenderingContext): void {
	if (gl.isContextLost())
		throw new Error('the browser took the WebGL2 context away during the capture');
}

/** The part of a captured frame that names the calls that WebGL2 refused, in a development build. */
function refusedSince(gl: WebGL2RenderingContext): Pick<CapturedFrame, 'refused'> {
	const refused = DEV ? refusedCalls(gl) : undefined;
	return refused ? { refused } : {};
}

class WebGL2Renderer implements Renderer {
	readonly tier: Tier = 'webgl2';
	readonly transparent = false;
	readonly completions: FenceCompletion | undefined;
	private readonly hold: ContextHold;
	readonly lost: Promise<string>;

	constructor(
		readonly canvas: RenderCanvas,
		private readonly gl: WebGL2RenderingContext,
		metrics: ArrayBufferLike | undefined,
	) {
		this.hold = new ContextHold(canvas);
		this.lost = this.hold.lost;
		this.completions = metrics && new FenceCompletion(gl, metrics, this.hold.over);
		void this.completions?.measureReport();
	}

	resize(width: number, height: number): void {
		this.canvas.width = Math.max(1, width);
		this.canvas.height = Math.max(1, height);
		this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
	}

	private clear(background: FrameInput['background']): void {
		const gl = this.gl;
		gl.clearColor(
			linearToSrgb(background[0]),
			linearToSrgb(background[1]),
			linearToSrgb(background[2]),
			1,
		);
		gl.clear(gl.COLOR_BUFFER_BIT);
	}

	prepare(): boolean {
		return true;
	}

	readonly building = false;
	readonly holding = false;
	/** A renderer without a scene builds no pipeline of its own. */
	readonly firstFramePipelines = 0;

	drawFrame(input: FrameInput, record: FrameRecorder): void {
		const start = performance.now();
		this.clear(input.background);
		this.completions?.afterSubmit(input.frame);
		record.addPhase(Phase.Replay, performance.now() - start);
	}

	async capture(input: FrameInput): Promise<CapturedFrame> {
		this.clear(input.background);
		const { width, height } = this.canvas;
		const pixels = readbackWebGL2(this.gl, width, height);
		failIfLost(this.gl);
		return { width, height, pixels, frame: input.frame, ...refusedSince(this.gl) };
	}

	simulateLoss(): void {
		simulateContextLoss(this.gl);
	}

	keepOffered(done: AbortSignal): void {
		void contextLoss(this.canvas, done);
	}

	giveUp(): void {
		releaseContext(this.gl);
	}

	confirmLoss(): Promise<string | undefined> {
		// A WebGL2 context loss is heard through its events, not a failed call's error.
		return Promise.resolve(undefined);
	}

	finished(): Promise<boolean> {
		return contextFinished(this.gl, this.hold.over);
	}

	drawBlank(): void {
		clearWebGL2Canvas(this.gl);
	}

	destroy(options?: { keepForRecovery?: boolean }): void {
		this.hold.end();
		if (!options?.keepForRecovery) releaseContext(this.gl);
	}
}

class WebGL2SceneRenderer implements Renderer {
	readonly tier: Tier = 'webgl2';
	readonly transparent: boolean;
	readonly lost: Promise<string>;
	private readonly hold: ContextHold;
	readonly completions: FenceCompletion | undefined;
	/** GPU time per frame, where the context has timer queries and the page measures. */
	private readonly timer: WebGL2GpuTimer | undefined;
	private readonly backend: WebGL2Backend;
	private readonly frames: FrameReplay;
	/** The control block's slots, where a development build reports the compile state of this path. */
	private readonly slots: Int32Array;

	/** The canvas's sized format, which a capture's stand-in takes: RGBA8 with alpha, else RGB8. */
	private readonly canvasFormat: number;

	/**
	 * `gl` is the canvas's context, made with the engine's settings. Where WebGL refuses views on
	 * shared memory, the device says so, and the backend copies uploads out of engine memory first.
	 * The device also gives the depth mode, and whether the canvas is transparent, with alpha.
	 * `images` holds the images that texture uploads read. `shaders` are the GLSL builds that the
	 * device loaded, which load another module when a pipeline needs it. `gpuError` hears the first
	 * program of the scene's objects that the driver refused to link. `programTimes` times each
	 * program, for ?gl-timing=programs.
	 */
	constructor(
		readonly canvas: RenderCanvas,
		private readonly gl: WebGL2RenderingContext,
		memory: WebAssembly.Memory,
		control: ArrayBufferLike,
		metrics: ArrayBufferLike | undefined,
		device: CoreDevice,
		images: ImageTable | undefined,
		shaders: DeviceShaderSet,
		lists: PipelineLists,
		gpuError?: GpuErrorReport,
		programTimes?: ProgramTimes,
	) {
		this.hold = new ContextHold(canvas);
		this.lost = this.hold.lost;
		this.backend = new WebGL2Backend(
			gl,
			canvas,
			shaders.shaders,
			device.sharedUploads,
			device.depth,
			images,
			device.parallelCompile,
			device.transparent,
			device.multiDraw,
			this.hold.over,
		);
		leaveOutOf(gl, device.leaveOut ?? []);
		this.slots = new Int32Array(control);
		// The calibration builds the other presets' programs ahead only where they compile in the
		// background.
		Atomics.store(this.slots, Slot.WebglParallel, this.backend.parallelCompile ? 1 : 0);
		this.backend.moreShaders = shaders;
		this.backend.programTimes = programTimes;
		const reports = new GpuReports(gpuError);
		this.backend.refused = (pipeline, reason) =>
			reports.hear('pipeline', refusalText(pipeline, reason));
		shaders.onPreloaded((features, module) => this.backend.precompile(features, module));
		this.transparent = device.transparent;
		this.canvasFormat = device.transparent ? gl.RGBA8 : gl.RGB8;
		this.completions = metrics && new FenceCompletion(gl, metrics, this.hold.over);
		void this.completions?.measureReport();
		this.timer = metrics && WebGL2GpuTimer.create(gl, metrics);
		this.frames = new FrameReplay(this.backend, memory, control, lists, () => this.finished());
		// A capture that waits for builds ends at a loss.
		this.hold.over.addEventListener('abort', () => this.frames.abandon());
	}

	/** The frame's draw list resizes the canvas, in the frame built for the new size. */
	resize(): void {}

	/**
	 * Ends a frame's work quietly when the browser took the context away during it. WebGL counts
	 * the context as lost at once, so the GL calls after the loss fail, but the loss event comes
	 * later, in a task of its own, and starts the recovery. Any other error goes on.
	 */
	private lostDuring(error: unknown): void {
		if (!this.gl.isContextLost()) throw error;
	}

	prepare(frame: number): boolean {
		try {
			const ready = this.frames.prepare(frame);
			if (DEV) {
				// The development probe of the two-step pass reads how many programs may still compile at
				// the frame.
				Atomics.store(this.slots, Slot.WebglCompiling, this.backend.compilingCount);
			}
			return ready;
		} catch (error) {
			this.lostDuring(error);
			return false;
		}
	}

	get firstFramePipelines(): number {
		return this.frames.firstFramePipelines;
	}

	/** True while a pipeline is building, and while the context is lost, which builds nothing. */
	get building(): boolean {
		try {
			return this.frames.building;
		} catch (error) {
			this.lostDuring(error);
			return true;
		}
	}

	/** True while a pipeline that the frames wait for is building, and while the context is lost. */
	get holding(): boolean {
		return this.backend.holding || this.gl.isContextLost();
	}

	/**
	 * Times idle work only where programs compile in the background. Where they compile in the
	 * frame, nothing builds behind the frames, and a timing would measure the frame's own compiles.
	 * A hidden draw holds the GPU's queue while the driver finishes its shader, which is no stall of
	 * the builds, so a timing waits until none is on its way and holds the next ones back.
	 */
	async timeIdleWork(): Promise<number | undefined> {
		if (!this.backend.parallelCompile || !this.backend.pauseWarm()) return undefined;
		try {
			return await timeFence(this.gl, this.hold.over);
		} finally {
			this.backend.resumeWarm();
		}
	}

	/** Lets the hidden draws take one step inside this thread's animation frame callback. */
	stepWarm(timestamp: number): void {
		try {
			this.backend.stepWarm(timestamp);
		} catch (error) {
			this.lostDuring(error);
		}
	}

	/**
	 * Draws a frame, and records what the backend did since the last draw: the frame's work, and
	 * the pipelines that started to build for it. A frame during which the context is lost draws
	 * nothing more, and the loss's recovery follows.
	 */
	drawFrame(input: FrameInput, record: FrameRecorder): void {
		const start = performance.now();
		try {
			this.timer?.beginFrame(input.frame);
			// A load-only frame creates and uploads its resources but runs none of its draws.
			this.frames.replay(input.frame, !frameLoadsOnly(this.slots, input.frame));
			this.timer?.endFrame();
		} catch (error) {
			this.lostDuring(error);
		}
		this.completions?.afterSubmit(input.frame);
		record.addPhase(Phase.Replay, performance.now() - start);
		recordCounts(record, this.backend, this.frames);
	}

	/**
	 * Replays the frame taken last into an offscreen stand-in for the canvas, of the canvas's format
	 * and size, once every pipeline is built, and reads its pixels back.
	 */
	async capture(): Promise<CapturedFrame> {
		const list = await this.frames.builtTaken();
		const gl = this.gl;
		const { width, height } = this.canvas;
		const framebuffer = gl.createFramebuffer();
		const color = gl.createRenderbuffer();
		if (!framebuffer || !color) throw new Error('WebGL2 could not make a capture target');
		gl.bindRenderbuffer(gl.RENDERBUFFER, color);
		gl.renderbufferStorage(gl.RENDERBUFFER, this.canvasFormat, width, height);
		gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
		gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
		this.backend.canvasTarget = { framebuffer, width, height };
		let digests: string[] | undefined;
		try {
			digests = this.frames.replayForCapture(list);
		} catch (error) {
			failIfLost(gl);
			throw error;
		} finally {
			this.backend.canvasTarget = undefined;
			this.backend.resetCounts();
		}
		gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
		const pixels = readbackWebGL2(gl, width, height);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.deleteFramebuffer(framebuffer);
		gl.deleteRenderbuffer(color);
		failIfLost(gl);
		return { width, height, pixels, frame: list.frame, ...refusedSince(gl), digests };
	}

	simulateLoss(): void {
		simulateContextLoss(this.gl);
	}

	keepOffered(done: AbortSignal): void {
		void contextLoss(this.canvas, done);
	}

	giveUp(): void {
		releaseContext(this.gl);
	}

	confirmLoss(): Promise<string | undefined> {
		// A WebGL2 context loss is heard through its events, not a failed call's error.
		return Promise.resolve(undefined);
	}

	finished(): Promise<boolean> {
		return contextFinished(this.gl, this.hold.over);
	}

	drawBlank(): void {
		clearWebGL2Canvas(this.gl);
	}

	destroy(options?: { keepForRecovery?: boolean }): void {
		if (!this.hold.over.aborted) this.timer?.destroy();
		this.backend.destroy();
		this.hold.end();
		if (!options?.keepForRecovery) releaseContext(this.gl);
	}
}
