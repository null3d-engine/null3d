// The sketch worker: runs the sketch's code and the engine core. In pipelined mode it computes frame
// N+1 while the render worker draws frame N, and waits for the render worker's signal without
// blocking, so its event loop stays alive for promises and messages. In low-latency mode it
// also owns the canvas and draws each frame itself; only then does it load the renderer. A live
// sketch's module loads as soon as the page names it, while the core downloads, so the module's own
// imports and its top-level code do not wait for the core. When the engine stops, the sketch's
// onDestroy runs here. A worker that drew keeps the canvas, which cannot go back to the page: it
// frees its GPU device and lets go of the engine's core, and the next engine on the same canvas
// starts it again.

import { DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import { messageOf } from '../errors/message';
import {
	receiveMissingVariants,
	receiveUnavailableShaders,
	recordPermutations,
	reportPermutations,
	stopRecordingPermutations,
} from '../gpu/variants';
import { prefetchStartFiles } from '../page/start-files';
import { type DrawModule, loadDrawModule, preloadDrawing } from '../render/load-draw';
import type { EarlyStart, Tier } from '../render/renderer';
import type { GltfWorkerHost } from '../scene/gltf';
import type { PanoramaWorkerHost } from '../scene/panorama';
import { awaitLater } from '../shared/await-later';
import { controlViews } from '../shared/control';
import type { CoreGlue } from '../shared/core';
import type { GpuState } from '../shared/gpu-state';
import { hostHelperWorkers } from '../shared/helper-workers';
import { drawingSenders, ImageTable } from '../shared/images';
import {
	clearJobTasks,
	hearJobWorkers,
	type JobTaskHost,
	jobAsker,
	setJobTasks,
} from '../shared/task-host';
import type { TaskWorkerHost } from '../shared/tasks';
import { SETUP_STARTED, type TextureProgressFigures } from '../shared/texture-progress';
import { type EarlyAddons, hearAddonsEarly, onAddonChecked, VERSION } from '../shared/version';
import { setWakeByMessage, wakeWaiters } from '../shared/wake';
import { loadSketch, type SketchDefinition } from '../sketch/define-sketch';
import {
	type ListedFiles,
	runPipelined,
	type SceneSwapStage,
	SketchRunner,
	startListedFiles,
} from '../sketch/runner';
import { DrawingHost } from './drawing-host';
import {
	replyToPage,
	replyWithCapture,
	type SketchWorkerMessage,
	sendPipelineList,
	startSteps,
	startWorker,
	startWorkerCore,
} from './protocol';

let runner: SketchRunner | undefined;
/** The renderer, which this worker loads only in low-latency mode, where it draws. */
let drawLoad: Promise<DrawModule> | undefined;
let draw: DrawModule | undefined;
/** What the worker started for its renderer in low-latency mode, until the renderer takes it. */
let early: Promise<EarlyStart | undefined> | undefined;
let host = new DrawingHost();
let controlSlots: Int32Array | undefined;
/** The GPU's state as the page sent it last, for a runner that starts while the GPU is away. */
let gpuState: GpuState = 'ready';
/** The canvas that the first engine moved here in low-latency mode, which later engines draw on. */
let canvas: OffscreenCanvas | undefined;
let core: CoreGlue | undefined;
/** The job workers' task ports that this worker's on-demand loader uses while the engine runs. */
let jobTaskHost: JobTaskHost | undefined;
/**
 * The import of a live sketch's module that started before the core arrived, with its address, and
 * the downloads of the files that its options list.
 */
let earlySketch:
	| { url: string; sketch: Promise<SketchDefinition>; listed: ListedFiles }
	| undefined;
/** In a development build, the add-ons that the sketch's module loaded before the runner existed. */
let earlyAddons: EarlyAddons | undefined;
/** The swaps that wait for the one before them, so two calls run in order. */
let swapQueue: Promise<void> = Promise.resolve();
/** The swaps that the page cancelled before they had freed the old scene. */
const swapCancelled = new Set<number>();
/**
 * The pixel probes that wait for the page's answer, by their id: the probe's resolve and reject.
 */
const probeWaiters = new Map<
	number,
	{ resolve: (pixel: [number, number, number, number]) => void; reject: (error: Error) => void }
>();
/** The id that the next pixel probe takes. */
let nextProbeId = 0;

const step = startSteps('sketch');

startWorker('sketch', step, async (event: MessageEvent<SketchWorkerMessage>) => {
	const message = event.data;
	// A post, which may come in every frame, reads no property of a copied object (`SketchPost`).
	if (Array.isArray(message)) {
		runner?.receive(message[1], message[2]);
		return;
	}
	if (message.type === 'save-recording') {
		const bytes = await runner?.saveRecording();
		if (bytes !== undefined) replyToPage({ type: 'recording', bytes }, [bytes.buffer]);
	} else if (message.type === 'load-renderer') {
		drawLoad ??= loadDrawModule();
	} else if (message.type === 'load-shaders') {
		drawLoad ??= loadDrawModule();
		releaseEarly();
		prefetchStartFiles(message.startFiles);
		early = preloadDrawing(drawLoad, message);
	} else if (message.type === 'load-sketch') {
		// A development build hears each add-on that the module loads from before its import begins,
		// and hands them to the runner once it exists.
		if (DEV) {
			endEarlyAddons();
			earlyAddons = hearAddonsEarly();
		}
		earlySketch = {
			url: message.url,
			sketch: awaitLater(loadSketch(message.url, { step })),
			listed: {},
		};
		step('sketch import started');
		// The files that the sketch lists start downloading as soon as its module has loaded.
		const { sketch, listed } = earlySketch;
		sketch.then(
			(loaded) => startListedFiles(listed, loaded, message.pageUrl),
			() => {},
		);
	} else if (message.type === 'init') {
		// The page starts and ends the helper workers that this thread's loaders ask for, so that
		// none is a child of this worker.
		hostHelperWorkers();
		// Only a live start takes the module that loaded early: hold mode, a replay and a recording
		// load it once the runner has seeded the thread's random numbers.
		const live = message.hold === undefined && message.replay === undefined && !message.record;
		const taken = live && earlySketch?.url === message.sketchUrl ? earlySketch : undefined;
		const loadedSketch = taken?.sketch;
		earlySketch = undefined;
		if (DEV && !loadedSketch) endEarlyAddons();
		try {
			// The renderer loads while the core and the sketch start, if the page did not ask for it
			// sooner.
			if (message.renderer) drawLoad ??= loadDrawModule();
			const drawModule = message.renderer && drawLoad;
			canvas = message.renderer?.canvas ?? canvas;
			if (message.renderer && !canvas) throw new Error('the page gave the sketch worker no canvas');
			host = new DrawingHost();
			const control = controlViews(message.control);
			controlSlots = control.slots;
			setWakeByMessage(message.wakeByMessage);
			const started = await startWorkerCore(message, step);
			const glue = started.glue;
			core = glue;
			// The page starts the job workers as this thread asks for them: for the loader's tasks, and
			// as the frames' parallel work grows.
			const wantJobs = jobAsker(message.jobWorkers, (count) =>
				replyToPage({ type: 'jobs-wanted', count }),
			);
			jobTaskHost = {
				ports: message.taskPorts,
				call: (index) => glue.callJobWorker(index),
				callDone: (index) => glue.jobWorkerCallDone(index),
				want: wantJobs,
			};
			setJobTasks(jobTaskHost);
			const memory = started.memory as WebAssembly.Memory;
			// Texture images and custom materials' shaders go to the thread that draws: another
			// through a port, or this one.
			const imageTable = new ImageTable();
			const senders = drawingSenders(imageTable, control.slots, message.imagePort);
			runner = new SketchRunner(
				(name, data, transfer) => replyToPage({ type: 'sketch-message', name, data }, transfer),
				message.metrics,
				{
					glue: core,
					memory,
					control,
					keyCodes: message.keyCodes,
					jobWorkers: message.jobWorkers,
					device: message.device,
					quality: message.quality,
					applyQuality: (update) => replyToPage({ type: 'quality', update }),
					capabilities: message.capabilities,
					...senders,
					pageUrl: message.pageUrl,
					sketchUrl: message.sketchUrl,
					data: message.data,
					maxTargetFps: message.maxTargetFps,
					threads: message.threads,
					twoStepProbe: message.twoStepProbe,
					loadFrames: message.loadFrames,
					showStats: (show) => replyToPage({ type: 'stats', show }),
					probePixel: (x, y) =>
						new Promise((resolve, reject) => {
							const id = ++nextProbeId;
							probeWaiters.set(id, { resolve, reject });
							replyToPage({ type: 'probe-pixel', id, x, y });
						}),
					wantJobs,
					sendLabelSlot: (id, table, slot, generation) =>
						replyToPage({ type: 'label', id, table, slot, generation }),
					textureProgress: (
						phase,
						done,
						total,
						figures: TextureProgressFigures | undefined,
						group,
					) => replyToPage({ type: 'asset-progress', group, phase, done, total, ...figures }),
					resident: (group) => replyToPage({ type: 'resident', group }),
					groupNamed: (group, id) => replyToPage({ type: 'group-named', group, id }),
					groupLoads: (loading) => replyToPage({ type: 'group-loads', loading }),
					residentFull: (group) => replyToPage({ type: 'resident-full', group }),
					texturesResident: () => replyToPage({ type: 'textures-resident' }),
					built: () => replyToPage({ type: 'built' }),
					settled: () => replyToPage({ type: 'settled' }),
					workFailed: (detail) => replyToPage({ type: 'work-failed', detail }),
					settledFailed: () => replyToPage({ type: 'settled-failed' }),
					calibrating: (done, total, preset, waits) =>
						replyToPage({ type: 'calibrating', done, total, preset, waits }),
					textureStall: (error) =>
						replyToPage({ type: 'texture-stall', message: messageOf(error), code: error.code }),
					reportSketchError: (message) => replyToPage({ type: 'sketch-error', message }),
					frameStopped: (message) => replyToPage({ type: 'frame-stopped', message }),
					listed: taken?.listed,
					// What the sketch's module loaded before the runner existed, then each later load.
					...(DEV && {
						hearAddons: (heard: (name: string) => void) => {
							const before = earlyAddons;
							earlyAddons = undefined;
							return before?.hand(heard) ?? onAddonChecked(heard);
						},
					}),
				},
				message.hold,
				message.holdScript,
				message.replay,
				message.record,
				message.debug,
			);
			// A runner that hears no add-ons leaves the early hearing to end here.
			if (DEV) endEarlyAddons();
			step('engine created');
			runner.gpuChanged(gpuState);
			// The sketch downloads while the renderer starts, unless it loaded while the core did. The
			// renderer starts before the setup, so a warm-up in the setup has a renderer to build its
			// pipelines.
			const sketch = loadedSketch ?? awaitLater(loadSketch(message.sketchUrl, { step }));
			/** The GPU path that this worker draws with, in low-latency mode. */
			let tier: Tier | undefined;
			if (message.renderer && drawModule) {
				draw = await drawModule;
				// This thread draws in low-latency mode, so a recording here lists the words that its
				// pipelines ask for. The page stops it once the held frame has drawn them, and each
				// word reaches the page as it arrives.
				if (message.renderer.recordPermutations)
					recordPermutations((word) =>
						replyToPage({ type: 'recorded-word', role: 'sketch', word }),
					);
				receiveMissingVariants((pipeline, word, joints) =>
					replyToPage({ type: 'missing-word', role: 'sketch', pipeline, word, joints }),
				);
				receiveUnavailableShaders((pipeline, reason) =>
					replyToPage({ type: 'unavailable-shader', role: 'sketch', pipeline, reason }),
				);
				if (DEV) reportPermutations((word) => replyToPage({ type: 'permutation', word }));
				step('renderer loaded');
				const started = early;
				early = undefined;
				const drawing = await host.start(
					draw.startDrawing({
						...message.renderer,
						early: await started,
						canvas: canvas as OffscreenCanvas,
						metrics: message.metrics,
						device: message.device,
						scene: { memory, control: message.control },
						control: message.control,
						sketch: runner,
						imageTable,
						fail: (reason, facts) => replyToPage({ type: 'lost', role: 'sketch', reason, facts }),
						gpuChanged: (state) => replyToPage({ type: 'gpu-change', state }),
						fault,
						gpuError: (kind, text) =>
							replyToPage({ type: 'gpu-error', role: 'sketch', kind, message: text }),
						listBuilds: message.renderer.keepBuilds ? sendPipelineList : undefined,
					}),
				);
				if (!drawing) return;
				tier = drawing.renderer.tier;
			}
			const loaded = await sketch;
			if (DEV) step(SETUP_STARTED);
			await runner.setup(loaded);
			// The page publishes this with the held frame, so it must arrive before the ready reply
			// that the page's start waits for.
			const scriptResult = runner.holdScriptResult;
			if (scriptResult !== undefined) replyToPage({ type: 'hold-script', result: scriptResult });
			// The page publishes this with the held frame, so it must arrive before the ready reply.
			const replayResult = runner.replayOutcome;
			if (replayResult !== undefined) replyToPage({ type: 'replay-done', result: replayResult });
			step(
				message.replay !== undefined
					? 'sketch loaded and replayed'
					: message.hold === undefined
						? 'sketch loaded'
						: 'sketch loaded and held',
			);
			if (!tier && message.hold === undefined && message.replay === undefined)
				void runPipelined(runner, message.control, fault);
			replyToPage({
				type: 'ready',
				role: 'sketch',
				threaded: core.isThreadedBuild(),
				scriptVersion: VERSION,
				version: core.engineVersion(),
				tier,
			});
		} catch (e) {
			if (DEV) endEarlyAddons();
			releaseEarly();
			await host.release();
			replyToPage({
				type: 'error',
				role: 'sketch',
				message: messageOf(e),
			});
		}
	} else if (message.type === 'swap') {
		swapQueue = swapQueue.then(
			() => runSwap(message),
			() => runSwap(message),
		);
	} else if (message.type === 'swap-cancel') {
		swapCancelled.add(message.id);
	} else if (message.type === 'wake') {
		wakeWaiters();
	} else if (message.type === 'job-workers') {
		// The on-demand loader sends its tasks only to the workers that run.
		if (jobTaskHost) hearJobWorkers(jobTaskHost, message.running);
	} else if (message.type === 'probe-pixel-reply') {
		const waiter = probeWaiters.get(message.id);
		if (waiter === undefined) return;
		probeWaiters.delete(message.id);
		if (message.pixel !== undefined) waiter.resolve(message.pixel);
		else waiter.reject(new Error(message.message ?? 'the page read no pixel'));
	} else if (message.type === 'gpu-change') {
		gpuState = message.state;
		runner?.gpuChanged(gpuState);
	} else if (message.type === 'wgsl') {
		runner?.updateShaders(message.updates);
	} else if (message.type === 'gltf-port') {
		gltfHost()?.port(message.port);
	} else if (message.type === 'gltf-failed') {
		gltfHost()?.failed(message.message);
	} else if (message.type === 'panorama-port') {
		panoramaHost()?.port(message.port);
	} else if (message.type === 'panorama-failed') {
		panoramaHost()?.failed(message.message);
	} else if (message.type === 'task-port') {
		taskHost()?.port(message.port);
	} else if (message.type === 'task-failed') {
		taskHost()?.failed(message.message);
	} else if (message.type === 'inspect') {
		// The inspection channel is a development build's: a release build answers that it has none.
		try {
			if (!DEV || runner?.inspect === undefined)
				throw new Error(
					'The inspector needs a development build. Run the Vite dev server, not a production build.',
				);
			replyToPage({
				type: 'inspect-reply',
				id: message.id,
				ok: true,
				result: await runner.inspect(message.call, message.args),
			});
		} catch (e) {
			replyToPage({ type: 'inspect-reply', id: message.id, ok: false, error: messageOf(e) });
		}
	} else if (message.type === 'capture' && draw && host.drawing && controlSlots) {
		const capture = message.image ? draw.captureImage : draw.captureFrame;
		await replyWithCapture(message.id, capture(host.drawing, controlSlots));
	} else if (message.type === 'stop-recording') {
		replyToPage({ type: 'recorded', role: 'sketch', permutations: stopRecordingPermutations() });
	} else if (message.type === 'lose-gpu') {
		host.drawing?.simulateLoss();
	} else if (message.type === 'page-cache') {
		if (message.cached) host.drawing?.enterPageCache();
		else await host.drawing?.leavePageCache();
	} else if (message.type === 'stop-drawing') {
		releaseEarly();
		runner?.dispose();
		runner = undefined;
		gpuState = 'ready';
		await host.stop('sketch');
	} else if (message.type === 'park') {
		releaseEarly();
		controlSlots = undefined;
		clearJobTasks(jobTaskHost);
		jobTaskHost = undefined;
		core?.releaseInstance();
		core = undefined;
	}
});

/**
 * Replaces the running engine's scene: loads the new sketch module while the old scene runs, then
 * lets the runner free the old scene and run the new setup. A module that fails, or a page that
 * cancels first, leaves the old scene. Replies describe each stage and the outcome.
 */
async function runSwap(message: { id: number; url: string; data?: string }): Promise<void> {
	const { id } = message;
	const reply = (stage: 'prepare' | SceneSwapStage) =>
		replyToPage({ type: 'swap-stage', id, stage });
	try {
		if (swapCancelled.delete(id)) {
			replyToPage({ type: 'swap-cancelled', id });
			return;
		}
		if (!runner)
			throw new EngineError(
				'E1427',
				'engine.swapScene() found no running engine. The engine stopped before the swap began.',
			);
		reply('prepare');
		const sketch = await loadSketch(message.url, { step });
		if (swapCancelled.delete(id)) {
			replyToPage({ type: 'swap-cancelled', id });
			return;
		}
		await runner.swap(sketch, message.url, message.data, { stage: reply });
		replyToPage({ type: 'swap-done', id });
	} catch (error) {
		const reported =
			error instanceof EngineError
				? error
				: new EngineError('E1405', `the new sketch did not start: ${messageOf(error)}.`);
		replyToPage({
			type: 'swap-error',
			id,
			message: messageOf(reported),
			code: reported.code,
		});
	} finally {
		swapCancelled.delete(id);
	}
}

/** Ends a development build's hearing of add-ons for a runner that did not exist yet. */
function endEarlyAddons(): void {
	earlyAddons?.stop();
	earlyAddons = undefined;
}

/** The key under which the glTF loader's module holds the way to its worker's port. */
const GLTF_HOST = Symbol.for('null3d.gltfWorkerHost');

/**
 * The way to the glTF worker's port, which the loader's module registers when it loads. The page
 * starts that worker, since it owns the thread that outlives the engine, and hands this thread the
 * port through it.
 */
function gltfHost(): { port(port: MessagePort): void; failed(message: string): void } | undefined {
	// A type-only import from the loader keeps the loader, and its worker, out of this thread's
	// start: the loader loads on the first model.
	return (globalThis as { [GLTF_HOST]?: GltfWorkerHost })[GLTF_HOST];
}

/** The key under which the panorama loader's module holds the way to its worker's port. */
const PANORAMA_HOST = Symbol.for('null3d.panoramaWorkerHost');

/**
 * The way to the panorama worker's port, which the loader's module registers when it loads. The
 * page starts that worker, since it owns the thread that outlives the engine, and hands this thread
 * the port through it.
 */
function panoramaHost(): PanoramaWorkerHost | undefined {
	// As for the glTF loader: the panorama loader loads on the first HDR file or image of pixels.
	return (globalThis as { [PANORAMA_HOST]?: PanoramaWorkerHost })[PANORAMA_HOST];
}

/** The key under which the on-demand loader's module holds the way to the task worker's port. */
const TASK_HOST = Symbol.for('null3d.taskWorkerHost');

/** The way to the task worker's port, which the loader's module registers when it loads. */
function taskHost(): TaskWorkerHost | undefined {
	return (globalThis as { [TASK_HOST]?: TaskWorkerHost })[TASK_HOST];
}

/** Destroys the device of an early start that no renderer took. */
function releaseEarly(): void {
	void early?.then((start) => start?.release());
	early = undefined;
}

/** Tells the page that the sketch's frame loop, or the drawing in low-latency mode, failed. */
function fault(error: unknown): void {
	replyToPage({ type: 'fault', role: 'sketch', message: messageOf(error) });
}
