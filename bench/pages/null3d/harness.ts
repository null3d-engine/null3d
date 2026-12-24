// Runs a null3d benchmark scene page. The scene itself runs in the sketch worker, built from the
// same shared scene module as the three.js twins. With `?hold`, the engine's hold mode steps the
// scene to the held time and draws that frame on a canvas of the parity size, and the page
// publishes the frame's pixels. With `?demo`, it runs the scene until the page closes. With
// `?soak=`, it runs the scene for that many minutes, measures the engine once a minute, and
// publishes each minute's figures. Otherwise it warms up, measures the engine, and publishes the
// frame metrics, and with `?capture`, a PNG file of the frame after the measured seconds, in
// base64, so people can see what the device drew at full speed. The engine's own switches, such
// as `?gpu=webgpu`, `?latency=low` or `?preset=low`, pick the GPU path, the thread mode and the
// quality preset. `?governor=on` and `?governor=off` set the quality governor in a scene that leaves
// it to the engine. `?stored-preset=low` starts from a stored calibration result at Low, under a key
// of the page's own, and the published figures then say whether play marked lasting headroom.
// `?stored-preset=kept` starts from the result that an earlier page stored under that key. The
// figures then also give the stored result that the page found before the engine started.
import { createEngine, type Engine, type EngineOptions, type SecondRates } from '@null3d/engine';
import { timedRun } from '../../../packages/cli/src/protocol.js';
import {
	GL_TIMING_CHANNEL,
	GL_TIMING_REQUEST,
	type GlTimingReport,
} from '../../../packages/engine/src/gpu/webgl2/call-timing';
import { run, toBase64 } from '../../../tests/pages/lib/result';
import { CANVAS, PARITY_CANVAS } from '../../scenes/spec';
import { soakEngine } from '../lib/device-soak';
import { fillWindow, fitToWindow, showPageName } from '../lib/fit';
import type { GlTiming } from '../lib/gl-timing';
import { engineOptionsOf, pageReport, readRunOptions } from '../lib/options';
import { twinSettings } from '../lib/preset';
import { engineTrace, QualityLog } from '../lib/trace';
import { FRAMES_MESSAGE, QUALITY_MESSAGE } from './sketch-common';

/** How a scene's page runs, where it differs from the protocol's page. */
export interface Null3dPageOptions {
	/**
	 * Draw as a full-screen app on a phone does: the canvas fills the window, at the device's pixel
	 * ratio up to the quality preset's cap. The protocol's canvas otherwise has a fixed size at one
	 * device pixel per CSS pixel. Hold mode keeps the parity canvas either way.
	 */
	fillWindow?: boolean;
	/**
	 * The canvas of a timed run, in CSS pixels at one device pixel each, in place of the protocol's.
	 * Hold mode keeps the parity canvas.
	 */
	canvas?: { width: number; height: number };
	/** Record the trace of each measured second: frame rates, render scale and quality steps. */
	trace?: boolean;
	/** Options of `createEngine` that the scene needs beyond the protocol's. */
	engine?: Partial<EngineOptions>;
	/**
	 * Work on the page once the engine has started, such as binding labels, which resolves when the
	 * scene is whole, with figures for the report. A timed run warms up only after it resolves.
	 */
	started?: (engine: Engine) => Promise<Record<string, unknown>>;
	/**
	 * A measurement of the page's own, such as S6's occlusion turns, which runs in place of the
	 * timed run once the scene is whole, and resolves with its figures for the report. Undefined,
	 * or a call that returns undefined, keeps the timed run.
	 */
	measure?: (engine: Engine, log: QualityLog | undefined) => Promise<object> | undefined;
}

/**
 * The page's switches that reach the sketch module's address as they are. A switch missing here
 * never reaches the sketch, which then runs without it, so a unit test checks that every switch a
 * sketch reads is listed.
 * - `blend` makes S1's boxes see through.
 * - `animated` adds that many animated characters to S1, and `inertial` makes those that play one
 *   clip switch clips by inertial transitions.
 * - `morphed` adds that many morphed spheres to S1, whose weights change every frame.
 * - `grading` gives S1 a color grading table and the vignette.
 * - `sprites` draws S1's swarm as sprites, and `lines` as dashed line segments.
 * - `ao` turns ambient occlusion on in S1, and `bloom` bloom.
 * - `dof` turns depth of field on in S1, focused on a point that moves every frame.
 * - `exposure` turns automatic exposure on in S1, whose compensation changes every frame.
 * - `fog` gives S1 height fog with the volumetric fog on.
 * - `outline` adds outlined boxes to S1.
 * - `labels` adds that many labeled objects to S1, whose elements the page binds.
 * - `tileShadows` adds spot and point lights that cast shadows to S1, with point light shadows on.
 * - `environment` lights S1 with the built-in room, which turns every frame.
 * - `sides` draws S2's boxes see-through and double-sided: `two` draws each one's back faces, then
 *   its front faces, and `one` draws both in one draw.
 * - `alpha=hash` draws S2's boxes with the alpha hash.
 * - `effects` adds two custom effects to S1, whose uniforms change every frame.
 * - `groups` makes S1 name every residency group that a scene takes, and change the textures of
 *   the two last groups, one from full floats, while it waits for the last, for the allocation
 *   sample of the residency check and the texel copies.
 * - `decode` makes S1 load KTX2 textures and a meshopt model without end, for the frame times of
 *   the decoders' work in the engine's workers.
 * - `sky` draws a background behind S1, and `backgroundFirst` makes it draw before S1's objects.
 * - `extraBox` adds a small box to S1.
 * - `reflection` puts water under S1's swarm that a reflection pass mirrors S1 into, and
 *   `reflection=off` leaves S7's surface without the sky's environment map, so it reflects nothing.
 * - `transmission` puts clear water under S1's swarm that lets light through.
 * - `translucency` makes S1's boxes let light through to their other side.
 * - `subsurface` adds spheres whose light spreads under their surface and gives the blur its taps.
 * - `ssr` puts a polished floor under S1's swarm with screen-space reflections on.
 * - `coatSheen` gives S1's boxes a clear coat and a sheen, or one of them with `coatSheen=coat` or
 *   `coatSheen=sheen`.
 * - `weighted` puts a column of smoke of the weighted blending over S1, and `weighted=sorted` the
 *   same smoke of the normal blending.
 * - `particles` adds two particle systems over S1, one of them soft.
 * - `passes` adds a full-screen pass whose texture a custom effect adds to S1.
 * - `still` makes that share of S5's knights stand still in one pose, as waiting characters do.
 * - `anim=every` makes S5's far knights update their poses in every frame, as the near ones do.
 * - `batchShadows` makes the rows of S1 and S1-static cast and receive the sun's shadows.
 * - `rowValues` gives S1's rows colors and values that change every frame, which a custom material
 *   reads.
 * - `levels` gives S1's boxes levels of detail.
 * - `hemisphere` adds two hemisphere lights to S1.
 * - `areaLights` adds rectangle and tube lights to S1 that circle it and change their intensities
 *   every frame.
 * - `decals` puts a ground with a batch of decals under S1, and `decals=off` the ground alone.
 * - `terrain` puts the terrain add-on's ground under S1, whose blocks follow the camera every frame.
 * - `impostors` puts a field of the impostors add-on's cards around S1, which pick their views from
 *   the camera every frame.
 * - `splats` puts a cloud of the splats add-on's Gaussians above S1, whose chunks a job worker
 *   selects for the camera every frame.
 * - `wind` gives S1 the wind add-on's field, with a gust, a push and a sample in every frame, and
 *   `wind=16` gives the field a grid of that many texels across in place of the page's own.
 * - `reflectionProbes` places two reflection probes over S1, and `reflectionProbes=always`
 *   captures them again every frame.
 * - `setters` calls each per-frame setter in S1, colors included.
 * - `frames` makes S1 count the frames it steps, which the page publishes for the allocation check.
 * - `view` picks the desert's camera path, `walk` or `aerial`.
 * - `lod` and `lodShadow` set the desert's level of detail thresholds, in pixels and shadow texels.
 */
const SKETCH_SWITCHES = [
	'blend',
	'animated',
	'morphed',
	'grading',
	'sprites',
	'lines',
	'ao',
	'bloom',
	'dof',
	'exposure',
	'fog',
	'outline',
	'labels',
	'tileShadows',
	'environment',
	'sides',
	'alpha',
	'effects',
	'canvas',
	'groups',
	'decode',
	'sky',
	'backgroundFirst',
	'extraBox',
	'reflection',
	'transmission',
	'translucency',
	'subsurface',
	'ssr',
	'coatSheen',
	'weighted',
	'particles',
	'passes',
	'reflectionProbes',
	'still',
	'anim',
	'inertial',
	'terrain',
	'impostors',
	'splats',
	'wind',
	'batchShadows',
	'rowValues',
	'levels',
	'hemisphere',
	'areaLights',
	'decals',
	'setters',
	'calls',
	'probes',
	'timeOfDay',
	'frames',
	'view',
	'lod',
	'lodShadow',
] as const;

/**
 * Runs `sketch`, a sketch module next to the page, as the scene `sceneName` with `defaultCount`
 * objects, or with the count `?n=` asks for. A scene built of whole parts passes `wholeCount`, which
 * turns an asked-for count into the count the scene draws. The sketch module reads `n`, `shadows`
 * and `far` when the page asks for them, `governor` when the page turns the governor off, and the
 * page's `SKETCH_SWITCHES`, from its own address.
 */
export function runNull3dPage(
	sceneName: string,
	sketch: URL,
	defaultCount: number,
	wholeCount: (count: number) => number = (count) => count,
	pageOptions: Null3dPageOptions = {},
): void {
	const params = new URLSearchParams(location.search);
	showPageName();
	run(pageReport(params), async () => {
		const options = readRunOptions(params);
		const held = options.hold !== null;
		const filled = pageOptions.fillWindow === true && !held;
		const size = held ? PARITY_CANVAS : (pageOptions.canvas ?? CANVAS);
		const canvas = document.createElement('canvas');
		canvas.style.width = `${size.width}px`;
		canvas.style.height = `${size.height}px`;
		canvas.style.display = 'block';
		document.body.append(canvas);
		if (filled) fillWindow(canvas);
		const sketchUrl = new URL(sketch);
		const n = wholeCount(options.count ?? defaultCount);
		sketchUrl.searchParams.set('n', String(n));
		if (options.shadows !== null) sketchUrl.searchParams.set('shadows', String(options.shadows));
		if (options.far !== null) sketchUrl.searchParams.set('far', String(options.far));
		if (options.shadowFilter !== null)
			sketchUrl.searchParams.set('shadowFilter', String(options.shadowFilter));
		if (options.shadowCascadeBlend !== null)
			sketchUrl.searchParams.set('shadowCascadeBlend', String(options.shadowCascadeBlend));
		if (options.governor !== null) sketchUrl.searchParams.set('governor', options.governor);
		if (options.renderScale !== null)
			sketchUrl.searchParams.set('renderScale', String(options.renderScale));
		// A scene with a playable demo, such as S5, reads `demo` to take the user's input.
		if (options.demo) sketchUrl.searchParams.set('demo', '');
		// A scene that loads in stages, such as S6, loads everything before its held frame.
		if (held) sketchUrl.searchParams.set('hold', '');
		// The allocation check's switches, which only some sketches read.
		for (const name of SKETCH_SWITCHES) {
			const value = params.get(name);
			if (value !== null) sketchUrl.searchParams.set(name, value);
		}

		// A bare `?hold` holds at the scene's hold time, which the page passes as the engine's option.
		// `?maxPixelRatio=` caps the pixel ratio. Without it, a page that fills the window leaves the
		// cap to the quality preset, and a page of the protocol's size draws at its pixel ratio.
		const maxPixelRatio = options.maxPixelRatio ?? (filled ? undefined : CANVAS.pixelRatio);
		// `?stored-preset=` starts from a stored calibration result at that preset, as a later visit
		// does, under a key of the page's own, so play can show lasting headroom. `kept` starts from
		// the result as an earlier page left it, so a page can show what the next start does.
		const storedPreset = params.get('stored-preset');
		const storageKey = storedPreset === null ? undefined : `bench-stored-${sceneName}`;
		if (storageKey !== undefined && storedPreset !== null && storedPreset !== 'kept')
			storeResult(storageKey, storedPreset);
		const storedBefore = storageKey === undefined ? undefined : storedResult(storageKey);
		let headroomAtS: number | undefined;
		let markWatch: ReturnType<typeof setInterval> | undefined;
		const engine = await createEngine({
			...pageOptions.engine,
			canvas,
			sketch: sketchUrl,
			...(maxPixelRatio !== undefined && { maxPixelRatio }),
			// The preset's own render scale range applies, so runs with the governor compare over time.
			minPixelRatio: 0,
			// One forwarding path for every quality setting that a switch names, so no page loses
			// one by listing them by hand. A setting no switch names keeps the page's own.
			...engineOptionsOf(options),
			...(params.has('tileShadows') && { pointLightShadows: true, shadowTiles: 24 }),
			hold: options.hold ?? undefined,
			...(storageKey !== undefined && { storageKey }),
		});
		bindLabels(engine, Number(params.get('labels') ?? 0));
		const whole = pageOptions.started?.(engine);
		// Tools that sample a running scene, such as the soak and allocation checks, start only once
		// the scene is whole, so a scene that streams in finishes loading in their warm-up.
		const markWhole = () => {
			(globalThis as { __null3dWhole?: boolean }).__null3dWhole = true;
		};
		if (whole) whole.then(markWhole, () => {});
		else markWhole();
		const log = pageOptions.trace ? new QualityLog() : undefined;
		// One handler, since only the first handler hears the messages that came before it.
		engine.onSketchMessage((name, data) => {
			if (name === QUALITY_MESSAGE) log?.add(data);
			else if (name === FRAMES_MESSAGE)
				(globalThis as { __null3dFrames?: unknown }).__null3dFrames = data;
		});
		if (!filled) fitToWindow(canvas, size.width, size.height);
		const report = {
			scene: sceneName,
			renderer: 'null3d',
			tier: engine.capabilities.tier,
			mode: engine.mode,
			drawPath: engine.capabilities.drawPath,
			// What a comparison of anti-aliasing modes needs to show which mode drew.
			antialias: options.antialias,
			hdr: engine.capabilities.hdr,
			deviceReport: engine.report,
			n,
			...(filled && {
				canvas: {
					width: canvas.clientWidth,
					height: canvas.clientHeight,
					pixelRatio: Math.min(
						devicePixelRatio,
						options.maxPixelRatio ?? twinSettings(engine.mode.preset).maxPixelRatio,
					),
				},
			}),
		};
		// A demo keeps the engine running until the page closes, and so does `?keep`, which runs the
		// scene as a timed run does. A tool that watches a long run, such as the soak test, measures
		// the engine through the page.
		if (options.demo || options.keep) {
			(globalThis as { __null3dEngine?: Engine }).__null3dEngine = engine;
			return report;
		}
		try {
			if (whole) Object.assign(report, await whole);
			if (options.soak !== null) return { ...report, soak: await soakEngine(engine, options.soak) };
			if (options.hold !== null) {
				const { width, height, pixels } = await engine.captureFrame();
				return { ...report, width, height, pixels: toBase64(pixels) };
			}
			// The warm-up counts from the first frame, once the preset check has chosen the preset that
			// the run measures. Where no check runs, as with a stored result, that is the first frame.
			await firstFrameOrFailure(engine);
			// When play marks lasting headroom in the stored result, in seconds from the first frame,
			// so a result shows how much of its play the mark needed.
			if (storageKey !== undefined && storedBefore?.headroom !== true) {
				const played = performance.now();
				markWatch = setInterval(() => {
					if (!headroomMarked(storageKey)) return;
					headroomAtS = Math.round(performance.now() - played) / 1000;
					clearInterval(markWatch);
				}, MARK_POLL_MS);
			}
			const own = pageOptions.measure?.(engine, log);
			if (own) return { ...report, ...(await own), userAgent: navigator.userAgent };
			const { warmupSeconds, measureSeconds } = options;
			const timed = await timedRun({ engine, warmupSeconds, measureSeconds });
			const glTiming = params.has('gl-timing') ? await requestGlTiming() : undefined;
			const trace =
				log &&
				engineTrace(
					(timed.stats as { perSecond?: SecondRates[] }).perSecond ?? [],
					log,
					performance.now() - measureSeconds * 1000,
				);
			// After the measured seconds, so the capture's readback and encoding cost no measured frame.
			const frame = params.has('capture')
				? toBase64(new Uint8Array(await (await engine.capture()).arrayBuffer()))
				: undefined;
			return {
				...report,
				...timed,
				...(trace && { trace }),
				...(frame && { frame }),
				...(glTiming && { glTiming }),
				...(storageKey !== undefined && {
					headroom: headroomMarked(storageKey),
					headroomAtS,
					storedBefore,
				}),
				userAgent: navigator.userAgent,
			};
		} finally {
			clearInterval(markWatch);
			await engine.destroy();
		}
	});
}

/** The localStorage key of the engine's calibration for the game `gameKey`. */
const calibrationKey = (gameKey: string): string => `null3d.calibration:${gameKey}`;

/**
 * Stores a calibration result that ended at `preset` for the game `gameKey`: kept now, run by no
 * start yet, with one round that held its target.
 */
function storeResult(gameKey: string, preset: string): void {
	const round = { preset, presentedFps: 60, completedFps: 60 };
	const check = { from: preset, endedAt: preset, targetFps: 60, rounds: [round] };
	const stored = { check, ended: true, loads: 0, since: Date.now(), starts: 0 };
	localStorage.setItem(calibrationKey(gameKey), JSON.stringify(stored));
}

/** How often a run from a stored result looks for the headroom mark, in ms. */
const MARK_POLL_MS = 250;

/**
 * The stored calibration of the game `gameKey`: the preset that it ended at, and whether play marked
 * lasting headroom in it, or null when none is stored.
 */
function storedResult(gameKey: string): { preset: string | null; headroom: boolean } | null {
	try {
		const stored = JSON.parse(localStorage.getItem(calibrationKey(gameKey)) ?? 'null');
		if (stored === null || typeof stored !== 'object') return null;
		return { preset: stored.check?.endedAt ?? null, headroom: stored.room === true };
	} catch {
		return null;
	}
}

/** True once play marked lasting headroom in the stored calibration of the game `gameKey`. */
function headroomMarked(gameKey: string): boolean {
	try {
		return JSON.parse(localStorage.getItem(calibrationKey(gameKey)) ?? '{}').room === true;
	} catch {
		return false;
	}
}

/**
 * Binds `count` small elements, in a layer over the canvas, to the labels `label-0` onward that S1
 * tracks with the `labels` switch.
 */
function bindLabels(engine: Engine, count: number): void {
	if (count <= 0) return;
	const layer = document.createElement('div');
	layer.style.cssText = 'position: absolute; inset: 0; overflow: hidden; pointer-events: none';
	document.body.style.position = 'relative';
	document.body.append(layer);
	for (let k = 0; k < count; k++) {
		const element = document.createElement('div');
		element.style.cssText = 'width: 6px; height: 6px; background: #fff';
		layer.append(element);
		engine.labels.bind(`label-${k}`, element);
	}
}

/**
 * Resolves once the GPU has finished the engine's first frame and the preset check has ended;
 * rejects when a thread fails first.
 */
function firstFrameOrFailure(engine: Engine): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		const stopWatching = engine.onFailure(reject);
		void Promise.all([engine.firstFrame, engine.presetChecked]).then(() => {
			stopWatching();
			resolve();
		}, reject);
	});
}

/** How long the page waits for the thread that draws to send its WebGL call times. */
const GL_TIMING_WAIT_MS = 2000;

/**
 * The WebGL call times of the measured frames, from the thread that draws, or undefined when no
 * answer comes in time: a WebGPU page times no calls.
 */
function requestGlTiming(): Promise<GlTiming | undefined> {
	const channel = new BroadcastChannel(GL_TIMING_CHANNEL);
	return new Promise<GlTiming | undefined>((resolve) => {
		const timeout = setTimeout(() => resolve(undefined), GL_TIMING_WAIT_MS);
		channel.onmessage = (event: MessageEvent<GlTimingReport>) => {
			if (event.data?.type !== 'gl-timing') return;
			clearTimeout(timeout);
			const { frames, calls, slowestFrame } = event.data;
			resolve({ frames, calls, slowestFrame });
		};
		channel.postMessage(GL_TIMING_REQUEST);
	}).finally(() => channel.close());
}
