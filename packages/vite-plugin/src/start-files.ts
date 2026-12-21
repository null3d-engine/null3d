// The start's path-specific files, grouped by GPU path, drawing role and fixed shader bits. The
// build writes them into the early core script so the engine requests the chosen path's renderer
// and shader files together as soon as the GPU probe picks the path, while the core downloads.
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
	let bits = 0;
	for (const [name, bit] of SHADER_BITS) if (suffix.includes(`-${name}`)) bits |= bit;
	return { path: match[1] === 'wgsl' ? 'webgpu' : 'webgl2', bits };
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
 * must arrive before it runs, so the engine starts all of their downloads together.
 */
export function startFilesManifest(files: readonly ListedFile[]): StartManifest {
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
	for (const path of Object.values(manifest)) {
		for (const role of ROLES) path[role]?.sort();
		for (const list of Object.values(path.shaders ?? {})) list.sort();
	}
	return manifest;
}

/** The manifest with each file named relative to the folder of the built file at `fileName`. */
export function manifestRelativeTo(manifest: StartManifest, fileName: string): StartManifest {
	const from = posix.dirname(fileName);
	const relative = (name: string) => {
		const path = posix.relative(from, name);
		return path.startsWith('.') ? path : `./${path}`;
	};
	const out: StartManifest = {};
	for (const [path, entry] of Object.entries(manifest) as [GpuPath, PathStartFiles | undefined][]) {
		if (!entry) continue;
		const converted: PathStartFiles = {};
		for (const role of ROLES) if (entry[role]) converted[role] = entry[role].map(relative);
		if (entry.shaders)
			converted.shaders = Object.fromEntries(
				Object.entries(entry.shaders).map(([bits, names]) => [bits, names.map(relative)]),
			);
		out[path] = converted;
	}
	return out;
}
