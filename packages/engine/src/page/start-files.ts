// The path-specific files that the build marked for the start's drawing thread, grouped by GPU
// path, drawing role and fixed shader bits. The Vite plugin writes them into the early core script,
// so the engine reads them without a request and starts the chosen path's files together while the
// core downloads.
import { url as hostUrl, locationHref } from '../host/services/url';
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
}

interface StartFileManifest {
	base?: string;
	webgpu?: PathStartFiles;
	webgl2?: PathStartFiles;
}

/**
 * The start files for the chosen GPU path, drawing role and device shader bits, as absolute
 * addresses. Returns an empty list when the page has no build manifest, as on the dev server.
 */
export function startFilesFor(tier: Tier, bits: number, role: StartFileRole): string[] {
	const manifest = (globalThis as Record<symbol, StartFileManifest | undefined>)[START_FILES_SLOT];
	if (manifest === undefined) return [];
	const path: GpuPath = pathOfTier(tier);
	const files = manifest[path];
	if (files === undefined) return [];
	const base = manifest.base ?? locationHref();
	if (base === '') return [];
	const names = [...(files[role] ?? []), ...(files.shaders?.[String(bits)] ?? [])];
	return [...new Set(names)].map((name) => hostUrl(name, base).href);
}
