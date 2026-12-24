// The renderers of the WebGPU path. A thread downloads this file only when it draws with WebGPU, so
// a page that draws with WebGL2 never downloads the WebGPU backend.

import { SKINNING_FULL, SKINNING_SKIP_ONLY } from '../generated/core';
import { PASS_ROLE_BACKGROUND } from '../generated/gpu';
import { clearWebGPUCanvas } from '../gpu/canvas-release';
import { QueueCompletion } from '../gpu/completion';
import type { DeviceShaderSet } from '../gpu/device-shaders';
import { captureWebGPU } from '../gpu/readback';
import { WebGPUBackend } from '../gpu/webgpu/backend';
import { deviceFinished } from '../gpu/webgpu/finished';
import { FirstPass } from '../gpu/webgpu/first-pass';
import { GpuTimer, setSampleEvery } from '../gpu/webgpu/gpu-timer';
import { RenderPassSetup, submitOne } from '../gpu/webgpu/reusable';
import { frameLoadsOnly } from '../shared/control';
import { DEV } from '../shared/dev';
import type { ImageTable } from '../shared/images';
import { Counter, type FrameRecorder, Phase } from '../shared/metrics';
import {
	DeviceLossState,
	deviceLoss,
	type GpuErrorReport,
	GpuErrorWatch,
	refusalText,
} from './loss';
import {
	type FrameInput,
	linearToSrgb,
	type PipelineLists,
	type RenderCanvas,
	type Renderer,
	type RendererOptions,
	type Tier,
} from './renderer';
import { FrameReplay, figuresUncounted, recordCounts } from './scene-renderer';

/**
 * The renderer on a WebGPU device: the scene's renderer for a thread that draws a scene with
 * `shaders`, else one that clears to each frame's background.
 */
export function webgpuRenderer(
	gpu: { tier: Tier; device: GPUDevice },
	canvas: RenderCanvas,
	options: RendererOptions,
	shaders: DeviceShaderSet | undefined,
): Renderer {
	const { scene, metrics } = options;
	if (options.gpuSamples === 'every') setSampleEvery(1);
	if (!scene || !shaders)
		return new WebGPURenderer(gpu.tier, gpu.device, canvas, metrics, options.gpuError);
	return new WebGPUSceneRenderer(
		gpu.tier,
		gpu.device,
		canvas,
		scene.memory,
		scene.control,
		metrics,
		options.imageTable,
		shaders,
		options.device.transparent,
		options.device.skinning,
		options,
		options.gpuError,
	);
}

/** Submits an empty command buffer: work that asks the GPU for nothing, to time its report. */
function submitEmpty(device: GPUDevice): void {
	submitOne(device.queue, device.createCommandEncoder().finish());
}

/** Times an empty command buffer, from its submit to the queue's report that it finished. */
export async function timeEmpty(device: GPUDevice): Promise<number | undefined> {
	const at = performance.now();
	try {
		submitEmpty(device);
		await device.queue.onSubmittedWorkDone();
		return performance.now() - at;
	} catch {
		return undefined;
	}
}

class WebGPURenderer implements Renderer {
	readonly transparent = false;
	private readonly context: GPUCanvasContext;
	private readonly format: GPUTextureFormat;
	private readonly timer: GpuTimer | undefined;
	private readonly pass = new RenderPassSetup();
	/** The clear color as the pass setup reads it, opaque. */
	private readonly clearColor = Float32Array.of(0, 0, 0, 1);
	readonly completions: QueueCompletion | undefined;
	private simulated = false;
	private readonly lossState: DeviceLossState;
	readonly lost: Promise<string>;
	readonly errors: GpuErrorWatch;

	constructor(
		readonly tier: Tier,
		private readonly device: GPUDevice,
		readonly canvas: RenderCanvas,
		metrics: ArrayBufferLike | undefined,
		gpuError?: GpuErrorReport,
	) {
		this.lossState = new DeviceLossState(device);
		this.lost = deviceLoss(device, () => this.simulated);
		this.errors = new GpuErrorWatch(device, gpuError);
		const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
		if (!context) throw new Error('the canvas has no WebGPU context');
		this.context = context;
		this.format = navigator.gpu.getPreferredCanvasFormat();
		this.context.configure({ device, format: this.format, alphaMode: 'opaque' });
		this.timer = metrics && GpuTimer.create(device, metrics);
		this.completions = metrics && new QueueCompletion(device.queue, metrics);
		void this.completions?.measureReport(() => submitEmpty(device));
	}

	resize(width: number, height: number): void {
		this.canvas.width = Math.max(1, width);
		this.canvas.height = Math.max(1, height);
	}

	private clear(view: GPUTextureView, background: FrameInput['background']): void {
		const encoder = this.device.createCommandEncoder();
		this.timer?.markStart(encoder);
		const pass = this.pass;
		const color = this.clearColor;
		color[0] = linearToSrgb(background[0]);
		color[1] = linearToSrgb(background[1]);
		color[2] = linearToSrgb(background[2]);
		pass.setColor(view, undefined, true, true, color, 0);
		pass.setTimestampWrites(this.timer?.passWrites(true, PASS_ROLE_BACKGROUND));
		encoder.beginRenderPass(pass.descriptor).end();
		this.timer?.endFrame();
		submitOne(this.device.queue, encoder.finish());
		this.timer?.afterSubmit();
	}

	prepare(): boolean {
		return true;
	}

	readonly building = false;
	/** A renderer without a scene builds no pipeline of its own. */
	readonly firstFramePipelines = 0;

	drawFrame(input: FrameInput, record: FrameRecorder): void {
		const start = performance.now();
		this.timer?.beginFrame(input.frame);
		this.clear(this.context.getCurrentTexture().createView(), input.background);
		this.completions?.afterSubmit(input.frame);
		record.addPhase(Phase.Replay, performance.now() - start);
	}

	async capture(input: FrameInput): Promise<{
		width: number;
		height: number;
		pixels: Uint8Array;
		frame: number;
	}> {
		const { width, height } = this.canvas;
		const pixels = await captureWebGPU(this.device, width, height, 'rgba8unorm', (texture) =>
			this.clear(texture.createView(), input.background),
		);
		return { width, height, pixels, frame: input.frame };
	}

	simulateLoss(): void {
		this.simulated = true;
		this.device.destroy();
	}

	confirmLoss(error: unknown): Promise<string | undefined> {
		return this.lossState.confirm(error);
	}

	finished(): Promise<boolean> {
		return deviceFinished(this.device);
	}

	drawBlank(): void {
		clearWebGPUCanvas(this.device, this.context);
	}

	destroy(): void {
		this.errors.stop();
		this.timer?.destroy();
		this.context.unconfigure();
		this.device.destroy();
	}
}

class WebGPUSceneRenderer implements Renderer {
	private readonly backend: WebGPUBackend;
	private readonly context: GPUCanvasContext;
	private readonly format: GPUTextureFormat;
	private readonly frames: FrameReplay;
	/** The control block's slots, where a load-only frame's mark is. */
	private readonly slots: Int32Array;
	/** The pass that the device draws before its first frame. */
	private readonly firstPass: FirstPass;
	readonly completions: QueueCompletion | undefined;
	private simulated = false;
	/**
	 * True once a frame has had a reader of the frame figures: the reader of the GPU-culled draws'
	 * counts then loads, so a page that never shows them never downloads it.
	 */
	private culledLoading = false;
	private destroyed = false;
	private readonly lossState: DeviceLossState;
	readonly lost: Promise<string>;
	readonly errors: GpuErrorWatch;

	/**
	 * A transparent canvas composites with premultiplied alpha; any other ignores alpha.
	 * `skinning` is the core's code of the skinning mode, which picks the shaders that a preload
	 * of skinning prepares and the skinning pass's directions. `gpuError` hears the first WebGPU
	 * error of each kind that no error scope caught.
	 */
	constructor(
		readonly tier: Tier,
		private readonly device: GPUDevice,
		readonly canvas: RenderCanvas,
		memory: WebAssembly.Memory,
		control: ArrayBufferLike,
		metrics: ArrayBufferLike | undefined,
		images: ImageTable | undefined,
		shaders: DeviceShaderSet,
		readonly transparent: boolean,
		skinning: number,
		lists: PipelineLists,
		gpuError?: GpuErrorReport,
	) {
		this.lossState = new DeviceLossState(device);
		this.lost = deviceLoss(device, () => this.simulated);
		this.errors = new GpuErrorWatch(device, gpuError);
		this.slots = new Int32Array(control);
		this.firstPass = new FirstPass(device);
		const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
		if (!context) throw new Error('the canvas has no WebGPU context');
		this.context = context;
		this.format = navigator.gpu.getPreferredCanvasFormat();
		context.configure({
			device,
			format: this.format,
			alphaMode: transparent ? 'premultiplied' : 'opaque',
		});
		this.backend = new WebGPUBackend(
			device,
			context,
			this.format,
			shaders.shaders,
			undefined,
			images,
			lists.device?.leaveOut,
		);
		this.backend.moreShaders = shaders;
		this.backend.refused = (message, shader) =>
			this.errors.hear(shader ? 'shader' : 'pipeline', message);
		// The skinning pass writes 32-bit float directions in the modes that measure 8-bit ones.
		if (skinning === SKINNING_FULL || skinning === SKINNING_SKIP_ONLY)
			this.backend.skinWithFloatDirections();
		shaders.onPreloaded((features, module) => this.backend.precompile(features, module));
		this.backend.timer = metrics && GpuTimer.create(device, metrics, this.backend.gpuMemory);
		this.completions = metrics && new QueueCompletion(device.queue, metrics);
		void this.completions?.measureReport(() => submitEmpty(device));
		this.frames = new FrameReplay(this.backend, memory, control, lists, () => this.finished());
	}

	/** The frame's draw list resizes the canvas, in the frame built for the new size. */
	resize(): void {}

	/** A frame draws once its pipelines and the device's first pass are built. */
	prepare(frame: number): boolean {
		return this.frames.prepare(frame) && this.firstPass.ready;
	}

	get firstFramePipelines(): number {
		return this.frames.firstFramePipelines;
	}

	get building(): boolean {
		return this.backend.building;
	}

	timeIdleWork(): Promise<number | undefined> {
		return timeEmpty(this.device);
	}

	/**
	 * Draws a frame, and records what the backend did since the last draw: the frame's work, and
	 * the pipelines that started to build for it.
	 */
	drawFrame(input: FrameInput, record: FrameRecorder, hidden = false): void {
		const start = performance.now();
		const { backend } = this;
		backend.timer?.beginFrame(input.frame);
		const figures = record.figures;
		// A development build reads the culling shader's dropped copies on a page that draws a draw
		// the GPU culls, so a copy it drops warns with no stats card. A page that draws none has no
		// count to read, and fetches no part for one.
		if ((figures || DEV) && backend.culledDrawn && !this.culledLoading) this.loadCulledCounts();
		backend.culled?.beginFrame(figures || DEV);
		// The device's first pass still draws. A load-only frame creates and uploads its resources
		// but runs none of its draws, dispatches or bundles.
		this.firstPass.draw();
		const loadsOnly = frameLoadsOnly(this.slots, input.frame);
		if (hidden && loadsOnly) this.replayHidden(input.frame);
		else this.frames.replay(input.frame, !loadsOnly);
		this.completions?.afterSubmit(input.frame);
		record.addPhase(Phase.Replay, performance.now() - start);
		const culled = backend.culled;
		// A frame that culls on the CPU draws each group of objects directly, with the count that it
		// found, so it knows its figures at once. Only a frame whose draws the GPU culls leaves them
		// out, and only until their counts come back.
		const uncounted = figuresUncounted(figures, backend.culledDrawn, culled?.known ?? false);
		if (culled?.known) {
			backend.counts.triangles += culled.triangles;
			backend.counts.instances += culled.instances;
		}
		record.count(Counter.UncountedFigures, uncounted ? 1 : 0);
		recordCounts(record, backend, this.frames);
	}

	/**
	 * Replays a load-only frame with its draws into an offscreen stand-in for the canvas, of the
	 * canvas's size and format, which goes once the GPU has the frame's work.
	 */
	private replayHidden(frame: number): void {
		const { width, height } = this.canvas;
		const texture = this.device.createTexture({
			size: [width, height],
			format: this.format,
			usage: GPUTextureUsage.RENDER_ATTACHMENT,
		});
		this.backend.canvasTarget = texture;
		try {
			this.frames.replay(frame, true, true);
		} finally {
			this.backend.endCapture();
			texture.destroy();
		}
	}

	private loadCulledCounts(): void {
		this.culledLoading = true;
		import('../gpu/webgpu/culled-counts').then(({ CulledCounts }) => {
			if (!this.destroyed)
				this.backend.culled = new CulledCounts(this.device, this.backend.gpuMemory);
		}, console.warn);
	}

	/**
	 * Replays the frame taken last into an offscreen copy of the canvas, once every pipeline is
	 * built, and reads its pixels back.
	 */
	async capture(): Promise<{
		width: number;
		height: number;
		pixels: Uint8Array;
		frame: number;
	}> {
		const list = await this.frames.builtTaken();
		await this.firstPass.built;
		this.firstPass.draw();
		const { width, height } = this.canvas;
		const pixels = await captureWebGPU(this.device, width, height, this.format, (texture) => {
			this.backend.canvasTarget = texture;
			this.backend.redraws = true;
			try {
				this.frames.replayForCapture(list);
			} finally {
				this.backend.endCapture();
				this.backend.resetCounts();
			}
		});
		return { width, height, pixels, frame: list.frame };
	}

	simulateLoss(): void {
		this.simulated = true;
		this.device.destroy();
	}

	confirmLoss(error: unknown): Promise<string | undefined> {
		return this.lossState.confirm(error);
	}

	finished(): Promise<boolean> {
		return deviceFinished(this.device);
	}

	drawBlank(): void {
		clearWebGPUCanvas(this.device, this.context);
	}

	destroy(): void {
		this.destroyed = true;
		this.frames.abandon();
		this.errors.stop();
		this.backend.timer?.destroy();
		this.backend.culled?.destroy();
		this.backend.destroy();
		this.context.unconfigure();
		this.device.destroy();
	}
}
