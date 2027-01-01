// What a thread needs to draw: the renderer, the GPU layer beneath it and the frame loops. The
// render worker always draws. The page draws in single-threaded mode and with ?render=main, and the
// sketch worker in low-latency mode, so those two load this module only when they draw
// (load-draw.ts). A page then downloads the GPU layer once, for the thread that draws, and only the
// renderers of the GPU path that it draws with (renderer.ts).

import { loadDebugShaders } from '../gpu/debug-shaders';
import type { PipelineList } from '../gpu/early-builds';
import { controlViews, Slot } from '../shared/control';
import { DEV } from '../shared/dev';
import { encodeFrame } from '../shared/frame-image';
import type { GpuState, LossFacts } from '../shared/gpu-state';
import { ImageTable, loadDebugWith, receiveImages } from '../shared/images';
import { headerTimes } from '../shared/metrics';
import type { Tier } from '../shared/tier';
import type { SketchRunner } from '../sketch/runner';
import type { CapturedFrame, CapturedImage } from '../workers/protocol';
import { runDirectLoop } from './direct-loop';
import { emptySceneInput, type FramePacing, HoldLoop, type LoopFault, runRenderLoop } from './loop';
import { Drawing } from './recovery';
import {
	createRenderer,
	EarlyStart,
	type RenderCanvas,
	type Renderer,
	type RendererOptions,
} from './renderer';

export { startEarly } from './renderer';

export interface DrawingSetup extends RendererOptions, FramePacing {
	/** The canvas that this thread owns. */
	canvas: RenderCanvas;
	/**
	 * The steps of each ray of the sky's volumetric cloud tier at the page's start, above 0 when it
	 * draws. The thread loads the tier's sky-map shaders with the first generator that it runs.
	 */
	cloudSteps?: number;
	metrics: ArrayBufferLike;
	control: ArrayBufferLike;
	/**
	 * The sketch that this thread runs, which it steps before each draw. Without one, the thread
	 * draws the frames that the sketch worker publishes.
	 */
	sketch?: SketchRunner;
	/**
	 * Hold mode: the thread runs no frame loop. It draws the frame that the sketch holds once, when
	 * a capture first asks for it, and a GPU loss ends the hold instead of starting a new device.
	 */
	hold?: boolean;
	/** Hears the reason when the engine stops drawing after GPU losses, and what is known of them. */
	fail: (reason: string, facts: LossFacts) => void;
	/** Hears when the GPU went away, and when the first frame after that is on the screen. */
	gpuChanged?: (state: GpuState) => void;
	/**
	 * Hears an error that ended the frame loop. Without it the error goes on to the thread's error
	 * handler, which in a worker tells the page that the worker failed.
	 */
	fault?: LoopFault;
	/**
	 * Runs after each frame that this thread presents, once the frame's labels are in place, with the
	 * time that the frame's figure reads: the page moves its label elements there when it draws.
	 */
	presented?: (at: number) => void;
	/**
	 * The port through which the sketch thread sends texture images, when another thread runs it.
	 * Wake messages go back to the sketch thread through it.
	 */
	imagePort?: MessagePort;
}

/**
 * Starts drawing on this thread's canvas, with a new renderer after each GPU loss. The images for
 * texture uploads come through the setup's port, or into its table from the sketch that this thread
 * runs, and every renderer reads them. The first renderer takes the device that the setup's early
 * start asked for, and the start destroys that device when the renderer does not take it. A start
 * gives `listBuilds` one list of pipelines: the first renderer's, or the list of a renderer that
 * replaces a lost one before any list was given. Once a list is given, a new renderer, after a loss
 * or a return from the back/forward cache, draws the scene as it is by then and lists nothing.
 * `make` makes each renderer.
 */
export async function startDrawing(
	setup: DrawingSetup,
	make: typeof createRenderer = createRenderer,
): Promise<Drawing<Renderer>> {
	const { canvas, control, metrics, sketch, hold = false, fault, presented } = setup;
	const { slots } = controlViews(control);
	const early = setup.early ?? new EarlyStart();
	early.steps.mark('init');
	early.steps.publish(headerTimes(metrics));
	const imageTable = setup.imageTable ?? new ImageTable();
	imageTable.loadGeneratorsWith(generatorLoader(setup.tier, (setup.cloudSteps ?? 0) > 0));
	if (DEV)
		loadDebugWith(imageTable, (names) =>
			loadDebugShaders(setup.tier === 'webgl2' ? 'glsl' : 'wgsl', names),
		);
	const receiving = setup.imagePort && receiveImages(setup.imagePort, imageTable, slots);
	let listed = false;
	const listBuilds =
		setup.listBuilds &&
		((list: PipelineList) => {
			listed = true;
			setup.listBuilds?.(list);
		});
	const options = { ...setup, imageTable, early, listBuilds };
	const run = (renderer: Renderer, shown: (at: number) => void) => {
		const both = presented
			? (at: number) => {
					presented(at);
					shown(at);
				}
			: shown;
		return hold
			? new HoldLoop(slots, renderer, metrics, both)
			: sketch
				? runDirectLoop(sketch, renderer, control, metrics, setup, fault, both)
				: runRenderLoop(renderer, control, metrics, setup, setup.imagePort, fault, both);
	};
	let renderer: Renderer;
	try {
		renderer = await make(canvas, options);
	} finally {
		early.release();
	}
	// Firefox can fail to read an image that reached this thread while it made its first renderer,
	// so the sketch thread sends its images only once the renderer exists.
	receiving?.();
	const create = () => make(canvas, listed ? { ...options, listBuilds: undefined } : options);
	return new Drawing(
		renderer,
		create,
		run,
		slots,
		setup.fail,
		!hold,
		() => imageTable.clear(),
		setup.gpuChanged,
	);
}

/**
 * Loads the texture generators' code and shaders for a GPU path, as the backend of that path runs
 * them: environment maps and reflection probes' filters. A page downloads them with the first
 * generator that its sketch asks for.
 */
function generatorLoader(tier: Tier, clouds: boolean): () => Promise<unknown> {
	if (tier === 'webgl2')
		return async () => {
			const [code, environment, probes, skyClouds, panoramaClouds] = await Promise.all([
				import('../gpu/environment'),
				import('../generated/shaders-environment-glsl'),
				import('../generated/shaders-probe-glsl'),
				clouds ? import('../generated/shaders-sky-volume-env-glsl') : undefined,
				clouds ? import('../generated/shaders-sky-volume-panorama-glsl') : undefined,
			]);
			return {
				environment: code.webgl2EnvironmentGenerator(
					environment.ENVIRONMENT_SHADER.webgl2,
					undefined,
					skyClouds && panoramaClouds
						? {
								sky: skyClouds.SKY_VOLUME_ENV_SHADER.webgl2,
								panorama: panoramaClouds.SKY_VOLUME_PANORAMA_SHADER.webgl2,
							}
						: undefined,
				),
				probes: code.webgl2ProbeFilter(probes.PROBE_SHADER.webgl2),
			};
		};
	return async () => {
		const [code, environment, probes, skyClouds, panoramaClouds] = await Promise.all([
			import('../gpu/environment'),
			import('../generated/shaders-environment-wgsl'),
			import('../generated/shaders-probe-wgsl'),
			clouds ? import('../generated/shaders-sky-volume-env-wgsl') : undefined,
			clouds ? import('../generated/shaders-sky-volume-panorama-wgsl') : undefined,
		]);
		return {
			environment: code.webgpuEnvironmentGenerator(
				environment.ENVIRONMENT_SHADER.webgpu,
				undefined,
				skyClouds && panoramaClouds
					? {
							sky: skyClouds.SKY_VOLUME_ENV_SHADER.webgpu,
							panorama: panoramaClouds.SKY_VOLUME_PANORAMA_SHADER.webgpu,
						}
					: undefined,
			),
			probes: code.webgpuProbeFilter(probes.PROBE_SHADER.webgpu),
		};
	};
}

/**
 * Waits for the frame loop to take its next frame, then draws that frame again offscreen and returns
 * its pixels as RGBA8 rows, top row first. A loss of the GPU meanwhile makes it wait for the next
 * frame on the new device. In hold mode, it first draws the held frame on the
 * canvas, if it is not there yet.
 */
export async function captureFrame(
	drawing: Drawing<Renderer>,
	slots: Int32Array,
): Promise<CapturedFrame> {
	// The frame taken last names the empty renderer's background. A scene renderer ignores it: it
	// replays the frame it took last once that frame's pipelines are built, and reports that frame,
	// which the pixels belong to even when frames went on during the wait.
	return drawing.capture((renderer) =>
		renderer.capture(emptySceneInput(Atomics.load(slots, Slot.FramesTaken))),
	);
}

/**
 * Draws the next frame offscreen, as `captureFrame` does, and encodes it as a PNG file, as
 * `encodeFrame` describes.
 */
export async function captureImage(
	drawing: Drawing<Renderer>,
	slots: Int32Array,
): Promise<CapturedImage> {
	const frame = await captureFrame(drawing, slots);
	const { refused } = frame;
	const image = await encodeFrame(frame, drawing.renderer.transparent);
	return { image, ...(refused && { refused }) };
}
