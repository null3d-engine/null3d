// Messages between the page and the engine's workers.

import type { InspectReply } from '../debug/channel';
import type { DebugStartOptions } from '../debug/debug';
import type { StatsRequest } from '../debug/stats-options';
import type { ErrorCode } from '../errors/fixes';
import { messageOf } from '../errors/message';
import type { PipelineList } from '../gpu/early-builds';
import { receiveMissingVariants } from '../gpu/variants';
import type { PowerPreference } from '../page/capabilities';
import type { EngineCapabilities } from '../page/engine';
import type { HoldScript, HoldScriptResult } from '../page/hold';
import type { CoreDevice } from '../page/limits';
import type { SketchAddresses } from '../page/start-files';
import type { GlTimingMode } from '../page/switches';
import type { QualityPreset } from '../quality/presets';
import type { FramePacing } from '../render/loop';
import type { GpuErrorKind } from '../render/loss';
import type { DrawingPreload, Tier } from '../render/renderer';
import { awaitLater } from '../shared/await-later';
import { type Build, loadGlue, type StartedCore, startCore } from '../shared/core';
import type { GpuState, LossFacts } from '../shared/gpu-state';
import type { ReplayProgram, ReplayResult } from '../shared/recording';
import type { TextureProgressCurrent } from '../shared/texture-progress';
import type { WAKE } from '../shared/wake';
import type { WgslUpdate } from '../shared/wgsl-updates';
import type { QualityStart, QualityUpdate } from '../sketch/quality';
import type { SceneSwapStage } from '../sketch/runner';

export interface CoreHandoff {
	build: Build;
	module: WebAssembly.Module;
	/** The shared memory of the threaded build; absent for the single-threaded build. */
	memory?: WebAssembly.Memory;
	control: ArrayBufferLike;
	/** Per-frame timing records, which every thread writes and the page reads. */
	metrics: ArrayBufferLike;
	/** The device the engine draws with, as the core and the renderer use it. */
	device: CoreDevice;
	/**
	 * True when the threads wake each other with messages, where the browser lacks
	 * `Atomics.waitAsync` or ?wake=message acts that out.
	 */
	wakeByMessage: boolean;
}

/** Starts the engine core in a worker from what the page handed it. */
export function startWorkerCore(
	handoff: CoreHandoff,
	step: (name: string) => void,
): Promise<StartedCore> {
	return startCore(handoff.build, handoff.module, handoff.memory, step);
}

/** A frame read back from the GPU: its pixels as RGBA8 rows, top row first. */
export interface CapturedFrame {
	width: number;
	height: number;
	pixels: Uint8Array;
	/**
	 * The sketch frame that the capture drew, as the frame numbers the sketch posts. A capture can
	 * hold a frame recorded before a scene change, so a page that measures frames reads this number
	 * rather than the latest one it saw.
	 */
	frame: number;
	/** In a development build, the errors of the calls that WebGL2 refused since the last capture. */
	refused?: string;
	/** The digests of the lists that the thread that draws replayed, under ?digest=on. */
	digests?: string[];
	/**
	 * The brightest color channel, where 1 is white, of a canvas that shows light brighter than
	 * white. The pixels hold such light as white.
	 */
	brightest?: number;
}

/** A captured frame as an image file, with what the capture found, as a `CapturedFrame` holds it. */
export interface CapturedImage extends Pick<CapturedFrame, 'refused'> {
	image: Blob;
}

/** What the thread that draws needs: its canvas, the GPU path and how it paces its frames. */
export interface RendererSetup extends FramePacing {
	canvas: OffscreenCanvas;
	tier: Tier;
	forceCompat: boolean;
	powerPreference?: PowerPreference;
	/** Hold mode: the thread runs no frame loop, and draws the held frame once, when a capture asks. */
	hold?: boolean;
	/** How ?gl-timing asks the WebGL2 path to time each WebGL call for a benchmark page. */
	glTiming?: GlTimingMode;
	/** `every` for ?gpu-samples, which times every drawn frame rather than one in eleven. */
	gpuSamples?: 'every' | 'turns';
	/** True when the ?digest= test switch asks for the digests of the drawn lists. */
	digests?: boolean;
	/** The features whose shader files load before the first frame, as `createEngine` lists them. */
	preload?: readonly string[];
	/**
	 * True when the page records the permutation words that its pipelines ask for, as a build of a
	 * narrowed shader set lists, through the `?permutations=record` switch.
	 */
	recordPermutations?: boolean;
	/**
	 * The steps of each ray of the sky's volumetric cloud tier at the page's start: above 0, the
	 * thread that draws loads the tier's shaders with the first generator that it runs.
	 */
	cloudSteps?: number;
	/**
	 * The pipeline list of the first frame of the sketch's last start, whose pipelines the thread
	 * starts to build at once (`gpu/early-builds.ts`).
	 */
	earlyBuilds?: PipelineList;
	/**
	 * True when the page stores pipeline lists: the thread sends the list of its first frame's
	 * pipelines once that frame has drawn.
	 */
	keepBuilds?: boolean;
}

export type SketchWorkerInit = CoreHandoff &
	SketchAddresses & {
		type: 'init';
		/** The start data that the page passed, as JSON text, which the sketch reads as `ctx.data`. */
		data?: string;
		/**
		 * The key names, in the order of the numbers that the page gives keys in the input ring. The
		 * page hands them over, so the sketch worker's file needs no copy.
		 */
		keyCodes: readonly string[];
		/** Job workers that serve the sketch's job system. */
		jobWorkers: number;
		/** The GPU path the engine chose, and what it offers, for the sketch's `engine.capabilities`. */
		capabilities: EngineCapabilities;
		/**
		 * Present in low-latency mode, where the sketch worker also draws. A worker that kept the canvas
		 * of an engine that stopped gets no canvas: it draws on the one it kept.
		 */
		renderer?: DrawingWorkerSetup;
		/** Hold mode's sketch time in seconds, which the sketch worker steps the sketch to after setup. */
		hold?: number;
		/** A timed script that hold mode performs as it steps the sketch. */
		holdScript?: HoldScript;
		/** A recording whose frames the sketch runs, one per frame, with the input that it read. */
		replay?: ReplayProgram;
		/** True when the page records the session's frames and input, for a bug report. */
		record?: boolean;
		/** The debug view and switches that the page's address and options ask for from the start. */
		debug?: DebugStartOptions;
		/** The quality preset and settings that the page chose. */
		quality: QualityStart;
		/** The highest target frame rate, as the sketch runner's options give it. */
		maxTargetFps: number;
		/** True when the page asked for the development probe of the two-step pass. */
		twoStepProbe: boolean;
		/**
		 * True when a frame with a texture upload pending may run its resource commands without drawing,
		 * from the page's ?load-frames= switch; undefined for the engine to keep it on.
		 */
		loadFrames?: boolean;
		/** The port that texture images go through to the thread that draws, when that is another. */
		imagePort?: MessagePort;
		/** One port to each job worker, by index, for the on-demand loader's tasks. */
		taskPorts: MessagePort[];
		/** Each engine thread's name and the roles it runs, for `debug.frameStats`. */
		threads: [string, number[]][];
	};

/** The setup of a worker that draws, whose canvas is absent when it kept one from an engine before. */
export type DrawingWorkerSetup = Omit<RendererSetup, 'canvas'> & { canvas?: OffscreenCanvas };

export type RenderWorkerInit = CoreHandoff &
	DrawingWorkerSetup & {
		type: 'init';
		/** The port that texture images come through from the sketch worker. */
		imagePort: MessagePort;
	};

export type JobWorkerInit = CoreHandoff & {
	type: 'init';
	index: number;
	/** The port that the on-demand loader sends this worker its tasks through. */
	taskPort: MessagePort;
};

/**
 * A request any worker that owns a renderer takes: a capture, which it answers with the frame's
 * pixels, or with a PNG file of the frame when `image` is true; a simulated loss; the page's entry
 * into the browser's back/forward cache, when `cached` is true, which gives the GPU back, and its
 * return from it, which takes a new device; a stop, which it answers once it has destroyed its GPU
 * objects and its device; or a park after the stop, which lets go of the engine's core and keeps
 * the canvas for the next engine.
 */
export type RendererRequest =
	| { type: 'capture'; id: number; image?: boolean }
	| { type: 'lose-gpu' }
	| { type: 'page-cache'; cached: boolean }
	| { type: 'stop-drawing' }
	| { type: 'park' }
	/** Gives the permutation words that the drawing thread's pipelines asked for while it recorded. */
	| { type: 'stop-recording' };

/**
 * Sent to the worker that draws as soon as the probe has chosen the GPU path, before the core
 * arrives: start the downloads of that path's renderers, of the device's shaders and of the
 * features that the start preloads, and on WebGPU the request for the device.
 */
export type ShaderPreload = DrawingPreload & {
	type: 'load-shaders';
	/** The chosen GPU path's start files of the drawing thread, which download together. */
	startFiles?: readonly string[];
};

export type WorkerReply =
	| {
			type: 'ready';
			role: 'sketch' | 'render' | 'job';
			index?: number;
			threaded: boolean;
			/** The version of the worker's own script, which every worker reports. */
			scriptVersion?: string;
			/** The core's version, from a worker that runs a copy of the core. */
			version?: string;
			tier?: Tier;
	  }
	/**
	 * The drawing thread's answer to a recording's stop: the permutation words that its pipelines
	 * asked for. A thread that does not draw never answers.
	 */
	| { type: 'recorded'; role: 'sketch' | 'render'; permutations: number[] }
	/**
	 * The sketch thread asks the page for a port to the glTF worker that it parses models in. The
	 * page starts that worker and ends it, so it belongs to a thread that outlives the engine.
	 */
	| { type: 'gltf-worker' }
	/**
	 * The sketch thread asks the page for a port to the panorama worker that reads its HDR files
	 * and images of pixels. The page starts that worker and ends it, so it belongs to a thread that
	 * outlives the engine.
	 */
	| { type: 'panorama-worker' }
	/**
	 * The sketch thread asks the page for a port to the task worker that runs its tasks where no
	 * job worker takes them. The page starts that worker and ends it, so it belongs to a thread
	 * that outlives the engine.
	 */
	| { type: 'task-worker' }
	/**
	 * A permutation word that the drawing thread's pipelines reached while it recorded, sent as it
	 * arrives so a live page streams its growing set to the tool that records it.
	 */
	| { type: 'recorded-word'; role: 'sketch' | 'render'; word: number }
	/**
	 * An object pipeline whose shader variant the loaded set lacks. Its draws draw nothing, and the
	 * page publishes the word for a production build's check.
	 */
	| {
			type: 'missing-word';
			role: 'sketch' | 'render';
			pipeline: string;
			word: number;
			joints: boolean;
	  }
	/**
	 * A pipeline or pass whose shader file failed to load. The engine draws without it, and the
	 * page warns once.
	 */
	| { type: 'unavailable-shader'; role: 'sketch' | 'render'; pipeline: string; reason: string }
	/**
	 * In a development build, a permutation word that the drawing thread's pipelines found for the
	 * first time, which the page hands to the dev server to compare with the project's shader list.
	 */
	| { type: 'permutation'; word: number }
	| { type: 'error'; role: 'sketch' | 'render' | 'job'; message: string }
	/**
	 * A thread's loop failed after the start, such as the sketch's frame loop, the render loop or a
	 * job worker's part in the job system. The page reports it as E1404.
	 */
	| { type: 'fault'; role: 'sketch' | 'render' | 'job'; index?: number; message: string }
	/**
	 * The GPU of the thread that draws ran out of memory, rejected a command, or its driver could not
	 * build a pipeline of the scene's objects; the engine draws on.
	 */
	| { type: 'gpu-error'; role: 'sketch' | 'render'; kind: GpuErrorKind; message: string }
	/** A job worker left the job system after the engine stopped, so it no longer blocks. */
	| { type: 'stopped'; role: 'job'; index: number }
	/** The worker that draws stopped drawing, and destroyed its GPU objects and its device. */
	| { type: 'stopped'; role: 'sketch' | 'render' }
	/**
	 * A step of a worker's start, sent as the worker finishes it. The page ignores these; a test
	 * that gets no reply from a worker reads them to learn which step never finished.
	 */
	| { type: 'progress'; role: 'sketch' | 'render' | 'job'; step: string }
	/** The pipeline list of the pipelines that the first frame built, which the page stores. */
	| { type: 'pipeline-list'; list: PipelineList }
	/** The browser took the GPU away from the worker that draws, which stopped drawing. */
	| { type: 'lost'; role: 'sketch' | 'render'; reason: string; facts: LossFacts }
	/** The GPU went away from the worker that draws, or that worker drew its first frame after that. */
	| { type: 'gpu-change'; state: GpuState }
	| { type: 'sketch-message'; name: string; data: unknown }
	/**
	 * An error that the sketch's own code threw in a frame, once for each distinct message. The
	 * engine keeps drawing; the page reports it through `onSketchError`.
	 */
	| { type: 'sketch-error'; message: string }
	/** The error that stops the frames now, each time that it changes, which a failed capture names. */
	| { type: 'frame-stopped'; message: string }
	/**
	 * The quality preset and settings after a change, for the settings that the page applies, with
	 * the calibration's result once it has run.
	 */
	| { type: 'quality'; update: QualityUpdate }
	/** The sketch asked to show or hide the stats overlay, which the page draws. */
	| { type: 'stats'; show: StatsRequest }
	/**
	 * The sketch's pixel probe asks the page to read the point's pixel of the next frame, which the
	 * page answers with `probe-pixel-reply`.
	 */
	| { type: 'probe-pixel'; id: number; x: number; y: number }
	/**
	 * The table and slot in the label tables of a label's id, and the slot's generation, or a slot of
	 * -1 once the id has none.
	 */
	| { type: 'label'; id: string; table: number; slot: number; generation: number }
	/** The sketch worker asks the page to start job workers up to `count`, as its parallel work grew. */
	| { type: 'jobs-wanted'; count: number }
	/** What a timed script's steps gave, after the sketch worker performed them in a hold. */
	| { type: 'hold-script'; result: HoldScriptResult }
	/** What a replay gave, after the sketch worker ran the recording's frames. */
	| { type: 'replay-done'; result: ReplayResult }
	/** The recording of the session so far, which the page saves as a file. */
	| { type: 'recording'; bytes: Uint8Array }
	/**
	 * How many of a residency group's texture loads finished decoding or failed, or have reached
	 * the GPU, out of the loads that started. The counts move as loads start and finish, coalesced
	 * to a few messages a second. The other figures give the stage's speed, estimate, texel bytes,
	 * the group's share of done work, and the item it waits for.
	 */
	| {
			type: 'asset-progress';
			group: string;
			phase: 'decode' | 'upload';
			done: number;
			total: number;
			perSecond?: number;
			etaSeconds?: number;
			texelBytesDone?: number;
			texelBytesTotal?: number;
			fraction?: number;
			current?: TextureProgressCurrent;
	  }
	/**
	 * Every texture of the setup holds its texels on the GPU, so the scene's materials are complete.
	 * A start with no texture reports it as soon as the setup has returned.
	 */
	| { type: 'textures-resident' }
	/** The scene is built, without waiting for the calibration. */
	| { type: 'built' }
	| { type: 'settled' }
	/** Work that the sketch named failed before the scene settled, for the reason in `detail`. */
	| { type: 'work-failed'; detail: string }
	/** The settled signal fails, with the first failure of the scene's settling that came before. */
	| { type: 'settled-failed' }
	/**
	 * How far the calibration of a first run is, in ms, and the preset that it tests. `waits` marks
	 * one that waits for the scene to settle, and tests nothing yet.
	 */
	| { type: 'calibrating'; done: number; total: number; preset: QualityPreset; waits?: boolean }
	/** Every texture of one residency group holds its texels on the GPU. */
	| { type: 'resident'; group: string }
	/** A load or a texture first named a residency group, which takes `id` from 0. */
	| { type: 'group-named'; group: string; id: number }
	/** The groups whose loads run, with bit `n` for group `n`. */
	| { type: 'group-loads'; loading: number }
	/** Every texture of one residency group holds its full chain on the GPU. */
	| { type: 'resident-full'; group: string }
	/**
	 * A texture stayed waiting to upload while every frame failed for engine memory. The engine keeps
	 * running, so the uploads resume when memory frees. The page reports the error and fails its
	 * textures-ready signal with it.
	 */
	| { type: 'texture-stall'; message: string; code?: ErrorCode }
	/**
	 * A scene swap's stage: the new sketch module loading before the old scene goes, the old scene
	 * being freed, the new setup running, or the new scene's first frame drawing.
	 */
	| { type: 'swap-stage'; id: number; stage: 'prepare' | SceneSwapStage }
	/** The new scene's first frame has drawn with its pipelines, so the swap is done. */
	| { type: 'swap-done'; id: number }
	/** The swap failed; the message holds the error, and the old scene may be gone. */
	| { type: 'swap-error'; id: number; message: string; code?: ErrorCode }
	/** The page cancelled the swap before the old scene was freed, so the old scene stays. */
	| { type: 'swap-cancelled'; id: number }
	/** The answer to a development build's inspection call: its value, or why it failed. */
	| ({ type: 'inspect-reply'; id: number } & InspectReply)
	/** The answers to a capture, with the capture's own id: captures end in any order. */
	| ({ type: 'captured'; id: number } & CapturedFrame)
	| ({ type: 'captured-image'; id: number } & CapturedImage)
	| { type: 'capture-failed'; id: number; message: string };

/**
 * A message that the page posts to the sketch with `engine.postToSketch`, a video's frames among
 * them: its name and its data. An array, not an object: the sketch worker receives a copy of each
 * message, and V8 gives a copied object a hidden class that it holds only weakly. A full garbage
 * collection with no such object alive frees the class and discards the optimized code that read
 * it, so the handler would compile again after every collection while a video plays. V8 holds an
 * array's hidden class for the life of the page.
 */
export type SketchPost = [kind: 'post', name: string, data: unknown];

export type SketchWorkerMessage =
	| SketchWorkerInit
	/** Sent before the core in low-latency mode, where the sketch worker draws: load the renderer. */
	| { type: 'load-renderer' }
	/**
	 * Sent as the worker starts, for a live sketch: import the sketch module at `url` now, while the
	 * core downloads, and start the files that its options list, whose addresses resolve against
	 * `pageUrl`. Hold mode, a replay and a recording send none, since their sketch module loads only
	 * after the runner has seeded the thread's random numbers.
	 */
	| { type: 'load-sketch'; url: string; pageUrl: string }
	| ShaderPreload
	| RendererRequest
	| SketchPost
	/** A development build's inspection call, which the worker answers with `inspect-reply`. */
	| { type: 'inspect'; id: number; call: string; args?: unknown }
	/**
	 * The page's answer to the sketch's pixel probe: the point's red, green, blue and alpha bytes,
	 * or why the page could not read them.
	 */
	| {
			type: 'probe-pixel-reply';
			id: number;
			pixel?: [number, number, number, number];
			message?: string;
	  }
	/** Asks the sketch worker to save the recording of the session so far. */
	| { type: 'save-recording' }
	/** Hot updates of the project's WGSL on the dev server, for the sketch's custom materials. */
	| { type: 'wgsl'; updates: readonly WgslUpdate[] }
	/** The GPU went away, or the first frame after that is drawn, for the sketch's handlers. */
	| { type: 'gpu-change'; state: GpuState }
	/**
	 * The page starts the glTF worker that parses models off the sketch's frames, and hands this
	 * thread a port to it through `gltf-port`. That worker belongs to the page, which outlives the
	 * engine: a worker that a worker starts can leave its parent attached when both stop together.
	 */
	| { type: 'gltf-port'; port: MessagePort }
	/** The page's glTF worker did not start, so the loads that wait for a parse fail. */
	| { type: 'gltf-failed'; message: string }
	/**
	 * The page starts the panorama worker that reads HDR files and images of pixels off the
	 * sketch's frames, and hands this thread a port to it through `panorama-port`. That worker
	 * belongs to the page, which outlives the engine: a worker that a worker starts can leave its
	 * parent attached when both stop together.
	 */
	| { type: 'panorama-port'; port: MessagePort }
	/** The page's panorama worker did not start, so the loads that wait for a read fail. */
	| { type: 'panorama-failed'; message: string }
	/**
	 * The page starts the task worker that runs the thread's tasks where no job worker takes them,
	 * and hands this thread a port to it through `task-port`. That worker belongs to the page,
	 * which outlives the engine.
	 */
	| { type: 'task-port'; port: MessagePort }
	/** The page's task worker did not start, so the tasks that wait fail. */
	| { type: 'task-failed'; message: string }
	/**
	 * The job workers that started, by index, which the on-demand loader sends its tasks to. A
	 * worker whose script or its core did not load is absent, and takes no task.
	 */
	| { type: 'job-workers'; running: readonly number[] }
	/** Ends the sketch worker's waits, where the threads wake each other with messages. */
	| typeof WAKE
	/**
	 * Replaces the scene of the running engine with the one that the sketch module at `url` sets up.
	 * The worker loads the module while the old scene runs, then frees the old scene and runs the
	 * new setup over the same core. `data` is the new start data as JSON text.
	 */
	| { type: 'swap'; id: number; url: string; data?: string }
	/** Cancels a swap that has not freed the old scene yet, which then stays. */
	| { type: 'swap-cancel'; id: number };

/** Sends a reply from a worker to the page, moving the `transfer` objects instead of copying them. */
export function replyToPage(message: WorkerReply, transfer: Transferable[] = []): void {
	postMessage(message, { transfer });
}

/** Tells the page of each pipeline whose variant the loaded shader set lacks, from the worker `role`. */
export function relayMissingVariants(role: 'sketch' | 'render'): void {
	receiveMissingVariants((pipeline, word, joints) =>
		replyToPage({ type: 'missing-word', role, pipeline, word, joints }),
	);
}

/** Sends the page the pipeline list of the first frame, which the page stores for the next start. */
export function sendPipelineList(list: PipelineList): void {
	replyToPage({ type: 'pipeline-list', list });
}

/**
 * Sends the page the answer to its capture `id`: the captured frame, as pixels or as an image file,
 * once `capture` resolves, or the reason it failed.
 */
export async function replyWithCapture(
	id: number,
	capture: Promise<CapturedFrame | CapturedImage>,
): Promise<void> {
	try {
		const captured = await capture;
		if ('image' in captured) replyToPage({ type: 'captured-image', id, ...captured });
		else replyToPage({ type: 'captured', id, ...captured }, [captured.pixels.buffer]);
	} catch (e) {
		replyToPage({ type: 'capture-failed', id, message: messageOf(e) });
	}
}

/** Returns a function that reports each step of a worker's start to the page as it finishes. */
export function startSteps(role: 'sketch' | 'render' | 'job'): (step: string) => void {
	return (step) => replyToPage({ type: 'progress', role, step });
}

/**
 * Starts a worker on the first run of its entry file in the thread: reports the first step, and
 * handles the page's messages with `handle`. Safari runs a module worker's entry file again when
 * another file imports it (WebKit bug 324459). A production build's files that a worker loads later
 * import the entry file for the code they share with it. A later run starts nothing, so the handler
 * of the first run keeps the worker's state.
 */
export function startWorker<Message>(
	role: 'sketch' | 'render' | 'job',
	step: (name: string) => void,
	handle: (event: MessageEvent<Message>) => unknown,
): void {
	const started = Symbol.for(`null3d.${role}WorkerStarted`);
	const thread = globalThis as { [started]?: true };
	if (thread[started]) return;
	thread[started] = true;
	// Workers run only the threaded build. The page starts them before the core has compiled, so
	// each that runs a copy of the core imports the core's loader now, and finds it ready when the
	// core arrives. The render worker reads the shared memory without a copy of the core.
	if (role !== 'render') void awaitLater(loadGlue('threaded'));
	step('loaded');
	self.onmessage = handle;
}
