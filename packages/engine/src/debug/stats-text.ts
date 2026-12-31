// The stats overlay's figures and its text layout, apart from where the figures come from, so a
// page that draws with another engine, such as three.js, can print its own figures in the same
// layout. `@null3d/engine/stats` exports them.

import type { FeatureStats } from '../scene/features';
import type { PageMemory } from './page-meters';

/**
 * One thread's CPU time per frame, in `StatsFigures.threads`.
 *
 * @category api/stats
 */
export interface StatsThread {
	/**
	 * The thread's name. Threads named `job-0`, `job-1` and so on show as one line, with the busiest
	 * of them.
	 */
	readonly name: string;
	/** Mean CPU time per frame on this thread, in milliseconds. */
	readonly busyMs: number;
	/** Mean CPU time per frame of each step of the frame on this thread, in milliseconds. */
	readonly phases?: Readonly<Record<string, number>>;
}

/**
 * The page's own thread over the last few seconds, in `StatsFigures.mainThread`.
 *
 * @category api/stats
 */
export interface StatsMainThread {
	/** The seconds that the figures cover. */
	readonly seconds: number;
	/** Tasks of 50 ms or more on the page's thread. */
	readonly longTasks: number;
	/** The longest of them in milliseconds, or 0 when there were none. */
	readonly longestTaskMs: number;
	/**
	 * The longest time from an input event to the page starting to handle it, in milliseconds, or
	 * null when no input came.
	 */
	readonly inputDelayMs: number | null;
}

/**
 * Memory figures in bytes, in `StatsFigures.memory`. Each is null where the page cannot know it,
 * and the overlay then shows `n/a`.
 *
 * @category api/stats
 */
export interface StatsMemory {
	/** The size of the engine's WebAssembly memory, which every engine thread shares. */
	readonly wasmBytes: number | null;
	/** The GPU bytes of every texture and render target. */
	readonly gpuTextureBytes: number | null;
	/** The GPU bytes of every buffer: vertices, indices, instances, uniforms and the like. */
	readonly gpuBufferBytes: number | null;
	/** The JavaScript heap of the page's own thread, where the browser has `performance.memory`. */
	readonly jsHeapBytes: number | null;
	/**
	 * The memory of the whole page and its workers, from the browser's own measurement, where the
	 * browser has `performance.measureUserAgentSpecificMemory`, on a cross-origin isolated page.
	 */
	readonly page: PageMemory | null;
}

/**
 * One cost of the scene beside the limit that the quality preset sets, in `StatsFigures.limits`.
 *
 * @category api/stats
 */
export interface StatsLimit {
	/** The cost's name, such as `textures`. */
	readonly name: string;
	/** What the scene takes now: bytes, or pixels where `unit` says so. */
	readonly used: number;
	/** The most that it may take, or `Infinity` for no limit. */
	readonly limit: number;
	/** What the two figures count. */
	readonly unit: 'bytes' | 'pixels';
}

/**
 * One area of the memory register, in `StatsFigures.memoryAreas`.
 *
 * @category api/stats
 */
export interface StatsMemoryArea {
	/** The area's name, such as `scene` or `upload arenas`. */
	readonly name: string;
	/** The bytes that the area's tables reserve. */
	readonly reservedBytes: number;
	/** The bytes of them that hold values. */
	readonly usedBytes: number;
	/** The most bytes that the area has used since the engine started. */
	readonly peakBytes: number;
}

/**
 * One step of the frame's GPU work, in `StatsFigures.gpuSteps`.
 *
 * @category api/stats
 */
export interface StatsGpuStep {
	/** The step's name, such as `shadows`, `bloom 2` or a sketch pass's own name. */
	readonly name: string;
	/** The step's GPU time per frame in milliseconds. */
	readonly ms: number;
}

/**
 * The figures that the stats overlay shows, in the form that `statsText` lays out. Means per frame
 * are over the last window of frames, about half a second.
 *
 * @category api/stats
 */
export interface StatsFigures {
	/** The first line, such as the GPU path, the quality preset and the render scale. */
	readonly heading: string;
	/** Frames in the window, or 0 before the first window ended. */
	readonly frames: number;
	/** Frames per second that reached the screen. */
	readonly presentedFps: number;
	/** Frames per second that the GPU finished, or null where the page does not know it. */
	readonly completedFps: number | null;
	/**
	 * Frames of the window whose scene update threw, where the page knows it. The frames still
	 * present, so a nonzero figure is shown as a warning line.
	 */
	readonly updateErrors?: number;
	/** Mean CPU time per frame of the busiest thread, in milliseconds. */
	readonly cpuMs: number;
	/** CPU time per frame of each thread. */
	readonly threads: readonly StatsThread[];
	/** Mean GPU time per frame, in milliseconds, or null where the GPU path cannot time frames. */
	readonly gpuMs: number | null;
	/**
	 * The GPU time per frame of each step of the frame that the GPU timed, in its order. A page
	 * that times no pass leaves it out.
	 */
	readonly gpuSteps?: readonly StatsGpuStep[];
	/** Mean draw calls per frame. */
	readonly drawCalls: number;
	/** Mean bytes uploaded to the GPU per frame, or null where the page does not know it. */
	readonly uploadBytes: number | null;
	/** Mean triangles drawn per frame, over every pass, or null where the page does not know it. */
	readonly triangles: number | null;
	/** Mean objects drawn per frame, over every pass, or null where the page does not know it. */
	readonly objects: number | null;
	/** The memory figures. */
	readonly memory: StatsMemory;
	/**
	 * The memory register's areas: the bytes that each engine table and allocator reserves, uses
	 * and has used at most. A page that shows no development figures leaves it out.
	 */
	readonly memoryAreas?: readonly StatsMemoryArea[];
	/**
	 * The costs that the quality preset limits, each beside its limit. A page that knows none leaves
	 * it out.
	 */
	readonly limits?: readonly StatsLimit[];
	/** The page's own thread, or null where the browser does not report long tasks. */
	readonly mainThread: StatsMainThread | null;
	/**
	 * The add-on features' figures, each with the feature's GPU time, its settings, its budget and
	 * its memory. A page with no add-on feature leaves it out.
	 */
	readonly features?: readonly FeatureStats[];
}

/** A phase's time per frame below which the overlay leaves the phase out. */
const SHOWN_MS = 0.005;
const MIB = 1024 * 1024;
const NONE = 'n/a';

const ms = (value: number) => `${value.toFixed(2)} ms`;

/** Bytes as MiB with one decimal, or `n/a`. */
function mib(bytes: number | null): string {
	return bytes === null ? NONE : `${(bytes / MIB).toFixed(1)} MiB`;
}

/** A count rounded to a whole number, in thousands (k) or millions (M) from 10,000 up. */
export function count(value: number | null): string {
	if (value === null) return NONE;
	if (value < 10_000) return `${Math.round(value)}`;
	if (value < 1_000_000) return `${(value / 1000).toFixed(1)} k`;
	return `${(value / 1_000_000).toFixed(2)} M`;
}

/** A limited cost beside its limit, such as `812.4 of 1024.0 MiB`, or the cost alone without one. */
export function limitText({ used, limit, unit }: StatsLimit): string {
	const words = unit === 'bytes' ? mib : count;
	if (limit === Number.POSITIVE_INFINITY) return `${words(used)}, no limit`;
	return `${unit === 'bytes' ? (used / MIB).toFixed(1) : count(used)} of ${words(limit)}`;
}

/** The page memory line: the measured figure, with the browser's own where the two differ. */
function pageLine(page: PageMemory | null): string {
	if (!page) return `page memory ${NONE}`;
	if (page.bytes === null) return 'page memory measuring';
	const browser = page.browserBytes !== page.bytes ? ` (browser ${mib(page.browserBytes)})` : '';
	return `page memory ${mib(page.bytes)}${browser}`;
}

/**
 * The stats overlay's text for a set of figures: one figure group per line, in a fixed order. A
 * figure that the page cannot know shows as `n/a`.
 *
 * @category api/stats
 */
export function statsText(figures: StatsFigures): string {
	const lines = [figures.heading];
	if (figures.frames === 0) {
		lines.push('waiting for frames');
		return lines.join('\n');
	}
	const completed =
		figures.completedFps === null ? '' : `, ${figures.completedFps.toFixed(1)} completed`;
	lines.push(
		`${figures.presentedFps.toFixed(1)} fps presented${completed}`,
		`busiest thread ${ms(figures.cpuMs)} per frame`,
	);
	if ((figures.updateErrors ?? 0) > 0)
		lines.push(`the scene's update failed in ${Math.round(figures.updateErrors as number)} frames`);
	let jobs = 0;
	let busiestJob = 0;
	for (const thread of figures.threads) {
		if (thread.name.startsWith('job-')) {
			jobs++;
			busiestJob = Math.max(busiestJob, thread.busyMs);
			continue;
		}
		lines.push(`${thread.name}  ${ms(thread.busyMs)}`);
		const phases = Object.entries(thread.phases ?? {})
			.filter(([, time]) => time >= SHOWN_MS)
			.map(([phase, time]) => `${phase} ${time.toFixed(2)}`);
		if (phases.length > 0) lines.push(`  ${phases.join('  ')}`);
	}
	if (jobs > 0) lines.push(`job workers (${jobs})  busiest ${ms(busiestJob)}`);
	const { memory, mainThread } = figures;
	const upload =
		figures.uploadBytes === null ? '' : `  upload ${(figures.uploadBytes / 1024).toFixed(1)} KB`;
	lines.push(
		`gpu ${figures.gpuMs === null ? NONE : `${ms(figures.gpuMs)} per frame`}`,
		`draw calls ${Math.round(figures.drawCalls)}${upload}`,
		`triangles ${count(figures.triangles)}  objects ${count(figures.objects)}`,
	);
	for (const step of figures.gpuSteps ?? [])
		if (step.ms >= SHOWN_MS) lines.push(`  ${step.name}  ${ms(step.ms)}`);
	for (const feature of figures.features ?? []) lines.push(featureLine(feature));
	lines.push(`memory  wasm ${mib(memory.wasmBytes)}  js heap ${mib(memory.jsHeapBytes)}`);
	if (figures.memoryAreas && figures.memoryAreas.length > 0) {
		lines.push('memory register  used / reserved / peak');
		for (const area of figures.memoryAreas)
			lines.push(
				`  ${area.name.padEnd(14)}  ${mib(area.usedBytes)}  ${mib(area.reservedBytes)}  ${mib(area.peakBytes)}`,
			);
	}
	lines.push(
		`gpu memory  textures ${mib(memory.gpuTextureBytes)}  buffers ${mib(memory.gpuBufferBytes)}`,
		...(figures.limits ?? []).map((each) => `limit  ${each.name} ${limitText(each)}`),
		pageLine(memory.page),
		mainThreadLine(mainThread),
	);
	return lines.join('\n');
}

/** One feature's GPU figure: the time that it measured, or that it measures none. */
export function featureGpu(feature: FeatureStats): string {
	return feature.gpuMs === null ? 'gpu not measured' : `gpu ${ms(feature.gpuMs)}`;
}

/** One labelled figure that a feature reports. */
export interface FeatureFact {
	/** Names the cell, so a setting called `budget` keeps a cell of its own beside the budget's. */
	readonly key: string;
	/** The words above the value. */
	readonly label: string;
	readonly value: string;
}

/**
 * One feature's labelled figures: each of its settings by name, its budget and the memory that it
 * reports, in reading order.
 */
export function featureFacts(feature: FeatureStats): FeatureFact[] {
	const facts: FeatureFact[] = [];
	for (const name of Object.keys(feature.settings))
		facts.push({ key: `setting:${name}`, label: name, value: String(feature.settings[name]) });
	if (feature.allowedMs !== null && feature.budgetMs !== null)
		facts.push({
			key: 'budget',
			label: 'budget',
			value: `${feature.allowedMs.toFixed(1)} of ${feature.budgetMs.toFixed(1)} ms`,
		});
	if (feature.bytes !== null)
		facts.push({ key: 'memory', label: 'memory', value: mib(feature.bytes) });
	return facts;
}

/**
 * One feature's labelled figures as one line, or an empty string where it reports none of them.
 */
export function featureDetails(feature: FeatureStats): string {
	return featureFacts(feature)
		.map(({ label, value }) => `${label} ${value}`)
		.join(' · ');
}

/**
 * One feature's figures as one line: its name and GPU time, then its details where it reports any.
 */
export function featureLine(feature: FeatureStats): string {
	const details = featureDetails(feature);
	return `${feature.name}  ${featureGpu(feature)}${details === '' ? '' : `  ${details}`}`;
}

/** The main thread line: its long tasks and its longest input delay over the last few seconds. */
function mainThreadLine(figures: StatsMainThread | null): string {
	if (!figures) return `main thread ${NONE}`;
	const longest = figures.longTasks > 0 ? ` (${Math.round(figures.longestTaskMs)} ms)` : '';
	const delay = figures.inputDelayMs === null ? NONE : `${Math.round(figures.inputDelayMs)} ms`;
	return `main thread ${Math.round(figures.seconds)} s  long tasks ${figures.longTasks}${longest}  input delay ${delay}`;
}
