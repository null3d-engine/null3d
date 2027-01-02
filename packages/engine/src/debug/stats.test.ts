import { describe, expect, it } from 'bun:test';
import { SCOPE_BLOOM, SCOPE_FINAL, SCOPE_OPAQUE, SCOPE_SHADOW } from '../generated/core';
import { PASS_ROLE_NAMES, PASS_ROLE_PLACE_SHIFT } from '../generated/gpu';
import type { FeatureStats } from '../scene/features';
import { MEMORY_AREA_COUNT, MEMORY_AREA_NAMES, MEMORY_AREA_VALUES } from '../shared/memory-area';
import {
	Counter,
	createMetricsBuffer,
	FrameRecorder,
	GPU_TIMED_PASSES,
	MemoryFigure,
	Phase,
	Role,
	UNTIMED,
} from '../shared/metrics';
import { featureLevel, rateLevel, workLevel } from './frame-target';
import { overlayFigures, type PageFigures } from './overlay';
import {
	codeMs,
	drawingMs,
	STATS_PANEL_WIDTH,
	STATS_TABS,
	TAB_LABELS,
	TabSelection,
	targetTip,
	tenthsOfMib,
	WorkThreads,
	widthStep,
} from './overlay-look';
import { type FrameStats, FrameStatsWindow, STATS_WINDOW_MS } from './stats';
import { featureFacts, featureLine, statsText } from './stats-text';

/** The threads of a pipelined engine with two job workers, as `engine.measure` names them. */
const THREADS: [string, number[]][] = [
	['sketch-worker', [Role.Sketch]],
	['render-worker', [Role.Render]],
	['job-0', [Role.Job]],
	['job-1', [Role.Job + 1]],
];

/** Presented time per frame: the window ends with its 30th frame. */
const PRESENTED_MS = STATS_WINDOW_MS / 30 + 0.001;
/** Bytes in a mebibyte. */
const MIB = 1024 * 1024;

/**
 * Writes one frame's records to every ring, with fractions as real frames have. Without `counted`,
 * the frame does not know its triangles and objects.
 */
function writeFrame(recorders: FrameRecorder[], frame: number, scale = 1, counted = true): void {
	const [sketch, render, completion, job0, job1] = recorders as [
		FrameRecorder,
		FrameRecorder,
		FrameRecorder,
		FrameRecorder,
		FrameRecorder,
	];
	sketch.begin(frame);
	sketch.addPhase(Phase.Update, 0.5 * scale);
	sketch.addPhase(Phase.Record, 1.25 * scale);
	sketch.commit(2.25 * scale);
	render.begin(frame);
	render.addPhase(Phase.Replay, 0.75);
	render.count(Counter.DrawCalls, 12);
	render.count(Counter.UploadBytes, 3072);
	render.count(Counter.Triangles, counted ? 1536 : 0);
	render.count(Counter.DrawnObjects, counted ? 40 : 0);
	render.count(Counter.UncountedFigures, counted ? 0 : 1);
	render.interval(PRESENTED_MS);
	render.commit(1);
	completion.begin(frame);
	completion.interval(20);
	completion.commit(30);
	job0.begin(frame);
	job0.addPhase(Phase.Cull, 0.25);
	job0.commit(0.25);
	job1.begin(frame);
	job1.commit(0.5);
}

/** A WebAssembly memory of 64 MiB, as the figures read it. */
const WASM_BYTES = 64 * 1024 * 1024;
/** The places of the table of materials that the sources report. */
const MATERIALS = 37;

function setUp() {
	const buffer = createMetricsBuffer(false, 2);
	const recorders = [Role.Sketch, Role.Render, Role.Completion, Role.Job, Role.Job + 1].map(
		(role) => new FrameRecorder(buffer, role),
	);
	let preset: 'low' | 'high' = 'high';
	let scale = 750;
	const window = new FrameStatsWindow(buffer, THREADS, {
		tier: 'webgl2',
		preset: () => preset,
		renderScaleThousandths: () => scale,
		wasmBytes: () => WASM_BYTES,
		materials: () => MATERIALS,
	});
	return {
		buffer,
		recorders,
		window,
		setPreset: (value: typeof preset) => {
			preset = value;
		},
		setScale: (value: number) => {
			scale = value;
		},
	};
}

describe('FrameStatsWindow', () => {
	it('publishes means per frame once the presented frames cover a window', () => {
		const { recorders, window } = setUp();
		for (let frame = 1; frame < 30; frame++) writeFrame(recorders, frame);
		expect(window.update()).toBe(false);
		expect(window.stats.frames).toBe(0);
		writeFrame(recorders, 30);
		expect(window.update()).toBe(true);
		const { stats } = window;
		expect(stats.frames).toBe(30);
		expect(stats.seconds).toBeCloseTo(0.5, 3);
		expect(stats.presentedFps).toBeCloseTo(60, 1);
		expect(stats.completedFps).toBeCloseTo(50, 6);
		expect(stats.cpuMs).toBeCloseTo(2.25, 6);
		expect(stats.drawCalls).toBe(12);
		expect(stats.triangles).toBe(1536);
		expect(stats.objects).toBe(40);
		expect(stats.uploadBytes).toBe(3072);
		expect(stats.wasmBytes).toBe(WASM_BYTES);
		expect(stats.materials).toBe(MATERIALS);
		// No GPU timer wrote a record, so the GPU time and its step are unknown.
		expect(stats.gpuMs).toBeNull();
		expect(stats.gpuStepMs).toBeNull();
		expect(stats.tier).toBe('webgl2');
		expect(stats.preset).toBe('high');
		expect(stats.renderScale).toBe(0.75);
		expect(stats.threads.map((thread) => thread.name)).toEqual([
			'sketch-worker',
			'render-worker',
			'job-0',
			'job-1',
		]);
		const [sketch, render, job0, job1] = stats.threads as FrameStatsThreads;
		expect(sketch.busyMs).toBeCloseTo(2.25, 6);
		expect(sketch.phases.update).toBeCloseTo(0.5, 6);
		expect(sketch.phases.record).toBeCloseTo(1.25, 6);
		expect(sketch.phases.replay).toBe(0);
		expect(render.phases.replay).toBeCloseTo(0.75, 6);
		expect(job0.phases.cull).toBeCloseTo(0.25, 6);
		expect(job1.busyMs).toBeCloseTo(0.5, 6);
		// A copy or the JSON of the figures holds every figure, as a log needs.
		const logged = JSON.parse(JSON.stringify(stats));
		expect(logged).toMatchObject({ frames: 30, drawCalls: 12, tier: 'webgl2' });
		expect(logged.threads[0]).toMatchObject({
			name: 'sketch-worker',
			busyMs: 2.25,
			phases: { update: 0.5, replay: 0 },
		});
		expect({ ...stats }.uploadBytes).toBe(3072);
	});

	it('leaves out the records written before it started, and starts each window empty', () => {
		const buffer = createMetricsBuffer(false, 2);
		const recorders = [Role.Sketch, Role.Render, Role.Completion, Role.Job, Role.Job + 1].map(
			(role) => new FrameRecorder(buffer, role),
		);
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame, 10);
		const window = new FrameStatsWindow(buffer, THREADS, {
			tier: 'webgpu',
			preset: () => 'low',
			renderScaleThousandths: () => 1000,
			wasmBytes: () => WASM_BYTES,
			materials: () => MATERIALS,
		});
		expect(window.update()).toBe(false);
		for (let frame = 31; frame <= 60; frame++) writeFrame(recorders, frame);
		expect(window.update()).toBe(true);
		expect(window.stats.cpuMs).toBeCloseTo(2.25, 6);
		for (let frame = 61; frame <= 90; frame++) writeFrame(recorders, frame, 2);
		expect(window.update()).toBe(true);
		expect(window.stats.frames).toBe(30);
		expect(window.stats.cpuMs).toBeCloseTo(4.5, 6);
	});

	it('reads the preset and the render scale when a window ends', () => {
		const { recorders, window, setPreset, setScale } = setUp();
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame);
		window.update();
		setPreset('low');
		setScale(500);
		expect(window.stats.preset).toBe('high');
		for (let frame = 31; frame <= 60; frame++) writeFrame(recorders, frame);
		window.update();
		expect(window.stats.preset).toBe('low');
		expect(window.stats.renderScale).toBe(0.5);
	});

	it('adds the times of every role of a thread that runs several', () => {
		const buffer = createMetricsBuffer(false, 0);
		const sketch = new FrameRecorder(buffer, Role.Sketch);
		const render = new FrameRecorder(buffer, Role.Render);
		const window = new FrameStatsWindow(buffer, [['main', [Role.Sketch, Role.Render]]], {
			tier: 'webgpu',
			preset: () => 'medium',
			renderScaleThousandths: () => 1000,
			wasmBytes: () => WASM_BYTES,
			materials: () => MATERIALS,
		});
		for (let frame = 1; frame <= 30; frame++) {
			sketch.begin(frame);
			sketch.addPhase(Phase.Update, 1.5);
			sketch.commit(2.5);
			render.begin(frame);
			render.addPhase(Phase.Replay, 1.25);
			render.interval(PRESENTED_MS);
			render.commit(1.25);
		}
		expect(window.update()).toBe(true);
		const [main] = window.stats.threads as FrameStatsThreads;
		expect(main.busyMs).toBeCloseTo(3.75, 6);
		expect(main.phases.update).toBeCloseTo(1.5, 6);
		expect(main.phases.replay).toBeCloseTo(1.25, 6);
		expect(window.stats.cpuMs).toBeCloseTo(3.75, 6);
		// No completion arrived, so the completed rate is 0.
		expect(window.stats.completedFps).toBe(0);
	});
});

type FrameStatsThreads = [
	FrameStats['threads'][number],
	FrameStats['threads'][number],
	FrameStats['threads'][number],
	FrameStats['threads'][number],
];

/** The page's own figures where the browser gives none. */
const NO_PAGE_FIGURES: PageFigures = { jsHeapBytes: null, page: null };

describe('a feature’s labelled figures', () => {
	const feature = (over: Partial<FeatureStats> = {}): FeatureStats => ({
		name: 'test-glow',
		gpuMs: 0.5,
		settings: { samples: 22, budget: 1 },
		scope: [],
		budgetMs: 4,
		allowedMs: 2,
		bytes: 1024 * 1024,
		...over,
	});

	it('gives each setting its own cell, even where a setting shares a reserved name', () => {
		const facts = featureFacts(feature());
		expect(facts.map((fact) => fact.label)).toEqual(['samples', 'budget', 'budget', 'memory']);
		expect(new Set(facts.map((fact) => fact.key)).size).toBe(4);
		expect(facts.map((fact) => fact.value)).toEqual(['22', '1', '2.0 of 4.0 ms', '1.0 MiB']);
	});

	it('leaves out the figures that the feature does not report', () => {
		const facts = featureFacts(
			feature({ settings: {}, budgetMs: null, allowedMs: null, bytes: null }),
		);
		expect(facts).toEqual([]);
	});

	it('writes the same figures as one line for the text form', () => {
		expect(featureLine(feature())).toBe(
			'test-glow  gpu 0.50 ms  samples 22 · budget 1 · budget 2.0 of 4.0 ms · memory 1.0 MiB',
		);
		expect(featureLine(feature({ gpuMs: null }))).toContain('gpu not measured');
	});
});

describe('a feature’s level', () => {
	it('is green inside four fifths of its allowance, amber up to the allowance, and red past it', () => {
		expect(featureLevel(0.8, 1)).toBe('ok');
		expect(featureLevel(0.81, 1)).toBe('warn');
		expect(featureLevel(1, 1)).toBe('warn');
		expect(featureLevel(1.01, 1)).toBe('bad');
		expect(featureLevel(1.6, 2)).toBe('ok');
	});

	it('is unset where the feature reports no time, or declares no allowance', () => {
		expect(featureLevel(null, 1)).toBeUndefined();
		expect(featureLevel(1, null)).toBeUndefined();
		expect(featureLevel(null, null)).toBeUndefined();
	});
});

describe('the overlay’s figures of a feature’s GPU scope', () => {
	/** A window's figures with two GPU steps: the camera's opaque pass and a sketch pass. */
	function stepFigures(): FrameStats {
		return {
			frames: 30,
			seconds: 0.5,
			presentedFps: 60,
			completedFps: 60,
			updateErrors: 0,
			cpuMs: 2,
			threads: [],
			gpuMs: 4,
			gpuStepMs: null,
			gpuSteps: [
				{ name: 'opaque', ms: 2, place: 0 },
				{ name: 'opaque 3', ms: 1, place: 3 },
			],
			drawCalls: 12,
			triangles: 0,
			objects: 0,
			uploadBytes: 0,
			tier: 'webgpu',
			preset: 'high',
			renderScale: 1,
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
			memoryAreas: [],
		};
	}

	/** A feature with the scope of a pass at `place`, and the rest of its figures empty. */
	function featureOn(place: number): FeatureStats {
		return {
			name: 'water',
			settings: {},
			gpuMs: null,
			scope: [{ name: 'water', place }],
			bytes: null,
			budgetMs: null,
			allowedMs: null,
		};
	}

	it('adds up the steps that draw into a feature’s passes, and names those steps after it', () => {
		const figures = overlayFigures(stepFigures(), NO_PAGE_FIGURES, [featureOn(3)]);
		expect(figures.features?.[0]?.gpuMs).toBe(1);
		expect(figures.gpuSteps).toEqual([
			{ name: 'opaque', ms: 2 },
			{ name: 'water', ms: 1 },
		]);
	});

	it('leaves a feature’s GPU time unknown without a step of its own', () => {
		const figures = overlayFigures(stepFigures(), NO_PAGE_FIGURES, [featureOn(5)]);
		expect(figures.features?.[0]?.gpuMs).toBeNull();
	});

	it('keeps the figure of the window that last timed the feature’s pass', () => {
		const known = new Map<string, number>();
		overlayFigures(stepFigures(), NO_PAGE_FIGURES, [featureOn(3)], known);
		expect(known.get('water')).toBe(1);
		// A window whose timed frame left the pass out keeps the figure.
		const quiet = { ...stepFigures(), gpuSteps: [{ name: 'opaque', ms: 2, place: 0 }] };
		const figures = overlayFigures(quiet, NO_PAGE_FIGURES, [featureOn(3)], known);
		expect(figures.features?.[0]?.gpuMs).toBe(1);
	});
});

describe('statsText', () => {
	it('waits for the first window', () => {
		const { window } = setUp();
		expect(statsText(overlayFigures(window.stats, NO_PAGE_FIGURES))).toBe(
			'webgl2  high  scale 0.75\nwaiting for frames',
		);
	});

	it("shows each thread's time and phases, the job workers in one line, and n/a for figures it lacks", () => {
		const { recorders, window } = setUp();
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame);
		window.update();
		expect(statsText(overlayFigures(window.stats, NO_PAGE_FIGURES)).split('\n')).toEqual([
			'webgl2  high  scale 0.75',
			'60.0 fps presented, 50.0 completed',
			'busiest thread 2.25 ms per frame',
			'sketch-worker  2.25 ms',
			'  update 0.50  record 1.25',
			'render-worker  1.00 ms',
			'  replay 0.75',
			'job workers (2)  busiest 0.50 ms',
			'gpu n/a',
			'draw calls 12  upload 3.0 KB',
			'triangles 1536  objects 40',
			'memory  wasm 64.0 MiB  js heap n/a',
			'gpu memory  textures 0.0 MiB  buffers 0.0 MiB',
			'page memory n/a',
			'main thread n/a',
		]);
	});

	it('shows the GPU time, the memory and the page thread where they are known', () => {
		const { buffer, recorders, window } = setUp();
		const sketch = recorders[0] as FrameRecorder;
		sketch.publishMemory(MemoryFigure.TextureBytes, 8 * 1024 * 1024);
		sketch.publishMemory(MemoryFigure.MeshBytes, 2.5 * 1024 * 1024);
		// The thread that draws publishes what its GPU backend holds, beside the sketch's figures.
		const drawing = recorders[1] as FrameRecorder;
		drawing.publishGpuMemory(Float64Array.of(24 * 1024 * 1024, 3.5 * 1024 * 1024));
		const gpu = new FrameRecorder(buffer, Role.Gpu);
		for (let frame = 1; frame <= 30; frame++) {
			writeFrame(recorders, frame);
			if (frame % 10 !== 0) continue;
			gpu.begin(frame);
			gpu.commit(frame === 10 ? 1.5 : 2.5);
		}
		window.update();
		expect(window.stats.textureBytes).toBe(8 * 1024 * 1024);
		expect(window.stats.meshBytes).toBe(2.5 * 1024 * 1024);
		expect(window.stats.gpuTextureBytes).toBe(24 * 1024 * 1024);
		expect(window.stats.gpuBufferBytes).toBe(3.5 * 1024 * 1024);
		const text = statsText({
			...overlayFigures(window.stats, {
				jsHeapBytes: 12 * 1024 * 1024,
				page: { bytes: 300 * 1024 * 1024, browserBytes: 492 * 1024 * 1024 },
			}),
			mainThread: { seconds: 5, longTasks: 2, longestTaskMs: 120.4, inputDelayMs: 8.2 },
		}).split('\n');
		expect(text.slice(8)).toEqual([
			'gpu 2.17 ms per frame',
			'draw calls 12  upload 3.0 KB',
			'triangles 1536  objects 40',
			'memory  wasm 64.0 MiB  js heap 12.0 MiB',
			'gpu memory  textures 24.0 MiB  buffers 3.5 MiB',
			'page memory 300.0 MiB (browser 492.0 MiB)',
			'main thread 5 s  long tasks 2 (120 ms)  input delay 8 ms',
		]);
	});

	it("shows each limited cost beside the preset's limit, and none before the engine gives them", () => {
		const { recorders, window } = setUp();
		const sketch = recorders[0] as FrameRecorder;
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame);
		window.update();
		expect(overlayFigures(window.stats, NO_PAGE_FIGURES).limits).toBeUndefined();
		sketch.publishMemory(MemoryFigure.TextureBytes, 8 * MIB);
		sketch.publishMemory(MemoryFigure.TextureBudgetBytes, 256 * MIB);
		sketch.publishMemory(MemoryFigure.MeshBytes, 2.5 * MIB);
		sketch.publishMemory(MemoryFigure.MeshLimitBytes, Number.POSITIVE_INFINITY);
		sketch.publishMemory(MemoryFigure.ShadowBytes, 3 * MIB);
		sketch.publishMemory(MemoryFigure.ShadowLimitBytes, 16 * MIB);
		sketch.publishMemory(MemoryFigure.Pixels, 640 * 360);
		sketch.publishMemory(MemoryFigure.PixelLimit, 2560 * 1440);
		for (let frame = 31; frame <= 60; frame++) writeFrame(recorders, frame);
		window.update();
		const lines = statsText(overlayFigures(window.stats, NO_PAGE_FIGURES)).split('\n');
		expect(lines.filter((line) => line.startsWith('limit'))).toEqual([
			'limit  textures 8.0 of 256.0 MiB',
			'limit  geometry 2.5 MiB, no limit',
			'limit  shadow maps 3.0 of 16.0 MiB',
			'limit  pixels 230.4 k of 3.69 M',
		]);
	});

	it('lists the memory register by area, with the bytes each reserves, uses and has used at most', () => {
		const { recorders, window } = setUp();
		const report = new Float64Array(MEMORY_AREA_COUNT * MEMORY_AREA_VALUES);
		const scene = MEMORY_AREA_NAMES.indexOf('scene') * MEMORY_AREA_VALUES;
		report.set([8 * MIB, 6 * MIB, 7 * MIB], scene);
		const uploads = MEMORY_AREA_NAMES.indexOf('upload arenas') * MEMORY_AREA_VALUES;
		report.set([1 * MIB, 0.5 * MIB, 1 * MIB], uploads);
		recorders[0]?.publishMemoryRegister(report);
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame);
		window.update();
		expect(window.stats.memoryAreas).toEqual(Array.from(report));
		const areas = overlayFigures(window.stats, NO_PAGE_FIGURES).memoryAreas;
		expect(areas?.[MEMORY_AREA_NAMES.indexOf('scene')]).toEqual({
			name: 'scene',
			reservedBytes: 8 * MIB,
			usedBytes: 6 * MIB,
			peakBytes: 7 * MIB,
		});
		const lines = statsText(overlayFigures(window.stats, NO_PAGE_FIGURES)).split('\n');
		expect(lines).toContain('memory register  used / reserved / peak');
		expect(lines).toContain('  scene           6.0 MiB  8.0 MiB  7.0 MiB');
		expect(lines).toContain('  upload arenas   0.5 MiB  1.0 MiB  1.0 MiB');
	});

	it('leaves the memory register out where no page asked for a report', () => {
		const { recorders, window } = setUp();
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame);
		window.update();
		expect(overlayFigures(window.stats, NO_PAGE_FIGURES).memoryAreas).toBeUndefined();
		expect(statsText(overlayFigures(window.stats, NO_PAGE_FIGURES))).not.toContain(
			'memory register',
		);
	});

	it('shows large counts in thousands and millions, and a page figure still being measured', () => {
		const lines = statsText({
			heading: 'three.js WebGLRenderer',
			frames: 30,
			presentedFps: 60,
			completedFps: null,
			cpuMs: 4,
			threads: [{ name: 'main', busyMs: 4 }],
			gpuMs: 3.25,
			gpuSteps: [],
			drawCalls: 120,
			uploadBytes: null,
			triangles: 2_345_678,
			objects: 15_000_000,
			memory: {
				wasmBytes: null,
				gpuTextureBytes: null,
				gpuBufferBytes: null,
				jsHeapBytes: null,
				page: { bytes: null, browserBytes: null },
			},
			mainThread: { seconds: 5, longTasks: 0, longestTaskMs: 0, inputDelayMs: null },
		}).split('\n');
		expect(lines).toEqual([
			'three.js WebGLRenderer',
			'60.0 fps presented',
			'busiest thread 4.00 ms per frame',
			'main  4.00 ms',
			'gpu 3.25 ms per frame',
			'draw calls 120',
			'triangles 2.35 M  objects 15.00 M',
			'memory  wasm n/a  js heap n/a',
			'gpu memory  textures n/a  buffers n/a',
			'page memory measuring',
			'main thread 5 s  long tasks 0  input delay n/a',
		]);
	});
});

describe('FrameStatsWindow counts', () => {
	it('leaves out of the triangles and objects the frames that do not know them', () => {
		const { recorders, window } = setUp();
		// The first frames sample before the GPU-culled draws' counts come back.
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame, 1, frame > 5);
		window.update();
		expect(window.stats.triangles).toBe(1536);
		expect(window.stats.objects).toBe(40);
		expect(window.stats.drawCalls).toBe(12);
	});
});

describe('FrameStatsWindow GPU time', () => {
	it('names each timed pass by its scope, over the frames that timed it', () => {
		const { buffer, recorders, window } = setUp();
		const gpu = new FrameRecorder(buffer, Role.Gpu);
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame);
		gpu.begin(11);
		gpu.gpuPasses(4, 0b1110);
		gpu.gpuTick(1);
		// Copies, then three passes: the opaque pass, bloom's second step, and the final pass. The
		// frame's fourth pass left no time, and stays out of the list.
		gpu.gpuTime(0, 0.2);
		gpu.gpuTime(1, 2);
		gpu.gpuScope(0, SCOPE_OPAQUE);
		gpu.gpuTime(2, 1);
		gpu.gpuScope(1, SCOPE_BLOOM | (1 << 16));
		gpu.gpuTime(3, 3);
		gpu.gpuScope(2, SCOPE_FINAL);
		gpu.commit(4);
		window.update();
		expect(window.stats.gpuSteps.map((step) => step.name)).toEqual([
			'copies',
			'opaque',
			'bloom 2',
			'final',
		]);
		const times = window.stats.gpuSteps.map((step) => step.ms);
		expect(times[0]).toBeCloseTo(0.2, 6);
		expect(times.slice(1)).toEqual([2, 1, 3]);
		// The opaque pass of the camera's view is place 0.
		expect(window.stats.gpuSteps[1]?.place).toBe(0);
	});

	it('keeps the passes after those timed one by one apart from the last timed pass', () => {
		const { buffer, recorders, window } = setUp();
		const gpu = new FrameRecorder(buffer, Role.Gpu);
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame);
		gpu.begin(11);
		const timed = GPU_TIMED_PASSES;
		gpu.gpuPasses(timed + 2, 0xffffffff);
		gpu.gpuTick(1);
		gpu.gpuTime(0, 0.2);
		// Every timed pass has its own scope and time, then two later passes share one figure.
		let own = 0;
		for (let pass = 0; pass < timed; pass++) {
			const ms = pass + 1;
			own += ms;
			gpu.gpuTime(1 + pass, ms);
			gpu.gpuScope(pass, SCOPE_OPAQUE | (pass << 16));
		}
		gpu.gpuLater(4.5);
		gpu.commit(0.2 + own + 4.5);
		window.update();
		const steps = window.stats.gpuSteps;
		expect(steps.length).toBe(timed + 2);
		expect(steps[0]?.name).toBe('copies');
		expect(steps[1]?.name).toBe('opaque');
		expect(steps[2]?.name).toBe('opaque 1');
		// The last timed pass reads its own time, and the passes after it the figure they share.
		expect(steps[timed]?.name).toBe(`opaque ${timed - 1}`);
		expect(steps[timed]?.ms).toBe(timed);
		expect(steps[timed + 1]?.name).toBe('later passes');
		expect(steps[timed + 1]?.ms).toBe(4.5);
		// The copies, the timed passes and the later passes cover the frame: their times add up.
		const total = steps.reduce((sum, step) => sum + step.ms, 0);
		expect(total).toBeCloseTo(window.stats.gpuMs as number, 4);
		expect(window.stats.gpuMs).toBeCloseTo(0.2 + own + 4.5, 4);
	});

	it('keeps the later passes of a window whose newest record did not time them', () => {
		const { buffer, recorders, window } = setUp();
		const gpu = new FrameRecorder(buffer, Role.Gpu);
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame);
		// The first record has more than the timed limit, with its 64 timed passes and a 5 ms later
		// span; the newest record has 10 passes and no later span.
		gpu.begin(11);
		gpu.gpuPasses(GPU_TIMED_PASSES + 2, 0xffffffff, 0b11);
		gpu.gpuTick(1);
		gpu.gpuTime(0, 0.1);
		for (let pass = 0; pass < GPU_TIMED_PASSES; pass++) {
			gpu.gpuTime(1 + pass, 1);
			gpu.gpuScope(pass, SCOPE_OPAQUE | (pass << 16));
		}
		gpu.gpuLater(5);
		gpu.commit(0.1 + GPU_TIMED_PASSES + 5);
		gpu.begin(12);
		gpu.gpuPasses(10, 0x3ff, 0);
		gpu.gpuTick(1);
		gpu.gpuTime(0, 0.1);
		for (let pass = 0; pass < 10; pass++) {
			gpu.gpuTime(1 + pass, 1);
			gpu.gpuScope(pass, SCOPE_OPAQUE | (pass << 16));
		}
		gpu.gpuLater(UNTIMED);
		gpu.commit(0.1 + 10);
		window.update();
		const steps = window.stats.gpuSteps;
		expect(steps.find((step) => step.name === 'later passes')?.ms).toBeCloseTo(5, 5);
		expect(steps.find((step) => step.name === 'copies')?.ms).toBeCloseTo(0.1, 5);
		expect(steps.some((step) => step.name === `opaque ${GPU_TIMED_PASSES - 1}`)).toBe(true);
	});

	it('names a pass by its role whatever place it holds in the frame, over the frames that timed it', () => {
		const { buffer, recorders, window } = setUp();
		const gpu = new FrameRecorder(buffer, Role.Gpu);
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame);
		const role = (name: string, place = 0) => {
			const code = PASS_ROLE_NAMES.indexOf(name);
			if (code < 0) throw new Error(`no pass role ${name}`);
			return (code | (place << PASS_ROLE_PLACE_SHIFT)) >>> 0;
		};
		/** One timed frame: copies, then each pass of its role, label, scope and time. */
		const timedFrame = (frame: number, passes: { role: number; scope: number; ms: number }[]) => {
			gpu.begin(frame);
			gpu.gpuPasses(passes.length, 0xffffffff);
			gpu.gpuTick(1);
			gpu.gpuTime(0, 0.1);
			passes.forEach(({ role: label, scope, ms }, pass) => {
				gpu.gpuTime(1 + pass, ms);
				gpu.gpuPassRole(pass, label);
				gpu.gpuScope(pass, scope);
			});
			gpu.commit(0.1 + passes.reduce((sum, pass) => sum + pass.ms, 0));
		};
		const shadow = SCOPE_SHADOW | (2 << 16);
		// The second frame leaves out a pass that the first has, so the passes after it move.
		timedFrame(11, [
			{ role: role('opaque'), scope: SCOPE_OPAQUE, ms: 2 },
			{ role: role('shadow cascade', 2), scope: shadow, ms: 1 },
		]);
		timedFrame(12, [
			{ role: role('opaque'), scope: SCOPE_OPAQUE, ms: 4 },
			{ role: role('still cascade', 2), scope: shadow, ms: 3 },
		]);
		window.update();
		const steps = window.stats.gpuSteps;
		expect(steps.map((step) => step.name)).toEqual([
			'copies',
			'opaque',
			'shadow cascade 2',
			'still cascade 2',
		]);
		expect(steps.map((step) => step.ms)).toEqual([
			expect.closeTo(0.1, 5),
			expect.closeTo(3, 5),
			expect.closeTo(1, 5),
			expect.closeTo(3, 5),
		]);
		// The still cascade keeps its own step beside the cascade's, though they share a scope, and
		// each names the render pass that a feature matches by its place.
		expect(steps[2]?.place).toBe(2);
		expect(steps[3]?.place).toBe(2);
	});

	it('leaves an untimed pass out of its step’s mean, so a step never reads negative', () => {
		const { buffer, recorders, window } = setUp();
		const gpu = new FrameRecorder(buffer, Role.Gpu);
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame);
		// Two records left the pass untimed and one timed it at 1 ms. The untimed figures add
		// nothing to the mean, so the step reads 1 ms rather than a negative sum over one record.
		for (const [frame, ms] of [
			[10, UNTIMED],
			[11, UNTIMED],
			[12, 1],
		] as const) {
			gpu.begin(frame);
			gpu.gpuPasses(1, 0b1);
			gpu.gpuTime(1, ms);
			gpu.gpuScope(0, SCOPE_OPAQUE);
			gpu.commit(4);
		}
		window.update();
		const step = window.stats.gpuSteps.find((figure) => figure.name === 'opaque');
		expect(step?.ms).toBe(1);
	});

	it('keeps the GPU time of the last window that held a timed frame', () => {
		const { buffer, recorders, window } = setUp();
		const gpu = new FrameRecorder(buffer, Role.Gpu);
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame);
		gpu.begin(11);
		gpu.gpuTick(65_536);
		gpu.commit(4);
		window.update();
		expect(window.stats.gpuMs).toBe(4);
		// The step between the timestamps is the divisor of the per-frame steps.
		expect(window.stats.gpuStepMs).toBeCloseTo(0.065536, 9);
		for (let frame = 31; frame <= 60; frame++) writeFrame(recorders, frame);
		window.update();
		expect(window.stats.gpuMs).toBe(4);
		expect(window.stats.gpuStepMs).toBeCloseTo(0.065536, 9);
		const logged = JSON.parse(JSON.stringify(window.stats));
		expect(logged.gpuMs).toBe(4);
		expect(logged.gpuStepMs).toBeCloseTo(0.065536, 9);
	});

	it('reports no step when the times look exact', () => {
		const { buffer, recorders, window } = setUp();
		const gpu = new FrameRecorder(buffer, Role.Gpu);
		for (let frame = 1; frame <= 30; frame++) writeFrame(recorders, frame);
		gpu.begin(11);
		gpu.gpuTick(1);
		gpu.commit(4);
		window.update();
		expect(window.stats.gpuStepMs).toBeNull();
	});
});

describe('the overlay target and colors', () => {
	it("explains the target against the display's rate in its symbol's words", () => {
		expect(targetTip(60, 0)).toBe(
			"The display's rate is not measured yet, so the engine defends 60 fps for now.",
		);
		const full = targetTip(120, 120);
		expect(full).toStartWith("The engine defends the display's full rate, 120 fps.");
		expect(full).toEndWith("Each bar's mark is 8.3 ms.");
		const floor = targetTip(60, 120);
		expect(floor).toStartWith('The display runs at 120 Hz');
		expect(floor).toContain('It defends 60 fps.');
		expect(floor).toContain("Each bar's dark mark is 16.7 ms, and its faint mark is 8.3 ms.");
		expect(floor).toEndWith('The targetFps option raises the target.');
	});

	it('colors work green below 80% of the interval, amber up to it, and red past it', () => {
		expect([10, 13.2, 13.4, 16.6, 16.7, 17].map((ms) => workLevel(ms, 16.6))).toEqual([
			'ok',
			'ok',
			'warn',
			'warn',
			'bad',
			'bad',
		]);
	});

	it('colors the frame rate green from 90% of the target, amber from 75%, and red below', () => {
		expect([60, 54, 53.9, 45, 44.9].map((fps) => rateLevel(fps, 60))).toEqual([
			'ok',
			'ok',
			'warn',
			'warn',
			'bad',
		]);
	});

	it('steps a bar from empty to full, and adds memory up in tenths of a MiB', () => {
		expect([-1, 0, 0.002, 0.256, 1, 2.5].map(widthStep)).toEqual([0, 0, 0, 51, 200, 200]);
		expect(tenthsOfMib(64 * 1024 * 1024)).toBe(640);
		expect(tenthsOfMib(1.26 * 1024 * 1024)).toBe(13);
	});

	it("splits a thread's time into the sketch's code and the engine's work", () => {
		expect(codeMs({ name: 'sketch-worker', busyMs: 2, phases: { update: 0.5, record: 1 } })).toBe(
			0.5,
		);
		expect(codeMs({ name: 'render-worker', busyMs: 1, phases: { replay: 0.8 } })).toBe(0);
		expect(codeMs({ name: 'main', busyMs: 0.4, phases: { update: 0.5 } })).toBe(0.4);
	});

	it('finds each thread of the work bars, with the job workers as their slowest', () => {
		const threads = new WorkThreads();
		threads.update([
			{ name: 'sketch-worker', busyMs: 2 },
			{ name: 'render-worker', busyMs: 1 },
			{ name: 'job-0', busyMs: 0.5 },
			{ name: 'job-1', busyMs: 0.9 },
			{ name: 'job-2', busyMs: 0.7 },
		]);
		expect(threads.sketch?.busyMs).toBe(2);
		expect(threads.drawing?.busyMs).toBe(1);
		expect(threads.page).toBeUndefined();
		expect(threads.jobs).toBe(3);
		expect(threads.slowestJob?.name).toBe('job-1');
		threads.update([{ name: 'main', busyMs: 3 }]);
		expect([threads.sketch, threads.drawing, threads.slowestJob, threads.jobs]).toEqual([
			undefined,
			undefined,
			undefined,
			0,
		]);
		expect(threads.page?.busyMs).toBe(3);
	});

	it('puts the thread that runs the sketch and draws on one bar, with the drawing last', () => {
		const threads = new WorkThreads();
		const both = {
			name: 'sketch-worker',
			busyMs: 6,
			phases: { update: 1, upload: 0.5, replay: 2 },
		};
		threads.update([both, { name: 'job-0', busyMs: 1 }], 'sketch-worker');
		expect(threads.both).toBe(both);
		expect(threads.sketch).toBeUndefined();
		expect(drawingMs(both)).toBe(2.5);
		expect(
			drawingMs({ name: 'main', busyMs: 1, phases: { update: 0.8, replay: 0.5 } }),
		).toBeCloseTo(0.2);
	});

	it('names the bar furthest past the target, or the work outside the engine', () => {
		const threads = new WorkThreads();
		threads.update([
			{ name: 'sketch-worker', busyMs: 18 },
			{ name: 'render-worker', busyMs: 12 },
			{ name: 'job-0', busyMs: 20 },
		]);
		expect(threads.heldBackBy(16.7, 19)).toBe('Jobs');
		expect(threads.heldBackBy(16.7, 25)).toBe('GPU');
		expect(threads.heldBackBy(25, 24)).toBe('outside the engine');
		threads.update([{ name: 'main', busyMs: 30 }], 'main');
		expect(threads.heldBackBy(16.7, null)).toBe('Sketch + drawing');
	});
});

describe('the overlay tabs', () => {
	it('names four sections in reading order', () => {
		expect(STATS_TABS).toEqual(['frame', 'memory', 'steps', 'systems']);
		expect(STATS_TABS.map((tab) => TAB_LABELS[tab])).toEqual([
			'Frame',
			'Memory',
			'Steps',
			'Systems',
		]);
	});

	it('shows one section at a time, and leaves the others hidden', () => {
		const tabs = new TabSelection();
		const shown = () => STATS_TABS.filter((tab) => tabs.visible(tab));
		expect(shown()).toEqual(['frame']);
		expect(tabs.select('memory')).toBe(true);
		expect(shown()).toEqual(['memory']);
		// The chosen tab stays chosen when it is chosen again.
		expect(tabs.select('memory')).toBe(false);
		expect(tabs.tab).toBe('memory');
		expect(tabs.select('systems')).toBe(true);
		expect(shown()).toEqual(['systems']);
	});

	it('moves with the arrow keys and wraps at the ends', () => {
		const tabs = new TabSelection();
		expect(tabs.move(1)).toBe('memory');
		expect(tabs.move(-1)).toBe('frame');
		expect(tabs.move(-1)).toBe('systems');
		expect(tabs.move(1)).toBe('frame');
	});

	it('keeps one panel width for every tab, and sets no height of its own', () => {
		// The card's height is its tab's content, which the browser test measures; this pins the
		// width that the style sheet sets.
		expect(STATS_PANEL_WIDTH).toBe(360);
	});
});
