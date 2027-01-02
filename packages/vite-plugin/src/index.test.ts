import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { basename as posixBasename } from 'node:path/posix';
import { pathToFileURL } from 'node:url';
import type { Plugin, ResolvedConfig, Rollup, UserConfig } from 'vite';
import { build, createLogger, createServer } from 'vite';
import { scaledBudget } from '../../../tests/lib/run-budget.ts';
import { DRACO_RELEASE } from '../../../tools/lib/draco-vendor';
import { fixture } from '../../../tools/lib/fixture';
import { decodeMappings } from '../../cli/src/source-names.js';
import { ENGINE_SHADERS_ENV } from './engine-shaders';
import { HOT_CLIENT_ID, PERMUTATION_WORD_EVENT, UNLISTED_WORD_EVENT } from './hot';
import null3d, {
	CORE_FILES,
	earlyCoreTag,
	FILES_LIST,
	inlineLimit,
	missingCoreFiles,
	NOTICES_FILE,
	type OfflineFiles,
	QUERY_EXTENSION_PARAM,
	queryExtensionMiddleware,
	sameOriginMiddleware,
	thirdPartyNotices,
} from './index';
import { buildSets, importOf, loadBuilds, ModuleBuilds } from './material-builds';
import { NULL3D_PACKAGE_IDS } from './null3d-packages';
import { ShaderPack } from './pack';
import { builtWords } from './shader-list';
import type { CompiledMaterial, ShaderVariant } from './shader-types';

/** The main null3D plugin, which the streamed shader plugin accompanies. */
function enginePlugin(options: Parameters<typeof null3d>[0] = {}): Plugin {
	const plugin = null3d(options).find((entry) => entry.name === 'null3d');
	if (plugin === undefined) throw new Error('the null3D plugin is missing');
	return plugin;
}

/** A project with the engine package installed, holding the given core files. */
function project(files: readonly string[]): string {
	const engine = 'node_modules/@null3d/engine';
	return fixture({
		'package.json': '{"name":"demo","private":true}',
		[`${engine}/package.json`]: JSON.stringify({
			name: '@null3d/engine',
			exports: {
				'.': './lib/index.js',
				'./wasm/*': './dist/wasm/*',
				'./package.json': './package.json',
			},
		}),
		[`${engine}/lib/index.js`]: '',
		...Object.fromEntries(files.map((file) => [`${engine}/dist/wasm/${file}`, 'x'])),
	});
}

describe('missingCoreFiles', () => {
	it('is null when the project does not install the engine', () => {
		expect(missingCoreFiles(fixture({ 'package.json': '{}' }))).toBeNull();
	});

	it('lists each core file the engine package lacks', () => {
		expect(missingCoreFiles(project([]))).toEqual([...CORE_FILES]);
		expect(missingCoreFiles(project(CORE_FILES.slice(1)))).toEqual(CORE_FILES.slice(0, 1));
		expect(missingCoreFiles(project(CORE_FILES))).toEqual([]);
	});
});

describe('the null3D package list', () => {
	it('names every published package of the scope, and no other', () => {
		const packages = join(import.meta.dir, '..', '..');
		const published = readdirSync(packages, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.flatMap((entry) => {
				const manifest = join(packages, entry.name, 'package.json');
				if (!existsSync(manifest)) return [];
				const { name, private: unpublished } = JSON.parse(readFileSync(manifest, 'utf8'));
				return typeof name === 'string' && name.startsWith('@null3d/') && unpublished !== true
					? [name]
					: [];
			})
			.sort();
		expect([...NULL3D_PACKAGE_IDS].sort()).toEqual(published);
	});
});

describe('the dependency optimizer', () => {
	it('keeps every null3D package out of the prebundle, and resolves each to one copy', () => {
		const config = (enginePlugin().config as (c: object, e: object) => UserConfig)(
			{ root: fixture({ 'package.json': '{}' }) },
			{ mode: 'development', command: 'serve' },
		);
		expect(config.optimizeDeps?.exclude).toEqual([...NULL3D_PACKAGE_IDS]);
		expect(config.resolve?.dedupe).toEqual([...NULL3D_PACKAGE_IDS]);
	});
});

describe('the version check', () => {
	/** A project that installs the engine at `version`, or with no version when undefined. */
	const engineAt = (version: string | undefined): string =>
		fixture({
			'package.json': '{"name":"demo","private":true}',
			'node_modules/@null3d/engine/package.json': JSON.stringify({
				name: '@null3d/engine',
				...(version === undefined ? {} : { version }),
			}),
		});
	/** The version of this plugin package, as the check reads it. */
	const pluginVersion = (): string =>
		JSON.parse(readFileSync(join(import.meta.dir, '..', 'package.json'), 'utf8')).version;
	/** Resolves a config for a project at `root`, as Vite does before a build or a dev server. */
	const resolved = (root: string): void => {
		resolvedPlugin(root, 'build');
	};

	it('passes through the resolved config when the plugin and the engine share a version', () => {
		expect(() => resolved(engineAt(pluginVersion()))).not.toThrow();
	});

	it('skips through the hook a project without the engine, or with a version it cannot read', () => {
		expect(() => resolved(fixture({ 'package.json': '{}' }))).not.toThrow();
		expect(() => resolved(engineAt(undefined))).not.toThrow();
		expect(() => resolved(engineAt(''))).not.toThrow();
		expect(() => resolved(engineAt('unknown'))).not.toThrow();
	});

	it('names both versions and the caches to clear through the hook when they differ', () => {
		const engine = engineAt('9.9.9');
		expect(() => resolved(engine)).toThrow(
			`@null3d/vite-plugin is version ${pluginVersion()}, but @null3d/engine is version 9.9.9`,
		);
		expect(() => resolved(engine)).toThrow(
			'delete node_modules/.vite and node_modules/.cache/null3d-shaders',
		);
	});

	it('can be turned off with NULL3D_NO_VERSION_CHECK=1 through the hook', () => {
		const before = process.env.NULL3D_NO_VERSION_CHECK;
		process.env.NULL3D_NO_VERSION_CHECK = '1';
		try {
			expect(() => resolved(engineAt('9.9.9'))).not.toThrow();
		} finally {
			if (before === undefined) delete process.env.NULL3D_NO_VERSION_CHECK;
			else process.env.NULL3D_NO_VERSION_CHECK = before;
		}
	});
});

describe('the HTTPS server', () => {
	it('serves HTTP/1.1 only, with the certificate from the certificate folder', () => {
		const root = fixture({ 'cert/cert.pem': 'CERT', 'cert/key.pem': 'KEY' });
		const plugin = enginePlugin({ https: true, certDir: 'cert' });
		const config = (plugin.config as (c: object, e: object) => UserConfig)(
			{ root },
			{ mode: 'development', command: 'serve' },
		);
		for (const server of [config.server, config.preview]) {
			const https = server?.https as { cert: Buffer; ALPNCallback: () => string };
			expect(String(https.cert)).toBe('CERT');
			expect(https.ALPNCallback()).toBe('http/1.1');
		}
	});

	it('listens on the network unless the project or the command line chooses the host', () => {
		const root = fixture({ 'cert/cert.pem': 'CERT', 'cert/key.pem': 'KEY' });
		const plugin = enginePlugin({ https: true, certDir: 'cert' });
		const hosts = (chosen: UserConfig) => {
			const config = (plugin.config as (c: object, e: object) => UserConfig)(
				{ root, ...chosen },
				{ mode: 'development', command: 'serve' },
			);
			return [config.server?.host, config.preview?.host];
		};
		expect(hosts({})).toEqual([true, true]);
		expect(hosts({ server: { host: '127.0.0.1' } })).toEqual(['127.0.0.1', '127.0.0.1']);
		expect(hosts({ server: { host: false }, preview: { host: true } })).toEqual([false, true]);
	});

	it('lets the server offer HTTP/2 when the http2 option asks for it', () => {
		const root = fixture({ 'cert/cert.pem': 'CERT', 'cert/key.pem': 'KEY' });
		const plugin = enginePlugin({ https: true, http2: true, certDir: 'cert' });
		const config = (plugin.config as (c: object, e: object) => UserConfig)(
			{ root },
			{ mode: 'development', command: 'serve' },
		);
		for (const server of [config.server, config.preview]) {
			const https = server?.https as { cert: Buffer; ALPNCallback?: () => string };
			expect(String(https.cert)).toBe('CERT');
			expect(https.ALPNCallback).toBeUndefined();
		}
	});
});

/**
 * A project whose engine entry, and the module it shares with the early script, name the core, with
 * the given files added or put in place of its own.
 */
function earlyProject(files: Readonly<Record<string, string>> = {}): string {
	const engine = 'node_modules/@null3d/engine';
	return fixture({
		'package.json': '{"name":"demo","private":true}',
		'index.html': '<script type="module" src="/main.js"></script>',
		'main.js': "import { core } from '@null3d/engine';\nconsole.log(core);\n",
		[`${engine}/package.json`]: JSON.stringify({
			name: '@null3d/engine',
			sideEffects: false,
			exports: {
				'.': './lib/index.js',
				'./early-core': './src/page/early-core.ts',
				'./wasm/*': './dist/wasm/*',
				'./package.json': './package.json',
			},
		}),
		[`${engine}/lib/index.js`]:
			"import { URL_SWITCHES } from '../src/shared/dev.ts';\nexport const core = [URL_SWITCHES, new URL('../dist/wasm/threaded/null3d_bg-webgpu.wasm', import.meta.url)];\n",
		[`${engine}/src/page/early-core.ts`]: readFileSync(
			join(import.meta.dir, '../../engine/src/page/early-core.ts'),
			'utf8',
		),
		[`${engine}/src/shared/dev.ts`]: readFileSync(
			join(import.meta.dir, '../../engine/src/shared/dev.ts'),
			'utf8',
		),
		[`${engine}/dist/wasm/threaded/null3d.js`]: 'x',
		[`${engine}/dist/wasm/threaded/null3d_bg-webgpu.wasm`]: 'x',
		[`${engine}/dist/wasm/threaded/null3d_bg-webgl2.wasm`]: 'x',
		[`${engine}/dist/wasm/single/null3d.js`]: 'x',
		[`${engine}/dist/wasm/single/null3d_bg-webgpu.wasm`]: 'x',
		[`${engine}/dist/wasm/single/null3d_bg-webgl2.wasm`]: 'x',
		...files,
	});
}

/** Every file in a folder and the folders inside it. */
function filesIn(folder: string): string[] {
	return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
		const path = join(folder, entry.name);
		return entry.isDirectory() ? filesIn(path) : [path];
	});
}

/** A source map as a test reads it. */
interface ReadMap {
	readonly file?: string;
	readonly sources: string[];
	readonly mappings: string;
}

/**
 * The source maps of a built script under `out`: the one that it holds inline, or else each map
 * file under `out` that names the script, whatever the pattern of its name.
 */
function mapsOf(out: string, script: string, code: string): ReadMap[] {
	const inline = code.match(
		/sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,(\S+)/,
	);
	if (inline) return [JSON.parse(Buffer.from(inline[1] as string, 'base64').toString('utf8'))];
	const name = script.slice(script.lastIndexOf(sep) + 1);
	return filesIn(out)
		.filter((path) => path.endsWith('.map'))
		.map((path) => JSON.parse(readFileSync(path, 'utf8')) as ReadMap)
		.filter((map) => map.file === name);
}

/**
 * The code of the built script under `out` that holds `text`, and what each of the script's maps
 * gives for the character before `text`: the source file and line, from 1, and the source column,
 * from 0.
 */
function sourceOf(
	out: string,
	text: string,
): { code: string; sources: string[]; columns: number[] } {
	const script = filesIn(out).find(
		(path) => path.endsWith('.js') && readFileSync(path, 'utf8').includes(text),
	) as string;
	const code = readFileSync(script, 'utf8');
	const at = code.indexOf(text) - 1;
	const line = code.slice(0, at).split('\n').length - 1;
	const column = at - (code.lastIndexOf('\n', at) + 1);
	const maps = mapsOf(out, script, code);
	if (maps.length === 0) throw new Error(`no source map names ${script}`);
	const segments = maps.map(
		(map) =>
			[
				map,
				decodeMappings(map.mappings)
					[line]?.filter((found) => found[0] <= column)
					.at(-1),
			] as const,
	);
	return {
		code,
		sources: segments.map(
			([map, segment]) => `${map.sources[segment?.[1] ?? -1]}:${(segment?.[2] ?? -1) + 1}`,
		),
		columns: segments.map(([, segment]) => segment?.[3] ?? -1),
	};
}

describe('the early core script', () => {
	it.each(['index.html', 'main.js'] as const)(
		'writes an early script with no imports for the %s build',
		async (input) => {
			const root = earlyProject();
			await build({
				root,
				logLevel: 'silent',
				configFile: false,
				build: {
					rolldownOptions: {
						input: join(root, input),
						preserveEntrySignatures: 'exports-only',
					},
				},
				plugins: [null3d()],
			});
			const files = filesIn(join(root, 'dist'));
			const early = files.find((path) => /early-core-[A-Za-z0-9_-]+\.js$/.test(path));
			expect(early).toBeDefined();
			const text = readFileSync(early as string, 'utf8');
			expect(text).not.toMatch(/(?:^|[;}\n])\s*import\s*(?:[{*'"]|[A-Za-z_$])/);
			expect(text).not.toMatch(/dev-[A-Za-z0-9_-]+\.js/);
		},
	);

	/** An early project whose engine loads one GPU path's renderer, which holds `renderer`. */
	const rendererProject = (renderer = 1) =>
		earlyProject({
			'node_modules/@null3d/engine/lib/render/webgpu-renderers.js': `export const renderer = ${renderer};\n`,
			'node_modules/@null3d/engine/lib/index.js':
				"import { URL_SWITCHES } from '../src/shared/dev.ts';\nexport const path = () => import('./render/webgpu-renderers.js');\nexport const core = [URL_SWITCHES, new URL('../dist/wasm/threaded/null3d_bg-webgpu.wasm', import.meta.url)];\n",
			'main.js': "import { core, path } from '@null3d/engine';\nconsole.log(core, path);\n",
		});

	it('writes the chosen path renderer files into the early script, named by its final bytes', async () => {
		const root = rendererProject();
		await build({
			root,
			logLevel: 'silent',
			configFile: false,
			build: {
				rolldownOptions: {
					input: join(root, 'main.js'),
					preserveEntrySignatures: 'exports-only',
				},
			},
			plugins: [null3d()],
		});
		const files = filesIn(join(root, 'dist'));
		const early = files.find((path) => /early-core-[A-Za-z0-9_-]+\.js$/.test(path));
		expect(early).toBeDefined();
		const text = readFileSync(early as string, 'utf8');
		expect(text).toContain('Symbol.for("null3d.start-files")');
		expect(text).toMatch(/"webgpu":\{"page":\["[^"]*webgpu-renderers-[^"]+\.js"/);
		const hash = createHash('sha256').update(text).digest('hex').slice(0, 8);
		expect((early as string).endsWith(`${sep}early-core-${hash}.js`)).toBe(true);
	});

	it.each([true, 'hidden', 'inline'] as const)(
		'gives the early script a new name when its start files change, in every file, with sourcemap %p',
		async (sourcemap) => {
			const built = async (renderer: number) => {
				const root = rendererProject(renderer);
				await build({
					root,
					logLevel: 'silent',
					configFile: false,
					build: { manifest: true, sourcemap },
					plugins: [null3d()],
				});
				const out = join(root, 'dist');
				const names = filesIn(out).map((path) => relative(out, path).split(sep).join('/'));
				const early = names.find((name) => /^assets\/early-core-[\w-]+\.js$/.test(name));
				if (early === undefined) throw new Error('the build has no early script');
				return { names, early, text: (name: string) => readFileSync(join(out, name), 'utf8') };
			};
			const first = await built(1);
			const second = await built(2);
			expect(second.early).not.toBe(first.early);
			for (const { names, early, text } of [first, second]) {
				const base = early.slice(early.lastIndexOf('/') + 1);
				const files = names.filter((name) => name.includes('early-core')).sort();
				expect(files).toEqual(sourcemap === 'inline' ? [early] : [early, `${early}.map`]);
				// No file of the build names the name that the bundler gave the script first.
				for (const name of names)
					for (const found of text(name).match(/early-core-[\w-]+\.js/g) ?? [])
						expect([name, found]).toEqual([name, base]);
				expect(text('index.html')).toContain(`src="/${early}"`);
				const list = JSON.parse(text(FILES_LIST)) as OfflineFiles;
				expect(list.start).toContain(early);
				const manifest = JSON.parse(text('.vite/manifest.json')) as Record<
					string,
					{ file: string }
				>;
				expect(Object.values(manifest).map((entry) => entry.file)).toContain(early);
				const inline =
					/sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,([A-Za-z0-9+/=]+)/.exec(
						text(early),
					)?.[1];
				const map = JSON.parse(
					inline === undefined
						? text(`${early}.map`)
						: Buffer.from(inline, 'base64').toString('utf8'),
				) as { file: string };
				expect(map.file).toBe(base);
				if (sourcemap === true) expect(text(early)).toContain(`sourceMappingURL=${base}.map`);
			}
		},
	);

	it('names two sketches of one file name apart, and each the same after its code changed', async () => {
		const names = async (first: string) => {
			const root = realpathSync(
				earlyProject({
					'a/sketch.ts': first,
					'b/sketch.ts': 'export default 3;\n',
					'main.js': `import { core } from '@null3d/engine';
const start = (sketch) => console.log(core, sketch.href);
start(new URL('./a/sketch.ts', import.meta.url));
start(new URL('./b/sketch.ts?level=2', import.meta.url));
`,
				}),
			);
			await build({ root, logLevel: 'silent', configFile: false, plugins: [null3d()] });
			const out = join(root, 'dist');
			const early = filesIn(out).find((path) => /early-core-[\w-]+\.js$/.test(path)) as string;
			const text = readFileSync(early, 'utf8');
			expect(text).not.toContain('a/sketch');
			const found = /"sketches":(\{[^}]*\})/.exec(text)?.[1] ?? '{}';
			const sketches = JSON.parse(found) as Record<string, string>;
			for (const file of Object.keys(sketches))
				expect(existsSync(join(dirname(early), file))).toBe(true);
			return sketches;
		};
		const [before, after] = [
			await names('export default 1;\n'),
			await names('export default 2;\n'),
		];
		expect(new Set(Object.values(before)).size).toBe(2);
		expect(Object.values(after).sort()).toEqual(Object.values(before).sort());
		expect(Object.keys(after).sort()).not.toEqual(Object.keys(before).sort());
	});

	it("lists a start shader file's tables beside it, which the file imports at once", async () => {
		const root = realpathSync(
			earlyProject({
				'shaders.ts': "export const glsl = () => new URL('./shaders-glsl.js', import.meta.url);\n",
				'shaders-glsl.js':
					"import { TABLE } from './shader-paragraphs-glsl.js';\nexport const value = TABLE;\n",
				'shader-paragraphs-glsl.js': 'export const TABLE = 1;\n',
				'main.js':
					"import { core } from '@null3d/engine';\nimport { glsl } from './shaders.ts';\nconsole.log(core, glsl());\n",
			}),
		);
		// The list knows a module of the engine's shader set by its folder, so the fixture stands
		// for that set.
		const before = process.env[ENGINE_SHADERS_ENV];
		process.env[ENGINE_SHADERS_ENV] = root;
		try {
			await build({ root, logLevel: 'silent', configFile: false, plugins: [null3d()] });
		} finally {
			if (before === undefined) delete process.env[ENGINE_SHADERS_ENV];
			else process.env[ENGINE_SHADERS_ENV] = before;
		}
		const out = join(root, 'dist');
		const early = filesIn(out).find((path) => /early-core-[\w-]+\.js$/.test(path)) as string;
		const manifest = JSON.parse(
			/null3d\.start-files"\)\]=\{base:import\.meta\.url,\.\.\.(\{.*\})\};/.exec(
				readFileSync(early, 'utf8'),
			)?.[1] ?? '{}',
		) as { webgl2?: { shaders?: Record<string, string[]> } };
		const files = manifest.webgl2?.shaders?.['0'] ?? [];
		expect(files).toEqual([
			expect.stringMatching(/^\.\/shader-paragraphs-glsl-[0-9a-f]{8}\.js$/),
			expect.stringMatching(/^\.\/shaders-glsl-[0-9a-f]{8}\.js$/),
		]);
		// The offline list's start holds the same files.
		const list = JSON.parse(readFileSync(join(out, FILES_LIST), 'utf8')) as OfflineFiles;
		for (const file of files) expect(list.start).toContain(`assets/${file.slice(2)}`);
	});
});

describe('earlyCoreTag', () => {
	const chunk = (fileName: string, code: string, imports: string[] = []) =>
		({ type: 'chunk', fileName, code, imports }) as unknown as Rollup.OutputChunk;
	const asset = (fileName: string) =>
		({ type: 'asset', fileName }) as unknown as Rollup.OutputAsset;
	const early = chunk(
		'assets/early-core-AbCd1234.js',
		'new URL("null3d_bg-Thr00000.wasm",import.meta.url);new URL("null3d_bg-Sgl00000.wasm",import.meta.url)',
	);
	const page = chunk('assets/page-AbCd1234.js', 'import "./engine-AbCd1234.js"', [
		'assets/engine-AbCd1234.js',
	]);
	const bundle = (engineCode: string): Rollup.OutputBundle =>
		Object.fromEntries(
			[
				early,
				page,
				chunk('assets/engine-AbCd1234.js', engineCode),
				asset('assets/null3d_bg-Thr00000.wasm'),
				asset('assets/null3d_bg-Sgl00000.wasm'),
				asset('assets/other-Xy000000.wasm'),
			].map((file) => [file.fileName, file]),
		);
	const loadsCore = bundle('fetch(new URL("null3d_bg-Thr00000.wasm",import.meta.url))');

	it('adds the early script to a page whose chunks load the core, first in its head', () => {
		expect(earlyCoreTag(early, page, loadsCore, 'tests/pages/engine.html', './')).toEqual({
			tag: 'script',
			attrs: { type: 'module', src: '../../assets/early-core-AbCd1234.js' },
			injectTo: 'head-prepend',
		});
	});

	it("gives the address from the page with a relative base, and from the base's root otherwise", () => {
		const src = (htmlFile: string, base: string) =>
			earlyCoreTag(early, page, loadsCore, htmlFile, base)?.attrs?.src;
		expect(src('index.html', './')).toBe('./assets/early-core-AbCd1234.js');
		expect(src('index.html', '')).toBe('./assets/early-core-AbCd1234.js');
		expect(src('play/index.html', '/')).toBe('/assets/early-core-AbCd1234.js');
		expect(src('index.html', 'https://cdn.example.com/game/')).toBe(
			'https://cdn.example.com/game/assets/early-core-AbCd1234.js',
		);
	});

	it('leaves out a page whose chunks load no core, or another WebAssembly file', () => {
		expect(earlyCoreTag(early, page, bundle('let x = 1'), 'index.html', '/')).toBeUndefined();
		expect(
			earlyCoreTag(
				early,
				page,
				bundle('new URL("other-Xy000000.wasm",import.meta.url)'),
				'index.html',
				'/',
			),
		).toBeUndefined();
	});
});

describe('the files for the head of a page that Vite does not build', () => {
	const ENGINE = 'node_modules/@null3d/engine';
	/**
	 * The scene of the guide to existing websites. Its sketch starts a task, and also loads later a
	 * module that it uses at once, which the plugin gives a file of its own.
	 */
	const SCENE = {
		'scene/package.json': '{"name":"scene","private":true}',
		'scene/engine-entry.ts': `export { createEngine } from '@null3d/engine';
export const SKETCH = new URL('./sketch.ts', import.meta.url);
`,
		'scene/sketch.ts': `import { scene } from './scene.ts';
export const task = new URL('./task.ts', import.meta.url);
export const later = () => import('./scene.ts');
export default scene;
`,
		'scene/scene.ts': `import { defineSketch } from '@null3d/engine';
export const scene = defineSketch(() => {});
`,
		'scene/task.ts': `import { defineTask } from '@null3d/engine';
export default defineTask(() => {});
`,
	};
	/**
	 * An engine whose page, sketch and task each use other parts of it, so the bundler splits it into
	 * chunks that import each other. The sketch's file names the core too, as the engine's own may.
	 */
	const SPLIT_ENGINE = {
		[`${ENGINE}/lib/index.js`]: `export { createEngine } from './page.js';
export { defineSketch } from './sketch.js';
export { defineTask } from './task.js';
`,
		[`${ENGINE}/lib/page.js`]: `import { register } from './register.js';
export const createEngine = () => register('engine');
`,
		[`${ENGINE}/lib/sketch.js`]: `import { register } from './register.js';
export const defineSketch = (setup) => register('sketch', setup);
`,
		[`${ENGINE}/lib/task.js`]: `import { table } from './table.js';
export const defineTask = (task) => table.push(task);
`,
		[`${ENGINE}/lib/register.js`]: `import { core } from './core.js';
import { table } from './table.js';
export const register = (...values) => table.push(core, ...values);
`,
		[`${ENGINE}/lib/table.js`]: 'export const table = (globalThis.null3dTable ??= []);\n',
		[`${ENGINE}/lib/core.js`]: `import { URL_SWITCHES } from '../src/shared/dev.ts';
export const core = [URL_SWITCHES, new URL('../dist/wasm/threaded/null3d_bg-webgpu.wasm', import.meta.url)];
`,
	};
	const EARLY = /^assets\/early-core-[\w-]{8}\.js$/;

	/** The files that a built script imports statically, directly or through others, after it. */
	function imported(folder: string, script: string): string[] {
		const scanner = new Bun.Transpiler({ loader: 'js' });
		const seen = new Set([script]);
		for (const file of seen)
			for (const { path, kind } of scanner.scanImports(readFileSync(join(folder, file), 'utf8')))
				if (kind === 'import-statement') seen.add(join(dirname(file), path));
		return [...seen].slice(1);
	}

	/** Builds `root` for production, and returns the folder that it wrote with its list of files. */
	async function built(root: string, config: UserConfig, plugins: Plugin[] = []) {
		await build({
			root,
			logLevel: 'silent',
			configFile: false,
			plugins: [...plugins, null3d()],
			...config,
		});
		const folder = resolve(root, config.build?.outDir ?? 'dist');
		const list: OfflineFiles = JSON.parse(readFileSync(join(folder, FILES_LIST), 'utf8'));
		return { folder, list };
	}

	/** Checks a list against the files that the build wrote: each one is there, in the right order. */
	function expectHead(folder: string, list: OfflineFiles, key: string, entry: string): void {
		const [first, second, ...rest] = list.head[key] ?? [];
		expect(first).toMatch(EARLY);
		expect(second).toBe(entry);
		expect(rest.toSorted()).toEqual(imported(folder, entry).sort());
		for (const file of list.head[key] ?? []) {
			expect(existsSync(join(folder, file))).toBe(true);
			expect(list.start).toContain(file);
		}
	}

	it("names the entry's files for the setup of the guide to existing websites", async () => {
		const root = join(earlyProject({ ...SPLIT_ENGINE, ...SCENE }), 'scene');
		const { folder, list } = await built(root, {
			base: './',
			build: {
				outDir: '../static/scene',
				emptyOutDir: true,
				modulePreload: false,
				rollupOptions: {
					input: { entry: 'engine-entry.ts' },
					preserveEntrySignatures: 'exports-only',
					output: { entryFileNames: 'entry.js' },
				},
			},
		});
		// The sketch, its task and the module that it also loads later are entries to the bundler too,
		// and no page loads them.
		expect(Object.keys(list.head)).toEqual(['entry.js']);
		expectHead(folder, list, 'entry.js', 'entry.js');
		expect(imported(folder, 'entry.js').length).toBeGreaterThan(1);
	});

	it.each(['./', '/', '/app/', 'https://cdn.example.com/app/'])(
		'lists each entry that loads the core, by its own name, with the base %s',
		async (base) => {
			const root = earlyProject({
				...SPLIT_ENGINE,
				'play.js': "import { createEngine } from '@null3d/engine';\ncreateEngine();\n",
				'view.js': "import { createEngine } from '@null3d/engine';\nexport { createEngine };\n",
				'late.js': "export const start = () => import('@null3d/engine');\n",
				'plain.js': 'export const title = document.title;\n',
			});
			const { folder, list } = await built(root, {
				base,
				build: {
					rollupOptions: {
						input: { play: 'play.js', view: 'view.js', late: 'late.js', plain: 'plain.js' },
						preserveEntrySignatures: 'exports-only',
						output: { entryFileNames: 'js/[name]/main.js' },
					},
				},
			});
			// A page whose script loads the engine later, or never, must not start the core's download.
			expect(Object.keys(list.head).sort()).toEqual(['js/play/main.js', 'js/view/main.js']);
			for (const key of Object.keys(list.head)) expectHead(folder, list, key, key);
		},
	);

	it('gives a page that Vite builds no list, as Vite writes its tags', async () => {
		const script = '<script type="module" src="/main.js"></script>';
		const root = earlyProject({
			...SPLIT_ENGINE,
			'main.js': "import { createEngine } from '@null3d/engine';\ncreateEngine();\n",
			'index.html': script,
			'own.html': `<script type="module">import '/main.js'; console.log('own');</script>`,
			'embed.js': "import { createEngine } from '@null3d/engine';\nexport { createEngine };\n",
		});
		const { folder, list } = await built(root, {
			base: './',
			build: {
				rollupOptions: {
					input: {
						index: join(root, 'index.html'),
						own: join(root, 'own.html'),
						embed: join(root, 'embed.js'),
					},
					preserveEntrySignatures: 'exports-only',
					output: { entryFileNames: 'js/[name].js' },
				},
			},
		});
		expect(Object.keys(list.head)).toEqual(['js/embed.js']);
		expectHead(folder, list, 'js/embed.js', 'js/embed.js');
		// Each page already names the early script, so a site that copies the page copies its tags.
		const early = posixBasename(list.head['js/embed.js']?.[0] ?? '');
		for (const page of ['index.html', 'own.html'])
			expect(readFileSync(join(folder, page), 'utf8')).toContain(early);
	});

	it('lists no files when the build has no early script', async () => {
		// An alias hides the engine's name from the step that adds the early script.
		const root = earlyProject();
		const { list } = await built(root, {
			resolve: { alias: { '@null3d/engine': join(root, ENGINE, 'lib/index.js') } },
			build: { rollupOptions: { input: 'main.js' } },
		});
		expect(list.start.length).toBeGreaterThan(0);
		expect(list.head).toEqual({});
	});

	/**
	 * A project whose page starts a worker that names `file`, and a plugin that takes the worker's
	 * copy of the file out of the page's bundle, as Vite can leave a worker's file behind.
	 */
	function lostWorkerFile(file: string, files: Readonly<Record<string, string>> = {}) {
		const root = earlyProject({
			'main.js': `import { core } from '@null3d/engine';
console.log(core, new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }));
`,
			'worker.js': `console.log(new URL('./${file}', import.meta.url));\n`,
			[file]: 'x'.repeat(8192),
			...files,
		});
		const stem = posixBasename(file).replace(/\.[^.]+$/, '');
		const lost: Plugin = {
			name: 'lost-worker-file',
			enforce: 'pre',
			generateBundle: {
				order: 'post',
				handler(_options, bundle) {
					for (const name of Object.keys(bundle))
						if (posixBasename(name).startsWith(`${stem}-`)) delete bundle[name];
				},
			},
		};
		return { root, lost };
	}

	it('keeps the lists when a file that the bundle lost joins the build', async () => {
		const { root, lost } = lostWorkerFile('table.bin');
		const { folder, list } = await built(root, { build: { rollupOptions: { input: 'main.js' } } }, [
			lost,
		]);
		const table = list.start.find((file) => file.endsWith('.bin')) as string;
		expect(existsSync(join(folder, table))).toBe(true);
		const [entry] = Object.keys(list.head) as [string];
		expectHead(folder, list, entry, entry);
	});

	it("puts an engine file that the bundle lost into its feature's group", async () => {
		// A copy of the engine's package that only the project holds, so no folder above the one
		// that runs the build finds the package for the file.
		const { root, lost } = lostWorkerFile('engine-copy/vendor/basis/basis_transcoder.wasm', {
			'engine-copy/package.json': '{"name":"@null3d/engine"}',
		});
		const { folder, list } = await built(root, { build: { rollupOptions: { input: 'main.js' } } }, [
			lost,
		]);
		const [transcoder] = list.features.ktx2 ?? [];
		expect(transcoder).toMatch(/basis_transcoder-[\w-]+\.wasm$/);
		expect(existsSync(join(folder, transcoder as string))).toBe(true);
		expect(list.start.filter((file) => file.includes('basis_transcoder'))).toEqual([]);
	});

	it('lists a file that the bundle lost when an earlier build left it in a folder that the build keeps', async () => {
		const { root, lost } = lostWorkerFile('table.bin');
		const config = { build: { emptyOutDir: false, rollupOptions: { input: 'main.js' } } };
		const first = await built(root, config, [lost]);
		const second = await built(root, config, [lost]);
		expect(first.list.start.filter((file) => file.endsWith('.bin'))).toHaveLength(1);
		expect(second.list).toEqual(first.list);
	});
});

/** A project that depends on the given null3D packages, each installed with the given notices. */
function noticesProject(packages: Record<string, string | null>): string {
	const files: Record<string, string> = {
		'package.json': JSON.stringify({
			name: 'demo',
			private: true,
			dependencies: Object.fromEntries(Object.keys(packages).map((name) => [name, '*'])),
		}),
	};
	for (const [name, notices] of Object.entries(packages)) {
		files[`node_modules/${name}/package.json`] = JSON.stringify({
			name,
			exports: { './package.json': './package.json' },
		});
		if (notices !== null) files[`node_modules/${name}/THIRD-PARTY-NOTICES.txt`] = `${notices}\n`;
	}
	return fixture(files);
}

type GenerateBundle = { handler: (this: object, o: object, b: Rollup.OutputBundle) => void };

/**
 * The plugin's hooks after Vite resolves a config for the given command and worker format, and the
 * files that it adds to `bundle`, as a build's last step.
 */
function resolvedPlugin(
	root: string,
	command: 'build' | 'serve',
	format: 'es' | 'iife' = 'es',
	bundle: Rollup.OutputBundle = {},
	plugin = enginePlugin(),
) {
	const warnings: string[] = [];
	const config = {
		command,
		root,
		base: '/',
		build: { assetsDir: 'assets', ssr: false, lib: false },
		worker: { format },
		logger: { warn: (message: string) => warnings.push(message) },
	} as unknown as ResolvedConfig;
	(plugin.configResolved as (c: ResolvedConfig) => void)(config);
	const emitted: object[] = [];
	(plugin.generateBundle as GenerateBundle).handler.call(
		{ emitFile: (file: object) => emitted.push(file) },
		{},
		bundle,
	);
	return { warnings, emitted };
}

describe('the third-party notices', () => {
	it("joins the notices of each null3D package that a page ships, the engine's first", () => {
		const root = noticesProject({
			'@null3d/physics': 'physics notices',
			'@null3d/engine': 'engine notices',
			'@null3d/controls': null,
			'@null3d/cli': 'command-line tool notices',
		});
		expect(thirdPartyNotices(root)).toBe('engine notices\n\nphysics notices\n');
		expect(thirdPartyNotices(fixture({ 'package.json': '{}' }))).toBeNull();
	});

	it('writes the notices beside the page in a production build only', () => {
		const root = noticesProject({ '@null3d/engine': 'engine notices' });
		expect(resolvedPlugin(root, 'build').emitted).toContainEqual({
			type: 'asset',
			fileName: NOTICES_FILE,
			source: 'engine notices\n',
		});
		expect(resolvedPlugin(root, 'serve').emitted).toEqual([]);
	});

	it("holds each licence and notice of the engine's third-party code word for word", () => {
		const engine = join(import.meta.dir, '../../engine');
		const notices = readFileSync(join(engine, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
		const meshopt = dirname(
			createRequire(join(engine, 'package.json')).resolve('meshoptimizer/package.json'),
		);
		for (const file of [
			join(engine, 'vendor/basis/LICENSE'),
			join(engine, 'vendor/basis/NOTICE'),
			join(engine, 'vendor/basis/LICENSE-zstd'),
			join(meshopt, 'LICENSE.md'),
		])
			expect(notices).toContain(readFileSync(file, 'utf8').trim());
		const { version } = JSON.parse(readFileSync(join(meshopt, 'package.json'), 'utf8'));
		expect(notices).toContain(`meshoptimizer ${version}`);
		// Draco's licence is the Apache License 2.0, whose text Basis Universal's section holds, and
		// whose appendix only differs in the copyright line.
		const apache = readFileSync(join(engine, 'vendor/draco/LICENSE'), 'utf8')
			.split('APPENDIX:')[0]
			?.trim() as string;
		expect(notices).toContain(apache);
		expect(notices).toContain(`Draco ${DRACO_RELEASE.version}`);
		expect(notices).toContain('Copyright 2016 The Draco Authors.');
	});
});

describe('the list of files for offline play', () => {
	it("writes the build's files beside the page, with what the worker builds hold", () => {
		const root = fixture({
			'package.json': '{}',
			'node_modules/@null3d/engine/package.json': '{"name":"@null3d/engine"}',
		});
		const plugin = enginePlugin();
		const config = (plugin.config as (c: object, e: object) => UserConfig)(
			{ root },
			{ mode: 'production', command: 'build' },
		);
		const workerFiles = (config.worker as { plugins: () => Plugin[] })
			.plugins()
			.find((plugin) => plugin.name === 'null3d:worker-files') as Plugin;
		const ktx2 = `${root}/node_modules/@null3d/engine/lib/scene/ktx2.js`;
		((workerFiles as Plugin).generateBundle as (o: object, b: object) => void)(
			{},
			{
				'assets/ktx2-b.js': {
					type: 'chunk',
					fileName: 'assets/ktx2-b.js',
					moduleIds: [ktx2],
					imports: [],
					dynamicImports: [],
				},
			},
		);
		const bundle = {
			'index.html': {
				type: 'asset',
				fileName: 'index.html',
				source: '"/assets/main-a.js"',
				originalFileNames: ['index.html'],
			},
			'assets/main-a.js': {
				type: 'chunk',
				fileName: 'assets/main-a.js',
				isEntry: true,
				code: '',
				moduleIds: [],
				imports: [],
				dynamicImports: [],
			},
			'assets/ktx2-b.js': {
				type: 'asset',
				fileName: 'assets/ktx2-b.js',
				source: '',
				originalFileNames: [],
			},
		} as unknown as Rollup.OutputBundle;
		const [list] = resolvedPlugin(root, 'build', 'es', bundle, plugin).emitted as {
			fileName: string;
			source: string;
		}[];
		expect(list?.fileName).toBe(FILES_LIST);
		const { start, features } = JSON.parse(list?.source ?? '');
		expect({ start, features }).toEqual({
			start: ['assets/main-a.js', 'index.html'],
			features: { ktx2: ['assets/ktx2-b.js'] },
		});
		expect(resolvedPlugin(root, 'serve').emitted).toEqual([]);
	});

	it.each([
		['the entry script, whose name is fixed', { 'main.js': 'console.log(2);' }],
		[
			'the page',
			{ 'index.html': '<title>Two</title><script type="module" src="/main.js"></script>' },
		],
	])("changes the list's version when only %s changes", async (_, change) => {
		const built = async (files: Record<string, string>) => {
			const root = fixture({
				'package.json': '{"name":"demo","private":true}',
				'index.html': '<title>One</title><script type="module" src="/main.js"></script>',
				'main.js': 'console.log(1);',
				...files,
			});
			await build({
				root,
				logLevel: 'silent',
				configFile: false,
				plugins: [null3d()],
				build: { rolldownOptions: { output: { entryFileNames: 'entry.js' } } },
			});
			return JSON.parse(readFileSync(join(root, 'dist', FILES_LIST), 'utf8')) as OfflineFiles;
		};
		const before = await built({});
		const after = await built(change);
		expect(after.start).toEqual(['entry.js', 'index.html']);
		expect(after.start).toEqual(before.start);
		expect(after.version).not.toBe(before.version);
	});

	it.each([false, true, 'hidden', 'inline'] as const)(
		'writes the same files from the same input when the bundler numbers its file references otherwise, with sourcemap %p',
		async (sourcemap) => {
			// The renderer gives the early script a list of start files, so the plugin names it again.
			const root = earlyProject({
				'node_modules/@null3d/engine/lib/render/webgpu-renderers.js':
					'export const renderer = 1;\n',
				'node_modules/@null3d/engine/lib/index.js':
					"import { URL_SWITCHES } from '../src/shared/dev.ts';\nexport const path = () => import('./render/webgpu-renderers.js');\nexport const core = [URL_SWITCHES, new URL('../dist/wasm/threaded/null3d_bg-webgpu.wasm', import.meta.url)];\n",
				'main.js': `import { core, path } from '@null3d/engine';
import { a } from './a.js';
import { b } from './b.js';
console.log(core, path, a, b, new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }));
`,
				'worker.js':
					"import { a } from './a.js';\nimport { b } from './b.js';\nconsole.log(a, b);\n",
				// An address with a query, and a file that a module imports, as Vite names them too.
				'a.js':
					"export const a = [new URL('./a.bin', import.meta.url), new URL('./a.bin?v=1', import.meta.url)];\n",
				'b.js':
					"import picture from './b.png';\nexport const b = [new URL('./b.bin', import.meta.url), picture];\n",
				'a.bin': 'a'.repeat(8192),
				'b.bin': 'b'.repeat(8192),
				'b.png': 'p'.repeat(8192),
			});
			/** The references that the bundler gave each file, in the page build or in the worker builds. */
			type References = Map<string, string[]>;
			// A plugin that notes the references to emitted files that the modules hold, by file. With
			// `shift`, it first emits one more file, which it takes out of the bundle again, so the
			// bundler gives every later file another reference, as another order of emission does.
			// The file's bytes are its own, as the bundler makes one file of two with the same bytes.
			const numbering = (shift: boolean, references: References): Plugin => {
				const held = new Set<string>();
				let extra: string | undefined;
				return {
					name: 'numbering',
					enforce: 'pre',
					buildStart() {
						if (shift)
							extra = this.emitFile({ type: 'asset', name: 'extra.bin', source: 'one more file' });
					},
					transform: {
						order: 'post',
						handler(code) {
							for (const match of code.matchAll(/ROLL(?:UP|DOWN)_FILE_URL_([\w$]{22})/g))
								held.add(match[1] as string);
							return null;
						},
					},
					generateBundle: {
						order: 'pre',
						handler(_options, bundle) {
							if (extra !== undefined) delete bundle[this.getFileName(extra)];
							for (const reference of held) {
								const name = this.getFileName(reference);
								references.set(name, [...(references.get(name) ?? []), reference].sort());
							}
						},
					},
				};
			};
			// A relative base makes each address an expression, which a source map names.
			const built = async (shift: boolean) => {
				const references: Record<'page' | 'worker', References> = {
					page: new Map(),
					worker: new Map(),
				};
				await build({
					root,
					logLevel: 'silent',
					configFile: false,
					base: './',
					plugins: [numbering(shift, references.page), null3d()],
					worker: { plugins: () => [numbering(shift, references.worker)] },
					build: { sourcemap },
				});
				const out = join(root, 'dist');
				const files = new Map(
					filesIn(out).map((path) => [
						relative(out, path).split(sep).join('/'),
						readFileSync(path, 'utf8'),
					]),
				);
				return { files, references };
			};
			const { files: first, references: before } = await built(false);
			const { files: second, references: after } = await built(true);
			// The page build and the worker build each gave at least one file other references, or the
			// test would show nothing for that build.
			for (const which of ['page', 'worker'] as const) {
				const [was, now] = [before[which], after[which]];
				expect([which, [...now.keys()].sort()]).toEqual([which, [...was.keys()].sort()]);
				expect([
					which,
					[...was].some(([name, references]) => now.get(name)?.join() !== references.join()),
				]).toEqual([which, true]);
			}
			expect([...second.keys()].sort()).toEqual([...first.keys()].sort());
			expect(
				[...first].filter(([name, text]) => second.get(name) !== text).map(([name]) => name),
			).toEqual([]);
			expect(first.has(FILES_LIST)).toBe(true);
			expect(
				[...first.keys()].filter((name) => /^assets\/early-core-[0-9a-f]{8}\.js$/.test(name)),
			).toHaveLength(1);
		},
	);
});

describe('the worker format', () => {
	it('warns when workers do not build as ES modules', () => {
		const root = fixture({ 'package.json': '{}' });
		expect(resolvedPlugin(root, 'build').warnings).toEqual([]);
		expect(resolvedPlugin(root, 'build', 'iife').warnings).toEqual([
			expect.stringContaining('workers build as iife, not as ES modules'),
		]);
	});
});

describe('the test switches in the address', () => {
	const define = (options: Parameters<typeof null3d>[0], mode: string) =>
		(enginePlugin(options).config as (c: object, e: object) => UserConfig)(
			{ root: fixture({ 'package.json': '{}' }) },
			{ mode, command: 'build' },
		).define;

	it('leaves the choice to the engine without the option: development builds read them', () => {
		expect(define({}, 'production')).toEqual({ __NULL3D_DEV__: 'false' });
		expect(define({}, 'development')).toEqual({ __NULL3D_DEV__: 'true' });
	});

	it('lets a production build read them when the option asks', () => {
		expect(define({ urlSwitches: true }, 'production')).toEqual({
			__NULL3D_DEV__: 'false',
			__NULL3D_URL_SWITCHES__: 'true',
		});
	});
});

describe('the shipped pipeline list', () => {
	const define = (options: Parameters<typeof null3d>[0], root: string, command = 'build') =>
		(enginePlugin(options).config as (c: object, e: object) => UserConfig)(
			{ root },
			{ mode: 'production', command },
		).define;

	it('defines the text of pipelineList in a build when the file is there', () => {
		const text = JSON.stringify({ version: 1, lists: [] });
		const root = fixture({ 'package.json': '{}', 'pipeline-lists.json': text });
		expect(define({ pipelineList: 'pipeline-lists.json' }, root)).toEqual({
			__NULL3D_DEV__: 'false',
			__NULL3D_PIPELINE_LISTS__: JSON.stringify(text),
		});
		expect(define({ pipelineList: 'pipeline-lists.json' }, root, 'serve')).toEqual({
			__NULL3D_DEV__: 'false',
		});
	});

	it('defines nothing when the file is missing', () => {
		const root = fixture({ 'package.json': '{}' });
		expect(define({ pipelineList: 'pipeline-lists.json' }, root)).toEqual({
			__NULL3D_DEV__: 'false',
		});
	});
});

describe('the shader list on the dev server', () => {
	/** A listener of Vite's channel, with the page that sent the event. */
	type Listener = (data: unknown, client: { send: (event: string, data: unknown) => void }) => void;

	/**
	 * Starts a dev server for a project with a list that holds only the word without bits, and
	 * gives the listeners on Vite's channel, the server's warnings and the server itself.
	 */
	async function devServer(options: Parameters<typeof null3d>[0]) {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'list.txt': '0x00000000\n',
		});
		const listeners = new Map<string, Listener>();
		// Runs before the null3D plugin's own step, and keeps each listener that it adds.
		const capture: Plugin = {
			name: 'capture',
			enforce: 'pre',
			configureServer(server) {
				const hot = server.environments.client.hot;
				hot.on = ((event: string, listener: Listener) => {
					listeners.set(event, listener);
				}) as typeof hot.on;
			},
		};
		const warnings: string[] = [];
		const logger = createLogger('silent');
		logger.warn = (message) => {
			warnings.push(message);
		};
		const server = await createServer({
			root,
			configFile: false,
			customLogger: logger,
			plugins: [capture, null3d(options)],
			server: { middlewareMode: true, watch: null },
		});
		return { listeners, warnings, server };
	}

	it("warns about a word that the list lacks, in the terminal once and in each page's console", async () => {
		const { listeners, warnings, server } = await devServer({ shaders: { list: 'list.txt' } });
		try {
			const hear = listeners.get(PERMUTATION_WORD_EVENT);
			const sent: [string, unknown][] = [];
			const client = { send: (event: string, data: unknown) => sent.push([event, data]) };
			hear?.({ word: 0, page: '/' }, client);
			expect(sent).toEqual([]);
			hear?.({ word: 0x1000, page: '/' }, client);
			hear?.({ word: 0x1000, page: '/level.html' }, client);
			expect(sent.map(([event]) => event)).toEqual([UNLISTED_WORD_EVENT, UNLISTED_WORD_EVENT]);
			expect(sent[0]?.[1]).toEqual({
				message: expect.stringContaining('/ draws with the permutation word 0x00001000'),
			});
			expect(warnings).toEqual([
				expect.stringContaining(
					'null3D: / draws with the permutation word 0x00001000, which the shader list list.txt lacks.',
				),
			]);
			// A message that is not a page's word changes nothing.
			hear?.({ word: 'x' }, client);
			expect(sent).toHaveLength(2);
			// The pages' client module sends the words.
			const code = await server.environments.client.pluginContainer.load(HOT_CLIENT_ID);
			expect(String(code)).toContain(PERMUTATION_WORD_EVENT);
		} finally {
			await server.close();
		}
	});

	it('hears no words in a project without a list', async () => {
		const { listeners, server } = await devServer({});
		try {
			expect(listeners.has(PERMUTATION_WORD_EVENT)).toBe(false);
			const code = await server.environments.client.pluginContainer.load(HOT_CLIENT_ID);
			expect(String(code)).not.toContain(PERMUTATION_WORD_EVENT);
		} finally {
			await server.close();
		}
	});
});

describe('inlineLimit', () => {
	type Limit = (file: string, content: Buffer) => boolean | undefined;
	const small = Buffer.alloc(100);
	/**
	 * A project with the engine installed, and a copy of the repository with the engine's source and
	 * a private workspace of the scope.
	 */
	const root = fixture({
		'app/package.json': '{"name":"demo","private":true}',
		'app/node_modules/@null3d/engine/package.json': '{"name":"@null3d/engine"}',
		'repo/packages/engine/package.json': '{"name":"@null3d/engine"}',
		'repo/tests/package.json': '{"name":"@null3d/tests","private":true}',
	});

	it('never inlines a file of a null3D package, and keeps the project setting for the rest', () => {
		const limit = inlineLimit(4096) as Limit;
		const engine = join(root, 'app/node_modules/@null3d/engine');
		expect(limit(join(engine, 'lib/workers/job-worker.js'), small)).toBe(false);
		const source = join(root, 'repo/packages/engine');
		expect(limit(join(source, 'src/generated/shaders-background-glsl.js'), small)).toBe(false);
		expect(limit(join(source, 'vendor/meshopt/meshopt_decoder.wasm'), small)).toBe(false);
		expect(limit(join(root, 'repo/tests/pages/icon.png'), small)).toBe(true);
		expect(limit(join(root, 'app/src/icon.png'), small)).toBe(true);
		expect(limit(join(root, 'app/src/photo.png'), Buffer.alloc(5000))).toBe(false);
	});

	it("passes other files to the project's own function, or to Vite's default", () => {
		const own = inlineLimit((file) => file.endsWith('.svg')) as Limit;
		expect(own(join(root, 'app/src/logo.svg'), small)).toBe(true);
		expect(own(join(root, 'app/node_modules/@null3d/engine/lib/x.svg'), small)).toBe(false);
		expect(
			(inlineLimit(undefined) as Limit)(join(root, 'app/src/icon.png'), small),
		).toBeUndefined();
	});
});

describe('the streamed shader files', () => {
	/**
	 * A project whose page and worker each load a generated shader file, which imports a table of
	 * shared paragraphs. The file names and the address are the shapes the shader build writes.
	 */
	function streamedProject(): string {
		return fixture({
			'package.json': '{"name":"demo","private":true}',
			'index.html': '<script type="module" src="/main.js"></script>',
			'shaders.ts': "export const glsl = () => new URL('./shaders-glsl.js', import.meta.url);\n",
			'shaders-glsl.js':
				"import { TABLE } from './shader-paragraphs-glsl.js';\nexport const value = TABLE;\n",
			'shader-paragraphs-glsl.js': 'export const TABLE = 1;\n',
			'worker.ts': "import { glsl } from './shaders.ts';\nconsole.log(glsl());\n",
			'main.js':
				"import { glsl } from './shaders.ts';\nnew Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });\nconsole.log(glsl());\n",
		});
	}

	/** The first eight hexadecimal digits of a file's SHA-256, as a name carries them. */
	const hashOf = (source: string | Uint8Array) =>
		createHash('sha256').update(source).digest('hex').slice(0, 8);

	/** Every file under a folder, by its path. */
	function filesIn(folder: string): string[] {
		return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
			const path = join(folder, entry.name);
			return entry.isDirectory() ? filesIn(path) : [path];
		});
	}

	it('keeps every shader address pointing at its copy, whatever folder the chunks land in', async () => {
		const root = streamedProject();
		await build({
			root,
			logLevel: 'silent',
			configFile: false,
			build: {
				rollupOptions: {
					output: {
						entryFileNames: 'js/[name]-[hash].js',
						chunkFileNames: 'js/[name]-[hash].js',
					},
				},
			},
			plugins: [null3d()],
		});
		const out = join(root, 'dist');
		const copy = readdirSync(join(out, 'assets')).find((name) =>
			/^shaders-glsl-[0-9a-f]{8}\.js$/.test(name),
		);
		expect(copy).toBeDefined();
		const table = readdirSync(join(out, 'assets')).find((name) =>
			/^shader-paragraphs-glsl-[0-9a-f]{8}\.js$/.test(name),
		) as string;
		expect(table).toBeDefined();
		expect(readFileSync(join(out, 'assets', copy as string), 'utf8')).toContain(`./${table}`);
		const scripts = filesIn(out).filter((path) => path.endsWith('.js'));
		const naming = scripts
			.filter((path) => readFileSync(path, 'utf8').includes(copy as string))
			.flatMap((path) =>
				[...readFileSync(path, 'utf8').matchAll(/['"`](\.[^'"`]+\.js)['"`]/g)].map(
					(match) => [path, match[1] as string] as const,
				),
			);
		expect(naming.length).toBeGreaterThanOrEqual(2);
		for (const [path, address] of naming) {
			expect([relative(root, path), address, existsSync(resolve(dirname(path), address))]).toEqual([
				relative(root, path),
				address,
				true,
			]);
		}
		const list = JSON.parse(readFileSync(join(out, FILES_LIST), 'utf8')) as {
			start: string[];
			features: Record<string, string[]>;
		};
		const listed = [...list.start, ...Object.values(list.features).flat()];
		expect(listed).toContain(`assets/${copy as string}`);
		expect(listed).toContain(`assets/${table}`);
	});

	it.each([
		[true, undefined],
		['hidden', undefined],
		['inline', undefined],
		[true, 'maps/[name]-[chunkhash].js.map'],
		['hidden', 'maps/[name]-[chunkhash].js.map'],
	] as const)(
		'keeps the source maps of the files whose shader addresses it rewrites, with sourcemap %p and the map file pattern %p',
		async (sourcemap, sourcemapFileNames) => {
			const root = fixture({
				'package.json': '{"name":"demo","private":true}',
				'index.html': '<script type="module" src="/main.js"></script>',
				'shaders.ts': "export const glsl = () => new URL('./shaders-glsl.js', import.meta.url);\n",
				'shaders-glsl.js': 'export const value = 1;\n',
				'lazy/shaders.ts':
					"export const wgsl = () => new URL('./shaders-wgsl.js', import.meta.url);\n",
				'lazy/shaders-wgsl.js': 'export const value = 2;\n',
				'lazy.ts':
					"import { wgsl } from './lazy/shaders.ts';\nexport const lazy = () => {\n\tconsole.log(wgsl());\n\tconsole.log('after in a lazy worker script');\n};\n",
				'worker.ts':
					"import { glsl } from './shaders.ts';\nconsole.log(glsl());\nconsole.log('after in the worker');\nimport('./lazy.ts').then((module) => module.lazy());\n",
				// The page's on-demand import needs a style sheet too, so Vite puts its preload list
				// on a line before the page's code.
				'later.js': "import './later.css';\nexport const later = 1;\n",
				'later.css': 'body { color: red; }\n',
				'main.js':
					"import { glsl } from './shaders.ts';\nnew Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });\nconsole.log(glsl());\nconsole.log('after in the page');\nimport('./later.js').then((module) => console.log(module.later, 'after the on-demand import'));\n",
			});
			const output = { sourcemap, sourcemapFileNames };
			await build({
				root,
				logLevel: 'silent',
				configFile: false,
				build: { sourcemap, rolldownOptions: { output } },
				worker: { rollupOptions: { output } },
				plugins: [null3d()],
			});
			for (const [text, source, copy] of [
				['after in the page', /main\.js:4$/, /shaders-glsl-[0-9a-f]{8}\.js/],
				['after the on-demand import', /main\.js:5$/, /shaders-glsl-[0-9a-f]{8}\.js/],
				['after in the worker', /worker\.ts:3$/, /shaders-glsl-[0-9a-f]{8}\.js/],
				['after in a lazy worker script', /lazy\.ts:4$/, /shaders-wgsl-[0-9a-f]{8}\.js/],
			] as const) {
				const found = sourceOf(join(root, 'dist'), text);
				// The address was rewritten in this script.
				expect(found.code).not.toContain('__null3d_shader__');
				expect(found.code).toMatch(copy);
				// Each map of the script, such as the worker build's map file of its entry and Vite's
				// copy of it, names the line of the text.
				expect(found.sources.filter((given) => !source.test(given))).toEqual([]);
			}
		},
	);

	it('writes the copies and their tables in a library build, at an address that resolves', async () => {
		const root = streamedProject();
		await build({
			root,
			logLevel: 'silent',
			configFile: false,
			build: { lib: { entry: 'shaders.ts', formats: ['es'], fileName: 'lib' } },
			plugins: [null3d()],
		});
		const out = join(root, 'dist');
		const assets = readdirSync(join(out, 'assets'));
		const copy = assets.find((name) => /^shaders-glsl-[0-9a-f]{8}\.js$/.test(name)) as string;
		expect(copy).toBeDefined();
		expect(assets.some((name) => /^shader-paragraphs-glsl-[0-9a-f]{8}\.js$/.test(name))).toBe(true);
		const chunk = filesIn(out).find(
			(path) => /\.m?js$/.test(path) && !path.includes(`${sep}assets${sep}`),
		) as string;
		const text = readFileSync(chunk, 'utf8');
		expect(text).toContain(copy);
		for (const match of text.matchAll(/['"`](\.[^'"`]+\.js)['"`]/g))
			expect([match[1], existsSync(resolve(dirname(chunk), match[1] as string))]).toEqual([
				match[1],
				true,
			]);
	});

	describe('with a list of permutation words', () => {
		/** A device module in the shader build's form, with one build of each word. */
		const deviceModule = (
			words: readonly number[],
		) => `import { SHARED_${words.join(', SHARED_')} } from './shader-paragraphs-glsl.js';

// Paragraphs that several sources below share, each written once.
const PART_0 = \`void main() {}\`;

export const SHADERS = {
\tlit: {
${words.map((word) => `\t\tbuild_${word}: {\n\t\t\tpermutation: ${word},\n\t\t\twgsl: null,\n\t\t\tglsl: { main: \`\${SHARED_${word}}\${PART_0}\` },\n\t\t},`).join('\n')}
\t},
};
`;

		/**
		 * A project whose shader set holds the builds of words 0, 4, 16 and 18 in its start module,
		 * and of 64 in a feature's module, which a list without 64 leaves out. Its main module holds
		 * a build of 32 of its own, as the main module of the set bundles a few.
		 */
		function listedProject(list: string): string {
			return fixture({
				'package.json': '{"name":"demo","private":true}',
				'index.html': '<script type="module" src="/main.js"></script>',
				'list.txt': list,
				'shaders.ts': `export const SHADERS = { test: { a: {\n\t\tpermutation: 32,\n\t} } };
export const start = () => new URL('./shaders-glsl.js', import.meta.url);
export const skin = () => new URL('./shaders-skinning-glsl.js', import.meta.url);
export const combined = () => import('./shaders-glsl-combos-morph').then((module) => module.FILES);
`,
				'shaders-glsl.js': deviceModule([0, 4, 16, 18]),
				'shaders-skinning-glsl.js': deviceModule([64]),
				// A table of combined builds names its device module only through the address below,
				// and that module holds a word that no other file of the set holds.
				'shaders-glsl-combos-morph.ts': `function importShaders(url: URL): Promise<unknown> {
	return import(/* @vite-ignore */ url.href);
}
export const FILES = {
	morph: {
		bits: 0,
		modules: { 0: () => importShaders(new URL('./shaders-morph-glsl.js', import.meta.url)) },
	},
};
`,
				'shaders-morph-glsl.js': deviceModule([128]),
				'shader-paragraphs-glsl.js': [0, 4, 16, 18, 64, 128]
					.map((word) => `export const SHARED_${word} = \`// paragraph ${word}\`;\n`)
					.join(''),
				'shader-permutations.ts':
					"export const LISTED_PERMUTATIONS: readonly number[] | null = null;\nexport const SHIPPED_GPU_PATHS: readonly ('webgpu' | 'webgl2')[] | null = null;\n",
				'main.js':
					"import { SHADERS, start, skin } from './shaders.ts';\nimport { LISTED_PERMUTATIONS } from './shader-permutations.ts';\nconsole.log(start(), skin(), SHADERS, LISTED_PERMUTATIONS);\n",
			});
		}

		/**
		 * Builds the project with the list that `list` names, or with none for null, and gives its
		 * output folder and the messages it logged.
		 */
		async function buildListed(
			root: string,
			list: string | null = 'list.txt',
			gpuPaths?: readonly ('webgpu' | 'webgl2')[],
		) {
			const messages: string[] = [];
			const logger = createLogger('info');
			logger.info = (message) => {
				messages.push(message);
			};
			logger.warn = (message) => {
				messages.push(message);
			};
			await build({
				root,
				customLogger: logger,
				configFile: false,
				plugins: [
					null3d(
						list === null
							? {}
							: { shaders: { list, ...(gpuPaths === undefined ? {} : { gpuPaths }) } },
					),
				],
			});
			return { out: join(root, 'dist'), messages };
		}

		/** The text of each file in the output's assets folder, by its name. */
		function assetsOf(out: string): Map<string, string> {
			const folder = join(out, 'assets');
			return new Map(
				readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), 'utf8')]),
			);
		}

		it('copies only the listed builds, for every value of the bits a device fixes', async () => {
			const { out, messages } = await buildListed(listedProject('0x00000000\n0x00000010\n'));
			const assets = assetsOf(out);
			const start = [...assets].find(([name]) => /^shaders-glsl-[0-9a-f]{8}\.js$/.test(name));
			expect(start?.[1]).toContain('permutation: 0,');
			expect(start?.[1]).toContain('permutation: 16,');
			expect(start?.[1]).toContain('permutation: 18,');
			expect(start?.[1]).not.toContain('permutation: 4,');
			// The table keeps the paragraphs that the kept builds import.
			const tableName = [...assets.keys()].find((name) =>
				/^shader-paragraphs-glsl-[0-9a-f]{8}\.js$/.test(name),
			) as string;
			expect(tableName).toBeDefined();
			const table = assets.get(tableName) ?? '';
			// The narrowed table's name hashes its final bytes.
			expect(tableName).toBe(`shader-paragraphs-glsl-${hashOf(table)}.js`);
			expect(table).toContain('SHARED_16');
			expect(table).toContain('SHARED_18');
			expect(table).not.toContain('SHARED_4 ');
			expect(table).not.toContain('SHARED_64');
			expect(messages.join('\n')).toMatch(/copied 3 shader files.*permutation words of list\.txt/);
		});

		it('names a module without builds in place of a file whose builds the list leaves out', async () => {
			const { out } = await buildListed(listedProject('0x00000000\n'));
			const assets = assetsOf(out);
			const names = [...assets.keys()];
			expect(names.some((name) => name.startsWith('shaders-skinning-glsl'))).toBe(false);
			const unlisted = names.find((name) => /^shaders-unlisted-[0-9a-f]{8}\.js$/.test(name));
			expect(assets.get(unlisted ?? '')).toContain('export const SHADERS = {};');
			const scripts = readdirSync(join(out, 'assets')).filter((name) => name.startsWith('index-'));
			const page = scripts.map((name) => assets.get(name)).join('\n');
			expect(page).toContain(unlisted as string);
		});

		it("keeps the module without builds in the start's files, whatever feature it stands for", async () => {
			// One such module stands for the files of many features, so it belongs to none of them.
			const root = realpathSync(listedProject('0x00000000\n'));
			const before = process.env[ENGINE_SHADERS_ENV];
			process.env[ENGINE_SHADERS_ENV] = root;
			try {
				await buildListed(root);
			} finally {
				if (before === undefined) delete process.env[ENGINE_SHADERS_ENV];
				else process.env[ENGINE_SHADERS_ENV] = before;
			}
			const list = JSON.parse(readFileSync(join(root, 'dist', FILES_LIST), 'utf8')) as {
				start: string[];
				features: Record<string, string[]>;
			};
			const unlisted = /^assets\/shaders-unlisted-[0-9a-f]{8}\.js$/;
			expect(list.start.filter((name) => unlisted.test(name))).toHaveLength(1);
			expect(Object.values(list.features).flat()).not.toContainEqual(
				expect.stringMatching(unlisted),
			);
		});

		it('names the listed words in the module that the engine reads them from', async () => {
			const { out } = await buildListed(listedProject('0x00000010\n0x00000000\n0x00000004\n'));
			const page = [...assetsOf(out)]
				.filter(([name]) => name.startsWith('index-'))
				.map(([, text]) => text)
				.join('\n');
			expect(page).toMatch(/\[\s*0\s*,\s*4\s*,\s*16\s*\]/);
		});

		it('answers a word that a build of the main module holds', async () => {
			const { out } = await buildListed(listedProject('0x00000000\n0x00000020\n'));
			expect(existsSync(out)).toBe(true);
		});

		it('fails the build for a listed word that no build of the set holds', async () => {
			const root = listedProject('0x00000000\n0x00000400\n');
			await expect(buildListed(root)).rejects.toThrow(
				/list\.txt names 0x00000400, which no shader build of this project holds/,
			);
		});

		it('fails the build for a list it cannot read, and says how to make one', async () => {
			await expect(buildListed(listedProject('0x00000000\n'), 'none.txt')).rejects.toThrow(
				/cannot read the shader list none\.txt.*shaders record/,
			);
		});

		it('copies the whole set without a list, and warns with its size, the command that records a list and the docs', async () => {
			const { out, messages } = await buildListed(listedProject('0x00000000\n'), null);
			const names = [...assetsOf(out).keys()];
			expect(names.some((name) => name.startsWith('shaders-skinning-glsl-'))).toBe(true);
			expect(names.some((name) => name.startsWith('shaders-unlisted'))).toBe(false);
			expect(messages.join('\n')).toMatch(
				/copied 4 shader files, 0 MB: every build.*bunx @null3d\/cli shaders record.*shaders\.list.*shader-builds\.md#build-only-the-shader-permutations-you-draw-with/,
			);
		});

		it('holds a word that only a dropped table of combined builds names, for one GPU path', async () => {
			// The module of word 0x80 is named only by the table that the build drops, so the table's
			// own text must answer the list. A build that read no such file rejects the word.
			const { out } = await buildListed(listedProject('0x00000000\n0x00000080\n'), 'list.txt', [
				'webgpu',
			]);
			const names = [...assetsOf(out).keys()];
			expect(names.some((name) => name.includes('glsl'))).toBe(false);
		});

		/**
		 * The files of an add-on package whose module holds a custom material of the words 0, 4, 16
		 * and 64, with its sets of builds beside it, as the package build writes them.
		 */
		function addonFiles(): Record<string, string> {
			const stage = (text: string) => ({ source: text, uniformBlocks: [], textures: [] });
			const variant = (permutation: number): ShaderVariant => ({
				permutation,
				wgsl: {
					source: `@fragment fn fs_${permutation}() {}\n`,
					pipelines: { main: { vertex: 'vs', fragment: `fs_${permutation}` } },
				},
				glsl: {
					main: {
						vertex: stage(`#version 300 es\nvoid main() { v${permutation}; }\n`),
						fragment: stage(`#version 300 es\nvoid main() { f${permutation}; }\n`),
					},
				},
			});
			const shader: CompiledMaterial = {
				kind: 'material',
				functions: ['surface'],
				uniforms: [],
				textures: [],
				variants: Object.fromEntries([0, 4, 16, 64].map((word) => [`lit_${word}`, variant(word)])),
				locations: [0],
				attributes: 0,
				baseColor: false,
				objectIds: false,
				sceneDepth: false,
				readsTime: false,
				alpha: false,
				shapesDepth: false,
			};
			const builds = new ModuleBuilds();
			const pack = new ShaderPack();
			const value = builds.value(pack, shader);
			const sets = buildSets(builds.sources);
			const lib = 'node_modules/addon/lib';
			return {
				[`${lib}/water.wgsl.js`]: `export default ${value};\n${pack.unpacker()}${loadBuilds(sets, (set) => importOf(`./water.wgsl-${set}.js`))}`,
				...Object.fromEntries(
					sets.map((set) => [`${lib}/water.wgsl-${set.name}.js`, set.code] as const),
				),
				'addon.js':
					"import water from './node_modules/addon/lib/water.wgsl.js';\nconsole.log(water.builds('glsl', 0), water.builds('wgsl', 64));\n",
			};
		}

		/** The words of each set of the add-on's builds that the output ships, by the set. */
		function addonSets(out: string): Map<string, number[]> {
			const sets = new Map<string, number[]>();
			for (const [name, text] of assetsOf(out)) {
				const set = name.match(/^water\.wgsl-(material-\w+-\d+)-/)?.[1];
				if (set !== undefined)
					sets.set(
						set,
						builtWords(text).sort((a, b) => a - b),
					);
			}
			return sets;
		}

		it("keeps the listed builds alone of an add-on package's sets", async () => {
			/** Builds the listed project with the add-on beside it, and gives the add-on's sets. */
			const addonBuild = async (list: string | null) => {
				const root = listedProject('0x00000000\n0x00000010\n');
				for (const [path, text] of Object.entries(addonFiles())) {
					mkdirSync(dirname(join(root, path)), { recursive: true });
					writeFileSync(join(root, path), text);
				}
				const main = join(root, 'main.js');
				writeFileSync(main, `${readFileSync(main, 'utf8')}import './addon.js';\n`);
				return addonSets((await buildListed(root, list)).out);
			};
			const whole = await addonBuild(null);
			const narrowed = await addonBuild('list.txt');
			expect(whole.get('material-glsl-0')).toEqual([0, 4, 16]);
			expect(whole.get('material-wgsl-64')).toEqual([64]);
			// The list keeps the words 0 and 16, and a word with the bits that a device fixes.
			expect(narrowed.get('material-glsl-0')).toEqual([0, 16]);
			expect(narrowed.get('material-wgsl-64')).toEqual([]);
			expect([...narrowed.keys()].sort()).toEqual([...whole.keys()].sort());
			for (const [set, words] of narrowed)
				expect(words).toEqual((whole.get(set) ?? []).filter((word) => word === 0 || word === 16));
		});

		it('holds those words again on a rebuild of the same plugin instance', async () => {
			// A watch rebuild clears the words it held, so the scan that answers them must run again.
			const root = listedProject('0x00000000\n0x00000080\n');
			const plugins = null3d({ shaders: { list: 'list.txt', gpuPaths: ['webgpu'] } });
			const buildOnce = () => build({ root, configFile: false, logLevel: 'silent', plugins });
			await buildOnce();
			await buildOnce();
		});
	});

	it('names one table for the client build and the worker build', async () => {
		const root = streamedProject();
		await build({ root, logLevel: 'silent', configFile: false, plugins: [null3d()] });
		const out = join(root, 'dist');
		const assets = readdirSync(join(out, 'assets'));
		const tables = assets.filter((name) => /^shader-paragraphs-glsl-[0-9a-f]{8}\.js$/.test(name));
		expect(tables).toHaveLength(1);
		const copy = assets.find((name) => /^shaders-glsl-[0-9a-f]{8}\.js$/.test(name)) as string;
		// Each name hashes the file's final bytes, after the table's address replaced the old one.
		const tableText = readFileSync(join(out, 'assets', tables[0] as string));
		expect(tables[0]).toBe(`shader-paragraphs-glsl-${hashOf(tableText)}.js`);
		const copyText = readFileSync(join(out, 'assets', copy));
		expect(copy).toBe(`shaders-glsl-${hashOf(copyText)}.js`);
		expect(copyText.toString('utf8')).toContain(`./${tables[0]}`);
		// The page's chunk and the worker's chunk both name the copy, so both builds reach the
		// table by the same address.
		const naming = filesIn(out).filter(
			(path) => path.endsWith('.js') && readFileSync(path, 'utf8').includes(copy),
		);
		expect(naming.length).toBeGreaterThanOrEqual(2);
	});

	it("puts a copy's tables in its feature's files, not in the start's", async () => {
		const root = realpathSync(
			fixture({
				'package.json': '{"name":"demo","private":true}',
				'index.html': '<script type="module" src="/main.js"></script>',
				'shaders.ts':
					"export const skinning = () => new URL('./shaders-skinning-glsl.js', import.meta.url);\n",
				'shaders-skinning-glsl.js':
					"import { TABLE } from './shader-paragraphs-glsl.js';\nexport const value = TABLE;\n",
				'shader-paragraphs-glsl.js': 'export const TABLE = 1;\n',
				'main.js': "import { skinning } from './shaders.ts';\nconsole.log(skinning());\n",
			}),
		);
		// The list knows a module of the engine's shader set by its folder, so the fixture stands
		// for that set.
		const before = process.env[ENGINE_SHADERS_ENV];
		process.env[ENGINE_SHADERS_ENV] = root;
		try {
			await build({ root, logLevel: 'silent', configFile: false, plugins: [null3d()] });
		} finally {
			if (before === undefined) delete process.env[ENGINE_SHADERS_ENV];
			else process.env[ENGINE_SHADERS_ENV] = before;
		}
		const list = JSON.parse(readFileSync(join(root, 'dist', FILES_LIST), 'utf8')) as {
			start: string[];
			features: Record<string, string[]>;
		};
		expect(list.features.skinning).toEqual([
			expect.stringMatching(/^assets\/shader-paragraphs-glsl-[0-9a-f]{8}\.js$/),
			expect.stringMatching(/^assets\/shaders-skinning-glsl-[0-9a-f]{8}\.js$/),
		]);
		expect(list.start.filter((name) => name.includes('shader'))).toEqual([]);
	});

	it('gives a changed table and its importers new names, and other names stay', async () => {
		const paragraph = (text: string) => `export const TABLE = \`${text}\`;\n`;
		const project = (text: string) =>
			fixture({
				'package.json': '{"name":"demo","private":true}',
				'index.html': '<script type="module" src="/main.js"></script>',
				'shaders.ts': `export const glsl = () => new URL('./shaders-glsl.js', import.meta.url);
export const other = () => new URL('./shaders-other.js', import.meta.url);
`,
				'shaders-glsl.js':
					"import { TABLE } from './shader-paragraphs-glsl.js';\nexport const value = TABLE;\n",
				'shaders-other.js':
					"import { OTHER } from './shader-paragraphs-other.js';\nexport const value = OTHER;\n",
				'shader-paragraphs-glsl.js': paragraph(text),
				'shader-paragraphs-other.js': 'export const OTHER = `stable`;\n',
				'main.js': "import { glsl, other } from './shaders.ts';\nconsole.log(glsl(), other());\n",
			});
		const built = async (text: string) => {
			const root = project(text);
			await build({ root, logLevel: 'silent', configFile: false, plugins: [null3d()] });
			const folder = join(root, 'dist/assets');
			const names = readdirSync(folder);
			return {
				names,
				text: (pattern: RegExp) => readFileSync(join(folder, nameOf(names, pattern)), 'utf8'),
			};
		};
		const nameOf = (names: string[], pattern: RegExp) => {
			const name = names.find((entry) => pattern.test(entry));
			if (name === undefined) throw new Error(`no file matches ${pattern}`);
			return name;
		};
		const before = await built('first');
		const after = await built('second');
		const table = /^shader-paragraphs-glsl-[0-9a-f]{8}\.js$/;
		const otherTable = /^shader-paragraphs-other-[0-9a-f]{8}\.js$/;
		const copy = /^shaders-glsl-[0-9a-f]{8}\.js$/;
		const otherCopy = /^shaders-other-[0-9a-f]{8}\.js$/;
		// The table's name hashes its content, and the module that imports it takes a new name.
		const hash = createHash('sha256').update(paragraph('second')).digest('hex').slice(0, 8);
		expect(nameOf(after.names, table)).toBe(`shader-paragraphs-glsl-${hash}.js`);
		expect(nameOf(after.names, table)).not.toBe(nameOf(before.names, table));
		expect(nameOf(after.names, copy)).not.toBe(nameOf(before.names, copy));
		// Each name hashes the file's final bytes.
		const finalText = after.text(copy);
		expect(finalText).toContain(`./${nameOf(after.names, table)}`);
		expect(nameOf(after.names, copy)).toBe(
			`shaders-glsl-${createHash('sha256').update(finalText).digest('hex').slice(0, 8)}.js`,
		);
		// The other table and the module that imports it keep their names.
		expect(nameOf(after.names, otherTable)).toBe(nameOf(before.names, otherTable));
		expect(nameOf(after.names, otherCopy)).toBe(nameOf(before.names, otherCopy));
	});

	describe('names each script that names a shader copy after the copy', () => {
		/** A device module in the shader build's form, with the build of one permutation word. */
		const deviceModule = (word: number) =>
			`import { SHARED_${word} } from './shader-paragraphs-glsl.js';

export const SHADERS = {
\tlit: {
\t\tbuild_${word}: {
\t\t\tpermutation: ${word},
\t\t\tglsl: { main: \`\${SHARED_${word}}\` },
\t\t},
\t},
};
`;

		/**
		 * A project whose page and two workers load device modules of one set, with `text` in the
		 * paragraph of word 16. The first worker reaches the module of word 0 alone, and its build
		 * names its scripts before the page reaches the module of word 16. No list below names
		 * word 64.
		 */
		const project = (text: string) =>
			fixture({
				'package.json': '{"name":"demo","private":true}',
				'index.html': '<script type="module" src="/main.js"></script>',
				'list.txt': '0x00000000\n0x00000010\n',
				'shaders-start.ts':
					"export const start = () => new URL('./shaders-glsl.js', import.meta.url);\n",
				'shaders-skin.ts':
					"export const skin = () => new URL('./shaders-skinning-glsl.js', import.meta.url);\n",
				'shaders-glsl.js': deviceModule(0),
				'shaders-skinning-glsl.js': deviceModule(16),
				'shaders-morph-glsl.js': deviceModule(64),
				'shader-paragraphs-glsl.js': `export const SHARED_0 = \`// stable\`;
export const SHARED_16 = \`// ${text}\`;
export const SHARED_64 = \`// unlisted\`;
`,
				'shader-permutations.ts':
					"export const LISTED_PERMUTATIONS: readonly number[] | null = null;\nexport const SHIPPED_GPU_PATHS: readonly ('webgpu' | 'webgl2')[] | null = null;\n",
				'first.ts': "import { start } from './shaders-start.ts';\nconsole.log('first', start());\n",
				'second.ts': "import { skin } from './shaders-skin.ts';\nconsole.log('second', skin());\n",
				'main.js': `import { skin } from './shaders-skin.ts';
new Worker(new URL('./first.ts', import.meta.url), { type: 'module' });
new Worker(new URL('./second.ts', import.meta.url), { type: 'module' });
console.log('page', skin());
`,
			});

		/** Builds `root` and gives the text of each file in the output's assets folder, by its name. */
		async function filesOf(root: string, list?: string, sourcemap?: boolean | 'inline') {
			const plugins = [null3d(list === undefined ? {} : { shaders: { list } })];
			await build({ root, logLevel: 'silent', configFile: false, build: { sourcemap }, plugins });
			const folder = join(root, 'dist/assets');
			return new Map(
				readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), 'utf8')]),
			);
		}

		/** The name of the one script that holds `text`. */
		const scriptWith = (files: Map<string, string>, text: RegExp) => {
			const names = [...files].flatMap(([name, code]) =>
				name.endsWith('.js') && text.test(code) ? [name] : [],
			);
			expect(names).toHaveLength(1);
			return names[0] as string;
		};

		const SCRIPTS = [/log\([`'"]first/, /log\([`'"]second/, /log\([`'"]page/];

		it.each([
			['without a list', undefined, false],
			['with a list', 'list.txt', false],
			['with a list and map files', 'list.txt', true],
			['with a list and inline maps', 'list.txt', 'inline'],
		] as const)('%s, when only the text of a table changes', async (_, list, sourcemap) => {
			const before = await filesOf(project('one'), list, sourcemap);
			const after = await filesOf(project('two'), list, sourcemap);
			for (const script of SCRIPTS)
				expect(scriptWith(after, script)).not.toBe(scriptWith(before, script));
			// A name that both builds write holds the same bytes in both, so a host may keep it.
			for (const [name, text] of before) if (after.has(name)) expect(after.get(name)).toBe(text);
			// Each address in a script leads to a file of its own build.
			for (const files of [before, after])
				for (const script of SCRIPTS) {
					const text = files.get(scriptWith(files, script)) ?? '';
					const copy = text.match(/shaders-[a-z-]*glsl-[0-9a-f]{8}\.js/)?.[0] as string;
					expect(files.has(copy)).toBe(true);
					const table = files.get(copy)?.match(/shader-paragraphs-glsl-[0-9a-f]{8}\.js/)?.[0];
					expect(files.has(table as string)).toBe(true);
				}
		});

		it('gives a listed table the paragraphs of every listed build of its set', async () => {
			// The worker's build names the table before the page reaches the module of word 16, so
			// the table's content follows the set and the list, not what the build has reached.
			const files = await filesOf(project('one'), 'list.txt');
			const tables = [...files].filter(([name]) => name.startsWith('shader-paragraphs-'));
			expect(tables).toHaveLength(1);
			const [name, text] = tables[0] as [string, string];
			expect(name).toBe(`shader-paragraphs-glsl-${hashOf(text)}.js`);
			expect(text).toContain('SHARED_0 ');
			expect(text).toContain('SHARED_16 ');
			expect(text).not.toContain('SHARED_64');
			const copies = [...files].filter(([file]) => /^shaders-.*glsl-/.test(file));
			expect(copies).toHaveLength(2);
			for (const [file, code] of copies) {
				expect(file).toContain(`-${hashOf(code)}.js`);
				expect(code).toContain(`./${name}`);
			}
		});

		it('reads past a broken module that no script names', async () => {
			const root = project('one');
			writeFileSync(join(root, 'shaders-broken-glsl.js'), 'permutation: 0,\npermutation: 64,\n{{{');
			const files = await filesOf(root, 'list.txt');
			expect([...files.keys()].some((name) => name.includes('broken'))).toBe(false);
		});

		it('gives a script a new name when the assets folder moves', async () => {
			const scripts = async (assetsDir: string) => {
				const root = project('one');
				const output = { entryFileNames: 'js/[name]-[hash].js' };
				await build({
					root,
					logLevel: 'silent',
					configFile: false,
					build: { assetsDir, rollupOptions: { output } },
					worker: { rollupOptions: { output } },
					plugins: [null3d()],
				});
				return new Set(readdirSync(join(root, 'dist/js')));
			};
			const before = await scripts('assets');
			const after = await scripts('files');
			expect(before.size).toBe(3);
			expect([...after].filter((name) => before.has(name))).toEqual([]);
		});

		it.each([undefined, 'list.txt'])(
			'in a build that watches, whose workers keep their bundles, with the list %p',
			async (list) => {
				const root = project('one');
				// The first worker alone names the module of word 0.
				const watcher = (await build({
					root,
					logLevel: 'silent',
					configFile: false,
					build: { watch: {} },
					plugins: [null3d(list === undefined ? {} : { shaders: { list } })],
				})) as Rollup.RollupWatcher;
				let ended = 0;
				let failure: unknown;
				watcher.on('event', (event) => {
					if (event.code === 'ERROR') failure = event.error;
					if (event.code === 'END') ended++;
				});
				/** Waits for a build past the first `count`, then checks each address in each script. */
				const nextBuild = async (count: number) => {
					while (ended <= count && failure === undefined) await Bun.sleep(20);
					expect(failure).toBeUndefined();
					const folder = join(root, 'dist/assets');
					const files = new Map(
						readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), 'utf8')]),
					);
					for (const script of SCRIPTS) {
						const text = files.get(scriptWith(files, script)) ?? '';
						const copy = text.match(/shaders-[a-z-]*glsl-[0-9a-f]{8}\.js/)?.[0] as string;
						expect([copy, files.has(copy)]).toEqual([copy, true]);
						const table = files.get(copy)?.match(/shader-paragraphs-glsl-[0-9a-f]{8}\.js/)?.[0];
						expect(files.has(table as string)).toBe(true);
					}
					return files;
				};
				/** Writes `text` to the project's file `name`, and gives the files of the next build. */
				const edited = async (name: string, text: string) => {
					// The watcher compares times, so an edit comes a moment after the build it follows.
					await Bun.sleep(100);
					const count = ended;
					writeFileSync(join(root, name), text);
					return nextBuild(count);
				};
				try {
					const first = await nextBuild(0);
					const main = readFileSync(join(root, 'main.js'), 'utf8');
					// Neither worker builds again, and the copy that only a worker names stays.
					const second = await edited('main.js', `${main}console.log('more');\n`);
					const worker = SCRIPTS[0] as RegExp;
					expect(scriptWith(second, worker)).toBe(scriptWith(first, worker));
					const table = readFileSync(join(root, 'shader-paragraphs-glsl.js'), 'utf8');
					const third = await edited('shader-paragraphs-glsl.js', table.replace('one', 'two'));
					expect(scriptWith(third, worker)).not.toBe(scriptWith(second, worker));
					if (list === undefined) return;
					const fourth = await edited(list, '0x00000000\n0x00000010\n0x00000040\n').catch(
						(error) => error,
					);
					// No module that a script names holds word 64, so the new list fails the build.
					expect(String(failure)).toContain('names 0x00000040');
					expect(fourth).toBeInstanceOf(Error);
				} finally {
					await watcher.close();
				}
			},
			scaledBudget(30_000),
		);

		it('fails for a listed word whose only build is in a module that no script names', async () => {
			// The table's plan reads the module of word 64, but the build does not copy it.
			const root = project('one');
			writeFileSync(join(root, 'list.txt'), '0x00000000\n0x00000010\n0x00000040\n');
			await expect(filesOf(root, 'list.txt')).rejects.toThrow(
				/list\.txt names 0x00000040, which no shader build of this project holds/,
			);
		});
	});

	it('fails the build when a module imports a name that its table does not export', async () => {
		const root = fixture({
			'package.json': '{"name":"demo","private":true}',
			'index.html': '<script type="module" src="/main.js"></script>',
			'shaders.ts': "export const glsl = () => new URL('./shaders-glsl.js', import.meta.url);\n",
			'shaders-glsl.js':
				"import { MISSING } from './shader-paragraphs-glsl.js';\nexport const value = MISSING;\n",
			'shader-paragraphs-glsl.js': 'export const TABLE = 1;\n',
			'main.js': "import { glsl } from './shaders.ts';\nconsole.log(glsl());\n",
		});
		await expect(
			build({ root, logLevel: 'silent', configFile: false, plugins: [null3d()] }),
		).rejects.toThrow(/shaders-glsl\.js imports MISSING from shader-paragraphs-glsl\.js/);
	});

	it('runs in the worker builds, which name the copies they load', () => {
		const plugin = enginePlugin();
		const config = (plugin.config as (c: object, e: object) => UserConfig)(
			{ root: fixture({ 'package.json': '{}' }) },
			{ mode: 'production', command: 'build' },
		);
		const names = (config.worker as { plugins: () => Plugin[] })
			.plugins()
			.map((plugin) => plugin.name);
		expect(names).toContain('null3d:streamed-shader-assets');
	});
});

describe('a sketch module in a production build', () => {
	/**
	 * Builds a small game, runs its files and returns what its sketch reports. The sketch marks the
	 * state that it shares with a part that it loads later, so a second copy of the state shows. Node
	 * makes one module for each address, query included, as a browser does.
	 */
	async function run(files: Record<string, string>, plugins: Plugin[] = []): Promise<unknown> {
		const root = fixture({
			'index.html': '<script type="module" src="/main.js"></script>',
			'main.js': `const sketch = new URL('./sketch.js', import.meta.url);
sketch.searchParams.set('view', 'harbor');
globalThis.game = import(/* @vite-ignore */ sketch.href).then((module) => module.default());`,
			'state.js': `globalThis.stateRuns = (globalThis.stateRuns ?? 0) + 1;
export const state = { owner: 'nobody' };`,
			'run.mjs': `await import(process.argv[2]);
console.log(JSON.stringify({ ...(await globalThis.game), sketches: globalThis.sketchRuns, states: globalThis.stateRuns }));`,
			...files,
		});
		const built = await build({
			root,
			base: './',
			logLevel: 'silent',
			configFile: false,
			plugins: [null3d(), ...plugins],
			build: { modulePreload: false },
		});
		const page = (built as Rollup.RollupOutput).output.find(
			(file) => file.type === 'chunk' && file.facadeModuleId?.endsWith('index.html'),
		);
		writeFileSync(join(root, 'dist/package.json'), '{"type":"module"}');
		const script = pathToFileURL(join(root, 'dist', page?.fileName ?? '')).href;
		const node = spawnSync('node', [join(root, 'run.mjs'), script], { encoding: 'utf8' });
		expect(node.stderr).toBe('');
		return JSON.parse(node.stdout);
	}
	const whole = { view: 'harbor', owner: 'sketch', sketches: 1, states: 1 };
	const sketch = (later: string) => `import { state } from './state.js';
globalThis.sketchRuns = (globalThis.sketchRuns ?? 0) + 1;
const view = new URL(import.meta.url).searchParams.get('view');
export default async () => {
	state.owner = 'sketch';
	return { view, owner: await (${later}) };
};`;

	it('runs once with its settings, and shares its state with a part that loads later', async () => {
		const later = `import { state } from './state.js';
export const owner = () => state.owner;`;
		const call = "import('./later.js').then(({ owner }) => owner())";
		expect(await run({ 'sketch.js': sketch(call), 'later.js': later })).toEqual(whole);
	});

	it('does so too when it loads a module later that it also uses at once', async () => {
		const call = "import('./state.js').then((module) => module.state.owner)";
		expect(await run({ 'sketch.js': sketch(call) })).toEqual(whole);
	});

	it('reads settings that its address holds where the page names it', async () => {
		const game = `const sketch = new URL("./sketch.js?view=harbor&url=it's", import.meta.url);
globalThis.game = import(/* @vite-ignore */ sketch.href).then((module) => module.default());`;
		const files = { 'main.js': game, 'sketch.js': sketch('state.owner') };
		expect(await run(files)).toEqual(whole);
	});

	it.each([
		['in backticks', '`./sketch.js?view=harbor`'],
		['in backticks, with a setting from the page', `\`./sketch.js?view=\${place}\``],
		['with a setting named inline', "'./sketch.js?inline=2&view=harbor'"],
		['with a setting whose name opens with no-inline', "'./sketch.js?view=harbor&no-inline-css=1'"],
		[
			'on lines of its own, with a comma at its end',
			"\n\t'./sketch.js?view=harbor',\n\timport.meta.url,\n",
		],
	])('reads the settings of an address %s', async (_, address) => {
		const game = `const place = 'harbor';
const sketch = new URL(${address.includes('import.meta.url') ? address : `${address}, import.meta.url`});
globalThis.game = import(/* @vite-ignore */ sketch.href).then((module) => module.default());`;
		const files = { 'main.js': game, 'sketch.js': sketch('state.owner') };
		expect(await run(files)).toEqual(whole);
	});

	it('keeps the values in the settings of an address on the dev server', async () => {
		const root = fixture({
			'main.js': `const place = 'harbor';
export const sketch = new URL(\`./sketch.js?view=\${place}\`, import.meta.url);
export const picked = new URL(\`./\${place}.js?view=\${place}\`, import.meta.url);`,
			'sketch.js': 'export {};',
			'harbor.js': 'export {};',
		});
		const server = await createServer({
			root,
			configFile: false,
			logLevel: 'silent',
			plugins: [null3d()],
			server: { middlewareMode: true, watch: null },
		});
		try {
			const served = (await server.transformRequest('/main.js'))?.code ?? '';
			expect(served).toContain(`new URL("./sketch.js" + \`?view=\${place}\`, import.meta.url)`);
			// A file whose name the page works out has no one address, and stays with Vite.
			expect(served).not.toContain(`"./\${place}.js"`);
		} finally {
			await server.close();
		}
	});

	it('does so too when another plugin makes up the module that it also loads later', async () => {
		const made: Plugin = {
			name: 'made-up-state',
			resolveId: (id) => (id === 'virtual:state' ? '\0virtual:state' : undefined),
			load: (id) =>
				id === '\0virtual:state'
					? `globalThis.stateRuns = (globalThis.stateRuns ?? 0) + 1;
export const state = { owner: 'nobody' };`
					: undefined,
		};
		const call = "import('virtual:state').then((module) => module.state.owner)";
		const files = { 'sketch.js': sketch(call).replace('./state.js', 'virtual:state') };
		expect(await run(files, [made])).toEqual(whole);
	});

	it('builds when the module that it also loads later stays outside the build', async () => {
		const call = "import('node:path').then((path) => path.basename('a/sketch'))";
		const files = { 'sketch.js': `import { sep } from 'node:path';\n${sketch(call)}\nvoid sep;` };
		const outside: Plugin = {
			name: 'outside',
			enforce: 'pre',
			resolveId: (id) => (id === 'node:path' ? { id, external: true } : undefined),
		};
		expect(await run(files, [outside])).toEqual(whole);
	});

	it('does so too when it shares a CommonJS module with a part that loads later', async () => {
		const library = `globalThis.stateRuns = (globalThis.stateRuns ?? 0) + 1;
const state = { owner: 'nobody' };
module.exports = { state, owner: () => state.owner };`;
		const later = "export { owner } from './library.cjs';";
		const call = "import('./later.js').then(({ owner }) => owner())";
		const files = {
			'library.cjs': library,
			'later.js': later,
			'sketch.js': sketch(call).replace('./state.js', './library.cjs'),
		};
		expect(await run(files)).toEqual(whole);
	});

	it('gives a script a new name when a sketch starts to import it, which empties its preload lists', async () => {
		/** The scripts of a build of two pages that share a script, which the sketch imports or not. */
		const built = async (sketch: string) => {
			const root = fixture({
				'index.html': '<script type="module" src="/main.js"></script>',
				'other.html': '<script type="module" src="/other.js"></script>',
				'main.js': `import { load } from './shared.js';
console.log(load, new URL('./sketch.js', import.meta.url), () => import('./more.js'));`,
				'other.js': "import { load } from './shared.js';\nconsole.log(load);",
				'shared.js': "export const load = () => import('./lazy.js');",
				'lazy.js': "import { dep } from './dep.js';\nexport const lazy = dep + 1;",
				'more.js': "import { dep } from './dep.js';\nexport const more = dep;",
				'dep.js': 'export const dep = globalThis.depth;',
				'sketch.js': sketch,
			});
			await build({
				root,
				logLevel: 'silent',
				configFile: false,
				plugins: [null3d()],
				build: {
					rolldownOptions: {
						input: { main: join(root, 'index.html'), other: join(root, 'other.html') },
						// Fixed groups put each module in the same script in both builds.
						output: {
							codeSplitting: {
								groups: [
									{ name: 'helper', test: /preload-helper/ },
									{ name: 'shared', test: /shared\.js/ },
									{ name: 'dep', test: /dep\.js/ },
								],
							},
						},
					},
				},
			});
			const folder = join(root, 'dist/assets');
			return new Map(
				readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), 'utf8')]),
			);
		};
		const imported = await built(
			"import { load } from './shared.js';\nexport default () => [load(), import('./more.js')];",
		);
		const alone = await built("export default () => [import('./more.js')];");
		const shared = (files: Map<string, string>) =>
			[...files].find(([name]) => name.startsWith('shared-'))?.[1];
		// A worker runs the shared script in the first build only, which empties its lists there.
		expect(shared(imported)).not.toContain('__vite__mapDeps(');
		expect(shared(alone)).toContain('__vite__mapDeps(');
		// A name that both builds write holds the same bytes in both.
		const differ = [...imported]
			.filter(([name, text]) => alone.has(name) && alone.get(name) !== text)
			.map(([name]) => name);
		expect(differ).toEqual([]);
	});

	it.each([
		[true, undefined],
		['hidden', undefined],
		['inline', undefined],
		[true, 'maps/[name]-[chunkhash].js.map'],
		['hidden', 'maps/[name]-[chunkhash].js.map'],
	] as const)(
		'keeps the source map of a script whose preload lists it empties for a worker, with sourcemap %p and the map file pattern %p',
		async (sourcemap, sourcemapFileNames) => {
			const root = fixture({
				'index.html': '<script type="module" src="/main.js"></script>',
				'main.js':
					"import { dep } from './dep.js';\nconsole.log(dep, new URL('./sketch.js', import.meta.url), () => import('./more.js'));\n",
				'sketch.js':
					"import { dep } from './dep.js';\nexport const load = () => import('./lazy.js');\nexport const after = () => {\n\tthrow new Error('after the list ' + dep);\n};\nexport default load;\n",
				'lazy.js':
					"import { dep } from './dep.js';\nimport './lazy.css';\nexport const lazy = dep + 1;\n",
				'lazy.css': 'body { color: red; }\n',
				'more.js': "import { dep } from './dep.js';\nexport const more = dep;\n",
				'dep.js': 'export const dep = globalThis.depth;\n',
			});
			await build({
				root,
				logLevel: 'silent',
				configFile: false,
				build: { sourcemap, rolldownOptions: { output: { sourcemapFileNames } } },
				plugins: [null3d()],
			});
			const found = sourceOf(join(root, 'dist'), 'after the list');
			// A worker runs the sketch, so its import's list is empty, on the line of the message and
			// before it.
			expect(found.code).toMatch(/import\([^)]*lazy-[^)]*\),\[\][^\n]*after the list/);
			expect(found.code).not.toContain('__vite__mapDeps([');
			expect(found.sources.filter((given) => !/sketch\.js:4$/.test(given))).toEqual([]);
		},
	);
});

describe("the map files that a project's pattern names", () => {
	const sourcemapFileNames = 'maps/[name]-[chunkhash].js.map';

	it.each([true, 'hidden'] as const)(
		'keeps the map of a script whose on-demand import has no file to preload, with sourcemap %p',
		async (sourcemap) => {
			const main =
				"console.log(globalThis.early, 'before the import');\nimport('./alone.js').then((module) => console.log(module.alone));\nconsole.log(globalThis.late, 'after the import');\n";
			const root = fixture({
				'index.html': '<script type="module" src="/main.js"></script>',
				'main.js': main,
				'alone.js': 'export const alone = globalThis.late;\n',
			});
			await build({
				root,
				logLevel: 'silent',
				configFile: false,
				build: { sourcemap, rolldownOptions: { output: { sourcemapFileNames } } },
				plugins: [null3d()],
			});
			const found = sourceOf(join(root, 'dist'), 'after the import');
			// Vite gives the import an empty list before the text on its line, and puts no line
			// before the code.
			expect(found.code).toMatch(/alone-[^\n]*,\[\]\)[^\n]*after the import/);
			expect(found.code).not.toContain('__vite__mapDeps');
			const quote = main.indexOf("'after the import");
			expect(found.sources.filter((given) => !/main\.js:3$/.test(given))).toEqual([]);
			expect(found.columns).toEqual(
				found.columns.map(() => quote - (main.lastIndexOf('\n', quote) + 1)),
			);
		},
	);

	it.each([true, 'hidden'] as const)(
		"keeps another plugin's edit of the map file of a script that Vite's preload step leaves alone, with sourcemap %p",
		async (sourcemap) => {
			// Puts a line before each script with a map file, and moves only that file.
			const banner: Plugin = {
				name: 'banner',
				generateBundle(_options, bundle) {
					for (const file of Object.values(bundle)) {
						if (file.type !== 'chunk' || file.sourcemapFileName === null) continue;
						const mapFile = bundle[file.sourcemapFileName];
						if (mapFile?.type !== 'asset') continue;
						file.code = `/* banner */\n${file.code}`;
						const map = JSON.parse(String(mapFile.source)) as { mappings: string };
						mapFile.source = JSON.stringify({ ...map, mappings: `;${map.mappings}` });
					}
				},
			};
			const root = fixture({
				'index.html': '<script type="module" src="/main.js"></script>',
				'main.js':
					"import { shared } from './shared.js';\nconsole.log(shared, globalThis.early);\nconsole.log('after the banner', globalThis.late);\n",
				'shared.js': 'export const shared = globalThis.shared + 1;\n',
			});
			await build({
				root,
				logLevel: 'silent',
				configFile: false,
				build: { sourcemap, rolldownOptions: { output: { sourcemapFileNames } } },
				plugins: [banner, null3d()],
			});
			const found = sourceOf(join(root, 'dist'), 'after the banner');
			expect(found.code).toStartWith('/* banner */\n');
			expect(found.sources.filter((given) => !/main\.js:3$/.test(given))).toEqual([]);
		},
	);
});

describe('the query-extension middleware', () => {
	/** The URL that the middleware leaves for `url`, as Vite's transform would receive it. */
	const rewritten = (url: string): string => {
		const req = { url } as { url?: string };
		queryExtensionMiddleware()(req as never, {} as never, () => {});
		return req.url ?? '';
	};

	it('keeps a dotted query from naming the module type', () => {
		for (const query of ['render-scale=0.5', 'render-scale=0.333', 'x=1.25'])
			expect(rewritten(`/examples/a.ts?${query}`)).toBe(
				`/examples/a.ts?${query}&${QUERY_EXTENSION_PARAM}=1`,
			);
	});

	it('leaves an address whose query cannot be an extension as it is', () => {
		for (const url of [
			'/examples/a.ts',
			'/examples/a.ts?seconds=60',
			'/examples/a.ts?render-scale=0.5&still',
			`/examples/a.ts?render-scale=0.5&${QUERY_EXTENSION_PARAM}=1`,
			'/examples/a.json?x=1.5',
			'/examples/a.wgsl?x=1.5',
		])
			expect(rewritten(url)).toBe(url);
	});
});

describe('the same-origin middleware', () => {
	/** The headers that the middleware leaves on an answer that Vite's CORS step marked. */
	const left = (site: string | undefined, vary: string): Record<string, string> => {
		const headers = new Map<string, string>([
			['vary', vary],
			['access-control-allow-origin', 'https://localhost:5173'],
		]);
		const res = {
			getHeader: (name: string) => headers.get(name.toLowerCase()),
			setHeader: (name: string, value: string) => headers.set(name.toLowerCase(), value),
			removeHeader: (name: string) => headers.delete(name.toLowerCase()),
		};
		const req = { headers: site === undefined ? {} : { 'sec-fetch-site': site } };
		sameOriginMiddleware(req as never, res as never, () => {});
		return Object.fromEntries(headers);
	};

	it("drops Origin from Vary, and the CORS header, on a same-origin request's answer", () => {
		expect(left('same-origin', 'Origin')).toEqual({});
		expect(left('same-origin', 'Origin, Accept-Encoding')).toEqual({ vary: 'Accept-Encoding' });
	});

	it('leaves the answers to other sites and to requests that do not name their site', () => {
		const marked = { vary: 'Origin', 'access-control-allow-origin': 'https://localhost:5173' };
		expect(left('cross-site', 'Origin')).toEqual(marked);
		expect(left('same-site', 'Origin')).toEqual(marked);
		expect(left(undefined, 'Origin')).toEqual(marked);
	});
});
