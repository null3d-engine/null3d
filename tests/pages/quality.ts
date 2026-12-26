// Starts the engine with a sketch that reports its quality preset and settings, and reports them
// with the engine's mode, its GPU path, the device hints of its capability report, and the crash
// notes in localStorage once the first frame is on screen. ?option= passes createEngine's preset
// option, and ?antialias= its anti-aliasing option. ?spheres=<n> starts the GPU-bound page's scene
// with n spheres instead, without levels of detail, for the calibration to measure. ?budget= has
// the sketch set its own texture upload budget in bytes first. ?set= sends the sketch settings to
// change, as JSON, and reports the change it hears of, or the error that refused it. ?wait=<ms>
// waits that long after the first frame and reports the notes again. The page waits for the
// calibration to end, and reports what the check had measured when createEngine resolved. It also
// reports a first run's calibration: each report of it, and whether the engine's card showed and is
// gone. It reports the sketch's preset and settings twice: from the setup, and once the check has
// ended. ?key= passes createEngine's storage key, ?pick= has the sketch change the preset as a
// player does, and ?card=off turns the card off. With ?calibrate=call, the sketch calibrates during
// play, once the check at the start has ended. With ?calibrate=grown, the setup names work that
// loads textures after the first frame, and the page reports what had happened when that work ended
// and when the scene settled. With ?calibrate=never, that work never ends, and neither does the
// calibration, so the page does not wait for it. With ?stall=, the page reports the stalls of the
// builds ahead that the engine's control block held when createEngine resolved, and those that the
// stored note held at each calibration report that came before the calibration's end. The thread
// that draws counts the stalls in that block, and ?stall=plant counts enough of them to stop the
// builds ahead of later starts, once the sketch builds ahead. ?stall=fresh removes the stored note
// before the start, and counts as many at once. ?stall=probe removes the stored note too, and marks
// a stall that the probe before the first frame found, as soon as createEngine resolves. The page
// also reports whether the sketch built pipelines ahead, the stalls of the stored note at the first
// frame and as it ends, and the stalls that it counted. It always reports whether the GPU path
// compiles pipelines in the background, which the builds ahead need, and whether they ran.
// ?scene=grid has the sketch ask for High's bounce light and light its scene with a light probe
// grid, and ?scene=scatter has it ask for High's subsurface blur and give it a material that
// scatters, with the bounce light off.
import {
	createEngine,
	type EngineOptions,
	type QualityPreset,
	type StartupProgress,
} from '@null3d/engine';
import { STALLS_TO_SKIP } from '../../packages/engine/src/page/pipeline-store';
import { Slot } from '../../packages/engine/src/shared/control';
import { engineSlots } from './lib/engine-watch';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);
/** How long the page waits for the sketch's answer to a change. */
const ANSWER_MS = 2_000;
/** How long it waits for a calibration during play, whose limit is shorter. */
const CALIBRATED_MS = 20_000;

/** The prefix of the key of the engine's stored note of the stalls of builds ahead. */
const STALL_NOTE = 'null3d.builds-ahead-stall:';

/** The stalls that the stored note of the builds ahead holds, or 0 without a note. */
function storedStalls(): number {
	try {
		for (const [key, value] of Object.entries(localStorage))
			if (key.startsWith(STALL_NOTE)) return (JSON.parse(value) as { stalls: number }).stalls;
	} catch {
		// Storage that cannot be read holds no note.
	}
	return 0;
}

/** The keys of the engine's crash notes in localStorage, or null where storage throws. */
function crashNotes(): string[] | null {
	try {
		return Object.keys(localStorage).filter((key) => key.startsWith('null3d.start:'));
	} catch {
		return null;
	}
}

run('quality', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const messages = new Map<string, unknown>();
	const waiters = new Map<string, (data: unknown) => void>();
	/** Resolves with the sketch's message `name`, or with undefined when none comes in time. */
	const message = (name: string, timeoutMs = ANSWER_MS) =>
		new Promise<unknown>((resolve) => {
			if (messages.has(name)) resolve(messages.get(name));
			waiters.set(name, resolve);
			setTimeout(() => resolve(undefined), timeoutMs);
		});
	const spheres = params.get('spheres');
	const heavy = new URL('./sketches/overload-sketch.ts', import.meta.url);
	heavy.searchParams.set('spheres', spheres ?? '0');
	// The check measures play after the first frame's finish, so the spheres plan no levels of
	// detail, which would lighten them by then.
	heavy.searchParams.set('levels', 'off');
	const calibrate = params.get('calibrate');
	const light = new URL('./sketches/quality-sketch.ts', import.meta.url);
	if (calibrate !== null) light.searchParams.set('calibrate', calibrate);
	const scene = params.get('scene');
	if (scene !== null) light.searchParams.set('scene', scene);
	const addon = params.get('addon');
	if (addon !== null) light.searchParams.set('addon', addon);
	const calibration: StartupProgress[] = [];
	const card = () => document.querySelector('[role=progressbar]') !== null;
	let cardSeen = false;
	const stall = params.get('stall');
	if (stall === 'fresh' || stall === 'probe')
		for (const key of Object.keys(localStorage))
			if (key.startsWith(STALL_NOTE)) localStorage.removeItem(key);
	/** The stored stalls at each calibration report before the calibration's end. */
	const stallsInReports: number[] = [];
	const engine = await createEngine({
		canvas,
		sketch: spheres === null ? light : heavy,
		preset: (params.get('option') ?? undefined) as QualityPreset | undefined,
		antialias: (params.get('antialias') ?? undefined) as EngineOptions['antialias'],
		storageKey: params.get('key') ?? undefined,
		calibrationScreen: params.get('card') !== 'off',
		onProgress: (stage, progress) => {
			if (stage !== 'calibration' || !progress) return;
			calibration.push(progress);
			cardSeen ||= card();
			if (stall !== null && progress.done < progress.total) stallsInReports.push(storedStalls());
		},
		onSketchMessage: (name, data) => {
			messages.set(name, data);
			waiters.get(name)?.(data);
		},
	});
	// What the calibration had measured when createEngine resolved: nothing yet, when the check
	// measures during play.
	const presetCheckAtStart = engine.mode.presetCheck;
	const slots = stall === null ? undefined : engineSlots();
	if (stall !== null && !slots) throw new Error('the engine handed no control block to a worker');
	const stallsAtStart = slots && Atomics.load(slots, Slot.BuildsAheadStall);
	if (slots && stall === 'plant') {
		// The thread that draws counts a stall while the sketch builds pipelines ahead.
		const until = performance.now() + CALIBRATED_MS;
		while (Atomics.load(slots, Slot.BuildingAhead) === 0 && performance.now() < until)
			await new Promise((resolve) => setTimeout(resolve, 5));
	}
	const planted = stall === 'plant' || stall === 'fresh' ? STALLS_TO_SKIP : 0;
	if (slots && planted > 0) Atomics.add(slots, Slot.BuildsAheadStall, planted);
	let drawn = false;
	void engine.firstFrame.then(() => {
		drawn = true;
	});
	await Promise.resolve();
	const probedBeforeFirstFrame = !drawn;
	if (slots && stall === 'probe') {
		Atomics.store(slots, Slot.StallProbe, 2);
		Atomics.add(slots, Slot.BuildsAheadStall, 1);
	}
	await engine.firstFrame;
	const notesAtFirstFrame = crashNotes();
	const stallsAtFirstFrame = storedStalls();
	let grown: unknown;
	if (calibrate === 'grown') {
		await message('grown', CALIBRATED_MS);
		const reportsBefore = calibration.length;
		await engine.settled;
		const checkAtSettled = engine.mode.presetCheck;
		grown = { reportsBefore, reports: calibration.length, checkAtSettled };
	}
	// The page reports the preset that the check chose.
	if (calibrate !== 'never') await engine.presetChecked;
	const sketch = spheres === null ? await message('quality') : undefined;
	let played: unknown;
	if (spheres === null) {
		engine.postToSketch('now', null);
		played = await message('now');
	}
	const calibrationAtStart = calibration.length;
	let calibrated: unknown;
	if (calibrate === 'call') {
		engine.postToSketch('calibrate', null);
		calibrated = await message('calibrated', CALIBRATED_MS);
	}
	let changed: unknown;
	let refused: unknown;
	const budget = params.get('budget');
	if (budget !== null) engine.postToSketch('budget', Number(budget));
	const set = params.get('set');
	if (set !== null) {
		engine.postToSketch('set', JSON.parse(set));
		[changed, refused] = await Promise.all([message('changed'), message('refused')]);
	}
	const pick = params.get('pick');
	let picked: unknown;
	if (pick !== null) {
		engine.postToSketch('pick', pick);
		picked = await message('picked');
	}
	// With ?glass, the sketch adds a box that lets light through, and the page reads the mode that the
	// frames draw with before it and once the mode moves, or when the wait for it ends. With
	// ?glass=unused, the sketch makes glass, scene-depth and decal materials that no object takes.
	let glass: unknown;
	if (params.get('glass') !== null) {
		const before = engine.quality.antialias;
		engine.postToSketch('glass', params.get('glass') === 'unused' ? 'unused' : null);
		await message('glass');
		const start = performance.now();
		while (engine.quality.antialias === before && performance.now() - start < ANSWER_MS)
			await new Promise((resolve) => setTimeout(resolve, 50));
		glass = { before, after: engine.quality.antialias };
	}
	const wait = Number(params.get('wait') ?? 0);
	if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
	const { coarsePointer, screenMinEdge, deviceMemoryGB } = engine.report;
	const { tier, features } = engine.capabilities;
	const control = engineSlots();
	const stalls = slots && {
		atStart: stallsAtStart,
		probedBeforeFirstFrame,
		atFirstFrame: stallsAtFirstFrame,
		inReports: stallsInReports,
		builtAhead: Atomics.load(slots, Slot.BuildingAhead) !== 0,
		atEnd: storedStalls(),
		planted,
	};
	return {
		mode: engine.mode,
		quality: engine.quality,
		presetCheckAtStart,
		tier,
		backgroundCompiles: tier !== 'webgl2' || features.includes('KHR_parallel_shader_compile'),
		builtAhead: control ? Atomics.load(control, Slot.BuildingAhead) !== 0 : null,
		hints: { coarsePointer, screenMinEdge, deviceMemoryGB },
		transientAttachments: engine.report.webgpu.transientAttachments,
		sketch,
		played,
		changed,
		refused,
		picked,
		glass,
		calibration,
		calibrationAtStart,
		calibrated,
		grown,
		cardSeen,
		cardLeft: card(),
		notesAtFirstFrame,
		notesAfterWait: wait > 0 ? crashNotes() : undefined,
		stalls,
	};
});
