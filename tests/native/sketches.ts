// Runs sketches of the examples on the engine's own TypeScript, with no page and no GPU, so that a
// recording holds the calls that a real scene makes, in their real order.

import { join } from 'node:path';
import * as C from '../../packages/engine/src/generated/core';
import {
	FORMAT_RG11B10_UFLOAT,
	FORMAT_RGBA16_FLOAT,
} from '../../packages/engine/src/generated/gpu';
import type { EngineCapabilities } from '../../packages/engine/src/page/engine';
import type { CoreDevice } from '../../packages/engine/src/page/limits';
import { presetSettings } from '../../packages/engine/src/quality/presets';
import { controlViews, createControlBuffer, Slot } from '../../packages/engine/src/shared/control';
import { createMetricsBuffer, Role } from '../../packages/engine/src/shared/metrics';
import type { SketchDefinition } from '../../packages/engine/src/sketch/define-sketch';
import { SketchRunner } from '../../packages/engine/src/sketch/runner';
import type { Recorder } from './recorder';

const CANVAS = { width: 1280, height: 720 };

/** The time between two frames, in milliseconds. */
const FRAME_MS = 1000 / 60;

/** The output of each anti-aliasing mode for a device that writes the scene in `sceneColor`. */
function outputs(sceneColor: number, effectsSceneColor: number): CoreDevice['outputs'] {
	const mode = (antialias: number) => ({
		sceneColor,
		sceneColorTruncates: false,
		antialias,
		effectsSceneColor,
		effectsSceneColorTruncates: false,
		effectsAntialias: antialias,
	});
	return {
		none: mode(C.ANTIALIAS_NONE),
		fxaa: mode(C.ANTIALIAS_FXAA),
		msaa: mode(C.ANTIALIAS_MSAA),
	};
}

/** A device on WebGL2, which culls on the CPU. */
const WEBGL2: CoreDevice = {
	webgl2: true,
	softwareRenderer: false,
	storageBindingBytes: 0,
	capabilities: C.CAPABILITY_MULTI_DRAW | C.CAPABILITY_FLOAT16_TARGETS,
	maxTextureSize: 4096,
	sharedUploads: false,
	multiDraw: true,
	depth: 'reversed',
	parallelCompile: true,
	freshShaders: false,
	sceneColor: FORMAT_RG11B10_UFLOAT,
	sceneColorTruncates: false,
	antialias: 2,
	effectsSceneColor: FORMAT_RG11B10_UFLOAT,
	effectsSceneColorTruncates: false,
	effectsAntialias: 2,
	occlusionTargets: true,
	motionTargets: [true, true],
	transparent: false,
	shaderBits: 0,
	cellCulling: true,
	joinEffects: true,
	depthPrepass: false,
	prepassColor: 0,
	skinning: 1,
	indexInstances: false,
	shadowDepthBits: 16,
	largeWorld: false,
	leaveOut: [],
	expectedObjects: 0,
	gpuOcclusion: false,
	directDraws: false,
	derivedCache: false,
	occlusionBuffer: 0,
	occlusionCheck: true,
	recordsShaders: false,
	outputs: outputs(FORMAT_RG11B10_UFLOAT, FORMAT_RG11B10_UFLOAT),
};

/** A device on WebGPU, which culls in compute passes. */
const WEBGPU: CoreDevice = {
	...WEBGL2,
	webgl2: false,
	storageBindingBytes: 256 << 20,
	capabilities: C.CAPABILITY_TRANSIENT_ATTACHMENTS,
	multiDraw: false,
	sceneColor: FORMAT_RGBA16_FLOAT,
	effectsSceneColor: FORMAT_RGBA16_FLOAT,
	depthPrepass: true,
	shadowDepthBits: 32,
	gpuOcclusion: true,
	outputs: outputs(FORMAT_RGBA16_FLOAT, FORMAT_RGBA16_FLOAT),
};

/** The devices that each sketch runs on, by name. */
export const DEVICES: Readonly<Record<string, CoreDevice>> = {
	webgl2: WEBGL2,
	webgpu: WEBGPU,
	'webgpu direct': { ...WEBGPU, directDraws: true, gpuOcclusion: false, largeWorld: true },
};

function capabilities(device: CoreDevice): EngineCapabilities {
	return {
		tier: device.webgl2 ? 'webgl2' : 'webgpu',
		threaded: false,
		features: [],
		limits: {},
		hdr: true,
		sceneColorRounding: null,
		halfPrecision: false,
		maxInstances: C.LIMIT_PORTABLE_MAX_SOURCES,
		maxMaterials: 1024,
		maxCanvasSize: 4096,
		depth: 'reversed',
		directDraws: device.directDraws,
		drawPath: device.webgl2 ? 'webgl2' : 'webgpu',
	} as EngineCapabilities;
}

/** Runs `frames` frames of the example `name` on `device`, over the recorder's core. */
export async function runExample(
	recorder: Recorder,
	memory: WebAssembly.Memory,
	name: string,
	device: CoreDevice,
	frames: number,
): Promise<void> {
	const control = controlViews(createControlBuffer(false));
	Atomics.store(control.slots, Slot.CanvasWidth, CANVAS.width);
	Atomics.store(control.slots, Slot.CanvasHeight, CANVAS.height);
	control.slotFloats[Slot.CanvasCssWidth] = CANVAS.width;
	control.slotFloats[Slot.CanvasCssHeight] = CANVAS.height;
	control.slotFloats[Slot.PixelRatio] = 1;
	Atomics.store(control.slots, Slot.ResizeSerial, 1);
	const errors: string[] = [];
	const address = join(import.meta.dir, '../../examples', name, 'sketch.ts');
	const runner = new SketchRunner(
		(type, data) => {
			if (type.includes('error')) errors.push(JSON.stringify(data));
		},
		createMetricsBuffer(false, 0),
		{
			glue: recorder.glue,
			memory,
			control,
			keyCodes: [],
			jobWorkers: 0,
			device,
			capabilities: capabilities(device),
			quality: {
				preset: 'high',
				settings: presetSettings('high'),
				options: {},
				highest: 'ultra',
			},
			applyQuality: () => {},
			sendImage: (id) => {
				Atomics.store(control.slots, Slot.ImagesArrived, id);
				Atomics.notify(control.slots, Slot.ImagesArrived);
			},
			sendShader: () => {},
			sendBuilds: () => {},
			sendPreload: () => {},
			onAskBuilds: () => {},
			pageUrl: 'http://localhost/',
			sketchUrl: `http://localhost/${name}/sketch.ts`,
			maxTargetFps: 60,
			threads: [['sketch-worker', [Role.Sketch, Role.Render]]],
			showStats: () => {},
			twoStepProbe: false,
			wantJobs: () => 0,
			sendLabelSlot: () => {},
			reportSketchError: (message) => errors.push(message),
		},
	);
	const sketch = (await import(address)) as { default: SketchDefinition };
	await runner.setup(sketch.default);
	for (let k = 1; k <= frames; k++) {
		const frame = runner.step(k * FRAME_MS);
		// The thread that draws has no work here, so each frame's pipelines are ready at once.
		Atomics.store(control.slots, Slot.PipelinesBuilt, frame);
	}
	if (errors.length > 0) throw new Error(`${name}: ${errors.join('; ')}`);
}
