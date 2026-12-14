// The native target of the plugin: one classic script for the sketch's thread, one for the helper
// thread's worker modules, and app assets that the native host reads by address.
//
// The JavaScriptCore C API loads scripts, not ES modules, and has no dynamic `import()`. The sketch
// script is an IIFE with its dynamic imports inlined. The second script bundles the worker modules
// of the sketch's module graph and the task modules that a worker runs. Addresses from
// `new URL('./file', import.meta.url)` become app asset paths under the configured asset base, and
// `import.meta.url` itself becomes that base with a query that the app fills with start options.
// A package's native module takes the place of a WebAssembly file that the package names.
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
	normalizePath,
	type Plugin,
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

interface WorkerRef {
	readonly key: string;
	readonly id: string;
}

/** The package folder that holds a file, with the name its manifest gives. */
interface PackageOwner {
	readonly name: string;
	readonly root: string;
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

/** The state of one native build. */
export interface NativeState {
	readonly options: NativeOptions;
	root: string;
	readonly assetBase: string;
	readonly sketchScript: string;
	readonly workerScript: string;
	readonly name: string;
	readonly packages: (file: string) => Null3dPackage | undefined;
	readonly owner: (file: string) => PackageOwner | undefined;
	readonly workerRefs: Map<string, WorkerRef[]>;
	readonly taskRefs: Map<string, WorkerRef[]>;
	readonly workers: Map<string, string>;
	readonly tasks: Map<string, string>;
	readonly emitted: Map<string, string>;
	readonly nativeModules: Map<string, NativeWasmChoice>;
	readonly apiProblems: Map<string, { api: string; module: string; package?: string }[]>;
	activeModules: string[];
	tableFiles: string[];
	outDir?: string;
	define?: Record<string, unknown>;
	resolveConditions?: readonly string[];
	resolveDedupe?: readonly string[];
}

/** True for a script module that can be bundled, with or without a query. */
const SCRIPT_FILE = /\.[cm]?[jt]sx?(?:[?#].*)?$/;

/** A `new URL('<file>', import.meta.url)` expression. */
const NEW_URL = /new\s+URL\(\s*(['"])([^'"]+)\1\s*,\s*import\.meta\.url\s*\)/g;

/** The characters just before a worker's script URL that mark a Worker constructor. */
const WORKER_BEFORE = /new\s+(?:Shared)?Worker\s*\(\s*$/;

/** The text of the comment that marks an import the bundler must leave alone. */
const VITE_IGNORE = /import\(\s*\/\*\s*@vite-ignore\s*\*\//;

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

/** Emits a file as an app asset and returns its output path, under `assets/`. */
function emitAsset(
	context: { emitFile: (file: Rollup.EmittedFile) => string },
	state: NativeState,
	file: string,
): string {
	const known = state.emitted.get(file);
	if (known !== undefined) return known;
	const bytes = readFileSync(file);
	const ext = extname(file);
	const stem = basename(file, ext).replace(/[^A-Za-z0-9_.-]/g, '-');
	const output = `assets/${stem}-${contentHash(bytes)}${ext}`;
	state.emitted.set(file, output);
	context.emitFile({ type: 'asset', fileName: output, source: bytes });
	return output;
}

/** Copies a native module into the app assets once, and records its mapping. */
function emitNativeModule(
	context: { emitFile: (file: Rollup.EmittedFile) => string },
	state: NativeState,
	entry: { source: string; wasm: string; package?: string },
): string {
	const output = `native/${basename(entry.source)}`;
	const source = resolve(entry.source);
	const existing = [...state.nativeModules.values()].find((choice) => choice.native === output);
	if (existing && resolve(state.root, existing.source) !== source)
		throw new Error(
			`null3D: two native modules would share the asset ${output}: ${existing.source} and ${entry.source}. Rename one of them.`,
		);
	if (!existing) {
		const bytes = readFileSync(entry.source);
		context.emitFile({ type: 'asset', fileName: output, source: bytes });
	}
	const key = `${entry.package ?? ''}|${entry.wasm}|${output}`;
	state.nativeModules.set(key, {
		package: entry.package,
		wasm: entry.wasm,
		native: output,
		source: relative(state.root, entry.source).split(sep).join('/'),
	});
	return output;
}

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
	body = body.replace(/\bimport\.meta\.url\b/g, 'globalThis.__null3dImportMetaUrl');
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

/** Replaces each vite-ignored dynamic import with the native module loader. */
function rewriteIgnoredImports(code: string): string {
	let out = '';
	let at = 0;
	for (;;) {
		const match = VITE_IGNORE.exec(code.slice(at));
		if (!match) break;
		const start = at + match.index;
		const open = start + 'import('.length;
		let depth = 0;
		let quote = '';
		let escaped = false;
		let end = -1;
		for (let i = start + 'import'.length; i < code.length; i++) {
			const ch = code[i] as string;
			if (quote) {
				if (escaped) escaped = false;
				else if (ch === '\\') escaped = true;
				else if (ch === quote) quote = '';
				continue;
			}
			if (ch === "'" || ch === '"' || ch === '`') {
				quote = ch;
				continue;
			}
			if (ch === '(') depth++;
			else if (ch === ')') {
				depth--;
				if (depth === 0) {
					end = i;
					break;
				}
			}
		}
		if (end < 0) break;
		const argument = code
			.slice(open, end)
			.replace(/\/\*\s*@vite-ignore\s*\*\//, '')
			.trim();
		out += code.slice(at, start);
		out += `__null3dLoadModule(${argument})`;
		at = end + 1;
	}
	out += code.slice(at);
	return out;
}

/**
 * Replaces each literal dynamic import with a static namespace import and a resolved promise.
 * A dynamic import that takes part in a static import cycle makes the classic-script build split a
 * chunk, and a classic script has no chunks. The module is part of the script either way.
 */
function inlineLiteralDynamicImports(code: string): { code: string; changed: boolean } {
	const edits: { start: number; end: number; spec: string }[] = [];
	const n = code.length;
	let i = 0;
	while (i < n) {
		const ch = code[i] as string;
		if (ch === '/' && code[i + 1] === '/') {
			i += 2;
			while (i < n && code[i] !== '\n') i++;
			continue;
		}
		if (ch === '/' && code[i + 1] === '*') {
			i += 2;
			while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++;
			i += 2;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === '`') {
			const quote = ch;
			i++;
			while (i < n) {
				if (code[i] === '\\') i += 2;
				else if (code[i] === quote) {
					i++;
					break;
				} else i++;
			}
			continue;
		}
		if (
			ch === 'i' &&
			code.startsWith('import', i) &&
			!/[A-Za-z0-9_$]/.test(code[i - 1] ?? '') &&
			!/[A-Za-z0-9_$]/.test(code[i + 6] ?? '') &&
			!/\btypeof\s*$/.test(code.slice(Math.max(0, i - 20), i))
		) {
			let j = i + 6;
			while (j < n && /\s/.test(code[j] ?? '')) j++;
			if (code[j] === '(') {
				j++;
				while (j < n && /\s/.test(code[j] ?? '')) j++;
				const quote = code[j];
				if (quote === "'" || quote === '"') {
					let k = j + 1;
					let spec = '';
					let closed = false;
					while (k < n) {
						const c = code[k] as string;
						if (c === '\\') {
							spec += code[k + 1] ?? '';
							k += 2;
						} else if (c === quote) {
							closed = true;
							k++;
							break;
						} else if (c === '\n') break;
						else {
							spec += c;
							k++;
						}
					}
					while (k < n && /\s/.test(code[k] ?? '')) k++;
					if (closed && code[k] === ')') {
						let after = k + 1;
						while (after < n && /\s/.test(code[after] ?? '')) after++;
						const access =
							code[after] === '.'
								? /^\.\s*([A-Za-z_$][\w$]*)/.exec(code.slice(after))?.[1]
								: undefined;
						if (access !== undefined && !['then', 'catch', 'finally'].includes(access)) {
							i = k + 1;
							continue;
						}
						edits.push({ start: i, end: k + 1, spec });
						i = k + 1;
						continue;
					}
				}
			}
		}
		i++;
	}
	if (edits.length === 0) return { code, changed: false };
	let out = '';
	let at = 0;
	for (const [index, edit] of edits.entries()) {
		out += code.slice(at, edit.start);
		out += `Promise.resolve(__null3d_dyn_${index})`;
		at = edit.end;
	}
	out += code.slice(at);
	const imports = edits
		.map((edit, index) => `import * as __null3d_dyn_${index} from ${JSON.stringify(edit.spec)};`)
		.join('\n');
	return { code: `${imports}\n${out}`, changed: true };
}

/** The browser APIs that the native platform lacks, as patterns and the name an error gives. */
const UNSUPPORTED_APIS: readonly [string, RegExp][] = [
	['document', /\bdocument\s*\./],
	['window', /\bwindow\s*\./],
	['localStorage', /\blocalStorage\b/],
	['sessionStorage', /\bsessionStorage\b/],
	['indexedDB', /\bindexedDB\b/],
	['OffscreenCanvas', /\bOffscreenCanvas\b/],
	['AudioContext', /\bAudioContext\b/],
	['AudioWorkletNode', /\bAudioWorkletNode\b/],
	['navigator.audioSession', /\bnavigator\s*\.\s*audioSession\b/],
	['navigator.serviceWorker', /\bnavigator\s*\.\s*serviceWorker\b/],
	['PerformanceObserver', /\bPerformanceObserver\b/],
	['MutationObserver', /\bMutationObserver\b/],
	['CSSStyleSheet', /\bCSSStyleSheet\b/],
];

/** Removes comments from module text, so a mention in a comment is not a use. */
function withoutComments(code: string): string {
	let out = '';
	let i = 0;
	const n = code.length;
	while (i < n) {
		const ch = code[i] as string;
		if (ch === '/' && code[i + 1] === '/') {
			i += 2;
			while (i < n && code[i] !== '\n') i++;
			continue;
		}
		if (ch === '/' && code[i + 1] === '*') {
			i += 2;
			while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
				if (code[i] === '\n') out += '\n';
				i++;
			}
			i += 2;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === '`') {
			const quote = ch;
			out += ch;
			i++;
			while (i < n) {
				const c = code[i] as string;
				out += c;
				if (c === '\\') {
					i++;
					if (i < n) out += code[i];
					i++;
				} else if (c === quote) {
					i++;
					break;
				} else i++;
			}
			continue;
		}
		out += ch;
		i++;
	}
	return out;
}

/** The unsupported browser API that `code` uses, if any. */
export function unsupportedApi(code: string): string | undefined {
	const text = withoutComments(code);
	for (const [name, pattern] of UNSUPPORTED_APIS) if (pattern.test(text)) return name;
	return undefined;
}

/**
 * Rewrites the addresses that a classic-loaded script names, such as the core glue's WebAssembly
 * file, into app assets before the script becomes a factory.
 */
function rewriteClassicAddresses(
	context: Rollup.PluginContext,
	state: NativeState,
	code: string,
	file: string,
): string {
	let out = '';
	let at = 0;
	let changed = false;
	for (const match of code.matchAll(NEW_URL)) {
		const address = match[2] ?? '';
		const target = resolve(dirname(file), address.split(/[?#]/)[0] ?? address);
		if (!existsSync(target)) continue;
		const choice = /\.wasm$/.test(target)
			? nativeModuleFor(state, target, state.options.modules ?? {})
			: undefined;
		const asset = choice
			? emitNativeModule(context, state, choice)
			: emitAsset(context, state, target);
		const replacement = `new URL(${JSON.stringify(asset)}, ${NATIVE_BASE_VAR})`;
		out += code.slice(at, match.index) + replacement;
		at = (match.index ?? 0) + match[0].length;
		changed = true;
	}
	return changed ? out + code.slice(at) : code;
}

/** How a module's native addresses are rewritten: for the sketch script, or for the helper script. */
type NativeMode = 'sketch' | 'worker';

/**
 * Turns a module's native `new URL` addresses and ignored imports into classic-script ones. The
 * sketch build records the workers and tasks its module graph names; the helper build resolves
 * the same addresses without adding entries to the helper script's registry.
 */
async function transformNativeCode(
	this: Rollup.PluginContext,
	state: NativeState,
	code: string,
	id: string,
	mode: NativeMode,
): Promise<{ code: string; changed: boolean }> {
	const file = id.split('?')[0] ?? id;
	const out = new MagicString(code);
	const consumed: [number, number][] = [];
	let changed = false;
	const overlaps = (start: number, end: number) => consumed.some(([a, b]) => start < b && end > a);

	NEW_URL.lastIndex = 0;
	for (const match of code.matchAll(NEW_URL)) {
		const start = match.index ?? 0;
		const end = start + match[0].length;
		if (overlaps(start, end)) continue;
		const address = match[2] ?? '';
		const before = code.slice(Math.max(0, start - 40), start);
		const isWorker = WORKER_BEFORE.test(before);
		const target = resolve(dirname(file), address.split(/[?#]/)[0] ?? address);
		if (!existsSync(target)) continue;
		const isScript = SCRIPT_FILE.test(address) && statSync(target).isFile();
		let replacement: string;
		if (isWorker) {
			const resolved = await this.resolve(address, id);
			if (!resolved || resolved.external) continue;
			const scriptId = resolved.id.split('?')[0] ?? resolved.id;
			const key = moduleKey(state.root, scriptId);
			if (mode === 'sketch') {
				state.workers.set(key, resolved.id);
				const refs = state.workerRefs.get(id) ?? [];
				refs.push({ key, id: resolved.id });
				state.workerRefs.set(id, refs);
			}
			replacement = `new URL(${JSON.stringify(
				`${state.workerScript}?worker=${encodeURIComponent(key)}`,
			)}, ${NATIVE_BASE_VAR})`;
		} else if (isScript && /(?:^|\/)dist\//.test(target)) {
			const text = rewriteClassicAddresses(this, state, readFileSync(target, 'utf8'), target);
			const wrapped = classicModuleFactory(text);
			const asset = `assets/${basename(target, extname(target))}-${contentHash(wrapped)}.js`;
			if (!state.emitted.has(target)) {
				state.emitted.set(target, asset);
				this.emitFile({ type: 'asset', fileName: asset, source: wrapped });
			}
			replacement = `new URL(${JSON.stringify(state.emitted.get(target) as string)}, ${NATIVE_BASE_VAR})`;
		} else if (isScript && /\.tsx?$/.test(address)) {
			const resolved = await this.resolve(address, id);
			if (!resolved || resolved.external) continue;
			const scriptId = resolved.id.split('?')[0] ?? resolved.id;
			const key = moduleKey(state.root, scriptId);
			if (mode === 'sketch') {
				state.tasks.set(key, scriptId);
				const refs = state.taskRefs.get(id) ?? [];
				refs.push({ key, id: scriptId });
				state.taskRefs.set(id, refs);
			}
			replacement = `new URL(${JSON.stringify(
				`${state.workerScript}?task=${encodeURIComponent(key)}`,
			)}, ${NATIVE_BASE_VAR})`;
		} else if (/\.wasm$/.test(target)) {
			const choice = nativeModuleFor(state, target, state.options.modules ?? {});
			const asset = choice ? emitNativeModule(this, state, choice) : emitAsset(this, state, target);
			replacement = `new URL(${JSON.stringify(asset)}, ${NATIVE_BASE_VAR})`;
		} else {
			const asset = emitAsset(this, state, target);
			replacement = `new URL(${JSON.stringify(asset)}, ${NATIVE_BASE_VAR})`;
		}
		out.overwrite(start, end, replacement);
		consumed.push([start, end]);
		changed = true;
	}

	for (const match of code.matchAll(/\bimport\.meta\.url\b/g)) {
		const start = match.index ?? 0;
		const end = start + match[0].length;
		if (overlaps(start, end)) continue;
		out.overwrite(start, end, NATIVE_BASE_VAR);
		consumed.push([start, end]);
		changed = true;
	}

	let text = changed ? out.toString() : code;
	if (VITE_IGNORE.test(text)) {
		text = rewriteIgnoredImports(text);
		changed = true;
	}
	const inlined = inlineLiteralDynamicImports(text);
	if (inlined.changed) {
		text = inlined.code;
		changed = true;
	}
	const owner = state.owner(file);
	const external = owner && resolve(owner.root) !== resolve(state.root) ? owner : undefined;
	// The engine's page code runs on the host's page side, where the shared host replaces the
	// browser's calls; the target reports what a project or another package uses itself.
	if (owner?.name !== '@null3d/engine' && SCRIPT_FILE.test(file) && !file.startsWith('\0')) {
		const api = unsupportedApi(text);
		if (api) {
			const list = state.apiProblems.get(id) ?? [];
			list.push({ api, module: file, package: external?.name });
			state.apiProblems.set(id, list);
		}
	}
	return { code: text, changed };
}

/** Turns a module's native `new URL` addresses and ignored imports into classic-script ones. */
export async function transformNativeModule(
	this: Rollup.PluginContext,
	state: NativeState,
	code: string,
	id: string,
): Promise<{ code: string; map: null } | undefined> {
	const result = await transformNativeCode.call(this, state, code, id, 'sketch');
	return result.changed ? { code: result.code, map: null } : undefined;
}

/** The transform of a module in the helper script's build: native addresses and ignored imports. */
async function transformWorkerModule(
	this: Rollup.PluginContext,
	state: NativeState,
	code: string,
	id: string,
): Promise<{ code: string; map: null } | undefined> {
	const result = await transformNativeCode.call(this, state, code, id, 'worker');
	return result.changed ? { code: result.code, map: null } : undefined;
}

/** The error for the unsupported browser APIs that the given modules use, when there are any. */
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

/** The plugin that the helper script's Vite build uses. */
function nativeWorkerPlugin(state: NativeState): Plugin {
	const virtual = '\0null3d-native-worker-entry';
	const virtualPath = join(state.root, '__null3d_native_worker_entry__.js');
	const entries = [...state.workers];
	const tasks = [...state.tasks];
	const taskBase = `${state.assetBase}${state.workerScript}?task=`;
	const lines: string[] = [];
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
	return {
		name: 'null3d:native-worker',
		enforce: 'pre',
		resolveId: {
			filter: { id: /__null3d_native_worker_entry__\.js$/ },
			handler: (id) => (id === virtualPath ? virtual : undefined),
		},
		load: {
			filter: { id: /^\0null3d-native-worker-entry$/ },
			handler: (id) => (id === virtual ? source : undefined),
		},
		async transform(code, id) {
			if (id.startsWith('\0')) return undefined;
			const result = await transformWorkerModule.call(this, state, code, id);
			const problems = state.apiProblems.get(id);
			if (problems && problems.length > 0) {
				const error = apiProblemsError(state, problems);
				if (error) throw error;
			}
			return result;
		},
		renderChunk(code, chunk) {
			if (!chunk.isEntry) return null;
			return {
				code: `${nativeHelpers(baseUrlExpression(state.assetBase, state.workerScript))}\n${code}`,
				map: null,
			};
		},
	};
}

/** The active worker or task modules, restricted to the module ids the final chunk holds. */
function activeRefs(
	refs: Map<string, WorkerRef[]>,
	moduleIds: readonly string[],
): Map<string, string> {
	const active = new Map<string, string>();
	const included = new Set(moduleIds);
	for (const [id, list] of refs) {
		if (!included.has(id)) continue;
		for (const ref of list) active.set(ref.key, ref.id);
	}
	return active;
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
			if (name !== NATIVE_MANIFEST && !name.endsWith('.map')) found.push(name);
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
	return {
		options,
		root: root ?? process.cwd(),
		assetBase,
		sketchScript: NATIVE_SKETCH_SCRIPT,
		workerScript: NATIVE_WORKER_SCRIPT,
		name: options.name ?? 'Null3dSketch',
		packages: null3dPackages(),
		owner: packageOwners(),
		workerRefs: new Map(),
		taskRefs: new Map(),
		workers: new Map(),
		tasks: new Map(),
		emitted: new Map(),
		nativeModules: new Map(),
		apiProblems: new Map(),
		activeModules: [],
		tableFiles: [],
	};
}

/** Resets the state of one build, so a watch rebuild starts fresh. */
export function resetNativeBuild(state: NativeState): void {
	state.workerRefs.clear();
	state.taskRefs.clear();
	state.workers.clear();
	state.tasks.clear();
	state.emitted.clear();
	state.nativeModules.clear();
	state.apiProblems.clear();
	state.activeModules = [];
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
	const activeWorkers = activeRefs(state.workerRefs, state.activeModules);
	const activeTasks = activeRefs(state.taskRefs, state.activeModules);
	state.workers.clear();
	state.tasks.clear();
	for (const [key, id] of activeWorkers) {
		const owner = state.packages(id.split('?')[0] ?? id);
		if (
			owner?.name === '@null3d/engine' &&
			!/\/workers\/(?:gltf|panorama|task)-worker\.[cm]?[jt]sx?$/.test(id)
		)
			continue;
		state.workers.set(key, id);
	}
	for (const [key, id] of activeTasks) state.tasks.set(key, id);
	const problems = [...state.apiProblems.entries()]
		.filter(([id]) => state.activeModules.includes(id))
		.flatMap(([, list]) => list);
	const error = apiProblemsError(state, problems);
	if (error) throw error;
	const virtualPath = join(state.root, '__null3d_native_worker_entry__.js');
	if (state.workers.size > 0 || state.tasks.size > 0) {
		await viteBuild({
			root: state.root,
			configFile: false,
			logLevel: config.logLevel === 'silent' ? 'silent' : 'warn',
			resolve: {
				conditions: state.resolveConditions as string[] | undefined,
				dedupe: state.resolveDedupe as string[] | undefined,
			},
			define: state.define,
			plugins: [nativeWorkerPlugin(state)],
			build: {
				outDir,
				emptyOutDir: false,
				minify: false,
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
