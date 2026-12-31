import { describe, expect, test } from 'bun:test';
import { parseGpuCheckArgs } from '../gpu-check';
import { type Comparison, comparisonSwitches } from './compare';
import {
	GPU_CHECK_PRESETS,
	GPU_CHECK_ROWS,
	GPU_CHECK_SCENES,
	gpuCheckPasses,
	gpuCheckResult,
	gpuCheckSwitches,
	type RowComparison,
} from './gpu-check';

test('the check and its split by pass draw both builds with four samples at each preset', () => {
	for (const preset of GPU_CHECK_PRESETS) {
		const switches = gpuCheckSwitches(preset);
		expect(new URLSearchParams(switches).get('aa')).toBe('msaa');
		// The comparison adds no mode of its own, such as that of the preset.
		expect(comparisonSwitches('s4', switches)).toEqual(['governor=off']);
	}
});

test('the check runs each preset with four samples, and S4 at High in the mode that High ships', () => {
	expect(GPU_CHECK_ROWS.map(({ name, scenes }) => [name, ...scenes])).toEqual([
		['medium', 's4', 's6'],
		['high', 's4', 's6'],
		['high as shipped', 's4'],
	]);
	expect(GPU_CHECK_ROWS.map(({ switches }) => comparisonSwitches('s4', switches))).toEqual([
		['governor=off'],
		['governor=off'],
		// The switch names the mode, so a baseline whose High draws another does the same work.
		['aa=fxaa', 'governor=off'],
	]);
});

/** A GPU time comparison of one page, with each build's median and the comparison's result. */
function gpu(
	scene: string,
	baselineMs: number,
	newMs: number,
	result: Comparison['result'] = 'same',
	expected: Comparison['expected'] = null,
): Comparison {
	const values = (median: number) => ({ runs: 3, median, min: median, max: median });
	return {
		scene,
		kind: 'null3d-webgpu',
		measure: 'gpu-time',
		baseline: values(baselineMs),
		new: values(newMs),
		rounds: 3,
		change: newMs / baselineMs - 1,
		noise: 0,
		deltaMs: newMs - baselineMs,
		allowedMs: 0.3,
		result,
		expected,
	};
}

const preset = (
	name: string,
	comparisons: Comparison[],
	measurementChanges: string[] = [],
	scenes: RowComparison['scenes'] = GPU_CHECK_SCENES,
): RowComparison => ({ name, scenes, comparisons, measurementChanges });

describe('the GPU check', () => {
	test('passes, and gives each page its GPU times in the trailer line', () => {
		const result = gpuCheckResult(
			[
				preset('medium', [gpu('s4', 1.86, 1.9), gpu('s6', 3.82, 3.93)]),
				preset('high', [gpu('s4', 1.82, 1.8), gpu('s6', 6.17, 6.3)]),
			],
			'061177262..a0a7c1777',
		);
		expect(result.status).toBe('passed');
		expect(result.line).toBe(
			'GPU-Checked: 061177262..a0a7c1777 passed: s4 medium 1.86 to 1.90 ms (+2.2%, same, noise 0.0%); s6 medium 3.82 to 3.93 ms (+2.9%, same, noise 0.0%); s4 high 1.82 to 1.80 ms (-1.1%, same, noise 0.0%); s6 high 6.17 to 6.30 ms (+2.1%, same, noise 0.0%)',
		);
		expect(gpuCheckPasses(result)).toBe(true);
	});

	test('says whether each page is the same, faster or slower, and its noise', () => {
		const same = gpu('s4', 2, 2.02, 'same');
		same.noise = 0.01;
		const faster = gpu('s6', 4, 3.8, 'faster');
		faster.noise = 0.005;
		const result = gpuCheckResult(
			[preset('medium', [same, faster]), preset('high', [gpu('s4', 2, 2), gpu('s6', 4, 4)])],
			'a..b',
		);
		expect(result.line).toContain('s4 medium 2.00 to 2.02 ms (+1.0%, same, noise 1.0%)');
		expect(result.line).toContain('s6 medium 4.00 to 3.80 ms (-5.0%, faster, noise 0.5%)');
	});

	test('judges a row by its own scenes, and names the row in the line', () => {
		const shipped = (comparisons: Comparison[]) =>
			gpuCheckResult([preset('high as shipped', comparisons, [], ['s4'])], 'a..b');
		const passed = shipped([gpu('s4', 1.8, 1.82)]);
		expect(passed.status).toBe('passed');
		expect(passed.line).toBe(
			'GPU-Checked: a..b passed: s4 high as shipped 1.80 to 1.82 ms (+1.1%, same, noise 0.0%)',
		);
		expect(shipped([gpu('s4', 1.8, 3, 'slower')]).status).toBe('failed');
		expect(shipped([]).line).toEndWith('from both builds on s4 high as shipped');
	});

	test("fails on a page whose GPU time is slower than the rule allows, as #389's map switch was", () => {
		const result = gpuCheckResult(
			[
				preset('medium', [gpu('s4', 1.9, 30.8, 'slower'), gpu('s6', 3.8, 28.4, 'slower')]),
				preset('high', [gpu('s4', 1.8, 40, 'slower'), gpu('s6', 6.2, 32.5, 'slower')]),
			],
			'a..b',
		);
		expect(result.status).toBe('failed');
		expect(result.line).toContain('s4 medium 1.90 to 30.80 ms (+1521.1%, slower, noise 0.0%)');
		expect(gpuCheckPasses(result)).toBe(false);
	});

	test('passes a slower page that a Bench-Expected trailer names', () => {
		const expected = { selectors: [], reason: 'a second shadow pass', line: 'Bench-Expected: x' };
		const result = gpuCheckResult(
			[
				preset('medium', [gpu('s4', 2, 3, 'slower', expected), gpu('s6', 4, 4)]),
				preset('high', [gpu('s4', 2, 2), gpu('s6', 4, 4)]),
			],
			'a..b',
		);
		expect(result.status).toBe('passed');
		expect(result.line).toContain(
			's4 medium 2.00 to 3.00 ms (+50.0%, slower, expected, noise 0.0%)',
		);
	});

	test('is not measured where a page has too few rounds with GPU time from both builds', () => {
		// CI's Mac machine, or any browser without a GPU timer, gives no GPU time.
		const result = gpuCheckResult(
			[preset('medium', [gpu('s4', 2, 2)]), preset('high', [])],
			'a..b',
		);
		expect(result.status).toBe('not measured');
		expect(result.line).toBe(
			'GPU-Checked: a..b not measured: s4 medium 2.00 to 2.00 ms (+0.0%, same, noise 0.0%); too few rounds with GPU time from both builds on s6 medium, s4 high, s6 high',
		);
		expect(gpuCheckPasses(result)).toBe(false);
	});

	test('is not judged when the benchmark pages changed between the commits', () => {
		const result = gpuCheckResult(
			[
				preset('medium', [gpu('s4', 2, 4, 'slower'), gpu('s6', 4, 4)], ['the pages changed']),
				preset('high', [gpu('s4', 2, 2), gpu('s6', 4, 4)], ['the pages changed']),
			],
			'a..b',
		);
		expect(result.status).toBe('not judged');
		expect(result.line).toEndWith('; the benchmark pages changed between the commits');
		expect(gpuCheckPasses(result)).toBe(true);
	});
});

describe("the GPU check's options", () => {
	test('take both steps by default, or the one step named', () => {
		expect(parseGpuCheckArgs([]).steps).toBe('both');
		expect(parseGpuCheckArgs(['--prepare']).steps).toBe('prepare');
		expect(parseGpuCheckArgs(['--measure']).steps).toBe('measure');
		expect(parseGpuCheckArgs(['--prepare', '--measure']).steps).toBe('both');
	});

	test('refuse an empty base and too few rounds', () => {
		expect(() => parseGpuCheckArgs(['--base', ''])).toThrow('--base');
		expect(() => parseGpuCheckArgs(['--runs', '1'])).toThrow('--runs');
	});
});
