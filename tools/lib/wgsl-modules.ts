// The repository's own modules that hold WGSL: the `.wgsl` files and the scripts with tagged WGSL.
// The plugin's packing test compiles those of the test pages, the fixtures and the demos, and CI
// keys that test's pass on their contents, so a change that touches no shader passes it again.
//
// The dev server compiles a page's WGSL when the page first imports it, the add-on packages' as well
// as the sketches'. A custom material builds into every variant of the standard material, so a
// browser job that compiled the add-ons' materials itself spent minutes before the first page of
// them could start, past that page's limit. So CI's sketch-shaders jobs compile every module that
// the test pages serve into the plugin's cache, each a share of the compiles, with the requests
// that the dev server makes, and the jobs that serve the pages start with the joined cache. The
// packing test asks for the same compiles, so its job reads them there too. So does the fresh
// project's test, for the packages' own WGSL and for the demos that its website builds (tests/fresh-project.ts).
//   bun tools/lib/wgsl-modules.ts                  print `hash=<sha-256>` of the packing test's modules
//   bun tools/lib/wgsl-modules.ts --served         print the cache key's parts for the served modules
//   bun tools/lib/wgsl-modules.ts --compile [k/n]  compile the served WGSL, or share k of n of it
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { CompilerPool } from '../../packages/vite-plugin/src/compile-pool';
import {
	SHADER_CACHE_FOLDER,
	ShaderCache,
	shaderCacheFolder,
	shaderCompilerVersion,
} from '../../packages/vite-plugin/src/shader-cache';
import type { ShaderCompiler } from '../../packages/vite-plugin/src/shader-compiler';
import {
	compileLiteral,
	compileWgslFile,
	findTaggedWgsl,
	type ShaderOrError,
	WGSL_TAG,
} from '../../packages/vite-plugin/src/wgsl';
import { hashFiles, hashOf } from './build-cache';
import { parsePartSpec } from './part-share';
import { filesBelow } from './walk';

/** The folders whose modules hold the repository's own WGSL: the test sketches and the demos. */
const WGSL_FOLDERS = ['tests/pages', 'tests/fixtures', 'examples'];

/**
 * The folders whose modules the test pages load from the dev server: the packing test's, the
 * benchmark pages', and the packages', whose add-ons hold the heaviest materials.
 */
const SERVED_FOLDERS = [...WGSL_FOLDERS, 'bench/pages', 'packages'];

/** Folders below those that no page loads its WGSL from: built copies and generated modules. */
const NOT_SERVED = ['dist', 'generated'];

/** A test of the repository's own, which no page loads. */
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

/**
 * Every module of `folders` with WGSL, as the plugin compiles it: scripts and `.wgsl` files, as
 * paths from `root`, in order. Test files are left out.
 */
function modulesBelow(root: string, folders: readonly string[]): string[] {
	const files: string[] = [];
	for (const folder of folders)
		for (const file of filesBelow(join(root, folder), NOT_SERVED)) {
			const path = join(folder, file);
			if (TEST_FILE.test(path)) continue;
			if (
				path.endsWith('.wgsl') ||
				(/\.[cm]?[jt]sx?$/.test(path) && WGSL_TAG.test(readFileSync(join(root, path), 'utf8')))
			)
				files.push(path);
		}
	return files.sort();
}

/** The packing test's modules: those of the test pages, the fixtures and the demos. */
export function wgslModules(root: string): string[] {
	return modulesBelow(root, WGSL_FOLDERS);
}

/** Every module whose WGSL the dev server compiles for the test pages, or those of `folders`. */
export function servedWgslModules(
	root: string,
	folders: readonly string[] = SERVED_FOLDERS,
): string[] {
	return modulesBelow(root, folders);
}

/**
 * The items of part `k` of `n`, from a share written `k/n`: every n-th item from the k-th, so the
 * parts split the items evenly by count. Without a share, every item.
 */
function evenShare<T>(items: readonly T[], share?: string): T[] {
	if (!share) return [...items];
	const { index, count } = parsePartSpec(share);
	return items.filter((_, i) => i % count === index - 1);
}

/**
 * The two parts of the served modules' cache key: the compiler's version, which every entry's own
 * key holds, so a cache of another compiler serves nothing; and the modules' contents.
 */
export function servedKey(root: string): { compiler: string; modules: string } {
	return {
		compiler: hashOf(shaderCompilerVersion(root)).slice(0, 16),
		modules: hashFiles(root, servedWgslModules(root)).slice(0, 16),
	};
}

/** One compile of the served WGSL: a `.wgsl` file, or one tagged literal of a script. */
type Compile = (compiler: ShaderCompiler) => Promise<ShaderOrError>;

/**
 * The compiles of the module at `path` from `root`, with the requests that the plugin makes of a
 * build: the module's path from the root names it, as the plugin names it. Every reader of the cache
 * that CI's sketch-shaders job fills compiles through these, so its requests find the entries.
 */
export function moduleCompiles(root: string, path: string): Compile[] {
	const file = join(root, path);
	const code = readFileSync(file, 'utf8');
	if (path.endsWith('.wgsl')) return [(compiler) => compileWgslFile(path, file, code, compiler)];
	return findTaggedWgsl(code, file).map(
		(literal) => (compiler) => compileLiteral(literal, code, file, path, compiler),
	);
}

/**
 * Every compile of the served modules, or of those of `folders`. A material's compile takes about
 * the same time wherever it is, so a share of the compiles by count is a fair share of the time.
 */
export const servedCompiles = (root: string, folders?: readonly string[]): Compile[] =>
	servedWgslModules(root, folders).flatMap((path) => moduleCompiles(root, path));

/**
 * Compiles the served WGSL, or a share of its compiles, into the plugin's cache, so that a page's
 * first import of a module reads the cache. Entries that the cache held before serve the compiles
 * that they match, and the rest are removed, so a cache that CI keeps from run to run holds only
 * the current entries. Returns the count of compiles and the time taken.
 */
export async function compileServed(
	root: string,
	share?: string,
	workers = availableParallelism(),
): Promise<{ compiles: number; ms: number }> {
	const start = performance.now();
	const folder = shaderCacheFolder(root);
	// The earlier entries move to a folder of their own, which an inner cache reads under the same
	// compiler version, and the outer cache writes each current entry back.
	const earlier = join(root, 'node_modules/.cache', `${SHADER_CACHE_FOLDER}-earlier`);
	rmSync(earlier, { recursive: true, force: true });
	if (existsSync(folder)) {
		mkdirSync(join(earlier, 'node_modules/.cache'), { recursive: true });
		renameSync(folder, join(earlier, 'node_modules/.cache', SHADER_CACHE_FOLDER));
	}
	const version = shaderCompilerVersion(root);
	const pool = new CompilerPool(workers);
	const compiler = new ShaderCache(() => root, new ShaderCache(() => earlier, pool, { version }), {
		version,
	});
	const compiles = evenShare(servedCompiles(root), share);
	try {
		await Promise.all(compiles.map((compile) => compile(compiler)));
	} finally {
		await pool.close();
		rmSync(earlier, { recursive: true, force: true });
	}
	return { compiles: compiles.length, ms: performance.now() - start };
}

/** Where {@link copyCompiles} writes, and the names that it gives the modules there. */
export interface CompileCopy {
	/** The folder of the project whose cache takes the entries. */
	readonly project: string;
	/** The version that the project's plugin keys its cache with. */
	readonly version: string;
	/** The project's path of the module at a path from the repository's root. */
	readonly path: (path: string) => string;
}

/**
 * Copies the compiled WGSL of `folders` from this checkout's cache into another project's, for a
 * project that builds a copy of those folders at another place. A module's path from the project's
 * root is in its entry's name, so the project would otherwise compile each one again.
 *
 * The compiler reads the path only to name a file in an error or a warning, so a copy takes a
 * result alone that holds neither. Every other one, and one that this checkout's cache lacks, stays
 * for the project's own build to compile. The caller answers for the version: both projects must
 * run the same compiler. Returns the counts of results copied and left.
 */
export async function copyCompiles(
	root: string,
	folders: readonly string[],
	{ project, version, path }: CompileCopy,
): Promise<{ copied: number; left: number }> {
	const counts = { copied: 0, left: 0 };
	/** The inner compiler of a cache that only reads: a request that the cache lacks fails. */
	const lacks = () => Promise.reject(new Error('the cache holds no such entry'));
	const held = new ShaderCache(
		() => root,
		{ shader: lacks, material: lacks, effect: lacks, skyLayer: lacks, modules: lacks },
		{ quiet: true },
	);
	/** The result that the next write stores. The compiles run one at a time, so one place is enough. */
	let result: unknown;
	const stored = async () => result as never;
	const into = new ShaderCache(
		() => project,
		{ shader: stored, material: stored, effect: stored, skyLayer: stored, modules: lacks },
		{ version, quiet: true },
	);
	/** Reads one kind's result here, and writes it there under the module's name in the project. */
	const moved =
		<Request extends { readonly path: string }, Result extends { readonly ok: boolean }>(
			read: (request: Request) => Promise<Result>,
			write: (request: Request) => Promise<Result>,
		) =>
		async (request: Request): Promise<Result> => {
			const found = await read(request);
			const { warnings } = found as { warnings?: readonly unknown[] };
			if (found.ok && warnings?.length === 0) {
				result = found;
				await write({ ...request, path: path(request.path) });
				counts.copied++;
			} else counts.left++;
			return found;
		};
	const copier: ShaderCompiler = {
		shader: moved(
			(request) => held.shader(request),
			(request) => into.shader(request),
		),
		material: moved(
			(request) => held.material(request),
			(request) => into.material(request),
		),
		effect: moved(
			(request) => held.effect(request),
			(request) => into.effect(request),
		),
		skyLayer: moved(
			(request) => held.skyLayer(request),
			(request) => into.skyLayer(request),
		),
		// A result about shared modules names each of them by its path, so none is copied.
		modules: lacks,
	};
	// One at a time: a material's result is megabytes, and the whole set would fill the memory.
	for (const compile of servedCompiles(root, folders))
		await compile(copier).catch(() => counts.left++);
	await into.settled();
	return counts;
}

if (import.meta.main) {
	const root = join(import.meta.dirname, '../..');
	const [arg, share] = process.argv.slice(2);
	if (arg === '--served') {
		const { compiler, modules } = servedKey(root);
		console.log(`compiler=${compiler}\nmodules=${modules}`);
	} else if (arg === '--compile') {
		const { compiles, ms } = await compileServed(root, share);
		console.log(`ran ${compiles} compiles of the served WGSL in ${(ms / 1000).toFixed(1)} s`);
	} else console.log(`hash=${hashFiles(root, wgslModules(root))}`);
}
