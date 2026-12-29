// The `ctx.debug` object of a sketch in a release build: drawing calls that do nothing, with the
// stats overlay and the frame figures, which work in every build. Development builds use DebugDraw
// (draw.ts), which extends it with the drawing. The page draws the overlay. The frame figures' code
// (stats.ts) downloads at the first call of `frameStats`, so a sketch that never asks for figures
// never downloads it. That call also turns on the sampled figures for the engine's life: GPU time,
// the counts of the draws that the GPU culls, and the memory figures that the sketch publishes.

import { EngineError } from '../errors/engine-error';
import type { Vec3Like } from '../math/types';
import type { QualityPreset } from '../quality/presets';
import type { ColorInput } from '../scene/color';
import type { Camera, DirectionalLight, Object3D } from '../scene/scene';
import type { DebugShaderLoader } from '../shared/images';
import { MEMORY_AREA_COUNT, MEMORY_AREA_VALUES } from '../shared/memory-area';
import { sampleFrames } from '../shared/metrics';
import type { Tier } from '../shared/tier';
import type {
	Debug,
	DebugGridOptions,
	DebugLightOptions,
	DebugMetalEnvironment,
	DebugViewName,
	PixelProbe,
} from './debug';
import type { FrameStats, FrameStatsWindow, StatsSources } from './stats';
import type { StatsRequest } from './stats-options';

/** What the debug API needs from the thread that runs the sketch. */
export interface DebugHost {
	/** Asks the page to show or hide its stats overlay, or to change its options. */
	showStats(show: StatsRequest): void;
	/** The metrics buffer that the frame figures read. */
	metrics: ArrayBufferLike;
	/** Each engine thread's name and the roles it runs, as `engine.measure` names them. */
	threads: readonly (readonly [string, readonly number[]])[];
	/** The tier, the preset and the render scale, which the figures report too. */
	sources: StatsSources;
	/**
	 * Reads a pixel of the next frame that the engine draws, for `probePixel`. Development builds
	 * give it: the thread that draws reads the frame back through the engine.
	 */
	probePixel?: (x: number, y: number) => Promise<[number, number, number, number]>;
	/** Has the thread that draws load a debug view's shaders. A host without it holds them. */
	loadDebugShaders?: DebugShaderLoader;
	/** Reports an error that no call of the sketch can throw. */
	failed?: (error: EngineError) => void;
}

/** The figures before the first window: every figure 0. */
function noFigures(tier: Tier, preset: QualityPreset): FrameStats {
	return {
		frames: 0,
		seconds: 0,
		presentedFps: 0,
		completedFps: 0,
		updateErrors: 0,
		cpuMs: 0,
		threads: [],
		gpuMs: null,
		gpuStepMs: null,
		gpuSteps: [],
		drawCalls: 0,
		triangles: 0,
		objects: 0,
		uploadBytes: 0,
		tier,
		preset,
		renderScale: 0,
		wasmBytes: 0,
		materials: 0,
		textureBytes: 0,
		textureBudgetBytes: 0,
		droppedLevels: 0,
		meshBytes: 0,
		gpuTextureBytes: 0,
		gpuBufferBytes: 0,
		meshLimitBytes: 0,
		droppedMeshLevels: 0,
		shadowBytes: 0,
		shadowLimitBytes: 0,
		pixels: 0,
		pixelLimit: 0,
		memoryAreas: new Array<number>(MEMORY_AREA_COUNT * MEMORY_AREA_VALUES).fill(0),
	};
}

/** The refusal of a probe in a release build, which draws no channel frame and reads no frame back. */
export const RELEASE_PROBE_MESSAGE =
	'debug.probePixel() needs a development build. Run the Vite dev server, not a production build.';

export class SketchDebug implements Debug {
	private window: FrameStatsWindow | undefined;
	private empty: FrameStats | undefined;
	private loading = false;

	constructor(protected readonly host: DebugHost) {}

	line(_from: Vec3Like, _to: Vec3Like, _color?: ColorInput): void {}
	box(_min: Vec3Like, _max: Vec3Like, _color?: ColorInput): void {}
	sphere(_center: Vec3Like, _radius: number, _color?: ColorInput): void {}
	arrow(_origin: Vec3Like, _direction: Vec3Like, _length?: number, _color?: ColorInput): void {}
	axes(_target: Object3D | Vec3Like, _size?: number): void {}
	grid(_size?: number, _divisions?: number, _options?: DebugGridOptions): void {}
	frustum(_camera: Camera, _color?: ColorInput): void {}
	light(_light: DirectionalLight, _options?: DebugLightOptions): void {}
	skeleton(_object: Object3D, _color?: ColorInput): void {}
	view(_view: DebugViewName): void {}
	lightMaps(_on?: boolean): void {}
	lightMapDirections(_on?: boolean): void {}
	metalEnvironment(_mode: DebugMetalEnvironment): void {}
	cullingSpheres(_show?: boolean): void {}
	cullingSpheresDrawn(): number {
		return 0;
	}
	shadowCamera(_camera?: Camera): void {}

	/**
	 * A release build draws no lit channel and reads no frame back, so the probe refuses rather
	 * than answer values it never read.
	 */
	async probePixel(_x: number, _y: number): Promise<PixelProbe> {
		throw new EngineError('E1213', RELEASE_PROBE_MESSAGE);
	}

	stats(show: StatsRequest = true): void {
		// The page may have changed the overlay since this sketch's last call, so each call goes on.
		this.host.showStats(show);
	}

	frameStats(): FrameStats {
		const window = this.window;
		if (window) {
			window.update();
			return window.stats;
		}
		if (!this.loading) this.load();
		this.empty ??= noFigures(this.host.sources.tier, this.host.sources.preset());
		return this.empty;
	}

	/** Downloads the frame figures' code, then starts their first window. */
	private load(): void {
		this.loading = true;
		const { metrics, threads, sources } = this.host;
		sampleFrames(metrics, true);
		import('./stats').then(({ FrameStatsWindow }) => {
			this.window = new FrameStatsWindow(metrics, threads, sources);
		}, console.warn);
	}
}
