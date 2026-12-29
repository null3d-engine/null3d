// A persistent cache of compiled shaders, so a project builds its shaders once. A custom material
// builds into every variant of the standard material, which can take a minute or more. Without the
// cache every `vite build` and `vite dev` compiles the same WGSL again from nothing. The plugin
// keeps each result in `node_modules/.cache/null3d-shaders`, as the asset tool keeps its own
// results in `node_modules/.cache/null3d-assets`. A cache entry is keyed by everything that decides the
// output: the WGSL, the path it came from, the project's shared modules that it reaches, the
// variant spec that the compiler is given, and the compiler's version. The version is the engine's
// version with the shader build's own stamp, so an engine or compiler upgrade misses every entry.
// A changed source, module, spec or compiler therefore misses, and the plugin never serves a wrong
// shader. Set `NULL3D_NO_CACHE=1`, or run Vite with `--force`, to ignore the cache.
//
// A game project's cache is not one of the repository's own build caches: it lives in the project,
// not under `~/.cache/null3d`, and a project that installs this package cannot load repository
// tooling. So this module repeats the three rules that one module keeps for the repository's caches
// in `tools/lib/build-cache.ts` (D-177): a write is atomic, any change to an input misses, and there
// is one documented opt-out. The `hashOf` and `writeFileAtomic` helpers below mirror that module's,
// and the opt-out names match its list. It takes no build lock: each entry is one atomic file, and
// the compiler pool runs several compiles at once, so a lock would only serialize them. Its rules
// for game developers are in docs/getting-started/install.md.
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	utimesSync,
	writeFileSync,
} from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { COMPILER_STAMP_FILE, readCompilerStamp } from './compiler-stamp.ts';
import {
	type CompileResult,
	type EffectResult,
	type MaterialResult,
	type MaterialSource,
	type ModuleSource,
	type ModulesResult,
	SHADER_COMPILER_URL,
	type ShaderCompiler,
	type ShaderSource,
	type SkyLayerResult,
} from './shader-compiler.ts';

/** The cache's folder in a project, beside the asset tool's cache. */
export const SHADER_CACHE_FOLDER = 'null3d-shaders';

/** The canonical opt-out, the same name that turns off the repository's own build caches. */
export const NO_CACHE = 'NULL3D_NO_CACHE';

/** A second name that turns the cache off, as `NO_CACHE` does. */
export const NO_SHADER_CACHE = 'NULL3D_NO_SHADER_CACHE';

/** Every name that turns the cache off, as `tools/lib/build-cache.ts` lists them. */
const NO_CACHE_NAMES = [NO_CACHE, 'NULL3D_NO_BUILD_CACHE', NO_SHADER_CACHE];

/**
 * The shape of a cache entry. Bump it when the records of a compiled shader change, so an older
 * entry is never read with new meaning.
 */
const FORMAT = 1;

/** What a project's cache may hold. The entries that no build used for the longest time go first. */
const MOST_CACHE_BYTES = 4 * 2 ** 30;

/** How much the cache may grow in one run between two checks of its size. */
const CHECK_EVERY_BYTES = 256 * 2 ** 20;

/** The name of an entry, or of one that a stopped process left half written. */
const ENTRY = /^[0-9a-f]{64}\.json(\.\d+\.partial)?$/;

/** How long a half-written entry stays before a check takes it for a stopped process's. */
const PARTIAL_MS = 60 * 60 * 1000;

/** The folder of the compiled shaders' cache in a project. */
export function shaderCacheFolder(root: string): string {
	return join(root, 'node_modules/.cache', SHADER_CACHE_FOLDER);
}

/** True when the environment asks the build to ignore the cache. */
export function shaderCacheOff(): boolean {
	return NO_CACHE_NAMES.some((name) => process.env[name] === '1');
}

/** A SHA-256 of the given values, in order, as `tools/lib/build-cache.ts`'s `hashOf` does. */
function hashOf(...inputs: readonly (string | Buffer)[]): string {
	const hash = createHash('sha256');
	for (const input of inputs) {
		hash.update(input);
		hash.update('\0');
	}
	return hash.digest('hex');
}

/** The version of the installed engine, or `unknown` when the project does not install it. */
export function engineVersion(root: string): string {
	try {
		const manifest = createRequire(join(root, 'package.json')).resolve(
			'@null3d/engine/package.json',
		);
		const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown };
		return typeof version === 'string' && version !== '' ? version : 'unknown';
	} catch {
		return 'unknown';
	}
}

/** The record that the build writes beside the compiler, naming the inputs of a project's compile. */
const COMPILER_STAMP_URL = new URL(`../dist/${COMPILER_STAMP_FILE}`, import.meta.url);

/**
 * The shader build's own stamp: the inputs that a project's compile may read, which the build
 * records beside the compiler. A build that wrote no record is named by the compiler's own bytes,
 * which change with every shader source and so compile every entry again.
 */
let stamp: string | undefined;
function shaderBuildStamp(): string {
	if (stamp === undefined) {
		stamp = readCompilerStamp(COMPILER_STAMP_URL);
		if (stamp === undefined) {
			try {
				stamp = hashOf(readFileSync(SHADER_COMPILER_URL));
			} catch {
				stamp = 'missing';
			}
		}
	}
	return stamp;
}

/**
 * The version that keys the cache: the engine's, with the shader build's own stamp. Both change
 * when the engine or the inputs of a project's compile change, so neither serves an old shader
 * after an upgrade or a change that could affect it.
 */
export function shaderCompilerVersion(root: string): string {
	return `${engineVersion(root)}:${shaderBuildStamp()}`;
}

/** What a cache reads and writes: a compile's result, and its own record of whether it compiled. */
function isResult(value: unknown): boolean {
	return (
		typeof value === 'object' &&
		value !== null &&
		typeof (value as { ok?: unknown }).ok === 'boolean'
	);
}

/** The cached result of a key, or undefined when the cache holds none the plugin can trust. */
function readCached(file: string): unknown {
	if (!existsSync(file)) return undefined;
	try {
		const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
		if (!isResult(value)) return undefined;
		// The time of the last use, by which the cache keeps an entry or lets it go.
		const now = new Date();
		try {
			utimesSync(file, now, now);
		} catch {
			// A read-only cache still serves its entries.
		}
		return value;
	} catch {
		// An entry that does not parse is one this build wrote while it stopped, or one from
		// another cache format. Compile again; never fail the build over a cache.
		return undefined;
	}
}

/**
 * Writes an entry in one step, as `tools/lib/build-cache.ts`'s `writeFileAtomic` does, so a reader
 * sees the whole old entry or the whole new one. A cache that cannot be written is not a failure:
 * the compile's result still stands. Gives the bytes that it wrote.
 */
function writeCached(file: string, result: unknown): number {
	try {
		const text = JSON.stringify(result);
		mkdirSync(dirname(file), { recursive: true });
		const partial = `${file}.${process.pid}.partial`;
		writeFileSync(partial, text);
		renameSync(partial, file);
		return text.length;
	} catch {
		// A read-only folder, a full disk: the build carries on without the cache.
		return 0;
	}
}

/**
 * Removes the least recently used entries of the cache in `folder` until it holds at most `most`
 * bytes. It keeps the entries that `keep` names, such as those that this process uses, and leaves
 * every file alone whose name is not an entry's.
 */
export async function pruneShaderCache(
	folder: string,
	most: number,
	keep: (name: string) => boolean = () => false,
): Promise<void> {
	const names = await readdir(folder).catch(() => []);
	const entries = await Promise.all(
		names
			.filter((name) => ENTRY.test(name))
			.map(async (name) => {
				const file = join(folder, name);
				const info = await stat(file).catch(() => undefined);
				return { name, file, bytes: info?.size ?? 0, used: info?.mtimeMs ?? 0 };
			}),
	);
	entries.sort((a, b) => a.used - b.used);
	let bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
	for (const entry of entries) {
		const partial = entry.name.endsWith('.partial');
		const stale = partial && entry.used < Date.now() - PARTIAL_MS;
		if (!stale && (bytes <= most || partial || keep(entry.name))) continue;
		await rm(entry.file, { force: true }).catch(() => undefined);
		bytes -= entry.bytes;
	}
}

/** The options of a cache. */
export interface ShaderCacheOptions {
	/** The version stamp; the default is `shaderCompilerVersion(root)`. */
	version?: string;
	/** True to compile every request, ignoring the cache. */
	disabled?: () => boolean;
	/** The most bytes that the project's cache keeps. */
	mostBytes?: number;
	/** True for a cache that a tool reads or fills itself, which says nothing of its compiles. */
	quiet?: boolean;
}

/**
 * Compiles through another compiler, and keeps each result in a project's cache. A request whose
 * key the cache holds gives the stored result and never touches the inner compiler, so no compiler
 * worker starts. Two requests with one key compile once, however they arrive. Its fields are
 * declared here rather than in the constructor's parameters: the command-line tool imports this
 * package's source while Node runs it, and Node strips types from that source without transforming
 * a parameter property.
 */
export class ShaderCache implements ShaderCompiler {
	/** Requests that are compiling now, by key, so a second one waits for the first. */
	private readonly running = new Map<string, Promise<unknown>>();
	/** The project's folder, as a getter, so a build that moves it reads the new one. */
	private readonly root: () => string;
	private readonly inner: ShaderCompiler;
	private readonly options: ShaderCacheOptions;
	private stamp: string | undefined;
	/** The entries that this process read or wrote, which its checks of the cache's size keep. */
	private readonly used = new Set<string>();
	/** The bytes that may still go into the cache before the next check of its size. */
	private untilCheck = 0;
	/** The check of the cache's size that runs now. */
	private checking: Promise<void> | undefined;
	/** True once this build has said that it compiles shaders, so it says it once. */
	private announced = false;

	constructor(root: () => string, inner: ShaderCompiler, options: ShaderCacheOptions = {}) {
		this.root = root;
		this.inner = inner;
		this.options = options;
	}

	shader(shader: ShaderSource): Promise<CompileResult> {
		return this.run('shader', shader, () => this.inner.shader(shader));
	}

	material(material: MaterialSource): Promise<MaterialResult> {
		return this.run('material', material, () => this.inner.material(material));
	}

	effect(effect: MaterialSource): Promise<EffectResult> {
		return this.run('effect', effect, () => this.inner.effect(effect));
	}

	skyLayer(layer: MaterialSource): Promise<SkyLayerResult> {
		return this.run('skyLayer', layer, () => this.inner.skyLayer(layer));
	}

	modules(modules: readonly ModuleSource[]): Promise<ModulesResult> {
		return this.run('modules', modules, () => this.inner.modules(modules));
	}

	/**
	 * The key of a request: the cache format, the compiler's version, the kind of compile and the
	 * request itself, hashed as the repository's build caches hash their inputs.
	 */
	private key(kind: string, request: unknown): string {
		this.stamp ??= this.options.version ?? shaderCompilerVersion(this.root());
		return hashOf(String(FORMAT), this.stamp, kind, JSON.stringify(request));
	}

	/**
	 * Says once per build that the shaders are compiled, so the pause before the first result does
	 * not look like a hang, and names the cache that later builds read instead.
	 */
	private announceCompile(request: unknown): void {
		if (this.announced || this.options.quiet) return;
		this.announced = true;
		const path = (request as { path?: unknown }).path;
		const what = typeof path === 'string' ? path : 'this project';
		console.log(
			`null3D: compiling the shaders of ${what}. A custom material builds into every variant of the standard material, so a first compile can take a minute or more, and a page that needs the shader waits for it. The results are kept in ${shaderCacheFolder(this.root())}, so later builds compile only what changed.`,
		);
	}

	/** Notes that `bytes` went into the cache in `folder`, and checks its size when it grew enough. */
	private wrote(folder: string, bytes: number): void {
		this.untilCheck -= bytes;
		if (bytes === 0 || this.untilCheck > 0 || this.checking) return;
		this.untilCheck = CHECK_EVERY_BYTES;
		const most = this.options.mostBytes ?? MOST_CACHE_BYTES;
		this.checking = pruneShaderCache(folder, most, (name) => this.used.has(name)).finally(() => {
			this.checking = undefined;
		});
	}

	/** Resolves once no check of the cache's size runs. */
	async settled(): Promise<void> {
		await this.checking;
	}

	private async run<T>(kind: string, request: unknown, compile: () => Promise<T>): Promise<T> {
		if (this.options.disabled?.()) return compile();
		const key = this.key(kind, request);
		const file = join(shaderCacheFolder(this.root()), `${key}.json`);
		this.used.add(`${key}.json`);
		const cached = readCached(file);
		if (cached !== undefined) return cached as T;
		this.announceCompile(request);
		const pending = this.running.get(key);
		if (pending) return pending as Promise<T>;
		const work = (async () => {
			const result = await compile();
			this.wrote(dirname(file), writeCached(file, result));
			return result;
		})();
		this.running.set(key, work);
		try {
			return await work;
		} finally {
			this.running.delete(key);
		}
	}
}
