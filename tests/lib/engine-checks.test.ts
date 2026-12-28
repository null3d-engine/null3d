// The engine checks' frame-rate rule: a real GPU's results keep the frame-rate checks, and a
// software GPU's leave them out, as the GPU sets the pace there.
import { describe, expect, it } from 'bun:test';
import {
	drewOnSoftwareGpu,
	ENGINE_MODES,
	type EngineResult,
	engineProblems,
} from './engine-checks.ts';

const SWIFTSHADER =
	'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)';
const MAC_GPU = 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Max, Unspecified Version)';

const spread = (median: number, count: number) => ({ median, count, mean: median });

/** A result of one second, at a median frame interval of `intervalMs`, from the GPU that `renderer` names. */
function slowResult(renderer: string | null, intervalMs: number): EngineResult {
	const frames = Math.floor(1000 / intervalMs);
	return {
		mode: { ...ENGINE_MODES[0], jobWorkers: 2 },
		capabilities: { tier: 'webgl2', threaded: true, features: [] },
		report: {
			crossOriginIsolated: true,
			atomicsWaitAsync: true,
			webgl2: { renderer },
			webgpu: { adapterInfo: null },
		},
		stats: {
			frames,
			cpuMs: spread(1, frames),
			intervalMs: spread(intervalMs, frames),
			presentedFps: 1000 / intervalMs,
			threads: {},
			gpuMs: null,
			visibleEntries: null,
			load: { firstFrameMs: 1, firstFrameDoneMs: 1, probeMs: 1, coreMs: 1 },
			memory: { wasmBytes: 1 },
			completedFps: 1,
			gpuLatencyMs: null,
			completionSignal: 'fence',
			refreshHz: null,
			mainThread: null,
		},
		count: { updates: frames, largestStep: 0 },
		stages: [],
		messages: [],
		stopMs: 0,
		seconds: 1,
	} as unknown as EngineResult;
}

/** The problems of the frame-rate checks alone. */
const paceProblems = (result: EngineResult) =>
	engineProblems(result, ENGINE_MODES[0] as (typeof ENGINE_MODES)[number], 'webgl2').filter(
		(problem) => /median frame interval|measured only|refresh rate/.test(problem),
	);

describe('the frame-rate checks of the engine page', () => {
	it('tells a software GPU from a real one by the names that the probe reports', () => {
		const report = (renderer: string | null) => slowResult(renderer, 16).report;
		expect(drewOnSoftwareGpu(report(SWIFTSHADER))).toBe(true);
		expect(drewOnSoftwareGpu(report('llvmpipe (LLVM 17.0.6, 256 bits)'))).toBe(true);
		expect(drewOnSoftwareGpu(report(MAC_GPU))).toBe(false);
		expect(drewOnSoftwareGpu(report(null))).toBe(false);
		const adapter = { vendor: 'google', architecture: 'swiftshader', device: '' };
		expect(drewOnSoftwareGpu({ ...report(null), webgpu: { adapterInfo: adapter } })).toBe(true);
	});

	it('keeps them for a real GPU, and leaves them out for a software GPU', () => {
		expect(paceProblems(slowResult(MAC_GPU, 100))).toEqual([
			'measured only 10 frames',
			'median frame interval 100 ms',
			'measured a refresh rate of null Hz',
		]);
		expect(paceProblems(slowResult(SWIFTSHADER, 100))).toEqual([]);
		expect(paceProblems(slowResult(MAC_GPU, 16))).toEqual(['measured a refresh rate of null Hz']);
	});

	it('leaves out a slow measured refresh rate only on a software GPU', () => {
		for (const pacing of [true, false]) {
			for (const renderer of [SWIFTSHADER, MAC_GPU]) {
				const result = slowResult(renderer, 100);
				result.stats.refreshHz = 12;
				const problems = engineProblems(result, ENGINE_MODES[0], 'webgl2', { pacing });
				expect(problems.filter((problem) => problem.includes('refresh rate'))).toEqual(
					renderer === SWIFTSHADER ? [] : ['measured a refresh rate of 12 Hz'],
				);
			}
		}
	});
});

describe('the start stage checks of the engine page', () => {
	/** The problems that the result's stage sequence gives. */
	const stageProblems = (stages: string[]) => {
		const result = slowResult(MAC_GPU, 16);
		result.stages = stages;
		return engineProblems(result, ENGINE_MODES[0], 'webgl2').filter((problem) =>
			problem.startsWith('the start reported the stages'),
		);
	};

	it('accepts the optional stages among the start stages, and after them', () => {
		expect(stageProblems(['core-download', 'core', 'sketch', 'first-frame'])).toEqual([]);
		expect(
			stageProblems(['core-download', 'core', 'texture-decode', 'sketch', 'first-frame']),
		).toEqual([]);
		expect(
			stageProblems([
				'core-download',
				'core',
				'texture-decode',
				'sketch',
				'first-frame',
				'texture-upload',
			]),
		).toEqual([]);
		expect(
			stageProblems(['core-download', 'memory-wait', 'core', 'sketch', 'first-frame']),
		).toEqual([]);
		expect(
			stageProblems(['core-download', 'core', 'pipelines', 'sketch', 'first-frame', 'pipelines']),
		).toEqual([]);
	});

	it('accepts a calibration between the core and the sketch, and nowhere else', () => {
		expect(
			stageProblems([
				'core-download',
				'core',
				'pipelines',
				'calibration',
				'texture-decode',
				'sketch',
				'first-frame',
			]),
		).toEqual([]);
		// A texture group's report between two of the calibration's splits one run of reports.
		expect(
			stageProblems([
				'core-download',
				'core',
				'pipelines',
				'calibration',
				'texture-decode',
				'calibration',
				'sketch',
				'first-frame',
			]),
		).toEqual([]);
		// A report after the start's end, as from a calibration that already ended, is no such run.
		expect(
			stageProblems([
				'core-download',
				'core',
				'calibration',
				'texture-decode',
				'calibration',
				'sketch',
				'first-frame',
				'calibration',
			]).length,
		).toBe(1);
		expect(
			stageProblems([
				'core-download',
				'core',
				'calibration',
				'sketch',
				'calibration',
				'first-frame',
			]).length,
		).toBe(1);
		expect(
			stageProblems(['core-download', 'core', 'sketch', 'calibration', 'first-frame']).length,
		).toBe(1);
		expect(
			stageProblems(['calibration', 'core-download', 'core', 'sketch', 'first-frame']).length,
		).toBe(1);
	});

	it('rejects a second report of any other start stage, though an optional stage splits the two', () => {
		const repeats = [
			['core-download', 'memory-wait', 'core-download', 'core', 'sketch', 'first-frame'],
			['core-download', 'core', 'pipelines', 'core', 'sketch', 'first-frame'],
			['core-download', 'core', 'sketch', 'texture-decode', 'sketch', 'first-frame'],
			['core-download', 'core', 'sketch', 'first-frame', 'pipelines', 'first-frame'],
		];
		for (const stages of repeats)
			expect(stageProblems(stages)).toEqual([`the start reported the stages ${stages.join(', ')}`]);
	});

	it('rejects a start stage that is missing, out of order or unknown', () => {
		expect(stageProblems(['core-download', 'core', 'first-frame']).length).toBe(1);
		expect(stageProblems(['core', 'core-download', 'sketch', 'first-frame']).length).toBe(1);
		expect(stageProblems(['core-download', 'core', 'sketch', 'texture-upload']).length).toBe(1);
		expect(stageProblems(['core-download', 'core', 'sketch', 'warm-up', 'first-frame'])).toEqual([
			'the start reported the stages core-download, core, sketch, warm-up, first-frame',
		]);
	});

	it('rejects an optional stage where the engine cannot report it', () => {
		expect(
			stageProblems(['texture-decode', 'core-download', 'core', 'sketch', 'first-frame']).length,
		).toBe(1);
		expect(
			stageProblems(['core-download', 'core', 'sketch', 'first-frame', 'memory-wait']).length,
		).toBe(1);
		expect(
			stageProblems(['core-download', 'pipelines', 'core', 'sketch', 'first-frame']).length,
		).toBe(1);
	});
});

describe('the engine stop check', () => {
	const stopProblems = (result: EngineResult) =>
		engineProblems(result, ENGINE_MODES[0], 'webgl2', { pacing: false }).filter((problem) =>
			problem.includes('ms to stop'),
		);

	it('accepts a clean stop within the engine timeout and fails one that reached it', () => {
		const result = slowResult(SWIFTSHADER, 16);
		result.stopMs = 1_943;
		expect(stopProblems(result)).toEqual([]);
		result.stopMs = 2_000;
		expect(stopProblems(result)).toEqual([
			'the engine took 2000 ms to stop: a job worker did not leave the job system',
		]);
	});
});
