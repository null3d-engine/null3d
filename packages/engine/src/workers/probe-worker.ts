// A short-lived worker that tests what a dedicated worker can do: the worker frame timer, WebGL2 in
// an OffscreenCanvas, and WebGPU with a canvas context. The render worker depends on all three. It
// also measures the device's two draw paths on an Apple GPU in WebKit, so the engine can draw the
// faster one there (D-174).

import { messageOf } from '../errors/message';
import { type DrawPathReason, probeDrawPath } from '../gpu/webgpu/draw-path-probe';
import { needsOwnArguments } from '../gpu/webgpu/indirect-arguments';
import { probeSceneColorRounding } from '../gpu/webgpu/scene-color-rounding';
import { probeTransientAttachments } from '../gpu/webgpu/transient';
import { createOffscreenCanvas } from '../host/services/canvas2d';
import { userAgent as hostUserAgent } from '../host/services/device';
import { preferredCanvasFormat, webgpu } from '../host/services/gpu';
import { setWorkerMessageHandler, workerPostMessage } from '../host/services/messaging';
import { frameClockAvailable } from '../host/services/timers';
import type { PowerPreference } from '../page/capabilities';

/**
 * What a dedicated worker can do, in `CapabilityReport.worker`. A render worker needs the frame
 * timer and an offscreen canvas for its GPU path.
 *
 * @category api/engine
 */
export interface WorkerProbe {
	/** True when workers have `requestAnimationFrame`. */
	requestAnimationFrame: boolean;
	/** True when a worker can draw with WebGL2 into an `OffscreenCanvas`. */
	offscreenWebGL2: boolean;
	/** True when a worker can draw with WebGPU into an `OffscreenCanvas`. */
	offscreenWebGPU: boolean;
	/**
	 * True when the device is an Apple GPU in WebKit and draws a bucket faster with direct draws
	 * than with the engine's indirect draws, measured on the worker's own device at start.
	 */
	directDraws: boolean;
	/** Why the worker chose that draw path, or why it did not measure. */
	drawPath: DrawPathReason;
	/**
	 * How the device writes the packed small float scene color: `'toward-zero'` where it truncates,
	 * or `'nearest'`. Null where the format cannot be drawn into, or the probe could not tell.
	 */
	sceneColorRounding: 'toward-zero' | 'nearest' | null;
	/** True when the worker's device accepts the transient attachment usage. */
	transientAttachments: boolean;
	/** Why the WebGPU check failed, when it threw. The WebGL2 check's answer still holds. */
	webgpuError?: string;
}

/**
 * What the probe worker posts: `loaded` as soon as its script runs, then its answer. The page waits
 * for the script without a time limit, so a slow download never reads as a worker that cannot draw.
 */
export type ProbeMessage = 'loaded' | WorkerProbe;

/** What the page sends the probe worker: the power preference that picks the GPU to test. */
export interface ProbeRequest {
	powerPreference?: PowerPreference;
}

const post = (message: ProbeMessage) => workerPostMessage(message);

/**
 * Tests the worker's GPU paths on the GPU that `powerPreference` picks, the one that the engine will
 * draw with.
 */
async function probe(powerPreference: PowerPreference | undefined): Promise<WorkerProbe> {
	const result: WorkerProbe = {
		requestAnimationFrame: frameClockAvailable(),
		offscreenWebGL2: false,
		offscreenWebGPU: false,
		directDraws: false,
		drawPath: 'no-probe',
		sceneColorRounding: null,
		transientAttachments: false,
	};
	// The adapter request runs while the WebGL2 test, which blocks this thread, does.
	const adapterRequest = (async () =>
		webgpu()?.requestAdapter({ featureLevel: 'compatibility', powerPreference }))();
	try {
		const gl = createOffscreenCanvas(1, 1).getContext('webgl2', { powerPreference });
		result.offscreenWebGL2 = gl !== null;
		// A browser holds only a few WebGL contexts at once, and frees this one when it collects it.
		gl?.getExtension('WEBGL_lose_context')?.loseContext();
	} catch {
		result.offscreenWebGL2 = false;
	}
	try {
		const adapter = await adapterRequest;
		if (adapter) {
			// The small scene color's probe draws into the packed format, which a device offers
			// only when it names the feature.
			const small = adapter.features.has('rg11b10ufloat-renderable' as GPUFeatureName);
			const device = await adapter.requestDevice(
				small ? { requiredFeatures: ['rg11b10ufloat-renderable' as GPUFeatureName] } : {},
			);
			result.transientAttachments = await probeTransientAttachments(device);
			const context = createOffscreenCanvas(1, 1).getContext('webgpu');
			if (context) {
				context.configure({ device, format: preferredCanvasFormat() });
				result.offscreenWebGPU = true;
				const userAgent = hostUserAgent();
				const choice = await probeDrawPath(
					device,
					adapter.info,
					userAgent,
					needsOwnArguments(userAgent),
				);
				result.directDraws = choice.directDraws;
				result.drawPath = choice.reason;
				result.sceneColorRounding = await probeSceneColorRounding(device);
			}
			device.destroy();
		}
	} catch (e) {
		result.webgpuError = messageOf(e);
	}
	return result;
}

post('loaded');
setWorkerMessageHandler(({ data }: MessageEvent<ProbeRequest>) => {
	setWorkerMessageHandler(null);
	probe(data.powerPreference).then(post);
});
