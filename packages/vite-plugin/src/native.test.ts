import { describe, expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'vite';
import { fixture } from '../../../tools/lib/fixture';
import null3d from './index';
import { NATIVE_MANIFEST, type NativeManifest } from './native';

/** Every file under a folder, as paths relative to it with forward slashes. */
function filesIn(dir: string, prefix = ''): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const name = `${prefix}${entry.name}`;
		return entry.isDirectory() ? filesIn(join(dir, entry.name), `${name}/`) : [name];
	});
}

/** A native build of a project fixture, and its output folder. */
async function buildNative(
	root: string,
	options: Parameters<typeof null3d>[0] = {},
): Promise<{ out: string; manifest: NativeManifest; sketch: string; worker: string }> {
	await build({
		root,
		configFile: false,
		logLevel: 'silent',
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

describe('the native target', () => {
	it('bundles the sketch as one classic script with inlined imports, assets and a manifest', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'native/libcore.so': 'native-core',
			'node_modules/@null3d/engine/package.json': JSON.stringify({
				name: '@null3d/engine',
				type: 'module',
				exports: { './core': './core.js' },
			}),
			'node_modules/@null3d/engine/core.js': `export const wasmUrl = new URL('./dist/wasm/single/null3d_bg.wasm', import.meta.url);
export const glueUrl = new URL('./dist/wasm/single/null3d.js', import.meta.url);
`,
			'node_modules/@null3d/engine/dist/wasm/single/null3d.js': `export const coreUrl = new URL('./null3d_bg.wasm', import.meta.url);
export const answer = 42;
`,
			'node_modules/@null3d/engine/dist/wasm/single/null3d_bg.wasm': 'wasm-core',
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
					'@null3d/engine/dist/wasm/single/null3d_bg.wasm': 'native/libcore.so',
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
		expect(glueText).not.toContain('null3d_bg.wasm');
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
				wasm: 'dist/wasm/single/null3d_bg.wasm',
				native: 'native/libcore.so',
				source: 'native/libcore.so',
			},
		]);
		expect(manifest.assets).toContain('sketch.js');
		expect(manifest.assets).toContain('worker.js');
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
});
