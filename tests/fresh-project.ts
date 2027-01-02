// The packed packages in a fresh project, as a developer installs them from npm. It packs every
// public package as the publish job does, makes a new Vite project in a temporary folder outside
// the repository, so that no file of the repository can stand in for a missing one, and installs
// the tarballs there with Bun. In that project it shows first that the command-line tool's upgrade
// moves a manifest's null3D packages to one version. Then it runs the tool's test command twice:
// once to keep the images of the first run as the references, then once to match them. The test
// command type checks the project against the packages' declarations, and draws the project's
// sketch on every GPU tier. Then the tool optimizes a model, and last, it builds the project for
// production. The build must hold the engine's third-party notices, and its page must start the
// threaded engine in a browser under a strict Content-Security-Policy, whatever test switches the
// address holds. Last, the project's service worker caches the build on a first visit, and the page
// must start the threaded engine again with the server stopped, on both GPU paths. The tool then
// records the permutation words that the page draws with, and a build with that list must copy only
// those words' shader builds, and start on both GPU paths. The same recording writes the pipelines
// of the page's first frames, and a first visit to that build must build them ahead. A build of the list with the WebGPU path
// alone must copy no WebGL2 shader file, start on WebGPU with the sketch's own effect, which comes
// from a shader file of the project, and stop a page that forces WebGL2 with the engine's message
// that names the plugin's option. A build with a shorter list must start,
// draw without the missing shader, and report the word that the list lacks. The dev server with that
// list must name such a word in the browser's console and its own output. Once the
// production build has ended, the project also builds a page of its own layout around a copy of
// this repository's examples folder, as a website that holds the repository as a submodule does.
// That build runs beside the production build's start checks. Two demos, and a comparison in each
// engine, must start from it. Run `bun run build` first, for the WebAssembly files, and
// `bun run shaders`, for the modules that a step's build uses instead of compiling the engine's
// shaders. A checkout without those modules still passes, but each build then compiles them from
// source, which takes much longer. The pack and the website's page take the compiled WGSL that this
// checkout's shader cache already holds, so a run compiles it once; the project's own production
// build keeps no cache, so every run still compiles through the packed plugin. Run from the
// repository root:
//   bun run test:packages [--keep]    --keep leaves the project's folder in place after a pass
// CI runs the same work in jobs of their own, one pack and then the parts at once, each part in a
// project of its own ({@link PARTS}):
//   bun run test:packages --pack               packs the packages into target/test-packages, and stops
//   bun run test:packages --part <part>        runs one part on the packages that --pack left there
// `NULL3D_FRESH_PROJECT_SHADERS_FROM_SOURCE=1` leaves the checkout's modules unused, so every build
// compiles the shaders from source and a run still proves that path.
import { spawn, spawnSync } from 'node:child_process';
import {
	closeSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { defaultEnvironment } from '../packages/cli/src/browser.js';
import {
	COMPILER_STAMP_FILE,
	readCompilerStamp,
} from '../packages/vite-plugin/src/compiler-stamp.ts';
import { ENGINE_SHADERS_ENV } from '../packages/vite-plugin/src/engine-shaders.ts';
import {
	FILES_LIST,
	ISOLATION_HEADERS,
	NOTICES_FILE,
	type OfflineFiles,
} from '../packages/vite-plugin/src/index.ts';
import { engineVersion, shaderCacheFolder } from '../packages/vite-plugin/src/shader-cache.ts';
import { moduleWords, ShaderList, wordText } from '../packages/vite-plugin/src/shader-list.ts';
import { cacheDir, cacheOff, pruneCacheLocked, secondsSince } from '../tools/lib/build-cache.ts';
import { packPackages } from '../tools/lib/pack.ts';
import { type PackedPackage, publicPackages } from '../tools/lib/packages.ts';
import { refuseInQuietWindow } from '../tools/lib/quiet-window.ts';
import { MODULE_DIR } from '../tools/lib/shader-modules.ts';
import { copyCompiles } from '../tools/lib/wgsl-modules.ts';
import { ASSET_SCENE } from './lib/asset-scene.ts';
import { launchRepoBrowser } from './lib/chrome-for-testing.ts';
import { STRICT_POLICY } from './lib/content-security-policy.ts';
import { devServerAddress } from './lib/dev-server.ts';

const ROOT = join(import.meta.dirname, '..');
/** The project's files besides its package manifest. */
const TEMPLATE = join(ROOT, 'tests/fixtures/fresh-project');
/** The packages that the project's tools run. */
const DEV_DEPENDENCIES = ['@null3d/vite-plugin', '@null3d/cli'];
/**
 * Every other package that the repository publishes, the engine and each add-on, so that a new
 * add-on is installed into the project without an edit here. A private package ships nowhere.
 */
const DEPENDENCIES = publicPackages(ROOT)
	.map((name) => `@null3d/${name}`)
	.filter((name) => !DEV_DEPENDENCIES.includes(name));
/** Tools from npm, at the versions that the repository pins. */
const TOOLS = ['vite', 'typescript'];
/** Packages that the examples import besides null3D's, at the versions that the examples pin. */
const EXAMPLE_DEPENDENCIES = ['three', '@clockwork2/engine'];

/** The project's package manifest, with each package from its tarball. */
export function projectManifest(
	packed: readonly PackedPackage[],
	pinned: Readonly<Record<string, string>>,
	examplesPinned: Readonly<Record<string, string>>,
): object {
	const tarball = (name: string) => {
		const found = packed.find((pkg) => pkg.name === name);
		if (!found) throw new Error(`${name} was not packed; is it private?`);
		return `file:${found.tarball}`;
	};
	const versions = (names: readonly string[], version: (name: string) => string) =>
		Object.fromEntries(names.map((name) => [name, version(name)]));
	return {
		name: 'null3d-fresh-project',
		private: true,
		type: 'module',
		// npm may not have the packed version of a package that another one names, such as the
		// engine that the controls name, so every copy comes from its tarball.
		overrides: versions([...DEPENDENCIES, ...DEV_DEPENDENCIES], tarball),
		// A website that shows the comparisons with three.js installs three.js too, and the exact math
		// library of the deterministic simulation demo.
		dependencies: {
			...versions(DEPENDENCIES, tarball),
			...versions(EXAMPLE_DEPENDENCIES, (name) => {
				const version = examplesPinned[name];
				if (!version) throw new Error(`examples/package.json pins no ${name}`);
				return version;
			}),
		},
		devDependencies: {
			...versions(DEV_DEPENDENCIES, tarball),
			...versions(TOOLS, (name) => {
				const version = pinned[name];
				if (!version) throw new Error(`the repository's package.json pins no ${name}`);
				return version;
			}),
		},
	};
}

/** The checkout's folder of built shader modules, which the shader build writes. */
const SHADER_MODULES = join(ROOT, MODULE_DIR);

/** Turns off the checkout's built shader modules, so each step's build compiles them from source. */
export const SHADERS_FROM_SOURCE_ENV = 'NULL3D_FRESH_PROJECT_SHADERS_FROM_SOURCE';

/**
 * The shader setting that a step's command needs. A folder that the caller names is left as it is.
 * Otherwise the checkout's built modules are passed when their main module exists, so the step
 * compiles none, and the opt-out variable passes nothing so that the plugin builds the modules from
 * the engine's sources.
 */
export function engineShaderEnvironment(
	environment: NodeJS.ProcessEnv,
	folder: string,
): Record<string, string> {
	if (environment[ENGINE_SHADERS_ENV]) return {};
	if (environment[SHADERS_FROM_SOURCE_ENV]) return {};
	return existsSync(join(folder, 'shaders.ts')) ? { [ENGINE_SHADERS_ENV]: folder } : {};
}

/** The environment of a step's command: this process's, the shader setting, and the step's own. */
function stepEnvironment(env: Record<string, string>): NodeJS.ProcessEnv {
	return { ...process.env, ...engineShaderEnvironment(process.env, SHADER_MODULES), ...env };
}

/** Runs a command in the project's folder with its output shown, and fails when it fails. */
function step(
	title: string,
	cwd: string,
	command: string,
	args: readonly string[],
	env: Record<string, string> = {},
): void {
	console.log(`\n${title}: ${command} ${args.join(' ')}`);
	const result = spawnSync(command, args, {
		cwd,
		stdio: 'inherit',
		env: stepEnvironment(env),
	});
	if (result.status !== 0)
		throw new Error(`${title} failed with ${result.error?.message ?? `status ${result.status}`}`);
}

/** A command that runs while the steps after it do. */
interface BackgroundStep {
	/** Waits for the command's end, prints its output, and fails as `step` does when it failed. */
	finish(): Promise<void>;
	/**
	 * Stops the command if it still runs, and names the file of its output when `finish` has not
	 * shown it.
	 */
	stop(): void;
}

/**
 * Starts a command in `cwd`, as `step` runs one, and returns while it runs. Its output goes to the
 * file `log` until `finish` prints it, so that it does not mix with the output of the steps that
 * run meanwhile, and no pipe fills while a step holds this process.
 */
function stepInBackground(
	title: string,
	cwd: string,
	command: string,
	args: readonly string[],
	log: string,
	env: Record<string, string> = {},
): BackgroundStep {
	console.log(`\n${title}, while the steps below run: ${command} ${args.join(' ')}`);
	const output = openSync(log, 'w');
	const child = spawn(command, args, {
		cwd,
		stdio: ['ignore', output, output],
		env: stepEnvironment(env),
	});
	closeSync(output);
	let shown = false;
	// Why the command failed, or nothing when it passed.
	const ended = new Promise<string | undefined>((resolve) => {
		child.once('error', (error) => resolve(error.message));
		child.once('exit', (code, signal) =>
			resolve(code === 0 ? undefined : signal ? `signal ${signal}` : `status ${code}`),
		);
	});
	return {
		async finish() {
			const failure = await ended;
			console.log(`\n${title}, which ran while the steps above did:`);
			process.stdout.write(readFileSync(log, 'utf8'));
			shown = true;
			if (failure) throw new Error(`${title} failed with ${failure}`);
		},
		stop() {
			const running = child.exitCode === null && child.signalCode === null;
			if (running) child.kill();
			// A step that fails first leaves this one's output unshown, so say where it is.
			if (!shown)
				console.log(`\n${title}${running ? ' was stopped' : ' ended'}. Its output is in ${log}`);
		},
	};
}

/** A browser, as the command-line tool starts it. */
type Browser = Awaited<ReturnType<typeof launchRepoBrowser>>;

/** A browser page, as the command-line tool's browser opens it. */
type Page = Awaited<ReturnType<Browser['newPage']>>;

/** The page's globals that the checks read, typed, as this file's Node settings lack them. */
type PageGlobals = {
	document: { documentElement: { dataset: { start?: string; demo?: string; tier?: string } } };
	crossOriginIsolated: boolean;
	__null3dMissingWords?: number[];
	navigator: { serviceWorker: { ready: Promise<unknown> } };
	caches: {
		keys(): Promise<string[]>;
		open(name: string): Promise<{ keys(): Promise<{ url: string }[]> }>;
	};
};

/**
 * Serves a production build with the isolation headers and, unless `strict` is false, the strict
 * policy on every file, as a strict host does. A worker takes the policy of its own script's
 * response, so every file carries it.
 */
function serveBuild(dist: string, strict = true) {
	const headers = {
		...ISOLATION_HEADERS,
		...(strict ? { 'Content-Security-Policy': STRICT_POLICY } : {}),
	};
	return Bun.serve({
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			const file = Bun.file(join(dist, path === '/' ? 'index.html' : path));
			return (await file.exists())
				? new Response(file, { headers: { ...headers, 'Content-Type': file.type } })
				: new Response('not found', { status: 404, headers });
		},
	});
}

/**
 * The errors that `page` reports from now on, its own and those of its console, as they arrive. A
 * check reads them when the page fails or never starts, so its failure says why.
 */
function pageErrors(page: Page): string[] {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('console', (message) => {
		if (message.type() === 'error') errors.push(message.text());
	});
	return errors;
}

/**
 * Waits for the page's start, and returns how it ended: the build that started, or the error. It
 * prints how long the start took, and a page that does not start within the limit fails with
 * `what` and the page's `errors`. Functions, not text: Playwright evaluates text with eval, which
 * the strict policy blocks.
 */
async function startOf(
	page: Page,
	what: string,
	errors: readonly string[],
): Promise<{ start: string | undefined; isolated: boolean; tier: string | undefined }> {
	const started = performance.now();
	const start = await page
		.waitForFunction(
			() => (globalThis as unknown as PageGlobals).document.documentElement.dataset.start,
			undefined,
			{ timeout: PAGE_LIMIT_MS },
		)
		.then((handle) => handle.jsonValue())
		.catch((error: Error) => {
			throw new Error(
				`${what}: the page did not start within ${PAGE_LIMIT_MS / 1000} s (${error.message}); page errors: ${JSON.stringify(errors)}`,
			);
		});
	console.log(`  ${what}: ${start} after ${secondsSince(started)} s`);
	const isolated = await page.evaluate(
		() => (globalThis as unknown as PageGlobals).crossOriginIsolated,
	);
	const tier = await page.evaluate(
		() => (globalThis as unknown as PageGlobals).document.documentElement.dataset.tier,
	);
	return { start, isolated, tier };
}

/** How long a browser may take to close before the test goes on without it. */
const CLOSE_LIMIT_MS = 15_000;

/** How long a page of a build may take to load and start. */
const PAGE_LIMIT_MS = 90_000;

/**
 * The asset tool's build, which a checkout needs before it packs the command-line tool. The pack
 * reads it from the command's own folder, and the run stops before the project exists when it is
 * missing. A check that only the command needs says so and goes on without it.
 */
const ASSET_TOOL = join(ROOT, 'packages/cli/dist/assets.wasm');

/**
 * Runs the installed command's upgrade in a folder of the project's own, whose manifest names one
 * null3D package a version behind. It fails unless a dry run writes nothing, and the run after it
 * moves that package to `version` and changes no other.
 */
function upgradesManifest(project: string, cli: string, version: string): void {
	const folder = join(project, 'upgrade-check');
	mkdirSync(folder);
	const manifest = { dependencies: { '@null3d/controls': '^0.0.0', three: '0.186.1' } };
	writeFileSync(join(folder, 'package.json'), `${JSON.stringify(manifest, null, '\t')}\n`);
	step('Show what upgrade would change', folder, cli, ['upgrade', '--to', version, '--dry-run']);
	const shown = readFileSync(join(folder, 'package.json'), 'utf8');
	if (shown !== `${JSON.stringify(manifest, null, '\t')}\n`)
		throw new Error('upgrade --dry-run wrote the manifest, and it must write nothing');
	step('Move the null3D packages to one version', folder, cli, ['upgrade', '--to', version]);
	const moved = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
	if (moved.dependencies['@null3d/controls'] !== version)
		throw new Error(
			`upgrade left @null3d/controls at ${moved.dependencies['@null3d/controls']}, not ${version}`,
		);
	if (moved.dependencies.three !== '0.186.1')
		throw new Error('upgrade changed a package that is not null3D');
}

/** Resolves with `promise`, or fails with the error that `error` writes once `ms` milliseconds pass. */
async function within<T>(promise: Promise<T>, ms: number, error: () => string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(error())), ms);
	});
	try {
		return await Promise.race([promise, late]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Runs `use` with a server of the build, as `serveBuild` makes it, and a new browser, then stops
 * both. A browser that does not close in time is left for the process's end, with a note, so that
 * a stuck browser cannot hold the step until CI cancels it.
 */
async function withBrowser(
	dist: string,
	strict: boolean,
	use: (browser: Browser, server: ReturnType<typeof serveBuild>) => Promise<void>,
): Promise<void> {
	const server = serveBuild(dist, strict);
	const browser = await launchRepoBrowser(defaultEnvironment());
	try {
		await use(browser, server);
	} finally {
		await within(browser.close(), CLOSE_LIMIT_MS, () => 'closing').catch(() =>
			console.log(
				`  the browser did not close within ${CLOSE_LIMIT_MS / 1000} s; going on without it`,
			),
		);
		server.stop(true);
	}
}

/**
 * Fails unless the build's page starts the engine with threads and no file breaks the strict
 * policy. The address asks for the single-threaded build, which a shipped game must ignore.
 */
async function startsUnderStrictPolicy(dist: string): Promise<void> {
	console.log('\nStart under a strict Content-Security-Policy');
	await withBrowser(dist, true, async (browser, server) => {
		const page = await browser.newPage();
		const errors = pageErrors(page);
		const violations: string[] = [];
		page.on('console', (message) => {
			if (/Content.Security.Policy/i.test(message.text())) violations.push(message.text());
		});
		await page.goto(`${server.url.href}?threads=off`);
		const { start, isolated } = await startOf(page, 'under the strict policy', errors);
		if (start !== 'threaded' || !isolated || violations.length > 0)
			throw new Error(
				`under a strict policy, with ?threads=off in the address, the page did not start the threaded engine: start ${start}, isolated ${isolated}, policy reports ${JSON.stringify(violations)}`,
			);
	});
}

/**
 * The features whose shader files the project's service worker caches, as the page uses them: the
 * sprite shaders that the page preloads, the ambient occlusion and color copy shaders that the
 * preset's screen-space bounce light reads from the first frame, the preset's GPU occlusion
 * culling's, and those that draw the project's own effect with the engine's. The project's worker
 * holds the same list, `tests/fixtures/fresh-project/public/sw.js`.
 */
const CACHED_FEATURES = ['sprites', 'ao', 'color_copy', 'occlusion', 'effect_groups'];

/**
 * The project's service worker caches the page and the files of the build's list on the first
 * visit. Then the server stops, and the page must load again from the cache alone: isolated, with
 * the threaded engine and the shaders of the features that its start draws, and with no failed
 * request but the worker's own check of the list. The cache must hold the page, the start's files
 * and those features' files, and no other feature's. The start holds the renderers of both GPU
 * paths, and the page must also start offline on the path that its first visit did not draw with.
 */
async function playsOffline(dist: string): Promise<void> {
	console.log('\nPlay offline after the first visit');
	const list = JSON.parse(readFileSync(join(dist, FILES_LIST), 'utf8')) as OfflineFiles;
	const used = [...new Set(CACHED_FEATURES.flatMap((feature) => list.features[feature] ?? []))];
	for (const feature of CACHED_FEATURES) {
		const files = list.features[feature] ?? [];
		if (files.length === 0 || files.some((file) => list.start.includes(file)))
			throw new Error(
				`${FILES_LIST} does not list the ${feature} shaders as a feature of their own`,
			);
	}
	for (const path of ['webgpu', 'webgl2'])
		if (!list.start.some((file) => new RegExp(`/${path}-renderers-[\\w-]+\\.js$`).test(file)))
			throw new Error(`${FILES_LIST} leaves the ${path} renderers out of the start`);
	await withBrowser(dist, true, async (browser, server) => {
		const page = await browser.newPage();
		const errors = pageErrors(page);
		await page.goto(server.url.href);
		const first = await startOf(page, 'the first visit', errors);
		if (first.start !== 'threaded' || !first.isolated)
			throw new Error(`the first visit did not start the threaded engine: ${first.start}`);
		const cached = await page.evaluate(async () => {
			const { navigator, caches } = globalThis as unknown as PageGlobals;
			await navigator.serviceWorker.ready;
			const names = await caches.keys();
			const keys = await Promise.all(names.map(async (name) => (await caches.open(name)).keys()));
			return keys.flat().map((request) => new URL(request.url).pathname.slice(1));
		});
		const expected = ['', ...list.start, ...used].sort();
		if (JSON.stringify(cached.sort()) !== JSON.stringify(expected))
			throw new Error(
				`the service worker cached ${cached.length} files, not the ${expected.length} of the page, the start and the features its start draws`,
			);
		server.stop(true);
		const failed: string[] = [];
		/** True once the page asks for a GPU path of its own. */
		let forced = false;
		// The worker's check for a newer build fails offline, as it should, and changes nothing.
		page.context().on('requestfailed', (request) => {
			if (request.url().endsWith(`/${FILES_LIST}`)) return;
			// The early script cannot read the path that the page asks for, so it starts the other
			// path's core from the cache, and the engine stops that download.
			const stopped = request.failure()?.errorText === 'net::ERR_ABORTED';
			if (forced && stopped && /\/null3d_bg-webgpu-[\w-]+\.wasm$/.test(request.url())) return;
			failed.push(request.url());
		});
		await page.reload();
		const offline = await startOf(page, 'offline', errors);
		// The first frame's shader request can fail after the start resolves, so this check is
		// given the next start's failures rather than carrying this one's into it.
		const firstPathFailed = failed.splice(0, failed.length);
		if (offline.start !== 'threaded' || !offline.isolated || firstPathFailed.length > 0)
			throw new Error(
				`offline, the page did not start the threaded engine from the cache alone: start ${offline.start}, isolated ${offline.isolated}, failed requests ${JSON.stringify(firstPathFailed)}`,
			);
		// The first visit drew with one GPU path. The cache must also start the other, which a
		// device that changes its GPU or browser between visits takes.
		if (first.tier === 'webgl2') {
			console.log('  this browser has no WebGPU, so the offline start on WebGPU is not checked');
			return;
		}
		forced = true;
		await page.goto(`${server.url.href}?path=webgl2`);
		const other = await startOf(page, 'offline on webgl2', errors);
		if (other.start !== 'threaded' || other.tier !== 'webgl2' || failed.length > 0)
			throw new Error(
				`offline, the page did not start on the GPU path that its first visit did not draw with: start ${other.start}, path ${other.tier}, failed requests ${JSON.stringify(failed)}`,
			);
		console.log(`  started offline on ${first.tier} and on webgl2`);
	});
}

/**
 * The pages that the website's build must start: demos that make their content in code, and a
 * comparison with three.js in each engine. The Low preset keeps a demo's start short on a software
 * GPU; the check is that it starts.
 */
const BUILT_PAGES = [
	'demo=instances&preset=low',
	'demo=security-camera&preset=low',
	'compare=factory&engine=null3d',
	'compare=factory&engine=threejs',
];

/**
 * A website's page that shows one demo or one comparison in a layout of its own. It imports only
 * the lists and the functions that start each, as the website does, and marks the root element
 * with how the start ended.
 */
const SITE_PAGE = {
	'index.html': [
		'<!doctype html>',
		'<html lang="en">',
		'\t<head><meta charset="utf-8" /><title>Demo</title></head>',
		'\t<body><h1></h1><canvas width="640" height="360"></canvas>',
		'\t\t<script type="module" src="./main.ts"></script></body>',
		'</html>',
		'',
	],
	'main.ts': [
		"import { COMPARISONS } from '../null3d/examples/compare/comparisons';",
		"import { DEMOS } from '../null3d/examples/demos';",
		"import { startComparison } from '../null3d/examples/lib/compare';",
		"import { startDemo } from '../null3d/examples/lib/run';",
		'',
		'const params = new URLSearchParams(location.search);',
		"const demo = DEMOS.find((candidate) => candidate.name === params.get('demo'));",
		"const comparison = COMPARISONS.find((candidate) => candidate.name === params.get('compare'));",
		'const root = document.documentElement;',
		"const canvas = document.querySelector('canvas') as HTMLCanvasElement;",
		"const shown = (title: string) => ((document.querySelector('h1') as HTMLElement).textContent = title);",
		'const started = (start: Promise<unknown>) =>',
		'\tstart.then(',
		"\t\t() => (root.dataset.demo = 'running'),",
		'\t\t(error) => (root.dataset.demo = String(error)),',
		'\t);',
		'if (demo) {',
		'\tshown(demo.title);',
		'\tstarted(startDemo({ canvas, demo }));',
		'} else if (comparison) {',
		'\tshown(comparison.title);',
		"\tconst engine = params.get('engine') === 'threejs' ? 'threejs' : 'null3d';",
		'\tstarted(startComparison({ canvas, comparison, engine }));',
		"} else root.dataset.demo = 'no demo named ' + location.search;",
		'',
	],
	'vite.config.ts': [
		"import null3d from '@null3d/vite-plugin';",
		"import { defineConfig } from 'vite';",
		'',
		'export default defineConfig({',
		"\tbase: './',",
		'\tplugins: [',
		'\t\tnull3d({',
		'\t\t\turlSwitches: true,',
		'\t\t\tshaders: {',
		'\t\t\t\tmodules: [',
		"\t\t\t\t\t'../null3d/examples/lib/map-frame.wgsl',",
		"\t\t\t\t\t'../null3d/examples/showcase/creek/ripple-light.wgsl',",
		'\t\t\t\t],',
		'\t\t\t},',
		'\t\t}),',
		'\t],',
		"\tresolve: { dedupe: ['@null3d/engine', '@null3d/controls'] },",
		// The build's report of each file's compressed size compresses every chunk again, and the
		// test never reads it.
		"\tbuild: { outDir: '../dist-site', emptyOutDir: true, reportCompressedSize: false },",
		'});',
		'',
	],
};

/** The Vite config of a build of the project with a list of permutation words, into `outDir`. */
function listedConfig(list: string, outDir: string, pipelineList?: string): string {
	const pipelines = pipelineList === undefined ? '' : `, pipelineList: '${pipelineList}'`;
	return [
		"import null3d from '@null3d/vite-plugin';",
		"import { defineConfig } from 'vite';",
		'',
		`export default defineConfig({ plugins: [null3d({ shaders: { list: '${list}' }${pipelines} })], build: { outDir: '${outDir}' } });`,
		'',
	].join('\n');
}

/** The Vite config of a build with a list of words and the WebGPU path alone, into `outDir`. */
function gpuPathsConfig(list: string, outDir: string): string {
	return [
		"import null3d from '@null3d/vite-plugin';",
		"import { defineConfig } from 'vite';",
		'',
		`export default defineConfig({ plugins: [null3d({ shaders: { list: '${list}', gpuPaths: ['webgpu'] } })], build: { outDir: '${outDir}' } });`,
		'',
	].join('\n');
}

/** The shader files that a build copied, as {@link copiedShaderFiles} counts them. */
interface CopiedShaders {
	files: number;
	bytes: number;
	/** The word of each build that the files hold. */
	words: Set<number>;
	/**
	 * The bytes of the files of the WebGL2 path: its builds and its tables of shared paragraphs,
	 * whose names carry its shading language. Most of its builds hold their programs as paragraphs
	 * of those tables, so their own text lacks the program's version line.
	 */
	webgl2Bytes: number;
}

/**
 * The engine's shader files that a build copied: their number and bytes, the word of each build
 * that they hold, and the bytes of those of the WebGL2 path. A copy keeps the shader build's own
 * form, whose lines the words come from, and the bundler's minified chunks hold none of those
 * lines. Each table of shared paragraphs holds the text of one GPU path.
 */
function copiedShaderFiles(dist: string): CopiedShaders {
	const folder = join(dist, 'assets');
	const copied = { files: 0, bytes: 0, words: new Set<number>(), webgl2Bytes: 0 };
	for (const name of readdirSync(folder)) {
		if (!name.endsWith('.js')) continue;
		const text = readFileSync(join(folder, name), 'utf8');
		const words = moduleWords(text);
		const table = name.startsWith('shader-paragraphs-') || name.startsWith('shaders-unlisted-');
		if (words.length === 0 && !table) continue;
		const bytes = Buffer.byteLength(text);
		copied.files++;
		copied.bytes += bytes;
		if (name.includes('glsl')) copied.webgl2Bytes += bytes;
		for (const word of words) copied.words.add(word);
	}
	return copied;
}

/** A pipeline list's commands, as the engine sends and stores them. */
type ListedTemplates = readonly { readonly template: number | { readonly key: string } }[];

/**
 * Runs in the page before its scripts: it keeps the commands of the pipeline list that the engine
 * hands to a worker for its builds ahead, on `__earlyCommands`.
 */
function watchEarlyBuilds(): void {
	const post = Worker.prototype.postMessage;
	const find = (value: unknown, depth: number): void => {
		if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value) || depth > 4)
			return;
		for (const [key, inner] of Object.entries(value))
			if (key === 'earlyBuilds' && inner)
				(globalThis as { __earlyCommands?: unknown }).__earlyCommands = inner.commands;
			else find(inner, depth + 1);
	};
	Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
		find(args[0], 0);
		return (post as (...args: unknown[]) => void).apply(this, args);
	} as typeof post;
}

/**
 * Fails unless the page's first visit took the shipped pipeline list of its sketch. The recording
 * ran on the dev server, so this shows that the recorder and the build name the sketch alike. The
 * list that the start then stored must name the same custom shaders as the shipped one, which shows
 * that the dev server and the build key a shader alike.
 */
async function takesShippedPipelines(page: Page, path: string): Promise<void> {
	const stored = await page
		.waitForFunction(
			() => {
				const key = Object.keys(localStorage).find((name) => name.startsWith('null3d.pipelines:'));
				return key === undefined ? undefined : localStorage.getItem(key);
			},
			undefined,
			{ timeout: PAGE_LIMIT_MS },
		)
		.then((handle) => handle.jsonValue());
	const shipped = await page.evaluate(
		() => (globalThis as { __earlyCommands?: unknown }).__earlyCommands,
	);
	const keysOf = (commands: ListedTemplates) =>
		new Set(commands.flatMap(({ template }) => (typeof template === 'number' ? [] : template.key)));
	if (!Array.isArray(shipped) || shipped.length === 0)
		throw new Error(`the first visit on ${path} built no pipeline of the shipped list ahead`);
	const keys = keysOf(shipped);
	const drawn = keysOf(
		(JSON.parse(String(stored)) as { list: { commands: ListedTemplates } }).list.commands,
	);
	const missing = [...drawn].filter((key) => !keys.has(key));
	console.log(
		`  ${path}: ${shipped.length} shipped pipelines, ${drawn.size} custom shaders drawn, ${missing.length} of them not in the shipped list`,
	);
	if (drawn.size === 0 || missing.length > 0)
		throw new Error(
			`the shipped list on ${path} names ${[...keys].join(', ')}, and the page drew ${[...drawn].join(', ')}`,
		);
}

/**
 * Records the words that the project's page draws with, with the installed command's
 * `shaders record`, then builds the project with that list. The build must copy only the builds of
 * listed words, far fewer bytes than the build without a list, and its page must start on both GPU
 * paths. A build with a list that leaves out a word the page draws with must start, draw without
 * that shader, and report the word.
 */
async function narrowsShaders(project: string, cli: string): Promise<void> {
	step('Record the shader words that the page draws with', project, cli, [
		'shaders',
		'record',
		'--page',
		'/',
		'--live',
		'/',
		'--pipelines',
		'pipeline-lists.json',
	]);
	const list = ShaderList.read(join(project, 'shader-permutations.txt'));
	writeFileSync(
		join(project, 'vite.listed.config.ts'),
		listedConfig('shader-permutations.txt', 'dist-listed', 'pipeline-lists.json'),
	);
	const vite = join(project, 'node_modules/.bin/vite');
	step('Build with the list', project, vite, ['build', '--config', 'vite.listed.config.ts']);
	const full = copiedShaderFiles(join(project, 'dist'));
	const listed = copiedShaderFiles(join(project, 'dist-listed'));
	const unlisted = [...listed.words].filter((word) => !list.holds(word));
	console.log(
		`  ${list.words.size} words: ${listed.files} shader files, ${listed.bytes.toLocaleString('en-US')} bytes, against ${full.files} files, ${full.bytes.toLocaleString('en-US')} bytes without the list`,
	);
	if (unlisted.length > 0)
		throw new Error(
			`the build with the list copied builds of words it lacks: ${unlisted.map(wordText).join(', ')}`,
		);
	if (listed.words.size === 0 || listed.bytes * 10 > full.bytes)
		throw new Error(
			`the build with the list copied ${listed.bytes} bytes of shaders, not a tenth of the ${full.bytes} without it`,
		);
	console.log('\nStart the build with the list on both GPU paths');
	await withBrowser(join(project, 'dist-listed'), true, async (browser, server) => {
		for (const path of ['webgpu', 'webgl2']) {
			const page = await browser.newPage();
			const errors = pageErrors(page);
			await page.addInitScript(watchEarlyBuilds);
			await page.goto(`${server.url.href}?path=${path}`);
			const { start, tier } = await startOf(page, `with the list on ${path}`, errors);
			if (start !== 'threaded' || !tier?.startsWith(path === 'webgpu' ? 'webgpu' : 'webgl2'))
				throw new Error(
					`the build with the list did not start on ${path}: start ${start}, tier ${tier}, page errors ${JSON.stringify(errors)}`,
				);
			await takesShippedPipelines(page, path);
			await page.close();
		}
	});
	await shipsOnePath(project, vite, listed);
	// The engine's own passes draw with the word without any bit, so the shorter list keeps that
	// word alone, and the page's scene draws with words that it lacks.
	writeFileSync(join(project, 'short-permutations.txt'), `${wordText(0)}\n`);
	writeFileSync(
		join(project, 'vite.short.config.ts'),
		listedConfig('short-permutations.txt', 'dist-short'),
	);
	step('Build with a list that lacks a word', project, vite, [
		'build',
		'--config',
		'vite.short.config.ts',
	]);
	console.log('\nStart the build whose list lacks a word');
	await withBrowser(join(project, 'dist-short'), true, async (browser, server) => {
		const page = await browser.newPage();
		const errors = pageErrors(page);
		/** The console's warnings, where the engine reports the word it draws without. */
		const warnings: string[] = [];
		page.on('console', (message) => {
			if (message.type() === 'warning') warnings.push(message.text());
		});
		await page.goto(server.url.href);
		// The page draws without the missing shader, so it starts and reports the word.
		const { start } = await startOf(page, 'the page whose list lacks a word', errors);
		const missing = await page.evaluate(
			() => (globalThis as unknown as PageGlobals).__null3dMissingWords ?? [],
		);
		const reported = missing.filter((value) => value !== 0 && list.words.has(value));
		if (reported.length === 0)
			throw new Error(
				`the page whose list lacks a word started ${start} but reported no word that the recording holds: console ${JSON.stringify(warnings.slice(0, 3))}, published ${JSON.stringify(missing.slice(0, 5))}`,
			);
		// The warning names a word that the recording holds and the shorter list lacks.
		const said = warnings.find((text) => text.includes('which the shader list lacks'));
		const word = /asks for (0x[0-9a-f]{8}), which the shader list lacks/.exec(said ?? '')?.[1];
		const named = word === undefined ? undefined : Number.parseInt(word.slice(2), 16);
		if (named !== undefined && (named === 0 || !list.words.has(named)))
			throw new Error(`the page named ${word}, which the recording does not hold`);
		console.log(`  the engine said: ${(said ?? '').slice(0, 300)}`);
	});
	await devServerWarns(project, vite, list);
}

/**
 * Builds the project with its list and the WebGPU path alone. The build must copy no WebGL2 shader
 * file, and no more bytes of shaders than the WebGPU files of the build of both paths. Its page must
 * start on WebGPU, and a page that forces WebGL2 must stop with the error that names the plugin's
 * option.
 */
async function shipsOnePath(project: string, vite: string, both: CopiedShaders): Promise<void> {
	writeFileSync(
		join(project, 'vite.webgpu.config.ts'),
		gpuPathsConfig('shader-permutations.txt', 'dist-webgpu'),
	);
	step('Build with the list and the WebGPU path alone', project, vite, [
		'build',
		'--config',
		'vite.webgpu.config.ts',
	]);
	const dist = join(project, 'dist-webgpu');
	const webgpu = copiedShaderFiles(dist);
	// The stand-in modules of the dropped path keep its name in theirs, so the text decides.
	const assets = join(dist, 'assets');
	const glsl = readdirSync(assets).filter(
		(name) =>
			name.includes('glsl') && readFileSync(join(assets, name), 'utf8').includes('#version 300 es'),
	);
	const bothWebgpu = both.bytes - both.webgl2Bytes;
	console.log(
		`  WebGPU alone: ${webgpu.files} shader files, ${webgpu.bytes.toLocaleString('en-US')} bytes, against ${both.files} files, ${both.bytes.toLocaleString('en-US')} bytes on both paths, of which ${bothWebgpu.toLocaleString('en-US')} are WebGPU's`,
	);
	if (glsl.length > 0)
		throw new Error(
			`the build that ships WebGPU alone copied ${glsl.length} WebGL2 shader files, such as ${glsl[0]}`,
		);
	if (webgpu.webgl2Bytes > 0)
		throw new Error(
			`the build that ships WebGPU alone copied ${webgpu.webgl2Bytes} bytes of the WebGL2 path's shader files`,
		);
	if (webgpu.bytes > bothWebgpu)
		throw new Error(
			`the build that ships WebGPU alone copied ${webgpu.bytes} bytes of shaders, more than the ${bothWebgpu} of WebGPU's files in the build of both paths`,
		);
	console.log('\nStart the build that ships WebGPU alone');
	await withBrowser(dist, true, async (browser, server) => {
		const page = await browser.newPage();
		const errors = pageErrors(page);
		await page.goto(server.url.href);
		const { start, tier } = await startOf(page, 'with the WebGPU path alone', errors);
		if (start !== 'threaded' || tier?.startsWith('webgpu') !== true)
			throw new Error(
				`the build that ships WebGPU alone did not start on it: start ${start}, tier ${tier}, page errors ${JSON.stringify(errors)}`,
			);
		await page.goto(`${server.url.href}?path=webgl2`);
		const refused = await within(
			page
				.waitForFunction(
					() => (globalThis as unknown as PageGlobals).document.documentElement.dataset.start,
					undefined,
					{ timeout: PAGE_LIMIT_MS },
				)
				.then((handle) => handle.jsonValue())
				.catch(() => undefined),
			PAGE_LIMIT_MS + 5_000,
			() => 'the page that forces WebGL2 neither started nor failed',
		);
		// The fix text with the option's name loads after the first error, so this start may hold
		// the code and the detail alone. The unit tests hold the message's option name.
		if (!String(refused).includes('E1308') || !String(refused).includes('WebGL2'))
			throw new Error(
				`the page that forces WebGL2 did not name the build's choice: ${String(refused).slice(0, 300)}`,
			);
		console.log(`  the engine said: ${String(refused).slice(0, 300)}`);
		await page.close();
	});
}

/**
 * Fails unless the dev server, with the list that holds only the word without any bit, names a word
 * that the page draws with and the list lacks: in the browser's console and in its own output. The
 * word must be one that the recording holds.
 */
async function devServerWarns(project: string, vite: string, list: ShaderList): Promise<void> {
	const log = join(project, 'dev-short.log');
	const server = stepInBackground(
		'Serve the project with the list that lacks a word',
		project,
		vite,
		['--config', 'vite.short.config.ts', '--port', '0', '--strictPort'],
		log,
	);
	/** The dev server's output so far. */
	const output = () => (existsSync(log) ? readFileSync(log, 'utf8') : '');
	try {
		let url: string | undefined;
		for (let k = 0; k < 600 && url === undefined; k++) {
			url = devServerAddress(output());
			if (url === undefined) await Bun.sleep(100);
		}
		if (url === undefined)
			throw new Error(`the dev server gave no address within a minute: ${output()}`);
		const browser = await launchRepoBrowser(defaultEnvironment());
		try {
			const page = await browser.newPage();
			const errors = pageErrors(page);
			const warned = new Promise<string>((resolve) => {
				page.on('console', (message) => {
					if (message.text().includes('which the shader list short-permutations.txt lacks'))
						resolve(message.text());
				});
			});
			await page.goto(url);
			const said = await within(
				warned,
				PAGE_LIMIT_MS,
				() =>
					`the dev server's page named no word that the list lacks; page errors ${JSON.stringify(errors)}`,
			);
			const word = /permutation word (0x[0-9a-f]{8})/.exec(said)?.[1];
			const value = word === undefined ? undefined : Number.parseInt(word.slice(2), 16);
			if (value === undefined || value === 0 || !list.words.has(value))
				throw new Error(`the dev server named a word that the recording lacks: ${said}`);
			const line = `null3D: / draws with the permutation word ${word}`;
			for (let k = 0; k < 100 && !output().includes(line); k++) await Bun.sleep(100);
			if (!output().includes(line))
				throw new Error(`the dev server's output does not name ${word}: ${output()}`);
			console.log(`  the console said: ${said.slice(0, 300)}`);
		} finally {
			await within(browser.close(), CLOSE_LIMIT_MS, () => 'closing').catch(() => {});
		}
	} finally {
		server.stop();
	}
}

/**
 * The website build's compiled shaders, kept between runs. The demos' custom materials each build
 * into every variant of the standard material, and the plugin compiles them in the build. An entry
 * is named by its WGSL, its path from the page, its variant spec and the compiler's version, so a
 * kept entry never serves another source or another compiler. The project's own production build
 * keeps no cache, so every run still compiles through the packed plugin. `NULL3D_NO_CACHE=1` builds
 * without it.
 */
const SITE_SHADER_CACHE = cacheDir('fresh-project-shaders');

/** The most that the kept shaders may hold: the demos' set, with room for a few changes of it. */
const SITE_SHADER_CACHE_BYTES = 4 * 1024 * 1024 * 1024;

/** The folder of the project that holds the copy of the examples, as a submodule would. */
const SUBMODULE = 'null3d';

/** The path of an examples module from the website's page, as the packed plugin's requests name it. */
const sitePath = (path: string) => `../${SUBMODULE}/${path}`;

/**
 * Copies the demos' compiled WGSL from this checkout's shader cache into the website's, under the
 * paths that its build names them by. CI's sketch-shaders job fills the checkout's cache, so the
 * website's build compiles only what that cache lacks. It copies nothing unless the packed plugin
 * holds the compiler of this checkout, which wrote the entries.
 */
async function takeCompiledDemos(project: string, site: string): Promise<void> {
	const stampIn = (plugin: string) => readCompilerStamp(join(plugin, 'dist', COMPILER_STAMP_FILE));
	const packed = stampIn(join(project, 'node_modules/@null3d/vite-plugin'));
	if (packed === undefined || packed !== stampIn(join(ROOT, 'packages/vite-plugin'))) {
		console.log(
			'\nThe packed compiler is not this checkout’s, so the website compiles every demo.',
		);
		return;
	}
	const started = performance.now();
	const { copied, left } = await copyCompiles(ROOT, ['examples'], {
		project: site,
		version: `${engineVersion(site)}:${packed}`,
		path: sitePath,
	});
	console.log(
		`\nThe website takes ${copied} compiled shaders of the demos from this checkout's cache in ${secondsSince(started)} s, and compiles the ${left} others that it needs.`,
	);
}

/**
 * Starts the build of a website's page of its own layout around a copy of the repository's examples
 * folder, as a website does that holds the repository as a submodule and installs the packages from
 * npm. The build takes the packages from the project's tarballs and reads nothing of the project's
 * own build, so it runs beside that build's start checks. It starts once the production build has
 * ended: with the two Vite builds at once, a CI runner stopped the production build, most likely
 * for lack of memory. By then the test command has run for the last time, so its dev server cannot
 * scan the copied examples.
 */
async function startSiteBuild(project: string): Promise<BackgroundStep> {
	const copy = join(project, SUBMODULE);
	cpSync(join(ROOT, 'examples'), join(copy, 'examples'), {
		recursive: true,
		filter: (source) => !source.includes('node_modules'),
	});
	copyFileSync(join(ROOT, 'tsconfig.web.base.json'), join(copy, 'tsconfig.web.base.json'));
	const site = join(project, 'site');
	mkdirSync(site);
	for (const [file, lines] of Object.entries(SITE_PAGE))
		writeFileSync(join(site, file), lines.join('\n'));
	// The page's cache folder is a link to the kept one, so the build reads and writes it in place.
	if (!cacheOff()) {
		mkdirSync(SITE_SHADER_CACHE, { recursive: true });
		mkdirSync(dirname(shaderCacheFolder(site)), { recursive: true });
		symlinkSync(SITE_SHADER_CACHE, shaderCacheFolder(site), 'dir');
		await takeCompiledDemos(project, site);
	}
	const build = stepInBackground(
		'Build a website page of the demos',
		site,
		join(project, 'node_modules/.bin/vite'),
		['build'],
		join(project, 'site-build.log'),
		{
			VITE_NULL3D_SAMPLES_BASE: './samples/',
		},
	);
	return {
		stop: build.stop,
		async finish() {
			await build.finish();
			if (!cacheOff()) pruneCacheLocked(SITE_SHADER_CACHE, SITE_SHADER_CACHE_BYTES);
		},
	};
}

/**
 * Opens the website build's page `demo`, and resolves with how its start ended. The `limitMs` alone
 * ends the wait: Playwright's own limits are off, because their errors name no page. The factory
 * comparison takes most of a minute on a slow machine with a software GPU.
 */
export async function sitePageState(
	page: Pick<Page, 'goto' | 'waitForFunction'>,
	address: string,
	demo: string,
	errors: readonly string[],
	limitMs = PAGE_LIMIT_MS,
): Promise<string | undefined> {
	return await within(
		page
			.goto(`${address}?${demo}`, { timeout: 0 })
			.then(() =>
				page.waitForFunction(
					() => (globalThis as unknown as PageGlobals).document.documentElement.dataset.demo,
					undefined,
					{ timeout: 0 },
				),
			)
			.then((handle) => handle.jsonValue()),
		limitMs,
		() =>
			`the website build's page ?${demo} neither started nor failed within ${limitMs / 1000} s; page errors: ${JSON.stringify(errors)}`,
	);
}

/** Waits for the website build, and then each page of BUILT_PAGES must start from it. */
async function startsSiteDemos(project: string, build: BackgroundStep): Promise<void> {
	await build.finish();
	console.log('\nStart demos from the website build');
	await withBrowser(join(project, 'dist-site'), false, async (browser, server) => {
		const page = await browser.newPage();
		const errors = pageErrors(page);
		for (const demo of BUILT_PAGES) {
			const started = performance.now();
			errors.length = 0;
			const state = await sitePageState(page, server.url.href, demo, errors);
			const seconds = ((performance.now() - started) / 1000).toFixed(1);
			if (state !== 'running')
				throw new Error(
					`the website build did not start ?${demo}: ${state}; page errors: ${JSON.stringify(errors)}`,
				);
			console.log(`  ?${demo}: running after ${seconds} s`);
		}
	});
}

/**
 * The folder that the packages are packed into, and the record of them that `--pack` leaves there.
 * The release guide publishes from the pack tool's own folder, so no tarball that this test built
 * with kept shaders lies there.
 */
export const PACKED = join(ROOT, 'target/test-packages');
const PACKED_RECORD = join(PACKED, 'packed.json');

/** Packs every public package, and records what it packed for the runs of the parts. */
async function pack(): Promise<PackedPackage[]> {
	console.log('Packing the public packages');
	const packed = await packPackages(ROOT, PACKED, undefined, { shaderCache: true });
	for (const { name, version, tarball } of packed) console.log(`  ${name}@${version}: ${tarball}`);
	writeFileSync(PACKED_RECORD, `${JSON.stringify(packed, null, '\t')}\n`);
	return packed;
}

/** The packages that a run with `--pack` left in `folder`, which another machine may have packed. */
export function packedIn(folder: string): PackedPackage[] {
	const record = join(folder, basename(PACKED_RECORD));
	if (!existsSync(record))
		throw new Error(`${folder} holds no packed packages. Run bun run test:packages --pack first.`);
	return (JSON.parse(readFileSync(record, 'utf8')) as PackedPackage[]).map((pkg) => ({
		...pkg,
		tarball: join(folder, basename(pkg.tarball)),
	}));
}

/** A fresh project that has installed the packed packages. */
interface Fresh {
	readonly project: string;
	readonly packed: readonly PackedPackage[];
	/** The installed command, as `bunx @null3d/cli` runs it in a project that installs the tool. */
	readonly cli: string;
}

/** Fills the empty folder `project` with the template, and installs the packed packages there. */
function installed(project: string, packed: readonly PackedPackage[]): Fresh {
	cpSync(TEMPLATE, project, { recursive: true });
	const pinned = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).devDependencies;
	const examplesPinned = JSON.parse(
		readFileSync(join(ROOT, 'examples/package.json'), 'utf8'),
	).devDependencies;
	writeFileSync(
		join(project, 'package.json'),
		`${JSON.stringify(projectManifest(packed, pinned, examplesPinned), null, '\t')}\n`,
	);
	step('Install', project, 'bun', ['install']);
	return { project, packed, cli: join(project, 'node_modules/.bin/null3d') };
}

/** The project's production build, which the starts and the builds with a list compare with. */
function buildsForProduction(project: string): void {
	step('Production build', project, join(project, 'node_modules/.bin/vite'), ['build']);
}

/** The installed command's upgrade, test and asset tool. */
function runsTheTools({ project, packed, cli }: Fresh): void {
	// The upgrade takes the version of the engine that the packages ship with.
	const engine = packed.find((pkg) => pkg.name === '@null3d/engine');
	if (!engine) throw new Error('the pack holds no @null3d/engine');
	if (existsSync(ASSET_TOOL)) upgradesManifest(project, cli, engine.version);
	else
		console.log(
			`\nSKIP upgrade: this checkout has no ${relative(ROOT, ASSET_TOOL)}. Run bun run build first.`,
		);
	step('Keep the first images as references', project, cli, ['test', '--update-references']);
	step('Match the references', project, cli, ['test']);
	// The asset tool from the tarball: its encoder, its worker and its dependencies.
	mkdirSync(join(project, 'models'));
	copyFileSync(join(ROOT, ASSET_SCENE.source), join(project, 'models/scene.glb'));
	step('Optimize a model', project, cli, ['assets', 'optimize', 'models', 'public/models']);
	const textures = readdirSync(join(project, 'public/models/textures'));
	if (!existsSync(join(project, 'public/models/scene.glb')) || textures.length !== 3)
		throw new Error(`the asset tool wrote ${textures.length} textures, not 3, or no model`);
}

/** Fails unless the production build holds each engine core and every shipped package's notices. */
function holdsCoresAndNotices({ project, packed }: Fresh): void {
	// The threaded core and the single-threaded one, each for WebGPU and for WebGL2.
	const cores = readdirSync(join(project, 'dist/assets')).filter((file) =>
		/^null3d_bg-[\w-]+\.wasm$/.test(file),
	);
	if (cores.length !== 4)
		throw new Error(`the production build holds ${cores.length} engine cores, not 4`);
	// The notices of every package that a page ships, the engine's first and each add-on's by
	// name after it. The tools' notices stay out, since a page ships none of their code.
	const notices = join(project, 'dist', NOTICES_FILE);
	const expected = packed
		.filter(
			({ folder, name }) =>
				!DEV_DEPENDENCIES.includes(name) &&
				existsSync(join(ROOT, `packages/${folder}`, 'THIRD-PARTY-NOTICES.txt')),
		)
		.sort(
			(a, b) =>
				Number(b.name === '@null3d/engine') - Number(a.name === '@null3d/engine') ||
				(a.name < b.name ? -1 : 1),
		)
		.map(({ folder }) =>
			readFileSync(join(ROOT, `packages/${folder}`, 'THIRD-PARTY-NOTICES.txt'), 'utf8').trimEnd(),
		)
		.join('\n\n');
	if (!existsSync(notices)) throw new Error(`the production build writes no ${NOTICES_FILE}`);
	if (readFileSync(notices, 'utf8') !== `${expected}\n`)
		throw new Error(`the production build's ${NOTICES_FILE} differs from the packages' notices`);
}

/** The starts of the production build: under a strict policy, and offline. */
async function startsProduction(project: string): Promise<void> {
	await startsUnderStrictPolicy(join(project, 'dist'));
	await playsOffline(join(project, 'dist'));
}

/** Builds the website's page, and starts its demos when `meanwhile` has ended too. */
async function buildsSite(project: string, meanwhile?: () => Promise<void>): Promise<void> {
	const site = await startSiteBuild(project);
	try {
		await meanwhile?.();
		await startsSiteDemos(project, site);
	} finally {
		site.stop();
	}
}

/**
 * The parts of the test, which need nothing of one another, so that CI runs each in a job of its own.
 * Each takes a project that has only installed the packages.
 */
export const PARTS: Readonly<Record<string, (fresh: Fresh) => Promise<void>>> = {
	project: async (fresh) => {
		runsTheTools(fresh);
		buildsForProduction(fresh.project);
		holdsCoresAndNotices(fresh);
		await startsProduction(fresh.project);
	},
	lists: async ({ project, cli }) => {
		buildsForProduction(project);
		await narrowsShaders(project, cli);
	},
	site: ({ project }) => buildsSite(project),
};

/** Every part in one project, with one production build, as one machine runs them. */
async function runsWhole(fresh: Fresh): Promise<void> {
	const { project, cli } = fresh;
	runsTheTools(fresh);
	buildsForProduction(project);
	holdsCoresAndNotices(fresh);
	// The builds with a list run before the site's build, so that no two Vite builds run at once.
	await narrowsShaders(project, cli);
	// The site's build needs only the installed packages, so it runs beside the start checks.
	await buildsSite(project, () => startsProduction(project));
}

/** What the command line asks for: a pack alone, one part on its packages, or the whole test. */
export function planOf(args: readonly string[]): { pack: boolean; part?: string } {
	const at = args.indexOf('--part');
	if (at < 0) return { pack: args.includes('--pack') };
	const part = args[at + 1];
	if (part === undefined || !Object.hasOwn(PARTS, part))
		throw new Error(`--part takes ${Object.keys(PARTS).join(', ')}, not ${part ?? 'nothing'}`);
	return { pack: false, part };
}

async function main(): Promise<void> {
	refuseInQuietWindow('The fresh-project test');
	const keep = process.argv.includes('--keep');
	const plan = planOf(process.argv.slice(2));
	const packed = plan.part === undefined ? await pack() : packedIn(PACKED);
	if (plan.pack) return;
	const project = mkdtempSync(join(tmpdir(), 'null3d-fresh-project-'));
	console.log(`\nThe fresh project: ${project}`);
	let passed = false;
	try {
		const fresh = installed(project, packed);
		await (plan.part === undefined ? runsWhole : PARTS[plan.part])?.(fresh);
		passed = true;
		console.log(
			`\nThe packed packages pass${plan.part === undefined ? '' : ` the ${plan.part} part`} in a fresh project (${packed.length} packages).`,
		);
	} finally {
		if (passed && !keep) rmSync(project, { recursive: true, force: true });
		else console.log(`The project stays in ${project}.`);
	}
}

if (import.meta.main) {
	try {
		await main();
		// A browser that did not close keeps the process alive.
		process.exit(0);
	} catch (e) {
		console.error(`error: ${(e as Error).message}`);
		process.exit(1);
	}
}
