import { describe, expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'vite';
import { scaledBudget } from '../../../tests/lib/run-budget.ts';
import { fixture } from '../../../tools/lib/fixture';
import { normalizeNativeSourceMap } from '../../../tools/lib/native-source-map.ts';
import { compileShaders } from '../../../tools/lib/packages';
import { sourceResolve } from '../../../tools/lib/source-condition';
import { log as nativeLog } from '../../engine/src/host/services/log.native.ts';
import { SourceMapRemapper } from '../../engine/src/host/source-map.ts';
import { runningTasks } from '../../engine/src/host/task-watch.ts';
import type { HostLogLevel, NativeHostHooks } from '../../engine/src/host/types.ts';
import null3d from './index';
import { NATIVE_MANIFEST, type NativeManifest, unsupportedApi } from './native';

/** Every file under a folder, as paths relative to it with forward slashes. */
function filesIn(dir: string, prefix = ''): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const name = `${prefix}${entry.name}`;
		return entry.isDirectory() ? filesIn(join(dir, entry.name), `${name}/`) : [name];
	});
}

const ENGINE_ROOT = join(import.meta.dirname, '../../engine');
const engineText = (path: string): string => readFileSync(join(ENGINE_ROOT, path), 'utf8');
const ENGINE_EXPORTS = (JSON.parse(engineText('package.json')) as { exports: unknown }).exports;

/** A native build of a project fixture, and its output folder. */
async function buildNative(
	root: string,
	options: Parameters<typeof null3d>[0] = {},
): Promise<{ out: string; manifest: NativeManifest; sketch: string; worker: string }> {
	await build({
		root,
		configFile: false,
		logLevel: 'silent',
		resolve: sourceResolve,
		build: { minify: false },
		plugins: [
			null3d({
				native: { sketch: 'src/sketch.ts', assetBase: 'https://appassets.androidplatform.net/' },
				...options,
			}),
		],
	});
	const out = join(root, 'dist');
	const manifest = JSON.parse(readFileSync(join(out, NATIVE_MANIFEST), 'utf8')) as NativeManifest;
	const sketch = readFileSync(join(out, 'sketch.js'), 'utf8');
	const worker = existsSync(join(out, 'worker.js'))
		? readFileSync(join(out, 'worker.js'), 'utf8')
		: '';
	return { out, manifest, sketch, worker };
}

/** A shader that passes a value at each of some locations, and reads which face it draws. */
const passing = (count: number) => {
	const fields = Array.from({ length: count }, (_, at) => `@location(${at}) v${at}: vec4f,`);
	return `struct Passed { @builtin(position) clip: vec4f, ${fields.join(' ')} }
@vertex fn vs_main(@location(0) position: vec4f) -> Passed {
	var out: Passed;
	out.clip = position;
	return out;
}
@fragment fn fs_main(in: Passed, @builtin(front_facing) front: bool) -> @location(0) vec4f {
	return in.clip;
}
`;
};

describe('the native target', () => {
	it.each([
		[
			'a file',
			(wgsl: string) => ({
				'src/pass.wgsl': wgsl,
				'src/sketch.ts': "import pass from './pass.wgsl';\nexport default pass;\n",
			}),
		],
		[
			'a tag',
			(wgsl: string) => ({
				'src/sketch.ts': `export default /* wgsl */ \`${wgsl}\`;\n`,
			}),
		],
	])(
		'stops for a shader in %s that some phones have no room for',
		async (_where, files) => {
			const project = (count: number) =>
				fixture({
					'package.json': '{"name":"demo","private":true}',
					'node_modules/@null3d/engine/package.json': JSON.stringify({
						name: '@null3d/engine',
						type: 'module',
						exports: './index.js',
					}),
					'node_modules/@null3d/engine/index.js': 'export const createEngine = () => {};\n',
					...files(passing(count)),
				});
			await buildNative(project(13));
			// The face is the value that no phone with a small PowerVR GPU has a place for.
			await expect(buildNative(project(14))).rejects.toThrow(
				/`fs_main` needs 15 places.*offer 14.*Moto G54 5G.*its build stops here/s,
			);
		},
		scaledBudget(60_000),
	);
	it('bundles the sketch as one classic script with inlined imports, assets and a manifest', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'native/libcore.so': 'native-core',
			'node_modules/@null3d/engine/package.json': JSON.stringify({
				name: '@null3d/engine',
				type: 'module',
				exports: { './core': './core.js' },
			}),
			'node_modules/@null3d/engine/core.js': `export const wasmUrl = new URL('./dist/wasm/single/null3d_bg-webgpu.wasm', import.meta.url);
export const glueUrl = new URL('./dist/wasm/single/null3d.js', import.meta.url);
`,
			'node_modules/@null3d/engine/dist/wasm/single/null3d.js': `export const coreUrl = new URL('./null3d_bg-webgpu.wasm', import.meta.url);
export const answer = 42;
`,
			'node_modules/@null3d/engine/dist/wasm/single/null3d_bg-webgpu.wasm': 'wasm-core',
			'src/sketch.ts': `import { wasmUrl, glueUrl } from '@null3d/engine/core';
import { fromB, back } from './cycle-b';
export const options = new URL(import.meta.url).searchParams;
export const data = new URL('./data.txt', import.meta.url);
export const core = new URL('./core.wasm', import.meta.url);
export const packageCore = wasmUrl;
export const packageGlue = glueUrl;
export const worker = () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
export const task = new URL('./task.ts', import.meta.url);
export const cycle = () => [fromB(), back()];
export const lazy = () => import('./lazy.ts');
export default { options, data, core, packageCore, packageGlue, cycle };
`,
			'src/cycle-a.ts': `import { fromB } from './cycle-b';
export const value = () => fromB();
`,
			'src/cycle-b.ts': `import { value } from './cycle-a';
export const fromB = () => 2;
export const back = () => value();
export const later = () => import('./cycle-a');
`,
			'src/lazy.ts': "export const lazyValue = 3;\nexport const word = 'from-lazy';\n",
			'src/data.txt': 'hello data\n',
			'src/core.wasm': 'wasm bytes',
			'src/worker.ts': `import { fromB } from './cycle-b';
export const workerWord = 'from-worker';
export const workerData = new URL('./worker-data.txt', import.meta.url);
self.onmessage = () => fromB();
`,
			'src/worker-data.txt': 'worker data\n',
			'src/task.ts': "export const taskWord = 'from-task';\n",
		});
		const { out, manifest, sketch, worker } = await buildNative(root, {
			native: {
				sketch: 'src/sketch.ts',
				assetBase: 'https://appassets.androidplatform.net/',
				modules: {
					'@null3d/engine/dist/wasm/single/null3d_bg-webgpu.wasm': 'native/libcore.so',
				},
			},
		});

		// One classic script with its exports and its dynamic imports inline.
		expect(sketch).toContain('https://appassets.androidplatform.net/sketch.js?');
		expect(sketch).toContain('globalThis["__null3dStartOptions"]');
		expect(sketch).toContain('var Null3dSketch = (function(exports) {');
		expect(sketch).not.toContain('import.meta');
		expect(sketch).not.toMatch(/\bimport\s*\(/);
		expect(sketch).not.toMatch(/^import\s/m);
		expect(sketch).not.toMatch(/^export\s/m);
		expect(sketch).toContain('from-lazy');
		expect(sketch).toMatch(/Promise\.resolve\(/);
		// Assets and the native module take the addresses that the sketch names.
		const data = filesIn(join(out, 'assets')).find((name) => name.startsWith('data-'));
		expect(data).toBeDefined();
		expect(sketch).toContain(`new URL(${JSON.stringify(`assets/${data}`)}, __null3dBaseUrl)`);
		expect(sketch).toContain('new URL("native/libcore.so", __null3dBaseUrl)');
		const glue = filesIn(join(out, 'assets')).find((name) => name.startsWith('null3d-'));
		expect(glue).toBeDefined();
		const glueText = readFileSync(join(out, 'assets', glue as string), 'utf8');
		expect(glueText).toContain('globalThis.__null3dRegister(');
		expect(glueText).toContain('new URL("native/libcore.so", __null3dBaseUrl)');
		expect(glueText).not.toContain('null3d_bg-webgpu.wasm');
		const localWasm = filesIn(join(out, 'assets')).find((name) => name.startsWith('core-'));
		expect(localWasm).toBeDefined();
		expect(sketch).toContain(`new URL(${JSON.stringify(`assets/${localWasm}`)}, __null3dBaseUrl)`);
		// The worker and task names point at the helper script and its query keys.
		const workerKey = Object.keys(manifest.workers)[0] as string;
		expect(sketch).toContain(
			`new URL("worker.js?worker=${encodeURIComponent(workerKey)}", __null3dBaseUrl)`,
		);
		const taskKey = Object.keys(manifest.tasks)[0] as string;
		expect(sketch).toContain(
			`new URL("worker.js?task=${encodeURIComponent(taskKey)}", __null3dBaseUrl)`,
		);

		// The helper script is a second classic script with the worker and task modules.
		expect(worker).toContain('https://appassets.androidplatform.net/worker.js?');
		expect(worker).toContain('globalThis.__null3dWorkers');
		expect(worker).toContain('globalThis.__null3dTaskModules');
		expect(worker).toContain('from-worker');
		expect(worker).toContain('from-task');
		const workerData = filesIn(join(out, 'assets')).find((name) => name.startsWith('worker-data-'));
		expect(workerData).toBeDefined();
		expect(worker).toContain(`new URL(${JSON.stringify(`assets/${workerData}`)}, __null3dBaseUrl)`);
		expect(manifest.assets).toContain(`assets/${workerData}`);
		expect(worker).not.toContain('import.meta');
		expect(worker).not.toMatch(/\bimport\s*\(/);

		// The manifest names the scripts, globals, entries and native module choices.
		expect(manifest.sketch).toBe('sketch.js');
		expect(manifest.worker).toBe('worker.js');
		expect(manifest.assetBase).toBe('https://appassets.androidplatform.net/');
		expect(manifest.startOptions).toBe('__null3dStartOptions');
		expect(manifest.workerName).toBe('__null3dWorkerName');
		expect(manifest.workers[workerKey]).toEqual({ query: `worker=${workerKey}` });
		expect(manifest.tasks[taskKey]).toBe(`worker.js?task=${taskKey}`);
		expect(manifest.nativeModules).toEqual([
			{
				package: '@null3d/engine',
				wasm: 'dist/wasm/single/null3d_bg-webgpu.wasm',
				native: 'native/libcore.so',
				source: 'native/libcore.so',
			},
		]);
		expect(manifest.assets).toContain('sketch.js');
		expect(manifest.assets).toContain('worker.js');
		expect(manifest.assets).toContain('worker.js.map');
		expect(manifest.assets).not.toContain(NATIVE_MANIFEST);
		expect(manifest.assets).toContain(`assets/${data}`);
		expect(manifest.assets).toContain('native/libcore.so');

		// The start options fill the script's query, and the inlined import resolves at run time.
		const load = new Function(
			`globalThis.__null3dStartOptions = "?mood=Night&dslr";\n${sketch}\nreturn Null3dSketch;`,
		) as () => {
			default: {
				options: URLSearchParams;
				data: URL;
				core: URL;
				packageCore: URL;
				packageGlue: URL;
				cycle: () => number[];
			};
			lazy: () => Promise<{ lazyValue: number; word: string }>;
		};
		const loaded = load();
		expect(loaded.default.options.get('mood')).toBe('Night');
		expect(loaded.default.options.has('dslr')).toBe(true);
		expect(loaded.default.data.href).toBe(`https://appassets.androidplatform.net/assets/${data}`);
		expect(loaded.default.core.href).toBe(
			`https://appassets.androidplatform.net/assets/${localWasm}`,
		);
		expect(loaded.default.packageCore.href).toBe(
			'https://appassets.androidplatform.net/native/libcore.so',
		);
		expect(loaded.default.packageGlue.href).toMatch(/\/assets\/null3d-[0-9a-f]{8}\.js$/);
		expect(loaded.default.cycle()).toEqual([2, 2]);
		const lazy = await loaded.lazy();
		expect(lazy.lazyValue).toBe(3);
		expect(lazy.word).toBe('from-lazy');
		delete (globalThis as { __null3dStartOptions?: string }).__null3dStartOptions;
	});

	it('runs the sketch once with its settings when it also loads a module later that it uses at once', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/state.ts': `globalThis.__stateRuns = (globalThis.__stateRuns ?? 0) + 1;
export const state = { owner: 'nobody' };`,
			'src/later.ts': `import { state } from './state';
export const owner = () => state.owner;`,
			'src/library.cjs': 'module.exports = { word: "library" };',
			'src/later-library.ts': "export { word } from './library.cjs';",
			'src/sketch.ts': `import library from './library.cjs';
import { state } from './state';
globalThis.__sketchRuns = (globalThis.__sketchRuns ?? 0) + 1;
const view = new URL(import.meta.url).searchParams.get('view');
export const task = new URL('./task.ts?view=garden', import.meta.url);
export default async () => {
	state.owner = 'sketch';
	const [named, shared, words] = await Promise.all([
		import('./state'),
		import('./later'),
		import('./later-library'),
	]);
	return [view, named.state.owner, shared.owner(), library.word, words.word];
};`,
			'src/task.ts': `import { state } from './state';
export const read = () => state.owner;
export const later = () => import('./state');`,
		});
		const { out, sketch } = await buildNative(root);
		const scripts = filesIn(out).filter((name) => name.endsWith('.js'));
		expect(scripts.sort()).toEqual(['sketch.js', 'worker.js']);
		const scope = globalThis as Record<string, unknown>;
		scope.__null3dStartOptions = '?view=harbor';
		try {
			const run = new Function(`${sketch}\nreturn Null3dSketch;`) as () => {
				default: () => Promise<string[]>;
				task: URL;
			};
			const scene = run();
			expect(await scene.default()).toEqual(['harbor', 'sketch', 'sketch', 'library', 'library']);
			expect(scene.task.searchParams.get('view')).toBe('garden');
			expect([scope.__sketchRuns, scope.__stateRuns]).toEqual([1, 1]);
		} finally {
			for (const name of ['__null3dStartOptions', '__sketchRuns', '__stateRuns'])
				delete scope[name];
		}
	});

	it('stops with the browser API name when project code uses what the platform lacks', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/sketch.ts': "export default () => document.createElement('div');\n",
		});
		await expect(buildNative(root)).rejects.toThrow(/src\/sketch\.ts uses document/);
	});

	it('stops with the browser API name when a helper worker module uses it', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/sketch.ts':
				"export const worker = () => new Worker(new URL('./worker.ts', import.meta.url));\n",
			'src/worker.ts': 'export const width = () => window.innerWidth;\n',
		});
		await expect(buildNative(root)).rejects.toThrow(/src\/worker\.ts uses window/);
	});

	it('stops with the package name when a package uses what the platform lacks', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'node_modules/@null3d/demo/package.json': JSON.stringify({
				name: '@null3d/demo',
				type: 'module',
				main: 'index.js',
			}),
			'node_modules/@null3d/demo/index.js':
				"export const store = () => localStorage.getItem('x');\n",
			'node_modules/plain-demo/package.json': JSON.stringify({
				name: 'plain-demo',
				type: 'module',
				main: 'index.js',
			}),
			'node_modules/plain-demo/index.js':
				'export const canvas = () => new OffscreenCanvas(1, 1);\n',
			'src/sketch.ts':
				"import { store } from '@null3d/demo';\nimport { canvas } from 'plain-demo';\nexport default () => [store(), canvas()];\n",
		});
		await expect(buildNative(root)).rejects.toThrow(
			/@null3d\/demo uses localStorage, which the native platform does not provide/,
		);
		await expect(buildNative(root)).rejects.toThrow(
			/plain-demo uses OffscreenCanvas, which the native platform does not provide/,
		);
	});

	it(
		'stops for a shader that a package ships compiled and some phones have no room for',
		async () => {
			const project = async (count: number, linked = false) => {
				const root = fixture({
					'package.json': '{"name":"demo","private":true}',
					'node_modules/glow/package.json': JSON.stringify({
						name: 'glow',
						type: 'module',
						main: 'lib/pass.wgsl.js',
					}),
					'node_modules/glow/src/pass.wgsl': passing(count),
					'src/sketch.ts': "import pass from 'glow';\nexport default pass;\n",
				});
				await compileShaders(root, join(root, 'node_modules/glow'));
				if (linked) {
					renameSync(join(root, 'node_modules/glow'), join(root, 'glow'));
					symlinkSync(join(root, 'glow'), join(root, 'node_modules/glow'));
				}
				return root;
			};
			await buildNative(await project(13));
			await buildNative(await project(13, true));
			for (const linked of [false, true])
				await expect(buildNative(await project(14, linked))).rejects.toThrow(
					/glow\/lib\/pass\.wgsl\.js needs 15 places.*its build stops here/s,
				);
		},
		scaledBudget(60_000),
	);

	it('ships WebGPU shaders alone even when the project asks for both paths', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'shader-permutations.ts':
				"export const LISTED_PERMUTATIONS: readonly number[] | null = null;\nexport const SHIPPED_GPU_PATHS: readonly ('webgpu' | 'webgl2')[] | null = null;\n",
			'shaders.ts': `export const glsl = () => new URL('./shaders-glsl.js', import.meta.url);
export const wgsl = () => new URL('./shaders-wgsl.js', import.meta.url);
`,
			'shaders-glsl.js': 'export const SHADERS = { test: { a: { permutation: 0, glsl: {} } } };\n',
			'shaders-wgsl.js': 'export const SHADERS = { test: { a: { permutation: 0, wgsl: {} } } };\n',
			'src/sketch.ts':
				"import { glsl, wgsl } from '../shaders';\nexport default () => [glsl(), wgsl()];\n",
		});
		const { out, sketch } = await buildNative(root, {
			shaders: { gpuPaths: ['webgpu', 'webgl2'] },
		});
		const assets = filesIn(join(out, 'assets'));
		expect(assets.some((name) => name.includes('glsl'))).toBe(false);
		expect(assets.some((name) => name.includes('wgsl'))).toBe(true);
		expect(assets.some((name) => name.startsWith('shaders-unlisted-'))).toBe(true);
		expect(sketch).not.toContain('shaders-glsl');
		// The generated shader modules register with the classic loader.
		for (const name of assets.filter(
			(asset) => asset.startsWith('shaders-') && asset.endsWith('.js'),
		)) {
			const text = readFileSync(join(out, 'assets', name), 'utf8');
			expect(text.startsWith('globalThis.__null3dRegister('), name).toBe(true);
		}
	});

	/** A project whose shader set holds full and half precision files, in a start and in a table. */
	const halfPrecisionFixture = () => {
		const device = (word: number) =>
			`export const SHADERS = { test: { a: { permutation: ${word}, wgsl: {} } } };\n`;
		return fixture({
			'package.json': '{"name":"demo","private":true}',
			'shader-permutations.ts':
				"export const LISTED_PERMUTATIONS: readonly number[] | null = null;\nexport const SHIPPED_GPU_PATHS: readonly ('webgpu' | 'webgl2')[] | null = null;\n",
			'shaders.ts': `export const start = (bits: number) =>
	bits & 8192
		? new URL('./shaders-wgsl-half.js', import.meta.url)
		: new URL('./shaders-wgsl.js', import.meta.url);
export const combined = (bits: number) =>
	bits & 8192 ? import('./shaders-wgsl-combos-bump-half') : import('./shaders-wgsl-combos-bump');
`,
			'shaders-wgsl.js': device(0),
			'shaders-wgsl-half.js': device(8192),
			'shaders-bump-wgsl.js': device(8),
			'shaders-bump-wgsl-half.js': device(8200),
			'shaders-wgsl-combos-bump.ts':
				"export const FILES = { bump: () => new URL('./shaders-bump-wgsl.js', import.meta.url) };\n",
			'shaders-wgsl-combos-bump-half.ts':
				"export const FILES = { bump: () => new URL('./shaders-bump-wgsl-half.js', import.meta.url) };\n",
			'src/sketch.ts':
				"import { combined, start } from '../shaders';\nexport default () => [start(0), combined(0)];\n",
		});
	};

	/** The names of the shader files in a build's output, without their hashes. */
	const shaderFiles = (out: string) =>
		filesIn(join(out, 'assets'))
			.filter((name) => name.startsWith('shaders-'))
			.map((name) => name.replace(/-[0-9a-f]{8}\.js$/, ''))
			.sort();

	it('leaves the half precision shaders out of an app, and says so to a start that asks for them', async () => {
		const { out } = await buildNative(halfPrecisionFixture());
		expect(shaderFiles(out)).toEqual(['shaders-bump-wgsl', 'shaders-no-half', 'shaders-wgsl']);
		const name = filesIn(join(out, 'assets')).find((file) => file.startsWith('shaders-no-half-'));
		const text = readFileSync(join(out, 'assets', name as string), 'utf8');
		let factory: (() => unknown) | undefined;
		const register = (_imports: unknown, made: () => unknown) => {
			factory = made;
		};
		new Function('globalThis', text)({ __null3dRegister: register });
		expect(factory).toThrow(/this app holds no half precision shaders/);
	});

	it('keeps the half precision shaders in an app that reads the switches of its address', async () => {
		const whole = [
			'shaders-bump-wgsl',
			'shaders-bump-wgsl-half',
			'shaders-wgsl',
			'shaders-wgsl-half',
		];
		const { out } = await buildNative(halfPrecisionFixture(), { urlSwitches: true });
		expect(shaderFiles(out)).toEqual(whole);
		const { out: without } = await buildNative(halfPrecisionFixture(), { urlSwitches: false });
		expect(shaderFiles(without)).not.toEqual(whole);
	});

	it('resolves host service imports to their native files for sketch and helper scripts', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'node_modules/@null3d/engine/package.json': JSON.stringify({
				name: '@null3d/engine',
				type: 'module',
				exports: ENGINE_EXPORTS,
			}),
			'node_modules/@null3d/engine/src/index.ts': `export function createEngine() { return {}; }
export { setTimeout as engineSetTimeout } from './host/services/timers';
`,
			'node_modules/@null3d/engine/src/host/services/timers.ts': engineText(
				'src/host/services/timers.ts',
			),
			'node_modules/@null3d/engine/src/host/services/timers.native.ts': engineText(
				'src/host/services/timers.native.ts',
			),
			'node_modules/@null3d/engine/src/host/native-hooks.ts': engineText(
				'src/host/native-hooks.ts',
			),
			'node_modules/@null3d/engine/src/host/types.ts': engineText('src/host/types.ts'),
			'node_modules/@null3d/engine/dist/wasm/threaded/null3d.js': 'export const core = 1;\n',
			'node_modules/@null3d/engine/dist/wasm/threaded/null3d_bg-webgpu.wasm':
				'wasm-threaded-webgpu',
			'node_modules/@null3d/engine/dist/wasm/threaded/null3d_bg-webgl2.wasm':
				'wasm-threaded-webgl2',
			'node_modules/@null3d/engine/dist/wasm/single/null3d.js': 'export const core = 1;\n',
			'node_modules/@null3d/engine/dist/wasm/single/null3d_bg-webgpu.wasm': 'wasm-single-webgpu',
			'node_modules/@null3d/engine/dist/wasm/single/null3d_bg-webgl2.wasm': 'wasm-single-webgl2',
			'src/sketch.ts': `import { engineSetTimeout } from '@null3d/engine';
export default {
  timer: engineSetTimeout,
  worker: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
};
`,
			'src/worker.ts': `import { queueMicrotask } from '@null3d/engine/host/services/timers';
export const enqueue = queueMicrotask;
`,
		});
		const { sketch, worker } = await buildNative(root);
		expect(sketch).toContain('setTimeout expects a function');
		expect(sketch).not.toContain('globalThis.setTimeout');
		expect(worker).toContain('queueMicrotask expects a function');
		expect(worker).not.toContain('globalThis.queueMicrotask');

		await build({
			root,
			configFile: false,
			logLevel: 'silent',
			resolve: sourceResolve,
			plugins: [null3d()],
			build: {
				outDir: 'web-dist',
				emptyOutDir: true,
				minify: false,
				lib: {
					entry: join(root, 'src/sketch.ts'),
					formats: ['es'],
					fileName: 'web',
				},
			},
		});
		const webDir = join(root, 'web-dist');
		const webText = filesIn(webDir)
			.filter((name) => /\.m?js$/.test(name))
			.map((name) => readFileSync(join(webDir, name), 'utf8'))
			.join('\n');
		expect(webText).toContain('globalThis.setTimeout');
		expect(webText).not.toContain('setTimeout expects a function');
		expect(webText).not.toContain('queueMicrotask expects a function');
	});

	it('shows the tasks of a native sketch to the page, with the task hook of the web underneath', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'node_modules/@null3d/engine/package.json': JSON.stringify({
				name: '@null3d/engine',
				type: 'module',
				exports: ENGINE_EXPORTS,
			}),
			'node_modules/@null3d/engine/src/index.ts': `export function createEngine() { return {}; }
export { runTask } from './shared/run-task';
`,
			'node_modules/@null3d/engine/src/shared/run-task.ts':
				"export const runTask = async (task: unknown, input: unknown) => ['ran', task, input];\n",
			'node_modules/@null3d/engine/src/shared/run-task.native.ts': engineText(
				'src/shared/run-task.native.ts',
			),
			'node_modules/@null3d/engine/src/host/task-watch.ts': engineText('src/host/task-watch.ts'),
			'node_modules/@null3d/engine/dist/wasm/threaded/null3d.js': 'export const core = 1;\n',
			'node_modules/@null3d/engine/dist/wasm/threaded/null3d_bg-webgpu.wasm': 'wasm-threaded',
			'node_modules/@null3d/engine/dist/wasm/single/null3d.js': 'export const core = 1;\n',
			'node_modules/@null3d/engine/dist/wasm/single/null3d_bg-webgpu.wasm': 'wasm-single',
			'src/sketch.ts': "import { runTask } from '@null3d/engine';\nexport default { runTask };\n",
		});
		const { sketch } = await buildNative(root);
		const { runTask } = (
			new Function(`${sketch}\nreturn Null3dSketch;`) as () => {
				default: { runTask: (task: unknown, input: unknown) => Promise<unknown> };
			}
		)().default;
		const answer = runTask('pack', 1);
		expect(runningTasks()).toBe(1);
		expect(await answer).toEqual(['ran', 'pack', 1]);
		expect(runningTasks()).toBe(0);
	});

	it('substitutes native decoder wrappers and routes decoder wasm addresses to hooks', async () => {
		const exportsMap = {
			'./scene/gltf-meshopt': {
				'null3d-source': './src/scene/gltf-meshopt.ts',
				default: './scene/gltf-meshopt.js',
			},
			'./scene/ktx2-transcode': {
				'null3d-source': './src/scene/ktx2-transcode.ts',
				default: './scene/ktx2-transcode.js',
			},
			'./scene/level-meshopt': {
				'null3d-source': './src/scene/level-meshopt.ts',
				default: './scene/level-meshopt.js',
			},
			'./scene/gltf': {
				'null3d-source': './src/scene/gltf.ts',
				default: './scene/gltf.js',
			},
		};
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'node_modules/@null3d/engine/package.json': JSON.stringify({
				name: '@null3d/engine',
				type: 'module',
				exports: exportsMap,
			}),
			'node_modules/@null3d/engine/src/scene/gltf-meshopt.ts': `export const decoderUrl = new URL('../../vendor/meshopt/meshopt_decoder.wasm', import.meta.url);
export function meshoptDecoder() { return 'web-gltf-meshopt'; }
`,
			'node_modules/@null3d/engine/src/scene/gltf-meshopt.native.ts': `export const decoderUrl = new URL('../../vendor/meshopt/meshopt_decoder.wasm', import.meta.url);
export function meshoptDecoder() { return 'native-gltf-meshopt'; }
`,
			'node_modules/@null3d/engine/src/scene/ktx2-transcode.ts': `export const decoderUrl = new URL('../../vendor/basis/basis_transcoder.wasm', import.meta.url);
export function run() { return 'web-ktx2'; }
`,
			'node_modules/@null3d/engine/src/scene/ktx2-transcode.native.ts': `export const decoderUrl = new URL('../../vendor/basis/basis_transcoder.wasm', import.meta.url);
export function run() { return 'native-ktx2'; }
`,
			'node_modules/@null3d/engine/src/scene/level-meshopt.ts': `export const decoderUrl = new URL('../../vendor/meshopt/meshopt_simplifier.wasm', import.meta.url);
export function levelMeshopt() { return 'web-level-meshopt'; }
`,
			'node_modules/@null3d/engine/src/scene/level-meshopt.native.ts': `export const decoderUrl = new URL('../../vendor/meshopt/meshopt_simplifier.wasm', import.meta.url);
export function levelMeshopt() { return 'native-level-meshopt'; }
`,
			'node_modules/@null3d/engine/src/scene/gltf.ts': `export const dracoUrl = new URL('../../vendor/draco/draco_decoder_gltf.wasm', import.meta.url);
export function startGltfWorker() {
  return new Worker(new URL('../workers/gltf-worker.ts', import.meta.url), { type: 'module' });
}
`,
			'node_modules/@null3d/engine/src/workers/gltf-worker.ts': `import { decoderUrl, meshoptDecoder } from '../scene/gltf-meshopt';
export const workerUrls = [decoderUrl];
export const workerDecoder = meshoptDecoder;
`,
			'node_modules/@null3d/engine/vendor/meshopt/meshopt_decoder.wasm': 'wasm-decoder',
			'node_modules/@null3d/engine/vendor/meshopt/meshopt_simplifier.wasm': 'wasm-simplifier',
			'node_modules/@null3d/engine/vendor/basis/basis_transcoder.wasm': 'wasm-basis',
			'node_modules/@null3d/engine/vendor/draco/draco_decoder_gltf.wasm': 'wasm-draco',
			'src/sketch.ts': `import { decoderUrl as meshoptUrl, meshoptDecoder } from '@null3d/engine/scene/gltf-meshopt';
import { decoderUrl as ktx2Url, run } from '@null3d/engine/scene/ktx2-transcode';
import { decoderUrl as levelUrl, levelMeshopt } from '@null3d/engine/scene/level-meshopt';
import { dracoUrl, startGltfWorker } from '@null3d/engine/scene/gltf';
export default {
  meshoptUrl,
  meshoptDecoder,
  ktx2Url,
  run,
  levelUrl,
  levelMeshopt,
  dracoUrl,
  worker: () => startGltfWorker(),
};
`,
		});
		const { out, sketch, worker, manifest } = await buildNative(root);
		expect(sketch).toContain('native-gltf-meshopt');
		expect(sketch).toContain('native-ktx2');
		expect(sketch).toContain('native-level-meshopt');
		expect(sketch).not.toContain('web-gltf-meshopt');
		expect(sketch).not.toContain('web-ktx2');
		expect(sketch).not.toContain('web-level-meshopt');
		expect(sketch).toContain('native/decoders/meshopt_decoder');
		expect(sketch).toContain('native/decoders/basis_transcoder');
		expect(sketch).toContain('native/decoders/meshopt_simplifier');
		expect(sketch).not.toContain('meshopt_decoder.wasm');
		expect(sketch).not.toContain('basis_transcoder.wasm');
		expect(sketch).not.toContain('meshopt_simplifier.wasm');
		// Helper workers select the native decoder wrapper too.
		expect(worker).toContain('native-gltf-meshopt');
		expect(worker).not.toContain('web-gltf-meshopt');
		expect(worker).toContain('native/decoders/meshopt_decoder');
		expect(worker).not.toContain('meshopt_decoder.wasm');
		// Draco stays a WebAssembly file until A3, so its asset is emitted as before.
		const wasmAssets = filesIn(out).filter((name) => name.endsWith('.wasm'));
		expect(wasmAssets).toHaveLength(1);
		expect(wasmAssets[0]).toContain('draco_decoder_gltf-');
		expect(manifest.assets.filter((name) => name.endsWith('.wasm'))).toEqual(wasmAssets);
	});

	it('bundles the engine runtime with live worker and core glue references', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'native/libcore.so': 'native-core',
			'node_modules/@null3d/engine/package.json': JSON.stringify({
				name: '@null3d/engine',
				type: 'module',
				exports: { '.': './index.js', './package.json': './package.json' },
			}),
			'node_modules/@null3d/engine/index.js': `export { defineSketch } from './sketch.js';
export { createEngine } from './page/engine.js';
`,
			'node_modules/@null3d/engine/host/native-page.js': `export function createNativePageEngine(createEngine) {
  return async (options) => createEngine(options);
}
`,
			'node_modules/@null3d/engine/sketch.js': `export function defineSketch(setup) { return { setup, options: {} }; }
`,
			'node_modules/@null3d/engine/page/engine.js': `import { loadGlue } from '../shared/core.js';
import { loadModel, loadPanorama } from '../scene/assets.js';
export function startSketchWorker() { return new Worker(new URL('../workers/sketch-worker.ts', import.meta.url)); }
export function startRenderWorker() { return new Worker(new URL('../workers/render-worker.ts', import.meta.url)); }
export function createEngine() { return [loadGlue, loadModel, loadPanorama, startSketchWorker, startRenderWorker]; }
`,
			'node_modules/@null3d/engine/shared/core.js': `export const builds = {
  threaded: { glue: new URL('../dist/wasm/threaded/null3d.js', import.meta.url), wasm: new URL('../dist/wasm/threaded/null3d_bg-webgpu.wasm', import.meta.url) },
  single: { glue: new URL('../dist/wasm/single/null3d.js', import.meta.url), wasm: new URL('../dist/wasm/single/null3d_bg-webgpu.wasm', import.meta.url) },
};
export function loadGlue(kind) { return builds[kind]; }
`,
			'node_modules/@null3d/engine/dist/wasm/threaded/null3d.js': `export const coreUrl = new URL('./null3d_bg-webgpu.wasm', import.meta.url);
export const build = 'threaded';
`,
			'node_modules/@null3d/engine/dist/wasm/threaded/null3d_bg-webgpu.wasm': 'wasm-threaded',
			'node_modules/@null3d/engine/dist/wasm/single/null3d.js': `export const coreUrl = new URL('./null3d_bg-webgpu.wasm', import.meta.url);
export const build = 'single';
`,
			'node_modules/@null3d/engine/dist/wasm/single/null3d_bg-webgpu.wasm': 'wasm-single',
			'node_modules/@null3d/engine/scene/assets.js': `export async function loadModel() {
  const { startGltfWorker } = await import('./gltf.js');
  return startGltfWorker();
}
export async function loadPanorama() {
  const { startPanoramaWorker } = await import('./panorama.js');
  return startPanoramaWorker();
}
`,
			'node_modules/@null3d/engine/scene/gltf.js': `export function startGltfWorker() {
  return new Worker(new URL('../workers/gltf-worker.ts', import.meta.url), { type: 'module' });
}
`,
			'node_modules/@null3d/engine/scene/panorama.js': `export function startPanoramaWorker() {
  return new Worker(new URL('../workers/panorama-worker.ts', import.meta.url), { type: 'module' });
}
`,
			'node_modules/@null3d/engine/workers/gltf-worker.ts':
				"export const worker = 'gltf-worker-code';\n",
			'node_modules/@null3d/engine/host/worker.ts':
				'export function installNativeWorkerScope() { globalThis.__hostInstalled = true; }\n',
			'node_modules/@null3d/engine/host/page.ts': 'globalThis.__pageBootstrap = true;\n',
			'node_modules/@null3d/engine/workers/panorama-worker.ts':
				"export const worker = 'panorama-worker-code';\n",
			'node_modules/@null3d/engine/workers/sketch-worker.ts':
				"export const worker = 'sketch-worker-code';\n",
			'node_modules/@null3d/engine/workers/render-worker.ts':
				"export const worker = 'render-worker-code';\n",
			'src/sketch.ts': `import { defineSketch } from '@null3d/engine';
globalThis.__sketchLoaded = globalThis.__pageBootstrap;
export default defineSketch(() => ({}));
`,
		});
		const { out, manifest, sketch, worker } = await buildNative(root, {
			native: {
				sketch: 'src/sketch.ts',
				assetBase: 'https://appassets.androidplatform.net/',
				modules: {
					'@null3d/engine/dist/wasm/threaded/null3d_bg-webgpu.wasm': 'native/libcore.so',
					'@null3d/engine/dist/wasm/single/null3d_bg-webgpu.wasm': 'native/libcore.so',
				},
			},
		});
		expect(sketch).toContain('createEngine');
		expect(sketch).toContain('createNativePageEngine');
		expect(sketch).toMatch(/createNativePageEngine\(createEngine\$?\d*\)/);
		expect(sketch).toContain('loadGlue');
		expect(sketch).toContain('loadModel');
		expect(sketch).toContain('__pageBootstrap = true');
		expect(sketch).toContain('__sketchLoaded = globalThis.__pageBootstrap');
		expect(sketch.indexOf('__pageBootstrap = true')).toBeLessThan(
			sketch.indexOf('__sketchLoaded = globalThis.__pageBootstrap'),
		);
		const workerKeys = Object.keys(manifest.workers);
		expect(workerKeys.some((key) => key.startsWith('gltf-worker-'))).toBe(true);
		expect(workerKeys.some((key) => key.startsWith('panorama-worker-'))).toBe(true);
		expect(workerKeys.some((key) => key.startsWith('sketch-worker-'))).toBe(false);
		expect(workerKeys.some((key) => key.startsWith('render-worker-'))).toBe(false);
		for (const key of workerKeys)
			expect(sketch).toContain(
				`new URL("worker.js?worker=${encodeURIComponent(key)}", __null3dBaseUrl)`,
			);
		// The non-helper engine workers are replaced with a clear native error, not a worker entry.
		expect(sketch).toContain('does not start the engine');
		expect(worker).toContain('gltf-worker-code');
		expect(worker).toContain('panorama-worker-code');
		expect(worker).toContain('__pageBootstrap = true');
		expect(worker).toContain('__hostInstalled');
		expect(worker.indexOf('__pageBootstrap = true')).toBeLessThan(
			worker.indexOf('__hostInstalled'),
		);
		expect(worker.indexOf('__hostInstalled')).toBeLessThan(
			worker.indexOf('globalThis.__null3dWorkers'),
		);
		expect(worker).not.toContain('sketch-worker-code');
		// Both core glue assets survive and are referenced by the sketch script.
		const glues = filesIn(join(out, 'assets')).filter((name) => name.startsWith('null3d-'));
		expect(glues.length).toBe(2);
		for (const glue of glues) {
			expect(sketch).toContain(`assets/${glue}`);
			const glueText = readFileSync(join(out, 'assets', glue), 'utf8');
			expect(glueText).toContain('new URL("native/libcore.so", __null3dBaseUrl)');
			expect(glueText).not.toContain('null3d_bg-webgpu.wasm');
		}
		expect(manifest.nativeModules).toHaveLength(2);
		expect(manifest.nativeModules).toEqual(
			expect.arrayContaining([
				{
					package: '@null3d/engine',
					wasm: 'dist/wasm/single/null3d_bg-webgpu.wasm',
					native: 'native/libcore.so',
					source: 'native/libcore.so',
				},
				{
					package: '@null3d/engine',
					wasm: 'dist/wasm/threaded/null3d_bg-webgpu.wasm',
					native: 'native/libcore.so',
					source: 'native/libcore.so',
				},
			]),
		);
		// The runtime exports work and the built sketch is registered for loadSketch by address.
		const loaded = new Function(`${sketch}\nreturn Null3dSketch;`)() as {
			createEngine: unknown;
			default: { setup: unknown };
		};
		expect(typeof loaded.createEngine).toBe('function');
		expect(typeof loaded.default.setup).toBe('function');
		const built = (globalThis as { __null3dBuiltModules?: Record<string, unknown> })
			.__null3dBuiltModules;
		expect(built?.['https://appassets.androidplatform.net/sketch.js']).toBeDefined();
		delete (globalThis as { __null3dBuiltModules?: unknown }).__null3dBuiltModules;
	});

	it('rewrites only real import.meta.url expressions and new URL calls', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/data.txt': 'hello\n',
			'src/sketch.ts': `export const doubleQuoted = "new URL('./data.txt', import.meta.url)";
export const singleQuoted = 'use import.meta.url here and new URL("./data.txt", import.meta.url)';
export const templateText = \`new URL('./data.txt', import.meta.url) and import.meta.url\`;
export const templateValue = \`value \${new URL(import.meta.url).pathname} end\`;
// import.meta.url and new URL('./data.txt', import.meta.url) in a comment
export const options = new URL(import.meta.url).searchParams;
export const data = new URL('./data.txt', import.meta.url);
export default doubleQuoted;
`,
		});
		const { sketch } = await buildNative(root);
		const loaded = new Function(
			`globalThis.__null3dStartOptions = "?mood=Night";\n${sketch}\nreturn Null3dSketch;`,
		)() as {
			doubleQuoted: string;
			singleQuoted: string;
			templateText: string;
			templateValue: string;
			options: URLSearchParams;
			data: URL;
		};
		expect(loaded.doubleQuoted).toBe("new URL('./data.txt', import.meta.url)");
		expect(loaded.singleQuoted).toBe(
			'use import.meta.url here and new URL("./data.txt", import.meta.url)',
		);
		expect(loaded.templateText).toBe("new URL('./data.txt', import.meta.url) and import.meta.url");
		expect(loaded.templateValue).toBe('value /sketch.js end');
		expect(loaded.options.get('mood')).toBe('Night');
		expect(loaded.data.href).toMatch(
			/^https:\/\/appassets\.androidplatform\.net\/assets\/data-[0-9a-f]{8}\.txt$/,
		);
		// The comment and string forms are still present as written; no expression was corrupted.
		expect(sketch).not.toContain('use __null3dBaseUrl here');
		expect(sketch).toContain("new URL('./data.txt', import.meta.url)");
		delete (globalThis as { __null3dStartOptions?: string }).__null3dStartOptions;
	});

	it('omits workers, tasks, assets and API stops from tree-shaken code', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/m.ts': `export function used() { return 'used'; }
export function deadWorker() { return new Worker(new URL('./dead.ts', import.meta.url)); }
export function deadTask() { return new URL('./dead-task.ts', import.meta.url); }
export function deadData() { return new URL('./dead.txt', import.meta.url); }
export function deadMissing() { return new URL('./missing.txt', import.meta.url); }
export function deadApi() { return document.createElement('div'); }
`,
			'src/dead.ts': "export const dead = 'dead';\n",
			'src/dead-task.ts': "export const deadTask = 'dead-task';\n",
			'src/dead.txt': 'dead data\n',
			'src/sketch.ts': `import { used } from './m';
export const keep = used;
export default keep;
`,
		});
		// The re-exported dead functions are still tree-shaken because nothing uses them.
		const { out, manifest, sketch } = await buildNative(root);
		expect(manifest.workers).toEqual({});
		expect(manifest.tasks).toEqual({});
		expect(manifest.worker).toBeNull();
		expect(existsSync(join(out, 'worker.js'))).toBe(false);
		expect(sketch).not.toContain('worker.js?worker=');
		expect(sketch).not.toContain('worker.js?task=');
		expect(
			existsSync(join(out, 'assets')) &&
				filesIn(join(out, 'assets')).some((name) => name.startsWith('dead-')),
		).toBe(false);
	});

	it('keeps URL query and hash suffixes on rewritten assets', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/data.txt': 'hello\n',
			'src/sketch.ts': `export const data = new URL('./data.txt?v=1#x', import.meta.url);
export const worker = () => new Worker(new URL('./worker.ts?v=2#w', import.meta.url));
export default data;
`,
			'src/worker.ts': "export const worker = 'worker';\n",
		});
		const { manifest, sketch } = await buildNative(root);
		const asset = filesIn(join(root, 'dist', 'assets')).find((name) => name.startsWith('data-'));
		expect(asset).toBeDefined();
		expect(sketch).toContain(`new URL("assets/${asset}?v=1#x", __null3dBaseUrl)`);
		const key = Object.keys(manifest.workers)[0] as string;
		expect(sketch).toContain(
			`new URL("worker.js?worker=${encodeURIComponent(key)}&v=2#w", __null3dBaseUrl)`,
		);
	});

	it('stops when a live literal new URL points at a missing local file', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/sketch.ts': "export const missing = new URL('./missing.txt', import.meta.url);\n",
		});
		await expect(buildNative(root)).rejects.toThrow(/missing\.txt.*does not exist/);
	});

	it('leaves external new URL addresses alone', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/sketch.ts':
				"export const remote = new URL('https://example.com/data.txt', import.meta.url);\n",
		});
		const { sketch } = await buildNative(root);
		expect(sketch).toContain('new URL("https://example.com/data.txt", __null3dBaseUrl)');
	});

	it('does not copy the project public folder into a native build', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'public/sw.js': "self.addEventListener('fetch', () => {});\n",
			'public/icon.svg': '<svg/>\n',
			'src/sketch.ts': 'export default 1;\n',
		});
		const { out, manifest } = await buildNative(root);
		expect(existsSync(join(out, 'sw.js'))).toBe(false);
		expect(existsSync(join(out, 'icon.svg'))).toBe(false);
		expect(manifest.assets).not.toContain('sw.js');
	});

	it('detects unsupported browser APIs by syntax, including bracket and destructuring forms', () => {
		expect(unsupportedApi('const s = "localStorage";')).toBeUndefined();
		expect(unsupportedApi('const s = "window.location";')).toBeUndefined();
		expect(unsupportedApi('const s = `navigator.storage and caches.open()`;')).toBeUndefined();
		expect(unsupportedApi('// document.createElement("div")\nconst x = 1;')).toBeUndefined();
		expect(unsupportedApi('export const x = navigator.storage;')).toBe('navigator.storage');
		expect(unsupportedApi('caches.open("x")')).toBe('caches');
		expect(unsupportedApi('crypto.subtle.digest("SHA-256", bytes)')).toBe('crypto.subtle');
		expect(unsupportedApi('navigator.getGamepads()')).toBe('navigator.getGamepads');
		expect(unsupportedApi("navigator['storage']")).toBe('navigator.storage');
		expect(unsupportedApi("crypto['subtle']")).toBe('crypto.subtle');
		expect(unsupportedApi('navigator["getGamepads"]()')).toBe('navigator.getGamepads');
		expect(unsupportedApi('const { storage } = navigator;')).toBe('navigator.storage');
		expect(unsupportedApi('const { subtle } = crypto;')).toBe('crypto.subtle');
		expect(unsupportedApi('const { getGamepads } = navigator;')).toBe('navigator.getGamepads');
		expect(unsupportedApi("document['createElement']('div')")).toBe('document');
		expect(unsupportedApi('const { createElement } = document;')).toBe('document');
		expect(unsupportedApi("window['innerWidth']")).toBe('window');
		expect(unsupportedApi('navigator?.storage')).toBe('navigator.storage');
		expect(unsupportedApi('globalThis.document.createElement("div")')).toBe('document');
		expect(unsupportedApi('self.localStorage')).toBe('localStorage');
		expect(unsupportedApi("globalThis['localStorage']")).toBe('localStorage');
		expect(unsupportedApi('globalThis.navigator.storage')).toBe('navigator.storage');
		expect(unsupportedApi("self['navigator']['getGamepads']()")).toBe('navigator.getGamepads');
		expect(unsupportedApi('globalThis.crypto.subtle')).toBe('crypto.subtle');
		expect(unsupportedApi('globalThis.caches.open("x")')).toBe('caches');
		expect(unsupportedApi('const { storage } = globalThis.navigator;')).toBe('navigator.storage');
		expect(unsupportedApi('const { subtle } = self.crypto;')).toBe('crypto.subtle');
		expect(unsupportedApi('const { document } = globalThis;')).toBe('document');
		expect(unsupportedApi('globalThis.console.log("document")')).toBeUndefined();
		expect(unsupportedApi('self.postMessage(1)')).toBeUndefined();
		expect(
			unsupportedApi(
				'interface A { window(batch: number): void; caches: string }\ntype B = { document: number }; type C = typeof localStorage;',
			),
		).toBeUndefined();
		expect(unsupportedApi('const visited = (window as any).flag;')).toBe('window');
		expect(
			unsupportedApi(
				'function window(x: number): number { return x; }\nexport const y = window(1);\nconst self = { flag: true };\nexport const z = self.flag;',
			),
		).toBeUndefined();
	});

	it('accepts project strings that name unsupported APIs and stops on real uses', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/sketch.ts': `export const words = 'localStorage and window.location and navigator.storage';\nexport default words;\n`,
		});
		await buildNative(root);

		const bracket = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/sketch.ts': "export const use = () => navigator['storage'];\n",
		});
		await expect(buildNative(bracket)).rejects.toThrow(/src\/sketch\.ts uses navigator\.storage/);

		const destructured = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/sketch.ts': 'export const use = () => { const { subtle } = crypto; return subtle; };\n',
		});
		await expect(buildNative(destructured)).rejects.toThrow(/src\/sketch\.ts uses crypto\.subtle/);

		const throughGlobal = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/sketch.ts': "export const use = () => self['document'].createElement('div');\n",
		});
		await expect(buildNative(throughGlobal)).rejects.toThrow(/src\/sketch\.ts uses document/);

		const throughGlobalMember = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/sketch.ts': 'export const use = () => globalThis.navigator.storage;\n',
		});
		await expect(buildNative(throughGlobalMember)).rejects.toThrow(
			/src\/sketch\.ts uses navigator\.storage/,
		);
	});
});

describe('native source maps', () => {
	it('maps built stack frames and log messages through normalized maps after chunk rewriting', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'src/message.ts': `export function probe(): Error {
	return new Error("real-map-probe");
}
`,
			'src/worker.ts': `import { probe } from './message';
export const result = probe();
`,
			'src/sketch.ts': `import { probe } from './message';
export const worker = () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
export default { probe };
`,
		});
		await build({
			root,
			configFile: false,
			logLevel: 'silent',
			resolve: sourceResolve,
			build: { minify: false, sourcemap: true },
			plugins: [
				null3d({
					native: { sketch: 'src/sketch.ts', assetBase: 'https://appassets.androidplatform.net/' },
				}),
			],
		});
		const out = join(root, 'dist');
		const manifest = JSON.parse(readFileSync(join(out, NATIVE_MANIFEST), 'utf8')) as NativeManifest;
		expect(manifest.assets).toContain('sketch.js.map');
		expect(manifest.assets).toContain('worker.js.map');

		const maps = new Map<string, string>();
		for (const script of ['sketch.js', 'worker.js']) {
			const mapPath = join(out, `${script}.map`);
			normalizeNativeSourceMap(root, mapPath);
			const text = readFileSync(mapPath, 'utf8');
			maps.set(`${script}.map`, text);
			const map = JSON.parse(text) as { sources: string[]; sourcesContent?: unknown };
			expect(map.sourcesContent).toBeUndefined();
			expect(map.sources).toContain('src/message.ts');
			for (const source of map.sources) {
				expect(source.startsWith('/')).toBe(false);
				expect(source.startsWith('../')).toBe(false);
			}
		}
		const remapper = new SourceMapRemapper((path) => maps.get(path));
		const previous = (globalThis as { __null3dHost?: unknown }).__null3dHost;
		try {
			for (const script of ['sketch.js', 'worker.js']) {
				const code = readFileSync(join(out, script), 'utf8');
				const at = code.indexOf('new Error("real-map-probe")');
				expect(at).toBeGreaterThan(-1);
				const before = code.slice(0, at);
				const line = before.split('\n').length;
				const column = at - before.lastIndexOf('\n');
				const stack = `probe@https://appassets.androidplatform.net/${script}:${line}:${column}`;
				expect(remapper.remap(stack)).toMatch(/^probe@src\/message\.ts:2:\d+$/);

				const logs: [HostLogLevel, string][] = [];
				const hooks = {
					log(level: HostLogLevel, message: string) {
						logs.push([level, message]);
					},
					readAsset(path: string) {
						const text = maps.get(path);
						if (text === undefined) throw new Error(`missing ${path}`);
						return new TextEncoder().encode(text).buffer;
					},
					utf8Decode(bytes: ArrayBuffer) {
						return new TextDecoder().decode(new Uint8Array(bytes));
					},
				} as unknown as NativeHostHooks;
				(globalThis as { __null3dHost?: unknown }).__null3dHost = hooks;
				const error = new Error('real-map-probe');
				error.stack = `Error: real-map-probe\n${stack}`;
				nativeLog('error', error);
				expect(logs).toEqual([['error', expect.stringContaining('src/message.ts:2:')]]);
			}
		} finally {
			(globalThis as { __null3dHost?: unknown }).__null3dHost = previous;
		}
	});
});
