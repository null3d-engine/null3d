// Times the calibration of a demo's first run on a device: it starts the demo live with a fresh
// calibration, follows the calibration's progress, and reports when the first frame drew, when the
// calibration began and ended, when it came to each preset, what each round measured, and the preset
// that it chose. The calibration's result gives where its time limit went: the reading of the display,
// the warm-up, each round's start and end, and the time left. A round after a switch also gives the
// switch's time and the pipelines that the switch built, where the engine reports them. It also gives
// how long the demos' loading overlay would cover the page: from the page's start until the scene
// settled, which waits for the calibration. ?demo= names the demo, and the engine's own switches, such as
// ?gpu=, ?check=fresh and ?preset=, reach the engine from the page's address.
// ?measure= adds a plain reading of that many seconds of the preset that runs, once the scene settled
// and any calibration ended, with the measure that the frames page takes, to set beside the rates of
// the calibration's rounds. ?stored-preset=low starts from a stored calibration result at Low, as a
// later visit does, under the key that ?storage= names, and ?play= then plays that many seconds
// once the scene settled: the page reports whether play marked lasting headroom, and when.
// ?stored-preset=kept starts from the result as an earlier load left it.
import { createEngine, type Engine, type QualityPreset } from '@null3d/engine';
import { DEMOS } from '../../examples/demos';
import { expectEnd, progress, run } from './lib/result';
import { storedResult, storeResult, watchMark } from './lib/stored-calibration';

const params = new URLSearchParams(location.search);

/**
 * How long the page waits for the calibration to end, from the page's start. Creek's garden and full
 * textures arrive about a minute and a half after the first frame on a weak phone, and the
 * calibration waits for them.
 */
const LIMIT_MS = 480_000;

/** The seconds of the plain reading after the calibration, or 0 for none. */
const MEASURE_SECONDS = Number(params.get('measure') ?? 0);

/** How long the plain reading waits for the scene to settle before it measures anyway. */
const SETTLE_WAIT_MS = 120_000;

/** The seconds of play once the scene settled, before the page reports, or 0 for none. */
const PLAY_SECONDS = Number(params.get('play') ?? 0);

/** A report of the calibration's progress, with the page's time when it came. */
interface Step {
	atMs: number;
	done: number;
	total: number;
	preset?: QualityPreset;
}

run('demo-calibration', async () => {
	const name = params.get('demo') ?? 'creek';
	const demo = DEMOS.find((candidate) => candidate.name === name);
	if (!demo) throw new Error(`Add ?demo= with the name of a demo, not ${name}.`);
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	expectEnd(LIMIT_MS / 1000);
	const steps: Step[] = [];
	// The engine's warnings and errors on the page's thread, which say why a start calibrates nothing.
	const logged: string[] = [];
	for (const level of ['warn', 'error'] as const) {
		const write = console[level].bind(console);
		console[level] = (...args: unknown[]) => {
			logged.push(`${level}: ${args.map(String).join(' ').slice(0, 300)}`);
			write(...args);
		};
	}
	const startedAt = performance.now();
	// Each load keeps its own result and crash note: a load ends right after its calibration, and
	// the next load must not take that end for a crash. ?storage= names the result that loads
	// share, so a repeat visit takes what its first visit stored.
	const storageKey = `null3d-calibration-page:${demo.name}:${params.get('storage') ?? location.pathname}`;
	const storedPreset = params.get('stored-preset');
	if (storedPreset !== null && storedPreset !== 'kept') storeResult(storageKey, storedPreset);
	const storedBefore = storedResult(storageKey);
	// The GPU memory of every texture and target as the calibration begins, after any trial frames of
	// heavier presets: with their targets freed, it matches a start that ran none.
	let gpuBytesAtStart: number | null | undefined;
	/** The engine, once `createEngine` resolved: a calibration before play reports before that. */
	let started: Engine | undefined;
	progress(`starting the ${demo.name} demo`);
	const engine = await createEngine({
		canvas,
		sketch: demo.sketch,
		largeWorld: demo.largeWorld,
		hdr: demo.hdr,
		antialias: demo.antialias,
		momentTransparency: demo.momentTransparency,
		targetFps: demo.targetFps,
		stats: false,
		storageKey,
		onProgress: (stage, report) => {
			if (stage !== 'calibration' || !report) return;
			if (gpuBytesAtStart === undefined && started) {
				gpuBytesAtStart = null;
				void started.measure(0.05).then((metrics) => {
					gpuBytesAtStart = metrics.textures?.gpuBytes ?? null;
				});
			}
			steps.push({
				atMs: Math.round(performance.now()),
				done: Math.round(report.done),
				total: report.total,
				preset: report.preset,
			});
		},
	});
	started = engine;
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	// When the scene stood built and settled, or why it never did: a calibration waits for both.
	const outcomes: Record<string, string> = {};
	/** When each signal resolved, in ms from the navigation, where the loading overlay starts. */
	const reached: Record<string, number> = {};
	const follow = (name: string, signal: Promise<unknown>) =>
		signal.then(
			() => {
				reached[name] = Math.round(performance.now());
				outcomes[name] = `resolved at ${Math.round(performance.now() - startedAt)} ms`;
			},
			(error: unknown) => {
				outcomes[name] =
					`rejected at ${Math.round(performance.now() - startedAt)} ms: ${String(error).slice(0, 300)}`;
			},
		);
	follow('sceneBuilt', engine.sceneBuilt);
	follow('settled', engine.settled);
	follow('presetChecked', engine.presetChecked);
	const startPreset = engine.mode.preset;
	progress(`the engine started at ${startPreset} on ${engine.capabilities.tier}`);
	await engine.firstFrame;
	const firstFrameAt = Math.round(performance.now());
	progress('the first frame drew');
	const mark =
		storedBefore?.headroom === true ? undefined : watchMark(storageKey, engine.capabilities.tier);
	const ended = await Promise.race([
		engine.presetChecked.then(() => true),
		new Promise<false>((resolve) => setTimeout(() => resolve(false), LIMIT_MS)),
	]);
	const endedAt = Math.round(performance.now());
	progress(ended ? 'the calibration ended' : 'the calibration did not end in time');
	const metrics = await engine.measure(0.1);
	const check = engine.mode.presetCheck;
	const plain = MEASURE_SECONDS > 0 ? await plainReading(engine, firstFrameAt) : null;
	const played = PLAY_SECONDS > 0 ? await play(engine, firstFrameAt) : null;
	mark?.stop();
	// Where the reports came to each preset: the calibration's switches, on its own clock.
	const presets = steps
		.filter((step, k) => k === 0 || step.preset !== steps[k - 1]?.preset)
		.map(({ atMs, done, preset }) => ({ atMs, done, preset }));
	const began = steps.find((step) => step.done > 0) ?? steps[0];
	const { coarsePointer, screenMinEdge, deviceMemoryGB } = engine.report;
	const result = {
		demo: demo.name,
		tier: engine.capabilities.tier,
		mode: engine.mode,
		hints: { coarsePointer, screenMinEdge, deviceMemoryGB },
		startPreset,
		endPreset: engine.mode.preset,
		ended,
		firstFrameMs: metrics.load.firstFrameMs,
		firstFrameAtMs: firstFrameAt - Math.round(startedAt),
		warmUpMs: metrics.load.warmUpMs,
		firstFramePipelines: metrics.load.firstFramePipelines,
		calibrationBeganAtMs: began ? began.atMs - firstFrameAt : null,
		calibrationEndedAtMs: endedAt - firstFrameAt,
		limitMs: steps.at(-1)?.total ?? null,
		builtAtMs: reached.sceneBuilt ?? null,
		overlayMs: reached.settled ?? null,
		presets,
		check,
		refreshHz: metrics.refreshHz,
		failures,
		logged,
		outcomes,
		gpuBytesAtStart: gpuBytesAtStart ?? null,
		gpuBytesAtEnd: metrics.textures?.gpuBytes ?? null,
		storage: Object.keys(localStorage),
		plain,
		storedBefore,
		played,
		headroom: storedResult(storageKey, engine.capabilities.tier)?.headroom === true,
		headroomAtS: mark?.at() ?? null,
		quality: engine.quality.preset,
	};
	progress(JSON.stringify(result));
	if (failures.length > 0) throw new Error(`the engine failed: ${failures.join('; ')}`);
	return result;
});

/**
 * Measures the preset that runs for the page's plain reading, once the scene settled: the same
 * engine measure as the frames page, after a very short one that loads the figures' code.
 */
async function plainReading(engine: Engine, firstFrameAt: number) {
	const settled = await Promise.race([
		engine.settled.then(
			() => true,
			() => false,
		),
		new Promise<false>((resolve) => setTimeout(() => resolve(false), SETTLE_WAIT_MS)),
	]);
	const settledAtMs = Math.round(performance.now()) - firstFrameAt;
	await engine.measure(0.05).catch(() => undefined);
	const metrics = await engine.measure(MEASURE_SECONDS);
	const { preset, renderScale, pixelRatio, antialias } = engine.quality;
	return {
		settled,
		settledAtMs,
		preset,
		renderScale,
		pixelRatio,
		antialias,
		seconds: metrics.seconds,
		presentedFps: metrics.presentedFps,
		completedFps: metrics.completedFps,
		refreshHz: metrics.refreshHz,
		intervalMs: metrics.intervalMs.median,
		gpuMs: metrics.gpuMs?.median ?? null,
		// The GPU's split of the frame where the device times passes, heaviest first.
		gpuPassMs: (metrics.gpuPassMs ?? [])
			.map(({ name, ms }) => ({ name, ms: ms.median }))
			.sort((a, b) => b.ms - a.ms)
			.slice(0, 8),
		triangles: metrics.triangles,
		// The budgeted textures beside every texture and target that the GPU holds.
		textureBytes: metrics.textures?.usedBytes ?? null,
		gpuBytes: metrics.textures?.gpuBytes ?? null,
	};
}

/**
 * Plays for the page's play seconds once the scene settled, and gives when it settled, in ms from
 * the first frame, and the frame rates of the play.
 */
async function play(engine: Engine, firstFrameAt: number) {
	const settled = await Promise.race([
		engine.settled.then(
			() => true,
			() => false,
		),
		new Promise<false>((resolve) => setTimeout(() => resolve(false), SETTLE_WAIT_MS)),
	]);
	const settledAtMs = Math.round(performance.now()) - firstFrameAt;
	progress(`playing ${PLAY_SECONDS} s`);
	const metrics = await engine.measure(PLAY_SECONDS);
	return {
		settled,
		settledAtMs,
		seconds: metrics.seconds,
		presentedFps: metrics.presentedFps,
		completedFps: metrics.completedFps,
		gpuLatencyMs: metrics.gpuLatencyMs?.median ?? null,
		gpuMs: metrics.gpuMs?.median ?? null,
		reportDelayMs: metrics.reportDelayMs,
	};
}
