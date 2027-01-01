// The stats overlay that `debug.stats`, `engine.stats` and the `stats` option show: a panel over
// the top-right or bottom-right corner of the canvas, which the page updates from the metrics buffer
// a few times a second. The page owns the overlay's element, and the engine's threads write the
// figures it reads as they always do. The panel's header is a button with the frame rate, which
// shows and hides a tabbed card of the other figures beside it. The card's four tabs show one group
// at a time: the frame's work and counts, the parts of memory, the add-ons and GPU steps, or the
// memory register. The figures are judged against the engine's target frame rate
// (frame-target.ts). While the card shows, the engine samples the costly figures: GPU time, the
// counts of the draws that the GPU culls, and the memory figures that the engine's threads publish.
// Collapsed to its header, the overlay turns that sampling off and formats none of the card's
// figures. The page adds what only it can measure, where the browser offers it: its JavaScript heap
// and the whole page's memory. Only the header button, the card's two symbols, its tabs and figures
// that scroll take the pointer, so drags on the rest of the panel still reach the canvas.
// stats-panel.ts holds the panel on the page, which a three.js page shows too, and overlay-look.ts
// holds its look.

import type { EngineMode } from '../page/engine';
import type { FeatureStats } from '../scene/features';
import { MEMORY_AREA_COUNT, MEMORY_AREA_NAMES } from '../shared/memory-area';
import { refreshRate, sampleFrames } from '../shared/metrics';
import type { FrameMode } from './overlay-look';
import { PageMemorySampler, pageHeapBytes } from './page-meters';
import { type FrameStats, type FrameStatsStep, FrameStatsWindow, type StatsSources } from './stats';
import type { StatsOverlayOptions } from './stats-options';
import { StatsPanel } from './stats-panel';
import type { StatsFigures, StatsLimit, StatsMemoryArea } from './stats-text';

export { OVERLAY_ATTRIBUTE } from './stats-panel';

/** What the overlay reads. */
export interface OverlaySetup {
	/** The canvas the overlay sits on. */
	canvas: HTMLCanvasElement;
	/** The metrics buffer that the engine's threads write. */
	metrics: ArrayBufferLike;
	/** Each engine thread's name and the roles it runs, as `engine.measure` names them. */
	threads: Iterable<readonly [string, readonly number[]]>;
	/** The tier, the preset, the render scale and the WebAssembly memory's size. */
	sources: StatsSources;
	/** True when the engine's threads share its WebAssembly memory: the threaded build. */
	sharedMemory: boolean;
	/** The highest target frame rate, from the page's `targetFps` setting and the `?fps=` cap. */
	maxTargetFps: number;
	/** The GPU features or WebGL2 extensions that the engine found. */
	gpuFeatures: readonly string[];
	/** The threads that run the sketch and draw, as `engine.mode` gives them. */
	mode: Pick<EngineMode, 'latency' | 'sketchThread' | 'renderThread'>;
	/** The add-on features' figures, as the sketch last reported them. */
	features?: () => readonly FeatureStats[];
}

/** How often the overlay reads new figures and follows the canvas. */
const REFRESH_MS = 250;

/** What only the page measures, beside the engine's frame figures. */
export interface PageFigures {
	jsHeapBytes: number | null;
	page: StatsFigures['memory']['page'];
}

/**
 * The overlay's figures: the engine's frame figures, with the page's own. `knownGpu` keeps the last
 * GPU time measured for each feature, so a feature whose pass draws in some frames only keeps its
 * figure between the windows that time it.
 */
export function overlayFigures(
	stats: FrameStats,
	page: PageFigures,
	features: readonly FeatureStats[] = [],
	knownGpu?: Map<string, number>,
): StatsFigures {
	// A sketch pass's step takes the name of the feature that declares it, and each feature's GPU
	// time is the sum of its passes' steps.
	const names = new Map<number, string>();
	for (const feature of features)
		for (const pass of feature.scope) names.set(pass.place, pass.name);
	const steps = stats.gpuSteps.map((step) => ({
		name: names.get(step.place) ?? step.name,
		ms: step.ms,
	}));
	return {
		features: featuresWithGpu(features, stats.gpuSteps, knownGpu),
		heading: `${stats.tier}  ${stats.preset}  scale ${stats.renderScale.toFixed(2)}`,
		frames: stats.frames,
		presentedFps: stats.presentedFps,
		completedFps: stats.completedFps,
		updateErrors: stats.updateErrors,
		cpuMs: stats.cpuMs,
		threads: stats.threads,
		gpuMs: stats.gpuMs,
		gpuSteps: steps,
		drawCalls: stats.drawCalls,
		uploadBytes: stats.uploadBytes,
		triangles: stats.triangles,
		objects: stats.objects,
		memory: {
			wasmBytes: stats.wasmBytes,
			gpuTextureBytes: stats.gpuTextureBytes,
			gpuBufferBytes: stats.gpuBufferBytes,
			jsHeapBytes: page.jsHeapBytes,
			page: page.page,
		},
		memoryAreas: memoryAreaList(stats.memoryAreas),
		limits: limitList(stats),
		mainThread: null,
	};
}

/** The four costs that the preset limits, or undefined before the engine publishes them. */
function limitList(stats: FrameStats): StatsLimit[] | undefined {
	if (stats.pixelLimit === 0) return undefined;
	const bytes = 'bytes';
	return [
		{ name: 'textures', used: stats.textureBytes, limit: stats.textureBudgetBytes, unit: bytes },
		{ name: 'geometry', used: stats.meshBytes, limit: stats.meshLimitBytes, unit: bytes },
		{ name: 'shadow maps', used: stats.shadowBytes, limit: stats.shadowLimitBytes, unit: bytes },
		{ name: 'pixels', used: stats.pixels, limit: stats.pixelLimit, unit: 'pixels' },
	];
}

/**
 * The features with the GPU time of their scopes filled in: the sum of the steps that draw into
 * their passes, or the last figure that `knownGpu` keeps where the window timed none of them. A
 * feature with no scope keeps null.
 */
function featuresWithGpu(
	features: readonly FeatureStats[],
	steps: readonly FrameStatsStep[],
	knownGpu?: Map<string, number>,
): readonly FeatureStats[] {
	return features.map((feature) => {
		if (feature.scope.length === 0) return feature;
		let ms = 0;
		let found = false;
		for (const step of steps) {
			if (!feature.scope.some((pass) => pass.place === step.place)) continue;
			ms += step.ms;
			found = true;
		}
		if (found) {
			knownGpu?.set(feature.name, ms);
			return { ...feature, gpuMs: ms };
		}
		const last = knownGpu?.get(feature.name);
		return last === undefined ? feature : { ...feature, gpuMs: last };
	});
}

/**
 * The memory register's figures as the card lists them, or undefined where no page asked for a
 * report: a production build, or a page that does not show the figures.
 */
function memoryAreaList(values: readonly number[]): StatsMemoryArea[] | undefined {
	const areas: StatsMemoryArea[] = [];
	let reported = false;
	for (let k = 0; k < MEMORY_AREA_COUNT; k++) {
		const reservedBytes = values[k * 3] as number;
		const usedBytes = values[k * 3 + 1] as number;
		const peakBytes = values[k * 3 + 2] as number;
		if (reservedBytes > 0 || usedBytes > 0) reported = true;
		areas.push({ name: MEMORY_AREA_NAMES[k] as string, reservedBytes, usedBytes, peakBytes });
	}
	return reported ? areas : undefined;
}

export class StatsOverlay {
	private readonly panel: StatsPanel;
	/** True where the GPU path can time the GPU's work. */
	private readonly gpuTimer: boolean;
	/**
	 * The thread that runs the sketch and draws, one step after the other, in low latency and in the
	 * single-thread build, or undefined in the pipelined mode.
	 */
	private readonly bothSteps: string | undefined;
	private readonly frameMode: FrameMode;
	private readonly window: FrameStatsWindow;
	private readonly timer: ReturnType<typeof setInterval>;
	private readonly pageMemory: PageMemorySampler;
	/** The last GPU time measured for each feature, by name, for a pass that draws in some frames. */
	private readonly knownGpu = new Map<string, number>();

	constructor(
		private readonly setup: OverlaySetup,
		options: StatsOverlayOptions,
	) {
		const { metrics, sources } = setup;
		this.gpuTimer = setup.gpuFeatures.includes(
			sources.tier === 'webgl2' ? 'EXT_disjoint_timer_query_webgl2' : 'timestamp-query',
		);
		const { mode } = setup;
		const sketch =
			mode.latency === 'single' || mode.sketchThread === 'main' ? 'main' : 'sketch-worker';
		this.bothSteps = mode.renderThread === sketch ? sketch : undefined;
		this.frameMode = mode.latency;
		this.window = new FrameStatsWindow(metrics, setup.threads, sources);
		this.pageMemory = new PageMemorySampler(() => (setup.sharedMemory ? sources.wasmBytes() : 0));
		const collapsed = options.collapsed === true;
		if (!collapsed) this.sample(true);
		this.panel = new StatsPanel(setup.canvas, {
			collapsed,
			corner: options.corner,
			onToggle: (closed) => {
				this.sample(!closed);
				if (!closed) this.updateCard();
			},
		});
		if (!collapsed) this.updateCard();
		this.timer = setInterval(() => this.refresh(), REFRESH_MS);
	}

	/** Changes the options that `options` names. */
	configure(options: StatsOverlayOptions): void {
		if (options.collapsed !== undefined) this.panel.setCollapsed(options.collapsed);
		if (options.corner !== undefined) this.panel.setCorner(options.corner);
	}

	remove(): void {
		clearInterval(this.timer);
		this.panel.remove();
		if (!this.panel.collapsed) this.sample(false);
	}

	/**
	 * Turns on or off what only the card shows: the engine's costly figures and the page's memory.
	 * The header's frame rate comes from the frame records that the engine writes anyway.
	 */
	private sample(on: boolean): void {
		sampleFrames(this.setup.metrics, on);
		if (on) this.pageMemory.start();
		else this.pageMemory.stop();
	}

	private refresh(): void {
		this.panel.follow();
		if (!this.window.update()) return;
		if (this.panel.collapsed) {
			const { frames, presentedFps } = this.window.stats;
			this.panel.showRate(frames, presentedFps, this.refreshHz(), this.setup.maxTargetFps);
		} else this.updateCard();
	}

	/** The display's refresh rate, as the thread that draws measures it. */
	private refreshHz(): number {
		return refreshRate(this.setup.metrics);
	}

	private updateCard(): void {
		const figures: StatsFigures = overlayFigures(
			this.window.stats,
			{ jsHeapBytes: pageHeapBytes(), page: this.pageMemory.page },
			this.setup.features?.(),
			this.knownGpu,
		);
		this.panel.update(figures, {
			refreshHz: this.refreshHz(),
			maxTargetFps: this.setup.maxTargetFps,
			gpuTimer: this.gpuTimer,
			mode: this.frameMode,
			bothSteps: this.bothSteps,
		});
	}
}
