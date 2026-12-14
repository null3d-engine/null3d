// Builds one sketch for the native target of the Vite plugin, with its app assets and manifest.
// Run from the repository root:
//   bun tools/native/build-sketch.ts
// It builds Creek from examples/showcase/creek/sketch.ts into target/native/creek. The engine's
// WebAssembly files take the Android native library that `bun run build:native --android` writes;
// other modules can be mapped with --module <key>=<file>, repeated for each one. A sketch's path is
// relative to the examples folder or to the repository root. Files that the sketch loads by address
// can be copied into the output with --copy-dir <source>:<dest>, repeated for each one.
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { build } from 'vite';
import null3d, {
	DEFAULT_NATIVE_ASSET_BASE,
	NATIVE_MANIFEST,
	type NativeManifest,
} from '../../packages/vite-plugin/src/index.ts';
import { acquirePageBuildLock } from '../lib/build-cache.ts';
import { refuseStaleCore } from '../lib/core-sources.ts';
import { checkNativeOutDir } from '../lib/native-out.ts';
import { refuseInQuietWindow } from '../lib/quiet-window.ts';
import { copyNamedSamples } from '../lib/samples.ts';
import { ensureShaderModules } from '../lib/shader-modules.ts';
import { sourceResolve } from '../lib/source-condition.ts';

const ROOT = join(import.meta.dirname, '../..');
const EXAMPLES = join(ROOT, 'examples');
const DEFAULT_SKETCH = 'showcase/creek/sketch.ts';
const DEFAULT_OUT = join(ROOT, 'target/native/creek');
const DEFAULT_LIBRARY = join(ROOT, 'target/aarch64-linux-android/release/libnull3d_native.so');
const SHADER_LIST = 'shader-permutations.txt';
const ENGINE_WASM = [
	'@null3d/engine/dist/wasm/single/null3d_bg.wasm',
	'@null3d/engine/dist/wasm/threaded/null3d_bg.wasm',
];

/** The option values that the command line gives, by option name. */
function options(args: readonly string[]): Map<string, string[]> {
	const found = new Map<string, string[]>();
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (!arg.startsWith('--')) throw new Error(`unknown argument ${arg}`);
		const value = args[++i];
		if (value === undefined) throw new Error(`${arg} needs a value`);
		const list = found.get(arg) ?? [];
		list.push(value);
		found.set(arg, list);
	}
	return found;
}

/** Rewrites one built script's source map to repository paths and drops its source contents. */
function normalizeSourceMap(root: string, mapPath: string): void {
	if (!existsSync(mapPath)) return;
	const map = JSON.parse(readFileSync(mapPath, 'utf8')) as {
		sources?: string[];
		sourceRoot?: string;
		sourcesContent?: unknown;
	};
	if (Array.isArray(map.sources))
		map.sources = map.sources.map((source) => {
			if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(source) || isAbsolute(source)) return source;
			const resolved = resolve(dirname(mapPath), source);
			const rel = relative(root, resolved).split(sep).join('/');
			return rel === '' || rel.startsWith('../') ? source : rel;
		});
	delete map.sourceRoot;
	delete map.sourcesContent;
	writeFileSync(mapPath, JSON.stringify(map));
}

const args = options(process.argv.slice(2));
const one = (name: string, fallback: string): string => args.get(name)?.at(-1) ?? fallback;
const sketch = one('--sketch', DEFAULT_SKETCH);
const sketchFile = existsSync(resolve(ROOT, sketch))
	? resolve(ROOT, sketch)
	: resolve(EXAMPLES, sketch);
if (!existsSync(sketchFile)) throw new Error(`no sketch at ${relative(ROOT, sketchFile)}`);
const out = resolve(ROOT, one('--out', relative(ROOT, DEFAULT_OUT)));
checkNativeOutDir(ROOT, out);
const assetBase = one('--asset-base', DEFAULT_NATIVE_ASSET_BASE);
const library = resolve(ROOT, one('--library', relative(ROOT, DEFAULT_LIBRARY)));
if (!existsSync(library))
	throw new Error(
		`the Android native library is missing at ${relative(ROOT, library)}: run bun run build:native --android first, or pass --library <file>.`,
	);
const modules: Record<string, string> = {};
for (const key of ENGINE_WASM) modules[key] = library;
for (const mapping of args.get('--module') ?? []) {
	const at = mapping.indexOf('=');
	if (at <= 0) throw new Error(`--module takes <key>=<file>, not ${mapping}`);
	const key = mapping.slice(0, at);
	const file = resolve(mapping.slice(at + 1));
	if (!existsSync(file)) throw new Error(`the native module for ${key} is missing: ${file}`);
	modules[key] = file;
}

const shaderList = one(
	'--shader-list',
	sketchFile === resolve(EXAMPLES, DEFAULT_SKETCH) ? SHADER_LIST : '',
);
const listFile =
	shaderList === ''
		? ''
		: existsSync(resolve(ROOT, shaderList))
			? resolve(ROOT, shaderList)
			: resolve(EXAMPLES, shaderList);
const hasList = listFile !== '' && existsSync(listFile);
const listForPlugin = hasList ? relative(EXAMPLES, listFile).split(sep).join('/') : '';
const sketchFolder = dirname(relative(ROOT, sketchFile)).split(sep).join('/');
const samplesFolder = sketchFolder.startsWith('examples/') ? sketchFolder : '';
const sketchForPlugin = relative(EXAMPLES, sketchFile).split(sep).join('/');
const samplesBase = `${assetBase.endsWith('/') ? assetBase : `${assetBase}/`}samples/`;

refuseInQuietWindow('The native sketch build');
refuseStaleCore(ROOT);
if (hasList && process.env.NULL3D_SHADER_PERMUTATIONS === undefined)
	process.env.NULL3D_SHADER_PERMUTATIONS = listFile;
if (process.env.VITE_NULL3D_SAMPLES_BASE === undefined)
	process.env.VITE_NULL3D_SAMPLES_BASE = samplesBase;
ensureShaderModules(ROOT);
const copyDirs: { source: string; dest: string }[] = [];
for (const spec of args.get('--copy-dir') ?? []) {
	const at = spec.indexOf(':');
	if (at <= 0) throw new Error(`--copy-dir takes <source>:<dest>, not ${spec}`);
	const source = resolve(ROOT, spec.slice(0, at));
	const dest = spec.slice(at + 1);
	const destPath = resolve(out, dest);
	if (!existsSync(source) || !statSync(source).isDirectory())
		throw new Error(`the copied folder is missing: ${source}`);
	if (isAbsolute(dest) || relative(out, destPath).startsWith('..'))
		throw new Error(`--copy-dir dest must stay inside the output folder, not ${dest}`);
	copyDirs.push({ source, dest: destPath });
}
const release = acquirePageBuildLock();
let samples: string[] = [];
try {
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	for (const { source, dest } of copyDirs) cpSync(source, dest, { recursive: true });
	if (samplesFolder !== '') samples = copyNamedSamples(ROOT, join(out, 'samples'), [samplesFolder]);
	await build({
		root: EXAMPLES,
		configFile: false,
		logLevel: 'warn',
		publicDir: false,
		resolve: sourceResolve,
		plugins: [
			null3d({
				shaders: hasList ? { list: listForPlugin } : {},
				native: { sketch: sketchForPlugin, assetBase, modules },
			}),
		],
		build: {
			outDir: out,
			emptyOutDir: false,
			minify: false,
			sourcemap: true,
			rollupOptions: { output: { codeSplitting: false, sourcemapExcludeSources: true } },
		},
	});
	for (const script of ['sketch.js', 'worker.js'])
		normalizeSourceMap(ROOT, join(out, `${script}.map`));
} finally {
	release();
}
const manifest = JSON.parse(readFileSync(join(out, NATIVE_MANIFEST), 'utf8')) as NativeManifest;
console.log(`Wrote the native build of ${sketch} to ${relative(ROOT, out)}:`);
console.log(
	`  sketch ${manifest.sketch}, helper ${manifest.worker ?? 'none'}, ${manifest.assets.length} files, ${samples.length} sample files`,
);
console.log(
	`  ${Object.keys(manifest.workers).length} workers, ${Object.keys(manifest.tasks).length} tasks, ${manifest.nativeModules.length} native modules`,
);
