// Replaces a running engine's scene with another sketch's, and back, and checks what the swap
// keeps and what it frees: one engine and its workers, a correct first frame each time, the old
// scene's objects gone, texture memory back at its baseline after a round trip, progress stages
// with texture counts, and clean failures. The cameras look straight at an unlit marker, so the
// center pixel names the scene that draws. It also reads the readiness marks on the canvas after
// the start, after the swaps, and after a new engine starts on the same canvas.
import { createEngine, type Engine } from '@null3d/engine';
import { liveWorkers, progress, run } from './lib/result';

const A = new URL('./sketches/scene-swap-a-sketch.ts', import.meta.url);
const B = new URL('./sketches/scene-swap-b-sketch.ts', import.meta.url);
const FAIL = new URL('./sketches/scene-swap-fail-sketch.ts', import.meta.url);
const MISSING = new URL('./sketches/scene-swap-missing-sketch.ts', import.meta.url);

interface SceneMessage {
	name: 'a' | 'b';
	color: string;
	textureBytes: number;
	geometryBytes: number;
	loaded: number;
}

interface StageReport {
	stage: string;
	done: number;
	total: number;
	unit: string;
}

interface Center {
	r: number;
	g: number;
	b: number;
}

/** The readiness marks that the engine wrote on a canvas, by attribute name. */
function readinessMarks(canvas: HTMLCanvasElement): Record<string, string> {
	return Object.fromEntries(
		[...canvas.attributes]
			.filter((attribute) => attribute.name.startsWith('data-null3d-'))
			.map((attribute) => [attribute.name, attribute.value]),
	);
}

/** Waits until `what` holds, or throws when the page's own time limit passes. */
async function waitFor(what: () => boolean, ms = 20_000, note = 'condition'): Promise<void> {
	const end = performance.now() + ms;
	while (!what()) {
		if (performance.now() > end) throw new Error(`waited ${ms} ms for ${note}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/** Rejects a swap that takes longer than the bound, so a stall names its step. */
function bounded<T>(what: Promise<T>, ms: number, note: string): Promise<T> {
	return Promise.race([
		what,
		new Promise<T>((_, reject) =>
			setTimeout(() => reject(new Error(`${note} did not settle within ${ms} ms`)), ms),
		),
	]);
}

/** The pixel at the middle of the next frame, where the marker covers the view. */
async function center(engine: Engine): Promise<Center> {
	const frame = await engine.captureFrame();
	const at = ((frame.height >> 1) * frame.width + (frame.width >> 1)) * 4;
	return {
		r: frame.pixels[at] as number,
		g: frame.pixels[at + 1] as number,
		b: frame.pixels[at + 2] as number,
	};
}

/** The names of the live objects, as the development build's inspector lists them. */
async function objectNames(engine: Engine): Promise<string[] | undefined> {
	const listing = (await engine.inspect?.('objects')) as
		| { objects: { name: string }[] }
		| undefined;
	return listing?.objects.map((object) => object.name);
}

run('scene-swap', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const messages: { name: string; data: unknown }[] = [];
	const destroyed: string[] = [];
	let creations = 0;
	const make = async (): Promise<Engine> => {
		creations++;
		return createEngine({
			canvas,
			sketch: A,
			preset: 'low',
			maxPixelRatio: 1,
			onSketchMessage: (name, data) => {
				messages.push({ name, data });
				if (name === 'destroyed') destroyed.push((data as { name: string }).name);
			},
		});
	};
	let engine = await make();
	const sceneOf = (name: 'a' | 'b' | 'fail') =>
		messages
			.map((message) => message.data as Partial<SceneMessage> & { name?: string })
			.find((data) => data?.name === name) as SceneMessage | undefined;
	await waitFor(() => sceneOf('a') !== undefined, 30_000, 'the first scene');
	// The start's last mark is the settled scene's, which comes once per engine.
	await Promise.all([engine.firstFrame, engine.texturesResident, engine.settled]);
	const startMarks = readinessMarks(canvas);
	const firstA = sceneOf('a') as SceneMessage;
	const workers = liveWorkers();
	const red = await center(engine);
	const beforeSwap = await engine.measure(0.5);
	progress('the first scene is red');
	const firstNames = await objectNames(engine);

	// A swap between two sketches: the green scene replaces the red one, the engine and its workers
	// stay, and the old scene's objects go.
	const swapStages: StageReport[] = [];
	const swapOne = bounded(
		engine.swapScene({
			sketch: B,
			onProgress: (stage, figures) =>
				swapStages.push({
					stage,
					done: figures?.done ?? 0,
					total: figures?.total ?? 0,
					unit: figures?.unit ?? '',
				}),
		}),
		30_000,
		'the first swap',
	);
	progress('the first swap started');
	const swapStartedAt = performance.now();
	await swapOne;
	const swapMs = performance.now() - swapStartedAt;
	const afterSwap = await engine.measure(0.2);
	progress('the first swap resolved');
	await waitFor(() => sceneOf('b') !== undefined, 30_000, 'the second scene');
	// The file textures upload over the frames after the swap resolves, so wait for the last count.
	await waitFor(
		() =>
			swapStages.some(
				(report) =>
					report.stage === 'texture-upload' && report.total >= 5 && report.done === report.total,
			),
		30_000,
		'the file textures to upload',
	);
	const green = await center(engine);
	// A software GPU builds the swapped scene's pipelines over its first frames, and a build blocks
	// the next frame. Wait until two frames arrive at drawing speed, up to two minutes, before the
	// rate that the test reads.
	const waitForFrames = async () => {
		const until = performance.now() + 120_000;
		let previous = Number.POSITIVE_INFINITY;
		while (performance.now() < until) {
			const started = performance.now();
			await engine.captureFrame();
			const spent = performance.now() - started;
			if (spent <= 250 && previous <= 250) return;
			previous = spent;
		}
	};
	await waitForFrames();
	const afterSwapMeasure = await engine.measure(0.5);
	const secondNames = await objectNames(engine);
	const workersAfterSwap = liveWorkers();
	progress('the second scene is green');
	const stages = swapStages.map((report) => report.stage);
	const firstStages = ['prepare', 'dispose', 'setup', 'first-frame'];
	const order = stages.filter(
		(stage, at) => firstStages.includes(stage) && stages.indexOf(stage) === at,
	);
	const decode = swapStages.filter((report) => report.stage === 'texture-decode').at(-1);
	const upload = swapStages.filter((report) => report.stage === 'texture-upload').at(-1);
	const secondB = sceneOf('b') as SceneMessage;

	// The same sketch module again, with different start data: its setup runs once more, and the
	// scene it builds draws.
	await bounded(
		engine.swapScene({ sketch: A, sketchData: { color: '#ffffff' } }),
		30_000,
		'the white swap',
	);
	progress('the white swap resolved');
	const white = await center(engine);
	await waitFor(
		() => messages.filter((message) => message.name === 'scene').length >= 3,
		20_000,
		'the third scene',
	);
	const whiteScene = messages
		.filter((message) => message.name === 'scene')
		.map((message) => message.data as SceneMessage)
		.at(-1) as SceneMessage;
	progress('the same sketch builds a white scene');

	// A setup's resources belong to that setup. A page that caches a material at module level keeps
	// it past the setup that made it, so a swap frees it. A later setup that reuses the cached
	// material rejects with E1101 that names the swap, and the engine draws an empty scene. A setup
	// that makes a fresh material recovers.
	await bounded(
		engine.swapScene({ sketch: A, sketchData: { color: '#ff0000', cache: true } }),
		30_000,
		'the cached-material swap',
	);
	const cachedScene = await center(engine);
	progress('a cached material draws the red scene');
	await bounded(engine.swapScene({ sketch: B }), 30_000, 'the freeing swap');
	progress('the second scene freed the cached material');
	let materialFailure = '';
	let materialCode = '';
	try {
		await bounded(
			engine.swapScene({ sketch: A, sketchData: { color: '#ff0000', cache: true } }),
			30_000,
			'the stale-material swap',
		);
	} catch (error) {
		materialFailure = (error as Error).message;
		materialCode = (error as { code?: string }).code ?? '';
	}
	const staleEmpty = await center(engine);
	const staleNames = await objectNames(engine);
	await bounded(
		engine.swapScene({ sketch: A, sketchData: { color: '#ffffff', fresh: true } }),
		30_000,
		'the fresh-material swap',
	);
	const freshRecovered = await center(engine);
	progress('a stale material rejects, leaves no scene, and a fresh one recovers');

	// A setup that throws leaves no half-built scene: the canvas clears, the call rejects, and the
	// engine still swaps after it.
	let setupFailure = '';
	let setupCode = '';
	try {
		await bounded(engine.swapScene({ sketch: FAIL }), 30_000, 'the failing swap');
	} catch (error) {
		setupFailure = (error as Error).message;
		setupCode = (error as { code?: string }).code ?? '';
	}
	const empty = await center(engine);
	const failedNames = await objectNames(engine);
	await bounded(
		engine.swapScene({ sketch: A, sketchData: { color: '#ff0000' } }),
		30_000,
		'the recovery swap',
	);
	const recovered = await center(engine);
	progress('a failed setup leaves no scene, and the engine swaps again');

	// A module that does not load fails before the old scene goes, so that scene stays.
	let moduleFailure = '';
	try {
		await bounded(engine.swapScene({ sketch: MISSING }), 30_000, 'the missing-module swap');
	} catch (error) {
		moduleFailure = (error as Error).message;
	}
	const kept = await center(engine);

	// A cancel before the swap begins keeps the old scene.
	const abort = new AbortController();
	abort.abort(new Error('cancelled by the page'));
	let cancelFailure = '';
	try {
		await bounded(
			engine.swapScene({ sketch: B, signal: abort.signal }),
			30_000,
			'the cancelled swap',
		);
	} catch (error) {
		cancelFailure = (error as Error).message;
	}
	const cancelledCenter = await center(engine);

	// A swap while the engine is paused is refused, because the new scene needs a frame to draw.
	engine.setPaused(true);
	let pausedFailure = '';
	let pausedCode = '';
	try {
		await bounded(engine.swapScene({ sketch: B }), 30_000, 'the paused swap');
	} catch (error) {
		pausedFailure = (error as Error).message;
		pausedCode = (error as { code?: string }).code ?? '';
	}
	engine.setPaused(false);

	// Two swaps in a row run one after the other; the last one's scene draws.
	const first = bounded(engine.swapScene({ sketch: B }), 60_000, 'the first of two swaps');
	const second = bounded(
		engine.swapScene({ sketch: A, sketchData: { color: '#ff0000' } }),
		60_000,
		'the second of two swaps',
	);
	await Promise.all([first, second]);
	const finalCenter = await center(engine);
	const workersAfterAll = liveWorkers();
	const creationsBeforeColdStart = creations;
	const finalScene = sceneOf('a') as SceneMessage;
	const swapWasmBytes = afterSwap.memory.wasmBytes;
	const swapMarks = readinessMarks(canvas);

	// The same scene from a cold start, for the cost that a swap saves: destroy this engine, then
	// create another on the same canvas with the same sketch and time it to its first frame.
	await engine.destroy();
	const coldStartedAt = performance.now();
	engine = await createEngine({
		canvas,
		sketch: B,
		preset: 'low',
		maxPixelRatio: 1,
		onSketchMessage: (name, data) => messages.push({ name, data }),
	});
	await engine.firstFrame;
	const coldMs = performance.now() - coldStartedAt;
	const restartMarks = readinessMarks(canvas);
	const coldMeasure = await engine.measure(0.2);
	const coldScene = await center(engine);
	progress('a cold start of the same scene measured');

	return {
		creations: creationsBeforeColdStart,
		swapMs,
		coldMs,
		swapWasmBytes,
		coldWasmBytes: coldMeasure.memory.wasmBytes,
		beforeFps: beforeSwap.presentedFps,
		afterFps: afterSwapMeasure.presentedFps,
		finalScene,
		coldScene,
		workers,
		workersAfterSwap,
		workersAfterAll,
		firstNames,
		secondNames,
		failedNames,
		firstA,
		secondB,
		whiteScene,
		cachedScene,
		materialFailure,
		materialCode,
		staleEmpty,
		staleNames,
		freshRecovered,
		red,
		green,
		white,
		empty,
		recovered,
		kept,
		cancelledCenter,
		finalCenter,
		destroyed,
		stages,
		order,
		decode,
		upload,
		setupFailure,
		setupCode,
		moduleFailure,
		cancelFailure,
		pausedFailure,
		pausedCode,
		canvas: { width: canvas.width, height: canvas.height },
		startMarks,
		swapMarks,
		restartMarks,
	};
});
