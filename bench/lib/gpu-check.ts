// The GPU check: what it compares, and its result in one line. CI's benchmark job has no
// GPU timer, so a change that slows only the GPU passes it. The GPU check compares two builds' GPU
// time per frame on the pages with the most GPU work, in Chrome on a computer's own GPU. A pull
// request that changes shaders or how the engine draws records its line in a trailer, and the
// nightly comparison of main on a Mac logs it. .dev/decisions/D-109-gpu-time-guard.md
// gives the reasons.
import { GPU_CHECK_TRAILER } from '../../tools/hooks/check-gpu-ack';
import type { Comparison } from './compare';
import { type BenchScene, REFERENCE_ANTIALIAS_SWITCH } from './parity';

/** The scenes with the most GPU work: S4's textured materials and S6's city. */
export const GPU_CHECK_SCENES = ['s4', 's6'] as const;
/**
 * The page that the check runs: WebGPU, with MSAA at each preset. A shader's fault on Apple GPUs
 * showed only with several samples (D-109), and Ultra and a page's own choice still draw them. One
 * more row draws High as it ships.
 */
export const GPU_CHECK_PAGE = 'null3d-webgpu';
/** The presets that the check runs, each with a comparison of its own. */
export const GPU_CHECK_PRESETS = ['medium', 'high'] as const;

/** The switches of the check's pages at `preset`, and of the split by pass that explains its result. */
export const gpuCheckSwitches = (preset: string) =>
	`preset=${preset}&${REFERENCE_ANTIALIAS_SWITCH}`;

/** One comparison that the check runs: its name in the result, its scenes and its page switches. */
export interface GpuCheckRow {
	name: string;
	scenes: readonly BenchScene[];
	switches: string;
}

/**
 * The comparisons of the check: both scenes at each preset with MSAA, and then S4 at High as an app
 * gets it, with the edge smoothing of the preset table. MSAA draws no FXAA, so only that last row
 * times the FXAA of the final pass. S4 has the shorter frame, so a change to one pass shows more.
 */
export const GPU_CHECK_ROWS: readonly GpuCheckRow[] = [
	...GPU_CHECK_PRESETS.map((preset) => ({
		name: preset,
		scenes: GPU_CHECK_SCENES,
		switches: gpuCheckSwitches(preset),
	})),
	// The comparison gives a preset named alone that preset's own mode, in both builds.
	{ name: 'high as shipped', scenes: ['s4'], switches: 'preset=high' },
];

/** One row's result: its GPU time comparisons, and why it measured in two ways, if so. */
export interface RowComparison extends Pick<GpuCheckRow, 'name' | 'scenes'> {
	comparisons: readonly Comparison[];
	measurementChanges: readonly string[];
}

export type GpuCheckStatus = 'passed' | 'failed' | 'not measured' | 'not judged';

export interface GpuCheckResult {
	status: GpuCheckStatus;
	/** The trailer line: the two commits, the status, and each page's times, direction and noise. */
	line: string;
}

const signed = (change: number) => `${change >= 0 ? '+' : ''}${(change * 100).toFixed(1)}%`;

/**
 * A page's GPU times in words: its change and its rounds' noise, with the direction it takes once
 * both the page's allowance for its measure and twice that noise are passed. A slower page that a
 * `Bench-Expected:` trailer names says so.
 */
function figureText(row: string, c: Comparison): string {
	const direction = c.result === 'slower' && c.expected ? 'slower, expected' : c.result;
	const noise = (c.noise * 100).toFixed(1);
	return `${c.scene} ${row} ${c.baseline.median.toFixed(2)} to ${c.new.median.toFixed(2)} ms (${signed(c.change)}, ${direction}, noise ${noise}%)`;
}

/**
 * The check's result. It is not measured when a page of the plan has too few rounds with GPU times
 * from both builds: in a browser without a GPU timer, or when the comparison dropped the runs of
 * most rounds. It is not judged when the benchmark pages changed between
 * the two commits, so the builds draw different work. Otherwise it fails when a page's GPU time is
 * slower than the comparison's rule allows and no Bench-Expected trailer names it.
 */
export function gpuCheckResult(rows: readonly RowComparison[], commits: string): GpuCheckResult {
	const figures: string[] = [];
	const missing: string[] = [];
	let slower = false;
	for (const { name, scenes, comparisons } of rows)
		for (const scene of scenes) {
			const gpu = comparisons.find(
				(c) => c.scene === scene && c.kind === GPU_CHECK_PAGE && c.measure === 'gpu-time',
			);
			if (!gpu) {
				missing.push(`${scene} ${name}`);
				continue;
			}
			figures.push(figureText(name, gpu));
			slower ||= gpu.result === 'slower' && gpu.expected === null;
		}
	const changed = rows.some((row) => row.measurementChanges.length > 0);
	const status: GpuCheckStatus =
		missing.length > 0 ? 'not measured' : changed ? 'not judged' : slower ? 'failed' : 'passed';
	const notes = [
		...(missing.length > 0
			? [`too few rounds with GPU time from both builds on ${missing.join(', ')}`]
			: []),
		...(changed ? ['the benchmark pages changed between the commits'] : []),
	];
	return {
		status,
		line: `${GPU_CHECK_TRAILER}: ${commits} ${status}: ${[...figures, ...notes].join('; ')}`,
	};
}

/** True when the result lets a pull request merge: it passed, or the pages changed under it. */
export const gpuCheckPasses = ({ status }: GpuCheckResult) =>
	status === 'passed' || status === 'not judged';
