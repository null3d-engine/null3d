// Starts the engine with the ten pipelines of the pipelines sketch, whose setup warms the scene up,
// in the mode and on the GPU path that the switches ask for. It measures play, then asks the sketch
// to add an object that needs a new pipeline, which the sketch warms up before it shows the object.
// It reports what each measurement built, the draws that the first frame skipped, and whether the
// capture shows the new object. Load it with `?check=fresh` and `?builds=fresh`, so the calibration
// measures this start and the first frame builds every pipeline itself: the plans and the image
// test do.
import { createEngine } from '@null3d/engine';
import { progress, run } from './lib/result';

/** How long each measurement runs. */
const SECONDS = 0.5;
/** The added quad's color in the capture: unlit magenta. */
const MAGENTA = [255, 0, 255];

run('warm-up', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/pipelines-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	// Play starts once the first frame, which built the scene's pipelines, is on screen. The page
	// measures once the calibration has chosen the preset that play keeps.
	await engine.firstFrame;
	progress('first frame');
	await engine.presetChecked;
	progress(`calibrated at ${engine.mode.preset}`);
	// The measurements below count the builds that start in each window, and the added object's
	// count assumes an empty queue. A calibration that ended while a switch's builds still ran, as
	// one past its limit on a slow GPU, leaves them compiling, and the object's builds would queue
	// behind them. So the page waits until no build runs: the scene has settled.
	await engine.settled;
	progress('settled');
	// The engine builds its remaining pipelines behind the first frame. A calibration's rounds
	// would hide those builds, but the engine runs no check at Low, so wait for a measured window
	// with no builds before the play measurement.
	let settling = await engine.measure(SECONDS);
	for (let attempt = 0; attempt < 20 && settling.pipelines > 0; attempt++)
		settling = await engine.measure(SECONDS);
	const play = await engine.measure(SECONDS);
	progress('measured play');
	/** The settings that add pipelines while the object warmed up, as the sketch reported them. */
	let settings: { depthPrepass?: boolean; gpuOcclusion?: boolean } = {};
	const warmed = new Promise<void>((resolve) => {
		const off = engine.onSketchMessage((name, data) => {
			if (name !== 'warmed') return;
			off();
			settings = (data as typeof settings | undefined) ?? {};
			resolve();
		});
	});
	const adding = engine.measure(SECONDS * 2);
	// The preset in force while the object is added and warmed up: the engine's own check has
	// finished by play, so this is the preset that the object's pipelines follow.
	const playPreset = engine.mode.preset;
	engine.postToSketch('add');
	await warmed;
	progress('added object warmed');
	const added = await adding;
	const after = await engine.measure(SECONDS);
	const capture = await engine.captureFrame();
	let magenta = 0;
	const { pixels } = capture;
	for (let at = 0; at < pixels.length; at += 4)
		if (pixels[at] === MAGENTA[0] && pixels[at + 1] === MAGENTA[1] && pixels[at + 2] === MAGENTA[2])
			magenta++;
	const mode = engine.mode;
	const reusedCheck = mode.presetCheck?.reused === true;
	await engine.destroy();
	return {
		mode,
		reusedCheck,
		tier: engine.capabilities.tier,
		directDraws: engine.capabilities.directDraws,
		firstFramePipelines: settling.load.firstFramePipelines,
		firstFramePreset: settling.load.firstFramePreset,
		playPreset,
		warmUpMs: settling.load.warmUpMs,
		engineStartMs: settling.load.engineStartMs,
		firstFrameDoneMs: settling.load.firstFrameDoneMs,
		playPipelines: play.pipelines,
		addedPipelines: added.pipelines,
		depthPrepass: settings.depthPrepass,
		gpuOcclusion: settings.gpuOcclusion,
		afterPipelines: after.pipelines,
		magenta,
		firstFrameSkippedDraws: settling.load.firstFrameSkippedDraws,
		failures,
	};
});
