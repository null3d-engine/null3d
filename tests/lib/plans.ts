// Plans for the runner page, how each page's result is judged, and how a runner's results add up
// to a report. A plan item says which page to open with which switches, and what to check in the
// page's result.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	BASELINE_PAIR,
	type BenchPageKind,
	type BenchScene,
	compareFrames,
	comparisonName,
	decodeHoldResult,
	differenceText,
	gpuApiOf,
	gpuApiOfPage,
	type HoldFrame,
	holdPagePath,
	isNull3dPage,
	JOBS_PAGES,
	namesAntialias,
	PARITY_SCENES,
	TIERS as PARITY_TIERS,
	type PagePair,
	pagePath,
	parityFiles,
	passesWithBaseline,
	REFERENCE_ANTIALIAS_SWITCH,
	REFERENCE_PRESET_SWITCH,
	SCENE_CODE,
	type StoredBaselines,
	TIER_PAIRS,
} from '../../bench/lib/parity.ts';
import {
	type BenchResult,
	benchReport,
	type SummaryRow,
	summaryRow,
	type VisualFigures,
} from '../../bench/lib/report.ts';
import {
	groupSamples,
	judgeLoad,
	STARTUP_LEGEND,
	type StartupResult,
	startupProblems,
	startupTable,
} from '../../bench/lib/startup.ts';
import { SCENE_COUNTS, visualPagePath } from '../../bench/lib/visual.ts';
import {
	SOAK_SAMPLE_SECONDS,
	SOAK_TABLE_HEAD,
	type SoakMode,
	type SoakReport,
	soakProblems,
	soakRow,
} from '../../bench/pages/lib/device-soak.ts';
import { summarizeTrace } from '../../bench/pages/lib/trace.ts';
import { MEASURE_SECONDS, WARMUP_SECONDS } from '../../bench/scenes/spec.ts';
import { DEMOS, sketchPath } from '../../examples/demos.ts';
import { STOP_TIMEOUT_MS } from '../../packages/engine/src/page/stop-jobs.ts';
import {
	choosePreset,
	type DeviceHints,
	deviceKind,
} from '../../packages/engine/src/quality/chooser.ts';
import type { Tier as EngineTier } from '../../packages/engine/src/shared/tier.ts';
import { sampleUrl } from '../../tools/lib/sample-url.ts';
import { IMAGE_RUNS, manifestRun } from '../image/manifest.ts';
import { type AnimationResult, animationProblems } from '../pages/lib/animation.ts';
import { distanceLabel, PRECISION, type PrecisionFacts } from '../pages/lib/depth-precision.ts';
import {
	GOVERNOR_STAGES,
	type GovernorResult,
	type GovernorStage,
	governorSummary as governorLine,
	governorProblems,
} from '../pages/lib/governor.ts';
import { type JitterResult, jitterProblems } from '../pages/lib/jitter.ts';
import { type OcclusionTurnsResult, occlusionTurnsProblems } from '../pages/lib/occlusion.ts';
import {
	framesInFlight,
	type OverloadResult,
	type OverloadStep,
	ratesParted,
} from '../pages/lib/overload.ts';
import { ROOM_KEPT, ROOM_LOST_ONCE } from '../pages/lib/room.ts';
import {
	COVER_SET,
	MULTI_DRAW_EXTENSION,
	type ShaderSet,
	skippedForNoMultiDraw,
} from '../pages/lib/shader-list.ts';
import {
	frameSaving,
	pathTiming,
	SKINNING_CASCADES,
	SKINNING_CHARACTERS,
	type SkinningGpu,
	type SkinningPath,
	type SkinningResult,
	skinningPaths,
	skinningProblems,
} from '../pages/lib/skinning.ts';
import {
	GROWTH_TABLE_HEAD,
	type GrowthKind,
	growthProblems,
	growthRow,
} from '../pages/lib/tab-memory.ts';
import { type CaptureResult, captureProblems } from './capture-checks.ts';
import {
	ENGINE_MODES,
	type EngineMode,
	type EngineResult,
	engineProblems,
	jobWorkersProblem,
	type SameCanvasResult,
	sameCanvasProblems,
	THREADED_MODES,
} from './engine-checks.ts';
import { type GeneratorResult, generatorReport } from './environment-generator-checks.ts';
import {
	type FadingLeavesResult,
	fadingLeavesNote,
	fadingLeavesProblems,
} from './fading-leaves.ts';
import { type FirstDrawResult, firstDrawNote, firstDrawProblems } from './first-draw-checks.ts';
import {
	type GpuPath,
	type MissingAllowed,
	NONE_MISSING,
	skippedForBrowser,
	skippedForImages,
	skippedPath,
} from './gpu-paths.ts';
import { type HeadroomCheck, headroomProblems } from './headroom-check.ts';
import {
	borrowedRun,
	type HarnessDirs,
	type ImageRun,
	imageProblems,
	pictureCover,
} from './images.ts';
import { JITTER_TABLE_HEAD, jitterRows, saveJitterResult } from './jitter-checks.ts';
import { type Ktx2Result, ktx2FormatsNote, ktx2Problems } from './ktx2-checks.ts';
import { BENCH_BUILD, type Load, type LoadKind, loadPath, runnerKey } from './load-routes.ts';
import { type MipLevelsResult, mipLevelsNote, mipLevelsProblems } from './mip-levels-checks.ts';
import {
	type ObjectGrowthCheck,
	type ObjectGrowthResult,
	objectGrowthPlan,
	objectGrowthProblems,
} from './object-growth.ts';
import { type OcclusionS6Check, occlusionS6Plan, saveOcclusionS6Images } from './occlusion-s6.ts';
import { fallbackSeconds, measuredSeconds } from './page-times.ts';
import {
	HEAVY_SPHERES,
	heavyCheckProblems,
	PRESET_CHANGE,
	type PresetChangeResult,
	type PresetMode,
	presetChangeProblems,
	presetChangeSwitches,
	roundText,
} from './preset-checks.ts';
import {
	failureText,
	type ItemResult,
	lastSteps,
	type PlanFlags,
	type PlanItem,
	slug,
} from './runs.ts';
import { coverParts, mostCoverPrograms } from './shader-cover.ts';
import { glslProgramCountOf } from './shader-programs.ts';
import { type SkinPassResult, skinPassNote, skinPassProblems } from './skin-pass-checks.ts';
import { type StatsResult, statsProblems } from './stats-checks.ts';
import {
	type StorageSpeedCheck,
	type StorageSpeedResult,
	storageSpeedPlan,
	storageSpeedProblems,
} from './storage-speed.ts';
import { progressName, REST_AFTER_TAB_END_SECONDS } from './tab-end.ts';
import { type Texture4096Result, texture4096Problems } from './texture-4096-checks.ts';
import {
	type TextureCacheCheck,
	type TextureCacheResult,
	textureCacheNeeds,
	textureCachePlan,
	textureCacheProblems,
} from './texture-cache.ts';
import {
	type VideoTextureResult,
	videoTextureNote,
	videoTextureProblems,
} from './video-texture-checks.ts';
import {
	saveVisualResult,
	VISUAL_LIMITS,
	type VisualResult,
	visualProblems,
} from './visual-checks.ts';
import { type WarmUpResult, warmUpProblems } from './warm-up-checks.ts';
import {
	WARM_UP_TABLE_HEAD,
	type WarmUpLoads,
	type WarmUpTimeResult,
	warmUpTimeProblems,
	warmUpTimeRow,
} from './warm-up-time.ts';

/** The GPU interface that a page draws with. */
export type Tier = 'webgpu' | 'webgl2';

export type Check =
	| { kind: 'capabilities' }
	| { kind: 'capabilities-reload'; first: string }
	| { kind: 'isolation' }
	| { kind: 'image'; run: ImageRun }
	/**
	 * One page drawn twice in a row: the first draw is its first use of its programs in that
	 * browser session, and the second reuses them. The pair tells a loss that belongs to the first
	 * use from one that strikes a warm page too.
	 */
	| { kind: 'warm-page'; half: 'cold' | 'warm' }
	| { kind: 'shaders' }
	| { kind: 'shader-library'; tier: Tier }
	| { kind: 'engine'; tier: Tier; mode: EngineMode }
	| { kind: 'capture'; tier: Tier; mode: EngineMode }
	/** The KTX2 page: each file becomes the compressed format that the device supports. */
	| { kind: 'ktx2'; tier: Tier }
	/** The 4096 texture page: its size, format, levels, contrast and upload frames. */
	| { kind: 'texture-4096'; tier: Tier }
	/**
	 * The shared memory page: engines that start and stop on the page, or that start in frames
	 * that the page removes while they run, more of them than the browser has room for at once.
	 */
	| { kind: 'restarts'; mode: EngineMode; start: RestartStart }
	/**
	 * The failures page: engines that follow one another on one canvas, as React's StrictMode starts
	 * them, with the first start destroyed once it resolves (`then`) or cancelled (`abort`).
	 */
	| { kind: 'same-canvas'; tier: Tier; mode: EngineMode; pattern: SameCanvasPattern }
	| { kind: 'memory'; maximumMiB: number }
	| { kind: 'room'; maximumMiB: number }
	| { kind: 'uploads'; tier: Tier }
	/** The mip levels page: each way of making mip levels on WebGL2, read back level by level. */
	| { kind: 'mip-levels' }
	/**
	 * The recording page: a device records its own session, with the keyboard, a touch and a long
	 * frame, and publishes the recording with the frame lines that the sketch saw. A test on the
	 * computer replays the file and compares the lines.
	 */
	| { kind: 'record' }
	/** The video texture page: a video on the page shown on a surface, within the upload budget. */
	| { kind: 'video-texture'; tier: Tier }
	/** The environment generator page: the built-in room made on the GPU, read back level by level. */
	| { kind: 'environment-generator'; tier: Tier }
	/** The skinning pass page: the WebGPU skinning shader on fixed meshes, read back and drawn. */
	| { kind: 'skin-pass'; tier: Tier }
	/** The first-draw page: a device's first pass of indirect draws, bare and after the engine's. */
	| { kind: 'first-draw'; tier: Tier }
	/** The fading-leaves page: whether the driver builds the plants' shader that cuts out and fades leaves. */
	| { kind: 'fading-leaves'; tier: Tier }
	| { kind: 'quality' }
	/** The quality page with a scene too heavy for the GPU: the calibration lowers the preset. */
	| { kind: 'preset-check' }
	/** A change of preset that needs a new pipeline draws no frame without it. */
	| { kind: 'preset-change'; tier: Tier }
	/** The warm-up page: pipelines build before the first frame, and a warm-up during play. */
	| { kind: 'warm-up'; tier: Tier }
	| { kind: 'stats'; tier: Tier }
	| { kind: 'hold'; tier: Tier }
	| { kind: 'parity'; tier: Tier; scene: BenchScene; pair: PagePair }
	| {
			kind: 'bench';
			tier: Tier;
			scene: BenchScene;
			page: BenchPageKind;
			jobs?: number;
			reflection?: ReflectionSize;
			/** The page switches that a comparison varies, which name its row of the summary. */
			variant?: string;
			/** A showcase scene's sustained run, which must hold its target frame rate. */
			sustained?: true;
			/** What a run from a stored calibration result must show of lasting headroom. */
			headroom?: HeadroomCheck;
	  }
	/** The visual page of a benchmark scene: its shadow figures and frames, on one GPU path. */
	| { kind: 'visual'; tier: Tier; scene: BenchScene }
	/** The GPU-bound page, with the ?queue= setting it ran with, if any. */
	| { kind: 'overload'; tier: Tier; queue?: string }
	/** The quality governor's stress test: one stage on one GPU path. */
	| { kind: 'governor'; tier: Tier; stage: GovernorStage }
	/** A skinning page, on WebGL2 or on WebGPU's core path, with its crowd and its cascades. */
	| { kind: 'skinning'; tier: SkinningGpu; characters: number; cascades: number }
	/** The effect cost page: an effect off and on in turns, at one render scale. */
	| { kind: 'effect'; effect: CostedEffect; tier: Tier; scale: number }
	/** The environment cost page: the built-in room off and on in turns, over layers of planes. */
	| { kind: 'environment'; tier: Tier }
	/** The grass cost page: a field of blades still and swaying by their row values, in turns. */
	| { kind: 'grass'; tier: Tier }
	/** The alpha-mask cost page: masked lit quads opaque and masked in turns, with and without MSAA. */
	| { kind: 'alpha-mask'; tier: Tier; antialias: 'msaa' | 'none' }
	/** The impostor cost page: a full view of cards hidden and shown in turns. */
	| { kind: 'impostor-cost'; tier: Tier }
	/** The cluster cost page: a tree of cluster patches timed at three distances. */
	| { kind: 'cluster'; tier: Tier }
	/** The level-of-detail cost page: 40,000 pines timed with every tree at its base mesh and at its level. */
	| { kind: 'lod'; tier: Tier }
	/**
	 * A development page that only reports what it found, such as the two-step probe: its result
	 * holds the figures, and nothing judges them.
	 */
	| { kind: 'probe'; tier: Tier }
	/** A showcase as a visitor's small tablet starts it, which must play within its memory budget. */
	| { kind: 'playable'; tier: Tier; demo: SmallTabletDemo }
	/** The sky map cost page: each stage of a sky map's refresh, timed on one GPU path. */
	| { kind: 'sky-map'; tier: Tier }
	/** The sky refresh page: the frames from a sun move until the sky's light follows it. */
	| { kind: 'sky-refresh'; tier: Tier }
	/**
	 * The sky layer light page: a green layer's arrival in the reflections and in the light that the
	 * sky's map gives the scene, and its departure.
	 */
	| { kind: 'sky-layer'; tier: Tier }
	/**
	 * The room light page: an environment asked for during play, the built-in room or an HDR file,
	 * whose every frame must show its light; it times the load.
	 */
	| { kind: 'environment-load'; tier: Tier }
	/** The occlusion cost page: the city with software occlusion culling off and on in turns. */
	| { kind: 'occlusion' }
	/** The GPU occlusion page: frames culled against unculled, then the culling off and on in turns. */
	| { kind: 'gpu-occlusion' }
	/** The large-world jitter page: flights at the origin and far from it, on one GPU path. */
	| { kind: 'jitter'; tier: Tier }
	/** The specular shimmer page: highlight flicker against a supersampled row of the same frames. */
	| { kind: 'shimmer'; tier: Tier }
	/** The animation page, which times the core's animation step on the job workers for a crowd. */
	| { kind: 'animation'; characters: number }
	/** A load of the startup build; `first` marks the first warm load, which fills the cache. */
	| { kind: 'startup'; mode: EngineMode; load: LoadKind; first?: true }
	/** The tab memory page, which grows one kind of memory until something gives. */
	| { kind: 'tab-memory'; growth: GrowthKind; tier?: Tier; round: number }
	/** A benchmark scene played for many minutes and measured once a minute. */
	| { kind: 'soak'; tier: Tier; scene: BenchScene; minutes: number }
	/** The scene page after a simulated GPU loss: the engine must draw the whole scene again. */
	| { kind: 'recovery'; tier: Tier; run: ImageRun }
	/** The warm-up time page with a scene's sketch, with fresh shaders or with those compiled before. */
	| { kind: 'warm-up-time'; tier: Tier; scene: string; fresh: boolean }
	/** A load of the texture cache page with the city's textures, with the cache off or on. */
	| TextureCacheCheck
	/** The storage speed page: the storage allowance and each browser store's speed. */
	| StorageSpeedCheck
	/** The object growth page's timing mode: the create calls that grow the scene's object tables. */
	| ObjectGrowthCheck
	/** S6's occlusion turns at one preset and one occlusion buffer size, for T-36. */
	| OcclusionS6Check;

/** What judging can reach besides the result itself. */
export interface JudgeContext {
	/** Another item's result from the same runner in the same run. */
	resultOf(id: string): ItemResult | undefined;
	/** The last progress that the judged page posted, for a page that may end its tab. */
	progress?: ItemResult;
	/** The folder for images that judging saves, such as parity diffs. */
	imageDir: string;
	/** Baselines measured on a device that draws with both of three.js's renderers. */
	storedBaselines?: StoredBaselines;
	/** Records a finding that neither passes nor fails the result, such as a changed list order. */
	note?(text: string): void;
	/** The runner whose results these are, and its device, where image tests find their references. */
	runner?: { name: string; device: string };
	/** Brave only: the state of its Shields, or null when the run did not record it. */
	braveShields?: 'on' | 'off' | null;
	/** Where image tests find references and save candidates, when not in the repository's folders. */
	harnessDirs?: HarnessDirs;
}

const TEST_PAGES = '/tests/pages/';
const TIERS: readonly Tier[] = ['webgpu', 'webgl2'];
/** How the failures page ends the first of the engines that it starts on one canvas. */
const SAME_CANVAS_PATTERNS = ['then', 'abort'] as const;
type SameCanvasPattern = (typeof SAME_CANVAS_PATTERNS)[number];
/** How long a benchmark page may take to publish its hold frame on a slow device. */
const HOLD_TIMEOUT_SECONDS = 60;
/**
 * How long the restart page may take: two rounds, each of starts and stops past the most room seen,
 * which took up to 4 minutes with their waits in Safari on CI's Mac. A round's starts may wait 30 s
 * in all for the browser to free memory, and its counts of the room 91 s for it to come back. The
 * second round runs only when the room did not come back.
 */
const RESTARTS_TIMEOUT_SECONDS = 600;
/**
 * The thread modes whose engines start in frames that the restart page removes while they run.
 * With the sketch on the main thread, Safari on a Mac still lost 1 or 2 places for shared memory in
 * some runs of 100 such frames, so that mode stays out until the cause is known.
 */
const FRAME_RESTART_MODES = THREADED_MODES.filter((mode) => mode.sketchThread === 'worker');
/**
 * The thread modes where a worker draws. When the engine stops, that worker stays with the canvas
 * for the next engine, so the restart page also stops engines whose canvas stays in the page, or
 * whose frame the page removes only after the stop, as the runner page does with every test page.
 */
const KEPT_WORKER_MODES = THREADED_MODES.filter((mode) => mode.renderThread !== 'main');

/** The result text of an item that the runner page never reached. */
export const NO_RESULT = 'no result; the runner stopped before this page';

/**
 * The runner page's item for a test page with these switches, of which empty ones are left out. With
 * a load, the page comes from the production build, under that load's address prefix.
 */
function pageItem(
	id: string,
	page: string,
	check: Check,
	{
		switches = [],
		timeoutSeconds = 30,
		load,
		ownTab = false,
	}: {
		switches?: readonly string[];
		timeoutSeconds?: number;
		load?: Load;
		ownTab?: boolean;
	} = {},
): PlanItem<Check> {
	const query = switches.filter(Boolean).join('&');
	const file = `${TEST_PAGES}${page}.html${query ? `?${query}` : ''}`;
	return {
		id,
		path: load ? loadPath(load, file.slice(1)) : file,
		timeoutSeconds,
		check,
		...(ownTab && { ownTab: true as const }),
	};
}

/**
 * The runner page's item for the engine test page with these switches, measured for 2 seconds: the
 * development page, or with a load, the production build. The engine check limits the time between
 * frames, so with that check the page's frame stays on top of the runner page's report.
 */
function engineItem(
	id: string,
	switches: readonly string[],
	check: Check,
	load?: Load,
): PlanItem<Check> {
	return {
		...pageItem(id, 'engine', check, {
			switches: [...switches, 'seconds=2'],
			timeoutSeconds: 45,
			load,
		}),
		...(check.kind === 'engine' && { timesFrames: true as const }),
	};
}

/** Switches of a timed run of a benchmark page, each left out when undefined. */
export interface BenchSwitches {
	/** The warm-up and the measured seconds, or undefined for the protocol's times. */
	seconds?: number;
	/** The instance count, or undefined for the scene's default. */
	n?: number;
	/** The job workers a null3D page starts, or undefined for the engine's own count. */
	jobs?: number;
	/** True makes a null3D page capture a PNG file of its frame after the measured seconds. */
	capture?: boolean;
	/** S1's water with a reflection pass of this share of the render size, or undefined for none. */
	reflection?: ReflectionSize;
	/**
	 * More page switches, such as `antialias=msaa`, for a comparison of settings. They name the
	 * page's row of the summary.
	 */
	variant?: string;
	/**
	 * The stored calibration result that a null3D page starts from: one at Low, written by the page,
	 * or `kept`, the one that an earlier page of the same scene left. Its figures then say whether play
	 * marked lasting headroom.
	 */
	stored?: 'low' | 'kept';
	/** What the run from a stored result must show of lasting headroom. */
	headroom?: HeadroomCheck;
}

/** The reflection pass's sizes that S1's `reflection` switch takes. */
export type ReflectionSize = 'quarter' | 'half' | 'full';

/**
 * The runner page's item for a timed run of one benchmark page, S1 unless `scene` names another,
 * from the production build. The item needs the GPU interface the page draws with, so a device
 * that lacks it skips the page.
 */
export function benchItem(
	id: string,
	page: BenchPageKind,
	{ seconds, n, jobs, capture, reflection, variant, stored, headroom }: BenchSwitches = {},
	scene: BenchScene = 's1',
): PlanItem<Check> {
	// A null3D page draws the four samples of its three.js twin by itself. A run at a preset that it
	// names, or that it starts from, measures the preset, so it draws the preset's own mode.
	const measuresPreset =
		page.startsWith('null3d') &&
		(stored !== undefined || /(^|&)preset=/.test(variant ?? '')) &&
		!namesAntialias(variant ?? '');
	const switches = [
		...Object.entries({ seconds, n, jobs, reflection }).flatMap(([name, value]) =>
			value === undefined ? [] : [`${name}=${value}`],
		),
		...(capture ? ['capture'] : []),
		...(stored ? [`stored-preset=${stored}`] : []),
		...(variant ? [variant] : []),
		...(measuresPreset ? ['antialias=preset'] : []),
	];
	const tier = gpuApiOfPage(page);
	return {
		id,
		path: loadPath(BENCH_BUILD, pagePath(scene, page, switches.join('&')).slice(1)),
		timeoutSeconds: (seconds === undefined ? WARMUP_SECONDS + MEASURE_SECONDS : 2 * seconds) + 60,
		check: {
			kind: 'bench',
			tier,
			scene,
			page,
			...(jobs !== undefined && { jobs }),
			...(reflection && { reflection }),
			...(variant && { variant }),
			...(headroom && { headroom }),
		},
	};
}

/** The checks plan's first load of the capabilities page, which its last load is compared with. */
const CAPABILITIES = 'capabilities';

/** The page that tells whether a driver builds the plants' shader that cuts out and fades leaves. */
const FADING_LEAVES: PlanItem<Check> = pageItem(
	'fading-leaves',
	'fading-leaves',
	{ kind: 'fading-leaves', tier: 'webgpu' },
	{ switches: ['gpu=webgpu', 'preset=low', 'render=main'], timeoutSeconds: 180 },
);

/** The name of the checks plan's item for one run of the image test manifest. */
const imageItemId = (runId: string) => `image-${runId}`;

/** The runner page's item for one run of the image test manifest. */
function imageItem(run: ImageRun): PlanItem<Check> {
	return {
		id: imageItemId(run.id),
		path: run.path,
		timeoutSeconds: run.timeoutSeconds,
		...(run.quietSeconds === undefined ? {} : { quietSeconds: run.quietSeconds }),
		check: { kind: 'image', run },
	};
}

/** The first and second draws of the page that the checks plan draws twice in one row. */
const WARM_PAGE_COLD = 'warm-page-cold';
const WARM_PAGE_WARM = 'warm-page-warm';

/**
 * The one page that the checks plan draws twice in a row, cold then warm: the terrain at the High
 * preset, on WebGL2, at the size and preset that CI's Safari loses its context on most often. The
 * first draw is the page's first use of its programs in that browser session and the second reuses
 * them, so a second draw that keeps its context lays the loss at the first use, which a compiled
 * program cache can spare, while two losses show a page that loses its context whatever its
 * programs. Both results are kept, and the run's notes give the reading that their pair makes.
 */
function warmPageItems(): PlanItem<Check>[] {
	const sketch = encodeURIComponent('/tests/pages/sketches/terrain-sketch.ts');
	const switches = ['gpu=webgl2', 'hold=1', 'preset=high', 'size=320x180', `sketch=${sketch}`];
	return [
		pageItem(
			WARM_PAGE_COLD,
			'image',
			{ kind: 'warm-page', half: 'cold' },
			{ switches, timeoutSeconds: 60 },
		),
		pageItem(
			WARM_PAGE_WARM,
			'image',
			{ kind: 'warm-page', half: 'warm' },
			{ switches, timeoutSeconds: 60 },
		),
	];
}

/** Whether a draw lost its WebGL2 context, as the engine reports it in hold mode. */
const lostContext = (result: ItemResult | undefined) =>
	result !== undefined && result.ok === false && /E1302/.test(result.error ?? '');

/**
 * What the two draws say about a context that a browser lost. Each answer is fixed here, before the
 * run, so the pair is read the same way every time. A second draw that kept its context lays the
 * loss at the page's first use of its programs, which compiling them once for the session, or a
 * cache of them, can spare. Two losses, or a loss on the warm draw alone, show a page that loses
 * its context whatever its programs, which is the browser's fault and not the page's.
 */
export function warmPageNote(cold: ItemResult | undefined, warm: ItemResult): string {
	if (cold === undefined) return 'the row has no cold draw of the page, so the pair says nothing';
	const coldLost = lostContext(cold);
	const warmLost = lostContext(warm);
	if (coldLost && warmLost)
		return 'both draws lost their WebGL2 context, so the loss strikes the page whatever its programs: the browser lost the device, not only the first use of the programs';
	if (coldLost)
		return 'the cold draw lost its WebGL2 context and the warm draw kept it, so the loss belongs to the first use of the programs, which a cache of the compiled programs can spare';
	if (warmLost)
		return 'the cold draw kept its WebGL2 context and the warm draw lost it, so the loss does not belong to the first use of the programs';
	return 'both draws kept their WebGL2 context, so this run lost none on the page, and the pair says nothing about the loss';
}

/** The shaders page's time for its loads and its WGSL modules. */
const SHADERS_BASE_SECONDS = 30;

/**
 * The shaders page's time for each GLSL program it compiles: about twice what CI's Safari 27.2 took
 * per program when it compiled them one after another, near 0.9 s, where Safari 26 took about a
 * quarter of a second.
 */
const SHADERS_SECONDS_PER_PROGRAM = 1.8;

/**
 * The most GLSL programs that one part of the shaders page compiles. Each part is a page of its
 * own, with a WebGL2 context of its own that it gives up at its end. Safari on CI's Mac lost the
 * context of a page that compiled every program in one context, after 2,240 programs and 266 s.
 *
 * The modules are uneven in size: a part loads every `parts`-th module, and a few large modules can
 * meet in one. So a part can hold far more than its share, and new modules move the large ones to
 * other parts. On the full shader list, the largest part of any set holds 632 programs at 240, 566
 * at 200 and 537 at 180; with the joined branch's modules the base set holds 652 at 200 and 578 at
 * 190, so a part takes 190 programs. The limit of `shader-set.test.ts` is 600 ([Test
 * memory](tests.md)).
 */
export const SHADER_PROGRAMS_PER_PART = 190;

/** The parts of a set of programs: enough that none holds more than that many programs. */
const partsOf = (set: ShaderSet) => Math.ceil(glslProgramCountOf(set) / SHADER_PROGRAMS_PER_PART);

/**
 * Which builds the checks plan compiles. `all` compiles every one: the builds without the coat and
 * sheen bit in their parts, the builds of the features that load on first use in theirs, then those
 * with the coat bit in theirs. `sampled` compiles the same builds without the coat, a sample of
 * those with it, and a sample of the first-use builds, which keeps Safari's shards on CI's few Macs
 * short (D-147, D-189). Its samples share the parts of the other builds, since a part downloads its
 * share of every module: a sample with a part of its own downloads every module, about 2.5 GB, and
 * Safari compiles no program of it within 205 s. `cover` compiles the few hundred programs that show
 * every way the builds join their bits (`coverOf`), from the modules that hold them alone, as CI's
 * Safari does (D-523).
 */
export const SHADER_PLANS = ['all', 'sampled', COVER_SET] as const;
export type ShaderPlan = (typeof SHADER_PLANS)[number];

/** The sets of the shaders page that each kind of plan compiles, each in its parts. */
const SHADER_PLAN_SETS: Readonly<Record<Exclude<ShaderPlan, 'cover'>, readonly ShaderSet[]>> = {
	all: ['base', 'first-use', 'coat'],
	sampled: ['sampled'],
};

/** Every set of the shaders page that a plan compiles. */
export const PLANNED_SHADER_SETS: readonly ShaderSet[] = [
	...new Set(Object.values(SHADER_PLAN_SETS).flat()),
];

/**
 * The time of one part of the shaders page, which grows with the GLSL programs that it compiles, so
 * more shader variants never make it time out. A slower device gets more: after each batch, the page
 * tells the runner page when it expects to end, from its own pace, and the runner page waits that
 * long, up to a cap. A page that stops still fails, with the last step it noted.
 */
export const SHADERS_PAGE_SECONDS = Math.ceil(
	SHADERS_BASE_SECONDS +
		SHADERS_SECONDS_PER_PROGRAM *
			Math.max(
				...PLANNED_SHADER_SETS.map((set) => Math.ceil(glslProgramCountOf(set) / partsOf(set))),
			),
);

/** The checks plan's item for one part of one set of the shaders page. */
const shaderPageId = (set: ShaderSet | typeof COVER_SET, part: number) =>
	set === 'base' ? `shaders-${part}` : `shaders-${set}-${part}`;

/** The parts of the shaders page that check one set of builds. */
const shaderSetPages = (
	set: ShaderSet | typeof COVER_SET,
	parts: number,
	timeoutSeconds: number,
): PlanItem<Check>[] =>
	Array.from({ length: parts }, (_, i) =>
		pageItem(
			shaderPageId(set, i + 1),
			'shaders',
			{ kind: 'shaders' },
			{ switches: [`part=${i + 1}`, `parts=${parts}`, `set=${set}`], timeoutSeconds },
		),
	);

/** The parts of the shaders page that a plan compiles, each with its share of its set's builds. */
const shaderPages = (plan: ShaderPlan): PlanItem<Check>[] =>
	plan === COVER_SET
		? shaderSetPages(
				COVER_SET,
				coverParts().length,
				Math.ceil(SHADERS_BASE_SECONDS + SHADERS_SECONDS_PER_PROGRAM * mostCoverPrograms()),
			)
		: SHADER_PLAN_SETS[plan].flatMap((set) =>
				shaderSetPages(set, partsOf(set), SHADERS_PAGE_SECONDS),
			);

/**
 * Which pictures the checks plan draws: `all`, every run of the image test manifest, or `cover`, one
 * WebGL2 run for each scene and set of switches (`pictureCover`). CI's Safari draws the cover, since
 * Chrome draws the rest beside it; a run on a Mac or a device draws them all (D-523).
 */
export const PICTURE_PLANS = ['all', 'cover'] as const;
export type PicturePlan = (typeof PICTURE_PLANS)[number];

/**
 * The production build of the engine test page, which the checks plan runs in every mode, under one
 * address prefix of the runner's own. A production build bundles the engine into shared files, so
 * some faults show only there. On WebGL2, which every device has.
 */
const PRODUCTION_BUILD: Load = { kind: 'warm', key: runnerKey('production') };

/**
 * The browser checks: the capability report, isolation, every shader's compile in parts, the shader
 * library's values on both GPU paths, every run of the image test manifest, the compressed formats of KTX2 files on both GPU
 * paths, the engine in every mode on both GPU paths, and again on the production build, the
 * threaded modes with wake messages in place of Atomics.waitAsync, a frame captured as a PNG file
 * in every mode on both GPU paths, and the engine started and stopped again and again in every
 * mode. The capabilities page loads again last, so its extension answers can be compared across
 * loads.
 */
export function checksPlan({
	shaders = 'all',
	pictures = 'all',
}: PlanSettings = {}): PlanItem<Check>[] {
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		pageItem('isolation', 'isolation', { kind: 'isolation' }),
		...shaderPages(shaders),
		...TIERS.map((tier) =>
			pageItem(
				`shader-library-${tier}`,
				'shader-library',
				{ kind: 'shader-library', tier },
				{ switches: [`gpu=${tier}`] },
			),
		),
		pageItem('uploads', 'uploads', { kind: 'uploads', tier: 'webgpu' }, { timeoutSeconds: 90 }),
		pageItem('mip-levels', 'mip-levels', { kind: 'mip-levels' }),
		// A video on the page as a texture in the sketch: its frames arrive within the upload
		// budget, a paused video uploads nothing, and the frame's colours are the page's colours.
		// The Low preset sets the strictest upload budget that the engine promises.
		...TIERS.map((tier) =>
			pageItem(
				`video-texture-${tier}`,
				'video-texture',
				{ kind: 'video-texture', tier },
				{ switches: [`gpu=${tier}`, 'preset=low'], timeoutSeconds: 120 },
			),
		),
		...(['webgpu', 'compat', 'webgl2'] as const).map((path) =>
			pageItem(
				`environment-generator-${path}`,
				'environment-generator',
				{ kind: 'environment-generator', tier: path === 'webgl2' ? 'webgl2' : 'webgpu' },
				{ switches: [`gpu=${path}`], timeoutSeconds: 120 },
			),
		),
		...(['webgpu', 'compat'] as const).map((path) =>
			pageItem(
				`skin-pass-${path}`,
				'skin-pass',
				{ kind: 'skin-pass', tier: 'webgpu' },
				{ switches: [`gpu=${path}`] },
			),
		),
		...(['webgpu', 'compat'] as const).map((path) =>
			pageItem(
				`first-draw-${path}`,
				'first-draw',
				{ kind: 'first-draw', tier: 'webgpu' },
				{ switches: [`gpu=${path}`] },
			),
		),
		FADING_LEAVES,
		// The device's own check each run, never one that an earlier run stored.
		pageItem('quality', 'quality', { kind: 'quality' }, { switches: ['check=fresh'] }),
		...TIERS.map((tier) =>
			pageItem(
				`preset-change-${tier}`,
				'preset-change',
				{ kind: 'preset-change', tier },
				{ switches: [`gpu=${tier}`, ...presetChangeSwitches(PRESET_CHANGE)] },
			),
		),
		...TIERS.map((tier) =>
			pageItem(
				`warm-up-${tier}`,
				'warm-up',
				{ kind: 'warm-up', tier },
				{ switches: [`gpu=${tier}`, 'check=fresh', 'builds=fresh'], timeoutSeconds: 45 },
			),
		),
		pageItem(
			'warm-up-webgl2-compile-wait',
			'warm-up',
			{ kind: 'warm-up', tier: 'webgl2' },
			{
				switches: ['gpu=webgl2', 'compile=wait', 'check=fresh', 'builds=fresh'],
				timeoutSeconds: 45,
			},
		),
		...TIERS.map((tier) =>
			pageItem(`stats-${tier}`, 'stats', { kind: 'stats', tier }, { switches: [`gpu=${tier}`] }),
		),
		...(pictures === 'cover' ? pictureCover(IMAGE_RUNS) : IMAGE_RUNS).map(imageItem),
		...warmPageItems(),
		...TIERS.map((tier) =>
			pageItem(
				`ktx2-${tier}`,
				'ktx2-files',
				{ kind: 'ktx2', tier },
				{ switches: [`gpu=${tier}`], timeoutSeconds: 60 },
			),
		),
		...TIERS.map((tier) =>
			pageItem(
				`texture-4096-${tier}`,
				'texture-4096',
				{ kind: 'texture-4096', tier },
				{ switches: [`gpu=${tier}`], timeoutSeconds: 120 },
			),
		),
		...TIERS.flatMap((tier) =>
			ENGINE_MODES.map((mode) =>
				engineItem(`engine-${tier}-${slug(mode.name)}`, [`gpu=${tier}`, mode.query], {
					kind: 'engine',
					tier,
					mode,
				}),
			),
		),
		...ENGINE_MODES.map((mode) =>
			engineItem(
				`engine-production-${slug(mode.name)}`,
				['gpu=webgl2', mode.query],
				{ kind: 'engine', tier: 'webgl2', mode },
				PRODUCTION_BUILD,
			),
		),
		...THREADED_MODES.map((mode) =>
			engineItem(
				`engine-wake-message-${slug(mode.name)}`,
				['gpu=webgl2', 'wake=message', mode.query],
				{ kind: 'engine', tier: 'webgl2', mode },
			),
		),
		...TIERS.flatMap((tier) =>
			ENGINE_MODES.map((mode) =>
				pageItem(
					`capture-${tier}-${slug(mode.name)}`,
					'capture',
					{ kind: 'capture', tier, mode },
					{ switches: [`gpu=${tier}`, mode.query] },
				),
			),
		),
		...ENGINE_MODES.map((mode) =>
			pageItem(
				`restarts-${slug(mode.name)}`,
				'shared-memory',
				{ kind: 'restarts', mode, start: 'engine' },
				{ switches: [mode.query], timeoutSeconds: RESTARTS_TIMEOUT_SECONDS },
			),
		),
		...FRAME_RESTART_MODES.map((mode) =>
			pageItem(
				`frame-restarts-${slug(mode.name)}`,
				'shared-memory',
				{ kind: 'restarts', mode, start: 'frame' },
				{
					switches: ['kinds=frame', mode.query],
					timeoutSeconds: RESTARTS_TIMEOUT_SECONDS,
					ownTab: true,
				},
			),
		),
		...TIERS.flatMap((tier) =>
			ENGINE_MODES.flatMap((mode) =>
				SAME_CANVAS_PATTERNS.map((pattern) =>
					pageItem(
						`same-canvas-${tier}-${slug(mode.name)}-${pattern}`,
						'failures',
						{ kind: 'same-canvas', tier, mode, pattern },
						{
							switches: ['case=same-canvas', `pattern=${pattern}`, `gpu=${tier}`, mode.query],
							timeoutSeconds: 60,
						},
					),
				),
			),
		),
		...KEPT_WORKER_MODES.flatMap((mode) =>
			(['canvas-kept', 'frame-destroyed'] as const).map((start) =>
				pageItem(
					`${start}-restarts-${slug(mode.name)}`,
					'shared-memory',
					{ kind: 'restarts', mode, start },
					{
						switches: [`kinds=${start}`, mode.query],
						timeoutSeconds: RESTARTS_TIMEOUT_SECONDS,
						ownTab: start === 'frame-destroyed',
					},
				),
			),
		),
		pageItem(`${CAPABILITIES}-reload`, 'capabilities', {
			kind: 'capabilities-reload',
			first: CAPABILITIES,
		}),
	];
}

/**
 * The image tests of the smoke plan: one for each main feature of the engine's drawing. Each one
 * runs on every GPU tier, in its first thread mode. M2's features follow M1's.
 */
export const SMOKE_IMAGE_TESTS: ReadonlySet<string> = new Set([
	's1',
	's4',
	'textures',
	'ktx2',
	'gltf-image-formats',
	'standard-maps',
	'transparency',
	'lights-16',
	'shadows',
	'spot-shadows',
	'point-shadows',
	'tone-aces',
	'custom-surface',
	// glTF's extensions, copies of a loaded model, and the asset tool's output
	'gltf-meshopt-khr',
	'gltf-instancing',
	'gltf-lights',
	'gltf-copies',
	'asset-scene-optimized',
	'texture-budget',
	// Animation, skinning and morph targets
	'gltf-animated',
	'skinning-shadows',
	'morph',
	// Environment light and backgrounds
	'environment-room',
	'background-sky',
	// The effects chain
	'bloom-soft',
	'ao-default',
	'lut-vignette',
	'outline-plain',
	'effects',
	// Sprites and wide lines, far from the origin, and custom material textures
	'sprites',
	'lines',
	'cells-1000km',
	'custom-textures',
	// Software occlusion culling, and the showcase scenes
	'occlusion-on',
	's5',
	's6',
]);

/**
 * The page kinds of the checks plan that the smoke plan keeps on every GPU path, with M2's pages
 * that found device faults: the KTX2 formats, the skinning pass and the environment generator.
 */
const SMOKE_KINDS: ReadonlySet<Check['kind']> = new Set([
	'capabilities',
	'isolation',
	'shaders',
	'shader-library',
	'uploads',
	'mip-levels',
	'preset-change',
	'stats',
	'ktx2',
	'skin-pass',
	'first-draw',
	'fading-leaves',
	'environment-generator',
]);

/** Whether the smoke plan keeps an item of the checks plan. */
function inSmokePlan({ id, check }: PlanItem<Check>): boolean {
	switch (check.kind) {
		case 'image':
			return SMOKE_IMAGE_TESTS.has(check.run.test) && check.run.sameAs === undefined;
		// The warm-up page as the engine runs it, without the switch that waits for each compile.
		case 'warm-up':
			return id === `warm-up-${check.tier}`;
		// Starts on the page in one thread mode of each build: the threaded build's first mode, and the
		// single-threaded build. Starts and stops in frames in the threaded build's first mode, as the
		// runner page runs every test page.
		case 'restarts':
			return (
				(check.start === 'engine' || check.start === 'frame-destroyed') &&
				ENGINE_MODES.find(({ build }) => build === check.mode.build) === check.mode
			);
		default:
			return SMOKE_KINDS.has(check.kind);
	}
}

/**
 * A short version of the checks plan, about a tenth of its pages, for a device in a cloud session
 * of limited time. It keeps the pages that find a device's faults soonest: the capability report,
 * isolation, every shader's compile, the shader library, uploads, presets, warm-up and stats on
 * each GPU path, the KTX2 formats, the skinning pass and the environment generator, the main
 * features' image tests, the restarts of each build, and starts and stops
 * in frames, as the runner page runs every page. New GPU tiers and thread modes join by the same
 * rules.
 */
export const smokePlan = (): PlanItem<Check>[] =>
	checksPlan({ shaders: 'sampled' }).filter(inSmokePlan);

/** The image tests of the devices plan, on core WebGPU and on WebGL2. */
export const DEVICE_IMAGE_TESTS: ReadonlySet<string> = new Set([
	'textures',
	'ktx2',
	'gltf-lights',
	'gltf-animated',
	'background-sky',
	'tone-aces',
	'effects',
	'shadows',
	'skinning-shadows',
	'environment-room',
	'custom-surface',
	'standard-maps',
	'lines',
	'sprites',
	'transparency',
	's1',
	's4',
	's5',
	's6',
]);

/** The devices plan's image tests in compatibility mode, which draws with core WebGPU's shaders. */
export const DEVICE_COMPAT_IMAGE_TESTS: ReadonlySet<string> = new Set([
	'textures',
	'gltf-lights',
	'shadows',
	's4',
	's6',
]);

/** Whether the devices plan keeps an item of the smoke plan. */
function inDevicesPlan({ check }: PlanItem<Check>): boolean {
	if (check.kind === 'shaders') return false;
	if (check.kind !== 'image') return true;
	const tests = check.run.tier === 'compat' ? DEVICE_COMPAT_IMAGE_TESTS : DEVICE_IMAGE_TESTS;
	return tests.has(check.run.test);
}

/**
 * The pages that a device must pass to join the public list of tested devices: the smoke plan
 * without the parts that compile every shader, and with the image tests of the features that most
 * games draw with. It fits in one cloud session, which the whole smoke plan does not.
 */
export const devicesPlan = (): PlanItem<Check>[] => smokePlan().filter(inDevicesPlan);

/** The name of the parity plan's item for one scene's hold page of one kind. */
const parityItemId = (scene: BenchScene, kind: string) => `parity-${scene}-${kind}`;

/**
 * The benchmark scenes' hold frames from null3D and three.js on every GPU tier. Each three.js
 * page must publish a frame. Each null3D page must match the three.js page of its tier from the
 * same run, which judging compares. Compatibility mode needs WebGPU, and it shares core WebGPU's
 * three.js page, which the plan opens once.
 */
export function parityPlan(): PlanItem<Check>[] {
	const items = PARITY_SCENES.flatMap((scene) =>
		PARITY_TIERS.flatMap((parityTier) => {
			const pair = TIER_PAIRS[parityTier];
			const tier = gpuApiOf(parityTier);
			return [
				{
					id: parityItemId(scene, pair.reference),
					path: holdPagePath(scene, pair.reference),
					timeoutSeconds: HOLD_TIMEOUT_SECONDS,
					check: { kind: 'hold' as const, tier },
				},
				{
					id: parityItemId(scene, pair.candidate),
					path: holdPagePath(scene, pair.candidate),
					timeoutSeconds: HOLD_TIMEOUT_SECONDS,
					check: { kind: 'parity' as const, tier, scene, pair },
				},
			];
		}),
	);
	return items.filter((item, index) => items.findIndex(({ id }) => id === item.id) === index);
}

/** Fresh runs of each benchmark page in the bench plan, as the benchmark protocol asks. */
export const BENCH_RUNS = 5;
/** The pages the bench plan compares, unless the plan names others. */
const BENCH_PAGES: readonly BenchPageKind[] = [
	'null3d-webgpu',
	'null3d-webgl2',
	'null3d-webgpu-low',
	'null3d-webgl2-low',
	'threejs-webgpu',
	'threejs-webgl',
	SCENE_CODE,
];

/** Settings a plan may take from the command line. */
export interface PlanSettings {
	/** The instance count of the benchmark pages, or undefined for the scene's default. */
	count?: number;
	/**
	 * Fresh runs of each benchmark page, loads at each memory maximum, rounds of the tab memory
	 * test, or fresh loads of each scene in the warm-up time plan; undefined for the plan's own
	 * number.
	 */
	runs?: number;
	/** Job worker counts, at each of which the bench plan runs the null3D pages instead. */
	jobs?: readonly number[];
	/** The bench plan's pages, or undefined for its usual pages, or null3D's two GPU paths with jobs. */
	pages?: readonly BenchPageKind[];
	/** The bench plan's scenes, or undefined for S1. */
	scenes?: readonly BenchScene[];
	/** The bench plan's warm-up and measured seconds, each, or undefined for the protocol's. */
	seconds?: number;
	/** The soak plan's minutes of each soak, or undefined for its own number. */
	minutes?: number;
	/** Which builds the checks plan's shaders page compiles, or undefined for every one. */
	shaders?: ShaderPlan;
	/** Which pictures the checks plan draws, or undefined for every one. */
	pictures?: PicturePlan;
}

/** The name of a visual check's folder of frames in a run, and of its figures in the summary. */
const visualName = ({ scene, tier }: { scene: string; tier: Tier }) => `${scene}-${tier}`;

/** A visual page's figures for the bench summary, with the limits of its scene. */
function visualFigures(scene: string, result: VisualResult): VisualFigures {
	const limits = VISUAL_LIMITS[scene];
	return {
		changedPercent: result.stability.changedPercent,
		edgeOffsetPixels: result.edges.offsetPixels,
		...(result.contact && { contactGapPixels: result.contact.meanGapPixels }),
		...(result.acne && { acnePercent: result.acne.meanShadowPercent }),
		...(limits && {
			changedLimit: limits.changedPercent,
			edgeOffsetLimit: limits.edgeOffsetPixels,
			contactGapLimit: limits.contactGapPixels,
			acneLimit: limits.acnePercent,
		}),
	};
}

/** How long a visual page may take on a slow device: twelve starts of a scene in hold mode. */
const VISUAL_TIMEOUT_SECONDS = 600;

/**
 * The visual check of a benchmark scene on one GPU path: the visual page at the scene's count or
 * `count`, with the frames it captures. It draws the desktop's preset with MSAA, as the image tests do, so
 * every device measures the shadow settings that the figures' limits come from.
 */
function visualItem(scene: BenchScene, tier: Tier, count?: number): PlanItem<Check> {
	return {
		id: `visual-${scene}-${tier}`,
		path: `${visualPagePath(scene, tier, { n: count, images: true })}&${REFERENCE_PRESET_SWITCH}&${REFERENCE_ANTIALIAS_SWITCH}`,
		timeoutSeconds: VISUAL_TIMEOUT_SECONDS,
		check: { kind: 'visual', tier, scene },
	};
}

/**
 * The benchmark protocol in browsers that Playwright cannot drive: `runs` fresh runs of each page
 * of each scene, each a 5-second warm-up and 30 measured seconds, or `seconds` of each, with
 * `count` instances when given. With job worker counts, each run times the pages once at each
 * count, and the pages are null3D's two GPU paths unless the settings name others. The pages take
 * turns run by run, so a device that slows as it warms up slows every page alike. Unless the plan
 * sweeps job worker counts, the first run of each null3D page captures its frame after its measured
 * seconds. After the timed runs, the visual check of each scene on each GPU path of the null3D
 * pages measures its shadows and captures frames from hold mode, which no timed run waits for.
 */
export function benchPlan({
	count,
	runs = BENCH_RUNS,
	jobs,
	pages,
	scenes = ['s1'],
	seconds,
}: PlanSettings = {}): PlanItem<Check>[] {
	const kinds = pages ?? (jobs ? JOBS_PAGES : BENCH_PAGES);
	const runsOfPages = jobs
		? jobs.flatMap((workers) => kinds.map((page) => ({ page, jobs: workers })))
		: kinds.map((page) => ({ page, jobs: undefined }));
	const timed = Array.from({ length: runs }, (_, run) =>
		scenes.flatMap((scene) =>
			runsOfPages.map(({ page, jobs: workers }) =>
				benchItem(
					`bench-${scene}-${page}${workers === undefined ? '' : `-jobs${workers}`}-${run + 1}`,
					page,
					{ n: count, jobs: workers, seconds, capture: !jobs && run === 0 && isNull3dPage(page) },
					scene,
				),
			),
		),
	).flat();
	// A sweep of job worker counts times the pages and nothing else.
	const tiers = jobs
		? []
		: TIERS.filter((tier) =>
				kinds.some((page) => isNull3dPage(page) && gpuApiOfPage(page) === tier),
			);
	return [
		...timed,
		...scenes.flatMap((scene) => tiers.map((tier) => visualItem(scene, tier, count))),
	];
}

/** The showcase scenes of M2's gate: S4, the phone town, S5, the crowd, and S6, the city. */
export const SHOWCASE_SCENES: readonly BenchScene[] = ['s4', 's5', 's6'];
/**
 * The warm-up and the measured seconds of a sustained run: a 10-minute run, as M1's gate ran S4.
 */
export const SUSTAINED_SECONDS = 300;
/**
 * The percentage of a sustained run's measured seconds that must hold the target frame rate, as
 * the gates ask of each showcase scene.
 */
export const SUSTAINED_HELD_PERCENT = 95;
/**
 * The rest before each sustained run after the first, so that a phone or a tablet starts each one
 * cooler than the last one left it.
 */
export const SUSTAINED_REST_SECONDS = 300;
/** The pages that the showcase plan compares: null3D's two GPU paths and their three.js twins. */
const SHOWCASE_PAGES: readonly BenchPageKind[] = [
	'null3d-webgpu',
	'null3d-webgl2',
	'threejs-webgpu',
	'threejs-webgl',
];

/**
 * The showcase scenes as the gate measures them on a device. First comes a sustained run of each
 * scene on each of null3D's GPU paths: `seconds` of warm-up and `seconds` measured, with the
 * preset and the governor that the engine chooses for the device, as an app runs. Each must
 * hold its target frame rate in 95% of its measured seconds. The device rests before each one after
 * the first. Then `runs` runs of each scene's null3D pages and their three.js twins take turns, for
 * the comparison of CPU time per frame. A device that lacks a GPU path skips its pages.
 */
export function showcasePlan({
	runs = BENCH_RUNS,
	scenes = SHOWCASE_SCENES,
	seconds = SUSTAINED_SECONDS,
}: PlanSettings = {}): PlanItem<Check>[] {
	const sustained = scenes.flatMap((scene) =>
		TIERS.map((tier, k): PlanItem<Check> => {
			// The run judges the preset that the engine chooses, so it draws that preset's own mode.
			const item = benchItem(
				`sustained-${scene}-${tier}`,
				`null3d-${tier}`,
				{ seconds, variant: 'antialias=preset' },
				scene,
			);
			const first = scene === scenes[0] && k === 0;
			return {
				...item,
				...(!first && {
					restSeconds: SUSTAINED_REST_SECONDS,
					timeoutSeconds: item.timeoutSeconds + SUSTAINED_REST_SECONDS,
				}),
				check: { ...item.check, sustained: true } as Check,
			};
		}),
	);
	const compared = Array.from({ length: runs }, (_, run) =>
		scenes.flatMap((scene) =>
			SHOWCASE_PAGES.map((page) => benchItem(`bench-${scene}-${page}-${run + 1}`, page, {}, scene)),
		),
	).flat();
	return [...sustained, ...compared];
}

/**
 * What is wrong with a sustained run's trace: too few of its measured seconds held the target frame
 * rate, the display's rate up to the engine's cap, or the run gave no trace or no rate to judge.
 */
function sustainedProblems(result: ItemResult): string[] {
	const { trace, stats } = result as ItemResult & Partial<BenchResult>;
	if (!trace || trace.length === 0) return ['the run recorded no trace of its seconds'];
	const summary = summarizeTrace(trace, stats?.refreshHz ?? null);
	if (summary.heldSeconds === null) return ['the page knew no refresh rate to set the target'];
	const percent = (100 * summary.heldSeconds) / summary.seconds;
	return percent >= SUSTAINED_HELD_PERCENT
		? []
		: [
				`${summary.heldSeconds} of ${summary.seconds} seconds held ${summary.targetFps} fps (${Math.floor(percent)}%), under ${SUSTAINED_HELD_PERCENT}%`,
			];
}

/** The image test manifest's depth precision tests, by name. */
const isDepthTest = (test: string) =>
	test === 'depth-precision' || test.startsWith('depth-precision-');

/**
 * The runs of the image test manifest's depth precision tests: the scene on each GPU path in its own
 * depth mode, then on WebGL2 in each mode that ?depth= forces. The run's summary gives each run's
 * fighting pixels by distance.
 */
export function depthPlan(): PlanItem<Check>[] {
	return IMAGE_RUNS.filter((run) => isDepthTest(run.test)).map(imageItem);
}

/** How long the GPU-bound page may take to raise its load step by step and measure the last step. */
const OVERLOAD_TIMEOUT_SECONDS = 120;

/**
 * The ?queue= settings of the GPU-bound page: the engine's own limit on the frames that wait on the
 * GPU, then no limit, which shows what the browser does on its own.
 */
const OVERLOAD_QUEUES = [undefined, 'off'] as const;

/**
 * The GPU-bound page on each GPU path, in the default thread mode, with each ?queue= setting. The
 * run's summary gives, for each, the presented and completed rates at the load that overloaded the
 * GPU, and the frames that waited on the GPU. Then the quality page with the GPU-bound scene, which
 * the calibration must find too heavy for the preset that the engine chose.
 */
export function overloadPlan(): PlanItem<Check>[] {
	return [
		...TIERS.flatMap((tier) =>
			OVERLOAD_QUEUES.map((queue) =>
				pageItem(
					`overload-${tier}${queue === undefined ? '' : `-queue-${queue}`}`,
					'overload',
					{ kind: 'overload', tier, ...(queue !== undefined && { queue }) },
					{
						switches: [`gpu=${tier}`, queue === undefined ? '' : `queue=${queue}`],
						timeoutSeconds: OVERLOAD_TIMEOUT_SECONDS,
					},
				),
			),
		),
		pageItem(
			'preset-check',
			'quality',
			{ kind: 'preset-check' },
			{
				switches: [`spheres=${HEAVY_SPHERES}`, 'check=fresh'],
				timeoutSeconds: OVERLOAD_TIMEOUT_SECONDS,
			},
		),
	];
}

/**
 * How long the skinning page may take: the build, the image check, the warm-up, and the timed
 * batches of both paths, on a phone whose frames take a tenth of a second at the largest crowd.
 */
const SKINNING_TIMEOUT_SECONDS = 120;

/**
 * The skinning page of `gpu` at each crowd size and cascade count, from the lightest load. Each
 * page draws one pose on both skinning paths and compares the images, then times the two paths in
 * turns. The skinning plan runs the WebGL2 page, and the skinning-webgpu plan the WebGPU page.
 */
export function skinningPlan(gpu: SkinningGpu = 'webgl2'): PlanItem<Check>[] {
	const prefix = gpu === 'webgl2' ? 'skinning' : 'skinning-webgpu';
	return SKINNING_CHARACTERS.flatMap((characters) =>
		SKINNING_CASCADES.map((cascades) =>
			pageItem(
				`${prefix}-${characters}-${cascades}`,
				prefix,
				{ kind: 'skinning', tier: gpu, characters, cascades },
				{
					switches: [`characters=${characters}`, `cascades=${cascades}`],
					timeoutSeconds: SKINNING_TIMEOUT_SECONDS,
				},
			),
		),
	);
}

/**
 * The effects that the effect cost page measures: bloom, ambient occlusion, depth of field, motion
 * blur, the sun's contact shadows, the subsurface blur of skin, the volumetric fog, 4 custom effects, the
 * physical sky, the sharpening, an overlay, or a canvas at the screen's whole pixel ratio.
 */
export type CostedEffect =
	| 'bloom'
	| 'ao'
	| 'dof'
	| 'blur'
	| 'subsurface'
	| 'contact'
	| 'fog'
	| 'effects'
	| 'sky'
	| 'sharpen'
	| 'overlay'
	| 'canvas'
	| 'compute'
	| 'fills'
	| 'clouds'
	| 'probes';

/** How long the effect cost page may take: the warm-up and six measurements, plus the start. */
const EFFECT_TIMEOUT_SECONDS = 60;
/** The render scales at which the effect plans measure an effect. */
export const EFFECT_SCALES = [1, 0.5] as const;

/**
 * The way each plan item makes a depth prepass start the stand-in color that it never draws, for
 * the ambient occlusion cost page: the two candidate fixes and the load that the engine made before
 * the run chose one. The page tells them apart by their rise with ambient occlusion on.
 */
const PREPASS_COLOR_VARIANTS = ['load', 'clear', 'none'] as const;

/**
 * What each way of starting the prepass's stand-in color costs the ambient occlusion cost page on
 * WebGL2, at the render scales of the ao plan. Safari's WebGL2 path pays for a framebuffer whose
 * color was never written and then invalidated, by an amount that follows the texture's size
 * (WebKit bug 328158), so the same page measures each way against its own frames with ambient
 * occlusion off. The three pages draw the same image, so a way that looks different is a fault.
 */
export function prepassColorPlan(): PlanItem<Check>[] {
	return EFFECT_SCALES.flatMap((scale) =>
		PREPASS_COLOR_VARIANTS.map((variant) =>
			pageItem(
				`ao-prepass-color-webgl2-${scale * 100}-${variant}`,
				'effect-cost',
				{ kind: 'effect', effect: 'ao', tier: 'webgl2', scale },
				{
					switches: ['gpu=webgl2', `scale=${scale}`, 'effect=ao', `prepass-color=${variant}`],
					timeoutSeconds: EFFECT_TIMEOUT_SECONDS,
				},
			),
		),
	);
}

/**
 * What an effect costs on each GPU path at each render scale: the effect's scene fills the window,
 * and the page times its frames with the effect off and on in turns. Ambient occlusion turns the
 * depth prepass on with it, so the ao plan also times each page with the prepass on in both
 * halves: the difference there is the cost of ambient occlusion's own passes, and the rest is the
 * prepass's. The effects plan adds 4 custom effects, so a quarter of its difference is the cost of
 * one effect's pass. The dof plan times depth of field at 16 and 22 taps of its gather, the
 * candidates for Low and Medium, since phones run Low, where the preset's taps draw nothing. The
 * blur plan times motion blur at the samples of Low, Medium and High. The fog plan times the volumetric fog at 32, 64 and 96 slices, the grids of Medium, High and Ultra;
 * 32 is also the candidate for Low. The contact plan times the sun's contact shadows at 4 and 8
 * steps, the steps of Medium on WebGL2 and of High, with the prepass on in both halves too, as for
 * ambient occlusion. The physical sky plan times the physical sky against three.js's analytic sky,
 * with the sun still and with the sun moving in every frame, which draws the sky view table again
 * in each frame. The subsurface plan times the skin blur at 17 and 25 taps, High's and
 * Ultra's. The sharpen plan times the sharpening at the whole canvas's render scale, where the
 * frame draws the two-step pass, and at half it, where the upscale sharpens instead. D-21 records
 * the results of the bloom plan and the ao plan, D-71 those of the
 * effects plan, D-119 those of the dof plan, D-502 those of the blur plan, D-133 those of the fog plan, D-135 those of the
 * contact plan, D-143 those of the physical sky plan, and D-153 those of the subsurface plan.
 */
export function effectPlan(
	effect: CostedEffect,
	calls: boolean | 'sync' = false,
): PlanItem<Check>[] {
	// The call profile of the thread that draws, for a device run that diagnoses its cost.
	const callSwitches =
		calls === 'sync' ? ['gltiming', 'gl-timing=sync'] : calls ? ['gltiming'] : [];
	// Each variant's suffix to the item's name, and its switches.
	const variants: Record<CostedEffect, (readonly [string, readonly string[]])[]> = {
		bloom: [['', []]],
		ao: [
			['', []],
			['-prepass', ['prepass=on']],
			// A quarter of the drawn area at the same allocation, which tells a fixed cost from one
			// that follows the pixels.
			['-quarter', ['aoscale=0.25']],
		],
		dof: [
			['-16', ['taps=16']],
			['-22', ['taps=22']],
		],
		blur: [6, 10, 16].map((samples) => [`-${samples}`, [`samples=${samples}`]] as const),
		contact: [false, true].flatMap((on) =>
			[4, 8].map(
				(steps) =>
					[
						`${on ? '-prepass' : ''}-${steps}`,
						[...(on ? ['prepass=on'] : []), `steps=${steps}`],
					] as const,
			),
		),
		fog: [32, 64, 96].map((slices) => [`-${slices}`, [`slices=${slices}`]] as const),
		// One pass for each effect, so a quarter of the difference is one pass.
		effects: [['', ['join=off']]],
		sky: [
			['', []],
			['-moving', ['moving']],
		],
		subsurface: [
			['-17', ['taps=17']],
			['-25', ['taps=25']],
		],
		// The two steps of the pass at the whole canvas's scale, and the sharpening in the second.
		sharpen: [['', []]],
		// The overlay plan times its own pages, which add the full-size canvas's pair.
		overlay: [['', []]],
		canvas: [['', []]],
		// A compute pass whose output a vertex offset reads, for the vegetation wind path's budgets.
		compute: [['', []]],
		// The tier at the High preset's step count, and the tier below it.
		clouds: [
			['-32', ['steps=32']],
			['-16', ['steps=16']],
			// Twice the High preset's steps: the march's cost follows its steps, so a device with
			// no GPU timer that holds this frame bounds the High tier's cost at half of it.
			['-stress', ['steps=64', 'heavy']],
		],
		// The fills plan times its own pages, at one render scale each.
		fills: [['', []]],
		// The probe grid's four filtered reads at each lit pixel, taken off and on in turns.
		probes: [['', ['rounds=3', 'seconds=2', 'pixel-ratio=2']]],
	};
	// three.js's GTAOPass on the same scene and canvas, for comparison.
	const twin: PlanItem<Check>[] =
		effect === 'ao'
			? [
					{
						id: 'ao-threejs-100',
						path: '/bench/pages/threejs/ao-cost.html',
						timeoutSeconds: EFFECT_TIMEOUT_SECONDS,
						check: { kind: 'effect', effect, tier: 'webgl2', scale: 1 },
					},
				]
			: [];
	const pages = TIERS.flatMap((tier) =>
		EFFECT_SCALES.flatMap((scale) =>
			variants[effect].map(([suffix, switches]) =>
				pageItem(
					`${effect}-${tier}-${scale * 100}${suffix}`,
					'effect-cost',
					{ kind: 'effect', effect, tier, scale },
					{
						switches: [
							`gpu=${tier}`,
							`scale=${scale}`,
							`effect=${effect}`,
							...switches,
							...callSwitches,
						],
						timeoutSeconds:
							effect === 'compute' || effect === 'probes' ? 180 : EFFECT_TIMEOUT_SECONDS,
					},
				),
			),
		),
	);
	// The engine's own occlusion shaders in a small stand-alone page, for a browser report.
	const repro: PlanItem<Check>[] =
		effect === 'ao'
			? ['ao', 'ao-quarter', 'copy', 'opaque', 'msaa', 'high'].map((variant) => {
					const switches =
						variant === 'copy'
							? '?mode=copy&aoscale=0.5'
							: variant === 'ao-quarter'
								? '?mode=ao&aoscale=0.25'
								: variant === 'opaque'
									? '?mode=ao&aoscale=0.5&opaque=400'
									: variant === 'msaa'
										? '?mode=ao&aoscale=0.5&msaa=on'
										: variant === 'high'
											? '?mode=ao&aoscale=0.5&power=high'
											: '?mode=ao&aoscale=0.5';
					return {
						id: `ao-fixed-cost-webgl2-${variant}`,
						path: `/bench/probes/ao-fixed-cost/index.html${switches}`,
						timeoutSeconds: 180,
						check: { kind: 'effect' as const, effect, tier: 'webgl2' as const, scale: 1 },
					};
				})
			: [];
	return [...pages, ...twin, ...repro];
}

/**
 * What an overlay costs at the screen's whole pixel ratio on each GPU path, and what the full-size
 * canvas costs without one (D-594). The overlay's pages draw 1,000 letters and 20 panels that cover
 * half the canvas, over a scene at the canvas's size and at half of it. The canvas's pages draw the
 * same pixels of the scene on a canvas of half the width and height, and on the whole one.
 */
export function overlayPlan(): PlanItem<Check>[] {
	return TIERS.flatMap((tier) =>
		(
			[
				['overlay', 1],
				['overlay', 0.5],
				['canvas', 0.5],
			] as const
		).map(([effect, scale]) =>
			pageItem(
				`${effect}-${tier}-${scale * 100}`,
				'effect-cost',
				{ kind: 'effect', effect, tier, scale },
				{
					switches: [
						`gpu=${tier}`,
						`scale=${scale}`,
						`effect=${effect}`,
						'antialias=fxaa',
						'rounds=6',
					],
					timeoutSeconds: 120,
				},
			),
		),
	);
}

/**
 * What one more directional light costs on each GPU path: the effect cost page's floor of shapes,
 * timed with one fewer fill light and with the next one, in turns, at counts of 2 to 4. The
 * difference between the two sides is one fill light's cost. D-270 records the figures.
 */
export function fillsCostPlan(): PlanItem<Check>[] {
	return TIERS.flatMap((tier) =>
		[2, 3, 4].map((count) =>
			pageItem(
				`fills-${tier}-${count}`,
				'effect-cost',
				{ kind: 'effect', effect: 'fills', tier, scale: 1 },
				{
					switches: [`gpu=${tier}`, 'scale=1', 'effect=fills', `count=${count}`],
					timeoutSeconds: EFFECT_TIMEOUT_SECONDS,
				},
			),
		),
	);
}

/**
 * What joining custom effects saves on each GPU path (D-71): the effect cost page with 4 effects
 * that each read their own pixel, which join and fold into the final pass, and the same with
 * ?join=off, which keeps each in a pass of its own, at render scales of 1 and 0.5. Each page's
 * difference from its own frames without effects is the effects' cost, so a pair's two differences
 * give what joining saves. WebGL2 has no GPU timer on most phones, so a heavy pair there draws 8
 * effects at the display's whole pixel ratio, which makes the GPU the limit, and compares frame
 * intervals. Each joined page also reports how long each joined shader took to build.
 */
export function effectsJoinedPlan(): PlanItem<Check>[] {
	const page = (id: string, tier: Tier, scale: number, switches: string[]) =>
		pageItem(
			id,
			'effect-cost',
			{ kind: 'effect', effect: 'effects', tier, scale },
			{
				switches: [`gpu=${tier}`, `scale=${scale}`, 'effect=effects', ...switches],
				timeoutSeconds: EFFECT_TIMEOUT_SECONDS,
			},
		);
	const pairs = TIERS.flatMap((tier) =>
		EFFECT_SCALES.flatMap((scale) => [
			page(`effects-joined-${tier}-${scale * 100}`, tier, scale, []),
			page(`effects-separate-${tier}-${scale * 100}`, tier, scale, ['join=off']),
		]),
	);
	return [
		...pairs,
		page('effects-joined-webgl2-heavy', 'webgl2', 1, ['heavy']),
		page('effects-separate-webgl2-heavy', 'webgl2', 1, ['heavy', 'join=off']),
	];
}

/** The bases of bloom's chain that the bloom size plan times, in texels on the short side. */
export const BLOOM_SIZES = [512, 256, 128, 64] as const;

/**
 * What bloom costs at each base size of its chain, on WebGPU, whose GPU timer the phones have: the
 * bloom cost page at render scales of 1 and 0.5, with the quality setting `bloomSize` at each size.
 * Each halving of the base drops a level, so the sizes draw 15, 13, 11 and 9 passes, and the
 * results split bloom's cost into a cost per pass and a cost per texel. D-21 records them.
 */
export function bloomSizesPlan(): PlanItem<Check>[] {
	return BLOOM_SIZES.flatMap((size) =>
		EFFECT_SCALES.map((scale) =>
			pageItem(
				`bloom-size-${size}-webgpu-${scale * 100}`,
				'effect-cost',
				{ kind: 'effect', effect: 'bloom', tier: 'webgpu', scale },
				{
					switches: ['gpu=webgpu', `scale=${scale}`, 'effect=bloom', `size=${size}`],
					timeoutSeconds: EFFECT_TIMEOUT_SECONDS,
				},
			),
		),
	);
}

/**
 * What the environment's light costs on each GPU path: layers of planes of the standard material
 * fill the window at a render scale of 1, and the page times its frames without and with the built-in
 * room in turns. D-19 records the results.
 */
export function environmentPlan(): PlanItem<Check>[] {
	return TIERS.map((tier) =>
		pageItem(
			`environment-${tier}`,
			'environment-cost',
			{ kind: 'environment', tier },
			{ switches: [`gpu=${tier}`], timeoutSeconds: EFFECT_TIMEOUT_SECONDS },
		),
	);
}

/**
 * What row values cost on each GPU path: a field of 100,000 grass blades under the sun's shadows,
 * still in the standard material and swaying out of step with a tint each, from their rows'
 * values, in turns. D-127 records the results.
 */
export function grassPlan(): PlanItem<Check>[] {
	return TIERS.map((tier) =>
		pageItem(
			`grass-${tier}`,
			'grass-cost',
			{ kind: 'grass', tier },
			{ switches: [`gpu=${tier}`], timeoutSeconds: EFFECT_TIMEOUT_SECONDS },
		),
	);
}

/** The GPU paths of the alpha-mask plan's pages: the two WebGPU paths draw on WebGPU's tier. */
const ALPHA_MASK_PATHS = [
	['webgpu', 'webgpu'],
	['compat', 'webgpu'],
	['webgl2', 'webgl2'],
] as const;

/**
 * What an alpha-masked lit fragment costs under MSAA: the curtain of masked lit quads of the
 * alpha-mask-cost page, timed with every quad opaque and masked in turns, with MSAA and with no
 * antialiasing, on each GPU path. D-223 records the results.
 */
export function alphaMaskPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [];
	for (const [path, tier] of ALPHA_MASK_PATHS)
		for (const antialias of ['msaa', 'none'] as const)
			items.push(
				pageItem(
					`alpha-mask-${antialias}-${path}`,
					'alpha-mask-cost',
					{ kind: 'alpha-mask', tier, antialias },
					{
						switches: [`gpu=${path}`, `aa=${antialias}`, 'preset=high', 'prepass=off'],
						timeoutSeconds: EFFECT_TIMEOUT_SECONDS,
					},
				),
			);
	return items;
}

/**
 * The GPU paths of the cost plans' pages, each with the presets that it runs, from the lightest to
 * the heaviest. Compatibility mode stops at Medium, so a page above it would draw Medium again
 * under another name. A compatibility page reports the WebGPU tier.
 */
const PRESET_PATHS = [
	{ path: 'webgpu', tier: 'webgpu', presets: ['low', 'medium', 'high', 'ultra'] },
	{ path: 'compat', tier: 'webgpu', presets: ['low', 'medium'] },
	{ path: 'webgl2', tier: 'webgl2', presets: ['low', 'medium', 'high', 'ultra'] },
] as const;

/**
 * How long one page of the car-paint cost plan may take: the starts of the page and its shaders
 * through a phone's network, then the warm-up and the timed rounds of both sides.
 */
const CAR_PAINT_TIMEOUT_SECONDS = 240;

/**
 * What the car paint costs at each preset: the car-paint-cost page fills the view with one panel,
 * timed with the paint and with the same clear-coated metal without it, in turns, at a fixed render
 * scale. The paint's flakes count their facets for each light, so its cost is per pixel, and the
 * presets differ in pixel ratio. D-255 records the figures.
 */
export function carPaintCostPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
	];
	for (const { path, tier, presets } of PRESET_PATHS)
		for (const preset of presets)
			items.push(
				pageItem(
					`car-paint-${preset}-${path}`,
					'car-paint-cost',
					{ kind: 'probe', tier },
					{
						switches: [`gpu=${path}`, `preset=${preset}`, 'rounds=6', 'seconds=1', 'warm-up=3'],
						timeoutSeconds: CAR_PAINT_TIMEOUT_SECONDS,
					},
				),
			);
	return items;
}

/**
 * What the flake count's own steps cost: the car-paint-cost page with the painted side's flakes
 * given a footprint whose count lands in the exact branch at each buffer the page draws, under a
 * light that every flake catches. The same footprint runs again under a light that no flake
 * catches, so the count breaks at its first compare. The two pages' differences from their plain
 * sides, less each other, are the count's loop, apart from the rest of the lobe.
 */
export function carPaintLoopPlan(): PlanItem<Check>[] {
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		...(['loop', 'loop-0'] as const).map((paint) =>
			pageItem(
				`car-paint-${paint}-medium-webgpu`,
				'car-paint-cost',
				{ kind: 'probe', tier: 'webgpu' },
				{
					switches: [
						'gpu=webgpu',
						'preset=medium',
						'rounds=6',
						'seconds=1',
						'warm-up=3',
						`paint=${paint}`,
					],
					timeoutSeconds: CAR_PAINT_TIMEOUT_SECONDS,
				},
			),
		),
	];
}

/**
 * What the impostor cards cost per frame on each GPU path: a field of 152 cards fills the window,
 * and the page draws it with the whole batch hidden and shown again, in turns, and with its three
 * nearest views and its nearest view alone. D-274 records the results.
 */
export function impostorCostPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [];
	for (const [path, tier] of ALPHA_MASK_PATHS)
		items.push(
			pageItem(
				`impostor-cost-${path}`,
				'impostor-cost',
				{ kind: 'impostor-cost', tier },
				{ switches: [`gpu=${path}`], timeoutSeconds: EFFECT_TIMEOUT_SECONDS },
			),
		);
	return items;
}

/**
 * How long one page of the impostor frame plan may take: the demo builds its forest in code, draws
 * its first frame, measures five seconds and reads the overlay.
 */
const IMPOSTOR_FRAME_TIMEOUT_SECONDS = 600;

/**
 * The impostors demo at each preset that a GPU path draws, for the far-tree task's frame check: the
 * demo that shows the far cards holds the frame ceiling of D-241 at its preset. Each page fixes its
 * path and its preset, and holds the render scale at 1 with the governor's target at a rate that no
 * frame misses, so each preset's own cost shows. The capabilities page comes first, so a device
 * without WebGPU skips those pages.
 */
export function impostorFramePlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
	];
	for (const { path, tier, presets } of PRESET_PATHS)
		for (const preset of presets)
			items.push(
				pageItem(
					`impostor-frame-${preset}-${path}`,
					'demo-device',
					{ kind: 'probe', tier },
					{
						switches: [
							`gpu=${path}`,
							'demo=impostors',
							`preset=${preset}`,
							'target-fps=1',
							'seconds=5',
						],
						timeoutSeconds: IMPOSTOR_FRAME_TIMEOUT_SECONDS,
					},
				),
			);
	return items;
}

/**
 * A canvas screen's refresh cost on each GPU path: a 1024 x 1024 OffscreenCanvas whose 256 x 256
 * rectangle refreshes at 30 Hz. The page times the refresh in the sketch and reports the frame's
 * GPU and CPU time with refreshes and without them. D-204 records the figures.
 */
export function canvasCostPlan(): PlanItem<Check>[] {
	// The measured windows double up to half a minute on a slow GPU, and a second window then draws
	// the same frames without the refresh.
	const timeoutSeconds = 120;
	return [
		pageItem(
			'canvas-texture-webgpu',
			'canvas-texture',
			{ kind: 'probe', tier: 'webgpu' },
			{ switches: ['gpu=webgpu', 'preset=high'], timeoutSeconds },
		),
		pageItem(
			'canvas-texture-webgl2',
			'canvas-texture',
			{ kind: 'probe', tier: 'webgl2' },
			{ switches: ['gpu=webgl2', 'preset=high'], timeoutSeconds },
		),
	];
}

/**
 * The wind governor's stress plan: a field of cards that reads the wind, with the load off, on
 * until the frame-budget governor steps, then off again, at each preset on core WebGPU. The page
 * reports the governor's steps, the wind's settings and whether the cards still move, and names the
 * instance limit that its load had to fit. Nothing judges the figures; the run's record shows what
 * each device did.
 */
export function windStressPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [];
	for (const preset of ['low', 'medium', 'high', 'ultra'])
		items.push(
			pageItem(
				`wind-stress-${preset}`,
				'wind-stress',
				{ kind: 'probe', tier: 'webgpu' },
				{
					// The page clamps the load to the device's instance limit, so a phone takes a
					// smaller load than a Mac and says so.
					switches: ['gpu=webgpu', `preset=${preset}`, 'cards=500000'],
					timeoutSeconds: 240,
				},
			),
		);
	return items;
}

/**
 * What a tree of cluster patches costs: the heightfield of the cluster-cost page, timed at three
 * camera distances on one GPU path, so the figures show both the saving that coarse patches make
 * and the cost of the pass that picks them. D-213 records the results.
 */
export function clusterCostPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [];
	for (const [path, tier] of ALPHA_MASK_PATHS)
		items.push(
			pageItem(
				`cluster-${path}`,
				'cluster-cost',
				{ kind: 'cluster', tier },
				{
					// The patch route draws on WebGPU's indirect path and on WebGL2 with
					// `WEBGL_multi_draw`, so the switches keep the start-up probe from choosing
					// the direct path, which draws the whole levels and would time another
					// drawing.
					switches: [`gpu=${path}`, 'preset=high', 'direct=off'],
					timeoutSeconds: EFFECT_TIMEOUT_SECONDS,
				},
			),
		);
	return items;
}

/**
 * The GPU paths of the history cost plan, with the tier that each draws on.
 */
const HISTORY_PATHS = [
	['webgpu', 'webgpu'],
	['compat', 'webgpu'],
	['webgl2', 'webgl2'],
] as const;

/**
 * What a compute pass's history costs: the compute-state page's cost case, which runs a 256 by 256
 * pass of 40 steps in a frame and measures three seconds, then measures three seconds again with
 * the pass switched off. A history pass keeps two states and copies the newest one, and the WebGL2
 * fragment form draws each step into its own target, so each path's own figure shows. The page
 * reports the frame interval and the CPU time, the GPU time where the device times it, and the
 * bytes that the pass's texel memory takes. M3-V13 records the figures.
 */
export function historyCostPlan(): PlanItem<Check>[] {
	return HISTORY_PATHS.map(([path, tier]) =>
		pageItem(
			`history-cost-${path}`,
			'compute-state',
			{ kind: 'probe', tier },
			{ switches: [`gpu=${path}`, 'case=cost'], timeoutSeconds: 180 },
		),
	);
}

/**
 * The two-step probe: the sharpening's sketch with `?two-step=report`, a development page that logs
 * the two-step pass's answers once its frame is on screen, with the browser and the WebGL2 path's
 * compile state. One page holds the frame the image test draws, as the manifest runs it, and one
 * plays it live, as an effect cost page does. A run names the browsers to compare, and their lines
 * read side by side. It times nothing.
 */
export function twoStepPlan(): PlanItem<Check>[] {
	const sketch = encodeURIComponent('/tests/pages/sketches/sharpen-sketch.ts?sharpen=1');
	return [
		{
			id: 'two-step-held',
			path: `/tests/pages/image.html?gpu=webgl2&hold=0&preset=high&size=320x180&two-step=report&sketch=${sketch}`,
			timeoutSeconds: EFFECT_TIMEOUT_SECONDS,
			check: { kind: 'probe', tier: 'webgl2' },
		},
		{
			id: 'two-step-live',
			path: '/tests/pages/effect-cost.html?gpu=webgl2&scale=1&effect=sharpen&strength=1&two-step=report',
			timeoutSeconds: EFFECT_TIMEOUT_SECONDS,
			check: { kind: 'probe', tier: 'webgl2' },
		},
	];
}

/**
 * The splats add-on's streaming on each GPU path: the page reads a stream index from the test
 * server and downloads only the chunks that the view needs, whose count the preset's budget caps.
 * The page reports the splats that draw against the budget, the chunks and bytes that arrived, the
 * frame rate, the first-frame time and the bytes that the page downloaded. Each path runs the whole
 * cloud and a quarter of it at the same pixel count, so the two show whether the cost follows the
 * count or the screen's fill. Each path then times the splats demo, a real scan of 1.7 million
 * splats that streams from the sample content, at the preset that the engine chooses. The
 * capabilities page comes first, so a device without WebGPU skips that page.
 */
export function splatsPlan(): PlanItem<Check>[] {
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		...(['webgpu', 'webgl2'] as const).flatMap((tier) => [
			pageItem(
				`splats-stream-${tier}`,
				'splats-stream',
				{ kind: 'probe', tier },
				{ switches: [`gpu=${tier}`, 'splats=400000', 'seconds=3'], timeoutSeconds: 180 },
			),
			pageItem(
				`splats-quarter-${tier}`,
				'splats-stream',
				{ kind: 'probe', tier },
				{ switches: [`gpu=${tier}`, 'splats=100000', 'seconds=3'], timeoutSeconds: 180 },
			),
			pageItem(
				`splats-scan-${tier}`,
				'demo-frames',
				{ kind: 'probe', tier },
				// The demo draws before the whole scan has arrived; `grown` waits for it, so the frames
				// sample the whole scan.
				{ switches: [`gpu=${tier}`, 'demo=splats', 'grown', 'seconds=5'], timeoutSeconds: 300 },
			),
		]),
	];
}

/** The demos that the vegetation plan times on each device. */
const VEGETATION_DEMOS = ['creek', 'forest'] as const;
/**
 * The GPU paths of the vegetation plan's pages, with the tier that each draws on. A device that
 * offers compatibility mode only runs that path in place of the core WebGPU one.
 */
const VEGETATION_PATHS = [
	['webgpu', 'webgpu'],
	['compat', 'webgpu'],
	['webgl2', 'webgl2'],
] as const;
/** The presets that each demo runs at, in the order that the plan runs them. */
const VEGETATION_PRESETS = ['low', 'medium', 'high', 'ultra'] as const;
/**
 * How long one page of the vegetation plan may take: a showcase scene loads its models through the
 * cloud's tunnel, builds its detail at the preset, draws its first frame, measures the frames, and
 * then waits for the overlay's figures.
 */
const VEGETATION_TIMEOUT_SECONDS = 900;
/**
 * The switch that holds a demo's first frame until its models stand. A live Creek draws its garden
 * first and stands its models as they land, so a page that times it asks for the finished garden.
 */
const grownFirst = (demo: string): string[] => (demo === 'creek' ? ['grown'] : []);

/**
 * Creek and the forest demo at every preset on each GPU path, for M3-V1's vegetation budgets: the
 * frame interval, CPU time per frame, GPU time per pass, the triangles drawn and the memory at a
 * fixed preset. Each page fixes its path and its preset, so the start-up check cannot lower either.
 * The whole dress of both demos ships at one preset, so the figures compare across presets, and a
 * page that a device cannot run is skipped by the capabilities page's report.
 */
export function vegetationPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
	];
	for (const demo of VEGETATION_DEMOS)
		for (const preset of VEGETATION_PRESETS)
			for (const [path, tier] of VEGETATION_PATHS)
				items.push(
					pageItem(
						`vegetation-${demo}-${preset}-${path}`,
						'demo-device',
						{ kind: 'probe', tier },
						{
							switches: [
								`gpu=${path}`,
								`demo=${demo}`,
								`preset=${preset}`,
								// The governor's target stays at a rate that no frame misses, so it holds the
								// whole render scale and each preset's own cost shows.
								'target-fps=1',
								'seconds=5',
								...grownFirst(demo),
							],
							timeoutSeconds: VEGETATION_TIMEOUT_SECONDS,
						},
					),
				);
	// The same scenes as an app runs them, with the display as the target, so the row says what the
	// device actually holds. Phones and tablets run the governor, and the settle gives its steps time
	// to answer. A desktop leaves it off, so its rows show the frames that the whole picture costs.
	// Three windows say whether the answer held. Only the core WebGPU path takes these, which keeps
	// the plan's length: the governor takes the same steps on every path.
	for (const demo of VEGETATION_DEMOS)
		for (const preset of ['medium', 'high', 'ultra'] as const)
			items.push(
				pageItem(
					`vegetation-${demo}-${preset}-governed`,
					'demo-device',
					{ kind: 'probe', tier: 'webgpu' },
					{
						switches: [
							'gpu=webgpu',
							`demo=${demo}`,
							`preset=${preset}`,
							'target-fps=display',
							'seconds=5',
							'settle=90',
							'windows=3',
							'still-route=on',
							...grownFirst(demo),
						],
						timeoutSeconds: VEGETATION_TIMEOUT_SECONDS,
					},
				),
			);
	// The settled page's control: the same held camera with no settle, so a reader can tell scene
	// growth from the camera's movement.
	items.push(
		pageItem(
			'vegetation-creek-high-still',
			'demo-device',
			{ kind: 'probe', tier: 'webgpu' },
			{
				switches: [
					'gpu=webgpu',
					'demo=creek',
					'preset=high',
					'target-fps=1',
					'seconds=5',
					'still-route=on',
					...grownFirst('creek'),
				],
				timeoutSeconds: VEGETATION_TIMEOUT_SECONDS,
			},
		),
	);
	// The settled pages: a held camera, the whole render scale, and time for the scene to finish
	// building, so a row measures the scene a player holds rather than its first frames. The
	// immediate pages above measure five seconds after the first frame, and the Creek High pair says
	// how far apart the two scenes are: 12,200 objects and 2,000,000 triangles against 24,800 and
	// 8,050,000.
	for (const demo of VEGETATION_DEMOS)
		for (const preset of ['medium', 'high', 'ultra'] as const)
			items.push(
				pageItem(
					`vegetation-${demo}-${preset}-settled`,
					'demo-device',
					{ kind: 'probe', tier: 'webgpu' },
					{
						switches: [
							'gpu=webgpu',
							`demo=${demo}`,
							`preset=${preset}`,
							'target-fps=1',
							'seconds=5',
							'settle=90',
							'windows=3',
							'still-route=on',
							...grownFirst(demo),
						],
						timeoutSeconds: VEGETATION_TIMEOUT_SECONDS,
					},
				),
			);
	return items;
}

/**
 * What the grass on one hill costs at each preset that a GPU path draws, for M3-V8: the frame's
 * GPU time, its per-pass breakdown where the device times passes, the CPU time and the draw calls.
 * The page places 20,000 tufts at High, culls each view, thins the far tufts, draws a preset's
 * share of them, and measures five seconds. Its sun casts, so its rows hold the near shadow pass.
 * The 20,000 hill is a stress case with no ceiling. Four rows draw the hill at the densities that
 * D-241's ceilings name, those of the earlier Creek's grassy valley: 2.0 tufts on each square meter
 * of its 160 meter valley and 5.9 on its densest bank strip. Each density runs with and without the view cull and
 * the far share, so the cull's own change shows on that scene.
 */
export function vegetationGrassPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [];
	for (const { path, tier, presets } of PRESET_PATHS)
		for (const preset of presets)
			items.push(
				pageItem(
					`vegetation-grass-${preset}-${path}`,
					'vegetation-grass',
					{ kind: 'probe', tier },
					{
						switches: [`gpu=${path}`, `preset=${preset}`, 'seconds=5', 'warmup=8', 'shadows'],
						timeoutSeconds: 600,
					},
				),
			);
	// The hill is 34 by 34 meters, so 2.0 tufts on each square meter is 2,312 at High and 5.9 is
	// 6,820. The strip's own count would leave the rest of the hill bare, so the row spreads it.
	const CREEK_DENSITY = [
		['2', 2312],
		['5-9', 6820],
	] as const;
	for (const [name, tufts] of CREEK_DENSITY)
		for (const cull of [true, false])
			items.push(
				pageItem(
					`vegetation-grass-creek-${name}${cull ? '' : '-nocull'}-webgpu`,
					'vegetation-grass',
					{ kind: 'probe', tier: 'webgpu' },
					{
						switches: [
							'gpu=webgpu',
							'preset=high',
							'seconds=5',
							'warmup=8',
							'shadows',
							`tufts=${tufts}`,
							...(cull ? [] : ['cull=off']),
						],
						timeoutSeconds: 600,
					},
				),
			);
	// The same scene and sun with no grass, which gives the base frame that the ceiling meets
	// before the add-on draws anything.
	items.push(
		pageItem(
			'vegetation-grass-nograss-webgpu',
			'vegetation-grass',
			{ kind: 'probe', tier: 'webgpu' },
			{
				switches: ['gpu=webgpu', 'preset=high', 'seconds=5', 'warmup=8', 'shadows', 'grass=off'],
				timeoutSeconds: 600,
			},
		),
	);
	return items;
}

/**
 * The wind field's cost on a device, at the grid shapes and pressure counts that the preset rows
 * take: the two flat grids that Low would take, the flat 64x64 of Medium, the four layers of 128x128
 * of High and the volume 64x24x64 of Ultra. Each page runs the solver's shipped cycle and a chain of
 * the same work per step at every pressure count that its shape's rows name. A phone on WebGL2 has
 * no GPU timer, so the page's frame interval and busiest thread carry its rows.
 */
const WIND_FIELD_COST_SHAPES = [
	{ shape: 'flat-32', points: '1,8' },
	{ shape: 'flat-64', points: '1,8,16' },
	{ shape: 'layered-4x128', points: '1,8,24' },
	{ shape: 'volume-64x24x64', points: '1,24,40' },
] as const;

/**
 * The GPU paths of the wind field's device pages, with the shapes that each path needs. WebGL2 pays
 * one fixed cost for each solver run, so its cells barely move the figure and two flat grids answer
 * it. The layered and volume shapes need WebGPU's layers.
 */
const WIND_FIELD_COST_PATHS = [
	{ path: 'webgpu', tier: 'webgpu', shapes: WIND_FIELD_COST_SHAPES.map((one) => one.shape) },
	{ path: 'compat', tier: 'webgpu', shapes: ['flat-64', 'layered-4x128'] },
	{ path: 'webgl2', tier: 'webgl2', shapes: ['flat-32', 'flat-64'] },
] as const;

/**
 * What the wind add-on's field costs on a device, for the preset rows' budgets: the solver's shipped
 * cycle and a chain of the same work per step at each pressure count of the row. D-283 records the
 * figures and the budget that each preset takes.
 */
export function windFieldCostPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [];
	for (const { path, tier, shapes } of WIND_FIELD_COST_PATHS)
		for (const shape of shapes) {
			const points = WIND_FIELD_COST_SHAPES.find((one) => one.shape === shape)?.points ?? '1,8';
			items.push(
				pageItem(
					`wind-field-${shape}-${path}`,
					'wind-field-cost',
					{ kind: 'probe', tier },
					{
						switches: [
							`gpu=${path}`,
							`shape=${shape}`,
							`points=${points}`,
							'seconds=2',
							'rounds=3',
						],
						timeoutSeconds: 600,
					},
				),
			);
		}
	return items;
}

/** The GPU paths that a wind reader's cost page draws. */
const WIND_READER_PATHS = [
	{ path: 'webgpu', tier: 'webgpu' },
	{ path: 'compat', tier: 'webgpu' },
	{ path: 'webgl2', tier: 'webgl2' },
] as const;

/**
 * What one more texture read for each vertex costs a flag and a water surface: each reader draws
 * with the field's read and without it, on every GPU path, so the difference between the two pages
 * is the read.
 */
export function windReaderCostPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [];
	for (const { path, tier } of WIND_READER_PATHS)
		for (const reader of ['flag', 'water'] as const)
			for (const read of ['on', 'off'] as const)
				items.push(
					pageItem(
						`wind-reader-${reader}-${read}-${path}`,
						'wind-reader-cost',
						{ kind: 'probe', tier },
						{
							switches: [`gpu=${path}`, `reader=${reader}`, `read=${read}`, 'seconds=3'],
							timeoutSeconds: 600,
						},
					),
				);
	return items;
}

/**
 * How long one page of the terrain plan may take: the demo builds its ground, its layers and its
 * boulders, draws its first frame, then measures five seconds and reads the overlay.
 */
const TERRAIN_TIMEOUT_SECONDS = 600;

/**
 * The terrain demo at each preset that a GPU path draws, for the terrain add-on's cost per preset:
 * the frame interval, CPU time per frame, GPU time per pass, the triangles drawn and the memory.
 * Each page fixes its path and its preset, so the start-up check cannot lower either, and holds the
 * render scale at 1 with the governor's target at a rate that no frame misses, so each preset's own
 * cost shows. The capabilities page comes first, so a device without WebGPU skips those pages.
 */
export function terrainPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
	];
	for (const { path, tier, presets } of PRESET_PATHS)
		for (const preset of presets) {
			items.push(
				pageItem(
					`terrain-${preset}-${path}`,
					'demo-device',
					{ kind: 'probe', tier },
					{
						switches: [
							`gpu=${path}`,
							'demo=terrain',
							`preset=${preset}`,
							'target-fps=1',
							'seconds=5',
						],
						timeoutSeconds: TERRAIN_TIMEOUT_SECONDS,
					},
				),
			);
			// The morph's own cost: one pair a preset and path, the same held view with the morph
			// on and off. The demo's own camera orbits, so a moving pair draws a different
			// selection on each side: the first S25 pair drew 22% more triangles off only because
			// its measure began at another point. Both items therefore ask for the held view.
			for (const side of ['on', 'off'] as const)
				items.push(
					pageItem(
						`terrain-${preset}-${path}-morph-${side}`,
						'demo-device',
						{ kind: 'probe', tier },
						{
							switches: [
								`gpu=${path}`,
								'demo=terrain',
								`preset=${preset}`,
								'target-fps=1',
								'seconds=5',
								'still',
								...(side === 'off' ? ['morph=off'] : []),
							],
							timeoutSeconds: TERRAIN_TIMEOUT_SECONDS,
						},
					),
				);
		}
	return items;
}

/**
 * The terrain demo with a still camera, for the shadow redraw that a morphing caster causes: the
 * pages draw the same ground from the same eye, one with the morph on and one with it off, and a
 * third that keeps the far cascades to their turns, which is the same casters over a cascade that
 * stays cached.
 */
const TERRAIN_SHADOW_VARIANTS = [
	{ id: 'morph-on', switches: ['morph=on'] },
	{ id: 'morph-off', switches: ['morph=off'] },
	{ id: 'follow-off', switches: ['morph=on', 'follow=off'] },
] as const;

export function terrainShadowPlan(): PlanItem<Check>[] {
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		...TERRAIN_SHADOW_VARIANTS.map(({ id, switches }) =>
			pageItem(
				`terrain-shadow-${id}`,
				'demo-device',
				{ kind: 'probe', tier: 'webgpu' },
				{
					switches: [
						'gpu=webgpu',
						'demo=terrain',
						'preset=high',
						'target-fps=1',
						'seconds=5',
						'still',
						...switches,
					],
					timeoutSeconds: TERRAIN_TIMEOUT_SECONDS,
				},
			),
		),
	];
}

/**
 * How long one visit of the Island phones study may take: a phone loads the Island's production
 * build, builds its town, trees and ground, settles, and measures up to nineteen windows.
 */
const ISLAND_PHONES_TIMEOUT_SECONDS = 1200;

/** The study page's address in its production build, with the switches of one visit. */
const islandPhonesPath = (switches: string) =>
	loadPath(
		{ kind: 'warm', key: runnerKey('island-phones') },
		`bench/research/island-phones/pages/island.html?${switches}`,
	);

/** Each part of the Island hidden in turn, with the whole scene between them. */
const ISLAND_PARTS = [
	'town',
	'trees.shrubs.cypress',
	'cards.casters',
	'grass',
	'ground',
	'reflection',
	'shadows',
];

/** Trial changes, each for one window between whole-scene windows. */
const ISLAND_TRIALS = [
	'try:cards1',
	'casters',
	'try:shadow300',
	'try:shadow150',
	'try:reflect4',
	'try:lod4',
];

/** Steps of a visit that measures each of `steps` between whole-scene windows. */
const between = (steps: readonly string[]) =>
	['base', ...steps.flatMap((step) => [step, 'base'])].join(',');

/**
 * The Island's town view on a phone, for the phones study (bench/research/island-phones). The visits
 * run in this order: the cloud runs' Medium at one pixel per CSS pixel, which brackets the run
 * against the terrain-batching figures; the preset and scale that a visitor gets, with the governor
 * on; Low at the phone's own pixel ratio with each part hidden in turn, then with each trial change;
 * Low's start-time choices in turns (as it ships, moment transparency off, the depth prepass on, as
 * it ships); and the cloud runs' Medium again. Each visit measures windows of five seconds, so a
 * phone that draws 10 to 20 frames a second still times several frames in each.
 */
export function islandPhonesPlan(): PlanItem<Check>[] {
	const own = 'fill&dpr=preset&warm=30&seconds=5';
	const visits: [string, string][] = [
		['cloud-medium-1', 'preset=medium&fill&dpr=1&warm=30&seconds=5&steps=base,base,base'],
		['visitor', `preset=auto&governor=on&${own}&steps=base,base,base`],
		['low-parts', `preset=low&${own}&steps=${between(ISLAND_PARTS)}`],
		['low-trials', `preset=low&${own}&steps=${between(ISLAND_TRIALS)}`],
		['low-start-1', `preset=low&${own}&steps=base,base,base`],
		['low-mt0', `preset=low&mt=0&${own}&steps=base,base,base`],
		['low-prepass1', `preset=low&prepass=1&${own}&steps=base,base,base`],
		['low-start-2', `preset=low&${own}&steps=base,base,base`],
		['cloud-medium-2', 'preset=medium&fill&dpr=1&warm=30&seconds=5&steps=base,base,base'],
	];
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		...visits.map(([id, switches]) => ({
			id: `island-phones-${id}`,
			path: islandPhonesPath(switches),
			timeoutSeconds: ISLAND_PHONES_TIMEOUT_SECONDS,
			check: { kind: 'probe', tier: 'webgl2' } as Check,
		})),
	];
}

/**
 * The pages for the bisect of the Creek stall on Apple WebGPU: Creek at Low, Medium and High on core
 * WebGPU, and at Low in compatibility mode. Each holds the whole render scale, measures 5 s and waits
 * for the finished garden. The time limit is short, so a page that stalls ends its session instead of
 * holding it for a vegetation page's full limit.
 */
export function webgpuStallPlan(): PlanItem<Check>[] {
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		...(['low', 'medium', 'high'] as const).map((preset) =>
			pageItem(
				`creek-webgpu-stall-${preset}`,
				'demo-device',
				{ kind: 'probe', tier: 'webgpu' },
				{
					switches: [
						'gpu=webgpu',
						'demo=creek',
						`preset=${preset}`,
						'target-fps=1',
						'seconds=5',
						...grownFirst('creek'),
					],
					timeoutSeconds: 240,
				},
			),
		),
		pageItem(
			'creek-compat-stall-low',
			'demo-device',
			{ kind: 'probe', tier: 'webgpu' },
			{
				switches: [
					'gpu=compat',
					'demo=creek',
					'preset=low',
					'target-fps=1',
					'seconds=5',
					...grownFirst('creek'),
				],
				timeoutSeconds: 240,
			},
		),
	];
}

/**
 * The parts of Creek's frame on one device: Creek at a preset on a GPU path, on its still route with
 * the garden grown, once whole and once without each part or with each setting in turn, so the
 * differences name the part that costs the most there. The `rule` and `msaa` loads take turns: the
 * preset's own anti-aliasing against MSAA forced on. The `live` loads stand the garden after
 * the first frame, as a visitor sees it; a `prod` load fetches the production build cold, and a
 * `trail` load reads 40 windows and every slow frame, for a start that stops drawing. The phone
 * town at Low gives the same choice on a scene whose frame copies no scene.
 */
export function creekCostPlan(): PlanItem<Check>[] {
	const variants: [string, string[]][] = [
		['whole', []],
		['no-clouds', ['without=clouds']],
		['no-water', ['without=water']],
		['no-plants', ['without=plants']],
		['no-ao', ['off=ao']],
		['no-shadows', ['off=shadows']],
		['no-bloom', ['off=bloom']],
		['fxaa', ['antialias=fxaa']],
		['half', ['render-scale=0.5']],
		['bare', ['without=plants', 'off=shadows']],
		['aa-none', ['antialias=none']],
		['prepass', ['prepass=on']],
		['hdr-off', ['hdr=off']],
		['live', []],
		['live-settled', ['settle=150', 'windows=2']],
		['live-prod', ['settle=150', 'windows=2']],
		['live-prod-long', ['settle=600', 'windows=2']],
		['live-prod-trail', ['windows=40', 'slow=3000']],
		['live-prod-trail-np', ['windows=40', 'slow=3000', 'without=plants']],
		['live-trail-programs', ['windows=40', 'slow=3000', 'gl-timing=programs']],
		['live-prod-programs', ['windows=40', 'slow=3000', 'gl-timing=programs']],
		['rule-a', []],
		['msaa-a', ['antialias=msaa']],
		['msaa-b', ['antialias=msaa']],
		['rule-b', []],
		['rule-c', []],
		['msaa-c', ['antialias=msaa']],
		['no-water-aa-none', ['without=water', 'antialias=none']],
		['no-clouds-aa-none', ['without=clouds', 'antialias=none']],
		['no-plants-aa-none', ['without=plants', 'antialias=none']],
	];
	const items: PlanItem<Check>[] = [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
	];
	for (const [path, tier] of [
		['webgpu', 'webgpu'],
		['webgl2', 'webgl2'],
	] as const)
		for (const preset of ['low', 'medium'] as const)
			for (const [name, switches] of variants)
				items.push(
					pageItem(
						`creek-cost-${preset}-${path}-${name}`,
						'demo-device',
						{ kind: 'probe', tier },
						{
							switches: [
								`gpu=${path}`,
								'demo=creek',
								`preset=${preset}`,
								'target-fps=1',
								'seconds=8',
								// Every frame is timed, so a frame rate of a few frames a second still gives
								// enough GPU readings in the window.
								'gpu-samples=every',
								'still-route=on',
								// A live page stands the garden after its first frame, as a visitor sees it.
								...(name.startsWith('live') ? [] : grownFirst('creek')),
								...switches,
							],
							// A settled live page waits for its garden to stand before it measures.
							timeoutSeconds: name.endsWith('-long') ? 900 : name.startsWith('live-') ? 600 : 300,
							// A production load fetches each shader file on first use, as a visitor's does.
							...(name.includes('-prod') && {
								load: {
									kind: 'cold' as const,
									key: runnerKey(`creek-cost-${preset}-${path}-${name}`),
								},
							}),
						},
					),
				);
	// The phone town at Low in the preset's own mode. It copies no scene in the middle of its frames.
	items.push(
		benchItem(
			'creek-cost-town-low-webgpu',
			'null3d-webgpu',
			{ seconds: 10, variant: 'preset=low&governor=off' },
			's4',
		),
	);
	return items;
}

/**
 * The water's reflection while the camera moves, against the same page holding still. The pages are
 * the ocean's, whose sketch passes its camera into the water and whose camera circles it: at Low the
 * reflection draws in every second frame at rest and in every frame while the view moves, so the
 * pair prices that per-frame draw on one device, in one session. The Creek takes the same camera,
 * and its own still-route page pairs the same way once its sketch passes the camera.
 */
export function reflectionMotionPlan(): PlanItem<Check>[] {
	const sea = (id: string, still: boolean): PlanItem<Check> =>
		pageItem(
			id,
			'demo-device',
			{ kind: 'probe', tier: 'webgpu' },
			{
				switches: [
					'demo=ocean',
					'preset=low',
					'seconds=10',
					'windows=2',
					...(still ? ['still'] : []),
				],
				timeoutSeconds: 600,
			},
		);
	return [sea('sea-reflection-still', true), sea('sea-reflection-moving', false)];
}

/**
 * The presets that the Skyway plan fixes on each GPU path. High is a Mac's target: the display's
 * rate at DPR 2.
 */
const SKYWAY_PRESETS = ['low', 'medium', 'high'] as const;
/** How long each Skyway page measures, in seconds: the route's opening hold and the glide after it. */
const SKYWAY_SECONDS = 8;
/**
 * How long one Skyway page may take: the demo builds its city in code, starts on a slow phone, and
 * then measures. A cloud phone took half a minute just to reach its first frame.
 */
const SKYWAY_TIMEOUT_SECONDS = 300;

/**
 * Skyway's frame on each GPU path, for M3-C1's frame target: the Low, Medium and High presets, each
 * with the governor off and the render scale held at 1, so every figure is the same drawing on
 * every run. High is the preset that a Mac's target names.
 * The render scale is what the governor would otherwise lower under load, and a lowered scale would
 * hide the cost that the task is looking for. A page at each path's chosen preset, with the
 * engine's choice of the governor, says what a visitor's device draws as the demo runs.
 *
 * The page times the demo live, from its opening shot, and reports the frame rate, the frame
 * intervals, the CPU time, the GPU time per pass, the draw calls and the triangles. Its overlay
 * comes after the measure, so its sampling costs none of the timed frames. The capabilities page
 * comes first, so a device without WebGPU skips those pages. `--switches` adds page switches, such
 * as `without=traffic` to time the lanes without the traffic.
 */
export function skywayPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
	];
	for (const { path, tier } of [
		{ path: 'webgpu', tier: 'webgpu' },
		{ path: 'webgl2', tier: 'webgl2' },
	] as const) {
		items.push(
			pageItem(
				`skyway-${path}-chosen`,
				'demo-device',
				{ kind: 'probe', tier },
				{
					switches: [`gpu=${path}`, 'demo=skyway', `seconds=${SKYWAY_SECONDS}`],
					timeoutSeconds: SKYWAY_TIMEOUT_SECONDS,
				},
			),
		);
		for (const preset of SKYWAY_PRESETS)
			items.push(
				pageItem(
					`skyway-${path}-${preset}`,
					'demo-device',
					{ kind: 'probe', tier },
					{
						switches: [
							`gpu=${path}`,
							'demo=skyway',
							`preset=${preset}`,
							'governor=off',
							'render-scale=1',
							`seconds=${SKYWAY_SECONDS}`,
						],
						timeoutSeconds: SKYWAY_TIMEOUT_SECONDS,
					},
				),
			);
	}
	return items;
}

/**
 * The parts of Skyway that a cost sweep leaves out in turn: the page's extra switches, and what the
 * figure then says. Each page draws the same shot at the same preset with one cost absent, so the
 * difference from the base page is that cost's share of the frame.
 */
const SKYWAY_COSTS = [
	{ name: 'base', switches: [] as readonly string[] },
	{ name: 'no-traffic', switches: ['without=traffic'] },
	{ name: 'no-rain', switches: ['without=rain'] },
	{ name: 'no-ssr', switches: ['without=ssr'] },
	{ name: 'no-ao', switches: ['off=ao'] },
	{ name: 'no-towers', switches: ['without=towers'] },
	{ name: 'no-lamps', switches: ['without=lamps'] },
	// The same page as the first one, so a sweep whose device warms up over its pages shows how much
	// of a difference a later page's figure carries on that account alone.
	{ name: 'base-again', switches: [] as readonly string[] },
] as const;

/**
 * Skyway's frame with one cost left out at a time, on the Low preset with the governor off and the
 * render scale held at 1, for a cost hunt that must name the part of the frame that holds a device
 * back. `skyway-cost-base` repeats the measured page, so the sweep compares within one session and
 * one warm device. The Low preset is the one that every device runs, and the one whose costs matter
 * on a phone.
 */
export function skywayCostPlan(): PlanItem<Check>[] {
	const items = SKYWAY_COSTS.map(({ name, switches }) =>
		pageItem(
			`skyway-cost-${name}`,
			'demo-device',
			{ kind: 'probe', tier: 'webgl2' },
			{
				switches: [
					'gpu=webgl2',
					'demo=skyway',
					'preset=low',
					'governor=off',
					'render-scale=1',
					`seconds=${SKYWAY_SECONDS}`,
					...switches,
				],
				timeoutSeconds: SKYWAY_TIMEOUT_SECONDS,
			},
		),
	);
	// The whole scene again on the other GPU path, at the end of the session, so a device with both
	// paths says what its default one draws when warm. A device without WebGPU skips the page.
	items.push(
		pageItem(
			'skyway-cost-base-webgpu',
			'demo-device',
			{ kind: 'probe', tier: 'webgpu' },
			{
				switches: [
					'gpu=webgpu',
					'demo=skyway',
					'preset=low',
					'governor=off',
					'render-scale=1',
					`seconds=${SKYWAY_SECONDS}`,
				],
				timeoutSeconds: SKYWAY_TIMEOUT_SECONDS,
			},
		),
	);
	return items;
}

/** The length of each window of the skyway soak plan, and how many of them fill its hour. */
const SOAK_WINDOW_SECONDS = 300;
const SOAK_WINDOWS = 12;

/**
 * Skyway at High with the governor off for an hour, for the task's memory target: each window
 * carries its frame intervals and the engine's memory, and the page reads the overlay's texture and
 * buffer figures after each one, so a run shows whether the memory holds rather than asserting it.
 * The item's time limit covers the hour and the page's own start.
 */
export function skywaySoakPlan(): PlanItem<Check>[] {
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		pageItem(
			'skyway-soak-webgpu',
			'demo-device',
			{ kind: 'probe', tier: 'webgpu' },
			{
				switches: [
					'gpu=webgpu',
					'demo=skyway',
					'preset=high',
					'governor=off',
					'render-scale=1',
					`seconds=${SOAK_WINDOW_SECONDS}`,
					`windows=${SOAK_WINDOWS}`,
				],
				timeoutSeconds: SOAK_WINDOW_SECONDS * SOAK_WINDOWS + 900,
			},
		),
	];
}

/**
 * Skyway at High with the governor off, measuring short windows, to catch a long frame and name its
 * parts. The engine times every drawn frame here rather than one in eleven, so the parts belong to
 * the frame that broke the threshold, and the page reports that frame's own intervals, threads and
 * window changes. The threshold sits under the 50 ms ceiling, so a page names the frames that come
 * close to it as well as those that break it. The item's time limit covers the page's start and the
 * minute of windows.
 */
export function skywayStallPlan(): PlanItem<Check>[] {
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		pageItem(
			'skyway-stall-webgpu',
			'demo-device',
			{ kind: 'probe', tier: 'webgpu' },
			{
				switches: [
					'gpu=webgpu',
					'demo=skyway',
					'preset=high',
					'governor=off',
					'render-scale=1',
					'seconds=5',
					'windows=12',
					'slow=20',
					'gpu-samples=every',
				],
				// The demo's page downloads its modules and builds its city before it draws, and a
				// cold server took more than five minutes to hand them over.
				timeoutSeconds: 5 * 12 + 600,
			},
		),
	];
}

/** Fresh loads of each GPU path in the calibration plan, unless the plan names another number. */
const CALIBRATION_RUNS = 3;
/** How long a load of the calibration plan may take: Creek's load on a weak phone included. */
const CALIBRATION_TIMEOUT_SECONDS = 540;

/** The seconds of the plain reading that each calibration page takes of the preset that runs. */
const PLAIN_SECONDS = 5;

/**
 * The target of the calibration loads near the pass line. On the Pixel 9 with core WebGPU, Creek
 * draws Low far above its pass line, Medium a few per cent above it and High below it, so a climb
 * shows whether short rounds tell a preset that only just holds from one that misses.
 */
const NEAR_LINE_FPS = 9;

/**
 * The warm-up and the measured seconds of a run from a stored result: play twice as long as the
 * stretch of lasting headroom that marks a result. The governor's climb back to the top at the start
 * and a restart of the stretch late in play then still leave time for a mark.
 */
const HEADROOM_SECONDS = 30;

/**
 * The seconds that Creek plays from a stored result at Low once its scene settled: twice the
 * stretch of lasting headroom, as for the phone town.
 */
const CREEK_PLAY_SECONDS = 60;

/**
 * The switches of a light page, where Low leaves clear headroom on a phone: the phone town at a
 * quarter of its pixels.
 */
const LIGHT_SWITCHES = 'maxPixelRatio=0.5';

/**
 * The calibration of Creek's first run on each GPU path, for D-489: each load is a cold load of the
 * page's production build, with fresh shaders and a fresh calibration, as a first visit is. It reports
 * the first frame, when the calibration began and ended, each switch and the preset that it chose, on
 * core WebGPU, in compatibility mode and on WebGL2. Each load then reads the chosen preset plainly once
 * the scene settled. Low and Medium fixed by the address, with the governor off, give the plain rates
 * that the calibration's rounds should match. Loads on core WebGPU with a target near the pass line
 * of a phone's presets show whether its rounds tell them apart, which the runner selects by name for
 * that phone. The phone town, S4, runs on each GPU path from a stored result at Low for 60 s of play,
 * and then at Medium with the governor off: the run fails when the mark and Medium's rate disagree.
 * The town at a quarter of its pixels, where Low leaves clear headroom, must set the mark, and the
 * start after it must find that marked result stored and calibrate again from Low. Creek starts from
 * a stored result at Low on core WebGPU and on WebGL2, plays once its scene settled, and the next
 * start reports the preset that it then runs: a Galaxy S24+ whose owner saw Creek stay at Low,
 * though Medium held, is the case. The capabilities page comes first, so a device without core
 * WebGPU skips that path.
 */
export function calibrationPlan({ runs = CALIBRATION_RUNS }: PlanSettings = {}): PlanItem<Check>[] {
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		...Array.from({ length: runs }, (_, k) =>
			pageItem(
				`calibration-creek-near-line-webgpu-${k + 1}`,
				'demo-calibration',
				{ kind: 'probe', tier: 'webgpu' },
				{
					switches: [
						'gpu=webgpu',
						'demo=creek',
						'check=fresh',
						'shaders=fresh',
						`target-fps=${NEAR_LINE_FPS}`,
						`measure=${PLAIN_SECONDS}`,
					],
					timeoutSeconds: CALIBRATION_TIMEOUT_SECONDS,
					load: { kind: 'cold', key: runnerKey(`calibration-near-line-webgpu-${k + 1}`) },
				},
			),
		),
		...(['webgpu', 'compat', 'webgl2'] as const).flatMap((path) =>
			Array.from({ length: runs }, (_, k) =>
				pageItem(
					`calibration-creek-${path}-${k + 1}`,
					'demo-calibration',
					{ kind: 'probe', tier: path === 'webgl2' ? 'webgl2' : 'webgpu' },
					{
						switches: [
							`gpu=${path}`,
							'demo=creek',
							'check=fresh',
							'shaders=fresh',
							`measure=${PLAIN_SECONDS}`,
						],
						timeoutSeconds: CALIBRATION_TIMEOUT_SECONDS,
						load: { kind: 'cold', key: runnerKey(`calibration-${path}-${k + 1}`) },
					},
				),
			),
		),
		...(['webgpu', 'webgl2'] as const).flatMap((path) =>
			(['low', 'medium'] as const).map((preset) =>
				pageItem(
					`calibration-creek-fixed-${preset}-${path}`,
					'demo-calibration',
					{ kind: 'probe', tier: path },
					{
						switches: [
							`gpu=${path}`,
							'demo=creek',
							`preset=${preset}`,
							'governor=off',
							'render-scale=1',
							`measure=${PLAIN_SECONDS}`,
						],
						timeoutSeconds: CALIBRATION_TIMEOUT_SECONDS,
						load: { kind: 'cold', key: runnerKey(`calibration-fixed-${preset}-${path}`) },
					},
				),
			),
		),
		...(['webgpu', 'webgl2'] as const).flatMap((path) => {
			const key = runnerKey(`calibration-creek-stored-${path}`);
			const switches = [`gpu=${path}`, 'demo=creek', `storage=stored-${path}`];
			return [
				pageItem(
					`calibration-creek-stored-low-${path}`,
					'demo-calibration',
					{ kind: 'probe', tier: path },
					{
						switches: [...switches, 'stored-preset=low', `play=${CREEK_PLAY_SECONDS}`],
						timeoutSeconds: CALIBRATION_TIMEOUT_SECONDS,
						load: { kind: 'cold', key },
					},
				),
				pageItem(
					`calibration-creek-stored-next-${path}`,
					'demo-calibration',
					{ kind: 'probe', tier: path },
					{
						switches: [...switches, `measure=${PLAIN_SECONDS}`],
						timeoutSeconds: CALIBRATION_TIMEOUT_SECONDS,
						load: { kind: 'warm', key },
					},
				),
			];
		}),
		...(['null3d-webgpu', 'null3d-webgl2'] as const).flatMap((page) => {
			const low = `calibration-headroom-s4-${page}`;
			return [
				benchItem(low, page, { seconds: HEADROOM_SECONDS, stored: 'low' }, 's4'),
				benchItem(
					`calibration-headroom-s4-medium-${page}`,
					page,
					{
						seconds: PLAIN_SECONDS,
						variant: 'preset=medium&governor=off',
						headroom: { kind: 'agrees', with: low },
					},
					's4',
				),
				benchItem(
					`calibration-headroom-light-${page}`,
					page,
					{
						seconds: HEADROOM_SECONDS,
						variant: LIGHT_SWITCHES,
						stored: 'low',
						headroom: { kind: 'marks' },
					},
					's4',
				),
				benchItem(
					`calibration-headroom-light-next-${page}`,
					page,
					{
						seconds: PLAIN_SECONDS,
						variant: LIGHT_SWITCHES,
						stored: 'kept',
						headroom: { kind: 'recalibrates' },
					},
					's4',
				),
			];
		}),
	];
}

/**
 * What each large showcase must keep to on a tablet with 4 GB of memory: the fewest frames a second,
 * and the most GPU memory in MiB, which counts its textures, picture buffers, shadow maps and
 * buffers together. Each limit stands a little outside what the scene does on a Galaxy Tab A9 Plus,
 * so content that makes the scene heavier fails (D-550). Raise a rate when its scene gets faster:
 * the goal is 10 frames a second, which the island does not reach.
 */
export const SMALL_TABLET_LIMITS = {
	creek: { fps: 8, gpuMiB: 192 },
	island: { fps: 5, gpuMiB: 440 },
	skyway: { fps: 10, gpuMiB: 128 },
} as const;
type SmallTabletDemo = keyof typeof SMALL_TABLET_LIMITS;

/**
 * Each large showcase as a visitor on a tablet with 4 GB of memory opens it: the engine picks the
 * preset and the lowest quality tier itself. The page draws for a while first, so the measure
 * covers what the governor settled on. A showcase fails when it draws too few frames, holds too
 * much GPU memory, or loses the GPU, so a heavier scene shows up here before a visitor meets it.
 */
export function smallTabletPlan(): PlanItem<Check>[] {
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		...(Object.keys(SMALL_TABLET_LIMITS) as SmallTabletDemo[]).flatMap((demo) =>
			(['webgpu', 'webgl2'] as const).map((tier) =>
				pageItem(
					`small-tablet-${demo}-${tier}`,
					'demo-frames',
					{ kind: 'playable', tier, demo },
					{
						switches: [`gpu=${tier}`, `demo=${demo}`, 'settle=20', 'seconds=10'],
						timeoutSeconds: 300,
					},
				),
			),
		),
	];
}

/** What a run of a showcase on a small tablet found wrong, from the page's figures. */
export function playableProblems(demo: SmallTabletDemo, result: ItemResult): string[] {
	const limits = SMALL_TABLET_LIMITS[demo];
	const page = result as ItemResult & {
		failures?: string[];
		presentedFps?: number;
		gpuLosses?: number;
		gpuMemory?: { textureBytes: number; bufferBytes: number } | null;
	};
	const problems = (page.failures ?? []).map((failure) => `the engine failed with ${failure}`);
	const fps = page.presentedFps ?? 0;
	if (fps < limits.fps)
		problems.push(`${demo} drew ${fps.toFixed(1)} frames a second, under ${limits.fps}`);
	if (page.gpuLosses) problems.push(`the browser took the GPU away ${page.gpuLosses} times`);
	if (page.gpuMemory) {
		const mib = (page.gpuMemory.textureBytes + page.gpuMemory.bufferBytes) / 2 ** 20;
		if (mib > limits.gpuMiB)
			problems.push(`${demo} holds ${mib.toFixed(0)} MiB of GPU memory, over ${limits.gpuMiB}`);
	} else problems.push('the page reported no GPU memory');
	return problems;
}

/** The showcase demos that the demos plan measures. */
const MEASURED_DEMOS = ['skyway', 'island', 'showroom'] as const;

/**
 * Showcase demos on each GPU path, with the engine's choice of the governor: the frame rate, the display's
 * rate, the first-frame time and the bytes that the page downloaded. Each demo runs at the preset
 * that the engine chooses and again at the High preset, since the chosen preset and High answer
 * different questions. The capabilities page comes first, so a device without WebGPU skips that page.
 */
export function demosPlan(): PlanItem<Check>[] {
	// The engine's own preset answers a showcase's target; High shows what the preset above costs.
	const presets = [
		{ name: 'chosen', preset: undefined },
		{ name: 'high', preset: 'high' },
	] as const;
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		...MEASURED_DEMOS.flatMap((demo) =>
			(['webgpu', 'webgl2'] as const).flatMap((tier) =>
				presets.map(({ name, preset }) =>
					pageItem(
						`demo-${demo}-${tier}-${name}`,
						'demo-frames',
						{ kind: 'probe', tier },
						{
							switches: [
								`gpu=${tier}`,
								`demo=${demo}`,
								'seconds=5',
								...(preset === undefined ? [] : [`preset=${preset}`]),
							],
							timeoutSeconds: 300,
						},
					),
				),
			),
		),
	];
}

/**
 * The demos of the compatibility mode HDR cost plan: Creek, the glass pavilion of the weighted
 * transparency demo, the Island with its sea, and the aurora under its sky layer.
 */
const HDR_COST_DEMOS = ['creek', 'weighted-transparency', 'island', 'aurora'] as const;
/**
 * The HDR cost plan's variants: MSAA as the engine takes it, which effects that need HDR color
 * trade for FXAA; MSAA held on the 8-bit path; and HDR color with FXAA.
 */
const HDR_COST_VARIANTS = [
	['msaa', ['antialias=msaa']],
	['msaa-8bit', ['antialias=msaa', 'hdr=off']],
	['fxaa', ['antialias=fxaa']],
] as const;
/** The HDR cost plan's rounds. */
const HDR_COST_ROUNDS = 2;

/**
 * What HDR color with FXAA costs a device in compatibility mode against the 8-bit path with MSAA,
 * at Medium, for D-499: the frame rate, the GPU time and the first frame of each demo. The variants
 * take turns within a round, and swap their order in the second round, so a phone that warms up
 * slows them alike. Each page reports the anti-aliasing mode that its frames drew with.
 */
export function hdrCostPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
	];
	for (let round = 0; round < HDR_COST_ROUNDS; round++)
		for (const demo of HDR_COST_DEMOS)
			for (const [name, switches] of round % 2 === 0
				? HDR_COST_VARIANTS
				: HDR_COST_VARIANTS.toReversed())
				items.push(
					pageItem(
						`hdr-cost-${demo}-${name}-${round + 1}`,
						'demo-device',
						{ kind: 'probe', tier: 'webgpu' },
						{
							switches: [
								'gpu=compat',
								`demo=${demo}`,
								'preset=medium',
								// The governor's target stays at a rate that no frame misses, so it holds the
								// whole render scale and each variant's own cost shows.
								'target-fps=1',
								'seconds=8',
								...grownFirst(demo),
								...switches,
							],
							timeoutSeconds: VEGETATION_TIMEOUT_SECONDS,
						},
					),
				);
	return items;
}

/**
 * What the shadow map's shape costs the Showroom at Low: the same page four times in one session,
 * twice with Low's two cascades at 1024 and twice with Medium's three at 2048. A check that lowers
 * the preset carries the starting preset's shape, so this pair separates the map's sampling inside
 * the scene draw from everything else that Low draws.
 */
export function showroomShadowPlan(): PlanItem<Check>[] {
	const shapes = ['low', 'medium', 'low', 'medium'] as const;
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		...shapes.map((shape, index) =>
			pageItem(
				`demo-showroom-webgpu-shadow-${shape}-${index + 1}`,
				'demo-frames',
				{ kind: 'probe', tier: 'webgpu' },
				{
					switches: [
						'gpu=webgpu',
						'demo=showroom',
						'seconds=5',
						'preset=low',
						`shadow-shape=${shape}`,
					],
					timeoutSeconds: 300,
				},
			),
		),
	];
}

/**
 * Where the Showroom's frame time at Low goes, for M3-C2: the same page run several ways in one
 * session. On a phone, the governor on and off separates its render-scale steps from the scene's work,
 * and on a desktop, which leaves it off, the pair shows the session's drift; the whole
 * and half render scales separate the scene's own pixels from the frame's fixed cost; a scene with
 * every part left out gives the floor that the engine and the device pay without drawing much; and a
 * light demo on the same path checks that floor independently. The repeated pages show the session's
 * own drift, so a difference between two pages can be told from the device's heat.
 */
export function showroomFpsPlan(): PlanItem<Check>[] {
	const showroom = (id: string, extra: readonly string[] = []) =>
		pageItem(
			id,
			'demo-frames',
			{ kind: 'probe', tier: 'webgpu' },
			{
				switches: [
					'gpu=webgpu',
					'demo=showroom',
					// A page that names its own measure's length keeps that one.
					...(extra.some((entry) => entry.startsWith('seconds=')) ? [] : ['seconds=5']),
					'preset=low',
					...extra,
				],
				timeoutSeconds: 300,
			},
		);
	// Every part that the sketch can leave out, so the scene draws almost nothing but keeps the
	// canvas, the post chain and the whole frame path.
	const WITHOUT_ALL = [
		'reflection',
		'arealights',
		'probe',
		'lamps',
		'shadows',
		'bloom',
		'ao',
		'environment',
		'sky',
		'fog',
		'street',
		'studio',
		'tablet',
		'car',
	].join(',');
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		showroom('demo-showroom-fps-warm'),
		showroom('demo-showroom-fps-base'),
		showroom('demo-showroom-fps-settled', ['settle=15']),
		showroom('demo-showroom-fps-long', ['seconds=25']),
		showroom('demo-showroom-fps-nogov-1', ['governor=off', 'render-scale=1']),
		showroom('demo-showroom-fps-nogov-3q', ['governor=off', 'render-scale=0.75']),
		showroom('demo-showroom-fps-nogov-half', ['governor=off', 'render-scale=0.5']),
		showroom('demo-showroom-fps-nogov-1b', ['governor=off', 'render-scale=1']),
		showroom('demo-showroom-fps-nogov-1-settled', ['governor=off', 'render-scale=1', 'settle=15']),
		showroom('demo-showroom-fps-nogov-half-settled', [
			'governor=off',
			'render-scale=0.5',
			'settle=15',
		]),
		showroom('demo-showroom-fps-empty', [
			'governor=off',
			'render-scale=1',
			`without=${WITHOUT_ALL}`,
		]),
		pageItem(
			'demo-showroom-fps-light',
			'demo-frames',
			{ kind: 'probe', tier: 'webgpu' },
			{
				switches: ['gpu=webgpu', 'demo=objects', 'seconds=5', 'preset=low'],
				timeoutSeconds: 300,
			},
		),
		showroom('demo-showroom-fps-base-b'),
	];
}

/**
 * What the levels of a dense forest save: the lod-cost page's 40,000 pines, four levels each, timed
 * with every tree at its base mesh and with each at its own level in turns, at the Low and the
 * High preset. The two presets carry different thresholds and shadow settings, so the saving
 * shows at both ends of the quality range. The page reports each side's memory too, so the copy
 * lists that the level buckets take show beside the frame time. The capabilities page comes first,
 * so a device without WebGPU skips those pages. D-137 records the results.
 */
export function lodCostPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
	];
	for (const [path, tier] of ALPHA_MASK_PATHS)
		for (const preset of ['low', 'high'] as const)
			items.push(
				pageItem(
					`lod-${path}-${preset}`,
					'lod-cost',
					{ kind: 'lod', tier },
					{
						switches: [`gpu=${path}`, `preset=${preset}`, 'count=40000'],
						// The forest starts 40,000 trees of four levels before it times them, which a
						// phone takes longer to do than the effect pages' scenes.
						timeoutSeconds: 180,
					},
				),
			);
	return items;
}

/** The GPU paths of the sky plan's pages, with the tier each draws on. */
const SKY_PATHS = [
	['webgpu', 'webgpu'],
	['compat', 'webgpu'],
	['webgl2', 'webgl2'],
] as const;

/**
 * What a sky map's refresh costs on each GPU path, for D-118: each of its stages, timed from its
 * call until the GPU has finished it, and the frames from a sun move until the sky's light follows
 * it. The capabilities page comes first, so a device without WebGPU skips those pages.
 */
export function skyPlan(): PlanItem<Check>[] {
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		...SKY_PATHS.map(([path, tier]) =>
			pageItem(
				`sky-map-cost-${path}`,
				'sky-map-cost',
				{ kind: 'sky-map', tier },
				{ switches: [`gpu=${path}`, 'runs=8'], timeoutSeconds: 240 },
			),
		),
		...SKY_PATHS.map(([path, tier]) =>
			pageItem(
				`sky-refresh-${path}`,
				'sky-refresh',
				{ kind: 'sky-refresh', tier },
				{ switches: [`gpu=${path}`, 'fps=20'], timeoutSeconds: 90 },
			),
		),
		...SKY_PATHS.map(([path, tier]) =>
			pageItem(
				`sky-layer-light-${path}`,
				'sky-layer-light',
				{ kind: 'sky-layer', tier },
				{ switches: [`gpu=${path}`, 'fps=20'], timeoutSeconds: 120 },
			),
		),
	];
}

/**
 * The Aurora demo's sky layer on each draw path. The page records a frame and every GPU failure it
 * heard, so a draw path that drops the layer shows as a dark sky with no green rather than passing.
 */
export function auroraPlan(): PlanItem<Check>[] {
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		...(
			[
				['medium', 'auto'],
				['low', 'auto'],
				['low', 'off'],
				['high', 'auto'],
			] as const
		).map(([preset, direct]) =>
			pageItem(
				`aurora-layer-${preset}-${direct}`,
				'aurora-probe',
				{ kind: 'probe', tier: 'webgpu' },
				{
					switches: ['gpu=webgpu', `direct=${direct}`, `preset=${preset}`],
					timeoutSeconds: 300,
				},
			),
		),
	];
}

/** The reflection plan's sizes of S1's reflection pass, with none first. */
const REFLECTION_SIZES = [undefined, 'quarter', 'half'] as const;
/** The reflection plan's rounds, and each benchmark page's warm-up and measured seconds. */
const REFLECTION_ROUNDS = 3;
const REFLECTION_SECONDS = 10;

/**
 * What a reflection pass costs, for D-120: S1 with water under the swarm, whose reflection pass
 * draws at a quarter and at half the render size, against S1 with no reflection, on each of
 * null3D's GPU paths. The sizes take turns round by round in one session, so a device that slows
 * as it warms slows each size alike. A device without WebGPU skips those pages.
 */
export function reflectionPlan(): PlanItem<Check>[] {
	return Array.from({ length: REFLECTION_ROUNDS }, (_, round) =>
		(['null3d-webgpu', 'null3d-webgl2'] as const).flatMap((page) =>
			REFLECTION_SIZES.map((reflection) =>
				benchItem(`reflection-${page}-${reflection ?? 'none'}-${round + 1}`, page, {
					seconds: REFLECTION_SECONDS,
					reflection,
				}),
			),
		),
	).flat();
}

/** The anti-aliasing modes that the anti-aliasing plan compares, in the order of each turn. */
const ANTIALIAS_MODES = ['fxaa', 'msaa'] as const;
/**
 * The scenes of the anti-aliasing plan and the pixel ratio cap of each, or undefined for the
 * scene's own: S1, whose many small boxes put edges everywhere, and S4, the phone town, at one
 * device pixel per CSS pixel and at Low's own cap.
 */
const ANTIALIAS_SCENES = [
	['s1', undefined],
	['s4', 1],
	['s4', undefined],
] as const;
/** The anti-aliasing plan's rounds, and each page's warm-up and measured seconds. */
const ANTIALIAS_ROUNDS = 4;
const ANTIALIAS_SECONDS = 10;

/**
 * What MSAA costs against FXAA on Low, for the preset table's anti-aliasing: S1 and S4 at the Low
 * preset with the governor off, on each of null3D's GPU paths. The modes take turns within a
 * round, and swap their order in every second round, so a phone that warms up slows both alike.
 */
export function antialiasPlan(): PlanItem<Check>[] {
	return Array.from({ length: ANTIALIAS_ROUNDS }, (_, round) =>
		(['null3d-webgpu', 'null3d-webgl2'] as const).flatMap((page) =>
			ANTIALIAS_SCENES.flatMap(([scene, ratio]) =>
				(round % 2 === 0 ? ANTIALIAS_MODES : ANTIALIAS_MODES.toReversed()).map((mode) =>
					benchItem(
						`antialias-${scene}${ratio === undefined ? '' : `-ratio-${ratio}`}-${page}-${mode}-${round + 1}`,
						page,
						{
							seconds: ANTIALIAS_SECONDS,
							capture: round === 0,
							variant: [
								'preset=low',
								'governor=off',
								...(ratio === undefined ? [] : [`maxPixelRatio=${ratio}`]),
								`antialias=${mode}`,
							].join('&'),
						},
						scene,
					),
				),
			),
		),
	).flat();
}

/** The presets of the anti-aliasing presets plan: those that a tablet and a desktop get. */
const ANTIALIAS_PRESETS = ['medium', 'high'] as const;
/** The anti-aliasing presets plan's rounds. */
const ANTIALIAS_PRESET_ROUNDS = 3;

/**
 * What MSAA costs against FXAA at Medium and High, on each of null3D's GPU paths: S4, the phone
 * town, which copies no scene in the middle of its frames, and Creek, whose water copies it and
 * whose plants overlap many times. A copy ends the pass, so a phone that keeps MSAA's samples in
 * tile memory must store and load them there. Creek stands still with its garden grown. The modes
 * take turns within a round and swap their order in every second round, as in the plan at Low.
 */
export function antialiasPresetsPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
	];
	for (let round = 1; round <= ANTIALIAS_PRESET_ROUNDS; round++)
		for (const tier of ['webgpu', 'webgl2'] as const)
			for (const preset of ANTIALIAS_PRESETS)
				for (const mode of round % 2 === 1 ? ANTIALIAS_MODES : ANTIALIAS_MODES.toReversed()) {
					const id = (scene: string) =>
						`antialias-presets-${scene}-${preset}-${tier}-${mode}-${round}`;
					items.push(
						benchItem(
							id('s4'),
							`null3d-${tier}`,
							{
								seconds: ANTIALIAS_SECONDS,
								capture: round === 1,
								variant: `preset=${preset}&governor=off&antialias=${mode}`,
							},
							's4',
						),
						pageItem(
							id('creek'),
							'demo-device',
							{ kind: 'probe', tier },
							{
								switches: [
									`gpu=${tier}`,
									'demo=creek',
									`preset=${preset}`,
									'target-fps=1',
									'seconds=8',
									'gpu-samples=every',
									'still-route=on',
									...grownFirst('creek'),
									`antialias=${mode}`,
								],
								timeoutSeconds: 300,
							},
						),
					);
				}
	return items;
}

/** The environments that the load plan asks for: the built-in room, and HDR files of each kind. */
const LOAD_SOURCES = [
	['room', undefined],
	['hdr', sampleUrl('sources/hdri/polyhaven/venice_sunset/venice_sunset_2k.hdr')],
	['exr', sampleUrl('sources/hdri/polyhaven/studio_small_09/studio_small_09_1k.exr')],
] as const;

/**
 * How long an environment takes to load during play on each GPU path, and that no frame draws the
 * scene without its light: the built-in room, a Radiance file and an OpenEXR file, which the engine
 * reads and filters itself. D-19 records the times.
 */
export function environmentLoadPlan(): PlanItem<Check>[] {
	return TIERS.flatMap((tier) =>
		LOAD_SOURCES.map(([name, url]) =>
			pageItem(
				`environment-load-${name}-${tier}`,
				'room-light',
				{ kind: 'environment-load', tier },
				{
					switches: [`gpu=${tier}`, url ? `source=${encodeURIComponent(url)}` : ''],
					timeoutSeconds: 90,
				},
			),
		),
	);
}

/** How long the occlusion cost page may take: the city's start, the warm-up and six measurements. */
const OCCLUSION_TIMEOUT_SECONDS = 90;

/**
 * What software occlusion culling costs and saves on WebGL2: the occlusion city fills the window,
 * and the page times its frames with the culling off and on in turns. D-41 records the results.
 */
export function occlusionPlan(): PlanItem<Check>[] {
	return [
		pageItem(
			'occlusion-webgl2',
			'occlusion-cost',
			{ kind: 'occlusion' },
			{ switches: ['gpu=webgl2'], timeoutSeconds: OCCLUSION_TIMEOUT_SECONDS },
		),
	];
}

/** How long the GPU occlusion page may take: twelve frames read back, then six engines of 4 s. */
const GPU_OCCLUSION_TIMEOUT_SECONDS = 120;

/**
 * What GPU occlusion culling saves and costs on WebGPU: the room scene's frames with it and
 * without it must match, then the scene fills the window and the page times its frames with the
 * culling off and on in turns. D-22 records the results.
 */
export function gpuOcclusionPlan(): PlanItem<Check>[] {
	return [
		pageItem(
			'gpu-occlusion-webgpu',
			'gpu-occlusion',
			{ kind: 'gpu-occlusion' },
			{
				switches: ['gpu=webgpu', 'seconds=4', 'rounds=3'],
				timeoutSeconds: GPU_OCCLUSION_TIMEOUT_SECONDS,
			},
		),
	];
}

/**
 * How long the jitter page may take on a slow device: five engine starts, each with sixteen steps
 * of the camera.
 */
const JITTER_TIMEOUT_SECONDS = 180;

/**
 * The large-world jitter check on each GPU path: a camera flies past objects at the origin, 1,000
 * km and 6,378 km out in large-world mode, and again far out with every grid cell taken. Each far
 * flight must move as the flight at the origin does, and the flights without cells must jitter.
 * D-80 records the results.
 */
export function jitterPlan(): PlanItem<Check>[] {
	return TIERS.map((tier) =>
		pageItem(
			`jitter-${tier}`,
			'jitter',
			{ kind: 'jitter', tier },
			{ switches: [`gpu=${tier}`, 'images'], timeoutSeconds: JITTER_TIMEOUT_SECONDS },
		),
	);
}

/** The crowds that the animation plan times: a first draft of S5's crowd, then the full crowd. */
export const ANIMATION_CHARACTERS = [100, 500] as const;

/**
 * The animation page at each crowd size. Each page starts the core and its job workers, then times
 * the animation step over a few hundred frames, which takes a few seconds on a phone.
 */
export function animationPlan(): PlanItem<Check>[] {
	return ANIMATION_CHARACTERS.map((characters) =>
		pageItem(
			`animation-${characters}`,
			'animation',
			{ kind: 'animation', characters },
			{ switches: [`characters=${characters}`], timeoutSeconds: 60 },
		),
	);
}

/** How long a stage of the governor's stress test may take: its waits, plus the start. */
const GOVERNOR_TIMEOUT_SECONDS = 150;

/**
 * The quality governor's stress test on each GPU path, in the default thread mode: the walk, which
 * takes every live step down and back up, with a frame captured after each step, then the hold,
 * where the governor brings the frame rate of a scene too heavy for the GPU back to its target.
 */
export function governorPlan(): PlanItem<Check>[] {
	return GOVERNOR_STAGES.flatMap((stage) =>
		TIERS.map((tier) =>
			pageItem(
				`governor-${stage}-${tier}`,
				'governor',
				{ kind: 'governor', tier, stage },
				{ switches: [`gpu=${tier}`, `stage=${stage}`], timeoutSeconds: GOVERNOR_TIMEOUT_SECONDS },
			),
		),
	);
}

/** The shared memory maximums that the memory plan tries, in MiB, from low to high. */
export const MEMORY_MAXIMUMS_MIB = [256, 512, 1024, 2048, 4096] as const;
/** Loads of the engine page at each maximum in the memory plan. */
export const MEMORY_LOADS = 20;
/** WebAssembly memory comes in pages of 64 KiB, 16 to a MiB. */
const PAGES_PER_MIB = 16;
/**
 * How long the shared memory page may take to count its room, and to wait up to 91 s for the room
 * to come back after its one cycle.
 */
const ROOM_TIMEOUT_SECONDS = 150;
/** The most memories the shared memory page counts; a browser with room for this many has more. */
const MOST_COUNTED = 64;

/**
 * At each shared memory maximum, from low to high, counts how many memories with that maximum the
 * browser holds at once, as engines that fit on one page, on the shared memory test page. Then it
 * loads the engine test page `runs` times, on the GPU path that the browser picks. A load passes
 * when the engine starts with the threaded build, the one whose shared memory has the maximum.
 */
export function memoryPlan({ runs = MEMORY_LOADS }: PlanSettings = {}): PlanItem<Check>[] {
	return MEMORY_MAXIMUMS_MIB.flatMap((maximumMiB) => [
		pageItem(
			`room-${maximumMiB}`,
			'shared-memory',
			{ kind: 'room', maximumMiB },
			{
				switches: [
					'kinds=dropped',
					'cycles=1',
					'room=full',
					`maximum=${maximumMiB * PAGES_PER_MIB}`,
				],
				timeoutSeconds: ROOM_TIMEOUT_SECONDS,
			},
		),
		...Array.from({ length: runs }, (_, load) =>
			engineItem(`memory-${maximumMiB}-${load + 1}`, [`memory=${maximumMiB}`], {
				kind: 'memory',
				maximumMiB,
			}),
		),
	]);
}

/**
 * How long the tab memory page may take: up to its cap in steps, each an upload, a wait for the GPU
 * and a post of its progress.
 */
const TAB_MEMORY_TIMEOUT_SECONDS = 300;
/**
 * How long a runner page may post nothing on a tab memory page before its tab counts as dead. A step
 * that gives no answer for a minute ends the growth, and the page then publishes its result. The
 * page after a dead tab starts only after the runner page's rest, which counts as quiet too.
 */
const TAB_MEMORY_QUIET_SECONDS = REST_AFTER_TAB_END_SECONDS + 60;
/**
 * What the tab memory plan grows, in its order: the GPU path that the browser picks first, then the
 * other, and WebAssembly memory last. A device without WebGPU skips the WebGPU growths.
 */
const TAB_MEMORY_GROWTHS: readonly { growth: GrowthKind; tier?: Tier }[] = [
	{ growth: 'texture', tier: 'webgpu' },
	{ growth: 'buffer', tier: 'webgpu' },
	{ growth: 'texture', tier: 'webgl2' },
	{ growth: 'buffer', tier: 'webgl2' },
	{ growth: 'wasm' },
];

/**
 * The tab memory test, `runs` rounds of it, one by default: on each GPU path, GPU textures and then
 * GPU buffers grow in steps until the browser closes the tab, refuses an allocation or takes the
 * GPU away; then a shared WebAssembly memory does. Each page posts its progress after each step that
 * lived, so the run keeps the last one when the tab dies. A runner page that the browser reloads,
 * or that the runner tool opens again, records the dead tab and goes on with the next page.
 */
export function tabMemoryPlan({ runs = 1 }: PlanSettings = {}): PlanItem<Check>[] {
	return Array.from({ length: runs }, (_, round) =>
		TAB_MEMORY_GROWTHS.map(({ growth, tier }) => {
			const id = `tab-memory-${growth}${tier ? `-${tier}` : ''}-${round + 1}`;
			const item = pageItem(
				id,
				'tab-memory',
				{ kind: 'tab-memory', growth, ...(tier && { tier }), round: round + 1 },
				{
					switches: [
						`kind=${growth}`,
						tier ? `gpu=${tier}` : '',
						`progress=/__null3d/runs/{run}/{runner}/${progressName('{item}')}`,
					],
					timeoutSeconds: TAB_MEMORY_TIMEOUT_SECONDS,
				},
			);
			return { ...item, quietSeconds: TAB_MEMORY_QUIET_SECONDS, endsTab: true as const };
		}),
	).flat();
}

/** Minutes of each soak, unless the plan names another number. */
export const SOAK_MINUTES = 30;
/**
 * The soaked scenes, unless the plan names others: S4, a city that a full-screen app on a phone or
 * a tablet draws.
 */
const SOAK_SCENES: readonly BenchScene[] = ['s4'];
/** Time to start the soaked page and build its scene, on top of its minutes. */
const SOAK_START_SECONDS = 180;

/**
 * The soak and recovery test. First the scene page loses its GPU on purpose in each thread mode on
 * each GPU path, and must draw the whole scene again on a new device. Each run fixes its preset,
 * because the image it compares is drawn in hold mode, which skips the start-up calibration: a slow
 * device that lowered the preset would draw other anti-aliasing and fail the picture. Then each of
 * `scenes` plays for `minutes` on each GPU path, from the benchmark pages' production build,
 * measured once a minute: the run's summary gives the GPU losses that the engine recovered from, the
 * frame rates and the memory.
 */
export function soakPlan({
	minutes = SOAK_MINUTES,
	scenes = SOAK_SCENES,
}: PlanSettings = {}): PlanItem<Check>[] {
	return [
		...TIERS.flatMap((tier) =>
			ENGINE_MODES.map((mode) =>
				pageItem(
					`recovery-${tier}-${slug(mode.name)}`,
					'scene',
					{
						kind: 'recovery',
						tier,
						run: borrowedRun(manifestRun('scene', tier, mode.name), 'scene-after-gpu-loss'),
					},
					{
						// A loss in the first minute starts at the lowest quality tier, whose picture differs.
						switches: [
							`gpu=${tier}`,
							'preset=medium',
							REFERENCE_ANTIALIAS_SWITCH,
							mode.query,
							'lose-gpu',
							'tier=off',
						],
						timeoutSeconds: 60,
					},
				),
			),
		),
		...scenes.flatMap((scene) =>
			TIERS.map((tier) => ({
				id: `soak-${scene}-${tier}`,
				// The soak watches how the device's preset holds, so it draws the preset's own mode.
				path: loadPath(
					BENCH_BUILD,
					pagePath(scene, `null3d-${tier}`, `soak=${minutes}&antialias=preset`).slice(1),
				),
				timeoutSeconds: minutes * SOAK_SAMPLE_SECONDS + SOAK_START_SECONDS,
				check: { kind: 'soak' as const, tier, scene, minutes },
			})),
		),
	];
}

/** Loads of each scene with fresh shaders in the warm-up time plan, unless the plan names another number. */
export const WARM_UP_FRESH_LOADS = 2;
/**
 * Loads of each scene with the shaders as they ship, after the fresh ones. The last one reuses what
 * the browser compiled for the first, as a repeat visit does.
 */
const WARM_UP_PLAIN_LOADS = 2;
/** How long a load may take on a slow device: S1 builds 100,000 objects before its first frame. */
const WARM_UP_TIMEOUT_SECONDS = 90;

/** Each benchmark scene's count on its own page. */
/** The sketches whose warm-up the plan times: each benchmark scene at its own count, then each demo. */
export function warmUpSketches(): { scene: string; sketch: string }[] {
	return [
		...(Object.keys(SCENE_COUNTS) as BenchScene[]).map((scene) => ({
			scene,
			sketch: `/bench/pages/null3d/${scene}-sketch.ts?n=${SCENE_COUNTS[scene]}`,
		})),
		...DEMOS.map((demo) => ({
			scene: `demo-${demo.name}`,
			sketch: `/examples/${sketchPath(demo)}`,
		})),
	];
}

/**
 * The warm-up time test: each benchmark scene and each demo starts on each GPU path, first as on a
 * first visit, with fresh shaders that the browser must compile and a calibration that measures
 * again. Then it starts with the shaders as they ship and the stored calibration, the last time
 * reusing what the browser compiled. Each load reports how long the pipelines held up the first
 * frame, and how long the first frame took to show.
 */
export function warmUpTimePlan({
	runs = WARM_UP_FRESH_LOADS,
}: PlanSettings = {}): PlanItem<Check>[] {
	return TIERS.flatMap((tier) =>
		warmUpSketches().flatMap(({ scene, sketch }) => {
			const sketchSwitch = `sketch=${encodeURIComponent(sketch).replaceAll('%2F', '/')}`;
			const load = (fresh: boolean, k: number) =>
				pageItem(
					`warm-up-${scene}-${tier}-${fresh ? 'fresh' : 'plain'}-${k}`,
					'warm-up-time',
					{ kind: 'warm-up-time', tier, scene, fresh },
					{
						switches: [
							`gpu=${tier}`,
							...(fresh ? ['shaders=fresh', 'check=fresh'] : []),
							sketchSwitch,
						],
						timeoutSeconds: WARM_UP_TIMEOUT_SECONDS,
					},
				);
			return [
				...Array.from({ length: runs }, (_, k) => load(true, k + 1)),
				...Array.from({ length: WARM_UP_PLAIN_LOADS }, (_, k) => load(false, k + 1)),
			];
		}),
	);
}

/** Cold and warm loads of each thread mode in the startup plan, unless the plan names another number. */
export const STARTUP_RUNS = 5;
/** How long a startup load may take on a slow device. */
const STARTUP_TIMEOUT_SECONDS = 60;
/** The engine page's measured time after its first frame: short, as a load needs only its start. */
const STARTUP_SECONDS = 0.2;

/** The name of the startup plan's item for one load of the engine test page in `mode`. */
const startupItemId = (mode: EngineMode, load: LoadKind, run: number | 'first') =>
	`startup-${slug(mode.name)}-${load}-${run}`;

/**
 * The runner page's item for one startup load of the engine test page in `mode`, on the GPU path
 * that the engine picks. The load's key names the run and the runner, which the runner page fills
 * in, so no runner loads under another's addresses or an earlier run's. Cold loads each have their
 * own key; warm loads share their mode's key, so they repeat the first warm load's addresses.
 */
function startupItem(mode: EngineMode, load: LoadKind, run: number | 'first'): PlanItem<Check> {
	const name = `${slug(mode.name)}-${load}`;
	const key = runnerKey(load === 'cold' ? `${name}-${run}` : name);
	return pageItem(
		startupItemId(mode, load, run),
		'engine',
		{ kind: 'startup', mode, load, ...(run === 'first' && { first: true as const }) },
		{
			switches: [`seconds=${STARTUP_SECONDS}`, mode.query],
			timeoutSeconds: STARTUP_TIMEOUT_SECONDS,
			load: { kind: load, key },
		},
	);
}

/**
 * The engine test page's start from navigation to its first frame, on the production build, in
 * each thread mode. The first warm load of each mode fills the browser's cache. Then each run loads
 * every mode cold and warm, so the modes take turns as the device warms up.
 */
export function startupPlan({ runs = STARTUP_RUNS }: PlanSettings = {}): PlanItem<Check>[] {
	return [
		...ENGINE_MODES.map((mode) => startupItem(mode, 'warm', 'first')),
		...Array.from({ length: runs }, (_, run) =>
			ENGINE_MODES.flatMap((mode) => [
				startupItem(mode, 'cold', run + 1),
				startupItem(mode, 'warm', run + 1),
			]),
		).flat(),
	];
}

/**
 * The plans whose pages check results, so the runner page may draw its report over their frames.
 * Any other plan keeps each page's frame on top, and so does an item of these plans that times its
 * frames.
 */
export const REPORT_ON_TOP_PLANS: ReadonlySet<string> = new Set([
	'checks',
	'smoke',
	'devices',
	'parity',
	'memory',
	'depth',
	'tab-memory',
]);

/**
 * The checks of pages that push the browser to its memory limit on purpose. A refused memory is what
 * they measure, so the device runner's out-of-memory guard does not count their pages.
 */
export const MEMORY_LIMIT_CHECKS: ReadonlySet<Check['kind']> = new Set([
	'memory',
	'room',
	'tab-memory',
]);

/**
 * How long the shimmer page may take: two rows of camera steps, one of them at sixteen times the
 * pixels, which a phone's GPU draws slowly.
 */
const SHIMMER_TIMEOUT_SECONDS = 300;

/**
 * The shimmer page's scenes that a device run measures: small low-poly shapes, smooth spheres, and
 * spheres a few pixels across. The bump-mapped scene is left out, because specular anti-aliasing
 * never sees a normal map's detail.
 */
const SHIMMER_SCENES = ['small', 'smooth', 'tiny'] as const;

/**
 * How much the highlights of shiny shapes flicker in each scene on each GPU path, against a
 * supersampled row of the same frames. D-79 records the results.
 */
export function shimmerPlan(): PlanItem<Check>[] {
	return TIERS.flatMap((tier) =>
		SHIMMER_SCENES.map((scene) =>
			pageItem(
				`shimmer-${scene}-${tier}`,
				'specular-shimmer',
				{ kind: 'shimmer', tier },
				{ switches: [`gpu=${tier}`, `scene=${scene}`], timeoutSeconds: SHIMMER_TIMEOUT_SECONDS },
			),
		),
	);
}

/**
 * The recording page on a device: it records a session with the keyboard, a touch and one long
 * frame, and publishes the file with the frame lines. The computer's replay of the file is a test
 * of its own, `tests/image/recording-replay.spec.ts`, which reads the run's result.
 */
export const recordPlan = (): PlanItem<Check>[] => [
	{
		id: 'record-phone',
		// One thread, so the long frame that the page holds is a frame of the session's own timeline.
		path: '/tests/pages/recording-device.html?record&threads=off',
		timeoutSeconds: 180,
		check: { kind: 'record' },
	},
];

/**
 * Creek's first and repeat visits on WebGPU, for D-489: each first visit is a cold load with fresh
 * shaders and a fresh calibration, and the repeat visit after it loads the same address again, as a
 * player's return does. It takes the files from the browser's cache, and the notes that the first
 * visit stored under the page's address, its calibration's result and its builds' stalls among them.
 * The page reports the first frame, the calibration's start and end, and when the scene settled,
 * where a loading overlay leaves.
 */
export function calibrationVisitsPlan({
	runs = CALIBRATION_RUNS,
}: PlanSettings = {}): PlanItem<Check>[] {
	return [
		pageItem(CAPABILITIES, 'capabilities', { kind: 'capabilities' }),
		...Array.from({ length: runs }, (_, k) => {
			const key = runnerKey(`calibration-visit-${k + 1}`);
			const switches = ['gpu=webgpu', 'demo=creek', `storage=visit-${k + 1}`];
			return [
				pageItem(
					`calibration-visit-first-${k + 1}`,
					'demo-calibration',
					{ kind: 'probe', tier: 'webgpu' },
					{
						switches: [...switches, 'check=fresh', 'shaders=fresh'],
						timeoutSeconds: CALIBRATION_TIMEOUT_SECONDS,
						load: { kind: 'cold', key },
					},
				),
				pageItem(
					`calibration-visit-repeat-${k + 1}`,
					'demo-calibration',
					{ kind: 'probe', tier: 'webgpu' },
					{
						switches,
						timeoutSeconds: CALIBRATION_TIMEOUT_SECONDS,
						load: { kind: 'cold', key },
					},
				),
			];
		}).flat(),
	];
}

export const PLANS: Readonly<Record<string, (settings?: PlanSettings) => PlanItem<Check>[]>> = {
	record: recordPlan,
	checks: checksPlan,
	smoke: smokePlan,
	devices: devicesPlan,
	parity: parityPlan,
	bench: benchPlan,
	showcase: showcasePlan,
	memory: memoryPlan,
	depth: depthPlan,
	startup: startupPlan,
	overload: overloadPlan,
	skinning: () => skinningPlan('webgl2'),
	'skinning-webgpu': () => skinningPlan('webgpu'),
	bloom: () => effectPlan('bloom'),
	'bloom-sizes': bloomSizesPlan,
	ao: () => effectPlan('ao'),
	'reflection-motion': reflectionMotionPlan,
	'ao-calls': () => effectPlan('ao', true),
	'ao-calls-sync': () => effectPlan('ao', 'sync'),
	'ao-prepass-color': prepassColorPlan,
	dof: () => effectPlan('dof'),
	blur: () => effectPlan('blur'),
	subsurface: () => effectPlan('subsurface'),
	contact: () => effectPlan('contact'),
	fog: () => effectPlan('fog'),
	effects: () => effectPlan('effects'),
	sharpen: () => effectPlan('sharpen'),
	overlay: overlayPlan,
	compute: () => effectPlan('compute'),
	clouds: () => effectPlan('clouds'),
	'physical-sky': () => effectPlan('sky'),
	'fills-cost': fillsCostPlan,
	'probe-cost': () => effectPlan('probes'),
	'effects-joined': effectsJoinedPlan,
	environment: environmentPlan,
	'environment-load': environmentLoadPlan,
	grass: grassPlan,
	'alpha-mask-cost': alphaMaskPlan,
	'car-paint-cost': carPaintCostPlan,
	'car-paint-loop': carPaintLoopPlan,
	'impostor-cost': impostorCostPlan,
	'impostor-frame': impostorFramePlan,
	'cluster-cost': clusterCostPlan,
	'history-cost': historyCostPlan,
	'lod-cost': lodCostPlan,
	'two-step': twoStepPlan,
	sky: skyPlan,
	aurora: auroraPlan,
	demos: demosPlan,
	'small-tablet': smallTabletPlan,
	calibration: calibrationPlan,
	'calibration-visits': calibrationVisitsPlan,
	'showroom-shadow': showroomShadowPlan,
	'showroom-fps': showroomFpsPlan,
	skyway: skywayPlan,
	'skyway-cost': skywayCostPlan,
	'skyway-soak': skywaySoakPlan,
	'skyway-stall': skywayStallPlan,
	splats: splatsPlan,
	vegetation: vegetationPlan,
	'wind-field-cost': windFieldCostPlan,
	'wind-reader-cost': windReaderCostPlan,
	'vegetation-grass': vegetationGrassPlan,
	terrain: terrainPlan,
	'terrain-shadow': terrainShadowPlan,
	'island-phones': islandPhonesPlan,
	'canvas-cost': canvasCostPlan,
	'wind-stress': windStressPlan,
	'fading-leaves': () => [FADING_LEAVES],
	'webgpu-stall': webgpuStallPlan,
	'hdr-cost': hdrCostPlan,
	'creek-cost': creekCostPlan,
	reflection: reflectionPlan,
	antialias: antialiasPlan,
	'antialias-presets': antialiasPresetsPlan,
	occlusion: occlusionPlan,
	'gpu-occlusion': gpuOcclusionPlan,
	'occlusion-s6': occlusionS6Plan,
	jitter: jitterPlan,
	shimmer: shimmerPlan,
	animation: animationPlan,
	'tab-memory': tabMemoryPlan,
	soak: soakPlan,
	'warm-up-time': warmUpTimePlan,
	governor: governorPlan,
	'texture-cache': textureCachePlan,
	'storage-speed': storageSpeedPlan,
	'object-growth': objectGrowthPlan,
	'compare-bench': compareBenchPlan,
	'compare-effects': compareEffectsPlan,
};

/**
 * A device run of the comparisons against three.js: one engine per page, measured for a while at a
 * fixed count. Every page runs twice, so the session's first, cold page does not decide a pair.
 */
function compareBenchPlan(): PlanItem<Check>[] {
	const items: PlanItem<Check>[] = [];
	for (const scene of ['battle', 'factory']) {
		for (const gpu of ['webgpu', 'webgl2'] as const) {
			for (const engine of ['null3d', 'threejs'] as const) {
				items.push({
					id: `compare-${scene}-${engine}-${gpu}`,
					path: `/examples/index.html?compare=${scene}&engine=${engine}&gpu=${gpu}&walkthrough=off&count=100&measure=8&stats=off`,
					timeoutSeconds: 120,
					check: { kind: 'effect', effect: 'ao', tier: gpu, scale: 1 },
				});
			}
		}
	}
	// The pair at the ramp's new first step.
	for (const engine of ['null3d', 'threejs'] as const) {
		items.push({
			id: `compare-battle-${engine}-webgpu-200`,
			path: `/examples/index.html?compare=battle&engine=${engine}&gpu=webgpu&walkthrough=off&count=200&measure=8&stats=off`,
			timeoutSeconds: 180,
			check: { kind: 'effect' as const, effect: 'ao' as const, tier: 'webgpu' as const, scale: 1 },
		});
	}
	// The pair at the phone ramp's heavier end, where the crossing between the engines shows.
	for (const engine of ['null3d', 'threejs'] as const) {
		items.push({
			id: `compare-battle-${engine}-webgpu-1000`,
			path: `/examples/index.html?compare=battle&engine=${engine}&gpu=webgpu&walkthrough=off&count=1000&measure=8&stats=off`,
			timeoutSeconds: 180,
			check: { kind: 'effect' as const, effect: 'ao' as const, tier: 'webgpu' as const, scale: 1 },
		});
	}
	// One cascade count at a time on the null3D page, to measure what each shadow cascade costs.
	for (const cascades of [1, 2]) {
		items.push({
			id: `compare-battle-null3d-webgpu-500-cascades${cascades}`,
			path: `/examples/index.html?compare=battle&engine=null3d&gpu=webgpu&walkthrough=off&count=500&measure=8&stats=off&cascades=${cascades}`,
			timeoutSeconds: 180,
			check: { kind: 'effect' as const, effect: 'ao' as const, tier: 'webgpu' as const, scale: 1 },
		});
	}
	// The same pair at a count that pushes the phone below the display cap, where a gap shows.
	for (const engine of ['null3d', 'threejs'] as const) {
		items.push({
			id: `compare-battle-${engine}-webgpu-500`,
			path: `/examples/index.html?compare=battle&engine=${engine}&gpu=webgpu&walkthrough=off&count=500&measure=8&stats=off`,
			timeoutSeconds: 180,
			check: { kind: 'effect' as const, effect: 'ao' as const, tier: 'webgpu' as const, scale: 1 },
		});
	}
	const first = items.map((item) => ({ ...item }));
	const warm = items.map((item) => ({ ...item, id: `${item.id}-warm` }));
	return [...first, ...warm];
}

/**
 * A device run that turns the Battle scene's effects off one at a time, to name the pass that
 * costs the most on this device.
 */
function compareEffectsPlan(): PlanItem<Check>[] {
	const all = ['shadows', 'fog', 'bloom', 'ao', 'grade', 'lens', 'decals'];
	const variants: [string, string[]][] = [
		['all', all],
		['no-shadows', all.filter((effect) => effect !== 'shadows')],
		['no-ao', all.filter((effect) => effect !== 'ao')],
		['no-fog', all.filter((effect) => effect !== 'fog')],
		['no-bloom', all.filter((effect) => effect !== 'bloom')],
		['plain', ['shadows', 'fog', 'bloom', 'ao']],
	];
	const pages = variants.map(([suffix, effects]) => ({ suffix, engine: 'null3d', effects }));
	// three.js with its shadows on and off, to compare what its own shadow path costs it.
	pages.push(
		{ suffix: 'threejs-all', engine: 'threejs', effects: all },
		{
			suffix: 'threejs-no-shadows',
			engine: 'threejs',
			effects: all.filter((effect) => effect !== 'shadows'),
		},
	);
	return pages.map(({ suffix, engine, effects }) => ({
		id: `compare-effects-${suffix}`,
		path: `/examples/index.html?compare=battle&engine=${engine}&gpu=webgpu&walkthrough=off&count=100&measure=8&stats=off&effects=${effects.join(',')}`,
		timeoutSeconds: 120,
		check: { kind: 'effect' as const, effect: 'ao' as const, tier: 'webgpu' as const, scale: 1 },
	}));
}

/**
 * What is wrong with a room light page's result: a failure, an environment that never resolved, or
 * a frame that used it without its light. Each frame that uses it must draw as the steady frame
 * does, within a thousandth of the pixels, and the light must brighten the sphere's middle.
 */
function environmentLoadProblems(result: ItemResult): string[] {
	const page = result as ItemResult & {
		failures?: string[];
		set?: boolean;
		pixels?: number;
		blueChanged?: number[];
		litMiddle?: number;
		unlitMiddle?: number | null;
	};
	const most = Math.ceil(0.001 * (page.pixels ?? 0));
	const unlit = (page.blueChanged ?? []).filter((count) => count > most).length;
	return [
		...(page.failures ?? []).map((code) => `the engine failed with ${code}`),
		...(page.set ? [] : ['the environment never resolved']),
		...(page.blueChanged?.length ? [] : ['no frame that uses the environment was captured']),
		...(unlit ? [`${unlit} frames that use the environment differ from the steady frame`] : []),
		...((page.litMiddle ?? 0) > (page.unlitMiddle ?? 0) + 40
			? []
			: ["the environment's light did not brighten the sphere"]),
	];
}

/** What the sky map cost page reports: each stage's times over the refreshes, by stage. */
interface SkyMapResult {
	fill: number;
	stages: number[][];
	gpuStages: number[][];
	errors: string[];
}

/** The median of some times, or 0 for none. */
const medianOf = (times: readonly number[]) =>
	[...times].sort((a, b) => a - b)[Math.floor(times.length / 2)] ?? 0;

/** The sky map cost page's figures, as lines of the report, and its GPU errors. */
function skyMapReport(result: SkyMapResult): { lines: string[]; problems: string[] } {
	const stages = (times: readonly number[][]) =>
		times.map((t) => medianOf(t).toFixed(2)).join(', ');
	const lines = [
		`the whole map at once ${result.fill.toFixed(2)} ms`,
		`each stage's median ${stages(result.stages)} ms`,
		`each stage's longest ${result.stages.map((t) => Math.max(...t).toFixed(2)).join(', ')} ms`,
		...(result.gpuStages.some((t) => t.length > 0)
			? [`each stage's median by timer queries ${stages(result.gpuStages)} ms`]
			: []),
	];
	return { lines, problems: result.errors.map((error) => `GPU error: ${error}`) };
}

/** What the sky refresh page reports: each capture's frames since the move and its two colors. */
interface SkyRefreshResult {
	frames: { since: number; mirror: number[]; rough: number[] }[];
}

/** The captures of the sky layer light page, by the stretch that they belong to. */
interface SkyLayerResult {
	frames: { stretch: number; frame: number; mirror: number[]; rough: number[] }[];
}

/** How far a color may stray from the new sky's, in levels of 255, to count as the new light. */
const SKY_NEAR = 4;

/** How green a color of the sky layer light page is: its green above red and blue, in levels of 255. */
const skyLayerGreen = (color: number[]): number =>
	(color[1] as number) - ((color[0] as number) + (color[2] as number)) / 2;

/** The change of the sky layer light page that counts as the layer's, in levels of 255. */
const SKY_LAYER_CHANGE = 15;

/**
 * The sky layer light page's two places, the reflections and the light the map gives the scene: the
 * green that each gained from the layer, and the frames between the two taking it.
 */
function skyLayerReport(result: SkyLayerResult): { line: string; problems: string[] } {
	const place = (stretch: number, at: 'mirror' | 'rough') => {
		const frames = result.frames.filter((frame) => frame.stretch === stretch).slice(-4);
		const greens = frames.map((frame) => skyLayerGreen(frame[at]));
		if (greens.length === 0) return Number.NaN;
		return greens.reduce((sum, value) => sum + value, 0) / greens.length;
	};
	const gained = {
		mirror: place(1, 'mirror') - place(0, 'mirror'),
		rough: place(1, 'rough') - place(0, 'rough'),
	};
	const problems = (['mirror', 'rough'] as const)
		.filter((at) => !(gained[at] > SKY_LAYER_CHANGE))
		.map((at) => `the ${at} gained ${gained[at].toFixed(1)} of the layer's green`);
	return {
		line: `the layer's green reached the reflections by ${gained.mirror.toFixed(1)} and the light by ${gained.rough.toFixed(1)}`,
		problems,
	};
}

/**
 * The frames from a sun move until both spheres show the new sky's light: the first capture after
 * the move from which every later capture matches the last one.
 */
function skyRefreshReport(result: SkyRefreshResult): { line: string; problems: string[] } {
	const after = result.frames.filter((frame) => frame.since >= 0);
	const last = after.at(-1);
	if (!last) return { line: '', problems: ['no capture after the sun moved'] };
	const near = (a: number[], b: number[]) =>
		a.every((value, c) => Math.abs(value - (b[c] as number)) <= SKY_NEAR);
	let first = after.length - 1;
	while (first > 0) {
		const frame = after[first - 1] as (typeof after)[number];
		if (!near(frame.mirror, last.mirror) || !near(frame.rough, last.rough)) break;
		first -= 1;
	}
	const since = (after[first] as (typeof after)[number]).since;
	return {
		line: `the new sky's light shows ${since} frames after the move, over ${after.length} captures`,
		problems: last.since === 15 ? [] : [`the last capture shows frame ${last.since}, not 15`],
	};
}

/**
 * The items that must share an item's shard: the items whose results the check compares with. In
 * one shard, Safari compiles each part of the shaders page faster than the one before, but the page
 * takes longer than the 10 minutes that one shard may take, so its parts spread over the shards
 * like the rest, and each shard pays for its own first part.
 */
export function itemsTogether(item: PlanItem<Check>): string[] {
	return itemsNeeded(item.check);
}

/**
 * About how long the slow pages of the checks plan take in Safari on CI's Mac, for pages that the
 * measured table (`page-times.ts`) does not hold yet. The shaders page's parts grow with the shader
 * set: a shard's parts take 122 and 143 seconds, each compiled first in its shard (run
 * 39291513923). The WebGPU pages of the same names skip there.
 */
const SLOW_PAGE_SECONDS: readonly (readonly [RegExp, number])[] = [
	// A part of the cover compiles at most 100 programs, at 0.28 s each, after its few modules load.
	[/^shaders-cover-/, 45],
	[/^shaders-/, 120],
	[/^image-compare-battle-(null3d|threejs)-webgl2$/, 25],
	[/restarts/, 20],
];

/** The mean time of every other page, for a browser that the measured table does not hold. */
const PAGE_SECONDS = 2.5;

/**
 * About how long a page takes in `browser` on CI, by which the shards split a plan: its measured
 * time when it is a slow page there, else the rules above for a page new to the table, else the
 * time of the browser's other pages. In run 40046196327 the rules alone modelled Safari's shards
 * at 2.0 to 9.4 minutes, where their pages took up to 12.6. The table holds Safari alone, which is
 * the browser that CI splits, so every other browser takes the rules.
 */
export function expectedSeconds({ id }: { id: string }, browser = 'Safari'): number {
	return (
		measuredSeconds(id, browser) ??
		SLOW_PAGE_SECONDS.find(([pattern]) => pattern.test(id))?.[1] ??
		fallbackSeconds(browser) ??
		PAGE_SECONDS
	);
}

/**
 * The items that an item needs earlier in the same run, by name: the items whose results judging
 * it reads, and for a later warm startup load, the first warm load of its mode, which fills the
 * cache it loads from. A shard of a plan keeps each item with the items it needs.
 */
export function itemsNeeded(check: Check): string[] {
	switch (check.kind) {
		case 'capabilities-reload':
			return [check.first];
		case 'image':
			return check.run.sameAs === undefined ? [] : [imageItemId(check.run.sameAs)];
		case 'warm-page':
			// The second draw's reading needs the first, so the two share a shard and run in order.
			return check.half === 'warm' ? [WARM_PAGE_COLD] : [];
		case 'parity':
			return [
				...new Set([check.pair.reference, BASELINE_PAIR.reference, BASELINE_PAIR.candidate]),
			].map((kind) => parityItemId(check.scene, kind));
		case 'startup':
			return check.load === 'warm' && !check.first
				? [startupItemId(check.mode, 'warm', 'first')]
				: [];
		case 'texture-cache':
			return textureCacheNeeds(check);
		default:
			return [];
	}
}

/**
 * The starts of the errors that mean the browser offers no WebGPU at all: the engine's, and those
 * of the three.js pages.
 */
const NO_WEBGPU_ERRORS = [
	'no WebGPU adapter',
	'E1301',
	'This browser has no WebGPU',
	'three.js could not start WebGPU',
];

/** The starts of the errors that mean the browser offers no WebGL2: the test pages' and the engine's. */
const NO_WEBGL2_ERRORS = ['no WebGL2 context', 'E1301'];

export { type MissingAllowed, NONE_MISSING };

/**
 * The GPU path a check needs, which a device may lack: its tier, or WebGL2 for the shaders page,
 * which compiles the GLSL programs there.
 */
export function neededPath(check: Check): Tier | undefined {
	if (check.kind === 'image') return gpuApiOf(check.run.tier);
	if ('tier' in check) return check.tier;
	return check.kind === 'shaders' || check.kind === 'mip-levels' ? 'webgl2' : undefined;
}

/**
 * The GPU path a page needs: the one that its `?gpu=` switch forces, or else its check's. A page
 * that does not force WebGPU's core path draws with any WebGPU adapter, as compatibility mode does.
 */
export function gpuPathOf({ path, check }: PlanItem<Check>): GpuPath | undefined {
	const forced = /[?&]gpu=(webgpu|compat|webgl2)\b/.exec(path)?.[1] as GpuPath | undefined;
	if (forced) return forced;
	const needed = neededPath(check);
	return needed === 'webgpu' ? 'compat' : needed;
}

/**
 * A plan's items with the GPU path that each page needs, and the flags that let the runner page
 * skip the pages for the paths that the device lacks, and with `imageFaults`, the pages that draw
 * where the browser's image buffers fail, by the report of the plan's capabilities page. A plan
 * without that page, or a run that lets nothing be missing, runs every page.
 */
export function withGpuPaths(
	items: readonly PlanItem<Check>[],
	allowed: MissingAllowed,
	imageFaults = false,
): { items: PlanItem<Check>[]; flags: PlanFlags } {
	const report = items.find((item) => item.check.kind === 'capabilities')?.id;
	return {
		items: items.map((item) => {
			const gpu = gpuPathOf(item);
			return gpu ? { ...item, gpu } : item;
		}),
		flags: report
			? {
					...((allowed.webgpu || allowed.webgl2) && { skipMissing: { report, allowed } }),
					...(imageFaults && { skipImageFaults: { report } }),
				}
			: {},
	};
}

/** True when a page failed because the browser lacks the GPU path `path` altogether. */
function missingPath(path: Tier, error: string | undefined): boolean {
	const starts = path === 'webgpu' ? NO_WEBGPU_ERRORS : NO_WEBGL2_ERRORS;
	return error !== undefined && starts.some((start) => error.startsWith(start));
}

/**
 * How much three.js's two renderers differ on a scene's hold frame: in the same run when both drew
 * it, or else as stored from a device that draws with both.
 */
function baselineShare(
	scene: BenchScene,
	context: JudgeContext,
): { share: number; stored: boolean } | null {
	try {
		const webgl = context.resultOf(parityItemId(scene, BASELINE_PAIR.candidate));
		const webgpu = context.resultOf(parityItemId(scene, BASELINE_PAIR.reference));
		if (webgl?.ok && webgpu?.ok)
			return {
				share: compareFrames(decodeHoldResult(webgl), decodeHoldResult(webgpu)).share,
				stored: false,
			};
	} catch {
		// A frame that cannot be read gives no baseline from this run.
	}
	const stored = context.storedBaselines?.[scene];
	return stored === undefined ? null : { share: stored, stored: true };
}

/**
 * Compares a null3d page's hold frame with the frame of its three.js page from the same run, and
 * saves both frames and the diff image in the context's image folder.
 */
function parityProblems(
	check: Extract<Check, { kind: 'parity' }>,
	result: ItemResult,
	context: JudgeContext | undefined,
): string[] {
	const referenceId = parityItemId(check.scene, check.pair.reference);
	const referenceResult = context?.resultOf(referenceId);
	if (!context || !referenceResult) return [`no result from ${referenceId} to compare with`];
	let reference: HoldFrame;
	try {
		reference = decodeHoldResult(referenceResult);
	} catch (e) {
		return [`${referenceId} has no frame to compare with: ${(e as Error).message}`];
	}
	try {
		const candidate = decodeHoldResult(result);
		const comparison = compareFrames(candidate, reference);
		const name = comparisonName(check.scene, check.pair);
		const files = parityFiles(name, candidate, reference, comparison.diff);
		mkdirSync(context.imageDir, { recursive: true });
		for (const { file, png } of files) writeFileSync(join(context.imageDir, file), png);
		const baseline = baselineShare(check.scene, context);
		if (passesWithBaseline(comparison.share, baseline?.share ?? null)) return [];
		const images = files.map(({ file }) => join(context.imageDir, file)).join(', ');
		const text = differenceText(comparison, baseline?.share ?? null, baseline?.stored);
		return [`against ${referenceId}, ${text}. Images: ${images}`];
	} catch (e) {
		return [(e as Error).message];
	}
}

/** The WebGL2 extensions a capabilities page's result asked for by name, and the browser's list. */
function extensionsOf(result: ItemResult): { byName: Record<string, boolean>; listed: string[] } {
	const report = result.report as
		| { webgl2?: { extensions?: Record<string, boolean>; supportedExtensions?: string[] } }
		| undefined;
	return {
		byName: report?.webgl2?.extensions ?? {},
		listed: report?.webgl2?.supportedExtensions ?? [],
	};
}

/** Whether the browser listed its supported extensions in the same order in two loads, as a note. */
function listOrderNote(first: readonly string[], second: readonly string[]): string {
	const sorted = (list: readonly string[]) => [...list].sort().join();
	if (first.join() === second.join())
		return 'the supported extension list came in the same order in both loads';
	return sorted(first) === sorted(second)
		? 'the supported extension list came in another order in the second load'
		: 'the supported extension list named other extensions in the second load';
}

/**
 * Compares a second load of the capabilities page with the first: every extension the engine asks
 * for by name must get the same answer in both. Brave shuffles the supported list, which the engine
 * never trusts, so a change in its order is noted and does not fail.
 */
function reloadProblems(
	check: Extract<Check, { kind: 'capabilities-reload' }>,
	result: ItemResult,
	context: JudgeContext | undefined,
): string[] {
	const firstResult = context?.resultOf(check.first);
	if (!context || !firstResult) return [`no result from ${check.first} to compare with`];
	if (!firstResult.ok)
		return [`${check.first} has no report to compare with: ${firstResult.error ?? 'it failed'}`];
	const first = extensionsOf(firstResult);
	const second = extensionsOf(result);
	context.note?.(listOrderNote(first.listed, second.listed));
	const answer = (has: boolean | undefined) =>
		has === undefined ? 'not asked for' : has ? 'present' : 'absent';
	const names = [...new Set([...Object.keys(first.byName), ...Object.keys(second.byName)])];
	return names
		.filter((name) => first.byName[name] !== second.byName[name])
		.map(
			(name) =>
				`${name} was ${answer(first.byName[name])} in the first load and ${answer(second.byName[name])} in the second`,
		);
}

/**
 * What is wrong with a runner's image from the image test manifest. Every thread mode after a
 * test's first on a tier must draw the first mode's pixels, which the same run holds.
 */
function imageRunProblems(
	{ run }: Extract<Check, { kind: 'image' }>,
	result: ItemResult,
	context: JudgeContext | undefined,
): string[] {
	if (!context?.runner) return ['no runner to find the references of'];
	const { name, device } = context.runner;
	const first = run.sameAs === undefined ? undefined : context.resultOf(imageItemId(run.sameAs));
	return imageProblems(
		run,
		result,
		{ runner: name, device },
		first?.ok ? first : undefined,
		context.harnessDirs,
	);
}

/**
 * How the shared memory page starts each engine: on the page, which stops it and removes its canvas
 * or keeps it, or in a frame, which the page removes while the engine runs or after it stopped.
 */
export type RestartStart = 'engine' | 'canvas-kept' | 'frame' | 'frame-destroyed';

/** One round of the restart page's starts and stops. */
interface RestartRound {
	cycles: number;
	error?: string;
	trail?: string[];
	/** The room when it came back, or when the page stopped waiting for it. */
	roomLater?: number;
	roomWaitMs?: number;
	/** The shared memories that the starts made, and those that the browser refused. */
	memoriesMade?: number;
	memoriesRefused?: number;
	/** Each start's stop: how long it took, and the job workers that started and that stopped. */
	starts?: { stopMs: number; jobs: number; jobsStopped: number }[];
}

/**
 * The stops of a round after which the engine kept no memory for the next start: a stop that
 * waited out its timeout, or whose job workers did not all report that they stopped.
 */
const uncleanStops = (round: RestartRound) =>
	(round.starts ?? []).filter(
		({ stopMs, jobs, jobsStopped }) => stopMs >= STOP_TIMEOUT_MS || jobsStopped < jobs,
	).length;

/** What the restart page reports about the engine's starts and stops. */
export interface RestartResult {
	/** Shared memories the page could hold at once before the starts, where it counted them. */
	room?: number;
	cycles: number;
	kinds: Partial<
		Record<
			RestartStart,
			RestartRound & {
				/** The second round, from the room the first left, when the room did not come back. */
				again?: RestartRound & { room: number };
			}
		>
	>;
}

/** Each way of starting engines, as the restart problems name it. */
const RESTART_WORDS: Record<RestartStart, { cycle: string; cycles: string; engines: string }> = {
	engine: { cycle: 'start and stop', cycles: 'starts and stops', engines: 'stopped engines' },
	'canvas-kept': {
		cycle: 'start and stop on a kept canvas',
		cycles: 'starts and stops on kept canvases',
		engines: 'stopped engines whose canvases stayed',
	},
	frame: {
		cycle: 'start in a frame',
		cycles: 'starts in frames',
		engines: 'engines in removed frames',
	},
	'frame-destroyed': {
		cycle: 'start and stop in a frame',
		cycles: 'starts and stops in frames',
		engines: 'stopped engines in removed frames',
	},
};

/** How long the restart page waited for the room to come back, as the problem's text gives it. */
const waitedText = (ms: number | undefined) =>
	ms === undefined ? '' : ` within ${Math.round(ms / 1000)} s`;

/** True when a round left less room than it started with, beyond the room the page may lose. */
const roomLost = (room: number | undefined, round: RestartRound) =>
	room !== undefined && round.roomLater !== undefined && round.roomLater < room - ROOM_KEPT;

/**
 * What is wrong with the restart page's result: a start or a stop that failed, or room for shared
 * memory that the browser did not get back from the stopped engines. A little room that the first
 * round lost and the second round kept is lost address space, not memory that the engines hold, so
 * it gets a note through `note` instead; more than that fails where the engines are `threaded`. The
 * single-threaded build takes no shared memory, so any room it loses is address space. Room that
 * engines on kept canvases left held gets a note too: their starts go past the room, so a start
 * fails when that memory stops it. So does room that stopped engines in removed frames left held,
 * which Safari keeps with the frame's page. Room that running engines in removed frames left held in
 * the first round, and that the second round kept, gets a note as well: a leak in the engine loses
 * room in every round.
 */
export function restartProblems(
	result: RestartResult,
	start: RestartStart,
	note?: (text: string) => void,
	threaded = true,
): string[] {
	const engine = result.kinds[start];
	if (!engine) return ['the page started no engine'];
	const words = RESTART_WORDS[start];
	const failed = (round: RestartRound, which: string) =>
		`${words.cycle} ${round.cycles + 1} of ${result.cycles}${which} failed: ${round.error}${lastSteps(round.trail)}`;
	const problems: string[] = [];
	if (engine.error) problems.push(failed(engine, ''));
	// Each start on the page after the first takes the memory that the page kept from the stop
	// before, unless that stop was not clean (D-98). Engines in frames keep theirs in the frame's
	// page, which goes with the frame.
	const made = engine.memoriesMade ?? 0;
	const unclean = uncleanStops(engine);
	if (
		threaded &&
		!engine.error &&
		(start === 'engine' || start === 'canvas-kept') &&
		made > 1 + unclean
	)
		problems.push(
			`the ${engine.cycles} ${words.cycles} made ${made} shared memories, after ${unclean} stops that were not clean: each start after a clean stop should take the memory that the page kept`,
		);
	if (!roomLost(result.room, engine)) return problems;
	const lostText = `it had room for ${result.room} shared memories before ${engine.cycles} ${words.cycles}, and for ${engine.roomLater} after`;
	// The workers that stay with kept canvases may hold memory until a start needs it, which the
	// starts past the room check.
	if (start === 'canvas-kept') {
		note?.(`the workers that stayed with the canvases held memory: ${lostText}`);
		return problems;
	}
	const { again } = engine;
	// Safari can keep a removed frame's whole page, and all that it reaches, for minutes, even a
	// page with no engine (D-92). So room that stopped engines in removed frames left held gets a
	// note. Restarts on the page stop their engines with no frame, and still fail on it.
	if (start === 'frame-destroyed') {
		if (again?.error) problems.push(failed(again, ' in the second round'));
		else
			note?.(
				`Safari kept the memory of ${words.engines}${waitedText(engine.roomWaitMs)}: ${lostText}${again ? `, and for ${again.roomLater} after ${again.cycles} more${waitedText(again.roomWaitMs)}` : ''}`,
			);
		return problems;
	}
	const fell = again ? (result.room ?? 0) - (again.roomLater ?? again.room) : 0;
	if (!again)
		problems.push(
			`the browser did not get back the memory of ${words.engines}${waitedText(engine.roomWaitMs)}: ${lostText}`,
		);
	else if (again.error) problems.push(failed(again, ' in the second round'));
	else if (roomLost(again.room, again))
		problems.push(
			`the browser did not get back the memory of ${words.engines} in two rounds: ${lostText}, then for ${again.roomLater} after ${again.cycles} more${waitedText(again.roomWaitMs)}`,
		);
	else if (start === 'frame' && fell > ROOM_LOST_ONCE)
		// Safari can keep what a removed frame reached (D-92), which costs room once. A leak in the
		// engine would lose room in the second round too, which fails above.
		note?.(
			`Safari kept memory from the first round of ${words.engines}, and the second round held the room: ${lostText}, and for ${again.roomLater} after ${again.cycles} more`,
		);
	else if (threaded && fell > ROOM_LOST_ONCE)
		problems.push(
			`the browser did not get back the memory of ${words.engines}: ${lostText}, and for ${again.roomLater} after ${again.cycles} more, more than the ${ROOM_LOST_ONCE} that lost address space explains`,
		);
	else
		note?.(
			`the room fell once and then held, so the browser lost address space, not memory that ${words.engines} hold: ${lostText}, and for ${again.roomLater} after ${again.cycles} more`,
		);
	return problems;
}

/** The first line of a Metal compile log that names an error at a place in the source, or its first line. */
function metalFaultLine(log: string): string {
	const lines = log.split('\n');
	return (lines.find((line) => /:\d+:\d+: error:/.test(line)) ?? lines[0] ?? '').trim();
}

/**
 * What is wrong with a page's result; empty when nothing is. A page that the runner page skipped,
 * and a check whose GPU path the browser lacks, are skips when `missing` allows it: some devices
 * have no WebGPU in any browser, some offer only its compatibility mode, and some virtual machines
 * give a browser no WebGL2. A parity check and a second load of the capabilities
 * page need the context, to reach the result that they compare with.
 */
export function judge(
	check: Check,
	result: ItemResult,
	missing: MissingAllowed,
	context?: JudgeContext,
): string[] | 'skip' {
	if (skippedPath(result) || skippedForImages(result) || skippedForBrowser(result)) return 'skip';
	if (!result.ok) {
		const path = neededPath(check);
		if (path && missing[path] && missingPath(path, result.error)) return 'skip';
		// A tab memory page that gave no result in time still tells how far it got, and the second
		// draw of the warm page still reads the pair of draws that the row holds.
		if (check.kind !== 'tab-memory' && check.kind !== 'warm-page') return [failureText(result)];
	}
	switch (check.kind) {
		case 'capabilities':
			return [];
		case 'capabilities-reload':
			return reloadProblems(check, result, context);
		case 'isolation': {
			const problems: string[] = [];
			if (!result.crossOriginIsolated) problems.push('the page is not cross-origin isolated');
			if (!result.threaded) problems.push('the threaded build did not load');
			return problems;
		}
		case 'image':
			return imageRunProblems(check, result, context);
		case 'warm-page': {
			// A lost context is the page's own failure, which the run counts. The pair's reading is
			// noted on the second draw, whose result has the first one beside it.
			if (check.half === 'warm')
				context?.note?.(warmPageNote(context.resultOf(WARM_PAGE_COLD), result));
			return result.ok ? [] : [failureText(result)];
		}
		case 'shaders': {
			const failures = (result.failures ?? []) as { shader: string; stage: string; log: string }[];
			const problems = failures.map((f) => `${f.shader} ${f.stage}: ${f.log.split('\n')[0]}`);
			const removed = (result.removed ?? []) as { name: string }[];
			if (removed.length > 0)
				context?.note?.(
					`the GPU's driver removed ${removed.length} shader inputs that their programs never read: ${[...new Set(removed.map(({ name }) => name))].join(', ')}`,
				);
			const relinked = (result.relinked ?? []) as { shader: string; log: string }[];
			if (relinked.length > 0)
				context?.note?.(
					`${relinked.length} ${relinked.length === 1 ? 'program' : 'programs'} linked again after Safari's random Metal fault: ${relinked.map(({ shader, log }) => `${shader} (${metalFaultLine(log)})`).join('; ')}`,
				);
			// A part holds one share of the builds, and the browser's extension decides which of them
			// it can compile at all: a browser without `WEBGL_multi_draw` cannot compile the builds
			// that read the draw index, and a share can hold nothing but those. The part then
			// compiles no program, which is the device's limit rather than a fault of the page.
			const skipped = (result.skipped ?? []) as string[];
			const noProgramToCompile =
				Number(result.glslPrograms) === 0 &&
				result.multiDraw === false &&
				skipped.length > 0 &&
				skipped.every(skippedForNoMultiDraw);
			if (noProgramToCompile)
				context?.note?.(
					`the device has no ${MULTI_DRAW_EXTENSION}, so the page skipped all ${skipped.length} programs of this part, which read the draw index`,
				);
			else if (!(Number(result.glslPrograms) > 0)) problems.push('no GLSL program was compiled');
			if (!result.webgpu && !missing.webgpu) problems.push('no WebGPU to compile the WGSL');
			return problems;
		}
		case 'shader-library': {
			const mismatches = (result.mismatches ?? []) as {
				function: string;
				expected: number[];
				got: number[];
			}[];
			const failures = (result.failures ?? []) as string[];
			const problems = [
				...failures,
				...mismatches.map(
					(m) => `${m.function}: expected ${m.expected.join(', ')}, got ${m.got.join(', ')}`,
				),
			];
			if (!(Number(result.cases) > 0)) problems.push('the page ran no cases');
			// The engine draws no whole numbers into a target on WebGL2, so a device that cannot hand
			// them back is a fault of the check's readback, which the run records without a failure.
			if (typeof result.deviceFault === 'string')
				context?.note?.(
					`device fault: ${result.deviceFault}. The page could not read the library's results back on this device`,
				);
			// Engine shaders keep whole numbers as the library's shader does, so they lose bits too.
			if (typeof result.shaderFault === 'string')
				problems.push(
					`${result.shaderFault}. The target kept every bit, so the GLSL lost them, and engine shaders keep whole numbers the same way`,
				);
			if (typeof result.precisionFault === 'string')
				context?.note?.(
					`driver fault: ${result.precisionFault}. The GLSL build declares each whole number highp, which avoids it`,
				);
			// Shaders keep values in structs on every device, so such a device computes with half
			// precision there. The engine keeps such values within half precision's range.
			if (typeof result.structFault === 'string')
				context?.note?.(
					`driver fault: ${result.structFault}. WebGL2 shaders here keep the values of a struct at half precision, so the engine keeps such values within half precision's range`,
				);
			return problems;
		}
		case 'engine':
			return engineProblems(result as unknown as EngineResult, check.mode, check.tier);
		case 'capture':
			return captureProblems(result as unknown as CaptureResult, check.mode, context?.braveShields);
		case 'ktx2': {
			const ktx2 = result as unknown as Ktx2Result;
			context?.note?.(ktx2FormatsNote(ktx2, check.tier));
			return ktx2Problems(ktx2, {});
		}
		case 'texture-4096': {
			const texture = result as unknown as Texture4096Result;
			context?.note?.(`a 4096 texture as ${texture.texture.format}`);
			return texture4096Problems(texture);
		}
		case 'warm-up':
			return warmUpProblems(result as unknown as WarmUpResult, check.tier);
		case 'stats':
			return statsProblems(result as unknown as StatsResult);
		case 'restarts':
			return restartProblems(
				result as unknown as RestartResult,
				check.start,
				context?.note,
				check.mode.build === 'threaded',
			);
		case 'same-canvas':
			return sameCanvasProblems(result as unknown as SameCanvasResult, check.mode);
		case 'memory':
			return (result.mode as { build?: string } | undefined)?.build === 'threaded'
				? []
				: ['the engine started without shared memory, so the load tested no maximum'];
		case 'room':
			return typeof result.room === 'number' ? [] : ['the page did not count its room'];
		case 'record': {
			const log = result.log as unknown;
			const frames = result.frames as unknown;
			const recording = result.recording as unknown;
			const problems: string[] = [];
			if (!Array.isArray(log)) problems.push('the page published no frame lines');
			else if (typeof frames !== 'number' || log.length !== frames)
				problems.push(
					`the page published ${log.length} frame lines for its ${String(frames)} frames`,
				);
			if (typeof frames !== 'number' || frames < 20)
				problems.push(`the session ran ${String(frames)} frames, too few to compare`);
			if (typeof recording !== 'string' || recording.length < 100)
				problems.push('the page published no recording');
			return problems;
		}
		case 'mip-levels': {
			const mips = result as unknown as MipLevelsResult;
			context?.note?.(mipLevelsNote(mips));
			return mipLevelsProblems(mips);
		}
		case 'video-texture': {
			const video = result as unknown as VideoTextureResult;
			context?.note?.(videoTextureNote(video));
			return videoTextureProblems(video);
		}
		case 'environment-generator': {
			const { lines, problems } = generatorReport(result as unknown as GeneratorResult);
			if (problems.length === 0) context?.note?.(`the built-in room: ${lines.join('; ')}`);
			return problems;
		}
		case 'skin-pass': {
			const skin = result as unknown as SkinPassResult;
			context?.note?.(skinPassNote(skin));
			return skinPassProblems(skin);
		}
		case 'first-draw': {
			const first = result as unknown as FirstDrawResult;
			context?.note?.(firstDrawNote(first));
			return firstDrawProblems(first);
		}
		case 'fading-leaves': {
			const leaves = result as unknown as FadingLeavesResult;
			context?.note?.(fadingLeavesNote(leaves));
			return fadingLeavesProblems(leaves);
		}
		case 'uploads': {
			const sizes = (result.sizes ?? []) as number[];
			const frames = (result.frames ?? []) as { wrong: number[]; errors?: string[] }[];
			if (frames.length === 0) return ['the page uploaded nothing'];
			return [
				...frames.flatMap(({ wrong, errors = [] }, frame) => [
					...errors.map((error) => `frame ${frame}: WebGPU error: ${error}`),
					...wrong.flatMap((count, upload) =>
						count > 0
							? [`frame ${frame}: ${count} wrong bytes in the upload of ${sizes[upload]} bytes`]
							: [],
					),
				]),
				...((result.uncaptured ?? []) as string[]).map((error) => `WebGPU error: ${error}`),
			];
		}
		case 'quality':
			return qualityProblems(result as unknown as QualityResult, context);
		case 'preset-check': {
			const quality = result as unknown as QualityResult;
			const problems = qualityProblems(quality, context);
			return problems.length > 0
				? problems
				: heavyCheckProblems(quality.mode, chosenPreset(quality));
		}
		case 'preset-change':
			return presetChangeProblems(
				result as unknown as PresetChangeResult,
				PRESET_CHANGE.from,
				PRESET_CHANGE.to,
			);
		case 'visual': {
			const visual = result as unknown as VisualResult;
			if (context) saveVisualResult(join(context.imageDir, 'frames', visualName(check)), visual);
			return visualProblems(check.scene, visual);
		}
		case 'bench': {
			if (context && typeof result.frame === 'string') {
				const folder = join(context.imageDir, 'frames');
				mkdirSync(folder, { recursive: true });
				const variant = check.variant ? `-${check.variant.replaceAll(/[=&]/g, '-')}` : '';
				const name = `${check.scene}-${check.page}${variant}-live.png`;
				writeFileSync(join(folder, name), Buffer.from(result.frame, 'base64'));
			}
			const frames = Number(result.frames ?? 0);
			const cpu = (result.cpuMs as { median?: number } | undefined)?.median ?? 0;
			const workers = (result.mode as { jobWorkers?: number } | undefined)?.jobWorkers;
			const jobs = jobWorkersProblem(workers, check.jobs);
			// The scene-code page's work can take less than one step of the browser's timer, as in S2.
			const timed = cpu > 0 || check.page === SCENE_CODE;
			return [
				...(frames > 0 ? [] : ['the run measured no frames']),
				...(frames > 0 && !timed ? ['the run recorded no CPU time'] : []),
				...(jobs ? [jobs] : []),
				...(frames > 0 && check.sustained ? sustainedProblems(result) : []),
				...(frames > 0 && check.headroom
					? headroomProblems(check.headroom, result, (id) => context?.resultOf(id))
					: []),
			];
		}
		case 'hold':
			try {
				decodeHoldResult(result);
				return [];
			} catch (e) {
				return [(e as Error).message];
			}
		case 'parity':
			return parityProblems(check, result, context);
		case 'startup':
			return startupProblems(result as StartupResult, check.mode);
		case 'texture-cache':
			return textureCacheProblems(check, result as ItemResult & TextureCacheResult);
		case 'storage-speed':
			return storageSpeedProblems(result as ItemResult & StorageSpeedResult);
		case 'overload': {
			const { overloaded, steps } = result as ItemResult & OverloadResult;
			if (!overloaded)
				return [
					`the GPU kept up with all ${steps.at(-1)?.count ?? 0} spheres, so no step overloaded it`,
				];
			return overloaded.completedFps ? [] : ['no frame completions were counted'];
		}
		case 'skinning':
			return skinningProblems(result as ItemResult & SkinningResult);
		case 'probe':
			// The page reports what it found, and the run's result holds it.
			return [];
		case 'playable':
			return playableProblems(check.demo, result);
		case 'effect':
		case 'environment':
		case 'grass':
		case 'alpha-mask':
		case 'impostor-cost': {
			const cost = result as ItemResult & { failures?: string[]; on?: { intervalMs?: number } };
			const feature =
				check.kind === 'effect'
					? check.effect
					: check.kind === 'grass'
						? 'the grass swaying'
						: check.kind === 'alpha-mask'
							? 'the mask on'
							: check.kind === 'impostor-cost'
								? 'the cards on'
								: 'the environment';
			return [
				...(cost.failures ?? []).map((code) => `the engine failed with ${code}`),
				...(cost.on?.intervalMs ? [] : [`the page measured no frame with ${feature} on`]),
			];
		}
		case 'cluster': {
			// The page times the same tree at three distances, so a run that measured no frame at
			// one of them tells nothing about how the cost falls as the camera draws back.
			const cost = result as ItemResult & {
				failures?: string[];
				sides?: { distance: number; intervalMs?: number }[];
			};
			return [
				...(cost.failures ?? []).map((code) => `the engine failed with ${code}`),
				...((cost.sides ?? []).length > 0 ? [] : ['the page measured no distance']),
				...(cost.sides ?? [])
					.filter((side) => !side.intervalMs)
					.map((side) => `the page measured no frame at ${side.distance} m`),
			];
		}
		case 'lod': {
			// The page times the forest with the levels off and on, so a side that measured no frame
			// tells nothing about the saving, and a memory figure that never showed leaves the copy
			// lists unmeasured on that device.
			const cost = result as ItemResult & {
				failures?: string[];
				off?: { intervalMs?: number | null };
				on?: { intervalMs?: number | null };
				memory?: { off?: { ready?: boolean }; on?: { ready?: boolean } };
			};
			return [
				...(cost.failures ?? []).map((code) => `the engine failed with ${code}`),
				...(cost.off?.intervalMs ? [] : ['the page measured no frame with the levels off']),
				...(cost.on?.intervalMs ? [] : ['the page measured no frame with the levels on']),
				...(cost.memory?.off?.ready && cost.memory?.on?.ready
					? []
					: ['the page reported no memory figure']),
			];
		}
		case 'gpu-occlusion': {
			const occlusion = result as ItemResult & {
				failures?: string[];
				differingPixels?: number[];
				cost?: { on?: { intervalMs?: number } };
			};
			return [
				...(occlusion.failures ?? []).map((code) => `the engine failed with ${code}`),
				...(occlusion.differingPixels ?? []).flatMap((pixels, view) =>
					pixels > 0 ? [`view ${view} differs from culling off in ${pixels} pixels`] : [],
				),
				...(occlusion.cost?.on?.intervalMs ? [] : ['the page measured no frame with culling on']),
			];
		}
		case 'environment-load':
			return environmentLoadProblems(result);
		case 'sky-map': {
			const { lines, problems } = skyMapReport(result as ItemResult & SkyMapResult);
			if (problems.length === 0) context?.note?.(`the sky map: ${lines.join('; ')}`);
			return problems;
		}
		case 'sky-refresh': {
			const { line, problems } = skyRefreshReport(result as ItemResult & SkyRefreshResult);
			if (problems.length === 0) context?.note?.(line);
			return problems;
		}
		case 'sky-layer': {
			const { line, problems } = skyLayerReport(result as ItemResult & SkyLayerResult);
			if (problems.length === 0) context?.note?.(line);
			return problems;
		}
		case 'shimmer': {
			const shimmer = result as ItemResult & { shimmer?: number };
			return typeof shimmer.shimmer === 'number' ? [] : ['the page measured no shimmer'];
		}
		case 'occlusion': {
			const occlusion = result as ItemResult & {
				failures?: string[];
				on?: { intervalMs?: number; occludedEntries?: number | null };
			};
			return [
				...(occlusion.failures ?? []).map((code) => `the engine failed with ${code}`),
				...(occlusion.on?.intervalMs ? [] : ['the page measured no frame with occlusion on']),
				...(occlusion.on?.occludedEntries ? [] : ['occlusion culling hid nothing in the city']),
			];
		}
		case 'occlusion-s6': {
			const turns = result as ItemResult & OcclusionTurnsResult;
			if (context)
				saveOcclusionS6Images(
					join(context.imageDir, 'frames', `occlusion-s6-${check.preset}-${check.buffer}`),
					turns,
				);
			return occlusionTurnsProblems(turns);
		}
		case 'jitter': {
			const jitter = result as unknown as JitterResult;
			if (context)
				saveJitterResult(join(context.imageDir, 'frames', `jitter-${check.tier}`), jitter);
			return jitterProblems(jitter);
		}
		case 'animation':
			return animationProblems(result as ItemResult & AnimationResult);
		case 'tab-memory':
			return growthProblems(result, context?.progress);
		case 'soak':
			return soakProblems(result.soak as SoakReport | undefined);
		case 'recovery': {
			const scene = result as ItemResult & {
				failures?: string[];
				stats?: { frames?: number; gpuLosses?: number };
			};
			const losses = scene.stats?.gpuLosses;
			return [
				...(scene.failures ?? []).map((failure) => `the engine failed: ${failure}`),
				...((scene.stats?.frames ?? 0) > 0 ? [] : ['the engine drew no frames after the loss']),
				...(losses === 1 ? [] : [`the engine counted ${losses ?? 'no'} GPU losses, not 1`]),
				...imageRunProblems({ kind: 'image', run: check.run }, result, context),
			];
		}
		case 'warm-up-time': {
			const load = result as unknown as WarmUpTimeResult;
			const problems = warmUpTimeProblems(load);
			if (load.freshShaders !== check.fresh)
				problems.push(`the page loaded ${check.fresh ? 'without' : 'with'} fresh shaders`);
			return problems;
		}
		case 'governor':
			return governorProblems(result as ItemResult & GovernorResult);
		case 'object-growth':
			return objectGrowthProblems(result as ItemResult & ObjectGrowthResult);
	}
}

/** What the quality page reports: the preset, the GPU path and the device hints it chose from. */
interface QualityResult {
	mode: PresetMode & { crashedStarts: number };
	tier: EngineTier;
	hints: DeviceHints;
}

/** The preset that the engine chose from the device, before the calibration could lower it. */
const chosenPreset = ({ mode }: QualityResult) => mode.presetCheck?.from ?? mode.preset;

/**
 * Checks that the engine chose the preset that the chooser gives for the device hints and the GPU
 * path it reported, and notes the preset, the hints and what the calibration measured, so each
 * device's choice is on record.
 */
function qualityProblems(result: QualityResult, context?: JudgeContext): string[] {
	const { mode, tier, hints } = result;
	const chosen = chosenPreset(result);
	const expected = choosePreset({ wanted: 'auto', hints, crashedStarts: mode.crashedStarts }, tier);
	const memory = hints.deviceMemoryGB === null ? 'no memory reading' : `${hints.deviceMemoryGB} GB`;
	const check = mode.presetCheck
		? `the calibration measured ${mode.presetCheck.rounds.map(roundText).join(', then ')}, against a target of ${mode.presetCheck.targetFps}`
		: 'no calibration';
	context?.note?.(
		`quality preset ${chosen} on ${tier} for a ${deviceKind(hints)} (${hints.coarsePointer ? 'coarse' : 'fine'} pointer, smaller screen edge ${hints.screenMinEdge} px, ${memory}, ${mode.crashedStarts} crashed starts); ${check}; ${mode.preset} runs`,
	);
	return chosen === expected
		? []
		: [`the engine chose the ${chosen} preset, where the chooser gives ${expected}`];
}

/**
 * The benchmark report of one runner's results: each page's runs summarized, apart for each job
 * worker count. Undefined when the plan has no benchmarks.
 */
export function benchSummary(
	items: readonly PlanItem<Check>[],
	resultOf: (id: string) => ItemResult | undefined,
): string | undefined {
	const rows = benchRows(items, resultOf);
	return rows && benchReport(rows).join('\n');
}

/**
 * One runner's benchmark pages, each with its successful runs summarized and its visual figures,
 * apart for each job worker count. A page whose runs all failed has no row. Undefined when the
 * plan has no benchmarks.
 */
export function benchRows(
	items: readonly PlanItem<Check>[],
	resultOf: (id: string) => ItemResult | undefined,
): SummaryRow[] | undefined {
	type Group = Omit<SummaryRow, 'summary'> & { results: BenchResult[]; visualKey?: string };
	const groups = new Map<string, Group>();
	const visual = new Map<string, VisualResult>();
	for (const item of items) {
		const { check } = item;
		if (check.kind === 'visual') {
			const result = resultOf(item.id);
			if (result?.ok && result.stability)
				visual.set(visualName(check), result as unknown as VisualResult);
		}
		if (check.kind !== 'bench') continue;
		const { scene, page, jobs, reflection, variant, sustained } = check;
		const kind = sustained
			? `${page} sustained`
			: reflection
				? `${page} reflection=${reflection}`
				: variant
					? `${page} ${variant.replaceAll('&', ' ')}`
					: page;
		const key = `${scene} ${kind} ${jobs ?? ''}`;
		const group = groups.get(key) ?? {
			scene,
			kind,
			jobs,
			results: [],
			...(isNull3dPage(page) && { visualKey: visualName(check) }),
		};
		const result = resultOf(item.id);
		if (result?.ok) group.results.push(result as unknown as BenchResult);
		groups.set(key, group);
	}
	if (groups.size === 0) return undefined;
	return [...groups.values()]
		.filter((group) => group.results.length > 0)
		.map(({ results, visualKey, ...row }) => {
			const figures = visualKey === undefined ? undefined : visual.get(visualKey);
			return {
				...summaryRow(row, results),
				...(figures && { visual: visualFigures(row.scene, figures) }),
			};
		});
}

/**
 * The startup report of one runner's results: the medians of each thread mode's cold and warm loads,
 * as a Markdown table with what its columns mean. A load that failed its check stays out, and so
 * does the first warm load of each mode, which fills the cache. Undefined when the plan has no loads.
 */
export function startupSummary(
	items: readonly PlanItem<Check>[],
	resultOf: (id: string) => ItemResult | undefined,
): string | undefined {
	const loads = items.flatMap(({ id, check }) => {
		if (check.kind !== 'startup' || check.first) return [];
		const result = resultOf(id) as StartupResult | undefined;
		const sample = result && judgeLoad(result, check.mode).sample;
		return [{ labels: [check.mode.name, check.load], sample }];
	});
	if (loads.length === 0) return undefined;
	return [
		...startupTable(['Thread mode', 'Load'], groupSamples(loads)),
		'',
		...STARTUP_LEGEND,
	].join('\n');
}

/** What the loads at one shared memory maximum came to. */
interface MemoryTally {
	loads: number;
	started: number;
	/** How many loads failed for each reason. */
	failures: Map<string, number>;
}

/** How many shared memories with a maximum fit at once, as the room item counted them. */
function roomText(result: ItemResult | undefined): string {
	if (typeof result?.room !== 'number') return 'not counted';
	return result.room >= MOST_COUNTED ? `${MOST_COUNTED} or more` : String(result.room);
}

/**
 * How many loads at each shared memory maximum started the engine, and how many engines' memories
 * fit at once at that maximum, as a Markdown table, with the largest maximum at which every load
 * started the engine. A failed allocation fails its load, and so does a load without a result, as
 * after the browser closed the runner's tab. Undefined when the plan has no memory items.
 */
export function memorySummary(
	items: readonly PlanItem<Check>[],
	resultOf: (id: string) => ItemResult | undefined,
): string | undefined {
	const tallies = new Map<number, MemoryTally>();
	const rooms = new Map<number, string>();
	for (const { id, check } of items) {
		if (check.kind !== 'memory' && check.kind !== 'room') continue;
		const tally = tallies.get(check.maximumMiB) ?? { loads: 0, started: 0, failures: new Map() };
		tallies.set(check.maximumMiB, tally);
		const result = resultOf(id);
		if (check.kind === 'room') {
			rooms.set(check.maximumMiB, roomText(result));
			continue;
		}
		tally.loads++;
		const verdict = result ? judge(check, result, NONE_MISSING) : [NO_RESULT];
		const problems = verdict === 'skip' ? ['skipped'] : verdict;
		if (problems.length === 0) tally.started++;
		for (const problem of problems)
			tally.failures.set(problem, (tally.failures.get(problem) ?? 0) + 1);
	}
	if (tallies.size === 0) return undefined;
	const lines = [
		'| Memory maximum | Loads that started the engine | Engines that fit at once | Why the other loads failed |',
		'| --- | --- | --- | --- |',
	];
	let largest: [number, MemoryTally] | undefined;
	for (const [maximumMiB, tally] of [...tallies].sort(([a], [b]) => a - b)) {
		const why = [...tally.failures].map(
			([problem, loads]) => `${loads} ${loads === 1 ? 'load' : 'loads'}: ${problem}`,
		);
		const started = tally.loads > 0 ? `${tally.started} of ${tally.loads}` : 'not loaded';
		const room = rooms.get(maximumMiB) ?? 'not counted';
		lines.push(`| ${maximumMiB} MiB | ${started} | ${room} | ${why.join('; ') || 'none'} |`);
		if (tally.loads > 0 && tally.started === tally.loads) largest = [maximumMiB, tally];
	}
	lines.push(
		'',
		largest
			? `The largest maximum that loaded ${largest[1].loads} of ${largest[1].loads} times: ${largest[0]} MiB.`
			: 'No maximum loaded every time.',
	);
	return lines.join('\n');
}

/** A share of a tile's pixels as a percentage, or 0 when none fight. */
const shareText = ({ fighting, pixels }: { fighting: number; pixels: number }) =>
	fighting === 0 ? '0' : `${(100 * Math.min(1, fighting / pixels)).toFixed(1)}%`;

/**
 * The fighting pixels of each depth precision run as a Markdown table: the depth that each run drew,
 * its fighting pixels in all, and the share of each distance's pixels that fight. Undefined when the
 * plan has no depth precision runs.
 */
export function depthSummary(
	items: readonly PlanItem<Check>[],
	resultOf: (id: string) => ItemResult | undefined,
): string | undefined {
	const runs = items.flatMap(({ id, check }) =>
		check.kind === 'image' && isDepthTest(check.run.test) ? [{ id, run: check.run }] : [],
	);
	if (runs.length === 0) return undefined;
	const distances = PRECISION.distances.map(distanceLabel);
	const lines = [
		`| Test | Tier | Depth drawn | Fighting pixels | ${distances.join(' | ')} |`,
		`| --- | --- | --- | --- | ${distances.map(() => '---').join(' | ')} |`,
	];
	const empty = distances.map(() => '').join(' | ');
	for (const { id, run } of runs) {
		const result = resultOf(id);
		const where = `${run.test} | ${run.tier}`;
		if (!result?.ok) {
			lines.push(`| ${where} | ${result ? failureText(result) : NO_RESULT} | | ${empty} |`);
			continue;
		}
		const facts = result as ItemResult & Partial<PrecisionFacts>;
		// A browser without EXT_clip_control draws reversed depth in WebGL2's range instead.
		const asked = /[?&]depth=([^&]+)/.exec(run.path)?.[1] ?? 'reversed';
		const fellBack = asked === 'reversed' && result.depth !== asked;
		const drawn = `${String(result.depth)}${fellBack ? ' (no EXT_clip_control)' : ''}`;
		const shares = (facts.tiles ?? []).map(shareText).join(' | ');
		lines.push(`| ${where} | ${drawn} | ${facts.fighting ?? 'unknown'} | ${shares || empty} |`);
	}
	return lines.join('\n');
}

/** A rate in frames per second, to one decimal place, or a dash when there is none. */
const fpsText = (fps: number | null) => (fps === null ? '-' : fps.toFixed(1));

/**
 * One row of the overload summary: a GPU path's step that overloaded the GPU with a ?queue= setting,
 * or why none did.
 */
function overloadRow(
	{ tier, queue = 'engine' }: { tier: Tier; queue?: string },
	result: ItemResult | undefined,
): string {
	const where = `${tier} | ${queue}`;
	if (!result?.ok)
		return `| ${where} | ${result ? failureText(result) : NO_RESULT} | | | | | | | |`;
	const { displayHz, overloaded } = result as ItemResult & OverloadResult;
	if (!overloaded)
		return `| ${where} | ${displayHz ?? '-'} Hz | no step overloaded the GPU | | | | | | |`;
	const step: OverloadStep = overloaded;
	const latency = step.gpuLatencyMs;
	const inFlight = framesInFlight(step);
	const cells = [
		where,
		`${displayHz ?? '-'} Hz`,
		step.count,
		fpsText(step.presentedFps),
		fpsText(step.completedFps),
		ratesParted(step) ? 'yes' : 'no',
		latency ? `${latency.median.toFixed(1)} / ${latency.p95.toFixed(1)}` : '-',
		inFlight === null ? '-' : inFlight.toFixed(1),
		step.gpuMs === null ? '-' : step.gpuMs.toFixed(1),
	];
	return `| ${cells.join(' | ')} |`;
}

/**
 * The GPU-bound page's results as a Markdown table: for each GPU path and ?queue= setting, the load
 * that overloaded the GPU, the presented and completed rates there, whether they parted, the time
 * from submit to completion, the frames in flight that it makes, and the GPU time. Undefined when
 * the plan has no GPU-bound pages.
 */
export function overloadSummary(
	items: readonly PlanItem<Check>[],
	resultOf: (id: string) => ItemResult | undefined,
): string | undefined {
	const rows = items.flatMap(({ id, check }) =>
		check.kind === 'overload' ? [overloadRow(check, resultOf(id))] : [],
	);
	if (rows.length === 0) return undefined;
	return [
		'| Path | Queue | Display | Spheres | Presented fps | Completed fps | Parted | Submit to completion, median / p95 ms | Frames in flight | GPU ms |',
		'| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
		...rows,
	].join('\n');
}

/**
 * The governor plan's results as a Markdown table: for each stage on each GPU path, what the stage
 * did, as `governorSummary` of the page's module says it. Undefined when the plan has no stress
 * test pages.
 */
export function governorSummary(
	items: readonly PlanItem<Check>[],
	resultOf: (id: string) => ItemResult | undefined,
): string | undefined {
	const rows = items.flatMap(({ id, check }) => {
		if (check.kind !== 'governor') return [];
		const result = resultOf(id);
		const text = !result?.ok
			? result
				? failureText(result)
				: NO_RESULT
			: governorLine(result as ItemResult & GovernorResult);
		return [`| ${check.stage} | ${check.tier} | ${text} |`];
	});
	if (rows.length === 0) return undefined;
	return ['| Stage | Path | Result |', '| --- | --- | --- |', ...rows].join('\n');
}

/** Milliseconds to two decimal places, or a dash when there are none. */
const msText = (ms: number | null) => (ms === null ? '-' : ms.toFixed(2));

/**
 * The animation page's results as a Markdown table: for each crowd, the joints per character, the
 * job workers, the step's median, 90th percentile and mean on the page's thread, and the job
 * workers' busy time per frame. Undefined when the plan has no animation pages.
 */
export function animationSummary(
	items: readonly PlanItem<Check>[],
	resultOf: (id: string) => ItemResult | undefined,
): string | undefined {
	const rows = items.flatMap(({ id, check }) => {
		if (check.kind !== 'animation') return [];
		const result = resultOf(id);
		if (!result?.ok)
			return [`| ${check.characters} | ${result ? failureText(result) : NO_RESULT} | | | | | |`];
		const { joints, jobWorkers, step, jobMsPerFrame } = result as ItemResult & AnimationResult;
		const cells = [
			String(check.characters),
			String(joints),
			String(jobWorkers),
			...[step.medianMs, step.p90Ms, step.meanMs, jobMsPerFrame].map(msText),
		];
		return [`| ${cells.join(' | ')} |`];
	});
	if (rows.length === 0) return undefined;
	return [
		"Each frame, every character blends two clips. Step: ms on the page's thread per frame. Job workers: their busy ms per frame, added up.",
		'',
		'| Characters | Joints | Job workers | Step median | Step p90 | Step mean | Job workers |',
		'| --- | --- | --- | --- | --- | --- | --- |',
		...rows,
	].join('\n');
}

/**
 * The jitter pages' results as a Markdown table: for each GPU path and flight, how far its objects'
 * motions strayed from the flight at the origin, and from their own mean motion. Undefined when the
 * plan has no jitter pages.
 */
export function jitterSummary(
	items: readonly PlanItem<Check>[],
	resultOf: (id: string) => ItemResult | undefined,
): string | undefined {
	const rows = items.flatMap(({ id, check }) => {
		if (check.kind !== 'jitter') return [];
		const result = resultOf(id);
		if (!result?.ok)
			return [`| ${check.tier} | ${result ? failureText(result) : NO_RESULT} | | | |`];
		return jitterRows(check.tier, result as unknown as JitterResult);
	});
	if (rows.length === 0) return undefined;
	return [...JITTER_TABLE_HEAD, ...rows].join('\n');
}

/**
 * The skinning pages' results as Markdown tables, one per GPU interface: for each crowd and cascade
 * count, the characters that the main pass and each cascade drew, then each path's frame time,
 * JavaScript time and GPU time per frame, the share of the frame time that skinning once saves,
 * and the pixels in which the two paths' images differ. Undefined when the plan has no skinning
 * pages.
 */
export function skinningSummary(
	items: readonly PlanItem<Check>[],
	resultOf: (id: string) => ItemResult | undefined,
): string | undefined {
	const tables = (['webgl2', 'webgpu'] as const).flatMap((gpu) => {
		const [each, once] = skinningPaths(gpu);
		const rows = items.flatMap(({ id, check }) => {
			if (check.kind !== 'skinning' || check.tier !== gpu) return [];
			const where = `${check.characters} | ${check.cascades}`;
			const result = resultOf(id);
			if (!result?.ok)
				return [`| ${where} | ${result ? failureText(result) : NO_RESULT} | | | | | |`];
			const skinning = result as ItemResult & SkinningResult;
			const path = (name: SkinningPath) => {
				const { frameMs, cpuMs, gpuMs } = pathTiming(skinning, name);
				return `${msText(frameMs)} / ${msText(cpuMs)} / ${msText(gpuMs)}`;
			};
			const cells = [
				where,
				`${skinning.drawn.join(' / ')} (${skinning.skinned})`,
				path(each),
				path(once),
				`${(100 * frameSaving(skinning)).toFixed(1)}%`,
				`${skinning.image.differing} of ${skinning.image.pixels}`,
				...(gpu === 'webgl2' ? [skinning.multiDraw ? 'yes' : 'no'] : []),
			];
			return [`| ${cells.join(' | ')} |`];
		});
		if (rows.length === 0) return [];
		const heads = [
			'Characters',
			'Cascades',
			'Drawn',
			'Vertex shader',
			gpu === 'webgl2' ? 'Transform feedback' : 'Compute pass',
			'Saved',
			'Pixels that differ',
			...(gpu === 'webgl2' ? ['Multi-draw'] : []),
		];
		return [
			[
				`${gpu === 'webgl2' ? 'WebGL2' : 'WebGPU'}. Each path: frame ms / JavaScript ms / GPU ms per frame, medians. Drawn: the main pass, then each cascade, with the characters skinned once in brackets.`,
				'',
				`| ${heads.join(' | ')} |`,
				`| ${heads.map(() => '---').join(' | ')} |`,
				...rows,
			].join('\n'),
		];
	});
	return tables.length === 0 ? undefined : tables.join('\n\n');
}

/**
 * The tab memory pages' results as a Markdown table: for each growth, the last MiB that lived, the
 * steps, and how the growth ended, from the page's result or, where the tab died, from its last
 * progress. Then the lowest point at which each kind of growth failed. Undefined when the plan has
 * no tab memory pages.
 */
export function tabMemorySummary(
	items: readonly PlanItem<Check>[],
	resultOf: (id: string) => ItemResult | undefined,
): string | undefined {
	const rows: string[] = [];
	const failedAt = new Map<string, number>();
	for (const { id, check } of items) {
		if (check.kind !== 'tab-memory') continue;
		const result = resultOf(id);
		const progress = resultOf(progressName(id));
		rows.push(
			growthRow({ kind: check.growth, gpu: check.tier, round: check.round }, result, progress),
		);
		const facts = result?.ok ? result : progress;
		const lived = facts?.livedMiB;
		const step = facts?.stepMiB;
		if (typeof lived !== 'number' || typeof step !== 'number' || result?.end === 'cap') continue;
		const key = `${check.growth}${check.tier ? ` on ${check.tier}` : ''}`;
		failedAt.set(key, Math.min(failedAt.get(key) ?? Number.POSITIVE_INFINITY, lived + step));
	}
	if (rows.length === 0) return undefined;
	const lowest = [...failedAt].map(([key, mib]) => `- ${key}: failed at ${mib} MiB`);
	return [
		...GROWTH_TABLE_HEAD,
		...rows,
		'',
		lowest.length > 0
			? `The lowest failure point of each growth, the step after the last that lived:\n${lowest.join('\n')}`
			: 'No growth failed below its cap.',
	].join('\n');
}

/**
 * The soaks as a Markdown table: for each scene on each GPU path, the preset that ran and what the calibration
 * measured, the minutes measured, the GPU losses that the engine recovered from and when, the
 * median and lowest frame rates of a minute, the growth of the WebAssembly memory, and the
 * engine's failures. Undefined when the plan has no soaks.
 */
export function soakSummary(
	items: readonly PlanItem<Check>[],
	resultOf: (id: string) => ItemResult | undefined,
): string | undefined {
	const rows = items.flatMap(({ id, check }) => {
		if (check.kind !== 'soak') return [];
		const result = resultOf(id);
		const report = result?.soak as SoakReport | undefined;
		if (!report)
			return [
				`| ${check.scene} | ${check.tier} | ${result ? failureText(result) : NO_RESULT} | | | | | | |`,
			];
		return [soakRow(check.scene, check.tier, report, result?.mode as SoakMode | undefined)];
	});
	return rows.length === 0 ? undefined : [...SOAK_TABLE_HEAD, ...rows].join('\n');
}

/**
 * The warm-up times as a Markdown table: for each scene on each GPU path, the medians of the fresh
 * loads, and the last plain load, which reuses what the browser compiled. Loads that failed stay
 * out. Undefined when the plan has no warm-up time pages.
 */
export function warmUpTimeSummary(
	items: readonly PlanItem<Check>[],
	resultOf: (id: string) => ItemResult | undefined,
): string | undefined {
	const groups = new Map<string, WarmUpLoads>();
	for (const { id, check } of items) {
		if (check.kind !== 'warm-up-time') continue;
		const key = `${check.scene} ${check.tier}`;
		const group = groups.get(key) ?? {
			scene: check.scene,
			tier: check.tier,
			fresh: [],
			cached: [],
		};
		groups.set(key, group);
		const result = resultOf(id);
		if (!result?.ok) continue;
		const load = result as unknown as WarmUpTimeResult;
		if (warmUpTimeProblems(load).length > 0) continue;
		if (check.fresh) group.fresh.push(load);
		else group.cached = [load];
	}
	if (groups.size === 0) return undefined;
	return [...WARM_UP_TABLE_HEAD, ...[...groups.values()].map(warmUpTimeRow)].join('\n');
}
