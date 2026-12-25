// defineSketch: the entry point of a sketch module, which the engine runs in the sketch worker.
// loadSketch imports a sketch module on the thread that runs it. The page imports loadSketch from
// this module in every mode, so a bundler keeps defineSketch in the page's file. A sketch module
// imports defineSketch from that file, and the sketch worker finds the file in the browser's cache.
// In a file of its own, defineSketch would cost the sketch worker one more request before the
// sketch runs.

import type { Debug } from '../debug/debug';
import { EngineError } from '../errors/engine-error';
import { reasonOf } from '../errors/message';
import type { EngineCapabilities } from '../page/engine';
import type { Assets } from '../scene/assets';
import type { CacheStore } from '../scene/derived-cache';
import type { LightingCheck } from '../scene/lighting';
import type { Post } from '../scene/post';
import type { Render } from '../scene/render';
import type { Geometry, Materials } from '../scene/resources';
import type { Scene } from '../scene/scene';
import type { Textures } from '../scene/textures';
import type { GpuState } from '../shared/gpu-state';
import { IMPORT_RETRY_WAIT_MS } from '../shared/import-once-more';
import { violationFor, watchPolicy } from '../shared/policy';
import type { Input } from './input';
import type { Quality } from './quality';
import type { Ui } from './ui';

/**
 * Callbacks a sketch returns from its setup function. In each frame the engine calls
 * `onFixedUpdate` as many times as fixed steps fall due, then `onUpdate`, then updates transforms,
 * then calls `onLateUpdate`.
 *
 * @category api/sketch
 */
export interface SketchCallbacks {
	/**
	 * Runs at a fixed rate, 60 times per second of sketch time unless `defineSketch`'s options set
	 * another, with the step's length in seconds. A frame runs it once for each step that falls due
	 * since the previous frame, so 0 or more times, before `onUpdate`. After a slow frame, a frame
	 * runs at most 8 steps unless the options set another number, and drops the rest. Use it for
	 * simulation, such as physics, that must step the same at every frame rate.
	 */
	onFixedUpdate?(step: number): void;
	/**
	 * Runs once per frame, before transforms, with the frame's step in seconds. The first frame, and
	 * the first after a pause or a hidden page, gets 0. No step is longer than a quarter second, so a
	 * very slow frame slows the sketch instead of jumping it. In hold mode, each frame after the
	 * first gets a fixed step of 1/60 second.
	 */
	onUpdate?(dt: number): void;
	/**
	 * Runs once per frame after the engine updates transforms, and before it culls and draws, with
	 * the frame's step in seconds. World positions already hold the frame's changes, and the engine
	 * updates the objects that it moves before it draws the frame. A camera that follows an object
	 * here does not lag a frame behind it.
	 */
	onLateUpdate?(dt: number): void;
	/**
	 * Runs once when the engine stops, on the sketch's thread, before its workers stop. It also runs
	 * when the page swaps the scene with `engine.swapScene`. Remove the timers, event listeners and
	 * message handlers that the sketch added outside the engine here. After it, every call to the
	 * engine fails with E1420.
	 */
	onDestroy?(): void;
}

/**
 * The sketch's clock. The engine updates it at the start of each frame, before it calls
 * `onFixedUpdate`.
 *
 * @category api/time
 */
export interface SketchTime {
	/**
	 * Sketch time in seconds: the sum of every frame's step, so paused and hidden time do not count.
	 * It is 0 during the setup function. In hold mode, the last frame's time is the held time exactly.
	 */
	readonly now: number;
	/** The frame's step in seconds, which `onUpdate` and `onLateUpdate` also get. 0 during the setup function. */
	readonly dt: number;
	/** The frame number: 0 during the setup function, 1 in the first frame, and one more in each frame after it. */
	readonly frame: number;
	/** True while hold mode steps to its held frame, so work on a cadence draws in every frame. */
	readonly held: boolean;
	/**
	 * False in a step of hold mode whose frame the GPU never draws, and true in every other frame.
	 * Hold mode draws only the frames at the end of its hold, so work that a frame's GPU passes pay
	 * for, such as a solver's runs for the time that passed, waits for a frame that draws.
	 */
	readonly drawn: boolean;
}

/**
 * The canvas's size. The engine reads it at the start of each frame, so it stays the same
 * throughout a frame.
 *
 * @category api/sketch
 */
export interface SketchViewport {
	/** The canvas width in CSS pixels. */
	readonly width: number;
	/** The canvas height in CSS pixels. */
	readonly height: number;
	/**
	 * Device pixels per CSS pixel that the engine draws with: the display's ratio, capped by the
	 * `maxPixelRatio` quality setting. It is lower on a canvas too large for the GPU's largest
	 * texture at that ratio.
	 */
	readonly pixelRatio: number;
}

/**
 * The engine as the sketch sees it: the canvas's size, and what the device can do.
 *
 * @category api/sketch
 */
export interface SketchEngine {
	/** The canvas's size in CSS pixels, and the pixel ratio the engine draws with. */
	readonly viewport: SketchViewport;
	/** The GPU path the engine chose, and what it offers: the values of `engine.capabilities` on the page. */
	readonly capabilities: EngineCapabilities;
	/**
	 * True when the engine steps the sketch itself, as hold mode and a replay do, rather than
	 * running it live. A sketch that returns before its scene is complete waits for the scene when
	 * this is true, so a held frame or a replay shows the finished scene.
	 */
	readonly held: boolean;
	/**
	 * Resolves once the GPU has finished the engine's first frame, as `engine.firstFrame` does on
	 * the page. Start the downloads that the first frame does not need here, so they leave the
	 * network to the first frame's own files. Never await it in the setup: the first frame waits
	 * for the setup. In hold mode and a replay, it resolves once the engine has stepped the sketch
	 * to the last frame, which no later frame follows, so work that it starts never changes the
	 * frames that those modes show. It never resolves when the engine stops first.
	 *
	 * Where work named with `settleAfter(work, { beforeFirstFrame: true })` holds the first frame
	 * back, it resolves once the first frame's pipelines are built, and that frame does not show yet.
	 */
	readonly firstFrame: Promise<void>;
	/**
	 * Resolves once every texture of a residency group holds its first map on the GPU. A group is
	 * resident when no load that names it runs and none of its textures waits to upload its first
	 * map; a progressive texture's hidden full chain does not hold the wait. With `{ full: true }`
	 * it waits instead for every full chain of the group. `group` defaults to `'first-view'`, the
	 * group of every load that names none, whose textures the first frame waits for. Each call
	 * reads the group as it is then: the promise resolves at the first frame after the call where
	 * the group is resident, so a call after a new load of a group waits for that load too, as a
	 * scene that streams its content in waves needs. A group that no load has named yet waits until
	 * one does and its textures arrive. A development build warns of such a wait once no load has
	 * named its group for 30 seconds of the scene's time, counted from the first frame or from the
	 * wait when it comes later, since a misspelled name would wait for ever. The check runs at each
	 * frame after the setup returns, so never await it in the setup. It never resolves when the
	 * engine stops first, or for a scene that `engine.swapScene` replaced. The page's
	 * `engine.resident(group)` resolves only once, for the start. Throws E1226 for a name that is
	 * not a non-empty string, and in a development build E1213 for an option that it does not take.
	 */
	resident(group?: string, options?: ResidentOptions): Promise<void>;
	/**
	 * Holds the page's `engine.sceneBuilt` and `engine.settled` until `work` ends. When `work`
	 * rejects, both reject with E1448, whose message carries the work's own, and `onSketchError`
	 * receives the failure once: at once, or when the setup ends for work that fails during the
	 * setup. The engine keeps drawing. Work that the scene can do without
	 * catches its own rejection, and then nothing is reported. Hold mode stops at a failure. Name the
	 * work that the engine cannot see on its own, such as plants that the sketch grows over many
	 * frames, a later group that it loads after the first frame, or a `scene.warmUp()` of objects
	 * that show later. Call it in the setup, or before the work's own first wait, so the scene
	 * never settles in the gap before it. Work named after the scene has settled does not reopen
	 * it, and its failure reaches `onSketchError` alone. A swap ends the holds of the scene that it
	 * replaces, so the new scene names its own work. Work that rejects after `destroy()` began, or
	 * after a swap replaced its scene, reports nothing. A setup that fails, such as one that awaits
	 * the work, reports only its own error.
	 *
	 * A failure of work named before the scene settled also gives the calibration of a first run no
	 * result, and the next start tries again, unless that calibration has already switched the
	 * preset. A calibration that measures holds the rejection of `engine.settled`
	 * until it ends. One that still waits for the scene to settle stops at the failure, with no
	 * result.
	 *
	 * With `{ beforeFirstFrame: true }`, the work also holds the first frame back where the browser's
	 * pipeline builds stall the frames, as Safari's do on a first visit (`SettleOptions`). Throws
	 * E1213 in a development build for an option that it does not take.
	 */
	settleAfter(work: PromiseLike<unknown>, options?: SettleOptions): void;
	/**
	 * Calls `handler` with `'lost'` as soon as the sketch's thread learns that the GPU went away,
	 * and with `'ready'` once the GPU has finished the first frame after it, as
	 * `engine.onGpuChange` does on the page. `onUpdate` waits with the frames, and the first step
	 * after the wait counts a quarter of a second at most, so a game needs no pause of its own. Use
	 * `'lost'` to save and to stop the sound. Do not wait for `'ready'`: it never comes when the
	 * GPU is gone for good, which only the page hears. Messages, timers and loads go on, and
	 * changes to the scene show in the next frame. A handler added while the GPU is away hears
	 * `'lost'` soon after this call. A handler that throws reports through the page's
	 * `onSketchError`, and the engine goes on. In hold mode and a replay no handler runs. Returns a
	 * function that removes the handler.
	 */
	onGpuChange(handler: (state: GpuState) => void): () => void;
}

/**
 * The options of `ctx.engine.settleAfter(work, options)`.
 *
 * @category api/sketch
 */
export interface SettleOptions {
	/**
	 * True to hold the first frame back for the work and the pipeline builds that it starts, where
	 * the browser's builds stall the frames. A probe while the first frame waits for its pipelines
	 * finds such a stall, as an earlier start's note does. The sketch's `engine.firstFrame` then
	 * resolves once the first frame's pipelines are built, and that frame does not show yet, so work
	 * that waits for it, such as later downloads, starts behind the page's loading screen. The first
	 * frame shows once no such work runs and, for a short quiet time, no pipeline builds, so a load
	 * that creates pipelines just after the last build ended is still held. It shows 45 seconds after
	 * the first frame's pipelines are built whatever still runs. Mark the work whose builds would
	 * freeze play on a phone, such as models that join after the first frame. While a mark holds the
	 * first frame where builds stall, the engine also starts downloading its glTF loader, its KTX2
	 * transcoder and the sketch's custom materials, so models that load after the first frame find
	 * them. The transcoder compiles once the first frame's pipelines are built. A mark counts while
	 * the first frame is held, after the sketch's `engine.firstFrame` resolved too, and a new setup
	 * of `engine.swapScene` starts with no mark. A development build warns of a mark made once the
	 * first frame has shown. Elsewhere, and for work that does not set it, the first frame shows as
	 * soon as its pipelines are built.
	 */
	beforeFirstFrame?: boolean;
}

/**
 * The options of a wait for a residency group, `engine.resident(group, options)` on the page and
 * in the sketch.
 *
 * @category api/sketch
 */
export interface ResidentOptions {
	/**
	 * True to wait for the group's full chains, so no texture of the group still draws a reduced
	 * first map. The default waits for the first maps alone, which the first frame draws.
	 */
	full?: boolean;
}

/**
 * The user's display preferences, which the page reads from the system and passes on.
 *
 * @category api/sketch
 */
export interface SketchPreferences {
	/**
	 * True when the user asks for less motion: the `prefers-reduced-motion` setting. Bring motion
	 * that only decorates to rest, such as an idle spin, camera sway or drifting particles. Keep
	 * motion the user controls, and motion that carries meaning, and prefer cuts to long camera
	 * flights. In hold mode it is always false, so a held frame is the same on every machine.
	 */
	readonly reducedMotion: boolean;
	/**
	 * Calls `handler` at the start of the first frame after a preference changes. Returns a
	 * function that removes the handler.
	 */
	onChange(handler: () => void): () => void;
}

/**
 * What the engine passes to a sketch's setup function. `Data` is the type of the start data that
 * the page passes, which `defineSketch<Data>` names.
 *
 * @category api/sketch
 */
export interface SketchContext<Data = unknown> {
	/**
	 * The start data that the page passed as `createEngine`'s `sketchData`, or undefined when it
	 * passed none. It is there from the start of the setup, before the first frame, also in hold
	 * mode. The sketch gets its own copy, so a change to it reaches neither the page nor a replay.
	 * A replay gives the data that the recording keeps.
	 */
	readonly data: Data | undefined;
	/** Objects, cameras, lights and instance batches. */
	scene: Scene;
	/**
	 * Material factories. A material belongs to the setup that made it: `engine.swapScene` frees
	 * every material that an earlier setup made, and the new setup makes its own.
	 */
	materials: Materials;
	/**
	 * Mesh generators. A mesh belongs to the setup that made it: `engine.swapScene` frees every
	 * mesh that an earlier setup made, and the new setup makes its own.
	 */
	geometry: Geometry;
	/**
	 * Textures from decoded images and from data. A texture belongs to the setup that made it:
	 * `engine.swapScene` frees every texture that an earlier setup made, and the new setup makes its
	 * own.
	 */
	textures: Textures;
	/**
	 * Loading of textures and files, with the bytes of their downloads for loading screens. A
	 * texture or model that a load returns belongs to the setup that loaded it: `engine.swapScene`
	 * frees it, and the new setup loads its own. The cache outlives the setup.
	 */
	assets: Assets;
	/** Pointer, touch, keyboard and gamepad input, which the page forwards to the sketch. */
	input: Input;
	/** Post-processing: the tone mapping and the exposure of the scene's color. */
	post: Post;
	/** The sketch's own render passes, such as a camera that draws into a texture. */
	render: Render;
	/** HTML labels that follow scene objects, which the page binds with `engine.labels.bind`. */
	ui: Ui;
	/** The quality preset that the engine runs, its settings, and a notice when they change. */
	quality: Quality;
	/** Sketch time, the frame's step and the frame number. */
	time: SketchTime;
	/** The canvas's size, and what the device can do. */
	engine: SketchEngine;
	/** What the user's system asks of every page, and a notice when that changes. */
	preferences: SketchPreferences;
	/**
	 * Messages between the sketch and the page. `onMessage` returns a function that removes the
	 * handler.
	 */
	page: {
		post(type: string, data?: unknown, transfer?: Transferable[]): void;
		onMessage(handler: (type: string, data: unknown) => void): () => void;
	};
	/**
	 * Debug drawing: lines, boxes, spheres, arrows, axes, grids, camera frustums and lights, drawn
	 * for one frame. Only development builds draw them.
	 */
	debug: Debug;
}

/**
 * A sketch's setup function. The engine calls it once, in the sketch worker, and it returns the sketch's
 * callbacks, directly or through a promise.
 *
 * @category api/sketch
 */
export type SketchSetup<Data = unknown> = (
	context: SketchContext<Data>,
) => SketchCallbacks | undefined | Promise<SketchCallbacks | undefined>;

/**
 * Options for `defineSketch`.
 *
 * @category api/sketch
 */
export interface SketchOptions {
	/** Fixed steps per second of sketch time, the rate of `onFixedUpdate`. The default is 60. */
	fixedRate?: number;
	/** The most fixed steps that one frame runs, after a slow frame. The default is 8. */
	maxFixedSteps?: number;
	/**
	 * False keeps the governor out of its lowest quality tier, whose cuts reach the scene's
	 * settings. A scene whose sketch thread limits its frames gains nothing from the tier's smaller
	 * render: the cut cannot make the sketch work cheaper, and the smaller picture is a loss. The
	 * default is true, and the page's `?tier=off` switch keeps the tier out too. After the GPU was
	 * lost with no picture finished or held, the engine draws in the tier all the same, as the next
	 * loss would end the game.
	 */
	lowestTier?: boolean;
	/**
	 * True when the sketch starts the calibration of a first run itself, with
	 * `ctx.quality.calibrate()`. A game that opens with a menu sets it: the engine would otherwise
	 * measure the menu, which is lighter than play. It has no effect on a page that fixes the
	 * preset. The default is false.
	 */
	calibrateOnCall?: boolean;
	/**
	 * Where loads keep data that the engine and the sketch make from their inputs, such as
	 * transcoded KTX2 textures and the namespaces that `assets.cache` gives. A store of your own
	 * keeps that data in a place of your choosing, and `false` keeps none. Without this option, the
	 * engine keeps the data in the origin private file system. The store's calls run in the
	 * sketch's thread, so create it in the sketch module with `indexedDbCache` from
	 * `@null3d/engine/cache`, or with your own implementation. The page's `?derived-cache=off`
	 * switch keeps none, whatever this option says.
	 */
	cache?: CacheStore | false;
	/**
	 * The files that the setup loads, as addresses that resolve against the page's address, as the
	 * loading calls' do. A live start begins to download them as soon as the sketch's module has
	 * loaded, often while the engine's core still downloads. The setup's loads then take the bytes
	 * that arrived or are on their way, with no second download. List the files in the order that
	 * the setup needs them. Two download at a time, so the engine's own start files keep free
	 * connections. A load of a later file moves it to the front, and up to four listed files
	 * download while loads wait for them. Name only files that the first frame waits for, and start
	 * the others when `engine.firstFrame` resolves. A file that no load takes costs its download,
	 * and its bytes stay in memory until the engine stops. Hold mode, a replay and a recording
	 * download each file at its load, as without the list.
	 */
	downloads?: readonly (string | URL)[];
	/**
	 * False turns off the warning of a development build for a load whose download starts only
	 * after another load's file has arrived, during the setup. Turn it off when each address comes
	 * from the contents of the file before it. The default is true.
	 */
	serialLoadWarning?: boolean;
	/**
	 * What the scene's lighting check does with a visible mesh that draws black, because no light
	 * path reaches it (W1446), and with one whose light map reads a second set of texture
	 * coordinates that the mesh lacks (W1443). The check runs when the setup ends, and before the
	 * next frame after a change to a mesh, a material, a light, a camera, a probe or the
	 * environment, so a frame with no change pays nothing. `'warn'`, the default, warns once for
	 * each mesh and cause in a development build, and checks nothing in a release build. `'error'`
	 * fails with E1439 in every build: a fault when the setup ends fails the start, and a later one
	 * reaches `onSketchError`. `'off'` checks nothing. Any other value fails with E1214.
	 * `scene.lightingReport()` lists every mesh's light paths in every build.
	 */
	lightingCheck?: LightingCheck;
}

const SKETCH_MARKER = Symbol.for('null3d.sketch');

/**
 * A sketch, as `defineSketch` returns it.
 *
 * @category api/sketch
 */
export interface SketchDefinition<Data = unknown> {
	readonly [SKETCH_MARKER]: true;
	/** The setup function passed to `defineSketch`. */
	readonly setup: SketchSetup<Data>;
	/** The options passed to `defineSketch`. */
	readonly options: SketchOptions;
}

/**
 * Declares a sketch. In null3D, a 3D scene is called a sketch: a module that builds the scene and
 * updates it every frame, in the sketch worker. The module must export the result as its default
 * export. `options` sets the rate of the fixed steps. `Data` types the start data that the setup
 * reads as `ctx.data`, such as `defineSketch<{ stop: string }>(...)`.
 *
 * @category api/sketch
 */
export function defineSketch<Data = unknown>(
	setup: SketchSetup<Data>,
	options: SketchOptions = {},
): SketchDefinition<Data> {
	return { [SKETCH_MARKER]: true, setup, options };
}

function isSketchDefinition(value: unknown): value is SketchDefinition {
	return (
		typeof value === 'object' &&
		value !== null &&
		(value as Record<symbol, unknown>)[SKETCH_MARKER] === true
	);
}

/** The directives that can block a module's download. */
const SCRIPT_DIRECTIVES = /^(script-src|worker-src|default-src)/;

/** The query parameter that gives a sketch module a fresh address for its second import. */
const RETRY_PARAM = 'null3d-retry';

/** Imports the module at an address. */
type ModuleImport = (url: string) => Promise<{ default?: unknown }>;

const importModule: ModuleImport = (url) => import(/* @vite-ignore */ url);

/** How `loadSketch` reports and makes its imports. */
export interface SketchLoadOptions {
	/** Notes a step of the load in the thread's start trail, such as a second import. */
	step?: (text: string) => void;
	/** Imports a module. Tests give a stub. */
	importModule?: ModuleImport;
	/** How long the loader waits before the second import, in ms. */
	retryWaitMs?: number;
}

/**
 * Imports a sketch module and returns its sketch. A module that the page's policy blocks, or one
 * of its imports from the same origin, fails with E1422. A module that does not load is imported
 * once more after a short wait, and the console and `step` note the second import. When both
 * imports fail, the load fails with E1410 and the first failure's reason, unless the module's code
 * threw an engine error, which keeps its code. A module that exports no sketch fails with E1401.
 */
export async function loadSketch(
	url: string,
	options: SketchLoadOptions = {},
): Promise<SketchDefinition> {
	const load = options.importModule ?? importModule;
	let module: { default?: unknown };
	watchPolicy();
	try {
		module = await load(url);
	} catch (e) {
		if (e instanceof EngineError) throw e;
		const violation = await violationFor(new URL(url, globalThis.location?.href));
		if (violation && SCRIPT_DIRECTIVES.test(violation.directive))
			throw new EngineError(
				'E1422',
				`the page's Content-Security-Policy blocks the sketch module ${url}: its ${violation.directive} does not allow ${violation.blocked}.`,
			);
		module = await importAgain(url, e, load, options);
	}
	if (!isSketchDefinition(module.default))
		throw new EngineError('E1401', `${url} must export default defineSketch(...).`);
	return module.default;
}

/**
 * Imports a sketch module whose first import failed with `first`, once more after a short wait.
 * Every browser keeps a module whose code threw or did not parse, and rethrows the same error at
 * once, so such a module fails with E1410 without a second download. Firefox and Safari download a
 * module that did not download again at the same address. Chrome keeps the failed download and
 * fails again at once with a new error, so the loader then imports the module at an address with
 * a query of its own. Only http and https addresses take a query. So in Firefox and Safari, a
 * module that fails both downloads is asked for a third time.
 */
async function importAgain(
	url: string,
	first: unknown,
	load: ModuleImport,
	{ step, retryWaitMs = IMPORT_RETRY_WAIT_MS }: SketchLoadOptions,
): Promise<{ default?: unknown }> {
	const reason = reasonOf(first);
	const failed = (e: unknown) =>
		e instanceof EngineError
			? e
			: new EngineError('E1410', `the sketch module ${url} did not load: ${reason}.`);
	const note = (text: string) => {
		console.warn(`null3D: ${text}`);
		step?.(text);
	};
	note(`the sketch module ${url} did not load (${reason}), so the engine imports it once more`);
	await new Promise((resolve) => setTimeout(resolve, retryWaitMs));
	try {
		return await load(url);
	} catch (second) {
		const address = new URL(url, globalThis.location?.href);
		if (second === first || second instanceof EngineError || !/^https?:$/.test(address.protocol))
			throw failed(second);
		address.searchParams.set(RETRY_PARAM, '1');
		note(`the second import failed too, so the engine imports ${address.href}`);
		try {
			return await load(address.href);
		} catch (third) {
			throw failed(third);
		}
	}
}
