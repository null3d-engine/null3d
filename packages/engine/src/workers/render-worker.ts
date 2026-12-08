// The render worker: owns the canvas and every GPU object, runs no sketch code, and draws only inside
// its own requestAnimationFrame callback. It reads the draw lists and the scene straight from the
// shared memory, so it runs no copy of the engine's core. The canvas cannot go back to the page once
// it is here, so when the engine stops, the worker keeps it: it frees its GPU device and lets go of
// the engine's memory, and the next engine on the same canvas starts it again with its own.

import { DEV } from '../errors/checks';
import { messageOf } from '../errors/message';
import {
	receiveMissingVariants,
	receiveUnavailableShaders,
	recordPermutations,
	reportPermutations,
	stopRecordingPermutations,
} from '../gpu/variants';
import { captureFrame, captureImage, startDrawing, startEarly } from '../render/draw';
import type { EarlyStart } from '../render/renderer';
import { controlViews } from '../shared/control';
import { VERSION } from '../shared/version';
import { setWakeByMessage } from '../shared/wake';
import { DrawingHost } from './drawing-host';
import {
	type RendererRequest,
	type RenderWorkerInit,
	replyToPage,
	replyWithCapture,
	type ShaderPreload,
	sendPipelineList,
	startSteps,
	startWorker,
} from './protocol';

let host = new DrawingHost();
let controlSlots: Int32Array | undefined;
/** The canvas that the first engine moved here, which every later engine draws on. */
let canvas: OffscreenCanvas | undefined;
/** The running engine's image port, which a park lets go of. */
let imagePort: MessagePort | undefined;
/** What the worker started for the next engine's renderer, until that engine's setup arrives. */
let early: EarlyStart | undefined;

/** Destroys the device of an early start that no renderer took. */
function releaseEarly(): void {
	early?.release();
	early = undefined;
}

const step = startSteps('render');

startWorker(
	'render',
	step,
	async (event: MessageEvent<RenderWorkerInit | ShaderPreload | RendererRequest>) => {
		const message = event.data;
		if (message.type === 'load-shaders') {
			releaseEarly();
			early = startEarly(message);
		} else if (message.type === 'init') {
			const started = early;
			early = undefined;
			try {
				canvas = message.canvas ?? canvas;
				if (!canvas) throw new Error('the page gave the render worker no canvas');
				// A recording starts here, before the scene's draws ask for their pipelines, and the
				// page stops it once the held frame has drawn them. Each word reaches the page as it
				// arrives, so a live page streams its growing set to the tool that records it.
				if (message.recordPermutations)
					recordPermutations((word) =>
						replyToPage({ type: 'recorded-word', role: 'render', word }),
					);
				receiveMissingVariants((pipeline, word) =>
					replyToPage({ type: 'missing-word', role: 'render', pipeline, word }),
				);
				receiveUnavailableShaders((pipeline, reason) =>
					replyToPage({ type: 'unavailable-shader', role: 'render', pipeline, reason }),
				);
				if (DEV) reportPermutations((word) => replyToPage({ type: 'permutation', word }));
				host = new DrawingHost();
				imagePort = message.imagePort;
				controlSlots = controlViews(message.control).slots;
				setWakeByMessage(message.wakeByMessage);
				const drawing = await host.start(
					startDrawing({
						...message,
						canvas,
						early: started,
						scene: message.memory && { memory: message.memory, control: message.control },
						fail: (reason) => replyToPage({ type: 'lost', role: 'render', reason }),
						fault: (error) =>
							replyToPage({ type: 'fault', role: 'render', message: messageOf(error) }),
						gpuError: (kind, text) =>
							replyToPage({ type: 'gpu-error', role: 'render', kind, message: text }),
						listBuilds: message.keepBuilds ? sendPipelineList : undefined,
					}),
				);
				if (!drawing) return;
				replyToPage({
					type: 'ready',
					role: 'render',
					threaded: message.build === 'threaded',
					scriptVersion: VERSION,
					tier: drawing.renderer.tier,
				});
			} catch (e) {
				started?.release();
				await host.release();
				replyToPage({
					type: 'error',
					role: 'render',
					message: messageOf(e),
				});
			}
		} else if (message.type === 'capture' && host.drawing && controlSlots) {
			const capture = message.image ? captureImage : captureFrame;
			await replyWithCapture(capture(host.drawing, controlSlots));
		} else if (message.type === 'stop-recording') {
			replyToPage({ type: 'recorded', role: 'render', permutations: stopRecordingPermutations() });
		} else if (message.type === 'lose-gpu') {
			host.drawing?.simulateLoss();
		} else if (message.type === 'page-cache') {
			if (message.cached) host.drawing?.enterPageCache();
			else await host.drawing?.leavePageCache();
		} else if (message.type === 'stop-drawing') {
			console.log(
				`GRIDDBG render heard stop at ${Math.round(performance.timeOrigin + performance.now())} (epoch ms)`,
			);
			releaseEarly();
			await host.stop('render');
			console.log(
				`GRIDDBG render answered stop at ${Math.round(performance.timeOrigin + performance.now())} (epoch ms)`,
			);
		} else if (message.type === 'park') {
			releaseEarly();
			imagePort?.close();
			imagePort = undefined;
			controlSlots = undefined;
		}
	},
);
