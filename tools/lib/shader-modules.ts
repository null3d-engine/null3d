// Builds the shader modules when they are missing or out of date. Git does not keep them, so every
// command that reads them calls this first: the build, the type check and the unit tests through
// `bun tools/shaders.ts`, and the Vite and Playwright configs directly. Playwright loads this file
// as a CommonJS module, so it takes the repository's root from its caller.
//
// The record holds a hash of the inputs, which are the shader crate and the crates it depends on
// (sources, manifest and WGSL) and the workspace's Cargo files, and a hash of the modules the build
// wrote. The lock enters that hash as its entries for the crate's dependency closure, so an entry
// that no shader dependency reaches cannot change the key. A check only reads and hashes files, so
// it costs far less than the build. A lock file makes processes that start together, such as
// Playwright's web servers, run one build between them.
//
// The shared cache's folders are told apart by the bytes of the compiled shader build program and
// the shader sources that the build reads, not by a hash of the compiler's sources. A compiler
// source change that leaves the program identical, such as a comment, writes the same modules, so
// the set is reused; a change that alters the program or a shader gives another folder. The
// program of these sources is kept beside the entries it wrote, so a tree whose sources were built
// before reads its bytes without a compile.
//
// The build itself keeps each entry's compiled output in a per-entry cache, keyed by the entry's
// source, its manifest table and the library modules it imports. A change to one shader compiles
// only that shader, and a change to a library module compiles only the entries that import it. The
// cache is shared by every checkout and reused across a change of any WGSL file.
//
// The folders of that cache are told apart by the bytes of the compiled shader build program, not by
// a hash of the compiler's sources. A source change that leaves the program identical, such as a
// comment or a crate test, cannot change any generated shader, so every entry is reused; a change
// that alters the program reads a folder of its own, so no entry is read with a new meaning. The
// program holds no path of the checkout that built it, because two checkouts of one compiler would
// then have different bytes and neither would reuse the other's entries; its default root is the
// working directory, and every tool names the root. Each entry keeps its own key and its
// dependencies' hashes, so those checks still decide one entry; the key reads a source without its
// comments and without the white space between tokens, so an edit that leaves every token in place
// reuses the entry.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
	COMPILER_STAMP_FILE,
	readCompilerStamp,
} from '../../packages/vite-plugin/src/compiler-stamp';
import { copyInPlace, linkInPlace } from './atomic-files';
import {
	acquireLock,
	cacheDir,
	cacheOff,
	cacheRoot,
	cargoTargetBase,
	copyFolderAtomic,
	filesIn,
	hashFiles,
	hashOf,
	liveLockHolder,
	pruneCacheLocked,
	runCargo,
	touchCacheEntry,
	writeFileAtomic,
} from './build-cache';
import { refuseInQuietWindow } from './quiet-window';

/** The folder that the shader build writes the web's modules into. */
export const MODULE_DIR = 'packages/engine/src/generated';
/** The crate whose `shader-build` command writes the modules. */
const SHADER_CRATE = 'crates/null3d-shaders';
/** The folder of the entry shaders and the library modules, which decide one entry each. */
const SHADER_FOLDER = `${SHADER_CRATE}/wgsl`;
/** The manifest, whose tables decide one entry each. */
const MANIFEST = `${SHADER_CRATE}/shaders.toml`;
/** The workspace's lock file, whose entries for the crate's closure decide how Cargo builds it. */
const LOCK = 'Cargo.lock';
/** Workspace files that change how Cargo builds the command. */
const WORKSPACE_FILES = ['Cargo.toml', LOCK, 'rust-toolchain.toml'];
/**
 * The stand-in for the release version when a shader build's key reads it. A release rewrites the
 * version in the workspace manifest and the lock's workspace entries, and no shader compiles
 * differently because of it, so the shader cache keys must not change with it.
 */
const RELEASE_VERSION_STAND_IN = '0.0.0';

/** A workspace manifest's text with the release version replaced by the stand-in. */
function withoutWorkspaceVersion(text: string): string {
	let section = '';
	return text
		.split('\n')
		.map((line) => {
			const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
			if (header !== null) section = header[1] ?? '';
			return section === 'workspace.package' && /^\s*version\s*=/.test(line)
				? line.replace(/"[^"]*"/, `"${RELEASE_VERSION_STAND_IN}"`)
				: line;
		})
		.join('\n');
}

/** A lock entry's text with its package version replaced by the stand-in. */
function withoutPackageVersion(text: string): string {
	return text.replace(/^version = "[^"]*"/m, `version = "${RELEASE_VERSION_STAND_IN}"`);
}

/** Crate folders that hold no input of the command. */
const SKIPPED_FOLDERS = new Set(['tests', 'benches', 'examples', 'target']);
/** The record of the inputs and modules of the last build. Cleaning `target` forces a new build. */
export const RECORD = 'target/shader-modules.json';

/** A set of shader modules that a checkout holds, in a folder and with a record of its own. */
export interface ShaderSet {
	/** What the set is for, as messages name it. */
	readonly name: string;
	/** The folder of the modules, relative to the checkout. */
	readonly dir: string;
	/** The record of the inputs and modules of the set's last build, relative to the checkout. */
	readonly record: string;
	/** The GPU paths that the set leaves out, as its keys name them: nothing for the whole set. */
	readonly narrowed: string;
	/** The arguments that the shader build program takes for this set. */
	readonly args: readonly string[];
	/** The CI artifact that carries the set from the build job. */
	readonly artifact: string;
}

/**
 * The web's set, which pages, tests and the published packages read: the builds of both GPU paths.
 */
export const WEB_SHADERS: ShaderSet = {
	name: 'the web',
	dir: MODULE_DIR,
	record: RECORD,
	narrowed: '',
	args: [],
	artifact: 'page-wasm',
};

/** The folder of the app's set. */
const APP_MODULE_DIR = 'target/app-shaders';

/**
 * The set that a native app is built from: the WebGPU builds alone, because an app has no WebGL2.
 * Its folder is not the web's, so neither can take the other's place, and a checkout may hold both.
 * The two share the per-entry cache, so each takes what the other compiled for WebGPU.
 */
export const APP_SHADERS: ShaderSet = {
	name: 'an app',
	dir: APP_MODULE_DIR,
	record: 'target/app-shaders.json',
	narrowed: 'webgpu',
	args: ['--webgpu-only', APP_MODULE_DIR],
	artifact: 'app-shaders',
};

/** An import of one of the engine's shader modules, from a file at any depth of its source. */
const SHADER_IMPORT = /^(?:\.\.?\/)+generated\/(shader[a-z0-9-]*)$/;

/**
 * Vite's alias that gives the engine's source the modules of `set` in place of the ones in its own
 * folder.
 */
export function shaderSetAlias(
	root: string,
	set: ShaderSet,
): { find: RegExp; replacement: string } {
	return { find: SHADER_IMPORT, replacement: `${join(root, set.dir)}/$1` };
}
/**
 * The folder that holds the modules of a build, keyed by the hash of its inputs, shared by every
 * checkout on the machine. A checkout whose inputs match a folder there takes its modules instead of
 * building them, which a fresh worktree needs. It is the `shader-modules` cache under the build
 * cache's one root; `NULL3D_SHADER_CACHE` names this folder alone, as before. The folder is read from
 * the environment on each call, so a caller that moves the cache root moves this cache too.
 */
export const modulesCacheDir = (): string =>
	cacheDir('shader-modules', process.env.NULL3D_SHADER_CACHE);
/**
 * The folder of the per-entry shader cache, shared by every checkout on the machine, read from the
 * environment on each call. It holds each entry's compiled output under a folder that names the
 * program which wrote it, so a change to one shader compiles only that shader and a change to a
 * library module compiles only the entries that import it. It is the `shader-cache` folder under
 * the build cache's one root.
 */
export const entryCacheDir = (): string => cacheDir('shader-cache');
interface ModuleRecord {
	inputs: string;
	modules: string;
	/** The folder of the shared cache that this set came from, by its name. */
	set?: string;
	/** The module files of the set, so a run that must not build can name the files it lacks. */
	names?: readonly string[];
	/** The hash of each module file's name, size and time of change, as `moduleStats` gives it. */
	stats?: string;
}

/**
 * True for a file that the shader build writes: the main module, the module of feature names, the
 * module of each shader that loads on first use as a whole and each target's table of the modules
 * of builds that need several features, TypeScript, or a device module, plain JavaScript. Each kind
 * of device module has tables of shared paragraphs, one file for each target, each value of the
 * bits a device fixes and each feature family. A table is plain JavaScript too, and its name
 * carries no `shaders-` prefix, so that the list of a build's files for offline play reads it as
 * no feature of its own.
 */
export function isShaderModule(name: string): boolean {
	return (
		name === 'shaders.ts' ||
		name === 'shader-features.ts' ||
		name === 'shader-permutations.ts' ||
		/^shaders-[a-z0-9-]+-(wgsl|glsl)\.ts$/.test(name) ||
		// A target's table of builds that need several features, one file for each family and each
		// value of the half-precision bit: `shaders-wgsl-combos-bump` and
		// `shaders-wgsl-combos-bump-half`, and the same for GLSL. The family names the key's first
		// features, and a later feature adds another file.
		/^shaders-(wgsl|glsl)-combos(-[a-z0-9-]+)*\.ts$/.test(name) ||
		/^shader-paragraphs-(wgsl|glsl)(-[a-z0-9-]+)*\.js$/.test(name) ||
		/^shaders-[a-z0-9-]+\.js$/.test(name)
	);
}

/**
 * The modules that the main module `shaders.ts` in `folder` loads, from the relative names of its
 * imports and the device module files its loader tables name. A set that lacks one of them is not the
 * set a build wrote, so it must be a miss and never a silent "up to date".
 */
function requiredModules(folder: string): string[] {
	const file = join(folder, 'shaders.ts');
	if (!existsSync(file)) return [];
	const text = readFileSync(file, 'utf8');
	const names = new Set<string>();
	for (const match of text.matchAll(/\bfrom\s*'\.\/([A-Za-z0-9_.-]+)'/g)) names.add(match[1] ?? '');
	for (const match of text.matchAll(/\bimport\('\.\/([A-Za-z0-9_.-]+)'\)/g))
		names.add(match[1] ?? '');
	// A device module is named with its extension, as `new URL('./shaders-ao-glsl.js', import.meta.url)`.
	for (const match of text.matchAll(/'\.\/([A-Za-z0-9_.-]+\.[jt]s)'/g)) names.add(match[1] ?? '');
	return [...names].filter((name) => name !== '').sort();
}

/**
 * True when `folder` holds `shaders.ts` and every module it loads. A build writes one module for each
 * feature, each target and each value of the bits a device fixes, so a set that misses one is a
 * partial set that must never be used.
 */
export function folderIsComplete(folder: string): boolean {
	if (!existsSync(join(folder, 'shaders.ts'))) return false;
	for (const name of requiredModules(folder))
		if (
			!existsSync(join(folder, name)) &&
			!existsSync(join(folder, `${name}.ts`)) &&
			!existsSync(join(folder, `${name}.js`))
		)
			return false;
	return true;
}

/**
 * The crate folders that the build of `crate` compiles: its own and its path dependencies. The
 * shader build's by default.
 */
export function crateFolders(root: string, crate = SHADER_CRATE): string[] {
	const folders = new Set<string>();
	const visit = (folder: string) => {
		if (folders.has(folder)) return;
		folders.add(folder);
		const manifest = readFileSync(join(root, folder, 'Cargo.toml'), 'utf8');
		// A dependency's path names a folder; a target's path names its first source file.
		for (const [, path = ''] of manifest.matchAll(/\bpath\s*=\s*"([^"]+)"/g))
			if (!path.endsWith('.rs')) visit(join(folder, path));
	};
	visit(crate);
	return [...folders].sort();
}

/** One package of `Cargo.lock`: the fields that name it and the text that Cargo wrote for it. */
interface LockPackage {
	name: string;
	version: string;
	source: string;
	dependencies: string[];
	text: string;
}

/** The package names that a lock block's `dependencies` table holds. */
function lockDependencies(block: string): string[] {
	const at = block.indexOf('dependencies = [');
	if (at < 0) return [];
	const end = block.indexOf(']', at);
	const body = end < 0 ? block.slice(at) : block.slice(at, end);
	return [...body.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? '');
}

/**
 * The packages that a lock file describes, and the format version that its header names. Each
 * package keeps the text of its block, so its checksum and every field that Cargo wrote enter a key.
 */
function lockPackages(text: string): { version: string; packages: LockPackage[] } {
	const version = /^version\s*=\s*(\d+)/m.exec(text)?.[1] ?? '';
	const packages: LockPackage[] = [];
	let lines: string[] | null = null;
	const flush = () => {
		if (lines === null) return;
		const block = lines.join('\n').trimEnd();
		const name = /^name\s*=\s*"([^"]+)"/m.exec(block)?.[1];
		const packageVersion = /^version\s*=\s*"([^"]+)"/m.exec(block)?.[1];
		if (name !== undefined && packageVersion !== undefined)
			packages.push({
				name,
				version: packageVersion,
				source: /^source\s*=\s*"([^"]+)"/m.exec(block)?.[1] ?? '',
				dependencies: lockDependencies(block),
				text: block,
			});
		lines = null;
	};
	for (const line of text.split('\n')) {
		const header = line.trim();
		if (header.startsWith('[')) {
			flush();
			if (header === '[[package]]') lines = [header];
		} else if (lines !== null) lines.push(line);
	}
	flush();
	return { version, packages };
}

/** The package name that a crate folder's manifest gives, from its `[package]` table. */
function cratePackageName(root: string, folder: string): string {
	let inPackage = false;
	for (const line of readFileSync(join(root, folder, 'Cargo.toml'), 'utf8').split('\n')) {
		const section = /^\s*\[([^\]]+)\]\s*$/.exec(line);
		if (section !== null) {
			inPackage = section[1] === 'package';
			continue;
		}
		const name = inPackage ? /^\s*name\s*=\s*"([^"]+)"/.exec(line) : null;
		if (name?.[1] !== undefined) return name[1];
	}
	throw new Error(`the manifest in ${folder} names no package`);
}

/**
 * The text of the `Cargo.lock` entries that a build of `crate` depends on: the packages of the crate
 * and its path dependencies, and every package that the lock's dependency tables reach from them.
 * An entry outside that closure changes nothing that the build compiles, so it must not enter the
 * build's key. When the lock does not describe the closure, such as a lock that a manifest edit has
 * left stale, the whole file is the input: a key that missed a real input would ship a stale build.
 * The shader build's closure by default. With `releaseVersionStable`, a workspace package's version
 * reads the release version's stand-in, because a release changes it without changing any shader.
 */
function lockClosure(root: string, crate = SHADER_CRATE, releaseVersionStable = false): string {
	const text = readFileSync(join(root, LOCK), 'utf8');
	const { version, packages } = lockPackages(text);
	const byName = new Map<string, LockPackage[]>();
	for (const entry of packages) {
		const list = byName.get(entry.name) ?? [];
		list.push(entry);
		byName.set(entry.name, list);
	}
	const closure = new Set<LockPackage>();
	const visit = (entry: LockPackage): boolean => {
		if (closure.has(entry)) return true;
		closure.add(entry);
		for (const reference of entry.dependencies) {
			const [name = '', wanted = ''] = reference.split(' ');
			const named = byName.get(name);
			if (named === undefined) return false;
			const matches = wanted === '' ? named : named.filter((one) => one.version === wanted);
			if (matches.length === 0) return false;
			for (const next of matches) if (!visit(next)) return false;
		}
		return true;
	};
	for (const folder of crateFolders(root, crate)) {
		const named = byName.get(cratePackageName(root, folder));
		if (named === undefined) return text;
		for (const entry of named) if (!visit(entry)) return text;
	}
	// Code-unit order, not a locale's order: the same lock must give the same key on every machine.
	const keyVersion = (entry: LockPackage) =>
		releaseVersionStable && entry.source === '' ? RELEASE_VERSION_STAND_IN : entry.version;
	const nameOf = (entry: LockPackage) => `${entry.name}\0${keyVersion(entry)}\0${entry.source}`;
	const ordered = [...closure].sort((one, two) => {
		const left = nameOf(one);
		const right = nameOf(two);
		return left < right ? -1 : left > right ? 1 : 0;
	});
	const textOf = (entry: LockPackage) =>
		releaseVersionStable && entry.source === '' ? withoutPackageVersion(entry.text) : entry.text;
	return `version = ${version}\n\n${ordered.map(textOf).join('\n\n')}\n`;
}

/** The contents of `file` that enter a build's key: the lock's closure in place of the whole file. */
function inputContent(root: string, file: string, crate: string): string | Buffer {
	// A release writes its version into the workspace manifest and the lock's workspace entries, and
	// that version changes nothing that the shader build compiles. The shader build's keys read a
	// stand-in instead, so a release reuses every entry that the commit before it built. The engine
	// core reports its version, so the other crates' keys keep the real text.
	const releaseVersionStable = crate === SHADER_CRATE;
	if (file === LOCK) return lockClosure(root, crate, releaseVersionStable);
	const content = readFileSync(join(root, file));
	return file === 'Cargo.toml' && releaseVersionStable
		? withoutWorkspaceVersion(content.toString('utf8'))
		: content;
}

function filesBelow(root: string, folder: string, files: string[]): void {
	for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
		const path = join(folder, entry.name);
		if (entry.isDirectory()) {
			if (!SKIPPED_FOLDERS.has(entry.name)) filesBelow(root, path, files);
		} else if (entry.isFile()) files.push(path);
	}
}

/**
 * Every input of the build of `crate`, in order: the files of it and its path dependencies, and the
 * workspace's Cargo files. The shader build's inputs by default.
 */
export function inputFiles(root: string, crate = SHADER_CRATE): string[] {
	const files = [...WORKSPACE_FILES];
	for (const folder of crateFolders(root, crate)) filesBelow(root, folder, files);
	return files.sort();
}

/**
 * The file whose lines list the permutation words that a narrowed build makes, from
 * `NULL3D_SHADER_PERMUTATIONS`, or undefined when the build makes every word. Its text is an input
 * of the build, so a changed list builds again rather than reusing entries of another list.
 */
export function permutationListFile(): string | undefined {
	const file = process.env.NULL3D_SHADER_PERMUTATIONS;
	return file === undefined || file === '' ? undefined : file;
}

/** The bytes of the permutation list, or empty bytes when the build makes every word. */
function permutationListText(): Buffer {
	const file = permutationListFile();
	if (file === undefined) return Buffer.alloc(0);
	try {
		return readFileSync(file);
	} catch (error) {
		throw new Error(
			`NULL3D_SHADER_PERMUTATIONS names ${file}, which cannot be read: ${(error as Error).message}. Record the list with bun tools/shader-permutations.ts, or leave the variable unset for a full build.`,
		);
	}
}

/**
 * A hash of every input of the build of `crate`, the shader build's by default, with the lock
 * narrowed to the entries that the crate's dependency closure reaches. A permutation list joins the
 * shader build's hash, so a changed list builds again. Without a list the hash stays the one that
 * every full build records, so a full set that a build before this one wrote is reused. The list
 * never joins another crate's hash, such as the engine core's source stamp.
 *
 * For the shader build this names the source state of a checkout, which its record and CI's cache
 * keys carry. The shared cache's folders are named by `moduleSetKey`, which reads the compiler's
 * program bytes in place of its sources.
 */
export function inputHash(root: string, crate = SHADER_CRATE): string {
	const files = hashOf(
		...inputFiles(root, crate).flatMap((file) => [file, inputContent(root, file, crate)]),
	);
	const list = crate === SHADER_CRATE ? permutationListText() : Buffer.alloc(0);
	return list.length === 0 ? files : hashOf(files, list);
}

/** The hash of every input of a build of `set`, which its record holds. */
function setInputs(root: string, set: ShaderSet): string {
	const inputs = inputHash(root);
	return set.narrowed === '' ? inputs : hashOf(inputs, set.narrowed);
}

/**
 * True when the environment asks the build to ignore its per-entry shader cache, so every entry
 * compiles again.
 */
export function shaderCacheOff(): boolean {
	return cacheOff();
}

/**
 * The files whose contents decide how every entry compiles: the compiler's own sources and the
 * workspace's Cargo files, without the entry shaders, the library modules and the manifest, which
 * decide one entry each and which the build keys per entry.
 */
export function compilerFiles(root: string): string[] {
	return inputFiles(root).filter(
		(file) => file !== MANIFEST && !file.startsWith(`${SHADER_FOLDER}/`),
	);
}

/** The files whose contents the build writes into the modules: the manifest and every WGSL source. */
function shaderSourceFiles(root: string): string[] {
	return inputFiles(root).filter(
		(file) => file === MANIFEST || file.startsWith(`${SHADER_FOLDER}/`),
	);
}

/**
 * The stamp of the compiler's sources: a hash of every file that may change how it compiles, with
 * the lock narrowed to the entries that the shader crate's dependency closure reaches. It names the
 * folder that a compiler whose program bytes are new writes, and it is the compiler part of CI's
 * cache keys, which a run reads before it builds the program. The entry folder itself is chosen by
 * the program's bytes, so a source change that leaves the program identical reuses the entries of an
 * earlier stamp.
 */
export function compilerStamp(root: string): string {
	return hashOf(
		...compilerFiles(root).flatMap((file) => [file, inputContent(root, file, SHADER_CRATE)]),
	);
}

/** The crate of the compiler module that the Vite plugin runs. */
const COMPILER_WASM_CRATE = 'crates/null3d-shaders-wasm';

/** The manifest flags that mark a template which a project's shader builds with. */
const TEMPLATE_FLAGS = [
	'custom_materials',
	'custom_effects',
	'custom_tone_curves',
	'effect_group_host',
	'effect_fold_host',
	'sky_layers',
	'sky_layer_maps',
];

/** One manifest table of a template that a project's shader builds with. */
export interface TemplateTable {
	/** The table's name after `shaders.`, such as `lit`. */
	readonly name: string;
	/** The WGSL file that the table names, relative to the shader folder. */
	readonly file: string;
	/** The table's lines, as the manifest writes them. */
	readonly text: string;
}

/**
 * The manifest's tables of the templates that a project's shader builds with: a custom material,
 * a custom effect or tone curve, or a sky layer. Every other table names an engine shader that a
 * project's compile never reads, so a change there compiles nothing again.
 */
export function templateTables(root: string): TemplateTable[] {
	const tables: TemplateTable[] = [];
	let name = '';
	let file = '';
	let text: string[] = [];
	let template = false;
	const finish = () => {
		if (name !== '' && template && file !== '') tables.push({ name, file, text: text.join('\n') });
	};
	for (const line of readFileSync(join(root, MANIFEST), 'utf8').split('\n')) {
		const table = /^\[shaders\.([A-Za-z0-9_]+)\]\s*$/.exec(line);
		if (table || /^\[/.test(line)) {
			finish();
			name = table?.[1] ?? '';
			file = '';
			text = [];
			template = false;
			continue;
		}
		if (name === '') continue;
		text.push(line);
		const named = /^file\s*=\s*"([^"]+)"/.exec(line);
		if (named) file = named[1] ?? '';
		const flag = /^([a-z_]+)\s*=\s*true\s*$/.exec(line);
		if (flag && TEMPLATE_FLAGS.includes(flag[1] ?? '')) template = true;
	}
	finish();
	return tables;
}

/**
 * A hash of the inputs that every project's shader compile may read: the compiler's sources, every
 * shader in the shader folder, and the manifest's template tables. The compiler embeds all of the
 * shaders, so a change to any of them, an engine entry shader included, moves the hash and the Vite
 * plugin's held entries compile again. The manifest enters as its template tables alone, so a new
 * shader's table does not compile a project's shaders again.
 */
export function compilerInputStamp(root: string): string {
	const files = [...templateTables(root).map(({ file }) => `${SHADER_FOLDER}/${file}`)];
	filesBelow(root, SHADER_FOLDER, files);
	if (existsSync(join(root, COMPILER_WASM_CRATE))) filesBelow(root, COMPILER_WASM_CRATE, files);
	const unique = [...new Set(files)].sort();
	return hashOf(
		compilerStamp(root),
		...unique.flatMap((file) => [file, readFileSync(join(root, file))]),
		...templateTables(root).flatMap(({ name, text }) => [`shaders.${name}`, text]),
	);
}

/** Where `bun run build` writes the Vite plugin's shader compiler and the record of its inputs. */
const COMPILER_DIST = 'packages/vite-plugin/dist';

/**
 * The message that names the Vite plugin's shader compiler in `root` when its record of inputs is
 * not the checkout's, or null when it is. The compiler embeds every shader, and `bun run shaders`
 * builds the engine's modules without it. After a shader change, custom materials would then
 * compile against the shaders of another build, whose inputs and bindings the engine no longer
 * gives, and draw wrong with no error. A published plugin ships its compiler in step with the
 * engine, and its version check refuses a mismatch, so a project that installs the packages needs
 * no check here.
 */
export function compilerFromOtherSources(root: string): string | null {
	if (!existsSync(join(root, COMPILER_WASM_CRATE, 'Cargo.toml'))) return null;
	const built = readCompilerStamp(join(root, COMPILER_DIST, COMPILER_STAMP_FILE));
	if (built === compilerInputStamp(root)) return null;
	return `the shader compiler of the Vite plugin in ${root} was built from other shader sources than this checkout holds, so custom materials would compile against another build's shaders. Run bun run build.`;
}

/** Stops a build or a server with the message above when the compiler came from other sources. */
export function refuseStaleCompiler(root: string): void {
	const stale = compilerFromOtherSources(root);
	if (stale) throw new Error(stale);
}

/**
 * The fingerprint of the program that compiles this tree: a hash of its bytes. A program that this
 * machine already built from these sources serves, and one that cargo builds is kept under the
 * stamp, so a later source change that leaves the program identical reads the same fingerprint
 * without compiling again.
 */
function compilerFingerprint(root: string): string {
	const kept = shaderCacheOff()
		? shaderProgram(root)
		: shaderProgram(root, join(entryCacheDir(), compilerStamp(root)));
	return programFingerprint(kept);
}

/**
 * The key of the module set that the build writes: the bytes of the compiler's program, the shader
 * sources the build reads and the permutation list. A compiler source change that leaves the
 * program identical, such as a comment, keeps the key and reuses the set; a change that alters the
 * program, a shader source or the list gives another key, and the build writes a set of its own.
 * A set that leaves out a GPU path has a key of its own too.
 */
export function moduleSetKey(root: string, set: ShaderSet = WEB_SHADERS): string {
	const key = hashOf(
		compilerFingerprint(root),
		...shaderSourceFiles(root).flatMap((file) => [file, readFileSync(join(root, file))]),
		permutationListText(),
	);
	return set.narrowed === '' ? key : hashOf(key, set.narrowed);
}

/**
 * The shared cache folder that this checkout's module set came from, or that a build now writes:
 * the folder its record names, so a checkout that already read or wrote a set answers without a
 * compile, else the folder that this compiler's program chooses.
 */
export function moduleSetFolder(root: string): string {
	const recorded = readRecord(root, WEB_SHADERS)?.set;
	return join(modulesCacheDir(), recorded ?? moduleSetKey(root));
}

/**
 * A hash of the modules on disk, or null when the set is incomplete: the main module is missing, or a
 * module that it loads is. A partial set is never fresh, so the build runs again rather than reporting
 * an incomplete set as up to date.
 */
export function moduleHash(root: string, set: ShaderSet = WEB_SHADERS): string | null {
	const folder = join(root, set.dir);
	if (!folderIsComplete(folder)) return null;
	const names = readdirSync(folder).filter(isShaderModule).sort();
	return hashFiles(
		root,
		names.map((name) => `${set.dir}/${name}`),
	);
}

/** The record of a module set in the shared cache: the hash of each of its files, by name. */
const SET_RECORD = 'modules.json';

/**
 * True when the shared cache entry `cache` holds every module of a set and each file is the one its
 * record names. A set that misses a file, holds an extra one or holds a file with other bytes than
 * the record is incomplete, so it is a miss and the build writes the set again.
 */
export function setIsComplete(cache: string): boolean {
	if (!folderIsComplete(cache)) return false;
	let record: Record<string, string>;
	try {
		record = JSON.parse(readFileSync(join(cache, SET_RECORD), 'utf8')) as Record<string, string>;
	} catch {
		return false;
	}
	const names = filesIn(cache, isShaderModule);
	if (names.length !== Object.keys(record).length) return false;
	return names.every((name) => {
		try {
			return record[name] === hashOf(readFileSync(join(cache, name)));
		} catch {
			return false;
		}
	});
}

function readRecord(root: string, set: ShaderSet): ModuleRecord | null {
	try {
		return JSON.parse(readFileSync(join(root, set.record), 'utf8')) as ModuleRecord;
	} catch {
		return null;
	}
}

/**
 * A hash of each module file's name, size and time of change, to the second, which a copy that keeps
 * times, such as CI's archive, keeps too. Reading it takes a listing and a stat of each file, where
 * `moduleHash` reads every byte of the set, gigabytes of it.
 */
function moduleStats(root: string, set: ShaderSet): string {
	const folder = join(root, set.dir);
	return hashOf(
		moduleNames(root, set)
			.map((name) => {
				const stat = statSync(join(folder, name));
				return `${name}\t${stat.size}\t${Math.floor(stat.mtimeMs / 1000)}`;
			})
			.join('\n'),
	);
}

/**
 * True when the modules on disk are the ones the last build wrote from these inputs. When every
 * module file has the size and time of change that the record keeps, the set is the one the record
 * hashed, and no byte is read. Otherwise the bytes decide, and a set whose bytes still match keeps
 * its files' new sizes and times in the record, so the next check reads none.
 */
function isFresh(root: string, set: ShaderSet, inputs: string): boolean {
	const record = readRecord(root, set);
	if (record?.inputs !== inputs) return false;
	const stats = moduleStats(root, set);
	if (record.stats === stats) return true;
	if (record.modules !== moduleHash(root, set)) return false;
	writeRecord(root, set, record);
	return true;
}

/**
 * True when a build would change nothing: the modules on disk match both their sources and the
 * record that the last build wrote. It reads the record and hashes the sources, so it takes no lock
 * and writes no module, and a caller may ask while another checkout builds or while the machine must
 * stay quiet. The answer is a snapshot: a source that changes afterwards makes it stale, and the
 * build that follows decides for itself.
 */
export function shaderModulesFresh(root: string, set: ShaderSet = WEB_SHADERS): boolean {
	return isFresh(root, set, setInputs(root, set));
}

/**
 * True when the environment says that this run takes the modules from the build job. CI's jobs that
 * download the build job's artifact set it, so that a set which does not match its record stops the
 * job at once. The check otherwise builds the set again, which costs minutes in every such job and
 * hides the fault: a file that the build job wrote and the artifact missed.
 */
function freshShadersRequired(): boolean {
	return process.env.NULL3D_REQUIRE_FRESH_SHADERS === '1';
}

/** The names in `names`, at most four of them, then the count of the rest. */
function nameList(names: readonly string[]): string {
	const shown = names.slice(0, 4).join(', ');
	return names.length > 4 ? `${shown}, and ${names.length - 4} more` : shown;
}

/**
 * The message for a set that does not match its record, in a run that takes the modules from the
 * build job. It names the files that the record holds and this tree lacks, or the files that this
 * tree holds and the record does not name, because either is how an artifact that missed a kind of
 * file shows up. A run that narrows the set with a list can never match the build job's full set, so
 * its message names the list.
 */
function staleSetMessage(root: string, set: ShaderSet): string {
	const list = permutationListFile();
	if (list !== undefined)
		return `the shader modules in ${set.dir} are not the set of the list that NULL3D_SHADER_PERMUTATIONS names, ${list}. This run takes the modules from the build job, because NULL3D_REQUIRE_FRESH_SHADERS is set, and the build job writes the full set. Leave NULL3D_SHADER_PERMUTATIONS unset, and narrow the output with the Vite plugin's shaders.list option.`;
	const names = readRecord(root, set)?.names;
	const here = moduleNames(root, set);
	const missing = names ? names.filter((name) => !here.includes(name)) : [];
	const extra = names ? here.filter((name) => !names.includes(name)) : [];
	const faults = [
		missing.length > 0 ? `it lacks ${nameList(missing)}` : '',
		extra.length > 0 ? `it holds ${nameList(extra)}, which the record does not name` : '',
	].filter((fault) => fault !== '');
	return (
		`the shader modules in ${set.dir} are not the set that ${set.record} records` +
		(faults.length > 0 ? `: ${faults.join('; ')}` : '') +
		`. This run takes the modules from the build job, because NULL3D_REQUIRE_FRESH_SHADERS is set, so it never builds them. A file that the shader build writes is missing from the artifact that carried them: add its path to the ${set.artifact} artifact in .github/workflows/ci.yml.`
	);
}

/**
 * The lock of the shader builds of one set of inputs, in the shared cache so that every checkout
 * sees it. Two builds of the same inputs would write the same set, so the second waits and then
 * takes the set that the first stored. Builds of other inputs take other locks and run side by
 * side: each file that they share in the cache takes its place by a rename from a name of the
 * writer's own, and each checkout builds the compiler in its own target folder.
 */
export function shaderLock(inputs: string): string {
	return join(cacheRoot(), 'shader-modules.locks', `${inputs}.lock`);
}

/**
 * Runs the work while this process holds the lock of `inputs`. A process that finds the lock waits
 * for its holder, and takes over a lock whose holder has stopped.
 */
function withLock(inputs: string, work: () => void): void {
	const release = acquireLock(shaderLock(inputs));
	try {
		work();
	} finally {
		release();
	}
}

/**
 * Says that this build compiles every shader, so the minutes it takes do not look like a hang. The
 * notice appears only when the entries folder of this compiler holds nothing, which is the first
 * build of a checkout; a build that reuses most entries is quick and says nothing.
 */
export function announceColdBuild(entries: string): void {
	if (entryFiles(entries).length > 0) return;
	console.error(
		`The shader modules are not built in this checkout yet. The first build compiles every shader and can take a few minutes; it shows how far it has got. Later builds use the cache in ${entryCacheDir()}, and a change to one shader rebuilds only that shader.`,
	);
}

/**
 * Brings the shader modules up to date as `ensureShaderModules` does, unless that needs a build
 * while another process holds the shader lock of these inputs and this checkout already holds a
 * whole set. It then keeps that set, which does not match the sources, says so, and returns false;
 * it returns true when the modules match. A commit's type check takes this path, so that it does
 * not wait for another checkout's build of the same sources, which can hold the lock for many
 * minutes: a landing's commit can wait 8 minutes behind a helper's build, at no processor time.
 */
export function shaderModulesUnlessBusy(root: string): boolean {
	refuseInQuietWindow('The shader build');
	const inputs = setInputs(root, WEB_SHADERS);
	if (isFresh(root, WEB_SHADERS, inputs)) return true;
	// A run that takes the modules from the build job has no toolchain to name the compiler with,
	// and its set must match its record or stop the run, so it never reads the shared cache.
	if (!freshShadersRequired() && restoreFromCache(root, WEB_SHADERS, inputs)) return true;
	const holder = freshShadersRequired() ? undefined : liveLockHolder(shaderLock(inputs));
	if (holder !== undefined && folderIsComplete(join(root, MODULE_DIR))) {
		const who = holder > 0 ? `process ${holder}` : 'another process';
		console.error(
			`The shader modules in ${MODULE_DIR} do not match this checkout's shader sources, and ${who} holds the shader lock of these sources for a build of its own, so this check reads the modules in place instead of waiting.`,
		);
		return false;
	}
	ensureShaderModules(root);
	return true;
}

/** The program that writes the modules, as cargo names it on this system. */
const PROGRAM = process.platform === 'win32' ? 'shader-build.exe' : 'shader-build';

/** The folder of a compiler's per-entry cache that keeps the program of that compiler. */
const PROGRAM_FOLDER = 'program';

/** Where the per-entry cache folder `entries` keeps the program of its compiler. */
function keptProgram(entries: string): string {
	return join(entries, PROGRAM_FOLDER, PROGRAM);
}

/** The file of an entry folder that names the compiler whose program wrote its entries. */
const COMPILER_MARK = 'compiler';

/** The names of the folders directly inside `folder`, in order: none when it does not exist. */
function foldersIn(folder: string): string[] {
	try {
		return readdirSync(folder, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort();
	} catch {
		return [];
	}
}

/**
 * The identity of a compiler: a hash of the bytes of the program that runs it. Two programs with
 * the same bytes compile every shader the same way, so the entries that one wrote serve the other.
 * A change to a compiler source that cannot alter the generated WGSL leaves the bytes as they were,
 * and a change that does alter its output gives other bytes. The program must not hold a path of
 * the checkout that built it, or two checkouts of one compiler would never share entries.
 */
function programFingerprint(program: string): string {
	return hashOf(readFileSync(program));
}

/**
 * The compiler's fingerprint that `folder` records, or undefined when it records none and keeps no
 * program. A folder that an earlier build made records none, so its kept program decides, and the
 * answer is written beside the entries; that is how the folders of an earlier build join the rule.
 */
function compilerMark(folder: string): string | undefined {
	try {
		const marked = readFileSync(join(folder, COMPILER_MARK), 'utf8').trim();
		if (marked !== '') return marked;
	} catch {
		// A folder that records none is read from the program it keeps.
	}
	const kept = keptProgram(folder);
	if (!existsSync(kept)) return undefined;
	const fingerprint = programFingerprint(kept);
	writeFileAtomic(join(folder, COMPILER_MARK), `${fingerprint}\n`);
	return fingerprint;
}

/** Writes `fingerprint` as the compiler of `folder`, and returns the folder. */
function markedFolder(folder: string, fingerprint: string): string {
	writeFileAtomic(join(folder, COMPILER_MARK), `${fingerprint}\n`);
	return folder;
}

/**
 * The folder of the per-entry cache that the compiler with `fingerprint` reads and writes. A folder
 * whose recorded fingerprint matches holds entries that this compiler wrote, so it can be read; the
 * match that holds the most entries serves, so a source change that leaves the program identical
 * reuses the entries of an earlier source and many checkouts share one set. The source stamp names
 * a new folder, unless another compiler already holds that folder: entries share a key when their
 * folder names match, so this compiler then takes a name of its own.
 */
function compilerEntryFolder(root: string, fingerprint: string): string {
	let chosen: string | undefined;
	let most = -1;
	for (const name of foldersIn(entryCacheDir())) {
		const folder = join(entryCacheDir(), name);
		if (compilerMark(folder) !== fingerprint) continue;
		const count = entryFiles(folder).length;
		if (count > most) {
			chosen = folder;
			most = count;
		}
	}
	if (chosen !== undefined) return markedFolder(chosen, fingerprint);
	const stamp = compilerStamp(root);
	const named = join(entryCacheDir(), stamp);
	const taken = compilerMark(named);
	const folder =
		taken === undefined || taken === fingerprint
			? named
			: join(entryCacheDir(), `${stamp}-${fingerprint}`);
	return markedFolder(folder, fingerprint);
}

/**
 * The folder of the per-entry cache that this checkout's compiler reads and writes, without
 * building the program. A checkout whose source stamp keeps no program writes that stamp's folder
 * when it builds. A module set that came from the cache may have been built beside an earlier
 * stamp's folder, so a folder that keeps a program and records its compiler answers in place of
 * the source stamp, and the fullest one serves. The entries of that folder are still checked
 * against each entry's own inputs, so a folder of other sources compiles its entries again.
 */
export function entryCacheFolder(root: string): string {
	const own = join(entryCacheDir(), compilerStamp(root));
	const kept = keptProgram(own);
	if (existsSync(kept)) return compilerEntryFolder(root, programFingerprint(kept));
	let chosen: string | undefined;
	let most = -1;
	for (const name of foldersIn(entryCacheDir())) {
		const folder = join(entryCacheDir(), name);
		if (compilerMark(folder) === undefined || !existsSync(keptProgram(folder))) continue;
		const count = entryFiles(folder).length;
		if (count > most) {
			chosen = folder;
			most = count;
		}
	}
	return chosen ?? own;
}

/** The program of this compiler, and the entry folder that it reads and writes. */
interface CompilerCache {
	program: string;
	entries: string;
}

/**
 * The program of this checkout's compiler and the entry folder that it reads and writes. The
 * program is kept under the source stamp, which covers every compiler source, so a kept program is
 * the one that cargo would build. Its bytes then choose the entry folder, so a source change that
 * leaves them the same reuses the entries of an earlier source.
 */
function compilerCache(root: string): CompilerCache {
	const program = shaderProgram(root, join(entryCacheDir(), compilerStamp(root)));
	const entries = compilerEntryFolder(root, programFingerprint(program));
	// A folder that this compiler inherits from an earlier source keeps its own program, so a shard
	// hands over the program of the folder whose entries it fills, as it does for a new folder.
	if (!existsSync(keptProgram(entries))) copyInPlace(program, keptProgram(entries));
	return { program, entries };
}

/**
 * The program that writes the modules. With the per-entry cache on, the program that the
 * compiler's folder of that cache keeps serves, and a program that cargo builds goes there. The
 * compiler's stamp covers every source of the program, so a kept program is the one that cargo
 * would build, and every checkout and CI job of the same compiler skips the compile. The shader
 * profile builds the crate's own parsing and validation code optimized, which the development
 * profile leaves unoptimized.
 */
function shaderProgram(root: string, entries?: string): string {
	const kept = entries === undefined ? undefined : keptProgram(entries);
	if (kept !== undefined && existsSync(kept)) return kept;
	// The build folder is the checkout's own unless the override names another, so this build never
	// writes another checkout's, and the program is read from the folder that cargo wrote.
	const targetDir = cargoTargetBase(root, process.env.NULL3D_CARGO_TARGET);
	const { status, error } = runCargo(
		root,
		['build', '--quiet', '--profile', 'shader', '-p', 'null3d-shaders', '--bin', 'shader-build'],
		{ stdio: ['ignore', 2, 2], targetDir },
	);
	if (error)
		throw new Error(
			`could not run cargo (${error.message}). The shader modules are not in git, and building them needs the Rust toolchain that rust-toolchain.toml names.`,
		);
	if (status !== 0) throw new Error('the shader build did not compile; its output is above');
	const built = join(targetDir, 'shader', PROGRAM);
	if (kept !== undefined) copyInPlace(built, kept);
	return built;
}

/**
 * Runs the shader build with `extra` arguments, with its output on standard error so that callers
 * keep a clean output. It reads and writes the entry folder that `cache` names, or the one that
 * this compiler's program chooses.
 */
function runShaderBuild(root: string, extra: readonly string[] = [], cache?: CompilerCache): void {
	const buildArgs = ['--root', root, ...extra];
	// A list of permutation words narrows the build to them, and its bytes are an input of the
	// build, so entries of another list are never reused for this one.
	const permutations = permutationListFile();
	if (permutations !== undefined) buildArgs.push('--permutations', permutations);
	let used: CompilerCache | undefined;
	if (shaderCacheOff()) {
		buildArgs.push('--no-cache');
	} else {
		used = cache ?? compilerCache(root);
		// The folder's name is the stamp: entries of one compiler share one folder, and the stamp in
		// each entry's key keeps two versions of one entry apart.
		buildArgs.push('--cache', used.entries, '--stamp', basename(used.entries));
		announceColdBuild(used.entries);
	}
	const program = used?.program ?? shaderProgram(root);
	const { status, error } = spawnSync(program, buildArgs, { cwd: root, stdio: ['ignore', 2, 2] });
	if (error) throw new Error(`could not run the shader build ${program} (${error.message})`);
	if (status !== 0) throw new Error('the shader build failed; its output is above');
}

/** The entry files in a folder of the per-entry cache, in order: none when it does not exist. */
function entryFiles(folder: string): string[] {
	return filesIn(folder, (name) => name.endsWith('.json'));
}

/**
 * Compiles shard `shard` of the manifest's entries, written `i/n` with `i` from 0, into the
 * per-entry cache, under the same folder and compiler stamp that a normal build reads, and writes
 * no module. The split cuts an entry that costs more than an even share into parts, which the cache
 * keeps beside the entry's key, so a later build joins a complete set of them into the entry, and
 * compiles none of the entries that the shards stored. The entries that the cache
 * already held are reused, not compiled. When `out` names a folder, the entries that this run
 * stored are copied there, and none that the cache held before, so a CI job can upload only its
 * new entries. The first shard also copies the program of its compiler there. Returns the entries'
 * file names and the folder that holds them.
 */
export function buildEntriesShard(
	root: string,
	shard: string,
	out?: string,
): { stored: string[]; folder: string } {
	if (shaderCacheOff())
		throw new Error(
			'--entries-shard fills the per-entry shader cache, so it cannot run while NULL3D_NO_CACHE, NULL3D_NO_BUILD_CACHE or NULL3D_NO_SHADER_CACHE turns the caches off',
		);
	// The folder is chosen before the run, because the entries that the run stored are the ones
	// that it did not hold before.
	const cache = compilerCache(root);
	const folder = cache.entries;
	const before = new Set(entryFiles(folder));
	runShaderBuild(root, ['--entries-shard', shard], cache);
	const stored = entryFiles(folder).filter((name) => !before.has(name));
	if (out !== undefined) {
		// The entries go out under the name of the folder that holds them, which is an earlier
		// stamp's folder when the program has the bytes that wrote it, so the job that joins them
		// into its cache puts them where its own build reads.
		const into = join(out, basename(folder));
		mkdirSync(into, { recursive: true });
		for (const name of stored) copyInPlace(join(folder, name), join(into, name));
		// The first shard also hands over the program, under this stamp's folder, where a build
		// looks for it first, so the job that joins the entries runs it without compiling it again.
		if (shard.startsWith('0/'))
			copyInPlace(cache.program, keptProgram(join(out, compilerStamp(root))));
	}
	return { stored, folder };
}

/** The names of a set's modules on disk, in order. */
function moduleNames(root: string, set: ShaderSet): string[] {
	const folder = join(root, set.dir);
	return existsSync(folder) ? readdirSync(folder).filter(isShaderModule).sort() : [];
}

/** Writes the record of a set's modules on disk, with their files' sizes and times as they are now. */
function writeRecord(root: string, set: ShaderSet, record: ModuleRecord): void {
	const kept = { ...record, stats: moduleStats(root, set) };
	writeFileAtomic(join(root, set.record), `${JSON.stringify(kept, null, '\t')}\n`);
}

/**
 * How a module takes its place from the shared cache. A machine that GitHub hosts for a CI job
 * starts empty and ends with the job, so there each module links to the cache's file, and none of
 * the set's gigabytes is written again; a module that cannot link is copied. A machine that keeps
 * its cache copies each module: through a link, a build that rewrites a module in place would
 * change the cache's file for every other checkout.
 */
function placeModule(): (source: string, path: string) => void {
	if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted') return copyInPlace;
	return (source, path) => {
		try {
			linkInPlace(source, path);
		} catch {
			copyInPlace(source, path);
		}
	};
}

/**
 * Puts the modules of `set` in place from the shared cache, when it holds them, so a
 * checkout with none builds nothing. Returns true when it did.
 */
function restoreFromCache(root: string, set: ShaderSet, inputs: string): boolean {
	const dir = modulesCacheDir();
	const key = moduleSetKey(root, set);
	const cache = join(dir, key);
	// A partial entry is a miss, and so is one whose record does not match its files: an entry that a
	// stopped or two racing builds left half written must never be handed back as a built set.
	if (!setIsComplete(cache)) return false;
	const names = filesIn(cache, isShaderModule);
	const folder = join(root, set.dir);
	mkdirSync(folder, { recursive: true });
	const wanted = new Set(names);
	for (const name of moduleNames(root, set))
		if (!wanted.has(name)) rmSync(join(folder, name), { force: true });
	const place = placeModule();
	try {
		// Each module takes its place whole, so a reader sees either the old file or the new one.
		for (const name of names) place(join(cache, name), join(folder, name));
	} catch {
		// A module that cannot take its place is a miss; the build then writes the whole set itself.
		return false;
	}
	const modules = moduleHash(root, set);
	if (modules === null) return false;
	writeRecord(root, set, { inputs, set: key, modules, names: moduleNames(root, set) });
	touchCacheEntry(cache);
	console.error(`the shader modules came from the shared cache (${dir})`);
	return true;
}

/**
 * Records the modules on disk as the build of this checkout's sources, without building them, so
 * that the next build finds them up to date. It is for a whole set that a build of the same inputs
 * wrote elsewhere, such as the archive of the release being published: the caller vouches for where
 * the set came from. An incomplete set is refused.
 */
export function adoptModules(root: string): void {
	const modules = moduleHash(root);
	if (modules === null)
		throw new Error(
			`the shader modules in ${MODULE_DIR} are incomplete: a module that shaders.ts loads is missing`,
		);
	writeRecord(root, WEB_SHADERS, {
		inputs: setInputs(root, WEB_SHADERS),
		modules,
		names: moduleNames(root, WEB_SHADERS),
	});
}

/**
 * Copies the modules of `set` on disk into the shared cache under `key`, so another checkout need not build them, with a
 * record of each file's bytes. The record is what makes a half-copied set, or one whose files were
 * truncated, a miss for the next checkout instead of a set that looks complete.
 */
function saveToCache(root: string, set: ShaderSet, key: string): void {
	const folder = join(root, set.dir);
	// Only a complete set is stored: a partial set, from a build that wrote less than it declared,
	// would otherwise be handed to every checkout.
	if (!folderIsComplete(folder)) return;
	const names = moduleNames(root, set);
	const record: Record<string, string> = {};
	const sources = names.map((name) => {
		const path = join(folder, name);
		record[name] = hashOf(readFileSync(path));
		return [name, path] as const;
	});
	const cache = join(modulesCacheDir(), key);
	if (!copyFolderAtomic(cache, sources)) return;
	writeFileAtomic(join(cache, SET_RECORD), `${JSON.stringify(record, null, '\t')}\n`);
	touchCacheEntry(cache);
}

/**
 * Removes the least recently used entries of the module cache and of the per-entry cache, so a
 * machine that builds all day does not fill its disk. One module set is about 850 MB and the entry
 * cache holds one folder per compiler stamp, so without a limit the two grew past 30 GB in a day.
 */
function pruneCaches(): void {
	for (const folder of [modulesCacheDir(), entryCacheDir()]) {
		const removed = pruneCacheLocked(folder);
		if (removed.length > 0)
			console.error(`removed ${removed.length} least recently used entries of ${folder}`);
	}
}

/**
 * Builds the modules of `set` unless the record shows that they match their inputs. It takes them
 * from the shared cache of every checkout when that holds them, so a fresh worktree builds nothing.
 * Returns true when it ran the build.
 */
export function ensureShaderModules(root: string, set: ShaderSet = WEB_SHADERS): boolean {
	refuseInQuietWindow('The shader build');
	const inputs = setInputs(root, set);
	if (isFresh(root, set, inputs)) return false;
	if (freshShadersRequired()) throw new Error(staleSetMessage(root, set));
	// A set that the shared cache holds needs no build, so it is taken without the lock: a checkout
	// whose set is cached never waits for a build. Each module takes its place whole, and a set that
	// lacks its record is a miss, so a restore beside a build that stores the same set reads the
	// whole set or nothing.
	if (restoreFromCache(root, set, inputs)) return false;
	// A queue job that starts a build holds its slot for however long the queue runs it, and at
	// background priority one such build can wait 71 minutes on three hundredths of a second of
	// processor time, while picture runs behind it cannot start. A job that reaches this line needs
	// a real build, so it stops here and says how to make the job fast instead of making every other
	// job slow.
	if (process.env.NULL3D_HEAVY_SLOT)
		throw new Error(
			`the shader modules of ${root} are neither built nor cached, and building them inside the job queue holds a slot of the queue for tens of minutes, and longer at background priority, while other jobs wait for it. Run \`bun tools/shaders.ts${set === APP_SHADERS ? ' --app' : ''}\` in that checkout outside the queue first, which takes under two minutes at normal priority, then run this job again. The queue sets NULL3D_HEAVY_SLOT, which is how this check knows it is inside one.`,
		);
	let built = false;
	withLock(inputs, () => {
		// Another process may have built them, or another checkout may hold them, while this one waited.
		if (isFresh(root, set, inputs)) return;
		if (restoreFromCache(root, set, inputs)) return;
		runShaderBuild(root, set.args);
		const modules = moduleHash(root, set);
		if (modules === null)
			throw new Error(
				'the shader build wrote an incomplete set: a module that shaders.ts loads is missing',
			);
		// The inputs were hashed before the build read them. If a WGSL file changed while it ran, this
		// set is not the one `inputs` names, and its modules may hold a mix of the two versions. It is
		// never recorded and never stored, because a record would hand the output of the edited file
		// to every checkout whose sources match `inputs`. The caller is told to run again: a set that
		// the build read from two versions of its sources is not a set to build a page from.
		if (setInputs(root, set) !== inputs)
			throw new Error(
				'the shader sources changed while the build ran, so the modules are not the ones this build started from; run the command again',
			);
		const key = moduleSetKey(root, set);
		writeRecord(root, set, { inputs, set: key, modules, names: moduleNames(root, set) });
		built = true;
		saveToCache(root, set, key);
		pruneCaches();
	});
	return built;
}
