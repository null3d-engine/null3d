import { describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Rollup } from 'vite';
import { fixture } from '../../../tools/lib/fixture';
import { engineShadersRoot } from './engine-shaders.ts';
import {
	baseNamesIn,
	engineModule,
	FEATURE_MODULES,
	featuresOf,
	fileDigest,
	headFiles,
	type ListedFile,
	listedFiles,
	missingWorkerAssets,
	offlineFiles,
	type WorkerFile,
	workerFilesPlugin,
} from './offline';
import { null3dPackages } from './package-files';

/** A file of a build with nothing in it but the given fields. */
function file(fileName: string, fields: Partial<ListedFile> = {}): ListedFile {
	return {
		fileName,
		entry: false,
		modules: [],
		imports: [],
		loads: [],
		digest: fileName,
		...fields,
	};
}

describe('featuresOf', () => {
	it("names each shader feature as createEngine's preload does", () => {
		expect(featuresOf('generated/shaders-skinning-glsl-draw-index-tone-map-half')).toEqual([
			'skinning',
		]);
		expect(featuresOf('generated/shaders-instance-index-wgsl')).toEqual(['instance_index']);
		expect(featuresOf('generated/shaders-sky-wgsl-tone-map')).toEqual(['sky']);
	});

	it('gives the module of the builds that need several shader features to each of them', () => {
		expect(featuresOf('generated/shaders-hash-and-skinning-wgsl-half')).toEqual([
			'hash',
			'skinning',
		]);
		expect(featuresOf('generated/shaders-hash-and-instance-index-and-lod-fade-wgsl')).toEqual([
			'hash',
			'instance_index',
			'lod_fade',
		]);
	});

	it("puts the start's shader modules and the other engine modules in the start", () => {
		expect(featuresOf('generated/shaders-glsl-draw-index-half')).toEqual([]);
		expect(featuresOf('generated/shaders-wgsl')).toEqual([]);
		expect(featuresOf('generated/shaders')).toEqual([]);
		expect(featuresOf('workers/job-worker')).toEqual([]);
	});

	it('names the features of the loaders', () => {
		expect(featuresOf('scene/gltf-meshopt')).toEqual(['gltf']);
		expect(featuresOf('vendor/basis/basis_transcoder.wasm')).toEqual(['ktx2']);
		expect(featuresOf('scene/panorama')).toEqual(['environment']);
		expect(featuresOf('generated/shaders-environment-glsl')).toEqual(['environment']);
	});

	it("names modules that the engine's source holds", () => {
		const engine = join(import.meta.dirname, '../../engine');
		for (const modules of Object.values(FEATURE_MODULES))
			for (const module of modules) {
				const path = module.endsWith('.wasm')
					? module
					: /^(?:vendor|textures)\//.test(module)
						? `${module}.js`
						: `src/${module}.ts`;
				expect(`${module}: ${existsSync(join(engine, path))}`).toBe(`${module}: true`);
			}
	});
});

describe('engineModule', () => {
	const root = fixture({
		'app/node_modules/@null3d/engine/package.json': '{"name":"@null3d/engine"}',
		'app/node_modules/@null3d/controls/package.json': '{"name":"@null3d/controls"}',
		'repo/packages/engine/package.json': '{"name":"@null3d/engine"}',
	});
	const packageOf = null3dPackages();

	it("names a module by its path in the engine's source or built folder", () => {
		const installed = join(root, 'app/node_modules/@null3d/engine');
		expect(engineModule(join(installed, 'lib/scene/ktx2.js'), packageOf)).toBe('scene/ktx2');
		expect(engineModule(join(installed, 'dist/wasm/single/null3d_bg-webgpu.wasm'), packageOf)).toBe(
			'dist/wasm/single/null3d_bg-webgpu.wasm',
		);
		const source = join(root, 'repo/packages/engine');
		expect(engineModule(join(source, 'src/scene/ktx2.ts?worker'), packageOf)).toBe('scene/ktx2');
	});

	it('names the generated shader modules that the set on this machine holds', () => {
		// A game's build reads the engine's shader modules from the shared set, not the package.
		const set = join(engineShadersRoot(), 'local/0.0.0-test');
		expect(engineModule(join(set, 'shaders-sprites-wgsl.ts'), packageOf)).toBe(
			'generated/shaders-sprites-wgsl',
		);
		expect(engineModule(join(set, 'shader-features.ts'), packageOf)).toBe(
			'generated/shader-features',
		);
	});

	it("leaves out other packages' modules, the project's and virtual ones", () => {
		const controls = join(root, 'app/node_modules/@null3d/controls/lib/orbit.js');
		expect(engineModule(controls, packageOf)).toBeUndefined();
		expect(engineModule(join(root, 'app/src/main.ts'), packageOf)).toBeUndefined();
		expect(engineModule('\0vite/preload-helper.js', packageOf)).toBeUndefined();
	});
});

describe('offlineFiles', () => {
	/**
	 * A small build: a page, its script, the engine's worker, the start's shader module and the
	 * skinning one, a chunk of the KTX2 loader with the transcoder, and the glTF loader, which shares
	 * a chunk with the KTX2 loader and imports the KTX2 loader on demand.
	 */
	const build = [
		file('index.html', { entry: true, text: '<script src="/assets/index-a1.js"></script>' }),
		file('assets/index-a1.js', {
			entry: true,
			imports: ['assets/src-b2.js'],
			text: 'new Worker(new URL("./worker-c3.js", import.meta.url))',
		}),
		file('assets/src-b2.js', { modules: ['index'] }),
		file('assets/worker-c3.js', {
			modules: ['workers/sketch-worker'],
			loads: ['assets/ktx2-d4.js', 'assets/gltf-g7.js'],
			text: '"./shaders-wgsl-e5.js" "./shaders-skinning-wgsl-f6.js"',
		}),
		file('assets/shaders-wgsl-e5.js', { modules: ['generated/shaders-wgsl'] }),
		file('assets/shaders-skinning-wgsl-f6.js', { modules: ['generated/shaders-skinning-wgsl'] }),
		file('assets/ktx2-d4.js', {
			modules: ['scene/ktx2'],
			imports: ['assets/tasks-h8.js'],
			text: '"./basis_transcoder-i9.wasm"',
		}),
		file('assets/basis_transcoder-i9.wasm', { modules: ['vendor/basis/basis_transcoder.wasm'] }),
		file('assets/tasks-h8.js', { modules: ['shared/tasks'] }),
		file('assets/gltf-g7.js', {
			modules: ['scene/gltf'],
			imports: ['assets/tasks-h8.js'],
			loads: ['assets/ktx2-d4.js'],
		}),
		file('assets/index-a1.js.map'),
		file('assets/stray-j0.txt'),
	];

	it("lists the start's files and each feature's own", () => {
		const list = offlineFiles(build);
		expect(list.start).toEqual([
			'assets/index-a1.js',
			'assets/shaders-wgsl-e5.js',
			'assets/src-b2.js',
			'assets/stray-j0.txt',
			'assets/worker-c3.js',
			'index.html',
		]);
		expect(list.features).toEqual({
			gltf: ['assets/gltf-g7.js', 'assets/tasks-h8.js'],
			ktx2: ['assets/basis_transcoder-i9.wasm', 'assets/ktx2-d4.js', 'assets/tasks-h8.js'],
			skinning: ['assets/shaders-skinning-wgsl-f6.js'],
		});
	});

	it('lists the file of the builds that need several features under each of them', () => {
		const combined = [
			...build.map((f) =>
				f.fileName === 'assets/worker-c3.js'
					? { ...f, text: `${f.text} "./shaders-hash-and-skinning-wgsl-k1.js"` }
					: f,
			),
			file('assets/shaders-hash-and-skinning-wgsl-k1.js', {
				modules: ['generated/shaders-hash-and-skinning-wgsl'],
			}),
		];
		const list = offlineFiles(combined);
		expect(list.features.skinning).toEqual([
			'assets/shaders-hash-and-skinning-wgsl-k1.js',
			'assets/shaders-skinning-wgsl-f6.js',
		]);
		expect(list.features.hash).toEqual(['assets/shaders-hash-and-skinning-wgsl-k1.js']);
		expect(list.start).not.toContain('assets/shaders-hash-and-skinning-wgsl-k1.js');
	});

	it('gives a feature the table of shared paragraphs that its modules name, never the start', () => {
		const table = file('assets/shader-paragraphs-wgsl.js', {
			text: 'export const SHARED_0 = `uniform vec4 shared;`;',
		});
		// The start's device module keeps its own paragraphs, so it names no table.
		const withTable = [
			...build.map((f) =>
				f.fileName === 'assets/shaders-skinning-wgsl-f6.js'
					? { ...f, loads: [...f.loads, table.fileName] }
					: f,
			),
			table,
		];
		const list = offlineFiles(withTable);
		expect(list.features.skinning).toEqual([table.fileName, 'assets/shaders-skinning-wgsl-f6.js']);
		expect(list.start).not.toContain(table.fileName);
		for (const files of Object.values(list.features))
			if (files !== list.features.skinning) expect(files).not.toContain(table.fileName);
	});

	it("keeps a feature's file in the start when a start file imports it statically", () => {
		const imported = build.map((f) =>
			f.fileName === 'assets/src-b2.js' ? { ...f, imports: ['assets/ktx2-d4.js'] } : f,
		);
		const list = offlineFiles(imported);
		expect(list.start).toContain('assets/ktx2-d4.js');
		expect(list.start).toContain('assets/tasks-h8.js');
		expect(list.features.ktx2).toEqual(['assets/basis_transcoder-i9.wasm']);
	});

	it("puts both GPU paths' renderers and their shared code in the start", () => {
		// The render worker loads one GPU path's renderers on demand, and starts the code that both
		// paths share beside them; each path's file imports that shared file.
		const worker = 'assets/render-worker-m2.js';
		const paths = ['assets/webgpu-renderers-n3.js', 'assets/webgl2-renderers-o4.js'];
		const shared = 'assets/scene-renderer-p5.js';
		const drawing = [
			...build.map((f) =>
				f.fileName === 'assets/index-a1.js'
					? {
							...f,
							text: `${f.text} new Worker(new URL("./render-worker-m2.js", import.meta.url))`,
						}
					: f,
			),
			file(worker, {
				modules: ['workers/render-worker'],
				loads: [...paths, shared],
				text: '"./shaders-wgsl-e5.js"',
			}),
			...paths.map((name, i) =>
				file(name, {
					modules: [i === 0 ? 'render/webgpu-renderers' : 'render/webgl2-renderers'],
					imports: [worker, shared],
				}),
			),
			file(shared, { modules: ['render/scene-renderer'], imports: [worker] }),
		];
		const list = offlineFiles(drawing);
		for (const name of [worker, ...paths, shared]) expect(list.start).toContain(name);
		for (const files of Object.values(list.features))
			for (const name of [...paths, shared]) expect(files).not.toContain(name);
	});

	it('gives a version that changes with the names and the bytes of the files', () => {
		const renamed = build.map((f) =>
			f.fileName === 'assets/stray-j0.txt' ? { ...f, fileName: 'assets/stray-k1.txt' } : f,
		);
		const edited = build.map((f) =>
			f.fileName === 'index.html' ? { ...f, digest: `${f.digest} edited` } : f,
		);
		expect(offlineFiles(build).version).toBe(offlineFiles(build).version);
		expect(offlineFiles(renamed).version).not.toBe(offlineFiles(build).version);
		expect(offlineFiles(edited).version).not.toBe(offlineFiles(build).version);
	});

	it('leaves out a module that a file loads from outside the build', () => {
		const outside = [
			file('index.html', { entry: true, text: '<script src="/assets/index-a1.js"></script>' }),
			file('assets/index-a1.js', { loads: ['node:path', 'assets/later-b2.js'] }),
			file('assets/later-b2.js'),
		];
		expect(offlineFiles(outside).start).toEqual([
			'assets/index-a1.js',
			'assets/later-b2.js',
			'index.html',
		]);
	});

	it("keeps the lists for a page's head, which name no file of their own for the version", () => {
		const head = { 'index.html': ['assets/early-l2.js', 'assets/index-a1.js'] };
		const list = offlineFiles(build, head);
		expect(list.head).toEqual(head);
		expect(list.version).toBe(offlineFiles(build).version);
		expect(offlineFiles(build).head).toEqual({});
	});
});

describe('headFiles', () => {
	const chunk = (fileName: string, code: string, imports: string[] = []) =>
		({ type: 'chunk', fileName, code, imports }) as unknown as Rollup.OutputChunk;
	const core = { type: 'asset', fileName: 'assets/null3d_bg-Core0000.wasm' } as Rollup.OutputAsset;
	const names = 'new URL("null3d_bg-Core0000.wasm",import.meta.url)';
	const early = chunk('assets/early-core-AbCd1234.js', names);
	const entry = chunk('entry.js', '', ['assets/page.js', 'assets/math.js']);
	const bundle = (...files: (Rollup.OutputChunk | Rollup.OutputAsset)[]) =>
		Object.fromEntries([early, entry, core, ...files].map((file) => [file.fileName, file]));

	it('names the early script, the entry and each file that it imports, once', () => {
		const files = bundle(
			chunk('assets/page.js', '', ['assets/loader.js', 'assets/math.js']),
			chunk('assets/math.js', ''),
			chunk('assets/loader.js', names, ['assets/math.js', early.fileName, 'entry.js']),
		);
		expect(headFiles(early, entry, files)).toEqual([
			'assets/early-core-AbCd1234.js',
			'entry.js',
			'assets/page.js',
			'assets/math.js',
			'assets/loader.js',
		]);
	});

	it('names nothing for an entry whose files do not load the core', () => {
		const files = bundle(chunk('assets/page.js', ''), chunk('assets/math.js', ''));
		expect(headFiles(early, entry, files)).toBeUndefined();
	});
});

describe('listedFiles', () => {
	const root = fixture({ 'node_modules/@null3d/engine/package.json': '{"name":"@null3d/engine"}' });
	const engine = join(root, 'node_modules/@null3d/engine');
	const chunk = (fileName: string, code: string, fields: object = {}) =>
		({
			type: 'chunk',
			fileName,
			code,
			isEntry: false,
			moduleIds: [],
			imports: [],
			dynamicImports: [],
			sourcemapFileName: null,
			...fields,
		}) as unknown as Rollup.OutputChunk;
	const asset = (fileName: string, source: string, originalFileNames: string[] = []) =>
		({ type: 'asset', fileName, source, originalFileNames }) as unknown as Rollup.OutputAsset;

	it("records the map files of each worker build's script that the main bundle holds", () => {
		const workerFiles = new Map<string, WorkerFile>();
		const plugin = workerFilesPlugin(workerFiles);
		(plugin.generateBundle as (o: object, b: object) => void)(
			{},
			{
				'assets/w.js': chunk('assets/w.js', '', {
					isEntry: true,
					sourcemapFileName: 'maps/w-1.js.map',
				}),
				'assets/lazy.js': chunk('assets/lazy.js', '', { sourcemapFileName: 'maps/lazy-2.js.map' }),
				'assets/same.js': chunk('assets/same.js', '', {
					isEntry: true,
					sourcemapFileName: 'assets/same.js.map',
				}),
				'assets/inline.js': chunk('assets/inline.js', ''),
				'assets/a.wasm': asset('assets/a.wasm', ''),
			},
		);
		expect(Object.fromEntries([...workerFiles].map(([name, file]) => [name, file.maps]))).toEqual({
			// Vite writes a copy of the entry's map beside the entry.
			'assets/w.js': ['maps/w-1.js.map', 'assets/w.js.map'],
			'assets/lazy.js': ['maps/lazy-2.js.map'],
			'assets/same.js': ['assets/same.js.map'],
			'assets/inline.js': [],
			'assets/a.wasm': [],
		});
	});

	it("reads each worker build's record, and leaves out the list of files to fetch beside an import", () => {
		const workerFiles = new Map<string, WorkerFile>();
		const plugin = workerFilesPlugin(workerFiles);
		const workerBundle = {
			'assets/sketch-worker-a.js': chunk('assets/sketch-worker-a.js', '', {
				moduleIds: [join(engine, 'lib/workers/sketch-worker.js')],
				dynamicImports: ['assets/ktx2-b.js'],
			}),
		};
		(plugin.generateBundle as (o: object, b: object) => void)({}, workerBundle);
		const worker =
			'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/tasks-c.js"])))=>i.map(i=>d[i]);import("./ktx2-b.js")';
		const bundle = {
			'assets/sketch-worker-a.js': asset('assets/sketch-worker-a.js', worker),
			'assets/shaders-wgsl-d.js': asset('assets/shaders-wgsl-d.js', 'const PART_0 = 1;', [
				'node_modules/@null3d/engine/lib/generated/shaders-wgsl.js',
			]),
			'assets/main-e.js': chunk('assets/main-e.js', 'x', { isEntry: true }),
		} as Rollup.OutputBundle;
		const files = listedFiles(bundle, workerFiles, null3dPackages(), root);
		expect(files).toEqual([
			{
				fileName: 'assets/sketch-worker-a.js',
				entry: false,
				modules: ['workers/sketch-worker'],
				imports: [],
				loads: ['assets/ktx2-b.js'],
				digest: fileDigest(worker),
				text: 'import("./ktx2-b.js")',
			},
			{
				fileName: 'assets/shaders-wgsl-d.js',
				entry: false,
				modules: ['generated/shaders-wgsl'],
				imports: [],
				loads: [],
				digest: fileDigest('const PART_0 = 1;'),
				text: undefined,
			},
			{
				fileName: 'assets/main-e.js',
				entry: true,
				modules: [],
				imports: [],
				loads: [],
				digest: fileDigest('x'),
				text: 'x',
			},
		]);
	});
});

describe('missingWorkerAssets', () => {
	/** A bundle that holds one worker chunk, which names `named` in its code. */
	const bundleOf = (named: string): Rollup.OutputBundle =>
		({
			'assets/worker.js': { type: 'chunk', fileName: 'assets/worker.js', code: `load("${named}")` },
		}) as unknown as Rollup.OutputBundle;

	const worker = (source: string, chunk = false): WorkerFile => ({
		moduleIds: [source],
		imports: [],
		loads: [],
		chunk,
		maps: [],
	});

	it('finds a worker asset that a file names but the bundle lacks', () => {
		const workers = new Map<string, WorkerFile>([
			['assets/shaders-skinning-wgsl-a1.js', worker('/repo/shaders-skinning-wgsl.js')],
			['assets/unused-b2.js', worker('/repo/unused.js')],
			['assets/worker.js', worker('/repo/worker.ts', true)],
		]);
		expect(missingWorkerAssets(bundleOf('./assets/shaders-skinning-wgsl-a1.js'), workers)).toEqual([
			{
				fileName: 'assets/shaders-skinning-wgsl-a1.js',
				source: '/repo/shaders-skinning-wgsl.js',
			},
		]);
	});

	it('finds nothing when the bundle holds every file that a file names', () => {
		const workers = new Map<string, WorkerFile>([
			['assets/shaders-skinning-wgsl-a1.js', worker('/repo/shaders-skinning-wgsl.js')],
		]);
		const bundle = {
			'assets/worker.js': { type: 'chunk', fileName: 'assets/worker.js', code: 'load("a")' },
			'assets/shaders-skinning-wgsl-a1.js': {
				type: 'asset',
				fileName: 'assets/shaders-skinning-wgsl-a1.js',
				source: '',
			},
		} as unknown as Rollup.OutputBundle;
		expect(missingWorkerAssets(bundle, workers)).toEqual([]);
	});
});

describe('baseNamesIn', () => {
	/** The names that one pattern of every base name finds in `text`, as the search did before. */
	const byPattern = (bases: readonly string[], text: string) => {
		const literal = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const pattern = new RegExp(
			[...bases]
				.sort((a, b) => b.length - a.length)
				.map(literal)
				.join('|'),
			'g',
		);
		return [...text.matchAll(pattern)].map(([name]) => name);
	};

	it('finds names in quotes, after a folder and inside a longer name', () => {
		const find = baseNamesIn(['index-Ab3_x.js', 'shaders-wgsl-half-Q1w2.js', 'room.ktx2']);
		const text =
			'import("./index-Ab3_x.js");const a=["assets/shaders-wgsl-half-Q1w2.js"],b=new URL("room.ktx2",import.meta.url),c="xindex-Ab3_x.js";';
		expect(find(text).sort()).toEqual([
			'index-Ab3_x.js',
			'index-Ab3_x.js',
			'room.ktx2',
			'shaders-wgsl-half-Q1w2.js',
		]);
	});

	it("finds a name whose extension begins another name's", () => {
		const find = baseNamesIn(['data.json', 'data.js']);
		expect(find('"data.json" "data.js"').sort()).toEqual(['data.js', 'data.js', 'data.json']);
	});

	it('finds names with spaces, and names with no extension, as one pattern does', () => {
		for (const bases of [
			['my file.js', 'plain-Ab.js'],
			['LICENSE', 'plain-Ab.js'],
		]) {
			const text = 'a "my file.js" b "plain-Ab.js" c LICENSE';
			expect(baseNamesIn(bases)(text).sort()).toEqual(byPattern(bases, text).sort());
		}
	});

	it('finds every name that one pattern of every base name finds', () => {
		let seed = 7;
		const random = (below: number) => {
			seed = (seed * 1103515245 + 12345) % 2 ** 31;
			return seed % below;
		};
		const parts = ['a', 'b', 'shaders', 'wgsl', 'half', 'Xy', '9_', '$', '~'];
		const bases = Array.from({ length: 300 }, () => {
			const words = Array.from({ length: 1 + random(4) }, () => parts[random(parts.length)]);
			return `${words.join('-')}-${random(1000)}${['.js', '.json', '.css', '.wasm'][random(4)]}`;
		});
		const find = baseNamesIn(bases);
		for (let round = 0; round < 50; round++) {
			const text = Array.from({ length: 40 }, () =>
				random(3) === 0 ? bases[random(bases.length)] : ['"', '/', ' ', ',', 'x'][random(5)],
			).join('');
			const found = new Set(find(text));
			for (const name of byPattern(bases, text)) expect(found.has(name)).toBe(true);
		}
	});
});
