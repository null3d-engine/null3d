import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path';
import MagicString from 'magic-string';
import type {
	Connect,
	DevEnvironment,
	EnvironmentModuleNode,
	HotUpdateOptions,
	HtmlTagDescriptor,
	LibraryFormats,
	Logger,
	Plugin,
	ResolvedConfig,
	Rollup,
} from 'vite';
import { mayCallAssetUrl, rewriteAssetUrlCalls } from './asset-url.ts';
import {
	ASSET_FOLDER,
	type AssetOptions,
	assetType,
	cachedFile,
	cacheFolder,
	OPTIMIZED_MODEL,
	optimizedModel,
} from './assets.ts';
import { CompilerPool } from './compile-pool.ts';
import { compressAnswers, compressedFiles, fromLoopback } from './compress.ts';
import { writeWgslDeclaration } from './declarations.ts';
import {
	ENGINE_SHADERS_ENV,
	engineShaderFolder,
	engineShadersRoot,
	ensureEngineShaders,
} from './engine-shaders.ts';
import { buildEngineShadersLocally } from './engine-shaders-local.ts';
import { HashPool } from './hash-pool.ts';
import {
	type ChangedLiteral,
	changedLiterals,
	FileUpdates,
	GPU_PATH_EVENT,
	HOT_CLIENT,
	HOT_CLIENT_ADDRESS,
	HOT_CLIENT_ID,
	HotState,
	hotClientCode,
	hotKey,
	PERMUTATION_WORD_EVENT,
	UNLISTED_WORD_EVENT,
	UNSHIPPED_PATH_EVENT,
	unshippedPathWarning,
	WGSL_UPDATE_EVENT,
	type WgslUpdate,
} from './hot.ts';
import {
	BUILD_SET_FILE,
	buildSets,
	listedSetModule,
	loadBuilds,
	MATERIAL_BUILDS_ADDRESS,
	MaterialBuilds,
	ModuleBuilds,
} from './material-builds.ts';
import {
	classicModulePath,
	finishNative,
	HOST_SERVICE_IMPORT,
	NATIVE_SKETCH_ENTRY_ID,
	type NativeOptions,
	type NativeState,
	nativeBuild,
	nativeHooks,
	nativeScriptHelpers,
	nativeSketchEntryPath,
	nativeSketchEntrySource,
	processNativeChunk,
	resetNativeBuild,
	resolveNativeHostService,
	transformNativeModule,
} from './native.ts';
import { checkPackageVersions, NULL3D_PACKAGE_IDS } from './null3d-packages.ts';
import {
	engineModule,
	engineModulesOf,
	FILES_LIST,
	featuresOf,
	fileDigest,
	headFiles,
	listedFiles,
	missingWorkerAssets,
	type OfflineFiles,
	offlineFiles,
	offlineList,
	type WorkerFile,
	workerFilesPlugin,
} from './offline.ts';
import { narrowShaderPack, ShaderPack, TOO_MANY_PLACES, templateLiteral, UNPACK } from './pack.ts';
import { null3dPackages } from './package-files.ts';
import {
	contentHash,
	emitParagraphTables,
	rewriteCopyFile,
	type TableModuleFile,
	tableImportsOfFile,
} from './paragraphs.ts';
import { writePackedCopies } from './precompress.ts';
import { ShaderCache, shaderCacheOff } from './shader-cache.ts';
import type { ShaderProblem } from './shader-compiler.ts';
import {
	builtWords,
	holdWord,
	isHalfPrecisionModule,
	listedCompiler,
	moduleWords,
	NO_HALF_PRECISION_MODULE,
	narrowShaderModule,
	ShaderList,
	type ShaderOptions,
	shaderMarkersModule,
	shippedTargets,
	targetOfModule,
	UNLISTED_MODULE,
	UnlistedWords,
	webgl2OnlyWords,
	wordText,
} from './shader-list.ts';
import type { CompiledWgsl } from './shader-types.ts';
import { SHARED_MODULE, SharedModules } from './shared-modules.ts';
import {
	editedWithInlineMaps,
	PRELOAD_MARK,
	replaceOnLines,
	rewriteWithMaps,
	sourceText,
	stableFileReferences,
	syncMapFiles,
} from './source-map-edits.ts';
import { manifestRelativeTo, quotedNames, startFilesManifest } from './start-files.ts';
import {
	buildsError,
	buildsWarnings,
	compileLiteral,
	compileTaggedWgsl,
	compileWgslFile,
	findTaggedWgsl,
	type ShaderOrError,
	WGSL_TAG,
	type WgslError,
	type WgslSource,
} from './wgsl.ts';
import { WgslModules } from './wgsl-modules.ts';
import { WORDS_PATH, WordBuilds, type WordReports } from './word-builds.ts';
import { directImports, workerPreloadPlugin } from './worker-preload.ts';

export type { AssetOptions } from './assets.ts';
export type { NativeManifest, NativeOptions, NativeWasmChoice } from './native.ts';
export {
	DEFAULT_NATIVE_ASSET_BASE,
	NATIVE_MANIFEST,
	NATIVE_SKETCH_SCRIPT,
	NATIVE_START_OPTIONS_GLOBAL,
	NATIVE_WORKER_NAME_GLOBAL,
	NATIVE_WORKER_SCRIPT,
} from './native.ts';
export { FILES_LIST, type OfflineFiles } from './offline.ts';
export type { GpuPath, ShaderOptions } from './shader-list.ts';
export type * from './shader-types.ts';

/** Headers that make a page cross-origin isolated, which shared memory and worker threads need. */
export const ISOLATION_HEADERS: Readonly<Record<string, string>> = {
	'Cross-Origin-Opener-Policy': 'same-origin',
	'Cross-Origin-Embedder-Policy': 'require-corp',
};

/** Where `bun run dev-cert` writes the local HTTPS certificate. */
export const DEV_CERT_DIR = 'target/dev-cert';

export interface Null3dPluginOptions {
	/**
	 * Serve HTTPS on the local network with the certificate in `certDir`, such as one made with
	 * mkcert. Phones and tablets reached over the network need HTTPS for shared memory and WebGPU.
	 * The server then listens on every network interface, unless the project's `server.host` or
	 * Vite's `--host` names another choice.
	 */
	https?: boolean;
	/**
	 * Serve the `https` server over HTTP/2, which sends every request at once on one connection,
	 * where HTTP/1.1 sends six at a time. The dev server sends each module as its own file, and every
	 * engine thread loads its own copies, so a page asks for hundreds. The default is false, because
	 * Safari on an iPad sometimes stops while a worker loads its modules over HTTP/2.
	 */
	http2?: boolean;
	/** Directory that holds `cert.pem` and `key.pem`; the default is `target/dev-cert` under the project root. */
	certDir?: string;
	/**
	 * Write a TypeScript declaration beside each `.wgsl` file that a module imports, such as
	 * `glow.wgsl.d.ts` beside `glow.wgsl`, with the types of the file's uniforms. The default is
	 * true. Set it to false in a project without TypeScript.
	 */
	wgslDeclarations?: boolean;
	/**
	 * Options of the asset tool for the models that modules import with `?optimized`, such as
	 * `import city from './city.glb?optimized'`. The import gives the optimized model's address,
	 * which `assets.loadGltf` takes. The tool comes from `@null3d/cli`, which the project installs.
	 */
	assets?: AssetOptions;
	/**
	 * Let the page's address set the engine's test switches, such as `?gpu=` and `?hold=`, in
	 * production builds too. Without the option, development builds read them and production builds
	 * do not, so a link cannot change how a shipped game runs, and a production build warns in the
	 * console when the address holds some. An explicit false turns them off in every build, the dev
	 * server's and the `null3d` command's included, without the warning. Turn it on for builds of
	 * test and benchmark pages. A native app holds the half precision shaders only with the switches
	 * on, because only a switch asks for them.
	 */
	urlSwitches?: boolean;
	/**
	 * Build the project's native target: one classic script from the sketch, one for the helper
	 * thread's worker modules, and the app assets they load. See section 2.2 of the native port plan.
	 */
	native?: NativeOptions;
	/**
	 * Options for the engine's shader set. `list` names the file of the permutation words that the
	 * project's pages draw with, as `bunx @null3d/cli shaders record` writes it, relative to Vite's
	 * root. A production build then copies only the shader builds of those words. The dev server
	 * warns about each word that a page draws with and the list lacks. `modules` names the files of
	 * WGSL that the project's own shaders share and import from.
	 */
	shaders?: ShaderOptions;
	/**
	 * Write a copy of each of the build's files, compressed at Brotli's best quality, beside the file
	 * with `.br` after its name, for a host that sends such copies. Many hosts compress on the fly at
	 * a quicker level, which makes the engine's core about a quarter larger to download. Give the
	 * build a shader list too: without one, the copies leave out the engine's own shader files, whose
	 * whole set would take very long to compress.
	 */
	precompress?: boolean;
}

/** Sets the isolation headers on every response, including `.wasm` files and worker scripts. */
export const isolationMiddleware: Connect.NextHandleFunction = (_req, res, next) => {
	for (const [name, value] of Object.entries(ISOLATION_HEADERS)) res.setHeader(name, value);
	next();
};

/** Build files whose names carry a content hash, which never change under that name. */
const HASHED_ASSET = /^\/assets\/[^/?]+-[\w-]{8}\.\w+(\?|$)/;

/**
 * Lets the browser keep hashed build files, as a host should. Each engine thread loads its own copy
 * of its script and the core's loader; without this, the browser checks each copy with the server
 * in turn, one round trip per thread.
 */
export const immutableAssetsMiddleware: Connect.NextHandleFunction = (req, res, next) => {
	if (HASHED_ASSET.test(req.url ?? ''))
		res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
	next();
};

/**
 * Takes `Origin` out of the Vary header of an answer to a request from the page's own origin, with
 * the CORS header that the origin chose. Vite's CORS step marks every answer as varying by the
 * request's Origin. The engine's page downloads the sketch module early with `fetch`, which sends no
 * Origin, and the worker's import of it sends one. Without this, the browser cannot use the early
 * copy and asks the server again, one round trip per such file. A request from the same origin needs
 * no CORS header, and the browser names such a request in its Sec-Fetch-Site header.
 */
export const sameOriginMiddleware: Connect.NextHandleFunction = (req, res, next) => {
	if (req.headers['sec-fetch-site'] !== 'same-origin') return next();
	const vary = String(res.getHeader('Vary') ?? '')
		.split(',')
		.map((field) => field.trim())
		.filter((field) => field !== '' && field.toLowerCase() !== 'origin');
	if (vary.length > 0) res.setHeader('Vary', vary.join(', '));
	else res.removeHeader('Vary');
	res.removeHeader('Access-Control-Allow-Origin');
	next();
};

/**
 * The HTTPS server's settings: the certificate, and HTTP/1.1 only unless `http2` asks for HTTP/2.
 * Vite serves HTTPS over HTTP/2, where Safari on iPad sometimes stalls while a worker loads its
 * modules: a development server sends each module as its own file, and every engine thread loads
 * its own copies.
 */
function httpsOptions(certificate: { cert: Buffer; key: Buffer }, http2: boolean) {
	return http2 ? certificate : { ...certificate, ALPNCallback: () => 'http/1.1' };
}

function readCertificate(root: string, certDir: string): { cert: Buffer; key: Buffer } {
	const dir = resolve(root, certDir);
	const cert = resolve(dir, 'cert.pem');
	const key = resolve(dir, 'key.pem');
	if (!existsSync(cert) || !existsSync(key)) {
		throw new Error(
			`null3D: no HTTPS certificate in ${dir}. Put cert.pem and key.pem there, or set certDir to their folder. Docs: getting-started/hosting.`,
		);
	}
	return { cert: readFileSync(cert), key: readFileSync(key) };
}

/** A call that may name the URL host service's `assetUrl` helper. */
const ASSET_URL_CALL = /\bassetUrl\b/;

/**
 * A script that a page passes by address, such as `new URL('./sketch.ts', import.meta.url)`. The
 * address can carry settings that the script reads, such as `./sketch.ts?view=harbor`. Between
 * backticks, the settings can hold values that the page works out, but the path cannot.
 */
const SCRIPT_URL =
	/new\s+URL\(\s*(['"`])(\.{1,2}\/(?:(?!\$\{)[^'"`?])+?\.[cm]?[jt]sx?)(\?(?:(?!\1)[^\\\n])*)?\1\s*,\s*import\.meta\.url\s*(?:,\s*)?\)/g;

/**
 * A query that tells Vite how to treat a file, and so is no setting of a script. A setting may have
 * the same name with a value, as in `?inline=2`.
 */
const VITE_QUERY = /[?&](?:raw|sharedworker|url|worker|(?:no-)?inline)(?=&|$)/;

/**
 * Marks a copied shader file's address in a transformed module until the build knows where the
 * module that names it lands. The mark is not a path, so no bundler resolves it; `generateBundle`
 * replaces it with the address from that module's own place in the output.
 */
const SHADER_URL_MARK = '__null3d_shader__';

/**
 * The expression of a copied file's address, as a `URL`, in a transformed module. The address
 * passes through a function, so the bundler's own step for `new URL(..., import.meta.url)` leaves
 * the mark for `generateBundle`.
 */
function copiedFileUrl(name: string): string {
	return `((u) => new URL(u, import.meta.url))(${JSON.stringify(SHADER_URL_MARK + name)})`;
}

/** Text just before a script address that a worker constructor takes; Vite builds those itself. */
const WORKER_BEFORE = /new\s+(?:Shared)?Worker\(\s*$/;

/** The engine core's files, which every production build ships. */
export const CORE_FILES = [
	'threaded/null3d.js',
	'threaded/null3d_bg-webgpu.wasm',
	'threaded/null3d_bg-webgl2.wasm',
	'single/null3d.js',
	'single/null3d_bg-webgpu.wasm',
	'single/null3d_bg-webgl2.wasm',
];

/**
 * The engine's early script, which starts the core's download as soon as a page's HTML arrives.
 * A production build ships it as a file of its own, and each page whose scripts load the core gets
 * a script tag for it.
 */
export const EARLY_CORE_MODULE = '@null3d/engine/early-core';

/**
 * The engine's import of one of its generated shader modules, as its own files write it: from a
 * file at any depth inside the engine, so the path climbs one or more folders to `generated/`.
 */
const ENGINE_GENERATED = /^(?:\.\.?\/)+generated\/([A-Za-z0-9_.-]+)$/;

/** The `lib` folder of an engine package, when the importer sits inside it. */
function engineLibFolder(importer: string): string | undefined {
	const marker = '/lib/';
	const at = importer.lastIndexOf(marker);
	return at < 0 ? undefined : importer.slice(0, at + marker.length);
}

/** Tells the developer where the engine's shaders come from, and why a first build waits. */
function reportShaderSource(message: string): void {
	console.log(message);
}

/**
 * The script tag of the early script for a built page, or undefined when the page's scripts do not
 * load the engine core. `htmlFile` is the page's path in the build, and `base` the build's public
 * base. The tag is not `async`: Safari can run an async module after the page's own scripts, while a
 * module without it runs in its place in the page, before them.
 */
export function earlyCoreTag(
	early: Rollup.OutputChunk,
	entry: Rollup.OutputChunk,
	bundle: Rollup.OutputBundle,
	htmlFile: string,
	base: string,
): HtmlTagDescriptor | undefined {
	if (headFiles(early, entry, bundle) === undefined) return undefined;
	const relativeBase = base === '' || base.startsWith('.');
	const path = posix.relative(posix.dirname(htmlFile), early.fileName);
	const src = relativeBase
		? path.startsWith('.')
			? path
			: `./${path}`
		: `${base}${early.fileName}`;
	return {
		tag: 'script',
		attrs: { type: 'module', src },
		injectTo: 'head-prepend',
	};
}

/** A hash's place in the name that the bundler gives a file before it knows the file's bytes. */
const HASH_STAND_IN = /!~\{[\w$]+\}~/g;

/** The files that can name a page's script, besides its source map: pages and manifests. */
const NAMING_FILE = /\.(?:html|json)$/;

/** The module of an HTML page, which Vite builds with its tags. */
const HTML_FILE = /\.html$/;

/**
 * Names a chunk by the hash of its code as the build left it, in each place where the project's
 * naming pattern puts a hash and at that hash's length. The chunk's source map comment and inline
 * map then take the new name, so without a source map the name holds the hash of the file's bytes.
 * With one, the final bytes follow from the hashed code and the name. A chunk that the build
 * changes after the bundler named it then keeps the rule that a name identifies its bytes, so a
 * host may keep the file for good. Its source map takes the matching name, and each page and
 * manifest of the bundle names the new file. A pattern without a hash keeps the name.
 */
function nameByFinalCode(chunk: Rollup.OutputChunk, bundle: Rollup.OutputBundle): void {
	const to = chunk.preliminaryFileName.replace(HASH_STAND_IN, (standIn) =>
		contentHash(chunk.code, standIn.length),
	);
	const from = chunk.fileName;
	if (to === from) return;
	// The whole path first, for a pattern that puts the hash in a folder's name, then the file's own
	// name, as a file in the same folder names it.
	const rename = (text: string) =>
		text.replaceAll(from, to).replaceAll(posix.basename(from), posix.basename(to));
	const map = chunk.sourcemapFileName === null ? undefined : bundle[chunk.sourcemapFileName];
	for (const file of Object.values(bundle)) {
		if (file.type !== 'asset' || (file !== map && !NAMING_FILE.test(file.fileName))) continue;
		const text = sourceText(file.source);
		const renamed = rename(text);
		if (renamed !== text) file.source = renamed;
	}
	if (map !== undefined) {
		map.fileName = rename(map.fileName);
		chunk.sourcemapFileName = map.fileName;
	}
	chunk.code = editedWithInlineMaps(chunk.code, rename);
	chunk.fileName = to;
}

/** The file in which each null3D package lists the third-party code that it ships, with licences. */
const PACKAGE_NOTICES = 'THIRD-PARTY-NOTICES.txt';

/** The file that a production build writes beside the page, with every package's notices. */
export const NOTICES_FILE = 'null3d-third-party-notices.txt';

/** The null3D packages that run as tools on the developer's computer and put no code in a page. */
const TOOL_PACKAGES = new Set(['@null3d/cli', '@null3d/vite-plugin']);

/**
 * The third-party notices of the null3D packages that the project depends on: the engine's first,
 * then each add-on's, by name. The tools' notices stay out, since a page ships none of their code.
 * Null when none has notices, as in a project without the engine.
 */
export function thirdPartyNotices(root: string): string | null {
	const manifest = resolve(root, 'package.json');
	if (!existsSync(manifest)) return null;
	const { dependencies = {}, devDependencies = {} } = JSON.parse(readFileSync(manifest, 'utf8'));
	const require = createRequire(manifest);
	const names = Object.keys({ ...dependencies, ...devDependencies })
		.filter((name) => name.startsWith('@null3d/') && !TOOL_PACKAGES.has(name))
		.sort(
			(a, b) => Number(b === '@null3d/engine') - Number(a === '@null3d/engine') || (a < b ? -1 : 1),
		);
	const texts = names.flatMap((name) => {
		try {
			const file = join(dirname(require.resolve(`${name}/package.json`)), PACKAGE_NOTICES);
			return existsSync(file) ? [readFileSync(file, 'utf8').trimEnd()] : [];
		} catch {
			return [];
		}
	});
	return texts.length > 0 ? `${texts.join('\n\n')}\n` : null;
}

/** Vite's setting that decides which assets become data: addresses. */
type InlineLimit = number | ((file: string, content: Buffer) => boolean | undefined);

/** A test for files of the published null3D packages, installed or in a copy of the repository. */
function null3dPackageFiles(): (file: string) => boolean {
	const packageOf = null3dPackages();
	return (file) => packageOf(file) !== undefined;
}

/**
 * Vite's inline limit with one change: no file of a null3D package becomes a data: address. The
 * engine loads its workers' scripts, its WebAssembly and its shader files by address, and a strict
 * Content-Security-Policy blocks a data: address, as does a worker's origin. `own` is the
 * project's setting, which every other file keeps.
 */
export function inlineLimit(
	own: InlineLimit | undefined,
	isPackageFile: (file: string) => boolean = null3dPackageFiles(),
): InlineLimit {
	return (file, content) => {
		if (isPackageFile(file)) return false;
		if (typeof own === 'function') return own(file, content);
		return own === undefined ? undefined : content.length < own;
	};
}

/**
 * True for a module that a page passes by address for a worker to import, such as a sketch or an
 * add-on's task: a script file whose imports the build must resolve. The address of a script reaches
 * a worker as it is, so a build that copied a TypeScript file with its types would hand the worker a
 * file it cannot parse. Built output under `dist/` ships as it is, as the engine's core does.
 */
function isImportedModule(path: string): boolean {
	const file = path.split('?')[0] ?? path;
	if (file.includes('/dist/')) return false;
	return SCRIPT_FILE.test(file) && existsSync(file);
}

/**
 * Empties the preload lists of the chunks that a worker imports. Vite's preload helper adds a link
 * to the page's head for each file that a dynamic import needs, and it reads `document`, which a
 * worker has not. A sketch module and a task module run in workers, with every chunk they import,
 * so their lists go: an import still fetches its own file, as any worker's import does. An empty
 * list is shorter, so the chunk's source maps move by the same edits, and a position after a list
 * still names its own source.
 */
export function emptyWorkerPreloads(bundle: Rollup.OutputBundle, seeds: readonly string[]): void {
	for (const file of workerReach(seeds, bundle)) {
		const chunk = bundle[file];
		if (chunk?.type !== 'chunk' || !chunk.code.includes('__vite__mapDeps(')) continue;
		const { text, edits } = replaceOnLines(
			chunk.code,
			/__vite__mapDeps\(\[[\d,]*\]\)/g,
			() => '[]',
		);
		rewriteWithMaps(bundle, chunk, text, edits);
	}
}

/**
 * The chunks that a worker runs from the chunks that it imports by address: those chunks and every
 * chunk that they import, at once or on demand. The names are the bundle's, or the ones that the
 * bundler gives the chunks before it hashes them.
 */
function workerReach(
	seeds: Iterable<string>,
	chunks: Readonly<Record<string, Rollup.RenderedChunk | Rollup.OutputChunk | Rollup.OutputAsset>>,
): Set<string> {
	const seen = new Set(seeds);
	for (const file of seen) {
		const chunk = chunks[file];
		if (chunk === undefined || !('imports' in chunk)) continue;
		for (const next of [...chunk.imports, ...chunk.dynamicImports]) seen.add(next);
	}
	return seen;
}

/**
 * True when `address`, named by a module at `importer`, is one of the engine's generated shader
 * device modules. The shader build writes those beside `shaders.ts` and its combination modules, and
 * they hold shader text rather than a sketch. A build that read each one to look for `defineSketch`
 * spent a pass over the whole set. Both files may sit in the installed package or in the cache that
 * a project shares, so the names decide and the folder does not.
 */
function isGeneratedShaderFile(importer: string, address: string): boolean {
	const name = importer.slice(importer.lastIndexOf('/') + 1);
	return GENERATED_MODULE.test(name) && /^\.\/shaders-[a-z0-9-]+\.js$/.test(address);
}

/** The name of one of the engine's generated shader modules: the main module, or one it names. */
const GENERATED_MODULE = /^shaders(?:-[a-z0-9-]+)?\.[cm]?[jt]s$/;

/** The name of the generated module that names the words a narrowed shader set holds. */
const LISTED_MODULE = /^shader-permutations\.[cm]?[jt]s$/;

/** The start of the name of the module that stands for every device file a list leaves out. */
const UNLISTED_STEM = 'shaders-unlisted';

/** The start of the name of the module that stands for every half precision file an app leaves out. */
const NO_HALF_STEM = 'shaders-no-half';

/**
 * The module id that stands for a generated module of a GPU path that a build does not ship. The
 * names that the module exports follow it, so one stub serves every table that exports the same
 * names, such as the tables of builds that need several features.
 */
const NO_SHADER_MARK = 'null3d:no-shader/';
const NO_SHADER_ID = `\0${NO_SHADER_MARK}`;

/** The start of the id of a stub module, with or without Vite's null byte. */
const NO_SHADER_PATTERN = /^\0?null3d:no-shader\//;

/** The code of a stub module, which exports each name that it stands for as an empty object. */
function stubModule(names: readonly string[]): string {
	return `${names.map((name) => `export const ${name} = {};`).join('\n')}\n`;
}

/**
 * True for the folder of a generated shader set, which holds the marker module that every set has.
 * Only a module of such a folder takes a stub, so a project's own file that happens to share a name
 * never does.
 */
function inShaderSet(folder: string): boolean {
	return ['shader-permutations.ts', 'shader-permutations.js'].some((name) =>
		existsSync(join(folder, name)),
	);
}

/**
 * The names that a generated shader module exports, in the order the shader build writes them. The
 * stub of a module that a build drops exports the same names, so every import of it resolves.
 */
function exportNamesOf(text: string, file: string): string[] {
	const names = [...text.matchAll(/^export (?:const|function|class) ([A-Za-z_$][\w$]*)/gm)].map(
		(match) => match[1] as string,
	);
	if (names.length === 0)
		throw new Error(
			`null3D cannot read the exports of the engine's shader module ${file}, so it cannot stand an empty one in its place. Install the same version of @null3d/vite-plugin as of @null3d/engine, or run bun run shaders in a checkout.`,
		);
	return names;
}

/** The docs on a project's list of permutation words, which the build's report names. */
const SHADER_LIST_DOCS =
	'https://github.com/null3d-engine/null3d/blob/generated/docs/guides/shader-builds.md#build-only-the-shader-permutations-you-draw-with';

/** One generated shader file that the build copies into its output. */
interface ShaderCopy {
	/** Its name in the output, which carries a hash of its final bytes. */
	readonly name: string;
	/** Its name without the hash or the extension, such as `shaders-skinning-wgsl`. */
	readonly stem: string;
	/** The file that holds its bytes: the set's own file, or a narrowed copy of it. */
	readonly bytes: string;
	/** The set's file that it comes from, beside which its tables of paragraphs sit. */
	readonly source: string;
	/** True for a set of the project's own custom shader builds, which the build wrote itself. */
	readonly custom?: boolean;
}

/** A number of bytes in megabytes, as the build's report gives it. */
function megabytes(bytes: number): string {
	return `${Math.round(bytes / 1e6).toLocaleString('en-US')} MB`;
}

/** A WGSL file that a module imports, without a query such as `?raw`. */
const WGSL_FILE = /\.wgsl$/;

/** A script module, whose code the plugin parses for tagged WGSL. */
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/;

/** The parameter that keeps a dotted query from naming a module's extension. */
export const QUERY_EXTENSION_PARAM = 'null3d-query';

/**
 * Keeps a module's query from deciding its type. Vite reads a dotted word at the end of a module's
 * address as the extension, so a sketch at `sketch.ts?render-scale=0.5` parses as JavaScript and
 * fails on its types. The middleware adds a parameter after such a query, which the sketch sees in
 * `import.meta.url` and ignores, and Vite then reads the file's own extension.
 */
export function queryExtensionMiddleware(): Connect.NextHandleFunction {
	return (req, _res, next) => {
		const url = req.url ?? '';
		const at = url.indexOf('?');
		if (at < 0) return next();
		const path = url.slice(0, at);
		const query = url.slice(at + 1);
		if (!SCRIPT_FILE.test(path) || !/\.\w+$/.test(query)) return next();
		req.url = `${url}&${QUERY_EXTENSION_PARAM}=1`;
		next();
	};
}

/** Modules of installed packages, which the plugin leaves as they are. */
const PACKAGE_MODULE = /\/node_modules\//;

/** A file's path from the project's root, as messages name it. */
function projectPath(root: string, file: string): string {
	return relative(root, file).split(sep).join('/');
}

/**
 * Shows WGSL that did not compile in Vite's overlay on the dev server's pages, and in the terminal
 * unless `log` is false.
 */
function showError(environment: DevEnvironment, error: WgslError, log = true): void {
	if (log) environment.logger.error(`${error.message}\n${error.frame}`, { timestamp: true });
	environment.hot.send({
		type: 'error',
		err: { ...error, stack: '', plugin: 'null3d' },
	});
}

/**
 * Gives a build the warnings of WGSL that it compiled. An app build fails for a shader that some of
 * its phones cannot draw, because such a phone gives no error of its own.
 */
function reportWarnings(
	build: { warn(message: string): void; error(message: string): never },
	warnings: readonly string[],
	native: boolean,
): void {
	for (const warning of warnings) {
		if (native && TOO_MANY_PLACES.test(warning))
			build.error(`${warning} An app must run on these phones too, so its build stops here.`);
		build.warn(warning);
	}
}

/**
 * Stops an app's build for a module that came with a compiled shader that some of the app's phones
 * cannot draw. The package that ships the shader wrote the compiler's finding into the module. A
 * linked package lies outside `node_modules`, so every module is read.
 */
function refuseCrowdedPackage(
	build: { error(message: string): never },
	code: string,
	file: string,
): void {
	const found = TOO_MANY_PLACES.exec(code);
	if (found)
		build.error(
			`null3D: a compiled shader in ${file} ${found[0]} and the fragment stage, and some Android phones offer fewer. An app must run on these phones too, so its build stops here. Use a version of the package whose shader needs fewer.`,
		);
}

/** The message and the frame of an error, which tell it from another error. */
function errorText(error: WgslError): string {
	return `${error.message}\n${error.frame}`;
}

/** The WGSL of one file that compiled again, by key. */
interface Recompiled {
	readonly file: string;
	readonly results: readonly { readonly key: string; readonly result: ShaderOrError }[];
}

/** Prints the warnings of WGSL that a hot update compiled, in the dev server's log. */
function showWarnings(environment: DevEnvironment, warnings: readonly string[]): void {
	for (const warning of warnings) environment.logger.warn(warning, { timestamp: true });
}

/** The modules of a changed file that Vite still updates: all but the one the plugin compiled. */
function otherModules(modules: readonly EnvironmentModuleNode[], file: string) {
	return modules.filter((module) => module.id !== file);
}

/**
 * The core files missing from the installed engine package, or null when the project does not
 * install the engine.
 */
export function missingCoreFiles(root: string): string[] | null {
	const require = createRequire(resolve(root, 'package.json'));
	try {
		require.resolve('@null3d/engine/package.json');
	} catch {
		return null;
	}
	return CORE_FILES.filter((file) => {
		try {
			require.resolve(`@null3d/engine/wasm/${file}`);
			return false;
		} catch {
			return true;
		}
	});
}

/**
 * The null3D Vite plugin: isolation headers on the dev and preview servers, optional HTTPS, WGSL
 * compiled for WebGPU and WebGL2 in dev and in builds, hot updates of WGSL on the dev server, and a
 * production build that compiles each sketch module, ships the engine core and starts its download
 * from each page that loads it.
 */
export default function null3d(options: Null3dPluginOptions = {}): Plugin[] {
	const { precompress = false } = options;
	let building = false;
	/**
	 * True on a dev server whose pages ask for the builds that they draw with. A server in Vite's
	 * production mode compiles every build at the load, because its engine leaves the asking out.
	 */
	let buildsByPage = false;
	/** True for a production build of pages, which gets the early script. */
	let buildingPages = false;
	/** The state of a build of the native target, when the plugin's options ask for one. */
	let nativeState: NativeState | undefined;
	const nativeApi = nativeHooks();
	/** The native output files emitted by the main build, so one output is added once. */
	const nativeEmitted = new Set<string>();
	/** The resolved Vite config, which the native build's helper script build reuses. */
	let resolvedConfig: ResolvedConfig | undefined;
	/** True when the build is for the native target. */
	const nativeEnabled = options.native !== undefined;
	/**
	 * The GPU paths whose shaders a build ships. The dev server keeps both, so a developer can test
	 * the other path, and a build narrows the set and the project's own shaders to this.
	 */
	const shipped = shippedTargets(
		nativeEnabled ? { ...options.shaders, gpuPaths: ['webgpu'] } : options.shaders,
	);
	/**
	 * Whether a build ships the shaders that do their color math at half precision. Only a switch in
	 * the page's address asks for them, so an app that reads no switches leaves them out.
	 */
	let shipsHalf = true;
	/** True when the build leaves out the generated shader module `name`. */
	const leavesOut = (name: string): boolean => {
		const target = targetOfModule(name);
		return (target !== null && !shipped[target]) || (!shipsHalf && isHalfPrecisionModule(name));
	};
	/** True when compiled WGSL needs WebGL2 builds: on the dev server, or a build that ships them. */
	const needsGlsl = () => !building || shipped.glsl;
	/** The early script's module, once a build of pages that imports the engine has added it. */
	let earlyCoreId: string | undefined;
	/** True once the build has looked for the early script. */
	let earlyCoreSought = false;
	/** The early script's chunk in a build's bundle, when the build has one. */
	const earlyCoreChunk = (bundle: Rollup.OutputBundle): Rollup.OutputChunk | undefined =>
		earlyCoreId === undefined
			? undefined
			: Object.values(bundle).find(
					(file): file is Rollup.OutputChunk =>
						file.type === 'chunk' && file.facadeModuleId === earlyCoreId,
				);
	let root = process.cwd();
	let base = '/';
	let assetsDir = 'assets';
	/** True when the shader cache is ignored, by the environment or by Vite's `--force`. */
	let noShaderCache = shaderCacheOff();
	/** The third-party notices that a client build writes beside the page; null in other builds. */
	let notices: string | null = null;
	/** What each worker build's files hold, by file name, for the list of files for offline play. */
	const workerFiles = new Map<string, WorkerFile>();
	const packageOf = null3dPackages();
	/** The optimized files that this build has written, so each texture goes in once. */
	const emitted = new Map<string, string>();
	/** The chunks emitted for the scripts that a worker imports, by their rollup reference. */
	const workerChunks = new Set<string>();
	/** The modules of the scripts that a worker imports, which those chunks are built from. */
	const workerModules = new Set<string>();
	/** The chunks as the bundler renders them, by the names that it gives them before it hashes them. */
	let renderedChunks: Readonly<Record<string, Rollup.RenderedChunk>> | undefined;
	/** The chunks that a worker runs, by those names, once a build has rendered its chunks. */
	let workerRun: ReadonlySet<string> | undefined;
	/** The chunks, by those names, whose code Vite's preload step edits once the bundler is done. */
	const preloadChunks = new Set<string>();
	/** The hash of the bytes of each file that a build's list of files for offline play names. */
	let listDigests = new Map<string, string>();
	/** Gives the modules that those scripts use at once and also load later files of their own. */
	const sharedModules = new SharedModules();
	/** The code of each of the project's own modules, without its dependencies'. */
	const projectScripts = (context: Rollup.PluginContext): string[] =>
		[...context.getModuleIds()]
			.filter(
				(id) =>
					!id.startsWith('\0') &&
					!id.includes('/node_modules/') &&
					!packageOf(id.split('?')[0] ?? id),
			)
			.map((id) => context.getModuleInfo(id)?.code ?? '');
	/**
	 * The files for the head of a page that Vite does not build, by entry script: each entry chunk
	 * that loads the core. A page that Vite builds gets its tags from Vite, so its entry has no list.
	 * The plugin's own chunks are entries to the bundler too, but no page names them as its entry:
	 * the early script, and the scripts that a worker imports with the modules that they share.
	 */
	const headLists = (
		early: Rollup.OutputChunk,
		bundle: Rollup.OutputBundle,
	): OfflineFiles['head'] => {
		const head: OfflineFiles['head'] = {};
		for (const file of Object.values(bundle)) {
			if (file.type !== 'chunk' || !file.isEntry || file.fileName === early.fileName) continue;
			const module = file.facadeModuleId;
			if (
				module !== null &&
				(HTML_FILE.test(module) || workerModules.has(module) || sharedModules.separates(module))
			)
				continue;
			const files = headFiles(early, file, bundle);
			if (files !== undefined) head[file.fileName] = files;
		}
		return head;
	};
	/** Hashes the generated shader files on worker threads, so the build goes on meanwhile. */
	const hasher = new HashPool();
	/**
	 * The generated shader files that the build copies instead of bundling, by their output name:
	 * each is named by a hash of its bytes and copied on its own, so the build never holds the
	 * whole set in memory.
	 */
	const copiedShaders = new Map<string, ShaderCopy>();
	/**
	 * The copy of each generated shader file by its path, which the pool works out. A page build and
	 * its workers reach the same files, so each file is read once for the whole build, and a second
	 * name for it waits for the same copy.
	 */
	const shaderCopies = new Map<string, Promise<ShaderCopy>>();
	/** The tables of shared paragraphs that the copies import, which the build emits beside them. */
	const copiedTables = { files: 0, bytes: 0 };
	/** The project's list of permutation words, in a build whose options name one. */
	let shaderList: ShaderList | undefined;
	/** Each word that a build of the engine's shader set answers, as this build has read them. */
	const heldWords = new Set<number>();
	/** The folder of this build's narrowed copies, made when the first one is written. */
	let narrowedFolder: string | undefined;
	/** Writes the text of a narrowed copy, named by its hash, into this build's folder of them. */
	const narrowedCopy = (stem: string, text: string, source?: string): ShaderCopy => {
		narrowedFolder ??= mkdtempSync(join(tmpdir(), 'null3d-shaders-'));
		const name = `${stem}-${contentHash(text)}.js`;
		const bytes = join(narrowedFolder, name);
		if (!existsSync(bytes)) writeFileSync(bytes, text);
		return { name, stem, bytes, source: source ?? bytes };
	};
	/**
	 * The copy of a generated shader file. A file that this build leaves out gives way to one small
	 * module, and the build copies it for every such file. With a list, a
	 * file whose builds the list all names stays whole, a file of which it names some keeps only
	 * those, and a file of which it names none gives way to one module without builds.
	 */
	const copyOf = async (file: string): Promise<ShaderCopy> => {
		const stem = file.slice(file.lastIndexOf('/') + 1).replace(/\.js$/, '');
		if (leavesOut(file)) {
			// The words of a dropped file still answer the project's list, which may hold a word that
			// only the other GPU path builds, such as a morph target's.
			if (shaderList !== undefined)
				for (const word of (await hasher.scan(file)).words) holdWord(heldWords, word);
			const target = targetOfModule(file);
			return target !== null && !shipped[target]
				? narrowedCopy(UNLISTED_STEM, UNLISTED_MODULE)
				: narrowedCopy(NO_HALF_STEM, NO_HALF_PRECISION_MODULE);
		}
		const list = shaderList;
		if (list === undefined)
			return { name: `${stem}-${await hasher.hash(file)}.js`, stem, bytes: file, source: file };
		const { hash, words } = await hasher.scan(file);
		for (const word of words) holdWord(heldWords, word);
		const kept = words.filter((word) => list.holds(word)).length;
		if (kept === words.length)
			return { name: `${stem}-${hash}.js`, stem, bytes: file, source: file };
		if (kept === 0) return narrowedCopy(UNLISTED_STEM, UNLISTED_MODULE);
		const narrowed = narrowShaderModule(
			readFileSync(file, 'utf8'),
			(word) => list.holds(word),
			file,
		);
		return narrowedCopy(stem, narrowed.text, file);
	};
	/** The copy of a generated shader file, worked out on the pool when a module first names it. */
	const shaderCopy = (file: string): Promise<ShaderCopy> => {
		let copy = shaderCopies.get(file);
		if (copy === undefined) {
			copy = copyOf(file);
			shaderCopies.set(file, copy);
		}
		return copy;
	};
	/** Vite's logger, for the build's report of the shader files it copied. */
	let logger: Logger | undefined;
	/** A copied shader file's path in the output, whatever the assets folder is called. */
	const assetPath = (name: string) => (assetsDir === '' ? name : posix.join(assetsDir, name));
	/** Compiles WGSL on worker threads, so the dev server answers other requests meanwhile. */
	const compiler = new CompilerPool();
	/**
	 * Keeps each compiled shader in the project's cache, so a later build skips the compile. A
	 * production build with a shader list compiles the project's custom materials, effects and tone
	 * curves for the listed words alone. The list joins each request before the cache keys it, so
	 * an entry of the whole set never stands for a narrowed one. The dev server reads no list here,
	 * and compiles each build of a custom material when a page first draws with it.
	 */
	const cache = new ShaderCache(() => root, compiler, { disabled: () => noShaderCache });
	const listedWords = () => shaderList?.sorted;
	const wordBuilds = new WordBuilds(
		cache,
		() => buildsByPage,
		(path) => resolve(root, path),
	);
	let shaders = listedCompiler(wordBuilds.compiler, listedWords);
	/** The modules of WGSL that the project's shaders share, in a project whose options list some. */
	let shared: WgslModules | undefined;
	/** The shared modules that the WGSL of each file reaches, by file. */
	const sharedOf = new Map<string, readonly string[]>();
	/**
	 * The files that no page runs, because their module's last load failed. A file is `failed` until
	 * its WGSL compiles: Vite's own update stops at such a module, so the plugin then reloads the
	 * pages. The reload makes each page that asks for the file load it again, so the file is
	 * `reloaded` until a load notes it again. No page runs a `reloaded` file's WGSL, so an edit
	 * that reaches it goes neither to the pages nor to Vite, whose update would reload every page.
	 */
	const unloaded = new Map<string, 'failed' | 'reloaded'>();
	/** The error that each file's WGSL gave when it last did not compile, as text. */
	const lastErrors = new Map<string, string>();
	/** The place where a load last found the WGSL behind each id of `wordBuilds`. */
	const wordSources = new Map<string, WgslSource>();
	/** The WGSL that each slot, a `.wgsl` file or a tagged literal, holds now, with its id. */
	const wordSlots = new Map<
		string,
		{ readonly id: string; readonly order: number; readonly source: WgslSource }
	>();
	/** The number of the last compile of WGSL that started. */
	let wordOrder = 0;
	/**
	 * Notes where the WGSL of a compiled material sits, for the problems of its later builds. `order`
	 * numbers the compile by its start, so a slower compile of older text never hides the newest.
	 */
	const noteWords = (
		slot: string,
		order: number,
		compiled: { readonly shader: CompiledWgsl; readonly source: WgslSource },
	) => {
		if (compiled.shader.kind !== 'material') return;
		const id = compiled.shader.words;
		if (id === undefined) return;
		wordSources.set(id, compiled.source);
		if ((wordSlots.get(slot)?.order ?? 0) <= order)
			wordSlots.set(slot, { id, order, source: compiled.source });
	};
	/** Compiles the `.wgsl` file `id`, whose text is `text`. */
	const compileFile = async (path: string, id: string, text: string): Promise<ShaderOrError> => {
		const order = ++wordOrder;
		const compiled = await compileWgslFile(path, id, text, shaders, needsGlsl());
		if ('shader' in compiled) noteWords(id, order, compiled);
		return compiled;
	};
	/** Compiles the tagged literal at place `index` of the script `file`, whose code is `code`. */
	const compileOneLiteral = async (
		{ literal, index }: ChangedLiteral,
		code: string,
		file: string,
		path: string,
	): Promise<ShaderOrError> => {
		const order = ++wordOrder;
		const compiled = await compileLiteral(literal, code, file, path, shaders, needsGlsl());
		if ('shader' in compiled) noteWords(`${file}#${index}`, order, compiled);
		return compiled;
	};
	/** The builds of custom effects and tone curves on the dev server, which load from virtual modules. */
	const materialBuilds = new MaterialBuilds();
	/**
	 * The code that ends a module whose custom shaders `builds` holds. The dev server serves their
	 * sets as virtual modules. A build writes each set to a file and copies it beside the bundle, as
	 * it copies the engine's shader files, so the bundler never parses, minifies or holds the text.
	 * The set's builds answer the project's list.
	 */
	const finishBuilds = (file: string, builds: ModuleBuilds): string => {
		if (!building) return materialBuilds.finish(file, builds);
		const sets = buildSets(builds.sources, shipped.glsl, templateLiteral);
		for (const set of sets) {
			const name = `${set.name}.js`;
			if (!copiedShaders.has(name)) {
				narrowedFolder ??= mkdtempSync(join(tmpdir(), 'null3d-shaders-'));
				const bytes = join(narrowedFolder, name);
				writeFileSync(bytes, set.code);
				copiedShaders.set(name, { name, stem: set.name, bytes, source: bytes, custom: true });
			}
			if (shaderList !== undefined) for (const word of set.words) holdWord(heldWords, word);
		}
		return loadBuilds(
			sets,
			(name) => `import(/* @vite-ignore */ ${copiedFileUrl(`${name}.js`)}.href)`,
		);
	};
	/** The function that ends a module with compiled shaders, which `pack` holds. */
	const unpacker = (pack: ShaderPack) =>
		pack.unpacker(building ? undefined : `${base}${WORDS_PATH}`);
	/** What the dev server's pages run, to judge each change of WGSL. */
	const hot = new HotState();
	/** The hot updates of each file, so the last save of a quick burst reaches the pages. */
	const fileUpdates = new FileUpdates();
	/** The key of a project module's WGSL on the dev server, which builds and packages lack. */
	const keyOf = (id: string, path: string, literal?: number) =>
		building || PACKAGE_MODULE.test(id) ? undefined : hotKey(path, literal);
	/** Sends hot updates to the dev server's pages. */
	const sendUpdates = (environment: DevEnvironment, updates: WgslUpdate[]) => {
		if (updates.length > 0)
			environment.logger.info(`null3D hot update ${updates.map((u) => u.key).join(', ')}`, {
				timestamp: true,
			});
		environment.hot.send({ type: 'custom', event: WGSL_UPDATE_EVENT, data: { updates } });
	};
	/**
	 * The error that the pages show, and the file that gave it. The pages show one error at a time,
	 * and close it when an update comes.
	 */
	let shown: { readonly file: string; readonly error: WgslError } | undefined;
	/**
	 * Notes that the WGSL of `file` gave `error`, which an edit of any shared module may mend, and
	 * tells whether the file last gave another error or none.
	 */
	const noteError = (file: string, error: WgslError): boolean => {
		const text = errorText(error);
		const fresh = lastErrors.get(file) !== text;
		lastErrors.set(file, text);
		noteFailure(file);
		return fresh;
	};
	/**
	 * Hands WGSL that compiled again to the dev server's pages, file by file. A file whose WGSL did
	 * not compile keeps its shaders on the pages. Its error shows when `always` is true, or when the
	 * file last gave another error or none, and the error that the pages show stays while its file
	 * gives it. The other files still go out: the pages swap each shader that they can take as it
	 * is. Vite's own update stops at a module whose load failed, so a file whose module failed to
	 * load reloads the pages once it compiles. A file that no page has loaded since that reload goes
	 * neither to the pages nor to Vite. Gives the files that went out, and the files whose
	 * new WGSL a page takes only with a new load of their module, which Vite's own update gives.
	 */
	const deliver = (
		environment: DevEnvironment,
		recompiled: readonly Recompiled[],
		always: boolean,
	): { sent: string[]; again: string[] } => {
		const updates: WgslUpdate[] = [];
		const errors: { file: string; error: WgslError }[] = [];
		const sent: string[] = [];
		const again: string[] = [];
		const reloads: string[] = [];
		for (const { file, results } of recompiled) {
			const changed: WgslUpdate[] = [];
			let error: WgslError | undefined;
			for (const { key, result } of results) {
				if ('error' in result) {
					error ??= result.error;
					continue;
				}
				showWarnings(environment, result.warnings);
				if (!hot.holds(key, result.shader)) changed.push({ key, shader: result.shader });
			}
			if (error) {
				const fresh = noteError(file, error) || always;
				// A fault in a shared module gives each file that reaches it the same error.
				const text = errorText(error);
				if (fresh && !errors.some((other) => errorText(other.error) === text))
					errors.push({ file, error });
				continue;
			}
			lastErrors.delete(file);
			const state = unloaded.get(file);
			if (state === 'failed') reloads.push(file);
			else if (state === 'reloaded') continue;
			else if (changed.every(({ key, shader }) => hot.swaps(key, shader))) {
				updates.push(...changed);
				sent.push(file);
			} else again.push(file);
		}
		if (reloads.length > 0) {
			const paths = reloads.map((file) => projectPath(root, file)).join(', ');
			environment.logger.info(`null3D page reload ${paths}`, { timestamp: true });
			environment.hot.send({ type: 'full-reload', path: '*' });
			for (const file of reloads) unloaded.set(file, 'reloaded');
			shown = undefined;
			return { sent: [], again: [] };
		}
		for (const { key, shader } of updates) hot.remember(key, shader);
		const stands =
			shown && lastErrors.get(shown.file) === errorText(shown.error) ? shown : undefined;
		if (updates.length > 0 || (shown && !stands)) sendUpdates(environment, updates);
		if (errors.length === 0 && updates.length > 0 && stands) errors.push(stands);
		for (const { error } of errors) showError(environment, error);
		shown = errors.at(-1) ?? stands;
		return { sent, again };
	};
	/**
	 * Reads a file that changed, and starts an update of it. Vite's watcher drops a save that comes
	 * soon after this one, so the file is read again once the watcher's window has passed.
	 */
	const readChanged = async ({ file, read, server }: HotUpdateOptions) => {
		const update = fileUpdates.start(file);
		const code = await read();
		fileUpdates.check(
			file,
			update,
			code,
			() => readFile(file, 'utf8'),
			() => server.watcher.emit('change', file),
		);
		return { code, update };
	};
	/** Notes the shared modules that the WGSL of `file`, whose text is `code`, reaches. */
	const noteShared = async (file: string, code: string, watch?: (module: string) => void) => {
		if (!shared) return;
		const files = await shared.filesOf(code);
		sharedOf.set(file, files);
		if (watch) for (const module of files) watch(module);
	};
	/** Notes that the WGSL of `file` did not compile, which an edit of any shared module may mend. */
	const noteFailure = (file: string, watch?: (module: string) => void) => {
		if (!shared) return;
		sharedOf.set(file, shared.files);
		if (watch) for (const module of shared.files) watch(module);
	};
	/**
	 * Notes that the module of `file`, at `path` in the project, failed to load with `error`. The
	 * pages run none of its WGSL, so its hot state goes.
	 */
	const noteFailedLoad = (
		path: string,
		file: string,
		error: WgslError,
		watch: (module: string) => void,
	) => {
		hot.forget(path, file);
		unloaded.set(file, 'failed');
		lastErrors.set(file, errorText(error));
		shown = { file, error };
		noteFailure(file, watch);
	};
	/** Notes that the module of `file` loaded. */
	const noteLoad = (file: string) => {
		unloaded.delete(file);
		lastErrors.delete(file);
	};
	/** The problems of the WGSL behind `id` as problems of `source`, a file or literal that holds it. */
	const inSource = (id: string, problems: readonly ShaderProblem[], source: WgslSource) =>
		problems.map((problem) =>
			problem.file === id ? { ...problem, file: source.origin.path } : problem,
		);
	/**
	 * What the server at `environment` does with the problems of the builds that pages ask for. An
	 * error shows as an error in the file itself does, and the next WGSL of the file that compiles
	 * reloads the pages, which draw nothing with the failed builds. The error of a text that its
	 * file no longer holds stays with the page that asked.
	 */
	const wordReports = (environment: DevEnvironment): WordReports => ({
		failed(id, problems) {
			// Files with the same WGSL share an id, so each file that holds it now gets the error. A
			// renamed file leaves its old name behind, which no longer holds anything.
			const holders = [...wordSlots.values()]
				.filter((held) => held.id === id && existsSync(held.source.id))
				.sort((a, b) => a.order - b.order);
			for (const { source } of holders) {
				const error = buildsError(inSource(id, problems, source), source);
				const fresh = noteError(source.id, error);
				unloaded.set(source.id, 'failed');
				shown = { file: source.id, error };
				showError(environment, error, fresh);
			}
			const source = holders.at(-1)?.source ?? wordSources.get(id);
			return source
				? buildsError(inSource(id, problems, source), source).message
				: 'the WGSL did not compile';
		},
		warned(id, warnings) {
			const source = wordSources.get(id);
			if (source) showWarnings(environment, buildsWarnings(inSource(id, warnings, source), source));
		},
	});
	/**
	 * Compiles again all the WGSL of a file that a change of a shared module may have changed, or
	 * gives null for a file that is gone. It takes the file as it is, so an edit that waited for the
	 * module goes out too. A script whose other code also changed keeps the code that the pages run,
	 * because its own update reloads them.
	 */
	const compileAgain = async (file: string) => {
		const update = fileUpdates.start(file);
		const now = await readFile(file, 'utf8').catch(() => null);
		if (now === null) {
			sharedOf.delete(file);
			lastErrors.delete(file);
			unloaded.delete(file);
			return null;
		}
		const ran = hot.scripts.get(file);
		const code = ran !== undefined && !changedLiterals(ran, now, file) ? ran : now;
		await noteShared(file, code);
		const path = projectPath(root, file);
		const results = WGSL_FILE.test(file)
			? [{ key: hotKey(path), result: await compileFile(path, file, code) }]
			: await Promise.all(
					findTaggedWgsl(code, file).map(async (literal, index) => ({
						key: hotKey(path, index),
						result: await compileOneLiteral({ literal, index }, code, file, path),
					})),
				);
		return { file, update, code, results };
	};
	/** The shared modules that changed since the pages last had all their WGSL up to date. */
	const staleShared = new Set<string>();
	/** The number of the last update of a shared module, which overtakes the ones before it. */
	let sharedUpdate = 0;
	/**
	 * Updates the pages after a change of a shared module: compiles each WGSL that reaches it,
	 * directly or through another module. It gives the other modules of the file, which Vite
	 * updates.
	 */
	const updateShared = async (
		modules: WgslModules,
		environment: DevEnvironment,
		options: HotUpdateOptions,
	): Promise<EnvironmentModuleNode[]> => {
		const { type, file } = options;
		const others = otherModules(options.modules, file);
		if (type === 'update') await readChanged(options);
		modules.changed();
		staleShared.add(file);
		sharedUpdate++;
		const update = sharedUpdate;
		const graph = environment.moduleGraph;
		/** The modules of each file whose WGSL the pages run: a `.wgsl` file's own, or a script's. */
		const nodesOf = (files: readonly string[]) =>
			files.flatMap((user) =>
				[...(graph.getModulesByFile(user) ?? [])].filter(
					({ id }) => id === user || !WGSL_FILE.test(user),
				),
			);
		const users = [...sharedOf].flatMap(([user, files]) =>
			files.some((module) => staleShared.has(module)) ? [user] : [],
		);
		for (const node of nodesOf(users)) graph.invalidateModule(node);
		const compiled = await Promise.all(users.map(compileAgain));
		// A newer change of a shared module overtook this one, and its update covers both.
		if (update !== sharedUpdate) return others;
		// A file that was saved meanwhile has an update of its own, which compiles it with this module.
		const current = compiled.flatMap((user) =>
			user && fileUpdates.newest(user.file, user.update) ? [user] : [],
		);
		// A file whose WGSL did not compile reaches every module now, so a later edit of any of them
		// compiles it again.
		const { sent, again } = deliver(environment, current, false);
		staleShared.clear();
		for (const user of current)
			if (sent.includes(user.file) && hot.scripts.has(user.file))
				hot.scripts.set(user.file, user.code);
		return [...others, ...nodesOf(again)];
	};
	/**
	 * Resolves the engine's import of one of its generated shader modules into the set on this
	 * machine: the release asset's, or the one built here. The engine's built files name the
	 * modules as the build names them, while the set holds a TypeScript module with its source
	 * extension, and a module that the package carries itself stays with it.
	 */
	const resolveGenerated = async (source: string, importer?: string): Promise<string | null> => {
		const name = ENGINE_GENERATED.exec(source)?.[1];
		if (!name || !importer) return null;
		const lib = engineLibFolder(importer);
		if (!lib) return null;
		const folder = await engineShaderFolder(lib, {
			fetch: (artifact) => ensureEngineShaders(artifact, reportShaderSource),
			build: () => buildEngineShadersLocally(lib, reportShaderSource),
		});
		if (!folder) return null;
		const built = join(folder, name);
		if (existsSync(built)) return built;
		const asSource = join(folder, name.replace(/\.js$/, '.ts'));
		return existsSync(asSource) ? asSource : null;
	};
	/**
	 * Reports the shader files that the build copied. Without a list, the build copied the whole
	 * set, which a host stores although a page downloads a few files of it, so the report warns and
	 * names the way to copy less.
	 */
	const reportShaderCopies = (files: number, bytes: number) => {
		const copied = `null3D: copied ${files.toLocaleString('en-US')} shader files, ${megabytes(bytes)}`;
		const paths = shipped.glsl ? '' : ' for the WebGPU path alone';
		if (shaderList !== undefined)
			logger?.info(
				`${copied}${paths}: the builds of the ${shaderList.words.size} permutation words of ${shaderList.file}.`,
			);
		else if (!shipped.glsl)
			logger?.info(
				`${copied}: every build of every permutation word of the WebGPU path. A page downloads only the few that its device needs. Record the words that your pages draw with in a list, and name it in the plugin's shaders.list option, to copy only their builds: ${SHADER_LIST_DOCS}`,
			);
		else
			logger?.warn(
				`${copied}: every build of every permutation word in the engine's shader set. A page downloads only the few that its device needs, but the host stores them all. Record the words that your pages draw with in a list, and name it in the plugin's shaders.list option, to copy only their builds: ${SHADER_LIST_DOCS}`,
			);
	};
	/**
	 * Reports the files of the project's custom shader builds that the build wrote, and the words
	 * that they hold builds of.
	 */
	const reportCustomBuilds = (files: number, bytes: number) => {
		const words =
			shaderList === undefined
				? 'every permutation word'
				: `the ${shaderList.words.size} permutation words of ${shaderList.file}`;
		logger?.info(
			`null3D: wrote ${files.toLocaleString('en-US')} files of custom shader builds, ${megabytes(bytes)}: the builds of ${words}.`,
		);
	};
	const plugin: Plugin = {
		name: 'null3d',
		// Runs before Vite's own asset handling, which would copy a sketch file as raw text, and
		// before TypeScript becomes JavaScript, so tagged WGSL sits where the source file has it.
		enforce: 'pre',
		config(config, { mode }) {
			const root = config.root ?? process.cwd();
			const https = options.https
				? httpsOptions(readCertificate(root, options.certDir ?? DEV_CERT_DIR), !!options.http2)
				: undefined;
			if (options.native) nativeState = nativeBuild(options.native, resolve(root));
			const native = nativeState;
			// An app reads the address's switches as the engine does: by the option, then by a constant
			// that the build defines itself, then in development alone.
			const defined: unknown = config.define?.__NULL3D_URL_SWITCHES__;
			const readsSwitches =
				options.urlSwitches ??
				(defined === undefined ? mode !== 'production' : String(defined) === 'true');
			shipsHalf = !nativeEnabled || readsSwitches;
			const nativeBuildOptions = native
				? {
						assetsInlineLimit: () => false,
						cssCodeSplit: false,
						modulePreload: false,
						lib: {
							entry: nativeSketchEntryPath(native.root),
							formats: ['iife'] as LibraryFormats[],
							name: native.name,
							fileName: () => native.sketchScript,
						},
						rollupOptions: { output: { exports: 'named' as const } },
					}
				: {};
			return {
				...(native ? { publicDir: false } : {}),
				// Development checks stay in dev builds; release builds drop them as dead code.
				define: {
					__NULL3D_DEV__: JSON.stringify(mode !== 'production'),
					// Without the option, a build that defines the constant itself keeps its value.
					...(options.urlSwitches === undefined
						? {}
						: { __NULL3D_URL_SWITCHES__: JSON.stringify(options.urlSwitches) }),
					...(options.native === undefined
						? {}
						: { __NULL3D_LABEL_PROBE__: JSON.stringify(options.native.labelProbe === true) }),
				},
				server: {
					headers: { ...ISOLATION_HEADERS },
					...(https ? { https, host: config.server?.host ?? true } : {}),
				},
				preview: {
					headers: { ...ISOLATION_HEADERS },
					...(https ? { https, host: config.preview?.host ?? config.server?.host ?? true } : {}),
				},
				worker: {
					format: 'es',
					plugins: () => [
						// A worker build keeps only these plugins, so the generated shader files are
						// named here as they are on the page; otherwise every one of them is read
						// into memory to reach the page's bundle through the worker's own.
						streamedShaderAssets,
						workerFilesPlugin(workerFiles),
						workerPreloadPlugin(),
						{
							// Each worker build gives out references of its own.
							name: 'null3d:stable-file-references',
							generateBundle: {
								order: 'post',
								handler(options, bundle) {
									stableFileReferences(bundle, (reference) => this.getFileName(reference), {
										sourcemap: options.sourcemap,
										worker: true,
									});
								},
							},
						},
						{
							// A worker build keeps these plugins alone, so the engine's generated
							// modules resolve here as they do on the page.
							name: 'null3d:engine-generated',
							enforce: 'pre',
							resolveId: {
								filter: { id: ENGINE_GENERATED },
								handler: (source: string, importer?: string) => resolveGenerated(source, importer),
							},
						},
					],
				},
				build: {
					assetsInlineLimit: inlineLimit(config.build?.assetsInlineLimit),
					...nativeBuildOptions,
				},
				// A prebundled copy of the engine would lose the addresses of its workers and core files,
				// and one of the sound add-on's page half the address of the mixer it loads into the
				// browser's audio thread. A prebundled add-on can also carry its own engine copy, which
				// outlives a package upgrade while Vite's dependency cache keeps its key. Vite merges
				// these arrays with the project's own entries, so a project's choices survive.
				optimizeDeps: { exclude: [...NULL3D_PACKAGE_IDS] },
				resolve: { dedupe: [...NULL3D_PACKAGE_IDS] },
			};
		},
		configResolved(config) {
			building = config.command === 'build';
			buildsByPage = !building && config.mode !== 'production';
			buildingPages = building && !config.build.lib && !config.build.ssr && !nativeState;
			root = config.root;
			resolvedConfig = config;
			if (nativeState) {
				nativeState.root = config.root;
				nativeState.sketchPath = resolve(config.root, nativeState.options.sketch);
				nativeState.define = config.define;
				nativeState.resolveAlias = config.resolve.alias;
				nativeState.resolveConditions = config.resolve.conditions;
				nativeState.resolveDedupe = config.resolve.dedupe;
			}
			// The resolved root is where the project resolves its packages, whatever the user's
			// config named before Vite filled it in.
			checkPackageVersions(root);
			base = config.base;
			assetsDir = config.build.assetsDir;
			if (config.worker.format !== 'es') {
				config.logger.warn(
					`null3D: workers build as ${config.worker.format}, not as ES modules, so each engine worker takes in every shader file and grows to tens of MB. Set worker.format to 'es', or leave it unset for the null3D plugin to set.`,
				);
			}
			notices = building && !config.build.ssr ? thirdPartyNotices(root) : null;
			logger = config.logger;
			const modules = options.shaders?.modules ?? [];
			if (modules.length > 0) {
				shared = new WgslModules(
					root,
					modules,
					(file) => projectPath(root, file),
					wordBuilds.compiler,
				);
				shaders = listedCompiler(shared.compiler, listedWords);
			}
			// Vite's `--force` ignores its own caches; it ignores the shader cache too.
			noShaderCache ||= config.optimizeDeps?.force === true;
		},
		buildStart() {
			emitted.clear();
			workerChunks.clear();
			workerModules.clear();
			sharedModules.clear();
			// The copies follow the generated set: a watch rebuild reads the files again, so a hash
			// from the last build would name old bytes, and a file that went away would be copied.
			copiedShaders.clear();
			shaderCopies.clear();
			shared?.changed();
			copiedTables.files = 0;
			copiedTables.bytes = 0;
			heldWords.clear();
			// A rebuild reads the dropped files again, so the scan must answer the new list too.
			scannedWords.clear();
			if (narrowedFolder !== undefined) rmSync(narrowedFolder, { recursive: true, force: true });
			narrowedFolder = undefined;
			shaderList = undefined;
			earlyCoreId = undefined;
			earlyCoreSought = false;
			if (nativeState) resetNativeBuild(nativeState);
			nativeEmitted.clear();
			if (!building) return;
			const list = options.shaders?.list;
			if (list !== undefined) {
				try {
					shaderList = ShaderList.read(resolve(root, list), list);
				} catch (error) {
					this.error(`null3D: ${(error as Error).message}`);
				}
			}
			if (!nativeState) {
				const missing = missingCoreFiles(root);
				if (missing && missing.length > 0) {
					this.error(
						`null3D: the installed @null3d/engine lacks its WebAssembly core (${missing.join(', ')}). Reinstall the package; in a copy of the engine's source, run bun run build first.`,
					);
				}
			}
		},
		async buildEnd() {
			fileUpdates.close();
			await Promise.all([compiler.close(), hasher.close()]);
		},
		async closeBundle() {
			if (narrowedFolder !== undefined) rmSync(narrowedFolder, { recursive: true, force: true });
			narrowedFolder = undefined;
			if (nativeState?.outDir && resolvedConfig && building) {
				const outDir = nativeState.outDir;
				nativeState.outDir = undefined;
				await finishNative(nativeState, resolvedConfig, outDir);
			}
		},
		// The dev server's pages import the client module of hot updates. A build of pages that
		// imports the engine ships the early script, found from the module that imports the engine,
		// as the engine itself is. The page's own scripts run only once all of them have arrived. The
		// early script imports nothing, so it runs as soon as it arrives, and the core's download
		// starts sooner by the time the others take to arrive and run.
		resolveId: {
			filter: {
				id: [
					HOT_CLIENT_ADDRESS,
					MATERIAL_BUILDS_ADDRESS,
					/^@null3d\/engine$/,
					ENGINE_GENERATED,
					/__null3d_native_sketch_entry__\.js$/,
					HOST_SERVICE_IMPORT,
					/^\0null3d-shared:/,
				],
			},
			async handler(source, importer) {
				if (source.startsWith(SHARED_MODULE)) return source.slice(SHARED_MODULE.length);
				const hostService = await resolveNativeHostService.call(
					this,
					nativeState,
					source,
					importer,
				);
				if (hostService !== undefined) return hostService;
				if (nativeState && basename(source) === basename(nativeSketchEntryPath(nativeState.root)))
					return NATIVE_SKETCH_ENTRY_ID;
				if (HOT_CLIENT_ADDRESS.test(source)) return HOT_CLIENT_ID;
				if (MATERIAL_BUILDS_ADDRESS.test(source))
					return source.startsWith('\0') ? source : `\0${source}`;
				// The engine package carries no built shader modules. Its files import them by a name
				// that the installed package's release asset holds, so each import resolves into the
				// cache folder that every project on this machine shares.
				const generated = await resolveGenerated(source, importer);
				if (generated) return generated;
				if (!buildingPages || earlyCoreSought) return null;
				earlyCoreSought = true;
				const early = await this.resolve(EARLY_CORE_MODULE, importer, { skipSelf: true });
				if (early && !early.external) {
					earlyCoreId = early.id;
					this.emitFile({ type: 'chunk', id: early.id, name: 'early-core' });
				}
				return null;
			},
		},
		transformIndexHtml: {
			order: 'post',
			handler(html, { bundle, chunk, path }) {
				if (!building)
					return [
						{
							tag: 'script',
							attrs: { type: 'module', src: `${base}@id/__x00__${HOT_CLIENT}` },
							injectTo: 'head',
						},
					];
				if (!bundle || !chunk) return;
				const early = earlyCoreChunk(bundle);
				const tag = early && earlyCoreTag(early, chunk, bundle, path.replace(/^\//, ''), base);
				return tag ? { html, tags: [tag] } : html;
			},
		},
		load: {
			filter: {
				id: {
					include: [
						WGSL_FILE,
						OPTIMIZED_MODEL,
						HOT_CLIENT_ADDRESS,
						MATERIAL_BUILDS_ADDRESS,
						/^\0null3d-native-sketch-entry$/,
					],
				},
			},
			async handler(id) {
				if (id === NATIVE_SKETCH_ENTRY_ID) {
					if (!nativeState) return;
					return nativeSketchEntrySource.call(this, nativeState);
				}
				if (id === HOT_CLIENT_ID)
					return hotClientCode(
						`${base}${WORDS_PATH}`,
						options.shaders?.list !== undefined,
						!shipped.glsl,
					);
				if (MATERIAL_BUILDS_ADDRESS.test(id))
					return (
						materialBuilds.module(id) ??
						this.error(
							`null3D has no custom material builds named ${id.slice(1)}. Reload the page so the dev server compiles its WGSL again.`,
						)
					);
				// Another plugin's virtual module whose name ends like a WGSL file.
				if (id.startsWith('\0')) return;
				if (OPTIMIZED_MODEL.test(id)) {
					const file = id.slice(0, id.indexOf('?'));
					let model: Awaited<ReturnType<typeof optimizedModel>>;
					try {
						model = await optimizedModel(root, file, options.assets);
					} catch (e) {
						return this.error(
							`null3D could not optimize ${projectPath(root, file)}: ${(e as Error).message}`,
						);
					}
					this.addWatchFile(file);
					const address = `${model.key}/${model.name}`;
					if (!building)
						return `export default ${JSON.stringify(`${base}${ASSET_FOLDER}/${address}`)};\n`;
					let ref = '';
					for (const path of model.files) {
						if (!emitted.has(path))
							emitted.set(
								path,
								this.emitFile({
									type: 'asset',
									fileName: `${assetsDir}/${ASSET_FOLDER}/${path}`,
									source: readFileSync(join(cacheFolder(root), path)),
								}),
							);
						if (path === address) ref = emitted.get(path) ?? '';
					}
					return `export default new URL(import.meta.ROLLUP_FILE_URL_${ref}, import.meta.url).href;\n`;
				}
				const path = projectPath(root, id);
				if (shared?.holds(id))
					return this.error(
						`null3D: ${path} is a shared module, which draws nothing itself, so a script cannot import it. Import it in your WGSL with \`#import\` and its import path. To read its text in a script, add \`?raw\` to the import.`,
					);
				const text = readFileSync(id, 'utf8');
				const watch = (file: string) => this.addWatchFile(file);
				await noteShared(id, text, watch);
				const compiled = await compileFile(path, id, text);
				if ('error' in compiled) {
					noteFailedLoad(path, id, compiled.error, watch);
					return this.error(compiled.error);
				}
				noteLoad(id);
				reportWarnings(this, compiled.warnings, nativeEnabled);
				const key = keyOf(id, path);
				if (key !== undefined) hot.remember(key, compiled.shader);
				if (options.wgslDeclarations !== false && !PACKAGE_MODULE.test(id)) {
					try {
						writeWgslDeclaration(id, compiled.shader);
					} catch (e) {
						this.warn(
							`null3D could not write the types of ${projectPath(root, id)} beside it (${(e as Error).message}). TypeScript then takes any uniform name for the file.`,
						);
					}
				}
				const pack = new ShaderPack();
				pack.carry(compiled.warnings);
				const builds = new ModuleBuilds(needsGlsl());
				const value = builds.value(pack, compiled.shader, key);
				return {
					code: `export default ${value};\n${unpacker(pack)}${finishBuilds(id, builds)}`,
					map: { mappings: '' },
					moduleType: 'js',
				};
			},
		},
		transform: {
			filter: {
				id: nativeEnabled ? { include: /.*/ } : { exclude: PACKAGE_MODULE },
				code: {
					include: nativeEnabled ? [/[\s\S]/] : [WGSL_TAG, 'import.meta.url', ASSET_URL_CALL],
				},
			},
			async handler(code, id) {
				const file = id.split('?')[0] ?? id;
				if (nativeEnabled) refuseCrowdedPackage(this, code, file);
				const rewritten = mayCallAssetUrl(code) ? rewriteAssetUrlCalls(code, file) : undefined;
				const source = rewritten ?? code;
				let out: MagicString | undefined;
				if (!PACKAGE_MODULE.test(id) && SCRIPT_FILE.test(file) && WGSL_TAG.test(source)) {
					const path = projectPath(root, file);
					const watch = (module: string) => this.addWatchFile(module);
					await noteShared(file, source, watch);
					const order = ++wordOrder;
					const tagged = await compileTaggedWgsl(source, file, path, shaders, needsGlsl());
					if ('error' in tagged) {
						noteFailedLoad(path, file, tagged.error, watch);
						return this.error(tagged.error);
					}
					noteLoad(file);
					reportWarnings(this, tagged.warnings, nativeEnabled);
					const pack = new ShaderPack();
					pack.carry(tagged.warnings);
					const builds = new ModuleBuilds(needsGlsl());
					for (const [literal, compiled] of tagged.shaders.entries()) {
						const { start, end, shader } = compiled;
						noteWords(`${file}#${literal}`, order, compiled);
						const key = keyOf(file, path, literal);
						if (key !== undefined) hot.remember(key, shader);
						out ??= new MagicString(source);
						out.overwrite(start, end, builds.value(pack, shader, key));
					}
					if (out && !pack.empty) out.append(`${unpacker(pack)}${finishBuilds(file, builds)}`);
					if (keyOf(file, path) !== undefined && tagged.shaders.length > 0)
						hot.scripts.set(file, code);
				}
				if (!nativeState && source.includes('import.meta.url')) {
					for (const match of source.matchAll(SCRIPT_URL)) {
						const start = match.index;
						if (WORKER_BEFORE.test(source.slice(Math.max(0, start - 40), start))) continue;
						const address = match[2] ?? '';
						const settings = match[3] ?? '';
						if (VITE_QUERY.test(settings)) continue;
						// Settings between backticks stay a template, with the values that the page puts in.
						const text = match[1] === '`' ? `\`${settings}\`` : JSON.stringify(settings);
						if (!building) {
							// The dev server would turn the template into fixed text, and the script would read the
							// names of the values. It leaves an address alone that is no single text.
							if (match[1] !== '`' || !settings.includes('${')) continue;
							out ??= new MagicString(source);
							out.overwrite(
								start,
								start + match[0].length,
								`new URL(${JSON.stringify(address)} + ${text}, import.meta.url)`,
							);
							continue;
						}
						if (isGeneratedShaderFile(file, address)) continue;
						const script = await this.resolve(address, id);
						if (!script || !isImportedModule(script.id)) continue;
						// The worker imports the compiled module by this address, as a sketch or a task.
						const ref = this.emitFile({
							type: 'chunk',
							id: script.id,
							preserveSignature: 'strict',
						});
						workerChunks.add(ref);
						workerModules.add(script.id);
						sharedModules.addScript(this, script.id);
						const query = settings === '' ? '' : ` + ${text}`;
						out ??= new MagicString(source);
						out.overwrite(
							start,
							start + match[0].length,
							`new URL(import.meta.ROLLUP_FILE_URL_${ref}${query}, import.meta.url)`,
						);
					}
				}
				const result = out ? out.toString() : source;
				if (nativeState) {
					const changed = await transformNativeModule.call(this, nativeState, result, id);
					if (changed) return { code: changed.code, map: { mappings: '' } };
				}
				if (out) return { code: result, map: out.generateMap({ hires: 'boundary' }) };
				return rewritten === undefined ? undefined : { code: result, map: null };
			},
		},
		moduleParsed(module) {
			if (building) sharedModules.addModule(this, module);
		},
		async hotUpdate(options) {
			const { type, file, modules } = options;
			const environment = this.environment;
			if (environment.name !== 'client') return;
			if (shared?.holds(file)) return updateShared(shared, environment, options);
			if (type !== 'update' || PACKAGE_MODULE.test(file)) return;
			if (!modules.some((module) => module.id === file)) return;
			// Null for a `.wgsl` file, and for a script the code that the pages run, kept only for a
			// script with tagged WGSL. Any other file takes Vite's own update.
			const before = WGSL_FILE.test(file) ? null : hot.scripts.get(file);
			if (before === undefined) return;
			const path = projectPath(root, file);
			const { code, update } = await readChanged(options);
			await noteShared(file, code);
			if (before === null) {
				const result = await compileFile(path, file, code);
				// A newer save of the file overtook this one, and its update sends what the file holds.
				if (!fileUpdates.newest(file, update)) return [];
				const { again } = deliver(
					environment,
					[{ file, results: [{ key: hotKey(path), result }] }],
					true,
				);
				// Without a hot update, Vite updates or reloads the page as it does for any module.
				return again.length > 0 ? undefined : otherModules(modules, file);
			}
			const changed = changedLiterals(before, code, file);
			if (!changed) return;
			const results = await Promise.all(
				changed.map(async (literal) => ({
					key: hotKey(path, literal.index),
					result: await compileOneLiteral(literal, code, file, path),
				})),
			);
			if (!fileUpdates.newest(file, update)) return [];
			const { sent, again } = deliver(environment, [{ file, results }], true);
			// The script's code that pages run changes only once its updates go out, so an edit
			// after an error sends every literal that changed since.
			if (sent.length > 0) hot.scripts.set(file, code);
			return again.length > 0 ? undefined : otherModules(modules, file);
		},
		// A worker that imports a script by its address asks for the script's imports only once the
		// script has arrived, so the script names them all. This runs before the build names the
		// files, so each file's name follows its code.
		renderStart() {
			renderedChunks = undefined;
			workerRun = undefined;
			preloadChunks.clear();
		},
		renderChunk(code, chunk, _options, meta) {
			const chunks = (meta as { chunks?: Record<string, Rollup.RenderedChunk> }).chunks;
			renderedChunks = chunks;
			// The mark is gone once Vite's preload step has edited the chunk.
			if (code.includes(PRELOAD_MARK)) preloadChunks.add(chunk.fileName);
			const module = chunk.facadeModuleId;
			let text = code;
			let map: ReturnType<MagicString['generateMap']> | null = null;
			if (chunk.isEntry && module !== null && workerModules.has(module) && chunks) {
				const edited = new MagicString(code);
				if (directImports(edited, chunk.fileName, chunks)) {
					text = edited.toString();
					map = edited.generateMap({ hires: true });
				}
			}
			if (nativeState) {
				const edited = new MagicString(text);
				processNativeChunk.call(this, nativeState, text, 'sketch', nativeEmitted, edited);
				if (chunk.isEntry) {
					edited.prepend(
						`${nativeScriptHelpers(nativeState.assetBase, nativeState.sketchScript)}\n`,
					);
				}
				return { code: edited.toString(), map: edited.generateMap({ hires: true }) };
			}
			return map ? { code: text, map } : null;
		},
		// The preload lists of the chunks that a worker runs go once the bundler has named the
		// chunks, so a chunk's name follows whether a worker runs it.
		augmentChunkHash(chunk) {
			const chunks = renderedChunks;
			if (workerModules.size === 0 || chunks === undefined) return;
			workerRun ??= workerReach(
				Object.keys(chunks).filter((name) => {
					const module = chunks[name]?.facadeModuleId;
					return chunks[name]?.isEntry === true && module != null && workerModules.has(module);
				}),
				chunks,
			);
			return workerRun.has(chunk.fileName) ? 'worker' : undefined;
		},
		// After Vite's own plugins, which add the worker builds' files and the pages to the bundle.
		generateBundle: {
			order: 'post',
			handler(options, bundle) {
				// First, so that each map file follows Vite's preload lists before the edits below
				// move it, and each script's name and hash below follow its final map.
				syncMapFiles(bundle, preloadChunks);
				stableFileReferences(bundle, (reference) => this.getFileName(reference), {
					sourcemap: options.sourcemap,
					worker: false,
				});
				// The scripts that a worker imports run there, where the page's preload helper has no
				// document to read.
				if (workerChunks.size > 0)
					emptyWorkerPreloads(
						bundle,
						[...workerChunks].map((ref) => this.getFileName(ref)),
					);
				/** True for a build with a list that reached the engine's shader set. */
				const listing =
					shaderList !== undefined && [...copiedShaders.values()].some((copy) => !copy.custom);
				// Each table takes its final content and name first, from every copy that the
				// streamed shader step made. Its name hashes that content, so a changed paragraph
				// always has a new address.
				const moduleCopies: TableModuleFile[] = [...copiedShaders.values()].map((copy) => ({
					file: copy.bytes,
					source: copy.source,
					module: projectPath(root, copy.source),
				}));
				const paragraphs = emitParagraphTables.call(this, {
					copies: moduleCopies,
					folder: assetsDir,
					narrow: shaderList !== undefined,
				});
				if (nativeState) nativeState.tableFiles = [...paragraphs.tables.keys()];
				// A copied module that imports a table takes the name of its final bytes, after the
				// table's new address replaces the old one. The import head is read once and rewritten,
				// and the rest of the source streams to a temp file. A module that imports no table
				// keeps the name that the pool gave its bytes.
				const tableNameOf = (source: string, stem: string): string => {
					const table = paragraphs.plan.get(join(dirname(source), `${stem}.js`));
					if (table === undefined)
						this.error(
							`null3D: ${source} imports ${stem}.js, which the build did not plan. Run \`bun run shaders\` again, and reinstall @null3d/engine if the build still fails.`,
						);
					return table.name;
				};
				const renamedCopies = new Map<string, string>();
				const copies = new Map<string, ShaderCopy>();
				const loads = new Map<string, string[]>();
				for (const [name, copy] of copiedShaders) {
					const imports = copy.custom ? [] : tableImportsOfFile(copy.bytes);
					if (imports.length === 0) {
						copies.set(name, copy);
						continue;
					}
					const names = new Map(imports.map(({ stem }) => [stem, tableNameOf(copy.source, stem)]));
					narrowedFolder ??= mkdtempSync(join(tmpdir(), 'null3d-shaders-'));
					const temp = join(narrowedFolder, `rewrite-${name}`);
					const hash =
						rewriteCopyFile(copy.bytes, temp, names) ??
						this.error(
							`null3D: ${projectPath(root, copy.source)} names no import, so the build cannot give it a table address. Run \`bun run shaders\` again, and reinstall @null3d/engine if the build still fails.`,
						);
					const finalName = `${copy.stem}-${hash}.js`;
					copies.set(finalName, { ...copy, name: finalName, bytes: temp });
					renamedCopies.set(name, finalName);
					loads.set(finalName, [
						...new Set(imports.map(({ stem }) => assetPath(tableNameOf(copy.source, stem)))),
					]);
				}
				copiedShaders.clear();
				for (const [name, copy] of copies) copiedShaders.set(name, copy);
				for (const table of paragraphs.tables.values()) {
					copiedTables.files++;
					copiedTables.bytes += table.source.length;
				}
				// Each file that names a copy now knows where it sits, so the mark becomes the
				// address from there to the copy's own place in the output. A worker's files reach
				// this bundle as the worker built them, so they take the same pass.
				for (const file of Object.values(bundle)) {
					const text = file.type === 'chunk' ? file.code : sourceText(file.source);
					// The builds that the bundle holds answer their words: the set's own main module,
					// and the project's custom materials and add-on shaders, in the worker builds' files
					// too.
					if (listing) for (const word of builtWords(text)) holdWord(heldWords, word);
					if (!text.includes(SHADER_URL_MARK)) continue;
					const from = posix.dirname(file.fileName);
					const { text: rewritten, edits } = replaceOnLines(
						text,
						/__null3d_shader__([^"'`\s)]+)/g,
						([, name = '']) => {
							const final = renamedCopies.get(name) ?? name;
							const address = posix.relative(from, assetPath(final));
							return address.startsWith('.') ? address : `./${address}`;
						},
					);
					rewriteWithMaps(bundle, file, rewritten, edits, workerFiles.get(file.fileName)?.maps);
				}
				// A listed word that no build answers, a copied one or one that the bundle holds,
				// would fail its pipeline on a device, so the build fails first and names it.
				const missing = listing ? (shaderList?.missing(heldWords) ?? []) : [];
				if (missing.length > 0)
					this.error(
						`null3D: the shader list ${shaderList?.file} names ${missing.map(wordText).join(', ')}, which no shader build of this project holds: none of the engine's shader set and none of its own shaders. Record the list again against this version of the engine with bunx @null3d/cli shaders record, or remove the word. A set that ${ENGINE_SHADERS_ENV} names must hold every listed word.`,
					);
				if (buildingPages) {
					const listed = listedFiles(bundle, workerFiles, packageOf, root);
					// The copied shader files are not in the bundle, so the list of files for offline
					// play takes them here, by the module each one holds. A copy's name holds the hash
					// of its bytes, so the name stands for them in the list's version. A copy's loads
					// name the tables that it imports, so the tables join its feature's files and never
					// the start's, which keeps a page's first download free of them.
					for (const [name, copy] of copiedShaders) {
						const module = engineModule(copy.source, packageOf);
						listed.push({
							fileName: assetPath(name),
							entry: false,
							modules: module === undefined ? [] : [module],
							imports: [],
							loads: loads.get(name) ?? [],
							digest: name,
						});
					}
					// The tables that this step emits are not in the bundle yet, and each name holds the
					// hash of the table's bytes too.
					const held = new Set(listed.map((file) => file.fileName));
					for (const [fileName, table] of paragraphs.tables)
						if (!held.has(fileName))
							listed.push({
								fileName,
								entry: false,
								modules: [],
								imports: [],
								loads: [],
								digest: table.name,
							});
					const early = earlyCoreChunk(bundle);
					const manifest = startFilesManifest(
						listed,
						listedWords() && quotedNames(projectScripts(this)),
					);
					const sources = new Map<string, string>();
					for (const file of Object.values(bundle)) {
						if (file.type !== 'chunk' || !file.isEntry || !file.facadeModuleId) continue;
						if (!workerModules.has(file.facadeModuleId)) continue;
						const source = (file.facadeModuleId.split('?')[0] as string).replaceAll('\\', '/');
						sources.set(file.fileName, posix.relative(root.replaceAll('\\', '/'), source));
					}
					if (early && Object.keys(manifest).length + sources.size > 0) {
						const relativeManifest = manifestRelativeTo(manifest, early.fileName, sources);
						early.code += `\nglobalThis[Symbol.for("null3d.start-files")]={base:import.meta.url,...${JSON.stringify(relativeManifest)}};\n`;
						// The list changes the script after the bundler named it, so the script takes the
						// name of its code with the list before the list of files for offline play names it.
						const named = listed.find((file) => file.fileName === early.fileName);
						nameByFinalCode(early, bundle);
						if (named) {
							named.fileName = early.fileName;
							named.digest = fileDigest(early.code);
						}
					}
					const files = offlineFiles(listed, early && headLists(early, bundle));
					listDigests = new Map(listed.map((file) => [file.fileName, file.digest]));
					this.emitFile({
						type: 'asset',
						fileName: FILES_LIST,
						source: `${JSON.stringify(files, null, '\t')}\n`,
					});
				}
				if (nativeState) {
					for (const file of Object.values(bundle)) {
						if (file.type !== 'asset' || !classicModulePath(file.fileName)) continue;
						const source = Buffer.isBuffer(file.source) ? file.source : Buffer.from(file.source);
						file.source = nativeApi.shaderTable(file.fileName, source);
					}
				}
				if (notices) this.emitFile({ type: 'asset', fileName: NOTICES_FILE, source: notices });
			},
		},
		// A worker's file that another file names must reach the build, whatever Vite decided about
		// the worker. The bundle is whole here, so a missing file is certain, and the build's files
		// and its list of files for offline play take it as they take the others.
		writeBundle: {
			order: 'post',
			async handler(options, bundle) {
				const outDir = options.dir;
				if (!outDir) return;
				if (nativeState) {
					nativeState.outDir = outDir;
					for (const relative of nativeState.tableFiles) {
						const file = join(outDir, relative);
						if (!existsSync(file)) continue;
						const source = readFileSync(file);
						const wrapped = nativeApi.shaderTable(relative, source);
						if (wrapped !== source) writeFileSync(file, wrapped);
					}
				}
				// The generated shader files are copied one at a time, so the build never holds the
				// whole set of builds in memory as a bundle of assets.
				if (copiedShaders.size > 0) {
					const folder = join(outDir, assetsDir);
					mkdirSync(folder, { recursive: true });
					const engine = { files: copiedTables.files, bytes: copiedTables.bytes };
					const custom = { files: 0, bytes: 0 };
					for (const [name, copy] of copiedShaders) {
						const counts = copy.custom ? custom : engine;
						if (nativeState) {
							const source = readFileSync(copy.bytes);
							const wrapped = nativeApi.shaderCopy(name, source);
							writeFileSync(join(folder, name), wrapped);
							counts.bytes += wrapped.length;
						} else {
							copyFileSync(copy.bytes, join(folder, name));
							counts.bytes += statSync(copy.bytes).size;
						}
						counts.files++;
					}
					if (engine.files > 0) reportShaderCopies(engine.files, engine.bytes);
					if (custom.files > 0) reportCustomBuilds(custom.files, custom.bytes);
				}
				// A worker build names each source from the project's root. A file that an earlier
				// build left in a folder that this build did not empty is written again and listed too.
				const recovered = missingWorkerAssets(bundle, workerFiles)
					.map(({ fileName, source }) => ({ fileName, source: resolve(root, source) }))
					.filter(({ source }) => existsSync(source));
				const pack = async () => {
					if (!precompress || !buildingPages) return;
					const names = [...Object.keys(bundle), ...recovered.map(({ fileName }) => fileName)];
					let left = 0;
					for (const [name, copy] of copiedShaders)
						if (listedWords() || copy.custom) names.push(posix.join(assetsDir, name));
						else left++;
					const { files, bytes, packed } = await writePackedCopies(outDir, names);
					const mb = (size: number) => (size / 1e6).toFixed(2);
					this.info(
						`null3D: compressed ${files} files with Brotli, from ${mb(bytes)} MB to ${mb(packed)} MB`,
					);
					if (left > 0)
						this.warn(
							`null3D: ${left} engine shader files got no compressed copy, because this build holds the whole shader set. Name a shader list with the plugin's shaders.list option, which bunx @null3d/cli shaders record writes`,
						);
				};
				if (recovered.length === 0) return pack();
				for (const { fileName, source } of recovered) {
					const path = join(outDir, fileName);
					mkdirSync(dirname(path), { recursive: true });
					const bytes = readFileSync(source);
					writeFileSync(path, bytes);
					listDigests.set(fileName, fileDigest(bytes));
				}
				const listPath = join(outDir, FILES_LIST);
				if (!buildingPages || !existsSync(listPath)) return pack();
				const list = JSON.parse(readFileSync(listPath, 'utf8')) as OfflineFiles;
				for (const { fileName } of recovered) {
					const modules = workerFiles.get(fileName)?.moduleIds ?? [];
					const feature = engineModulesOf(modules, root, packageOf).flatMap(featuresOf)[0];
					if (feature === undefined) {
						if (!list.start.includes(fileName)) list.start.push(fileName);
						continue;
					}
					list.features[feature] ??= [];
					const files = list.features[feature];
					if (!files.includes(fileName)) files.push(fileName);
					files.sort();
				}
				list.start.sort();
				writeFileSync(listPath, `${JSON.stringify(offlineList(list, listDigests), null, '\t')}\n`);
				return pack();
			},
		},
		configureServer(server) {
			// Ahead of every other step, so it sees each answer of the server and its plugins.
			server.middlewares.use(compressAnswers((req) => !fromLoopback(req)));
			server.middlewares.use(queryExtensionMiddleware());
			// The engine's shader modules sit outside the project, in the machine's cache or in the
			// folder that names a set, and the page and its workers reach them from there.
			const allowed = server.config.server.fs.allow;
			for (const shaders of [engineShadersRoot(), process.env[ENGINE_SHADERS_ENV]])
				if (shaders && !allowed.includes(shaders)) allowed.push(shaders);
			server.middlewares.use(isolationMiddleware);
			// A shared module may sit outside the project, where Vite watches no file by itself.
			if (shared) server.watcher.add(shared.files);
			server.middlewares.use(
				`${server.config.base}${WORDS_PATH}`,
				wordBuilds.middleware(wordReports(server.environments.client)),
			);
			// The dev server draws with the whole shader set. It warns about each word that a page
			// draws with and the project's list lacks, because a production build stops that page.
			const list = options.shaders?.list;
			if (list !== undefined) {
				const unlisted = new UnlistedWords(resolve(server.config.root, list), list);
				server.environments.client.hot.on(PERMUTATION_WORD_EVENT, (data, client) => {
					const { word, page } = (data ?? {}) as { word?: unknown; page?: unknown };
					if (typeof word !== 'number' || typeof page !== 'string') return;
					const warning = unlisted.check(word, page);
					if (warning === undefined) return;
					if (warning.first)
						server.config.logger.warn(`null3D: ${warning.message}`, { timestamp: true });
					client.send(UNLISTED_WORD_EVENT, { message: warning.message });
				});
			}
			// The dev server draws with both GPU paths. It warns when a page draws with a path that a
			// production build with these options does not ship, because that build stops the page.
			if (!shipped.glsl) {
				const warned = new Set<string>();
				server.environments.client.hot.on(GPU_PATH_EVENT, (data, client) => {
					const { path, page } = (data ?? {}) as { path?: unknown; page?: unknown };
					if (typeof path !== 'string' || typeof page !== 'string') return;
					if (warned.has(page)) return;
					const message = unshippedPathWarning(path, page, shipped.glsl);
					if (message === undefined) return;
					warned.add(page);
					server.config.logger.warn(`null3D: ${message}`, { timestamp: true });
					client.send(UNSHIPPED_PATH_EVENT, { message });
				});
			}
			server.middlewares.use(`${server.config.base}${ASSET_FOLDER}/`, (req, res, next) => {
				const path = decodeURIComponent((req.url ?? '').split('?')[0]?.slice(1) ?? '');
				const bytes = cachedFile(root, path);
				if (!bytes) return next();
				res.setHeader('Content-Type', assetType(path));
				res.setHeader('Cache-Control', 'no-cache');
				res.end(bytes);
			});
		},
		configurePreviewServer(server) {
			const { config } = server;
			// Every visitor gets compressed answers, as from a host: the build's own files from the
			// step below, and the answers of other plugins' routes, such as model files, from this one.
			server.middlewares.use(compressAnswers(() => true));
			server.middlewares.use(queryExtensionMiddleware());
			server.middlewares.use(isolationMiddleware);
			server.middlewares.use(immutableAssetsMiddleware);
			server.middlewares.use(sameOriginMiddleware);
			server.middlewares.use(
				compressedFiles(
					resolve(config.root, config.build.outDir),
					config.base,
					config.preview.headers,
				),
			);
		},
	};

	/** The device files whose words this build has read for the project's shader list. */
	const scannedWords = new Set<string>();
	/**
	 * Adds to `heldWords` the words of every device file that a generated module names. A build
	 * that drops the module must still answer the project's list with its words, which the module's
	 * own text does not hold: a table of combined builds names them through the addresses below.
	 */
	const holdNamedWords = (text: string, file: string): void => {
		if (shaderList === undefined) return;
		for (const match of text.matchAll(SCRIPT_URL)) {
			const address = match[2] ?? '';
			if (!isGeneratedShaderFile(file, address)) continue;
			const named = resolve(dirname(file), address);
			if (scannedWords.has(named) || !existsSync(named)) continue;
			scannedWords.add(named);
			for (const word of moduleWords(readFileSync(named, 'utf8'))) holdWord(heldWords, word);
		}
	};

	/**
	 * Names the generated shader files' copies before Vite's own asset step sees them, which runs
	 * after the plugins that declare no order. A generated module loads each of its builds by
	 * `new URL('./shaders-<name>.js', import.meta.url)`, and a bundler reads every one of them into
	 * memory to emit it as an asset; here a pool of worker threads hashes each file and the build
	 * copies it on its own, and the module names the copy, so the build never holds the whole set
	 * at once. With a list of words, each copy holds only the listed builds, and the set's module of
	 * listed words names the project's list. With a GPU path set, a file of the other path gives way
	 * to one module without builds, so the build copies none of that path's text.
	 *
	 * The argument is a mark rather than an address: where a copy lands is fixed, but the file that
	 * names it can sit anywhere in the output, and only `generateBundle` knows where.
	 */
	const streamedShaderAssets: Plugin = {
		name: 'null3d:streamed-shader-assets',
		enforce: 'pre',
		apply: 'build',

		async transform(code, id) {
			const file = id.split('?')[0] ?? id;
			// The engine names a missing word as one that the list lacks, and the list to record.
			const name = file.slice(file.lastIndexOf('/') + 1);
			const markers =
				LISTED_MODULE.test(name) &&
				inShaderSet(dirname(file)) &&
				code.includes('LISTED_PERMUTATIONS');
			const webgl2Words = markers ? webgl2OnlyWords(code) : null;
			if (webgl2Words !== null) {
				if (shipped.glsl)
					this.error(
						`null3D: the engine's shader set in ${dirname(file)} holds WebGPU shaders alone, and this build ships WebGL2 too. Name a whole set, or build with gpuPaths: ['webgpu'].`,
					);
				for (const word of webgl2Words) holdWord(heldWords, word);
			}
			if (markers && (shaderList !== undefined || !shipped.glsl)) {
				// The engine reads the shipped paths from the same module. A set that predates the
				// constant would keep both paths, so the build refuses rather than ship one silently.
				if (!code.includes('SHIPPED_GPU_PATHS'))
					this.error(
						"null3D: the engine's shader set is older than the plugin: its shader-permutations module has no SHIPPED_GPU_PATHS. Install the same version of @null3d/engine as of @null3d/vite-plugin, or run bun run shaders in a checkout.",
					);
				return {
					code: shaderMarkersModule(shaderList?.words ?? null, shipped.glsl ? null : ['webgpu']),
					map: null,
				};
			}
			let text = code;
			let changed = false;
			// An add-on package's compiled shaders keep both GPU paths, which a build that ships one
			// path drops here, including the modules of the other path's build sets.
			if (!shipped.glsl && text.includes(UNPACK)) {
				text = narrowShaderPack(text, file);
				changed = true;
			}
			// An add-on package's sets of builds hold every word, which a build with a list narrows
			// to the listed words, as it compiles the project's own shaders.
			const list = shaderList;
			if (list !== undefined && BUILD_SET_FILE.test(name) && text.includes(UNPACK)) {
				const listed = listedSetModule(text, file, (word) => list.holds(word));
				if (listed !== undefined) {
					text = listed;
					changed = true;
				}
			}
			if (!text.includes('import.meta.url')) return changed ? { code: text, map: null } : undefined;
			// The files this module names.
			const named: { match: RegExpExecArray; target: string }[] = [];
			for (const match of text.matchAll(SCRIPT_URL)) {
				const address = match[2] ?? '';
				if (!isGeneratedShaderFile(file, address)) continue;
				const target = resolve(dirname(file), address);
				if (!existsSync(target)) continue;
				named.push({ match, target });
			}
			if (named.length === 0) return changed ? { code: text, map: null } : undefined;
			// The pool reads each file in chunks and hashes it, so the build's own thread reads none
			// of the files and holds none of their bytes; only a file that a list narrows is read
			// here, to write the copy of its listed builds.
			const copies = await Promise.all(
				named.map(async ({ match, target }) => ({ match, copy: await shaderCopy(target) })),
			);
			let out: MagicString | undefined;
			for (const { match, copy } of copies) {
				copiedShaders.set(copy.name, copy);
				out ??= new MagicString(text);
				out.overwrite(match.index, match.index + match[0].length, copiedFileUrl(copy.name));
			}
			if (out === undefined) return changed ? { code: text, map: null } : undefined;
			return { code: out.toString(), map: out.generateMap({ hires: 'boundary' }) };
		},
		// A generated module that this build leaves out, named by a module of the
		// set itself, such as a table of builds that need several features, takes the place of one
		// stub module. The stub exports the names of the module it stands for, so every import of it
		// resolves, and the lookups find no build rather than failing to load the module.
		resolveId: {
			filter: { id: /^\.\/shaders(?:-[a-z0-9-]+)+$/ },
			handler(source, importer) {
				if ((shipped.glsl && shipsHalf) || importer === undefined) return;
				const importerFile = importer.split('?')[0] ?? importer;
				const importerName = importerFile.slice(importerFile.lastIndexOf('/') + 1);
				if (!GENERATED_MODULE.test(importerName)) return;
				if (!inShaderSet(dirname(importerFile))) return;
				if (!leavesOut(source)) return;
				const named = resolve(dirname(importerFile), source);
				const file = [named, `${named}.ts`, `${named}.js`].find((path) => existsSync(path));
				if (file === undefined) return;
				const text = readFileSync(file, 'utf8');
				holdNamedWords(text, file);
				return `${NO_SHADER_ID}${exportNamesOf(text, file).join(',')}`;
			},
		},
		// A dropped generated module that a module imports by name, such as a whole shader that loads
		// on first use, gives way to a stub of the same exports. Its words still answer a project's
		// shader list, which may hold a word that only the other GPU path builds.
		load: {
			filter: {
				id: { include: [/shaders(?:-[a-z0-9-]+)?\.[cm]?[jt]s$/, NO_SHADER_PATTERN] },
			},
			handler(id) {
				const bare = id.startsWith('\0') ? id.slice(1) : id;
				if (bare.startsWith(NO_SHADER_MARK))
					return stubModule(
						bare
							.slice(NO_SHADER_MARK.length)
							.split(',')
							.filter((name) => name !== ''),
					);
				if (shipped.glsl && shipsHalf) return;
				const file = id.split('?')[0] ?? id;
				const name = file.slice(file.lastIndexOf('/') + 1);
				if (!GENERATED_MODULE.test(name)) return;
				if (!inShaderSet(dirname(file))) return;
				if (!leavesOut(name)) return;
				const text = readFileSync(file, 'utf8');
				if (shaderList !== undefined)
					for (const word of moduleWords(text)) holdWord(heldWords, word);
				holdNamedWords(text, file);
				return stubModule(exportNamesOf(text, file));
			},
		},
	};

	return [streamedShaderAssets, plugin];
}
