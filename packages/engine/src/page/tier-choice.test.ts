import { describe, expect, it } from 'bun:test';
import type { GpuPath } from '../shared/tier';
import type { WorkerProbe } from '../workers/probe-worker';
import type { CapabilityReport, WorkerProbeFailure } from './capabilities';
import { chooseTier, noTierError, placement } from './engine';

/** A report of a browser with WebGL2 and no WebGPU, whose probe worker answered `worker`. */
function reportWith(worker: WorkerProbe | WorkerProbeFailure): CapabilityReport {
	return {
		webgpu: { compatibilityAdapter: false, coreFeaturesAndLimits: false },
		webgl2: { available: true },
		worker,
	} as unknown as CapabilityReport;
}

describe('the GPU path for a worker that draws', () => {
	it("keeps the worker's WebGL2 when its WebGPU check threw", () => {
		const report = reportWith({
			requestAnimationFrame: true,
			offscreenWebGL2: true,
			offscreenWebGPU: false,
			directDraws: false,
			drawPath: 'no-probe',
			sceneColorRounding: null,
			transientAttachments: false,
			webgpuError: 'requestDevice() failed',
		});
		expect(chooseTier(report, 'webgl2', true)).toEqual({ tier: 'webgl2', forceCompat: false });
		expect(chooseTier(report, 'auto', true)).toEqual({ tier: 'webgl2', forceCompat: false });
	});

	it('finds no path in a worker when the probe worker gave no answer, and the page still draws', () => {
		const report = reportWith({ failure: 'no-answer', error: 'no probe worker answered' });
		expect(chooseTier(report, 'webgl2', true)).toBeNull();
		expect(chooseTier(report, 'webgl2', false)).toEqual({ tier: 'webgl2', forceCompat: false });
	});
});

describe('a build that ships one GPU path', () => {
	/** A build that holds the WebGPU shaders alone, as the plugin's shaders.gpuPaths makes one. */
	const webgpuOnly = (path: GpuPath): boolean => path === 'webgpu';

	const worker = {
		requestAnimationFrame: true,
		offscreenWebGL2: true,
		offscreenWebGPU: false,
		directDraws: false,
		drawPath: 'no-probe',
		sceneColorRounding: null,
		transientAttachments: false,
		webgpuError: undefined,
	} as const;

	it('treats the path that the build does not ship as unavailable', () => {
		const report = reportWith({ ...worker });
		expect(chooseTier(report, 'webgl2', true, webgpuOnly)).toBeNull();
		expect(chooseTier(report, 'auto', true, webgpuOnly)).toBeNull();
		expect(chooseTier(report, 'webgl2', true)).toEqual({
			tier: 'webgl2',
			forceCompat: false,
		});
	});

	it('names the build, and the option that left the path out, when no tier is usable', () => {
		const report = reportWith({ ...worker });
		const error = noTierError(report, 'auto', true, webgpuOnly);
		expect(error.message).toContain('E1308');
		expect(error.message).toContain('shaders.gpuPaths');
		expect(error.message).toContain('WebGL2');
	});

	it('keeps E1301 when the build ships both paths and the browser offers neither', () => {
		const report = reportWith({ failure: 'no-answer', error: 'no probe worker answered' });
		const error = noTierError(report, 'auto', true);
		expect(error.message).toContain('E1301');
	});

	it('reports no usable graphics device when WebGPU offers no adapter and WebGL2 is absent', () => {
		const report = {
			webgpu: { available: true, compatibilityAdapter: false, coreFeaturesAndLimits: false },
			webgl2: { available: false },
			worker: { failure: 'no-answer', error: 'no probe worker answered' },
		} as unknown as CapabilityReport;
		expect(chooseTier(report, 'auto', false)).toBeNull();
		expect(chooseTier(report, 'auto', true)).toBeNull();
		expect(noTierError(report, 'auto', false).message).toStartWith(
			'E1301: no usable graphics device: WebGPU has no usable adapter, and WebGL2 is not available.',
		);
	});

	it('still names an explicit ?gpu switch when that path is unavailable', () => {
		const report = {
			webgpu: { available: true, compatibilityAdapter: false, coreFeaturesAndLimits: false },
			webgl2: { available: false },
			worker: { failure: 'no-answer', error: 'no probe worker answered' },
		} as unknown as CapabilityReport;
		expect(noTierError(report, 'webgpu', false).message).toStartWith(
			'E1301: no usable GPU path for ?gpu=webgpu in this browser.',
		);
	});

	it('keeps a real adapter on its WebGPU path', () => {
		const core = {
			webgpu: { available: true, compatibilityAdapter: true, coreFeaturesAndLimits: true },
			webgl2: { available: false },
			worker: { failure: 'no-answer', error: 'no probe worker answered' },
		} as unknown as CapabilityReport;
		expect(chooseTier(core, 'auto', false)).toEqual({ tier: 'webgpu', forceCompat: false });
		expect(chooseTier(core, 'webgpu', false)).toEqual({ tier: 'webgpu', forceCompat: false });
		const compat = {
			...core,
			webgpu: { available: true, compatibilityAdapter: true, coreFeaturesAndLimits: false },
		} as unknown as CapabilityReport;
		expect(chooseTier(compat, 'auto', false)).toEqual({
			tier: 'webgpu-compat',
			forceCompat: false,
		});
		expect(chooseTier(compat, 'webgpu', false)).toBeNull();
	});
});

describe('the native engine placement', () => {
	it('runs the single-threaded build on the page thread when native host hooks exist', () => {
		const globals = globalThis as Record<string, unknown>;
		const saved = globals.__null3dHost;
		const savedIsolated = Object.getOwnPropertyDescriptor(globals, 'crossOriginIsolated');
		const options = { canvas: {} as HTMLCanvasElement, sketch: 'https://example.com/sketch.js' };
		const switches = { threads: true, sketchThread: undefined } as unknown as Parameters<
			typeof placement
		>[1];
		try {
			globals.crossOriginIsolated = true;
			globals.__null3dHost = {};
			expect(placement(options, switches)).toEqual({ threaded: false, sketchThread: 'main' });
		} finally {
			if (saved === undefined) Reflect.deleteProperty(globals, '__null3dHost');
			else globals.__null3dHost = saved;
			if (savedIsolated === undefined) Reflect.deleteProperty(globals, 'crossOriginIsolated');
			else Object.defineProperty(globals, 'crossOriginIsolated', savedIsolated);
		}
	});
});
