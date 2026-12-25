// The start's path-specific files, grouped by GPU path, drawing role and fixed shader bits. The
// build writes them into the early core script so the engine requests the chosen path's renderer
// and shader files together as soon as the GPU probe picks the path, while the core downloads. The
// lists also name the files of each feature that a page may preload, and of each sketch's custom
// materials. A file that only another file's code names would otherwise wait a round trip for it.
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { featuresOf, type ListedFile } from './offline.ts';

/** One GPU path: WebGPU's WGSL shaders or WebGL2's GLSL shaders. */
export type GpuPath = 'webgpu' | 'webgl2';

/** The thread that draws: the page, the sketch worker or the render worker. */
export type StartRole = 'page' | 'sketch' | 'render';

/** The start files of one GPU path, by drawing role and device shader bits. */
export interface PathStartFiles {
	page?: string[];
	sketch?: string[];
	render?: string[];
	shaders?: Record<string, string[]>;
	/**
	 * The files of each feature that `preload` names, and of each group of them that has builds of
	 * its own, by the names joined with a space. A group's files take the device's bits as their key,
	 * and the script that finds them takes the drawing role.
	 */
	features?: Record<string, Record<string, string[]>>;
	/** The files of the custom materials that a sketch loads, by its built file and the bits. */
	materials?: Record<string, Record<string, string[]>>;
	/**
	 * In a build that ships the whole shader set, the files of the custom materials that a sketch
	 * loads, by its built file and the bits. They stay out of the early core script, in a file of
	 * their own (`heldMaterialsList`), which a page reads only while marked work holds its first
	 * frame. The script says only that the file exists, so a build without custom materials writes
	 * no file, and its pages ask for none.
	 */
	heldMaterials?: Record<string, Record<string, string[]>>;
}

/** The path-specific start files of a build. */
export type StartManifest = Partial<Record<GpuPath, PathStartFiles>>;

const ROLES: readonly StartRole[] = ['page', 'sketch', 'render'];

/** The bits of a device's fixed shader variants, by the suffix of its device shader module. */
const SHADER_BITS = [
	['draw-index', 1],
	['tone-map', 2],
	['half', 8192],
] as const;

/**
 * The GPU path and fixed shader bits that a generated device shader module serves. The main module
 * of the shader set, the feature modules and the modules of combined features return undefined.
 */
export function deviceShaderOf(module: string): { path: GpuPath; bits: number } | undefined {
	const match = /^generated\/shaders-(wgsl|glsl)((?:-(?:draw-index|tone-map|half))*)$/.exec(module);
	if (!match || featuresOf(module).length > 0) return undefined;
	const suffix = match[2] ?? '';
	return { path: pathOfTarget(match[1]), bits: bitsOf(suffix) };
}

/** A name of the bits' suffix as the shader modules write it, such as `-draw-index-half`. */
const bitsOf = (suffix: string): number => {
	let bits = 0;
	for (const [name, bit] of SHADER_BITS) if (suffix.includes(`-${name}`)) bits |= bit;
	return bits;
};

/** The module that finds the shader files of a group of features. */
const GROUP_MODULE = /^generated\/shaders-(wgsl|glsl)-combos-([a-z0-9-]+?)(?:-half)?$/;
/** A module of the shader builds that need features, whose path and bits its name gives. */
const FEATURE_MODULE =
	/^generated\/shaders-[a-z0-9-]+?-(wgsl|glsl)((?:-(?:draw-index|tone-map|half))*)$/;
/** A file of the custom materials' builds, with its path and bits. */
const MATERIAL_FILE = /(?:^|[/-])material-(wgsl|glsl)-(\d+)-[\da-f]+\.js$/;

const pathOfTarget = (target: string | undefined): GpuPath =>
	target === 'wgsl' ? 'webgpu' : 'webgl2';

/**
 * For each of the bits in `devices`, the entry of `found` that serves such a device: the one with
 * the most of its bits and no other. A shader that does not change with a bit has no file for it.
 */
function servingBits<T>(found: ReadonlyMap<number, T>, devices: readonly number[]): [string, T][] {
	const served: [string, T][] = [];
	for (const device of devices) {
		let best = -1;
		for (const bits of found.keys()) if ((bits & ~device) === 0 && bits > best) best = bits;
		const entry = found.get(best);
		if (entry !== undefined) served.push([String(device), entry]);
	}
	return served;
}

/** The GPU path whose renderer code a build file holds, if it is a path's renderer module. */
function rendererPathOf(file: ListedFile): GpuPath | undefined {
	if (file.modules.includes('render/webgpu-renderers')) return 'webgpu';
	if (file.modules.includes('render/webgl2-renderers')) return 'webgl2';
	return undefined;
}

/** Every file reachable from `start` by following the given fields within the build's files. */
function reach(
	start: string,
	byName: ReadonlyMap<string, ListedFile>,
	fields: readonly ('imports' | 'loads')[],
): Set<string> {
	const found = new Set([start]);
	for (const name of found) {
		const file = byName.get(name);
		if (!file) continue;
		for (const field of fields)
			for (const next of file[field]) if (byName.has(next)) found.add(next);
	}
	return found;
}

/**
 * The path-specific start files of a build: its GPU paths' renderer chunks and their static
 * dependencies, by drawing role, and each device shader file by its fixed shader bits. A device
 * shader file brings the files that it imports, such as its tables of shared paragraphs, which
 * must arrive before it runs, so the engine starts all of their downloads together. With `named`,
 * for a build that ships only a recorded list's shaders, it also names the files of the custom
 * materials and of the features that `named` holds. The set has files for hundreds of features and
 * their groups, too many for the page's first script.
 */
export function startFilesManifest(
	files: readonly ListedFile[],
	named?: ReadonlySet<string>,
): StartManifest {
	const byName = new Map(files.map((file) => [file.fileName, file]));
	const reached = new Map<StartRole, Set<string>>(ROLES.map((role) => [role, new Set()]));
	const loaded = new Map<StartRole, Set<string>>(ROLES.map((role) => [role, new Set()]));
	for (const role of ROLES) {
		const roots = files
			.filter((file) =>
				role === 'render'
					? file.modules.includes('workers/render-worker')
					: role === 'sketch'
						? file.modules.includes('workers/sketch-worker')
						: file.entry && !file.fileName.endsWith('.html'),
			)
			.map((file) => file.fileName);
		const seen = reached.get(role) as Set<string>;
		const loadedByRole = loaded.get(role) as Set<string>;
		for (const root of roots) {
			for (const name of reach(root, byName, ['imports', 'loads'])) seen.add(name);
			for (const name of reach(root, byName, ['imports'])) loadedByRole.add(name);
		}
	}
	const manifest: StartManifest = {};
	const pathOf = (path: GpuPath): PathStartFiles => {
		let entry = manifest[path];
		if (!entry) {
			entry = {};
			manifest[path] = entry;
		}
		return entry;
	};
	const add = (path: GpuPath, field: 'page' | 'sketch' | 'render', name: string): void => {
		const entry = pathOf(path);
		let list = entry[field];
		if (!list) {
			list = [];
			entry[field] = list;
		}
		if (!list.includes(name)) list.push(name);
	};
	for (const file of files) {
		const path = rendererPathOf(file);
		if (path) {
			const roles = ROLES.filter((role) => reached.get(role)?.has(file.fileName));
			const roleList = roles.length > 0 ? roles : (['page'] as const);
			for (const name of reach(file.fileName, byName, ['imports'])) {
				const dependency = byName.get(name);
				if (dependency?.modules.some((module) => featuresOf(module).length > 0)) continue;
				for (const role of roleList) if (!loaded.get(role)?.has(name)) add(path, role, name);
			}
		}
		for (const module of file.modules) {
			const device = deviceShaderOf(module);
			if (!device) continue;
			const entry = pathOf(device.path);
			let shaders = entry.shaders;
			if (!shaders) {
				shaders = {};
				entry.shaders = shaders;
			}
			const key = String(device.bits);
			let list = shaders[key];
			if (!list) {
				list = [];
				shaders[key] = list;
			}
			for (const name of reach(file.fileName, byName, ['imports', 'loads'])) {
				const dependency = byName.get(name);
				if (dependency?.modules.some((module) => featuresOf(module).length > 0)) continue;
				if (!list.includes(name)) list.push(name);
			}
		}
	}
	if (named) addFeatures(files, byName, reached, manifest, named);
	addMaterials(files, byName, manifest, named ? 'materials' : 'heldMaterials');
	for (const path of Object.values(manifest)) {
		for (const role of ROLES) path[role]?.sort();
		for (const list of Object.values(path.shaders ?? {})) list.sort();
	}
	return manifest;
}

/** A string that could name a feature, in a script's text. */
const QUOTED_NAME = /(['"`])([a-z][a-z0-9_]*)\1/g;

/**
 * The names in quotes in the scripts `codes`. A page lists the features that it preloads by name, so
 * a feature whose name no script of the project quotes is in no list that this build ships.
 */
export function quotedNames(codes: Iterable<string>): Set<string> {
	const names = new Set<string>();
	for (const code of codes)
		for (const match of code.matchAll(QUOTED_NAME)) names.add(match[2] as string);
	return names;
}

/** The bits of the devices that a path's start serves. */
const devicesOf = (entry: PathStartFiles): number[] => Object.keys(entry.shaders ?? {}).map(Number);

/** Adds the files of each feature, and of each group of features, to the paths of `manifest`. */
function addFeatures(
	files: readonly ListedFile[],
	byName: ReadonlyMap<string, ListedFile>,
	reached: ReadonlyMap<StartRole, ReadonlySet<string>>,
	manifest: StartManifest,
	named: ReadonlySet<string>,
): void {
	/** The files of each path and key, by the bits that they serve. */
	const found = new Map<string, Map<number, string[]>>();
	const finders: { path: GpuPath; key: string; name: string }[] = [];
	for (const file of files)
		for (const module of file.modules) {
			const finder = GROUP_MODULE.exec(module);
			if (finder) {
				const key = featuresOf(`generated/shaders-${finder[2]}-${finder[1]}`).join(' ');
				finders.push({ path: pathOfTarget(finder[1]), key, name: file.fileName });
				continue;
			}
			const match = FEATURE_MODULE.exec(module);
			const features = match ? featuresOf(module) : [];
			if (!match || features.length === 0 || !features.every((name) => named.has(name))) continue;
			const slot = `${pathOfTarget(match[1])}|${features.join(' ')}`;
			const byBits = found.get(slot) ?? new Map<number, string[]>();
			found.set(slot, byBits);
			byBits.set(bitsOf(match[2] ?? ''), [...reach(file.fileName, byName, ['imports', 'loads'])]);
		}
	for (const [slot, byBits] of found) {
		const [path, key] = slot.split('|') as [GpuPath, string];
		const entry = manifest[path];
		if (!entry) continue;
		entry.features ??= {};
		const lists = Object.fromEntries(servingBits(byBits, devicesOf(entry)));
		for (const finder of finders) {
			if (finder.path !== path || finder.key !== key) continue;
			for (const role of ROLES)
				if (reached.get(role)?.has(finder.name))
					lists[role] = [...(lists[role] ?? []), finder.name];
		}
		entry.features[key] = lists;
	}
}

/** Adds the files of the custom materials that each sketch loads to `field` of each path. */
function addMaterials(
	files: readonly ListedFile[],
	byName: ReadonlyMap<string, ListedFile>,
	manifest: StartManifest,
	field: 'materials' | 'heldMaterials',
): void {
	const sets = files.flatMap(({ fileName }) => {
		const match = MATERIAL_FILE.exec(fileName);
		return match
			? [
					{
						fileName,
						base: posix.basename(fileName),
						path: pathOfTarget(match[1]),
						bits: Number(match[2]),
					},
				]
			: [];
	});
	if (sets.length === 0) return;
	const holders = files.filter(
		({ text }) => text !== undefined && sets.some(({ base }) => text.includes(base)),
	);
	for (const entry of files) {
		if (!entry.entry || !entry.fileName.endsWith('.js')) continue;
		const own = reach(entry.fileName, byName, ['imports']);
		const texts = holders
			.filter(({ fileName }) => own.has(fileName))
			.map(({ text }) => text as string);
		if (texts.length === 0) continue;
		for (const [path, files] of Object.entries(manifest)) {
			const byBits = new Map<number, string[]>();
			for (const set of sets)
				if (set.path === path && texts.some((text) => text.includes(set.base)))
					byBits.set(set.bits, [...(byBits.get(set.bits) ?? []), set.fileName]);
			if (byBits.size === 0) continue;
			files[field] ??= {};
			const lists = files[field];
			lists[entry.fileName] = Object.fromEntries(servingBits(byBits, devicesOf(files)));
		}
	}
}

/** The address of each file from the folder of `fileName`, which starts with a dot. */
const relativeTo = (fileName: string) => {
	const from = posix.dirname(fileName);
	return (name: string): string => {
		const path = posix.relative(from, name);
		return path.startsWith('.') ? path : `./${path}`;
	};
};

/** The name of the file of the held materials' lists of the early core script `fileName`. */
export const heldMaterialsFile = (fileName: string): string =>
	fileName.replace(/\.js$/, '-materials.json');

/**
 * The text of the file of `manifest`'s held materials (`PathStartFiles.heldMaterials`), whose
 * names start from the folder of the early core script `fileName`, or undefined for a build
 * without them.
 */
export function heldMaterialsList(manifest: StartManifest, fileName: string): string | undefined {
	const relative = relativeTo(fileName);
	const out: Partial<Record<GpuPath, Record<string, Record<string, string[]>>>> = {};
	for (const [path, entry] of Object.entries(manifest) as [GpuPath, PathStartFiles | undefined][])
		if (entry?.heldMaterials)
			out[path] = Object.fromEntries(
				Object.entries(entry.heldMaterials).map(([sketch, lists]) => [
					relative(sketch),
					Object.fromEntries(
						Object.entries(lists).map(([bits, names]) => [bits, names.map(relative)]),
					),
				]),
			);
	return Object.keys(out).length > 0 ? JSON.stringify(out) : undefined;
}

/** The lists of one GPU path as the script holds them, with features' files as numbers in `names`. */
interface PathScriptFiles extends Omit<PathStartFiles, 'features' | 'materials'> {
	features?: Record<string, Record<string, number[]>>;
	materials?: Record<string, Record<string, number[]>>;
}

/** The start files as the early core script holds them. */
export type ScriptManifest = Partial<Record<GpuPath, PathScriptFiles>> & {
	/** The files of features and custom materials, which many lists share, each named once. */
	names?: string[];
	/** A name for each sketch that stays the same from build to build, by the sketch's built file. */
	sketches?: Record<string, string>;
	/** 1 where the build wrote the file of the held materials' lists (`heldMaterialsList`). */
	held?: 1;
};

/**
 * The manifest with each file named relative to the folder of the built file at `fileName`.
 * `sources` gives the source file of each sketch, from the project's root, by its built file. The
 * manifest names a sketch by the hash of that path, so a page does not show the project's folders.
 */
export function manifestRelativeTo(
	manifest: StartManifest,
	fileName: string,
	sources: ReadonlyMap<string, string> = new Map(),
): ScriptManifest {
	const relative = relativeTo(fileName);
	const numbers = new Map<string, number>();
	const numberOf = (name: string): number => {
		const path = relative(name);
		const number = numbers.get(path) ?? numbers.size;
		numbers.set(path, number);
		return number;
	};
	const each = <A, B>(entry: Record<string, A>, map: (value: A) => B): Record<string, B> =>
		Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, map(value)]));
	const numbered = (lists: Record<string, string[]>) => each(lists, (names) => names.map(numberOf));
	const out: ScriptManifest = {};
	for (const [path, entry] of Object.entries(manifest) as [GpuPath, PathStartFiles | undefined][]) {
		if (!entry) continue;
		const converted: PathScriptFiles = {};
		for (const role of ROLES) if (entry[role]) converted[role] = entry[role].map(relative);
		if (entry.shaders) converted.shaders = each(entry.shaders, (names) => names.map(relative));
		if (entry.features) converted.features = each(entry.features, numbered);
		if (entry.materials)
			converted.materials = Object.fromEntries(
				Object.entries(entry.materials).map(([sketch, lists]) => [
					relative(sketch),
					numbered(lists),
				]),
			);
		out[path] = converted;
	}
	if (numbers.size > 0) out.names = [...numbers.keys()];
	if (Object.values(manifest).some((entry) => entry?.heldMaterials)) out.held = 1;
	if (sources.size > 0)
		out.sketches = Object.fromEntries(
			[...sources].map(([file, source]) => [
				relative(file),
				createHash('sha256').update(source).digest('hex').slice(0, 8),
			]),
		);
	return out;
}
