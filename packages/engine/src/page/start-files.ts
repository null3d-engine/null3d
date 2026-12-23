// The path-specific files that the build marked for the start's drawing thread, grouped by GPU
// path, drawing role and fixed shader bits. The Vite plugin writes them into the early core script,
// so the engine reads them without a request and starts the chosen path's files together while the
// core downloads.
import { type GpuPath, pathOfTier, type Tier } from '../shared/tier';

/** The manifest slot that the early core script fills. */
export const START_FILES_SLOT = Symbol.for('null3d.start-files');

/** The drawing thread's role, which chooses its renderer files from the manifest. */
export type StartFileRole = 'page' | 'sketch' | 'render';

interface PathStartFiles {
	page?: readonly string[];
	sketch?: readonly string[];
	render?: readonly string[];
	shaders?: Readonly<Record<string, readonly string[]>>;
	/** The files of each feature, and of each group of features joined with a space, by the bits. */
	features?: Readonly<Record<string, NumberedFiles>>;
	/** The files of each sketch's custom materials, by the sketch's file and the bits. */
	materials?: Readonly<Record<string, NumberedFiles>>;
}

/** Lists of files by the bits or the drawing role, each file as its place in the manifest's names. */
type NumberedFiles = Readonly<Record<string, readonly number[]>>;

interface StartFileManifest {
	base?: string;
	names?: readonly string[];
	webgpu?: PathStartFiles;
	webgl2?: PathStartFiles;
}

/**
 * The start files for the chosen GPU path, drawing role and device shader bits, as absolute
 * addresses. They hold the files of the features in `preload` and of each group of those features,
 * where the build ships a recorded list's shaders alone. Returns an empty list when the page has no
 * build manifest, as on the dev server.
 */
export function startFilesFor(
	tier: Tier,
	bits: number,
	role: StartFileRole,
	preload: readonly string[] = [],
): string[] {
	const manifest = (globalThis as Record<symbol, StartFileManifest | undefined>)[START_FILES_SLOT];
	if (manifest === undefined) return [];
	const path: GpuPath = pathOfTier(tier);
	const files = manifest[path];
	if (files === undefined) return [];
	const base = manifest.base ?? globalThis.location?.href;
	if (base === undefined) return [];
	const names = [...(files[role] ?? []), ...(files.shaders?.[String(bits)] ?? [])];
	const wanted = new Set(preload);
	for (const [group, lists] of Object.entries(files.features ?? {}))
		if (group.split(' ').every((feature) => wanted.has(feature)))
			for (const k of [...(lists[role] ?? []), ...(lists[String(bits)] ?? [])])
				names.push(manifest.names?.[k] as string);
	return [...new Set(names)].map((name) => new URL(name, base).href);
}

/**
 * The files of the custom materials that the sketch at `sketchUrl` loads on the chosen GPU path
 * with the device's shader bits, as absolute addresses, where the build names them.
 */
export function materialFilesFor(tier: Tier, bits: number, sketchUrl: string): string[] {
	const manifest = (globalThis as Record<symbol, StartFileManifest | undefined>)[START_FILES_SLOT];
	const base = manifest?.base ?? globalThis.location?.href;
	const sketch = sketchUrl.replace(/[?#].*/, '');
	const found = Object.entries(manifest?.[pathOfTier(tier)]?.materials ?? {}).find(
		([file]) => new URL(file, base).href === sketch,
	);
	return (found?.[1][String(bits)] ?? []).map(
		(k) => new URL(manifest?.names?.[k] as string, base).href,
	);
}

/**
 * Starts the downloads of the start files together. The renderer and shader modules use the same
 * addresses later, so the browser keeps one module for each and downloads each file once.
 */
export function prefetchStartFiles(files: readonly string[] | undefined): void {
	for (const file of files ?? []) void import(/* @vite-ignore */ file).catch(() => undefined);
}
