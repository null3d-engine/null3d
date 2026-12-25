// Builds a project's sketch for the native target with its own Vite and null3D plugin, and stages
// the result into the Android app's assets.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sketchPath } from './project.js';

/** The WebAssembly files of the engine that its native library replaces. */
const ENGINE_WASM = [
	'@null3d/engine/dist/wasm/single/null3d_bg-webgpu.wasm',
	'@null3d/engine/dist/wasm/single/null3d_bg-webgl2.wasm',
	'@null3d/engine/dist/wasm/threaded/null3d_bg-webgpu.wasm',
	'@null3d/engine/dist/wasm/threaded/null3d_bg-webgl2.wasm',
];

/**
 * The Vite and null3D plugin that the project installs. A checkout that runs the packages from
 * source gives its TypeScript source, which needs the source condition and its generated shaders.
 *
 * @param {string} root
 */
async function projectTools(root) {
	const require = createRequire(join(root, 'package.json'));
	let viteEntry;
	let pluginPackage;
	let enginePackage;
	try {
		viteEntry = require.resolve('vite');
		pluginPackage = require.resolve('@null3d/vite-plugin/package.json');
		enginePackage = require.resolve('@null3d/engine/package.json');
	} catch (error) {
		throw new Error(
			`the project needs Vite, @null3d/vite-plugin and @null3d/engine installed. Run bun install. (${error instanceof Error ? error.message : error})`,
		);
	}
	const vite = await import(pathToFileURL(viteEntry).href);
	const pluginDir = dirname(pluginPackage);
	const manifest = JSON.parse(readFileSync(pluginPackage, 'utf8'));
	const exportsField = manifest.exports?.['.'];
	const candidates =
		typeof exportsField === 'string'
			? [exportsField]
			: typeof exportsField === 'object' && exportsField !== null
				? [exportsField['null3d-source'], exportsField.default]
				: ['lib/index.js'];
	const pluginFile = candidates
		.filter((value) => typeof value === 'string')
		.map((value) => join(pluginDir, value))
		.find((value) => existsSync(value));
	if (!pluginFile) throw new Error(`cannot find the @null3d/vite-plugin entry in ${pluginDir}`);
	const plugin = await import(pathToFileURL(pluginFile).href);
	const engineDir = dirname(enginePackage);
	const sourceMode =
		existsSync(join(engineDir, 'src/index.ts')) && !existsSync(join(engineDir, 'lib/index.js'));
	return {
		vite,
		null3d: plugin.default,
		engineDir,
		sourceMode,
	};
}

/**
 * Rewrites a source map so its sources are relative to the project, as the app's log expects.
 *
 * @param {string} root
 * @param {string} mapPath
 */
function normalizeSourceMap(root, mapPath) {
	if (!existsSync(mapPath)) return;
	const map = JSON.parse(readFileSync(mapPath, 'utf8'));
	if (Array.isArray(map.sources)) {
		map.sources = map.sources.map((/** @type {string} */ source) => {
			if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(source) || isAbsolute(source)) return source;
			const resolved = resolve(dirname(mapPath), source);
			const rel = relative(root, resolved).split(sep).join('/');
			return rel === '' || rel.startsWith('../') ? source : rel;
		});
	}
	delete map.sourceRoot;
	delete map.sourcesContent;
	writeFileSync(mapPath, JSON.stringify(map));
}

/**
 * Builds the project's sketch for the native target into `out`.
 *
 * @param {{
 *   root: string,
 *   out: string,
 *   nativeLibrary: string,
 *   sketch?: string,
 *   shaderList?: string,
 *   urlSwitches?: boolean,
 * }} options
 */
export async function buildNativeSketch({
	root,
	out,
	nativeLibrary,
	sketch = 'src/sketch.ts',
	shaderList,
	urlSwitches = false,
}) {
	const source = sketchPath(root, sketch);
	if (!existsSync(nativeLibrary))
		throw new Error(`the native library is missing: ${nativeLibrary}`);
	const { vite, null3d, engineDir, sourceMode } = await projectTools(root);
	const modules = Object.fromEntries(ENGINE_WASM.map((key) => [key, nativeLibrary]));
	const shaderFolder = sourceMode
		? (process.env.NULL3D_ENGINE_SHADERS ?? join(engineDir, 'src/generated'))
		: undefined;
	if (sourceMode && (!shaderFolder || !existsSync(join(shaderFolder, 'shaders.ts'))))
		throw new Error(
			`this checkout runs @null3d/engine from source, and its shader modules are missing. Run bun run shaders in the repository, or set NULL3D_ENGINE_SHADERS to a built set.`,
		);
	const listFile = shaderList === '' ? '' : resolve(root, shaderList ?? 'shader-permutations.txt');
	if (shaderList !== undefined && shaderList !== '' && !existsSync(listFile))
		throw new Error(`the shader list ${listFile} does not exist`);
	const list =
		listFile !== '' && existsSync(listFile)
			? relative(root, listFile).split(sep).join('/')
			: undefined;
	const sketchRelative = relative(root, source).split(sep).join('/');
	/** @type {Record<string, unknown>} */
	const resolveOptions = {};
	if (sourceMode) {
		resolveOptions.conditions = ['null3d-source', ...(vite.defaultClientConditions ?? [])];
		if (shaderFolder)
			resolveOptions.alias = [
				{
					find: /^(?:\.\.?\/)+generated\/(shader[a-z0-9-]*)$/,
					replacement: `${shaderFolder}/$1`,
				},
			];
	}
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	try {
		await vite.build({
			root,
			configFile: false,
			logLevel: 'warn',
			resolve: resolveOptions,
			plugins: [
				null3d({
					urlSwitches,
					shaders: list === undefined ? {} : { list },
					native: { sketch: sketchRelative, modules },
				}),
			],
			build: {
				outDir: out,
				emptyOutDir: false,
				minify: false,
				sourcemap: true,
				rollupOptions: {
					output: { codeSplitting: false, sourcemapExcludeSources: true },
				},
			},
		});
	} catch (error) {
		rmSync(out, { recursive: true, force: true });
		throw error;
	}
	for (const script of ['sketch.js', 'worker.js'])
		normalizeSourceMap(root, join(out, `${script}.map`));
	const manifestPath = join(out, 'null3d-native.json');
	if (!existsSync(manifestPath)) throw new Error(`the native build wrote no ${manifestPath}`);
	const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
	const mapped = (manifest.nativeModules ?? []).filter(
		(/** @type {{ package?: string }} */ entry) => entry.package === '@null3d/engine',
	);
	if (mapped.length === 0)
		throw new Error(
			'the native build did not replace the engine WebAssembly module with the Android library',
		);
	return { manifest, sketch: source, listFile: list === undefined ? undefined : listFile };
}

/**
 * Copies a native sketch build into the app's assets, replacing earlier generated files.
 *
 * @param {{ out: string, assets: string }} options
 */
export function stageScene({ out, assets }) {
	rmSync(assets, { recursive: true, force: true });
	mkdirSync(assets, { recursive: true });
	cpSync(out, assets, { recursive: true });
}
