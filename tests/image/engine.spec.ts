import {
	type ConsoleMessage,
	expect,
	type Page,
	type Response,
	type Route,
	test,
} from '@playwright/test';
import {
	SHADER_FEATURES,
	type ShaderFeature,
} from '../../packages/engine/src/generated/shader-features.ts';
import { LEFT_OUT_PARTS } from '../../packages/engine/src/shared/left-out.ts';
import { ISOLATION_HEADERS } from '../../packages/vite-plugin/src/index.ts';
import { FIRST_USE_FILES, isFirstUseShaderPart, LATER_PARTS } from '../../tools/lib/size-report.ts';
import { ALONE } from '../lib/alone.ts';
import {
	ENGINE_MODES,
	type EngineChecks,
	type EngineMode,
	type EngineResult,
	engineProblems,
	THREADED_MODES,
} from '../lib/engine-checks.ts';
import { gltfDownloads, recordRequests } from '../lib/gltf-loader-files.ts';
import { modeCells, SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';
import { endRoutes, routeUntilEnded } from '../lib/routes.ts';
import { failureText, type ItemResult } from '../lib/runs.ts';
import { restoreWaitAsync, withoutWaitAsync } from '../lib/without-wait-async.ts';

test.describe.configure({ mode: 'parallel' });

/**
 * Serves every response to the page without the headers that make it cross-origin isolated, as a
 * host that cannot set them does.
 */
async function withoutIsolation(page: Page): Promise<void> {
	await routeUntilEnded(page, '**/*', async (route) => {
		const response = await route.fetch();
		const headers = response.headers();
		for (const name of Object.keys(ISOLATION_HEADERS)) delete headers[name.toLowerCase()];
		await route.fulfill({ response, headers });
	});
}

/** The worker probe's script, in development and in a production build. */
const PROBE_WORKER = /\/probe-worker[^/]*\.(js|ts)(\?|$)/;

/** The job workers' script, which every job worker loads. */
const JOB_WORKER = /\/job-worker[^/]*\.(js|ts)(\?|$)/;

/**
 * Serves `body` in place of the worker probe's script. The response keeps the server's headers,
 * whose cross-origin isolation headers an isolated page needs to start a worker at all.
 */
async function replaceProbe(route: Route, body: string): Promise<void> {
	const response = await route.fetch();
	await route.fulfill({ response, contentType: 'text/javascript', body });
}

/**
 * Serves the worker probe as a worker that can draw with neither GPU path, as in a browser without
 * a GPU context for an offscreen canvas in a worker.
 */
async function workersCannotDraw(page: Page): Promise<void> {
	await routeUntilEnded(page.context(), PROBE_WORKER, (route) =>
		replaceProbe(
			route,
			'postMessage({ requestAnimationFrame: true, offscreenWebGL2: false, offscreenWebGPU: false });',
		),
	);
}

/**
 * Serves the worker probe as a worker that says it has loaded and then never answers, as a stalled
 * GPU call does, for the first `stalls` probe workers. Later ones get the real probe.
 */
async function probeStalls(page: Page, stalls: number): Promise<{ served: number }> {
	const counts = { served: 0 };
	await routeUntilEnded(page.context(), PROBE_WORKER, (route) => {
		if (counts.served++ >= stalls) return route.fallback();
		return replaceProbe(route, "postMessage('loaded');");
	});
	return counts;
}

/**
 * The engine checks without their frame-rate checks, for the tests whose job is not the pace of the
 * frame loop. The engine must still run after its start, at whatever rate the machine draws. A busy
 * runner can slow every frame of a short measurement, which says nothing about what these tests
 * check. The tests that run each thread mode check the pace, and so do those that wake the threads
 * with messages. On a software GPU no test checks it, as the GPU sets the pace there.
 */
const notPacing: EngineChecks = { pacing: false };

/**
 * The fewest frames that the tests without Atomics.waitAsync count after the pause, to show that
 * its end woke the threads. The page counts until they come, however slowly the GPU draws them.
 */
const RESUMED_FRAMES = 11;

const singleThreaded = ENGINE_MODES.find((mode) => mode.build === 'single');
if (!singleThreaded) throw new Error('no single-threaded engine mode');
const drawingOnPage = ENGINE_MODES.find(({ name }) => name === 'drawing on the main thread');
if (!drawingOnPage) throw new Error('no mode that draws on the main thread');

/** The scripts of the workers that the engine starts first. */
const START_WORKERS = {
	probe: PROBE_WORKER,
	sketch: /\/sketch-worker[^/]*\.(js|ts)(\?|$)/,
	render: /\/render-worker[^/]*\.(js|ts)(\?|$)/,
} as const;

/** How long the server holds a worker's second copy, in ms: longer than a fast line ever takes. */
const COPY_HELD_MS = 15_000;

// On a slow line the engine core's download can take all the bytes, so that the browser gives up on a
// worker's script, and the second copy of it takes long too. The start waits for that copy, and the
// worker then draws: the page must neither fail nor draw on its own thread for the whole session.
const pipelined = THREADED_MODES[0] as EngineMode;
for (const [role, script] of Object.entries(START_WORKERS)) {
	test(`a start waits for the slow second copy of the ${role} worker, and a worker draws`, async ({
		page,
	}) => {
		let asked = 0;
		await routeUntilEnded(page.context(), script, async (route) => {
			if (asked++ === 0) return route.abort('timedout');
			await new Promise((resolve) => setTimeout(resolve, COPY_HELD_MS));
			await route.fallback();
		});
		await page.goto(`engine.html?gpu=webgl2&seconds=1&${pipelined.query}`);
		const result = await pageResult<EngineResult & { error?: string }>(page, 60_000);
		expect(result.error).toBeUndefined();
		expect(engineProblems(result, pipelined, 'webgl2', notPacing)).toEqual([]);
		expect(asked).toBeGreaterThan(1);
	});
}

// A worker fails to start when a file that its script imports does not load, as it does when the
// script itself does not. The probe worker gets a copy after both.
test('a start gives the probe worker a copy when a file that its script imports does not load', async ({
	page,
}) => {
	let asked = 0;
	await routeUntilEnded(page.context(), /\/lost-import\.js/, (route) => route.abort('timedout'));
	await routeUntilEnded(page.context(), PROBE_WORKER, (route) =>
		asked++ === 0 ? replaceProbe(route, "import './lost-import.js';") : route.fallback(),
	);
	await page.goto(`engine.html?gpu=webgl2&seconds=1&${pipelined.query}`);
	const result = await pageResult<EngineResult & { error?: string }>(page, 60_000);
	expect(result.error).toBeUndefined();
	expect(engineProblems(result, pipelined, 'webgl2', notPacing)).toEqual([]);
	expect(asked).toBeGreaterThan(1);
});

// A page gets the shared memory maximum that its memory option asks for, and the ?memory= switch
// wins over the option. The single-threaded build's memory is not shared, so it has none.
for (const mode of ENGINE_MODES) {
	test(`the engine's shared memory has the maximum that the page asks for, ${mode.name}`, async ({
		page,
	}) => {
		const maxima: (number[] | undefined)[] = [];
		for (const query of ['memory-option=2048', 'memory-option=2048&memory=512']) {
			await page.goto(`engine.html?gpu=webgl2&seconds=1&${query}&${mode.query}`);
			const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
			expect(result.error).toBeUndefined();
			expect(engineProblems(result, mode, 'webgl2', notPacing)).toEqual([]);
			maxima.push(result.sharedMemoryMiB);
		}
		expect(maxima).toEqual(mode.build === 'threaded' ? [[2048], [512]] : [[], []]);
	});
}

// The page starts the downloads that its start needs while the core downloads, and does not wait
// until the core is ready. With worker threads it starts the workers, which load the core's loader
// at once, and the sketch worker imports the live sketch's module as soon as its script runs. Where
// the page runs the sketch, in single-threaded mode and with the sketch on the main thread, it loads
// the core's loader and the sketch module itself. Wherever the page draws, it loads the renderer
// too.
for (const mode of ENGINE_MODES) {
	test(`the page starts its downloads before the core is ready, ${mode.name}`, async ({ page }) => {
		await page.goto(`engine.html?gpu=webgl2&seconds=1&downloads&${mode.query}`);
		const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
		expect(result.error).toBeUndefined();
		expect(engineProblems(result, mode, 'webgl2', notPacing)).toEqual([]);
		const trail = result.trail ?? [];
		const step = (name: string) => trail.findIndex((line) => line.endsWith(` ms ${name}`));
		const core = step('core');
		expect(core).toBeGreaterThan(0);
		// Each step's time is whole milliseconds since the page started, as resource timing counts.
		const coreAt = Number.parseInt(trail[core] as string, 10);
		const files: Record<string, RegExp> = {};
		// A sketch worker imports a live sketch's module itself, as soon as its script runs, and never
		// waits for its own core first. Its script can run after the core has arrived, as on a local
		// dev server, whose core takes milliseconds and whose worker script is many files.
		if (mode.sketchThread === 'worker') {
			const imported = step('null3d-sketch: progress (sketch import started)');
			expect(imported, 'the sketch module').toBeGreaterThanOrEqual(0);
			expect(imported, 'the sketch module').toBeLessThan(
				step('null3d-sketch: progress (core started)'),
			);
		} else files['the sketch module'] = /\/empty-sketch[^/]*\.[jt]s$/;
		// The loader is null3d.js, or null3d-<hash>.js once bundled, where the hash may hold any of
		// the characters of URL-safe base64, the underscore among them.
		if (mode.sketchThread === 'main') files["the core's loader"] = /\/null3d(-[\w-]+)?\.js$/;
		if (mode.renderThread === 'main') files['the renderer'] = /\/draw(-[^/]*)?\.[jt]s$/;
		for (const [what, file] of Object.entries(files)) {
			const asked = result.downloads?.find(({ name }) => file.test(name))?.startTime;
			expect(asked, what).toBeLessThan(coreAt);
		}
		if (mode.build === 'single') return;
		// Job workers start only as the work asks for them, which an empty sketch never does.
		expect(step('null3d-job-0: started')).toBe(-1);
		const workers: string[] = [];
		if (mode.sketchThread === 'worker') workers.push('null3d-sketch');
		if (mode.renderThread === 'render-worker') workers.push('null3d-render');
		for (const worker of workers) {
			expect(step(`${worker}: started`), worker).toBeGreaterThanOrEqual(0);
			expect(step(`${worker}: started`), worker).toBeLessThan(core);
		}
	});
}

/** The core, on the dev server and in a production build. */
const CORE_FILE = /\/null3d_bg(-[\w-]+)?\.wasm(\?|$)/;
/** A device's shader file of either GPU path, on the dev server and in a production build. */
const SHADER_FILE = /\/shaders-(glsl|wgsl)[^/]*\.[jt]s(\?|$)/;
/** The longest time that a test holds the core's download back. */
const CORE_HOLD_MS = 10_000;

/**
 * Holds the core's download back until any thread asks for a device's shader file, or for at most
 * `CORE_HOLD_MS`. Returns the order of the two events, each named once: `shaders` when a thread
 * asks for the shader file, and `core` when the core's download goes on.
 */
async function holdCoreForShaders(page: Page): Promise<string[]> {
	const order: string[] = [];
	const note = (event: string) => {
		if (!order.includes(event)) order.push(event);
	};
	let shadersAsked: () => void = () => undefined;
	const asked = new Promise<void>((resolve) => {
		shadersAsked = resolve;
	});
	page.context().on('request', (request) => {
		if (!SHADER_FILE.test(request.url())) return;
		note('shaders');
		shadersAsked();
	});
	await routeUntilEnded(page.context(), CORE_FILE, async (route) => {
		await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, CORE_HOLD_MS))]);
		note('core');
		await route.continue();
	});
	return order;
}

// The thread that draws asks for the device's shader file as soon as the probe has chosen the GPU
// path and the device's fixed bits, so the file downloads with the core. The test holds the core
// back until a thread asks for the file. A start that asks for it only after the core would wait
// for the hold's limit, and see the file's request after the core's. This holds in every thread
// mode, and where the page draws because a worker cannot.
for (const { gpu, mode } of modeCells({ compat: false }))
	test(`the thread that draws asks for its shaders while the core downloads, ${mode.name} on ${gpu}`, async ({
		page,
	}) => {
		const order = await holdCoreForShaders(page);
		await page.goto(`engine.html?gpu=${gpu}&seconds=1&${mode.query}`);
		const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
		endRoutes(page);
		expect(result.error).toBeUndefined();
		expect(engineProblems(result, mode, gpu, notPacing)).toEqual([]);
		expect(order).toEqual(['shaders', 'core']);
	});
for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`the page asks for its shaders while the core downloads where a worker cannot draw, on ${gpu}`, async ({
		page,
	}) => {
		await workersCannotDraw(page);
		const order = await holdCoreForShaders(page);
		await page.goto(`engine.html?gpu=${gpu}&seconds=1`);
		const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
		endRoutes(page);
		expect(result.error).toBeUndefined();
		expect(engineProblems(result, drawingOnPage, gpu, notPacing)).toEqual([]);
		expect(order).toEqual(['shaders', 'core']);
	});
}

/** The early script that the Vite plugin adds to each built page whose scripts load the core. */
const EARLY_SCRIPT = /\/early-core-[\w-]{8}\.js(\?|$)/;
/** A script of a production build. */
const BUILT_SCRIPT = /\/assets\/[^/]+\.js(\?|$)/;

// In a production build, the early script starts the core's download before the page's own scripts
// have arrived, and the engine compiles that download, so the core downloads once. The test holds
// every other script back until the core's request goes out. A core that waits for the page's
// scripts would wait for the hold's limit, and see its request after theirs. An early script that
// picked the other build than the engine does would make the engine download a second core.
for (const { gpu, mode } of modeCells({ compat: false }))
	test(`the early script starts the core's download before the page's scripts arrive, ${mode.name} on ${gpu}`, async ({
		page,
	}, testInfo) => {
		test.skip(
			testInfo.project.name !== 'production build',
			'only a production build has the early script',
		);
		const order: string[] = [];
		const cores: string[] = [];
		let coreAsked: () => void = () => undefined;
		const asked = new Promise<void>((resolve) => {
			coreAsked = resolve;
		});
		page.context().on('request', (request) => {
			if (!CORE_FILE.test(request.url())) return;
			cores.push(new URL(request.url()).pathname);
			if (!order.includes('core')) order.push('core');
			coreAsked();
		});
		await routeUntilEnded(page.context(), BUILT_SCRIPT, async (route) => {
			if (!EARLY_SCRIPT.test(route.request().url())) {
				await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, CORE_HOLD_MS))]);
				if (!order.includes('scripts')) order.push('scripts');
			}
			await route.continue();
		});
		await page.goto(`engine.html?gpu=${gpu}&seconds=1&${mode.query}`);
		const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
		endRoutes(page);
		expect(result.error).toBeUndefined();
		expect(engineProblems(result, mode, gpu, notPacing)).toEqual([]);
		expect(order).toEqual(['core', 'scripts']);
		expect(cores).toEqual([expect.stringContaining(`null3d_bg-${gpu}`)]);
	});

// The core downloads before the probe has answered, on the GPU path that the browser's adapter
// promises. Here the browser gives no adapter until the probe asks, so the page expects WebGL2 and
// then draws with WebGPU. The start must stop the first download and run the WebGPU core.
for (const mode of ENGINE_MODES)
	test(`a start that turns to the other GPU path loads that path's core, ${mode.name}`, async ({
		page,
	}, testInfo) => {
		// The early script of a production build asks for an adapter before the page's scripts do.
		const refusals = testInfo.project.name === 'production build' ? 2 : 1;
		await page.addInitScript((refused) => {
			type Gpu = { requestAdapter(options?: unknown): Promise<unknown> };
			const { gpu } = navigator as unknown as { gpu: Gpu };
			const ask = gpu.requestAdapter.bind(gpu);
			let asked = 0;
			gpu.requestAdapter = async (options) => (asked++ < refused ? null : ask(options));
		}, refusals);
		const cores: string[] = [];
		page.context().on('request', (request) => {
			const core = /null3d_bg-(webgpu|webgl2)/.exec(request.url())?.[1];
			if (core) cores.push(core);
		});
		await page.goto(`engine.html?gpu=auto&seconds=1&${mode.query}`);
		const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
		expect(result.error).toBeUndefined();
		expect(engineProblems(result, mode, 'webgpu', notPacing)).toEqual([]);
		expect(cores).toEqual(['webgl2', 'webgpu']);
	});

/** The text as a regular expression that matches it alone. */
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The address of a part's module on the dev server, and of its file with a hash in a build. A part
 * whose module the start also holds has no file of its own on the dev server, since the page
 * downloads the start's copy, so `builtOnly` asks for its built file alone: that file belongs to
 * the thread that loads it on demand, and a page that fetches it at its start has loaded code early.
 */
function partPatterns(modules: readonly string[], { builtOnly = false } = {}): RegExp[] {
	return [...new Set(modules)].map((module) => {
		const stem = (module.split('/').at(-1) as string).replace(/\.ts$/, '');
		const built = `/${escaped(stem)}-[\\w-]{8}\\.js$`;
		return builtOnly ? new RegExp(built) : new RegExp(`/${escaped(module)}$|${built}`);
	});
}

/**
 * The modules of the calibration of a first run: its rounds, its rules, the builds ahead of the
 * other presets, its store and its card. A page that leaves the preset to the engine calibrates at
 * its first run on every device, so a cold start of such a page loads them. The check that
 * calibrates again after lasting headroom loads only at a later start, so a cold start that
 * fetches it has loaded code early.
 */
const CALIBRATION_MODULES: readonly string[] = [
	'sketch/calibration.ts',
	'quality/check.ts',
	'sketch/builds-ahead.ts',
	'page/calibration-store.ts',
	'page/calibration-screen.ts',
];

/**
 * The address of each calibration module on the dev server, and of each built file that holds it.
 * A build names a file after the module that a thread loads, which can hold others: the page's
 * store of the result ships in the file of the first run's code. The size report names each such
 * file after its thread and that module, so its name less the thread is the built file's.
 */
const CALIBRATION_PATTERNS: readonly RegExp[] = CALIBRATION_MODULES.map((module) => {
	const stems = new Set(
		LATER_PARTS.filter((part) => part.module === module).map(({ name }) =>
			name.replace(/^(page|sketch-worker|render-worker|task-worker)-/, '').replace(/\.js$/, ''),
		),
	);
	if (stems.size === 0) stems.add((module.split('/').at(-1) as string).replace(/\.ts$/, ''));
	const built = [...stems].map((stem) => `/${escaped(stem)}-[\\w-]{8}\\.js$`);
	return new RegExp([`/${escaped(module)}$`, ...built].join('|'));
});

/**
 * The address of each file that loads only when a sketch first uses its feature, on the dev server
 * and in a production build, which names a file after its module and adds a hash. The size report
 * lists these files apart from the start, and the WebAssembly modules that load on first use with
 * them.
 */
const FIRST_USE_PARTS = LATER_PARTS.filter(
	({ afterFirstFrame, onFirstCall, module }) =>
		!afterFirstFrame && !onFirstCall && !CALIBRATION_MODULES.includes(module),
);
const FIRST_USE_PATTERNS: readonly RegExp[] = [
	...partPatterns(
		FIRST_USE_PARTS.filter(({ alsoInStart }) => !alsoInStart).map(({ module }) => module),
	),
	...partPatterns(
		FIRST_USE_PARTS.filter(({ alsoInStart }) => alsoInStart).map(({ module }) => module),
		{ builtOnly: true },
	),
	...FIRST_USE_FILES.map((file) => {
		const dot = file.lastIndexOf('.');
		return new RegExp(`/${escaped(file.slice(0, dot))}(-[\\w-]{8})?${escaped(file.slice(dot))}$`);
	}),
];

/**
 * True for the address of a shader build's device module of a feature that loads on first use: the
 * module itself on the dev server, and its file with a hash in a production build.
 */
function isFirstUseShaderFile(path: string): boolean {
	const name = path.split('/').at(-1) as string;
	const stem = /^(shaders-[a-z0-9-]+)(-[\w-]{8})?\.js$/.exec(name)?.[1];
	return stem !== undefined && isFirstUseShaderPart(`${stem}.js`);
}

/** The address of the parts that load at the first call that reads them, not with a feature. */
const FIRST_CALL_PATTERNS: readonly RegExp[] = partPatterns(
	LATER_PARTS.filter(({ onFirstCall }) => onFirstCall).map(({ module }) => module),
);

/** The address of the first-call parts that a development build loads before its first frame. */
const DEVELOPMENT_START_PATTERNS: readonly RegExp[] = partPatterns(
	LATER_PARTS.filter(({ developmentStart }) => developmentStart).map(({ module }) => module),
);

/** The address of the frame figures that `measure()` reads. */
const FRAME_FIGURES = partPatterns(['page/frame-stats.ts']);

/**
 * The start files that a page's HTML names: its scripts, and the modules that it preloads for them.
 * These are the files that every page downloads before its first frame.
 */
async function pageStartFiles(response: Response | null): Promise<Set<string>> {
	const paths = new Set<string>();
	if (!response) return paths;
	const url = response.url();
	const html = await response.text();
	for (const script of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi))
		paths.add(new URL(script[1] as string, url).pathname);
	for (const link of html.matchAll(/<link\b[^>]*>/gi)) {
		if (!/\brel="modulepreload"/i.test(link[0])) continue;
		const href = /\bhref="([^"]+)"/i.exec(link[0]);
		if (href) paths.add(new URL(href[1] as string, url).pathname);
	}
	return paths;
}

/**
 * The built files of the first-use parts that the start also holds. A page downloads a part's start
 * copy in one of its start files, so that file's request is not a first-use download. The part's
 * other copy belongs to a thread that loads it on demand, and is no start file.
 */
const START_PARTS: readonly RegExp[] = partPatterns(
	FIRST_USE_PARTS.filter(({ alsoInStart }) => alsoInStart).map(({ module }) => module),
	{ builtOnly: true },
);

/** The address of the hidden draws, which a first start on WebGL2 loads and no start on WebGPU. */
const WARM_DRAWS = partPatterns(['gpu/webgl2/warm-draws.ts']);

// A page that uses no feature that loads on first use downloads none of their files, on either GPU
// path and in every thread mode: neither their code nor their shader builds. Nor does it download
// the renderers of the GPU path that it does not draw with, nor on WebGPU the hidden draws of WebGL2,
// which the size report counts in each WebGL2 start. The engine test page uses no such
// feature, and the startup benchmark times it. It leaves the preset to the engine, so its cold start
// calibrates and loads the calibration's files. Its measurement then reads the frame figures, which
// come in a file of their own.
for (const { gpu, mode } of modeCells({ compat: false }))
	test(`a page that uses no feature that loads on first use downloads none of their files, ${mode.name} on ${gpu}`, async ({
		page,
	}) => {
		const requests: string[] = [];
		page.context().on('request', (request) => requests.push(new URL(request.url()).pathname));
		const response = await page.goto(`engine.html?gpu=${gpu}&seconds=1&${mode.query}`);
		const start = await pageStartFiles(response);
		const isStartCopy = (path: string) =>
			start.has(path) && START_PARTS.some((file) => file.test(path));
		const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
		expect(result.error).toBeUndefined();
		expect(engineProblems(result, mode, gpu, notPacing)).toEqual([]);
		expect(requests.some((path) => /\/null3d_bg(-[\w-]+)?\.wasm$/.test(path))).toBe(true);
		expect(
			requests.filter(
				(path) =>
					!isStartCopy(path) &&
					(FIRST_USE_PATTERNS.some((file) => file.test(path)) || isFirstUseShaderFile(path)),
			),
		).toEqual([]);
		const renderers = (path: string) => new RegExp(`/${path}-renderers(\\.ts|-[\\w-]{8}\\.js)$`);
		const other = gpu === 'webgpu' ? 'webgl2' : 'webgpu';
		expect(requests.some((path) => renderers(gpu).test(path))).toBe(true);
		expect(requests.filter((path) => renderers(other).test(path))).toEqual([]);
		// A first start on WebGL2 draws its programs once before the first frame, so it loads the hidden
		// draws' file, once, for the thread that draws. A page on WebGPU never loads it.
		expect(requests.filter((path) => WARM_DRAWS.some((file) => file.test(path)))).toHaveLength(
			gpu === 'webgl2' ? 1 : 0,
		);
		expect(
			CALIBRATION_PATTERNS.filter((file) => !requests.some((path) => file.test(path))),
		).toEqual([]);
		// The measurement reads the frame figures, so their file arrives.
		expect(requests.some((path) => FRAME_FIGURES.some((file) => file.test(path)))).toBe(true);
	});

// The frame figures behind measure() and the fixes of the errors' messages are large and read
// rarely, so each loads at the first call that reads it. A page that neither measures nor throws
// downloads neither file: ?nomeasure skips the engine test page's measurement. The lighting rules
// load at the first report too, and a development build's default lighting check reads them before
// the first frame, so only a production build leaves them out.
for (const { gpu, mode } of modeCells({ compat: false }))
	test(`a page that measures nothing and throws nothing downloads neither file, ${mode.name} on ${gpu}`, async ({
		page,
	}, testInfo) => {
		const production = testInfo.project.name === 'production build';
		const requests: string[] = [];
		page.context().on('request', (request) => requests.push(new URL(request.url()).pathname));
		await page.goto(`engine.html?gpu=${gpu}&seconds=1&nomeasure&${mode.query}`);
		const result = await pageResult<{ error?: string }>(page, 30_000);
		expect(result.error).toBeUndefined();
		const checked = (path: string) =>
			production || !DEVELOPMENT_START_PATTERNS.some((file) => file.test(path));
		expect(
			requests.filter(
				(path) => FIRST_CALL_PATTERNS.some((file) => file.test(path)) && checked(path),
			),
		).toEqual([]);
		if (!production)
			expect(
				requests.some((path) => DEVELOPMENT_START_PATTERNS.some((file) => file.test(path))),
			).toBe(true);
	});

// The engine test page, whose start the startup benchmark times, loads no glTF file.
for (const mode of ENGINE_MODES)
	test(`a page without glTF files downloads no part of the glTF loader, ${mode.name}`, async ({
		page,
	}) => {
		const requests = recordRequests(page);
		await page.goto(`engine.html?gpu=webgl2&seconds=1&${mode.query}`);
		const result = await pageResult<{ error?: string }>(page, 30_000);
		expect(result.error).toBeUndefined();
		expect(gltfDownloads(requests)).toEqual({
			loader: 0,
			worker: 0,
			meshopt: 0,
			draco: 0,
			dracoWasm: 0,
		});
	});

/**
 * Sketches of the image tests that use one feature whose shader builds load on first use. Every
 * other feature draws in the first-use sketch, whose `?feature=` names it.
 */
const FIRST_USE_SKETCHES: Partial<Record<ShaderFeature, string>> = {
	lines: 'tests/pages/sketches/lines-sketch.ts',
	sprites: 'tests/pages/sketches/sprites-sketch.ts',
	particles: 'tests/pages/sketches/particles-sketch.ts',
	background: 'tests/pages/sketches/texture-background-sketch.ts',
	transmission: 'tests/pages/sketches/transmission-sketch.ts',
	// A surface that lets light through makes the frame copy the opaque color to sample it, so the
	// same sketch draws the copy's builds as its own.
	color_copy: 'tests/pages/sketches/transmission-sketch.ts',
	// Both suns cast shadows for their feature's picture, and their scenes let the sun draw contact
	// shadows, which load ambient occlusion's shader file on first use. The switch turns those off,
	// so the page downloads its own feature's file alone.
	translucency: 'tests/pages/sketches/translucency-sketch.ts?no-contact',
	subsurface: 'tests/pages/sketches/subsurface-sketch.ts?no-contact',
	coat_sheen: 'tests/pages/sketches/coat-sheen-sketch.ts?noenv',
	weighted: 'tests/pages/sketches/weighted-sketch.ts',
	decals: 'tests/pages/sketches/decal-first-use-sketch.ts',
	// The motion pass draws only while a pass reads the motion, and the debug view reads it, so
	// the motion vectors sketch asks for that view.
	motion: 'tests/pages/sketches/motion-vectors-sketch.ts?case=slide',
	// The moment layer draws the sketch's blended panes once the page's switch turns it on, and its
	// steps and the panes' moment builds load with them.
	moment: 'tests/pages/sketches/moment-sketch.ts?mode=moment',
	capsules: 'tests/pages/sketches/capsule-shadows-sketch.ts?capsules',
};

/** Page switches that a feature needs besides its sketch: the test switches that turn it on. */
const FIRST_USE_SWITCHES: Partial<Record<ShaderFeature, string>> = {
	instance_index: '&instances=index',
	occlusion: '&occlusion=on',
	// The tier starts above Medium, which compatibility mode stops at.
	clouds: '&cloudSteps=32',
	// The layered clouds load on a preset that marches them; compatibility mode stops at Medium,
	// which draws their planes.
	cloud_layers: '&cloudSteps=32',
	// A sky at High draws the tier over it, which would download the clouds' file as well. These
	// pages draw the flat layer alone, so each keeps the one file that its own feature loads.
	sky: '&cloudSteps=0',
	physical_sky: '&cloudSteps=0',
	star_map: '&cloudSteps=0',
	// The moment layer draws only while the page turns it on.
	moment: '&moments=on',
};

/**
 * The features whose first use needs frames that the engine draws, which hold mode has none of. A
 * pick asked before any draw answers by ray and loads no shader, so picking runs on a live page
 * that the sketch tells when its pick has settled. The guide says why it differs.
 */
const FIRST_USE_LIVE: ReadonlySet<ShaderFeature> = new Set(['picking']);

/**
 * The other features' files that a feature's first use also downloads: the cloud tier draws over
 * the sky, so its page loads the sky's file too, and a lit or joined particle system also asks for
 * the plain particle builds.
 */
const FEATURE_EXTRAS: Partial<Record<ShaderFeature, readonly ShaderFeature[]>> = {
	clouds: ['sky'],
	lit_particles: ['particles'],
	joined_particles: ['particles'],
};

/**
 * The feature whose shader file a feature downloads on each GPU path, where it is another's, and
 * null where the path has no file for it: WebGPU morphs in the skinning pass, only WebGPU reads
 * index-only instance data and culls by occlusion on the GPU, only WebGPU copies a view's
 * image, where WebGL2 draws the view into its target directly, and only WebGPU builds the pass
 * that picks a mesh's cluster patches, where WebGL2 picks them on the job workers instead. Only
 * WebGPU keeps the highest casters of the sun's shadow map, for the search of soft edges. A
 * parallax build moves vertices too, so its file is that of both features.
 */
const FEATURE_FILE_OWNERS: Partial<
	Record<ShaderFeature, Partial<Record<'webgpu' | 'webgl2', string | null>>>
> = {
	parallax: { webgpu: 'displacement-and-parallax', webgl2: 'displacement-and-parallax' },
	morph: { webgpu: 'skinning' },
	instance_index: { webgl2: null },
	occlusion: { webgl2: null },
	sun_reach: { webgl2: null },
	views: { webgl2: null },
	cluster_levels: { webgl2: null },
};

/**
 * The feature whose file a feature's first use downloads as well as its own: a surface that lets
 * light through makes the frame copy the opaque color, so the two files load together.
 */
const FIRST_USE_ALSO: Partial<Record<ShaderFeature, ShaderFeature>> = {
	transmission: 'color_copy',
	color_copy: 'transmission',
	// The layered clouds draw only in the physical sky, whose own shader loads with them.
	cloud_layers: 'physical_sky',
	// The physical sky's own file holds the tables that a sky with a star map reads.
	star_map: 'physical_sky',
	// The blur reads how far each surface moved, which the motion pass draws.
	motion_blur: 'motion',
	// The resolve follows each surface that moves by itself, which the motion pass draws too.
	taa: 'motion',
	// The capsules darken what ambient occlusion's steps leave, so those steps draw with them.
	capsules: 'ao',
};

/**
 * How long a first-use page may take to answer. The page itself waits for the frame's pipelines to
 * build for up to `BUILD_WAIT_LIMIT_MS`, and answers with its error when that runs out. So
 * the test must wait longer than the page's own limit, or it races the page and reports a bare
 * timeout in place of the page's answer. The clear coat and sheen page builds 24 pipelines, more
 * than any other feature's page, and needs about 30 s for them on CI's software GPU: it passed at
 * 30.2 s and failed at 30.5 s and 30.6 s while this wait was 30 s.
 */
const FIRST_USE_WAIT_MS = 180_000;

// The project's timeout is shorter than a first-use page's patience, so these tests take a longer
// limit before their fixtures run: the context setup after a heavy test on CI's software GPU can
// outlast the default too, and a page that answers between the two would be killed with a bare
// timeout instead of its own error.
test.beforeEach(({ browserName: _browserName }, testInfo) => {
	if (testInfo.title.startsWith('the first use of '))
		testInfo.setTimeout(FIRST_USE_WAIT_MS + 60_000);
});

// A page that uses one such feature downloads that feature's shader file once, for its device's
// fixed bits, and no other feature's shader file. The features come from the shader manifest's
// first-use tables, so a new table gets a test, and fails it until a sketch uses that feature. The
// production build serves no image test page.
for (const gpu of ['webgpu', 'webgl2'] as const)
	for (const feature of SHADER_FEATURES)
		test(`the first use of ${feature} downloads its shader file once on ${gpu}`, async ({
			page,
		}, testInfo) => {
			test.skip(testInfo.project.name === 'production build', 'no image test page');
			// A decal material with any map cannot build its pipeline on a WebGPU device: the
			// pipeline layout asks for 17 sampled textures in the fragment stage, one over the device's
			// default limit of 16 (E1305), so no decal draws there. The decals image tests fail with it
			// too, on both reference sets. This case runs again once the engine binds one fewer.
			test.skip(
				feature === 'decals' && gpu === 'webgpu',
				'a decal material with a map exceeds the WebGPU per-stage sampled-texture limit (E1305)',
			);
			const requests: string[] = [];
			page.context().on('request', (request) => requests.push(new URL(request.url()).pathname));
			// The preset draws screen-space bounce light, whose steps read ambient occlusion's grid
			// and the frame's color copy, so a page that draws it downloads those two features' files
			// as well. The switch leaves the light out, so the page downloads its own feature's file
			// alone. Every sketch the table names reads it. High also culls hidden objects on the GPU,
			// which loads GPU occlusion culling's file, so the page turns that off too, unless that
			// culling is the feature.
			const sketchModule =
				FIRST_USE_SKETCHES[feature] ??
				`tests/pages/sketches/first-use-sketch.ts?feature=${feature}`;
			const sketch = `${sketchModule}${sketchModule.includes('?') ? '&' : '?'}bounce=off`;
			const cull = feature === 'occlusion' ? '' : '&occlusion=off';
			const address = FIRST_USE_LIVE.has(feature)
				? `first-use-live.html?gpu=${gpu}${cull}&sketch=${encodeURIComponent(`/${sketch}`)}`
				: `image.html?gpu=${gpu}&hold=0&preset=high&size=320x180${cull}${FIRST_USE_SWITCHES[feature] ?? ''}&sketch=${encodeURIComponent(`/${sketch}`)}`;
			await page.goto(address);
			// A page that failed gives the steps it got through, which say where it spent the time.
			const result = await pageResult<ItemResult>(page, FIRST_USE_WAIT_MS);
			expect(result.error, failureText(result)).toBeUndefined();
			const shaderFiles = requests.filter(isFirstUseShaderFile);
			const owner = FEATURE_FILE_OWNERS[feature]?.[gpu];
			if (owner === null) {
				expect(shaderFiles).toEqual([]);
				return;
			}
			// The shader files spell a feature's name with hyphens. A feature that draws another's
			// file as well, such as the cloud tier over the sky, downloads both, and so does one
			// whose page makes the frame copy the opaque color.
			const also = FIRST_USE_ALSO[feature];
			const files = [
				owner ?? feature,
				...(also ? [also] : []),
				...(FEATURE_EXTRAS[feature] ?? []),
			].map((name) => name.replaceAll('_', '-'));
			expect(shaderFiles).toHaveLength(files.length);
			for (const file of files)
				expect(
					shaderFiles.filter((path) => new RegExp(`/shaders-${file}-(wgsl|glsl)[^/]*$`).test(path)),
				).toHaveLength(1);
		});

// GPU occlusion culling runs only on WebGPU. A scene whose walls may hide others downloads none of
// the culling's shader files with the culling off. The preset's other effects, such as ambient
// occlusion, still load their own.
test('occluders download no occlusion shader file with ?occlusion=off on webgpu', async ({
	page,
}, testInfo) => {
	test.skip(testInfo.project.name === 'production build', 'no image test page');
	const requests: string[] = [];
	page.context().on('request', (request) => requests.push(new URL(request.url()).pathname));
	// The preset draws screen-space bounce light, which loads ambient occlusion's file and the
	// frame's color copy; ?bounce=off leaves it out, so the page loads no shader file at all.
	const sketch = encodeURIComponent('/tests/pages/sketches/room-sketch.ts?bounce=off');
	await page.goto(`image.html?gpu=webgpu&hold=0&size=320x180&occlusion=off&sketch=${sketch}`);
	const result = await pageResult<{ error?: string }>(page, 30_000);
	expect(result.error).toBeUndefined();
	expect(
		requests.filter((path) => isFirstUseShaderFile(path) && /\/shaders-occlusion-/.test(path)),
	).toEqual([]);
});

/**
 * Serves the job workers' script with a line at its top that stops the worker named `worker` before
 * it starts, so the engine reports it as a job worker that did not start.
 */
async function jobWorkerFails(page: Page, worker: string): Promise<void> {
	await page.context().route(JOB_WORKER, async (route) => {
		const response = await route.fetch();
		const stop = `if (self.name === ${JSON.stringify(worker)}) throw new Error(${JSON.stringify(`${worker} did not start on purpose`)});\n`;
		await route.fulfill({ response, body: stop + (await response.text()) });
	});
}

// A job worker that does not start is survivable, as the engine's own notes say: the engine runs on
// with the workers it has, and the on-demand loader sends its tasks only to those. The KTX2 sketch
// loads a file during its setup, so the page needs one task to finish. A loader that sends that
// task to a job worker by index, started or not, gets no answer from a worker that did not start:
// the page then draws nothing at all. In the real-browsers run, Firefox can lose the download of a
// worker's core, which leaves one of two job workers gone. Each case here loads a page that must
// finish a task of the loader, and every case keeps the engine to two job workers. The task runs on
// the first job worker that is ready, so the hold can read its frame back while the other one's
// second copy still fails: that failure is reported, and the held frame still publishes. Every
// thread mode with job workers runs each case.
for (const mode of THREADED_MODES)
	for (const [what, stop] of [
		[
			'no job worker starts',
			(page: Page) => page.context().route(JOB_WORKER, (route) => route.abort()),
		],
		['the second of two job workers starts', (page: Page) => jobWorkerFails(page, 'null3d-job-1')],
		['the first of two job workers starts', (page: Page) => jobWorkerFails(page, 'null3d-job-0')],
	] as const) {
		test(`a page draws where ${what}, ${mode.name}`, async ({ page }, testInfo) => {
			test.skip(testInfo.project.name === 'production build', 'no image test page');
			await stop(page);
			const sketch = encodeURIComponent('/tests/pages/sketches/ktx2-hdr-sketch.ts');
			await page.goto(
				`image.html?gpu=webgl2&hold=0&preset=high&size=320x180&jobs=2&sketch=${sketch}&${mode.query}`,
			);
			const result = await pageResult<{ error?: string; pixels?: string }>(page, 60_000);
			expect(result.error).toBeUndefined();
			expect(result.pixels?.length ?? 0).toBeGreaterThan(0);
		});
	}

for (const { gpu, mode } of modeCells({ compat: false })) {
	test(`the engine runs ${mode.name} on ${gpu}`, ALONE, async ({ page }) => {
		await page.goto(`engine.html?gpu=${gpu}&seconds=2&${mode.query}`);
		const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
		expect(result.error).toBeUndefined();
		expect(engineProblems(result, mode, gpu)).toEqual([]);
	});
}
for (const gpu of ['webgpu', 'webgl2'] as const) {
	// A page that runs the sketch and draws steps the sketch right before each draw, which is low
	// latency, whether the page asked for low latency or for drawing on the main thread.
	for (const query of ['sketch-thread=main&latency=low', 'sketch-thread=main&render=main']) {
		test(
			`the engine runs the sketch and draws on the main thread with ?${query} on ${gpu}`,
			ALONE,
			async ({ page }) => {
				const mode: EngineMode = {
					name: 'sketch and drawing on the main thread',
					query,
					build: 'threaded',
					latency: 'low',
					sketchThread: 'main',
					renderThread: 'main',
				};
				await page.goto(`engine.html?gpu=${gpu}&seconds=2&${query}`);
				const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
				expect(result.error).toBeUndefined();
				expect(engineProblems(result, mode, gpu)).toEqual([]);
			},
		);
	}
	const [pipelined] = ENGINE_MODES;
	if (!pipelined) throw new Error('no engine modes');
	for (const power of ['high-performance', 'low-power'] as const) {
		test(`the engine runs on ${gpu} with the ${power} GPU`, async ({ page }) => {
			await page.goto(`engine.html?gpu=${gpu}&seconds=1&power=${power}`);
			const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
			expect(result.error).toBeUndefined();
			expect(engineProblems(result, pipelined, gpu, notPacing)).toEqual([]);
		});
	}
	test(`the engine starts no job workers for a scene without parallel work on ${gpu}`, async ({
		page,
	}) => {
		const mode = { ...pipelined, query: 'jobs=3', jobWorkers: 3 };
		await page.goto(`engine.html?gpu=${gpu}&seconds=1&${mode.query}`);
		const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
		expect(result.error).toBeUndefined();
		expect(engineProblems(result, mode, gpu, notPacing)).toEqual([]);
		// Only job workers that run record frames, so the figures name none.
		const jobThreads = Object.keys(result.stats.threads).filter((name) => name.startsWith('job-'));
		expect(jobThreads).toEqual([]);
	});
	test(`the engine starts job workers as the parallel work grows, up to the most that ?jobs= sets, on ${gpu}`, async ({
		page,
	}, testInfo) => {
		// The runtime levels' test loads the built page's job workers.
		test.skip(
			SOFTWARE_GPU && testInfo.project.name === 'production build',
			'the growth of the count does not depend on the build, and takes a minute of slow frames',
		);
		const mode = { ...pipelined, query: 'jobs=3', jobWorkers: 3 };
		// Asks for 2 job workers after the first 30 busy frames, and for the third after 30 more. A
		// software GPU draws so few frames a second that its window must be longer than four. A slow
		// runner's SwiftShader drew too few of the 60 frames in a window of 30 s, and the third worker
		// never started, so the window is a minute.
		const seconds = SOFTWARE_GPU ? 60 : 4;
		await page.goto(`engine.html?gpu=${gpu}&seconds=${seconds}&${mode.query}&sketch=busy`);
		// The wait covers the page's own window plus the start of a slow software GPU, which alone
		// measured about a third of a minute: a wait of the window plus a small multiple of the
		// start leaves room for both on a loaded runner. The project's own minute would kill the
		// test before that wait ran out, as it did in the production build, so the test sets a
		// limit that contains it.
		test.setTimeout(210_000);
		const result = await pageResult<EngineResult & { error?: string }>(page, 150_000);
		expect(result.error).toBeUndefined();
		expect(engineProblems(result, mode, gpu, notPacing)).toEqual([]);
		const jobThreads = Object.keys(result.stats.threads).filter((name) => name.startsWith('job-'));
		expect(jobThreads.sort()).toEqual(['job-0', 'job-1', 'job-2']);
	});
	test(`the engine runs single-threaded on ${gpu} in a page without isolation`, async ({
		page,
	}) => {
		await withoutIsolation(page);
		await page.goto(`engine.html?gpu=${gpu}&seconds=1`);
		const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
		// The page still sends its result to the dev server, and the test does not wait for that.
		endRoutes(page);
		expect(result.error).toBeUndefined();
		expect(result.report.crossOriginIsolated).toBe(false);
		expect(engineProblems(result, singleThreaded, gpu, notPacing)).toEqual([]);
	});
}

// Where a worker cannot draw, the page draws, and the sketch worker computes the frames in
// pipelined mode. Low latency needs the sketch worker to draw, so it falls back to pipelined mode
// too, with a warning in development builds, and engine.mode says so. engine.mode names the reason,
// and a development build warns once that the page draws.
for (const gpu of ['webgpu', 'webgl2'] as const)
	for (const latency of ['pipelined', 'low'] as const)
		test(`a ${latency} latency start draws on the page where a worker cannot draw, on ${gpu}`, async ({
			page,
		}, testInfo) => {
			const warnings: string[] = [];
			page.on('console', (message) => {
				if (message.type() === 'warning') warnings.push(message.text());
			});
			await workersCannotDraw(page);
			await page.goto(`engine.html?gpu=${gpu}&seconds=1&latency=${latency}`);
			const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
			endRoutes(page);
			expect(result.error).toBeUndefined();
			expect(engineProblems(result, drawingOnPage, gpu, notPacing)).toEqual([]);
			expect(result.mode.renderFallback).toBe('no-surface');
			const fallback = warnings.filter((text) => text.includes('pipelined mode'));
			const development = testInfo.project.name !== 'production build';
			expect(fallback.length).toBe(latency === 'low' && development ? 1 : 0);
			const pageDraws = warnings.filter((text) => text.includes('the page draws instead'));
			expect(pageDraws.length).toBe(development ? 1 : 0);
		});

// A probe worker that stalls gets a second one with a longer limit, so a machine that was busy for
// a moment still draws in a worker for the rest of the session.
test('a second probe worker answers for one that stalled, and a worker draws', async ({ page }) => {
	const probes = await probeStalls(page, 1);
	await page.goto('engine.html?gpu=webgl2&seconds=1');
	const result = await pageResult<EngineResult & { error?: string }>(page, 60_000);
	endRoutes(page);
	expect(result.error).toBeUndefined();
	expect(probes.served).toBe(2);
	expect(result.mode.renderThread).toBe('render-worker');
	expect(result.mode.renderFallback).toBeNull();
});

// A browser without Atomics.waitAsync, such as Firefox before 145, runs every threaded mode. Its
// threads wake each other with messages instead: for each frame, for a pause and its end, and for
// the stop, which must end the job workers' loops.
for (const mode of THREADED_MODES) {
	test(`the engine runs without Atomics.waitAsync, ${mode.name}`, ALONE, async ({ page }) => {
		await withoutWaitAsync(page);
		const switches = `gpu=webgl2&seconds=1&pause&resumed-frames=${RESUMED_FRAMES}&${mode.query}`;
		await page.goto(`engine.html?${switches}`);
		const result = await pageResult<EngineResult & { error?: string }>(page, 30_000);
		restoreWaitAsync(page);
		expect(result.error).toBeUndefined();
		expect(result.report.atomicsWaitAsync).toBe(false);
		expect(engineProblems(result, mode, 'webgl2')).toEqual([]);
		expect(result.pause?.paused.frames, 'frames computed during the pause').toBe(0);
		expect(result.pause?.resumed.frames ?? 0, 'frames after the pause').toBeGreaterThanOrEqual(
			RESUMED_FRAMES,
		);
	});
}

/**
 * Whether each compiled body of the function `name` in `sources` is a stub of a few lines: true
 * where every one is, false where none is, and undefined where none was compiled or they differ.
 */
function stubbed(sources: readonly string[], name: string): boolean | undefined {
	const answers = new Set<boolean>();
	const head = new RegExp(`(?:\\bfn |^\\w+ )${name}\\([^)]*\\)[^{]*\\{\\n`, 'gm');
	for (const source of sources)
		for (const match of source.matchAll(head)) {
			const start = match.index + match[0].length;
			answers.add(source.slice(start, source.indexOf('\n}', start)).split('\n').length <= 6);
		}
	return answers.size === 1 ? [...answers][0] : undefined;
}

// The shaders that compile on each GPU path leave out the lighting that the page names, and keep it
// when the page names none. The engine draws on the page, so the page sees each compiled text.
for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`left-out lighting leaves the shaders that compile, on ${gpu}`, async ({ page }) => {
		// Two pages, each with a minute for its result.
		test.setTimeout(2 * 60_000);
		await page.addInitScript(() => {
			const view = globalThis as unknown as {
				compiledSources?: string[];
				WebGL2RenderingContext: {
					prototype: { shaderSource(shader: unknown, source: string): void };
				};
				GPUDevice?: { prototype: { createShaderModule(descriptor: { code: string }): unknown } };
			};
			const sources: string[] = [];
			view.compiledSources = sources;
			const gl = view.WebGL2RenderingContext.prototype;
			const shaderSource = gl.shaderSource;
			gl.shaderSource = function (shader, source) {
				sources.push(source);
				shaderSource.call(this, shader, source);
			};
			const device = view.GPUDevice?.prototype;
			if (device) {
				const createShaderModule = device.createShaderModule;
				device.createShaderModule = function (descriptor) {
					sources.push(descriptor.code);
					return createShaderModule.call(this, descriptor);
				};
			}
		});
		const compiled = async (switches: string) => {
			await page.goto(`engine.html?gpu=${gpu}&sketch=lit&seconds=1&render=main${switches}`);
			const result = await pageResult<EngineResult & { error?: string }>(page, 60_000);
			expect(result.error).toBeUndefined();
			return page.evaluate(() => (globalThis as { compiledSources?: string[] }).compiledSources);
		};
		expect(stubbed((await compiled('')) ?? [], 'clustered_light')).toBe(false);
		const sources = (await compiled('&leave-out=local_lights,area_lights')) ?? [];
		expect(stubbed(sources, 'clustered_light')).toBe(true);
	});

/**
 * Every kind of lighting that a page can leave out but the shadow catcher, as a page whose lit
 * surfaces catch no shadows of their own and that holds only a sun leaves out.
 */
const ALL_BUT_CATCHER = LEFT_OUT_PARTS.filter((part) => part !== 'shadow_catcher');
/**
 * How long the lit water page may take to give its result: inside the test's own limit, so a
 * stalled page fails with the page's reading. CI's software GPU needs about half of it.
 */
const LIT_WATER_WAIT_MS = 45_000;
/** How long each of the note test's three pages may take to give its result. */
const NOTE_PAGE_WAIT_MS = 40_000;

// Apple's shader compiler once failed on a lit water build that held two copies of the sun's
// shadow filter, for a shadow catcher and for a lit surface, with the surrounding light a constant,
// no local light or screen reflection, and the checks for reflection probes fixed: the compiler's
// service stopped. No kind fixes those checks, and every pipeline of the scene must build on the
// page's GPU with the widest list that keeps the catcher, so a build that its compiler refuses fails
// here.
test('lit water builds with every light but the sun left out, on webgpu', async ({
	page,
}, testInfo) => {
	// The shaders that compile are the same in both builds, and the production build makes no
	// water page.
	test.skip(testInfo.project.name === 'production build', 'the production build has no water page');
	await page.addInitScript(() => {
		type Device = {
			addEventListener(
				type: string,
				listener: (event: { error: { message: string } }) => void,
			): void;
		};
		const view = globalThis as unknown as {
			gpuErrors?: string[];
			GPUAdapter?: { prototype: { requestDevice(descriptor?: unknown): Promise<Device> } };
		};
		const errors: string[] = [];
		view.gpuErrors = errors;
		const adapter = view.GPUAdapter?.prototype;
		if (!adapter) return;
		const requestDevice = adapter.requestDevice;
		adapter.requestDevice = async function (descriptor) {
			const device = await requestDevice.call(this, descriptor);
			device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
			return device;
		};
	});
	// The engine reports a pipeline that did not build in the console and keeps drawing without it.
	const unbuilt: string[] = [];
	page.on('console', (message) => {
		if (message.text().includes('did not build')) unbuilt.push(message.text());
	});
	await page.goto(
		`water-shadow-build.html?gpu=webgpu&render=main&preset=high&leave-out=${ALL_BUT_CATCHER.join(',')}`,
	);
	const result = await pageResult<{
		error?: string;
		tier: string;
		failures: string[];
		errors: string[];
	}>(page, LIT_WATER_WAIT_MS);
	expect(result.error).toBeUndefined();
	expect(result.tier).toBe('webgpu');
	expect(result.failures).toEqual([]);
	expect(result.errors).toEqual([]);
	expect(unbuilt).toEqual([]);
});

// Once the scene settles, a development build names the kinds of lighting that the scene has not
// used and the list does not name, for a page that gives a list. A page without one hears nothing.
test('a development build names unused lighting only to a page that gives a list', async ({
	page,
}, testInfo) => {
	test.skip(testInfo.project.name === 'production build', 'a production build names nothing');
	// The test opens three pages, so its limit holds each page's wait.
	test.setTimeout(3 * NOTE_PAGE_WAIT_MS + 30_000);
	// A worker's console line can reach the page's console too, so the notes count once each.
	const notes = new Set<string>();
	const hear = (message: ConsoleMessage) => {
		if (message.text().includes('lighting. If it never will')) {
			notes.add(message.text());
			noteArrived();
		}
	};
	page.on('console', hear);
	page.on('worker', (worker) => worker.on('console', hear));
	let noteArrived: () => void = () => {};
	const heard = async (switches: string) => {
		notes.clear();
		const arrived = new Promise<void>((resolve) => {
			noteArrived = resolve;
		});
		// The engine writes the note as the scene settles, which takes a slow machine longer than the
		// two seconds that the page measures. So the page waits for that, and then measures.
		await page.goto(`engine.html?gpu=webgpu&sketch=lit&settled&seconds=2&render=main${switches}`);
		const result = await pageResult<{ error?: string }>(page, NOTE_PAGE_WAIT_MS);
		expect(result.error).toBeUndefined();
		// The worker's console line can arrive a moment after the page publishes its result.
		if (switches.includes('leave-out'))
			await Promise.race([arrived, new Promise<void>((resolve) => setTimeout(resolve, 5_000))]);
		return [...notes];
	};
	expect(await heard('')).toEqual([]);
	const listed = await heard('&leave-out=area_lights');
	expect(listed).toHaveLength(1);
	expect(listed[0]).toContain("'local_lights'");
	expect(listed[0]).not.toContain("'area_lights'");
	const empty = await heard('&leave-out=');
	expect(empty).toHaveLength(1);
	expect(empty[0]).toContain("'area_lights'");
});
