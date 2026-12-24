// The native target of the plugin: one classic script for the sketch's thread, one for the helper
// thread's worker modules, and app assets that the native host reads by address.
//
// The JavaScriptCore C API loads scripts, not ES modules, and has no dynamic `import()`. The sketch
// script is an IIFE with its dynamic imports inlined, and it carries the engine runtime beside the
// sketch module so the app has one script to load. The second script bundles the worker modules of
// the sketch's module graph and the task modules that a worker runs. Addresses from
// `new URL('./file', import.meta.url)` become app asset paths under the configured asset base, and
// `import.meta.url` itself becomes that base with a query that the app fills with start options.
// A package's native module takes the place of a WebAssembly file that the package names. The
// transform reads JavaScript syntax through the parser, so only real expressions change, and it
// decides what the output uses after bundling, so tree-shaken code adds no files or errors.
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import MagicString from 'magic-string';
import {
	type Alias,
	normalizePath,
	type Plugin,
	parseAst,
	type ResolvedConfig,
	type Rollup,
	build as viteBuild,
} from 'vite';
import { type Null3dPackage, null3dPackages } from './package-files.ts';

/** The manifest that the native target writes beside its scripts. */
export const NATIVE_MANIFEST = 'null3d-native.json';

/** The classic script that runs on the sketch's thread. */
export const NATIVE_SKETCH_SCRIPT = 'sketch.js';

/** The classic script that runs on the helper thread. */
export const NATIVE_WORKER_SCRIPT = 'worker.js';

/** The global whose string value the app sets to the sketch's start-options query. */
export const NATIVE_START_OPTIONS_GLOBAL = '__null3dStartOptions';

/** The global whose string value names the worker module that the helper thread runs. */
export const NATIVE_WORKER_NAME_GLOBAL = '__null3dWorkerName';

/** The default base URL of the app's assets, matching Android's app-assets origin. */
export const DEFAULT_NATIVE_ASSET_BASE = 'https://appassets.androidplatform.net/';

/** The local variable that holds the script's own app URL. */
export const NATIVE_BASE_VAR = '__null3dBaseUrl';

/** The virtual module id of the sketch script's entry, which adds the engine runtime to the sketch. */
export const NATIVE_SKETCH_ENTRY_ID = '\0null3d-native-sketch-entry';

/** The path that Vite's library entry resolves to the native sketch entry. */
export function nativeSketchEntryPath(root: string): string {
	return join(root, '__null3d_native_sketch_entry__.js');
}

export interface NativeOptions {
	/** The sketch module, relative to Vite's root, such as `src/sketch.ts`. */
	sketch: string;
	/**
	 * The base URL under which the app serves its assets. Its path is the output folder's root. The
	 * default is Android's app-assets origin, `https://appassets.androidplatform.net/`.
	 */
	assetBase?: string;
	/**
	 * Native module files that replace WebAssembly files, by package name, package-relative path,
	 * package and path (`@null3d/wind/dist/wind.wasm`), or base file name. A value is a file path,
	 * absolute or relative to Vite's root.
	 */
	modules?: Readonly<Record<string, string>>;
	/** The name of the global that the sketch script assigns its exports to. The default is `Null3dSketch`. */
	name?: string;
	/** Expose the native label host's development probe seam. Off for normal builds. */
	labelProbe?: boolean;
}

export interface NativeWasmChoice {
	/** The package that named the WebAssembly file, when it belongs to one. */
	package?: string;
	/** The WebAssembly file's path within its package, or as named. */
	wasm: string;
	/** Its path in the app's assets. */
	native: string;
	/** The source file of the native module. */
	source: string;
}

export interface NativeManifest {
	version: number;
	sketch: string;
	worker: string | null;
	assetBase: string;
	startOptions: string;
	workerName: string;
	workers: Record<string, { query: string }>;
	tasks: Record<string, string>;
	nativeModules: NativeWasmChoice[];
	assets: string[];
}

/** The package folder that holds a file, with the name its manifest gives. */
interface PackageOwner {
	readonly name: string;
	readonly root: string;
}

/** One source reference that the rendered script may keep: an asset, worker, task, error or API. */
type NativeMarker =
	| { kind: 'asset'; output: string; url: string; module: string }
	| { kind: 'worker' | 'task'; key: string; moduleId: string; url: string }
	| { kind: 'missing'; module: string; address: string }
	| { kind: 'api'; api: string; module: string; package?: string };

/** One pending output file and what it needs when the code that references it survives. */
interface PendingAsset {
	readonly bytes: string | Uint8Array;
	readonly deps: readonly string[];
	readonly natives: readonly NativeWasmChoice[];
}

/** The state of one native build. */
export interface NativeState {
	readonly options: NativeOptions;
	root: string;
	readonly assetBase: string;
	readonly sketchScript: string;
	readonly workerScript: string;
	readonly name: string;
	sketchPath: string;
	readonly packages: (file: string) => Null3dPackage | undefined;
	readonly owner: (file: string) => PackageOwner | undefined;
	readonly workers: Map<string, string>;
	readonly tasks: Map<string, string>;
	readonly pendingAssets: Map<string, PendingAsset>;
	readonly nativeCandidates: Map<string, string>;
	readonly nativeModules: Map<string, NativeWasmChoice>;
	readonly markers: Map<string, NativeMarker>;
	tableFiles: string[];
	outDir?: string;
	define?: Record<string, unknown>;
	resolveAlias?: Alias[];
	resolveConditions?: readonly string[];
	resolveDedupe?: readonly string[];
}

/** True for a script module that can be bundled, with or without a query. */
const SCRIPT_FILE = /\.[cm]?[jt]sx?(?:[?#].*)?$/;

/** The engine's workers that the native helper thread runs. */
const HELPER_WORKER = /\/workers\/(?:gltf|panorama|task)-worker\.[cm]?[jt]sx?$/;

/**
 * A module whose native sibling replaces it in a native build: a host service, the public task hook, a
 * decoder wrapper, which calls the native decoder hooks instead of its WebAssembly module, the stop of
 * the level planner, or the saved-games store.
 */
export const HOST_SERVICE_IMPORT =
	/(?:^|\/)(?:host\/services\/[a-z][a-z0-9-]*|shared\/run-task|gltf-meshopt|ktx2-transcode|level-meshopt|level-stop|indexed-db)(?:\.[cm]?[jt]s)?$/;

/** Resolves a native-substituted module import to its native file. */
export async function resolveNativeHostService(
	this: Rollup.PluginContext,
	state: NativeState | undefined,
	source: string,
	importer: string | undefined,
): Promise<string | undefined> {
	if (state === undefined || !HOST_SERVICE_IMPORT.test(source)) return undefined;
	const resolved = await this.resolve(source, importer, { skipSelf: true });
	if (!resolved || resolved.external) return undefined;
	const clean = resolved.id.split('?')[0] ?? resolved.id;
	const match = /^(.*\/)([a-z][a-z0-9-]*)\.(ts|js)$/.exec(clean);
	if (!match) return undefined;
	const native = `${match[1]}${match[2]}.native.${match[3]}`;
	return existsSync(native) ? native : undefined;
}

/** The marker text prefix that ties rendered code to one native record. */
const MARKER_PREFIX = '__NULL3D_NATIVE_';

/** Matches one native marker inside a rendered string literal. */
const MARKER_TEXT = /__NULL3D_NATIVE_([A-Za-z0-9_]+)__/g;

/** The comment that marks an import the bundler must leave alone. */
const VITE_IGNORE = /@vite-ignore/;

/** Names that can mark an unsupported API use, for a quick skip before parsing. */
const API_HINT =
	/\b(?:document|window|localStorage|sessionStorage|indexedDB|OffscreenCanvas|AudioContext|AudioWorkletNode|PerformanceObserver|MutationObserver|CSSStyleSheet|navigator|caches|crypto)\b/;

/** A marker token for one record id. */
function markerToken(id: string): string {
	return `${MARKER_PREFIX}${id}__`;
}

/** A short deterministic id for a marker, from the text that identifies its record. */
function markerId(key: string): string {
	return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/** A file's content hash, as the first eight hexadecimal digits of its SHA-256. */
function contentHash(bytes: string | Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex').slice(0, 8);
}

/** A short key for a module file that names it without leaking a checkout path. */
function moduleKey(root: string, file: string): string {
	const rel = relative(root, file).split(sep).join('/');
	const stem = basename(file)
		.replace(/\.[cm]?[jt]sx?$/, '')
		.replace(/[^A-Za-z0-9_-]/g, '-');
	return `${stem}-${contentHash(rel)}`;
}

/** The base URL of a script, with the query that the app fills from its start options. */
function baseUrlExpression(assetBase: string, script: string): string {
	const global = JSON.stringify(NATIVE_START_OPTIONS_GLOBAL);
	return `${JSON.stringify(`${assetBase}${script}`)} + "?" + (typeof globalThis[${global}] === "string" ? globalThis[${global}].replace(/^\\?/, "") : "")`;
}

/** The loader and registration helpers that every native script starts with. */
function nativeHelpers(baseExpression: string): string {
	return `var ${NATIVE_BASE_VAR} = ${baseExpression};
globalThis.__null3dImportMetaUrl = ${NATIVE_BASE_VAR};
var __null3dScripts = Object.create(null);
function __null3dLoadModule(address) {
	var key = String(address);
	var built = globalThis.__null3dBuiltModules;
	if (built && built[key]) return Promise.resolve(built[key]);
	var tasks = globalThis.__null3dTaskModules;
	if (tasks && typeof tasks[key] === "function") return tasks[key]();
	if (__null3dScripts[key]) return __null3dScripts[key];
	var load = fetch(key).then(function (response) {
		if (!response.ok) throw new Error("null3D: " + key + " did not download: HTTP " + response.status);
		return response.text();
	}).then(function (text) {
		var registration;
		var previous = globalThis.__null3dRegister;
		globalThis.__null3dRegister = function (deps, factory) { registration = { deps: deps || [], factory: factory }; };
		try {
			(0, eval)(text);
		} finally {
			if (previous === undefined) globalThis.__null3dRegister = undefined;
			else globalThis.__null3dRegister = previous;
		}
		if (!registration) throw new Error("null3D: " + key + " did not register a module");
		return Promise.all(registration.deps.map(function (dep) {
			return __null3dLoadModule(new URL(dep.spec, key).href);
		})).then(function (modules) {
			var args = [];
			for (var i = 0; i < registration.deps.length; i++) {
				var dep = registration.deps[i];
				var values = modules[i];
				for (var j = 0; j < dep.names.length; j++) args.push(values[dep.names[j]]);
			}
			return registration.factory.apply(null, args);
		});
	});
	__null3dScripts[key] = load;
	load.catch(function () { delete __null3dScripts[key]; });
	return load;
}`;
}

/** Finds the nearest package above a file, with the name its manifest gives. */
function packageOwners(): (file: string) => PackageOwner | undefined {
	const folders = new Map<string, PackageOwner | null>();
	const ownerOf = (folder: string): PackageOwner | null => {
		let known = folders.get(folder);
		if (known === undefined) {
			const manifest = join(folder, 'package.json');
			const parent = dirname(folder);
			if (existsSync(manifest)) {
				let name: unknown;
				try {
					name = (JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown }).name;
				} catch {
					name = undefined;
				}
				known = typeof name === 'string' && name !== '' ? { name, root: folder } : null;
			} else known = parent === folder ? null : ownerOf(parent);
			folders.set(folder, known);
		}
		return known;
	};
	return (file) => ownerOf(dirname(file)) ?? undefined;
}

/** The keys under which a native module map may name a WebAssembly file. */
function wasmKeys(packageName: string | undefined, rel: string): string[] {
	const keys = [rel, basename(rel)];
	if (packageName !== undefined) keys.push(`${packageName}/${rel}`, packageName);
	return keys;
}

/** Finds the native module that replaces a WebAssembly file of `file`. */
function nativeModuleFor(
	state: NativeState,
	file: string,
	mapping: Readonly<Record<string, string>>,
): { key: string; source: string; wasm: string; package?: string } | undefined {
	const found = state.owner(file);
	const owner = found && resolve(found.root) !== resolve(state.root) ? found : undefined;
	const rel = owner
		? relative(owner.root, file).split(sep).join('/')
		: relative(state.root, file).split(sep).join('/');
	for (const key of wasmKeys(owner?.name, rel)) {
		const value = mapping[key];
		if (value === undefined) continue;
		const source = isAbsolute(value) ? value : resolve(state.root, value);
		if (!existsSync(source) || !statSync(source).isFile())
			throw new Error(
				`null3D: the native module for ${owner ? `${owner.name} ` : ''}${rel} is missing: ${value}.`,
			);
		return { key, source, wasm: rel, package: owner?.name };
	}
	return undefined;
}

/** The engine's decoder WebAssembly files, replaced by the native decoder hooks. */
const NATIVE_DECODERS: Readonly<Record<string, string>> = {
	'vendor/meshopt/meshopt_decoder.wasm': 'meshopt_decoder',
	'vendor/basis/basis_transcoder.wasm': 'basis_transcoder',
	'vendor/meshopt/meshopt_simplifier.wasm': 'meshopt_simplifier',
	'vendor/meshopt/meshopt_encoder.wasm': 'meshopt_encoder',
	'vendor/meshopt/meshopt_clusterizer.wasm': 'meshopt_clusterizer',
};

/** The native decoder URL name that replaces a decoder WebAssembly file, if any. */
function nativeDecoderFor(state: NativeState, file: string): string | undefined {
	const owner = state.owner(file);
	if (owner?.name !== '@null3d/engine') return undefined;
	const rel = relative(owner.root, file).split(sep).join('/');
	return NATIVE_DECODERS[rel];
}

/** The output path of an app asset, from its name and content. */
function assetOutputFor(file: string, bytes: string | Uint8Array): string {
	const ext = extname(file);
	const stem = basename(file, ext).replace(/[^A-Za-z0-9_.-]/g, '-');
	return `assets/${stem}-${contentHash(bytes)}${ext}`;
}

/** Adds one pending output once, merging the needs of a second reference. */
function addPending(
	state: NativeState,
	output: string,
	bytes: string | Uint8Array,
	deps: readonly string[] = [],
	natives: readonly NativeWasmChoice[] = [],
): void {
	const existing = state.pendingAssets.get(output);
	if (existing !== undefined) {
		const before =
			typeof existing.bytes === 'string' ? existing.bytes : Buffer.from(existing.bytes);
		const after = typeof bytes === 'string' ? bytes : Buffer.from(bytes);
		if (!Buffer.from(before).equals(Buffer.from(after)))
			throw new Error(`null3D: two different asset files would share the output ${output}.`);
		const mergedDeps = [...new Set([...existing.deps, ...deps])];
		const mergedNatives = [...existing.natives];
		for (const choice of natives) {
			const key = `${choice.package ?? ''}|${choice.wasm}|${choice.native}`;
			if (!mergedNatives.some((one) => `${one.package ?? ''}|${one.wasm}|${one.native}` === key))
				mergedNatives.push(choice);
		}
		if (
			mergedDeps.length !== existing.deps.length ||
			mergedNatives.length !== existing.natives.length
		)
			state.pendingAssets.set(output, {
				bytes: existing.bytes,
				deps: mergedDeps,
				natives: mergedNatives,
			});
		return;
	}
	state.pendingAssets.set(output, { bytes, deps: [...new Set(deps)], natives: [...natives] });
}

/** Records an asset file and returns its output path and URL, with any query or hash suffix. */
function pendingFileAsset(
	state: NativeState,
	file: string,
	suffix: string,
): { output: string; url: string } {
	const bytes = readFileSync(file);
	const output = assetOutputFor(file, bytes);
	addPending(state, output, bytes);
	return { output, url: withSuffix(output, suffix) };
}

/** Records a native module in place of a WebAssembly file and returns its output path and URL. */
function pendingNativeModule(
	state: NativeState,
	entry: { source: string; wasm: string; package?: string },
	suffix: string,
): { output: string; url: string } {
	const sourceAbs = resolve(entry.source);
	const output = `native/${basename(sourceAbs)}`;
	const known = state.nativeCandidates.get(output);
	if (known !== undefined && resolve(known) !== sourceAbs)
		throw new Error(
			`null3D: two native modules would share the asset ${output}: ${relative(state.root, known)} and ${relative(state.root, sourceAbs)}. Rename one of them.`,
		);
	state.nativeCandidates.set(output, sourceAbs);
	const choice: NativeWasmChoice = {
		package: entry.package,
		wasm: entry.wasm,
		native: output,
		source: relative(state.root, sourceAbs).split(sep).join('/'),
	};
	addPending(state, output, readFileSync(sourceAbs), [], [choice]);
	return { output, url: withSuffix(output, suffix) };
}

/** Adds a path's query or hash to a base address, merging a query onto an existing one. */
function withSuffix(base: string, suffix: string): string {
	if (suffix === '') return base;
	if (suffix.startsWith('#')) return `${base}${suffix}`;
	if (suffix.startsWith('?')) {
		const hashAt = suffix.indexOf('#');
		const query = hashAt >= 0 ? suffix.slice(1, hashAt) : suffix.slice(1);
		const hash = hashAt >= 0 ? suffix.slice(hashAt) : '';
		return `${base}${base.includes('?') ? '&' : '?'}${query}${hash}`;
	}
	return `${base}${suffix}`;
}

/** True for a URL address that names a remote or non-file location, which the build leaves alone. */
function isExternalAddress(address: string): boolean {
	return (
		/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(address) || address.startsWith('//') || address.startsWith('/')
	);
}

/** Escapes a URL for a double-quoted or single-quoted JavaScript string literal. */
function escapeStringLiteral(value: string): string {
	return JSON.stringify(value).slice(1, -1).replace(/'/g, "\\'");
}

// ---------------------------------------------------------------------------------------------
// Syntax-aware source reading

interface AstNode {
	type: string;
	start: number;
	end: number;
	[key: string]: unknown;
}

type Lang = 'js' | 'jsx' | 'ts' | 'tsx';

/** The parser language for a module file. */
function languageOf(file: string): Lang {
	if (/\.[cm]?tsx$/i.test(file) || /\.tsx$/i.test(file)) return 'tsx';
	if (/\.jsx$/i.test(file)) return 'jsx';
	if (/\.(?:[cm]?ts|d\.ts)$/i.test(file)) return 'ts';
	return 'js';
}

/** Parses module code, with the language its extension names. */
function parseModuleCode(code: string, lang: Lang): AstNode {
	return parseAst(code, { lang }) as unknown as AstNode;
}

/** Parses code whose extension is unknown, trying the common languages. */
function parseAnyCode(code: string): AstNode | undefined {
	for (const lang of ['ts', 'tsx', 'js', 'jsx'] as const) {
		try {
			return parseModuleCode(code, lang);
		} catch {
			// Try the next language.
		}
	}
	return undefined;
}

function isNode(value: unknown): value is AstNode {
	return (
		typeof value === 'object' &&
		value !== null &&
		typeof (value as { type?: unknown }).type === 'string' &&
		typeof (value as { start?: unknown }).start === 'number' &&
		typeof (value as { end?: unknown }).end === 'number'
	);
}

/** Walks every AST node in source order, with its ancestors from the root down. */
function walkAst(root: AstNode, visit: (node: AstNode, ancestors: AstNode[]) => void): void {
	const ancestors: AstNode[] = [];
	const visitNode = (node: AstNode) => {
		visit(node, ancestors);
		ancestors.push(node);
		for (const key of Object.keys(node)) {
			if (key === 'start' || key === 'end' || key === 'type' || key === 'loc') continue;
			const value = node[key];
			if (Array.isArray(value)) {
				for (const item of value) if (isNode(item)) visitNode(item);
			} else if (isNode(value)) visitNode(value);
		}
		ancestors.pop();
	};
	visitNode(root);
}

/** The static text of a string literal or a template literal without expressions. */
function staticString(node: AstNode | undefined): string | undefined {
	if (node === undefined) return undefined;
	if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
	if (node.type === 'TemplateLiteral') {
		const expressions = node.expressions as AstNode[] | undefined;
		const quasis = node.quasis as
			| { value?: { cooked?: string | null; raw?: string } }[]
			| undefined;
		if ((expressions?.length ?? 0) === 0 && quasis?.length === 1) {
			const value = quasis[0]?.value;
			return value?.cooked ?? value?.raw;
		}
	}
	return undefined;
}

/** The static property name of a member expression or property, for dot, bracket and destructuring. */
function memberPropertyName(node: AstNode): string | undefined {
	const property = node.property as AstNode | undefined;
	const computed = node.computed === true;
	if (property === undefined) return undefined;
	if (!computed && property.type === 'Identifier') return property.name as string;
	if (computed) return staticString(property);
	return undefined;
}

function isImportMeta(node: AstNode | undefined): boolean {
	if (node?.type !== 'MetaProperty') return false;
	const meta = node.meta as AstNode | undefined;
	const property = node.property as AstNode | undefined;
	return meta?.name === 'import' && property?.name === 'meta';
}

function isImportMetaUrl(node: AstNode | undefined): boolean {
	if (node?.type !== 'MemberExpression' || node.computed === true) return false;
	if (!isImportMeta(node.object as AstNode)) return false;
	const property = node.property as AstNode | undefined;
	return property?.type === 'Identifier' && property.name === 'url';
}

function isWorkerCallee(callee: AstNode | undefined): boolean {
	if (callee?.type !== 'Identifier') return false;
	return callee.name === 'Worker' || callee.name === 'SharedWorker';
}

/** One source replacement. */
interface Edit {
	start: number;
	end: number;
	text: string;
}

/** Collects non-overlapping source replacements. */
interface EditSet {
	readonly edits: Edit[];
	readonly ranges: [number, number][];
	overlaps(start: number, end: number): boolean;
	add(start: number, end: number, text: string): boolean;
}

function editSet(): EditSet {
	const edits: Edit[] = [];
	const ranges: [number, number][] = [];
	const overlaps = (start: number, end: number) =>
		ranges.some(([from, to]) => start < to && end > from);
	return {
		edits,
		ranges,
		overlaps,
		add(start, end, text) {
			if (overlaps(start, end)) return false;
			edits.push({ start, end, text });
			ranges.push([start, end]);
			return true;
		},
	};
}

/** Applies non-overlapping replacements and returns the source text. */
function applyEdits(code: string, edits: readonly Edit[]): string {
	if (edits.length === 0) return code;
	const sorted = [...edits].sort((a, b) => a.start - b.start);
	let out = '';
	let at = 0;
	for (const edit of sorted) {
		out += code.slice(at, edit.start) + edit.text;
		at = edit.end;
	}
	return out + code.slice(at);
}

/** Replaces real `import.meta.url` expressions outside strings and comments. */
function rewriteImportMetaUrl(code: string, replacement: string, file?: string): string {
	if (!code.includes('import.meta')) return code;
	let ast: AstNode;
	try {
		ast = parseModuleCode(code, file === undefined ? 'js' : languageOf(file));
	} catch {
		ast = parseModuleCode(code, 'js');
	}
	const edits = editSet();
	walkAst(ast, (node) => {
		if (!isImportMetaUrl(node)) return;
		edits.add(node.start, node.end, replacement);
	});
	return applyEdits(code, edits.edits);
}

// ---------------------------------------------------------------------------------------------
// Generated classic modules

/**
 * Turns a generated ES module into a factory that the native loader registers. Named imports
 * become dependency records and the factory's parameters; exported bindings become the object it
 * returns. The generated shader files and the core's glue use this form.
 */
export function classicModuleFactory(source: string): string {
	const deps: { spec: string; names: string[]; params: string[] }[] = [];
	let body = source;
	body = body.replace(
		/^[ \t]*import\s*\{([^}]*)\}\s*from\s*(['"])([^'"]+)\2\s*;?[ \t]*$/gm,
		(_match, list: string, _quote: string, spec: string) => {
			const names: string[] = [];
			const params: string[] = [];
			for (const part of list.split(',')) {
				const piece = part.trim();
				if (!piece) continue;
				const [imported, local] = piece.split(/\s+as\s+/);
				const from = (imported ?? '').trim();
				const to = (local ?? imported ?? '').trim();
				if (!from || !to) continue;
				names.push(from);
				params.push(to);
			}
			deps.push({ spec, names, params });
			return '';
		},
	);
	body = body.replace(
		/^[ \t]*import\s+([A-Za-z_$][\w$]*)\s+from\s*(['"])([^'"]+)\2\s*;?[ \t]*$/gm,
		(_match, local: string, _quote: string, spec: string) => {
			deps.push({ spec, names: ['default'], params: [local] });
			return '';
		},
	);
	const exportsList: string[] = [];
	const aliases = new Map<string, string>();
	const addExport = (name: string, expression = name) => {
		if (name === 'default') aliases.set('default', expression);
		else if (!exportsList.includes(name)) exportsList.push(name);
	};
	body = body.replace(
		/^[ \t]*export\s+(async\s+)?(function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm,
		(_match, async: string | undefined, kind: string, name: string) => {
			addExport(name);
			return `${async ?? ''}${kind} ${name}`;
		},
	);
	body = body.replace(
		/^[ \t]*export\s+default\s+([\s\S]*?);?[ \t]*$/gm,
		(_match, expression: string) => {
			const local = '__null3dDefault';
			aliases.set('default', local);
			return `const ${local} = ${expression};`;
		},
	);
	body = body.replace(/^[ \t]*export\s*\{([^}]*)\}\s*;?[ \t]*$/gm, (_match, list: string) => {
		for (const part of list.split(',')) {
			const piece = part.trim();
			if (!piece) continue;
			const [local, exported] = piece.split(/\s+as\s+/);
			const from = (local ?? '').trim();
			const to = (exported ?? local ?? '').trim();
			if (to === 'default') aliases.set('default', from);
			else addExport(to, from);
		}
		return '';
	});
	body = rewriteImportMetaUrl(body, 'globalThis.__null3dImportMetaUrl');
	const names = new Set([...exportsList, ...aliases.keys()]);
	const returns = [...names]
		.filter((name) => name !== 'default')
		.map((name) => `${JSON.stringify(name)}: ${name}`);
	for (const [name, expression] of aliases) returns.push(`${JSON.stringify(name)}: ${expression}`);
	const params = deps.flatMap((dep) => dep.params);
	const depSpec = JSON.stringify(deps.map(({ spec, names }) => ({ spec, names })));
	return `globalThis.__null3dRegister(${depSpec}, function (${params.join(', ')}) {\n${body}\nreturn { ${returns.join(', ')} };\n});\n`;
}

/** True for a generated shader file or a package's classic-loaded script. */
export function classicModulePath(file: string): boolean {
	return /(?:^|\/)(?:shaders-[a-z0-9-]+|shader-paragraphs-[a-z0-9-]+|(?:[a-z0-9_.-]+-)?(?:material|effect|curve)-(?:wgsl|glsl)-\d+-[0-9a-f]+)\.js$/.test(
		file,
	);
}

/**
 * Rewrites the addresses that a classic-loaded script names, such as the core glue's WebAssembly
 * file, into app assets before the script becomes a factory. Returns the text and the outputs its
 * URLs need.
 */
function rewriteClassicAddresses(
	state: NativeState,
	code: string,
	file: string,
): { text: string; deps: string[] } {
	const lang = languageOf(file);
	const ast = parseModuleCode(code, lang);
	const edits = editSet();
	const deps: string[] = [];
	walkAst(ast, (node) => {
		if (node.type !== 'NewExpression') return;
		const callee = node.callee as AstNode | undefined;
		if (callee?.type !== 'Identifier' || callee.name !== 'URL') return;
		const args = node.arguments as AstNode[] | undefined;
		if (!args || args.length < 2) return;
		const address = staticString(args[0]);
		if (address === undefined || !isImportMetaUrl(args[1])) return;
		if (isExternalAddress(address)) return;
		const match = /^([^?#]*)(.*)$/s.exec(address);
		const pathPart = match?.[1] ?? address;
		const suffix = match?.[2] ?? '';
		const target = resolve(dirname(file), pathPart);
		if (!existsSync(target) || !statSync(target).isFile())
			throw new Error(
				`null3D: ${relative(state.root, file)} names ${JSON.stringify(address)}, but that file does not exist.`,
			);
		let result: { output: string; url: string };
		if (/\.wasm$/.test(target)) {
			const choice = nativeModuleFor(state, target, state.options.modules ?? {});
			result = choice
				? pendingNativeModule(state, choice, suffix)
				: pendingFileAsset(state, target, suffix);
		} else result = pendingFileAsset(state, target, suffix);
		deps.push(result.output);
		edits.add(node.start, node.end, `new URL(${JSON.stringify(result.url)}, ${NATIVE_BASE_VAR})`);
	});
	return { text: applyEdits(code, edits.edits), deps };
}

// ---------------------------------------------------------------------------------------------
// Unsupported browser APIs

/** Global browser objects that the platform lacks. */
const GLOBAL_APIS: Readonly<Record<string, string>> = {
	document: 'document',
	window: 'window',
	localStorage: 'localStorage',
	sessionStorage: 'sessionStorage',
	indexedDB: 'indexedDB',
	OffscreenCanvas: 'OffscreenCanvas',
	AudioContext: 'AudioContext',
	AudioWorkletNode: 'AudioWorkletNode',
	PerformanceObserver: 'PerformanceObserver',
	MutationObserver: 'MutationObserver',
	CSSStyleSheet: 'CSSStyleSheet',
	caches: 'caches',
};

/** Members of browser globals that the platform lacks, by container and property. */
const MEMBER_APIS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	navigator: {
		audioSession: 'navigator.audioSession',
		serviceWorker: 'navigator.serviceWorker',
		storage: 'navigator.storage',
		getGamepads: 'navigator.getGamepads',
	},
	crypto: { subtle: 'crypto.subtle' },
};

/** One unsupported API use in source code, with the expression that carries its marker. */
interface ApiUse {
	api: string;
	rangeStart: number;
	rangeEnd: number;
	/** A shorthand object property needs the whole property rewritten, not its value alone. */
	shorthandProperty?: { start: number; end: number; name: string };
}

/** True when an identifier node is a binding or a property name, not a variable reference. */
function isNonReference(node: AstNode, ancestors: readonly AstNode[]): boolean {
	const parent = ancestors.at(-1);
	if (parent === undefined) return false;
	const grandparent = ancestors.at(-2);
	const value = (parent as Record<string, unknown>)[parent.type === 'Property' ? 'value' : 'id'] as
		| AstNode
		| undefined;
	if (parent.type === 'MemberExpression') {
		if (parent.property === node && parent.computed !== true) return true;
	}
	if (parent.type === 'Property') {
		if (parent.key === node && parent.computed !== true && parent.value !== node) return true;
		if (parent.key === node && parent.value === node && grandparent?.type === 'ObjectPattern')
			return true;
	}
	if (parent.type === 'PropertyDefinition' || parent.type === 'MethodDefinition') {
		if (parent.key === node && parent.computed !== true) return true;
	}
	if (
		parent.type === 'TSMethodSignature' ||
		parent.type === 'TSPropertySignature' ||
		parent.type === 'TSEnumMember' ||
		parent.type === 'TSTypeReference' ||
		parent.type === 'TSTypeQuery' ||
		parent.type === 'TSInterfaceHeritage' ||
		parent.type === 'TSClassImplements' ||
		parent.type === 'TSExpressionWithTypeArguments' ||
		parent.type === 'TSQualifiedName'
	)
		return true;
	if (
		parent.type === 'LabeledStatement' ||
		parent.type === 'BreakStatement' ||
		parent.type === 'ContinueStatement' ||
		parent.type === 'MetaProperty' ||
		parent.type === 'ImportSpecifier' ||
		parent.type === 'ImportDefaultSpecifier' ||
		parent.type === 'ImportNamespaceSpecifier' ||
		parent.type === 'ExportSpecifier'
	)
		return true;
	if (parent.type === 'VariableDeclarator' && parent.id === node) return true;
	if (
		(parent.type === 'FunctionDeclaration' ||
			parent.type === 'FunctionExpression' ||
			parent.type === 'ArrowFunctionExpression' ||
			parent.type === 'ClassDeclaration' ||
			parent.type === 'ClassExpression') &&
		parent.id === node
	)
		return true;
	if (
		(parent.type === 'FunctionDeclaration' ||
			parent.type === 'FunctionExpression' ||
			parent.type === 'ArrowFunctionExpression') &&
		Array.isArray(parent.params) &&
		(parent.params as unknown[]).includes(node)
	)
		return true;
	if (
		parent.type === 'ObjectPattern' ||
		parent.type === 'ArrayPattern' ||
		parent.type === 'RestElement'
	)
		return true;
	if (parent.type === 'AssignmentPattern' && parent.left === node) return true;
	if (value === node && parent.type === 'Property') {
		// A property value that is itself an identifier in a declaration pattern is a binding.
		const owner = grandparent;
		if (owner?.type === 'ObjectPattern') return true;
	}
	return false;
}

/** The names that a binding pattern declares. */
function addedBindings(pattern: AstNode | null | undefined, into: Set<string>): void {
	if (pattern == null) return;
	if (pattern.type === 'Identifier') {
		into.add(pattern.name as string);
		return;
	}
	if (pattern.type === 'AssignmentPattern') {
		addedBindings(pattern.left as AstNode | undefined, into);
		return;
	}
	if (pattern.type === 'RestElement') {
		addedBindings(pattern.argument as AstNode | undefined, into);
		return;
	}
	if (pattern.type === 'ObjectPattern') {
		for (const property of (pattern.properties as AstNode[] | undefined) ?? []) {
			if (property.type === 'Property') addedBindings(property.value as AstNode | undefined, into);
			else addedBindings(property, into);
		}
		return;
	}
	if (pattern.type === 'ArrayPattern') {
		for (const element of (pattern.elements as (AstNode | null)[] | undefined) ?? [])
			addedBindings(element ?? undefined, into);
	}
}

/** The declarations at the top level of a module, whose names shadow the browser globals. */
function topLevelBindings(ast: AstNode): Set<string> {
	const names = new Set<string>();
	const declaration = (node: AstNode | null | undefined): void => {
		if (node == null) return;
		if (node.type === 'VariableDeclaration') {
			for (const declarator of (node.declarations as AstNode[] | undefined) ?? [])
				addedBindings(declarator.id as AstNode | undefined, names);
		} else if (
			(node.type === 'FunctionDeclaration' ||
				node.type === 'ClassDeclaration' ||
				node.type === 'TSEnumDeclaration' ||
				node.type === 'TSModuleDeclaration') &&
			(node.id as AstNode | undefined)?.type === 'Identifier'
		) {
			names.add((node.id as AstNode).name as string);
		} else if (node.type === 'ImportEqualsDeclaration') {
			addedBindings(node.id as AstNode | undefined, names);
		}
	};
	for (const statement of (ast.body as AstNode[] | null | undefined) ?? []) {
		if (statement == null) continue;
		if (
			statement.type === 'ExportNamedDeclaration' ||
			statement.type === 'ExportDefaultDeclaration'
		)
			declaration(statement.declaration as AstNode | null | undefined);
		else if (statement.type === 'ImportDeclaration') {
			for (const specifier of (statement.specifiers as AstNode[] | undefined) ?? [])
				addedBindings(specifier.local as AstNode | null | undefined, names);
		} else declaration(statement);
	}
	return names;
}

/** The unsupported API uses in a parsed module. */
function apiUsesIn(ast: AstNode): ApiUse[] {
	const uses: ApiUse[] = [];
	const seen = new Set<string>();
	const bindings = topLevelBindings(ast);
	const add = (
		api: string,
		start: number,
		end: number,
		shorthandProperty?: ApiUse['shorthandProperty'],
	) => {
		const key = `${api}:${start}:${end}`;
		if (seen.has(key)) return;
		seen.add(key);
		uses.push({ api, rangeStart: start, rangeEnd: end, shorthandProperty });
	};
	const patternKeys = (pattern: AstNode): string[] => {
		const properties = pattern.properties as AstNode[] | undefined;
		const names: string[] = [];
		if (!properties) return names;
		for (const property of properties) {
			if (property.type !== 'Property') continue;
			const key =
				property.computed === true
					? staticString(property.key as AstNode)
					: (property.key as AstNode | undefined)?.type === 'Identifier'
						? ((property.key as AstNode).name as string)
						: staticString(property.key as AstNode);
			if (key !== undefined) names.push(key);
		}
		return names;
	};
	/** The root identifier and property names of a static member chain. */
	const memberPath = (
		node: AstNode | undefined,
	): { root: AstNode; names: string[] } | undefined => {
		if (node?.type === 'Identifier') return { root: node, names: [] };
		if (node?.type !== 'MemberExpression') return undefined;
		const name = memberPropertyName(node);
		if (name === undefined) return undefined;
		const base = memberPath(node.object as AstNode);
		return base === undefined ? undefined : { root: base.root, names: [...base.names, name] };
	};
	const globalObject = (node: AstNode | undefined): boolean =>
		node?.type === 'Identifier' &&
		!bindings.has(node.name as string) &&
		(node.name === 'globalThis' || node.name === 'self');
	/** The members of a navigator or crypto container, direct or through a global object. */
	const memberContainer = (
		expr: AstNode | undefined,
	): Readonly<Record<string, string>> | undefined => {
		if (expr?.type === 'Identifier' && !bindings.has(expr.name as string))
			return MEMBER_APIS[expr.name as string];
		if (expr?.type !== 'MemberExpression') return undefined;
		const path = memberPath(expr);
		if (path === undefined || !globalObject(path.root) || path.names.length !== 1) return undefined;
		return MEMBER_APIS[path.names[0] as string];
	};
	/** The member APIs named by destructuring from a container or the global object. */
	const destructuredApis = (pattern: AstNode, source: AstNode | undefined): string[] => {
		const keys = patternKeys(pattern);
		const members = memberContainer(source);
		if (members !== undefined)
			return keys.flatMap((key) => {
				const api = members[key];
				return api === undefined ? [] : [api];
			});
		if (source?.type === 'Identifier' && globalObject(source))
			return keys.flatMap((key) => {
				const api = GLOBAL_APIS[key];
				return api === undefined ? [] : [api];
			});
		if (source?.type === 'MemberExpression') {
			const path = memberPath(source);
			if (path !== undefined && globalObject(path.root) && path.names.length === 1) {
				const api = GLOBAL_APIS[path.names[0] as string];
				if (api !== undefined) return [api];
			}
		}
		return [];
	};
	walkAst(ast, (node, ancestors) => {
		if (node.type === 'Identifier') {
			const name = node.name as string;
			const api = GLOBAL_APIS[name];
			if (api === undefined || bindings.has(name) || isNonReference(node, ancestors)) return;
			const parent = ancestors.at(-1);
			if (parent?.type === 'Property' && parent.shorthand === true && parent.value === node) {
				add(api, node.start, node.end, { start: parent.start, end: parent.end, name });
			} else add(api, node.start, node.end);
			return;
		}
		if (node.type === 'MemberExpression') {
			const path = memberPath(node);
			if (path === undefined) return;
			const rootName = path.root.type === 'Identifier' ? (path.root.name as string) : undefined;
			if (globalObject(path.root)) {
				if (path.names.length === 1) {
					const api = GLOBAL_APIS[path.names[0] as string];
					if (api !== undefined) add(api, node.start, node.end);
					return;
				}
				if (path.names.length === 2) {
					const members = MEMBER_APIS[path.names[0] as string];
					const api = members?.[path.names[1] as string];
					const object = node.object as AstNode | undefined;
					if (api !== undefined && object !== undefined) add(api, object.start, object.end);
				}
				return;
			}
			if (path.names.length !== 1 || rootName === undefined) return;
			if (bindings.has(rootName)) return;
			const members = MEMBER_APIS[rootName];
			const api = members?.[path.names[0] as string];
			if (api === undefined) return;
			const object = node.object as AstNode;
			add(api, object.start, object.end);
			return;
		}
		if (
			node.type === 'VariableDeclarator' &&
			(node.id as AstNode | undefined)?.type === 'ObjectPattern'
		) {
			const init = node.init as AstNode | undefined;
			if (init === undefined) return;
			for (const api of destructuredApis(node.id as AstNode, init)) add(api, init.start, init.end);
			return;
		}
		if (
			node.type === 'AssignmentExpression' &&
			(node.left as AstNode | undefined)?.type === 'ObjectPattern'
		) {
			const right = node.right as AstNode | undefined;
			if (right === undefined) return;
			for (const api of destructuredApis(node.left as AstNode, right))
				add(api, right.start, right.end);
		}
	});
	return uses.sort((a, b) => a.rangeStart - b.rangeStart);
}

/** The unsupported browser API that `code` uses, if any. */
export function unsupportedApi(code: string): string | undefined {
	const ast = parseAnyCode(code);
	if (ast === undefined) return undefined;
	return apiUsesIn(ast)[0]?.api;
}

// ---------------------------------------------------------------------------------------------
// Transform

/** How a module's native addresses are rewritten: for the sketch script, or for the helper script. */
type NativeMode = 'sketch' | 'worker';

/** Registers a marker record and returns its token text. */
function registerMarker(state: NativeState, key: string, record: NativeMarker): string {
	const id = markerId(key);
	if (!state.markers.has(id)) state.markers.set(id, record);
	return markerToken(id);
}

/** Rewrites a module's native addresses and imports, recording markers for rendered chunks. */
async function transformNativeCode(
	this: Rollup.PluginContext,
	state: NativeState,
	code: string,
	id: string,
): Promise<{ code: string; changed: boolean }> {
	if (id === NATIVE_SKETCH_ENTRY_ID) return { code, changed: false };
	const file = id.split('?')[0] ?? id;
	const owner = state.owner(file);
	const external = owner && resolve(owner.root) !== resolve(state.root) ? owner : undefined;
	const scanApi =
		owner?.name !== '@null3d/engine' && SCRIPT_FILE.test(file) && !file.startsWith('\0');
	const hasMeta = code.includes('import.meta');
	const hasImportCall = /\bimport\s*\(/.test(code);
	const hasNewUrl = /\bnew\s+URL\b/.test(code);
	const hasApi = scanApi && API_HINT.test(code);
	if (!hasMeta && !hasImportCall && !hasNewUrl && !hasApi) return { code, changed: false };

	let ast: AstNode;
	try {
		ast = parseModuleCode(code, languageOf(file));
	} catch (error) {
		if (!SCRIPT_FILE.test(file) && !file.startsWith('\0')) return { code, changed: false };
		throw error;
	}

	const edits = editSet();
	const dynamicSpecs: string[] = [];

	const addUrlMarker = (node: AstNode, token: string) =>
		edits.add(node.start, node.end, `new URL(${JSON.stringify(token)}, ${NATIVE_BASE_VAR})`);

	// Addresses, worker URLs, and task URLs.
	const urlNodes: { node: AstNode; parent: AstNode | undefined; address: string }[] = [];
	walkAst(ast, (node, ancestors) => {
		if (node.type !== 'NewExpression') return;
		const callee = node.callee as AstNode | undefined;
		if (callee?.type !== 'Identifier' || callee.name !== 'URL') return;
		const args = node.arguments as AstNode[] | undefined;
		if (!args || args.length < 2) return;
		const address = staticString(args[0]);
		if (address === undefined || !isImportMetaUrl(args[1])) return;
		if (isExternalAddress(address)) return;
		urlNodes.push({ node, parent: ancestors.at(-1), address });
	});
	for (const { node, parent, address } of urlNodes) {
		if (edits.overlaps(node.start, node.end)) continue;
		const match = /^([^?#]*)(.*)$/s.exec(address);
		const pathPart = match?.[1] ?? address;
		const suffix = match?.[2] ?? '';
		const target = resolve(dirname(file), pathPart);
		if (!existsSync(target) || !statSync(target).isFile()) {
			const token = registerMarker(state, `missing|${file}|${address}`, {
				kind: 'missing',
				module: file,
				address,
			});
			addUrlMarker(node, token);
			continue;
		}
		const isWorker =
			parent?.type === 'NewExpression' &&
			isWorkerCallee(parent.callee as AstNode | undefined) &&
			Array.isArray(parent.arguments) &&
			(parent.arguments as AstNode[])[0] === node;
		const scriptFile = SCRIPT_FILE.test(pathPart);
		if (isWorker) {
			const resolved = await this.resolve(address, id);
			if (!resolved || resolved.external) {
				const token = registerMarker(state, `missing|${file}|${address}`, {
					kind: 'missing',
					module: file,
					address,
				});
				addUrlMarker(node, token);
				continue;
			}
			const scriptId = resolved.id.split('?')[0] ?? resolved.id;
			const scriptOwner = state.owner(scriptId);
			if (scriptOwner?.name === '@null3d/engine' && !HELPER_WORKER.test(scriptId)) {
				const workerName = basename(scriptId).replace(/\.[^.]+$/, '');
				const message = `null3D: the native target runs the sketch on its thread and uses the platform's job workers; it does not start the engine's ${workerName} worker.`;
				edits.add(
					(parent as AstNode).start,
					(parent as AstNode).end,
					`(() => { throw new Error(${JSON.stringify(message)}); })()`,
				);
				continue;
			}
			const key = moduleKey(state.root, scriptId);
			const url = withSuffix(`${state.workerScript}?worker=${encodeURIComponent(key)}`, suffix);
			const token = registerMarker(state, `worker|${key}|${url}`, {
				kind: 'worker',
				key,
				moduleId: scriptId,
				url,
			});
			addUrlMarker(node, token);
			continue;
		}
		if (scriptFile && /(?:^|\/)dist\//.test(target)) {
			const text = readFileSync(target, 'utf8');
			const rewritten = rewriteClassicAddresses(state, text, target);
			const wrapped = classicModuleFactory(rewritten.text);
			const output = assetOutputFor(target, wrapped);
			addPending(state, output, Buffer.from(wrapped), rewritten.deps);
			const url = withSuffix(output, suffix);
			const token = registerMarker(state, `asset|${url}`, {
				kind: 'asset',
				output,
				url,
				module: file,
			});
			addUrlMarker(node, token);
			continue;
		}
		if (scriptFile && /\.tsx?$/.test(pathPart)) {
			const resolved = await this.resolve(address, id);
			if (!resolved || resolved.external) {
				const token = registerMarker(state, `missing|${file}|${address}`, {
					kind: 'missing',
					module: file,
					address,
				});
				addUrlMarker(node, token);
				continue;
			}
			const scriptId = resolved.id.split('?')[0] ?? resolved.id;
			const key = moduleKey(state.root, scriptId);
			const url = withSuffix(`${state.workerScript}?task=${encodeURIComponent(key)}`, suffix);
			const token = registerMarker(state, `task|${key}|${url}`, {
				kind: 'task',
				key,
				moduleId: scriptId,
				url,
			});
			addUrlMarker(node, token);
			continue;
		}
		if (/\.wasm$/.test(target)) {
			const decoder = nativeDecoderFor(state, target);
			if (decoder !== undefined) {
				const url = withSuffix(`native/decoders/${decoder}`, suffix);
				edits.add(node.start, node.end, `new URL(${JSON.stringify(url)}, ${NATIVE_BASE_VAR})`);
				continue;
			}
			const choice = nativeModuleFor(state, target, state.options.modules ?? {});
			const asset = choice
				? pendingNativeModule(state, choice, suffix)
				: pendingFileAsset(state, target, suffix);
			const token = registerMarker(state, `asset|${asset.url}`, {
				kind: 'asset',
				output: asset.output,
				url: asset.url,
				module: file,
			});
			addUrlMarker(node, token);
			continue;
		}
		const asset = pendingFileAsset(state, target, suffix);
		const token = registerMarker(state, `asset|${asset.url}`, {
			kind: 'asset',
			output: asset.output,
			url: asset.url,
			module: file,
		});
		addUrlMarker(node, token);
	}

	// Dynamic imports and the remaining `import.meta.url` expressions.
	walkAst(ast, (node, ancestors) => {
		if (node.type === 'ImportExpression') {
			if (edits.overlaps(node.start, node.end)) return;
			const raw = code.slice(node.start, node.end);
			if (VITE_IGNORE.test(raw)) {
				const source = node.source as AstNode | undefined;
				if (source === undefined) return;
				const argument = rewriteImportMetaUrl(
					code.slice(source.start, source.end),
					NATIVE_BASE_VAR,
					file,
				).trim();
				edits.add(node.start, node.end, `__null3dLoadModule(${argument})`);
				return;
			}
			const source = node.source as AstNode | undefined;
			const spec = staticString(source);
			if (spec === undefined) return;
			const parent = ancestors.at(-1);
			if (parent?.type === 'MemberExpression' && parent.object === node) {
				const property =
					parent.computed === true
						? staticString(parent.property as AstNode)
						: ((parent.property as AstNode | undefined)?.name as string | undefined);
				if (property !== undefined && !['then', 'catch', 'finally'].includes(property)) return;
			}
			const index = dynamicSpecs.length;
			dynamicSpecs.push(spec);
			edits.add(node.start, node.end, `Promise.resolve(__null3d_dyn_${index})`);
			return;
		}
		if (node.type === 'MemberExpression' && isImportMetaUrl(node)) {
			if (!edits.overlaps(node.start, node.end)) edits.add(node.start, node.end, NATIVE_BASE_VAR);
		}
	});

	if (scanApi) {
		for (const use of apiUsesIn(ast)) {
			if (edits.overlaps(use.rangeStart, use.rangeEnd)) continue;
			const problem: NativeMarker = {
				kind: 'api',
				api: use.api,
				module: file,
				package: external?.name,
			};
			const token = registerMarker(
				state,
				`api|${file}|${external?.name ?? ''}|${use.api}`,
				problem,
			);
			const expression = code.slice(use.rangeStart, use.rangeEnd);
			const wrapped = `(__null3dApiMarker(${JSON.stringify(token)}, ${expression}))`;
			if (use.shorthandProperty !== undefined) {
				const { start, end, name } = use.shorthandProperty;
				if (!edits.overlaps(start, end))
					edits.add(start, end, `${name}: (__null3dApiMarker(${JSON.stringify(token)}, ${name}))`);
			} else edits.add(use.rangeStart, use.rangeEnd, wrapped);
		}
	}

	let text = applyEdits(code, edits.edits);
	if (dynamicSpecs.length > 0) {
		const imports = dynamicSpecs
			.map((spec, index) => `import * as __null3d_dyn_${index} from ${JSON.stringify(spec)};`)
			.join('\n');
		text = `${imports}\n${text}`;
	}
	const changed = edits.edits.length > 0 || dynamicSpecs.length > 0;
	return { code: changed ? text : code, changed };
}

/** Turns a module's native addresses and imports into classic-script ones. */
export async function transformNativeModule(
	this: Rollup.PluginContext,
	state: NativeState,
	code: string,
	id: string,
): Promise<{ code: string; map: null } | undefined> {
	const result = await transformNativeCode.call(this, state, code, id);
	return result.changed ? { code: result.code, map: null } : undefined;
}

/** The transform of a module in the helper script's build: native addresses and imports. */
async function transformWorkerModule(
	this: Rollup.PluginContext,
	state: NativeState,
	code: string,
	id: string,
): Promise<{ code: string; map: null } | undefined> {
	const result = await transformNativeCode.call(this, state, code, id);
	return result.changed ? { code: result.code, map: null } : undefined;
}

/** The error for unsupported browser APIs that rendered code uses, when it uses any. */
function apiProblemsError(
	state: NativeState,
	problems: readonly { api: string; module: string; package?: string }[],
): Error | undefined {
	const seen = new Set<string>();
	const unique = problems.filter((problem) => {
		const key = `${problem.package ?? problem.module}:${problem.api}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
	if (unique.length === 0) return undefined;
	const messages = unique.map((problem) => {
		const where = problem.package
			? `${problem.package} uses`
			: `${relative(state.root, problem.module)} uses`;
		return `${where} ${problem.api}, which the native platform does not provide.`;
	});
	return new Error(
		`null3D: the native target cannot build this project:\n- ${messages.join('\n- ')}`,
	);
}

/** Emits a pending output and everything it depends on, and records the native modules it uses. */
function activatePending(
	context: { emitFile: (file: Rollup.EmittedFile) => string },
	state: NativeState,
	output: string,
	emitted: Set<string>,
	seen = new Set<string>(),
): void {
	if (seen.has(output)) return;
	seen.add(output);
	const pending = state.pendingAssets.get(output);
	if (pending === undefined) return;
	if (!emitted.has(output)) {
		context.emitFile({ type: 'asset', fileName: output, source: pending.bytes });
		emitted.add(output);
	}
	for (const dependency of pending.deps) activatePending(context, state, dependency, emitted, seen);
	for (const choice of pending.natives) {
		const key = `${choice.package ?? ''}|${choice.wasm}|${choice.native}`;
		state.nativeModules.set(key, choice);
	}
}

/**
 * Replaces the markers that rendered code kept with their final addresses, activates the assets
 * and workers those markers need, and fails on a live missing target or unsupported API.
 */
export function processNativeChunk(
	this: Rollup.PluginContext,
	state: NativeState,
	code: string,
	mode: NativeMode,
	emitted: Set<string>,
	edited?: MagicString,
): string {
	const ids = new Set<string>();
	for (const match of code.matchAll(new RegExp(MARKER_TEXT.source, 'g')))
		ids.add(match[1] as string);
	if (ids.size === 0) return code;
	const replacements = new Map<string, string>();
	const problems: { api: string; module: string; package?: string }[] = [];
	const missing: { module: string; address: string }[] = [];
	for (const id of ids) {
		const record = state.markers.get(id);
		if (record === undefined) continue;
		const token = markerToken(id);
		if (record.kind === 'api') {
			problems.push({ api: record.api, module: record.module, package: record.package });
		} else if (record.kind === 'missing') {
			missing.push({ module: record.module, address: record.address });
		} else if (record.kind === 'worker') {
			if (mode === 'sketch') state.workers.set(record.key, record.moduleId);
			replacements.set(token, escapeStringLiteral(record.url));
		} else if (record.kind === 'task') {
			if (mode === 'sketch') state.tasks.set(record.key, record.moduleId);
			replacements.set(token, escapeStringLiteral(record.url));
		} else if (record.kind === 'asset') {
			activatePending(this, state, record.output, emitted);
			replacements.set(token, escapeStringLiteral(record.url));
		}
	}
	const apiError = apiProblemsError(state, problems);
	if (apiError !== undefined) this.error(apiError.message);
	if (missing.length > 0) {
		const lines = [
			...new Set(
				missing.map(
					(one) =>
						`${relative(state.root, one.module)} uses ${JSON.stringify(one.address)}, but that file does not exist.`,
				),
			),
		];
		this.error(`null3D: the native target cannot build this project:\n- ${lines.join('\n- ')}`);
	}
	if (replacements.size === 0) return code;
	if (edited !== undefined) {
		for (const match of code.matchAll(new RegExp(MARKER_TEXT.source, 'g'))) {
			const at = match.index;
			const token = match[0];
			const replacement = replacements.get(token);
			if (at === undefined || replacement === undefined) continue;
			if (replacement !== token) edited.overwrite(at, at + token.length, replacement);
		}
		return edited.toString();
	}
	return code.replace(
		new RegExp(MARKER_TEXT.source, 'g'),
		(whole, id: string) => replacements.get(markerToken(id)) ?? whole,
	);
}

// ---------------------------------------------------------------------------------------------
// Virtual native entries

/** The source of the native sketch entry: the sketch module plus the engine runtime that runs it. */
export async function nativeSketchEntrySource(
	this: Rollup.PluginContext,
	state: NativeState,
): Promise<string> {
	const sketch = normalizePath(state.sketchPath);
	const sketchAddress = `${state.assetBase}${state.sketchScript}`;
	const engineSpecifier = '@null3d/engine';
	let hasEngine = false;
	let engineId: string | undefined;
	try {
		const engine = await this.resolve(engineSpecifier, state.sketchPath, { skipSelf: true });
		hasEngine = engine != null && !engine.external;
		engineId = engine?.id;
	} catch {
		hasEngine = false;
	}
	const bootstrap = hasEngine ? nativeHostPageBootstrap(engineId) : undefined;
	const pageBridge = hasEngine ? nativeHostPageBridge(engineId) : undefined;
	const lines: string[] = [];
	if (bootstrap !== undefined) lines.push(`import ${JSON.stringify(normalizePath(bootstrap))};`);
	lines.push(`import * as __null3dSketchModule from ${JSON.stringify(sketch)};`);
	if (hasEngine) {
		lines.push(
			`import { createEngine as __null3dCreateEngine } from ${JSON.stringify(engineSpecifier)};`,
		);
	}
	if (pageBridge !== undefined) {
		lines.push(
			`import { createNativePageEngine as __null3dCreateNativePageEngine } from ${JSON.stringify(normalizePath(pageBridge))};`,
		);
	}
	lines.push(
		'const __null3dBuilt = globalThis.__null3dBuiltModules || (globalThis.__null3dBuiltModules = Object.create(null));',
		`__null3dBuilt[${JSON.stringify(sketchAddress)}] = __null3dSketchModule;`,
		`__null3dBuilt[${JSON.stringify(state.sketchScript)}] = __null3dSketchModule;`,
		`export * from ${JSON.stringify(sketch)};`,
		'export default __null3dSketchModule.default;',
	);
	if (hasEngine) {
		lines.push(
			pageBridge === undefined
				? 'export { __null3dCreateEngine as createEngine };'
				: 'export const createEngine = __null3dCreateNativePageEngine(__null3dCreateEngine);',
		);
	}
	return lines.join('\n');
}

/** The engine host page bootstrap, when the engine package in this build ships one. */
function nativeHostPageBootstrap(engineId: string | undefined): string | undefined {
	if (engineId === undefined) return undefined;
	const clean = engineId.split('?')[0] ?? engineId;
	for (const relativePath of ['host/page.ts', 'host/page.js']) {
		const candidate = join(dirname(clean), relativePath);
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

/** The native page message bridge wrapper, when the engine package in this build ships one. */
function nativeHostPageBridge(engineId: string | undefined): string | undefined {
	if (engineId === undefined) return undefined;
	const clean = engineId.split('?')[0] ?? engineId;
	for (const relativePath of ['host/native-page.ts', 'host/native-page.js']) {
		const candidate = join(dirname(clean), relativePath);
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

/** The host page bootstrap beside a host worker bootstrap, when the package ships one. */
function nativeHostPageBootstrapBeside(workerBootstrap: string): string | undefined {
	for (const name of ['page.ts', 'page.js']) {
		const candidate = join(dirname(workerBootstrap), name);
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

/** The engine host worker bootstrap, when the engine package in this build ships one. */
function nativeHostWorkerBootstrap(state: NativeState): string | undefined {
	const ids = [...state.workers.values(), ...state.tasks.values()];
	for (const id of ids) {
		const clean = id.split('?')[0] ?? id;
		if (!/\/workers\/[^/]+\.[cm]?[jt]sx?$/.test(clean)) continue;
		for (const relativePath of ['../host/worker.ts', '../host/worker.js']) {
			const candidate = resolve(dirname(clean), relativePath);
			if (existsSync(candidate)) return candidate;
		}
	}
	const engine = join(state.root, 'node_modules', '@null3d', 'engine');
	for (const relativePath of [
		'src/host/worker.ts',
		'lib/host/worker.js',
		'host/worker.ts',
		'host/worker.js',
	]) {
		const candidate = join(engine, relativePath);
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

/** The plugin that the helper script's Vite build uses. */
function nativeWorkerPlugin(state: NativeState): Plugin {
	const virtual = '\0null3d-native-worker-entry';
	const virtualPath = join(state.root, '__null3d_native_worker_entry__.js');
	const entries = [...state.workers];
	const tasks = [...state.tasks];
	const taskBase = `${state.assetBase}${state.workerScript}?task=`;
	const lines: string[] = [];
	const bootstrap = nativeHostWorkerBootstrap(state);
	const pageBootstrap =
		bootstrap === undefined ? undefined : nativeHostPageBootstrapBeside(bootstrap);
	if (pageBootstrap !== undefined)
		lines.push(`import ${JSON.stringify(normalizePath(pageBootstrap))};`);
	if (bootstrap !== undefined)
		lines.push(
			`import { installNativeWorkerScope as __null3dInstallNativeWorkerScope } from ${JSON.stringify(normalizePath(bootstrap))};`,
		);
	if (bootstrap !== undefined) lines.push('__null3dInstallNativeWorkerScope();');
	lines.push('const __null3dWorkers = {');
	for (const [key, id] of entries)
		lines.push(`  ${JSON.stringify(key)}: () => import(${JSON.stringify(normalizePath(id))}),`);
	lines.push('};');
	lines.push('globalThis.__null3dWorkers = __null3dWorkers;');
	lines.push('globalThis.__null3dTaskModules = {');
	for (const [key, id] of tasks)
		lines.push(
			`  ${JSON.stringify(`${taskBase}${encodeURIComponent(key)}`)}: () => import(${JSON.stringify(normalizePath(id))}),`,
		);
	lines.push('};');
	const workerName = JSON.stringify(NATIVE_WORKER_NAME_GLOBAL);
	lines.push(
		`if (typeof globalThis[${workerName}] === "string") {`,
		`  const load = __null3dWorkers[globalThis[${workerName}]];`,
		`  if (!load) throw new Error("null3D: the helper script has no worker named " + globalThis[${workerName}]);`,
		'  globalThis.__null3dWorkerStart = load();',
		'}',
	);
	const source = lines.join('\n');
	const emitted = new Set<string>();
	return {
		name: 'null3d:native-worker',
		enforce: 'pre',
		resolveId: {
			filter: { id: [/__null3d_native_worker_entry__\.js$/, HOST_SERVICE_IMPORT] },
			async handler(source, importer) {
				if (source === virtualPath) return virtual;
				return resolveNativeHostService.call(this, state, source, importer);
			},
		},
		load: {
			filter: { id: /^\0null3d-native-worker-entry$/ },
			handler: (id) => (id === virtual ? source : undefined),
		},
		async transform(code, id) {
			if (id.startsWith('\0')) return undefined;
			return transformWorkerModule.call(this, state, code, id);
		},
		renderChunk(code, chunk) {
			if (!chunk.isEntry) return null;
			const edited = new MagicString(code);
			processNativeChunk.call(this, state, code, 'worker', emitted, edited);
			edited.prepend(`${nativeHelpers(baseUrlExpression(state.assetBase, state.workerScript))}\n`);
			return { code: edited.toString(), map: edited.generateMap({ hires: true }) };
		},
	};
}

/** The output files below `dir`, with paths relative to it and forward slashes. */
function filesIn(dir: string, prefix = ''): string[] {
	let entries: { name: string; isDirectory(): boolean }[];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	const found: string[] = [];
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) found.push(...filesIn(path, `${prefix}${entry.name}/`));
		else {
			const name = `${prefix}${entry.name}`;
			if (name !== NATIVE_MANIFEST) found.push(name);
		}
	}
	return found.sort();
}

/** Creates the state of a native build. */
export function nativeBuild(options: NativeOptions, root?: string): NativeState {
	const base = options.assetBase ?? DEFAULT_NATIVE_ASSET_BASE;
	const assetBase = base.endsWith('/') ? base : `${base}/`;
	if (typeof options.sketch !== 'string' || options.sketch.trim() === '')
		throw new Error(
			"null3D: the native target needs the sketch module's path in options.native.sketch.",
		);
	if (assetBase.includes('?') || assetBase.includes('#'))
		throw new Error('null3D: native.assetBase must be a base URL without a query or hash.');
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(assetBase))
		throw new Error(
			'null3D: native.assetBase must be an absolute URL with a scheme, such as https://appassets.androidplatform.net/.',
		);
	const resolvedRoot = root ?? process.cwd();
	return {
		options,
		root: resolvedRoot,
		assetBase,
		sketchScript: NATIVE_SKETCH_SCRIPT,
		workerScript: NATIVE_WORKER_SCRIPT,
		name: options.name ?? 'Null3dSketch',
		sketchPath: resolve(resolvedRoot, options.sketch),
		packages: null3dPackages(),
		owner: packageOwners(),
		workers: new Map(),
		tasks: new Map(),
		pendingAssets: new Map(),
		nativeCandidates: new Map(),
		nativeModules: new Map(),
		markers: new Map(),
		tableFiles: [],
	};
}

/** Resets the state of one build, so a watch rebuild starts fresh. */
export function resetNativeBuild(state: NativeState): void {
	state.workers.clear();
	state.tasks.clear();
	state.pendingAssets.clear();
	state.nativeCandidates.clear();
	state.nativeModules.clear();
	state.markers.clear();
	state.tableFiles = [];
	state.outDir = undefined;
}

/** The native helpers that the plugin calls. */
export interface NativeHooks {
	/** Transforms a shader copy just before the plugin writes it. */
	shaderCopy(fileName: string, bytes: Buffer): Buffer;
	/** Transforms a shader table that the bundle holds. */
	shaderTable(fileName: string, source: Buffer): Buffer;
}

export function nativeHooks(): NativeHooks {
	return {
		shaderCopy(fileName, bytes) {
			if (!classicModulePath(fileName)) return bytes;
			return Buffer.from(classicModuleFactory(bytes.toString('utf8')));
		},
		shaderTable(fileName, source) {
			if (!classicModulePath(fileName)) return source;
			return Buffer.from(classicModuleFactory(source.toString('utf8')));
		},
	};
}

/** Writes the helper script and the native manifest into the output folder. */
export async function finishNative(
	state: NativeState,
	config: ResolvedConfig,
	outDir: string,
): Promise<void> {
	const virtualPath = join(state.root, '__null3d_native_worker_entry__.js');
	if (state.workers.size > 0 || state.tasks.size > 0) {
		await viteBuild({
			root: state.root,
			configFile: false,
			logLevel: config.logLevel === 'silent' ? 'silent' : 'warn',
			publicDir: false,
			resolve: {
				alias: state.resolveAlias,
				conditions: state.resolveConditions as string[] | undefined,
				dedupe: state.resolveDedupe as string[] | undefined,
			},
			define: state.define,
			plugins: [nativeWorkerPlugin(state)],
			build: {
				outDir,
				emptyOutDir: false,
				cssCodeSplit: false,
				minify: false,
				sourcemap: true,
				assetsInlineLimit: 0,
				modulePreload: false,
				lib: {
					entry: virtualPath,
					formats: ['iife'],
					name: 'Null3dWorkers',
					fileName: () => state.workerScript,
				},
			},
		});
	}
	const manifest: NativeManifest = {
		version: 1,
		sketch: state.sketchScript,
		worker: state.workers.size > 0 || state.tasks.size > 0 ? state.workerScript : null,
		assetBase: state.assetBase,
		startOptions: NATIVE_START_OPTIONS_GLOBAL,
		workerName: NATIVE_WORKER_NAME_GLOBAL,
		workers: Object.fromEntries(
			[...state.workers.keys()]
				.sort()
				.map((key) => [key, { query: `worker=${encodeURIComponent(key)}` }]),
		),
		tasks: Object.fromEntries(
			[...state.tasks.keys()]
				.sort()
				.map((key) => [key, `${state.workerScript}?task=${encodeURIComponent(key)}`]),
		),
		nativeModules: [...state.nativeModules.values()].sort((a, b) =>
			a.native.localeCompare(b.native),
		),
		assets: filesIn(outDir),
	};
	mkdirSync(outDir, { recursive: true });
	const target = join(outDir, NATIVE_MANIFEST);
	const temp = `${target}.tmp`;
	writeFileSync(temp, `${JSON.stringify(manifest, null, '\t')}\n`);
	renameSync(temp, target);
}

/** The helpers that a native build's script starts with, exported for tests. */
export function nativeScriptHelpers(assetBase: string, script: string): string {
	return nativeHelpers(baseUrlExpression(assetBase, script));
}
