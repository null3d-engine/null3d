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
	/** A name for each sketch that stays the same from build to build, by the sketch's file. */
	sketches?: Readonly<Record<string, string>>;
	/** 1 where the build wrote the file of the held materials' lists beside the script. */
	held?: 1;
}

/** The manifest that the early core script left on the page, if the build wrote one. */
const pageManifest = () =>
	(globalThis as Record<symbol, StartFileManifest | undefined>)[START_FILES_SLOT];

/** The address that the names in `manifest` start from. */
const baseOf = (manifest: StartFileManifest) => manifest.base ?? globalThis.location?.href;

/** What `bySketch` holds for the sketch at `sketchUrl`, whose own query does not count. */
function ofSketch<T>(
	bySketch: Readonly<Record<string, T>> | undefined,
	base: string | undefined,
	sketchUrl: string,
): T | undefined {
	const file = sketchUrl.replace(/[?#].*/, '');
	return Object.entries(bySketch ?? {}).find(([name]) => new URL(name, base).href === file)?.[1];
}

/**
 * An address that stands for the sketch at `sketchUrl` in what the browser keeps for it. A new build
 * of the site changes the hash in the sketch's file name, so the address takes the name that the
 * build gave the sketch's source. Without one it is the sketch's own address.
 */
export function sketchKey(sketchUrl: string): string {
	const name = sketchName(sketchUrl);
	const manifest = pageManifest();
	return name === undefined || manifest === undefined
		? sketchUrl
		: new URL(name + new URL(sketchUrl).search, baseOf(manifest)).href;
}

/**
 * The name that the build gave the source of the sketch at `sketchUrl`, or undefined without one, as
 * on the dev server. It leaves the sketch's own query out, and stays the same from build to build.
 */
export function sketchName(sketchUrl: string): string | undefined {
	const manifest = pageManifest();
	return ofSketch(manifest?.sketches, manifest && baseOf(manifest), sketchUrl);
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
	const manifest = pageManifest();
	if (manifest === undefined) return [];
	const path: GpuPath = pathOfTier(tier);
	const files = manifest[path];
	if (files === undefined) return [];
	const base = baseOf(manifest);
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
	const manifest = pageManifest();
	if (manifest === undefined) return [];
	const base = baseOf(manifest);
	const lists = ofSketch(manifest[pathOfTier(tier)]?.materials, base, sketchUrl);
	return (lists?.[String(bits)] ?? []).map(
		(k) => new URL(manifest.names?.[k] as string, base).href,
	);
}

/**
 * The address of the file that lists the custom materials of each sketch for a page whose marked
 * work holds its first frame, where the build wrote one: a build that ships the whole shader set
 * and has custom materials names them there, beside its early core script and with its name, and
 * the script says only that the file exists.
 */
export function heldMaterialsFor(): string | undefined {
	const manifest = pageManifest();
	if (manifest?.held !== 1 || manifest.base === undefined) return undefined;
	const url = new URL(manifest.base);
	if (!url.pathname.endsWith('.js')) return undefined;
	url.pathname = url.pathname.replace(/\.js$/, '-materials.json');
	url.search = '';
	url.hash = '';
	return url.href;
}

/** The addresses that a sketch's thread reads: its module's, the page's and its materials list's. */
export interface SketchAddresses {
	/** The sketch module's address, which a recording keeps and a replay compares. */
	sketchUrl: string;
	/** The page's address, which the sketch's relative asset addresses resolve against. */
	pageUrl: string;
	/**
	 * The address of the file that lists the sketch's custom materials, which the sketch downloads
	 * while marked work holds the first frame (`heldMaterialsFor`).
	 */
	heldMaterials?: string;
}

/**
 * The addresses that the page hands the sketch at `sketchUrl`, on the page at `pageUrl` or, with
 * none, at the sketch's own address.
 */
export function sketchAddresses(sketchUrl: string, pageUrl: string | undefined): SketchAddresses {
	const heldMaterials = heldMaterialsFor();
	return { sketchUrl, pageUrl: pageUrl ?? sketchUrl, ...(heldMaterials && { heldMaterials }) };
}

/** The addresses of a start message that the sketch's thread hands its runner. */
export function addressesOf(message: SketchAddresses): SketchAddresses {
	const { sketchUrl, pageUrl, heldMaterials } = message;
	return { sketchUrl, pageUrl, ...(heldMaterials !== undefined && { heldMaterials }) };
}

/**
 * The files that `list`, the text of the file at `listUrl` that `heldMaterialsFor` names, lists
 * for the sketch at `sketchUrl` on the GPU path `path` with the device's shader `bits`, as absolute
 * addresses. A list that is not one gives none.
 */
export function heldMaterialFiles(
	list: unknown,
	listUrl: string,
	path: GpuPath,
	bits: number,
	sketchUrl: string,
): string[] {
	const bySketch = (list as Partial<Record<GpuPath, Record<string, unknown>>> | null)?.[path];
	if (bySketch === null || typeof bySketch !== 'object') return [];
	const files = (ofSketch(bySketch, listUrl, sketchUrl) as Record<string, unknown> | undefined)?.[
		String(bits)
	];
	return Array.isArray(files)
		? files.filter((file) => typeof file === 'string').map((file) => new URL(file, listUrl).href)
		: [];
}

/**
 * Starts the downloads of the start files together. The renderer and shader modules use the same
 * addresses later, so the browser keeps one module for each and downloads each file once.
 */
export function prefetchStartFiles(files: readonly string[] | undefined): void {
	for (const file of files ?? []) void import(/* @vite-ignore */ file).catch(() => undefined);
}
